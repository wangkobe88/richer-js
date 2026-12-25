# M4 Gate 4 外盘 watcher 只读烟测报告（本地就绪；182 实测待跑）

- 执行者：rm-integration-dev / qa
- 日期：2026-12-25
- 分支：`feat/m4-external-watcher-smoke`（隔离 worktree `/private/tmp/rm-m4-watcher-smoke`；**未改 main、未 push、未碰 Desktop 仓库**）
- 基线：main `0c2c85fa7b9ddc6df830436de6fd0030ce20ae3a`（任务开始/建分支时本地 main 与 origin/main 一致；收尾时并行会话已把本地 main 推进到 `d5ee16c9d4c444e5b11d452ac24d8cd7427f0fce`，新增提交均为 TPA/fixtures/docs，与本分支改动文件无交集，保持本分支基线未 rebase）
- 代码提交：`001bdaa77ff0c4f9b6fa629e423dc30323fb3122`（`feat(richer-collector): M4 external watcher read-only smoke tool (library + example + loopback tests)`）
- 报告/证据提交：本分支 docs 提交（含 spec/README 注记与本报告/evidence；见 `git log -- docs/rust-migration/gates/m4-182-external-watcher-smoke-report.md`）
- **结论：本地只读烟测入口（库 + example + 零外网 loopback 测试）已完成并通过；182 真实外网实测本次未执行**——检查时刻 182 正在运行 `richer-cli backtest`（`/home/ubuntu/richer-js-r3opt-target/release/richer-cli backtest -e f75819c8-8f43-49a4-99ec-d94c3738fd93 --force`，PID 3399997，12:47:35 起），按任务指令**不启动 182 构建或网络烟测**（避免干扰性能基准），实测列为下一步。**不构成 M4 Gate 4 完成，不标 Gate 4 通过。**

## 1. 182 状态与为何跳过实测

| 项目 | 值 |
|---|---|
| 12:42:11（host 时间）初查 | 182 只有现行 live 实验 `node main.js start-experiment -e a000d92c-...`（PID 1465911）在跑；未见 `richer-cli backtest`/`cargo`/`rustc` |
| 12:48 准备构建/烟测前复查 | **发现 `richer-cli backtest` 正在跑**：PID `3399997`，`Fri Dec 25 12:47:35 2026` 启动，命令 `/home/ubuntu/richer-js-r3opt-target/release/richer-cli backtest -e f75819c8-8f43-49a4-99ec-d94c3738fd93 --force`（r3opt target） |
| 处置 | 按任务指令：**不启动 182 构建/网络烟测**，不做 release 编译、不跑 `external_watcher_smoke`；把 182 实测列为下一步。未触碰该 backtest 进程/r3opt 目录 |
| 12:57:08（host 时间）收尾复查 | 182 仍有 `richer-cli backtest` 在跑：PID `3415989`（`Fri Dec 25 12:55:07 2026` 起，`/home/ubuntu/richer-js-r3opt-target/release/richer-cli backtest -e 4b0f3a73-fa64-4bce-8cba-2655a1ba1c99 --force`）——持续忙碌状态，跳过实测的判断不变 |
| 182 主树 `/home/ubuntu/richer-js` | 测试前后 HEAD 均 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`（未改工作树/HEAD） |
| 182 隔离 worktree | 仅完成只读准备（bundle fetch + `git worktree add --detach /home/ubuntu/richer-js-m4watcher 001bdaa77` + 复制只读 `.env` 副本），**从未在该 worktree 构建或运行**；随后已 `git worktree remove --force` 删除，`.env` 副本随 worktree 清除；**未创建 target 目录** |
| 版本闸门（worktree 内打印，随后删除） | JS：`POINT_TYPE_VERSION='PT333'`、`FACTOR_PREBUY_VERSION='FP183'`、`SELL_POINT_TYPE_VERSION='SPT8'`；`git status --porcelain` 0 行；HEAD 硬断言 `001bdaa77ff0c4f9b6fa629e423dc30323fb3122` |
| 只读 DB 小查询（准备候选） | 在 182 用 `dbManager.getClient()` 读 `wss_events` 最新 `kind='graduation'` 8 行（`limit 8`，未打印/写入任何敏感值）；候选已毕业 token/pair 见 §5 |

## 2. 新增只读诊断入口（生产行为零变更）

提交 `001bdaa77` 仅新增 API/example/test（`src/lib.rs` 加一行 `pub mod external_watcher_smoke;`），**无 Cargo.toml/Cargo.lock 变更、无新 crate、无生产 collector/watcher 行为变更**：

- `rust/crates/richer-collector/src/external_watcher_smoke.rs`（库）：
  - **生产栈**：`run_watcher_smoke(&WatcherSmokeRequest, &EnvConfig, &WatcherSmokeOptions)` 调生产 `resolve_prod_watcher_urls` + `build_production_watcher`（→ `AnkrWatcherClient` / `WatcherClientHandle` / `ThreadedWsTransport` / 安全 curl `CurlRpc` + `ExternalMarketWatcher`）。
  - **输入**：`token` 必填；`pair`（dexPool）可选——给出则走生产 `dexPool` 校验，缺省走生产 `factory.getPair(token, quote ?? WBNB)` 池发现；`quote`/`platform` 可选；`WatcherConfig` 可带 `externalMarket` 段 tunables（heartbeat/rpcTimeout/subAck/reconnect 等透传）。
  - **池级订阅**：`watcher.watch` 只创建 `pool:<pair>` 的 `eth_subscribe ["logs", {"address": pair, "topics": [[V2_SWAP, V2_SYNC]]}]`，**绝不订阅全局 factory/router**；`pump` 循环复刻引擎桥顺序：`handle.pump(now)` → 先 `drain_subscribed` 喂 `handle_subscribed`（重锚）→ 再喂 `on_client_notification` → `drain_errors` 按 close/error 形状喂 `on_client_close`/`on_client_error`。
  - **解码/计数**：两路只读计数，全部内存态：
    1. 生产 `ExternalMarketWatcher` 价格事件回调（`on_price`）：总数、按 `kind`（`v2-sync`/`v2-swap`）计数、swap buy/sell、`price_quote`/`price_bnb` 范围与末值、distinct tx/block、区块范围、脱敏样本。
    2. 同一条通知在喂 watcher 前用生产 `swap_decoder`（`decode_v2_swap`/`swap_from_v2`/`decode_v2_sync_data`/`classify_topic0`）独立计数：sync/swap 日志数、buy/sell 笔数、quote/token 成交额范围、`price_quote` 范围、decode failed、零 token 量 swap、未知 topic、foreign drop、区块/tx 计数、脱敏样本（tx 仅 `mask_hex` 8+4）。
  - **统计/失败分类**：`WatcherStats` 与 `ClientStats` 计数镜像（logs_received/dropped_foreign/stale/decode_errors/price_events/anchor_count/subscribe_failures；connects/reconnects/notifications/rpc_requests/rpc_errors/subscribe_acks/subscribe_errors/ack_timeouts/server_errors/parse_errors）；fail-loud 分类 `missing_url` / `invalid_url` / `config_error` / `invalid_address` / `watch_failed`（带生产 `WatchError.code`，如 `PAIR_MISMATCH`/`NO_PAIR`/`V3_UNSUPPORTED`）/ `ws_not_opened` / `subscribe_not_acked`；watch 失败或窗口结束统一 `watcher.stop()` 并记录 `active_sockets_after_stop`。
  - **零副作用**：无 DB 客户端、无 `WssEventWriter`、无 sender resolver、无实验/订单/文件写入；唯一网络=生产 watcher 的只读 JSON-RPC（池发现/重锚/报价率）与单池 WSS 会话。
  - **脱敏**：`collect_watcher_secrets` 收 env（`ANKR_WS_URL`/`ANKR_API_KEY`/`ANKR_HTTP_RPC_URL`）与配置 URL 的 path/query/fragment 秘密候选；报告只含 `RedactedEndpoint`（`mask_ws_url` + host/tls/port）与 HTTP host（无 path/query）；错误 detail、logger 行、client errors、decode 错误样本全部经 `sanitize_error_text_with_secrets`（URL 形 token → `<redacted-url>`，已知秘密 → `***`，去控制字符、截断 240）。
- `rust/crates/richer-collector/examples/external_watcher_smoke.rs`（薄 CLI，仅显式参数才联网）：
  - 选项：`--token`（必填）、`--pair`、`--quote`、`--platform`、`--duration-sec`（缺省 30，1..=600）、`--poll-interval-ms`（20）、`--connect-timeout-ms`（15000）、`--subscribe-timeout-ms`（15000）、`--env-file`（`config/.env`，进程 env 优先 dotenv fill-missing）、`--config-file`（externalMarket 覆盖）、`--json`、`--help`。
  - 输出：JSON（`schema=m4-external-watcher-smoke-v1`）或 human；输出再按 secrets 列表 `scrub_secrets` 二次清洗；退出码 0=连接+订阅+跑满窗口，1=失败（fail-loud），2=参数/配置错误。
- `rust/crates/richer-collector/tests/external_watcher_smoke.rs`（零真实外网）：5 个 loopback 测试（真实 curl HTTP JSON-RPC server + 真实 `ThreadedWsTransport` over `ws://127.0.0.1`）。

## 3. 本地测试与验证（零真实外网/零真实 key/零 DB）

环境：macOS Darwin 24.1.0（arm64），`rustc 1.100.1` / `cargo 1.100.1`；`CARGO_TARGET_DIR=/private/tmp/rm-m4-watcher-target`；全部 `--offline`。

### 3.1 新增测试（`--test external_watcher_smoke`：5 passed / 0 failed / 0 ignored，0.63s）

| # | 测试 | 覆盖与断言 |
|---|---|---|
| 1 | `provided_pair_end_to_end_decodes_sync_swap_and_pumps_price_events` | 生产 `build_production_watcher` 全栈 + 提供 pair/quote：loopback HTTP 响应 `token0/token1/getReserves/decimals/eth_blockNumber`；loopback WS 校验收到且仅收到一条 `eth_subscribe ["logs", {"address": pair, "topics": [[swap, sync]]}]`、path 含 secret；服务器 ack+发 1 Sync（reserves 1000 token / 2 WBNB）+1 buy Swap（0.1 WBNB→50 token）+1 sell Swap（100 token→0.2 WBNB）；断言 `ok/opened/watch_ok/subscription_acked`、`pool` token0/token1/decimals=18、raw `sync=1 swap=2 buy=1 sell=1 decode_errors=0`、quote 量范围 `0.1..0.2`、token 量 `50..100`、价格 `0.002..0.002`、watcher `price_events.total>=3`（含 `v2-sync` 与带 swap 的 `v2-swap`）、`watcher_stats.logs_received=3`、`active_sockets_after_stop=0`；JSON **不含** secret 且含 `/ws/***` |
| 2 | `factory_get_pair_discovery_subscribes_to_pool_only` | 不给 pair：生产 `factory.getPair(token, WBNB)` 发现出 `PAIR`，再走 `read_v2_state/decimals/blockNumber+anchor`；WS 订阅仍是单池 `address=pair`；1 条 Sync → `price_events>=1`；`discovery_mode=factory_get_pair` |
| 3 | `subscribe_ack_timeout_fails_loud_and_cleans_up` | WS 握手成功、收到 subscribe 但**不回 ack** → `failure.category=subscribe_not_acked`、`ok=false`、`watch_ok=true`、`opened=true`、`cleanup_stopped=true`、`active_sockets_after_stop=0`、无 secret 泄露 |
| 4 | `pair_mismatch_watch_failure_is_loud_sanitized_and_cleaned_up` | RPC 返回的 pair 不含目标 token：先 `dexPool` 校验不命中再 `getPair` 回同一 pair → 生产 `watch` 报 `PAIR_MISMATCH` → `failure.category=watch_failed`、detail 含 `PAIR_MISMATCH`、`watch_ok=false`、`cleanup_stopped=true`、`active_sockets_after_stop=0`、无 secret |
| 5 | `config_and_address_errors_fail_before_network_and_do_not_leak_secrets` | 无 env/无 URL → `missing_url`；显式 `wsUrl` 含 secret 且无 `httpUrl` → 固定 `config_error` 文案不含 secret/host；非法地址 → `invalid_address` 且不联网 |

### 3.2 回归与静态检查

- `cargo test -p richer-collector --offline`：**173 passed / 0 failed / 0 ignored**（含新增 5；18 个测试二进制）。
- `cargo test --workspace --offline`（先临时复制未跟踪的 `config/strategy-packs/` 供 `tools_cli7`，测后删除；未提交）：**232 suites / 2019 passed / 0 failed / 3 ignored**（3 ignored 为既有 `bench_engine_load_rows` / `bench_gzip_stream_memory_shape` / `dump_fuzz_samples`）。
- `RUSTFLAGS="-D warnings" cargo check -p richer-collector --tests --examples --offline`：**0 warning**。
- `cargo test -p richer-collector --test spec_gaps_units collector_redline_static_scans --offline`：**passed**（新源文件无 `.unwrap(`/`.expect(`/`panic!`/`SystemTime`/`.round()`/`unsafe` 等禁用构造，未引用退役服务）。
- 本地 example 零网络负例：清空 `ANKR_*` 后 `--env-file /nonexistent/.env --token <addr> --pair <addr> --quote <WBNB> --duration-sec 1 --json` → **exit 1**、`failure.category=missing_url`、JSON 完整、无网络尝试；`--help` → exit 0。

## 4. 182 实测下一步（待 182 空闲后执行）

前置闸门：
1. 确认 182 无 `richer-cli backtest`/`cargo`/`rustc`/perf 基准在跑（按进程 cwd/target 区分，不只看路径），并再次 `ps` 确认。
2. 隔离 worktree 锚定本分支最新提交（含 docs），路径 `/home/ubuntu/richer-js-m4watcher`；`HEAD` 硬断言 + `git status --porcelain` 0 行；worktree 内打印并断言版本 `PT333`/`FP183`/`SPT8`（实际以 main 最新为准）；**不修改主树工作树/HEAD**。
3. 只读复制 `/home/ubuntu/richer-js/config/.env` → worktree `config/.env`（`install -m 600`，不打印值、不提交）。
4. 离线 release 构建（`CARGO_TARGET_DIR=/home/ubuntu/richer-js-m4watcher-target`）：
   `cargo build --manifest-path rust/Cargo.toml -p richer-collector --example external_watcher_smoke --release --offline`
5. 运行 30s 只读单池烟测（cwd=worktree；`--json` 输出重定向到 `/tmp`）；真实毕业代币优先，候选（12-25 只读小查询 `wss_events graduation` 最新行，均为公开链上地址）：
   - `0xe13957c057b49df1df93169e72c87d0b19707777`（WBNB quote，graduated 02:50Z；pair `0xf066253402b7fa6abce1c7521ea9f1d9560c25db`）
   - `0xca50c36ef9703137a91c31322396ab4f31117777`（pair `0xedc2cbccbb589d10be1827fb1839200c37689423`）
   - `0xaa9c40a1978a3d1084206905eebea3283bd07777`（pair `0x624a6d547677a622edf24455a10174edf170dd1e`）
   - 命令示例（发现路径）：`examples/external_watcher_smoke --duration-sec 30 --json --token <token> --quote 0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c --platform fourmeme --env-file config/.env`；或 `--pair <dexPool>` 直连校验路径。
   - 若毕业池 30s 无 swap，可另跑已知高活跃 PCS V2 对（控制样本，如 USDT/WBNB pair `0x16b9a82891338f9bA80E2D6970FddA79D1eb0daE`，token=USDT、quote=WBNB）验证真实 swap 解码/买卖计数；两者都如实记录。
6. 事后：删除 182 隔离 worktree（含 `.env` 副本）、target、`/tmp` 临时输出与 bundle；核对主树 HEAD 未变；归档脱敏 JSON 到 evidence（禁止出现完整 URL/key）。

判读要点：`ok=true` 需 `opened` + `watch_ok` + `subscription_acked`（或收到池日志）；零日志为 `ok=true` + `warnings=["no_pool_logs_in_window"]`（如实记录不算失败）；任何 `failure.category` 非空即 exit 1；输出与本地一致做 secret 长度 `contains` 检查不打印。

## 5. 发现的问题与残余（B / N）

| 编号 | 类别 | 描述 | 处置/影响 |
|---|---|---|---|
| B | — | 本地范围内**无阻塞项**（5 新测试 + 全 workspace 回归 + `-D warnings` + 静态扫描全过） | — |
| N1 | 范围 | **182 真实外网烟测未执行**（检查时刻 182 在跑 `richer-cli backtest`，按指令跳过 182 构建/网络烟测） | 下一步按 §4 执行；当前无真实 ANKR/PCS 外网证据 |
| N2 | 测试覆盖 | 新测试仅 loopback `ws://` + loopback HTTP JSON-RPC；未新增 TLS loopback（生产 `ThreadedWsTransport` + `openssl s_client` 严格 TLS 既有 `prod_adapters`/`ankr_readonly_smoke` 测试覆盖） | 182 实测将覆盖真实 `wss://`；如需本地 TLS 可复用既有自签 CA 夹具 |
| N3 | 测试覆盖 | loopback 仅 WBNB quote（quote→BNB 汇率走 1 短路）；非 WBNB quote 的 `resolve_quote_rate_bnb` 路径未在新测试触发（该路径由既有 pool-discovery fixture 测试覆盖） | 182 若选非 WBNB quote 毕业票将覆盖；失败会 fail-loud `watch_failed`/`no_quote_rate` |
| N4 | 口径 | `raw_logs` 计数含所有收到的池日志（不套 stale 游标），watcher 自身 `logs_received/stale_logs/price_events` 另报；同一 tx 的 Sync+Swap 在 watcher 侧可能被同 tx 去重，raw 侧两者都计 | 报告同时给出两套计数，便于与 JS collector/DB 对照 |
| N5 | 范围 | 只读单池、短时窗口；未接引擎桥 `EngineProdExternalMarketWatcher::pump`、未写 DB、无实时 JS↔Rust shadow、无发单/实验改动 | 不构成 Gate 4；影子对拍另立 |
| N6 | 环境 | 182 主树 HEAD `3edb9f6e`（落后 main `0c2c85fa7`）；准备时 bundle 以 `3edb9f6e..` 为基，worktree 锚定 `001bdaa77` 并打印 PT333/FP183/SPT8 | 未改主树；下一步仍按隔离 worktree + 版本闸门 |
| N7 | 诊断 | 本地 example 对错误里的示例 URL 会显示为 `<redacted-url>`（既有 sanitizer 行为，非泄露）；`--token bad` 在库内 `invalid_address` 返回 exit 1 而非 CLI 参数 exit 2 | 无安全影响；失败仍 fail-loud、不联网 |
| N8 | 证据 | 本次 evidence JSON 无 182 采集数据（`executed=false` + 忙原因 + 本地验证）；不伪造真实网络观测 | 待 §4 完成后补 evidence 与报告更新 |

## 6. 清理状态与诚实边界

- 182：隔离 worktree `/home/ubuntu/richer-js-m4watcher` 删除（`git worktree list` 无残留；目录不存在）；`.env` 副本随 worktree 删除；`/tmp/rm-m4-watcher-smoke.bundle` 删除；**未创建 target 目录**、未启动任何常驻进程、未写库、未删实验、未启 web/live/回测、未动主树与 r3opt backtest。
- 本地：`/private/tmp/rm-m4-watcher-target`、`/private/tmp/rm-m4-watcher-workspace-test.log`、bundle、worktree 内临时 `config/strategy-packs/` 副本清理；保留本地 worktree 作为提交载体（不 push）。
- **诚实边界**：本报告只证明「生产 watcher 栈 + 池级订阅/解码/pump/脱敏/清理入口已实现并通过零外网 loopback 测试」；**没有**真实外网连接、真实 PCS 池事件、JS collector/DB 对照证据；未接引擎/DB/实时 shadow；不标 M4 Gate 4。

## 7. 证据文件

- `docs/rust-migration/gates/m4-182-external-watcher-smoke-evidence.json`（脱敏；本地验证摘要 + 182 忙跳过原因 + 清理状态；无 key/完整 URL）。
