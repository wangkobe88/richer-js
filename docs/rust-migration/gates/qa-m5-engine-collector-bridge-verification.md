# QA 独立验证报告：M5 引擎↔collector 宿主桥 + 外盘 watcher 事件泵最小闭环（`9958be24e` / `56d2cd3fd`）

- 验证人：rm-qa（独立验证；独立 probe + tamper 反证，不只看提交内测试）
- 日期：2026-12-25
- 被测提交：main HEAD `9958be24e33397ed9ae8831f9a0567dbbe675c16`（双父合并：第一父 `824679b4497303f569592263e37e19743791699e`，第二父 `56d2cd3fdd6d2d12cb33796d8d097d836ad56e31`，分支 `feat/m5-engine-collector-bridge`）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m5-bridge 9958be24e`（HEAD 固定 `9958be24e`；未改 main；未 push；未碰 Desktop 仓库）
- 报告分支：`qa/m5-engine-collector-bridge`（基于 `9958be24e`；只提交本报告，不 push）
- 环境：macOS Darwin 24.1.0（arm64）；`rustc`/`cargo` 1.100.1；`cargo --offline`；零真实外网/DB/真实 key/真实发单（仅 loopback TCP/HTTP/WS 与注入 fake）；测试期临时复制主仓未跟踪 `config/strategy-packs/`（180K）后删除；独立 probe 文件（`rust/crates/richer-engine/tests/qa_m5_probe.rs`、`rust/crates/richer-cli/tests/qa_m5_cli_probe.rs`）测后删除；报告只含本文件。
- **结论：FAIL（范围限定：桥接最小闭环；不构成 M4/M5 Gate）** —— 核心桥接装配基本成立且测试/静态检查全绿，但独立 probe 复现 1 项阻断 **B1**：`pump_host_cycle` 把 `CollectorHostOp::Graduation` 等回调 op 全部应用在 FA `factorsUpdated` 事件 drain 之前，单个 pump 内「tick + 毕业」同批到达时，虚拟引擎先毕业卖出、再用该 tick 的过期因子事件进入买腿分支并**再次买入已毕业代币**（probe：sold → bought，trades 2 / signals 2；无毕业对照 0 trades）；与 JS「tick factorsUpdated 先于毕业回调同步处理」语义分叉，破坏毕业卖出闭环正确性。另记录 11 项非阻断 N（含 both 平台每轮双倍 pump、start 失败后 started 标志卡死、stop 后 restart writer 非 fail-loud、外盘 ack/通知队列顺序、测试盲区等）与合并遗漏 README M5 附录。修复 B1 并复验前不建议判 PASS。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 被测合并提交 | PASS（代码合并完整；仅 doc 遗漏） | 双父合并 `824679b44` + `56d2cd3fd`；`git diff 824679b44 9958be24e` 19 文件 +3866/-47；**`docs/rust-migration/README.md` 的 feature 侧 M5 附录被合并冲突解掉**（见 N10） |
| 桥接设计/所有权（FA/ops/stop/factory） | 基本 PASS（附 N） | 唯一 `SharedFa`（`Rc<RefCell<FactorAggregator>>`）单线程喂食；两阶段 defer wallet 语义实测正确（probe 5）；`CollectorHostOp` FIFO 入引擎池/回调；stop 红线 `eventWriter → senderResolver → collectors` 两路径保持且直接端口幂等；`ProductionPortsFactory` 非 dry-run 真实装配 fourmeme/flap/both，构造期零 I/O 实测；缺 DB/gang fail-loud；`ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 不再由生产路径返回 |
| 外盘 pump | 基本 PASS（附 N） | `EngineProdExternalMarketWatcher::pump` → 通知/ack/错误 → `drain_price_events` → `on_external_market_price`；loopback 实测池级订阅（仅持仓票 pair，绝不 factory/router）、ack 重锚、24.999% 不卖/恰 25% 卖、清仓 disarm；mock live trader（FakeLiveTraderFactory）无真实发单 |
| **B1 毕业/因子泵序** | **FAIL（阻断）** | 独立 probe：同 pump 内 tick factorsUpdated 被延后到 Graduation op 之后 → 毕业卖出后进入买腿分支 → 重买毕业票；对照无毕业 0 交易 |
| 测试计数 | PASS（与作者声称一致） | `cargo test -p richer-collector -p richer-engine -p richer-cli --offline`：**93 suites / 839 passed / 0 failed / 0 ignored**；`prod_adapters` 35、`collector_units` 29、`m5_prod_adapters` 30、`m5_live_wallet` 15、`m5_engine_cli` 21、orchestration 10 套 131、`m5_collector_bridge` 5、`m5_external_watcher_pump` 2 |
| 告警/静态扫描 | PASS | `RUSTFLAGS="-D warnings" cargo check --workspace --tests --offline` exit 0、0 warning；改动生产文件 `unwrap/expect/panic/unsafe/SystemTime/.round()` **0 命中**；仅 workspace 内部 path dep `richer-cli → richer-collector`（`Cargo.lock` +1，无新外部 crate、无循环） |
| 独立 probe（6 项） | 全部执行 | 6 项中 5 项验证通过/FINDING 复现：毕业泵序（B1）、both 双 pump（N1）、post-stop pump（N4）、writer restart（N3）、两阶段 defer（PASS）、生产工厂零 I/O/fail-loud（PASS + N2/N7/N8） |
| tamper 反证（11 次/10 类） | 9 类 committed 捕获；1 类 committed 盲区被独立 probe 捕获 | T1–T5/T7–T10 被 committed 测试判 FAIL；**T6 defer_wallet 退化 committed 测试未捕获**（N9），独立 probe 捕获 |
| 作者残留核对 | 基本属实（1 项严重度被低估） | 10 条残留逐条核对；残留 6「host ops 在 pump 末尾写序略异」实际包含 B1 业务顺序错误；其余属实/补充 N |
| **M4/M5 Gate** | **未完成/未获批** | 本次仅验证 M5 桥接最小闭环；无真实 ANKR 外网/真实 DB/真实 key/真实发单/182 影子对拍；不构成 M4 Gate 4 或 M5 Gate 5 |

## 1. 环境、提交与工作树

```text
$ git -C /Users/nobody1/Codes/richer-js rev-parse HEAD
9958be24e33397ed9ae8831f9a0567dbbe675c16

$ git rev-list --parents -n 1 9958be24e
9958be24e33397ed9ae8831f9a0567dbbe675c16 824679b4497303f569592263e37e19743791699e 56d2cd3fdd6d2d12cb33796d8d097d836ad56e31

$ git -C /private/tmp/qa-m5-bridge rev-parse HEAD
9958be24e33397ed9ae8831f9a0567dbbe675c16
```

- 合并变更：19 文件 / +3866 / -47；生产代码 11 文件 + 测试 3 文件 + 3 份 spec 附录 + `Cargo.lock`/`Cargo.toml`。
- 特性分支提交 `56d2cd3fd` 另含 `docs/rust-migration/README.md`（+7 行 M5 附录）；合并后 `git diff 824679b44 9958be24e -- docs/rust-migration/README.md` 为空（被合并解掉），README 第 165 行仍写 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` fail-loud（见 N10）。
- 测试环境：首轮未复制主仓未跟踪 `config/strategy-packs/` 时 `richer-cli --test tools_cli7::strategy_cli_js_oracle_parity` 因缺该资产失败（工作树无 untracked），从主仓复制（180K）后全量通过；属工作树资产问题，非本提交回归；测后已删除副本。

## 2. 桥接设计与所有权核对

### 2.1 共享 FA / 两阶段 defer wallet / factorsUpdated
- 唯一实例：`richer-engine/src/abstract/collector_bridge.rs::SharedFa` 持 `Rc<RefCell<FactorAggregator>>`；`SharedEngineFa` 实现 `EngineFa`/`PremiseState`/`HardExitView`，`BridgeFactorSink` 实现 collector `FactorSink`；engine 与 collector 读写同一实例。`CollectorRuntime::build` 在 resolver 无 provider factory 时自动注入 `http_provider_factory()`（N7 旧修复保持）。
- 两阶段语义：`BridgeFactorSink::process_tick` 透传 `defer_wallet` 到 `ProcessOptions`；`apply_wallet_tick` 透传 `price_accepted`、`include_quote_token`（FM true / FL false，与 JS 14/13 键一致）；`register_token` 映射 platform/created_at/creator/create_tx_hash；`set_launch_price_bnb` 直连；`offers/funds_bnb/vt` 刻意不传与 JS 注释一致。独立 probe 5：价格段后 `_wallet_net_tokens` 为空，wallet 段后仅 resolved sender 计 1 次、router trader 不计数、`walletDeferredApplied=1`、两段各 emit 一次 `factorsUpdated`（事件总 2）。
- 事件队列：提交测试 `bridge_resolver_two_phase_wallet_and_wss_bridge_loopback` 走 loopback WS + 同连接 `eth_getTransactionByHash` WSS bridge，验证 sender 解析与两阶段落地；`bridge_backfill_token_create_only_enqueues_wss_events` 验证 backfill 只入 `wss_events`（不入池/不写 experiment_tokens/不建 FA state）。
- 锁/并发/重入：全单线程 `Rc<RefCell>`（collector transport 线程仅入队，不回调 FA）；`SharedFa` 每次 borrow 短、无跨回调重入；`pump_host_cycle` 先 drop `collectors_rc` borrow 再应用 ops / drain FA；未发现死锁/RefCell 重入/丢更新路径（代码审阅 + 6 probe + 全量测试）。
- **偏差**：FA `factorsUpdated` 与 host ops 的相对顺序不是 JS 同步顺序——见 B1。

### 2.2 TokenPool + 回调有序 `CollectorHostOp`
- `BridgeTokenPoolSink`（`known` 镜像 `HashSet`）产 `TokenPoolAdd/TokenPoolUpdatePrice`；`BridgeCallbacks` 产 `TokenCreate/BackfillTokenCreate/Graduation/QuoteSet`；`apply_collector_host_ops` 顺序应用；collector 创建时先 `factor.registerToken`→`pool.addToken`→`onTokenCreate`，桥队列顺序与之一致；`has_on_quote_set = platform == "flap"`、`has_on_tick = false`（因子走 FA 事件）。
- 独立 probe 3/4：`pump_host_cycle` 每轮调用 collector pump 一次并 FIFO drain op；stop 后 engine 清空 `collectors_rc`，后续额外 `pump_host_cycle` 不再调用 collector pump、后续入队的 `TokenPoolAdd` 不再应用（`pump_calls=3 token_in_pool=false`）。但已入 FA 的待 drain 事件在 stop 后显式 pump 仍会投递（`factors_updated_delta=1`，见 N4）。
- **偏差/残留**：`known` 从空起、不随引擎恢复/淘汰同步（N5，作者已声明）；`pump_collector_host` 对 both 平台每个 wrapper 都调用 `shared.pump()` 导致双倍 pump（N1，独立 probe 证实）；Graduation op 先于同 pump tick 因子事件（B1）。
- TokenPool 镜像未同步的实际影响：引擎恢复（`recover.rs`）直接把持仓 token `add_token` 到引擎 `token_pool` 并 `fa.register_token`；桥 `known` 不含它们 → 后续 tick 的 `pool.updatePrice` 被 `get_token=false` 跳过（不影响 FA/策略因子；交易路径只用 FA 因子与 PM 持仓，不读 `token_pool.current_price`；仅监控/UI 价格可能陈旧）；若重复收到 token_create，引擎 `TokenPool::add_token` 因 `contains_key` 返回 false，不会双加/重置状态；无止损漏路径（卖腿用 FA）。故非阻断 N5。

### 2.3 共享 writer/resolver 单例与 stop 红线
- `ProductionPortsFactory` 创建单一 `SharedDbClient` + 单一 `WssEventWriter`（`EventWriterHandle`）+ 单一 `SenderResolver`（`senderResolve` 来自 base config，与 JS `baseConfig.senderResolve` 一致）注入 `CollectorRuntime::build`；桥复用同一 handle 暴露 engine `EventWriterHandle`/`SenderResolverHandle`。
- `AbstractEngine::stop` 顺序：`event_writer.stop → sender_resolver.stop → collectors.stop`（`lifecycle.rs:1518-1536`），且 `if is_stopped return` 早退；`CollectorRuntime::stop()` 拆为 `stop_event_writer → stop_sender_resolver → stop_collectors`（`collector_host.rs:277-329`），与 M4 原顺序一致；`BridgeEventWriter::stop` 直接 `WssEventWriter::stop`（内部 `stopped` 守卫幂等）；`stop_sender_resolver` 保留 resolver 供 `stop_collectors` 传 `Collector::stop(Some(r))` 排空残余行；重复调用各步幂等。
- 独立 probe 3 验证 stop 清空 collector 后不再 pump；committed `bridge_engine_stop_drives_writer_resolver_collectors_order_and_idempotent` 用回退队列 + pending resolver 行验证 writer 落 `wss_events` 先于 collector flush `wss_price_ticks`；`prod_adapters::collector_runtime_stop_order_writer_then_resolver_then_collectors` 验证 runtime 步序；tamper T1（engine 顺序反转）与 T10（runtime 顺序反转）均被 captured。
- 说明：`AbstractEngine::stop` 的第二次 stop 实际是 `is_stopped` 早退（不做端口二停）；直接端口幂等性由代码审阅 + probe 4（writer stop 守卫）确认，无测试直接重复调用桥端口。
- `force_reconnect`：`BridgeCollector::force_reconnect` → `CollectorRuntime::force_reconnect_platform(platform)` 只踢目标平台并 `pump_ws` 推出重连；committed E2E 断言日志「强制重连（断流守护触发）」出现。
- 异常启动：`BridgeShared::start` 先置 `started=true` 再 `rt.start()`；若 `rt.start()` 返回 Err（如缺 WS 端点），后续 start 静默返回 Ok（N2，probe 实测）；`AbstractEngine::run_main_loop` 对 collector start 错误只 `log_error` 后继续（N2）。
- 同进程 stop→restart：`WssEventWriter::stop` 置 `stopped=true` 但不清 `started`；再 `start()` 因 `next_retry_at=None` 置 `started=true` 且 `stopped` 仍 true → `pump_timers` 永远早退，重试队列卡死；且 `stop_collectors` 已清空 collectors，重启无非重建路径（N3，probe 4 实测 `started=true stopped=true queue=1 inserts=0`）。非 fail-loud，但生产 CLI 单启停、残留已声明。

### 2.4 主循环 pump / trait no-op 兼容
- `Collector` trait 新增 `pump()`/`drain_host_ops()` 默认空实现；`ExternalMarketWatcher` 新增 `pump()`/`drain_price_events()` 默认空；既有 fake/测试无需改动且全量 93 suites 通过（含 10 套 orchestration 131）。
- `RealRunLoop` 每轮（50ms）先弹 due engine timer，再 `engine.pump_host()`（替代原 `drain_fa_events()`）；`pump_host_cycle = pump_collector_host (collectors pump → drain ops → apply ops) → pump_external_watcher (pump → drain price → on_external_market_price) → FA drain_events → on_factors_updated`。`m5_engine_cli::real_run_loop_pumps_collector_host_each_iteration` 断言 fake collector pump > 0。
- **频率/顺序**：both 平台每轮 runtime 被双 pump（N1）；50ms 轮询 + 先 timers 后 pump 的时序与 JS 事件驱动存在最多 50ms 批次差（作者未量化，无 182 影子）；host ops 全部先于 FA drain 造成 B1。
- `CollectorRuntime::pump` 内部：transport → route_unmatched → collector timers → resolver timers/resolved route → writer retry；probe + 代码审阅未发现重入/丢行；writer/collector tick buffer 落库顺序在 stop 时由红线上测锁定。

### 2.5 `ProductionPortsFactory` / 外盘 factory / fail-loud / 依赖
- 非 dry-run 真实装配：
  - `platform` → `resolve_collector_platforms`：`both`→[fourmeme, flap]、`flap`、`fourmeme`/空→[fourmeme]、`gang`（及逗号含 gang）→ `COLLECTOR_HOST_PLATFORM_ERROR`；**未知非 gang 值（如 `pumpfun`）回落 [fourmeme]**（与 JS `resolvePlatforms` 一致，非 fail-loud，N8）。
  - `full_config` 按平台 `merged_ws_config(base_root, section_key, experiment config)` 组装；`SupabaseDbClient::from_env` 缺失/非法 → `COLLECTOR_HOST_DB_CONFIG_ERROR`（fail-loud；测试 + 独立 probe 验证无 `UnavailableDb` 降级）；`SharedDbClient` 单实例共享两 collector/writer；`senderResolve` 仅 base config（同 JS）。
  - `ProdExternalMarketFactory` 非 dry-run 装配；`dry_run=true` 保持 `collectors=[]`、`event_writer/sender_resolver=None`、`UnavailableExternalMarketFactory`（create → `WSS_TRANSPORT_UNAVAILABLE`）。
  - `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` grep：仅常量定义 + lib.rs 注释；生产路径不再返回；`WSS_TRANSPORT_UNAVAILABLE` 仅显式占位/dry-run。`production_db_factory_from_env` 静默 `UnavailableDb` 保留但生产工厂不使用。
  - `richer-cli/Cargo.toml` 仅新增 `richer-collector = { path = "../richer-collector" }`；collector Cargo/src 不依赖 engine/cli（grep 无）；`Cargo.lock` 仅 +1 依赖行；无新外部 crate，无循环，workspace check 通过。
- 独立 probe `qa_probe_prod_factory_construction_zero_io_and_fail_loud`：
  - PATH 前置 fake `curl`/`openssl`（任何 spawn 写 marker），loopback 监听器检测任何连接；用仓库 `config/default.json` + 显式 loopback env 构建 fourmeme/flap/both + `external_market_factory.create()`：全部成功；`marker` 不存在、loopback `accept` WouldBlock、Postgrest transport 请求数为 0（**构造期零连接/零 curl spawn/零 DB HTTP**）。
  - dry-run（空 env）：成功、空 collectors、external factory `WSS_TRANSPORT_UNAVAILABLE`；
  - 缺 DB env 非 dry-run：`COLLECTOR_HOST_DB_CONFIG_ERROR`；gang / `fourmeme,gang`：`COLLECTOR_HOST_PLATFORM_ERROR`；
  - **anon-only**（`SUPABASE_URL`+`SUPABASE_ANON_KEY`，无 SERVICE_KEY）：`SupabaseConfig::from_map` 回退 ANON → build 成功（N7）；
  - **缺 ANKR_WS_URL**（有 DB）：build 成功（无 preflight）；`collectors[0].start()` Err「缺少 ankr WSS 端点」；第二次 `start()` 返回 `Ok(())`（N2）。

## 3. 外盘 watcher 事件泵核对

- 适配器 `richer-engine/src/abstract/live/adapters/prod/external_market.rs`：`EngineProdExternalMarketWatcher` 包装 M4 `build_production_watcher` + `WatcherClientHandle`；`pump()` 调 `handle.pump(clock.now_ms())` → 通知逐个 `on_client_notification` → `drain_subscribed` → `handle_subscribed`（重锚）→ `drain_errors` 记 warn；`on_price` 闭包入 `Rc<RefCell<VecDeque>>`，`drain_price_events()` 消费并映射 `PriceEvent` → `ExternalPriceEvent`（`price_bnb: Decimal.value_of()` 字符串，保留精度）；`pump_host_cycle` 随后调用 `on_external_market_price`。
- 池级订阅红线：committed `m5_external_watcher_pump::external_watcher_prod_factory_loopback_swap_trailing_exit_and_pool_scope` loopback HTTP RPC（池发现）+ loopback WS；断言仅 1 条 `eth_subscribe logs`，`address == pair`，不等于 `BSC.v2_factory`/`v2_router`（绝不订全局池/工厂/路由）。
- 订阅 ack 重锚：`drain_subscribed` 修复 M4 缺口（`ClientEvent::Subscribed` 入队）；测试断言「重锚 」日志 ≥2（watch 初始锚 + ack 重锚）；tamper T5（不喂 ack）→ FAIL 于 `reanchor_count >= 2`。
- 25% 追踪卖出口：`World` live + fake trader + loopback：峰 10 → 7.5001（24.999%）不卖 → 7.5（恰 25%）触发 mock 卖单、记录 sell trade、清仓、解除 managed/disarm；另有 `m5_orchestration_external` 16+ 既有测试覆盖 unmanaged token 忽略、below 25%、sell 成功 disarm、失败保持接管等。
- 通知/价格队列与丢事件：`WatcherClientHandle` 的 `notifications`/`subscribed`/`errors` 为三个独立 `Arc<Mutex<VecDeque>>`；`pump()` 先喂全部通知、后喂全部 ack（N6：同一 pump 内若 ack 与通知同批到达，通知先于重锚处理；`on_client_notification` 的 deferred 返回值被忽略，生产 `deferred_quote_rate=false` 当前不触发；M4 SubAck 超时不发 `ClientEvent` 仍留档）；`drain_errors` 在 pump 末尾，错误日志不丢但未接 `on_client_close/on_client_error` 结构化钩子（作者残留属实）。price 队列 `drain_price_events()` 在每轮 `pump_external_watcher` 全量取走；单测 + probe 未发现丢事件；若外部在 stop 后仍 pump、watcher 已被 `ports.external_watcher=None` 丢弃。
- mock 交易器：外盘 E2E 使用 `World::new(Live)` 的 `FakeLiveTraderFactory`/`FakeWalletDecryptor`（`FAKE_WALLET_ADDRESS`/`FAKE_PRIVATE_KEY` 假值）与 loopback URL；无生产 trader/真实签名/真实发单。tamper T4（不喂通知）、T8（不 drain price events）均被 committed 外盘 E2E 捕获。

## 4. Loopback E2E 与独立 probe

### 4.1 提交内 loopback 测试审阅
- `m5_collector_bridge.rs`（5 passed）：
  - `bridge_collector_loopback_e2e_buy_and_graduation_sell`：真实 loopback WS → collector 解析 → 共享 FA/TokenPool/Callback/eventWriter/RecordingDb → 统一门层（World FakeGateServices all_pass）买入 → 毕业事件虚拟全清；断言 token 入库、wss_events/wss_price_ticks、FA ticks、force_reconnect 日志、startTime/stats/bnbUsd/lastMessageAt。
  - `bridge_resolver_two_phase_wallet_and_wss_bridge_loopback`：defer 价格段 + 同连接 WSS `eth_getTransactionByHash` 解析 sender + wallet 段；断言 `walletDeferredApplied=1` 和 sender 出现在 `_wallet_net_tokens`（**盲区**：未断言 wallet map 只含 sender/不含 router、两段事件数；见 N9/T6）。
  - `bridge_backfill_token_create_only_enqueues_wss_events`：水位 DB 行 + backfill log → 仅 wss_events 行，不注册 token/不写 experiment_tokens/无 FA state。
  - `bridge_engine_stop_drives_writer_resolver_collectors_order_and_idempotent`：writer 退避队列 + resolver 滞留行 → stop 时 `insert:wss_events` 先于 `upsert:wss_price_ticks`；第二次 stop 早退；断言 collector stop 无错误。
  - `bridge_flap_collector_loopback_e2e_buy_and_sell_leg`：Flap Portal 订阅白名单/TokenCreated/TokenQuoteSet/TokenBought → 统一门层买入 → profitPercent 卖腿清仓；断言 platform=flap token_create、wss_events/ticks、FA ticks ≥2。
- `m5_external_watcher_pump.rs`（2 passed）：见 §3；第二测试校验 URL 错误不回显 secret。
- `m5_engine_cli.rs`（21 passed）：dry-run 零 I/O；非 dry-run 生产 factory fourmeme/flap/both + 缺 DB fail-loud + gang 拒 + `RealRunLoop` 每轮 pump；既有 CLI 生命周期/锁/状态写/脱敏测试保留（旧 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 断言替换为真实装配断言，无删除关键防线）。
- 测试质量观察：均为真实 loopback TCP/WS 帧构造与真实 collector 解码，非纯桩；但未覆盖「同 pump tick+graduation」「both 平台 multi wrapper pump」「stop 后 pump」「两阶段精确计数」；其中前两项由独立 probe 发现缺陷。

### 4.2 独立 probe（临时文件，不入仓库；6 项全执行）

| # | probe（临时测试名） | 结果 | 关键输出/断言 |
|---|---|---|---|
| 1 | `qa_probe_graduation_sell_then_stale_factors_buy_branch` | **复现 B1** | 真实 `SharedFa` 注册 token + 喂 tick（已持有）产生 `factorsUpdated` 未 drain；同 pump push `CollectorHostOp::Graduation` → `pump_host_cycle()`：先「毕业事件驱动全清」卖出（status=`sold`，trades=1）；随后 drain 该 tick 事件进入买腿分支；推进 debounce 定时器后日志「QAG 触发买入策略: 买入策略 P0 … ✅ 买入成功」；最终 `status=Some("bought") trades=2 signals=2` |
| 2 | `qa_probe_control_tick_factors_while_bought_no_rebuy` | PASS（对照） | 同一设置去掉 Graduation op：tick 因子在 `status=bought` 时进入卖腿分支；推进定时器后 `status=Some("bought") trades=0 signals=0`（证明重买来自 B1 顺序而非条件本身） |
| 3 | `qa_probe_both_platform_pump_double` | **确认 N1** | 真实 `HostedCollectorRuntime::build([Fourmeme, Flap])` + counting `WsTransport` 挂到 engine；一次 `pump_host_cycle()` 后 `polls fourmeme=2 flap=2`（单 wrapper 应各 1 次；runtime 被两个 BridgeCollector 各 pump 一次） |
| 4 | `qa_probe_post_stop_pump_and_ops` + `qa_probe_writer_stop_restart_semantics` | **确认 N3/N4** | 3 轮 pump 后 stop：`pump_calls=3`、随后 pump 后仍 3、后入队 TokenPoolAdd 不应用（`token_in_pool=false`）；stop 后待 drain FA 事件显式 pump 仍交付（`factors_updated_delta=1`）。`WssEventWriter`：`started=true stopped=true queue=1 inserts=0`（stop→start 后重试队列永久卡住、二次 stop 不 flush） |
| 5 | `qa_probe_two_phase_defer_wallet_semantics` | PASS | 价格段后 `(wallet_len=0, tick_count=1)`；wallet 段后 `(1, ["0x…f05"])`（仅 sender，router trader 不计数）；`walletDeferredApplied=1`；FA events=2（两段各一） |
| 6 | `qa_probe_prod_factory_construction_zero_io_and_fail_loud`（richer-cli） | PASS + N2/N7/N8 观测 | fake PATH curl/openssl marker 未生成、loopback 无连接、Postgrest 0 请求（构造+watcher.create 零 I/O）；dry-run `WSS_TRANSPORT_UNAVAILABLE`；缺 DB `COLLECTOR_HOST_DB_CONFIG_ERROR`；gang `COLLECTOR_HOST_PLATFORM_ERROR`；`anon-only build ok=true`；`unknown platform collectors=["fourmeme"]`；缺 ANKR_WS_URL：`start()=Err(...)`, second `start()=Ok(())` |

## 5. 全量测试、告警与静态扫描

```text
$ source "$HOME/.cargo/env" && cargo test --manifest-path /private/tmp/qa-m5-bridge/rust/Cargo.toml \
    -p richer-collector -p richer-engine -p richer-cli --offline
EXIT=0
suites=93 passed=839 failed=0 ignored=0
# 关键套件（逐项核对，与作者声称一致）：
# prod_adapters 35, collector_units 29, m5_prod_adapters 30, m5_live_wallet 15,
# m5_engine_cli 21, m5_collector_bridge 5, m5_external_watcher_pump 2,
# orchestration 10 套合计 131 (19+8+17+7+16+11+7+9+21+16)

$ RUSTFLAGS="-D warnings" cargo check --manifest-path /private/tmp/qa-m5-bridge/rust/Cargo.toml \
    --workspace --tests --offline
Finished `dev` profile ... EXIT=0；warning 计数 0，error 计数 0
```

- 首次运行（未复制作业树无 `config/strategy-packs`）：`tools_cli7::strategy_cli_js_oracle_parity` FAIL（缺未跟踪 `config/strategy-packs/trading-standard-v1.json`）；复制后通过，证明与提交代码无关。
- 生产代码静态扫描（改动 11 个 `src` 文件：`richer-cli/src/engine.rs`、`richer-collector/src/collector_host.rs`、`richer-collector/src/external_market/prod.rs`、`richer-engine/src/abstract/collector_bridge.rs`、`richer-engine/src/abstract/live/adapters/prod/{external_market,mod,system}.rs`、`abstract/mod.rs`、`engine/{flap,fourmeme}.rs`、`traits.rs`）：`unwrap(` / `expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `unsafe` / `SystemTime` / `.round()` **0 命中**（含新增行与新增整文件）。测试文件不计入（允许 unwrap）。
- 依赖：`richer-cli/Cargo.toml` +1 workspace path dep `richer-collector`；`Cargo.lock` +1 行；无新外部 crate；`richer-collector` 无反向依赖 engine/cli（无循环）。

## 6. tamper 反证（临时改动→定向测试→`git checkout` 恢复；全部恢复后 tracked tree 干净）

| # | tamper | 目标测试 | 结果 |
|---|---|---|---|
| T1 | `AbstractEngine::stop` 颠倒 writer/resolver 顺序 | `m5_orchestration_lifecycle::stop_order_eventwriter_senderresolver_collectors_and_status_patch` | **CAUGHT(FAIL)**（line 179） |
| T2 | `BridgeCallbacks::on_token_create` 丢弃 op | `m5_collector_bridge::bridge_collector_loopback_e2e_buy_and_graduation_sell` | **CAUGHT(FAIL)**（line 741） |
| T3 | `pump_collector_host` 不调用 `c.pump()` | 同上 | **CAUGHT(FAIL)**（5s 超时） |
| T4 | 外盘 `pump()` 不喂 `on_client_notification` | `m5_external_watcher_pump::external_watcher_prod_factory_loopback_swap_trailing_exit_and_pool_scope` | **CAUGHT(FAIL)**（5.4s） |
| T5 | 外盘 `pump()` 不喂 `handle_subscribed` | 同上 | **CAUGHT(FAIL)**（reanchor_count line 458） |
| T6a | `BridgeFactorSink::process_tick` 忽略 `defer_wallet`（恒 false） | committed `bridge_resolver_two_phase_wallet_and_wss_bridge_loopback` | **NOT-CAUGHT(PASS)** —— committed 测试盲区 N9 |
| T6b | 同 T6a | 独立 probe `qa_probe_two_phase_defer_wallet_semantics` | **CAUGHT(FAIL)**（line 586，wallet map 含 trader） |
| T7 | 生产工厂缺 DB 错误文案去掉 `COLLECTOR_HOST_DB_CONFIG_ERROR` | `m5_engine_cli::production_ports_factory_dry_run_zero_io_and_real_collector_host_wiring` | **CAUGHT(FAIL)**（line 1254） |
| T8 | `pump_external_watcher` 不 drain 外盘 price events | 外盘 loopback E2E | **CAUGHT(FAIL)**（5.4s） |
| T9 | `apply_collector_host_ops` 不应用 `TokenPoolAdd` | bridge FourMeme E2E | **CAUGHT(FAIL)**（5.0s） |
| T10 | `CollectorRuntime::stop()` 反转三步顺序 | `prod_adapters::collector_runtime_stop_order_writer_then_resolver_then_collectors` | **CAUGHT(FAIL)**（line 3033） |

- 结论：作者声称 6 项 tamper（stop 顺序/回调丢弃/collector pump/TokenPool op/外盘通知/订阅 ack）核实均被 committed 捕获；本 QA 额外覆盖外盘 price drain、runtime stop 顺序、DB fail-loud、defer wallet；**所有 committed 测试盲区 1 项：defer wallet 两阶段退化仅独立 probe 捕获**（N9）。
- 注：T1/T10 仅验证 stop 步序；桥端口「直接重复 stop」无 committed 断言（代码审阅 + probe 4 辅助），属低风险测试盲区（并入 N9 建议）。

## 7. 作者残留诚实核对

| 作者声明残留 | 核对结论 | QA 证据/补充 |
|---|---|---|
| 1. `check_production_network_prereqs` 未接 CLI | **属实** | grep 仅定义，无调用；独立 probe 补证实缺 ANKR_WS_URL 时 build 成功、start Err、engine `run_main_loop` 只 log_error 继续（N2） |
| 2. `production_db_factory_from_env` 静默 `UnavailableDb` | **属实** | 函数仍保留 Err→UnavailableDb；生产 `ProductionPortsFactory` 走 fail-loud `from_env`；但 `SupabaseConfig` 接受 ANON fallback（N7） |
| 3. `TickHooks` 仍 `NoopHooks`；无 live TPA `_onTickBuffered`/TxSeenSignal | **属实** | `collector_bridge.rs:789 hooks_factory NoopHooks`；engine 无注入点 |
| 4. `wait_token_idle` 即时检查且引擎未消费 | **属实** | 桥调 `wait_token_idle_immediate` 忽略 deadline；grep 引擎无 `wait_token_idle` 调用方 |
| 5. TokenPool 桥镜像未与恢复/淘汰同步 | **属实，非阻断** | `known` 新建空集、不种恢复/不随淘汰；恢复票 tick 跳过 `updatePrice`（交易不读 pool price）；`token_pool.add_token` contains_key 防双加；无止损漏（N5） |
| 6. host ops 在 pump 末尾应用，写序可能与 JS 略异 | **属实但严重度低估** | 不只是跨表写序：Graduation op 先于同 pump tick 的 FA 事件 → 毕业卖出后过期 tick 触发买腿重买（**B1 阻断**） |
| 7. 外盘未接 `on_client_close/on_client_error`；SubAck 超时不发 ClientEvent | **属实** | adapter 只记错误日志；`on_client_*` 定义未接；SubAck 超时仅 settle promise（M4 既有） |
| 8. 同进程 stop 后重启未重开 writer | **属实且更隐蔽** | `started` 置 true、`stopped` 留 true → 重试泵永久失效；第二次 stop 不 flush；且 stop 已清空 collectors；非 fail-loud（N3） |
| 9. 无真实外网/DB/真实 key/真实发单、无 182 影子 | **属实** | 所有新增测试 loopback + fake DB/trader（`FAKE_PRIVATE_KEY` 假值）；独立探针 fake PATH 确认构造零 spawn；无 182/真实 ANKR；但 README/specs 文档仍写「未合并/未独立 QA」（N10） |
| 10. 不构成 M4/M5 Gate | **属实** | README/specs 明确不标 Gate；无 182 影子/真实密钥签名/实际 live 验收 |

## 8. 发现列表（B / N）

### B（阻断）
- **B1（阻断）**：`AbstractEngine::pump_host_cycle` 顺序为「应用全部 host ops（含 `Graduation` → `handle_graduation` → 虚拟毕业全清卖出）→ 再 drain 同一 pump 内 tick 产生的 FA `factorsUpdated`」。同一 pump 内 tick 与毕业事件同批到达时，过期 tick 因子在 token 已 `sold` 后被买腿分支消费，触发 debounce 买评估并**再次买入已毕业代币**（`buy_path.rs:656-...` buy branch 只判 `status != bought`；`graduation_sold_tokens` 仅防二次毕业卖，不防重买）。独立 probe：`status sold → bought`，`trades=2/signals=2`；无毕业对照 `trades=0/signals=0`；JS 同步语义下 tick factorsUpdated 在毕业回调之前处理（此时 `status=bought` → 走卖腿分支），不会产生该重买。触发条件现实：BSC 同 tx/邻块最后 tick 与毕业日志常在 50ms 轮询同一批被 collector 处理；committed E2E 把毕业放在用户买入后独立等待轮次，未覆盖同 pump。修复方向：保持事件真实交错序（或在毕业 op 后禁止买腿/买 leg 加 graduated 守卫），并加同 pump tick+graduation 回归测试；复验前 PASS 不成立。

### N（非阻断，按优先级）
- **N1**：both 平台每轮 `pump_host_cycle` 双 pump 共享 `CollectorRuntime`（两个 `BridgeCollector` wrapper 都调用 `shared.pump()`，`collector_bridge.rs:626-628,712-714,908-911`）；probe 实测一次 host cycle 每个 transport `poll_event=2`。标准配置下 pump 步多因 due-time 守卫幂等（probe 未见重复副作用），但双倍计算/网络检查，且任一步 due==now 非幂等时会双触发；应按平台分派或 runtime 只 pump 一次并补 both 平台 pump 次数测试。
- **N2**：`BridgeShared::start` 在 `rt.start()` 前置 `started=true`（`collector_bridge.rs:618-625`），失败后二次 start 静默 `Ok(())`（probe 实测）；`AbstractEngine::run_main_loop`（`intervals.rs:30-40`）对 collector start 错误仅 `log_error` 并继续；非 dry-run 有 DB 配置但缺 `ANKR_WS_URL`/`ANKR_API_KEY` 时 build 成功、engine 可进入 running 但无采集（只 ERROR 日志，无 fail-loud）。与残留 1（preflight 未接）相关，建议 Gate 前 fail-loud。
- **N3**：同进程 stop→start：`WssEventWriter::start` 只置 `started=true`、不清 `stopped` → `pump_timers` 永早退，重试队列永久卡死、二次 stop 不 flush（probe 4：`started=true stopped=true queue=1 inserts=0`）；`stop_collectors` 已清空 collector 无法重启；非 fail-loud（残留 8 属实；生产 CLI 单启停，影响限同进程复用）。
- **N4**：stop 后显式 `pump_host_cycle` 仍会 drain 并交付 stop 前/stop 中（如 resolver 排空 wallet 段）产生的 FA 事件（probe 4：`factors_updated_delta=1`），且 `pump_host_cycle` 无 status 守卫；queued host ops 因 collectors 清空不会应用。生产 `RealRunLoop` 退出后调用 `engine.stop()` 不再 pump，故当前无实害，但 API 边界不干净。
- **N5**：TokenPool 桥镜像 `known` 未从引擎恢复持仓播种/不感知淘汰；恢复票 tick 不产 `TokenPoolUpdatePrice`（pool UI 价格陈旧）；`known` 进程内无界增长；无交易/止损影响、无双加（`token_pool.add_token` contains_key）；残留 5 属实。
- **N6**：外盘 adapter `pump()` 先喂全部通知再喂全部 `drain_subscribed` ack（`AnkrWatcherClient` 两独立队列），同一 pump 内 ack 与通知同批时通知先于重锚处理；`on_client_notification` deferred 返回值忽略（生产 `deferred_quote_rate=false` 故当前无影响）；`on_client_close/on_client_error` 未接（仅错误队列 warn）。重连/重锚顺序边界未测，建议按事件原序或 ack 先于通知喂并加测试。
- **N7**：`SupabaseConfig::from_map` 允许 `SUPABASE_ANON_KEY` 回退（`richer-supabase/src/lib.rs:22-36`）；生产工厂 anon-only 构建成功（probe 实测），但按仓库红线 3 anon 对 `wss_price_ticks/wss_events/strategy_library` 受 RLS 影响（写入失败重试、读取/回填可能静默空）；建议生产 collector DB 强制 `SUPABASE_SERVICE_KEY`（或显式拒 ANON）。
- **N8**：未知非 gang 平台（如 `pumpfun`）由 `resolve_collector_platforms` 回落 `[fourmeme]`（与 JS `resolvePlatforms` 一致），生产工厂不 fail-loud；`gang`/逗号含 gang 正确 `COLLECTOR_HOST_PLATFORM_ERROR`。记录行为，若期望「平台未知即拒」需产品裁定。
- **N9（测试盲区）**：committed `bridge_resolver_two_phase_wallet_and_wss_bridge_loopback` 只断言 sender 出现在 wallet map 且 `walletDeferredApplied=1`；tamper T6a（忽略 `defer_wallet` 恒 false）仍 **PASS**（router trader 被多计也过）；独立 probe 5 才捕获。建议加深：wallet map 长度/仅 sender、trader 不出现、两段事件数、价格段 wallet 为空。另：桥端口「直接二次 stop」无 committed 断言。
- **N10（文档/合并遗漏）**：合并 `9958be24e` 丢掉了 feature 提交对 `docs/rust-migration/README.md` 的 M5 附录修改（`git diff 824679b44 9958be24e -- README.md` 为空；`grep -c 'M5 引擎 collector 宿主桥' README.md`=0），README 第 165 行仍宣称 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 缺口；`engine.rs` 头部注释、`lib.rs:40-41`、`RealRunLoop` 文档仍写旧 fail-loud/旧 drain 描述；三份 spec 附录仍标「未合并/未独立 QA」；`divergence.json` 未登记新泵序/双 pump 偏离。不影响运行，但误导台账。
- **N11（范围/时延）**：`RealRunLoop` 50ms 轮询 + 先 timers 后 pump_host 的批次时序与 JS 事件驱动最多 ~50ms 差异；无真实外网/DB/182 影子/延迟实测（与作者范围声明一致）；B1 外，pump 内写序/批次差异未做 182 对拍。

## 9. 结论与建议

- **结论：FAIL（scope-limited：M5 引擎↔collector 宿主桥 + 外盘 watcher 事件泵最小闭环；不构成 M4/M5 Gate）**。
- 通过面：桥接所有权/共享 FA/defer 两阶段/FIFO op/stop 红线/幂等/强制重连/生产工厂真实装配与构造期零 I/O/缺 DB 与 gang fail-loud/dry-run 零 I/O、外盘池级订阅/ack 重锚/24.999% vs 恰 25%/mock 无真实发单、无新外部 crate、93 suites/839 tests 全绿、`-D warnings` 0、禁用模式 0、作者残留大部分诚实、9/10 类 tamper 被 committed 捕获。
- 阻断项：**B1** 必须修复（泵序或毕业买腿守卫）+ 增加「同 pump tick+graduation」回归测试；建议同时处理 N1（both 双 pump）、N2（start 失败/缺 WS fail-loud）、N7（ANON fallback）、N9（defer 两阶段测试加强）、N10（README/divergence 文档补回）后复验。
- 本报告仅覆盖上述提交范围；无真实外网/DB/key/发单、无 182 影子、未验证 M4/M5 完整 Gate；不构成 M4 Gate 4 或 M5 Gate 5 完成。

---

### 附：关键命令与清理
```text
worktree: git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m5-bridge 9958be24e
tests:    cargo test --manifest-path /private/tmp/qa-m5-bridge/rust/Cargo.toml -p richer-collector -p richer-engine -p richer-cli --offline
check:    RUSTFLAGS="-D warnings" cargo check --manifest-path /private/tmp/qa-m5-bridge/rust/Cargo.toml --workspace --tests --offline
tamper:   /tmp/qa_tamper_run.py + /tmp/qa_tamper2.py（git checkout 恢复）
cleanup:  删除临时 probe 测试文件、config/strategy-packs 副本（及 rust/target 构建缓存）；提交仅本报告
```
