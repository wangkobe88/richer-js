# Rust cleanup phase 2 — 近期脚本切 Rust + JS 测试/tmp/日志收拢 · 交付报告

- **执行人**：rm-integration-dev / rm-pm
- **日期**：2026-12-25
- **用户追加指令**：「脚本之类的，反正也得换，也可以切换为 Rust，只搞近期使用过的脚本即可。代码库中的日志/js测试文件，该删删，该换换。」
- **基线**：`origin/main = 5285e9e61ec9719200fabbe19c2eeeed30e15c65`（fetch origin main 后确认，最新 main 之后单开分支）
- **分支 / worktree**：`chore/rust-cleanup-phase2` @ `/private/tmp/rm-cleanup2`（基于 `5285e9e61`；**未改 main、未 push、未合 main**）
- **边界（严格遵守）**：未改 `rust/crates/richer-engine|richer-collector|richer-cli` 等任何 Rust crate 源码；未触碰 182 主树/DB/实验行/生产 live `a000d92c`；未删任何 QA 原文/有数据实验；未碰 Desktop 损坏目录；未本地跑重查询/实验。仅改 JS 脚本 wrapper、strategy-pack 快照、测试归档、日志、文档与 package.json。

## 0. 结论摘要

- **任务 A（近期脚本默认 Rust）**：15 个近期/runbook 实际使用脚本接入 `scripts/lib/richer-tool-dispatch.cjs`，默认转调 `richer-cli`；保留 `--engine=js` / `RICHER_TOOL_ENGINE=js` 回退 JS，显式 Rust 未覆盖 fail-loud exit 2，二进制缺失/构建失败 fail-loud（不静默回落 JS）。新增 `config/strategy-packs/trading-standard-v1.json`（Rust `strategy deploy` 输入；与 JS `PACK_DEFINITION` 字节一致；本次生成 buy 22 / sell 40 腿），修复既有 clean worktree 缺快照导致 `tools_cli7` 失败的问题。**上一轮已切换的 13 个 wrapper/跑批器保持不变。**
- **任务 B（代码库整理）**：
  - `test/`：495 个旧 `_test_*.cjs` 中 **473 个 + 2 个夹具** `git mv` 至 `legacy/js/test/`（冻结 oracle；README+manifest）；`test/` 仅保留 **23 个**（含新增 `_test_recent_scripts_rust_switch.cjs`；Rust parity/切换/跑批器 + strategy-loop 核心 + FA 白名单/热路径 + daily 解析）+ `_test_known_failures.json` + `test/README.md`。0 字节 / 语法损坏 / 内容重复测试均为 **0**（`node --check` 全过、md5 查重无重复），无删除项。`npm test` 默认为 Rust（cargo workspace test），新增 `test:js-legacy`，移除 `test:changed` / `sync:test-locks`。
  - `scripts/tmp-*`：588 零引用候选中 **584 个** `git mv` 至 `legacy/js/scripts-tmp/`（清单+README）；重新 grep 后仍被保留文件/`strategy-loop-runs/` 引用的 **4 个**保留在 `scripts/`（`tmp-sell-arrival-timeline.cjs`、`tmp-a79e-cross.cjs`、`tmp-t313-pack.cjs`、`tmp-t313-run-one.sh`）；`scripts/tmp-*` 剩 88 个（84 原非零引用 + 4 回流）。
  - 日志：本地 `/Users/nobody1/Codes/richer-js/logs/experiment-web-server-2026-12-25.log`（94B 旧日志）已删；保留 `logs/web-server-rust-20261225.log`（当前服务）；tracked `*.log` = 0；`.gitignore` 已覆盖 `logs/` 与 `*.log`；未触碰 182 生产日志。
- **验证**：新增测试 117 断言全过；既有 Rust 切换/parity 测试全过；`cargo test -p richer-cli --offline --lib` 13 passed；`cargo test -p richer-cli --offline --test tools_cli7` 2 passed（含快照）；本地 debug 二进制 CLI 冒烟通过；`git diff --check` 干净；无 secret。
- **残余**：无等价 Rust CLI 的只读/分析脚本留 JS（见 §1.3）；归档旧测试在归档目录不能直接跑（需 tag/恢复路径）；5 个保留的 strategy_loop 测试存在既有版本号漂移（0.2.24 vs 0.2.23，非本轮引入）；17 个 0 字节 QA 文件未删（待用户裁定，见 §4）。

## 1. 任务 A：近期脚本 → Rust 默认

### 1.1 本轮新切换（15 个 wrapper，全部默认 Rust / 保留 JS escape）

统一模式与上一轮一致：入口最顶部 `if (require.main === module)` 内调 `runToolDispatch`，参数原样映射；`--engine=js` / `RICHER_TOOL_ENGINE=js` 走原 JS（原实现完整保留）；`--engine` 从 argv 剥离；二进制解析/自动离线构建/HEAD+sha256 审计复用 helper；`RJ_ROOT=WT`、cwd=WT；子进程 stdout/stderr/退出码透传。

| 脚本 | Rust subcommand / 参数映射 | 说明 |
|---|---|---|
| `scripts/clone-experiment.cjs` | `richer-cli clone-experiment <args>` | 全参数透传（`--src/--name/--desc/--dry/--pack/--mode live\|virtual/--executor/--reuse-wallet/--point-types/--point-type-quota/--sell-point-types/--sell-policy/--reserve-native/--slippage/--max-gas/--max-position-tokens/--per-card-bnb/--gmgn-prebuy`）；`--no-gates` 同 fail-fast；`require.main` 守卫 + 导出契约保留 |
| `scripts/backtest-token-case.cjs` | `richer-cli backtest-token-case <args>` | create（缺省 dry/`--commit`）/ `--run` / `--report` / `--baseline` / `--timeout-min` 等全支持；注：Rust `--run` 仍 spawn `node src/run-engine.js`（Rust 侧既有实现，本轮未改 Rust crate） |
| `scripts/sync-case-collection.cjs` | `richer-cli case-sync <args>` | `--list` / `--collection` / `--token`；退出码 0/1/2 契约同 JS |
| `scripts/deploy-trading-strategy.cjs` | `richer-cli strategy deploy <args>` | 读 `config/strategy-packs/trading-standard-v1.json`（本次已入库；也支持 `--pack-file`）；快照缺失默认回落 JS（stderr 明示原因），显式 rust 时 fail-loud；`--commit` 写库走 Rust |
| `scripts/deploy-factor-generation-pack.cjs` | `richer-cli strategy derive-pack <args>` | `--src/--name/--only/--to/--commit/--help` 全支持 |
| `scripts/migrate-sell-debounce-legs.cjs` | `richer-cli strategy migrate-debounce <args>` | `--name`(可多次)/`--exclude/--debounce-ms/--min-ticks/--max-wait-ms/--include-main/--commit/--help` 全支持 |
| `scripts/exp-cleanup.cjs` | `richer-cli exp-cleanup <args>` | 缺省 dry-run / `--commit` 写库；`--before/--match/--keep/--archive-dir/--concurrency/--http-concurrency/--batch/--derived-concurrency/--skip-derived/--list/--help` 全支持；写库路径默认 Rust 但 fail-loud（`RICHER_TOOL_ENGINE=js`/`--engine=js` 回退 JS；Rust 探针 fail-closed DIV-M3-TOOLS-004、确定性顺序 DIV-M3-TOOLS-005 已 accepted-lead） |
| `scripts/exp-cleanup-list.cjs` | `richer-cli exp-cleanup-list <args>` | 旧四步 CLI：`--match/--keep/--out` |
| `scripts/exp-cleanup-archive.cjs` | `richer-cli exp-cleanup-archive <list> <dir>` | 旧四步 CLI：位置参数 |
| `scripts/exp-cleanup-delete.cjs` | `richer-cli exp-cleanup-delete <list> <dir>` | 旧四步 CLI：位置参数；退出码 9/4/0 同 JS |
| `scripts/exp-cleanup-readback.cjs` | `richer-cli exp-cleanup-readback <list> [--out <json>]` | 旧四步 CLI；退出码 3/0 同 JS |
| `scripts/tmp-mm-set-window.cjs` | `richer-cli exp-window <id> <startISO> <endISO> <name> [desc]` | 等价窗口改写（写库前断言/回读逐键一致）；退出码 9/1/0 同 JS |
| `scripts/build-sybil-clusters.cjs` | `richer-cli build-sybil-clusters <args>` | daily step5 实际调用（`--commit` 写 `config/rosters/sybil-clusters.json`）；Rust CLI 已由 T13 PASS |
| `scripts/build-machine-wallets-roster.cjs` | `richer-cli build-machine-wallets-roster <args>` | `--write/--version/--date` 等支持；dry 默认 |
| `scripts/scan-copy-trade-clusters.cjs` | `richer-cli scan-copy-trade-clusters <args>` | daily step5 实际调用（`--days/--commit/--from-cache/--help` 等全参数已核对） |

### 1.2 快照与兼容性核实

- **策略包快照**：`node scripts/rust-parity/m3-tools-pack-snapshot.cjs` 生成 `config/strategy-packs/trading-standard-v1.json`（name=`trading-standard-v1`，buy 22 / sell 40 腿，modules `factorCheck:v1 cheatCheck:v2 actFrontGate:v2 buyPointCheck:v2 pointType:v1`）；`--check` 字节一致；新测试 D 段锁定 `definition` 深等于 JS `PACK_DEFINITION`。**将来改包（`deploy-trading-strategy.cjs`）后必须重跑该生成器**，否则 Rust `strategy deploy` 会部署旧快照（wrapper 已支持 `--pack-file`；`deploy` 快照存在时默认 Rust）。
- **参数/输出/退出码核对**：逐项对照 JS 脚本与 Rust `clone_experiment.rs` / `backtest_token_case.rs` / `case_sync.rs` / `strategy_tools.rs` / `exp_cleanup.rs` / `exp_cleanup_legacy.rs` / `exp_tools.rs` / `daily_tools.rs` / `scan_copy.rs`；已存在 `tools_cli7`（strategy tools 33 cases CLI oracle parity）本地通过；`exp-cleanup`/`case-sync`/`backtest-token-case`/`exp-window` 已有 M3 QA e2e/loopback 验证报告。
- **本地无 `node_modules` 说明**：`deploy-trading-strategy.cjs --engine=js` 本地 dry-run 因缺 `axios`（`StrategyLibraryService` 链）失败；Rust 默认路径不依赖 node_modules 正常（打印 66 行 dry 计划 exit 0）；JS 回退在 182/有依赖环境正常。新单测仅用内置模块+fake binary，不依赖缺失模块。
- **本地 debug 二进制冒烟**（`CARGO_TARGET_DIR=/private/tmp/rm-cleanup2-target cargo build -p richer-cli`；未改 Rust 源码）：
  - `deploy-trading-strategy.cjs` 默认 Rust dry run：exit 0，输出条目/内容/22 买腿/40 卖腿/去抖/`[dry]` 行；
  - `deploy-factor-generation-pack.cjs --help`、`migrate-sell-debounce-legs.cjs --help`、`exp-cleanup.cjs --help`：Rust vs JS stdout **逐字节一致**（`diff`=0）、退出码 0；stderr 仅多 `[richer-tool]` 二进制审计 3 行（预期提示）。

### 1.3 未切换 / 保留 JS 清单与原因

| 脚本 | 原因 |
|---|---|
| `scripts/tmp-sell-arrival-timeline.cjs` | 无等价 Rust CLI（只读 DB 到达时刻复盘）；且被 `strategy-loop-runs/` findings/messages 引用 → 保留 `scripts/` JS |
| `scripts/tmp-round-pnl.cjs` | 无等价 Rust CLI（`richer-backtest` 内部库函数未暴露子命令）；`plugins/strategy-loop/scripts/analyze-windows.cjs` 直接 require 其纯函数 → 保留 JS |
| `scripts/backfill-token-creates.cjs` | 等价实现是 `richer-collector` 的 `backfill-token-creates` 二进制（非 `richer-cli` 子命令；`richer-tool-dispatch.cjs` 只解析 `richer-cli`）；本轮未改 helper/二进制定位，保留 JS |
| `scripts/tmp-a79e-cross.cjs` / `scripts/tmp-t313-pack.cjs` / `scripts/tmp-t313-run-one.sh` | 虽在 588 零引用候选，但重新 grep 发现仍被 `scripts/` 保留脚本（`tmp-jg32c-shape.cjs`/`tmp-t313-patch-registry.cjs`/`tmp-t313-stage*.sh`）引用 → 留在 `scripts/`，不切 |
| `plugins/strategy-loop/scripts/{analyze-windows,analyze-sell,case-inspect,golden-block-scan,golden-shape-scan,inspect-baseline,live-status,live-supervisor}.cjs`、`scripts/tmp-check-running-backtest.cjs`、`scripts/tmp-signals-*-smoke.cjs` 等 | 直接 JS DB 查询/DOM 冒烟，无等价 Rust CLI → 保留 JS |
| 上一轮已切 13 个工具 + 2 个跑批器 | 保持不变（`golden-dog-miss`/`cheat-regression`/`scan-unknown-factors`/`gmgn-token-forensics`/`build-token-profiles`/`build-wallet-profiles`/`build-gmgn-wallet-profiles`/`noconv-tokens`/`exp-types`/`buy-point *`/`run-backtests-parallel`/`tmp-run-backtests-serial`） |

## 2. 任务 B：测试 / tmp 脚本 / 日志收拢

### 2.1 JS 测试收拢

- **移动**：`git mv` **473 个旧 `_test_*.cjs` + 2 个夹具**（`_fixture_famous_behavior_cases.json`、`_fixture_high_hold_sweep_tokens.json`）→ `legacy/js/test/`（共 475 文件；清单 `legacy/js/test-manifest.txt`；说明 `legacy/js/test/README.md`：冻结 oracle/非默认；因测试用 `__dirname/..` 作为仓库根，归档后相对路径不再指向仓库根，需切 `legacy-js-final-20261225` tag 或按需恢复路径）。
- **保留在 `test/`（23 个 `_test_*.cjs` + `_test_known_failures.json` + `README.md`）**：
  - Rust parity / 切换 / 跑批器（7）：`_test_rust_parity_compare.cjs`、`_test_rust_parity_compare_backtest.cjs`、`_test_rust_parity_multiwindow_plan.cjs`、`_test_rust_parity_record_backtest_rows.cjs`、`_test_agent_team_rust_switch.cjs`、`_test_recent_scripts_rust_switch.cjs`（新）、`_test_backtest_parallel_runner.cjs`
  - Agent Team 核心（12）：`_test_strategy_loop*.cjs`
  - FA 因子红线（2）：`_test_fourmeme_fa_factors.cjs`、`_test_fa_factor_map_hot_path.cjs`
  - daily 解析锁（1）：`_test_daily_parse_summary.cjs`
  - 支持文件：`_test_known_failures.json`（保留 path 兼容 docs/playbooks；其中部分条目指向已归档测试，仅历史记录）
- **0 字节 / 损坏 / 重复检查**：移动前扫描 495 文件 — 0 字节 0 个；`node --check` 语法损坏 0 个；md5 完全重复 0 个 → **无删除项**。
- **`package.json`**：
  - `test` = `cargo test --manifest-path rust/Cargo.toml --workspace --offline`（Rust 默认；与 `test:rust` 同逻辑）
  - 新增 `test:js-legacy` = `node plugins/strategy-loop/scripts/test-runner.cjs --legacy`
  - 移除 `test:changed`、`sync:test-locks`（旧 JS 工具脚本保留，需显式直接调用；不破坏旧脚本路径）
- **Agent Team 工具兼容**：
  - `plugins/strategy-loop/scripts/test-runner.cjs`：默认仍扫 `test/`（23 个）；新增 `--legacy` 扫 `legacy/js/test/`（473 个），stderr 提示相对路径限制；`directTests` 识别 `legacy/js/test/` 变更；`selection`/`known-failures` 逻辑不变。
  - `plugins/strategy-loop/scripts/sync-test-locks.cjs`：默认扫 `test/`；新增 `--legacy` 扫 `legacy/js/test/`；版本锁改写逻辑不变。
  - `scripts/rust-parity/extract-matrix.cjs`：测试映射同时扫 `test/` 与 `legacy/js/test/`（`file` 保留真实路径），避免重提取时丢归档条目。
- **文档同步（最小改动）**：`README.md`、`CLAUDE.md`、`legacy/README.md`、`legacy/js/manifest.json`（新增 `phase2Cleanup`、更新 test/tmp 计数与 policy）、`plugins/strategy-loop/README.md`、`plugins/strategy-loop/agents/loop-ab-executor.md`、`docs/agent-playbooks/loop-ab-executor.md`、`plugins/strategy-loop/skills/daily/references/runbook.md`、`test/README.md`。历史 QA/台账/测试矩阵文件中的旧 `test/_test_*.cjs` 引用保留原文（证据链，不篡改）。

### 2.2 零引用 tmp 脚本归档

- 依据 `legacy/js/d-tmp-zero-ref.txt`（588 项）+ 重新 grep（排除清单自身与 manifest）检查：
  - 4 项当前仍被引用 → **保留在 `scripts/`**：`tmp-sell-arrival-timeline.cjs`（`strategy-loop-runs/` 引用）、`tmp-a79e-cross.cjs`（`tmp-jg32c-shape.cjs` 注释）、`tmp-t313-pack.cjs` / `tmp-t313-run-one.sh`（`tmp-t313-patch-registry.cjs` / `tmp-t313-stage*.sh` 引用）。
  - **584 项** `git mv` → `legacy/js/scripts-tmp/`（保留原文件名；清单 `legacy/js/scripts-tmp-manifest.txt`；说明 `legacy/js/scripts-tmp/README.md`）。
  - 移动后再次检查保留代码（`scripts/` 非 tmp、`src/`、`plugins/`、`test/`、`config/`、`bin/`、`docs/agent-playbooks/`、m7 runbook）对 584 个 basename 的引用：**0 命中**。
  - 已知归档内部交叉引用：40 个归档脚本内部含对其他归档脚本 `scripts/tmp-*.cjs` 路径调用（原零引用清单生成时未扫 `scripts/` 目录）；归档保持冻结原文不批量改写，需运行请用 tag（README 已说明）。
- `scripts/tmp-*` 剩 **88 个**（84 原非零引用 + 4 回流）。

### 2.3 日志 / 临时产物清理

- 本地 `/Users/nobody1/Codes/richer-js/logs/`：删除 `experiment-web-server-2026-12-25.log`（94B 旧日志）；保留 `web-server-rust-20261225.log`（1956B，当前服务日志）。
- `git ls-files` 检查：tracked `*.log` / `*.out` / `*.tmp` = 0（`strategy-loop-runs/**/*.out` 为已跟踪 Agent Team 证据产物，非日志，未动）。
- `.gitignore` 已覆盖 `logs/` 与 `*.log`；worktree 内无 `logs/` 散落。
- 未触碰 182 生产日志、未删 `strategy-loop-runs/`/`migrations/`/`src/web/static/*.png` 等有引用旧物。

## 3. 新增/变更测试与验证

### 3.1 新增测试 `test/_test_recent_scripts_rust_switch.cjs`（零 DB 零网络、零 npm 依赖）

- A 段：15 个 wrapper（17 组参数用例）真实子进程 + fake `richer-cli`，断言 argv 映射 / cwd / `RJ_ROOT` / 退出码透传 / `--engine=rust` 剥离 / `RICHER_TOOL_ENGINE=js` 与 `--engine=js` 回退不 spawn / 非法 `--engine` exit 2 / 二进制缺失 fail-loud exit 1。
- B 段：`planToolDispatch` 显式 rust 未覆盖 fail-loud exit 2 / 默认回落 JS 带 reason / 默认 rust。
- C 段：require 导出契约（clone/deploy/derive/migrate/exp-cleanup/sybil）；`require.main` 守卫；源码顺序锁（`runToolDispatch` 必须先于 `dotenv`/`../src` require）；deploy 快照检查 + `--pack-file`；exp-cleanup 默认 rust 映射。
- D 段：`m3-tools-pack-snapshot.cjs --check` 字节一致；快照 `definition` 深等于 JS `PACK_DEFINITION`。
- **结果**：`全部通过：117 断言`（exit 0）。

### 3.2 本地验证结果

| 命令 | 结果 |
|---|---|
| `node test/_test_recent_scripts_rust_switch.cjs` | **117 断言全过** |
| `node test/_test_agent_team_rust_switch.cjs` | **123 断言全过** |
| `node test/_test_rust_parity_compare.cjs` | `PASS _test_rust_parity_compare` |
| `node test/_test_rust_parity_compare_backtest.cjs` | `PASS _test_rust_parity_compare_backtest (26 checks)` |
| `node test/_test_rust_parity_multiwindow_plan.cjs` | `PASS _test_rust_parity_multiwindow_plan` |
| `NODE_PATH=/private/tmp/qa-m3-b2/node_modules node test/_test_backtest_parallel_runner.cjs` | 47 断言全过 |
| 同上 `_test_rust_parity_record_backtest_rows.cjs` | PASS |
| 同上 `_test_fa_factor_map_hot_path.cjs` | 7 passed / 0 failed |
| 同上 `_test_daily_parse_summary.cjs` | ALL PASS |
| 同上 `_test_fourmeme_fa_factors.cjs` | 42 通过 / 0 失败 |
| 同上 `_test_strategy_loop_tooling.cjs`（覆盖 test-runner/sync-test-locks 改动） | all passed |
| 同上 strategy_loop 12 个保留测试 | 8 通过 / **5 既有基线失败**：`_test_strategy_loop_{ab_plan,case,gate_injury,gate_simplicity,team_bus}.cjs` 断言版本 `'0.2.24' !== '0.2.23'`（main 已 0.2.24，上轮报告已记录，非本轮改动） |
| `node plugins/strategy-loop/scripts/test-runner.cjs --list` / `--legacy --list` | default selected 23 / legacy selected 473 |
| `cargo test --manifest-path rust/Cargo.toml -p richer-cli --offline --lib` | **13 passed; 0 failed** |
| `cargo test --manifest-path rust/Cargo.toml -p richer-cli --offline --test tools_cli7` | **2 passed; 0 failed**（含 `strategy_cli_js_oracle_parity` 33 cases + 快照） |
| 本地 debug `richer-cli` 构建（`CARGO_TARGET_DIR=/private/tmp/rm-cleanup2-target cargo build -p richer-cli --bin richer-cli --offline --locked`） | 成功（15.9s，未改 Rust 源码） |
| `git diff --check` | 干净（exit 0）；`node --check` 改动的 JS 全过；`package.json` / `legacy/js/manifest.json` JSON 解析通过 |

> 环境限制：本地无 `node_modules`（只用 `/private/tmp/qa-m3-b2/node_modules` 以 `NODE_PATH` 跑依赖外部包的既有保留测试）；`npm test`（cargo workspace）本轮未全量跑（任务要求未改 Rust 可只跑 quick/lib；已跑 `richer-cli` lib + tools_cli7；全量 workspace 留给 CI/Lead）。

## 4. 残余与待裁定

1. **历史文档路径**：`docs/rust-migration/**` 历史 QA/test-matrix/台账仍记录旧 `test/_test_*.cjs` 路径（证据链原文保留）；`test/README.md` 与 `legacy/js/test/README.md` 说明现位置与运行方式。
2. **归档测试运行**：`legacy/js/test/` 因 `__dirname/..` 旧假设不能直接原地跑；需 `legacy-js-final-20261225` tag worktree（由 Lead 合并后创建）或复制/软链回 `test/`。
3. **`_test_known_failures.json`**：仍在 `test/` 兼容 docs/playbooks，但 63 项中 58 项指向已归档测试；未重新生成（旧 JS 基线）；保留测试中 5 个 strategy_loop 基线失败需后续修版本断言。
4. **deploy-trading-strategy 快照漂移风险**：`config/strategy-packs/trading-standard-v1.json` 需随 `deploy-trading-strategy.cjs` 改包重生成（新测试 D 段 + `m3-tools-pack-snapshot.cjs --check` 可检出）；若漏更新，Rust `strategy deploy` 会部署旧快照（wrapper 发现快照缺失回落 JS；存在但不一致不自动回退）。
5. **写库 Rust 默认风险**：`clone-experiment`/`exp-cleanup*`/`strategy deploy|derive-pack|migrate-debounce`/`case-sync`/`backtest-token-case` 默认 Rust 写库路径本轮未在 182 实测（沿用 M3 real-transport-write QA 与 T13 PASS 证据）；可用 `RICHER_TOOL_ENGINE=js` / `--engine=js` 立即回退 JS。`exp-cleanup` Rust 采用 fail-closed 进程探针（DIV-M3-TOOLS-004）与顺序执行（DIV-M3-TOOLS-005），行为语义与文件集已由 QA 核对一致。
6. **归档 tmp 内部路径**：40 个归档脚本内部仍调用 `scripts/tmp-*`（冻结，不批量改写）；4 个被保留脚本引用的 tmp 留在 `scripts/`。
7. **未切 JS**：见 §1.3（`tmp-sell-arrival-timeline.cjs`、`tmp-round-pnl.cjs`、`backfill-token-creates.cjs`、strategy-loop 直连 DB 分析脚本、DOM 冒烟脚本）。
8. **0 字节 QA 文件待裁（未删）**：`docs/rust-migration/gates/` 下 17 个 0 字节文件：`qa-m1-T4i-verification.md`、`qa-m3-spec-review-buy-point-analysis.md`、`qa-m5-traders-live-verification.md`、`qa-m1-spec-review-T4f.md`、`qa-m2-first-batch-verification.md`、`qa-m5-spec-review-traders-live.md`、`M0-report.md`、`qa-m1-T1-T2-verification.md`、`qa-m3-factor-checks-verification.md`、`qa-m5-engine-core-slice-verification.md`、`qa-m1-spec-review-T4c.md`、`qa-m1-T4e-verification.md`、`qa-m1-spec-review-core-leaves.md`、`qa-m6-web-server-core-spec-review.md`、`qa-m3-analysis-tools-verification.md`、`qa-m1-T4g-verification.md`、`qa-m1-T4c-verification.md`（用户本轮说日志/js 测试，不擅动 QA 原文；如裁定删除可单独提交）。
9. **主仓未提交旧物**：本地 main `/Users/nobody1/Codes/richer-js` 的既有未跟踪文件（`.claude/`、`config/strategy-packs/`、`* 2.js` 等）**未触碰**；`config/strategy-packs/trading-standard-v1.json` 在本分支已跟踪（内容由当前 JS 生成，与主仓未跟踪文件可能不同版本）。
10. **未推/未合**：分支 `chore/rust-cleanup-phase2` 保留本地提交待 Lead 审阅；未创建 `legacy-js-final-20261225` tag（按 legacy README 约定由 Lead 创建）。
