# QA 独立复验报告：web 生产 curl 失败脱敏 + 录制器 `--only` 边缘 N-新1..6

- **验证人**：rm-qa（独立复验）
- **日期**：2026-12-25
- **验证对象**：main 合并提交 `12e0705834f05f79ec5c7a3fbb5ade860c94e2e5`（`fix(rust-web,rust-parity): sanitize web curl failures (db_http/api_status/ave) + recorder --only edge guards (N-新1..6)`；父提交 `4f2df3548` + 交付分支 `80892cf44` / `fix/web-db-http-curl-safety`）
- **范围限定**：**仅复验**（A）`richer-web` 生产 curl 适配器的失败诊断脱敏与 `curl -K` 临时配置安全；（B）`scripts/rust-parity/record-backtest-rows.cjs` 的 `--only` 边缘 N-新1..6 修复与自动化测试。**不构成 M6 Gate 完成，也不代表 M6 W1–W8 整体验收。**
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-web-curl-safety 12e070583`；全部检查/测试在 `/private/tmp/qa-web-curl-safety` 执行；未改 main、未 push、未触碰 Desktop 仓库（仅临时只读符号链接其 `node_modules` 供 Node 解析依赖，测后已删除）。零真实外网 / 零真实 DB / 零真实 key；loopback HTTP 与 fake `curl` 仅本机；cargo 全部 `--offline`。
- **环境**：macOS Darwin 24.1.0（arm64）；Node `v23.4.0`；系统 `curl 8.9.1`；`rustc 1.100.1 (20ddd0171 2026-11-25)`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；snapshot HEAD `12e0705834f05f79ec5c7a3fbb5ade860c94e2e5`。
- **并行会话说明**：验证期间 main 于收尾时被并行会话推进至 `01648909b`（仅追加 M4 QA 报告 docs：`aedfb7248` / `01648909b`）；`git diff --stat 12e070583 HEAD -- rust/crates/richer-web scripts/rust-parity/record-backtest-rows.cjs rust/fixtures` 为空（目标文件未变）。本复验 snapshot 与报告分支均固定基于 `12e070583`，未改 main。

---

## 0. 结论摘要

**结论：PASS（范围限定：web curl 失败脱敏 + 录制器 `--only` 边缘；不构成 M6 Gate）**

web 三个生产 curl 适配器（`PostgrestCurlDb` / `CurlHttpFetch` / `CurlAveHttp`）失败路径均已改为仅按 curl 退出码映射固定文案，独立 probe 以 fake curl 注入含 URL / Authorization / x-api-key / body secret 的 stderr，确认 message / argv / 日志均不含 secret；真实 curl 的畸形 URL、超时、连接拒绝、正常 loopback 响应均符合预期且无泄漏；`0600` + `create_new` + 不覆盖既有文件/符号链接 + Drop 清理经独立 probe 验证。录制器 N-新1..5 行为修复与 N-新6 测试补齐独立复验通过（32/32 probe），B1/B2 不回归，fixtures 字节未变。tamper 反证（恢复 stderr 透传、去掉 0600）均使既有测试与独立 probe 失败，恢复后全绿。

| 维度 | 结论 | 一句话证据 |
|---|---|---|
| web curl 失败诊断脱敏（3 适配器） | **PASS** | fake curl 输出含 `SECRET_URL/AUTH/HDR/BODY` stderr（exit 3/6/7/22/60/28/signal），message/argv/config 均无 secret；固定文案与错误分类符合预期 |
| 真实 curl loopback / 畸形 URL / 超时 / 拒绝 | **PASS** | 独立 probe 真实 curl 三适配器：畸形 URL 含 secret → `URL 格式非法` 无回显；超时/拒绝/正常 200 与 wire（path/header/body）均正确 |
| `curl -K` 配置安全（0600/create_new/Drop/无 shell/`--noproxy *`/body stdin） | **PASS** | 独立 probe 三适配器验证 0600、既有 0644 文件与符号链接不被覆盖、Drop 清理、body 仅走 stdin、argv 无 URL/key/header/body |
| 原有错误分类/正常 wire 语义不回归 | **PASS** | AVE `ENOTFOUND`/`ECONNREFUSED`/`ERR_CURL`/`ECONNABORTED` + `timeout of Xms exceeded` 保留；W7 timeout → `FetchError::Timeout`；DB timeout `请求超时（超过 N 秒）` 保留 |
| 与 M4 `richer_supabase::curl_transport::curl_failure_message` 同口径 | **PASS（附 N）** | 两份函数源码逐字相同（程序化提取比对 IDENTICAL）；richer-web 无 richer-supabase 依赖，属刻意复制，记 N-1 漂移风险 |
| 其它 web curl 调用点 / 生产接线 | **PASS（附 N）** | `grep curl rust/crates/richer-web/src` 仅 3 适配器 + `check_curl_available`（失败不泄密）；bin 接线 `PostgrestCurlDb` / `CurlHttpFetch` / `CurlAveHttp`；`NoNetworkHttp` 仅默认/测试，记 N-2 |
| 录制器 N-新1 歧义前缀 | **PASS** | `--only bt-t7`/`bt-t5`/`b` 均 exit 1 并列候选且零写入（`--check --only` 同）；精确 id 优先 |
| 录制器 N-新2 子索引缺失 | **PASS** | 目录有其他 fixture 时 fail-loud 不写局部索引/不改 fixture；全新空目录与不存在 `--out` 仍工作 |
| 录制器 N-新3 损坏/缺失索引格式化错误与无部分写入 | **PASS** | 子/父索引损坏或 `fixtures` 非数组均格式化 `invalid ...` 无裸 `SyntaxError`；父缺失/损坏在写入前失败，fixture 未改 |
| 录制器 N-新4 重复选中条目 | **PASS（附 N）** | 子/父索引重复选中条目 `--only`/`--check --only` 均 fail-loud 零写入；非选中重复条目残留见 N-2（记录） |
| 录制器 N-新5 父索引缺失条目插入顺序 | **PASS** | 缺失首/中/末位及多条目同时缺失，`--only` 均按规范 id 位插入，父索引与仓库逐字节一致，全量 `--check` exit 0 |
| 录制器 N-新6 测试覆盖 | **PASS** | `test/_test_rust_parity_record_backtest_rows.cjs` 新增 12b 段覆盖 N-新1..5；PASS exit 0 |
| B1/B2 不回归 | **PASS** | 篡改 fixture → `--check --only` exit 1（drift + sha256 mismatch）→ `--only` 修复逐字节一致 → check exit 0 |
| 自动化测试 / 警告 / 静态扫描 | **PASS** | `cargo test -p richer-web --offline` **181 passed / 0 failed / 0 ignored**；`RUSTFLAGS="-D warnings" cargo check --tests` 0 警告；改动生产无 unwrap/expect/panic/unsafe/SystemTime/.round()；无 Cargo 变更 |
| tamper 反证（stderr 透传 / 去 0600） | **PASS** | 两种 tamper 均令既有测试 + 独立 probe 失败；恢复后全绿 |
| 诚实核对 / 虚假宣称 | **PASS（附 N）** | 重复实现、连接失败文案变更、NoNetworkHttp URL 串、SIGKILL 残留、非选中重复索引等均如实记录；README 未宣称 M6 Gate 完成 |

---

## 1. 环境与基线

```bash
git worktree add --detach /private/tmp/qa-web-curl-safety 12e070583
git -C /private/tmp/qa-web-curl-safety rev-parse HEAD
# 12e0705834f05f79ec5c7a3fbb5ade860c94e2e5
# 父提交：4f2df3548（main 基线）+ 80892cf44（fix/web-db-http-curl-safety）
git diff --stat 4f2df3548 12e070583 -- rust/Cargo.toml rust/Cargo.lock 'rust/*/Cargo.toml'   # 空（无新增 crate/Cargo 变更）
git diff --stat 4f2df3548 12e070583 -- rust/fixtures                                  # 空（fixtures 字节未变）
```

`docs/rust-migration/README.md` 仅追加「M6 安全修复 / 录制器边缘收口附录（2026-12-25…）」；未改 QA 原报告原文；未宣称 M6 Gate 完成。

---

## 2. web curl 安全审计（静态 + 独立 probe）

### 2.1 生产调用点清点

```bash
grep -rn "curl" rust/crates/richer-web/src --include='*.rs'
```

结果：生产 curl 进程调用恰为 **3 处**，均走 `curl_failure_message`：

| 位置 | 适配器 | 失败诊断 | 超时 | 配置/安全 |
|---|---|---|---|---|
| `db_http.rs::run_curl`（L497-532） | `PostgrestCurlDb` | `DbError(curl_failure_message(status.code, timeout_ms, &stderr))` | exit 28 → `请求超时（超过 N 秒）`（与 `timeout_message` 一致） | `0600` `create_new` + 冲突重试 + Drop；URL/headers 进 `-K`，body stdin，`--noproxy *`，`-L` |
| `w7/api_status.rs::CurlHttpFetch::get`（L233-270） | `CurlHttpFetch`（api-status 4 provider） | exit 28 → `FetchError::Timeout`；其余 `FetchError::Message(curl_failure_message(...))` | 保留 `Timeout` 分类 | 同上；`-sS -L --noproxy * -m N -K <cfg> -i` |
| `services/ave_client/base.rs::curl_send_in`（L324-394） | `CurlAveHttp` | exit 28 → `ECONNABORTED` + `timeout of Xms exceeded`；6→`ENOTFOUND`、7→`ECONNREFUSED`、其余→`ERR_CURL`；message 走 `curl_failure_message` | 保留原 timeout 文案 | `0600` `create_new` + Drop；URL/headers 进 `--config`，body stdin，`--noproxy * --max-redirs 21` |

其他 `curl` 命中仅：`bin/richer_web.rs` 启动检查 `check_curl_available()`（`curl --version`，失败文案不含 URL/key）；`curl_safety.rs` 定义；注释。**无未修的生产 curl 调用点。**

`curl_safety.rs::curl_failure_message`（L15-40）：`let _ = stderr;` 仅按退出码匹配固定中文文案（28 超时 / 3 URL 非法 / 2 参数 / 5 代理 / 6 DNS / 7 连接 / TLS 集合 / 传输中断集合 / 其它 `curl 请求失败（exit N）` / None `被信号终止`）；代码中不存在任何 `stderr` 拼接到返回值的路径。`grep -rn "stderr" rust/crates/richer-web/src` 确认仅三适配器捕获后传入该函数（函数忽略）。

### 2.2 独立 probe（临时 Rust 集成测试，测后删除）

在 snapshot 内临时新增 `rust/crates/richer-web/tests/_qa_curl_probe.rs`（未提交，测后删除），仅用 loopback + 临时 fake `curl`（Node 脚本，经 PATH 注入）驱动**生产公开 API**（`PostgrestCurlDb::execute` / `CurlHttpFetch::get` / `CurlAveHttp::send` / 三者 `write_curl_config_file`）。结果：**1 test passed（6.59s）**，覆盖：

1. **fake curl 注入含 secret stderr**：`SECRET_URL_KEY_123456`、`SECRET_AUTH_TOKEN_abcdef`、`SECRET_HDR_KEY_456789`、`SECRET_BODY_PAYLOAD_999`、`Authorization`、`x-api-key`、畸形 `http://[::1/...`；对 exit 3 / 6 / 7 / 22 / 60 / 28 / 被 SIGKILL（code None）：
   - DB：固定文案匹配（`URL 格式非法` / `域名解析失败` / `连接失败` / `curl 请求失败（exit 22）` / `TLS` / `请求超时（超过 2 秒）` / `被信号终止`），不含任何 secret 或 `http://`；
   - W7：exit 28 → `FetchError::Timeout`（无 URL）；其余固定 `Message` 文案，无 secret；
   - AVE：分类 `ENOTFOUND`/`ECONNREFUSED`/`ERR_CURL`/`ECONNABORTED` 正确，timeout 精确 `timeout of 2000ms exceeded`，message 无 secret；
   - 每次失败后 fake curl 记录：argv 无 URL/key/header/body secret；config 模式 `600` 且含 URL/key；返回后 config 已被 Drop 清理。
2. **正常 fake 响应与 wire 捕获**：DB select GET（`-K` + `-X GET`、无 `--data-binary`、config 含完整 URL/key、响应 `[{"id":1}]` 解析）、DB insert POST（body 经 stdin、argv 无 body）、W7 GET（`-sS -L --noproxy * -i -K`、返回 200/`hello`）、AVE POST/GET（`--request POST/GET`、`--max-redirs 21`、`--noproxy *`、`--write-out`、body 仅 stdin、`\n%{http_code}` 解析为 status 200/body）；所有 config 均 0600 且即时清理。
3. **真实 curl（非 fake）**：
   - 畸形 URL 含 secret（`http://[::1/SECRET_PATH_URL_KEY…` + header key）：DB/W7/AVE 均 exit 3 固定 `URL 格式非法` 诊断，无 secret、无 URL 回显；
   - loopback 慢接受（1.6s）超时 1s：DB `请求超时`、W7 `FetchError::Timeout`、AVE `ECONNABORTED` + `timeout of 1000ms exceeded`，均无 secret；
   - 关闭端口连接拒绝：DB/W7 `连接失败`、AVE `ECONNREFUSED` + `连接失败`，均无 secret；
   - 正常 loopback 200：DB 收到 `GET /rest/v1/experiments?select=*` + `apikey` 头并解析行；W7 收到 `GET /health` + `X-API-KEY` 并返回 `200/hello`；AVE 收到 `POST /v2/tokens/t-bsc?tag=a` + `X-API-KEY` + body 并解析 `200/{"ok":true}`（真 curl 消费 `-K` 配置与 stdin body 的端到端证明）。
4. **配置安全**：三适配器分别验证 `create_new`：
   - DB/W7 公开 `write_curl_config_file`：先创建 0644 PREEXISTING 文件于下一序号 `…-0.conf` → 新配置跳过到 `…-1.conf`（0600），既有文件内容/权限保留；预置符号链接指向 victim → 新配置不跟随、victim 内容不变、新配置 0600 且 Drop 清理；
   - AVE 经 fake curl 日志取配置路径：同款预置 0644 文件与符号链接，均被跳过（下一序号）、保留原文件/victim、0600、Drop 清理；
   - 测试结束检查 TMPDIR：仅剩 3 个刻意预置文件 + 3 个刻意符号链接（regular Preexisting / symlink VICTIM），**无任何泄漏的 `richer-web-*.conf`**。
5. **纯函数与直接映射**：DB `build_curl_args` HEAD（`--head`、无 `-X`/`--data-binary`）/POST（`-X POST --data-binary @-`、body 不入 argv）；`curl_failure_message` 对 `[None, 2, 3, 5, 6, 7, 28, 35, 52, 60, 99]` + 含 secret 模拟 stderr 全部无泄漏；`timeout_message(2000) == curl_failure_message(Some(28), 2000, …)`。

> 注：上述临时 probe 文件与 `node_modules` 符号链接在测后、提交前已删除；工作树 `git status --porcelain` 干净。

### 2.3 与 M4 实现对比

程序化提取两函数体并逐字比较：

- `rust/crates/richer-web/src/curl_safety.rs::curl_failure_message`
- `rust/crates/richer-supabase/src/curl_transport.rs::curl_failure_message`

结果：**IDENTICAL（逐字相同）**。`richer-web/Cargo.toml` 不依赖 `richer-supabase`，当前为刻意复制（README/注释声明 Mirror）；共享需要新增 crate 依赖边或抽取纯 crate，超出本次改动范围 → 记 **N-1**（漂移风险，非阻塞；建议未来加源码锁或共享纯函数）。

### 2.4 生产接线 / NoNetworkHttp

- `src/app.rs::WebAppState::new` 默认 `http_client = Arc::new(NoNetworkHttp)`、`ave_http = Arc::new(UnavailableAveHttp)`（测试/内嵌默认）。
- `src/bin/richer_web.rs::startup` 生产显式 `.with_http_client(Arc::new(CurlHttpFetch)).with_ave_http(Arc::new(CurlAveHttp::new()))`，DB 用 `Arc::new(PostgrestCurlDb::new(...))` 并启动 `check_curl_available()`。生产接线正确。
- **N-2**：`NoNetworkHttp::get` 错误文案仍插值 `{url}`（apidance 探针 URL 内嵌 key）。它不是生产路径，但若未来接线回退会用默认 stub 把 URL 暴露到 `/api/api-status` 错误；建议顺手改为固定文案（未阻塞本次）。
- 启动日志 `bin/richer_web.rs` 记录 `db_config.url`（非 key；key 在 `DbConfig::Debug` 中 redacted），非 curl 失败诊断。

### 2.5 静态扫描 / 无新 crate

- 改动生产文件 `curl_safety.rs` / `db_http.rs` / `w7/api_status.rs` / `services/ave_client/base.rs`：`grep -nE "\.unwrap\(|\.expect\(|panic!|unsafe|SystemTime|\.round\(\)"` → **none**（4 文件均 0 命中）。
- `git diff 4f2df3548 12e070583 -- rust/Cargo.toml rust/Cargo.lock 'rust/*/Cargo.toml'` → 空。

---

## 3. 录制器独立复验（N-新1..6 / B1 / B2）

脚本：独立 Node probe（置于 `/tmp`，自建 sandbox 复制 recorder + fixtures + parent，符号链接 src/config/node_modules；测后删除）→ **32/32 PASS**；仓库 `rust/fixtures/backtest/M2-T5T7-rows` 9 fixtures + index + 父索引 `fixture-index.json` 字节与 HEAD 逐字节一致（`git status --porcelain -- rust/fixtures` 空 + `cmp` 逐文件）。关键输出：

| 探测 | 结果（exit / 关键输出） |
|---|---|
| `--only bt-t7` / `bt-t5` / `b`（及 `--check --only` 同） | **exit 1**：`--only ambiguous prefix "bt-t7": matches bt-t7-row-fee-cards-partial-sell-001, bt-t7-row-stats-multi-token-001`（bt-t5 3 候选 / b 9 候选）；无 `wrote`，fixture/index/parent 字节未变 |
| 精确 id（`bt-t5-row-buy-force-sell-001`，同时是其它 id 前缀） | exit 0，`--check OK: selected 1/9 fixtures (bt-t5-row-buy-force-sell-001)…` |
| 子 `index.json` 缺失 + 目录有其他 fixture（并篡改 T5_1） | exit 1：`missing index.json but 9 fixture file(s) exist … (refusing to write partial index)`；未创建索引、fixture 未写 |
| 全新空目录 / 不存在 `--out` | exit 0：`wrote 1 fixture + index (1 indexed)`，仅 1 fixture + index |
| 子索引损坏 `{ bad` / `{"fixtures":"nope"}` | `--only` 与 `--check --only` 均 exit 1：`invalid index.json: …` / `fixtures must be an array`；**无裸 `SyntaxError`**；fixture 与损坏索引原样未写 |
| 父索引缺失 / 损坏 `{ bad` / `fixtures` 非数组 | `--only` 均 exit 1 格式化错误；**fixture 未被部分写入**、父索引仍缺失/原样；`--check --only` 同格式化错误 |
| 重复选中条目（子索引 / 父索引 T5_2 各追加第二条） | `--only` 与 `--check --only` 均 exit 1：`index.json duplicate entry …` / `parent fixture-index.json duplicate entry …`；fixture 未写 |
| 父索引缺失非末位条目 T5_3（及首 T5_1 / 末 T7_2 / 同时缺 T5_1+T5_3+T7_2） | `--only` exit 0；父索引与仓库 baseline **逐字节一致**；全量 `--check` exit 0（`9 fixtures, index byte-identical`） |
| 原 B2/B1 场景（篡改 fixture） | `--check --only` exit 1：`drift …json` + `index entry sha256 mismatch disk …`；`--only` exit 0 `wrote 1 fixture + index (9 indexed)`，fixture/index/parent 恢复与仓库逐字节一致；check exit 0 |
| 残留探测（**非选中**条目重复） | 子索引非选中重复：下次 `--only` 重写索引时静默合并为 1 条（不 fail-loud）；父索引非选中重复：`--only` 不修复、仍 2 条，`--check --only <另一 id>` exit 0 而全量 `--check` exit 1 → 记 **N-6**（README 措辞已限定「选中条目重复」，如实） |

自动化测试：

```bash
ln -s /Users/nobody1/Desktop/Codes/richer-js/node_modules node_modules   # 临时，测后 rm
node test/_test_rust_parity_record_backtest_rows.cjs
# _test_rust_parity_record_backtest_rows PASS   exit 0
node scripts/rust-parity/record-backtest-rows.cjs --check
# [record-backtest-rows] --check OK: 9 fixtures, index byte-identical   exit 0
```

测试文件新增 `12b` 段覆盖 N-新1（歧义前缀/精确 id）、N-新2（缺子索引）、N-新3（损坏子/父索引、父缺失、无部分写入）、N-新4（重复选中子/父条目）、N-新5（缺非末位/末位父条目）；与独立 probe 结论一致。**N-新6（测试覆盖缺口）已闭环。**

---

## 4. 自动化测试 / 检查命令与计数

```bash
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-web-curl-safety/rust/Cargo.toml -p richer-web --offline
# 汇总：181 passed; 0 failed; 0 ignored（所有 test binary 全绿：lib 15、parity 4、w1 3+3+24、w2 2+3+22、
# w3 3+3+16、w4 3+2+21、w5 2+2+8、w6 2+2+12、w7 3+3+9、w8 3+2+9；doc-tests 0）

RUSTFLAGS="-D warnings" cargo check --manifest-path /private/tmp/qa-web-curl-safety/rust/Cargo.toml -p richer-web --tests --offline
# Finished `dev` profile …（0 warnings）
```

新增/相关测试实跑全绿：
- `db_http::tests::{write_curl_config_is_create_new_0600_and_drop_cleans_up, write_curl_config_create_new_skips_preexisting_and_preserves_it, curl_failure_message_maps_exit_codes_without_echoing_stderr}`（lib 内）；
- `w2_unit::db_http_curl_failures_never_leak_secrets_and_map_diagnostics`（畸形 URL / 超时 / 拒绝 / 模拟 stderr）；
- `w7_unit::w7_curl_fetch_failures_never_leak_and_config_is_0600_cleaned_up`（0600/Drop + 畸形/超时/拒绝/正常 loopback）；
- AVE lib：`curl_config_is_create_new_0600_and_drop_cleans_up`、`curl_config_create_new_skips_preexisting_and_preserves_it`、`curl_fake_binary_exit_mapping_and_cleanup`（新固定文案）、`curl_fake_binary_error_never_echoes_stderr_url_auth_or_secret`。
- 计数与 agent 声称一致：**181 passed / 0 failed / 0 ignored**。

---

## 5. tamper 反证

| 篡改 | 预期 | 实测 |
|---|---|---|
| T1：`curl_safety.rs` 顶部恢复 `if !stderr.is_empty() { return stderr.to_string(); }`（模拟旧 stderr 透传） | 安全测试失败 | `--lib curl_fake_binary_error_never_echoes_stderr_url_auth_or_secret` **FAILED**；`w2_unit db_http_curl_failures_never_leak…` **FAILED**（`code=None leaked SECRET_CURL_KEY`）；`w7_unit w7_curl_fetch…` **FAILED**（`leaked SECRET_PATH_KEY_123`）；独立 probe **FAILED**。恢复后全绿 |
| T2：三适配器 `opts.mode(0o600)` → `opts.mode(0o644)` | 0600 测试失败 | `db_http::tests::write_curl_config_is_create_new_0600…` **FAILED**（left 420 / right 384）；`ave …curl_config_is_create_new_0600…` **FAILED**；`w7_unit w7_curl_fetch…` **FAILED**（420 vs 384）；独立 probe **FAILED**（`db cfg mode left 644 right 600`）。恢复后全绿 |

恢复后复核：`git diff --stat` 为空；全量 `cargo test -p richer-web --offline` 重新 **181 passed / 0 failed / 0 ignored**；`RUSTFLAGS="-D warnings" cargo check --tests` 0 警告。

---

## 6. 诚实核对与发现清单

**无阻塞问题（PASS）。** 发现以下非阻塞 / 残留项（多数已在任务/README 如实留档）：

- **N-1（web，重复实现）**：`richer-web::curl_safety::curl_failure_message` 与 `richer-supabase::curl_transport::curl_failure_message` 逐字相同但两份维护（richer-web 不依赖 richer-supabase）；存在未来修改漂移风险。当前同口径，可接受；建议未来抽共享纯 crate 或源码锁测试。
- **N-2（web，NoNetworkHttp URL 串）**：默认/测试 stub `NoNetworkHttp` 错误消息含 `{url}`（apidance URL 含 key）；生产 binary 已接线 `CurlHttpFetch`，当前不可达生产泄漏；README 未提及此 stub 差异。建议固定文案消除接线回退隐患。
- **N-3（web，AVE 控制字符处理差异）**：DB/W7 `curl_config_quote` 显式拒绝 CR/LF/NUL；AVE `curl_quote` 转义控制字符（含 `<0x20` → `\xNN`）。现有调用方 URL 已编码、headers 为固定键/环境 key，未发现可利用注入；但三适配器校验口径不一致，建议统一。
- **N-4（web，文案变化—预期安全差异）**：连接/DNS/URL 错误文案由旧「原样 stderr 或 `curl exited with code N`」改为固定中文诊断（exit 3/6/7 等）；错误**分类**保持（AVE `ENOTFOUND/ECONNREFUSED/ERR_CURL/ECONNABORTED`、W7 `Timeout`、DB timeout 文案逐字保留）。仓库内未发现消费旧 stderr 文案的代码；如外部日志告警按旧英文文案匹配需同步。README 已注明行为差异。
- **N-5（web，DIV-008 残留）**：若 web 进程在 curl 执行期间被 SIGKILL，0600 临时 `-K` 配置可能残留于系统临时目录（无启动清扫）；正常返回/错误/panic 的 Drop 覆盖已由独立 probe 验证。属任务记录既有残余，非本次新增。
- **N-6（录制器，非选中重复条目）**：子索引中非选中 id 重复条目在下次 `--only` 重写索引时会被静默去重（非 fail-loud）；父索引非选中重复条目不被 `--only` 修复且不被 `--check --only <其他 id>` 发现（全量 `--check` exit 1 兜底）。README 明确写「选中条目重复 fail-loud」，与实现一致；如实记录为残留。
- **N-7（录制器，已存在父条目乱序）**：`--only` 对已存在父条目原位更新，不重排既有 M2 顺序；缺失条目按规范 id 位插入（首/中/末/多条均验证）。全量 `--check` 会报 `parent fixture-index.json drift` 兜底；属修复范围之外的边缘。
- **N-8（录制器，环境前提）**：自动化测试沙箱依赖仓库 `node_modules` 存在（可符号链接）；裸检出需先安装依赖（前次报告已记，非本提交引入）。
- **诚实性**：README 未虚假宣称 M6 Gate 完成；181 计数、tamper 结论、N-新1..6 收口范围、错误文案行为差异均与实测一致；`rust/fixtures/**` 字节未变；工作树无临时文件残留（probe 文件、node_modules 链接与临时目录已清理）。

---

## 7. 最终裁定

**PASS（范围限定：web 生产 curl 失败脱敏 + 录制器 `--only` 边缘 N-新1..6；不构成 M6 Gate）。**

- web：3 个生产 curl 适配器失败诊断脱敏闭合；独立 probe 与真实 loopback/畸形/超时/拒绝验证无 secret 泄漏；0600/create_new/Drop/argv/stderr/wire 安全与既有分类语义保持；tamper 反证成立。
- 录制器：N-新1..6 闭合；B1/B2 不回归；独立 32/32 probe + 自动化测试 PASS；fixtures 字节未变。
- 无阻塞缺陷；N-1..N-8 为非阻塞加固/残留，均已如实记录。
