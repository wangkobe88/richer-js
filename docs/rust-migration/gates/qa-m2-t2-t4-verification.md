# QA 独立验证报告：M2 `richer-backtest` T2/T3/T4 切片

- **验证人**：rm-qa（独立验证）
- **日期**：2026-12-25
- **验证对象**：main commit `041519c09`（merge） / 实现 commit `642313144`
- **参考规格**：
  - `docs/rust-migration/specs/richer-backtest/backtest-engine.md` §2/§3（T2/T3 装载、三通道、sidecar、TickCache 接缝、BlockClock）、§4（主循环全序/收尾/stop）、§7（确定性注入/fixture 协议）、§10（T2/T3/T4 范围）、§11（验收）
  - `docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md` §2（S1–S4 权威；cache/sidecar 接缝）
- **隔离方式**：`git worktree add --detach /private/tmp/qa-m2-t2-t4 041519c09`；所有编译/测试/探针在 `/private/tmp/qa-m2-t2-t4` 内执行，`CARGO_TARGET_DIR=/private/tmp/qa-m2-t2-t4-target CARGO_BUILD_JOBS=2`；未修改 main 工作树代码/fixtures/spec；未 commit/push；仅创建本报告。
- **独立探针**：自写 `qa_m2_t2_t4_probe.rs`（18 项，存于 `/private/tmp/qa-m2-t2-t4-probe.rs.bak`，未入库），全部为 JS/spec 期望断言；日志 `/private/tmp/qa-m2-t2-t4-probe2.log`。未只信研发单测。
- **范围约束**：零真实 DB/网络/系统时钟/随机；T5/T6/T7 未实现不作为 T2/T3/T4 阻断项，但逐项核对边界与残余。

---

## 0. 结论摘要

**总体结论：FAIL（NEEDS-FIX）——T4 骨架 PASS；T2/T3 存在 5 项 blocking parity 缺陷，修复并补 fixture 后可复验。**

| 维度 | 结论 | 一句话 |
|---|---|---|
| `cargo test -p richer-backtest -p richer-engine --offline` | **PASS** | 57 suites，528 passed / 0 failed / 2 ignored（backtest 119 pass / engine 409 pass；ignored 2 为 `m2_perf` 手动 benchmark） |
| `richer-cli --test m2_t8_cli` | **PASS** | 16 passed / 0 failed |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine` | **PASS** | 0 warning（9.38s） |
| 生产静态纪律（新增/改动文件） | **PASS** | 无 `.unwrap()/.expect(/panic!/unreachable!/unsafe/SystemTime/Uuid/rand/std::env/网络`；无直接 std::fs；无 legacy 服务构造/调用（仅注释） |
| **T2 数据源与装载接缝** | **FAIL** | 窗口嵌套失败 winner 错、tick 对象组装偏离 JS 形状、Promise.all/_mapPool 并发失败语义未实现；成功路径与 Q-CASE/graduation/frozen probe 通过 |
| **T3 初始化与装载管线** | **FAIL** | `token_tick_index` 在 TPA 补写 `block_time` 后仍是旧快照；`apply_fa_prefilter` 无区间时漏注入 `null`；groupA 失败不启动其余任务；其余 Gate0/策略数组/BlockClock/TPA 顺序 probe 通过 |
| **T4 回放主循环骨架** | **PASS（附注）** | 主循环阶段序/注册/毕业消费/stop/failed payload/getStats/持仓序独立 probe 通过；仅余非阻塞接口/统计字段缺口，T5–T7 未实现边界核对通过 |
| **fixtures / fixture-index** | **FAIL（覆盖缺口，非阻塞性见 §3）** | 7 个 M2 fixtures + 5 个新 eng-gate0 schema 合法、sha256 全匹配、无宿主路径；但 §10 要求的多项 fixture 缺失，`bt-quirk-window-absorb-order` 未被测试执行，`bt-t4-loop-001` 仅结构 sanity |
| 独立探针 | **9 通过 / 9 暴露偏离（期望失败）** | 18 项 probe 覆盖 T2/T3/T4；失败项即 §2 blocking/§3 非阻塞证据 |

> 判定口径：按 §7.2 B/§3.3/§3.7/§11 的 JS 逐位 parity 与确定性协议要求；若 Lead 将并发逻辑执行器或非 DB 合法形状输入明确降级为后片范围，可调整个别项等级，但当前实现与 spec 文本不一致。

---

## 1. 独立验证记录

### 1.1 构建与测试（隔离快照）

| 命令/检查 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-backtest -p richer-engine --offline --no-fail-fast` | **EXIT 0；528 passed / 0 failed / 2 ignored** | `/private/tmp/qa-m2-t2-t4-test-final.log`；backtest 119 + engine 409；2 ignored=`bench_engine_load_rows`/`bench_gzip_stream_memory_shape`（`#[ignore]` 手动 perf） |
| T2/T3/T4 新单测 | **27 passed** | `m2_t2_data_sources` 7、`m2_t2_t4_fixtures` 2、`m2_t3_pipeline` 5、`m2_t4_replay` 13；另 `m2_tick_cache` 13 为既有权威切片 |
| `cargo test -p richer-cli --offline --test m2_t8_cli` | **EXIT 0；16 passed / 0 failed** | `/private/tmp/qa-m2-t2-t4-cli.log` |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --offline` | **EXIT 0；0 warning** | `/private/tmp/qa-m2-t2-t4-check.log` |
| 独立 probe（18 项） | **9 pass / 9 fail（均为 spec 期望断言失败，证据见下）** | `/private/tmp/qa-m2-t2-t4-probe2.log` |

> 备注：首次全量运行因我在隔离快照误删 `docs/rust-migration/pointtype-arm-matrix.json` 导致 `m2_t1_config_gate0` 覆盖测试 `read_to_string` 失败；从 commit 恢复该文件后重跑得到上述 528 passed / 0 failed 干净结果。该失败属隔离快照操作，非产品缺陷。

### 1.2 独立 probe 明细（自写，非研发单测）

**通过项（9）**：
- `qa_t3_prefilter_some_ranges_injected`：有区间时 `setPreFilter(Some)` 注入正确。
- `qa_t2_mappool_empty_and_input_order`：空输入 0 query、`map_pool([1,2,3],2)` 输入序结果正确。
- `qa_t2_ensure_ticks_block_time_zero_and_existing`：`timestamp=0` 补 `1970-01-01T00:00:00.000Z`、已有 `block_time` 不覆盖、幂等。
- `qa_t2_frozen_tick_cache_zero_db_load_and_token_filter`：frozen cache 零 DB、`processed_data_points` 按 `kept.length` 补计、`source=frozen` 日志。
- `qa_t3_gate0_phase_order_and_bundle_expectations`：config Gate0 先于 repo 读；未知模块标准错先于 E3/E4；E2 先于标准校验；U1+signalGate 的 `Unified`/position id 排除/stalled=45。
- `qa_t4_stage_order_dust_fallback_and_completion`：stall 追赶→snapshot/register→burst/premise→dust/processTick→build→route→scan→graduation；createdAtSec=0 回落、`processed_data_points` 保持 loader 值、completed stats。
- `qa_t4_failure_status_payload_no_stopped_at_no_stats`：`running` 含 `started_at`/`stopped_at:null`，回放内部 `failed` 只写 `status/updated_at` 无 `stopped_at`、无 stats。
- `qa_t4_holdings_insertion_order`：平仓后重开插入尾部（B、A）。
- `qa_t4_stop_semantics_final_flag_and_buffered_snapshot`：pending flush → stop snapshot 入队不 flush → stopped status；`final_status_set=true` 后无副作用。

**失败项（9，分别对应 §2/§3）**：
1. `qa_t2_window_nested_failure_winner_follows_completion_order` → 期望按 `completionOrder` 首 settle 的右右 leaf `err-4000-4998`，实际返回 `err-2000-2999`。
2. `qa_t2_promise_all_helper_starts_all_tasks` → `run_promise_all` 只执行 winner `second`，未启动 `first`（ran=`["second"]`）。
3. `qa_t3_pipeline_groupa_starts_all_tasks_before_failure` → graduation 先拒后，`loadWssTicks` 完全未启动（log=`["grad.fetch"×3]`，无 `head`）。
4. `qa_t2_graduation_map_pool_starts_multiple_batches` → 60 票两批：第二批从未派发（calls=[50,50,50] 全第一批）。
5. `qa_t2_tick_object_preserves_js_probe_shapes` → 失配：`price_usd` 缺失得到 `None`（JS `NaN`）、`block_number`/`log_index` null 变 `0`、`price_outlier:"yes"` 变成 bool（无法保留 raw）。
6. `qa_t2_t3_max_tick_rows_preserved_through_load_config` → 配置解析 `maxTickRows=[]→0`、`"abc"→NaN`，经 `engine_load_config_from_backtest` 后重解析都变 `1,000,000`。
7. `qa_t2_window_sidecar_savedat_not_consumed_on_failed_fetch` → DB 查询失败时已消费 `ClockSite::SidecarTokenMetaSavedAt`（`[SidecarTokenMetaSavedAt]`）。
8. `qa_t3_token_tick_index_sees_patched_block_time_after_tpa` → TPA 活跃且 `ensure_ticks_block_time` 补 1 笔后，`out.ticks[0]` 有 `block_time`、TPA 看到，但 `out.token_tick_index[0][0]` 无 `block_time`。
9. `qa_t3_prefilter_null_injection_when_no_ranges` → `faPreFilter` 开启但无区间时 `apply_fa_prefilter` 未调用 `set_pre_filter(None)`（calls=[]）。

### 1.3 静态纪律 / fixture 结构检查

| 检查 | 结果 | 证据 |
|---|---|---|
| 新/改生产源码禁用项 | **0 命中** | `data_sources.rs/init.rs/replay.rs/engine.rs/engine_load.rs/tick_source.rs/sidecar.rs/strategy_pack.rs` 扫描 `.unwrap()/.expect(/panic!/unreachable!/todo!/unimplemented!/unsafe/SystemTime/Uuid/new_v4/rand/tokio/reqwest/std::env` 全空 |
| 直接 FS 注入 | 新文件 0 命中 | sidecar 经 `tick_cache::store`（cache_dir 注入）；FS 实现集中于既有 `store.rs` |
| 系统时钟/ID 注入 | 新文件 0 命中 | `replay.rs`/`init.rs`/`data_sources.rs` 无 `Date::now/SystemTime/Uuid::new/rand`；生产 `SystemSiteClock/SystemIdGenerator` 属既定生产适配器，测试显式传 fake |
| legacy 服务零调用 | PASS | 新文件无 `PreBuyCheckService/NarrativeDirectCaller/SameNarrativeLeaderService/GmgnRiskCheckService/sniper/EarlyParticipant/AVE` 构造或调用（仅注释） |
| fixture 宿主路径 | **0 命中** | M2-T2/T3/T4 与 `eng-gate0-*.json` 无 `/Users/`、`/private/tmp`、`/home/` |
| fixture sha256 | **全部匹配** | `fixture-index.json` 7 个 `fixtures` + 5 个 `engGate0` 均与当前文件 sha256 相等 |
| fixture 结构/执行 | **FAIL（覆盖缺口）** | 见 §3.3 |

---

## 2. Blocking 项（必须修复/澄清后才可 PASS）

### B1 [T2 · 失败语义] 窗口二分嵌套错误时未按 `completionOrder` 取最先 settle 的 winner
- **定位**：`tick_cache/sidecar.rs` `plan_window_tree` L394–488（双错 winner 计算 L474–486）。
- **现象**：probe `qa_t2_window_nested_failure_winner_follows_completion_order`：四叶子均错误，`completionOrder` 首项为右右 leaf `fourmeme:4000:4998`；实际返回左左分支路径的 `err-2000-2999`。
- **根因**：双错比较时用当前内部节点的 **span id**（`platform:start:mid` / `platform:mid+1:end`）去匹配 leaf `completion_order`；嵌套 split 的 span id 不在列表 → 全部 fallback 到 `error_seq`/左优先；同时实际探针显示最终返回 `err-2000-2999`（左侧子节点内部又先选中 `2000-2999`），与 JS「root Promise.all 首 reject」不一致。
- **规格**：§3.1.b `Promise.all([loadWindow(left), loadWindow(right)])`；§7.2 B「Rust 确定性执行器按完成序 resolve … 对外错误必须等于 winner」；§3.8 Q-PROMISE-WINNER。
- **建议**：成功/失败 leaf 统一用 leaf id；把错误向上传播时携带该错误实际来源 leaf id 与 completion rank，根节点按全局 rank 最小者胜；补嵌套双错 fixture/probe。另 `trace.leaves` 当前只记录 `0<count≤1000` 成功 leaf（`count===0` 提前 return），与 spec「leaves 记录每个节点」及 spec `windowCreateTrace` per-platform map 形状亦不一致（并入 N3）。

### B2 [T2/T3 · 并发与失败语义] `Promise.all` / `_mapPool` 未按 JS 逻辑并发契约实现
- **定位**：
  - `data_sources.rs` `map_pool` L724–748（顺序 for，无视 `limit`，首个错误立即返回）；
  - `data_sources.rs` `run_promise_all` L783–831（按脚本顺序串行调用，遇错即返回，**不启动其余任务**）；
  - `data_sources.rs` `load_graduation_events` L648–690（批循环串行，批错误即停）；
  - `init.rs` `run_load_pipeline` L560–646（按 settle 顺序逐任务 `?`，失败后其余 groupA 任务不启动）；
  - `engine_load.rs` L360–364/L410（平台 `order.reverse()` 串行；`tick_source.rs` `fetch_rows_with_head`/`probe_max_id` chunk 串行）。
- **probe 证据**：
  - `qa_t2_promise_all_helper_starts_all_tasks`：JS `Promise.all` 会先调用全部任务，只把「最先 settle 的 rejected」作为结果；Rust 仅执行 winner `second`（ran=`["second"]`），且自带单测 `settle_script_promise_failure_winner_and_mappool_empty` 反向锁定了该非 JS 行为。
  - `qa_t3_pipeline_groupa_starts_all_tasks_before_failure`：graduation 先拒时，`loadWssTicks` 完全未发起 head 查询（JS 两任务均启动）。
  - `qa_t2_graduation_map_pool_starts_multiple_batches`：60 票两批并发度应 ≤5，Rust 第二批从未派发（calls 全 50 行第一批 ×3 重试）。
  - `map_pool` 无法满足既有 JS `_test_backtest_load_pool` 的「并发峰 ≤limit 且 >1、错误快速停派、等在飞 settle」语义；tick 外层 chunk/probe 同样无并发池。
- **规格**：§3.1.b/§3.2/§3.3.c/§3.3.d/§3.5；§7.2 B（`settleScript`/`promiseAllFailureWinner`/`_mapPool` 结果按输入序）；§3.8 Q-MAPPOOL-EMPTY / Q-PROMISE-WINNER。
- **影响**：错误 winner 可能错误（多任务失败时）、查询调用数/副作用与 JS 不同、无可复现并发完成序；这是 T2/T3 装载管线核心协议，不是纯观测差异。
- **建议**：引入确定性单线程调度器的异步/任务执行模型（或显式 fake executor），按 `settleScript`/`completionOrder` 驱动逻辑并发；任务全启动、按 settle 序回收 winner、失败后不派发新任务但在飞任务仍 settle；`map_pool` 结果按输入索引；为 tick/graduation/window/groupA 各自补 settle fixture 与失败任务启动断言。至少 `run_promise_all` 要真正「先全部启动再选 winner」，而非跳过未运行任务。

### B3 [T2 · JS 形状 parity] `load_wss_ticks` 组装 tick 对象偏离 §3.3.a 探针形状
- **定位**：`engine_load.rs` `ReplayTick` L39–55、`build_tick` L230–267（`price_usd` L235–244、`price_outlier` L265、`block_number/log_index` L252–262）。
- **probe 证据**（`qa_t2_tick_object_preserves_js_probe_shapes`）：
  - `price_usd` 缺失：Rust `None`；JS `row.price_usd !== null` → `Number(undefined)=NaN`。
  - `block_number` / `log_index` 为 `null`：Rust 通过哨兵 `Null` 数字化成 `0.0`；JS 原样保留 `null`（字段 `block_number: row.block_number` / `log_index: row.log_index`）。
  - `price_outlier:"yes"`：Rust struct 为 `bool`，只保留 `true`；JS `row.price_outlier || false` 原样保留 `"yes"`（§3.3.a 明确探针断言）。
- **规格**：§3.3.a 15 键精确形状与探针；§7.2 D「非浮点字段逐位一致；缺失 ≠ null」；§10 T2 测试清单 `bt_axis_tick_object_*`（当前无 fixture/测试）。
- **影响**：非 DB 规范行/异常字符串输入下 in-memory 与 fixture 对拍不等；tick 对象同时供 blockClock/memPull/TPA/门层消费，typed 化导致语义丢失。若接受 DB 强类型字段范围，也应由 divergence 记录并由 Lead 裁定，而非默认静默转换。
- **建议**：tick 中 `block_number/log_index/price_usd/price_outlier` 保留 raw JsVal（或 `JsNum` 标签 + 原始值变体）；`build_tick` 按 JS 表达式精确转换；补 `bt-axis-tick-object` 形状 fixture。

### B4 [T3 · 回放索引接缝] TPA 补写 `block_time` 后 `token_tick_index` 仍是补写前副本
- **定位**：`init.rs` L727–736 先由 `t.to_js_json()` 克隆 index，L741–742 才对 `ticks` 调 `ensure_ticks_block_time`。
- **probe 证据**：`qa_t3_token_tick_index_sees_patched_block_time_after_tpa`：`out.ticks[0].block_time` 有值、`tpa` 看到 1 笔、`ensure_block_time_patched=1`，但 `out.token_tick_index[0].1[0]` 无 `block_time`。
- **规格**：§3.2 顺序 `BlockClock annotate → _tokenTickIndex = Map<lower, tick[]> → ensureTicksBlockTime(_ticks) → setWalletTicksIndex(_ticks)`；JS 中 index 持有同一批 tick 对象引用，`ensureTicksBlockTime` 就地回写后 index 行同步可见（§7.2 A/§3.7 对 head 行共享写回亦有明示）。
- **影响**：T3 输出索引与 ticks 不一致；后续门层/内存拉数若直接消费 index 行会缺 `block_time`（`memPullTicksFromIndex` 仅在调用时对选中行再补，非等价于索引本身正确）。
- **建议**：先 `ensure_ticks_block_time` 再建 index（若仍要求 BlockClock 在 index 前，则 annotate 后先补 `block_time` 再建 index，或让 index 与 ticks 共享底层可变行并重新物化）；补独立断言。

### B5 [T3 · 初始化契约] `apply_fa_prefilter` 无区间时漏调用 `set_pre_filter(None)`
- **定位**：`init.rs` L778–828，`pre_filter_applied = fa_pre_filter && !ranges.is_empty()` L242；无区间分支内 `if bundle.pre_filter_applied { fa.set_pre_filter(None); }` L818–820 为死代码（该分支下恒 false）。
- **probe 证据**：`qa_t3_prefilter_null_injection_when_no_ranges`：`calls=[]`；JS `BacktestEngine.js` L865 无条件执行 `this._factorAggregator.setPreFilter(ranges.length > 0 ? ranges : null)`（仅 `faPreFilter !== false` 时）。
- **同族**：`replay.rs` `ReplayEngine::new` L847–849 也只在 `!pre_filter_ranges.is_empty()` 时调用 `set_pre_filter(Some)`，未在 enabled+空时注入 `None`。
- **影响**：若 FA 实例被复用/此前配置过 preFilter，旧过滤会残留；注入接口调用与日志路径不满足 JS 契约（现有单测只断言空分支 `n=0` 与日志，未检查 port 调用）。
- **建议**：enabled 时恒调用 `set_pre_filter(if ranges.is_empty(){None}else{Some(ranges)})`；ReplayEngine 同改；补 port 调用断言。

---

## 3. 非阻塞项 / 剩余缺口

### 3.1 非阻塞 parity / 确定性缺陷（建议一并修）
| ID | 项 | 证据/影响 |
|---|---|---|
| N1 | `maxTickRows` 经 `engine_load_config_from_backtest` 丢失 `0`/`NaN` | probe 失败：config `[]→0`/`"abc"→NaN`，再 `resolve_max_tick_rows` 变 `1e6`（`init.rs` L531 `Some(Number(cfg.max_tick_rows))` → `engine_load.rs` L351 重过 truthy）。`[]` 在 JS 应 `rows>0` 立即触发护栏；`"abc"` 应为 NaN 不触发。属异常配置 edge，但 T1 已有单测锁定值，接缝自相矛盾。 |
| N2 | 窗口 sidecar `savedAt` 在查询前消费 Clock | probe 失败：查询失败时已消耗 `SidecarTokenMetaSavedAt`；JS 只在查询成功后的 sidecar 写路径 `new Date().toISOString()`。成功路径输出不变，失败 fixture/脚本 Clock 消费数会多 1。建议延迟到写 sidecar 前计算。 |
| N3 | 窗口 trace 结构与 spec 不完全一致 | `WindowCreateTrace` 为扁平 `platforms: Vec` + `leaves` + 全局 `completion_order`；spec §7.2 B 为 `platforms:{<p>:{leaves, completionOrder, absorbOrder, entries, platformCounts}}` 每平台结构。且 `leaf_id` 硬编码 `platform:start:end`，fixture 若用任意 leafId 无法匹配；`count=0`/失败 leaf 不进 leaves。 |
| N4 | `run_load_pipeline` 未产出 `PromiseAllFailureWinner` 对象、依 taskId 子串识别任务 | 只有内部 `run_promise_all` 返回 winner，但 production 未使用；`task_kind_from_id` 只认包含 `tick/grad/tpa` 的 id，录制 fixture 若换 ID 则回退输入序。另 `now_ms=0.0` 固定传给 TickCache（非 `input.clock`），cache meta `savedAt` 恒 epoch。 |
| N5 | tick 加载平台顺序反向 + head 预取顺序 | `engine_load.rs` 解析注释称匹配 JS Promise.all，实际 `order.reverse()` 后依次抓取。最终结果经链序排序大多稳定，但日志序/错误 winner/额外 head 预取（如参数非法提前失败）与 JS 不同；并入 B2 调度器统一后自然修正。 |
| N6 | `ReplayCounters.block_clock` 恒 `None` | `replay.rs` L901/L1539 硬编码 None，`ReplayConfig` 不接收 pipeline `BlockClockReport`；T4 counters 无法回传 blockClock 统计（目前只 pipeline outcome 有）。 |
| N7 | `drain_inflight` hook 无条件调用 | `replay.rs` L1602、L1823、L1896 每 tick/尾部均调用 hook；JS `if (_inflightEvals.size > 0)` 才 await。默认 no-op 无业务影响，但 hook 调用计数/顺序与 JS 不一致。 |
| N8 | `ReplayConfig::from_backtest` 非有限 initialBalance 回落 100 | `replay.rs` L740–743：`"abc"`/`true` 等非有限转成 100；spec §2.3 明示字符串 truthy 原样传入（Decimal 构造可失败→抛）。T7 账本接线时需按 JS 原值处理或登记 divergence。 |
| N9 | `getStats` 极端时间/ID | `window_start_ms=Some(0)` 时 Rust 输出 1970 ISO，JS `_startTimeFilter ? ... : null` 为 null；独立 ReplayEngine 无 `engine_id` 时 fallback experiment_id，JS 为 `backtest_*`（attached 路径会由 `BacktestEngine` 补 `engine_id`）。 |
| N10 | 用户可见未实现文案过期 | `engine.rs` L47–48 `BACKTEST_UNIMPLEMENTED_MESSAGE` 仍写「M2-T2..T7/T9 待…本批仅交付 M2-T1…」，与已交付 T2/T3/T4 不符；行为仍正确 fail-loud `UnimplementedMainLoop` exit 1。 |
| N11 | `ReplayEngine::counters` / `run_main_loop` running 状态 | `engine.rs` attached 路径调 `engine.run()`（不写 running）；`ReplayEngine::start()` 才写 running；authority §5.4.3 约定 CLI 边界在 start 前写 running，T9 接线时须保证不双写/不漏写。 |
| N12 | 边界输入/错误传播小项 | `engine_load` 窗口 filter 把 `Infinity` 当 falsy（JS truthy）；`build_tick` invalid `block_time` -> `timestamp=NaN` 在 `to_json` 变 null；`create_portfolio_snapshot`/`update_experiment_status` 吞 Clock error（脚本耗尽不显式失败）；`ReplayTick` 缺 `price_outlier` raw 类型已在 B3。 |

### 3.2 T4 残余（T5/T6/T7 边界核对，不作为 T4 阻断）
- **已实现且 probe/单测通过**：主循环逐阶段顺序（含 stall 追赶先于 advance、30s snapshot/prune 在 register 前、burst/premise scan 在 processTick 前、dust 只包 processTick、held 分支前提/硬出口链/策略卖、成本扫描→graduation consume→进度/5000 flush）、收尾 stall 320s 追赶、buy tail +10min/sell max+1、inflight drain、graduation Infinity drain、强平、flush、success stats/日志、catch failed 无 stopped_at/无 stats/finalStatusSet、stop Q-STOP/Q-STATUS、getStats 主体、metrics/counters、`_getAllHoldings` 插入序、`_buildFaPruneProtectedSet`、`_registerToken` `createdAtSec=0` 回落、`_graduatedTokens` 消费点填充、`_emitGraduationSell` 幂等/无因子不标记、ReplayYielder 观测（product 测试 + 独立 probe）。
- **按设计未实现（T5/T6/T7）**：`LoopHooks` 默认 neutral/fail（buy evaluation、hard exits、sell path、stall/burst/premise/stop-loss scan、graduation signal emit、force sell one）；无 unified v2 门链服务构造/`_evaluateBuyPath`/`_evaluateSellPath`；无真实 PortfolioManager/费用/卡账本/Trade 行、无 BacktestWriteBuffer 绑定（仅 `ReplaySink` trait）、无 ExperimentStatsService 真实计算（仅 summary seam）、无 CLI 端到端 replay 接线（未挂载 replay 仍 `UnimplementedMainLoop` fail-loud，CLI skeleton 测试通过）。
- **T4 非阻塞**：`ReplayEngine::new` preFilter None（同 B5）、`counters.block_clock` None（N6）、`drain` 无条件（N7）、initialBalance（N8）、hooks 默认失败结果多数被忽略（evaluate/emit hard exit 返回值未处理；T5/T6 接线时应改名/传 Error 或显式处理，避免静默吞错）。

### 3.3 Fixtures / fixture-index 缺口（非阻塞性完整性）
- **已检查通过**：7 个 M2 fixtures（4 T2 + 2 T3 + 1 T4）与 5 个新 `eng-gate0-*` 全部 schema 基本可解析，sha256 与 `fixture-index.json` 一致，无宿主路径；5 个新 eng-gate0 为 `m5-engine-case/v1`、`areas:["gate0"]`、`oracle:"rust-spec"`、failfast 带 `error_code/error_contains/calls/call_counts` 零调用，positive U3 含 observationSignals/base 不误拒。产品测试 `shared_eng_gate0_fixtures_all_pass` 实际遍历 7 个 `eng-gate0-*`（除新 5 外含既有 2 个）全过。
- **缺口**：
  1. §10 要求 fixture 清单大量缺失：T2 要求 `bt-quirk-case-limit1000`/`bt-quirk-promise-winner`/`bt-quirk-mappool-empty`/`bt-quirk-source-paging`/`bt-quirk-empty-window`/`bt-axis-tick-object-*` 等未落；T3 要求 `bt-t3-pipeline-001`/`bt-t3-tpa-ticktime-001`/`bt-quirk-stalled45`/`bt-quirk-pt-all-disabled`/`bt-quirk-blockclock-string` 未落；T4 要求 `bt-t4-prune-001`/`bt-t4-graduation-001` 未落（现有仅 `bt-t4-loop-001`）。
  2. `bt-quirk-window-absorb-order.json` 在 `tests/` 中**无任何引用/执行**；`bt-t4-loop-001.json` 仅被 `m2_t2_t4_fixtures.rs` sanity 读取 `dustTicksSkipped`/`stageOrder`，未真正跑 ReplayEngine；`bt-t1-gate0-failfast-001.json` 只测 config Gate0，未走完整 resolver/pipeline。
  3. M2 小 fixtures 用自定义 `input/expected`，缺 §7.3/§11.3 exact 骨架要求的 `clockScript`/`idScript`/`settleScript`/`expect` 顶层字段（当前是轻量 Rust-spec fixture；不能计作 T9 exact 对拍证据）。`eng-gate0-positive-u3-observation-signals` 无 `call_counts`（positive 非 failfast，可接受但建议补齐零调用字段以统一 schema）。
  4. `bt-quirk-grad-tie.json` 仅 1 batch 2 事件，未覆盖 §3.8 要求「3 事件同 ts 跨两批」；`bt-t2-source-meta-001` 的 `pages` 字段未被测试消费。

---

## 4. 分切片结论与复验建议

| 切片 | 结论 | 通过项 | 阻断项 |
|---|---|---|---|
| **T2** | **FAIL** | 源实验分页/映射/错误文案；Case Q-CASE-1 `.limit(1000)` 无 order、Q-CASE-2 count=null 静默空集、>5000/对账/旧形状/ignoreLaunch；窗口二分边界/重试/equal-time/absorb 顺序/sidecar/frozen；graduation 50/批/3 重试/blockTimeMs/窗过滤/稳定排序/sidecar/frozen/trace；tokenAddresses；frozen cache 零 DB/过滤/计数；ensureTicksBlockTime；map_pool 空集 | **B1**（嵌套失败 winner）、**B2**（Promise.all/_mapPool 并发/失败语义）、**B3**（tick 对象组装形状）、N1/N2/N3/N5/N6 |
| **T3** | **FAIL** | `resolve_strategy_pack_with_gate0` 相位序（config→repo→E2→E2b→标准→E3/E4）、U1/U2/U3、真实标识、Gate0 零 legacy 调用；strategy 数组 27 键白名单/位置 id/not-transmitted 字段；unknown factor；preFilter 区间与日志；stalled=45；burst 五键；TPA 门标志；run_load_pipeline groupA settle 序（单任务）/BlockClock annotate/cadence ERROR/token tick index 基础/TPA ensure 先于钱包索引 | **B2**（groupA 未启动其余任务）、**B4**（token_tick_index block_time 旧快照）、**B5**（preFilter null 漏注入）；N1/N4 |
| **T4** | **PASS（附注）** | 全阶段顺序、30s snapshot/prune、首见注册/复始重锚、dust gate、tickBuildSkip、前提/硬出口挂点、成本扫描、graduation consume/retry/idempotent、force sell 插入序、stop 两种语义、failed/completed payload 与 stats/log、getStats、holdings 序、protected set、ReplayYielder、held/buy 分支骨架 | 无阻断；N6/N7/N8/N9/N10/N11 + T5–T7 未实现边界 |

**修复复验最小清单**：
1. 修复 B4（index 与 ticks 共享/先补写后建索引）并跑 `qa_t3_token_tick_index_sees_patched_block_time_after_tpa`。
2. 修复 B5（`apply_fa_prefilter` 与 `ReplayEngine::new` 恒注入 `Some/None`）并跑两个 preFilter probes。
3. 修复 B1（failure winner 按 leaf completion rank 传播到根）并跑嵌套双错 probe + 新增 fixture。
4. 实现 B2 的确定性逻辑并发/任务全启动 + `map_pool` 语义（至少 groupA、graduation、tick chunk、window 双分支），补 `settleScript` 驱动断言；跑三个并发 probes。
5. 修复 B3（ReplayTick raw/typed 边界与 JS 转换）并补 `bt-axis-tick-object` fixture/probe；顺带修 N1 maxTickRows 接缝、N2 savedAt 时钟顺序。
6. 补齐 §3.3 缺失 fixtures，并将 `bt-quirk-window-absorb-order`、`bt-t4-loop-001` 真正接入执行测试；复跑：
   - `CARGO_TARGET_DIR=/private/tmp/qa-m2-t2-t4-target cargo test -p richer-backtest -p richer-engine --offline`
   - `cargo test -p richer-cli --offline --test m2_t8_cli`
   - `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --offline`
   - 独立 18 probes（当前 9 fail 应全部转绿，9 pass 保持）。

---

## 5. 证据附件（本机临时文件，不入库）
- 隔离快照：`/private/tmp/qa-m2-t2-t4`（仅 QA 临时，commit `041519c09`）
- 产品全量测试日志：`/private/tmp/qa-m2-t2-t4-test-final.log`
- CLI 测试日志：`/private/tmp/qa-m2-t2-t4-cli.log`
- 警告检查日志：`/private/tmp/qa-m2-t2-t4-check.log`
- 独立 probe 源码备份：`/private/tmp/qa-m2-t2-t4-probe.rs.bak`
- 独立 probe 运行日志：`/private/tmp/qa-m2-t2-t4-probe2.log`
- main 工作树仅新增本报告：`docs/rust-migration/gates/qa-m2-t2-t4-verification.md`
