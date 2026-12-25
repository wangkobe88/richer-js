# M7 收尾与 182 部署/切换 Runbook（草案 · 仅准备，不构成 Gate 批准）

> **状态：草案（Prep only，2026-12-25；文档刷新至 `main` = `c523dc32f`）**。本文件只做 Gate 7 与后续 182 部署/切换的准备、清单与命令草案；**未执行任何 182 部署/实盘操作，不改变任何 Gate 状态**。
> - 事实基线：`main` = `c523dc32f`（`docs(rust-migration): M4 182 external watcher real read-only smoke success (pair discovery, 2 price events/9 events; N1 duplicate subscribe note)`；此前含 `ae06a290d` TPA QA N-1..N-3、`74695aead` M2 perf round3 合并、`419b12722` M4 外盘 watcher QA）。原 prep 基线 `648e7c56b` / `82bee2260` 已被后续提交推进，本文按 `c523dc32f` 刷新事实（不重跑 cargo/182；验证事实以 `gates/qa-*.md` 与磁盘为准）。
> - Gate 状态：**Gate 0（M0）已审批（2026-12-24）；M1–M6 全部待用户审批（Gate 1–6 未批）；M7 未开始**。
> - 相关文件：`docs/rust-migration/README.md`、`active-surface.md`、`ledger.json`、`divergence.json`、`route-matrix.json`、`pointtype-arm-matrix.json`、`docs/live-acceptance-runbook.md`、`gates/` 最新 QA（含 `qa-m5-sigint-graceful-verification.md`、`qa-m2-perf-round2-verification.md`、`qa-m2-tpa-active-e2e-verification.md` + `m2-tpa-active-e2e-n1n3-addendum.md`、`qa-m3-182-smokes-verification.md`、`qa-m4-ankr-readonly-smoke-verification.md`、`qa-m4-ankr-n3n4-verification.md`、`qa-m4-external-watcher-smoke-verification.md`、`qa-m6-w4-shared-case-collection-verification.md`、`qa-m6-real-binary-smoke-verification.md`、`qa-m6-real-dom-smoke-verification.md`、`qa-m2-multiwindow-prep-m7-runbook-verification.md`）；冻结前验证命令明细见 `gates/m7-active-surface-freeze-checklist.md`。
> - 铁律（任何执行阶段都适用）：**绝不删有数据的实验行**；**182 禁止起 web**；**DDL 先于重启**（本轮未发现 Rust 侧新增 DDL 需求）；**同一实验只允许一个写者**；**collector stop 顺序 `eventWriter → senderResolver → collectors`**；**不打印/不入日志 secret**；**本地不跑重查询/重实验**；**只读 ssh 检查不启动进程**。

---

## 0. 摘要（给 Gate 审批者）

1. **Rust 可交付入口实际只有 3 个二进制**：
   - `richer-cli`（`richer` 为别名）：回测、虚拟/实盘引擎、M3 市场分析/策略迭代/名单工具子命令（tools fixtures 24 文件 / 180 CLI cases）、条件对拍、状态；
   - `backfill-token-creates`（`richer-collector` bin）：TokenCreate 历史回填；
   - `richer-web`（`richer-web` bin）：本地 Web 后端（Gate 0 现役路由子集）。
   - `richer-cli --help`/`status` 中列出的 `collector`、`web` **当前未在 `run_cli` 分派**（运行时 `未知子命令` exit 2）；实时采集器只经 `richer-cli engine` 内嵌 host 运行（或其回填二进），Web 只经 `richer-web` 二进运行。见 §1.4。
2. **Gate 7 的“真正切换”目前不具备放行条件**：除各 Gate 审批未完成外，最关键的未闭合项是：
   - **真实外网/真实链证据仅部分补齐（均为范围限定只读/本地，且未做真实引擎 shadow）**：Rust 回测在 182 真实 Supabase PostgREST 上跑过单代表窗口（warm/frozen；perf2 QA PASS；perf3 已合 main 未独立 QA）；M4 182 真实 ANKR WSS 只读烟测（30s TLS+WS+订阅 ack，零 DB/RPC/写）QA PASS；M4 外盘 watcher 只读烟测工具本地 loopback QA PASS（`419b12722`），**182 真实外网只读烟测随后已执行成功**（`c523dc32f` 报告：30s 毕业票 `factory.getPair` 发现 + 2 价格事件 / 20s 控制池 9 价格事件；N1 启动未 pump 即 watch 致重复 `eth_subscribe`/通知诊断；该 182 报告尚未独立 QA 复核）；M3 真实 182 只读 4 工具 / 写库工具 dry-run / GMGN `wallet_stats` 只读冒烟 QA PASS（**真实 `--commit` 写库、GMGN `--commit`/`--fetch-miss`、真实错误路径未做**）；**Rust collector/engine 从未做过真实引擎+DB+外网 shadow 对拍**，**真实链广播/回执/真实 live canary 未做**；**Rust web 未连过真实 Supabase/AVE/GMGN/apidance**（真实二进制 loopback E2E 与真实 Chrome DOM 冒烟已 QA PASS，均范围限定）。
   - **SIGINT/SIGTERM 已实现并 QA PASS**（Unix only；单信号优雅停 exit 0、第二信号 128+sig 强退 130/143、stop 顺序保持）；残余 N1–N6（非 LIFO 嵌套 API 边界 / 稳态 ≤50ms 而启动同步 RPC ~0.5s / Drop 恢复 committed 测试盲区 / 非 Unix 未交叉编译 / `tools_cli7` 依赖未跟踪 pack 快照 / `--force` 启动中写 initializing）；真实实盘 canary 未做。
   - **M2 完整 Gate 仍 INCOMPLETE**：perf2 QA PASS（182 回放 205.2s≈3.1× JS、warm 装载 68.9s≈1.27×；frozen 14.0s/206.6s；诊断 diff=0）；**perf3 已合 main（`74695aead`；182 final 回放 126.884s≈1.91× JS；诊断 diff=0；frozen 装载 10.7s；无独立 QA 报告，QA 待做）**；多窗 w1~w4/金狗工具已 QA PASS 但**未实跑多窗**；TPA active 参数化 E2E + 3 个生产修复 QA PASS + N-1..N-3 已收口（`ae06a290d`），**生产注册表仍 0 个 `tpaCheck:'active'` 类型、未跑 182 大窗、live TPA 缓冲未接线；按用户 2026-12-25 口径 TPA 不再扩大战线、不阻塞 Gate**；exact=0 时钟/ID 注入缺失；`m2-coverage-report.json` 172/165 vs 187 仍 stale。
   - **M6**：W4 共享 `case_collection` 已 QA PASS（`c2c20e91a`；642 passed）；真实二进制 loopback E2E QA PASS（`74abebee9`；196 passed）；真实 Chrome DOM 冒烟 QA PASS（`951aca0e5`/`0c2c85fa7`；范围限定；**真实数据集三支 signals 脚本与真实 DB/浏览器数据未做**）；仍缺真实 Supabase/AVE/GMGN/apidance E2E。
   - **M5 live slice 复验锚定提交 `a0e2144d` 不在 main 祖先**（main 由 `c9cda368b` recovery snapshot 带入内容，对象树不可读），证据链需 Lead/QA 裁定或基于 main 重验（X-05）。
3. 本文件把上述逐条拆成 **必须（Gate 7 前）** 与 **可接受遗留（需用户裁定）**，并给出证据要求（§3）。**未获批前不得切换 182 实盘写者。**

---

## 1. 当前 Rust 入口清单与状态（事实核对 @ `c523dc32f`）

> 核对方式：源码 `rust/crates/richer-cli/src/lib.rs` 分派 + 本地离线构建当前二进制（`CARGO_TARGET_DIR=/private/tmp/rm-m7-target cargo build --manifest-path rust/Cargo.toml --offline -p richer-cli --bin richer-cli -p richer-web --bin richer-web`，16.6s）执行 `richer-cli --help`/`status`、`richer-web --help`；**主树 `rust/target/debug/richer-cli` 为 07:53 旧构建（usage/status 已过期，不可用于门槛判定）**。

### 1.1 二进制 / 构建产物

| Rust 二进制 | 构建命令（offline） | JS 现行入口 | 功能范围 | 已知 fail-loud 缺口 / 默认关 | QA 状态（范围限定） | 真实外网/真实链 |
|---|---|---|---|---|---|---|
| `richer-cli`（bin `richer` 同名别名） | `cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli` | 见 §1.2 各子命令 | 回测、虚拟/实盘引擎、M3 工具子命令、对拍/状态 | 见 §1.2/§1.4；`collector`/`web` 未分派；SIGINT/SIGTERM 优雅退出现已实现（Unix only；残余 N1–N6）；真实 live canary/链上广播未做 | M1/M2/M3/M5 各切片 QA PASS（范围限定，见各条）；含 SIGINT QA PASS、perf2 QA PASS（perf3 已合 main 未 QA）、TPA active E2E QA PASS + N-1..N-3 收口、M3 182 readonly/dryrun/GMGN 冒烟 QA PASS | `backtest` 连过 182 真实 Supabase PostgREST（读写实验行/ticks 缓存；单代表窗口）；M3 工具 182 只读/dry-run/GMGN 冒烟为真实只读外网；**真实 `--commit` 写库、真实链广播/回执、实时 ANKR WSS 引擎运行、真实 live 均未做** |
| `backfill-token-creates`（`richer-collector`） | `cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-collector --bin backfill-token-creates` | `node scripts/backfill-token-creates.cjs --from-block <n> --to-block <n> [--platforms fourmeme,flap] [--dry]` | 按块区间 ANKR `getLogs` 回放 TokenCreate → 只写 `wss_events kind='token_create'` | 固定 `maxBlocks=20000/chunk=5000/overlap=0`；需要 `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`；未知平台/参数非法 exit 1 | M4 prod adapters 复验 PASS（范围限定；`collector_units`/`writer_backfill_units` 含 CLI 契约） | 无（curl/loopback fake 测试；未在 182 真跑） |
| `richer-web`（`richer-web`） | `cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-web --bin richer-web` | `npm run web` / `node src/web-server.js` | Gate 0 现役 163 路由 + 2 U 读页面/只读端点（W1–W8）；静态文件/模板原样服务 | 仅本地（默认 `--host 127.0.0.1`，182 禁 web）；X33/U 不迁 → 404；`DELETE /api/experiment/:id` 与 clear-all fail-closed（有数据/running→409）；`platform=gang` 创建 400；`/api/api-status` 固定 4 provider；默认 `WEB_PORT=3000`；`--repo-root` 缺省为**编译时** `CARGO_MANIFEST_DIR` 推导（部署须显式传） | M6 W1–W8 全部 PASS（51 files/2294 cases）；web curl safety PASS（181 passed；N-1..N-8）；Web N-2 脱敏 PASS；**W4 共享核心 `eab098c04` QA PASS（`c2c20e91a`；642 passed；N1–N6）**；**真实二进制 loopback E2E QA PASS（`74abebee9`；196 passed；N-1..N-6）**；**真实 Chrome DOM 冒烟 QA PASS（`951aca0e5`/`0c2c85fa7`；范围限定；N-1..N-9）** | 无（全部 loopback/fake；真实 curl 仅 loopback；未连真实 Supabase/AVE/GMGN/apidance；真实数据集三支 signals 脚本未跑） |

### 1.2 `richer-cli` 子命令矩阵

#### A. 引擎 / 回测 / 采集相关

| 子命令 | JS 现行入口 | Rust 功能范围 | 已知 fail-loud 缺口 / 默认关 | QA 状态 | 真实外网 |
|---|---|---|---|---|---|
| `backtest -e <id> [--force] [--dry-run]` | `node main.js start-experiment -e <id>`（backtest 实验）/ `node src/run-engine.js <id>` / `scripts/run-backtests-parallel.cjs` / `scripts/tmp-run-backtests-serial.sh` | 生产装配：PostgREST 读实验/策略包/roster/ticks（三通道：源实验/时间窗/Case 集合）、TickCache（warm/frozen，`BACKTEST_TICK_CACHE_FROZEN=1`）、尘 tick 门、graduation、TPA 加载、RichFa+ReplayEngine、WriteBuffer/Stats 写库、Gate 0 校验 | 无 legacy preBuy/GMGN/narrative；TPA active 仅参数化 E2E（生产注册表 0 个 active；按用户 2026-12-25 口径不再扩大战线/不阻塞 Gate）；多窗 w1~w4/金狗工具已 QA PASS 但**未实跑**；exact=0（Clock/ID 注入）未做；**perf2 QA PASS：回放 205.2s vs JS 66.432s（≈3.1×）、warm 装载 68.9s vs 54.4s（≈1.27×）、frozen 14.0s/206.6s**；**perf3 已合 main（`74695aead`；182 final 回放 126.884s≈1.91× JS、frozen 装载 10.7s、诊断 diff=0、exact 53235 全 volatile；无独立 QA 报告）**；`--dry-run` 仍需 DB 配置并读实验行（零写）；`config/default.json` 缺失允许但仍需 `config/rosters/`、`logs/`、`data/tick-cache/backtest/`；日志 `logs/experiment-<id>-<UTC日期>.log` | specs/batch/T2-T4/T5-T7/行级 fixtures/M2-T9 覆盖/idscript+gate-replay/CLI/compare 均 PASS（范围限定）；**182 单窗 B1-closed 对拍 PASS（诊断 diff=0）**；perf2 QA PASS（`qa-m2-perf-round2-verification.md`；986 passed；N1–N10）；perf3 已合 main（`m2-perf-round3-report.md`；7 crates 1629 passed）**独立 QA 待做**；TPA active 参数化 E2E QA PASS（1478/0/2；N-1..N-7；N-1..N-3 已收口 `ae06a290d`）；**完整 M2/T9 Gate INCOMPLETE** | **是（仅 182 真实窗口 2026-12-23T00:00Z~2026-12-24T04:40Z 的真实 Supabase PostgREST 读写；tick 来源为 182 缓存/DB，非实时 ANKR WSS）** |
| `engine -e <id> [--dry-run] [--status] [--force] [--approve-live] [--max-runtime-ms N] [--base-config <path>] [--env-file <path>]` | `node main.js start-experiment -e <id>`（virtual/live；live 唯一合法入口） | M5：加载实验/策略包/Gate0/锁/状态；virtual/live；fourmeme/flap/both；生产 collector host（`CollectorRuntime`+ThreadedWsTransport+safe-curl RPC+共享 FA/TokenPool/WssEventWriter/SenderResolver）+ 外盘 watcher 泵 + 生产 trader（pure-Rust secp256k1 signer）+ Telegram/事件 sink；`--dry-run` 零写 | live 缺省拒绝 exit 3，须显式 `--approve-live`；`RICHER_ENGINE_TEST_MODE=1` 拒 live；backtest 拒绝（用 `backtest`）；gang fail-fast；**SIGINT/SIGTERM 优雅退出已实现（Unix only；`signal.rs` libc sigaction）**：单信号 exit 0 + 日志两行 + JSON `stoppedBySignal` + status PATCH + 锁释放 + stop 顺序 `eventWriter→senderResolver→collectors`，第二信号 `_exit(128+sig)`=130/143（跳过清理/锁 stale 自愈），dry-run/status/backtest 不安装 handler，`--max-runtime-ms` 契约不变；残余：稳态轮询 ≤50ms 而启动同步 RPC 可致 ~0.5s、非 Unix 未交叉编译、`--force` 启动中信号可能先写 initializing；`check_production_network_prereqs` 未接 CLI；TickHooks Noop（无 live TPA `_onTickBuffered`/TxSeenSignal；TPA live 缓冲未接线）；`wait_token_idle` 即时且引擎未消费；外盘 SubAck 超时无 `ClientEvent`；N11 50ms 轮询未在 182 量化；OQ-M5-16 OPEN；真实签名/广播/回执未实测；`--status` 仍要求 DB 配置 | M5 core/traders/orchestration/live slice（复验 2 锚定 `a0e2144d`，**该提交不在 main 祖先**）/prod adapters/CLI/bridge（文档复验 PASS `199a52b50`，N-R1 closed）/SIGINT（`qa-m5-sigint-graceful-verification.md`；clean 916/1 预存 fixture→补文件 917/0/0；N1–N6）均 PASS（范围限定）；**无真实 live/链上证据** | 无（loopback fake PostgREST/WSS/RPC；无真实 ANKR/链广播；M4 ANKR 只读烟测为独立 example，不是 engine 路径） |
| `run-engine -e <id> [--dry-run] [--force] [--max-runtime-ms N]` | `node src/run-engine.js <id>`（virtual/backtest；live 显式拒绝） | 等价 JS run-engine：仅 virtual；live 在 initialize/start 前拒绝；默认 initialBalance=100（不读 config.virtual） | 同 engine；`backtest` 实验也被拒绝（应使用 `backtest`）；信号优雅停行为与 engine 同（PATCH `running,stopped`，start-experiment 为 `running,running,stopped`） | 同 engine 切片（CLI 测试覆盖；SIGINT QA 真实二进制 probe） | 无 |
| `start-experiment -e <id> [..]` | `node main.js start-experiment -e <id>` | **dispatch 别名**（与 `engine` 同实现；usage 未单列） | 同 `engine` | M5 CLI 测试；SIGINT QA | 无 |
| `collector` | `src/collectors/*` 由引擎进程内嵌 | **usage/status 列出但 `run_cli` 未分派 → `未知子命令` exit 2**；当前无独立常驻 collector 二进 | 若要独立采集器需新入口/新审批；现只可经 `engine` 内嵌或 `backfill-token-creates` 回填 | 不适用（不存在） | 无 |
| `web` | `node src/web-server.js` | **usage/status 列出但 `run_cli` 未分派 → exit 2**；请用 `richer-web` 二进 | 同上 | 不适用（不存在） | 无 |

#### B. 策略迭代 / 分析 / 名单工具（M3；工具子命令均 QA PASS 范围限定；tools fixtures 24 文件 / 535 ops / 180 CLI cases；specSha 当前 `9cbed7d5…`，`--check` OK（766 条））

> 共同点：生产二进制经 `ProdStore::from_env()`（**只接受 `SUPABASE_SERVICE_KEY`，拒绝 anon-only**；`RJ_ROOT` 存在时 `.env` 取 `<RJ_ROOT>/config/.env`，否则 `./config/.env`；safe `curl -K` 0600；仅在真正 DB 访问时校验/建连，DB-less 模式如 `cheat-regression --list` 不触碰网络）；GMGN 工具用 `CurlGmgnTransport`（safe curl 0600 + `X-APIKEY` + 429 退避/脱敏）。**真实 182 冒烟已交付并 QA PASS（范围限定；`qa-m3-182-smokes-verification.md`；B=0 N=12）**：只读 4 工具（`exp-types`/`scan-unknown-factors`/`noconv-tokens`/`strategy migrate-debounce` dry-run；3 工具逐字节一致、1 集合一致仅已登记排序差异）、写库工具 dry-run（`clone-experiment --dry`/`exp-cleanup` 缺省 dry-run/`migrate-debounce` dry-run/`strategy deploy` dry-run/`backtest-token-case --dry/--report` 6 路径逐字节一致）、GMGN `wallet_stats` 单次真实只读（HTTP 200/code=0/293ms）；**真实 `--commit` 写库、`.single()` Accept、upsert/PATCH/DELETE、`--fetch-miss`、真实 GMGN 401/403/429/网络错误均未做**；**⚠ `case-sync --list` 并非零写**（见该行）。

| 子命令 | JS 现行入口 | 范围 / 缺口 / 默认关 | QA 状态（范围限定） |
|---|---|---|---|
| `build-wallet-profiles [--threshold N] [--days N] [--dry-run] [--resume]` | `node scripts/build-wallet-profiles.cjs ...` | TPA 离线画像；真实 PostgREST 网关已接；`--dry-run` 零写 | PASS（M3 wallet-profile-scoring / 只读真实传输） |
| `scan-unknown-factors` | `node scripts/scan-unknown-factor-conditions.cjs` | 只读扫描；退出码 1=有命中；Rust 全表分页拉全（JS max-rows 1000 缺口，DIV-M3-TOOLS-002 accepted-lead） | PASS（tools 批 / 只读真实传输） |
| `cheat-regression [mode]` | `node scripts/cheat-detection/run.mjs ...` | `--list`/`--dry`/`--replay`/`--archive`/`--update-expect`/`--experiment --dry`；**需实时 Jev 的入口（run 非 dry / `--add` / `--experiment` 非 dry）→ `UNSUPPORTED_LIVE_LLM` exit 3** | PASS（tools 批；Jev exit 3 为 Gate 0 设计） |
| `golden-dog-miss [args]` | `node scripts/golden-dog-miss/run.mjs ...` | 金狗漏买定位；分页/`.in` 批 100（DIV-M3-TOOLS-002）；退出码 quirk 复刻 JS | PASS（tools 批） |
| `build-token-profiles (--experiment <id> \| --days <N>) [--resume <file>]` | `node scripts/build-token-profiles.cjs ...` | bsc-v3 离线分类；协议行逐字；真实 PostgREST | PASS（tools 批） |
| `build-gmgn-wallet-profiles`（别名 `gmgn-wallet-profiles`） | `node scripts/build-gmgn-wallet-profiles.cjs ...` | GMGN 画像回填；需 `GMGN_API_KEY`；`--commit` 才请求写；429/脱敏 | PASS（GMGN HTTP / tools 批） |
| `gmgn-token-forensics --token <0x40hex> [--anchor <ISO>] [--window <sec>] [--fetch-miss]` | `node scripts/gmgn-token-forensics.cjs ...` | 只读参与者画像；`--fetch-miss` 才写 `gmgn_wallet_profiles` | PASS（GMGN HTTP / tools 批） |
| `exp-types <id> <csv>` | `node scripts/tmp-noconv-exptypes.cjs <id> <csv>` | 只读核对激活表；0 相符 / 8 不符 / 4 缺实验 / 2 用法 | PASS（tools 批） |
| `exp-window <id> <startISO> <endISO> <名> [描述]` | `node scripts/tmp-mm-set-window.cjs ...` | 写库改写刚克隆时间窗回测行；断言失败 exit 9 | PASS（tools 批 / 写库传输） |
| `buy-point build-set ...` | `node scripts/buy-point/build-set.mjs ...` | 买点测试集构建；`loadLadderLegs` 读 `definition.buyLegs`（DIV-M3-TOOLS-001 accepted-lead） | PASS（tools 批） |
| `buy-point build-set-signals --set <name>` | `node scripts/buy-point/build-set-signals.cjs --set <name>` | 标记 sets 信号文件；真实 PostgREST | PASS（tools 批） |
| `buy-point run ...` | `node scripts/buy-point/run.mjs --set <set> ...` | **仅 `--dry` 确定性路径**；非 dry → `UNSUPPORTED_LIVE_LLM` exit 3（不迁 Jev） | PASS（tools 批） |
| `strategy deploy` | `node scripts/deploy-trading-strategy.cjs [--commit]` | 策略包部署；dry-run 本地/`--commit` 写库 | PASS（写库传输） |
| `strategy derive-pack` | `node scripts/deploy-factor-generation-pack.cjs ...` | 对拍包派生；同名/等价拒入库 | PASS（写库传输） |
| `strategy migrate-debounce` | `node scripts/migrate-sell-debounce-legs.cjs ...` | 卖腿去抖迁移；缺省 dry-run，`--commit` 写库 | PASS（写库传输） |
| `clone-experiment ...` | `node scripts/clone-experiment.cjs ...` | 整包 config 复制/策略包引用转换/实验层点位类型等；`--dry` 零写；只建行不启动 | PASS（写库传输） |
| `noconv-tokens <expId>…` | `node scripts/tmp-noconv-tokens.cjs ...` | 逐票回合归因（加宽买信号匹配）；真实 PostgREST | PASS（tools 批） |
| `case-sync (--collection <名\|uuid> [--token 0x…] \| --list)` | `node scripts/sync-case-collection.cjs ...` | 复用 `richer-analysis::case_collection` 核心；串行链/租约/水位；真实 PostgREST；**⚠ `--list` 非零写**：JS/Rust `list()` 均先 `_ensureSweep` 发 PATCH `case_collection_tokens`（`sync_state='syncing'→'failed'`，`sync_started_at < bootAt`）；按安全规则未在 182 实跑（需显式绕过 sweep 开关或操作者知情） | PASS（写库传输 / T9）；182 `--list` 安全排除（S1） |
| `exp-cleanup [args]` | `node scripts/exp-cleanup.cjs ...` | 归档/派生导出/级联删除/回读；缺省 dry-run，`--commit` 才写库；**顺序执行 vs JS 并发 = DIV-M3-TOOLS-005 accepted-lead**；红线：只经用户裁定删实验 | PASS（写库传输） |
| `exp-cleanup-{list,archive,delete,readback}` | `node scripts/exp-cleanup-{list,archive,delete,readback}.cjs` | 旧版四步脚本；legacy readback exit 3 bad | PASS（写库传输） |
| `backtest-token-case [args]` | `node scripts/backtest-token-case.cjs ...` | 单 token 门链回测；`create --commit` 只建行不启动、`--run`/`--report`；`create` 忠实复刻 JS `save()` 吞错 | PASS（写库传输 / tools 批） |
| `build-sybil-clusters [args]` | `node scripts/build-sybil-clusters.cjs ...` | 读 pair 缓存 gz；`--commit` 写 `config/rosters/sybil-clusters.json` | PASS（T13） |
| `build-machine-wallets-roster [--write]` | `node scripts/build-machine-wallets-roster.cjs ...` | 机器钱包名单回填；`--write` 落 roster | PASS（T13） |
| `scan-copy-trade-clusters [--from-cache] [--commit] [--help]` | `node scripts/scan-copy-trade-clusters.cjs ...` | 只读扫 ticks → pair 缓存 → roster；`--from-cache` 无 DB 可跑 | PASS（T13） |
| `daily-parse <kind>` | `scripts/daily-model-update/lib/parse.js`（daily 管线 stdin 协议） | 纯函数 stdin→stdout 协议解析（token/wallet/sybil-scan/sybil-build） | PASS（T13） |

#### C. 对拍 / 状态 / 杂项

| 子命令 | 功能 | 状态 |
|---|---|---|
| `status` | 打印构建/迁移阶段 JSON（**注**：当前 `migrationStage="M3-real-transport-write"` 落后于实际 M5/M6 切片，仅作构建新鲜度参考，不作品质断言） | 本地已验证 |
| `parity condition` / `condition` | stdin 条件用例 → `richer-strategy` ConditionEvaluator JSONL | M1-T1 QA PASS |
| `parity condition-bench` / `condition-bench` | 条件基准计时 | M1-T1 QA PASS |
| `parity --help` | 仅列 condition/condition-bench | 本地已验证 |
| `--help`/`-h`/`help` | 用法 | 本地已验证（**含未分派的 `collector`/`web` 行，见 §1.4**） |

### 1.3 关键默认关 / 范围外行为（核对 `strategy_pack.rs`、`gate0.rs`、`active-surface.md`）

- **Gate 0 启动 fail-fast**（引擎/回测 initialize 前）：E1 gang 平台/legacy gang meta → 拒启；E5 实验 `preBuyCheck`（含 `knownFactorShortCircuit`）→ 拒启；E6 `strategiesConfig.permanentBlockCondition` → 拒启；E7 实验 `onlineProfile.enabled=true` → 拒启；E8 实验 `gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck` `enabled=true` → 拒启；E3/E4 买/卖腿 7 个 legacy 字段（`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition`/`cheatCheckCondition`/`narrativeCallCondition`/`narrativeTriggerCondition`/`narrativePrefetchCondition`）非空 → 拒启；Jev v1 模块（`modules.cheatCheck|actFrontGate|buyPointCheck` 非 `"v2"`）→ 拒启；E2b unified-v2 完整性（U1/U2/U3）。
- **ObservationSignalService 实际在范围内**（默认关；Lead B3；`eng-live-observation-001` + `eng-gate0-e8-observation-exception-ok`；与 `active-surface.md` §2 的旧表述冲突，见 §6）。
- **`corpusEnrich`**：base 默认 `enabled:true` 属活跃配置，**不触发 Gate0**；Rust 不迁 `TokenCorpusEnricher`（DIV-M5-CORPUS：不补采语料/不更新 `raw_api_data`，保留 `narrative_material_id` 轻量提取）。
- **`backtest.knownFactorShortCircuit`**：仅 JS 回测路径；Rust M5 不读 `backtest.*`（E11，忽略）。
- **Jev 真调入口**：`cheat-regression` 非 dry/`--add`/`--experiment` 非 dry 与 `buy-point run` 非 `--dry` → `UNSUPPORTED_LIVE_LLM` exit 3（禁止在进入任何 DB/文件/网络前调用）。
- **`richer-cli engine` live**：缺 `--approve-live` → exit 3；`RICHER_ENGINE_TEST_MODE=1/true` → 拒 live（exit 3，进程 env 优先于 dotenv）。
- **信号退出安装范围**：仅 `engine` / `run-engine` / `start-experiment` 非 dry-run/status 安装 SIGINT/SIGTERM handler（Unix only；`libc` `cfg(unix)` 依赖）；`--dry-run`/`--status`/`backtest` 不安装（默认信号处置）；非 Unix `install()` 返回明确 Err，CLI 告警后继续（本机未交叉编译）。
- **TPA active（`tpaCheck:'active'`）**：生产/默认注册表 29 类型 **0 个 active**；默认路径不触发 TPA 门预载与钱包索引（日志「跳过 TPA 门预载与钱包索引」）；参数化接缝仅在测试/注入注册表下启用（E2E 7 项 + JS oracle 49 cases 已 QA PASS）；**M5 live TPA tick 缓冲（`initWalletTicksBuffer`/`preloadRecentWalletTicks`/`ingestWalletTick`/`trimWalletTicksBuffer`）未接线**；按用户 2026-12-25 口径 TPA 不再扩大战线、不阻塞 Gate。
- **外盘**：`fourmemeWs/flapWs.externalMarket.enabled` 循实验 config；dry-run 用 `UnavailableExternalMarketFactory` 占位；非 dry-run 用 `ProdExternalMarketFactory`。M4 外盘 watcher 只读烟测入口为库+example（`richer-collector/src/external_watcher_smoke.rs` / `examples/external_watcher_smoke.rs`，**未接生产 CLI**），本地 loopback 测试+报告 QA PASS（`419b12722`），**182 真实外网只读实测已执行成功**（`c523dc32f`：毕业票池发现 + 2 价格事件；控制池 20s + 9 价格事件；零 DB/写/发单，无 key 泄漏；发现 N1 重复订阅诊断；**182 报告尚未独立 QA**）；未做引擎桥真实宿主 pump / DB 落库对照 / 实时 JS↔Rust shadow。

### 1.4 已实证的入口缺口（本地二进制实测，2026-12-25）

```text
$ /private/tmp/rm-m7-target/debug/richer-cli collector
richer: 未知子命令 "collector"（见 --help）      # exit 2
$ /private/tmp/rm-m7-target/debug/richer-cli web
richer: 未知子命令 "web"（见 --help）            # exit 2
```

- `usage()` / `status_json().subcommands` 仍列 `collector`、`web`，**会误导操作者**；runbook 执行层只认实际分派（`richer-web` 二进 / `engine` 内嵌 collector）。冻结前建议 PM/研发二选一：补分派或从 usage/status 移除（需用户/Lead 决定；本文件不改代码）。
- 主树 `/Users/nobody1/Codes/richer-js/rust/target/debug/richer-cli`（07:53 构建）`status` 为 `M2-batch2`、`--help` 文案过期；**任何 182 部署必须以本次构建产物重新打印并断言，不得复用旧 target**。
- `status.migrationStage` 仍为 `M3-real-transport-write`；`engine.rs` 头注释仍写“production signing is fail-loud unavailable”（实际已接 `Secp256k1WalletFactory`/`ProdTraderFactory`）——均已知滞后，见 §6。

---

## 2. 182 部署 / 切换 Runbook 草案（待用户 Gate 审批后执行）

> 本章是**执行草案**：当前不执行。原则：**先离线/Cargo 验证 → 影子/回测对拍 → 独立 canary 实验 → 才谈写者切换**；任何一步失败即停、不跳步。

### 2.1 前置红线与原则

1. **Gate 未批不执行**：Gate 1–6 与 Gate 7 须有用户审批留档；live canary 须另有用户明确批准。
2. **182 主树只读原则**：部署在**隔离 worktree**（如 `/home/ubuntu/richer-js-rust-<tag>`，`git worktree add --detach`）构建与运行；**不修改 `/home/ubuntu/richer-js` 主树**；注意 182 主树 cron 06:30/22:30 自动 `git pull --rebase origin main`，HEAD 会自变——启动实验前必须核对主树 HEAD 或用隔离树。
3. **不删有数据的实验行**：Rust 工具 `exp-cleanup --commit` 仅限用户裁定目标；误跑实验只停止 + 置 stopped 留行。
4. **182 禁止 web**：`richer-web` 只允许本地 loopback 运行（`--host 127.0.0.1`）。
5. **DDL 先于进程重启**：本轮盘点未发现 Rust 侧新增表/列 DDL；若后续提交引入，必须先按红线在 Supabase SQL Editor 执行并核对。
6. **单写者**：同一 experiment id 任意时刻只能有一个 JS 或 Rust 写者。JS/Rust 实验级锁兼容（`${TMPDIR:-/tmp}/richer-js-exp-<expId>.lock`，argv 含实验 id，读取 `/proc/<pid>/cmdline` 判定）；**但锁是单机 tmp 锁，跨机防不了**。
7. **stop 顺序红线**：`eventWriter → senderResolver → collectors`（Rust `CollectorRuntime::stop` 与引擎 `AbstractEngine::stop` 均已按此序；外盘 watcher 在 collectors 之后停）。
8. **不打印 secret**：`.env` 仅以键名/存在性核对；不 `cat .env`、不把 key 写命令行/日志；curl 走 `0600` 临时 `-K` 文件。
9. **本地不跑重查询**：所有 182 DB/大窗操作只在 182 执行；本地只做单行/小结果读取。
10. **构建依赖**：Rust 工具链 `rustc/cargo 1.100.1`；`--offline`（`Cargo.lock` 锁定）；运行期依赖系统 `curl`（PostgREST/RPC/GMGN/Telegram/AVE/API-status）与 `openssl s_client`（`wss://`）；JS 仅用于对拍/回归/rollback，不参与 Rust 进程运行。

### 2.2 构建与版本闸门（182 隔离 worktree 内）

```bash
source "$HOME/.cargo/env"
WT=/home/ubuntu/richer-js-rust-m7          # 隔离 worktree（不写主树）
cd "$WT"

# 1) 树闸门：目标提交必须是 HEAD 祖先 ∧ 已跟踪文件干净 ∧ HEAD 等于目标（按发布记录填）
TARGET=<待发布commit>
git merge-base --is-ancestor "$TARGET" HEAD || { echo "FAIL: HEAD 不含 $TARGET"; exit 1; }
test -z "$(git status --short | grep -v '^??')" || { echo "FAIL: 已跟踪文件有改动"; exit 1; }
git rev-parse HEAD
git log -1 --oneline

# 2) 版本打印与断言（注册表版本以本树为准；当前 main 实测 PT333 / FP183 / SPT8）
node -e "const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');const S=require('./src/market-analysis/sell-point-type-router.js');console.log('PT='+R.POINT_TYPE_VERSION,'FP='+FP.FACTOR_PREBUY_VERSION,'SPT='+S.SELL_POINT_TYPE_VERSION);process.exit(R.POINT_TYPE_VERSION==='PT333'&&FP.FACTOR_PREBUY_VERSION==='FP183'&&S.SELL_POINT_TYPE_VERSION==='SPT8'?0:3)"

# 3) 离线构建（三二进制；CARGO_TARGET_DIR 独立，避免复用旧 target）
export CARGO_TARGET_DIR=/home/ubuntu/richer-js-rust-target-m7
cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli
cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-collector --bin backfill-token-creates
cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-web --bin richer-web
sha256sum "$CARGO_TARGET_DIR/release/richer-cli" \
          "$CARGO_TARGET_DIR/release/backfill-token-creates" \
          "$CARGO_TARGET_DIR/release/richer-web"

# 4) 新鲜度/用法断言（不要用旧二进制）
"$CARGO_TARGET_DIR/release/richer-cli" --help | grep -q 'backtest -e <id>'
"$CARGO_TARGET_DIR/release/richer-cli" status
"$CARGO_TARGET_DIR/release/richer-web" --help

# 5) 配置/数据前置（只查存在性/权限，不打印内容）
test -f config/default.json && echo default.json-ok
test -d config/rosters && echo rosters-ok
test -f config/.env && stat -f '%Sp %N' config/.env 2>/dev/null || stat -c '%A %n' config/.env
test -d logs && echo logs-ok
test -d data/tick-cache/backtest && echo tick-cache-ok
```

补充闸门：
- 策略包版本/内容与 Gate 0 一致：在 182 用现有 JS dry-run（`node scripts/deploy-trading-strategy.cjs --dry` 或等价只读）核对库内 `trading-standard-v1` 版本；Rust `engine --dry-run` 也会过 Gate0/策略包校验（见 §2.4）。
- Rust `richer-web` 的 `--repo-root` 必须显式指向部署树（默认值是**编译期** `CARGO_MANIFEST_DIR` 推导，换树/搬二进制会指错）。
- 构建后如要自动回读覆盖率：`node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/m2cov.json` 与 `check-m5-coverage.cjs --report /tmp/m5cov.json`（两者纯 JS 零依赖，本地已验证可跑）。

### 2.3 环境变量 / 配置 / `.env` 要求（只列键名，绝不回显值）

| 组件 | 必需 / 可选键 | 语义与红线 |
|---|---|---|
| `richer-cli engine` / `backtest` / `backfill-token-creates` / M3 工具 | `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`（**必需**） | `PostgrestStore::from_env` 与 `SupabaseDbClient::from_env` 强制 service key（N7 accepted-lead；anon-only 拒启 fail-loud）；工具 `ProdStore` 也仅 service key；key 进 0600 临时 `curl -K` 文件，不进 argv/日志 |
| `richer-web` | `SUPABASE_URL` + (`SUPABASE_SERVICE_KEY` 或 `SUPABASE_ANON_KEY`) | web 保持 JS fallback（先 SERVICE 后 ANON）；`/api/supabase-config` 只暴露 URL + ANON；生产仍应配 SERVICE；`db_config()` 失败文案与 JS `dbManager.js` 一致 |
| 采集 / RPC（engine / backfill） | `ANKR_WS_URL` 或 `ANKR_API_KEY`（WSS 端点）；`ANKR_HTTP_RPC_URL` > `ANKR_API_KEY` > `ANKR_WS_URL` 尾 key > 公共 dataseed | 缺 WSS 端点 collector 报错；两个回填 provider 独立（`tokenCreateBackfill.rpcUrl` / `quoteRate.backfillRpcUrl`） |
| 钱包/加密 | `ENCRYPTION_KEY` | engine 钱包解密用；web 缺 key 时加密操作 fail-fast 500（DIV-M6-009：不生成临时 key）；182 须与 JS live 实验同一 key（核对 sha256 前几位，不打印值） |
| Telegram | `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`（可选但实盘强烈建议） | 仅当 `config/default.json` `telegram.liveAlerts.enabled===true` 时 live 构造 notifier（当前仓库 `config/default.json` 该值为 `true`，启动前仍核对）；缺失静默禁用，交易不受影响 |
| GMGN / AVE / API-status | `GMGN_API_KEY`；`AVE_API_KEY`；apidance key（web W7 现有 env 约定） | GMGN 工具缺 key 在任何 HTTP 前 fail-loud；web W7 四 provider `[apidance, ave, gmgn, ankr]` |
| Web 本地 | `WEB_PORT`（缺省 3000）、`ALLOWED_ORIGINS`、`API_TOKEN`（可选）、`WEB_BASE_URL`（缺省 `http://localhost:3010`）、`LOG_LEVEL` | 仅本地 loopback；`API_TOKEN` 缺省不挂鉴权；与 JS 现有 env 同名 |
| 安全/调试 | `RICHER_ENGINE_TEST_MODE`（`1`/`true` 拒 live）；`BACKTEST_TICK_CACHE_FROZEN=1`；`RJ_ROOT`；`LOG_LEVEL` | **进程 env 优先于 `.env`**（dotenv fill-missing）；测试模式拒 live 为进程安全锁，不能被 `.env` 覆盖 |
| 文件 | `config/default.json`（engine/backtest/web 启动依赖；backtest 缺失为 `None` 但生产应存在）；`config/.env`；`config/rosters/*`；`logs/`；`data/tick-cache/backtest/` | **相对路径以进程 cwd 为根**（除 web `--repo-root`）；部署命令一律在部署树根执行 |
| `.env` 语义 | Node `dotenv@16.6.1` 兼容（共享 `richer_core::dotenv`；引号/注释/BOM/CRLF 等 17,683 组对拍 0 diff） | 真实 `config/.env` 曾触发 `ENCRYPTION_KEY` 尾部 `#` 截断差异（B1，已修复）；部署前可在 182 只读比对长度/sha，不打印值 |

### 2.4 启动命令矩阵（审批通过后；示例路径按部署树）

```bash
cd "$WT"
RCLI="$CARGO_TARGET_DIR/release/richer-cli"

# 0) 只读状态（要求 DB env；不取锁）
"$RCLI" engine -e <expId> --status

# 1) 引擎 dry-run（只加载+Gate0/策略包/初始化校验；不写状态、不启动 collector、不取锁残留）
"$RCLI" engine -e <expId> --dry-run

# 2) 虚拟实验（常驻；日志重定向到 logs/experiment-<id>-<UTC日期>.log）
setsid nohup "$RCLI" engine -e <expId> --force \
  > "logs/experiment-<expId>-$(date -u +%F).log" 2>&1 &

# 3) 实盘 canary（仅用户批准后；必须显式 --approve-live；确保 RICHER_ENGINE_TEST_MODE 未置位）
#    推荐有限运行窗演练（到点自动 stop）；紧急停止发单次 SIGINT/SIGTERM 走优雅 stop
#    （⚠第二信号 128+sig 强退跳过清理；SIGKILL 不可捕获）：
setsid nohup "$RCLI" engine -e <liveExpId> --approve-live --force --max-runtime-ms 3600000 \
  > "logs/experiment-<liveExpId>-$(date -u +%F).log" 2>&1 &

# 4) 回测（warm / frozen；实验须为 backtest 且已克隆建行）
"$RCLI" backtest -e <btExpId> --dry-run
TZ=UTC "$RCLI" backtest -e <btExpId> --force
TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1 "$RCLI" backtest -e <btExpId> --force

# 5) 本地 Web（只本地 loopback；绝不 182）
"$CARGO_TARGET_DIR/release/richer-web" --repo-root "$WT" --host 127.0.0.1 \
  > "logs/richer-web-$(date -u +%F).out" 2>&1 &

# 6) TokenCreate 回填（dry 先行）
"$CARGO_TARGET_DIR/release/backfill-token-creates" --from-block <n1> --to-block <n2> --platforms fourmeme,flap --dry
"$CARGO_TARGET_DIR/release/backfill-token-creates" --from-block <n1> --to-block <n2> --platforms fourmeme,flap

# 7) 工具（先只读/dry-run；写库仅 --commit；按需 RJ_ROOT）
RJ_ROOT="$WT" "$RCLI" clone-experiment --src <src> --name <name> --dry
RJ_ROOT="$WT" "$RCLI" exp-cleanup --before <expId>          # 缺省 dry-run；--commit 必须用户裁定
```

说明：
- **日志路径**：`richer-cli engine` 的引擎/collector 日志走 stdout/stderr（`StdLogger`，无内置 FileLogger），所以必须像上面一样把 stdout/stderr 重定向到 `logs/experiment-<id>-<UTC日期>.log`（与 JS 日志命名对齐，便于完整性检查 grep）；`richer-cli backtest` 自带 `FileLogger` 写 `logs/experiment-<id>-<UTC日期>.log`；`richer-web` 写 `logs/experiment-web-server-<UTC日期>.log` + stdout。
- `richer-cli engine --dry-run` 仍会 `PostgrestStore::from_env` 与加载实验行（零写、零 collector 启动、零门服务构造）。
- `richer-cli run-engine` 等价虚拟入口（live 拒绝；默认 initialBalance=100）；`richer-cli start-experiment` 是 `engine` 的别名。
- **引擎 SIGINT/SIGTERM 优雅退出（Unix only，已实现并 QA PASS）**：单信号 → 记 flag → 主循环顶部/`pump_host` 后退出 → `AbstractEngine::stop`（顺序 `eventWriter → senderResolver → collectors` → 外盘 watcher）→ 日志两行「收到 {SIGINT|SIGTERM}，开始优雅停止…」「优雅停止完成」→ 释放锁 → 结果 JSON 附加 `stoppedBySignal` → exit 0；单信号 `status=running→stopped` PATCH。**第二信号** `libc::_exit(128+sig)`（130/143）立即强退，**跳过清理/锁释放/最终 JSON**（锁 stale 由下次启动死 pid 自愈）。启动中（initialize 后/start 前）信号：不写状态、释放锁、exit 0（`--force` 分支可能已写 initializing，见残余）。`--dry-run`/`--status`/`backtest` 不安装 handler（默认信号处置）。延迟：稳态轮询 `≤50ms`（实测 signal→开始日志 9ms、→退出 54ms），**但启动时 collector `start()` 同步 `fetch_bnb_usd()` RPC 可致 ~0.5s，`pump_host` 阻塞 I/O 同理顺延**。非 Unix：`install()` 返回 Err，CLI 告警后继续（未实际交叉编译）。`--max-runtime-ms <ms>` 到点 stop 契约不变（`--max-runtime-ms 0` 适合 start→立即停止演练）。残余 N1–N6 见 §3.5。

### 2.5 单写者切换步骤（先离线 → 影子 → canary → 切换）

> **诚实说明**：当前 Rust live 引擎**没有“只读不写单”的影子模式**（`--dry-run` 不启动 collector/引擎；`RICHER_ENGINE_TEST_MODE` 直接拒 live）。因此“影子”只能通过 **(a) 同窗口回测对拍**、**(b) 独立虚拟实验（Rust 写自己的实验行）**、**(c) loopback/假 transport 集成验证** 实现；真实 live 写者切换必须是“停 JS → 起 Rust”的硬切换，**不能**同实验 id 并行。按平台灰度只能是**不同实验行/不同账户**（例如 fourmeme 与 flap 各一个实验），不能把一个 `both` 实验拆给两个引擎。

**阶段 0：离线与本地验证（不触碰 182 生产写者）**
1. 跑 `gates/m7-active-surface-freeze-checklist.md` 的本地/Cargo/对拍命令，全绿或逐项留档。
2. 在隔离 worktree 构建并记录 `HEAD` + 三二进 `sha256sum` + `richer-cli status`/`--help`/`richer-web --help` 输出到发布记录。

**阶段 1：影子（读取/回测对拍；零 182 写者变更）**
1. 182 隔离树新建回测窗口/克隆实验（**只建行不启动**），用 Rust `backtest --dry-run` 验证配置/策略包/Gate0；再跑 `backtest`（warm 与 frozen）并导出 JS↔Rust 对拍 JSON（`export-backtest-parity.cjs` + `compare.cjs --module backtest`）。
2. 证据闸门：行匹配 missing=0/extra=0；诊断模式（`--ignore-volatile` + 已登记 volatile 忽略）`diffCount=0`；完整性三条全 0；stats/metrics 一致；**不删除任何实验行**。
3. 如需引擎行为影子：在**另一个新建虚拟实验行**（不是 live 行）跑 Rust `engine`，观察启动/日志/DB 写入；与 JS 虚拟基线对比只作观测，不替代 live 验收。

**阶段 2：canary（独立小额实验；用户批准后）**
1. 按 `docs/live-acceptance-runbook.md` 的 0.001 BNB 最小闭环另建 **独立 canary 实验行/独立执行器钱包**（绝不复用正式 live 实验 id；不再用旧 web 创建页建正式 live 口径，克隆命令按 live runbook 4b）。
2. 先跑 `richer-cli engine -e <canary> --dry-run`（Gate0/策略包/初始化校验）→ 记录输出。
3. 启动：`RCLI engine -e <canary> --approve-live --force --max-runtime-ms <演练窗>`（先短窗），日志重定向；按 §2.6 逐项核对；小额成交/卖单/余额差/持仓恢复/失败路径（run-engine 拒 live、现金门、非 BNB 计价盘 flap 预期 revert 等）。短窗演练优先用 `--max-runtime-ms` 到点停；需提前停时发**单次** `SIGINT`/`SIGTERM` 走优雅 stop（不发第二信号）。
4. canary 证据齐备后才考虑正式实验。

**阶段 3：写者切换（正式实验；逐实验执行，任何时刻单写者）**
1. **停 JS（先）**：向 JS 进程发 `SIGINT`/`SIGTERM`（其 graceful stop 会按 `eventWriter → senderResolver → collectors` 停并置 `status=stopped`）；等待进程退出（不 `kill -9` 除非超时且按 §2.7 记录风险）。
2. **清点**：
   - 确认 JS 进程已无：`pgrep -af 'main.js start-experiment.*<expId>|run-engine.js.*<expId>'` 为空；
   - 确认锁不存在或 pid 已死：`cat "${TMPDIR:-/tmp}/richer-js-exp-<expId>.lock"`（若残留死 pid，锁自愈；**不要带活 pid 强启**）；
   - `richer-cli engine -e <expId> --status` 应为 `stopped`（或按操作流程置 stopped；**绝不删行**）；
   - 链上余额核对：`balanceOf` 终裁（按 live-restore-alignment；trades 行计数会误报）；
   - DB 无同实验/其他冲突写者；无其他 backtest 在跑（回测只串行）。
3. **起 Rust（后）**：`RCLI engine -e <expId> --approve-live --force`（正式长跑；停止用单次 `SIGINT`/`SIGTERM` 优雅停或 `--max-runtime-ms` 窗口；Unix only）。启动后立即做 §2.6 全部检查；首小时密切观察日志/持仓/成交。
4. **全程单写者**：启动前后各做一次进程+锁+DB 状态“连续两次判空/判活”检查；任何时刻不得出现 JS 与 Rust 同时持有/写同一实验。

### 2.6 监控 / 健康检查 / 日志 / 完整性

**日志路径与检查（必须 grep，不能肉眼扫）**
```bash
L="logs/experiment-<expId>-$(date -u +%F).log"
# 引擎启动/策略包/门链/live 关键行（Rust 文案与 JS 可能有差异，冻结前需补充 Rust 实际关键行清单）
grep -n "策略包解析\|门链配置\|事件循环已启动\|引擎启动\|live" "$L" | head -40
# 完整性三条（必须全 0）
grep -ac '\[ERROR\]' "$L"; grep -ac '落库失败' "$L"; grep -ac '因子门异常' "$L"
# live 关键丢行告警
grep -ac 'LIVE_TRADE_ROW_LOST\|SignalRowLost' "$L"
```
- **Rust 引擎日志为 stdout/stderr 重定向**，无自写文件；轮转/留存由重定向策略决定；先头 `stdbuf -oL` 可不加（StdLogger 立即 println，但管道/文件重定向下 Rust `println!` 通常行缓冲？——若需实时观察建议 `tee` 或 `script` 记录，冻结前验证）。
- **健康检查清单**（每项记录时间戳与输出）：
  1. 进程与 cwd：`pgrep -af 'richer-cli engine -e <expId>'`；`readlink /proc/<pid>/cwd` 应在部署树；无 Node 同名实验进程；无隐藏 Node 进程（见附录脚本草案）。
  2. 锁：锁文件存在且 `pid` 活、cmdline 含 expId。
  3. DB：`richer-cli engine -e <expId> --status`；`experiments.status=running`；`started_at` 更新；`stopped_at` 空。
  4. 采集活性：`wss_price_ticks` 新行推进（**小窗只读查询在 182 执行；本地不做重查询**）；`wss_events` 写入；wss-down-guard 告警（判据 `getLastMessageAt()`）无 15min down 告警。
  5. 交易活性：首笔成交后 `trades` 行 `metadata->>'pointType'` 非空；`signals` 行门层五段在场（按现役策略包）；无 `LIVE_TRADE_ROW_LOST`。
  6. 余额/持仓对账：portfolio 快照与链上余额；重启后持仓恢复（`恢复跳过` 行人工核对）。
  7. 通知：Telegram liveAlerts 已启用且能收到测试/事件；失败路径（买/卖失败/熔断/毕业）有告警。
  8. 完整性三条 = `[ERROR]` 0、`落库失败` 0、`因子门异常` 0（日志 + DB 回读一致）。
  9. Web（仅本地）：`curl -s http://127.0.0.1:<port>/health`、`/`、关键 API 只读；不把 web 暴露到 182。

### 2.7 回滚步骤（Rust → JS）与风险

1. **优先优雅停 Rust**：向 Rust 进程发**单次 `SIGINT` 或 `SIGTERM`**（Unix only）→ 预期日志两行「收到 {SIGINT|SIGTERM}，开始优雅停止…」「优雅停止完成」、结果 JSON `stoppedBySignal`、`status=running→stopped` PATCH、锁释放、exit 0（stop 顺序 `eventWriter → senderResolver → collectors`）；或等 `--max-runtime-ms` 到点 `stop()`。风险与边界：
   - **第二信号**（同/异信号）或 **`SIGKILL`** 会跳过 `void stop()`：第二信号按 `_exit(128+sig)` 强退（130/143），SIGKILL 不可捕获——可能丢失 `WssEventWriter`/tick buffer 未 flush 行、`experiments.status` 停留 `running`、锁文件残留（死 pid 可由下一次获取自愈）。**不要在优雅停止期间补发第二信号**。
   - 停止时延：稳态轮询 ≤50ms；启动同步 RPC / `pump_host` 阻塞 I/O 可顺延（实测启动刚完成约 0.5s）。
   - `--dry-run`/`--status`/`backtest` 不安装 handler（默认信号处置，SIGINT 直接杀进程）；非 Unix 无优雅退出（本次未交叉编译）。`--force` 启动中信号可能已写 `initializing`（见 SIGINT QA N4）。
   - 因此「冻结前强烈建议补齐 SIGINT/SIGTERM」已在 `b36cf27ed`/`a2aa0152a` 关闭并由 `qa-m5-sigint-graceful-verification.md` QA PASS（N1–N6 留档）；真实 live 仍须 canary 演练验证。
2. **清点与修正状态**：确认 Rust 进程已退出；锁 pid 已死；核实链上持仓/余额与 trades；若 `status` 为 running 且进程已死，按操作流程置 `stopped`（保留实验行；不删）；若存在未 flush 风险，检查 `wss_events`/`trades` 缺口并按既有数据缺口流程处理（不擅自扩写）。
3. **起回 JS**：`cd /home/ubuntu/richer-js`（与冻结 tag/commit 一致的 JS 树）；按 `docs/live-acceptance-runbook.md` §4b 检查清单（DDL、HEAD 硬断言、策略包/roster、`config/.env`、Telegram、未知因子扫描、持仓链上核对）；`node main.js start-experiment -e <expId> --force`；做启动日志 grep 与持仓恢复确认。
4. **保留一切实验行/交易/信号**；回滚不等于删除。旧 Rust 实验保留 stopped；Rust 发布记录标注 rollback 原因/时间/证据。
5. **回滚演练检查清单**（在非 live 或独立 canary 上做；记录到发布记录）：
   - [ ] 记录 Rust 启动 `HEAD`/二进制 sha/ `--max-runtime-ms` 设定；
   - [ ] 演练前确认目标实验无其他写者（进程/锁/DB）；
   - [ ] Rust `--dry-run` 通过；
   - [ ] 短窗 `engine ... --max-runtime-ms 0` 或 `60000` 启动→到点自动 `stop()`：日志见停止、状态 `stopped`、锁文件消失/pid 死、无 ERROR；
   - [ ] 单次 `SIGINT`/`SIGTERM` 优雅停：日志两行、JSON `stoppedBySignal`、PATCH `stopped`、锁释放、exit 0、无 ERROR；再演练**第二信号**强退（130/143）与外部 `SIGKILL`：记录锁残留自愈、状态是否卡 `running`、处理步骤可执行；
   - [ ] 按 §2.5 停/启顺序切回 JS（非 live 实验或 canary 允许）；确认锁无冲突、无双跑、DB 状态正确；
   - [ ] 确认回滚后无重复/丢失交易行，实验行未删除；
   - [ ] 演练报告含用时、失败点、runbook 修订项。

---

## 3. Gate 7 最终验收 Checklist（M1–M6 剩余未闭合项 + M7）

> 分类：**必须** = Gate 7 前必须完成（或必须由用户显式审批放行）；**可接受遗留（需用户裁定）** = 建议留档由用户裁定接受；未裁定前不得默认放行。逐项证据要求写在第 3 列。**当前任何 Gate 1–6 均未获批；本表不改变状态。**

### 3.0 跨里程碑 / 文档与流程

| ID | 项（当前事实 @ `c523dc32f`） | 分类 | 证据要求 |
|---|---|---|---|
| X-01 | Gate 1–6 用户审批 | **必须** | 各 Gate 审批记录（gates/ 或用户书面留档）；当前仅 Gate 0 approved |
| X-02 | README/ledger/test-matrix 与 main 事实同步：README/ledger r7（`b3233c130`/`affad9867`，基线 `51d1db6ef`）已闭合大部分旧差异（W4、SIGINT、perf2、divergence、M3 只读冒烟交付等），但 main 已前进到 `c523dc32f`，r7 未含 post-r7 事实：M3 182 readonly/dry-run/GMGN 冒烟 QA PASS + 报告小错修正；M6 real DOM smoke QA PASS；TPA active 参数化 E2E QA PASS + N-1..N-3 收口（`ae06a290d`）；M4 ANKR N3/N4 QA PASS；M4 外盘 watcher 烟测工具 QA PASS + 182 真实只读实测报告（`c523dc32f`，待 QA）；perf3 已合 main（`74695aead`，未 QA）；M2 多窗准备 QA PASS；fixture-index 766（含 tpa-active-oracle）；tools specSha `9cbed7d5…`；QA/文档计数（磁盘 md/qa 见 §6）。README 顶部/表格仍写 51d1db6ef、16507b52d、N3/N4 复验在途、DOM smoke 未做、TPA active 未验证、fixture 765、QA 123 | **必须** | 新一轮 PM sync（如 r8）更新 README/ledger/test-matrix/fixture-index 链接与事实；或用户裁定接受陈旧记录 |
| X-03 | `m2-coverage-report.json` 计数 172/165 vs 当前 parent `rust/fixtures/backtest/fixture-index.json` 187；`remainingFullGateGaps` 文本仍写“IdKind/idScript/行级 fixtures 未做”等（其中 idscript 4 与 T5/T6/T7 行级 9 实际已交付；剩余 gaps 5 项） | **必须**（文档同步；保持 `INCOMPLETE/complete=false/fullGateComplete=false`） | 重生成报告或留档说明；`check-m2-coverage.cjs` 报 187/consistency=OK 并记录（本轮复跑：`COVERAGE PASS ... FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)`） |
| X-04 | specSha 漂移：**tools 已闭合**（`d5ee16c9d` 再同步为 `9cbed7d5…`；`sync-m3-tools-specsha.cjs --check` OK：24 fixtures + index + fixture-index 766 条一致）；仍存在（README r7 口径，未逐项重哈希）：point-type index `ba4dd47b` vs current `daa2b6f4`；backtest index `663febc2` vs current（perf2/perf3 附录后变化）；web fixtures `825636e7` vs web-server-core 当前 `ee2b32e8…`/ave-api-client `96d867bf…`；external-market fixture `c8e653cd` vs current `a986f774…`；engine fixture `ec0bb51e` vs current `80a1e58b…`；collector-core `3fc5b376` vs current `33e6d442…`；traders-live 当前 `2c0794a7…` | **必须**（同步）或 **可接受遗留（需用户裁定）**（仅文档漂移，无生产语义） | 重录/同步索引或 user ruling 留档；禁止篡改 QA 报告原文 |
| X-05 | M5 live slice 复验锚定 `a0e2144d`（及其底座 `588bf516`）**不在 main 祖先**；main 由 `c9cda368b` recovery snapshot 带入内容；仓库对象库对 `a0e2144d` 树不可读（`git show` 报 unable to read tree） | **必须** | QA/Lead 裁定“main 内容与已验提交等价”或基于 main 重新 QA；补可复现证据（commit 内容/测试日志）；否则不得以 `a0e2144d` 报告作为 main 交付证据 |
| X-06 | ~~W4 web 共享 `case_collection` 缺独立 QA~~ **已闭合**：`qa-m6-w4-shared-case-collection-verification.md`（`c2c20e91a`；642 passed；N1–N6；9/9 tamper；N1 service-layer DB 串行留档） | **已闭合**（r7 已同步 README） | 保留 QA 报告引用；无需再列必须项 |
| X-07 | ~~divergence 待裁项~~ **已闭合**：`divergence.json` 56 条 = 54 accepted-lead（含 3 条 accepted-lead safety）+ 2 closed-lead（`DIV-M2-T9-KD-IDSCRIPT`、`DIV-M5-B1-ORDER`）；**无 pending**；`DIV-M5-SIGNAL-001/002`、`DIV-M5-N7-SERVICEKEY`、`DIV-M3-TOOLS-005` 均 accepted-lead（`8c99abec4`/`46950368b`/`f38944729`） | **已闭合** | 保持 README 同步（随 X-02） |
| X-08 | 未迁移模块零依赖 + 默认字段契约核对（§4） | **必须** | 命令输出 + 适用 fixture/单测证据（Gate0 E1/E5–E8/E3/E4、`eng-gate0-*`、`eng-live-default-projection-zero-call-002` 等）；实际 grep 审查 |
| X-09 | 182 部署/回滚演练 | **必须** | 本 runbook §2.7 演练记录（非 live 或独立 canary）；二进制 sha/HEAD/日志 |
| X-10 | 完整 workspace 离线测试 + 冻结前验证清单 | **必须** | `cargo test --workspace --offline` 全绿结果（prep 基线 `648e7c56b`：224 result lines / 1956 passed / 0 failed / 3 ignored；后续 QA 在 `3241ed735` 实测 **2028 passed / 0 failed / 3 ignored**（234 result lines）；perf3 合入新增测试后须在发布树重跑）；`-D warnings` 0 |

### 3.1 M1（纯计算内核）

| ID | 项 | 分类 | 证据要求 |
|---|---|---|---|
| M1-01 | Gate 1 审批（T1/T2/T3/core leaves/T4a–T4i 已 QA PASS） | **必须** | 用户审批；PM sync |
| M1-02 | `core/t3-extra.json` 87 fixtures 未接线 | **可接受遗留（需用户裁定）** | 若接受：留档“未接线、不影响生产”；若接线：测试引用 + diff=0 |
| M1-03 | point-type/backtest fixture-index specSha 漂移（同 X-04） | 见 X-04 | — |
| M1-04 | FA 版本/键集事实：490 键、T4d 829（823 主+6 manual，`2dc88c559`）、Q5 性能满键 2.24×/fast 3.68×/cheap 2.88× | **必须**（保持记录） | 冻结前 `_test_fourmeme_fa_factors` 白名单与 Rust 490 键探针一致；fixture check |

### 3.2 M2（回测引擎闭环）

| ID | 项 | 分类 | 证据要求 |
|---|---|---|---|
| M2-01 | 完整 M2-T9/M2 Gate 仍 INCOMPLETE：多窗 w1~w4 / 金狗集合窗口 warm+frozen 实跑对拍缺失（仅单窗 `2026-12-23T00:00Z~2026-12-24T04:40Z`）。**多窗工具已交付并 QA PASS（范围限定）**：`a9ebc2460`（planner/summarizer/manifest/runbook + 单测；`qa-m2-multiwindow-prep-m7-runbook-verification.md`（`bd6a6142`；B=0 N=15）；`--commit` 仅建 stopped 行不启动、case 目标拒绝、`gate2Complete=false`），**但未实跑多窗**；QA 残余：N5 planner 对全局 running backtest 仅 warning（`--commit` 仍克隆）、N6 只比 existing 间 config、N10 summarizer 默认 exit 0（runbook 示例须带 `--require-pass`）、N11 单测缺口、N12 latest-w0..w4 清单需 `--check-db`/182 复核 | **必须** | 5 窗（w1~w4 + 金狗）JS↔Rust 对拍报告；行全 matched、诊断 diff=0、完整性三条 0；实验行保留；性能记录；多窗 runbook 命令带 `--require-pass` |
| M2-02 | 真实端到端（非 oracle-stub）：M1-T4 真 FA + M3 真分析/门 + M5 共享模块；M2-T9 gate replay 目前用注入 FA seam（非真实 M1-T4 FA）；10 dormant arm 仅证明 | **必须** | 端到端 fixture/运行报告；或用户明确裁定接受 seam 覆盖作为 Gate 2 证据 |
| M2-03 | ~~TPA active 路径未验证~~ **已收口为范围限定结论**：参数化 `tpaCheck:'active'` E2E（7 项）+ JS oracle 49 cases + 3 个生产修复（RichFa TPA FA state 字段 / 实时 `AbstractEngine::fa_state_jsval`+`FaWalletState` / `RuntimeTpaPort::preload_token_profiles` 多 chunk `cache =`）已 QA PASS（`qa-m2-tpa-active-e2e-verification.md`；1478/0/2；N-1..N-7）；N-1（fixture 登记）+ N-2（多成功 chunk 累计 cache 测试）+ N-3（SharedEngineFa/live merge 覆盖）已由 `ae06a290d`/`0aa35a74a` 收口（`tpa-active-oracle` 已入 index + fixture-index → 766）；**仍成立**：生产/默认注册表 0 个 active 类型、未跑 182 大窗、M5 live TPA tick 缓冲未接线；**按用户 2026-12-25 口径 TPA 不再扩大战线、不阻塞 Gate**（QA N-4..N-7 留档：legacy 输入手工固定 / 预载串行与内层日志/durationMs/pre-filter / 注册表 dormant+未跑 182+live 未接线 / 环境 flake） | **可接受遗留（按用户口径留档）** | 保留 QA 报告 + addendum + 用户口径记录；若用户改口再扩战线须另立任务 |
| M2-04 | exact=0（Clock/ID 注入）：当前 exact diff 53,235 全为 random UUID/墙钟，诊断 diff=0（perf2/perf3 同集合） | **必须**（若宣称完整 exact Gate）/ **可接受遗留（需用户裁定）** | 注入确定性 Clock/IdGenerator 后 exact diff=0；或用户裁定接受“诊断 diff=0 + volatile 逐项归因”作为 Gate 7 证据（需登记） |
| M2-05 | 性能收口：**perf2 QA PASS**（`qa-m2-perf-round2-verification.md`；986 passed；N1–N10；182 warm `2cc810e9` 装载 68.9s≈1.27× JS / 回放 205.2s≈3.1× JS，frozen `8d4167e9` 14.0s/206.6s；诊断 diff=0）；**perf3 已合 main（`74695aead`；报告 `m2-perf-round3-report.md`）**：修复隐藏 O(N²) `ensure_pull_index` 等，182 final `2baaee5c` frozen 装载 10.7s / 回放 **126.884s**（≈**1.91×** JS 66.432s；相对 perf2 frozen 1.63×），flush 45.2s/62 次仍同步阻塞，诊断 diff=0、exact 53235 volatile；7 crates 1629 passed/0 failed/3 ignored；**⚠ 尚无独立 QA 报告（QA 待做）**；残余热点：同步 flush ~36% 回放、FA `process_tick` ~27.8s、gate snapshot 7.1s、factor build ~22s、LTO 未试 | **必须**：perf3 独立 QA（或用户裁定以报告+自测作为证据）；**可接受遗留（需用户裁定）**：是否接受 ~1.9× 回放 / ~1.27× warm 装载缺口并留档（若 182 五窗吞吐不可接受则须继续优化） | perf3 QA 报告（范围限定）；干净同 build 重复基线/优化臂与方差；记录是否满足用户口径目标（回测性能硬门槛由用户确认；2× 口径属 FA Q5） |
| M2-06 | 182 单窗对拍 QA N1–N8（rerun QA）与 perf2 QA N1–N10（N2 测试文件尾空行 / N3 转换次数无 committed 测试 / N4 并发 maxTickRows 盲区 / N5 normalize 盲区 / N6 并发日志序 / N7 缺「仍慢 3.1×/1.27×」句 / N8 陈旧分支态 / N9 per-request 无自限 / N10 panic flush_gate 既有）；多窗 QA N1–N15（N1 tools specSha 漂移已闭合 `d5ee16c9d`；N2 M7 文档过时由本刷新关闭；N15 TPA active 由 QA PASS+N-1..N-3 收口） | **可接受遗留（需用户裁定）** | 逐项处置留档；若修则对应 QA 复验；N7 已在 M2-05 覆盖 |
| M2-07 | M2 CLI reverify 残余 N-B2-1/N-R2/N-LOG/N-TPA/N6-8/N-LOG-ATTR/N-SPEC/N-CLAIM（其中 TPA 串行/cache += 已由 TPA 修复关闭，串行仍留 N-5）；compare reverify 残余 R1–R5；F8 小修 `cde1ed161` 未独立再 QA（44 probes 在 CLI 复验 44/44 绿）；T2-T4 旧残余（B2 调度模型/B3 raw Null/N3–N12/13 项 coverage 缺口）；T5/T6/T7 F8/TPA/T7 stats N9 日志 N2 | **可接受遗留（需用户裁定）** | 逐项清单 + 影响评估 + 留档；任何影响生产语义的必须修（需 QA 逐项裁定） |
| M2-08 | M2-T9 idscript/gate-replay 残余 N1–N9（注入 FA seam、10 dormant、2 聚合 fixtures、allow-unconsumed ClockSite、未真实 e2e） | **可接受遗留（需用户裁定）** | 与 M2-02 合并留档；若接受须用户签字 |

### 3.3 M3（市场分析 + 策略迭代工具链）

| ID | 项 | 分类 | 证据要求 |
|---|---|---|---|
| M3-01 | `cheat-regression` / `buy-point run` 真调 Jev 入口为 exit 3（Gate 0 不迁 Jev；v2 因子代为主） | **可接受遗留（需用户裁定）**（设计如此；生产不依赖 Jev v1） | 留档说明：exit 3 文案、无 DB/网络副作用测试；现役策略包三模块均 v2；确认无现役/备选流程需要 Rust 调 Jev v1 |
| M3-02 | ~~真实 182 PostgREST / GMGN 冒烟未跑~~ **已交付并 QA PASS（范围限定）**：`qa-m3-182-smokes-verification.md`（`bd6a6142`；B=0 N=12）覆盖 GMGN 只读 `wallet_stats` 单次请求（HTTP 200/code=0/293ms/JS 对照一致/无 key 泄漏）+ 只读 4 工具（`exp-types`/`scan-unknown-factors`/`noconv-tokens`/`strategy migrate-debounce` dry-run：3 逐字节一致、1 集合一致仅已登记排序差异 `DIV-M3-TOOLS-002`）+ 写库工具 dry-run 6 路径（逐字节一致、零写）；**仍未做**：真实 `--commit`/POST/PATCH/upsert/DELETE、`.single()` Accept、`--fetch-miss`、真实 GMGN 401/403/429/网络错误、`exp-cleanup --before`、case-sync 同步路径；**⚠ `case-sync --list` 非零写**（JS/Rust `list()` 先 sweep PATCH `case_collection_tokens`，按安全规则排除未运行） | **必须**（若 Rust 工具要在 182 接手写库）；**可接受遗留（需用户裁定）**（若 Gate 7 前不接写库，只读/dry-run 已覆盖） | 真实写库冒烟记录（用户批准的测试目标；不打印 secret；不删实验行）；或用户签字留档：Rust 工具暂不接手 182 写库、`case-sync --list` 需显式绕过 sweep 开关 |
| M3-03 | ~~W4 共享核心 QA~~ 同 X-06，已闭合 | **已闭合** | 同 X-06 |
| M3-04 | T13 gzip/错误文案/OQ-7；tools batch3 spec 措辞；T7 N1–N4；write N1–N11（N1 accepted-lead、N8 计数差异）；GMGN N1–N8；specSha N1–N4；backtest-token-case create `save()` 吞错=JS parity；exp-cleanup 顺序执行 DIV-M3-TOOLS-005 accepted-lead；M3 182 冒烟 QA N1–N12：**N1/N2/N3/N5/N6/N7 文档小错已在本轮交付报告修正**（钱包地址脱敏/说明、`common` 24 键、无持久文件措辞、cargo `3acc79c0c`、证据行号 `658-694`/`947-953`/`136,145,317-326`/`639-643`、B1/B2 覆盖说明；**spec §9B.1 未改**：仍写 `common` 25 键与「零文件写入」，为免再次 specSha 漂移未动，留档）；**残余**：GMGN 测试盲区 N4（写文件 tamper 未被 committed 测试捕获；probe 已证无残留）、远程事实未本地复核 N8、范围/未测 N9、wire 默认头 N10、`base_host` `?query` 边角 N11、dryrun「4 域×6 路径」表述 N12 | **可接受遗留（需用户裁定）** | 逐项留档；N1/N8/DIV 已有裁定；其余确认非生产语义或补文档 |
| M3-05 | Gate 3 审批 | **必须** | 用户审批 |

### 3.4 M4（采集与实时数据链路）

| ID | 项 | 分类 | 证据要求 |
|---|---|---|---|
| M4-01 | **真实只读烟测已补齐（范围限定），但真实引擎+DB+外网 shadow 未做**：① 182 真实 ANKR WSS 只读烟测（`m4-182-ankr-readonly-smoke-report.md`）→ QA PASS（`qa-m4-ankr-readonly-smoke-verification.md`；`192fe1aa8`；B=0 N=12；collector 164 passed；30s TLS+WS+订阅 ack；FM 1 / FL 201 logs；decode_failed 0；unknown_topic0 0；零 DB/RPC/写；无 key 泄漏）→ N3/N4/N8 fix `845ee3ac8`（库级 `scrub_secrets`、非对象 log 计数、token_valid 测试；spec §15.8；`ankr_readonly_smoke` 13 passed；collector 168 passed）→ QA 复验 PASS（`qa-m4-ankr-n3n4-verification.md`；`64736a6c2`/`ca195af69`；B=0；N3/N4 闭合；N8/N7/N12 文档准确）；② 外盘 watcher 只读烟测工具（`external_watcher_smoke` 库+example+5 loopback tests；`3241ed735`）→ 工具/loopback/报告 QA PASS（`qa-m4-external-watcher-smoke-verification.md`；`93b3fb4c5`/`419b12722`；B=0 N=10；collector 173 passed；该 QA 报告时点 182 未跑）；**随后 182 真实外网只读实测已执行成功**（`c523dc32f` 报告/evidence：已毕业票 `factory.getPair` 发现 + 单池 `Swap`/`Sync` 30s 解码 2 价格事件；控制池 20s 9 价格事件；`wss://rpc.ankr.com` + 严格 TLS；零 DB/写/发单/无 key 泄漏；`active_sockets_after_stop=0`；发现 N1 启动未 pump 即 watch 致重复 `eth_subscribe`/重复通知诊断；**该 182 报告尚未独立 QA**）；**仍缺**：182 隔离树真实网络**引擎 shadow**（启动 collector/engine 核对 `wss_price_ticks`/`wss_events`/解码/sender resolver/down guard/stop 顺序，与 JS 同窗对比）；外盘 watcher 接入引擎桥真实宿主 pump / DB 落库对照 / JS↔Rust 逐事件 shadow；非 WBNB quote 真实报价率 | **必须** | 182 隔离树真实网络影子报告（先虚拟实验行）；不删除实验行；启动命令/日志/指标；外盘 182 报告独立 QA（或用户裁定以交付报告+本地 QA 为证据） |
| M4-02 | 182 影子对拍（collector/bridge；含 N11 50ms 轮询批次时序未量化） | **必须** | 182 影子运行日志/指标：50ms 轮询批处理时延与批次大小量化；无丢行/无重复/stop 顺序 |
| M4-03 | `check_production_network_prereqs` 未接 CLI | **必须**（live 前安全预检）或 **可接受遗留（需用户裁定）**（人工预检替代） | 若接 CLI：测试 + dry-run 输出；若接受：runbook 人工预检项已列并演练 |
| M4-04 | collector `TickHooks` 仍 Noop（无 live TPA `_onTickBuffered`/TxSeenSignal）；`SenderResolverHandle::wait_token_idle` 即时检查且引擎未消费（TPA 按用户 2026-12-25 口径不再扩大战线；cheat 门仍依赖 settle 时须关注） | **必须**（若 TPA/cheat 门在 live 启用，settle 语义依赖）或 **可接受遗留（需用户裁定）**（若相关门默认关/未激活） | 明确现役策略包各门激活状态；若依赖则补实现+测试+影子；否则用户签字留档 |
| M4-05 | 外盘 SubAck 超时不发 `ClientEvent`；`UnavailableExternalMarketFactory` dry-run degraded 日志；`$jsDecimal` N2、N14、adapter R2/R3（prod-adapters 残余 N15/O1/O2 已由 `c99bc5003` 修复并 QA PASS，N-R1/R2 由 `2eefce26e` QA PASS）；外盘 watcher 工具 QA N1–N10（N3「零文件写入」措辞需澄清——生产 `CurlRpc` 0600 临时 `-K` RAII 删除；N2 脱敏关闭测试盲区由独立 probe 捕获；N7 计数差 2019→2028 为并入 TPA 9 测试；N4/N5 计数语义；N8/N9/N10 其余留档）；**182 外盘实测报告 N1**（启动未 pump 即 watch → 重复 `eth_subscribe`/重复通知；watcher stale 去重后价格事件正确；JS `_onOpen → _resubscribeAll` 结构相同，待 JS↔Rust 对拍确认；建议宿主先 pump 再 watch 或 `resubscribe_all` 对已请求订阅去重——不修生产）及 N2–N7（loopback 仅 ws 已由 182 TLS 补齐；非 WBNB quote 未真实触发；raw 含重复投递口径；只读单池短窗；无精确时间戳；主树落后/隔离执行） | **可接受遗留（需用户裁定）** | 逐项影响评估；N14 合成 large replay 已有说明；外盘 SubAck 与 N1 重复订阅是否影响实盘接管需在引擎桥 shadow 中确认；外盘 182 报告独立 QA |
| M4-06 | Gate 4 审批 | **必须** | 用户审批 |

### 3.5 M5（交易引擎 / 实盘执行）

| ID | 项 | 分类 | 证据要求 |
|---|---|---|---|
| M5-01 | ~~无 SIGINT/SIGTERM 优雅退出~~ **已实现并 QA PASS（范围限定）**：`b36cf27ed`/`a2aa0152a`（`richer-cli/src/signal.rs` libc `sigaction`；handler 仅原子+第二信号 `_exit(128+sig)`；单信号 exit 0 + 日志两行 + JSON `stoppedBySignal` + status PATCH + 锁释放 + stop 顺序；dry-run/status/backtest 不安装；`m5_engine_cli` 22→26、`m5_signal_graceful` 4、`signal.rs` 5 单测）；QA `qa-m5-sigint-graceful-verification.md`（`5a2175b8f`；clean 916/1 预存 fixture→补文件 917/0/0；N1–N6；7/7 tamper）；Lead `DIV-M5-SIGNAL-001/002` accepted-lead（`8c99abec4`）。**残余 N1–N6**：N1 非 LIFO 嵌套 install/drop API 边界（CLI 单次安装无影响）；N2「最坏延迟 50ms」仅稳态轮询成立（启动同步 RPC 实测 ~0.5s）；N3 Drop 恢复 OS handler 的 committed 测试盲区（独立 probe 捕获）；N4 `--force` 启动中信号可能已写 initializing / 非 Unix 未交叉编译 / 文档；N5 `tools_cli7` 依赖未跟踪 pack 快照；N6 未交叉编译/失败注入；**Unix only**；第二信号/SIGKILL 跳过清理（stale 锁自愈）；真实 live 信号演练仍随 canary 做 | **核心已闭合**；残余 N1–N6 **可接受遗留（需用户裁定）** | 保留 QA 报告；canary 中实测单次 SIGTERM 优雅停（§2.7 演练清单） |
| M5-02 | 真实链上广播 / receipt / 真实 live 进程 / 真实 ANKR / 真实外盘 / 真实 DB+key / 真实发单：全部未测（**需用户明确批准 canary**） | **必须** | 按 `docs/live-acceptance-runbook.md` 最小闭环（0.001 BNB）在独立 canary 实验跑通：买/卖成交、实收、portfolio 对账、链上核对、重启恢复、失败路径（run-engine 拒 live、现金门等）；记录 tx hash/日志/DB 行；保留实验行 |
| M5-03 | 182 影子 + 大 fixture（M5-T9 182 大 fixture 未录） | **必须**（影子）/ **可接受遗留（需用户裁定）**（大 fixture 仅测试资产） | 影子运行报告；大 fixture 可留档（说明仅测试增强） |
| M5-04 | M5 live slice 复验锚定 `a0e2144d` 非 main 祖先（同 X-05） | **必须** | 同 X-05 |
| M5-05 | `eng-*` 未录族仅 Rust 单测：legacy-signing / balance-settle / quirk-base-trader / tx-seen-receipt / div-safety / recover-live-restore | **可接受遗留（需用户裁定）**（若单测+canary 覆盖） | 列出每族 Rust 单测清单与覆盖率；补齐 live canary 对账；用户裁定是否需 JS oracle fixtures |
| M5-06 | OQ-M5-16 OPEN（`trendFactors`/`preBuy` 冻结口径） | **必须**（关闭或用户裁定） | Lead/用户裁定记录；涉及 metadata 契约者须同步测试/fixtures |
| M5-07 | M5-T9 N1–N6 残余、residual N-1..N-4、既有非阻塞（typed tx 不在范围、M5 live 仅 Rust 单测族）；SIGINT N1–N6（含 N3 committed 盲目、N2 延迟表述、N4 `--force`/非 Unix、N5 `tools_cli7` fixture 入库）；M5 外盘 SubAck 无 `ClientEvent`、bridge 残余（preflight CLI / TickHooks Noop / `wait_token_idle` 即时 / N11 50ms 未量化）、TPA live 缓冲未接线（按用户口径不扩战线） | **可接受遗留（需用户裁定）** | 逐项清单 + 影响；确认非生产语义 |
| M5-08 | ~~DIV-M5-B1-ORDER / DIV-M5-N7-SERVICEKEY 文档同步~~ **已闭合**：README r7 已更新；DIV-M5-B1-ORDER closed-lead；DIV-M5-N7-SERVICEKEY accepted-lead（`46950368b`）；M5 bridge 文档复验 PASS `199a52b50`（N-R1 closed） | **已闭合** | 随 X-02 保持同步 |
| M5-09 | Gate 5 审批 | **必须** | 用户审批 |

### 3.6 M6（Web 后端）

| ID | 项 | 分类 | 证据要求 |
|---|---|---|---|
| M6-01 | ~~W4 共享 `case_collection` 合并缺 QA~~ 同 X-06，已闭合（`c2c20e91a`；642 passed） | **已闭合** | 同 X-06 |
| M6-02 | 真实 E2E 部分补齐、**真实 DB/外部 provider 仍缺**：真实二进制 loopback E2E（`ad3e528be`/`485eea1d8`；`w_e2e_binary` 9 tests；101 HTTP 调用点 + 7 CLI spawn）QA PASS（`qa-m6-real-binary-smoke-verification.md`；`74abebee9`；196 passed；N-1..N-6）；**未做**：`richer-web` 未连真实 Supabase/AVE/GMGN/apidance（真实 401/RLS/聚合/错误路径未测）；N-1 AVE body baseURL 盲区、N-2 purge keepHours 盲区留档 | **必须**（若 Rust web 要替代 JS web 本地使用；至少本地只读 E2E on 真实 DB） | 本地 127.0.0.1 启动 `richer-web --repo-root <树>` 对真实 Supabase 只读冒烟（实验列表/signals/trades/ticks/profiles 等）；无写或先在非生产库/只读账户；记录响应与日志；不泄露 key；AVE/GMGN/apidance 小样本只读探测 |
| M6-03 | 浏览器 DOM/页面冒烟已部分完成（**真实 Chrome DOM 冒烟 QA PASS（范围限定）**）：`c5f6d5d70`/`e80f5d5cd`（famous tooltip 14/14、default 回归 13/13、signals fake PostgREST 8/8、leg-lookup fixture 6/6、纯 Node stub five-layer 62/62、sell-gate 54/4 既有过期断言、cargo 196/0/0）→ QA `qa-m6-real-dom-smoke-verification.md`（`951aca0e5`/`0c2c85fa7`；N-1..N-9；B=0）；**仍未做**：真实数据集三支脚本（`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`、真实策略包 leg-lookup 数据集）、干净 CI/CDN 缓存前提、真实 DB/浏览器数据；fake PostgREST 子集边界；QA N-1 P4 弱断言 / N-2 P6 弱断言（脚本未改，留后续收紧）/ N-5 H0 粒度 / N-6 R5 空过 / N-7 离线开关须显式传 / N-9 子进程错误处理 | **必须**（真实数据集页面可用性）/ **可接受遗留（需用户裁定）**（fixture 级 DOM 冒烟已覆盖核心渲染；N-1..N-9 断言强度/子集边界） | 真实/测试数据集上三支 signals 脚本运行记录 + 无伪造通过；或用户裁定接受 fixture 级 DOM 冒烟 + UI 验收 |
| M6-04 | 残余：W8-N3/N4/R1(part)/N6；web curl safety N-1..N-8（N-2 production 已修）；W1/W2/W4/W5/W6/W7 非阻塞与 spec/README 同步；W7-N1/N2/N4..N12；W6-N1..N10；W4 shared N1（服务层 DB 串行已文档化）；real-binary E2E N-1..N-6；real DOM N-1..N-9；web-server-core/ave-api-client specSha 与 web fixtures 记录漂移 | **可接受遗留（需用户裁定）** | 逐项清单（含“合成域/上游违约/并发顺序/文案”分类）+ 影响；确认不阻塞本地只读监控/运营 |
| M6-05 | 安全项：DIV-M6-008 curl 子进程（0600 -K、脱敏）、DIV-M6-009 缺 ENCRYPTION_KEY fail-fast、DIV-M6-001 删实验 fail-closed、DIV-M6-002/003/004/006/007/010/011/012 | **必须**（保持回归） | 对应测试与 QA 证据保持绿；本地真 curl loopback 冒烟复核 |
| M6-06 | Gate 6 审批 | **必须** | 用户审批 |

### 3.7 M7（收尾与 JS 冻结）

| ID | 项 | 分类 | 证据要求 |
|---|---|---|---|
| M7-01 | 冻结前验证清单全跑（`m7-active-surface-freeze-checklist.md`；已刷新至 `c523dc32f`，含 prep 实录 + 当前 QA 事实）并留档 | **必须** | 命令输出/报告归档；失败项清零或用户裁定 |
| M7-02 | 未迁移模块零依赖/默认字段契约核对（§4） | **必须** | 静态检查 + Gate0/fixture/测试证据；确认 `active-surface.md` 口径更新 |
| M7-03 | JS 冻结 tag + oracle 归档 + 入口重定向/退役步骤（§4.4） | **必须** | tag 指向最终 JS oracle commit；归档清单；入口处置记录（不删 JS 源码） |
| M7-04 | 182 部署 runbook 演练 + 回滚演练记录 | **必须** | §2.7 清单逐项签字 |
| M7-05 | 最终性能报告（perf3 独立 QA 后汇总各轮 182 基准/残余热点/是否满足用户口径） | **必须** | 最终报告归档；含 perf2（~3.1×/1.27×）、perf3（~1.91×/装载 10.7s）与用户性能决策 |
| M7-06 | 最终 Gate 7 用户审批 | **必须** | 用户审批留档；M7 状态更新仅在审批后 |

---

## 4. 未迁移 / 剔除模块核对与 JS 冻结方案

### 4.1 剔除/不迁清单（按 `active-surface.md` + `CLAUDE.md` + spec 实际口径核对）

| 模块 / 能力 | 口径依据 | Rust 生产路径零依赖核对点 | 默认字段 / 契约保留 |
|---|---|---|---|
| 叙事分析引擎 `src/narrative/**`、C84 `narrativeTriggerCondition` / `narrativeCallCondition` / `narrativePrefetchCondition` / narrativePrefetch、叙事回归工具、叙事 worker (`src/narrative/engine/start.mjs`) | Gate 0 用户裁定“叙事分析可不迁移”；现役全因子代策略不引用 narrative 条件 | Rust 无 narrative/Rust 代码；腿携带三叙事字段非空 → Gate0 E4 fail-fast；无 `NarrativeDirectCaller`/`SameNarrativeLeaderService` 调用 | FA 仍投影 `narrativeRating`/`narrativeRounds`/`narrativeRetryDue`/`narrativeCategory`（默认 null）；`eng-live-default-projection-zero-call-002` |
| Jev v1 检测链 `src/market-analysis/llm/*`、Cheat/BuyPoint service 的 Jev 题集路径、`JevClient`、module-registry v1 | 2026-11-25 起 active pack 三模块均 v2；v1 仅回滚基线 | `strategy/gate0.rs` `GATE0_JEV_MODULES` 非 `"v2"` → fail-fast；`richer-cli cheat-regression`/`buy-point run` 非 dry → exit 3 `UNSUPPORTED_LIVE_LLM`；无 Jev HTTP/LLM 源码 | v2 确定性计算与门层快照（`prepareGateLayer`/FP/responders）完整迁移；v1 模块解析层保留纯解析/审计（`resolveModules`） |
| gang 平台：`GangWssTradingEngine`、`GangBawTrader`、`gang-ankr-ws-collector`、gang 路由/分支 | CLAUDE.md「gang 平台已停止」；Gate 0 不迁 | collector `resolve_collector_platforms` 含 gang → fail-fast；Gate0 E1 检查 config.platform/token meta gang；web `platform=gang` 创建 400；无 Gang 引擎源码 | 历史 gang 数据只读兼容（web W4/W7 平台列表含 gang 只读）；`resolvePlatforms('gang')` 移植保留供历史工具（richer-core） |
| 默认关服务：`gmgnPreBuy`、`gmgnWalletStats`、`accountHealthCheck`、`gmgnEntryCheck` | `config/default.json` 全 false；引擎接线已删/仅 legacy | Gate0 E8 读实验自有键 `enabled=true` → fail-fast；无对应服务源码（`gmgn_*` 工具属离线分析，不是买前服务） | 若条件串引用其因子键，仅保留默认值投影（不构造服务/不调用）；`DEFAULT_OFF_SERVICES` 4 项 |
| `OnlineProfileBuilder`（OPB 在线分类） | Gate 0 用户确认不迁；182 当前 running 配置 false；Backtest 不嵌 OPB | 无 OPB/worker；Gate0 E7 实验 `onlineProfile.enabled=true`（experiment.config+ws 段）→ fail-fast；离线 `build-token-profiles` 属 M3 工具仍迁移 | `token_profiles` 读取保留（web/TPA/离线）；`classifyToken` 纯函数在 `richer-analysis`；`DIV-M5-CORPUS` 已登记 |
| legacy preBuy / GMGN / 叙事直调条件链：`PreBuyCheckService`、`EarlyParticipantCheckService`、`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`GmgnRiskCheckService`、`GmgnWalletStatsService`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`router-gate-state`、`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition` 评估段 | 182 主包 22 买腿全部 `signalGate=true`，legacy 0 条；`signalGate` 与 7 旧字段互斥 fail-fast | Gate0 E5（config.preBuyCheck）、E3/E4（7 腿字段含 `cheatCheckCondition`）非空 → fail-fast；无 PreBuy/GMGN/Narrative 服务源码；`strategy_pack` U1/U2/U3 仅 unified v2 | **例外已迁**：`src/trading-engine/pre-check/aggregator-routers.js` 的 `AGGREGATOR_ROUTER_ADDRS`/`GMGN_ROUTER_ADDR` 常量随 FA/cheat 快照迁移；`buy_path.rs` 保留 metadata `gmgnCheck:null`/`preBuyCheckFactors` 空投影 |
| 叙事观察信号 | **实际与 active-surface 旧表述冲突**：`active-surface.md` §2 写“叙事观察信号不迁”，但 Lead B3 / abstract spec r5 裁定 `ObservationSignalService` **在范围内迁移（默认关）**；`rust/crates/richer-engine/src/support/observation.rs` 已实现；fixtures `eng-live-observation-001` | 默认缺段/`enabled!==true` → 零构造零调用零写；显式实验级 `enabled:true` 不 fail-fast（E8 排除）；失败 catch→null+error 日志交易继续；Backtest 零接线 | OBSERVE 行形状/action=hold；不写 `execution_status`；`eng-gate0-e8-observation-exception-ok`、`eng-gate0-positive-u3-observation-signals`。**须在 X-02 同步 `active-surface.md` 口径** |
| `newsMonitor` 新闻/监控（`src/news-monitor/**`） | Gate 0 用户确认不迁；web X 路由 404 | Rust 无 news-monitor 源码；`/api/events` 去叙事 enrich；X 33 路由 404 | `config/default.json` 保留段（Rust 不读/不拒）；web W7 events 原样返回 summary/details |
| 历史一次性 `scripts/tmp-*`（未被现行 runbook 引用） | 研究留档，不迁 | 不迁；Rust CLI 只覆盖 usage 列出的工具与 runbook 现行入口 | 留 JS 仓库 |
| `src/portfolio/**`（**不是**剔除项） | Gate 0 用户裁定保留迁移（`getLazyModules` 硬依赖） | `richer-engine` portfolio 主路径已实现；ledger `engine.portfolio` = partial（3 非阻塞残余；snapshot/log shapes 等；M6 消费/T6-T7 冻结表待收口） | 虚拟/回测/实盘持仓/现金账本与 `portfolio_snapshots` 读写；残余需按 X/M5 清单留档或补齐 |
| 总开关 `narrative`/`news-monitor` 配置段 | JS `config/default.json` 保留；Rust 忽略 | 不触发 Gate0（非 E7/E8）；不产生写/调用 | 无默认字段影响；对拍按 JS 停用态默认值 |

### 4.2 零依赖/默认契约核对命令（零网络/零 DB；冻结前必跑并留输出）

```bash
cd "$WT"

# 1) Rust 生产源码引用审查（输出需人工/清单核对：应只命中 Gate0 fail-fast 文案、
#    默认投影键、注释/测试、或 observation/roster 等已裁定在范围内项；不得命中真实实现）
rg -n --glob '!**/tests/**' --glob '!**/target/**' \
  'NarrativeDirectCaller|SameNarrativeLeaderService|PreBuyCheckService|GmgnRiskCheckService|GmgnWalletStatsService|OnlineProfileBuilder|TokenCorpusEnricher|JevClient|news-monitor|newsMonitor|gang_ankr|GangBawTrader' \
  rust/crates/*/src || echo 'zero-hits'

# 2) Gate0 常量/fail-fast 存在性
rg -n 'GATE0_JEV_MODULES|DEFAULT_OFF_SERVICES|collect_e5_violations|collect_e6_violations|collect_e7_violations|collect_e8_violations|GATE0_LEG_FIELDS' \
  rust/crates/richer-engine/src/abstract/strategy_pack.rs rust/crates/richer-strategy/src/strategy/gate0.rs

# 3) FA 叙事默认键投影
rg -n 'narrativeRating|narrativeRounds|narrativeRetryDue|narrativeCategory' \
  rust/crates/richer-fa/src/types.rs rust/crates/richer-fa/src/injections.rs

# 4) 相关 fixture / 单测
cargo test --manifest-path rust/Cargo.toml -p richer-engine --test m5_t9_coverage --offline
# 期望：eng-gate0-e8-observation-exception-ok / eng-gate0-positive-u3-observation-signals /
#       eng-live-default-projection-zero-call-002 / eng-live-observation-001 等参与覆盖 gate（29/7/119/490 diff=0）
```

> 说明：命令 1 的 `rg` 是**审查起点**不是自动通过判据：Gate0 文案本身会含 service 名；需把命中逐条分类（fail-fast/投影/测试/违规实现）并在冻结 checklist 留档。

### 4.3 JS 留作 oracle / 冻结方案（建议）

1. **冻结 tag（建议）**：在 Gate 1–6 审批完毕且最终 JS oracle/对照基线确认后，对**最终 JS 提交**打 tag（建议名 `js-freeze-oracle-20261225` 或 `rust-cutover-js-oracle-<日期>`；最终名由用户定）。记录：commit sha、`package-lock.json` sha、`config/rosters/*` sha、现行策略包版本/内容摘要、JS 全量测试基线（491 文件，当前 main 已含 `_test_rust_parity_compare*` 等）。
2. **文档归档**：将 JS 时代运行手册/台账快照（`docs/live-acceptance-runbook.md`、`docs/*Case台账.md`、`CLAUDE.md` 对应版本、`docs/当前最优买卖策略.md`）在 tag 中可追溯；在 `docs/rust-migration/` 增加“JS oracle 归档说明”（指向 tag），**不删除现有文档**。
3. **入口处置（分阶段，不删源码）**：
   - 阶段 A（影子/联调）：JS 入口保持原样；Rust 只在隔离 worktree/独立实验运行；**禁止同一实验双写**。
   - 阶段 B（canary）：JS 入口不删，但操作规范禁止对 Rust canary/已切换实验启动 JS（锁 + 同名实验检查 + runbook）。
   - 阶段 C（切换后稳定期）：生产入口（`main.js start-experiment` live、`npm run web` 若切 Rust web 本地、`run-engine.js`、`src/narrative/engine/start.mjs` 随叙事退役）改为**薄重定向/废弃提示**（例如：`main.js start-experiment` 提示改用 `richer-cli engine`；`npm run web` 指向 `richer-web` 本地命令；不自动双跑）——**具体改法须用户批准单独任务**，本任务不改代码。
   - **绝不删除 JS 源码**：保留在 git 历史与冻结 tag；oracle/回滚/未迁移模块（叙事/新闻/gang/legacy preBuy 等）仍依赖 JS 树读取参考。
4. **oracle 使用规则**：JS 仅用于对拍、fixture 复现与未迁移模块参考；不得再对 JS 策略语义做“顺手修”；任何 JS oracle 重录须遵循 `docs/rust-migration/README.md` 冻结契约并留 QA。
5. **回滚保障**：Rust 发布记录同时记录对应 JS 冻结 tag；回滚按 §2.7 从该 tag 树启动，不需要删 Rust 行/数据。
6. **不删清单**：JS 源码、历史实验行、`wss_price_ticks`/`wss_events`、`strategy_library`、roster 历史版本、QA 报告/台账原文。

---

## 5. 本任务未做/明确边界

- 本文件/配套 checklist 为**文档草案**（2026-12-25 刷新至 `main` = `c523dc32f`）；未改任何 Rust/JS 代码、测试、fixtures、策略语义、QA 报告原文、spec 正文、ledger-detail（`ledger.json`/`divergence.json`/`fixture-index.json` 未改）。
- 本轮文档刷新只修正了 4 份非 QA 交付报告/evidence 文件的小错（`m3-182-gmgn-readonly-smoke-{report.md,evidence.json}`、`m3-182-readonly-smoke-{report.md,evidence.json}`、`m3-182-dryrun-smoke-{report.md,evidence.json}`、`m6-real-dom-smoke-report.md`）；**未改 spec §9B.1**（避免再次触发 tools specSha 漂移；`sync-m3-tools-specsha --check` 保持 OK）。
- 未在 182 执行任何部署、启动、停止、DB 查询或写操作；未连真实外网/未用真实 key；未 push；未改 main（提交在 `docs/m7-refresh-docfix` 分支）。
- 未标任何 Gate 已批准；Gate 0 approved（2026-12-24），M1–M6 待用户审批，M7 未开始（仅准备资产）。
- 本地只做了只读/零网络验证：`sync-m3-tools-specsha --check`、`check-m2-coverage`、`check-m5-coverage`、`_test_rust_parity_compare`、`_test_rust_parity_compare_backtest`（26 checks）、`_test_rust_parity_multiwindow_plan`（具体结果见 `m7-active-surface-freeze-checklist.md` §1/§8）；**cargo 全量测试未在本轮重跑**（prep 基线结果见 checklist §1 #19）。
- 182 只读预检脚本为**草案**（附录 A），未在 182 执行。

---

## 6. 事实差异/不一致备忘（供 PM/Lead 收口；本任务未改旧台账）

截至 `main=c523dc32f` 与 `README/ledger`（r7 @ `51d1db6ef`；`b3233c130`/`affad9867`）的不一致（均不阻塞本 prep，但必须在 Gate 7 前同步或用户裁定，见 X-02）。标记：**[已闭合]** 已解决；**[仍存在]** 需后续同步/裁定；**[新增]** 本轮新发现。

1. **[已闭合]** M2 182 rerun + 性能优化：原写“在途 WIP / 4.17×”过时；rerun `16507b52d` QA PASS（exact 53235 全 volatile、诊断 diff=0、4.14×）；**perf2 QA PASS**（`42fdd4768`；`qa-m2-perf-round2-verification.md`；986 passed；warm 205.2s≈3.1× JS / 装载 68.9s≈1.27×；frozen 14.0s/206.6s；诊断 diff=0）；**perf3 已合 main（`74695aead`；`m2-perf-round3-report.md`；182 final 回放 126.884s≈1.91× JS、frozen 装载 10.7s、诊断 diff=0；7 crates 1629 passed）但无独立 QA 报告**。
2. **[已闭合]** W4 web 共享 `case_collection`：`eab098c04`/`03f55ebc2` 已独立 QA PASS（`qa-m6-w4-shared-case-collection-verification.md`；`c2c20e91a`；642 passed；N1–N6）；README r7 已更新。
3. **[已闭合]** DIV-M5-B1-ORDER / DIV-M5-N7-SERVICEKEY / SIGNAL-001/002 / M3-TOOLS-005：`divergence.json` 56 条 = 54 accepted-lead（含 3 条 accepted-lead safety）+ 2 closed-lead（`DIV-M2-T9-KD-IDSCRIPT`、`DIV-M5-B1-ORDER`）；**无 pending**；README r7 已更新 56 条。
4. **[已闭合/需 r8 刷新计数]** QA 报告/文档计数：README r7 写 md 140 / qa 123 / json 6；**当前 main 磁盘实扫**：`gates/` 共 md **154**（其中 `qa-*.md` **129**〔含 **16 份 0 字节** recovery snapshot 残留 → 非空 113；另 `M0-report.md` 也是 0 字节，共 17 个 0 字节文件〕）、json **9**；r7 后新增 `qa-m2-tpa-active-e2e-verification.md`、`m2-tpa-active-e2e-n1n3-addendum.md`、`qa-m3-182-smokes-verification.md`、`qa-m6-real-dom-smoke-verification.md`、`qa-m4-ankr-n3n4-verification.md`、`qa-m2-multiwindow-prep-m7-runbook-verification.md`、`qa-m4-external-watcher-smoke-verification.md`、3 份 182 报告/evidence + external-watcher 报告/evidence 等；README 顶部“最后同步 51d1db6ef”落后于 main。
5. **[仍存在]** `m2-coverage-report.json` 仍 172/165 与旧 gaps 文本（`remainingFullGateGaps` 仍列 IdKind/idScript 等已交付项）；main parent `rust/fixtures/backtest/fixture-index.json` **187**；本轮复跑 `check-m2-coverage.cjs`：report 187、consistency OK、29/7/119/490 diff=0、`COVERAGE PASS ... FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)`、`complete=false/fullGateComplete=false/fullGateStatus=INCOMPLETE`。
6. **[仍存在]** M5 live slice 修复提交 `a0e2144d`（底座 `588bf516`）**不是 main 祖先**（`git merge-base --is-ancestor a0e2144d main` rc=1；`git show` 报 unable to read tree）；main 由 `c9cda368b` recovery snapshot 带入内容；证据链锚点需重新对齐或重验。
7. **[仍存在]** `richer-cli` usage/status 列 `collector`/`web` 但 `run_cli` 未分派（实测 exit 2）；`status.migrationStage` 仍 `M3-real-transport-write`；`engine.rs` 头注释仍写 “production signing is fail-loud unavailable”（实际已接 signer/trader）。
8. **[仍存在]** `active-surface.md` §2（行 45）仍写“叙事观察信号不迁”，但 Lead B3 裁定与实际实现是 `ObservationSignalService` 在范围内迁移（默认关；`support/observation.rs` + fixtures）；活跃面文档需同步。
9. **[已闭合]** M4 N15/N-R1：`qa-m4-nr1-r2-verification.md` 最终 PASS（656 passed；N1–N4）；原 residuals 报告保留首验原文；N15/O1/O2/R1-N-2 已由 `c99bc5003` 修复；ANKR N3/N4/N8 已由 `qa-m4-ankr-n3n4-verification.md` PASS（168 passed；13 smoke）。
10. **[仍存在]** 主树 debug 二进制过期：`/Users/nobody1/Codes/richer-js/rust/target/debug/richer-cli`（07:53 构建）`status` 为 `M2-batch2`；不得用于验证/部署。
11. **[已闭合]** tools specSha 漂移：`d5ee16c9d` 将 `docs/rust-migration/specs/tools/analysis-tools.md`（GMGN 冒烟补充后 `9cbed7d5e45f…`）再同步到 24 tools fixtures + index + fixture-index（**766** 条）；本轮 `sync-m3-tools-specsha.cjs --check` → `OK --check：24 tools fixtures + index + fixture-index 全量 766 条目 sha256/bytes 与磁盘一致`；`fixture-index.json`：smallFixtureFiles **766** / bytes 116,897,123 / cases 12,801 / ops 42,261（tpa-active-oracle 已登记，N1 闭合）。其余 spec 漂移仍见 X-04。
12. **[已闭合]** TPA active：`m2-tpa-active-e2e-verification.md` + QA `qa-m2-tpa-active-e2e-verification.md`（`fc2da5062`/`c39b793cc`；1478/0/2；N-1..N-7）+ N-1..N-3 收口 `ae06a290d`/`0aa35a74a`（oracle 登记/index、多 chunk cache 累计测试、SharedEngineFa/live merge 测试）；生产注册表仍 0 active；按用户 2026-12-25 口径 TPA 不再扩大战线、不阻塞 Gate。
13. **[已闭合（报告小错）/部分留档]** M3 182 冒烟报告：`qa-m3-182-smokes-verification.md`（`bd6a6142`；B=0 N=12）指出的小错已在本轮修复——GMGN 报告命令块完整钱包地址改为公开 roster 只读读取+脱敏说明（N1）、`common` 25→24（N2）、「零文件写入」改「无持久文件写入（0600 临时 curl -K RAII 删除）」（N3）、cargo `3acc79c0b`→`3acc79c0c`（N5）、dryrun 证据守卫行号修正（N6：`clone_experiment.rs:658-694` / `exp_cleanup.rs:947-953` / `strategy_tools.rs:136,145,317-326` / `backtest_token_case.rs:639-643`）、B1/B2 覆盖说明补 zSHEEP（N7）；**未改 spec §9B.1**（仍写 `common` 25 键与「零文件写入」；改 spec 会再次漂移 tools specSha，留档待 r8/用户裁定）。残余 N4（GMGN 测试写文件盲区）/N8（远程未复核）/N9（未测范围）/N10（curl 默认头）/N11（`base_host` `?query` 边角）/N12（「4 域×6 路径」表述）留档。
14. **[新增]** **`case-sync --list` 并非零写**：JS `CaseCollectionService.list()` 与 Rust `CaseCollectionService::list()` 均先 `_ensureSweep` 发 PostgREST `PATCH /rest/v1/case_collection_tokens?sync_state=eq.syncing&sync_started_at=lt.<bootAt>`（body `sync_state=failed, sync_error=...`）；独立 loopback probe 实抓（QA S1）；按安全规则未在 182 运行。若要真正只读列表须绕过 sweep 的显式开关（后续改进/待裁，当前勿把 `--list` 当只读工具）。
15. **[新增]** **perf3 已合 main 但未独立 QA**：`74695aead`（merge `860c1647f`）已含报告 `m2-perf-round3-report.md`（182 final 回放 126.884s≈1.91× JS；诊断 diff=0）；README perf3 附录仍写“分支 `feat/m2-perf-round3` 未 push/未合 main”（历史表述）；QA 待做（M2-05）。
16. **[新增]** **M4 外盘 watcher 烟测**：工具/本地 loopback 测试/报告已 QA PASS（`419b12722`；B=0 N=10；collector 173 passed；merged workspace 2028 passed/3 ignored，与报告 2019 差 = 并入 9 个 TPA 测试）；该 QA 报告时点 **182 未执行**（检查时 182 在跑 `richer-cli backtest`，按指令跳过）；**随后 182 真实外网只读实测已执行成功**（`c523dc32f`/`d62c06a7a` 更新 `m4-182-external-watcher-smoke-report.md` + evidence：30s 毕业票 `factory.getPair` 发现 2 价格事件 / 20s 控制池 9 价格事件；零 DB/写/发单/无 key 泄漏；发现 N1 重复 `eth_subscribe`/通知诊断；**该 182 报告尚无独立 QA 复核**，`qa-m4-external-watcher-smoke-verification.md` 原文仍记 182 未跑——不改 QA 原文）。`CurlRpc` 0600 临时配置语义（QA N3「零文件写入」措辞）需在后续文档注意。
17. **[新增]** **M2 多窗准备 QA 残余**：`qa-m2-multiwindow-prep-m7-runbook-verification.md`（`bd6a6142`；B=0 N=15）：N1 specSha drift 已由 `d5ee16c9d` 闭合；N2 M7 文档过时由本轮刷新处理；N5 planner 对全局 running backtest 仅 warning（`--commit` 仍克隆）；N6 existing 间 config 比对不覆盖 existing↔base/defaults；N10 summarizer 默认 FAIL 仍 exit 0（示例须带 `--require-pass`）；N11 单测缺口；N12 latest-w0..w4 清单需 `--check-db`/182 复核。
18. **[新增]** **M7 文档基线刷新**：prep 原基线 `648e7c56b`/`82bee2260`；本轮刷新至 `c523dc32f`（保留 prep 验证实录并标注历史）；README/ledger 仍为 r7 @ `51d1db6ef`，待 PM r8 收口（X-02）。
19. **[新增]** **0 字节 QA 文件与计数口径**：`gates/` 16 份 `qa-*.md` + `M0-report.md` 为 0 字节（均来自 `c9cda368b` recovery snapshot，共 17 个 0 字节文件）；本轮未删/未改（不删历史报告原文原则，由 PM/用户裁定是否补正文或标注）。

---

## 附录 A：182 只读预检脚本草案（未在 182 执行）

> 只读：不启动/停止任何进程、不写 DB、不读 secret 内容；输出只含路径/pid/状态。建议放 `scripts/rust-migration/182-preflight-check.sh`（本任务不改 scripts，仅文档草案）。

```bash
#!/usr/bin/env bash
# 182 部署/切换前只读预检（草案；不执行写操作/不打印 secret）
set -uo pipefail
EXP_ID="${1:-}"
WT="${2:-/home/ubuntu/richer-js}"
TARGET="${3:-}"
fail=0
say(){ echo "[preflight] $*"; }
bad(){ echo "[preflight][FAIL] $*"; fail=1; }

say "=== 1) git 树（只读） ==="
git -C "$WT" rev-parse HEAD
git -C "$WT" status --short | grep -v '^??' || say "tracked-tree-clean"
if [ -n "$TARGET" ]; then
  git -C "$WT" merge-base --is-ancestor "$TARGET" HEAD && say "HEAD contains $TARGET" || bad "HEAD missing target $TARGET"
fi

say "=== 2) 进程与 cwd（Node/Rust 双查；不杀进程） ==="
# 打印所有相关进程的 pid/cwd/cmdline，便于人工判断隐藏 Node 进程
for p in $(pgrep -f 'main\.js start-experiment|src/run-engine\.js|richer-cli (engine|run-engine|start-experiment)|richer-web|web-server\.js' || true); do
  cmd=$(tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null || true)
  cwd=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
  echo "pid=$p cwd=$cwd cmd=$cmd"
done

if [ -n "$EXP_ID" ]; then
  node_cnt=$(pgrep -af "main\.js start-experiment.*$EXP_ID|run-engine\.js.*$EXP_ID" | wc -l | tr -d ' ')
  rust_cnt=$(pgrep -af "richer-cli (engine|run-engine|start-experiment).*-e $EXP_ID" | wc -l | tr -d ' ')
  [ "$node_cnt" = "0" ] || bad "发现同实验 Node 进程 $node_cnt 个"
  [ "$rust_cnt" = "0" ] || bad "发现同实验 Rust 进程 $rust_cnt 个"
  lock="${TMPDIR:-/tmp}/richer-js-exp-${EXP_ID}.lock"
  if [ -f "$lock" ]; then
    say "lock 存在: $lock"
    pid=$(sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' "$lock" | head -1)
    say "lock pid=$pid"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      cmd=$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)
      echo "lock-holder cmd=$cmd"
    else
      say "lock pid 不存活（stale，下次启动可自愈；不要手删活 pid 锁）"
    fi
  else
    say "无 lock 文件"
  fi
fi

say "=== 3) 回测/实验 DB 状态（在 182 执行；小结果只读；不删行） ==="
# 优先复用现有 JS 只读工具（service key；只读单列）；本地不执行
cd "$WT" || true
if [ -f scripts/tmp-check-running-backtest.cjs ]; then
  say "running backtest:"
  node scripts/tmp-check-running-backtest.cjs || bad "backtest 状态查询失败"
fi
if [ -n "$EXP_ID" ]; then
  say "（人工/只读）查询 experiments 单行: SELECT id,status,trading_mode,started_at,stopped_at FROM experiments WHERE id='$EXP_ID';"
fi

say "=== 4) 部署树文件/权限（存在性 only，不读内容） ==="
for p in "$WT/config/default.json" "$WT/config/.env" "$WT/config/rosters" "$WT/logs" "$WT/data/tick-cache/backtest"; do
  [ -e "$p" ] && say "ok $p" || bad "missing $p"
done
if [ -f "$WT/config/.env" ]; then
  stat -c '%A %n' "$WT/config/.env" 2>/dev/null || stat -f '%Sp %N' "$WT/config/.env"
fi

say "=== 5) 二进制/构建记录（发布时填路径） ==="
say "人工核对: release 二进制 sha256 / richer-cli --help / status / 版本断言记录"

say "=== 结果: $([ "$fail" = "0" ] && echo PASS || echo FAIL) ==="
exit "$fail"
```

> 说明：脚本中 `pgrep -af` 在 macOS 行为不同（Linux 182 可用）；script 仅草案，执行前由 182 操作者按实际环境微调；不包含任何 key/secret 读取；不自动清理锁（stale 由下次启动自愈）。
