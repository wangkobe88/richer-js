# QA 独立验证报告：M4 真实 ANKR WSS 只读烟测工具 / 本地测试 / 182 证据审计

- **验证人**：rm-qa（独立验证，不依赖提交方自测结论）
- **日期**：2026-12-25
- **验证对象**：main 合并提交 `50012fd6581c6ec3844ee117d25533e810e729b4`（`feat(rust-collector): real 182 ANKR WSS read-only smoke (TLS+WS handshake/subscribe/decode 0 errors; 30s evidence)`；双父合并 `485eea1d8` + `25a3211d0`，交付分支 `feat/m4-ankr-readonly-smoke`）
  - 工具/测试提交：`d732a1434617997199d9907f60aa8b20d4ac0fec`（父 `0ba2bd742`）
  - 报告/证据提交：`25a3211d0d66ceace34e4f576503f8a6ac960998`（父 `d732a1434`）
- **快照基线**：main HEAD `74abebee991b3f71a1b94282284115dd26e44888`（含 `50012fd65` 及后续仅 QA 报告 `74abebee9`）
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-ankr 74abebee9`；全部构建/测试/probe/tamper 在 `/private/tmp/qa-m4-ankr` 内执行（`CARGO_TARGET_DIR=/private/tmp/qa-m4-ankr-target`）；未改 main、未 push、未触碰 Desktop 仓库；未修改被测代码（tamper 后逐项恢复，`git status --porcelain` 为空）。
- **零真实外网 / 零真实 DB / 零真实 key**：cargo 全程 `--offline`；本地仅 127.0.0.1/localhost loopback；**未重跑 182 真实外网**（182 证据按离线审计 + 内部一致性核对处理，无法本地复核的部分如实记为 N）；未打印任何 secret。
- **环境**：macOS Darwin 24.1.0（arm64）；`rustc 1.100.1 (20ddd0171 2026-11-25)`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；`OpenSSL 3.0.16 11 Feb 2025`；`Python 3.12.7`。
- **范围限定**：本报告仅验证「M4 只读烟测工具/本地测试/182 证据与报告审计」，**不构成 M4 Gate 4 完成，不构成 M4/M5/M6 验收**。

---

## 0. 结论摘要

**结论：PASS（范围限定：只读烟测工具 / 本地测试 / 证据审计；B = 0，N = 12）**

`50012fd65` 对 M4 只读烟测的交付内容与声明一致：生产代码仅将 `mask_ws_url`/`host_of_url` 提升为 `pub(crate)` 并新增诊断模块声明（**0 行为变更、0 新 crate、0 Cargo 改动**）；烟测工具真实复用生产 `ThreadedWsTransport`（`openssl s_client` 严格校验）与生产 `topic0`/`event_decode` 解码器，无参（缺端点）fail-loud 不联网、不写 DB/文件/发单；本地 `richer-collector` 测试 **20 suites / 164 passed / 0 failed / 0 ignored**（新增 `ankr_readonly_smoke` 9/9）与 `-D warnings` 0 警告独立复现；5 项 tamper 被 committed 测试精确捕获，另发现 2 处测试盲区（非阻塞 N）；182 evidence JSON 大小/sha256 与报告一致、字段与 example 输出 schema 逐键一致、内部计数算术/区块节奏/延迟口径自洽、无 64 位 key 或 URL secret 泄漏；182 远程执行细节与 JS live 日志对照无法本地独立复核（记为 N）。

| # | 验证项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 改动范围 / 生产影响 | **PASS** | `git diff 485eea1d8 50012fd65`：仅新增 lib/example/test 与文档；生产源码 diff = `mask_ws_url`/`host_of_url` 两处 `fn`→`pub(crate) fn` + `lib.rs` 一行 `pub mod`；`git diff 82bee2260 50012fd65 -- rust/**/Cargo.toml rust/Cargo.lock` 空 |
| 2 | 工具入口与零副作用 | **PASS** | example 仅读 `config/.env`/`config/default.json`/`--config-file`，无参缺端点 → `missing_url` exit 1、零网络；`src/ankr_readonly_smoke.rs` 无 DB/`WssEventWriter`/`SenderResolver`/JSON-RPC/发单/文件写；`config/default.json` 两平台 `endpointFrom=env`、`endpoint=null`（默认不隐式连接） |
| 3 | 订阅形状与生产/JS 一致 | **PASS** | `build_subscribe_requests` 与 `Collector::on_ws_open` 逐形一致：id=1 `["newHeads"]`、id=2 `["logs",{address: config.log_addresses(), topics:[平台白名单]}]`；FM 5 topic（`subscribeV1` 加 V1 地址）、FL Portal+5 topic；**刻意不订 id=3 聚合路由事件**（resolver 不参与）且报告已披露；独立 loopback probe 实抓客户端订阅帧与生产形逐键一致 |
| 4 | 解码/计数/延迟/字段合法率 | **PASS（附 N）** | 复用生产 `fm_topic0_lookup`/`fl_topic0_lookup` 与 `event_decode` 8 个解码函数；延迟 = `receipt_wall - block_ts_sec*1000`，log 先于 head 走 pending→head 回填、收尾未解析计数；字段合法率分母口径见 N6；独立 probe 验证非对象 log/未知 topic 计数 |
| 5 | 脱敏 / 错误分类 / 关闭超时 | **PASS（附 N）** | 端点输出 `wss://rpc.ankr.com/bsc/ws/***`；userinfo URL 直接判 `invalid_url`；query/fragment/自定义路径掩码经 probe 验证；12 类 fail-loud 分类 + 240 字符截断；example 二次 `scrub_secrets`（probe 验证裸 secret 在输出被替换 `***`）；成功窗口发 WS Close、失败 `terminate()`、Drop 回收；minor 语义见 N4/N5 |
| 6 | 本地测试（计数 / 零外网 / 警告） | **PASS** | `cargo test -p richer-collector --offline`：**20 result lines / 164 passed / 0 failed / 0 ignored**；`ankr_readonly_smoke` **9 passed / 0 failed / 0 ignored**（~1.3–1.7s，`--nocapture` 无 skip 行，TLS 自签 CA 正负例实际执行）；`RUSTFLAGS="-D warnings" cargo check --tests --examples --offline` exit 0 无警告；测试无 `#[ignore]`、无外部域名连接、无真实 key |
| 7 | 独立 probe | **PASS** | 外部 loopback probe：example 二进制端到端 graceful（exit 0、6 msgs、2 logs、ping 3、`graceful_close_sent=true`、secret 0 命中）与 server 提前断开（exit 1 `transport_error`、secret 被 scrubbed）；`--help`/bad arg/bad config/越界 duration/未知平台/坏 openssl 退出码与分类；URL 掩码与裸 secret、非对象 log 计数 |
| 8 | tamper 反证 | **PASS（附 N）** | **5/5 已覆盖路径被捕获**（T1 去 URL 掩码→5 failed；T2 FL 白名单换 FM→1 failed；T3b Err 分支不记 decode_failed→2 failed；T4 graceful 标志恒 false→2 failed；T6 延迟 +1000ms→3 failed）；另 3 项（T3/T7 非对象 log 分支、T5 token_valid 条件）未被捕获 → 测试盲区 N3 |
| 9 | 182 evidence/报告一致性 | **PASS（附 N）** | evidence 8,176 B，sha256 `6bb263b3…9082` 与报告声明**逐字一致**；字段 schema 与 example 真实输出逐键一致（top/platform/transport/events/latency/sample 全 eq）；`messages_total` 69/269 = 2 rpc + 66 head + 1/201 log；`140+61=201`；66 head ≈ 141341856..141341921（0.45s/块，与 §4.1 JS 日志 `block=141341939` 晚 ~18 块/8.1s 衔接）；报告表格逐项与 evidence 一致；无 64 位 key/URL path 泄漏 |
| 10 | 诚实边界 / 未做声明 | **PASS** | 报告/README/spec 明确「不构成 Gate 4」、未接 DB/`WssEventWriter`/sender resolver/引擎桥/外盘 watcher/实时 shadow、单会话不重连、延迟含时钟偏移与 1s 分辨率、未查 DB 主包版本；代码审阅确认真实生产 transport + 真实解码器（非模拟/硬编码） |

---

## 1. 环境、快照与提交结构

```bash
git -C /Users/nobody1/Codes/richer-js rev-parse HEAD
# 74abebee991b3f71a1b94282284115dd26e44888
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-ankr 74abebee9
# HEAD is now at 74abebee9 docs(rust-migration): QA M6 real-binary smoke PASS (scope-limited; N-1..N-6)
git -C /private/tmp/qa-m4-ankr log --format='%h %p %s' -3 50012fd65
# 50012fd65 485eea1d8 25a3211d0 feat(rust-collector): real 182 ANKR WSS read-only smoke (...)
# 25a3211d0 d732a1434 docs(rust-migration): M4 182 real ANKR WSS read-only smoke report + evidence
# d732a1434 0ba2bd742 feat(richer-collector): M4 real ANKR WSS read-only smoke tool (library + example + loopback tests)
git -C /private/tmp/qa-m4-ankr merge-base --is-ancestor d732a1434 50012fd65 && echo ok   # ok
git -C /private/tmp/qa-m4-ankr merge-base --is-ancestor 25a3211d0 50012fd65 && echo ok   # ok
git -C /private/tmp/qa-m4-ankr diff d732a1434 50012fd65 --stat
# README.md / 两份 gate 文档 / collector-core.md / richer-web spec + test（均来自 main 第一父 485eea1d8）
# —— rust/crates/richer-collector 无任何差异（合并后 collector 内容 ≡ d732a1434）
git -C /private/tmp/qa-m4-ankr diff 82bee2260 50012fd65 -- rust/Cargo.toml rust/Cargo.lock 'rust/**/Cargo.toml'
# 空：无 Cargo 变更 / 无新 crate
```

- `50012fd65` 相对第一父 `485eea1d8` 的 9 文件 diff 即本交付：2 份 gate 文档 + collector-core §15.8 + README 附录 + collector 3 个新文件 + `collector.rs` 4 行（±2）+ `lib.rs` 1 行。
- 合并冲突仅 `docs/rust-migration/README.md`：合并结果同时保留 M6 附录与 M4 附录（`git diff d732a1434 50012fd65 -- docs/rust-migration/README.md` 核对无丢失）。
- 提交范围说明（N8）：报告第 5 行「相对 `82bee2260` 仅新增本次烟测工具/测试」措辞略不准确——`82bee2260..d732a1434` 另含两个 M3 报告提交（`4aa3fee5a`/`0ba2bd742`）；但相对 `d732a1434` 的直接父 `0ba2bd742`，确仅新增 5 个烟测相关文件（+2879/-2）。

---

## 2. 改动范围与生产影响

```bash
git -C /private/tmp/qa-m4-ankr diff 485eea1d8 50012fd65 -- rust/crates/richer-collector/src/collector.rs rust/crates/richer-collector/src/lib.rs
# collector.rs: -fn mask_ws_url(...)  +pub(crate) fn mask_ws_url(...)
# collector.rs: -fn host_of_url(...)  +pub(crate) fn host_of_url(...)
# lib.rs:      +pub mod ankr_readonly_smoke;
```

- 生产源码**仅可见性调整 + 模块声明**，函数体逐字未变 → 0 行为变更；无新 CLI 入口（`grep -rn ankr_readonly_smoke rust/crates/richer-collector/src` 仅 `lib.rs` 与模块自身/注释）。
- 无新增外部 crate；`serde_json` 的 `preserve_order` feature 为既有（`rust/crates/richer-collector/Cargo.toml:11`），与 evidence JSON 顺序一致。
- 新模块无禁用模式：`grep -nE 'unsafe|\.unwrap\(\)|\.expect\(|panic!|SystemTime|\.round\(\)|gmgn' rust/crates/richer-collector/src/ankr_readonly_smoke.rs` **0 命中**（仅注释提及 `WssEventWriter`）；`spec_gaps_units::collector_redline_static_scans` 遍历 `src/**/*.rs` 20 tests 通过。example 使用 `SystemTime` 仅作 CLI wall clock（例文件不在 `src/` 红线扫描范围，也不参与生产路径）——报告「新模块无 SystemTime」对 library 模块成立（N12 仅为表述澄清）。
- 新模块导入仅 `collector::{host_of_url, mask_ws_url}`、`config`、`event_decode`、`sinks::WsTransport`、`topic0`、`types::parse_int_hex`、`ws_protocol`、`ws_transport`；**无** DB client / `WssEventWriter` / `SenderResolver` / `toml`/`reqwest`/`tokio` 等。example 仅 std + `serde_json` + 本库，仅 `std::fs::read_to_string` 读配置，无写文件、无子进程除生产 transport 的 `openssl`。

---

## 3. 代码审阅要点

### 3.1 订阅形状与生产/JS 一致

- 生产 `Collector::on_ws_open`（`collector.rs:990-1018`）：
  - id=1 `{"jsonrpc":"2.0","id":1,"method":"eth_subscribe","params":["newHeads"]}`
  - id=2 `{"jsonrpc":"2.0","id":2,"method":"eth_subscribe","params":["logs",{"address": cfg.log_addresses(), "topics":[whitelist]}]}`
  - 仅当传入 resolver ∧ `router_event_map_enabled()` 时另发 id=3 聚合路由事件。
- 烟测 `build_subscribe_requests`（`ankr_readonly_smoke.rs:186-218`）逐键同形；不传 resolver，**id=3 刻意省略**并在模块/报告披露（sender resolver 不在本次范围）。`log_addresses()` 经 `lower_addr_opt` 小写化；FM 默认 `[TokenManagerV2]`（`subscribeV1` 时追加 V1），FL `[Portal]`。
- `topic0.rs` 白名单：FM 5 个（TokenCreate / TokenPurchase / TokenSale / LiquidityAdded / TradeStop）、FL 5 个（TokenCreated / TokenBought / TokenSold / LaunchedToDEX / TokenQuoteSet）；evidence/报告地址与 topic 数（5）一致。
- 独立 loopback probe 实抓客户端帧（`/private/tmp/qa-m4-probe/server.log`）：
  `[{"id":1,...,"params":["newHeads"]},{"id":2,...,"params":["logs",{"address":["0xe2ce6ab8…9de0"],"topics":[["0x504e7f…","0xa800a2…","0x03a469…","0x6e4f47…","0x3ceb90…"]]}]}]` 与生产形一致，无无关全局 topic。

### 3.2 消息处理 / 解码 / 统计 / 延迟

- 解码复用生产：FM `parse_fm_token_create_fields`/`decode_fm_trade`/`decode_fm_liq`/`decode_fm_trade_stop`；FL `parse_fl_token_created_fields`/`decode_fl_trade`/`decode_fl_launch`/`decode_fl_quote_set`；事件名/分类走 `fm_topic0_lookup`/`fl_topic0_lookup` 与 `*_event_name`。
- 计数口径：
  - `messages_total` 每文本帧 +1；JSON 解析失败 / 非对象帧分别计数并提前返回；ack（id=1/2 且 result string）置 `ack_*` + `sub_id`、`rpc_results++`；RPC error（带非 null id 或裸 error）入 `rpc_errors` + 脱敏样本（≤8，截断 240）；`eth_subscription` push 按 `subscription` 匹配 head/log subId，未知/畸形分别计数；其余 `unknown_frames`。
  - `handle_head`：`parse_int_hex(number/timestamp)` 非有限 → `malformed_heads++`；写入 `block_times`（BTreeMap 容量 600，逐出最小块号）；记录 head 延迟；回填同块 `pending_latency`。
  - `handle_log`：`logs_received++`；非对象 → `logs_decode_failed++`、`by_type["<non_object_log>"].total++`（见 N3）、样本；否则统计 7 项字段有效性（address/topics/tx_hash/block_number/log_index/data 分母 logs_received；token_address 分母 decoded_ok），`metadata_valid = address∧topics∧tx∧blockNumber∧logIndex∧data`；延迟在已知块查 `block_times`，未知块入 pending（上限 5000，超限计 unresolved）；未知 topic0 不入 by_type、仅入 `unknown_topic0` 映射与样本；已知事件解码成功 `logs_decoded_ok++`、token 合 `is_addr` 才记 `field_validity.token_address`/`distinct_tokens`，`valid = metadata_valid ∧ token_valid` 计 `logs_field_valid`/`by_type.field_valid`；解码失败 `logs_decode_failed++` 与 `by_type.decoded_failed++`。
  - `finish` 结算遗留 pending 为 unresolved、汇总 head/log 延迟、distinct 集合与 block_min/max。
- 延迟口径 = `wall_clock_ms - block_timestamp_sec*1000`（1s 分辨率，含宿主时钟偏移），与 evidence `latency.definition` 字符串逐字一致；`summarize_latency` 中位（偶数取中二均值）与 p95（`ceil(n*0.95)-1` 下标）与测试数值精确对账（FM 6 样本中位 1650/p95 1800、FL 7 样本中位 800/p95 1100 均手算复核一致）。
- 比率口径（N6）：`field_valid_rate = field_valid_logs / logs_received`（含未知 topic/非对象 log）；`decode_ok_rate = decoded_ok / (decoded_ok + decode_failed)`（不含未知 topic）。代码注释已说明；报告未展开分母，evidence 两平台全为已路由事件故 1.0 不受影响。

### 3.3 脱敏 / 错误分类 / 超时与关闭

- `redact_endpoint` = 生产 `parse_ws_url` 校验 + `mask_ws_url` + `host_of_url`；probe 验证：
  - `wss://user:pass@…` → `invalid_url`（production `parse_ws_url` 同样拒绝 userinfo）；
  - `wss://rpc.ankr.com/bsc/ws/KEY?api_key=…` → `wss://rpc.ankr.com/bsc/ws/***`（query/fragment 去除）；
  - `wss://rpc.ankr.com:8443/custom/path/SECRET` → `wss://rpc.ankr.com:8443/***`；`/bsc/ws/KEY/sub/extra` → `/bsc/ws/***/sub/extra`；
  - logger/报告不含完整 path/key。
- 错误文本 `sanitize_error_text`：去控制字符、含 `://` 的空白 token 整段换 `<redacted-url>`、截断 240；但对**裸 secret token（不含 `://`）不脱敏**（N4）。example 在最终 stdout 上再以 `collect_secrets`（`ANKR_WS_URL` 末段、`ANKR_API_KEY`、各 config `ws_url` 末段，长度 ≥8）做 `scrub_secrets`；probe 让服务端在 RPC error message 中嵌入裸 secret，最终输出为 `probe error with *** embedded`，stdout+stderr 对 secret 0 命中。
- 生产 transport 错误字符串核对（`ws_transport.rs`）：`WSS 连接超时` / `openssl 启动失败` / `无法执行` / `WSS 域名解析失败` / `WSS TCP 连接失败` / `WSS 握手期间连接被关闭` / `WSS 握手失败: HTTP <code>` / `WSS 读取失败` 等**均不含 URL path/secret**（TLS `openssl` stderr 置空，既有 M4 残余）；`classify_transport_error` 对各类文本映射 `connect_timeout`/`openssl_preflight`/`dns_error`/`tcp_connect_error`/`handshake_error`/`transport_error` 经测试与 probe 验证。
- 超时/关闭：
  - `run_session_with_transport`：循环截至 `t0+duration`；`!opened ∧ now ≥ t0+connect_timeout+2s` → `connect_timeout`；deadline 后 `!opened` → `connect_timeout`；opened 且无错误但 ack 不齐 → `subscribe_not_acked`；`WsEvent::Error` 记 failure+fatal；`WsEvent::Close`（若尚无 failure）按 opened 判 `connection_closed_early` / `connection_closed_during_handshake`。
  - 成功路径先 `transport.close()`（发 Close 1000）再 `graceful_close_sent=true`；失败路径 `terminate()`；`ThreadedWsTransport::Drop` join 线程并回收 `openssl` 子进程（既有测试覆盖）。minor：`close()` 的写结果被忽略，`graceful_close_sent=true` 仅表示「尝试发送」（N5）。
  - example 每平台一线程，join 后按请求顺序排序输出；线程 panic 转 `thread_panic` 失败报告；无参缺端点 `missing_url` exit 1、参数/配置错 exit 2，均不进入 transport。

### 3.4 生产 transport / 解码真实性

- `run_smoke_platform` 在 `endpoint.tls` 时先 `check_openssl_available_for`（校验 `openssl version` 与 `s_client -help` 含 `-verify_hostname`/`-verify_return_error`），再 `ThreadedWsTransport::with_config(WsTransportConfig{...})`；`ThreadedWsTransport` 为生产 transport（`openssl s_client -quiet -connect host:port -servername host -verify 5 -verify_return_error -verify_hostname host`，URL path 仅经 stdin/socket 发送，不进 argv/日志）。
- 解码与订阅均直接调用生产符号（非模拟 HTTP 结果、非硬编码计数）；evidence 计数来自真实收到的帧由同一处理器累计。

---

## 4. 本地测试与静态检查

### 4.1 测试计数（独立复现）

```text
CARGO_TARGET_DIR=/private/tmp/qa-m4-ankr-target cargo test --manifest-path rust/Cargo.toml -p richer-collector --offline
```

| 测试二进制（20 条 result） | passed | failed | ignored |
|---|---|---|---|
| unittests src/lib.rs / src/bin/backfill_token_creates.rs | 0 / 0 | 0 | 0 |
| **tests/ankr_readonly_smoke.rs（新）** | **9** | 0 | 0 |
| cli_units | 3 | 0 | 0 |
| collector_fixture_replay | 4 | 0 | 0 |
| collector_units | 30 | 0 | 0 |
| core_units | 10 | 0 | 0 |
| dotenv_units | 3 | 0 | 0 |
| external_pool_fixture_parity | 7 | 0 | 0 |
| external_pure_fixture_parity | 5 | 0 | 0 |
| external_watcher_fixture_parity | 2 | 0 | 0 |
| external_wiring_contract_units | 7 | 0 | 0 |
| external_wiring_fixture_parity | 1 | 0 | 0 |
| external_ws_client_fixture_parity | 1 | 0 | 0 |
| m4_collector_fixture_replay | 2 | 0 | 0 |
| prod_adapters | 39 | 0 | 0 |
| sender_resolver_units | 10 | 0 | 0 |
| spec_gaps_units | 20 | 0 | 0 |
| writer_backfill_units | 11 | 0 | 0 |
| Doc-tests richer_collector | 0 | 0 | 0 |
| **合计** | **164** | **0** | **0** |

- 与报告/README 声明「20 suites / 164 passed / 0 failed / 0 ignored」「ankr_readonly_smoke 9 passed」「prod_adapters 39、spec_gaps_units 20」逐项一致。
- 新测试 `--nocapture` 运行 9/9 passed（1.71s），无任何 `skip loopback_tls_wss_smoke...` 输出 → TLS 自签 CA 正负例实际执行（本机 openssl 3.0.16 / python3 3.12.7）；测试文件无 `#[ignore]`，无外部域名连接（`rpc.ankr.com` 仅出现在 `missing_url`/`invalid_url`/坏 openssl preflight 之前即返回的配置字符串里，不进入 transport；其余网络仅 `127.0.0.1`/`localhost` loopback）。
- `RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml -p richer-collector --tests --examples --offline` → `Finished dev ...`，**0 warning**。
- 测试后无 `rm-m4-ankr-tls-*` 临时目录、无 leftover 进程。

### 4.2 独立 probe（外部脚本 + 真实 example 二进制 / 临时探针，未进仓库）

1. **CLI 负例（零网络）**：`--help` exit 0；`--env-file /nonexistent --platforms flap --duration-sec 1 --json` → exit 1、stderr 0 字节、`ok:false`、`failure.category=missing_url`、JSON 结构完整（与 evidence 顶层/平台键集一致）；`--bogus`/`--duration-sec 0`/`601`/`--platforms gang`/坏 `--config-file` JSON → exit 2；wss 端点 + `--openssl-program /nonexistent/openssl-xyz` → exit 1、`openssl_preflight`、endpoint 已脱敏 `wss://rpc.ankr.com/bsc/ws/***`、`opened:false`、输出对 `SECRET_PROBE…` 0 命中。
2. **loopback 端到端（Python WS server + 真实 example 二进制 + 生产 `ThreadedWsTransport` over `ws://127.0.0.1`）**：服务端正常保持 > 窗口 → exit 0、`opened:true`、`failure:null`、6 帧=2 ack+1 head+2 log+1 RPC error、`TokenBought` 1 / `TokenSold` 1 全 `decoded_ok/field_valid`、`pings_sent=3`（`--ping-interval-ms 250`，1s 窗口）、`graceful_close_sent:true`、`transport_errors:[]`、`close_events:[]`、secret 0 命中；服务端在窗口内断开 → exit 1、`failure.category=transport_error`、`close_events[0].code=1006`、`graceful_close_sent:false`、secret 仍被 scrub。
3. **脱敏与消息处理细节**（临时 example 探针，跑后删除）：上节 3.3 掩码用例；`sanitize_error_text` 对裸 token 不脱敏 vs example scrub；非对象 log push + 未知 topic0：`logs_received=2 / decode_failed=1 / metadata_valid_logs=1 / field_valid=0 / field_valid_rate=0.0 / decode_ok_rate=0.0 / token_address=0 / unknown_topic0={0xee…:1}`；`by_type["<non_object_log>"] = {total:1, decoded_ok:0, decoded_failed:0, field_valid:0}`（见 N3）；样本掩码 `0xaaaaaa…aaaa`、token `***`。
4. **evidence schema 对照**：将 example 真实输出与 `m4-182-ankr-readonly-smoke-evidence.json` 递归键集对比 → 顶层 / platform / transport / events / latency / sample 键集完全相等（仅事件类型名不同）；evidence 字段顺序符合既有 `serde_json preserve_order` 的 example 输出序。
5. **测试真实性核对**：`loopback_ws_smoke...` 断言真实收到客户端订阅帧、服务端 Ping→生产 transport 自动 Pong、`/ws/<secret>` path 被服务端读取、graceful close；`loopback_tls...` 经系统 `openssl s_client` 到自签 CA + Python TLS WS server，CA 固定正例与无 CA 负例（`handshake_error`、`opened=false`）均实际执行。

### 4.3 tamper 反证（在隔离 worktree 临时改 `src/ankr_readonly_smoke.rs`，逐项跑 `--test ankr_readonly_smoke` 后恢复）

| # | tamper | 结果 | 捕获断言 |
|---|---|---|---|
| T1 | `redact_endpoint` 的 `masked_url` 直接返回原 URL | **FAIL（4 passed / 5 failed）** | redaction + 4 个 loopback secret 泄漏断言 |
| T2 | `build_subscribe_requests` 的 Flap 白名单换成 FM 白名单 | **FAIL（8 passed / 1 failed）** | `subscribe_requests_match_production_config_and_whitelists` |
| T3b | `handle_log` 的 Err 分支去掉 `logs_decode_failed += 1` | **FAIL（7 passed / 2 failed）** | FM/FL 解码失败计数测试 |
| T4 | `transport.close()` 后 `graceful_close_sent = false` | **FAIL（7 passed / 2 failed）** | loopback E2E / missing-logs-ack 的 graceful 断言 |
| T6 | log 延迟额外 `+1000.0` ms | **FAIL（6 passed / 3 failed）** | FM/FL 延迟数值 + loopback 延迟断言 |
| T3 | 去掉 `handle_log` **非对象 log 分支**的 `logs_decode_failed += 1`（源码首个匹配） | **PASS（9/9）未捕获** | 无测试覆盖非对象 log → N3 |
| T7 | 非对象 log 分支不记 `logs_decode_failed` | **PASS（9/9）未捕获** | 同上 → N3 |
| T5 | `valid = metadata_valid && token_valid` 改为 `valid = metadata_valid` | **PASS（9/9）未捕获** | 无「解码成功但 token 非合法地址」用例 → N3 |

恢复后 `git status --porcelain` 为空、`git diff --stat` 无输出（源码字节级还原）。

---

## 5. 182 证据与报告一致性核对（离线审计；未重跑 182）

### 5.1 文件与哈希

- `docs/rust-migration/gates/m4-182-ankr-readonly-smoke-evidence.json`：**8,176 B**，sha256 `6bb263b3b9c13014f0b9ae8cf408cb2f511d6ac9491669ddbe84e09386559082` —— 与报告 §4「stdout JSON 8,176 字节 / sha256 `6bb263b3…9082` / 证据存档」**完全一致**（存档即宣称输出）。
- 证据含 `tool/schema/ok/scope/env_file_loaded/duration_sec/platforms` 顶层键且与 example 输出 schema 逐键一致；`scope` 文案与 example 源码第 517 行逐字一致；`latency.definition` 与库第 469 行逐字一致。
- evidence/README/spec/新代码内**无** 64 位 hex 密钥、无完整 URL path、无 `/Users/...`/Desktop/`/home/ubuntu` 宿主路径（报告除外，见 N11）。64 位 hex 仅出现在报告中的 git SHA 与 sha256（`d732a143…`/`0ba2bd742…`/`3edb9f6e…`/`82bee2260…`/二进制与 evidence sha256）；evidence 中无 64 位 hex（仅有 40 位合约地址与 32 位 subId）。

### 5.2 计数算术与内部一致性（逐项手算/脚本复核）

| 核对项 | 值 | 一致性 |
|---|---|---|
| FM `messages_total` 69 | 2 ack(`rpc_results`) + 66 `head_pushes` + 1 `logs_received` = 69 | ✓ |
| FL `messages_total` 269 | 2 + 66 + 201 = 269 | ✓ |
| FL `by_type` | TokenBought 140 + TokenSold 61 = 201 = `logs_received` = `decoded_ok`；fail 0；field_valid 201 | ✓ |
| FM `by_type` | TokenPurchase 1（ok 1 / fail 0 / valid 1） | ✓ |
| 字段有效计数 | FM 1×7；FL 201×7（token_address 分母 decoded_ok=201） | ✓ |
| 比率 | `field_valid_rate=1.0`（201/201）；`decode_ok_rate=1.0`（201/201） | ✓ |
| 延迟 count | head 66 = `head_pushes`；log 201 = `logs_received`；`pending_log_latency_unresolved=0` | ✓ |
| 区块范围 / 节奏 | FL log 块 141341856..141341921（跨 65 块 = 66 块，恰等于 `head_pushes=66`；0.4545 s/块 ≈ BSC 0.45s）；FM 单 log 块 141341878 落于同窗 | ✓ |
| 报告 §4.1 对照算术 | JS 日志 `04:08:22Z block=141341939` vs Rust 末块 141341921：+18 块 × 0.45s ≈ +8.1s；窗口结束 `04:08:14.3Z` + 8.1s ≈ `04:08:22.4Z` | ✓（仅算术自洽，日志本身无法本地复核 → N9） |
| `pings_sent=2` | 默认 `pingIntervalMs=10000`（`config/default.json` 核实），开连后 10s/20s 各 1 次，30s 截止前 2 次 | ✓ |
| `samples` 条数 | 默认 `max_samples=8`：FL 8 条（上限）、FM 1 条 | ✓ |
| 报告表格 ↔ evidence | 30+ 项（opened/connect/session/messages/heads/rpc/pings/reconnects/graceful/errors/logs/decoded/field/rates/distinct/block range/latency/warnings/samples）逐项一致 | ✓ |
| 订阅地址 | FM `0x5c95…762b`（TokenManagerV2）、FL `0xe2ce…9de0`（Portal），与 `config.rs` 常量小写一致；`topic_whitelist_count=5` | ✓ |
| 端点 | 两平台均 `masked_url=wss://rpc.ankr.com/bsc/ws/***`、`host=rpc.ankr.com`、`tls=true`、`port=443`；无 key/path | ✓ |

### 5.3 报告结构与诚实边界

- 报告 §6 列出 N1–N7（延迟口径含时钟偏移/1s 分辨率、单会话不重连、TLS 失败细因不可见、范围未含 SSR/回填/DB/引擎桥/外盘 watcher/shadow、FM 低频 1 条、182 主树落后、未查 DB 主包版本）；§7 明确未接入 DB/引擎/外盘/实时 shadow、未启 web/live/回测、未动主树；§8 清理声明；§9 明确「不构成 M4 Gate 4 完成；Gate 4 审批仍待用户裁定」。README 附录与 spec §15.8 同步同一诚实边界（「不构成 Gate 4」）。**与任务要求一致，无夸大。**
- 本 QA 无法远程复核、如实记为 N 的 182 声明：隔离 worktree 创建/删除与 `.env` 复制、182 主树 HEAD 前后不变（`3edb9f6e` 在本地仓库对象库存在，为 daily sybil 提交）、release 构建 41.95s/二进制 sha、182 内存泄漏检查 `LEAK_IN_OUTPUT=False`、JS live 日志逐条对照（N2/N9）、`ANKR_WS_URL` 末段 secret 长度 64。可本地验证的部分（证据格式、算术、哈希、schema、代码路径）均通过；`3edb9f6e` 存在且报告所引 182/本地路径语义自洽，无矛盾。
- 证据 JSON 未内嵌采集时间/主机信息，§4.1 时间对齐依赖文件 mtime（`2026-12-25 12:08:14.316 +0800`）与外部 JS 日志；audit 无法仅凭 evidence 复核时间锚（N1）。
- 密钥泄漏扫描：evidence/report/README/spec/新代码无 64 位 key、无真实 URL 第四段、无本地 `/Users/...` 路径；报告含 182 运维绝对路径（`/home/ubuntu/richer-js*`、`/home/ubuntu/richer-js/logs/...`）与本地临时路径（`/private/tmp/rm-m4-ankr-*`），与既有 M3 182 报告（9 处 `/home/ubuntu`）及 QA 报告惯例一致，不含 secret（N11）。

---

## 6. 发现列表（B / N）

**B（阻塞项）：无。**

**N（非阻塞）：**

| 编号 | 类别 | 描述 | 影响/建议 |
|---|---|---|---|
| N1 | 证据完整性 | evidence JSON 无采集起止时间/主机字段；报告 §4.1 时间对齐依赖文件 mtime + 外部 JS 日志 | 仅影响事后审计可复算性；可选在 schema 增加 `started_at/ended_at`（不改 Gate 4 结论） |
| N2 | 182 声明 | 182 远程执行细节（worktree 清理、主树 HEAD 前后不变、构建耗时/sha、内存泄漏检查、`.env` 副本）无法本地独立复核 | 已核对 evidence 哈希/schema/算术/区块节奏均自洽；如实记为未独立复核 |
| N3 | 测试盲区 | 非对象 log 分支与 `field_valid` 的 `token_valid` 条件无 committed 测试：tamper T3/T7/T5 未被捕获；且非对象 log 时 `by_type["<non_object_log>"].decoded_failed=0` 而总 `logs_decode_failed=1`（轻微不一致） | 真实 ANKR 日志均为对象，evidence 无此路径；建议补非对象 log 用例并在 `by_type` 记 `decoded_failed` |
| N4 | 脱敏分层 | `sanitize_error_text` 仅脱敏含 `://` 的 token，裸 secret 依赖 example `scrub_secrets`（已 probe 验证二进制输出会替换为 `***`）；当前生产 transport 错误文本核对不含 path/secret | 库级调用方若单独使用 `sanitize_error_text` 需注意；可在库内接受已知 secret 列表脱敏 |
| N5 | 关闭语义 | `graceful_close_sent=true` 在调用 `transport.close()` 后无条件置位（`write_frame` 结果被忽略） | 仅语义上是「尝试发送」而非「已确认送达」；不影响 182 正常路径 |
| N6 | 口径文档 | `field_valid_rate` 分母 = `logs_received`（含未知 topic/非对象 log）；`decode_ok_rate` 分母 = `decoded_ok+decode_failed`（不含未知 topic）；报告未展开分母 | 代码注释已写明；evidence 全为已路由事件故两率均为 1.0，不影响结论 |
| N7 | 文档时态 | README 附录标题与报告 §8 仍写分支 `feat/m4-ankr-readonly-smoke`「未合 main / 未 push」（写作时事实），现已经 `50012fd65` 合入 main | 历史报告可接受；如需可加合并注记 |
| N8 | 报告措辞 | 报告第 5 行「相对 `82bee2260` 仅新增本次烟测工具/测试」略不准确（区间另含两个 M3 报告提交）；相对父 `0ba2bd742` 确仅 5 个烟测文件 | 事实核验时以 `git diff d732a1434^ d732a1434 --stat` 为准 |
| N9 | 对照证据 | §4.1 JS live 日志对照未归档日志原文，无法本地复核，仅算术自洽（+18 块 ≈ +8.1s） | 建议影子阶段留档对齐片段时间窗 |
| N10 | 配置解析 | example 的 `build_full_config` 对默认 `config/default.json` 解析失败静默回落内置默认（`if let Ok`）；`--config-file` 则严格报错 exit 2 | 工具报告会打印实际 `log_addresses`/topic 数可察觉；建议默认文件解析失败也 fail-loud |
| N11 | 路径暴露 | 报告含 182 `/home/ubuntu/...` 运维路径与本地 `/private/tmp/...` 路径（与既有 M3 182 报告惯例一致）；evidence/spec/README/新代码无路径/key/path-secret 泄漏 | 不含 secret；如需完全去宿主路径可在报告改为相对/角色描述 |
| N12 | 静态扫描范围 | `src/ankr_readonly_smoke.rs` 无 `SystemTime` 等禁用项（报告声明成立）；example 用 `SystemTime` 作为 CLI wall clock（不在 `src/` 扫描范围、非生产路径） | 仅表述澄清；如扩扫描到 examples 需豁免 CLI wall clock |

---

## 7. 范围、未做与结论

- **已做**：独立审阅 3 个新文件 + 生产 diff；本地离线 `richer-collector` 全量测试（164/20 suites）与 `-D warnings` 检查；loopback 端到端 probe（真实 example 二进制 + 生产 `ThreadedWsTransport` over `ws://`）与 TLS 自签 CA 正负例测试实际执行确认；URL 解析/脱敏/错误分类/消息计数独立 probe；7 项 tamper 反证（5 捕获 + 2 盲区）；evidence/报告逐字段与算术/节奏/哈希/schema/secret 扫描核对。
- **未做（如实声明）**：未重跑 182 真实 ANKR WSS（零真实外网要求）；未连真实 DB/发送真实请求/启动 live 或 web；未复核 182 远程文件系统与日志原文（N2/N9）；未验证真实重连/弱网/长时运行；**不构成 M4 Gate 4 完成，也不构成 M4/M5/M6 Gate 验收**。
- **结论：PASS（范围限定于只读烟测工具 / 本地测试 / 证据审计；B=0，N=12）。** 被测交付满足本次 M4 只读烟测的工具正确性、零副作用、脱敏、生产传输/解码复用与证据自洽要求；182 真实外网执行部分按报告如实采信并以内部一致性审计，未独立远程重跑；Gate 4 审批仍待用户裁定。

---

## 8. 清理状态

- 本地 worktree `/private/tmp/qa-m4-ankr`（detached → 分支 `qa/m4-ankr-readonly-smoke` 基于 `74abebee9`）仅新增本报告文件并提交（不 push）；被测代码/文档/证据未修改；临时探针 example 已删除；`git status --porcelain` 干净。
- `CARGO_TARGET_DIR=/private/tmp/qa-m4-ankr-target`、`/private/tmp/qa-m4-probe`、`/private/tmp/qa-m4-test-full.log` 测后已删除；无残留 `ankr_readonly_smoke`/python/openssl 进程与 TLS 临时目录。
- 本 QA 未对 main 做任何写操作；验证期间并行会话将本地 main 由 `74abebee9` 推进至 `42fdd4768`（M2 perf round2 / SIGINT 等，与本 QA 无关）；本报告快照与分支仍严格基于 `74abebee9`。
