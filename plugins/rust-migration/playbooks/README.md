# rust-migration Agent Playbooks（共享经验库）

对应 Agent 定义：`plugins/rust-migration/agents/rm-*.md`。每个角色一份手册，记录：职责边界、检查清单、红线、**经验记录**（每阶段追加可复用教训，去重）。

## 经验记录（M0）

- [2026-12-24 M0] 本机与 182 初始均无 Rust 工具链；已用 rustup minimal stable 1.100.1 安装（`~/.cargo/bin`，未改 PATH 全局，命令需 `source "$HOME/.cargo/env"` 或显式 PATH）。
- [2026-12-24 M0] 现役门层为 **v2 因子代**（`module-registry`：cheatCheck/actFrontGate/buyPointCheck 有 v1/v2，现役包用 v2，无 Jev）；v1 仅历史回滚，不迁，但判据/臂全量覆盖规则仍适用 v2 全部门臂（119 个）。
- [2026-12-24 M0] policy 引用但不在 `GATE_ARM_CODES` 的 8 个名字（`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster`）须逐条溯源，不得当作不存在。
- [2026-12-24 M0] `experiment_tokens` 表膨胀后 `.in(50 ids)` 统计会超 8s statement_timeout（in10 正常）——Rust PostgREST 客户端/读回工具注意分块 10。
- [2026-12-24 M0] 对拍契约两侧镜像实现（Rust `richer-core::compare` ↔ JS `scripts/rust-parity/compare.cjs`），改一边必改另一边并跑两边单测。
