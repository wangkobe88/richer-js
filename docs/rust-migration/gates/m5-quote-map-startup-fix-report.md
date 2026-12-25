# M5 B1 修复报告：flap QuoteSet 启动映射异步流式加载（live canary 前置阻断）

- 分支：`fix/m5-quote-map-startup`（worktree `/private/tmp/rm-quotemap-fix`，基于 main `1204f1e0a`；代码提交 `7a4b7e010`，报告/注记随分支后续提交；未改 main、未 push、未碰 Desktop 仓库）
- 2026-12-25
- 范围：仅修复 `m5-prod-shadow-run-report.md` 的 **B1**（启动期同步 quote-map 全表加载阻塞主循环 ~5.5–6min / RSS 峰值 7.14GB / 恢复后断流守护误触发强制重连 / 启动窗 token 丢失）。不改策略/门控/阈值/JS 语义，不改 QA 原文、不改 divergence 既有项，不标任何 Gate 完成；未开始真实 live canary。

## 1. 结论

- **根因不是“未过滤全表扫描 wss_events”**：Rust 与 JS 的查询形状本来就一致——`kind=eq.token_quote_set`、`platform=eq.flap`、`select=id,payload`、`gt(id)` keyset、`order=id.asc`、`limit=1000`。182 上 **3,829,691 行本身就是 `token_quote_set` 行**（本次复测 3,829,980 行，非 BNB 计价 705,163 个）。按 JS 语义（spec §5.6 / Q9）必须保留全历史终态映射（无时间窗/无 kind 过滤变更），不能靠丢弃历史行降行数。
- 真正的根因有两条：① **内存**：`load_quote_map_from_db` 把所有页的 `serde_json::Value` 行累计进 `Vec<Value>` 再构造第二份 `Vec<(String,String,f64,f64)>` 排序，7GB 峰值主要来自这两份全量行数据；② **阻塞**：该加载在 flap collector 订阅确认 `on_ws_frame` 内被同步调用，而 `on_ws_frame` 在 `CollectorRuntime::pump` → `RealRunLoop::pump_host` 主循环中执行，阻塞了双平台 WSS 帧 pump 和全部引擎定时器 ~5.5–6min；恢复后下一次循环先触发到期定时器（`wssDownGuard`，60s 间隔）再 `pump_host`，此时 fourmeme collector `last_message_at` 仍停在启动 ack（已过 5.5min > `downGuardSelfHealMs` 5min），于是 `force_reconnect` 关闭连接，`ThreadedWsTransport::connect` 递增 generation 并 `events.clear()` 丢掉旧 generation 的缓冲帧；重连不重跑 token_create/quote 回填（`token_create_backfilled` / `quote_backfilled` 已 true），且 token_create 回填只把事件 enqueue 到 `wss_events`（不注册引擎 tokenPool/FA），DB 去重还会被 live 已写行命中而跳过 → 启动窗帧一旦被清即永久丢 token。
- 修复后：**生产 `SupabaseDbClient` 走 16 路后台 keyset 分片流式加载**（每 worker 只保留每 token 终态 `HashMap`，raw 行逐页丢弃；collector `pump_ws` 每次最多 drain 16 批、非阻塞应用 + 结算）；**legacy 同步路径保留**给 fixture/测试/无流式能力 DB（且改为逐页 compact 解析，不再持有 `Vec<Value>`）；语义（终态、覆盖顺序、零地址压制、水位、统计、回放窗、pending 暂存/重放、失败退避）逐键等价。
- 本地：新增 8 个零 DB/loopback 测试 + tamper A–D；请求的 3 个 crate 全量测试 **966 passed / 0 failed / 0 ignored**；`RUSTFLAGS="-D warnings"` check **0 警告**；改动生产代码无 `unwrap/expect/panic/unsafe/SystemTime/.round()`；无新 crate（Cargo.toml/Cargo.lock 未改）。
- 182 复测（virtual 影子实验复用 `f7a1b16d`，5min，live `a000d92c` 全程未触碰）：启动流式加载 **约 2m15s–2m51s 完成**（首轮 5.5–6min；非阻塞期间 WSS/定时器持续运行），观测 RSS 峰值约 **0.88GB**（870–884MB 采样；首轮 7,141MB），**强制重连 0、ERROR 0、落库失败 0、因子门异常 0**；加载期间暂存 801 条 flap 事件并全部重放（换算 268）；窗口内 shadow token 49（flap 42 / fourmeme 7），live 54（flap 47 / fourmeme 7），共同 49、shadow 独有 0；live 独有 5 个 flap 均创建于 06:12:36–42Z（早于影子首个 token 06:12:45Z / `started_at` 06:12:42.206Z 的订阅前窗口），**fourmeme 7/7 全部命中、订阅后（含 quote 加载期间）零漏收**；窗口 `wss_events token_create` 计数 103 = live 54 + shadow 49，无重复/无缺行。
- 残余：首轮全历史扫描仍需 ~2.5min 墙钟（3.83M 行 / PostgREST max-rows 1000 + 每请求 curl/TLS 开销；期间 flap 交易暂存后重放）；本轮未做本地快照缓存/DB 视图/RPC 等进一步加速。建议 live canary 前先跑一次 dry/shadow 预热或接受首轮 ~2.5min 的 flap 暂存窗，并在 canary 中按本报告指标验收。

## 2. 根因审计（逐项对照 JS）

### 2.1 查询形状与 JS 对照

| 项 | JS `src/collectors/flap-ankr-ws-collector.js` `_loadQuoteMapFromDb` | Rust（修复前）`collector.rs::load_quote_map_from_db` |
|---|---|---|
| 表/过滤 | `from('wss_events').eq('kind','token_quote_set').eq('platform','flap')` | 同（`SelectQuery` Eq kind/platform） |
| 列投影 | `select('id, payload')` | 同（`["id","payload"]`） |
| 分页 | `.gt('id', afterId).order('id',{ascending:true}).limit(1000)` keyset | 同（`after_id=0` 起，`order id asc`，`limit 1000`） |
| 行保留 | `rows.push(...page)` 全量累计 | `rows.extend(page)` 全量累计 |
| 解析/过滤 | `payload.token && payload.quoteToken && Number.isFinite(blockNumber) && Number.isFinite(logIndex)`；`lowerAddr` | 同（`truthy` + JSON number finite；`js_string_of(...).to_lowercase()`） |
| 排序/覆盖 | 全量按 `(blockNumber, logIndex)` 升序稳定排序；逐条 `_applyQuoteSet`：`(bn,li)` 严格单调才应用；零地址也参与排序并 `delete` 非 BNB 映射但写 `_quoteSetBlocks` | 同（`sorted.sort_by` 稳定；`apply_quote_set` 同判据；零地址 `shift_remove` 且保留 block） |
| 水位/统计 | `quoteSetPersistLoaded=sorted.length`；`watermark=sorted.at(-1).blockNumber` | 同 |
| 空/非法 | 无任何 DB 行 → 返回 null（无 load 日志）；有行但全非法 → 记 0 条 + 水位 null | 同 |
| 回放窗 | 水位存在：`max(0, wm-100)` 增量到 `getBlockNumber()`；空库：`toBlock - ceil(fullBackfillMinutes*80)` 全量窗；回放日志不落库 | 同 |
| 阻塞性 | JS `async`（N 次 `await select` 让出事件循环，不阻塞 WSS/timer） | **同步 loop 在 `on_ws_frame` 内执行 → 阻塞整个主循环** |

3.8M 行全部是合法/近合法的 `token_quote_set` 存量（每 flap 代币约 1 条 QuoteSet；其中 BNB 计价 ~81%，非 BNB 705k）。182 实测 PostgREST 单页上限 =1000（请求 3000 只回 1000），顺序 3829 页 ≈ 8 req/s → ~5.5–6min。因此降低行数只有改语义（时间窗/丢弃历史）一条路，Q9 明确不允许；修复方向应是**流式压缩内存 + 并行化/非阻塞**。

### 2.2 内存峰值

修复前一次加载同时持有：`rows: Vec<Value>`（3.83M × 含完整 payload JSON 的 serde_json::Value）+ `sorted: Vec<(String,String,f64,f64)>`（再复制 token/quote 字符串）+ 最终 `IndexMap` 映射（3.8M quote_set_blocks + 705k 非 BNB）。7,141MB 峰值主要由前两项产生。另 `quote_set_blocks` 3.8M 条目为 JS 等价语义所必需（单调去重/终态零地址压制，测试 `fl_quote_backfill_db_load_sort_watermark_and_chunks` 锁定），修复后保留该持久映射。

### 2.3 启动阻塞 → 断流误重连 → 启动窗丢 token 链路

1. `RealRunLoop::run` 每轮顺序：`pop_due` 触发所有到期定时器 → `engine.pump_host()` → `sleep(50ms)`（`richer-cli/src/engine.rs`）。
2. flap 订阅确认 `id=2` 在 `pump_host` → `CollectorRuntime::pump` → `c.pump_ws` → `on_ws_frame` → `dispatch_frame` 内同步调用 `schedule_quote_backfill(0)` → `backfill_quote_sets` → `load_quote_map_from_db()`，阻塞 ~5.5–6min；期间双 collector 均不 pump、`last_message_at` 不更新、WSS reader 线程把帧堆在无界 `EventQueue`。
3. 阻塞结束回到主循环后，下一轮先 `pop_due`：`wssDownGuard`（60s 周期）检查 fourmeme collector：`last_message_at` 仍是启动 ack 时刻（约 5.5min 前；`==`/`NaN` 才回退 startTime），`silent >= downGuardSelfHealMs`（缺省 300000ms）→ `force_reconnect`（日志「强制重连（断流守护触发）」）。
4. `force_reconnect` → `schedule_reconnect` 关闭旧 socket 并 2s 后 `connect`；`ThreadedWsTransport::connect` 把 `generation` +1 并 `events.clear()`，旧连接已缓冲但尚未被 pump 的帧被丢弃；重连后订阅 ack 因 `quote_backfilled` / `token_create_backfilled` 已置 true 不再触发回填；token_create 回填（BF）只做 `onBackfillTokenCreate` → enqueue `wss_events`，不注册引擎 tokenPool/FA，且 DB 去重按全局 `wss_events` 已有 `token_create` 行（live 已写）跳过 → 被清掉的启动窗 token 无法靠回填补回。
5. 首轮报告 6 个 fourmeme 新币（05:40:24–05:46:18Z）落在阻塞/重连窗口内，影子 `wss_events` 仅 live 单行，即此链路。

## 3. 修复实现

### 3.1 查询/内存优化（语义等价）

- 新增 `rust/crates/richer-collector/src/quote_map.rs`：`QuoteMapEntry`、`QuoteMapStreamMsg`、`QuoteMapStreamHandle`、`parse_quote_set_row`（与 legacy 逐字段同判据：payload 必须对象、token/quote JS truthy、blockNumber/logIndex 必须 JSON number 且 finite、`js_string_of` 转小写）。
- `supabase`/生产 `SupabaseDbClient::spawn_quote_map_stream(workers)`（`adapters.rs`）：
  - 控制器线程先发 1 次 `select=id&kind=eq.token_quote_set&platform=eq.flap&order=id.desc&limit=1` 取 max id（空库直接安静结束，与 legacy 空库语义一致：无 load 日志、水位 null、走全量窗）。
  - `(0, max_id]` 切 `workers`（缺省 16，上限 64）个互不重叠 id 区间；每 worker 独立 `PostgrestClient`+`SafeCurlTransport`，keyset 分页：`select=id,payload&kind=eq.token_quote_set&platform=eq.flap&id=gt.{after}&order=id.asc&limit=1000`，跨区间边界页只处理 `id<=hi` 的行（不重复计入 raw/valid）。
  - 每 worker 用 `HashMap<token, BestQuote>` 只保留本区间每 token 最大 `(blockNumber, logIndex)` 终态（同键保持首见=最小 id；零地址存 `None` 省内存），raw/valid 计数与最大水位实时累计，**不保留行数组/Value**；扫描完把终态按 1024 条分块发 `Entries`，再发 `Summary{raw_rows,valid_rows,max_block}`；有界 channel cap=32 提供背压。
  - 最终每 token 值 = 全区间最大 `(blockNumber,logIndex)`，零地址行计入 `quote_set_blocks` 并从 `non_bnb_quote_tokens` 移除；`valid_rows` 计入重复合法行（与 legacy `sorted.length` 一致）；水位=最大合法 blockNumber。`Entries` 到达顺序不影响终态（`apply_quote_set` 单调 max；链上重复事件同键同 quote）。
  - 失败（max id 查询 / 任一页 / 手动错误）发 `Error(message)`；worker 分页停滞/乱序/缺 id 显式报错 fail-loud（不会静默截断）。
- `collector.rs::load_quote_map_from_db`（legacy 同步路径，保留给 fixture / 任意未实现流式的 `DbClient` / `UnavailableDb`）：仍用原查询/排序/应用顺序，但改为**逐页解析成 compact 行（token+quote+bn+li）后立即丢弃 `Value` 页**，排序仍为稳定 `(bn,li)`（fixture 1005 行混序的 map 插入顺序保持逐位一致），日志/统计/返回值不变；峰值不再有 `Vec<Value>` 与重复 JSON。

### 3.2 非阻塞启动与断流守护

- `sinks.rs` `DbClient` 增加可选方法 `start_quote_map_stream(&mut self, workers) -> Option<QuoteMapStreamHandle>`（默认 `None` 保持同步路径）；`SupabaseDbClient` 实现流式；`collector_host::SharedDbClient` 转发（生产引擎经 SharedDbClient 包装也能用流式）。
- `collector.rs::schedule_quote_backfill`：flap 且 DB 未加载时先尝试启动流式 handle；成功则记录 `quote_map_stream` 并**立即返回**（不再在 ack 回调里同步扫表）；未实现流式时走原同步 `backfill_quote_sets`（fixture/小库逐字不变）。
- `Collector::pump_ws` 首尾各调用一次 `poll_quote_map_stream`：每次最多处理 8 条消息（×2 次 =16 批；Entries 最多 1024 条/批），逐条 `apply_quote_set`；不阻塞、不一次排空。
- 流正常断开（所有 worker sender drop + 缓冲耗尽）：置 `quote_map_db_loaded=true` / 水位 / `stats.quote_set_persist_loaded`；raw>0 时打原版日志 `QuoteSet 持久映射加载: N 条 → 非BNB计价=... 水位=...`；随后调用 `settle_quote_backfill` 运行与 legacy 完全相同的 replay（`quote_backfill_block_number`、`from=max(0,wm-100)`、`fetch_quote_set_logs`、`apply_quote_set_logs`、原版回放日志、`flush_pending_during_backfill`）。
- 错误：流错误包装为 `QuoteSet 持久映射加载失败: ...`，与回放错误走同一 `handle_quote_backfill_error`（30s→60s→…→300s 退避、`quote_retry` timer、`quote_backfill_settled=false`、`pending_during_backfill` 原样保留不丢）。若 DB 映射已成功加载后仅 replay 失败，重试直接重跑 `settle_quote_backfill`（不重扫 3.8M 行）。
- `stop()` 清掉 `quote_map_stream`（worker 发送失败自行退出）；既有「停止时 QuoteSet 回放未完成，丢弃暂存事件 N 条」语义不变。
- 因主循环不再被阻塞：`pump_ws` 每轮持续处理 WSS 帧并更新 `last_message_at`（新块 ~0.45s 一个），`wssDownGuard` 不再误判；`EventQueue` 不再积压/被 generation clear 丢帧；启动窗 token 正常入池/入 FA；暂存 flap 事件在流式结算后按原序重放。
- 每次流式启动新增 1 条生产日志 `QuoteSet 持久映射加载(异步流式): workers=16 页大小=1000`（仅流式路径；同步 fixture 路径不出现，fixture 逐位不变）。

## 4. 语义等价证据（keys/values/watermark/stats 逐键）

- 同步 legacy 路径：`collector_units` 30 项 + `collector_fixture_replay` 4 项 + `m4_collector_fixture_replay` 2 项全绿（含 `fl_replay_db_load_paginated` 1005 行混序/分页/零址/非法/水位与 map 条目顺序、`fl_quote_backfill_db_load_sort_watermark_and_chunks`、失败退避/暂存/停止丢弃）。
- 流式路径 `quote_map_stream_units` 等价矩阵测试覆盖：
  - 多 token/多 quote；跨 worker 乱序到达；同 token 非零→零→旧非零晚到（单调拒绝，终态仍 absent，block 为最新）；
  - 重复合法行计数（valid=6 raw=8）、非法行（缺 quoteToken / blockNumber 非数字）跳过且 raw 计数；
  - token/quote 大写转小写；`quoteSetBlocks` 每 token 最大 `(bn,li)`；`nonBnbQuoteTokens` 与 legacy BTreeMap 逐键相同；非Bnb 无多余 token；
  - 水位=max 合法 blockNumber；`quoteSetPersistLoaded`=合法行数；load/replay 日志文本；replay from=w-100（clamp 0）/空库全量窗；空 DB 无 load 日志；
  - DB 错误保留 pending、30s 重试起新流（不回落同步扫表）；成功加载后 replay 失败走 settle 重试。
- **已知非语义差异（已留档）**：大表流式路径 `non_bnb_quote_tokens` / `quote_set_blocks` 的 `IndexMap` 插入顺序不再按全局 `(bn,li)` 首次出现顺序（按 worker/到达序），查找/终态/block 值逐键一致；生产代码不依赖该迭代顺序（仅测试快照/序列化），legacy 同步路径与全部 fixture 保持原顺序。若未来需顺序也一致可再收敛。

## 5. 测试与验证

### 5.1 新测试（`rust/crates/richer-collector/tests/quote_map_stream_units.rs`，8 项）

1. `stream_start_is_nonblocking_drains_frames_and_preserves_startup_tokens`：ack 启动流后立即返回（无同步 select）；流进行中令牌创建帧立即可见（callback/stats），未知 quote 交易暂存；推进时钟 4min 后新块帧刷新 `last_message_at`（断流守护看门值 fresh，无强制重连日志）；首批 Entries 生效；Summary+断开后加载/回放/暂存 801→重放，校验日志/水位/from/to。
2. `stream_error_schedules_retry_keeps_pending_and_retry_starts_new_stream`：错误保留 pending、无同步回落、30s 后新流启动并结算。
3. `stream_final_state_equivalence_matrix_matches_legacy_loader`：上述等价矩阵。
4. `empty_stream_matches_legacy_empty_db_full_window`：空流 vs 空 DB 全量窗逐项一致。
5. `stream_drain_is_bounded_per_pump_call`：预置 20 批，单次 `pump_ws` 仅消耗 ≤16 批（流仍 active），二次排空。
6. `loopback_stream_query_shape_compaction_and_semantic_equivalence`：loopback fake PostgREST（2300 行 40 token + 200 无关 kind 行，页面 1000，workers=4）：每请求都带 `kind=eq.token_quote_set&platform=eq.flap`、`select=id`（max id，limit=1, order=id.desc）或 `select=id,payload`（limit=1000, id=gt.*, order=id.asc）、绝无 `select=*`；只读到 2300 条 quote_set（排除 200 无关行）；entries ≤ 40×4=160（远小于 2300 行，证明按 token 压缩）；终态/水位/valid 与期望完全一致；请求总数 ≤12。
7. `loopback_stream_empty_db_and_error_mapping`：空库流无 entries/summary；503 `{"message":"db down"}` 映射为 `Error` 保留消息。
8. `shared_db_client_forwards_stream_in_production_wiring`：`SharedDbClient` 转发流式启动并收到条目。

另 `tests/support/mod.rs` `MockDb` 增加可选 `quote_stream`（默认 None，既有 900+ 测试保持 legacy 路径）。

### 5.2 Tamper 反证（实际改码→测试失败→恢复）

| Tamper | 改动 | 结果 |
|---|---|---|
| A | 移除 worker 分页查询的 `kind=eq.token_quote_set` 过滤 | `loopback_stream_query_shape…` FAIL（server 400/缺过滤） |
| B | 回放后不调用 `flush_pending_during_backfill`（丢弃 pending 重放） | 5/8 失败（含 pending 保留/空库重放/等价/有界 drain） |
| C | `schedule_quote_backfill` 绕过异步流（回落同步） | 4/8 失败（流未启动/映射空） |
| D | `pump_ws` 不轮询 quote stream | 5/8 失败（Entries 不应用/不结算） |

恢复后全绿（工作树已 `git checkout` 还原，无残留）。

### 5.3 命令与计数

- 新测试单跑：`cargo test -p richer-collector --test quote_map_stream_units --offline` → **8 passed / 0 failed / 0 ignored**。
- 任务要求：`cargo test --manifest-path rust/Cargo.toml -p richer-collector -p richer-engine -p richer-cli --offline`（worktree 配有未跟踪 `config/strategy-packs` 供 tools_cli7 使用，测后清理）→ 最终 **966 passed / 0 failed / 0 ignored**（105 个 test result 行）。首次组合跑遇既有并发 HTTP 测试 `m2_perf_round2_http::from_env_concurrent_is_per_request_and_concurrent` 偶发失败（本地 loopback 3 并发成功数 0/3），单跑通过且重跑全套通过；与本次改动无交集（未改 engine HTTP/perf 代码），记为既有环境 flake。
- `RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=… cargo check -p richer-collector -p richer-engine -p richer-cli --tests --examples --offline` → 成功 0 warning。
- 静态扫描改动生产文件（`quote_map.rs`/`adapters.rs`/`collector.rs`/`sinks.rs`/`collector_host.rs`）：`unwrap/expect/panic/unsafe/SystemTime/.round()` **0 命中**；`Cargo.toml`/`Cargo.lock` 未改（无新 crate）。`--offline` 全程。

## 6. 182 影子复测（virtual；5min；不触碰 live）

- 环境：182 主树 `/home/ubuntu/richer-js` HEAD `3edb9f6e3…` 未改；隔离 worktree `/home/ubuntu/rm-quotemap-run`（detached `80f60b318` + 本分支补丁，touched 文件两版本零差异）；`config/.env` 只读 `install -m 600` 复制（未打印）；`cargo build -p richer-cli --release --offline --locked` 1m46s（新二进制 18,421,264 B）；现有 live `a000d92c` PID 1465911 全程存活、`status=running` 未动；运行前 DB 无 backtest running；磁盘 14G。
- 运行：复用已停止 virtual 影子实验 `f7a1b16d-a2b9-4c07-b04e-5588246fff47`，`richer-cli engine -e f7a1b16d… --force --max-runtime-ms 300000`；DB `started_at=2026-12-25T06:12:42.206Z`，`stopped_at=06:17:43.977Z`，终态 `{"ok":true,"tradingMode":"virtual","finalStatus":"stopped"}`。
- 启动加载指标：
  - 日志出现 `QuoteSet 持久映射加载(异步流式): workers=16 页大小=1000`（逐帧/逐 token 日志在加载期间持续产生，证明主循环未被阻塞）；
  - 加载完成 `QuoteSet 持久映射加载: 3829980 条 → 非BNB计价=705163 水位=141358609`；观测时间窗：06:14:51Z（~2m15s）尚未完成，06:15:27Z（~2m51s）已完成 → **约 2.3–2.9min**（首轮 5.5–6min，且本轮为**非阻塞**）；
  - 回放 `TokenQuoteSet 启动回放完成: blocks 141358509→141358810（水位=141358609 增量） events=23 applied后非BNB计价=705163`；`回放缺口暂存重放开始: 801 条` → `完成: 801 条（换算=268）`；
  - RSS 采样：加载期 870,684 kB（2m23s）、883,580 kB（2m28s），加载后 705,660 kB（3m15s）→ 观测峰值 ~0.88GB（首轮峰值 7,141MB；未做 100ms 级高频采样，记录为采样上界近似）。
  - 完整性：`强制重连` **0**、`[ERROR]` **0**、`落库失败` **0**、`因子门异常` **0**；sender resolver `wssOverflows=0 rpcErrors=0 callTimeouts=0 pushFailures=0`。
- 启动窗 token 覆盖（窗口 06:12:36–06:17:45Z，`experiment_tokens.discovered_at`）：
  - shadow 49（flap 42 / fourmeme 7），live 54（flap 47 / fourmeme 7），共同 49，shadow 独有 0，live 独有 5；
  - 5 个 live 独有全为 flap，`wss_events token_create` 行 `created_at` = 06:12:36.56 / 06:12:38.38 / 06:12:39.69 / 06:12:39.71 / 06:12:42.39Z，均早于 shadow 首个 token `discovered_at=06:12:45Z`（且引擎 `started_at=06:12:42.206Z`）＝订阅确认前窗口，不是 quote 加载丢事件；**fourmeme 7/7 全部命中**（对比首轮 6 个 fourmeme 丢失）；订阅后（06:12:45Z 起，覆盖整个 quote 流式加载期）**0 漏收**；
  - 窗口内 `wss_events` kind=token_create 计数 **103 = live 54 + shadow 49**，无缺行/无重复错配；shadow `strategy_signals=0 / trades=0`（5min 小样本）。
- 小证据（182）：`/home/ubuntu/rm-quotemap-evidence/{shadow-engine.log(19.8KB),summary.json}`；worktree、release target（~200MB）、`.env` 副本、/tmp 补丁/日志与监控均已删除；live PID 1465911 仍存活、主树 HEAD 未变。

## 7. 残余与 live canary 建议

1. **首轮启动墙钟仍 ~2.5min**：3.83M `token_quote_set` 行 + PostgREST `db-max-rows=1000`（单请求至多 1000 行，已验证）+ 安全 `curl` 每请求进程/TLS 开销。已非阻塞、无丢事件/无断流误判/内存 -87%；但加载期间 flap 交易进 `pending_during_backfill` 并在结算后重放（本轮 801 条，换算 268），有效 flap 信号延迟 ~2.5min。后续可选（未做，另立项）：持久化本地/DB 侧快照（缓存终态 map + watermark id，启动只拉增量）；DB 视图/RPC `DISTINCT ON (payload->>'token')`（需 DDL 评审）；`curl` 连接复用/多 URL 批处理；或调大 worker（当前常量 16，未测试 32 的 Supabase 限流面）。
2. **大表流式 map 迭代顺序非语义差异**：见 §4；legacy/fixture 不变。
3. 极端人工构造“同 `(bn,li)` 跨 worker 不同 quote”的重复行，流式胜者取决 worker 到达序（旧按最小 id）；真实链上同 log 重复事件 quote 必相同，不影响终态。若未来要绝对逐位仍可用 id 做 tie-break。
4. 未改 B-N 其它项：N1 `wss_events` 并发重复行（设计容忍）、N2 首写者胜、N3 `totalTrades=undefined` 文案、N4 大表增长。
5. **live canary 建议**：B1 阻断链已消除（非阻塞、无强制重连、启动窗零漏收、内存 ~0.88GB），满足进入 live canary 前置修复目标；建议 canary 启动时监控 `QuoteSet 持久映射加载(异步流式)` → `QuoteSet 持久映射加载:` 耗时与 RSS，预期首轮 ~2.5–3min、之后正常；如要求首轮也秒级，先做快照缓存或接受首轮 flap 暂存窗并在低活跃时段启动。不要把本报告当作 Gate 判定；真实 live canary/钱包/单写者安排仍待下方另行评审。

## 8. 改动文件

- 生产：`rust/crates/richer-collector/src/quote_map.rs`（新）、`src/lib.rs`、`src/sinks.rs`、`src/adapters.rs`、`src/collector.rs`、`src/collector_host.rs`
- 测试：`rust/crates/richer-collector/tests/quote_map_stream_units.rs`（新）、`tests/support/mod.rs`
- 文档：本报告、`docs/rust-migration/specs/richer-collector/collector-core.md`（§5.6 实现注记 + Q9）、`docs/rust-migration/README.md`（M5 B1 修复条目）
- 未改：`m5-prod-shadow-run-report.md`、`divergence.json`、JS 源码、策略包/SQL/DDL、main。
