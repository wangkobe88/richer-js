# M2 回放性能第三轮优化报告（P1 隐藏 O(N²) pull index / 直接 JSON 转换 / 买路径与去抖热路径 / 异步直接落库）

- 日期：2026-12-25（UTC）
- 作者：rm-rust-dev / rm-integration-dev
- 分支：`feat/m2-perf-round3`（本地 worktree `/private/tmp/rm-m2-perf3`，**未 push、未合 main**）
- 基线：`main` @ `51d1db6ef8a6b84ba4b8658154b7f4f356d9aeac`（含第二轮 `42fdd4768`）
- 前序输入：`docs/rust-migration/gates/m2-perf-round2-report.md`、`qa-m2-perf-round2-verification.md`
- **不构成 Gate 2 / 完整 M2-T9**；不改任何 QA 报告原文，不改 `divergence.json` 既有项，不改策略/因子/门层/精度/任何输出语义

## 1. 结论摘要

1. **定位并修复了一个被前两轮 profile 归入 `eval_buy_path` 的隐藏 O(N²) 热点**：`ensure_pull_index` 的 `build_pull_index` 对每个 tick 线性扫描 token 列表（330k ticks × 17k tokens），并在每个 tick 上走 `to_json() -> to_string() -> parse_json` 与全量 `JsVal` 构造。改为 `HashMap` 索引 + 直接 `ReplayTick -> JsonValue/JsVal` 构造（逐位镜像旧管线）、`set_wallet_ticks_index` 对象快路径后，**`ensure_pull_index` 降至 1.48s**（build 0.47s + tick_vals 0.75s + TPA index 0.25s）；主循环最长事件循环占用 `34,459ms → 1,518ms`。
2. **其余语义保持优化**：直接 `serde_json::Value ↔ JsonValue` 转换（去掉热路径 stringify+parse）；买路径 `PoolToken` clone 由 229,267 次降到 12,816 次并去掉二次 clone；买腿触发 JSON 对不使用它的生产 runtime 关闭（hooks 默认仍生成）；去抖 `is_pending` + `advance` 搬移条目免克隆；`factor_map_to_jsval` 单趟直转；`StrategyEngine::evaluate` 复用编译 plan；write-buffer metadata 合并减少深克隆；`TradeSignal::into_database_format` 移动 metadata；**生产 CLI 的 blocked-signal 直接 INSERT 改为 JS 同款 fire-and-forget（opt-in，测试/fixture 默认仍同步）并在终态前 drain**。
3. **182 同一窗口/同一缓存干净实测**（新实验行 `2baaee5c`，completed 留行）：
   - **回放 126.884s**（第二轮 clean frozen 206.591s → **1.63×**；第二轮 warm 205.192s → 1.62×；JS 基线 `23460660` 66.432s → **1.91×**，第二轮为 3.11×）。干净对照 `opt1`（不含异步直接落库）**139.412s** → final **126.884s**（−12.5s 来自 blocked 140 行直接 INSERT 不再阻塞主循环）。
   - 62 次 flush 合计 **45.231s**（均 729.5ms；第二轮 50.9s/52.1s）；装载 10.7s（frozen，零 DB）；完整性三条 **0/0/0**。
   - **对拍**：JS `23460660` vs final 诊断 **`equal=true, diffCount=0`**（signals 832/832、trades 108/108、snapshots 3364/3364、tokenRows 15079/15079、tokenStatuses 15079/15079、perToken 52/52，missing=0 extra=0；`tradeSignalRef checked=216 diffs=0`）；exact `diffCount=53235`（与第二轮同一 volatile 集合）；stats 9 键与 metrics 逐位相同；版本 `PT333/CF1/FP183/AF3/BPF3/SPT8 / 包 v185`。
4. 本地零 DB 测试：7 crate 全量 **1629 passed / 0 failed / 3 ignored**；`RUSTFLAGS="-D warnings" cargo check --tests` 0 警告；新增生产 diff 静态扫描 0 命中；无 `Cargo.toml`/`Cargo.lock` 变更、无新 crate；**7/7 tamper 反证均被对应测试捕获**。

## 2. 改动清单

| 文件 | 改动 |
|---|---|
| `rust/crates/richer-backtest/src/backtest_runtime.rs` | `ensure_pull_index`/`build_pull_index` 优化（`HashMap` 索引、`lowercase_key` Cow、直接 `ReplayTick` 行构造）；`replay_tick_to_jsonvalue`/`replay_tick_to_jsval`（镜像旧 `to_json`+vt/block_time+stringify/parse）；`run_buy_evaluation` 借用 `PoolToken` 做 cheap 预筛、通过后再 clone，`evaluate_buy_path` 改为接收 `&PoolToken` 去掉二次 clone；step12 `factors_val` 从 `FactorMap` 直转，`metadata` move 给 row；`fsf_eval` 早退放在 JsVal 转换前；`serde_value` 直转；新增 `#[cfg(test)] round3_runtime_tests`（2 项） |
| `rust/crates/richer-backtest/src/replay.rs` | `LoopRuntime::needs_buy_tick_json()`（默认 true；`BacktestRuntime` false）；主循环按需构造 buy debounce tick JSON；`is_pending` 代替 `pending_snapshot` 检查；`ReplaySink::drain_direct_writes()`（默认 no-op）在 `run()` finally 调用 |
| `rust/crates/richer-core/src/tick_debouncer.rs` / `ordered.rs` | `TickDebouncer::is_pending`；`advance` 改为 `mem::take(entries)` 后搬移保留/过期条目（非到期条目不 clone / 不 clone tick，输出顺序与快照移除法逐位一致）；`OrderedMap::from_entries` |
| `rust/crates/richer-backtest/src/js_json.rs` | 新增 `from_serde_value` / `to_serde_value`（直接转换；数字按 JS `JSON.stringify`→`serde_json::from_str` 的整数/浮点存储规则，含 >2^53 且 <1e21 整数的 JS 最短十进制回退；`Raw` 保持 legacy serde parse；深度守卫） |
| `rust/crates/richer-backtest/src/{backtest_io,prod}.rs` | `serde_to_js` / `js_to_serde` 改用直接转换；`ProdReplaySink` 新增 `async_direct_signal_inserts`（默认 **false**，`with_async_direct_signal_inserts(true)`）+ 后台线程队列句柄回收/`drain_direct_writes`/`Drop` join；blocked 行 WARN 文案保持不变 |
| `rust/crates/richer-cli/src/backtest_prod.rs` | 生产 CLI 构造 `ProdReplaySink` 时显式 `.with_async_direct_signal_inserts(true)`（仅生产入口；fixtures/测试默认同步） |
| `rust/crates/richer-backtest/src/write_buffer.rs` | `add_signal_insert`/`add_signal_update` 减少 metadata 深克隆（引用取值 + `obj_spread_entries`；保持合并键序/覆盖/累加器语义）；合并 existing pending update 不再先 clone 整行 |
| `rust/crates/richer-engine/src/abstract/lifecycle.rs` | `factor_map_to_jsval` 改为单趟 `FactorMap -> JsVal` 直转（跳过 `FactorResults` 中转，键序/值映射一致） |
| `rust/crates/richer-engine/src/entities/trade_signal.rs` | 新增 `into_database_format(self)`（复用同一 key-order 装配函数；`to_database_format` 保持兼容） |
| `rust/crates/richer-strategy/src/{condition_evaluator.rs,strategy/engine.rs}` | 新增 `evaluate_ast_arc`（compile-on-miss 复用 `tri_compiled` plan cache）；`StrategyEngine::evaluate` 改走 plan（此前 sell 腿未进 `tri_compiled`，每 tick 走递归参考解释器） |
| `rust/crates/richer-analysis/src/tpa_service.rs` | `set_wallet_ticks_index` 对 `JsVal::Object` 行直接用条目引用查找（非对象保持原 `prop` 路径），去掉每 tick 多次线性 `prop` clone |
| 测试 | 新增 `tests/m2_perf_round3.rs`（4 项差分/去抖反证）；`backtest_runtime.rs` 内置 2 项（tick JSON/JsVal 镜像、pull index 分组）；`m2_cli_prod.rs` 新增 2 项（异步直接落库 drain/WARN 与慢传输非阻塞时序）；既有 fixtures 全绿 |

无 `Cargo.toml`/`Cargo.lock` 变更；无新外部 crate；无策略/因子/门层/阈值/精度改动。

## 3. 优化项与语义保持依据

### 3.1 `ensure_pull_index` O(N²) 修复（本轮最大收益）

- 旧 `build_pull_index`：每 tick `out.iter_mut().find(|(k,_)| *k == key)`（17k token 线性扫描）+ `t.to_json()`→`v.to_string()`→`custom parse_json` + `to_lowercase` 分配；`ensure_pull_index` 还逐 tick 构造 `Value` 再 `JsVal::from_json_value`，随后 `set_wallet_ticks_index` 每 tick 多次 `JsVal::prop` 线性扫描（26 键）× clone。
- 新：`HashMap<String, usize>` 定位 bucket（首次出现顺序不变）；`lowercase_key` 对已小写 ASCII 地址零分配，否则回退原 Rust `to_lowercase()`；`replay_tick_to_jsonvalue` / `replay_tick_to_jsval` 按 `ReplayTick::to_json` 的同序同字段直接构造（数字遵循旧 `num_json`：非有限→Null、±0→+0、其余原 f64；raw 字段走 `from_serde_value`/`from_json_value`；vt/block_time 插入位置与合成规则一致）；`set_wallet_ticks_index` 仅 `JsVal::Object` 走条目引用快路径，其余类型逐字保留旧路径。
- 反证：`round3_runtime_tests::tick_json_and_jsval_helpers_match_legacy_pipeline`（300 个合成 tick × 含 `vt` 缺失/NaN、`block_time` 缺失/存在、raw null/字符串/布尔、-0/NaN，逐字节比较旧管线 JsonValue 与逐值 bits 比较 JsVal）；`build_pull_index_matches_linear_reference_order_and_rows`（900 tick / 61 token 交错 + 大写地址，对照旧线性实现输出顺序与每行内容）。tamper T1 改坏分组映射即失败（901 vs 62 组）。

### 3.2 直接 `serde_json::Value ↔ JsonValue` 转换

- 旧 `serde_to_js` = `parse_json(&Value::to_string())`，`js_to_serde` = `serde_json::from_str(&JsonValue::stringify())`；用于每次 signal/trade/snapshot/token 入队与 flush 取数、`serde_value`、`engine_load` 的 tick JSON。
- 新 `from_serde_value` / `to_serde_value`：
  - `Value -> JsonValue`：逐键同序；Number 取 `as_f64()`（与 JS `StringToNumber` 十进制精舍一致，含 u64/i64 大整数）。
  - `JsonValue -> Value`：非有限→`null`、±0→整数 0；安全整数（|x|≤2^53−1）直接 `u64/i64` 存储；**|x|>2^53 且 <1e21 的整数回退到 `jsnum::number_to_string` → `serde_json::from_str`**，逐位保留 JS 最短十进制与 serde 整数/浮点存储选择（差分测试显式捕获 `2^63` → `"9223372036854776000"` 而非 `9223372036854775808`）；其余有限数 `Number::from_f64`（旧路径同样落 f64）；`Raw` 保留旧 `serde_json::from_str(raw)`。
- 反证：`m2_perf_round3.rs` 两个差分测试覆盖边界值表（i64/u64 边界、2^53±1、2^63、2^64、1e20、1e21、-0、subnormal、f64::MAX、NaN/Inf、unicode、Raw、嵌套）+ 各 2000 个随机 value；同时比较 `Value::to_string()` 与结构相等（捕获整数/浮点存储差异）。tamper T2 去掉整数分支强制浮点存储即失败。

### 3.3 买路径 / 去抖 / 卖路径 / 写缓冲热路径

- **PoolToken clone**：`run_buy_evaluation` 改为先借用 `state.get_pool_token` 做 early-exit + cheap pre-screen（含 `pool_token_to_jsval(token)` 借用），`may_trigger` 通过并建完 factors 后才 clone 一次；`evaluate_buy_path` 接收 `&PoolToken` 删去内部二次查找+clone。行为等价：cheap 期间只读 `state`（`ctx.fa` 独立），clone 时点状态未变；bought 票仍先执行 `build_factor_map` 再返回（历史顺序保留）。profile：`token_clone_run_buy` calls 229,267→12,816。
- **buy debounce tick JSON**：`LoopRuntime::needs_buy_tick_json()` 默认 true（hooks/测试继续收到完整 tick JSON）；`BacktestRuntime` 覆写 false——其 `do_evaluate_buy_path` 对 tick 仅 `let _ = tick;`，生产路径从未消费。`tick_serde_value` calls 297,215 但耗时 3.07s→0.019s；`touch_virtual` 仍收到显式 `touch_ts`（不受 tick=None 影响）。
- **debouncer**：`is_pending` 等价于旧 `pending_snapshot().iter().any(...)`；`advance` 由 `entries_snapshot()`（全量 clone String+tick Value）改为 `mem::take(entries)` 搬移，到期条目按原插入序 fire、未到期按原序保留，`stats.fired`/`remove` 语义一致。反证测试用参考快照公式逐 step 对拍 200 步（token/fire_ts/tick/剩余序列）。
- **`factor_map_to_jsval` 单趟直转**：映射表与 `adapter_for_frame + factor_results_to_jsval` 完全相同（Number/Bool/Str/StrOwned/Null/Undefined、键插入序）；替换 runtime 中 4 处 `factor_results_to_jsval(&adapter_for_frame(factors))` 以及 buy 信号 `factors_val`（已知 `factors_ref`）。测试 `factor_map_to_jsval_direct_matches_adapter_composition` 覆盖全部值类型/特殊数/动态 key 逐值 bits 相等；tamper T6 丢键失败。
- **`StrategyEngine::evaluate` plan cache**：新增 `evaluate_ast_arc(Arc<Ast>, FactorResults)`，对缺失 plan 编译并写入与 `evaluate_tri_arc` 共享的 `tri_compiled`（Weak 存活校验/容量清理同款），再 `eval_plan_bool`；语义与参考求值器一致（fast_plan 既有全套 parity 测试覆盖，且 buy 路径早已走该 plan）。此前 buy legs 由 `may_trigger` 写入 cache，sell legs 未写入，每 held tick 的 51 个策略评估全走递归参考解释器。
- **write-buffer 合并**：`add_signal_insert` 直接用 `obj_get` 引用，`acc` 缺失时只 clone 一次；`add_signal_update` 用引用计算 `obj_spread`、新增 `obj_spread_entries` 按旧 `obj_spread`（base 序 + over 就地覆盖/追加）语义合并 accumulator；existing pending update 合并去掉整行 clone。公开行为（metadata 累计、跨批保留、覆盖优先级、错误注入）由 `m2_write_buffer`/`m2_fixtures_parity` 锁定；tamper T3 破坏覆盖即失败。
- **`TradeSignal::into_database_format`**：生产调用点 `build_signal_row` 移动 metadata（旧 `to_database_format` 对 410+ 键 metadata 再 clone 一次），`do_evaluate_buy_path` 不再 clone `metadata` 给 row；输出 key 顺序由共享装配函数保证与旧版逐键相同。
- **`fsf_eval` 早退前置**：`cfg_present/detection` 判定不依赖任何转换，先把无配置+非检测腿的早退放到 `pool_token_to_jsval` / `factor_map_to_jsval` 之前（无副作用重排）。
- **`ProdReplaySink` blocked 行异步 INSERT（对齐 JS）**：JS `_persistFactorSellFilterSignal` 明确注释并实现为 **fire-and-forget**（不 await，`.catch` 打 WARN）。Rust 之前逐行同步 curl INSERT，140 行在 profile 中耗时 **13.22s**（94ms/行，阻塞主循环）。新逻辑：仅生产 CLI 构造时 `with_async_direct_signal_inserts(true)`，`direct_signal_insert` 起后台线程执行同类 INSERT（复用 `db.clone()`/`logger.clone()`，同款 WARN 文案），回收已结束句柄防堆积；`ReplayEngine::run` finally 调 `sink.drain_direct_writes()`（默认 no-op，fixture sink 不受影响）并在 `ProdReplaySink::Drop` 再兜底 join，确保进程退出/导出前所有行落库（对应 Node 事件循环 drain pending promises）。默认构造仍同步（既有 `m2_cli_prod` 同步日志断言/fixtures 顺序逐字不变）。

## 4. 测试、警告、静态扫描

- 本地零 DB/网络：`cargo test --offline -p richer-backtest -p richer-engine -p richer-fa -p richer-strategy -p richer-cli -p richer-analysis -p richer-core` → **1629 passed / 0 failed / 3 ignored**（177 个测试二进制 exit 0；3 ignored 为既有 ignored bench）。
- 新增测试：`tests/m2_perf_round3.rs` 4 项（serde↔JsonValue 边界+随机各 2000 差分、`factor_map_to_jsval` 对照、TickDebouncer `is_pending`/`advance` 200 步参考对拍）；`backtest_runtime::round3_runtime_tests` 2 项；`richer-cli/tests/m2_cli_prod.rs` +2 项（异步 direct insert drain/WARN；慢传输下非阻塞返回 + drain 等待 + 默认同步保持）。核心既有套件全绿：`m2_fixtures_parity`、`m2_t5_buy_path`、`m2_t5_t7_row_fixtures`、`m2_t4_replay`、`m2_t9_fixtures`、`m2_t9_gate_replay_fixtures`、`m2_t9_idscript_fixtures`、`m2_write_buffer`、`m2_cli_prod`（24）、`m2_perf_round2_*`、richer-strategy 全量、richer-analysis/richer-core 全量。
- `RUSTFLAGS="-D warnings" cargo check --tests --offline`（7 crate）：**0 warning**。
- 生产 diff 静态扫描（`git diff 51d1db6ef -- 'rust/crates/*/src/**'` 新增行）：无 `.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `unsafe` / `SystemTime` / `.round()`；无 `Cargo.toml`/`Cargo.lock` 变更；无新 crate；`git diff --check` 干净。

### 4.1 Tamper 反证（临时改坏生产码 → 目标测试必须红灯 → 备份逐字节还原）

| # | 临时篡改 | 目标测试 | 结果与断言 |
|---|---|---|---|
| T1 | `build_pull_index` 分组查找键改 `"__never__"`（永远新建组） | `richer-backtest --lib round3_runtime_tests` | FAIL：groups `901 vs 62` |
| T2 | `json_number_to_serde` 跳过整数分支（强制 `from_f64`） | `m2_perf_round3::js_to_serde_...` | FAIL：`{"a":1.0,...}` vs `{"a":1,...}`（整数/浮点存储差异） |
| T3 | `obj_spread_entries` 覆盖改为一律 append（不覆盖同键） | `m2_write_buffer` | FAIL：`metadata_acc_merge_same_batch_and_cross_batch` |
| T4 | `TickDebouncer::advance` fire event `tick: None` 丢负载 | `m2_perf_round3::tick_debouncer_...` | FAIL：`step 2 fire[0] tick` |
| T5 | `evaluate_ast_arc` 恒返回 `Ok(false)` | `richer-strategy` 全量 | FAIL：`strategy_engine_spec` 3 项（evaluate_eligibility/selection 等） |
| T6 | `factor_map_to_jsval` 跳过 `StrOwned` 键 | `m2_perf_round3::factor_map_...` | FAIL：`factor_map len` |
| T7 | `with_async_direct_signal_inserts` 忽略入参（强制同步） | `m2_cli_prod::prod_replay_sink_async_direct_insert_returns_...` | FAIL：`async direct_signal_insert must not block on HTTP (took 401ms)` |

还原后全部测试重新全绿（tamper 文件与备份 `cmp` 一致）。

## 5. 182 真实窗口基准（2026-12-25 UTC）

- 窗口：`2026-12-23T00:00:00Z ~ 2026-12-24T04:40:00Z`（28.67h；330,590 ticks / 17,298 tokens / 51 strategies；`backtest.signalGateReal=true`；点位类型激活 11 个；策略包 `trading-standard-v1 v185`）。
- 182 隔离工作树逐轮新建/清理（基础 `3edb9f6e3` + `3edb9f6e3..51d1db6ef` 补丁 + 本轮补丁；`mk` 版本横幅 `PT333/CF1/FP183/AF3/BPF3/SPT8`）；frozen 缓存复用 `/home/ubuntu/richer-js-m2parity-rerun/.../win-20261223t000000000z_20261224t044000000z`（43MB）；运行前后 DB backtest running/initializing 均为 `[]`；未跑 live；未改 182 主树（清理后 HEAD 仍 `3edb9f6e3`）；所有新建实验行 completed 留行。

| 运行 | 说明 | 回放 | flush 合计/次数 | 装载（frozen） | 对拍 JS |
|---|---|---|---|---|---|
| JS `23460660` | 上一轮基线（复用日志，不重跑） | 66.432s | 32.2s / 62 | 54.4s（warm） | — |
| Round2 warm `2cc810e9` | 第二轮 clean | 205.192s | 52.119s / 62 | 68.9s（warm） | diag 0 |
| Round2 frozen `8d4167e9` | 第二轮 clean | 206.591s | 50.936s / 62 | 14.0s | diag 0 |
| 本轮基线 `95b6ffc8` | `51d1db6` + 临时插桩（R3PROF，仅分解用） | 183.622s | 44.638s / 61 | 10.7s | — |
| 本轮 `f75819c8`（opt1 clean） | 本地全部优化（不含异步直接落库） | **139.412s** | — | 10.7s | 未单独导出 |
| 本轮 `4b0f3a73`（opt profile） | opt1 + 临时插桩（R3PROF，定位残余） | 154.622s | 46.565s / 61 | — | — |
| **本轮 final `2baaee5c`** | **提交态 clean（含异步直接落库）** | **126.884s** | **45.231s / 62（均 729.5ms）** | **10.7s** | **diag diff=0** |

- 本轮 final 实测：`回放数据就绪: 330590 tick / 17298 token` → 装载 10.7s（首次日志 05:06:05.610 → 05:06:16.298），开始回放 05:06:17.780，回放完成 05:08:24.664 = **126,884ms**；信号 692/108、交易 108（成功 108 失败 0）、debounceFired=229267、preFilterSkipped=23581、faPruned=16185、事件循环让出 6990 次（最长占用 1518ms）。
- 完整性三条：`[ERROR]=0`、`落库失败=0`、`因子门异常=0`。
- **对拍**（`scripts/rust-parity/compare.cjs --module backtest`）：
  - JS `23460660` vs final `2baaee5c` 诊断（`--ignore-volatile` + snapshots.created_at + tokenRows.id/created_at/updated_at）：**`equal=true, diffCount=0`**；signals 832/832、trades 108/108、snapshots 3364/3364、tokenRows 15079/15079、tokenStatuses 15079/15079、perToken 52/52，全部 matched missing=0 extra=0；`tradeSignalRef checked=216 diffs=0`；导出 `experimentStats` 9 键与 `metrics` 与 JS 逐位相同（52 票、18 亏 33 盈、winRate 63.46153846153846、bnbChange 2.5705427366223876、totalReturn 24.716757082907584）。
  - exact（无 ignore）：`equal=false, diffCount=53235`（与第二轮同一 volatile 集合：id/created_at/updated_at/executed_at/metadata.signalId/signal_id/calculatedAt/stopped_at/observation 等）。

### 5.1 本轮 profile 定位与残余热点（临时 `R3PROF` 插桩，未入提交）

- **基线 `95b6ffc8`**：loop 183.5s；`dispatch_buy_fires` 70.9s（`run_buy_eval` 70.5s）；`eval_buy_path` 50.9s（其可计时子步合计 ~17s——**缺口 ~33s 经后续定位为 `ensure_pull_index` 旧 O(N²)**；最长事件循环占用 33,075ms）；`FA::process_tick` 25.0s（wallet 7.2s / block 0.64s / epr 0.09s / recent 0.94s / 其它 ~16s）；held: `build_factor_main` 8.25s + `held_branch` 15.8s（`eval_sell_path` 14.27s，其中 `fsf_blocked_row` **13.22s/140 次**同步直接 INSERT）；`register_reanchor` 3.47s；`prune` 4.0s；`flush_periodic` 44.6s/61；`tick_serde_value` 3.07s + `pending_snapshot` 1.07s + `touch_buy` 0.96s + `advance_buy` 3.06s；`write_buffer add_signal_update` 4.14s。
- **优化后 profile `4b0f3a73`**（插桩自身约 +15–25s，仅看结构）：loop 154.4s；`dispatch_buy_fires` 41.9s（run_buy_eval 41.8s：cheap_build 9.39s、token_js_cheap 3.55s、cheap_adapter 1.33s、may_trigger 1.80s、trigger_build 3.56s、eval_buy_path 20.07s、token_clone 0.18s）；`eval_buy_path` 20.07s（gate_layer 10.60s = prepare 8.98s〔pull 1.71 / snapshot build 7.07〕+ fp 0.95s + effects 3.51s；step4 full rebuild 1.55s；step3 0.15s；write_buffer update 3.21s/2016）；`FA::process_tick` 27.80s（wallet 8.28s / block 0.68s / recent 1.08s / 其它 ~17.4s）；held `build_factor_main` 9.46s + `held_branch` 16.09s（`eval_sell_path` 15.19s = `fsf_eval` 14.26s，其中 **`fsf_blocked_row` 13.22s**、真正 `fsf_engine_eval` 仅 0.88s）；`ensure_pull_index` **1.48s**（build_pull_index 0.47 / tick_vals 0.75 / TPA index 0.25）；`register_reanchor` 4.16s；`prune` 4.46s；`flush_periodic` 46.57s/61；`serde_to_js` 0.18s、`js_to_serde` 0.77s；`tick_serde_value` 0.019s；`touch_buy` 0.41s。
- **残余（诚实留档，未做）**：
  1. **flush 仍同步阻塞主循环**（final 45.2s / 62 次，占回放 36%）：JS 为 fire-and-forget Promise 可与回放重叠且 undici 复用连接；Rust 每请求起 `curl` 子进程（无 TLS keep-alive），且周期 flush 同步。彻底解决需后台 flush 线程（缓冲 swap/stop/final flush/错误回传语义）或持久连接传输（无新 crate 下需自实现 TLS，不可行）——本轮只做了直接转换与 metadata clone 削减，未动 flush 并发模型。
  2. **FA `process_tick` ~27.8s**：wallet aggregation 8.3s（大量 map 插入/lowercase 分配、`to_lowercase` 非 Cow）、其它 ~17s（market/quiet/trend/EPR/price 跟踪等未细分）；`_recent_ticks`/`_rel_price_trend` 仍为 `serde_json::Value` 环形，未改 typed struct。
  3. **gate_prepare 8.98s/636**（snapshot build 7.07s、pull 1.71s）：buy_point snapshot 构造仍为大宗成本，未做内部分解优化。
  4. **factor build 合计 ~22.4s**（held full 9.46 + cheap 9.39 + trigger 3.56）：subset/full 构建未优化到键级；`adapter_for_frame` 仍逐键 clone String。
  5. **register_token 4.16s、prune 4.46s**：17k token 首次注册/cross-prune 及 339 轮 prune 的固定开销。
  6. **异步直接落库**只覆盖 blocked SELL 行（140 次/窗口）；`add_signal_insert`（buffer-off 路径）、`direct_token_status` 等仍同步。异步线程无并发上限（按到达率天然稀疏，本轮最坏 140 线程总量、峰值少量并发；如未来 blocked 行密集可加 worker pool）。
  7. **P3 未做**：LTO/codegen-units（未改 `Cargo.toml`，未在 182 测 LTO 构建）、`adapter_for_frame` key 复用、gate snapshot 微优化、FA typed ring。`fsf_eval`/`classify` 自身仅 0.88s，暂不值得为此大改 API。
- **基准诚实边界**：仅单代表窗口（2026-12-23~24）frozen 模式；未重跑 warm 装载/多窗/w1~w4/金狗/TPA active/M1-T4+M3+M5 端到端；未测 LTO；30m 子窗实测仅 1,441 tick / 6 次 `eval_buy_path`（与第二轮 4,141 calls 的 12:40 窗口不同，不具代表性），仅用于快速冒烟，未用于性能结论；本轮对比的「前」为第二轮 clean frozen 206.591s 与同管线基线插桩 183.6s，**未在 182 重跑同提交无插桩对照**，clean opt1→final（139.412→126.884s）为同机同缓存同提交族直接 A/B。

## 6. 182 清理与实验行

- 新建实验行（全部 `completed` **留行，未删**）：`1b14f5db-68ea-4905-a5af-886c370be958`（30m 冒烟）、`483611ea-48c2-4374-ae88-94fbee338c3a`（full base profile）、`95b6ffc8-2e14-41e9-8c05-f5e577a8fe06`（full prof2）、`f75819c8-8f43-49a4-99ec-d94c3738fd93`（opt1 clean）、`4b0f3a73-fa64-4bce-8cba-2655a1ba1c99`（opt profile）、`2baaee5c-3e1e-428d-b2af-a6b76a014459`（final clean）。DB 回测 running/initializing=`[]`。
- 已清理：隔离 worktree（`richer-js-r3`/`r3opt`/`r3final`）、对应 target 目录、大导出 JSON/对拍 JSON（`/home/ubuntu/r3-out` ~71MB）、补丁/脚本/构建日志、`config/.env` 副本随 worktree 删除；182 主树 HEAD 仍 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`，未动主树跟踪文件/live 进程。本地：分支 `feat/m2-perf-round3`，未 push。
