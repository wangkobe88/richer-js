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
| Web 后端 | `src/web-server.js`（4190 行，204 路由）+ `src/web/routes/*`（8 个 route 文件）+ `src/web/services/*`；静态/模板原样服务；**M6 细粒度切片 W1–W8 见下表**（规格 `docs/rust-migration/specs/richer-web/web-server-core.md` rv2；W8 AVE 客户端契约 `docs/rust-migration/specs/richer-web/ave-api-client.md` rv1） | `richer-web` | 骨架 |
| 现行策略迭代 CLI | `scripts/run-backtests-parallel.cjs`、`scripts/tmp-run-backtests-serial.sh`、`scripts/cheat-detection/run.mjs`、`scripts/buy-point/*.mjs`、`scripts/golden-dog-miss/run.mjs`、`scripts/exp-cleanup.cjs`、`scripts/deploy-trading-strategy.cjs`、`scripts/build-token-profiles.cjs` 等 | `richer-cli` + 各 crate | 后续分批 |

### Web 后端 M6 细粒度切片清单（route-matrix 204 条：现役 163 / U 7 / D 1 / X 33；详见 `specs/richer-web/web-server-core.md` rv2 §1.3/§13）

| 切片 | 路由数 | 覆盖（文件/功能族） | 依赖 crate | spec 章节 |
|---|---:|---|---|---|
| **W1** 核心服务器 | 5(+中间件) | `web-server.js` 启动/配置/中间件顺序（cors/json+urlencoded 50mb/cookie/auth/static/logger/404/error）、静态与模板原样服务、`/` `/health` `/api` `/api/supabase-config` | `richer-core`、`richer-config`、`richer-supabase` | §2–§3 |
| **W2** 实验管理与数据读 | 43 | `ExperimentFactory`/`entities` + `ExperimentDataService`（排除叙事依赖方法）+ `PositionAnalysisService`(读) + `ExperimentStatsService`(调用) + `tick-kline-service`/`price-refresh-service`：10 页面 + 实验 CRUD/创建校验链/signals/trades/tokens/portfolio/stats/rejection-stats/cheat-detections/blacklists/judge/kline/refresh-prices/position-analysis；**删除端点 fail-closed（DIV-M6-001：有数据/running→409 零删；仅空实验可删）；`platform=gang` 创建 400** | `richer-core`、`richer-config`、`richer-supabase`、`richer-strategy`、`richer-analysis`、`richer-backtest` | §4 |
| **W3** 策略库 | 11 | `strategy-library.routes.js`(9) + `StrategyLibraryService` validatePack/validateLegs/validateBurstCooldown/validateExperimentPointTypes + 1 页面/挂载（建议纯校验落 `richer-strategy`；legacy PreBuy/GMGN 键集 OQ-15） | `richer-strategy`、`richer-core`、`richer-fa`、`richer-analysis`(注册表)、`richer-supabase` | §5 |
| **W4** Case 集合 | 20 | `case-collections.routes.js`(18) + `CaseCollectionService`（校验/标签/全局串行同步链/租约/水位/对账）+ 1 页面/挂载；同步执行器可被 `richer-cli` 复用（`case-sync`）；`CASE_PLATFORMS` 含 gang 仅历史只读兼容 | `richer-core`、`richer-supabase`、`richer-config` | §6 |
| **W5** 钱包/执行器/手工/持有者/交易者 | 29 | `WalletDataService`、`TokenHolderDataService`、`ExecutorService`+`executors.routes.js`(M5 §4.10.3)、`manual-trades.routes.js`(M5 §4.8.9)、`/api/live-wallets`(M5 §4.10.3)、`/api/trader/:address/analyze-position`(依赖 TPA)；4 页面 + 2 挂载 + 23 路由 | `richer-engine`、`richer-analysis`、`richer-supabase`、`richer-core`、`richer-config` | §7 |
| **W6** 图表与代币全局读 | 13 | `/api/ticks`、`/api/tokens/{holder-series,price-series,profiles}`、`token-ticks/info`、3 个 `/api/rosters/*`、`BuyPointSetService`(2)、`/api/trader/:address/trades`(OQ-5)、`gmgn-wallet-profiles`(U)；2 页面 | `richer-core`、`richer-config`、`richer-supabase`、`richer-analysis`(token_profiles) | §8 |
| **W7** 监控与运维 | 12 | `events`(GET/purge；去叙事 enrich)、`model-metrics`(2)、`api-status`（**4 provider：`[apidance, ave, gmgn, ankr]`**，OQ-17 CLOSED）、`experiment-hourly-stats.routes.js`+`ExperimentHourlyStatsService`（HR1/HR2 归 `richer-web`，契约 backtest spec；`PLATFORMS` 含 gang 仅历史只读）；4 页面 + 2 挂载 + 6 路由 | `richer-core`、`richer-config`、`richer-supabase`、`richer-web`（HR1/HR2） | §9 |
| **W8** AVE 依赖工具族 | 30 | `WalletAnalysisDataService`(9 路由+1 页面)、`/api/platform/tokens`、`/api/ave-*`(15)、`/api/wallet/query`、另 3 页面（外部 AVE HTTP 依赖；**AVE 客户端契约= `specs/richer-web/ave-api-client.md` rv1**） | `richer-core`、`richer-config`、`richer-supabase` + AVE HTTP adapter（`services::ave_client`） | §10 |

- **U 7 条已闭合处置**（OQ-2/OQ-3；spec §11.1）：保留 2 条（`/token-detail` 页面降级、`/api/gmgn-wallet-profiles` 只读）；不迁→404 共 5 条（`/api/experiment/:id/{backfill-material-id,narrative-rounds,narrative(GET/POST)}`、`/api/experiment/:id/tokens/:address/twitter`）；**D 1 条** `/api/experiment/:id/metrics` → 404；**X 33 条**（叙事 13+新闻 7+页面 5+Twitter 6+挂载 2）Gate 0 不迁，Rust 不注册 → 404 兜底。
- **删除红线**：`DELETE /api/experiment/:id` / `DELETE /api/experiments/clear-all` 在 Rust 侧 fail-closed（DIV-M6-001，Lead 批准，由 Lead 登记 `divergence.json`；有归属数据/running→409 零 DELETE，仅空实验可删）。
- **部署边界**：Web 仅本地运行（182 禁 web，记忆 `no-web-server-on-remote`）；本切片不承担引擎进程控制（`PUT /status` 仅写 DB 行；手工交易队列/锁由 M5 引擎消费；OQ-12）；Gate 0 gang 统一拒绝创建（OQ-10）与 W4/W7 历史只读兼容见 spec §1.2.1。

### pointType / 判据 / 臂全量迁移（用户裁定，最高优先级）
- 全部 **29** 个 pointType（active 11 / inactive 18）、**7** 个 sellPointType、`SELL_POLICY_VALUE_DOMAIN` 全部维度、**119** 个 `GATE_ARM_CODES` 门臂（含未激活/显式激活/dormant）、**13** 个做市买入类型及专属卖腿逻辑、**490** 个 FA 因子键——全部迁移，不因当前 `active:false` 裁剪代码。
- 激活状态只是注册表/实验 config 数据；对拍必须逐类型/逐臂参数化开启测试（测试配置临时激活每个 inactive 类型/臂）。
- 8 个 policy 引用名不在当前 `GATE_ARM_CODES`（`act_low`/`arb_bot_holdings`/`fam_holding_dumping`/`fam_holding_thin`/`gap_split_shape`/`oversell_residual`/`split_buy_mid`/`wash_wallet_cluster`）：M1 spec 逐个溯源。

## 2. 默认不迁移（整块停用服务；**待 Gate 0 用户确认**）

| 模块 | 依据 | 处置 |
|---|---|---|
| 叙事分析引擎 `src/narrative/**`、C84 `narrativeTriggerCondition`/`narrativeCallCondition`/narrativePrefetch、叙事回归工具（**不含**观察信号 `ObservationSignalService`，见下） | 用户裁定“叙事分析可不迁移”；现役全因子代策略不引用 narrative 条件 | 不迁；保留活跃/留档 condition 引用到的因子键默认值（如 `narrativeRating=null`、`narrativeCategory=null`）并纳入对拍 |
| Jev 代 v1 检测链 `src/market-analysis/llm/*`、Cheat/BuyPoint service 的 Jev 题集路径、`JevClient`、module-registry v1 | 2026-11-25 起 active pack 三模块均为 v2 因子代（Jev 退役），v1 仅回滚基线 | 不迁 Jev/LLM 代码；保留 v2 确定性计算与门层快照（`prepareGateLayer`/FP/responders） |
| gang 平台：GangWssTradingEngine/GangBawTrader/gang collector/token-create gang 分支/gang 路由 | CLAUDE.md「gang 平台已停止」全子空间否证 | 不迁；代码留 JS 仓库 |
| 默认关服务：gmgnPreBuy、gmgnWalletStats、accountHealthCheck、gmgnEntryCheck | `config/default.json` 全 false / 引擎接线已删 / 仅 legacy 腿引用 | 不迁；若活跃/留档条件引用其因子键，只保留默认值投影 |
| **OPB 在线分类服务** `src/services/OnlineProfileBuilder.js`（onlineProfile worker） | `fourmemeWs.onlineProfile.enabled` 缺省 false 且 182 当前 running 实盘配置也 false；`start/checkAndEnqueue` 首行 `if(!enabled) return`（实际零写入）；`BacktestEngine` 不嵌 OPB；不参与交易决策 | **不迁**（2026-12-24 用户确认）。保留 `token_profiles` **读取**（Web/TPA）；离线 `scripts/build-token-profiles.cjs` 属另一工具，仍在 M3 CLI 范围内 |
| **legacy preBuy / GMGN / 叙事直调条件链**：`PreBuyCheckService`、`EarlyParticipantCheckService`、`SameNameTokenService`、`StrongTraderPositionService`、`WalletClusterService`、`WalletLabelService`、`sniper-detector`、`GmgnRiskCheckService`、`GmgnWalletStatsService`、`NarrativeDirectCaller`、`SameNarrativeLeaderService`、`router-gate-state`、`preBuyCheckCondition`/`repeatBuyCheckCondition`/`gmgnCheckCondition` 评估段 | 182 当前主包 `trading-standard-v1` v185 共 22 条买腿**全部 `signalGate=true`、legacy 字段 0 条**；代码注释明确：`signalGate` 与七个旧门字段互斥（loadStrategies fail-fast）→ 下方 preBuy/叙事直调/旧版 cheat/GMGN 天然 no-op；`BacktestEngine` 无 legacy 买腿时跳过 `PreBuyCheckService.initialize` 并打日志；现役 live 配置无 `preBuyCheck` 段 | **不迁**（2026-12-24 用户确认）。⚠**例外必须迁**：`src/trading-engine/pre-check/aggregator-routers.js` 的 `AGGREGATOR_ROUTER_ADDRS`/`GMGN_ROUTER_ADDR` 被现役 FA 与 cheat 快照引用，随 `richer-fa`/`richer-analysis` 迁移 |
| 历史一次性 `scripts/tmp-*`（未被现行 runbook/命令引用的） | 研究留档 | 不迁，留 JS 参考 |

**Gate 0 用户裁定（2026-12-24）**
- `src/news-monitor/**`：**不迁**（用户确认不需要迁移）。
- **OPB 在线分类服务**与 **legacy preBuy/GMGN 条件链**：**不迁**（用户确认；现役回测/实盘均不使用，证据见上表）；只保 `aggregator-routers.js` 常量与 `token_profiles` 读取。
- `src/portfolio/**`：**保留迁移**——M0 可达性核对：`AbstractTradingEngine.getLazyModules()` 硬 require `src/portfolio/core/PortfolioManager`，虚拟/回测/实盘持仓/现金账本与 `portfolio_snapshots` 落库依赖它（不是死代码）。
- 停用模块页面/API（叙事/新闻等路由）：可接受随服务不迁；M6 仅实现 Gate 0 现役路由子集（`route-matrix.json` 中剔除停用服务路由）。
- **叙事观察信号口径更新（Lead B3 / abstract-engine spec r5）**：`ObservationSignalService`（`fourmemeWs/flapWs.observationSignals`，默认关）**在迁移范围内**，已在 `richer-engine` 的 `support/observation.rs` 实现并以 `eng-live-observation-001` + `eng-gate0-e8-observation-exception-ok` 对拍；默认缺段/`enabled:true` 未置位 → 零构造零调用零写；显式开启不 fail-fast（Gate0 E8 例外）；Backtest 零接线。本条覆盖 §2 表格旧表述“叙事观察信号不迁”。
- 停用模块剔除清单其余项（叙事分析、Jev v1、gang、默认关服务、历史 tmp 脚本）：用户确认无问题。

## 3. 可达性核对结论（M0）

- `module-registry.listModuleVersions()`：factorCheck `[v1]`，cheatCheck/actFrontGate/buyPointCheck `[v1,v2]`，pointType `[v1]`；现役策略包 `modules` 使用 v2 三键（`docs/当前最优买卖策略.md` 与策略库现行包）。
- `FA.getFactorKeys()` 当前输出 **490** 键（含过渡/历史观察键；全迁移按矩阵逐键覆盖）。
- Web 路由共 **204** 条（`route-matrix.json`），含停用服务路由，Gate 0 审定现役子集。
- 测试文件 **491** 个（490 JS 原有 + 新增 `_test_rust_parity_compare.cjs`）；初分类 `excluded-candidate` **78**（叙事/Jev/gang/关服务，待 Gate 0 审定），其余 `pending-triage` 412 条 + `parity-tool` 1 条进入覆盖矩阵由 PM/QA 细化。
- 182 工具链：`rustc/cargo 1.100.1` 已装（x86_64 Linux，`~/.cargo/bin`）；本地 macOS 同版本已装。
