# QA 独立复验报告：M5 引擎↔collector 宿主桥 B1 + N1–N10 修复（`ed46705a2` 合并 `fix/m5-bridge-b1n` @ `772055e78`）

- 验证人：rm-qa（独立复验；独立 probe + tamper 反证，不只看提交内测试）
- 日期：2026-12-25
- 被测提交：main `ed46705a2bdb482290ebcbf2c2a416c761c55202`（双父合并：第一父 `67f64f405fb374ef1bc7bcde5414d4f1e03289b2`，第二父 `772055e7830f9de4b356cb7c3264ce7cde6ad84f`，分支 `fix/m5-bridge-b1n` @ 基线 `b1dd6ab1584869fe7f9ee7edd3f63b18b6bb8568`）
- 前序报告：`docs/rust-migration/gates/qa-m5-engine-collector-bridge-verification.md`（对象 `9958be24e`，FAIL：B1 阻断 + N1–N11）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m5-bridge-reverify ed46705a2`；报告分支 `qa/m5-engine-collector-bridge-reverify`（基于 `ed46705a2`，只提交本报告，不 push）
- 环境：macOS Darwin 24.1.0（arm64）；`rustc`/`cargo` 1.100.1；`cargo --offline`；零真实外网/DB/真实 key/真实发单（仅 loopback TCP/HTTP/TLS/WS + 注入 fake）；临时复制主仓未跟踪 `config/strategy-packs/`（180K）跑 CLI oracle 测试后删除；独立 probe 临时追加到两个测试文件、测后 `git checkout --` 恢复；报告只含本文件。
- 说明：验证期间并行会话将主仓 `main` 推进到 `de55a62ab`；本报告全部结论锚定隔离 worktree 固定快照 `ed46705a2`（未改 main、未碰 Desktop 仓库）。
- **结论：FAIL（范围限定：B1/N1–N10 复验；不构成 M4/M5 Gate）** —— **B1 阻断与 N1–N9、N11 全部闭合**（有序事件流 + 买侧守卫/回归测试、独立 probe 10 项全过、13 项 tamper 全被 committed/独立 probe 捕获、97 suites/894 passed、`-D warnings` 0）；**唯一未闭合项 N10：合并冲突解决把分支对 `docs/rust-migration/README.md` 的 M5 附录新正文回退成旧版**（丢失 QA 首轮结论 / QA B1+N 修复 / 修复后残留三节，保留已失效的「残留缺口」与「独立 QA 尚未开始/未 PASS（in_QA）」及旧测试计数），并留 2 处 spec 章节交叉引用错位；属文档/台账回归、非代码语义回归，但按「闭合 N1–N10 且合并后无文档回归」口径判 FAIL。修复该 README 合并冲突（+ 交叉引用）后只需文档级复验。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 合并拓扑/快照 | PASS | `ed46705a2` 双父 `67f64f405` + `772055e78`；合并 base `b1dd6ab15`；`git diff ed46705a2^1 ed46705a2` 27 文件 +1841/-198；worktree HEAD 固定 `ed46705a2` |
| **B1 修复（阻断）** | **闭合 PASS** | 统一有序事件流 `HostCycleEvent::{Op,FactorsUpdated}`（`SharedFa` 队列、`BridgeFactorSink` 在 `process_tick`/`apply_wallet_tick` 后即时捕获、`pump_collector_host` 按到达序回放）；买侧守卫 `token_buy_blocked_by_graduation` 三挂点；committed 3 个 B1 回归测试 + 独立 probe 4 项（含异步 defer wallet 钱包段晚于毕业）+ tamper T1/T2 均 FAIL 反证 |
| N1 both 单 pump | 闭合 PASS | `primary_platform = platforms.first()`；committed `bridge_both_platform_pumps_shared_runtime_once_per_cycle` + 独立 probe 多周期 poll 增量=1/周期；tamper T3 捕获 |
| N2 start 失败/回滚/CLI | 闭合 PASS（附 N-R2 低风险注记） | `BridgeShared::start` 成功后置 started；`CollectorRuntime::start` 回滚 collector+writer；`run_main_loop -> Result`；`AbstractEngine::start` 失败复位；CLI `startup_fail` 写 failed+释放锁；committed 2 例 + 独立 probe 部分启动回滚；tamper T4/T4b 捕获 |
| N3 writer 重开 / runtime restart | 闭合 PASS | `WssEventWriter::start` 清 `stopped=false` 重臂重试；`stop` 幂等；`CollectorRuntime::stop_collectors` 置 `stopped_collectors` → 再 start fail-loud；committed 2 例；tamper T8/T11 捕获 |
| N4 stop 后 halt/清 pending | 闭合 PASS | `bridge_pump_halted` 三处 early-return、`stop_collectors` 清 events；committed 例 + 独立 probe（停前 pending 被清空、三 pump 均 no-op）；tamper T5 捕获 |
| N5 TokenPool 镜像同步 | 闭合 PASS | `seed_collector_token_pool_mirror`（start 时，覆盖 restore 持仓）与淘汰 forget；committed 例；tamper T9 捕获 |
| N6 外盘 ack/通知 + 钩子 | 闭合 PASS | ack 先于同 pump 通知；deferred 返回 warn；errors 分派 `on_client_close`/`on_client_error`；committed 2 新例 + 独立 probe（subscribe error 钩子、deferred warn）；tamper T7/T12 捕获 |
| N7 service-key fail-loud | 闭合 PASS | `SupabaseConfig::from_map_require_service_key`；`SupabaseDbClient::from_env` 与 `PostgrestStore::from_env` 使用；web/遗留 `from_map` anon fallback 保留；committed 2 例 + 独立 probe（PostgrestStore 双路径）；tamper T6 捕获 |
| N8 未知平台回落 | 闭合 PASS | `resolve_collector_platforms` 未知/混合未知列表回落 `[Fourmeme]`，`gang` 仍 fail；committed 测试 + CLI 工厂测试 |
| N9 defer wallet 测试加强 | 闭合 PASS | loopback 测试断言 wallet map 仅 sender / `factorsEmitted>=2` / `factors_updated_count>=2`；确定性 sink 测试；独立异步 probe；tamper T10（恒 false）捕获 |
| **N10 文档/合并** | **FAIL（未闭合）** | spec §15.6(M4)+§15.7(M5 修复)+external r7/r8+traders-live §14 均保留、源码头注准确、`divergence.json` 未改且新候选记在 spec；**但 README M5 附录丢失分支新增三节并保留旧 in_QA/已闭合缺口描述** + 两处章节交叉引用错位（见 §8 N-R1/N10） |
| N11 timing residual | 留档属实 | `collector-core §15.7` / `traders-live §14` 留档 50ms 轮询时序未量化；代码未改轮询频率（README 旧附录该段随 N-R1 丢失） |
| 测试计数 | 全绿；实际高于声称（合并带入 main 新测试） | 合并树 `cargo test -p richer-collector -p richer-engine -p richer-cli --offline`：**97 suites / 894 passed / 0 failed / 0 ignored**（分支自测声称 93/877；关键套件计数一致，`prod_adapters` 35→38 等为 main 基线后新增测试）；`richer-supabase`：3 suites / 15 passed |
| 告警/静态扫描/依赖 | PASS | `RUSTFLAGS="-D warnings" cargo check --workspace --tests --offline` exit 0、0 warning；改动生产新增行禁用模式 0 命中；无 Cargo.toml/Cargo.lock 变更（无新增 crate） |
| 独立 probe（10 项） | 全部执行并 PASS | §4（8 项 richer-engine 桥/守卫/顺序/回滚/stop/Postgrest + 2 项 external watcher error/deferred） |
| tamper 反证（13 项/12 类） | 全部 CAUGHT | §6（T1–T12 + T4b；含独立 probe 联动 T1/T2/T3） |
| 作者残留诚实核对 | 基本属实；文档项不实 | §7（preflight/TickHooks/wait_token_idle/SubAck/无真实外网/不构成 Gate 属实；README 声称已恢复 M5 附录但合并后实际丢失） |
| **M4/M5 Gate** | **未完成/未获批** | 仅复验 M5 桥接最小闭环；无真实 ANKR/DB/key/发单/182 影子；不构成 M4 Gate 4 或 M5 Gate 5 |

## 1. 环境、提交与合并拓扑

```text
被测合并：ed46705a2bdb482290ebcbf2c2a416c761c55202
父提交：  67f64f405fb374ef1bc7bcde5414d4f1e03289b2 (main) + 772055e7830f9de4b356cb7c3264ce7cde6ad84f (fix/m5-bridge-b1n)
merge base：b1dd6ab1584869fe7f9ee7edd3f63b18b6bb8568
分支 diff(base→772055e78)：27 文件 +1845/-198；合并相对第一父：27 文件 +1841/-198（代码文件与分支一致；差异集中在文档合并决议）
worktree：/private/tmp/qa-m5-bridge-reverify（detached ed46705a2 → 报告分支 qa/m5-engine-collector-bridge-reverify）
```

- 合并带入的 main 侧更新（非分支改动）包括 M2-T9/M3 GMGN HTTP/M4 残余等测试与文档；本报告对生产代码的核对针对 `ed46705a2^1..ed46705a2` 变更集，测试运行覆盖合并树全部 collector/engine/cli 测试。
- 验证期间并行会话把主仓 `main` 推进到 `de55a62ab`；本次未触碰 main，所有命令均在隔离 worktree 运行。
- 首次复制 `config/strategy-packs/`（180K）后跑全量测试，测后删除；probe 改动测后 `git checkout --` 恢复，提交仅本报告。

## 2. B1 修复设计与语义核对

### 2.1 统一有序事件流（`collector_bridge.rs` / `traits.rs`）
- `SharedFa` 新增共享 `EventsQueue = Rc<RefCell<VecDeque<HostCycleEvent>>>`，`engine_fa()` / `factor_sink()` / `HostedCollectorRuntime` 共用同一队列；`HostCycleEvent::{Op(CollectorHostOp), FactorsUpdated(FactorsUpdatedEvent)}`。
- **捕获点**：`BridgeFactorSink::process_tick` / `apply_wallet_tick` 在 FA 调用后立即 `drain_events` 并 push 到共享队列（仅 `richer-fa` 的 `process_tick` / `apply_wallet_tick` 会 emit `factorsUpdated`，`register_token`/`note_graduation` 等不产生事件；已核对源码）；`BridgeTokenPoolSink`（add/updatePrice）与 `BridgeCallbacks`（create/backfill/graduation/quote_set）的 op 以同队列尾部 push。采集器侧事件产生顺序：tick 的 `pool.update_price` → `feed_fa`（价格段事件）→ 解析后 `feed_wallet`（钱包段事件）；graduation/create/quote_set 在各自 log 处理时同步 push。
- **回放点**：`pump_collector_host` 先调用各 collector `pump()`（共享 runtime 仅主 wrapper pump），随后取 `ports.fa.drain_host_events()`（生产 = 同一 `SharedFa` 队列，一次取空）再追加各 collector `drain_host_events()`（兼容 fake/旧 `drain_host_ops` 默认包装），最后 `apply_host_cycle_events` 严格按到达序：`Op → apply_collector_host_op` / `FactorsUpdated → on_factors_updated`。`pump_host_cycle` 在 collector host 后 pump 外盘并 drain 残留 `ports.fa.drain_events()`（非桥 FA 端口/测试 fake 兼容）。
- **语义对齐**：tick 先于后续 graduation 时，tick 因子在 token 仍 `bought` 时进入卖腿分支（与原 JS 同步 `_onFactorsUpdated` 一致），随后 graduation op 才处理；graduation 先于 stale tick 时，stale 因子遇到 `sold`+FA `graduated` 被买侧守卫拦下（无「先毕业全清、后过期 tick 重买」路径）。
- **无丢失/重复/饥饿/锁重入/死锁**（代码审阅 + probe）：队列只在 `pump_collector_host` 单点 drain（`events` 为 `Vec` 取出后再回放，无 RefCell 跨回调持有）；`BridgeFactorSink` 先短借 FA 再 push 队列，`on_factors_updated` 期间产生的任何新 FA 事件留待下一轮（当前交易路径不 emit）；`stop_collectors` 清空队列与 `Replay` 无并发（单线程 `Rc<RefCell>`）；独立 probe 验证同 pump 两 tick 精确交付 2 次（非 4 次）、空 pump 0 次、下一次 tick 1 次。
- **边界注意**：异步 SenderResolver（合约 sender 走 WSS RPC）时，价格段事件先于 graduation，钱包段事件可能晚于 graduation 才入队（本轮独立 probe 已实测）；此时由买侧守卫 `status=="sold" ∧ FA graduated` 拦截，不重买。生产 `ports.fa` 与 collector 桥共享同一队列（CLI 工厂核对：单一 `SharedFa`），fake/非桥 fake 兼容路径按 `ports.fa → collectors` 顺序拼接。

### 2.2 买侧守卫 `token_buy_blocked_by_graduation`（`buy_path.rs`）
- 规则：`graduation_sold_tokens.contains(token)` 恒拒；或 `token.status == "sold"` ∧ `ports.fa.token_snapshot(token).graduated == true` 恒拒。
- 三处挂点核对：`on_factors_updated` 买腿分支 6.1（`buying_tokens`/`bought` 短路之后、observation/fpRetry/per-tick/debounce 之前）；`run_buy_evaluation`（因子/状态检查之后）；`evaluate_buy_path_inner`（最前，覆盖 `evaluate_buy_path`/resume/FP 重评）。三处一致，无遗漏入口（手工买不走本路径，保持用户手工语义）。
- **不过度拦截**：
  - 既有 JS 毕业竞态 parity 测试 `m5_orchestration_buy::buy_success_graduation_race_emits_graduation_sell`（monitoring 票 FA `graduated=true`）全量测试仍通过：monitoring 不含在守卫条件内，买入成功后仍按既有逻辑补毕业卖。
  - 独立 probe `qa_probe_normal_sold_token_can_rebuy_without_graduation`：普通卖腿卖出（`status=sold`、FA `graduated=false`）后可正常重买（trades 1→2→≥3），守卫未误伤回补/再买。
  - 独立 probe `qa_probe_b1_tick_sell_then_graduation_then_stale_tick_no_rebuy`：本 pump 内 tick 先触发卖腿（`graduation_sold_tokens` 未置位），随后 graduation op 仅置 FA `graduated=true`；随后 stale tick 被 `status=sold ∧ graduated` 拦下（验证第二条件），无重买/无买腿日志。
  - 正常毕业前 tick 卖腿、毕业全清、Flap 卖腿 E2E 与 orchestration 131 项测试全绿。

## 3. N1–N11 逐项核对

| 项 | 核对结论 | 代码/测试/探针证据 |
|---|---|---|
| **N1** both 单 pump | 闭合 | `HostedCollectorRuntime::build` `primary_platform = platforms.first()`；`BridgeCollector::pump` 仅主 wrapper 调 `shared.pump()`。committed `bridge_both_platform_pumps_shared_runtime_once_per_cycle`（两 transport poll=1/周期）；独立 probe `qa_probe_both_platform_single_pump_per_cycle_multi_cycle`（首周期排空四帧后，后续 2 周期 poll 增量各=1，events 队列每次清空，fourmeme token_create 生效）。tamper T3 → FAIL。 |
| **N2** start/rollback/CLI | 闭合（附 N-R2） | `BridgeShared::start` 仅 `rt.start()` 成功后才置 `started=true`；`CollectorRuntime::start` 记录 `started_idx`，失败时 `c.stop(None)` 回滚已启动 collector + `stop_event_writer()` + `started=false`；`AbstractEngine::run_main_loop -> Result<(), EngineError>`，任一 collector 失败回滚全部 collector 并返回 Err；`AbstractEngine::start` 失败置 `is_stopped/bridge_pump_halted/Stopped` 并向上返回 Err（CLI 走 `startup_fail` 写 failed + 释放锁）。测试：`bridge_start_failure_stays_fail_loud_on_retry`、`collector_start_failure_fails_loud_and_writes_failed`（断言 stderr、failed patch、lock 空、collector_starts=1）；独立 probe `qa_probe_start_failure_rolls_back_started_collector_and_writer`（四 meme 启动后 flap 端点缺 → fourmeme terminate/坏回滚=1、writer stopped=true、二次 start 再次尝试并失败=2、connect=2）；tamper T4/T4b → FAIL。**N-R2**：`AbstractEngine::start` 失败只复位内存状态，不自行写 experiment status（CLI 已写 failed；直接库调用方需自行落库）。 |
| **N3** writer 重开/runtime restart | 闭合 | `WssEventWriter::start` 清 `self.stopped=false`、重臂 retry timer；`stop` 仍幂等；`CollectorRuntime.stop_collectors` 清空 collectors 后置 `stopped_collectors=true`，再 `start()` 明确 `Err("...不支持同进程重启...")`。测试：`writer_f_stop_then_start_reopens_and_drains_retry_queue`（stop→start 排空队列 + 二次 stop 幂等）、`bridge_collector_runtime_restart_after_stop_is_fail_loud`；tamper T8/T11 → FAIL。 |
| **N4** stop 后静默 | 闭合 | `stop()` 置 `bridge_pump_halted=true`（`start()` 清 false）；`pump_host_cycle`/`pump_collector_host`/`pump_external_watcher` 顶部 early-return；`BridgeShared::stop_collectors` 清空 events 队列。测试 `bridge_stop_then_restart_is_fail_loud_and_post_stop_pump_is_noop`（stop 后入队事件不投递、queue 长度不变）；独立 probe `qa_probe_stop_clears_pre_stop_pending_and_halts_all_pumps`（**停前**已有 pending 在 stop 后=0，三个 pump 入口均 no-op，collectors_rc 空）；tamper T5 → FAIL。 |
| **N5** TokenPool 镜像 | 闭合 | 新增 `Collector::{seed_known_tokens, forget_known_token}`（默认 no-op）；`AbstractEngine::start` 在 `run_main_loop` 前 `seed_collector_token_pool_mirror()` 从引擎池播种（virtual/live 恢复均经 `restore_held_token_pool_state -> token_pool.add_token` 已核对）；`evict_stale_monitoring_tokens` 成功淘汰后 `forget_collector_token_pool_token`。测试 `bridge_token_pool_mirror_seeded_from_engine_and_forgotten_on_evict`（恢复票 tick 更新池价；淘汰后 token_create 重新添加）；tamper T9 → FAIL。 |
| **N6** 外盘泵序/钩子 | 闭合 | `EngineProdExternalMarketWatcher::pump`：`handle.pump(now)` 后先 `drain_subscribed()`→`handle_subscribed`（重锚）再 notifications→`on_client_notification`；返回 `Some(index)` 打 warn「watcher deferred quote-rate 回调未接线」；errors 队列按 `socket ... close code=` 分派 `on_client_close` / 其余 `on_client_error`。测试：`external_watcher_pump_feeds_subscribed_ack_before_same_pump_notification`（重锚日志先于通知错误日志）、`external_watcher_pump_wires_structured_close_hook`（「外盘 WSS 关闭」）；独立 probe：`qa_probe_external_watcher_pump_wires_structured_error_hook`（loopback 订阅返回 JSON-RPC error → `on_client_error` 日志「外盘 WSS 错误」含 subscribe_error 细节）、`qa_probe_external_watcher_pump_deferred_notification_warns`（启用 `deferred_quote_rate` 后 sync 日志触发 deferred warn）；tamper T7/T12 → FAIL。 |
| **N7** service-key fail-loud | 闭合 | `richer-supabase::SupabaseConfig::from_map_require_service_key` 仅认 `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`（trim 判空，错误文案含 service key/anon RLS）；`richer-collector::SupabaseDbClient::from_env`、`richer-engine::PostgrestStore::from_env` 改用；`richer-web` 自有配置与 `SupabaseConfig::from_map` anon fallback 保留（`richier-supabase` 单测仍通过）；`COLLECTOR_HOST_DB_CONFIG_ERROR` 文案同步。测试：`supabase_db_client_from_env_requires_service_key`（anon-only 拒 + service+anon 过）、CLI `production_ports_factory...` anon-only 拒；独立 probe `qa_probe_postgrest_store_from_env_requires_service_key`（PostgrestStore anon 拒/文含 SUPABASE_SERVICE_KEY 与 anon/service 接受并 trim URL）；tamper T6 → FAIL。低风险注记：require_service_key 仅 trim 判空后存原值（与既有 from_map 同风格），未发现误伤既有配置路径。 |
| **N8** 未知平台回落 | 闭合 | `resolve_collector_platforms`：精确 `both`/`flap`/`fourmeme`/`""` 不变；`gang` 或含 gang 立即 `UnsupportedPlatform`；其余按逗号拆分，**任一 part 不在 {fourmeme,flap,both}** 则回落 `[Fourmeme]`（含 `flap,pumpfun`），全已知列表仍展开。对照 JS `src/trading-engine/core/platforms.js::resolvePlatforms`（未知值→`['fourmeme']`）。测试：`collector_units::lifecycle_subscriptions_and_gang_fail_fast`（pumpfun/空/flap,pumpfun→fourmeme；flap,fourmeme 展开）、CLI `production_ports_factory...`（pumpfun→collector fourmeme；gang→COLLECTOR_HOST_PLATFORM_ERROR）。既有已知逗号列表展开为 M4 遗留扩展（JS 仅认精确值），非本轮回归。 |
| **N9** defer wallet 测试加强 | 闭合 | `bridge_resolver_two_phase_wallet_and_wss_bridge_loopback` 现断言 wallet map len=1、键=sender、router 0x…c3 不出现、`tick_count=1`、`factorsEmitted>=2`、`engine.metrics.factors_updated_count>=2`、`walletDeferredApplied=1`；新增 `bridge_two_phase_defer_wallet_sink_counts_only_resolved_sender`（价格段 wallet 空、wallet 段仅 sender、events=2）；独立 probe 覆盖异步合约 sender（钱包段晚于 graduation 仍仅两个 sender、无重买）。tamper T10（process_tick 恒 `defer_wallet:false`）→ committed loopback FAIL（前序 QA T6a 盲区已闭合）。 |
| **N10** 文档/合并 | **未闭合 FAIL** | **保留部分**：`collector-core.md §15.6`（M4 残余收口）与 `§15.7`（M5 B1+N 修复）并存；`external-market.md` r7 + r8 并存；`traders-live.md §14` 保留；`divergence.json` 与两父 diff 均空（未改），新候选 `DIV-M5-B1-ORDER` / `DIV-M5-N7-SERVICEKEY` 记在 `collector-core§15.7` N10 条；源码头注 `lib.rs`/`cli/engine.rs`/`engine/{fourmeme,flap}.rs`/`collector_bridge.rs`/`collector_host.rs`/`wss_event_writer.rs` 与实现一致（历史常量注释已标历史占位）。**失败部分**（N-R1，见 §8）：合并结果的 `README.md` M5 附录标题已更新为「独立 QA FAIL B1 + N1–N11 → 修复分支 fix/m5-bridge-b1n 待复验」，但正文三节（`独立 QA 首轮结论`、`QA B1 + N 修复`、`残留缺口（诚实，修复后更新）`）被合并冲突解回退为父提交旧正文：保留「独立 QA 尚未开始/未 PASS（in_QA）」及已闭合缺口（TokenPool 镜像未同步 / host ops 在 pump 末尾 / 外盘未接 close-error / stop 后重启未重开 writer）与旧计数 5+2/21/93/839；另 README 15/43/44/169/178 多处仍写 bridge in_QA；`collector-core §15.7` N10 条与 `traders-live §14` 仍写「见 §15.5/§15.6」（合并后 M5 修复已重编号为 §15.7）。 |
| **N11** timing residual | 留档属实 | `collector-core §15.7` 与 `traders-live §14` 明确 50ms 轮询 + 先 timers 后 pump_host 批次差未量化、无 182 影子；`intervals.rs` 未改轮询频率（仅失败传播）；本次复验无真实时延实测。README 旧附录该段随 N-R1 丢失但 requirements 行 30/31 仍列 N11。 |

## 4. 独立 probe（临时测试，测后已恢复工作树）

命令示例：
```text
cargo test --manifest-path /private/tmp/qa-m5-bridge-reverify/rust/Cargo.toml \
  -p richer-engine --test m5_collector_bridge qa_probe_ --offline -- --test-threads=1
cargo test --manifest-path /private/tmp/qa-m5-bridge-reverify/rust/Cargo.toml \
  -p richer-engine --test m5_external_watcher_pump qa_probe_ --offline -- --test-threads=1
```
实际结果：**10 passed / 0 failed**（`m5_collector_bridge` 8 项 + `m5_external_watcher_pump` 2 项）。

| # | probe | 覆盖 | 结果/关键断言 |
|---|---|---|---|
| P1 | `qa_probe_b1_tick_sell_then_graduation_then_stale_tick_no_rebuy` | 同 pump tick 卖腿 → graduation → 后续 stale tick（`graduation_sold_tokens` 未置位、仅 FA graduated） | PASS：日志含「触发卖出策略」、无「毕业事件驱动全清」；trades=2；`graduation_sold_tokens` 不含 token；stale tick + 冷却后驱动不重买、无「触发买入策略」 |
| P2 | `qa_probe_normal_sold_token_can_rebuy_without_graduation` | 无毕业普通卖出后可重买（守卫不误伤） | PASS：卖腿后 status=sold，冷却后新 tick 触发重买 status=bought、trades≥3 |
| P3 | `qa_probe_async_defer_wallet_tick_before_graduation_no_rebuy` | 真实 loopback WS + 合约 sender 异步 `eth_getTransactionByHash`；tick(1.5x)+graduation 同 pump，钱包段晚于毕业 | PASS：价格段先判卖（sold）且无毕业全清；`walletDeferredApplied` 1→2；wallet map 恰 2 个 resolved sender（router 两个地址未计入）；`factorsEmitted>=4`；后续驱动不重买 |
| P4 | `qa_probe_bridge_events_exactly_once_no_dup_or_loss` | 同 pump 两 tick、空 pump、下一次 tick | PASS：factors_updated_count delta=2/0/1，ticksProcessed/factorsEmitted delta=2，桥队列泵后=0 |
| P5 | `qa_probe_stop_clears_pre_stop_pending_and_halts_all_pumps` | 停前已入队 pending 清空 + 三入口 halt | PASS：stop 后 events_handle=0，`pump_host_cycle`/`pump_collector_host`/`pump_external_watcher` 均不投递，collectors_rc 空 |
| P6 | `qa_probe_both_platform_single_pump_per_cycle_multi_cycle` | both 平台多周期 pump + 一次 token_create | PASS：首周期 flap(空队列) poll=1；后两周期两 transport poll 增量各=1；队列每轮清空；fourmeme token 入池 |
| P7 | `qa_probe_start_failure_rolls_back_started_collector_and_writer` | both 平台：fourmeme 启动成功、flap 端点缺失失败 | PASS：fourmeme connect=1→terminate/rollback=1，writer.stopped=true；二次 start 仍 Err 且 connect=2、terminate=2 |
| P8 | `qa_probe_postgrest_store_from_env_requires_service_key` | PostgrestStore anon-only/服务 key | PASS：anon-only Err 含 SUPABASE_SERVICE_KEY+anon；service+anon 接受且 URL 去尾斜杠、key 正确 |
| P9 | `qa_probe_external_watcher_pump_wires_structured_error_hook` | 外盘 subscribe JSON-RPC error → on_client_error | PASS：日志含「外盘 WSS 错误」及 `subscribe_error`/细节 |
| P10 | `qa_probe_external_watcher_pump_deferred_notification_warns` | 启用 deferred_quote_rate 后 sync 日志 | PASS：日志出现「watcher deferred quote-rate 回调未接线」 |

## 5. 测试计数、告警与静态扫描

```text
$ source "$HOME/.cargo/env" && cargo test --manifest-path /private/tmp/qa-m5-bridge-reverify/rust/Cargo.toml \
    -p richer-collector -p richer-engine -p richer-cli --offline
EXIT=0
97 suites / 894 passed / 0 failed / 0 ignored

# 关键套件（与作者声称逐项对齐；括号为实际合并树计数）
m5_collector_bridge 14、m5_external_watcher_pump 4、m5_engine_cli 22、
collector_units 30、writer_backfill_units 11、m5_prod_adapters 30、
m5_live_wallet 15、orchestration 10 套合计 131（19+8+17+7+16+11+7+9+21+16）
# prod_adapters = 38（作者声称 35；main 在分支基线 b1dd6ab15 后经 0991c6056 等新增测试）
# 总套件 93→97、passed 877→894 为合并带入 main 自 b1dd6ab15 后新增测试（如 prod_adapters +3、m3_gmgn_http 等）

$ cargo test -p richer-supabase --offline
EXIT=0；3 suites / 15 passed / 0 failed / 0 ignored

$ RUSTFLAGS="-D warnings" cargo check --workspace --tests --offline
EXIT=0；warning 计数 0，error 计数 0
```

- 静态扫描：对本提交 18 个改动生产 `.rs` 文件 **新增行**（`git diff -U0` 过滤 `+` 行，排除 tests）扫 `unwrap(` / `expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `unsafe` / `SystemTime` / `.round()`：**0 命中**（`richer-supabase/src/lib.rs` 内联 `#[cfg(test)]` 旧 `unwrap` 不在新增行；`traits.rs` 文档注释中 `SystemTime` 字样非用法）。
- 依赖：`git diff` 两父均无 `rust/Cargo.toml` / `rust/crates/*/Cargo.toml` / `rust/Cargo.lock` 变更——无新增外部 crate、无依赖图改动。

## 6. tamper 反证（临时改生产文件→定向测试→`git checkout --` 恢复；全部恢复后工作树干净）

| # | tamper | 目标测试 | 结果 |
|---|---|---|---|
| T1 | `apply_host_cycle_events` 恢复旧序（先全部 Op 再 FactorsUpdated） | committed `m5_collector_bridge::bridge_same_pump_tick_before_graduation_evaluates_tick_before_sell` + 独立 P1 | **CAUGHT(FAIL)**（两者均 FAIL） |
| T2 | `token_buy_blocked_by_graduation` 恒 false | committed `bridge_stale_tick_after_graduation_same_pump_does_not_rebuy` + 独立 P1 | **CAUGHT(FAIL)**（两者均 FAIL） |
| T3 | `BridgeCollector::pump` 去掉 primary 判断（both 双 pump） | committed `bridge_both_platform_pumps_shared_runtime_once_per_cycle` + 独立 P6 | **CAUGHT(FAIL)**（两者均 FAIL） |
| T4 | `BridgeShared::start` 先置 `started=true` 再 `rt.start()` | committed `bridge_start_failure_stays_fail_loud_on_retry` | **CAUGHT(FAIL)** |
| T4b | `run_main_loop` 吞掉 collector 启动错误（返回 Ok） | committed `m5_engine_cli::collector_start_failure_fails_loud_and_writes_failed` | **CAUGHT(FAIL)** |
| T5 | `stop()` 不置 `bridge_pump_halted` | committed `bridge_stop_then_restart_is_fail_loud_and_post_stop_pump_is_noop` | **CAUGHT(FAIL)** |
| T6 | `from_map_require_service_key` 接受 ANON fallback | committed `collector_units::supabase_db_client_from_env_requires_service_key` | **CAUGHT(FAIL)** |
| T7 | 外盘 pump 通知先于 subscribed ack | committed `m5_external_watcher_pump::external_watcher_pump_feeds_subscribed_ack_before_same_pump_notification` | **CAUGHT(FAIL)** |
| T8 | `WssEventWriter::start` 不清 `stopped` | committed `writer_backfill_units::writer_f_stop_then_start_reopens_and_drains_retry_queue` | **CAUGHT(FAIL)** |
| T9 | `forget_known_token` 改为 no-op | committed `bridge_token_pool_mirror_seeded_from_engine_and_forgotten_on_evict` | **CAUGHT(FAIL)** |
| T10 | `process_tick` 忽略 `defer_wallet`（恒 false） | committed `bridge_resolver_two_phase_wallet_and_wss_bridge_loopback` | **CAUGHT(FAIL)**（前序盲区 T6a 已闭合） |
| T11 | `CollectorRuntime::start` 接受 stop 后原地重启 | committed `bridge_collector_runtime_restart_after_stop_is_fail_loud` | **CAUGHT(FAIL)** |
| T12 | 外盘 close 钩子禁用（全走 on_client_error） | committed `external_watcher_pump_wires_structured_close_hook` | **CAUGHT(FAIL)**（注：独立 P9 error 分支探测在同 tamper 下仍 PASS，符合预期） |

- 结论：13 次/12 类 tamper 全部被 committed 测试捕获；其中 T1/T2/T3 同时被本次独立 probe 捕获，证明 probe 非“只读作者测试”的复现。

## 7. 作者残留诚实核对

| 作者声明/文档声明 | 核对结论 | QA 证据 |
|---|---|---|
| `check_production_network_prereqs` 未接 CLI | **属实** | grep 仅定义与 mod 导出，无调用；README/collector-core 留档 |
| collector `TickHooks` 仍 `NoopHooks` | **属实** | `collector_bridge.rs:882 hooks_factory -> NoopHooks` |
| `wait_token_idle` 即时检查且引擎未消费 | **属实** | `BridgeSenderResolver::wait_token_idle` 忽略 deadline 调 `wait_token_idle_immediate`；grep 引擎无调用方 |
| 外盘 SubAck 超时不发 `ClientEvent` | **属实（M4 既有）** | collect 侧未改；external-market spec r7/README 留档 |
| 无真实外网/DB/真实 key/真实发单、无 182 影子 | **属实** | 全部新增测试 loopback/注入 fake；本 QA 同样零真实网络/发单；工作树仅本地 fake 测试 |
| 不构成 M4/M5 Gate | **属实** | README/spec 明确不标 Gate；无 182 影子/真实链上签名广播/实盘验收 |
| N10「README M5 附录恢复并更新」 | **不属实（合并后丢失）** | `ed46705a2` README M5 附录为旧正文（见 §8 N-R1）；分支 `772055e78` 版本才含新三节 |
| 新候选未入 `divergence.json` 记在 spec | **属实** | `divergence.json` 两父 diff 空；`DIV-M5-B1-ORDER` / `DIV-M5-N7-SERVICEKEY` 仅见 `collector-core §15.7` N10 条 |

## 8. 发现列表

### B（阻断）
- **无代码/行为阻断**。B1（原 QA 阻断）已有效闭合。

### N（非阻断 / 但 1 项影响 N1–N10 闭合口径）
- **N-R1（N10 未闭合 — 文档合并回归，本次判 FAIL 的唯一原因）**：`ed46705a2`（合并提交）的 `docs/rust-migration/README.md` M5 附录把分支 `772055e78` 新增/更新的三节正文（`独立 QA 首轮结论`、`QA B1 + N 修复`、`残留缺口（诚实，修复后更新）`）回退为第一父 `67f64f405` 的旧 4 条正文，导致 README 内部自相矛盾：
  - 标题写「独立 QA FAIL B1 + N1–N11 → 修复分支 fix/m5-bridge-b1n 待复验」，正文却写「独立 QA 尚未开始/未 PASS（in_QA）」；
  - 旧「残留缺口（诚实）」仍列已闭合项：TokenPool 桥镜像未与恢复/淘汰同步、host ops 在 pump 末尾应用、外盘未接 `on_client_close/on_client_error`、同进程 stop 后重启未重开 writer；
  - 测试计数仍为旧值（`m5_collector_bridge` 5、`m5_external_watcher_pump` 2、`m5_engine_cli` 21、93 suites/839 passed）；README 15/43/44/169/178 行也残留 bridge `in_QA` 表述；
  - 合并重编号后交叉引用错位：`collector-core.md §15.7` N10 条写「本 §15.5/15.6」（应为 §15.5/§15.7），`traders-live.md §14` 写「见 collector-core §15.5/§15.6」（应为 §15.5/§15.7）。
  - 影响：不影响代码运行/测试/语义；但违反「N10 文档/README/spec 合并无回归」验收与「作者声称 README 已恢复」的核对。修复：以 `772055e78` 的 README M5 附录正文为准重新合并（保留父提交 M3/M4/M6 附录与 M4 残余收口节），同步更新全 README 的 M5 bridge 状态（避免旧 in_QA）与两处 § 引用；文档级复验即可。
- **N-R2（低风险）**：`AbstractEngine::start()` 在 collector start 失败时只复位内存状态（`is_stopped=true/bridge_pump_halted=true/status=Stopped`）并返回 Err，未自行调用 `update_experiment_status("failed"/"stopped")`；CLI `run-engine` 路径经 `startup_fail` 已写 failed 并释放锁（测试覆盖），但直接作为库调用引擎的宿主需自行落库状态。非生产 CLI 路径问题。
- **N-R3（低风险配置细节）**：`from_map_require_service_key` 仅对 SERVICE_KEY 做 `trim().is_empty()` 判空、存库保留原值（若 env 带首尾空白会进请求头）；与既有 `from_map` 一致，未发现误伤。建议后续统一 trim。
- **N-R4（既有观察）**：`resolve_collector_platforms` 对已知值逗号列表（如 `flap,fourmeme`）仍做展开，为 M4 遗留扩展；JS `resolvePlatforms` 仅认精确值。未知/混合未知的回落已按 N8 对齐 JS，不构成本轮回归。
- **N-R5（既有/范围）**：N11 timing（50ms 轮询 + 先 timers 后 pump）仍未在 182 实测；异步两阶段钱包段相对 graduation 的到达序依赖买侧守卫（已 probe 覆盖）；无真实外网/DB/key/发单/182 影子。与作者留档一致，非本轮新增。

## 9. 结论与建议

- **结论：FAIL（scope-limited：B1/N1–N10 复验；不构成 M4/M5 Gate）**。
- **通过面**：B1 阻断已闭合（统一有序事件流 + 买侧守卫 + 3 个 committed 回归 + 10 项独立 probe + tamper T1/T2）；N1–N9 全部闭合（代码、测试、probe、tamper 均有证据）；N11 留档属实；合并树全量测试 97 suites/894 passed/0 failed/0 ignored、`richer-supabase` 3/15、`-D warnings` 0 警告、生产新增行禁用模式 0 命中、无新 crate；作者绝大多数残留声明诚实。
- **阻断口径的未闭合项**：仅 **N-R1/N10 文档合并回归**（README 丢失分支 M5 附录新三节并残留旧 in_QA + 已闭合缺口描述 + 两处 spec 交叉引用错位）。修复 README/spec 文档合并后建议做文档级复验即可转 PASS；无需重跑代码测试（但建议保留本次探针/tamper 记录）。
- **Gate 状态**：本报告不构成 M4 Gate 4 或 M5 Gate 5 完成；无真实 ANKR/DB/key/发单/182 影子对拍，SIGINT 未实现，M5/M4 其余残余照旧待 Gate 前收口或留档。

---

### 附：关键命令与清理
```text
worktree: git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m5-bridge-reverify ed46705a2
tests:    cargo test --manifest-path /private/tmp/qa-m5-bridge-reverify/rust/Cargo.toml -p richer-collector -p richer-engine -p richer-cli --offline
supabase: cargo test --manifest-path /private/tmp/qa-m5-bridge-reverify/rust/Cargo.toml -p richer-supabase --offline
check:    RUSTFLAGS="-D warnings" cargo check --manifest-path /private/tmp/qa-m5-bridge-reverify/rust/Cargo.toml --workspace --tests --offline
probes:   临时追加 qa_probe_* 到 rust/crates/richer-engine/tests/{m5_collector_bridge,m5_external_watcher_pump}.rs（10 项全过）→ git checkout -- 恢复
tamper:   /private/tmp/qa_m5_reverify_tamper.py（逐项 patch→定向 cargo test→git checkout 恢复；13 次全部 CAUGHT）
cleanup:  删除临时 probe、config/strategy-packs 副本、临时日志/脚本与 rust/target；报告分支 qa/m5-engine-collector-bridge-reverify 只含本报告
```
