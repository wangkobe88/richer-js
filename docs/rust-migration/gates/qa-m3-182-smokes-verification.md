# QA 独立验证报告：M3 真实 182 冒烟交付（GMGN 只读烟测 + 只读 4 工具冒烟 + 写库工具 dry-run 冒烟）

- **验证人**：rm-qa（独立验证，不依赖提交方自测结论）
- **日期**：2026-12-25
- **验证对象（三份交付）**：
  1. **GMGN 只读烟测**：main 合并提交 `128802318402031f415e47a6e5995256c4caa3d1`（双父 `a9ebc2460` + `b5d1110f6`；`b5d1110f6` 父 `006ca1769d99a93f1ad8bd39e1b08b26c9b2ea5c`；`006ca1769` 父 `75de9e10ca6499713eecc5d2e59b119b8fa5b7e4`）——代码 `006ca1769`（`feat/m3-gmgn-readonly-smoke`）+ 报告/证据 `b5d1110f6`（`m3-182-gmgn-readonly-smoke-report.md` + evidence）。
  2. **182 只读 4 工具冒烟**：`0ba2bd742659a8210f44b36098a0240d7503f21c`（双父 `82bee22606e4671242b539c7d153119acac27609` + `4aa3fee5ae0aba70e42d3fe33e60048b665e2a6e`）——报告 `m3-182-readonly-smoke-report.md` + evidence（**交付时无独立 QA**）。
  3. **182 写库工具 dry-run 冒烟**：`75de9e10ca6499713eecc5d2e59b119b8fa5b7e4`（双父 `b3233c130` + `c84eb1f2bce608ddb8161d28a468487b0f838459`）——报告 `m3-182-dryrun-smoke-report.md` + evidence（**交付时无独立 QA**）。
- **快照基线**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m3-smokes 128802318`；验证全程锚定 `128802318402031f415e47a6e5995256c4caa3d1`。**未改 main、未 push、未碰 Desktop 仓库、未修改被测代码**（tamper 后逐项 `git checkout --` 还原，`git status --porcelain` 仅剩临时未跟踪 `config/strategy-packs/`，测后删除）。
- **零真实外网 / 零真实 182/DB 重跑**：全程本地离线审阅/测试/loopback probe；cargo 全部 `--offline`；**未重跑 182 真实网络/DB**（三份交付的 182 远程执行事实按离线证据审计 + 内部一致性核对处理，无法本地复核项如实记为 N）；未打印任何真实 secret。
- **环境**：macOS 15.1.1（Darwin 24.1.0 arm64）；`rustc 1.100.1 (20ddd0171 2026-11-25)`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；Node v23.4.0；Python 3.12.7；curl 8.9.1。主仓 main 在验证期间被并行会话推进至 `0c2c85fa7`（仅 M6 QA 文档），本验证快照固定 `128802318` 未改。
- **范围限定**：本报告只验证「GMGN 只读烟测工具/测试 + 三份 182 冒烟报告/证据审计（远程未独立重跑）」；**不构成 Gate 3 完成，不构成 M3 全部验收**。

---

## 0. 结论摘要

**结论：PASS（范围限定：GMGN 只读烟测工具/测试 + 三份 182 冒烟证据审计；B = 0，N = 12）**

GMGN 只读工具（`gmgn_readonly_smoke` 模块/example/9 tests）只新增 4 个文件 + `lib.rs` 一行模块声明（0 新 crate / 0 Cargo 改动 / 0 生产 CLI 行为变更）；仅显式 `--wallet` + 有效 key 才发起 1 次 `GET /v1/user/wallet_stats`，缺 key/空 key/非法参数/`--help` 均 fail-loud 且零 HTTP；复用生产 `GmgnClient` + `CurlGmgnTransport`（safe `curl -K` 0600、`X-APIKEY`、GET-only、429 重试语义、脱敏）；零 DB/订单/持久文件写入（存在生产传输固有的临时 0600 curl 配置，RAII 删除，见 N3）。本地独立复现：`cargo test -p richer-cli --offline` **32 result 行 / 281 passed / 0 failed / 0 ignored**（新测试 `gmgn_readonly_smoke` **9/9**）；`RUSTFLAGS="-D warnings" cargo check -p richer-cli --tests --examples --offline` **exit 0 / 0 warnings**；独立 loopback probe **47/47**；tamper 反证 **3/4 被 committed 测试捕获**（T4 模拟文件写未被捕获 = 测试盲区 N4）。三份 182 报告/证据逐字段内部一致（sha/计数/字段值/算术/泄漏检查/诚实边界），S1（`case-sync --list` 先发 sweep PATCH）经 JS/Rust 源码 + 独立 loopback probe 证实准确；本地 Rust `strategy deploy` dry-run 复现出与 dryrun 证据**逐字节同 sha**（66 行 / 9054 B / `2a2da9d9…a6987`）。

| # | 验证项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | GMGN 代码改动范围 / 生产影响 | **PASS** | `git diff 75de9e10c 006ca1769 --stat` 仅 4 文件（模块 1028 行 / example 40 行 / tests 743 行 / `lib.rs` +1 行 `pub mod gmgn_readonly_smoke;`）；`git diff a9ebc2460 128802318 -- '*Cargo.toml' rust/Cargo.lock` 空；生产 CLI 分发未接线 |
| 2 | GMGN 只读工具入口 / 零副作用 | **PASS（附 N3）** | 代码只依赖 `gmgn_client`/`tools_json`/纯工具，无 DB/订单/持久文件；缺 key/空 key/`--help`/10 组非法参数 exit 0/1/2 且零 HTTP（独立 probe + 测试）；生产 `CurlGmgnTransport` 固有临时 0600 `curl -K` 配置 RAII 删除（probe 确认无残留） |
| 3 | 请求形状 / 429 语义 / 脱敏 | **PASS** | `GET /v1/user/wallet_stats?chain=bsc&wallet_address=…&period=30d&timestamp=<floor s>&client_id=<uuidv4>` 键序精确；仅 `X-APIKEY`；timeout 缺省 15000、范围 1..=120000；429 同 URL/同 header 重试等待→成功 attempts=2；401/403/503/非 JSON/`null`/code≠0/传输错分类与 `[REDACTED]`；body 不回显、未知字段只出键名；wallet/base host 脱敏；probe 47/47 验证 |
| 4 | 本地测试 / 警告 / `node --check` | **PASS** | `cargo test -p richer-cli --offline`：**32 result 行 / 281 passed / 0 failed / 0 ignored**（exit 0；新测试 9/9，无 `#[ignore]`、无真实外网）；`-D warnings` check exit 0 / 0 warnings；11 个相关 JS 文件 `node --check` 全 OK |
| 5 | 独立 probe / tamper | **PASS（附 N4）** | 独立 Python loopback probe 对 example 二进制 **47/47**（help/缺 key/空 key/非法参数/成功/401/403/429 重试/429 不重试/code≠0/非 JSON/cwd/rj/临时配置零残留）；tamper T1 去脱敏/T2 缺 key 不 fail/T3 请求参数错均被捕获（1/1/2 failed）；T4 模拟文件写未被捕获（测试盲区，真实代码无写副作用） |
| 6 | GMGN 报告 + evidence 一致性 | **PASS（附 N1/N2/N3）** | evidence JSON 字段与报告逐项一致（HTTP 200/code=0/attempts=1/293.45ms/query 键序/data 14 键/pnl_stat 8 键/buy 6204/sell 8682/token_num 2000/winrate 0.395821…/tags 8/无 key 泄漏/JS 对照 equalFields 全 true）；`walletSource` index 0 本地核对成立；规格 §9B 形状差异如实 N 记录；发现问题：报告命令块含完整公开钱包地址与「仅显示脱敏」声明矛盾（N1）、`common` 键数 25 vs 24（N2）、「零文件写入」绝对措辞（N3） |
| 7 | 只读 4 工具报告 + evidence 一致性 | **PASS（附 N7）** | 4 工具命令/退出码/消息/计数/解析规则与 JS 源码逐项对上（exp-types 退出码 2/4/8 与文案、scan 4 findings 模板/exit1/`DIV-M3-TOOLS-002` 已登记、noconv 1000/页分页与输出形状、migrate 头尾行）；12 个期望类型 ID 全在 JS 注册表且 `PT333`；三组 noconv sha 与 migrate 119 行 sha 报告/evidence 一致；`0.0868 B` 净额与 dryrun B3 交叉一致；182 远程值不可本地复核（N8） |
| 8 | dry-run 5 工具报告 + evidence 一致性 | **PASS（附 N6）** | 10 个用例归一化 sha 在报告与 evidence 全匹配；零写 guard 全部在目标提交代码中复核（clone 658/694、exp-cleanup 947/953、migrate 317-326、deploy 795-799、btc 639-643）；deploy dry-run 本地复现 sha `2a2da9d9…a6987` 逐字节一致；前后摘要/外部并行行反证自洽；无 `--commit`；S1 经源码 + loopback probe 证实（见 §4.3） |
| 9 | S1（`case-sync --list` sweep PATCH）准确性 | **PASS（发现属实）** | JS `CaseCollectionService._ensureSweep`（`.update({sync_state:'failed',sync_error:'…'}).eq('sync_state','syncing').lt('sync_started_at',bootAt)`）被 `list()` 调用；Rust `CaseCollectionService::list→ensure_sweep→repo.update(UpdateSpec)`；`ProdCaseCollectionRepo::update` 发 `PATCH`；独立 loopback probe 实抓 `case-sync --list` 首请求为 `PATCH /rest/v1/case_collection_tokens?sync_state=eq.syncing&sync_started_at=lt.…`（body 含 failed/错误文案） |
| 10 | 诚实边界 / 不宣称 Gate 3 | **PASS** | 三份报告/evidence 均明确不构成 Gate 3、未测真实写库/`--commit`/`--fetch-miss`/真实 401/403/429/网络错/代理/DNS；本报告同口径 |

---

## 1. 环境、快照与提交结构

```text
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m3-smokes 128802318
# HEAD is now at 128802318 feat(rust-cli): M3 182 real GMGN HTTP read-only smoke (...)
git -C /private/tmp/qa-m3-smokes rev-parse HEAD
# 128802318402031f415e47a6e5995256c4caa3d1
```

- `128802318` 双父：`a9ebc2460`（main）+ `b5d1110f6`（GMGN 报告/证据；父 `006ca1769` 代码提交；`006ca1769` 父 `75de9e10c`）。
- `git diff b5d1110f6 128802318 -- docs/.../m3-182-gmgn-readonly-smoke-{report.md,evidence.json}` 为空（合并未改报告/证据）。
- 交付报告提交归属：GMGN `b5d1110f6`（代码 `006ca1769`）；只读 4 工具 `4aa3fee5a`（合入 `0ba2bd742`，目标提交 `82bee2260`）；dry-run `c84eb1f2b`（合入 `75de9e10c`，目标提交 `51d1db6ef`）。
- 三份报告声称的 182 主树 HEAD `3edb9f6e3e429f99110aa59a64023a8adfe56c6f` 在本仓历史中存在（`chore(daily): sybil 簇名单例行更新…`）；182 远程树未触碰（远程事实记 N8）。
- 测试前置：隔离 worktree 缺未跟踪 `config/strategy-packs/trading-standard-v1.json`（既有 `tools_cli7` 前提），本地只读复制自 `/Users/nobody1/Codes/richer-js/config/strategy-packs/trading-standard-v1.json`（181,848 B，sha256 `d7e58d8d5b6b43baebfce6a977869a3e82c61548722c9974b79db81d6b6c963d`；description 含 v184→v185，definition buyLegs 22 / sellLegs 40，modules `pointType:v1 cheatCheck:v2 factorCheck:v1 actFrontGate:v2 buyPointCheck:v2`），测试/tamper 后删除、未提交。

---

## 2. GMGN 只读烟测代码/测试审计（`006ca1769`）

### 2.1 改动范围与生产影响

`git diff 75de9e10c 006ca1769 --stat`：仅 4 文件新增/1 行：

```
rust/crates/richer-cli/examples/gmgn_readonly_smoke.rs     |   40 +
rust/crates/richer-cli/src/gmgn_readonly_smoke.rs          | 1028 +
rust/crates/richer-cli/src/lib.rs                          |    1 +   (pub mod gmgn_readonly_smoke;)
rust/crates/richer-cli/tests/gmgn_readonly_smoke.rs        |  743 +
```

- 无 `Cargo.toml`/`Cargo.lock` 变更、无新增 crate；`gmgn_client.rs`/`gmgn_wallet_profiles.rs`/`gmgn_token_forensics.rs`/`main.rs`/`bin/richer.rs` 零改动（生产 CLI 行为零变更；example 为独立诊断入口）。
- 静态纪律扫描（新生产源 + example）：`unwrap(` / `expect(` / `panic!` / `unsafe` / `SystemTime` / `.round(` **0 命中**（example 也无墙钟/panic；生产仅用 `std::time::Instant` 计时）。`gmgn_client.rs` 内 `SystemUuid` 的 `SystemTime::now()`/`unwrap_or(0)` 为既有代码（非本次引入，未改）。

### 2.2 入口与安全语义（读码结论）

- **仅显式参数 + 有效 key 才发真实请求**：`parse_smoke_args` 要求 `--wallet`（EVM 0x+40hex）；`--help` exit0、参数错误 exit2 在构造 transport 前返回；`run_smoke_cli_with` 在 key 缺失/空时返回 exit1 `Error: GMGN_API_KEY 缺失（config/.env）`，`make_transport` 不被调用、零 HTTP/零 curl；explicit key 来自 `resolve_gmgn_api_key`（进程 env 优先，回落 `RJ_ROOT/config/.env` 或 cwd `config/.env`，共享 `richer_core::dotenv` 解析）。
- **请求复用生产链路**：直接构造 `GmgnClient::new(base_url, key, timeout_ms, RecordingGmgnTransport<CurlGmgnTransport>, SystemClock, RealSleeper, SystemUuid)` 并调 `get_wallet_stats(chain, wallet, period)`：
  - URL `GET {base}/v1/user/wallet_stats?chain=..&wallet_address=..&period=..&timestamp=..&client_id=..`（`floor(now_ms/1000)` 一次、uuid 一次、重试复用同 URL；`form_encode` 编码）；
  - headers 仅 `X-APIKEY`；`timeout_ms` 缺省 15000（`--timeout-ms` 1..=120000，生产 build 工具 8000 / forensics 15000 对照见 §2.4）；`period` 缺省 `30d`（`--period 7d|30d` 可选；`chain` 仅 `bsc`）。
  - 生产 `CurlGmgnTransport`：`-sS --noproxy * -m ceil(ms/1000) -K <0600 temp> -i -X GET`，无 `-L`，临时配置 RAII Drop 删除；429 且 `x-ratelimit-reset` 在窗口内时 sleep 后重试一次（`MAX_ATTEMPTS_NORMAL_AUTH=2`）；错误经 `redact_error` 脱敏。
- **记录器只记脱敏形状**：`RecordingGmgnTransport` 记录 method/path/query 键序（含解码后的键值与 `timestamp`/`client_id` 形状）/header 名/是否 `X-APIKEY`/key 是否误入 URL/timeout/status/耗时；不存 header 值；`TransportCall` 的 `Debug` 不打印 body；`RequestLog` 的 `query_pairs` 不进入输出（仅布尔匹配与 timestamp/client_id 形状）。
- **报告脱敏**：`summarize_response_body` 只出 JSON 形状（top-level/data/nested keys，未知字段值不输出）、`code` 状态与 9 个标量路径 + `common.created_at`/`fund_from_address_masked`/`tags`（每项 cap 40/20 项）；所有字符串经 `safe_text`（`redact_secret_text`+截断）；wallet 经 `mask_address`（`0x12345678…cdef`）；base URL 仅出 host（剥离 userinfo/path）；构建报告后再 `scrub_json_value` 整段 scrub；CLI stdout 序列化后再 `redact_secret_text` 一次。
- **零 DB / 零订单 / 零持久文件**：模块 imports 仅 `gmgn_client`/`tools_json::parse_ordered`/`richer_analysis::jsutil::prop`/`richer_core::Clock`/`richer_strategy::JsVal`/`serde_json`；无 DB/网关/文件写调用。**注**：生产 `CurlGmgnTransport` 按设计写一个 `0600` 临时 `curl -K` 配置文件（`<temp>/richer-curl-<pid>-<seq>-<attempt>.conf`）并在 RAII Drop 删除——「零文件写入」应理解为无持久文件（N3）。

### 2.3 测试（9 项，零外部网络）

`tests/gmgn_readonly_smoke.rs`：9 个 `#[test]`，无 `#[ignore]`；测试仅用脚本化 transport + `127.0.0.1` FakePostgrest loopback（`https://openapi.gmgn.ai` 字串仅作字符串/脚本化 transport 输入，不发真实外网）：

1. `request_shape_and_success_summary_with_recorded_transport`
2. `summarize_response_handles_shapes_and_redacts_echoed_secret`
3. `helper_masking_validation_and_base_host`
4. `rate_limit_retry_semantics_preserved_across_attempts`
5. `error_classification_and_redaction_on_failures`
6. `loopback_curl_transport_success_shape_and_no_secret_leak`
7. `loopback_curl_transport_auth_error_redacts_echoed_key`
8. `cli_help_missing_key_and_argument_errors_make_zero_http`
9. `cli_loopback_json_and_human_outputs_succeed`

### 2.4 报告声明的周期/超时口径核对（JS/生产侧）

- JS `GMGNPortfolioAPI.getWalletStats(chain, wallets, period = '7d')`（`src/core/gmgn-api/portfolio-api.js:83`）方法缺省 `7d`；生产 `build-gmgn-wallet-profiles.cjs` `PERIOD = arg('period','30d')`、`timeout: 8000`；`gmgn-token-forensics.cjs` 硬编码 `getWalletStats('bsc', w, '30d')`、`timeout: 15000`；Rust `gmgn_wallet_profiles` 缺省 `30d` / timeout 8000、`gmgn_token_forensics` 硬编码 `30d` / 15000。报告「缺省 period=30d 与两个生产 GMGN 工具一致；JS 方法缺省 7d」**属实**。

---

## 3. 本地测试 / 警告 / 静态检查（独立复跑）

### 3.1 全 crate 测试

```bash
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/qa-m3-smokes-target \
  cargo test --manifest-path /private/tmp/qa-m3-smokes/rust/Cargo.toml -p richer-cli --offline
```

结果：**32 result 行、281 passed / 0 failed / 0 ignored，exit 0**（与 GMGN 报告 `281 passed/0 failed/0 ignored` 一致）：

```text
Running tests/gmgn_readonly_smoke.rs
running 9 tests
test helper_masking_validation_and_base_host ... ok
test cli_help_missing_key_and_argument_errors_make_zero_http ... ok
test request_shape_and_success_summary_with_recorded_transport ... ok
test rate_limit_retry_semantics_preserved_across_attempts ... ok
test summarize_response_handles_shapes_and_redacts_echoed_secret ... ok
test error_classification_and_redaction_on_failures ... ok
test loopback_curl_transport_success_shape_and_no_secret_leak ... ok
test loopback_curl_transport_auth_error_redacts_echoed_key ... ok
test cli_loopback_json_and_human_outputs_succeed ... ok
test result: ok. 9 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.03s
```

### 3.2 警告检查

```bash
RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-m3-smokes-target \
  cargo check --manifest-path /private/tmp/qa-m3-smokes/rust/Cargo.toml -p richer-cli --tests --examples --offline
```

结果：**exit 0，`warning` 行 0 条**（`Finished dev profile ... in 10.67s`；日志确认重编译/检查 16 个 crate 含 `richer-cli`）。

### 3.3 相关 JS 语法检查

`node --check` 11/11 OK：`scripts/{deploy-trading-strategy,scan-unknown-factor-conditions,tmp-noconv-tokens,tmp-noconv-exptypes,migrate-sell-debounce-legs,backtest-token-case,clone-experiment,exp-cleanup,sync-case-collection}.cjs`、`src/web/services/CaseCollectionService.js`、`src/core/gmgn-api/portfolio-api.js`。（本地无 `node_modules`，未本地重跑 JS 对照脚本；`deploy` JS 因缺 `axios` 无法本地干跑——远程 JS 对照记 N8。）

---

## 4. 独立 probe 与 tamper 反证

### 4.1 Loopback fake GMGN probe（47/47 PASS）

自写 `/private/tmp/qa-m3-smokes-probe/probe.py`（独立脚本，不复用交付测试）启动 `127.0.0.1` Python HTTP server，驱动本地 debug `examples/gmgn_readonly_smoke`：
哨兵 key `QA-SENTINEL-GMGN-KEY-DO-NOT-PRINT-9f2c`；`RJ_ROOT`/cwd 均为空临时目录（无 `config/.env`）。结果 **47 passed / 0 failed**：

- `--help`：exit 0、0 请求、输出含用法且无 key。
- 缺 key / 空 key：exit 1、stderr 精确 `Error: GMGN_API_KEY 缺失（config/.env）`、stdout 空、0 请求。
- 10 组非法参数（无参/未知 flag/`--wallet` 缺值/`0x123`/`--period 90d`/`--chain sol`/`timeout 0`/`120001`/`abc`/`--wallet --wallet`）：全部 exit 2、0 请求、stdout 空。
- 成功（`--json` + `--period 30d --timeout-ms 9000`）：exit 0；服务器实收 `GET /v1/user/wallet_stats`；query 键序 `chain, wallet_address, period, timestamp, client_id`；`chain=bsc`、wallet 精确、`period=30d`、`timestamp` 10 位整数秒、`client_id` UUID v4 形状；自定义 header 仅 `x-apikey: <哨兵>`；无 body；报告 `ok=true/timeout_ms=9000/http.attempts=1/status=200`、`data_top_keys`/`nested_object_keys`/`data_summary` 值精确、`tags` 内回显 key → `echo-[REDACTED]`、未知字段名 `secret-name-not-summarized` 与 `native_balance` 值不出现、output 无 key；`wallet_masked=0x111111…1111`、`base_host=127.0.0.1`。
- 人类模式：exit 0、含 `ok: true`、`wallet_masked: 0x111111…1111`、无 key。
- 401 JSON 回显 key：exit 1、单次请求、`auth_error`/`http_status=401`/message 含 `[REDACTED]`、无 key。
- 403 HTML 回显 key：exit 1、`auth_error`/`http_status=403`/`non-JSON`、`json_parse_ok=false`、无 key/`forbidden`。
- 429 + `x-ratelimit-reset=now+1` → 同一 URL/同 header 重试 1 次成功：attempts=2、statuses `[429,200]`、elapsed ≥ 900ms、无 key（实测等待行为）。
- 429 reset=now+60 → 不重试：exit 1、attempts=1、`rate_limited`、`[REDACTED]`。
- HTTP 200 `code=7` → `api_error`/`code=7`/exit 1；非 JSON 200 → `non_json_response`/exit 1、无回显 body/key。
- 零文件副作用：cwd/RJ_ROOT 运行前后目录一致；系统临时目录 `richer-curl-*.conf` 前后集合一致（无残留）。

### 4.2 Tamper 反证（在 worktree 逐项临时改码 → 跑 `--test gmgn_readonly_smoke` → `git checkout --` 还原）

| # | 篡改 | 结果 | 捕获测试 |
|---|---|---|---|
| T1 | 禁用模块内脱敏（`safe_text` 不 redact + `scrub_json_value` 立即 return） | **捕获**：8 passed / 1 failed | `summarize_response_handles_shapes_and_redacts_echoed_secret`（注：错误路径仍被生产 `GmgnClient::redact_error` 先脱敏，故仅响应摘要测试失败=纵深防御） |
| T2 | 缺/空 key 不再 fail-loud（直接继续构造 client） | **捕获**：8 passed / 1 failed | `cli_help_missing_key_and_argument_errors_make_zero_http` |
| T3 | 请求参数错（`run_wallet_stats_smoke` 固定传 `"7d"` 代替入参 period） | **捕获**：7 passed / 2 failed | `request_shape_and_success_summary_with_recorded_transport`、`loopback_curl_transport_success_shape_and_no_secret_leak` |
| T4 | 写文件模拟（`run_smoke_cli_with` 中 `std::fs::write("/private/tmp/qa-m3-smokes-probe/tamper-marker.txt", ...)`） | **未捕获**：9 passed / 0 failed（marker 文件实际生成） | 无——**测试盲区 N4**（真实代码无文件写；独立 probe 已验零残留） |

另注：CLI loopback 测试未断言 `period_matches`（T3 时未失败），但单元/loopback transport 测试已捕获；T4 说明 committed tests 未做文件系统副作用断言（与 182 报告「零文件写入」声明之间现由独立 probe 补证）。

### 4.3 S1 静态 + 动态确认（`case-sync --list` 不是零写）

- **JS**：`src/web/services/CaseCollectionService.js:164-172` `_ensureSweep()` 发 `.from('case_collection_tokens').update({sync_state:'failed',sync_error:'web-server 重启中断（可重试）'}).eq('sync_state','syncing').lt('sync_started_at', this._bootAt)`；`list()` line 183-184 先 `await this._ensureSweep()`；`scripts/sync-case-collection.cjs:34-35` `--list` 调 `svc.list()`。
- **Rust**：`rust/crates/richer-analysis/src/case_collection/service.rs:160-173` `ensure_sweep` 调 `repo.update(&UpdateSpec::new("case_collection_tokens", values, filters))`（values `sync_state=failed`/`sync_error=SWEEP_ERROR_TEXT`；filters `eq sync_state syncing` + `lt sync_started_at boot_at`）；`list()` line 183 先调用；`rust/crates/richer-cli/src/case_sync.rs:110-113` `--list` 调 `svc.list(repo)`；`prod_gateways/case_sync.rs:250-296` `update` 构造 `JsMutationRequest { method: "PATCH", table: &spec.table, ... }`。
- **动态 probe**（`/private/tmp/qa-m3-smokes-probe/s1_probe.py`，loopback fake PostgREST，无真实 DB；env `SUPABASE_URL=http://127.0.0.1:<port>`、fake service key）：`richer-cli case-sync --list` exit 0，服务器实收 3 请求，**首请求即**：

```
PATCH /rest/v1/case_collection_tokens?sync_state=eq.syncing&sync_started_at=lt.2026-12-25T04%3A45%3A09.424Z
  body={"sync_state":"failed","sync_error":"web-server 重启中断（可重试）"}
GET   /rest/v1/case_collections?select=...&order=created_at.desc
GET   /rest/v1/case_collection_tokens?select=...&order=id.asc&limit=1000
```

**结论：dryrun 报告 S1 发现准确**（JS/Rust 同构、先写后读；按安全规则排除运行正确）。「若需真正只读列表应提供绕过 sweep 的显式开关」为合理建议（未改代码）。

### 4.4 本地复现 dry-run `strategy deploy`（零 DB，独立佐证）

用本地 debug `richer-cli strategy deploy`（不带 `--commit`；`RJ_ROOT=/private/tmp/qa-m3-smokes`，读本地 181,848 B 快照；guard 在 `repo.list()` 前 return，零 DB）：

```
RC=0   66 行   9054 字节   sha256 2a2da9d9191811b81cb62064371e01f3e51ee86bb27eeff97a7b8e0ced7a6987
```

与 dryrun evidence/report 的 `2a2da9d9…a6987`（66 行 / 9054 B）**逐字节一致**（头行 `买 22 腿 / 卖 40 腿 | 断流卖出=stall 卖腿（在包） | burstCooldown=(关——…) | modules=…`；尾行 `[dry] 校验通过，未写库（--commit 在 182 执行写入）`）。这独立复现了一条 dry-run 路径的完整输出；其余 dry-run 输出需真实 PostgREST（记 N8）。

---

## 5. 三份 182 报告 / evidence 一致性审计（离线证据核对）

### 5.1 GMGN 只读烟测（`m3-182-gmgn-readonly-smoke-report.md` + evidence）

**逐字段对照通过**：
- 元信息：`schema=m3-gmgn-readonly-smoke-v1`、`actor=rm-integration-dev/qa`、`notPushed=true`、`gate3Complete=false`；`commit.codeCommit=006ca1769…`、`baseMain=75de9e10c…`、`branch=feat/m3-gmgn-readonly-smoke` 与 git 拓扑一致；`worktreeHead=006ca1769…`、`worktreeCleanBeforeRun=true`、`mainTreeHeadBefore/After=3edb9f6e…`（本地历史存在该提交）。
- 闸门/版本：`PT333/SPT8/FP183` 与仓库常量一致（`src/market-analysis/point-type-router.js` `POINT_TYPE_VERSION=PT333`；`rust/crates/richer-strategy/src/strategy/constants.rs` `SPT8`/`FP183`）；主包 `trading-standard-v1 v185` / id `479f3109-…` 为证据声明（远程 DB 未复核，N8）。
- 构建：`binaryBytes=2,130,320`、`binarySha256=3f6ce0a3…2c5c`（报告一致；未本地重建 release 核对，N8）；`offline=true`、无 Cargo 变更已验证。
- 请求：`method=GET`、`path=/v1/user/wallet_stats`、`baseHost=openapi.gmgn.ai`、`chain=bsc`、`period=30d`、`walletMasked=0xa83b73…8811`（roster `wallets[0]` 本地核对与脱敏值一致；`mask_address` 输出形状正确）、`walletSource=config/rosters/famous-copy-wallets.json index 0` 属实；`timeoutMs=15000`；`timestampSec=1798173397` ↔ `timestampIso=2026-12-25T04:36:37Z` **换算正确**；`queryKeys` 5 键序与 `EXPECTED_QUERY_KEYS` 一致；`headerNames=["X-APIKEY"]`；`apikeyInUrl=false`、`queryContainsApikeyParam=false`、`clientIdUuidV4Shape=true`。
- 运行/HTTP：exit 0 / wall 296ms / stderr 0 B / stdout 3126 B（报告一致；`outputSha256 f8ec8978…7b83c` 与报告缩写一致）；`attempts=1/status=200/statuses=[200]/elapsed_ms=293.447354`（报告 293.45 一致）。
- 响应：`jsonParseOk=true`、`bodyLen=1680`（报告 N7 一致）、`topLevelKeys=[code,data,message,reason]`、`code=0.0/codeIsZero=true`、`dataType=object`、`dataTopKeys` 14 键（`dataSummary` 内部一致）；`pnl_stat` 8 键、`common` **24 键**（证据）；`tags_count=8 == len(tags)`；`dataTopKeys` 与 JS `dataKeys` 逐项同序相等、`nestedObjectKeys` 与 JS 相等、`equalFields` 全 true（证据自洽；真实响应的值与 JS 对照输出无法本地复核，N8）；报告列出的 `buy=6204/sell=8682/realized_profit 字符串/last_timestamp/pnl_stat.token_num=2000/pnl_stat.winrate=0.395821242019733/common.created_at=1747830461/fund_from_address_masked=0xd838da…d000/tags 8 项` 与 evidence 逐项一致。JS 对照 `native_balance="60.255686603262548287"` 也在 evidence 中，报告如实说明 Rust 摘要未收录（N2 类范围说明）。
- 泄漏检查：`gmgnApiKeyPresent=true`、`keyPrinted=false`、`gmgnKeyLengthObserved=37`、四份输出 `containsKey*=false`；报告/evidence/代码/spec/README 扫描无真实 key、无 `GMGN_API_KEY=<值>`、无 Bearer/JWT/sk- 形态、无 64 位 secret（64-hex 均为 sha256 摘要）；wallet 在 evidence 仅脱敏。
- 诚实边界：报告 §5 N1–N9 / §6 / evidence `notTested` 明确真实 401/403/429/网络错未触发、写库/`--commit`/`--fetch-miss` 未测、proxy/DNS 未实现、不构成 Gate 3；与本次复核一致。

**发现（非阻塞）**：
- **N1**：报告 §4 命令块（第 63 行）含**完整钱包地址**（roster index 0 明文），而同一报告 §2/§4 声称「输出/本报告仅显示脱敏 `0xa83b73…8811`」；evidence JSON / spec §9B.1 / README 均仅脱敏。该地址是仓库内已跟踪公开名单（`config/rosters/famous-copy-wallets.json` index 0 等）中的公开地址，非 secret；但报告声明与正文不一致，建议修正措辞或脱敏命令块。
- **N2**：报告 §4 与 spec §9B.1 写 ``common` 嵌套 keys 25 个`，而 evidence JSON `nestedObjectKeys.common` 实为 **24 键**（报告括号内逐项列表也是 24 个）；`pnl_stat` 8 键与 `data` 14 键正确。计数笔误（不改变任何验证结论）。
- **N3**：报告/evidence 「零文件写入 / zero files written」为绝对措辞；生产 `CurlGmgnTransport` 按设计写入 0600 临时 `curl -K` 配置并在 Drop 删除（无持久文件；probe 确认无残留）。建议改为「无持久文件写入（生产 safe curl 临时配置 0600 RAII 删除）」。

### 5.2 只读 4 工具冒烟（`m3-182-readonly-smoke-report.md` + evidence）

- 元信息：`targetCommit=82bee2260…`（`targetRef=origin/main (fetched on 182)`）、`localBranch=feat/m3-182-readonly-smoke`、`worktrees.remote182=/home/ubuntu/richer-js-m3smoke-m3a`、`remote182Removed=true`、`mainTree182HeadBefore/After=3edb9f6e`；`versions PT333/SPT8/FP183/v185/id 479f3109…/experimentsCount=283/strategyLibraryCount=59` 与报告一致。
- 工具 1 `exp-types`：6 用例（正确 12 类型 CSV rc0/source=override/PT333；错期望 rc8；缺失 rc4 `EXP_MISSING null`；缺参 rc2；重复 rc2；第二实验 rc8）+ 主树 JS 交叉 rc0；与 JS/Rust 源码字段/退出码逐项核对（JS `tmp-noconv-exptypes.cjs`：rc2 用法/重复、rc4 missing、rc8 期望、rc0 ✓；Rust `exp_tools.rs` 同文案/退出码；头部 `EXP_POINTTYPES id=.. name=.. source=override PT=PT333` 与报告提炼一致）。12 个类型 ID 全部存在于当前 `POINT_TYPES`（本地 `node` 核对 29 类型、缺 0）；`source=registry` 未覆盖已记 N4。注意报告 `exp-types` 正确用例未列 sha（表为「同文」），不矛盾。
- 工具 2 `scan-unknown-factors`：Rust/JS 均 rc1、耗时 4603/3989ms、`experiments: 283 行`/`strategy_library: 59 策略包`、findings=4、集合相等（`sortedFindingsDiffRc=0`）、`outputSha256`（Rust `683ea4da…` / JS normalized `90add938…`）；4 条 finding 文本格式与 JS/Rust 模板（`库[..] buy腿[i] condition: 未知因子: ...`、`✗ ` 前缀）一致；N1 顺序差异已登记 `DIV-M3-TOOLS-002`（`docs/rust-migration/divergence.json:50` 存在；JS 查询无 order/无分页 vs Rust `order id asc` 分页与源码一致）。真实 DB 行/finding 集合无法本地复核（N8）。
- 工具 3 `noconv-tokens`：3 组（e33754d5: 1 token/2 trades/70 signals，sha `59028606…`；8b1d19ee: 0 trades/1 signal，sha `e6a2e556…`；53013220: 91 tokens/188 trades/1240 signals `signals > 1000` 两页，sha `c1339777…`）及主树 JS 交叉 sha `59028606…`；报告与 evidence 一致；JS/Rust 输出形状（`TOKENS_RESULT={exp,wideMatched,tokens:[{a,sym,pnl,spent,firstAt,firstType,rounds:[{type,pnl,roi,cost}],nBuy}]}`、每页 1000 行）与源码一致；`tokens=91/wideMatched=0/sumPnl=2.800773` 为报告摘要（无法本地复算远程数据，N8）；e33754d5 的 `≈0.0868 B` 与 dryrun B3 的 `买1 0.2000/卖1 0.2868→净 +0.0868` **交叉一致**。
- 工具 4 `strategy migrate-debounce` dry-run：rc0/3317 vs 3672ms、119 行、sha `8323eb5b…` 双方一致、头行 `策略库 59 个包 | 本次处理 58 个（主包 trading-standard-v1 缺省跳过——走 deploy-trading-strategy.cjs） | 补齐值 {"debounceMs":3500,"minTicks":5,"maxWaitMs":120000}`、尾行 `没有可写的迁移…` 与 JS/Rust 文本逐字一致；该 sha/119 行在 dryrun 报告（另一目标提交 `51d1db6ef`）**再次相同**（跨两次独立 182 运行一致，强交叉佐证；真实输出仍属远程，N8）。
- 诚实边界：N1–N6 + §5 未做工具清单 + 不标 Gate 3 齐备；`写库工具`/`GMGN`/`Jev` 未测如实声明。

### 5.3 写库工具 dry-run（`m3-182-dryrun-smoke-report.md` + evidence）

- 元信息：`targetCommit=51d1db6ef…`、`localBranch=feat/m3-182-dryrun-smoke`、remote `/home/ubuntu/richer-js-m3dry` removed、main tree HEAD/status 746 行前后不变；versions 285/59/4、v185/updated_at 与报告一致；快照 `buy 22 / sell 40 腿，181848 bytes` 与本地主仓文件大小/腿数一致（本地文件 sha `d7e58d8d…`；报告未记快照 sha）。
- 输出 sha：10 个用例归一化 sha（C1/C2/E1/E2/E3/migrate/deploy/B1/B2/B3）在报告与 evidence **全部匹配**；行数/字节数/退出码/耗时逐项一致；`deploy` sha 本地复现（§4.4）。`migrate` 与只读报告 sha 相同。
- 零写安全审计：5 条运行路径（clone `--dry`、exp-cleanup 缺省 dry-run、migrate dry-run、deploy dry-run、backtest-token-case `--dry`/`--report`）在目标提交 `51d1db6ef` 的代码 guard 均复核存在且在任何 insert/update/delete/archive/backup/文件写之前 return：
  - `clone_experiment.rs:658 if dry { … 694 return Ok(()) }`，唯一写点 `insert_experiment` line 724；读面 `experiments` 单行 + `strategy_library` key/id + 本地 `config/default.json`。
  - `exp_cleanup.rs:947 if !ctx.opts.commit { … 953 return Ok(0) }`，归档 `create_dir_all` line 957、文件写 960+ 全部在其后；读面 GET experiments 分页 / trades / HEAD count。
  - `strategy_tools.rs:317 if !commit { … 326 return Ok(()) }`，备份/日志/`repo.update`（333/362/384）在其后；`repo.list()` 136（只读）；读面 `strategy_library`+`experiments(id,config)`。
  - `strategy_tools.rs:795 if !args.contains("--commit") { … 798 return Ok(0) }`，`repo.list()/create/update`（800/812/843）在其后；dry 前仅读本地快照 + `validate_pack`（零 DB）。
  - `backtest_token_case.rs:639 if !a.commit { … 643 return Ok(0) }`，`create_experiment` 645 在其后；create dry 读 experiments/wss_events token_create/strategy_library；`--report` 仅 SELECT signals/trades（JS/Rust 同口径：`signal_type='BUY'` limit 500、trades limit 2000、净额计算）。
  - 全部用例未传 `--commit`（evidence `commitFlagPassed:false`；命令清单一致）。
- 前后 DB 摘要：`experiments 285→286`（仅并行会话外部行 `1b14f5db-… / m2perf3-rust-30m-base / 2026-12-25T04:28:53Z`；剔除后 md5 与 before 同 `1f70de9c…`）、`strategy_library 59` 摘要不变 `21c33074…`、`case_collections 4` 摘要不变 `b29b8ac6…`、archiveDirsCreated=0；报告与 evidence 一致（摘要无法本地复算，N8；外部行归因合理且与主报告时间线一致）。
- 计数自洽：E1 `候选1/共285/保留284`、E2 `候选2/保留283`、E3 `候选0`；B1 窗口 `12:30:27→13:15:27` = 创建锚 `12:45:27` −15/+30min，`buySignalMaxPerToken=22` = 22 买腿（JS `Math.max(当前, buyLegs.length)` 语义）且 `signalGateReal=true`、`cheat/BP=true/true`；JS/Rust 输出行顺序/字段名一致。
- 行号引用：见 **N6**（`strategy_tools.rs:178` 非 guard 行等轻微漂移，不影响零写结论）。
- S1：见 §4.3，准确；报告按规则未运行，正确。

### 5.4 跨报告一致性与扫描

- 三报告同为 182 主树 HEAD `3edb9f6e`（前后不变）+ 隔离 worktree 锚定各自目标提交 + `.env` 只读副本 0600 随 worktree 删除 + 未改主树；环境事实在本地历史/主仓前提可印证部分成立（`3edb9f6e` 存在；隔离 worktree 删除属远程 N8）。
- `migrate` 119 行 sha 在两个独立报告（`82bee2260` 与 `51d1db6ef`）完全相同；`e33754d5` 的 2 trades / 70 signals / +0.0868 B 在两报告间一致；`PT333/SPT8/FP183/v185` 一致。
- **N5**：工具链字符串不一致——只读/dryrun 报告与 evidence 记 `cargo 1.100.1 (3acc79c0b 2026-11-05)`，GMGN 报告记 `3acc79c0c`，本地与其它 QA 报告均为 `3acc79c0c`；同 182 主机同日两次记录互相矛盾，疑为 `b`/`c` 笔误（无法验证远程实际版本）。
- 地址/路径/secret 扫描：三份报告/evidence 仅含公开地址与假地址（`0x1111…`、`0xabcdef…` 仅测试 fixture；dryrun 命令输入含公开合约地址 `0x014a7189…`），无 API key/64 位 secret/认证 token；绝对宿主路径（`/home/ubuntu/...`、`/private/tmp/...`）与既有 182 报告/QA 报告惯例一致（含目标/隔离 worktree 路径，属环境证据）。

---

## 6. 发现列表（B / N）

| 编号 | 级别 | 描述 | 影响/建议 |
|---|---|---|---|
| B | — | **无阻塞项** | — |
| N1 | 文档一致性 | GMGN 报告 §4 命令块含完整公开钱包地址（上游脱敏 `0xa83b73…8811`），与报告自身「本报告仅显示脱敏」声明矛盾；evidence/spec/README 均脱敏；地址已在仓库公开 roster 中，非 secret | 建议报告命令块改回脱敏或修正声明；不阻塞（已核实工具输出/evidence 脱敏正确） |
| N2 | 计数笔误 | GMGN 报告 + spec §9B.1 写 `common` 嵌套 keys「25 个」，evidence 实为 24 键（报告括号清单亦 24）；`pnl_stat` 8 / `data` 14 正确 | 文档笔误；不改变审计结论 |
| N3 | 措辞精确性 | GMGN 报告/evidence「零文件写入」未区分生产 `CurlGmgnTransport` 的 0600 临时 `curl -K` 配置（RAII 删除）；无持久文件（probe 证实无残留） | 建议措辞「无持久文件写入」；非新副作用（生产传输既有语义） |
| N4 | 测试盲区 | tamper T4 模拟在 `run_smoke_cli_with` 写文件，9 个 committed tests 全绿未捕获（未断言文件系统副作用）；另 T1 仅 1 test 失败（错误路径已由生产 `redact_error` 纵深脱敏）、CLI loopback 测试未断言 `period_matches`（被单元/loopback 测试补获） | 测试覆盖建议（可选）：加文件系统/临时配置无残留断言；当前真实代码无写副作用已由独立 probe 补证 |
| N5 | 证据笔误 | 只读/dryrun 报告与 evidence 记 `cargo 1.100.1 (3acc79c0b …)`；GMGN 报告/本地/其他 QA 为 `3acc79c0c` | 疑为 `b`→`c` 笔误；不影响任何功能结论（182 远程工具链未复核） |
| N6 | 证据行号漂移 | dryrun evidence 守卫行号与 `51d1db6ef` 实际轻微偏差：`strategy_tools.rs:178` 非 guard（list 136 / commit 145 / guard 317-326）；exp-cleanup guard 947（return 953，ev 942-950）；btc guard 639-643（ev 641-643）；clone dry 658-694（ev 658-693） | 仅文档精度；所有 guard 已在代码复核位于写操作之前 |
| N7 | 覆盖/观测粒度 | 只读 B1/B2 使用 token `0x014a…`，其在源实验 `e33754d5` 中无 BUY 信号/成交（B2 空）；源实验唯一成交 token 为 zSHEEP（B3/E1：70 BUY 信号、2 成交、净 +0.0868B），三处数字内部一致但 B1/B2 未覆盖源实验实际成交 token；70 BUY 信号行 vs 1 笔买入成交表明多数信号被门/执行拒绝（远程 DB 未复核） | 记录为覆盖说明；不影响 dry-run/report 路径验证结论 |
| N8 | 远程不可本地复核 | 三份 182 交付的远程事实：真实 PostgREST/GMGN 响应值、182 stdout sha、JS 对照输出、182 主树 HEAD/status、清理状态、182 工具链/二进制 sha、DB 摘要 md5 均未本地重跑（遵守「不重跑 182 真实网络/DB」）；本地可复现部分（测试 281/9、deploy dry-run sha、migrate 跨报告 sha、GMGN loopback probe 47/47、S1 probe）已独立验证 | 如实留档；若需闭环可在授权后 182 复跑 |
| N9 | 诚实边界（范围） | 真实 GMGN 401/403/429/超时/重定向未在 182 触发（本地 loopback 覆盖）；真实写库/POST/PATCH/upsert/DELETE、所有 `--commit`/`--run`、`--fetch-miss` 真实 HTTP+upsert、`exp-cleanup --before`、clone live 钱包分支、`.single()` Accept、`case-sync` 同步路径、proxy/DNS 预解析未测；不构成 Gate 3 | 与三份报告声明一致；Gate 3 前仍需真实写库/GMGN 错误路径实测 |
| N10 | 传输层观测口径 | GMGN 真实 wire 请求除 `X-APIKEY` 外含 curl 默认头（Host/User-Agent/Accept）；evidence `headerNames` 是请求模型头（仅 `X-APIKEY`），与既有 QA T7 N5「Rust 无 axios 默认头」一致 | 记录说明；非缺陷 |
| N11 | 代码边角 | `base_host` 文档称「never userinfo/path/query」，但 base URL 若形如 `https://host?query`（无 `/`）时 authority 只按 `/` 切分会把 `?query` 留在 host 字符串中（默认 URL/env seam 正常路径不受影响；probe 未覆盖该边角） | 低风险边角（base URL 为运维控制 env）；建议后续补 `?`/`#` 截断与测试 |
| N12 | 文档表述 | dryrun 报告「4 个工具域 6 条路径」对应 5 个工具名/10 个用例（按 4 域×6 路径计数）；10 个用例 sha 报告/evidence 全一致；dryrun 含公开合约地址 `0x014a…`（公开链上输入，非 secret）；无 key/64 位 secret 泄漏 | 记录说明；不影响结论 |

---

## 7. 诚实边界（未做 / 不宣称）

- **不构成 Gate 3**：本轮只验证 GMGN 只读工具/测试 + 三份 182 冒烟报告/证据审计（远程未独立重跑）；真实写库/`--commit`/`--fetch-miss`/真实错误路径/182 远程环境仍未独立实测，Gate 3 待用户裁决。
- 未重跑任何 182 网络/DB；未连接真实 Supabase/GMGN/ANKR；未运行引擎/web/回测/实验；未删改任何实验或数据行；未打印任何 secret。
- 本地 JS 对照脚本因缺 `node_modules` 未重跑（`deploy` JS 干跑因缺 `axios` 失败）；JS 行为审计基于 `node --check` + 源码阅读。
- 所有 loopback probe 仅 `127.0.0.1`；tamper 已逐项还原；`config/strategy-packs` 临时副本已删。

---

## 8. 清理状态

- 临时构建目录 `/private/tmp/qa-m3-smokes-target`（约 1.8G）已删除；probe 目录 `/private/tmp/qa-m3-smokes-probe`、测试日志 `/private/tmp/qa-m3-smokes-test.log`、`/private/tmp/qa-m3-smokes-check.log` 已删除；tamper marker 已删除。
- worktree 内临时复制的 `config/strategy-packs/trading-standard-v1.json` 已删除；`git status --porcelain` 仅含本报告（已提交）→ 干净。
- 本报告提交在分支 `qa/m3-182-smokes`（基于 `128802318402031f415e47a6e5995256c4caa3d1`，只含本报告）；**不 push**；main 未改；Desktop 仓库未碰；无遗留进程。

---

## 9. 证据索引

- 报告：`docs/rust-migration/gates/qa-m3-182-smokes-verification.md`（本文件；分支 `qa/m3-182-smokes`）
- 被测/审计文件：`rust/crates/richer-cli/src/gmgn_readonly_smoke.rs`、`examples/gmgn_readonly_smoke.rs`、`tests/gmgn_readonly_smoke.rs`、`rust/crates/richer-cli/src/lib.rs`（+1 行）；`docs/rust-migration/gates/m3-182-{gmgn-readonly-smoke,readonly-smoke,dryrun-smoke}-{report.md,evidence.json}`；`specs/tools/analysis-tools.md` §9B.1；`README.md` M3 行
- 复核代码：`gmgn_client.rs`、`gmgn_wallet_profiles.rs`、`gmgn_token_forensics.rs`、`clone_experiment.rs`、`exp_cleanup.rs`、`strategy_tools.rs`、`backtest_token_case.rs`、`exp_tools.rs`、`noconv_tokens.rs`、`scan_unknown_factors.rs`、`case_sync.rs`、`prod_gateways/case_sync.rs`、`richer-analysis/src/case_collection/service.rs`、`src/web/services/CaseCollectionService.js`、`src/core/gmgn-api/portfolio-api.js`、相关 JS 工具脚本
- 本地命令摘要：`cargo test -p richer-cli --offline`（32 result 行 / 281 passed / 0 failed / 0 ignored；新测试 9/9）；`RUSTFLAGS="-D warnings" cargo check -p richer-cli --tests --examples --offline`（exit 0 / 0 warnings）；`node --check` 11/11；独立 loopback probe 47/47；S1 probe 确认 PATCH；tamper T1/T2/T3 捕获、T4 盲区；本地 `richer-cli strategy deploy` dry-run 复现 `2a2da9d9…a6987`（66 行 / 9054 B）
- 未保留的临时产物：`/private/tmp/qa-m3-smokes-target`、`/private/tmp/qa-m3-smokes-probe`、测试/检查日志（均在清理时删除；关键输出已摘录于本报告 §3–§5）
