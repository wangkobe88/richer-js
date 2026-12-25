# QA 独立验证报告：M4 外盘 watcher 只读烟测工具 / 本地 loopback 测试 / 报告审计

- **验证人**：rm-qa（独立验证，不依赖提交方自测结论）
- **日期**：2026-12-25
- **验证对象**：main 合并提交 `3241ed73518dc2cbee819b41561c94e910c0998d`（`feat(rust-collector): M4 external watcher read-only smoke tool + loopback tests (182 run deferred while perf3 busy)`；双父合并 `d5ee16c9d` + `718ea41fa`，交付分支 `feat/m4-external-watcher-smoke`）
  - 工具/测试提交：`001bdaa77ff0c4f9b6fa629e423dc30323fb3122`（`feat(richer-collector): M4 external watcher read-only smoke tool (library + example + loopback tests)`）
  - 报告/证据提交：`718ea41fa5a008d1262db254a726f8900c722c98`（`docs(rust-migration): M4 external watcher read-only smoke report + evidence (local ready; 182 busy skipped)`）
  - 合并核对：`git diff 001bdaa77 3241ed735 -- <collector 新文件/lib.rs>` 为空；`git diff 718ea41fa 3241ed735 -- <report/evidence/spec>` 为空；README.md 合并保留 M4 附录 5 行
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-watcher 3241ed735`；全部构建/测试/probe/tamper 在 `/private/tmp/qa-m4-watcher` 内执行（`CARGO_TARGET_DIR=/private/tmp/qa-m4-watcher-target`）；未改 main、未 push、未触碰 Desktop 仓库；未修改被测代码（tamper 后逐项 `git checkout --` 恢复，最终 `git status --porcelain` 为空；临时 probe/脚本/target/日志已清理）。
- **零真实外网 / 零真实 DB / 零真实 key**：cargo 全程 `--offline`；本地仅 `127.0.0.1` loopback（含 `127.0.0.1:1` 连接拒绝负例）；**未重跑/启动 182 真实外网烟测或构建**；未打印任何 secret。
- **环境**：macOS Darwin 24.1.0（arm64）；`rustc 1.100.1 (20ddd0171 2026-11-25)`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；现有 `prod_adapters` TLS loopback 用例在本机通过（系统 `openssl` 可用）。
- **范围限定**：本报告仅验证「只读烟测工具 / 本地 loopback 测试 / 报告与证据审计」；**182 实测未执行**（如实记录）；**不构成 M4 Gate 4 完成，不等于引擎/DB/实时 shadow 验收**。

---

## 0. 结论摘要

**结论：PASS（范围限定：只读烟测工具 / 本地 loopback 测试 / 报告审计；B = 0，N = 10）**

`3241ed735` 新增的 `richer-collector` 只读外盘 watcher 烟测入口与声明一致：生产源码仅新增诊断模块并加 `lib.rs` 一行 `pub mod`（**0 生产 collector/watcher 行为变更、0 新 crate、0 Cargo/Cargo.lock 变更**）；工具真实复用生产 `build_production_watcher`→`CurlRpc`/`WatcherClientHandle::production_with_watcher_config`→`AnkrWatcherClient`/`ThreadedWsTransport`、生产 `dexPool`/`factory.getPair` 发现与 `swap_decoder`，只以单池 `pool:<pair>` 的 `Swap`/`Sync` logs 订阅（独立 probe 实抓帧确认 `address=pair`、无全局 factory/router），零 DB/零发单/零持久化产物；example 无参/坏配置/缺 URL/非法地址 fail-loud 不联网，真实 loopback 正例 exit 0、负例 exit 1 且 secret 不泄漏。本地独立复现 `richer-collector` **173 passed / 0 failed / 0 ignored**（新增 `external_watcher_smoke` **5 passed**）、合并后 workspace **2028 passed / 0 failed / 3 ignored**（与报告 2019 的差异恰为合并进来的 9 个 TPA 测试，见 N7）、`-D warnings` 0 警告、`collector_redline_static_scans` 通过。5 项独立 probe（含非 WBNB quote、foreign/unknown/stale/raw vs watcher、RPC error/close reason secret 脱敏、`dexPool` fallback 标签）与 example 正/负例 probe 全部按预期；5 项 tamper 中 4 项被 committed 测试精确捕获，1 项（关闭脱敏）committed 测试未捕获、由独立 probe 捕获（测试盲区 N2）。182 实测未做、evidence 无伪造数据、报告明确不标 Gate 4（N1）。残余问题均为非阻断 N（见 §7）。

| # | 验证项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 改动范围 / 生产影响 | **PASS** | 合并 diff 8 文件/+2847；代码提交仅 3 新文件 + `lib.rs` +1 行；`git diff d5ee16c9d 3241ed735 -- '*Cargo*'` 空；生产 watcher/collector 源码逐字未改；merge 后代码/文档与各自提交逐字一致 |
| 2 | 生产调用链 / 只读副作用 | **PASS（附 N3/N10）** | `build_production_watcher`→`resolve_prod_watcher_urls` + `prod_evm_rpc(CurlRpc)` + `WatcherClientHandle::production_with_watcher_config`→`AnkrWatcherClient`/`AnkrWsSocketTransport`/`ThreadedWsTransport`；`watcher.watch` 单池订阅；`stop()`→`teardown_socket`→`remove_all_listeners`/`terminate`；无 DB/`WssEventWriter`/sender resolver/订单/实验/落盘产物；**注意** 生产 `CurlRpc` 每次 HTTP RPC 经 `SafeCurlTransport` 写 0600 临时 `curl -K` 文件（RAII 删除，实测无残留）——"零文件写入"措辞需澄清（N3） |
| 3 | example 入口 fail-loud / 脱敏 | **PASS** | 无参 exit 2；坏 JSON exit 2；清空 `ANKR_*` + 不存在 env-file → exit 1 `missing_url`（不进入 URL/build 流程，零网络）；`--token bad` exit 1 `invalid_address`；loopback 拒绝 → exit 1 `watch_failed`、secret 0 命中；正例 loopback exit 0、secret 0 命中、`/ws/***` |
| 4 | 订阅形状 / 解码 / 计数 | **PASS（附 N4/N5）** | 独立实抓订阅帧 `eth_subscribe ["logs",{"address":PAIR,"topics":[[Swap,Sync]]}]`；生产 `decode_v2_swap`/`swap_from_v2`/`decode_v2_sync_data`/`classify_topic0`；买/卖/价格/量计数与 watcher `price_events` 一致；foreign/unknown/stale/decode error 分类正确（N4/N5 为计数语义细节） |
| 5 | 本地测试计数 / 警告 / 静态扫描 | **PASS（附 N7）** | `richer-collector` **173/0/0**（18 测试二进制；`external_watcher_smoke` **5/0/0**，0.70s）；workspace（合并后 HEAD）**2028/0/3**（234 result lines = 223 Running + 11 Doc-tests）；`RUSTFLAGS="-D warnings" cargo check --tests --examples --offline` **0 warning**；新 `src` 无 `.unwrap(`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round()`；`collector_redline_static_scans` passed |
| 6 | 独立 probe | **PASS** | 5 个临时 Rust probe（1.09s，全过）+ example 正例/负例 probe：非 WBNB quote 端到端成功（rate 0.005 → price_bnb 0.00001）；同一 tx Sync+Swap dedupe 与 raw/watcher 差异；RPC error/close reason 内 secret 被 `<redacted-url>`/`***` 清洗；custom path `/custom/<secret>`→`/***`；`dexPool` fallback 仍标 `provided_pair`（N4） |
| 7 | tamper 反证 | **PASS（附 N2）** | T1 全局订阅→committed **2 failed**；T2 去 PAIR/QUOTE mismatch 校验→**1 failed**；T3 去 `watcher.stop()`→**3 failed**（active_sockets=1）；T4 错误分类改 `watch_failed`→**1 failed**；T5 关闭脱敏→committed **5/5 passed（盲区）**、独立 probe **2 failed** |
| 8 | 报告 / evidence 审计 | **PASS（附 N1/N7/N8/N9）** | evidence 5,431 B、JSON 合法、无 URL/64hex/`/Users`/secret；`executed=false`、`gate_4_complete=false`；候选 token/pair 9 个 42 位公开地址与报告一致；报告测试计数（collector/新套件）与实测一致；残余 N1–N8 逐项属实（N2/N3/N4/N6/N7 复核见 §8）；不标 Gate 4 |
| 9 | 诚实边界 | **PASS** | 明确 182 未执行/后续步骤；未接引擎/DB/实时 shadow/发单；不构成 Gate 4；唯一措辞夸大处为"零文件写入"（N3） |

---

## 1. 环境、快照与提交结构

```bash
git -C /Users/nobody1/Codes/richer-js rev-parse HEAD
# 3241ed73518dc2cbee819b41561c94e910c0998d
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-watcher 3241ed735
# HEAD is now at 3241ed735 feat(rust-collector): M4 external watcher read-only smoke tool ...
git -C /private/tmp/qa-m4-watcher log --format='%h %p %s' -1 3241ed735
# 3241ed735 d5ee16c9d 718ea41fa feat(rust-collector): M4 external watcher read-only smoke tool ...
git -C /private/tmp/qa-m4-watcher diff --stat d5ee16c9d 3241ed735
# 8 files changed, 2847 insertions(+)
#  docs/rust-migration/README.md (+5), gates/report.md (+105), gates/evidence.json (+122),
#  specs/richer-collector/external-market.md (+2),
#  rust/crates/richer-collector/{src/external_watcher_smoke.rs (+1621), examples/external_watcher_smoke.rs (+285),
#  tests/external_watcher_smoke.rs (+706), src/lib.rs (+1)}
git -C /private/tmp/qa-m4-watcher diff --name-status 0c2c85fa7 001bdaa77
# A src/external_watcher_smoke.rs / A examples/external_watcher_smoke.rs / A tests/external_watcher_smoke.rs / M src/lib.rs
git -C /private/tmp/qa-m4-watcher diff d5ee16c9d 3241ed735 -- '*Cargo*'
# （空：无 Cargo.toml / Cargo.lock 变更、无新 crate）
```

- 提交祖先链核对：`001bdaa77`、`718ea41fa`、`0c2c85fa7`（报告基线 main）均为 `3241ed735` 祖先；`3edb9f6e`（报告所述 182 主树 HEAD）存在且为 `3241ed735` 祖先（即本地 main 更前；报告「182 主树落后主树基线」成立）。
- 合并保真：`git diff 001bdaa77 3241ed735 -- <4 个 collector 文件>` 为空；`git diff 718ea41fa 3241ed735 -- <report/evidence/spec>` 为空；`docs/rust-migration/README.md` 由 `d5ee16c9d..3241ed735` 增 5 行（M4 附录），与报告/README 声明一致。
- 分支基线说明：报告第 6 行称分支创建时 main=`0c2c85fa7`、收尾并行推进到 `d5ee16c9d`；`git log 0c2c85fa7..d5ee16c9d` 含 TPA 提交 `22487ec11`/`144de10ad` + QA/fixtures 文档提交；`3241ed735` 为 `d5ee16c9d` 与本交付的合并。

---

## 2. 改动范围与生产影响

```bash
git -C /private/tmp/qa-m4-watcher diff d5ee16c9d 3241ed735 -- rust/crates/richer-collector/src/lib.rs
# +pub mod external_watcher_smoke;
```

- 生产 collector/watcher 既有源码（`external_market/*`、`collector.rs`、`rpc.rs`、`ws_transport.rs`、`ankr_readonly_smoke.rs`、`ws_protocol.rs` 等）**零改动**；新增模块只在 `lib.rs` 注册；无生产 CLI 接线（`grep` 仅 `lib.rs` 与模块自身）；无新 Cargo 依赖。
- 新增文件审阅结论（配合 §3 独立 probe）：
  - `src/external_watcher_smoke.rs`：调用 `resolve_prod_watcher_urls` + `build_production_watcher`（真实 `CurlRpc` + `WatcherClientHandle::production_with_watcher_config` → `AnkrWatcherClient` / `AnkrWsSocketTransport` / `ThreadedWsTransport`）；`watch` 走生产 `discover_v2_pair`（`dexPool` 校验或 `factory.getPair`）→ 单池 `topics_for_version(2)`；pump 顺序与引擎桥 `EngineProdExternalMarketWatcher::pump` 一致（`handle.pump` → `drain_subscribed`→`handle_subscribed` → `on_client_notification` → `drain_errors`→`on_client_close/on_client_error`）；`stop` 经生产 `teardown_socket`→`remove_all_listeners`/`terminate`；无 DB/`WssEventWriter`/sender resolver/订单/实验/落盘产物。
  - `examples/external_watcher_smoke.rs`：仅 std + `serde_json` + 本库；只读 `config/.env`、`config/default.json`、`--config-file`；不写文件；显式参数才进入 `run_watcher_smoke`；输出二次 `scrub_secrets`。
  - `tests/external_watcher_smoke.rs`：自建 loopback HTTP JSON-RPC + loopback `ws://` 服务器（复用生产 `ws_protocol` 编解码），无外部域名/真实 key/DB。
- `grep -nE 'db|supabase|eventwriter|sender_resolver|order|trade|signal|experiment|fs::write|File::create'` 新文件仅注释/`DEFAULT_EXPERIMENT_ID` 字符串（`"m4-external-watcher-smoke"`）；example 仅 `read_to_string`。
- **N3 备注**：生产 `CurlRpc` 经 `richer-supabase::curl_transport::SafeCurlTransport` 在每次 HTTP JSON-RPC 时把 URL/header 写入 `std::env::temp_dir()/richer-curl-<pid>-<seq>-<attempt>.conf`（`create_new` + `0600`，`CurlConfigFile::Drop` 删除；见 `rust/crates/richer-supabase/src/curl_transport.rs:129-166`）。工具本身不写落盘文件，但"零文件写入/不落文件"并非字面成立（见 §7 N3）。

---

## 3. 工具入口、安全 fail-loud 与脱敏（代码 + example probe）

已验证 example 全部 CLI 分支（清空 `ANKR_*` 环境变量、`--env-file /nonexistent/.env`，仅 loopback/无网络）：

| 场景 | 命令/输入 | 实测结果 |
|---|---|---|
| `--help` | `external_watcher_smoke --help` | exit 0，输出用法 |
| 无参数 | `external_watcher_smoke` | exit 2（`参数错误: --token 必填`） |
| 缺 URL 零网络 | `--token <TOKEN> --pair <PAIR> --quote <WBNB> --duration-sec 1 --json`，无 `ANKR_*`、无 env file | exit 1；JSON 合法（2,623 B）；`ok=false`；`failure.category=missing_url`；`failure.detail="ANKR_WS_URL 环境变量必须设置（形如 <redacted-url>"`（示例 URL 被既有 sanitizer 替换，非泄露）；`env_file_loaded=false` |
| 非法地址 | `--token bad` 同上前提 | exit 1；`failure.category=invalid_address`；未联网（地址校验先于 URL/构建） |
| 坏 config JSON | `--config-file` 内容 `{bad` | exit 2（`配置错误: 解析 --config-file JSON 失败`） |
| loopback 拒绝 + secret | `--config-file` `ws://127.0.0.1:1/ws/<secret>` + `http://127.0.0.1:1/?apikey=<secret>`，`--connect-timeout-ms 1000 --subscribe-timeout-ms 1000 --json` | exit 1（耗时 0s）；`watch_failed` detail `message=curl 连接失败（exit 7）`；stdout/stderr secret 0 命中；endpoint `ws://127.0.0.1:1/ws/***`、`http_host=127.0.0.1:1`；`cleanup={stopped:true, active_sockets_after_stop:0}` |
| loopback 正例（独立 Python HTTP+WS server） | `--config-file` loopback + `/ws/<secret>`，`--duration-sec 1 --json` | **exit 0**；`schema=m4-external-watcher-smoke-v1`、`ok=true`、`failure=null`；service 实收订阅帧 `method=eth_subscribe`、`params=["logs",{"address":PAIR,"topics":[[V2 Swap,V2 Sync]]}]`；`raw_logs{logs_received:2, sync:1, swap:1, buy:1, price_quote_min:"0.002"}`；`price_events.total=2, price_bnb_min="0.002"`；`subscription.opened/acked=true`；`cleanup.stopped=true, active_sockets_after_stop=0`；stdout/stderr secret 0 命中；endpoint `/ws/***` |

- 代码审阅确认：
  - 无参/未知参数/越界参数（duration 1..=600、poll 1..=5000、timeout >=100）在 `parse_args` 阶段 exit 2；config 读取/JSON 解析失败在 `build_watcher_config` exit 2；`--help` 提前返回。
  - 缺 URL/非法地址发生在 `resolve_prod_watcher_urls`/`normalize_address` 之前不构造 watcher、不发起任何网络；`resolve_prod_watcher_urls` 的固定错误文案不含输入 URL。
  - 成功窗口结束与 `watch()` 失败路径均调用 `watcher.stop()` 并记录 `active_sockets_after_stop`；`active_socket_count` 在 `teardown_socket` 移除 socket 后为 0。
  - `WatcherConfig` 字段 `wsUrl/endpoint/httpUrl/pingIntervalMs/heartbeatMs/rpcTimeoutMs/subAckMs/reconnectMinMs/reconnectMaxMs/fetchTimeoutMs/quoteRateTtlMs`；`production_with_watcher_config` 透传 `ping/heartbeat/rpcTimeout/subAck/reconnect*`；`fetchTimeoutMs` 未透传到 `CurlRpc::new`（既有生产行为，见 N10）；`quoteRateTtlMs` 由 watcher 自身使用。
  - 脱敏链：`collect_watcher_secrets` 收 env `ANKR_WS_URL`/`ANKR_API_KEY`/`ANKR_HTTP_RPC_URL` 与 config 三 URL 的 path/query/fragment ≥8 字符候选；解析后追加 `ws_url/http_url` 候选；`endpoint.masked_url` 经 `mask_ws_url`+`scrub_secrets`；`failure.detail`/`watcher_logs`/`client_errors`/`decode_error_samples` 经 `sanitize_error_text_with_secrets`（含 `://` token→`<redacted-url>`、裸 secret→`***`、去控制字符、240 截断）；`tx` 经 `mask_hex` 8+4；example 输出再 `scrub_secrets`。

---

## 4. 订阅形状、解码与计数（代码 + 独立 probe）

- 生产 `ExternalMarketWatcher::watch`（`external_market_watcher.rs:656-803`）：发现后读取池 `token0/token1/getReserves/decimals`，校验 member/quote，`params=json!(["logs",{"address":watch_pair,"topics":[topics_for_version(2)]}])`，订阅名 `pool:<pair>`；不订阅 factory/router/全局。独立 probe 实抓帧逐字确认 `address=PAIR`、`topics=[[V2 Swap, V2 Sync]]`（example probe 与 Rust probe 均断言）。
- 解码统一走生产 `swap_decoder`：`classify_topic0`、`decode_v2_sync_data`、`decode_v2_swap`、`swap_from_v2`；raw 计数与 watcher `on_client_notification` 路径各自独立统计；`pump_once` 顺序与引擎桥一致。
- 独立 probe (`qa_probe_foreign_unknown_stale_and_raw_vs_watcher`) 向 loopback 发送 8 条池日志（同 tx Sync+Swap、新 tx Swap、stale block 99 Sync、foreign pool Swap、unknown topic、malformed Sync、valid Sync）：
  - `raw_logs`：`logs_received=7, foreign_logs_dropped=1, unknown_topic_logs=1, sync_logs=3, swap_logs=2, buy_swaps=2, decode_errors=1, distinct_blocks=4, block_min=99, block_max=102, distinct_txs=2`；
  - `watcher_stats`：`logs_received=7, dropped_foreign_logs=1, stale_logs=1, decode_errors=1`；
  - `price_events`：`total=3, distinct_txs=3, distinct_blocks=3`（同 tx Sync 后的 Swap 被 watcher 同 tx dedupe 跳过；raw 两者都计 → 验证报告 N4；`distinct_txs` 口径差异见 N5）。
- 独立 probe (`qa_probe_non_wbnb_quote_rate_path`)：提供 `pair=PAIR`、`quote=QUOTE`（非 WBNB）；RPC 对 `getPair(QUOTE,WBNB)→QPAIR`、`QPAIR` 储备 1000 QUOTE/5 WBNB（rate=0.005 BNB/QUOTE）、主池 1000 TOKEN/2 QUOTE（spot=0.002 QUOTE）响应；断言：`ok=true`、`quote=QUOTE`、`pool.token0/1=TOKEN/QUOTE`、`raw.price_quote_min=0.002`、`price_events.price_bnb_min/max=0.00001`、`price_events.total=2`、QPAIR RPC 确实被调用、`active_sockets_after_stop=0`。
- 独立 probe (`qa_probe_provided_pair_fallback_discovery_mode_label`)：输入 `pair=OTHER_PAIR`（不含目标 token），生产 `dexPool` 校验不命中后回退 `factory.getPair` 找到 `PAIR` 并成功订阅；报告 `pair=PAIR` 但 `discovery_mode` 仍为 `"provided_pair"`（N4）。

---

## 5. 本地测试与静态检查（独立复现）

命令与关键输出：

```bash
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/qa-m4-watcher-target cargo test --manifest-path /private/tmp/qa-m4-watcher/rust/Cargo.toml \
  -p richer-collector --offline
# 18 个 tests/*.rs 集成测试二进制（另有 0 测试的 lib/doc 行）
# => 173 passed; 0 failed; 0 ignored
# tests/external_watcher_smoke.rs => 5 passed; 0 failed; 0 ignored (0.70s)
# 5 用例：provided_pair_end_to_end... / factory_get_pair... / subscribe_ack_timeout... /
#          pair_mismatch... / config_and_address_errors...
```

```bash
CARGO_TARGET_DIR=/private/tmp/qa-m4-watcher-target RUSTFLAGS="-D warnings" \
  cargo check --manifest-path /private/tmp/qa-m4-watcher/rust/Cargo.toml \
  -p richer-collector --tests --examples --offline
# Finished `dev` profile ... in 11.44s；grep -c warning = 0；exit 0
```

```bash
# 先临时复制 main 未跟踪的 config/strategy-packs/trading-standard-v1.json 供 tools_cli7（测后已删）
CARGO_TARGET_DIR=/private/tmp/qa-m4-watcher-target cargo test --manifest-path /private/tmp/qa-m4-watcher/rust/Cargo.toml \
  --workspace --offline
# exit 0；234 条 test result 行（223 Running + 11 Doc-tests）
# => 2028 passed; 0 failed; 3 ignored
# 3 ignored：bench_engine_load_rows / bench_gzip_stream_memory_shape / dump_fuzz_samples
```

- 与报告计数对账：报告 `collector 173/0/0`、新套件 `5/0/0` 与实测逐字一致；报告 `workspace 232 suites / 2019 passed / 0 failed / 3 ignored` 与**分支提交 `001bdaa77`** 口径一致；合并后 HEAD 的 `3241ed735` 多出 `d5ee16c9d` 带入的 TPA 提交（`22487ec11`/`144de10ad`）——`git diff 001bdaa77 3241ed735` 新增 **9 个 `#[test]`、删除 0 个**，并新增 2 个测试二进制（`tpa_active_oracle.rs`、`m5_tpa_fa_state.rs`），故 `2019+9=2028`、`232+2=234` 完全吻合。非报告虚报，但复跑合并态会看到 2028（见 N7）。
- 静态红线：`spec_gaps_units::collector_redline_static_scans` 通过（扫描全部 `src/**/*.rs`，禁用 `.unwrap(`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`Date.now`/`.round()`/`unsafe` 与退役服务）；独立 grep 新 `src/external_watcher_smoke.rs` 0 命中；库内使用 `Instant::now()`+`SystemClock` 仅作诊断连接/采样超时与窗口（不在禁用清单内，非生产行为路径）；example 无 banned 构造/无 wall clock；committed 测试文件使用既有测试风格 `unwrap`/`panic!`（位于 `tests/`，不在 `src/` 红线扫描范围）。
- 测试真实性：committed 5 个用例真实启动 loopback HTTP/WS，服务端线程实收订阅帧并断言；T1–T4 tamper 证明断言有效（见 §6）；T5 暴露脱敏断言盲区（N2）。

---

## 6. 独立 probe 与 tamper 反证

### 6.1 独立 probe（临时文件，测后已删；零真实外网/DB/key）

| # | probe | 结果 | 断言/输出要点 |
|---|---|---|---|
| P1 | `qa_probe_non_wbnb_quote_rate_path` | **PASS** | 非 WBNB quote 端到端；QPAIR/主池 RPC 被调用；`price_bnb=0.00001`；`active_sockets_after_stop=0` |
| P2 | `qa_probe_foreign_unknown_stale_and_raw_vs_watcher` | **PASS** | raw/watcher 计数与 N4 语义一致；foreign=1、unknown=1、stale=1、decode_error=1；同 tx dedupe |
| P3 | `qa_probe_secret_in_rpc_error_and_custom_path_is_scrubbed` | **PASS** | RPC error 中完整 URL+裸 secret → detail 含 `***`、无 secret、无 `rpc.example`；custom path → `/***`；cleanup 0 |
| P4 | `qa_probe_secret_in_close_reason_is_scrubbed` | **PASS** | WS close reason 内 secret → `client_errors`/`watcher_logs` 均 `***`、JSON 无 secret；`opened/acked=true`；cleanup 0 |
| P5 | `qa_probe_provided_pair_fallback_discovery_mode_label` | **PASS（揭示 N4）** | dexPool fallback 成功但 `discovery_mode` 仍 `provided_pair` |
| P6 | Python loopback 正例（真实 example 二进制） | **PASS** | exit 0、JSON schema/字段完整、单池订阅、计数正确、secret 0 命中、cleanup 0 |
| P7 | example 负例（见 §3） | **PASS** | help/noargs/badcfg/missing_url/invalid_address/loopback 拒绝/secret 清洗全符合 |

基线 probe 套件：`5 passed; 0 failed; 0 ignored`（1.09s，临时 `tests/qa_m4_watcher_probe.rs`，已删除；`git status` 干净）。

### 6.2 tamper 反证（逐项改后 `git checkout --` 恢复）

| # | tamper 改动 | committed `external_watcher_smoke` 结果 | 捕获点 / 说明 |
|---|---|---|---|
| T1 | `external_market_watcher.rs` 订阅 `address` 改全局 `PANCAKE_V2_FACTORY` | **FAIL：3 passed / 2 failed** | `factory_get_pair_...` 与 `provided_pair_...` 服务器断言 `params[1].address == PAIR` 失败（`tests/external_watcher_smoke.rs:377/512`） |
| T2 | 跳过 `PAIR_MISMATCH` 与 `QUOTE_MISMATCH` 校验（条件改 `false &&`） | **FAIL：4 passed / 1 failed** | `pair_mismatch_...` 期望 `watch_failed`，实际 `subscribe_not_acked` |
| T3 | 删除最终 `watcher.stop()`（`src/external_watcher_smoke.rs:1545`） | **FAIL：2 passed / 3 failed** | `provided_pair`/`factory_get_pair`/`subscribe_ack_timeout` 断言 `active_sockets_after_stop 1 == 0` 失败 |
| T4 | 订阅 ack 超时分类 `subscribe_not_acked`→`watch_failed` | **FAIL：4 passed / 1 failed** | `subscribe_ack_timeout_...` 断言 category 失败（left watch_failed / right subscribe_not_acked） |
| T5 | `sanitize_with` 直接返回原文 + `decode_error_samples` 不脱敏 | **PASS：5 passed / 0 failed（盲区）**；独立 P3/P4 **FAIL：3 passed / 2 failed** | committed 用例的 error/log 从未含 secret，断言"秘密不出现"为空转；独立 probe 在 RPC error detail 与 close reason 中捕获原样泄漏 → N2 |

---

## 7. 发现（B / N）

**B = 0**（无阻断项；本地范围内工具/测试/证据满足 M4 只读烟测入口目标与安全要求）。

| 编号 | 类别 | 描述 | 处置/影响 |
|---|---|---|---|
| N1 | 范围/证据 | **182 真实外网烟测未执行**（报告如实记录；QA 未重跑 182，按指令仅本地审阅/测试）。证据 `real_182.executed=false`、无 182 采集数据、`gate_4_complete=false`；182 进程忙 PID/命令/时间、worktree 清理、版本闸门打印等远程操作细节无法本地独立复核（仅确认所引提交存在、版本常量 `PT333/FP183/SPT8` 与 `3edb9f6e` 祖先关系成立） | 待 182 空闲按报告 §4 执行并补脱敏 evidence；不构成 Gate 4 |
| N2 | 测试盲区 | committed 5 用例未把 secret 注入 error/log 路径：tamper T5 关闭 `sanitize_with`/decode error 脱敏后 committed 仍 5/5 通过；独立 P3/P4 才能捕获 | 实现本身脱敏正确（基线 probe 通过）；建议补 committed 用例：RPC error 含 URL+裸 secret、WS close reason 含 secret、畸形日志样本含 secret、example stdout 二次 scrub |
| N3 | 文档准确性 | "零文件写入/不落文件"字面不成立：生产 `CurlRpc`→`SafeCurlTransport` 每次 HTTP JSON-RPC 写 0600 临时 `richer-curl-<pid>-<seq>-<attempt>.conf`（含 URL/key，RAII 删除；实测无残留）；工具本身不写输出/持久化文件 | 建议 report/spec/README/源码注释改为"无持久化/产物文件写入；生产 curl 传输使用瞬时 0600 `-K` 配置并自动清理"；无安全/功能阻断 |
| N4 | 诊断语义 | `discovery_mode` 由请求 `pair.is_some()` 决定：提供 `dexPool` 但生产校验失败并回退 `factory.getPair` 时仍标 `provided_pair`（P5 实证 `pair=PAIR` 而输入 `OTHER_PAIR`） | 报告可能与实际发现路径不符；建议 `Watch` 暴露实际发现来源或标注 fallback、或改为按实际结果标记 |
| N5 | 计数/死代码 | `raw_logs.distinct_txs` 仅统计成功解码的 Swap（Sync-only tx 不计；committed 用例 1 3 个 tx 断言为 2，P2 raw=2 vs `price_events.distinct_txs`=3）；`other_swaps` 因 `build_swap.side` 恒 buy/sell 而恒 0；`failure_category::THREAD_PANIC` 常量声明但从未使用 | 建议澄清/重命名 `distinct_swap_txs` 或对全部池日志计 tx；删除/实现 `other_swaps`/`thread_panic`；不影响主计数 |
| N6 | 边界行为 | 极短连接竞态：若 socket open 与 close 发生在同一 pump 周期内，phase 1 只以 `handle_is_open()` 采样，可能未置 `opened`，最终按 `connect_timeout` 报 `ws_not_opened`（即使 `subscription_acked=true` 且已收日志/价格事件）；probe 并行负载下 100ms close 曾复现，500ms 稳定通过 | 报告仍 fail-loud、cleanup=0；真实 182 长连接窗口不触发；建议 `on_open`/收到日志时也置 opened |
| N7 | 计数口径 | 报告 workspace **232 suites / 2019 passed** 是分支 `001bdaa77` 口径；合并后 `3241ed735` 独立复跑 **234 result lines / 2028 passed / 0 failed / 3 ignored**；差 +9 passed/+2 二进制恰好来自合并入的 TPA 提交（`22487ec11`/`144de10ad`，9 个 `#[test]` 新增、0 删除） | 非虚报；建议报告/README 注明合并态复跑数字或注明测试快照 commit |
| N8 | 路径暴露 | 报告/evidence 含 182 运维绝对路径（`/home/ubuntu/richer-js*`、`/home/ubuntu/richer-js-m4watcher*`）与本地 `/private/tmp/rm-m4-watcher*`；无 `/Users/...`、无 secret/完整 URL/64hex（evidence 5,431 B 合法、无 URL/64hex） | 与既有 M4 182 报告惯例一致；如需完全去宿主路径可改相对/角色描述 |
| N9 | 残余 N3 复核 | 供应方 N3「新测试仅 WBNB quote」属实；本 QA 独立 P1 已额外验证非 WBNB quote 端到端成功（QPAIR rate 0.005、主池 price_bnb 0.00001、cleanup 0） | 供应方报告可注明残余仍指 committed 覆盖；无需改代码 |
| N10 | 既有生产 seam | CLI/config 支持 `fetchTimeoutMs`（`config/default.json` externalMarket 段有 8000），但 `build_production_watcher`→`prod_evm_rpc`→`CurlRpc::new` 固定使用默认 8s，未透传；报告列出的 tunables 未含 fetchTimeout | 既有生产行为，非本交付引入；建议文档注明或后续透传 |

---

## 8. 报告 / evidence 审计（供应商 `m4-182-external-watcher-smoke-report.md` + evidence + README/spec）

1. **182 跳过原因与未伪造**：evidence 5,431 B、JSON 合法、`status="local_verified_182_not_run_busy"`、`real_182.executed=false`、`real_182.build_started=false`、`network_smoke_started=false`、`gate_4_complete=false`、`secrets_in_evidence=false`；无采集 JSON/延迟/日志样本；报告 §1 的 PID `3399997`（12:47:35，`r3opt-target/release/richer-cli backtest -e f75819c8-...`）与重查 PID `3415989`（12:55:07，`... -e 4b0f3a73-...`）与 evidence 字段逐项一致；`main_tree_head_before_after=3edb9f6e...` 存在且为 HEAD 祖先（本地 main 更前），与报告一致。初始 12:42:11 巡查仅在报告叙述、evidence 无字段，无法独立复核（归入 N1）。
2. **下一步命令/候选 token/pair 脱敏**：evidence 9 个地址均 42 位合法公开合约地址（3 个候选 token+pair、1 组 USDT/WBNB 对照）；`graduated_at` 与 `quote_token_payload:null` 完整；报告 §4 命令使用 `--env-file config/.env`、无 key/完整 URL；报告/evidence 无 `wss://`/`https://` 完整 URL（报告仅测试描述 `ws://127.0.0.1`）、无 64 位 hex、无 `/Users`；含 `/home/ubuntu` 运维路径（N8）。
3. **测试计数与报告一致**：collector 173/0/0、新套件 5/0/0、`-D warnings` 0、静态扫描 passed 全部独立复现；workspace 2019/232 与分支提交口径一致，合并态 +9/+2 已解释（N7）。
4. **残余 N1–N8 诚实性核对**：
   - N1（182 未跑）：属实（evidence executed=false，报告不称 Gate 4）。
   - N2（仅 `ws://` loopback，无新 TLS loopback）：属实；现有 `prod_adapters` 39 passed 含 TLS loopback/openssl 测试通过。
   - N3（仅 WBNB quote）：committed 测试属实；QA P1 补充非 WBNB 成功（N9）。
   - N4（raw_logs 游标/dedupe）：属实；P2 实证 raw=全部池日志、watcher stale=1、同 tx Swap 被 dedupe。
   - N5（单池短窗/未接引擎/DB/shadow/发单）：代码 grep 与报告一致；`EngineProdExternalMarketWatcher` 未被调用；无 DB/订单。
   - N6（182 主树落后 `3edb9f6e`）：属实（`3edb9f6e` 为本地 HEAD 祖先）。
   - N7（错误显示脱敏；`--token bad` exit 1）：实测一致（missing_url detail `形如 <redacted-url>`；bad token exit 1 `invalid_address`）。
   - N8（evidence 无 182 数据）：属实。
   - 额外报告未覆盖项见 §7（N3 零文件写入措辞、N4 discovery_mode、N5 计数语义、N6 opened 竞态、N2 committed 脱敏盲区）。
5. **不标 Gate 4**：报告标题/§0/§5/§6、README 附录、spec r9、evidence 均明确「不构成 M4 Gate 4 完成/不标 Gate 4」；无夸大已执行范围（仅 N3 措辞需收紧）。
6. **README/spec 同步**：README 追加 5 行 M4 附录与报告一致；spec r9 追加行描述库/example/测试/残余/未执行 182，与实现一致。

---

## 9. 清理状态

- 本地临时 `tests/qa_m4_watcher_probe.rs`、临时 Python probe 脚本/config、`CARGO_TARGET_DIR=/private/tmp/qa-m4-watcher-target`、测试/probe/tamper 日志均已删除；`/private/tmp/qa-m4-watcher/config/strategy-packs` 临时副本删除；`git -C /private/tmp/qa-m4-watcher status --porcelain` 仅含本报告。
- 未触碰 main、未 push、未触碰 Desktop 仓库、未访问 182、未启动任何常驻进程/网络外呼；无真实 key/DB/外网。
- 本 QA 报告提交在分支 `qa/m4-external-watcher-smoke`（基于 `3241ed735`，仅 commit 本报告，不 push）。

---

## 10. 失败边界与后续

- 本结论仅覆盖本地只读烟测工具、loopback 测试、报告/证据审计；**不覆盖真实 ANKR/PCS 外网、真实毕业池事件、JS collector/DB 对照、引擎接线、实时 shadow 或发单**——这些均未做，需在 182 空闲时按供应商报告 §4 执行后另行验收（不构成 Gate 4）。
- 建议后续小修（非阻断）：补脱敏 committed 回归用例（N2）、澄清「零文件写入」措辞（N3）、`discovery_mode`/`raw_logs` 计数语义修正（N4/N5）、`opened` 事件化（N6）、合并态测试计数更新（N7）。
