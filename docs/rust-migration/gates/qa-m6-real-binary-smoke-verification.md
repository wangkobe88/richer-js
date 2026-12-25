# QA 独立验证报告：`richer-web` 真实二进制 loopback E2E 冒烟（W1–W8）

- **验证人**：rm-qa（独立验证）
- **日期**：2026-12-25
- **验证对象**：main 合并提交 `485eea1d88aa2d318b0b30c72b92a05390c2e578`（`test(rust-web): real-binary loopback E2E smoke W1-W8 (9 tests, 101 call points, 0 production changes)`；父提交 `0ba2bd742` + 交付分支 `ad3e528be` / `feat/m6-real-binary-smoke`，基线 `c2c20e91a`，`c2c20e91a` 已确认是 `485eea1d8` 祖先）
- **范围限定**：**仅验证**「真实 `richer-web` 二进制 + 临时仓库根 + loopback fake PostgREST/AVE」的零真实外网/零真实 DB/零真实 key 端到端冒烟（`rust/crates/richer-web/tests/w_e2e_binary.rs` 9 tests）及其文档声明。**不构成 M6 Gate 6 完成，也不是完整 M6 E2E / 真实 Supabase / 真实 AVE/apidance/GMGN/ANKR / 浏览器 DOM 验收。**
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m6-smoke 485eea1d8`；全部构建/测试/probe 在 `/private/tmp/qa-m6-smoke` 执行；未改 main、未 push、未触碰 Desktop 仓库；零真实外网/DB/key；cargo 全程 `--offline`。报告分支 `qa/m6-real-binary-smoke` 基于 `485eea1d8`，仅提交本报告。
- **环境**：Darwin 24.1.0（arm64）；macOS 15.1.1（24B91）；系统 `curl 8.9.1`；`rustc 1.100.1 (20ddd0171 2026-11-25)`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`。
- **并行会话说明**：验证期间另一 QA 会话在 `/private/tmp/rm-m5-sigint` 跑 `richer-cli`；与本 worktree/target/端口/临时目录无交集（分别为独立 PID/target/临时端口）。本报告所有计数/结论仅来自 `/private/tmp/qa-m6-smoke`。

---

## 0. 结论摘要

**结论：PASS（范围限定：真实二进制 loopback E2E 冒烟；不构成 Gate 6）**

`485eea1d8` 仅新增 3 个文件（测试 `w_e2e_binary.rs`、spec 文档、README 附录），**0 生产代码改动、0 Cargo/Cargo.lock 改动、0 新 crate**。测试真实 spawn `env!("CARGO_BIN_EXE_richer-web")` 二进制（非进程内 `Server` shortcut），经 `WEB_PORT=0` + stdout `WEB_PORT=<port>` 解析端口，走生产 `PostgrestCurlDb`/`CurlAveHttp`（系统 curl）到 loopback std `TcpListener` fake PostgREST/AVE；临时根/子进程/日志清理与超时实现合理。`cargo test -p richer-web --offline` 连续 **3 次 + 恢复后最终 1 次全绿：196 passed / 0 failed / 0 ignored**（既有 187 + 新增 9；`w_e2e_binary` 9/9，约 0.7s）；`RUSTFLAGS="-D warnings" cargo check --tests -p richer-web --offline` exit 0 无警告。独立编写外部 probe（真实二进制 + 独立 Python loopback fake DB，28 checks 覆盖 19 类未覆盖/边界场景）**28/28 PASS**。tamper 反证 **5/5 被 committed E2E 捕获**（恢复后全绿）；另做 2 项盲区反证，确认 2 处测试盲区（记为 N，非阻塞）。未发现阻塞性缺陷（B=0）。

| 维度 | 结论 | 一句话证据 |
|---|---|---|
| 改动范围 / 无生产改动 / 无新 crate | **PASS** | `git diff 0ba2bd742 485eea1d8 --name-status` 仅 `M README.md`、`A spec`、`A tests/w_e2e_binary.rs`；Cargo/src/fixtures 空 diff |
| 测试真实性（真二进制/真适配器/零外网） | **PASS** | spawn `CARGO_BIN_EXE_richer-web`；生产 `PostgrestCurlDb`/`CurlAveHttp` 经系统 curl 到 127.0.0.1 fake；测试文件无外部域名/真实 key/`#[ignore]`/`unsafe` |
| 测试计数声明 | **PASS（附 N）** | 196 passed/0 failed/0 ignored（187+9）复现；433 条断言宏精确复现；101 = 8 个 W1–W8/auth/anon 测试的 HTTP 请求点，另有 7 次启动 CLI `run_binary_once`（合计 108 测试级调用点），文档「101 个请求/CLI 调用点」略含混（N-4） |
| 覆盖（W1–W8 代表路由/契约/鉴权/安全） | **PASS** | 9 tests 覆盖启动契约、W1–W8 抽样路由、PATCH/POST/DELETE 写库可见、API_TOKEN 矩阵、env 优先级、service/anon key 不外泄、日志脱敏；无空断言/自证循环（抽检均为 status + 关键 body + 请求头/query/body 断言） |
| 独立 probe（未覆盖/边界路由） | **PASS** | 独立脚本 28/28 PASS：OPTIONS CORS、HEAD/尾斜杠/POST `/health`、静态穿越/编码穿越/dotfile/大小写 mount/trailing slash/HEAD/Range/301 query、`/api/ticks` 400/limit=0、`virtualExpId` 非法 500 零 DB、limit/offset clamp、畸形 JSON 精确 V8 文案、API_TOKEN 下 `/api` 精确路径 HTML 401、`/staticfoo` quirk、解析先于鉴权、空 token、日志脱敏 |
| 稳定性 / 并行安全 / 清理 | **PASS** | 4 次全量全绿（含 tamper 恢复后）；临时目录含 PID+SEQ、端口 ephemeral、每栈独立 FakeServer；测后无 `richer-web` 子进程、无 `richer-web-e2e-*`/`qa-m6-probe-*` 目录残留 |
| 警告 / 静态扫描 | **PASS** | `-D warnings` exit 0；生产源禁用模式（unwrap/expect/panic/unreachable/SystemTime/Date.now/.round/unsafe）0 命中；测试文件无 unsafe/ignore/真实域名/真实 secret |
| tamper 反证 | **PASS** | 5/5 捕获（去 `apikey` 头 / 静态短路 / 500→503 / AVE 文案去后缀 / 去静态鉴权放行），均精确失败在预期断言，恢复后全绿 |
| 盲区反证（probe 非阻断发现） | **PASS（附 N）** | 2 项 tamper 未被 E2E 捕获：purge `keepHours` 单位改错仍通过（N-2）；忽略 AVE body `baseURL` 覆盖仍通过（N-1） |
| 诚实边界 | **PASS** | 未做真实 Supabase/PostgREST（RLS/复杂聚合/大批量）、真实 AVE/apidance/GMGN/ANKR/key、真实浏览器 DOM 冒烟、182；未标 Gate 6；spec/README 如实声明 |

---

## 1. 环境与基线

```bash
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m6-smoke 485eea1d8
git -C /private/tmp/qa-m6-smoke rev-parse HEAD
# 485eea1d88aa2d318b0b30c72b92a05390c2e578
git -C /private/tmp/qa-m6-smoke rev-list --parents -n1 485eea1d8
# 485eea1d8… 0ba2bd742… ad3e528be…
git -C /private/tmp/qa-m6-smoke merge-base --is-ancestor ad3e528be 485eea1d8 && echo ok   # ok
git -C /private/tmp/qa-m6-smoke merge-base --is-ancestor c2c20e91a 485eea1d8 && echo ok   # ok（spec 基线声明成立）
git -C /private/tmp/qa-m6-smoke diff 0ba2bd742 485eea1d8 --name-status
# M docs/rust-migration/README.md
# A docs/rust-migration/specs/richer-web/real-binary-e2e-smoke.md
# A rust/crates/richer-web/tests/w_e2e_binary.rs
git -C /private/tmp/qa-m6-smoke diff 0ba2bd742 485eea1d8 --stat -- 'Cargo.toml' 'Cargo.lock' '*/Cargo.toml' 'src/' 'rust/crates/*/src/' 'rust/fixtures/'
# 空：无生产代码、无 Cargo、无 fixtures 改动
```

`ad3e528be` 为交付提交；`485eea1d8` 为合入 main（仅 `README.md` 合并冲突解决：保留并行 M7 草案段 + 追加本交付附录）。`git show --stat 485eea1d8`：3 files changed, 3037 insertions(+)。

---

## 2. 测试真实性独立审阅（`w_e2e_binary.rs`，2961 行）

### 2.1 真实二进制与协议路径

- **真实 spawn**：`RunningBinary::start` 使用 `env!("CARGO_BIN_EXE_richer-web")` + `--repo-root <temp> --env-file <temp>/test.env --host 127.0.0.1`；`WEB_PORT=0` 由 env file 注入；从 stdout 轮询 `WEB_PORT=<digits>` 解析实际端口，再轮询 `/health`（API_TOKEN 开启时接受任意可解析 HTTP 响应，如 401，仅证明监听就绪）。`startup_contracts_*` 用 `run_binary_once` 同样 spawn 同一真实二进制验证 `--help`/错误参数/缺 env/缺配置 fail-fast。
- **生产适配器真实走通**：`src/bin/richer_web.rs::startup` 接线 `PostgrestCurlDb`（`db_http.rs`：`curl -sS -L --noproxy * -m 72 -K <0600 cfg> -i`，URL/headers 入 `-K` 文件、body 走 stdin、`apikey`/`Authorization`/`Accept-Profile`/`Content-Profile`/`Prefer` 由生产 `build_request` 生成）与 `CurlAveHttp`（`ave_client/base.rs`：`--config <0600 cfg>`、`--noproxy *`、`--write-out '\n%{http_code}'`）。测试无任何进程内 DB/AVE shortcut；fake server 收到的请求即 curl 真实 loopback 往返。
- **零真实外网/secret**：fake server 绑定 `127.0.0.1:0`；临时 repo root 的 `config/default.json` 由仓库复制后仅替换 `ave.apiUrl` 为 loopback（`timeout=5000`）；刻意不建 `src/utils/twitter-validation/new-apis.js` 使 `api-status` apidance 分支短路；`ENV_CLEAR_KEYS` 覆盖 richer-web 读取的全部 env 键（`grep` 核实：`SUPABASE_URL/SERVICE_KEY/ANON_KEY`、`API_TOKEN`、`ENCRYPTION_KEY`、`AVE_API_KEY`、`ANKR_WS_URL`、`GMGN_API_KEY`、`WEB_PORT`、`ALLOWED_ORIGINS`、`LOG_LEVEL`、`WEB_BASE_URL`），并额外清理 `GMGN_API_SECRET/GMGN_API_KEY_2/TELEGRAM_BOT_TOKEN`。测试文件内无 `http://`/`https://` 外部域名、无真实 key；`SERVICE_KEY`/`ANON_KEY`/`AVE_API_KEY`/`API_TOKEN` 均为明显合成值 `…SECRET-not-real`。
- **临时根/清理/超时**：`TempRoot` 路径含 PID+原子 SEQ，`Drop` 整树 `remove_dir_all`；`RunningBinary::Drop` `kill`+`wait`+join stdout/stderr 抽干线程（防管道阻塞）；启动等待 15s、`/health` 10s、单请求读/写 15s；`FakeServer::Drop` 置 stop 标志并 join accept 线程（连接线程每连接独立、读/写超时 10s）；stdout/stderr 持续 reader 线程抽干。测试全部日志写 `<temp>/logs`（`StdLogger` 真实创建），不入仓库。
- **稳定性/并行**：每次 `start_stack` 独立 FakeServer + 独立临时根 + 系统分配端口；无跨测试共享可变状态（仅只读 symlink 模板/静态）；`TEMP_SEQ` 原子。重复执行与并行测试（cargo 默认多线程）4 轮全绿；测后无泄漏。

### 2.2 Fake PostgREST/AVE 语义合理性

`std::net::TcpListener` 手写 HTTP/1.1 解析（大小写无关 header、Content-Length、chunked、`Expect: 100-continue`、HEAD 无 body、`Connection: close`），实现 PostgREST 子集：

- 过滤：`eq/neq/gt/gte/lt/lte/ilike/like/in/is/not.is`、简单 `or=(…)`（含 `and()`/`or()` 嵌套）、JSON 路径 `->`/`->>`；排序多列 + `nullsfirst/nullslast`（默认行为与 PostgreSQL 一致：ASC nulls last / DESC nulls first）；`offset/limit`；简单列投影；`single/maybeSingle`（`Accept: application/vnd.pgrst.object+json`，0 或 >1 行返回 406 `PGRST116`）；`Prefer: count=exact` + `Content-Range`；HEAD count；insert/upsert（`on_conflict`、`resolution=ignore-duplicates`/`merge-duplicates`、自动补 `id`/`version`/时间戳）；PATCH/DELETE representation；按表故障注入（`set_failure` 返回 `{code:"XX000",message}`，测试验证上游 500 透传与恢复）。
- 非 `/rest/v1/` 按预置路由表返回（AVE `/v2/tokens/0xaa-bsc`、`/v2/tokens/platform`、`/v2/tokens/0xerr-bsc` 500），记录 method/path/query/小写 headers/body。
- 偏差/限制（文档已如实声明，另见 N-3）：无 RLS/角色/真实 PostgreSQL 类型与约束/索引/触发器、无 join/嵌入资源（投影遇到别名/嵌套表达式回退返回整行）、无复杂聚合/大批量语义、无 `not.eq` 等部分算子；`eq` 不过滤引号包裹值；排序把纯数字字符串按 `f64` 比较（>2^53 大 id 可能失真）；upsert/ignore-duplicates 代码虽实现但本次 9 tests 未实际触达（见 N-3）。

### 2.3 请求记录与断言有效性抽检

- 记录含 method/target/path/query/headers/body；断言真实校验 **status + Content-Type + 关键 body 字段 + fake 收到的请求头/query/body + 写后 GET 可见**，无「只断言 200」空断言，无自证循环（如 W2 列表断言 `apikey=SERVICE_KEY`、`Authorization: Bearer <service key>`、`Accept-Profile: public`、`Prefer` 含 `count=exact`、`select=*`、`order=created_at.desc,id.asc`、`limit/offset`；详情断言 `Accept: application/vnd.pgrst.object+json`、privateKey 脱敏 + `hasPrivateKey:true`、duration=300000；PUT status 断言 `PATCH` query `id=eq.<id>`、body 含 `status/started_at`、`Content-Profile: public`，随后 GET 见 `running/isRunning:true`；策略库 PUT 断言 `PATCH` 同时带 `id=eq.pack-1` 与 `version=eq.1`、body `version:2`，随后 GET 见 version 2；AVE detail 断言 fake 收到 `/v2/tokens/0xaa-bsc`、`x-api-key` 及请求体覆盖 `apiKey`；API_TOKEN 断言 `Set-Cookie` 完整属性、日志不含三密钥与 `?token=` 且确实包含 `GET /api/experiments`（确保日志非空））。
- 小弱项/边界见 §5 N 列表（不影响结论）。

### 2.4 测试计数精确核对

| 项 | 声称 | 独立核对 | 结论 |
|---|---|---|---|
| 测试数 | 9 `#[test]` | `grep` 9 个 + cargo 运行 9 | 一致 |
| 总套件 | 196 passed / 0 failed / 0 ignored | 29 个 result 行求和 = 196/0/0（既有 187 + 新 9） | 一致 |
| 断言数 | 约 433 | `assert!` 74 + `assert_eq!` 359 = **433** | 一致 |
| 调用点 | 101 个请求/CLI 调用点 | **101 个 HTTP 请求调用**（W1–W8 93 + auth 7 + anon 1；不含 json_request 内部转发）+ 启动测试 7 次 `run_binary_once` = 测试级共 **108** 调用点 | 口径略含混，N-4 |

---

## 3. 测试运行与静态检查

### 3.1 测试（`cargo test`，`--offline`）

```bash
source "$HOME/.cargo/env"
cd /private/tmp/qa-m6-smoke
cargo test --manifest-path rust/Cargo.toml -p richer-web --offline
```

- **Run 1（冷构建）**：`196 passed; 0 failed; 0 ignored`；`w_e2e_binary.rs`：`9 passed; 0 failed; 0 ignored; finished in 0.77s`；总耗时 1:10（含编译）。
- **Run 2（热）**：`196 passed; 0 failed; 0 ignored`；`w_e2e_binary` 9/9 ok；约 38s（含既有 parity 套件）。
- **Run 3（tamper 恢复后复核）**：`196 passed; 0 failed; 0 ignored`；9/9 ok。
- **Run 4（盲区反证恢复后最终）**：`196 passed; 0 failed; 0 ignored`；9/9 ok。
- 无 `ignored`、无过滤隐藏；无测试依赖真实环境变量（`ENV_CLEAR_KEYS` 清理后显式注入）。

### 3.2 警告与静态扫描

```bash
RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --tests -p richer-web --offline
# exit 0；Checking richer-web v0.1.0 … Finished（0 warnings）
```

- 生产源禁用模式扫描：`grep -rnE '\bunwrap\(|\bexpect\(|panic!|unreachable!|SystemTime|Date\.now|\.round\(\)|unsafe' rust/crates/richer-web/src` → **0 命中**。
- 新增测试文件扫描：无 `unsafe`/`todo!`/`unimplemented!`/`dbg!`/`#[ignore]`/真实外网 URL/真实 secret；测试 helper 中的 `unwrap/expect/panic!` 仅用于测试自身 fail-loud（可接受）。
- 生产行为一致性：本次未改生产代码；审阅未见真实 binary 与进程内 `Server` 行为不一致。

### 3.3 进程/临时目录清理核对

- 全程 4 次测试 + 独立 probe 后：`ps aux | grep -E 'richer-web|qa-m6-probe|qa-m6-smoke'` → 无残留（仅并行会话 `rm-m5-sigint` cargo，与本任务无关）。
- `${TMPDIR}`/`/tmp` 无 `richer-web-e2e-*`、`qa-m6-probe-*`；无近 30 分钟新生成的 `richer-web-curl-*.conf`（`0600` 临时配置均由 Drop 清理）。
- 观察到若干更早时间戳（09:17–09:28、01:29）的 `richer-web-ave-test-*`/`richer-web-db-http-test-*`/`richer-web-smoke-*` 遗留目录，来自既有单元测试历史运行（非本次 E2E 产生；本次 E2E 的 `richer-web-e2e-*` 均在 `TempRoot::drop` 清除）。

---

## 4. 独立 probe（未覆盖/边界路由；非复用被测 fake server）

脚本 `/tmp/qa-m6-probe.py`（独立 Python stdlib，测后删除）：创建独立临时 repo root + 独立 Python `ThreadingHTTPServer` fake PostgREST（记录请求），spawn 已构建的**真实二进制**（`rust/target/debug/richer-web`，恢复后干净构建），两实例（无 token / `API_TOKEN`），原始 socket 发送请求以保留未规范化路径。结果：**28 PASS / 0 FAIL**。

| # | 场景（均未被 9 tests 直接覆盖或仅覆盖相邻路径） | 核对结果（对照 JS 语义/spec/fixture） |
|---|---|---|
| P1 | `OPTIONS /api/experiments` + 允许 Origin + `ACRH: content-type` | 204、`Content-Length: 0`、ACAO 回显、`ACAM: GET,HEAD,PUT,PATCH,POST,DELETE`、ACAH 回显、ACAC true、`Vary: Origin, Access-Control-Request-Headers`（对齐 `w1/cors.json`） |
| P2 | `OPTIONS` + 不允许 Origin | 204、无 ACAO、ACAC true（cors@2.8.6 实际行为，fixture `w1-cors-not-allowed` 锁定） |
| P3 | `HEAD /health` | 200、空 body、`Content-Length` 等于 GET body 长度、JSON Content-Type |
| P4 | `GET /health/` | 200 `{status:"ok"}`（strip 可选尾斜杠） |
| P5 | `POST /health` | 404 信封 `{"success":false,"error":"Not found"}`（route 仅 GET/HEAD） |
| P6 | 原始路径 `GET /static/../config/default.json` | 404，未泄漏临时 config（穿越拒绝） |
| P7 | `GET /static/%2e%2e/config/default.json` | 404（编码穿越拒绝） |
| P8 | `GET /static/.hidden` | 404（dotfiles ignore） |
| P9 | `GET /STATIC/js/sell_debounce.js` | 200、字节与仓库一致、`text/javascript; charset=utf-8`（挂载大小写不敏感） |
| P10 | `GET /static?x=1` | 301 `Location: /static/?x=1` + CSP 头（query 保留） |
| P11 | `GET /static/js/sell_debounce.js/` | 404（文件带尾斜杠不服务） |
| P12 | `HEAD /static/js/sell_debounce.js` | 200、空 body、Content-Length=文件长度、no-store 三头、无 ETag |
| P13 | `GET /static/css/style.css` + `Range: bytes=0-9` | 206、body 前 10 字节、`Content-Range: bytes 0-9/N`、`Accept-Ranges: bytes` |
| P14 | `GET /api/ticks`（缺 tokenAddress） | 400 `缺少必需参数: tokenAddress`，零 DB 请求 |
| P15 | `GET /api/ticks?tokenAddress=0xaa&limit=0` | 200，`pagination={total:0,limit:1000,offset:0}`（limit 缺省 1000） |
| P16 | `GET /api/experiments?virtualExpId=../evil` | 500 `非法的 virtualExpId 参数`，零 DB 请求（fail-fast 安全字符校验） |
| P17 | `GET /api/experiments?limit=9999&offset=-3` | 200，`limit=500 offset=0`；fake DB 收到 `limit=500&offset=0` |
| P18 | `POST /api/nope` + `Content-Type: application/json` + body `{bad` | 500 精确 V8 文案 `Expected property name or '}' in JSON at position 1 (line 1 column 2)`（body-parser 错误中间件 → 500 JSON） |
| P19 | `GET /static/nope.js` | 404 信封 |
| P20 | API_TOKEN 开启下无 token `OPTIONS /api/experiments` | 204 预检（CORS 在鉴权前短路） |
| P21 | API_TOKEN 下 `GET /api`（精确无尾斜杠） | 401 `text/html; charset=utf-8` 文案（JS `startsWith('/api/')` 不含 `/api` 精确路径，走文本分支） |
| P22 | API_TOKEN 下 `GET /api/experiments` | 401 JSON `{"error":"未授权访问，请在 URL 中添加 ?token=xxx"}`，无 `success` 键 |
| P23 | API_TOKEN 下 `GET /staticfoo` | 404 JSON（JS `req.path.startsWith('/static')` 无段边界放行 → 静态未命中 → 404；忠实复刻 quirk） |
| P24 | API_TOKEN 下无 token `POST /api/nope` 畸形 JSON | **500**（body 解析在鉴权前；非 401） |
| P25 | API_TOKEN 下无 token `GET /static/js/sell_debounce.js` | 200 字节一致（静态放行） |
| P26 | API_TOKEN 下 `GET /experiments?token=`（空串） | 401 text/html |
| P27 | API_TOKEN 下 `GET /api/experiments?token=<token>` | 200 + 完整 `Set-Cookie` + fake DB 收到请求（且为 service key） |
| P28 | 日志脱敏 | stdout/stderr/<temp>/logs 均不含 token/service key、不含 `?token=`，且含 `GET /api/experiments`（证明日志非空） |

结论：边界路由与 JS 语义/spec/fixture 一致；独立 probe 同时验证了真实二进制启动、临时根、日志落盘与 curl→loopback fake DB 通路。

---

## 5. tamper 反证与盲区反证

全部 tamper 在 snapshot 内临时修改生产源 → 跑对应 `--test w_e2e_binary <test>` → 立即恢复备份并确认 `git status` 干净。

### 5.1 committed E2E 捕获（5/5 捕获，独立验证）

| # | Tamper | 目标测试 | 结果（精确失败点） |
|---|---|---|---|
| T1 | `db_http.rs` 删除 `headers.push(("apikey", …))` | `w2_experiments_crud_data_and_upstream_errors_e2e` | **FAIL exit 101**：`w_e2e_binary.rs:1862` assertion failed: left `None`, right `Some("test-service-key-SECRET-not-real")` |
| T2 | `static_files.rs::handle` 开头直接 `return StaticOutcome::NotHandled` | `w1_core_static_pages_and_error_paths_e2e` | **FAIL exit 101**：`w_e2e_binary.rs:1757` left `404` right `200`（静态 JS 404） |
| T3 | `w2/experiments.rs::list_experiments` 上游错误 `500 → 503` | `w2_experiments…` | **FAIL exit 101**：`w_e2e_binary.rs:1992` left `503` right `500` |
| T4 | `services/ave_client/mod.rs` 错误文案去掉 ` - {message}` | `w8_ave_proxy_platform_tokens_and_wallet_analysis_e2e` | **FAIL exit 101**：`w_e2e_binary.rs:2782` left `"API请求失败: 500"` right `"API请求失败: 500 - server broken"` |
| T5 | `auth.rs` 删除 `/static` 鉴权放行分支 | `auth_env_precedence_and_secret_log_hygiene_e2e` | **FAIL exit 101**：`w_e2e_binary.rs:2870` left `401` right `200`（带 token 请求静态资源应放行） |

恢复后重新全量：**196 passed / 0 failed / 0 ignored**（Run 3/4）。

### 5.2 盲区反证（E2E 未捕获 → 记 N）

| # | Tamper | 目标测试 | 结果 | 说明 / 建议 |
|---|---|---|---|---|
| U1 | `w7/events.rs::purge` 把 `keep_hours * 3_600_000.0` 改成 `keep_hours * 1.0`（小时→毫秒单位算错三个数量级） | `w7_events_metrics_and_api_status_no_network_e2e` | **PASS（exit 0）** | **N-2**：测试只断言 DELETE 带 `created_at=lt.<ISO>`、cutoff 含 `T`/`Z`、`deleted==0` 与 purgeAll 后表空；因 JS `delete().select()` 无 count，`deleted` 恒 0，且两步之间无行集断言，切窗算术错误/DELETE 过滤错误均不被 E2E 发现。建议固定一条远古行 + 一条近期行，断言 keepHours 后远古行消失、近期行保留，并断言 cutoff 与 `now - keepHours` 近似相等。 |
| U2 | `w8/ave.rs::body_client` 忽略 body `baseURL`（强制用 config URL） | `w8_ave_proxy_platform_tokens_and_wallet_analysis_e2e` | **PASS（exit 0）** | **N-1**：测试 body 覆盖传入的 `baseURL` 与 config `ave.apiUrl` 是**同一 fake URL**，且断言只找 path `/v2/tokens/0xaa-bsc` + `x-api-key: body-ave-key`；因此只真正验证了 body `apiKey` 覆盖，`baseURL` 覆盖完全未被验证。建议起第二个 fake server/端口或断言请求到达不同 host:port。 |

---

## 6. 覆盖核对与发现清单（B / N）

### 6.1 覆盖核对（对照声称）

- **已核实覆盖**（9 tests 代表性抽样，均有实质断言）：启动契约（`--help`/未知参数/缺值/缺 `SUPABASE_URL`/缺 key 逐字文案/非法 `WEB_PORT`/缺 `config/default.json`）；W1（`/health`、`/` 协商 302、`/api`、`/api/supabase-config` 无 service key、模板字节 + ETag/304、X 页 404、`%ZZ` decode 500、静态 JS no-store 字节、CSS 字节、`/static` 301、`/static/` 404、未知路径 404、HEAD Content-Length 零 body）；W2（列表信封/上游头/排序/分页、详情脱敏/duration/Accept single、trades 四列丢弃 + metadata、signals 无 data 键、PUT status PATCH 落库可见、gang 400 零 DB、D 路由 404、`%ZZ` 500 零 DB、缺失实验 404、上游 500 透传 + 恢复）；W3/W4（策略库 usageCount/腿计数、module-versions、PT333/29 类/normal 兜底、SPT8/usdPerBnb/gates 零 DB、GET/PUT 乐观并发 version 过滤 + PATCH 落库、201 创建、400 校验零 DB、DELETE usageCount 后 404、W4 页面字节、集合列表聚合 tokenCount/synced/pending/tickTotal/eventTotal、详情 tokens、tags 聚合排序、token tags、缺失 404、201 创建 + 列表可见）；W5/W6（wallets id desc/详情、executors 无 auth_token/无密文、缺 `ENCRYPTION_KEY` 明文私钥写 500 逐字文案 + 零 DB、manual-trades、token-holders 聚合/黑名单/creator/category、famous/smart/arb-bot rosters、buy-point-sets/查询/`../evil` 400、ticks withinSeconds、price-series、holder-series、token-ticks/info、trader trades 汇总、两页字节）；W7（events chain 纠正/分页、purge 400/200/lt 查询/purgeAll 清空、model metrics 排序/详情/PGRST116 500、api-status 4 provider 固定序无 key 零 DB/零外网 + 缓存命中、缺 AVE key 500、两页字节）；W8（AVE detail config+env key、body apiKey 覆盖、platform tokens query/requestParams/x-api-key、上游 500 文案、缺参 400 零 AVE、wallet-analysis stats/profiles 200+404/token-count、两页字节）；鉴权/配置（进程 env 覆盖 env file、`ServiceKey`/`AnonFallback` 启动日志、401 JSON/HTML 矩阵、静态放行、`?token=` cookie 属性、cookie 访问页面、错 token/重复 token 401、日志三密钥与 `?token=` 脱敏、anon fallback 请求头全 anon 无 service key）。
- **仍未被二进制 E2E 直接覆盖**（部分由既有 W1–W8 fixture/parity 覆盖，见 N-6）：全部 204 路由的其余部分（如实验创建/更新/删除、钱包/执行器正常写入、manual-trade POST、case token 添加/后台复制、AVE tx/liquidity/kline/wallet 其余端点、profiles POST 等）；CORS 实际响应头矩阵；HEAD/Range/穿越/dotfile/大小写 mount；OPTIONS 鉴权前短路；精确 `/api` 401 HTML；解析先于鉴权错误路径；`/api/ticks` 参数边界与 limit/offset clamp；`virtualExpId` 非法字符；`POST /api/experiments` 合法创建（含 upsert）；curl 临时 `0600` 文件/无 secret argv（既有 curl 安全 QA 用独立 probe 验过，本次 E2E 只断言结果不观测进程 argv/文件权限）。

### 6.2 发现

**B（阻塞）：无。**

**N（非阻塞，均已核实，不影响本次「真实二进制 loopback E2E 冒烟」范围 PASS 判定）：**

- **N-1（盲区，已反证）**：`w8_ave_proxy...` 的 body `baseURL` 覆盖未真正验证（body URL 与 config URL 同一 fake 地址；忽略 body baseURL 的 tamper 仍 PASS）。仅 `apiKey` 覆盖被验证。见 §5.2 U2。
- **N-2（弱断言/盲区，已反证）**：`w7_events...` 对 `DELETE /api/events/purge` 的 `keepHours` 保留窗口算术未验证（仅断言 `lt.` query 参数存在和 cutoff ISO 外形；cutoff 单位算错 tamper 仍 PASS；JS `deleted` 恒 0 因 `.select('id')` 无 count，测试忠实复现该 quirk 但也因此失去删除量信号）。见 §5.2 U1。
- **N-3（fake 语义边界 / 未触达分支）**：fake PostgREST 是子集实现（无 RLS/真实 PG 类型/约束/join/嵌入投影/聚合/大批量；`eq` 不剥引号值；排序纯数字字符串按 f64 可能大整数失真；upsert/ignore-duplicates、复杂 `or`/`ilike`/JSON 路径匹配等分支在本 9 tests 中未被实际请求触发，仅在 fake 代码/既有 fixture 侧覆盖）。文档已声明「fake 仅覆盖子集」，不构成虚报，但读者不应把 fake 通过等同于真实 PostgREST 语义通过。
- **N-4（计数表述）**：文档称「101 个请求/CLI 调用点」；精确核对为 101 个 HTTP 请求调用（W1–W8 93 + auth 7 + anon 1）＋启动测试 7 次二进制 CLI spawn = 108 测试级调用点（`assert!` 74 + `assert_eq!` 359 = 433 断言一致；196=187+9 一致）。建议后续文案写「101 次 HTTP 请求 + 7 次启动 CLI」。
- **N-5（测试健壮性）**：`run_binary_once` 用 `Command::output()` 无超时；若二进制在 `--help`/非法参数路径挂起，测试会无限挂起（`RunningBinary` 已有 15s/10s 上限）。建议加 timeout 或子进程 watchdog。
- **N-6（范围边界/诚实核对）**：本交付仅覆盖真实二进制 loopback 冒烟。**未做**：真实 Supabase/PostgREST（RLS/触发器/真实 numeric/大批量/statement timeout）、真实 AVE/apidance/GMGN/ANKR/真实 key/真实 TLS 与代理、真实浏览器 DOM 冒烟（`tmp-famous-group-tooltip-realdom.cjs` 零 DB 反代方案与三支 `tmp-signals-*` 真实数据方案均未在本次运行）、182/web 实例验收。spec §4/§5 与 README 已如实声明；未标 Gate 6 完成；本 QA 也不标 Gate 6。另：两处日志/进程清理观察均无不一致，0 生产修复结论成立。

---

## 7. 最终结论

**PASS（范围限定：`485eea1d8` 的真实 `richer-web` 二进制 loopback E2E 冒烟，9 tests / 101 HTTP + 7 CLI / 433 断言；不构成 Gate 6）**

- 真实二进制、真实生产 curl 适配器、loopback fake、临时根、子进程/临时目录清理、零真实外网/DB/key、无新 crate、无生产改动、可重复稳定运行、tamper 反证 5/5 均通过独立验证。
- 两处测试弱断言/盲区（N-1 AVE body baseURL、N-2 purge keepHours 算术）及文档计数/健壮性细项（N-3..N-6）记录在案，**不阻塞**本次交付范围；建议后续在 Gate 6 前与真实 DB/浏览器 DOM 冒烟一并补齐或显式裁定。
- 未发现 B；不夸大：未做真实 DB/真实外网/真实浏览器/182，Gate 6 仍需按 README/spec 所列剩余项独立验收。

---

## 8. 复现命令

```bash
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m6-smoke 485eea1d8
source "$HOME/.cargo/env"
cd /private/tmp/qa-m6-smoke
cargo test --manifest-path rust/Cargo.toml -p richer-web --offline
RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --tests -p richer-web --offline
cargo test --manifest-path rust/Cargo.toml -p richer-web --offline --test w_e2e_binary
```
