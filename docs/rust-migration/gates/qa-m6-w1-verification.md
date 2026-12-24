# QA 独立验证报告：M6 `richer-web` W1 核心服务器

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：首次验证 commit `64ebb057a3921d8200f305aa8c1fb976961c61b5`（`feat(rust-web): M6 W1 core server + fixtures (165 cases, 43 static/27 pages parity)`）；**复验 2 针对修复提交 `d1be4c0698a74d96b225ed2b44739b350176b018`（B1–B4 修复 + fixtures 237），见文末「复验 2」**；**复验 3 针对修复提交 `52a1b1f5`（R2 残留修复 + fixtures 307）及 `6acd3f0f`（登记 DIV-M6-007 br 裁定），见文末「复验 3」**；**复验 4 针对修复提交 `4407ac70`（R3-B1/B2 修复 + fixtures 324）**
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md`（sha256 `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`，1594 行，已独立复算一致；rv2，QA 预审复验 3 PASS）
- JS 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 方法：`git archive 64ebb057` 导出隔离快照到 `/tmp/qa-m6-w1`，仅在快照/`/private/tmp` 编译、测试、录制与启动二进制；未修改工作树代码/spec/fixtures，未连 182/DB/外部网络（仅 127.0.0.1 loopback），未 commit。本报告为仓库内唯一新增文件。

## 结论摘要

**总体判定（复验 4 后）：PASS（R3-B1/R3-B2 已闭合，无新阻断项；br 按 DIV-M6-007 非阻断，其余为非阻断遗留）。** 复验 2/3 的全部 blocking 项（B1–B4、R2-B1a/B1b/B1c、R2-B4a/B4b/B4c、R3-B1 `is_fresh` INM/IMS 优先级、R3-B2 静态 `If-Match`/`If-Unmodified-Since` precondition）在 `4407ac70` 上经独立 JS oracle 与真实 loopback 二进制复核全部闭合；fixtures 324/`recorder --check` 字节一致；红线/0 warning/无新依赖通过。非阻断遗留：损坏 Huffman 流的错误文案差异（21/560 fuzz，status 全 500 一致）、`br`（DIV-M6-007 accepted-lead）、`fixture-index`/`ledger` 仍待 PM 同步至 324 与最新状态、首验 §4 spec 文本同步项仍待 Gate 前修订。详见文末「复验 4」。

| 项目 | 结果 | 摘要 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | parity 4 测试函数 / **165 cases** 全过；`w1_unit` **18** 全过；`w1_server` **2** 全过；零 warning。 |
| `cargo build -p richer-web --bin richer-web --offline` | PASS | 二进制产出并真实 loopback 启动冒烟通过。 |
| workspace check / warning | PASS（1 条既有 warning） | `richer-web` `RUSTFLAGS=-D warnings --all-targets` 0 warning；`cargo check --workspace --offline` 仅 `richer-config` `unused dependency richer-core` 1 条既有 manifest warning（本提交未触碰该 crate）。 |
| 生产 src 禁用项 / 纯逻辑注入 / O-15 | PASS | 无 `unwrap(`/`expect(`/`panic!`/`unreachable!`/`SystemTime`/`Date.now`/`.round()`/`unsafe`；仅 `server.rs` 触 socket；无新增外部依赖，`Cargo.lock` 未变；`serde_json` 仅启用既有 `preserve_order`。 |
| Fixtures 独立校验 | PASS | 8 文件 / 165 cases / 165 unique ids；raw_body/body_sha256/length 自洽；27 页模板与 43 静态文件 sha 逐一对得上快照；U/X/D 未录制用例显式 `not_recorded`/`js_baseline`+`divergence`，无静默假通过。 |
| Recorder 重录确定性 | PASS | 在隔离 git 仓库 `/private/tmp/rec-verify` 重跑 `record-web-fixtures.cjs`，8 个 JSON 与提交版 **逐字节一致**；独立 Node 探针不依赖 recorder，62 个可比用例对 fixture **0 diff**。 |
| 真实二进制冒烟 + 反例 | 主路径 PASS / 边缘 FAIL | 48 个 fixture 共享用例、auth/CORS 矩阵、缺失模板 ENOENT、env 优先级、service key 红线与不泄密、默认端口/AnonFallback、HEAD/304/Range 0-9/301/穿越/dotfile/index/query/重复 token/大小写静态/根内非模板路径、chunked/100-continue/keep-alive/pipelining 均匹配；独立边缘矩阵暴露 B1–B4（见下）。 |
| 研发 6 项 spec 差异核对 | 以 JS 基线为准合理；spec 需同步（非阻断） | CORS ACAC 恒 true、静态 `.js` `text/javascript; charset=utf-8`、页面 `Cache-Control: public, max-age=0`/`Accept-Ranges: bytes` 等均与真实 JS 基线一致，Rust/fixtures 正确；属 spec 文本过时，建议 Gate 前修订 spec。 |
| JS 基线 DOM/单测漂移 | PASS（确认基线既有） | `git diff 093732b3..64ebb057 -- src` 为空；`test/` 仅新增 `_test_rust_parity_compare.cjs`；sell-gate smoke 54 通过/4 失败与旧 `?v=` 断言均为基线既有漂移，非迁移引入。 |
| W1 边界与 PM 台账 | 部分待裁/待办 | W2–W8、DB adapter 为 §13 后续切片；`richer-web` 独立二进制可视为 §12.3「等价命令」，但 `richer-cli web` 仅 usage 宣称未接线；压缩/极端数字未被 spec 明确豁免（见 B4）；`fixture-index` 无 web/w1、`ledger` 仍 `implementation pending`。 |

## 1. 测试、构建与静态红线证据

### 1.1 Cargo（快照 `/tmp/qa-m6-w1/rust`，`CARGO_BUILD_JOBS=2 --offline`）

```text
cargo test -p richer-web --offline
  tests/parity.rs        4 passed（w1_all_fixtures / schema+injection / 27 active+5 X / 43 static）
  tests/w1_unit.rs      18 passed
  tests/w1_server.rs     2 passed
  lib/bin/doc-tests      0
cargo build -p richer-web --bin richer-web --offline   Finished（0 warning）
RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline   Finished（0 warning）
cargo check --workspace --offline
  warning: unused dependency `richer-core` -> crates/richer-config/Cargo.toml:8（既有，提交 diff 不涉及 richer-config）
```

- fixture 分布：`health_api.json 11 + injection.json 1 + not_found.json 12 + body_errors.json 13 + static_headers.json 62 + pages.json 32 + auth.json 23 + cors.json 11 = 165`。
- `cargo test -p richer-web --test parity -- w1` 运行 4 个函数全过。

### 1.2 静态红线与依赖（commit 快照）

```text
grep -rnE '\.unwrap\(|\.expect\(|panic!|unreachable!|SystemTime|Date\.now|\.round\(\)|unsafe\b' rust/crates/richer-web/src/
  -> 0 命中
网络符号仅 rust/crates/richer-web/src/server.rs（std TcpListener/TcpStream）；其余模块零网络、零系统时钟：
  App/Auth/W1/Static/Pages 通过 WebClock / WebFs / WebDb / Log trait 注入；time_fmt 纯函数。
cargo tree -p richer-web：richer-core + serde + serde_json(+preserve_order) 及既有 workspace 传递依赖；无新增外部 crate。
git diff 64ebb057^..64ebb057 -- rust/Cargo.lock  -> 空（锁文件未变）。
```

- O-15 合规：未引入 `axum`/`tower-http`/`http`/`reqwest`/`tokio`，更未引入禁用大数/EVM/加密 crate；`server.rs` 用 std socket 作为唯一生产 adapter，纯逻辑零网络/零异步，符合 O-15 的纯逻辑隔离要求。
- `bin/richer_web.rs` 仅使用 `SystemClock`（组合根）与 `StdLogger`；`default_repo_root()` 基于 `CARGO_MANIFEST_DIR` 编译期展开（部署搬运二进制需传 `--repo-root`，见非阻断项）。

### 1.3 启动配置/安全审查 + 真实二进制冒烟

在 `/private/tmp/qa-rust-root`（复制模板/静态/default.json + 临时 `.env`）真实启动 `/tmp/qa-m6-w1/rust/target/debug/richer-web --repo-root ... --host 127.0.0.1`：

| 检查 | 结果 |
|---|---|
| 缺省端口 / `.env` / 进程 env 优先级 | `.env` 无 `WEB_PORT` 且无进程 env → 实际绑定 **3000**；`WEB_PORT=0` → 实际端口打印并回显；进程 env `SUPABASE_URL=http://process.invalid` 覆盖 `.env` 文件值（日志显示 process.invalid）。 |
| `--env-file` / `--repo-root` / `--host` / `--help` | 均生效；`--env-file` 缺失参数、未知参数、非法 `WEB_PORT`、缺 `SUPABASE_URL` 均 fail-fast exit 1 且文案明确。 |
| service key 红线 | 同时给 service/anon 时日志 `db key source=ServiceKey`；仅 anon 时 `AnonFallback`；`/api/supabase-config` 只返回 `SUPABASE_URL`+`SUPABASE_ANON_KEY`（缺失键省略；service key 键不出现在响应）。 |
| 日志不泄密 | 用唯一假值 `SECRET_ENV_456`/`ANON_ENV_456`/`TOKEN_ENV_456` 启动并请求 `?token=TOKEN_ENV_456`：stdout、logs 文件均无任何假值；请求日志路径为 `/health`（不含 query token）。`WebEnv`/`DbConfig` Debug 对 KEY/TOKEN/SECRET/PASSWORD 子串脱敏。 |
| 401/CORS 真实二进制矩阵 | 31 个 auth+CORS 用例：`/api/x` 401 JSON、`/api` 与页面 401 `text/html; charset=utf-8`、`/api/` 401 JSON、`/api/*` 前缀 quirk、静态放行（含 `/staticky` 前缀放行→404、大写 `/STATIC` 不放行→401）、空/错/重复 query token、cookie 命中/错/`?token=bad`+cookie、OPTIONS 预检前置 204、CORS allowed/evil/none 与 ACAO/ACAC/Vary/Allow-Methods/Allow-Headers 全部与 JS 基线一致；`Set-Cookie` 属性顺序/值精确（`api_token=T; Max-Age=604800; Path=/; Expires=...; HttpOnly; SameSite=Strict`）。 |
| 缺失模板 | 删除临时根 `experiments.html` 后 `GET /experiments` → 500 `{"success":false,"error":"ENOENT: no such file or directory, stat '<root>/src/web/templates/experiments.html'"}`，与 JS 基线独立探针文案一致（仅路径长度不同）；带 `Vary: Origin` / `ACAC: true`。 |
| 协议适配 | chunked 正常 JSON → 404；`Expect: 100-continue` → 100 Continue 后 404；同连接流水线两次 GET 均正确响应；50MB+1 实际 http 客户端 → 500 `request entity too large`；HEAD 保留 Content-Length 无 body；keep-alive 复用正常。 |
| 危险路径/边缘反例 | `%2e%2e`、`..%2f`、原始 `../`、双编码、`%00`、`.hidden`、子目录 `index.html`（命中 200）/无 index 404/文件尾斜杠 404/目录 301（含 query）/`/static` 精确 301、大小写 `/STATIC` 200、根内非模板路径 `/web/templates/experiments.html` 404；`//`、`///`、`/health//`、`/experiment//signals`、大小写/trailing slash 页面路由 19 项与 JS 基线逐项一致。 |

## 2. Fixtures 独立校验

- 元数据/一致性（独立脚本，不经过 Rust 测试）：8 文件、165 cases、165 unique id；每 case 具备 `request/env/clock/fake_db/expect`；所有含 `raw_body` 的 case `body_sha256` 与 `body_length` 自洽；`pages.json` 27 个 200 页 sha256 与快照模板逐一相等，5 个 X 页为 404 + `js_baseline` 实录 200 + `divergence: DIV-M6-002`；`static_headers.json` 43 个文件 + 19 个特殊用例，43 个 sha256 与快照文件逐一相等。
- 未录制用例显式性：`not_found.json` 5 个 U 叙事耦合 + `/api/narrative/list` 均为 `js_baseline: {not_recorded: ...}` + `divergence: DIV-M6-002`；D 路由 `/api/experiment/abc/metrics` 为实录 JS `500 getRuntimeMetrics...` + `divergence: DIV-M6-004`，期望 404。无静默假通过；`injection.json` 断言 fake DB 有 state/errors 但 `db_calls: []`（W1 零 DB）。
- Recorder 重录：在 `/private/tmp/rec-verify`（提交快照 + 合成 git 基线 ref + 只读 node_modules 符号链接）独立执行 `node scripts/rust-parity/record-web-fixtures.cjs`，输出 8 文件与 `rust/fixtures/web/w1/*.json` **全部字节相同**（`cmp` 0 diff；counts 11/1/12/13/62/32/23/11）。
- 独立 JS 探针：自写 Node 脚本直接启动快照 `src/web-server.js`（不引用 recorder 逻辑、冻结时钟、raw socket），62 个代表性用例（health/api/supabase-config env 缺失/三态、root Accept、43 类静态与特殊静态、页面、404/方法、auth、CORS、body errors）对 fixture 期望 **0 diff**。另实跑页面头部确认 JS `sendFile` 实际发出 `Cache-Control: public, max-age=0`、`Accept-Ranges: bytes`、`Last-Modified`、`ETag`（后两者被 recorder/OQ-8 排除）。
- Rust 二进制探针：同 48 个共享 fixture 用例 + auth/CORS 矩阵对真实二进制执行，fixture 期望 **0 diff**（Date/动态时钟除外）。

## 3. 阻断项（Blocking）

> 以下均以真实 JS 基线 `093732b3` 为 oracle（spec 开头与 §0 明确「全部行为按 JS 源码逐行核对」，且 §12.3 验收要求「非法 JSON → 500 文案一致」「静态头/字节对拍」）。最小反例均已在隔离快照/二进制上复现。

### B1. 静态 Range 不可满足/非法/反向时的响应与 JS 基线（及固定 500 错误中间件）不符

- **最小反例**：`GET /static/css/style.css`，`Range: bytes=999999-`（以及 `bytes=10-5`、`bytes=abc`）。
- **JS 期望**（独立探针实测 + `send` 抛错经错误中间件）：
  - `bytes=999999-` / `bytes=10-5`：`500`，`Content-Type: text/css; charset=utf-8`，`Content-Range: bytes */15502`，`Content-Length: 49`，body `{"success":false,"error":"Range Not Satisfiable"}`。
  - `bytes=abc`：同样 **500** + `Content-Range: bytes */15502` + 同 body/CL 49（不是 200 整文件）。
- **Rust 实际**：`bytes=999999-`/`bytes=10-5` → `416`，`Content-Range: bytes */15502`，`Content-Length: 0`，空 body；`bytes=abc` → `200` 整文件（`Content-Length: 15502`，无 `Content-Range`）。
- **spec 依据**：§3.3 L481「`Accept-Ranges`/`Content-Length` 等按 `send` 默认」；§3.6 L541 错误中间件固定 500、不读 `err.status/statusCode`；§12.3 L1453「静态 3 类资源头/字节对拍」。
- **修复建议**：`static_files.rs` 在 Range 解析结果为不可满足/非法/反向时走与 `send` 相同的错误路径（返回固定 500 JSON，并保留已设置的 Content-Type/Content-Range 以实现逐位一致），并补 `bytes=999999-`/`bytes=abc`/`bytes=10-5` fixtures；若 Lead 认为应保留 HTTP 416 标准行为，则必须登记 DIV 并同步修订 §3.3/§3.6。

### B2. 多个常见非法 JSON 的 V8 SyntaxError 文案与 JS 基线不一致

- **最小反例 1**：`POST /api/nope`，`Content-Type: application/json`，body `{"a":1,"b":x}`。
  - **JS 期望**：500，`error` = `Unexpected token 'x', "{"a":1,"b":x}" is not valid JSON`。
  - **Rust 实际**：500，`error` = `Unexpected token 'x', ...""a":1,"b":x}" is not valid JSON`（多 `...` 且引号拼接错误）。
- **最小反例 2**：body `1234567890x`。
  - JS：`Unexpected token '1', "1234567890x" is not valid JSON`；Rust：`Unexpected token '1', "1234567890"... is not valid JSON`。
- 其他复现：`{"a":1,"b":]}`、`{"abcdef":1,"g":}` 同样不一致（25 个额外 malformed 探针中 4 个文案 diff；已有 5 个 fixture 文案均过）。
- **spec 依据**：§3.6 L545「错误响应 `error` 文案是契约」；§3.9 L587「记录 JS 错误中间件实际 status/body（body-parser message 文案）」；§12.3 L1453「非法 JSON → 500 文案一致」。`body.rs` 注释亦自述按 V8/body-parser 文案输出。
- **修复建议**：按 V8/body-parser 规则修正 `token_error` 的上下文窗口前缀（短输入/起始位置）与 `strict_syntax_error` 的 `#` 回填；补上述反例 fixture（`body_errors.json`）。

### B3. `express.json`/`express.urlencoded` 基础语义偏差（`+json`、BOM、parameterLimit）

- **B3a `+json` 媒体类型被错误解析**：`POST /api/nope`，`Content-Type: application/vnd.api+json`，body `{bad`。
  - JS 期望：类型不匹配 `express.json` 默认 `application/json` → 跳过解析 → `404 {success:false,error:'Not found'}`（`application/json-patch+json`、`application/merge-patch+json` 同）。
  - Rust 实际：`body_kind` 对所有 `ends_with("+json")` 做 JSON 解析 → `500 Expected property name or '}'...`。
- **B3b UTF-8 BOM JSON 被拒绝**：`POST /api/nope`，`Content-Type: application/json`，body bytes `EF BB BF 7B 7D`（`\ufeff{}`）。
  - JS 期望：body-parser/iconv 去 BOM 后解析成功 → `404 Not found`；Rust 实际：`500 Unexpected token '﻿', "﻿{}" is not valid JSON`。
- **B3c urlencoded 缺默认 `parameterLimit=1000` 报错**：`POST /api/nope`，`Content-Type: application/x-www-form-urlencoded`，1001 个参数 `k0=1&...&k1000=1`。
  - JS 期望：`500 {"success":false,"error":"too many parameters"}`（CL 47）；Rust 实际：`404 Not found`（无上限；1000 个参数两者均 404）。
- **spec 依据**：§3.1 L452-453 指名 `express.json({ limit:'50mb' })` / `express.urlencoded({ extended:true, limit:'50mb' })`；§3.6 错误文案契约；§12.3 非法 JSON 文案一致。
- **修复建议**：`body_kind` 只匹配 `application/json`（与 type-is 默认一致，不匹配 `+json`）；JSON 解析前按 iconv 语义剥离 UTF-8 BOM；urlencoded 解析增加 1000 参数上限并在超限时返回 `too many parameters`；补对应 fixtures。

### B4. 未获 spec 豁免的 body 边界语义（压缩、UTF-16、极端 JSON 数字）——需修复或 Lead 书面裁定

- **gzip/deflate**：`POST /api/nope`，`Content-Type: application/json` + `Content-Encoding: gzip`，body 为合法 gzip(`{"a":1}`) → JS 期望 `404`（express.json 默认 inflate）；Rust 实际 `500 Unexpected token '\u001f'...`（未解压；deflate 同）。
- **UTF-16 charset**：`Content-Type: application/json; charset=utf-16le`，body 为合法 UTF-16LE BOM `{"a":1}` → JS `404`；Rust `500`（`validate_charset` 放行任意 `utf-*`，但正文按 UTF-8 lossy 解析）。
- **极端 JSON 数字**：body `{"a":1e400}` / `{"a":-1e400}` / `{"a":1e309}` → JS `JSON.parse` 成功（`Infinity`）→ `404`；Rust 自定义解析经 `serde_json` 判 `Unexpected number in JSON at position 5 (line 1 column 6)` → `500`。
- **spec 依据**：§3.1/§3.6 以 express 中间件与 JS 错误文案为准；§13 W1 范围为「§2–§3」含中间件；spec 与 §14.3 未将上述三类列入 W1 排除/边界，也无 DIV 登记 → 当前属未登记偏离。
- **裁定/修复建议**：请 Lead 明确其一：①修复（gzip/deflate 需新增压缩依赖，须先补 O-15 依赖批准；UTF-16 解码；自定义数字溢出按 JS Number/Infinity 语义处理）；②或在 spec §3.1/§3.9/§14.3 写明 W1 body 边界豁免并登记 DIV（建议同时补 boundary fixtures 固化）。在完成前按严格对拍口径记为阻断。

## 4. 研发记录「与 spec 冲突或差异」核对（第 4 项）

**总判断：以真实 JS 基线为准合理**——Rust 实现及 fixtures 跟随 JS 实测，而不是跟随 spec 中的过时表述；这些应作为 **非阻断的 spec 同步修订**（建议 Gate 前完成，避免 W2–W8 按旧文写入 fixture）： 

| # | spec 位置 | spec 文句（过时/不精确） | 真实 JS 基线（独立探针实测） | Rust/实现与 fixture | 建议 |
|---|---|---|---|---|---|
| 1 | §3.1 L451/L463 | 不命中/无 Origin → 无 ACAO、无 ACAC；OPTIONS 不命中仅无 ACAO/ACAC | `cors@2.8.6` credentials 无条件输出 **`Access-Control-Allow-Credentials: true` 恒在场**（含无 Origin、未命中 Origin、OPTIONS 不命中；仅 ACAO 按命中回显）；OPTIONS 恒 `Vary: Origin, Access-Control-Request-Headers` + `Allow-Methods` + CL 0 | Rust `cors.rs` 与 `cors.json` 全部按实测；正确 | 修订 §3.1 为「ACAC 恒 true；仅 ACAO 条件回显」 |
| 2 | §3.3 L481 | `.js` → `application/javascript; charset=utf-8`（实测为准） | 独立探针/全部 26 JS fixture：`text/javascript; charset=utf-8` | Rust `mime_type` 与 fixtures 正确 | 修订 §3.3 文案为 `text/javascript; charset=utf-8` |
| 3 | §3.4 L529 | `res.sendFile` 不写 `Cache-Control` | 页面响应实际含 `Cache-Control: public, max-age=0`、`Accept-Ranges: bytes`，另有 `ETag`/`Last-Modified` | Rust `serve_page` 显式设前两者，fixtures 锁定；未发 ETag/Last-Modified（recorder 排除）；正确 | 修订 §3.4 写明 sendFile 实际缓存头；将 ETag/Last-Modified 明确纳入 OQ-8/§3.9 排除项（若未来需条件 GET 另立小任务） |
| 4 | §3.5 L536 | `GET /` 仅写 `302 + Location` 与固定 body | Express `res.redirect` 经 `res.format` 协商：默认 `text/plain` "Found. Redirecting to /experiments"、HTML `<p>...</p>`、不可接受时空 body；恒 `Vary: Accept`（与 CORS 合成 `Vary: Origin, Accept`） | Rust `w1.rs` 实现协商；`health_api.json` 覆盖 3 分支 | 在 §3.5 补协商与 `Vary: Accept` |
| 5 | §3.5 L539/L541、§3.4 L529 等 | `/api/supabase-config` 缺失 env 写法留「null?」；页面缺失模板 500 文案未写全；`/api` 未写 793 bytes 等 | 缺 env **键省略**（`{}`/单键）；缺失模板 `500 ENOENT: no such file or directory, stat '<abs>'`；`/api` 固定 793 字节 raw JSON；`/` `/health` 大小写与 trailing slash 不敏感 | Rust + fixtures 均按实测；正确 | 顺手收紧 spec 文案（移除不确定措辞） |
| 6 | §3.9 L590、§12.3 L1453、§13 | 边界 fixture ②（W6）仍不自洽；`cargo run -p richer-cli -- web` 写成验收命令；W1 fixture 未列 Range 不可满足/BOM/`+json`/参数上限/压缩/极端数字 | W1 实际交付 `richer-web` 独立二进制（`--env-file/--repo-root/--host`）；§12.3 允许「或等价命令」 | 二进制可作等价入口；`richer-cli web` 未接线（见非阻断项） | 修订 §3.9 遗留措辞；明确 `richer-cli web` 归属/接线；将 B1–B4 纳入 W1 fixture 清单 |

> 页面 `Last-Modified`/`ETag`：JS `sendFile` 实发，Rust 未发，二者被 recorder `EXCLUDED_HEADERS` 排除；严格契约 §3.5 OQ-8 仅点名「ETag 具体值、X-Powered-By」，建议把 `Last-Modified`/页面 ETag 一并明确排除（当前 `pages.json` 不含之，Rust 通过）。若未来要求 `If-Modified-Since` 304 行为，需另立需求并补 fixture。

## 5. W1 边界裁定（第 4 项其余问题）

| 边界项 | spec 是否允许 | 核对结论 |
|---|---|---|
| W2–W8 路由/服务 | 允许（§13 明确拆片） | 实现未提前落 W2+；仅 27 页面路由 + 5 核心路由 + `/static`，其余 404；正确。 |
| DB adapter / PostgREST | 允许后置（§13 W1 依赖标「richer-supabase(后续)」） | `UnavailableDb` fail-loud，W1 零 DB 调用（fixture `db_calls: []` 验证）；env/`db_config` service-key 语义先落；正确。 |
| `richer-cli web` | 部分允许（§13 有入口条目；§12.3 允许「等价命令」） | 独立 `richer-web` 二进制已提供且行为完整，可视为等价命令；但 `richer-cli` 的 `usage/status` 宣称 `web`，dispatch 未处理（执行返回未知子命令 exit 2）。建议接线或改文案；非阻断（新二进制已满足启动验收）。 |
| 压缩/解压（gzip/deflate Content-Encoding） | **未明确允许**（spec 未写边界/豁免） | 见 B4；JS inflate 有效，Rust 未解压。修复需新增 crate（O-15 需先批）或 Lead 登记边界/DIV；当前按阻断边界项。 |
| 极端 JSON 数字（1e309/1e400 等） | **未明确允许** | 见 B4；JS 接受为 Infinity，Rust 拒绝 500；W1 无消费 body 的路由，但中间件状态/500 可观测。需 Lead 明确 W1 边界或修复。 |
| `fixture-index.json` / `ledger.json` | — | `fixture-index.json` 检索无 `web/w1`；`ledger.json` `web.backend.status` 仍「implementation pending」；`active-surface.md`/`README.md` M6/W1 状态仍「实现待」。按任务说明属 **PM 待办**，非研发阻断。 |

## 6. JS 基线 DOM/单测漂移核对

- **源码零漂移**：`git diff --name-only 093732b3..64ebb057 -- src` 输出为空（`src/web-server.js`、`src/web/**` 全部 0 行改动）；`config/`、`package.json`、`package-lock.json` 0 改动；`test/` 仅新增 `_test_rust_parity_compare.cjs`（compare.cjs 单测）。
- **sell-gate smoke 4 失败为基线既有**：在提交快照运行 `node scripts/tmp-signals-sell-gate-smoke.cjs` → `54 通过 / 4 失败`。失败根因均与迁移无关：
  - R1/R2：脚本断言路由响应 `version === 'SPT7'`，真实路由返回 **`SPT8`**（7 档 + 7 门，弱庄通过门排首 + 六过滤门），routeJson 前置断言失败连带 R2；
  - S10：脚本夹具仍是 `SPT1` 旧类型行断言，当前注册表为 SPT8；
  - S14d：脚本断言地板市值下跌止损 F 腿位置 `sell_8_1`，当前主包经 T440 拆分后为 `sell_16_1` 等。
  该脚本与 `src/web/static/js/experiment_signals.js` 均未在本提交或基线到本提交之间改动；故为基线既有脚本期望过时。
- **`symbol v531` / 模板版本**：`src/web/templates/experiment_signals.html` 当前为 `experiment_signals.js?v=531`；测试中 19 处断言 v531 与模板一致，另有多处历史测试仍断言 v505/v527 等旧版本号（基线既有漂移，非迁移引入）。无需在 M6 修改前端资产。

## 7. 非阻断遗留与建议

1. **Spec 同步（建议 Gate 前修订，非阻断）**：按 §4 表修订 §3.1（ACAC 恒 true）、§3.3（`.js` MIME）、§3.4（页面 Cache-Control/Accept-Ranges、ETag/Last-Modified 排除）、§3.5（root Accept 协商/Vary Accept、supabase-config 键省略）、§3.9/§12.3 残留措辞；保持「以 JS 基线 + fixture 为准」单一真相。
2. **`richer-cli web`**：`richer-cli` `usage/status` 已宣称 `web` 但 `run_cli` 无分支；建议后续接线转发到 `richer-web` 的启动逻辑，或在 README/usage 标待接入。独立 `richer-web` 二进制已满足 §12.3「等价命令」。
3. **W1 测试硬化**：把 B1–B4 反例固化为 fixtures/单测（Range 不可满足/非法/反向、V8 上下文长输入、BOM、`+json` 2 变体、1001 表单参数、gzip/deflate、utf-16le、1e400）；否则后续改动可能回归。另 `parity.rs:31` 报错文案「expected >= 140」与断言 `>=160` 不一致（纯文案），`pages.rs` 顶部注释「30 baseline page routes / 28 of 32」与实际 27 不符，建议顺手修正。
4. **Logger 细节（非契约）**：`StdLogger` 未读取 `LOG_LEVEL`（始终写 INFO/ERROR），日志目录固定 `<repo_root>/logs` 而 JS 为 cwd `./logs`；spec §2.1 允许复用封装且非 JSON 契约，建议注明或后续统一。
5. **部署**：`default_repo_root()` 基于编译期 `CARGO_MANIFEST_DIR`；移动二进制部署必须显式 `--repo-root`（建议 README 写明）。服务端为每连接一线程、60s 读写超时；本地单实例部署可接受，后续可限并发/做优雅退出。
6. **页面条件缓存**：如未来需要 `If-Modified-Since`/`If-None-Match` 304，需在 `serve_page` 增加 `Last-Modified`/ETag 与条件判断；当前按 OQ-8/recorder 排除，不影响 W1。
7. **PM 台账**：同步 `fixture-index.json`（加入 `rust/fixtures/web/w1` 8 文件/165 cases 及 sha256）、`ledger.json`（`web.backend` W1 状态/M6-T1）、`active-surface.md`/`README.md`/`test-matrix.json` 状态（当前均仍为实现待）。
8. **基线 JS 测试漂移**：sell-gate smoke 4 失败与旧 `?v=` 断言属基线既有；是否单独刷新这些测试由 Lead/PM 另排，不阻塞 M6 W1。

## 8. 结论与复验要求

**FAIL**：实现的主体温（165 fixtures、单位/服务器测试、静态/页面/auth/CORS/health/404、启动/配置/红线/安全、真实二进制协议与主路径）质量良好且可复现；但独立反例在 W1 核心中间件/静态语义上发现 **B1（Range 错误路径）、B2（V8 SyntaxError 文案）、B3（express.json/urlencoded 基础语义）** 三组明确偏离，以及 **B4（压缩/UTF-16/极端数字边界）** 未获 spec 豁免的偏离。建议研发修复 B1–B3，Lead 对 B4 给裁定并把所有反例补入 fixtures；同步修订 §4 所列 spec 差异文本后可快速复验通过。

---

## 9. 复验 2（commit `d1be4c0698a74d96b225ed2b44739b350176b018`：B1–B4 修复 + fixtures 237）

- **对象**：`d1be4c06`（`fix(rust-web): M6 W1 QA B1-B4 (Range send semantics, V8 JSON errors, express body-parser, gzip/UTF-16/1e400) + fixtures 237`）；规格仍为 `web-server-core.md` sha256 `50aab9aa…`（未改，独立复算一致）；改动 13 文件：`richer-web/src/{app,body,inflate,lib,pages,static_files}.rs`、`tests/{support,w1_json_oracle,w1_unit,w1_server}.rs`、`fixtures/web/w1/{body_errors,static_headers}.json`、`scripts/rust-parity/record-web-fixtures.cjs`；`Cargo.toml`/`Cargo.lock` 未改。
- **方式**：`git archive d1be4c06` 隔离快照 `/tmp/qa-m6-w1-r2`；在 `/private/tmp/rec-verify2` 建隔离 git 仓库重跑 recorder；启动快照编译出的真实 `richer-web` 二进制（loopback 临时端口）作 HTTP 对拍；独立 Node/HTTP/raw-socket JS oracle 直接启动快照 `src/web-server.js` 与 Rust 二进制逐例比对；未改代码/spec/fixtures，未连 182/DB/外网，本报告为唯一修改文件。

### 9.1 复验结论摘要

**复验 2 判定：FAIL（残留阻断项；B2/B3 闭合，B1 静态主体与 B4 主体闭合，br 按非阻断待裁）。**

| 项 | 状态 | 证据摘要 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | parity 4 测试函数 / **237 cases**；`w1_json_oracle` 3 函数（内嵌 **600 条** V8 oracle + strict 窗口边界）；`w1_unit` **21**；`w1_server` **3**；全绿零 warning。 |
| 构建 / workspace warning / 依赖红线 | PASS | `cargo build --bin richer-web` 通过；`RUSTFLAGS=-D warnings --all-targets` 0 warning；workspace 仍仅 `richer-config` 既有 1 条 unused-dependency warning；`src` 无 `unwrap(`/`expect(`/`panic!`/`unreachable!`/`SystemTime`/`Date.now`/`.round()`/`unsafe`；仅 `server.rs` 触 socket；`Cargo.lock`/`Cargo.toml` 未改、无新增依赖。 |
| Fixtures 元数据 / 确定性 | PASS | 8 文件 **237 cases**（auth 23 / body_errors 69 / cors 11 / health_api 11 / injection 1 / not_found 12 / pages 32 / static_headers 78），237 unique id；raw_body sha/len、27 页模板 sha、43 静态文件 sha 全对得上；recorder 隔离重录 8/8 **逐字节一致**；U/X `not_recorded` 6 条与 D 路由 `js_baseline` 500 + DIV-M6-004 仍显式保留。 |
| **B1** Range | **部分闭合** | 静态 Range 67 例中 64 例与 JS 一致（合法部分/后缀/开区间/多段合并/越界/不可满足/反向/非法/HEAD/If-Range 非空/INM/IMS/单位/空格/大小写/超大数字）；残留：**页面 sendFile Range 未实现**（`/experiments` 等 206/500 vs 200）、静态空 `If-Range`（206 vs 200）、PNG unsat Range 的 `Content-Type` 缺 `; charset=utf-8`。 |
| **B2** V8 JSON SyntaxError | **闭合** | 首验 25 例 + 新独立 **673 例** HTTP oracle（4 个复杂文档逐 UTF-16 前缀 EOF 截断 + 350 确定性变异 + 119 定向数字/字符串/字面量/位置边界/emoji/换行/空白/BOM 用例）：status+body+ct+cl **0 diff**；600 条内嵌 oracle 全过。 |
| **B3** +json/BOM/parameterLimit/charset | **闭合** | 13 类 Content-Type（含 `+json` 全部 6 变体、`text/json`、space/profile）、8 个 BOM 用例、urlencoded 1/999/1000/1001/1002 + trailing/leading/empty-amp/encoded-&/bare-key、JSON charset 17 变体 + form charset 5 变体：与 JS 全部一致（`+json` 跳过 404、BOM 剥离、>1000 参数 500 `too many parameters`、unsupported charset 文案一致）。 |
| **B4** gzip/deflate/UTF-16/极端数字 | **部分闭合** | 合法/存储/动态/多成员/CRC/ISIZE/Adler/raw deflate/压缩炸弹超限与 UTF-16LE/BE/无 BOM/emoji 错误、1e309/1e400/±0/underflow/400 位整数等 **全部一致**；560 个变异压缩体 fuzz **status diff 0 / Rust 崩溃 0**。残留：gzip 保留 flag/FHCRC 校验缺失、坏头/截断/字典等错误文案、gzip trailing-zero padding、空 `Content-Encoding` 头。 |
| 真实二进制 loopback | PASS（主路径） | `d1be4c06` 二进制真实启动；全部独立 HTTP 矩阵（673+142+67+82+38 等）直连二进制；auth/CORS 31 例、缺失模板 500 ENOENT、静态/页面/404/HEAD/chunked 等主路径通过；`server.rs`/`config.rs`/`auth.rs`/`cors.rs`/`bin` 相对首验未改。 |
| `br` 残留 | **同意非阻断（条件：Lead 书面边界/DIV）** | JS body-parser 支持 brotli（合法 br→404，坏 br→500 `Decompression failed`，空 br→500 `unexpected end of file`）；Rust 统一 500 `unsupported content encoding "br"`。W1 无消费 body 的路由，实现 brotli 需新依赖/大段纯 Rust 解码且 O-15 未批；建议 spec/DIV 明确 W1 边界，W2 消费请求体前再评估。 |

### 9.2 阻断级残留项（最小反例 / 期望 / Rust 实际 / spec 依据）

#### R2-B1a. 页面路由 `res.sendFile` 的 Range（及条件请求）语义未实现

- **最小反例**：`GET /experiments`，`Range: bytes=0-9`。
  - **JS 期望**：`206`，`Content-Type: text/html; charset=utf-8`，`Content-Range: bytes 0-9/19131`，`Content-Length: 10`，body `<!DOCTYPE `；`HEAD /experiments` + 同 Range → 206 / CL 10 / 无 body；`/trader/0xabc` + `Range: bytes=0-4` → 206 / CL 5。
  - **Rust 实际**：`200` 整页（CL 19131 / 8624），无 `Content-Range`。
- **不可满足/非法 Range**：`GET /experiments` + `Range: bytes=999999-` 或 `bytes=abc` → JS `500` JSON `{"success":false,"error":"Range Not Satisfiable"}` + `Content-Range: bytes */19131`；Rust `200` 整页。
- **关联条件请求**：`GET /experiments` / `/token-detail` + `If-None-Match: *` → JS `304` 空 body；`If-Modified-Since: Wed, 21 Oct 2099 ...` → JS `304`；Rust 均 `200` 整页（与页面 ETag/Last-Modified 未实现同源；OQ-8/recorder 排除了 ETag/Last-Modified，若 Lead 维持排除可把条件请求记为 spec 澄清项，但 **Range 未被 OQ-8 排除**）。
- **spec 依据**：§3.4 L529 明确页面走 `res.sendFile`（`send` 语义）；§12.3 L1453 对拍/静态页面语义验收。
- **修复建议**：页面响应复用 `static_files` 的 Range/fresh 逻辑（或抽公共 send 模块），补 `GET/HEAD /experiments` Range 合法/不可满足/非法 与 `If-None-Match` fixtures。

#### R2-B1b. 静态空 `If-Range` 头被当成“存在”从而忽略 Range

- **最小反例**：`GET /static/css/style.css`，`Range: bytes=0-1`，`If-Range: `（空值头）。
  - **JS 期望**：`206`，`Content-Range: bytes 0-1/15502`，CL 2，body `/*`（Node 头值 trim 为空串，send 以 falsy 视作无 If-Range）。
  - **Rust 实际**：`200` 整文件 CL 15502（`req.header("if-range").is_some()` 即当 stale）。
- 注：非空 If-Range（旧/未来日期、强/弱 ETag、`*`、garbage）7 组均与 JS 一致（忽略 Range → 200）。
- **spec 依据**：§3.3 L481「按 send 默认」；R2-B1 修复目标即 If-Range。**修复**：空/仅空白 `If-Range` 视作缺失。

#### R2-B1c. PNG 不可满足 Range 的 500 响应 `Content-Type` 缺 `; charset=utf-8`

- **最小反例**：`GET /static/bsc-logo.png`，`Range: bytes=999999999-`。
  - **JS**：`500`，CT `image/png; charset=utf-8`，CL 49，CR `bytes */104712`，body `{"success":false,"error":"Range Not Satisfiable"}`。
  - **Rust**：同 status/body/CL/CR/Vary/ACAC，但 CT `image/png`（`error_response_with_headers` 保留预设头不补 charset；Express `res.send` 会对缺 charset 的既有类型 `setCharset(..., 'utf-8')`）。
- **spec 依据**：§3.3/§3.6 错误响应头契约。**修复**：错误响应沿用 `res.send` 的 charset 补全规则；补 PNG unsat fixture。

#### R2-B4a. gzip/deflate 坏头校验缺失或错误文案不符

- **保留 FLG 位**：`Content-Encoding: gzip`，合法 body 的 FLG 置 `0x20`（或 `0x80`、`0xFF`）→ JS `500 {"success":false,"error":"unknown header flags set"}`；Rust **未校验保留位，接受并返回 404**。
- **FHCRC 错误**：设置 `FHCRC(0x02)` 且头 CRC 错 → JS `500 header crc mismatch`；Rust **跳过 2 字节不校验，返回 404**（合法 FHCRC 两者均 404；FEXTRA/FNAME/FCOMMENT 合法头两者均 404）。
- **方法/窗口/字典错误文案**：
  - gzip CM=9 或 0 → JS `500 unknown compression method`；Rust `500 incorrect header check`。
  - deflate CM=9 → JS `unknown compression method`；CINFO=8 → JS `invalid window size`；FDICT → JS `Missing dictionary`；Rust 分别 `incorrect header check` / `incorrect header check` / `need dictionary`。
- **spec 依据**：§3.1 L452 `express.json` 语义（body-parser inflate）与 §3.6 L545 错误文案契约；本轮用户明确要求独立验证「坏头」。**修复**：补 FLG 保留位拒绝、FHCRC 校验与对应 Node zlib 文案映射；补 fixtures。

#### R2-B4b. gzip/deflate 截断流错误文案不符

- **最小反例**：对 `zlib.gzipSync('{"a":1}')` 末位切掉 9–16 字节（或 `zlib.deflateSync` 切掉 5–12 字节；以及多成员第二成员截断）。
  - **JS**：`500 {"success":false,"error":"unexpected end of file"}`。
  - **Rust**：`500 {"success":false,"error":"invalid code lengths set"}`（位读取在动态 Huffman 表中断时先报码长错误）。
- 同属 status=500 仅 message 差异，但 §3.6 规定错误文案是契约。**修复**：在动态表/块头读取遇 EOF 时优先报 `unexpected end of file`；补截断 fixtures（当前 fixture 只覆盖切 1 字节）。

#### R2-B4c. gzip trailing-zero padding 与空 `Content-Encoding` 头

- **gzip 尾部零填充**：合法 gzip + 4 字节 `00`（1/2/3/4/5/8/16/64 均测）→ JS `404`（Node zlib 接受尾部零 padding）；Rust `500 incorrect header check`。`gz + zeros + gz` JS 返回首成员结果（404），Rust 500；`gz + gz + zeros` JS 解出多成员后报 JSON trailing（500）而 Rust 报 `incorrect header check`。
- **空/空白 `Content-Encoding` 头**：`Content-Encoding: `（空串或仅空格）→ JS `404`（body-parser 以 falsy 回落 `identity`）；Rust `500 unsupported content encoding ""`。
- **修复**：gzip 多成员解析对全零尾随段按 Node zlib 行为忽略/停止；空/空白编码视作 identity；补 fixtures。

### 9.3 B1–B4 闭合证据（通过项）

- **B2**：673 例独立 HTTP oracle（`/tmp/qa-json-oracle-http.cjs`）覆盖：4 个复杂 JSON 文档逐 UTF-16 前缀 EOF 截断、350 个确定性随机变异（删/插/改/拼接含 emoji/控制字符）、119 个定向用例（`{"a":1,"b":x}`、`1234567890x`、位置 9/10/20/21 边界、`\uD800`/emoji/换行 column、数字字面量 `01/-/1./1e+/0x/NaN/1e400`、字面量拼错、trailing 等）→ JS 与 Rust status/body/CT/CL **0 diff**；内嵌 `w1_json_oracle.rs` 600 条表全过。
- **B3**：142 body 矩阵 + 13 Content-Type 矩阵中 B3 全类 0 diff；含 `application/vnd.api+json` / `json-patch+json` / `merge-patch+json` / `problem+json` / `ld+json` / 大写 +json 跳过解析，`application/json; profile="x"` 仍解析；UTF-8 BOM（valid/bad/only/ws/double/after-ws/array/charset）与 iconv 一致；urlencoded 1000 参数正常 / 1001+ 报 `too many parameters`（含 trailing/leading/空 `&&`/编码 `%26`/裸 key）。
- **B4 通过子集**：gzip/deflate 合法、level 0、动态 JSON、stored、多成员（含空成员）、CRC 错（`incorrect data check`）、ISIZE 错（`incorrect length check`）、deflate Adler 错、坏魔数（`incorrect header check`）、尾部垃圾（`incorrect header check`）、raw deflate（`incorrect header check`）、deflate 尾随数据/空流、gzip 炸弹 50MB+1（`request entity too large`）、FEXTRA/FNAME/FCOMMENT/FHCRC(合法)、UTF-16LE/BE/无 BOM/奇数长度/emoji 与错误位置、极端数字（`1e400/-1e400/1e309/1e308/1.797...e308/1e-400/-0/400/1000位整数/数组嵌套`）全部与 JS 一致。
- **压缩鲁棒性**：560 个变异 gzip/deflate/随机字节 fuzz：`statusDiff=0`、`rustDown=0`、`msgDiff=91`（即 R2-B4b 等文案差异）；`inflate.rs` 无 panic/unsafe/unwrap；输出上限与 `max_out` 生效（炸弹测试）。
- **B1 静态通过子集**：`bytes=0-9/0-/10-/`、后缀、`-0`、超长后缀、EOF 起始、越界 clamp、`bytes=`、`bytes=-`、`bytes=abc`、`bytes=10-5`、多段相邻/非相邻/重叠/反序/一有效一无效、`+0-+1`、`bytes= 0-1`、`items=0-1`、`Bytes=0-9`、十六进制、浮点、前导零、超大数、空白前缀、HEAD Range、PNG 合法 Range、JS Range、`If-Range` 非空 7 类、`If-None-Match:*`、`If-Modified-Since`（静态 lastModified 关闭）、query 等 64 例与 JS 一致。
- **真实二进制 loopback**：`d1be4c06` 二进制在临时 repo root 启动（`WEB_PORT=0` 实际端口 64087）；上述 673/142/67/82/38 组 HTTP 与 auth/CORS 31 例、缺失模板 500 ENOENT、静态字节/头、页面 sha、404、HEAD 均经二进制验证；`server.rs`/`config.rs`/`auth.rs`/`cors.rs`/`bin` 相对 `64ebb057` 无 diff（首验启动/默认端口/AnonFallback/环境优先级/不泄密结论保持）。
- **元数据/台账**：新 fixtures 237（body_errors 69、static_headers 78）重录字节一致；`not_found.json` 6 条 not_recorded + D 路由 js_baseline 仍显式保留；`fixture-index.json` 仍未收录 `web/w1`、`ledger.json` web.backend 仍 `implementation pending`（PM 待办，本轮 commit 未改 docs）。

### 9.4 `br` 非阻断评估（按协调者要求）

- **JS 实际**（独立 HTTP oracle）：`br` 有效 brotli(`{"a":1}`) → `404`；坏 br → `500 {"success":false,"error":"Decompression failed"}`；空 br 体 → `500 unexpected end of file`；urlencoded+br 同样走 `Decompression failed`/EOF 路径。
- **Rust 实际**：统一 `500 {"success":false,"error":"unsupported content encoding \"br\""}`（所有 br 请求）。
- **评估**：**同意按非阻断处理**（前置：Lead 在 spec §3.1/§14.3 或 `divergence.json` 书面明示 W1 不支持 `br`）：①W1 无任何消费 `req.body` 的路由，`br` 仅影响未知路径 404/500 与错误文案；②W2–W8 才可能读 body，届时若前端/客户端发送 br 需重新评估；③纯 Rust brotli 解码器体量大，等价依赖（如 brotli crate）需 O-15 新依赖批准。建议补一条 DIV/边界说明并在 W2 开工前复核；若 Lead 要求当前严格 parity 则升级为阻断。

### 9.5 复验 2 最终判定

**FAIL（需小修后复验 3）**：`d1be4c06` 已闭合 **B2（V8 文案）与 B3（+json/BOM/parameterLimit/charset）**，并修复 **B4 合法/CRC/ISIZE/多成员/raw deflate/UTF-16/极端数字** 与 **B1 静态 Range 主体**；但独立 JS oracle 仍发现 **R2-B1a 页面 sendFile Range 未实现**（status 级 206/500 vs 200）、**R2-B4a gzip 保留 flag/FHCRC 校验缺失**（坏头被接受 404 vs JS 500）、**R2-B4c gzip 尾部零 padding 与空 Content-Encoding 头**（404 vs 500）等 status 级残留，以及 **R2-B1b/B1c/B4b** 头/文案残留。建议研发补齐上述小修（均局部逻辑）并补 fixtures（页面 Range、空 If-Range、PNG unsat CT、gzip flags/FHCRC/截断/trailing zeros/empty CE）；`br` 按非阻断待 Lead 书面边界裁定；spec §4 同步项与 PM 台账仍待办。完成后可快速复验通过。

---

## 10. 复验 3（commit `52a1b1f5` 残留修复 + `6acd3f0f` DIV-M6-007，fixtures 307）

- **对象**：`6acd3f0f`（含祖先 `52a1b1f5c085da99b8c030a945a697840c2dab6a` `fix(rust-web): M6 W1 reverify residual ... + fixtures 307`，`6acd3f0f` 仅 `docs/rust-migration/divergence.json` 新增 DIV-M6-007）；规格仍为 `web-server-core.md` sha256 `50aab9aa…`（未改，独立复算一致）；改动核心：`src/{app,body,inflate,fs,static_files,time_fmt}.rs`、新增 `src/send_range.rs`、`tests/{parity,support,w1_unit,w1_server}.rs`、fixtures `body_errors/pages/static_headers`、`record-web-fixtures.cjs`（新增 `--check`）；`Cargo.toml`/`Cargo.lock` 未改。
- **方式**：`git archive 6acd3f0f` → `/tmp/qa-m6-w1-r3`；隔离仓库 `/private/tmp/rec-verify3` 跑 `recorder --check`；启动快照二进制（`--repo-root /private/tmp/rec-verify3`，loopback 临时端口 54193）与 JS 基线（同一 rec-verify3 文件树，保证 mtime/ETag 可比）逐例 HTTP 对拍；未改代码/spec/fixtures，未连 182/DB/外网，本报告为唯一修改文件。

### 10.1 复验 3 结论摘要

**复验 3 判定：FAIL（复验 2 的全部残留 blocking 已闭合；独立扩展条件矩阵新发现 2 组条件请求残留阻断 R3-B1/R3-B2；br 按 DIV-M6-007 非阻断；另有 corrupt Huffman 文案/PM 同步非阻断）。**

| 项 | 状态 | 证据摘要 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | parity 4 函数 / **307 cases**；`w1_json_oracle` 3（600 条表）；`w1_unit` **22**；`w1_server` **3**；全绿零 warning。 |
| 构建 / warning / 红线 / 依赖 | PASS | 二进制构建通过；`-D warnings --all-targets` 0 warning；workspace 仅既有 `richer-config` 1 条 warning；src 无禁用项、仅 `server.rs` 触 socket；`Cargo.lock`/`Cargo.toml` 未改、无新依赖。 |
| Fixtures / recorder | PASS | 8 文件 **307 cases**（auth 23 / body_errors 110 / cors 11 / health_api 11 / injection 1 / not_found 12 / pages 57 / static_headers 82），307 unique id；`pages.json` 32 模板页（27 提供 + 5 X 404）+25 sendFile/Range/条件用例；`static_headers.json` 43 文件 + 39 特殊；`not_found` 6 条 `not_recorded` + D 路由显式保留；`record-web-fixtures.cjs --check` 输出 `{"ok":true,"check":true,...counts 307}` 字节一致。 |
| **R2 残留 closure** | **全部闭合** | R2-B1a 页面 sendFile Range/条件/HEAD/ETag/Last-Modified/If-Match/If-Range/500；R2-B1b 静态空/空白 If-Range；R2-B1c PNG unsat CT `; charset=utf-8`；R2-B4a gzip/deflate 坏头校验与 zlib 文案；R2-B4b 截断 `unexpected end of file`；R2-B4c trailing-zero padding/空 CE identity —— 均由独立 JS oracle 验证与 JS 一致（细节见 10.2）。 |
| 独立 JSON oracle | PASS | 673 例 HTTP oracle（EOF 截断/350 变异/119 定向）**0 diff**。 |
| 独立编码 oracle | PASS（除 br） | 82 例仅 3 个 br diff；38 例仅 1 个 `ce-form-br` diff；旧 142 body 矩阵仅 4 个 br diff；560 变异压缩 fuzz **statusDiff 0 / rustDown 0**；残余 21 条损坏 Huffman 流错误文案差异（非阻断，见 10.4）。 |
| 独立页面/静态条件矩阵 | **FAIL（2 组新残留）** | 118 例：27 个有效页面 basic 头/字节/ETag/Last-Modified 全 0 diff；页面 Range/HEAD/If-Range/If-Match/If-Unmodified/INM/IMS 单项全 0 diff；但组合条件暴露 R3-B1（INM 优先于 IMS）与 R3-B2（静态 If-Match/If-Unmodified precondition 未实现）。 |
| 真实 loopback / auth / 缺失模板 | PASS | r3 二进制 54193 承载全部矩阵；auth/CORS 31 例通过；缺失模板 500 ENOENT 与 JS 一致；`server.rs/config/auth/cors/bin` 相对复验 2 无 diff。 |
| DIV-M6-007 / br | PASS（非阻断） | `divergence.json` 29 entries 无重复；DIV-M6-007 `accepted-lead (Lead 2026-12-25 W1 boundary)` 内容与实测一致（见 10.4）。 |

### 10.2 复验 2 残留项逐项闭合证据

| R2 项 | 结果 | 独立验证证据 |
|---|---|---|
| **R2-B1a 页面 sendFile** | **闭合** | 27 个 active/U 页面 basic GET：status/CT/CL/Cache-Control/Accept-Ranges/**ETag 精确值**/**Last-Modified**/body 全部与 JS 一致；页面 Range 合法 `0-9`/后缀/开区间/multi-adj（合并 206）/multi-nonadj（200）/不可满足/非法/反向/越界/HEAD（206/500）全部一致；`If-Match: * / exact / stripped-weak / wrong / list / empty / +INM* / +Range`、`If-Unmodified-Since equal/future/past/invalid/+Range`、`If-None-Match exact/list/wrong/star/empty/stripped-weak`、`If-Modified-Since equal/future/past/invalid`、`If-Range etag exact/stripped/weak/wrong/star/substr/date equal/future/past/empty/ws/garbage` 单项全部一致；412→500 `Precondition Failed` JSON（含 ETag/Last-Modified/Cache-Control/AR/CT text/html）与范围错误 500 头/体全部一致。 |
| **R2-B1b 静态空 If-Range** | **闭合** | 静态 `Range: bytes=0-1` + `If-Range: ""` / `"   "` → JS/Rust 均 206 `bytes 0-1/15502`、CL2、body `/*`；非空 7 类仍一致。 |
| **R2-B1c PNG unsat CT** | **闭合** | `GET /static/bsc-logo.png` + `Range: bytes=999999999-` → JS/Rust 均 500、`Content-Type: image/png; charset=utf-8`、CL49、`Content-Range: bytes */104712`（仅 JS 错误 JSON 自动 ETag 属 OQ-8 排除）。 |
| **R2-B4a 坏头** | **闭合** | gzip CM=9/0 → `unknown compression method`；FLG 0x20/0x80/0xFF → `unknown header flags set`；FHCRC 错 → `header crc mismatch`（合法 FHCRC/FEXTRA/FNAME/FCOMMENT 双端 404）；deflate CM9/CINFO8/FDICT → `unknown compression method`/`invalid window size`/`Missing dictionary`；与 JS 全一致。 |
| **R2-B4b 截断** | **闭合** | gzip 切 9–16 字节、deflate 切 5–12 字节、第二成员截断 → 双端 500 `unexpected end of file`；fixtures 含对应 cut cases。 |
| **R2-B4c trailing zeros / 空 CE** | **闭合** | gzip + 0 填充 1/4/16/64 → 双端 404；`gz+zeros+gz` 双端首成员结果；`gz+gz+zeros` 双端 500 trailing JSON 文案一致；`Content-Encoding: ""`/空白 → 双端 404（identity）。 |
| **B2/B3（复验 2）** | 保持闭合 | 673 JSON oracle 0 diff；旧 70 edge/25 V8/67 range/14 page 矩阵 0 diff（忽略 OQ-8 的 JSON 错误自动 ETag）；`ct4` 中唯一 `ct-mergeq` 差异为 raw-socket 在 JS 提前响应未读 body 时的 ECONNRESET 抖动（fixture 与稳健 HTTP oracle 均为双端 404，非真实差异）。 |

### 10.3 新残留阻断项（R3-B1 / R3-B2）

#### R3-B1. `send_range::is_fresh` 的 `If-None-Match` / `If-Modified-Since` 优先级错误（页面 + 静态）

- **根因**：`fresh@` 包在存在 `if-none-match` 时仅据其判定并立即返回（`*` 或 token 匹配 → true；不匹配 → false），完全忽略 `if-modified-since`；`send_range.rs::is_fresh` 在 `if-none-match` 匹配/`*` 后继续落入 `if-modified-since` 判断，旧 IMS（或静态无 Last-Modified）使结果翻为 false。
- **最小反例 1（页面）**：`GET /experiments`，`If-None-Match: W/"4abb-1a2a91b821a"`（当前 ETag）+ `If-Modified-Since: Wed, 21 Oct 2015 07:28:00 GMT`。
  - JS：`304`，无 CT/CL/body（`If-None-Match` 优先）。
  - Rust：`200`，CT `text/html; charset=utf-8`，CL 19131，整页 body。
  - `If-None-Match: *` + 旧 IMS 同样 JS 304 vs Rust 200。
- **最小反例 2（静态）**：`GET /static/css/style.css`，`If-None-Match: *` + **任意有效** `If-Modified-Since`（过去 `Wed, 21 Oct 2015 07:28:00 GMT` 或未来 `Wed, 21 Oct 2099 07:28:00 GMT`）。
  - JS：`304` 空 body（静态 `fresh` 无 etag/last-modified，但 `noneMatch === '*'` 直接 true）。
  - Rust：`200` 整文件 CL 15502（IMS 分支因 `lastModified=None` 返回 false）；带 `Range: bytes=0-1` 时 JS 304 vs Rust 206 CL2 `/*`。
- **spec 依据**：§3.4 L529 页面 `res.sendFile`（`send`/`fresh` 语义）；§3.3 L481 静态 `按 send 默认`；§3.6 错误/状态码契约。
- **修复建议**：按 `fresh` 逻辑在 `is_fresh` 中：`inm` 存在时若 `*` 返回 true；否则取 `etag`（缺失 false）逐 token 匹配并**直接返回**；仅在 `inm` 缺失时评估 `ims`。补页面/静态 `INM+IMS` 组合 fixtures。

#### R3-B2. 静态文件缺少 `send` 的 `If-Match` / `If-Unmodified-Since` precondition 检查

- **最小反例**：`GET /static/css/style.css`
  - `If-Match: *` 或 `If-Match: W/"nope"` → JS `500 {"success":false,"error":"Precondition Failed"}`，CL 47，`Content-Type: text/css; charset=utf-8`，保留 `Cache-Control: public, max-age=0`、`Accept-Ranges: bytes`、Vary/ACAC（静态 `etag:false` → `!etag` 恒 precondition failure）；Rust `200` 整 CSS CL 15502。
  - `If-Unmodified-Since: Wed, 21 Oct 2015 07:28:00 GMT` 或 `Wed, 21 Oct 2099 07:28:00 GMT`（任意合法日期）→ JS `500 Precondition Failed`（静态 `lastModified:false` → `parseHttpDate(undefined)=NaN` → failure）；Rust `200` 整 CSS。
  - 对照：空 `If-Match`、非法日期 `If-Unmodified-Since: garbage` 双端均 200（一致）；页面路径 `If-Match`/`If-Unmodified-Since` 已完整实现且与 JS 一致（见 10.2）。
- **spec 依据**：§3.3 L481「按 `send` 默认」+ §3.6 L541 错误中间件固定 500 + `send` `isPreconditionFailure`（`send/index.js:224-245`）。本项是静态路径独立缺口（页面路径已补）。
- **修复建议**：`static_files::file_response` 在 `is_fresh` 前复用 `send_range::{if_match_failure, if_unmodified_since_failure}`，传入 `etag=None, last_modified=None`；仅当对应头存在且 trim 非空时触发；失败返回 `StaticOutcome::HttpError{message:"Precondition Failed", headers: base_headers}`。补静态 precondition fixtures。

### 10.4 非阻断项与 DIV-M6-007 核对

1. **DIV-M6-007（br）**：`divergence.json` 29 entries / 29 unique，DIV-M6-007 `status: accepted-lead (Lead 2026-12-25 W1 boundary)`；summary 描述「JS express.json 支持 brotli（合法 404、坏体 500 Decompression failed、空 500 unexpected end of file）；Rust W1 统一 500 unsupported content encoding "br"；W1 无消费请求体路由，W2 前再评估」与独立 oracle 实测一致：JS br 合法→404，坏 JSON→500 `Decompression failed`，空体→500 `unexpected end of file`，urlencoded+br→500 `unexpected end of file`；Rust 所有 br 请求→500 `unsupported content encoding "br"`。**非阻断结论成立**（依赖后续 W2 前评估；若要求当前严格 parity 则升级）。
2. **损坏动态 Huffman 流错误文案（21/560 fuzz，status 全 500 一致）**：极端变异压缩体上 JS zlib 报 `invalid bit length repeat` / `invalid literal/lengths set` / `invalid distances set`，Rust 归并为 `invalid code lengths set` / `invalid distance too far back`；无崩溃、无状态码差异、非 fixtures 覆盖路径，建议列为后续可选项（若要求错误文案逐字全量对拍需细化 DEFLATE 校验错误分类）。
3. **raw-socket 抖动说明**：`ct-mergeq` 在 raw 探针中偶发 JS ECONNRESET（JS 在未读 body 时提前响应并关闭），fixture 录制与稳健 HTTP oracle 均确认双端 404；非实现差异。
4. **PM 台账同步**：`fixture-index.json` 当前仍按 237 cases（8 文件）索引 web/w1，未含 307 新增 70 cases；`ledger.json` `web.backend` 仍写「reverify 2 FAIL ... fix/reverify 3 in progress」。需 PM 同步至 307 与最新 QA 状态。
5. **Spec 同步**：规格文件未改（sha 仍 `50aab9aa…`）；首验 §4 列出的 ACAC/静态 MIME/页面 Cache-Control/root 协商等 spec 文本过时项仍待 Gate 前修订；页面 ETag/Last-Modified 现已实现（与 §3.4 原文一致），但 recorder `EXCLUDED_HEADERS` 仍排除二者，独立 oracle 已锁其精确值，建议酌情补 fixtures 或注明 OQ-8 排除范围。

### 10.5 复验 3 最终判定

**FAIL（仅剩 2 组局部条件请求残留，修复后可过）**：`52a1b1f5` 完整闭合复验 2 的全部 R2 残留（R2-B1a/B1b/B1c/B4a/B4b/B4c）与 307 fixtures/`--check`/红线/依赖/真实 loopback；`6acd3f0f` 的 DIV-M6-007 br 裁定与行为一致、非阻断成立。但独立扩展条件矩阵新发现 **R3-B1（`is_fresh` 的 INM/IMS 优先级，页面 INM+旧 IMS 与静态 INM*+任意 IMS 均 JS 304 vs Rust 200/206）** 与 **R3-B2（静态 `If-Match` / `If-Unmodified-Since` 缺 send precondition，JS 500 Precondition Failed vs Rust 200）**，均为小范围局部修复 + 补 fixtures；建议合并为一次小修提交后复验 4，通过即可 Gate。

---

## 11. 复验 4（commit `4407ac70`：R3-B1/B2 修复 + fixtures 324）

- **对象**：`4407ac70963448eb299f638a3f45ac62d5384f86`（`fix(rust-web): M6 W1 R3-B1/B2 (INM priority, static preconditions) + fixtures 324`）；规格仍为 `web-server-core.md` sha256 `50aab9aa…`（未改，独立复算一致）；改动 8 文件：`src/{send_range,static_files}.rs`、`tests/{parity,w1_unit,w1_server}.rs`、fixtures `pages.json`/`static_headers.json`、`record-web-fixtures.cjs`；`Cargo.toml`/`Cargo.lock` 未改。
- **方式**：`git archive 4407ac70` → `/tmp/qa-m6-w1-r4`；隔离仓库 `/private/tmp/rec-verify4` 跑 `record-web-fixtures.cjs --check`；启动快照二进制（`--repo-root /private/tmp/rec-verify4`，loopback 端口 61240）与 JS 基线（同一文件树保证 mtime/ETag 可比）做独立 HTTP/raw oracle 对拍；未改代码/spec/fixtures，未连 182/DB/外网，本报告为唯一修改文件。

### 11.1 复验 4 结论摘要

**复验 4 判定：PASS（R3-B1/R3-B2 闭合，无新 blocking；非阻断遗留见 11.4）。**

| 项 | 状态 | 证据摘要 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | parity 4 函数 / **324 cases**；`w1_json_oracle` 3（600 条表）；`w1_unit` 22；`w1_server` 3；全绿零 warning。 |
| 构建 / warning / 红线 / 依赖 | PASS | 二进制构建通过；`-D warnings --all-targets` 0 warning；workspace 仅既有 `richer-config` 1 条 unused-dependency warning；src 无 `unwrap(`/`expect(`/`panic!`/`unreachable!`/`SystemTime`/`Date.now`/`.round()`/`unsafe`；仅 `server.rs` 触 socket；`Cargo.lock`/`Cargo.toml` 未改，无新依赖。 |
| Fixtures 元数据 / recorder | PASS | 8 文件 **324 cases**（auth 23 / body_errors 110 / cors 11 / health_api 11 / injection 1 / not_found 12 / pages 61 / static_headers 95），324 unique id；`pages.json` 32 模板页（27 提供 + 5 X）+29 sendFile/Range/条件；`static_headers.json` 43 文件 + 52 特殊；`not_found` 6 条 `not_recorded` + D 路由保留；`recorder --check` 输出 `{"ok":true,"check":true,...counts 324}` 字节一致。 |
| **R3-B1 闭合** | PASS | 页面/静态 `If-None-Match` 存在时仅据 INM 决定 fresh 并直接返回、不再看 IMS（`send_range.rs:226-240`）；focused 44 例 + 118 例页面/静态 oracle 全一致（仅 JS JSON 错误自动 ETag 属 OQ-8 排除）。 |
| **R3-B2 闭合** | PASS | 静态 `file_response` 在 `is_fresh`/Range 前复用 `if_match_failure(..., None)` / `if_unmodified_since_failure(..., None)`：`If-Match` 非空/`If-Unmodified-Since` 任意合法日期 → 500 `Precondition Failed` 且保留静态头（`Content-Type text/css; charset=utf-8`/PNG `image/png; charset=utf-8`、Cache-Control、Accept-Ranges、Vary/ACAC、CL47）；空/空白 If-Match、空/非法 IUS → 200；precondition 先于 Range/304/INM。focused 44 例含 PNG/组合 0 diff。 |
| 独立回归 oracle | PASS | JSON 673 例 0 diff；旧 edge70（仅 raw-socket text/json ECONNRESET 抖动，稳健 HTTP 双端 404）/V8 25/range 67/page 14 全 0 真实 diff；enc1 82 仅 3 个 br diff、enc2 38 仅 1 个 br diff；body142 仅 4 个 br diff + 同 raw 抖动；560 压缩 fuzz `statusDiff=0`/`rustDown=0`（21 条 corrupt Huffman 文案差异已知非阻断）。 |
| 真实 loopback / auth / 缺失模板 | PASS | r4 二进制 61240 承载全部矩阵；auth/CORS 31 例通过；缺失模板 `/experiments` → 500 `ENOENT ...`（133 bytes，Vary/ACAC 在）；`server.rs/config/auth/cors/bin` 相对复验 3 无改。 |
| DIV-M6-007 / br | PASS（非阻断） | `divergence.json` 29 entries 无重复；DIV-M6-007 与实测行为一致（详见 11.4）；本提交未改。 |

### 11.2 R3-B1 / R3-B2 闭合独立证据

在 `/private/tmp/qa-r3-residual-oracle.cjs`（独立 Node HTTP oracle，JS 与 Rust 读同一 `rec-verify4` 文件树）44 例 **0 diff**，另 118 例宽矩阵（27 有效页面 basic + 34 页面条件 + 12 If-Range + 20 页面 Range/HEAD + 20 静态条件 + PNG 等）除 5 例 JS JSON 错误响应自动 ETag（Express `res.json` 自动 ETag，OQ-8 明确排除 ETag 具体值）外 **全部一致**：

- **R3-B1（INM 优先）**：
  - 页面 `/experiments`：`If-None-Match: *` / 当前 ETag + `If-Modified-Since`（旧 2015 / 新 2099 / `garbage`）→ 双端 **304**（无 CT/CL/body）；`If-None-Match: W/"nope"` + 未来 IMS → 双端 200；`INM *` + 旧 IMS + `Range: bytes=0-9` → 双端 304；`HEAD` + INM*+旧 IMS → 304；`INM *` + 未来 IMS + `Cache-Control: no-cache` → 双端 200；纯 IMS 旧/新仍分别 200/304。
  - 静态 `/static/css/style.css`：`INM: *` + IMS（2015 / 2099 / garbage）→ 双端 **304**；`INM *` + IMS + `Range: bytes=0-1` → 双端 304；`INM: W/"nope"` + IMS（2099/garbage）→ 双端 200；`/token-detail` 同款 304。
- **R3-B2（静态 precondition）**：
  - `If-Match: *` / `W/"nope"` / `"abc"` / 列表 `W/"a", W/"b"` → 双端 500 `{"success":false,"error":"Precondition Failed"}` CL47；保留 `Content-Type: text/css; charset=utf-8`、`Cache-Control: public, max-age=0`、`Accept-Ranges: bytes`、Vary/ACAC；`If-Match: ""`/空白 → 双端 200。
  - `If-Unmodified-Since` 2015/2099（任意合法日期）→ 双端 500 Precondition Failed；`garbage`/空 → 双端 200。
  - 顺序：`If-Match: *` + Range → 500 Precondition Failed（非 206）；`If-Match: W/"nope"` + `Range: bytes=999999-` → 500 Precondition Failed（非 Range Not Satisfiable）；`If-Unmodified-Since` 旧 + Range → 500 Precondition Failed；`If-Match: bad` + `If-Unmodified-Since: garbage` → 500（If-Match 先）；`If-Match: ""` + IUS past → 500；`If-Match: bad` + `If-None-Match: *` → 500（precondition 先于 fresh）。
  - PNG：`If-Match: bad` / IUS past → 双端 500 Precondition Failed，`Content-Type: image/png; charset=utf-8`（含 charset 补全）；空 If-Match → 200。
  - 页面 `If-Match: bad` + Range unsat → 双端 500 Precondition Failed（页面路径序一致）。

### 11.3 回归与端到端证据

- **Cargo**：`cargo test -p richer-web --offline` → parity 4/4、`w1_json_oracle` 3/3、`w1_server` 3/3、`w1_unit` 22/22、doc 0；`cargo build --bin richer-web` 成功。
- **Fixtures**：324 cases 计数表（auth 23 / body_errors 110 / cors 11 / health_api 11 / injection 1 / not_found 12 / pages 61 / static_headers 95）；`raw_body`/`body_sha256`/`body_length` 自洽、27 模板 sha、43 静态文件 sha 全对得上快照；`recorder --check`（`/private/tmp/rec-verify4`，带 `093732b3` 合成基线 ref）退出 0、counts 324、字节一致；6 条 `not_recorded` 与 D 路由显式保留。
- **独立 oracle**（r4 二进制 61240）：JSON 673 例 0 diff；旧 edge 70 仅 `j-text-json-bad` raw-socket ECONNRESET 抖动（稳健 HTTP 复测 text/json 双端 404）；V8 25 0 diff；range 67 0 diff；page 14 0 diff；enc 82 仅 br 3 diff；enc2 38 仅 `ce-form-br`（br）；body 142 仅 br 4 + `ct-textjson` raw 抖动（稳健 HTTP 双端 404）；560 fuzz `statusDiff=0`、`rustDown=0`、`msgDiff=21`（未变化，见 11.4）；宽矩阵 118 仅 5 例 OQ-8 自动 ETag；focused R3 44 例 0 diff。
- **真实 loopback**：r4 二进制 `--repo-root /private/tmp/rec-verify4 --env-file …`（实际端口 61240）承载全部 HTTP 矩阵；另起 auth 实例（31 例：401 JSON/text、静态放行、重复 token、cookie、OPTIONS/CORS 全部符合首验 fixture）与缺失模板实例（`/experiments` → 500 JSON `ENOENT: no such file or directory, stat '/private/tmp/qa-rust-missing/src/web/templates/experiments.html'`，带 Vary/ACAC）。
- **红线/依赖**：生产 src 禁用项扫描 0 命中；网络仅 `server.rs`；`Cargo.lock`/`Cargo.toml`/workspace 清单未变；`richer-web` `-D warnings` 0 warning；workspace 仅既有 `richer-config` warning。

### 11.4 非阻断遗留（不影响 PASS）

1. **损坏动态 Huffman 流错误文案（21/560 fuzz，status 全 500 一致）**：JS zlib 报 `invalid bit length repeat` / `invalid literal/lengths set` / `invalid distances set`，Rust 归并 `invalid code lengths set` / `invalid distance too far back`；非 fixtures 路径、无状态码差异、无崩溃（`rustDown=0`）；可作后续可选细化。
2. **`br`（DIV-M6-007 accepted-lead）**：实测与登记一致（JS 支持 br：合法 404 / 坏 500 `Decompression failed` / 空 500 `unexpected end of file`；urlencoded+br 500 `unexpected end of file`；Rust 统一 500 `unsupported content encoding "br"`）；W1 无消费 body 路由，W2 前再评估实现/依赖。
3. **PM 台账同步**：`fixture-index.json` 仍索引 web/w1 **237 cases（8 文件）**、`ledger.json` `web.backend` 仍写「W1 implementation 64ebb057+d1be4c06 (237 cases) / reverify 2 FAIL … fix/reverify 3 in progress」；需 PM 更新至 324 cases 与复验 4 PASS。
4. **Spec 文本同步**：spec 未改（sha `50aab9aa…`）；首验 §4 列出的 spec 过时项（CORS ACAC 恒 true、静态 `.js` `text/javascript`、页面 Cache-Control、root 协商等）仍建议 Gate 前修订；页面 ETag/Last-Modified 已实现并独立锁定，recorder 仍按 OQ-8 排除二者，如需 fixtures 断言可后续补充。

### 11.5 复验 4 最终判定

**PASS**：`4407ac70` 完整闭合 R3-B1（`is_fresh` INM 优先、忽略 IMS）与 R3-B2（静态 If-Match/If-Unmodified-Since precondition 与 500 头/体），focused 44 例与宽矩阵 118 例、全部历史回归 oracle、324 fixtures/recorder `--check`、真实 loopback/auth/缺失模板、红线/0 warning/无新依赖全部通过；未发现新 blocking。非阻断遗留仅 corrupt Huffman 文案、br（DIV-M6-007）、PM 台账与 spec 文本同步。
