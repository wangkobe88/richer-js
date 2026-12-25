# test/ — 默认保留的少量 Rust parity / 切换 / Agent Team 核心测试

> 2026-12-25 cleanup phase 2：495 个旧 JS 单测中 473 个（另加 2 个夹具）已 `git mv` 到
> `legacy/js/test/`（冻结 oracle，见 `legacy/js/test/README.md`）；本目录只保留仍被当前工具 / runbook /
> Agent Team 直接引用的少数测试 + 新建的近期脚本切换测试。

## 保留清单（23 个 `_test_*.cjs` + 1 个支持文件）

- Rust parity / 切换 / 跑批器（7）
  - `_test_rust_parity_compare.cjs`（`scripts/rust-parity/README.md`、M2 runbook、M7 checklist）
  - `_test_rust_parity_compare_backtest.cjs`（同上）
  - `_test_rust_parity_multiwindow_plan.cjs`（M2 multi-window runbook）
  - `_test_rust_parity_record_backtest_rows.cjs`（`docs/rust-migration/README.md`、M7 checklist）
  - `_test_agent_team_rust_switch.cjs`（上一轮 Agent Team Rust 切换测试）
  - `_test_recent_scripts_rust_switch.cjs`（本轮近期/runbook 脚本切换测试，零依赖）
  - `_test_backtest_parallel_runner.cjs`（跑批器 Python/JS runner 契约）
- Agent Team（strategy-loop）核心（12）：`_test_strategy_loop*.cjs`
  （playbook / test-runner / ab-cycle / gate-review 等直接引用或运行）
- FA 因子红线（2）：`_test_fourmeme_fa_factors.cjs`（`ADDED_KEYS` 白名单，Agent Team 规则直接引用）、
  `_test_fa_factor_map_hot_path.cjs`（因子表字面量禁对象展开回归锁）
- daily 协议解析锁（1）：`_test_daily_parse_summary.cjs`
- 支持文件：`_test_known_failures.json`（Agent Team test-runner 已知基线清单；部分条目指向已归档测试）

## 运行

```bash
npm test          # Rust 默认：cargo test --manifest-path rust/Cargo.toml --workspace --offline
npm run test:js-legacy   # 显式 legacy JS 测试运行器（见 plugins/strategy-loop/scripts/test-runner.cjs --legacy）
node test/_test_agent_team_rust_switch.cjs
node test/_test_recent_scripts_rust_switch.cjs
```

旧 JS 单测已冻结归档在 `legacy/js/test/`（相对路径不再指向仓库根，运行方式见该目录 README：切
`legacy-js-final-20261225` tag 或临时恢复路径）。本目录测试均为零 DB 零网络；需要外部 npm 包的单测
（如 `_test_backtest_parallel_runner.cjs` 需要 `uuid`）在无 `node_modules` 环境需配置 `NODE_PATH`。
