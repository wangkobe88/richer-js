# legacy/ — JS 旧版收拢与归档说明（Rust-first；运行时已物理封存）

> 生效日期：2026-12-25（用户指令：「JS 的代码作为旧版本，也进行收拢，之后系统默认的语言是 Rust……整个系统的方方面面，都切换为 Rust」）。
> 本目录是旧 JS 版本的归档索引 / 封存说明。**第一阶段/第二阶段历史记录保留在第 1–6 节；2026-12-25 追加指令已执行运行时物理封存，以 §0.2 为准**。
> 配套报告：`docs/rust-migration/gates/rust-first-consolidation-report.md`、`docs/rust-migration/gates/rust-cleanup-phase2-report.md`、`docs/rust-migration/gates/rust-js-runtime-seal-report.md`；迁移总台账：`docs/rust-migration/README.md`；项目指令：`CLAUDE.md`；顶层说明：`README.md`。

## 0. 一句话结论

- **默认语言与默认入口 = Rust**：`bin/richer-cli`（CLI：回测 / 引擎 / 工具 / 对拍 / 状态）与 `bin/richer-web`（本地 Web 后端）；`npm start` / `npm run dev` / `npm run experiment` / `npm run web` 已改为调用这两个包装器。
- **旧 JS = 已封存（legacy / oracle）**：全部 JS 后端运行时（`main.js`、`src/**` 除现役前端资产、`narrative`、`news-monitor`）已物理移入 `legacy/js/runtime/`；原路径入口为拒绝型 shim（默认 exit 2），legacy 入口自带封存守卫，**仅显式 `RICHER_ENABLE_LEGACY_JS=1` 才可触发**；没有明确指令不要触发（见 §0.2）。
- **现役未封存**：`src/web/static/**` 与 `src/web/templates/**` 仍是 Rust `richer-web` 原样服务的前端资产；`scripts/**`、`test/**`、`scripts/rust-parity/**`、`config/**` 保留为 oracle / 回归资产。

### 0.1 cleanup phase 2（2026-12-25，用户追加指令：日志/js 测试该删删该换换 + 近期脚本切 Rust）

按用户 2026-12-25 追加指令（「脚本之类的……也可以切换为 Rust，只搞近期使用过的脚本即可。代码库中的日志/js测试文件，该删删，该换换。」）已执行的物理整理（**不触碰 live JS 运行时 `main.js`/`src/**` 与 182 生产**）：

| 项 | 结果 |
|---|---|
| 旧 JS 单测收拢 | 495 个旧 `test/_test_*.cjs` 中 **473 个 + 2 个夹具** `git mv` → `legacy/js/test/`（冻结 oracle；清单 `legacy/js/test-manifest.txt`；说明 `legacy/js/test/README.md`）；`test/` 仅保留 **23 个**仍被当前工具/runbook/Agent Team 直接使用的测试（Rust parity/切换 + strategy-loop 核心 + FA 白名单/热路径 + daily 解析）+ `_test_known_failures.json` + `test/README.md` |
| 零引用 tmp 归档 | 588 个零引用 `scripts/tmp-*` 候选中 **584 个** `git mv` → `legacy/js/scripts-tmp/`（清单 `legacy/js/scripts-tmp-manifest.txt`；说明 `legacy/js/scripts-tmp/README.md`）；重 grep 后仍有引用的 4 个保留在 `scripts/`（含 `tmp-sell-arrival-timeline.cjs` 近期复盘脚本）；`scripts/tmp-*` 剩 88 个 |
| 近期脚本默认 Rust | `clone-experiment` / `backtest-token-case` / `sync-case-collection` / `deploy-trading-strategy` / `deploy-factor-generation-pack` / `migrate-sell-debounce-legs` / `exp-cleanup{,-list,-archive,-delete,-readback}` / `tmp-mm-set-window` / `build-sybil-clusters` / `build-machine-wallets-roster` / `scan-copy-trade-clusters` 接入 `scripts/lib/richer-tool-dispatch.cjs`（默认 Rust，`--engine=js` / `RICHER_TOOL_ENGINE=js` 回退 JS）；`config/strategy-packs/trading-standard-v1.json` 入库（`strategy deploy` Rust 输入，与 JS `PACK_DEFINITION` 字节一致） |
| 测试入口 | `package.json`：`test` = `cargo test --manifest-path rust/Cargo.toml --workspace --offline`（Rust 默认）；新增 `test:js-legacy`（`test-runner.cjs --legacy`）；移除 `test:changed` / `sync:test-locks`（脚本保留为 legacy，支持 `--legacy`） |
| 日志清理 | 本地 `logs/` 旧 `experiment-web-server-2026-12-25.log` 已删；保留当前服务日志 `logs/web-server-rust-20261225.log`；tracked `*.log`=0；`.gitignore` 已覆盖 `logs/`/`*.log`；未触碰 182 生产日志 |
| 报告 | `docs/rust-migration/gates/rust-cleanup-phase2-report.md` |

### 0.2 物理封存（2026-12-25 追加指令：「把已经迁移为 Rust 版本的 JS 原始代码封存吧，没有明确指令不要触发了」）

按用户 2026-12-25 指令，将 JS 后端运行时物理迁入 `legacy/js/runtime/`，并让所有旧入口默认 fail-closed（**不删除代码；182 运行中的 Rust live 不受影响**）：

| 项 | 结果 |
|---|---|
| 运行时物理位置 | `legacy/js/runtime/main.js`、`legacy/js/runtime/src/**`（原 `main.js` + `src` 后端目录：collectors/core/market-analysis/narrative/news-monitor/portfolio/services/strategies/trading-engine/utils + web/routes + web/services + run-engine.js + web-server.js） |
| 现役未封存 | `src/web/static/**`、`src/web/templates/**` 原地保留（Rust `richer-web` 原样服务）；`legacy/js/runtime/src/web/{static,templates}` 为指向现役目录的符号链接；测试沿用 `src/web/{templates,static}` |
| 兼容符号链接 | `src/<后端目录>` 与 `src/web/{routes,services}` 改为指向 `legacy/js/runtime/src/**` 的符号链接：Rust 对拍测试、`scripts/rust-parity/**` oracle 录制器、Agent Team 旧脚本可继续按原路径只读访问，无需批量改 700+ 引用；文件物理位置均在 legacy |
| 封存 shim | 原 `main.js`、`src/run-engine.js`、`src/web-server.js` 改为拒绝型 shim：默认打印封存提示并 exit 2；只有 `RICHER_ENABLE_LEGACY_JS=1` 才转发 legacy 实现；`src/web-server.js` 被 oracle 录制脚本 `require` 时保持可加载（返回原类） |
| legacy 入口守卫 | `legacy/js/runtime/main.js`、`run-engine.js`、`web-server.js`、`news-monitor/{index,cli}.js`、`narrative/engine/start.mjs` 入口头部加入守卫：未设 `RICHER_ENABLE_LEGACY_JS=1` 时打印封存提示并 exit 2（默认不触发；`web-server` 仅在 `require.main === module` 时拦截，oracle require 不受影响） |
| npm 脚本 | `package.json`：`narrative-engine` / `news-daemon` / `news-cli` 路径改指 `legacy/js/runtime/src/...`（守卫仍在，默认 refuse）；其余默认脚本保持 Rust（`bin/richer-cli` / `bin/richer-web`）；`test` 保持 `cargo test --workspace --offline` |
| 仓库根相对路径 | 移动使运行时相对仓库根深度 +3：封存代码**保持原始字节不改写**（fixture `sourceSha256` 校验不漂移）；新增 `legacy/js/runtime/{config,scripts,logs,pids}` 与 `legacy/js/runtime/src/config` 符号链接指向仓库根对应目录，270 个封存 JS/MJS 文件的相对 require 全部解析通过 |
| 默认触发禁止 | 无 env 直接执行任一旧入口 / `npm run narrative-engine|news-daemon|news-cli` → exit 2；Rust 默认入口 `npm start`/`npm run web` 不依赖 JS；本地运行中 Rust web 仅使用 `src/web/{static,templates}` |
| 验证 | 6 个 shim/legacy 入口无 env 全部 rc=2；`node --check` 通过；`require('./src/...')` 经符号链接成功（PT333/FA/TPA 加载）；267 个封存文件与 `HEAD` 原始字节逐一相同（仅 6 个入口守卫文件头部插入）；Rust 全工作区 `cargo test --workspace --offline` 242 个 test result 行全 ok（含 `wallet_profile_scoring_parity` sourceSha256、`fa_shared_constants_parity`、`t4i_fixtures_parity`、`richer-web w6_server`） |
| 报告 | `docs/rust-migration/gates/rust-js-runtime-seal-report.md`；manifest 区块 `phase3Seal` |

**显式启用 legacy（仅明确指令 / 排查）**：

```bash
RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/main.js start-experiment -e <id> [--force]
RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/src/run-engine.js <experiment_id>
RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/src/web-server.js
RICHER_ENABLE_LEGACY_JS=1 npm run narrative-engine   # / news-daemon / news-cli
```

## 1. 当前状态与边界（2026-12-25 第一阶段；历史记录，运行时状态以 §0.2 为准）

| 项 | 状态 |
|---|---|
| `package.json` 默认脚本 | `start`/`dev`/`experiment`/`cli` → `bin/richer-cli`；`web` → `bin/richer-web`；`engine` → `bin/richer-cli engine`；`backtest` → `bin/richer-cli backtest`；新增 `build:rust` / `test:rust` |
| `bin/richer-cli` | 薄 shell 包装：依次查找 `$RICHER_CLI_BIN` → `$CARGO_TARGET_DIR/{release,debug}` → `<repo>/rust/target/{release,debug}`；缺二进制时打印构建命令并 exit 127；缺省 `RJ_ROOT=<repo>`（显式 env 优先）；**不含 JS 逻辑、不回落 JS** |
| `bin/richer-web` | 同款查找（`$RICHER_WEB_BIN` / `CARGO_TARGET_DIR` / `rust/target`）；缺省注入 `--repo-root <repo>`（Rust 编译期默认指向 crate 源码目录，不适用于部署树）；显式 `--repo-root` 优先；**本地 only，182 禁止起 web** |
| `richer-cli status` | `migrationStage = "M7-rust-default"`、`defaultLanguage = "rust"`、`defaultEntries = {cli: bin/richer-cli, web: bin/richer-web}` |
| `richer-cli web` | 已分派：`--help` 本地打印用法 exit 0；否则 spawn 同目录 `richer-web`（或 `RICHER_WEB_BIN`）并透传退出码；缺失二进制 fail-loud exit 2（不回落 JS） |
| `richer-cli collector` | **不再列为子命令**：实时采集器内嵌于 `richer-cli engine` 进程；`collector` 入口打印说明并 exit 2；TokenCreate 历史回填 = `richer-collector` 的 `backfill-token-creates` 二进制 |
| JS 运行时文件 | **未移动 / 未修改**（`main.js`、`src/**`、`scripts/**`（非零引用 tmp）、`plugins/**` 与 main `3b996f18f` 一致（初始基线 `5518c2975`，已 rebase 到最新 `origin/main`））；阶段一未移动 `test/**`；阶段二（0.1）仅移动旧 JS 测试/零引用 tmp/近期脚本切 Rust，182 生产 live（JS `a000d92c`）与叙事 worker 不受影响 |
| 182 主树 / 生产 live | **本阶段未部署、未重启、未触碰**；182 主树 cron 06:30/22:30 自动 pull，因此合并本分支后只会改变 `package.json`/`README.md`/`CLAUDE.md`/`legacy/`/`bin/`/`docs` 与 `richer-cli` 源码，**不改变任何正在运行的 JS 入口行为** |
| live 切换 | **尚未切换**：Rust 首次真实 live canary FAIL（B-LIVE-1 零触发、B-LIVE-2 停止统计服务 ERROR）；真实链上广播/回执未验证；**不得因本分支把 182 live 写者切到 Rust** |

## 2. 分类总账（详见 `legacy/js/manifest.json`）

计数口径：`git ls-files` 已跟踪文件数（基线 main `3b996f18f`，本分支新增文件不计入旧物计数）。

### A. Rust 现役运行面（默认，全量迁移）

| 路径 | 角色 |
|---|---|
| `rust/`（11 crates：`richer-core` / `richer-config` / `richer-supabase` / `richer-strategy` / `richer-fa` / `richer-analysis` / `richer-backtest` / `richer-engine` / `richer-collector` / `richer-web` / `richer-cli`） | 引擎、回测、采集、FA 490 键、策略/判据/门层、Web、工具链 |
| `rust/crates/richer-cli`（bins：`richer-cli`、别名 `richer`） | 统一 CLI：`backtest` / `engine` / `run-engine` / `start-experiment` / `web` / 全部 M3 工具 / `parity` / `status` |
| `rust/crates/richer-web`（bin：`richer-web`） | 本地 Web 后端（Gate 0 现役路由子集） |
| `rust/crates/richer-collector`（bin：`backfill-token-creates`） | TokenCreate 历史回填（实时采集内嵌于 `engine`） |
| `rust/fixtures/`（783 个文件 = 766 小 fixtures + 17 meta） | Rust 测试/对拍夹具（JS oracle 录制产物，长期资产） |
| `bin/richer-cli`、`bin/richer-web`（本分支新增） | Rust-first 默认启动器 |

Rust 源码台账与覆盖矩阵：`docs/rust-migration/`（`active-surface.md`、`ledger.json`、`pointtype-arm-matrix.json`、`route-matrix.json`、`test-matrix.json`、`divergence.json`、`specs/`、`gates/`）。

### B. 仍被 Rust parity / 测试 / Agent Team 需要的 JS oracle、fixtures、recorders（保留，不删）

| 路径 | 计数 | 角色 / 引用检查 |
|---|---:|---|
| `src/**` | 342 | JS 运行时本体，同时是 Rust 语义 oracle（`scripts/rust-parity/record-*.cjs` 直接 require）；`src/web` 101 / `src/trading-engine` 67 / `src/market-analysis` 32 / `src/core` 20 / `src/collectors` 12 / `src/services` 11 / `src/utils` 6 / `src/portfolio` 4 / `src/strategies` 2 / `src/narrative` 76 / `src/news-monitor` 9 |
| `scripts/rust-parity/**` | 103 | JS↔Rust 对拍工具、录制器、覆盖门（`compare.cjs`、`record-backtest*.cjs`、`record-m3-*`、`record-m4-*`、`check-m2/m5-coverage.cjs` 等） |
| `test/**` | 24（阶段二后） | 阶段一：498 个（496 个 `_test_*.cjs` + 2 支持文件）。阶段二：473 旧测试 + 2 夹具移入 `legacy/js/test/`；`test/` 保留 23 个 `_test_*.cjs`（Rust parity/切换 + strategy-loop 核心 + FA 白名单/热路径 + daily 解析）+ `_test_known_failures.json` + `README.md`；`npm test` 已改 Rust（`cargo test --workspace --offline`） |
| `legacy/js/test/**` | 475（阶段二） | 冻结旧 JS oracle 单测（473 `_test_*.cjs` + 2 `_fixture_*.json`）；清单 `legacy/js/test-manifest.txt`；非默认，运行见 `legacy/js/test/README.md` |
| `scripts/**`（非 tmp） | 1504（含 `scripts/rust-parity` 103） | 工具 JS 参考实现 / 回归集数据 / recorder 辅助；`scripts/buy-point` 438、`scripts/cheat-detection` 316、`scripts/narrative` 222、`scripts/mm-gate-audit` 92、`scripts/mm-shape-study` 49、`scripts/sql` 26 等 |
| `config/**` | 18 | `default.json`、`narrative-engine.json`、`news-watchlist.json`、`knowledge/`、`rosters/`（Rust 与 JS 共用） |
| `rust/fixtures/**` | 783 | 已登记小 fixtures（766 文件）+ meta；见上 |
| `docs/rust-migration/specs/**` | 34 | JS 语义规格（Rust 实现/对拍依据） |
| `plugins/rust-migration/**` | 9 | rm-* Agent 团队定义（迁移期） |
| 根 `CLAUDE.md` / `docs/*台账` / `docs/rust-migration/gates/**`（191） | — | 规则、case 台账、QA/Gate 证据链 |

注意：`src/**` 同时属于 B（oracle）与 C（旧运行时）。在 oracle/parity 仍使用 `src/**` 之前，不能整体搬走 `src/`。

### C. 旧 JS 运行时入口（legacy，冻结保留原地；默认不再指向）

| 旧入口 | 计数 / 引用 | Rust 默认对应 | 处置 |
|---|---|---|---|
| `main.js`（`node main.js start-experiment -e <id>`；原 `npm start`） | 1 文件；仓库内 61 处引用（含文档/测试/脚本） | `bin/richer-cli start-experiment -e <id>` / `bin/richer-cli engine -e <id>`（live 需 `--approve-live`）；回测用 `bin/richer-cli backtest -e <id>` | 冻结；legacy fallback |
| `src/run-engine.js <id>`（virtual；拒绝 live） | 1 文件；27 处引用 | `bin/richer-cli run-engine -e <id>` | 冻结；legacy fallback |
| `src/web-server.js`（原 `npm run web`） | 1 文件；26 处引用 | `bin/richer-web` / `npm run web` | 冻结；legacy fallback（本地 only） |
| `src/narrative/**`（含 `src/narrative/engine/start.mjs`、Jev、题集、知识库） | 76 文件；129 处引用（不含 rust-migration 文档） | **Gate 0 不迁移**；`npm run narrative-engine` 仍指旧 JS worker | 冻结；Gate 0 legacy |
| `src/news-monitor/**` | 9 文件；2 处引用 | **Gate 0 不迁移**；`npm run news-daemon` / `news-cli` 仍指旧 JS | 冻结；Gate 0 legacy |
| `src/trading-engine/**`、`src/market-analysis/**`、`src/collectors/**`、`src/portfolio/**` 等 | 342 总计 | 已由 Rust `richer-engine` / `richer-analysis` / `richer-collector` 等接管现役面；JS 保留作 oracle | 冻结；第二阶段再评估 |

### D. 历史一次性 / 未引用脚本与旧物（仅清单，**不删**）

- `scripts/tmp-*`：672 个（一次性研究/排障脚本、冒烟脚本、历史回放工具）。其中 **588 个在本仓库已跟踪文本中零外部引用**（候选清单：`legacy/js/d-tmp-zero-ref.txt`）；**阶段二已移 584 个至 `legacy/js/scripts-tmp/`**（清单 `legacy/js/scripts-tmp-manifest.txt`；重 grep 后 4 个仍有引用者保留在 `scripts/`：`tmp-sell-arrival-timeline.cjs`、`tmp-a79e-cross.cjs`、`tmp-t313-pack.cjs`、`tmp-t313-run-one.sh`）；`scripts/` 仍留 88 个 tmp（84 原非零引用 + 4 回流），仍被当前 runbook/命令/测试引用（如信号页冒烟 `tmp-signals-*-smoke.cjs`、`tmp-famous-group-tooltip-realdom.cjs`、跑批器 `tmp-run-backtests-serial.sh`、`tmp-noconv-exptypes.cjs`、`tmp-noconv-tokens.cjs`、`tmp-mm-set-window.cjs`、`tmp-round-pnl.cjs` 等），**不可按文件名批量清理**。
- `strategy-loop-runs/`（686 个文件）：Agent Team 运行产物与 findings；被 `plugins/strategy-loop/**`、`docs/agent-playbooks/**`、`docs/strategy-loop-backlog.md` 等引用，**不动**。
- `migrations/`（18 个 SQL）：历史 DDL 留档；被文档/脚本/幂等校验引用，**不动**（注意 `.gitignore` 也忽略 `migrations/`，但现行 18 个文件已被跟踪）。
- 旧分析/复盘文档（`docs/` 下历史 md/txt/sql/html）：保留；台账链接不可删。
- 媒体文件：`src/web/static/*.png` 为 Web 静态资源（Rust web 原样服务，**不可移动**）；根目录/仓库内没有发现可安全移出的孤立图片旧物（`cbwf-w2-shill-signals.png` 不在本仓库跟踪文件内）。
- 未跟踪/损坏副本（如 `* 2.js`、`* 2.rs`、`* 2.json`）：仅出现在本地损坏目录/并行会话，**不纳入本仓库**。

## 3. 默认 Rust 边界与遗留回退

**默认入口映射（`package.json`）：**

| `npm run` | 实际命令 | 说明 |
|---|---|---|
| `npm start -- <args>` | `bin/richer-cli <args>` | 透传；如 `npm start -- start-experiment -e <id>`、`npm start -- engine -e <id>`；无参数打印 Rust CLI 用法 |
| `npm run experiment -- <args>` | `bin/richer-cli <args>` | 同 `start`（历史别名） |
| `npm run dev -- <args>` | `bin/richer-cli <args>` | Rust CLI 无单独 `--dev` 模式；透传给 Rust CLI |
| `npm run web -- [args]` | `bin/richer-web [args]` | 本地 Web 后端；缺省 `--repo-root <repo>`；`WEB_PORT` 缺省 3000（本地 `config/.env` 常规为 3010） |
| `npm run cli -- <args>` | `bin/richer-cli <args>` | 显式 CLI 别名 |
| `npm run engine -- -e <id>` | `bin/richer-cli engine -e <id>` | 引擎入口；live 需 `--approve-live` |
| `npm run backtest -- -e <id>` | `bin/richer-cli backtest -e <id>` | 回测入口 |
| `npm run build:rust` | `cargo build --release --offline ...` | 构建三个交付二进制（`richer-cli`、`richer-web`、`backfill-token-creates`） |
| `npm test` / `npm run test:rust` | `cargo test --manifest-path rust/Cargo.toml --workspace --offline` | Rust 工作区测试（`test` 自 cleanup phase 2 起默认 Rust） |
| `npm run test:js-legacy` | `node plugins/strategy-loop/scripts/test-runner.cjs --legacy` | 旧 JS 测试/oracle 运行器（显式 legacy；扫描 `legacy/js/test/`，相对路径限制见其 README） |
| `npm run narrative-engine` / `case-regression` / `narrative-sample*` / `news-daemon` / `news-cli` | `node ...` | **Gate 0 不迁移的旧 JS 服务/工具，保留原命令**（legacy） |
| `test:changed` / `sync:test-locks` | **已从 `package.json` 移除** | 旧 JS 测试/oracle 工具脚本仍在 `plugins/strategy-loop/scripts/{test-runner,sync-test-locks}.cjs`（支持 `--legacy`；需显式直接调用） |

**JS legacy 回退命令（仅在明确回退 / oracle 校验时使用，不是默认入口）：**

```bash
node main.js start-experiment -e <experiment_id> [--force]   # 旧 JS 引擎（含 live/backtest 旧路径）
node src/run-engine.js <experiment_id>                       # 旧 JS 单实验直跑（virtual；拒 live）
node src/web-server.js                                       # 旧 JS Web（本地 3010）
npm run narrative-engine                                     # 旧 JS 叙事 worker（Gate 0 不迁移）
node scripts/rust-parity/record-*.cjs --check                # JS oracle / fixtures 校验
node test/_test_<name>.cjs                                   # 旧 JS 单测（oracle）
```

**回退/安全规则：**

1. **JS fallback 仅作 oracle / 回退**：新功能、新策略迭代、默认运行一律走 Rust；JS 仅用于对拍录制、旧单测、Gate 0 未迁模块与故障回退。
2. **live 生产仍是 JS**：在 Rust 通过真实 live canary（真实买/卖/回执/余额差/SIGTERM）与 Gate 5/7 审批前，182 上 `a000d92c` 与叙事 worker 继续跑 JS；本分支不改变其运行路径。
3. **182 禁止启动 web**（JS `src/web-server.js` 与 Rust `richer-web` 都禁止）；Web 只在本地 loopback 运行。
4. **跑批器**：`scripts/tmp-run-backtests-serial.sh` 与 `scripts/run-backtests-parallel.cjs` 默认 Rust 引擎（`ENGINE=rust` / `--engine=rust`），回退 `ENGINE=js` / `--engine=js`（main `3b996f18f` Agent Team Rust 切换已接线；`RICHER_CLI_BIN`→`WT/rust/target/release/richer-cli`，缺失/过期自动离线构建）。
5. **绝不删有数据的实验行**（级联删除 `wss_price_ticks` 红线）；本阶段零 DB 写、零实验行变更。

## 4. 冻结 tag 计划与回退

- **建议 tag**：`legacy-js-final-20261225`（annotated tag）。**本分支不创建、不 push tag**；由 Lead 在合并 `feat/rust-first-consolidation` 到 main 并验证后创建。
- **建议 tag message**：

  ```text
  legacy-js-final-20261225

  Last JS-runtime-default snapshot before the Rust-first consolidation
  (user directive 2026-12-25: Rust is the system default language).
  JS runtime entries (main.js, src/run-engine.js, src/web-server.js,
  src/narrative/**, src/news-monitor/**) remain in place as legacy/oracle/
  rollback until the physical phase-2 move to legacy/js/ after live cutover.
  Default entry points are Rust: bin/richer-cli / bin/richer-web.
  ```

- **如何回退默认入口（无需回滚 JS 代码）**：
  1. 临时指定二进制：`RICHER_CLI_BIN=/path/to/richer-cli RICHER_WEB_BIN=/path/to/richer-web`。
  2. 显式走旧 JS：`node main.js start-experiment -e <id>`、`node src/run-engine.js <id>`、`node src/web-server.js`。
  3. 恢复旧 `package.json` 脚本：`git checkout <pre-consolidation-commit> -- package.json`（或 revert 收拢提交）。
  4. 若已合并第二阶段物理迁移：`git revert <phase-2-commit>` 或 `git checkout legacy-js-final-20261225 -- main.js src scripts test`。
- **冻结规则**：JS 运行时进入冻结维护（只接受线上事故 hotfix 与 parity oracle 修正）；任何 JS 行为变更必须同步 Rust 并录制/更新 parity fixtures，防止 oracle 漂移。

## 5. 第二阶段物理迁移计划（live 切 Rust 完成后执行，本阶段不执行）

**前置条件（全部满足才启动）：** Gate 1–7 签批；真实 live canary 通过（真实买/卖/回执/余额/SIGTERM）；182 生产 live 写者切 Rust 并稳定运行；叙事 worker 退役或迁移决策落地；默认入口 Rust 已合并并稳定；`legacy-js-final-20261225` tag 已创建。

**迁移对象与引用面（`git grep` 实测，2026-12-25）：**
- `main.js`（61 处引用）、`src/run-engine.js`（27）、`src/web-server.js`（26）、`src/narrative/**`（129）、`src/news-monitor/**`（2）；`rust/` 内 14 处引用 `main.js`（多为注释/规格/测试说明）。
- 2176 个 `scripts/**`（含 103 个 `rust-parity` 录制/比对工具）、498 个 `test/**`、54 个 `plugins/**`、686 个 `strategy-loop-runs/**`、18 个 `migrations/**`、18 个 `config/**`、全部文档/台账链接。
- 182 主树 `/home/ubuntu/richer-js` 的 cron（06:30/22:30 `git pull --rebase origin main`）与运行中进程（JS live `a000d92c`、叙事 worker）仍读取这些路径；**迁移必须在维护窗、确认无 JS 引擎/worker 进程运行后进行**。

**安全步骤（建议）：**
1. 建「路径 → 引用者」清单：`git grep -l <path>`，区分运行时 require、脚本 spawn、测试、文档、Rust 测试/规格。
2. **不移动 `src/**`**：oracle recorder 与大量脚本 require 它；若要移动，先为 `src/**` 建 `legacy/js/src` 兼容层或在 `package.json`/脚本中集中改路径，并保留一个冻结副本供 parity。优先只移动**入口文件** `main.js`、`src/run-engine.js`、`src/web-server.js` 到 `legacy/js/`，原位置保留薄弃用 shim（打印「legacy JS 已归档，请用 bin/richer-cli / bin/richer-web」并 exit 2；不自动转发，防止误用）。
3. 先迁 Gate 0 已确认不迁模块（`src/narrative/**`、`src/news-monitor/**`）到 `legacy/js/`，同步更新 `package.json` 的 `narrative-engine` / `news-*` 脚本与文档引用；确认 182 无叙事 worker 运行后再合并。
4. 更新 `scripts/**` 中指向旧入口的脚本（跑批器、smoke、`clone-experiment` 提示文案等）、`test/**` 断言、`rust/` 内测试与规格路径、`plugins/strategy-loop/**` playbook/测试运行器、`docs/**` 链接；跑全量 `cargo test --workspace --offline`、Rust parity `record-*.cjs --check`、相关 JS oracle 单测。
5. 清理零引用候选（`legacy/js/d-tmp-zero-ref.txt` 588 项）：**逐个确认无外部调用、无台账/案史/回归依赖后**分批移入 `legacy/js/archive/` 或经用户裁定删除；不得批量删除。
6. 同步 182 主树：维护窗内核对 HEAD、cron pull 后确认无 JS 进程、按 runbook 重建/校验 Rust 二进制，再开启新默认入口；保留 `legacy-js-final-20261225` 回滚路径。

**风险清单：**
- **182 cron 自动 pull + 运行中进程**：合并即拉取会改运行树上的入口路径，必须先维护窗/停旧进程；未确认就移动 JS 运行时会直接打断生产 live/叙事 worker。
- **oracle 链路断裂**：`scripts/rust-parity/record-*.cjs` 与 498 个 JS 测试 import/require `src/**`；搬走 `src/**` 会让 Rust 对拍与回归全部失效（fixtures 不可重录）。
- **Agent Team / playbook 引用**：`plugins/strategy-loop/**` 与 `docs/agent-playbooks/**` 引用 `strategy-loop-runs/`、`scripts/**`、`test/**`，迁移需同步更新 playbook 与脚本默认值。
- **测试运行器**：`npm test` 依赖 `plugins/strategy-loop/scripts/test-runner.cjs` 与 496 个 `_test_*.cjs`；迁移顺序错会破坏 CI 式闸门。
- **路径写死**：`clone-experiment`/runbook/提示文案、`docs/live-acceptance-runbook.md`、`CLAUDE.md`、`README.md` 中的命令仍可能引用旧入口，需统一同步。
- **误删风险**：`migrations/`、`strategy-loop-runs/`、`config/rosters/**`、`rust/fixtures/**`、`src/web/static/**` 均有运行时/对拍/证据引用，不得按「看起来像旧物」处理。
- **live 未验收**：Rust live canary 尚未通过（B-LIVE-1/B-LIVE-2），任何提前切 live 或删 JS fallback 的行为都不可接受。

## 6. 警告（勿默认运行 legacy）

- **不要**把 `node main.js start-experiment`、`node src/run-engine.js`、`node src/web-server.js`、`npm run narrative-engine` 当默认入口；默认一律 `bin/richer-cli` / `bin/richer-web`（或 `npm start` / `npm run web`）。
- **不要**在 182 启动任何 Web 服务（JS 或 Rust）。
- **不要**在 Gate 5/7 与真实 canary 通过前切换生产 live 写者。
- **不要**移动/删除本仓库任何 JS 运行时文件或 `src/**`（本阶段红线）。
- **不要**删除任何有数据的实验行（DB 级联红线）。
- **不要**自行创建/推送 `legacy-js-final-20261225` tag（由 Lead 合并后打）。

## 7. 本目录内容

- `legacy/README.md`：本文件。
- `legacy/js/manifest.json`：分类清单（A/B/C/D 路径、角色、计数、引用检查、入口映射、tag 计划；含 `phase2Cleanup` 记录）。
- `legacy/js/d-tmp-zero-ref.txt`：D 类候选清单——`scripts/tmp-*` 中在已跟踪文本里零外部引用的 588 个路径（**历史清单，勿据此删除**；阶段二已移 584 个至 `scripts-tmp/`，4 个回流保留，见上）。
- `legacy/js/test/`：冻结旧 JS 单测归档（475 文件；`README.md` 说明运行方式）；清单 `legacy/js/test-manifest.txt`。
- `legacy/js/scripts-tmp/`：冻结零引用历史 tmp 脚本归档（584 文件；`README.md` 说明）；清单 `legacy/js/scripts-tmp-manifest.txt`。
