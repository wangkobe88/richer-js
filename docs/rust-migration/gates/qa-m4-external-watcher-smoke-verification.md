# QA 独立验证报告：M4 外盘 watcher 只读烟测工具 / 本地 loopback 测试 / 182 报告与证据审计（更新版）

- **验证人**：rm-qa（独立验证，不依赖提交方自测结论）
- **日期**：2026-12-25（更新：182 实测报告/证据合入 `c523dc32f` 后）
- **验证对象**：main 提交 `c523dc32f6c79aef962aa5edffd88d925061faa8`（`docs(rust-migration): M4 182 external watcher real read-only smoke success (pair discovery, 2 price events/9 events; N1 duplicate subscribe note)`；双父合并 `419b12722` + `d62c06a7a`）
  - 182 实测报告/证据提交：`d62c06a7a5d18711a01b68f3263adb657df79e60`（`docs(rust-migration): M4 182 external watcher smoke real run results + N1 duplicate subscribe finding`，父 `ae06a290d`）
  - 工具/本地测试代码提交：`001bdaa77ff0c4f9b6fa629e423dc30323fb3122`（经 `3241ed735` 合入 main；**`rust/crates/richer-collector` 在 `3241ed735..c523dc32f` 无任何 diff**）
  - 本 QA 前版报告：`93b3fb4c555a0c1f2362d8ac7e80d84042abf2da`（经并行会话 `419b12722` 合入 main）；本次将 `qa/m4-external-watcher-smoke` rebase 到 `c523dc32f` 后仅更新本报告
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-watcher 3241ed735`（前版）；本次 `git -C /private/tmp/qa-m4-watcher rebase c523dc32f`。未改 main、未 push、未触碰 Desktop 仓库；本地仅静态审阅/证据审计/已有 probe 结果复核，**未重跑 182**。前版本地构建 target/临时 probe、脚本与日志已全部清理。
- **零真实外网 / 零真实 DB / 零真实 key**：前版本地验证全程 cargo `--offline`、仅 `127.0.0.1` loopback；本次更新未发起任何网络请求、未访问 182、未打印 secret；182 数据仅按仓库内脱敏 report/evidence 离线审计。
- **环境**：macOS Darwin 24.1.0（arm64）；`rustc 1.100.1` / `cargo 1.100.1`（前版本地构建）；182 结果由提交方在远端 `ae06a290d` 快照执行并归档。
- **范围限定**：本报告覆盖「只读烟测工具 / 本地 loopback 测试 / 更新后 182 报告与证据审计 / N1 重复订阅评估」；**182 实测由提交方执行，QA 未在 182 独立重跑**；**不构成 M4 Gate 4 完成，不构成引擎/DB/实时 shadow 验收**。

---

## 0. 结论摘要

**结论：PASS（范围限定：只读烟测工具 / 本地 loopback 测试 / 182 报告与证据审计；B = 0，N = 13；182 远程实测未独立重跑）**

`c523dc32f` 合入的 182 实测报告/证据与工具实现、本地验证及 N1 发现一致：两次真实外网只读烟测均 exit 0、`ok=true`、`decode_errors=0`、无 secret 泄漏、`active_sockets_after_stop=0`（A 已毕业代币 `factory_get_pair`：8 logs / 2 price events / 4 raw swaps；B USDT/WBNB 控制池 `provided_pair`：34 logs / 9 price events / 17 raw swaps；原始通知含 N1 重复投递，watcher stale 去重后价格事件正确）。evidence（12,942 B，JSON 合法）字段与报告逐项一致，算术自洽（A 价格范围 = 0.001/token 量极值逐位吻合；B 成交额/量比落在 raw 价格区间、watcher 价在 raw 区间内；耗时 = 订阅耗时+窗口+9/12ms），脱敏检查无 key/完整 URL/`/Users` 路径，清理声明与 evidence 不矛盾（远程执行/清理细节仅审计、未独立重跑）。**供应方 N1（重复 `eth_subscribe`）判为 N（非阻断）**：代码结构虽与 JS `_onOpen→_resubscribeAll` 相同，但 JS 的 readyState OPEN 与 open 回调同 tick 同步派发、且 `watch()`/启动恢复链路均经异步 await，故当前 JS 宿主不可达；Rust 将 transport OPEN 与 pump 延迟的 `on_open` 解耦，`add_subscription` 可在首次 pump 前先发一次、随后 `resubscribe_all` 无条件重发一次——**Rust 独有可达窗口**（非 JS parity 口径）；Rust 引擎 `initialize()` 的 `start()`→同步 `load_holdings_live()`→`watch` 也可能命中，建议在 Rust live 引擎切流前按客户端层修复并补回归测试（详见 §11）。前版 N2–N10 保持，新增 N11–N13（N1 评估/README·spec 未同步/evidence 样本缺口）。

| # | 验证项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 改动范围 / 生产影响 | **PASS** | `rust/crates/richer-collector` 在 `3241ed735..c523dc32f` 无 diff；`001bdaa77` 仅 3 新文件 + `lib.rs` +1 行；无 Cargo/Cargo.lock 变更；合并保真（代码/文档与各自提交逐字一致） |
| 2 | 生产调用链 / 只读副作用 | **PASS（附 N3/N10）** | 真实生产 `build_production_watcher`→`CurlRpc`/`WatcherClientHandle`→`AnkrWatcherClient`/`ThreadedWsTransport`、单池 `pool:<pair>` 订阅；无 DB/发单/实验/持久化产物；生产 `CurlRpc` 每次 HTTP RPC 写 0600 临时 `curl -K` 文件并 RAII 删除（"零文件写入"措辞需澄清，N3） |
| 3 | example 入口 fail-loud / 脱敏 | **PASS** | 无参/坏配置 exit 2；缺 URL exit 1 `missing_url` 零网络；非法地址 exit 1 `invalid_address`；loopback 拒绝 exit 1 `watch_failed` 无 secret；独立 loopback 正例 exit 0、`/ws/***`、secret 0 命中、cleanup 0 |
| 4 | 订阅形状 / 解码 / 计数 | **PASS（附 N4/N5）** | 独立实抓帧单池 `address=PAIR`、`topics=[[Swap,Sync]]`；生产 `swap_decoder`；foreign/unknown/stale/decode 分类正确；182 亦 `dropped_foreign=0`、`unknown_topic=0`、`decode_errors=0`（N4/N5 为计数语义细节） |
| 5 | 本地测试计数 / 警告 / 静态扫描 | **PASS（附 N7）** | `richer-collector` **173/0/0**（18 集成测试二进制；新套件 **5/0/0**，0.70s）；workspace（合并 `3241ed735` 态）**2028/0/3**（234 result lines）；报告 2019/232 为基线 `0c2c85fa7` 口径，更新报告 §3 注已说明；`-D warnings` 0；redline scan passed |
| 6 | 独立 probe / tamper | **PASS（附 N2）** | 5 项临时 Rust loopback probe 全过 + example 正/负例 probe；5 项 tamper：4 项 committed 精确捕获，T5 关闭脱敏 committed 5/5（盲区）、独立 probe 2 failed |
| 7 | **182 实测报告 / evidence 审计（更新）** | **PASS（附 N1/N8/N12/N13）** | evidence 12,942 B、合法；`executed=true`、`ok=true`、`gate_4_complete=false`、`secrets_in_evidence=false`；A/B 指标、范围、哈希、区块、耗时、清理字段与报告逐项一致；算术自洽；仅 masked URL + 3 个声明 sha256，无 secret/完整 URL/`/Users`；远程执行与清理细节未独立重跑（N1） |
| 8 | **N1 重复 `eth_subscribe` 评估** | **PASS（N11：确认 N，非阻断）** | 代码对照：JS `_onOpen` 同 tick 派发→当前宿主不可达；Rust transport `ready_state=OPEN` 与 pump 延迟 `on_open` 解耦→可达；`subscribe_acks=2`/`anchor_count=3`/`stale_logs=4·16`/重复通知与 182 证据吻合；watcher stale dedupe 后 price 2/9 正确；给出客户端层优先修复建议（不修生产、不构成 Gate 4） |
| 9 | 诚实边界 | **PASS** | 182 已执行并如实记录 N1；明确未接引擎/DB/shadow/发单、不标 Gate 4；`README`/spec 仍写「182 未执行」构成文档滞后（N12）；"零文件写入"措辞（N3） |

---

## 1. 环境、快照与提交结构

```bash
# 前版（本地工具/测试/首轮报告审计）
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-watcher 3241ed735
# 本次 rebase 到最新 main（182 报告/证据更新已合入）
git -C /private/tmp/qa-m4-watcher rebase c523dc32f
# Successfully rebased ... qa/m4-external-watcher-smoke -> c523dc32f
git -C /private/tmp/qa-m4-watcher log --format='%h %p %s' -4
# c523dc32f 419b12722 d62c06a7a docs(rust-migration): M4 182 external watcher real read-only smoke success ...
# d62c06a7a ae06a290d docs(rust-migration): M4 182 external watcher smoke real run results + N1 duplicate subscribe finding
# 419b12722 74695aead 93b3fb4c5 docs(rust-migration): QA M4 external watcher smoke PASS (scope-limited; N1-N10; 2028 workspace passed)
# 93b3fb4c5 3241ed735 docs(rust-migration): QA M4 external watcher smoke PASS (scope-limited; local tool/tests/report audit; 182 not run)
```

- 工具代码未随 182 文档更新变化：`git diff 3241ed735 c523dc32f -- rust/crates/richer-collector` 为空；`git diff 3241ed735 ae06a290d -- <smoke 3 文件>` 为空（`ae06a290d` 为报告所述 182 被测快照）。
- `ae06a290d` 为 `c523dc32f` 祖先且包含 `001bdaa77`/`3241ed735` 工具代码；`git show ae06a290d:src/market-analysis/{point-type-router,factor-pre-buy-check,sell-point-type-router}.js` 版本常量分别 `PT333`/`FP183`/`SPT8`，与 evidence `real_182.version_gate` 一致。
- 182 主树 HEAD `3edb9f6e...` 存在且为 `c523dc32f` 祖先（落后于最新 main），与报告 N7 一致。
- 提交范围：`d62c06a7a` 仅改 `docs/rust-migration/gates/m4-182-external-watcher-smoke-{report.md,evidence.json}` 两文件（+346/-131）；`c523dc32f` 合并该提交与 QA 前版 `419b12722`，无代码变更。

---

## 2. 改动范围与生产影响

```bash
git -C /private/tmp/qa-m4-watcher diff d5ee16c9d 3241ed735 --stat
# 8 files changed, 2847 insertions(+): 3 新代码文件 + lib.rs +1 + README/spec/report/evidence
git -C /private/tmp/qa-m4-watcher diff 0c2c85fa7 001bdaa77 --name-status
# A src/external_watcher_smoke.rs / A examples/external_watcher_smoke.rs / A tests/external_watcher_smoke.rs / M src/lib.rs
git -C /private/tmp/qa-m4-watcher diff d5ee16c9d 3241ed735 -- '*Cargo*'
# （空：无 Cargo.toml / Cargo.lock 变更、无新 crate）
git -C /private/tmp/qa-m4-watcher diff 3241ed735 c523dc32f -- rust/crates/richer-collector
# （空：collector crate 在本次 182 文档更新+其余 main 合并中零变化）
```

- 生产 collector/watcher 既有源码（`external_market/*`、`collector.rs`、`rpc.rs`、`ws_transport.rs`、`ankr_readonly_smoke.rs`、`ws_protocol.rs` 等）**零改动**；新增模块仅在 `lib.rs` 注册；无生产 CLI 接线；无新 Cargo 依赖。
- 新增入口审阅（前版已验，代码未变）：`src/external_watcher_smoke.rs` 调生产 `resolve_prod_watcher_urls` + `build_production_watcher`（`CurlRpc` + `WatcherClientHandle::production_with_watcher_config` → `AnkrWatcherClient` / `AnkrWsSocketTransport` / `ThreadedWsTransport`）；`watch` 走生产 `discover_v2_pair`/`dexPool` 校验；pump 顺序与引擎桥 `EngineProdExternalMarketWatcher::pump` 一致；`stop()`→`teardown_socket`→`remove_all_listeners`/`terminate`；无 DB/`WssEventWriter`/sender resolver/订单/实验/输出文件。
- **N3 备注**：生产 `CurlRpc`→`richer-supabase::curl_transport::SafeCurlTransport` 每次 HTTP JSON-RPC 把 URL/header 写 `std::env::temp_dir()/richer-curl-<pid>-<seq>-<attempt>.conf`（`create_new` + `0600`，RAII 删除；`curl_transport.rs:129-166`）；工具本身不写落盘产物，但更新报告 §0/§2 与 spec/README 仍写「零文件写入/无文件写入」，字面不成立（N3 保持）。

---

## 3. 工具入口、安全 fail-loud 与脱敏（前版本地 probe，代码未变）

已验证 example 分支（清空 `ANKR_*`、`--env-file /nonexistent/.env`，仅 loopback/无网络）：

| 场景 | 输入 | 实测结果（前版） |
|---|---|---|
| `--help` | — | exit 0 |
| 无参数 | — | exit 2（`--token 必填`） |
| 缺 URL 零网络 | `--token/--pair/--quote --duration-sec 1 --json` | exit 1；JSON 2,623 B；`failure.category=missing_url`；detail 中示例 URL 显示 `<redacted-url>`；`env_file_loaded=false` |
| 非法地址 | `--token bad` | exit 1 `invalid_address`；地址校验先于 URL/构建，未联网 |
| 坏 config JSON | `--config-file` 内容 `{bad` | exit 2 |
| loopback 拒绝 + secret | `ws://127.0.0.1:1/ws/<secret>` + `http://127.0.0.1:1/?apikey=<secret>` | exit 1 `watch_failed`；stdout/stderr secret 0 命中；endpoint `/ws/***`；`active_sockets_after_stop=0` |
| loopback 正例（独立 Python HTTP+WS） | `--config-file` loopback + `/ws/<secret>` | exit 0；`ok=true`；实收订阅帧 `address=PAIR`、`topics=[[Swap,Sync]]`；`raw sync=1 swap=1 buy=1`；`price_bnb=0.002`；secret 0 命中；cleanup 0 |

- 脱敏链（代码核对）：`collect_watcher_secrets` 收 env/config URL 的 path/query/fragment ≥8 字符与 `ANKR_API_KEY`；解析后追加 `ws_url/http_url` 候选；`mask_ws_url`+`scrub_secrets`；错误/日志/`client_errors`/decode 样本经 `sanitize_error_text_with_secrets`；`tx` 经 `mask_hex` 8+4；example 输出二次 scrub。`--token bad` exit 1（非 2）与 `形如 <redacted-url>` 为供应方 N7 所述既有行为，实测一致。

---

## 4. 订阅形状、解码与计数

- 生产 `ExternalMarketWatcher::watch`（`external_market_watcher.rs:656-803`）：`params=["logs",{"address":watch_pair,"topics":[topics_for_version(2)]}]`，订阅名 `pool:<pair>`，不订阅 factory/router/全局。
- 生产解码：`classify_topic0`/`decode_v2_sync_data`/`decode_v2_swap`/`swap_from_v2`；raw 与 watcher 两路独立计数。pump 顺序与引擎桥一致（`handle.pump` → `drain_subscribed`→`handle_subscribed` → `on_client_notification` → `drain_errors`）。
- 独立 probe（前版，代码未变）：
  - `qa_probe_foreign_unknown_stale_and_raw_vs_watcher`：8 条池日志 → raw `logs=7, foreign=1, unknown=1, sync=3, swap=2, buy=2, decode_errors=1, blocks={99,100,101,102}`；watcher `logs=7, dropped_foreign=1, stale=1, decode_errors=1`；`price_events.total=3`（同 tx Sync+Swap dedupe）；raw `distinct_txs=2` vs price `3`（N5）。
  - `qa_probe_non_wbnb_quote_rate_path`：非 WBNB quote 端到端 → `ok=true`、QPAIR RPC 被调用、`price_quote=0.002`、`price_bnb=0.00001`、cleanup 0。
  - `qa_probe_provided_pair_fallback_discovery_mode_label`：错 `pair` fallback 成功但 `discovery_mode` 仍 `provided_pair`（N4）。
- 182 证据中的重复投递（N1）与 watcher 行为一致：A 同 tx Sync+Swap → watcher `price_events.swap_present=0`、`by_kind={v2-sync:2}`；B 全部 `v2-sync=9`；`decode_errors=0`、`dropped_foreign=0`、`unknown_topic=0`。

---

## 5. 本地测试与静态检查（前版独立复现；代码未变）

```bash
# 前版在 3241ed735 独立复现（target/日志已清理；3241ed735..c523dc32f collector crate 无 diff）
CARGO_TARGET_DIR=... cargo test -p richer-collector --offline
# => 173 passed; 0 failed; 0 ignored；tests/external_watcher_smoke.rs => 5 passed; 0 failed; 0 ignored (0.70s)
CARGO_TARGET_DIR=... RUSTFLAGS="-D warnings" cargo check -p richer-collector --tests --examples --offline
# => 0 warning；exit 0
# 临时复制 main 未跟踪 config/strategy-packs（测后已删）后：
CARGO_TARGET_DIR=... cargo test --workspace --offline
# => 234 result lines (223 Running + 11 Doc-tests): 2028 passed; 0 failed; 3 ignored
```

- 与更新报告计数对账：报告 §3 `collector 173/0/0`、新套件 `5/0/0`、`-D warnings 0`、静态扫描 passed 与实测一致；报告 workspace `232 suites / 2019 passed / 3 ignored` 现明确注明「基线 `0c2c85fa7` 时运行」（报告 §3 注 + evidence `local_verification.note`），与分支口径一致；合并后 HEAD `3241ed735` 多 9 个 TPA `#[test]`/2 个测试二进制 → 2028/234（N7，更新报告已说明，不再属歧义）。
- 静态红线：`spec_gaps_units::collector_redline_static_scans` 通过（扫全部 `src/**/*.rs`）；新 `src/external_watcher_smoke.rs` 0 命中 banned（库内 `Instant::now()`+`SystemClock` 仅诊断超时/窗口，非生产路径）；example 无 banned/无 wall clock；tests 使用既有测试风格 `unwrap`/`panic!`。
- 182 报告 §3 的本地计数未变；更新报告新增 N1 发现与 182 结果，未改工具代码，故前版测试结果继续适用。

---

## 6. 独立 probe 与 tamper 反证（前版汇总）

### 6.1 独立 probe（临时文件已删；零真实外网/DB/key）

| # | probe | 结果 | 要点 |
|---|---|---|---|
| P1 | 非 WBNB quote | **PASS** | rate 0.005 → `price_bnb=0.00001`；QPAIR RPC 被调用；cleanup 0 |
| P2 | foreign/unknown/stale/raw-vs-watcher | **PASS** | raw/watcher 计数与 N4 一致；foreign/unknown/stale/decode_error 各 1；同 tx dedupe |
| P3 | RPC error + custom path secret | **PASS** | detail `***`、无 secret/URL host；custom path `/***`；cleanup 0 |
| P4 | WS close reason secret | **PASS** | client_errors/watcher_logs `***`；opened/acked=true；cleanup 0 |
| P5 | dexPool fallback label | **PASS（揭示 N4）** | pair=PAIR 但 discovery_mode=`provided_pair` |
| P6 | example 正例 Python loopback | **PASS** | exit 0、schema 完整、单池订阅、计数正确、secret 0 命中、cleanup 0 |
| P7 | example 负例 | **PASS** | help/noargs/badcfg/missing_url/invalid_address/loopback 拒绝/secret 清洗 |

### 6.2 tamper 反证（逐项恢复）

| # | tamper | committed `external_watcher_smoke` | 捕获说明 |
|---|---|---|---|
| T1 | 订阅 `address` 改全局 `PANCAKE_V2_FACTORY` | **FAIL 3 passed / 2 failed** | 两用例服务器断言 `params[1].address == PAIR` 失败 |
| T2 | 跳过 `PAIR_MISMATCH`/`QUOTE_MISMATCH` | **FAIL 4 passed / 1 failed** | `pair_mismatch_...` 期望 `watch_failed` 得 `subscribe_not_acked` |
| T3 | 删除最终 `watcher.stop()` | **FAIL 2 passed / 3 failed** | 三用例 `active_sockets_after_stop 1 != 0` |
| T4 | ack 超时分类改 `watch_failed` | **FAIL 4 passed / 1 failed** | `subscribe_ack_timeout_...` category 断言失败 |
| T5 | `sanitize_with` 返回原文 + decode 样本不脱敏 | **PASS 5 passed（盲区）**；独立 P3/P4 **FAIL 3 passed / 2 failed** | committed error/log 从未含 secret；独立 probe 捕获原样泄漏（N2） |

---

## 7. 发现（B / N）

**B = 0**（本地工具/测试范围内无阻断；182 实测结果与证据一致；N1 重复订阅判为非阻断 N，但为 Rust 独有且应在 Rust live 引擎切流前修复，见 §11）。

| 编号 | 类别 | 描述 | 处置/影响 |
|---|---|---|---|
| N1 | 范围/证据（更新） | **182 实测已执行，但 QA 未在 182 独立重跑**：仅离线审计 report/evidence；构建耗时 33.94s、二进制 1,894,520 B/sha256、两次 exit 0/stdout sha256/大小、`.env` 副本 0600/3576 B、worktree/target/bundle/`/tmp` 清理、主树 HEAD 未变、无残留进程、12:42/12:47/12:55 忙时观察等远程细节无法本地复核；本地可核对部分（被测快照 `ae06a290d` 为祖先且含工具、版本 `PT333/FP183/SPT8`、evidence 字段自洽、无伪造 182 数据）均通过 | 证据可信但性质为「提交方远端结果 + QA 文献/算术/脱敏/一致性审计」；不构成 Gate 4；如需第三方复核 182 需另行授权执行 |
| N2 | 测试盲区 | committed 5 用例未把 secret 注入 error/log：tamper T5 关闭脱敏仍 5/5 通过；独立 P3/P4 捕获 | 实现脱敏正确（基线 probe 通过）；建议补 committed 用例（RPC error 含 URL+裸 secret、WS close reason、畸形 decode 样本、example stdout 二次 scrub） |
| N3 | 文档准确性 | 「零文件写入/无文件写入/零写文件」字面不成立：生产 `CurlRpc`→`SafeCurlTransport` 每次 HTTP JSON-RPC 写 0600 临时 `richer-curl-*.conf`（RAII 删除）；更新后报告 §0/§2、spec r9、README M4 附录仍保留该措辞 | 改为「无持久化/产物文件写入；生产 curl 瞬时 0600 `-K` 配置自动清理」；无安全/功能阻断 |
| N4 | 诊断语义 | `discovery_mode` 按请求 `pair.is_some()` 判定；`dexPool` 校验失败回退 `factory.getPair` 时仍标 `provided_pair`（P5 实证） | 182 B 走正常 provided_pair；错误 pair 场景会误标；建议按实际发现来源标记 |
| N5 | 计数语义/死代码 | `raw_logs.distinct_txs` 仅统计成功解码的 Swap（Sync-only tx 不计；committed 用例 1 3 tx 断言 2）；`other_swaps` 恒 0；`THREAD_PANIC` 常量未用；182 N4 已披露 raw 含重复投递 | 建议改名/补全口径与清理死代码；不影响 watcher 价格事件 |
| N6 | 边界行为 | 极短连接竞态：open+close 同一 pump 时 phase 1 可能未置 `opened`，最终报 `ws_not_opened`（仍 fail-loud、cleanup 0；前版 probe 负载下 100ms close 复现） | 真实 182 会话长连接未触发；建议以 Open 事件/日志置 `opened` |
| N7 | 计数口径（已说明） | 更新报告 §3 注与 evidence `local_verification.note` 已明确 workspace 2019/232 为 `0c2c85fa7` 基线口径；合并后 `3241ed735` 实测 2028/234（+9 TPA `#[test]`、+2 测试二进制） | 非虚报；如后续更新计数可注明复跑 commit；N7 降为信息项 |
| N8 | 路径暴露 | 更新后报告/evidence 含 `/home/ubuntu/richer-js-m4watcher`、`/home/ubuntu/richer-js-m4watcher-target`、`/home/ubuntu/richer-js-r3opt-target/...` 及本地 `/private/tmp/...`；无 `/Users/...`、无 secret/完整 URL；evidence 64hex 仅 3 个声明 sha256（binary+A/B stdout） | 与既有 M4 报告惯例一致；如需完全去宿主路径可改相对/角色描述 |
| N9 | 残余 N3 复核 | 182 两次实测 quote 均为 WBNB（A/B 均 WBNB）；供应方 N3「仅 WBNB 实测、非 WBNB 未触发真实网络」属实；本 QA 前版独立 loopback P1 已验非 WBNB 路径成功（rate 0.005、price_bnb 0.00001） | 无需改代码；真实非 WBNB 可后续用 flap 票补测 |
| N10 | 既有生产 seam | `WatcherConfig.fetchTimeoutMs` 未被 `build_production_watcher`→`CurlRpc::new` 透传（既有 8s 默认）；非本交付引入 | 文档注明或后续透传 |
| N11 | **供应方 N1 评估（新增）** | **重复 `eth_subscribe` 确认 N（非阻断）**：Rust 独有可达窗口（transport `ready_state=OPEN` 先于 host pump 的 `on_open`；`add_subscription` 先发一次，首次 pump `on_open→resubscribe_all` 又发一次）；JS `_onOpen` 同 tick 同步派发 + watch/恢复异步 await，当前宿主不可达；182 两会话 `subscribe_acks=2`/`anchor_count=3`/`stale_logs=4·16`/重复通知与根因吻合；watcher stale 去重后价格正确（2/9）、decode_errors=0；**Rust 引擎 `initialize()` 同步 `start→load_holdings_live→watch` 也可能命中** | 对本次只读烟测交付不阻断；**不是 JS parity 口径**，不应以「JS 同结构」豁免。建议客户端层修复（`on_open` 前不发送/`resubscribe_all` 跳过当前 socket 已 in-flight requested 的订阅，断线 teardown 已重置 requested；或标记 open-processed）+ 补 start→watch-before-pump 回归测试；宿主先 pump 仅修烟测不修引擎；详见 §11 |
| N12 | 文档同步（新增） | `docs/rust-migration/README.md:345` 仍写「**182 实测未执行**」、`specs/richer-collector/external-market.md:1370` r9 仍写「182 真实外网烟测本次**未执行**」，与更新后 report/evidence（executed=true）矛盾；`d62c06a7a` 只改 report/evidence，未同步 README/spec | 需同步 M4 附录/r9 注记（182 已执行、结果摘要、N1、仍不标 Gate 4）；非代码阻断 |
| N13 | 证据完整性（新增） | 报告/evidence N1 称「raw 样本中同一 tx/block/logIndex 出现两次」「A 2 笔真实买入各投递 2 次」，但 evidence JSON 未包含 raw samples 或重复/唯一计数（仅聚合计数、范围、`note`），stdout 只存大小/sha256 未归档；证据中 `subscribe_acks=2`/`anchor_count=3`/`stale_logs=4·16` 与计数自洽，但无法从 evidence 独立重算每日志重复次数/唯一日志数 | 建议 evidence 增加脱敏重复/唯一计数或去重后样本（tx mask/block/logIndex/side），无需暴露完整 stdout；不推翻 N1 结论 |

---

## 8. 182 实测报告 / evidence 审计（更新后版本）

### 8.1 一致性与身份

```bash
# 报告/证据（c523dc32f）
# evidence: 12,942 B，JSON 合法
# status=local_verified_182_executed_ok；real_182.executed=true, ok=true；gate_4_complete=false；secrets_in_evidence=false
# code_commit=001bdaa77；merged_to_main_commit=3241ed735；tested_182_snapshot=ae06a290d
# 以上 commit/哈希/字节数/指标/地址均逐项出现在报告；A/B token/pair/quote/block 界/所有价格/量范围/统计字段与报告一致
```

- 快照核对：`ae06a290d` 为 `c523dc32f` 祖先、包含 `001bdaa77` 工具代码；`git diff 3241ed735 ae06a290d -- <smoke 文件>` 空；版本常量 `PT333/FP183/SPT8` 在 `ae06a290d` 实测存在，与 evidence `version_gate` 一致。
- evidence 字段自洽：`new_suite 5`、`collector_suite 173`、`workspace_suite 232/2019/3 ignored`（`note` 注明基线 `0c2c85fa7`，与更新报告 §3 注一致）；`real_182` 两 session 字段完整；`previously_busy_skips` 两条与报告 §1 一致；`js_db_comparison.db_graduation_dexPool_match=true`、`shadow_event_parity_done=false`；`cleanup` 全 true。
- 报告/evidence 与历史观察一致：12:42 初查、12:47/12:55 忙时跳过记录（evidence `previously_busy_skips`）、13:10 host/05:10:36Z 空闲复查、13:14Z 左右合并。报告标题/§0/§6 仍明确「不构成 M4 Gate 4」。

### 8.2 算术与计数核对（独立计算）

- **A（已毕业代币 `0xe139…7777`，30s）**
  - `logs_received=8 = sync 4 + swap 4`；`buy 4 + sell 0 + other 0 = 4`；`distinct_txs=2`、`distinct_blocks=2`；`stale_logs=4`；`price_events=2`（全 `v2-sync`，`swap_present=0`）；`subscribe_acks=2`、`anchor_count=3`、`connects=1`、`reconnects=0`。
  - 唯一 tx=2、块=2；8 条通知=4 条唯一池日志（每 tx 1 Sync+1 Swap）×2 次投递（N1）；4 条重复命中 cursor → `stale_logs=4`；2 条 Sync 产出 2 个价格事件，Swap 与同 tx Sync 被 `last_emit_tx` 去重（与生产 `on_client_notification` 逻辑一致）。
  - 价格精确核对：`0.001 / token_amount_max(23113.728208825208280864) = 4.3264331524768179248623…e-8` 与 `raw price_quote_min` 逐位一致；`0.001 / token_amount_min(23109.813925043831150986) = 4.3271659531464762901922…e-8` 与 `raw price_quote_max` 逐位一致。watcher 的 `v2-sync` 价格 `4.315983…e-8..4.316714…e-8` 较成交均价低约 0.24%（post-Sync 储备 spot 与成交均价差异/价格冲击，量级合理；非算错）。
  - 耗时：`subscribe_elapsed 1,495 + duration 30,000 = 31,495` vs `session_elapsed 31,504`（+9ms 停止开销）；`connect_elapsed 941`；交易块 `141350431..141350474`（仅 2 个唯一交易块、跨度 43 块；A 只有 2 笔成交，首末成交间隔小于整窗属正常）。
- **B（USDT/WBNB 控制池 `0x16b9…0dae`，20s）**
  - `logs_received=34 = sync 17 + swap 17`；`buy 7 + sell 10 + other 0 = 17`；`distinct_txs=8`、`distinct_blocks=8`；`stale_logs=16`；`price_events=9`（全 `v2-sync`）；`subscribe_acks=2`、`anchor_count=3`、`connects=1`、`reconnects=0`。
  - 34 条通知 − 16 stale = 18 条被处理；9 条 Sync 产出 9 个价格事件；17 个 swap 中 7 买+10 卖；B 同样含 N1 重复投递（按聚合计数无法独立还原每日志重复次数，见 N13；`stale=16` 而非 17 可由首条边界/两订阅 ack 时序解释，量级与 N1 一致）。
  - 范围核对：`quote_amount_min/token_amount_min = 0.000001529764278239 / 0.000713719760078228 = 0.002143368257…` 落在 raw `price_quote` 区间 `0.002143368068… .. 0.002154159732…` 内；`quote_max/token_max = 0.1/46.422201069067736993 = 0.002154141718…` 亦在区间内；watcher 价格 `0.0021487397… .. 0.0021487763…` 位于 raw 区间内；`price_bnb==price_quote`（quote=WBNB 汇率 1）正确。
  - 耗时：`1,324 + 20,000 = 21,324` vs `session_elapsed 21,336`（+12ms）；`connect_elapsed 978`；交易块 `141350529..141350571`（跨度 42 块/20s ≈ 2.1 块/s，与 BSC ~2.2 块/s 量级一致；A 首末跨度差异来自仅 2 笔成交的稀疏性，不矛盾）。
- 结论：A/B 内部算术、范围、耗时、区块节奏、watcher 去重语义均自洽；无伪造/不自洽痕迹。

### 8.3 脱敏扫描

- evidence 中 URL 仅 2 处 `wss://rpc.ankr.com/bsc/ws/***`（masked）；报告同样仅 masked URL；无其他 `wss://`/`https://` 完整 URL。
- 64 位 hex：evidence 仅 3 个，恰为声明的 `binary_sha256` + A/B `stdout_sha256`（`da4e19…`、`6df77a…`、`a5533d…`）；报告同样仅这 3 个 + 40 位 git SHA；无 64 位 ANKR key 候选。
- 无 `/Users/...`；有 `/home/ubuntu/...` 运维路径（N8）；`.env` 仅记录大小 3576 B/权限 0600/未打印，无内容；无 `ANKR_WS_URL` 明文；`secret_check={secret_length:64, leak_files:[], masked_url_present:"wss://rpc.ankr.com/bsc/ws/***"}`、两 session `secret_leak_in_output=false`。远程内存比对无法本地复核（N1），但 evidence/报告文本脱敏成立。
- 公开链上地址/哈希/区块/价格量不属于 secret；候选 token/pair/quote 均为公开地址。

### 8.4 清理声明与残余核对

- evidence `cleanup`：`worktree_removed=true, env_copy_removed_with_worktree=true, target_removed=true, bundle_removed=true, tmp_outputs_removed=true, main_tree_head_unchanged=true, lingering_processes=false`；报告 §6 与之一致（worktree/target/bundle/`/tmp/m4watcher-*` 删除、无残留、主树 HEAD 未变）。均属远端操作，QA 未独立复核（N1），无内部矛盾。
- 报告残余 N1–N7 诚实性：N1 重复订阅属实（详见 §11）；N2「182 覆盖 TLS」与 evidence `tls=true/wss`、`connect_elapsed` 一致；N3「仅 WBNB、非 WBNB 未真实覆盖」属实（本 QA 前版本地 loopback P1 补充非 WBNB 成功）；N4「raw 含重复且不套 stale、watcher 另报」属实（A/B 计数验证）；N5「单池短窗/未接引擎/DB/shadow」属实；N6「无精确起止时间戳、窗口靠 mtime/session、仅 pair 与 DB graduation 对照」属实（evidence `window_mtime_utc`+`session_elapsed_ms`，`shadow_event_parity_done=false`）；N7「182 主树 3edb9f6e 落后、隔离 worktree 锚定 ae06a290d、版本闸门 PT333/FP183/SPT8」属实（本地祖先/版本核对）。
- **N12**：README M4 附录与 spec r9 未随 182 实测更新，仍称未执行（文档矛盾，需同步）。
- **N13**：evidence 缺 raw 样本/重复计数，报告「样本重复」依赖未归档 stdout（见 §7）。

---

## 9. 清理状态

- 前版本地：临时 `tests/qa_m4_watcher_probe.rs`、Python probe/config、`CARGO_TARGET_DIR=/private/tmp/qa-m4-watcher-target`、测试/probe/tamper 日志、`config/strategy-packs` 副本已删除。
- 本次更新：仅在 `/private/tmp/qa-m4-watcher` rebase 到 `c523dc32f` 并修改本 QA 报告；无新构建/target/临时脚本；`git status --porcelain` 仅本报告变更；未访问 182、未发起任何网络请求、未打印 secret。
- 报告提交在 `qa/m4-external-watcher-smoke`（基于 `c523dc32f`，仅 commit 本报告；不 push）。

---

## 10. 失败边界与后续

- 本报告只覆盖本地只读烟测工具、loopback 测试、以及提交方 182 实测的报告/证据审计；**182 远程执行细节/清理/内存 secret 比对未由 QA 独立重跑**。不构成 M4 Gate 4 完成，不构成引擎/DB/实时 shadow 验收。
- 后续建议（非阻断）：① 按 §11 修复 N1 并补 `start→watch-before-first-pump` 回归测试（客户端层优先；Rust live 引擎切流前必须闭合）；② 补脱敏 committed 测试（N2）；③ 同步 README/spec 182 状态（N12）；④ 澄清「零文件写入」措辞（N3）；⑤ evidence 补重复/唯一计数或脱敏样本（N13）；⑥ `discovery_mode`/`raw_logs` 计数语义（N4/N5）；⑦ 视需要补非 WBNB 真实网络覆盖（N9）。

---

## 11. 供应方 N1 评估：重复 `eth_subscribe`（B 还是 N？）

**结论：N（非阻断；对本次只读烟测交付不阻断）；但确认为 Rust 独有可达窗口，不属于「JS 同结构」可豁免的 parity 口径；建议在 Rust live 引擎切流/Gate 前修复并补测试。**

### 11.1 证据与根因（182 + 代码）

- 182 两会话均：`subscribe_acks=2`、`anchor_count=3`（初始 + 两次重锚）、`connects=1`、`reconnects=0`、`stale_logs=4`（A）/`16`（B）；raw 通知含重复（A 4 swaps vs distinct_tx 2；B 34 logs / distinct tx 8），watcher 游标 stale 去重后 `price_events=2`/`9` 正确、`decode_errors=0`、`client_errors=[]`。
- Rust 路径：
  - `ankr_ws_client.rs:278-283` `is_open(ws)` 直接读 transport `ws.ready_state(id) == WS_OPEN`。
  - `ankr_ws_client.rs:431-439` `add_subscription` 在 `is_open(ws) && !sub.requested` 时立即 `send_subscribe`。
  - `ankr_ws_client.rs:514-525` `on_open` 先 `emit(ClientEvent::Open)` 再 `resubscribe_all`；`535-545` `resubscribe_all` 对每个订阅无条件 `sub_id=None; requested=false; send_subscribe`。
  - `prod.rs:331-357` `push_transport_events` 把 `WsEvent::Open` 交给 `on_open`，仅由宿主 `pump()` 触发（非 transport 线程回调）。
  - 烟测宿主 `run_watcher_smoke`：`watcher.start()` 后**未 pump** 即同步 `watch()`（发现/锚定 RPC ~0.9s，182 `connect_elapsed 941/978ms`）；期间 transport 线程完成 TLS/WS 握手置 `WS_OPEN`；`watch()` 末尾 `add_subscription` 看到 OPEN 发送第 1 次；首次 `pump` 处理 `Open → on_open → resubscribe_all` 第 2 次。
- JS 对照：
  - `ankr-ws-client.js:149-167` `addSubscription` 检查 `this.isOpen()`（`_ws.readyState===OPEN`）且 `!sub.requested` 后 `_sendSubscribe`；`199-209` `_onOpen`（由 `connect()` 内 `this._ws.on('open', () => this._onOpen())` 调用）先 `emit('open')` 再 `_resubscribeAll`；`229-235` `_resubscribeAll` 同样无条件重置并重发。
  - **代码结构相同，但可达性不同**：JS 单线程事件循环中 `ws` 把 readyState 置 OPEN 与派发 `open` 事件/调用 `_onOpen` 在同一事件回调栈内完成（`_onOpen` 是 `connect()` 即注册的首个监听器；watcher 未在 `'open'` 上触发订阅）；`ExternalMarketWatcher.watch()`（`external-market-watcher.js:202-277`）是 async 且在 `addSubscription` 前 `await _discoverV2Pair/_readV2State/_readDecimals`，JS 引擎启动 `_initExternalMarketWatcher()`（`FourMemeWssTradingEngine.js:5679` 调 `start()`）之后到 `await _registerGraduatedHoldingsForExternalMarket()`（`:6606`）之间有多段异步 await。因此 `addSubscription` 只会在两种状态之一执行：① open 事件尚未派发（`isOpen()` false）→ 不发，随后 `_onOpen` 发恰好 1 次；② `_onOpen` 已执行完（已处理所有已有订阅）→ 发恰好 1 次，不会再有 open 事件重发。当前 JS 宿主/事件循环下无法构造「先发一次再被 `_onOpen` 重发」的窗口；现有 JS↔Rust ws-client fixtures（`wsclient.subscribe_*` / `resubscribe_on_reconnect`）也未覆盖「transport OPEN 但 on_open 未处理」这一 Rust 状态。
  - **Rust 差异本质**：transport 线程的 `WS_OPEN` 与客户端 `on_open` 之间隔着宿主 `pump`，产生一个 JS 不存在的「传输已 OPEN 但客户端未处理 open」阶段；`add_subscription` 用 transport ready_state 判断并发送，与随后无条件 `resubscribe_all` 叠加成重复。不是 JS parity 可豁免的行为。

### 11.2 影响面（含 Rust 引擎启动恢复路径）

- 只读烟测：额外 1 次 `eth_subscribe`/ack、额外 1 次重锚、池日志按 2 个订阅重复投递（raw 计数/摘要翻倍，watcher 游标 stale 去重后价格事件正确）；**无数据错误、无 secret、无清理残留**；报告 N1/N4 已披露，诊断结论仍有效 → 对烟测交付非阻断。
- **Rust live 引擎启动/恢复**：`AbstractEngine::initialize()` 在 `lifecycle.rs:1398` 调 `init_external_market_watcher()`→`start()`，随后同步执行策略组装等，再在 `lifecycle.rs:1518` `load_holdings_live()`→`recover.rs:635` `register_graduated_holdings_for_external_market()`→`external.rs:194-197` `watch_with_error()`；首轮 `pump_host_cycle` 只在 `start()` 后的 run loop 才发生。若重启存在已毕业持仓，`start()` 后、首次 pump 前即同步 `watch`，其发现 RPC 期间 transport 易进入 OPEN，同样会命中重复订阅窗口；运行期在重连未 pump 窗口内新 arm 的 watch 同理。重复订阅会增加 WSS 订阅/通知量（2×）与重复重锚，但 watcher stale dedupe 仍保价格正确、不触发交易错误。**该行为为既有 M4/M5 Rust 路径问题，不是本只读烟测提交引入的生产变更**；但不应以「JS 同结构」搁置，建议在 Rust live 引擎切流/Gate 4 审批前修复并做 JS 对拍确认。

### 11.3 修复建议（供后续单独改动，本次不改生产）

1. **客户端层优先（同时修烟测与引擎）**：
   - 方案 A：在 `AnkrWsClient` 记录本 socket 是否已处理 open（或 pending-open 标志）；`add_subscription` 仅在 open 已处理且传输 OPEN 时发送，否则只登记，由 `on_open → resubscribe_all` 统一发送一次。
   - 方案 B：`resubscribe_all` 对「当前 socket 已发送且 in-flight（`requested=true` 且对应 pending Sub 未超时）」的订阅不重发，仅对未请求/重连后 teardown 重置的订阅重发。注意 `teardown_socket` 已把 `sub_id=None/requested=false`、`SubAck` 超时也置 `requested=false`，故重连/超时重试语义可保持；需用测试锁定。
2. **宿主临时规避（仅烟测）**：`run_watcher_smoke` 在 `start()` 后先 pump 至 `Open` 处理完再 `watch()`；但**不能修** Rust 引擎初始化路径，不建议作为唯一修复。
3. **引擎启动侧缓解**：`initialize()` 在 `start()` 后、`load_holdings_live()` 前增加一次外部 watcher pump（或把恢复期 watch 推迟到首轮 pump 后）；仍属宿主规避，长期以方案 1 为准。
4. **回归测试**：新增 loopback/假 transport 用例——(a) `start()`→`watch()` 在首 pump 前完成时仅 1 次 `eth_subscribe`/1 个 ack/1 次初始锚；(b) 正常 open 后 addSubscription 仍 1 次；(c) 断线重连仅 1 次重订阅；(d) 订阅 ack 超时重试语义不变；(e) 对照 JS 行为（当前 JS 均 1 次，修复后 Rust 与 JS 一致）。现有 `external_watcher_smoke` loopback 因 RPC 极快未触发重复（raw=3），不能防回归。

---

## 12. 证据文件与审计范围

- 被审计报告：`docs/rust-migration/gates/m4-182-external-watcher-smoke-report.md`（182 实测完成版）
- 被审计证据：`docs/rust-migration/gates/m4-182-external-watcher-smoke-evidence.json`（12,942 B；脱敏）
- 本 QA 报告提交：分支 `qa/m4-external-watcher-smoke`（基于 `c523dc32f`，仅本报告；不 push）。
