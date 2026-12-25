# QA 独立验证报告：M2 性能优化第三轮（O(N²) pull index / 直接 JSON·JsVal 转换 / 买路径·去抖·plan 复用 / 异步 blocked-signal 直接 INSERT）+ 182 基准报告审计

- 验证对象：main 合并提交 `74695aead3e391a1c98c80777167ef799dc7a631`（父：`ae06a290d` main + `860c1647f` `feat/m2-perf-round3` 代码/报告；随后 `419b12722` 仅 QA M4 文档）。当前 main HEAD `419b12722e9afe25bd0ff8c510b65771e02a18ca`。
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-perf3 419b12722`（HEAD 始终 pin 在 `419b12722`）。本次 QA **未改 main、未 push、未碰 Desktop 仓库**；报告仅提交到新分支 `qa/m2-perf-round3`（基于 `419b12722`）。
- 审阅范围：合并冲突解决（`README.md`、`m2_cli_prod.rs`）与双方语义；`backtest_runtime.rs` / `js_json.rs` / `replay.rs` / `write_buffer.rs` / `prod.rs` / `backtest_io.rs` / `engine_load.rs` / `backtest_exec.rs` / `backtest_prod.rs` / `tick_debouncer.rs` / `ordered.rs` / `condition_evaluator.rs` / `strategy/engine.rs` / `lifecycle.rs` / `trade_signal.rs` / `tpa_service.rs`；新增测试 `m2_perf_round3.rs`、`round3_runtime_tests`、`m2_cli_prod` 异步 2 项；182 报告 `docs/rust-migration/gates/m2-perf-round3-report.md` + README/spec 附录。
- 注：QA 结束复核时主仓库 main HEAD 被并行会话推进到 `22bbf062e`（非本 QA 所为）；本快照与所有结论固定于 `419b12722`，main 工作树未由本 QA 改动。
- 环境：macOS Darwin 24.1.0；`rustc`/`cargo` 1.100.1（`source "$HOME/.cargo/env"`）；全程 `--offline`；零 DB、零真实外网（异步探针用进程内 fake `RawHttpTransport`，未用 loopback/curl）；未访问 182、未重跑 182 基准、未读远程 DB（按任务指令）。
- 工作树前置条件：首次全量测试 `tools_cli7::strategy_cli_js_oracle_parity` 因快照缺 untracked `config/strategy-packs/trading-standard-v1.json` 失败（环境前提，非代码缺陷）；按任务说明从主仓库临时复制该文件后全套通过，测后已删除。构建 target 置于 `/private/tmp/qa-m2-perf3-target`，测后已整体清理（`git status` 仅剩本报告，`/private/tmp/qa-m2-perf3` 约 571MB 工作树保留）。

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| **M2 性能第三轮语义保持 + 异步 blocked-signal 写安全 + 182 基准报告审计（本报告范围）** | **PASS（范围限定，B=0）** | 合并解决正确；pull index 与直接 JSON/JsVal 转换在全字段/边界/随机差分下与旧管线一致（仅两处不可达的理论边界，N4/N5）；买路径/clone/debouncer/factor_map_to_jsval/StrategyEngine plan cache 语义等价（67,477 条件×因子独立差分全等）；异步 blocked-signal 直接 INSERT 在并发/失败/Drop/drain/非阻塞/日志精确性上通过独立探针与 12 项 tamper；全量 1650 passed / 0 failed / 3 ignored；`-D warnings` 0；182 报告数值内部一致、无夸大（未远程复核，N8） |
| **完整 Gate 2 / M2-T9** | **不构成** | 性能仍 126.884s vs JS 66.432s（**1.91×**）；仅单代表窗口（2026-12-23~24）frozen 模式；flush 同步阻塞 45.231s（占回放 36%）、FA `process_tick` ~27.8s、curl 子进程无 keep-alive、LTO 未做；多窗 w1~w4/金狗、真实 M1-T4+M3+M5 端到端等仍未收口 |

非阻断发现 N1–N9 见 §8（**无 Blocking**）；N4/N5/N7 为不可达或仅公共 API 理论边界，N6 为 committed 测试盲区（独立探针已覆盖）。

---

## 1. 合并解决与基线核对

### 1.1 提交拓扑

```text
419b12722 docs(rust-migration): QA M4 external watcher smoke PASS   (main HEAD)
74695aead Merge: ae06a290d 860c1647f  perf(rust-backtest,rust-fa,rust-strategy): M2 perf round3
          ae06a290d chore(rust-fixtures,rust-tests): TPA QA N-1/N-2/N-3
          860c1647f perf(rust-backtest,rust-engine,rust-strategy): M2 perf round 3 (...)
```

- `git show --cc --stat 74695aead`：合并提交摘要 22 文件 `+1513/-197`；冲突仅 `docs/rust-migration/README.md` 与 `rust/crates/richer-cli/tests/m2_cli_prod.rs`。
- 相对第一父 `ae06a290d`（main 侧）：`git diff --stat ae06a290d 74695aead` 精确等于 22 个 perf round3 文件（+ 报告/README/spec 附录），未见 main 侧内容丢失；合并后 main 的 `419b12722` 仅新增 QA M4 文档。
- 相对第二父 `860c1647f`（分支侧）：`git diff 860c1647f 74695aead` 包含 main 侧 TPA active E2E 等 32 文件变更（`m2_cli_prod.rs +1001`、`backtest_runtime.rs 42`、`backtest_prod.rs 33`、`lifecycle.rs 32`、`replay.rs 19`、`prod.rs 14` 等），无 perf3 内容被覆盖。

### 1.2 冲突文件核对

1. **`rust/crates/richer-cli/tests/m2_cli_prod.rs`**：相对第一父 `ae06a290d` 仅在文件尾新增 153 行（perf3 两个异步直接落库测试）；TPA active 8 项测试与全部辅助函数完整保留（`grep` 顶层测试函数计数 **32** = 分支基线 22 + perf3 2 + main TPA 8；合并前分支报告写 24 = 22+2）。无重复函数、括号闭合、`cargo check --tests` 编译通过；`m2_cli_prod` 32/32 实跑通过。
2. **`docs/rust-migration/README.md`**：相对第一父仅追加「M2 回放性能优化第三轮附录」（10 行）；相对第二父保留 main 的 r7 增补、M4 external watcher、M6 W4、M4 ANKR 等全部段落。**文档滞后（N3）**：main 既有 r7 文本仍写 "perf round3 在途 / 未交付 / 分支 `feat/m2-perf-round3` 当前在 `51d1db6ef` 0 commits ahead"，且新附录仍写 "未 push / 未合 main"；报告 §6 也写 "本地分支未 push"——合并后均为历史表述。
3. **重叠源文件自动合并**：`backtest_runtime.rs` / `prod.rs` / `replay.rs` / `backtest_prod.rs` / `lifecycle.rs` 中 main 侧 TPA active registry seam、TPA 预载缓存赋值（`cache =`）、`fa_state_jsval` 三组新键 与 perf3 改动（`ensure_pull_index`、async sink、`drain_direct_writes`、`factor_map_to_jsval`、`with_async_direct_signal_inserts(true)`）均同时在场；TPA 相关测试 `tpa_active_oracle`（1）、`m5_tpa_fa_state`（2）、`m2_cli_prod` TPA 8 项全绿。

---

## 2. 语义保持审查（核心）

### 2.1 `ensure_pull_index` / `build_pull_index`（O(N²) 消除）

审阅结论：旧实现每 tick `out.iter_mut().find(...)` 线性扫描 token 列表 + `to_json→to_string→parse_json`；新实现 `HashMap<String,usize>` 定位 bucket、保持首次出现顺序（输出仍由 Vec 决定，不遍历 HashMap，无哈希随机序影响）；`lowercase_key` 对全 ASCII 小写/非大写字节直接借用，否则回退 `s.to_lowercase()`，与旧 `to_lowercase()` 等价；`replay_tick_to_jsonvalue` / `replay_tick_to_jsval` 按 `ReplayTick::to_json` 同序构造 15 字段 + 可选 `vt`/`block_time`，raw 字段用 `from_serde_value`，数字按旧 `num_json` 规则（非有限→Null、±0→+0、其余原 f64）。`set_wallet_ticks_index` 对 `JsVal::Object` 行以 `entries.iter().find` 引用查找，与旧 `JsVal::prop` 的首匹配 + `is_nullish`/`js_truthy` 语义一致；非对象保持原路径。

独立 probe（临时模块追加至 `backtest_runtime.rs`，跑完已逐字节还原，sha256 `f458581f…c959ac36` 与基线一致）：
- 以旧 `to_json()` + 旧 `vt`/`block_time` 注入 + `to_string→parse_json` 为 oracle，600 个合成 tick 覆盖 9 种 token 地址（含重复、`""`、`0xä`/`0xÄ`、`0Xabc`、`0xAbCdEf`）、10 种 vt（None/0/-0/NaN/±Inf/1.797e12/5e-324/-1.5/1e21）、3 种 block_time、11 种 raw（Null/Bool/String/i64/u64/大 u64/-0.0/float/array/object）与极端数值（-0/NaN/±Inf/1e21/5e-324/2^53±1）：
  - **pull index 行（synth=false）**：600 条中 63 条不同，**全部且仅**为 `vt = Some(-0.0)`（旧 `JsonValue::Number(-0.0)`，新 `+0.0`）；`non-vt-zero diffs = 0`；字段集合/键序/raw/数字全等。
  - **TPA tick_vals（synth=true）**：同时对照旧 `ensure_pull_index` 管线（`to_json→parse_json→js_json_to_jsval`）与旧 `set_tpa_wallet_ticks_index` 管线（`JsVal::from_json_value(&to_json+synth)`），`js_diffs = 0`（含 vt=-0.0：旧 `to_json` 的 `num_json(-0)` 已归 +0，新亦 +0）。
  - **分组**：1200 tick / 6 组交错+大写地址，组数/首见序与旧线性实现完全一致；group 行差异 119 条，全部为 `vt=-0.0` tick；剔除 `vt=-0.0` 后逐行逐值全等。
- 可达性：生产 `vt` 由 `init.rs` 的 `BlockClock::time_of(block_number, timestamp)` 生成（Epoch 正毫秒或 timestamp）写入所有 tick；`vt=-0.0` 仅极端畸形 timestamp 才可能出现；且 `JsonValue::stringify` 按 JS `JSON.stringify(-0)="0"`，数值比较 JS 语义 `-0 == 0`，pull index 行仅用于门层内部取数，**无可观测输出差异**（N5）。
- 未发现顺序依赖/前视/键序差异。`build_pull_index` 中 `lowercase_key(...).into_owned()` 仍每 tick 分配 String（抵消 Cow 零分配意图），但不影响正确性，且 HashMap 仍消除 O(N²)（N9 文档精度）。
- 182 声称 `ensure_pull_index` 1.48s、最长让出 34,459ms→1,518ms：无法本地复核绝对值；代码复杂度由 O(T×N_tokens) 降为 O(T)（330k×17k 线性扫描即数十亿级比较），与声称量级自洽。

### 2.2 直接 `serde_json::Value ↔ JsonValue` 转换（`js_json.rs`）

- `from_serde_value`：逐键同序；`Number` 统一 `as_f64()`（等价 JS `JSON.parse(JSON.stringify(...))` 的 IEEE 最近值）；深度守卫 `depth > 512` 对齐旧 `parse_json`。
- `to_serde_value`：非有限→Null；`±0`→整数 0；`|x|≤2^53−1` 安全整数→`u64/i64` 整数存储；`|x|>2^53` 且 `<1e21` 整数走 `jsnum::number_to_string` → `serde_json::from_str`（保留 JS 最短十进制与整/浮点存储选择，如 `2^63`→`"9223372036854776000"`）；其余有限数 `Number::from_f64`；`Raw` 保持 `serde_json::from_str(raw)`；对象/数组深度守卫 `<128`。
- 独立 probe（`zz_qa_m2_perf3_json.rs`，测后已删）：
  - `to_serde_value`：**65,510 个 f64**（全部 2048 指数类×4 尾数×±号、2^53/2^63/2^64/i64·u64 边界邻域、-0/±Inf/NaN/次正规数/f64::MAX、大量小数/时间戳）+ 随机；对照旧 `serde_json::from_str(&JsonValue::Number(x).stringify())`，**存储类别（is_i64/is_u64/is_f64）+ `to_string()` + f64 位模式全等**。
  - `from_serde_value`：边界表（i64/u64 极值、2^53±、f64 极值/±0/1e20/1e21、字符串转义/中文 emoji）+ **10,000 随机 Value**，对照旧 `parse_json(&v.to_string())`，递归逐键序/逐数字位模式全等。
  - `Raw`（有效/无效/嵌套/重复键/对象内坏 Raw 整体 Null）与旧管线一致；`from_serde_value` 深度 509–518 边界与旧一致。
  - **发现（N4）**：`to_serde_value` 深度边界 off-by-one——嵌套数组 **n=128** 时旧 `serde_json::from_str` 触发默认递归上限返回 Null，新返回完整数组；n≤127 两者均返回值，n≥129 两者均 Null。仅 128 层这种病态 JSON 才有差异（正常 metadata/行深度 <<128），不影响常规输出与 182 对拍。
  - 旧 `Raw` 全局深度限制 vs 新 Raw 各段重启深度守卫：仅在嵌套 128 层边界附近理论可达，无实际影响。

### 2.3 买路径 / 去抖 / 卖路径 / 写缓冲

- **`PoolToken` clone 削减**：`run_buy_evaluation` 先借用 `state.get_pool_token` 做黑名单/锁/cum_loss/cheap pre-screen（`pool_token_to_jsval(token)` 借用），通过后才 clone 一次传给 `evaluate_buy_path(&PoolToken)`；bought 票仍先 `build_factor_map` 再返回（旧顺序保留，use_trigger_map 对 bought 恒 false）；cheap 阶段只读 `state`、无状态变更；`evaluate_buy_path` 唯一调用点已改造，内部二次查找+clone 删除。`m2_t5_buy_path` 15、`m2_fixtures_parity` 14、`m2_qa_probes` 44 全绿。
- **`needs_buy_tick_json`**：`LoopRuntime` 默认 true（hooks/脚本路径仍收完整 tick JSON）；`BacktestRuntime` 覆写 false，其 `do_evaluate_buy_path` `let _ = tick;` 不消费；`runtime.is_some()` 时 `dispatch_buy_fires` 只调 runtime 不调 hooks，故不影响 hooks；`touch_virtual` 仍显式传 `touch_ts`，去抖触发时刻/计数不变；`tick_serde_value` 只在需要时构造。
- **`TickDebouncer`**：`is_pending` = `pending.position(token).is_some()` 等价旧 `pending_snapshot().any(...)`；`advance` 以 `mem::take(entries)` 搬移，到期条目按原插入序 fire（`e.tick` 直接 move），未到期按原序重建 `OrderedMap`；`stats.fired`/fire_ts 公式逐字未改；Real 模式早退不变。committed 200 步参考对拍通过；tamper T4 改 `tick: None` 即被捕获。
- **`factor_map_to_jsval`**：单趟 `FactorMap -> JsVal` 与 `adapter_for_frame + factor_results_to_jsval`（`FactorResults::Object` 路径）同键序同值映射（Number/Bool/Str/StrOwned/Null/Undefined；Number 保持 NaN/±Inf/-0 位模式）；替换点全部为 `factor_results_to_jsval(&adapter_for_frame(factors))` 或等价 `factor_results_current = adapter_for_frame(factors_ref)`，未改键集合；`m2_perf_round3::factor_map_...` 通过，tamper T6 丢 StrOwned 被捕获。
- **`StrategyEngine::evaluate` plan cache 复用**：`evaluate_ast_arc` 与 `evaluate_tri_arc` 共用同一 `tri_compiled`（`Weak` 存活校验/4096 清理相同；编译 on-miss；持有 `&Arc<Ast>` 期间 `strong_count>0`），调用 `eval_plan_bool`。审阅 `Plan::compile`/`operand_normal`/`eval_plan_bool` 与参考 `eval_ast_bool`：数字/字符串字面量/`parseFloat` 规则、right string literal 常量、比较运算/短路序/错误传播（`lookup_factor_str`/`lookup_factor_key` 共享）、`Ast::Invalid=false`、深层链 fallback 全部同构；既有 `evaluate_tri_arc`/`evaluate_str` 早已走同一 plan。独立 probe（`zz_qa_m2_perf3_eval.rs`，测后已删）：**67,477 条件×因子用例**（7 种运算符×19 种操作数含数字字符串/NaN/Infinity/缺失键/数组对象/String/Map/Object/Null/Undefined；AND/OR/括号/IS NULL/IS NOT NULL；深度 63/64/65/127/128/129/140/200/300 链；解析错误；Null/Undefined 类型错误）对比参考 `evaluate_ast`，**首次调用 / 缓存命中 / `evaluate_str` 的 Ok(bool) 与错误 name+message 全部逐项相等**。
- **`TradeSignal::into_database_format`**：复用同一 `assemble_database_format`，键顺序/undefined 省略/`RangeError` 校验点不变，仅 `metadata` 等字段 move；唯一调用 `backtest_exec::build_signal_row`（该处 signal 之后不再使用）；`to_database_format` 保留给其余消费者（grep 全部调用点仍编译/测试绿）。语义等价。
- **`write_buffer` metadata 合并**：`add_signal_insert` 引用取值 + 无 previous 时 `md.clone()`；`add_signal_update` 用引用 + `obj_spread_entries`（base 序 + over 原地覆盖/追加）；existing pending update 合并去整行 clone。对象 metadata 路径与旧逐键一致（`m2_write_buffer` 14 项全绿；tamper T3 改为只 append 即失败）。**理论边界（N7）**：首条 signal insert 的 metadata 若为 truthy 非对象（如字符串），旧代码 `obj_spread(md, {})` 把 accumulator 记为 `{}`，新代码 `None => md.clone()` 记为原标量；生产 callers 的 metadata 恒为 Object、insert 行本身不被改写、后续 update 合并经 `obj_spread` 收敛一致，仅 `snapshot_json` 调试快照可观察，属不可达公共 API 边界。
- **`fsf_eval` 早退前置**：`cfg_present/detection` 判定不依赖转换，早退移到 `pool_token_to_jsval`/`factor_map_to_jsval` 前；纯函数无副作用，返回对象不变。
- **`serde_value` 直转**：`backtest_runtime::serde_value` 改用 `to_serde_value`；同样见 §2.2 边界。

### 2.4 异步 blocked-signal 直接 INSERT（最大风险项）

审阅结论：
- 仅生产 CLI `richer-cli/src/backtest_prod.rs` 在构造 `ProdReplaySink` 时显式 `.with_async_direct_signal_inserts(true)`；`ProdReplaySink::new` 默认 `false`；全部 fixture/测试默认保持同步（grep 仅该一处生产 opt-in）。
- `direct_signal_insert` 异步分支：spawn 线程捕获 `db.clone()` / `logger.clone()` / `experiment_id` / `row`，执行同款 `insert_rows("strategy_signals", &[row.clone()], false, None)`；失败时与旧同步路径及 JS catch 逐字同文案 `[WARN][SellEval] 因子卖出过滤拦截行落库失败（已吞） | <symbol> 保存信号失败: <message>`；入口先 `reap_finished_direct_writes()`（remove finished handles 并 join）防句柄无限堆积；`drain_direct_writes` take 全部并 join；`Drop for ProdReplaySink` 再兜底 drain。
- `ReplayEngine::run` finally 顺序：`fa.set_market_feed_enabled(false)` → `sink.drain_direct_writes()` → `sink.destroy_tpa()` → `update_experiment_status(final_status)` →（completed 时）`calculate_stats/write_stats`；成功与失败路径都执行 finally，异常 unwind 时由 `Drop` 兜底。`ReplaySink::drain_direct_writes` 默认 no-op，fixture sink 行为不变。
- 线程安全：`Logger: Send + Sync`、`PostgrestStore` 线程安全；生产 `backtest.rs` `from_env_concurrent` 为 per-request transport（每线程独立 curl 传输，不与主循环共享 Mutex），async 线程不阻塞主循环 flush/查询且无数据竞争；若误用 Shared transport 也只会经 Mutex 串行、无死锁。`direct_write_handles` 只由主循环线程访问；worker 之间不共享可变状态（共享 fake/HTTP 服务经其自身同步，真实 PostgREST 行级独立）。
- 语义：JS `_persistFactorSellFilterSignal` 为 async 函数、调用侧不 `await` 仅 `.catch(WARN)`（`AbstractTradingEngine.js:2976-2978 / 2993`），与 Rust fire-and-forget 对齐；blocked 行是终态行，不参与后续 update/引用；finish 前 drain 保证 `completed` 状态与 stats 可见时行已落库；fire-and-forget 下并发插入顺序在 DB 不保证（JS Promise 同样乱序），不得依赖序。失败仅 WARN 不重试/不抛（与旧同步/JS 一致），不丢成功行。
- 残余风险（N6）：每行起一个 OS 线程，无并发上限（报告已诚实列 140 行/窗、峰值少量并发）；`reap`/`drain` 的 `h.join()` 结果被忽略，若 worker 意外 panic 会静默丢行且无 WARN（`insert_rows` 正常返回 Result 不 panic，风险极低）；异步线程日志与主线程日志可能交错于不同行（`FileLogger` 每行单次 append write + Mutex echo_cache，无数据竞争；JS 异步同样不保序）；worker 内 `row.clone()` 非必要（小性能点）。
- 独立 probe（`zz_qa_m2_perf3_async.rs`，5 测试，测后已删；进程内 fake `RawHttpTransport` + per-request store）：
  1. 3 轮 × 40 并发插入（34 成功/6 失败，HTTP 延迟 35ms）：主线程 40 次调用总耗时 **0–1ms**（同步将 ≥1400ms），峰值并发 **40**；drain 后恰好 34 行、id 无重复无缺失；6 条 WARN 全部为 `Warn`/`exp1`/`SellEval`/`因子卖出过滤拦截行落库失败（已吞） | F* 保存信号失败: boom`；失败行不入库。
  2. Drop join：异步成功行 + 250ms 慢传输，调用立即返回，**drop 后耗时 255ms 且行已在库**（验证 Drop join）。
  3. 默认同步：200ms 慢传输下 `direct_signal_insert` 耗时 205ms 且返回前行已落库。
  4. 180 条快速插入 + drain 两轮 → 180 行零丢失；随后 250ms 慢失败：调用 <120ms 返回，drain 耗时 254ms 且返回时 WARN 已写入、行未入库（验证 drain 等 worker 完成）。
  5. 40 并发失败 → 恰好 40 条完整 WARN、符号集 40 个无交错丢失，0 行入库。
- 独立 probe（`zz_qa_m2_perf3_drain.rs`，测后已删）：最小 `ReplayEngine` + 记录 sink：
  - 成功：`["status:running", "drain", "destroy_tpa", "status:completed", "stats", "write_stats"]`，drain 恰 1 次且先于 destroy/status。
  - 失败（write_buffer flush Err）：`["status:running", "flush", "drain", "destroy_tpa", "status:failed"]`，drain 仍恰 1 次且先于 failed 状态。
- committed 测试：`m2_cli_prod` 2 项（drain/WARN/Drop 基础 + 慢传输非阻塞/drain 等待/默认同步）+ 合并后的 TPA 8 项全绿；tamper T7/T8/T11/T12 均被 committed 捕获；**盲区**：T9（删 Drop）与 T10（删 `ReplayEngine::run` 的 drain 调用）下 committed 全绿，独立 probe 捕获（N6）。

---

## 3. 测试结果

### 3.1 全量 7 crate（`--offline`）

```bash
CARGO_TARGET_DIR=/private/tmp/qa-m2-perf3-target cargo test \
  --manifest-path /private/tmp/qa-m2-perf3/rust/Cargo.toml \
  -p richer-backtest -p richer-engine -p richer-fa -p richer-strategy \
  -p richer-cli -p richer-analysis -p richer-core --offline
```

结果：**exit 0；1650 passed / 0 failed / 3 ignored**；**173 个 Running 测试二进制 + 7 个 Doc-tests = 180 个 test result 行**（Doc-tests 均 0 tests）。3 个 ignored 为既有：`bench_engine_load_rows`、`bench_gzip_stream_memory_shape`、`dump_fuzz_samples`。
（首次运行因缺 untracked `config/strategy-packs/trading-standard-v1.json` 使 `tools_cli7::strategy_cli_js_oracle_parity` 失败；临时复制该文件后重跑全绿，随后删除副本。）

关键套件（全部 0 failed）：
| 套件 | passed |
|---|---|
| `m2_cli_prod`（含 TPA 8 + perf3 async 2） | 32 |
| `m2_perf_round3` | 4 |
| `richer-backtest --lib`（`round3_runtime_tests` 2） | 2 |
| `m2_t5_buy_path` | 15 |
| `m2_t5_t7_row_fixtures` | 3 |
| `m2_t9_fixtures` | 16 |
| `m2_t9_gate_replay_fixtures` | 4 |
| `m2_t9_idscript_fixtures` | 4 |
| `m2_fixtures_parity` | 14 |
| `m2_write_buffer` | 14 |
| `m2_t4_replay` | 13 |
| `m2_qa_probes` | 44 |
| `m2_perf_round2_concurrency` | 7 |
| `m2_perf_round2_write_http` / `m2_perf_round2_http` | 2 / 2 |
| `m5_tpa_fa_state` / `tpa_active_oracle` | 2 / 1 |

与报告计数差异核对：报告 **1629 passed / 0 failed / 3 ignored** 对应分支基线 `51d1db6ef` + perf3（净新增 8 个 `#[test]`：4 `m2_perf_round3` + 2 lib + 2 m2_cli_prod）；合并到 HEAD 时并入 main 侧 21 个测试（`51d1db6ef..ae06a290d` 在 7 个 crate 的净新增：`richer-cli +17`、`richer-engine +2`、`richer-backtest +1`、`richer-analysis +1`），故合并树为 **1650 = 1629 + 21**，精确吻合，非报告虚报（N1 建议注明所测 tree）。

### 3.2 `-D warnings`

```bash
RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-m2-perf3-target cargo check --tests --offline \
  --manifest-path rust/Cargo.toml \
  -p richer-backtest -p richer-engine -p richer-fa -p richer-strategy \
  -p richer-cli -p richer-analysis -p richer-core
```

结果：**exit 0，输出 0 行 `warning:`**（`Finished dev profile in 35.41s`）。

### 3.3 静态扫描 / 依赖 / 空白

- `git diff ae06a290d HEAD -- 'rust/crates/*/src/**'` 新增行扫描 `unwrap()` / `.expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `unsafe` / `SystemTime` / `.round()`：**0 命中**。
- `rust/Cargo.toml`、`rust/Cargo.lock`、各 crate `Cargo.toml`：diff **0 文件**；无新 crate。
- `git diff ae06a290d HEAD -- docs/rust-migration/divergence.json config/`：**空**（未改策略/因子/门层/divergence）。
- `git diff --check ae06a290d HEAD`：命中 `docs/rust-migration/README.md:355: new blank line at EOF.`（与报告 §4「`git diff --check` 干净」不符，N2；仅文档尾空行）。

---

## 4. Tamper 反证（临时改坏生产码 → 跑测试 → 逐字节还原并核对 sha256）

`run_tampers.py` / `run_tampers2.py`（临时脚本已删；每项 restore 后 sha256 与基线一致，最终 `git status` 无 tracked 改动）：

| # | 临时篡改（文件） | 目标测试 | 结果 |
|---|---|---|---|
| T1 | `backtest_runtime.rs` `pos.get(&key)` → 永 miss 键 | committed `round3_runtime_tests::build_pull_index_matches_linear_reference_order_and_rows` | **FAIL（捕获）** |
| T2 | `js_json.rs` `json_number_to_serde` 强制 `from_f64`（去整数存储） | committed `m2_perf_round3::js_to_serde_matches_legacy_stringify_parse_edges_and_random` | **FAIL（捕获）** `{"a":1.0…}` vs `{"a":1…}` |
| T3 | `write_buffer.rs` `obj_spread_entries` 覆盖改 append | committed `m2_write_buffer::metadata_acc_merge_same_batch_and_cross_batch` | **FAIL（捕获）** |
| T4 | `tick_debouncer.rs` `advance` fire `tick: e.tick` → `None` | committed `m2_perf_round3::tick_debouncer_is_pending_and_advance_match_reference` | **FAIL（捕获）** `step 2 fire[0] tick` |
| T5 | `condition_evaluator.rs` `evaluate_ast_arc` 恒 `Ok(false)` | committed `strategy_engine_spec` | **FAIL（捕获）** 3 项（`evaluate_eligibility_and_selection` 等） |
| T6 | `lifecycle.rs` `factor_map_to_jsval` 跳过 `StrOwned` | committed `m2_perf_round3::factor_map_to_jsval_direct_matches_adapter_composition` | **FAIL（捕获）** `factor_map len` |
| T7 | `prod.rs` 忽略 `with_async_direct_signal_inserts`（强制同步） | committed `m2_cli_prod::prod_replay_sink_async_direct_insert_returns_before_http_and_drain_waits` | **FAIL（捕获）** 耗时断言 |
| T8 | `prod.rs` 异步失败分支去掉 WARN 日志 | committed `m2_cli_prod::prod_replay_sink_async_direct_signal_inserts_drain_and_log_failures` | **FAIL（捕获）** |
| T9 | `prod.rs` 删除 `impl Drop for ProdReplaySink` | committed `m2_cli_prod prod_replay_sink_async` vs 独立 probe `qa_async_drop_joins_in_flight_success` | committed **PASS（盲区 N6）**；probe **FAIL（捕获）** |
| T10 | `replay.rs` `ReplayEngine::run` finally 去掉 `self.sink.drain_direct_writes()` | committed `m2_cli_prod` async 2 项 + `m2_t4_replay` 13 项 vs 独立 probe `zz_qa_m2_perf3_drain` | committed **PASS（盲区 N6）**；probe **FAIL（捕获）** |
| T11 | `prod.rs` 异步 worker 跳过 insert（行丢失） | committed `m2_cli_prod` async + 独立 probe 并发用例 | 两者 **FAIL（捕获）** |
| T12 | `prod.rs` `drain_direct_writes` 改 no-op（含 Drop） | committed `m2_cli_prod` 慢传输用例 + 独立 probe drain 等待用例 | 两者 **FAIL（捕获）** |

结论：报告所列 T1–T7 均被 committed 测试捕获（与报告一致）；额外发现 committed 套件对 **Drop join**（T9）与 **run finally drain 调用**（T10）无回归防线，但独立 probe 均能捕获（N6 建议补 committed 断言）。

---

## 5. 独立 probe 汇总（均零 DB / 零真实网络，测后已删）

| probe | 用例/范围 | 结果 |
|---|---|---|
| `zz_qa_m2_perf3_json.rs` | 65,510 f64 `to_serde` 存储/位模式；10,657 `from_serde` 随机+边界；深度/Raw | 3 passed；仅发现 N4 深度 128 off-by-one |
| `zz_qa_m2_perf3_eval.rs` | 67,477 条件×因子：`evaluate_ast_arc`（首次/缓存）vs 参考 `evaluate_ast` vs `evaluate_str` | 1 passed（全部相等，含错误文案） |
| `qa_pull_probe`（临时追加 lib 测试，已还原） | 600 tick 全字段 + 1200 tick 分组 + vt=-0.0 针对 | passed；仅 N5 vt=-0.0 理论差异；非零差异 0 |
| `zz_qa_m2_perf3_async.rs` | 3×40 并发成功/失败/精确 WARN、峰值并发 40、Drop join 255ms、默认同步 205ms、180 行零丢失、慢失败 drain 254ms、40 并发失败 WARN | 5 passed |
| `zz_qa_m2_perf3_drain.rs` | 最小 ReplayEngine 成功/失败路径 finally drain 顺序与次数 | 1 passed |

---

## 6. 182 基准 / 报告审计（只读文本核对，未重跑 / 未连 182）

复核对象：`docs/rust-migration/gates/m2-perf-round3-report.md`、`README.md` 第三轮附录、`specs/richer-backtest/{backtest-engine,tick-cache-writebuffer-stats}.md` 附录。

- **数值内部一致性**（全部核对通过，无夸大）：
  - 新实验 `2baaee5c-3e1e-428d-b2af-a6b76a014459` final clean：装载 10.7s（05:06:05.610→05:06:16.298 = 10.688s）；回放 05:06:17.780→05:08:24.664 = **126.884s**；flush 62 次合计 45.231s（均 729.5ms，占回放 35.6% ≈ 36%）；完整性三条 0/0/0。
  - 倍率：206.591/126.884 = **1.628×**（报告 1.63×）；205.192/126.884 = **1.617×**（1.62×）；66.432/126.884 反向 = **1.910×**（1.91×）；第二轮 206.591/66.432 = 3.11×；139.412→126.884 差 12.528s（−12.5s）与 blocked 140 行自洽；692(信号)+140(blocked)=832（与 JS 832 行一致）。
  - 对拍：JS `23460660` vs `2baaee5c` 诊断 diff=0，signals 832/832、trades 108/108、snapshots 3364/3364、tokenRows 15079/15079、tokenStatuses 15079/15079、perToken 52/52、tradeSignalRef 216/0；exact 53235 与第二轮同一 volatile 口径；stats 9 键/metrics 一致（33/52 = 63.461538% 与 winRate 吻合；18 亏 33 盈 + 1 平 = 52；bnbChange 2.57054 / totalReturn 24.7168% 对应初始 10.4 BNB 精确自洽）；版本 `PT333/CF1/FP183/AF3/BPF3/SPT8 / 包 v185` 与 README/spec 一致。
  - 报告 §5.1 profile 数字内部自洽：基线 loop 183.5s 与 `ensure_pull_index` O(N²) 定位；优化后 ensure_pull_index 1.48s = 0.47+0.75+0.25 ± 舍入；`dispatch_buy_fires` 41.9 = run_buy_eval 41.8；eval_buy_path 20.07 ≈ 各子项合计；flush_periodic 46.57s/61 与 final 45.231s/62 同量级。
  - 报告 §6 6 个实验行 UUID 唯一、全 completed 留行、主树 HEAD 3edb9f6e 未动、DB running/initializing=[]：**未远程复核**（N8）。
  - 诚实边界核对：明确「不构成 Gate 2 / 完整 M2-T9」「不构成门禁」；清单列明 flush 同步 45.2s/36%、FA process_tick 27.8s、gate prepare 8.98s、factor build ~22.4s、register/prune ~8.6s、curl 无 keep-alive、LTO 未做、仅单窗口 frozen、未重跑旧码同提交 A/B、30m 子窗不具代表性、异步仅覆盖 blocked SELL 行且无并发上限。**如实，无夸大**；对 JS 1.91× 慢于 JS 的表述已在摘要 1.3 与残留/诚实边界体现（建议如 QA round2 N7 那样在结论段补一句总括；已由 1.91× 明示，不视为问题）。
  - 与现有 QA 报告一致性：报告称 1629 passed 对应分支树；合并树实测 1650（N1）；报告称 `git diff --check` 干净但合并后 README:355 尾空行（N2，合入的附录带尾空行）；报告/README/附录仍写分支未 push/未合 main、README r7 仍写 round3 在途（N3）。
  - 报告「7/7 tamper 捕获」：独立复跑 T1–T7 全部被对应 committed 测试捕获，声称属实；补充发现 T9/T10 committed 盲区（N6，报告未声称覆盖这两项）。
- **未独立验证项**：182 计算环境、日志、导出 JSON、DB 实验行与主树 HEAD 均未访问；`2baaee5c` 实测数值与「diff=0 / 精确 53235 volatile」仅做文本内部一致性与证据链合理性审计（无随仓库证据文件）。本结论不依赖 182 数值：语义保持与异步写安全由本地全套测试、5 组独立 probe 与 12 项 tamper 独立支撑。

---

## 7. 发现清单

### Blocking（B）

- **无（B=0）**。

### 非阻断 / 盲区 / 文档差异（N）

1. **N1 测试计数口径差（非缺陷）**：报告 1629 passed/0 failed/3 ignored 对应分支基线 `51d1db6ef`+perf3（净 +8 测试）；合并 HEAD `419b12722` 7 crate 实测 **1650 passed / 0 failed / 3 ignored**（173 binaries + 7 doc-tests），差值 +21 精确等于 main 侧 `51d1db6ef..ae06a290d` 在 7 个 crate 的净新增 21 个测试；`m2_cli_prod` 报告口径 24，合并后 32（+TPA 8）。建议报告注明所测 tree。
2. **N2 `git diff --check` 并非干净**：`docs/rust-migration/README.md:355: new blank line at EOF.`（perf3 附录带入），报告 §4 声称干净；仅空白，建议删尾空行。
3. **N3 文档分支/状态滞后**：合并后 README r7 段与「当前阻塞/并行分支」仍写 "perf round3 在途 / 未交付 / 未 QA / 分支 `feat/m2-perf-round3` 在 51d1db6ef 0 commits ahead"；新附录写 "未 push / 未合 main"；报告 §0/§6 写分支未 push。建议更新为合并提交 `74695aead` 与 QA 状态。
4. **N4 `to_serde_value` 深度守卫 off-by-one（理论边界）**：恰好 128 层嵌套数组旧 `serde_json::from_str` 递归上限返回 Null，新返回完整数组；≤127 与 ≥129 行为一致；旧 `Raw` 全局深度 vs 新分段守卫仅在极深边界理论不同。正常行/metadata 深度远低于 128，不影响 182 对拍；committed 测试未覆盖该边界。建议将守卫阈值调齐或修正文案，或补边界断言说明接受差异。
5. **N5 pull index `vt=-0.0` 有符号零规范化差异（不可达）**：`replay_tick_to_jsonvalue` 对 `vt=-0.0` 产出 `+0.0`（旧 build_pull_index 经 `serde_json::Number::from_f64` 保留 `-0.0`）；其它字段/分组/顺序 0 差异；JsVal tick_vals 路径旧/新均 +0；生产 vt 来自正 Epoch 毫秒块时钟，且 JS `JSON.stringify(-0)="0"`、`-0==0`，无输出可观察差异。另报告 §3.1「`lowercase_key` 对已小写 ASCII 地址零分配」在 `build_pull_index` 因 `.into_owned()` 实际仍每 tick 分配 String（性能结论不受影响）——见 N9。
6. **N6 异步写的 committed 测试盲区 + 残余**：T9（删 Drop join）与 T10（删 `ReplayEngine::run` finally drain）下 committed 测试全绿，独立 probe 捕获；建议补 committed 断言（Drop 后行必须落地；run 成功/失败都调用 drain 且先于终态）。残余：worker 每行起线程无并发上限（报告已列）；`join()` 错误被忽略（worker panic 会静默丢行无 WARN，实际 `insert_rows` 不 panic，风险低）；worker 内 `row.clone()` 非必要；异步线程日志与主线程可能交错行序（JS 异步同样不保序）。
7. **N7 write_buffer 非对象 truthy metadata 的 accumulator 理论差异**：首条 insert metadata 为 truthy 非对象时，旧代码 accumulator 记 `{}`（`obj_spread` 语义），新代码 `None => md.clone()` 记原标量；insert 行本身不变、后续 update 合并继续走 `obj_spread` 收敛一致、生产 caller metadata 恒为 Object，仅调试 `snapshot_json` 可观察，无生产可观测影响。
8. **N8 182 实测未独立复核（诚实边界）**：未连 182、未查 DB、未重跑基准；报告中的装载 10.7s / 回放 126.884s / flush 45.231s/62 / 诊断 diff=0 / exact 53235 / `2baaee5c` 等 6 实验行 completed 留行 / 主树 HEAD `3edb9f6e` 未动等均未独立验证（仅文本内部一致性与证据链合理性审计，未见随仓库证据文件）。结论为 PASS（范围限定）不依赖 182 数值。
9. **N9 文档精度（性能细节）**：`lowercase_key` Cow 优化在 `build_pull_index` 被 `.into_owned()` 抵消（仍每 tick 分配，HashMap 查找 O(1) 已达成）；报告「零分配」表述不准确。另测试环境 `tools_cli7` 依赖 untracked `config/strategy-packs/trading-standard-v1.json`（既有环境前提，非本轮缺陷；按任务临时复制并已清理）。

---

## 8. 结论与范围声明

- **本报告范围结论：PASS（范围限定）**——M2 性能第三轮合并解决正确（main TPA 与 perf3 双方代码/测试/文档完整）；`ensure_pull_index`/pull index、直接 `serde_json::Value ↔ JsonValue` 转换、买路径 clone/pre-screen、debouncer、`factor_map_to_jsval`、`StrategyEngine::evaluate` plan cache 复用、write_buffer metadata 合并、`TradeSignal::into_database_format`、以及生产 opt-in 的异步 blocked-signal 直接 INSERT（并发/失败 WARN/Drop join/run finally drain/默认同步）经静态审阅、全量测试（**1650 passed / 0 failed / 3 ignored**）、`-D warnings`（0）、静态扫描（0）、5 组独立 probe（含 65,510 数值差分、67,477 条件差分配对、并发/失败/Drop/drain 探针）与 **12 项 tamper** 核对，**语义保持、无数据竞态/漏行/死锁，未发现阻断缺陷**；182 报告数值与诚实边界内部一致、无夸大（未远程复核，N8）。唯一实际代码边界发现为 N4（128 层病态 JSON）与 N5/N7（不可达/理论），N6 为 committed 测试盲区但独立探针已覆盖。
- **明确不构成**：完整 Gate 2 / M2-T9；不覆盖多窗 w1~w4/金狗、真实 M1-T4+M3+M5 端到端、warm 装载重测、LTO；不改变性能收口结论（仍 126.9s vs JS 66.4s ≈1.91×，flush 同步阻塞 45.2s/36%、FA process_tick 27.8s、curl 无 keep-alive 等残余未解决）；未改 `divergence.json`、策略/因子/门层/阈值。
- 建议后续：修 N2 README 尾空行、更新 N3 文档状态、注明 N1 测试 tree；为 N6 补 committed 回归（Drop join 成功行 + run finally drain 顺序）、修正 N9 措辞；N4/N5/N7 按需在注释/测试中登记为已知接受边界或对齐旧行为。

（本条 QA 报告仅提交在新分支 `qa/m2-perf-round3`（基于 `419b12722`），未 push，未修改 main。）
