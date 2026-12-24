# QA 复验 2 报告：M2 `richer-backtest` T2/T3/T4（B2 回归 + N1 残余修复）

- **验证人**：rm-qa（独立复验 2）
- **日期**：2026-12-25
- **复验对象**：main `b0e5378b5`（修复 `895c31d3d` B2/N1；`9e7aacceb` Cargo.lock；树内含 `51c975fff`/`24613ad67` T5/T7 新代码；T6 未完成、T5/T6/T7 另行 QA，不属本次范围）
- **参考规格**：`backtest-engine.md` §2/§3/§4/§7/§10/§11；`tick-cache-writebuffer-stats.md` §2
- **前序报告**：`qa-m2-t2-t4-verification.md`（`041519c09`）、`qa-m2-t2-t4-reverify.md`（`2f0614f7e`）
- **隔离方式**：`git worktree add --detach /private/tmp/qa-m2-t2-t4-r3 b0e5378b5`；编译/测试/探针均在该快照，`CARGO_TARGET_DIR=/private/tmp/qa-m2-t2-t4-r3-target CARGO_BUILD_JOBS=2`；未改 main 代码/fixtures/spec，未 commit/push，仅新增本报告。
- **独立探针**：复验 2 快照 `rust/crates/richer-backtest/tests/qa_m2_r3_probe.rs`（前两轮 27 项 + 4 项新边界项，共 **31 项**，未入库）；日志 `/private/tmp/qa-m2-r3-probe.log`。

---

## 0. 结论摘要

**T2 / T3 / T4 切片：PASS（无 blocking；残余项均为非阻塞，见 §3）。**

| 维度 | 结论 | 证据 |
|---|---|---|
| B2 累计 `maxTickRows` 回归 | **PASS（闭合）** | 251 token / 6 chunk / `maxTickRows=2` 报错；恰等 100 token/2 chunk/2 允许；150 token/3 chunk/2 拒绝；300 token/6 chunk/max=5 跨轮拒绝；prior_row_count 边界通过；同轮 in-flight/失败语义 probes 保持通过 |
| N1 `build_load_config` raw `maxTickRows` | **PASS（闭合）** | `BacktestEngine::build_load_config` 与 `init::engine_load_config_from_backtest` 对 `[]→0`、`"abc"→NaN` 一致；两 seam bit 相等；原 init 路径 probe 与 T1/N1 测试全过 |
| B1/B3/B4/B5/N2 保持闭合 | **PASS** | 前两轮全部相关 probes 转绿并保持；B1 两种 completionOrder、B3 raw 形状、B4 index block_time、B5 两处 None、N2 失败/成功 savedAt 均通过 |
| 原 T2/T3/T4 probes | **PASS** | 27 项全通过；新增 4 项 B2/N1 边界项全通过（31/31） |
| 产品回归测试 | **PASS** | 62 suites，**553 passed / 0 failed / 2 ignored**（backtest 137 / engine 416；ignored 为 `m2_perf` 手动 benchmark） |
| `richer-cli --test m2_t8_cli` | **PASS** | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine` | **PASS** | 0 warning（8.67s） |
| 静态纪律 / fixtures / T5-T7 回归 | **PASS（附注）** | T2–T4 与 T5/T7 新生产文件 0 禁用项、0 legacy 服务调用；M2 fixtures hash/无宿主路径全匹配；`m2_t5_buy_path` 3、`m2_t7_execution` 5、T2/T3/T4 原测试全通过，无回退 |

---

## 1. 复验记录

### 1.1 命令与测试

| 命令 | 结果 | 日志 |
|---|---|---|
| `cargo test -p richer-backtest -p richer-engine --offline --no-fail-fast` | **EXIT 0；62 suites / 553 passed / 0 failed / 2 ignored** | `/private/tmp/qa-m2-r3-test.log` |
| `cargo test -p richer-cli --offline --test m2_t8_cli` | **EXIT 0；16 passed / 0 failed** | `/private/tmp/qa-m2-r3-cli.log` |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --offline` | **EXIT 0；0 warning** | `/private/tmp/qa-m2-r3-check.log` |
| 独立 probe（`qa_m2_r3_probe`，31 项） | **EXIT 0；31 passed / 0 failed** | `/private/tmp/qa-m2-r3-probe.log` |
| `QA`/`T5`/`T7`/M2 相关单测 | **全绿** | `m2_qa_b1_b5` 10、`m2_t2_data_sources` 7、`m2_t2_t4_fixtures` 2、`m2_t3_pipeline` 5、`m2_t4_replay` 13、`m2_t5_buy_path` 3、`m2_t7_execution` 5、`m2_tick_cache` 13、`m2_t1_config_gate0` 21 |

### 1.2 B2 回归独立 probe（均通过）

- `qa_r2_b2_tick_chunk_max_tick_rows_cumulative_guard`：251 token（6 chunk，每 chunk 1 行）+ `maxTickRows=2` → 报错（上一轮失败项已转绿）。
- `qa_r3_b2_max_tick_rows_exact_limit_and_over_limit`：100 token（2 chunk/2 行）恰等 `max=2` 允许；150 token（3 chunk/3 行）超线拒绝。
- `qa_r3_b2_max_tick_rows_multi_round_boundary`：300 token（6 chunk）、`max=5`：首轮 5 行恰等允许，次轮累计 6 行拒绝；全部 6 chunk 均被查询。
- `qa_r3_b2_max_tick_rows_prior_row_count_boundary`：`DbTickSource` `prior=1 + 1 == max2` 允许；`prior=2 + 1 > 2` 拒绝。
- `qa_r2_b2_tick_chunk_rounds_start_inflight_on_error`：首 chunk 3 次重试失败后，本轮其余 4 chunk 仍启动、下一轮 chunk 不派发（in-flight 语义未被累计 guard 破坏）。
- 其余 B2 probes 保持通过：`run_promise_all` 全任务启动、groupA 失败后 ticks 任务仍启动、graduation 第二批派发、`map_pool` limit/轮次、窗口双分支错误时兄弟仍查询、tick chunk 轮次语义。
- **实现核对**：`fetch_rows_with_head` 在每轮结果合并后调用 `self.guard(&rows)`（`tick_source.rs` L325–L329），`guard` 计入 `prior_row_count + rows.len()`；单 chunk 内部仍有局部 guard，不叠加错算（同轮合并后总累计检查，恰等允许、>拒绝）。

### 1.3 N1 独立 probe（均通过）

- `qa_t2_t3_max_tick_rows_preserved_through_load_config`：`init::engine_load_config_from_backtest` 保留 `[]→0` / `"abc"→NaN`。
- `qa_r2_n1_build_load_config_max_tick_rows_raw`：`BacktestEngine::build_load_config` 同样保留 `0/NaN`（上一轮失败项转绿）。
- `qa_r3_n1_build_load_config_parity_with_init`：两 seam 的 `resolve_max_tick_rows` 结果 bit 级一致，`[]` 均 0、`"abc"` 均 NaN。
- T1 `engine_validate_startup_load_seam...` 与 T2 原 maxTickRows 测试均通过。

### 1.4 B1–B5 / N2 与原 T4 probes（31/31 通过）

- B1：`qa_t2_window_nested_failure_winner_follows_completion_order` + `qa_r2_b1_window_nested_failure_alt_completion_order`（正反 completionOrder）均正确；窗口双分支兄弟启动 probe 通过。
- B3：`qa_t2_tick_object_preserves_js_probe_shapes` + `qa_r2_b3_tick_raw_string_types_preserved` 通过（缺失 `price_usd→NaN`、null/字符串 raw、`price_outlier:"yes"` raw 与 `to_json`）。
- B4：`qa_t3_token_tick_index_sees_patched_block_time_after_tpa` 通过。
- B5：`qa_t3_prefilter_null_injection_when_no_ranges`、`qa_t3_prefilter_some_ranges_injected`、`qa_r2_b5_replay_engine_prefilter_none` 通过。
- N2：失败无 Clock 消费 probe + 成功 sidecar savedAt probe 通过。
- T4：stage order/dust/fallback/completion、failed payload、holdings 插入序、stop 语义 4 项 probe 全通过；T4 主循环行为未被 T5/T7 新代码回退。

### 1.5 静态纪律 / fixtures / T5-T7 新代码检查

| 检查 | 结果 |
|---|---|
| T2–T4 改动/新增生产文件禁用项扫描（T2–T4 文件 + `backtest_runtime.rs`/`backtest_exec.rs`/`backtest_io.rs`/`write_buffer.rs`） | **0 命中**（无 `.unwrap()/.expect(/panic!/unreachable!/unsafe/SystemTime/Uuid/rand/std::env/网络`）；T2–T4 文件无直接 `std::fs`；无 legacy 服务构造/调用（仅注释） |
| M2 fixtures（`rust/fixtures/backtest/M2-T2/M2-T3/M2-T4` + `eng-gate0-*`） | 本次 fix 未新增/修改 M2 fixtures；全部 sha256 与 `fixture-index.json` 一致；无 `/Users/`、`/private/tmp`、`/home/` 宿主路径 |
| T5/T7 新代码对既有测试/fixture 影响 | `m2_t5_buy_path` 3、`m2_t7_execution` 5 通过；T2/T3/T4/M2-tick-cache 原测试全通过；M2 fixtures 与 `m2_t2/t3/t4` 测试文件相对 `2f0614f7e` 无改动 |
| T5–T7 边界 | T5/T7 新代码已进入树内但本次不评；T6 仍未完成；`run_main_loop` 未挂载路径仍 fail-loud，CLI skeleton 16 测试通过；T4 生产 hooks/runtime 边界未被伪装为完整 T6 |

---

## 2. 前序阻断项闭合状态

| 项 | 状态 |
|---|---|
| B1 窗口嵌套双错 winner | **CLOSED** |
| B2 Promise.all/_mapPool 并发/失败 + 本轮 chunk 累计 maxTickRows 回归 | **CLOSED**（独立边界 probes + 原 in-flight probes 均通过） |
| B3 tick 对象 JS 形状 | **CLOSED**（附注：缺失 `block_number`/`log_index` 键仍落 raw Null，边缘非阻塞） |
| B4 TPA 后 token_tick_index block_time | **CLOSED** |
| B5 preFilter None 两处 | **CLOSED** |
| N1 maxTickRows 0/NaN（init + engine 两 seam） | **CLOSED** |
| N2 savedAt 时钟顺序 | **CLOSED**（失败零消费、成功恰一次、侧车值正确） |

---

## 3. 残余项（全部非阻塞，T2/T3/T4 PASS 不阻断）

| 项 | 说明 |
|---|---|
| B2 调度模型残余 | `map_pool`/`probe_max_id`/tick chunk 为「整轮同步」确定性模型（非 JS worker 槽位实时补位）；无 per-task settleScript，轮内多错按输入序；窗口查询仍 DFS 顺序、仅吸收/错误排名按 completionOrder；`run_load_pipeline` 启动序按 settle/input order、无 `PromiseAllFailureWinner` 对象返回、`task_kind_from_id` 仍按子串识别、`now_ms=0.0`。均不改变本次已验证的启动/winner/输出语义，建议 T9 录制前登记或补调度器。 |
| B3 边缘 | 缺失 `block_number`/`log_index` 时 raw 落 Null 而非 JS undefined/JSON 省略键（DB `TICK_SELECT_COLUMNS` 恒有键）；非阻断。 |
| 前序 N3–N12 | 未在本次修复：窗口 trace per-platform schema/叶 id 生成、平台反向顺序（N5）、`ReplayCounters.block_clock` 恒 None（N6）、`drain_inflight` 无条件调用（N7）、`ReplayConfig` initialBalance 非有限回落 100（N8）、getStats 极端时间/ID（N9）、未实现文案过期（N10）、attached running 状态（N11）、极端 Clock/filter/timestamp 边缘（N12）。 |
| Fixtures 覆盖 | 既有 M2 fixtures 完整/未破坏；前序 §3.3 缺失 fixture 清单仍待补：`bt-quirk-case-limit1000`、promise-winner、mappool-empty、source-paging、empty-window、axis-tick-object、`bt-t3-pipeline-001`、`bt-t3-tpa-ticktime-001`、`bt-quirk-stalled45`、`bt-quirk-pt-all-disabled`、`bt-quirk-blockclock-string`、`bt-t4-prune-001`、`bt-t4-graduation-001`；`bt-quirk-window-absorb-order` 未执行、`bt-t4-loop-001` 仅 sanity。 |
| T5/T6/T7 | T5/T7 新代码通过本次树内回归，但属另行 QA；T6 仍未完成，不在本次结论内。 |

---

## 4. 结论

- **T2：PASS**；**T3：PASS**；**T4：PASS**；**整体 M2 T2/T3/T4 切片：PASS**。
- B1–B5 + N1/N2 全部闭合，独立 31 probes 全绿，产品回归 553 测试、CLI 16、`-D warnings` 0 warning、静态纪律与 M2 fixtures 检查通过；T5/T7 新代码未造成既有 T2–T4 测试/fixture 回退。
- 残余项为非阻塞，按 §3 留档；T5/T6/T7 另行 QA。

---

## 5. 证据附件（临时文件，不入库）
- 隔离快照：`/private/tmp/qa-m2-t2-t4-r3`
- 产品全量测试：`/private/tmp/qa-m2-r3-test.log`
- CLI：`/private/tmp/qa-m2-r3-cli.log`
- 警告检查：`/private/tmp/qa-m2-r3-check.log`
- 独立 probe 源码：`/private/tmp/qa-m2-t2-t4-r3/rust/crates/richer-backtest/tests/qa_m2_r3_probe.rs`（仅隔离快照）
- 独立 probe 日志：`/private/tmp/qa-m2-r3-probe.log`
- main 新增仅：`docs/rust-migration/gates/qa-m2-t2-t4-reverify2.md`
