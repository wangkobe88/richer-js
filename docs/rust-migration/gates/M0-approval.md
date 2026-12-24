# Gate 0 审批记录（用户）

日期：2026-12-24
前置报告：`docs/rust-migration/gates/M0-report.md`

## 用户裁定

1. **批准进入 M1**（ConditionEvaluator / 核心纯模块 / 全量 FA 因子，按团队流程执行）。
2. **停用模块剔除清单通过**：叙事分析、Jev v1 检测链、gang 平台、默认关服务（GMGN 观测/账号健康/OPB/legacy preBuy）、历史一次性 `scripts/tmp-*` 不迁（仅保留字段默认值对拍）。
3. `news-monitor`：**不需要迁移**。
   `portfolio`：用户不清楚现役引擎是否需要 → **M0 核查结论：需要迁移**——`src/trading-engine/core/AbstractTradingEngine.js` 的 `getLazyModules()` 硬 require `src/portfolio/core/PortfolioManager`，交易执行（`executeTrade`）、现金/持仓/卡账本与 `portfolio_snapshots` 落库、Web `/api/experiment/:id/portfolio` 都依赖它；不是死代码。已写入 `active-surface.md` 与 `ledger.json`（module `engine.portfolio`，M5/M2）。
4. 停用服务对应 Web 页面/API 随服务不迁：**可接受**；M6 只实现现役路由子集。

## M0 审批时保留关注点

- 8 个 policy 引用臂名不在 `GATE_ARM_CODES`（`act_low`/`arb_bot_holdings`/`fam_holding_dumping`/`fam_holding_thin`/`gap_split_shape`/`oversell_residual`/`split_buy_mid`/`wash_wallet_cluster`）→ M1 spec 逐条溯源并留档。
- 语义基线 tag `rust-migration-base-20261224` 冻结；后续 JS 语义变更登记 `divergence.json`。
- 182 磁盘 87%（约 23G 可用）——Rust 构建产物不留存大体积 target；大 fixture 需规划。
