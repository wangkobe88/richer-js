# M2 回放性能第五轮优化报告（批量信号 UPDATE 单 curl 连接复用 / 有界后台 flush worker / flush gate RAII / QA N3·N4 测试盲区）

- 日期：2026-12-25（UTC）
- 作者：rm-rust-dev
- 分支：`feat/m2-perf-round5`（worktree `/private/tmp/rm-m2-perf5`，基于 `main` @ `c356d661a`；**未 push、未合 main**）
- 前序输入：`docs/rust-migration/gates/m2-perf-round4-report.md`（§7 残余）、`qa-m2-perf-round4-verification.md`（N1–N9）、`m2-perf-round3-report.md`、specs round4 附录
- **不构成 Gate 2 / 完整 M2-T9**；不改任何 QA 报告原文、不改 `divergence.json`、不改策略/因子/门层/精度/输出/时序语义

## 1. 结论摘要

1. **根因（round4 残余最大单块）**：写缓冲 Phase 3 的 signal UPDATE 虽已按 JS 语义有界并发 8，但生产传输 `SafeCurlTransport` 对**每个请求**起一个 `curl` 子进程、各自新建 TLS 连接（无连接复用），182 进程内每请求约 0.05s CPU + 0.10s 墙钟。28.67h 整窗非空 flush 46–59 次、落盘 `signalUpdates` 合计 696–705 条（`add_signal_update` 入队 2,016 次、同一 pending batch 内按 signalId 合并），加上插入/tokenStatus/异步直接 INSERT，整窗约 1,000 次 curl 进程启动；round4 实测 `User 143.73s`（CPU 179%）中 curl/TLS 占大头并与回放主线程争用。
2. **本轮改动**：
   - **单 curl 进程多请求连接复用**（`richer_supabase::curl_transport::run_curl_batch` + `RawHttpTransport::request_batch` 默认逐条 + `SafeCurlTransport` 覆盖）：用 `curl -K <cfg> -i -o <out> -w <marker>` 逐操作 + `--next` 串联，libcurl 在同一进程连接缓存中复用 TLS 连接；每个请求保留自己的 `--max-time`、`-L` 重定向、方法与 body、`0600` config/body/out 临时文件（`0700` 目录、RAII 清理）和逐项 exitcode/响应解析，任何一项失败不阻断其它项，单条请求走原 `run_curl_raw` 路径。
   - **写缓冲 Phase 3 分块批量首试**：`WriteSink::update_signals_batch` 默认逐条（fake/fixture 不变）；`PostgrestBacktestClient` 覆盖为 `PostgrestStore::update_rows_batch`（每项仍是一条独立 PATCH，URL/headers/body/`return=minimal` 与 `update_rows(..., false)` 相同、逐项结果保序）；`batch_signal_updates` 将 pending 更新切成 `ceil(n/concurrency)` 连续块，每 worker 对一块做一次批量首试，失败项按输入序走 `finish_signal_update` 完整保留原 `db_call_with_retry` 的重试/退避/WARN/ERROR/次数语义。
   - **有界后台 flush worker（QA N7）**：`ProdReplaySink` 由每个 5000-tick 边界 `thread::spawn` 改为单个 `FlushWorker`（`sync_channel(1)`），队列满时合并边界（执行时 swap 全部 pending，不丢行），`drain` 关通道 join、`Drop` 兜底、worker 异常结束会 join 记 `周期性 flush 线程异常` 并可回退同步 flush。
   - **flush gate RAII（QA N7）**：`BacktestWriteBuffer::flush` 的 gate 改 `FlushGateGuard`，panic/unwind 也释放并唤醒等待者。
   - **QA N3/N4 测试盲区闭合**：`m2_perf_round4` 新增 flap P0 预计算 **sentinel 命中测试**（篡改 seed 值必须被精确指纹命中消费，否则与 inline 拟合不一致）；`richer-fa` 新增 roundtrip 增量 min 的 `ord < old_min1` 乱序分支回归测试（逐步对照 `rt_book_refresh_min` 重扫）。
   - **QA N1**：核实 `WriteBufferStats.errors` 从未被填充（base 与 round5 相同），插入失败同步/异步均只打 ERROR 日志并返回 `Ok(())`（与 JS `_writeBuffer.flush` 吞 DB 错误一致）；新增测试锁定两条路径日志逐字一致，不改变既有语义（详见 §5）。
3. **182 干净 A/B 实测**（同窗同 frozen 缓存，base=`c356d661a` 现场构建 vs round5；完整 28.67h 窗各 2 次、30m 子窗 base 3 次/r5 2 次，全部完成且完整性 0/0/0）：
   - **整窗回放**：base 60.185s（61.496 / 58.874）→ round5 **56.066s**（56.092 / 56.039），**−6.8%**（单对 −4.8% ~ −8.8%）；相对 JS 基线 66.432s **0.844×（快 15.6%）**，相对 round4 63.737s **0.880×（−12.0%）**。
   - **进程 CPU**：User base 137.98s → round5 **118.39s（−14.2%）**；Sys 9.97→7.58s；端到端墙钟 79.16→74.44s（−6.0%）；RSS 1.815→1.709GB（−5.8%）。
   - **30m 子窗**：base 4.092s → round5 **3.596s（−12.1%）**；User 7.79→5.10s（−34.6%）。
   - **对拍**：base 输出 vs round5 输出 **诊断 `equal=true, diffCount=0`**（832/108/3364/15079/15079/52 全 matched，`tradeSignalRef 216/0`；30m 70/2/60/449/449/1 全 matched diff=0），exact 53235（与 round4 同 volatile 集合），stats/metrics 逐位相同。
4. 本地零 DB/网络测试：workspace 全量 **2080 passed / 0 failed / 3 ignored（239 个 test result 段）**；`RUSTFLAGS="-D warnings" cargo check --tests --workspace` **0 warning**；生产 `src/**` 静态扫描 0 命中（含新增 `#[cfg(test)]` 模块）；无新 crate、`Cargo.lock` 无变更；**10/10 tamper 反证均被目标测试捕获**（含 `richer-fa` 既有 source-guard 测试 `t4b_units`/`t4i_units` 全绿）。

## 2. 根因量化与实测依据

### 2.1 round4 残余数据（prof4 + 182 round4 实测）

- round4 整窗：回放 63.737s（JS 66.432s，0.96×）；装载 14.769s + 预计算 4.773s；端到端 83.3s；后台 flush 41 次 / 55.636s（curl 每请求子进程无 keep-alive，CPU 争用）；`/usr/bin/time` User 143.73s、CPU 179%、RSS 1.85GB。
- 写缓冲实测量级：整窗 `add_signal_update` 调用 2,016 次，flush 落盘 `signalUpdates` 合计 696~705 条；`tokenStatus` 104 条；插入批（signals 832→9 批、trades 108→1、snapshots 3364→7、tokens 15079→31）约 48 个请求；blocked-signal 异步直接 INSERT 140 条（各一请求）；合计约 1,000 个 curl 进程。
- 182 现场探针（只读 GET 测同一 Supabase 端点）：单次 curl 0.11~0.12s 墙钟 / 0.04~0.06s User；10 次独立 curl 1.06s / 0.50s User；**单 curl 10 请求 `--next` 复用连接 0.45~0.54s / 0.07s User**（每请求 ~0.045s 墙钟、~0.007s User）——连接复用 + 少进程同时降墙钟与 CPU。
- 主循环与后台 flush 在 4 核机上争用：round4 整窗 CPU 179%（1.8 核），round5 A/B 中 User 下降 ~20s 直接对应数百次 curl 进程/TLS 握手消失。

### 2.2 为什么选这条路线

- 其他残余（gate prepare snapshot ~6.6s/636 次、factor subset 10.8s + full 10.6s、FA process_tick 16.1s）都需要改 FA/分析内部算法与大量语义回归面；本轮先拿「确定性 I/O/进程开销」——每请求独立进程+握手是 round4 报告 §7 排第 1 的残余，且可通过「单进程批量传输 + 逐项等价接口」做到零策略/因子/门层语义变化。
- 保留 `--next` 顺序执行而非新开并发：Phase 3 本身已有 8 worker 并发，每 worker 内请求顺序复用一条连接；每块请求数少（整窗 ~13 条/批 → 约 7 块）→ 并发度不变、连接数/N 进程数大幅下降。不引入任何新 crate（离线依赖限制），继续由系统 `curl` 承担 TLS。

## 3. 改动清单与语义保持依据

| 文件 | 改动 | 语义保持依据 |
|---|---|---|
| `rust/crates/richer-supabase/src/curl_transport.rs` | 新增 `run_curl_batch(items: &[(&HttpRequest, u64)]) -> Vec<Result<RawHttpResponse, String>>`：空→空；单条→`run_curl_raw`（逐字原路径）；多条→单个 `curl` 进程，逐操作 `-sS -L --noproxy * -m <ceil秒> -K cfg -i -o out [-X method --data-binary @body | --head] -w "\n__RICHER_CURL_SEQ_<i>__%{exitcode}\n"`，操作间 `--next`；每个 cfg/body/out 写 `0700` 临时目录内 `0600` 文件并 RAII 删除；解析 stdout 逐项 exitcode：非 0 → `curl_failure_message(exit, timeout, "")`，0 → 读 out 文件 `parse_curl_stdout`（重定向/1xx/101/头体解析全部复用）。`RawHttpTransport` 新增默认 `request_batch`（逐条 `request`）；`SafeCurlTransport::request_batch` 解析每请求超时（`req.timeout_ms==0` → transport 默认）后调用 `run_curl_batch` | 每请求的 URL/headers 仍只在 `0600` config（不进 argv）；方法/body/超时/重定向/响应解析/错误映射/结果顺序与 `run_curl_raw` 一致；curl 默认在单次传输失败后继续后续 URL（已用 loopback 测试验证：连接拒绝/超时/HTTP 500 均逐项隔离）；逐项 body 与单条同样走 `--data-binary`、HEAD 同样不发送 body；临时目录 RAII 清理 |
| `rust/crates/richer-engine/src/abstract/live/adapters/prod/postgrest.rs` | `PostgrestStore` 新增私有 `send_batch`（`Shared` 持锁一批；`PerRequest` 每批取一个 transport 调 `request_batch`）与公开 `update_rows_batch(table, &[(Vec<PgFilter>, Value)]) -> Vec<Result<(), StoreError>>`：每项用现成 `build_mutation_request(PATCH, table, filters, Some(patch), prefer=[return=minimal], None, timeout)` 构建，非 2xx 仍 `parse_error_body(status, body)` | 每项请求与 `update_rows(table, filters, patch, false)` 逐字节同形（同构建器/同 prefer/同超时/同错误映射）；结果按输入序一一对应、失败互不阻断 |
| `rust/crates/richer-backtest/src/write_buffer.rs` | `WriteSink` 新增默认 `update_signals_batch(ids, updates) -> Vec<Result<(), DbError>>`（默认 zip 循环 `update_signal`）；`batch_signal_updates` 改静态连续分块（`concurrency = min(opts.signal_update_concurrency, n)`、`chunk = ceil(n/concurrency)`，与旧 8 并发同上限）；每 worker 一次批量首试 + 逐项 `finish_signal_update` 复刻原 `db_call_with_retry` 重试/退避/日志/attempt 计数；`flush()` gate 改 RAII `FlushGateGuard` | 同一 pending batch 内 signal id 唯一（`add_signal_update` 入队时同 id 合并为一条），分块不改变行内内容/覆盖/顺序语义；失败项尝试总次数、WARN `更新信号 strategy_signals 瞬断重试 i/max: msg`、sleep `min(4000, base*2^(i-1))`、最终 ERROR `更新信号失败: msg, signalId=id[（已尝试N次）]` 与旧路径逐字一致；tokenStatus 仍逐条串行保同 token 顺序；无失败时每项恰首试一次、无额外调用；RAII guard 正常路径等价原 reset，panic 路径不再永久持锁 |
| `rust/crates/richer-backtest/src/prod.rs` | `PostgrestBacktestClient` 覆盖 `update_signals_batch` → `store.update_rows_batch("strategy_signals", …)`（id 字符串化/data `js_to_serde` 与 `update_signal` 完全一致）；`ProdReplaySink` 的 `flush_handles: Vec<JoinHandle>` 改单个 `FlushWorker{tx:sync_channel(1), handle}`：首次异步周期 flush 启动长驻 `backtest-periodic-flush` 线程循环 `flush`，`try_send` 满即合并、Disconnected/启动失败回退同步并日志；`drain_background_flushes` 关闭 sender 后 join（先处理已排队请求）；保留 `Drop` drain | 单次 flush 内容/行序/日志不变；合并边界不丢行（队列中请求执行时 swap 全部 pending；终态 `flush()` 再同步处理剩余）；线程创建失败仍同步落库；worker panic 由 `is_finished`/join 捕获并打 `周期性 flush 线程异常`；drain 语义与 round4 测试断言一致 |
| `rust/crates/richer-backtest/tests/m2_perf_round4.rs` | 新增 `flap_p0_precompute_seed_is_actually_consumed_on_exact_fingerprint_hit`（QA N3） | 不改变生产逻辑；sentinel 篡改 seed 值，命中路径必须逐位返回 sentinel，回退路径必须返回 inline 值；可捕获「指纹键写错/永远 miss」和「FA 不消费 seed」mutant |
| `rust/crates/richer-fa/src/roundtrip.rs` | 末尾新增 `#[cfg(test)] mod round5_rt_min_tests`（QA N4）：`A@5,B@4,A@3` 触发 `ord < old_min1` 增量分支 + 后续卖/并列/新钱包序列，每步对照 `rt_book_refresh_min` 重扫的 `min1/min2` bit 与 `rt_book_contribution`/存储贡献一致性 | 仅测试；捕获漏更新 `min1/min2/w1` 的 mutant |
| `rust/crates/richer-supabase/tests/curl_transport.rs` | 新增 4 项 loopback 测试：单连接复用（5 项含 POST/PATCH/GET/重定向/HEAD，断言 1 连接 6 请求、逐请求方法/路径/头/体/响应正确）、错误隔离（连接拒绝/超时/HTTP 500/后续 200 均按序返回）、单条/空输入与 `run_curl_raw` 逐值一致、`SafeCurlTransport::request_batch` 默认超时回退 | 零外网（127.0.0.1 原始 TCP keep-alive server），不改变既有 14 项 curl 测试 |
| `rust/crates/richer-backtest/tests/m2_perf_round5.rs` | 新增 7 项：批量分块首试 + 逐项瞬断重试/退避/日志/次数（concurrency=1 一块 5 项）、分块大小/全覆盖（10 项 concurrency=4 → 3,3,3,1）、panic 后 gate 释放且后续 flush 可执行、生产 sink 20 更新经 loopback keep-alive 连接复用（PATCH 数=20、连接 ≤8 且至少一连接服务 ≥2 请求、逐请求 URL/body/Prefer 正确）、HTTP 400 单项错误隔离并逐字日志、后台 worker 边界合并（10 次边界仅 2 次 POST 且全部行落库）、N1 同步/异步插入失败日志与返回 Ok 一致 | 零 DB/真实外网；既有 fixture/fake sink 默认走 trait 默认逐条实现，行为不变 |

**未改**：策略条件/因子公式/FA 状态机/门层/点数类型/精度/写库行结构/顺序/日志文案（除新增测试与上表）；无新外部 crate；`Cargo.lock` 无 diff；`Cargo.toml` 无改动。

## 4. 测试、警告、静态扫描与 tamper 反证

### 4.1 本地测试

- `CARGO_TARGET_DIR=/private/tmp/rm-m2-perf5-target cargo test --offline --manifest-path rust/Cargo.toml --workspace --no-fail-fast`：
  ****2080 passed / 0 failed / 3 ignored（239 个 test result 段）****（全部 test result 段 0 failed；3 ignored 为既有 ignored bench）。
  注：`tools_cli7::strategy_cli_js_oracle_parity` 依赖仓库既有未跟踪夹具 `config/strategy-packs/trading-standard-v1.json`；按 QA round4 同款临时复制后通过，测后删除（不提交）。
- 受影响 crate 专项：`richer-supabase --test curl_transport` 18 passed；`richer-backtest` 的 `m2_perf_round5` 7、`m2_perf_round4` 7、`m2_write_buffer` 15、`m2_perf_round2_write_http` 2 全绿；`richer-fa` `round5_rt_min_tests` 1 passed；既有 `m2_fixtures_parity`、`m2_t4_replay`、`m2_t5_buy_path`、`m2_t9_*`、`m2_qa_probes`、`m2_cli_prod` 等全绿。
- `RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/rm-m2-perf5-target-warn cargo check --offline --manifest-path rust/Cargo.toml --tests --workspace`：**exit 0，0 warning**。
- 生产 diff 静态扫描（`git diff c356d661a -- 'rust/crates/*/src/**'` 新增行，含 `roundtrip.rs` 末尾 `#[cfg(test)]` 模块）：无 `.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`/`dbg!`/`println!`/`eprintln!`/`unsafe`/`.round()`/`SystemTime`/`std::time`；既有 richer-fa source-guard 测试（`t4b_units::source_guards_no_panic_clock_or_numeric_round`、`t4i_units::t4i_hot_path_and_source_guards`）全绿；`git diff --check` 干净；无 `Cargo.lock` 变更。

### 4.2 Tamper 反证（临时改生产码 → 目标测试必须红灯 → 备份并核对 sha256 还原）

| # | 临时篡改（文件） | 目标测试 | 结果 |
|---|---|---|---|
| T1 | `curl_transport.rs` `run_curl_batch` 对多条直接逐条调用 `run_curl_raw`（无连接复用，语义等价纯性能 mutant） | `curl_transport::run_curl_batch_reuses_one_connection_and_preserves_requests_and_responses` | **捕获 FAIL**（连接数 1≠6） |
| T2 | `curl_transport.rs` 批量 `-w` marker 索引恒 0 | 同上 | **捕获 FAIL**（后续项缺退出码/解析失败） |
| T3 | `postgrest.rs` `update_rows_batch` 忽略非 2xx（改 `if false && …`） | `m2_perf_round5::prod_sink_batched_signal_update_http_error_is_isolated_and_logged` | **捕获 FAIL**（错误未日志） |
| T4 | `write_buffer.rs` `finish_signal_update` 跳过瞬断重试（`if true || …`） | `m2_perf_round5::batched_signal_update_chunks_and_preserves_per_item_retry_logs` | **捕获 FAIL**（updated/日志不符） |
| T5 | `write_buffer.rs` 分块大小 `+1`（分块划分错误） | `m2_perf_round5::batched_signal_update_splits_into_bounded_chunks_and_keeps_unique_ids` | **捕获 FAIL**（块大小分布不符） |
| T6 | `prod.rs` `update_signals_batch` 每个 id 都发 `updates[0]` | `m2_perf_round5::prod_sink_batched_signal_updates_reuse_connections_and_match_patch_shapes` | **捕获 FAIL**（id 与 body 不匹配） |
| T7 | `write_buffer.rs` `FlushGateGuard::drop` 置 `*gate = true`（不释放） | `m2_perf_round5::flush_gate_is_released_when_do_flush_panics` | **捕获 FAIL**（panic 后 `is_flushing()` 仍真） |
| T8 | `flap_precompute.rs` 预计算 fit tick 价格 ×1.01（QA N3 旧盲区：「永远 miss」mutant） | `m2_perf_round4::flap_p0_precompute_seed_is_actually_consumed_on_exact_fingerprint_hit` | **捕获 FAIL**（sentinel 未被消费） |
| T9 | `roundtrip.rs` 删 `ord < old_min1` 分支的 `bk.min1 = ord`（QA N4 旧盲区） | `richer-fa --lib ...round5_rt_min_tests...` | **捕获 FAIL**（min1 与重扫不一致） |
| T10 | `prod.rs` 异步周期 flush 开关恒 false（回退同步） | `m2_perf_round5::periodic_flush_worker_coalesces_boundaries_and_drains_all_rows` | **捕获 FAIL**（阻塞/时序或 POST 次数） |

> 全部 10/10 被 committed 测试捕获；还原后所有目标测试重新全绿，全部文件 sha256 与篡改前一致。

## 5. 语义等价边界与 QA N1/N3/N4/N7 回应

- **行/序语义**：`update_signals_batch` 只改变「同一 pending flush 内不同 signal id 的 UPDATE 传输方式」（分块 + 单 curl 进程复用连接），每条 PATCH 的 URL/query/headers/body/prefer 与逐条 `update_signal` 相同；signal id 在 pending 批次内唯一；失败项重试仍在自身 worker 内按输入序完成。DB 最终行集、键序、计数不变——182 base vs round5 诊断对拍 diff=0、exact 53235 与 round4 同集合、stats/metrics 逐位同。
- **flush 边界与日志**：后台 worker 队列有界（1）+ 边界合并会改变每次 flush 的批次边界（与 round4/JS fire-and-forget 同类），因此各次 flush 日志的 `signals/trades/...` 分项可能不同（如 full 首两条 flush base 7/85/238 vs r5 5/81/216），但整窗合计与最终 DB 行完全相同；flush 日志格式/文案未改。
- **错误/重试语义**：curl 退出码非 0 仍经同一 `curl_failure_message` 映射（超时 28 → `请求超时（超过 X 秒）` 等）；HTTP 4xx/5xx 仍作为响应交给 PostgREST 解析 `code/message` 并逐项返回，由写缓冲走原瞬断分类/退避/降级日志；curl 在单次传输失败后继续后续项（已测）。
- **QA N1（异步终态错误传播）**：**前提不成立/不构成本轮回归**——`BacktestWriteBuffer::do_flush` 在 base 与 round5 中均从未向 `WriteBufferStats.errors` push 任何内容（全仓仅初始化为空），`insert_batch`/`signal_update` 失败只打 ERROR 日志；`ProdReplaySink::flush` 的 `Err` 分支是死路径，同步 flush 同样返回 `Ok(())`，与 JS `_writeBuffer.flush` 吞 DB 错误一致。本轮新增 `insert_failure_is_logged_and_flush_returns_ok_in_sync_and_async_paths` 锁定同步/异步错误日志逐字一致；若未来要让终态状态反映写失败，需要产品/JS 侧先裁定（会使 Rust 与 JS 观测分叉），本轮不改。
- **QA N3**：已加 sentinel 命中测试（T8 可捕获旧盲区）；生产 hit/miss 计数器/日志仍未加（会改日志输出面/FA 结构，留待后续；本轮用 User time 与 30m/整窗对拍间接证实）。
- **QA N4**：已加 `ord < old_min1` committed 回归（T9 捕获）；并列最小 `w1` 存储差异仍不可观测（同 round4 笔记）。
- **QA N7**：后台线程已改单 worker + 容量 1 队列（不再每边界 spawn）；`flush_gate` 改 RAII guard（panic/unwind 释放）。

## 6. 182 真实窗口基准（2026-12-25 UTC）

- 窗口：`2026-12-23T00:00:00Z ~ 2026-12-24T04:40:00Z`（28.67h；330,590 ticks / 17,298 tokens / 51 strategies；`backtest.signalGateReal=true`；点位类型激活 11 个；策略包 `trading-standard-v1 v185`；版本横幅 `PT333 / CF1 / FP183 / AF3 / BPF3 / SPT8`）。
- 30m 子窗：`2026-12-23T12:40:00Z ~ 2026-12-23T13:10:00Z`（8,581 ticks / 582 tokens）。
- 182 隔离目录：`/home/ubuntu/rm-m2-perf5`（round5）与 `/home/ubuntu/rm-m2-perf5-base`（base=`c356d661a`，仅回退本轮 4 个生产源文件）；frozen 缓存复用自 `/home/ubuntu/richer-js-m2parity-rerun/data/tick-cache/backtest/`（43MB 整窗 + 1.6MB 30m）。旧基准行已被当日 `exp-cleanup` 删除，故按协调者说明从归档 `/home/ubuntu/exp-bt-cleanup-20261225/experiments-archive.json` 取 round4 行 config 新建临时实验行（全部 completed 留行，供 QA/协调者统一清理；未删任何行）。运行前确认无 backtest/exp-cleanup/构建竞争；host 为 4 核，Linux load/CPU pressure 有波动（见 §6.3 诚实边界）。

### 6.1 整窗 A/B（`TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1`；`/usr/bin/time -v`）

| 指标 | base #1 (`9688f78d`) | base #2 (`9ca80579`) | r5 #1 (`1535df81`) | r5 #2 (`622a2c10`) | base 均值 → r5 均值 |
|---|---:|---:|---:|---:|---:|
| 回放耗时 | 61.496s | 58.874s | **56.092s** | **56.039s** | 60.185 → **56.066s（−6.8%）** |
| 端到端墙钟 | 81.07s | 77.25s | **72.98s** | **75.90s** | 79.16 → **74.44s（−6.0%）** |
| User CPU | 137.31s | 138.64s | **116.46s** | **120.32s** | 137.98 → **118.39s（−14.2%）** |
| Sys CPU | 9.90s | 10.03s | **7.38s** | **7.78s** | 9.97 → **7.58s（−23.9%）** |
| CPU% | 181% | 192% | 169% | 168% | — |
| RSS | 1,871,428 KB | 1,759,328 KB | 1,705,160 KB | 1,713,820 KB | 1.815→1.709GB（−5.8%） |
| 非空 flush 次数/总用时 | 46 / 60,398ms | 59 / 48,157ms | 54 / 44,685ms | 55 / 43,804ms | 波动（边界合并） |
| 完整性三条 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 全 0 |
| DB 行数（signals/trades/snapshots/tokens） | 832/108/3364/15079 | 832/108/3364/15079 | 832/108/3364/15079 | 832/108/3364/15079 | 完全一致 |

- 历史对照：round4 Rust `63bdb806` 回放 63.737s / 端到端 83.3s / User 143.73s / RSS 1.85GB；JS 基线 `23460660` 回放 66.432s / 端到端 120.9s。本轮 r5 均值 **56.066s = 0.844× JS（快 15.6%）、0.880× round4（−12.0%）**。
- 同窗同提交现场 base 对照：`c356d661a` base 回放 60.185s（本轮 base 现场略快于 round4 报告值，反映 host 状态差异；A/B 同场比较以 base 为准）→ r5 −6.8%。

### 6.2 30m 子窗 A/B（交替顺序，clean）

| run | 实验行 | 回放 | 端到端墙钟 | User | Sys | CPU% | flush 次数/总用时 | 完整性 |
|---|---|---:|---:|---:|---:|---:|---|---|
| base #1 | `66970b2a` | 4.275s | 8.10s | 7.48s | 0.87s | 103% | 2 / 3179ms | 0/0/0 |
| base #2 | `b3474939` | 4.116s | 7.35s | 7.25s | 0.79s | 109% | 2 / 3051ms | 0/0/0 |
| base #3 | `b5e733c3` | 3.884s | 7.61s | 8.65s | 0.91s | 125% | 2 / 2739ms | 0/0/0 |
| r5b | `d650d7fd` | **3.661s** | 7.06s | 5.12s | 0.48s | 79% | 2 / 2590ms | 0/0/0 |
| r5c | `febdf74c` | **3.531s** | 6.98s | 5.08s | 0.48s | 79% | 2 / 2501ms | 0/0/0 |
| 均值 | — | 4.092 → **3.596s（−12.1%）** | 7.69→7.02s | 7.79→**5.10s（−34.6%）** | — | — | 2990→2546ms | — |

- 顺序：r5b → base2 → r5c → base3（以及首轮 base #1 在 r5 之前）交替，r5 一致快于 base。
- JS 30m 参考（round4 报告 `3a151ab6`）4.716s；round4 Rust `24426c80` 4.259s；r5 均值 3.596s（较 JS **0.762×**，较 round4 **0.844×**）。
- `30m_r5`（`f717e22c`，早先用于验证 stats/行数的首次干净运行；随后误在同一行 `--force` 重跑产生重复键错误）已被标记为 **invalid/excluded**（见 `evidence.json.invalid_runs`），不参与性能/对拍证据；未删除该行/其子表行。

### 6.3 对拍与证据（`/home/ubuntu/m2perf5-out/`）

- **诊断对拍**（`compare.cjs --module backtest --ignore-volatile --ignore snapshots[*].created_at --ignore tokenRows[*].id/created_at/updated_at`，base 整窗 `9688f78d` vs r5 整窗 `1535df81`）：**`equal=true, diffCount=0`**；行覆盖 `experimentsWrites 1/1、perToken 52/52、signals 832/832、snapshots 3364/3364、tokenRows 15079/15079、tokenStatuses 15079/15079、trades 108/108`，全部 `missing=0 extra=0`；`tradeSignalRef checked=216 diffs=0`。
- **exact 对拍**：`equal=false, diffCount=53235`（与 round4 完全相同 volatile 集合：随机 id/墙钟/observation；行全 matched；`exact.json` 保留前 100 条 diff 样本，全部 volatile）。
- **30m 诊断对拍**（base2 `b3474939` vs r5b `d650d7fd`）：`equal=true, diffCount=0`（signals 70/70、trades 2/2、snapshots 60/60、tokenRows 449/449、tokenStatuses 449/449、perToken 1/1，`tradeSignalRef 4/0`）。
- **stats / metrics 逐位相同**：`winRate 63.46153846153846`、`bnbChange 2.5705427366223876`、`profitCount 33`、`lossCount 18`、`tokenCount 52`、`totalSpent 10.399999999999995`、`totalReturn 24.716757082907584`、`totalReceived 12.970542736622383`；metrics 15 键（`signalCount 692`、`signalExecuted 108`、`tradesTotal/Success 108/108`、`tradesFailed 0`、`debounceFired 229267`、`preFilterSkipped 23581`、`faPruned 16185` 等）与 base 及 round4/JS 记录逐位相同。30m stats 与归档 round4 行 `24426c80` 逐字段相同（`winRate 100`、`bnbChange 0.08679592542559803`、`tokenCount 1`、`totalReturn 43.397962712799014`、`spent 0.2`、`received 0.286795925425598`）。
- **小证据保留**：`evidence.json`（含每次 run 分段计时/CPU/RSS/flush/完整性/DB 状态/聚合/对比、invalid run 标记）、`diag.json`、`exact.json`（前 100 条 diff）、`30m-diag.json`、8 份 small logs（整窗 4 份 + 30m r5b/r5c/base2/base3；30m base #1 日志已删，数值见 evidence.json；合计 3.2MB）；37MB 大导出 JSON 已删除。实验行全部 `completed` 留行（见 §8），未删除任何行。
- **诚实边界**：
  - 整窗 A/B 为 2 次 base + 2 次 r5，r5 #2 先于 base #2 运行（顺序交错）；运行期间 182 host load/CPU pressure 有波动（`/proc/pressure/cpu some avg10` 0~6 之间），base 两次回放相差 2.6s、r5 两次相差 0.05s；User CPU 差异（−20s，−14.2%）由 curl 进程数减少直接解释而非 host 噪声；30m 4 组交替重复中 r5 一致更快。
  - 预计算/装载段：整窗 load 9.8~12.9s、ready→start 4.8~5.0s（round4 14.769s + 4.773s）；装载耗时受 182 page cache（base 先读 43MB 缓存）影响，不作为本轮收益声明；本轮未改装载/预计算代码。
  - 所有基准行是 2026-12-25 为本轮新建的临时行（含 30m 误重跑的 invalid 行 `f717e22c`）；旧行已由协调者 `exp-cleanup` 归档删除；新行待协调者统一清理。未触碰 main、182 主树 `/home/ubuntu/richer-js`、live `a000d92c`（PID 3741395 全程运行）。

## 7. 残余瓶颈与下一轮路线

> 基于本轮实测：curl 进程数已从约 1,000 降到约 ~200（每 flush ~7 个 UPDATE 块 + 插入批 + tokenStatus + blocked 直写），User CPU 从 ~138s 降到 ~118s、回放 56.1s。

1. **剩余 curl 进程/TLS 握手（主要残余）**：
   - signal updates 每块 2~7 条；若将 worker 数按请求数自适应压缩（如 `chunks = min(concurrency, ceil(n/8))`），整窗可再少 ~300 个 curl 进程（预估 User −5~10s、回放 −1~2s），但单次 flush 墙钟变长需权衡 drain 尾延迟；
   - `tokenStatus` 104 条仍逐条 curl（保同 token 顺序可分批为「每批同 token 至多一条」的串行组），blocked-signal 异步直写 140 条仍每行一线程一 curl（可改有界批量队列，单 curl `--next` 逐行请求保持逐行错误语义）；插入批（signals/trades/snapshots/tokens 共 ~48 请求）可在每表内合并为单 curl 顺序批（需保留逐 chunk 重试/降级日志）；
   - 根本解仍是 Rust 原生持久 HTTP/2+TLS 连接池（需新 crate 或自实现 TLS，离线限制下未做）。
2. **保持不变的纯计算热点（round4 prof4 排序）：gate prepare/snapshot ~6.6s/636 次（cheat derived 2.3 + bp derived 3.1 + famous 1.1）、factor subset 10.8s + full 10.6s、FA process_tick 16.1s（wallet agg 8.5s）、held/sell ~12s**；下一步需在 rust 内部做 snapshot 按需/复用与 FA 状态表 typed 化，改动面大、需逐因子对拍。
3. **后台 flush 与主循环并行度**：4 核机上主循环 + 后台 worker 仍占平均 ~1.6 核；进一步降低后台 CPU（§7.1）或把 Phase 2 三表也合入单 curl 多请求批，可减少对主循环的瞬时抢占。
4. **LTO/PGO**：thin LTO + codegen-units=1 已开；PGO 未测，收益/编译时间需权衡。
5. **N3 观测**：flap seed hit/miss 计数仍未暴露到日志/统计（避免改日志面），若后续要量化命中率可在 CLI 结束时输出独立诊断字段。

## 8. 182 清理与实验行

- 新建本轮实验行（全部 `completed` 留行，未删除；协调者将统一清理）：
  - 整窗 clean：`9688f78d-2a4d-4224-8c46-a09a736bf1eb`（base #1）、`9ca80579-7ded-41a5-a38b-12f7d1e983d1`（base #2）、`1535df81-d7a0-442c-9695-7ac6f80a5841`（r5 #1）、`622a2c10-7eaf-498d-a797-39587bc88c24`（r5 #2）；
  - 30m clean：`66970b2a-368a-4616-8ee8-12a82f018730`（base #1）、`b3474939-48b0-4023-9c59-dea593fde2c2`（base #2）、`b5e733c3-f472-4094-9e56-c133237d9549`（base #3）、`d650d7fd-db92-4460-acea-33680f43720e`（r5b）、`febdf74c-b93d-4283-a166-9342eb49356b`（r5c）；
  - 30m polluted/invalid（首次干净运行用于 stats/行数核对，随后误重跑）：`f717e22c-7881-4d9f-be92-c22c26ca5619`（留行标记，不用于性能证据）。
- 清理已完成：删除 182 `/home/ubuntu/rm-m2-perf5`、`/home/ubuntu/rm-m2-perf5-base`、两个 release target 目录与构建日志、大导出 JSON；仅保留 `/home/ubuntu/m2perf5-out/`（3.2MB：evidence/diag/exact/30m-diag + small logs）。未触碰 182 主树（HEAD 复核仍 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f` 仅只读核对）、live `a000d92c`（PID 3741395 清理后仍运行）及其他会话实验行；无 `rm-m2-perf5` 残留进程。
- 本地：清理临时 target 与 `config/strategy-packs/` 临时夹具；分支 `feat/m2-perf-round5` 未 push。

## 9. 是否值得合并

**建议合并（作为 perf round5 增量，不构成 Gate 2）**：改动集中（4 个生产文件 + 4 处测试文件/测试模块 + 2 个 spec 附录 + 本报告），语义保持证据完整（全量 workspace 测试、10/10 tamper、182 base-vs-r5 诊断 diff=0 / exact 同集合 / stats+metrics 逐位同 / 完整性 0/0/0），端到端墙钟 −6.0%、User CPU −14.2%、30m −12.1%，且顺带闭合 QA N3/N4 测试盲区与 N7 线程/gate 风险。合并前/后建议项：清理新临时基准行（协调者）、N3 hit/miss 观测留待后续、纯计算热点（gate/FA）留待下一轮。
