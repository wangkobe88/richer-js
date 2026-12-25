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

本 spec **展开完整实现规格**的 M1 纯模块（ledger 明确三项 + Lead 已批准纳入 M1/richer-core 的五项同族零依赖纯逻辑模块）：

| # | 文件 | 说明 |
|---|---|---|
| 1 | `src/trading-engine/core/block-clock.js` | ledger 明确（M1） |
| 2 | `src/trading-engine/core/sell-debounce.js` | ledger 明确（M1） |
| 3 | `src/trading-engine/core/replay-yield.js` | ledger 明确（M1） |
| 4 | `src/trading-engine/core/SellConfirmDebouncer.js` | **Lead 已批准纳入 M1**（纯内存状态机，零外部依赖） |
| 5 | `src/trading-engine/core/TickDebouncer.js` | **Lead 已批准纳入 M1**（纯内存状态机，零外部依赖） |
| 6 | `src/trading-engine/core/BuySignalThrottle.js` | **Lead 已批准纳入 M1**（纯内存状态机，时钟全入参，零依赖） |
| 7 | `src/trading-engine/core/FpRetryTracker.js` | **Lead 已批准纳入 M1**（纯内存状态机，时钟全入参，零依赖） |
| 8 | `src/trading-engine/core/platforms.js` | **Lead 已批准纳入 M1**（纯函数，零依赖） |

> **Lead 裁定（Q1 已定）**：4~8 五项正式纳入 M1 / `richer-core`（ledger `core.pure-modules` 扩列 + test-matrix suggestedCrate 统一为 `richer-core`，由 Lead/PM 任务同步更新台账文件；本 spec 不改 `ledger.json`/`test-matrix.json`）。这五项的**完整规格、全部常量/阈值/边界/错误/状态复位与 fixture 均在本 spec 落地**。前置条件（Q10）已解：M1 只交付纯状态机 + `Clock`/`TimerScheduler` trait 契约，real 模式定时器 driver 由 M2/M5 引擎层实现（见 §3.5）。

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
| `test/_test_fp_retry_gate.cjs` | richer-analysis | FpRetryTracker B/C 段；A 段 `normalizeSignalGate.fpRetry` 归 `richer-strategy`；**不覆盖 unanchor** |
| `test/_test_entry_premise.cjs` L786-812（J1/J2/J2b） | richer-strategy | **BuySignalThrottle.unanchor 的既有 oracle**（已实测 J1/J2/J2b 三组全过；整文件因 I1 旧断言 exit 1，属基线既有红，仅取 J 段） |
| `test/_test_gang_architecture.cjs` A 段、`test/_test_backtest_case_channel.cjs` E4（源码锁） | 前者 excluded-candidate（gang 停用留档）；后者 richer-backtest | platforms.js 语义锚：A 段位于 `_test_gang_architecture.cjs` 文件开头（`'gang'`/`'both'`/缺省三条）；⚠ 该测试全文件本机运行会挂起（>120s，疑环境初始化，待单独定位），platforms 语义须由 `platforms.json` fixture 独立锁全表 + 单测 `resolve_platforms_table`；E4 仅锁引擎源码 `this._platforms = this._casePlatforms \|\| resolvePlatforms(this._platform)`；**`_test_platform_router_gate.cjs` 是 ConditionEvaluator 的平台分门（归 `richer-strategy`），不覆盖 platforms.js** |

---

## 2. 模块归属表（`src/trading-engine/core/` 与 `src/core/` 全量）

> 里程碑口径：M1 纯计算内核 / M2 回测 / M3 市场分析+策略工具链 / M4 采集与实时数据 / M5 交易引擎与实盘 / M6 Web；「不迁」= Gate 0 停用服务剔除清单。

| 文件 | 职责要点 | 依赖 | 纯？ | 建议 crate | 里程碑 | 对应测试 / 备注 |
|---|---|---|---|---|---|---|
| `trading-engine/core/block-clock.js` | 回测亚秒块时钟（同块同刻/450ms 节拍/秒边界对齐/节拍校验/`vt` 标注） | 无 | ✅ 纯函数+小状态 | **richer-core** | **M1** | `_test_backtest_block_clock.cjs` A/C/D；ledger 明确 |
| `trading-engine/core/sell-debounce.js` | 卖腿去抖口径纯函数：分流/按类型覆盖/留痕/启动摘要/最大窗/退役键 | 无 | ✅ 纯函数 | **richer-core** | **M1** | `_test_sell_debounce_leg_config.cjs` B（F 主包锁依赖常量） |
| `trading-engine/core/replay-yield.js` | 回放主循环事件循环让出器与观测（`sliceMs=8`） | 无 | ✅ 纯（now/schedule 注入） | **richer-core**（回测接线 M2） | **M1** | `_test_replay_yield.cjs` B/C（A 为 JS 事件循环复现，D 为引擎源码锁） |
| `trading-engine/core/SellConfirmDebouncer.js` | 卖确认窗去抖状态机（首真起计/双门 `minTicks`+`maxWait`/链上 tick `Set` 去重/腿级固化/`typeKey`） | 无（real 模式 `Date.now`/`setTimeout` 走 M2/M5 driver） | ✅ 纯内存（M1 状态机；real 定时器注入见 §3.5） | **richer-core**（Lead 已批准） | **M1**（Q1 已定） | `_test_sell_debounce_mechanisms.cjs`、`_test_sell_debounce_leg_config.cjs` C/D |
| `trading-engine/core/TickDebouncer.js` | 买评估 slot 去抖状态机（burst 内重置/`maxWait`/virtual 到期即结算 `fireTs`/`touchTs` 第三参） | 无（real 模式 `Date.now`/`setTimeout` 走 M2/M5 driver） | ✅ 纯内存（M1 状态机；real 定时器注入见 §3.5） | **richer-core**（Lead 已批准） | **M1**（Q1 已定） | `_test_tick_debouncer.cjs`、`_test_backtest_block_clock.cjs` C9/B |
| `trading-engine/core/BuySignalThrottle.js` | T110 买信号发射节流：per-token 冷却双门（时间+tick）+ 发射帽 + `unanchor` | 无 | ✅ 纯内存（now 全入参） | **richer-core**（Lead 已批准） | **M1**（Q1 已定） | `_test_buy_signal_throttle.cjs` A/A9 + `_test_entry_premise.cjs` J1/J2/J2b |
| `trading-engine/core/FpRetryTracker.js` | T203 FP 拒后门内重试状态机（登记/间隔/预算/地平线/attempts/skips） | 无 | ✅ 纯内存（now 全入参） | **richer-core**（Lead 已批准） | **M1**（Q1 已定） | `_test_fp_retry_gate.cjs` B/C |
| `trading-engine/core/platforms.js` | `resolvePlatforms`：`both/fourmeme/flap/gang` → 平台数组 | 无 | ✅ 纯函数 | **richer-core**（Lead 已批准） | **M1**（Q1 已定） | `_test_gang_architecture.cjs` A 段（全文件本机挂起待定位）、`_test_backtest_case_channel.cjs` E4 源码锁；`_test_platform_router_gate` **不覆盖** |
| `trading-engine/core/gate-layer.js` | 买侧统一门层决策核（GL2）：链序 fp→tpa→af→cheat→bp、激活集裁剪、三元组留痕、不变式 | 静态 require `market-analysis/cheat-grade`、`buy-point-result-mapper` 常量；**L395 lazy require `market-analysis/tpa-gate`**（tpa-gate 自身再依赖 tpa-conviction / wallet-profile-builder / wallet-scorer / dbManager） | ✅ 纯函数（tpa 段为 lazy 读门层快照，非纯入口） | richer-analysis | **M3** | `_test_gate_layer.cjs`（另见 ledger `analysis.factor-gates`）；M3 依赖图须含 lazy tpa-gate |
| `trading-engine/core/sell-gate-layer.js` | 卖侧过滤门层决策核+引擎入口（7 门：弱庄通过门 + famous/smart/machine/recovery/stall_quiet/activity 过滤门） | **8 个 require**：`factor-sell-filter`（Legacy 对拍基线）+ **7 个额外依赖** `stall-sell-leg`、`market-analysis/sell-point-type-router`、`market-maker-types`、`profit-lock-exit`、`dip-bounce-exit`、`entry-small-sell-bundle-exit`、`mm-shape-monitor` | ✅ 纯函数（engine 入口薄胶水） | richer-analysis | **M3** | `_test_sell_gate_layer.cjs` |
| `trading-engine/core/factor-sell-filter.js` | 旧卖出因子过滤模块（对拍基线 + 配置归一化 + 拦截 info 形状） | `./stall-sell-leg`（`STALL_SIGNATURE_FACTOR`）、`../../market-analysis/market-maker-types`（`isMarketMakerBuyType`）——**非零依赖** | ✅ 纯函数 | richer-analysis | **M3** | `_test_factor_sell_filter.cjs`；M3 拓扑排序须 `stall-sell-leg`/`market-maker-types` 在前（无环） |
| `trading-engine/core/stall-sell-leg.js` | stall 断流卖腿腿化纯函数（条件串 builder 族、稀疏盘两段式、`stallTriggerContext`、`classifyExitKind`） | `market-analysis/profit-lock-exit`、`market-maker-types` | ✅ 纯函数 | richer-analysis | **M3** | `_test_stall_sell_leg.cjs` |
| `trading-engine/core/entry-premise.js` | 买入前提确认纯函数：`premise` 注册表校验、`resolvePremise*`、`premiseOverdue`、`premiseLegYields` | `strategies/ConditionEvaluator` | ✅ 纯函数 | **richer-strategy**（Q2 已定） | **M3** | `_test_entry_premise.cjs`；依赖方向 strategy→strategy 自然，**不得归 richer-core**（反向依赖） |
| `trading-engine/core/burst-cooldown-exit.js` | T189 burst 承接冷盘两批卖出：`locateBurstCrew` / `buildBurstCooldownView` / `evaluateBurstCooldown` | 无（FA ring 形状） | ✅ 纯函数 | richer-analysis | **M3**（FA 直接 require，见 §12.1） | `_test_burst_cooldown_exit.cjs` |
| `trading-engine/core/token-create-meta.js` | `token_create payload` → `_tokenMeta` 九键映射（时间窗/Case 集合双通道单一真相源） | 常量 `FLAP_TOTAL_SUPPLY`/`GANG_TOTAL_SUPPLY`——JS **L32/L35 lazy require collector 模块** `../../collectors/flap-ankr-ws-collector` / `../../collectors/gang-ankr-ws-collector`（重模块，gang 属停用留档） | ✅ 纯函数（但 JS 依赖 collector 常量） | richer-backtest | **M2** | `_test_backtest_case_channel.cjs` B/F、`_test_creator_reserve_retired.cjs`、`_test_anchor_tick_chain_order.cjs`、`_test_dev_unwound_arm.cjs`；**迁移要求：两个常量下沉到纯常量模块/参数注入，不得把 collector 拖进核心 crate** |
| `trading-engine/core/BacktestTickCache.js` | 回测 ticks 本地 gzip 缓存（探针/增量/侧车/frozen） | fs/DB | ❌ I/O+状态 | richer-backtest | **M2** | ledger `backtest.engine` |
| `trading-engine/core/FactorBuilder.js` | 因子快照构建/白名单/时序序列化 | **L892 lazy require `../../services/FourMemeFactorAggregator`**（`getAvailableFactorIds`）→ **非纯函数** | ❌ 非纯（顶层纯、L892 调 FA） | **richer-fa**（Q3 已定；随 M1-T4 FA） | **M1/M2**（不归 richer-core） | 随 FA/回测单测；迁移时 `getFactorKeys` 由 FA crate 提供或改为回调注入 |
| `trading-engine/core/AbstractTradingEngine.js` | 交易引擎抽象基类（买卖链路编排、门层/去抖/硬出口挂点、持仓扫描、live/virtual 差异） | 全引擎域 | ❌ 强状态+I/O | richer-engine | **M5** | 各机制测试的源码锁锚点 |
| `trading-engine/core/TxSeenSignal.js` | live WSS tick 快速回执信号（waiter Map，live 专用） | 无 | ❌ 有状态事件信号 | richer-engine | **M5** | live 提速单测 |
| `trading-engine/core/experiment-instance-lock.js` | 实验单实例本机文件锁（pid/cmdline 活性、stale 自愈） | fs/os/child_process | ❌ I/O+进程 | richer-engine/cli | **M5** | `_test_experiment_instance_lock.cjs` |
| `trading-engine/core/latency-trace.js` | 实盘执行延迟埋点（模块级 Map、perf_hooks 直方图） | perf_hooks | ❌ 模块级状态 | richer-engine | **M5** | `_test_latency_trace.cjs` |
| `trading-engine/core/external-trailing-exit.js` | 外盘 25% 回撤退出纯函数（Decimal 恰线） | **`decimal.js`**（JS Decimal 库，非 richer-core） | ✅ 纯函数（Decimal） | richer-collector（test-matrix 建议） | **M4**（外部行情域；引擎接线 M5） | `_test_external_trailing_exit.cjs`；**迁移要求：统一用 `richer-core::decimal` 的 precision-parameterized 实现（`DecimalSpec{20|60}`；方案 A 自研，见 external §8.4 / O-15）** |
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

1. **零 DB、零网络、零外部 crate 依赖**：§1.1 的 8 个 JS 模块全部 `require` 为空（`platforms.js` 亦无），Rust 实现只允许 `richer-core` + `serde`（序列化输入/输出），不得引网络/DB/异步运行时到纯核心（real 模式定时器走 trait 注入，见 §3.5）。
2. **JS 数值语义与 M1 时钟模型（Lead 裁定）**：
   - **统一时间类型 `pub type TimeMs = f64`**（放在 `richer-core::time`，导出到 crate 根）。JS `number` 统一为 IEEE-754 f64。时间戳/毫秒差可超 2^53 以外不保证精确，但实际 epoch ms ≈ 1.7e12 精确整数；M1 全部时间/间隔/`fireTs`/`vt`/`startTs`/`nowMs` 用 `TimeMs = f64`，以与 JS 逐位一致（尤其 `blockIntervalMs` 可为小数、虚拟态 `fireTs` 可为小数毫秒），比较与算术顺序必须与 JS 表达式完全一致，禁止重排/合并运算。
   - **现有 `rust/crates/richer-core/src/time.rs` 需改造（由 dev 在实现时改，本 spec 仅给契约）**：现 trait 为 `pub trait Clock { fn now_ms(&self) -> i64; }`（整数毫秒），与 M1 `TimeMs=f64` 冲突。**目标形状**：
     ```rust
     pub type TimeMs = f64;
     pub trait Clock {
         fn now_ms(&self) -> TimeMs;
     }
     ```
     `SystemClock::now_ms()` 以 `as_millis() as f64` 返回（真实墙钟仍精确整数毫秒，与 JS `Date.now()` 一致）；`FixedClock::new(now_ms: TimeMs)` 相应改为 f64（或提供 `FixedClock::from_i64` 兼容构造）；`time.rs` 既有单测改断言 `TimeMs`（如 `assert_eq!(c.now_ms(), 1_700_000_000_000.0)`）。**不保留两套 Clock trait**（不得另起 `F64Clock` 造成 API 分裂）；M0 既有使用点由 dev 同步改类型。
   - **`Number.isFinite` 语义**：只接受 JSON number 且有限；字符串 `"3500"`、`null`、`true`、`NaN`、`Infinity` 一律为 false。Rust 用 typed `Option<f64>`/`f64` 时须在反序列化层保留「非数值 vs 数值」差异（`serde_json::Value::Number` 才认；字符串不自动 `parse`），与 JS 校验口径一致。
   - **`Number(x)` 强转**只出现在显式写明处（`BlockClock.timeOf` 的 `blockNumber`、`FpRetryTracker.register` 的 `budget`、`SellConfirmDebouncer` 的 `String(typeKey)` 等）。实现须照 JS 语义复刻（见各节边界）。
   - **舍入**：JS `Math.round(x) = floor(x + 0.5)`（正数半值向上；`-0.5 → -0`）。本 spec 中所有 `Math.round` 都用于非负差/上限标签，Rust 用 `(x + 0.5).floor()` 或 `x.round()` 在非负域等价；凡写 `Math.max(0, Math.round(diff))` 处，先按 JS `round_half_up` 再取 max（负数结果恒为 0）。
   - **取整**：`Math.floor`（向 −∞）用于秒桶 `Math.floor(t/1000)*1000`；Rust `floor()`，不得用截断。
   - **数值转字符串**：摘要标签里 `${p.debounceMs}` 等使用 JS `Number::toString`（最短往返表示）。**Q4 裁定**：默认逐位复刻 JS 数值格式化（`richer-core` 提供统一 JS 数值格式化 helper，摘要标签/reason/收尾日志共用）；现行策略值全为整数；fixture 先锁配置域内整数与常规小数并显式记录期望串，非配置域超大/科学计数法（如 `1e21`）待专项、标不保证，不得以手写格式替代 helper。
3. **缺失 ≠ null**：JS 对象键「缺席」与 `null` 在 `hasOwnProperty`/`!= null`/`||` 语义下行为不同；fixture 与 Rust 输入模型必须区分（建议 `serde_json::Value` 或 `Option<Option<T>>`），不得用默认值吞掉缺席。
4. **时钟注入红线**：`BuySignalThrottle`、`FpRetryTracker`、`SellConfirmDebouncer(virtual)`、`TickDebouncer(virtual)`、`BlockClock` 禁读系统时钟，所有时刻由调用方入参（`nowMs`/`touchTs`/`timestamp`/`blockTimeMs`）。`replay-yield` 与两个 debouncer 的 `real` 模式是唯一可以读取墙钟/定时器的路径，须以注入的 `Clock`/`TimerScheduler` 实现（单测用假时钟/假调度器，不接受真实 sleep 断言）。**Lead 裁定（Q10）**：M1 只实现纯状态机（调用方传入 `now`/推进参数；real 模式的定时器回调以显式方法 `on_*_timer` 进入纯状态机），**真实定时器 driver 在 M2/M5 引擎层（tokio wrapper）实现**；M1 交付 `Clock`/`TimerScheduler` trait 契约 + FakeScheduler 步进协议 + 以假调度器重放的 fixture。完整契约见 §3.5。
5. **异常方向**：
   - 非法构造参数/非法腿配置：**throw / `Err`**（fail-loud，不兜底）——**除各节明示无构造校验者外**：`SellConfirmDebouncer`、`TickDebouncer`、`FpRetryTracker` 的构造函数在 JS 中**无校验**（接受任意值，含缺省/`undefined`/`NaN`），Rust 不得擅自加校验改变行为（见 §7/§8/§10 的精确 undefined/NaN 规则）；`BlockClock` 与 `createReplayYielder` 有显式校验，照各节 throw/`Err`；`resolveSellLegDebounce` 非法配置 throw；`sellDebounce` 摘要/max 对非法卖腿 throw。
   - 条件/证据不足/缺键：按各节明示的 fail-open 或 fail-closed 方向（不得擅自改方向）。
   - 错误记录：可确定文案的 throw 由 fixture 以 `expected.throw = {"name":"Error","message":"<逐字>"}` 锁定（见 §13.0.4）。
6. **对拍严格度**：非浮点（bool/string/null/结构/数组序/门三元组/拒绝原因文案）逐位一致；浮点 abs/rel ≤ 1e-9（README 契约）。对象键序无关，但数组顺序（如摘要分组顺序、attempts 顺序、Set/Map 插入序）逐位一致。输出中不得丢键；`undefined` 键在 JS `JSON.stringify` 中消失，Rust `skip_serializing_if` 须逐键对齐。

### §3.5 时钟与定时器抽象（Lead 裁定 Q10；M1 trait + 纯状态机，M2/M5 tokio driver）

**分层原则**：
- **M1（richer-core）**：`TimeMs = f64`、`Clock` trait（§3.2）、`TimerScheduler` trait 契约、FakeScheduler 假调度协议，以及两个 debouncer 的**纯状态机**——状态机方法只接收 `now: TimeMs`（virtual 的 `touch`/`advance` 入参、real 的 `now_ms()` 入参）与显式 timer 回调入口，绝不自己读墙钟/创建真实 timer。
- **M2（richer-backtest）**：只使用 virtual 路径（`touch(..., touchTs)` + `advance(nowTs)`），完全确定性，无需 Clock/TimerScheduler。
- **M5（richer-engine）**：real 路径 driver——用 `tokio::time` 实现 `TimerScheduler`（`set_timeout`→`tokio::spawn(sleep(delay)+触发)` 或 `tokio::select!` 统一超时堆；`clear_timeout`→`AbortHandle`），`Clock` 用 `SystemClock`（墙钟 ms→f64）；回调只做「按 handle 取回 entry 快照→调用状态机的 `on_*_timer(token, now_ms)`」，绝不在回调里重入业务逻辑。
- **单元测试（M1/M2）**：用 `FakeClock`（`FixedClock`/手动推进的测试钟）+ `FakeScheduler` 重放，**禁止真实 `sleep`**。

**TimerScheduler trait 契约**（放 `richer-core::time` 或 `richer-core::timer`，与 `Clock` 同 crate）：

```rust
pub type TimeMs = f64;
pub type TimerHandle = u64; // 单调递增句柄（从 1 起，每 set_timeout 一次 +1）

pub trait TimerScheduler {
    /// 注册一个在 `delay_ms` 后到期的定时器，返回句柄。
    /// JS 语义对照：setTimeout(fn, delayMs)——delayMs 可为 0/负数/NaN/undefined/f64；
    /// 归一化规则见下。不得同步执行回调（JS 单线程下 setTimeout 永不同步触发）。
    fn set_timeout(&mut self, delay_ms: TimeMs, token: String, kind: TimerKind) -> TimerHandle;
    /// 取消定时器；句柄不存在/已触发/已取消 → no-op（JS clearTimeout 语义）。
    fn clear_timeout(&mut self, handle: TimerHandle);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimerKind { Debounce, MaxWait }
```

> 说明：回调不直接以 `Box<dyn FnOnce>` 交给 M1 状态机（避免 `&mut` 重入借用冲突）；trait 以 `(token, kind)` 标记到期事件，M5 driver 在到期时取对应 `TimerHandle` 并调用状态机的显式回调方法（`SellConfirmDebouncer::on_debounce_timer(token, now)` / `on_max_timer(token, now)`；`TickDebouncer::on_timer(token, now)`）。状态机内部持有 `token → TimerHandle` 映射以便 `clear_timer`。

**到期与排序规则（与 JS/Node 对齐，fixture 锁定）**：
1. **delay 归一化**（Node `setTimeout` 行为，JS driver 与 FakeScheduler 同口径）：`delay_ms` 为 `undefined`/`NaN`/`null`→视作 `0`；负数→`0`；小数→按 f64 保留（`due = now + delay_ms`；真实 tokio 以 `Duration::from_secs_f64(max(0, delay)/1000)` 截断到纳秒，**fixture 只用整数/半毫秒边界**并允许 compare 浮点容差）；`Infinity`→永不到期（此路径不会由引擎产生：两个 debouncer 的 debounceMs 配置域有限；若出现则视为不调度）。
2. **到期顺序**：所有到期定时器按 `(due_ms, seq)` 升序触发，`seq` 为 `set_timeout` 注册序号（同刻/同 delay 先注册先触发——对应 Node 同延迟定时器插入序；`debounceTimer` 先于同刻 `maxTimer` 注册，故同刻先 debounce 后 max，但 debounce 的 `_tryFire` 若证据不足不 fire，随后 max 强制 fire）。
3. **步进协议（FakeScheduler）**：调用方每次只推进一步，顺序完全确定：
   - `advance_clock(to_ms)`: 把当前时钟设为 `to_ms`（只允许增大；回拨用专门的 `set_clock_regress(to_ms)` 测试项，不推进到期）。到期判定 `due_ms <= to_ms`。
   - `fire_next_due()`: 从待触发集合取 `(due_ms, seq)` 最小的一枚，置 `now = max(clock, due_ms)`（若调用方已 advance 到更晚的 `to_ms`，则用 `to_ms`；这也是 Node 迟到回调 `Date.now()` 取「实际执行时刻」的对照），移除该 timer（不再可 clear），把事件交给 driver→状态机；返回 `{handle, token, kind, fired_at}`。**一次只触发一枚**，便于 fixture 精确记录重入。
   - `run_until(idle)`: 循环 `fire_next_due()` 直到无到期 timer（**同刻新注册的 timer 若 due<=clock 也会被继续触发**，按 seq 排后）。调用方须防无限自续（fixture 步数上限见 §13.0.2）。
   - `clear_timeout(handle)`（driver 内 `_fire`/`clear` 调）从待触发集合移除；清除已触发 handle 为 no-op。
   - **重入约定**：状态机在回调内删 pending → 调用 `onFire`（fixture 的 onFire 只记录，不直接回调状态机）→ 若 onFire 内再次 `touch` 同 token，状态机会注册新 timer（新 seq，due=`now+delay`）；新 timer 不会在当前回调中同步触发，只进入队列，由下一次 `fire_next_due`/`run_until` 处理。`_fire` 中先 `clear_timeout(debounce)`/`clear_timeout(max)` 再 `pending.delete` 的顺序与 JS 一致（fixture 记录 `clear` op 序列）。
4. **句柄失效**：timer 已触发后 handle 失效；重复 clear no-op；`clearAll` 逐个 clear 现存 handle。

**引擎使用点映射（M2/M5 接线清单；本 spec 不实现）**：
| 使用点 | JS 位置（语义） | Rust 侧 |
|---|---|---|
| 回测卖确认窗 advance | BacktestEngine 每笔 tick 前 `_sellConfirmDebouncer.advance(tickTs)`（**整秒 tickTs**，不经 BlockClock）+ 收尾 `advance(lastTickTs + _maxSellDebounceMs + 1)` | M2 直接调 `SellConfirmDebouncer` virtual `advance(TimeMs)`（无需 scheduler/clock） |
| 回测买评估去抖 advance/touch | BacktestEngine 每 tick 前 `_tickDebouncer.advance(tickNow)`（`tickNow = tick.vt ?? tickTs`）+ `touch(token, tick, tickNow)` + 收尾 `advance(lastTickTs + 10*60*1000)` | M2 直接调 `TickDebouncer` virtual |
| 实时买评估去抖 | `FourMemeWssTradingEngine`（及其子类）`_tickDebouncer.touch(token, tick)`，real `setTimeout` × 2 | M5 `RealTickDebouncerDriver<SystemClock, TokioScheduler>`：`touch` 注册 Debounce/MaxWait timer；到期调 `on_timer` |
| 实时卖确认窗 | 两引擎 `_sellConfirmDebouncer.touch(token, tick, legOpts)`，real `Date.now`+`setTimeout` | M5 `RealSellConfirmDriver<SystemClock, TokioScheduler>`；`on_debounce_timer` 调 `_tryFire(now,false)`；`on_max_timer` 调 `_fire(now,true)` |
| 买信号节流 / FP 重试 / BlockClock | live `Date.now()` 入参；backtest 虚拟时刻入参；BlockClock 仅回测虚拟（`annotate` 在索引构建前） | M1 纯逻辑，M2/M5 只传 `now`；M5 用 `SystemClock::now_ms()` |
| replay-yield | JS `createReplayYielder({now, schedule})`；回测主循环 `tick()`+`await` | M1 两阶段 `tick`/`complete` 观测语义；M2 用 `Instant` 或注入时钟；若未来接 tokio worker，用 `TimerScheduler` 类似接口注入，不属本契约必交付 |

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
  - **Q5 裁定（Lead）：保留 JS 字符串强转原行为**。JS `new BlockClock({blockIntervalMs:'250'})` 因 `>`/`<`/`>=` 隐式 ToNumber 而接受并**原样存为字符串**（后续乘法 `(blk-_lastBlock)*blockIntervalMs` 再隐式转数；`'450'` 同）；`'0'`/`'1000'`/`'x'` 被拒；`timeOf('100', S)` 经 `Number()` 接受数字串。Rust 公开 API：typed 入口 `new(block_interval_ms: Option<f64>)` + `serde_json::Value` adapter 入口（或 `JsNumber` 归一化）**复刻 JS `Number()`/比较语义**：数字与数字字符串均可接受（数字串按 `js_number_parse` 转 f64 后参与运算；存储字段可统一存 f64——对数值结果逐位等价）；非数字字符串/`null`/布尔/对象按 JS 校验结果判 `Err`/throw。fixture 必须包含 `'250'` 与 `timeOf('100', S)` 两组（§13.1-13）。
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

**精确规则（逐条与 JS 实现 `block-clock.js` L75-87 对应）与不变量**：
- **同块全部 tick 同刻**：`blk === _lastBlock` 直接返回 `_lastVt`，不增计数。
- **秒桶对齐不是恒真、只在正常前进（`secMs >= lastSecMs`）成立**：推进分支 `y = lastPhase + (blk - _lastBlock)*blockIntervalMs`，`lo = s*1000`、`hi = (s+1)*1000`（`s = max(0, round((secMs - lastSecMs)/1000))`），再夹到 `[lo, hi)`：
  - 无钳制：`_lastVt = lastSecMs + lastPhase + Δblk*interval = _lastVt_prev + Δblk*interval` ⇒ 相邻间隔 **恰为 `Δblk × blockIntervalMs`**。
  - **`y < lo` → `clampUp`**：`y = lo`、`_lastVt = lastSecMs + s*1000 = secMs`（抬到当前秒初）。抬升只会**拉大**间隔（`gap = s*1000 - lastPhase > Δblk*interval`；仅 `secMs >= lastSecMs` 时可发生）。
  - **`y >= hi` → `clampDown`**：`y = hi - 1`、`_lastVt = lastSecMs + (s+1)*1000 - 1 = secMs + 999`（**回钳到该秒最后一毫秒，返回 `S+999` 而非 `S+1000`**；`y == hi` 也回钳）。回钳场景间隔 `gap = (s+1)*1000 - 1 - lastPhase` **严格小于 `Δblk*interval`**，没有下界保护：`s=0` 时 `lastPhase` 可达 999 → gap 可为 0。**⚠删除旧文「相邻块间隔 ≥ blockIntervalMs」与「回钳场景理论间隔仍 ≥ interval」的错误断言**——JS 无任何防同刻/倒退保护。
  - **同秒连续回钳（`gap=0`）**：同一秒内块连号且第一块已回钳到 `S+999` 后，下一块 `lastPhase=999`、`s=0`、`y=999+Δ*interval ≥ 1000` → 再次回钳到 `S+999`，**`vt` 相同（间隔 0）且 `clampDown` 每次 +1**。实测序列（S 为整秒）：`(100,S)→S`, `(101,S)→S+450`, `(102,S)→S+900`, `(103,S)→S+999`, `(104,S)→S+999`；stats `{blocks:5, clampUp:0, clampDown:2, reanchored:0, timeRegress:0, noBlock:0}`。
  - **时间倒退（`secMs < lastSecMs`）**：`stats.timeRegress++` 但仍继续计算；`s = max(0, round(负数/1000)) = 0` ⇒ `lo=0, hi=1000`，结果落在 `[lastSecMs, lastSecMs+999]`（**不回块自身秒桶**）；同样可能 `clampDown`（`lastPhase=999` 时 gap=0）或 `clampUp` 不发生（`y>=lastPhase>0`）。
  - **单调性**：`vt` 单调不减（每分支 `vt ∈ [lastSecMs, lastSecMs+999]` 且 `_lastVt = lastSecMs+lastPhase`；无钳制/回钳时 `vt ≥ _lastVt`；`clampUp` 仅 `s≥1` 时发生，`vt=lastSecMs+s*1000 ≥ lastSecMs+1000 > _lastVt`）。**但相邻间隔不单调**：首块锚 `S` 后下一块若跨秒 `clampUp` 到 `secMs`（例 `(100,S)`→`(101,S+1000)` 得 `S+1000`，gap=1000），之后回落到正常 450；连续回钳时 gap=0。
  - **A13 说明**：`_test_backtest_block_clock.cjs` A13 对 seed=20261206 随机流断言 `minGap ≥ 400ms`（±1ms 抖动、固定 450 节拍且无回钳）——这是**该测试流上的经验性质，不是实现不变量**；Rust 实现不得据此加「保证间隔 ≥ interval」逻辑，只需按上述公式逐位实现。新 fixture 必须加入同秒连续回钳反证用例（§13.1-14）。
- 正常前进（`secMs >= lastSecMs` 且未钳制/仅 clampUp）时 `Math.floor(vt/1000)*1000 === secMs`（A6b/A11）；`clampDown` 时同样 `=== secMs`（因为 `secMs+999` 仍在同秒）；仅 `timeRegress` 时秒桶等于上一块所在秒。
- **首块必须锚在秒初**：`timeOf(100, S) = S`，而非 `S + 真实相位`；最多 20 个块内收敛到真实时刻 ±60ms（450ms 节拍下残差 = 初始相位 mod 50ms + 抖动，A15）。
- 含停顿真实流（每 400 块 +1s 停顿）：协议 450ms 回钳 0 次（A16b），停顿由秒边界抬升（`clampUp`）逐次重新对齐，该流上相邻间隔 ≥450ms（A16c，经验性质；`clampUp` 的 gap 由公式 `s*1000 - lastPhase` 决定，停顿后可显著大于 450，具体值以该流 fixture 录制为准）。
- 真实出块 440ms 而用 450 节拍：回钳占比 >1%，节拍校验失败；显式 `blockIntervalMs=440` 校验通过（A17/A17b）。

**`timeOf` 边界返回值清单**（按公式推导，均已实测锁定）：
- 首块/倒退锚：返回 `secMs`（`block_time` 所在秒起点）。
- `clampDown`：返回 `secMs + 999`（**不是 1000**）；连续同秒可重复返回同一值（gap=0）。
- `clampUp`：返回 `secMs`（当前块所在秒初）。
- 无钳制且 `secMs >= lastSecMs`：返回 `lastSecMs + lastPhase + Δblk*interval`（可由 `vt` 落点反算；与 `secMs` 同秒）。
- `noBlock`（`blockNumber == null || !Number.isFinite(Number(blockNumber))`）：返回 `blockTimeMs` **原值**（**不**做 `floor/1000*1000` 取整！），`stats.noBlock++`，其余状态全不动。`blockNumber === ''`/`false` → `Number()` 为 0（非 null 且有限）→ 进入正常分支（`''` 不是 null）；`blockNumber = '100'` → 100；`blockNumber = NaN/Infinity`（JS 可传，JSON 用 `$jsNumber`）→ noBlock。

**边界样例（真值表）**：

| 调用序列（S 为整秒） | 结果 | stats |
|---|---|---|
| `(100, S)` | `S` | blocks=1 |
| `(100, S)` 再调 | `S` | 不变 |
| `(101, S)` | `S+450` | blocks=2 |
| `(102, S)` | `S+900` | blocks=3 |
| `(103, S)`（y=1350 ≥1000） | `S+999` | blocks=4, clampDown=1 |
| `(104, S)`（紧接上行；lastPhase=999, s=0, y=1449 ≥1000 → 再回钳） | **`S+999`（gap=0 同刻！）** | blocks=5, **clampDown=2** |
| `(104, S+1000)`（另一条序列：103 后跨秒） | `S+1449`（lastPhase=999 +450=1449；s=1 → lastSec+1449，无钳制） | clampDown 不变 |
| `(200,S)`、`(201,S)`、`(202,S+1000)` | `S`、`S+450`、`S+1000`（y=lastPhase(450)+450=900 < lo=1000 → 抬到 1000，gap=550） | clampUp=1 |
| `(203,S+1000)` | `S+1450`（lastPhase=0? 注意：上块 vt=S+1000 ⇒ lastSecMs=S+1000, lastPhase=0, y=0+450=450 → vt=S+1450） | — |
| 先 `(300,S)`、`(301,S)` 再 `(299,S+5000)` | `S+5000` | reanchored=1 |
| 先 `(400,S+1000)` 再 `(401,S)` | `S+1000` 然后 **`S+1450`**（lastSecMs=S+1000, lastPhase=0, s=0, y=450 → vt=lastSecMs+450=S+1450；vt 单调不减但比块所在秒晚 1 秒） | timeRegress=1 |
| 先 `(500,S+1000)` 再 `(501,S+1000)`（同秒回钳示例） | `S+1000`（首块锚秒初）然后 `S+1449`（y=0+450=450 < lo=1000 → 无钳制？注意 lastSecMs=S+1000, s=round(0)=0, lo=0, y=450 ∈[0,1000) → vt=S+1450！） | 本行仅作对照：首块锚在秒初时同秒下一块为 `S+1450`（不是回钳） |
| `(null, S+123)`、`(undefined, S+456)`、`(NaN, S+7)` | 分别原样 `S+123`/`S+456`/`S+7`（**不取整秒**） | noBlock=3，状态不变 |

> 「A8」对应 JS 单测断言 `vt >= S + 1000 && timeRegress===1`（精确值由上式为 `S+1450`，fixture 用精确值锁定）。**（103,S）→（104,S）连续回钳行是本 spec 新增的必锁反证用例（gap=0、clampDown=2）**。

### 4.4 `checkCadence() -> {ok, clampDownRatio, blocks, clampDown}`

- `blocks = stats.blocks`
- `clampDownRatio = blocks > 0 ? stats.clampDown / blocks : 0`（f64 除法，与 JS 一致）
- `ok = clampDownRatio <= 0.01`（**含端**；blocks=0 时 ratio=0 → ok=true）
- 返回对象键（JS 精确键名，**camelCase**）：`{ ok, clampDownRatio, blocks, clampDown }`；Rust 定义 typed `CadenceReport` 并 `#[serde(rename_all = "camelCase")]`（`ok: bool, clamp_down_ratio: f64, blocks: u64, clamp_down: u64`），对拍 JSON 键名逐键一致。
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
use crate::time::TimeMs;
pub const DEFAULT_BLOCK_INTERVAL_MS: f64 = 450.0;

/// JS stats 键：blocks/clampUp/clampDown/reanchored/timeRegress/noBlock（camelCase）
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockClockStats {
    pub blocks: u64, pub clamp_up: u64, pub clamp_down: u64,
    pub reanchored: u64, pub time_regress: u64, pub no_block: u64,
}

/// JS checkCadence 返回键：ok/clampDownRatio/blocks/clampDown（camelCase）
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CadenceReport {
    pub ok: bool, pub clamp_down_ratio: f64, pub blocks: u64, pub clamp_down: u64,
}

pub struct BlockClock { /* block_interval_ms: f64, last_block: Option<f64>, last_vt: Option<TimeMs>, stats */ }

impl BlockClock {
    pub fn new(block_interval_ms: Option<f64>) -> RicherResult<Self>;
    /// JS 语义入口：`block_number` 为 `serde_json::Value`（null/缺失/数字/数字串/布尔/NaN 等）
    /// —— 内部先按 JS `Number()` 归一（Q5）；`block_time_ms` 为 TimeMs。
    pub fn time_of_value(&mut self, block_number: Option<&serde_json::Value>, block_time_ms: TimeMs) -> TimeMs;
    pub fn time_of(&mut self, block_number: Option<f64>, block_time_ms: TimeMs) -> TimeMs;
    pub fn check_cadence(&self) -> CadenceReport;
    /// annotate 对 `serde_json::Value` 行只写 `vt`；M0 `Tick` 目前 `timestamp: Option<i64>` 且无 `vt` 字段——
    /// M2 接线时按「扩展 Tick 加 `vt: Option<f64>`（serde skip_serializing_if none）」处理，或对拍走 Value。
    pub fn annotate(&mut self, ticks: &mut [serde_json::Value]) -> usize;
    pub fn stats(&self) -> &BlockClockStats;
    pub fn block_interval_ms(&self) -> f64;
}
```

- 输入块号若来自 JSON，用 `serde_json::Value` 解析保留 JS `Number()` 语义（数字/数字串/布尔/null/`$jsNumber` NaN/Infinity）；推荐 typed `Option<f64>` 主路径 + `time_of_value` adapter 处理 quirks。
- **`annotate` 的 `vt` 承载**：JS `t.vt` 为 f64（可小数）。`rust/crates/richer-core/src/types.rs` 现有 `Tick.timestamp: Option<i64>` 且**无 `vt`**；M2 需扩展 `vt: Option<f64>`（序列化省略 None 与 JS「未 annotate 无键」对齐）或对拍以 `serde_json::Value` 行操作。`annotate` 判定 `t.timestamp == null` 为 JS 松散判空：`null`/缺失/`undefined` 跳过；`0` 合法；`timestamp` 为字符串数字时 JS 会做除法隐式转数——fixture 只用数值 timestamp（quirk 适配按 §13.1-7）。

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
   - 确认窗分组按 label 做 `localeCompare` 升序（**不是数值排序**）。**Q6 裁定（Lead）/实测**：当前 Node 默认 locale 下 `localeCompare` 与 UTF-8 码点（runes/字节）升序对**全部现行标签集**一致；且 `"冻结8000ms"` **排在 `"冻结800ms"` 前**（前缀 `800` 相同，下一字符 `'0'`(48) < `'m'`(109)；实测 `'冻结8000ms'.localeCompare('冻结800ms') === -1`）。当前顺序示例：`冻结1000ms… < 冻结1500ms… < 冻结2500ms… < 冻结3500ms·证据5… < 冻结3500ms·证据8… < 冻结8000ms… < 冻结800ms…`（⚠不是 `"冻结800ms"` 在 `"冻结8000ms"` 前；旧 spec 的「之前/之后」二选一措辞已删）。
   - **Rust 复刻要求**：采用**确定性比较器**——UTF-8 字节序（等价 Unicode 码点序；对现行标签/类型 id 与 Node 实测逐位一致），**不依赖 locale/ICU**；fixture `sell_debounce_summarize` 必须锁定现行全部标签组合与边界（800/8000/3500 多证据、byType 键），并在 `divergence.json` 登记「不复刻 ICU 全量排序；未来出现非 ASCII 顺序差异或 locale 敏感字符时重评」。不得使用本地化排序。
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
- 触发腿的 pointType 来源（`AbstractTradingEngine._sellDebounceTypeKey`，L2924-2930）：**先门控 `if (!strategy || !strategy.sellDebounceByType) return null;`**——腿无 `sellDebounceByType` 时不分类、`typeKey` 恒 `null`；腿有 byType 时，若门层分类产物 `pointType.type` 为字符串则直接用，否则（无产物/非字符串）走现分类（`sell-point-type-router`）；卖过滤门关闭时现分类。`touch` 第三参为新建对象（无 `typeKey` 键时确实不携带该键，D5b 断言 `!('typeKey' in params)`）。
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
/// onFire 原样透传语义：泛型持有回调（fixture 只断言其余 4 字段；`onFire` 同一性为 js-only 断言）
pub fn sell_debouncer_ctor_params<F>(mode: &str, on_fire: F) -> SellDebouncerCtorParams<F>;
pub fn sell_leg_debounce_by_type<'a>(strategy: Option<&'a serde_json::Value>) -> Option<&'a serde_json::Value>;
/// Q9 裁定：typeKey 形参为 Option<&str>；引擎域恒传字符串 sellPointType id（含 ''）。
/// 数字/布尔等非字符串 typeKey 由 adapter 先按 JS String() 归一（hasOwnProperty 属性键匹配），
/// 返回值 typeKey 用归一后的字符串；JS 原返回 number 5 的 quirk 记 divergence/js-only（fixture 不含）。
pub fn resolve_sell_leg_debounce(strategy: Option<&serde_json::Value>, type_key: Option<&str>) -> RicherResult<SellDebounceResolution>;
pub fn sell_debounce_bypass_trace() -> BypassTrace;
pub fn sell_debounce_fire_trace(info: &FireInfo, fire_ts: f64) -> FireTrace;
pub fn summarize_sell_leg_debounce(strategies: Option<&[serde_json::Value]>) -> RicherResult<String>;
pub fn max_sell_debounce_ms(strategies: Option<&[serde_json::Value]>) -> RicherResult<f64>;
```

- 输入侧建议保留 `serde_json::Value` 视图（因 `hasOwnProperty`、`typeof`、`Number.isFinite` 对缺失/null/字符串/数组的区分），或定义与 JSON 同构的 typed 结构并在反序列化时拒绝类型错配。
- `Error` 的 message 需逐字复刻（至少 id/`去抖配置非法`/JSON 段），供日志与 D7 测试子串。
- **Q9（非字符串 typeKey）裁定**：函数签名 `type_key: Option<&str>`；`typeKey` 为 falsy（`null/''`）不做覆盖查找（与 §5.3 第 2 步一致：`''` 是 falsy → 不查覆盖表；注意 `resolve` 中 `typeKey ? ...` 对 `''` 为假）；数字/布尔等非字符串输入由 adapter `String()` 转换后进入 Rust API（等价 `hasOwnProperty(bt, 5)` → `'5'`）；JS 命中后返回原 number 的 quirk 标 js-only 并在 `divergence.json` 登记。fixture 覆盖 7 个 sellPointType id + 未知字符串 + `''` + null/缺省。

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

## 7. `SellConfirmDebouncer.js`（M1 已定，richer-core）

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

- 构造**无任何校验**（JS L87-95 直接赋值；见 §3 通则例外）：`debounceMs` 可缺省/`undefined`/`NaN`/非数；`minTicks` 默认 `0`；`maxWaitMs` 默认 `120000`；`mode` 默认 `'real'`（仅 `mode === 'virtual'` 走 virtual，其余一律 real）。
- `debounceMs` **无缺省（JS 为 undefined）——Q11 裁定：以 JS 实际构造行为为准**。精确行为（已用 JS 探针确认）：
  - `undefined <= 0` 为 `false`（NaN 比较同理）→ 不触发即时 fire 分支，进入正常 pending 建 entry；
  - entry 固化 `debounceMs = undefined`；
  - `_tryFire`：`elapsed = now - startTs`，`timeOk = elapsed >= undefined` → `false`（永假）→ **时间门永远不通过**；
  - `armed = minTicks > 0`：若 `minTicks=0`（默认）则 `!armed` 为真但 `timeOk` 恒假 → virtual `advance` 永不 fire（pending 永留存）；若 `minTicks>0` 且 `maxWaitMs>0`（默认 120000），`advance` force 条件只依赖 `nowTs-startTs >= maxWaitMs` → 到上限可 **强制 fire**（forced:true）；real 模式 `maxTimer` 同理到点 `_fire(..., true)`；
  - real：`setTimeout(fn, undefined)` 在 JS 中被规范/Node 视为 **0ms**（异步下一轮触发，非同步）→ debounceTimer 很快到点，但回调 `_tryFire(now,false)` 因 `timeOk=false` 不 fire（证据不足转等待）；maxTimer（若有）照旧强制。
  - **Rust 契约**：构造签名 `debounce_ms: Option<f64>`（`None` = JS `undefined`；`Some(0.0)` = `sellDebouncerCtorParams` 的 0）并按上述逐条复刻（时间比较用 JS `>=` 语义：`Option<f64>` 的 None 永远 timeOk=false；`Some(NaN)` 同样 false；real 的 `set_timeout` delay=None 归一 0 见 §3.5）。不得把 `None` 静默当 0。
- `pending: Map<tokenAddress, Entry>`；`stats = { fired: 0, suppressed: 0, forceFired: 0, deduped: 0 }`。
- 状态复位：`clear`/`clearAll` 清 pending 与 timer，**不改 stats 四计数**；`_fire` 后 pending 删除、stats.fired++（force 时 forceFired++）；`debounceMs<=0` 即时路径 stats.fired++ 但不建 pending。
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
7. **若已 pending**（首真起算，后续 touch 不重置、不修改已固化的三键/`typeKey`/`startTs`/**`existing.tick`**）：
   - 若 `key != null && existing.seenKeys.has(key)` → `stats.deduped++`；`return`（**不增 suppressed、不计证据、不触发 fire 检查**）。
   - `stats.suppressed++`
   - 若 `tick != null`：
     - `existing.ticksSeen++`
     - **`existing.tick` 不被后续 touch 更新**（JS L128-141 只改 `ticksSeen`/`seenKeys`，fire 回调恒带**首真 tick**对象）——后续更「新」的 tick 也不替换。
     - 若 `key != null && existing.seenKeys.size <= existing.minTicks` → `seenKeys.add(key)`（**封顶 ≤ minTicks+1**：初始 arm 键占 1；在 size 为 `minTicks+1` 后不再加。注意 `minTicks=0` 时初始有键 size=1 > 0，永不再加；初始无键 size=0 <= 0 可加一次达到 1。封顶后重复 key 不再被拦截，但 `ticksOk` 已单调为真，零行为差异——文档化）。
   - 若 `this._mode === 'real'` → `this._tryFire(tokenAddress, existing, Date.now(), false)`（双门即时检查；时间未到等 debounce timer；证据凑齐且时间到则即时 fire）。
   - 若 `tick == null`：不增 `ticksSeen`、不改 `tick`/`seenKeys`；virtual 下不 fire（无 advance）；real 下仍执行 `_tryFire(now,false)`（可能 fire，若时间到且 `!armed || ticksSeen>=minTicks`）。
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

- **Rust 实现（Lead 裁定 Q10）**：**单一 `SellConfirmDebouncer` 纯状态机**（不读时钟、不建 timer），提供：
  - `touch(token, tick, leg_opts, now_ms: Option<TimeMs>)`：virtual 用 `tick.timestamp`（`touch` 不传 now）；real 用 `now_ms`（M5 传 `Clock::now_ms()`）。或按模式拆 `touch_virtual`/`touch_real`——语义与方法清单见 §7.4；返回 `TouchOutcome`（`Fired { fire_ts, info, tick }` 即时 fire 时携带，或 `Pending`/`Noop`）。
  - `advance(now_ms: TimeMs)`（virtual；real no-op）。
  - `on_debounce_timer(token, now_ms) -> Option<FireEvent>`（real：`_tryFire(token, stored_entry, now, false)` 的等价入口；entry 已不在 pending → no-op）。**注意**：JS 闭包捕获 `entry` 引用，即使 pending 被替换/删除后 timer 仍会调 `_tryFire(tokenAddress, entry, ...)` → `_fire` 会 `pending.delete(token)` 并 fire 该旧 entry！M1 driver 必须把「timer 注册时的 entry 快照/epoch」随 handle 传给 `on_*_timer`（或保存 `entry` 在 timer 捕获中），**不得**只按 token 查当前 pending——以逐位复刻 JS 捕获语义（正常流程下 pending 同 epoch；fixture 加「clear 后旧 timer 不会触发」由 `clear_timeout` 保证 + 「重入替换」用例）。`on_max_timer(token, now_ms)` → `_fire(token, captured_entry, now, true)`（直接 force，不过双门）。
  - `clear(token)` / `clear_all()` / `size()` / `stats()`；`clear`/`clearAll` 需返回被清 timer handles（或调用注入的 `TimerScheduler::clear_timeout`）——纯状态机可把 handle 一并保存在 entry 中，由 driver 在调用 clear 后读回/清。
  - **real driver（M2/M5，非 M1 实现）**：按 §3.5 `TimerScheduler`：首真 touch 时注册 Debounce timer（delay=`debounceMs`，None→0）与（`armed && maxWaitMs>0` 时）MaxWait timer；已 pending 的 touch 不重注册 timer（JS L136-141 只做 `_tryFire(now,false)`）；`_fire` 内先 clear 两个 handle 再删 pending 再 onFire；real 的 `_fire`/`_tryFire` 时刻 = 回调执行时 `Clock::now_ms()`（FakeScheduler 的 `fired_at`）。
  - **常量/阈值/边界/错误/复位汇总**：默认 `minTicks=0`、`maxWaitMs=120000`、`mode='real'`；`armed = minTicks > 0`；force 仅 `armed && maxWaitMs > 0` 且 `nowTs-startTs >= maxWaitMs`（含端，virtual）或 maxTimer 到期（real，不受证据/时间门）；双门 `elapsed >= debounceMs` 与 `!armed || ticksSeen >= minTicks`（均含端）；`debounceMs<=0` 即时 fire 走 3 参 `onFire(token, tick, mode==='virtual' ? tick.timestamp : now)`（**virtual tick=null 读 `tick.timestamp` 抛 TypeError——按 JS 原样，不兜底**）且 stats.fired++、无 pending、无 info；`seenKeys` 上界 `minTicks+1`；`typeKey` 经 `String()`（`''` 保留、null/undefined→null）；`_fire` 中若 `onFire` 抛错异常向上传播且状态已清；`clear`/`clearAll` 不清 stats；invalid `mode` 非 `'virtual'` 一律走 real。
  - 两个 debouncer（SellConfirm / Tick）共享同一 `Clock`/`TimerScheduler` 契约与 FakeScheduler 协议（§3.5），fixture 的 real 用例由 JS 侧 fake Date.now/setTimeout harness 录制确定性 transcript（禁止真实 sleep）。

### 7.7 与引擎/回测差异（消费侧）

- 两引擎构造均通过 `sellDebouncerCtorParams('real'|'virtual', (token,tick,fireTs,info)=>this._onSellDebounceFire(...))`，构造参数只是占位 `0/0/120000`；每次 touch 必带腿级三键（`resolveSellLegDebounce(strategy, pointTypeId)` 产物，含 `typeKey` 若覆盖命中）。
- 回测 `advance(tickTs)` 用**整秒 tickTs**（不受块时钟影响；B4 断言卖确认窗恒按整秒推进，收尾 `advance(lastTickTs + _maxSellDebounceMs + 1)`）。
- 回测 fire 后 `_onSellDebounceFire` 在 `_inflightEvals` 中异步重评，`fireTs` 虚拟时刻用于留痕 `waitMs`；实时用 `Date.now()`。
- 实时停流（无 tick 到达）的确认窗靠 `maxTimer` 强制 fire 后引擎重评（可能因陈旧因子盲卖——T270 已由主包上限改 60s 缓解，机制保留）；回测停流票靠 `advance` 时钟（由其他 token tick 或收尾推进）触发。

---

## 8. `TickDebouncer.js`（M1 已定，richer-core）

（常量/阈值/边界/错误/复位汇总：默认 `mode='real'`、`debounceMs`/`maxWaitMs` 无缺省（undefined）；构造无校验无 throw；`debounceMs<=0` → 即时 fire（stats.fired++，3 参 onFire，virtual `touchTs===undefined ? tick.timestamp : touchTs`，real `now_ms`）；`maxWaitMs>0` 才启用 maxWait；到期全闭区间；`fireTs=min(lastTouch+debounceMs, burstStart+maxWaitMs || Infinity)`；virtual tick=null 抛 TypeError、real tick=null 透传；`clear`/`clearAll` 不 fire 不重置 stats；`onFire` 抛错传播且状态已删。）

### 8.1 范围与导出

- 文件：`src/trading-engine/core/TickDebouncer.js`
- 导出：`TickDebouncer`（class）
- 测试锚：`_test_tick_debouncer.cjs`（A~F，T208 到期即结算 + 尾 drain）、`_test_backtest_block_clock.cjs` B 段/C9/C9b（块时钟配合、touchTs 第三参、real 无视 touchTs）。
- 事故反证：T208（2026-11-22，0x76b0 中文房间）：旧 `advance(nowTs)` 把推进时刻当 `fireTs`，静默 10s 使 FA asOf/信号 created_at/FP 锚窗漂移 10s、FP40 一票翻转；修后 `fireTs=到期时刻`。
- 与 SellConfirmDebouncer 语义相反：**burst 内每 tick 重置**（尾随去抖），卖确认窗不重置；买评估「slot 级」。

### 8.2 构造与状态

`new TickDebouncer({ debounceMs, maxWaitMs, mode = 'real', onFire })`

- `debounceMs`、`maxWaitMs` 无缺省（JS 为 undefined；引擎总传数值，单测/独立构造可传任意值）；`mode` 默认 `'real'`（仅 `=== 'virtual'` 走 virtual）。
- **构造无校验**（JS L23-30 直接赋值；见 §3 通则例外）：`debounceMs=undefined` 时 `undefined <= 0` 为 false → 进入 pending；virtual `advance` 的 `silent >= undefined` / `sinceBurst >= undefined` 均 false、`dueSilent = lastTouch + undefined = NaN`；real `set_timeout(undefined)` 归一 0（§3.5）但回调仍按 timer 语义走;`maxWaitMs=0`/负数/NaN/`undefined`（缺省）关闭 maxWait（`maxWaitMs > 0` 恒 false）；`debounceMs` 为 NaN 同理不即时 fire、永不到期。Rust 用 `Option<f64>` 保留缺失语义（`None` 按 JS undefined 精确复刻，不得静默当 0；`Some(0.0)` 才是即时 fire）。
- `pending: Map<tokenAddress, Entry>`；`stats = { fired: 0, suppressed: 0 }`（`clear`/`clearAll` 不清 stats）。
- Entry：virtual `{burstStart, lastTouch, tick}`；real `{burstStart, tick, timer, maxTimer}`（`maxTimer` 初始 null/None）。
- `get size()`。
- **不变量/常量**：burst 内每 tick 重置 `lastTouch` 与 `tick`（`burstStart` 不复位）；`suppressed++` 仅已有 entry 时；`fired++` 仅真正 fire 时（含 debounce<=0 即时）；到期判定全闭区间 `>=`；`fireTs = min(lastTouch+debounceMs, maxWaitMs>0 ? burstStart+maxWaitMs : Infinity)`；`advance` 按 `[...pending]` 快照遍历（Map 插入序）；`clear`/`clearAll` 只清 timer/pending 不 fire。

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
- 尾 drain（**已核对 JS 单测 `_test_tick_debouncer.cjs` L114-115**）：回放收尾调用 `advance(lastTickTs + 10 * 60 * 1000)` = `advance(60000 + 600000)` = `advance(660000)`；也按真实到期时刻 fire（F1：lastTickTs=60000、debounce 200 → fireTs=**60200**，**不是推进时刻 660000**，也不是 620000/600000）。Q12 裁定：尾 drain 常量（`10*60*1000`）由 M2 spec 锁定并进 M2 任务卡与 fixture；本 spec 只锁 debouncer「到期即结算」语义（上述调用序列作为 fixture `td_tail_drain_F` 输入）。
- 边界补充（均入 fixture）：
  - `touchTs=null`（virtual）：`ts = null`（**`=== undefined` 才回退，null 不回退**）；`burstStart=null, lastTouch=null`；`advance(nowTs)` 时 `nowTs - null` 按 JS 数值为 `nowTs` → `dueSilent = null + debounceMs = debounceMs` → fireTs=debounceMs（例 debounce 200、advance(1e9) → fireTs=200）。
  - `touchTs=0`：合法不回退，作为 0 时刻参与。
  - `touchTs` 为小数：原样参与 f64 运算。
  - `debounceMs<=0` 且 virtual `touchTs=null`：即时 fireTs=`null`（`touchTs === undefined ? tick.timestamp : touchTs` 返回 null，不做数值化）；`onFire` 第三参可为 null。
  - virtual 模式 `tick=null`：`tick.timestamp` 读取抛 TypeError（`debounceMs<=0` 分支与正常 `ts` 计算分支都会读）——按 JS 原样（不兜底）；real 模式 `tick=null` 合法（透传给 onFire）。
  - `maxWaitMs=0`/负/NaN：`maxWaitMs > 0` false → 无 maxWait 门/无 maxTimer；`dueBurst = Infinity`。
  - `advance` 遍历时 `onFire` 内重入 `touch` 同 token：`pending.delete` 已先做，新 entry 进入 Map；`[...pending]` 快照不含新 entry（本趟不处理），且若新 token 插入 Map，下一趟按 Map 插入序在末尾。
  - 多 token 到期顺序：`[...pending]` 快照按 Map 插入序（非到期先后）。
  - `clear`/`clearAll` 后 stats 保持原值，旧 timer 已清。
- 例：A 段 touch 25000 → advance 25100 未到期 → advance 35000 fireTs=25200（不是 35000），tick=25000。
- C 段：touch 0,300,600,900（debounce 200, maxWait 1000）；advance 1200：silent=300>=200 且 sinceBurst=1200>=1000；dueSilent=1100，dueBurst=1000 → fireTs=1000。
- 持续 touch 0,990（debounce 500, maxWait 1000）；advance 1001：silent=11<500，sinceBurst=1001>=1000 → 到期；dueSilent=1490，dueBurst=1000 → fireTs=1000。

### 8.5 `clear` / `clearAll`

- `clear(token)`：无 entry return；清 timer（real）/无 timer（virtual 字段 undefined，`clearTimeout(undefined)` 无害）；delete；不改 stats、不 fire。
- `clearAll()`：遍历清 timer；`pending.clear()`；stats 保留。
- `get size()`。

### 8.6 边界与反证

- `debounceMs=0`（或负）：touch 即 fire；virtual **`fireTs = touchTs === undefined ? tick.timestamp : touchTs`**（**JS 严格 `=== undefined` 判定：`touchTs=null` 不回退而是原样 null，`touchTs=0` 不回退；旧文 `touchTs ?? tick.timestamp` 写法错误已改**）；E1：tick 77000、无 touchTs → 77000；real `Date.now()`。
- virtual `touchTs`（T308）：同一块多 tick 共享 `vt`，`touch` 用 vt 记 lastTouch/burstStart；未到片/到期由主循环在每 tick 前 `advance(tickNow)` 以同一 vt 推进；B2 断言 200ms 去抖下块 1000 的 3 笔合并成一次（fireTs=S+200），下一块 1001（vt S+450）在 650ms 到期。B1 时钟关（整秒）同秒两块合并。
- 600ms 去抖 > 450ms 块间隔：跨块合并；B3 `advance` 在 S+1000 时：lastTouch=450（块 1001 vt），burstStart=0（块 1000 vt），silent=550<600 但 sinceBurst=1000>=maxWait 1000 → fireTs=min(450+600=1050, 0+1000=1000)=1000（断言 S+1000）。
- `maxWaitMs > 0 && !entry.maxTimer`：real 首 touch 设 maxTimer；后续 touch 清 debounceTimer 重设但不改 maxTimer；maxTimer 可能与新 debounceTimer 竞赛，先到者 fire 并清另一个；`fire` 闭包查 pending，若已 fire/clear 则 no-op。
- 异常：`onFire` 抛错传播（状态已删）；`clear` 后旧 timer 已清。
- Rust（Q10）：**单一 `TickDebouncer` 纯状态机** + M5 real driver（§3.5 同一 `Clock`/`TimerScheduler`）：`touch_virtual(token, tick, touch_ts: Option<TimeMs>)`、`touch_real(token, tick, now_ms)`、`advance(now_ms)`、`on_debounce_timer(token, captured_entry_epoch, now_ms)`、`on_max_timer(token, captured_entry_epoch, now_ms)`、`clear(token)`、`clear_all()`、`size()`、`stats()`。real fire 闭包捕获「注册时 entry」并按 `pending.get(token)` 存在性检查：JS `fire` 闭包内 `const e = this.pending.get(tokenAddress); if (!e) return;`——**它读的是当前 `pending.get(token)` 而非闭包旧 entry**（与 SellConfirm 的闭包捕获 entry 不同！），故 Tick real driver 的 timer 到期只需查 `pending.get(token)`：不存在→no-op；存在→清 `e.timer`/`e.maxTimer`、`pending.delete`、`stats.fired++`、`onFire(token, e.tick, now_ms)`（**取最新 `e.tick`**）。`maxTimer` 仅首 touch 创建（`max_wait_ms > 0 && !entry.max_timer`），后续 touch 只重置 debounce timer；`burstStart` 首 touch 时取 `now_ms` 后不复位；`touchTs` 在 real 被忽略（`unreachable` 不透传）。`debounceMs<=0` real 直接 `now_ms` fire（不建 pending/timer）；virtual 走 `touchTs === undefined ? tick.timestamp : touchTs`。

---

## 9. `BuySignalThrottle.js`（M1 已定，richer-core）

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
   - 撤回首次发射：`prevFireAt = -Infinity` 被恢复回 `lastFireAt`（**`delete` 不是设 undefined**；但 `prevFireAt === undefined` 判定撤过与否 → 撤回首次后锚回 −∞、`prevFireAt` 键消失 → 下一次 admit 立即可发且 `prevFireAt` 再记 `-Infinity`）；`prevFireTicks` 同理。
   - **既有 oracle（`test/_test_entry_premise.cjs` L786-812 J1/J2/J2b，已实测通过）**：
     - **J1**：`admit(ADDR,1000)` 放行 fireCount=1 → `unanchor(ADDR,1000)===true` → `admit(ADDR,1500)` 放行 fireCount=2（早买后 0.5s 确认腿可发）→ `admit(ADDR,2000).ok===false`（确认腿自身冷却）→ `unanchor(ADDR,1000)===false`（第二次撤回失败）；次数帽场景：cap=2，admit(0) 撤锚 → admit(1) 放行 fireCount=2 → admit(99999).ok===false（帽不回退）。
     - **J2**：不撤回时 `admit(1000)` → `admit(1600)` 返回 `{ok:false}` 且 reason 匹配 `/冷却中/`；撤回后同序列 `admit(1600).ok===true`。
     - **J2b**：未知票 `unanchor('0xnone',1000)===false`；`admit(ADDR,1000)` 后 `unanchor(ADDR,999)===false`（早于锚）、`unanchor(ADDR,3001)===false`（距锚>2000ms）、`unanchor(ADDR,NaN)===false`、`unanchor(ADDR,undefined)===false` 且锚不动（`admit(ADDR,2500).ok===false`、`admit(ADDR,4000).ok===true` 满 3 秒放行）。
   - **Q7 裁定（Lead）**：内部锚表示自由——Rust 用 `last_fire_at: Option<f64>`（`None` ≡ JS `-Infinity`；`states` Map 无条目 ≡ 从未发射/被 clear）与 `prev_fire_at: Option<Option<f64>>`（`None` ≡ `prevFireAt === undefined`（键缺失/已撤）；`Some(None)` ≡ JS `prevFireAt = -Infinity`；`Some(Some(x))` ≡ x），`last_fire_ticks` 同构；**对外只要求 `admit` 返回值、`unanchor` bool、getters 与三观测计数逐位一致，不要求序列化内部状态**；若要输出内部态，`-Infinity` 用 `{"$jsNumber":"-Infinity"}` 编码（fixture 可读但不强制）。

### 9.5 `clear()`

- `_states.clear()`；**观测计数清零？否**——JS 只清 Map，`cooldownDropped/tickDropped/capDropped` 保留（引擎 stop 调用，同进程接续实验不继承 token 计数；fixture 必须断言计数保留）。

### 9.6 与引擎/回测差异（消费侧，M2/M5）

- 挂点：live = 作弊拉黑短路后、`latestPrice` 前；backtest = 叙事否决短路后、`latestPrice` 前；返回 `ok:false` → 静默 return（不落信号行、不记 `markBuyFire`、不烧门层/触发/次数码）；`metrics.buySignalThrottled++`。OBSERVE/手工买不走本层。
- 时钟：live `Date.now()`；backtest `nowTs`（fireTs 虚拟时钟，禁 Date.now 实参；TDZ 防线 nowTs 定义先于挂点）。
- 输入 `tickCount = factorResults.tradeCount`（FA 全量链上交易计数）。
- 配置：`fourmemeWs`/`flapWs`（`_mergedWsConfig`）键 `buySignalCooldownMs`、`buySignalMaxPerToken`、`buySignalCooldownTicks`；default.json 三 ws 段有 `buySignalMaxPerToken`（实验级）；引擎 stop 调 `clear()`。
- 与腿级冷却/`maxExecutions` 分层：腿级（成交口径，StrategyEngine）→ 引擎 signalDebounce（tick 合并）→ 本类（信号发射口径，token 级跨腿共享，被拦不落行）。
- Rust：`State::anchor: Option<f64>`（None = JS `-Infinity`）；`prev_anchor: Option<Option<f64>>`（None = JS `prevFireAt === undefined`，Some(None) = JS `prevFireAt = -Infinity`）；`unanchor` 判定与恢复按上述精确映射（Q7 已裁定：内部表示自由，行为与返回/fireCount/锚恢复逐位一致即可）。返回 reason 字符串按 JS 模板逐字；数字格式化用整数 ms/ticks（`Math.round` 后为整数）。
- **常量/阈值/边界/错误/复位汇总（§9 完整核对）**：
  - 常量：默认 `cooldownMs=3000`、`maxPerToken=5`、`cooldownTicks=0`；`unanchor` 窗口 `2000ms`（含端）；冷却/帽/ticks 关闭条件 `<=0`（`>0` 才启用）；首次锚 `-Infinity`。
  - 参数归一：`Number.isFinite(v) ? max(0, floor(v)) : 缺省`；`0.9→0`、`-1→0`、`'3000'`/`null`/`NaN`/`Infinity`/`undefined`→缺省；小数向下取整；`cap` 判定先于冷却先于 ticks 先于记账。
  - 边界：冷却 `now-lastFireAt === cooldownMs` 放行（`<` 才拦）；tick 恰 `+cooldownTicks` 放行；`tickCount` 缺失/NaN/±Infinity 跳过 tick 门且不记 `tickDropped`；被拦不建 state、不记账、不续窗；`clear` 清 Map 保留三观测计数与（fireCount 随 state 清）；`unanchor` `diff=2000` 可撤、`diff=2001` 拒、`emission<lastFireAt` 拒、非 number/非有限拒、`prev` 缺失拒。
  - 错误：`admit`/`unanchor` 不抛错（任意输入返回对象/false）；reason 三条模板逐字（`Math.max(0, Math.round(diff))` 后转串，非有限 tickCount 不进 reason）。
  - 状态复位：`clear()` 清 `_states`；观测计数 `cooldownDropped/tickDropped/capDropped` 保留（fixture 断言）；进程重启归零。

---

## 10. `FpRetryTracker.js`（M1 已定，richer-core）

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
- `p.attempts.push({ n: p.attempts.length + 1, verdict: pass ? 'pass' : 'reject', reason: reason || null, at: nowMs })`（`reason || null`：空串/`0`/`false`/`undefined`/`null`/`NaN` → null；truthy 原样保留——**Q8 裁定：保留 JS `reason || null` 原行为**；Rust 输入 `serde_json::Value`，字符串原样、其它 truthy 值原样保留（fixture 锁 quirk），falsy→None）。
- `p.lastEvalAt = nowMs`。
- **`if (pass)` truthy 判定**（**不是 `pass === true`**——旧标题/措辞自相矛盾已修；代码 `if (pass)` 与 `verdict: pass ? 'pass' : 'reject'` 同用 truthy）：任何 truthy（含非布尔 1、非空字符串）走 pass 分支：`_pendings.delete(token)`；返回 `{ pass: true, exhausted: false, remaining: 0, attempts: p.attempts.slice() }`（返回 `pass:true` 固定布尔）。**fixture 纳入非布尔 truthy（1/'x'）锁 quirk**。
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
- **Q8 裁定（Lead）**：在 tracker 入口**保留 JS `Number(budget)` 强转与 `reason || null` 原行为**（成本低且 fixture 可锁）；typed adapter 可作为上层约束（`normalizeSignalGate` 已规范整数 0..10、引擎传字符串 reason）。Rust 实现：`budget` 形参用 `serde_json::Value`（或 `JsValue`）走 `js_number_parse`（`'2'→2`、`true→1`、`null→0`、`''→0`、`1.5→1.5`、`Infinity` 非整数→no-op、`undefined`/对象→NaN→no-op）；`reason` 用 `serde_json::Value` 保留原值，falsy→null；配置域为字符串时 `Option<String>` 亦不改变输出。
- **常量/阈值/边界/错误/复位汇总**：
  - 默认 `spacingMs=200`、`horizonMs=30000`；构造无校验（`{spacingMs:2000}` 等任意值直接存；缺省对象/缺失键用默认）。
  - 边界：`nowMs-registeredAt > horizonMs` 严格大于 expired（恰 `30000` 不 expired、`30001` expired）；expired 优先于 eval；`nowMs-lastEvalAt >= spacingMs` 闭区间 eval；`tickCheck` 纯读不改字段；`register` 任一门不过（`!Number.isInteger(n) || n<=0 || signalId==null`）→ no-op 不覆盖旧 pending；`signalId` 0/''/false 合法；同 token 有效 register 覆盖旧 pending；attempts `n` 从 1 连续递增、返回浅拷贝数组；`recordResult` 无 pending → null；`noteSkip` 只 +1 `skips`。
  - 错误：本类方法不抛错；非法输入返回 null/no-op（构造无 throw）。
  - 状态复位：`clear(token)` 删单条；`clearAll()` 清全部；均不重置其它 pending；pending 耗尽/pass 后自动 delete；`skips` 只存于 pending 生命周期。
- Rust：`attempts` 元素 `{n, verdict, reason, at}`（键序 n/verdict/reason/at）；`reason: Option<serde_json::Value>`（falsy→None，输出 JSON 为 null）；`Pending` 内部字段 `leg_id/signal_id/budget/remaining/attempts/registered_at/last_eval_at/strategy_name/skips` 全量保留；`pendingOf` 返回内部引用/快照（fixture 只读字段，不要求指针同一性）。

---

## 11. `platforms.js`（M1 已定，richer-core）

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
- 常量/边界/错误/复位：`DUAL_PLATFORM = 'both'`（唯一常量）；无状态、无构造、无 throw（任意输入不抛）；每次调用返回**新数组**（修改返回值不影响下次结果；`resolve_platforms` 每次新建 `Vec`）；`'both'` 恒 `['fourmeme','flap']` 不含 gang；空串/空白/数字/布尔/对象/数组/NaN/null/undefined → fourmeme；状态复位无（无状态）。
- 测试锚（**修正**）：`_test_gang_architecture.cjs` A 段（在文件开头，3 条断言；⚠全文件本机 >120s 挂起，待定位）；`_test_backtest_case_channel.cjs` E4 是引擎源码锁（`this._platforms = this._casePlatforms || resolvePlatforms(this._platform)`），不是函数语义单测；**`_test_platform_router_gate.cjs` 不覆盖 `platforms.js`**（它锁 ConditionEvaluator 的平台分门，归 richer-strategy）。因此 platforms 语义以本 spec §13.8 fixture + Rust 单测 `resolve_platforms_table` 为主锚。
- 消费侧（M2/M5）：`_platforms()` → `resolvePlatforms(experiment.config.platform)`；`_createCollectors`、`_handleNewToken(info, platform)` 分派、BacktestEngine ticks 查询平台集合（ticks 查询仍按单值 `.eq` 循环，不是 `.in`）；Case 集合通道 `casePlatforms` 优先。
- 浏览器/Web 侧 `ExperimentHourlyStatsService` 本地复刻同语义但**不引本模块**（M6 需独立实现同表）。
- Rust：`pub const DUAL_PLATFORM: &str = "both"; pub fn resolve_platforms(platform: Option<&str>) -> Vec<&'static str>;`（非字符串输入 JSON 层面归其它→fourmeme）；若提供 `Value` adapter，非字符串 → `['fourmeme']`。

---

## 12. 归属 M2/M3/M4/M5 模块清单（只列清单，不展开 spec）

> 按任务要求：以下模块仅登记归属与依赖，正式 spec 由对应里程碑的 archaeologist 产出；数组/常量的语义细节不得凭本表实现。

### 12.1 M1 跨依赖处理（FA 实际 require 的 M3/未列纯模块——**待 Lead 裁定归属（另一任务正在产出裁定文档）**）

M1-T4 实现 `FourMemeFactorAggregator.js`（`richer-fa`）时**顶层/懒加载**直接依赖下列纯模块（已 grep 核实 `src/services/FourMemeFactorAggregator.js` L80-103、L11980）。本 spec **不展开其实现**，仅清单登记；**它们的 crate 归属/里程碑（提前并入 M1 还是允许 M1 跨依赖 M3 crate）由 Lead 另一任务裁定**，裁定落入本表与 ledger 后 dev 按裁定接线，不得各自另写副本：

| 模块 | FA require 位置/用途 | 当前临时归属 |
|---|---|---|
| `src/trading-engine/TrendDetector.js` | L80 趋势因子 | 未列（零依赖纯，建议 M1 FA 伴随） |
| `src/trading-engine/HolderTrendDetector.js` | L81 holderTrend 族 | 未列（零依赖纯，建议 M1 FA 伴随） |
| `src/trading-engine/pre-check/aggregator-routers.js` | L84 `AGGREGATOR_ROUTER_ADDRS`/`GMGN_ROUTER_ADDR` | 未列（零依赖常量） |
| `src/market-analysis/act-stage.js` | 经 `cheat-grade`（L316）/FP 共用 | 未列（零依赖纯） |
| `src/market-analysis/cheat-grade.js` | L86 `CHEAT_LEVEL_SCORES` | M3（richer-analysis） |
| `src/market-analysis/cheat-result-mapper.js` | 经 `cheat-grade` L315 | 未列（纯） |
| `src/market-analysis/launch-price.js` | L87 `resolveLaunchPriceBnb`/`floorLaunchPriceBnb`/`fitFlapP0Bnb` | 未列（零依赖纯） |
| `src/market-analysis/market-maker-types.js` | 经 `sell-point-type-router`/`mm-shape-monitor`/策略条件串 | 未列（零依赖纯 + 条件串生成器；**Q2/M1-T1 语料共用**） |
| `src/trading-engine/core/burst-cooldown-exit.js` | L88 `BURST_COOLDOWN_DEFAULTS`/`BURST_CREW_RING_MAX`/`buildBurstCooldownView` | M3（richer-analysis） |
| `src/market-analysis/buy-point-snapshot.js` | L92 `detectSwings`（仅用此函数） | 未列（依赖 cheat-snapshot/launch-price） |
| `src/market-analysis/cheat-snapshot.js` | 经 `buy-point-snapshot` L28 | 未列（依赖 aggregator-routers/launch-price/stall-restart） |
| `src/market-analysis/sell-point-type-router.js` | L95 `SELL_CAP_LINES` | 未列（M3；依赖 ConditionEvaluator/market-maker-types） |
| `src/market-analysis/mm-shape-monitor.js` | L98 `isMmShapeAliveLoose/Strict` | 未列（仅依赖 market-maker-types） |
| `src/market-analysis/entry-small-sell-bundle-exit.js` | L103 `ENTRY_SMALL_SELL_BUNDLE`/`..._LOOSE05` | 未列（零依赖纯） |
| `src/market-analysis/holder-concentration-factor.js` | L11980 lazy `judgeHolderConcentration` | 未列（零依赖纯） |
| `src/market-analysis/profit-lock-exit.js` | 经 `stall-sell-leg`/`sell-gate-layer` | 未列（纯常量/签名） |
| `src/trading-engine/core/FactorBuilder.js` | L892 lazy require FA（反向） | **非纯** → Q3 裁定随 `richer-fa`（M1-T4/M2），不归 core |

> 注解：另有 `stall-restart.js`（`SR_HOLDER_DUST_BNB`，经 cheat-snapshot）与 `stall-sell-leg.js`（MB1 `STALL_SIGNATURE_FACTOR` 等）在传递链上；转依赖闭包由 Lead 裁定文档盘点。**M1 交付范围现在只包含 §1.1 的 8 个模块；上述清单不阻塞 T3 自身实现，但会阻塞 M1-T4 的落地/对拍，必须在 T4 开工前由 Lead 裁定写入 ledger。**

### 12.2 其它里程碑模块（只登记归属）

- **M3 → richer-analysis**
  - `gate-layer.js`（买侧统一门层 GL2；静态依赖 `market-analysis/cheat-grade.js`、`buy-point-result-mapper.js` 常量；**L395 lazy require `market-analysis/tpa-gate.js`**（tpa-gate 再依赖 tpa-conviction / wallet-profile-builder / wallet-scorer / dbManager）；`GATE_CHAIN=['fp','tpa','af','cheat','bp']`、`GATE_LAYER_VERSION='GL2'`、`DEFAULT_BP_PASS_LEVELS=['good','neutral']`、`AF_REJECT_PATHS`、`AF_SKIP_CHEAT_PATHS`；策略 policy 8 个未入 `GATE_ARM_CODES` 的引用名核对属 M3）
  - `sell-gate-layer.js`（卖侧门层 SG：7 门 + `SELL_GATE_CHAIN`；与 `factor-sell-filter` 对拍基线锁；**require 8 个模块**：`factor-sell-filter`、`stall-sell-leg`、`sell-point-type-router`、`market-maker-types`、`profit-lock-exit`、`dip-bounce-exit`、`entry-small-sell-bundle-exit`、`mm-shape-monitor`）
  - `factor-sell-filter.js`（旧门链基线 + `normalizeFactorSellFilterConfig` + `judgeFactorSellFilter`；配置缺省 50/10/180/0.4 + smart 180/0.4 + machine 0.2/0 + recovery 80/40/0；**依赖 `stall-sell-leg`（`STALL_SIGNATURE_FACTOR`）与 `market-maker-types`（`isMarketMakerBuyType`）**，M3 拓扑须先排两者）
  - `stall-sell-leg.js`（`STALL_BASE_SEC=55`、`STALL_ALMOST_SEC=90`、`STALL_ALMOST_LAUNCH_PCT=10`、稀疏盘两段式常量、`DEFAULT_STALLED_SCAN_AFTER_SEC=45`、多个 builder 与 `stallTriggerContext`/`isStallSellLeg`/`classifyExitKind`；跨引 `market-analysis/profit-lock-exit.js`、`market-maker-types.js`）
  - `entry-premise.js`（`PREMISE_KEYS`、`PREMISE_OPTIONAL_KEYS`、`PREMISE_FAIL_FACTOR='entryPremiseFailed'`、`PREMISE_MAX_TIMEOUT_SEC=60`、`normalizePremise/assertRegistryPremisesValid/resolvePremise*/premiseOverdue/premiseLegYields`；依赖 `strategies/ConditionEvaluator`；**Q2 已定：crate=richer-strategy，里程碑 M3；不得归 richer-core**）
  - `burst-cooldown-exit.js`（`BURST_COOLDOWN_DEFAULTS` 15s/0.1B/8s/30s/0.05B、`BURST_CREW_LOOKBACK_MS=60000`、`BURST_CREW_WIN_MS=5000`、ring max/grace；`locateBurstCrew/buildBurstCooldownView/evaluateBurstCooldown`）
- **M2 → richer-backtest**
  - `token-create-meta.js`（九键映射 `symbol/name/platform/createdAtSec/totalSupply/creator/graduationThresholdBnb/createTxHash/launchPriceBnb`；flap/gang 固定 totalSupply 常量——**JS L32/L35 lazy require collector 模块（`flap-ankr-ws-collector`/`gang-ankr-ws-collector`）；迁移须把常量下沉到纯常量模块/参数注入，不许核心/回测 crate 依赖 collector**；`createdAtSec = blockTime ? new Date(blockTime).getTime()/1000 : null`；`gradAmtBnb>0` 才非 null；`createTxHash=p.txHash||null`；`launchPriceBnb` 仅 number>0；**跨文件对拍**：`_test_backtest_case_channel.cjs` B7 逐字节一致、`_test_creator_reserve_retired.cjs`、`_test_dev_unwound_arm.cjs` G5、`_test_anchor_tick_chain_order.cjs`；gang 分支随停用平台保留或裁剪由 M2 spec 定）
  - `BacktestTickCache.js`、`BacktestWriteBuffer.js`、`BacktestEngine.js`、`ExperimentStatsService.js`（ledger `backtest.engine`）
- **M4 → richer-collector**
  - `external-trailing-exit.js`（`DEFAULT_DRAWDOWN_PCT=25`、**JS 依赖 `decimal.js`——迁移统一用 `richer-core::decimal` 的 precision-parameterized 实现（`DecimalSpec{20|60}`；方案 A 自研，见 external §8.4 / O-15）**、`evaluateExternalTrailingExit(state, priceBnb, {drawdownPct, nowMs})`；首笔为峰/只增不减/`drawdown.gte(threshold)` 卖；`drawdownPct` 须 `(0,100)` 有限数；价格须正有限；状态字段 `peakPriceBnb/lastPriceBnb/peakAt/lastAt/drawdownPct[/triggeredAt]` 均字符串/decimal；测试 `_test_external_trailing_exit.cjs`；仅 live 外盘接管，引擎接线 M5）
  - `external-market-watcher.js` 与 `external-market/*`（ledger `collector.external-market`）
- **M5 → richer-engine**
  - `AbstractTradingEngine.js`、`FourMemeWssTradingEngine.js`、`FlapWssTradingEngine.js`（ledger `engine.core`）
  - `TxSeenSignal.js`、`latency-trace.js`、`experiment-instance-lock.js`、`src/core/token-pool.js`
  - `external-trailing-exit` 的外盘 watcher 订阅/退出触发接线
- **不迁（Gate 0）**：`AccountHealthMonitor.js`、`GmgnEntryCheckService.js`、`GmgnPreBuyService.js`、`ObservationSignalService.js`、`TokenCorpusEnricher.js`、`IpfsCacheWriter.js`、`src/core/gmgn-api/*`（含 `risk-fields.js` 仅停用叙事引用）、`src/core/gang-api/*`、`src/core/narrative/*`；叙事因子默认值/空值投影（`narrativeRating=null`、`narrativeCategory=null` 等）由 `richer-fa`/`richer-strategy` 保留。

---

## 13. Fixture 清单（`rust/fixtures/core/*.json`）

建议目录：`rust/fixtures/core/`。每个文件 `{ "schemaVersion": 1, "file", "module", "jsModule", "baselineCommit": "093732b3", "fixtures": [ ... ] }`；每例 `{ "id", "sourceTest", "description", "op"|"steps", "input", "expected" }`。**缺失键 ≠ null**：需要缺席语义的输入以「键不出现」表达，不得写 `null` 替代。所有 `id` 同时作为 Rust 单测/对拍 case id。

### 13.0.1 特殊值编码（**与 T1 `condition-evaluator.md` §3.2 统一**）

标准 JSON 不能表达 `NaN`/`±Infinity`/`-0`/`undefined`/`Set`/`Map`/错误；fixture 统一用以下**单键对象**编码（键名以 `$js` 开头，普通业务对象不会撞键；loader 解码→构造 JS 值→执行→录制时再编码）：

| 编码 | JS 含义 | 说明 |
|---|---|---|
| `{"$jsNumber":"NaN"}` | `NaN` | 也用于数值字段输入/输出 |
| `{"$jsNumber":"Infinity"}` | `+Infinity` | |
| `{"$jsNumber":"-Infinity"}` | `-Infinity` | 含 `-Infinity` 锚（如 `BuySignalThrottle` 内部态、`dueBurst`） |
| `{"$jsNumber":"-0"}` | `-0`（`Object.is(x,-0)`；`x===0` 仍 true） | 比较器按编码串判等 |
| `{"$jsUndefined":true}` | `undefined`（键存在且值为 undefined） | **与键缺失不同**；用于 `touchTs` 第三参 `undefined`、`reason`、字段值 |
| `{"$jsSet":[...]}` | `new Set(arr)` | 数组顺序 = Set **插入序**（JS Set 迭代序）；重复元素按 Set 语义合并；`seenKeys` 快照用本编码 |
| `{"$jsMap":[[k,v],...]}` | `new Map(entries)` | 数组顺序 = Map **插入序**（`pending` 快照也单独约定结构，见 §13.0.3） |
| `{"$jsThrow":{"name":"Error","message":"<逐字>"}}` | 该位置是抛出的错误 | `name` 缺省 `"Error"`；`message` 必填逐字（可确定文案）；运行期 TypeError 若列入，也只带实测 message |
| `{"$jsRegex":...}` | （无需；本 spec 不用） | — |

**错误期望字段**：单步/单次调用抛错统一写 `expected.throw = {"name":"Error","message":"<逐字>"}`（或 `steps` transcript 中该步写 `{"throw":{"name":"Error","message":"..."}}`，loader 归一为 `$jsThrow` 编码）；只有已知确定性文案的 throw（`BlockClock` 构造、`createReplayYielder` 校验、`resolveSellLegDebounce` 非法配置、`sellDebounce` 摘要/max 非法腿）逐字比较；不得写 `messageContains` 作为规范（如需可另加 `jsOnly` 注记，但不参与逐位对拍）。

### 13.0.2 通用 case 结构与状态机 `steps` 协议

- **单次调用 case**：`{ "op": "<name>", "ctor"?: <encoded params>, "input": {...}, "expected": <encoded value | {"throw":{...}}> }`。
- **状态机 case**：`{ "ctor": <encoded ctor args>, "steps": [ {"op": "...", ...args, "capture"?: "stats"|"pending"|"size"} ], "expected": { "transcript": [...对齐 steps 每步一条...], "final": {"size"|"stats"|"pending"|省略} } }`。
  - 每步 transcript 条目：`{ "returns": <encoded> }` 或 `{ "throw": {"name","message"} }`；若该步触发了 onFire 回调，另附 `"events": [ <fire record> ... ]`（顺序=实际回调顺序）；若步带 `capture`，附 `"snapshot": <encoded stats|pending|size>`。
  - `expected.final` 为所有 steps 完成后的状态快照（有状态模块必填；字段见各节）。
  - `steps` 支持 op 集合（名字固定，Rust harness 按同名分派）：
    - **block-clock**：`{"op":"timeOf","blockNumber":<encoded?>,"blockTimeMs":<num>}`（缺 `blockNumber`=JS undefined）、`{"op":"annotate","ticks":[...]}`、`{"op":"checkCadence"}`、`{"op":"stats"}`。ctor：`{"blockIntervalMs":<encoded?>}`（构造抛错用 case 级 `expected.throw`，无 steps）。
    - **sell-debounce**：各函数同名 op：`retiredSellDebounceKeys`、`sellDebouncerCtorParams`、`sellLegDebounceByType`、`resolveSellLegDebounce`、`sellDebounceBypassTrace`、`sellDebounceFireTrace`、`summarizeSellLegDebounce`、`maxSellDebounceMs`（`op` + `input`；`resolveSellLegDebounce` 的 `input: {strategy, typeKey?}`；`sellDebounceFireTrace` 的 `input: {info, fireTs}`）。
    - **replay-yield**：ctor `{"sliceMs":<encoded?>}`；steps：`{"op":"tick","nowMs":<num>}`（返回 `{pending:false}` 或 `{"pending":true,"gapMs":...}`；pending 由 harness 持有）、`{"op":"complete","gapMs":<num>,"completionNowMs":<num>}`、`{"op":"stats"}`。一次 tick 未返回 pending 时 complete 属非法用例，fixture 不录。
    - **SellConfirmDebouncer**：ctor `{"debounceMs"?, "minTicks"?, "maxWaitMs"?, "mode"?, "onFire"?}`（`onFire` 由 harness 注入 recorder，fixture 不传函数；缺省键=JS undefined/默认）；steps：`{"op":"touch","token":<str>,"tick":<encoded tick|null>,"legOpts"?:<encoded>}`、`{"op":"advance","nowTs":<num>}`、`{"op":"clear","token":<str>}`、`{"op":"clearAll"}`、`{"op":"size"}`、`{"op":"stats"}`、`{"op":"onDebounceTimer","token":<str>,"nowMs":<num>}`、`{"op":"onMaxTimer","token":<str>,"nowMs":<num>}`（real 纯状态机事件入口）；fire record：`{"token","tick","fireTs","info"}`（debounce<=0 即时 fire 时 `info` 键**缺席**，因 JS 仅 3 参）。
    - **TickDebouncer**：ctor `{"debounceMs"?, "maxWaitMs"?, "mode"?}`；steps 同构：`touch(token, tick, touchTs?)`、`advance(nowTs)`、`clear(token)`、`clearAll()`、`size`、`stats`、`onDebounceTimer(token, nowMs)`、`onMaxTimer(token, nowMs)`；fire record `{"token","tick","fireTs"}`。
    - **BuySignalThrottle**：ctor `{"cooldownMs"?:<encoded?>,"maxPerToken"?:...,"cooldownTicks"?:...}`（位置参数按 JS `new BuySignalThrottle(cooldownMs, maxPerToken, cooldownTicks)` 归一）；steps：`admit(token, now, tickCount?)`、`unanchor(token, emissionMs)`、`clear()`、`size`、`stats`（getters `{cooldownMs,maxPerToken,cooldownTicks,size,cooldownDropped,tickDropped,capDropped}`）。
    - **FpRetryTracker**：ctor `{"spacingMs"?:<encoded?>,"horizonMs"?:...}`；steps：`register(token, payload)`、`pendingOf(token)`（返回 entry 快照或 null）、`noteSkip(token)`、`tickCheck(token, nowMs)`、`recordResult(token, pass, reason, nowMs)`、`clear(token)`、`clearAll()`、`stats`/`size`（`size` = pending 数，harness 取 `pendingOf` 全表）。
    - **platforms**：单次 op `resolvePlatforms(platform?)` / `resolvePlatformsRaw(jsonValue)`（非字符串输入用 Raw）；`DUAL_PLATFORM` 常量 case（`op:"DUAL_PLATFORM"`）。
  - **real 模式 FakeScheduler 步进**：real 用例（`scd_real_fake_timer`/`td_real_fake_timer`）由 JS 侧 harness 替换 `Date.now`（返回 FakeClock）与 `setTimeout/clearTimeout`（记录 `{handle, dueMs, seq, token, kind}` 队列，不 async 触发），按 §3.5 协议执行同一组 steps 并在需要时插 `{"op":"advanceClock","toMs":<num>}`、`{"op":"fireNextDue"}`、`{"op":"runUntilIdle","maxSteps":N}`；每步 transcript 附 `"scheduler": {"scheduled":[...],"cleared":[...],"fired":[...]}` 事件（顺序敏感）。**禁止真实 sleep**；JS 原有靠 `sleep(ms)` 的断言改由同协议确定性重放生成期望。
  - **步数护栏**：`runUntilIdle` 的 `maxSteps` 缺省 1000；超限记为 case 失败（防 onFire 自续无限循环）。

### 13.0.3 状态快照字段与排序协议

- **pending 快照**（`capture:"pending"` / `expected.final.pending`）：数组 `[ {"token": <str>, "entry": {...}}, ... ]`，**按 Map 插入序**（JS `pending` 为 `Map`，迭代序=插入序；同 token 覆盖不改变位置——JS `Map.set` 对已存在键保留原插入位；`delete` 后再 `set` 排到末尾）。Rust 若要逐位对拍须按同一插入序输出（如 `Vec` + 索引或 `IndexMap`）；若 fixture 不关心顺序，case 用 `capture:"size"` 或仅录 `stats`，不得在本 spec 之外另定排序。
- **entry 字段（按模块固定键序）**：
  - SellConfirmDebouncer：`startTs, ticksSeen, tick, seenKeys, debounceMs, minTicks, maxWaitMs, armed, typeKey`（JS 实际 entry 对象键序为 `startTs, ticksSeen, tick, debounceTimer, maxTimer, seenKeys, debounceMs, minTicks, maxWaitMs, armed, typeKey`；**dedup 只记逻辑字段**，timer handle 不入快照；`seenKeys` 用 `{"$jsSet":[...]}` 插入序；`debounceMs:undefined` 用 `{"$jsUndefined":true}`）。
  - TickDebouncer：virtual `{burstStart, lastTouch, tick}`；real `{burstStart, tick}`（timer handle 不入快照）。
  - 内部非有限值（如 `burstStart:null` 照原值 `null`；`-Infinity` 等）按 §13.0.1 编码。
- **`seenKeys` 排序**：明确**按 Set 插入序**（与 JS 一致，不排序）；实现须保持插入序（禁止用无序 `HashSet` 迭代输出；可用 `Vec` + `HashSet` 或 `IndexSet`）。若某 fixture 希望顺序无关，只断言 `size`/`ticksSeen` 而不输出 `seenKeys` 数组（不引入第二套「排序后数组」协议）。
- **事件顺序**：`events` 按 onFire 实际回调顺序；virtual `advance` 按 `[...pending]` 快照插入序；real `fireNextDue` 按 §3.5 `(dueMs, seq)` 升序、一次一枚；同刻 `debounceTimer` 先于 `maxTimer`（注册序）。
- **stats 快照**：键名/键集合与 JS 完全一致（省略规则：JS 对象本就有的键恒在，值为 0 也输出；不会出现 undefined 键）。
  - scd `{fired, suppressed, forceFired, deduped}`；td `{fired, suppressed}`；bst `{cooldownMs, maxPerToken, cooldownTicks, size, cooldownDropped, tickDropped, capDropped}` 或分步 getters；fpr `{size}`（无 stats 对象；harness 由 `pendingOf` 遍历）；block-clock `{blocks, clampUp, clampDown, reanchored, timeRegress, noBlock}`；replay-yield `{sliceMs, yields, maxGapMs}`。

### 13.0.4 比较器契约（`compare.cjs` / `compare.rs`）

- **compare 只对「编码后的标准 JSON」递归比较**：它不理解 `$js*` 编码语义——编码对象就是普通 JSON 对象；`$jsNumber`/`$jsUndefined`/`$jsSet`/`$jsMap`/`$jsThrow` 各值按**结构精确相等**比较（数组顺序敏感；对象键序无关；`-0` 与 `0` 因编码串不同而**不等**，`NaN` 与 `NaN` 编码相同而**相等**——修复原生 `numbersEqual(NaN,NaN)=false` 的问题）。
- 规则：bool/string/null/结构/数组序/错误文案/编码串逐位一致；**标准 JSON number**（非 `$jsNumber` 包装）整数精确、浮点 `abs/rel ≤ 1e-9`；缺失键与 `null` 不同。
- JS 录制器在输出落盘前必须把所有非有限数/undefined/Set/Map/Error 规范编码（不在期望 JSON 中出现裸 `null` 冒充 undefined，不出现 `Infinity` 字符串冒充 `$jsNumber`）；Rust 侧 harness 输出后同样走编码器（或 typed → Value 时把 NaN/Inf 转 `$jsNumber`）再交 compare。fixture loader 只做解码，不参与比较。

### 13.1 `rust/fixtures/core/block-clock.json`

覆盖（源：`_test_backtest_block_clock.cjs` A 段 + C 段纯逻辑）：
1. `block_clock_default_constant`：`DEFAULT_BLOCK_INTERVAL_MS == 450`。
2. `block_clock_ctor_invalid`：`blockIntervalMs` ∈ `{0, -1, 1000, 1500, null, "x"}` 构造抛错；`{250, 450, 440}` 合法；`undefined` → 450。
3. `block_clock_truth_table_A1_A5`：`(100,S)`→`S`；重复；`(101,S)`→`S+450`；`(102,S)`→`S+900`；`(103,S)`→`S+999`（clampDown=1）；`(104,S+1000)`→`S+1449`；逐步 stats。
4. `block_clock_second_boundary_A6`：`(200,S),(201,S),(202,S+1000),(203,S+1000)` → `S, S+450, S+1000, S+1450`；clampUp=1；整数秒断言。
5. `block_clock_reanchor_A7`：`(300,S),(301,S),(299,S+5000)` → `S+5000`；reanchored=1。
6. `block_clock_time_regress_A8`：`(400,S+1000),(401,S)` → `S+1000`、`S+1450`；timeRegress=1（精确值锁）；另加 `timeRegress + lastPhase=999` 变体（如先到 S+1999 回钳后块时间退回同秒）→ gap 可 < interval/0 的精确锁。
7. `block_clock_noblock_A9`：独立序列 `(null,S+123)`、`(undefined,S+456)`、`(NaN,S+7)` → 原样返回，noBlock=3、状态不变；另起 fresh clock：`("",S+9)`、`(false,S+10)` → `Number('')=0`/`Number(false)=0` 进正常分支（首块锚 `S`、同块再调返回 `S`），noBlock=0；之后正常块仍从首块锚定。
8. `block_clock_annotate_skip`：ticks 含 null 元素、`timestamp:null`、`timestamp:undefined`(缺键)、`timestamp:0`（合法不跳过）、正常块（含同块多笔）/缺 block_number；断言返回计数、只写 vt、跳过行不触发 noBlock、同 tick 重 annotate 覆盖 vt。
9. `block_clock_cadence_empty`：未喂任何块 checkCadence `{ok:true,clampDownRatio:0,blocks:0,clampDown:0}`；`blocks=100,clampDown=1` → ok true（恰 1%）；`blocks=100,clampDown=2` → ok false；`blocks=200,clampDown=2` → ok true（恰 1%）；`blocks=200,clampDown=3` → ok false；返回键固定 camelCase。
10. `block_clock_random_streams`：JS 测试 A11~A15 的 200 条随机真值流（seed 20261206，mulberry32 同算法记录 seeds/输入/期望；至少含全部 200 条或导出确定性子集并记录生成算法 + 期望统计：allSecOk/mono/gapOk/convergeOk/maxOffAfter20/minGap）。⚠A13 的 `minGap ≥ 400ms` 只是该随机流（±1ms 抖动、无回钳）的经验性质——fixture 仍记录 JS 实测值，但**不得作为 Rust 实现的不变量**（见 §4.3）。
11. `block_clock_stall_stream`：N=20000、STALL_EVERY=400 停顿流（test 生成式）；期望 clampDown=0、minGap≥450、clampUp 界、checkCadence ok；另 `avgInterval≈452.5` 作为节拍输入时 checkCadence 失败（clampDownRatio>0.01、clampDown>0）——事故反证。
12. `block_clock_fast_stream_440`：真实 440ms、8000 块；节拍 450 → checkCadence fail；节拍 440 → ok。
13. `block_clock_quirk_string_interval`：**Q5 已定保留 JS 强转**——`blockIntervalMs:'250'`（构造成功，行为同 250）、`'450'`、`'0'`/`'1000'`/`'x'` 抛错（错误 message 逐字，含原值字符串化）、`timeOf('100', S)` 接受数字串、`timeOf('abc', S)` → noBlock（Number('abc')=NaN）。
14. **`block_clock_consecutive_clamp_down`（新增必锁反证）**：`(100,S)..(105,S)` → `S, S+450, S+900, S+999, S+999, S+999`；**103→104→105 相邻间隔均为 0**；stats `{blocks:6, clampUp:0, clampDown:3}`；另一条 `(100,S)..(103,S),(104,S)` 后接 `(105,S+1000)` → `(105,S+1000)` 得 `S+1449`（lastPhase=999+450=1449，s=1 无钳制），`clampDown` 仍 2、blocks=6。fixture 由 JS 逐字节录制。
15. `block_clock_clamp_up_and_regress_gap`：`(200,S),(201,S),(202,S+1000)` → `S, S+450, S+1000`（clampUp=1，gap=550 增大）；`(400,S+1000),(401,S)` → `S+1000, S+1450`（timeRegress=1，vt 落上一秒）；`(500,S+1000),(501,S+1000)` → `S+1000, S+1450`（首块锚秒初时同秒下一块不回钳）。
16. `block_clock_serde_camel_case`：`stats` 键为 `clampUp/clampDown/timeRegress/noBlock`；`checkCadence` 键为 `clampDownRatio`（Rust serde `rename_all="camelCase"` 对拍）。

### 13.2 `rust/fixtures/core/sell-debounce.json`

覆盖（源：`_test_sell_debounce_leg_config.cjs` B 段 + F21 摘要）：
1. `sell_debounce_retired_keys`：B13 四输入（含全键、仅后缀、`{}`、null、`'x'`、数组、键值为 undefined 的语义——JSON 用存在键+null 表达，另加空字符串键值）；顺序固定。
2. `sell_debounce_ctor_params`：mode real/virtual；字段值 `debounceMs:0,minTicks:0,maxWaitMs:120000,mode`；`onFire` 同一性断言为 js-only（Rust 泛型回调由消费方持有，fixture 只锁其余字段，标 `jsOnly:["onFire===input"]`）；无校验（任意 mode 字符串原样返回）。
3. `sell_debounce_resolve_bypass`：B1/B16（旁路恒 immediate，覆盖表不改变）。
4. `sell_debounce_resolve_window`：B2（副本新引用）、基础三键精确值、`sellDebounce` 字符串数字（应 throw：`_isWindowParams` 要求 number）、部分段 throw、null throw、`bypassDebounce:'true'` throw、`debounceMs:0` throw、`bypassDebounce:1` throw、`sellDebounce:[]`/非对象 throw、`strategy:null`/`{}` throw、`strategy.id` 缺失文案 `?`、`sellDebounce:{debounceMs:100}` 缺键 throw。**错误期望 `expected.throw={name:"Error",message:"<逐字>"}`**（完整模板含 id 与 `JSON.stringify({bypassDebounce, sellDebounce})` 段；JSON.stringify 对 undefined 键省略的精确输出须录出）。
5. `sell_debounce_resolve_bytype`：B14/B15/B17/B20——装载后 `sellDebounceByType` 优先于 raw `byType`；空 `{}` 不回落；覆盖命中 7 个 sellPointType id（`market_maker_loss/mega_cap/ultra_cap/high_cap/mid_cap/low_cap/normal`）+ `typeKey:''`（falsy 不查表→基础窗 typeKey null）+ null/缺省 + 未知 `'unknown_cap'` + 非法覆盖条目回落基础窗；`typeKey` 非字符串数字 5：**Q9 裁定**——adapter 按 JS `String()` 归一为 `'5'` 后查 `'5'` 键；命中时 Rust 输出 `typeKey:"5"`；JS 原样返回 number 5 的断言标 js-only（记 divergence），fixture 不要求 Rust 输出 number。
6. `sell_debounce_bypass_trace`：{mode:'bypass'}。
7. `sell_debounce_fire_trace`：B5/B6/B7/B20——非强制、强制、时钟回拨 waitMs=0、半毫秒舍入（diff=0.5 → 1；diff=1.5 → 2）、typeKey 命中带 `type`、空串/0 不带、`forced:false` 不带键、`forced:true` 带 `forced:true`。另含 `ticksSeen:0`。
8. `sell_debounce_summarize`：B8/B9/B19/F21（主包 40 腿全量摘要逐字）；买腿忽略；空列表 `''`；非法卖腿 throw（逐字 message）；旁路+空对象覆盖；**排序边界（Q6）：`冻结8000ms` 必须在 `冻结800ms` 前（实测 localeCompare 与 UTF-8 码点序一致）**、1000/1500/2500/3500×2 证据数、多 byType 键升序、`bypass` 恒最前、分隔符 `' ｜ '`；byType 第二趟跳过严格旁路但含 bypass:false 腿；`sellDebounceByType:{}` 与 byType 同时存在（第二趟读 sellDebounceByType 空对象→不统计 byType）；`maxWaitMs` 非整千的 round 标签（如 1500→`上限2s`）。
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
12. `scd_real_fake_timer`：用假时钟+假定时器队列（§3.5 FakeScheduler 协议）逐条复刻 real 模式各测试（debounce timer 到点转等待、凑齐即时 fire、maxWait 强制、clear 清两 timer、clearAll、touchTs 被忽略、null tick 扫描起窗、`existing.tick` 不随后续 touch 更新、`onFire` 内重入 touch 同 token 起新窗）——JS 原测用 sleep，fixture 由确定性重放 harness 产出（禁止真实 sleep）。
13. `scd_undefined_debounce`（Q11 必锁）：`{debounceMs: undefined}` virtual：touch(tick timestamp=1000) 建 pending（debounceMs 编码 `{"$jsUndefined":true}`、armed=false）；advance(1e9) 不 fire（timeOk=false）pending 留存；`{debounceMs: undefined,minTicks:2,maxWaitMs:30000}`：advance(31000) 强制 fire（forced:true）；real（假钟/假调度）：debounce timer 设 0ms 到期调用 `_tryFire` 不 fire，maxTimer 到点强制 fire 或（minTicks=0）永不 fire；另 `debounceMs: NaN` 同构。
14. `scd_boundary_matrix`：`debounceMs` 为 0/负/NaN/`undefined`；`minTicks` 0/1/3/`undefined`（默认 0）；`maxWaitMs` 0/负/NaN/缺省(120000)；`advance` 恰 `nowTs-startTs == maxWaitMs`（含端 force）；`timeOk` 恰 `elapsed == debounceMs`（含端 fire）；`ticksSeen == minTicks`（含端 ticksOk）；`info` 键集合恒 `{startTs,ticksSeen,debounceMs,minTicks,maxWaitMs,forced,typeKey}`（force 时其他门是否通过不影响 info 字段）；`debounceMs<=0` 时 virtual tick=null 抛 TypeError（录 `$jsThrow`）、real 不抛；`onFire` 抛错状态已清且异常传播（harness 记录 throw + 之后 size=0）；`clear`/`clearAll` 后 stats 四计数保留。
15. `scd_seen_keys_order_and_bound`：`seenKeys` 插入序（`$jsSet` 数组顺序=首次加入序，不排序）；minTicks=0 时初始有键 size=1 封顶不加、初始无键 size=0 可加一次到 1；minTicks=3 时 30 个新 key 只保留前 4 个（初始1+3）、ticksSeen=30；同 tx 不同 logIndex 不同 key；无链上键 tick（null key）每笔都计证据但不入 Set；`txHash:''` 回退 `tx_hash`、`logIndex:null` 回退 `log_index`、`logIndex:0` 有效；`typeKey` 数字 5→`'5'`、`''` 保留、null/缺失→null。
16. `scd_maxwait_lt_debounce`：`maxWaitMs < debounceMs`（如 debounce 10000、maxWait 5000、minTicks 1、armed）：advance 5000 时 force 条件 `armed && maxWaitMs>0 && nowTs-startTs>=maxWaitMs` 真 → 强制 fire（即使 timeOk 未到）；`minTicks=0` 同配置 force 恒 false（armed false）→ 不 fire。

### 13.4 `rust/fixtures/core/tick-debouncer.json`

覆盖（`_test_tick_debouncer.cjs` A~F + block_clock C9/C9b）：
1. `td_due_settlement_A`：touch(25000)，advance(25100) 不 fire，advance(35000) → fireTs=25200、tick=25000、fired=1、pending 清。
2. `td_burst_reset_B`：touch 25000/25100，advance 25250 不 fire，25300 → fireTs=25300（tick=25100，suppressed=1）。
3. `td_maxwait_C`：touch 0/300/600/900，debounce200 maxWait1000，advance 1200 → fireTs=1000；第二例 debounce500 maxWait1000 touch 0/990 advance 1001 → fireTs=1000。
4. `td_multi_token_D`：debounce200 maxWait0；touch 1000/5000；advance10000 → 两条各自 fireTs 1200/5200（快照序）。
5. `td_immediate_real_noop_clear_E`：debounceMs=0 virtual fireTs=tick.timestamp；real advance no-op + 假 timer；clear 不 fire。
6. `td_tail_drain_F`：lastTickTs 60000，touch(timestamp=60000)，**advance(660000)（=lastTickTs+10*60*1000）** → fireTs=60200（非推进时刻 660000）、tick.timestamp=60000、fired=1、pending 清。
7. `td_touch_ts_C9`：virtual `touch(addr, {timestamp:1}, 999999)` 用 touchTs=999999 计 burstStart/lastTouch；`touchTs=0` 不回退（burstStart/lastTouch=0）；`touchTs=null` 不回退（`=== undefined` 才回退；burstStart/lastTouch=null，advance(now) 得 `dueSilent=null+debounceMs=debounceMs` → fireTs=debounceMs）；`touchTs` 小数；real 忽略 touchTs（C9b 两触合并一次）。
8. `td_block_clock_integration`：sats 形状 5 tick + BlockClock vts：debounce 200 → 3 次 fire（fed 3,4,5；fireTs S+200 / S+650 / S+1200？按 B2c 第二 S+650；第三块 vt S+1000 → S+1200）；debounce 600 → 2 次（首 S+1000，min(450+600=1050, 0+1000=1000)）；关时钟整秒 → 2 次（fireTs S+200 / S+1000+200）。需要 M2 主循环模拟器或直接驱动 debouncer+advance/touch 序列（fixture 记录 advance/touch 序列期望）。
9. `td_real_fake_timer`：real 首 touch 设 debounceTimer + maxTimer（maxWait>0）；后续 touch 只重置 debounceTimer、保留 maxTimer 起点；先到者 fire 清另一（fire 闭包 `const e = pending.get(token); if (!e) return;` 取**最新 `e.tick`**）；clear/clearAll；`debounceMs<=0` 走 Date.now（不建 pending/timer）；同刻 due（debounce 先注册）先 debounce 后 max 的回调顺序。
10. `td_boundary_null_and_nonfinite`：virtual `tick=null` 抛 TypeError（debounce<=0 与正常分支均抛，录 `$jsThrow`）；real `tick=null` 合法透传；`touchTs=null` 不回退（见 C9）；`debounceMs<=0` 且 virtual `touchTs=null` → fireTs=null；`debounceMs` 缺省（undefined）：`undefined<=0` false 建 pending、advance 不到期（`silent>=undefined` false）；`maxWaitMs=0/负/NaN/undefined` 均关闭 maxWait；`maxWaitMs` 缺省时 `maxWaitMs > 0` false；`touchTs` 小数。
11. `td_reentrancy_and_order`：多 token 插入序 `advance` 回调顺序（先插先回调）；`advance` 内 onFire 重入 `touch` 同 token（新 entry 进 Map、本趟快照不处理）；onFire 重入 touch 新 token 排末尾；`clear`/`clearAll` 后 stats 保留；`onFire` 抛错传播且 pending 已删、stats.fired 已增。
12. `td_maxwait_boundary`：`advance` 恰 `nowTs - lastTouch == debounceMs`（闭区间到期，fireTs=lastTouch+debounceMs）；恰 `nowTs - burstStart == maxWaitMs`（闭区间到期）；`fireTs=min(dueSilent, dueBurst)` 两腿相等/先到者；`burstStart` 在后续 touch 不重置但 `lastTouch` 重置。

### 13.5 `rust/fixtures/core/buy-signal-throttle.json`

覆盖（`_test_buy_signal_throttle.cjs` A + A9 + `_test_entry_premise.cjs` J1/J2/J2b unanchor oracle）：
1. `bst_ctor_defaults_and_clamp`：`(undefined,undefined)`→3000/5/0；`(NaN,Infinity)`→3000/5/0；`(-1,0,0)`→0/0/0；`(0.9, 2.9, 3.9)`→0/2/3；`('3000',5)`→3000/5（字符串非 finite→缺省）；`null`→缺省。
2. `bst_cooldown_boundary_A1`：首放行；+2999 拦（reason 字符串精确）；+3000 放行；+3001 拦；cooldownDropped=2。
3. `bst_blocked_no_record_A2`：1000 放、1500/2500/3500 拦、4000 距首发 3000 放（fireCount=2）；断言锚未因拦移动。
4. `bst_cap_A3`：cooldown 0、max 5：5 过第 6 拦；capDropped 累加、fireCount 封顶 5。
5. `bst_disabled_A4`：0/0 连发 20 过；-1 同关。
6. `bst_first_offer_pass_and_cap_A5`。
7. `bst_token_isolation_clear_A6_A7`：token 隔离；被拦不建 state（size 只计成功 token）；clear 后重发 fireCount=1、size=1、**观测计数保留**（fixture 显式断言 clear 前后 cooldownDropped 等值不变）。
8. `bst_tick_gate_A9`：双门 AND：首放、时间过 tick 不足拦、tick 过时间不足拦、双过放行、tickDropped/cooldownDropped 分键；半开窗 ±10/±9；被拦不记 tick 锚；首发射 tickCount=0 放行（−∞ 锚）；tickCount undefined/NaN 跳过 fail-open 且不误计 tickDropped；cooldownTicks=0 关（tc 回退乱序也不拦）；cooldownTicks 缺省 0。
9. `bst_unanchor`（**既有 oracle = `test/_test_entry_premise.cjs` L786-812 J1/J2/J2b，已实测通过**，fixture 直接以该三段为期望来源；`_test_fp_retry_gate` 不测 unanchor、`_test_buy_signal_throttle` 也未覆盖）：无记录 false；fireCount 0 false；正常撤回恢复 prev 锚/prev ticks 且 fireCount 不变；再撤返回 false；emissionMs 非 number/NaN/Infinity/undefined false；emissionMs < lastFireAt false；diff=2000 允许（恢复）；diff=2001 false；两次 admit 后只撤最近一次；撤回首次发射 → 锚回 −∞（下一次 admit 立即可发且 prev=Some(None)）；**J1 序列**（admit 1000→撤→admit 1500 放行 fireCount2→admit 2000 拦→再撤 false；cap=2：admit0 撤→admit1 放行→admit99999 拦）；**J2**（不撤：admit1000→admit1600 拦且 reason 含`冷却中`；撤后 admit1600 放行）；**J2b**（未知票 false；999 早于锚 false；3001 超窗 false；NaN/undefined false 且锚不动 → admit2500 拦、admit4000 放行）。
10. `bst_reason_strings`：三条 reason 精确文案（含数字格式化：差值 `Math.round`；超 cap 时已发数/上限）；reason 键仅 `ok:false` 时出现，`ok:true` 仅 `{ok:true,fireCount}`（无 reason）。
11. `bst_ctor_and_getters`：getters 四值及缺省/小数/负/非有限/非数值（字符串/null/true/`$jsNumber` NaN/Infinity/`-Infinity`/`$jsUndefined`）全部按 `Number.isFinite ? max(0,floor) : 缺省`；`clear()` 不清三计数；`admit` 被拦（cap/cooldown/ticks 各自）不创建 state、不增 size、不记账。

### 13.6 `rust/fixtures/core/fp-retry-tracker.json`

覆盖（`_test_fp_retry_gate.cjs` B/C）：
1. `fpr_ctor_defaults`：spacingMs=200、horizonMs=30000；自定义 `{spacingMs:2000}`。
2. `fpr_register_noop`：budget 0/-1/1.5/NaN/undefined/'x'/null；signalId undefined/null → 返回 null；且已有 pending 时 no-op 保留旧；budget '2'/true（Number() 强转）入 fixture 记录 JS 行为（若 QA 认为配置域不产生则标 quirk）。
3. `fpr_state_machine_B`：登记 pending（remaining=2）；tickCheck +100 null；+200 eval；recordResult reject → remaining 1、attempts[0] {n:1,verdict:'reject',reason,at}；+399 null；+400 eval；覆盖 register 新 signalId/remaining=1；record reject → exhausted true 清 pending；pass 清 pending；tickCheck 无 pending null；horizon +31000 expired 带 budget/attempts 拷贝且 pending 仍在；attempts 序号递增、返回数组快照、pendingOf 引用。
4. `fpr_horizon_boundaries`：registeredAt+30000 不 expired；+30001 expired；expired 优先于 eval（spacing 已到但超地平线）；lastEvalAt 间隔边界恰等于 spacingMs eval。
5. `fpr_note_skip`：无 pending no-op；多次递增 skips；recordResult 不重置 skips；clear/clearAll。
6. `fpr_case_b6ee`：C 段 0xb6ee 节奏重放：旧 2s 间隔四笔 tick 全不评、+31.8s expired；新 200ms budget 2：+0.8s 评拒（remaining1）、+1.8s 评过（清 pending），attempts 快照。
7. `fpr_reason_falsy`：reason ''/0/false/null/undefined/NaN → reason:null；非空字符串保留；**非字符串 truthy（1/'x'/对象）原样保留（Q8 裁定锁 quirk）**；`recordResult` pass 非布尔 truthy（1/'x'）走 pass 分支且 `verdict:'pass'`、返回 `pass:true`。
8. `fpr_ctor_and_noop_reset`：缺省 / `{spacingMs:2000}` / `{horizonMs:1000}` / 空对象；构造无校验（`{spacingMs:NaN}`、字符串等直接存并影响比较）；register `budget:'2'`→2、`true`→1、`null`→0（no-op）、`''`→0（no-op）、`1.5`→no-op、`$jsNumber` Infinity/NaN→no-op、`signalId:0`/`''`/`false` 合法、`signalId:null`/`$jsUndefined`/缺键 no-op；覆盖旧 pending 与 no-op 不覆盖；clear/clearAll 后 pendingOf null。
9. `fpr_tickcheck_boundaries`：`spacingMs` 恰等（eval）、差 1（null）；`horizonMs` 恰 30000（不 expired，继续按 spacing 判）、30001（expired）；expired 优先（spacing 已到且超地平线 → expired）；`tickCheck` 反复调不改 lastEvalAt；attempts 返回数组浅拷贝（之后继续 recordResult 不改变已返回数组）；`pendingOf` 返回同一 entry 内容（fixture 比字段）。
10. `fpr_note_skip_and_exhaust`：noteSkip 无 pending no-op、多次 +1、不清时间/预算、recordResult reason/skips 不入 result（harness 读 pendingOf.skips）、耗尽（remaining<=0 含恰 1→0）清 pending、pass 清 pending、无 pending recordResult null。

### 13.7 `rust/fixtures/core/replay-yield.json`

覆盖（`_test_replay_yield.cjs` B1~B5 + C2 观测）：
1. `ry_validation`：sliceMs `0,-1,NaN,Infinity,'8',null` → Err；缺省/undefined → 8；`REPLAY_YIELD_SLICE_MS == 8`；合法小数 `2.5`。
2. `ry_slice_sequence_B1_B3`：注入假钟初始 1000：首次 tick → pending（yields=0,maxGap=0）；complete(1000) → yields=1,maxGap=0；tick(1000/1007) → None；tick(1008) → pending gap=8；complete → yields=2,maxGap=8；stats 新鲜对象（多次调用互不共享）。
3. `ry_request_vs_completion_B4`：上次完成 1008；tick 1015 None；tick 1028 → pending gap=20；complete(1400) → yields=3,maxGap=20；tick(1407) None（片起点=完成时刻 1400）；tick(1408) → pending gap=8；complete(1408) → yields=4。
4. `ry_clock_regress`：tick 时刻小于 last_yield → None，不抛，maxGap 不变。
5. `ry_no_yield_decision_neutral_C2`：4000 tick 序列（timestamp S+i*37）开/关让出的处理序逐位相同（Rust 侧验证 maybe_yield 返回值不影响事件序列/虚拟时钟；观测 stats yields/maxGap 由注入时钟决定）。
6. `ry_log_format`：stats 字段名/类型（sliceMs/yields/maxGapMs）与收尾日志字符串格式（`事件循环让出=${yields}次(最长占用${maxGapMs}ms)`）。
7. `ry_boundaries_extra`：`sliceMs=undefined`（缺省 8）vs `sliceMs=null`（Err）vs 缺键（缺省 8）；`sliceMs` 小数 2.5；`sliceMs` 为 `$jsUndefined`（缺省）；sliceMs 为字符串 `'8'`（Err）；首次 tick 永不看 now（lastYieldMs=null）；`tick` 恰 `lastYieldMs + sliceMs` 让出；`t: −Infinity`/`NaN` 编码注入（JS 比较结果录出；契约：`NaN - lastYieldMs < sliceMs` false → 会调度，但 `gapMs=NaN` 记入？以 JS 录制为准，并在 divergence 说明非生产域）；`complete` 完成时刻早于请求/时钟回拨；`stats()` 多次返回新对象内容相等。
8. `ry_fake_scheduler_protocol`（§3.5）：若采用假调度器重放 `tick`/`complete` 两阶段，按 `scheduler.scheduled/cleared` 事件序锁定；Rust `maybe_yield` 仅提供同刻完成便捷语义，不要求 maxGap 与 JS 两阶段逐位一致（除非显式注入 completion_now_ms）。

### 13.8 `rust/fixtures/core/platforms.json`

`resolve_platforms` 全表：`'both' -> ['fourmeme','flap']`（断言不含 gang）、`'flap' -> ['flap']`、`'gang' -> ['gang']`、`'fourmeme'`、`'BOTH'`、`'Both'`、`''`、`' fourmeme'`、`undefined`、`$jsUndefined`、`null`、数字、布尔、对象、数组、`$jsNumber` NaN/Infinity → `['fourmeme']`；每次返回独立数组（Rust 单测 `Vec` 修改不影响下次；两次调用地址不同）；`DUAL_PLATFORM == 'both'`；`resolvePlatforms()`（无参）→ `['fourmeme']`；无异常路径（任意入参不 throw）。

### 13.9 非 M1（提示，不属本 spec 交付）

- M2 `rust/fixtures/backtest/token-create-meta.json`（由 M2 spec 定义；覆盖 flap/gang 哨兵、gradAmtBnb、creator/txHash/launchPriceBnb 缺省、createdAtSec 时区/毫秒）
- M3 `rust/fixtures/analysis/*.json`（gate-layer/sell-gate-layer/factor-sell-filter/stall-sell-leg/entry-premise/burst-cooldown-exit 各自 spec 定义）
- M4 `rust/fixtures/collector/external-trailing-exit.json`（Decimal 恰线，M4 spec）

---

## 14. 验收测试清单

### 14.1 Rust 单测（建议名，crate `richer-core`）

- `time`（§3.2/§3.5）：`time_ms_clock_f64_contract`（`TimeMs=f64`、`Clock::now_ms()->TimeMs`、FixedClock/SystemClock 改型）、`timer_scheduler_trait_contract`（FakeScheduler 步进：`advance_clock`/`fire_next_due`/`run_until_idle`、同刻 `(due,seq)` 序、delay 归一、重入、clear no-op）。
- `block_clock`：`block_clock_default_constant`、`block_clock_ctor_guard`、`block_clock_truth_table`、`block_clock_second_boundary_clamps`、`block_clock_reanchor_and_time_regress`、`block_clock_null_block_is_stateless`、`block_clock_check_cadence_boundaries`、`block_clock_random_streams_converge`、`block_clock_stall_stream_protocol_cadence`、`block_clock_annotate_skips_bad_rows`、`block_clock_consecutive_clamp_down_zero_gap`（新增必锁：同秒连续回钳 gap=0/clampDown 累加/`vt=S+999`）、`block_clock_serde_camel_case`、`block_clock_quirk_js_coercion`、`block_clock_fixture_parity`
- `sell_debounce`：`retired_ws_keys_order_and_own_property`、`ctor_params_neutral_placeholder`、`resolve_bypass_and_window_copy`、`resolve_by_type_override_and_fallback`、`resolve_invalid_throws_with_context`、`bypass_trace_and_fire_trace_rounding`、`fire_trace_type_and_forced_key_presence`、`summarize_groups_and_bytype`（含 8000 在 800 前码点序）、`max_sell_debounce_includes_bytype`、`sell_debounce_fixture_parity`
- `replay_yield`：`replay_yield_validation`、`replay_yield_first_and_slice_boundaries`、`replay_yield_gap_measured_at_request_completed_at_resume`、`replay_yield_stats_fresh_and_log_format`、`replay_yield_decision_neutral_sequence`、`replay_yield_boundaries_nonfinite_and_null`、`replay_yield_fixture_parity`
- `sell_confirm_debouncer`：`scd_virtual_first_truth_and_fire_snapshot`、`scd_dual_gate_and_force`、`scd_dedup_set_bounded_and_interleaved`、`scd_null_tick_scan_and_virtual_noop`、`scd_leg_override_frozen_at_arm`、`scd_type_key_freezing`、`scd_t270_zero_evidence_force`、`scd_undefined_debounce_behavior`、`scd_maxwait_lt_debounce_and_boundaries`、`scd_existing_tick_not_updated`、`scd_real_mode_with_fake_clock_and_scheduler`、`scd_fixture_parity`
- `tick_debouncer`：`td_virtual_due_time_settlement`、`td_burst_reset_and_maxwait_min_due`、`td_touch_ts_third_arg`（null/0/undefined 精确语义）、`td_immediate_real_noop_clear`、`td_tail_drain`（advance(660000)→fireTs=60200）、`td_virtual_tick_null_throws`、`td_reentrancy_and_clear_keeps_stats`、`td_real_mode_with_fake_timer`、`td_fixture_parity`
- `buy_signal_throttle`：`bst_defaults_clamp_and_getters`、`bst_cooldown_half_open_boundary`、`bst_blocked_does_not_record`、`bst_cap_and_clear_keeps_counters`、`bst_tick_gate_and_missing_tickcount_fail_open`、`bst_unanchor_rules_and_edge_window`、`bst_unanchor_entry_premise_oracle`（J1/J2/J2b 逐条）、`bst_reason_strings_exact`、`bst_fixture_parity`
- `fp_retry_tracker`：`fpr_defaults_and_register_noop`、`fpr_spacing_eval_and_record_results`、`fpr_horizon_expired_precedence`、`fpr_overwrite_and_clear`、`fpr_note_skip_observational`、`fpr_case_b6ee_replay`、`fpr_budget_coercion_and_truthy_pass`（Q8）、`fpr_reason_falsy_and_nonscalar`、`fpr_fixture_parity`
- `platforms`：`resolve_platforms_table`、`resolve_platforms_returns_new_vec`、`resolve_platforms_never_throws`、`platforms_fixture_parity`

> 每个 `*_fixture_parity` 读取 `rust/fixtures/core/<name>.json`，逐例执行并调用 `richer-core::compare`（或 QA 的 `scripts/rust-parity/compare.cjs` 离线比对 JS 录制 vs Rust 输出）：**比较对象为 §13.0.1 编码后的标准 JSON**——非浮点/结构/数组序/编码串逐位一致，浮点 abs/rel ≤1e-9，`$jsNumber`/`$jsSet`/`$jsMap`/`$jsUndefined`/`$jsThrow` 按结构精确比较（NaN==NaN 由编码串相等保证）。

### 14.2 JS 侧对拍锚（回归时必须确认未变）

- `node test/_test_backtest_block_clock.cjs`（A/C/D 全过；B 属 M2）
- `node test/_test_replay_yield.cjs`（B/C；A 为 JS 事件循环复现，D 为引擎源码锁）
- `node test/_test_sell_debounce_leg_config.cjs`（B/C；D~L 属 M3/M5/M6）
- `node test/_test_sell_debounce_mechanisms.cjs`
- `node test/_test_tick_debouncer.cjs`
- `node test/_test_buy_signal_throttle.cjs`
- `node test/_test_fp_retry_gate.cjs`
- `node test/_test_entry_premise.cjs` L786-812（J1/J2/J2b 是 **unanchor 既有 oracle**；整文件因 I1 旧断言 exit 1 属基线既有红，回归只确认 J 段仍绿/未改；`_test_fp_retry_gate`/`_test_buy_signal_throttle` 均不覆盖 unanchor）
- `node test/_test_gang_architecture.cjs` A 段（platforms 语义；位于文件开头；⚠全文件本机 >120s 挂起待定位，跑 platforms 锚可用独立脚本只 require A 段逻辑，但不得把挂起归因于本 spec）；`node test/_test_backtest_case_channel.cjs` E4 为源码锁；`_test_platform_router_gate.cjs` 不覆盖 platforms.js

### 14.3 inactive pointType / 门臂临时开启对拍

- 本 spec 的 M1 模块（block-clock / sell-debounce / replay-yield / SellConfirmDebouncer / TickDebouncer / BuySignalThrottle / FpRetryTracker / platforms）**不包含任何 pointType 判据、门臂、因子键**；`pointtype-arm-matrix.json` 覆盖率为 0 项。
- `sell-debounce` 的 `byType` 覆盖键必须覆盖全部 7 个 sellPointType id（`market_maker_loss`、`mega_cap`、`ultra_cap`、`high_cap`、`mid_cap`、`low_cap`、`normal`）+ 未知 id + null/空串；`normal` 为兜底末位，同样可被 byType 覆盖（T278 仅从主包 A/B 腿移除 normal 条目，机制仍支持）。
- 缺省激活/停用状态与本模块无耦合；停用 service 字段（叙事等）不在本 spec 输入输出中。

---

## 15. LEAD 裁定（原 OPEN-QUESTIONS 已全部落定）

**总原则**：迁移**默认逐位复刻 JS**——不顺手修 bug、不改语义、不收紧输入；任何修复/收紧必须先有用户裁定并登记 `divergence.json` 与台账。以下为 Lead 裁定与实现落点：

- **Q1（归属扩列）——已定：纳入 M1/richer-core**。`SellConfirmDebouncer`、`TickDebouncer`、`BuySignalThrottle`、`FpRetryTracker`、`platforms` 五项正式扩列 M1 / `richer-core`；spec 已写完整实现规格 + 全部常量/阈值/边界/错误/复位 + fixture（§1.1、§7~§11、§13）；ledger/test-matrix 由 Lead/PM 同步更新。前置条件 Q10 已解（§3.5）。
- **Q2（entry-premise crate）——已定：归 `richer-strategy`，里程碑 M3**。依赖 `strategies/ConditionEvaluator`，与 strategy crate 同侧依赖方向自然；**不得归 `richer-core`**（会在核心引入反向依赖）。本 spec 不展开实现。
- **Q3（FactorBuilder）——已定：归 `richer-fa`（随 M1-T4），里程碑 M1/M2；不得归 `richer-core`**。JS L892 lazy require `FourMemeFactorAggregator` 属非纯函数；迁移时 `getFactorKeys` 由 FA crate 提供或回调注入（§2、§12.1）。本 spec 不展开实现。
- **Q4（JS 数值字符串格式）**：默认逐位复刻 JS `Number::toString`（最短往返/指数阈值）用于摘要标签与日志；`richer-core` 提供统一 JS 数值格式化 helper（供摘要标签、reason、收尾日志共用）；fixture 先锁配置域内整数与常规小数（0、3500、120000、8000、600000、60000 等），非配置域超大/科学计数法（如 `1e21`）标注「不保证/待专项」，不得用手写格式替代 helper。
- **Q5（BlockClock 字符串强转 quirk）——已定：保留 JS 原行为**。`new BlockClock({blockIntervalMs:'250'})` 接受（数值字符串按 ToNumber 参与比较/运算）、`'0'`/`'1000'`/`'x'` 按 JS 校验拒绝；`timeOf('100', S)` 经 `Number()` 接受。Rust typed `new(Option<f64>)` + `Value` adapter（`time_of_value`）复刻；fixture 必须含 `'250'`/`timeOf('100',S)`/`timeOf('abc',S)`（§13.1-13）。不得改成「字符串一律报错」。
- **Q6（localeCompare 排序）——已定：确定性 UTF-8 码点序比较器**。实测（本机 Node）：现行全部标签/类型 id 上 `localeCompare` 与 UTF-8 码点序**完全一致**，且 `'冻结8000ms'.localeCompare('冻结800ms') === -1`（8000 排在 800 前；规则=前缀 `800` 后 `'0'`(48) < `'m'`(109)）。Rust 规则：按 UTF-8 字节序（等价 Unicode 码点序）比较，**不依赖 locale/ICU**；fixture `sell_debounce_summarize` 锁定全部现行标签组合（含 800/8000/3500×2/多 byType 键）；`divergence.json` 登记「不实现 ICU 全量排序，未来非 ASCII/特殊标点 id 出现时重评」。
- **Q7（BuySignalThrottle 内部锚）——已定：内部表示自由**。采用 `last_fire_at: Option<f64>`（None ≡ `-Infinity`，Map 无条目 ≡ 从未发射）+ `prev_fire_at: Option<Option<f64>>`（None ≡ `prevFireAt===undefined`；Some(None) ≡ `-Infinity`）；对外行为（`admit` 返回/reason、`unanchor` bool、getters、三计数）逐位一致；**不要求序列化内部状态**；若输出内部态用 `{"$jsNumber":"-Infinity"}` 编码（fixture 可选，不强制）。
- **Q8（FpRetryTracker 强转与 reason）——已定：入口保留 JS 原行为**。`register` 保留 `Number(budget)` 强转（`'2'→2`、`true→1`、`null→0`、`''→0`、`1.5→1.5`、Infinity/NaN/对象非整数→no-op）；`reason || null` 原样（falsy→null，非字符串 truthy 原样）；`if (pass)` truthy 判定保留；fixture 锁这些 quirk（§13.6-7/8）。typed adapter 可作上层约束，不改 tracker 入口语义。
- **Q9（sell-debounce 非字符串 typeKey）——已定：Rust 签名 `Option<&str>`，adapter 先 `String()` 归一**。引擎域恒字符串；数字/布尔等由 adapter 转字符串后再查覆盖表（等价 `hasOwnProperty(bt, 5)` 命中 `'5'`）；返回值 `typeKey` 为字符串；JS 命中时返回原 number 的 quirk 标 js-only / divergence（fixture 不要求 Rust 输出 number）。`''` 为 falsy 不做覆盖查找（返回基础窗 typeKey null）。
- **Q10（real 模式定时器抽象）——已定：M1 只实现纯状态机 + trait/FakeScheduler 协议；真实 timer driver 在 M2/M5（tokio wrapper）**。`TimeMs = f64`、`Clock::now_ms() -> TimeMs`（改造现有 `richer-core/src/time.rs`，dev 实施）；`TimerScheduler` 契约（句柄/同刻 `(due,seq)` 序/重入/clear no-op/delay 归一）与 FakeScheduler 步进协议见 §3.5；类型已写入 §13.0.2/13.0.3 的 fixture 协议。M2 只用 virtual 路径；M5 实现 tokio driver（引擎使用点映射见 §3.5 表）。
- **Q11（`SellConfirmDebouncer` debounceMs 缺失）——已定：以 JS 实际构造行为为准**。构造无校验；`debounceMs=undefined`/`NaN` 时 `undefined<=0` false → 建 pending，`timeOk = fake` 永假（不因时间门 fire）；`armed=minTicks>0` 时 virtual `advance` / real `maxTimer` 在 maxWait 到点可强制 fire；`minTicks=0`（armed false）则永不 fire；real `setTimeout(..., undefined)` 归一 0ms 但回调 `_tryFire` 不 fire。Rust 构造 `debounce_ms: Option<f64>`（`None` 精确保这些行为，不得静默当 0）；引擎路径经 `sellDebouncerCtorParams` 传 `Some(0.0)`；fixture `scd_undefined_debounce` 显式锁。`TickDebouncer`/`FpRetryTracker` 构造同样无校验按各节精确复刻。
- **Q12（尾 drain 常量）——已定：M2 spec 锁定**。TickDebouncer 尾 drain `advance(lastTickTs + 10*60*1000)`（=+600000；实测 lastTickTs 60000 → advance(660000) → fireTs=60200）；SellConfirmDebouncer 尾 drain `advance(lastTickTs + _maxSellDebounceMs + 1)`。两常量写入 M2 任务卡与 fixture；本 spec 只锁「到期即结算/fireTs=到期时刻」语义。
- **Q13（`_test_replay_yield` A 段）——已定：不 1:1 移植**。A 段是 Node 事件循环饿死现象复现（本机现象），test-matrix 标 A=js-only；Rust 以注入时钟/调度的统计语义 + C2 决策中性测试覆盖；验收报告说明「JS 侧 A 保留回归、Rust 无饿死问题、观测语义由 `ry_*` + `replay_yield_fixture_parity` 覆盖」。
- **补充（Q2/Q3 之外的跨依赖）**：§12.1 的 FA 依赖清单（TrendDetector / HolderTrendDetector / launch-price / market-maker-types / act-stage / cheat-grade / cheat-result-mapper / burst-cooldown-exit / buy-point-snapshot / cheat-snapshot / sell-point-type-router / mm-shape-monitor / entry-small-sell-bundle-exit / holder-concentration-factor / profit-lock-exit / aggregator-routers）**待 Lead 另一任务裁定文档**；本 spec 不展开实现，T3 自身 8 模块实现不受阻塞，T4 开工前须落裁定。

---

## 16. 附录：共享 `richer_core::dotenv` 交付说明（2026-12-25；QA N-a~N-d 收口）

- **共享实现**：`rust/crates/richer-core/src/dotenv.rs`（`parse` / `parse_to_map` / `populate_fill_missing` / `read_utf8_lossy` / `load_file_fill_missing`）对齐真实 Node `dotenv@16.6.1`（`package-lock.json` 锁定版本）。engine/collector/web/CLI 四条加载路径统一接线；CLI `engine --env-file` 亦走 `StdEnvConfig::with_dotenv_file`。
- **N-a 引号内 CR/CRLF 向量**：`scripts/rust-parity/gen-dotenv-vectors.cjs` 新增 `multiline_double_crlf` / `multiline_double_cr_lf` / `multiline_single_crlf` / `multiline_single_cr_lf` / `multiline_backtick_crlf` / `multiline_backtick_cr` / `quoted_crlf_comment_junk` / `quoted_escaped_cr_lf_no_expand_single` / `multiline_crlf_empty` 共 9 条；`dotenv_parity::quoted_cr_and_crlf_are_normalized_before_parsing_n_a` 显式断言 + fixture 逐字节对拍锁定预解析 `\r\n?`→`\n` 归一化。生成器支持 `--check`（与 committed fixture 字节一致才 exit 0），连续生成 sha256 相同。
- **N-b Vec 顺序文档声明**：`parse()` 返回首次插入顺序的 `(key, value)` 对（重复键原位更新值）；**不等同** JS `Object.keys(parsed)` 枚举序（整数索引键升序在前：`parse("9=nine\n2=two\na=1\n1=one\n")` Vec 为 `[9,2,a,1]`，Node `Object.keys` 为 `["1","2","9","a"]`）。值/键集合一致；四条生产路径均经 `parse_to_map`/`BTreeMap` 消费，无顺序契约。`dotenv_parity::parse_vec_order_is_insertion_order_not_js_object_key_order_n_b` 锁定该表示差异；web/collector/engine/CLI 注释同步。
- **N-c `Undefined`/`Null` 桥接**：`jsval_to_json` 对象属性 `Undefined` 省略（`JSON.stringify` 语义）、`Null` 保留为 JSON null、数组槽 `Undefined`→null、顶层 `Undefined`→null（DB-safe）；`ProdGateServicesFactory::create` 的 N2 测试补 `factorCheck: Null` 分支并新增直接桥接断言（`m5_prod_adapters`）。gate flags 对 null 与缺席等价（`modules?.[m] != null`），差异由直接断言锁定，避免仅删 Undefined 跳过（QA tamper #7c）时不触发。
- **N-d 非 UTF-8 `.env` 字节**：新增 `richer_core::dotenv::read_utf8_lossy`（`std::fs::read` + `String::from_utf8_lossy`），与 Node `fs.readFileSync(path, 'utf8')` 逐字节对拍（3,000 组随机字节 fuzz 解码一致）；`load_file_fill_missing` / web `load_env_file_into` / CLI `read_dotenv_key` 统一使用；缺失文件仍保持原语义（engine/collector 忽略、web 返回错误、CLI None）。fixture 新增 `file_byte_cases` 13 组（UTF-8 BOM、0xFF、截断 E2、overlong C0 AF、surrogate ED A0 80、非法续字节 80 81、混合合法/非法 UTF-8 等，全为合成字节，无真实 secret）；`dotenv_parity::file_byte_cases_match_node_utf8_lossy_vectors_n_d` + engine/collector/web/CLI 各 loader 测试锁定。
- **测试**：`cargo test -p richer-core --test dotenv_parity` 12 passed；四 crate loader 新测试见 `m5_prod_adapters` / `dotenv_units` / `w1_unit` / `dotenv_cli`。
