# M2-T9 回测 JS oracle 录制器 / 小 fixtures / 覆盖差集门 独立 QA 验证报告

- 对象：main commit `855933b96`（实现 `1277569dc` + 合并 `debd55510`；`855933b96` 的第二父提交 `24bc63ecd` 为 M5 prod adapters QA 修复，不属于 M2-T9 改动面）
- 工作仓库：`/Users/nobody1/Codes/richer-js`（只读验证；未改 main 工作树代码/fixtures/spec，只写本报告，未 commit/push）
- 隔离快照：`/private/tmp/qa-m2-t9`（`git archive 855933b96` 解包；无 .git；node_modules 只读软链 `/private/tmp/qa-w5-deps/node_modules`，用完已删软链）
- 编译 target：`/private/tmp/qa-m2-t9-target`（`CARGO_TARGET_DIR`、`CARGO_BUILD_JOBS=2`；已清理）
- 依据：`docs/rust-migration/specs/richer-backtest/backtest-engine.md` §7.2 / §7.3 / §10 T9 / §11 / §6.3、`tick-cache-writebuffer-stats.md` §4；JS 基线 `BacktestEngine.js` / `src/trading-engine/backtest/**` / `core/**`
- 独立探针（均在快照外 `/private/tmp`，不依赖研发测试预期）：
  - `/private/tmp/qa-m2-t9-probe.cjs`（pure / block-clock / tick-object-axes 独立重算）
  - `/private/tmp/qa-m2-t9-probe-mainloop-parts.cjs`（`_registerToken` / `_createPortfolioSnapshot` / `_updateExperimentStatus` / `stop()` 4 case 独立重放）
  - `/private/tmp/qa-m2-t9-probe-loop.cjs`（独立 `_runMainLoop` harness，重放 stages / graduation / failed）

## 1. 结论摘要

| 交付项 | 判定 | 说明 |
|---|---|---|
| **JS oracle 录制器 `record-backtest.cjs`** | **PASS（有非阻断缺口）** | `--check` 两次逐字节一致且不写盘；`--out` 跨 TZ/cwd 逐字节一致并与仓库 fixtures 相同；零 DB/网络/宿主路径；冻结 Date 有效；独立探针复算 pure/block-clock/tick-object 与仓库 expected 完全一致，独立 harness 复现 mainloop 3 fixture（含 393 事件）与 stop 4 case。缺口：站点映射未覆盖全表且未知调用静默 `ObservationOnly`、`idScript` 实际未录制（本批 fixture 中 Math.random/uuid 调用实测均为 0）。 |
| **7 个小 fixtures + index** | **PASS（schema 为 M2 轻量约定）** | 7 个 fixture 均真实 JS oracle 产出（非手算/伪造）；index 逐文件 sha256 与父 `fixture-index.json` 一致；无宿主路径；22 个去重时间串全部带 `Z`。未采用 §7.3 完整骨架字段（缺 `config`/`dbScript`/`settleScript`/`expect`/`observation` 等，沿用既有 M2-T2/T3/T4 `input`/`expected` 约定）；index 无 `size` 字段。 |
| **Rust 回放测试 `m2_t9_fixtures.rs`** | **PASS（有非阻断严格性问题）** | 9 项全过；直接篡改 fixture 期望（stages 事件/tick/stop/pure/grad/failed）均转红；`clockScript` 消费耗尽断言生效。严重弱点：数值比较统一 `approx_eq` 相对 1e-9 → epoch ms 字段容差约 ±1700ms，BlockClock `vts`、tick `timestamp`、`faRegisterCalls.createdAtMs` 篡改 +1000ms 仍通过；`idScript` 完全未读取断言；部分 expected 字段（`notes`/`blockIntervalMsRaw`/`tsRegressions`）不比较。 |
| **覆盖/差集门 `check-m2-coverage.cjs` + 报告** | **PASS（诚实 `INCOMPLETE_DIFF`）** | 独立运行退出 1、`pass=false`、`status=INCOMPLETE_DIFF`；M2-T9 独立覆盖 0/0/0/0、差集 29/7/119/490（总 645）；all-M2 亦 0/0/0/0；M1/M3/M5 间接覆盖 29/7/119/490、union 差集 0 不被冒充为 M2 独立覆盖；schemaGaps 恰列 T2/T3/T4 7 个；6 类篡改均退出 1。**报告陈旧**：提交版 `m5.consistency.indexCount=184`，当前合并树 `rust/fixtures/engine/index.json` 为 207（仅此一行差异，覆盖率与结论不变）。 |
| **完整 M2-T9 端到端/全量覆盖 Gate** | **未完成（NOT PASS，INCOMPLETE_DIFF）** | 无 `bt-pt-*`/`bt-spt-*`/`bt-arm-*`/`bt-key-*` 独立 fixtures；无 182 大窗 warm/frozen；无真实 M1-T4+M3+M5 端到端 Gate；quirk 全清单/性能 benchmark 未产出。 |

**总体：本次交付的「小 fixture oracle 录制器 + 9 项回放测试 + 覆盖差集门」按诚实 `INCOMPLETE_DIFF` 范围判定 PASS；完整 M2-T9 验收未完成。** 交付范围内未发现阻断级缺陷；发现 7 项非阻断缺陷/需注记项（见 §7），其中 N1（报告 stale）、N2（数值容差过宽）建议在进入最终 Gate 前修复。

---

## 2. 录制器验证

### 2.1 `--check` 幂等与不写盘

```
$ sha256sum rust/fixtures/backtest/M2-T9/*.json > before.sha   # 8 文件（含 index）
$ stat -f '%N %m %Sm' ... > before.stat
$ node scripts/rust-parity/record-backtest.cjs --check
[record-backtest] --check OK: 7 generated fixtures, index byte-identical (index 7)   exit=0
$ node scripts/rust-parity/record-backtest.cjs --check
[record-backtest] --check OK: 7 generated fixtures, index byte-identical (index 7)   exit=0
$ sha256sum -c before.sha   # 全部 OK
$ diff before.stat after.stat   # 空（mtime 未变）
```

两次逐字节一致；fixtures + index 未被修改。未写任何其他文件（`_loadWssTicks` 走 `_loadRawTickRows` 桩、无缓存/sidecar 写盘；脚本只在 `!check` 分支 `writeFileSync`）。

### 2.2 `--out` / TZ / cwd / 干净环境

- `TZ=Asia/Shanghai LANG=zh_CN.UTF-8 --out /tmp/qa-m2-t9-out1`（cwd=快照）与 `TZ=America/New_York --out /tmp/qa-m2-t9-out2`（cwd=/private/tmp）两次输出 `diff -r` **逐字节一致**，且 7 fixtures 与仓库文件、index 与仓库 `index.json` 均 **逐字节一致**。
- `env -i PATH=... HOME=<空目录> TMPDIR=/private/tmp node ... --check` → exit 0，7 fixtures/index 一致：不依赖宿主 env/.env。
- 全部 fixture 与 index 无 `/Users/`、`/private/`、`/home/`、`/tmp/`、`node_modules` 等宿主路径；22 个去重时间串全部为带 `Z` 的 ISO（0 个无偏移串）。
- 全程无网络/DB：无 `fetch`/http 调用；`dbManager.getClient` 在 mainloop harness 被 fake client 替换；`DatabaseClientManager.getClient` 为惰性、纯 require 不建连。

### 2.3 时钟/随机确定性

- `createDeterministicEnv`：`Date.now()`/`new Date()`（无参）返回冻结值 `2026-12-24T08:37:40.316Z`（`FROZEN_NOW_MS=1798101460316` 实测等于该 ISO）；`new Date(arg)`/`Date.UTC` 保留真实确定性解析；`Math.random` 固定 LCG；`crypto.randomUUID`/`uuid.v4` 固定计数器；`getRandomValues` 固定填充。
- 插桩副本（仅快照内临时文件，用后删）统计 7 个 fixture 生成过程：`randomCalls=0 / idCalls=0`（全部 7 个）；`clockEvents` 7 批分别为 0/0/0/129/85/23/6。即本批 fixture 实际未走随机/UUID 路径，确定性由冻结 Date + 虚拟 tick 保证；随机/UUID 路径的录制能力未被本批 fixture 触达（见 §7 N3，与 spec 交付锚自报缺口一致）。
- 无参 Date 站点分类：`statusCtx` → `ExperimentStatusUpdatedAt` / `ExperimentStatusStartedAt` / `ExperimentStatusStoppedAt`（`failed` 仅 1 次）；栈含 `_createPortfolioSnapshot` → `StopSnapshotTime`；栈含 `calculateExperimentStats` → `StatsCalculatedAt`；其余一律 `ObservationOnly`（不报错）。
- 未实测真实墙钟差异（本地无法改系统时钟）；代码层面 Date/Math.random/crypto 均已 patch，`performance.now`/`hrtime` 在受测路径未使用。

### 2.4 `--only` 行为

| 场景 | 结果 |
|---|---|
| 空 out 目录 + `--only bt-t9-block-clock` | exit 1，报 `unselected fixture missing on disk`（要求先全量录制）——行为合理 |
| 预置 7 fixtures + `--only bt-t9-block-clock` | exit 0，写 1 selected + index（7），产物与仓库逐字节一致 |
| 预置 + `--only bt-t9-mainloop`（前缀匹配 3 个） | exit 0，写 3 selected + index |
| `--check --only bt-t9-mainloop` | exit 0，检查 3 selected + index |
| 篡改 selected fixture 后 `--check --only` | exit 1，`fixture drift: bt-t9-mainloop-graduation-001.json` |
| 篡改 unselected fixture 后 `--check --only` | exit 1，`index.json drift`（能抓，但报错指向 index 而非具体文件） |
| 未知 `--only does-not-exist` + `--out`（预置目录） | **exit 0**，`wrote 0 selected fixtures + index (7)`（静默成功，见 §7 N4） |
| 非 full `--check` 下额外未索引文件 | 代码检查 unindexed（仅 `!ARGS.only`）；full `--check` 可抓 |

未知参数：录制器与 coverage 脚本均 exit 2。

### 2.5 7 个 fixture 的真实 JS oracle 执行审查

**独立探针复算（不调用录制器）结果：**

- `bt-t9-pure-chain-order-scope-001`：独立调用真实 `BacktestEngine.js` 导出的 `compareByChainOrder` / `filterTokenMetaByAddresses` / `filterTickRowsByTokenSet` / `buildWindowCacheScopeKey` / `buildCaseCacheScopeKey` / `ensureTicksBlockTime` / `memPullTicksFromIndex`，逐字段深比较 `expected` 全等（含链序事故用例 3412232/3412246/3412243/3412245/3412248、大小写归一、空过滤、time window 断言、vt 优先于 timestamp 探针、3100 行 capped 摘要）。
- `bt-t9-block-clock-001`：独立构造真实 JS `BlockClock`，重算 5 序列 `vts/stats/cadence`、annotate 结果、6 个 construct 用例（含 `'250'`/`'600'` 数字串、0/1000/`'abc'` 报错文案）与 `expected` 全等。
- `bt-t9-tick-object-axes-001`：独立调用真实 `BacktestEngine.prototype._loadWssTicks`（stub 仅 `_loadRawTickRows` 返回输入行），4 个 load case（链序/剥 sender/窗口过滤/零窗口 falsy）ticks 与 warn 文案全等；annotate、ensureTicksBlockTime、memPull 全等。stub 合理（只替换 DB 取数边界，排序/过滤/组装/告警均为真实 JS）。
- `bt-t9-mainloop-stages-001` / `graduation-001` / `failed-001`：自写独立 harness 驱动真实 `BacktestEngine.prototype._runMainLoop`（stub FA/pool/writeBuffer/PM/卖腿等边界），重算结果与 fixture `expected` **逐字段全等**：
  - stages：events **393** 条（`stall=351`、register=3、snapshot=2、processTick=8、skip=8、stopLossScan=3、burst=3、premise=3、buyFire=6、build=1、premiseObserve=1、sellPath=1、flush/status/statsWrite=1；351 stall 来自真实逐秒追赶 + 收尾 horizon 320s，不是伪造膨胀）、metrics（debounceFired=6/debounceSuppressed=1/processedDataPoints=9）、counters（dustTicksSkipped=1）、faRegisterCalls（3）、tokenRows（3，含 flap 无 meta 行）、snapshots（2，30s 桶）、experimentsWrites（completed payload + 空 stats）、logs anchors。
  - graduation：events 27 条；`0xa` 首次卖失败 → noteGrad/build/emit 重试（指针不前进）→ 第二次成功；monitoring `0xb` 仅 noteGrad 不卖；`0xc` funds=null 仍卖；`0xd` ts=9000 由尾部 drain 消费；graduatedTokens 4 / sold 3 / gradEvtIdx=4，全等。
  - failed：`processTick@0xbbb` 抛错后 catch；events 6 条；`experimentsWrites=[{status:'failed',updated_at}]`（无 `stopped_at`、无 stats 写）；pending=3 未 flush；snapshots=1 / tokenRows=2 保留；`finalStatusSet=true`，全等。
- `bt-t9-stop-semantics-001`：独立重放 4 case 与 fixture 全等：`already_final` 零 DB/快照/日志「回放已终态…」；`mid_run_empty` 快照+stopped（stopped_at）；`mid_run_pending_flush` flush→快照→stopped；`already_stopped_with_pending` 只 flush、不写快照/状态、`status` 保持 `running`。`_registerToken` / `_createPortfolioSnapshot` / 基类 `_updateExperimentStatus`（completed/failed/stopped/running 四种 payload）另有独立探针全等。

**stub/fake 合理性审查（非仅自证）：**

- 合理部分：`_loadWssTicks` 仅 stub `_loadRawTickRows`；mainloop 真实执行 `_runMainLoop` / `_registerToken` / `_consumeGraduationEvents` / `_emitGraduationSell` / `_createPortfolioSnapshot` / `_updateExperimentStatus` / `stop` / debouncers / replay-yield；`ExperimentStatsService` 为真实类（fake DB 返回空页 → 9 键全 0）；`faRegisterCalls`/snapshots/tokenRows/experimentsWrites 均来自真实 JS 方法输出。独立 harness 逐字段复现证明期望非手填亦非测试自证。
- 范围边界（非 shim 造假，但覆盖窄）：FA/pool/writeBuffer/PM/strategy 卖路径/硬出口判定均以桩替代，**未执行任何真实 buy/sell/trade/signal 行、卡账本、门链、真实 FA/StrategyEngine**；`run_buy_evaluation` 仅记录 `buyFire`，`_evaluateSellPath` 恒 fail；`processedDataPoints=9` 是 input 带入后被 echo（`_runMainLoop` 不计算）；`counters.preFilterSkipped` 恒 0；`ExperimentStatsService` 只覆盖空交易 0 值；`tradeRows`/trades/signals/snapshots positions 恒空。故这些 fixture 只锁定主循环阶段时序/注册/毕业/失败/stop 语义，不能作为 T5/T6/T7 买/卖/执行/统计对拍证据。

---

## 3. Rust fixtures 测试验证

### 3.1 运行结果

```
$ cargo test --offline --manifest-path rust/Cargo.toml -p richer-backtest --test m2_t9_fixtures
running 9 tests
m2_t9_block_clock_replay ... ok
m2_t9_mainloop_failed_replay ... ok
m2_t9_stop_semantics_replay ... ok
m2_t9_mainloop_graduation_replay ... ok
m2_t9_mainloop_stages_replay ... ok
m2_t9_coverage_report_is_consistent_and_honest ... ok
m2_t9_tick_object_axes_replay ... ok
m2_t9_index_schema_and_parent_registration ... ok
m2_t9_pure_chain_order_scope_replay ... ok
test result: ok. 9 passed; 0 failed
```

### 3.2 严格性核对（含反证/篡改实验）

**真正严格的部分**：
- 事件序列逐字符串全等断言（`assert_events`，非集合/非子集）；`value_eq` 对象键集严格相等、数组等长逐位、字符串精确。
- `experimentsWrites`、`snapshots`（含 metadata JSON 字符串）、`tokenRows`、`faRegisterCalls`、`metrics`、`counters`、`graduatedTokens`、`noteGradCalls`、`errorMessage`、`finalStatusSet`、stop 各 case 的 `events/snapshots/experimentsWrites/isStopped/status/finalStatusSet` 均被断言。
- `clock.assert_consumed(&[])` 断言每个脚本化 ClockSite 队列耗尽（多调用会 exhausted 报错，少调用会 leftover 报错）；fail 退出/不回落系统钟在 `ScriptedClock` 实现层。
- 篡改反证（在快照临时改 expected 后重跑；已恢复并校验 sha）：
  - stages 事件改 1 字符 → fail
  - tick `price_bnb` 改 999 → fail
  - stop snapshot_time 改 → fail
  - pure windowScope expected 改 → fail
  - graduation events 改 → fail
  - failed experimentsWrites.status 改 completed → fail
  - clockScript `StatsCalculatedAt` +1000ms → fail
  - snapshot metadata 改 → fail

**发现的不严格/自证弱点**：

| 项 | 实测 | 影响 |
|---|---|---|
| **数值比较 `approx_eq` 相对 1e-9**（`m2_t9_fixtures.rs:56-62`；`value_eq` 所有 Number 走此路） | epoch ms ~1.7e12 → 容差 ±~1700ms：BlockClock `vts[3]` +1000ms **exit 0**、+2000ms fail；tick `timestamp` +1000ms **exit 0**；`faRegisterCalls[0].info.createdAtMs` +1000ms **exit 0** | spec「非浮点逐位」不满足；Rust 若在块钟 vt/tick 时间戳/createdAtMs 偏 1 秒，测试仍绿。字符串事件/快照/状态时间仍精确拦截，故非全局失守。 |
| `idScript` 未使用 | `clock_from_script` 只读 `clockScript`；测试未读 `idScript`、未构造 `ScriptedIdGenerator` | 当前 7 fixture 的 `idScript={}`，断言空转；未来非空 fixture 不会校验消费数/值 |
| 非断言 expected 字段 | `notes`、`blockIntervalMsRaw`（故意）、`tsRegressions`（tick load）、`memPull.rowIds`、`logs` 全文（仅锚） | 属观测/说明字段，但 `blockIntervalMsRaw` 与 tsRegressions 若变化不会被抓 |
| stop 4 case 共用同一 `ScriptedClock` | 每 site 队列 2 个相同值，4 case 串行消费，只在最后 `assert_consumed` | 站点值相同且跨 case 共享，理论上某 case 少消费/另一 case 多消费可相抵；各 case `snapshots/events` 仍抓缺失，风险低 |
| `T9Sink::calculate_stats` 硬编码全 0 | 非调用 Rust 真实 stats 计算（JS 侧真实 `ExperimentStatsService` 空表也全 0） | 本 fixture 不验证 stats 计算路径（归 T7/ST） |

### 3.3 互不相关/自证判断

- 事件流由 `T9Hooks`/`T9Sink` 记录，部分事件文本由 stub 触发；但调用序/次数/时机由真实 Rust `ReplayEngine` 主循环决定，且与 JS 真实 `_runMainLoop` 用独立 harness 复算出的 393/27/6 条事件逐条相同；`experimentsWrites`/`snapshots`/`tokenRows`/`faRegisterCalls` 由 Rust 引擎构造而非 hook 预置。因此**不是**「只检查结构/自证」；但覆盖对象明确为主循环骨架 + 新最小接口，不含真实交易/信号/门链/FA/策略。

---

## 4. 覆盖差集门验证

### 4.1 诚实结果

```
$ node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/qa-m2-t9-cov.json
registry cross-check: OK   matrix 29/7/119/490   registry 29/7/119/490
M2 fixtures: 14 (M2-T9 7), consistency=OK, schemaGaps=7
m2T9Independent coverage: 0/0/0/0 (missing 645)
m2BacktestAll coverage:   0/0/0/0
indirect M1/M3/M5:        29/7/119/490
union coverage:           29/7/119/490
report summary: INCOMPLETE (honest diff): m2T9Independent missing pt=29/spt=7/arms=119/keys=490;
  m2BacktestAll missing 29/7/119/490; indirect(M1/M3/M5) covered 29/7/119/490 (missing 0/0/0/0);
  union missing 0/0/0/0
exit=1
```

- `pass=false`、`complete=false`、`status=INCOMPLETE_DIFF`；`diff.m2T9Independent` 四段分别 29/7/119/490（总 645）；`diffCounts` 同时保留 all-M2 29/7/119/490 与 union 0/0/0/0。
- `m2T9Independent` 与 `indirectM1M3M5` 分区明确；`indirect.note` 明写「NOT counted as M2-T9 independent coverage」；union=0 只由 M1/M3/M5 真 fixture 支撑，未被冒充为 M2-T9 独立覆盖。
- `schemaGaps` 恰为 7 个既有 T2/T3/T4 fixture，缺 `clockScript`/`idScript`：`bt-quirk-case-count-null`、`bt-quirk-grad-tie`、`bt-quirk-window-absorb-order`、`bt-t2-source-meta-001`、`bt-t1-gate0-failfast-001`、`bt-t3-strategy-assembly-001`、`bt-t4-loop-001`。7 个 T9 fixture 三项字段齐全（`expectMode=exact`、`clockScript` 对象、`idScript` 对象）。
- 间接覆盖来源独立核对：pointTypes 29 来自 `classify_point_truth.json` 的 targetType（177 ops/30 target）；sellPointTypes 7 来自 `classify_sell_truth.json`（81 expect/7 types）；gateArms 119 来自 M3 factor-checks 8 文件 + M5；factorKeys 490 来自 `fa-t4e-keys-001.json` 的 fullKeyCount=490 且 fullKeysSha256=`07d95b…5039` 与实时 `new FA({}).getFactorKeys()` 实算 490 键 sha 完全一致（独立复算通过）。M5 engine index 当前 207 项，逐项 sha 校验通过。

### 4.2 篡改/缺项 fail 验证

| 篡改 | 结果 |
|---|---|
| M2 fixture 内容改 1 字节（sha 不符） | exit 1，`consistency=false`，报 `sha256 mismatch M2-T9/bt-t9-block-clock-001.json` |
| 删父 `fixture-index.json` 某 T9 条目 | exit 1，报 `unindexed M2 fixture file: M2-T9/bt-t9-stop-semantics-001.json` |
| T9 fixture `coverage.pointTypes.bogus_type` | exit 1，unknown coverage item |
| `coverage.pointTypes.normal=["no-such-fixture"]` | exit 1，unknown fixture reference |
| `rust/fixtures/engine/index.json` 某 sha 改 0 | exit 1（M5 consistency） |
| `doc/rust-migration/pointtype-arm-matrix.json` `versions.PT=PT999` | exit 1（registry cross-check version fail） |

### 4.3 报告与 registry/matrix/coverage 一致性

- **发现陈旧一行**：仓库提交版 `docs/rust-migration/gates/m2-coverage-report.json` 与当前快照重新生成的报告 `diff -u` **唯一差异**：
  - 提交版：`backtestCoverage.indirectM1M3M5.m5.consistency.indexCount = 184`
  - 当前树：`= 207`（`rust/fixtures/engine/index.json` 实有 207 个 fixture，合并自 `cea21e63a` 的 M5-T9 extended fixtures）
  - 根因：`1277569dc` 分支基于旧父提交 `19aeae2a2`（不含 `cea21e63a` 的 207 项），报告在合并前生成；`debd55510` 合并后未重新生成。registry/matrix/coverage 数值、`pass/status/diff` 均未受影响。`m2_t9_coverage_report_is_consistent_and_honest` 未核对 `indexCount` 与实际 engine index 长度，故未抓到。
- 除该字段外，报告的 `registryCrossCheck`（6 版本 PT333/SPT8/FP183/CF1/AF3/BPF3 与矩阵/实时注册表一致）、`m2Fixtures`（14、sha、schemaGaps）、`diff/diffCounts/summary` 与实时重跑一致；14 个 M2 fixture sha 与文件一致（独立复算）。

---

## 5. spec 改动与诚实性核对

改动范围（`git show 1277569dc -- backtest-engine.md`）：§7.2 A recorder 注记关闭「尚未落盘」、§7.3 录制工具注记、§10 T9 行交付锚、§11.4 确定性验收注记、§12.2 OQ#11 注记。

- **诚实部分**：§10 交付锚逐项与实际一致（7 fixture、9 测试、`INCOMPLETE_DIFF`、独立 0/0/0/0、差集 29/7/119/490、间接 29/7/119/490、union 0、schemaGaps 7、未完成缺口含独立 fixtures/182/真实端到端/UUID 站点）；§11.4 明写「小 fixture 录制完成；大窗待后续」；§12.2 明写「全站点/大窗仍待续」；§6.3 原始差集=0 要求未被修改/放宽。
- **过时/夸大表述（非阻断，需注记）**：
  1. §7.2 仍保留「未映射调用=录制器报错（不得漏记）」「按调用栈映射到 ClockSite/IdKind」「记录写入 clockScript/idScript」等契约；实际录制器对未知无参 Date 一律 `ObservationOnly` 不报错（本批 126 次 ObservationOnly 调用即走此路），未实现 IdKind 映射、`idScript` 恒 `{}`。虽然段首加了「本段要求保留为后续大窗/全站点录制的契约」，容易被读成已满足。
  2. §7.3 「`scripts/rust-parity/compare.cjs` 扩展支持 backtest fixture（逐位 + 观测范围）」——`compare.cjs` 仍为 136 行原样，无 backtest 支持；M2-T9 未触碰。
  3. §7.2 写「uuid.v4/crypto.randomUUID 仅被测模块调用栈」——实际为进程级全局 patch（录制进程内可接受）。
  4. §7.3 完整 skeleton 与 T9 fixture 实际字段（`input`/`expected`）不一致：T9 缺 `config/dbScript/settleScript/windowCreateTrace/graduationTrace/promiseAllFailureWinner/rosters/statsTradesPages/expect/observation`；schemaGaps 检查仅 3 键，未把该差异列为一个 gap。既有 M2 T2/T3/T4 同形，属沿用的轻量约定，建议在 §7.3 明确「M2 小切片轻量 schema」或补齐字段。
- §10/§11.4 的「M2-T9 独立覆盖为 0」是诚实披露，不构成虚报。

---

## 6. 已发现差异核对

| 差异 | 实测 | fixtures 处理 | 评估 |
|---|---|---|---|
| **JS `_status` 保持 `running` vs Rust `ReplayEngine.status`=`completed`/`failed`** | JS：`AbstractTradingEngine.start()` 置 RUNNING（L312）→ `_runMainLoop` 结束只写 DB 状态，不置 `_status`；Rust `ReplayEngine::run()` 末尾 `self.status=final_status`（`replay.rs:2326-2327`）。`experimentsWrites` payload 与日志锚两边一致；`get_stats().engine.status`（Rust `replay.rs:2840+`）会暴露差异（JS getStats L4816 报 running）。若随后 `stop()`：JS `_finalStatusSet` 路径置 STOPPED，Rust `final_status_set` 路径也置 stopped，二者一致。 | 三个 mainloop fixture 的 `expected` 不含 engine 内部 status；`notes` 明写差异「observed for Lead, not compared」；测试不比较；stop fixture 的 `status` 仅验证 stop 路径。 | **非阻断，但需注记/裁定**：DB 终态/log 是主要对外契约且一致；若 M2 后续把 `getStats()` 纳入对拍，则此差异可观测，且 `divergence.json` 目前无条目、spec §7.2 C 要求差异登记。建议补 spec 注记或 divergence（Lead 裁定 parity 或保留 Rust 终态）。 |
| **BlockClock `blockIntervalMs` JS 保留 raw 字符串 vs Rust `f64`** | JS `this.blockIntervalMs = blockIntervalMs` 原样（`'250'`/`'600'` 为 string）；仅用于数值运算与日志 `${...}ms`（string 与 number 插值同文案）；Rust `from_value` `ToNumber` 后存 f64。数值行为、报错文案、日志文案一致。 | fixture `constructResults` 同时记录 `blockIntervalMsNumeric` 与 `blockIntervalMsRaw`，`notes` 说明 raw 不比较；Rust 测试仅断言 numeric（+ 构造错误文案完整断言）。 | **非阻断（无行为差异）**：类型级内部差异已如实记录并不参与断言；若未来有 API 暴露 raw 类型，需要登记。 |
| `idScript`/随机路径 | 本批 fixture 均空且实际调用 0 次；recorder 有确定性 UUID/LCG 实现，但未写 idScript。 | 全部 `idScript:{}`；测试不读。 | 非阻断；属已自报缺口「真实 PortfolioManager/TradeSignal UUID 站点录制」，建议后续补。 |
| 观测字段 | JS `_runMainLoop`/`replayYield`/`_perf` 大量 `Date.now()`（stages 126 次）落 `ObservationOnly:"*"`；duration/yields 不入 expected；logs 仅锚。 | 合理按 §7.3 B3 移出 exact。 | 非阻断。 |
| 统计/signal/trade 路径 | 本批 mainloop fixture 交易/信号为空，stats 全 0 且 Rust sink 硬编码 0。 | 非本批范围。 | 非阻断；归 T5/T6/T7 覆盖缺口。 |
| fixture schema | 见 §5 第 4 点。 | `input`/`expected`；T9 补 `clockScript`/`idScript`。 | 非阻断；建议 spec/fixture 对齐。 |

---

## 7. 缺陷与缺口汇总

### 7.1 阻断级（本次小切片交付范围内）

- **无**。录制器幂等/确定性/零 DB 网络/真实 JS oracle、7 fixture sha、9 项 Rust 测试、覆盖门诚实 `INCOMPLETE_DIFF` 及 fail 行为均成立。

### 7.2 非阻断缺陷 / 需注记（建议修）

| ID | 问题 | 证据 | 建议 |
|---|---|---|---|
| **N1** | 提交版 `m2-coverage-report.json` 陈旧：`m5.consistency.indexCount=184` vs 当前 engine index 207 | §4.3；仅此一行差异，结论/覆盖率不变 | 合并后重新跑 `check-m2-coverage.cjs` 更新报告；测试补 `indexCount` 对账 |
| **N2** | Rust fixture 数值比较 `approx_eq` 相对 1e-9 对 epoch ms 容差 ±~1700ms | +1000ms 的 block `vts` / tick `timestamp` / `faRegisterCalls.createdAtMs` 篡改仍 pass；+2000ms fail（§3.2） | 对整数字段/时间戳改精确相等（或绝对容差 0 / 僅限非整数浮点）；block/tick 测试应精确比时间 |
| **N3** | 录制器未实现 spec §7.2 的完整站点映射与「未映射=报错」；`idScript` 未写入、测试未读取；`compare.cjs` backtest 支持未落地 | §2.3、§5 | 大窗/全站点录制前实现未知站点 fail-loud、IdKind 队列、测试消费断言；spec 注记同步 |
| **N4** | `--only` 未知 id 静默 success（写 0 + index） | §2.4 | 无匹配 id 时 exit 非零 |
| **N5** | engine `_status` 差异未进 `divergence.json`/spec 注记 | §6 | Lead 裁定：登记 divergence 或对齐/明确 getStats 非对拍面 |
| **N6** | T9 fixture 采用轻量 `input/expected` schema，缺 §7.3 完整字段；schemaGaps 仅检查 3 键 | §5 | §7.3 明确轻量 schema 或补齐字段；schemaGaps 检查 extended required keys |
| **N7** | 测试未断言 `expected` 中 `blockIntervalMsRaw` / `tsRegressions` / `idScript`；stop 4 case 共用时钟；B3 fixture notes 等非断言字段 | §3.2 | 补断言/每 case 独立时钟（低优先） |
| **N8** | 小挂点：`--check --only` 遇 unselected 篡改只报 `index.json drift` 不点名文件；index 无 `size` 字段 | §2.4/§2.5 | 可选改善报错信息/补 size（非 spec 强制） |

### 7.3 未完成缺口（诚实披露，完整 M2-T9 Gate 必须补齐）

1. **29/7/119/490 独立 fixtures 全缺**：无 `bt-pt-*`（29 pointType，含 inactive 激活对拍）、`bt-spt-*`（7 sellPointType+policy 覆盖）、`bt-arm-*`（119 门臂）、`bt-key-*`（490 因子键）；当前 M2-T9 与全部 M2 fixtures 的 `coverage` 均为空，独立差集 29/7/119/490（总 645）。
2. **覆盖只靠 M1/M3/M5 间接 fixture**（union=0），不能替代 spec §6.3「每条映射 fixtureId 真实存在并运行通过」的 M2 backtest 独立覆盖。
3. **真实交易/执行路径未录制**：本批 7 fixture 只覆盖 pure/block-clock/tick 装载/mainloop 阶段/毕业/失败/stop；没有真实 FA、StrategyEngine、门链、TradeSignal/Trade（UUID/executed_at）、PortfolioManager（费用/精度/快照非空）、实验统计（非空 trades/FIFO）、writeBuffer 重试/分批、TPA、硬出口、卖过滤等真实端到端对拍。
4. **182 代表窗口未录制**：w1~w4/金狗/大窗 warm+frozen 回放、signals/trades/snapshots/stats/metrics/counters/experiments writes 逐位对拍、大 fixture sha+路径索引、性能 benchmark 均未做。
5. **最终 Gate 真实 M1-T4 + M3 + M5 端到端未做**；spec 明确 oracle stub 结果不得计入 Gate。
6. **quirk 清单（§3.8）与全站点时钟/UUID 录制**未覆盖；`bt-quirk-*` 本批无新增。

---

## 8. 回归 / 静态纪律

| 检查 | 结果 |
|---|---|
| `cargo test --offline -p richer-backtest -p richer-engine` | **597 passed / 0 failed / 2 ignored**（ignored 为既有 perf benchmark：`bench_engine_load_rows`、`bench_gzip_stream_memory_shape`；62 个 test binary 结果行全部 ok） |
| `cargo test --offline -p richer-cli --test m2_t8_cli` | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check --offline -p richer-backtest -p richer-engine -p richer-cli --all-targets` | **exit 0，0 warning**（日志无 `warning`） |
| M2-T9 提交改动面 | `1277569dc` 仅 14 个文件：`record-backtest.cjs`、`check-m2-coverage.cjs`、7 fixture + index、parent `fixture-index.json`、`m2_t9_fixtures.rs`、`m2-coverage-report.json`、`backtest-engine.md`；**未改生产 JS/Rust 逻辑**，无 test-only helper 侵入生产 |
| 依赖/Cargo | `1277569dc`/`debd55510` 未改 `rust/Cargo.toml`/`Cargo.lock`/crate `Cargo.toml`；无新依赖 |
| 静态纪律 | Rust 测试无 `SystemTime`/`Uuid::new_v4`/`rand`/网络/DB/宿主路径；脚本无 `fetch`/http；fixtures 无绝对路径、无无偏移时间串；JS 仍 CJS、Rust 仍 `--offline` 可编译 |
| 隔离快照收尾 | 快照文件与 `855933b96` 对应 blob sha 比对一致（曾临时篡改的 fixture/index/matrix/report 均已恢复并核 sha MATCH）；编译 target 与临时输出目录已清理；main 工作树未改 |

---

## 9. 最终判定

- **M2-T9 小 fixture oracle 录制器 / 7 fixtures / 9 项 Rust 回放 / 覆盖差集门（诚实 `INCOMPLETE_DIFF`）**：**PASS**。
  - oracle 真实性：独立探针/独立 harness 逐字段复现，全部 expected 可追溯真实 JS 执行；
  - 确定性/零外部依赖：`--check` 两次 + 跨 TZ/cwd `--out` 逐字节一致、不写盘、干净 env 通过、无宿主路径/DB/网络；
  - 9 项测试严格覆盖事件序/行/写回/时钟消费，关键篡改均转红；
  - 覆盖门诚实（独立 0/0/0/0、差集 29/7/119/490、union 0 不冒充、篡改 fail）。
- **保留意见（非阻断，建议最终 Gate 前修）**：N1 报告 indexCount 陈旧（184→207）；N2 epoch ms 相对容差过宽；N3 站点映射/idScript 与 spec 契约存在差距；N4 `--only` 未知 id 静默成功；N5 `_status` 内部差异未登记 divergence；N6 fixture 轻量 schema 与 §7.3 完整骨架不一致；N7 部分字段未断言。
- **完整 M2-T9 验收**：**NOT PASS / INCOMPLETE_DIFF** —— 29/7/119/490 独立 fixtures、182 大窗 warm/frozen、真实 M1-T4+M3+M5 端到端 Gate、真实交易/信号/PM/UUID 站点录制与 quirk 全清单均未完成，不能把本次小切片 PASS 当作最终 Gate 证据。
