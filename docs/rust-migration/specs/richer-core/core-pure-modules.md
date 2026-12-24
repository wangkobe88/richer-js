# M1-T3：`core/` 纯模块迁移规格（richer-core）

- 任务：M1-T3（rm-js-archaeologist）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：**richer-core（M1）**；richer-analysis / richer-backtest / richer-engine 等仅列归属清单
- 对应台账模块：`core.pure-modules`（`ledger.json`，M1 / richer-core）
- 对应 `test-matrix.json` 条目：见各节「测试锚」与 §12 验收清单；`pointtype-arm-matrix.json` 中本 spec 的 M1 模块**不定义任何 pointType / 门臂 / 因子键**（纯机制函数），无 inactive 类型临时开启项

---

## 1. 范围与文件清单

### 1.1 `src/trading-engine/core/`（28 文件，全量分类，见 §2 归属表）

本 spec **展开完整实现规格**的 M1 纯模块（ledger 明确三项 + 建议纳入 M1 的同族零依赖纯逻辑模块）：

| # | 文件 | 说明 |
|---|---|---|
| 1 | `src/trading-engine/core/block-clock.js` | ledger 明确（M1） |
| 2 | `src/trading-engine/core/sell-debounce.js` | ledger 明确（M1） |
| 3 | `src/trading-engine/core/replay-yield.js` | ledger 明确（M1） |
| 4 | `src/trading-engine/core/SellConfirmDebouncer.js` | 建议纳入 M1（纯内存状态机，零外部依赖） |
| 5 | `src/trading-engine/core/TickDebouncer.js` | 建议纳入 M1（纯内存状态机，零外部依赖） |
| 6 | `src/trading-engine/core/BuySignalThrottle.js` | 建议纳入 M1（纯内存状态机，时钟全入参，零依赖） |
| 7 | `src/trading-engine/core/FpRetryTracker.js` | 建议纳入 M1（纯内存状态机，时钟全入参，零依赖） |
| 8 | `src/trading-engine/core/platforms.js` | 建议纳入 M1（纯函数，零依赖） |

> 4~8 五项均未出现在 `ledger.json` 的 `core.pure-modules.js` 列表中（该列表只列 3 个文件）。它们与 `block-clock`/`sell-debounce` 同为「时间/去抖/节流纯逻辑、零 I/O、无外部依赖、被 M2 回测与 M5 引擎共用的机制核」，本 spec 按要求补全其规格；**是否扩列 `core.pure-modules` 的 js 清单请 Lead 确认（OPEN-QUESTION Q1）**。无论最终归档到 `richer-core` 还是 `richer-strategy`，本文语义契约不变。

### 1.2 `src/core/`

- `src/core/token-pool.js`（38KB，有状态监控池）——非纯，M5 `richer-engine`
- `src/core/fresh-wallet-profiles.js`——DB 分页加载（I/O），非纯，随 `richer-fa`（M1/M4，见 §2）
- `src/core/{ave-api,fourmeme-api,gmgn-api,gang-api}/**`、`src/core/narrative/superip-labels.js`——API 客户端/叙事常量，非纯；按现役面剔除清单处置（叙事/gang/GMGN 关服务不迁；其余按 M4/M6 需要）

### 1.3 测试锚（`test-matrix.json` 初分类）

| 测试文件 | test-matrix suggestedCrate | 本 spec 处理 |
|---|---|---|
| `test/_test_backtest_block_clock.cjs` | richer-backtest | block-clock 全量（A/C/D 段）+ 主循环接线口径（B 段交 M2） |
| `test/_test_replay_yield.cjs` | richer-backtest | replay-yield 全量（B/C 语义；A/D 为 JS 事件循环与引擎源码锁） |
| `test/_test_sell_debounce_leg_config.cjs` | richer-strategy | sell-debounce B 段（core 纯函数）+ SellConfirmDebouncer C 段；D~L 为引擎/页面/主包锁（M5/M3/M6） |
| `test/_test_sell_debounce_mechanisms.cjs` | richer-strategy | SellConfirmDebouncer 全量（virtual/real 双模式、T109/T109b/T270、腿级覆盖） |
| `test/_test_tick_debouncer.cjs` | richer-analysis | TickDebouncer 全量（T208） |
| `test/_test_buy_signal_throttle.cjs` | richer-analysis | BuySignalThrottle A/A9 段；B 段为引擎源码锁（M5） |
| `test/_test_fp_retry_gate.cjs` | richer-analysis | FpRetryTracker B/C 段；A 段 `normalizeSignalGate.fpRetry` 归 `richer-strategy` |
| `test/_test_gang_architecture.cjs` A 段、`test/_test_backtest_case_channel.cjs` E4（源码锁） | 前者 excluded-candidate（gang 停用留档）；后者 richer-backtest | platforms.js 语义（全平台推导）；`_test_platform_router_gate.cjs` 是 ConditionEvaluator 平台分门（归 `richer-strategy`），**不覆盖** platforms.js |

---

## 2. 模块归属表（`src/trading-engine/core/` 与 `src/core/` 全量）

> 里程碑口径：M1 纯计算内核 / M2 回测 / M3 市场分析+策略工具链 / M4 采集与实时数据 / M5 交易引擎与实盘 / M6 Web；「不迁」= Gate 0 停用服务剔除清单。

| 文件 | 职责要点 | 依赖 | 纯？ | 建议 crate | 里程碑 | 对应测试 / 备注 |
|---|---|---|---|---|---|---|
| `trading-engine/core/block-clock.js` | 回测亚秒块时钟（同块同刻/450ms 节拍/秒边界对齐/节拍校验/`vt` 标注） | 无 | ✅ 纯函数+小状态 | **richer-core** | **M1** | `_test_backtest_block_clock.cjs` A/C/D；ledger 明确 |
| `trading-engine/core/sell-debounce.js` | 卖腿去抖口径纯函数：分流/按类型覆盖/留痕/启动摘要/最大窗/退役键 | 无 | ✅ 纯函数 | **richer-core** | **M1** | `_test_sell_debounce_leg_config.cjs` B（F 主包锁依赖常量） |
| `trading-engine/core/replay-yield.js` | 回放主循环事件循环让出器与观测（`sliceMs=8`） | 无 | ✅ 纯（now/schedule 注入） | **richer-core**（回测接线 M2） | **M1** | `_test_replay_yield.cjs` B/C（A 为 JS 事件循环复现，D 为引擎源码锁） |
| `trading-engine/core/SellConfirmDebouncer.js` | 卖确认窗去抖状态机（首真起计/双门 `minTicks`+`maxWait`/链上 tick `Set` 去重/腿级固化/`typeKey`） | 无 | ✅ 纯内存（real 用 `Date.now`+`setTimeout`，virtual 用虚拟时钟） | **richer-core**（建议） | **M1**（建议，Q1） | `_test_sell_debounce_mechanisms.cjs`、`_test_sell_debounce_leg_config.cjs` C/D |
| `trading-engine/core/TickDebouncer.js` | 买评估 slot 去抖状态机（burst 内重置/`maxWait`/virtual 到期即结算 `fireTs`/`touchTs` 第三参） | 无 | ✅ 纯内存（real 用 `Date.now`+`setTimeout`，virtual 虚拟时钟） | **richer-core**（建议） | **M1**（建议，Q1） | `_test_tick_debouncer.cjs`、`_test_backtest_block_clock.cjs` C9/B |
| `trading-engine/core/BuySignalThrottle.js` | T110 买信号发射节流：per-token 冷却双门（时间+tick）+ 发射帽 + `unanchor` | 无 | ✅ 纯内存（now 全入参） | **richer-core**（建议） | **M1**（建议，Q1） | `_test_buy_signal_throttle.cjs` A/A9 |
| `trading-engine/core/FpRetryTracker.js` | T203 FP 拒后门内重试状态机（登记/间隔/预算/地平线/attempts/skips） | 无 | ✅ 纯内存（now 全入参） | **richer-core**（建议） | **M1**（建议，Q1） | `_test_fp_retry_gate.cjs` B/C |
| `trading-engine/core/platforms.js` | `resolvePlatforms`：`both/fourmeme/flap/gang` → 平台数组 | 无 | ✅ 纯函数 | **richer-core**（建议） | **M1**（建议，Q1） | `_test_gang_architecture.cjs` A 段（gang 留档测试，excluded-candidate）、`_test_backtest_case_channel.cjs` E4 源码锁 |
| `trading-engine/core/gate-layer.js` | 买侧统一门层决策核（GL2）：链序 fp→tpa→af→cheat→bp、激活集裁剪、三元组留痕、不变式 | `market-analysis/cheat-grade`、`buy-point-result-mapper` 常量 | ✅ 纯函数 | richer-analysis | **M3** | `_test_gate_layer.cjs`（另见 ledger `analysis.factor-gates`） |
| `trading-engine/core/sell-gate-layer.js` | 卖侧过滤门层决策核+引擎入口（7 门：弱庄通过门 + famous/smart/machine/recovery/stall_quiet/activity 过滤门） | 同口径转录自 factor-sell-filter；sell-point-type policy | ✅ 纯函数（engine 入口薄胶水） | richer-analysis | **M3** | `_test_sell_gate_layer.cjs` |
| `trading-engine/core/factor-sell-filter.js` | 旧卖出因子过滤模块（对拍基线 + 配置归一化 + 拦截 info 形状） | 无（FA 因子表输入） | ✅ 纯函数 | richer-analysis | **M3** | `_test_factor_sell_filter.cjs` |
| `trading-engine/core/stall-sell-leg.js` | stall 断流卖腿腿化纯函数（条件串 builder 族、稀疏盘两段式、`stallTriggerContext`、`classifyExitKind`） | `market-analysis/profit-lock-exit`、`market-maker-types` | ✅ 纯函数 | richer-analysis | **M3** | `_test_stall_sell_leg.cjs` |
| `trading-engine/core/entry-premise.js` | 买入前提确认纯函数：`premise` 注册表校验、`resolvePremise*`、`premiseOverdue`、`premiseLegYields` | `strategies/ConditionEvaluator` | ✅ 纯函数 | richer-analysis（test-matrix 建议 richer-strategy；Q2） | **M3** | `_test_entry_premise.cjs` |
| `trading-engine/core/burst-cooldown-exit.js` | T189 burst 承接冷盘两批卖出：`locateBurstCrew` / `buildBurstCooldownView` / `evaluateBurstCooldown` | 无（FA ring 形状） | ✅ 纯函数 | richer-analysis | **M3** | `_test_burst_cooldown_exit.cjs` |
| `trading-engine/core/token-create-meta.js` | `token_create payload` → `_tokenMeta` 九键映射（时间窗/Case 集合双通道单一真相源） | 常量 `FLAP_TOTAL_SUPPLY`/`GANG_TOTAL_SUPPLY`（lazy require） | ✅ 纯函数 | richer-backtest | **M2** | `_test_backtest_case_channel.cjs` B/F、`_test_creator_reserve_retired.cjs`、`_test_anchor_tick_chain_order.cjs`、`_test_dev_unwound_arm.cjs` |
| `trading-engine/core/BacktestTickCache.js` | 回测 ticks 本地 gzip 缓存（探针/增量/侧车/frozen） | fs/DB | ❌ I/O+状态 | richer-backtest | **M2** | ledger `backtest.engine` |
| `trading-engine/core/FactorBuilder.js` | 因子快照构建/白名单/时序序列化 | FA 因子表形状 | ✅ 多为纯函数 | richer-fa（随 FA）或 richer-backtest（Q3） | **M1/M2** | 随 FA/回测单测 |
| `trading-engine/core/AbstractTradingEngine.js` | 交易引擎抽象基类（买卖链路编排、门层/去抖/硬出口挂点、持仓扫描、live/virtual 差异） | 全引擎域 | ❌ 强状态+I/O | richer-engine | **M5** | 各机制测试的源码锁锚点 |
| `trading-engine/core/TxSeenSignal.js` | live WSS tick 快速回执信号（waiter Map，live 专用） | 无 | ❌ 有状态事件信号 | richer-engine | **M5** | live 提速单测 |
| `trading-engine/core/experiment-instance-lock.js` | 实验单实例本机文件锁（pid/cmdline 活性、stale 自愈） | fs/os/child_process | ❌ I/O+进程 | richer-engine/cli | **M5** | `_test_experiment_instance_lock.cjs` |
| `trading-engine/core/latency-trace.js` | 实盘执行延迟埋点（模块级 Map、perf_hooks 直方图） | perf_hooks | ❌ 模块级状态 | richer-engine | **M5** | `_test_latency_trace.cjs` |
| `trading-engine/core/external-trailing-exit.js` | 外盘 25% 回撤退出纯函数（Decimal 恰线） | `decimal.js` | ✅ 纯函数（Decimal） | richer-collector（test-matrix 建议；或 richer-core） | **M4**（外部行情域；引擎接线 M5） | `_test_external_trailing_exit.cjs` |
| `trading-engine/core/AccountHealthMonitor.js` | 账号删号/删推复检（卖臂 `issuerAccountState`，默认关 `accountHealthCheck`） | apidance | ❌ 服务/API | 不迁（Gate 0 默认关服务） | — | 保留因子默认值投影由 M1 FA 负责 |
| `trading-engine/core/GmgnEntryCheckService.js` | GMGN 进场验证卖臂（默认关 `gmgnEntryCheck`） | GMGN API | ❌ 服务/API | 不迁 | — | 同上 |
| `trading-engine/core/GmgnPreBuyService.js` | 买前 GMGN 观测采集（默认关 `gmgnPreBuy`，仅观测） | GMGN API | ❌ 服务/API | 不迁 | — | 同上 |
| `trading-engine/core/ObservationSignalService.js` | 观察信号服务（叙事/市值阈值，默认关，写 `strategy_signals`） | DB/TradeSignal | ❌ 服务+I/O | 不迁（叙事观察信号） | — | Gate 0 停用清单 |
| `trading-engine/core/TokenCorpusEnricher.js` | 叙事语料补采（平台 API/IPFS） | fetch/IPFS/平台 API | ❌ 服务/网络 | 不迁（叙事） | — | Gate 0 停用清单 |
| `trading-engine/core/IpfsCacheWriter.js` | 叙事 IPFS 结果写缓存 | narrative ESM/DB | ❌ I/O | 不迁（叙事） | — | Gate 0 停用清单 |
| `src/core/token-pool.js` | 监控池/策略冷却/观察窗/停滞检测/淘汰（可注入 logger/cache） | 纯内存 | ❌ 有状态 | richer-engine | **M5** | `_test_token_pool_buytime.cjs`、`_test_token_pool_eviction.cjs`、`_test_token_pool_eviction` |
| `src/core/fresh-wallet-profiles.js` | `gmgn_wallet_profiles` 分页加载（`loadFreshWalletWinrates`，失败 throw 拒启） | DB client | ❌ I/O | richer-fa（数据装载适配） | **M1 伴随 FA**（非纯，不在本 spec 对拍） | 无独立单测；FA `freshWalletHoldPct` 键依赖 |
| `src/core/gmgn-api/*`（含 `risk-fields.js`） | GMGN API 客户端与风险字段提取 | HTTP | ❌ | 不迁（默认关服务）；`risk-fields.js` 纯函数仅被停用叙事侧引用 | — | 停用清单按服务处置 |
| `src/core/ave-api/*`、`fourmeme-api/*` | AVE/four.meme 解析/分析端点客户端 | HTTP | ❌ | 按 M4/M6 需要（非现役发现/价格链路） | 后续 | 不属纯模块 |
| `src/core/gang-api/*` | gang indexer 客户端 | HTTP | ❌ | 不迁（gang 停止） | — | — |
| `src/core/narrative/superip-labels.js` | 叙事 superIP 常量 | 无 | ✅ 纯常量 | 不迁（叙事） | — | — |

---

## 3. M1 通用契约（所有 M1 模块共用）

1. **零 DB、零网络、零外部 crate 依赖**：§1.1 的 8 个 JS 模块全部 `require` 为空（`platforms.js` 亦无），Rust 实现只允许 `richer-core` + `serde`（序列化输入/输出），不得引网络/DB/异步运行时到纯核心（real 模式定时器走 trait 注入）。
2. **JS 数值语义**：
   - JS `number` 统一为 IEEE-754 f64。时间戳/毫秒差可超 2^53 以外不保证精确，但实际 epoch ms ≈ 1.7e12 精确整数；本 spec 建议 Rust 侧时间/间隔用 `f64` 以与 JS 逐位一致（尤其 `blockIntervalMs` 可为小数、虚拟态 `fireTs` 可为小数毫秒），比较与算术顺序必须与 JS 表达式完全一致，禁止重排/合并运算。
   - **`Number.isFinite` 语义**：只接受 JSON number 且有限；字符串 `"3500"`、`null`、`true`、`NaN`、`Infinity` 一律为 false。Rust 用 typed `Option<f64>`/`f64` 时须在反序列化层保留「非数值 vs 数值」差异（`serde_json::Value::Number` 才认；字符串不自动 `parse`），与 JS 校验口径一致。
   - **`Number(x)` 强转**只出现在显式写明处（`BlockClock.timeOf` 的 `blockNumber`、`FpRetryTracker.register` 的 `budget`、`SellConfirmDebouncer` 的 `String(typeKey)` 等）。实现须照 JS 语义复刻（见各节边界）。
   - **舍入**：JS `Math.round(x) = floor(x + 0.5)`（正数半值向上；`-0.5 → -0`）。本 spec 中所有 `Math.round` 都用于非负差/上限标签，Rust 用 `(x + 0.5).floor()` 或 `x.round()` 在非负域等价；凡写 `Math.max(0, Math.round(diff))` 处，先按 JS `round_half_up` 再取 max（负数结果恒为 0）。
   - **取整**：`Math.floor`（向 −∞）用于秒桶 `Math.floor(t/1000)*1000`；Rust `floor()`，不得用截断。
   - **数值转字符串**：摘要标签里 `${p.debounceMs}` 等使用 JS `Number::toString`（最短往返表示）。现行策略值全为整数；非整数/科学计数法的字符串化列为 OPEN-QUESTION Q4，fixture 只锁整数与常规小数并显式记录期望串。
3. **缺失 ≠ null**：JS 对象键「缺席」与 `null` 在 `hasOwnProperty`/`!= null`/`||` 语义下行为不同；fixture 与 Rust 输入模型必须区分（建议 `serde_json::Value` 或 `Option<Option<T>>`），不得用默认值吞掉缺席。
4. **时钟注入红线**：`BuySignalThrottle`、`FpRetryTracker`、`SellConfirmDebouncer(virtual)`、`TickDebouncer(virtual)`、`BlockClock` 禁读系统时钟，所有时刻由调用方入参（`nowMs`/`touchTs`/`timestamp`/`blockTimeMs`）。`replay-yield` 与两个 debouncer 的 `real` 模式是唯一可以读取墙钟/定时器的路径，须以注入的 `Clock`/`TimerScheduler` 实现（单测用假时钟，不接受真实 sleep 断言）。
5. **异常方向**：
   - 非法构造参数/非法腿配置：**throw / `Err`**（fail-loud，不兜底）。
   - 条件/证据不足/缺键：按各节明示的 fail-open 或 fail-closed 方向（不得擅自改方向）。
6. **对拍严格度**：非浮点（bool/string/null/结构/数组序/门三元组/拒绝原因文案）逐位一致；浮点 abs/rel ≤ 1e-9（README 契约）。对象键序无关，但数组顺序（如摘要分组顺序、attempts 顺序）逐位一致。输出中不得丢键；`undefined` 键在 JS `JSON.stringify` 中消失，Rust `skip_serializing_if` 须逐键对齐。

---

## 4. `block-clock.js`（M1，richer-core）

### 4.1 范围与导出

- 文件：`src/trading-engine/core/block-clock.js`
- 导出：`BlockClock`（class）、`DEFAULT_BLOCK_INTERVAL_MS = 450`
- 测试锚：`_test_backtest_block_clock.cjs` A 段（纯函数真值表/随机流/节拍）、C6/C6c/C6d/C8/C9 源码口径、D 段（合成流一致性，依赖 TickDebouncer）；B 段主循环行为归 M2 BacktestEngine。
- 事故反证：T308 续（2026-12-06）——整秒 `block_time` 下回测评估单位变成「一秒」，与实盘尾随去抖（评估单位=块）成交集合不一致；首版（`af36201b`）用流内平均间隔/最小二乘估计节拍被偶发停顿撑大到 452.5ms，导致回钳 4.2%~4.9%、相邻块间隔被压到 225~352ms，**已撤**；现行固定协议节拍 450ms + 秒边界对齐。

### 4.2 构造

```
new BlockClock({ blockIntervalMs = 450 } = {})
```

- 校验：`!(blockIntervalMs > 0) || blockIntervalMs >= 1000` → throw（message `BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 ${value}`）。
  - 即合法区间**(0, 1000) 开区间**；等于 0/1000/负数/NaN 均抛。
  - JS 允许数值字符串（`'450' > 0 && '450' < 1000` 为真，存为字符串）；Rust 公开 API 建议要求 f64（非数值解析失败），是否复刻字符串强转见 OPEN-QUESTION Q5。
- 初始状态：`_lastBlock = null`，`_lastVt = null`，`stats = { blocks: 0, clampUp: 0, clampDown: 0, reanchored: 0, timeRegress: 0, noBlock: 0 }`。`blockIntervalMs` 可读属性。

### 4.3 `timeOf(blockNumber, blockTimeMs) -> number`

**输入**：`blockNumber` 可 `null`/`undefined`/数值/数值字符串；`blockTimeMs` = 该块 `block_time` 的 epoch 毫秒（整秒对齐，但实现不假设对齐，只 `Math.floor(blockTimeMs/1000)*1000` 取秒桶）。

**纯函数 + 内部状态推进**，严格按下列顺序（JS 原始步骤）：

1. `secMs = Math.floor(blockTimeMs / 1000) * 1000`
2. `blk = Number(blockNumber)`
3. 若 `blockNumber == null || !Number.isFinite(blk)`：
   - `stats.noBlock++`；**不改 `_lastBlock/_lastVt`/其它计数**；返回 `blockTimeMs` 原值。
   - 注意：`blockNumber = ''`/`false` 会 `Number()` 成 0（非 null 且有限），进入正常分支；`NaN`/`Infinity` 无法 JSON 表达，Rust 以 Option/非有限处理。
4. 若 `_lastBlock === null || blk < _lastBlock`（首块或块号倒退）：
   - 若 `_lastBlock !== null` → `stats.reanchored++`
   - `_lastBlock = blk`；`_lastVt = secMs`；`stats.blocks++`；返回 `secMs`（锚在该块所在秒起点）。
5. 若 `blk === _lastBlock`：返回 `_lastVt`（**不增计数**）。
6. 推进：
   - `lastSecMs = Math.floor(_lastVt / 1000) * 1000`
   - `lastPhase = _lastVt - lastSecMs`（∈ [0,1000)）
   - `s = Math.max(0, Math.round((secMs - lastSecMs) / 1000))`（与上一块所在秒的整秒差；因两侧均为整秒桶，差值恒为 1000 的整数倍，无半值问题）
   - 若 `secMs < lastSecMs` → `stats.timeRegress++`（但仍继续计算，**不提前返回**）
   - `y = lastPhase + (blk - _lastBlock) * blockIntervalMs`
   - `lo = s * 1000`；`hi = (s + 1) * 1000`
   - 若 `y < lo` → `y = lo`；`stats.clampUp++`（节拍落后于秒边界 → 拍起到秒初）
   - 否则若 `y >= hi` → `y = hi - 1`；`stats.clampDown++`（节拍越过秒末 → 压到该秒最后一毫秒；**恰好等于 hi 也回钳**）
   - `_lastBlock = blk`；`_lastVt = lastSecMs + y`；`stats.blocks++`；返回 `_lastVt`。

**不变量（单测断言）**：
- 同块全部 tick 同刻；相邻块间隔 ≥ `blockIntervalMs`（抬升只会拉大间隔；回钳场景下理论间隔仍 ≥ interval？见 A13 随机流：断言 ≥400ms 在 ±1ms 抖动下；固定 450 节拍无回钳）。
- 正常前进时 `Math.floor(vt/1000)*1000 === blockTimeMs 的秒桶`（A6b/A11）；`vt` 单调不减（含时间倒退时因 `s=0, y≥0` 恒不小于 `lastSecMs`，而 `lastSecMs ≤ _lastVt`）。
- **首块必须锚在秒初**：`timeOf(100, S) = S`，而非 `S + 真实相位`；最多 20 个块内收敛到真实时刻 ±60ms（450ms 节拍下残差 = 初始相位 mod 50ms + 抖动，A15）。
- 含停顿真实流（每 400 块 +1s 停顿）：协议 450ms 回钳 0 次（A16b），停顿由秒边界抬升（`clampUp`）逐次重新对齐，相邻间隔恒 ≥450ms（A16c）。
- 真实出块 440ms 而用 450 节拍：回钳占比 >1%，节拍校验失败；显式 `blockIntervalMs=440` 校验通过（A17/A17b）。

**边界样例（真值表）**：

| 调用序列（S 为整秒） | 结果 | stats |
|---|---|---|
| `(100, S)` | `S` | blocks=1 |
| `(100, S)` 再调 | `S` | 不变 |
| `(101, S)` | `S+450` | blocks=2 |
| `(102, S)` | `S+900` | blocks=3 |
| `(103, S)`（y=1350 ≥1000） | `S+999` | blocks=4, clampDown=1 |
| `(104, S+1000)` | `S+1000+449`（lastPhase=999，+450=1449 → 相对 lastSec=S 的 y=1449，s=1 → lastSec+1449） | clampDown 不变 |
| `(200,S)`、`(201,S)`、`(202,S+1000)` | `S`、`S+450`、`S+1000`（y=900 < lo=1000 → 抬到 1000） | clampUp=1 |
| `(203,S+1000)` | `S+1450`（phase 450） | — |
| 先 `(300,S)`、`(301,S)` 再 `(299,S+5000)` | `S+5000` | reanchored=1 |
| 先 `(400,S+1000)` 再 `(401,S)` | `S+1000`（s=0, y=lastPhase(0)+450=450 → vt=S+1450? 注意：lastSecMs=S+1000，lastVt=s+1000+0；blk+1: y=0+450=450，vt=S+1450 ≥ S+1000；timeRegress=1）| timeRegress=1 |
| `(null, S+123)`、`(undefined, S+456)` | 分别原样 `S+123`/`S+456` | noBlock=2，状态不变 |

> 最后一行「A8」对应 JS 单测断言 `vt >= S + 1000 && timeRegress===1`（精确值由上式给出 `S+1450`，fixture 可用精确值锁定）。

### 4.4 `checkCadence() -> {ok, clampDownRatio, blocks, clampDown}`

- `blocks = stats.blocks`
- `clampDownRatio = blocks > 0 ? stats.clampDown / blocks : 0`（f64 除法，与 JS 一致）
- `ok = clampDownRatio <= 0.01`（**含端**；blocks=0 时 ratio=0 → ok=true）
- 回测引擎据此在 `clampDownRatio > 0.01` 时打 `[ERROR]` 留痕（M2 接线；源码锁 C6d：标注先于索引构建、ERROR 先于 per-token 索引）。

### 4.5 `annotate(ticks) -> number`

- 输入按链上真序（块号、日志序）已排序的数组；**内部不排序**（调用方保证；乱序会被 `reanchored` 检测）。
- 逐项：`if (!t || t.timestamp == null) continue;` → `t.vt = timeOf(t.block_number, t.timestamp); n++`。
  - `timestamp === 0` 合法（`0 == null` 为 false）；`timestamp === undefined/null` 跳过且**不调 `timeOf`（不产生 noBlock）**。
  - 只写 `vt` 字段；返回写入计数。
  - 注意 `t.block_number` 为 `null`/缺失时 `timeOf` 返回 `t.timestamp` 原值并 `noBlock++`，但 `vt` 仍被写入且计数。
- 主循环接线（M2）：`annotate(this._ticks)` 必须在构造 `_tokenTickIndex` 之前；`tickNow = tick.vt ?? tickTs`；买侧去抖/FP 重评/`buildFactorMap` as-of/touch 用 `tickNow`，卖确认窗 `_sellConfirmDebouncer.advance(tickTs)` 恒用整秒 `tickTs`；`memPullTicksFromIndex` 二分上界优先 `rows[mid].vt ?? rows[mid].timestamp`；开关 `backtestConfig.blockClock !== false`（缺省开）；`backtest.blockIntervalMs` 显式覆盖，非法值构造即抛。
- 与实盘差异：实盘无 BlockClock（墙钟尾随去抖）；回测开块时钟后 200ms 去抖按块评估；合成真值流下实盘尾随去抖 vs 回测块时钟逐块评估段一致率 ≥95%（D1/D2）。

### 4.6 Rust API 建议

```rust
pub const DEFAULT_BLOCK_INTERVAL_MS: f64 = 450.0;

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BlockClockStats {
    pub blocks: u64, pub clamp_up: u64, pub clamp_down: u64,
    pub reanchored: u64, pub time_regress: u64, pub no_block: u64,
}

pub struct BlockClock { /* block_interval_ms, last_block: Option<f64>, last_vt: Option<f64>, stats */ }

impl BlockClock {
    pub fn new(block_interval_ms: Option<f64>) -> RicherResult<Self>;
    pub fn time_of(&mut self, block_number: Option<f64>, block_time_ms: f64) -> f64;
    pub fn check_cadence(&self) -> CadenceReport; // {ok, clamp_down_ratio, blocks, clamp_down}
    pub fn annotate(&mut self, ticks: &mut [serde_json::Value]) -> usize; // 或 typed TickClockInput
    pub fn stats(&self) -> &BlockClockStats;
    pub fn block_interval_ms(&self) -> f64;
}
```

- 输入块号若来自 JSON，用 `serde_json::Value` 解析保留 JS `Number()` 语义（数字/数字串/布尔/null）；推荐 typed `Option<f64>` 主路径 + adapter 处理 quirks。

---

## 5. `sell-debounce.js`（M1，richer-core）

### 5.1 范围与导出

- 文件：`src/trading-engine/core/sell-debounce.js`（零依赖，零状态纯函数）
- 常量：`RETIRED_WS_SELL_DEBOUNCE_KEYS = ['sellDebounceMs', 'sellDebounceMinTicks', 'sellDebounceMaxWaitMs']`
- 导出函数：`retiredSellDebounceKeys`、`sellDebouncerCtorParams`、`resolveSellLegDebounce`、`sellLegDebounceByType`、`sellDebounceBypassTrace`、`sellDebounceFireTrace`、`summarizeSellLegDebounce`、`maxSellDebounceMs`
- 测试锚：`_test_sell_debounce_leg_config.cjs` B 段（B1~B20）；A 段服务端归一化（`StrategyEngine.normalizeSellLegDebounce`，归 M1 的 `richer-strategy`，本 spec 标接口依赖）；C~L 端到端/页面/主包锁归 M3/M5/M6。
- 历史裁定：T263（2026-11-29 用户：「每一个卖腿都要有自己的 debounce 策略跟冻结时间，都得配置，全部作为卖出策略的一部分」）——引擎级缺省退役，不设兜底；T265 续二（按卖出点位类型覆盖确认窗）；T270（确认窗上限 3s→60s 零证据不盲卖）。

### 5.2 类型约定

**WindowParams**（确认窗三键）：`{debounceMs, minTicks, maxWaitMs}`

- 形状校验 `_isWindowParams(p)`：`p` 为非 null 对象（JS `typeof 'object'`，数组理论也通过 `_isWindowParams`，但装载校验拒数组；本函数只读不验，见下）；且三个键**均为有限 number**（`Number.isFinite`，字符串数字不算）：
  - `debounceMs > 0`（`0` 非法）
  - `minTicks >= 0`
  - `maxWaitMs >= 0`
  - 本函数**不检查整数性/上界**（`minTicks:1.5`、`debounceMs:999999` 在 `_isWindowParams` 为真；这些由 `StrategyEngine.normalizeSellLegDebounce` 拒启/400；若绕过装载直接调 `resolveSellLegDebounce`，则照形状放行——B17 只保证非法覆盖条目回落基础窗，不抛）。
- `minTicks` 非整数、`debounceMs` 越界在 `resolveSellLegDebounce` 里不拦；引擎装载已拦截。

**Strategy 形状（装载后）**：
- `id: string`（错误文案用；缺失时文案 `?`）
- `action`（本模块除 `summarize`/`max` 过滤 `action === 'sell'` 外不检查）
- `bypassDebounce: boolean`（严格 `=== true` 才旁路）
- `sellDebounce: WindowParams | null`
- `sellDebounceByType?: { [typeId]: WindowParams } | null`（装载后归一产物）

**Leg 原始形状**（未装载直调）：`sellDebounce.byType` 挂在段内。

### 5.3 函数逐一契约

#### `retiredSellDebounceKeys(wsSection) -> string[]`

- `s = wsSection && typeof wsSection === 'object' ? wsSection : {}`（null/undefined/字符串/数字 → `{}`；数组按对象处理）。
- 按 `RETIRED_WS_SELL_DEBOUNCE_KEYS` 固定顺序 filter `Object.prototype.hasOwnProperty.call(s, k)`。
- **只看实验 config 自身的 ws 段**（不看 `baseConfig`）；键存在即算，**值无关**（即使 `undefined`/`null`/`0` 也算在场）。
- 返回新数组；空段 → `[]`。引擎仅据此打启动告警一次，不拒启（存量实验标准段普遍带 `sellDebounceMinTicks:5`）。
- 例：`{sellDebounceMs:3500, foo:1, sellDebounceMinTicks:5}` → `['sellDebounceMs','sellDebounceMinTicks']`。

#### `sellDebouncerCtorParams(mode, onFire) -> object`

- 返回 `{ debounceMs: 0, minTicks: 0, maxWaitMs: 120000, mode, onFire }`（中性占位：T263 起无引擎级缺省；`debounceMs:0` 下 touch 即 fire 仅为独立使用/单测兜底；引擎每次 touch 必带腿级三键）。`onFire` 原样引用透传。
- 校验：无（不校验 mode 取值，引擎传 `'real'|'virtual'`）。

#### `sellLegDebounceByType(strategy) -> object | null`

- `!strategy || typeof strategy !== 'object'` → `null`。
- 若 `strategy.sellDebounceByType && typeof === 'object'` → 返回它（**优先，即使为空对象 `{}` 或不含目标键也不回落 `sellDebounce.byType`**）。
- 否则若 `strategy.sellDebounce` 为对象且 `sellDebounce.byType` 为对象 → 返回它。
- 否则 `null`。

#### `resolveSellLegDebounce(strategy, typeKey = null) -> { immediate, params, typeKey }`

逐分支（顺序敏感）：

1. `strategy && strategy.bypassDebounce === true` → 返回 `{ immediate: true, params: null, typeKey: null }`（旁路恒生效，覆盖表不改变旁路；`typeKey` 恒 null）。
2. `bt = typeKey ? sellLegDebounceByType(strategy) : null`（`typeKey` 为 falsy：`null/undefined/''/0` → 不做覆盖查找）。
3. `ov = bt && hasOwn(bt, typeKey) ? bt[typeKey] : null`
4. `useOv = _isWindowParams(ov)`
5. `p = useOv ? ov : (strategy ? strategy.sellDebounce : null)`
6. 若 `_isWindowParams(p)`：
   - 返回 `{ immediate: false, params: { debounceMs: p.debounceMs, minTicks: p.minTicks, maxWaitMs: p.maxWaitMs }, typeKey: useOv ? typeKey : null }`
   - **params 是新建三键副本**（键序 debounceMs/minTicks/maxWaitMs；改返回值不污染 strategy）。
   - 覆盖命中 → `typeKey = 传入 typeKey`（原样，不做 String 转换）；无覆盖/覆盖条目非法 → 回落基础三键且 `typeKey = null`。
   - **非法覆盖条目视同无覆盖回落基础三键（B17）**：不抛、不冒充（装载校验本应拒启，本函数只读不验）。
7. 否则 **throw**：
   - message 模板：
     `卖腿[${strategy ? strategy.id : '?'}] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: ${JSON.stringify({ bypassDebounce: strategy ? strategy.bypassDebounce : undefined, sellDebounce: p })}`
   - 触发形状：无任何配置、仅 `sellDebounce:{minTicks:8}` 部分段、`debounceMs:0`、`bypassDebounce:'true'`（字符串）、`strategy=null`、`sellDebounce:null`/`{}` 等。
   - 错误文案含腿 id（`?` 兜底）与 `去抖配置非法`/`T263`/`引擎级缺省已退役`（测试 B3/D7 以子串断言；对拍须锁子串与关键字段）。

**typeKey 覆盖示例**：
- 装载后 `{bypassDebounce:false, sellDebounce:W, sellDebounceByType:{low_cap:WF, mid_cap:WM}}`：
  - `resolve(leg,'mid_cap')` → `{immediate:false, params:WM, typeKey:'mid_cap'}`
  - `resolve(leg,'high_cap')` → 基础 `W`, `typeKey:null`
  - `resolve(leg,null)` / `resolve(leg)` → 基础 `W`, `typeKey:null`
- 原始腿 `{sellDebounce:{...W, byType:{low_cap:WF}}}`，`resolve(raw,'low_cap')` → `WF`, `typeKey:'low_cap'`。
- 旁路腿即便带覆盖表仍 `{immediate:true, params:null, typeKey:null}`。
- 覆盖条目非法（`debounceMs:0` / 非对象）→ 回落基础窗，`typeKey:null`。

#### `sellDebounceBypassTrace() -> { mode: 'bypass' }`

- 新对象（每次调用新引用）；单键。

#### `sellDebounceFireTrace(info, fireTs) -> object`

- 输入 `info` = `SellConfirmDebouncer` fire 快照 `{startTs, ticksSeen, debounceMs, minTicks, maxWaitMs, forced, typeKey}`；`fireTs` = fire 时刻（real=`Date.now()`、virtual=虚拟 fireTs）。
- 输出键序（JSON 对比键序无关，但键集合严格）：
  ```
  {
    mode: 'window',
    debounceMs: info.debounceMs,
    minTicks: info.minTicks,
    maxWaitMs: info.maxWaitMs,
    waitMs: Math.max(0, Math.round(fireTs - info.startTs)),
    ticks: info.ticksSeen,
    // 仅 info.typeKey 为 truthy 时追加：
    type: info.typeKey,          // 覆盖窗类型 id；基础窗/空串不带该键
    // 仅 info.forced === true 时追加：
    forced: true
  }
  ```
- `waitMs`：毫秒四舍五入（`Math.round`），下限 0（时钟回拨/取整下限 0 → B7 `startTs > fireTs` 得 0）。
- `forced` 只在严格 `=== true` 时出现；`forced:false` 不写键。
- `type` 用 `if (info.typeKey)` 判 truthy（`''`/`null`/`undefined`/`0` 不带键）。
- 例：`info={startTs:1000,ticksSeen:6,debounceMs:3500,minTicks:5,maxWaitMs:120000,forced:false}`，`fireTs=4512` → `{mode:'window',debounceMs:3500,minTicks:5,maxWaitMs:120000,waitMs:3512,ticks:6}`。
- 强制例：`ticksSeen:3, forced:true, fireTs:120003` → `waitMs:119003, ticks:3, forced:true`。
- 覆盖例：`typeKey:'mid_cap'` → 追加 `type:'mid_cap'`。

#### `summarizeSellLegDebounce(strategies) -> string`

启动日志核对锚（两引擎启动时打一行）。逐条：

1. `for s of strategies || []`：
   - `!s || s.action !== 'sell'` → 跳过（买腿忽略）。
   - `r = resolveSellLegDebounce(s)`（非法卖腿**会抛**——启动防线前方应已拒启；不兜底）。
   - `r.immediate` → `bypass++`，继续。
   - 确认窗：`label = 冻结${p.debounceMs}ms·证据${p.minTicks}tick·上限${Math.round(p.maxWaitMs / 1000)}s`；`groups[label] = (groups[label]||0) + 1`。
2. `parts = []`
   - 若 `bypass > 0` → `parts.push('立即卖×' + bypass)`（**旁路恒排最前**）。
   - 确认窗分组按 label 做 `localeCompare` 升序（注意不是数值排序：`"冻结1000…" < "冻结1500…" < "冻结2500…" < "冻结3500…证据5…" < "冻结3500…证据8…" < "冻结8000…"`，而 `"冻结800ms"` 排在 `"冻结8000ms"` 之前/之后取决于字符比较——`"800"` 与 `"8000"` 前缀相同，`"冻结800ms"` 中 `m`(109) < `"冻结8000ms"` 中 `0`(48)? 实际 `'800ms'` vs `'8000ms'`: 第 4 字符 `m`(109) vs `0`(48)，故 `"8000ms"` 排在 `"800ms"` 前）。**实现须与 Node 默认 locale 的 `localeCompare` 逐条锁定；建议 fixture 覆盖多值并要求 Rust 采用码点比较（对现行标签集实测一致），差异列 OPEN-QUESTION Q6**。
   - 每个分组 `parts.push(`${label}×${n}`)`。
3. 按类型覆盖统计（**独立第二趟遍历**）：
   - `for s of strategies || []`：跳过 `!s || s.action !== 'sell' || s.bypassDebounce === true`（注意：只跳过严格旁路；**此趟不调 `resolveSellLegDebounce`**）。
   - `bt = sellLegDebounceByType(s)`；`for [k,v] of Object.entries(bt || {})`：仅 `_isWindowParams(v)` 的合法条目计入；`key = `${k}:${_windowLabel(v)}``；`byType[key]++`。
   - 若 `byType.size > 0`：`parts.push('按类型覆盖 ' + [...byType].sort((a,b)=>a[0].localeCompare(b[0])).map(([k,n])=>`${k}×${n}`).join(' + '))`。
4. 返回 `parts.join(' ｜ ')`（分隔符：两个空格 + 全角竖线 U+FF5C + 两个空格）。空列表/无卖腿 → `''`。

**逐位样例**：
- `legs=[bypass×2, W(3500/5/120s), (2000/0/120s), (3500/8/120s), buy leg]` →
  `立即卖×2 ｜ 冻结2000ms·证据0tick·上限120s×1 ｜ 冻结3500ms·证据5tick·上限120s×1 ｜ 冻结3500ms·证据8tick·上限120s×1`
- 带 byType `{low_cap:WF(1000/1/60s), mid_cap:WM(8000/5/60s)}` + 基础 W 各一腿 →
  `冻结3500ms·证据5tick·上限120s×2 ｜ 按类型覆盖 low_cap:冻结1000ms·证据1tick·上限60s×1 + mid_cap:冻结8000ms·证据5tick·上限60s×1`
- 主包 40 腿（F21）：
  `立即卖×10 ｜ 冻结1000ms·证据1tick·上限60s×5 ｜ 冻结1500ms·证据3tick·上限60s×11 ｜ 冻结2500ms·证据3tick·上限60s×10 ｜ 冻结3500ms·证据5tick·上限120s×1 ｜ 冻结3500ms·证据8tick·上限120s×1 ｜ 冻结8000ms·证据5tick·上限60s×2 ｜ 按类型覆盖 low_cap:冻结1000ms·证据1tick·上限60s×10 + mid_cap:冻结8000ms·证据5tick·上限60s×10`

#### `maxSellDebounceMs(strategies) -> number`

- 初始 `max = 0`。
- 对 `strategies || []` 中 `s && s.action === 'sell'`：
  - `r = resolveSellLegDebounce(s)`（非法腿抛）；
  - `!r.immediate && r.params.debounceMs > max` → `max = r.params.debounceMs`；
  - **无论旁路/确认窗**，再遍历 `Object.values(sellLegDebounceByType(s) || {})`，凡 `_isWindowParams(v)` 且 `v.debounceMs > max` → `max = v.debounceMs`（计入按类型覆盖窗；否则中等市值 8s 窗在回放末尾永不被冲刷，B18/L9 事故反证）。
- 空列表/只有旁路且无合法覆盖 → `0`。
- 用途（M2 回测收尾）：`this._sellConfirmDebouncer.advance(lastTickTs + this._maxSellDebounceMs + 1)`；`_maxSellDebounceMs = maxSellDebounceMs(loadedLegs)`。注意只推进 `debounceMs`，未含 `maxWaitMs`（残留 pending 若 `minTicks>0` 且证据不足在收尾可能不 fire——与 JS 行为一致，不"修"）。
- 与 `resolveSellLegDebounce` 的一致性：`summarize`/`max` 均对非法卖腿执行 `resolve` 抛错；两趟覆盖统计不规则旁路腿会读取 `sellDebounceByType`（见上）。

### 5.4 与引擎/回测差异（消费侧契约，实现接线时对齐）

- 两引擎 `_evaluateSellPath`（实时/回测、`_evaluateSellPathAt`）分流：调用 `resolveSellLegDebounce(leg, pointTypeId)`；`immediate=true` → `clear(token)` 并立即 `_emitSellSignal(..., {mode:'bypass'})`；否则 `touch(token, tick, { ...params, ...(typeKey?{typeKey}:{}) })`，返回 `{success:false, reason:'卖出确认去抖中'}`。
- 触发腿的 pointType 来源：优先门层分类产物 `pointType.type`（`_factorSellFilterEvaluate` 返回），无产物时现分类（`sell-point-type-router`）；卖过滤门关闭时现分类。`touch` 第三参为新建对象（无 `typeKey` 键时确实不携带该键，D5b 断言 `!('typeKey' in params)`）。
- 旁路留痕对象 `{mode:'bypass'}`；确认窗 fire 重评仍真才写 `sellDebounceFireTrace(info, fireTs)` 到 `signal.metadata.sellDebounce`；硬出口不传留痕（`metadata` 无 `sellDebounce` 键）。
- 回测 `fireTs` 为虚拟时刻（如 4512），实时 `fireTs=Date.now()`；`ticks` 为 `info.ticksSeen`；`waitMs` 按上式。
- `sellDebounceByType` 优先于 raw `sellDebounce.byType`；`StrategyEngine.normalizeSellLegDebounce` 负责合法性（三键齐全/数字字符串转 Number/键序归一/未知键/上界/整数/byType 校验），本模块只读不验。

### 5.5 Rust API 建议

```rust
pub const RETIRED_WS_SELL_DEBOUNCE_KEYS: [&str; 3] = ["sellDebounceMs", "sellDebounceMinTicks", "sellDebounceMaxWaitMs"];

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct WindowParams { pub debounce_ms: f64, pub min_ticks: f64, pub max_wait_ms: f64 }
// serde rename: debounceMs/minTicks/maxWaitMs

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct SellDebounceResolution {
    pub immediate: bool,
    pub params: Option<WindowParams>,
    pub type_key: Option<String>, // serde rename typeKey
}
pub fn retired_sell_debounce_keys(ws_section: Option<&serde_json::Value>) -> Vec<&'static str>;
pub fn sell_debouncer_ctor_params(mode: &str) -> SellDebouncerCtorParams; // onFire 在 Rust 侧为回调由消费方持有
pub fn sell_leg_debounce_by_type<'a>(strategy: Option<&'a serde_json::Value>) -> Option<&'a serde_json::Value>;
pub fn resolve_sell_leg_debounce(strategy: Option<&serde_json::Value>, type_key: Option<&str>) -> RicherResult<SellDebounceResolution>;
pub fn sell_debounce_bypass_trace() -> BypassTrace;
pub fn sell_debounce_fire_trace(info: &FireInfo, fire_ts: f64) -> FireTrace;
pub fn summarize_sell_leg_debounce(strategies: Option<&[serde_json::Value]>) -> RicherResult<String>;
pub fn max_sell_debounce_ms(strategies: Option<&[serde_json::Value]>) -> RicherResult<f64>;
```

- 输入侧建议保留 `serde_json::Value` 视图（因 `hasOwnProperty`、`typeof`、`Number.isFinite` 对缺失/null/字符串/数组的区分），或定义与 JSON 同构的 typed 结构并在反序列化时拒绝类型错配。
- `Error` 的 message 需逐字复刻（至少 id/`去抖配置非法`/JSON 段），供日志与 D7 测试子串。

---

## 6. `replay-yield.js`（M1，richer-core）

### 6.1 范围与导出

- 文件：`src/trading-engine/core/replay-yield.js`
- 导出：`REPLAY_YIELD_SLICE_MS = 8`、`createReplayYielder(opts)`
- 测试锚：`_test_replay_yield.cjs` B 段（时间片/统计/非法值）、C 段（决策中性）；A 段为 Node 事件循环饿死事故复现（Rust 无此问题，但须保留「不让出饿死 I/O」的问题背景与观测语义）；D 段引擎源码锁（M2）。
- 事故：T253（2026-11-28）回放主循环全微任务链饿死事件循环，写缓冲 INSERT 挂 107.9s 超时、每轮丢约 142 条信号行；修复=主循环每 tick 顶部按墙钟 8ms 片显式让出；**决策中性**（墙钟只决定何时让出，不参与任何回放判定；回放串行语义不变）。

### 6.2 契约

**构造** `createReplayYielder({ sliceMs = 8, now = Date.now, schedule = setImmediate } = {})`

- 校验：`!(Number.isFinite(sliceMs) && sliceMs > 0)` → throw（message `createReplayYielder: sliceMs 须为正数（收到 ${sliceMs}）`）。
  - 合法：正有限数值（可为小数）；非法：`0 / 负数 / NaN / Infinity / '8'(字符串) / null / undefined(→ 默认 8，注意 destructuring 缺省仅当 undefined 时生效；传 null 不触发缺省→校验失败)`。
  - B5 断言 `[0,-1,NaN,Infinity,'8',null]` 六者全 throw；缺省 `REPLAY_YIELD_SLICE_MS === 8`，`createReplayYielder().stats().sliceMs === 8`。
- 内部状态：`lastYieldMs = null`；`stats = { yields: 0, maxGapMs: 0 }`（`sliceMs` 不存 stats，读取闭包变量）。
- 依赖注入：`now: () => number`（默认 `Date.now`）、`schedule: (cb: () => void) => unknown`（默认 `setImmediate`；**JS 源码不得出现 `setTimeout`**，见 D3；Node `setImmediate` 走 check 相，完整一轮事件循环；若用 `setTimeout` 至少多等 1ms）。

**`tick() -> Promise<void> | undefined`**

1. `t = now()`
2. 若 `lastYieldMs !== null && t - lastYieldMs < sliceMs` → 返回 `undefined`（**严格小于**；进度未到时间片零 `await` 开销；`t === lastYieldMs + sliceMs` 恰好到片**要让出**，B3）。
3. `gapMs = lastYieldMs === null ? 0 : t - lastYieldMs`
4. 返回新 Promise，并 `schedule(cb)`；当 `cb` 执行时：
   - `lastYieldMs = now()`（**以回调执行时刻=让出结束点为下一片起点**，不是请求时刻；B4）
   - `stats.yields++`
   - `if (gapMs > stats.maxGapMs) stats.maxGapMs = gapMs`（gap 取**请求时**相对上次让出完成时刻的差；首次让出 gap=0 不计入 max）
   - `resolve()`
5. 调用方若未等 Promise resolve 就再次 `tick()`（JS 主循环约定 `await`，不会发生），`lastYieldMs` 仍是旧值——重叠调用不在契约内（Rust 侧以单 pending 约束；见下）。

**`stats() -> { sliceMs, yields, maxGapMs }`**

- **每次返回新对象**（外部修改不污染内部，B4）；字段顺序 sliceMs/yields/maxGapMs。

### 6.3 语义要点与边界

- **首次 `tick()` 恒让出**（`lastYieldMs === null` 不看 `t`），返回 Promise 且 `schedule` 恰排一次；`yields` 在回调执行后才变 1（B1）。
- 让出回调执行前 `stats().yields` 不变；多个 `tick()` 进入时未到片返回 `undefined` 且**零调度**（B2）。
- `maxGapMs`：相邻两次让出完成时刻的最大间隔（B4：1008→1028 请求 gap=20，回调在 1400 执行后 `lastYieldMs=1400`、`maxGapMs=20`；随后 1407 未到片、1408 到片）。
- 时钟回拨（`t < lastYieldMs`）：`t - lastYieldMs < sliceMs` 恒真（负数）→ 返回 `undefined`，不抛；`maxGapMs` 不会变小。
- **决策中性**：`tick()` 只影响调度与观测，不读写任何虚拟时钟/因子/交易状态；开启/关闭让出对同一批 tick 的处理序与虚拟时钟逐位相同（C2）；让出点在宏任务边界，先前排队的微任务续体先跑完（C1）。
- **主循环接线（M2）**：`for (const tick of this._ticks) { const _yieldP = this._replayYield.tick(); if (_yieldP) await _yieldP; ... }`——tick 体最顶、先于首个 `await` 与首个 `continue`，全文件恰一处调用；收尾日志带 `事件循环让出=${_ry.yields}次(最长占用${_ry.maxGapMs}ms)`（D4）。D1/D2/D4 是源码锁，Rust 实现不涉及 JS 源码锁，但日志字段与计数须保留供跑批观测。
- 让出器本身不检查时间片外的任何条件；不吞异常；`schedule` 抛错会从 `tick()` 同步抛（JS 构造 Promise executor 内 `schedule` 抛错会 reject）。Rust 无需调度异常路径。

### 6.4 Rust 迁移设计（无需让出，但保留观测语义）

Rust 单线程回放中不存在 Node 微任务饿死问题，**不需要也不会真实让出事件循环**；但必须保留可观测统计与「时间片判定」语义，使对拍、日志与性能口径一致，且未来若回放接入 I/O worker 可平滑恢复真实让出：

建议两阶段 API（精确复刻 B4 的「请求时算 gap、完成时更新锚」）：

```rust
pub const REPLAY_YIELD_SLICE_MS: f64 = 8.0;

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ReplayYieldStats { pub slice_ms: f64, pub yields: u64, pub max_gap_ms: f64 }

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PendingYield { pub gap_ms: f64 }

pub struct ReplayYielder {
    slice_ms: f64,
    last_yield_ms: Option<f64>,
    yields: u64,
    max_gap_ms: f64,
}

impl ReplayYielder {
    pub fn new(slice_ms: Option<f64>) -> RicherResult<Self>; // None→8.0；非法 Err
    /// 主循环每 tick 顶部调用；返回 Some(gap) 表示「到片（JS 会让出）」。
    /// 不修改 last_yield_ms/yields（对应 JS 仅 schedule，尚未执行回调）。
    pub fn tick(&mut self, now_ms: f64) -> Option<PendingYield>;
    /// 无 I/O 的 Rust 回放中由调用方（或 tick 内部便捷封装）立即完成：
    /// last_yield_ms = now_ms_at_completion; yields += 1; max_gap_ms = max(max_gap_ms, pending.gap_ms)。
    pub fn complete(&mut self, pending: PendingYield, completion_now_ms: f64);
    pub fn stats(&self) -> ReplayYieldStats; // 每次新值（Copy 结构等价）
}
```

- 便捷方法 `pub fn maybe_yield(&mut self, now_ms: f64) -> bool`（tick→若 Some 立即 complete(同刻) 并返回 true）供不关心两阶段语义的回放循环使用；**但与 JS B4 依赖「请求时刻≠完成时刻」的观测值不同**，若对拍要求 include maxGap 精确序列，须用两阶段 API 注入完成时刻。默认同刻完成时 `max_gap_ms` 记录相邻 tick 调用时刻差。
- 真实运行时（CLI/M2 回放）可用 `std::time::Instant` 提供 `now_ms`，或用注入的虚拟时钟（决策中性：墙钟只影响 yields/maxGap 两个观测数，不得进入任何状态/结果）。
- 与 JS 差异（文档化）：Rust 不在 `tick()` 返回时天然暂停；主循环调用 `tick()` 后继续执行下一 tick，仅在观测上等价。若需要与 JS 同形日志，在收尾打印相同格式 `事件循环让出=N次(最长占用Xms)`（X 为 `max_gap_ms` 的 JS 数值字符串格式）。
- `slice_ms` 默认 8；校验 `finite && > 0`，字符串直接类型失败（与 JS `'8'` 抛一致）。参数为 `Option<f64>`：`None` 用 8.0；JSON `null` 在 JS 是「传入 null 触发校验失败」而非缺省——反序列化层须区分缺失键与 `null`（缺失=缺省 8.0，null=Err）。

---

## 7. `SellConfirmDebouncer.js`（M1 建议，richer-core）

### 7.1 范围与导出

- 文件：`src/trading-engine/core/SellConfirmDebouncer.js`
- 导出：`SellConfirmDebouncer`（class）
- 测试锚：`_test_sell_debounce_mechanisms.cjs`（virtual/real 双模式、双门槛、T270 盲卖现场、T109/T109b 去重、null 扫描、腿级覆盖）；`_test_sell_debounce_leg_config.cjs` C 段（fire 快照/typeKey）；`_test_backtest_block_clock.cjs` B4（卖确认窗按整秒 tickTs 推进）。
- 事故反证：
  - T109（0x89e4）：两段喂食双投递使 `minTicks` 证据双计提前 fire → 同 tick 去重。
  - T109b（0x1cffe 交错回推）：相邻单值去重漏过乱序回推 → `seenKeys` Set 全窗去重，有界 ≤`minTicks+1`。
  - T270（0xb96de1cf…7777）：确认窗上限 3s 零证据强制 fire = 按陈旧快照盲卖；主包上限改 60s（机制保留逃生门）。**不得改变强制 fire 语义**。

### 7.2 构造与状态

`new SellConfirmDebouncer({ debounceMs, minTicks = 0, maxWaitMs = 120000, mode = 'real', onFire })`

- `debounceMs` **无缺省**（缺省 undefined；`undefined <= 0` false，建 pending 时 timer/比较用 undefined 行为见下；引擎经 `sellDebouncerCtorParams` 传 `debounceMs:0`）。
- `mode`: `'real'` 默认 | `'virtual'`；其它值按 `mode === 'virtual'` 判定（非 virtual 走 real 分支）。
- `pending: Map<tokenAddress, Entry>`；`stats = { fired: 0, suppressed: 0, forceFired: 0, deduped: 0 }`。
- `get size()`：`pending.size`。

**入口 Entry（virtual / real 共有字段）**：
`startTs, ticksSeen, tick, seenKeys: Set<string>, debounceMs, minTicks, maxWaitMs, armed: boolean (minTicks > 0), typeKey: string|null`
real 额外：`debounceTimer, maxTimer`（初始 null）。

### 7.3 身份键 `tickIdentity(tick)`

```
if (!tick) return null
tx = tick.txHash || tick.tx_hash           // 首个 truthy（空串回退另一键）
li = tick.logIndex != null ? tick.logIndex : tick.log_index   // 0 合法
if (!tx || li == null) return null
return `${tx}:${li}`
```
- 同时支持实时 camelCase 与回测 snake_case；均缺键 → `null`（无链上键 tick 按独立证据计，旧语义兼容）。
- `li` 为 0 有效；`tx` 为空串/false/undefined 时回退；同一 `tx` 不同 `logIndex` 为不同 tick（聚合交易多事件各计一份证据）。
- Rust：`tickKeyOf(tick) -> Option<String>` 按同模板；`li` 的字符串化按 JS 模板语义（整数无小数点；若输入为字符串则原样）。

### 7.4 `touch(tokenAddress, tick, legOpts)`

**参数**：
- `tick`: tick 对象或 `null`（扫描兜底快照评估）。virtual 模式起窗必须带 `timestamp`（毫秒）。
- `legOpts`: 可选 `{minTicks?, debounceMs?, maxWaitMs?, typeKey?}`（腿级覆盖，直接传来自 `sell-debounce.resolveSellLegDebounce` 的三键副本 + 可选 `typeKey`）。

**精确步骤**：

1. `opt = legOpts || {}`
2. `debounceMs = opt.debounceMs != null ? opt.debounceMs : this._debounceMs`
3. **若 `debounceMs <= 0`**：
   - `stats.fired++`
   - `this._onFire(tokenAddress, tick, this._mode === 'virtual' ? tick.timestamp : Date.now())`
     - 回调**仅 3 参**，无 `info` 第 4 参（C6 断言 `info === undefined`；绕过分流直调才有的兜底语义）。
     - virtual 下 `tick` 为 null 会抛 TypeError（读 `tick.timestamp`）——按 JS 原样（不新增兜底）。
   - `return`
4. `minTicks = opt.minTicks != null ? opt.minTicks : this._minTicks`；`maxWaitMs` 同理。
5. `key = tickIdentity(tick)`
6. `existing = pending.get(tokenAddress)`
7. **若已 pending**（首真起算，后续 touch 不重置、不修改已固化的三键/`typeKey`）：
   - 若 `key != null && existing.seenKeys.has(key)` → `stats.deduped++`；`return`（**不增 suppressed、不计证据、不触发 fire 检查**）。
   - `stats.suppressed++`
   - 若 `tick != null`：
     - `existing.ticksSeen++`
     - 若 `key != null && existing.seenKeys.size <= existing.minTicks` → `seenKeys.add(key)`（**封顶 ≤ minTicks+1**：初始 arm 键占 1；在 size 为 `minTicks+1` 后不再加。注意 `minTicks=0` 时初始有键 size=1 > 0，永不再加；初始无键 size=0 <= 0 可加一次达到 1。封顶后重复 key 不再被拦截，但 `ticksOk` 已单调为真，零行为差异——文档化）。
   - 若 `this._mode === 'real'` → `this._tryFire(tokenAddress, existing, Date.now(), false)`（双门即时检查；时间未到等 debounce timer；证据凑齐且时间到则即时 fire）。
   - `return`
8. **无 pending**：
   - **virtual**：
     - 若 `tick == null` → `return`（扫描快照无 timestamp，虚拟时钟无法起算，no-op；不建 pending、不计数）。
     - `pending.set(tokenAddress, { startTs: tick.timestamp, ticksSeen: 0, tick, seenKeys: new Set(key != null ? [key] : []), debounceMs, minTicks, maxWaitMs, armed: minTicks > 0, typeKey: _touchTypeKey(opt) })`
     - 不 fire（即使时间窗<=0 已在第 3 步处理；证据门至少 0）。`ticksSeen` 不计首真 tick（arm 不计证据）。
   - **real**：
     - `now = Date.now()`
     - entry = `{ startTs: now, ticksSeen: 0, tick, debounceTimer: null, maxTimer: null, seenKeys: Set([key] if key), debounceMs, minTicks, maxWaitMs, armed: minTicks > 0, typeKey: _touchTypeKey(opt) }`
     - `entry.debounceTimer = setTimeout(() => this._tryFire(tokenAddress, entry, Date.now(), false), entry.debounceMs)`
     - 若 `entry.armed && entry.maxWaitMs > 0` → `entry.maxTimer = setTimeout(() => this._fire(tokenAddress, entry, Date.now(), true), entry.maxWaitMs)`
     - `pending.set(tokenAddress, entry)`（**先挂 timer 再入 Map**；JS 单线程下 timeout 不会同步触发）。
   - `_touchTypeKey(opt)` = `opt && opt.typeKey != null ? String(opt.typeKey) : null`（`''` 保留为 `''`；数字转字符串；`undefined/null` → null）。

**关键语义**：
- `tick == null` 已 pending 时：跳过去重（key=null）、`suppressed++`、不增 `ticksSeen`、real 下仍 `_tryFire`（可能 fire：时间到且 `!armed || ticksSeen>=minTicks`；若 `minTicks>0` 且证据不足不 fire）；virtual 下不 fire（无 advance）。
- 首真 tick 自身不算证据；其身份键预占 `seenKeys`（arm 的 wallet 段回推零效应）。
- 窗内后续 touch 的 `legOpts` 被忽略（不改门、不改 typeKey、不改 startTs）；仅在首真起算时固化。
- `ticksSeen` 只在已 pending 且 `tick != null` 且非重复 key 时 +1；`tick == null` 不计。

### 7.5 双门与 fire

**`_tryFire(token, entry, now, force)`**
- `elapsed = now - entry.startTs`
- `timeOk = elapsed >= entry.debounceMs`（闭区间：恰等于 fire；0 秒窗已在 touch 提前处理，但 `debounceMs=100`、`elapsed=100` fire）。
- `ticksOk = !entry.armed || entry.ticksSeen >= entry.minTicks`（`armed = minTicks > 0`；`minTicks=0` 纯时间语义）。AND 语义（时间到但证据不足不 fire；证据齐但时间未到不 fire）。
- `if (force || (timeOk && ticksOk)) this._fire(token, entry, now, force)`

**`_fire(token, entry, now, force)`**
- `clearTimeout(entry.debounceTimer); clearTimeout(entry.maxTimer);`
- `pending.delete(token)`（若已被 clear/替换？JS 直接删并 fire；正常无竞态）
- `stats.fired++`；`if (force) stats.forceFired++`
- `onFire(token, entry.tick, now, { startTs: entry.startTs, ticksSeen: entry.ticksSeen, debounceMs: entry.debounceMs, minTicks: entry.minTicks, maxWaitMs: entry.maxWaitMs, forced: force === true, typeKey: entry.typeKey != null ? entry.typeKey : null })`
  - 第 4 参 **entry 快照**：首真固化的三键 + 当前 `ticksSeen` + `forced`（布尔恒在，非强制 false）+ `typeKey`（恒在，基础窗 null）。
  - fire 后 `pending` 已删；`onFire` 内重评条件若翻假不落留痕（引擎负责）；`onFire` 内可再次 touch 同 token 起新窗（Map 已删）。
  - 若 `onFire` 抛错：异常向上传播，状态已清（与 JS 一致）。

**`advance(nowTs)`（virtual 专用）**
- 若 `mode !== 'virtual'` → `return`（no-op）。
- 对 `[...pending]` 快照逐项（`onFire` 修改 pending 不影响本趟遍历）：
  - `force = e.armed && e.maxWaitMs > 0 && (nowTs - e.startTs) >= e.maxWaitMs`（**含端**：nowTs-startTs == maxWaitMs 强制触发；`minTicks=0` 时 force 恒 false）
  - `_tryFire(token, e, nowTs, force)`
- 语义：`fireTs = nowTs`（推进时刻，不是到期时刻——与 TickDebouncer T208 不同！T270 现场 virtual `fireTs=BUY` 即后续 tick 到达时刻；**不得改成到期时刻**）。
- 死票（无后续 tick）：virtual 无 advance → 不 fire、不强制（与 real 刻意不同，文档化 parity 缝隙）。
- 强制门与时间/证据门：`force` 为真时 `_fire` 必走（`forced:true`），即使 `timeOk` 未到（由 `nowTs-startTs >= maxWaitMs` 且 maxWaitMs 可能 < debounceMs 导致）。
- 证据不足且未到 maxWait：不 fire、pending 保留（freeze 已过转等待，后续 touch 凑证据后 advance 再 fire，或到上限强制）。

**`clear(token)`**：无 entry → return；清两 timer；`pending.delete`；不改 stats。
**`clearAll()`**：清全部 timer；`pending.clear()`；不改 stats（`fired/suppressed/forceFired/deduped` 保留）。
**`get size()`**：`pending.size`。

### 7.6 两种驱动模式差异（实现须精确）

| 维度 | virtual（回测） | real（实时/虚拟？实时引擎） |
|---|---|---|
| 计时来源 | 入参 `tick.timestamp`（startTs）、`advance(nowTs)` | `Date.now()` + `setTimeout` |
| startTs | `tick.timestamp` | 首真 touch 调用时的 `Date.now()` |
| 首真 tick timestamp | 必填（有校验仅 null tick；对象无 timestamp 则为 undefined） | 任意（透传 onFire），startTs 仍用 Date.now |
| fire 时刻 fireTs | `advance(nowTs)` 的 `nowTs` | timer 回调执行时 `Date.now()`；触发现有 pending 的 `_tryFire` 用 touch 时 `Date.now()` |
| 双门即时 fire | 仅 `advance` 时检查 | 每次 touch 已 pending 时 `_tryFire(now,false)` 检查；debounce timer 到点 `_tryFire(now,false)` |
| maxWait 强制 | `advance` 时 `nowTs-startTs >= maxWaitMs`（arm 且 >0） | `maxTimer` 到点直接 `_fire(..., true)`（arm 且 maxWaitMs>0；不受证据/时间门） |
| 死票 | 不 fire（时钟静止） | maxTimer 到点强制 fire（逃生门） |
| `debounceMs<=0` | 读 `tick.timestamp`（tick null 抛 TypeError） | `Date.now()` |
| `advance` | 生效 | no-op |
| timer | 无 | debounceTimer 必设；maxTimer 仅 `armed && maxWaitMs>0` |

- **Rust 实现建议**：核心状态机与驱动解耦。提供 `VirtualDebouncer`（同步、无 Timer，`advance(now)` 确定性）与 `RealDebouncer<S: TimerScheduler, C: Clock>`（注入 `now_ms()`/`set_timeout(ms, cb)`/`clear(handle)`；M5 用真实定时器，单测用假调度队列）。两者共享 entry 逻辑/双门/fire 快照，确保语义一致；JS 测试的 real 模式断言（sleep 阈值）在 Rust 用假时钟逐条复刻（不要真实 sleep）。

### 7.7 与引擎/回测差异（消费侧）

- 两引擎构造均通过 `sellDebouncerCtorParams('real'|'virtual', (token,tick,fireTs,info)=>this._onSellDebounceFire(...))`，构造参数只是占位 `0/0/120000`；每次 touch 必带腿级三键（`resolveSellLegDebounce(strategy, pointTypeId)` 产物，含 `typeKey` 若覆盖命中）。
- 回测 `advance(tickTs)` 用**整秒 tickTs**（不受块时钟影响；B4 断言卖确认窗恒按整秒推进，收尾 `advance(lastTickTs + _maxSellDebounceMs + 1)`）。
- 回测 fire 后 `_onSellDebounceFire` 在 `_inflightEvals` 中异步重评，`fireTs` 虚拟时刻用于留痕 `waitMs`；实时用 `Date.now()`。
- 实时停流（无 tick 到达）的确认窗靠 `maxTimer` 强制 fire 后引擎重评（可能因陈旧因子盲卖——T270 已由主包上限改 60s 缓解，机制保留）；回测停流票靠 `advance` 时钟（由其他 token tick 或收尾推进）触发。

---

## 8. `TickDebouncer.js`（M1 建议，richer-core）

### 8.1 范围与导出

- 文件：`src/trading-engine/core/TickDebouncer.js`
- 导出：`TickDebouncer`（class）
- 测试锚：`_test_tick_debouncer.cjs`（A~F，T208 到期即结算 + 尾 drain）、`_test_backtest_block_clock.cjs` B 段/C9/C9b（块时钟配合、touchTs 第三参、real 无视 touchTs）。
- 事故反证：T208（2026-11-22，0x76b0 中文房间）：旧 `advance(nowTs)` 把推进时刻当 `fireTs`，静默 10s 使 FA asOf/信号 created_at/FP 锚窗漂移 10s、FP40 一票翻转；修后 `fireTs=到期时刻`。
- 与 SellConfirmDebouncer 语义相反：**burst 内每 tick 重置**（尾随去抖），卖确认窗不重置；买评估「slot 级」。

### 8.2 构造与状态

`new TickDebouncer({ debounceMs, maxWaitMs, mode = 'real', onFire })`

- `debounceMs`、`maxWaitMs` 无缺省（引擎总传）；`mode` 默认 `'real'`。
- `pending: Map<tokenAddress, Entry>`；`stats = { fired: 0, suppressed: 0 }`。
- Entry：virtual `{burstStart, lastTouch, tick}`；real `{burstStart, tick, timer, maxTimer}`。
- `get size()`。

### 8.3 `touch(tokenAddress, tick, touchTs)`

1. 若 `this._debounceMs <= 0`：
   - `stats.fired++`
   - `onFire(tokenAddress, tick, this._mode === 'virtual' ? (touchTs === undefined ? tick.timestamp : touchTs) : Date.now())`
   - `return`（3 参；virtual 下 `touchTs === undefined` 才回落 `tick.timestamp`；`touchTs=null` 不回退而是 null）
2. **virtual**：
   - `ts = touchTs === undefined ? tick.timestamp : touchTs`（`touchTs=0` 合法不回退）
   - 已有 entry：`stats.suppressed++`；`entry.lastTouch = ts`；`entry.tick = tick`（**burstStart 不变**）
   - 无 entry：`pending.set(token, { burstStart: ts, lastTouch: ts, tick })`
   - 不 fire、不检查 maxWait（even if ts - burstStart >= maxWaitMs；到期判定只在 advance）。
3. **real**：
   - 已有 entry：`clearTimeout(entry.timer)`；`stats.suppressed++`；若新 entry 分支不执行则 `burstStart` 保持，`maxTimer` 保持（若存在）。
   - 无 entry：`entry = { burstStart: Date.now(), maxTimer: null }`。
   - `entry.tick = tick`
   - `fire` 闭包：`e = pending.get(token); if (!e) return;` 清 `e.timer` 与 `e.maxTimer`（若存在）；`pending.delete(token)`；`stats.fired++`；`onFire(token, e.tick, Date.now())`（注意用**最新** `e.tick`，fireTs 为回调执行时墙钟）。
   - `entry.timer = setTimeout(fire, this._debounceMs)`
   - 若 `this._maxWaitMs > 0 && !entry.maxTimer` → `entry.maxTimer = setTimeout(fire, this._maxWaitMs)`（maxTimer **自首 touch 起算一次，后续 touch 不重置**；`burstStart` 同理）
   - `pending.set(token, entry)`
   - `touchTs` 在 real 模式被忽略（C9b：两笔 touch 合并成 1 次 fire）。

### 8.4 `advance(nowTs)`（virtual 专用）

- 若 `mode !== 'virtual'` → return（real no-op）。
- 对 `[...pending]` 快照逐项：
  - `silent = nowTs - e.lastTouch`；`sinceBurst = nowTs - e.burstStart`
  - 到期条件：`silent >= debounceMs || (maxWaitMs > 0 && sinceBurst >= maxWaitMs)`（两者皆**闭区间**）
  - 到期时：
    - `dueSilent = e.lastTouch + debounceMs`
    - `dueBurst = maxWaitMs > 0 ? e.burstStart + maxWaitMs : Infinity`
    - `fireTs = Math.min(dueSilent, dueBurst)` —— **到期即结算（T208）**：`fireTs` 是条目真实到期时刻（两腿先到者），不是 `nowTs`；到期条件保证 `fireTs <= nowTs`，无需钳制。
    - `pending.delete(token)`；`stats.fired++`；`onFire(token, e.tick, fireTs)`
- 尾 drain：回放收尾 `advance(lastTickTs + 10min)` 也按真实到期时刻 fire（F1：lastTickTs=60000、debounce 200 → fireTs=60200，不是 60200+600000? 实际 620000；断言 60200）。
- 例：A 段 touch 25000 → advance 25100 未到期 → advance 35000 fireTs=25200（不是 35000），tick=25000。
- C 段：touch 0,300,600,900（debounce 200, maxWait 1000）；advance 1200：silent=300>=200 且 sinceBurst=1200>=1000；dueSilent=1100，dueBurst=1000 → fireTs=1000。
- 持续 touch 0,990（debounce 500, maxWait 1000）；advance 1001：silent=11<500，sinceBurst=1001>=1000 → 到期；dueSilent=1490，dueBurst=1000 → fireTs=1000。

### 8.5 `clear` / `clearAll`

- `clear(token)`：无 entry return；清 timer（real）/无 timer（virtual 字段 undefined，`clearTimeout(undefined)` 无害）；delete；不改 stats、不 fire。
- `clearAll()`：遍历清 timer；`pending.clear()`；stats 保留。
- `get size()`。

### 8.6 边界与反证

- `debounceMs=0`（或负）：touch 即 fire；virtual `fireTs = touchTs ?? tick.timestamp`（E1：tick 77000 → 77000）；real `Date.now()`。
- virtual `touchTs`（T308）：同一块多 tick 共享 `vt`，`touch` 用 vt 记 lastTouch/burstStart；未到片/到期由主循环在每 tick 前 `advance(tickNow)` 以同一 vt 推进；B2 断言 200ms 去抖下块 1000 的 3 笔合并成一次（fireTs=S+200），下一块 1001（vt S+450）在 650ms 到期。B1 时钟关（整秒）同秒两块合并。
- 600ms 去抖 > 450ms 块间隔：跨块合并；B3 `advance` 在 S+1000 时：lastTouch=450（块 1001 vt），burstStart=0（块 1000 vt），silent=550<600 但 sinceBurst=1000>=maxWait 1000 → fireTs=min(450+600=1050, 0+1000=1000)=1000（断言 S+1000）。
- `maxWaitMs > 0 && !entry.maxTimer`：real 首 touch 设 maxTimer；后续 touch 清 debounceTimer 重设但不改 maxTimer；maxTimer 可能与新 debounceTimer 竞赛，先到者 fire 并清另一个；`fire` 闭包查 pending，若已 fire/clear 则 no-op。
- 异常：`onFire` 抛错传播（状态已删）；`clear` 后旧 timer 已清。
- Rust：与 §7 相同分 `VirtualTickDebouncer` + `RealTickDebouncer<C,S>`；核心为 `touch_virtual`/`advance` 纯逻辑。

---

## 9. `BuySignalThrottle.js`（M1 建议，richer-core）

### 9.1 范围与导出

- 文件：`src/trading-engine/core/BuySignalThrottle.js`
- 导出：`BuySignalThrottle`（class）
- 测试锚：`_test_buy_signal_throttle.cjs` A 段（冷却/帽/tick 门/缺省/clear/源码锁）、A9 段（tick 冷却门）；B 段两引擎挂点源码锁（M5/M2）。
- 裁定：T110（2026-11-03）「3 秒之前生成过信号，无论最后是否通过，3 秒以内不允许再次发出购买信号」+ 每代币发射上限默认 5 + 追裁定「3 秒 + 10 ticks」双门；T120（2026-11-05）tick 门默认退役（缺省 0），显式正值仍生效；T319 续二（2026-12-15）`unanchor` 撤回最近一次发射冷却锚（前提腿早买不吞确认腿买点）。

### 9.2 构造

`new BuySignalThrottle(cooldownMs, maxPerToken, cooldownTicks)`

- 每个参数：`Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 缺省`。
  - 缺省：`cooldownMs=3000`、`maxPerToken=5`、`cooldownTicks=0`。
  - 负数 → `max(0, floor(neg)) = 0`（=关闭，**不是**缺省）；小数向下取整（`0.5 → 0` 关闭）；`NaN/Infinity/-Infinity/undefined/字符串/null` → 缺省。
- 只读 getters：`cooldownMs`、`maxPerToken`、`cooldownTicks`、`size`（`_states.size`）。
- `_states: Map<token, { lastFireAt, lastFireTicks, fireCount, prevFireAt?, prevFireTicks? }>`；初始锚 `-Infinity`。
- 观测计数：`cooldownDropped=0`、`tickDropped=0`、`capDropped=0`（只增，`clear()` **不清**计数）。
- 纯内存 per-process（重启归零）；`admit` 禁 `Date.now`（now 入参；源码锁 A8）。

### 9.3 `admit(token, now, tickCount?) -> {ok, fireCount?|reason?}`

**检查顺序固定：cap → cooldown(time) → cooldownTicks → 记账**：

1. 取 `st = states.get(token) || { lastFireAt: -Infinity, lastFireTicks: -Infinity, fireCount: 0 }`（**不写入 Map**，除非成功）。
2. **次数帽**：若 `maxPerToken > 0 && st.fireCount >= maxPerToken`：
   - `capDropped++`
   - 返回 `{ ok: false, reason: `买信号次数上限（已发 ${st.fireCount}/${this._maxPerToken}）` }`
3. **时间冷却门**：若 `cooldownMs > 0 && now - st.lastFireAt < cooldownMs`：
   - `cooldownDropped++`
   - 返回 `{ ok: false, reason: `买信号冷却中（距上次发射 ${Math.max(0, Math.round(now - st.lastFireAt))}ms < ${this._cooldownMs}ms）` }`
   - 边界：`now - lastFireAt === cooldownMs` → 放行（半开窗）。首次 `lastFireAt=-Infinity` → diff=Infinity 不拦。
4. **tick 冷却门**：若 `cooldownTicks > 0 && Number.isFinite(tickCount) && tickCount - st.lastFireTicks < cooldownTicks`：
   - `tickDropped++`
   - 返回 `{ ok: false, reason: `买信号冷却中（距上次发射仅 ${Math.max(0, Math.round(tickCount - st.lastFireTicks))} ticks < ${this._cooldownTicks}）` }`
   - 边界：恰 `+cooldownTicks` 放行；`tickCount` 缺失/非有限（undefined/NaN/Infinity）→ **跳过 tick 门（fail-open，不吞发射机会，不计 tickDropped）**；首次 `lastFireTicks=-Infinity` 天然放行。
5. **成功记账**：
   - `st.prevFireAt = st.lastFireAt`；`st.prevFireTicks = st.lastFireTicks`（保存本次发射前的锚供 `unanchor`）
   - `st.lastFireAt = now`
   - `if (Number.isFinite(tickCount)) st.lastFireTicks = tickCount`（非有限保留旧锚）
   - `st.fireCount += 1`
   - `_states.set(token, st)`
   - 返回 `{ ok: true, fireCount: st.fireCount }`

**被拦不记账**：任何 `ok:false` 分支都不改 `st`、不写 Map（新 token 被拦不产生 state，`size` 不含）、不增 `fireCount`、不重置冷却锚（连续冷却拦截不会续窗；A2）。

### 9.4 `unanchor(token, emissionMs) -> boolean`

只撤回**最近一次**发射的冷却锚：

1. `st = states.get(token)`；若 `!st || !(st.fireCount > 0) || st.prevFireAt === undefined` → `false`。
2. 时间校验：`typeof emissionMs !== 'number' || !Number.isFinite(emissionMs) || st.lastFireAt > emissionMs || emissionMs - st.lastFireAt > 2000` → `false`。
   - 容许窗口：`0 <= emissionMs - lastFireAt <= 2000`（含端）；时钟回拨（emission 早于锚）拒绝；非 number/非有限拒绝。
   - 注：`lastFireAt` 可能是 `-Infinity`（首次发射后已被撤过锚/或上一轮撤回后），此时 `emission - (-Inf) = Infinity > 2000` → 拒绝。
3. 恢复：`st.lastFireAt = st.prevFireAt`；`st.lastFireTicks = st.prevFireTicks`；`delete st.prevFireAt; delete st.prevFireTicks`；返回 `true`。
   - **`fireCount` 不回退**（早买仍占次数帽名额）。
   - 只认最新一次：多次 `admit` 后 `prev*` 只保留紧邻上一次；已被撤过（prev 缺失）再调返回 false。
   - 多次 admit 时每次覆盖 prev：admit#1（prev=-Inf）、admit#2（prev=#1 锚）；unanchor #2 恢复 #1 锚并删 prev → 再 unanchor 返回 false。

### 9.5 `clear()`

- `_states.clear()`；**观测计数清零？否**——JS 只清 Map，`cooldownDropped/tickDropped/capDropped` 保留（引擎 stop 调用，同进程接续实验不继承 token 计数；fixture 必须断言计数保留）。

### 9.6 与引擎/回测差异（消费侧，M2/M5）

- 挂点：live = 作弊拉黑短路后、`latestPrice` 前；backtest = 叙事否决短路后、`latestPrice` 前；返回 `ok:false` → 静默 return（不落信号行、不记 `markBuyFire`、不烧门层/触发/次数码）；`metrics.buySignalThrottled++`。OBSERVE/手工买不走本层。
- 时钟：live `Date.now()`；backtest `nowTs`（fireTs 虚拟时钟，禁 Date.now 实参；TDZ 防线 nowTs 定义先于挂点）。
- 输入 `tickCount = factorResults.tradeCount`（FA 全量链上交易计数）。
- 配置：`fourmemeWs`/`flapWs`（`_mergedWsConfig`）键 `buySignalCooldownMs`、`buySignalMaxPerToken`、`buySignalCooldownTicks`；default.json 三 ws 段有 `buySignalMaxPerToken`（实验级）；引擎 stop 调 `clear()`。
- 与腿级冷却/`maxExecutions` 分层：腿级（成交口径，StrategyEngine）→ 引擎 signalDebounce（tick 合并）→ 本类（信号发射口径，token 级跨腿共享，被拦不落行）。
- Rust：`State::anchor: Option<f64>`（None = JS `-Infinity`）；`prev_anchor: Option<Option<f64>>`（None = JS `prevFireAt === undefined`，Some(None) = JS `prevFireAt = -Infinity`）；`unanchor` 判定与恢复按上述精确映射（见 OPEN-QUESTION Q7：内部表示可换，但行为与返回/fireCount/锚恢复逐位一致即可）。返回 reason 字符串按 JS 模板逐字；数字格式化用整数 ms/ticks（`Math.round` 后为整数）。

---

## 10. `FpRetryTracker.js`（M1 建议，richer-core）

### 10.1 范围与导出

- 文件：`src/trading-engine/core/FpRetryTracker.js`
- 导出：`FpRetryTracker`（class）
- 测试锚：`_test_fp_retry_gate.cjs` B 段（状态机/缺省/零 Date.now 源码锁）、C 段（T203c 0xb6ee 案节奏重放）；A 段 `normalizeSignalGate().fpRetry` 归 `richer-strategy`（合法域 integer 0..10；`'2'` 强转 2；未知键报错）。
- 裁定：T203（2026-11-21）FP 拒后重试属策略触发条件之内、不走 T110/不另落信号行/不耗新触发；T203c 间隔 2000→200ms（=买腿去抖节奏，`spacingMs` 缺省 200）；地平线 30s；T203d `noteSkip` 条件翻假跳过计数。

### 10.2 构造

`new FpRetryTracker({ spacingMs = 200, horizonMs = 30000 } = {})`

- 无校验（接受任意值）；公开属性 `spacingMs`、`horizonMs`。
- `_pendings: Map<token, Pending>`。
- Pending 形状：`{ legId, signalId, budget, remaining, attempts: [], registeredAt, lastEvalAt, strategyName, skips: 0 }`。
- 零 `Date.now`（源码锁 B 段）：所有时刻 `nowMs` 入参（live 传 Date.now 由引擎；backtest 传虚拟时刻）。

### 10.3 方法契约

**`register(token, { legId, signalId, budget, nowMs, strategyName = null }) -> Pending | null`**

- `n = Number(budget)`（JS `Number()` 强转：`'2'→2`、`true→1`、`null→0`、`''→0`、`1.5→1.5`、`Infinity` 非整数）。
- 若 `!Number.isInteger(n) || n <= 0 || signalId == null` → 返回 `null`（**no-op：不覆盖已有 pending、不修改任何状态**）。
  - `signalId == null` 拒绝 `null/undefined`；`0`、`''`、`false` 非 null 可登记。
- 否则新建 Pending 并 `_pendings.set(token, p)`（**同 token 旧 pending 被覆盖** = 最新信号接管），`registeredAt=nowMs`、`lastEvalAt=nowMs`、`remaining=budget`、`attempts=[]`、`skips=0`；返回新对象（内部引用）。

**`pendingOf(token) -> Pending | null`**：Map 命中返回内部对象引用（JS 测试直接读 `.remaining/.attempts/.signalId`）；否则 null。

**`noteSkip(token)`**：存在则 `p.skips += 1`；纯观测，不动时间/预算/remaining。

**`tickCheck(token, nowMs) -> null | {kind:'eval'} | {kind:'expired', budget, attempts}`**

- 无 pending → `null`。
- 若 `nowMs - p.registeredAt > horizonMs`（**严格大于**；恰等于不 expired）→ `{ kind: 'expired', budget: p.budget, attempts: p.attempts.slice() }`（**不删除 pending**；清理由引擎留痕后调 `clear`）。
- 否则若 `nowMs - p.lastEvalAt >= spacingMs`（**闭区间**）→ `{ kind: 'eval' }`。
- 否则 `null`（spacing 未到或已过期优先判定；expired 优先于 eval）。
- 纯读：不改任何字段。

**`recordResult(token, pass, reason, nowMs) -> null | { pass, exhausted, remaining, attempts }`**

- 无 pending → `null`。
- `p.attempts.push({ n: p.attempts.length + 1, verdict: pass ? 'pass' : 'reject', reason: reason || null, at: nowMs })`（`reason || null`：空串/0/false/undefined → null；truthy 原样）。
- `p.lastEvalAt = nowMs`。
- `pass === true`（JS truthy？代码 `if (pass)`，所以任何 truthy 走 pass）：`_pendings.delete(token)`；返回 `{ pass: true, exhausted: false, remaining: 0, attempts: p.attempts.slice() }`。
- 否则：`p.remaining -= 1`；若 `p.remaining <= 0` → `delete`；返回 `{ pass: false, exhausted: true, remaining: 0, attempts: slice }`；否则 → 返回 `{ pass: false, exhausted: false, remaining: p.remaining, attempts: slice }`。
- `attempts` 返回**浅拷贝数组**（元素对象引用；后续 push 不改变已返回数组长度/内容）。attempt 序号 `n` 从 1 连续递增（跨多次 recordResult 累积）。

**`clear(token)`**：`_pendings.delete(token)`。
**`clearAll()`**：`_pendings.clear()`。

### 10.4 边界与事故反证

- 缺省 `spacingMs=200`（T203c：2s 间隔在 0xb6ee 案拒后 +0.8/+1.8/+1.9s 三笔 tick 全不评、+31.8s 过期 attempts 空；200ms + budget 2 在 +0.8s 拒、+1.8s 过）。
- 地平线 `horizonMs=30000`：`nowMs - registeredAt = 30000` 不 expired（严格 >）；`= 30001` expired。
- 间隔从 `lastEvalAt`（首次=registeredAt）起算；每次 recordResult 更新 lastEvalAt；被 `tickCheck` 判定 `eval` 但未 recordResult 不更新时间（重复 tickCheck 仍 eval）。
- 同 token 新 `register` 覆盖旧 pending（即使旧有 attempts）；旧返回对象不再被 map 持有。
- `register` no-op 不覆盖：先有效登记再以 budget 0/signalId null 调用 → 旧 pending 保留。
- `noteSkip` 后正常 `recordResult` 不把 skips 放 result（engine 在清 pending 前读 pendingOf(token).skips 落 metadata.fpRetry）；skips 计数仅 pending 生命周期内。
- 回测时钟：引擎重评入口/FP 评估 as-of 用 `tickNow`；本类不读墙钟。
- Rust 建议：`budget` 输入用 `serde_json::Value` 复刻 `Number()` 强转（或 typed 输入只收整型 + adapter 明确转换并配 fixture 锁 quirks）；`attempts` 元素 `{n, verdict, reason, at}`（键序 n/verdict/reason/at）；reason 为 `Option<String>`，falsy 规则在 adapter 处理（非字符串 truthy 输入不在配置域内，标 Q8）。

---

## 11. `platforms.js`（M1 建议，richer-core）

### 11.1 契约

- 文件：`src/trading-engine/core/platforms.js`
- 导出：`DUAL_PLATFORM = 'both'`、`resolvePlatforms(platform) -> string[]`
- 映射表（**返回新数组**；未知值含 undefined/null → `['fourmeme']`）：

| 输入 | 输出 |
|---|---|
| `'both'` | `['fourmeme', 'flap']`（**刻意不含 gang**；三平台组合另案） |
| `'flap'` | `['flap']` |
| `'gang'` | `['gang']`（代码留档；gang 平台已停） |
| `'fourmeme'`、其它字符串、`undefined`、`null`、数字、对象 | `['fourmeme']` |

- 严格全等比较（大小写敏感；`'BOTH'` → `['fourmeme']`）。
- 消费侧（M2/M5）：`_platforms()` → `resolvePlatforms(experiment.config.platform)`；`_createCollectors`、`_handleNewToken(info, platform)` 分派、BacktestEngine ticks 查询平台集合（ticks 查询仍按单值 `.eq` 循环，不是 `.in`）；Case 集合通道 `casePlatforms` 优先。
- 浏览器/Web 侧 `ExperimentHourlyStatsService` 本地复刻同语义但**不引本模块**（M6 需独立实现同表）。
- Rust：`pub const DUAL_PLATFORM: &str = "both"; pub fn resolve_platforms(platform: Option<&str>) -> Vec<&'static str>;`（非字符串输入 JSON 层面归其它→fourmeme）。

---

## 12. 归属 M2/M3/M4/M5 模块清单（只列清单，不展开 spec）

> 按任务要求：以下模块仅登记归属与依赖，正式 spec 由对应里程碑的 archaeologist 产出；数组/常量的语义细节不得凭本表实现。

- **M3 → richer-analysis**
  - `gate-layer.js`（买侧统一门层 GL2；依赖 `market-analysis/cheat-grade.js`、`buy-point-result-mapper.js` 常量；`GATE_CHAIN=['fp','tpa','af','cheat','bp']`、`GATE_LAYER_VERSION='GL2'`、`DEFAULT_BP_PASS_LEVELS=['good','neutral']`、`AF_REJECT_PATHS`、`AF_SKIP_CHEAT_PATHS`；策略 policy 8 个未入 `GATE_ARM_CODES` 的引用名核对属 M3）
  - `sell-gate-layer.js`（卖侧门层 SG：7 门 + `SELL_GATE_CHAIN`；与 `factor-sell-filter` 对拍基线锁）
  - `factor-sell-filter.js`（旧门链基线 + `normalizeFactorSellFilterConfig` + `judgeFactorSellFilter`；配置缺省 50/10/180/0.4 + smart 180/0.4 + machine 0.2/0 + recovery 80/40/0）
  - `stall-sell-leg.js`（`STALL_BASE_SEC=55`、`STALL_ALMOST_SEC=90`、`STALL_ALMOST_LAUNCH_PCT=10`、稀疏盘两段式常量、`DEFAULT_STALLED_SCAN_AFTER_SEC=45`、多个 builder 与 `stallTriggerContext`/`isStallSellLeg`/`classifyExitKind`；跨引 `market-analysis/profit-lock-exit.js`、`market-maker-types.js`）
  - `entry-premise.js`（`PREMISE_KEYS`、`PREMISE_OPTIONAL_KEYS`、`PREMISE_FAIL_FACTOR='entryPremiseFailed'`、`PREMISE_MAX_TIMEOUT_SEC=60`、`normalizePremise/assertRegistryPremisesValid/resolvePremise*/premiseOverdue/premiseLegYields`；依赖 `strategies/ConditionEvaluator`；test-matrix suggestedCrate=richer-strategy → OPEN-QUESTION Q2）
  - `burst-cooldown-exit.js`（`BURST_COOLDOWN_DEFAULTS` 15s/0.1B/8s/30s/0.05B、`BURST_CREW_LOOKBACK_MS=60000`、`BURST_CREW_WIN_MS=5000`、ring max/grace；`locateBurstCrew/buildBurstCooldownView/evaluateBurstCooldown`）
- **M2 → richer-backtest**
  - `token-create-meta.js`（九键映射 `symbol/name/platform/createdAtSec/totalSupply/creator/graduationThresholdBnb/createTxHash/launchPriceBnb`；flap/gang 固定 totalSupply 常量；`createdAtSec = blockTime ? new Date(blockTime).getTime()/1000 : null`；`gradAmtBnb>0` 才非 null；`createTxHash=p.txHash||null`；`launchPriceBnb` 仅 number>0；**跨文件对拍**：`_test_backtest_case_channel.cjs` B7 逐字节一致、`_test_creator_reserve_retired.cjs`、`_test_dev_unwound_arm.cjs` G5、`_test_anchor_tick_chain_order.cjs`；gang 分支随停用平台保留或裁剪由 M2 spec 定）
  - `BacktestTickCache.js`、`BacktestWriteBuffer.js`、`BacktestEngine.js`、`ExperimentStatsService.js`（ledger `backtest.engine`）
- **M4 → richer-collector**
  - `external-trailing-exit.js`（`DEFAULT_DRAWDOWN_PCT=25`、Decimal 恰线、`evaluateExternalTrailingExit(state, priceBnb, {drawdownPct, nowMs})`；首笔为峰/只增不减/`drawdown.gte(threshold)` 卖；`drawdownPct` 须 `(0,100)` 有限数；价格须正有限；状态字段 `peakPriceBnb/lastPriceBnb/peakAt/lastAt/drawdownPct[/triggeredAt]` 均字符串/decimal；测试 `_test_external_trailing_exit.cjs`；仅 live 外盘接管，引擎接线 M5）
  - `external-market-watcher.js` 与 `external-market/*`（ledger `collector.external-market`）
- **M5 → richer-engine**
  - `AbstractTradingEngine.js`、`FourMemeWssTradingEngine.js`、`FlapWssTradingEngine.js`（ledger `engine.core`）
  - `TxSeenSignal.js`、`latency-trace.js`、`experiment-instance-lock.js`、`src/core/token-pool.js`
  - `external-trailing-exit` 的外盘 watcher 订阅/退出触发接线
- **不迁（Gate 0）**：`AccountHealthMonitor.js`、`GmgnEntryCheckService.js`、`GmgnPreBuyService.js`、`ObservationSignalService.js`、`TokenCorpusEnricher.js`、`IpfsCacheWriter.js`、`src/core/gmgn-api/*`（含 `risk-fields.js` 仅停用叙事引用）、`src/core/gang-api/*`、`src/core/narrative/*`；叙事因子默认值/空值投影（`narrativeRating=null`、`narrativeCategory=null` 等）由 `richer-fa`/`richer-strategy` 保留。

---

## 13. Fixture 清单（`rust/fixtures/core/*.json`）

建议目录：`rust/fixtures/core/`。每个文件 `{ "file", "module", "jsModule", "baselineCommit": "093732b3", "fixtures": [ ... ] }`；每例 `{ "id", "sourceTest", "description", "op"|"steps", "input", "expected" }`。状态机用例用 `steps: [{op, ...}]` 驱动并由 JS 真值生成 `expected.transcript`（fire 向量/返回对象/stats/最终 pending 摘要）。**缺失键 ≠ null**：需要缺席语义的输入以「键不出现」表达，不得写 null 替代。所有 `id` 同时作为 Rust 单测/对拍 case id。

### 13.1 `rust/fixtures/core/block-clock.json`

覆盖（源：`_test_backtest_block_clock.cjs` A 段 + C 段纯逻辑）：
1. `block_clock_default_constant`：`DEFAULT_BLOCK_INTERVAL_MS == 450`。
2. `block_clock_ctor_invalid`：`blockIntervalMs` ∈ `{0, -1, 1000, 1500, null, "x"}` 构造抛错；`{250, 450, 440}` 合法；`undefined` → 450。
3. `block_clock_truth_table_A1_A5`：`(100,S)`→`S`；重复；`(101,S)`→`S+450`；`(102,S)`→`S+900`；`(103,S)`→`S+999`（clampDown=1）；`(104,S+1000)`→`S+1449`；逐步 stats。
4. `block_clock_second_boundary_A6`：`(200,S),(201,S),(202,S+1000),(203,S+1000)` → `S, S+450, S+1000, S+1450`；clampUp=1；整数秒断言。
5. `block_clock_reanchor_A7`：`(300,S),(301,S),(299,S+5000)` → `S+5000`；reanchored=1。
6. `block_clock_time_regress_A8`：`(400,S+1000),(401,S)` → `S+1450`；timeRegress=1（精确值锁）。
7. `block_clock_noblock_A9`：`(null,S+123)`,`(undefined,S+456)`,`(NaN,S+7)` 原样返回；noBlock=3；状态不变；后续正常块仍从首块锚定。
8. `block_clock_annotate_skip`：ticks 含 null 元素、`timestamp:null`、`timestamp:undefined`(缺键)、正常块（含同块多笔）/缺 block_number；断言返回计数、只写 vt、跳过行不触发 noBlock。
9. `block_clock_cadence_empty`：未喂任何块 checkCadence `{ok:true,clampDownRatio:0,blocks:0,clampDown:0}`；`blocks=100,clampDown=1` → ok true（恰 1%）；`clampDown=2` → ok false。
10. `block_clock_random_streams`：JS 测试 A11~A15 的 200 条随机真值流（seed 20261206，mulberry32 同算法记录 seeds/输入/期望；至少含全部 200 条或导出确定性子集并记录生成算法 + 期望统计：allSecOk/mono/gapOk/convergeOk/maxOffAfter20/minGap）。
11. `block_clock_stall_stream`：N=20000、STALL_EVERY=400 停顿流（test 生成式）；期望 clampDown=0、minGap≥450、clampUp 界、checkCadence ok；另 `avgInterval≈452.5` 作为节拍输入时 checkCadence 失败（clampDownRatio>0.01、clampDown>0）——事故反证。
12. `block_clock_fast_stream_440`：真实 440ms、8000 块；节拍 450 → checkCadence fail；节拍 440 → ok。
13. `block_clock_quirk_string_interval`（如 Lead 确认保留 JS 强转）：`blockIntervalMs:'250'` 等（否则标 OPEN-QUESTION Q5 不入 fixture）。

### 13.2 `rust/fixtures/core/sell-debounce.json`

覆盖（源：`_test_sell_debounce_leg_config.cjs` B 段 + F21 摘要）：
1. `sell_debounce_retired_keys`：B13 四输入（含全键、仅后缀、`{}`、null、`'x'`、数组、键值为 undefined 的语义——JSON 用存在键+null 表达，另加空字符串键值）；顺序固定。
2. `sell_debounce_ctor_params`：mode real/virtual；字段值 0/0/120000。
3. `sell_debounce_resolve_bypass`：B1/B16（旁路恒 immediate，覆盖表不改变）。
4. `sell_debounce_resolve_window`：B2（副本新引用）、基础三键精确值、`sellDebounce` 字符串数字（应 throw：`_isWindowParams` 要求 number）、部分段 throw、null throw、`bypassDebounce:'true'` throw、`debounceMs:0` throw、`strategy:null` throw。错误断言锁关键子串 + id/JSON 结构。
5. `sell_debounce_resolve_bytype`：B14/B15/B17/B20——装载后 `sellDebounceByType` 优先于 raw `byType`；空 `{}` 不回落；覆盖命中 7 个 sellPointType id（`market_maker_loss/mega_cap/ultra_cap/high_cap/mid_cap/low_cap/normal`）+ `typeKey:''`/null/undefined/未知 `'unknown_cap'` + 非法覆盖条目回落基础窗；`typeKey` 非字符串输入（数字）resolve 原样返回还是 String？JS `resolve` 返回传入 `typeKey` 原样（`sellLegDebounceByType` 的 `hasOwn(bt, typeKey)` 属性键会转字符串匹配）；fixture 锁数字 5 命中 `'5'` 键时输出 `typeKey: 5`（JS 数值）——Rust 若类型为 String 须转换并记录（Q9）。
6. `sell_debounce_bypass_trace`：{mode:'bypass'}。
7. `sell_debounce_fire_trace`：B5/B6/B7/B20——非强制、强制、时钟回拨 waitMs=0、半毫秒舍入（diff=0.5 → 1；diff=1.5 → 2）、typeKey 命中带 `type`、空串/0 不带、`forced:false` 不带键、`forced:true` 带 `forced:true`。另含 `ticksSeen:0`。
8. `sell_debounce_summarize`：B8/B9/B19/F21（主包 40 腿全量摘要逐字）；买腿忽略；空列表 `''`；非法卖腿 throw；旁路+空对象覆盖；排序边界（800 vs 8000 vs 3500×2 vs 多 byType 键）；byType 第二趟跳过严格旁路但含 bypass:false 腿。
9. `sell_debounce_max_window`：B10/B11/B18/F22——普通、旁路仅、byType 覆盖窗（8s > 3.5s）、raw `sellDebounce.byType`、空列表 0、非法腿 throw、非 sell 腿忽略、旁路腿若带合法 byType 仍计入（JS 第二趟无条件）。
10. `sell_debounce_bytype_priority`：同时有 `sellDebounceByType` 与 `sellDebounce.byType` 时只读前者；`sellDebounceByType:null` 回落 raw byType（JS `strategy.sellDebounceByType &&` falsy 时回落——用 null 而非 `{}`）。

### 13.3 `rust/fixtures/core/sell-confirm-debouncer.json`

覆盖（源：`_test_sell_debounce_mechanisms.cjs` §1/双门/T270/T109/T109b/null/腿级覆盖 + `_test_sell_debounce_leg_config.cjs` C 段）：
1. `scd_virtual_basic`：首真起计、二触不重置（suppressed=1）、advance 9999 不 fire、10000 fire、fire 带首真 tick、fireTs=advance 时刻、pending 清空、size、stats。
2. `scd_virtual_clear_and_multi_token`：clear 永不 fire；多 token 独立起算；fire 顺序（Map 插入序快照）。
3. `scd_debounce_zero_touch_fire`：`debounceMs<=0`（构造 0 或 legOpts 0）virtual fireTs=tick.timestamp、3 参无 info；real fireTs=Date.now（假钟）。
4. `scd_dual_gate_virtual`：minTicks=2 时间到证据不足不 fire；凑齐后 advance fire（forceFired=0）；maxWait 强制（minTicks=5,maxWait=30000，advance 20000 不 fire，31000 fire forced=1）；minTicks=0 纯时间（9999 不 fire，10000 fire 非 force）。
5. `scd_t270_virtual_blind_fire`：T0、BUY 场景；上限 3s → BUY 时 forced=true,ticksSeen=0,fireTs=BUY；上限 60s → BUY 不 fire，pending 保留；touch BUY 作证据（同 tick 对象）后 advance BUY+1 → 非强制 fire ticksSeen=1；死票：advance T0+59999 不 fire、T0+60000 强制 fire。
6. `scd_dedup_t109`：3 真笔×双投递 deduped=3/suppressed=2、不凑满 minTicks=5；同 txHash 不同 logIndex 独立；snake_case 键去重；无链上键 tick 按独立证据（3 笔凑 minTicks=2 fire）；`txHash` 为空串回退 `tx_hash`；`logIndex:0` 有效。
7. `scd_dedup_interleaved_t109b`：6 真笔×12 交错投递 → ticksSeen=5、deduped=6、minTicks=10 不 fire；补 5 笔新 → 10 证据 fire；`seenKeys` 上界 ≤minTicks+1（30 连 touch minTicks=3 → size=4、ticksSeen=30、封顶后重复 key 仍计）；arm tick key 预占（arm 回推 deduped=1 不凑证据）。
8. `scd_null_scan`：real 模式 touch(token,null) 起 pending（startTs=now）；已 pending 再 touch null 不增 ticksSeen；debounce timer 到点证据 0<2 转等待不 fire；回流真 tick 凑齐即时 fire；virtual 首次 touch null no-op return（不建 pending、stats 不变）；virtual 已 pending 后 touch null：suppressed++、不增证据、不 fire。
9. `scd_leg_override`：首真固化 `{minTicks:4}`，窗内 `{minTicks:1}` 不改门；窗内不带 legOpts 不改；`debounceMs:300` 延长；`maxWaitMs:5000` 强制；`typeKey` 固化与窗内不同类型不改（C7：mid_cap 8000/2/60s + typeKey=mid_cap）。
10. `scd_leg_zero_debounce_real`：real 腿级 debounceMs=0 即时 fire（3 参）。
11. `scd_fire_snapshot_c2_c7`：info 精确键集合 `{startTs,ticksSeen,debounceMs,minTicks,maxWaitMs,forced,typeKey}`；非强制 false；基础窗 typeKey=null；覆盖窗 typeKey=字符串；`_touchTypeKey` 传数字 5 → '5'、null → null、'' → ''（C 段与 B20 对照）。
12. `scd_real_fake_timer`：用假时钟+假定时器队列逐条复刻 real 模式各测试（debounce timer 到点转等待、凑齐即时 fire、maxWait 强制、clear 清两 timer、clearAll、touchTs 被忽略、null tick 扫描起窗）——JS 原测用 sleep，fixture 由确定性重放 harness 产出（注意 JS 真跑 sleep 不是 bit 稳定；建议 fixture 同时登记纯语义期望，QA 用假定时器在 JS 侧重跑确认）。

### 13.4 `rust/fixtures/core/tick-debouncer.json`

覆盖（`_test_tick_debouncer.cjs` A~F + block_clock C9/C9b）：
1. `td_due_settlement_A`：touch(25000)，advance(25100) 不 fire，advance(35000) → fireTs=25200、tick=25000、fired=1、pending 清。
2. `td_burst_reset_B`：touch 25000/25100，advance 25250 不 fire，25300 → fireTs=25300（tick=25100，suppressed=1）。
3. `td_maxwait_C`：touch 0/300/600/900，debounce200 maxWait1000，advance 1200 → fireTs=1000；第二例 debounce500 maxWait1000 touch 0/990 advance 1001 → fireTs=1000。
4. `td_multi_token_D`：debounce200 maxWait0；touch 1000/5000；advance10000 → 两条各自 fireTs 1200/5200（快照序）。
5. `td_immediate_real_noop_clear_E`：debounceMs=0 virtual fireTs=tick.timestamp；real advance no-op + 假 timer；clear 不 fire。
6. `td_tail_drain_F`：lastTickTs 60000，advance last+600000 → fireTs 60200。
7. `td_touch_ts_C9`：virtual `touch(addr, {timestamp:1}, 999999)` 用 touchTs=999999 计 burstStart/lastTouch；`touchTs=0` 不回退；`touchTs=null` 不回退（JS `=== undefined`）；real 忽略 touchTs（C9b 两触合并一次）。
8. `td_block_clock_integration`：sats 形状 5 tick + BlockClock vts：debounce 200 → 3 次 fire（fed 3,4,5；fireTs S+200 / S+650 / S+1200？按 B2c 第二 S+650；第三块 vt S+1000 → S+1200）；debounce 600 → 2 次（首 S+1000，min(450+600=1050, 0+1000=1000)）；关时钟整秒 → 2 次（fireTs S+200 / S+1000+200）。需要 M2 主循环模拟器或直接驱动 debouncer+advance/touch 序列（fixture 记录 advance/touch 序列期望）。
9. `td_real_fake_timer`：real 首 touch 设 debounceTimer + maxTimer（maxWait>0）；后续 touch 只重置 debounceTimer、保留 maxTimer 起点；先到者 fire 清另一；clear/clearAll；`debounceMs<=0` 走 Date.now。

### 13.5 `rust/fixtures/core/buy-signal-throttle.json`

覆盖（`_test_buy_signal_throttle.cjs` A + A9）：
1. `bst_ctor_defaults_and_clamp`：`(undefined,undefined)`→3000/5/0；`(NaN,Infinity)`→3000/5/0；`(-1,0,0)`→0/0/0；`(0.9, 2.9, 3.9)`→0/2/3；`('3000',5)`→3000/5（字符串非 finite→缺省）；`null`→缺省。
2. `bst_cooldown_boundary_A1`：首放行；+2999 拦（reason 字符串精确）；+3000 放行；+3001 拦；cooldownDropped=2。
3. `bst_blocked_no_record_A2`：1000 放、1500/2500/3500 拦、4000 距首发 3000 放（fireCount=2）；断言锚未因拦移动。
4. `bst_cap_A3`：cooldown 0、max 5：5 过第 6 拦；capDropped 累加、fireCount 封顶 5。
5. `bst_disabled_A4`：0/0 连发 20 过；-1 同关。
6. `bst_first_offer_pass_and_cap_A5`。
7. `bst_token_isolation_clear_A6_A7`：token 隔离；被拦不建 state（size 只计成功 token）；clear 后重发 fireCount=1、size=1、**观测计数保留**（fixture 显式断言 clear 前后 cooldownDropped 等值不变）。
8. `bst_tick_gate_A9`：双门 AND：首放、时间过 tick 不足拦、tick 过时间不足拦、双过放行、tickDropped/cooldownDropped 分键；半开窗 ±10/±9；被拦不记 tick 锚；首发射 tickCount=0 放行（−∞ 锚）；tickCount undefined/NaN 跳过 fail-open 且不误计 tickDropped；cooldownTicks=0 关（tc 回退乱序也不拦）；cooldownTicks 缺省 0。
9. `bst_unanchor`（`_test_fp_retry_gate` 无单测？实际 `_test_buy_signal_throttle` 未覆盖 unanchor——需要从 JS 真值补录并加入回归）：无记录 false；fireCount 0 false；正常撤回恢复 prev 锚/prev ticks 且 fireCount 不变；再撤返回 false；emissionMs 非 number/NaN/Infinity false；emissionMs < lastFireAt false；diff=2000 允许（恢复）；diff=2001 false；两次 admit 后只撤最近一次；撤回首次发射 → 锚回 −∞（下一次 admit 立即可发且 prev=Some(None)）。
10. `bst_reason_strings`：三条 reason 精确文案（含数字格式化：差值 `Math.round`；超 cap 时已发数/上限）。

### 13.6 `rust/fixtures/core/fp-retry-tracker.json`

覆盖（`_test_fp_retry_gate.cjs` B/C）：
1. `fpr_ctor_defaults`：spacingMs=200、horizonMs=30000；自定义 `{spacingMs:2000}`。
2. `fpr_register_noop`：budget 0/-1/1.5/NaN/undefined/'x'/null；signalId undefined/null → 返回 null；且已有 pending 时 no-op 保留旧；budget '2'/true（Number() 强转）入 fixture 记录 JS 行为（若 QA 认为配置域不产生则标 quirk）。
3. `fpr_state_machine_B`：登记 pending（remaining=2）；tickCheck +100 null；+200 eval；recordResult reject → remaining 1、attempts[0] {n:1,verdict:'reject',reason,at}；+399 null；+400 eval；覆盖 register 新 signalId/remaining=1；record reject → exhausted true 清 pending；pass 清 pending；tickCheck 无 pending null；horizon +31000 expired 带 budget/attempts 拷贝且 pending 仍在；attempts 序号递增、返回数组快照、pendingOf 引用。
4. `fpr_horizon_boundaries`：registeredAt+30000 不 expired；+30001 expired；expired 优先于 eval（spacing 已到但超地平线）；lastEvalAt 间隔边界恰等于 spacingMs eval。
5. `fpr_note_skip`：无 pending no-op；多次递增 skips；recordResult 不重置 skips；clear/clearAll。
6. `fpr_case_b6ee`：C 段 0xb6ee 节奏重放：旧 2s 间隔四笔 tick 全不评、+31.8s expired；新 200ms budget 2：+0.8s 评拒（remaining1）、+1.8s 评过（清 pending），attempts 快照。
7. `fpr_reason_falsy`：reason ''/null/undefined → reason:null；非空字符串保留。

### 13.7 `rust/fixtures/core/replay-yield.json`

覆盖（`_test_replay_yield.cjs` B1~B5 + C2 观测）：
1. `ry_validation`：sliceMs `0,-1,NaN,Infinity,'8',null` → Err；缺省/undefined → 8；`REPLAY_YIELD_SLICE_MS == 8`；合法小数 `2.5`。
2. `ry_slice_sequence_B1_B3`：注入假钟初始 1000：首次 tick → pending（yields=0,maxGap=0）；complete(1000) → yields=1,maxGap=0；tick(1000/1007) → None；tick(1008) → pending gap=8；complete → yields=2,maxGap=8；stats 新鲜对象（多次调用互不共享）。
3. `ry_request_vs_completion_B4`：上次完成 1008；tick 1015 None；tick 1028 → pending gap=20；complete(1400) → yields=3,maxGap=20；tick(1407) None（片起点=完成时刻 1400）；tick(1408) → pending gap=8；complete(1408) → yields=4。
4. `ry_clock_regress`：tick 时刻小于 last_yield → None，不抛，maxGap 不变。
5. `ry_no_yield_decision_neutral_C2`：4000 tick 序列（timestamp S+i*37）开/关让出的处理序逐位相同（Rust 侧验证 maybe_yield 返回值不影响事件序列/虚拟时钟；观测 stats yields/maxGap 由注入时钟决定）。
6. `ry_log_format`：stats 字段名/类型（sliceMs/yields/maxGapMs）与收尾日志字符串格式（`事件循环让出=${yields}次(最长占用${maxGapMs}ms)`）。

### 13.8 `rust/fixtures/core/platforms.json`

`resolve_platforms` 全表：`'both' -> ['fourmeme','flap']`（断言不含 gang）、`'flap'`、`'gang'`、`'fourmeme'`、`'BOTH'`、`''`、`undefined`、`null`、数字、对象 → `['fourmeme']`；每次返回独立数组；`DUAL_PLATFORM == 'both'`。

### 13.9 非 M1（提示，不属本 spec 交付）

- M2 `rust/fixtures/backtest/token-create-meta.json`（由 M2 spec 定义；覆盖 flap/gang 哨兵、gradAmtBnb、creator/txHash/launchPriceBnb 缺省、createdAtSec 时区/毫秒）
- M3 `rust/fixtures/analysis/*.json`（gate-layer/sell-gate-layer/factor-sell-filter/stall-sell-leg/entry-premise/burst-cooldown-exit 各自 spec 定义）
- M4 `rust/fixtures/collector/external-trailing-exit.json`（Decimal 恰线，M4 spec）

---

## 14. 验收测试清单

### 14.1 Rust 单测（建议名，crate `richer-core`）

- `block_clock`：`block_clock_default_constant`、`block_clock_ctor_guard`、`block_clock_truth_table`、`block_clock_second_boundary_clamps`、`block_clock_reanchor_and_time_regress`、`block_clock_null_block_is_stateless`、`block_clock_check_cadence_boundaries`、`block_clock_random_streams_converge`、`block_clock_stall_stream_protocol_cadence`、`block_clock_annotate_skips_bad_rows`、`block_clock_fixture_parity`
- `sell_debounce`：`retired_ws_keys_order_and_own_property`、`ctor_params_neutral_placeholder`、`resolve_bypass_and_window_copy`、`resolve_by_type_override_and_fallback`、`resolve_invalid_throws_with_context`、`bypass_trace_and_fire_trace_rounding`、`fire_trace_type_and_forced_key_presence`、`summarize_groups_and_bytype`、`max_sell_debounce_includes_bytype`、`sell_debounce_fixture_parity`
- `replay_yield`：`replay_yield_validation`、`replay_yield_first_and_slice_boundaries`、`replay_yield_gap_measured_at_request_completed_at_resume`、`replay_yield_stats_fresh_and_log_format`、`replay_yield_decision_neutral_sequence`、`replay_yield_fixture_parity`
- `sell_confirm_debouncer`：`scd_virtual_first_truth_and_fire_snapshot`、`scd_dual_gate_and_force`、`scd_dedup_set_bounded_and_interleaved`、`scd_null_tick_scan_and_virtual_noop`、`scd_leg_override_frozen_at_arm`、`scd_type_key_freezing`、`scd_t270_zero_evidence_force`、`scd_real_mode_with_fake_clock_and_scheduler`、`scd_fixture_parity`
- `tick_debouncer`：`td_virtual_due_time_settlement`、`td_burst_reset_and_maxwait_min_due`、`td_touch_ts_third_arg`、`td_immediate_real_noop_clear`、`td_tail_drain`、`td_real_mode_with_fake_timer`、`td_fixture_parity`
- `buy_signal_throttle`：`bst_defaults_clamp_and_getters`、`bst_cooldown_half_open_boundary`、`bst_blocked_does_not_record`、`bst_cap_and_clear_keeps_counters`、`bst_tick_gate_and_missing_tickcount_fail_open`、`bst_unanchor_rules_and_edge_window`、`bst_reason_strings_exact`、`bst_fixture_parity`
- `fp_retry_tracker`：`fpr_defaults_and_register_noop`、`fpr_spacing_eval_and_record_results`、`fpr_horizon_expired_precedence`、`fpr_overwrite_and_clear`、`fpr_note_skip_observational`、`fpr_case_b6ee_replay`、`fpr_fixture_parity`
- `platforms`：`resolve_platforms_table`、`resolve_platforms_returns_new_vec`、`platforms_fixture_parity`

> 每个 `*_fixture_parity` 读取 `rust/fixtures/core/<name>.json`，逐例执行并调用 `richer-core::compare`（或 QA 的 `scripts/rust-parity/compare.cjs` 离线比对 JS 录制 vs Rust 输出）：非浮点/结构/数组序逐位一致，浮点 abs/rel ≤1e-9。

### 14.2 JS 侧对拍锚（回归时必须确认未变）

- `node test/_test_backtest_block_clock.cjs`（A/C/D 全过；B 属 M2）
- `node test/_test_replay_yield.cjs`（B/C；A 为 JS 事件循环复现，D 为引擎源码锁）
- `node test/_test_sell_debounce_leg_config.cjs`（B/C；D~L 属 M3/M5/M6）
- `node test/_test_sell_debounce_mechanisms.cjs`
- `node test/_test_tick_debouncer.cjs`
- `node test/_test_buy_signal_throttle.cjs`
- `node test/_test_fp_retry_gate.cjs`
- `node test/_test_gang_architecture.cjs`（A 段 platforms；gang 停用留档，但 `resolvePlatforms` 语义仍锁）

### 14.3 inactive pointType / 门臂临时开启对拍

- 本 spec 的 M1 模块（block-clock / sell-debounce / replay-yield / SellConfirmDebouncer / TickDebouncer / BuySignalThrottle / FpRetryTracker / platforms）**不包含任何 pointType 判据、门臂、因子键**；`pointtype-arm-matrix.json` 覆盖率为 0 项。
- `sell-debounce` 的 `byType` 覆盖键必须覆盖全部 7 个 sellPointType id（`market_maker_loss`、`mega_cap`、`ultra_cap`、`high_cap`、`mid_cap`、`low_cap`、`normal`）+ 未知 id + null/空串；`normal` 为兜底末位，同样可被 byType 覆盖（T278 仅从主包 A/B 腿移除 normal 条目，机制仍支持）。
- 缺省激活/停用状态与本模块无耦合；停用 service 字段（叙事等）不在本 spec 输入输出中。

---

## 15. OPEN-QUESTIONS（交 Lead/用户裁定）

- **Q1（归属扩列）**：`SellConfirmDebouncer`、`TickDebouncer`、`BuySignalThrottle`、`FpRetryTracker`、`platforms` 五项不在 `ledger.json` 的 `core.pure-modules.js` 列表（仅列 block-clock/sell-debounce/replay-yield）。本 spec 记为 M1/richer-core 并已写完整规格，是否正式扩列该台账模块 js 清单？（test-matrix 初分类把它们散落在 richer-strategy/richer-analysis/richer-engine；按「时间/去抖纯函数→M1」建议统一归 richer-core，避免 M5 引擎与 M2 回测各写一份。）
- **Q2（entry-premise crate）**：`entry-premise.js` 入 ledger 未单列；任务卡归 M3/richer-analysis，但 test-matrix 建议 richer-strategy（依赖 ConditionEvaluator）。建议归档 M3，crate 由 Lead 定。
- **Q3（FactorBuilder 归属）**：`FactorBuilder.js` 位于 core 目录、纯函数居多但强绑 FA 因子表形状与信号时序快照；建议随 FA(M1) 或回测(M2) 而非 M1 core 纯模块。请确认里程碑。
- **Q4（JS 数值字符串格式）**：`sell-debounce` 摘要标签 `${debounceMs}`、`${maxWaitMs}` 与 `replay-yield` 收尾日志 `maxGapMs` 依赖 JS `Number::toString`（最短往返/科学计数法阈值 `1e21`）。现行配置值均为普通整数/毫秒；非整数/超大值的字符串化在 Rust 是否要求逐字一致（Rust `f64::to_string` 与 JS 有差异，如 `1e21`）？建议 fixture 只锁配置域内整数与常规小数，非配置域值标不保证。
- **Q5（BlockClock 字符串强转 quirk）**：JS `new BlockClock({blockIntervalMs:'250'})` 因比较号隐式转数而接受并保留字符串（后续乘法隐式转数）；`timeOf('100', S)` 经 `Number()` 接受数字串。Rust 是否复刻此类非 JSON 配置域输入，还是构造时要求 f64/finite（字符串报错）？建议仅数字输入入 fixture，字符串输入列为严格化差异（若要求 bit 对拍则按 JS 复刻）。
- **Q6（localeCompare 排序）**：`summarizeSellLegDebounce` 用 `String.prototype.localeCompare` 排序分组/按类型键；Node 默认 locale/ICU 的排序规则不等同普遍码点序（对现行 `冻结…` / `type_id:…` 标签集实测两者一致）。要求 Rust 采用码点序（UTF-8 字节序）还是精确复刻 ICU 排序？建议码点序 + 用 Node 在当前运行环境生成 fixture 锁定现有全部标签组合；若未来出现非 ASCII 类型 id 再评估。
- **Q7（BuySignalThrottle 内部锚表示）**：JS 用 `-Infinity`/`undefined` 区分「从未发射」「发射前锚不存在」「上一锚 = −∞」。Rust 不自然表示 −∞ 数值时，可用 `Option<f64>` + `Option<Option<f64>>`（行为等价）。请确认无 JSON 序列化内部状态的对拍需求（如有，需约定 `-Infinity` 表示）。
- **Q8（FpRetryTracker 输入强转与 reason 类型）**：`register` 的 `Number(budget)` 接受 `'2'`/`true` 等非 JSON 数字；`reason || null` 对非字符串 truthy 原样保留。配置路径（`normalizeSignalGate`）已规范为整数 0..10；是否在 tracker 入口保留 JS 强转（fixture 锁 quirk）还是只收 typed 整数/字符串并在 adapter 拒绝？
- **Q9（sell-debounce 非字符串 typeKey）**：`resolveSellLegDebounce(strategy, 5)` 在 JS 中 `hasOwnProperty(bt, 5)` 按属性键 `'5'` 匹配，命中时返回 `typeKey: 5`（number）；引擎实际传字符串 id（门层分类产物）。Rust 签名 `Option<&str>` 会拒绝/转换数字输入；建议引擎域只接受字符串并标差异，或 adapter 先将 number 按 JS `String()` 转换（若需 bit 对拍）。
- **Q10（real 模式在 Rust 的定时器抽象）**：`SellConfirmDebouncer`/`TickDebouncer` 的 real 模式在 JS 直接 `setTimeout`+`Date.now`；Rust 需注入 `Clock`+`TimerScheduler` trait（M5 接 Tokio/自有定时器，单测用假队列）。该抽象放在 `richer-core`（trait）还是 `richer-engine`（实现）？建议 trait+纯状态机在 richer-core，实现 M5；请确认。
- **Q11（`SellConfirmDebouncer` 首块 `debounceMs` 缺失行为）**：构造缺省无校验（`new SellConfirmDebouncer({onFire, mode:'virtual'})` 时 `debounceMs=undefined`，`undefined <= 0` 为 false，进入 pending；`elapsed >= undefined` 永假；real 下 `setTimeout(..., undefined)` 视为 0ms）。引擎永远经 `sellDebouncerCtorParams` 传 0。Rust 是否保留该 quirk 还是构造时要求 `Option<f64>`（缺省即 0，等价 `sellDebouncerCtorParams`）并在独立构造路径报错？建议按 JS 默认（仅引擎路径），但 fixture 应显式记录未传行为或排除非引擎形状。
- **Q12（`TickDebouncer` 尾 drain 与 `maxWaitMs`）**：回测收尾推进仅 `lastTickTs + _maxSellDebounceMs + 1`（卖确认窗）与 TickDebouncer `advance(lastTickTs + 10min)` 的精确值由 M2 主循环定义；本 spec 只锁 debouncer 自身到期时刻语义。若 M2 对尾 drain 有统一常量（10min），请在 M2 spec 锁定。
- **Q13（测试 `_test_replay_yield` A 段）**：A1/A2 是 Node 事件循环饿死现象复现，Rust 不适用（无需迁移为 Rust 测试），但需在验收报告中说明「JS 侧现象保留、Rust 无饿死问题、观测语义由 ry_* 测试覆盖」；确认是否接受不 1:1 移植 A 段断言。
