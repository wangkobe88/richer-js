# QA 独立复验报告：M4 外盘 watcher N1 重复 `eth_subscribe` 去重 + N4 `discovery_source` + N3/N12 文档（`2bc75d544` / `7b509ba04`）

- **验证人**：rm-qa（独立验证；独立 probe + tamper，不只看提交说明/committed 测试）
- **日期**：2026-12-25
- **被测合并提交**：main `2bc75d544f2b8d7a2e081fe4b030911c47e24254`
  - 父提交：`918b6949f907d5ddc4f8ed85a91235fcf2774e25`（第一父）+ `7b509ba04fcb1633443a1e2f5ce900dfd6c60118`（第二父，`fix/m4-watcher-resubscribe-dedupe`；其父 `22bbf062e32bbaef5e019a4da5034d1d6469ce42`）
  - 合并相对第一父 diff：8 文件（3 生产/诊断源码 + 2 测试 + README/spec/182 报告），无 Cargo 变更
- **验证期间 main 前进说明**：验证开始时 `main=2bc75d544`；写报告前复查 `git rev-parse main` 已由并行会话前进到 `80f60b318063ef4e1c66bdd8451ffb81ea80cc11`（M2 multi-window 182 parity docs/scripts，7 文件）。`2bc75d544` 是 `80f60b318` 祖先；`git diff 2bc75d544 80f60b318 -- rust docs/rust-migration/specs/richer-collector/external-market.md docs/rust-migration/gates/m4-182-external-watcher-smoke-report.md docs/rust-migration/README.md` 为空。本报告所有代码/测试结论基于 `2bc75d544`（Rust 与相关文档内容与最新 main 逐字相同）；报告分支基于最新 main `80f60b318`，只提交本报告。
- **隔离快照**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-watcher-dedupe main`（初始 detached `2bc75d544`；验证完成后在 worktree 内 `git switch -c qa/m4-watcher-resubscribe-dedupe 80f60b318` 准备报告提交）。未改 main、未 push、未触碰 Desktop 仓库。
- **环境**：macOS Darwin 24.1.0（arm64）；`rustc 1.100.1` / `cargo 1.100.1`；`node v23.4.0`；cargo 全程 `--offline`，仅 `127.0.0.1` loopback；零真实外网、零 DB、零真实 key、未打印 secret。
- **范围限定**：仅复验 N11/N1（重复 `eth_subscribe`）、N4（`discovery_source`）、N3/N12（README/spec r9/r10/182 报告措辞）、测试/警告/静态扫描与 tamper 反证；**182 实测未由 QA 重跑**（沿用仓库内 report/evidence 审计）；**不构成 M4 Gate 4 完成/审批**。

---

## 0. 结论摘要

**结论：PASS（范围限定：N1/N4/N3/N12 复验；B = 0，N = 8；不构成 Gate 4）**

| 验证项 | 结论 | 关键证据 |
|---|---|---|
| 改动范围/生产影响 | **PASS** | `918b6949f..2bc75d544` 仅 8 文件；无 Cargo.toml/lock、无新 crate；`qa-m4-external-watcher-smoke-verification.md` 原文未改；未改 M3 tools spec/fixtures/script |
| N1 修复（代码审查） | **PASS** | `open_processed` 在 `connect`/`teardown_socket` 重置（`ankr_ws_client.rs:320,668`）、`on_open` 置真（`:529`）、`add_subscription` 发送条件 `is_open && open_processed && !requested`（`:444-450`）；`resubscribe_all` 统一首轮/重连发送（`:550-560`）；`request()` 未变 |
| N1 独立 probe（纯客户端） | **PASS（附 N2/N3）** | 5/5：open-before-pump 多订阅、重复 add waiter join、open 前/后订阅、重连新 socket raw OPEN 窗口、sub 失败/取消/重试、request 不重发；同时记录直接重复 `on_open` 与旧 socket Open 注入的残余行为（N2/N3） |
| N1 独立 probe（全栈 loopback，慢 RPC） | **PASS** | 3 场景（provided、dexPool 不匹配回退、dexPool RPC 失败回退）：**wire `eth_subscribe` 恰 1、ack 1、notifications 1、stale 0、price_events 1、anchor 2、cleanup 0**；同场景 tamper T1 去掉门控后 wire `eth_subscribe=2`/ack=2/notifications=2/price_events=2，证明 probe 确实命中 raw-OPEN-before-pump 窗口 |
| N4 `discovery_source` | **PASS（附 N4）** | `Watch.discovery_source` 三标签；提供 pair 校验通过=`provided_pair`、token 不匹配/读失败回退=`factory_get_pair`、override=`override`；loopback 与独立 probe 均验证；`base_report` 失败路径仍为请求级预估（N4） |
| N3/N12 文档 | **PASS（附 N6）** | README M4 附录 / spec r9 / 182 报告改为「无持久化产物文件写入（`CurlRpc` 瞬时 0600 `-K` RAII 删除）」与「182 已执行（范围限定）」；r10 注记准确；未标 Gate 4；README 顶部 M4 行/底部汇总/ledger 仍留旧「外盘 watcher 真实 smoke」缺失句（N6） |
| 测试/警告/静态扫描 | **PASS** | `cargo test -p richer-collector -p richer-engine --offline`：**72 result lines / 667 passed / 0 failed / 0 ignored**；`external_resubscribe_dedupe` 7、`external_watcher_smoke` 7、`prod_adapters` 39、`collector_units` 30、`m5_external_watcher_pump` 4；`-D warnings` check exit 0 / 0 warning；改动生产无 `unwrap/expect/panic/unsafe/SystemTime/.round()`；redline 测试通过 |
| Tamper 反证 | **PASS（暴露 N1 测试盲区）** | T1 去 `open_processed` 门控：committed 2 failed + probe 3 failed + loopback 2 subscribe；T2 去 `!requested`：committed 1 failed + probe 1 failed；T3 重连不重置：**committed 7/7 全绿（盲区 N1）**、独立 probe P2 捕获；T4 错误回退标 `provided_pair`：committed 2 failed + probe 1 failed；全部已恢复并复跑绿 |
| 残余诚实性 | **PASS** | 未重跑 182、N13 evidence 样本缺口未变、`request()` 可在 raw OPEN 前发送（行为不变）、`base_report` 失败估值为请求级、未标 Gate 4；详见 §8/§9 |

---

## 1. 环境、提交与改动范围

```bash
git -C /Users/nobody1/Codes/richer-js rev-parse main
# 2bc75d544f2b8d7a2e081fe4b030911c47e24254（验证开始）；写报告前为 80f60b318063ef4e1c66bdd8451ffb81ea80cc11
git -C /private/tmp/qa-watcher-dedupe show --format='%P' --no-patch 2bc75d544
# 918b6949f907d5ddc4f8ed85a91235fcf2774e25 7b509ba04fcb1633443a1e2f5ce900dfd6c60118
git -C /private/tmp/qa-watcher-dedupe diff --numstat 918b6949f 2bc75d544
# 4 3 docs/rust-migration/README.md
# 4 2 docs/rust-migration/gates/m4-182-external-watcher-smoke-report.md
# 2 1 docs/rust-migration/specs/richer-collector/external-market.md
# 16 0 rust/crates/richer-collector/src/external_market/ankr_ws_client.rs
# 26 7 rust/crates/richer-collector/src/external_market/external_market_watcher.rs
# 10 11 rust/crates/richer-collector/src/external_watcher_smoke.rs
# 340 0 rust/crates/richer-collector/tests/external_resubscribe_dedupe.rs
# 231 1 rust/crates/richer-collector/tests/external_watcher_smoke.rs
git diff 918b6949f 2bc75d544 -- '*Cargo*'    # 空（无 Cargo.toml/Cargo.lock、无新 crate）
git diff --name-only 918b6949f 2bc75d544 -- docs/rust-migration/gates/qa-m4-external-watcher-smoke-verification.md   # 空（QA 原文未改）
git diff --name-only 918b6949f 2bc75d544 -- docs/rust-migration/specs/tools rust/fixtures/analysis/tools scripts/rust-parity   # 空
node scripts/rust-parity/sync-m3-tools-specsha.cjs --check
# OK --check：24 tools fixtures + index + fixture-index 全量 766 条目 sha256/bytes 与磁盘一致（spec sha256=9cbed7d5e45fa577ad89d2c2b3ca7a3f791e76528f9a26e94261dfe5551da22e） exit 0
```

- 当前 tools spec `shasum -a 256 docs/rust-migration/specs/tools/analysis-tools.md = 9cbed7d5…`（旧 QA 报告中的 `d38aaa86…` 为更早时点；本提交未触碰 tools spec/fixtures/script，独立 `--check` exit 0）。
- 验证期间 main 仅前进到 `80f60b318`（M2 multi-window 文档/脚本）；`git merge-base --is-ancestor 2bc75d544 80f60b318` = 0；`git diff 2bc75d544 80f60b318 -- rust` 为空，相关 M4 文档无变化。

---

## 2. N1 修复代码审查

### 2.1 改动点与语义

- `rust/crates/richer-collector/src/external_market/ankr_ws_client.rs:189-195` 新增 `open_processed: bool`（当前 socket 是否已由宿主 pump 处理过 `on_open`）。
- `connect()`（`:315-325`）与 `teardown_socket()`（`:667-674`）重置 `open_processed=false`。
- `add_subscription()`（`:440-453`）发送条件改为 `self.is_open(ws) && self.open_processed && !s.requested`：raw transport OPEN（`ready_state==WS_OPEN`）先于首次 pump 时只登记 waiter，不发送。
- `on_open()`（`:528-540`）先置 `open_processed=true`，`emit(Open)` 后 `resubscribe_all()`（`:550-560`）对已登记订阅统一发送一次（先清 `sub_id/requested`）。
- `request()`（`:357-389`）未改：仍只判断 `is_open(ws)`，raw OPEN 可发送，但 `on_open → resubscribe_all` 不会重发 RPC；超时/未开错误语义不变。
- `teardown_socket()` 仍重置全部订阅 `sub_id=None/requested=false`，重连后 `on_open → resubscribe_all` 恰好重发一次。
- `AnkrWatcherClient::push_transport_events`（`prod.rs:331-357`）由宿主 `pump` 消费 transport `Open` 事件，时序与 N1 根因一致；修复不改 transport，只改客户端门控。

### 2.2 正常/边界路径逐项核对

| 路径 | 结果 | 证据 |
|---|---|---|
| start → raw OPEN（未 pump）→ watch/add_subscription | 只登记；首轮 pump `on_open` 恰发 1 次 | 独立 probe P1/P2；committed `open_before_first_pump...`；loopback 慢 RPC wire=1 |
| open 前订阅（raw 连接中） | 不发；open 后 `on_open` 发 1 次 | probe P1 C；committed `subscribe_before_open...` |
| open 处理后订阅 | 发 1 次 | probe P1 D；committed `subscribe_after_on_open...` |
| 同 sub 重复 add（in-flight / ack 后） | waiter join 或缓存返回，不重发 | probe P1；committed `open_before...`（in-flight 重复 add） |
| multi subscription 不同 name/params | 各自恰 1 次，按 name 区分 | probe P1；committed `multiple_subscriptions...`；loopback 单池 |
| 断线 teardown 重置后重连 | 新 socket open 恰重发 1 次；旧 socket 0 重发 | probe P2；committed `reconnect_resubscribes...` |
| 未处理 open 即断连再重连 | 新 socket open 恰 1 次 | probe P3；committed `close_before_open_processed...` |
| `request()` 行为 | raw OPEN 可发 1 次；`on_open` 不重发；未开返回 `wss_not_open`；超时不变 | probe P1 E |
| sub 失败/取消/重试 | 错误不自动重发（`subscribe_errors=1`）；手动重加发 1 次；ack 后 remove 发 `eth_unsubscribe` 1 次；ack 前 remove 拒绝 waiter，迟到 ack 触发 1 次 unsubscribe；重连 1 次 | probe P3 |
| 多次 pump | 幂等（loopback 1s 内多轮 pump 仍 1 次 subscribe/1 ack/1 通知） | Python loopback |
| 直接重复 `on_open` | **不幂等**：重复调用会重置订阅并重发（probe P4 实测 2 帧）；生产 transport 每 socket generation 只发 1 个 Open、事件队列一次性消费，正常路径不可达 → N2 | probe P4；`ws_transport.rs` 每 generation 一次 `WsEvent::Open` |
| 旧 socket Open 注入 / socket 身份 | 正常单 socket 流程安全；若旧 Open 被投递到新 socket（需多次 connect/start 共用客户端）可致新订阅重复（probe P4：新 sub 2 帧）→ N3 | 下节静态分析 + P4 |

### 2.3 跨线程 host pump / socket 切换 / 旧 socket Open 事件评估

- `AnkrWsClient::is_open`（`:286-291`）只查当前 `self.ws_id` 对应 socket 的 `ready_state`，不会把旧 socket 的 OPEN 当作新 socket open。
- 生产适配 `AnkrWsSocketTransport`（`prod.rs:185-193,258-263`）每次 `create_socket` 新建独立 `ThreadedWsTransport`；`teardown_socket` 调用 `remove_all_listeners(id)`，直接 `sockets.remove(pos)` 并 terminate，旧 socket 尚未消费的事件随 slot 丢弃；`ThreadedWsTransport` 内部 `EventQueue::take_for(generation)` 只取当前 generation（`ws_transport.rs:333-344,504-506`），`connect` 清空事件并递增 generation（`:412-416`）。
- 正常宿主生命周期：`start()` 一次 → 单个 socket；close/error/reconnect 均先 `teardown_socket` 再 `connect`，因此旧 socket Open 事件不会在重连后进入客户端处理；`open_processed` 单 bool 在当前单 socket 不变量下工作正确。
- **但结构性防线缺失**：`AnkrWatcherClient::push_transport_events`（`prod.rs:332-337`）忽略事件携带的 socket `id`，`on_open` 签名无 generation/socket 身份；`AnkrWsClient::connect` 无“已连接”保护，`ExternalMarketWatcher::start()` 也无 `if self.started` 守卫。若未来/外部调用在同客户端上重复 `start()`/`connect()` 而不 teardown（或宿主误投递旧 socket Open），旧 Open 可置位新 socket 的 `open_processed`（probe P4 已复现：stale old Open → 新 socket raw OPEN 后 add 先发 1 帧、真实 on_open 再发 1 帧，新 sub 共 2 帧）。当前引擎 `initialize` 只调用一次、重试仅在 degraded 且 watcher 为 None 时重建（`retry_external_market_watcher` start 返回恒 Ok），正常路径不可达 → **非 B，列 N3 加固项**。

---

## 3. 独立 probe（不依赖提交方测试结论）

临时 probe 由 QA 自写、测后删除（不提交）：自定义 `WsTransport`/`Timer`/`Clock` 的替身实现（不复用仓库 `external_support`）+ 独立 Python loopback HTTP/WS 服务器（不依赖仓库 loopback 测试服务器代码）。

### 3.1 纯客户端 Rust probe（5 tests，全部通过）

```bash
CARGO_TARGET_DIR=/private/tmp/qa-watcher-dedupe-target \
  cargo test --manifest-path /private/tmp/qa-watcher-dedupe/rust/Cargo.toml \
  -p richer-collector --test qa_watcher_dedupe_probe --offline -- --nocapture
# test result: ok. 5 passed; 0 failed; 0 ignored
```

| probe | 覆盖 | 结果 |
|---|---|---|
| P1 `open_before_pump_multi_join_and_all_lifecycle_paths` | raw OPEN 未 pump + 多订阅 + 重复 add（open 前/后/ack 后）+ 通知恰一次；open 前订阅；open 后多订阅（含 in-flight 重复 add）；`request()` 未开/raw OPEN/on_open 不重发/响应/超时 | PASS |
| P2 `reconnect_resubscribe_once_and_reset_in_window` | 断线 → teardown/reconnect → **新 socket raw OPEN 先于其 on_open** 时新增订阅不得抢发；on_open 后旧+新订阅各恰一次；旧 socket 帧数不变；ack/通知各一次 | PASS |
| P3 `sub_error_cancel_retry_close_before_open` | subscribe error 不自动重试（1 次 error）/手动重试 1 次；ack 后 remove = 1 次 unsubscribe；ack 前 remove = waiter 拒绝 + 迟到 ack 1 次 unsubscribe；未处理 open 即 close 重连 = 1 次 subscribe | PASS |
| P4 `observed_duplicate_on_open_and_stale_old_open_hazard` | 观测：同一 socket 直接重复 `on_open` 重发（2 帧）；旧 socket Open 注入新 socket：`before_real_on_open=1 after_real_on_open=3`，新增 sub 2 帧（N2/N3 反证） | PASS（观测项） |
| P5 `discovery_source_labels_and_base_report_estimate` | N4 标签矩阵（见 §6）与 `base_report` 失败估值（见 §6） | PASS |

### 3.2 全栈 loopback 慢 RPC probe（Python 独立 HTTP/WS + example 二进制）

- Python 服务器：独立实现 HTTP JSON-RPC（每个响应延迟 250ms，确保 transport raw WS OPEN 早于 `watch()` 的 `add_subscription`）+ WS 握手/帧解析（统计 wire `eth_subscribe`、回 ack、发 1 条 Sync 日志）。命令：

```bash
CARGO_TARGET_DIR=/private/tmp/qa-watcher-dedupe-target \
  cargo build --manifest-path /private/tmp/qa-watcher-dedupe/rust/Cargo.toml \
  -p richer-collector --example external_watcher_smoke --offline
python3 /private/tmp/qa-probes/loopback_probe.py \
  /private/tmp/qa-watcher-dedupe-target/debug/examples/external_watcher_smoke
# ALL CASES PASSED
```

| 场景 | discovery_mode | wire `eth_subscribe` | ack | notifications | stale | price_events | anchor | active_sockets_after_stop | HTTP calls |
|---|---|---|---|---|---|---|---|---|---|
| valid（`--pair PAIR`） | `provided_pair` | **1** | 1 | 1 | 0 | 1 | 2 | 0 | 16 |
| `fallback_mismatch`（`--pair BAD_PAIR`，token0≠TOKEN） | `factory_get_pair` | **1** | 1 | 1 | 0 | 1 | 2 | 0 | 17 |
| `fallback_rpc_error`（`--pair BAD_PAIR`，RPC error） | `factory_get_pair` | **1** | 1 | 1 | 0 | 1 | 2 | 0 | 17 |

- 三个场景均 exit 0、`ok=true`、`pair=PAIR`、无 secret 路径泄漏；订阅帧地址=PAIR、topics=`[[Swap,Sync]]`（单池，无全局 factory/router）。
- **窗口命中反证**：同一 probe 在 tamper T1（去掉 `open_processed` 门控）下输出 `wire eth_subscribe: 2`、`subscribe_acks=2`、`notifications=2`、`price_events=2`，断言失败；证明 250ms 慢 RPC 确实把 raw OPEN 置于首次 pump 之前。

---

## 4. Tamper 反证（逐项恢复；源码用 `git diff` 核对回原位）

| # | tamper | committed 测试结果 | 独立 probe / loopback 结果 | 捕获说明 |
|---|---|---|---|---|
| T1 | 删除 `add_subscription` 的 `&& self.open_processed` | `external_resubscribe_dedupe`：**5 passed / 2 failed**（`open_before_first_pump...`、`close_before_open_processed...`）；`external_watcher_smoke` 全绿 | probe **2 passed / 3 failed**（P1/P2/P3）；loopback **失败**：wire `eth_subscribe=2`、ack=2、notifications=2、price_events=2 | committed + probe + loopback 均捕获；证明 N1 修复必需 |
| T2 | 去掉 `!s.requested` 检查（in-flight 重复 add 也发送） | `external_resubscribe_dedupe`：**6 passed / 1 failed**（`open_before_first_pump...` 第 115 行断言 3 帧≠2） | probe **4 passed / 1 failed**（P1） | committed + probe 捕获 |
| T3 | 重连不重置：删除 `connect` 与 `teardown_socket` 的 `open_processed=false` | `external_resubscribe_dedupe` **7/0 全绿**；`external_watcher_smoke` **7/0 全绿**（**盲区**） | probe **4 passed / 1 failed**（P2：新 socket raw OPEN 后新增 sub 抢发，on_open 重发 → 2 帧） | **committed 不能防 T3**（N1）；独立 probe 捕获 |
| T4 | N4 错误标签：factory 回退分支改标 `provided_pair` | `external_watcher_smoke`：**5 passed / 2 failed**（`invalid_provided_pair_fallback...`、`factory_get_pair_discovery...`） | probe **4 passed / 1 failed**（P5） | committed + probe 捕获 |

- 恢复后复核：`git status` 仅报告文件（提交前）；`ankr_ws_client.rs` sha256 `55e53db6…`、`external_market_watcher.rs` sha256 `dafe1252…` 与 main 一致；复跑 committed 7/7、7/7 + probe 5/5 全绿。

---

## 5. 测试计数、警告与静态扫描

```bash
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/qa-watcher-dedupe-target \
  cargo test --manifest-path /private/tmp/qa-watcher-dedupe/rust/Cargo.toml \
  -p richer-collector -p richer-engine --offline
# 72 result lines：667 passed / 0 failed / 0 ignored（全部 result: ok）
```

| 套件/二进制 | 结果 |
|---|---|
| 总计（collector + engine，含 2 Doc-tests 0 用例） | **72 result lines / 667 passed / 0 failed / 0 ignored** |
| `tests/external_resubscribe_dedupe.rs` | **7 passed / 0 failed / 0 ignored** |
| `tests/external_watcher_smoke.rs` | **7 passed / 0 failed / 0 ignored** |
| `tests/prod_adapters.rs` | **39 passed / 0 failed / 0 ignored** |
| `tests/collector_units.rs` | **30 passed / 0 failed / 0 ignored** |
| `tests/m5_external_watcher_pump.rs` | **4 passed / 0 failed / 0 ignored** |
| `tests/spec_gaps_units.rs`（含 `collector_redline_static_scans`） | 20 passed / 0 failed / 0 ignored；redline 用例 ok |
| `tests/external_watcher_fixture_parity.rs` / `external_ws_client_fixture_parity.rs` / `external_pure_fixture_parity.rs` | 2 / 1 / 5 passed |

```bash
RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-watcher-dedupe-target \
  cargo check --manifest-path /private/tmp/qa-watcher-dedupe/rust/Cargo.toml \
  -p richer-collector -p richer-engine --tests --examples --offline
# CHECK_EXIT=0；WARN_COUNT=0
```

静态红线扫描（改动生产源码新增行 + 3 个被改源码文件全量）：

```bash
git diff -U0 918b6949f 2bc75d544 -- rust/crates/*/src | grep '^+' | grep -v '^+++' | \
  grep -nE 'unwrap\(|expect\(|panic!|unsafe|SystemTime|\.round\(\)' || echo NO_BANNED_IN_ADDED_SRC
# NO_BANNED_IN_ADDED_SRC
grep -nE 'unwrap\(|expect\(|panic!|unsafe|SystemTime|\.round\(\)' \
  rust/crates/richer-collector/src/external_market/ankr_ws_client.rs \
  rust/crates/richer-collector/src/external_market/external_market_watcher.rs \
  rust/crates/richer-collector/src/external_watcher_smoke.rs || echo NO_BANNED_IN_FILES
# NO_BANNED_IN_FILES
```

- 无新 crate、无 `Cargo.toml`/`Cargo.lock` 变更（diff 空）；无真实外网/DB/key；未改 main，未 push。

---

## 6. N4 `discovery_source` 复验

### 6.1 代码审查

- `external_market_watcher.rs:34-37` 定义三常量；`Watch` 新增 `discovery_source: &'static str`（`:255-263`），唯一构造点 `:753-757` 写入。
- `discover_v2_pair`（`:492-575`）返回 `(pair, quote, source)`：
  - `dexPool` 读取成功且 `token0/token1` 含目标 token、quote 校验通过 → `DISCOVERY_PROVIDED_PAIR`（`:528`）；
  - `dexPool` 读取失败被吞掉（`:531-533`）或 token 不在池中（`:516` 不成立）→ 继续 `factory.getPair` 路径，返回 `DISCOVERY_FACTORY_GET_PAIR`（`:550-554`/`:566-570`）；
  - `dexPool` 读取成功但 quote 不匹配 → 仍返回 `QUOTE_MISMATCH`（不静默回退），语义未变；
  - `discovery_override` → `DISCOVERY_OVERRIDE`（`:690-693`；Empty 亦然但随后 `NO_PAIR` 失败，不产出 Watch）。
- 发现逻辑（顺序、回退条件、错误码）本身未改，仅多返回来源标签。
- `external_watcher_smoke.rs:1600` 成功路径 `discovery_mode` 改读 `watch.discovery_source.to_string()`（旧逻辑 `pair_req.is_some()` 仅在失败路径 `base_report` 残留）。

### 6.2 独立验证结果

| 场景 | 输入 | 实测 `discovery_source`/`discovery_mode` |
|---|---|---|
| provided_pair 正常 | `pair=PAIR`, `token0=TOKEN, token1=WBNB, quote=WBNB` | `provided_pair`（probe P5 + loopback valid） |
| provided_pair token 不匹配回退 | `pair=BAD_PAIR`, token0=OTHER | `factory_get_pair`，pair=PAIR（probe P5 + loopback fallback_mismatch） |
| provided_pair 读失败回退 | `pair=BAD_PAIR`, RPC error | `factory_get_pair`，pair=PAIR（probe P5 + loopback fallback_rpc_error） |
| factory-only 发现 | 无 pair | `factory_get_pair`（probe P5 + committed `factory_get_pair_discovery...`） |
| override Return | 测试 seam | `override`（probe P5） |
| override Empty / Error | 测试 seam | `NO_PAIR` / 自定义错误（probe P5） |
| dexPool 池不含 TOKEN 且 factory 池同样不含 | `token0=OTHER` | `PAIR_MISMATCH`（probe P5） |
| dexPool 含 TOKEN 但 quote 不匹配 | `token1=OTHER, quote=WBNB` | `QUOTE_MISMATCH`（probe P5，无回退） |

- **测试有效性**：committed `invalid_provided_pair_fallback_is_labelled_factory_get_pair` + `factory_get_pair_discovery_subscribes_to_pool_only` 捕获 T4（2 failed）；独立 probe P5 与 loopback 三场景同样捕获。
- **残余 N4（base_report）**：`base_report`（`external_watcher_smoke.rs:1157-1197`）对所有失败路径（invalid address/invalid URL/构建失败/watch_failed）仍按请求 `pair.is_some()` 预估 `provided_pair`/`factory_get_pair`。不仅限“发现前”失败：若 `dexPool` 校验失败回退成功后发现/校验后续再失败（如 `PAIR_MISMATCH`/`QUOTE_MISMATCH` 或锚定失败），失败报告仍显示 `provided_pair` 估算而非实际回退来源。probe P5 已锁定该观测（invalid address + pair → `provided_pair`；无 pair → `factory_get_pair`）。文档未宣称失败报告为精确来源；属诚实残余。

---

## 7. N3/N12 文档复验

### 7.1 变更与措辞核对

| 文件 | 变更 | 核对 |
|---|---|---|
| `docs/rust-migration/README.md` | M4 附录标题改「182 已执行（范围限定）」；新增 182 结果/N1 修复/N4/N3·N12 三条；「零文件写入」改为「无持久化产物文件写入（生产 `CurlRpc`→`SafeCurlTransport` 每次 HTTP JSON-RPC 写瞬时 0600 `curl -K` 配置，RAII 删除；工具本身不写文件）」 | 与 evidence（A `factory_get_pair` 8 logs / 2 price events / 2 唯一买〔`unique swaps = 2 buys`〕；B `provided_pair` 34 logs / 9 price events / 17 raw swaps；raw 含 N1 重复）一致；`CurlRpc` 实际实现 `richer-supabase/src/curl_transport.rs:134-166` `create_new`+`0o600`+`Drop` 删除，措辞成立；未标 Gate 4 |
| `docs/rust-migration/specs/richer-collector/external-market.md` | r9「初始 5 用例」「已执行（范围限定）」+「无持久化产物文件写入」；r10 N1/N4 修复注记 | r10 与代码逐项一致（条件、重置点、三标签、回归测试名）；只改附录注记，正文/`divergence.json` 未动；未标 Gate 4 |
| `docs/rust-migration/gates/m4-182-external-watcher-smoke-report.md` | §0/§2「无持久化产物文件写入」；§5 追加 N1 后续修复注记 | 注记声明不改变 182 实测数据（`subscribe_acks=2`/`stale_logs=4·16` 等保持）；结论仍「不构成 M4 Gate 4 完成，不标 Gate 4 通过」 |
| `qa-m4-external-watcher-smoke-verification.md` | **未改**（diff 空） | 符合「未改 QA 报告原文」 |

- N3 词面搜索：README/spec/182 报告中「零文件写入/无文件写入/零写文件」已清除（旧 QA 报告原文与其它 M3 报告中的历史措辞不在本提交范围）。
- N12 目标行（旧 README:345「182 实测未执行」、spec:1370 r9「未执行」）已改为已执行；**残余 N6**：`README.md:14` 顶部 M4 状态行、`:336` 底部 M4 汇总、`ledger.json` 多处备注仍写「外盘 watcher 真实 smoke」缺失（与本次 M4 附录/182 报告矛盾，且 `N3/N4/N8 fix 独立 QA 复验在途` 指 ANKR 另一线）；本提交未更新这些摘要/ledger。属非阻断文档残余。
- 未影响 M3 tools specSha：见 §1；未触碰原 QA 报告；未新增 Gate 4 声明。

---

## 8. 发现（B / N）

**B = 0**（N1/N4/N3/N12 目标均达成；无阻断项）。

| 编号 | 类别 | 描述 | 处置/影响 |
|---|---|---|---|
| N1 | 测试覆盖盲区 | 去掉 `connect`/`teardown_socket` 两处 `open_processed=false`（tamper T3）时，committed `external_resubscribe_dedupe` 7/7 与 `external_watcher_smoke` 7/7 仍全绿；现有用例未覆盖「重连后新 socket raw OPEN 先于 on_open 时新增订阅」窗口。独立 probe P2 捕获 | 非阻断（修复代码正确）；建议补 committed 用例（新 socket raw OPEN → add_sub 0 帧 → on_open 后恰 1 帧），锁死重连重置语义 |
| N2 | 残余行为 | 直接重复调用 `on_open` 不幂等：清 `sub_id/requested` 并重发全部订阅（probe P4 实测 2 帧）；`AnkrWsClient` 无 socket generation 校验，与 JS `_onOpen` 结构一致。生产 transport 每 socket generation 只 emit 1 个 Open，宿主 pump 一次性消费；正常路径不可达 | 非阻断；建议后续在 `on_open` 增加幂等/当前 socket 生成号守卫（防未来宿主重复派发） |
| N3 | 结构加固 | `push_transport_events` 忽略事件 socket id；`on_open` 无 socket id/identity；`AnkrWsSocketTransport::drain_events` 遍历全部 slot；`ExternalMarketWatcher::start()` / `AnkrWsClient::connect()` 无重复启动守卫。当前正常单 socket 流程由 teardown 移除旧 slot + `ThreadedWsTransport` generation 过滤 + `is_open` 当前 `ws_id` 保证安全；但若重复 `start()`/`connect()` 或宿主投递旧 Open，旧 Open 可置位新 socket `open_processed`，使新订阅重复（probe P4：stale old Open → before=1 / after=3，新 sub 2 帧） | 非阻断（当前引擎 initialize 一次、重试仅 watcher=None 重建）；列为 Rust live 切流前加固建议 |
| N4 | 失败报告口径 | `base_report` 对所有失败路径按请求 pair 是否存在填 `discovery_mode` 估算；若 dexPool 回退成功后后续失败，失败报告仍可能标 `provided_pair` 而非 `factory_get_pair`（probe P5 锁定 early estimate）；仅成功 Watch 用实际 `discovery_source` | 非阻断；文档未称失败报告精确；如需可后续让 `watch()` 错误携带来源或在发现后回写 |
| N5 | 既有行为 | `request()` 仍可在 raw OPEN（`open_processed=false`）时发送，且不会被 `on_open` 重发；未开返回 `wss_not_open`；行为与修复前一致（probe P1 验证） | 预期保留（N1 只约束订阅去重）；非缺陷 |
| N6 | 文档残余 | README 顶部 M4 状态行/底部 M4 汇总与 `ledger.json` 仍留旧「外盘 watcher 真实 smoke」缺失表述；本提交只更新 M4 附录/r9/r10/182 报告 | 非阻断；建议后续同步摘要/ledger（不改变本次 N12 目标行闭合结论） |
| N7 | 既有边缘（非本次引入） | `send_subscribe` 在 `send_frame` 前即置 `requested=true` 并插入 pending；若 `on_open` 处理时 transport 已因竞态关闭（`is_open` false），帧被静默丢弃但 pending/waiter 暂存，依赖 teardown/reconnect 的 `reject_all_pending` 清理（正常 close 事件到达即清理） | 非阻断、非本次引入；记录供后续观察 |
| N8 | 证据/范围残余 | 182 实测未由 QA 重跑（沿用提交方 report/evidence）；原 QA N13「evidence 缺 raw 样本/重复计数」未变；JS↔Rust 可观察语义结论为静态/前版分析，未重新跑 JS；未做真实引擎/DB/shadow/多池/长时重连 | 范围限定；不构成 Gate 4 |

---

## 9. 残余与诚实边界

- 本地验证只覆盖 collector/engine 两 crate 的测试与独立 probe；未跑全 workspace（无新 crate/Cargo 变更；改动仅 richer-collector）。
- loopback 仅 `ws://127.0.0.1` + 本地 curl HTTP；未访问真实 ANKR/DNS/外网/DB/key；182 结果完全引用既有归档 report/evidence（A 8 logs/2 price/2 唯一买；B 34 logs/9 price/17 swaps），QA 未独立重跑 182。
- `request()` 在 open 前发送语义、`base_report` 失败估值、直接重复 `on_open`、旧 socket Open 注入/重复 start 防御缺失均如实列 N；未发现可正常触发的阻断竞态。
- 未标 Gate 4、未改 `divergence.json`。

---

## 10. 清理状态

- 临时 `rust/crates/richer-collector/tests/qa_watcher_dedupe_probe.rs` 已删除（未进 commit）。
- `CARGO_TARGET_DIR=/private/tmp/qa-watcher-dedupe-target`、测试/检查/tamper 日志、独立 probe 脚本与临时配置（`/private/tmp/qa-probes/`）测后已清理。
- 工作树仅保留报告文件提交于分支 `qa/m4-watcher-resubscribe-dedupe`（基于最新 main `80f60b318`）；未改 main、未 push。
- 源码恢复核对：`git status` 干净（除本报告）；`ankr_ws_client.rs` / `external_market_watcher.rs` 与 main 一致。

---

## 11. 结论

**PASS（范围限定：N1/N11 重复 `eth_subscribe` 修复、N4 `discovery_source`、N3/N12 文档复验；B = 0，N = 8；不构成 M4 Gate 4 完成或 Gate 审批）**

- N1 修复在客户端层正确闭合 Rust 独有「raw OPEN 先于首次 pump」窗口：正常路径/首轮/重连/多订阅/重复 add/request 均符合预期，独立纯客户端 probe 5/5 与全栈慢 RPC loopback 3 场景（wire `eth_subscribe=1`）均通过；tamper T1/T2/T4 被 committed+probe 捕获；T3 暴露 committed 测试盲区但独立 probe 捕获。
- N4 标签与 N3/N12 目标文档均达成；残余均为非阻断 N（含重连回归用例缺口、on_open 非幂等/无 socket 身份加固、base_report 失败估值、README 顶部/ledger 旧摘要、182 未重跑与 N13）。
