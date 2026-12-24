# QA 复验报告：M2 `richer-backtest` T2/T3/T4（B1–B5 + N1/N2 修复）

- **验证人**：rm-qa（独立复验）
- **日期**：2026-12-25
- **复验对象**：main `2f0614f7e`（修复 commit `1b773f38c`，merge `2f0614f7e` 含 QA 修复；T5–T7 独立分支不在本次范围）
- **参考规格**：`docs/rust-migration/specs/richer-backtest/backtest-engine.md` §2/§3/§4/§7/§10/§11；`tick-cache-writebuffer-stats.md` §2
- **上一轮报告**：`docs/rust-migration/gates/qa-m2-t2-t4-verification.md`（对象 `041519c09`）
- **隔离方式**：`git worktree add --detach /private/tmp/qa-m2-t2-t4-r2 2f0614f7e`；所有编译/测试/探针在 `/private/tmp/qa-m2-t2-t4-r2` 内执行，`CARGO_TARGET_DIR=/private/tmp/qa-m2-t2-t4-r2-target CARGO_BUILD_JOBS=2`；未修改 main 工作树代码/fixtures/spec；未 commit/push；仅新增本报告。
- **独立探针**：上一轮 18 项 probe 全部迁到新快照并适配新 `ReplayTick` 字段，另新增 9 项复验 probe（共 27 项；源码备份 `/private/tmp/qa-m2-t2-t4-r2/rust/crates/richer-backtest/tests/qa_m2_r2_probe.rs`，未入库）；运行日志 `/private/tmp/qa-m2-r2-probe-final.log`。

---

## 0. 结论摘要

**总体结论：FAIL（NEEDS-FIX，单点回归）——B1/B3/B4/B5/N2 指定项已闭合，B2 主干并发/失败语义已补齐；但 B2 修复引入 tick 多 chunk 累计 `maxTickRows` 护栏回归（新 blocking），且 N1 只修了一张接缝（`BacktestEngine::build_load_config` 仍丢失 `0/NaN`）。**

| 切片 / 项 | 复验结论 | 说明 |
|---|---|---|
| **T4 回放主循环骨架** | **PASS（附注）** | 原 T4 probes 全部保持通过；T4 文件仅改 preFilter None 与 `price_outlier` truthy 桥接；T5–T7 未实现边界核对通过 |
| **T3 初始化/装载管线（本切片修复项）** | **PASS（附注）** | B4 `token_tick_index` 同步、B5 两处 preFilter None、B2 groupA 全任务启动/mapPool 均通过；依赖 T2 tick loader 护栏回归需随 T2 修 |
| **T2 数据源/装载接缝** | **FAIL** | B1/B3/B5 通过、B2 启动语义通过；但 tick 多 chunk 累计 `maxTickRows` 护栏被新实现破坏（blocking）；N1 `BacktestEngine::build_load_config` 路径仍失败 |
| **整体 T2/T3/T4 切片** | **FAIL（NEEDS-FIX）** | 修复上述单项回归后可复验转 PASS；无其它 blocking |
| 产品回归测试 | **PASS** | 60 suites，**543 passed / 0 failed / 2 ignored**（backtest 127 / engine 416；2 ignored 为 `m2_perf` 手动 benchmark） |
| `richer-cli --test m2_t8_cli` | **PASS** | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine` | **PASS** | 0 warning（10.06s） |
| 静态纪律 / fixtures | **PASS（旧缺口仍在）** | 新增/改动生产文件 0 禁用项、0 直接 FS、0 legacy 服务调用；fixtures 未新增、sha256/无宿主路径全匹配 |

---

## 1. 独立复验记录

### 1.1 构建与测试

| 命令 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-backtest -p richer-engine --offline --no-fail-fast` | **EXIT 0；60 suites / 543 passed / 0 failed / 2 ignored** | `/private/tmp/qa-m2-r2-test.log`；backtest 127、engine 416；`m2_qa_b1_b5` 8/8 通过；`m2_t2_data_sources` 7、`m2_t2_t4_fixtures` 2、`m2_t3_pipeline` 5、`m2_t4_replay` 13、`m2_tick_cache` 13、`m2_t1_config_gate0` 21 全通过 |
| `cargo test -p richer-cli --offline --test m2_t8_cli` | **EXIT 0；16 passed / 0 failed** | `/private/tmp/qa-m2-r2-cli.log` |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --offline` | **EXIT 0；0 warning** | `/private/tmp/qa-m2-r2-check.log` |
| 独立 probe（27 项） | **25 passed / 2 failed（均为 spec 期望断言失败）** | `/private/tmp/qa-m2-r2-probe-final.log` |

### 1.2 独立 probe 结果（27 项）

**通过（25）**：上一轮 18 项中除两项外均转通过：
- 原失败项转绿：`qa_t3_prefilter_null_injection_when_no_ranges`、`qa_t2_window_nested_failure_winner_follows_completion_order`、`qa_t2_promise_all_helper_starts_all_tasks`、`qa_t3_pipeline_groupa_starts_all_tasks_before_failure`、`qa_t2_graduation_map_pool_starts_multiple_batches`、`qa_t2_tick_object_preserves_js_probe_shapes`、`qa_t2_window_sidecar_savedat_not_consumed_on_failed_fetch`、`qa_t3_token_tick_index_sees_patched_block_time_after_tpa`、`qa_t2_t3_max_tick_rows_preserved_through_load_config`（init 接缝）。
- 原通过项保持：`qa_t3_prefilter_some_ranges_injected`、`qa_t2_mappool_empty_and_input_order`、`qa_t2_ensure_ticks_block_time_zero_and_existing`、`qa_t2_frozen_tick_cache_zero_db_load_and_token_filter`、`qa_t3_gate0_phase_order_and_bundle_expectations`、以及 4 项 T4 probes（stage/failure/holdings/stop）。
- 新增 9 项中 7 项通过：
  - `qa_r2_b1_window_nested_failure_alt_completion_order`：换 completionOrder 反向仍返回对应首 settle leaf（非右优先硬编码）。
  - `qa_r2_b2_window_double_branch_starts_sibling_on_error`：左分支错误时右分支仍被查询（双分支都启动）。
  - `qa_r2_b2_map_pool_limit_and_rounds`：limit=2 首轮 2 槽都启动；首轮错不派发下一轮；次轮错时同轮兄弟仍启动。
  - `qa_r2_b2_tick_chunk_rounds_start_inflight_on_error`：tick 首 chunk 失败后本轮其余 4 chunk 仍启动、第二轮 chunk 不派发。
  - `qa_r2_b3_tick_raw_string_types_preserved`：`block_number:"100"`/`log_index:"2"`/`price_outlier:"yes"` raw 类型与 `to_json` 均保留。
  - `qa_r2_b5_replay_engine_prefilter_none`：`ReplayEngine::new` 开启 preFilter 无区间调用 `set_pre_filter(None)`。
  - `qa_r2_n2_success_savedat_clock_and_sidecar`：成功路径 `SidecarTokenMetaSavedAt` 恰消费 1 次，sidecar `savedAt` 写入时钟值。

**失败（2）**：
1. **`qa_r2_b2_tick_chunk_max_tick_rows_cumulative_guard`**：251 token（6 chunk，每 chunk 1 行）、`maxTickRows=2`，期望累计行数超限报 `回放 tick 总量超出分页保护上限（2）`；实际 `Ok` 返回 6 行（chunk calls=[50,50,50,50,50,1]）。
2. **`qa_r2_n1_build_load_config_max_tick_rows_raw`**：`parse_backtest_config` 得 `[]→0` / `"abc"→NaN`，但 `BacktestEngine::build_load_config` 后 `resolve_max_tick_rows` 均变 `1000000`。

---

## 2. B1–B5 / N1 / N2 逐项复验

| 项 | 状态 | 复验证据 / 结论 |
|---|---|---|
| **B1** 窗口嵌套双错 winner | **PASS** | `WindowFail` 携带 origin leaf id/rank 向根传播；我们原 probe（右右首 settle） + 反向 completionOrder probe 均返回对应 leaf 错误；T2 原 fixture/单测全过。 |
| **B2** Promise.all / `_mapPool` 并发与失败 | **PARTIAL → FAIL（回归）** | **通过**：`run_promise_all` 先启动全部任务再按 settle 序选 winner；`run_load_pipeline` groupA 失败时其余任务仍启动（probe 通过；研发测试亦更新）；graduation 用 `map_pool`，60 票第二批会派发；`map_pool` 首轮 `limit` 槽全启动、失败后不派发下一轮；tick chunk 首错后同轮其余 chunk 启动；窗口双分支错误时兄弟仍查询。**阻断回归**：`tick_source::fetch_rows_with_head` 改为每 chunk 独立 `local` 行缓冲（L307–L329），`load_chunk` 的 `guard(rows)`（L341–L342）只看本 chunk `local.len()` 不累计跨 chunk/同轮已成功行（也不再计入 `rows` 已合并量），导致多 chunk 场景 `maxTickRows` 累计护栏失效（见 probe 失败 1）。**残余**：`map_pool`/`probe_max_id`/tick chunk 是「整轮同步」模型，非按槽位补位 + 每任务 settleScript；轮内多错仍按输入序取错；窗口仍 DFS 顺序查询（仅吸收/错误排名按 completionOrder）；均属非本 probe 阻断但需登记。 |
| **B3** `load_wss_ticks` tick 对象 JS 形状 | **PASS（附注）** | `price_usd` 缺失→`Some(NaN)`；显式 null→None；`block_number/log_index` 原始值保留（null→Null，字符串保留），`price_outlier` raw Value（`"yes"` 保留，FA 消费经 `tick_price_outlier_truthy`）；`to_json` 输出匹配。附注：缺失 `block_number`/`log_index` 键时 `block_number_raw`/`log_index_raw` 落 `Null`（JS 为 undefined/JSON 省略键），为合成畸形输入边缘，未列阻断。 |
| **B4** TPA 后 `token_tick_index` 同步 | **PASS** | `run_load_pipeline` 改为先 `ensure_ticks_block_time(&mut ticks)` 再建 per-token index（init L755–L777）；probe 确认 index 行含 `block_time`、TPA 看到、`ensure_block_time_patched=1`；原 m2_t3 测试与新增 `b4_*` 通过。 |
| **B5** preFilter 无区间注入 None | **PASS** | `apply_fa_prefilter` 无区间分支现无条件 `set_pre_filter(None)`（init L851–L855）；`ReplayEngine::new` 同步（replay L847–L853）；两处独立 probe 均通过；原 `fa_prefilter_application_logs_exact_messages` 通过。 |
| **N1** `maxTickRows` 0/NaN | **PARTIAL（非阻塞残余）** | `BacktestConfig.max_tick_rows_raw` + `init::engine_load_config_from_backtest` 已保留原始 `[]`/`"abc"`（原 probe 与 `n1_*` 测试通过）。但 `BacktestEngine::build_load_config` 仍走 `.with_max_tick_rows(cfg.max_tick_rows)`（`engine.rs` L252–L255），把 0 当 falsy 回落 1e6、NaN 同回落；独立 probe 失败 2。原报告 N1 为非阻塞，但修复不完整。 |
| **N2** window sidecar savedAt 时钟顺序 | **PASS** | `load_token_metadata_from_window` 查询成功后才消费 `SidecarTokenMetaSavedAt` 并回写 `side.json.savedAt`（data_sources L502–L523）；失败 probe 无时钟消费，成功 probe savedAt 精确匹配 `/private/tmp` site clock；原 window sidecar 稳定测试通过。 |

---

## 3. 其他 N 项 / 残余缺口（未在本次修复中处理）

| 项 | 现状 |
|---|---|
| N3 窗口 trace 结构 | 未改：`WindowCreateTrace` 仍扁平 per-platform 列表 + 合成 `platform:start:end` leafId；count=0/失败 leaf 不进 leaves；与 spec per-platform map schema 存在差异。 |
| N4 pipeline 元数据/调度细节 | 未改：`run_load_pipeline` 仍按 settle/input order 顺序启动（不是 JS 输入序启动），无 `PromiseAllFailureWinner` 返回，`task_kind_from_id` 仍按字符串子串识别；`now_ms=0.0` 固定传 TickCache。 |
| N5 tick 平台顺序 | 未改：`load_wss_ticks` 仍 `order.reverse()` 串行跨平台，head 预取先于 cache/arg 校验。 |
| N6 `ReplayCounters.block_clock` | 未改：`replay.rs` 仍恒 `None`（无 pipeline report 入参）。 |
| N7 `drain_inflight` hook | 未改：每 tick/尾部无条件调用（JS 仅 inflight>0）。 |
| N8 `ReplayConfig` initialBalance | 未改：非有限值仍回落 100。 |
| N9 `getStats` 极端字段 | 未改：`window_start_ms=0` 与独立 `engine_id` fallback 边缘。 |
| N10 未实现文案 | 未改：`BACKTEST_UNIMPLEMENTED_MESSAGE` 仍写「本批仅交付 M2-T1…」。 |
| N11 attached running 状态 | 未改：`run_main_loop` attached 调 `run()`；`start()` 才写 running（CLI 边界约定待 T9 接线）。 |
| N12 其它边缘 | 未改：`Infinity` filter truthiness、Clock error 吞掉、invalid timestamp 序列化等。 |
| B2 残余调度 | `map_pool` 为整轮同步（非 JS worker 槽位实时补位）；`map_pool`/`probe_max_id` 无 settleScript 逐任务完成序；窗口查询仍顺序 DFS。建议在 T9 录制 fixture 前明确接受或补确定性调度器。 |
| Fixtures 覆盖 | 本次 fix **未新增任何 fixture**；既有 7 M2 + 5 eng-gate0 全部 sha256 匹配、无宿主路径；上一轮 §3.3 的缺失 fixture 清单（Q-CASE-1/promise-winner/mappool-empty/source-paging/empty-window/axis-tick-object/bt-t3-pipeline/bt-t3-tpa/bt-quirk-stalled45/bt-quirk-pt-all-disabled/blockclock-string/bt-t4-prune/bt-t4-graduation）仍未补齐；`bt-quirk-window-absorb-order` 仍未被测试执行；`bt-t4-loop-001` 仍仅 sanity 读取。 |
| T4 / T5–T7 边界 | T4 全量旧 probes 通过；`LoopHooks` 默认仍 neutral/fail、无 Buy/Sell/门链/真实 WriteBuffer+PM+Stats/CLI replay 接线；`run_main_loop` 未挂载仍 `UnimplementedMainLoop` fail-loud；`richer-cli` skeleton 16 测试证明未假装实现。 |

---

## 4. 结论与最小修复复验

- **T4**：**PASS**（无阻断，附着残余同上）。
- **T3**：本切片修复项 **PASS**（B2 groupA/mapPool、B4、B5 通过；无新 T3 阻断）。
- **T2**：**FAIL** —— 仅因 B2 新回归（多 chunk 累计 `maxTickRows` 护栏失效）及 N1 `build_load_config` 残余；B1/B3 通过。
- **整体 T2/T3/T4**：**FAIL（NEEDS-FIX）**，修下列最小项后可转 PASS：
  1. **B2 回归修复**：`DbTickSource::fetch_rows_with_head` 不得用独立 `local` 丢失累计计数。建议逐 chunk 执行时传入 `rows_so_far = rows.len() + local_so_far`（或 `guard_max_rows` 入参总累计），并在同轮已成功 chunk 合并后继续计入累计；同时保持同轮 in-flight 全部启动与首错返回语义。补一个多 chunk `maxTickRows` 单测/probe（当前仅单 chunk 覆盖）。
  2. **N1 残余**：`BacktestEngine::build_load_config` 使用 `cfg.max_tick_rows_raw.clone()`（或删除 `with_max_tick_rows` 重转）而不是 `cfg.max_tick_rows` f64；复跑 `qa_r2_n1_build_load_config_max_tick_rows_raw` 与 T1 `engine_validate_startup_load_seam...`。
  3. 建议同步登记 B2 残余「整轮同步而非槽位补位」及 N3/N4/N5/fixture 缺口；不要求本次 T5–T7 范围内实现。
  4. 复验命令：`cargo test -p richer-backtest -p richer-engine --offline`、`cargo test -p richer-cli --offline --test m2_t8_cli`、`RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --offline`、独立 27 probes（当前 2 fail 应转绿）。

---

## 5. 证据附件（临时文件，不入库）
- 隔离快照：`/private/tmp/qa-m2-t2-t4-r2`
- 产品全量测试：`/private/tmp/qa-m2-r2-test.log`
- CLI：`/private/tmp/qa-m2-r2-cli.log`
- 警告检查：`/private/tmp/qa-m2-r2-check.log`
- 独立 probe 源码：`/private/tmp/qa-m2-t2-t4-r2/rust/crates/richer-backtest/tests/qa_m2_r2_probe.rs`（仅隔离快照）
- 独立 probe 日志：`/private/tmp/qa-m2-r2-probe-final.log`
- main 新增仅：`docs/rust-migration/gates/qa-m2-t2-t4-reverify.md`
