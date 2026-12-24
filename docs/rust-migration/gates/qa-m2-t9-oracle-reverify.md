# M2-T9 QA 报告 N1–N7 修复 独立复验（main `83daede28`）

- 对象：main `83daede28`（含修复 commit `ff64e45c7`、合并 `4323b5364`；`ff64e45c7..83daede28` 对 M2-T9 文件无差异）
- 前序报告：`docs/rust-migration/gates/qa-m2-t9-oracle-verification.md`（基线 `855933b96`）
- 隔离快照：`/private/tmp/qa-m2-t9-r2`（`git archive 83daede28` 解包；node_modules 只读软链 `/private/tmp/qa-w5-deps/node_modules`，用完已删）
- 编译 target：`/private/tmp/qa-m2-t9-r2-target`（已清理）；工作仓库只读验证，只写本报告，未 commit/push
- 独立探针（均在快照外 `/private/tmp`，不依赖研发测试预期）：
  - `qa-r2-probe.cjs`（pure / block-clock / tick-object-axes 独立重算）
  - `qa-r2-probe-mainloop-parts.cjs`（`_registerToken` / `_createPortfolioSnapshot` / `_updateExperimentStatus` / stop 4 case）
  - `qa-r2-probe-loop.cjs`（独立 `_runMainLoop` harness：stages 393 事件 / graduation 27 / failed 6）
  - `qa-r2-rec-probe.cjs`（录制器未知 Date 站点、random/UUID fail-fast 反证）

## 1. 结论

**小范围判定：PASS。** 前序 N1–N7 非阻断项全部落实并经独立反证；录制器/7 fixtures/10 项 Rust 回放/覆盖差集门按诚实 `INCOMPLETE_DIFF` 范围通过。**无阻断级缺陷。**

**完整 M2-T9 验收仍为 NOT PASS / 未完成**：29/7/119/490 独立 fixtures、182 大窗 warm/frozen、真实 M1-T4+M3+M5 端到端 Gate、quirk 全清单/benchmark 仍未做（报告 `knownGaps`/spec §10 已如实列明）。

## 2. N1–N7 逐项独立复验

| 项 | 复验结果 | 证据 |
|---|---|---|
| **N1 报告 indexCount=207 / 与磁盘一致** | **PASS** | 独立重跑 `check-m2-coverage.cjs --report /tmp/qa-r2-cov.json`：`m5.consistency.indexCount=207`、`pass=false`、`status=INCOMPLETE_DIFF`、M2-T9 独立 0/0/0/0（missing 645）、all-M2 0/0/0/0、间接 M1/M3/M5 29/7/119/490、union 0；新生成报告与仓库 `docs/rust-migration/gates/m2-coverage-report.json` **逐字节一致**（`diff -q` 无差异）。Rust 测试已加磁盘对账：篡改报告 `indexCount=184` → `m2_t9_coverage_report_is_consistent_and_honest` exit 101；篡改 `knownDifferences=[]` → exit 101。 |
| **N2 严格数值比较（epoch ms/整数/时间零容差）** | **PASS** | `m2_t9_fixtures.rs` `num_eq` 改精确相等（无相对容差）；`value_eq`/`check_expected_pool`/compare 全部改 `num_eq`。独立篡改（已恢复并核 sha）：<br>· BlockClock `vts[3]` **+1000ms → exit 101**、**+1ms → exit 101**<br>· tick `timestamp` +1000ms → exit 101<br>· `faRegisterCalls[0].info.createdAtMs` +1000ms → exit 101<br>· 新增测试 `m2_t9_strict_numeric_comparator_rejects_1000ms_drift` 通过（同时用 `values_equal` 与 `value_eq` 反证）。 |
| **N3 未知 Date 站点 fail-fast；7 fixtures 可录** | **PASS（有残余宽放宽，见 §4）** | 独立探针：直接调用未知无参 `new Date()` → 抛 `unmapped no-arg Date/clock call site`；`withDeterministicEnv` 内 `Math.random` / `crypto.randomUUID` / `uuid.v4` 三路均抛 `random/UUID call` 错（不静默丢）。现有 7 fixtures：`--check` 两次 `OK: 7 generated fixtures, index byte-identical (index 7)`、mtime/sha 未变；`TZ=Asia/Shanghai` 与 `TZ=America/New_York` 两次 `--out` 逐字节一致且与仓库 fixtures/index 相同；`env -i` 干净环境 exit 0。index 测试断言全部 `idScript={}`（篡改加 `Signal` → exit 101）。 |
| **N4 未知 `--only` exit1** | **PASS** | `--only does-not-exist` → exit 1，报 `no fixture matches ... (known: ...)`；`--check --only does-not-exist` → exit 1；已知 `--only bt-t9-stop-semantics` → exit 0 且产物与仓库逐字节一致。 |
| **N5 `engine._status` / BlockClock raw / idScript 差异留痕** | **PASS** | 覆盖报告新增 `knownDifferences` 3 条（`M2-T9-KD-STATUS`、`M2-T9-KD-BLOCKCLOCK-RAW`、`M2-T9-KD-IDSCRIPT`）与 `knownGaps` 5 条；spec §7.2 A 增补小 fixture 实现状态、§7.3 增补轻量 schema/compare 待后续、§10 T9 增补 `knownDifferences` 引用与三条差异留痕（明确「待 Lead 裁定/登记 divergence，未自行改生产」）；stages/graduation/failed fixture `expected.notes` 均补「pending Lead divergence registration」。报告 `knownDifferences` 非空有 Rust 断言。 |
| **N6 schema / compare 标注** | **PASS（部分为诚实标注）** | 报告新增 `m2Fixtures.schemaConvention`（轻量 schema 12 键）与每个 fixture `schemaMode`；`check-m2-coverage` 按 lightweight/full 两套必填键检查：T9 7 个全部 `lightweight`、`schemaOk=true`、`schemaGaps=[]`；7 个既有 T2/T3/T4 仍列 gaps（其中 `bt-t1-gate0-failfast-001` 因带 `config` 判 full，gaps=missing clockScript/idScript/dbScript/settleScript；其余 6 个 lightweight gaps=missing clockScript/idScript）。篡改 T9 fixture 删 `input` → schemaGaps 新增 `missing input` 且 sha 不符 exit 1。spec §7.3 明确轻量 schema 字段集合；`compare.cjs` backtest 支持在 spec 与报告 `knownGaps` 明标「待后续/未落地」——实测 `compare.cjs` 仍无 backtest 逻辑（与标注一致，不再虚称已落地）。 |
| **N7 expected 字段与 per-case clockScript/耗尽断言** | **PASS（有 1 处计数级残余，见 §4）** | · `blockIntervalMsRaw`：篡改 string `"250"→"251"` → exit 101；numeric `450→449` → exit 101；测试断言 numeric 与 raw-string 数值强转一致。<br>· `tsRegressions`：测试新增 Rust 侧按 `out.ticks` 相邻 timestamp 倒退计数并与 expected 对账（fixture 值 1/1/0/1，非全 0），篡改 `full_chain_order` 1→0 → exit 101。<br>· `idScript={}`：全部断言为空（非空 → exit 101）。<br>· stop：fixture 4 case 各带独立 `clockScript`（already_final `{}`；mid_run_empty/mid_run_pending_flush 各含 `StopSnapshotTime/UpdatedAt/StoppedAt`；already_stopped `{}`），顶层保留聚合脚本；测试每 case 新建 `ScriptedClock` 并做 per-case `assert_consumed(&[])` + 顶层聚合计数对账。篡改：case `mid_run_empty` 脚本值 +1s → exit 101；case 加多余站点 `ExtraSiteStub`（多消费/未消费）→ exit 101；顶层聚合 count 不匹配 → exit 101。 |

## 3. 回归与静态纪律

| 检查 | 结果 |
|---|---|
| 录制器 `record-backtest.cjs --check` 两次 | **exit 0**，`OK: 7 generated fixtures, index byte-identical (index 7)`，fixture sha/mtime 未变；`--check` 不写盘 |
| 跨 TZ / cwd `--out` | `TZ=Asia/Shanghai`（cwd 快照）与 `TZ=America/New_York`（cwd /private/tmp）输出逐字节一致且与仓库 7 fixtures + index 相同 |
| `env -i` 干净环境 `--check` | exit 0，一致 |
| `cargo test --offline -p richer-backtest --test m2_t9_fixtures` | **10 passed / 0 failed**（0.02s） |
| `cargo test --offline -p richer-backtest -p richer-engine` | **599 passed / 0 failed / 2 ignored**（64 个 test binary 结果行全部 ok；ignored 为既有 perf benchmark） |
| `cargo test --offline -p richer-cli --test m2_t8_cli` | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check --offline -p richer-backtest -p richer-engine -p richer-cli --all-targets` | **exit 0，0 warning** |
| 独立 JS oracle 复算 | pure / block-clock / tick-object-axes / mainloop-parts / independent loop（stages 393、graduation 27、failed 6）全部与更新后 fixture expected 一致 |
| fixtures / index / 父索引 | 7 fixture + index sha256 独立复算全一致；父 `fixture-index.json` 7 条 sha/file/slice 一致；无宿主路径；22 个去重时间串全带 `Z`；恢复篡改后与 `83daede28` blob 逐文件 MATCH |
| 改动面 / 依赖 | `ff64e45c7` 11 文件全为 docs/scripts/fixtures/test；**无生产 JS/Rust 改动**，无 Cargo/Cargo.lock/Cargo.toml 变更；`ff64e45c7..83daede28` 对 M2-T9 相关文件零差异 |
| 静态纪律 | Rust 测试无 `SystemTime`/`Uuid::new_v4`/`rand`/网络/DB/宿主路径；fixtures 无绝对路径；`--offline` 可编译；临时 target/软链已清理 |

## 4. 残余非阻断观察项

1. **N3 allowlist 仍偏宽（低风险）**：`classifyNoArgCall` 允许栈内含 `_runMainLoop` 的任何无参 Date/Date.now 走 `ObservationOnly`。独立探针确认：在名为 `_runMainLoop` 的函数栈内调用未知 helper 的 `new Date()` 仍返回冻结值并记 `ObservationOnly`（不抛错）。直接未知站点与 random/UUID 已 fail-fast；当前 7 fixtures 中 `_runMainLoop` 栈下的无参 Date 均为真实观测/计时调用。若后续 mainloop 调用新的非观测计时型服务，该宽放宽可能静默吸收。
2. **N2 数值比较全局改为精确相等（含浮点）**：比 spec「浮点默认 1e-9 comparator」更严；当前 7 fixtures 所有数值均为整数或两端同源 f64 字面量，全部逐位相等。后续引入计算型浮点 fixture 时需显式声明容差，避免误红。
3. **N7 stop 顶层 `clockScript` 聚合对账仅比计数不比值**：把顶层 `StopSnapshotTime` 值统一 +1s（case 内脚本不动）测试仍 pass；per-case 脚本值/消费与快照/状态输出已由真实断言覆盖，顶层字段仅作聚合留痕。建议后续补值对账或删顶层重复字段（非阻断）。
4. **Fixture notes 文案微小陈旧**：`bt-t9-block-clock-001` notes 仍写 `blockIntervalMsRaw ... not asserted`，而测试现已对 raw numeric / raw-string 强转数值断言（类型保留仍未断言）；报告 `knownDifferences` 描述是准确的。建议同步 notes 一句（非阻断）。
5. **既有已声明缺口（未变，不计入本次小范围 PASS 的完成面）**：M2-T9 独立覆盖 0/0/0/0（差集 29/7/119/490，缺 `bt-pt-*`/`bt-spt-*`/`bt-arm-*`/`bt-key-*`）；`compare.cjs` backtest 支持仍未落地；182 w1~w4/金狗大窗 warm+frozen 未录制；真实 M1-T4+M3+M5 端到端 Gate 未做；全站点 IdKind/idScript 录制未实现（当前 random/UUID fail-fast、`idScript={}` 断言）；M2 小 fixture 仅覆盖主循环骨架/注册/毕业/失败/stop 与 pure/block/tick 轴，未覆盖真实交易/信号/FA/策略/门链/统计非空路径。

## 5. 最终判定

- **N1–N7 修复复验：PASS**（全部 7 项按预期落实；独立探针与篡改反证通过；无阻断项）。
- **小范围交付（录制器 + 7 fixtures + 10 项回放 + 覆盖差集门，诚实 `INCOMPLETE_DIFF`）：PASS**。
- **完整 M2-T9 端到端/全量覆盖 Gate：NOT PASS（未完成，`INCOMPLETE_DIFF`）**——须待独立覆盖 fixtures、182 大窗、真实端到端 Gate 与全站点录制补齐。
