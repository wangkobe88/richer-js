# Rust-first 收拢报告（第一阶段：默认入口切换 + legacy JS 归档索引）

- 日期：2026-12-25
- 角色：rm-lead / rm-pm 混合集成
- 分支 / worktree：`feat/rust-first-consolidation` / `/private/tmp/rm-rust-first`（初始 `origin/main` = `5518c2975615f6d313fc6ac189149d2872e6e723`；工作期间并行 Agent Team Rust 切换把 `origin/main` 推进到 `3b996f18fe847c59db48e5497f49f0092168fb2d`（`feat/agent-team-rust-switch`，仅改 scripts/plugins/test/docs，不碰本分支文件），已 rebase 到 `3b996f18f`；`git ls-remote origin main` 已核对一致；本任务不 push、不合 main、不创建 tag）
- 用户指令（2026-12-25）：「JS 的代码作为旧版本，也进行收拢，之后系统默认的语言是 Rust，代码库恐怕需要整理。整个系统的方方面面，都切换为 Rust（既然要切换，迟早要全部切换，那就做到位）」
- 本阶段范围：默认入口 Rust-first、文档/命令 Rust-first、`legacy/` 归档索引与清单、`richer-cli` 入口缺口修复；**不移动/不删除 JS 运行时文件**（phase 2 在 live 切 Rust 并验证后执行）。
- 约束遵守：未改 `scripts/**`、`plugins/**`、`rust/crates/richer-backtest/**`、`rust/crates/richer-engine/**`、`src/**`、`main.js`、`test/**`；未改其它 agent 的 gate/QA 报告；零 DB 写、零实验行变更、零 182 操作、零生产 live/叙事 worker 触碰、零 secret。
- 相关文档：`legacy/README.md`、`legacy/js/manifest.json`、`legacy/js/d-tmp-zero-ref.txt`、`docs/rust-migration/README.md`（末节「Rust-first 收拢」）、顶层 `README.md`、`CLAUDE.md`。

## 1. 盘点与归类（详见 `legacy/README.md` 与 `legacy/js/manifest.json`）

基线计数（`git ls-files` @ main `3b996f18f`，合计 5633 个跟踪文件；本分支新增文件不计入旧物计数）：

| 类别 | 含义 | 路径 / 计数 | 处置 |
|---|---|---|---|
| **A** | Rust 现役运行面（默认，全量迁移） | `rust/`（11 crates，1526 文件；bins：`richer-cli`/`richer`、`richer-web`、`backfill-token-creates`）；`rust/fixtures/` 783（766 小 fixtures + 17 meta）；`bin/richer-cli`、`bin/richer-web`（本分支新增） | 默认入口与运行面 |
| **B** | Rust parity / 测试 / Agent Team 仍需的 JS oracle、fixtures、recorders | `src/**` 342（同时是 C 旧运行时本体，oracle 角色）；`scripts/rust-parity/**` 103；`test/**` 498（496 个 `_test_*.cjs`）；`scripts/**`（非 tmp）1504（含 `buy-point` 438 / `cheat-detection` 316 / `narrative` 222 / `mm-gate-audit` 92 / `mm-shape-study` 49 / `sql` 26）；`config/**` 18；`docs/rust-migration/specs/**` 34；`plugins/rust-migration/**` 9；`docs/rust-migration/gates/**` 191 | 保留不删；oracle/fixtures 重录依赖 |
| **C** | 旧 JS 运行时入口（legacy，原地冻结；默认不再指向） | `main.js`（1；61 处引用）、`src/run-engine.js`（1；27）、`src/web-server.js`（1；26）、`src/narrative/**`（76；129）、`src/news-monitor/**`（9；2）、`src/trading-engine/**` 67、`src/market-analysis/**` 32、`src/collectors/**` 12、`src/portfolio/**` 4 等（引用数排除了 `docs/rust-migration/**` 与自身） | 冻结保留；Rust 默认入口见 §2；回退见 `legacy/README.md` §3–§4 |
| **D** | 历史一次性 / 未引用脚本与旧物（仅清单，不删） | `scripts/tmp-*` 672（其中 588 个在已跟踪文本中零外部引用，清单 `legacy/js/d-tmp-zero-ref.txt`；84 个仍被现行 runbook/冒烟/工具引用）；`strategy-loop-runs/` 686（被 playbooks/plugins 引用）；`migrations/` 18（被文档/脚本引用）；历史分析文档；`src/web/static/*.png`（Web 静态资源） | 仅清单；本阶段**未移动任何旧物** |

- **Gate 0 不迁模块（保留旧 JS 代码，不删）**：`src/narrative/**`（叙事分析引擎/Jev/题集/知识库、`narrativeTriggerCondition`/`narrativeCallCondition`/`narrativePrefetch`）、Jev v1 检测链、gang 平台、默认关服务（gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck）、OPB 在线分类、legacy preBuy/GMGN/叙事直调链（`aggregator-routers.js` 常量例外已迁）、`src/news-monitor/**`、历史 `scripts/tmp-*`。
- **默认 Rust 边界**：新功能/默认运行/策略迭代/工具 = Rust；JS 仅作 oracle（parity 录制/比较、旧 JS 单测）、Gate 0 未迁服务（`npm run narrative-engine`/`news-*` 等保留原命令）与故障回退（`node main.js start-experiment` 等）。**live 尚未切 Rust**（首次真实 live canary FAIL：B-LIVE-1 零触发 / B-LIVE-2 停止 ERROR；真实链上广播/回执未验证；Gate 5/7 未批），182 生产 live `a000d92c` 与叙事 worker 仍跑 JS，本阶段不改变其路径。
- **无可安全移出的旧物说明**：先 grep 核查候选——`cbwf-w2-shill-signals.png` 不在本仓库跟踪文件内；根目录仅有 6 个跟踪文件；`migrations/`、`strategy-loop-runs/`、`config/**`、`rust/fixtures/**`、`src/web/static/**` 均有活跃引用。故本阶段 `legacy/` 只落文档/索引/清单，不搬文件（符合「谨慎、不贸然删」）。

## 2. 默认入口改 Rust-first

### 2.1 `package.json` scripts

| script | 旧值 | 新值 | 说明 |
|---|---|---|---|
| `start` | `node main.js` | `bin/richer-cli` | 透传；`npm start -- start-experiment -e <id>` / `npm start -- engine -e <id>`；无参数打印 Rust CLI 用法 |
| `dev` | `node main.js --dev` | `bin/richer-cli` | Rust CLI 无独立 `--dev` 模式，参数透传 |
| `experiment` | `node main.js` | `bin/richer-cli` | 历史别名透传 |
| `web` | `node src/web-server.js` | `bin/richer-web` | 本地 Rust Web（缺省注入 `--repo-root <repo>`） |
| `cli`（新增） | — | `bin/richer-cli` | 显式 CLI 别名 |
| `engine`（新增） | — | `bin/richer-cli engine` | `npm run engine -- -e <id>` |
| `backtest`（新增） | — | `bin/richer-cli backtest` | `npm run backtest -- -e <id>` |
| `build:rust`（新增） | — | `cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli -p richer-web --bin richer-web -p richer-collector --bin backfill-token-creates` | 构建三交付二进制（与 M7 runbook §1.1 二进制清单一致） |
| `test:rust`（新增） | — | `cargo test --manifest-path rust/Cargo.toml --workspace --offline` | Rust 测试入口 |
| `narrative-engine` / `case-regression` / `narrative-sample-build` / `narrative-sample` / `news-daemon` / `news-cli` | 保持 JS | 未改 | Gate 0 不迁旧 JS 服务/工具，保留原命令 |
| `test` / `test:changed` / `sync:test-locks` | 保持 JS | 未改 | 旧 JS 测试/oracle 运行器（`plugins/strategy-loop/scripts/test-runner.cjs`），`npm test` 未破坏；文档标注 legacy |

`description` 更新为「Rust default; legacy JS runtime/oracle retained for parity and fallback」；`main`/`dependencies` 未动（JS oracle 仍可运行）。

### 2.2 `bin/richer-cli` 与 `bin/richer-web`（薄 shell 启动器，无 JS 逻辑）

- 位置：仓库 `bin/`；已设可执行位（`-rwxr-xr-x`）；`#!/bin/sh` + `set -eu`；不依赖 bash 扩展。
- 解析顺序（release 优先于 debug）：
  1. `$RICHER_CLI_BIN` / `$RICHER_WEB_BIN`（显式覆盖；非空但不存在/不可执行 → fail-loud exit 127，不静默回落）；
  2. `$CARGO_TARGET_DIR/{release,debug}/<bin>`（若设置）；
  3. `<repo>/rust/target/{release,debug}/<bin>`。
- 缺失时打印构建命令与 `RICHER_*_BIN` 用法，exit 127；**不回落 legacy JS**（错误文案指向 `legacy/README.md`）。
- `bin/richer-cli`：缺省 `RJ_ROOT="${RJ_ROOT:-<repo>}"`（显式 env 优先）后 `exec`。
- `bin/richer-web`：参数中无 `--repo-root`/`--repo-root=*` 时缺省追加 `--repo-root <repo>`（Rust 编译期默认 `CARGO_MANIFEST_DIR` 推导不适用于部署树；显式参数优先）；后 `exec`。本地 only（`richer-web` 默认 `127.0.0.1`；182 禁止）。
- 包装器实测（临时假二进制 + 真构建二进制）：
  - `CARGO_TARGET_DIR=/private/tmp/rm-bin-test bin/richer-web --host 127.0.0.1 --env-file /x/.env` → `--repo-root /private/tmp/rm-rust-first --host 127.0.0.1 --env-file /x/.env`；`--repo-root /custom` → 原样传递；
  - `bin/richer-cli status` → `RJ_ROOT=/private/tmp/rm-rust-first`；显式 `RJ_ROOT=/explicit` 生效；
  - `RICHER_CLI_BIN=/nope bin/richer-cli status` → 报错 exit 127；
  - 缺失二进制 → 清晰构建提示 + exit 127；
  - 真实构建：`CARGO_TARGET_DIR=/private/tmp/rm-rust-first-target bin/richer-cli status` 输出 `migrationStage: "M7-rust-default"`；`bin/richer-cli --help` 正常；`bin/richer-cli web --help` exit 0；`bin/richer-cli collector` 说明 + exit 2；`bin/richer-web --help` exit 0（注入 `--repo-root` 后仍正常打印用法）。

### 2.3 顶层 README / CLAUDE.md / docs/rust-migration

- `README.md`：重写为 Rust-first（默认入口表、构建/配置、legacy JS oracle/Gate0 清单与回退、目录结构、文档入口、风险提示；保留原策略文档/风险说明精神）。
- `CLAUDE.md`（仅必要更新，规则正文与台账链接保留）：
  - 顶部加「默认语言与默认入口 = Rust」说明；
  - `## 常用命令` 改为 Rust-first（`bin/richer-cli engine/run-engine/start-experiment/backtest/...`、`bin/richer-web`、全部 M3 工具 Rust 子命令、跑批器「默认 ENGINE=rust，回退 ENGINE=js」），保留原有详细参数说明；旧 JS 命令集中为「legacy JS 旧版（oracle/回退/Gate 0 不迁）」小节；保留 `npm run narrative-engine`/`case-regression`/`narrative-sample*`/`news-*` 与 `npm test` 说明；
  - `## Rust 迁移` 改为「Rust-first 默认；legacy JS 收拢见 legacy/README.md」，补 Gate 0 不迁清单、默认入口映射、live 未切 Rust 警告、冻结 tag 计划与报告链接；
  - `## 单测` 首段补 Rust 测试入口并标注 JS 单测为 legacy oracle；
  - `### 入口`、Live 段、`Web` 段默认入口说明改为 Rust-first（保留 legacy JS 对照与全部规则正文）。
- `docs/rust-migration/README.md`：末尾新增「Rust-first 收拢（2026-12-25 第一阶段）」节（不修改其它 agent 的既有 QA/Pm 章节；不触碰其它 gate/QA 报告）。
- `docs/rust-migration/gates/m7-final-runbook.md` 未改：其 §6 所列 `richer-cli` `collector`/`web` 未分派、stale `migrationStage`、`engine.rs` 注释三项已由本分支闭合，建议 Lead/PM 在下次刷新 runbook 时更新（本报告留档）。

## 3. `richer-cli` 修复（`rust/crates/richer-cli`）

### 3.1 `src/lib.rs`

- `status_json()`：
  - `migrationStage`: `"M3-real-transport-write"` → `"M7-rust-default"`（反映 Rust-default 收拢阶段；不声称 live 已切或 Gate 已批）；
  - 新增 `defaultLanguage: "rust"`、`defaultEntries: { "cli": "bin/richer-cli", "web": "bin/richer-web" }`；
  - `subcommands`：移除 `collector`（不再误导），补 `start-experiment`、`exp-cleanup-{list,archive,delete,readback}`，保留 `web`（已分派）；
  - `note`：更新为 Rust-default / JS-legacy 收拢语义（相位 1；Gate 0 不迁清单；采集内嵌 `engine`；`web` 委托同目录 `richer-web`）。
- `usage()`：
  - 标题改为 `richer 0.1.0 — richer-js Rust-first backend (legacy JS oracle retained)`；用法 `richer-cli`；
  - 移除 `collector` 子命令行与误导的「实时采集器（M4 接入）」；新增 `start-experiment`、`web [args...]` 行；`status` 描述更新；
  - 末尾新增「说明」三条：实时采集器内嵌于 `engine`（无独立 `collector`；回填用 `backfill-token-creates`）、`web` 委托同目录 `richer-web`/`RICHER_WEB_BIN` 与 `bin/richer-web` 包装、默认入口 Rust-first + JS legacy/README.md 指向。
- `web` 分派（新实现）：`--help`/`-h`/`help` → 本地打印 `WEB_USAGE` 并 exit 0（不依赖二进制）；否则 `resolve_web_bin()`（`RICHER_WEB_BIN` 非空覆盖必须为已存在文件，否则 fail-loud；否则当前可执行文件同目录 `richer-web{EXE_SUFFIX}`）→ `Command::new(bin).args(args).status()` 透传退出码（Unix 下信号退出映射 `128+sig`）；缺失 → 说明 + 构建命令 + exit 2；spawn 失败 → exit 1。**绝不回落 JS `src/web-server.js`**。
- `collector` 分派（明确说明）：打印「没有独立的 collector 子命令——实时采集器内嵌于 `richer-cli engine`；TokenCreate 历史回填用 richer-collector 的 `backfill-token-creates`」并 exit 2。
- 新增公开/内部辅助 `resolve_web_bin` / `resolve_web_bin_from`（可测纯函数）。
- 单测（`lib.rs`）：
  - `usage_lists_planned_subcommands` 更新（含 `start-experiment`/`web`、`内嵌于 engine` 说明、`legacy/README.md` 指向）；
  - 新增 `web_bin_resolution_prefers_override_and_sibling`（无 override 取 sibling、空 override 视同未设、显式 override 优先、失效 override fail-loud 不回落、无 sibling → None）；
  - 新增 `web_subcommand_dispatches_and_fails_loud`（Unix：失效 `RICHER_WEB_BIN` → exit 2；临时可执行脚本 `exit 7` → 透传 7；`web --help` → 0；`collector` → 2；测后还原 env/清理临时目录）。

### 3.2 `src/engine.rs`

- 顶部模块注释更新：
  - 标明 Rust-first 入口（`richer-cli engine`/`run-engine`/`start-experiment`；legacy JS 对应 `main.js start-experiment` + `src/run-engine.js`）；
  - 删除过期断言「production signing is fail-loud unavailable」，改为：live 接入生产 pure-Rust secp256k1 signer + trader factory（`Secp256k1WalletFactory` / `ProdTraderFactory`）；真实链上广播/回执尚未经通过的 live canary 验证（指向 `docs/rust-migration/README.md`）。
- `run-engine` 拒 live 文案：`richer engine --approve-live（或 main.js start-experiment）` → `richer-cli engine -e {id} --approve-live（legacy JS：node main.js start-experiment）`（既有测试断言子串 `live 实验不能用 run-engine 启动` 不变）。

### 3.3 测试更新

- `rust/crates/richer-cli/tests/m2_t8_cli.rs`：`cli_usage_status_and_binary_names` 更新断言：
  - usage 含 `backtest -e <id> [--force]`、`start-experiment -e <id>`、`web [args...]`、`内嵌于 engine` 说明、`legacy/README.md`；
  - `migrationStage == "M7-rust-default"`、`defaultLanguage == "rust"`、`defaultEntries.cli == "bin/richer-cli"`、`defaultEntries.web == "bin/richer-web"`；
  - `subcommands` 含 `start-experiment`/`web`，不含 `collector`；
  - `run_cli(["web", "--help"]) == 0`、`run_cli(["collector"]) == 2`（其余既有断言保留）。

## 4. legacy 收拢目录

- `legacy/README.md`：旧 JS 归档说明（含 A/B/C/D 分类总账、默认 Rust 边界与 JS 回退命令、冻结 tag 计划/回退方式、第二阶段物理迁移计划与风险、勿默认运行 legacy 警告、本目录内容）。
- `legacy/js/manifest.json`（合法 JSON）：分类 A/B/C/D 的路径/角色/计数/引用检查/子目录统计、`gate0NotMigrated`、`entryMap`（任务 → Rust 默认 → legacy JS 回退）、`frozenTag`（建议 `legacy-js-final-20261225`，`created:false`/`pushed:false`，由 Lead 合并后创建）、`rollback`、`baselineCounts`。
- `legacy/js/d-tmp-zero-ref.txt`：588 个 `scripts/tmp-*` 零外部文本引用候选（生成方式：`git ls-files 'scripts/tmp-*'`，在 `scripts/`（排除自身）、`src/`、`test/`、`plugins/`、`docs/`、`config/` 与根文件文本中做包含匹配；**仅清单，勿据此删除**）。
- **未移动/未删除任何旧物**（原因见 §1 末段）。
- **建议 tag**：`legacy-js-final-20261225`（annotated；tag message 模板见 `legacy/README.md` §4）。本分支不 `git tag`、不 push；由 Lead 合并 main 并验证后创建。

## 5. 验证与测试记录

环境：macOS arm64；Node `v23.4.0`（仅用于 JSON/包装冒烟）；`rustc/cargo 1.100.1`；`CARGO_TARGET_DIR=/private/tmp/rm-rust-first-target`（不污染仓库 target）；零 DB/零网络/零 182。

| # | 命令 | 结果 |
|---|---|---|
| 1 | `cargo test --manifest-path rust/Cargo.toml -p richer-cli --offline --lib` | **13 passed / 0 failed / 0 ignored**（含新增 `web_bin_resolution_prefers_override_and_sibling`、`web_subcommand_dispatches_and_fails_loud`、更新后的 `usage_lists_planned_subcommands`） |
| 2 | `cargo test --manifest-path rust/Cargo.toml -p richer-cli --offline --test m2_t8_cli` | **16 passed / 0 failed / 0 ignored**（`cli_usage_status_and_binary_names` 更新后通过） |
| 3 | `RUSTFLAGS="-D warnings" cargo test ... -p richer-cli --offline --lib --test m2_t8_cli` | exit 0；**29 passed / 0 failed**；0 warning |
| 4 | `RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml -p richer-cli --offline`（临时复制未跟踪 `config/strategy-packs/trading-standard-v1.json` 供既有 `tools_cli7::strategy_cli_js_oracle_parity`，测后 `rm -rf` 清理） | **33 result lines / 300 passed / 0 failed / 0 ignored**；`CARGO_RC=0`；0 FAILED；测后 `git status` 无 `config/strategy-packs` 残留 |
| 5 | `cargo build --offline -p richer-cli --bin richer-cli -p richer-web --bin richer-web` + 真实二进制冒烟 | `bin/richer-cli status` 输出 `M7-rust-default`/`defaultLanguage: rust`/`defaultEntries`；`bin/richer-cli --help`、`bin/richer-cli web --help`（0）、`bin/richer-cli collector`（2 + 说明）、`bin/richer-web --help`（0）均符合预期 |
| 6 | 包装器假二进制冒烟（临时 `/private/tmp/rm-bin-test`，已清理） | 解析顺序、`--repo-root` 缺省注入与显式优先、`RJ_ROOT` 缺省/显式优先、失效 `RICHER_CLI_BIN` exit 127、缺失二进制构建提示 exit 127 全部符合预期 |
| 7 | `node -e "JSON.parse(package.json, legacy/js/manifest.json)"`；`sh -n bin/richer-cli bin/richer-web` | JSON OK；shell 语法 OK |
| 8 | `git diff --check` | OK（无空白错误） |
| 9 | 旧 JS 单测（`node test/_test_http_keepalive.cjs`） | **环境前提失败**：本 worktree 无 `node_modules`（缺 `undici` 等），与本次改动无关；本分支未改任何 JS 源码，仅改 `package.json` 脚本；`package.json` 已用 `JSON.parse` 校验且 `dependencies` 键未动 |
| 10 | 既有 `tools_cli7` 未跟踪 fixture 记录 | `tools_cli7::strategy_cli_js_oracle_parity` 依赖未跟踪 `config/strategy-packs/trading-standard-v1.json`（既有问题，非本次引入）；按 runbook 方式临时提供后全量通过，测后清理，未提交 |

未执行（范围外/前置未满足）：真实 live canary、182 部署/重启、Rust web 连接真实 Supabase/AVE/GMGN、实时引擎 shadow、全量 JS 测试（无 node_modules，且未改 JS）。

## 6. 分支与提交

- 分支：`feat/rust-first-consolidation`（基于 `origin/main` `3b996f18f`；初始基线 `5518c2975`；rebase 后 `git diff --name-only 5518c2975..3b996f18f -- rust/` 为空、`richer-cli` 源码零差异，§5 的 Rust 测试结论继续有效；不 push、不合 main、不打 tag）。
- 提交信息：`chore(rust-first): Rust default entry, legacy JS index, richer-cli web/collector dispatch`（带 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；具体 commit hash 见分支 HEAD）。
- 改动文件：
  - 修改：`package.json`、`README.md`、`CLAUDE.md`、`rust/crates/richer-cli/src/lib.rs`、`rust/crates/richer-cli/src/engine.rs`、`rust/crates/richer-cli/tests/m2_t8_cli.rs`、`docs/rust-migration/README.md`
  - 新增：`bin/richer-cli`（+x）、`bin/richer-web`（+x）、`legacy/README.md`、`legacy/js/manifest.json`、`legacy/js/d-tmp-zero-ref.txt`、`docs/rust-migration/gates/rust-first-consolidation-report.md`
- 未改：`scripts/**`、`plugins/**`、`rust/crates/richer-backtest/**`、`rust/crates/richer-engine/**`、`src/**`、`main.js`、`test/**`、其它 gate/QA 报告、`config/**`（临时 pack 快照已清理）。

## 7. 第二阶段物理迁移清单（live 切 Rust 完成后执行，本阶段不执行）

**前置条件**：Gate 1–7 签批；Rust 真实 live canary 通过（真实买/卖/回执/余额差/SIGTERM）；182 live 写者切 Rust 并稳定；叙事 worker 退役/迁移决策落地；`legacy-js-final-20261225` tag 已创建；维护窗确认无 JS 引擎/worker 进程。

**引用面（`git grep` 实测 @ main `5518c2975`，新基线 `3b996f18f` 仅增 2 个 scripts/lib + 1 个 test，结论不变）**：
- 旧入口：`main.js` 61 处、`src/run-engine.js` 27 处、`src/web-server.js` 26 处、`src/narrative` 129 处、`src/news-monitor` 2 处（不含 `docs/rust-migration/**` 与自身）；`rust/` 中 14 处引用 `main.js`（注释/规格/测试说明）。
- 资产：2176 `scripts/**`（含 103 `rust-parity` 录制/比较器）、498 `test/**`、54 `plugins/**`、686 `strategy-loop-runs/**`、18 `migrations/**`、18 `config/**`、309 `docs/**`、783 `rust/fixtures/**`。
- 182 主树 `/home/ubuntu/richer-js` 的 cron（06:30/22:30 `git pull --rebase origin main`）与运行中 JS live `a000d92c` + 叙事 worker 直接依赖这些路径。

**安全步骤**：
1. 生成「路径 → 引用者」清单（`git grep -l <path>`），区分运行时 require/spawn、oracle 录制器、测试、文档、Rust 测试/规格。
2. **保留 `src/**`**：在 oracle/parity recorder 与 496 个 JS 单测退役前不移动 `src/**`；优先只迁入口文件 `main.js`、`src/run-engine.js`、`src/web-server.js` 到 `legacy/js/`，原位留薄弃用 shim（打印弃用提示并 exit 2，不自动转发，防止误用）。
3. 先迁 Gate 0 不迁模块（`src/narrative/**`、`src/news-monitor/**`）至 `legacy/js/`，同步 `package.json` 的 `narrative-engine`/`news-*` 与文档/playbook 引用；仅在确认 182 无叙事 worker 后合并。
4. 同步更新 `scripts/**`（跑批器、smokes、`clone-experiment` 提示文案）、`test/**` 断言、`rust/**` 测试/规格路径、`plugins/strategy-loop/**` playbook/脚本、`docs/**` 链接；跑全量 `cargo test --workspace --offline`、`RUSTFLAGS="-D warnings"`、parity `record-*.cjs --check` 与相关 JS oracle 单测。
5. `legacy/js/d-tmp-zero-ref.txt` 588 项逐一确认无外部调用/台账依赖后，经用户裁定分批移入 `legacy/js/archive/` 或删除；禁止批量删除（84 个仍被引用的 tmp 脚本不可按名清理）。
6. 182 维护窗内执行：核对 HEAD、停旧 JS 进程、cron pull/验证、按 runbook 重建/校验 Rust 三二进制、切换默认入口；保留 `legacy-js-final-20261225` 回滚路径。

**风险**：
- 182 cron 自动 pull + 运行中 JS 进程：合并即改运行树路径，未停旧进程就移动运行时会打断生产 live/叙事 worker。
- oracle 断裂：`scripts/rust-parity/**` 与 498 个 JS 测试 require `src/**`/`scripts/**`；搬走 `src/**` 会使对拍与 fixtures 重录失效。
- Agent Team/playbook：`plugins/strategy-loop/**` 与 `docs/agent-playbooks/**` 引用 `strategy-loop-runs/`、`scripts/**`、`test/**`，需同步更新。
- 测试运行器（`npm test` → `plugins/strategy-loop/scripts/test-runner.cjs`）与 496 个 `_test_*.cjs` 的迁移顺序。
- 文档/脚本/提示文案中的写死路径（`docs/live-acceptance-runbook.md`、`CLAUDE.md`、`README.md`、clone 提示等）。
- 误删风险：`migrations/`、`strategy-loop-runs/`、`config/rosters/**`、`rust/fixtures/**`、`src/web/static/**` 均有引用。
- live 未验收：Rust live canary 尚未通过（B-LIVE-1/B-LIVE-2）；任何提前切 live 或删 JS 回退都不可接受。

## 8. 残余与后续建议

1. **Rust live 切换仍被阻断**：B-LIVE-1（实时链路零触发）调查中、B-LIVE-2 修复在途（`fix/m5-live-buy-trigger`）；需在虚拟 shadow 复现验证 → QA → 维护窗 canary（真实买卖闭环/回执/余额差/DB 行/SIGTERM）通过后再谈 live 切 Rust 与第二阶段物理迁移。
2. **跑批器 ENGINE 接线（已由最新 main 合入）**：`origin/main` `3b996f18f`（`feat/agent-team-rust-switch`，本分支 rebase 已包含）已把 `scripts/tmp-run-backtests-serial.sh` / `scripts/run-backtests-parallel.cjs` 切为默认 Rust（`ENGINE=rust` / `--engine=rust`，回退 `ENGINE=js` / `--engine=js`；`RICHER_CLI_BIN`→`WT/rust/target/release/richer-cli`，缺失/过期自动离线构建）；`README.md`/`CLAUDE.md` 已按此同步。
3. **`richer-web` 真实数据未验证**：真实 Supabase/AVE/GMGN/apidance 与真实数据集 signals DOM 三支脚本仍未做；当前默认入口指向的 `bin/richer-web` 需在 M6 真实 E2E 后再视为生产可用。
4. **`richer-cli` 文档同步**：`docs/rust-migration/gates/m7-final-runbook.md` §6 的 `collector`/`web` 未分派、`migrationStage`、`engine.rs` 注释三项已由本分支闭合；建议 PM/Lead 在下次 runbook 刷新时同步，并在 M7 冻结验证重跑中重新记录 `status` 与测试计数。
5. **其它文档**：本次未改 `docs/rust-migration/README.md` 既有表行（避免与并行 PM 编辑冲突），仅在末尾追加收拢说明；PM 下一轮同步可将本报告纳入 QA/进度索引。
6. **tag**：`legacy-js-final-20261225` 仅规划未创建；合并后由 Lead 打 tag。