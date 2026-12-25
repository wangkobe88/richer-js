# QA 独立验证报告：M5 B1 quote-map 异步流式启动加载修复

- 验证对象：main `722a4cfd1bde32879dd880b10f172928c95de354`（merge `fix/m5-quote-map-startup`：代码 `7a4b7e010` + 报告/注记 `744585571`；main 父 `6353a0ec0`）
- 隔离方式：本地 worktree `/private/tmp/rm-quotemap-qa`（分支 `qa/m5-quote-map-b1`，基于 `722a4cfd1`；未改 main、未 push、未触碰 Desktop 损坏目录、未触碰 182 主树 / live `a000d92c` / 任何实验行）；`CARGO_TARGET_DIR` 独立于仓库
- 日期：2026-12-25
- 审阅范围：`git diff 6353a0ec0..722a4cfd1` 的 11 文件（生产 5：`quote_map.rs`(新)/`adapters.rs`/`collector.rs`/`sinks.rs`/`collector_host.rs`/`lib.rs`；测试 2：`quote_map_stream_units.rs`(新)/`support/mod.rs`；文档 3：fix-report/README/spec）。`1204f1e0a..6353a0ec0` 侧为 main 已有变更（fixture 同步 / loopback O_NONBLOCK 修复等），不属本次修复范围。

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| **B1 阻断性验收**（启动期不再全表阻塞 / 无强制重连 / 启动窗 token 不丢 / 内存大降） | **PASS** | 流式加载非阻塞（182 日志在加载期间持续入池 31 个新币 + 5 条实时 QuoteSet 事件；块号推进 141358482→141358787）；无强制重连/ERROR/落库失败/因子门异常；49 个窗口 token 与日志逐一对上；RSS 采样峰值 ~0.88GB（仅 summary 自报）；流式加载 ~2.3–2.9min 与日志块推进推断一致 |
| **静态语义等价审阅（新旧/JS）** | **PASS，但 1 项行为不等价缺陷 DEF-1** | 查询形状/keyset/分片/终态选择/水位/stats/日志/空库与全非法行/零地址压制/重复行计数均等价（见 §1）；**流式错误退避不升级（始终 30s，非 30s→60s→…→300s）** = DEF-1（非阻断，但报告/README/spec 的「30s→300s」表述不实） |
| **非阻塞与状态机** | **PASS（含 DEF-1）** | 有界 drain（≤16 批/pump）、WSS/定时器/wssDownGuard 不被阻塞、错误不丢 pending、stop 清 stream、结算只一次、DB 已加载后 replay 失败仅重试 settle（QA 探针实跑通过） |
| **本地测试 / `-D warnings`** | **PASS** | `richer-collector/engine/cli` **966 passed / 0 failed / 0 ignored**（105 个 result 行）；新 8 项连跑 5 次全绿；`RUSTFLAGS="-D warnings"` check exit 0（0 warning） |
| **Tamper 反证** | **PASS（A–G 全部捕获；另发现 1 项测试缺口 GAP-1）** | 7 项生产码 tamper 全部导致测试失败；探针 H（worker 终态 max→总是覆盖）**存活** = 测试数据集未覆盖乱序 `(bn,li)`，属测试缺口（生产码正确） |
| **182 证据核对** | **PASS（主要指标日志可证；DB 对照/RSS/耗时为 summary 自报）** | 日志逐项核对通过；summary 与日志一致；证据局限/报告措辞小偏差见 §5 |
| **测试质量** | **PASS，带 GAP-1/GAP-2** | 零 DB/零网络（loopback fake 可）；无强重连/启动窗 token/查询形状/压缩/错误/有界 drain 有覆盖；缺口见 §6 |
| **是否越界** | **PASS** | 无新 crate/依赖、未改 JS/策略/DDL/Cargo.lock/live 配置；新生产码无 `unwrap()/expect/panic/unsafe/SystemTime/.round()`（仅 `unwrap_or*`） |
| **是否阻塞 live canary** | **不阻断（可接受残余）** | B1 阻断链已消除；剩余首轮 ~2.5min 全历史非阻塞加载 + flap 历史 token 暂存后重放属可接受残余（理由/风控见 §8）。**建议 canary 前修 DEF-1（改动极小）并补 GAP-1 测试** |

> 总体判定：**B1 验收 PASS（可进入 live canary 前置修复目标达成）；1 项非阻断语义缺陷 DEF-1（流式错误退避不升级）与 1 项测试缺口 GAP-1 留档，不构成 canary 阻断。**

---

## 1. 静态语义等价审阅（JS ↔ Rust 旧 ↔ Rust 新流式）

### 1.1 逐项核对

| 项 | JS `flap-ankr-ws-collector.js::_loadQuoteMapFromDb` | Rust legacy（修复后） | Rust 流式（`adapters.rs`） | 判定 |
|---|---|---|---|---|
| 过滤/投影 | `wss_events`、`kind=eq.token_quote_set`、`platform=eq.flap`、`select=id,payload` | 同（`SelectQuery` `Eq`×2 + 列 `id,payload`） | max-id：`select=id&order=id.desc&limit=1`；worker：`select=id,payload&kind=eq.token_quote_set&platform=eq.flap&id=gt.*&order=id.asc&limit=1000` | PASS |
| keyset | `gt('id', afterId)` 起 `0`，`after=last.id`，`page<1000` 停 | 同（`gt("id", f64_json(after_id))`；`value_to_filter_string` 与旧 `SelectQuery` 同一函数 → 过滤串如 `gt.0`/`gt.1000` 一致） | worker 同款 keyset（`gt_val = value_to_filter_string(f64_json(after))`），另做停滞/乱序/缺 id fail-loud | PASS |
| id 分片边界 | N/A（串行全扫） | N/A | `(0, max_id]` 切 `workers`（16，上限 64）互不重叠区间 `(lo,hi]`；`hi` 页内 `id > hi` 跳过不计入、下一 worker 以 `gt hi` 接住 → 无漏/无重；最后一 worker `hi=None` 可吃加载期新插入行（旧串行扫描同样非快照） | PASS |
| 解析/过滤 | `payload.token && payload.quoteToken && Number.isFinite(blockNumber) && Number.isFinite(logIndex)`；`lowerAddr` | `quote_map::parse_quote_set_row`（与旧字段判据逐字一致：payload 对象、truthy、JSON Number finite、`js_string_of().to_lowercase()`） | 同一 `parse_quote_set_row` | PASS |
| 终态选择 | 全量按 `(bn,li)` 稳定排序，逐条 `_applyQuoteSet`：`(bn,li)` 严格大于已存才应用 → 终态 = 全局最大 `(bn,li)`，同键取排序序首（最小 id） | stable `sort_by(bn, li)` 后 `apply_quote_set` 单调；同键首见 | 每 worker `HashMap<token,BestQuote>` 保留区间内最大 `(bn,li)`（同键保持首见=区间最小 id；零地址存 `None`）；collector 侧 `apply_quote_set` 单调 max 收口 → 跨 worker 乱序/旧值晚到不回退，终态 = 全局最大 `(bn,li)` | PASS（真实数据等价；同 `(bn,li)` 跨 worker 不同 quote 的胜者取决到达序——报告 §7.3 已留档的已知非语义差异，真实链上同 log 同 quote） |
| 零地址压制 | 零地址行参与排序，更新 block 并从 nonBnb 删除 | 同（`shift_remove` + 保留 block） | 终态零地址 → `quote=ZERO_ADDRESS` 发出的终端条目经 `apply_quote_set` 删除并保留 block | PASS |
| 重复合法行计数 | `quoteSetPersistLoaded = sorted.length`（合法行全量，含重复） | `rows.len()`（每合法行 push） | 每 worker `valid_rows++`（id<=hi 每合法行），Summary 求和；`raw_rows` 同理（含非法） | PASS |
| 水位 | `sorted.length ? sorted[last].blockNumber : null` = 最大合法 block | `rows.last().map(bn)`（排序后最大 bn） | Summary 的 `max_block` 跨 worker 取 max；`quote_map_watermark` | PASS |
| raw=0 / 全非法 | 无行→返回 null 不打印 load 日志；有行全非法→`0 条 → 非BNB计价=… 水位=null`、watermark null、回放全量窗 | raw_rows==0→`Ok(None)` 不打印；raw>0 全非法→打印 0 条/null、watermark None、全量窗 | 空 DB max-id 空→控制器静默退出（无消息）→ Disconnected→`raw=0` 不打日志、watermark None、全量窗；raw>0 valid=0→同旧打印 0 条/null、全量窗（test 2 覆盖） | PASS |
| 回放窗 | `wm!=null ? max(0,wm-100) : max(0,to - ceil(fullBackfillMinutes*80))`；chunk 2000、块间 500ms | 同 | `settle_quote_backfill` 复用同一 `run_quote_backfill_replay`；182 日志 `141358509→141358810（水位=141358609 增量）` 与 `141358609-100` 吻合 | PASS（注：`to_block` 在流结束后取，JS 在 DB 加载前取；有水位时 from 不受影响，仅窗口末端更新；空库全量窗末端前移加载时长，量级 ~300/3.456M 块，可忽略） |
| 日志 | `QuoteSet 持久映射加载: N 条 → 非BNB计价=X 水位=Y`；`TokenQuoteSet 启动回放完成...`；暂存重放两条；失败 `TokenQuoteSet 启动回放失败(Ns 后重试): ...` | 同 | 同（多一条仅流式路径的 `QuoteSet 持久映射加载(异步流式): workers=16 页大小=1000`）；fixture 走 legacy 不出现新日志 → fixture 逐位不变 | PASS |
| `stats.quote_set_persist_loaded` / `non_bnb_quote_tokens` / `quote_set_blocks` | 终态如上 | 同 | 终态键/值逐键一致（collector 侧矩阵 test + loopback 等价 test）；`IndexMap` 插入顺序按 worker/HashMap 到达序（生产无迭代依赖，仅测试快照用 sorted map；报告 §4 已留档） | PASS |
| 错误退避 | `next = retry===0 ? 30000 : min(retry*2, 300000)`；每次失败递增 | 同步 `schedule_quote_backfill(retry_delay_ms)` → 失败 `handle_quote_backfill_error(retry_delay_ms)` 递增（既有 `spec_gaps_units::fl_quote_backfill_retry_backoff_and_stop_discards_pending` 锁定 30→60→120→240→300s） | **流式错误在 `poll_quote_map_stream` 固定 `handle_quote_backfill_error(0.0, …)`**：首次 30s 正确，但重试 timer 传入的 `arg` 在 `schedule_quote_backfill` 启动新流后未保存，下一次流错误又按 0.0 算 30s → **恒 30s，不升级** | **FAIL = DEF-1（非阻断）** |

### 1.2 DEF-1：流式错误退避不升级（JS 语义 / 报告声明均 30s→300s）

- **位置**：`rust/crates/richer-collector/src/collector.rs:3596-3601`（`if let Some(msg) = error { self.handle_quote_backfill_error(0.0, …); return; }`）；`collector.rs:3486-3515`（`schedule_quote_backfill(retry_delay_ms)` 启动流后直接 `return`，`retry_delay_ms` 未存入 `QuoteMapStreamState`）；`collector.rs:4092-4096`（`quote_retry` timer 仅传 `arg` 给 `schedule_quote_backfill`，该参数在流式分支被丢弃）。
- **对照**：JS `flap-ankr-ws-collector.js:1118-1126` 失败后 `nextDelayMs = retryDelayMs === 0 ? 30000 : min(retryDelayMs*2, 300000)`，timer 回调把 `nextDelayMs` 作为下一次 `retryDelayMs`。Rust legacy 路径同构（`spec_gaps_units.rs:526-591` 断言 30→60→120→240→300）。
- **独立探针实跑**（临时追加测试，跑后已还原）：首次流 Error → `quote_backfill_retry_due = now+30000`（正确）；推进 30s 启动新流 → 第二次流 Error → 实测 next due = `now+30000`，期望 `now+60000`：
  ```text
  assertion `left == right` failed: expected JS 30s->60s backoff; actual=Some(30000.0)
  left: Some(1700000060000.0)  right: Some(1700000090000.0)
  ```
- **影响**：仅 DB 故障/回放失败持续期间的重试节奏：流错误恒 30s 重试（每次重启 16 worker 全量扫描 + max-id 查询 + WARN 日志），而 JS/legacy 会退避到 300s。**无丢行、无永久 pending、无重试不触发**（pending 保留、timer 仍调度、DB 恢复后新流成功结算——test 2 已验证）；DB 映射已加载后 replay 失败路径走 timer 传参 → 能正常升级（QA 探针：首次 30s，后续按 `schedule` 收到 arg 递增）。属非阻断行为偏差，但**修复报告 §3.2/§7、README、spec §5.6 的「30s→300s」描述不实**。
- **修复建议**：`QuoteMapStreamState` 增 `retry_delay_ms: f64`（`schedule_quote_backfill` 入参写入）；流 Error 分支改传 `state.retry_delay_ms`；补单测断言连续流错误 30→60→120→240→300s。

### 1.3 其它已确认非阻断观察（不构成 FAIL）

1. **跨 worker 同 `(bn,li)` 不同 quote 平手**：胜者取决 worker 到达序（旧按最小 id）；真实链上同 log 必同 quote；报告 §7.3 已留档。无法从代码消除（可加 id tie-break，需传 id 进条目）。
2. **部分失败残留**：流中途 Error 时已 apply 的 entries 保留在 `quote_set_blocks`/`non_bnb_quote_tokens`（未回滚）；重试全量重扫后单调收口。极端情形（某 token 旧非零→新零地址，且新零地址所在 worker 失败、重试等待期内该 token 有实时交易）会短暂按旧非 BNB 汇率换算而非暂存。概率极低；不影响终态（重试成功后移除）。可作后续加固项。
3. **清理断连无 worker 完成计数校验**：`rx Disconnected` 即视为成功；当前 worker 代码无 panic 点、线程 spawn 失败会发 Error，故实际风险极低；若未来引入可能 panic 的代码，可统计 `Summary` 条数 == worker 数防吞错。
4. **`to_block` 取时点**：见 §1.1 回放窗行（影响可忽略）。
5. **`fetch_quote_set_logs` 多 chunk 同步 500ms sleep**：空库全量窗（3.456M 块/1728 chunk）会阻塞 ~14min，属既有实现（非本次引入）；生产 DB 非空（水位增量 ~1 chunk）不触发。若 live canary 面对全新空库需另评估。

---

## 2. 非阻塞与状态机核查

| 项 | 证据 | 判定 |
|---|---|---|
| pump 每轮有界 drain | `collector.rs:239` `QUOTE_MAP_STREAM_BATCHES_PER_POLL=8`，`pump_ws` 首尾各 `poll_quote_map_stream`（`collector.rs:992/1009`）→ ≤16 消息/轮（Entries ≤1024 条/批）；`while handled < 8` 计数含 Entries/Summary，Error/Disconnected 退出；test `stream_drain_is_bounded_per_pump_call` 锁定一次 pump 仅消耗 ≤16 批且流仍 active；Tamper G（改无界）被该测试捕获 | PASS |
| 流活跃期间 WSS 帧/定时器/wssDownGuard 不阻塞 | `schedule_quote_backfill` 启动流后立即 return（无同步 `select`）；流由后台线程 + `pump_ws` 两处 drain；`last_message_at` 随 `on_ws_frame` 更新（test 1 推进 4min 后 pump 新块 `last_message_at` fresh、无强制重连；182 日志加载期间持续入池 31 token/推进 305 块） | PASS |
| 错误退避 30s→300s | **DEF-1**：流式错误恒 30s（见 §1.2）；legacy 路径既有测试覆盖 30→300 | **FAIL（非阻断缺陷）** |
| 错误不丢 pending / 重试起新流 | `poll` Error 分支仅 `handle_quote_backfill_error` + `return`（state/rx drop、`quote_map_db_loaded` 保持 false、`pending_during_backfill` 不动）；timer 到点 `schedule` 重新 `start_quote_map_stream`（test 2 断言 pending=1 保留、日志 30s、`selects.len()==0` 无同步回落、新流结算后重放）；Tamper B（错误清 pending）被 test 2 捕获 | PASS |
| stop 清理 | `collector.rs:879` `self.quote_map_stream = None`（在 pending 丢弃之前）；既有「停止时 QuoteSet 回放未完成，丢弃暂存事件 N 条」语义保留；worker rx 断开后 send 失败自行退出；**注意**：无「流活跃期 stop」专项新测试（既有 `spec_gaps_units` 覆盖 legacy 未结算 stop 丢弃） | PASS（缺专项测试，GAP-2） |
| `quote_backfill_settled` / replay settle 只跑一次 | ack id=2 置 settled=false 一次（`quote_backfilled` 防重入）；流 Disconnected 后置 `quote_map_db_loaded=true` 并调 `settle_quote_backfill` 一次；test 3/1 断言回放 RPC 调用恰 1 次（`quote_backfill_logs_calls.len()==1`） | PASS |
| DB 已加载后 replay 失败只重试 settle | 代码：`schedule` 中 `if self.quote_map_db_loaded { settle_quote_backfill }` 跳过流；QA 临时探针实跑：注入 `logs_by_range (50,500)=Err` → 流完成后 `db_loaded=true`、`settled=false`、pending=1、due=+30s；恢复 RPC 后推进 30s `pump_timers` → 未起新流、settled=true、pending 重放、`token_bought=1`、日志「回放缺口暂存重放完成: 1 条」→ **PASS**（提交测试未覆盖，GAP-2） | PASS（QA 探针） |
| 空库流 | 控制器 max-id 空 → 无消息直接断开；test 4 断言与 legacy 空 DB 全量窗 `from/to` 逐项一致、无 load 日志 | PASS |
| 生产 DB 接线 | engine `richr-cli/src/engine.rs:1059-1090` → `SharedDbClient::new(SupabaseDbClient)` → `handle()` 注入两 collector；`collector_host.rs:65-70` 转发 `start_quote_map_stream`；test 8 覆盖转发；共享 `RefCell` 仅在 spawn 瞬间借用（线程只持有 clone 的 cfg），不阻塞 EventWriter/其它 DB 调用 | PASS |

---

## 3. 本地测试与静态门

命令均在 `/private/tmp/rm-quotemap-qa`、`source "$HOME/.cargo/env"`、`--offline`、`CARGO_TARGET_DIR=/private/tmp/rm-quotemap-qa-target*` 下运行。

| 项目 | 结果 | 备注 |
|---|---|---|
| `cargo test --manifest-path rust/Cargo.toml -p richer-collector -p richer-engine -p richer-cli --offline` | **966 passed / 0 failed / 0 ignored**（105 个 `test result` 行；EXIT=0） | 首次运行 `tools_cli7::strategy_cli_js_oracle_parity` 失败：缺未跟踪 `config/strategy-packs/trading-standard-v1.json`（`FATAL 策略包快照读取失败 ... No such file`）。从主工作树只读复制该未跟踪文件到 worktree 后全绿（与修复报告 §5.3 所述一致）；提交前已删除该副本。报告提及的 `m2_perf_round2_http::from_env_concurrent_is_per_request_and_concurrent` 本轮直接通过（main 父已含 `cac3c3667` loopback O_NONBLOCK 修复） |
| `cargo test -p richer-collector --test quote_map_stream_units --offline` ×5 连续 | 5/5：**8 passed / 0 failed / 0 ignored**，0.09–0.10s | 无 flake（含 3 个 loopback fake 测试） |
| `cargo test -p richer-collector --offline`（tamper 还原后终态复跑） | **190 passed / 0 failed / 0 ignored** | 确认 tamper/探针改动全部还原 |
| `RUSTFLAGS="-D warnings" cargo check -p richer-collector -p richer-engine -p richer-cli --tests --examples --offline` | **EXIT=0，0 warning** | 独立 target，独立复验 |
| 新增测试 | 8 项（`quote_map_stream_units.rs`）：非阻塞+启动窗 token、错误重试保 pending、终态等价矩阵、空流、有界 drain、loopback 查询形状/压缩/等价、loopback 空库/503 错误映射、SharedDbClient 转发 | 与报告一致 |
| 静态红线扫描 | 改动生产文件新增行：`unwrap()`/`expect(`/`panic!`/`unsafe`/`SystemTime`/`.round()` **0 命中**（仅 `unwrap_or`/`unwrap_or_else`/`unwrap_or_default` 与既有 `jsnum::round`） | 扫描 diff 全部 `+` 行 |
| 依赖/范围 | `git diff --name-only 6353a0ec0..722a4cfd1` = 11 文件，**无 Cargo.toml/Cargo.lock、无 JS、无 SQL/DDL、无 config/live 配置** | 无新 crate |

---

## 4. Tamper 反证（实际改生产码 → 跑测试 → 还原）

每次改后 `git checkout -- <file>` 还原；最终 `git status` 仅剩提交前删除的临时 pack 副本（已删）。测试命令：`cargo test -p richer-collector --test quote_map_stream_units --offline`（除注明）。

| # | 篡改（生产码） | 结果 | 捕获测试 |
|---|---|---|---|
| A | `adapters.rs` worker 分页查询删 `.eq("kind","token_quote_set")` | **FAIL**（exit 101，2 failed / 6 passed） | loopback fake 对缺过滤返回 400 → `loopback_stream_query_shape…` + `shared_db_client_forwards…` 失败 |
| B | `collector.rs` Error 分支加 `pending_during_backfill.clear()`（错误后丢 pending） | **FAIL**（1 failed / 7 passed） | `stream_error_schedules_retry_keeps_pending…`（`pending kept across DB error` 断言） |
| C | `adapters.rs` worker 终态比较反向（`> → <`） | **FAIL**（1 failed / 7 passed） | `loopback_stream_query_shape…`（`non_bnb`/`blocks` 期望不等） |
| D | `collector.rs` 去掉 `pump_ws` 首尾两处 `poll_quote_map_stream`（停 drain） | **FAIL**（5 failed / 3 passed） | 流不应用/不结算：test 1/2/3/4/5 全挂 |
| E | `collector.rs` `schedule_quote_backfill` 流式分支加 `if false`（同步退化走 legacy 扫表） | **FAIL**（4 failed / 4 passed） | test 1/2/3/5（流未启动 / map 空） |
| F | `collector.rs` `run_quote_backfill_replay` 去掉 `flush_pending_during_backfill`（不重放 pending） | **FAIL**（5 failed / 3 passed） | test 1/2/3/4/5（settled/pending 断言） |
| G | `collector.rs` 有界 drain 上界改 `usize::MAX`（一次排空） | **FAIL**（1 failed / 7 passed） | `stream_drain_is_bounded_per_pump_call`（pump 后流应仍 active） |
| H（覆盖探针） | `adapters.rs` worker 终态选择改 `if true`（总是覆盖为最后一行，不做 max 比较） | **存活（8 passed）** | **GAP-1**：loopback 数据集 id 升序与 `(bn,li)` 单调一致，无法区分 max vs last；worker 的 `(bn,li)` 比较/tie 分支无测试鉴别力（生产码本身正确，见 §1.1） |

额外 QA 临时探针（跑完已还原，未提交）：
- `qa_probe_stream_error_backoff_escalation`：**FAIL**（actual 30s ≠ 期望 60s）→ 证据化 DEF-1（§1.2）。
- `qa_probe_replay_fail_after_db_loaded_retries_settle_only`：**PASS** → 证实「DB 已加载后 replay 失败只重试 settle、不重扫 3.8M 行、pending 重放」（§2）。

---

## 5. 182 证据独立核对（只读 ssh）

来源：`/home/ubuntu/rm-quotemap-evidence/shadow-engine.log`（103 行 / 19,819 B）与 `summary.json`（1,332 B）；并把日志拉回本地用脚本复核。只读额外检查：182 主树 HEAD `3edb9f6e3`、`/home/ubuntu/rm-quotemap-{run,target}` 不存在、live PID `1465911` 存活、无残留 `richer-cli engine` 进程。

| 报告声称 | 独立核对结果 | 判定 |
|---|---|---|
| 加载行数 3,829,980 / 非 BNB 705,163 / 水位 141,358,609 | 日志 `QuoteSet 持久映射加载: 3829980 条 → 非BNB计价=705163 水位=141358609`（行 64）；summary 同值 | PASS |
| 加载耗时约 2.3–2.9min | 日志无墙钟时间戳；可由块推进佐证：流启动日志（行 20）与完成日志（行 64）之间出现 31 条 `新代币入池`，块号 141358482→141358787（305 块；按项目 BSC 450ms/块 ≈ 137s，加启动握手 ≈ 2.3min，且完成时 replay to=141358810）；summary `complete_observed_between_epochs=[06:12:36Z,06:14:51Z 未完成 / 06:15:27Z 完成]`（~2m15s–2m51s）与块推断一致；精确墙钟依赖 summary 采样观测 | PASS（summary+块推断） |
| 加载期间非阻塞（逐 token 日志持续） | 流启动与完成之间 43 行日志：31 条入池 + 5 条实时 `非 BNB 计价代币`（实时 QuoteSet 已生效）+ 1 条汇率源等；块号连续推进 → 主循环/WSS 持续运行，非阻塞可证 | PASS |
| RSS 峰值 ~0.88GB（870,684 / 883,580 / 705,660 kB 采样） | 仅 summary.json 的 3 个采样点（2m23s/2m28s/3m15s）；日志无 RSS/时间戳；未做高频采样 → 不能独立复核，属**自报采样上界近似** | PASS（summary 自报；残余见下） |
| 强制重连 0、`[ERROR]` 0、落库失败 0、因子门异常 0 | 本地 grep 日志：`强制重连` 0、`[ERROR]` 0、`落库失败` 0、`因子门异常` 0；`[WARN]` 仅 1 条（`sellDebounceMinTicks 已退役`）；sender resolver 统计 `wssOverflows=0 rpcErrors=0 callTimeouts=0 pushFailures=0` | PASS |
| pending 801 重放（换算 268） | 日志行 66「回放缺口暂存重放开始: 801 条」→ 行 68「完成: 801 条（换算=268）」；replay `events=23 / applied后非BNB=705163` | PASS |
| shadow 49 token（flap42/fourmeme7） | 日志 `新代币入池` 去重恰 49 个地址（全窗口）；平台拆分（42/7）日志无字段，仅 summary | PASS（总数日志可证；平台拆分 summary） |
| live 54 / 共同 49 / shadow 独有 0 / live 独有 5 均订阅前窗 | 仅 summary.json 的 DB 聚合，无原始行查询输出，不可从两个证据文件独立重算；内部一致性：49 与日志一致；`only_live_created_at` 5 个时间 06:12:36–42Z 早于 `shadow_first_discovered_at=06:12:45Z`；`103 = 54+49` 算术成立（两写者各 token 一行，与 N1 多写者重复行语义一致）。**措辞小偏差**：第 5 个 live-only 创建于 `06:12:42.39Z`，晚于 `started_at=06:12:42.206Z` 约 0.18s（报告括注「且引擎 started_at」易读成 5 个都早于启动）；但仍在首个 shadow token（45Z）之前、且 quote 加载本身不会丢帧/重连，归因「订阅确认前窗口」合理 | PASS（DB 对照=summary 自报；残余见下） |
| fourmeme 7/7 全中、订阅后零漏收 | 日志 49 个入池含 31 个加载期内；对比首轮丢 6 个 fourmeme 已消除（首轮日志/报告）；平台级 7/7 与「订阅后 0 漏」依赖 summary 的 live 对照 | PASS（同残余） |
| wss_events token_create 窗口 103 = 54+49 | summary 自报；算术与「live 每 token 1 行 + shadow 每 token 1 行」一致；无法从两文件重跑 SQL | PASS（summary 自报） |
| shadow signals 0 / trades 0；运行 5min；virtual | summary `db_started_at 06:12:42.206 → db_stopped_at 06:17:43.977`（5m01.8s）、`mode=virtual`；日志终态 `{"ok":true,...,"tradingMode":"virtual","finalStatus":"stopped"}`、metrics `factorsUpdated:1708 debounceFired:38`，无发单/签名日志；signals/trades=0 仅 summary | PASS（运行态日志可证；signals/trades 自报） |
| 未触碰 live / 清理完成 | 现查：live PID 1465911 存活；182 主树 HEAD `3edb9f6e3`；worktree/target 已删；无残留 engine 进程 | PASS |

**证据面残余**（不改变 PASS，但 live canary 不应只靠本证据）：
- `summary.json` 是运行后聚合产物；DB 对照（live 54/共同 49/only_live 5/103 行）、RSS 采样、完成时刻两观测点无法从 `shadow-engine.log` 独立重算（日志无时间戳/RSS/DB 查询原文）。建议 canary 自身采集进程 RSS 与加载起止时间戳（日志加时间戳或外部 `ps` 高频采样）。
- 第 5 个 live-only 时间点相对 `started_at` 的措辞偏差（见上），不影响「非 quote 加载导致」结论。

---

## 6. 新测试质量与 flake 评估

**达标项**
- 零 DB/零网络：collector 级测试全走 `MockDb`/`MockRpc`/`SharedClock`；loopback 测试只连 `127.0.0.1` fake PostgREST（任务允许）。
- 覆盖：ack 非阻塞立即返回（无同步 `select`）、加载期帧处理/新币入池/未知 quote 暂存、推进 4min 后 `last_message_at` fresh 与无强重连日志、Entries 应用、Summary+断连结算日志/水位/回放 from-to、错误保留 pending+30s 重试新流+无同步回落、终态等价矩阵（大小写/零地址/非法/重复/乱序旧条目不回退）、空流与空 DB 全量窗逐项一致、有界 drain ≤16 批、loopback 查询形状（kind/platform/select/order/limit/gt，无 `select=*`）、压缩（entries ≤ 40×workers）、200 无关行排除、请求数上界、空库、503 错误消息映射、SharedDbClient 生产转发。
- loopback fake：`TcpListener::set_nonblocking(true)` + 2ms 轮询 accept；连接线程显式 `set_nonblocking(false)` + read timeout 5s（不受 macOS 继承 O_NONBLOCK 影响）；客户端 `recv_timeout(10s)`；5 次连跑全绿且耗时稳定 0.09–0.10s。
- 断言值具体（row/valid/水位/日志全文/`from,to`/`selects.len()==0`/entries 上界），非仅调用次数。

**缺口（GAP）**
- **GAP-1（中，测试鉴别力）**：worker 终态 `(bn,li)` max 比较/tie 分支未被鉴别（Tamper H `if true` 存活，8/8 通过）。loopback 数据集 id 升序恰好与 `(bn,li)` 单调一致；矩阵 test 只驱动 collector 侧条目、不跑 worker。补法：在 loopback rows 中为同 token 安排「更小 id 但更大 `(bn,li)`」与同 `(bn,li)` 重复行（含不同 quote 或先零后非零），断言终态=max 且 tie 取最小 id（若决定实现 tie-break）。
- **GAP-2（低，路径未锁）**：①流式错误退避升级无测试（正因缺此测试，DEF-1 漏过）；②DB 已加载后 replay 失败仅重试 settle 无提交测试（QA 探针通过）；③流活跃期 `stop()` 清 stream/丢弃 pending 无专项测试（legacy 有）；④FakeServer 503 子用例的 server `listener.accept()` 无超时（客户端连接异常会导致测试挂起而非失败，属健壮性小瑕）。
- 建议补上述 4 项（至少 ①② + GAP-1）后合入；均为测试侧改动，不动生产语义。

---

## 7. 未越界核查

- 合并 diff `6353a0ec0..722a4cfd1` 恰 11 文件：`docs/rust-migration/{README.md,gates/m5-quote-map-startup-fix-report.md,specs/richer-collector/collector-core.md}` + `rust/crates/richer-collector/src/{quote_map.rs(新),adapters.rs,collector.rs,collector_host.rs,lib.rs,sinks.rs}` + `rust/crates/richer-collector/tests/{quote_map_stream_units.rs(新),support/mod.rs}`。
- 无 `Cargo.toml`/`Cargo.lock` 改动（无新 crate/依赖）；未改 `src/**` JS、策略包、`migrations/`、SQL/DDL、`config/`、live 配置；未改 `m5-prod-shadow-run-report.md`/`divergence.json`/fixture 数据（fixture-index 等变更来自 main 父 `6353a0ec0`，非本分支）。
- 生产新增代码无 `unwrap()/expect()/panic!/unreachable!/unsafe/SystemTime/.round()`（扫描 0 命中）；线程 spawn/通道建立失败路径均走 Error/`None` 分支，无 panic。
- 未改 main、未 push；本地只新建 `qa/m5-quote-map-b1` 分支与 worktree；未触碰 182 主树/live/实验行（182 仅只读 ssh）。

---

## 8. B1 验收结论与 live canary 评估

### 8.1 B1 验收标准

| 验收项 | 结论 | 证据 |
|---|---|---|
| 启动期不再全表阻塞主循环 | **PASS** | 流式后台 16 worker + pump 每轮 ≤16 批有界 drain；182 加载期 31 新币入池 + 5 实时 QuoteSet + 305 块推进；本地 test 1/5 |
| 无强制重连 | **PASS** | 182 日志 `强制重连` 0；test 1 last_message_at fresh + 无「强制重连」；主循环不再阻塞导致 wssDownGuard 误判的链路已消除 |
| 启动窗 token 不丢 | **PASS** | 182 shadow 49 与日志 49 去重一致；live-only 5 均为订阅前窗口（第 5 个措辞小偏差不影响归因）；fourmeme 7/7（summary）；订阅后含加载期零漏收（summary+日志加载期持续入池） |
| 内存大降 | **PASS（采样口径）** | 首轮峰值 7,141MB → 本轮采样 870,684/883,580/705,660 kB（~0.88GB）；实现上不再保留 `Vec<Value>` 全量行 + 副本，只留每 worker HashMap + 有界 channel；RSS 为 summary 自报采样，canary 应自行连续采样确认 |

### 8.2 剩余 ~2.5min 首轮全历史加载是否阻断 live canary

**判定：不构成阻断，属可接受残余（带条件/监控）。**

理由：
1. **非阻塞**：加载靠后台线程 + 有界 drain，WSS/WSS 守护/引擎定时器/新币入池全程运行；无强重连/丢帧链路。
2. **启动窗新币不受延迟**：`TokenCreated` 与实时 `QuoteSet` 不暂存；`session_created_tokens`/`non_bnb_quote_tokens` 白名单让新币 trade 立即处理（`stash_exempt_during_backfill`）；暂存的是**历史 flap token** 的 trade/graduation，加载完成后按序重放（182：801 条，换算 268）。仅订阅确认前极短窗口（182 为 06:12:36–42，<10s，且 `started_at=42.206` 起握手 ~3s）内的 token 与 JS 同款不在本进程可见范围——非 B1 引入、非 quote 加载丢帧。
3. **风控可行**：pending 上限 50,000（182 实测 801/5min，远低于上限）；canary 启动时监控 `QuoteSet 持久映射加载(异步流式)` → `QuoteSet 持久映射加载:` 耗时、RSS、pending 计数；避免在高活跃/持仓关键时段重启；首轮加载期间不做人工重启。
4. **残余风险**：①历史 token 信号/估值在 ~2.5min 后才补齐（若有持仓恢复/回补腿对旧 flap token 敏感，需留意；新币主策略不受影响）；②RSS/耗时证据为采样/summary 自报，canary 需自测；③若 DB 不可用，DEF-1 恒 30s 重试会产生 16 worker 全量重扫的固定周期开销（DB 本身故障态），建议修 DEF-1 并观察日志频率；④同 `(bn,li)` 跨 worker 平手与 map 迭代顺序为非语义性，真实链不影响终态；⑤首次空库全量窗 replay 多 chunk 同步 sleep（既有）不在常规 canary 路径。

**canary 前置建议（非阻断）**：
1. 修 DEF-1（3 行级：`QuoteMapStreamState` 存 `retry_delay_ms` 并在流错误回传），补连续流错误退避单测；
2. 补 GAP-1 乱序/tie 测试与 replay-fail settle-only 测试；
3. canary 启动前/后各记录一次 `ps` RSS 与日志时间戳，验收同口径（加载 ~2.5min、峰值 <1.5GB、强重连 0、启动窗新币覆盖、pending 全重放）；
4. 后续另立项：本地/DB 终态快照增量加载（消除首轮 2.5min）；本轮未做，不影响 B1 验收。

---

## 9. 清理与分支

- worktree：`/private/tmp/rm-quotemap-qa`，分支 `qa/m5-quote-map-b1`（基于 `722a4cfd1`），仅新增本报告文件并提交；未 push、未合 main。
- 临时物：`/private/tmp/rm-quotemap-qa-target*`（CARGO_TARGET_DIR）已清理；agent 临时 pack 副本 `config/strategy-packs/` 已删；QA 探针/tamper 改动全部 `git checkout` 还原（提交前 `git status` 仅本报告）。
- 182：未做任何写操作；只读 ssh 读取证据并核对 HEAD/PID/清理状态。
