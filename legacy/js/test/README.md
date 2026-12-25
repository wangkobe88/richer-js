# legacy/js/test — 旧 JS 单测归档（冻结 oracle，非默认）

> 归档日期：2026-12-25（cleanup phase 2；用户指令「代码库中的日志/js测试文件，该删删，该换换」）。
> 本目录是 **冻结的 JS oracle 单测**（473 个 `_test_*.cjs` + 2 个夹具 `_fixture_*.json`，清单见 `../test-manifest.txt`）。
> **默认测试入口是 Rust**：`npm test` = `cargo test --manifest-path rust/Cargo.toml --workspace --offline`。
> 默认入口、脚本行为一律以 Rust 为准；本目录不是默认测试套件，不在 CI/Agent Team 日常路径里。

## 为什么不能直接在本目录跑

原 `test/_test_*.cjs` 位于仓库根 `test/`，大量测试使用 `path.resolve(__dirname, '..')` 作为仓库根，
并 `require('../scripts/...')`、`require('../src/...')`。移动后 `__dirname/..` 变成 `legacy/js`，
这些相对路径不再指向仓库根；**不要**为了跑旧测试去改这些归档文件（冻结 oracle）。

需要运行归档测试时：

1. **推荐：切到冻结 tag**（由 Lead 在合并并验证后创建）
   ```bash
   git worktree add /tmp/richer-legacy legacy-js-final-20261225
   cd /tmp/richer-legacy && node test/_test_<名>.cjs
   ```
2. **按需设置路径**：把归档测试临时复制/软链回仓库根 `test/`（不要提交），或改写临时副本里的
   `ROOT`/`__dirname` 相对路径后运行。
3. 零 DB 零网络测试（单测自身不联网、不连库）；同一测试的 Rust 等价覆盖见 `rust/` 与
   `docs/rust-migration/`（test-matrix / coverage gates / fixtures）。

## 仍保留在 `test/` 的少数文件

`test/` 只保留仍被当前工具 / runbook / Agent Team 直接使用的 Rust parity / 切换 / 核心防线测试与支持文件：

- Rust parity / 切换 / 跑批器：`_test_rust_parity_compare.cjs`、`_test_rust_parity_compare_backtest.cjs`、
  `_test_rust_parity_multiwindow_plan.cjs`、`_test_rust_parity_record_backtest_rows.cjs`、
  `_test_agent_team_rust_switch.cjs`、`_test_recent_scripts_rust_switch.cjs`、`_test_backtest_parallel_runner.cjs`
- Agent Team（strategy-loop）核心：`_test_strategy_loop*.cjs`（12 个）
- FA 因子红线白名单 / 热路径回归：`_test_fourmeme_fa_factors.cjs`、`_test_fa_factor_map_hot_path.cjs`
- daily 协议解析锁：`_test_daily_parse_summary.cjs`
- 已知基线失败清单（Agent Team test-runner 引用）：`test/_test_known_failures.json`
  （其中部分条目指向已归档测试，保留仅作历史基线记录）

## 归档说明

- 移动方式：`git mv`（保留历史）；零字节测试 0 个、`node --check` 语法损坏 0 个、内容完全重复 0 个
  （2026-12-25 扫描），故无「0 字节/损坏/重复」删除项。
- 历史 `/docs`、`/strategy-loop-runs`、`/docs/rust-migration` 中出现的 `test/_test_*.cjs` 路径/引用为
  当时证据链，保留原文；实际文件位置以本目录为准（或 tag）。
- 需要看旧测试内容：直接读本目录；需要跑：见上。
