# QA 独立验证报告：M3-T7 GMGN 外部 HTTP 传输（`build-gmgn-wallet-profiles` stage-3 / `gmgn-token-forensics --fetch-miss`）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main 合并提交 `66952938ebc6637cfde3fe80a20d7bf968c9f1d0`（合并 `feat/m3-gmgn-http` 分支提交 `e98f3e1cd20d298f072019b5d852e1c3cac91990`；第一父 `556c31c99436da3699f62f2f690e3f16f78b39f0` + 第二父 `e98f3e1cd`；`e98f3e1cd` 父 `d36def2d7`）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md`（当前 sha256 `973f5588195c2a3a2854cc905504409fa1a7933b71d745956c2603f0592fbdfc`；本次改动在 §2.7.3 / §9B 新增 v9 交付说明）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m3-gmgn 66952938e`；分支 `qa/m3-gmgn-http` 基于 `66952938e`，只提交本报告。未改 main 代码/fixtures/spec、未 push、未碰 Desktop 仓库、未碰任何实验行。
- 环境：macOS 15.1.1；rustc 1.100.1 / cargo 1.100.1；Node v23.4.0（Node dotenv 16.6.1 仅作解析对照）；Python 3.12.7；curl 8.9.1。
- 零真实外网 / 真实 DB / 真实 key：全部编译与测试 `--offline`；HTTP 仅 loopback fake server + fake curl（PATH 包装，DB 请求委托系统 curl），key 为 QA 哨兵假值，不打印真实 secret；`config/strategy-packs/trading-standard-v1.json` 临时只读复制（`tools_cli7` 既有前提）验证后已清理。
- 范围限定：本报告只验证 **M3-T7 两工具的 GMGN 外部 HTTP 传输**（`build-gmgn-wallet-profiles --commit` stage-3 API、`gmgn-token-forensics --fetch-miss`）；**不构成 Gate 3 完成，不构成真实 182 外网/DB 冒烟**。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| JS 语义对照（endpoint/query/header/错误/重试/工具层） | **PASS** | 独立 JS 探针直跑真实 `src/core/gmgn-api/portfolio-api.js`（固定时钟，含 axios）+ Rust 独立探针 + Python loopback 二进制探针逐项比对；URL/query 键序与编码、timestamp floor、uuid、只 `X-APIKEY`、错误文案、429 边界/重试、500+RATE_LIMIT、Retry-After 忽略全部一致（有意收紧差异见 §5 N5） |
| 安全审计 | **PASS** | 0600 `create_new` `curl -K` + RAII Drop；argv 无 URL/key/header/body/`-L`；无 shell；`--noproxy *`；`-m 8/15`；GET-only；302 不跟随且 `Location` 目标零请求；缺/空 key 在 config/HTTP 前 fail-loud（build exit1 / forensics 逐 wallet fail 零 HTTP 零 spawn）；curl 失败仅按退出码固定诊断不回显 stderr/URL/key；服务端回显 key 在错误文案脱敏（长 key 全替换、短 key 独立 token）；控制字符/畸形 URL 拒绝无泄漏 |
| 独立 loopback probe | **PASS** | Python 探针 78/78；独立 Rust 探针 4/4；JS 探针 20 向量；dotenv 8/8 + cwd/RJ_ROOT/env 优先级 3/3；fake curl argv/mode/Drop/stderr/timeout/missing-key 全部通过 |
| 回归/构建 | **PASS** | `cargo test -p richer-cli -p richer-supabase -p richer-engine --offline`：**743 passed / 0 failed / 0 ignored**（81 个 result 行 = 78 test binaries + 3 doc-test harnesses），`m3_gmgn_http` 14/14、`tools_cli13_gmgn` 7/7、`m3_prod_gateways` 25/25；`RUSTFLAGS="-D warnings" ... --no-run` exit 0、0 warning |
| 静态纪律 | **PASS（附注 N4）** | 本次新增行无 `.unwrap(`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round(`；无 Cargo.toml/Cargo.lock 变更、无新增 crate、无 fixtures/JS 改动；声明仅新增 Rust-only `GMGN_API_BASE_URL` 读；附注：被改文件 `gmgn_client.rs` 保留既有（非本次引入）`SystemUuid` 的 `SystemTime::now()`/`unwrap_or(0)` |
| Tamper 反证 | **10/10 被捕获** | 恢复 `UnavailableGmgnTransport`（两工具）/ 禁用脱敏 / key 进 argv / 重试 2→1 / 移除 `--commit` 守卫 / 移除 `--fetch-miss` 守卫 / 加回 `-L` / 去掉 0600 / 回显 curl stderr；逐项测试或独立探针失败，恢复后全量绿 |
| **总体** | **PASS（范围限定）** | 无阻断项（B=0）；非阻塞项 N1–N8 与诚实剩余见 §5；**M3 T7 GMGN HTTP 传输通过，不推断 Gate 3 完成** |

## 1. JS 语义对照（独立阅读 JS 源码 + 独立探针）

对照源：`src/core/gmgn-api/base-api.js`、`src/core/gmgn-api/portfolio-api.js`、`scripts/build-gmgn-wallet-profiles.cjs`、`scripts/gmgn-token-forensics.cjs`。Rust 对照：`rust/crates/richer-cli/src/gmgn_client.rs`、`gmgn_wallet_profiles.rs`、`gmgn_token_forensics.rs`、`prod_gateways/gmgn.rs`、共享 `richer-supabase/src/curl_transport.rs`（经 `richer-engine` `prod::curl_http` 重导出）。

### 1.1 请求形状 / 响应与错误映射 / 重试

| 项 | JS（真实代码/探针） | Rust | 结论 |
|---|---|---|---|
| endpoint / method | `GET /v1/user/wallet_stats`，无 body | 同（`gmgn_http_request` 仅允许 GET、body=None；`-X GET`） | 一致 |
| query 顺序与语义 | `chain, wallet_address, period, timestamp, client_id`（`_normalRequest` 展开顺序 + `URLSearchParams` 编码；`timestamp=Math.floor(Date.now()/1000)`，`client_id=randomUUID()` 调用一次） | 同顺序同编码（`form_encode` 复刻 URLSearchParams：space=`+`，`*` 保留，`~!()` 百分号大写）；`floor(now_ms/1000)`；每次调用一次 uuid、重试复用同 URL/auth | 一致（独立 JS 探针 URL `/v1/user/wallet_stats?chain=bsc&wallet_address=0xshape&period=30d&timestamp=1767225600&client_id=…`；Rust 探针同键序/编码精确断言） |
| header | `X-APIKEY: <key>`；key 不在 URL/query；axios 另带默认 `accept` / `content-type: application/json` | 仅 `X-APIKEY: <key>`；配置文件中 `header = "X-APIKEY: …"` | key 位置一致；Rust 无 axios 默认头（已登记残余 N5） |
| base URL / seam | 默认 `https://openapi.gmgn.ai`，构造 `replace(/\/$/,'')` 剥一个尾斜杠 | 默认同；`GMGN_API_BASE_URL` 进程 env seam（空白回落默认、trim）；`GmgnClient::new` 同样只剥一个尾斜杠 | 一致（seam 为 Rust-only，已登记） |
| 成功判定 | `code === 0 || code === '0'` → 返回 `data`（可为 null） | 同（Number 0 / String "0"） | 一致 |
| 非成功/非 JSON/空/null/数组 | 非 JSON/空 body → `GET … failed: HTTP <status> (non-JSON response)`（不回显 body）；`code` 非 0/'0'（含 false/null/缺省）→ `code=… error=… message=…` 拼接；429 且有有效 reset → 追加 `. Rate limit resets in ~<ceil>s. Repeated requests can extend the ban.`；`JSON null` → TypeError `Cannot read properties of null (reading 'code')`；`[]` → `GET … failed: HTTP 200` | 逐项一致（`parse_response`/`build_error_message`；探针断言 `401 plain`、`403 html`、`429 OTHER`（仍附 reset 句）、`500 plain`、`code=false`、`null`、`[]`、`bad json`、空 body 文案逐字一致） | 一致 |
| reset 解析 | `x-ratelimit-reset`：空/`0`/负数/非数字 → 无；`parseInt` 语义（`" 1767225604abc "`、`"1767225604.9"` → 1767225604） | 同（`parse_rate_limit_reset` + `jsnum::parse_int`；探针断言上述 quirk 全部一致） | 一致 |
| 429 重试 | 仅 `apiError ∈ {RATE_LIMIT_EXCEEDED, RATE_LIMIT_BANNED}` ∧ 有 reset ∧ `wait=max(reset*1000-now,0)+1000 ≤ 5000` → sleep 一次并重试（`maxAttempts=2`）；`Retry-After` 忽略；5xx 非 RATE_LIMIT 不重试；500 body 带 RATE_LIMIT 同样重试；二次失败止于 2 次；传输错不重试 | 同；精确边界：wait=4000→sleep 4000 重试；wait=5000→sleep 5000 重试；now 1767225599999.5/reset +4s → wait 5000.5 不重试；wait 5001/6000 不重试；past reset→wait 1000 重试；二次失败仅 2 次请求 1 次 sleep；重试同 URL 同 client_id | 一致（JS 探针实测 `[4000]`/`[5000]` 重试、6000 不重试、Retry-After 不重试、500+RATE_LIMIT `[3000]` 重试、500 plain 不重试、twice 2 请求；Rust 探针逐项等值） |
| API 错误字段 | `GMGNAPIError{method,path,status,apiCode,apiError,apiMessage,resetAtUnix}`；缺失 code 归一 undefined（Rust 归一 Null，既有 T7 留档） | 同；`apiError()` 返回字符串视图 | 一致（既有 N4 级别字段表示差异不影响 CLI） |
| key 脱敏 | JS **不脱敏**：服务端回显 key 原文出现在 `e.message/apiMessage` | Rust `redact_error` 对 `message/apiCode/apiError/apiMessage`/Transport/TypeError 脱敏：长 key（≥4 字符）全量替换 `[REDACTED]`；极短 key 仅独立 token 匹配（`"bad key"` 配 key `k` 不变，`"bad key k"` → `"bad key [REDACTED]"`） | **安全收紧**（探针验证 build 完整错误行 `error=ERR-[REDACTED] message=invalid [REDACTED]`；短 key 词边界语义正确） |

### 1.2 工具层对照

- `build-gmgn-wallet-profiles`：429（API 自动重试耗尽后）暂停 **30s** 重试同钱包，连续 `--max-ban`（默认 5）轮停机 **exit 2**（先 best-effort flush）；其余失败 `[fail]`（前 5 或每 50）+ sleep `--interval-ms`，失败率 `>20%` 打 `[warn]` **exit 1**；dry-run 在 DB stage 2 前停、**零 GMGN 请求**；缺 `GMGN_API_KEY` 顶层 `Error: GMGN_API_KEY 缺失（config/.env）` **exit 1 且零 DB/HTTP**。证据：既有 31-case fixture 对拍全绿；committed loopback test 断言 429 暂停 30s（注入 sleeper，不真等）与 `--max-ban 2` exit2；独立 Python 探针验证真实 429 自动重试（等待 ~3-4s，同 URL/auth，2 次请求）、dry-run 零请求、失败率 100% exit1、缺 key 零 DB/HTTP、空 env 覆盖 `.env` 后缺 key。
- `gmgn-token-forensics --fetch-miss`：只补 miss 中案内成交额 **top20**；逐钱包失败 `[fail]` 继续、每钱包后 sleep **400ms**（含最后一个）、正常/失败均 **exit 0**；无 `--fetch-miss` 或全命中零 GMGN 请求；缺 key 时 Rust 在 config/HTTP 前逐钱包 `[fail] … GMGN_API_KEY 缺失（config/.env）`、零 HTTP、exit 0（JS 构造 `apiKey: undefined` 会发无 key HTTP 请求；Rust 为安全收紧）。证据：25-case fixture 对拍；committed loopback test 20 请求/sleeps/行口径；独立 Python 探针 400ms 实测 elapsed 0.47s、error 继续、缺 key 零请求、无 flag 零请求；`--fetch-miss true` string quirk 未变（fixture）。
- 行口径保持一致（由 31+25 fixtures 锁）：`api_row` `num(null)=0 vs undefined=null`、`fetch_count` `(prev||0)+1`（`"7"→"71"`）、`fund_from_address` build 小写 / forensics 原样、forensics `tags` 原始数组、`stats_period` 30d/`fetch_count` 1、`fetched_at` ISO。

### 1.3 直接 JS 探针 vs Rust（独立向量，`/private/tmp/qa-m3-gmgn-qa/js_probe.cjs`）

真实 `GMGNPortfolioAPI` 对 loopback server 固定时钟跑 18+ 向量，结果（`js-probe.json`）：`shape` 1 请求 0 sleep；`429_retry_3s` → sleep `[4000]` 2 请求成功；`429_retry_4s_boundary` → `[5000]` 2 请求成功；`429_no_retry_5s` → 1 请求无 sleep（文案含 reset 句）；`429_retry_after_ignored` → 1 请求无 sleep；`500_body_rl_retry` → `[3000]` 2 请求成功；`500_plain_no_retry` → 1 请求；`429_other_no_retry` → 1 请求（文案附 `~2s`）；`429_twice` → 2 请求 `[4000]` 终止于第二错；`403_html` → `HTTP 403 (non-JSON response)`；`null_body` → TypeError；`array_body` → `HTTP 200`；`bad_json`/`empty_body` → non-JSON；`code_str_zero` 成功；`code_false` → `code=false`。Rust 独立探针与二进制 loopback 结果逐项一致（Rust 额外断言 5000.5 边界不重试、redaction、同一 URL 复现）。

## 2. 独立 probe（自写，不复用交付测试）

探针目录 `/private/tmp/qa-m3-gmgn-qa/`：`probe.py` + `probe.log`（78/78）、`js_probe.cjs` + `js-probe.json`、`dotenv_probe.py` + `dotenv-probe.log`（8/8）、`cwd_probe.py` + `cwd-probe.log`（3/3）、`qa_m3gmgn_probe.rs`（4/4，从快照 untracked 临时测试复制留档，已从快照删除）、`tamper.py` + `tamper.log`（10/10）。

### 2.1 Python loopback 二进制探针（真实 `curl` + 真实 built binary；78/78）

1. **stage-3 完整路径 + 429 重试**：`build-gmgn-wallet-profiles --commit --days 14 --limit 1` 对 loopback DB+GMGN；GMGN 首次 429 `RATE_LIMIT_EXCEEDED` + `x-ratelimit-reset=now+3` → 自动等待后同 URL/auth 重试成功。实测 elapsed 4.26s、GMGN 2 次请求且 query 全等（`chain=bsc,wallet_address=0x111…,period=30d,timestamp,client_id=UUIDv4` 顺序正确）、GET `/v1/user/wallet_stats`、`X-APIKEY` 在场且 key 不在 path/query/body、无 body、DB service-key 双头（apikey + Bearer）、upsert 1 行字段精确（fund 小写、fetch_count=1、fetched_at ISO）、stdout `ok=1 fail=0`、stderr 空、key 不在输出。
2. **forensics `--fetch-miss` 完整路径 / 无 flag**：无 `--fetch-miss` 零 GMGN 请求且命中 1/miss 1 文案正确；`--fetch-miss` 只请求 miss 钱包 1 次（2 命中库内不请求）、400ms 等待实测 0.47s、upsert 行字段精确（`fund_from_address` 原样大小写）、key 不泄漏。
3. **dry-run 零请求**：无 `--commit` 零 GMGN HTTP，DB 仅 ticks 扫描（无 profiles probe/post），stdout `[dry-run]`。
4. **错误脱敏**：forensics 401 JSON 回显 key / 403 HTML 回显 key / 429 `Retry-After`（无 reset）→ 3 请求（均不重试）、3 条 `[fail]`、elapsed 1.39s（3×400ms）、key 不出现在 stdout/stderr；forensics 输出按 JS 语义截断 message 60 字符，故可见前缀断言（`:111` 等）。
5. **500 body RATE_LIMIT 重试**：500 + `error=RATE_LIMIT_EXCEEDED` + reset now+2 → 2 请求、elapsed 2.64s、成功 upsert 行、无 `[fail]`。
6. **缺/空 key**：build 缺 key exit 1、stderr 精确 `Error: GMGN_API_KEY 缺失（config/.env）`、DB/GMGN 均零请求；forensics 缺 key exit 0、零 GMGN 请求、`[fail] <addr[:12]> GMGN_API_KEY 缺失（config/.env）`、elapsed 0.46s；`GMGN_API_KEY=""` 进程 env 覆盖 `.env` 后 build 仍 exit 1 零 DB/HTTP。
7. **dotenv 源优先级**：`RJ_ROOT/config/.env`（含 `export`/引号）env 缺省时生效；进程 env 覆盖 `.env`。
8. **302 重定向 fail-closed**：GMGN 302 `Location: <target>/steal`；实测源站 1 请求、**目标站 0 请求**；forensics 逐钱包 `[fail]` exit 0，错误文案含 `缺少最终 HTTP 响应块`，不含 key / 源 URL / 目标 URL。
9. **畸形 URL / 控制字符**：`http://[::1/v1/SECRET<key>` real curl → 固定诊断 `curl`，无 `http://`/`[::1`/`SECRET`/key 回显；base URL 含 `\nINJECT` → `curl config header/value contains control character` 零请求零泄漏；key 含 `\nX-Bad: 1` → 同样拒绝、无 key/header 泄漏、零请求。
10. **build 完整错误文案脱敏（未截断）**：两钱包分别 401（`error=ERR-<key>` + `message=invalid <key>`）与 403 HTML 回显 key → exit 1；stdout 精确含 `[fail] <w>: GET /v1/user/wallet_stats failed: HTTP 401 code=401 error=ERR-[REDACTED] message=invalid [REDACTED]` 与 `[fail] <w>: GET /v1/user/wallet_stats failed: HTTP 403 (non-JSON response)`；key 不在输出；短 key `k` 向量 `message=bad key k` → `message=bad key [REDACTED]`（`bad key` 保留，独立 token 脱敏）。
11. **fake curl（PATH 包装；DB 请求委托系统 curl）**：forensics 2 个 miss 钱包 → 2 次调用，argv 为 `-sS --noproxy * -m 15 -K <cfg> -i -X GET`，**无** URL/key/wallet/`-L`/`-H`/`--data`；配置内容含 `url = "http://127.0.0.1:9/v1/user/wallet_stats?…"` 与 `header = "X-APIKEY: <key>"`；执行期 `stat` 模式 **600**；2 个 `create_new` 路径互异且结束后均不存在（Drop）；build `--commit` 使用 `-m 8` 且配置 Drop；curl exit 28 + stderr 含 URL/key → 固定 `请求超时（超过 15 秒）` 无任何 secret/URL 泄漏且配置 Drop；exit 3 + stderr 含 URL/key → `curl URL 格式非法（请求未发出, exit 3）` 无泄漏且配置 Drop；缺 key 与 URL/key 控制字符 → fake curl 捕获日志/配置路径**完全未生成**（零 spawn）。

### 2.2 dotenv / 路径优先级（与 Node dotenv@16.6.1 对拍）

`dotenv_probe.py` 8/8：`GMGN_API_KEY=abc # comment` → `abc`；`GMGN_API_KEY= # comment` → 缺失零 HTTP；双引号保留 `#`；`export`；冒号分隔；重复键后者胜；单引号；含换行值 → 控制字符拒绝零 HTTP。与 Node `dotenv.parse` 逐项一致（`richer_core::dotenv` 共享解析器；仍不做变量展开，与 dotenv 默认一致）。`cwd_probe.py` 3/3：cwd `./config/.env` 回落生效；`RJ_ROOT/config/.env` 优先于 cwd；进程 env 优先于两者。

### 2.3 独立 Rust 探针（`qa_m3gmgn_probe.rs`，4/4）

- 精确 URL/编码/单尾斜杠剥离/`chain` 含空格与保留字符编码/`client_id` 每调用一次；
- 重试边界：wait 5000 重试 vs 5000.5/5001 不重试、past reset 1000、reset parseInt quirks（空白+junk、`0`、`-5`、`abc`、空）、Retry-After 忽略、500+RATE_LIMIT 3000 重试、500 plain/OTHER 不重试、二次失败止 2 次、Transport 不重试、直接 helper 边界；
- 错误映射与脱敏：`code=false`、429 reset 句 ceil/0s、non-JSON/empty/null/array、长 key 在 `message/apiCode/apiError/apiMessage`/Transport 全脱敏、短 key 词边界；
- 请求校验/curl 辅助：POST 拒绝、缺/空 `X-APIKEY` 拒绝（大小写不敏感接受）、argv 精确（无 `-L`、1000→1/1001→2/0→72）、`gmgn_curl_config_file` 0600/内容/`create_new`/Drop、控制字符拒绝不泄漏、缺 key `CurlGmgnTransport` 零 spawn。

## 3. 回归、构建与静态纪律

### 3.1 测试计数（隔离快照，`--offline`）

- `cargo test --manifest-path /private/tmp/qa-m3-gmgn/rust/Cargo.toml -p richer-cli -p richer-supabase -p richer-engine --offline`（先清理后复跑）：**exit 0，81 个 result 行，743 passed / 0 failed / 0 ignored**（78 test binaries + 3 Doc-tests harnesses）。
  - `tests/m3_gmgn_http.rs` **14/14**（新增）；
  - `tests/tools_cli13_gmgn.rs` **7/7**（既有）；
  - `tests/m3_prod_gateways.rs` **25/25**（既有）；
  - 日志 0 warning。
- 环境前提：首次运行因快照缺未跟踪 `config/strategy-packs/trading-standard-v1.json` 使既有 `tools_cli7::strategy_cli_js_oracle_parity` 失败（`FATAL 策略包快照读取失败…No such file`）；只读复制 main 的该未跟踪文件后复跑全绿；验证后已删除，不纳入提交。
- `RUSTFLAGS="-D warnings" cargo test --manifest-path … -p richer-cli -p richer-supabase -p richer-engine --offline --no-run`：**exit 0、0 warning**。
- 变更范围：`git diff d36def2d7 e98f3e1cd --numstat` = 10 文件（7 生产/接线 + 1 新测试 1967 行 + 2 docs）；无 JS/`.cjs`/fixtures/Cargo.toml/Cargo.lock/divergence.json 改动；`git diff --check` 干净。合并 `556c31c99..66952938e` 仅这 10 文件。

### 3.2 静态扫描

- 本次 diff 新增行（`rust/crates/richer-cli/src` + `rust/crates/richer-engine/src`）：**无** `.unwrap(` / `.expect(` / `panic!` / `unsafe` / `SystemTime` / `.round(`。
- 被改生产文件仅见 `unwrap_or` / `unwrap_or_default` 系列（既有）；唯一 `SystemTime::now()` + `.unwrap_or(0)` 位于 `gmgn_client.rs:287/290` 的 `SystemUuid`，为前序 M3-T7 基线既有代码、本次未改（非密码学 UUID 已有留档；见 N4）。
- 网络面：新增生产代码仅 `Command::new(&self.curl_bin)`（生产 `"curl"`），无 shell 拼接、无 `TcpStream/reqwest/hyper/ureq`；环境读取仅 `GMGN_API_KEY`、`RJ_ROOT`、`GMGN_API_BASE_URL`。
- secret 面：curl 失败仅传 `curl_failure_message(exit_code, timeout_ms, &stderr)` 且函数内 `let _ = stderr;` 丢弃 stderr；错误对象经 `redact_error` 后才返回/打印；缺 key 在 `gmgn_http_request` 抛错（早于 config 写与 spawn）。

## 4. Tamper 反证（10/10 捕获，逐项已还原；恢复后全量 743/0 绿）

| # | 篡改（最小改动） | 捕获测试/探针 | 结果 |
|---|---|---|---|
| T1 | `gmgn_wallet_profiles.rs` 入口改回 `UnavailableGmgnTransport` | `m3_gmgn_http::production_cli_wires_curl_transport_not_unavailable`（line 1953）+ `cli_binary_build_gmgn_wallet_profiles_commit_loopback_e2e` | FAILED（2/2 捕获） |
| T1b | `gmgn_token_forensics.rs` 入口改回 `UnavailableGmgnTransport` | 同 source lock test | FAILED |
| T2 | `redact_error` 直接返回原 err（禁用脱敏） | `m3_gmgn_http::gmgn_http_loopback_error_mapping_and_secret_redaction`（line 313）+ 独立 Rust 探针 `probe_error_mapping_and_redaction` | FAILED（2/2） |
| T3 | `CurlGmgnTransport::request` 把 `X-APIKEY: <key>` 追加进 curl argv | `m3_gmgn_http::gmgn_curl_transport_config_argv_and_drop_security`（line 769） | FAILED |
| T4 | `MAX_ATTEMPTS_NORMAL_AUTH 2→1` | `m3_gmgn_http::gmgn_http_loopback_rate_limit_retry_semantics`（line 548）+ `tools_cli13_gmgn::gmgn_client_rate_limit_retry_semantics` + 独立 Rust 探针 `probe_rate_limit_boundaries_and_semantics` | FAILED（3/3） |
| T5a | `if !a.commit` 守卫短路为 `if false && !a.commit`（移除 dry-run 守卫） | `m3_gmgn_http::build_gmgn_wallet_profiles_dry_run_makes_zero_gmgn_requests`（line 1105） | FAILED |
| T5b | forensics `fetch_miss = true`（移除 `--fetch-miss` 守卫） | `tools_cli13_gmgn::gmgn_token_forensics_js_oracle_parity`（line 632）+ `m3_gmgn_http::cli_binary_gmgn_token_forensics_fetch_miss_loopback_e2e` | FAILED（2/2） |
| T6 | `build_gmgn_curl_args` 加回 `-L` | `m3_gmgn_http::gmgn_http_loopback_redirect_not_followed_and_no_key_leak`（line 642）+ `gmgn_http_loopback_request_shape_and_response_mapping` | FAILED（2/2） |
| T7 | `curl_transport.rs` `opts.mode(0o600)` → `0o644` | `m3_gmgn_http::gmgn_curl_transport_config_argv_and_drop_security`（line 725） | FAILED |
| T8 | curl 失败诊断拼接原始 stderr | 同 fake-curl 安全测试（line 817） | FAILED |

篡改后每次 `git checkout -- <file>` 还原并 `git diff --quiet` 断言；最终工作树除本报告无改动。

## 5. 发现与诚实残留

### 5.1 阻断项

**无（B = 0）。**

### 5.2 非阻塞发现（N）

| ID | 现象 / 位置 | 影响 | 建议 |
|---|---|---|---|
| N1 | **合并后文档状态陈旧**：`docs/rust-migration/README.md:13` 仍写 v9 GMGN “已交付待 QA … 未合并未 QA”，`:29` Gate 3 待办仍列“接 GMGN 外部 HTTP”；`docs/rust-migration/ledger.json:1363/2683` 仍把 GMGN HTTP 列入未接；README `:13` 写 tools spec 当前 v8 `b26edd42…` 而当前实际为 `973f5588…` | 仅文档表述；措辞保守（未宣称 QA PASS / Gate 3 完成），不误导为已完成 | QA 合并/收口时同步 README/ledger 状态与 spec 当前 sha |
| N2 | **spec 措辞陈旧**：`analysis-tools.md:491` divergence 候选仍写 “`.env` 读取为轻量 KEY=VALUE 解析（不支持变量展开）”；实际已改用 `richer_core::dotenv` 共享 dotenv@16.6.1 解析器（引号/转义/行内注释/export/冒号/重复键全支持；仍不做变量展开，与 dotenv 默认一致） | 仅文档描述与代码现状不符 | 改为“共享 dotenv 解析器（不展开变量）” |
| N3 | **302 诊断文案**：GMGN 传输刻意不带 `-L`，302 带 `Location` 的响应经共享 `parse_curl_stdout`（原本为 `-L` 链设计）判定为“缺少最终 HTTP 响应块（仅见 1xx/重定向头）”，未直接呈现 HTTP 302 | 纯诊断可读性；fail-closed、目标 host 零请求、key/URL 不泄漏均已验证 | 可留档；或在 `gmgn_client` 侧对 3xx 映射专属说明“不跟随重定向” |
| N4 | **静态扫描附注**：本次新增行无 `SystemTime` 等；被改文件 `gmgn_client.rs:287/290` 仍保留前序基线 `SystemUuid` 的 `SystemTime::now()` + `.unwrap_or(0)`（本次未改；非密码学 UUID 前序已登记） | 非本次引入；仅影响静态扫描按“改动文件”而非“新增行” grep 时的口径 | 交付声明宜写明“新增行”口径；后续如需消除可在单独切片处理 |
| N5 | **既有登记残余差异（spec §9B 已写，实测复核）**：真实 182 冒烟未跑（不声称真实外网兼容性）；`GMGN_SOCKS_PROXY` 代理与 `preResolveGMGNHost` DNS 预解析未实现（`--noproxy *` + 系统 curl DNS；JS 两脚本未调用 `init()` 但构造器读取代理 env）；302 不跟随 vs axios 默认跟随（安全收紧）；仅 `X-APIKEY` 无 axios `accept`/`content-type` 头；curl 传输错误为固定中文诊断 vs axios 原生错误；`GMGN_API_BASE_URL` 为 Rust-only seam；`--fetch-miss` 缺 key 时 Rust 在 HTTP 前 fail（JS 会发无 key 请求，安全收紧）；`.env` 路径 Rust 取 `RJ_ROOT/config/.env` 或 cwd vs JS 脚本目录上级 `config/.env` | 均为有意/已文档化差异，不影响本切片范围正确性 | 保持留档；如后续需要代理/DNS 预解析另立切片 |
| N6 | **fixtures / specSha 未重录**：`rust/fixtures/analysis/tools/index.json` `specSha256=6e7931f6…`（v6）vs 当前 spec `973f5588…`；本切片未改 fixtures、未改 `divergence.json`（spec §9B N9 已声明待 Gate 3 前统一重录） | 测试不校验 tools specSha；fixtures 与本次改动无冲突（31+25 cases 全绿且与真实 HTTP 路径对齐验证） | Gate 3 前统一重录 specSha |
| N7 | **forensics 错误文案截断**：`--fetch-miss` 逐钱包 `[fail]` 按 JS 语义 `e.message.slice(0,60)`，完整错误（含 `[REDACTED]` 位置）在 60 字符后被截断；完整未截断脱敏用 build-gmgn 路径独立验证 | 与 JS 输出逐位一致；无泄漏 | 无需改（说明验证口径） |
| N8 | **`gmgn_http_request` 头名大小写不敏感 + 任意额外头透传**：`X-APIKEY` 存在且非空即通过（`x-apikey` 也接受）；若宿主注入额外 headers 会写入 config；生产 `GmgnClient` 只构造 `X-APIKEY` 一个头 | 无当前攻击面；curl config quote 已拒绝换行/CR/NUL 并转义 `"`/`\` | 可保留（HTTP 头名语义大小写不敏感） |

### 5.3 诚实核对残留（均未越界宣称）

- **真实 182 冒烟未跑**：全程零真实外网/DB/真实 key；不声称对真实 openapi.gmgn.ai 或真实 PostgREST 的兼容性已实测。
- **`GMGN_SOCKS_PROXY` / DNS 预解析未实现**：grep 生产无 `GMGN_SOCKS_PROXY`/`socks`/`preResolve`；`--noproxy *`、系统 curl DNS；已在 spec §9B 留档。
- **重定向 fail-closed vs axios 跟随**：Rust 安全收紧；独立 loopback 302 实证目标 host 零请求、无 key 泄漏。
- **仅 `X-APIKEY` 无 axios 默认 `Content-Type`/`Accept`**：JS 探针确认 axios 额外发 `accept: application/json, text/plain, */*` 与 `content-type: application/json`；Rust 仅 `X-APIKEY`；已在 §9B 记载。
- **固定中文传输诊断**：curl 退出码 → `请求超时（超过 X 秒）`/`curl URL 格式非法（请求未发出, exit 3）` 等，非 axios 原生文案；stderr 永不回显。
- **其它 GMGN endpoint / Critical Auth 按 OQ-2 不在 M3**：生产仅实现 `GET /v1/user/wallet_stats`（Normal Auth）；无 token/market/track/cooking/swap、无 `X-Signature`。
- **Jev 入口 exit 3**：未改（`cheat-regression`/`buy-point run` 非 dry 仍按既有契约 exit 3）；`divergence.json` 未改。
- **specSha 待重录、W4 web 未切共享 `case_collection`**：未改；tools index specSha 仍锁 v6；README 明示未完成。
- **Gate 3 未完成**：README/ledger/spec 均未宣称 Gate 3 完成；本报告结论仅限 M3-T7 GMGN HTTP 传输切片。

## 6. 证据索引（均在隔离目录，未改 main）

- 快照：`/private/tmp/qa-m3-gmgn`（branch `qa/m3-gmgn-http` @ `66952938e` + 本报告；`config/strategy-packs` 临时副本已清理）
- 测试日志：`/private/tmp/qa-m3-gmgn-test-final.log`（篡改还原后 743/0/0，81 result 行，0 warning）、`/private/tmp/qa-m3-gmgn-test.log`（首次全量 743/0/0）、`/private/tmp/qa-m3-gmgn-warn.log`（`-D warnings --no-run` exit 0、0 warning）
- 独立探针：`/private/tmp/qa-m3-gmgn-qa/probe.py`、`probe.log`、`probe-results.json`（78/78）；`js_probe.cjs`、`js-probe.json`；`dotenv_probe.py`、`dotenv-probe.log`（8/8）；`cwd_probe.py`、`cwd-probe.log`（3/3）；`qa_m3gmgn_probe.rs`（4/4）；`js_nokey.cjs`（JS 缺 key 行为佐证）
- Tamper：`/private/tmp/qa-m3-gmgn-qa/tamper.py`、`tamper.log`（10/10 captured，JSON 明细）
- 关键文件 sha256：`gmgn_client.rs` `8bc9a83b…`、`gmgn_wallet_profiles.rs` `566b006d…`、`gmgn_token_forensics.rs` `56c4623e…`、`prod_gateways/gmgn.rs` `955378a1…`、`tests/m3_gmgn_http.rs` `122dff69…`；当前 spec `973f5588…`

## 7. 最终裁决

**M3-T7 GMGN HTTP 传输独立 QA：PASS（范围限定）**。

- 范围：`build-gmgn-wallet-profiles --commit` stage-3 GMGN `GET /v1/user/wallet_stats` 与 `gmgn-token-forensics --fetch-miss` 的真实 HTTP 传输（含安全 curl、429/重试、错误映射/脱敏、缺 key fail-loud、零请求守卫）以及两 CLI 入口的接线。
- 无阻断项；非阻塞项 N1–N8 与诚实剩余（§5）不影响本切片验收，建议在 Gate 3 收口时同步文档状态/specSha 重录并保持残余差异留档。
- **本裁决不构成 Gate 3 完成、不构成真实 182 外网/DB 冒烟结论**；M3 Gate 3 仍待用户审批。
