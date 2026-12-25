# M4 Gate 4 外盘 watcher 只读烟测报告（182 实测完成；范围限定）

- 执行者：rm-integration-dev / qa
- 日期：2026-12-25
- 分支：`feat/m4-external-watcher-smoke`（本地 worktree `/private/tmp/rm-m4-watcher-smoke`；未改 main、未 push、未碰 Desktop 仓库）
- 工具代码提交：`001bdaa77ff0c4f9b6fa629e423dc30323fb3122`（`feat(richer-collector): M4 external watcher read-only smoke tool (library + example + loopback tests)`）；并行 QA 已将其合入 main（合并提交 `3241ed73518dc2cbee819b41561c94e910c0998d`，其第二父为初始代码提交，第一父 `d5ee16c9d`）
- 本地报告/证据提交：本分支 docs 提交（`git log -- docs/rust-migration/gates/m4-182-external-watcher-smoke-report.md`）
- 182 实测被测快照：**最新 main `ae06a290d015e44d783ab8b82b5721ed20c166a6`**（含本工具代码，隔离 worktree `/home/ubuntu/richer-js-m4watcher`；`git status --porcelain` 0 行）
- **结论：182 真实外网只读烟测成功（范围限定）**——生产 `build_production_watcher` / `AnkrWatcherClient` / `WatcherClientHandle` / `ThreadedWsTransport`（`openssl s_client` 严格 TLS）+ 安全 curl `CurlRpc` 真实连接 `rpc.ankr.com:443`，完成一个已毕业代币池的 `factory.getPair` 发现 + 单池 `Swap`/`Sync` 订阅 + 30s 实时解码（2 笔真实买入），以及一个高活跃 PCS V2 控制池的 20s 实时解码（真实买/卖）；零 DB/零发单/无持久化产物文件写入（生产 `CurlRpc` 每次 HTTP JSON-RPC 写瞬时 0600 `curl -K` 配置，RAII 删除；工具本身不写文件）/无密钥泄露。同时发现 1 项非阻断诊断（启动后未 pump 即 watch 导致重复 `eth_subscribe` 与重复通知，watcher stale 去重后价格事件正确）。**不构成 M4 Gate 4 完成，不标 Gate 4 通过。**

## 1. 182 环境、首次跳过与最终执行闸门

| 项目 | 值 |
|---|---|
| 12:42:11（host 时间）初查 | 182 只有现行 live 实验 `node main.js start-experiment -e a000d92c-...`（PID 1465911）在跑；未见 `richer-cli backtest`/`cargo`/`rustc` |
| 12:48 准备构建前复查 | 发现 `richer-cli backtest` 在跑（PID 3399997，`Fri Dec 25 12:47:35 2026` 起，`/home/ubuntu/richer-js-r3opt-target/release/richer-cli backtest -e f75819c8-... --force`）；按指令首次不启动 182 构建/烟测，仅做完本地验证与报告 |
| 12:57:08 收尾复查 | 仍有 `richer-cli backtest`（PID 3415989，12:55:07 起，`-e 4b0f3a73-...`）在跑，继续跳过 |
| 05:10:36Z（13:10 host）协调员确认空闲后复查 | 无 `richer-cli`/`cargo`/`rustc`/`perf3` 进程；磁盘可用 14G（92%）；**立即执行实测**（构建 33.94s、两次运行共约 53s 期间未见其他任务抢占） |
| 182 主树 `/home/ubuntu/richer-js` | 实测前后 HEAD 均 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`（未改工作树/HEAD） |
| 隔离 worktree | `/home/ubuntu/richer-js-m4watcher`（detached HEAD `ae06a290d` = 最新 main，含本工具代码）；`HEAD` 硬断言 + 干净断言通过 |
| 版本闸门（worktree 内打印） | `POINT_TYPE_VERSION='PT333'`、`FACTOR_PREBUY_VERSION='FP183'`、`SELL_POINT_TYPE_VERSION='SPT8'` |
| `.env` 只读副本 | `install -m 600` 复制 `/home/ubuntu/richer-js/config/.env` → worktree `config/.env`（3576 B；未打印任何值；含 `ANKR_WS_URL`，未打印 secret；随 worktree 删除） |
| 构建 | `CARGO_TARGET_DIR=/home/ubuntu/richer-js-m4watcher-target cargo build --manifest-path rust/Cargo.toml -p richer-collector --example external_watcher_smoke --release --offline`：**成功，33.94s**，无新依赖/Cargo 变更；产物 1,894,520 B，sha256 `da4e19d38435242fdd57a3665ebc414db16e536de90dfd39bdf0ca3baac334ef` |
| 实测后清理 | worktree（含 `.env` 副本）、target、`/tmp/m4watcher-*` 输出、bundle 全部删除；主树 HEAD 未变；无残留进程；磁盘恢复 14G 可用 |

## 2. 新增只读诊断入口（生产行为零变更）

提交 `001bdaa77` 仅新增 API/example/test（`src/lib.rs` 加一行 `pub mod external_watcher_smoke;`），**无 Cargo.toml/Cargo.lock 变更、无新 crate、无生产 collector/watcher 行为变更**：

- `rust/crates/richer-collector/src/external_watcher_smoke.rs`（库）：`run_watcher_smoke(&WatcherSmokeRequest, &EnvConfig, &WatcherSmokeOptions)` 用生产 `resolve_prod_watcher_urls` + `build_production_watcher`（`AnkrWatcherClient` / `WatcherClientHandle` / `ThreadedWsTransport` / `CurlRpc` + `ExternalMarketWatcher`）；`token` 必填，`pair`/`quote`/`platform` 可选（缺省 `factory.getPair(token, quote ?? WBNB)` 发现；给 pair 走 `dexPool` 校验）；只创建 `pool:<pair>` 的 `eth_subscribe ["logs", {"address": pair, "topics": [[V2_SWAP, V2_SYNC]]}]`（绝不订阅全局 factory/router）；`pump` 复刻引擎桥顺序（`handle.pump` → 先 `drain_subscribed` 喂 `handle_subscribed` → 再喂 `on_client_notification` → `drain_errors` 按 close/error 喂 `on_client_close`/`on_client_error`）。
- 计数两路：① watcher `on_price` 回调（total/by_kind/swap buy·sell/price_quote·price_bnb 范围/末值/distinct tx·block/区块范围/脱敏样本）；② 喂 watcher 前用生产 `swap_decoder`（`decode_v2_swap`/`swap_from_v2`/`decode_v2_sync_data`/`classify_topic0`）独立统计 sync/swap/buy/sell、成交额与价格范围、decode failed、zero token swap、unknown topic、foreign drop、脱敏样本（tx 仅 `mask_hex` 8+4）。镜像 `WatcherStats`/`ClientStats`；fail-loud 分类 `missing_url`/`invalid_url`/`config_error`/`invalid_address`/`watch_failed`（带生产 `WatchError.code`）/`ws_not_opened`/`subscribe_not_acked`；结束统一 `watcher.stop()` 并记录 `active_sockets_after_stop`。
- 零副作用：无 DB 客户端、无 `WssEventWriter`、无 sender resolver、无实验/订单/持久化产物文件写入（生产 `CurlRpc` → `SafeCurlTransport` 每次 HTTP JSON-RPC 写瞬时 0600 `curl -K` 配置，RAII 删除；工具本身不写文件）；网络仅生产 watcher 的 JSON-RPC（发现/重锚/报价率）与单池 WSS。
- 脱敏：`collect_watcher_secrets` 收 env（`ANKR_WS_URL`/`ANKR_API_KEY`/`ANKR_HTTP_RPC_URL`）与配置 URL 秘密候选；报告仅含 `RedactedEndpoint`（`mask_ws_url` + host/tls/port）与 HTTP host；错误/日志/decode 样本经 `sanitize_error_text_with_secrets`。
- `rust/crates/richer-collector/examples/external_watcher_smoke.rs`（薄 CLI）：`--token/--pair/--quote/--platform/--duration-sec(30,1..=600)/--poll-interval-ms(20)/--connect-timeout-ms(15000)/--subscribe-timeout-ms(15000)/--env-file/--config-file/--json/--help`；输出 JSON 再按 secrets `scrub_secrets` 二次清洗；退出码 0=连接+订阅+跑满窗口，1=失败，2=参数/配置错误。
- `rust/crates/richer-collector/tests/external_watcher_smoke.rs`（5 个零外网 loopback 测试，见 §3）。

## 3. 本地测试与验证（零真实外网/零真实 key/零 DB）

环境：macOS Darwin 24.1.0（arm64），`rustc 1.100.1` / `cargo 1.100.1`；全部 `--offline`。

- 新增 `--test external_watcher_smoke`：**5 passed / 0 failed / 0 ignored**（`provided_pair_end_to_end_decodes_sync_swap_and_pumps_price_events` / `factory_get_pair_discovery_subscribes_to_pool_only` / `subscribe_ack_timeout_fails_loud_and_cleans_up` / `pair_mismatch_watch_failure_is_loud_sanitized_and_cleaned_up` / `config_and_address_errors_fail_before_network_and_do_not_leak_secrets`）。
- `richer-collector` 全量：**173 passed / 0 failed / 0 ignored**。
- workspace 全量（基线 `0c2c85fa7` 时运行，测前临时复制未跟踪 `config/strategy-packs/` 供 `tools_cli7`，测后删除）：**232 suites / 2019 passed / 0 failed / 3 ignored**（3 ignored 为既有 bench/fuzz）。
- `RUSTFLAGS="-D warnings" cargo check -p richer-collector --tests --examples --offline`：**0 warning**。
- `spec_gaps_units::collector_redline_static_scans`：**passed**（新源码无禁用构造）。
- example 零网络负例：清空 `ANKR_*` + `--env-file /nonexistent/.env` → exit 1、`failure.category=missing_url`、无网络尝试；`--help` exit 0。

注：本地验证与 workspace 回归在 rebase/合入最新 main 前基于 `0c2c85fa7` 完成；该工具代码随后原样经 `3241ed735` 合入 main，182 实测使用最新 main `ae06a290d` 构建（仅 TPA/fixtures/docs 差异，无本工具文件差异）。

## 4. 182 真实外网实测结果

运行命令（cwd=`/home/ubuntu/richer-js-m4watcher`；`--env-file config/.env`；`--json` 输出重定向 `/tmp`，err 单独捕获）：

```text
# A：已毕业代币（发现路径 factory.getPair）
.../release/examples/external_watcher_smoke --duration-sec 30 --json \
  --token 0xe13957c057b49df1df93169e72c87d0b19707777 \
  --quote 0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c --platform fourmeme --env-file config/.env

# B：控制样本（高活跃 PCS V2 USDT/WBNB，provided_pair 路径）
.../release/examples/external_watcher_smoke --duration-sec 20 --json \
  --token 0x55d398326f99059ff775485246999027b3197955 \
  --pair 0x16b9a82891338f9bA80E2D6970FddA79D1eb0daE \
  --quote 0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c --platform control --env-file config/.env
```

| 指标 | A：已毕业代币 `0xe139…7777` | B：控制池 USDT/WBNB `0x16b9…0dae` |
|---|---|---|
| 退出码 / stderr | **0** / 0 B | **0** / 0 B |
| stdout 大小 / sha256 | 6,649 B / `6df77a2b96fc40be9bd39008dfccf07d8cea34a1412c3e5ba68baa7200265018` | 10,363 B / `a5533d322bb9cafcbf89bbd9cb4d60df5fe9da9101a8664958b1a4520f81bd7c` |
| 输出时间（UTC，mtime） | 05:12:25（窗口约 05:11:53→05:12:25） | 05:13:09（窗口约 05:12:48→05:13:09） |
| 端点（脱敏） | `wss://rpc.ankr.com/bsc/ws/***` host=`rpc.ankr.com` tls=true port=443 http_host=`rpc.ankr.com` | 同左 |
| ok / failure | `true` / null | `true` / null |
| 发现方式 / 池 | `factory_get_pair`；pair `0xf066253402b7fa6abce1c7521ea9f1d9560c25db`（与 182 只读 DB `wss_events graduation` 的 `dexPool` 一致）；quote WBNB；token0=WBNB/token1=token；decimals 18/18 | `provided_pair`；pair `0x16b9a82891338f9ba80e2d6970fdda79d1eb0dae`；quote WBNB；token0=USDT/token1=WBNB；decimals 18/18 |
| 订阅名 / acked / watch_ok / opened | `pool:0xf066…25db` / true / true / true | `pool:0x16b9…0dae` / true / true / true |
| 会话 / 连接 / 订阅（ms） | 31,504 / 941 / 1,495（采样窗 30,000） | 21,336 / 978 / 1,324（采样窗 20,000） |
| watcher stats | `logs_received=8, dropped_foreign=0, stale_logs=4, decode_errors=0, price_events=2, anchor_count=3, subscribe_failures=0` | `logs_received=34, dropped_foreign=0, stale_logs=16, decode_errors=0, price_events=9, anchor_count=3, subscribe_failures=0` |
| client stats | `connects=1, reconnects=0, notifications=8, rpc_requests=0, rpc_errors=0, subscribe_acks=2, subscribe_errors=0, ack_timeouts=0, server_errors=0, parse_errors=0` | `connects=1, reconnects=0, notifications=34, rpc_requests=0, rpc_errors=0, subscribe_acks=2, subscribe_errors=0, ack_timeouts=0, server_errors=0, parse_errors=0` |
| raw logs（生产 `swap_decoder`） | `logs=8, sync=4, swap=4, buy=4, sell=0, other=0, decode_errors=0, zero_token=0`；**含 §5 N1 重复投递**：相同 tx/block/logIndex 日志出现两次（2 笔真实买入，每笔 0.001 BNB，各投递 2 次） | `logs=34, sync=17, swap=17, buy=7, sell=10, other=0, decode_errors=0, zero_token=0`；同样含重复投递（样本中同一 tx/block/logIndex 出现两次） |
| raw 价格/量范围 | `price_quote` `4.32643315247681792486237878741310742668265819986521201307048e-8` .. `4.32716595314647629019220492040161315644057591787736945521974e-8`；quote 量 `0.001..0.001` BNB；token 量 `23109.813925043831150986..23113.728208825208280864` | `price_quote` `0.00214336806824610732044899943018573904035879916833636738632418` .. `0.00215415973224177870727174398666545128156972045193819524603774`；quote 量 `0.000001529764278239..0.1` BNB；token 量 `0.000713719760078228..46.422201069067736993` |
| raw 区块 / 唯一 tx·block | block `141350431..141350474`；distinct_txs=2, distinct_blocks=2 | block `141350529..141350571`；distinct_txs=8, distinct_blocks=8 |
| watcher 价格事件 | `total=2, by_kind={v2-sync:2}`；`price_quote` `4.31598301135681948176053484302341389861714820253727750042613e-8` .. `4.31671401097455229900995747566140624079472050759736853222228e-8`；`price_bnb` 同值（quote=WBNB）；distinct tx=2, block=2 | `total=9, by_kind={v2-sync:9}`；`price_quote` `0.00214873972845241381798473420303234037550118030271918957121247` .. `0.00214877633700357581729060121645055033421471340786488357339678`；`price_bnb` 同值；distinct tx=8, block=8 |
| warnings / client_errors | `[]` / `[]` | `[]` / `[]` |
| 清理 | `stopped=true, active_sockets_after_stop=0` | 同左 |
| watcher 日志 | `外盘订阅就绪 | 0xe139…7777 pair=0xf066…25db quote=WBNB platform=fourmeme`；初始锚 block 141350406；重锚 block 141350407（两次） | `外盘订阅就绪 | 0x55d3…7955 pair=0x16b9…0dae quote=WBNB platform=control`；初始锚 block 141350528；重锚 block 141350529（两次） |
| 密钥泄露检查（182 内存比对，不打印） | secret 长度 64；JSON/err `secret_leak=False`；输出含 `wss://rpc.ankr.com/bsc/ws/***` | 同左 |

- 事件语义：A 的 2 个唯一 tx 各含 1 条 Sync + 1 条 Swap（买入，0.001 BNB → ~23110 token），watcher 分别产出 `v2-sync` 价格事件（价格 ~`4.316e-8` WBNB/token）；B 的 8 个唯一 block/tx 含多笔真实买卖（quote 量 0.0000015~0.1 BNB），watcher 产出 9 个 `v2-sync` 价格事件（~`0.0021487` WBNB/USDT）。`decode_errors=0`、`unknown_topic_logs=0`、`dropped_foreign_logs=0`、`rpc_errors=0`、`reconnects=0`、`transport/client_errors=[]`。
- 与 JS/DB 对照：A 的发现 pair 与 182 只读 DB `wss_events graduation` 记录的 `dexPool` 一致；182 现行 live 实验日志无外盘 watcher 活动（无「外盘订阅就绪」），未做逐事件 JS↔Rust shadow 对拍。
- 失败分类：两次实测均无失败；工具内置 fail-loud 分类已由本地测试覆盖（见 §2/§3）。

## 5. 发现的问题与残余（B / N）

| 编号 | 类别 | 描述 | 处置/影响 |
|---|---|---|---|
| B | — | **无阻塞项**（本地 5 新测试 + 全量回归 + 182 两次真实网络运行均成功，无泄漏、无残留） | — |
| N1 | **发现（非阻断）** | **启动后未 pump 即 watch → 重复 `eth_subscribe`/重复通知**：本次烟测宿主按 `watcher.start()` → `watcher.watch()` 顺序在同一轮调用，watch 的发现/锚定 RPC 约 0.9s 期间 transport 已 OPEN（`ready_state` 读 transport 直接得到 OPEN）；`add_subscription` 看到 OPEN 即发送一次 `eth_subscribe`，随后首次 `pump` 处理 `Open` 事件时 `AnkrWsClient::on_open → resubscribe_all` 又无条件重发同一订阅。两次实测均见 `subscribe_acks=2`、`anchor_count=3`（初始 + 两次重锚）、`stale_logs=4/16`、raw 样本中同一 tx/block/logIndex 出现两次；watcher 游标/stale 去重后价格事件正确（A=2 / B=9 唯一事件），无错误。JS 源码 `_onOpen → _resubscribeAll` 结构相同，是否触发取决于事件循环时序（WebSocket readyState 先于 open 事件/回调），需 JS↔Rust 对拍确认。 | 不修生产（本次零行为变更）；建议后续二选一：①宿主在 `start()` 后先 `pump` 至少一次再 `watch()`（或在 `on_open` 已处理后再 watch）；②`resubscribe_all`/`on_open` 对「当前 socket 已 requested 的订阅」不重发（需同步评估 JS 行为并补 parity 测试）。已在报告留档。 |
| N2 | 测试覆盖 | 本地 loopback 仅 `ws://`；182 实测覆盖真实 `wss://` + `openssl s_client` 严格 TLS + 真实 ANKR HTTP JSON-RPC（发现/锚定） | 已由 182 实测补齐 |
| N3 | 覆盖 | 两次实测 quote 均为 WBNB（quote→BNB 汇率走 1 短路）；非 WBNB quote 的 `resolve_quote_rate_bnb` 路径未在真实网络触发（既有 pool-discovery fixture 测试覆盖） | 如需真实覆盖，可选 flap 非 WBNB quote 毕业票（如 `0x4de9217f…7777` / quote `0x21caef8a…`）另跑一次 |
| N4 | 口径 | raw 计数为收到的全部客户端通知（含 N1 重复投递，且不套 stale 游标）；watcher 自身 `logs_received/stale_logs/price_events` 另报并已去重 | 报告同时给两套；判断「真实事件数」以 `distinct_txs/blocks` 与 watcher 价格事件为准 |
| N5 | 范围 | 只读单池、短时窗口（30s/20s）；未接引擎桥 `EngineProdExternalMarketWatcher::pump`、未写 DB、无实时 JS↔Rust shadow、无发单/实验改动 | 不构成 Gate 4；影子对拍另立 |
| N6 | 证据 | 输出未记录启动/结束精确时间戳，窗口时间为文件 mtime ± session 估算；JS 对照仅 DB graduation `dexPool` 一致，无逐帧对拍 | 不影响本地/182 连通性证据；后续影子阶段补时间对齐与逐事件对拍 |
| N7 | 环境 | 182 主树 HEAD `3edb9f6e` 落后于最新 main `ae06a290d`；实测用隔离 worktree 锚定 `ae06a290d` 并打印 PT333/FP183/SPT8；期间有其他会话启动 `m2mw` cargo 构建（我们清理后才出现） | 未改主树；隔离执行 |

- **N1 后续修复注记（不改变本次 182 实测数据）**：分支 `fix/m4-watcher-resubscribe-dedupe` 在 `AnkrWsClient` 客户端层加 `open_processed` 门控（`add_subscription` 不在 raw transport OPEN 上抢发，统一由 `on_open → resubscribe_all` 发一次；`connect`/`teardown` 重置），并补 `tests/external_resubscribe_dedupe.rs` + slow-RPC loopback 回归；同时 `Watch.discovery_source` 修正 `discovery_mode` 回退标注（N4）；详见 spec r10 注记。

## 6. 清理状态与诚实边界

- 182：隔离 worktree `/home/ubuntu/richer-js-m4watcher`（含 `.env` 副本）、target `/home/ubuntu/richer-js-m4watcher-target`、`/tmp/rm-m4-watcher-smoke.bundle`、`/tmp/m4watcher-*` 输出全部删除；`git worktree list` 无残留、目录不存在、无 `external_watcher_smoke` 常驻进程；未写 DB、未删实验、未启 web/live/回测、未改主树 HEAD。
- 本地：临时 target/日志/bundle/`config/strategy-packs` 副本清理；`/private/tmp/m4watcher-*.json` 仅本地临时（脱敏输出，可删）；worktree 保留为提交载体（clean）。
- **诚实边界**：本次覆盖「生产 watcher 栈 + 真实 ANKR WSS/HTTP + 毕业票池发现 + 单池 V2 Swap/Sync 订阅 + 生产解码 + 内存计数 + 清理脱敏」；**未做**引擎桥真实宿主 pump、DB 落库/对照、实时 JS↔Rust shadow 逐事件对拍、非 WBNB quote 报价率、多池/长时重连演练；**不标 M4 Gate 4**。

## 7. 证据文件

- `docs/rust-migration/gates/m4-182-external-watcher-smoke-evidence.json`（脱敏；本地验证 + 182 两次实测指标/哈希/清理/N1 发现；无 key/完整 URL）。
