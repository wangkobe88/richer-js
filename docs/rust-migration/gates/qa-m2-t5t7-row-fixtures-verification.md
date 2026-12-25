# QA 独立验证报告：M2 T5/T6/T7 行级场景 fixtures + 两处 parity 修复

- **验证人**：rm-qa（独立验证）
- **日期**：2026-12-25
- **验证对象**：main 合并提交 `01679c50530bca09cd5295d75a2b605ec102ad06`（`feat(rust-backtest): M2 T5/T6/T7 row-level scenario fixtures (9 recorded JS-oracle scenarios) + trendFactors/force-sell metadata parity fixes`；父提交 `b0da6d05c` + `2991958b6`，分支 `feat/m2-t5t7-row-fixtures`）
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-t5t7-rows 01679c505`；全部检查/测试在 `/private/tmp/qa-m2-t5t7-rows` 执行；未改 main、未 push、未碰 Desktop 仓库工作树。Node 运行需要依赖时临时符号链接主工作区 `node_modules`（只读使用），验证完毕已删除、未提交。零真实 DB / 零外部网络；cargo 全部 `--offline`。
- **环境**：macOS Darwin 24.1.0；Node `v23.4.0`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；`rustc 1.100.1 (20ddd0171 2026-11-25)`；HEAD `01679c50530bca09cd5295d75a2b605ec102ad06`。
- **范围约束**：仅验证 **M2 T5/T6/T7 行级场景 fixtures（9 个 + `record-backtest-rows.cjs`）及随附两处 Rust parity 修复**；**不构成完整 M2 Gate，也不代表 full M2-T9 完成**。

---

## 0. 结论摘要

**结论：FAIL（范围限定：T5/T6/T7 行级场景 fixtures + 两处 parity 修复）**

核心交付物本身质量高且经独立交叉验证：9 个 fixture 真实由 JS `BacktestEngine` 运行录制，Rust `m2_t5_t7_row_fixtures` 3 个测试全绿且严格逐行比对，14 类磁盘篡改全部被 replay 测试拒绝，两处生产 Rust 修复均独立对照 JS 源码/运行结果逐键一致，671 个 Rust 测试全绿 0 failed / 2 ignored（`m2_perf` 手动 benchmark）、`RUSTFLAGS="-D warnings"` 0 警告、无禁用构造、无新增 crate、`--check` 字节一致。**但本次新增的 `record-backtest-rows.cjs` 的 `--only` 路径存在阻塞级工具链缺陷**：在仓库默认输出目录（已存在 `index.json`）下 `--only <id>` 不会重写任何 fixture（打印 `wrote 0 fixtures`）也不更新父索引；`--check --only <id>` 在 fixture 已漂移时仍打印 `OK` 并 exit 0（假阴性）。详见 §2 B1/B2。

| 维度 | 结论 | 一句话 |
|---|---|---|
| JS oracle 真实性（`record-backtest-rows.cjs`） | **PASS** | 真跑 `BacktestEngine.start()→_runMainLoop` + 真 PM/TokenPool/StrategyEngine/BacktestWriteBuffer/ExperimentStatsService；DB 内存桩；FA 注入 `input.factors` 与 Rust `LoopFa` 同接缝；expected 来自真实运行输出；改动 JS 费用/统计/去抖均 drift |
| clock/id script 录制与 `--check` | **PASS（全量） / FAIL（`--only`）** | 调用栈映射 ClockSite/IdKind、未映射 fail-fast、冻结时钟；`--check` 多次 + `TZ=America/New_York`/`Asia/Shanghai` 字节一致；`--only`/`--check --only` 缺陷见 B1/B2 |
| 9 个 fixtures 覆盖与质量 | **PASS（附注）** | 声明场景矩阵逐项对应；每份含全 sections/schema；SHA/索引一致；总 984K、无路径/secret；T7-1 文档「费用/round 行」措辞过宽（N1） |
| Rust 严格比对测试 | **PASS（附注）** | 全 9 replay；非浮点精确 / 浮点 ≤1e-9 / 缺失≠null / 数组保序 / signalUpdates 按 id 排序；14 类磁盘 tamper 全部 rc=101；内置 tamper 测试仅测 comparator（N4） |
| 修复① `build_factor_values_for_time_series` | **PASS** | JS 源码 410 unique 键（47 direct+356 null+6 zero+1 one，3 个重复键合并且值相同）；Rust 模板 410 键逐键/顺序/缺省 0 差异；16 个稀疏/别名/异序用例与真实 JS 输出键序+值逐一相等；既有 490 键 `bt-key-*`/M5 fixture 全绿 |
| 修复② `force_sell_one` metadata.trendFactors | **PASS** | 对齐 JS `BacktestEngine._forceSellAllRemaining` 的 `...signal.factors` 嵌套；键集/键序/值一致；恢复平铺后新测试失败；既有 m2_t5/m2_t7/m2_t9/m5 全绿 |
| Rust 测试 / 警告 / 静态扫描 / 依赖 | **PASS** | 671 passed / 0 failed / 2 ignored（66 binaries）；`-D warnings --no-run` exit 0；生产 diff 无 unwrap/expect/panic/unsafe/SystemTime/`.round()`；无 Cargo.toml 变更 |
| Coverage 机检 | **PASS（附注，需 PM 同步报告）** | `check-m2-coverage.cjs --report /tmp/...` 仍 exit 0、`pass=true`、`status=COVERAGE_PASS_FULL_T9_INCOMPLETE`、`fullGateStatus=INCOMPLETE`；M2 fixtures 181（M2-T9 165），已提交报告仍 172 → 需 PM 重生成（N3）；无假 full PASS |
| 诚实边界声明 | **PASS** | 与实现/文档逐项一致（§5），未宣称完整 M2 Gate 或 full T9 |

---

## 1. 逐项证据

### 1.1 JS oracle 真实性审查（`scripts/rust-parity/record-backtest-rows.cjs`）

| 检查 | 结果 | 证据 |
|---|---|---|
| 真跑引擎而非复制/硬编码 | **PASS** | L372-534 `runScenario` 构造真 `BacktestEngine`，设置 `_experiment`/`_strategyDefinition`/`_strategyResolved` 后 `await engine._initializeComponents(); await engine._initializeDataSources(); engine._factorAggregator = makeFa(sc.factors); await engine.start();`。`start()` 为 `AbstractTradingEngine.start()`（状态 running + `_runMainLoop`）。`expected` 全部取自 fakeDb 捕获的插入/更新 writes、`engine.metrics`、`_updateExperimentStatus` 写出的 stats；脚本内无任何 expected 数值硬编码（无 `0.04775` 等常量；输入 factors 是 6 键稀疏表，expected 的 367 键 `trendFactors` 由引擎内真 `FactorBuilder.buildFactorValuesForTimeSeries` 生成） |
| 真实组件 | **PASS** | 真 `PortfolioManager`（`_initializeComponents` 内 `createPortfolio`，运行日志「投资组合创建成功: portfolio_1_2026-12-24T08:37:40.316Z」）、真 `TokenPool`、真 `StrategyEngine`（`_initializeDataSources` 加载腿，日志「📊 加载了 2 个策略」）、真 `BacktestWriteBuffer`、真 `ExperimentStatsService.calculateExperimentStats`（从 fakeDb `trades` 读回计算）；真 `sell-point-type-router` / `factorSellFilter` 包装层（T6-4 产出真实 7 门 `sellGateLayer.rows` + `summary` + `sellPointType`） |
| DB 仅内存桩 | **PASS** | `createFakeDb()`（L225-301）提供 select/eq/in/gt/gte/lte/order/range/limit/single/maybeSingle/update/insert/upsert 内存表；`dbManager.isInitialized=true; dbManager.client=fakeDb.client; dbManager.getClient=()=>fakeDb.client`；`ExperimentFactory.getInstance` 桩；全流程零 DB/网络 |
| FA 注入接缝与 Rust 一致、未预计算输出 | **PASS** | JS：`_initializeDataSources` 之后替换 `engine._factorAggregator = makeFa(sc.factors)`，`buildFactorMap(addr, ts)` 返回 `input.factors` 原样（或 timeline 段）的稀疏 map；Rust：`ReplayEngine::new(..., Box::new(TimelineFa::new(&input["factors"])))`，两边的 `registerToken/processTick/buildFactorMap/shouldSkipTickBuild` 同形。trendFactors/门层/分类均由各自引擎真实执行，非 fixture 预计算 |
| 录制确定性 | **PASS（重复+TZ）** | `FROZEN_NOW_MS = Date.UTC(2026,11,24,8,37,40,316)`（node 确认 `1798101460316`，与 Rust `ObservationOnly` 常量相同）；全局 patch 无参 `Date`/`Date.now` → 栈映射 `ClockSite`，未映射直接 throw；`uuid.v4`/`Math.random` → `IdKind` 映射。`node scripts/rust-parity/record-backtest-rows.cjs --check` exit 0「9 fixtures, index byte-identical」；`TZ=America/New_York`、`TZ=Asia/Shanghai` 重跑 `--check` 均 exit 0；fixture 内仅 UTC ISO 冻结时间，无宿主绝对路径（grep `/Users/`、`/private/tmp`、`/home/` 0 命中）、无 secret 模式命中 |
| 非自证循环：改 JS 生产代码后重录 drift | **PASS** | 三组篡改均导致录制输出漂移，测试后逐字节还原，最终 `--check` 仍 OK：① `PortfolioManager.executeTrade` 默认 `tradingFee 0.005→0.007` → T7-2 `snapshots[1].total_value` `100.04775→100.04685`；② `ExperimentStatsService` `totalReturn ... +1` → T7-2 `experimentStats.totalReturn` `24.999999999999993→25.999999999999993`；③ `TickDebouncer` 虚拟 fireTs `+100ms` → T5-3 `signals[0].created_at` `...20.300Z→...20.400Z` |
| `--out` / 全量 `--check` / 索引同步 | **PASS** | `--out <dir>` 写 `<dir>/9 fixtures + index.json`，不碰父 `fixture-index.json`；全量默认输出 `--check` 同时对比 9 fixture 字节 + `M2-T5T7-rows/index.json` + 父 `fixture-index.json`，并对未索引多余文件报错；篡改副本 fixture 内容后全量 `--check` exit 1「drift bt-t5-row-buy-force-sell-001.json」；`--only` 无匹配 exit 1；未知参数 exit 2 |
| `--only` / `--check --only` | **FAIL（B1/B2）** | 见 §2 |

### 1.2 Fixtures 覆盖与质量

9 个 fixture 全部 schema 完整（`fixtureId/slice/baselineCommit/locale/tz/versions/coverage/clockScript/idScript/input/expected/expectMode`；`expected` 含 `signals/signalUpdates/trades/snapshots/tokenRows/tokenStatusUpdates/experimentsWrites/experimentStats(9 键)/metrics/outcomeCompleted/notes`；`input` 与 `expected` 清晰分离）。索引 SHA 全部匹配；父 `fixture-index.json` 新增 9 条 `slice=M2-T5T7-rows`/`file=M2-T5T7-rows/...`/`status=pending-pm-registration` 且 SHA 与子索引一致；总大小 984K（单文件 47–196K）。

| fixture | 场景 / 关键输出证据 | 行级计数（sig/upd/trd/snap/tok/tokUpd/expW/statsKeys） |
|---|---|---|
| `bt-t5-row-buy-force-sell-001` | 纯条件买→成交→回放结束强平全行；强平信号 metadata `price,reason,strategyId=force_sell,strategyName,trendFactors`；stats 1 票 +100%（`bnbChange 0.1`） | 2/2/2/1/1/2/3/9 |
| `bt-t5-row-buy-fail-insufficient-balance-001` | `initialBalance 0.05 < tradeAmount 0.1`；买信号 `execution_status=failed`、`tradeResult={success:false,reason:'余额不足或计算金额为0'}`；无 trade；stats 9 键全 0；`metrics.totalSignals=1/executedSignals=0` | 1/1/0/1/1/0/3/9 |
| `bt-t5-row-buy-debounce-fire-001` | ticks `T0,T0+100,T0+500`；买信号 `created_at=...20.300Z`（lastTouch+200ms 到期 fireTs），强平 `created_at=...20.500Z`；`debounceFired=1/suppressed=1` | 2/2/2/1/1/2/3/9 |
| `bt-t6-row-sell-bypass-001` | 立即卖；卖信号 `metadata.sellDebounce={mode:'bypass'}`；token status bought→sold | 2/2/2/1/1/2/3/9 |
| `bt-t6-row-sell-window-001` | 确认窗 `{debounceMs:1000,minTicks:0,maxWaitMs:5000}`；ticks `T0,T0+500,T0+1600`，卖在 `...21.600Z`，`sellDebounce={mode:'window',debounceMs:1000,minTicks:0,maxWaitMs:5000,waitMs:1100,ticks:0}` | 2/2/2/1/1/2/3/9 |
| `bt-t6-row-stop-loss-001` | 引擎级 `stopLoss.priceStopPercent=-30` 硬出口；卖信号 reason/strategyId `止损-价格跌破成本线(-30%)`/`stopLossPrice`；metadata 无 `sellDebounce` 段 | 2/2/2/1/1/2/3/9 |
| `bt-t6-row-sell-gate-layer-001` | `fourmemeWs.factorSellFilter={enabled:true}`；卖信号 metadata 含 `sellPointType`（type=normal, v=SPT8, policy）、`sellGateLayer`（v=SG8, activation, summary{total,activated,hit,exempt,blocked}, 7 门行 `weak_zhuang/famous_hold/smart_hold/machine_hold/recovery_hold/stall_quiet_hold/activity_hold`）、`sellDebounce={mode:'bypass'}` | 2/2/2/1/1/2/3/9 |
| `bt-t7-row-fee-cards-partial-sell-001` | `perCardBNB 0.05`、买 `cards:4`（`input_amount=0.2, output_amount=0.4`）；卖腿 `cards:2, cooldownSec:10`：`T0+500` 卖 2 卡（`cardTrade {cards:2,before:4,after:2}`、`sellPercentage=0.5`），`T0+2500` 冷却中不卖，`T0+12000` 全清（`cardTrade {cards:2,before:2,after:0}`、`sellPercentage=1`）；stats totalSpent/Received 0.2/0.2 | 3/3/3/1/1/2/3/9 |
| `bt-t7-row-stats-multi-token-001` | WIN +100% / LOSE −50% 两票；两个 30s 快照桶（`T0` 100 / `T0+31000` `100.04775` = 100+0.05−0.00225 的 0.5% 买卖手续费）；9 键 stats：`tokenCount 2, profitCount 1, lossCount 1, winRate 50, totalReturn 24.999999999999993, bnbChange 0.04999999999999999, totalSpent 0.2, totalReceived 0.25, calculatedAt 2026-12-24T08:37:40.316Z` | 4/4/4/2/2/4/3/9 |

补充：T7-1 唯一的快照在 `T0`（首 tick、交易前，`total_value=100`），因此 **T7-1 自身 expected 不体现手续费**（手续费影响在 T7-2 第二快照体现）；JS `TokenPool.completedPairs` 回合账本仅内存、不落 DB 行，9 个 fixture 均无 round/completedPairs 输出段。文档新增句把「费用/round 行」归于 T7-1 属措辞过宽（N1）。

### 1.3 Rust 严格比对测试（`rust/crates/richer-backtest/tests/m2_t5_t7_row_fixtures.rs`）

| 检查 | 结果 | 证据 |
|---|---|---|
| 真重放全部 9 fixtures | **PASS** | `m2_t5_t7_row_fixtures_replay`：`fixture_files()` 过滤 `bt-*-001.json`，`assert_eq!(files.len(), 9)`；对每个 fixture `run_fixture` 构造 `BacktestRuntime + ReplayEngine(TimelineFa, ScriptedClock, ScriptedIdGenerator, RowSink(BufferedReplaySink))`，`eng.start()` 后断言 `completed`，逐段比 `signals/signalUpdates/trades/snapshots/tokenRows/tokenStatusUpdates/experimentsWrites/experimentStats/metrics/outcomeCompleted` |
| 严格比较语义 | **PASS** | `number_eq`：安全整数范围（`fract()==0 && abs<=9e15`）**精确相等**（时间戳/ID/计数/JSON 整数字符串都经字符串精确比较），浮点 `a==b` 或 abs/rel ≤1e-9；string/bool 精确；array 长度+逐元素顺序；object 键集**精确相等**（缺失≠null；null vs 数值 type mismatch） |
| 顺序语义 | **PASS** | `signalUpdates` JS 录制侧按 `id` 字典序排序，Rust 侧同排序后逐条比；`tokenStatusUpdates`/`experimentsWrites`/`snapshots`/`signals`/`trades` 按写入序列保序逐项比（Rust `experimentsWrites` = status updates 顺序 + `{stats}` 尾项，与 JS fakeDb 写序一致） |
| 脚本消费断言 | **PASS（边界已声明）** | `ScriptedClock::assert_consumed(allow_unconsumed)`：`ExperimentStatusUpdatedAt/StartedAt/StoppedAt`、`StatsCalculatedAt`、`TokenStatusUpdatedAt`、`TradeExecutedAt` 必须恰好消费完（多消费=exhausted 报错）；PM/Tracker/TokenPool/fallback 等 28 站点在 `allow_unconsumed`（诚实记录不消费，见 §5）；`Signal`/`Trade` `remaining_ids==0` 精确消费；`RandomSuffix`/`SnapshotSuffix` 仅记录不强制消费 |
| 非空跑 / 磁盘篡改反证（QA 独立执行） | **PASS** | 对磁盘 fixture 依次篡改 14 类字段后运行 `cargo test -p richer-backtest --test m2_t5_t7_row_fixtures m2_t5_t7_row_fixtures_replay --offline`，**14/14 全部 rc=101 FAILED**，还原后 rc=0：trades.input_amount、signal.metadata.trendFactors 增键/删键、signalUpdates payload、sellPointType.type、sellGateLayer.summary.pass、experimentStats 删 calculatedAt 键、experimentStats.bnbChange 值、snapshot.total_value、experimentsWrites.status、tokenStatusUpdates.status、tokenRows.token_symbol、metrics.debounceFired、trade.metadata.cardTrade.cards |
| 索引/父索引登记 | **PASS** | `m2_t5_t7_row_index_and_parent_registration`：9 条按 id 排序、逐文件 SHA-256 校验、fixtureId/slice/expectMode/input/expected/clockScript/idScript 形状校验；父 `fixture-index.json` 逐 id 校验 file/sha/slice/expectMode；3 个测试全绿 |
| 测试充分性附注 | **N4/N5/N6** | 内置 `m2_t5_t7_row_tamper_negative_controls` 仅克隆 expected 后直接调 `value_eq`（comparator 单测，不重放 fixture）；`covered_t5>=2/t6>=2/t7>=2` 为下限而非精确 3/4/2；`value_eq` 比较对象前排序键，不校验对象键序（模板键序由 QA 独立测试另行核对）；建议补强 |

### 1.4 生产 Rust 修复①：`build_factor_values_for_time_series`

- **位置**：`rust/crates/richer-engine/src/abstract/lifecycle.rs:1855-2340`（`TEMPLATE_FACTOR_KEYS` 410 项 + L2283 函数）；对照 JS `src/trading-engine/core/FactorBuilder.js:18-719`（`explicit` 对象 + `for (const [k,v] of Object.entries(factorResults)) if (!(k in explicit)) explicit[k]=v;`）。
- **独立源码对照**（Node 解析 JS 源码 vs 解析 Rust 常量，不信任测试）：
  - JS 字面量 413 条赋值，含 3 个重复 target 键（`preCheatResult`、`priceBackToAlmostLaunch`、`famousCopyWalletCircPct`，重复项 source/fallback 完全相同）→ **410 unique 键**；unique 缺省分类：Direct **47**、`?? null` **356**、`?? 0` **6**、`?? 1` **1**。
  - Rust `TEMPLATE_FACTOR_KEYS` 410 项，同 47/356/6/1；逐项比较 `(target, source, fallback)` 与顺序：**0 mismatch**（别名 `collectionPrice/launchPrice → firstPrice` 三项均在模板内）。
- **独立 JS 运行对照**：用真实 JS `FactorBuilder.buildFactorValuesForTimeSeries` 生成 16 个用例（0 键、1 键、6 键、未知额外键、`firstPrice` 别名、仅 `collectionPrice/launchPrice` 无 `firstPrice`、别名覆盖、`firstPrice:null`、显式 null、`??0/??1` 覆盖值、两种插入序、重复源键、`undefined` 值、额外 null 等），在 `richer-engine` 临时集成测试（未跟踪，测后删除）中调 Rust `build_factor_values_for_time_series` 逐键比较：**16/16 键序列顺序 + 值 + null 完全一致**（0 键→363 键 JSON 输出 = 356 null+6 零+1 一；1 键→364；含 47 direct 的省略语义、别名/额外键追加序均一致）。
- **Rust Undefined/Null 语义**：临时测试另证 `JsVal::Undefined` 的 direct/extra 键省略、显式 `Null` 保留、非对象输入返回 `{}`（对齐 JS falsy 分支）。
- **既有 490 键回归**：`m2_t9_fixtures` 16 passed（含 `m2_t9_independent_factor_keys_replay`：`bt-key-*` 490 键 SHA `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`、逐键值与 key 集合）；`m5_t9_engine_families` 3 passed（含 `m5_t9_factor_adapter_fixture_490_keys_pass_through_and_preserve_and_order`）；`fixture_runner` 6 passed。
- **限制附注**：非对象入参 Rust 一律 `{}`；JS 仅 falsy 返回 `{}`，truthy primitive 会走模板（生产调用均为 FactorResults 对象，当前无影响，N8 记录）。

### 1.5 生产 Rust 修复②：`force_sell_one` metadata.trendFactors

- **JS 实际构造**（`src/trading-engine/implementations/BacktestEngine.js:4530-4600`，L4582）：`metadata: { price, reason: signal.reason, strategyId: signal.strategyId, strategyName: signal.strategyName, ...signal.factors }`，其中 `signal.factors = factors ? { trendFactors: buildFactorValuesForTimeSeries(factors) } : {}` → 最终 metadata 键 `price, reason, strategyId, strategyName, trendFactors`（`trendFactors` 为嵌套对象）。
- **Rust 修复**（`rust/crates/richer-backtest/src/backtest_runtime.rs:3485-3504`，L3503）：`metadata.insert("trendFactors".into(), trend);`，不再把 `trend` 各键平铺；插入顺序 `price, reason, strategyId, strategyName, trendFactors` 与 JS 一致，值来自 `request.factors` 经 `factor_results_to_jsval` + `build_factor_values_for_time_series`。
- **Fixture 行级证据**：T5-1 / T5-3 强平 SELL 行 metadata 键集精确为 `["price","reason","strategyId","strategyName","trendFactors"]`（367 键嵌套对象）；强平 trade metadata 不含 factors（JS `_executeSell` 调用只传 signalId/timestamp，与 fixture 一致）。
- **篡改反证**：临时把 `force_sell_one` 恢复为旧平铺写法（`if let Some(t)=trend.as_object(){for (k,v) in t {metadata.insert(k,v)}}`），`m2_t5_t7_row_fixtures_replay` 立即 FAILED：`bt-t5-row-buy-debounce-fire-001: signals[1].metadata: object key set mismatch actual=[~360 键...] expected=["execution_status","price","reason","strategyId","strategyName","trendFactors"]`；还原后全绿。
- **无回归**：全量 671 passed；相关套件 `m2_t5_buy_path` 14、`m2_t7_execution` 5、`m2_t9_fixtures` 16、`m2_qa_probes` 44、`m2_t4_replay` 13、`m2_t5_t7_row_fixtures` 3 及全部 M5 套件均 0 failed。
- **边缘附注**：Rust `request.factors=None` 时仍写 `trendFactors:{410 模板}`，而 JS `factors` 为 null 时 `price=0` 会先走「强平跳过（无价格）」不产信号行，故生产路径不可达（`replay.rs:2223-2250` 已先判 `price>0`）；直接 trait 调用者才会见 None。

### 1.6 测试 / 警告 / 静态扫描 / 依赖

| 命令 | 结果 |
|---|---|
| `source "$HOME/.cargo/env" && cargo test --manifest-path /private/tmp/qa-m2-t5t7-rows/rust/Cargo.toml -p richer-backtest -p richer-engine --offline` | **exit 0；671 passed / 0 failed / 2 ignored**（66 个测试二进制；仅 `m2_perf.rs` 两个 `#[ignore]` 手动 benchmark：`bench_engine_load_rows`、`bench_gzip_stream_memory_shape`）。关键套件：`m2_t5_t7_row_fixtures` 3、`m2_t9_fixtures` 16、`m2_qa_probes` 44、`m2_t4_replay` 13、`m2_t5_buy_path` 14、`m2_t7_execution` 5、`m2_fixtures_parity` 14、`m5_gate_orchestrator` 20、`m5_factor_adapter` 5、`m5_entities_ledger` 18、`m5_token_pool` 11、`m5_t9_engine_families` 3、`m5_t9_coverage` 3、`m5_static_guard` 1 |
| `RUSTFLAGS="-D warnings" cargo test ... -p richer-backtest -p richer-engine --offline --no-run` | **exit 0，0 警告** |
| 生产 diff 静态扫描（`git diff b0da6d05c 01679c505 -- src/abstract/lifecycle.rs backtest_runtime.rs`）：`unwrap|expect(|panic!|unsafe|SystemTime|\.round()` | **0 命中**；`m5_static_guard` 测试通过 |
| 新增依赖 | **无**；`git diff --stat ... -- 'rust/**/Cargo.toml' 'rust/Cargo.toml'` 空 |
| `node scripts/rust-parity/record-backtest-rows.cjs --check` | **exit 0**；「`[record-backtest-rows] --check OK: 9 fixtures, index byte-identical`」 |

### 1.7 Coverage 机检结果与报告同步

- 命令：`node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/qa-m2-coverage-report.json`（不修改仓库报告）。
- 结果：exit 0；registry cross-check OK（matrix/registry 29/7/119/490）；`M2 fixtures: 181 (M2-T9 165), consistency=OK, schemaGaps=7`；m2T9Independent 29/7/119/490（missing 0）；m2BacktestAll/indirect/union missing 0；`pass=true`，`status=COVERAGE_PASS_FULL_T9_INCOMPLETE`，`fullGateStatus=INCOMPLETE`，`remaining gaps=5`；新增 9 条 fixture `schemaOk=true`、`diffCounts` 全 0。
- 与已提交 `docs/rust-migration/gates/m2-coverage-report.json` 对比：已提交报告 `m2Fixtures.count=172 / m2T9Count=165 / schemaGaps=7`；新索引下重跑为 `count=181 / m2T9Count=165 / schemaGaps=7`。机检**诚实保持 INCOMPLETE**，没有产生假 full PASS；但已提交报告计数已陈旧，**需要 PM 在合并后重生成/同步报告**（N3，作者文档已如实声明未改报告）。

---

## 2. Blocking（须修复后复审）

### B1. `record-backtest-rows.cjs --only <id>` 在已存在 `index.json` 的输出目录（含仓库默认目录）下为 no-op：不重写 fixture、不更新索引/父索引

- **位置**：`scripts/rust-parity/record-backtest-rows.cjs:817-842`（`--only` 合并旧 index 分支）与 `L906-908`（写入循环）；`L881/L898`（`checkParent`）。
- **根因**：`--only` 且 `<out>/index.json` 存在时，合并逻辑对所有 entry（包括刚重新录制的匹配项）都赋 `oldEntry`；写入循环 `for (const e of entries) { if (e.oldEntry) continue; }` 因而跳过全部 fixture 写入；index 也用 `e.oldEntry` 元数据重建。匹配项的新 `<out>` 文档被丢弃。
- **独立实测**（隔离副本 `/tmp/qa-only4` = 仓库 fixture 目录完整拷贝，含 index）：
  1. 先把 `bt-t5-row-buy-force-sell-001.json` 的 `expected.trades[0].input_amount` 改为 `9.99`（模拟旧 fixture/漂移）。
  2. `node scripts/rust-parity/record-backtest-rows.cjs --only bt-t5-row-buy-force-sell-001 --out /tmp/qa-only4` → exit 0，输出 **`wrote 0 fixtures + index (9 indexed)`**。
  3. 结果：`input_amount` 仍为 `9.99`（未按 JS oracle 重录）；`index.json` 中该条 `sha256` 与磁盘文件不符（`index sha matches file: false`）。
- **期望**：`--only <id>` 应对匹配项重新录制并写回 fixture、更新本目录 `index.json`（及默认输出时父 `fixture-index.json` 的对应条目 SHA/coverage）；非匹配项保持原样。当前用法下 `--only` 永远无法更新仓库内既有 fixture（默认目录必有 `index.json`），且父索引在 `--only` 模式永远不更新（`checkParent = ARGS.out === DEFAULT_OUT && !ARGS.only`），即使修好重写也会留下父子索引不同步。
- **对照**：全新空输出目录 `--only ... --out /tmp/qa-only1` 正常工作（写 1 fixture + 1 条 index）；全量（无 `--only`）录制与全量 `--check` 正常。

### B2. `record-backtest-rows.cjs --check --only <id>` 对已漂移 fixture 误报 OK（exit 0，假阴性）

- **位置**：同上 `L817-842` + `L887`（`if (!e.oldEntry && fs.readFileSync(p,'utf8') !== e.text)`）。
- **根因**：`--check --only` 先执行 `--only` 合并分支，把磁盘上所有已索引文件标记为 `oldEntry`；随后检查循环只对 `!e.oldEntry` 比较生成文本，匹配项被跳过；`indexText` 也由旧 entry 重建，与磁盘旧 index 一致 → 判定 OK。
- **独立实测**（`/tmp/qa-only3` 拷贝，仅篡改 `bt-t5-row-buy-force-sell-001.json` 的 `expected.trades[0].input_amount = "9.99"`，index 未改）：
  - 全量 `node ... --check --out /tmp/qa-only3` → **exit 1**，`--check FAILED: - drift bt-t5-row-buy-force-sell-001.json`（正确）。
  - `node ... --check --only bt-t5-row-buy-force-sell-001 --out /tmp/qa-only3` → **exit 0**，输出 **`--check OK: 9 fixtures, index byte-identical`**（错误；同一漂移文件）。
- **影响**：CI/作者用 `--check --only` 做单场景回归时会得到假绿；与 B1 同根，建议一并修复（`--only` 匹配项不得设 `oldEntry`；`--check --only` 应比较匹配项生成文本与磁盘文本，并检查其 index 条目；默认输出时检查/更新父索引）。

---

## 3. 非阻塞发现 / 建议（N）

- **N1（文档措辞）**：新增 spec 句把「cardTrade/sellPercentage/费用/round 行」归于 `bt-t7-row-fee-cards-partial-sell-001`。实测该 fixture 覆盖 cardTrade/sellPercentage/多腿部分卖→全清/冷却（预算 `T0+2500` 不卖、`T0+12000` 卖），但：① 其唯一快照在 `T0`（交易前，`total_value=100`），**T7-1 自身 expected 看不到手续费**（费用影响见 T7-2 快照 `100.04775` = `100 + 0.05 − 0.00225`）；② JS `completedPairs`/round ledger 仅内存态、不落库行，9 个 fixture 均无 round 输出段。建议改措辞（如「cardTrade/sellPercentage/冷却/多腿部分卖；费用经由 T7-2 快照覆盖」）或如确需 T7-1 费用再补快照/观测。
- **N2（文档算术）**：文档称「410 键…47 direct + 359 `?? null` + 6 `?? 0` + 1 `?? 1`」；47+359+6+1=413。JS 源码实际 413 条字面量赋值，其中 3 个重复 target（`preCheatResult`/`priceBackToAlmostLaunch`/`famousCopyWalletCircPct`）合并 → 410 unique：47 direct + **356** null + 6 zero + 1 one。Rust 410 项与 JS unique 410 完全一致；建议订正文档数字（359→356，或注明 413 raw/410 unique）。
- **N3（报告同步）**：`docs/rust-migration/gates/m2-coverage-report.json` 未随本批重生成（已提交 172 → 当前 fixture-index 重跑 181）。机检诚实保持 `COVERAGE_PASS_FULL_T9_INCOMPLETE` / `fullGateStatus=INCOMPLETE`，不产生假 full PASS；请 PM 同步报告计数并注明独立新 slice `M2-T5T7-rows` 9 条（不并入 M2-T9 165）。
- **N4（测试自证强度）**：Rust 内置 `m2_t5_t7_row_tamper_negative_controls` 只是 expected 克隆 + 直接 `value_eq` 的 comparator 单测，不经过 `run_fixture`/replay；建议把至少 4 类 tamper 接到 replay 路径（或明确注释其只测 comparator）。QA 外部 14 类磁盘 tamper 已验证 replay 路径确实拒绝。
- **N5（计数断言）**：Rust 测试 `covered_t5 >= 2 / t6 >= 2 / t7 >= 2` 为下限；当前由 `files.len()==9` + 命名维护 3/4/2，建议改为精确 `==3/==4/==2` 防矩阵漂移。
- **N6（对象键序）**：`value_eq` 比较对象前排序键，未校验对象键序（如 metadata 键序）。数组保序、模板键序已分别由 fixtures 对比与 QA 独立测试覆盖；若 metadata JSON 键序是 parity 契约，可另加有序比较。
- **N7（硬编码时间常量）**：Rust 测试 `clock_from_script` 中 `ObservationOnly` 通配值硬编码 `1_798_101_460_316_i64`、`ReplayConfig.engine_id` 硬编码 `"backtest_1798101460316"`；与当前冻结时钟一致（QA 用 node 核算 `Date.UTC(2026,11,24,8,37,40,316) == 1798101460316`），但若未来重录更换 `FROZEN_NOW_MS` 会静默不匹配；建议从脚本/常量派生或断言校验。
- **N8（稀疏边界）**：`build_factor_values_for_time_series` 对非对象入参统一返回 `{}`；JS 仅对 falsy 返回 `{}`，truthy primitive 会产出显式模板。生产调用均传 FactorResults 对象，当前无影响；记录备查。
- **N9（录制器脆弱点）**：`record-backtest-rows.cjs` 对 `PortfolioManager.js` 内部 clock 站点用硬编码行号（如 `line === 678 || line === 408`、`599/644/646/404/896/910/1098` 等）映射 ClockSite；JS 引擎加删行后会静默改映射（值仍冻结，不 throw），建议改用函数/标记文本或显式 site 注入。另 `--out`/`--only` 缺省参数、`--only` 多个匹配的边界未测。
- **N10（oracle 接缝说明）**：JS oracle 重写了 `_loadTokenMetadata` / `_runLoadPipeline`，且跳过 `initialize()`/`_resolveStrategyPack` 直接设 `_strategyDefinition`/`_strategyResolved`（真实 `_initializeComponents` + `_initializeDataSources` + `start()` 仍执行）。对 T5/T6/T7 行级场景合理且窗口化装载不在本批范围，但文档的「DB 仅内存桩 + FA 注入」说明可补一句「装载管道/策略包加载以 fixture 输入替代」以更准确。

---

## 4. 诚实边界核对（§6）

| 作者声明未覆盖项 | 实现/文档核对 | 结论 |
|---|---|---|
| FA 为注入因子表，非真实 M1-T4 FA 过程 | JS `makeFa` 返回 `input.factors`（稀疏 6 键）；Rust `TimelineFa` 每次返回同一 map；两者同接缝；文档明示 | **一致** |
| 买侧 unified v2 门层五段运行时行级场景未纳入 | 9 fixture 全部纯 `condition` 腿、`modules:{}`、`signalGateReal=false`、`unified_gate_layer=false`（无 signalGate/cheat/BP 五段 metadata）；由既有 `bt-arm-*` + `m2_t5_buy_path.rs` U1 覆盖；文档明示 | **一致** |
| 毕业/前提/burst/强平失败/`writeBufferEnabled=false` 行级未纳入 | 全部 fixture `graduationEvents:[]`、`writeBufferEnabled:true`、无 premise/burst 配置 | **一致** |
| `clockScript` 部分站点只记录不消费 | Rust 测试 `allow_unconsumed` 覆盖 PM/Tracker/TokenPool/fallback 等 28 站点，仅强制状态/stats/TokenStatus/TradeExecuted 等 6 站点消费；fixture 中对应脚本真实存在 | **一致** |
| `idScript` `RandomSuffix`/`SnapshotSuffix` 仅记录 | 测试仅断言 `Signal`/`Trade` `remaining_ids==0`；不调用全局 `assert_consumed`；fixture 含这些后缀数组 | **一致** |
| `experimentsWrites` 测试内 `RowSink` 包装捕获 | `RowSink` 包 `BufferedReplaySink` 捕获 `update_experiment_status`（running/completed）与 `write_stats`（追加 `{stats}`）；生产 sink/API 未改 | **一致** |
| coverage report 未改 | `git diff b0da6d05c 01679c505 -- docs/rust-migration/gates/m2-coverage-report.json` 空；重跑 count 181 vs 172（N3） | **一致（需 PM 同步）** |
| 182 大窗 / 每臂完整 ReplayEngine / 真实端到端未做 | 本批仅 9 个独立小场景 fixtures；runnable 测试无 182 数据/真实 M1-T4/M3/M5 端到端；文档「仍缺」与诚实边界明示 | **一致** |

文档与实现均**未**宣称完整 M2 Gate 或 full T9 完成；本报告结论亦仅限本批范围。

---

## 5. 复现清单（关键命令）

```bash
# 隔离
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-t5t7-rows 01679c505

# JS oracle 字节一致 / TZ 独立
ln -s /Users/nobody1/Desktop/Codes/richer-js/node_modules /private/tmp/qa-m2-t5t7-rows/node_modules  # 测后删
cd /private/tmp/qa-m2-t5t7-rows
node scripts/rust-parity/record-backtest-rows.cjs --check
TZ=America/New_York node scripts/rust-parity/record-backtest-rows.cjs --check
TZ=Asia/Shanghai   node scripts/rust-parity/record-backtest-rows.cjs --check

# Rust 测试 / 警告 / 静态扫描
source "$HOME/.cargo/env"
cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline
RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline --no-run
git diff b0da6d05c 01679c505 -- rust/crates/richer-engine/src/abstract/lifecycle.rs rust/crates/richer-backtest/src/backtest_runtime.rs \
  | grep -nE '^\+.*(unwrap|expect|panic!|unsafe|SystemTime|\.round\(\))'

# Coverage 机检（报告写 /tmp）
node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/qa-m2-coverage-report.json

# B1/B2 复现（隔离拷贝）
cp -r rust/fixtures/backtest/M2-T5T7-rows /tmp/qa-only4
node -e 'const fs=require("fs");const p="/tmp/qa-only4/bt-t5-row-buy-force-sell-001.json";const d=JSON.parse(fs.readFileSync(p));d.expected.trades[0].input_amount="9.99";fs.writeFileSync(p,JSON.stringify(d,null,2)+"\n")'
node scripts/rust-parity/record-backtest-rows.cjs --only bt-t5-row-buy-force-sell-001 --out /tmp/qa-only4  # wrote 0 fixtures; still 9.99
node scripts/rust-parity/record-backtest-rows.cjs --check --only bt-t5-row-buy-force-sell-001 --out /tmp/qa-only4  # OK (假阴性)
```

## 6. 最终裁定

- **核心范围（9 fixtures 产物 + Rust 严格 replay 测试 + 两处 parity 修复）**：独立验证通过（仅余 N 项文档/测试加固建议）。
- **工具链（本次新增录制器 `--only` / `--check --only`）**：**FAIL**（B1/B2 阻塞；默认输出目录下 `--only` 无法重录/同步索引，`--check --only` 对漂移 fixture 假阴性）。
- **总评**：**FAIL（范围限定）**；修复 B1/B2（并处理 N1/N2/N3 文档/报告同步）后可复审。本结论不构成完整 M2 Gate，也不代表 full T9 完成。
