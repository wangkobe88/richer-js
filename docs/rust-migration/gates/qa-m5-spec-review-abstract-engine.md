# QA 预审报告：M5 `abstract-engine-mechanisms` spec

- **审阅人**：rm-qa（独立预审）
- **日期**：2026-12-24
- **审阅对象**：`docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md`（1691 行，sha256 `448ac947e792e568deb3438a5953b85b8c65c39f2db758b838e76897bd4e695b`，审阅时 HEAD `afa748f6`）
- **JS 语义基线**：`093732b3`；审阅对象文件相对该基线的 diff 为空（`git diff 093732b3 -- src/trading-engine/...` 核对）
- **方法**：逐行对照 JS 源码、Node 零 DB 探针复测数值/键集/状态机、重放 `_test_*.cjs`、跨 spec 契约核对（M1 core/strategy、M2 backtest、M3 analysis）
- **范围约束**：本报告只创建本文件；未修改 spec/代码；未 commit

---

## 0. 结论

**NEEDS-FIX**。

Spec 对交易引擎机制的覆盖面很高：构造/配置表、31 步 initialize、买路径 23 步、统一门层编排、卖路径 7 门与确认窗、9 类硬出口、止损/扫描/毕业/外盘接管、virtual/live 执行差异、TokenPool/PM/entities、手工队列锁、恢复路径等均与 JS 源码一致，数值探针也全部复现。但仍存在 **11 项 blocking**（其中 4 项会导致 Rust 实现方向性错误或 Gate 0 与 M2/M3 契约冲突），以及若干精度/勘误项。当前状态不可直接进入实现。

### 0.1 Blocking 总览

| 编号 | 主题 | spec 位置 | 严重度 |
|---|---|---|---|
| B1 | 「模块全缺席允许」与「统一门层恒启用/旧链不迁」自相矛盾，且与 M2 §2.7 C3 矩阵冲突 | L361 / L401 / L472-478 / L648 / L653 / L707 | 高（方向性） |
| B2 | Lead OQ 裁定未落入 spec；Gate0 检测面/路径不完整且有错误路径；与 Backtest §2.7/§12.2 存在已证张力 | L391 / L474-478 / L1386 / L1670-1677 | 高 |
| B3 | M3 已落盘 Gate0 helper/错误码未复用，OQ-M5-4 与 M3 §5.3 冲突；判定谓词写成「v1」而非「非 v2」 | L361 / L1673 | 高（跨 spec） |
| B4 | `start()` / `_runMainLoop` 被写成「恒不返回」；JS 实际立即 resolved，启动流程依赖此语义 | L287 | 高（生命周期） |
| B5 | `TxSeenSignal` 方法名写错（`waitForTransaction` 实为 `waitFor`） | L1277 | 中（接口） |
| B6 | 做市类型列表/数量写错：`SLAM_NO_COVER_TYPES` 实为 10 项（spec 写 3），post-fill 类型集合实为 13 项（spec 写 6） | L910 / L1415 | 中 |
| B7 | `saveToken`/`narrative_material_id` 语义错误：JS 会自动提取并写列；错误处理为内部 catch 返回 bool，`_handleNewToken` 不因 false 提前返回 | L1192 / L1196 / §12 | 中 |
| B8 | 测试基线表不实：表 46 行（43 绿 3 红）而非声称 47 文件/44 绿；三处红因描述不准确；漏列 3 个相关红测试与大量相关绿测试 | L1490-1543 / L1691 | 中 |
| B9 | 共享契约/模块路径/依赖方向/切片归属缺失或冲突（`factor_adapter` 完全缺位；M2 已规划 `abstract::*`；M2/M5 双写 TokenPool/PM/entities；依赖「或反向」；preBuy reason 不一致） | L1287 / L1594 / L1609 / §15 | 高（跨 spec） |
| B10 | 外部注入 trait 清单不完整；fixture 方案仅文件名，缺可执行协议/schema/harness，T3-T7/T9 验收不可复用 | §11.1 / §13.3 | 高（验收） |
| B11 | 平台未知处置自相矛盾（L328 写 unknown → fail-fast，表内公式/E1/JS 均为回落 fourmeme） | L328 / L471 | 中 |

---

## 1. 独立验证记录

### 1.1 测试基线重放

命令：逐个 `node test/_test_*.cjs`（零 DB/零网络），结果存 `/tmp/m5_test_results.txt`。

**spec §14 表内文件实测（共 46 个文件，不是 47）**：

- **43 个 rc=0**
- **3 个 rc=1**：`_test_entry_premise`、`_test_gmgn_prebuy`、`_test_token_pool_buytime`

**三红实测失败原因（与 spec 描述逐字对照）**：

1. `_test_entry_premise`（spec L1504 写「多 3 臂/少 2 臂」）：
   - 实际失败为 I1：`DEF.POLICY.factorCheckArmActivate`（34 项）vs 注册表 `earlyPolicy`（35 项）。
   - `DEF` 多 `mm_reg_launch_bundle_cluster_dom`，少 `confirm_age_stale`、`mm_early_same_wallet_roundtrip`；`mm_small_bundle_share_high`、`mm_post_peak_small_buy_dominant` 顺序也移位。
   - 结论：红是注册表快照陈旧，但 spec 的「多 3 臂/少 2 臂」不精确，无法据此复核。
2. `_test_gmgn_prebuy`（spec L1531 写「E9 页面模板 `?v=505` vs 期望 `?v=460`」）：
   - 实际测试断言期望 `?v=505`（test 消息里 label 写 460），而 `src/web/templates/experiment_signals.html:467` 当前是 `?v=531`。
   - 结论：是模板版本锁陈旧；spec 的 505/460 两值都与实际断言/模板不符。
3. `_test_token_pool_buytime`（spec L1541 写两处源码锁陈旧，行为 T1-T3 通过）：
   - T3：测试正则找 `buyPrice: buyPriceUsd`，实际 `FourMemeWssTradingEngine._restoreHeldTokenPoolState`（L6662）是 `{ buyPrice: bpu, buyTime }`。
   - T5：测试断言 `yAdjust: idx * 18`，实际 `src/web/static/js/experiment_signals.js` 是 `idx * 15`。
   - 结论：确为两处源码锁陈旧，但 spec 未写实际差异点；且「行为 T1/T2/T3 通过」中的 T3 字面为绿，与「源码锁失败」文案容易混淆。

**spec 表外、与 M5 直接相关的测试重放（重要：另有 3 个红）**：

| 测试 | 结果 | 失败摘要 |
|---|---|---|
| `_test_manual_trade_queue` | **rc=1** | 第 6 段 signal 终态 `executed/success` 失败 + `TypeError: row.result.tradeId`；stub `_factorAggregator` 缺 `markBoughtByPointType`（引擎 L5407 调用） |
| `_test_graduated_pcs_routing` | **rc=1** | 崩在引擎 L5513 `(this._tokenPool.getToken(...) || {}).platform`，stub 缺 `_tokenPool` |
| `_test_live_buy_amount_denomination` | **rc=1** | 15 通过 / 1 失败：T4b 重读 warn 断言 |
| `_test_trader_trades` | **rc=1** | 22/21（web 交易记录，相邻面） |

**spec 表外、已重放为绿、但应列入锚点的相关测试**（含通过数）：

`_test_sell_block_cooldown`（61/0）、`_test_live_hardening`（31/0）、`_test_live_dust_close`（27/0）、`_test_graduation_sell_and_anchor`（47/0）、`_test_async_signal_insert`（17）、`_test_buy_circuit_breaker`（24/0）、`_test_live_restore_point_type`（5/0）、`_test_live_record_trade_clamp`（17/0）、`_test_live_trade_row_lost`（6/0）、`_test_observation_signals`（44/0）、`_test_account_recheck_engine`（18/0）、`_test_gmgn_entry_check`（43/0）、`_test_live_dual_platform`（40/0）、`_test_live_executor_loading`（26/0）、`_test_pancake_v2_sell_quote_units`（8/0）、`_test_flap_tax_guard`（20/0）、`_test_external_market_watcher`（8/0）。

### 1.2 Node 零 DB 探针复测

| 探针 | 实测结果 | 与 spec 对照 |
|---|---|---|
| T110 `BuySignalThrottle` | `admit('a',1000)` ok；3999 拒（reason 含 `2999ms < 3000ms`）；4000 ok（半开相等放行）；帽 2/2 拒；unanchor 后同毫秒连续两次 `true/false`；重新 admit 后 `prevFireAt=-Infinity`，再次 unanchor 返回 `true` | 数值与边界一致；L491「再次调用返回 false」需限定为**不重新 admit** |
| `premiseOverdue(since=1000, timeout=3000)` | 4000 false / 4001 true / confirmed false | 一致（严格大于） |
| 外盘 Decimal 恰线 | 10→7.5 drawdown 25 → `shouldSell:true`；10→7.5001 drawdown 24.999 → false | 一致（恰线命中） |
| `resolveSellLegDebounce` byType | mid_cap → `{8000,5,60000}` typeKey=`mid_cap`；high_cap 无覆盖 → 基础 `{2500,3,60000}` typeKey=null | 一致 |
| `classifyExitKind` | noBuyExit→`mm_exit`；stall→`stall`；mmShapeBreak 含 `fallLegSec`→`mm_exit`；downtrend→`downtrend`；stopLossPrice→`other` | 一致；但 spec 未列全分支（见非阻断 N3） |
| `stallTriggerContext` | 稀疏票 idle=125、curVs=50 → `{stalledSec:125,tier:null,effectiveSec:120}` | 一致；但 spec 公式漏 `SPARSE_HOLD_TIER_MARKER`/idle≥120 条件（N2） |
| `config/default.json` | `fourmemeWs` 键、`flapWs` 键、live 值、externalMarket、telegram、senderResolve、onlineProfile 与 §1.3 列值一致 | 一致；**但根级存在 `preBuyCheck`**（见 B2），且 `fourmemeWs.corpusEnrich.enabled:true`（见 B2） |
| `reserveNative` 三级优先级 | base `fourmemeWs.live` 经 `_mergedWsConfig` 恒含 `reserveNative:0.01`，故实验无 live 段时 `hasOwnProperty` 为 true，executor 的 `reserve_native` **不会生效** | spec L1039 括号说法不成立（N1） |
| `FA.SLAM_NO_COVER_TYPES` | 10 项数组 | spec L910「早期做市三类型」错误（B6） |
| `MARKET_MAKER_BUY_TYPES` / `isMarketMakerBuyType` | 13 项 | spec L1415「做市 6 类型」错误（B6） |
| `TxSeenSignal` | 实例方法 `notify` / `waitFor` / `pendingCount` | spec L1277 `waitForTransaction` 错误（B5） |
| `ExperimentDataService.saveToken` norm | fourmeme 无 URL 样本 `narrative_material_id=null`；flap `meta:'https://ipfs.io/ipfs/QmTest'` → `web:ipfs.io/ipfs/QmTest`；23505 返回 true，其它异常 catch 返回 false（不 throw） | spec L1196「不提取」错误（B7） |

### 1.3 已核对并确认正确的机制面

- **构造/默认值**：`_eventRecordingConfig` 仅构造入参、metrics 恒 0、`RoundSummary` 属性缺失、`_loadHoldings` 手续费 0.001 vs live 0 / virtual 0.005、`averagePurchasePrice` undefined、`burstCooldownInfo` 位置、T412 日志等 Lead quirk 均与 JS 实测一致。
- **init / 生命周期**：31 步 initialize 顺序、锁（`experiment-instance-lock`）、入口（`main.js start-experiment` live、`run-engine` 拒 live）、`stop()` 顺序含 eventWriter→senderResolver→collectors（通过 `_createCollectors`/`stop` 路径核对）、`_runMainLoop` 注册的 interval 集合、`_onFactorsUpdated` 买/卖分支顺序。
- **买路径**：`_evaluateBuyPath` 23 步、T110、signalGate 触发即消耗、`FpRetryTracker` 200ms/30s/腿条件翻假跳过/耗尽终态、premise arm/observe/confirmGate/scan/undo/让位/硬出口、normal 丢弃（JS 行为）与 `_updateSignalStatus` 语义、五段 metadata 与 `gateLayer`、DB 落库链（`_enqueueSignalInsert`/`_queueSignalMetadataWrite`/`_signalRowCache`）。
- **门层**：`_gateLayerEvaluate` 编排、usage 裁剪、`prepareGateLayer` 一次取数、GL2 顺序、TPA 惰性、fpEffectivePass、`decideGateLayer`。
- **卖路径**：`_evaluateSellPath`/`_emitSellSignal`/7 门 `SELL_GATE_CHAIN`、blocked 去重、确认窗 witness/dedupe/byType、`cooldownSec` 自发出起算（成交或被拦都算）、卡牌 sizing/账本/精度钳制。
- **硬出口/止损/毕业/外盘**：9 类硬出口判据与挂点序、`_stopLossHit` 双腿、5 个扫描（holdings/stall/burst/premise/evict）、graduation 三挂点 + 买入成功点补卖、external trailing 25% 恰线接管与订阅失败保留接管态。
- **virtual/live 执行**：余额差法、粉尘门 `dustCloseValueBnb`、PCS V2 毕业路由、熔断/冷却、Decimal 记账、`_loadHoldings`/`_loadHoldingsLive`、手工交易队列锁与 `_processManualTradeRequest`、`_saveManualSignal`/`_finalizeManualSignal`。
- **实体/账本**：`TokenPool`（除 N5 键名）、`PortfolioManager`、`Trade`/`TradeSignal`/`Experiment`/`RoundSummary`、`latency-trace`、`TxSeenSignal` 语义（除方法名）。

---

## 2. Blocking 发现（逐项）

### B1 Gate0 模块缺席 vs「统一门层恒启用」自相矛盾

**spec 位置**：L361、L401、L472-478、L648、L653、L707。

- L361：「模块全缺席允许（服务 disabled 矩阵见 M3/M2 spec）」。
- L401：「Rust Gate 0 下合法包恒为三模块皆 v2 + 两服务 enabled + FP factorEnabled → 统一门层恒启用；若缺/混代已 fail-fast，Rust 无旧挂点路径」。
- L648：「统一门层（Rust 合法包恒真）」；L653/L707：「旧链不迁/Gate0 fail-fast」。
- L472 E2 仅拒「`def.modules` 三模块**在场且** `!== 'v2'`」——缺席仍放行。

**JS 实测反例**：`FourMemeWssTradingEngine._gateLayerUnified`（L501-506）要求 cheatCheck/actFrontGate/buyPointCheck 三模块皆 v2 ∧ 两服务 enabled ∧ `_buyPointCheckService.factorEnabled`（即 factorCheck 模块在场）；任一模块缺席或 factorCheck 缺席时为 false，走旧四挂点链。M2 §2.7 C3 还明确给了模块缺席矩阵（AF skip / cheat skipped / BP fail-closed `bp_gate_disabled` / factorGate disabled / pointType null）。

**正确期望**：二选一并同步 M2，不能保留矛盾：
- (a) Gate 0 严格拒启任何非「三模块均 v2 + 两服务 enabled + factorCheck 在场」的包（需 Lead 批准，并与 M2 C3「模块缺席允许」登记差异/修改 M2）；或
- (b) 保留 M2 C3 的模块缺席/混代矩阵（旧四挂点只保留 factor-mode 所需的最小路径）。若仍坚持「旧链不迁」，必须关闭 (b) 并把 E2/L361 改为缺席也拒启。

---

### B2 Lead OQ 裁定未落 spec，Gate0 检测面/路径不完整，且与 Backtest 存在已证张力

**spec 位置**：L391、L474-478、L1386、L1670-1677。

1. **裁定未落入**：OQ-M5-1/3/5（及 6/7/8 等）仍是「建议/需 Lead 确认」语气（L1670-1677、L646、L974-978、L1391、L1662）。Lead 已裁定：
   - OQ-M5-1：默认关服务显式 `enabled:true` 或 legacy preBuy/GMGN/narrative condition 非空 → 运行时显式 fail-fast；
   - OQ-M5-3：`narrativePrefetchCondition` 非空同样 fail-fast；
   - OQ-M5-5：M5 live/virtual 照 JS 落 blocked metadata 但不调 `_updateSignalStatus`，Backtest 默认 `writeNormalSignals=false` 不写行。
   以上需写成确定性条款并关闭对 OQ。
2. **prefetch 放错引用且漏检**：L391/L474 写「见 OQ-M5-4」（应为 OQ-M5-3）；E3/E4 条件枚举未列 `narrativePrefetchCondition`。
3. **E3/E4 检测范围与 Backtest/M2 不一致**：L391/L473-474 只检「任一买腿」；Backtest §2.7 A#1 检 buyLegs+sellLegs 的六字段。Lead 裁定为「legacy preBuy/GMGN/narrative condition 非空 fail-fast」，须明确是否含卖腿（并同步/登记 M2）。
4. **E5 `experiment.config.preBuyCheck` 未说明 baseConfig 根级键**：`config/default.json` 根级存在 `preBuyCheck` 对象（实测）。M2 §2.7 A#2 明确 base 不触发；M5 未写基线，若实现为合并后检查会误拒全部实验。须写成「仅 `experiment.config` own key（overrides）触发，baseConfig 根级不触发」。
5. **E7/E8 配置路径错误/缺失**：JS 实际从 `_mergedWsConfig()` 读取（`experiment.config.fourmemeWs`/`flapWs` 浅合并；FourMeme L314/L540/L562/L573/L834 等），并非 `experiment.config.onlineProfile`（L477）；E8 未写路径。两平台都要检查合并结果。
6. **`gmgnWalletStats` 漏项**：active-surface 将其列为默认关服务；JS 引擎无 wiring（已 grep 核对）；OQ-M5-1 列表、E8、§12 未列。应明确「零 wiring，显式 enabled 是否 fail-fast/忽略」并登记。
7. **`corpusEnrich.enabled:true` 是 base 默认**：`config/default.json` 的 `fourmemeWs`/`flapWs` 默认 `corpusEnrich.enabled:true`。若按「显式 enabled:true」字面扫会误杀全部实验；须区分 base 缺省与实验覆盖，并明确语料不迁的差异（见 B7）。
8. **与 Backtest 的张力（Lead 说“与 Backtest §2.7 一致”现状不成立）**：
   - Backtest §2.7 A#1 明确 `narrativePrefetchCondition` 允许且忽略；§12.2 #1 该 OQ 尚在；
   - Backtest §6.2 L1155/§12.2 #8 对默认关服务是「存在即忽略不拒启」；
   - Lead 裁定 prefetch 和默认关服务 fail-fast。
   须同步修改 Backtest，或在 M5/divergence 登记差异；不能声称当前一致。
9. **E3/E4 与 E5/E6 细节**：`knownFactorShortCircuit` 等按 M2 A#2 的口径需写明仅实验覆盖；`experiment.config.backtest.knownFactorShortCircuit` 只在回测拒启（M5 非回测路径无需检查）。

**正确期望**：把 Lead 裁定落成 spec 的 Gate0 判定表（字段、配置路径、base/override 区分、平台、错误码），关闭 OQ-M5-1/3/5；修正 prefetch 引用；同步 Backtest 或登记 divergence 条目（DIV）。

---

### B3 Gate0 helper/错误码与 M3 §5.3 冲突；谓词写错

**spec 位置**：L361、L1673（OQ-M5-4）。

- M3 `factor-checks.md` §5.3（L1051-1099，Lead Q4 已闭合）规定复用已落盘 `richer_strategy::strategy::gate0::assert_gate0_jev_modules_allowed` 等 4 个函数/常量，唯一文案模板 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：...`，明确**不建第二套 code/helper**，且要求 `richer-engine` 启动在 `resolve_modules` 前调用。
- M3 的谓词是严格非 v2：`!== 'v2'`（含 v3/null/1/数组），不是「v1」。
- M5 L361 只写建议 `ENGINE_GATE0_UNSUPPORTED_DEPENDENCY`，L1673 还建议「跨 M2/M5 通用或分别前缀」；谓词写「在场且 v1」。

**正确期望**：删除新错误码/helper 建议，改为调用 M3 已落盘 helper；错误码/文案单一来源；谓词统一 `moduleVersion !== 'v2'`；OQ-M5-4 关闭并注明「由 M3 §5.3 定义」。

---

### B4 `start()` / `_runMainLoop` 生命周期语义写错

**spec 位置**：L287。

- spec 写 `await _runMainLoop()`「实时/虚拟恒不返回，直至 stop；回测跑完返回」。
- JS 实测：`FourMemeWssTradingEngine._runMainLoop`（L1668-1796）只注册 collectors/intervals 后立即返回 resolved Promise；`start()`（L302-322）随之返回。`main.js`/`run-engine.js` 都依赖 `engine.start()` 返回后打印「运行中」；进程保活靠 interval + collector 事件循环，不是 start 挂起。

**正确期望**：Rust 的 `start()` 在完成组件启动/调度注册后返回；明确「保活由运行时定时器/collector 负责，stop 为独立信号」；若要改为挂起式需登记 divergence 并同步 CLI 启动流程。

---

### B5 `TxSeenSignal` 方法名错误

**spec 位置**：L1277。

- spec 写 `waitForTransaction(txHash, timeoutMs)`。
- JS `src/trading-engine/core/TxSeenSignal.js` 实际方法为 `waitFor(txHash, timeoutMs)`（tx hash 小写；resolve bool；超时清理）；Three traders（FourMemeDirectTrader/FlapPortalTrader/GangBawTrader）均调 `waitFor`；同目录 spec `traders-live.md` L702/740 也写 `waitFor`。

**正确期望**：改为 `waitFor`，并写清返回 bool/超时语义与 trader 注入点。

---

### B6 做市类型集合/常量数量写错

**spec 位置**：L910、L1415。

- L910 写 `FA.SLAM_NO_COVER_TYPES`「须数组且 includes——早期做市三类型」；JS 实测该项为 **10 项**：`mm_early_confirm, market_maker_regular_pit, market_maker_rhythm_pit, market_maker_low_pit, mm_early_sellpoint_block, mm_early_sellpoint_famous, mm_early_sellpoint_peakcap, mm_early_sellpoint_effective_buy, mm_early_absorption_rebound, mm_early_sellpoint`。
- L1415 写 post-fill wash/rt wave「做市 6 类型」；JS `MARKET_MAKER_BUY_TYPES`（`isMarketMakerBuyType` 所用）实测 **13 项**（文件头注释“6 类”本身陈旧；M3 `point-type-routing.md` 也写 13）。

**正确期望**：以 `FA`/M3 常量单一真相源为准，不硬编码 3/6；明确两份集合并集/差异及 fixture 对拍（含未来新增类型的防漂移断言）。

---

### B7 `saveToken` / `narrative_material_id` 语义错误

**spec 位置**：L1192、L1196、§12（及 OQ-M5-13）。

- spec 写 Rust 不迁 `_enrichCorpus`、"不提取叙事 material id"。
- JS 实测：`ExperimentDataService.saveToken`（L666-676）每次会自动 `extractNarrativeMaterialId(token.raw_api_data)`，非空时写 `narrative_material_id`；flap 样本 `meta:'https://ipfs.io/ipfs/QmTest'` 得到 `web:ipfs.io/ipfs/QmTest`（Node 探针）。`saveToken` 内部 catch 所有错误：23505 返回 true，其它错误 error log 返回 false（不 throw）；`_handleNewToken`（L6106-6116）只 catch throw，**不检查 false 返回值**，仍继续 `_enrichCorpus`（fire-and-forget）。

**正确期望**：明确选择：
- (a) Rust 保留这段轻量 material-id 提取/落列与 saveToken 的 bool 语义（parity）；或
- (b) 不写该列并登记 divergence（含 M6 读取影响）。
同时修正 L1192 的错误语义描述（「失败 error log 返回 false，不抛，后续仍继续（不因 false 提前返回）」）；回答 OQ-M5-13。

---

### B8 测试基线不实，红/绿清单不完整

**spec 位置**：§14 L1490-1543、§18 L1691。

- §18/L1691 写 47 个文件（44 绿 / 3 红）；§14 表实际 **46 行**（43 绿 / 3 红），与实测 46 文件一致；不存在第 47 个文件说明。
- 三红的失败描述不准确（见 §1.1 第 1 点）：entry_premise 不是「多 3 臂/少 2 臂」；gmgn_prebuy 实际断言期望 505（label 460）、模板已到 531；token_pool_buytime 未写实际差异点（TODO 文案、yAdjust 15）。
- **漏列 3 个相关红**：`_test_manual_trade_queue`、`_test_graduated_pcs_routing`、`_test_live_buy_amount_denomination`（及相邻 `_test_trader_trades`）。其中前两个是 stub 与引擎当前调用面不匹配（`markBoughtByPointType`、`_tokenPool`），会直接影响 M5-T5/T6 测试锚的可用性。
- **漏列大量相关绿**：如 `_test_sell_block_cooldown`、`_test_live_*`、`_test_external_market_watcher`、`_test_flap_tax_guard`、`_test_graduation_sell_and_anchor`、`_test_async_signal_insert`、`_test_buy_circuit_breaker`、`_test_live_dual_platform` 等（§1.1）。

**正确期望**：修正 §14 计数与红因描述；补入或显式声明「表外已知红及处理决定（修测试/登记债务）」；把关键绿测试加入 §14 锚点清单；§18 句与表一致。

---

### B9 跨 spec 共享契约缺失/冲突（factor_adapter、模块路径、依赖方向、切片归属、reason）

**spec 位置**：L1287、L1594、L1609、L717、§15。

1. **`factor_adapter` 缺失**：M3 `point-type-routing.md` §7.4 / Q2（Lead 已裁定）唯一 `richer-engine::factor_adapter` 负责 FA `FactorMap` → 策略 `FactorResults`（每帧一次）；M2 也复用它。M5 全文无 `factor_adapter`，§15 切片与 §13 fixture 均无，Rust 实现会缺这条唯一契约。须加入模块拆分、T1/T2 切片依赖与 fixture（`fa_factor_adapter.json` 等），并说明消费点（fire 因子表、fpRetry 重评、premise confirm、recheckCondition）。
2. **模块路径不一致**：M2 §9.1 L1446 约定 `richer-engine::abstract::{strategy_pack, gate_orchestrator, premise, hard_exit, sell_gate_wrapper, status}`；M5 §15.1 为 `engine/abstract_engine.rs`、`engine/gate_orchestrator.rs`、顶层 `strategy_pack.rs` 等，无 `abstract`；两者需统一（或 M5 明确以自身为准并更新 M2）。
3. **依赖方向**：M5 L1594 写「`richer-backtest` 可依赖 `richer-engine` 共享模块（或反向由共享 crate 提供）」；M2/M3 固定 `richer-backtest → richer-engine`。应删除「或反向」，避免出现反向依赖环。
4. **切片归属冲突**：M5-T1（L1609）列 `TokenPool`、`PortfolioManager(+Calc/Tracker)`、`entities`、`strategy_pack`、`lock`；而 M2 §9.1/§9.2（M2-T7/T3/T5/T6）规定 M2 先落 `richer-engine::ledger`/`token_pool`/`entities`/`abstract`。会形成双份实现/接口漂移。需 Lead 明确谁落地、M5-T1 只填缺口，并冻结共享接口；同时写明 M2 依赖的 `gate_orchestrator`/`premise`/`hard_exit` 的最小 trait 边界。
5. **preBuyCheckResult reason 不一致**：M2 §2.7 C2 L358 写 pass metadata `reason:'passed'`；JS 实际 `preBuyCheckResult={canBuy:true,checkReason:'跳过购买前检查'}`，写 `reason: preBuyCheckResult.checkReason || 'passed'` = `'跳过购买前检查'`。M5 L717 正确；需同步修 M2（否则 Backtest 与 Engine metadata 对拍不一致）。
6. **entry-premise owner 不一致（M2 既有问题，提醒 Lead）**：M1 core Q2 与 M5 L36/L1288 归 `richer-strategy`；M2 §9.1 写 `richer-analysis`。应统一（M5 侧无需改，但 Gate 0 前冻结）。
7. **M5 共享路径 `richer-engine::ledger`**：M5 L1287 与 M2 共用，需在 §15 明确由 M5-T1 落还是 M2 已落，避免两 crate 定义同名类型。

**正确期望**：产出跨 spec 接口冻结表（module path + owner + consumer + fixture），修复上述 1-5，登记 6。

---

### B10 外部注入 trait 清单不完整；fixture 方案不可执行

**spec 位置**：§11.1、§13.3。

**§11.1 缺项（已核对 JS 调用面）**：
- `CryptoUtils`/钱包私钥解密（L1446、L1473）；
- 链上读/价源抽象：`_getOnChainTokenBalance`（L1599 直接 `new ethers.Contract`）、`_fetchBnbUsdOnce`（L1563 硬编码 PCS Router/WBNB/USDT）、`_reconcileLiveCash`/`_syncHoldings`；
- FA 事件订阅 `factorsUpdated`（L675 `.on(...)`，外部注入需事件/回调 trait）；FA 的 `buildFactorMap` 等已列，但事件源与 as-of now 注入需单列；
- `loadFreshWalletWinrates` 及 TPA preload/prewarm 的 DB repos（L669-671、L812-827）；
- Trader trait 与引擎实际调用面不一致：§11.1 列 `getTokenAddressBalance`，但引擎实际是直接 ethers 查询；需对齐（或明确保留为接口）。
- 可选 latency/trace 时钟、`TxSeenSignal`、`ExperimentEventService`、env/ANKR 配置/Logger 注入。

**§13.3 fixture 不可执行**：只给了文件名和内容概要，未给：
- 可执行 schema/op 集/事件格式（虽称兼容 M2 §7.3，但未引具体版本、未列出 M5 扩充 op）；
- JS 录制器路径、harness 路径/命令；
- Clock/Timer/DB/Trader/FA 的注入协议与虚拟时间推进；
- 异步完成序（K 条并发 task）、observation 字段排除、浮点/Decimal canonicalization、state diff 规则；
- Gate0 反例 fixture（模块缺席、factorCheck 缺席、prefetch、默认关服务、base preBuyCheck、corpusEnrich base）、normal 差异、quirk 逐项 fixture、`factor_adapter` fixture。
M5 T3-T7/T9 的验收条款（如 §13.1 的 29/7/119/490 条）当前无法由该方案直接判定。

**正确期望**：引用 M2 §7.3 + M1 FakeScheduler 的确定版本，补 M5 harness 目录/命令与 schema，列出每个 fixture 的输入/op/期望状态与断言入口；增补上述缺失 trait 到 §11.1 并标注「必须注入/可选」。

---

### B11 平台未知处置自相矛盾

**spec 位置**：L328、L471。

- L328 写「`'gang'`/未知 → Rust fail-fast（§3.6）」。
- 同表（平台公式行）及 JS `src/core/platforms.js`、M1 core 均为「其余/未知 → `['fourmeme']`」；E1（L471）只对 `platform==='gang'` 或 `_wsPlatforms()` 含 gang 拒启。

**正确期望**：二选一并在 E1/M1/M2 同步。若保持 JS parity，则未知按 `['fourmeme']` 且不 fail-fast；若要 Gate 0 拒绝未知，必须修改 E1 与平台公式并登记差异。不能保留同表矛盾。

---

## 3. 非阻断勘误与建议（应随 r2 一并修）

- **N1 `reserveNative` 三级优先级（L1039）**：`_wsConfig.live` 来自 `_mergedWsConfig()`，base `fourmemeWs.live.reserveNative=0.01` 恒在；实验未写 live 段时 `hasOwnProperty('reserveNative')` 为 true，executor 的 `reserve_native` 被忽略。括号「实验 live 段 > executor 行 > base 默认」仅在实验 live 段**部分覆盖且缺 reserveNative**时成立。建议给出精确判定式（基于合并后的 `_wsConfig.live`）与 fixture；这涉及 live gas 余额保留，请勿让实现者按括号字面实现。
- **N2 `stallTriggerContext` 公式（L935）**：sparse→effectiveSec 120 还需 `condText` 含 `SPARSE_HOLD_TIER_MARKER` 且 `idleSec>=120`（`stall-sell-leg.js` L189-206）；建议引用 M3 权威并列举条件。
- **N3 `classifyExitKind`（L862）**：缺 `isProfitLockExitCondition(text)->mm_exit` 与做市正向前缀优先于 downtrend（`fallLegSecAfterEntry` 且无 `fallLegDepthPct` 等）细节；以 M3 `stall-sell-leg` 为权威，spec 只引用并补分支表。
- **N4 交叉引用**：§6.5 L876「三挂点见 §6.8」应为 §6.7。
- **N5 TokenPool 构造键**：§9.1 L1213 未写构造读取的是 `config.stagnationCheck`（不是 `config.stagnation`）；补键名。
- **N6 PM/Trade 细节**：§9.2 未写 `getTokenBlockchain` 恒 `'bnb'` quirk（M2 C6 有）；`Trade.toDatabaseFormat` 对 `0` 用 truthy 判断（`0→null`）与 spec `String(...)||null` 表述不同，建议贴 JS 分支。
- **N7 T110 unanchor（L491）**：仅“不重新 admit”时再次调用返回 false；重新 admit 后 `prevFireAt=-Infinity`，再次 unanchor 返回 true。协议需注意 `-Infinity` 序列化。
- **N8 OQ 收口**：OQ-M5-9/10/13/16 仍开放；其中 OQ-M5-16（`FactorBuilder` 两函数无 M1 权威/夹具）应明确 M1 补权威后再冻结 M5 信号 metadata 逐键 fixture。
- **N9 §13.1 第 24 条**：「if confirmed」应改为确定性验收；`_test_card_position_mechanisms` 等重复列入 §14 的情况请去重。
- **N10 信号队列/DB 失败语义**：建议补 `_enqueueSignalInsert` live 异步 150ms 重试、`_signalRowCache` FIFO 1024、`_updateSignalStatus` 链尾失败回退 SELECT 的精确错误分支（当前有概述，但缺少「哪些错误吞、哪些影响终态」表）。
- **N11 `gmgnWalletStats` / `corpusEnrich`**：已在 B2 提醒，建议在 §12 停用清单逐项给出「JS 接线位置（无）/默认值/显式 true 处置」三列表，便于测试生成 zero-call 断言。

---

## 4. Lead 先行裁定核对

| 裁定 | 核对结果 |
|---|---|
| OQ-M5-1 默认关服务/legacy condition 非空 → fail-fast | **未落入 spec**：L1670 仍建议；E7/E8 路径有误（L477、L478）；E3/E4 范围与 Backtest 不一致；E5 未写 baseConfig 根 `preBuyCheck` 不触发；`gmgnWalletStats` 漏列；`corpusEnrich` base=true 会误拦。需按 B2 修。 |
| OQ-M5-3 `narrativePrefetchCondition` fail-fast | **未落入 spec**：L391/L474/L1386 仍写 OQ-M5-4 且未列入 E3/E4；Backtest §2.7 A#1 仍允许忽略，需同步或登记差异。 |
| OQ-M5-5 normal 丢弃 | **基本一致**：L646/L1323 已如实描述，但仍写「是否统一需 OQ-M5-5」；应改为确定性条款并关闭 OQ。与 M2 差异需在 M2 侧保持已登记。 |
| JS quirk 逐位复刻不修 | **一致**：§1/§12 已列多数 quirk（metrics/RoundSummary/`_eventRecordingConfig`/手续费/averagePurchasePrice/burstCooldownInfo/T412 等），探针均复现。无安全冲突发现；但 `reserveNative` 浅合并 quirk 涉及 live 行为，须按 N1 写精确判定。 |
| 「与 Backtest §2.7 口径一致」 | **不成立**：Backtest §2.7 A#1 允许 prefetch 并忽略、§6.2/§12.2 #8 默认关服务忽略不拒启，与 Lead 裁定冲突；须修 Backtest 或登记 divergence。 |

---

## 5. 建议的 r2 修改清单（最小闭环）

1. Gate0 判定表重写（B1/B2/B3）：选「严格 v2/unified」或「M2 C3 矩阵」之一；复用 M3 helper/错误码；落 Lead 裁定；写清 base/override、平台路径、全部停用服务；同步 Backtest。
2. 修正生命周期（B4）、`TxSeenSignal` 方法名（B5）、类型集合/常量（B6）、`saveToken`（B7）、平台未知（B11）。
3. 补 `factor_adapter`、统一模块路径/依赖方向/落盘 ownership、修 `preBuyCheckResult.reason`（B9）。
4. 补 trait 清单 + 可执行 fixture schema/harness（B10）。
5. 修正测试基线表与红/绿清单（B8），将表外红测试的处理决定写入 §14/§16。
6. 修 N1-N11 精度项。

---

## 6. 审阅环境与命令留痕

- `git diff 093732b3 -- src/trading-engine src/workers src/core/token-pool.js src/portfolio ...` 为空（JS 基线一致）。
- 单测重放：`for f in ...; do node "$f"; echo "$? $f"; done > /tmp/m5_test_results.txt`（46 表内文件 + §1.1 表外文件）。
- Node 探针（零 DB）：require `BuySignalThrottle`/`entry-premise`/`external-trailing-exit`/`sell-debounce`/`stall-sell-leg`/`config/default.json`/`FourMemeFactorAggregator`/`TxSeenSignal`/`ExperimentDataService`，断言输出见 §1.2。
- 未启动任何实验、未连 DB、未修改 spec/代码、未 commit。
