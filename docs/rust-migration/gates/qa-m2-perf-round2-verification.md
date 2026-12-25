# QA 独立验证报告：M2 性能优化第二轮（WriteBuffer Phase2 并发 / warm 装载并发 / per-request HTTP / held·tick 热路径）+ 182 基准报告审计

- 验证对象：`42fdd4768828a4a4916419798939162bcea53c89`（main 合并提交；合并 `feat/m2-perf-round2` 的 `7253904cc` 代码 + `5cc3d6999` 报告/文档；第一父 `a2aa0152a`）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-perf2 42fdd4768`（HEAD 始终 pin 在 `42fdd4768`）；本次 QA 未改 main 任何文件、未 push、未碰 Desktop 仓库
- 审阅基线：`git diff a2aa0152a..42fdd4768`（仅分支侧 19 文件；与 `2eefce26..5cc3d6999` 同文件集，代码逐文件一致）；工作树内另核对 `2eefce26..7253904cc` 与报告口径
- 审阅范围：`write_buffer.rs` / `postgrest.rs` / `richer-cli/src/backtest.rs` / `tick_source.rs` / `tick_cache/sidecar.rs` / `data_sources.rs` / `engine_load.rs` / `prod.rs` / `replay.rs` / `backtest_runtime.rs`、测试（`m2_write_buffer`、`m2_fixtures_parity`、`m2_perf_round2_concurrency`、`m2_perf_round2_write_http`、`m2_perf_round2_http`）、182 报告与 README/spec 附录
- 环境：macOS Darwin 24.1.0；`rustc`/`cargo` 来自 `$HOME/.cargo/env`；`--offline`；零 DB/真实外网（仅 `127.0.0.1` loopback）；未访问 182（基准证据文件未随仓库落盘且任务允许不做，见 §7）
- 工作树前置条件：首次实测 `tools_cli7` 因缺 untracked `config/strategy-packs/trading-standard-v1.json` 失败；按任务说明从主仓库临时复制该文件后全套通过，测后已删除（主仓库该目录为未跟踪文件）
- 注：QA 期间主仓库 main HEAD 被并行会话推进到 `192fe1aa8`（两笔 M4 QA 文档提交，非本 QA 所为）；本快照与所有结论固定于 `42fdd4768`

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| **M2 性能第二轮并发语义保持 + 热路径语义保持 + 基准报告审计（本报告范围）** | **PASS（范围限定，B=0）** | Phase2 并发 / PerRequest HTTP / warm 装载并发 / held·tick 热路径的语义、错误路径、并发上限、顺序与缓存行为经静态审阅、全套测试、10 项独立探针（3 次重复稳定）与 11 项 tamper 反证核对，**未发现阻断缺陷**；182 基准报告与 README/spec 数值内部一致、未见夸大（未独立重跑 182，见 §7） |
| **完整 Gate 2 / M2-T9** | **不构成** | 报告与本次验证均明确：性能仍显著慢于 JS（回放 205.2s vs 66.4s，约 3.1×；warm 装载 68.9s vs 54.4s，约 1.27×），`eval_buy_path`、FA `process_tick`、后台异步 flush、groupA 重叠、curl keep-alive 等未做，且仅单代表窗口 |

非阻断发现（N1–N10）见 §8；其中 N1/N2/N3/N4 建议报告或测试侧小修（不改策略/代码逻辑）。

---

## 1. WriteBuffer 并发语义（独立审阅 + 探针）

### 1.1 代码审阅结论

- `write_buffer.rs::do_flush` 仅 Phase 2 变更：三张独立表（`trades` / `portfolio_snapshots` / `experiment_tokens`）过滤空表后，`active.len() <= 1` 走原串行；`>= 2` 用 `std::thread::scope` 每非空表恰一个 worker 调既有 `batch_insert`（表内 chunk 500 串行，`batch_no = i/limit + 1` 不变），`join` 屏障后才进入 Phase 3/4。并发上限 = 非空表数（≤3），不随批次数放大。
- Phase 1（`strategy_signals` INSERT，FK 依赖）仍先于 Phase 2 串行完成；Phase 3 信号更新仍为 `signal_update_concurrency`（默认 8）有界 worker pool + `AtomicUsize` 抢占；Phase 4 token status UPDATE 仍按入队序串行；`flush` 串行门闩（`flush_gate` + condvar）与 `take_batch` swap-then-write 逐字未动。
- `batch_insert` / `insert_batch` / `db_call_with_retry` / `is_transient_db_error` / 日志文案 / 统计字段 / `stats.errors` 恒 `[]` 均未改：确定性错误整批失败后逐条降级并打原 ERROR 文案（含 `已尝试N次` 与超 50 字符列诊断）；瞬断按 4 次退避重试，耗尽不降级；23505（code 23*）不重试；空表/单表不额外起线程；空 flush 零调用零日志。
- `WriteSink: Send + Sync`、`Logger: Send + Sync`、`Sleeper: Sync`（编译期保证），`BacktestWriteBuffer` 共享 `&self` 无内部可变状态被并发改写；`attempts`/计数均每 worker 本地 `inserted` 累加、join 后按表合并，顺序无影响。
- panic 语义：worker panic 经 `handle.join()` 的 `resume_unwind` 传播；`std::thread::scope` 在 unwind 前自动 join 其余线程，无悬空/无死锁。**残余（既有模式、非本轮引入）**：`flush` 若在 `do_flush` 内 panic，`flush_gate` 保持 `true`（串行时代 sink panic 同样如此），见 N10。
- 并发安全疑点排查：`production logger` 线程安全；`RecordingSleeper` 等测试实现内部 Mutex；行数组在 spawn 前由不可变 slice 借用，无数据竞争；`counts` 与 `active` 等长同序，合并无错配。

### 1.2 `m2_fixtures_parity` 规范化范围审阅

- 新增 `normalize_phase2_inserts` 仅对 `calls`/`writes` 中**连续** Phase-2 非 `strategy_signals` INSERT 段按 `(table, callIndex)` 排序；`strategy_signals` INSERT、signal UPDATE、token status UPDATE 不参与；阶段边界（连续段切分）保留；表内按 `callIndex` 单调保留批次序；每项 `rows` 内容全量比对（`compactRows` 仅大数组压缩首尾行但夹具两侧同口径）。
- `WbFixtureSink::next_index` 按 `kind|table` 递增计数，并发下每表内部串行故 `callIndex` 唯一确定；`find_rule` 按表/调用序命中，无跨表计数耦合。
- 审阅 9 个 write_buffer 夹具动作：仅 `batch_sizes`（600 行三表 + 250 signals，单次 flush）、`do_flush_phase_order`（单次 flush）含跨表 Phase2；`queue_swap` 两次 flush 仅 signals/update；`fail_downgrade` 仅 signals；故当前夹具不存在「多个 flush 的 Phase2 段无其他调用分隔而连成一段」的潜在掩蔽场景（理论盲区见 N5）。

### 1.3 独立 fake-sink 探针（零 DB，临时文件已删）

探针文件 `zz_qa_m2_perf2.rs`（9 个测试；3 次重复均 `9 passed / 0 failed`，单次约 2.3s）覆盖：

1. `qa_buffer_concurrent_exact_once_order_cap_and_repeat`：12 轮；signals 130 / trades 1200 / snapshots 700 / tokens 600 / updates 11 / statuses 7；BarrierSink 要求三表首调用同时在飞（否则 1.5s 超时）并断言 `peak_inserts == 3`、每表 `peak_table == 1`（表内批次严格串行）；断言 `[100,30]`、`[500,500,200]`、`[500,200]`、`[500,100]` 批次尺寸；四表行内容与输入序逐行相等；Phase1 < Phase2 < Phase3 < Phase4 位置序；尾 flush 零调用零日志。
2. `qa_buffer_failures_retry_23505_and_isolation`：trades 确定性批错→3 条单行降级（bad 败、2 好成功）且其他表并发成功；snapshots 瞬断 2 次后成功（试 3 次、sleep `[1,2]`、无降级）；tokens 23505 批+3 单均各试 1 次（4 attempts、零 sleep、4 ERROR）；Phase1 signals 确定性失败降级仍完全早于 Phase2；日志 ERROR/WARN 计数与关键文案核对。
3. `qa_buffer_empty_and_single_and_two_table_modes`：0/仅 signals/仅 tokens/two-table 四模式；单表峰值 1、双表峰值 2、状态归零。
4. `qa_buffer_concurrent_flush_gate_exact_once_stress`：5 轮 × 6 线程并发 `flush` + 主线程持续入队 40 tokens（50 trades 预置）；总计 trades=50/tokens=40 恰一次、id 去重后数量正确、`pending_count=0`、`is_flushing=false`、活跃归零。
5. 其余为装载/graduation/HTTP 探针（见 §2/§3）。

---

## 2. Per-request HTTP / `PostgrestStore`（审阅 + loopback 探针）

### 2.1 代码审阅

- `TransportSlot` 拆 `Shared(Arc<Mutex<Box<dyn RawHttpTransport>>>)` / `PerRequest(Arc<dyn Fn() -> Box<dyn RawHttpTransport> + Send + Sync>)`；`new` / `from_env` 仍为 `Shared`（默认单 Mutex 串行，既有 mock/fixture 确定性不变）；`from_env_concurrent` / `new_per_request_transport` 为 `PerRequest`；`is_per_request_transport()` 仅匹配 `PerRequest`；`with_timeout` 改 `self.timeout_ms`，对所有请求构造器生效。
- `send`：Shared 锁 Mutex 后调用（poison 取 inner，原行为）；PerRequest 每次 `factory()` 新建 transport 调用，无共享可变状态。`PostgrestStore` 克隆：Shared 克隆同一 Arc<Mutex>；PerRequest 克隆同一 Arc factory，仍每请求新 transport。
- `richer-cli backtest` 唯一改用 `from_env_concurrent`（`backtest.rs:949`）；live/M3/其它所有调用点仍 `from_env`/`new`（已 grep 核对：`engine.rs:1280` 等未变）。
- transport 语义：`SafeCurlTransport` 仅含 `timeout_ms`（默认 72s），每次请求 `timeout_ms` 由 `HttpRequest.timeout_ms` 显式传入（请求构造器全部传 `self.timeout_ms`），故 per-request 与 shared 超时语义一致；`build_select_request`/`build_mutation_request`/`count_head_columns`/`request_raw` 均未改。
- 临时文件与密钥：`write_curl_config_file` 使用进程内原子 `CONFIG_SEQ` + `pid` + `attempt` + `open(create_new)` 生成独立 0600 文件；`CurlConfigFile::Drop` 在正常返回、spawn 失败、stdin 写失败、wait 失败/超时及 unwind 时移除；请求 URL/headers 在 `-K` 文件中，argv 不含密钥（既有实现未改）。
- curl 子进程上限：store 自身无内部限流，但唯一生产调用方 `richer-cli backtest` 的所有并发池有界——Phase2 ≤3、Phase3 ≤8、tick chunk ≤5、平台级 2×5、graduation ≤5、TPA `token_profiles` ≤5；阶段/管线顺序使峰值由上述池界定，未见无界扇出（见 N9 对未来调用方提示）。
- 错误映射：`send` 两种槽均 `map_err(StoreError::new)`；非 2xx/解析/超时映射路径未改。

### 2.2 独立 loopback 探针

探针 `zz_qa_m2_http.rs`（1 测试；3 次重复均通过，约 4.0s）：

- `from_env` / `new` → shared 且 clone 后仍 shared；`from_env_concurrent` / `new_per_request_transport` → per-request 且 clone 后仍 per-request。
- 真实 `curl` 多连接 loopback（4 并发 `select_rows`，服务端 700ms 延迟）：per-request clone 峰值为 4（2..4 断言）；请求期间观察到 ≥2 个 `richer-curl-<pid>-*` 临时文件，文件名互异且权限均 `0600`；完成后残留数回到基线（0）；服务端收到 4 个 `GET /rest/v1/trades?...`，每个都带 `apikey: qa-fake-service-key` 与 `Authorization: Bearer qa-fake-service-key`（伪密钥，未打印真实 secret），请求行不含密钥。
- shared clone 3 并发峰值恒 1（共享 Mutex 串行）。
- `with_timeout(1000)` + 1500ms 慢服务端：per-request 请求在 <1400ms 内以超时/curl 错误返回，且无临时文件残留（超时一致性 + 异常清理）。

---

## 3. warm 装载并发（审阅 + 独立 fake client 探针）

### 3.1 代码审阅

- `TickQueryClient::parallel_clones(n)` / `GraduationSource::parallel_clones(n)` trait 默认 `None`：既有 fixture/fake/shared-store 客户端逐字走原串行确定性路径；仅 `PostgrestBacktestClient` 在 `store.is_per_request_transport()` 时返回 n 个 clone（测试用 fake 显式 override `Some`）。
- 共用单一真相 `ChunkLoader`（并发 worker 与串行 `DbTickSource::load_chunk/keyset_fetch_token` 共用）：count/keyset/单 token 对账/递归二分/`processed_data_points`/`guard_max_rows`/3 次重试（1000ms sleep）逐条对齐；`prior_row_count` 语义一致。
- `probe_max_id` / `fetch_rows_with_head` 分轮（`limit = workers.len().min(5)`）：每轮 `std::thread::scope` 并发、输入序 merge、轮内**输入序首错**、当前轮在飞全部 join 后返回、失败不派发下一轮；`maxTickRows` 每轮合并后检查（边界 `==` 允许、`>` 拒）。
- `load_wss_ticks`：非缓存与缓存两分支在 clones 可用且平台数 >1 时双平台并行（每平台内部再池化 5 → 2×5）；平台结果按既有 `order`（platforms 逆序）合并、错误按 `order` 首个；链排序/过滤段未改。串行 fallback 原样保留（含日志顺序）。
- 缓存隔离：scope 目录下 `<platform>.jsonl.gz` / `<platform>.meta.json` / delta / 侧车文件名均含 platform（`token-meta`/`graduation` 文件名含 `platform_key` + scope 摘要）；`tmp_path` = 终路径 + `.{pid}.tmp`，两平台终路径不同，无 tmp 冲突；`TickCache` 内部仅 `pending: Mutex<HashMap<key, Arc<PendingSlot>>>`，key 含 platform；frozen 只读校验零查询零写；`store::drop_cache` 仅针对本平台三件套。
- graduation 批拉取（`data_sources.rs`）：50/批、≤5 workers、`fetch_grad_retry` 3 次×1000ms；按轮并发、输入序 slots、轮内输入序首错、失败不派发下轮；sidecar 写入仍在合并/排序后串行一次。`map_pool` 串行默认路径不变。
- TPA `load_token_profiles`（`prod.rs`）：仅 per-request 且 >1 块（100/块）时并发 ≤5，输入序 flatten、块序首错、失败停派发下轮；串行 fallback 保留。
- `_runLoadPipeline` groupA 仍顺序调用 ticks/graduation/TPA（各自内部并发），与报告「留档未做」一致。

### 3.2 独立 fake-client 探针（9 测试中的 5 项 + 1 项 HTTP 测试中的 TPA）

- `qa_tick_parallel_matches_serial_and_max_rows_boundary`：260 tokens/6 chunks（跨 2 轮）；serial 与 parallel 行内容/输入序/`pdp=260`/调用集合完全一致；parallel 峰值 2..5；`maxTickRows=260` 通过、`=259` 拒且串并行错误文案逐字相同；`prior_row_count=5` 时 265 通过/264 拒。
- `qa_tick_parallel_error_partial_failure_and_retry`：chunk0/chunk2 永久失败（300 tokens）→ 首错为输入序 `qaboom:0xq000`（不含 0xq100）、`pdp=150`、失败块各试 3 次、总 9 调用、第二轮 chunk 未派发；serial 与 parallel 错误文案相同；fail-once 重试成功 300 行、总 7 调用（5+1+第二轮 1）。
- `qa_tick_keyset_and_recursion_inside_parallel_worker`：chunk0 含 1001 行单 token → count>1000 触发递归 + 单 token keyset（`500+500+1` 3 页）在并行 worker 内执行，chunk1 并行；总行 1101、pdp 1101、100 tokens 全覆盖、token0 行连续位于前 1001 行。
- `qa_tick_dual_platform_cap_order_and_cache_frozen_zero_write`：双平台 260 tokens；warm miss 520 行、`pdp=520`、峰值 6..10（2×5）；结果四表链序（fourmeme 260 后 flap 260）；缓存目录两平台文件齐备、无 `.tmp`；随后 frozen：520 行、`pdp=520`、DB 调用数不变（零查询）、**缓存文件字节/长度/mtime 完全不变且未新增文件**；再 fresh：零 count、12 次 probe（6 chunk×2 平台）、520 行。
- `qa_graduation_partial_failure_and_retry_order`：300 地址/6 批；批 0 与批 2 永久失败 → 错误 `读取 wss_events graduation 失败（连续 3 次）: qagboom:0x000`、失败批各 3 次、成功批各 1 次、共 9 调用、批 5 未派发、`trace.batches` 为空、峰值 2..5。
- HTTP 探针 `prod_tpa_profile_chunks_fetch_concurrently_in_input_order` 为 committed 测试，已在全套通过。

---

## 4. held / tick 热路径语义（审阅 + 回归 + tamper）

- `BacktestRuntime::hard_exit_hit_chain`：每个 held tick 在 `sell_hard_exits_enabled` 时仅 `factor_map_to_jsval(factors)` 一次，按序（FirstBlock→NoBuy→SlamNoCover→PostFillWash→PostFillRtWave→StopLoss）复用同一 `JsVal`；禁用时零转换；StopLoss 仍 `FactorMap` 直读（`profitPercent` / `realHoldDuration`）不依赖 JsVal；`hard_exit_hit_with_js` 与单 kind `hard_exit_hit` 共享判定实现（单 kind 仍自行转换，hooks 路径逐 kind 调用保持兼容）；`sell_hard_exits_enabled=false` 时 5 个非止损谓词首行即返回 None，跳过转换语义等价。
- `replay.rs`：`let tick = &ticks_snapshot[i]` 替换逐 tick clone；所有消费点只读；分支等价性核对：原 `held_tick && !buying` 的 else-if 条件 `!buying && token.status != "bought"` 化简为 `!buying`（`held_tick == (status=="bought")`），新代码在 held 分支内重新取 token clone、FP retry 仅在 `fp_retry_due` 命中时 clone；主循环无状态共享/借用生命周期错误（`ticks_snapshot` 为局部独立 Vec，`&mut self` 与 `&ticks_snapshot` 不重叠）。
- 全套既有回归全绿：`m2_t4_replay` 13、`m2_t5_buy_path` 14、`m2_t5_t7_row_fixtures` 3、`m2_t7_execution` 5、`m2_t9_fixtures` 16、`m2_t9_gate_replay_fixtures` 4、`m2_t9_idscript_fixtures` 4、`m2_fixtures_parity` 14、`m2_tick_cache` 13、`m2_cli_prod` 22、`m2_qa_b1_b5` 10、`m2_qa_fixes` 11、`m2_qa_probes` 44（均 0 failed）。
- tamper 反证：T8（转换次数退化）**未被 committed 测试捕获**（盲区 N3）；T9（从链中删 StopLoss）被 `t6_stop_loss_hard_exit_blocks_strategy_sell` 捕获；T10（跳过 non-held 分支）被 `u3_pure_condition_buy_and_force_sell_full_flow` 捕获。

---

## 5. 测试 / 构建 / 静态门

### 5.1 全套测试（`--offline`）

命令：

```bash
source "$HOME/.cargo/env" && cd /private/tmp/qa-m2-perf2 &&
cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine -p richer-cli --offline
```

（首次因 worktree 缺 untracked `config/strategy-packs/trading-standard-v1.json` 在 `tools_cli7::strategy_cli_js_oracle_parity` 失败；临时复制后重跑，测后已删。）

- 结果：**exit 0；103 个 `Running` 测试目标 + 3 个 `Doc-tests`（0 tests）；986 passed / 0 failed / 2 ignored**（2 ignored 为既有 bench：`bench_engine_load_rows`、`bench_gzip_stream_memory_shape`）；0 编译告警。
- 关键套件：`m2_write_buffer` 14、`m2_perf_round2_concurrency` 7、`m2_perf_round2_write_http` 2、`m2_perf_round2_http` 2、`m2_fixtures_parity` 14（全绿）；其余见 §4。
- 与报告计数差异核对：报告写 **105 二进制 / 973 passed / 0 failed / 2 ignored**，对应其分支基线 `2eefce26`（含 3 个 Doc-tests 计为 105 目标）；合并到 `42fdd4768` 时并入 main `2eefce26..a2aa0152a` 的 13 个新测试（`m5_signal_graceful` 等测试文件 +8 `#[test]`，`richer-cli/src` 单测 +5 `#[test]`）及 1 个新测试二进制，故合并后为 103 Running + 3 Doc-tests = 106 目标 / 986 passed。差值 13 与 diff 统计精确吻合，非报告虚报（N1）。

### 5.2 `-D warnings` 检查

```bash
RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --offline --tests \
  -p richer-backtest -p richer-engine -p richer-cli
```

结果：**exit 0，0 warning**（`Finished dev profile in 14.91s`）。临时探针文件在检查前已移出工作树。

### 5.3 静态扫描 / 依赖 / 空白

- 生产新增行（`git diff a2aa0152a..42fdd4768 -- 'rust/crates/*/src/**'` 的 `+` 行）扫描 `unwrap()` / `expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `unsafe` / `SystemTime` / `.round()` / `Date.now`：**0 命中**；新增 `.lock()` 仅 `postgrest.rs` 既有 Shared 分支的 `match lock()` 写法。
- `Cargo.toml` / `Cargo.lock`：`diff` 0 文件；无新 crate。
- `git diff --check a2aa0152a..42fdd4768`：**exit 2**，命中 `rust/crates/richer-engine/tests/m2_perf_round2_http.rs:269: new blank line at EOF.`，与报告 §4「`git diff --check` 干净」不符（N2，仅测试文件尾空行）。
- 未改 `divergence.json`；未改任何策略/因子/门层/阈值。

---

## 6. Tamper 反证（临时改坏生产码 → 目标测试 → 逐字节还原并核对 sha256）

| # | 临时篡改（文件） | 目标测试 | 结果 | 还原后 sha256（与基线一致） |
|---|---|---|---|---|
| T1 | `write_buffer.rs` `active.len() <= 1` → `<= 99`（Phase2 强制串行） | `m2_write_buffer::phase2_tables_concurrent_barrier_order_and_content` | **FAIL**（barrier `timed_out=2`，3.22s） | `974b61ef…06744c` |
| T2 | `tick_source.rs` fetch 路径 `n_workers=queries.len()` + `limit=workers.len()`（去池上限） | `m2_perf_round2_concurrency::fetch_rows_parallel_cap_order_completeness` | **FAIL**（`peak=12 > 5`） | `f737c52b…3760b` |
| T3 | `tick_source.rs` 并发 merge `round_results.into_iter().rev()`（完成序/逆序） | 同上 | **FAIL**（input-order merge，行序 0x200… 在前） | `f737c52b…3760b` |
| T4 | `tick_source.rs` 并发 merge 每 chunk 仅保留 1 行（漏行） | 同上 | **FAIL**（`12 != 600`） | `f737c52b…3760b` |
| T5 | `tick_source.rs` fetch 路径 `n_workers = 1`（关闭并发） | 同上 | **FAIL**（`peak=1`，并发断言） | `f737c52b…3760b` |
| T6 | `engine_load.rs` 两处 `if n_platforms > 1` → `if false && …`（双平台串行） | `load_wss_ticks_platforms_run_concurrently_and_merge_deterministically` | **FAIL**（`peak=5`，非 >5） | `3aa0910f…19ed7a` |
| T7 | `postgrest.rs` `new_per_request_transport` 改填 `TransportSlot::Shared(Arc::new(Mutex::new(factory())))` | `m2_perf_round2_http::from_env_concurrent_is_per_request_and_concurrent` | **FAIL**（`is_per_request_transport()` 断言） | `29f16a0a…ae036c8` |
| T8 | `backtest_runtime.rs` `hard_exit_hit_chain` 改回逐 kind 调 `hard_exit_hit`（每 kind 各转换一次，语义等价） | `m2_t5_buy_path::t6_stop_loss_hard_exit_blocks_strategy_sell` + `m2_fixtures_parity::fixtures_write_buffer_scenarios` | **PASS（未捕获 → 盲区 N3）**；静态审阅确认提交版恰一次转换 | `fd1c948d…4b13e18` |
| T9 | `backtest_runtime.rs` 硬出口链删除 `StopLoss` kind | `m2_t5_buy_path::t6_stop_loss_hard_exit_blocks_strategy_sell` | **FAIL**（reason=`回放结束强平`） | `fd1c948d…4b13e18` |
| T10 | `replay.rs` non-held 分支条件加 `false &&`（跳过 FP retry/debounce touch） | `m2_t5_buy_path::u3_pure_condition_buy_and_force_sell_full_flow` | **FAIL**（signal rows `0 != 2`） | `a753f8bb…e6dfd45` |
| T11 | `tick_source.rs` 删除并发 fetch 轮后 `self.guard(&rows)?;`（maxTickRows 守卫） | committed `m2_perf_round2_concurrency` 全部 7 项 vs 独立探针 `qa_tick_parallel_matches_serial_and_max_rows_boundary` | committed **PASS（盲区 N4）**；独立探针 **FAIL**（`unwrap_err` 得到 Ok 260 行） | `f737c52b…3760b` |

每次还原后均 `sha256sum` 核对与篡改前一致；最终 `git -C /private/tmp/qa-m2-perf2 status --short` 为空。

---

## 7. 182 基准与报告审计（只读文本核对，未重跑/未连 182）

- 复核对象：`docs/rust-migration/gates/m2-perf-round2-report.md`、`docs/rust-migration/README.md` 附录、`specs/richer-backtest/{backtest-engine,tick-cache-writebuffer-stats}.md` 附录。
- 内部一致性核对结果：
  - 新实验：warm `2cc810e9-07eb-4d04-9b0f-bd21398db9e7`（装载 68.877s、回放 205.192s、flush 52.119s / 62 次 / 均 840.6ms / 最大 1538ms）；frozen `8d4167e9-35fa-4029-95b4-75fee8f496b1`（装载 13.965s、回放 206.591s、flush 50.936s / 62 次 / 均 821.5ms / 最大 1470ms）；两行均 `completed` 留行——报告/README 一致。
  - 对照：JS 基线 `23460660` 装载 54.4s / 回放 66.432s / flush 32.2s；上轮 warm `45a54c75` 239.8s / 1167.307s；上轮优化版 full frozen `ce55df11` 276.940s / flush 112.6s；用于倍率 3.48×/1.35×/2.16×/5.69× 的计算与原始数字一致。
  - 对拍：JS vs 新 warm / 新 frozen 与 frozen vs warm 诊断 `equal=true, diffCount=0`、`ignoredHits=53233`、`tradeSignalRef 216/0`、行匹配 832 signals / 108 trades / 3364 snapshots / 15079 tokenRows / 15079 tokenStatuses / 52 perToken；`exact diffCount=53235` 全 volatile 且分类明细求和恰 53235（19383+18443+15079+108+108+108+2+1+3=53235）；stats 9 键（除 calculatedAt）/metrics 逐位同；完整性三条 0/0/0。
  - 版本闸门：报告 §5.0 记 `PT333/CF1/FP183/AF3/BPF3/SPT8`，摘要/README 简写 `PT333/FP183/SPT8 / 包 v185`，一致。
  - 诚实边界：报告明确写「不构成 Gate 2 / 完整 M2-T9」「单代表窗口（2026-12-23~24）」「未重跑旧二进制 A/B」「w1~w4/金狗、TPA active、M1-T4+M3+M5 未重跑」「exact 仍受 UUID/墙钟限制」「周期 flush 仍同步阻塞」「groupA 顺序」「curl 无 keep-alive」「eval_buy_path 与 FA process_tick 未做」「LTO/P3 未做」；原始表格列有 JS 54.4s/66.4s 与 flush 32.2s 对照，虽未写「仍慢约 3.1×/1.27×」总括句但数值完整、无夸大（N7）。
- **未独立验证项（诚实声明）**：182 隔离工作树、日志、导出 JSON 已按报告 §6 清理，未随仓库提交证据文件；本 QA 未登录 182、未重跑基准、未查 DB 实验行，故 182 实测数值与数据库留行/主树 HEAD `3edb9f6e` 未被独立复核，仅做文本内部一致性与证据链合理性审计。此结论不依赖 182 数值：并发/热路径语义由本地测试、探针与 tamper 独立支撑。

---

## 8. 发现清单

### Blocking（B）

- **无（B=0）**。

### 非阻断 / 盲区 / 文档差异（N）

1. **N1 测试计数口径差（非缺陷）**：报告 105 目标 / 973 passed 对应分支基线 `2eefce26`；合并 HEAD `42fdd4768` 实测 103 Running + 3 Doc-tests / 986 passed / 0 failed / 2 ignored，差值 13 精确等于 main 并入的 13 个新测试（+8 文件测试、+5 src 单测）及 +1 测试二进制。建议后续报告注记所测 tree。
2. **N2 `git diff --check` 并非干净**：`rust/crates/richer-engine/tests/m2_perf_round2_http.rs:269` 文件尾多一空行（报告 §4 声称干净）。仅空白，建议删除尾空行。
3. **N3 转换次数优化无 committed 测试断言（盲区）**：T8 将 `hard_exit_hit_chain` 改回逐 kind 转换（每 held tick 5 次 `factor_map_to_jsval`）后 `t6_stop_loss_hard_exit_blocks_strategy_sell` 与 `fixtures_write_buffer_scenarios` 均 PASS；提交代码静态确为一次转换+禁用零转换，但回归无自动防线；语义错误（T9/T10）可被捕获。
4. **N4 并发 `maxTickRows` 守卫无 committed 测试（盲区）**：T11 删除并发 fetch 轮后 `self.guard(&rows)?` 后 committed `m2_perf_round2_concurrency` 7 项全 PASS；独立探针捕获（`max=259` 应拒却返回 260 行）。建议把该边界用例补进 committed 套件。
5. **N5 fixtures 规范化理论盲区**：`normalize_phase2_inserts` 对连续 Phase-2 段按 `(table, callIndex)` 排序；若将来出现「多个 flush 的 Phase-2 段中间无任何非 Phase-2 调用」而连成一段，跨 flush 的表间交错顺序会被规范化掉。当前 9 个 write_buffer 夹具无此形态（`queue_swap` 仅 signals/update；`batch_sizes`/`do_flush_phase_order` 单次 flush），实际风险低。
6. **N6 并发日志文本顺序不确定**：Phase2 多表错误日志与双平台装载日志在并发分支中按完成交错（文案/条数/统计不变）；串行 fallback（fixture/fake/shared）逐字保持原顺序。属观测面非语义差异，报告未声称并发日志保序。
7. **N7 基准报告未给总括「仍慢于 JS」倍率句**：报告数字与诚实边界完整（JS 54.4/66.4 在表中、残余清单明确、不构成 Gate2 明示），但建议显式补「回放 205.2s vs JS 66.4s ≈3.1×、warm 装载 68.9s vs 54.4s ≈1.27×」避免读者只看「5.69×/3.48×」改进倍率产生误导；本次审计认为**未夸大**。
8. **N8 文档分支状态滞后**：报告/README 仍写「分支 `feat/m2-perf-round2`；未 push / 未合 main」，在合并后成为历史表述；建议后续文档更新或注明合并提交。
9. **N9 PerRequest store 自身无并发上限**：`PostgrestStore` 不限制并发请求数，安全上限完全依赖调用方池（当前 CLI backtest 路径：Phase2 ≤3、Phase3 ≤8、chunk ≤5、双平台 ≤2×5、graduation ≤5、TPA ≤5）；未来新调用方必须自带有界池，否则 curl 子进程与临时文件可无界增长。另每请求起进程+无 keep-alive 是 flush 32.2s→52.1s 残余的直接原因（报告已列）。
10. **N10 panic 路径 `flush_gate` 锁存（既有，非本轮引入）**：worker panic 经 `resume_unwind` 正确传播且 `thread::scope` 会 join 其余线程；但 `flush()` 中 `do_flush` panic 后 `flush_gate` 不会复位（串行实现同形），后续 `flush` 会等待。生产 sink 返回 Result 不 panic，风险低；无新增测试覆盖。

---

## 9. 结论与范围声明

- **本报告范围结论：PASS（范围限定）**——M2 性能第二轮的四块改动（WriteBuffer Phase2 并发、per-request HTTP / PostgrestStore 槽、warm 装载并发与缓存冻结、held/tick 热路径）在代码审阅、全套测试（986 passed/0 failed/2 ignored）、-D warnings（0）、静态扫描（0 命中）、10 项独立探针（3 次重复稳定）与 11 项 tamper 反证下，**语义保持、并发安全、错误路径与串行/JS 语义一致、并发上限有界、无行丢失/重复/表内乱序/死锁，未发现阻断缺陷**；182 报告/README/spec 数值与诚实边界内部一致、无夸大（182 原始证据未独立复核）。
- **明确不构成**：完整 Gate 2 / M2-T9；不覆盖跨窗口泛化、TPA active 窗口、M1-T4+M3+M5 端到端、`eval_buy_path`/FA `process_tick`/后台 flush/keep-alive 等未做优化；未改动 `divergence.json`。
- 建议后续：修 N2 尾空行、给 N3/N4 补 committed 回归（转换次数源码/计数守卫、并发 maxTickRows 边界）、更新 N7/N8 文档表述；其余按报告 P2/P3 清单继续。
