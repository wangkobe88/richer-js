# 现役功能面（Active Surface）与停用模块剔除清单（M0 草稿 → Gate 0 审批）

基线 commit：`093732b3`；注册表版本：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
生成数据：`pointtype-arm-matrix.json` / `route-matrix.json` / `test-matrix.json`（由 `scripts/rust-parity/extract-matrix.cjs` 提取，可重跑）。

## 1. 在范围内（迁移 Rust）

| 域 | JS 入口/模块（代表） | 目标 crate | M0 状态 |
|---|---|---|---|
| 策略条件/腿 | `src/strategies/ConditionEvaluator.js`、`StrategyEngine.js`、`src/trading-engine/core/{sell-debounce,sell-gate-layer,factor-sell-filter,gate-layer,...}.js` | `richer-strategy` / `richer-analysis` | 骨架 |
| FA 因子 | `src/services/FourMemeFactorAggregator.js`（12.3k 行；当前 490 因子键） | `richer-fa` | 骨架 |
| 市场分析（v2 因子代） | `src/market-analysis/{point-type-router,sell-point-type-router,factor-pre-buy-check,factor-responders,cheat-*,buy-point-*,tpa-*,act-*,mm-shape,market-maker-types,stall-restart,profit-lock-exit,...}.js`；`module-registry.js` | `richer-analysis` | 骨架 |
| 回测 | `src/trading-engine/implementations/BacktestEngine.js`、`core/BacktestTickCache.js`、`backtest/BacktestWriteBuffer.js`、`block-clock.js`、`replay-yield.js`、`ExperimentStatsService.js` | `richer-backtest` | 骨架 |
| 交易引擎/执行 | `AbstractTradingEngine.js`、`FourMemeWssTradingEngine.js`、`FlapWssTradingEngine.js`、`src/trading-engine/traders/implementations/{FourMemeDirectTrader,FlapPortalTrader,PancakeSwapV2Trader}.js`、`pre-check/*`、**`src/portfolio/**`**（`AbstractTradingEngine.getLazyModules` 硬依赖 `PortfolioManager`：交易执行/现金持仓账本，Web 读 `portfolio_snapshots`） | `richer-engine`（portfolio 子模块）/`richer-web` | 骨架 |
| 采集/实时数据 | `src/collectors/{fourmeme-ankr-ws-collector,flap-ankr-ws-collector,sender-resolver,wss-event-writer,token-create-backfill,router-events,external-market-watcher}.js`、`external-market/*` | `richer-collector` | 骨架 |
| Web 后端 | `src/web-server.js`（4190 行，204 路由）+ `src/web/routes/*`（8 个 route 文件）+ `src/web/services/*`；静态/模板原样服务 | `richer-web` | 骨架 |
| 现行策略迭代 CLI | `scripts/run-backtests-parallel.cjs`、`scripts/tmp-run-backtests-serial.sh`、`scripts/cheat-detection/run.mjs`、`scripts/buy-point/*.mjs`、`scripts/golden-dog-miss/run.mjs`、`scripts/exp-cleanup.cjs`、`scripts/deploy-trading-strategy.cjs`、`scripts/build-token-profiles.cjs` 等 | `richer-cli` + 各 crate | 后续分批 |

### pointType / 判据 / 臂全量迁移（用户裁定，最高优先级）
- 全部 **29** 个 pointType（active 11 / inactive 18）、**7** 个 sellPointType、`SELL_POLICY_VALUE_DOMAIN` 全部维度、**119** 个 `GATE_ARM_CODES` 门臂（含未激活/显式激活/dormant）、**13** 个做市买入类型及专属卖腿逻辑、**490** 个 FA 因子键——全部迁移，不因当前 `active:false` 裁剪代码。
- 激活状态只是注册表/实验 config 数据；对拍必须逐类型/逐臂参数化开启测试（测试配置临时激活每个 inactive 类型/臂）。
- 8 个 policy 引用名不在当前 `GATE_ARM_CODES`（`act_low`/`arb_bot_holdings`/`fam_holding_dumping`/`fam_holding_thin`/`gap_split_shape`/`oversell_residual`/`split_buy_mid`/`wash_wallet_cluster`）：M1 spec 逐个溯源。

## 2. 默认不迁移（整块停用服务；**待 Gate 0 用户确认**）

| 模块 | 依据 | 处置 |
|---|---|---|
| 叙事分析引擎 `src/narrative/**`、C84 `narrativeTriggerCondition`/`narrativeCallCondition`/narrativePrefetch、叙事观察信号、叙事回归工具 | 用户裁定“叙事分析可不迁移”；现役全因子代策略不引用 narrative 条件 | 不迁；保留活跃/留档 condition 引用到的因子键默认值（如 `narrativeRating=null`、`narrativeCategory=null`）并纳入对拍 |
| Jev 代 v1 检测链 `src/market-analysis/llm/*`、Cheat/BuyPoint service 的 Jev 题集路径、`JevClient`、module-registry v1 | 2026-11-25 起 active pack 三模块均为 v2 因子代（Jev 退役），v1 仅回滚基线 | 不迁 Jev/LLM 代码；保留 v2 确定性计算与门层快照（`prepareGateLayer`/FP/responders） |
| gang 平台：GangWssTradingEngine/GangBawTrader/gang collector/token-create gang 分支/gang 路由 | CLAUDE.md「gang 平台已停止」全子空间否证 | 不迁；代码留 JS 仓库 |
| 默认关服务：gmgnPreBuy、gmgnWalletStats、accountHealthCheck、gmgnEntryCheck、onlineProfile worker、legacy preBuyCheck/GMGN 条件层 | `config/default.json` 全 false / 引擎接线已删 / 仅 legacy 腿引用 | 不迁；若活跃/留档条件引用其因子键，只保留默认值投影 |
| 历史一次性 `scripts/tmp-*`（未被现行 runbook/命令引用的） | 研究留档 | 不迁，留 JS 参考 |

**Gate 0 用户裁定（2026-12-24）**
- `src/news-monitor/**`：**不迁**（用户确认不需要迁移）。
- `src/portfolio/**`：**保留迁移**——M0 可达性核对：`AbstractTradingEngine.getLazyModules()` 硬 require `src/portfolio/core/PortfolioManager`，虚拟/回测/实盘持仓/现金账本与 `portfolio_snapshots` 落库依赖它（不是死代码）。
- 停用模块页面/API（叙事/新闻等路由）：可接受随服务不迁；M6 仅实现 Gate 0 现役路由子集（`route-matrix.json` 中剔除停用服务路由）。
- 停用模块剔除清单其余项（叙事分析、Jev v1、gang、默认关服务、历史 tmp 脚本）：用户确认无问题。

## 3. 可达性核对结论（M0）

- `module-registry.listModuleVersions()`：factorCheck `[v1]`，cheatCheck/actFrontGate/buyPointCheck `[v1,v2]`，pointType `[v1]`；现役策略包 `modules` 使用 v2 三键（`docs/当前最优买卖策略.md` 与策略库现行包）。
- `FA.getFactorKeys()` 当前输出 **490** 键（含过渡/历史观察键；全迁移按矩阵逐键覆盖）。
- Web 路由共 **204** 条（`route-matrix.json`），含停用服务路由，Gate 0 审定现役子集。
- 测试文件 **491** 个（490 JS 原有 + 新增 `_test_rust_parity_compare.cjs`）；初分类 `excluded-candidate` **78**（叙事/Jev/gang/关服务，待 Gate 0 审定），其余 `pending-triage` 412 条 + `parity-tool` 1 条进入覆盖矩阵由 PM/QA 细化。
- 182 工具链：`rustc/cargo 1.100.1` 已装（x86_64 Linux，`~/.cargo/bin`）；本地 macOS 同版本已装。
