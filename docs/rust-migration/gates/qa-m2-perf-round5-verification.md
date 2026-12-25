# QA 独立验证报告：M2 回放性能优化第五轮（curl 批量连接复用 / 写缓冲批量 signal UPDATE / 有界 FlushWorker + RAII gate / QA N3·N4 闭合）+ 182 基准审计

- 验证对象：`main` 合并提交 `ee150dfc1f1337d86550a1978e1ae05dcd245676`（第一父 `64ad10c60` main；第二父 `2615fe304` `feat/m2-perf-round5` 代码提交，diff 范围 `c356d661a..2615fe304` 11 文件）。
- 隔离工作树：`/private/tmp/rm-m2-perf5-qa`（分支 `qa/m2-perf-round5`，基于 `ee150dfc1`）；未改 `main`、未 push、未触碰 182 主树 `/home/ubuntu/richer-js`（只读核对 HEAD 仍 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`）、未触碰 live `a000d92c`（PID 3741395 仍在跑）、未删除/重跑任何实验行。
- 环境：macOS Darwin 24.1.0；`rustc`/`cargo` 1.100.1（`source "$HOME/.cargo/env"`）；全程 `--offline`；零 DB/真实外网测试（182 仅只读 ssh 查证据文件/日志与只读 REST 查实验行）；`config/strategy-packs/trading-standard-v1.json` 为既有未跟踪测试夹具，测试期间临时复制、测后删除；临时 target、探针、脚本均已清理，工作树仅留本报告。
- 审阅范围：报告 `docs/rust-migration/gates/m2-perf-round5-report.md`、spec 附录（`backtest-engine.md` / `tick-cache-writebuffer-stats.md`）、`git diff c356d661a..2615fe304` 全 11 文件、合并拓扑与合并后行为。

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| **M2 性能第五轮代码（`2615fe304` / 合并 `ee150dfc1`）语义保持 + 测试 + 182 证据审计** | **PASS（范围限定）** | 静态审阅逐项通过：无策略/因子/门层/阈值/精度/落库行形状改动；合并无冲突解决内容（11 文件与分支树逐字节一致）；受影响 5 crate 实跑 **1236 passed / 0 failed / 2 ignored**（先修 `tools_cli7` 未跟踪夹具环境前提）；`-D warnings cargo check --tests --workspace` **exit 0 / 0 warning**；**14/14 tamper 被 committed 测试捕获**（含 N3/N4 旧盲区 mutant；旧测试对二者仍存活，新测试捕获）；独立探针 3 项全绿；182 报告数值与 `/home/ubuntu/m2perf5-out/` 文件/8 份保留日志/DB 只读查询逐项吻合。 |
| **合并 HEAD `ee150dfc1` 全量 workspace 测试绿色** | **FAIL（既有 main 侧，非本轮引入）** | 合并树 11 crate 实跑 **2086 passed / 1 failed / 3 ignored（240 段）**；唯一失败 `richer-analysis --test wallet_profile_scoring_parity::wallet_profile_scoring_fixture_metadata_and_encoding`：`scripts/build-wallet-profiles.cjs` 的 sha256 在合并第一父 `64ad10c60`（由 main 侧 `7431100e3` 改动脚本未更新 fixture）已与 fixture `sourceSha256` 漂移；`c356d661a` 与分支树 `2615fe304` 均 MATCH。本轮 11 文件未触碰该测试/脚本/fixture。 |
| **182 基准与证据（只读审计）** | **PASS（证据自洽 + 保留日志/DB 实查核对）** | 8 份保留日志的耗时（`61496/58874/56092/56039ms`，30m `4116/3884/3661/3531ms`）、flush 次数/总用时（`46/60398`、`59/48157`、`54/44685`、`55/43804`；30m 2 次均为 2740~3051ms 档）、完整性三条全 0、版本横幅、tick/token/strategy 数、30m 统计与日志均与 `evidence.json` 逐项一致；DB 只读核实 10 个新实验行全部 completed 留行（含 invalid `f717e22c` 重复行污染）+ 行数/统计；`diag.json`/`30m-diag.json` diff=0；`exact.json` 53235（前 100 条 diff 全 volatile）。残余：原始 `/usr/bin/time` 输出与 30m base #1/invalid r5 日志/37MB 大导出未保留，CPU/RSS/端到端与 exact 全路径无法独立重算；详细见 §4。 |
| **Gate 2 / 完整 M2-T9** | **不构成** | M2 多窗 w1~w4/金狗、exact=0/volatile 口径、真实 M1-T4+M3+M5 端到端未闭合；本轮只是单窗性能优化增量。未自动标 Gate。 |

**Blocking（本轮 diff 内）：无（B=0）**。最高优先级非阻断：合并 HEAD 存在 main 侧既有测试失败（`wallet_profile_scoring_parity` 哈希漂移，非本轮引入，需单独修）；以及若干证据/测试残余（§7）。

---

## 1. 静态语义保持审阅（逐项 PASS / N）

> 总体：`git diff --name-only c356d661a..2615fe304` 恰 11 文件（4 生产源 + 4 测试文件/测试模块 + 3 文档）；`git diff --name-only ee150dfc1^1..ee150dfc1` 同样 11 文件；`git diff --stat 2615fe304..ee150dfc1 -- <11 文件>` 为空（无冲突解决改动）；`git diff --check` 干净；无新 crate / `Cargo.lock` / `Cargo.toml` 改动；无 JS/策略/DDL/配置改动。

### 1.1 curl 批量连接复用（`richer-supabase/src/curl_transport.rs`）——PASS

- **接口**：`RawHttpTransport::request_batch` 新默认实现逐条 `request`（fake/fixture 不变）；`SafeCurlTransport::request_batch` 解析每请求超时（`req.timeout_ms==0` → transport 默认）后调用 `run_curl_batch(&[(&HttpRequest,u64)])`。
- **退化与边界**：空输入→空；单条→`run_curl_raw`（逐字原路径）；多条→单 curl 进程 `--next` 串联。每条独立 `-sS -L --noproxy * -m <ceil秒> -K cfg -i -o out [-X method --data-binary @body|--head] -w "\n__RICHER_CURL_SEQ_<i>__%{exitcode}\n"`（`--next` 后 curl 重置 per-transfer 选项，逐操作重新指定全部）；config/body/out 落在 `0700` 临时目录、文件 `0600`（`create_new`）、`CurlBatchDir` RAII 删除（含提前返回/panic 展开）。
- **逐项结果**：`--next` 串联顺序执行；`-o out-i` 每项独立响应文件，stdout 仅 marker；解析逐行按 `__RICHER_CURL_SEQ_<idx>__` 收回每项 exitcode（`%{exitcode}` 需 curl ≥7.75；182 实测 `curl 8.5.0`、本机 `8.9.1`），exit 0→读对应 out 文件 `parse_curl_stdout`（重定向/1xx/101/头体解析全复用），非 0→`curl_failure_message(Some(code), effective_timeout, "")`（stderr 仍不进入消息，与单条一致）。结果按输入序一一对应。
- **失败隔离**：单条传输失败（连接拒绝/超时/HTTP 非 2xx）不阻断其它项（curl 默认无 `--fail-early`；loopback 测试 4 项含 dead port/slow timeout/500/good 均按序返回）；`build_curl_config` 预失败项（控制字符注入）不占 curl op、不破坏其它项 marker 索引（独立探针验证）。整进程 spawn/wait 失败映射为每项同一 Err；整进程无 marker（如全局参数错误/被杀）→「curl batch 输出缺少请求 #i 退出码」（仍逐项 Err，文案与单条 `curl_failure_message` 不同，见 §7 非阻断 N5）。
- **安全/注入**：URL/headers 仍仅进 `0600` config（不进 argv）；body 进 `0600` 文件 `@file`；marker 下标来自内部枚举；响应体进独立 out 文件不污染 stdout marker；`curl_config_quote` 控制字符拒收不变；无 secret 进 argv/日志。
- **redirect/方法/HEAD/body**：每项独立 `-L`（跟随语义同单条，解析跳过 3xx+Location 块）；POST/PATCH/GET/HEAD/body 正确（测试断言 6 请求同连接：POST/PATCH/GET/重定向 final/HEAD，HEAD 不发 body）；重定向与单条解析一致。
- **Web/other 调用**：`HttpTransport for SafeCurlTransport::request` 未改；`richer-web/richer-collector` 不走 `request_batch`（全仓 `request_batch` 仅 `PostgrestStore::send_batch` 调用）；其余 `RawHttpTransport` 实现（测试 fake）走默认逐条实现仍编译/通过。
- **超时**：每项独立 `-m`（ceil 秒，与单条 `build_curl_args` 相同）；同批某项超时不截断后续项（测试 slow 250ms 超时后仍收到 500/good；实际 `-m 1` 于 1s 断开、错误消息按 0.25s，属单条既有口径）。

### 1.2 写缓冲 Phase 3 signal UPDATE 批量（`write_buffer.rs` / `prod.rs` / `postgrest.rs`）——PASS

- **`WriteSink::update_signals_batch` 默认**：zip 逐条调 `update_signal`（fake/fixture 行为不变，`m2_write_buffer`/`m2_fixtures_parity`/`m2_perf_round4` 全绿）。
- **`PostgrestBacktestClient::update_signals_batch`**：id 字符串化（String→原值，其余 `js_to_string`）与 `update_signal` 完全一致；data `js_to_serde` 一致；调用 `PostgrestStore::update_rows_batch("strategy_signals", …)`；`n=min(ids,updates)`，逐项 `db_error_from_store` 映射一致。
- **`PostgrestStore::update_rows_batch`**：每项经同一 `build_mutation_request(PATCH, table, filters, Some(patch), prefer=["return=minimal"], None, self.timeout_ms)`，与 `update_rows(..., false)` 逐参数同形；非 2xx 仍 `parse_error_body`；空输入返回空；失败互不阻断。`send_batch`：`Shared` 持锁一批（串行）、`PerRequest` 每批新建一个 transport 并调 `request_batch`（生产回测走 `PerRequest`，即单进程连接复用；其它 store 调用方不调 `update_rows_batch`，无行为变化）。
- **分块策略**：`concurrency = min(signal_update_concurrency, n).max(1)`，`chunk = ceil(n/concurrency)`，连续分块（n=10,c=4→3,3,3,1；c=1→一整块），每 worker 一次 `update_signals_batch` 首试，结果按输入序逐项 `finish_signal_update`。并发上限不变；无失败时每项恰一次尝试、无额外调用；同 pending 批次内 signal id 唯一（`add_signal_update` 同 id 合并），批处理不改行内容/覆盖/顺序语义。n≤concurrency 时 chunk=1 → 生产 `run_curl_batch` 单条退化 `run_curl_raw`（正确性不变，仅无复用收益，报告 §7 已列）。
- **重试/日志等价**：`finish_signal_update` 与旧 `db_call_with_retry` 逐分支核对——确定性错误不重试；瞬断按 `attempts=1..max-1` 记 WARN `更新信号 strategy_signals 瞬断重试 i/max: msg` + sleep `round(min(4000, base*2^(i-1)))`；最终 ERROR `更新信号失败: {msg}, signalId={...}{（已尝试N次）}`（仅 attempts>1 带后缀）；成功路径尝试总次数/WARN/ERROR 逐字一致（测试断言精确日志序列与 sleep 序列）。
- **边界**：`db_write_max_attempts=0` 的退化直构选项下新路径仍做一次批量首试（旧 `db_call_with_retry` 0 次尝试）；`WriteBufferOptions::resolve` 对 ≤0/非整数钳回默认 4，生产配置不可达（§7 非阻断 N6）。`update_signals_batch` 返回项数少于块长度时按 `批量更新缺少结果` 补 Err fail-loud。

### 1.3 有界 FlushWorker + FlushGateGuard（`prod.rs` / `write_buffer.rs`）——PASS

- **opt-in 不变**：`async_periodic_flush` 默认 false，仅生产 CLI 显式 `with_async_periodic_flush(true)`；fixture/默认同步路径不变。
- **FlushWorker**：单 `backtest-periodic-flush` 线程 + `sync_channel(1)`；首次 `periodic_flush` 懒启动；队列满（`TrySendError::Full`）仅丢弃本次唤醒通知——已排队请求执行时 `take_batch` swap 当时全部 pending，**不丢行**（论证：Full 发生时队首请求仍在队列未被 worker recv，故其 `take_batch` 必在本次 add 之后；独立探针验证 11 个 row id 跨 2 次 POST 各恰一次）。`Ok` 立即返回非阻塞；`Disconnected`/spawn 失败回退同步 flush；`worker_finished`（panic 等）reap join 并按原文案记 ERROR `周期性 flush 线程异常` 后重建 worker。`drain_background_flushes` 取走 worker、关闭 channel（`tx.take()`）让 worker 处理完已排队请求后退出并 join；`Drop` 仍先 drain 再 direct writes；`flush()` 先 drain 再同步 flush 剩余批。终态 drain 前数据落库语义保持（round4 `m2_cli_prod` 顺序/drain/Drop 断言 + 新测试均绿）。
- **FlushGateGuard**：`flush()` 置 gate true 后在构造 guard 之后进行 `take_batch/do_flush`；`Drop` 恢复 false + `notify_all`（含 panic 展开）；正常路径等价旧 reset；panic 后 `is_flushing()` 为 false 且后续 flush 可继续（测试 + tamper T11）。
- **无丢失/重复 flush**：每行仅被 `take_batch` 取走一次；合并只减少唤醒次数；`flush` gate 串行化后台与终态写；drain 关闭 channel 后无新请求。worker panic 时已 swap 在飞批行丢失（旧行为同：旧后台线程 panic 亦丢批；新 gate 不再死锁；独立探针验证 panic 日志 + 后续行可落库，见 §3.2）。

### 1.4 QA N3 / N4 测试盲区闭合——PASS

- **N3（flap P0 预计算命中消费）**：新增 `m2_perf_round4::flap_p0_precompute_seed_is_actually_consumed_on_exact_fingerprint_hit`：precompute 得 seed 后把所有值改为 `plain_p0*1.5` sentinel，FA 必须逐位返回 sentinel 且 ≠ inline 值、miss 值 == plain。tamper T13（破坏 precompute 指纹 key）下旧数值测试仍 PASS（盲区实证）、新 sentinel 测试 FAIL（已闭合）。生产仍无 hit/miss 计数/日志（报告 §5/§7 诚实列明）。
- **N4（roundtrip 增量 min `ord < old_min1` 分支）**：新增 `richer-fa` `roundtrip::round5_rt_min_tests::incremental_min_matches_rescan_when_existing_wallet_decreases_below_min1`，覆盖 A@5/B@4/A@3 触发 `else if ord < old_min1` 分支，逐步断言 min1/min2 位相等、`rt_book_contribution` 与存储 c 一致、卖/并列/新钱包序列。tamper T12（删 `bk.min1 = ord`）下旧 `t4e_units` 20/20 仍 PASS、新测试 FAIL（已闭合）。并列 `min1==min2` 时 `w1` 存储差异仍不可观测、`w1 == wallet_addr` 自降分支未在本新增用例覆盖（既有测试/不可观测性口径见 QA round4 N4），非阻断。
- **N1（异步终态错误传播前提）**：核实成立——`WriteBufferStats.errors` 在 base `c356d661a` 与 round5 中均仅声明/初始化/序列化，全仓从未 push；插入/更新失败只打 ERROR 日志、`batch_insert` 返回计数；JS `BacktestWriteBuffer._doFlush/_dbCallWithRetry` 同样吞写失败仅记日志（最终 `await flush` 不因写失败 reject）。故 round4 的 N1「后台抢批致终态 Err 丢失」不构成本轮回归；新增 `insert_failure_is_logged_and_flush_returns_ok_in_sync_and_async_paths` 锁定同步/异步 ERROR 日志逐字一致 + 均返回 Ok。保留现状合理（改状态会与 JS 观测分叉）。

### 1.5 合并拓扑与范围

- `ee150dfc1` 两父 `64ad10c60` + `2615fe304`；合并结果 11 文件与 `2615fe304` 完全一致；无冲突解决残留。
- 生产新增行静态扫描（`git diff c356d661a..2615fe304 -- 'rust/crates/*/src/**'` 加行）：`.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`dbg!`/`println!`/`eprintln!`/`unsafe`/`R4PROF`/`SystemTime`/`std::time`/`.round()`：**0 命中**（`roundtrip.rs` 新增为 `#[cfg(test)]` 模块）。

---

## 2. 测试结果

### 2.1 受影响 5 crate（合并树，离线）

```bash
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/rm-m2-perf5-qa-target cargo test --offline \
  --manifest-path /private/tmp/rm-m2-perf5-qa/rust/Cargo.toml \
  -p richer-supabase -p richer-backtest -p richer-fa -p richer-engine -p richer-cli --no-fail-fast
```

结果：**1235 passed / 1 failed / 2 ignored（135 段）**；唯一失败为既有环境前提 `richer-cli --test tools_cli7::strategy_cli_js_oracle_parity`（缺未跟踪 `config/strategy-packs/trading-standard-v1.json`）。按 round4 同款临时从主仓库复制该夹具后单跑 `tools_cli7`：**2 passed / 0 failed**，测后删除副本。因此受影响 5 crate 有效结果：**1236 passed / 0 failed / 2 ignored**（2 ignored 为既有 ignored bench）。

关键套件（全绿）：`richer-supabase --test curl_transport` **18**（含新增 4 项 batch）、`richer-backtest --test m2_perf_round5` **7**、`m2_perf_round4` **7**（含新增 sentinel）、`m2_write_buffer` **15**、`m2_perf_round2_write_http` 2、`richer-fa --lib roundtrip::round5_rt_min_tests` **1**、`t4e_units` 20、`richer-cli --test m2_cli_prod` **34**（含 round4 异步 flush 顺序/drain/Drop 与错误日志）、`m2_t9_fixtures` **16**（含 `m2_t9_coverage_report_is_consistent_and_honest` 已按 187 修正通过）、`m2_fixtures_parity`、`m2_t4_replay`、`m2_t5_buy_path`、`m2_t9_*`、`m2_qa_probes` 等。

### 2.2 其余 6 crate（合并树，补测）

```bash
CARGO_TARGET_DIR=/private/tmp/rm-m2-perf5-qa-target cargo test --offline \
  --manifest-path rust/Cargo.toml \
  -p richer-core -p richer-strategy -p richer-analysis -p richer-config -p richer-collector -p richer-web --no-fail-fast
```

结果：**850 passed / 1 failed / 1 ignored（105 段）**。唯一失败：
`richer-analysis --test wallet_profile_scoring_parity::wallet_profile_scoring_fixture_metadata_and_encoding` 断言 `sourceSha256 drift for scripts/build-wallet-profiles.cjs`（fixture 期望 `a978c80f…`，工作树实际 `3006ad06…`）。

**归因（非本轮引入）**：逐提交核对：

| commit | fixture 期望 `scripts/build-wallet-profiles.cjs` sha256 | 实际文件 sha256 | 结果 |
|---|---|---|---|
| `c356d661a`（分支基底 / 基准 base） | `a978c80f…` | `a978c80f…` | MATCH |
| `2615fe304`（round5 代码提交） | `a978c80f…` | `a978c80f…` | MATCH |
| `64ad10c60`（合并第一父 main） | `a978c80f…` | `3006ad06…` | DRIFT |
| `ee150dfc1`（合并 HEAD） | `a978c80f…` | `3006ad06…` | DRIFT |

main 侧 `7431100e3`（`feat(agent-team): switch backtest runner and read-only analysis tools to Rust by default`，经 `3b996f18f`/`64ad10c60` 合入）修改了 `scripts/build-wallet-profiles.cjs`（+11 行）未同步重录 `rust/fixtures/analysis/wallet-profile-scoring.json`。本轮 diff 未触碰该脚本/测试/fixture。

### 2.3 合并 HEAD 合计 / 警告 / 静态

- 合并树全 workspace（11 crate）：**2086 passed / 1 failed（上述 main 侧漂移）/ 3 ignored（240 段）**（含 `tools_cli7` 夹具修正后；3 ignored 为既有 bench）。报告 §4.1「2080 passed / 0 failed / 3 ignored（239 段）」与分支树 `2615fe304` 口径自洽（该树 fixture/脚本 MATCH），合并带入的 main 新提交使测试数 +7 且暴露 1 个 main 侧失败；未复跑分支树全量，仅按文件哈希核对失败归因。
- `RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/rm-m2-perf5-qa-target-warn cargo check --offline --manifest-path rust/Cargo.toml --tests --workspace`：**exit 0，0 行 warning**（受影响 5 crate 与全 workspace 各跑一次均 0）。
- loopback/时序测试复跑：`curl_transport` batch 3 项 ×3 轮全绿；`m2_perf_round5` 7 项 ×3 轮全绿；`m2_cli_prod` 异步 flush 2 项 ×2 轮全绿（无 flake）。

---

## 3. Tamper 反证与独立探针

### 3.1 Tamper（临时改生产码 → 跑目标 committed 测试 → `git checkout` 还原并核 sha256；全部 `restored_sha_ok=True`，工作树最终干净）

| # | 临时篡改（文件） | 目标测试 | 结果 |
|---|---|---|---|
| T1 | `curl_transport.rs` `-w` marker 下标恒 0（逐项 exitcode 丢失） | `curl_transport::run_curl_batch_reuses_one_connection_and_preserves_requests_and_responses` | **捕获 FAIL** |
| T2 | `curl_transport.rs` 返回前 `results.reverse()`（多请求响应错配/乱序） | 同上 | **捕获 FAIL** |
| T3 | `curl_transport.rs` 批量 `-m <secs>` 参数删除（超时失效） | `curl_transport::run_curl_batch_isolates_network_timeout_and_http_errors_per_item` | **捕获 FAIL**（slow 返回 200 而非超时） |
| T4 | `curl_transport.rs` 仅接受 exitcode==0（非 0 退出码映射为缺 marker） | 同上 | **捕获 FAIL**（缺 `exit 7`/`请求超时` 文案） |
| T5 | `write_buffer.rs` 分块公式 `ceil(n/c)` → `max(1,n/c)`（块划分/覆盖错） | `m2_perf_round5::batched_signal_update_splits_into_bounded_chunks_and_keeps_unique_ids` | **捕获 FAIL** |
| T6 | `prod.rs` `update_signals_batch` 每项都用 `updates[0]`（id/body 错配；报告 T6 类） | `m2_perf_round5::prod_sink_batched_signal_updates_reuse_connections_and_match_patch_shapes` | **捕获 FAIL** |
| T7 | `write_buffer.rs` `finish_signal_update` 恒不重试（`if true \|\|`） | `m2_perf_round5::batched_signal_update_chunks_and_preserves_per_item_retry_logs` | **捕获 FAIL** |
| T8 | `prod.rs` `drain_background_flushes` 立即 return（漏 join 在飞/排队 flush） | `m2_cli_prod::prod_replay_sink_async_periodic_flush_nonblocking_order_drain_and_drop` | **捕获 FAIL** |
| T9 | `prod.rs` `Drop` 去掉 `drain_background_flushes()`（漏 Drop drain） | 同上（drop 段） | **捕获 FAIL** |
| T10 | `prod.rs` `periodic_flush` Full 分支 `b.take_batch()` 丢弃 pending（队列合并丢行） | `m2_perf_round5::periodic_flush_worker_coalesces_boundaries_and_drains_all_rows` | **捕获 FAIL**（POST 数 1≠2） |
| T11 | `write_buffer.rs` `FlushGateGuard::drop` 置 `*gate = true`（不释放） | `m2_perf_round5::flush_gate_is_released_when_do_flush_panics` | **捕获 FAIL** |
| T12 | `roundtrip.rs` 删 `ord < old_min1` 分支 `bk.min1 = ord`（QA N4 旧盲区 mutant） | `richer-fa --lib round5_rt_min_tests::incremental_min_matches_rescan...` | **新测试捕获 FAIL**；同 mutant 下旧 `t4e_units` **20/20 PASS（旧盲区实证，已闭合）** |
| T13 | `flap_precompute.rs` 指纹 key 追加 `"x"`（永远 miss；QA N3 旧盲区 mutant） | `m2_perf_round4::flap_p0_precompute_seed_is_actually_consumed_on_exact_fingerprint_hit` | **新 sentinel 测试捕获 FAIL**；同 mutant 下旧数值测试 **1 passed（旧盲区实证，已闭合）** |
| T14 | `postgrest.rs` `update_rows_batch` 忽略非 2xx（`if false && …`） | `m2_perf_round5::prod_sink_batched_signal_update_http_error_is_isolated_and_logged` | **捕获 FAIL**（错误未记日志） |

结论：**14/14 被 committed 测试捕获**；T12/T13 同时证明 QA round4 N3/N4 两处盲区确实被新测试闭合（旧测试对同 mutant 存活）。报告所列 T1–T10 同类篡改均被捕获（报告 10/10 声称可复现）。

### 3.2 独立临时探针（零 DB/外网，测后删除）

1. **curl batch 预失败隔离/顺序**（`zz_qa_round5_probe.rs` richer-supabase，1 passed）：`[GET /a, 含换行头控制字符的 /bad, POST /c body "hi", dead-port]` → 结果 `[Ok(resp:/a), Err(control character), Ok(resp:/c:hi), Err(exit 7)]`；服务端仅收到 `/a` 与 `/c`（同连接），预失败项不破坏 marker 索引与顺序。
2. **FlushWorker 合并行保真 + Drop drain**（`zz_qa_round5_probe.rs` richer-backtest，2 passed）：首 flush 在飞（150ms）期间加 t1..t10 并打 10 次边界，drain 后所有 POST body 中 `t0..t10` **各恰出现一次**（不丢不重）；随后加 `drop1` + 边界 + `drop(sink)`，`drop1` 被写入。
3. **FlushWorker worker panic 日志与恢复**（`zz_qa_flushworker_panic.rs`，1 passed）：transport 首请求 panic → 日志出现 `周期性 flush 线程异常`（且 gate 已释放），随后新行 `after_panic` 正常 flush 落库；在飞批 `lost1` 随 panic 丢弃（旧后台线程 panic 同语义，非回归）。

---

## 4. 182 实测证据审计（只读 ssh；未重跑基准/未写 DB）

只读对象：`/home/ubuntu/m2perf5-out/{evidence.json,diag.json,exact.json,30m-diag.json}` + 8 份保留日志（`full-base{,2}.log`、`full-r5{,b}.log`、`30m-{base2,base3,r5b,r5c}.log`）+ DB REST 只读查询 + `ps`/HEAD/目录核对；另只读核对 `/home/ubuntu/exp-bt-cleanup-20261225/experiments-archive.json`（round4 `24426c80` 行）。

| 报告声称 | 独立核对结果 | 判定 |
|---|---|---|
| 整窗回放 base 60.185s（61.496/58.874）→ r5 56.066s（56.092/56.039），−6.8% | 日志回放行：`61496ms`/`58874ms`/`56092ms`/`56039ms`；evidence `aggregate` 均值 60.185/56.066（算术核对一致）；`comparison.full_replay_base_to_r5_pct=-6.84` | ✓ |
| 相对 JS 66.432s 0.844×、相对 round4 63.737s 0.880× | evidence `comparison` 0.844/0.880；56.066/66.432=0.84396、56.066/63.737=0.8796；JS/round4 参考值与 round3/round4 报告记载一致（未重跑 JS/round4） | ✓（引用值未重跑） |
| User CPU 137.98→118.39s；Sys 9.97→7.58s；端到端 79.16→74.44s；RSS 1.815→1.709GB | evidence 每 run `time_user_s/time_sys_s/time_elapsed_s/rss_kb` 算术均值：137.975/118.39、9.965/7.58、79.16/74.44、1815378/1709490 KB（÷1e6 GB：1.815/1.709）；与报告逐位一致；原始 `/usr/bin/time -v` 文本未保留，不能独立重算单次 CPU/RSS | ✓ 摘要自洽（原始 time 输出未留） |
| 30m 子窗 base 4.092→r5 3.596s（−12.1%）；User 7.79→5.10s | 保留日志 `4116/3884`（base2/base3）与 `3661/3531`（r5b/r5c）ms；base #1 日志已删，evidence `30m_base.replay_s=4.275`；均值 (4.275+4.116+3.884)/3=4.092、(3.661+3.531)/2=3.596；User (7.48+7.25+8.65)/3=7.793、(5.12+5.08)/2=5.10；evidence 0.762× JS、0.844× round4 算术自洽 | ✓（base1 仅 evidence） |
| 诊断对拍 base vs r5 `equal=true,diffCount=0`；832/108/3364/15079/15079/52 全 matched；tradeSignalRef 216/0 | `diag.json`：`equal=true,diffCount=0`；sections.rows 七段全 matched/missing=0/extra=0（perToken 52、signals 832、snapshots 3364、tokenRows 15079、tokenStatuses 15079、trades 108、experimentsWrites 1）；relations `tradeSignalRef checked=216 diffs=0`；`renamed=[]`；DB 行数实查一致 | ✓ |
| 30m 诊断 diff=0：70/2/60/449/449/1，tradeSignalRef 4/0 | `30m-diag.json`：`equal=true,diffCount=0`；七段计数逐项吻合；relations `checked=4 diffs=0`；DB 30m base2/r5b 行数 70/2/60/449 一致 | ✓ |
| exact 53235（与 round4 同 volatile 集合） | `exact.json`：`equal=false,diffCount=53235`；rows 全 matched；`diffs` 仅保留前 100 条，路径分布=94×`signals[*].id` + `experimentStats.calculatedAt` + `experimentsWrites[*].stats.calculatedAt` + `experimentsWrites[*].stopped_at` + `observation.{durationMs,maxYieldMs,replayYields}`（全 volatile/墙钟）；53235 与 QA round4 记录的 round4 exact 数一致；无法逐条核全部 53235 路径 | ✓ 计数/抽样闭合 + 残余 |
| stats/metrics 逐位相同 | DB 实查 4 条整窗行 `stats` 完全一致：winRate `63.46153846153846`、bnbChange `2.5705427366223876`、profitCount 33、lossCount 18、tokenCount 52、totalSpent `10.399999999999995`、totalReturn `24.716757082907584`、totalReceived `12.970542736622383`；日志回放行 `初始 100 → 最终 102.4537 BNB / 收益 2.4537 (+2.45%) / 信号 692/108 / 交易 108（成功 108 失败 0）/ debounceFired=229267 / preFilterSkipped=23581 / faPruned=16185` 与 evidence metrics 15 键一致；30m 4 条干净行 stats 全等（100 / 0.08679592542559803 / tokenCount 1 / totalReturn 43.397962712799014 / spent 0.199999999999998 / received 0.286795925425598 / profit 1 / loss 0），与归档 round4 `24426c80` 逐字段相同 | ✓ |
| 完整性 0/0/0（全部 clean run） | 8 份保留日志 `grep -ac '[ERROR]' / '落库失败' / '因子门异常'` 全 0；evidence 各 clean run `ERROR=0,WRITE_FAIL=0,GATE_EXC=0`；WARN=1 为既有退役卖腿去抖键提示 | ✓ |
| 窗口/配置/版本横幅 `PT333 / CF1 / FP183 / AF3 / BPF3 / SPT8`、包 v185、11 点位类型 | DB 实查 4 行配置：`startTime=2026-12-23T00:00:00Z`、`endTime=2026-12-24T04:40:00Z`（30m `12:40~13:10`）、`signalGateReal=true`、`strategyId=479f3109-…`、active 类型 11 个；`strategy_library` name `trading-standard-v1` version **185**；日志含 `trading-standard-v1 v185 … pointType:PT333 cheatCheck:CF1 factorCheck:FP183 actFrontGate:AF3 buyPointCheck:BPF3` + `卖出点位类型 SPT8`；日志 `330590 笔 tick，17298 个代币元数据`、51 策略（30m 8581 tick/582 token），frozen 快照日志命中（`source=frozen`，零探针/零拉取） | ✓ |
| 10 个新基准行 completed 留行含 invalid `f717e22c`；未删任何行 | DB 实查 10 个 ID 全 `completed`/`backtest`/strategyId `479f3109-…`，created/started/stopped 与 evidence 逐项吻合；行数：整窗 4 行均 832/108/3364/15079，30m clean 4 行均 70/2/60/449；invalid `f717e22c` 亦 completed 留行且子表翻倍（signals 140 / trades 4 / snapshots 120 / tokens 449，stats bnbChange `0.17359…` = 2×），`evidence.json.invalid_runs` 记录理由并排除出 `runs`/均值 | ✓ |
| 旧基准行已由 exp-cleanup 归档删除（取归档 config 新建临时行） | 归档 `/home/ubuntu/exp-bt-cleanup-20261225/experiments-archive.json` 存在（36MB，273 行），含 `24426c80` 行及 stats；cleanup log/delete-log 在位 | ✓ |
| 182 主树未动 / live 未碰 / 无 rm-m2-perf5 残留 | 主树 HEAD `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`；live `a000d92c` running，PID **3741395** 在跑；`/home/ubuntu/rm-m2-perf5*` 目录不存在、无 `rm-m2-perf5` 进程；`m2perf5-out` 仅留 4 JSON + 8 日志（约 3.2MB，`30m-base1.log`/invalid r5 日志按报告未保留）。另观察：核对时存在另一会话的虚拟实验 `3813b551`（`rm-m5-live-lag-target` richer-cli engine，PID 3947253，08:34Z 起）与上一轮 `m2perf4-out`，均非本轮基准期/产物 | ✓ |

**证据残余（诚实边界）**：原始 `/usr/bin/time -v` 输出、37MB 大导出 JSON、30m base #1 与 invalid r5 日志已清理；`exact.json` 仅保留前 100/53235 条 diff；故 User/Sys/RSS/端到端绝对秒数、30m base #1 4.275s、exact 全路径无法独立重算，只能依赖 evidence.json 摘要 + 保留日志/DB 交叉核对；保留日志 8 份与 evidence 逐项（耗时/计数/金额/flush 次数与 ms）完全吻合，增强摘要可信度。JS 66.432s 与 round4 63.737s 为历史报告引用值，未重跑。报告 §6.3 已诚实列明其中多数边界。

---

## 5. 未越界检查

- 变更仅限 `rust/` 6 文件（4 生产源 + 3 测试文件/模块，其中 `roundtrip.rs` 仅末尾 `#[cfg(test)]` 模块）+ `docs/rust-migration/` 3 文件；无 JS/策略/DDL/配置改动；`rust/Cargo.lock`、`rust/Cargo.toml` 无变更；无新外部 crate。
- 生产源码 diff 新增行无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`dbg!`/`println!`/`eprintln!`/新增 `unsafe`/`R4PROF`/`SystemTime`/`std::time`/`.round()`；`git diff --check` 干净；无 debug 残留。
- 合并拓扑：`ee150dfc1` 两父 `64ad10c60`/`2615fe304`；合并 diff 恰 11 文件，且与第二父逐文件一致，无冲突解决改动。
- 182 只做只读 ssh（读文件/日志、只读 REST GET、ps、git rev-parse），未起进程、未改主树、未动实验行/live；本地未删除/重跑任何实验行。

---

## 6. 设计评估与建议

1. **curl 批量传输**：以「单进程 `--next` + 每请求独立 config/out/marker」在零新依赖下拿到连接复用，逐请求语义/失败隔离/临时文件 0600+0700+RAII 处理到位；loopback 验证 1 连接 6 请求（含 POST/PATCH/GET/重定向/HEAD）与错误/超时隔离。注意 `%{exitcode}` 要求 curl ≥7.75（182 为 8.5.0，满足；建议在 spec 注记最低版本）；整进程级致命错误（无 marker）文案与单条 `curl_failure_message` 略有差异（仍 Err），可接受。
2. **写缓冲批量 UPDATE**：分块 + 单块批量首试 + 逐项原语义重试/日志/计数设计简洁，保序且不改变并发上限；`n≤concurrency` 退化为逐条 curl（仅无复用收益）；生产回测 `PerRequest` 下连接复用生效；`Shared` 持锁整批仅影响调用 `update_rows_batch` 的共享 store（当前无）。
3. **FlushWorker + RAII gate**：直接回应 QA round4 N7；容量 1 合并语义正确（不丢行，独立探针以实际 body 校验），drain/Drop/worker 恢复齐全；终态 `flush()` 先 drain 再同步剩余保持落库保证。残余仅「worker panic 丢在飞批」为旧有语义，非本轮新增风险，报告可补一句边界说明。
4. **N1/N3/N4**：N1 前提核实方法正确（报告改口径而非伪修）；N3/N4 以最小 sentinel/乱序回归闭合旧盲区且 tamper 可证；N3 生产 hit/miss 观测与 N4 并列 w1 残余保留透明。
5. **合并状态**：round5 代码本身值得保留（已在 main）；**合并 HEAD 全量测试并非全绿**——`wallet_profile_scoring_parity` 的 `sourceSha256` 漂移来自 main 侧 `7431100e3`，属既有缺陷，建议另提交重录 fixture 或回退同步，否则 M2 验收/Gate 闸门会持续红灯；报告 §4.1 的 2080/0/3 应注明为分支树口径。
6. **Gate 2**：**不应标 Gate 2**。本轮仅为单代表窗口 frozen 基准性能增量；M2 多窗 w1~w4/金狗、exact=0/volatile 口径收口、真实 M1-T4+M3+M5 端到端等未闭合。

---

## 7. 发现清单

### Blocking（本轮 diff 内）

- **无（B=0）**。

### 合并 HEAD 既有（非本轮引入）

- **M-B1（main 侧 fixture 哈希漂移）**：`richer-analysis --test wallet_profile_scoring_parity::wallet_profile_scoring_fixture_metadata_and_encoding` 在 `64ad10c60` 与 `ee150dfc1` 均失败（`scripts/build-wallet-profiles.cjs` 被 `7431100e3` 修改后 fixture `sourceSha256` 仍为旧 `a978c80f…`）；`c356d661a` 与 round5 分支 `2615fe304` 均匹配。本轮 11 文件未触碰。影响：合并 HEAD workspace 全量测试非全绿；需单独修复（重录 `rust/fixtures/analysis/wallet-profile-scoring.json` 或同步脚本）。

### 非阻断 / 残余 / 测试边界（N）

1. **N1 182 证据为摘要级 + 日志部分缺失**：原始 `/usr/bin/time -v` 文本、37MB 导出 JSON、30m base #1/invalid r5 日志已清理；exact 仅保留前 100/53235 条 diff；CPU/RSS/端到端与 30m base #1 4.275s 仅来自 `evidence.json` 摘要（保留 8 份日志与 DB/摘要其余各项吻合）。建议后续保留 `/usr/bin/time` 文本或摘要中含命令输出片段。
2. **N2 报告测试计数口径**：报告 §4.1 「workspace 2080/0/3（239 段）」是分支树 `2615fe304` 口径；合并 HEAD `ee150dfc1` 实测 2086 passed / 1 failed（上述 main 侧 M-B1）/ 3 ignored（240 段），且 `tools_cli7` 需既有未跟踪夹具。建议报告注明分支树/合并树口径差异。
3. **N3 flap P0 命中率仍无观测**：sentinel 测试闭合「永远 miss」防回归，但生产无 hit/miss 计数/日志；182 命中率只能靠墙钟/CPU 间接推断（报告已列）。
4. **N4 roundtrip 残余**：新测试覆盖 `ord < old_min1` 分支（T12 证明闭合）；并列 `min1==min2` 的 `w1` 存储差异仍仅影响内部状态快照、输出不可观测；新增用例未覆盖 `w1 == wallet` 自降分支与 `ord < old_min2` 中段分支（既有测试/不变量另计）。
5. **N5 curl 批量边界**：(a) 依赖 `%{exitcode}`（curl ≥7.75；182=8.5.0，老版本会报「缺少退出码」fail-loud 而非静默）；(b) 整进程致命失败（全局 exit 2/信号，无 per-item marker）统一映射为「缺少退出码」，与单条 `curl_failure_message` 文案不同（仍逐项 Err）；(c) 单请求超时粒度仍 ceil 秒（与单条一致）；(d) 同一连接被服务端中途关闭时后续项可能报 curl 传输错误（写入重试分类器不含「传输中断/连接失败」词，与单条历史口径一致；182 实测 0 错误）。
6. **N6 退化配置边界**：`WriteBufferOptions { db_write_max_attempts: 0 }` 直构时新批量路径仍做 1 次首试（旧 `db_call_with_retry` 0 次尝试）；`resolve` 已把 ≤0 钳回默认 4，生产不可达。
7. **N7 FlushWorker 极端路径**：worker panic 时已 `take_batch` 的在飞批行丢失（旧后台线程 panic 同语义；新 gate 释放不再死锁，探针验证日志+恢复）；线程 spawn 失败回退同步分支无 committed 测试（难模拟）；合并测试只断言 POST 次数与 drain 后无新 POST，未解析行体（独立探针已逐 id 验证）；loopback 测试依赖 2ms 轮询/固定 sleep，3×/2× 复跑稳定但理论上有 CI 负载 flake 风险。
8. **N8 `Shared` transport 批锁粒度**：`PostgrestStore::send_batch` 在 `Shared` 变体下整批持 mutex（比旧逐请求持锁更长）；生产回测用 `PerRequest`，现有共享 store 调用方不调 `update_rows_batch`，无实际影响，仅记录契约。

---

## 8. 结论与残余风险

- **本轮范围（`2615fe304` / 合并 `ee150dfc1` 的 M2 perf round5 改动）：PASS（范围限定）**。静态语义保持逐项通过；合并无冲突改动；受影响 5 crate 1236 passed/0 failed/2 ignored（含夹具修正）；`-D warnings` 全 workspace 0；14/14 tamper 被 committed 测试捕获（N3/N4 盲区闭合）；3 项独立探针验证 pre-error 隔离、合并行保真/Drop、worker panic 恢复与日志；182 报告核心数值/行数/统计/完整性/版本/DB 实验行均有保留日志或 DB 只读实查交叉核对，无夸大。
- **合并 HEAD 全量测试绿色：FAIL（既有 main 侧 M-B1）**。`wallet_profile_scoring_parity` 哈希漂移由 main 侧 `7431100e3` 引入，非本轮；建议另提交修复后再作为验收/Gate 前提。
- **残余风险**：182 证据摘要级（无原始 time 输出/完整 diff/部分日志）；N3 无 hit/miss 观测；N4 并列 w1 与部分分支未覆盖；FlushWorker panic 丢在飞批（旧语义）；curl `%{exitcode}` 最低版本与全局错误文案差异；loopback 测试时序敏感性存在理论 flake。上述均不构成策略/因子/门层/精度/输出行语义变化。
- **明确不构成**：Gate 2 / 完整 M2-T9；未重跑 182 基准、未改任何实验/DB 数据、未执行 release 编译。

（本 QA 报告仅提交在新分支 `qa/m2-perf-round5`（基于 `ee150dfc1`），未 push、未合 main；临时 target `/private/tmp/rm-m2-perf5-qa-target`、`-target-warn`、探针/脚本与复制的 `config/strategy-packs/` 均已清理，工作树与分支保留。）
