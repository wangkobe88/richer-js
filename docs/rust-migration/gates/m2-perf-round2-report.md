# M2 回放/装载性能优化第二轮报告（P1 并发 flush + warm 装载并发 + P2 held/tick 热路径）

- 日期：2026-12-25（UTC）
- 作者：rm-rust-dev / rm-integration-dev
- 分支：`feat/m2-perf-round2`（本地 worktree `/private/tmp/rm-m2-perf2`，**未 push、未合 main**）
- 基线：`origin/main` @ `2eefce26e78d1a79c4e83c11b718946478a51952`（含上一轮 `16507b52d` 回放优化、`d3c500cd7`/`2eefce26e` N-R1/N-R2）
- 代码提交：`7253904cc`（`perf(rust-backtest): M2 perf round 2 …`；本报告/README/spec 附录为后续文档提交，见分支 HEAD）
- 前序输入：`docs/rust-migration/gates/m2-182-parity-rerun-b1-closed.md` §6.4（P1/P2 清单）
- **不构成 Gate 2 / 完整 M2-T9**；不改 `divergence.json` 既有项，不改任何 QA 报告原文

## 1. 结论摘要

1. **P1 并发 flush 已落**：`BacktestWriteBuffer::do_flush` Phase 2 三张独立 INSERT 表（`trades` / `portfolio_snapshots` / `experiment_tokens`）由串行 round-robin 改为**每非空表一个 worker（上限 3）**、表内批次保持输入序；Phase 3 信号更新仍为有界并发 `signal_update_concurrency`（默认 8）worker pool，Phase 1（signals→trades FK）/ Phase 4（token status 入队序串行）不变。同时 `PostgrestStore` 增加 **per-request transport**（`from_env_concurrent`，仅 backtest 生产入口使用），解除共享 transport `Mutex` 对并发请求的串行化；测试/其它调用方走 `Shared` 保持原确定性串行语义。
2. **P1/P2 warm 装载并发已落**：`TickQueryClient::parallel_clones` / `GraduationSource::parallel_clones` 在 production per-request store 下返回可并发克隆，`probe_max_id` / `fetch_rows_with_head`（chunk 并发 5）、graduation 批拉取（5）、平台级 tick 装载（fourmeme+flap 并行 → 峰值 2×5）、TPA `token_profiles` 分块（5）真并发；结果按输入序合并、错误短路/重试/单 token keyset 对账/`maxTickRows` 累计守卫/缓存原子写/frozen 零 DB 语义逐位保持。fixture/fake client 默认 `None` → 既有串行确定性路径不变。
3. **P2 低风险项已落**：held tick 硬出口链 **每 tick 只转换一次** `factor_map_to_jsval`（原 5 个非止损 kind 各转换一次；硬出口关闭时零转换）；主循环 **借用 tick** 不再逐 tick `ReplayTick::clone()`；未持仓分支不再克隆整个 `PoolToken`（仅 held 分支/FP retry 需要时克隆）。
4. **182 真实窗口实测（新实验行，留行）**：
   - **warm 新实验 `2cc810e9-07eb-4d04-9b0f-bd21398db9e7`**：装载 **68.9s**（首日志→`回放数据就绪`；其中 tick+graduation 段 35.5s）vs 上一轮 warm **239.8s**（**3.48×**；JS 54.4s）；回放 **205.2s**（62 次 flush 合计 **52.1s**）vs 上一轮优化版 full frozen 276.9s（1.35×；flush 112.6s→2.16×）vs 未优化 warm 1167.3s（5.69×；JS 66.4s）。
   - **frozen 新实验 `8d4167e9-35fa-4029-95b4-75fee8f496b1`**：装载 **14.0s**（零 DB，与上一轮 frozen 12.7–22s 同量级）、回放 **206.6s**、flush 合计 **50.9s**。
   - **对拍**：JS 基线 `23460660` vs 新 warm / 新 frozen 诊断均为 `equal=true, diffCount=0`（`ignoredHits=53233`，`tradeSignalRef 216/0`，832 signals / 108 trades / 3364 snapshots / 15079 tokenRows / 15079 tokenStatuses / 52 perToken 全 matched）；warm vs frozen 诊断 `diff=0`；exact `diffCount=53235` 全为 volatile（与上一轮同一集合）；stats 9 键与 metrics 逐位相同；完整性三条 0/0/0；终态 `completed`；版本 `PT333/FP183/SPT8 / 包 v185`。

## 2. 改动清单

| 文件 | 改动 |
|---|---|
| `rust/crates/richer-backtest/src/write_buffer.rs` | Phase 2 每非空表 worker 并发（≤3）；错误注入/日志/统计/阶段屏障保持；Phase 1/3/4 语义不变 |
| `rust/crates/richer-engine/src/abstract/live/adapters/prod/postgrest.rs` | `PostgrestStore` transport 槽拆 `Shared` / `PerRequest`；新增 `new_per_request_transport` / `from_env_concurrent` / `is_per_request_transport`；`send` 按槽分派；`new` / `from_env` / `with_timeout` 行为不变 |
| `rust/crates/richer-cli/src/backtest.rs` | `richer-cli backtest` 生产入口改用 `PostgrestStore::from_env_concurrent`（仅此入口；live/M3/其它 `from_env` 不动） |
| `rust/crates/richer-backtest/src/tick_source.rs` | `TickQueryClient::parallel_clones`（默认 None）；tick chunk 并发加载器 `ChunkLoader`（串/并发共用，语义单源）；`probe_max_id` / `fetch_rows_with_head` 分轮并发（≤5，输入序合并、轮内输入序首错、下轮不派发、`processed_data_points`/`maxTickRows` 与串行一致） |
| `rust/crates/richer-backtest/src/tick_cache/sidecar.rs` | `GraduationSource::parallel_clones`（默认 None） |
| `rust/crates/richer-backtest/src/data_sources.rs` | graduation 批拉取分轮并发（≤5，输入序结果/首错/不派发下轮）；`map_pool` 串行默认路径保留 |
| `rust/crates/richer-backtest/src/engine_load.rs` | `load_wss_ticks` 平台级并发（production clones 下 both 平台并行；共享 `TickCache` 按平台 key 隔离；平台结果按既有 `order` 合并、错误按 `order` 首个返回；串行 fallback 逐字保留） |
| `rust/crates/richer-backtest/src/prod.rs` | `PostgrestBacktestClient` 实现两 trait 的 `parallel_clones`（仅 `is_per_request_transport()` 返回 Some）；TPA `load_token_profiles` 分块并发（≤5，输入序、块序首错） |
| `rust/crates/richer-backtest/src/replay.rs` | `LoopRuntime::hard_exit_hit_chain` + `ReplayEngine::hard_exit_hit_chain_call`（默认委托原逐 kind；链序/回调语义不变）；主循环借用 tick；未持仓分支不克隆 PoolToken；held 分支按需克隆 |
| `rust/crates/richer-backtest/src/backtest_runtime.rs` | `hard_exit_hit_chain` 一次 `factor_map_to_jsval` 复用 5 个非止损 kind；硬出口关闭跳过转换；`hard_exit_hit_with_js` 共享判定实现 |
| 测试（新增/扩展） | `m2_write_buffer.rs` +3；新增 `m2_perf_round2_concurrency.rs`（7）、`m2_perf_round2_write_http.rs`（2）、`richer-engine/tests/m2_perf_round2_http.rs`（2）；`m2_fixtures_parity.rs` 仅对 Phase-2 非 signal INSERT 调用序做并发规范化 |
| 文档 | 本报告 + `README.md` 附录 + `specs/richer-backtest/{tick-cache-writebuffer-stats,backtest-engine}.md` 附录 |

无 `Cargo.toml` / `Cargo.lock` 变更；无新外部 crate；无策略/因子/门层/阈值改动。

## 3. 优化项与语义保持依据

### 3.1 P1 WriteBuffer flush 并发（对照 JS `BacktestWriteBuffer.js`）

JS 语义（`src/trading-engine/backtest/BacktestWriteBuffer.js`）：

- Phase 1：`strategy_signals` INSERT 先完成（`trades.signal_id` FK 依赖），chunk=100 逐批 `_dbCallWithRetry`（瞬断重试 / 确定性错误降级单条 + 长度诊断日志）。
- Phase 2：`trades` / `portfolio_snapshots` / `experiment_tokens` 三者 `Promise.all(insertTasks)` 并发，表内 chunk=500 串行（`_batchInsert`）。
- Phase 3：`_batchSignalUpdates` 有界并发 worker pool（`signalUpdateConcurrency` 默认 8），每条 `updateData` 为累计全量 metadata（幂等），带同款重试。
- Phase 4：`_batchTokenStatusUpdates` 按入队序串行（同 token 多轮迁移保序，且等 token INSERT 完成后）。
- `flush`：`while (_flushChain) await` 串行化 + 同步 swap-then-write；`stats.errors` 恒 `[]`（JS 原样）；空 flush 零调用零日志。

Rust 落地（`write_buffer.rs` / `postgrest.rs`）：

- Phase 2 改为 `std::thread::scope` 每非空表一个线程调用既有 `batch_insert`（chunk/limit/重试/降级/日志逐字复用），计数按表回填；空表/单表不走线程。并发上限 = 表数（≤3），不随批次数放大。
- Phase 1/3/4 与 `flush` 门闩、`take_batch` swap 语义原样保留；Phase 2 join 屏障后才进入 Phase 3/4，所以阶段全序与行内容不变。
- 生产瓶颈确认：`PostgrestStore::send` 原先锁住 `Arc<Mutex<Box<dyn RawHttpTransport>>>`，Phase 3 的 8 worker 线程实际被串行化。新增 `PerRequest` transport 槽（每次请求新建 `SafeCurlTransport`；其状态仅 `timeout_ms` 且请求级 `timeout_ms` 已由请求构造写入）供 backtest 生产入口使用；`Shared` 槽保持原 Mock/共享行为。并发峰值：Phase 2 ≤3，Phase 3 ≤`signalUpdateConcurrency`（8），与 JS 同级。
- `m2_fixtures_parity.rs`：原夹具对 Phase-2 三表 round-robin 交错调用序做了锁定（JS async mock 微任务顺序）；现对连续 Phase-2 非 `strategy_signals` INSERT 段按 `(table, per-table callIndex)` 规范化（与既有 WB-OQ-4 对并发信号更新排序的规范化同类）。**阶段边界（signals INSERT → 其余 INSERT → signal UPDATE → token status UPDATE）、表内批次序、行内容仍严格比对**；`do_flush_phase_order` / `batch_sizes` 等全部通过。

语义等价测试：

- `phase2_tables_concurrent_barrier_order_and_content`：BarrierSink 要求三表首个批次**同时在场**才释放（串行必超时 3s 并记 `timed_out>0`）；断言峰值恰为 3（每表一 worker）、signals/trades/snapshots/tokens 批次尺寸与全量行内容逐行相等、Phase1→Phase2→update→tokenStatus 位置序。
- `phase2_error_isolation_retry_downgrade_and_conflict_swallow`：trades 确定性批错→降级单条定位坏行（1 失败 1 成功）且其它两表并发成功；snapshots 瞬断耗尽→重试 2 次不降级、其它表成功、WARN/ERROR 计数与文案一致；23505 约束错不重试、降级单条全部失败、零重试 sleep。
- `concurrent_flush_gate_drains_all_rows_exactly_once`：4 线程并发 `flush` + 生产者在飞入队（swap-then-write）；总 trades=40 / tokens=20 恰好各写一次、无重复 id、gate 归零、`is_flushing=false`、空尾 flush 零调用。
- `m2_perf_round2_write_http.rs`：真实多连接 loopback + 多线程 HTTP server + `ProdReplaySink` + `PostgrestBacktestClient`（per-request transport）：Phase2 三表 POST 并发峰值 2..3、Phase3 10 条信号更新 PATCH 并发峰值 2..8、Phase4 串行；请求数/路径精确（POST signals/trades/snapshots/tokens 各 1、PATCH signals 10、PATCH tokens 2）；二次空 flush 零请求；零 ERROR。
- 既有 `m2_write_buffer` 11 项、`m2_t7_execution`（buffer off / 直写 / 23505 吞错）、`m2_cli_prod` 直写与 23505 用例全部保持通过。

### 3.2 P1/P2 warm 装载并发（对照 JS `BacktestEngine.js` `_mapPool` / `Promise.all`）

JS 语义：

- `_fetchPlatformTicksRows`：`_mapPool(chunks, 5, loadChunk)`（`_mapPool`：最多 `limit` 在飞、结果按输入序、首个错误后停止派发新任务、等在飞 settle 后抛出首错）；chunk 内 count≤1000 全收，否则单 token keyset 对账或二分递归串行；`guardMaxRows` 行数守卫。
- `_probeIncrementalTickId`：`_mapPool(chunks, 5, probeChunk)`，聚合 max。
- `_loadWssTicks` / `_loadRawTickRows`：`Promise.all(this._platforms.map(...))` 双平台并行；缓存 `getOrFetch` 按平台文件隔离。
- `_loadGraduationEvents`：`_mapPool(batches, 5, fetchGradBatch)`（50/batch、3 次尝试、1000ms 间隔），事件按 `tsMs` 稳定排序。
- `_runLoadPipeline` groupA：`Promise.all([ticks, graduation, TPA preload])`。

Rust 落地：

- `TickQueryClient::parallel_clones(n)` / `GraduationSource::parallel_clones(n)`：默认 `None`（所有既有 fixture/fake 客户端走原串行 `map_pool`，查询序/日志序/错误选择逐字不变）；`PostgrestBacktestClient` 仅在 `PostgrestStore::is_per_request_transport()`（生产 per-request）时返回 `n` 个克隆，避免在共享 Mock transport 上引入线程调度噪声。
- `probe_max_id` / `fetch_rows_with_head`：按轮（≤5，workers 数=min(5,chunks)）`std::thread::scope` 并发；结果按输入序合并；轮内错误按输入序取首个、当前轮在飞全部 join 后返回、不派发下一轮；`ChunkLoader` 与串行 `DbTickSource` 共用同一套 count/keyset/递归/守卫代码（单一真相）；`processed_data_points` 按 chunk 本地累计后按轮加总（含失败 chunk 已成功的叶子，与串行一致）；累计 `maxTickRows` 守卫仍在每轮合并后检查。
- `load_wss_ticks`：双平台并发（仅 clones 可用时；平台任务内部仍走上述 chunk 池）；结果按既有 `order`（platforms 逆序）合并、错误按 `order` 首个；缓存读/写路径不变（每平台独立数据/元数据/delta 文件 + tmp+rename 原子写；frozen 只读零查询）；串行 fallback 保持原代码/日志顺序。
- graduation：按轮并发（≤5），输入序 `trace.batches`/事件合并与排序不变，sidecar 写仍串行在合并后。
- TPA `load_token_profiles`：token 分块（100/块）在 per-request store 下分轮并发（≤5），输入序拼接、块序首错。

语义等价测试（`m2_perf_round2_concurrency.rs` 7 项）：

- `fetch_rows_parallel_cap_order_completeness`：600 tokens/12 chunk，首块人为慢 90ms（完成序≠输入序）；断言行/ token 顺序=输入序、600 行无漏、`processed_data_points=600`、峰值 `1<peak<=5`、12 个 chunk 各恰 1 次。
- `fetch_rows_parallel_error_short_circuit_first_error_and_retry`：chunk0/chunk2 永久失败 → 返回输入序首错 `boom:0x000`（不含 chunk2）、同轮其余 chunk 仍执行、下轮不派发、`processed_data_points=150`（与串行同）、每失败 chunk 3 次尝试/2 次 sleep；fail-once chunk 重试成功 600 行、总调用 13、sleep=[1000]。
- `probe_max_id_parallel_cap_errors_retry`：峰值 1..5、6 chunk；永久失败 3 次/下轮不派发/首错；fail-once 恢复。
- `graduation_batches_parallel_order_cap_error_and_retry`：300 地址/6 批；峰值 1..5、`trace.batches` batch_index/地址/行序按输入；永久失败仅当前轮 5 批、首错、批 5 不派发、4 次 sleep；fail-once 重试 7 调用/全部 300 事件。
- `load_wss_ticks_platforms_run_concurrently_and_merge_deterministically`：双平台 300 tokens，`peak > 5` 且 `<=10`（单平台池 5 + 双平台并行）、每平台 6 chunk/1 head、合并 600 tick 按链序（fourmeme 300 后 flap 300）、pdp=600；单平台连续错误在 join 后传播且消息一致。
- `warm_cache_stale_fresh_frozen_parallel_consistency`：同一临时缓存跑 miss→stale（+10 行）→fresh→frozen：miss 120 行/峰值 1..5；stale 130 行/pdp=10/3 chunk 拉取/峰值 1..5；fresh 零 count 拉取、3 次 probe、pdp=130；frozen 零 DB 调用、130 行（验证侧车原子写与只读校验）。
- `prod_backtest_client_parallel_clones_only_for_per_request_store`：Shared store 两 trait 返回 None；per-request store 返回恰 n 个克隆。

真实 HTTP 并发（`richer-engine/tests/m2_perf_round2_http.rs` 2 项）：

- `per_request_transport_runs_concurrent_http_shared_transport_serializes`：多线程 loopback 每请求 sleep 120ms，4 并发请求：per-request 峰值 ≥2（且 ≤4）总请求 4；shared 峰值恒 1（Mutex 串行）。
- `from_env_concurrent_is_per_request_and_concurrent`：`from_env_concurrent` 标记 per-request，3 并发峰值 2..3。
- `m2_perf_round2_write_http.rs::prod_tpa_profile_chunks_fetch_concurrently_in_input_order`：520 tokens/6 块，GET 峰值 2..5、6 请求、每块首 token 都在请求中、URL 形状保留。

### 3.3 P2 held / lookup / tick clone（语义保持）

- `BacktestRuntime::hard_exit_hit_chain`：每个 held tick 只做一次 `factor_map_to_jsval(factors)`，同一 JsVal 依次喂 `first_block_hit` / `no_buy` / `slam_no_cover` / `post_fill_wash` / `post_fill_rt_wave`；`StopLoss` 仍走 `FactorMap` 直读（与原实现一致）；`sell_hard_exits_enabled=false` 时完全跳过转换（原逻辑各 kind 内首行即返回 None，判定结果不变）。单独调用 `hard_exit_hit(kind,…)` 保持兼容（单 kind 仍自行转换）。`LoopHooks` 路径（无 runtime 的测试 hook）与 `LoopRuntime` 默认实现继续逐 kind 调用，顺序 firstBlock→noBuy→slam→wash→rtWave→stopLoss 不变。
- `replay.rs` 主循环：`let tick = &ticks_snapshot[i]`（原 `clone()` 每 tick 复制 16 个字段/多段 String，330k 次）；仅借用不可变 tick，所有消费点本就只读。
- `replay.rs` 未持仓分支：用借用的 `status == "bought"` 判 held，不再每 tick `get_pool_token(...).cloned()`（含 `raw_api_data`/`strategy_executions` 等重字段）；held 分支在确认进入后克隆一次 `PoolToken`；FP retry 仅在 `fp_retry_due` 命中时克隆。分支条件等价性：原 `held_tick || …` 与 else-if `!buying && token.status != "bought"` 在已知 token 存在/held 定义下可化简为 `!buying`（held 且 buying 时前两分支均不进）。
- 以上均为纯等价重排/借用，不改任何因子/门层/策略/精度；由既有 `m2_t4_replay` / `m2_t5_buy_path` / `m2_t5_t7_row_fixtures` / `m2_t9_*` 与 182 全窗诊断 `diff=0` 锁定。

## 4. 测试、警告、静态扫描

- `cargo test --offline -p richer-backtest -p richer-engine -p richer-cli`：**105 个测试二进制 / 973 passed / 0 failed / 2 ignored**（exit 0；含新增/扩展用例；2 ignored 为既有 bench）。
- 新增/扩展用例：`m2_write_buffer` 14（+3）、`m2_perf_round2_concurrency` 7、`m2_perf_round2_write_http` 2、`m2_perf_round2_http` 2；核心相关套件全绿：`m2_fixtures_parity`、`m2_t2_t4_fixtures`、`m2_t3_pipeline`、`m2_t4_replay`、`m2_t5_buy_path`、`m2_t5_t7_row_fixtures`、`m2_t7_execution`、`m2_t9_fixtures`、`m2_t9_gate_replay_fixtures`、`m2_t9_idscript_fixtures`、`m2_tick_cache`、`m2_qa_b1_b5`、`m2_qa_fixes`、`m2_qa_probes`、`m2_cli_prod`（22）等。
- `RUSTFLAGS="-D warnings" cargo check --offline --tests -p richer-backtest -p richer-engine -p richer-cli`：**0 warning**（exit 0）。
- 生产 diff 静态扫描（`git diff 2eefce26..7253904cc -- 'rust/crates/*/src/**'` 新增行）：无 `.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `unsafe` / `SystemTime` / `Date.now` / `.round()`；无 `Cargo.toml`/`Cargo.lock` 变更；无新增 crate。
- `git diff --check` 干净。

### 4.1 Tamper 反证（临时改坏生产码 → 目标测试必须红灯 → 逐字节还原校验 sha256）

| # | 临时篡改 | 目标测试 | 结果（exit 101）与断言 |
|---|---|---|---|
| M1 | `write_buffer.rs` Phase2 强制走串行分支（`active.len() <= 99`） | `m2_write_buffer::phase2_tables_concurrent_barrier_order_and_content` | FAIL：`phase-2 tables must reach barrier concurrently`（3s barrier 超时） |
| M2 | `tick_source.rs` fetch 并发池上限放开为全部 chunk（workers/limit=queries.len） | `m2_perf_round2_concurrency::fetch_rows_parallel_cap_order_completeness` | FAIL：峰值超 `LOAD_POOL_CONCURRENCY=5` 断言 |
| M3 | `tick_source.rs` fetch 合并改完成序（`round_results.into_iter().rev()`） | 同上 | FAIL：`input-order merge (chunk order then row order)` |
| M4 | `tick_source.rs` 并行合并每 chunk 截断到 1 行（漏行） | 同上 | FAIL：行数 600 断言 |
| M5 | `tick_source.rs` fetch 并行路径强制回落串行（`parallel_clones` 忽略） | 同上 | FAIL：`peak > 1` 并发断言 |
| M6 | `engine_load.rs` 平台级 `parallel_clones` 置空（双平台串行） | `load_wss_ticks_platforms_run_concurrently_and_merge_deterministically` | FAIL：`peak > LOAD_POOL_CONCURRENCY` 断言 |
| M7 | `data_sources.rs` graduation `parallel_clones` 置空 | `graduation_batches_parallel_order_cap_error_and_retry` | FAIL：`peak > 1` 断言 |
| M8 | `postgrest.rs` `new_per_request_transport` 改为共享 Mutex transport | `m2_perf_round2_http::from_env_concurrent_is_per_request_and_concurrent` | FAIL：`store.is_per_request_transport()` 断言（且并发峰值断言随之不能成立） |

全部 8 项被对应测试捕获，还原后 sha256 与基线一致；修复后全套测试重新全绿。

## 5. 182 真实窗口基准（2026-12-25 UTC）

- 窗口：`2026-12-23T00:00:00Z ~ 2026-12-24T04:40:00Z`（28.67h；17,298 tokens / 330,590 ticks / 131,882 blocks / 50 graduation；`backtest.signalGateReal=true`；点位类型激活 11 个继承基底；策略包 `trading-standard-v1 v185`）。
- 182 隔离工作树：`/home/ubuntu/richer-js-m2perf2`（detached `2eefce26` + 本地提交补丁，二进制版本横幅 `PT333/CF1/FP183/AF3/BPF3/SPT8`）；`CARGO_TARGET_DIR=/home/ubuntu/richer-js-m2parity-target-perf2`（release 构建 3m08s 冷 target，二进制 18,333,104 bytes）；`node_modules` 符号链接主树、`config/.env` 0600 副本、窗口缓存 43MB 复制自上一轮隔离工作树；主树 HEAD `3edb9f6e` 未动；启动前/后 DB `backtest running/initializing = []`；未跑 live。
- 新建实验行（**均 completed 留行**）：
  - warm：`2cc810e9-07eb-4d04-9b0f-bd21398db9e7`（`m2perf2-rust-warm-20261225T035842Z`，正常缓存模式 `--force`）
  - frozen：`8d4167e9-35fa-4029-95b4-75fee8f496b1`（`m2perf2-rust-frozen-20261225T035842Z`，`BACKTEST_TICK_CACHE_FROZEN=1`）
- 对照：JS 基线 `23460660-e661-40e8-ba1a-1bf57357c3de`（不重跑，复用上一轮导出日志 `m2parity-js-run.out` 重新导出 JSON）；上一轮 Rust 优化版 full frozen `ce55df11`（报告 276.9s，含 R2PROF 临时计时）、上一轮 warm `45a54c75`（报告 239.8s 装载 / 1167.3s 回放）。

### 5.1 时间线（日志实测）

| 运行 | 实验 | 装载（首日志→就绪） | 回放 (`回放完成`) | flush 合计/次数/均/最大 | 终态/统计 |
|---|---|---|---|---|---|
| JS 基线 `23460660`（上一轮） | Node | 54.4s | 66.432s | 32.2s / 62 | completed；52 票 63.5% +2.5705 |
| Rust 上一轮 warm `45a54c75` | `4bf7023ec` 原 main | 239.8s | 1,167.307s | 108.8–115.0s / 62 | completed |
| Rust 上一轮 full frozen `ce55df11` | 优化版（报告） | 12.7–20.5s | 276.940s（含 R2PROF） | 112.4–112.6s / 62 | completed |
| **本轮 warm `2cc810e9`** | `2eefce26`+patch | **68.877s**（首 03:58:50.997 → 就绪 03:59:59.874） | **205.192s**（04:00:01.627→04:03:26.819） | **52.119s / 62 / 840.6ms / 1538ms** | completed；52 票 63.5% +2.5705 (+24.72%) |
| **本轮 frozen `8d4167e9`** | 同上 | **13.965s**（04:04:10.626→04:04:24.591） | **206.591s**（04:04:26.176→04:07:52.767） | **50.936s / 62 / 821.5ms / 1470ms** | completed；同上 |

warm 装载内部分段（日志锚）：首日志 03:58:50.997 → 窗口 token 集 03:58:52.286（fourmeme 3626 票 / flap 13672 票）→ 名册/preFilter 03:59:06.795 → 双平台 head 锚 03:59:24.349 / 03:59:28.718 → fourmeme stale 完成 03:59:40.224（增量 8 行）→ flap stale 完成 03:59:43.329（增量 240 行）→ graduation 完成 03:59:59.873 → 就绪 03:59:59.874（tick+graduation 段共 35.5s，旧实现单此段即 ~208s）。warm 与 frozen 均 330,590 tick / 131,882 块；warm 缓存侧车已含 2026-12-25 新行但窗口过滤后结果与 frozen 完全一致（见 §5.2）。

- 完整性三条：warm/frozen 均 `[ERROR]=0`、`落库失败=0`、`因子门异常=0`。
- 日志一致性指标：信号 692/108、交易 108（成功 108 失败 0）、debounceFired=229267、preFilterSkipped=23581、faPruned=16185 与 JS 基线逐位相同；终态信号/交易/快照/token 行数 832/108/3364/15079 全同。

### 5.2 对拍（`scripts/rust-parity/compare.cjs --module backtest`）

| 对拍 | exact（无 ignore） | 诊断（`--ignore-volatile` + snapshots.created_at + tokenRows.id/created_at/updated_at） | 行匹配 | 关系 |
|---|---|---|---|---|
| JS `23460660` vs 本轮 warm `2cc810e9` | `equal=false, diffCount=53235`（全 volatile：id 19383 / created_at 18443 / updated_at 15079 / executed_at 108 / metadata.signalId 108 / signal_id 108 / calculatedAt 2 / stopped_at 1 / observation 3） | **`equal=true, diffCount=0`**（`ignoredHits=53233`） | signals 832/832、trades 108/108、snapshots 3364/3364、tokenRows 15079/15079、tokenStatuses 15079/15079、perToken 52/52、experimentsWrites 1/1，missing=0 extra=0 | `tradeSignalRef checked=216, diffs=0` |
| JS `23460660` vs 本轮 frozen `8d4167e9` | 同上（53235 volatile） | **`equal=true, diffCount=0`**（53233） | 全 matched | 216/0 |
| 本轮 frozen vs 本轮 warm | 53235 volatile | **`equal=true, diffCount=0`**（53233） | 全 matched | 216/0 |

stats 9 键（除 `calculatedAt`）与 metrics 与 JS 逐位相同；`experimentStats` 数值同（winRate 63.4615…、bnbChange 2.57054…、totalReturn 24.7167…、52 票 18 亏 33 盈）。

## 6. 残余热点 / 未做 / 诚实边界

1. **未闭合 P1/P2 热点（留档）**：
   - `eval_buy_path`（上一轮 56.8s / 12,816 次；2,303 次 BuyEval 命中后全量 490 键 `build_factor_map` + `adapter_for_frame` + `factor_results_to_jsval` + 门层/pointType/metadata）：本轮未动（改它需细分 step4–16 并逐键锁定门层输入；风险中）。
   - `FA::process_tick`（上一轮 27.0s / 330,590 tick；热环 `serde_json::Value::Object` / activity 段解析）：本轮未动（FA 因子表/快照 parity 敏感；需 T4 全量 + 窗口对拍；风险中高）。
   - 周期 flush 仍**同步**阻塞主循环（JS P4c 为 fire-and-forget Promise；本轮只做 flush 内并发，未移到后台线程——需保护 `stop()` 后 buffered snapshot 不再被任意 flush 消费、错误回传与关停屏障；留档）。
   - `_runLoadPipeline` groupA：ticks / graduation / TPA preload 在 Rust 仍顺序（各自内部已并发；JS `Promise.all(groupA)` 可再重叠 ~5–7s；需给 trait 加 Send 或端口重构）。
   - PostgrestStore per-request 仍每请求起一个 `curl` 子进程（无 keep-alive；JS undici 复用连接）——这是相对 JS flush 32.2s 仍 52.1s 的主要残余；受“无新增外部 crate（无 libcurl/tokio）”约束。
   - P3：release profile 无 LTO/codegen-units 调整；`adapter_for_frame` 每 fire 108 key String 克隆；`factor_results_to_jsval` 全表转换；`check_loaded` 单测覆盖。
2. **基准诚实边界**：
   - 182 基准仅单代表窗口（2026-12-23~24），w1~w4/金狗、TPA active、M1-T4+M3+M5 端到端未在本轮重跑；不构成完整 M2-T9/Gate 2。
   - 上一轮对照数（239.8s 装载 / 1167.3s 回放 / 276.9s 优化版 frozen / flush 112.6s）取自 `m2-182-parity-rerun-b1-closed.md`，**本轮未重跑旧二进制 A/B**；本轮新实验与 JS 基线（已有实验导出）逐键对拍 diff=0 为直接证据。上一轮 warm 装载 239.8s 来自未含本轮优化的二进制作基准；本轮 warm 68.9s 与 frozen 14.0s 为同机同窗新实验。
   - warm 缓存目录复制自上一轮（43MB），本轮 warm 写回新增 delta（flap 240 行 / fourmeme 8 行，block_time 2026-12-25，窗口过滤后不参与回放），frozen 读同一缓存校验通过且诊断与 warm diff=0。
   - exact=0 仍受未注入随机 UUID/墙钟限制（53,235 volatile，含 observation 计时）；本轮未改 IdKind/Clock 注入。
   - 182 清理：已删除本轮隔离 worktree、target（约 1–2GB）、`/home/ubuntu/m2perf2-out` 大 JSON、patch 与 build log；主树 HEAD `3edb9f6e` 未动；实验行 `2cc810e9` / `8d4167e9` kept completed；未启动 web server / live / 未删任何实验行。

## 7. 复现命令（182，隔离）

```bash
# 隔离工作树（detached base + 补丁）
git -C /home/ubuntu/richer-js worktree add --detach /home/ubuntu/richer-js-m2perf2 2eefce26e78d1a79c4e83c11b718946478a51952
cd /home/ubuntu/richer-js-m2perf2
git apply /path/to/m2perf2.patch
cp /home/ubuntu/richer-js/config/.env config/.env && chmod 600 config/.env
ln -s /home/ubuntu/richer-js/node_modules node_modules
mkdir -p data/tick-cache/backtest
cp -a /home/ubuntu/richer-js-m2parity-rerun/data/tick-cache/backtest/win-20261223t000000000z_20261224t044000000z data/tick-cache/backtest/
source ~/.cargo/env
CARGO_TARGET_DIR=/home/ubuntu/richer-js-m2parity-target-perf2 \
  cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli
# 克隆（只建行；配置/窗口/策略包/激活表与基底一致）
node scripts/clone-experiment.cjs --src e4b81b8c-aab0-49eb-9e9f-ddcac101e019 --name m2perf2-rust-warm-<ts>
node scripts/clone-experiment.cjs --src e4b81b8c-aab0-49eb-9e9f-ddcac101e019 --name m2perf2-rust-frozen-<ts>
# 运行（启动前 DB 无 running/initializing backtest）
env TZ=UTC <bin> backtest -e <warmId> --force > logs/m2perf2-rust-warm.out 2>&1
env TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1 <bin> backtest -e <frozenId> --force > logs/m2perf2-rust-frozen.out 2>&1
# 导出 + 诊断/精确对拍
node scripts/rust-parity/export-backtest-parity.cjs --exp <id> --log logs/<run>.out --out <out>.json
node scripts/rust-parity/compare.cjs --module backtest --js js-warm.json --rust rust-warm.json \
  --ignore-volatile --ignore '$.snapshots[*].created_at' --ignore '$.tokenRows[*].id' \
  --ignore '$.tokenRows[*].created_at' --ignore '$.tokenRows[*].updated_at' --max-diffs 100 --json
```
