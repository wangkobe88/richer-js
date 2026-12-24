# QA 预审报告：M2 BacktestEngine（含 tick-cache / write-buffer / stats / 跑批器）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24（v1 预审；v2 复验见 §7；**r3 定向复验 PASS 见 §8，最终结论在 §8.4**）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3 -- src/trading-engine/implementations/BacktestEngine.js src/trading-engine/core/BacktestTickCache.js src/trading-engine/backtest/BacktestWriteBuffer.js src/web/services/ExperimentStatsService.js src/trading-engine/core/token-create-meta.js src/trading-engine/core/block-clock.js src/trading-engine/core/replay-yield.js scripts/run-backtests-parallel.cjs scripts/lib/backtest-parallel-plan.cjs scripts/tmp-run-backtests-serial.sh scripts/tmp-check-running-backtest.cjs` 为空
- 当前工作区 HEAD：v1 审阅时 `0bb86e1d`；v2 复验时 `cc785897`；r3 复验时 `87d2bc7a`（被审 JS 文件相对 `093732b3` 仍未变）
- 审阅对象：
  - `docs/rust-migration/specs/richer-backtest/backtest-engine.md`（v1 1420 行 → v2 1577 行 → **r3 1592 行，sha256 `432d50769d462a35e922bff43cdb056e390dc250d60cc822c35bbeb7c6592e07`**，commit `87d2bc7a`，下称 **spec-A**）
  - `docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md`（v1 1412 行 → v2 1623 行 → **v2.1 1635 行，sha256 `663febc26694811986d71ff23180308183c043e73ea72188c98c44534b98b0ad`**，commit `f6f7ce05`，下称 **spec-B**）
  - 上游参照：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`、`plugins/rust-migration/agents/rm-qa.md`
- 方法：逐节对照 JS 源码与基类；独立运行零 DB Node 探针；重放 52 个相关 `_test_*.cjs`；对照 Lead 先行裁定（停用服务 fail-fast、确定性 Clock/IdGenerator 对拍、quirk 逐位复刻/divergence、M2 与 M3/M5 依赖与最终 Gate 端到端）。只写本报告，不改 spec/代码，不 commit。

## 结论摘要

> **最新最终结论（r3 定向复验，§8.4）**：**spec-A PASS** —— §7 的 4 项阻断（R1–R4）与 4 项非阻断残留（R5/R6/R8；R7 spec-B hash 样例）均已闭合，无剩余阻断；spec-B v2.1 同步修正 hash 样例。§7.4 为 **v2 当时**的 FAIL 记录，保留作过程；下表为 v1 当时结论。

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| **spec-A（BacktestEngine）** | **NEEDS-FIX** | 主体语义、装载/主循环/买卖路径/账本/写缓冲/统计/跑批器协议与 JS 核对高度一致（多数数值例与哈希实测可复现）；但 **Lead 三项先行裁定均未在 spec 中写死**（停用服务 fail-fast 仍为 OPEN-QUESTION 且推荐保留 GMGN 纯适配/T3·T5 仍排迁移）；**确定性 Clock/IdGenerator 与规范化对拍仍为 OQ**；**输出行/metadata 存在多处事实错误**（买入 trade metadata 漏 `factors`、failed 终态 `stopped_at`、`holding.averagePurchasePrice` 陷阱、snapshot metadata 示例错误）；**录制输入清单漏 `ExperimentStatsService.getTrades` 读**；**回放失败退出码表述与 main.js 不符**；**M2-T1..T9 切片与停用链/旧单测的冲突未收口**。 |
| **spec-B（tick-cache / write-buffer / stats / runner）** | **NEEDS-FIX（轻度）** | TickCache/WriteBuffer/Stats/Runner 主体逐行核对准确（真实缓存样本 sha256、空/样例 meta、PM 费用/余额、FIFO 统计、runner done/summary 协议均实测一致）；但 hash 示例的 ms 与 scope 日期自相矛盾；`stats` 读取输入与确定性规范化未闭环；与 spec-A 共用的确定性/停用服务裁定需同步修订。 |

> **实测要点**：所有被引用的 JS 单测基线结果与 spec §1.3 一致（22/24 回测测试 rc=0；`_test_backtest_keyset_paging` 与 `_test_backtest_token_filter` 为已登记的基线陈旧红；机制类除 `_test_entry_premise` I1 外全绿）；真实缓存样本 sha256、sidecar hash、PM 手续费/余额边界/FIFO 统计、`memPullTicksFromIndex`/`_calculateBuyAmount`/`_stopLossHit`/`_evaluatePermanentBlock` 数值例均可复现。**Blocking 集中在「裁定未固化 + 确定性注入/录制缺口 + 若干输出行事实错误 + 切片范围」**，不是主体公式误抄。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 基线与环境

- 目标文件 `git diff --stat 093732b3` 为空；行数：`BacktestEngine.js` 4835、`BacktestTickCache.js` 613、`BacktestWriteBuffer.js` 512、`ExperimentStatsService.js` 226、`token-create-meta.js` 54（与 spec-A §1.1 / spec-B §1.1 一致）。
- 方法行号核对：`BacktestEngine.js` 全量方法名与 spec-A §1.1 表（237/325/334/342/…/4814）逐项一致；模块导出 8 件（`BacktestEngine, compareByChainOrder, filterTokenMetaByAddresses, filterTickRowsByTokenSet, buildWindowCacheScopeKey, buildCaseCacheScopeKey, memPullTicksFromIndex, ensureTicksBlockTime`）一致。
- 注册表：`PT333 / FP183 / SPT8`；`POINT_TYPES=29`（active 11 / inactive 18）、`SELL_POINT_TYPES=7`、`FA.getFactorKeys()=490`、`gateArms=119`、`marketMakerBuyTypes=13`，与 spec-A §6.3/§11.3 及 `pointtype-arm-matrix.json` 一致。
- `buildWindowCacheScopeKey`/`buildCaseCacheScopeKey`/sidecar 文件名实测：spec-A 的两个样例 `token-meta-40a92bee9873d54f.json`、`graduation-395efc8e911dae5c.json` 精确复现；真实样本 `data/tick-cache/backtest/case-b052ea7e-.../flap.jsonl.gz` sha256=`c5c915e1…1276`、meta sha256=`eb40b3f9…d90a`、解压 16,264,477 字节 / 26,992 行，与 spec-B §2.2.1 一致。

### 0.2 相关 JS 单测重放（perl alarm 60，本机 Node v23.4.0）

- 回测直接单测 24 个：`_test_backtest_tick_cache`(83)、`_test_backtest_load_fast`(42)、`_test_backtest_write_buffer_async`(50)、`_test_backtest_block_clock`(76)、`_test_backtest_case_channel`(36)、`_test_backtest_chain_order`(14)、`_test_backtest_dust_tick_gate`(36)、`_test_backtest_fa_prune`(55)、`_test_backtest_load_pool`(28)、`_test_backtest_mem_pullticks`(11)、`_test_backtest_narrative_gate`(12)、`_test_backtest_parallel_runner`(42)、`_test_backtest_perf_probe`(39)、`_test_backtest_platform_parallel`(21)、`_test_backtest_preload_overlap`(60)、`_test_backtest_quote_token_passthrough`(9)、`_test_backtest_skip_normal_signal`(15)、`_test_backtest_tick_build_skip`(39)、`_test_backtest_tpa_tick_time`(12)、`_test_backtest_trigger_factor_subset`(18)、`_test_backtest_trigger_leg`(12)、`_test_backtest_window_token_universe`(43) 全部 rc=0；**基线红 2 个**：`_test_backtest_keyset_paging`（`this._fetchHeadTickId is not a function`，stub 形状陈旧）、`_test_backtest_token_filter`（D7 导出 regex 仍要求 5 件，实际 8 件）——与 spec-A §1.3 一致。
- 机制/边界相关 28 个：`_test_stop_loss_rules`(69)、`_test_sell_block_cooldown`(61)、`_test_permanent_block_cache`(25)、`_test_buy_phase_routing`(31)、`_test_early_replay_index`(13)、`_test_first_block_exit`(30)、`_test_mm_no_buy_exit`(27)、`_test_early_slam_exit`(20)、`_test_post_fill_wash_exit`(32)、`_test_post_fill_rt_wave_exit`(33)、`_test_burst_cooldown_exit`(28)、`_test_t412_sell_switch`(12)、`_test_fp_retry_gate`、`_test_sell_debounce_leg_config`(282)、`_test_sell_debounce_mechanisms`、`_test_signal_gate_engine`(143)、`_test_buy_signal_throttle`(47)、`_test_tick_debouncer`(17/17)、`_test_card_position_mechanisms`、`_test_act_front_gate`、`_test_experiment_stats_fifo`(13)、`_test_round_pnl`(19)、`_test_token_returns_fifo`(18)、`_test_experiment_hourly_stats`、`_test_fa_backtest_speedups`(7)、`_test_replay_yield`(36)、`_test_holdings_replay_precision`(26) 均 rc=0；**基线红 1 个**：`_test_entry_premise`（I1 `factorCheckArmActivate` 臂清单差，主包锁过期）——与 spec-A §1.3 一致。

### 0.3 独立 Node 探针（零 DB）

| 探针 | 实测 | 对照 spec |
|---|---|---|
| `filterTokenMetaByAddresses`（`0xaaa/0xbbb/0xCCC/0xddd` + `0xDDD,0xaaa,0xzzz,0xY`） | `{before:4,kept:2,removed:2,missing:['0xy','0xzzz']}`，剩余 `['0xaaa','0xddd']` | spec-A §3.1.e / §8.1 一致 |
| `compareByChainOrder` `{block_number:null}` vs `1`；`'100','2'` vs `100,10` | `-1`；`-8` | 一致 |
| `memPullTicksFromIndex` 5000/3500/3100、vt 三值、缺 `block_time` | 3300/3000/true、2001/2001/false、3100/3000/true；vt 例用 `timestamp` 字段得 `[1]/[1]/[1,2,3]`；缺 `block_time` 排除为 1 行 | 数值例一致；**字面量 key 有笔误（见 §3）** |
| `ensureTicksBlockTime` 5 行例 | 返回 2；`0`→`1970-01-01T00:00:00.000Z`；`'x'` 不覆盖 | 一致 |
| `tokenMetaFromCreatePayload` 四例（含 `launchPriceBnb:'1e-8'`、`gradAmtBnb:0`、gang 哨兵） | 九键/类型/字符串 launch 拒绝/未知平台/空 payload 逐键一致 | 一致 |
| `_stopLossHit`（-30/600 七例） | `price/time/null/time/price/null/null` | 一致 |
| `_evaluatePermanentBlock` `a AND b` / `NOT loss` / 坏语法 / 空 | `blocked:true,'永久阻断: a AND b'` / true / false / false | 一致 |
| `_calculateBuyAmount`（卡 0.05×4、quota 0.5、余额恰等/差 1e-6、非卡） | `0.2 / 0.1 / 0.2 / 0 / 0.1 / 0.05 / 0` | 一致 |
| 真实 `PortfolioManager`：买 0.1@0.5、半卖 0.1@0.25、全清 0.1@0.25；余额 0.1 买 0.1 | cash `99.8995/99.924375/99.94925`；total `99.9995/99.974375/99.94925`；余额不足 `Insufficient cash balance. Required: 0.1005, Available: 0.1` | 一致 |
| `ExperimentStatsService`：A（买1@1/100 + 买2/100 + 卖150/4 + 卖50/2）、B、合并、oversell、tie、dust、zero-output、failed、连卖、`fromReturns` | 全部与 spec-B §4.1.2/§4.1.3 数值逐值一致（含 `49.999999999999986`、`-50`、`100/3/6/0`、`75%/+3`、`200%`、`4.999999969612645e-9` 分歧） | 一致 |
| `attributeRounds` dust 场景 | 官方 `pnl=-0.5` vs 归因 `-0.49999999500000003`，差 `4.999999969612645e-9 > EPS` → CLI 会 throw | spec-B §4.2.4 一致 |
| `burstCooldown` 归一化键数 | `BURST_COOLDOWN_DEFAULTS` 与 `BacktestEngine.js:1057-1063` 均 **5 键** | spec-A L183/L229 写「六键」→ 见 §3 |
| 买入 trade metadata（`_executeBuy` 走真实 `executeTrade`/buffer 桩） | keys=`['signalId','loopCount','timestamp','factors']`，`factors.trendFactors` 在场 | **spec-A §5.2.2 漏写 `factors`（blocking，见 B5）** |
| PM 持仓字段 / `_emitSellSignal` buyPrice 表达式（两笔买 1@0.5、1@1.0） | position keys 无 `averagePurchasePrice`，`averagePrice=0.75`；`token.buyPrice` 被第二次 `markAsBought` 覆盖为 `1`；表达式求值=`1`（非均价） | **spec-A 未点明该 quirk（blocking，见 B5）** |
| 真实 PM + `_createPortfolioSnapshot`（买 0.2@0.5，loop=7，虚拟时刻 2023-11-14T22:13:20Z） | `metadata` 实际为 `{"loop_count":7,"availableBalance":"0","totalInvested":"0","totalPnL":"0",...}`（PM 无此三字段）；`cash_balance="99.8995"`、`total_value="99.9995"` | **spec-A §5.2.4 示例写 10.5/2/0.5（blocking 示例错误，见 B5）** |
| spec-B §2.1 hash 样例 | `new Date(1760054400000).toISOString()`=`2025-10-10T00:00:00.000Z`，`buildWindowCacheScopeKey` 得 `win-20251010…`；`token-meta-86b9…` 仅在硬编码 `win-20261010…` 时成立；`graduation-9304…` 只在「2026 scope 串 + 2025 毫秒」混合下成立 | **样例输入自相矛盾（见 §3）** |
| `main.js` 回放失败退出码路径 | `_runMainLoop` catch 仅打日志（`BacktestEngine.js:2465-2468`），不 rethrow；`main.js:175-179` 无失败检查 → **回放终态 failed 时进程自然退出码 0** | **spec-B §5.4.3 第 1 行「回放失败 exit 非 0（与 main.js 一致）」错误（见 B6）** |

---

## 1. 已核对一致（无需修改的部分）

1. **配置解析与开关（spec-A §2.2/§2.3/§2.4/§2.5）**：三通道互斥/窗口 start<end/tokenAddresses 空数组 fail-fast/frozen 互斥/cacheEnabled/forceRefresh/tickBuildSkip/dustTickGate/blockClock/blockIntervalMs/stripSenderAddress/writeBufferEnabled/writeNormalSignals/signalGateReal/faPreFilter/maxTickRows/maxTrackedTokens/prune 参数/stopLoss/positionManagement/perCardBNB/burstCooldown 默认与真值判定逐项与 JS 一致；`wsSection` 选择与浅合并、`_platforms`、`_buildStrategyConfig` 专属腿过滤、`signalGateReal` 服务构造（只读 `experiment.config.fourmemeWs`、persist:false、settleDelayMs:0、mem pullTicks、`_gateLayerUnified` 条件）均准确；错误文案主键一致。
2. **token 三通道（§3.1）**：源实验 `created_at asc` 分页与 2001 页边界 quirk、窗口 count exact + 二分 `<1000ms` 叶子/去重取最早等时保留/entries 顺序/并发限 2/3-retry 文案/sidecar frozen 校验、Case 前置 `.limit(1000)` quirk + `_loadTokenMetadataFromCaseSet` 5000/500 分页 + `count==null` 静默空集 + `token_meta` 形状防线 + `_ignoreLaunchPriceBnb` 拷贝、`tokenMetaFromCreatePayload` 九键与平台常量、`tokenAddresses` 双防线，全部与源码一致（实测确认）。
3. **装载管线（§3.2/§3.3/§3.5/§3.6/§3.7）**：`_runLoadPipeline` 组 A（ticks/narrative/graduation + legacy sameName/sniper + TPA 预载）并行与失败传播、blockClock annotate/cadence ERROR 位置、`_tokenTickIndex`、EarlyParticipant 回放索引、TPA `ensureTicksBlockTime` 顺序、`_loadWssTicks` 15 键 tick 对象与链序排序/窗口过滤/tsRegressions/NaN 行保留、`_loadRawTickRows` source 计数分流、`_fetchPlatformTicksRows` 锚定 headAnchor 闭区间/count+limit/keyset/拆半/护栏、`_fetchHeadTickId/_probeIncrementalTickId/_anchorRowExists/_mapPool`、graduation 装载/消费/`_graduatedTokens` 消费点填充/卖出失败不推进/幂等后置、`memPullTicksFromIndex` 截窗/帽/补 `block_time`/去重、`ensureTicksBlockTime` 均一致。
4. **TickCache / WriteBuffer（spec-A §3.4 + spec-B §2/§3）**：`getOrFetch` 入口校验/`_pendingWrites` 去重/一致性校验/frozen 只读/投机读顺序/probe null 空集与锚核验/STALE delta 侧车/压缩阈值/meta 校验与构造/`_validateRowId` 流式读撕裂尾/错误文案；`BacktestWriteBuffer` 六队列/swap/串行链/metadata 浅合并+累计器/批限 100·500/四阶段全序/瞬断判定表/重试延迟/确定性降级单条/worker pool 并发帽/`errors:[]`+`analysesUpserted:0`，逐分支与源码一致（83+50 断言全过）。
5. **主循环与买/卖路径（§4.1–§4.4）**：逐 tick 顺序（yield→stall 追赶→advance(tickNow)/sellConfirm(tickTs)→30s 快照+prune→注册/复流重锚→burst/premise 1s 扫描→dust processTick→build/skip→分腿→硬出口嵌套序→stall/止损扫描→graduation→进度/5000 tick flush）与源码逐行一致；`_runBuyEvaluation` 早退/cheap 预筛异常保守 true/trigger map/triggerOnly 补建/`_evaluateBuyPath`（T110、normal skip、writeNormalSignals、signalGateReal 统一/旧四挂点、premise 让位/unanchor、pointType 预分类、metadata/落库/执行成功副作用/失败分支、fpRetry glue/resume、毕业补卖）；`_evaluateSellPathAt`/`_onSellDebounceFire`/`_reconfirmAndSell`/`_emitSellSignal`（card sizing/cooldown/cumLoss/lock/exitKind/weak_zhuang 档）；硬出口 hit/strategy 名称、止损双腿、stall/burst/premise/graduation/force sell；`_advanceDebouncer`、`_createPortfolioSnapshot` 字段取值公式、`stop()` 语义、`_updateExperimentStatus` 吞错→`_finalStatusSet=true` 均一致。
6. **账本、统计、跑批器（§5 + spec-B §4/§5）**：PM 0.005 手续费/现金检查不含费/均价/估值不盯市/round ledger/卡账本/`Trade`/`TradeSignal`/`ExperimentDataService` 直写语义、`ExperimentStatsService` FIFO 三级排序/1e-8 尘阈值/`totalReceived` 含 remainingCost quirk/日志模板与 `toFixed` 例、`tmp-round-pnl` 回合归因（含 1e-11 与 1e-8 分歧、signals 缺 id 死循环缺陷）、`backtest-parallel-plan` scope/planner 状态机、parallel/serial 脚本闸门/done/summary 字段与 `ENGINE` 契约框架——均与源码一致。
7. **既有单测基线（spec-A §1.3 / spec-B §1.3）**：计数与红/绿状态实测一致（仅 `_test_backtest_keyset_paging`、`_test_backtest_token_filter`、`_test_entry_premise` 基线红，均已标注；`serial` 要求 `rhythm.active===false` 与 `EXPECT_FP` 缺省 `FP75` 陈旧也已核实）。`_test_holdings_replay_precision` 实为 live `_loadHoldings`，spec 已更正。测试锚除下文勘误外均有对应文件。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. Lead「停用服务不迁 + 依赖配置显式 fail-fast」未在 spec 写死，且多处残存相反建议

**Lead 先行裁定**：叙事分析/Jev v1/legacy preBuy/GMGN 旧条件不迁；Rust BacktestEngine 遇依赖它们的配置须**显式 fail-fast 报错**（不得静默 stub 或偷偷执行）；pointType/判据/臂（含 `active:false`）全部迁移。

**spec 现状（均非硬约束）**：
- spec-A §1.2 L52：「M2 需保证『停用服务默认态』逐位一致，并**决定** legacy 配置形状是 fail-fast 还是保留最小实现（OPEN-QUESTION §12）」
- §6.2 L1119：叙事「M2 **建议**：…走最小 stub…若出现 narrative 字段 → **依 Lead 裁定** fail-fast 或保留可注入回调」；L1120 Jev v1「需 Lead 裁定并登记 divergence」；L1123 甚至写 **GMGN 条件「M2 可保留纯因子适配」**（与 Lead「GMGN 旧条件不迁」直接冲突）；L1124 legacy preBuy「建议用 trait 注入录制响应；否则 fail-fast」。
- §12-1 L1395 三选一（推荐保留最小接口/录制响应选项）；§12-2 L1396 把 v1 包留作「fail-fast 还是全拒/跳过？」问题；§12-12 L1406 让 `knownFactorShortCircuit`/`PreBuyCheckService`/`logMinLevel`「是否保留解析/日志」未决；§12-16 `_stalledScanAfterSec` 同。
- §10 T3 L1342 要求迁移「叙事预载/注入、`narrativeCaller` trait、sameName/sniper 预载 legacy stub/注入、`_preloadNarrativeRows` 常量注入」；T5 L1344 要求 `_evaluateBuyPath` 全段含「叙事 legacy 短路/直调/P4b/龙头、preBuy legacy、permanent block、GMGN 快照条件」及「legacy preBuy/narrative/GMGN 按 §12-1/2 裁定（stub/fail-fast）」；§11.2 L1366-1367 仍把依赖叙事配置的 `_test_backtest_narrative_gate`、`_test_backtest_trigger_leg`、`_test_backtest_preload_overlap` 列为行为 oracle。

**JS 事实（源码对照）**：这些路径当前确实被执行（`BacktestEngine.js:1158-1170` `_usesLegacyPreBuy`；`:1286-1340` `_preloadNarrativeRows`；`:3396-3635` 叙事直调/P4b/龙头/performAllChecks；`:3639-3700` GMGN `evaluateFactors`；`:900-910` `PreBuyCheckService.initialize`）；一旦 Rust 迁移它们就违反 Gate 0。且 `modules.buyPointCheck` 缺席时 JS 是 **BP fail-closed 拒**（`AbstractTradingEngine.js:2483-2490`），不是静默放行；`modules.cheatCheck`/`actFrontGate` 缺席分别 fail-open/skip（`:2339-2345`、`:2774-2776`）——「模块关」可通过实现「禁用服务行为」复刻而不触及 Jev，但 spec 未把这矩阵写清。

**正确期望（须 spec 写死，不再作为 OQ）**：
1. 明确列出**触发 fail-fast 的精确配置形状**：买/卖腿携带非空 `preBuyCheckCondition`/`repeatBuyCheckCondition`/`narrativeCallCondition`/`narrativeTriggerCondition`/`gmgnCheckCondition`/`cheatCheckCondition`（后者请明确列入；如认为它回测未消费须写明「仅校验不执行且不视为依赖」并与 Lead 确认）；策略包 `modules.cheatCheck/actFrontGate/buyPointCheck/factorCheck` 解析为 Jev 代（非 `FACTOR_GENERATION_KEY`）且会被调用（至少 `signalGateReal=true`），以及任何 `preBuyCheck`/`knownFactorShortCircuit` 配置消费点（若仅存在默认 baseConfig 段不应误拒，须按实验覆盖字段判定）。
2. 明确 fail-fast **时机与错误语义**：在 initialize 阶段（策略包解析/策略装载后、任何网络/Jev 调用与回放之前）抛出带模块/字段/腿 id 的显式错误，走启动失败流程（status failed/非零退出），**不得**构造可调用 stub、不得静默跳过、不得落入「全拒/零信号」。
3. 明确允许的非迁移子路径：`signalGateReal=false` 时 `_sgExcludedIds` 排除全部 signalGate 腿的零信号行为保持可运行；`modules` 缺席时的禁用行为按 JS 源码复刻（AF skip / cheat skip pass / BP fail-closed / factorGate disabled），不实现 Jev；FA 的 490 键（含叙事/GMGN/accountHealth 等停用投影默认 null/0）仍按 M1 迁移。
4. **pointType/判据/臂全部迁移（含 `active:false`）**：在 §1.2/§6.3/§11.3 明确这是 Gate 硬条件（不得因 `active:false` 删分支或跳过验证）；T9 的覆盖差集脚本须成为验收项。
5. 同步修订 §10 T3/T5/T6 的交付范围与 §11.2 测试锚：不要求实现叙事/preBuy/GMGN 运行时行为与 oracle stub；这些测试改为「配置拒绝/零调用」验收或显式排除并登记（影响文件：`_test_backtest_narrative_gate`、`_test_backtest_trigger_leg`、`_test_backtest_preload_overlap`、`_test_backtest_load_fast` E、`_test_permanent_block_cache` 运行时挂点）。

---

### B2. Lead「确定性 Clock/IdGenerator + 规范化对拍」未定为硬契约，仍停留在 OPEN-QUESTION/建议

**Lead 先行裁定**：Rust 需可注入 Clock/IdGenerator（确定性模式）；对拍以规范化 ids/时间戳或注入同值后逐位比较 signals/trades/stats/门行；JS oracle 录制时记录规范化字段。

**spec 现状**：spec-A §7.1 L1163-1164 只写「固定/注入 Clock」「注入确定性 IdGenerator 或对拍忽略/映射 id」；§7.3 L1201-1202 只在 fixture 示例出现 `clockFixedMs`、`idSequence`；L1231 用「**建议** record.cjs 对 Date.now 与 uuidv4/crypto.randomUUID 注入 deterministic 序列…或明确标记非决定字段并在比较器做规范化」；§12-5/6 L1399-1400 把「JS 侧当前不可复现，请裁定」留为 OQ；§9.1 的 Rust 接口映射没有全局 `Clock`/`IdGenerator` trait（只有 TickCache/WriteBuffer 的局部 Clock）；§10 T7 L1346 仅笼统写「clock/uuid 注入」；§12-26 L1420 还把 M1-T4 完成度/FA stub 留作 OQ。

**JS 事实**：
- `trades.executed_at` 由 `Trade.markAsSuccess()` 的 `new Date()` 写入（`Trade.js` 260-265），并进入 `ExperimentStatsService.calculateTokenPnL` 二级 tie-break（`ExperimentStatsService.js:115-119`）；`TradeSignal.id`/`Trade.id` 为 `uuidv4`；引擎 id `backtest_${Date.now()}`；PM `portfolio_${n}_${Date.now()}`；token status `updated_at`、sidecar `savedAt`、`strategyResolved.resolvedAt`、`stats.calculatedAt`、`experiments.*_at` 均取墙钟（`BacktestEngine.js:239`、`1614`、`2654`、`WriteBuffer` `updated_at`、`AbstractTradingEngine.js:1648-1667` 等）。
- 若 Rust 只做「事后规范化」不同步注入，则 `stats`（同 `created_at` 买卖依赖 `executed_at`→`id`）可能产生不同 FIFO 结果——不是可忽略噪声。
- 另有 `TokenPool.addToken` 的 `addedAt/collectionTime`、`markAsBought` 的 `highestPriceSinceLastBuyTimestamp/highestHolderCountSinceLastBuyTimestamp` 也写 `Date.now()`（`src/core/token-pool.js:51, 256, 259`）；当前不进入落库输出，但须在 spec 声明「内部态、不参与对拍」并禁止其泄漏到 metadata/log 比较。

**要求修改**：
1. 将 §12-5/6 裁定落地为硬契约：**Rust 全引擎注入 `Clock` 与 `IdGenerator`（确定性模式）**；明确需要注入/冻结的调用点（至少 `Trade.markAsSuccess` executed_at、`TradeSignal`/`Trade` id、引擎/PM/portfolio id、`_updateExperimentStatus` 时间、token status updated_at、sidecar savedAt、stats calculatedAt、`strategyResolved.resolvedAt`、`stop()` 快照时刻、异常兜底 `Date.now()`）；接口归属 `richer-core`（或 `richer-backtest`/`richer-engine` 共享 trait）并列入 §9.1 映射与各切片验收。
2. 明确**规范化字段清单与规则**（fixture schema 落项）：`signals.id`、`trades.id`、`signal_id` 引用映射、`executed_at`、`calculatedAt`、`updated_at/started_at/stopped_at`、`savedAt`（sidecar）/`resolvedAt`、`updated_at`（token status）、`portfolioId`、`engine id`；规定「注入同值（推荐）优先；规范化必须保序（尤其 `executed_at` 与 `id` 的统计排序序）」。`trades.executed_at` 不能仅从比较中剥除而不同步保证 stats 排序；须在 fixture 中固定虚拟墙钟序列（如单调递增的测试墙钟）或冻结为同值并固定 id 序列，两者 JS oracle 与 Rust 用同值。
3. 将 L1231 的「建议」改为录制器必需能力，并给出 `record.cjs` 的注入实现要求（`Date`/`Date.now`/`new Date()`、uuid 模块、`crypto.randomUUID`；`Math.random` 仅 PM 内部不落库可忽略）。
4. §7.3 fixture 顶层 `expect` 需明确字段级比较规则，避免把墙钟/事件循环观测混入逐位比较（见 B3/B5）。

---

### B3. 录制注入点/外部输入不完整，且几处并发/观测字段无法严格逐位对拍

**位置**：spec-A §7.1 L1146-1167（外部输入清单）、§7.2 L1171-1186、§7.3 L1188-1233；spec-B §4.1.1 / §2.4。

**缺口与实测/源码证据**：
1. **`ExperimentStatsService` 读取 `trades` 表的输入未录入 §7.1**：stats 计算在 flush 后调用 `getTrades(expId)`（`ExperimentStatsService.js:69-90`：`from('trades').select('*').eq('experiment_id').range(offset, offset+999).order('created_at',{ascending:true})`）。§7.1 的 22 项只列 `experiments`/`strategy_library`/ticks/…，**没有 `trades` 查询响应/顺序**；§7.3 `dbScript` 也只泛泛示例 query/insert/update。Rust 若由内存写缓冲直接算 stats 或 fake DB/真实 DB 返回顺序不同，`tokenAddresses` 首现序与同 `created_at` 页内顺序会与 JS 不同（尤其 >1000 行/同刻行，见 spec-B ST-OQ-4），导致 stats 逐位不一致；且 `getTrades` `order created_at` 无次级键是 JS 现状 quirk（须复刻或按裁定登记 divergence）。
2. **窗口 token_create 并发吸收顺序**：§7.1 第 6 行写「需要注入并发完成顺序或接受/规范化顺序」但未给可执行协议；`_loadTokenMetadataFromEvents` 两半 `Promise.all` 并发 `absorb` 决定 `collected` Map 插入序→sidecar `entries` 序→`_tokenMeta` 写入序→后续 addresses/chunk 顺序（`BacktestEngine.js:1500-1580`）。父任务要求「迁移须逐位复刻 JS 行为（含 quirk）」——**必须在 spec 规定 fixture 录制/回放协议**：例如正常模式录制 `entries` 最终序/左半右半完成序（或在 fixture 语义下明确固定串行执行左→右并记录 JS 对应运行的实际序），frozen 模式读 recorded sidecar 验证 entries 序；不能只写「注入或规范化」。
3. **graduation 同 `tsMs` 顺序 / 源实验 `created_at` tie / Case 成员无 order**：§12-8/9 L1402-1403 仍为 OQ；fixture 必须约束单失败/唯一顺序或录制实际 DB 行序与批完成序（§7.1 第 4/5/9 行仅有方向无协议）。`_loadGraduationEvents` 批间 `_mapPool` 结果按输入序但批内行序来自 DB；同 ts 稳定排序依赖该序。
4. **`Promise.all`/`_mapPool` 失败赢家**：JS 取最先 settle 的错误（`BacktestEngine.js:2077-2099`），完成序依赖 I/O；§12-18 L1412 仍为 OQ。对拍失败 fixture 必须只注入单一失败点或录制赢家；Rust 若改为输入序首错须登记 divergence（Lead 未批准前默认复刻录制赢家）。
5. **不可逐位对拍的观测字段混入 expect/log 契约**：
   - §5.5 L1084 / §4.1 L704 日志含 `回放完成，耗时 <duration>ms`、`回放耗时分布（段合计 <ms>）`、`事件循环让出=<N>次(最长占用<X>ms)`；§7.3 L1222 `expect.counters.replayYield {yields, maxGapMs}`、`logsMustContain:["事件循环让出=…"]`。`yields/maxGapMs/duration/_perf` 是墙钟+事件循环依赖（`replay-yield.js` 用 `Date.now` + `setImmediate`），不可能跨语言逐位一致；应明确**排除出严格比较**（仅校验格式/存在/非负；`replayYield` 只做结构断言或不入 expect），`_perf`/耗时日志只做锚。
   - `console.error('[MEM-MISS-DEBUG] …')`（§7.2 #10）只在 gate mem pull 空时打印，且不会进实验日志文件；fixture 应允许其 stdout/stderr 差异或禁止该类 fixture 触发。
6. **NaN/Infinity/-0 的序列化规则未在 fixture 比较口径中定义**：JS `JSON.stringify(NaN/Infinity)` → `null`，`-0` → `0`；`_loadWssTicks` 会把缺字段 tick 生成 `NaN`（如 `price_bnb:Number(undefined)`），落 metadata/trendFactors 时 JSON 变 `null`。§7.3 只说「非浮点逐位；浮点 1e-9；缺失≠null」，需明确**内存对象比较 vs DB JSON 行比较**的 NaN/Infinity/-0/undefined 规则（尤其 `factors` 序列化、`trendFactors` 键缺失）。

**要求修改**：在 §7.1 增补 `trades`（stats 读，含分页/order/耗时顺序）、`experiments` 写回（status/config/stats）输入输出项；在 §7.3 给出并发完成序/失败赢家/同刻 tie 的确定性 fixture 协议与 `expect` 必填/排除字段表；明确 `replayYield/maxGapMs/duration/_perf` 为观测非语义字段；补充 NaN/JSON 序列化比较规则。否则 `stats`、`tokenMeta` 顺序与日志/失败 fixture 无法严格逐位对拍。

---

### B4. Lead「Case 通道/其他 JS 缺陷逐位复刻，不得顺手修；差异登记 divergence 并获裁」未落实为默认原则

**位置**：spec-A §3.1.c L364、§1.2 L52、§6.2、§11.1 L1362、§12-7 L1401、§12-8/9 L1402-1403、§12-11 L1405、§12-13 L1407、§12-14 L1408、§12-25 L1419；spec-B §8 OQ 表 L1374-1399。

**问题**：
1. §12-7 L1401 对 Case 通道两处已知缺陷（前置 `.limit(1000)` 无分页/无 order；`_loadTokenMetadataFromCaseSet` `count==null` 静默空集）写「**推荐修复并登记 divergence**」，与 Lead「迁移须逐位复刻 JS 行为（包括已知 quirk），不得顺手修；差异须登记 divergence 并获 Lead 裁定」相反。必须改为：**默认逐位复刻**（两个 quirk 均作为 fixture 必测项）；任何「修复」只能作为显式可选行为/独立 divergence 条目，先获 Lead 裁定，不得由实现者提议默认修复。
2. §12-8/9 提议「Rust 改为确定性顺序（按平台/时间/id 排序）并登记 divergence」——该类改动同样不得默认；在未获裁前，确定性只能通过录制顺序/单失败 fixture 达成；若 Lead 裁定改序，才写入 divergence 并同步修改 fixture/文档。
3. §12-13/14/25/11 等仍把 `writeBufferEnabled=false` 静默丢更新、`stop()` 墙钟快照不 flush、`preBuyCheckResult` 覆盖 quirk、`signalGateReal` 只读 `fourmemeWs` 等留作「修复 or parity」问题；必须统一写「**默认 parity 复刻（含 quirk）**；修复需 Lead 批准 + divergence.json + 双行为 fixture」。
4. spec 应给出一张可执行的 **quirk 复刻必测清单**（至少涵盖 spec-A §12-17 列出的 NaN/强转/createdAtSec=0/trade.executedAt，以及本报告 §0.3/§1 提到的 quirk：Case 两缺陷、窗口等时去重保留先 absorb、entries 序、source `created_at` tie、`_usesLegacyPreBuy`/`stalledScanAfterSec` 恒 45、preBuyCheckResult 覆盖、writeBuffer off、stop 语义、`_snapshotQuietExit` 不适用、`holding.averagePurchasePrice` 缺失的实际回落（见 B5）、模型无 `averagePurchasePrice`、`TokenPool` 墙钟字段等），并逐项给 fixture id / 期望证据。

---

### B5. 输出行/metadata 形状事实错误（严格对拍会直接失败或被误导）

以下均经 Node 实测或 JS 源码逐行核对：

1. **买入 `trades.metadata` 漏 `factors`（spec-A §5.2.2 L995；另 §5.1.2 L929-930 / §5.1.3 L946 示例不全）**
   - JS：`_evaluateBuyPath` 构造 `metadata = { signalId, loopCount, timestamp, factors: signal.factors || null }`（`BacktestEngine.js:3707-3712`）；`_executeBuy` 将其展开进 `executeTrade` metadata（`:4342-4347`）。实测 trade 行 metadata keys = `['signalId','loopCount','timestamp','factors']`，且 `factors.trendFactors` 存在（不是扁平 trendFactors；与 signal 行不同）。
   - spec 现文「买：`{ signalId, loopCount, timestamp: ISO, [pointTypeCardQuota], [cardTrade] }`」漏掉必有的 `factors`（以及 §5.1.3 探针示例也仅列三键）。按 spec 实现会丢 trade metadata 的 `factors`，trade 行对比必挂。
   - **修正**：§5.2.2 买 metadata 增加 `factors: {trendFactors:{...}}`（始终在场；`_evaluateBuyPath` 的 `signal.factors` 是打包后对象；normal 永不执行）；§5.1.2/§5.1.3 示例同步；补一个真实 `_executeBuy` trade row fixture（含 `factors`）。
2. **`experiments.stopped_at` 在 `failed` 终态不写（spec-A §5.2.5 L1027）**
   - JS 基类 `_updateExperimentStatus` 仅对 `'stopped' || 'completed' || 'error'` 写 `stopped_at`（`AbstractTradingEngine.js:1665-1667`）；BacktestEngine 传的是 `'failed'`（`BacktestEngine.js:2507-2509`），故 failed 行 `stopped_at` 保持 NULL（或旧值）。
   - spec 写「finally `completed`/`failed`（`status, updated_at, stopped_at`）」，与实测不符。改为 failed 仅 `status/updated_at`；并补 failed 终态行 fixture 验证（含 `_finalStatusSet=true` 即使 DB error 的 quirk）。
3. **`holding.averagePurchasePrice` 陷阱（spec-A §4.3.2 L836、§4.4 L869、§5.2.1 L981、§5.1.3）**
   - JS：`_getHolding` 返回 PM position（`AbstractTradingEngine.js:1701-1708`），PM position 字段是 **`averagePrice`**（`PortfolioManager.js:324-330`），**没有 `averagePurchasePrice`** → 表达式 `holding?.averagePurchasePrice || token.buyPrice || null`（`BacktestEngine.js:4169`、`:4549`）实际恒回落 `token.buyPrice`。而 `token.buyPrice` 由每次 `markAsBought` 覆盖为**最近一次买入价**（`src/core/token-pool.js:248`，实测两笔买 0.5/1.0 后 `token.buyPrice=1`，而 PM `averagePrice=0.75`）。
   - 因此多笔买入后：SELL signal/trade metadata 的 `buyPrice`、`profitPercent`、累计亏损记账均按**最后买入价**而非均价。spec 多处只照抄表达式或写「按 holding.averagePurchasePrice||token.buyPrice 现算」，未点明该字段不存在；Rust 若把 PM `averagePrice` 填入 `averagePurchasePrice` 会与 JS 系统性分叉。
   - **修正**：在 §4.3.2/§4.4/§5.2.1/§5.1.4 明确写死「PM position 无 `averagePurchasePrice`；`buyPrice` 恒取 `token.buyPrice`（最后买入价，markAsBought 覆盖）；禁止用 PM averagePrice 替代」，并加多笔买入 fixture（含部分卖后再买）锁定。
4. **portfolio snapshot metadata 示例错误（spec-A §5.2.4 L1012-1018）**
   - JS 真实 PM portfolio 只有 `id/cashBalance/totalValue/positions/config/metadata/trades/stopLoss/takeProfit/createdAt/lastUpdated/status`（实测 keys），**无 `availableBalance/totalInvested/totalPnL`**；`_createPortfolioSnapshot` 读它们得 `undefined || 0` → metadata 恒为 `"availableBalance":"0","totalInvested":"0","totalPnL":"0"`（实测输出），不是示例的 `"10.5","2","0.5"`。字段取值公式本身写对了，但示例来自非真实探测对象，会污染 fixture 期望。
   - **修正**：改成真实 PM 实测示例（`availableBalance/ totalInvested/ totalPnL` 全 `"0"`；`cash_balance` 为费用后现金、`total_value` 为现金+持仓按买入价）；若确有来源字段应改 JS 读取表达式（需 divergence/Lead）。
5. **PM 新仓 `blockchain:'bsc'` 不准确（spec-A §5.1.3 L939）**
   - JS `PortfolioManager.executeTrade` 新仓 `blockchain: this.getTokenBlockchain(address)`，该方法对任何地址返回 `'bnb'`（`PortfolioManager.js:1484-1489`），不是 `'bsc'`。该字段当前不进入落库输出/决策（非阻断），但 spec 作为「精确字段」应改为 `blockchain:'bnb'`（或注明不输出）。

---

### B6. 回放失败退出码契约与 JS `main.js` 不符（spec-B §5.4.3 L1210）

- spec-B 验收项 1 写「启动/初始化/**回放失败** exit 非 0（与 `main.js` 一致，通常 1）」。
- JS 事实：`_runMainLoop` 的 `catch` 只记日志设 `completedSuccessfully=false`，不 rethrow（`BacktestEngine.js:2465-2468`）；`main.js:175-179` 在 `await this.engine.start()` 后无失败检查，backtest 路径也不注册 graceful shutdown；因此 **初始化成功但回放过程失败**时，experiments.status 被写 failed、日志有 `[ERROR]`/无统计，但**进程退出码=0**（仅初始化/装载抛错走 main.js catch 才 exit 1）。runner 之所以判失败是靠日志完整性/缺少「收益统计已写入」，不是 RC。
- **修正**：在 spec 明确复刻 JS 行为（回放失败 exit 0 + status failed + ERROR 日志），或若 Rust 要改为非 0 必须登记 divergence 并获 Lead 裁定（并同步 runner expect/fixture；不能称「与 main.js 一致」）。同时验收项 1 应拆「启动/初始化失败 exit 1」与「回放内部失败：JS exit 0（待裁定）」。
- 相关：runner 判 `ok` 同时要求 `code===0` 与日志无 ERROR/有收益统计标记；Rust 若在内部失败时 exit 1，`RC=` 字段与 JS 不同（strict done 对比也会差）。

---

### B7. M2-T1..T9 切片与验收范围可实施性缺口（停用链/旧测试/共享基类/最终 Gate）

1. **T3/T5/T6 仍包含停用服务实现（与 B1 联动）**：T3 要求叙事预载/FA 常量注入/sameName/sniper legacy stub；T5 要求 legacy 叙事直调/P4b/龙头/preBuy legacy/permanent block/GMGN 快照条件；T6 的 oracle 列表引用部分 legacy 挂点测试。按 Lead 裁定，这些不是实现切片而是**启动校验（fail-fast）切片**；请重写交付与测试清单（拒绝测试 + 允许路径零调用断言），并把 `_test_backtest_narrative_gate`/`_test_backtest_trigger_leg`/`_test_backtest_preload_overlap`/`_test_permanent_block_cache`（运行时）从行为 oracle 改为「走停用链拒绝/纯函数单测」或登记排除。
2. **`_resolveStrategyPack`/策略包解析归属缺口**：§1.2 将基类 `_resolveStrategyPack` 归 M5，但 §2.2 用整页描述它，T1/T5 只列「策略数组组装/loadStrategies/4 键集/trigger cheap 键」，未明确谁在 M2 前落 `_resolveStrategyPack`（`strategy_library` 行读取、`resolveModules`、`assertPointTypesValid`、`pointTypes`/`sellPointTypes` override、premise 解析、`strategyResolved` 审计、stallClose/去抖/sellKind 启动防线）。M2 initialize 强依赖它；建议明确落入 `richer-engine::abstract`（M2 先落共享纯逻辑，M5 复用）并给 T1/T5 对应测试/fixture；否则 M2 无法按 `config.strategyId` 起步。§12-3 L1397 仍是「需 Lead 定接口与任务卡」。
3. **全量 29 pointType / 7 sellPointType / 119 臂 / 490 键覆盖只有流程文字**：§11.3 有「差集非空不过 Gate」，但 §7.3/§10 未给具体 fixture id、覆盖声明字段、以及「M2 执行引擎对每个 arm 真/假两侧如何映射到 M3 fixtures」的可执行清单；T9 L1348 把「M3/M5 就绪度裁定」列依赖，需写死**最终 Gate 必须由真实 M3/M5 模块端到端对拍（oracle stub/fake 门只可用于开发期单测，不得作为 M2 Gate 证据）**，并明确 `active:false` 类型/臂全部临时激活跑过（含 pointType 专属腿过滤/优先级可见性、sellPointType policy 各维度、门行三元组 `hit/activated/blocked`、`pass===!gates.some(blocked)`）。
4. **oracle stub 与最终 Gate 混用**：§10 L1350 建议 T5/T6「先 oracle stub」，§11.4 才对端到端；需明确 M2-T9 放行条件 = T1–T8 + 真实 M3/M5 端到端 182 窗口 warm/frozen 对拍 + 小窗多开关对拍 + 全量类型/臂/键覆盖差集=0；否则 stub 结果不能支撑「M2 完成」。
5. **M1-T4 联动**（§12-26 L1420）：M2 端到端依赖 FA 全量 490 键/trigger map/持仓 API/名单注入；若 M1-T4 未全部验收，M2-T9 不得以 FA stub 通过最终 Gate（可在 T1–T7 用 FA oracle stub 做开发单测，最终对拍须等 M1-T4 真实 crate）。建议在 spec 明确此门。

---

## 3. 非阻断勘误与细节建议

1. **`burstCooldown` 归一化是 5 键不是「六键」**（spec-A L183、L229）：`BURST_COOLDOWN_DEFAULTS`（`src/trading-engine/core/burst-cooldown-exit.js:34-40`）与 `BacktestEngine.js:1057-1063` 均为 `check1Sec/check1MinAbsorbBnb/check2ConfirmSec/check2Sec/check2MinAbsorbBnb` 5 键。改为「五键」。
2. **spec-B §2.1 L117-121 hash 示例自相矛盾**：`1760054400000`/`1760227200000` 实际是 `2025-10-10T00:00:00Z` / `2025-10-12T00:00:00Z`（`buildWindowCacheScopeKey` 得 `win-20251010…`），不是文中 `win-20261010…`；`token-meta-86b9…` 需 scope 为 `win-20261010…`（对应 start=`Date.UTC(2026,9,10)=1791590400000`）；`graduation-9304…` 的输入又是「2026 scope + 2025 毫秒」混合，真实运行不可能产生该组合。请把样例统一为同一组 `start/end` 与派生 scope（重算列出真实 hash），或在 fixture 里明确「只锁 hash 输入串字面值」。
3. **memPull vt 示例字段名笔误**（spec-A L598）：字面量写 `[{id:1,ts:1000,vt:1000},…]`，但 `memPullTicksFromIndex` 读 `vt ?? timestamp ?? Date.parse(block_time) ?? Infinity`，不读 `ts`；用 `ts` 会得到 `anchor=1450 → [1,2]`，用 `timestamp` 才是 `[1,2,3]`。把 `ts:` 改为 `timestamp:`。
4. **`_usesLegacyPreBuy` 的 AST 注释不实**（spec-A §3.2 L412）：`StrategyEngine.loadStrategies` 对 `preBuyCheckCondition/repeatBuyCheckCondition` 只做 validate，不替换为 AST，入 strategy 对象的是原始字符串（`StrategyEngine.js:572-573`；`_usesLegacyPreBuy` 实际吃字符串）；不存在「AST 对象 String()=[object Object]」形状。建议删除该括注，避免 Rust fail-fast 检测把对象字符串化。
5. **`§2.2 step 1`「若所有带 pointType 的买腿被停用」精确条件**（spec-A L168）：代码是 `def.buyLegs.every(leg => leg.pointType && activeById[leg.pointType] === false)`（`AbstractTradingEngine.js:570`），即**全部买腿都带 pointType 且全被停用**才 throw；存在任意不带 pointType 的通用买腿时不会触发。建议精确化。
6. **`§5.2.5 L1028` 自带问句**：「失败 warn 不改内存 config？代码：…」应直接写定：`ExperimentFactory.updateConfig` 返回 `success===false` 仅 warn 不更新；成功/异常路径按代码；删除问号。
7. **`_mapPool` items=[] 描述**（spec-A §3.3.d L484）：「无 worker」实际仍创建 `n=1` 个 worker 立即退出，结果同 `[]`；如不影响实现可不改。
8. **`BlockClock` 非数判定**（spec-A §2.3 L210）：`new BlockClock({blockIntervalMs})` 只检查 `!(x>0) || x>=1000`，数值字符串 `'100'` 会通过（JS 强转），不是所有「非数」都 throw；若 fixture 覆盖该边界，请按实际写。
9. **测试锚说明**：
   - `_test_entry_premise` 基线红实测失败点是 I1 的 policy 臂清单 `factorCheckArmActivate` deepEqual（T325/新臂），不是模板/版本锁；spec 写「I1 主包锁过期」方向对，可补具体断言。
   - `_test_backtest_token_filter` D7 与 F8 是同一个 5 件导出 regex 的陈旧锁；D7 先失败导致 F6/F7 之后的 F8 未达。spec 已登记，无需改。
10. **`§5.2.1` 被卖过滤拦截行**：spec 未列 `tokenSymbol`/`chain`/`confidence:0` 等？已列主要；如需严格行比较建议把 `TradeSignal.toDatabaseFormat` 全键（含 `token_symbol` 由 token.symbol 传入、`gmgn_security_raw_data:null`、`gmgn_token_info_raw_data:null`）写明。
11. **`§4.4` 硬出口/强平扫描遍历顺序**：`_getAllHoldings()` 返回 `portfolio.positions.values()` 插入序（买成交顺序）；`_scanHoldingsStopLoss`/`_scanStalledSellLegs`/`_scanBurstCooldown`/`_scanPremiseExit`/`_forceSellAllRemaining` 的循环顺序依赖该 Map 插入序。spec 未明说，Rust 须用保序容器复刻（否则同 tick 多持仓卖出顺序/信号顺序可能不同）。建议补一句。
12. **PM 内部 `getTokenBlockchain` 返回 `'bnb'`** 已在 B5；若 Rust 仅按输出对比可注「不输出」。
13. **`§11.3` 主包「含全部 29 类型绑定腿」** 依 DB 现状可能不成立（无法本地核实）；spec 已有「缺失类型按注册表 condition 生成合法最小买腿」兜底，建议把它写成必做（不依赖主包现状），并登记生成规则/ID。
14. **spec-B §2.10/§5.5 的 sidecar/TickCache 纯逻辑层不绑 tokio** 与 `Async runtime` 分工合理；但 §5.4.3 item 4 日志 echo 受 `Logger._consoleEchoDisabledFor` 同 inode 规则影响（runner 的 out 与 log 不同文件时 echo 生效），实现时勿无条件双写 stdout 到同 log 文件。

---

## 4. Fixture / 对拍注入与切片可实施性评估

**总体**：spec-A §7.3 的 fixture schema 与 spec-B §2.11/§3.9/§4.6/§5.5 的 `bt.*` fixture 设计覆盖面较好（DB query 指纹→响应、cache 目录字节、logs/must、metrics/counters、rosters、clock/id 序列），多数纯函数/状态机/统计/runner 协议可零 DB 落地。**但独立对拍当前仍缺以下必须项**（与 B2/B3/B5/B7 对应）：

1. **确定性注入契约**：全局 `Clock`/`IdGenerator` trait 与字段级规范化表（至少覆盖 B2 列表）；`record.cjs` 的真实注入实现（Date/uuid/crypto）；统计排序用的 `executed_at`/`id` 固定策略（同值或单调序列）与保序规范化；内部 wall-clock 字段声明（TokenPool addedAt 等）。
2. **stats 读取录制**：`trades` 查询（分页/`order created_at`/同刻顺序/返回行）与 `experiments` update（status/config/stats）纳入 `dbScript`，并给 fake DB 的 order/range 语义 + 行序规则；对 >1000 行/同刻 tie 要么录制实际顺序要么按裁定处理并登记。
3. **并发/顺序**：窗口 token_create 左右半 absorb 完成序/entries 序；graduation 同 ts 行序；`_mapPool`/Promise 失败赢家；所有「规范化」fixture 的逐臂期望由真实 JS 运行录制（不得手算）。
4. **输出 metadata/行完整形状**：补 B5 的 `factors`、`stopped_at`、multi-buy `buyPrice`、snapshot metadata；并补 `trade.metadata` 全键 fixture（buy/sell/硬出口/强平/毕业）与 `signal.metadata` 全键（含 `tokenCreateTime/narrativeCall/narrativeLeaderCheck/preBuyCheck*/gmgnCheck` 等即使为 null 的键——注意非 signalGate 腿也会写预检查 metadata，见 `BacktestEngine.js:3660-3695`）。
5. **停用链验收**：fail-fast 配置矩阵的拒绝 fixture（每个禁用字段/模块版本/legacy 条件各一正一负；纯因子代 + 模块关路径零调用断言；默认无 legacy 配置不误拒）；FA 叙事/GMGN 投影默认键继续由 M1 fixture 覆盖。
6. **切片 M2-T1..T9 可实施性**：
   - T1/T2/T4/T7/T8 基本可独立开工；T3 需去掉叙事/sameName/sniper 实现要求（改 fail-fast/零调用）。T5/T6 需先明确共享 `_resolveStrategyPack`/Abstract 编排归属（B7-2）并去停用链；T5 依赖 M3 门层/点位类型/TPA；T6 依赖 M3 卖过滤/点位/stall/burst/premise/hard-exit；可用接口 trait + 录制 oracle 开发单测，但**最终 Gate 需真实 M3/M5 端到端**。
   - T7 的 PM/TokenPool/entities/统计需提前落纯模块（M5 复用）已写入 §9.2；建议在 spec 明确 `richer-engine::ledger`/`token_pool`/`abstract` 的 crate 归属与 M5 契约版本，避免双份漂移。
   - T8 闸门/ENGINE=rust 需以 RN-OQ-1/2/3/9/11 等裁定为前提；spec 已有 OQ 清单，但至少需明确**默认 ENGINE=js、rust fail-loud 不回退、Rust 自证版本+日志锚**，否则并行切换不可验收。
   - T9 需补：全量 29/7/119/490 的具体 fixture 覆盖映射（或引用 M3 fixture 清单 + 覆盖声明 schema）与差集脚本；`replayYield/perf` 排除比较；warm/frozen 双模式；真实 M3/M5 与 M1-T4 就绪门。
7. **fixture 文件/规模**：真实样本 2.99MB/16MB 解压建议按 fixture-index 引用 182 路径 + 本地小样本；gzip 压缩字节按解压 payload+meta 语义比对（spec-B TC-OQ-1 已写）。建议固定 182/宿主 TZ/ICU 环境记录或把 `localeCompare`/无时区日期解析 tie 场景限定为带偏移 UUID。

---

## 5. 未决风险

1. **Lead 裁定落地后的 spec 一致性**：B1/B2/B4 修订会牵动 §1.2/§6.2/§7/§9/§10/§11/§12 多处与 spec-B 的 OQ 表；修订后建议再由 QA 做一次定向复核（重点检查 fail-fast 矩阵、Clock/Id 注入表、quirk 清单、切片 T3/T5/T6/T9），无需重审全部主体公式。
2. **M1-T4 / M3 / M5 依赖**：M2-T5/T6/T9 验收受 M1 FA 全量（490 键/trigger map/持仓/名单注入）、M3 门层/点位/卖过滤与 M5 账本/基类成熟度影响；开发期 oracle stub 不能替代最终 Gate 端到端对拍。需在任务卡明确依赖门，否则 M2 可能「用 stub 绿」而实际未对拍。
3. **stats/DB 顺序不确定性**：`ExperimentStatsService.getTrades` 仅按 `created_at` 排序分页，同刻 + >1000 行在 Postgres 行序无契约；Rust/JS 同库同查询仍可能跨运行不同。若不在 fixture 固定行序/或改确定性 sort key（需用户/Lead 裁定 divergence），大交易量实验 stats 逐位对拍有假阴性风险。`tmp-round-pnl` 1e-8 vs 1e-11 尘阈值分歧（spec-B ST-OQ-5）也仍待用户裁定。
4. **窗口 token_create 正常模式顺序**：不固定并发吸收序时，sidecar entries 序→`_tokenMeta` 序→日志/批查询顺序不可严格对拍；需 B3 协议或 Lead 批准确定性排序 divergence。
5. **宿主环境差异**：`localeCompare`（ICU/locale）、无时区 ISO 的本地时区解析、Node zlib 版本（gzip 字节）、`flap-p0-fit-cache-v1.jsonl` 并发写/cwd 依赖——均应在 182 环境与 fixture 中固定或显式声明非比较字段；FA 输出 bit-identical 声明需在实测中验证（尤其多进程写同一 cache）。
6. **`_batchUpsert` 死代码、HourlyStats M6 归属、`--force` 重跑叠加旧行**：spec 已列 OQ（§12-20~23、spec-B WB-OQ-2/HR-OQ），不阻塞 M2 主体，但需 Lead 在任务卡落地以免误删/误判。
7. **JS 基线红**：`_test_backtest_keyset_paging` / `_test_backtest_token_filter` / `_test_entry_premise` I1 为测试锁陈旧；Rust 验收以真行为 fixture 为准，但需在 §11.4 继续保留「不得以 JS 红跳过该段」并说明重放范围（spec-A §11.4 已写）。

---

## 6. 结论与放行条件

**结论：NEEDS-FIX。** spec-A/spec-B 的主体语义、数值例、边界、缓存/写缓冲/统计/跑批器协议经源码逐行与 Node 探针核对，可作为实现基础；但以下 **7 项 blocking** 须在 rust-dev 开工与 fixture 录制前修正并由 Lead 签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | 停用服务 fail-fast 未写死（含 GMGN 纯适配/T3·T5·T6 迁移要求、oracle 测试冲突）；pointType/臂含 `active:false` 全迁与模块关行为未锁 | spec-A L52、L1119-1125、L1342-1345、L1366-1367、L1395-1396 |
| B2 | Clock/IdGenerator 确定性注入与规范化对拍仍是 OQ/建议；缺全局 trait 映射、字段规范化表、`record.cjs` 硬要求、内部墙钟字段声明 | spec-A L1163-1164、L1201-1202、L1231、L1294-1324、L1399-1400、L1346 |
| B3 | 录制输入清单漏 stats `trades` 读取；窗口/graduation 并发顺序、失败赢家、`replayYield/maxGapMs/duration/_perf` 观测字段、NaN/JSON 规则未闭环 | spec-A L1146-1167、L1171-1186、L1188-1233、L1217/L1222、L1064-1078；spec-B §4.1.1 |
| B4 | Case 通道及已知 quirk 默认复刻原则未写死（§12-7 仍推荐修复；多处 parity/修复并列）；缺 quirk 必测清单 | spec-A L364、L1362、L1401-1409、L1411、L1419；spec-B §8 |
| B5 | 输出行/metadata 事实错误：买入 trade metadata 漏 `factors`；failed 不写 `stopped_at`；`holding.averagePurchasePrice` 陷阱（实际取最后 `token.buyPrice`）；snapshot metadata 示例错误；PM `blockchain:'bnb'` | spec-A L836、L869、L939、L946、L981、L995、L1012-1020、L1027 |
| B6 | 回放失败退出码契约与 JS `main.js` 不符（JS 回放内部失败 exit 0），影响 runner RC/done strict 对比 | spec-B L1210（§5.4.3 item 1）；JS `BacktestEngine.js:2465-2468`、`main.js:175-179` |
| B7 | M2-T1..T9 切片/验收可实施性：T3/T5/T6 去停用链实现、`_resolveStrategyPack`/Abstract 归属、全量 29/7/119/490 具体覆盖映射与差集门、oracle stub 不得作最终 Gate 证据、M1-T4/M3/M5 就绪门 | spec-A L1292-1350、L1370-1389、L1397、L1420 |

> 建议修订顺序：先按 B1/B4/B6 固化 Lead 裁定与 JS 事实 → 再按 B2/B3 补确定性/录制契约 → 最后按 B5/B7 修行形状与切片清单。修订完成后做一次轻量复审（核对上述门项与新增 fixture id/字段表）即可放行 M2-T1 与 fixture 录制；**当前不建议带这些缺口派 rust-dev 或录 fixture**。

---

## 7. v2 复验（2026-12-24，commit `7f998320`）

- 复验对象：spec-A v2（`docs/rust-migration/specs/richer-backtest/backtest-engine.md`，1577 行，sha256 `bbb86e482a7f88ea6253e70fb3ea0734ebe70bb17903b2450fcf4738956b2883`，与协调消息一致，commit `7f998320`）；配套 spec-B v2（1623 行，sha256 `863f27e8ccc6d67cb16e1be09ec7ee63b4bf1f38f4d489f9d15723c079590dd4`，另有 `qa-m2-spec-review-cache-stats.md` 复验 PASS）。
- 基线核对：目标 JS/脚本相对 `093732b3` 仍 0 字节差异；复验时工作区 HEAD `cc785897`（spec-A 自 `7f998320` 后未再变）。
- 方法：逐项核对 B1–B7 对应正文（§2.7/§3.8/§4/§5/§6/§7/§9/§10/§11/§12）与 spec-B v2（§0.1/§2.1/§2.2/§2.9/§4.0/§5.4.3）；对照 JS 源码与零 DB Node 探针（重算 sidecar hash、PM/PortfolioTracker 时钟路径、`_persistFactorSellFilterSignal` / `_updateSignalStatus` 键集、WriteBuffer 构造）。只更新本报告，不改 spec/代码，不 commit。

### 7.1 v1 B1–B7 闭合复核

| 项 | v2 复核 | 核对证据（spec-A v2 行号 ↔ JS） |
|---|---|---|
| **B1** | **闭合**（1 处边界待 Lead，不阻塞） | §2.7 L332-369 写死：A#1 六字段（含 `cheatCheckCondition`）/A#2 四 config（含 baseConfig.preBuyCheck 不触发）/A#3 三 Jev 模块先于 `resolveModules`（无论 `signalGateReal`）/A#4 gang 三来源；B 时机/错误码 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`/violations/文案/扫描序/exit 1；C1–C5 允许路径（含模块缺席矩阵）与零调用断言；D 正反 fixture + 旧测试降参考。与 `config/default.json:415` 实测含 `preBuyCheck` 一致（不误拒）。`narrativePrefetchCondition`/默认关服务/`logMinLevel` 留 §12.2 #1/#8（非阻断）；`cheatCheckCondition` 比 Lead 原文四类更严，但与 Gate 0「legacy 条件链不迁」一致，建议放行时顺带确认。 |
| **B2** | **部分闭合（残余 R2、R5）** | §7.2 A L1203-1270 已写死 `ClockSite`/`IdKind`/trait/`ScriptedClock`/`ScriptedIdGenerator`/`ObservationOnly`/JS 录制 patch 与静态扫描；§5.4 L1103 与 §7.2 C 写死不做事后忽略、stats 三级排序逐位。**但** L1249 `_updateSignalStatus`/`SignalExecutedAt` 对 BacktestEngine 不成立（R2）；调用点表漏 PM 初始化/内部/PortfolioTracker 墙钟随机点（R5）。 |
| **B3** | **部分闭合（残余 R3、R6）** | §7.1 #23/#24（L1200-1201）补 stats trades 读取与 experiments 写回；§7.2 B（L1276-1281）给 `windowCreateTrace`/`graduationTrace`/`settleScript`/`promiseAllFailureWinner` 协议；§7.2 D（L1289-1295）NaN/-0/undefined/JSON 规则；§7.3（L1297-1346）fixture schema 与 `observation` 分离。**但** getTrades 查询形状与权威 spec-B §4.0 #4 冲突（R3）；fixture schema 顶层缺 `settleScript`/命名不齐（R6）。 |
| **B4** | **闭合** | §3.8 L631-668 quirk 必测清单（Q-CASE-1/2、Q-ABSORB-ORDER、Q-GRAD-TIE、Q-PROMISE-WINNER、Q-BUY-PRICE、Q-BUY-META-FACTORS、Q-PM-FEE、Q-SNAPSHOT-ZERO、Q-STATUS-FAILED、Q-REPLAY-FAIL-EXIT、Q-WB-OFF 等 30 项）；§7.2 C L1285 默认逐位复刻+禁止顺手修+divergence 流程；§12.2 #2 待裁修复默认 parity；旧测试降参考。 |
| **B5** | **原 5 项闭合；新增残留 R1、R4（及 R2）** | 原项全部修正：trade metadata `factors`（L1048/L999/L1376）、failed 不写 `stopped_at`（L1082）、无 `averagePurchasePrice`/`buyPrice` 回落 `token.buyPrice`（L885 等）、snapshot metadata 三键 `"0"`（L1072-1074）、PM `blockchain:'bnb'`（L992/L1285）。**但** §5.2.1 L1035 新增「被卖过滤拦截行全键」metadata 列错（R1，且与 L1039 自相矛盾）；§5.3 L1091 写缓冲构造/opts 失实（R4）；§7.1 #18/L1249 的 signal `metadata.executed_at` 失实（R2）。 |
| **B6** | **闭合** | spec-A §1.4 L102-112 三态退出码（启动/锁 fail-fast exit 1；回放内部失败 catch 不 rethrow → exit 0、status=failed、无 stats/无「收益统计已写入」；成功 exit 0）；spec-B §5.4.3 #1 同步修正；与 `BacktestEngine.js:2465-2468`、`main.js:175-223` 一致。 |
| **B7** | **主体闭合（受 R3、R4 影响）** | §9.2 L1442-1456 就绪门（M1-T4/M3/M5 硬门）+ Wave1~3 + oracle stub 仅开发期；§10 L1458-1480 T1–T9 去 legacy（T3/T5/T6 改 fail-fast/零调用，T9 真实 M1-T4+M3+M5 端到端 Gate）；§6.3 L1159-1165 coverage schema（29/7/119/490 差集=0，产出 `coverage-matrix.json`）；§1.2/§9.1 明确 `richer-engine::abstract/ledger/token_pool/entities` 共享归属。**但** T7/§5.3/§5.4 仍引用 R4（WriteBuffer opts）与 R3（getTrades 查询形状）的失实文本，须随 R3/R4 对齐。 |

### 7.2 剩余阻断（R1–R4）

#### R1（B5 残留）§5.2.1 L1035「被卖过滤拦截行」metadata 键列表错误

- spec-A v2 L1035 写 metadata 全键：`{execution_status:'blocked', execution_reason, factorSellFilter, strategyId, strategyName, price, currentPrice, profitPercent, buyPrice, holdDuration, sellPercentage, [cardTrade], [stallClose], [sellPointType], [sellGateLayer], [sellDebounce?]}`。
- JS 实测（`src/trading-engine/core/AbstractTradingEngine.js:2993-3022`，`_persistFactorSellFilterSignal`）：`metadata: { execution_status:'blocked', execution_reason, factorSellFilter, strategyId, strategyName, price, currentPrice, profitPercent, ...(stallCtx ? {stallClose} : {}), ...(res.pointType ? {sellPointType} : {}), ...(res.gateLayer ? {sellGateLayer} : {}) }`。**没有** `buyPrice`/`holdDuration`/`sellPercentage`/`cardTrade`/`sellDebounce`；`TradeSignal.toDatabaseFormat`（`TradeSignal.js:56-73`）亦无 `executed_at` 列。同节 L1039 自己给出的列表才是正确的（8 必选键 + 3 可选段）。
- 影响：Rust 若照 L1035 实现/录 fixture，blocked SELL 行 metadata 多 5 键，严格行比较/信号页归因全错；且 L1035 与 L1039 自相矛盾，实现者无法判定权威。
- **期望修正**：删除 L1035 中 `buyPrice, holdDuration, sellPercentage, [cardTrade], [sellDebounce?]`，与 L1039/JS 对齐；补 blocked 卖信号行 metadata 全键 fixture 断言（含「无 buyPrice/holdDuration/sellPercentage/cardTrade/sellDebounce」）。

#### R2（B2/B5 残留）§7.2 A L1249 `_updateSignalStatus`/`SignalExecutedAt` 对回测为死站点，§7.1 #18 同错

- spec-A v2 L1249：`_updateSignalStatus | newMetadata.executed_at = new Date().toISOString() | clock.now_iso(SignalExecutedAt) | 是（signal metadata）`；L1195（§7.1 #18）亦把 `signal metadata.executed_at` 列为必须注入的关键落库字段。
- JS 事实：`newMetadata.executed_at = new Date().toISOString()` 只存在于基类 `AbstractTradingEngine._updateSignalStatus`（L885-948，L948），但 **`BacktestEngine` 完整覆写 `_updateSignalStatus`（`BacktestEngine.js:4752-4761`）且从不调用基类**；覆写只写 `{executed: status==='executed', metadata:{execution_status, execution_reason?, execution_error?}}`，注释 L4750 明确「基类墙钟 executed_at 不带」。`TradeSignal.toDatabaseFormat` 也不含该列。故回测路径 `SignalExecutedAt` 永不消费，signal metadata/行无 `executed_at`。
- 影响：`clockScript` 按「每 site 消费数=脚本数」断言会要求一个不存在的消费（或诱导实现者错误写 `metadata.executed_at`），fixture exact expect 会多字段。
- **期望修正**：L1249 删除该行或标注「Base/live 路径有效；BacktestEngine L4752 覆写不消费，`SignalExecutedAt` 在回测 `allowUnused`/不在必填脚本内，回测 signal 不得写 `metadata.executed_at`」；L1195 移除 `signal metadata.executed_at`；补 fixture 断言 blocked/executed signal 均无该键。若枚举保留供 M5 复用，须在 `ClockSite` 注释明示非回测站点。

#### R3（B2/B3/B7 权威一致性）§5.4 L1102 与 §7.1 #23 L1200 的 `getTrades` 查询形状与权威 spec-B v2 §4.0 #4 冲突

- spec-A v2 L1102：`ExperimentStatsService.getTrades(expId)` 分页查询 `.order('created_at',{ascending:true})`（**无次级 order** …），并要求「必须录制进 fixture（§7.1 #23），Rust 必须真实执行该查询」；L1200 同写法（「无次级 order」）。
- 权威 spec-B v2 §4.0 #4（L824-829）：严格对拍默认查询形状为**确定序** `.order('created_at',{ascending:true}).order('id',{ascending:true}).range(offset, offset+999)`（逻辑 `ORDER BY created_at ASC, id ASC`）；JS 现行源码缺 id tie 为**已登记 divergence**，fixture 保证同刻行不跨页；不得擅改 JS。spec-B §4.1.1 L846-853 描述 JS 现行形状（源码说明）。
- 影响：spec-A §5.4 前句声明「权威在 spec-B，本文件不重复展开」，随后又重述旧形状为强制契约；Rust 实现者/录制器/`dbScript` query fingerprint 面临两套形状（Rust 算 `(created_at,id)` vs JS 录制按 `created_at`），严格对拍可能判 query 形状不符；跨页同刻行顺序风险被重新引入。
- **期望修正**：spec-A L1102/L1200 改为引用 spec-B §4.0 #4 的严格对拍默认 `(created_at ASC, id ASC)`，注明 JS 现行无 id tie 为已登记 divergence、fixture 同刻不跨页、录制器按 JS 实际查询形状记录并在 compare 允许该已登记差异（或以确定序 oracle 为比较基准）；不得把 `created_at` 单序写成 Rust 必须实现形状。同步核对 §7.3 `dbScript` query 形状指纹规则。

#### R4（B5/B7 新事实错误）§5.3 L1091 WriteBuffer 构造方式与配置 opts 失实

- spec-A v2 L1091：`enabled 且 new BacktestWriteBuffer(client, logger, opts) 时懒建；_writeBufferEnabled 传 opts 来自 backtest.dbWrite*/signalUpdateConcurrency（数值归一化按权威 §3.1）`。
- JS 事实：`BacktestEngine.js:1073-1075` 在 `_initializeDataSources` 第 7 步**无条件**构造 `this._writeBuffer = new BacktestWriteBuffer(supabase, this.logger)`（不传 opts、不 lazy；随后才置 `_writeBufferEnabled = experimentConfig.backtest?.writeBufferEnabled !== false`）。`BacktestWriteBuffer` 构造支持 `opts.dbWriteMaxAttempts/dbWriteRetryBaseMs/signalUpdateConcurrency`（默认 4/500/8），但引擎从不传 opts；全仓 grep 仅单测 `test/_test_backtest_write_buffer_async.cjs` 使用 opts。`backtest.dbWrite*`/`signalUpdateConcurrency` 不是任何 JS 配置键（`config/default.json`/引擎/scripts 均无）。
- 影响：Rust 会新增 JS 不存在的配置开关（fixture config 若带出即差异）；「懒建」与 JS 无条件构造不一致（虽构造无副作用，仍是错误契约）；与 spec-B §3.1（opts 仅构造参数/默认值）口径不符。
- **期望修正**：改写为「initialize 无条件 `new BacktestWriteBuffer(client, logger)`（无 opts；默认 4/500/8）；`_writeBufferEnabled` 独立判定；引擎不读 `backtest.dbWrite*`/`signalUpdateConcurrency`；opts 仅测试/宿主显式注入可传，若 Rust 暴露 opts 只作内部/测试参数，不得映射为实验配置键（映射须 divergence+Lead）」。

### 7.3 非阻断残留（建议随 R1–R4 同批修正，不单独阻塞）

- **R5（B2 调用点表遗漏 PM/内部墙钟）**：§7.2 A L1250-1252、L1262-1263 覆盖不足，而 §7.2 L1270 规定「未列出的新墙钟/随机调用=违规」、L1224 录制器「未映射调用=报错」。回测 initialize 必触发但未列出的调用点：
  - `PortfolioManager.createPortfolio` L137 `now = _getCurrentTimestamp()` → portfolio.metadata.createdAt/updatedAt、createdAt/lastUpdated（`_getCurrentTimestamp` L110-112 在 `timeAdapter` 未设时调 `Date.now()`；BacktestEngine 从不调 `setTimeAdapter`）；
  - `createPortfolio` L162 → `PortfolioTracker.createSnapshot` L100 `metadata.backtestTime || metadata.historicalTime || Date.now()`（portfolio.metadata 无 backtestTime → `Date.now()`）与 `generateSnapshotId` L420 `snapshot_${Date.now()}_${Math.random()...}`（persistenceEnabled=false 仅内存）；
  - `executeTrade` 内部 trade `timestamp: this._getCurrentTimestamp()`（PM L687）、`recordTrade` `timestamp: trade.timestamp || Date.now()`（L644）、多处 `portfolio.lastUpdated=Date.now()`（L404/646/896/910/1098 等）；
  - `_persistFactorSellFilterSignal`（Abstract L3020）`createdAt: new Date(Number.isFinite(nowTs) ? nowTs : Date.now())` fallback。
  建议在表里补 `ClockSite` 或明确标 `ObservationOnly`/Rust 可省略内部未落库对象；否则干净的 `clockScript` 录制也会因未映射调用失败。
- **R6（fixture schema/编号一致性）**：§7.3 L1317-1344 规则要求 `settleScript` 为对应 fixture 必需，但顶层 JSON 骨架无该字段（仅 `dbScript` 里 `op:"settle"` 示例）；§7.2 B L1278 用 `failureWinner:{taskId,...}`，§7.3 L1319 用 `promiseAllFailureWinner:{winnerTaskId,...}`；§5.3 L1093 引 `§3.8 Q-WB-1`，实际 §3.8 表 ID 为 `Q-WB-OFF`（L657）。建议统一名称并补顶层字段。
- **R7（spec-B hash 样例仍自相矛盾；spec-A §12.2 #5 已列为权威跟踪）**：spec-B v2 L147-152 的 `1760054400000/1760227200000` 实为 2025-10-10/12 UTC（实测 scope `win-20251010t000000000z_20251012t000000000z` → token `770c1663a2d10e2c`、graduation `8966e7876d29ab29`）；文中 `win-20261010…` + `86b9d44e…`/`9304c1d9…` 需 2026 ms（`1791590400000/1791763200000`），其中 `9304c1d9…` 是「2026 scope + 2025 ms」混合的不可达值；统一 2026 输入时 graduation 应为 `2e6d2ca24219e4a6`。建议 spec-B v2.1 改成一致样例。spec-A 已声明不在本文件改权威，故不列 R1–R4。
- **R8（文案）**：§5.2.5 L1083 仍留问句「成功/异常? 成功则…；异常只 warn…」；建议改确定陈述（`updateConfig` 返回 `success===false` 仅 warn 不更新内存，成功才替换 `this._experiment.config`，异常同样 warn 且不更新）。

### 7.4 v2 最终结论

**FAIL（NEEDS-FIX）：B1/B4/B6 已闭合，B2/B3/B5/B7 主体闭合但仍有 4 项残余阻断（R1–R4）**，全部为文档/契约级修正，不涉及主体算法、公式、切片重排或代码改动；R5–R8 非阻断，建议同批处理。

| 阻断 | 位置 | 一句话 |
|---|---|---|
| R1 | spec-A §5.2.1 L1035（对照 L1039） | blocked 卖信号 metadata 多列 `buyPrice/holdDuration/sellPercentage/[cardTrade]/[sellDebounce?]`（JS 无，自相矛盾） |
| R2 | spec-A §7.2 A L1249、§7.1 #18 L1195 | `_updateSignalStatus`/`SignalExecutedAt` 在 BacktestEngine 覆写中不消费，回测不写 `metadata.executed_at` |
| R3 | spec-A §5.4 L1102、§7.1 #23 L1200 vs spec-B §4.0 #4 L824-829 | `getTrades` 严格对拍形状应为 `(created_at ASC, id ASC)`；JS 现行无 id tie 是已登记 divergence，spec-A 重述旧形状为强制要求 |
| R4 | spec-A §5.3 L1091 | JS `BacktestEngine.js:1073-1075` 无条件 `new BacktestWriteBuffer(supabase, this.logger)` 无 opts，不存在 `backtest.dbWrite*`/`signalUpdateConcurrency` 配置键，非懒建 |

- 放行条件：修正 R1–R4（建议一并处理 R5–R8）后做一次定向复核即可放行。**R1–R4 修正前，不应按当前文本实现该 4 处，也不应录制 blocked 卖信号行 / signal executed_at / getTrades 读取 / WriteBuffer 配置相关 fixture**；B1/B4/B6 与其余主体契约已足以支撑切片设计与 fixture 方案准备。
- 说明：v1 的 7 项原阻断（B1–B7）主体已在 v2 闭合；v1 §3 非阻断勘误第 1、3–5、7–9、11–14 项已核实落地；第 2 项（spec-B hash 样例）与第 6 项（§5.2.5 问句）仍残留（R7/R8），第 10 项（blocked 行键集）v2 补全时改错为 R1。本次 FAIL 不代表主体重审，而是 4 处轻量文本修正未闭合。

---

## 8. r3 定向复验（2026-12-24，commit `87d2bc7a`；最终结论）

- 复验对象：
  - spec-A r3：`docs/rust-migration/specs/richer-backtest/backtest-engine.md`，1592 行，sha256 `432d50769d462a35e922bff43cdb056e390dc250d60cc822c35bbeb7c6592e07`（与协调消息一致），commit `87d2bc7a`；
  - spec-B v2.1：`docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md`，1635 行，sha256 `663febc26694811986d71ff23180308183c043e73ea72188c98c44534b98b0ad`，commit `f6f7ce05`。
- 基线：JS/脚本相对 `093732b3` 仍 0 字节差异；HEAD `87d2bc7a`。方法：逐项核对 r3 diff（40+/25−）与 spec-B v2.1 diff（32+/20−），对照 JS 源码与 Node 复算（hash、PM/PortfolioTracker、WriteBuffer、`_persistFactorSellFilterSignal`/`_updateSignalStatus`）；只更新本报告，不改 spec/代码，不 commit。

### 8.1 R1–R4 阻断闭合复核

| 阻断 | 结果 | 核对证据（spec-A r3 当前行号 ↔ JS） |
|---|---|---|
| **R1** blocked 卖信号 metadata 键集 | **闭合** | L1036 已改为 `{execution_status, execution_reason, factorSellFilter, strategyId, strategyName, price, currentPrice, profitPercent, [stallClose], [sellPointType], [sellGateLayer]}`（8 必选 + 3 可选），并明确「无 `buyPrice/holdDuration/sellPercentage/cardTrade/sellDebounce`；fixture 断言 absent」；L1040 同款；与 `AbstractTradingEngine.js:2993-3022` 逐键一致。全文已无旧 5 键组合残留（L1050 为正常卖 trade metadata，非 blocked 行）；§11.2 L1539 同步声明。闭合。 |
| **R2** `SignalExecutedAt` 死站点 / signal metadata.executed_at | **闭合** | L1210 `ClockSite` 注释明示不含 `SignalExecutedAt`（BacktestEngine 覆写 L4752-4761 不写；M5 若需 live 路径另定义站点）；枚举 L1212-1224 已删 `SignalExecutedAt`；L1253 表行写明「无 Clock 调用 + 回测 signal metadata 恒无 `executed_at`」；L1196（§7.1 #18）已移除 `signal metadata.executed_at`；L1030 与 L1355（exact expect 规则）均要求 fixture 断言 signals metadata 无 `executed_at` 键。全文无其他旧引用。与 `BacktestEngine.js:4752-4761`、`TradeSignal.js:56-73` 一致。闭合。 |
| **R3** `getTrades` 查询形状/权威冲突 | **闭合** | L1103、L1201（§7.1 #23）均改为权威 spec-B §4.0 #4 严格对拍默认 `.order('created_at').order('id').range(...)`，并注明 JS 现行 `.order('created_at')` 为已登记 divergence、不得擅改 JS、fixture 同刻行不跨页、录制器按 JS 实际形状记录且 compare 允许该 divergence/以确定序 oracle 为基准；L1327 `dbScript` 示例已用 `tradesStats:created_at_id:offset0` + shape `order [[created_at,asc],[id,asc]]`；L1358 同步。spec-B v2.1 §4.0 #4（L825-826）、§4.1.4（L857）、§4.8（L1123）/§8（L1570）一致；`getTrades` 读页仍要求真实执行（不得换内存账本）。闭合。 |
| **R4** WriteBuffer 构造/opts 失实 | **闭合** | L1092 改为：`initialize` 第 7 步**无条件** `new BacktestWriteBuffer(supabase, this.logger)`（不传 opts、非懒建；默认 4/500/8；引擎从不传 opts），随后 `_writeBufferEnabled` 独立判定；明确「不存在 `backtest.dbWrite*`/`signalUpdateConcurrency` 配置键」；§11.2 L1539 同步。实测 JS `BacktestEngine.js:1073-1075` 与 `BacktestWriteBuffer.js:51-62` 一致（opts 仅 `test/_test_backtest_write_buffer_async.cjs` 使用）；全文无「懒建 WriteBuffer」或旧 opts 来源残留（L547 为 TickCache 懒建，非 WriteBuffer）。闭合。 |

### 8.2 R5/R6/R8（及 R7）非阻断残留闭合复核

| 项 | 结果 | 核对证据 |
|---|---|---|
| **R5** PM/PortfolioTracker 墙钟与随机调用点遗漏 | **闭合** | L1212-1224 `ClockSite` 新增 `PmInitNow`、`PmTradeTimestamp`、`PmRecordTradeFallback`、`PmPortfolioLastUpdated`、`PmPositionLastUpdated`、`PmInternalNow`、`TrackerSnapshotTime`、`TrackerSnapshotIdTime`、`SellFilterSignalCreatedAtFallback`（新增位于 L1215-1217）；`IdKind` 新增 `SnapshotSuffix`（L1230）。L1254-1263 表逐项补齐：`createPortfolio` L137（PmInitNow）、`PortfolioTracker.createSnapshot` L100（TrackerSnapshotTime）、`generateSnapshotId` L420（TrackerSnapshotIdTime+SnapshotSuffix）、`executeTrade` 内部 trade L678/L687（PmTradeTimestamp）、`recordTrade` L644/L646（PmRecordTradeFallback/PmPortfolioLastUpdated）、portfolio.lastUpdated（L404/646/896/910/1098）、PM 其余 catch-all（PmInternalNow）、卖过滤拦截 fallback Abstract L3020（SellFilterSignalCreatedAtFallback）；与 JS 源码 `/src/portfolio/core/PortfolioManager.js`、`/src/portfolio/trackers/PortfolioTracker.js` 行号核对一致。L1238 录制器专门规则：PM/Tracker 栈必须映射（未映射仍报错），这些内部不落库站点按 `ObservationOnly`/`allowUnused` 处理（可消费脚本或省略内部 tracker 快照，但不得调系统钟/随机）；L1323-1324 fixture schema 已含 `PmInitNow`/`TrackerSnapshotTime`/`SnapshotSuffix`；L1357 消费断言明确例外。闭合。（行文小注：L1254 「失败 also L802」实为 catch→`recordTrade(failedTrade)` 复用原 timestamp，已由 `PmRecordTradeFallback` 行覆盖，仅措辞非行为错误。） |
| **R6** fixture schema/编号一致性 | **闭合** | L1329-1331 顶层新增 `settleScript` 数组，`dbScript` 示例不再含 settle op；L1289 与 L1334 统一 `promiseAllFailureWinner:{groupId,winnerTaskId,error,settleOrder}`（`failureWinner` 仅 L1359 说明性「不用 failureWinner」）；L1359 明确协议字段为顶层 `settleScript` + 统一名；L1094 引用改为 `Q-WB-OFF`，全文无 `Q-WB-1`。闭合。 |
| **R8** §5.2.5 问句 | **闭合** | L1084 已改确定陈述（`updateConfig` 返回 `success===false` 仅 warn 且不更新内存；成功才替换 `this._experiment.config=merged`；抛异常同样只 warn 且不更新），全文无残留问句。 |
| **R7** spec-B hash 样例（跟踪项） | **闭合（spec-B v2.1）** | spec-B v2.1 L148-154 统一改为 2026 输入 `start=1791590400000`/`end=1791763200000`、scope `win-20261010t000000000z_20261012t000000000z`；Node 独立复算：token-meta `86b9d44ec6a0ec86`、addrDigest `dcc44f3f…`、graduation `2e6d2ca24219e4a6`，与正文一致；旧 `9304c1d9…` 已删并留校正说明；§7 单测 6（L1467）与 §10 v2.1 记录（L1628）同步。 |

### 8.3 可选文案清理（非阻断，不阻塞放行）

1. spec-A 头 L3 仍标「修订版 v2 … 待 QA 复审」，未随 r3 更新版本号/状态；§12.2 #5（L1584）与 §7 T4（L1413）仍把「§2.1 hash 日期/ms 示例」列为 spec-B 跟踪项，而 spec-B v2.1 已修正——建议顺手清理，避免读者误以为 hash 仍错。
2. spec-A L1254 的「失败 also L802」可改成「失败走 catch→`recordTrade(failedTrade)`（复用 trade.timestamp）」，纯措辞。

### 8.4 r3 最终结论

**PASS**（无剩余阻断）。

- §7.4 的 4 项阻断 **R1–R4 全部闭合**；非阻断残留 **R5/R6/R8 闭合**，**R7（spec-B hash 样例）随 spec-B v2.1 闭合**；R1–R4 修正未引入新的事实错误或跨 spec 冲突，权威边界与 spec-B v2.1 一致。
- 原有 v1/v2 已闭合项（B1–B7 主体、M1-T4/M3/M5 就绪门与真实端到端 Gate、coverage 差集门）保持不变。
- 放行建议：可进入 M2 切片实施与 fixture 录制（按 spec 既有 Gate 0 fail-fast / 真实 M1-T4+M3+M5 端到端验收条件执行）；§8.3 文案清理可选，不必再次复审。

（完）
