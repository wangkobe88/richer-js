# richer-web · 真实二进制 loopback E2E 冒烟（Gate 6 缺口补齐交付说明）

> 状态：交付自测（`feat/m6-real-binary-smoke`，基于 `c2c20e91a`）；**未独立 QA、不构成 Gate 6 完成**。真实 DB（Supabase/PostgREST）与真实浏览器 DOM 冒烟仍未做，见 §5/§6。
> 范围：零真实外网 / 零真实 DB / 零真实 key 的 loopback 真实二进制端到端测试，补齐 W1–W8 既有 fixture + 进程内 `Server` 测试与「真实 `richer-web` 二进制绑定端口」之间的缺口。
> 测试文件：`rust/crates/richer-web/tests/w_e2e_binary.rs`（无新增 crate，`Cargo.toml`/`Cargo.lock` 未变）。

## 1. 测试架构（真实二进制 + 临时仓库根 + loopback fake PostgREST/AVE）

- **真实二进制**：集成测试以 `env!("CARGO_BIN_EXE_richer-web")` spawn 生产 `richer-web` 二进制；参数固定 `--repo-root <temp> --env-file <temp>/test.env --host 127.0.0.1`，`WEB_PORT=0` 绑定系统分配的空闲 loopback 端口；从 stdout 启动日志 `WEB_PORT=<port>` 解析实际端口，随后轮询 `/health`（`API_TOKEN` 启用时接受任意可解析 HTTP 响应，如 401，证明监听已就绪）。
- **子进程清理**：stdout/stderr 各由 reader 线程持续抽干（防管道阻塞）；`Drop` 中 `kill` + `wait` + join reader 线程；fake server accept 线程停标志 + join；临时根目录 `TempRoot::drop` 整树删除；全部日志写入临时根 `<temp>/logs`（不污染仓库）。
- **临时仓库根**：`src/web/templates`、`src/web/static` 以 Unix 符号链接指向当前 worktree 真实模板/静态（页面字节对拍真实文件）；`config/default.json` 从仓库复制后仅把 `ave.apiUrl` 改指 loopback fake（`timeout=5000`）；写入合成 `config/rosters/*` 与 `scripts/buy-point/sets/s1*.json`；**刻意不创建 `src/utils/twitter-validation/new-apis.js`**，使 `/api/api-status` 的 apidance 分支走「未配置」短路而零外网。
- **环境隔离**：spawn 前 `env_remove` 清掉继承的 `SUPABASE_* / WEB_PORT / API_TOKEN / ENCRYPTION_KEY / AVE_API_KEY / ANKR_WS_URL / GMGN_* / ALLOWED_ORIGINS / LOG_LEVEL / WEB_BASE_URL` 等；测试通过 `--env-file`（dotenv 契约）或进程 env（优先级测试）显式注入。默认 env file 含 `SUPABASE_URL=<fake>`、`SUPABASE_SERVICE_KEY`、`SUPABASE_ANON_KEY`、`WEB_PORT=0`。
- **fake 服务器（std `TcpListener`，`127.0.0.1:0`）**：
  - HTTP/1.1 请求解析（大小写无关 header、`Content-Length`、`Transfer-Encoding: chunked`、`Expect: 100-continue`、`HEAD` 无 body），响应 `Connection: close` + `Content-Length`。
  - `GET/HEAD/POST/PATCH/DELETE /rest/v1/<table>` 的 PostgREST 子集：过滤 `eq/neq/gt/gte/lt/lte/ilike/like/in/is/not.is`、简单 `or`、多列 `order`（含 `nullsfirst/nullslast`）、`offset/limit`、简单列投影、`single/maybeSingle`（`Accept: application/vnd.pgrst.object+json` 与 0/>1 行 `406 PGRST116`）、`Prefer: count=exact`/`Content-Range`、`HEAD count`、insert/upsert（`on_conflict`/`ignore-duplicates`，自动补 `id`/`version`/时间戳用于 fake 写路由）、update/delete representation；按表注入非 2xx 故障（`set_failure`）。
  - 非 `/rest/v1/` 路径按预置路由表返回（fake AVE `/v2/tokens/...`、`/v2/tokens/platform` 等，含非 2xx 故障注入）。
  - **记录全部请求**（method/target/path/query/小写 headers/body），测试断言 service key `apikey`/`Authorization: Bearer <service key>`、`Accept-Profile/Content-Profile: public`、`Prefer`、query 形状、AVE `x-api-key`、以及写路由的实际 DB 变更（后续 GET 可见）与失败前零 DB 调用。
- **生产适配器真实走通**：`PostgrestCurlDb` → 系统 `curl -K`（0600 临时配置，密钥不入 argv）→ loopback fake；`CurlAveHttp` → 系统 `curl --noproxy *` → loopback fake；`CurlHttpFetch` 在无 key 场景不发起外网请求。

## 2. E2E 覆盖清单（9 个 `#[test]`，101 个请求/CLI 调用点、约 433 条断言）

| 测试 | 切片 | 覆盖路由/场景与关键断言 |
|---|---|---|
| `startup_contracts_help_fail_fast_and_env_loading` | 启动契约 | `--help` exit 0 + usage；未知参数 / `--env-file` 缺值 exit 1；缺 `SUPABASE_URL`、缺 key（逐字 JS 错误文案）、非法 `WEB_PORT`、缺 `config/default.json` 均 fail-fast exit 1 + 文案 |
| `w1_core_static_pages_and_error_paths_e2e` | W1 | `GET /health`（零 DB）；`GET /` 302 协商 text/plain 与 text/html；`GET /api`；`GET /api/supabase-config`（仅 anon、无 service key、零 DB）；`GET /experiments` 模板逐字节 + ETag/Last-Modified/Cache-Control/Accept-Ranges + `If-None-Match` 304；`GET /experiment/abc/signals`；X 页 `/narrative-analyzer` 404；`/experiment/%ZZ/signals` 500 decode；`GET /static/js/sell_debounce.js`（no-store/Pragma/Expires、无 ETag、字节一致）；`GET /static/css/style.css`；`/static` 301；`/static/` 404；未知路径 404 信封；`HEAD /experiments` Content-Length 保留且零 body |
| `w2_experiments_crud_data_and_upstream_errors_e2e` | W2 | `GET /api/experiments`（list 信封 + fake 收到的 service key/`Accept-Profile`/`Prefer: count=exact`/query/order）；`GET /api/experiment/:id`（`Accept: object+json`、privateKey 脱敏、duration）；`GET /api/experiment/:id/trades`（data=trades、B3 四列丢弃、filters）；`GET /api/experiment/:id/signals`（无 data 键、signals/count/metadata）；`PUT /api/experiment/:id/status`（PATCH 落 fake DB 后 GET 可见 running/isRunning）；`POST /api/experiments` `platform=gang` 400 且零 DB；`/api/experiment/:id/metrics` D 路由 404；`GET /api/experiment/%ZZ` 500 零 DB；不存在实验 404；fake `experiments` 500 → 路由 500 JSON 文案透传；清除故障后恢复 200 |
| `w3_w4_strategy_library_and_case_collections_e2e` | W3+W4 | W3：`GET /api/strategy-library`（usageCount/腿计数）、`module-versions`、`point-types?include=condition`（PT333/29 类/normal 兜底 null）、`sell-point-types`（SPT8/gates/usdPerBnb=745）且三注册表零 DB、`GET/PUT/POST/DELETE /api/strategy-library`（乐观并发 version 过滤/PATCH 落库/201 创建+列表可见/缺 name 与 definition 400 零 DB/删除 usageCount 后 404）；W4：`GET /case-collections` 页字节、`GET /api/case-collections` 聚合（tokenCount/synced/pending/tickTotal/eventTotal）、`:id` detail/tokens、`tags` 聚合排序、`tokens/:addr/tags`、缺失集合 404、`POST /api/case-collections` 201 且列表可见 |
| `w5_w6_wallets_charts_rosters_and_sets_e2e` | W5+W6 | W5：`GET /api/wallets`（id desc）、`/api/wallets/:address`、`/api/executors`（SAFE_COLUMNS 不含 auth_token、body 无密文）、**缺 `ENCRYPTION_KEY` 时 `POST /api/executors` 明文私钥写 500 逐字 fail-fast 且零 DB 调用**、`/api/experiment/:id/manual-trades`、`/api/token-holders/:tokenAddress`（快照聚合/黑名单计数/creator/category）；W6：`/api/rosters/{famous,smart-money,arb-bot}-wallets`、`/api/buy-point-sets`、`/api/buy-point-set?set=s1&token=0xaaa`（过滤+signals marks）、`set=../evil` 400、`/api/ticks?withinSeconds=2`、`/api/tokens/price-series`、`/api/tokens/holder-series`、`/api/token-ticks/info`、`/api/trader/:addr/trades`、`/token-ticks` 与 `/trader/:addr` 页字节 |
| `w7_events_metrics_and_api_status_no_network_e2e` | W7 | `GET /api/events`（chain 由 experiments.blockchain 纠正、pagination）；`DELETE /api/events/purge`（400 keepHours=0 / 200 cutoff + fake 收到 `lt.` / purgeAll 清空 fake 表）；`GET /api/model-metrics`（order/nulls/分页）、`/:id` 200、缺失 500 PGRST116 文案；`GET /api/api-status?refresh=1`（无 key/无 new-apis.js：4 provider 固定序、apidance error、ave unconfigured、gmgn/ankr unsupported、零 DB）与缓存命中；`GET /api/platform/tokens` 缺 AVE key 500 零外网；`/monitor`、`/api-status` 页字节 |
| `w8_ave_proxy_platform_tokens_and_wallet_analysis_e2e` | W8 | `POST /api/ave-token/detail`（config `ave.apiUrl` + env `AVE_API_KEY` → loopback fake，断言 `/v2/tokens/0xaa-bsc` 与 `x-api-key`）；body `baseURL`+`apiKey` 覆盖；`GET /api/platform/tokens?tag=`（config URL+env key、requestParams、query 对）；AVE fake 500 → 路由 500「API请求失败: 500 - server broken」；缺 tokenId/tag 400 零 AVE 调用；wallet-analysis `stats`、`profiles/:address` 200/404、`token-count`；`/wallet-analysis` 与 `/platform-tokens` 页字节 |
| `auth_env_precedence_and_secret_log_hygiene_e2e` | 鉴权/配置/脱敏 | 进程 env `SUPABASE_URL` 覆盖 env file 错误值（启动日志显示 fake URL、请求命中 fake）；`API_TOKEN`：`/api/*` 401 JSON（无 success 键）与页面 401 text/html 且零 DB；`/static/*` 认证放行；`?token=` 200 + `Set-Cookie` 属性；cookie 访问页面；错 token / 重复 token 数组 401；stdout/stderr/log 文件均不含 service key/anon key/API token，请求日志不含 `?token=` |
| `anon_key_fallback_parity_e2e` | 密钥回退 | `SUPABASE_SERVICE_KEY=` 空 → 启动日志 `AnonFallback`；fake DB 收到 `apikey`/`Authorization` 均为 anon key 且无 service key |

## 3. 交付自测结果

- `cargo test --manifest-path rust/Cargo.toml -p richer-web --offline`：**196 passed / 0 failed / 0 ignored**（既有 187 + 新增 E2E 9；无 ignored）；新增单文件 `w_e2e_binary` 9/9，全程约 0.7s 测试时间（总套件含既有 parity 约 20s 级）。
- `RUSTFLAGS="-D warnings" cargo check --tests -p richer-web --offline`：**0 warnings**。
- 静态红线扫描 `rust/crates/richer-web/src/`：`unwrap(`/`expect(`/`panic!`/`unreachable!`/`SystemTime`/`Date.now`/`.round()`/`unsafe` **0 命中**；无 `Cargo.toml`/`Cargo.lock` 变更、无新外部 crate；无遗留 `richer-web` 进程与 `richer-web-e2e-*` 临时目录。
- 生产行为：**未发现真实 binary 与进程内测试行为不一致，0 处生产修复**；`ENCRYPTION_KEY` 按既有 OQ-16 契约在加解密使用点 fail-fast（`POST /api/executors` 500 逐字文案、零 DB），进程启动本身不因缺该 key 退出（与既有实现一致）。
- **tamper 反证（4/4 被 committed E2E 捕获，恢复后全绿）**：
  1. `db_http.rs` 去掉 `apikey` header → `w2_experiments...` FAIL（header 断言 `None != Some(SERVICE_KEY)`）。
  2. `static_files.rs` 静态处理直接 `NotHandled` → `w1_core_static_pages...` FAIL（静态 404 != 200）。
  3. `w2/experiments.rs` list 上游错误状态 500→503 → `w2_experiments...` FAIL（503 != 500）。
  4. `services/ave_client/mod.rs` AVE 非 2xx 错误文案去掉 ` - {message}` → `w8_ave_proxy...` FAIL（文案不等）。

## 4. 诚实边界（零 DB / 零外网 / 未做项）

- **零真实数据库**：fake PostgREST 仅覆盖上述子集（无 RLS/角色、无真实 PostgreSQL 类型/约束/索引/触发器、无 join/视图/复杂 JSON 聚合、无大批量分页性能与 statement timeout 语义）；所有断言基于合成小数据，不代表真实 Supabase 数据形状全量（`numeric` 字符串/异常行/RLS 等由既有 fixtures 覆盖）。
- **零真实外网/真实 key**：未连 Supabase/ANKR/AVE/apidance/GMGN；`/api/api-status` 只覆盖「无 key/无 new-apis.js」零外网路径，**未覆盖**真实探活成功/超时/provider 错误响应（由 W7 unit/fixture 的注入 `HttpFetch` 覆盖）；`CurlAveHttp`/`PostgrestCurlDb` 的 loopback 路径真实走通，但未验证真实 TLS/代理/大响应。
- **未做真实浏览器 DOM 冒烟**：现有 `scripts/tmp-signals-*.cjs` 需本机 Chrome + 真实实验/代币数据（真实 DB）或页面内 fetch 桩；本次未跑，且未引入 Playwright 或任何 Rust/cargo 依赖。运行方式见 §6。
- **未做 182 / 真实 web 实例验收**：未在 182 起 web（红线：182 禁起 web），未用真实本地 DB 起 `WEB_PORT=3010` 验证；真实 DB + 浏览器 smoke 留作 Gate 6 前 182/web 测试环境步骤。
- **不标 Gate 6 完成**：本交付仅补齐「真实二进制 + loopback fake PostgREST/AVE 端到端」自测；Gate 6 仍需独立 QA、W4 web 共享 case_collection 交付/QA、W8/W6/W7 残余处置、spec/README 文本同步，以及下述真实 DB/浏览器冒烟。
- **后续可补（非本次范围）**：真实本地 PostgREST/Supabase 只读 smoke（`/api/experiments`、`/api/experiment/:id/signals`、`/api/tokens/*`）；真实浏览器 DOM 冒烟；`richer-web` 真实 TLS/ave 探活路径。

## 5. 真实浏览器 DOM 冒烟运行指引（Gate 6 前 182/web 测试环境步骤）

现有脚本均为 **零 Playwright**：本机 Chrome headless + CDP over WebSocket（硬编码 macOS Chrome 路径 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，Linux/CI 需先改脚本 `CHROME` 路径），或纯 Node DOM stub。**不要引入 Playwright 到 Rust/cargo**。

| 脚本 | 依赖 | 数据/DB 需求 | 指向 Rust `richer-web` 的方式 |
|---|---|---|---|
| `scripts/tmp-signals-five-layer-smoke.cjs` | 纯 Node + 最小 DOM stub；读仓库 `src/web/static/js/experiment_signals.js` | 零 DB/零网络 | 直接用 Rust worktree 文件跑；不走 HTTP，不是二进制/浏览器 E2E |
| `scripts/tmp-famous-group-tooltip-realdom.cjs` | 本机 Chrome + CDP；页面内 fetch 桩；模板 CDN（Chart.js）可达；读仓库真实 `config/rosters/*` | **零 DB**（`/api/*` 页面内打桩；脚本自带仅模板+静态的本地 HTTP 服务） | 将脚本内本地 HTTP 服务的模板/静态响应改为反代到 Rust 实例（`http://127.0.0.1:<WEB_PORT>`，或直接令 Rust `--repo-root` 指向仓库根），保持 `/api/*` 页面内 fetch 桩不变；其余断言不变 |
| `scripts/tmp-signals-window-ticks-smoke.cjs` | 本机 Chrome + CDP；真实 `fetch(baseUrl)` | **需真实 web 实例 + 实验/代币数据**（信号、trades、ticks、experiment_tokens/token_profiles 等；缺省实验 `a890427c-…` 为历史清理前 id，须显式传本地测试 `expId`） | 起 Rust 实例：`richer-web --repo-root <repo> --env-file <env> --host 127.0.0.1`，env 设 `WEB_PORT=<port>`、`SUPABASE_URL`/`SUPABASE_SERVICE_KEY` 指向**本地真实 DB 或本地 fixture PostgREST**、按需 `ENCRYPTION_KEY`/`AVE_API_KEY`；然后 `node scripts/tmp-signals-window-ticks-smoke.cjs http://127.0.0.1:<port> <expId>` |
| `scripts/tmp-signals-trade-focus-smoke.cjs` | 同上 | 同上（另需成交记录与 ticks 覆盖窗口；传显式 `expId` + `tokenAddress`） | 同上 `node scripts/tmp-signals-trade-focus-smoke.cjs http://127.0.0.1:<port> <expId> <tokenAddress>` |
| `scripts/tmp-signals-leg-lookup-realdom.cjs` | 同上 | 同上（需带腿信号与策略库可查；必传 `expId`/`tokenAddress`） | 同上 `node scripts/tmp-signals-leg-lookup-realdom.cjs http://127.0.0.1:<port> <expId> <tokenAddress>` |

结论：`tmp-famous-group-tooltip-realdom.cjs` 可零 DB 对 Rust 端口跑（需本机 Chrome+CDN，属页面 DOM 冒烟）；三支 signals 真 fetch 脚本需要真实实验数据集（真实 DB 或足够完整的 fixture PostgREST），**无法用本次 E2E 的极简 fake DB 零 DB 端到端**，留档为 Gate 6 前 182/web 测试环境步骤。前置最小口径：先确认 Rust 页面模板/静态与 W1 fixture 字节 sha 一致（已有 `w1` parity + 本 E2E 页面字节对拍），再对 Rust 实例 `WEB_PORT=<port>` 跑上述脚本；数据使用本地/测试库，禁重查询 182 生产库。

## 6. 真实浏览器 DOM 冒烟补口记录（2026-12-25，`feat/m6-real-dom-smoke` 基于 main `51d1db6ef`；交付自测、未独立 QA；不构成 Gate 6）

- **状态**：§5 指引中「零 DB 可执行部分」已落地并实跑；详细报告 `docs/rust-migration/gates/m6-real-dom-smoke-report.md`。**不标 Gate 6**。
- **环境**：Node v23.4.0（内置 fetch/WebSocket，零 npm 依赖）+ 本机 Chrome 159 headless/CDP；无 Playwright/Puppeteer、未安装新依赖；Rust 1.100.1 `--offline`。CDN 资源来自本机预热 Chrome profile 缓存（复制运行 + `--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1` 禁止非 loopback 主机解析，零真实外网；干净机器需 CDN 可达或预置缓存）。
- **`tmp-famous-group-tooltip-realdom.cjs`（已改测试脚本，默认行为不变）**：新增 `--rust-bin <path>`（真实 Rust 二进制 + 临时 repo-root：模板/静态符号链接本仓库、`ave.apiUrl` loopback、复制真 roster、`WEB_PORT=0`）、`--base-url <url>`、`--profile-dir <dir>`、`--no-external-net`；`/api/*` 页面 fetch 桩保持不变；新增 **H0** 核对 Rust `/api/rosters/famous-wallets` 真名单。Rust 二进制离线实测 **14/14 全绿**（含 S3/S4/T2/T3 真实鼠标悬停 + canvas 位图浮框盒子 99.7%~99.9% 像素差分）；默认内置静态服务回归 **13/13 绿**。
- **新增共享夹具 `scripts/lib/rust-web-dom-fixture.cjs`**：loopback fake PostgREST（最小查询子集 + service key 头记录）、真实 Rust 启动器、Chrome 进程组清理。
- **新增 `scripts/tmp-signals-rust-fake-smoke.cjs`**：真实 Rust 二进制 + loopback fake PostgREST 小 fixture（1 实验/1 信号/1 成交/12 ticks）+ 真实 Chrome DOM 打开信号页 → **8/8 全绿**（实验头/信号/散点 12 点 + K 线 12 点/DOM 渲染/fake 收到全带 service key 查询/预期叙事 404 降级 2 条/进程清理）。零真实 DB/外网。
- **新增 `scripts/tmp-signals-rust-leg-lookup-fixture.cjs`** 驱动既有 `tmp-signals-leg-lookup-realdom.cjs`（该脚本仅增 `CHROME_PROFILE_DIR`/`NO_EXTERNAL_NET` 离线测试开关与进程组清理）→ **6/6 全绿**（fixture 内嵌腿；不替代真实策略包数据集）。
- **其余评估**：`tmp-signals-five-layer-smoke.cjs` 纯 Node stub **62/62 通过**；`tmp-signals-sell-gate-smoke.cjs` **54 通过 / 4 既有过期断言失败**（仍按 SPT7/旧腿位断言，当前 main SPT8；非 Rust 引入）。`tmp-signals-window-ticks-smoke.cjs` / `tmp-signals-trade-focus-smoke.cjs` / 真实数据集 `leg-lookup` 仍留 Gate 6 前本地/测试库数据集步骤（硬编码 8 票前提/多票成交与截断 ticks 前提，极简 fixture 无法真实覆盖，未伪造通过）。
- **验证**：`cargo test -p richer-web --offline` **196 passed / 0 failed / 0 ignored**；**0 生产代码改动 / 0 Rust 代码改动 / 0 Cargo 变更 / 0 新 crate**；改动仅测试脚本 + 报告/spec/README 附录。
