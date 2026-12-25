# QA 独立验证报告：M3 只读分析工具真实 PostgREST/DB 传输（15 命令 / 13 模块）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main/合并提交 `4f65b1e967c748e3d06c9de38d9c0823691e4704`（`feat(rust-cli,rust-engine): real PostgREST gateways for M3 read-only tools (15 commands / 13 modules) + loopback E2E`；父提交 `b7fe913179c1aa2b6d4fa7d942d743f746c38fb1` + `03cf4dfb4776ca8098086138fd4277ea7610b0e8`〔分支 `feat/m3-real-transport-readonly`〕）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md` v7（当前 sha256 `b26edd42ccd5029ed5b76417a3d155767b5ccf84497095243cb6d073a8ef74f7`；§9 真实传输交付索引）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m3-transport 4f65b1e96`；全部编译/测试/探针/篡改反证在快照完成，未改 main、未 push、未碰 Desktop 仓库。验证期间观察到 main 被其他会话推进（`1e0b40c08`），本报告固定以任务指定快照 `4f65b1e96` 为准。
- 环境：macOS 15.1.1；rustc 1.100.1 / cargo 1.100.1；Node v23.4.0；Python 3.12.7。全程零真实外网/真实 DB/真实 key（仅 loopback fake PostgREST + 哨兵 key，不打印 secret）；cargo 均 `--offline`。
- 环境前提（任务允许）：快照缺未跟踪 `config/strategy-packs/`（`trading-standard-v1.json`）。首次测试因此失败 1 项 `tools_cli7::strategy_cli_js_oracle_parity`（`策略包快照读取失败: .../config/strategy-packs/trading-standard-v1.json`，与 M3 改动无关）。临时复制该未跟踪文件后全量 683 passed / 0 failed；验证完毕已清理，不纳入提交。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 交付范围 / 真实生产接线（15 命令 / 13 模块） | **PASS** | 13 个 `prod_gateways` 模块 + 15 个命令 CLI 入口均实例化 `ProdStore`+`Prod*Gateway`；已接工具生产路径不再落 `Unavailable*`；未接工具保持 fail-loud |
| JS 查询语义逐项对照 | **PASS（含 N1–N11 非阻塞偏离/注记）** | 表/列/过滤/排序/分页/keyset/批大小/HEAD count/Content-Range/Prefer/on_conflict/`maybeSingle` 逐项核对 JS 源码；核心语义一致，偏离项见 §6 |
| 独立 loopback probe（自写，不复用交付 `tests/support`） | **PASS** | Python 标准库 fake PostgREST + 真实 `richer-cli` 二进制：**138/138 断言通过**（7 个网关/命令、2 页分页、keyset `.or` 原串编码、空结果、401/403/400/500、PATCH/upsert body、resume、0600/argv/Drop 现场检查）；另临时 Rust probe：超时/连接失败/curl 配置安全 **1/1 passed** |
| 提交测试 | **PASS** | `cargo test -p richer-cli -p richer-supabase -p richer-engine --offline`：**74 个测试二进制，683 passed / 0 failed / 0 ignored、exit 0**；`m3_prod_gateways` 25/25、全部 `tools_cli*` 97/97、`m5_engine_cli` 19/19 |
| `RUSTFLAGS="-D warnings" --no-run` | **PASS** | exit 0，**0 warnings** |
| 静态纪律 | **PASS** | 新增/修改生产代码无 `.unwrap(`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round(`；无 Cargo manifest/lock 变更；无新增 crate |
| tamper 反证 | **PASS（9/9 被捕获）** | keyset 边界、service key→anon、`.in` 超 100、错误过滤、错误 select、on_conflict、Prefer、错误映射、分页 offset 均被 committed 测试和/或独立 probe 捕获；T3b 暴露 committed 测试盲区（见 §5） |
| 诚实核对 | **PASS** | 写库工具未接、btc create --commit 未接、GMGN HTTP 保留、cheat/buy-point Jev exit 3、真实 182 冒烟未跑、specSha 待重录等均如实；**不宣称 Gate 3 完成** |
| **总体** | **PASS（范围限定）** | **M3 只读工具真实 PostgREST 传输切片 PASS**；不含写库工具（clone/exp-cleanup/strategy/case-sync/btc create）与真实 182 冒烟，不构成 Gate 3 审批结论 |

## 1. 交付范围与接线核对

提交改动（`03cf4dfb4` 相对其父 / 合并新引入面）：新增 `rust/crates/richer-cli/src/prod_gateways/` 13 模块 + `mod.rs`；15 个工具 CLI 入口把 `Unavailable*` 替换为 `ProdStore::from_env()` + `Prod*Gateway::new(store)`；`richer-engine` `postgrest.rs` 仅扩展 `PgFilter::Raw/Or`、`request_raw`、`count_head_columns`；新增 `tests/m3_prod_gateways.rs`（2354 行）+ `tests/support/mod.rs`（loopback fake）；无工具纯逻辑/输出协议/JS/fixtures 改动（`git show --stat` 核对）。

**15 命令 / 13 模块逐一核对**：

| # | 命令 | 网关模块 | 真实接线证据 | 结果 |
|---|---|---|---|---|
| 1 | `scan-unknown-factors` | `prod_gateways/scan.rs` | `scan_unknown_factors::run_cli_subcommand` → `ProdScanGateway` | 已接 |
| 2 | `build-token-profiles` | `prod_gateways/profile.rs` | `build_token_profiles::run_cli_subcommand` → `ProdTokenProfileGateway` | 已接 |
| 3 | `noconv-tokens` | `prod_gateways/noconv.rs` | `noconv_tokens::run_cli_subcommand` → `ProdNoconvGateway` | 已接 |
| 4 | `cheat-regression` | `prod_gateways/cheat.rs` | `cheat_regression::run_cli_subcommand` → `ProdCheatGateway` | 已接（Jev 入口仍 exit 3） |
| 5 | `buy-point build-set-signals` | `prod_gateways/buy_point.rs` | `buy_point::run_cli_subcommand` → `ProdBuyPointGateway` | 已接 |
| 6 | `buy-point build-set` | `prod_gateways/buy_point.rs` | `buy_point_build_set::run_cli_subcommand` → `ProdBuildSetGateway` | 已接 |
| 7 | `exp-types` | `prod_gateways/exp_tools.rs` | `exp_tools::run_exp_types_cli` → `ProdExpTypesGateway` | 已接 |
| 8 | `exp-window` | `prod_gateways/exp_tools.rs` | `exp_tools::run_exp_window_cli` → `ProdExpWindowGateway` | 已接 |
| 9 | `backtest-token-case` | `prod_gateways/backtest_token_case.rs` | `run_cli_subcommand` → `ProdBtcGateway` | 读路径已接；`create_experiment` 显式 fail-loud |
| 10 | `golden-dog-miss` | `prod_gateways/golden_dog.rs` | `run_cli_subcommand` → `ProdGoldenDogGateway` | 已接 |
| 11 | `scan-copy-trade-clusters` | `prod_gateways/scan_copy.rs` | `run_scan_copy_trade_clusters_cli` → `ProdCopyScanGateway` | 已接 |
| 12 | `build-wallet-profiles` | `prod_gateways/wallet_profiles.rs` | `run_cli_subcommand` → `ProdWalletProfileGateway` | 已接 |
| 13 | `build-machine-wallets-roster` | `prod_gateways/daily.rs` | `run_build_machine_wallets_roster_cli` → `ProdMachineRosterGateway` | 已接 |
| 14 | `build-gmgn-wallet-profiles` | `prod_gateways/gmgn.rs` | `run_cli_subcommand` → `ProdGmgnProfilesGateway` | DB 半边已接；GMGN HTTP 保留 `UnavailableGmgnTransport` |
| 15 | `gmgn-token-forensics` | `prod_gateways/gmgn.rs` | `run_cli_subcommand` → `ProdGmgnForensicsGateway` | DB 半边已接；GMGN HTTP 保留 `UnavailableGmgnTransport` |

- **未接工具诚实 fail-loud 核对**（grep + 代码路径）：`clone-experiment`（`UnavailableCloneGateway`）、`exp-cleanup` / `exp-cleanup-legacy`（`UnavailableExpCleanupGateway`）、`strategy`（`UnavailableStrategyLibraryRepo`）、`case-sync`（`UnavailableCaseCollectionRepo`）；`backtest-token-case create --commit`（`ProdBtcGateway::create_experiment` 返回明确错误、零 HTTP）；GMGN 外部 HTTP（`UnavailableGmgnTransport`）。独立 probe 验证 `btc create --commit` exit 1 含「create --commit 写入未接线」且零 POST；`cheat-regression` 非 dry、`buy-point run` 非 dry 均 exit 3 且零 HTTP。
- **测试注入**：各工具保留 `Unavailable*` trait 占位仅作测试/宿主注入（二进制 CLI 构造真实 `Prod*Gateway`），trait 注入可替换 fake；已核对所有 `run_cli_subcommand` 不再实例化 `Unavailable*`。

## 2. JS 查询语义逐项对照（核心）

对照源：JS 脚本 `scripts/scan-unknown-factor-conditions.cjs`、`build-token-profiles.cjs`、`tmp-noconv-tokens.cjs`、`cheat-detection/run.mjs`、`buy-point/{build-set-signals.cjs,build-set.mjs}`、`tmp-noconv-exptypes.cjs`、`tmp-mm-set-window.cjs`、`backtest-token-case.cjs`、`golden-dog-miss/run.mjs`、`scan-copy-trade-clusters.cjs`、`build-wallet-profiles.cjs` + `wallet-profiles/lib/data-fetcher.js`、`build-machine-wallets-roster.cjs`、`build-gmgn-wallet-profiles.cjs`、`gmgn-token-forensics.cjs`；另核对 `node_modules/@supabase/postgrest-js` v2.93.3 源码（GET/HEAD Profile 头、`limit`/`range`/`or`/`in`/`maybeSingle`/`single`/`upsert` 序列化）。

| 工具/模块 | JS 查询形状（摘要） | Rust 实现核对 | 结果 / 偏离 |
|---|---|---|---|
| `scan-unknown-factors` (`scan.rs`) | `experiments` select `id, experiment_name, status, config`；`strategy_library` select `id, name, version, definition`；无分页/无排序 | select 列（去空格）一致；按 `order=id.asc` offset/limit 1000 分页（DIV-M3-TOOLS-002 已登记） | 一致 + accepted DIV-002；probe 验证 2 页、raw comma 编码、空/500/401/缺 env/anon |
| `build-token-profiles` (`profile.rs`) | `experiments ... .single()`；`experiment_tokens` select/eq/order(created_at,address)/range 1000；latest tick `select id,block_time order id.desc limit 1`；`wss_events` token_create 按天切片 + `.gte/.lt block_time` + `(block_time,token_address)` 复合 keyset `.or()` limit 1000；ticks `.in(token_address,batch≤100)` order block_time asc range 1000；`token_profiles` upsert `onConflict token_address` 批 100 | 列/过滤/排序/批大小（100/1000/2000 chunk）一致；keyset `.or` 原串与 WHATWG 编码逐位一致（probe 验证）；upsert on_conflict/Prefer/body 数组核对；供应量 flap/gang=1e9 与 JS 常量一致 | 核心一致；**N1** `.single()` 模拟差异；**N3** upsert 附加 `return=minimal`/缺 `columns=`；**N6** committed 测试未覆盖 tick batch≤100 |
| `noconv-tokens` (`noconv.rs`) | `trades` select `*` eq experiment_id order created_at,id limit 1000 range；`strategy_signals` select 4 列 eq experiment_id/action=buy/executed=true order created_at,id limit 1000 range | 逐项一致（`executed=eq.true`、offset/limit 1000、select `*`）；`MATCH_MS`、分页上限 400000 由工具保持 | 一致；probe 验证 2 页、空、403 |
| `cheat-regression` (`cheat.rs`) | ticks `TICK_COLS` eq token order block_number asc,log_index asc limit n / `PULL_LIMIT+1`(3001)；wss_events token_create eq token order id asc limit 5；trades buy success first buys limit 1000 | TICK_COLS 顺序一致；limit 3001；列/过滤/排序一致 | 一致 |
| `buy-point build-set-signals` (`buy_point.rs`) | `strategy_signals` `select('id',{count:'exact'})` GET + Prefer count=exact limit 1；BUY 信号 order id asc range 1000 | GET `select=id&...&limit=1` + `Prefer: count=exact`；缺 Content-Range→0 对齐 `head.count||0`；分页/排序一致 | 一致 |
| `buy-point build-set` (`buy_point.rs`) | experiments by ids / latest live；signals/trades `(created_at,id)` 分页；signal meta `.in(id,100)`；cheat_detection `is_valid=true .in(token,25)` order analyzed_at desc limit 1000；strategy_library `legs` maybeSingle；token_create limit 5；ticks 窗 gte/lte + gt id limit 4000；trades join limit 2001 | 除 DIV-M3-TOOLS-001（v2 库查 `definition.buyLegs`、`maybeSingle` 用 `limit=2`）外逐项一致；分批 25/100 由工具保持（`tools_cli6` 覆盖 26/101 边界） | 一致 + accepted DIV-001；**N4** maybeSingle limit=2  disclosed |
| `exp-types` / `exp-window` (`exp_tools.rs`) | exp-types select `id,experiment_name,config` eq id limit 1；exp-window row 5 列 limit 1；HEAD count `select('id',{count:'exact',head:true})`；PATCH update eq id `.select('id,experiment_name,experiment_description,config')` | 列/过滤/limit 一致；HEAD `select=id`+Prefer count=exact；PATCH `Prefer: return=representation` + `&select=...` 顺序/编码一致；exit 0/8/4/2/9 一致 | 核心一致；**N2** 缺 Content-Range 保守失败（JS null→0）；probe 验证 PATCH body/回读/非零拒写/400/回读不符 |
| `backtest-token-case` (`backtest_token_case.rs`) | experiments row/name/status limit 1；wss_events 最早 token_create order block_time limit 1；strategy_library id/name limit 1；report signals `order created_at asc limit 500` [+ token eq]；trades limit 2000 [+ token eq] | 读 query 逐项一致；`create_experiment` 明确 Err、零请求；`--run` 状态轮询走真实 DB | 一致；create --commit 诚实未接 |
| `golden-dog-miss` (`golden_dog.rs`) | experiment row；experiment_tokens 分页无 order；token_create 窗 gte/lte 分页；token_profiles `.in`（JS 200）；token_create/graduation `.in`（JS 200）+ order block_time；strategy_library UUID/name limit 1；signals order created_at 分页；ticks 分页无 order | 列/过滤/排序一致；批量 100 + 事件分页（DIV-M3-TOOLS-002 已登记）；UUID 正则与 JS `/i` 等价；`tools_cli4` 覆盖批 100+100+50 | 一致 + accepted DIV-002 |
| `scan-copy-trade-clusters` (`scan_copy.rs`) | wss_price_ticks COLS `gt(id,lastId)` order id asc limit 1000 + 可选 `gte block_time`；探针 30s 超时回退全表 | select 列/过滤/排序/limit 一致；探针失败回退由工具沿用；**30s vs 72s** 探针超时差异（N10） | 核心一致；N10 |
| `build-wallet-profiles` (`wallet_profiles.rs`) | wss_price_ticks SELECT_COLS `gt id` order id asc limit 1000；max id `order id desc limit 1`；token_profiles `.in` 批 100；wallet_offline_profiles upsert batch 200 onConflict address；重试 6/6/6/3 + 200ms 页休 | 列/过滤/排序/批大小一致；重试/退避/页休由 CLI 层保持（6 次 1/2/4/8/16s、upsert 3 次、200ms）；body/on_conflict/Prefer 一致（N3） | 核心一致 |
| `build-machine-wallets-roster` (`daily.rs`) | gmgn_wallet_profiles select address,tags order address limit 1000 + `gt address` cursor | 逐项一致；probe 验证 1001 行 2 页 keyset + roster 写盘 | 一致 |
| `build-gmgn-wallet-profiles` (`gmgn.rs` DB 半边) | probe `select buy_count limit 1`；ticks select 5 列 `trade_type in(buy,sell)` gte bnb_amount order id asc limit 1000 + `gte id`/`gt block_time` + `gt id`；existing 50；upsert 50 onConflict address | 列/过滤/排序/批大小一致；`since_id>0` 分支与 `since_iso` 分支一致；工具级 200ms 页休/50 批/重试逻辑未变 | 一致；外部 HTTP 未接；N7 |
| `gmgn-token-forensics` (`gmgn.rs` DB 半边) | wss_events select 4 列 eq token limit 10；ticks select 6 列 eq token order block_time asc range 1000；profiles 50 `.in`；单行 upsert onConflict address | 列/过滤/排序/分页一致；单行 upsert Rust 发数组 body（JS object；见 N3）；`--fetch-miss` 仍 `UnavailableGmgnTransport` | 核心一致；N3/N7 |

**PostgREST 红线核对**：
- **service key**：`ProdStore` 只读 `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`，缺/空/仅 `SUPABASE_ANON_KEY` 均配置错误、零 HTTP；错误文案不含 key。注意 JS `dbManager` 会回落 `SUPABASE_ANON_KEY`（红线 3 的已知坑），Rust 主动收紧为仅 service key，属安全改进（非缺陷）。
- **请求头/profile**：GET/HEAD `Accept-Profile: public` + `apikey`/`Authorization: Bearer <service key>`；POST/PATCH `Content-Profile: public` + `Content-Type: application/json` + `Prefer`；probe 对全部请求断言。
- **地址批 ≤100**：`build-token-profiles` tick batch 100、`token_profiles` upsert 100、`build-wallet-profiles` token batch 100/upsert 200（body 非 URL）、`gmgn` profiles 50/upsert 50、`build-set` meta 100/cheat 25、`golden-dog` 100（DIV-002），均 ≤100（`build-set --exps` 显式列表沿用 JS 不批量，未回归）。
- **platform 单值 eq**：全部查询无多值 `.in(platform)`（与 JS 一致；wss_price_ticks 按 token/地址/in 或 id 过滤）。
- **大表 ORDER BY**：均沿用 JS 允许形状（wss_events 按天切 + 复合 keyset；ticks 按 token + block_time/id 等；无新增全表 ORDER BY；最新行 `id desc limit 1`）。
- **URL 长度**：地址批 ≤100（约 4.2KB）+ select/过滤远低于 8KB；upsert 走 JSON body；无新增超长 URL 风险（显式 `--exps` 沿用 JS 形状）。
- **`.in`/`.or` 编码**：`encode_q` 与 Node `URLSearchParams` 逐样本一致（逗号 %2C、括号 %28/%29、冒号 %3A、空格 +、`~` %7E、`*` 保留；probe 核对 raw query）；`.in` 保留字符 `[,()]` 加引号与 postgrest-js 一致；差异：Rust `PgFilter::In` 未去重（JS `Set` 去重，SQL 结果等价；N11）。

## 3. 独立 loopback probe（不依赖交付 `m3_prod_gateways.rs` / `tests/support`）

实现：`/private/tmp/qa-m3-probe/probe.py`（Python 3.12 标准库 `ThreadingHTTPServer`，自定义 fake PostgREST，记录 raw method/path/raw query/headers/body，动态响应并现场检查临时 `curl -K` 配置），驱动真实二进制 `rust/target/debug/richer-cli`；哨兵 key 不进 argv/输出（不打印 secret）。结果：**138/138 断言通过、7 个网关/命令域**（`results.json`：`passed=138,total=138,failed=[]`）。

| 场景 | 覆盖点与结果 |
|---|---|
| `scan-unknown-factors` | 2 页分页（offset 0→1000、limit 1000、order id.asc、select 精确列、raw `%2C`）、service-key/Accept-Profile 头、空表 exit0、500 `{"code","message":"boom"}` → exit1 文案、401 错 key → `Invalid API key` 且发送错 key 头、缺 env / 仅 anon（零 HTTP）fail-loud、零 key 泄漏 |
| `noconv-tokens` | trades 2 页 offset 0/1000 + `*`/order/limit/过滤、signals 过滤（`action=eq.buy&executed=eq.true`）、空结果 `TOKENS_RESULT`、403 → exit1 文案、零泄漏 |
| `build-token-profiles --days 2` | 1001 token：按天 2 切片（含 `toIso=latest+1ms` 末片）、token_create 2 页复合 keyset（`.or` 原串 + raw `%28...%2Cand%28...%29%29`）、`.in` 每批 ≤100（10 批 100 + 1 批 1；tick 请求含首页 offset1000 共 12 次）、ticks 2 页 offset 0/1000、协议行（`--days 2…新建 token 1001` / `token 全集 1001` / `ticks 1011 / 11 token` / `写入 token_profiles 1001 行` / 进度/分布）、upsert 11 批（100×10+1）、body 键/形状、`on_conflict=token_address`、`resolution=merge-duplicates`；`--resume` 二跑 `已完成 1 块，跳过`、零 ticks/upsert、resume 文件不变；`--experiment` 缺行 `实验不存在: null`；upsert 500 → `FATAL token_profiles 写入失败: upsert boom` |
| 现场 `curl -K` 安全 | 首次请求响应前检查 `$TMPDIR/richer-curl-<pid>-*.conf`：恰 1 个、mode `0600`、含 `apikey: <key>`/`Authorization: Bearer <key>`/`url = ...`；`ps` 中 curl argv 仅 `-K <path>`，无 key、无 URL；CLI 退出后文件已由 Drop 清理；所有输出无 key |
| `exp-window` + `exp-types` | GET row、2×HEAD `select=id` + `Prefer: count=exact` + `Content-Range: */0`、PATCH `return=representation` + `id=eq.exp-1&select=id%2Cexperiment_name%2Cexperiment_description%2Cconfig`、PATCH body 全字段、`SET_WINDOW_OK`；非零 signals → exit9 且无 PATCH；缺 Content-Range → exit9 `计数失败`（观察项）；PATCH 400 → exit9；回读不符 → exit9；exp-types exit 2/4/8/0（实际 registry 列表 round-trip） |
| `build-machine-wallets-roster --write` | `gmgn_wallet_profiles` 1001 行 2 页（`order=address.asc&limit=1000` + `address=gt.<last>`）、summary/WROTE 行、roster JSON（2 钱包、version=1） |
| `gmgn-token-forensics` | DB-only：events limit10、ticks order/offset/limit、profiles `in.(w1,w2)` 50 批、stdout 盘面/参与者/命中、零外部 HTTP；`--fetch-miss` 观察：不发 POST、输出 `[fail]` 含「真实 GMGN HTTP 传输未接线」、exit 0（见 N7） |
| `backtest-token-case` | `--report` 3 查询（signals/trades/name）与输出；`--src --token --commit` → exit1「create --commit 写入未接线」且零 POST；dry 读路径正常 |
| Jev 入口守卫 | `cheat-regression`（非 dry）与 `buy-point run`（非 dry）均 exit 3 `UNSUPPORTED_LIVE_LLM`、零 HTTP |
| dotenv / env 优先级（附加） | 仅 cwd `config/.env`（进程 env 清空）→ 成功读到 URL/service key（2 请求、无泄漏）；进程 env 覆盖文件里的错 key → 使用进程 env；`RJ_ROOT` 指向含 `.env` 的目录但 cwd 在别处 → 失败 `SUPABASE_URL 未设置`（N8） |
| 错误响应边角（附加） | 非 JSON 500 body → 原文；空 404 → `HTTP 404`；JSON 无 message → `HTTP 500`；均无 key（N5：JS supabase-js 对 404 空 body 有 200 空数据 workaround） |

**独立超时/配置探针**（临时 Rust 集成测试，未复用交付测试；运行后已删除，不提交）：loopback 监听不响应 + `PostgrestStore.with_timeout(250)` → 约 ≤3s 内返回超时错误（含「超时」），错误不含 key/URL/path，临时配置已清理；连接拒绝错误不含 key/URL/path；`write_curl_config_file` 0600、`create_new` 两文件不同、`build_curl_args` 无 key/URL/路径仅 `-K <path>`、control char 拒绝、Drop 清理。**1 passed / 0 failed**。

## 4. 测试计数与构建检查

命令（快照 `/private/tmp/qa-m3-transport`，补齐未跟踪 `config/strategy-packs` 后）：

```bash
source "$HOME/.cargo/env"
cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-supabase -p richer-engine --offline
# exit 0；74 个测试二进制；683 passed / 0 failed / 0 ignored
```

关键测试二进制计数：`m3_prod_gateways` **25** passed；`tools_cli*` 合计 **97** passed（`tools_cli`16、`tools_cli2`8、`tools_cli3`7、`tools_cli4`3、`tools_cli5`2、`tools_cli6`5、`tools_cli7`2、`tools_cli8`3、`tools_cli9_exp_cleanup`22、`tools_cli10_btc`3、`tools_cli11_roster`5、`tools_cli12_pp`1、`tools_cli13_case_sync`4、`tools_cli13_gmgn`7、`tools_cli14_daily`9）；`m5_engine_cli` **19** passed；`richer-supabase` 单测 6 passed；其余为既有 `richer-engine`/`richer-cli` 单测/集成测试。无 ignored。

- **首次无未跟踪 pack 的运行**：`tools_cli7::strategy_cli_js_oracle_parity` 1 failed（缺 `config/strategy-packs/trading-standard-v1.json`）；属环境前提非本提交缺陷；复制后 683/0/0。
- **warnings**：`RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-supabase -p richer-engine --offline --no-run` → **exit 0，0 warning**（`grep -c warning:` = 0）。
- **静态扫描**（`03cf4dfb4^..03cf4dfb4` 新增/修改生产文件）：新增行与全部被修改生产文件均无 `.unwrap(`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round(`（`cmd_update_expect(` 为函数名非 `expect(` 宏）；`git diff --check` 干净；**无 Cargo.toml/Cargo.lock 变更、无新增 crate**。
- **specSha 核对**：`docs/rust-migration/specs/tools/analysis-tools.md` 当前 sha256 `b26edd42…`（v7 追加 §9 后变化），`docs/rust-migration/fixture-index.json`（tools 条目）与 `ledger.json` 仍记 v6 基线 `6e7931f6…`。**无任何测试对 tools fixtures 强制校验 specSha**（仅 wallet-profile-scoring 自校验其 spec），因此 M3 传输测试无假通过/失败；属待重录元数据（N9，README 已披露「待 Gate 3 前统一重录」）。
- **测试覆盖定位**：25 个 `m3_prod_gateways` 用例为「每网关 loopback 查询形状/错误 + 部分工具/二进制 E2E（build-token-profiles、gmgn 两工具 dry/DB、machine roster、scan/exp-types/btc report CLI）」，并非 15 个命令逐一命令级 E2E；golden-dog/scan-copy/build-set/cheat/wallet-profiles 主要靠网关级 loopback + 既有 fake gateway 工具测试；build-set/btp/golden-dog 的批边界在 `tools_cli6/4` 与 probe 中另行验证。

## 5. tamper 反证（快照内临时篡改 → 运行 → `git checkout` 还原；最终工作树干净）

| # | 篡改内容 | 预期防线 | 结果 |
|---|---|---|---|
| T1 | `prod_gateways/profile.rs` keyset 边界 `block_time.gt` → `block_time.gte` | committed `m3_prod_gateways::build_token_profiles_loopback_gateway_shapes` + 独立 probe | **捕获**：committed 1 failed（or 串 gte vs gt）；probe exit1（`or mismatch`，104/116，12 failed） |
| T2 | `prod_gateways/mod.rs` `ProdStore` 接受 `SUPABASE_ANON_KEY` 回落 | committed `env_requires_url_and_service_key_only` + probe anon-only | **捕获**：committed 1 failed（尝试连接而非 `SUPABASE_SERVICE_KEY 未设置`）；probe 3 failed（anon-only 发出 HTTP 且错误为 401） |
| T3a | `golden_dog_miss.rs` `BATCH_TOKENS 100→200` | committed `tools_cli4::golden_dog_batch_sizes_and_event_pagination` | **捕获**：1 failed（`[200,50]` vs `[100,100,50]`） |
| T3b | `build_token_profiles.rs` `TICK_BATCH 100→101` | committed m3 + `tools_cli2` + `tools_cli3` vs 独立 probe | **committed 盲区**：25+8+7=40 passed / 0 failed（未断言 btp `.in` 批≤100）；**独立 probe 捕获**（`batch > 100: 101`，exit1，124/136，12 failed） |
| T4a | `prod_gateways/exp_tools.rs` `count_signals` 过滤 `experiment_id` → `id` | committed `exp_window_loopback_counts_and_update_e2e` | **捕获**：1 failed（stderr `ABORT 计数失败`，期望 exit0 实得9） |
| T4b | `prod_gateways/noconv.rs` `signals_page` select 删 `metadata` | committed `noconv_loopback_gateway_shapes_and_errors` | **捕获**：1 failed（`tampered signals query`） |
| T5a | `prod_gateways/mod.rs` `upsert_rows` 忽略 `on_conflict` | committed `build_token_profiles_loopback_gateway_shapes` | **捕获**：1 failed（`tampered upsert`） |
| T5b | `postgrest.rs` upsert Prefer `merge-duplicates` → `ignore-duplicates` | committed `build_token_profiles_loopback_gateway_shapes` | **捕获**：1 failed（`prefer=resolution=ignore-duplicates,return=minimal`） |
| T6 | `postgrest.rs` `parse_error_body` 混淆 PostgREST message 为 `masked error` | committed `scan_unknown_factors_loopback_error_empty_and_non2xx` | **捕获**：1 failed（`FATAL experiments 查询失败: masked error`） |
| T7 | `scan_unknown_factors.rs` 分页 `offset += PAGE_ROWS + 1` | committed `scan_unknown_factors_loopback_pagination_clean_exit` | **捕获**：1 failed（只读到 1000 行、漏第 1001 行） |

全部篡改已还原；测试用临时 `config/strategy-packs/` 已清理，本报告为唯一新增文件。还原后重新全量测试 683/0/0 + 独立 probe 138/138。

## 6. 发现列表

**阻断 B：无（0 项）。**

非阻塞 / 观察项（均不阻断本切片 PASS；建议 Gate 3 前收口或文档化）：

- **N1（`.single()` 模拟偏离，轻）**：`build-token-profiles` 的 `experiments` 行查询 Rust 发 `limit=1` 且无 `Accept: application/vnd.pgrst.object+json`；JS `.single()` 不发 `limit` 且带 Accept object。1 行结果一致；0 行路径 Rust 报 `实验不存在: null` exit1，JS 实际为 PostgREST PGRST116 文案（`JSON object requested...`）exit1；>1 行 Rust 取首行而 JS 406（experiments.id 主键场景不可达）。spec §9 只注明 0 行 `null`，但「不改变查询形状（limit=1）」表述不准确。
- **N2（缺 Content-Range 的计数语义偏离，安全方向）**：`exp-window` HEAD count 缺 `Content-Range` 时 Rust `count_head_columns` 报错 → `ABORT 计数失败` exit9（不写库）；JS `Number(sig.count!==0)` 对 `count=null` 得 0 → 继续 PATCH。Rust 更安全（fail-closed），但属可观察分歧且 m3 无该分支测试（仅 build-set-signals GET 缺 count→0 有测试）；建议文档化并补测试。
- **N3（upsert wire shape 差异）**：Rust `upsert_rows` 发 `Prefer: resolution=merge-duplicates,return=minimal`（JS supabase-js 只发 `resolution=merge-duplicates`；return=minimal 为 PostgREST 默认，spec §9 已披露）；Rust 未发送 supabase-js v2.93.3 对数组 upsert 自动附加的 `columns=...` 查询参数（各调用方批内行键同构，PostgREST 从 JSON key 推断，语义等价；spec 未提及）；`gmgn-token-forensics` 单行 upsert Rust 发 JSON 数组（JS 发对象，PostgREST 两者均接受）。建议文档化或对齐 wire shape。
- **N4（`.maybeSingle()` 以 `limit=2` 模拟）**：JS v2.93.3 GET `.maybeSingle()` 不附加 limit（返回数组后代码判 >1）；Rust 加 `limit=2` 判 >1 返回等价 PGRST116 文案。语义等价；spec §9 已披露。
- **N5（错误响应边角映射）**：非 JSON 错误 body Rust 直接返回原文，JS 为 `{message: body}`；JSON 无 `message` Rust `HTTP <status>`，JS `error.message` undefined；空 body 404 Rust `HTTP 404` 错误，JS postgrest-js 有 404 空→200 空数据 workaround。Rust fail-loud 更安全；建议 spec 注记。
- **N6（测试盲区）**：committed 测试未断言 `build-token-profiles` tick 查询 `.in` 批 ≤100（T3b 改 101 后 m3+tools_cli2+3 共 40 项全绿，仅独立 probe 捕获）；建议补 >100 token 批上限回归。另 golden-dog/scan-copy/wallet-profiles/cheat/build-set 无命令级 loopback E2E（网关级 + fake gateway 覆盖），`m3_prod_gateways` 25 例并非 15 命令逐一 CLI E2E。
- **N7（GMGN HTTP 未接的退出语义）**：`gmgn-token-forensics --fetch-miss` 在 `UnavailableGmgnTransport` 下逐钱包捕获、输出 `[fail] ... 真实 GMGN HTTP 传输未接线` 但 **exit 0**；`build-gmgn-wallet-profiles --commit` 会逐钱包失败并按 400ms 间隔循环后才在 fail 比例 >20% 时 exit1。与 JS 单钱包容错语义一致且 spec §9 明确 HTTP 未接，但对自动化不够 fail-fast；建议 CLI 对真实 Unavailable transport 前置拒绝或文档注明。
- **N8（dotenv 路径）**：`ProdStore::from_env` 只按 **cwd** 读 `./config/.env`（实测仅 dotenv 可读、进程 env 优先）；JS 多脚本用 `__dirname` 定位仓库 `config/.env`（`tmp-mm-set-window` 还支持 `RJ_ROOT`）。从非仓库根 cwd + 仅设 `RJ_ROOT` 运行会失败（`SUPABASE_URL 未设置`）；需在仓库根运行或显式导出 env。共享 dotenv 解析（引号/转义/优先级）本身与 Node dotenv 一致。
- **N9（文档/元数据滞后）**：`README.md` M3 行与 spec §9 仍写「未合并/未 QA」（已合并并进入 QA）；`lib.rs status_json.migrationStage` 仍 `M2-batch2`；`fixture-index.json`/`ledger.json` tools specSha 仍锁 v6 `6e7931f6…`，当前 spec `b26edd42…`（README 已披露待重录；无测试校验该 specSha）。建议 Gate 3 前同步。
- **N10（scan-copy 探针超时）**：JS 探针 `Promise.race` 30s 超时回退全表；Rust 沿用网关 72s 同步超时才回退（形状探针失败回退逻辑本身一致）。长挂起场景下 Rust 回退更慢。
- **N11（`.in` 未去重）**：`PgFilter::In` 不去重；supabase-js `.in` 用 `Set` 去重。正常调用方输入已去重，仅 `buy-point build-set --exps e1,e1` 等显式重复时 URL 形状不同，SQL 结果等价。

## 7. 诚实核对与范围声明

- **写库工具未接**：`clone-experiment`、`exp-cleanup`、`exp-cleanup-legacy`、`strategy`（StrategyLibraryRepo）、`case-sync`（CaseCollectionRepo）仍 `Unavailable*` fail-loud — **属实**（源码 grep + 入口核对）。
- **`backtest-token-case create --commit` 未接**：`ProdBtcGateway::create_experiment` 明确 Err、无 HTTP；probe 验证 exit1 文案与零 POST — **属实**；dry-run/`--run` 状态轮询/`--report` 已走真实 PostgREST。
- **GMGN 外部 HTTP 保留**：`UnavailableGmgnTransport` 仍在二进制；两工具仅 DB 半边接线；`--fetch-miss` 逐钱包失败但 exit0（N7）— **属实**。
- **cheat / buy-point Jev 入口 exit 3**：probe 验证非 dry 入口 exit3 `UNSUPPORTED_LIVE_LLM`、零 HTTP — **属实**。
- **真实 182 冒烟未跑**：本轮零真实外网/DB；所有验证为 loopback fake + 单测 — **属实**；不声称真实 PostgREST 兼容性已由 182 实测。
- **specSha 待重录**：已核对当前 hash 与 index/ledger 差额；无测试假通过 — **属实**。
- **URL 参数顺序差异**：spec §9 已披露；实测 SELECT/过滤/order/offset/limit 排列与 postgrest-js 链式顺序不同但 PostgREST 语义等价（probe 按解码参数与 raw 关键编码断言）— **属实**。
- **25 loopback tests 文案**：确为 25 例；覆盖各网关查询形状 + 部分工具/CLI E2E，并非 15 命令逐一命令级 E2E（N6 已注记）— **基本属实**。
- **Gate 3**：**未完成、未宣称完成**；本报告仅对「M3 只读工具真实 PostgREST/DB 传输切片」给出范围限定 PASS。

## 8. 范围限定结论

**PASS（范围限定）**：在隔离快照 `4f65b1e96` 上，M3 只读分析工具真实 PostgREST/DB 传输切片（15 命令 / 13 模块、shared `ProdStore` service-key safe-curl 传输、`m3_prod_gateways` 25 loopback 测试）满足交付目标：生产接线完整、未接工具诚实 fail-loud、JS 查询语义核心一致、安全/错误/密钥防线与 tamper 反证通过、全量 683 tests + 0 warnings + 独立 138/138 probe 通过。**不含写库工具（clone/exp-cleanup/strategy/case-sync/btc create）与真实 182 冒烟；不构成 Gate 3 完成或审批。** 建议在 Gate 3 前处理/文档化 N1–N11（优先 N2/N3/N6/N7/N8/N9）。
