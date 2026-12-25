# M3 真实 182 只读 GMGN `wallet_stats` 烟测报告（2026-12-25）

- 执行者：rm-integration-dev/qa
- 日期：2026-12-25
- 代码提交：`006ca1769d99a93f1ad8bd39e1b08b26c9b2ea5c`（`feat(richer-cli): M3 real 182 GMGN wallet_stats read-only smoke tool + loopback tests`；分支 `feat/m3-gmgn-readonly-smoke`，基于创建时的 main `75de9e10ca6499713eecc5d2e59b119b8fa5b7e4`；**未改 main、未 push、未碰 Desktop 仓库**）
- 本地隔离 worktree：`/private/tmp/rm-m3-gmgn-smoke`
- 182 隔离工作树：`/home/ubuntu/richer-js-m3gmgn`（detached HEAD = 上述代码提交；`git status --porcelain` 0 行；测后已删除）
- 182 主树：`/home/ubuntu/richer-js`（测试前后 HEAD 均为 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`；仅在 `.git` 写入 bundle fetch 对象/`FETCH_HEAD` 并创建隔离 worktree；未修改主树工作树/HEAD；测后已移除隔离 worktree）
- **结论：达到「M3 真实 182 只读 GMGN HTTP 冒烟」证据目标（范围限定）**——在 182 用生产 `CurlGmgnTransport`（safe `curl -K` 0600、`X-APIKEY`、GET `/v1/user/wallet_stats`）+ 182 `config/.env` 真实 `GMGN_API_KEY` 向 `openapi.gmgn.ai` 发起 1 次只读请求，HTTP 200、`code=0`、单次尝试 293ms，响应字段结构与同参数 JS `GMGNPortfolioAPI.getWalletStats` 对照一致，零 DB 写入/零发单/无持久文件写入（生产 `CurlGmgnTransport` 按设计写入 0600 临时 `curl -K` 配置并在 RAII Drop 删除，无残留），输出无 key 泄漏。**不构成 Gate 3 完成，不标 Gate 3 通过；真实写库、GMGN `--commit` / `--fetch-miss` 未测。**

## 1. 就绪与版本闸门

| 项目 | 值 |
|---|---|
| 182 主树 HEAD（前/后） | `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`（未改；`git status --porcelain` 746 行=既有未跟踪/改动，测前后一致计数值但未做逐行 diff，未触碰） |
| 传输方式 | 本地 `git bundle create 51d1db6ef..feat/m3-gmgn-readonly-smoke`（95,125 B，sha256 `a91c2acb…a7a90`）scp → 182 `/tmp/m3-gmgn-smoke.bundle`（sha256 一致）→ `git fetch`（`FETCH_HEAD` 硬断言 = `006ca1769d99a93f1ad8bd39e1b08b26c9b2ea5c`）→ `git worktree add --detach /home/ubuntu/richer-js-m3gmgn 006ca1769…` |
| 182 隔离 worktree 闸门 | `HEAD=006ca1769d99a93f1ad8bd39e1b08b26c9b2ea5c`；`git status --porcelain` = 0 行 |
| 版本闸门（worktree 内打印） | Rust/JS 常量：`POINT_TYPE_VERSION='PT333'`、`FACTOR_PREBUY_VERSION='FP183'`、`SELL_POINT_TYPE_VERSION='SPT8'`；主包（只读单行 DB 查询）：`trading-standard-v1` **v185**（id `479f3109-41ac-4424-bb2b-5309c47ee88a`） |
| 182 工具链 | `rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)` |
| 构建 | `cargo build --manifest-path rust/Cargo.toml -p richer-cli --example gmgn_readonly_smoke --release --offline`（`CARGO_TARGET_DIR=/home/ubuntu/richer-js-m3gmgn-target`）：**离线成功，无需 `cargo fetch`**，1m 38s，无新依赖/Cargo.toml/Cargo.lock 变更 |
| 构建产物 | `release/examples/gmgn_readonly_smoke`，2,130,320 B，sha256 `3f6ce0a353fe49a4cd7a9774923facbeb7667b7644ca1072fc9a6eb537262c5c`；target 158M（测后已删） |
| `.env` 只读副本 | `/home/ubuntu/richer-js/config/.env` → 隔离 worktree `config/.env`（`install -m 600`，3576 B；键名检查含 `GMGN_API_KEY` / `ANKR_WS_URL` / `SUPABASE_URL` / `SUPABASE_SERVICE_KEY`；**未打印任何值**；不提交；随 worktree 删除） |
| 磁盘 | 测前 `/` 可用 13G（93%）；测后清理恢复 14G 可用；隔离 worktree/target/bundle/临时输出全部删除 |
| 现有进程/实验 | 未启停任何进程、未启 web/live/回测、未删除/修改任何实验或数据行 |

## 2. 新增只读诊断入口（不改变生产 CLI/行为）

代码提交仅新增模块/example/test（生产 `gmgn_client` / `gmgn_wallet_profiles` / `gmgn_token_forensics` / `lib.rs` 仅加一行模块声明；**无生产 CLI 行为变更、无新 crate、无 Cargo 变更**）：

- `rust/crates/richer-cli/src/gmgn_readonly_smoke.rs`：只读烟测核心。
  - **复用生产链路**：直接构造生产 `GmgnClient` + `CurlGmgnTransport`（`X-APIKEY`、safe `curl -K` 0600、`--noproxy *`、GET-only、429 重试/脱敏语义原样；8000/15000 超时由 `--timeout-ms` 选择，缺省 15000）；通过 `RecordingGmgnTransport` 装饰器记录**脱敏**请求形状（method/path/query 键序列/header 名/是否有 `X-APIKEY`/key 是否误入 URL/wallet 是否匹配）与每次 transport 调用的状态/耗时；不存储 header 值。
  - **请求参数**：`GET /v1/user/wallet_stats?chain=bsc&wallet_address=<addr>&period=<30d|7d>&timestamp=<floor(now/1000)>&client_id=<uuid>`；缺省 `period=30d`（与两个生产 GMGN 工具一致；JS `getWalletStats` 方法缺省 `7d` 可用 `--period 7d` 显式选择）；chain 仅 `bsc`（M3 BSC-only）。
  - **响应摘要**：只输出 JSON 有效性、top-level keys、`code` 是否 0/`'0'`、`data` 类型/top-level keys/嵌套对象 keys、以及选定的公开钱包统计字段（`buy`/`sell`/`realized_profit`/`last_timestamp`/`native_balance_bnb`/`pnl_stat.token_num`/`pnl_stat.winrate`/`common.created_at`/`common.fund_from_address` 脱敏/`common.tags` 等）；未知字段**只输出键名不输出值**；response body 不回显。
  - **脱敏**：`GMGN_API_KEY` 不写入报告；所有报告字符串先经 `redact_secret_text`，输出序列化后再整段 scrub 一次；wallet 输出脱敏（`0xa83b73…8811`）；base URL 只输出 host（剥离 userinfo/path/query）。
  - **零副作用**：无 DB 读/写、无订单、无持久文件写入（生产 `CurlGmgnTransport` 按设计写入 0600 临时 `curl -K` 配置并在 RAII Drop 删除，独立 probe 确认无残留）；仅 1 次 GET（429 重试语义下最多 2 次，由生产 `GmgnClient` 决定）。
- `rust/crates/richer-cli/examples/gmgn_readonly_smoke.rs`：薄 CLI 壳。复用 `resolve_gmgn_api_key`（进程 env `GMGN_API_KEY` 优先，回落 `RJ_ROOT/config/.env` 或 cwd `config/.env`，共享 `richer_core::dotenv`）与 `resolve_gmgn_base_url`（默认 `https://openapi.gmgn.ai`；`GMGN_API_BASE_URL` 为 loopback/测试 seam）。参数：`--wallet`（必填，EVM 0x+40hex）、`--chain bsc`、`--period 7d|30d`（缺省 30d）、`--timeout-ms`（缺省 15000，范围 1..=120000）、`--json`、`--help`。退出码：0=成功 `code=0`；1=请求/响应失败或缺 key；2=参数错误。缺 key 在任何 HTTP/curl/config 前 fail-loud（`Error: GMGN_API_KEY 缺失（config/.env）`）。
- `rust/crates/richer-cli/tests/gmgn_readonly_smoke.rs`：**9 个零外部网络测试**（见 §3）。

## 3. 本地测试（零真实外网/零真实 key）

命令：`cargo test --manifest-path rust/Cargo.toml -p richer-cli --offline`（隔离 worktree 提交 `006ca1769`；本地 `CARGO_TARGET_DIR=/private/tmp/rm-m3-gmgn-target`）：

- 新测试 `--test gmgn_readonly_smoke`：**9 passed / 0 failed / 0 ignored**：
  1. `request_shape_and_success_summary_with_recorded_transport`：固定时钟/UUID + 脚本化 transport 断言 URL 键序/编码/`timestamp` floor/`X-APIKEY`/超时、报告字段、response shape/`data_summary`、无 key 泄漏。
  2. `summarize_response_handles_shapes_and_redacts_echoed_secret`：成功 JSON、非 JSON、`null`、数组、字符串 `"0"` code、非零 code、未知字段值不输出、tags 内回显 key 脱敏。
  3. `helper_masking_validation_and_base_host`：地址掩码/EVM 校验/UUID v4 形状/base host（含 userinfo 剥离、IPv6）。
  4. `rate_limit_retry_semantics_preserved_across_attempts`：429 `RATE_LIMIT_EXCEEDED` + reset 2s → sleep 3000ms、同 URL/同 header 重试一次并成功（attempts=2）、key 不泄漏。
  5. `error_classification_and_redaction_on_failures`：429 超窗不重试 / 401 JSON 回显 key / 403 HTML 回显 key / 503 / transport 错误 / JSON `null`→parse_error 的分类、状态与脱敏。
  6. `loopback_curl_transport_success_shape_and_no_secret_leak`：真实 `CurlGmgnTransport` 对 `127.0.0.1` fake GMGN，验证真实 curl 请求形状、server 侧 header/query、响应摘要、无 key 泄漏。
  7. `loopback_curl_transport_auth_error_redacts_echoed_key`：真实 curl loopback 401 回显 key → auth_error + `[REDACTED]`。
  8. `cli_help_missing_key_and_argument_errors_make_zero_http`：`--help` exit0；缺/空 key exit1 精确文案；8 组非法参数 exit2；factory 未构造且 loopback server 0 请求；缺省值解析。
  9. `cli_loopback_json_and_human_outputs_succeed`：CLI JSON 与人类输出双模式 loopback 成功、timeout 透传、无 key。
- 全 crate 回归：**32 result 行（31 test binaries + 1 doc harness），281 passed / 0 failed / 0 ignored，exit 0**（首次因隔离 worktree 缺未跟踪 `config/strategy-packs/trading-standard-v1.json` 使既有 `tools_cli7::strategy_cli_js_oracle_parity` 失败；临时只读复制 main 的该文件验证后已删除、未纳入提交）。
- `RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml -p richer-cli --tests --examples --offline`：**exit 0、0 warning**。
- 手动 example 本地验证：构建后的 `gmgn_readonly_smoke` 对 `127.0.0.1` Python fake GMGN（`GMGN_API_BASE_URL` + 哨兵 key）→ exit0、`ok=true`、`wallet_masked`、请求键序正确、server 收到 `X-APIKEY` 且 path 不含 key、输出不含 key；`--help` exit0；无 key exit1；非法 `--period 90d` exit2。

## 4. 182 真实 GMGN 只读实测

执行命令（cwd = `/home/ubuntu/richer-js-m3gmgn`，自动读取只读复制的 `config/.env`）：

```text
# 钱包为仓库公开名单 config/rosters/famous-copy-wallets.json index 0（脱敏 0xa83b73…8811）；
# 完整地址从名单只读读取（公开 roster 地址，非 secret），本报告不重复明文。
WALLET=$(node -e "console.log(require('./config/rosters/famous-copy-wallets.json').wallets[0])")
/home/ubuntu/richer-js-m3gmgn-target/release/examples/gmgn_readonly_smoke \
  --wallet "$WALLET" --json --timeout-ms 15000
```

- 钱包来源：`config/rosters/famous-copy-wallets.json` index 0（仓库内公开名单地址，本报告仅显示脱敏 `0xa83b73…8811`；命令块以上述只读名单读取代替明文）。
- **结果：退出码 `0`**；wall 296ms；报告 `http.elapsed_ms=293.45`；stderr 0 B；stdout JSON 3,126 B（sha256 `f8ec8978…7b83c`；完整存档 `m3-182-gmgn-readonly-smoke-evidence.json`）。
- **请求（脱敏）**：`GET /v1/user/wallet_stats`，base host `openapi.gmgn.ai`；query 键顺序 `chain, wallet_address, period, timestamp, client_id`（`query_key_order_matches=true`）；`chain=bsc`、`period=30d`、`timestamp=1798173397`（整数秒；UTC `2026-12-25T04:36:37Z`）、`client_id` UUID v4 形状真；仅 header `X-APIKEY`（`has_apikey_header=true`，值未打印）；`apikey_in_url=false`、`query_contains_apikey_param=false`；timeout 15000。
- **HTTP**：`attempts=1`、`status=200`、`statuses=[200]`（无重试）。
- **响应（摘要）**：JSON 可解析；top-level keys `["code","data","message","reason"]`；`code=0`（number，`code_is_zero=true`）；`data` 为 object，top-level keys 14 个：`wallet_address, native_balance, realized_profit, realized_profit_pnl, buy, sell, bought_cost, bought_fee, sold_income, sold_fee, total_cost, last_timestamp, pnl_stat, common`；`pnl_stat` 嵌套 keys `token_num, winrate, pnl_lt_nd5_num, pnl_nd5_0x_num, pnl_0x_2x_num, pnl_2x_5x_num, pnl_gt_5x_num, avg_holding_period`；`common` 嵌套 keys 24 个（`avatar,name,ens,tag,tags,tag_rank,nick_name,created_at,twitter_name,twitter_username,is_blue_verified,twitter_bind,twitter_fans_num,twitter_description,followers_count,follow_count,remark_count,created_token_count,fund_from,fund_from_ts,fund_tx_hash,wallet_address,fund_from_address,fund_amount`）。
- **选定公开字段（data_summary）**：`buy=6204`、`sell=8682`、`realized_profit="73669.44692828334064545173"`（字符串）、`last_timestamp=1798171460`、`pnl_stat.token_num=2000`、`pnl_stat.winrate=0.395821242019733`、`common.created_at=1747830461`、`common.fund_from_address_masked="0xd838da…d000"`、`common.tags_count=8`、`common.tags=["app_smart_money","wash_trader","kol","axiom","gmgn_go","gmgn","top_followed","top_renamed"]`。
- **与 JS 对照**：同提交 worktree 的 JS `src/core/gmgn-api/portfolio-api.js`（`GMGNPortfolioAPI.getWalletStats('bsc', wallet, '30d')`，timeout 15000，`NODE_PATH` 只读复用 182 主树 `node_modules`，同 key/同 wallet/同 period）返回：exit 0、耗时 297ms、`data_keys` 14 个（与 Rust `data_top_keys` **逐项同序相等**）、`nested_object_keys` **相等**；`buy/sell/realized_profit/last_timestamp/pnl_stat.token_num/pnl_stat.winrate/common.created_at/common.fund_from_address_masked/common.tags_count/common.tags` **全部相等**。JS 另返回 `native_balance="60.255686603262548287"`（字符串；Rust 报告 `data_top_keys` 含该键，摘要字段表未收录其值——见 §5 N2）。两次调用背靠背、未固定 timestamp（同一秒内，字段值一致）。
- **密钥泄漏检查（182 内存比对，不打印 key）**：`GMGN_API_KEY` 存在（长度 37）；Rust stdout/stderr、JS stdout/stderr 四份输出 `contains_key=false`；输出不含完整 URL/key。
- **182 缺 key fail-loud**：cwd `/tmp`、清除 `GMGN_API_KEY`/`RJ_ROOT` 运行 → exit 1、stdout 0 B、stderr `Error: GMGN_API_KEY 缺失（config/.env）`（在 HTTP/curl 前返回）。

## 5. 发现与残余（B / N）

| 编号 | 类别 | 描述 | 处置/影响 |
|---|---|---|---|
| B | — | **无阻塞项**（真实只读请求成功，请求形状/响应结构与 JS 对照一致，无 key 泄漏，零 DB 写入/无持久文件写入） | — |
| N1 | 文档口径 | spec §9B 对响应形状的举例与真实响应不同：真实 top-level 为 `code,data,message,reason`；`data` 字段为 `native_balance`（非 `native_balance_bnb`）、`realized_profit` 为字符串、`common`/`pnl_stat` 字段更多（24/8 个） | 已在本报告/证据记录真实形状；规格举例定性允许（实际 tool 只做摘要，不依赖固定字段值）。不阻塞 |
| N2 | 摘要覆盖面 | 烟测摘要只列选定字段；真实响应 `native_balance` 在 `data_top_keys` 有记录但值未进 `data_summary`（JS 对照显示为字符串 `60.25…`；其它字段如 `bought_cost`/`sold_income` 同） | 不影响本次证据（关键字段已对照）；后续如需更丰富摘要可扩充 safe paths（只增字段名，不改变 shape/脱敏逻辑） |
| N3 | 实测覆盖 | 真实 182 仅 1 次请求成功（HTTP 200/code 0），**未在真实环境触发** 401/403/429/网络错误；错误分类/脱敏/429 重试由 9 个本地 loopback 测试覆盖 | 诚实记录；真实错误路径待后续在可控条件下验证 |
| N4 | 范围 | 未测 `build-gmgn-wallet-profiles --commit` 真实 GMGN stage-3 + DB upsert 写入，未测 `gmgn-token-forensics --fetch-miss` 真实 HTTP + 单行 upsert（本次严格零 DB 写入） | 不在本次只读烟测范围；Gate 3 前仍需 |
| N5 | 范围 | `GMGN_SOCKS_PROXY` / DNS 预解析仍未实现（沿用 §9B 残余）；真实 `openapi.gmgn.ai` 直连（系统 curl DNS、`--noproxy *`）本次成功 | 既有残余留档 |
| N6 | 对照口径 | JS 对照为背靠背两次真实调用（Rust timestamp 1798173397 / JS 同秒内），未固定两侧 timestamp；本次数值逐项相同 | 如需固定 timestamp 对拍可后续在 loopback 层做（既有 QA 已验 URL 形状） |
| N7 | 证据粒度 | 证据 JSON 仅存脱敏摘要（非完整响应 body）；body 实际 1,680 B，未保存 | 降低敏感/体积面；字段名/关键值已存档、可复跑 |
| N8 | 环境 | 182 主树 HEAD `3edb9f6e` 落后于本地 main（`75de9e10c`）且含 746 行既有 untracked/改动；本次仅建隔离 worktree 锚定 `006ca1769`，未改主树工作树/HEAD | 记录留档；主树未触碰 |
| N9 | 本地测试环境前提 | 隔离 worktree 缺未跟踪 `config/strategy-packs/trading-standard-v1.json`，首跑使既有 `tools_cli7` 失败；临时从 main 只读复制后全绿（281 passed），测后删除、未提交 | 既有环境前提（与 M3 前序报告一致） |

## 6. 诚实边界（未做 / 不宣称）

- **不标 Gate 3 完成**：本次仅补齐「真实 182 只读 GMGN `GET /v1/user/wallet_stats` 外网请求 + 生产 `CurlGmgnTransport` + 与 JS 响应对照」证据，范围限定。
- 未做任何 DB 写入/upsert（除一次只读单行查询主包版本外，无 DB 读写）；未运行 `build-gmgn-wallet-profiles --commit`、`gmgn-token-forensics --fetch-miss` 的真实写库路径。
- 未发起订单、未启动/停止 live/web/回测/实验进程、未删除任何实验或数据行、未改 182 主树工作树/HEAD。
- 未在真实外网触发 401/403/429/超时/重定向；上述由零外网 loopback 测试覆盖。
- 未做 JS 固定 timestamp 的逐字节请求对拍（URL/键序形状已在本地 loopback + 既有 `qa-m3-gmgn-http-verification.md` 验证）；本次 JS 对照聚焦响应 code/data 结构、字段名与数值。
- 未测 `GMGN_SOCKS_PROXY` / DNS 预解析（未实现，§9B 既有残余）。

## 7. 清理状态

- 182 隔离 worktree `/home/ubuntu/richer-js-m3gmgn` 已 `git worktree remove --force`（`git worktree list` 无该 worktree；目录不存在；内含 `.env` 副本一并清除）。
- 182 构建目录 `/home/ubuntu/richer-js-m3gmgn-target` 已 `rm -rf`（158M）；bundle `/tmp/m3-gmgn-smoke.bundle`、临时输出/JS 脚本 `/tmp/m3gmgn-*` 已删除。
- 182 主树 HEAD 复核仍为 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`；未删任何实验/数据/他人文件。
- 本地隔离 worktree（`/private/tmp/rm-m3-gmgn-smoke`）保留用于提交分支；未改 main、未 push。

## 8. 证据索引

- 报告：`docs/rust-migration/gates/m3-182-gmgn-readonly-smoke-report.md`（本文件）
- 证据 JSON（脱敏）：`docs/rust-migration/gates/m3-182-gmgn-readonly-smoke-evidence.json`（含 182 闸门/构建/请求形状/响应摘要/JS 对照/泄漏检查/清理状态）
- 代码：`rust/crates/richer-cli/src/gmgn_readonly_smoke.rs`、`rust/crates/richer-cli/examples/gmgn_readonly_smoke.rs`、`rust/crates/richer-cli/tests/gmgn_readonly_smoke.rs`、`rust/crates/richer-cli/src/lib.rs`（+1 行模块声明）
- 本地测试日志/产物：`/private/tmp/rm-m3-gmgn-cli-test2.log`（281 passed/0 failed/0 ignored）、`/private/tmp/rm-m3-gmgn-target`；182 输出仅以脱敏摘要入 evidence（临时文件已删）
