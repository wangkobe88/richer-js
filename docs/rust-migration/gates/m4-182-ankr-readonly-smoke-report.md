# M4 Gate 4 真实 ANKR WSS 只读烟测报告（182 实测）

- 执行者：rm-integration-dev
- 日期：2026-12-25
- 被测提交：`d732a1434617997199d9907f60aa8b20d4ac0fec`（`feat(richer-collector): M4 real ANKR WSS read-only smoke tool (library + example + loopback tests)`；父 `0ba2bd742659a8210f44b36098a0240d7503f21c`，含 `82bee2260` 及后续 M3 182 报告提交；相对 `82bee2260` 仅新增本次烟测工具/测试，无生产 CLI/collector 行为变更）
- 本地分支：`feat/m4-ankr-readonly-smoke`（隔离 worktree `/private/tmp/rm-m4-ankr-smoke`；**未改 main、未 push、未碰 Desktop 仓库**）
- 182 隔离工作树：`/home/ubuntu/richer-js-m4ankr`（detached HEAD = 上述提交；测试前 `git status --porcelain` 0 行；测后已删除）
- 182 主树：`/home/ubuntu/richer-js`（测试前后 HEAD 均为 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`；未修改主树工作树/HEAD；仅 `git fetch <bundle>` 写入 `.git/FETCH_HEAD` 与对象，用于创建隔离 worktree）
- **结论：达到「M4 Gate 4 真实 ANKR WSS 外网连接只读烟测」证据目标（范围限定）**——在 182 用生产 `ThreadedWsTransport`（系统 `openssl s_client` 严格校验）真实连接 `rpc.ankr.com:443`，fourmeme / flap 两平台均完成 TLS 握手、WS Upgrade、`newHeads` + 白名单 `logs` 订阅确认，30 秒窗口真实收到并解码日志（fourmeme 1 条 / flap 201 条），解码失败 0、未知 topic0 0、字段合法率 1.0，零 DB/RPC/写库/发单副作用，输出不含 API key。**不构成 Gate 4 完成，不标 Gate 4 通过。**

## 1. 就绪与版本闸门

| 项目 | 值 |
|---|---|
| 182 主树 HEAD（前/后） | `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`（未改） |
| 182 `origin/main`（审计时） | `82bee22606e4671242b539c7d153119acac27609`（主树落后于 origin/main，属既有观察，未改主树） |
| 传输方式 | 本地 `git bundle create 82bee2260..feat/m4-ankr-readonly-smoke`（39,588 B，sha256 `a6d20599…e4837`）scp → 182 `git fetch /tmp/rm-m4-ankr-smoke.bundle feat/m4-ankr-readonly-smoke`（`FETCH_HEAD` 硬断言 = `d732a143…`）→ `git worktree add --detach /home/ubuntu/richer-js-m4ankr d732a143…`；未 push |
| 182 隔离 worktree 闸门 | `HEAD=d732a1434617997199d9907f60aa8b20d4ac0fec`；`git status --porcelain` = 0 行 |
| 版本闸门（worktree 内打印） | Rust：`POINT_TYPE_VERSION="PT333"`、`FACTOR_PREBUY_VERSION="FP183"`、`SELL_POINT_TYPE_VERSION="SPT8"`；JS：`PT333` / `FP183` / `SPT8`（一致）。**主包 DB 版本未查询**（本次严格零 DB 读取/写入，故不断言主包版本） |
| 182 工具链 | `rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)`；`OpenSSL 3.0.13 30 Jan 2024` |
| 构建 | `cargo build --manifest-path rust/Cargo.toml -p richer-collector --example ankr_readonly_smoke --release --offline`（`CARGO_TARGET_DIR=/home/ubuntu/richer-js-m4ankr-target`）：**离线成功，无需 `cargo fetch`**，41.95s，无新依赖/Cargo.toml/Cargo.lock 变更 |
| 构建产物 | `release/examples/ankr_readonly_smoke`，1,601,912 B，sha256 `2bd5694ca986016e1f77eef58c22026edfb20cbd93e3a241956e587884b80260` |
| `.env` 只读副本 | `/home/ubuntu/richer-js/config/.env` → 隔离 worktree `config/.env`（`install -m 600`，3576 B；键名检查含 `ANKR_WS_URL` / `SUPABASE_URL` / `SUPABASE_SERVICE_KEY`，无 `ANKR_API_KEY`；**未打印任何值**；不提交；随 worktree 删除） |
| 磁盘 | 测前 `/` 可用 14G（93%）；release `target` + 隔离 worktree 测后已删，恢复 14G 可用 |
| 现有 live 实验 | 未干扰：`a000d92c-a5d9-46f2-96e1-b69de60ad3cc`（PID 1465911，`/home/ubuntu/richer-js`）测后仍在运行；本次未启/停任何进程、未启 web/回测/live |

## 2. 新增只读烟测入口（不改变生产 CLI/行为）

提交 `d732a1434` 新增（仅增 API/example/test；生产 collector/transport 行为零变更，仅将 `collector.rs` 中 `mask_ws_url`/`host_of_url` 提升为 `pub(crate)` 以供复用）：

- `rust/crates/richer-collector/src/ankr_readonly_smoke.rs`：纯函数消息处理器 + 传输驱动 + 报告结构。
  - **连接**：`run_smoke_platform` 从 `CollectorConfig.ws_url` 解析端点（`ANKR_WS_URL` 或 `ANKR_API_KEY` 推导 `wss://rpc.ankr.com/bsc/ws/<key>`；`--config-file` 可注入实验级 `fourmemeWs/flapWs` 段覆盖），`wss://` 先跑生产 `check_openssl_available_for` 预检，再实例化生产 `ThreadedWsTransport`（`openssl s_client -connect host:port -servername host -verify 5 -verify_return_error -verify_hostname host`；secret 只走 stdin，不进 argv/日志）。
  - **订阅**：`build_subscribe_requests` 与生产 `Collector::on_ws_open` 逐字同形——id=1 `["newHeads"]`、id=2 `["logs", {"address": config.log_addresses(), "topics": [<平台 topic0 白名单>]}]`（fourmeme 5 topic：TokenCreate/TokenPurchase/TokenSale/LiquidityAdded/TradeStop，地址 TokenManagerV2（`subscribeV1` 时加 V1）；flap 5 topic：TokenCreated/TokenBought/TokenSold/LaunchedToDEX/TokenQuoteSet，地址 Portal）。**不订阅 GMGN 路由/聚合路由等全局无关 topic（id=3 刻意省略，sender resolver 不参与）**。连接期间按 collector `pingIntervalMs` 发 WS Ping；服务端 Ping 由生产 transport 自动 Pong。
  - **解码/统计**：复用生产 `topic0` 查找与 `event_decode` 解码器（FM `parse_fm_token_create_fields`/`decode_fm_trade`/`decode_fm_liq`/`decode_fm_trade_stop`；FL `parse_fl_token_created_fields`/`decode_fl_trade`/`decode_fl_launch`/`decode_fl_quote_set`）；内存计数：ack（newHeads/logs + subId）、消息/帧、JSON 解析失败、非对象帧、RPC 错误（脱敏样本）、head/log 推送、未知 topic0、各事件类型 total/decoded_ok/decoded_failed/field_valid、字段合法率（address/topics/txHash/blockNumber/logIndex/data/token address）、distinct token/tx/block、区块范围、延迟摘要（head/log 的 `receipt_wall_ms − block_timestamp_sec×1000`：count/min/median/p95/max）、解码失败样本、脱敏日志样本（token/tx 仅保留 8+4 位掩码）、传输错误/关闭事件/ping/重连计数。**无 DB、无 JSON-RPC 调用（不调 `eth_getBlockByNumber`）、不实例化 `WssEventWriter`、不启 `SenderResolver`、不写任何文件**。
  - **fail-loud 分类**（不含 key）：`missing_url` / `invalid_url` / `config_error` / `openssl_preflight` / `connect_timeout` / `dns_error` / `tcp_connect_error` / `handshake_error` / `transport_error` / `connection_closed_early` / `connection_closed_during_handshake` / `subscribe_not_acked`。错误文本先脱敏（URL 样式 token → `<redacted-url>`、去控制字符、截断 240 字符）；example 输出再按解析出的路径秘密/`ANKR_API_KEY` 二次清洗。
  - **关闭**：成功窗口结束写 WS Close 帧（`graceful_close_sent=true`）并 drop；失败路径 `terminate()`；`ThreadedWsTransport::drop` 回收子进程/线程。
- `rust/crates/richer-collector/examples/ankr_readonly_smoke.rs`：薄 CLI 壳（`--duration-sec`/`--env-file`/`--config-file`/`--platforms`/`--connect-timeout-ms`/`--ping-interval-ms`/`--openssl-program`/`--ca-file`/`--json`/`--help`）。默认 `config/default.json`（缺则内置默认）+ `config/.env`（进程环境变量优先，dotenv fill-missing 语义）；仅显式调用才联网；退出码 0=全部平台连接+订阅+跑满窗口，1=任一平台失败，2=参数/配置错误。日志/JSON 仅含脱敏端点（`wss://host/ws/***`）。
- `rust/crates/richer-collector/tests/ankr_readonly_smoke.rs`：**9 个零外网测试**（见 §3）。

## 3. 本地测试（零真实外网/零真实 key）

命令：`cargo test --manifest-path rust/Cargo.toml -p richer-collector --offline`（worktree `d732a1434`，`CARGO_TARGET_DIR=/private/tmp/rm-m4-ankr-target`）：

- 新测试 `--test ankr_readonly_smoke`：**9 passed / 0 failed / 0 ignored**（1.30s）：
  1. `subscribe_requests_match_production_config_and_whitelists`：FM/FL 订阅 id/方法/地址/topic 白名单与生产配置逐项一致（FM V1 可选；无 id=3/无关 topic）。
  2. `endpoint_resolution_redaction_and_failure_categories`：`ANKR_WS_URL` / `ANKR_API_KEY` 解析、掩码 `wss://rpc.ankr.com/bsc/ws/***`、`missing_url` / `invalid_url` / `openssl_preflight` 分类且不回显哨兵 secret、错误脱敏截断、`mask_hex`。
  3. `fm_message_processor_counts_decode_validity_latency`：ack/head/log/未知 topic0/畸形 ABI/缺 txHash/未知订阅/RPC 错误/非法 JSON/延迟（含 log 先于 head 待定→head 到达回填）精确计数与字段合法率；报告 JSON 不含完整 token/tx。
  4. `fl_message_processor_decodes_all_production_event_types`：FL 5 种事件（TokenCreated/TokenBought/TokenSold/LaunchedToDEX/TokenQuoteSet）解码、计数、延迟、未知 topic0 与解码失败。
  5. `loopback_ws_smoke_end_to_end_with_ping_pong_and_cleanup`：真实 `ThreadedWsTransport` over `ws://127.0.0.1` loopback：校验客户端实际发出生产同形订阅帧、服务端 Ping→客户端自动 Pong、ack/head/create+purchase 解码、延迟、掩码端点、`graceful_close_sent`、输出无 secret、及时退出。
  6. `loopback_ws_connect_refused_fails_loud_without_leaking_secret`：连接拒绝 → `tcp_connect_error` fail-loud、快速退出、无 secret 回显。
  7. `loopback_ws_missing_logs_ack_fails_loud`：只 ack newHeads 无 logs ack → `subscribe_not_acked` fail-loud。
  8. `loopback_tls_wss_smoke_with_openssl_and_ca_verification`：自签 CA + Python TLS WS server + 系统 `openssl s_client` 真实 `wss://` 客户端路径（CA 固定 + hostname 校验通过，收到并解码 FL TokenCreated/TokenBought；无 CA 时严格校验拒连 → `handshake_error`、无 Open、无 secret 泄露）。
  9. `failure_report_json_shape_is_stable`：失败报告 JSON 形状与脱敏。
- 全 crate 回归：**20 suites / 164 passed / 0 failed / 0 ignored**（含 `prod_adapters` 39、`spec_gaps_units` 20 静态红线扫描通过——新模块无 `unwrap/expect/panic/unsafe/SystemTime/.round()/gmgn` 等禁用模式）。
- `RUSTFLAGS="-D warnings" cargo check -p richer-collector --tests --examples --offline`：**0 warning**。
- example 本地零网络负例：`--env-file /nonexistent/.env --platforms flap --duration-sec 1 --json` → exit 1、`failure.category=missing_url`、JSON 完整、无网络尝试。

## 4. 182 真实 ANKR WSS 实测

执行命令（cwd = 182 隔离 worktree；使用其 `config/.env` 与 `config/default.json`）：

```text
/home/ubuntu/richer-js-m4ankr-target/release/examples/ankr_readonly_smoke --duration-sec 30 --json \
  > /tmp/m4ankr-smoke.json 2> /tmp/m4ankr-smoke.err
```

- **退出码 `0`**；stderr **0 字节**；stdout JSON **8,176 字节**（已脱敏；证据存档 `docs/rust-migration/gates/m4-182-ankr-readonly-smoke-evidence.json`，sha256 `6bb263b3b9c13014f0b9ae8cf408cb2f511d6ac9491669ddbe84e09386559082`）。
- **密钥泄露检查（182 上内存比对，不打印）**：`ANKR_WS_URL` 末段 secret 长度 64；`LEAK_IN_OUTPUT=False`；输出含掩码 `wss://rpc.ankr.com/bsc/ws/***`。
- **连接参数（脱敏）**：两平台均 `masked_url=wss://rpc.ankr.com/bsc/ws/***`、`host=rpc.ankr.com`、`tls=true`、`port=443`；生产 `openssl s_client` 严格校验成功（hostname/证书链），WS Upgrade 101 成功。
- **订阅**：两平台 `new_heads_acked=true`、`logs_acked=true`；log 地址分别为 `0x5c952063c7fc8610ffdb798152d69f0b9550762b`（fourmeme TokenManagerV2）与 `0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0`（flap Portal）；白名单 5 topic；窗口内各发 2 次 WS Ping；未订阅无关全局 topic。

| 指标 | fourmeme | flap |
|---|---|---|
| `ok` / `failure` | `true` / `null` | `true` / `null` |
| `connect_elapsed_ms` / `opened` | 50ms / true | 56ms / true |
| `session_elapsed_ms` / 请求窗口 | 30002 / 30000ms | 30002 / 30000ms |
| 收到消息（`messages_total`） | 69 | 269 |
| `new_heads` 推送（`head_pushes`） | 66 | 66 |
| `rpc_results` / `rpc_errors` | 2 / 0 | 2 / 0 |
| `json_parse_failed` / `non_object_frames` / `unknown_frames` | 0 / 0 / 0 | 0 / 0 / 0 |
| `subscription_pushes_unknown` / `malformed_subscription_pushes` | 0 / 0 | 0 / 0 |
| `pings_sent` / `reconnects` / `graceful_close_sent` | 2 / 0 / true | 2 / 0 / true |
| `transport_errors` / `close_events` | 0 / 0 | 0 / 0 |
| `logs_received` | 1 | 201 |
| `decoded_ok` / `decode_failed` | 1 / 0 | 201 / 0 |
| `metadata_valid_logs` / `field_valid_logs` | 1 / 1 | 201 / 201 |
| `field_valid_rate` / `decode_ok_rate` | 1.0 / 1.0 | 1.0 / 1.0 |
| 字段有效计数（address/topics/tx/block/logIndex/data/token） | 1/1/1/1/1/1/1 | 201/201/201/201/201/201/201 |
| 事件类型 | `TokenPurchase` 1（ok 1 / fail 0 / valid 1） | `TokenBought` 140、`TokenSold` 61（均 ok/valid，fail 0） |
| `unknown_topic0` / `decode_failed_samples` | `{}` / `[]` | `{}` / `[]` |
| `distinct_tokens` / `distinct_txs` / `distinct_blocks` | 1 / 1 / 1 | 28 / 199 / 57 |
| 区块范围 | 141341878..141341878 | 141341856..141341921 |
| head 延迟 ms（count/min/median/p95/max） | 66 / 215 / 725.5 / 1122 / 1216 | 66 / 215 / 728 / 1122 / 1211 |
| log 延迟 ms（count/min/median/p95/max） | 1 / 598 / 598 / 598 / 598 | 201 / 225 / 619 / 1124 / 1222 |
| 待定延迟未解析 | 0 | 0 |
| warnings | `[]` | `[]` |

- 延迟定义：`receipt_wall_ms − block_timestamp(sec)×1000`（区块时间戳 1 秒分辨率，含宿主时钟偏移；非信号端到端延迟）。
- 脱敏样本（节选）：fourmeme `TokenPurchase` token `0x2751bf…ffff` tx `0x632a39…782b` block 141341878 logIndex 603；flap 前 8 条样本（`TokenSold`/`TokenBought`，如 token `0x949259…7777`、`0x838284…7777`、`0x1fe1ad…7777` 等）均 `decode_ok=true, metadata_valid=true`。

### 4.1 与 182 现行 JS live collector 的只读对照

- 仅只读查看运行中的 JS live 实验日志 `/home/ubuntu/richer-js/logs/live-start-a000d92c-r1.out`（PID 1465911，仓库主树 `3edb9f6e`；**未查询/写入 DB、未改任何文件**）。
- 时间对齐：evidence 文件 mtime `2026-12-25 12:08:14.316 +0800`（= `04:08:14.316Z`），30.002s 窗口 → 约 `04:07:44.3Z ~ 04:08:14.3Z`。
- JS live 日志在该窗口内 **0 条 `新代币入池`**（最近前后：`04:07:39.814Z` FourMeme 新代币、`04:08:22.012Z` Flap 新代币），与 Rust 冒烟两平台均 **0 条 `TokenCreate`/`TokenCreated`**（只收到交易类事件）一致。
- JS live 日志 `04:07:22.711Z` 记录 Flap 新代币 `黑羊币 0x949259a3972929d502eb16ebd3444522ec297777`；其 `04:08:01.508Z` 买入信号评估即该代币。Rust 冒烟 flap 样本中同一代币 `0x949259…7777` 在 block 141341856..141341858 持续出现（窗口内 28 个 distinct token 之一），区块号与 JS 日志 `04:08:22Z` 的 `block=141341939` 前后衔接（Rust 窗口末块 141341921）。
- 结论：Rust 生产传输/解码的订阅面与事件流和同一时刻 JS 现行 collector 观测一致（同一链、同一合约、同一 topic 白名单、无未知事件/解码失败）；fourmeme 窗口内仅 1 条日志属真实低频（JS 日志同期亦无 fourmeme 新币）。

## 5. 失败分类与实测错误

- 实测：无任何错误（`transport_errors=[]`、`close_events=[]`、`rpc_errors=0`、`decode_failed=0`、`unknown_topic0={}`、`warnings=[]`），无需失败归因；TLS/主机名校验通过、订阅 ack 正常、连接按窗口优雅关闭。
- 工具内置 fail-loud 分类（均有本地测试）：`missing_url`、`invalid_url`、`config_error`、`openssl_preflight`、`connect_timeout`、`dns_error`、`tcp_connect_error`、`handshake_error`、`transport_error`、`connection_closed_early`、`connection_closed_during_handshake`、`subscribe_not_acked`。说明：TLS 校验失败因生产 transport 将 `openssl` stderr 置空（既有 N4 残余），在冒烟中表现为 `handshake_error`（detail「WSS 握手期间连接被关闭」），不泄露 URL；本地 TLS loopback 以无 CA 负例验证该归类。

## 6. 发现的问题与残余（B / N）

| 编号 | 类别 | 描述 | 处置/影响 |
|---|---|---|---|
| B | — | **无阻塞项**（两平台真实连接+订阅+解码+脱敏全部成功） | — |
| N1 | 口径 | 延迟为「区块时间戳(1s) → 客户端收到」且含宿主时钟偏移，不是信号端到端延迟 | 仅作连接/链上滞后摘要；延迟埋点仍由 LAT 台账链路负责 |
| N2 | 范围 | 冒烟为单会话不自动重连（`reconnects=0`）；生产 collector 重连状态机未在真实网络下演练 | 生产重连由既有 `collector_units`/`prod_adapters` loopback 测试覆盖；真实重连留待影子阶段 |
| N3 | 诊断 | TLS 失败细因不可见（`openssl s_client` stderr 空，沿用 M4 残余 N4），归为 `handshake_error` | 不影响成功路径；可选未来修 transport stderr 脱敏日志 |
| N4 | 范围 | 只做 fourmeme/flap `logs` 订阅烟测（newHeads + logs）；**未做** sender resolver SSR RPC、token_create/quote 回填、`WssEventWriter`/DB、引擎桥接、外盘 watcher 真实网络、实时 shadow 对拍 | 明确不在本次范围；见 §7 |
| N5 | 观测 | fourmeme 30s 仅 1 条日志、flap 201 条，流量随时间段波动 | 真实低频；与 JS live 日志同日同时段一致 |
| N6 | 环境 | 182 主树 HEAD `3edb9f6e` 落后 `origin/main` `82bee2260`；另有并行会话/既有 worktree | 隔离 worktree 锚定 `d732a1434` 并打印版本闸门；未改主树/他人文件 |
| N7 | 范围 | 未查询 DB 主包版本（严格零 DB） | 版本闸门仅断言注册表常量 PT333/FP183/SPT8 |

## 7. 诚实边界（未做 / 不宣称）

- **不标 Gate 4 完成**：本次仅补齐「真实 ANKR WSS 外网连接 + 生产传输/订阅/解码 + 只读计数」证据，范围限定。
- 未接入 DB（不实例化 `WssEventWriter`/Supabase 客户端、不写 `wss_events`/`wss_price_ticks`、未删除/修改任何实验或数据行）。
- 未接入引擎/collector host 真实运行（未 `CollectorRuntime` 全栈、未 FA/TokenPool、未回填 RPC、未 sender resolver）。
- 未做外盘 `external_market_watcher` / `AnkrWsClient` 真实外网 smoke。
- 未做实时 JS↔Rust shadow 对拍（仅同期 JS live 日志只读大致对照，无逐帧对拍、无延迟分布对拍）。
- 未启动 web server、未运行 live 发单、未启停任何实验进程、未动 182 主树。
- 真实 `wss://` 覆盖：182 成功路径（`rpc.ankr.com:443`）+ 本地自签 CA/hostname 校验正负例 loopback；未测代理/弱网/超长运行。

## 8. 清理状态

- 182 隔离 worktree `/home/ubuntu/richer-js-m4ankr` 已 `git worktree remove --force` 删除（`git worktree list` 无 `m4ankr`；目录不存在；内含 `.env` 副本与 worktree 元数据一并清除）。
- 182 构建目录 `/home/ubuntu/richer-js-m4ankr-target` 已 `rm -rf`；`/tmp/rm-m4-ankr-smoke.bundle`、`/tmp/m4ankr-*` 临时文件已删。
- 未启动常驻进程（`pgrep ankr_readonly_smoke` 无进程）；未写库、未删实验、未启 web/live/回测；未触碰主树 `config/.env`。
- 182 主树 HEAD 前后 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f` 未变；磁盘可用恢复 14G。
- 本地：本报告与脱敏 evidence 提交在分支 `feat/m4-ankr-readonly-smoke`（不 push）；本地 main 未改；本地 worktree `/private/tmp/rm-m4-ankr-smoke` 保留为提交载体。
- 证据文件：`docs/rust-migration/gates/m4-182-ankr-readonly-smoke-evidence.json`（脱敏 JSON，无 key/完整 URL；与 182 输出 sha256 一致）。

## 9. 结论

- **真实 ANKR WSS 只读烟测成功（范围限定）**：生产 `ThreadedWsTransport` + `openssl s_client` 严格 TLS 在 182 连接 `rpc.ankr.com:443`，fourmeme/flap 两平台均握手/订阅/解码成功；30s 窗口收到并解码 1 + 201 条真实日志，字段合法率 100%、解码失败 0、未知 topic0 0、无 RPC/传输错误、无密钥泄露、零 DB/写库/发单副作用；与同刻 JS live collector 日志一致。
- **残余与边界见 §6/§7；不构成 M4 Gate 4 完成；Gate 4 审批仍待用户裁定。**
