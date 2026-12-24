# richer-analysis · TPA 门 / 卖出过滤门层 / 卖侧分析辅助（M3 规格）

> 状态：初稿（rm-js-archaeologist，2026-12-24）——待 QA 预审 / Lead 裁定 OPEN-QUESTION
> 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；本 spec 目标 JS 文件相对基线 `git diff` 为空（2026-12-24 本地核对）
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
> 目标 crate：`richer-analysis`（ledger 中 `analysis.snapshots-tpa` / `analysis.factor-gates` 的部分面；本 spec 列出的 `sell-gate-layer` / `factor-sell-filter` / 各卖侧辅助模块在 `ledger.json` 尚无独立条目——见 §8 OPEN-QUESTION O-1）
> 对拍口径：`docs/rust-migration/README.md`、`specs/README.md`（非浮点逐位一致；浮点 abs/rel ≤ 1e-9；缺失 ≠ null；对象键序无关、数组顺序敏感）
>
> **权威范围与交叉引用**
> - **本文件完整展开（权威）**：`tpa-conviction.js`、`tpa-gate.js`（纯函数核 + 内存 service + DB adapter 契约）、`factor-sell-filter.js`、`sell-gate-layer.js`、`profit-lock-exit.js`、`dip-bounce-exit.js`、`premise-fail-exit.js`、`high-profit-no-backing-exit.js`、`stall-restart.js`、`participant-profile.js`；以及 `sell-point-type-router.js` 的「运行时策略消费」（`resolveSellGateActivation` / policy 矩阵）与 `mm-shape-monitor.js` / `entry-small-sell-bundle-exit.js` 的门层消费契约。
> - **只引用不重复（已迁 M1 规格）**：`richer-core/fa-shared-constants.md`（`SELL_CAP_LINES`、`SELL_POLICY_VALUE_DOMAIN`、`STALL_QUIET_HOLD_MODES/DEFAULTS`、`ACTIVITY_HOLD_DEFAULTS`、`SELL_PASS_GATE_IDS`、`ENTRY_SMALL_SELL_BUNDLE*`、`MARKET_MAKER_BUY_TYPES`/`isMarketMakerBuyType`、`ACT_STAGE_HOT_MIN_ATH_VS_PCT`、`SELL_PASS_GATE_IDS` 来源）；`richer-core/fa-pure-monitors.md` §5（`mm-shape-monitor.js` 全量）；`richer-core/js-numeric.md`（`Math.round` / `toFixed` / `String(number)` / `Date.parse` 语义）；`richer-core/core-pure-modules.md`（`block-clock`/`sell-debounce` 等，以及 `stall-sell-leg` 依赖关系）。
> - **只引用不重复（richer-strategy 规格）**：`richer-strategy/condition-evaluator.md`（条件 AST/求值/`validateCondition`）；`richer-strategy/strategy-engine-legs.md` §4.4.4（`resolveSellPointTypeOverride` / `resolveSellPointTypePolicyOverride` / `validatePolicyDims` / `effectiveSellPointTypePolicy` 错误文案与合并语义）与 §4.4.6（引擎腿字段白名单透传）。
> - **分类主体归 `richer-analysis/point-type-routing.md`（同批并行 spec，已存在）**：`sell-point-type-router.js` 的 `SELL_POINT_TYPES` 注册表阶梯、`classifySellPointType`、`assertSellPointTypesValid`、`sellPointTypeConditionText`、`effectivePolicyObject` 等（该 spec 建议运行时分类/校验落 `richer-strategy`，`richer-analysis` 薄消费）。本 spec 仅在 §3.5 给出与门层矩阵相关的 policy 表与实测锚，不重复完整分类实现。
> - **外部依赖（本 spec 只锁 TPA 消费接口，完整算法须另有权威 spec）**：`src/services/wallet-profile-builder.js`（`buildProfileFromTicks`）、`src/services/wallet-scorer.js`（`scoreTokenFromHolders`/`computeZhuangRetail`/`computeZhuangRetailRatio`/`classifyHolder` 等）、`src/trading-engine/core/stall-sell-leg.js`（`STALL_SIGNATURE_FACTOR` 等）、`src/trading-engine/core/entry-premise.js`（`PREMISE_FAIL_FACTOR`）。见 §3.2.7 / §8 O-2。
> - **引擎执行归 M5**：`_factorSellFilterEvaluate` / `_persistFactorSellFilterSignal` / `_evaluateSellPath` / `_reconfirmAndSell` / 腿冷却 / 信号落库 / 去抖调度等属 `richer-engine`（M5，AbstractTradingEngine）。本 spec 只锁它们调用的纯函数契约与必须保持的行为（§3.7），并交叉引用 `richer-backtest/backtest-engine.md`（回测调用点）。

---

## 0. 通用契约（本文件所有模块共用）

1. **零 DB / 零网络 / 时钟显式注入（纯函数域）**
   - `tpa-conviction.js`、`factor-sell-filter.js`、`sell-gate-layer.js`、`profit-lock-exit.js`、`dip-bounce-exit.js`、`premise-fail-exit.js`、`high-profit-no-backing-exit.js`、`stall-restart.js`、`participant-profile.js` 全部是纯函数/常量模块：不读 `Date.now`、不发网络、不读 DB（源码锁：`_test_sell_gate_layer.cjs` G10 `sell-gate-layer` 无 `Date.now(`；`_test_sell_point_type_router.cjs` E1 `sell-point-type-router` 无 `Date.now(`）。
   - `tpa-gate.js` 的纯函数核（`resolveTpaLines`/`evaluateTpaGate`/`buildTpaGateRow`/`buildTpaFactorsSnapshot`/`mergeConfig`）零 DB 零网络禁 `Date.now`；`TpaGateService` 壳层才是唯一可以触碰 DB/`Date.now` 的地方（`evaluate` 的 `asOfMs` 缺省回落 `Date.now()`、`durationMs` 用 `Date.now()`；live 预载/裁剪/预热 DB 读取）。Rust 实现必须把 `Clock`（`now_ms`）显式注入 service，内存评估路径零 DB；DB 适配器通过 trait 注入（§7）。
2. **JS 数值语义**：统一 IEEE-754 `f64`；`Math.round(x)` 为「向 +∞ 取半」（`Math.round(-0.5) = -0`、`Math.round(2.5) = 3`）；`Number(x.toFixed(d))` 是「按二进制精确值舍入到 d 位后转回 number」；字符串输出用 JS `String(number)` 规则。**禁止用 Rust `format!`/`round()` 直接替代**——详见 `richer-core/js-numeric.md`；本文件所有 `_r1/_r2/_r3/_r4`/`fmt`/`toFixed` 必须复用 `jsnum`。
3. **缺失 ≠ null ≠ undefined**：源码里多处出现 `=== undefined` / `== null` / `!= null` / `||` / `??` 的差异；fixture/对拍必须能编码「键缺失」「显式 `undefined`」「显式 `null`」三者（沿用 `fa-pure-monitors.md` 的 `$jsUndefined` 等编码约定）。本文件逐处标注差异（尤其 §3.1.2、§3.4.2、§3.6.5 `evaluateStallRestart`）。
4. **JS 真值/强制转换**：`if (x)`、`x || default`、`x && f()`、`!!x` 按 JS truthiness（`0/-0/NaN/""/null/undefined/false` 为假；空数组/空对象为真）。数值参与运算前按 JS ToNumber。`isNum(v) = typeof v === 'number' && Number.isFinite(v)`。部分位置只做 `typeof v === 'number'` 而不做 `Number.isFinite`（见 §3.1.5、§3.4.4），必须逐字复刻。
5. **对象/数组顺序**：`SELL_GATE_CHAIN`、`SELL_GATE_CHAIN` 产出的 `rows`、`SELL_POINT_TYPES` 阶梯、`MM_SHAPE_EXEMPT_BUY_TYPES`、`PROFIT_LOCK_MCAP_TIERS`、`BOT_TAGS` 等顺序固定；`Map` 迭代保持插入序（影响分数累加顺序、`retail` 遍历顺序、`first` 令牌顺序）；对象键序对 JSON 结构比较无影响，但字符串拼接（`rowValue`/`rowLine`）逐字敏感。
6. **异常处理方向**：配置/形状错误按原文 `throw`（转 Rust `Err`，文案逐字）；纯判定函数对证据不足按各自 fail-open/closed 方向返回（逐模块标注）。任何「兜底」不得改变 JS 行为（项目纪律：谨慎增加兜底）。
7. **停用模块字段**：`narrative*`、`gmgn*`（API 类）等默认值/空值投影见 §5；本文件所有判定均不调用叙事/Jev/GMGN API（`tpaGate.gmgnFilter` 只是 FA 内存映射，不是 GMGN API）。

---

## 1. 范围与文件清单

### 1.1 JS 源文件与导出（行号=基线 `093732b3`）

| # | 文件（行数） | 本 spec 覆盖 | 导出 / 入口（行号） | 主要下游 |
|---|---|---|---|---|
| 1 | `src/market-analysis/tpa-conviction.js`（470） | 全量 | `TPA_CONVICTION_VERSION='TC1'`(L51)、`TPA_CONVICTION_MODEL='conviction-v1'`(L52)、`DEFAULT_CONVICTION_LINES`(L54-59)、`DEFAULT_WALLET_HISTORY_CONFIG`(L61-65)、`DEFAULT_CONVICTION_CONFIG`(L67-77)、`resolveConvictionConfig`(L110-125)、`computeConviction`(L175-327)、`computeWalletHistoryQuality`(L344-402)、`aggregateWalletHistoryQuality`(L409-427)、`evaluateConvictionGate`(L436-457) | `tpa-gate.js`、测试 |
| 2 | `src/market-analysis/tpa-gate.js`（1299） | 全量（含 service 内存接口；DB adapter 契约） | `DEFAULT_LINES`(L66)、`resolveTpaLines`(L72-83)、`evaluateTpaGate`(L93-170)、`buildTpaGateRow`(L178-226)、`buildTpaFactorsSnapshot`(L235-282)、`DEFAULT_CONFIG`(L289-320)、`mergeConfig`(L323-350)、`TpaGateService`(L366-1279)、`resolveConvictionConfig`/`computeConviction`/`computeWalletHistoryQuality`/`aggregateWalletHistoryQuality`/`evaluateConvictionGate`/`DEFAULT_CONVICTION_CONFIG`/`DEFAULT_CONVICTION_LINES`/`TPA_CONVICTION_MODEL`（re-export，L1290-1298） | `src/trading-engine/core/gate-layer.js`(L395 lazy `buildTpaGateRow`)、`src/trading-engine/core/AbstractTradingEngine.js`(L2184-2197 评估；L2212-2224 留痕落库/快照)、`src/trading-engine/implementations/FourMemeWssTradingEngine.js`(L801-821、L1353、L1745、L1983)、`src/trading-engine/implementations/BacktestEngine.js`(L1085-1089、L1187、L2503)、`src/web/services/PositionAnalysisService.js`(web legacy 路径)、测试 |
| 3 | `src/trading-engine/core/factor-sell-filter.js`（621） | 全量 | `FACTOR_SELL_FILTER_DEFAULTS`(L136-159)、`SMART_HOLD_DEFAULTS`(L164-174)、`MACHINE_HOLD_DEFAULTS`(L179-182)、`RECOVERY_HOLD_DEFAULTS`(L188-198)、`DOWNTREND_CONFIRM_SEC=15`/`DOWNTREND_CONFIRM_DEPTH_PCT=15`(L130-131)、`normalizeFactorSellFilterConfig`(L230-289)、`judgeFactorSellFilter`(L415-610) | `sell-gate-layer.js`(L107 Legacy；L166-167 常量)、`AbstractTradingEngine.js`（`_initFactorSellFilter`）、测试/对拍基线/`legacy.info` 来源 |
| 4 | `src/trading-engine/core/sell-gate-layer.js`（737） | 全量 | `SELL_GATE_LAYER_VERSION='SG8'`(L124)、`SELL_GATE_CHAIN`(L128)、`SELL_GATES`(L133-141)、`DOWNTREND_LEG_SIGNATURE_FACTOR='fallLegSec'`(L145)、`SELL_PASS_GATE_IDS`(L147)、`SPIKE_LEG_SIGNATURE_RE`(L150)、`PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES`(L160)、`WEAK_ZHUANG_HEAT_MIN_ACT30_BNB=0.19`(L162)、`DOWNTREND_CONFIRM_*`(L166-167)、`MM_LOSS_BROKEN_GAP64_PCT=75`/`MM_LOSS_BROKEN_IDLE_SEC=55`(L171-172)、`SELL_GATE_EXEMPT_LABELS`(L175-185)、`SELL_GATE_OFFBY_LABELS`(L188-193)、`legConditionText`(L199-204，内部)、`resolveSellGateActivation`(L214-227)、`evaluateSellGateArms`(L250-462)、`decideSellGateLayer`(L474-567)、`triggerRuleOf`(L570-581，内部)、`rowValue`(L584-617，内部)、`rowLine`(L620-652，内部)、`summarizeSellGateLayer`(L656-665)、`buildSellGateLayerSection`(L672-684)、`judgeSellGateLayer`(L704-723)；re-export `STALL_QUIET_HOLD_DEFAULTS`/`ACTIVITY_HOLD_DEFAULTS`(L733-734) | `src/trading-engine/core/AbstractTradingEngine.js` L2932-2984/2944（`_factorSellFilterEvaluate` 调 `judgeSellGateLayer` 5 参）、`StrategyEngine.js`（`SELL_PASS_GATE_IDS` 经 core）、测试 |
| 5 | `src/market-analysis/profit-lock-exit.js`（114） | 全量 | `PROFIT_LOCK_HIGH_TIER_MIN_MCAP=15`(L38)、`PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC=90`(L39)、`PROFIT_LOCK_TIER_MCAP_KEY='mcapPeakBnb'`(L41)、`PROFIT_LOCK_LEGACY_TIER_MCAP_KEY='marketCap'`(L43)、`PROFIT_LOCK_DRAWDOWN_KEY='drawdownFromHighestSinceLastBuy'`(L44)、`PROFIT_LOCK_MCAP_TIERS`(L45-51)、`buildProfitLockCondition`(L63-65)、`isProfitLockExitCondition`(L69-73)、`profitLockTierBasis`(L76-79)、`PROFIT_LOCK_SELL_LEGS`(L82-100)、`tierClause`(L54-60) | `sell-gate-layer.js`(L111、L310-325)、`stall-sell-leg.js`(L22)、部署脚本/主包、测试 |
| 6 | `src/market-analysis/dip-bounce-exit.js`（50） | 全量 | `DIP_BOUNCE_EXIT_BUY_TYPE='late_pit_shakeout_reclaim'`(L19)、`DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT=-10`(L20)、`DIP_BOUNCE_EXIT_MAX_HOLD_SEC=1800`(L21)、`DIP_BOUNCE_EXIT_CONDITION`(L23-25)、`DIP_BOUNCE_EXIT_SELL_LEG`(L27-42) | `sell-gate-layer.js`(L112、L330-332)、部署脚本/主包、测试 |
| 7 | `src/market-analysis/premise-fail-exit.js`（50） | 全量 | `PREMISE_FAIL_EXIT_CONDITION`(L24)、`PREMISE_FAIL_EXIT_SELL_LEG`(L27-45)（依赖 `entry-premise.PREMISE_FAIL_FACTOR='entryPremiseFailed'`） | 主包卖腿末位、部署脚本、测试 |
| 8 | `src/market-analysis/high-profit-no-backing-exit.js`（85） | 全量 | `HIGH_PROFIT_NO_BACKING_EXIT`(L34-39)、`HIGH_PROFIT_NO_BACKING_EXIT_CONDITION`(L41-44)、`HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG`(L46-67)、`isHighProfitNoBackingExitCondition`(L73-78) | 主包卖腿末位、部署脚本、测试（**故意不接入 `sell-gate-layer`**，测试 B1 源码锁） |
| 9 | `src/market-analysis/stall-restart.js`（106） | 全量 | `SR_STALL_MIN_SEC=60`(L44)、`SR_EXIT_MIN_BNB=0.03`(L46)、`SR_EXIT_MAX_SEC=2`(L48)、`SR_EARLY_WALLETS_MIN=12`(L50)、`SR_HOLDER_DUST_BNB=0.015`(L52)、`SR_HOLDERS_MIN=6`(L54)、`SR_RETENTION_MIN=0.55`(L56)、`SR_ATH_MAX_PCT=ACT_STAGE_HOT_MIN_ATH_VS_PCT`(L58=80)、`SR_VOL_MAX_BNB=5`(L60)、`evaluateStallRestart`(L69-100) | `cheat-snapshot.js`（产出 **9 个 `stallRestart*` 键** + `burstLastGapSec` + `athVsLaunchPct`（共 11 个输入键）+ 用 `SR_HOLDER_DUST_BNB` 折换算样持仓者）、`CheatCheckService.actFrontRoute`（`restart_exempt`）、`cheat-state-builder`（不消费）、测试 |
| 10 | `src/market-analysis/participant-profile.js`（134） | 全量（纯聚合）+ 服务挂点契约 | `PARTICIPANT_PROFILE_VERSION='PP1'`(L28)、`BOT_TAGS`(L30)、`SMALL_LOSER_MIN_USD=-2000`(L31)、`YOUNG_MAX_AGE_DAYS=30`(L32)、`DEFAULTS={topN:10,minBuyBnb:0.01}`(L34-37)、`selectTopBuyers`(L40-56)、`median`(L59-63，内部)、`aggregateParticipantProfile`(L72-126) | `BuyPointCheckService._participantProfile`(L709-732，灰度 `fourmemeWs.buyPointCheck.participantProfile.enabled` 缺省 false，回测 `_persist=false` 跳过)、测试 |
| 11 | `src/market-analysis/sell-point-type-router.js`（557） | **仅运行时策略消费**（分类本体归 `point-type-routing` spec；常量已归 `fa-shared-constants.md` §7） | `resolveSellPointTypePolicyOverride`(L435-457)、`effectiveSellPointTypePolicy`(L460-466)、`effectiveSellPointTypeActive`(L483-491)、`classifySellPointType`(L503-536)、`SELL_POINT_TYPES`(L176-250) 的 policy 字段 | `sell-gate-layer.js`(L109、L714)、`AbstractTradingEngine.js`(L2924-2934)、测试 |
| 12 | `src/market-analysis/mm-shape-monitor.js`（169） | **仅门层消费契约**（全量已在 `fa-pure-monitors.md` §5） | `MM_SHAPE_BROKEN_MIN_SEC=3`、`isMmShapeExemptBuyType`、`isMmDownsideExitLeg` | `sell-gate-layer.js`(L115、L348-350、L589) |
| 13 | `src/market-analysis/entry-small-sell-bundle-exit.js`（76） | **仅门层消费契约**（全量已在 `fa-shared-constants.md` §8） | `isEntrySmallSellBundleExitCondition`、`ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION` | `sell-gate-layer.js`(L113、L337) |
| 14 | `src/trading-engine/core/stall-sell-leg.js`（仅常量） | 仅引用 `STALL_SIGNATURE_FACTOR='idleSecSinceLastSubstantialTick'`(L27)；**该常量尚未在 `richer-core` 导出面**——`stall-sell-leg` 归属待 Lead 落定（建议 `richer-core` 或 `richer-strategy` 单点提供，由 `richer-analysis` 引用，不得复制字面量） | — | `factor-sell-filter.js`(L100)、`sell-gate-layer.js`(L108) |
| 15 | `src/trading-engine/core/entry-premise.js`（仅常量） | 仅引用 `PREMISE_FAIL_FACTOR='entryPremiseFailed'`(L29)；**尚未在 `richer-core` 导出面**；`entry-premise` 按 Lead 裁定归 `richer-strategy`（M3），由 `richer-analysis` 引用其常量 | — | `premise-fail-exit.js`(L21) |

### 1.2 矩阵 / 台账 / 测试映射

- `pointtype-arm-matrix.json`：
  - `sellPointTypes`（7 条，SPT8，全部 `active:true`）：`market_maker_loss`、`mega_cap`、`ultra_cap`、`high_cap`、`mid_cap`、`low_cap`、`normal`。
  - `sellPolicyValueDomain`：`famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/spikeExempt` 各 `['skip']`（对象维度 `stallQuietHold`/`activityHold` 由 `validatePolicyDims` 另行校验）。
  - `sellCapLines`、`stallQuietHoldDefaults`、`activityHoldDefaults`、`marketMakerBuyTypes`（13 项，见 `fa-shared-constants.md` §4）。
  - `pointTypes` 中**无任何类型** 携带 `tpaCheck:'active'`（基线实测：`pointTypes.filter(t => 'tpaCheck' in (t.policy||{})).length === 0`）→ **TPA 门在注册表缺省下处于 dormant（`tpaCheck` 缺键=skip）**；`tpaCheck` 是 `point-type-router` policy 的显式激活维度（`tpaCheck: ['active']`，`_test_tpa_gate.cjs` E6 源码锁），激活后由统一门层链序 `['fp','tpa','af','cheat','bp']` 消费。
  - 门臂/因子键：本 spec 不自造新门臂码；读取的 FA 因子键（供 `richer-fa` 键集交叉核对）包括：`profitPercent`、`currentVsLaunchPct`、`peakProfitPct`、`chg5Pct`、`chg30Pct`、`sinceLastFamousBigBuySec`、`recentFamousSellBnb`、`famousCopyWalletCircPct`、`sinceLastFamousAnyBuySec`、`sinceEntryFamousNearLaunchBuyBnb`、`sinceLastSmartBigBuySec`、`recentSmartSellBnb`、`smartCopyWalletCircPct`、`sinceLastSmartAnyBuySec`、`smartBigPosRemainPct`、`machineNetBuy180`、`boughtByPointType`、`blockGapLe1Pct64`、`idleSecSinceLastSubstantialTick`、`fallLegSecAfterEntry`、`fallLegDepthPctAfterEntry`、`fallLegSecFlexAfterEntry`、`fallLegDepthPctFlexAfterEntry`、`fallLegSec`、`fallLegDepthPct`、`entryActTotalBnb30s`、`drawdownFromHighestSinceLastBuy`、`actTotalBnb30s`、`entryWeakZhuangShape`、`mcapPeakBnb`、`marketCap`、`tokenAgeSec`、`mmShapeBrokenSec`、`peakProfitPct`、`tokenAgeAtMcap40Sec`、`entryPremiseFailed`、`famousLifetimeBuyBnb`、`secSinceEntrySmallSellBundle`、`tokenAgeAt...`（SPT 分类用 `marketCap`/`tokenAgeAtMcap40Sec`/`boughtByPointType`/`profitPercent`）。
- `test-matrix.json` 对应条目（全部 `pending-triage`）：`tpa_gate`、`tpa_conviction`、`factor_sell_filter`、`sell_gate_layer`、`sell_point_type_router`、`profit_lock_exit`、`high_profit_no_backing_exit`、`weak_zhuang_system`、`stall_restart`、`participant_profile`、`entry_small_sell_bundle_exit`、`mm_shape_monitor`、`backtest_tpa_tick_time`、`wallet_profile_builder`、`wallet_scorer`。基线本地实测（2026-12-24，`perl -e 'alarm 180; exec @ARGV' node test/<file>`）：见 §6.1。
- `ledger.json`：`analysis.snapshots-tpa`（含 `tpa-gate.js`/`tpa-conviction.js`/`stall-restart.js`/`cheat-snapshot.js`/`buy-point-snapshot.js`/`act-stage.js`）；`analysis.point-type-router`（含 `sell-point-type-router.js`）；`strategy.sell-point-type-router`（`richer-strategy`）；`core.fa-shared-leaves`（含 `mm-shape-monitor.js`、`entry-small-sell-bundle-exit.js`、`sell-point-type-router.js#constants`）。**未列入 ledger 的本 spec 文件**：`factor-sell-filter.js`、`sell-gate-layer.js`、`profit-lock-exit.js`、`dip-bounce-exit.js`、`premise-fail-exit.js`、`high-profit-no-backing-exit.js`、`participant-profile.js` → O-1。

---

## 2. 输入 / 输出契约总览

### 2.1 共用表示

- `Tick`（内存/回放 tick 对象）字段（按各模块读取面）：`token_address:string`、`trade_type:'buy'|'sell'|other`、`trader_address:string|null`、`sender_address:string|null`、`bnb_amount:number|string|null`、`token_amount:number|string|null`、`price_usd:number|string|null`、`price_bnb:number|string|null`、`block_time:ISO string|number|undefined`、`timestamp:number`（回放 tick 可能有，落表行没有）、`block_number:number`、`price_outlier?:boolean`、`outlier?:boolean`、`wallet?:string`（预处理可选，见 §3.1.2）、`log_index:number`、`tx_hash:string`。
- **钱包口径**：统一 `wallet = t.wallet || t.sender_address || t.trader_address || null`（`tpa-conviction`）/ `t.sender_address || t.trader_address`（`tpa-gate` 索引）/ `String(r.sender_address || r.trader_address || '').toLowerCase()`（`participant-profile`）。三者对「sender 非空取 sender，sender NULL 回落 trader」一致；`participant-profile` 额外 lowercase 并在 `selectTopBuyers` 产出的 wallet 已是小写（`profiles` 查询键也小写）。
- `Factors`（FA 因子表）按模块读取键集合（见 §1.2）；缺失键读取为 `undefined`；FA 投影约定「无证据=null、有证据零值=0」在模块侧一律按 JS 原式判断（例如 `isNum(null)=false`）。
- `Leg`（触发卖腿）：引擎装载形状 `{id, name, condition: AST 对象 | string, conditionText?: string, sellKind?: 'detection'|null, passGate?: string|null, ...}`；手构/重放形状可为 `condition: string`。`legConditionText(leg)`：`leg==null → null`；`typeof leg.condition === 'string' → leg.condition`；`typeof leg.conditionText === 'string' → leg.conditionText`；否则 `null`。
- `Map` 类输入在 fixture 中编码为 `{ "$jsMap": [[k,v], ...] }`（Rust harness 保序）；输出中 `Map` 不出现（除 `_gmgnShareStats` 返回对象）。

### 2.2 各模块错误/输出形状速查

| 函数 | 返回形状（成功） | 失败/异常方向 | 缺失/空值语义 |
|---|---|---|---|
| `resolveTpaLines(cfg)` | `{scoreThr:number, ratioThr:number}` | 非有限数 throw `[TpaGate] tpaGate.lines.<k> 非法（=<raw>，须有限数值）` | `cfg`/`lines` 假值→defaults；单键 null/undefined→默认 |
| `evaluateTpaGate(input)` | 门段对象（§3.2.1） | **可 throw**：`convictionEnabled` 时透传 `evaluateConvictionGate` 的 `convictionLines` 校验异常（`[TpaConviction] ...`，见 §3.2.1）；`input.lines` 本身不校验 | `status:'assessed'` 恒；`pass === !hit` 不变式 |
| `buildTpaGateRow(activation, tpa)` | 门行对象（§3.2.1） | 无 | `tpa=null`/未算→`value:null,code:null,hit:false,blocked:false` |
| `buildTpaFactorsSnapshot(tpa)` | 34 键段或 `null` | 无 | `tpa==null || status!=='assessed'` → `null` |
| `resolveConvictionConfig(cfg)` | 规范化对象（§3.1.1） | 非法 throw `[TpaConviction] ...` | `enabled` 仅字面 `false` 关闭 |
| `computeConviction(p)` | 完整结果或 `{model,version,available:false,reason}` | 配置非法 throw | 5 种 unavailable reason（§3.1.2） |
| `computeWalletHistoryQuality(p)` | `{available,reason,score,counted,excluded,hit2x,tokens,bestMultiple}` | 配置非法 throw；`getTokenTicks`/`getTokenCategory` 内 try/catch 降级 | 4 种 unavailable reason |
| `aggregateWalletHistoryQuality(items)` | `{score,top3Score,holderCount,holdersWithHistory}` | 无（非数组→空数组） | `score` 0 / `top3Score` null |
| `evaluateConvictionGate(conviction, lines)` | `{hit,code,metric,value,thr}` | `lines` 非法 throw | `conviction` 非 available → hit false |
| `normalizeFactorSellFilterConfig(raw)` | `{normalized}` 或 `{error}` | 形状非法返回 `{error}`（不 throw） | 缺段/enabled:false → `{normalized:null}` |
| `judgeFactorSellFilter(cfg, factors, leg)` | `{blocked,rule,info}`（info 37/43 键两形状，§3.3.3） | 无 | `cfg`/`famousHold` 缺失 → `{blocked:false,rule:null,info:null}` |
| `resolveSellGateActivation(policy)` | 6 键激活表 | 无 | 空 policy→前四门 active、两对象维度 skip |
| `evaluateSellGateArms(cfg,factors,leg,policy)` | 判据+证据对象（§3.4.2） | 无（条件段缺席有守卫） | `cfg` 缺段→证据 false |
| `decideSellGateLayer({cfg,factors,leg,policy})` | `{pass,rule,primary,activation,rows,summary}` | 无 | `!cfg.famousHold`→过滤门全 config_off |
| `judgeSellGateLayer(cfg,factors,leg,activeById,policyById)` | **恒 5 键** `{blocked,rule,info,pointType,gateLayer}` | 条件求值异常→分类不命中（fail-safe） | 无 famousHold 段且非检测腿→早退仍返回 5 键（`pointType:null, gateLayer:null` 均在；对照：引擎包装层早退才是 3 键 `{blocked,rule,info}`） |
| `evaluateStallRestart(d)` | `{hit,legs,fail}` | 无 | `d`=null → legs 11 键全 null；`d`=0/false/''/NaN（falsy 非 null）→ legs 11 键=该 falsy 原值；`d`=undefined/{} / truthy 原语（5/'abc'）→ legs 11 键值均为 `undefined`（JSON 序列化为 `{}`，§3.6.5） |
| `selectTopBuyers(rows, opts)` | `Array<{wallet,bnb}>` | `opts===null` → TypeError 读 `topN`；`rows` 为 truthy 不可迭代（`{}`/数字）→ TypeError `(tickRows || []) is not iterable` | `rows` falsy（null/undefined/false/0/`''`）→ `[]`；truthy 字符串按字符迭代（每字符 `trade_type` undefined → `[]`）；§3.6.6 |
| `aggregateParticipantProfile(top,profiles,opts)` | 观察键段（§3.6.6） | `opts===null` → TypeError 读 `nowSec` | `top` falsy→空；空输入返回 selected/profiled=0 等 |

---

## 3. 算法与判据（逐模块逐分支）

### 3.1 `tpa-conviction.js`（conviction-v1 内核，纯函数）

#### 3.1.1 常量与配置解析（L51-125）

常量精确值（Node `require` 实测）：

```js
TPA_CONVICTION_VERSION = 'TC1'
TPA_CONVICTION_MODEL = 'conviction-v1'
DEFAULT_CONVICTION_LINES = Object.freeze({
  zhuangStrengthThr: 65, retailWillingnessThr: 60, convictionThr: 60, zhuangDumpLine: 0.8,
}) // 恰线：strength/willingness/conviction 为 <=，dumped 为严格 <（见 §3.1.5）
DEFAULT_WALLET_HISTORY_CONFIG = Object.freeze({
  enabled: true, excludeCategories: Object.freeze(['wash', 'high_mcap_wash', 'pump_dump']),
})
DEFAULT_CONVICTION_CONFIG = Object.freeze({
  enabled: true, zhuangTopN: 3, bigSharePct: 5, retailCountRef: 15,
  top3BuyBnbRef: 2, recentWindowSec: 30, minTickBnb: 0.001,
  lines: DEFAULT_CONVICTION_LINES, walletHistory: DEFAULT_WALLET_HISTORY_CONFIG,
})
```

- `_assertNum(name, v, {min=-Infinity, max=Infinity, integer=false})`（L79-84）：若 `typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))` → throw：
  `[TpaConviction] ${name} 非法（=${v}，须${integer ? '整数' : '有限数值'}${min !== -Infinity ? ' ≥'+min : ''}${max !== Infinity ? ' ≤'+max : ''}）`
  - `-Infinity` 默认值不打印；`min`/`max` 用 JS `String(number)` 格式化（`0.000001` 打印 `0.000001`）。
  - 返回 `v`。
- `_resolveLines(src)`（L86-95）：`s = (src && typeof src === 'object') ? src : {}`；`pick(k) = s[k] != null ? Number(s[k]) : DEFAULT_CONVICTION_LINES[k]`；逐键 assert：
  - `zhuangStrengthThr` min 0 max 100；`retailWillingnessThr` min 0 max 100；`convictionThr` min 0 max 100；`zhuangDumpLine` min 0.000001 max 1。
  - 注意 `Number('65')` 会转成 65 并通过；`Number('x')`→NaN→throw 且文案 `=NaN`。
- `_resolveWalletHistoryConfig(src)`（L101-108）：`s = (src && typeof src === 'object') ? src : {}`；`ex = s.excludeCategories !== undefined ? s.excludeCategories : DEFAULT_WALLET_HISTORY_CONFIG.excludeCategories`；若 `!Array.isArray(ex) || ex.some(x => typeof x !== 'string' || !x)` → throw `[TpaConviction] conviction.walletHistory.excludeCategories 非法（=${JSON.stringify(ex)}，须字符串数组）`。返回 `{enabled: s.enabled !== false, excludeCategories: [...ex]}`。
  - 实测：`excludeCategories: null` → `=null` throw；`['']` → throw；`[]` 合法（不剔任何类别）。
- `resolveConvictionConfig(cfg)`（L110-125）：`src = (cfg && typeof cfg === 'object') ? cfg : {}`；`d = DEFAULT_CONVICTION_CONFIG`；`num(k) = src[k] != null ? Number(src[k]) : d[k]`；
  - `enabled: src.enabled !== false`（**只有字面 `false` 关**；`enabled:null`→`true`，实测确认）。
  - `zhuangTopN` min 1 integer=true；`bigSharePct` min 0.000001 max 100；`retailCountRef` min 1（非整数允许）；`top3BuyBnbRef` min 0.000001；`recentWindowSec` min 0.001；`minTickBnb` min 0；`lines: _resolveLines(src.lines)`；`walletHistory: _resolveWalletHistoryConfig(src.walletHistory)`。
  - 返回对象的键序：`enabled, zhuangTopN, bigSharePct, retailCountRef, top3BuyBnbRef, recentWindowSec, minTickBnb, lines, walletHistory`。
  - 测试锚：`_test_tpa_conviction.cjs` A1-A3、F5（`excludeCategories` 非法/disabled）。

#### 3.1.2 `computeConviction({tokenTicks, netTokens, asOfMs, config})`（L175-327）

辅助函数（L127-163）：
- `_tickTs(t)`：`typeof t.timestamp === 'number' && Number.isFinite(t.timestamp) ? t.timestamp : (t.block_time != null ? (Number.isFinite(Date.parse(t.block_time)) ? Date.parse(t.block_time) : null) : null)`。注意优先 `timestamp`（可为 0/负数，只要有限），否则 `Date.parse` ISO；两者皆不可得 → `null`。
- `_walletOf(t)`：`t.wallet || t.sender_address || t.trader_address || null`（空串/0 等假值继续回落）。
- `_tickPrice(t)`：`u = Number(t.price_usd)`；`Number.isFinite(u) && u > 0 → u`；否则 `b = Number(t.price_bnb)`；有限且 >0 → `b`；否则 `0`。
- `_clamp01(x) = Math.max(0, Math.min(1, x))`；`_r1(x)=Math.round(x*10)/10`、`_r2=Math.round(x*100)/100`、`_r3=Math.round(x*1000)/1000`、`_r4=Math.round(x*10000)/10000`；`_avg(xs)` 只对 `typeof x === 'number' && Number.isFinite(x)` 求均值，空则 `null`。

执行顺序与精确判据：
1. `cfg = resolveConvictionConfig(config)`（**先解析配置**：即使后续早退，非法配置也 throw）。
2. `base = {model:'conviction-v1', version:'TC1', available:false, reason:null}`。
3. `!Array.isArray(tokenTicks) || tokenTicks.length === 0` → `{...base, reason:'no_token_ticks'}`。
4. `asOf = Number.isFinite(asOfMs) && asOfMs > 0 ? asOfMs : null`；`asOf == null` → reason `'no_as_of_ms'`。
5. `netTokens` 归一：`Map` 直接用；`Array` → `new Map(netTokens)`；plain object → `new Map(Object.entries(netTokens))`；其它（null/数字/字符串）→ reason `'no_net_tokens'`。
6. 账本循环（遍历 `tokenTicks` 原序）：
   - `if (!t) continue;`
   - `ts = _tickTs(t)`；`ts == null || ts > asOf` → skip（**`ts === asOf` 计入**）。
   - `bnb = Number(t.bnb_amount) || 0`；`if (bnb < cfg.minTickBnb) continue`（尘 tick：`<` 严格；负/0 在 `minTickBnb>0` 时被剔；`minTickBnb=0` 时 0 计入、负值仍 <0 被剔）。
   - `w = _walletOf(t)`；`!w` → skip。
   - `tok = Number(t.token_amount) || 0`。
   - 取/建 `ledger.get(w)`：`{bTok:0,sTok:0,bBnb:0,sBnb:0,bCnt:0,sCnt:0}`（**在判 `trade_type` 之前创建**：非 buy/sell 行也会建出全 0 条目并记 `preTicks++`，但其 `bTok=0` 后续被散户过滤、`holdFrac` 不看）。
   - `t.trade_type === 'buy'`：`bTok += tok; bBnb += bnb; bCnt++`；`if (ts >= asOf - cfg.recentWindowSec*1000) { recentBuyBnb += bnb; recentBuyers.add(w); }`（**`windowStart` 闭区间**）。
   - `t.trade_type === 'sell'`：`sTok += tok; sBnb += bnb; sCnt++`；`if (ts >= windowStart) recentSellBnb += bnb;`
   - 循环末尾 `preTicks += 1`（**所有通过 above 过滤的 tick，不论 side**）。
   - `preTicks === 0` → `{...base, reason:'no_ticks_in_window'}`。
7. 持仓者：遍历 `netMap`（插入序）；`net = Number(netRaw)`；`Number.isFinite(net) && net > 0` 入 `holders.push({address, net})`；空 → reason `'no_positive_holders'`；`holders.sort((a,b)=> b.net - a.net)`（JS 稳定排序）；`sumNet = Σ net`。
8. 派生纯函数：
   - `holdFracOf(address)`：`o = ledger.get(address)`；`!o || !(o.bTok > 0) → null`；否则 `_clamp01((o.bTok - o.sTok)/o.bTok)`（注意未 clamp 前可能负值 → clamp 0；卖出多于买入不会 >1）。
   - `shareOf(h)`：`sumNet > 0 ? h.net/sumNet : 0`。
9. 庄侧：
   - `top = holders.slice(0, cfg.zhuangTopN)`（降序前 N）；`topSet`。
   - `big = holders.filter(h => shareOf(h) >= cfg.bigSharePct/100)`（**恰线含**）。
   - `top1HoldFrac = holdFracOf(holders[0].address)`；
   - `top3HoldFracAvg = _avg(top.map(h => holdFracOf(h.address)))`（null 被 `_avg` 过滤）；
   - `bigHoldFracAvg = _avg(big.map(h => holdFracOf(h.address)))`；
   - `retentionVals = [top1HoldFrac, top3HoldFracAvg, bigHoldFracAvg].filter(finite number)`；
   - `retention = retentionVals.length ? _clamp01(_avg(retentionVals)) : 1`（无任何留存证据 → 1，fail-open 不判庄走）；
   - `top3BuyBnbSum = top.reduce((s,h)=> s + ((ledger.get(h.address)?.bBnb) || 0), 0)`（顺序累加）；
   - `commitment = _clamp01(top3BuyBnbSum / cfg.top3BuyBnbRef)`；
   - `zhuangStrength = _r1(100 * (0.5*retention + 0.5*commitment))`；
   - 注意：`top3SharePct` 是 `top`（`zhuangTopN` 个，缺省 3）的 share 之和，不是恒 3 个。
10. 散户侧（遍历 `ledger` 插入序）：
    - 跳过 `topSet.has(w)` 或 `!(o.bTok > 0)`。
    - `retailBuyers++`；`net = o.bTok - o.sTok`；`net > 0 → retailBuyersHold++`；`retailBuyTok += o.bTok`；`retailNetTok += net`；`retailBuyBnb += o.bBnb`；`retailSellBnb += o.sBnb`。
    - `retailHolders = holders.filter(h => !topSet.has(h.address)).length`（注意：以 **faState 净持仓者** 计数，与 ledger 的 `retailBuyers` 不同源）。
    - `retailRetention = retailBuyTok > 0 ? _clamp01(retailNetTok / retailBuyTok) : 0`。
    - `retailBreadth = Math.min(1, retailHolders / cfg.retailCountRef)`。
    - `buyerHoldRate = retailBuyers > 0 ? retailBuyersHold / retailBuyers : 0`。
    - `recentActivity = recentBuyBnb + recentSellBnb`；`recentSellRatio = recentActivity > 0 ? recentSellBnb / recentActivity : 0`。
    - `recentBuyersStillHold`：遍历 `recentBuyers`（Set 插入序），`o = ledger.get(w)`，`o && (o.bTok - o.sTok) > 0` 计数。
    - `recentHoldRate = recentBuyers.size > 0 ? still / size : null`。
    - `retailWillingness = _r1(100 * (0.4*retailRetention + 0.2*retailBreadth + 0.2*buyerHoldRate + 0.2*(1 - recentSellRatio)))`。
    - `convictionScore = _r1(0.5*zhuangStrength + 0.5*retailWillingness)`（**用已 r1 的两个值再算**）。
11. 输出（可用时）键与舍入逐字段：
```json
{
  "model":"conviction-v1","version":"TC1","available":true,"reason":null,
  "tickCount":"preTicks","holderCount":"holders.length",
  "zhuang":{"topN":cfg.zhuangTopN,
    "top1SharePct":_r2(100*shareOf(holders[0])),
    "top3SharePct":_r2(100*Σtop shareOf),
    "bigCount":big.length,
    "top1HoldFrac":_r4(top1HoldFrac) 或 null,
    "top3HoldFracAvg":_r4(top3HoldFracAvg) 或 null,
    "bigHoldFracAvg":_r4(bigHoldFracAvg) 或 null,
    "retention":_r4(retention),
    "top3BuyBnbSum":_r4(top3BuyBnbSum),
    "commitment":_r4(commitment),
    "strength":zhuangStrength},
  "retail":{"holderCount":retailHolders,"buyerCount":retailBuyers,
    "buyersStillHold":retailBuyersHold,"buyerHoldRate":_r4(buyerHoldRate),
    "buyBnb":_r2(retailBuyBnb),"sellBnb":_r2(retailSellBnb),
    "retention":_r4(retailRetention),"breadth":_r4(retailBreadth),
    "recentWindowSec":cfg.recentWindowSec,
    "recentBuyBnb":_r2(recentBuyBnb),"recentSellBnb":_r2(recentSellBnb),
    "recentSellRatio":_r4(recentSellRatio),
    "recentBuyers":recentBuyers.size,"recentBuyersStillHold":recentBuyersStillHold,
    "recentHoldRate":recentHoldRate==null?null:_r4(recentHoldRate),
    "willingness":retailWillingness},
  "zhuangStrength":zhuangStrength,"retailWillingness":retailWillingness,"convictionScore":convictionScore
}
```
- 注意 `zhuang.strength` 与顶层 `zhuangStrength` 同值；`retail.willingness` 与顶层 `retailWillingness` 同值。
- 返回对象键序如源码（`model, version, available, reason, tickCount, holderCount, zhuang, retail, zhuangStrength, retailWillingness, convictionScore`）；unavailable 返回只有 `model,version,available,reason` 四键（外加顺序同 base）。

**Node 实测（`/tmp/tpa_probe/probe.cjs`，夹具 = `_test_tpa_conviction.cjs` SCENARIO_TICKS）**：
- ticks：A buy 1000@+10s、A sell 200@+30s、B buy 600@+11s、C buy 400@+12s、D buy 300@+45s、E buy 500@+40s、E sell 500@+50s、F buy 200@+20s、F sell 100@+55s、G buy 0.0001 dust@+59s、A buy 5000@+70s(asOf 后)；`ASOF=T0+60000`；`NET={A:800,B:600,C:400,D:300,F:100}`。
- 输出关键值：`tickCount:9, holderCount:5`；`zhuang.top1SharePct:36.36, top3SharePct:81.82, bigCount:4, top1HoldFrac:0.8, top3HoldFracAvg:0.9333, bigHoldFracAvg:0.95, retention:0.8944, top3BuyBnbSum:1, commitment:0.5, strength:69.7`；`retail.holderCount:2, buyerCount:3, buyersStillHold:2, buyerHoldRate:0.6667, buyBnb:0.5, sellBnb:0.26, retention:0.4, breadth:0.1333, recentBuyBnb:0.4, recentSellBnb:0.38, recentSellRatio:0.4872, recentBuyers:2, recentBuyersStillHold:1, recentHoldRate:0.5, willingness:42.3`；`zhuangStrength:69.7, retailWillingness:42.3, convictionScore:56`。
- 反证（`_test_tpa_conviction.cjs` B2-B5）：G 抬到 0.002 → `retail.buyerCount=4, recentBuyers=3, recentBuyBnb=0.4`（0.402 → `_r2` 0.4）；只 A 买 1000 + net `{A:1000,X:50}` → `top1HoldFrac=1, top3HoldFracAvg=1, bigCount=1, strength=62.5`（retention 1 / commitment 0.25 → 100*(0.5+0.125)）；空/全 asOf 后/全尘/无正持仓/asOf=null/net=null → `available:false` + 对应 reason（顺序：`no_token_ticks` → `no_as_of_ms` → `no_net_tokens` → `no_ticks_in_window` → `no_positive_holders`）。

#### 3.1.3 `computeWalletHistoryQuality({walletTicks, getTokenTicks, getTokenCategory, asOfMs, currentTokenAddress, config})`（L344-402）

1. `cfg = resolveConvictionConfig(config).walletHistory`（**先解析整个 conviction 配置**；config 可传 `{walletHistory: ...}` 或整段）。
2. `base = {available:false, reason:null, score:0, counted:0, excluded:0, hit2x:0, tokens:0, bestMultiple:1}`。
3. `!cfg.enabled` → `{...base, reason:'disabled'}`。
4. `!Array.isArray(walletTicks) || !walletTicks.length` → `'no_wallet_ticks'`。
5. `asOf = Number.isFinite(asOfMs) && asOfMs > 0 ? asOfMs : null`；null → `'no_as_of_ms'`。
6. `typeof getTokenTicks !== 'function'` → `'no_token_ticks_accessor'`（`getTokenCategory` 可选）。
7. 首次买入（`first = Map<token,{ts,price}>`）遍历 `walletTicks`：
   - `!t || t.trade_type !== 'buy'` skip；`ts=_tickTs(t)`；`ts == null || ts > asOf` skip；
   - `tok = t.token_address`；`!tok || tok === currentTokenAddress` skip（当前代币不计）；
   - `price = _tickPrice(t)`；`!(price > 0)` skip；
   - `prev = first.get(tok)`；`if (!prev || ts < prev.ts) first.set(tok,{ts,price})`（**同 ts 保留先遇到者**；更新更早 ts 时保持 Map 原插入位置）。
8. 遍历 `for (const [tok, f] of first)`（插入序）：
   - `getTokenCategory` 非函数或抛错 → `cat=null`；`cat && excl.has(cat)` → `excluded++`，continue（`excl = new Set(cfg.excludeCategories)`）。
   - `series = getTokenTicks(tok)`（try/catch 抛错→null）；非非空数组 → continue（此 token 不计入 counted/excluded）。
   - `maxP = 0`；遍历 `series`：`!st` skip；`ts=_tickTs(st)`；`ts==null || ts < f.ts || ts > asOf` skip（**`[f.ts, asOf]` 闭区间**）；`st.price_outlier === true || st.outlier === true` skip（**严格 `true`**；truthy 非布尔不计为 outlier）；`p=_tickPrice(st)`；`p > maxP` 更新。
   - `!(maxP > 0)` → continue；`mult = maxP / f.price`；`counted++`；`if (mult > 1) score += Math.log2(mult)`（**严格 >1**）；`if (mult >= 2) hit2x++`；`if (mult > best) best = mult`。
9. 返回：`{available:true, reason:null, score:_r3(score), counted, excluded, hit2x, tokens:first.size, bestMultiple:_r2(best)}`。
- Node 实测（§F1）：3 个 5x → `score:6.966, counted:3, hit2x:3, tokens:3, bestMultiple:5`；5 个 2x → `score:5, counted:5, hit2x:5, bestMultiple:2`；5 个 1x → `score:0, counted:5, hit2x:0, bestMultiple:1`。F2：wash/high_mcap_wash/pump_dump 三 10x 剔 → `excluded:3, counted:1, score:3.322, hit2x:1`。F4：outlier 1e-6 不计 → `score:2.322`（log2 5）。F3：asOf 后 10x 不计 → `score:1`；当前代币不计 → `tokens:1`。

#### 3.1.4 `aggregateWalletHistoryQuality(items)`（L409-427）

- `arr = Array.isArray(items) ? items : []`。
- `sumNet=0, ws=0, sum3=0, ws3=0, withHist=0`；`for i in 0..arr.length-1`：
  - `it = arr[i] || {}`；`net = Number(it.netTokens) || 0`；`if (!(net > 0)) continue`（**跳过但仍占原始索引 `i`**）；
  - `sc = Number(it.score) || 0`；`if ((Number(it.counted) || 0) > 0) withHist++`；
  - `sumNet += net; ws += sc*net; if (i < 3) { sum3 += net; ws3 += sc*net }`（top3 = 数组前 3 个**位置**中 net>0 的项，前面被跳过的非正项会占位 → 可能少于 3 个）。
- 返回：`{score: sumNet>0 ? _r3(ws/sumNet) : 0, top3Score: sum3>0 ? _r3(ws3/sum3) : null, holderCount: arr.length, holdersWithHistory: withHist}`。
- Node 实测（F6 / probe `aggregateWH`）：`[{100,10,1},{100,0,0},{100,5,2},{100,1,1}]` → `{score:4, top3Score:5, holderCount:4, holdersWithHistory:3}`。

#### 3.1.5 `evaluateConvictionGate(conviction, lines)`（L436-457）

1. `ln = _resolveLines(lines)`（**先解析**；非法 lines 即使 conviction unavailable 也 throw）。
2. `!conviction || conviction.available !== true` → `{hit:false, code:null, metric:null, value:null, thr:null}`。
3. 取 `z = conviction.zhuang || {}`、`r = conviction.retail || {}`、`hf = z.top1HoldFrac`。
4. 顺序判定（首个命中返回 `{hit:true, code, metric, value, thr}`）：
   1. `typeof hf === 'number' && Number.isFinite(hf) && hf < ln.zhuangDumpLine` → `code:'zhuang_dumped', metric:'top1HoldFrac', value:hf, thr:ln.zhuangDumpLine`（**严格 <**；`hf === 0.8` 不命中；`hf=-Infinity` 因 finite 检查不命中）。
   2. `typeof conviction.zhuangStrength === 'number' && conviction.zhuangStrength <= ln.zhuangStrengthThr` → `'weak_zhuang','zhuangStrength', value: conviction.zhuangStrength, thr`（**无 finite 检查**：`-Infinity <= 65` → 命中；NaN 比较 false；`=== 65` 命中）。
   3. `typeof r.willingness === 'number' && r.willingness <= ln.retailWillingnessThr` → `'low_retail_willingness','retailWillingness', value:r.willingness`。
   4. `typeof conviction.convictionScore === 'number' && conviction.convictionScore <= ln.convictionThr` → `'low_conviction','convictionScore', value`。
   5. 否则 `{hit:false, code:null, metric:null, value:null, thr:null}`。
- 实测：标准场景 → `low_retail_willingness`（42.3 ≤ 60）；`top1HoldFrac:0.7999` → `zhuang_dumped`；`0.8` → pass；`zhuangStrength:65` 命中 / `65.1` 不；`willingness:60` 命中 / `60.1` 不；`convictionScore:60` 命中 / `60.1` 不；全低 → `zhuang_dumped`（优先级 dumped > weak > low_retail > low_conviction，C7）；NaN 全不中（probe）；`zhuangStrength:-Infinity` 命中 `weak_zhuang` 且 `value` 为 `-Infinity`（JSON 序列化会显示 null，fixture 须 `$jsNumber`）。

---

### 3.2 `tpa-gate.js`（TPA 门：纯函数核 + 内存 service + 门层接线）

#### 3.2.1 纯函数核

**`DEFAULT_LINES = Object.freeze({scoreThr: 2, ratioThr: 0.3})`（L66）**

**`resolveTpaLines(cfg)`（L72-83）**
- `src = (cfg && cfg.lines) || {}`；`scoreThr = src.scoreThr != null ? Number(src.scoreThr) : 2`；`ratioThr = src.ratioThr != null ? Number(src.ratioThr) : 0.3`。
- `!Number.isFinite(scoreThr)` → throw `` `[TpaGate] tpaGate.lines.scoreThr 非法（=${src.scoreThr}，须有限数值）` ``（注意文案用**原始 `src.scoreThr`**，不是转换后的值）。ratio 同构 `ratioThr`。
- 实测：`{}`→`{scoreThr:2,ratioThr:0.3}`；`{lines:{scoreThr:'1.5'}}`→`{scoreThr:1.5, ratioThr:0.3}`；`{lines:{scoreThr:'x'}}`→error `...（=x，须有限数值）`；`ratioThr:Infinity`→throw（`_test_tpa_gate.cjs` A1/A1b）。

**`evaluateTpaGate(input)`（L93-170）**
- `lines = input.lines || DEFAULT_LINES`（**不合并 defaults**：传 `{}` 则原样输出 `{}` 且用 `{}` 判 legacy：`score <= undefined` 恒 false）。
- 解构 `{score, ratio, ratioInfinite, gmgnExempt} = input`。
- **legacy 判定始终计算（观察/回滚）**：
  - `legacyHit=false, legacyCode=null`；
  - `if (gmgnExempt)`（JS truthy）→ `legacyCode='gmgn_exempt'`；
  - `else if (score != null && score <= lines.scoreThr)` → `legacyHit=true; legacyCode='low_score'`；
  - `else if (!ratioInfinite && ratio != null && ratio <= lines.ratioThr)` → `legacyHit=true; legacyCode='low_zhuang_ratio'`。
  - 恰线 `<=`；`ratio=∞`（ratioInfinite true）不 hit；null 不 hit（A2/A2b）。
- **conviction 判定**：
  - `convictionInput = input.conviction || null`；
  - `convictionEnabled = !!(convictionInput && input.convictionEnabled !== false)`（有 conviction 且开关非字面 false；`convictionEnabled` 缺省 undefined 时为 true；无 conviction 时即使 enabled=true 也走 legacy，实测确认）；
  - `convictionLines = input.convictionLines || DEFAULT_CONVICTION_LINES`；
  - 若 `convictionEnabled`：`gmgnExempt` truthy → `hit=false, code='gmgn_exempt'`；否则 `dec = evaluateConvictionGate(convictionInput, convictionLines)` 取 `hit=dec.hit, code=dec.code`。
  - 否则 `hit=legacyHit, code=legacyCode`。
- 输出（键序如源码 L132-169）：
```text
status:'assessed', pass:!hit, hit, code,
model: convictionEnabled ? 'conviction-v1' : 'legacy',
legacyHit: legacyHit, legacyCode: legacyCode,
conviction: convictionInput || null,
convictionLines: convictionEnabled ? convictionLines : null,
zhuangStrength: c && c.zhuangStrength != null ? c.zhuangStrength : null,
retailWillingness: ..., convictionScore: ...,
walletHistory: input.walletHistory || null,
score: score != null ? score : null,
ratio: ratio != null ? ratio : null,
ratioInfinite: !!ratioInfinite,
walletHoldingPct: input.walletHoldingPct != null ? … : null,
zhuangScore/retailScore/newWalletScore/neutralScore/minZR/gapZR/zhuangPct/newWalletPct/retailPct/neutralPct:
  z[x] != null ? z[x] : null,
zhuangHolderCount: z.holderCount != null ? z.holderCount : 0,
gmgnUserPct: input.gmgnUserPct != null ? … : null,
gmgnExempt: gmgnExempt ? 1 : 0,
holdersAnalyzed: input.holdersAnalyzed != null ? … : 0,
topHoldersSummary: input.topHoldersSummary || [],
durationMs: input.durationMs != null ? … : null,
asOfMs: input.asOfMs != null ? … : null,
lines,
```
- 关键实测：`D2`（conviction 通过而 legacyHit=true）→ `hit:false, code:null, model:'conviction-v1', legacyHit:true, legacyCode:'low_score', pass:true`；`D3` gmgnExempt 即使 conviction 检出 → `hit:false, code:'gmgn_exempt'`；`enabled=false` 且传 conviction 时模型 legacy、`convictionLines:null`，但 `conviction` 原对象与 `zhuangStrength/retailWillingness/convictionScore` 仍从 `c` 透传（probe4 实测）；无 conviction 时 `model:'legacy', conviction:null, convictionLines:null`。
- **throw 语义（QA B4）**：`convictionEnabled` 时调用 `evaluateConvictionGate(convictionInput, convictionLines)`，后者先 `_resolveLines(lines)` 做 fail-fast 校验——非法 `convictionLines` 会从 `evaluateTpaGate` **向外 throw** `[TpaConviction] conviction.lines.<k> 非法（=...，须有限数值 ...）`。实测 `evaluateTpaGate({lines:DEFAULT_LINES, conviction:{available:true}, convictionLines:{zhuangStrengthThr:'x'}, score:5, ratio:5})` → throw `[TpaConviction] conviction.lines.zhuangStrengthThr 非法（=NaN，须有限数值 ≥0 ≤100）`。仅当 `conviction` 缺失或 `convictionEnabled === false` 时不进入校验；`TpaGateService.evaluate` 外层 try/catch 会把它转成 `{status:'fail', reason, lines}`（不能反推纯函数不抛）。Value 入口 fixture 须用 `$jsThrow` 覆盖。
- **`convictionLines` 传 `{}` 的行为（QA N12）**：`{}` 为 truthy → `evaluateTpaGate` 输出 `convictionLines:{}`（**不补默认**），但 `evaluateConvictionGate` 内部 `_resolveLines({})` 按 defaults 判定；`buildTpaGateRow` 的 `line` 用 `convLines = tpa.convictionLines || DEFAULT_CONVICTION_LINES` 得 `{}` → 阈值显示 `undefined`（实测 line：`庄强度 ≤ undefined ∨ 散户意愿 ≤ undefined ∨ 综合意愿 ≤ undefined ∨ 最大持仓留存 < undefined（庄已出货）`），value 正常。fixture 锁该行为。

**`buildTpaGateRow(activation, tpa)`（L178-226）**
- `activated = activation === 'active'`；`assessed = !!(tpa && tpa.status === 'assessed')`；`hit = !!(assessed && tpa.hit)`；`isConviction = !!(tpa && tpa.model === 'conviction-v1')`；
- `lines = (tpa && tpa.lines) || DEFAULT_LINES`；`convLines = (tpa && tpa.convictionLines) || DEFAULT_CONVICTION_LINES`；
- `line`：conviction 全文 `` `庄强度 ≤ ${convLines.zhuangStrengthThr} ∨ 散户意愿 ≤ ${convLines.retailWillingnessThr} ∨ 综合意愿 ≤ ${convLines.convictionThr} ∨ 最大持仓留存 < ${convLines.zhuangDumpLine}（庄已出货）` ``；legacy 全文 `` `score ≤ ${lines.scoreThr} ∨ ratio ≤ ${lines.ratioThr}` ``。
- `value`：
  - `assessed` + `isConviction`：`c = tpa.conviction || {}`；`c.available === true` → `fmt(v,d=1) = (v == null ? 'null' : Number(v).toFixed(d))`；`hf = c.zhuang && c.zhuang.top1HoldFrac`；value = `` `庄强度 ${fmt(zhuangStrength)} / 散户意愿 ${fmt(retailWillingness)} / 综合 ${fmt(convictionScore)} / 最大持仓留存 ${fmt(hf, 2)} / holders ${tpa.holdersAnalyzed}` ``；否则 value = `` `conviction 不可用(${c.reason || 'unknown'}，fail-open 放行) / holders ${tpa.holdersAnalyzed}` ``。
  - `assessed` + legacy：`scoreDisp = tpa.score == null ? 'null' : Number(tpa.score.toFixed(2))`；`ratioDisp = tpa.ratioInfinite ? '∞' : (tpa.ratio == null ? 'null' : Number(tpa.ratio.toFixed(2)))`；value = `` `score ${scoreDisp} / ratio ${ratioDisp} / holders ${tpa.holdersAnalyzed}` ``（注意 `Number(toFixed(2))` 去掉尾零，如 1.20 → 1.2）。
  - `assessed` 后 `code = tpa.code`。
  - `tpa && tpa.status === 'insufficient_data'` → value `'数据不足（fail-open 放行）'`, code `'insufficient_data'`。
  - `tpa && tpa.status === 'fail'` → value `'计算失败（fail-open 放行）'`, code `'fail'`。
  - 其它（null/未算）→ value/code 保持 null。
- 返回恒定 11 键：
```js
{ category:'participation', id:'tpa_position', group:'tpa', source:'gate',
  label:'TPA·持仓因子门', value, line, hit, activated, blocked: hit && activated, code }
```
- 实测（probe）：conviction hit 行 `value:"庄强度 69.7 / 散户意愿 44.1 / 综合 56.9 / 最大持仓留存 1.00 / holders 6"`、`line:"庄强度 ≤ 65 ∨ 散户意愿 ≤ 60 ∨ 综合意愿 ≤ 60 ∨ 最大持仓留存 < 0.8（庄已出货）"`、`hit:true, activated:true, blocked:true, code:"low_retail_willingness"`；legacy `value:"score 1.2 / ratio null / holders 5"`；`tpa=null` → `value:null,code:null,hit:false,activated:true,blocked:false`；insufficient → `code:'insufficient_data'`；fail（activation skip）→ `value:'计算失败（fail-open 放行）', code:'fail', activated:false`；conviction unavailable → `value:"conviction 不可用(no_token_ticks，fail-open 放行) / holders 3"`, `code:null`。
- `五态` 测试锚：`_test_tpa_gate.cjs` A3（assessed-hit/pass/skip、insufficient、fail、null）。

**`buildTpaFactorsSnapshot(tpa)`（L235-282）**
- `!tpa || tpa.status !== 'assessed'` → `null`。
- 否则返回 **34 键**（顺序如下）：
```text
TPAPre_tokenScore: tpa.score
TPAPre_zhuangRetailRatio: tpa.ratio
TPAPre_zhuangRetailRatioInfinite: tpa.ratioInfinite ? true : false
TPAPre_zhuangScore / TPAPre_retailScore / TPAPre_newWalletScore / TPAPre_neutralScore
TPAPre_minZR / TPAPre_gapZR
TPAPre_zhuangPct / TPAPre_newWalletPct / TPAPre_retailPct / TPAPre_neutralPct
TPAPre_zhuangHolderCount: tpa.zhuangHolderCount (缺省 0)
TPAPre_walletHoldingPct: tpa.walletHoldingPct
TPAPre_gmgnUserPct: tpa.gmgnUserPct
TPAPre_gmgnExempt: tpa.gmgnExempt
TPAPre_retention: null
TPAPre_asofRelFirst: null
TPAPre_analyzeDurationMs: tpa.durationMs
TPAPre_convictionModel: tpa.model || 'legacy'
TPAPre_zhuangStrength: != null ? v : null
TPAPre_retailWillingness: != null ? v : null
TPAPre_convictionScore: != null ? v : null
TPAPre_zhuangHoldRetentionPct: conviction.zhuang.retention != null ? Number((retention*100).toFixed(1)) : null
TPAPre_zhuangCommitBnb: conviction.zhuang.top3BuyBnbSum != null ? v : null
TPAPre_top1HoldFrac: conviction.zhuang.top1HoldFrac != null ? v : null
TPAPre_retailHoldRetentionPct: conviction.retail.retention != null ? Number((retention*100).toFixed(1)) : null
TPAPre_retailHolders: conviction.retail.holderCount != null ? v : null
TPAPre_retailSellRatioPct: conviction.retail.recentSellRatio != null ? Number((ratio*100).toFixed(1)) : null
TPAPre_walletHistoryScore: walletHistory && walletHistory.available === true ? walletHistory.score : null
TPAPre_walletHistoryTop3Score: ...top3Score
TPAPre_walletHistoryHolders: ...holdersWithHistory
TPAAnalyzed: 1
```
- 实测 `tpaConvSnap`（§probe）：`TPAPre_zhuangHoldRetentionPct:90`（0.9→90）、`TPAPre_retailHoldRetentionPct:40`、`TPAPre_retailSellRatioPct:30`、`TPAPre_retention:null`、`TPAPre_asofRelFirst:null`、`TPAAnalyzed:1`；legacy 快照同样含全部 34 键（新 convicton 三字段为 null、`TPAPre_convictionModel:'legacy'`）。
- 测试锚：`_test_tpa_gate.cjs` A4（旧 21 键全集）；`_test_tpa_conviction.cjs` D6（新键值）、F7（walletHistory 三键）。

**`DEFAULT_CONFIG`（L289-320）与 `mergeConfig(exp)`（L323-350）**
- `DEFAULT_CONFIG` 精确：
```js
{
  profileLookbackDays: 14, walletProfileCacheTtlMs: 600000, maxHoldersToAnalyze: 20,
  lines: { scoreThr: 2, ratioThr: 0.3 },
  walletScore: { enabled: false, strategy: 'v1', topN: 20, topNMode: 'all' }, // 无 params 键
  gmgnFilter: { enabled: false, exemptPct: 60 },
  conviction: DEFAULT_CONVICTION_CONFIG,
  liveTicksPreloadMinutes: 0, liveTicksPreloadMaxMinutes: 1440, liveTicksRetainHours: null,
}
```
- `mergeConfig(exp)`：`!exp || typeof exp !== 'object'` → `{...DEFAULT_CONFIG}`（浅拷贝；`conviction` 为 frozen 默认对象引用）。否则 `merged = {...DEFAULT_CONFIG, ...exp}`，再：
  - `exp.walletScore === null` → `merged.walletScore = null`；
  - `exp.walletScore !== undefined`（且非 null）→ `merged.walletScore = {...DEFAULT_CONFIG.walletScore, ...exp.walletScore, params: {...DEFAULT_CONFIG.walletScore.params, ...(exp.walletScore.params || {})}}`（默认无 params → 展开 undefined 得 `{}`；只在 exp 提供 params 时新对象含 params，或 exp 有 walletScore 对象但无 params → `params:{}`）；
  - `exp.gmgnFilter !== undefined` → `{...DEFAULT_CONFIG.gmgnFilter, ...exp.gmgnFilter}`（`gmgnFilter:null` 展开 null 无属性 → 默认对象）；
  - `exp.conviction === null` → `{...DEFAULT_CONVICTION_CONFIG, enabled:false}`；
  - `exp.conviction !== undefined`（非 null）→ `{...DEFAULT_CONVICTION_CONFIG, ...exp.conviction, lines: {...DEFAULT_CONVICTION_CONFIG.lines, ...((exp.conviction && exp.conviction.lines) || {})}}`。
  - **注意 `exp.lines` 无子键合并**：顶层 spread 直接替换 `merged.lines = exp.lines`（但 `resolveTpaLines` 会按缺失键回默认，于是 `{lines:{scoreThr:1}}` → 有效 `{scoreThr:1, ratioThr:0.3}`；probe `mergeLines` 可见 `merged.lines` 原样 `{scoreThr:1}`）。
- 实测：`mergeConfig({conviction:null})` → `conviction.enabled:false` 其余默认保留（probe `mergeConfigNullConv`）；`mergeConfig({walletScore:null})` → `walletScore:null`（**见 O-3：后续 evaluate 会因 `scoreTokenFromHolders` 读 `null.strategy` 抛错 → status:'fail' fail-open**，probe3 实测 reason `"Cannot read properties of null (reading 'strategy')"`）。

#### 3.2.2 `TpaGateService` 构造与内存索引

**构造（L373-419）**
- `config = mergeConfig(expConfig)`；`_lines = resolveTpaLines(config)`；`_convictionConfig = resolveConvictionConfig(config.conviction)`；`_profileLookbackDays = config.profileLookbackDays`；`_cacheTtlMs = config.walletProfileCacheTtlMs`；`_maxHolders = config.maxHoldersToAnalyze`。
- `_walletScore = config.walletScore`；`_walletScoreEnabled = !!(config.walletScore && config.walletScore.enabled)`；`_walletScoreParams = _walletScoreEnabled ? config.walletScore.params : null`。
- `_gmgnFilter`：初始 null；仅当 `config.gmgnFilter && config.gmgnFilter.enabled === true` 时：`pct = Number(config.gmgnFilter.exemptPct)`；`!Number.isFinite(pct) || pct < 0 || pct > 100` → throw `` `[TpaGate] tpaGate.gmgnFilter.exemptPct 非法（=${config.gmgnFilter.exemptPct}，须 0-100）` ``；否则 `{enabled:true, exemptPct:pct}`。`enabled:'true'`/其它脏值 → 保守关（null）。
- 缓存/索引：`_walletProfileCache = Map<address,{ts,profile}>`；`_tokenProfileCache = Map<token,normalized|null>`；`_walletTicksPreloaded=null`；`_tokenTicksPreloaded=null`；`_liveTicksBufferStartMs=null`。
- `_liveTicksPreloadMinutes = config.liveTicksPreloadMinutes != null ? Number(...) : 0`；`_liveTicksPreloadMaxMinutes = ... : 1440`；`_liveTicksRetainHours = config.liveTicksRetainHours != null ? Number(...) : null`；若非 null 且 `!Number.isFinite || <= 0` → throw `` `[TpaGate] tpaGate.liveTicksRetainHours 非法（=${config.liveTicksRetainHours}，须正数小时或 null 不裁）` ``。
- `_liveTicksTrimmedRows = 0`；`_fetchTicksPreBufferN = 0`。
- 模块级 `_logger = deps.logger || null`（**不实例级**——多个实例共享 logger；Rust 建议按实例注入 logger，记录此差异）；`_alignClassifiedAsOf = !!deps.alignClassifiedAsOf`（仅回测传 true）。

**`setWalletTicksIndex(ticks)`（L435-467）**
- `!Array.isArray(ticks) || !ticks.length` → 两个索引置 null，返回 `0`。
- 遍历 ticks 原序：
  - `t.block_time == null` → `noBlockTime++`；
  - `t.token_address` truthy → push 到 `tidx.get(token)`（保持序）；
  - `w = t.sender_address || t.trader_address`；`!w` continue；push 到 `idx.get(w)`。
- `noBlockTime > 0` → log warn（文案含 `setWalletTicksIndex: ${noBlockTime}/${ticks.length} 行 tick 缺 block_time——这些行会被钱包画像的 as-of 截窗全部过滤（T266 事故形状；回测引擎须先 ensureTicksBlockTime）`）。
- 赋值两索引，返回 `idx.size`（**钱包数**，不是 ticks 数）。
- 测试锚：`_test_tpa_gate.cjs` B4（3 钱包计数、双 null 丢弃、空数组回 null）；`_test_backtest_tpa_tick_time.cjs` D2（缺 block_time 只告警计数不改写）。

**`initWalletTicksBuffer()`（L477-481）**：两索引设为空 Map；`_liveTicksBufferStartMs = Date.now()`（Rust 注入 clock）。

**`ingestWalletTick(tick)`（L491-504）**：
- 若 `!_walletTicksPreloaded` → 直接 return（no-op）。
- `tick && tick.token_address` → 若 `_tokenTicksPreloaded` 为 null 则建 Map，push tick 到 token 数组。
- `w = tick?.sender_address || tick?.trader_address`；`!w` return；push tick 到钱包数组。
- 注意：使用 `tick?.` 可选链；`tick` 为 null 时不会抛。
- 口径：喂入的是 collector `_tickBuffer` 落表行（含尘 tick），**不是** FA processTick 过滤后的 tick；分组键 sender||trader（二期口径）。

**`trimWalletTicksBuffer(nowMs = Date.now())`（L520-555）**
- `_liveTicksRetainHours == null` → `null`；
- `_walletTicksPreloaded == null || _liveTicksBufferStartMs == null` → `null`（回测索引/web 不裁）。
- `cutoffMs = nowMs - retainHours*3600000`；`cutoffMs <= _liveTicksBufferStartMs` → `{rows:0, wallets:0}`（不推进起点、不裁 token 索引）。
- `tsOf(t)`：`t == null → NaN`；`typeof t.timestamp === 'number' && Number.isFinite(t.timestamp) → t.timestamp`；否则 `new Date(t.block_time).getTime()`。
- 钱包 Map 遍历：`kept = arr.filter(t => tsOf(t) >= cutoffMs)`；`removed = arr.length - kept.length`；`removed === 0` continue（保留原数组引用）；`removedRows += removed`；kept 非空 → `set(w,kept)`，否则 `delete(w)` 且 `removedWallets++`。
- token Map 遍历（若存在）：同款 filter；`kept.length === arr.length` continue；非空 set / 空 delete。**token 索引的删行数与清空条目不累加 `removedRows`/`removedWallets`，即返回的 `rows`/`wallets` 只统计钱包索引**（QA B9 实测：钱包与 token 各 2 行、各裁 1 行 → `{rows:1,wallets:0}`；仅 token 有删行 → `{rows:0,wallets:0}`）。
- `_liveTicksBufferStartMs = Math.max(_liveTicksBufferStartMs, cutoffMs)`（**单调推进**）。
- `_liveTicksTrimmedRows += removedRows`；若 removedRows>0 或 removedWallets>0 记 info log；返回 `{rows: removedRows, wallets: removedWallets}`。
- 测试锚：`_test_tpa_gate.cjs` B2（25h 后裁首行、起点推进、二次调用幂等 0、时钟回拨 <起点 0、缺省 null）；`_test_tpa_conviction.cjs` E1（token+钱包索引同裁）。

**`prewarmTokenProfiles(supabase)`（L666-676）**：若 `_walletTicksPreloaded` 空/null → `null`；收集所有 tick 的 `token_address`（Set）；空 → null；调 `preloadTokenProfiles([...tokens], supabase)`；返回 `{tokens:size, cached, ms}`（ms 用 Date.now 差）。
**`preloadTokenProfiles(tokenAddrs, supabase)`（L636-657）**：非数组/空 → 返回当前 cache.size；`missing = tokenAddrs.filter(!has)`；空 → cache.size；`chunks` 每 100 一批；`worker` 并发 ≤8：每批 `resolved = await _queryTokenProfileChunk(batch, supabase)`；`resolved === null`（查询失败）→ **不写 cache**；否则每 token `set(a, _normalizeTokenProfile(resolved.get(a) || null))`（miss 写 null 防重查）；返回 cache.size。

#### 3.2.3 `evaluate({tokenAddress, faState, asOfMs})`（L689-806）

壳层时间：`t0 = Date.now()`；`asOf = Number.isFinite(asOfMs) && asOfMs > 0 ? asOfMs : Date.now()`（实时 null/非法→墙钟；回测传虚拟锚）。外包 `try/catch`，catch → `{status:'fail', reason: String(err?.message || err), lines: this._lines, durationMs: Date.now()-t0}`（**绝不 throw**）。

步骤：
1. `topHolders = _collectTopHolders(faState)`；空 → `{status:'insufficient_data', reason:'no_positive_holders', lines, durationMs}`。
   - `_collectTopHolders`（L816-825）：遍历 `faState._walletNetTokens`（Map，缺失则空）；`net > 0 && !_isGmgnUser(faState, addr)` push `{address, net}`（**保留原值**）；`sort((a,b)=>b.net-a.net)`；`slice(0, this._maxHolders)`（默认 20）。
   - `_isGmgnUser`（L830-833）：`!_gmgnFilter || !addr || !faState._walletRoutedBuyBnb` → false；否则 `(map.get(addr) || 0) > 0`。
2. `metrics = await _computeHolderMetrics(topHolders, faState, asOf)`（L858-881）：
   - `walletProfiles = await _computeWalletProfilesBatch(topHolders, asOf)`（§3.2.4）；
   - `floatTotal = _computeFloatStats(topHolders)` = Σ `{net}`（原值，JS `+`  coercion）；
   - `holdingFactors = _buildHoldingFactors(faState)`：`supply = faState.totalSupply || 0`；`netTokens = (faState.totalBuyTokens || 0) - (faState.totalSellTokens || 0)`；`TPAPre_walletHoldingPct = supply > 0 ? Number((netTokens/supply*100).toFixed(2)) : null`；
   - `walletHoldingPct = holdingFactors.TPAPre_walletHoldingPct`；
   - 逐 profile 补：`p.floatPct = floatTotal > 0 ? Number(((p.netTokens/floatTotal)*100).toFixed(2)) : 0`；`p.isCreator = !!(_creatorAddr && p.address && p.address === _creatorAddr)`（`faState.creatorAddress || null`，**大小写敏感精确等**）；
   - `walletScoreSummary = _computeWalletScores(walletProfiles, holdingFactors)` = `scoreTokenFromHolders(walletProfiles, { walletHoldingPct: holdingFactors?.TPAPre_walletHoldingPct }, this._walletScore, this._walletScoreParams)`（**单一映射点**：scorer 期望 `walletHoldingPct`）；
   - `zhuangRetail = computeZhuangRetail(walletProfiles)`；`zhuangRetailRatio = computeZhuangRetailRatio(zhuangRetail)`。
   - 注意：`_computeWalletProfilesBatch` 开头 `const supabase = this._getClient();` **无条件调用**（即使内存索引/cache 全命中也不碰 `.from`；`_test_tpa_gate.cjs` C 段用 `_getClient` 覆写为 throwingClient 反证零 DB）。
3. GMGN 用户统计（L706-708）：`gmgnUserPct = this._gmgnFilter ? (this._gmgnShareStats(faState)?.gmgnUserPct ?? null) : null`；`gmgnExempt = !!(this._gmgnFilter && gmgnUserPct != null && gmgnUserPct >= this._gmgnFilter.exemptPct)`。
   - `_gmgnShareStats`（L838-851）：`!_walletNetTokens || !_walletRoutedBuyBnb` → `null`；遍历 `_walletNetTokens`：`net <= 0` skip；`posTotal += net`；`(routed.get(addr)||0) > 0` → `gmgnPos += net` 否则 `nonGmgnCount++`；返回 `{nonGmgnCount, gmgnUserPct: posTotal > 0 ? Number(((gmgnPos/posTotal)*100).toFixed(2)) : 0}`。
   - 注意 `exemptPct=0` 时 `gmgnUserPct>=0` 恒真 → 只要 filter 开启且 map 均在即豁免（边界）。
4. `topHoldersSummary = walletProfiles.slice(0, 5).map(p => ({address: p.address ?? null, netTokens: p.netTokens ?? null, floatPct: p.floatPct != null ? p.floatPct : null, score: p.score != null ? p.score : null, className: p.className ?? null, isCreator: !!p.isCreator}))`（只落前 5；`className` 在 `_packProfile` 中不存在 → 恒 null；`holdersAnalyzed = walletProfiles.length`）。
5. conviction（L723-738）：
   - `tokTicks = this._tokenTicksPreloaded ? this._tokenTicksPreloaded.get(tokenAddress) : null`；
   - 无索引/无 ticks → `{model:'conviction-v1', available:false, reason:'no_token_ticks'}`；
   - 否则 `computeConviction({tokenTicks: tokTicks, netTokens: faState._walletNetTokens, asOfMs: asOf, config: this._convictionConfig})`；
   - 任何 throw → `{model:'conviction-v1', available:false, reason: 'conviction_error:' + String(e && e.message || e)}`。
6. walletHistory（L743-782）：
   - `whCfg = this._convictionConfig.walletHistory`；
   - `!whCfg || whCfg.enabled === false || !_walletTicksPreloaded || !_tokenTicksPreloaded` → `{available:false, reason:'disabled_or_no_index', score:null}`；
   - 否则收集 `faState._walletNetTokens` 中 `Number(netRaw)` 有限且 >0 的 `{address,net}`，按 `b.net - a.net` 降序，`slice(0, this._maxHolders)`；
   - 每个 holder：`wTicks = _walletTicksPreloaded.get(address)`；无 ticks → `q={score:0,counted:0}`；否则 `computeWalletHistoryQuality({walletTicks:wTicks, getTokenTicks: tok => _tokenTicksPreloaded.get(tok), getTokenCategory: tok => { const tp=_tokenProfileCache.get(tok); return tp && tp.category ? tp.category : null; }, asOfMs: asOf, currentTokenAddress: tokenAddress, config: {walletHistory: whCfg}})`；
   - `items.push({netTokens: h.net, score: q.score, counted: q.counted})`；`agg = aggregateWalletHistoryQuality(items)`；
   - `walletHistory = {available:true, score: agg.score, top3Score: agg.top3Score, holderCount: agg.holderCount, holdersWithHistory: agg.holdersWithHistory}`；
   - 任何 throw → `{available:false, reason:'wallet_history_error:' + String(e && e.message || e), score:null}`。
7. `ratioInfinite = !Number.isFinite(zhuangRetailRatio)`；返回 `evaluateTpaGate({lines: this._lines, score: walletScoreSummary?.totalScore ?? null, ratio: ratioInfinite ? null : zhuangRetailRatio, ratioInfinite, zhuang: zhuangRetail, walletHoldingPct, gmgnUserPct, gmgnExempt, holdersAnalyzed: walletProfiles.length, topHoldersSummary, durationMs: Date.now()-t0, asOfMs: asOf, conviction, convictionLines: this._convictionConfig.lines, convictionEnabled: this._convictionConfig.enabled, walletHistory})`。
   - **N13**：`computeZhuangRetailRatio` 返回 `null`（`holderCount<=0`）时 `Number.isFinite(null) === false` → `ratioInfinite = true`（不是 false），`ratio` 置 null；Infinity 同理。
- 实测（probe3 默认服务单 holder A 买 2000 asOf+60s）：`{status:'assessed', hit:true, code:'weak_zhuang', score:1.431, ratio:null, ratioInfinite:true, zhuangScore:null, retailScore:null, holdersAnalyzed:1}`（`zhuangStrength:62.5, retailWillingness:20, convictionScore:41.3`，hit weak_zhuang）。
- 实测（`_test_tpa_gate.cjs` D3）：`gmgnFilter:{enabled:true,exemptPct:60}`，A1 直连 400 + A2 路由 3600 → `gmgnExempt:1, code:'gmgn_exempt', gmgnUserPct:90, holdersAnalyzed:1`（top20 取集剔掉 A2）。D5：6 持仓 → `holdersAnalyzed=6`、`topHoldersSummary.length=5`。

#### 3.2.4 `_computeWalletProfilesBatch(holders, asOfTime)`（L1084-1127）

1. `supabase = this._getClient()`（见上）；`results = new Array(holders.length)`。
2. 缓存过滤：for i：`cached = _walletProfileCache.get(h.address)`；`cached && (asOfTime - cached.ts) < _cacheTtlMs` → `results[i] = {...cached.profile, address: h.address, netTokens: h.net}`；否则 `uncachedIdx.push(i)`。全命中 → 直接返回 results（**不碰 ticks/token_profiles**）。
3. `asOfIso = new Date(asOfTime).toISOString()`；`lookbackIso = new Date(asOfTime - profileLookbackDays*86400000).toISOString()`；`ticksMap = await _fetchWalletTicksBatch(supabase, uncachedAddrs, lookbackIso, asOfIso)`。
4. 收集 `ticksMap` 中所有 `token_address` → `allTickTokens`；非空 → `await _fetchTokenProfiles([...tokens], supabase)`（预热 cache）。
5. 对每个 uncached i：`ticks = ticksMap.get(addr) || []`；`built = await _buildProfileFromTicks(ticks, supabase, asOfTime, {cachedOnly:true})`；`profile = _packProfile(built, {source:'realtime'})`；`_walletProfileCache.set(addr, {ts: asOfTime, profile})`；`results[i] = {...profile, address: addr, netTokens: holders[i].net}`。
6. `cache.size > 200000` → `clear()`（每次构造 batch 尾部）。返回 results。

**`_fetchWalletTicksBatch(supabase, addresses, sinceIso, asOfIso)`（L1020-1074）**
- 内存分支（`_walletTicksPreloaded` 非 null）：
  - `sinceMs = new Date(sinceIso).getTime()`；若 `_liveTicksBufferStartMs != null && sinceMs < start` → `_fetchTicksPreBufferN++`，前 5 次及每 100 次 warn（缺口暴露，不回退 DB）。
  - `asOfMs = new Date(asOfIso).getTime()`；
  - 每个地址：`all = map.get(a)`；若 `all` → `f = all.filter(t => { const ms = new Date(t.block_time).getTime(); return ms > sinceMs && ms < asOfMs; })`（**严格开区间；只按 `block_time`；缺 `block_time` 时 `new Date(undefined).getTime()`=NaN → 恒 false 静默过滤 —— T266 事故形状**）；`f.length` 才 `set(a,f)`。
  - 返回 Map。
- DB 分支：按 100 地址批；`.or(and(sender_address.is.null,trader_address.in.(list)),sender_address.in.(list))`、`block_time > sinceIso`、`block_time < asOfIso`、`id > lastId`、`order id asc`、`limit 1000`、`guard < 200`；error throw `fetchWalletTicksBatch 失败 batch@${lastId}: ${page.error.message}`；按 `sender_address || trader_address` 归组；`data.length < 1000` 结束。
- `_fetchWalletTicks`（L983-1008，web 单 holder）：`or(and(sender_address.is.null,trader_address.eq.X),sender_address.eq.X)` + `gt('block_time', sinceIso)` + `lt('block_time', asOfIso)` + `gt id` + `order asc` + limit 1000；guard 200；error throw `fetchWalletTicks 失败 ${address.slice(0,10)}: ...`；返回 rows 数组。

**`_buildProfileFromTicks(ticks, supabase, asOfMs, {cachedOnly=false})`（L1137-1168）**
- `tokens = [...new Set((ticks||[]).map(t => t.token_address).filter(Boolean))]`。
- `cachedOnly`：`tokenProfiles = Map(tokens → _tokenProfileCache.get(a) || null)`；否则 `await _fetchTokenProfiles(tokens, supabase)`。
- `_alignClassifiedAsOf && asOfMs`：对 `tokenProfiles` 每个 `[a,p]`：若 `p`：`visMs = p.categoryVisibleAtMs ?? p.classifiedAtMs`；`visMs != null && visMs > asOfMs` → `tokenProfiles.set(a, null)`（防止回测事后分类前视；老数据无 `categoryVisibleAtMs` 回退 `classifiedAtMs`）。
- `largeTradeBnb = (_walletScoreParams && _walletScoreParams.largeTradeBnb != null) ? _walletScoreParams.largeTradeBnb : 1.0`。
- 返回 `buildProfileFromTicks(ticks, tokenProfiles, {largeTradeBnb, asOfMs})`（外部依赖 B-2，§3.2.7）。

**`_packProfile(built, runtime={})`（L931-969）** — 输出 **30 键**（实测 `Object.keys(_packProfile(...)).length === 30`；`_packProfile` 自建对象，不含 `address`/`netTokens`，由调用方补；`className` 不在其中 → `topHoldersSummary.className` 恒 null）：
- `tokenCount = built.tokenCount ?? built.rawTotal ?? 0`；`isHighFreq = tokenCount >= 200`（`HIGH_FREQ_THRESHOLD=200`，来自 `scripts/shared/wallet-category.js`）。
- 键值：
  - `rawTotal: built.rawTotal ?? tokenCount`；`tokenCount`；
  - `buckets: isHighFreq ? null : (built.buckets ?? null)`；
  - `dustRatio: isHighFreq ? 0 : (built.dustRatio ?? 0)`；`lowRatio`、`lowTinyRatio` 同款（高频置 0）；
  - `badAction: !!built.badAction`；
  - `totalBnb: built.totalBnb ?? 0`；`tickCount: built.tickCount ?? 0`；
  - `aggregatedTradeCount: built.aggregatedTradeCount ?? null`；`avgBnb: built.avgBnb ?? 0`；
  - `buyCount: built.buyCount ?? 0`；`sellCount`；`largeTradeCount`；`effectiveTradeCount`；
  - `tier2CrashBlockSellCount: built.tier2CrashBlockSellCount ?? 0`；`tier2Ratio: built.tier2Ratio ?? null`；
  - `badCount14d: built.badCount14d ?? 0`；`badRatio: built.badRatio ?? 0`；
  - `earlyLargeBuyCount: built.earlyLargeBuyCount ?? 0`；`crashLargeSellCount: built.crashLargeSellCount ?? 0`；
  - `badBuyCount: built.badBuyCount ?? 0`；`badSellCount: built.badSellCount ?? 0`；
  - `badBuyRatio: built.badBuyRatio ?? 0`；`badSellRatio: built.badSellRatio ?? 0`；
  - `avgHoldSeconds: built.avgHoldSeconds ?? 0`；`medianHoldSeconds: built.medianHoldSeconds ?? null`；
  - `firstSeenMs: built.firstSeenMs ?? null`；
  - `source: runtime.source || null`（TPA 恒 `'realtime'`）；`dataThroughMs: null`。
- 注意：`isSniper` 不落字段；`classifyHolder` 侧用 `tokenCount>=300`（scorer 自己的 `ZR_SNIPER_TOKENCOUNT_THR`），`_packProfile` 的 200 仅用于高频率 buckets 置空。两阈值来源不同，勿混。

**`_normalizeTokenProfile(r)`（L1178-1190）**：
- `!r` → null；`p = (r.profile && typeof r.profile === 'object') ? r.profile : {}`；
- `category: r.category || p.category || null`；`flashCrashPeriod: p.flash_crash_period || null`；`violentCrashBlocks: p.violent_crash_blocks || []`；
- `firstTickTime: ftRaw != null ? (typeof ftRaw === 'string' ? Date.parse(ftRaw) : ftRaw) : null`（`ftRaw = p.first_tick_time`）；
- `classifiedAtMs: (r.classified_at || p.classified_at) ? Date.parse(r.classified_at || p.classified_at) : null`；
- `categoryVisibleAtMs: (r.category_visible_at || p.category_visible_at) ? Date.parse(r.category_visible_at || p.category_visible_at) : null`（优先顶层列，再 profile 内）。

**`_queryTokenProfileChunk(batch, supabase)`（L1198-1211）**：`.from('token_profiles').select('token_address,category,profile,classified_at,category_visible_at').in('token_address', batch)`；error → warn 并返回 `null`；否则 `Map`（同 token 保留首个）；PK 唯一。
**`_fetchTokenProfiles(tokenAddrs, supabase)`（L1218-1234）**：`missing = filter(!has)`；每 100 一批查；**查询失败（null）按空 Map 处理 → 整批写 null**（与 preload 的「失败不写」不同，文档化差异）；返回 `Map(token → cache.get(token) || null)`。

**`_computeWalletProfile` / `_fetchAndBuildProfile`（L889-922）**：web 单 holder 路径；TTL 缓存同条件；`_fetchWalletTicks` + `_buildProfileFromTicks(ticks, supabase, asOfTime)`（cachedOnly=false）+ `_packProfile(built,{source:'realtime'})`；`opts.collectBreakdown` 时返回 `{profile, breakdown:{offline:null, inc:built}}`（离线栏恒 null）。

**`trim` 之外 live 预载 `preloadRecentWalletTicks(supabase)`（L569-624）**（DB adapter 契约）：
- `_liveTicksPreloadMinutes < 0` → null；未 init 缓冲 → throw `preloadRecentWalletTicks: 缓冲未初始化（须先 initWalletTicksBuffer）`；无 supabase → throw `preloadRecentWalletTicks: supabase client 未传入`。
- `t0=Date.now(); nowMs=Date.now()`；`sinceMs = minutes>0 ? nowMs - minutes*60000 : nowMs - maxMinutes*60000`；`floorMs = nowMs - maxMinutes*60000`；`sinceMs = max(sinceMs, floorMs)`。
- `COLS='id,trader_address,sender_address,token_address,bnb_amount,price_usd,trade_type,block_time,block_number'`。
- 先查最新 id（`.select('id').order('id',{ascending:false}).limit(1)`；error throw；无行返回 `{rows:0,pages:0,ms:Date.now()-t0,sinceIso}`）。
- `MAX_PAGES=4000`，每页 `.select(COLS).lt('id',lastId).order('id',{ascending:false}).limit(1000)`；error throw；`pages++`；`lastId = data[last].id`；逐行 `bt = new Date(r.block_time).getTime()`；`bt < pageOldest` 更新；`bt >= sinceMs` 收；`pageOldest < sinceMs` → 覆盖完 break；`pageOldest` 追踪 `oldestCoveredMs`。
- `pages >= MAX_PAGES` → warn 并把 `sinceMs = oldestCoveredMs`（窗口收缩如实记录）。
- `rows.sort((a,b)=> new Date(a.block_time)-new Date(b.block_time))`（升序，稳定）；逐行 `ingestWalletTick`；`_liveTicksBufferStartMs = Math.min(start, sinceMs)`；返回 `{rows, pages, ms, sinceIso: new Date(sinceMs).toISOString()}`。

#### 3.2.5 门层 / 引擎接线契约（TPA 段）

- **激活**：`gate-layer.resolveGateActivation(policy)`（gate-layer.js L43-51）：`tpa: p.tpaCheck === 'active' ? 'active' : 'skip'`（缺键/脏值保守 skip；无实验级覆盖，单一入口=registry policy）。`GATE_CHAIN = ['fp','tpa','af','cheat','bp']`（L29）；`tpa` 是 FP 之后、AF 之前的惰性门段。
- **引擎惰性评估**（`src/trading-engine/core/AbstractTradingEngine.js` L2184-2197）：仅当 `activation.tpa === 'active' && GL.fpEffectivePass({activation, prep, fp})`：
  - `tpaSvc` 无 → `tpa = {status:'fail', reason:'tpa_service_absent', lines:null}`；
  - 否则 `try { tpa = await tpaSvc.evaluate({tokenAddress, faState, asOfMs: anchorMs}) } catch (e) { tpa = {status:'fail', reason:String(e?.message||e), lines:null} }`。
  - `anchorMs` = 回测虚拟锚（`null` 实时 → service 内取 clock）。**FP 拒则 TPA 不计算**（`tpa=null`）。
  - **负极约束**：TPA 使用 `TpaGateService` 自有 wallet/token tick 索引（`setWalletTicksIndex`/`initWalletTicksBuffer`/`ingestWalletTick`），**不消费** `prepareGateLayer` 取数与 collector 行环快照（源码注释与调用顺序确认）；M5 接线不得把 TPA 改读门层 pull/行环。
- **决策**（`gate-layer.js` L225-258）：
  - `!fpPass` → `sections.tpaGate = {status:'not_reached'}`；
  - `activation.tpa === 'skip'` → `{status:'policy_pass', policy:'tpaCheck:skip'}`；
  - `tpa.status === 'assessed'` → `tpaGate` 仅投影字段：`status, pass, hit, code, score, ratio, ratioInfinite(bool), zhuangScore, retailScore, newWalletScore, neutralScore, minZR, gapZR, zhuangPct, newWalletPct, retailPct, neutralPct, zhuangHolderCount(缺省0), walletHoldingPct, gmgnUserPct, gmgnExempt(缺省0), holdersAnalyzed(缺省0), durationMs, asOfMs, lines`（**不含 conviction/zhuangStrength/... 与 `legacyHit`**）；`hit===true` → `tpaPass=false`, `primary={gate:'tpa', code: 'tpa_gate_'+tpa.code}`, `reasonText=...`, `statusUpdate={message:'TPA 持仓门拒买: '+tpa.code, reason:primary.code}`；
  - `tpa.status` 为 `insufficient_data`/`fail` → `{status, pass:true, reason}`（fail-open 放行）；
  - 其它/未计算 → `{status:'error', reason:'no_result'}`（fail-open 放行）。
  - 测试锚：`_test_tpa_gate.cjs` E2-E5（`primary.code='tpa_gate_low_score'`、`sections.tpaGate.hit=true`、`actFrontGate.status='not_reached'`、warn/fail-open）。
- **门行**：`buildGateLayerRows`（gate-layer.js L394-405）：仅当 `activation.tpa === 'active'` push `buildTpaGateRow(activation.tpa, tpa)`（`tpa=null` 时也出行，未算态）。
- **留痕落库**（`AbstractTradingEngine.js` L2212-2224）：`metaUpdate = {...dec.sections, gateLayer}`；`tpaSnap = buildTpaFactorsSnapshot(tpa)`；若非 null → `metaUpdate.tpaFactors = tpaSnap`（仅 assessed 写）；`_queueSignalMetadataWrite(signalId, metaUpdate)` 异步写。
- **回测接线**（`BacktestEngine.js` L1081-1089 / L1187 / L1280-1335 附近）：构造 `new TpaGateService(experimentConfig.tpaGate || {}, {logger, alignClassifiedAsOf:true})`；`_isTpaGateActiveForLoad(pointTypes=null)`（L1172-1182）**前置要求 `this._strategyResolved && this._strategyResolved.modules && this._strategyResolved.modules.pointType` 为真**（否则返回 false），随后在 `types = pointTypes || POINT_TYPES` 上用实验级 `this._pointTypeActiveById` 判有效激活（缺省回退 `t.active !== false`），任一激活类型 `policy.tpaCheck === 'active'` 才返回 true；无 → 跳过 `_preloadTpaTokenProfiles` 与钱包索引注入；`_runLoadPipeline` 在 `ensureTicksBlockTime` 后调 `setWalletTicksIndex`（见 `richer-backtest/backtest-engine.md`）；preload token_profiles 用 `_preloadTpaTokenProfiles`。**保证注入前每个 tick 有 `block_time`**（T266 事故）。
- **live 接线**（`FourMemeWssTradingEngine.js` L801-821、L1353、L1745、L1983）：构造 `new TpaGateService(config.tpaGate||{}, {logger})`；`initWalletTicksBuffer()`；`await preloadRecentWalletTicks(supabase)`（失败 warn 不阻断）；`prewarmTokenProfiles(supabase)`（fire-and-forget）；`collector._onTickBuffered = tickRow => this._tpaGateService.ingestWalletTick(tickRow)`；每 5min `trimWalletTicksBuffer()`；stop 时 `destroy()`。
- **`destroy()`（L1272-1278）**：清空两缓存 + 两索引置 null + `_liveTicksBufferStartMs=null`。

#### 3.2.6 TPAPre_* 快照与门层/签名页消费

- `buildTpaFactorsSnapshot` 是 `signals` 页 `tpaFactors` 块与 `PositionAnalysisService`（web）读取的唯一形状；字段全键见 §3.2.1。`TPAAnalyzed` 恒 1（仅 assessed 产出）。
- `buildTpaGateRow` 是 `metadata.gateLayer.rows` 与 `metadata.factorCheck.gates`（门行 `tpa_position`，category=`participation`，`factor-pre-buy-check.FACTOR_GATE_CATEGORY_BY_ID` 映射）共同行源（`_test_tpa_gate.cjs` E1/E7）。

#### 3.2.7 外部依赖接口契约（非本 spec 展开）

- **`wallet-profile-builder.js` `buildProfileFromTicks(ticks, tokenProfiles: Map<token, normalizedProfile|null>, {largeTradeBnb, asOfMs})`**：
  - 输入：`ticks` 为该钱包在 `[asOf - profileLookbackDays, asOf)` 的落表 ticks（内存索引过滤后；`block_time` 必须是可解析 ISO/number，否则该行被 `new Date(t.block_time).getTime()`=NaN 污染）；`tokenProfiles` 键为 `token_address`，值为 `{category, flashCrashPeriod:{peakTime,floorTime,peakPrice,floorPrice}|null, violentCrashBlocks:number[], firstTickTime:number|null, classifiedAtMs, categoryVisibleAtMs}|null`；`largeTradeBnb` 阈值（默认 1.0）；`asOfMs` 数字，用于 `badAction24h` 的 `recentSince = asOfMs - BAD_ACTION_RECENT_MS`。
  - 输出（`buildProfileFromTicks` 实测 **29 键**；`_packProfile` 读取其中 **28 键**——未读 `effectiveTokenCount`——并产出 **30 键**）：`rawTotal, tokenCount, tickCount, totalBnb, aggregatedTradeCount, avgBnb, buyCount, sellCount, largeTradeCount, effectiveTradeCount, effectiveTokenCount, buckets:{total,dust,tiny,small,medium,big}, dustRatio, lowRatio, lowTinyRatio, avgHoldSeconds, medianHoldSeconds, firstSeenMs, badAction, badCount14d, badBuyCount, badSellCount, earlyLargeBuyCount, crashLargeSellCount, badBuyRatio, badSellRatio, badRatio, tier2CrashBlockSellCount, tier2Ratio`（`_test_wallet_profile_builder.cjs` 基线 **103 通过 / 0 失败**，作为权威测试锚；本 spec 不重写其内部逐分支）。
  - 完整语义（金额桶阈值、坏行为分类集合、Tier2 窗口、FIFO 持仓时间、意图聚合 `AVG_AGG_GAP_MS` 等）须由 `wallet-profile-builder.js`（395 行）的权威 spec 落盘——O-2。
- **`wallet-scorer.js`**：
  - `scoreTokenFromHolders(walletProfiles, holdingFactors:{walletHoldingPct}, walletScore:{strategy:'v1',topN,topNMode}, paramsOverride:object|null)`：
    - 对每个 `p` 调 `scoreProfile(p, {strategy: walletScore.strategy, params: {...DEFAULT_PARAMS, ...(paramsOverride||{})}})`；**写回** `p.score, p.scoreBreakdown, p.scoreApprox, p.scoreFallback`；`isCreator && source==='realtime' && tokenCount<=1 && r.score<1.5` → `p.score=1.5`、`p.scoreBreakdown = {...r.breakdown, creatorNewNeutral:true, scoreBefore:r.score}`；
    - `aggregateTokenScore`：`totalScoreAll = Σ(score*floatPct/100)`（`score==null` 跳过）；`topN` rows 按 `floatPct` 降序取前 `walletScore.topN` 后 `totalScoreTopN`；`useTop = walletScore.topNMode==='top'`；`rawScore = useTop ? topN : all`；`lowFloatGate = applyLowFloatPenalty({totalScore: Number(rawScore.toFixed(3)), ...}, {walletHoldingPct}, mergedParams)`（`walletHoldingPct != null && < params.lowFloat.walletHoldingPctThresh` → 若 `totalScore > penaltyCeiling` 则压到 `penaltyCeiling`，`penalized:true, penaltyReason:'low_float'`）；
    - 返回 `{totalScore, totalScoreAll, totalScoreTopN, penalized, penaltyReason, lowFloat:{walletHoldingPct, hit}, topN:[...], scorerVersion:'v1', strategy, topNMode, holderCount, scoredHolderCount, sampleApproxCount, fallbackCount}`；`totalScore` 是 `walletScoreSummary.totalScore` → `evaluateTpaGate.score`。
    - `_test_wallet_scorer.cjs` 基线 **214 通过 / 0 失败**（权威测试锚，O-2 另立 spec 时纳入）。
    - 注意：`walletScore` 为 `null` 时 `walletScore.strategy` 抛 TypeError（O-3）；`paramsOverride`（= `this._walletScoreParams`）为 null 时 `...(null||{})` 安全。
  - `computeZhuangRetail(scoredHolders)`：遍历 `scoredHolders`：`h==null` skip；`fp = +(h.floatPct||0)`；`fp<=0` skip；`h.score==null` skip（`holderCount` 不计）；`bucket = classifyHolder(h)`；累加 `acc[bucket] += fp`、`scoreAcc` 的 `wSum += h.score*fp; w += fp; cnt++`；`zhuang` 桶另按 `zhuangSubtype(h)` 累加 `dust`/`big` 权重。
    - `pct(v) = sum>0 ? Number((v/sum*100).toFixed(2)) : 0`；`wavg(b) = b.w>0 ? Number((b.wSum/b.w).toFixed(3)) : null`；
    - 返回 `{retailPct,newWalletPct,zhuangPct,neutralPct,zhuangDustPct,zhuangBigPct, ratio:Number((acc.zhuang/Math.max(acc.retail,0.01)).toFixed(2)), balance:Number((1-Math.abs(acc.retail-acc.zhuang)/(acc.retail+acc.zhuang+0.01)).toFixed(3)), holderCount, zhuangScore, retailScore, newWalletScore, neutralScore, minZR:(both!=null?Number(Math.min(...).toFixed(3)):null), gapZR:(both!=null?Number((zhuangScore-retailScore).toFixed(3)):null), zhuangScoredCount, retailScoredCount, newWalletScoredCount, neutralScoredCount}`。
    - `classifyHolder`（`wallet-scorer.js` L419/387-440）：四桶互斥优先级 **`new_wallet`（`rawTotal<3`）> `zhuang`（任一 `_zhuangDims` 命中且非 sniper-like）> `retail`（sniper-like `tokenCount>=300` 或 `tc>100`）> `neutral`**；`isCreator` 豁免 sniper-like（`_isSniperLike` 中 `if (p.isCreator) isSniperLike=false`）；`_zhuangDims`：`lowTiny = (p.lowTinyRatio??0) >= 0.5`；`bigDom = (p.buckets ? (p.buckets.big??0)/bucketTotal : 0) > 0.3`；`rush = earlyLargeBuyCount / Math.max(p.buyCount??0,1) >= 0.3 || earlyLargeBuyCount >= 10`；`bucketTotal = b.total != null ? (b.total||1) : ((b.dust||0)+(b.tiny||0)+(b.small||0)+(b.medium||0)+(b.big||0)) || 1`；`subtype = {dust: lowTiny, big: bigDom || rush}`；人工标注集合 `_badActionByHumanSet.has(address)` 非 sniper-like 强制 `zhuang`、sniper-like 强制 `retail`（此集合由引擎启动加载，TPA 单测默认未加载=null）。
  - `computeZhuangRetailRatio(zr)`：`!zr || (zr.holderCount ?? 0) <= 0` → `null`；`retail = zr.retailPct ?? 0`；`zhuangNew = (zr.zhuangPct ?? 0) + (zr.newWalletPct ?? 0)`；`retail > 0 ? zhuangNew/retail : Infinity`。TPA evaluate 中 `ratioInfinite = !Number.isFinite(zhuangRetailRatio)` → `ratio:null, ratioInfinite:true`（典型：只有大户无散户 → Infinity）。
- **O-2**：`wallet-profile-builder.js`（395）与 `wallet-scorer.js`（982）在 `ledger.json` 无条目/无 spec；`test/_test_wallet_profile_builder.cjs`、`test/_test_wallet_scorer.cjs` 亦未圈定归属。Rust 实现 TPA 完整 `evaluate` 与 `TPAPre_*` 旧键必须依赖它们；需 Lead 指定权威 spec/切片（建议 `richer-analysis/wallet-profile-scoring.md`）。

---

### 3.3 `factor-sell-filter.js`（旧卖出过滤模块：对拍基线 + 配置归一化 + info 形状）

定位（L1-95）：T157 起旧判定链；SPT2（T261）起 `sell-gate-layer` 决策核不再直接采用其判定（默认按市值五档 policy 分档）；本模块**一行不改**保留为：
1) `normalizeFactorSellFilterConfig` 配置归一化（引擎 `_initFactorSellFilter` 唯一入口）；
2) `judgeFactorSellFilter` 旧判定（**对拍基线**，`_test_sell_gate_layer` B 段用注入旧管辖 policy 对拍 201,600+400,000 随机帧）；
3) 拦截行 `info` 形状来源（`judgeSellGateLayer` 返回 `legacy.info`，写入 `metadata.factorSellFilter`；`_test_sell_gate_layer` F2/F8）。
4) 常量 `DOWNTREND_CONFIRM_SEC=15`、`DOWNTREND_CONFIRM_DEPTH_PCT=15` 被 `sell-gate-layer` 引用（L166-167，单一来源）。

#### 3.3.1 常量（L116-198）

```js
FACTOR_SELL_FILTER_DEFAULTS = Object.freeze({
  minProfitPct: 50, almostLaunchPct: 10, cheapExitBuyBnb: 0.2,
  maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180,
})
SMART_HOLD_DEFAULTS = Object.freeze({
  maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180, unwoundReleasePct: 20,
})
MACHINE_HOLD_DEFAULTS = Object.freeze({ minNetBuyBnb: 0.2, maxChg30Pct: 0 })
RECOVERY_HOLD_DEFAULTS = Object.freeze({ minPeakProfitPct: 80, maxLaunchPct: 40, minChg5Pct: 0 })
DOWNTREND_CONFIRM_SEC = 15
DOWNTREND_CONFIRM_DEPTH_PCT = 15
MM_LOSS_BROKEN_GAP64_PCT = 75     // 模块私有；与 sell-gate-layer 同值常量（单测行为探针锁两者相等）
MM_LOSS_BROKEN_IDLE_SEC = 55      // 同上
```

#### 3.3.2 `normalizeFactorSellFilterConfig(raw)`（L230-289）

返回 `{normalized}` 或 `{error}`（**错误时无 `normalized` 键**；`raw == null` 与 `enabled===false` 返回 `{normalized:null}` 无 error 键）。校验顺序：
1. `raw == null` → `{normalized:null}`。
2. `typeof raw !== 'object' || Array.isArray(raw)` → error `` `factorSellFilter 必须是对象（键：enabled/famousHold/smartHold/recoveryHold/machineHold），实际 ${JSON.stringify(raw)}` ``。
3. 顶层键仅允许 `enabled/famousHold/smartHold/recoveryHold/machineHold`；否则 error `` `factorSellFilter 未知键 "${k}"（仅支持 enabled/famousHold/smartHold/recoveryHold/machineHold）` ``（按 `Object.keys(raw)` 首个未知键）。
4. `raw.enabled === undefined || raw.enabled === null` → error `'factorSellFilter.enabled 缺失（显式 true 开启；删整段=关）'`。
5. `typeof raw.enabled !== 'boolean'` → error `` `factorSellFilter.enabled 非法值 ${JSON.stringify(raw.enabled)}（须 bool）` ``。
6. `raw.enabled === false` → `{normalized:null}`。
7. `fhRaw = raw.famousHold`：
   - `fhRaw == null`（省略或 null）→ 先归一 smart/recovery/machine（顺序 smart→recovery→machine；任一 error 立即返回），成功则 `{normalized:{enabled:true, famousHold:{...FACTOR_SELL_FILTER_DEFAULTS}, smartHold:sh0.normalized, recoveryHold:rh0.normalized, machineHold:mh0.normalized}}`。
   - `typeof fhRaw !== 'object' || Array.isArray(fhRaw)` → error `` `factorSellFilter.famousHold 必须是对象（minProfitPct/almostLaunchPct/cheapExitBuyBnb/maxSinceBuySec/sellReleaseBnb/releaseNoBuySec），实际 ${JSON.stringify(fhRaw)}` ``。
   - `'arms' in fhRaw`（**键存在即算，即使 undefined**）→ error `'factorSellFilter.famousHold.arms 已退役（T157c 管辖门简化：所有卖出臂统一过门，管辖判定=profitPercent ≥ minProfitPct 本身，不再按腿条件文本圈定）——请删除 arms 键'`。
   - `out = {...FACTOR_SELL_FILTER_DEFAULTS}`；遍历 `Object.entries(fhRaw)`：未知键 → `` `factorSellFilter.famousHold 未知键 "${k}"（仅支持 minProfitPct/almostLaunchPct/cheapExitBuyBnb/maxSinceBuySec/sellReleaseBnb/releaseNoBuySec）` ``；值 `typeof v !== 'number' || !Number.isFinite(v) || v < 0` → `` `factorSellFilter.famousHold.${k} 非法值 ${JSON.stringify(v)}（须有限数 ≥0）` ``；合法 `out[k]=v`。
8. 归一 smart/recovery/machine 同第 7 步早退分支，返回 `{normalized:{enabled:true, famousHold:out, smartHold, recoveryHold, machineHold}}`。

**`_normalizeSmartHold(raw)`（L293-322）**：`raw == null` → `{normalized:{enabled:true, ...SMART_HOLD_DEFAULTS}}`；非对象/数组 → error `` `factorSellFilter.smartHold 必须是对象（enabled/maxSinceBuySec/sellReleaseBnb/releaseNoBuySec/unwoundReleasePct），实际 ${JSON.stringify(raw)}` ``；`out={enabled:true,...defaults}`；遍历：`enabled` 非 bool error `` `factorSellFilter.smartHold.enabled 非法值 ${JSON.stringify(v)}（须 bool）` ``；未知键 error `` `factorSellFilter.smartHold 未知键 "${k}"（仅支持 enabled/maxSinceBuySec/sellReleaseBnb/releaseNoBuySec/unwoundReleasePct）` ``；数值非法（`typeof!=='number'||!finite||v<0`）error `` `factorSellFilter.smartHold.${k} 非法值 ${JSON.stringify(v)}（须有限数 ≥0）` ``；`k==='unwoundReleasePct' && v > 100` → error `` `factorSellFilter.smartHold.unwoundReleasePct 非法值 ${JSON.stringify(v)}（须 0~100；0=关）` ``。
**`_normalizeMachineHold(raw)`（L329-356）**：`raw == null` → `{normalized:{enabled:false,...MACHINE_HOLD_DEFAULTS}}`（**缺省关**）；非对象/数组 → error `` `factorSellFilter.machineHold 必须是对象（enabled/minNetBuyBnb/maxChg30Pct），实际 ${JSON.stringify(raw)}` ``；`out={enabled:true,...defaults}`（**段在场即开**，显式对象含阈值键但无 enabled → enabled=true）；遍历：`enabled` 非 bool error；未知键 error `` `factorSellFilter.machineHold 未知键 "${k}"（仅支持 enabled/minNetBuyBnb/maxChg30Pct）` ``；数值仅 `typeof!=='number'||!finite` → error `` `factorSellFilter.machineHold.${k} 非法值 ${JSON.stringify(v)}（须有限数）` ``（**源码未检查 `<0`**：实测 `{minNetBuyBnb:-1}` 被接受；注释称 ≥0 但代码不拒——见 O-4，须逐字复刻不得私自修正）。
**`_normalizeRecoveryHold(raw)`（L361-389）**：`raw == null` → 默认开 `{enabled:true,...RECOVERY_HOLD_DEFAULTS}`；非对象/数组 error `` `factorSellFilter.recoveryHold 必须是对象（enabled/minPeakProfitPct/maxLaunchPct/minChg5Pct），实际 ${JSON.stringify(raw)}` ``；`out={enabled:true,...}`；遍历：`enabled` 非 bool error；未知键 error `` `factorSellFilter.recoveryHold 未知键 "${k}"（仅支持 enabled/minPeakProfitPct/maxLaunchPct/minChg5Pct）` ``；数值 `typeof!=='number'||!finite` error `` `factorSellFilter.recoveryHold.${k} 非法值 ${JSON.stringify(v)}（须有限数）` ``；`k !== 'minChg5Pct' && v < 0` → error `` `factorSellFilter.recoveryHold.${k} 非法值 ${JSON.stringify(v)}（须 ≥0）` ``（`minChg5Pct` 可为负，其余必须 ≥0）。

#### 3.3.3 `judgeFactorSellFilter(config, factors, leg)`（L415-610）

辅助：`_freshWithin(value,maxSec) = value != null && typeof value === 'number' && Number.isFinite(value) && value <= maxSec`；`_released(recentSell, releaseBnb) = typeof recentSell === 'number' && Number.isFinite(recentSell) && recentSell >= releaseBnb`；`legConditionText(leg)` 同 §2.1。

1. `fh = config && config.famousHold`；`sh = config && config.smartHold`；`rh = config && config.recoveryHold`；`mh = config && config.machineHold`。**`if (!fh) return {blocked:false, rule:null, info:null}`**（注意只缺 famousHold 就早退：即使传入 smartHold 段也忽略）。
2. 因子取值（`factors ? factors.K : undefined`）与 `info` 构造。**`info` 是 37 键 / 43 键两形状（不是固定 44 键）**：
   - **基础 37 键**（L432-467 初始 27 键 + L484-486 三键 + L487 `mmLossBrokenExempt` + L510-513 四键 + L524-525 两键 = 37，始终在场）：
```text
01 profitPercent: pp ?? null
02 sinceLastFamousBigBuySec: sinceLast ?? null
03 recentFamousSellBnb: recentSell ?? null
04 minProfitPct: fh.minProfitPct
05 almostLaunchPct: fh.almostLaunchPct
06 cheapExitBuyBnb: fh.cheapExitBuyBnb
07 sinceEntryFamousNearLaunchBuyBnb: nearBuy ?? null
08 maxSinceBuySec: fh.maxSinceBuySec
09 sellReleaseBnb: fh.sellReleaseBnb
10 sinceLastSmartBigBuySec: smartSinceLast ?? null
11 recentSmartSellBnb: smartRecentSell ?? null
12 smartHoldEnabled: !!(sh && sh.enabled)
13 smartMaxSinceBuySec: sh ? sh.maxSinceBuySec : null
14 smartSellReleaseBnb: sh ? sh.sellReleaseBnb : null
15 stallArmJurisdiction: !!(condText && condText.includes('idleSecSinceLastSubstantialTick'))
16 recoveryHoldEnabled: !!(rh && rh.enabled)
17 peakProfitPct: peakPct ?? null
18 currentVsLaunchPct: curVsLaunch ?? null
19 chg5Pct: chg5 ?? null
20 recoveryMinPeakProfitPct: rh ? rh.minPeakProfitPct : null
21 recoveryMaxLaunchPct: rh ? rh.maxLaunchPct : null
22 recoveryMinChg5Pct: rh ? rh.minChg5Pct : null
23 machineHoldEnabled: !!(mh && mh.enabled)
24 machineNetBuy180: machNet ?? null
25 chg30Pct: chg30 ?? null
26 machineMinNetBuyBnb: mh ? mh.minNetBuyBnb : null
27 machineMaxChg30Pct: mh ? mh.maxChg30Pct : null
28 boughtByPointType: boughtPType ?? null
29 blockGapLe1Pct64: gap64 ?? null
30 idleSecSinceLastSubstantialTick: idleSub ?? null
31 mmLossBrokenExempt: false（随后按判据置 true/false）
32 fallLegSec: factors ? (factors.fallLegSec ?? null) : null
33 fallLegDepthPct: factors ? (factors.fallLegDepthPct ?? null) : null
34 fallLegSecAfterEntry: fallSec ?? null
35 fallLegDepthPctAfterEntry: fallDepth ?? null
36 downtrendJurisdiction: bool（随后写入，L524）
37 downtrendConfirmedExempt: bool（随后写入，L525）
```
   - **仅在管辖内追加 6 键**（L564-566 写 famous 两键+releaseNoBuySec；L582-584 写 smart 两键+smartReleaseNoBuySec；顺序见下）→ **共 43 键**（下文步骤 6 的 `ppGoverned || curVsGoverned` 为真、未在 L540-548 提前 return 时才追加）：
```text
38 famousCopyWalletCircPct: famousCirc ?? null        (L564)
39 sinceLastFamousAnyBuySec: sinceAnyBuy ?? null     (L565)
40 releaseNoBuySec: fh.releaseNoBuySec               (L566)
41 smartCopyWalletCircPct: smartCirc ?? null        (L582)
42 sinceLastSmartAnyBuySec: smartAnyBuy ?? null     (L583)
43 smartReleaseNoBuySec: sh ? sh.releaseNoBuySec : null (L584)
```
   - **非管辖（`!ppGoverned && !curVsGoverned`）→ 37 键**（缺以上 6 键；包括非管辖但 `recovery_hold` 命中时，仍只 37 键）；**Rust 输出必须保留「6 键缺失」而非补 null**。实测：`judgeFactorSellFilter(normalize({enabled:true}).normalized, {profitPercent:20, currentVsLaunchPct:9}, null)` → `Object.keys(info).length === 37`；`{...currentVsLaunchPct:10}` → `43`；`{profitPercent:20,currentVsLaunchPct:9,peakProfitPct:97,chg5Pct:6.2}` → `blocked:true, rule:'recovery_hold', info 37 键`；`judgeSellGateLayer(CFG, {marketCap:10, profitPercent:20, currentVsLaunchPct:5, sinceLastFamousBigBuySec:5, recentFamousSellBnb:0}, null)` → `blocked:true, rule:'famous_hold', pointType:'mid_cap', info 37 键`。
3. `mmLossBrokenExempt`：`isMarketMakerBuyType(boughtPType) && typeof pp === 'number' && Number.isFinite(pp) && pp < 0 && ((typeof gap64 === 'number' && Number.isFinite(gap64) && gap64 < 75) || (typeof idleSub === 'number' && Number.isFinite(idleSub) && idleSub >= 55))`；`info.mmLossBrokenExempt = mmLossBrokenExempt`（true 时写 true，否则保持 false）。
4. `downtrendLegSignature = !!(condText && condText.includes('fallLegSec'))`；`downtrendConfirmedExempt = finite(pp) && pp <= 0 && finite(fallSec) && fallSec >= 15 && finite(fallDepth) && fallDepth >= 15`（**只用 `fallLegSecAfterEntry`/`fallLegDepthPctAfterEntry`，不支持 flex 键**）；`info.downtrendJurisdiction = downtrendLegSignature || downtrendConfirmedExempt`；`info.downtrendConfirmedExempt = ...`。
5. `recoveryHit = false`；`if (rh && rh.enabled && !info.stallArmJurisdiction)`：`finite(peakPct) && peakPct >= rh.minPeakProfitPct && finite(curVsLaunch) && curVsLaunch <= rh.maxLaunchPct && finite(chg5) && chg5 > rh.minChg5Pct`。
6. 管辖：
   - `ppGoverned = typeof pp === 'number' && Number.isFinite(pp) && pp >= fh.minProfitPct`；
   - `curVsGoverned = typeof curVsLaunch === 'number' && Number.isFinite(curVsLaunch) && curVsLaunch >= fh.almostLaunchPct`；
   - `if (!ppGoverned && !curVsGoverned)` → `recoveryHit ? {blocked:true, rule:'recovery_hold', info} : {blocked:false, rule:null, info}`（**独立管辖**；不管辖也带 37 键 info 留痕——不含后 6 键，T257o 锁）。
7. `famousCheapExit = fh.cheapExitBuyBnb > 0 && finite(nearBuy) && nearBuy >= fh.cheapExitBuyBnb && finite(recentSell) && recentSell > 0`。
8. `famousStateHit = fh.releaseNoBuySec > 0 && finite(famousCirc) && famousCirc > 0 && _freshWithin(sinceAnyBuy, fh.releaseNoBuySec)`。
9. `famousHit = !mmLossBrokenExempt && !downtrendJurisdiction && !famousCheapExit && (!_released(recentSell, fh.sellReleaseBnb) || famousStateHit) && (_freshWithin(sinceLast, fh.maxSinceBuySec) || famousStateHit)`。
10. `smartStateHit = !!(sh && sh.enabled && sh.releaseNoBuySec > 0 && finite(smartCirc) && smartCirc > 0 && _freshWithin(smartAnyBuy, sh.releaseNoBuySec))`；
    `smartHit`：`if (sh && sh.enabled) smartHit = !mmLossBrokenExempt && !downtrendJurisdiction && (!_released(smartRecentSell, sh.sellReleaseBnb) || smartStateHit) && (_freshWithin(smartSinceLast, sh.maxSinceBuySec) || smartStateHit)`；否则 false。
11. `machineHit`：`if (mh && mh.enabled) machineHit = finite(machNet) && machNet >= mh.minNetBuyBnb && finite(chg30) && chg30 <= mh.maxChg30Pct`；否则 false。
12. 返回优先级：`if (famousHit) return {blocked:true, rule:'famous_hold', info}` → `smartHit` → `machineHit` → `recoveryHit` → `{blocked:false, rule:null, info}`。
- 注意：`recoveryHit` 在步骤 5 已算；步骤 7-11 不依赖管辖结果，故管辖内也按 famous>smart>machine>recovery 顺序；管辖外只可能 recovery。
- 实测（probe）：`CFG = normalize({enabled:true, machineHold:{enabled:true}}).normalized`；`{profitPercent:105.6, sinceLastFamousBigBuySec:42, recentFamousSellBnb:0.287}` → `blocked:true, rule:'famous_hold'`，info 三值匹配；`{profitPercent:105, sinceLastFamousBigBuySec:180.1, recentFamousSellBnb:0}` → `blocked:false, rule:null`（info 仍全量）；`{profitPercent:20.25, peakProfitPct:97, currentVsLaunchPct:23.5, chg5Pct:6.2}` → `blocked:true, rule:'recovery_hold'`（pp<50 不管辖但 recovery 独立）。
- `normalizeFactorSellFilterConfig({enabled:true}).normalized` 实测默认（§probe `fsfDefaults`）：famousHold 6 键、smartHold `{enabled:true, maxSinceBuySec:180, sellReleaseBnb:0.4, releaseNoBuySec:180, unwoundReleasePct:20}`、recoveryHold `{enabled:true, minPeakProfitPct:80, maxLaunchPct:40, minChg5Pct:0}`、machineHold `{enabled:false, minNetBuyBnb:0.2, maxChg30Pct:0}`（**machineHold 缺省关**，T300 D7）。
- 测试锚：`_test_factor_sell_filter.cjs` 全 242 断言（A 归一化 / B 全臂管辖 pp≥50 / C 判定树 / S 状态窗 / D 事故 0x29921a53 帧 / E 等价对拍 / F 退役字段 / G 包装层 / H `_initFactorSellFilter` / I smart / U machine / K 配置归一 / L recovery / O T211 0x4509 四帧 / T219 curVs 管辖+cheapExit / T233 stall 签名 / T246 豁免 / T257/T257b 豁免）。

---

### 3.4 `sell-gate-layer.js`（卖侧过滤门层决策核 + 引擎入口，SG8）

#### 3.4.1 常量与注册表（L124-193）

```js
SELL_GATE_LAYER_VERSION = 'SG8'
SELL_GATE_CHAIN = Object.freeze([
  'weak_zhuang', 'famous_hold', 'smart_hold', 'machine_hold',
  'recovery_hold', 'stall_quiet_hold', 'activity_hold',
])
SELL_GATES = Object.freeze({
  weak_zhuang:      Object.freeze({ label:'弱庄币且未变热（检测通过）', policyKey:null, kind:'pass' }),
  famous_hold:      Object.freeze({ label:'famous 在场不卖', policyKey:'famousHold' }),
  smart_hold:       Object.freeze({ label:'聪明钱在场不卖', policyKey:'smartHold' }),
  machine_hold:     Object.freeze({ label:'机器回调吸筹不卖', policyKey:'machineHold' }),
  recovery_hold:    Object.freeze({ label:'低位回涨（买点）不卖', policyKey:'recoveryHold' }),
  stall_quiet_hold: Object.freeze({ label:'低活跃度断流过滤（价格未跌先不卖）', policyKey:'stallQuietHold' }),
  activity_hold:    Object.freeze({ label:'活跃度尚在不小亏离场', policyKey:'activityHold' }),
})
DOWNTREND_LEG_SIGNATURE_FACTOR = 'fallLegSec'
SELL_PASS_GATE_IDS = Object.freeze(['weak_zhuang'])  // 已下沉 richer-core：rust/crates/richer-core/src/fa_shared_constants.rs L273（validate_sell_pass_gate L277）；M3 必须引用 core 不复制
SPIKE_LEG_SIGNATURE_RE = /\bchg5Pct\s*>=/             // 冲高落袋腿签名（不含 chg5Pct <）；JS 正则语义见下 B7
PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES = Object.freeze(['market_maker_late_pit'])
WEAK_ZHUANG_HEAT_MIN_ACT30_BNB = 0.19
DOWNTREND_CONFIRM_SEC = Legacy.DOWNTREND_CONFIRM_SEC           // 15
DOWNTREND_CONFIRM_DEPTH_PCT = Legacy.DOWNTREND_CONFIRM_DEPTH_PCT // 15
MM_LOSS_BROKEN_GAP64_PCT = 75
MM_LOSS_BROKEN_IDLE_SEC = 55
```
- **`SPIKE_LEG_SIGNATURE_RE` 的 JS 正则语义（QA B7；强制约束同 `fa-pure-monitors.md` §5.4）**：JS 无 `u` 标志时 `\b` 是 **ASCII word boundary**（word 字符仅 `[A-Za-z0-9_]`），`\s` 是 **JS 空白集**（`\t\n\v\f\r`、U+0020、U+00A0、U+1680、U+2000–U+200A、U+2028、U+2029、U+202F、U+205F、U+3000、U+FEFF；**不含 U+0085**）。**禁止**直接用 Rust `regex` 默认 Unicode `\b`/`\s`；必须二选一：(1) 手写 JS 等价 matcher：在文本任意位置找 `chg5Pct`，其前须 ASCII 串边界（`pos==0 || !is_ascii_word(prev_char)`），其后跳过 `js_ws*` 再匹配字面 `>=`；(2) `regex` crate 显式构造上述精确 class（禁默认 Unicode）。实测反例：`'chg5Pct >= 30'`→true；`'xchg5Pct >= 30'`→false；`'é chg5Pct >= 1'`→true（`é` 非 ASCII word，边界成立）；`'chg5Pct\u00a0>= 1'`→true（NBSP 属 JS `\s`）；`'chg5Pct\t>= 1'`→true；`'chg5Pct\u0085>= 1'`→false（U+0085 非 JS `\s`）；`'chg5Pct < 30'`→false。fixture `spike_leg_signature` 覆盖上述表 + 与 JS `RegExp.prototype.test` 随机文本差分 fuzz。
- `SELL_GATE_EXEMPT_LABELS`（L175-185）：`mm_loss_broken:'做市亏损形态失去（T246）'`、`downtrend_confirmed:'下跌趋势确认且亏损（T257b）'`、`famous_cheap_exit:'famous 低价建仓止盈（T219）'`、`spike_trim:'冲高落袋 1 卡腿（T269）'`、`smart_unwound:'聪明钱大持仓已基本卖出（T318）'`、`profit_lock:'高点回撤锁利腿（T360）'`、`dip_bounce_exit:'波段坑位反弹回撤止盈离场腿（T387）'`、`mm_shape_broken:'做市币形态连续破位（T390）'`、`small_sell_bundle_exit:'买入后小额捆绑砸盘确认离场腿（T443）'`。
- `SELL_GATE_OFFBY_LABELS`（L188-193）：`policy_skip:'本类型未激活该门'`、`config_off:'实验级配置关闭'`、`not_detection_signal:'本信号非检测信号（通过门不参与）'`、`bound_to_other_pass_gate:'本信号绑定了其它通过门'`。
- `legConditionText`（L199-204）与 `factor-sell-filter.legConditionText` 逐字同构（双形状：字符串 `condition` 优先于 `conditionText`）。

#### 3.4.2 激活解析 `resolveSellGateActivation(policy)`（L214-227）

- `p = policy || {}`；`state(k) = p[k] === 'skip' ? 'skip' : 'active'`；
- 返回恰好 6 键（插入序）：`{famousHold: state('famousHold'), smartHold: state('smartHold'), machineHold: state('machineHold'), recoveryHold: state('recoveryHold'), stallQuietHold: (p.stallQuietHold && p.stallQuietHold !== 'skip' ? 'active' : 'skip'), activityHold: (p.activityHold && p.activityHold !== 'skip' ? 'active' : 'skip')}`。
- 语义：前四门**未列=激活**（'skip' 才关；null/undefined/其他值均 active）；两对象维度**truthy 且非 'skip' 才激活**（缺席/null/undefined/''/false 均 skip；注意字符串 `'active'` 虽被 `validatePolicyDims` 拒绝，但直接调用 `resolveSellGateActivation({stallQuietHold:'active'})` 会得到 `'active'`——实测 probe2 `actNull`）。
- **N11 Value 层脏值**：`evaluateSellGateArms` 对对象维度若直接传入非法字符串（如 `policy.stallQuietHold='active'`），走对象展开 `{...STALL_QUIET_HOLD_DEFAULTS, ...'active'}` → 得到 defaults 全部键 + 字符索引键 `{0:'a',1:'c',2:'t',3:'i',4:'v',5:'e'}`（实测 `sqParams` 同形），`mode` 仍为默认 `'filter'`、`params` 返回该对象；`activityHold:'active'` 同理 `{0..5, minActBnb30s:0.49,maxLossPct:10}`。生产路径经 `validatePolicyDims` 后只可能是 `'skip'|对象`；Value 入口若测试脏值须逐字复刻上述展开（或明确限定 fixture 仅覆盖校验后 policy）。
- 实测（A4-A7b）：空 policy → 前四 active、stall/activity skip；`{famousHold:'skip', recoveryHold:'skip'}` → 仅这两 skip；`{stallQuietHold:'skip'}` → stall skip 其余（除 activity 缺省）active；`{activityHold:{...}}` → activity active、stall 仍 skip。

#### 3.4.3 门判据恒算 `evaluateSellGateArms(cfg, factors, leg, policy = null)`（L250-462）

入口读取（`f = factors || {}`，`fh/sh/rh/mh = cfg && cfg.<sec>`）：
`pp=f.profitPercent; curVs=f.currentVsLaunchPct; peakPct=f.peakProfitPct; chg5=f.chg5Pct; chg30=f.chg30Pct; sinceLast=f.sinceLastFamousBigBuySec; recentSell=f.recentFamousSellBnb; famousCirc=f.famousCopyWalletCircPct; sinceAnyBuy=f.sinceLastFamousAnyBuySec; nearBuy=f.sinceEntryFamousNearLaunchBuyBnb; smartSinceLast=f.sinceLastSmartBigBuySec; smartRecentSell=f.recentSmartSellBnb; smartCirc=f.smartCopyWalletCircPct; smartAnyBuy=f.sinceLastSmartAnyBuySec; smartRemain=f.smartBigPosRemainPct; machNet=f.machineNetBuy180; boughtPType=f.boughtByPointType; gap64=f.blockGapLe1Pct64; idleSub=f.idleSecSinceLastSubstantialTick; entryAct=f.entryActTotalBnb30s; sinceBuyDd=f.drawdownFromHighestSinceLastBuy; act30=f.actTotalBnb30s; entryWeakZhuang=f.entryWeakZhuangShape`。
（`isNum(v) = typeof v === 'number' && Number.isFinite(v)`；`_freshWithin`/`_released` 与 §3.3.3 同。）

**腿签名与身份事实（全部为 `condText` 子串/正则匹配）**：
- `condText = legConditionText(leg)`（leg 为 null → null）。
- `stallLeg = !!(condText && condText.includes('idleSecSinceLastSubstantialTick'))`。
- `downtrendLeg = !!(condText && condText.includes('fallLegSec'))`（命中 `fallLegSec`、`fallLegSecAfterEntry`、`fallLegSecFlex...`）。
- `useFlexFall = !!(condText && condText.includes('fallLegSecFlex'))`；`fallSec = useFlexFall ? f.fallLegSecFlexAfterEntry : f.fallLegSecAfterEntry`；`fallDepth = useFlexFall ? f.fallLegDepthPctFlexAfterEntry : f.fallLegDepthPctAfterEntry`。
- `detectionLeg = !!(leg && leg.sellKind === 'detection')`；`passGate = (leg && leg.passGate) || null`。
- `spikeLeg = !!(condText && SPIKE_LEG_SIGNATURE_RE.test(condText))`（JS 等价 ASCII `\b` / JS `\s` matcher，见 §3.4.1 B7）；`spikeTrimExempt = spikeLeg && !!policy && policy.spikeExempt === 'active'`。
- `profitLockLeg = !!(condText && isProfitLockExitCondition(condText))`；`profitLockTierMcap = profitLockLeg ? (profitLockTierBasis(condText)==='mcapPeakBnb' ? f.mcapPeakBnb : f.marketCap) : null`（`profitLockTierBasis` 见 §3.6.1）；`profitLockLowTierExempt = profitLockLeg && isNum(profitLockTierMcap) && profitLockTierMcap < 15`；`profitLockAgeWithin = isNum(f.tokenAgeSec) && f.tokenAgeSec <= 90`；`profitLockHighTierExempt = profitLockLeg && isNum(profitLockTierMcap) && profitLockTierMcap >= 15 && profitLockAgeWithin`；`profitLockExempt = low || high`；`profitLockFsExempt = low || (high && !PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES.includes(boughtPType))`。
- `dipBounceExitLeg = !!(condText && condText.includes("boughtByPointType == 'late_pit_shakeout_reclaim' AND") && condText.includes('drawdownFromHighestSinceLastBuy'))`（**精确子串含 `AND` 前空格**）。
- `entrySmallSellBundleExitLeg = !!(condText && isEntrySmallSellBundleExitCondition(condText))`（含 `secSinceEntrySmallSellBundle`）。
- `mmLossBrokenExempt = isMarketMakerBuyType(boughtPType) && isNum(pp) && pp < 0 && ((isNum(gap64) && gap64 < 75) || (isNum(idleSub) && idleSub >= 55))`（T313 两版做市清单经 `market-maker-types`）。
- `mmShapeBrokenLongExempt = isMmShapeExemptBuyType(boughtPType) && isNum(f.mmShapeBrokenSec) && f.mmShapeBrokenSec >= MM_SHAPE_BROKEN_MIN_SEC(3) && isMmDownsideExitLeg(leg)`（阈值含端；`isMmShapeExemptBuyType` 清单=10 项见 `fa-pure-monitors.md` §5.1）。
- `downtrendConfirmedExempt = isNum(pp) && pp <= 0 && isNum(fallSec) && fallSec >= 15 && isNum(fallDepth) && fallDepth >= 15`（flex 腿读 flex 两键）。

**famous_hold（L355-374）**：
- `famousCheapExit = !!fh && fh.cheapExitBuyBnb > 0 && isNum(nearBuy) && nearBuy >= fh.cheapExitBuyBnb && isNum(recentSell) && recentSell > 0`。
- `famousStateHit = !!fh && fh.releaseNoBuySec > 0 && isNum(famousCirc) && famousCirc > 0 && _freshWithin(sinceAnyBuy, fh.releaseNoBuySec)`。
- `famousEvidence = !!fh && (!_released(recentSell, fh.sellReleaseBnb) || famousStateHit) && (_freshWithin(sinceLast, fh.maxSinceBuySec) || famousStateHit)`。
- `famousExempt`（仅当 `famousEvidence` 才非 null，链序）：
  `entrySmallSellBundleExitLeg ? 'small_sell_bundle_exit' : dipBounceExitLeg ? 'dip_bounce_exit' : profitLockFsExempt ? 'profit_lock' : spikeTrimExempt ? 'spike_trim' : mmLossBrokenExempt ? 'mm_loss_broken' : mmShapeBrokenLongExempt ? 'mm_shape_broken' : downtrendConfirmedExempt ? 'downtrend_confirmed' : famousCheapExit ? 'famous_cheap_exit' : null`；证据不成立 → null。
- `famousHit = famousEvidence && !entrySmallSellBundleExitLeg && !dipBounceExitLeg && !profitLockFsExempt && !spikeTrimExempt && !mmLossBrokenExempt && !mmShapeBrokenLongExempt && !downtrendConfirmedExempt && !downtrendLeg && !famousCheapExit`。
- 注意：`downtrendLeg`（触发腿本身含 `fallLegSec`，T257）只压 `famousHit`，**不**产生 exempt 码、不改 `famousExempt`（有证据时 famousExempt 可为 null 且 hit=false；`triggerRule` 单独留痕 T257）；且 `downtrendLeg` 不作用于 `smartHit`？——见下：smartHit 也 `&& !downtrendLeg`（L396）。

**smart_hold（L376-396）**：
- `smartStateHit = !!sh && sh.releaseNoBuySec > 0 && isNum(smartCirc) && smartCirc > 0 && _freshWithin(smartAnyBuy, sh.releaseNoBuySec)`。
- `smartEvidenceRaw = !!sh && (!_released(smartRecentSell, sh.sellReleaseBnb) || smartStateHit) && (_freshWithin(smartSinceLast, sh.maxSinceBuySec) || smartStateHit)`（注意不判 `sh.enabled`；enabled 只在 decide 的 `config_off` 失效，证据照算）。
- `smartUnwoundOn = !!sh && isNum(sh.unwoundReleasePct) && sh.unwoundReleasePct > 0`；`smartUnwound = smartUnwoundOn && isNum(smartRemain) && smartRemain <= sh.unwoundReleasePct`（恰好线 ≤）；`smartEvidence = smartEvidenceRaw && !smartUnwound`。
- `smartExempt`（仅当 `smartEvidenceRaw`，链序）：`entrySmall ? 'small_sell_bundle_exit' : dipBounce ? 'dip_bounce_exit' : smartUnwound ? 'smart_unwound' : profitLockFsExempt ? 'profit_lock' : spikeTrimExempt ? 'spike_trim' : mmLossBrokenExempt ? 'mm_loss_broken' : downtrendConfirmedExempt ? 'downtrend_confirmed' : null`；raw false → null。
- `smartHit = smartEvidence && !entrySmallSellBundleExitLeg && !dipBounceExitLeg && !profitLockFsExempt && !spikeTrimExempt && !mmLossBrokenExempt && !downtrendConfirmedExempt && !downtrendLeg`。
- 注意：`smartHit` **无** `mmShapeBrokenLongExempt`（该豁免只豁 famous_hold，T390）；`smartExempt` 无 `mm_shape_broken`。

**machine_hold（L398-404）**：
- `machineEvidence = !!mh && isNum(machNet) && machNet >= mh.minNetBuyBnb && isNum(chg30) && chg30 <= mh.maxChg30Pct`。
- `machineExempt = !machineEvidence ? null : (entrySmall ? 'small_sell_bundle_exit' : dipBounce ? 'dip_bounce_exit' : profitLockExempt ? 'profit_lock' : spikeTrimExempt ? 'spike_trim' : null)`（注意：machine 用 `profitLockExempt`（低两档∨高三档 age≤90），**不**看 late_pit 类型表；无 mmLoss/mmShape/downtrendConfirmed/famousCheap）。
- `machineHit = machineEvidence && !entrySmallSellBundleExitLeg && !dipBounceExitLeg && !profitLockExempt && !spikeTrimExempt`。

**recovery_hold（L406-411）**：
- `recoveryEvidence = !!rh && isNum(peakPct) && peakPct >= rh.minPeakProfitPct && isNum(curVs) && curVs <= rh.maxLaunchPct && isNum(chg5) && chg5 > rh.minChg5Pct`。
- `recoveryHit = recoveryEvidence && !entrySmallSellBundleExitLeg && !dipBounceExitLeg && !stallLeg && !profitLockLowTierExempt`（注意：仅低两档豁免，**无** `profitLockHighTierExempt`；stall 腿不拦；entrySmall/dipBounce 豁免）。
- `recovery.exempt` 字段值（L452）：`recoveryEvidence && !stallLeg && (entrySmall ? 'small_sell_bundle_exit' : dipBounce ? 'dip_bounce_exit' : profitLockLowTierExempt ? 'profit_lock' : null)` → 当 `recoveryEvidence` 为假或 `stallLeg` 为真时返回 **`false`**（不是 null！probe `recExemptFalse` 实测 `"exempt": false`）；其余情况返回 `null` 或字符串。**Rust 必须保留 `false` vs `null` 差异**（行 `exempt` 字段值敏感：`summarize` 用 truthy filter，false 与 null 计数相同，但 JSON 结构比较不同）。

**stall_quiet_hold（L413-426）**：
- `quietDim = policy ? policy.stallQuietHold : undefined`；
- `quietPolicy = quietDim === undefined || quietDim === null ? null : (quietDim === 'skip' ? 'skip' : {...STALL_QUIET_HOLD_DEFAULTS, ...quietDim})`；
- `quietParams = quietPolicy && quietPolicy !== 'skip' ? quietPolicy : {...STALL_QUIET_HOLD_DEFAULTS}`（**即使未激活/显式 skip，原始判定仍按默认参数恒算，供展示**）。
- `lowActivityAtEntry = isNum(entryAct) && entryAct < quietParams.lowActBnb30s`（严格 `<`；恰线 0.49 不算低）；
- `priceNotDropped = isNum(sinceBuyDd) && sinceBuyDd > -quietParams.maxDrawdownPct`（严格 `>`；-3 > -3 false；-2.99 true）；
- `quietLongEnough = isNum(idleSub) && idleSub >= quietParams.extendIdleSec`；
- `stallQuietHit = stallLeg && lowActivityAtEntry && priceNotDropped && !profitLockLowTierExempt && (quietParams.mode === 'extend' ? !quietLongEnough : true)`。
- 默认参数（core spec）：`{lowActBnb30s:0.49, maxDrawdownPct:3, mode:'filter', extendIdleSec:120}`。

**activity_hold（L428-435）**：
- `actDim = policy ? policy.activityHold : undefined`；`actPolicy`/`actParams` 同构（默认 `ACTIVITY_HOLD_DEFAULTS={minActBnb30s:0.49,maxLossPct:10}`）。
- `activityPresent = isNum(act30) && act30 >= actParams.minActBnb30s`（≥；恰 0.49 尚在）；
- `atSmallLoss = isNum(pp) && pp < 0 && pp > -actParams.maxLossPct`（开区间 (−maxLoss,0)：0 不拦、-10 恰线不拦、-9.99 拦）；
- `activityHoldHit = downtrendLeg && activityPresent && atSmallLoss && !profitLockLowTierExempt`。

**weak_zhuang 通过门（L437-441）**：
- `weakZhuangDetected = entryWeakZhuang === 1`（严格 `=== 1`；true/'1' 不算）；
- `weakHeatPresent = isNum(act30) && act30 >= 0.19`（act30 缺失 → false = fail-open 归未热）；
- `weakZhuangPassHit = weakZhuangDetected && !weakHeatPresent`。

**返回对象**（L443-461；键全集）：
```text
stallLeg, downtrendLeg, spikeLeg, spikeTrimExempt,
profitLockLeg, profitLockTierMcap, profitLockExempt, profitLockFsExempt, profitLockLowTierExempt, profitLockHighTierExempt,
dipBounceExitLeg, entrySmallSellBundleExitLeg,
detectionLeg, passGate,
mmLossBrokenExempt, mmShapeBrokenLongExempt, downtrendConfirmedExempt,
famous:{hit, exempt},
smart:{hit, exempt, unwound, unwoundOn},
machine:{hit, exempt},
recovery:{hit, exempt},
stallQuiet:{hit, params: quietPolicy, lowActivityAtEntry, priceNotDropped, quietLongEnough},
activityHold:{hit, params: actPolicy, activityPresent, atSmallLoss},
weakZhuang:{hit, detected: weakZhuangDetected, notHot: !weakHeatPresent, heatPresent: weakHeatPresent},
ev:{ pp, curVs, peakPct, chg5, chg30, sinceLast, recentSell, famousCirc, sinceAnyBuy,
     smartSinceLast, smartRecentSell, smartCirc, smartAnyBuy, smartRemain, machNet, fallSec, fallDepth,
     entryAct, sinceBuyDd, idleSub, act30, entryWeakZhuang, mcapPeak, profitLockTierMcap, tokenAgeSec,
     boughtByPointType: boughtPType, mmShapeBrokenSec }
```
（`ev.mcapPeak = f.mcapPeakBnb`；`stallQuiet.params`/`activityHold.params` 存 `quietPolicy`/`actPolicy`，即 `null`/`'skip'`/合并后对象，**不是** `quietParams` 默认回退对象——未启用时 rowLine 据此显示「未启用」；`arms` 内判据仍按默认参数算。）

#### 3.4.4 决策合成 `decideSellGateLayer({cfg, factors, leg, policy})`（L474-567）

1. `activation = resolveSellGateActivation(policy)`；`arms = evaluateSellGateArms(cfg, factors, leg, policy)`。
2. `hasCfg = !!(cfg && cfg.famousHold)`；`sec(k) = (cfg && cfg[k]) || null`；`policyOn(gateId) = activation[SELL_GATES[gateId].policyKey] === 'active'`。
3. `offBy`（每门数组，顺序固定）：
   - `weak_zhuang`：`!arms.detectionLeg` → `['not_detection_signal']`；若 `detectionLeg && passGate !== 'weak_zhuang'` → `['bound_to_other_pass_gate']`；两者互斥（同一行最多一个）；绑定本门 → `[]`。
   - `famous_hold`：`!policyOn('famous_hold')` → `['policy_skip']`；否则 `[]`（**无 config_off**：famousHold 段即 hasCfg 前置，缺段整体早退）。
   - `smart_hold`：`!policyOn('smart_hold')` → `'policy_skip'`；`!(sec('smartHold') && sec('smartHold').enabled)` → `'config_off'`；按此先后拼接。
   - `machine_hold`：同构（`sec('machineHold').enabled`）。
   - `recovery_hold`：同构（`sec('recoveryHold').enabled`）。
   - `stall_quiet_hold`：仅 `!policyOn(...)` → `['policy_skip']`（无实验级配置段）。
   - `activity_hold`：仅 `policy_skip`。
4. `activated[id] = offBy[id].length === 0`（7 键）。
5. `if (!hasCfg)`：遍历 `SELL_GATE_CHAIN`，跳过 `kind === 'pass'` 的门；其余全部 `activated[id]=false; offBy[id]=['config_off']`（**覆盖已有 policy_skip**）。
6. `hits = { weak_zhuang: arms.weakZhuang.hit, famous_hold: arms.famous.hit, smart_hold: arms.smart.hit, machine_hold: arms.machine.hit, recovery_hold: arms.recovery.hit, stall_quiet_hold: arms.stallQuiet.hit, activity_hold: arms.activityHold.hit }`。
7. `rows = SELL_GATE_CHAIN.map(id => ...)`，行键序固定：
```text
{ id, label: SELL_GATES[id].label, group:'sell', source:'gate', kind: SELL_GATES[id].kind || 'filter',
  value: rowValue(id,cfg,arms), line: rowLine(id,cfg,arms),
  hit: isPass ? hit : (hasCfg ? hit : false),
  activated: act,
  blocked: isPass ? (act && !hit) : (hasCfg && act && hit),
  offBy: offBy[id],
  exempt: id==='famous_hold' ? arms.famous.exempt : id==='smart_hold' ? arms.smart.exempt
        : id==='machine_hold' ? arms.machine.exempt : id==='recovery_hold' ? arms.recovery.exempt : null,
  triggerRule: triggerRuleOf(id, arms),
  code: blocked ? id : null }
```
   - 不变式：`pass === !rows.some(r => r.blocked)`；过滤门 `blocked === hit ∧ activated`；通过门 `blocked === activated ∧ !hit`；`code` 仅 blocked 时=id；豁免行必 `hit === false`（D 段随机 300k 帧锁定）。
   - 注意 `hasCfg=false` 时过滤门 `hit` 强制 false、`blocked` 强 false；通过门不受 `hasCfg` 影响。
8. `primaryRow = rows.find(r => r.blocked) || null`；`primary = primaryRow ? {gate: primaryRow.id, code: primaryRow.id} : null`；
9. 返回 `{pass: !primaryRow, rule: primaryRow ? primaryRow.id : null, primary, activation, rows, summary: summarizeSellGateLayer(rows)}`。

**`triggerRuleOf(id, arms)`（L570-581）**：
- `famous_hold` 或 `smart_hold`：`entrySmallSellBundleExitLeg` → `'T443 买入后小额捆绑砸盘确认离场腿：不受本门管'`；否则 `downtrendLeg` → `'T257 下跌趋势确认腿：不受本门管'`；否则 null。
- `machine_hold`：`entrySmallSellBundleExitLeg` → T443 字符串；否则 null。
- `recovery_hold`：`entrySmallSellBundleExitLeg` → T443；否则 `stallLeg` → `'T233 断流腿：不受本门管'`；否则 null。
- 其它门 → null。

**`rowValue(id, cfg, arms)`（L584-617）**：`fmt(v) = isNum(v) ? String(Math.round(v*1e4)/1e4) : '—'`（注意 `-0.00005` → `Math.round(-0.5)/1e4` = `-0` → `String(-0)` = `"0"`；probe `rowFmtNeg` 实测 `"浮盈=0%"`）；`e = arms.ev`：
- `famous_hold`：`` `浮盈=${fmt(e.pp)}% · 现价较发行价=${fmt(e.curVs)}% · 大买距今=${fmt(e.sinceLast)}s · 60s卖出=${fmt(e.recentSell)}B · 持仓占比=${fmt(e.famousCirc)}% · 任意买距今=${fmt(e.sinceAnyBuy)}s` `` + 若 `isMmShapeExemptBuyType(e.boughtByPointType) && isNum(e.mmShapeBrokenSec)` 追加 `` ` · 破位时长=${fmt(e.mmShapeBrokenSec)}s` ``。
- `smart_hold`：`` `大买距今=${fmt(e.smartSinceLast)}s · 60s卖出=${fmt(e.smartRecentSell)}B · 持仓占比=${fmt(e.smartCirc)}% · 任意买距今=${fmt(e.smartAnyBuy)}s` `` + 若 `cfg && cfg.smartHold && isNum(cfg.smartHold.unwoundReleasePct) && cfg.smartHold.unwoundReleasePct > 0` 追加 `` ` · 大持仓剩余=${fmt(e.smartRemain)}%${arms && arms.smart && arms.smart.unwound ? '（已基本卖出→放行）' : ''}` ``（显式关 0 时与 T318 之前逐字相同）。
- `machine_hold`：`` `180s机器净买=${fmt(e.machNet)}B · chg30=${fmt(e.chg30)}%` ``。
- `activity_hold`：`!arms.downtrendLeg` → `'触发腿=非下跌止损腿'`；否则 `` `近30s成交=${fmt(e.act30)}B · 活跃度=${!isNum(e.act30) ? '—' : (arms.activityHold.activityPresent ? '尚在' : '失去')} · 浮盈=${fmt(e.pp)}%` ``。
- `stall_quiet_hold`：`!arms.stallLeg` → `'触发腿=非断流腿'`；否则 `` `买点前30s成交=${fmt(e.entryAct)}B · 距买入后峰值=${fmt(e.sinceBuyDd)}% · 断流=${fmt(e.idleSub)}s` ``。
- `weak_zhuang`：`core = ` `` `弱庄标记=${e.entryWeakZhuang === 1 ? '是' : (e.entryWeakZhuang === 0 ? '否' : '—')} · 近30s成交=${fmt(e.act30)}B · 热度=${!isNum(e.act30) ? '—' : (arms.weakZhuang.heatPresent ? '变热（持有）' : '未热（卖出）')}` ``；`!detectionLeg` → `'触发腿=非检测信号 · ' + core`；`detectionLeg && passGate !== 'weak_zhuang'` → `'触发腿=绑定其它通过门 · ' + core`；否则 `core`。
- 默认（`recovery_hold`）：`` `峰值浮盈=${fmt(e.peakPct)}% · 现价较发行价=${fmt(e.curVs)}% · chg5=${fmt(e.chg5)}%` ``。
- 实测（J4/K5/C 类）：`activity_hold` 值 `'近30s成交=0.49B · 活跃度=尚在 · 浮盈=-5%'`；`stall_quiet_hold` 值 `'买点前30s成交=0.3B · 距买入后峰值=-1% · 断流=60s'`；`weak_zhuang` 值含 `'弱庄标记=是'` 等；`recovery_hold` 无证据 `'峰值浮盈=—% · 现价较发行价=—% · chg5=—%'`（probe `recExemptFalse`）。

**`rowLine(id, cfg, arms)`（L620-652）**：
- `famous_hold`：`fh` 存在 → `` `${fh.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${fh.sellReleaseBnb}；或仍持仓 ∧ ${fh.releaseNoBuySec}s 内任意新入场` ``；否则 `'famous 在场（配置段缺席）'`。
- `smart_hold`：`sh` → `` `${sh.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${sh.sellReleaseBnb}；或仍持仓 ∧ ${sh.releaseNoBuySec}s 内任意新入场` `` + 若 `isNum(sh.unwoundReleasePct) && >0` 追加 `` `；大持仓剩余 ≤${sh.unwoundReleasePct}% 时放行（T318）` ``；否则 `'聪明钱在场（配置段缺席）'`。
- `machine_hold`：`mh` → `` `180s 机器净买 ≥${mh.minNetBuyBnb} ∧ chg30 ≤${mh.maxChg30Pct}` ``；否则 `'机器回调吸筹（配置段缺席）'`。
- `activity_hold`：`a = arms.activityHold.params`；`!a || a === 'skip'` → `'本类型未启用「活跃度尚在不小亏离场」（该门不激活）'`；否则 `` `活跃度尚在（近 30s 成交 ≥${a.minActBnb30s}B）且小亏（浮盈在 -${a.maxLossPct}%~0）→ 不接受下跌止损离场；活跃度失去或亏损超过 -${a.maxLossPct}% 才放行` ``。
- `stall_quiet_hold`：`q = arms.stallQuiet.params`；`q == null || q === 'skip'` → `'本类型未启用低活跃度断流过滤（该门不激活）'`；否则 `` `买入点位前 30s 成交 <${q.lowActBnb30s}B ∧ 断流时价格未跌（距买入后峰值回撤 ≤${q.maxDrawdownPct}%）→ 过滤断流信号${q.mode === 'extend' ? `；断流 ≥${q.extendIdleSec}s 才放行` : '（价格跌了才放行）'}` ``。
- `weak_zhuang`：`` `检测腿绑定本通过门 ∧ 买入点分类=疑似弱庄币 ∧ 触发时刻近 30s 成交 <${0.19}B（未热）→ 检测通过=卖出；未检出 / 变热=拦截留痕持有` ``。
- 默认（`recovery_hold`）：`rh` → `` `峰值浮盈 ≥${rh.minPeakProfitPct} ∧ 现价较发行价 ≤${rh.maxLaunchPct} ∧ chg5 >${rh.minChg5Pct}` ``；否则 `'低位回涨（配置段缺席）'`。

**`summarizeSellGateLayer(rows)`（L656-665）**：`list = Array.isArray(rows) ? rows : []`；返回 `{total: list.length, activated: count(r.activated === true), hit: count(r.hit === true), exempt: count(!!r.exempt), blocked: count(r.blocked === true)}`（**truthy filter**：`exempt:false` 不计）。

**`buildSellGateLayerSection(dec, pointType)`（L672-684）**：返回 `{v:'SG8', pass: dec.pass === true, sellPointType: pointType ? {type: pointType.type, label: pointType.label, version: pointType.version} : null, activation: dec.activation, summary: dec.summary, primary: dec.primary, rows: dec.rows}`（`pointType.note`/`policy`/`snapshot` 不进 section，但 `pointType` 字段本身在 `judgeSellGateLayer` 返回中）。

**`judgeSellGateLayer(cfg, factors, leg, activeById = null, policyById = null)`（L704-723）**
1. `legacy = Legacy.judgeFactorSellFilter(cfg, factors, leg)`（**总是先算**，用于 `info`）。
2. `fh = cfg && cfg.famousHold`；`hasDetectionLeg = !!(leg && leg.sellKind === 'detection')`。
3. 若 `!fh && !hasDetectionLeg` → `{blocked:false, rule:null, info: legacy.info, pointType:null, gateLayer:null}` —— **`judgeSellGateLayer` 恒返回 5 键，早退时 `pointType:null` 与 `gateLayer:null` 均显式在场**（`legacy.info` 此分支恒 null；实测 `Object.keys(judgeSellGateLayer(null,{},null)) === ['blocked','rule','info','pointType','gateLayer']`）。**区分**：引擎包装层 `_factorSellFilterEvaluate` 的无配置非检测腿早退才返回 3 键 `{blocked:false, rule:null, info:null}`（无 `pointType`/`gateLayer` 键，见 §3.4.5；`_test_weak_zhuang_system` E3 锁 3 键）。
4. `pointType = fh ? classifySellPointType(factors || {}, {activeById, policyById}) : null`（仅检测腿且无 cfg 时不分类；`classifySellPointType` 可能返回 null——手构停用 normal 激活表 → `dec` 用 policy null）。
5. `dec = decideSellGateLayer({cfg, factors, leg, policy: pointType ? pointType.policy : null})`。
6. 返回 `{blocked: !dec.pass, rule: dec.rule, info: legacy.info, pointType, gateLayer: buildSellGateLayerSection(dec, pointType)}`。
- 注意：F/K 段事故（`weak_zhuang` D2）：`cfg=null` + 检测腿 → 仍进决策核；`pointType=null`、`policy=null`；`decide` 中 `hasCfg=false` → 过滤门 config_off；通过门 `offBy` 由检测腿 binding 决定；非弱庄票 → `blocked:true, rule:'weak_zhuang'`, `gateLayer.pass=false`；`info=null`（`_test_weak_zhuang_system` E1/E4/E6）。
- 实测（probe）：
  - `at(10, FAME, null)`（mid_cap，famous）：`blocked:true, rule:'famous_hold', primary:{gate:'famous_hold',code:'famous_hold'}, summary:{total:7,activated:2,hit:1,exempt:0,blocked:1}`；`famous_hold` 行 `hit/activated/blocked=true, offBy:[], code:'famous_hold'`；`smart_hold/machine_hold` policy_skip；`recovery_hold` activated true、`exempt:false`。
  - `at(5, FAME)` → pointType `normal`（5<6）；`famous_hold.hit=true` 但 `activated=false`（policy_skip）→ 放行；summary activated 1/hit 1/blocked 0。
  - `at(20, FAME)` → high_cap；famous/smart/machine all activated；famous 拦。
  - `at(50, {tokenAgeAtMcap40Sec:0, boughtByPointType:'market_maker_regular_pit', ...FAME})` → mega_cap；famous_hold `hit:true, activated:false, blocked:false, offBy:['policy_skip']` → 放行。
  - `at(20, {peakProfitPct:118, currentVsLaunchPct:20, chg5Pct:3})` → recovery_hold 拦（五档全激活）。
  - 对象维度：`sgStallOn`（policy `{'*':{stallQuietHold:{mode:'filter'}}}`，low_cap，断流腿）→ `blocked:true, rule:'stall_quiet_hold'`, summary 2/1/0/1；`sgStallOff`（无覆盖）→ `blocked:false, rule:null`, stall 行 `hit:true, activated:false, blocked:false, offBy:['policy_skip']`。
  - `sgActHoldOn`（mid_cap 覆盖 `{activityHold:{}}`）→ `blocked:true, rule:'activity_hold'`，summary 3/1/0/1。
  - `sgDipBounce`/`sgSmallBundle`：在 high_cap 且 famous/smart/machine 证据齐 → 三门 `hit:false, exempt:'dip_bounce_exit'/'small_sell_bundle_exit'`, summary exempt 3, `blocked:false`。
  - `sgMMShapeLong`（mmBreakdownExit，`mmShapeBrokenSec:3`，regular）：famous 行 `exempt:'mm_shape_broken'`、`hit:false`；smart/machine 行 evidence false（无证据）→ 放行；summary exempt 1。
  - `sgSpike`（spikeExempt active）：famous 行 `exempt:'spike_trim'`、hit false；summary exempt 1。
  - `sgProfitLockHighAge90`（leg `profitLockExitHigh`，mcapPeak 20、age 90）：famous/smart/machine 三行 `exempt:'profit_lock'`、hit false；summary exempt 3；`sgProfitLockLow`（leg `profitLockExitMid`，mcapPeak 12、age 5000）：三行同样 `profit_lock` → 放行（低两档任何门不拦）。
  - `sgSmartUnwound`（smartRemain 10 ≤ 20，其余无 famous）：smart 行 `exempt:'smart_unwound', hit:false` → 放行；`sgSmartNoUnwound`（smartRemain 50）→ smart 行 `hit:true, blocked:true, code:'smart_hold'`, rule smart_hold。
  - `sgWZdetPass`（detection + passGate weak_zhuang，entryWeakZhuangShape=1，act30=0.1）：weak_zhuang 行 `hit:true, activated:true, blocked:false` → pass；`sgWZdetBlock`（shape=0）：`hit:false, activated:true, blocked:true, code:'weak_zhuang'` → rule weak_zhuang。
- 测试锚：`_test_sell_gate_layer.cjs` A-J/K/L（164 通过，§6.1）；`_test_weak_zhuang_system.cjs` C1-C10、E1-E8。

#### 3.4.5 包装层与引擎执行契约（M5，但纯函数边界在此锁定）

- `src/trading-engine/core/AbstractTradingEngine.js` `_factorSellFilterEvaluate(token, strategy, factors, nowTs)`（L2932-2984）：
  - `_detectionLeg = !!(strategy && strategy.sellKind === 'detection')`；`if (!this._factorSellFilterCfg && !_detectionLeg) return {blocked:false, rule:null, info:null}`（**只有非检测腿才早退，且这是唯一 3 键形状**；检测腿即使无配置也过通过门 → `judgeSellGateLayer` 5 键形状）。
  - `res = judgeSellGateLayer(this._factorSellFilterCfg, factors, strategy, this._sellPointTypeActiveById, this._sellPointTypePolicyById)`。
  - `!res.blocked` → 若 `_factorSellFilterLogSeen` 有键则 delete `${token?.token}|${strategy?.id}`；返回 res（**放行路径零日志零落行**）。
  - `blocked`：key = `${token?.token}|${strategy?.id}`；若 `_factorSellFilterLogSeen.get(key) === res.rule` → 直接返回 res（日志+落行同 key 去重）；否则 set 并打 info 日志（weak_zhuang 通过门专用日志文案，其它过滤门文案含 `res.info` 判据）；fire-and-forget 调 `_persistFactorSellFilterSignal(token, strategy, factors, res, nowTs)`（构造失败/落库失败 warn 不阻塞评估）。
  - 返回值带 `pointType`/`gateLayer`（若 `res` 有）；放行时亦带（H2/H5b）；配置关/硬出口未传时无这两键（H4/H6b/H7b 零污染）。
- `_persistFactorSellFilterSignal(token, strategy, factors, res, nowTs)`（L2993-3026）：局部 `const reason = '因子卖出过滤拦截（' + res.rule + '）'`（**无 `🛡 `**）；构造 `TradeSignal`（全部构造字段与顺序）：
```js
{
  experimentId: this._experimentId,
  tokenAddress: token?.token,
  tokenSymbol: token?.symbol || null,
  chain: 'bsc',
  signalType: 'SELL',
  action: 'sell',
  confidence: 0,
  reason: `🛡 ${reason}`,          // signal.reason 带 🛡 前缀
  metadata: {
    execution_status: 'blocked',
    execution_reason: reason,      // metadata.execution_reason 不带 🛡（QA B6）
    factorSellFilter: res.info,
    strategyId: strategy?.id || null,
    strategyName: strategy?.name || null,
    price: factors?.currentPrice ?? null,
    currentPrice: factors?.currentPrice ?? null,
    profitPercent: factors?.profitPercent ?? null,
    ...(stallCtx ? { stallClose: stallCtx } : {}),
    ...(res.pointType ? { sellPointType: res.pointType } : {}),
    ...(res.gateLayer ? { sellGateLayer: res.gateLayer } : {}),
  },
  executed: false,
  createdAt: new Date(Number.isFinite(nowTs) ? nowTs : Date.now()),
}
```
  - `stallCtx = isStallSellLeg(strategy) ? stallTriggerContext(factors, strategy) : null`；`res.pointType`/`res.gateLayer` 在则落（手构 res 无这两键不落新键）；metadata 无 `reason` 键。
- **被拦视同腿未触发/冷却语义**（两引擎 `_evaluateSellPath` / `_evaluateSellPathAt` / `_reconfirmAndSell`，H/J/K/L 行为段锁定）：
  - `res.blocked` → 返回 `{success:false, reason:'因子卖出过滤拦截（<rule>）'}`；清 `_sellConfirmDebouncer` pending（`clear`）；不进 `_emitSellSignal`；**起腿冷却** `_startSellLegCooldown` → `_tokenPool.touchStrategyCooldown(token, chain, strategy.id, nowTs)`（只写钟不计数；回测用虚拟 `nowTs`）；落 blocked 行一次（连续拦截同 key 去重）；下次 tick 冷却期满重试该腿；高优先级被拦腿冷却中不再阻挡低优先级腿（`StrategyEngine.evaluate` 跳过冷却腿）。
  - `res.blocked === false` → 正常走确认窗去抖 / bypass 立即 `_emitSellSignal`；放行不写日志、不落拦截行、不叠冷却。
  - `_sellDebounceTypeKey(factors, fsf, strategy)`（L2924-2934）：`!strategy || !strategy.sellDebounceByType` → null；否则优先 `fsf.pointType.type`（门层分类产物，同一份因子表）；无产物则现调 `classifySellPointType(factors||{}, {activeById: this._sellPointTypeActiveById})` 取 `pt.type` 或 null。
  - `_initFactorSellFilter(rawCfg)`（L2848-2889；QA N4 + 本地探针复核）：`this._factorSellFilterCfg = null; if (rawCfg == null) return;`（**只有 null/undefined 早退**）；`r = normalizeFactorSellFilterConfig(rawCfg)`；`r.error` → throw `` `factorSellFilter 配置非法：${r.error}，拒绝启动` ``；`this._factorSellFilterCfg = r.normalized`；**随后无论 `r.normalized` 是否 null 都执行** `assertSellPointTypesValid(new FourMemeFactorAggregator({}).getFactorKeys())`；再 `const sh = r.normalized.smartHold;` —— **`{enabled:false}`（normalized=null）实测抛 `TypeError: Cannot read properties of null (reading 'smartHold')`**（在 logger.info 之前；`_test_factor_sell_filter` H 段未覆盖该输入；见 O-13，初版 Rust 逐位复刻，勿自行改成「静默关闭」）。仅 `rawCfg==null` 时返回且 cfg=null。
  - 实验级覆盖：`_resolveStrategyPack` 调 `resolveSellPointTypeOverride(cfg.sellPointTypes)` / `resolveSellPointTypePolicyOverride(cfg.sellPointTypes && cfg.sellPointTypes.policy)`；存 `_sellPointTypeActiveById` / `_sellPointTypePolicyById`；审计 `strategyResolved.sellPointTypes = {version, source: override?'experiment':'registry', active, inactive, policyOverride}`；`clone --sell-point-types/--sell-policy` 契约见 `strategy-engine-legs.md` §4.4.4/§4.4.5。

---

### 3.5 各 `sellPointType` policy 与门层矩阵（SPT8 × SG8）

#### 3.5.1 注册表 policy（`sell-point-type-router.js` L176-250；源码实测/`_test_sell_point_type_router` A 段）

| sellPointType id | label | condition（文本模板摘要） | policy（注册表对象） | 有效激活（`resolveSellGateActivation`） |
|---|---|---|---|---|
| `market_maker_loss` | 做市币止损 | `(marketMakerBuyTypeCondition()) AND profitPercent <= -25` | `{famousHold:'skip', smartHold:'skip', machineHold:'skip'}` | F/S/M skip；recovery active；stall/activity skip |
| `mega_cap` | 极高市值（价格已经足够高） | `(marketMakerBuyTypeCondition()) AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180` | 同 `market_maker_loss` | 同上 |
| `ultra_cap` | 超高市值（基本确认金狗） | `marketCap >= 27` | `{}` | F/S/M/R active（默认）；stall/activity skip |
| `high_cap` | 高市值（已经大涨） | `marketCap >= 13.4` | `{}` | 同上 |
| `mid_cap` | 中等市值（小涨幅） | `marketCap >= 8.1` | `{smartHold:'skip', machineHold:'skip'}` | famous active；smart/machine skip；recovery active |
| `low_cap` | 低市值（尚未脱离地面） | `marketCap >= 6` | `{famousHold:'skip', smartHold:'skip', machineHold:'skip'}` | F/S/M skip；recovery active |
| `normal` | 地板市值（接近发行价） | `null`（兜底） | 同 `low_cap`（独立字面量） | 同 low_cap |

补充：
- `marketMakerBuyTypeCondition()` 文本（SPT8，13 个做市系买入类型 OR）由 `market-maker-types.js` 生成（`fa-shared-constants.md` §4）；实测 `mega_cap.condition()` 全文：
  `"(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption') AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180"`。
  `market_maker_loss` 同前缀 `... AND profitPercent <= -25`。
- 全类型 `recoveryHold` 维度均未列 → 全 active（`_test_sell_point_type_router` A20）。
- 全类型 `stallQuietHold` / `activityHold` / `spikeExempt` 均未列 → 全部缺省关闭（A22/A22b/L0b）。
- 协议域（`SELL_POLICY_VALUE_DOMAIN`）：`famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/spikeExempt` 各 `['skip']`；`validatePolicyDims` 允许开关维度值 `'skip'` 或 `'active'`（实验级覆盖显式取消 skip）；对象维度 `stallQuietHold`/`activityHold` 只接受 `'skip'` 或对象（形状校验见 `strategy-engine-legs.md` §4.4.4）。
- `effectiveSellPointTypePolicy(type, policyById)`：`ov = policyById || null`；`star = ov && ov['*']`；`own = ov && hasOwnProperty(ov,type.id) ? ov[type.id] : null`；`!star && !own` → `type.policy`（**原对象引用不变**，测试 C28）；否则 `{...type.policy, ...(star||{}), ...(own||{})}`（`*` 先、类型专属后覆盖；**对象维度整体覆盖不逐键合并**，缺键由门层补 defaults）。
- 实测（probe `spt`）：`classifySellPointType({marketCap:40, tokenAgeAtMcap40Sec:180, boughtByPointType:'market_maker_regular_pit'})` → `{type:'mega_cap', version:'SPT8', policy:{famousHold:'skip',smartHold:'skip',machineHold:'skip'}, snapshot:{boughtByPointType:'market_maker_regular_pit', marketCap:40, tokenAgeAtMcap40Sec:180}, note:'≥ 40 BNB ≈ $29.8K', label:'极高市值（价格已经足够高）'}`；`{boughtByPointType:'mm_early_confirm', profitPercent:-25, marketCap:10}` → `market_maker_loss`（快照 `{boughtByPointType, profitPercent}`）；`{marketCap:'abc'}` → `normal`（快照 `{}`）。
- 分类本体（首匹配阶梯、ConditionEvaluator 求值、异常 fail-safe 不命中、快照 `_refsOf`、激活表跳过）归 `point-type-routing` spec；测试锚 `_test_sell_point_type_router.cjs` 107 通过（A1-A24、B1-B17、C1-C37、D1-D10、E1-E3）。

#### 3.5.2 门层激活与配置开关的叠加（完整真值表）

对每个 `sellPointType` 的有效 policy，实际 `activated`（§3.4.4）：
- `famous_hold`：policy `famousHold !== 'skip'` 且 `cfg.famousHold` 存在（normalized cfg 恒有；`hasCfg`）。
- `smart_hold`：policy `smartHold !== 'skip'` ∧ `cfg.smartHold.enabled === true`（默认 true）。
- `machine_hold`：policy `machineHold !== 'skip'` ∧ `cfg.machineHold.enabled === true`（**默认 false**：`{enabled:true}` 归一后 `machineHold.enabled=false`，须显式 `{machineHold:{enabled:true}}` 或 `{machineHold:{}}`（段在场即开）才激活；`_test_sell_gate_layer` M1-M4 / C4）。
- `recovery_hold`：policy `recoveryHold !== 'skip'` ∧ `cfg.recoveryHold.enabled === true`（默认 true）。
- `stall_quiet_hold`：policy 维度为 truthy 对象（非 'skip'）；缺省全类型 skip。
- `activity_hold`：policy 维度为 truthy 对象（非 'skip'）；缺省全类型 skip。
- `weak_zhuang`：不看 policy、不看 config；`activation = leg.sellKind==='detection' && leg.passGate==='weak_zhuang'`（否则 offBy `not_detection_signal` / `bound_to_other_pass_gate`）；`blocked = activation && !hit`。
- 无 cfg 段（`!cfg || !cfg.famousHold`）且非检测腿：`judgeSellGateLayer` 早退，**仍返回 5 键** `{blocked:false, rule:null, info:null, pointType:null, gateLayer:null}`（无门层数据，但两键在场）；若是检测腿：进核，过滤门全部 `config_off`，通过门照常。

#### 3.5.3 豁免/特例矩阵（哪个腿豁免哪些门）

| 触发腿身份 / 信号态 | famous_hold | smart_hold | machine_hold | recovery_hold | stall_quiet_hold | activity_hold | 依据行 |
|---|---|---|---|---|---|---|---|
| `entrySmallSellBundleExitLeg`（cond 含 `secSinceEntrySmallSellBundle`） | 豁免 `small_sell_bundle_exit` | 同 | 同 | 同（hit=false；exempt 码） | 不适用（非断流腿） | 不适用（非下跌腿） | L337, L366, L390, L402, L411, L452 |
| `dipBounceExitLeg`（cond 含 `boughtByPointType == 'late_pit_shakeout_reclaim' AND` 且含 drawdown 因子） | 豁免 `dip_bounce_exit` | 同 | 同 | 同 | 不适用 | 不适用 | L330-332, L367, L391, L403, L411 |
| `profitLockLowTierExempt`（profitLock 腿 ∧ 分档市值<15） | 豁免 `profit_lock`（`profitLockFsExempt`） | 同 | 豁免 `profit_lock`（`profitLockExempt`） | **豁免 `profit_lock`（hit=false）** | hit 加 `!low` | hit 加 `!low` | L316, L321, L325, L368, L394, L403, L411, L425, L435 |
| `profitLockHighTierExempt`（profitLock 腿 ∧ 分档市值≥15 ∧ tokenAgeSec≤90） | 豁免 `profit_lock`，**但 boughtByPointType ∈ `PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES`（=`market_maker_late_pit`）时不豁免** | 同 | 豁免 `profit_lock`（无类型例外） | **不豁免**（仅 low 豁免） | 不适用 | 不适用 | L318-325, L368, L394, L403 |
| `spikeTrimExempt`（cond 匹配 `/\bchg5Pct\s*>=/` ∧ policy.spikeExempt==='active'） | 豁免 `spike_trim` | 同 | 同 | **不豁免**（recoveryHit 无该条件） | 不适用 | 不适用 | L301-302, L369, L394, L403 |
| `mmLossBrokenExempt`（做市类型买入 ∧ pp<0 ∧ (gap64<75 ∨ idle≥55)） | 豁免 `mm_loss_broken` | 同 | **不豁免** | **不豁免** | 不适用 | 不适用 | L339-341, L370, L395 |
| `mmShapeBrokenLongExempt`（mm_shape 豁免类型 ∧ `mmShapeBrokenSec>=3` ∧ 下跌/破位做市腿） | 豁免 `mm_shape_broken` | **不豁免** | **不豁免** | **不豁免** | 不适用 | 不适用 | L347-350, L371 |
| `downtrendConfirmedExempt`（finite pp≤0 ∧ fallSec≥15 ∧ fallDepth≥15；flex 腿读 flex 键） | 豁免 `downtrend_confirmed` | 同 | **不豁免** | **不豁免** | 不适用 | 不适用 | L351-353, L372, L395 |
| `downtrendLeg`（cond 含 `fallLegSec`，T257） | `hit=false`（exempt 不变；`triggerRule` T257） | `hit=false`（同） | 不适用 | 不适用 | 不适用 | 不适用 | L396, L573-574 |
| `stallLeg`（cond 含 `idleSecSinceLastSubstantialTick`，T233） | 照常拦（时间键衰减） | 照常拦 | 照常拦 | **`hit=false`**（`triggerRule` T233；`exempt` 变 false） | 管辖（hit 判据） | 不适用 | L411, L452, L578 |
| `famousCheapExit`（cheapExitBuyBnb>0 ∧ nearBuy≥线 ∧ recentSell>0） | 豁免 `famous_cheap_exit` | 无镜像（T183 无低价建仓豁免） | 不适用 | 不适用 | 不适用 | 不适用 | L356-358, L373 |
| `smartUnwound`（smartBigPosRemainPct ≤ unwoundReleasePct，且 `unwoundReleasePct>0`） | 无 | 豁免 `smart_unwound`（time+state 臂一并让位） | 不适用 | 不适用 | 不适用 | 不适用 | L386-395 |

注意：上表「不适用」指该腿结构上不满足该门触发腿签名（如 stall 门仅 `stallLeg`、activity 门仅 `downtrendLeg`），但门行仍恒算并展示 `hit:false`。

---

### 3.6 卖侧分析辅助模块

> **通用约定（QA N8）**：本节各卖腿常量对象（`DIP_BOUNCE_EXIT_SELL_LEG`、`PREMISE_FAIL_EXIT_SELL_LEG`、`HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG`、`PROFIT_LOCK_SELL_LEGS`）中的 `description` 为长中文字符串，正文未在此逐字复制——实现与 fixture 必须以 JS 源（`dip-bounce-exit.js` L37-41、`premise-fail-exit.js` L37-44、`high-profit-no-backing-exit.js` L56-66、`profit-lock-exit.js` L93-99 模板）**逐字录制整腿对象**，Rust 常量逐字嵌入；不得用省略号或改写文案。其余字段在本节逐项给出。

#### 3.6.1 `profit-lock-exit.js`（高点回撤锁利；T360/T440）

- 常量：`PROFIT_LOCK_HIGH_TIER_MIN_MCAP=15`、`PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC=90`、`PROFIT_LOCK_TIER_MCAP_KEY='mcapPeakBnb'`、`PROFIT_LOCK_LEGACY_TIER_MCAP_KEY='marketCap'`、`PROFIT_LOCK_DRAWDOWN_KEY='drawdownFromHighestSinceLastBuy'`。
- `PROFIT_LOCK_MCAP_TIERS`（顺序固定；**5 档每项完整字段含 `key`/`nameLabel`，实测**）：
```js
[
  { id:'profitLockExitMega',  key:'Mega',  minMcap:40,   maxMcap:null, drawdownPct:-20, label:'极高市值≥40',   nameLabel:'极高市值≥40' },
  { id:'profitLockExitUltra', key:'Ultra', minMcap:27,   maxMcap:40,   drawdownPct:-25, label:'超高市值27~40', nameLabel:'超高市值27~40' },
  { id:'profitLockExitHigh',  key:'High',  minMcap:15,   maxMcap:27,   drawdownPct:-30, label:'高市值15~27',   nameLabel:'高市值15~27' },
  { id:'profitLockExitMid',   key:'Mid',   minMcap:10,   maxMcap:15,   drawdownPct:-40, label:'中高市值10~15', nameLabel:'中高市值10~15' },
  { id:'profitLockExitLow',   key:'Low',   minMcap:null, maxMcap:10,   drawdownPct:-45, label:'低市值<10',      nameLabel:'低市值10以下' }, // ★ label ≠ nameLabel
]
```
（每项 frozen；字段顺序 `id,key,minMcap,maxMcap,drawdownPct,label,nameLabel`。）
- `tierClause(t)`：`parts = []`；`t.minMcap != null` → `` `mcapPeakBnb >= ${t.minMcap}` ``；`t.maxMcap != null` → `` `mcapPeakBnb < ${t.maxMcap}` ``；`parts.push` `` `drawdownFromHighestSinceLastBuy <= ${t.drawdownPct}` ``；`parts.join(' AND ')`。
- `buildProfitLockCondition(tiers = PROFIT_LOCK_MCAP_TIERS)`：`` `(${tiers.map(t => `(${tierClause(t)})`).join(' OR ')})` ``。实测全文见 probe `plCond`（五档 OR）。
- `isProfitLockExitCondition(condText)`（L69-73）：`if (!condText || !condText.includes('drawdownFromHighestSinceLastBuy')) return false`；`if (condText.includes('mcapPeakBnb')) return true`；`return condText.includes('marketCap') && !condText.includes('boughtByPointType')`。（旧包 `marketCap+drawdown` 且不带 `boughtByPointType` 前缀才认；做市卖腿带前缀 → false。）
- `profitLockTierBasis(condText)`（L76-79）：`condText && condText.includes('mcapPeakBnb') ? 'mcapPeakBnb' : 'marketCap'`。
- `PROFIT_LOCK_SELL_LEGS`（5 条，§实测 F1/F2）：每条 `{id, name:`高点回撤锁利-${t.nameLabel}-即刻全清`, action:'sell', cards:'all', priority:0, condition:tierClause(t), bypassDebounce:false, sellDebounce:{debounceMs:1500,minTicks:3,maxWaitMs:60000}, cooldownSec:null, maxExecutions:null, description: <模板见下>}`；`Object.freeze(Array)`，每项 frozen；键序 `id,name,action,cards,priority,condition,bypassDebounce,sellDebounce,cooldownSec,maxExecutions,description`。
  - 实测 5 条腿名（**Low 用 `nameLabel` 而非 `label`**）：
    `高点回撤锁利-极高市值≥40-即刻全清` / `高点回撤锁利-超高市值27~40-即刻全清` / `高点回撤锁利-高市值15~27-即刻全清` / `高点回撤锁利-中高市值10~15-即刻全清` / **`高点回撤锁利-低市值10以下-即刻全清`**。
  - `description` 精确模板（L93-99；逐档代入 `i+1`、`t.label`、`t.drawdownPct`；**fixture 必须从 JS 录制 5 条全文**，不得以省略号/手写代替）：
    `` `【T440 高点回撤锁利拆分腿 ${i + 1}/5：${t.label} 档】2026-12-21 用户裁定「『从最高点下跌止损臂』中的市值，依然改成买入后最高市值，而不是当前市值，也把这一个卖出臂，拆分成多个」——分档基准=买入后最高市值 mcapPeakBnb（FA 持仓期峰市值，T107 键），${t.label} 档自峰回撤 drawdownFromHighestSinceLastBuy <= ${t.drawdownPct}% → 确认窗 1500ms·3tick·上限 60s 后全清（全策略可用：不限定买入点类型；priority 0 / cards:'all'）。原 T360 五档 OR 单腿 profitLockExit 拆成五条互斥卖腿之一（逐帧等价）。门层分档豁免按 mcapPeakBnb：<15 低两档任何过滤门不拦（exempt=profit_lock）；≥15 高三档仅币龄 tokenAgeSec ≤90s 时豁免 famous/smart/machine 三在场门（late_pit 的 famous/smart 拦截保留）。条件引用 mcapPeakBnb + drawdownFromHighestSinceLastBuy → sell-gate-layer / classifyExitKind 按签名识别（归 mm_exit）。` ``
  - 五条条件：
  - `profitLockExitMega`: `mcapPeakBnb >= 40 AND drawdownFromHighestSinceLastBuy <= -20`
  - `profitLockExitUltra`: `mcapPeakBnb >= 27 AND mcapPeakBnb < 40 AND drawdownFromHighestSinceLastBuy <= -25`
  - `profitLockExitHigh`: `mcapPeakBnb >= 15 AND mcapPeakBnb < 27 AND drawdownFromHighestSinceLastBuy <= -30`
  - `profitLockExitMid`: `mcapPeakBnb >= 10 AND mcapPeakBnb < 15 AND drawdownFromHighestSinceLastBuy <= -40`
  - `profitLockExitLow`: `mcapPeakBnb < 10 AND drawdownFromHighestSinceLastBuy <= -45`
- 真值表（`_test_profit_lock_exit.cjs` B1-B6 / probe `plEval`）：分档只看 `mcapPeakBnb`（当前 `marketCap` 不影响）；恰线 `<=` 命中、`+0.01` 不；缺 `mcapPeakBnb`/`drawdown...`（null/undefined/NaN）恒 false；五腿 union ≡ 原单腿 OR 网格 14×14；`marketCap` 刻意给另一档不改变结果。
- 门层消费见 §3.4.3/§3.5.3；离场 kind 由 `stall-sell-leg.classifyExitKind` 归 `mm_exit`（测试 E1/E2；不属本 spec 展开）。主包同步断言见 `_test_profit_lock_exit` F3（主包 5 腿顺序紧接 mmBreakdownExit、旧 `profitLockExit` 已移除）。

#### 3.6.2 `dip-bounce-exit.js`（T387 波段坑位反弹专属卖腿）

- 常量：`DIP_BOUNCE_EXIT_BUY_TYPE='late_pit_shakeout_reclaim'`、`DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT=-10`、`DIP_BOUNCE_EXIT_MAX_HOLD_SEC=1800`。
- `DIP_BOUNCE_EXIT_CONDITION`（L23-25）精确：
  `"boughtByPointType == 'late_pit_shakeout_reclaim' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)"`（注意 `AND (` 间空格与运算符文本；无空格差异由模板常量拼出，Rust 固定字符串）。
- `DIP_BOUNCE_EXIT_SELL_LEG`：`id:'dipBounceExit', name:'波段坑位反弹-回撤止盈即刻全清', action:'sell', cards:'all', priority:0, condition:DIP_BOUNCE_EXIT_CONDITION, bypassDebounce:true, cooldownSec:null, maxExecutions:null, description:...`（freeze）。
- 门层：按 `condText.includes("boughtByPointType == 'late_pit_shakeout_reclaim' AND") && condText.includes('drawdownFromHighestSinceLastBuy')` 识别 → famous/smart/machine/recovery 四在场门豁免 `dip_bounce_exit`；其余门不适用（§3.5.3）。
- 实测：作者探针 `sgDipBounce`（high_cap，famous/smart/machine 三门证据齐 → `exempt:'dip_bounce_exit'`、summary exempt 3、放行）；**现有 JS 单测对 dipBounce 签名门层豁免无覆盖**——`grep -n 'dipBounce\|dip_bounce\|late_pit_shakeout_reclaim' test/_test_sell_gate_layer.cjs` 零命中（无 E/L 段）；现有仅 `_test_profit_lock_exit.cjs` A6 的负例（dipBounce 条件不被误识为 profitLock）。须在新增 `sell-gate-layer.json` 中补 dipBounce 门层豁免 fixture（并标注为 QA B10 新增覆盖）。

#### 3.6.3 `premise-fail-exit.js`（T367 早买前提失效因子卖腿）

- `PREMISE_FAIL_EXIT_CONDITION = `${PREMISE_FAIL_FACTOR} == 1``，其中 `PREMISE_FAIL_FACTOR='entryPremiseFailed'`（`entry-premise.js` L29）→ 实测 `"entryPremiseFailed == 1"`。
- `PREMISE_FAIL_EXIT_SELL_LEG`：`id:'premiseFailExit', name:'早买前提失效-超时全清', action:'sell', cards:'all', priority:0, condition:PREMISE_FAIL_EXIT_CONDITION, bypassDebounce:true, cooldownSec:null, maxExecutions:null, description:...`（freeze）。
- 机制：FA 因子 `entryPremiseFailed` 由 FA buildFactorMap 随 now 现算（待确认 ∧ 未确认 ∧（now 严格超过 sinceMs+timeoutMs ∨ 确认腿门拒置 failed）→ 1；无前提/已确认/未超时 → 0）；本腿为普通卖腿，**无任何门层签名豁免**，正常走 SPT 分类 + 门层；卖出成功分支按签名撤回本轮完成交易对并复位入场锚（M5 引擎）。
- 边界：FA 因子公式在 `richer-fa`（T4b/entry-premise spec）实现；本模块只导出条件/腿常量。测试锚：`_test_entry_premise.cjs`（**基线红：48 通过 / 1 失败（exit 1）**——仅 I1 `POLICY` deepEqual 因注册表 policy 臂集合漂移：多 `mm_small_bundle_share_high`/`mm_post_peak_small_buy_dominant`/`mm_reg_launch_bundle_cluster_dom`、少 `mm_early_same_wallet_roundtrip`；与 premise-fail-exit 纯常量无关，重放时不得整文件当绿；本 spec 只引用其 premise 因子常量/条件锚）、`_test_high_profit_no_backing_exit.cjs` D1（主包末位顺序含 premiseFailExit）。

#### 3.6.4 `high-profit-no-backing-exit.js`（高点无背书止盈）

- `HIGH_PROFIT_NO_BACKING_EXIT = Object.freeze({SIGNATURE_FACTOR:'famousLifetimeBuyBnb', MIN_PEAK_PROFIT_PCT:180, MIN_TOKEN_AGE_SEC:30, MAX_FAMOUS_LIFETIME_BUY_BNB:0.47})`。
- 条件精确：`peakProfitPct >= 180 AND tokenAgeSec >= 30 AND famousLifetimeBuyBnb < 0.47`。
- 腿：`id:'highProfitNoBackingExit', name:'高点无背书止盈-全清', action:'sell', cards:'all', priority:2, condition:COND, bypassDebounce:true, cooldownSec:10, maxExecutions:null`（无 `sellDebounce` 键，freeze）。
- `isHighProfitNoBackingExitCondition(condText)`（L73-78）：`typeof condText === 'string' && includes('peakProfitPct >=') && includes('tokenAgeSec >=') && includes('famousLifetimeBuyBnb <')`（**仅 helper，不接入 sell-gate-layer**；测试 B1 源码锁）。
- 恰线/缺键（`_test_high_profit_no_backing_exit.cjs` A3-A4 / probe `hpEval`）：peak 180 触发 / 179.99 不；age 30 触发 / 29.99 不；fam 0.469 触发 / 0.47 不（严格 `<`）/ 0 触发；peak/age/fam null 或缺失 → 条件恒 false（ConditionEvaluator 裸比较）；`fam=0` 是双向失败方向（名单缺失也 0 → 广泛止盈）；`fam=null` fail-closed 不触发。
- 门层：普通卖腿，无签名豁免（famous/smart/machine/recovery 照常拦；B2 实测 famous/smart hit=blocked=true, exempt=null; weak_zhuang offBy not_detection_signal）。

#### 3.6.5 `stall-restart.js`（T210 前期停滞再启动通路）

常量（L44-60）：`SR_STALL_MIN_SEC=60`、`SR_EXIT_MIN_BNB=0.03`、`SR_EXIT_MAX_SEC=2`、`SR_EARLY_WALLETS_MIN=12`、`SR_HOLDER_DUST_BNB=0.015`、`SR_HOLDERS_MIN=6`、`SR_RETENTION_MIN=0.55`、`SR_ATH_MAX_PCT=ACT_STAGE_HOT_MIN_ATH_VS_PCT`（实测 80）、`SR_VOL_MAX_BNB=5`。

`evaluateStallRestart(d)`（L69-100）：
- `legs` 字段映射（**每个键表达式都是 `d && d.<key>`，JS `&&` 返回第一个 falsy 值本身**）：
  `stallSec: d.burstLastGapSec`、`exitSide: d.stallRestartExitSide`、`exitBnb: d.stallRestartExitBnb`、`exitToAnchorSec: d.stallRestartExitToAnchorSec`、`waveRows: d.stallRestartWaveRows`、`earlyWallets: d.stallRestartEarlyWallets`、`volPreBnb: d.stallRestartVolPreBnb`、`holders: d.stallRestartHolders`、`buyers: d.stallRestartBuyers`（**只留痕不判**）、`retention: d.stallRestartRetention`、`athVsLaunchPct: d.athVsLaunchPct`。
- **`d` 边界逐值（QA B8/N6，实测）**：`legs` 对象**始终创建上述 11 个键**：
  - `d === null` → 11 键值全 `null`；
  - `d === 0` → 11 键值全 `0`；`d === false` → 全 `false`；`d === ''` → 全 `''`；`d === NaN` → 全 `NaN`（JSON 序列化显示 null，fixture 用 `$jsNumber` 编码）；
  - `d === undefined` 或 `{}` 或 truthy 原语（`5` / `'abc'` / `true`）→ 各键读取不存在的属性得 `undefined`：**对象上 11 个键存在且值为 `undefined`**（`Object.keys(legs).length === 11`），仅 `JSON.stringify` 省略这些键看起来是 `{}`；若 fixture 链路直接比对对象键存在性而非 JSON，须区分「键存在值为 undefined」与「键缺失」。
  - `fail`：`d=false`/`''`/`NaN`/`undefined`/`{}`/`5`/`'abc'` → 9 项全失败（`num()` 非有限/非数字均 false；`exitSide !== 'BUY'` true）；**`d=0` → fail 恰 6 项 `['stall','exitBuy','loneExit','earlyWallets','holders','retention']`**（`0` 是有限 number：`exitToAnchorSec<0||>2` 为 false、`athVsLaunchPct>=80` false、`volPreBnb>=5` false → 这三腿通过）；`d=null` → 9 项全失败。
- `num(v)` 同 isNum；`fail` 数组按固定顺序 push：
  1. `!num(stallSec) || stallSec < 60` → `'stall'`；
  2. `exitSide !== 'BUY' || !num(exitBnb) || exitBnb < 0.03` → `'exitBuy'`；
  3. `!num(waveRows) || waveRows !== 1`（严格等于 1）→ `'loneExit'`；
  4. `!num(exitToAnchorSec) || exitToAnchorSec < 0 || exitToAnchorSec > 2` → `'exitNearAnchor'`；
  5. `!num(earlyWallets) || earlyWallets < 12` → `'earlyWallets'`；
  6. `!num(holders) || holders < 6` → `'holders'`；
  7. `!num(retention) || retention < 0.55` → `'retention'`；
  8. `!num(athVsLaunchPct) || athVsLaunchPct >= 80` → `'coldStage'`（**恰 80 不命中**）；
  9. `!num(volPreBnb) || volPreBnb >= 5` → `'volume'`（**恰 5 不命中**）。
- 返回 `{hit: fail.length === 0, legs, fail}`。
- 实测（probe/测试）：`full` 命中 `{hit:true, fail:[]}`；`srNull` fail 全 9 项按序；`srMiss`（ath=80, vol=5）fail `['coldStage','volume']`；边界表（`_test_stall_restart` A 段）：59/60、0.0299/0.03、2/3、11/12、5/6、0.549/0.55、79.9/80、4.999/5；任一腿 null → 不命中；无静默段（`burstLastGapSec:null`）→ 不命中；`SR_ATH_MAX_PCT === ACT_STAGE_HOT_MIN_ATH_VS_PCT`。
- 下游：`cheat-snapshot.js` 实际产出 **9 个 `stallRestart*` 键**（`stallRestartExitSide`、`stallRestartExitBnb`、`stallRestartExitToAnchorSec`、`stallRestartWaveRows`、`stallRestartEarlyWallets`、`stallRestartVolPreBnb`、`stallRestartHolders`、`stallRestartBuyers`、`stallRestartRetention`）+ `burstLastGapSec` + `athVsLaunchPct`（**共 11 个输入键**）与用 `SR_HOLDER_DUST_BNB` 折换算样持仓者；`CheatCheckService.actFrontRoute` 中 `act==='low' && stallRestart` → `restart_exempt`（与 burst 同级跳过 cheat 直进 BP）；`cheat-state-builder` 不渲染该原料（Jev 输入零变化）；本 spec 只负责纯函数判定（snapshot/actFront 归对应 M3 spec）。

#### 3.6.6 `participant-profile.js`（T193 参与者 GMGN 画像观察键）

常量：`PARTICIPANT_PROFILE_VERSION='PP1'`、`BOT_TAGS=['gmgn','gmgn_go','arbitrager']`、`SMALL_LOSER_MIN_USD=-2000`、`YOUNG_MAX_AGE_DAYS=30`、`DEFAULTS={topN:10, minBuyBnb:0.01}`。

`selectTopBuyers(tickRows, opts={})`（L40-56）：
- `opts` 默认值只在 **undefined** 时生效：显式 `opts=null` → 读 `opts.topN` 抛 `TypeError: Cannot read properties of null (reading 'topN')`（CJS 实测）。
- `topN = Number.isFinite(opts.topN) && opts.topN > 0 ? Math.floor(opts.topN) : 10`（注意 `topN:null`→`Number.isFinite(null)` false→默认）。
- `minBnb = Number.isFinite(opts.minBuyBnb) && opts.minBuyBnb >= 0 ? opts.minBuyBnb : 0.01`（0 合法=不过滤）。
- 遍历 `for (const r of (tickRows || []))`（QA B5）：**`tickRows` falsy（null/undefined/false/0/''）→ 回退 `[]` → 返回 `[]`；truthy 但不可迭代（`{}`、数字 `5`）→ 抛 `TypeError: (tickRows || []) is not iterable`；字符串 `'abc'` → 按字符迭代（每字符 `r.trade_type` undefined → 全部 skip）→ 返回 `[]`**。循环体：`!r || r.trade_type !== 'buy'` skip；`w = String(r.sender_address || r.trader_address || '').toLowerCase()`；`!w` skip；`bnb = Number(r.bnb_amount) || 0`；`agg.set(w, (agg.get(w)||0)+bnb)`。
- `[...agg.entries()].filter(([,bnb]) => bnb >= minBnb).sort((a,b)=>b[1]-a[1]).slice(0, topN).map(([wallet,bnb]) => ({wallet, bnb: Number(bnb.toFixed(4))}))`（聚合后过尘门；排序稳定，平手保留 Map 插入序；`toFixed(4)` 后 Number）。
- 实测（A1-A5）：sender null→trader 回落；sender 非空取 sender；只计 buy；同钱包聚合 0.09；单笔 0.005×3=0.015 过 0.01 线 / 0.009 不过；默认 top10。

`median(values)`（L59-63）：空 → null；`[...values].sort((a,b)=>a-b)`；返回 `s[Math.floor((s.length-1)/2)]`（**下中位**：偶数取 n/2−1 位；[10,20,30,40] → 20）。

`aggregateParticipantProfile(topBuyers, profiles, opts={})`（L72-126）：
- `opts` 同上仅 undefined 走 `{}`；显式 `opts=null` → 抛 `TypeError: Cannot read properties of null (reading 'nowSec')`（实测）。
- `nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : null`。
- 遍历 `for (const b of (topBuyers || []))`（与 `selectTopBuyers` 同：falsy→空；truthy 不可迭代抛 TypeError）：`row = profiles.get(b.wallet)`（`profiles` 为 Map；调用方保证 key 小写）。
  - `!row` → `wallets.push({wallet:b.wallet, buyBnb:b.bnb, miss:true})`；continue（**miss 不进任何分子分母**）。
  - `tags = Array.isArray(row.tags) ? row.tags.map(String) : []`；
  - `num(v) = v == null ? null : (Number.isFinite(Number(v)) ? Number(v) : null)`（**null/undefined 不得经 Number 变 0**；`''` → Number('')=0 且 finite → **0**！`Number(null)` 被前置排除；`'x'`→null）；
  - `hitInfo = {wallet, buyBnb, miss:false, tags, tokenNum:num(row.token_num), realizedProfit:num(row.realized_profit), winrate:num(row.winrate), createdAtSec:num(row.created_at_sec)}`；push 到 `hit` 与 `wallets`。
- `num(arr,k) = arr.map(h=>h[k]).filter(Number.isFinite)`；`pct(part,total) = total>0 ? Number((part/total*100).toFixed(1)) : null`。
- `tokNums = num(hit,'tokenNum')`；`rps = num(hit,'realizedProfit')`；`wrs = num(hit,'winrate')`；
- `botHit = hit.filter(h => h.tags.some(t => BOT_TAGS.includes(t)))`；
- `smallLoser = rps.filter(v => v <= 0 && v > -2000)`（**闭 0、开 −2000**：0 算，−2000 不算，−2001 不算，正不算）；
- `youngCount`：若 `nowSec == null` → `null`；否则 `withAge = hit.filter(h => h.createdAtSec != null && h.createdAtSec > 0)`；`youngCount = withAge.filter(h => nowSec - h.createdAtSec <= 30*86400).length`；
- 返回 `{version:'PP1', selected:(topBuyers||[]).length, profiled:hit.length, medianTokenNum: median(tokNums), medianRealizedProfit: rps.length ? Number(median(rps).toFixed(2)) : null, medianWinrate: median(wrs), smallLoserPct: pct(smallLoser.length, rps.length), youngPct: youngCount == null ? null : pct(youngCount, hit.filter(h => h.createdAtSec != null).length), botTagPct: pct(botHit.length, hit.length), wallets}`。
  - **young 分母细节**：分子要求 `createdAtSec > 0`，分母只排除 `createdAtSec == null`（`createdAtSec <= 0` 会进分母不进分子）；须逐字复刻。
  - 注意返回对象不含 `medianTokenNum` 的四舍五入、`medianWinrate` 也不舍入；`medianRealizedProfit` 先 `median` 再 `Number(toFixed(2))`。
- 实测（probe `ppAgg`：4 选 3 命中，tok [300,null,100]→下中位 100；rp [-50,-2000,0]→排序[-2000,-50,0] 下中位 -50；wr [0.2,0.4,null]→[0.2,0.4] 下中位 0.2；smallLoser: rps 有限 [-50,-2000,0] → 命中 -50,0 → 2/3=66.7；young: 10d/40d/null，nowSec-createdAt≤30d → 1/2=50（分母排除 null）；bot: gmgn/arbitrager 2/3=66.7）。B4 实测：年轻 10d→young，40d→非，createdAt null→分母外 → 50；`nowSec` 缺省 → `youngPct:null`。B6：`-5e9` 尾部中位数免疫 → −300；rp null 不进分母 → 100。B8：空输入 → `selected:0, profiled:0, medianTokenNum:null` 等。
- 服务挂点（`BuyPointCheckService.js` L131、L557-563、L709-732，属 BP 专项 spec）：`_ppEnabled = !!(config.participantProfile && config.participantProfile.enabled === true)`（缺省 false）；`_persist=true` 才跑 `_participantProfile(pull.rows)`，否则 `stats.ppSkippedDisabled++`（回测隔离：时序穿越防线）；`top=selectTopBuyers(rows)`；`!top.length → {version:'PP1', selected:0, profiled:0}`（**无 median 等键**）；按 50/批 `.from('gmgn_wallet_profiles').select('address,tags,created_at_sec,token_num,realized_profit,winrate').in('address', batch)`；error throw → 外层 catch 返回 `{version:'PP1', error: msg}`，`stats.ppErrors++`，fail-open 段级容错、门链 assess 不受影响；成功 `aggregateParticipantProfile(top, profiles, {nowSec: Math.floor(this._now()/1000)})`，`stats.ppAggregated++`；写入 `buy_point_analyses.snapshot_digest.participantProfile`（`_test_participant_profile` C1-C4/B1-B8）；观察键不进门（D1 源码锁：`factor-pre-buy-check.js` 零消费）；引擎 assessed 透传 `res.participantProfile`（D2 源码锁）。

#### 3.6.7 `mm-shape-monitor.js` / `entry-small-sell-bundle-exit.js` 门层消费契约（全量见 core specs）

- **`mm-shape-monitor`**（`fa-pure-monitors.md` §5 全量）：门层只消费 3 项——`MM_SHAPE_BROKEN_MIN_SEC=3`（`>=` 含端；测试 G5/strong shape lost）、`isMmShapeExemptBuyType(boughtPType)`（10 项清单，与 `MARKET_MAKER_BUY_TYPES` 刻意不同步的注意点见 core spec §5.1）、`isMmDownsideExitLeg(leg)`（`legConditionText` 双形状；正则 `boughtByPointType\s*==\s*'(?:MARKET_MAKER_BUY_TYPES join '|')'` ∧ `/\b(?:profitPercent|drawdownFromHighestSinceLastBuy)\s*<=?/`；排除 `!=` 臂、无亏损/回撤子句的腿、dipBounce/profitLock 等）。门层豁免只作用 `famous_hold`（`mm_shape_broken`）；`rowValue(famous_hold)` 对 exempt 类型且 `isNum(mmShapeBrokenSec)` 追加 ` · 破位时长=${fmt(...)}s`。
- **`entry-small-sell-bundle-exit`**（`fa-shared-constants.md` §8 全量）：`isEntrySmallSellBundleExitCondition(condText) = typeof condText === 'string' && condText.includes('secSinceEntrySmallSellBundle')`；门层识别为 `entrySmallSellBundleExitLeg` → famous/smart/machine/recovery 四门豁免 `small_sell_bundle_exit`（优先于所有其它豁免码链首）；其它门结构性不适用。

---

### 3.7 被拦视同未触发 / 冷却 / 去重契约（纯函数与策略层，执行归 M5）

1. **纯函数层**：`judgeSellGateLayer` 只返回 `{blocked, rule, info, pointType, gateLayer}`；`blocked = !dec.pass`（`dec.pass === !rows.some(r => r.blocked)`）。`rule` = 链序首个 blocked 门 id；`primary` 同。
2. **策略层（引擎）**（见 §3.4.5）：`blocked=true` → 不调用 `_emitSellSignal`、清卖确认去抖 pending、`touchStrategyCooldown(token,chain,legId,nowTs)` 起该腿冷却（被拦也起冷却，仅写钟不计数；`maxExecutions` 只数成交）、记录 blocked 信号行（连续拦截同 `(token,leg)` 同 rule 去重——日志与落行同 key；放行后清键重记）。冷却中该腿被 `StrategyEngine.evaluate` 跳过，高优先级被拦腿不再遮挡低优先级腿（硬止损等兜底）。
3. **确认窗关系**：被拦视同腿未触发 → 确认窗 pending 清除、重新起算；放行后去抖/确认窗正常走；硬出口（引擎级止损/毕业卖/cheat 清仓/burstCooldown/手工卖/回测强平）不过卖出门层（`_emitSellSignal` 收到 `sellGate=null` → 不落 `sellPointType`/`sellGateLayer` 段）。
4. **留痕**：成交与被拦卖信号都带 `metadata.sellPointType` + `metadata.sellGateLayer`（被拦行另带旧 `metadata.factorSellFilter` info）；被拦行 `metadata.execution_status='blocked'`、`executed=false`、`signal.reason='🛡 因子卖出过滤拦截（<rule>）'`、`metadata.execution_reason='因子卖出过滤拦截（<rule>）'`（**无 `🛡 `**，QA B6）；`sellGateLayer` section 形状见 §3.4.4。
5. **`_sellDebounceTypeKey`**（M5 边界）：腿带 `sellDebounceByType` 时才解析类型（优先门层 `fsf.pointType.type`，否则现分类）；冻结约束见 `richer-core/core-pure-modules.md`（`sell-debounce.js`）与 `_test_sell_debounce_leg_config`。

---

## 4. 边界与反例（测试锚 / 事故反证 / 差分 fuzz 点）

### 4.1 既有单测锚点（基线运行结果 = 2026-12-24 本地实测）

| 测试文件 | 基线结果 | 覆盖要点（对应本 spec 章节） |
|---|---|---|
| `test/_test_tpa_gate.cjs` | 29 通过 / 0 失败 | A 纯函数核（L70-166）；B 缓冲/索引/trim（L168-221）；C 零 DB/索引注入（L223-265）；D evaluate 语义矩阵（L267-350）；E 门层集成形状（L352-420）；§3.2 |
| `test/_test_tpa_conviction.cjs` | 32 通过 / 0 失败 | A 配置（L75-111）；B computeConviction（L113-191）；C gate（L193-250）；D 行/快照（L252-332）；E service 索引与端到端（L334-424）；F walletHistory（L426-571）；§3.1/§3.2 |
| `test/_test_factor_sell_filter.cjs` | 242 断言通过 | A-H、I/U/K/L、O、T219、T233、T246、T257/T257b（L51-720）；§3.3 |
| `test/_test_sell_gate_layer.cjs` | 164 通过 / 0 失败 | A 注册表（L180-215）；B 对拍基线（L217-301）；C SPT2 真值表（L303-405）；D 不变式（L407-494）；E 现场反证（L496-586）；F 包装层（L588-680）；G 源码锁（L682-749）；H 行为接线（L753-905）；I SG8（L906-930）；J stall_quiet（L932-1085）；K activity_hold（L1085-1354）；L 冲高落袋豁免（L1356-1451）；§3.4/§3.5 |
| `test/_test_sell_point_type_router.cjs` | 107 通过 / 0 失败 | A 注册表（L39-136）；B 分类真值表（L138-224）；C 实验级激活/policy 覆盖（L226-321）；D 启动防线（L323-397）；E 源码锁（L399-410）；分类本体归 `point-type-routing` 规格，本 spec 只引 policy/矩阵（§3.5） |
| `test/_test_profit_lock_exit.cjs` | 45 通过 / 0 失败 | A 条件结构（L55-105）；B 真值表（L107-185）；C 案源帧（L187-213）；D 门层豁免分档（L215-375）；E 离场 kind（L377-390）；F 卖腿形状（L392-437）；§3.6.1 |
| `test/_test_high_profit_no_backing_exit.cjs` | 14 通过 / 0 失败 | A 常量/形状/真值表（L56-120）；B 门层管辖（L122-161）；C FA 三键（L163-264）；D 主包（L266-297）；E 优先级共存（L299-369）；§3.6.4 |
| `test/_test_weak_zhuang_system.cjs` | 37 通过 / 0 失败 | A 买侧判据（L47-84）；B latch 键（L86-124）；C 通过门真值表（L126-192）；D 源码口径（L194-240）；E 包装层无配置（L242-360）；§3.4.3/§3.5 |
| `test/_test_stall_restart.cjs` | 73 通过 / 0 失败 | A 纯函数边界（L75-107）；B 真夹具（L109-160）；C 因子门（L162-200）；D actFront（L202-260）；E 版本/源码（L262-270）；§3.6.5 |
| `test/_test_participant_profile.cjs` | 19 通过 / 0 失败 | A selectTopBuyers（L41-81）；B aggregate（L83-151）；C 服务挂点（L153-240）；D 源码锁（L242-253）；§3.6.6 |
| `test/_test_entry_small_sell_bundle_exit.cjs` | 20 通过 / 0 失败 | 核心常量/门层/主包（已在 `fa-shared-constants.md` §8；本 spec 只引消费契约 §3.6.7） |
| `test/_test_mm_shape_monitor.cjs` | 97 通过 / 0 失败 | 核心三态/门层豁免（已在 `fa-pure-monitors.md` §5；本 spec 只引消费契约 §3.6.7） |
| `test/_test_backtest_tpa_tick_time.cjs` | 12 通过 / 0 失败 | A 事故现场；B `ensureTicksBlockTime`；C 修复后画像；D 源码锁（回测侧见 `richer-backtest/backtest-engine.md`；§3.2.6） |
| `test/_test_wallet_scorer.cjs`（O-2 依赖） | **214 通过 / 0 失败** | TPA legacy 字段 `score/ratio/zhuangScore...` 来源；权威归属 O-2 另立 spec；本 spec 仅锁接口 §3.2.7 |
| `test/_test_wallet_profile_builder.cjs`（O-2 依赖） | **103 通过 / 0 失败** | `buildProfileFromTicks` 29 键输出；权威归属 O-2 另立 spec；本 spec 仅锁接口 §3.2.7 |
| `test/_test_entry_premise.cjs`（仅引用锚） | **48 通过 / 1 失败（exit 1，基线红）** | 仅 I1 `POLICY` deepEqual 因注册表 policy 臂集合漂移（与 premise-fail-exit 纯常量无关）；重放不得整文件当绿（QA B10）；§3.6.3 |

> 说明（QA B10）：`_test_sell_gate_layer.cjs` 的 H/I/J/K/L 段含两引擎行为/源码锁（`FourMemeWssTradingEngine`/`BacktestEngine`/`AbstractTradingEngine`），属 M5 执行面；Rust M3 纯函数验收不包含这些段，行为面由 M5 对拍闭环。现有 JS 单测**未覆盖** dipBounce 门层豁免、`preloadRecentWalletTicks`/`preloadTokenProfiles`/`prewarmTokenProfiles` DB 形状、`_alignClassifiedAsOf`、`_normalizeTokenProfile` 全分支、`_packProfile` 高频率边界、`evaluateTpaGate` 非法 `convictionLines` throw、`evaluateStallRestart` falsy `d`、`SPIKE_LEG_SIGNATURE_RE` Unicode 边界 —— 须由本 spec §6.3 新增 fixture 覆盖。

### 4.2 事故现场反证（必须保留为 fixture 用例）

- **T266（`_test_backtest_tpa_tick_time`）**：回放 tick 缺 `block_time` → `new Date(undefined).getTime()`=NaN → as-of 截窗静默过滤（钱包画像恒空）。引擎修复=注入前 `ensureTicksBlockTime`；`setWalletTicksIndex` 只计数告警不改写；Rust `Tick` 契约要求 `block_time` 可解析（或在 adapter 层确保）。
- **T246 GLEAF**：做市票亏损+形态失去（`gap64<75` 或 `idle>=55`）→ famous/smart 豁免（不豁 machine/recovery）；线值探针 `gap64=75` 不豁 / `74.99` 豁；`idle=55` 豁 / `54.99` 不豁（`_test_factor_sell_filter` T246i；`_test_sell_gate_layer` E7）。
- **T257/T257b**：下跌腿签名（cond 含 `fallLegSec`）豁免 famous/smart；无签名腿但 `fallLegSecAfterEntry>=15 ∧ fallLegDepthPctAfterEntry>=15 ∧ pp<=0` 全腿豁免；`fallLegSecFlex` 腿读 flex 两键（`useFlexFall`）。深度旧线 12 不再豁免（E3b/T257h2）。
- **T233 断流腿**：`recovery_hold` 对 stall 腿不拦（冻结价格键不再永久拦截）；famous/smart 时间键自然衰减照拦；`triggerRule` 留痕 T233（E1b）。
- **T219 cheapExit**：`nearBuy>=0.2 ∧ recentSell>0` 豁免 famous（高市值档也豁免）。
- **T269**：`spikeExempt='active'` 且腿匹配 `/\bchg5Pct\s*>=/` → famous/smart/machine 豁免 `spike_trim`；recovery 不豁免；`chg5Pct <` 不匹配；默认注册表全未列=关闭；L6 缺省反证（写回 policy 即行为变化）。
- **T318 smartUnwound**：`smartHold.unwoundReleasePct` 缺省 20；`smartRemain <= 20` 放行（`smart_unwound`）；显式 0 关闭；`rowValue` 仅开启时追加「大持仓剩余」段；`famous_hold` 不受影响。
- **T360/T440 profitLock**：分档基准 `mcapPeakBnb`（旧包 `marketCap` 兼容）；低两档（<15）任何过滤门不拦（含 recovery）；高三档（≥15）仅 age≤90 豁免 famous/smart/machine（late_pit 的 famous/smart 例外保留）；`tokenAgeSec` 缺失 fail-closed 不豁免；D3/D4 突变反证（签名键替换/删除即失豁免）。
- **T390 mm_shape_broken**：只豁 famous；`mmShapeBrokenSec>=3` 含端；只对下跌/破位做市卖腿（正做市 `==` 子句 + 亏损/回撤子句）；late_pit 不纳入 `MM_SHAPE_EXEMPT_BUY_TYPES`。
- **T443 small bundle**：`secSinceEntrySmallSellBundle` 签名豁免四在场门，链首优先。
- **T387 dipBounce**：精确子串签名；四在场门豁免。
- **T298/D2（2026-12-04 weak_zhuang 事故）**：无 `factorSellFilter` 配置的 live 实验，检测腿宽条件 `realHoldDuration >= 60` 因包装层早退被短路 → 非弱庄票 61s 全清。修复=早退加 `&& !_detectionLeg`、`judgeSellGateLayer` 对 `!fh && hasDetectionLeg` 进核（`_test_weak_zhuang_system` E1/E4/E8 源码锁）。
- **T300 D7 machineHold 缺省关**：`normalize({enabled:true})` → machineHold.enabled=false；`_test_factor_sell_filter` U14-U19、`_test_sell_gate_layer` M1-M4。
- **T211 管辖线 50**：旧链 pp≥50 进管辖（0x4509 四帧 O1-O4）。
- **T265 续二/续三 缺省关**：`stallQuietHold`/`activityHold` 注册表五档皆未列 → 缺省关闭；J0/K0/K0b/K0c/K1/K2 真值表与缺省现场反证；两引擎行为 J5/K6；CCTV/草台班子现场帧 K8a/K8b。
- **T29X 通过门语义**：`blocked = activated ∧ !hit`（与过滤门相反）；`actTotalBnb30s=0.19` 恰线变热；`entryWeakZhuangShape` null fail-closed；act30 缺失 fail-open 归未热；主动信号 offBy；绑定其它通过门 offBy。
- **T318/`smartHold`** 跨门：T318 只改 smart 一行；famous 不受 smart 剩余比影响。
- **participant profile B4/B6 陷阱**：`Number(null)=0` 陷阱（null 不得进分母/变 0）；`-2000` 开下界；亿级套利伪值用中位数免疫。

### 4.3 差分 fuzz 必测点（JS vs Rust，零 DB 零网络）

1. **`computeConviction`**：随机 `tokenTicks`（含 null 元素、timestamp 与 block_time 两种时间源、timestamp=NaN/Infinity 回退、asOf 边界 `ts===asOf`、尘 tick 边界 `bnb === minTickBnb`/`minTickBnb=0`、`trade_type` 其它值、`token_amount` 0/负/字符串、wallet 回落 `wallet/sender/trader`、重复/乱序 tick、`netTokens` 三种容器与字符串数字、net=0/负/NaN、`zhuangTopN`>holder 数、`bigSharePct` 恰线、`top3BuyBnbRef`、`recentWindowSec` 边界、top 集合与 ledger 空项、所有 r1~r4 舍入半值如 x.x5）。
2. **`computeWalletHistoryQuality`**：`first` 同 ts 平手先后、更早 ts 更新保持 Map 顺序、`ts===f.ts`/`ts===asOf` 闭区间、outlier 严格 true vs 1、price_usd/price_bnb 回退与 <=0、category/missing ticks 回调抛错、`excludeCategories` 空/自定义、`currentTokenAddress` 匹配、`config` 非法 throw、`getTokenTicks` 非函数、`bestMultiple` 初值 1、`mult===2` 恰线 hit2x、`mult===1` 不加分。
3. **`aggregateWalletHistoryQuality`**：`items` 非数组/null、元素 null/字符串/缺键、net<=0 占位（top3 索引 quirk）、counted 0/负/字符串、score 非数、空数组、全非正。
4. **`evaluateConvictionGate`**：`lines` 非法优先 throw；`available` 非真（missing false/null/0/'true'）；`top1HoldFrac` NaN/Infinity/-Infinity/null/恰线；strength/willingness/convictionScore NaN/±Infinity/恰线/非 number 字符串；优先级交叉；缺 `zhuang`/`retail`。
5. **`evaluateTpaGate` / `buildTpaGateRow` / `buildTpaFactorsSnapshot`**：`lines` 缺省/部分/空对象；score/ratio 恰线、ratioInfinite、null/undefined；gmgnExempt truthy 变体；conviction 有/无 × enabled true/false/undefined/missing；**conviction 启用且 `convictionLines` 非法时 throw（`$jsThrow`，如 `{zhuangStrengthThr:'x'}` → `[TpaConviction] ...`）；`convictionLines:{}` 时输出 `{}` 且 row.line 阈值 `undefined`**；conviction `available` false 且带/不带 reason；`buildTpaGateRow` 各状态与 `isConviction` 判断、fmt 的 null/NaN/toFixed 边界、legacy ratioInfinite='∞'；snapshot 34 键与 nullable 转换（retention*100 toFixed(1) 半值、walletHistory available false/score 0）。
6. **`mergeConfig` / `resolveTpaLines`**：null/非对象/数组 exp；`walletScore` null/缺键/部分/params null；`gmgnFilter` null/部分/enabled 非 true；`conviction` null/部分/lines 部分/非对象；exp.lines 部分；字符串数字/Infinity/NaN；错误文案逐字。
7. **`TpaGateService` 内存路径**：`setWalletTicksIndex` 空/非数组/重复注入/双 null 钱包/缺 block_time 计数；`init/ingest/trim`（timestamp 优先、block_time fallback、null 行、cutoff 恰线、起点单调、重复 trim、token 索引同步、**钱包/token 行数不等时返回 `rows` 仅计钱包删行**、时钟回拨）；`_gmgnShareStats` map 缺一/全清仓/exemptPct 0/100/边界取整 toFixed(2)；`_collectTopHolders` 排序平手/字符串 net；`_computeFloatStats`；`_buildHoldingFactors` totalSupply 0/缺失/负；`_packProfile` **30 键**/highFreq 200 恰线/各 `??` 缺失；`_normalizeTokenProfile`（`!r→null`、category/flashCrashPeriod/violentCrashBlocks 默认、first_tick_time 字符串解析 vs 数字透传、classifiedAt/categoryVisibleAt 顶层优先于 profile、`Date.parse` 失败返回 NaN 保留、空字符串 falsy → null）；`_alignClassifiedAsOf` visMs > asOf 严格；钱包画像缓存命中条件 `(asOfTime - cached.ts) < cacheTtlMs`（asOf 回退时负差也命中；须逐字复刻；`_walletProfileCache.size>200000` 清空）。
8. **`normalizeFactorSellFilterConfig`**：全形状/未知键/数组/null/非 bool/`arms` 存在/负数/NaN/Infinity/字符串数字（注意 `${JSON.stringify}` 文案）；`machineHold.minNetBuyBnb<0` quirk；`smartHold.unwoundReleasePct` 0/100/100.1；`recoveryHold.minChg5Pct` 负值；错误消息逐字。
9. **`judgeFactorSellFilter` / `sell-gate-layer`**：以 `_test_sell_gate_layer` B 段方式——注入旧管辖 policy，对旧链 `judgeFactorSellFilter` 做 201,600 核心交叉 + 400,000 随机帧（配置变体 17 × 腿变体 11 × 因子池）逐位 `blocked+rule`；D 段随机 policy 300,000 帧不变式；再以注册表 policy 全 7 类型 × 因子池做决策核差分（Rust 必须独立产出同一 rows）。覆盖：缺省/显式配置段、enabled 开关、`fallLegSecFlex`、检测腿、spike 腿、profitLock 新旧条件、dipBounce/entrySmall/mmShape 签名、NaN/Infinity/负值/字符串强制转换。
10. **`evaluateStallRestart`**：`d` 为 null/**undefined/{}/0/false/''/NaN/5/'abc'/true**；每个键 null/undefined/NaN/±Infinity/字符串数字/恰线；`fail` 顺序（**d=0 恰 6 项；其余非命中形态 9 项**）；`legs` 11 键值保留 d 本身（falsy）或 undefined（truthy 原语），区分键存在 vs 缺失；`buyers` 不判。
11. **`selectTopBuyers`/`aggregateParticipantProfile`**：`rows` 为 null/undefined/false/0 → `[]`；`{}`/`5` → TypeError（不可迭代）；`'abc'` → 字符迭代返回 `[]`；`opts` 缺省 undefined 走 `{}`、**显式 null 抛 TypeError**；topN 缺省/NaN/0/负/小数；bnb 字符串/null；wallet 大小写与空串；tags 非数组/数值元素；row 字段 null/''/'abc'；空 top/空 profiles；全 miss；`nowSec` 0/负/NaN；中位偶数/奇数/单值；`smallLoserPct` 边界 0/-2000/-2000.0001；`youngPct` createdAtSec 0/负（分母细节）。
12. **`profit-lock-exit` 签名与条件**：旧包/新包/做市破位/dipBounce 条件串的 `isProfitLockExitCondition`/`profitLockTierBasis` 真值表；`buildProfitLockCondition` 自定义 tiers；ConditionEvaluator 对五档网格；**5 档完整对象（含 `key`/`nameLabel`，Low label≠nameLabel）与 5 条腿名/description 全文**。
13. **`SPIKE_LEG_SIGNATURE_RE`**：JS ASCII `\b` / JS `\s` 等价 matcher 的 Unicode 边界表（`xchg5Pct`/`é chg5Pct`/NBSP/tab/U+0085/U+3000/U+FEFF/'chg5Pct <' 等）+ 与 JS `RegExp.prototype.test` 随机文本差分 fuzz（`spike_leg_signature` fixture）。
14. **`judgeFactorSellFilter` info 两形状**：非管辖 37 键（含非管辖 recovery 命中）、管辖 43 键（末尾 6 键顺序）；断言键集合存在/缺失（非补 null）；`judgeSellGateLayer` 早退 5 键（`pointType:null, gateLayer:null`）vs 引擎包装层早退 3 键。
15. **`factor-sell-filter` 与 `sell-gate-layer` 的 info 差异**：`judgeSellGateLayer` 的 `info` 始终来自旧 `judgeFactorSellFilter`（即使决策按 SPT 分档；非管辖时 37 键、管辖 43 键）——测试 F2 断言 `info.recentFamousSellBnb=0.287`；F8 `metadata.factorSellFilter === res.info`。

---

## 5. 停用模块耦合（narrative / Jev / GMGN / OPB / 默认关服务）

1. **叙事 / Jev**：本 spec 全部模块**零依赖**叙事引擎、JevClient、`narrative*` 因子键；无 Jev 题集/版本 bump 影响。`gate-layer` 层序 `fp→tpa→af→cheat→bp` 中 TPA 是确定性纯计算段（不调 Jev）。Rust 迁移完全按现役因子代路径实现，不构造 Jev/LLM 调用。
2. **`tpaGate.gmgnFilter` 不是 GMGN API**：它消费 FA 内存 Map `faState._walletRoutedBuyBnb`（本盘经聚合路由买入 >0 的钱包，`AGGREGATOR_ROUTER_ADDRS` 见 core spec）；`gmgnFilter.enabled` 缺省 false（缺省零行为）；`exemptPct` 0-100 缺省 60；`gmgnExempt` 时 conviction 强制 `code='gmgn_exempt', hit=false`。无网络、无 DB。
3. **`participant-profile` 与 `gmgn_wallet_profiles` 表**：本表为离线脚本 `scripts/build-gmgn-wallet-profiles.cjs` 回填的 30d 快照（**读取保留**，OPB 不迁但有读取面）；`BuyPointCheckService` 挂点为观察键（`fourmemeWs.buyPointCheck.participantProfile.enabled` 缺省 false；`_persist=false` 回测跳过；查表失败 fail-open 段级容错）。停用默认下：无查表、digest 无段、stats 零计数；Rust 迁移纯函数 `selectTopBuyers`/`aggregateParticipantProfile` 全量（含 miss/边界），服务挂点随 BP 门（M3 `analysis.factor-gates`/BP spec）接入且必须保持默认 false 与回测 persist 门控。
4. **OPB（在线画像）不迁**（Gate 0 2026-12-24 确认）：`TpaGateService` 不依赖 OPB；只读 `token_profiles`（`_queryTokenProfileChunk` 等 DB 读取保留）。`token_profiles` 行形状归一 `_normalizeTokenProfile` 在本 spec。
5. **legacy preBuy / GMGN 旧条件 / 叙事直调条件链不迁**：本 spec 的 `factor-sell-filter` 是**卖出侧**旧过滤模块，**不是**买侧 legacy preBuy；两者不可混同。`factor-sell-filter` 必须迁移（对拍基线+info 形状）。
6. **`tpaGate` 的 `walletScore` / `wallet_profile_builder` 非停用服务**：它们服务现役 TPA 门 legacy 观察字段与 `conviction.enabled=false` 回滚；必须完整迁移（见 O-2）。
7. **回测对拍默认值**：`BacktestEngine` 构造 `TpaGateService(expConfig.tpaGate||{}, {alignClassifiedAsOf:true})`；`_isTpaGateActiveForLoad` 无激活 `tpaCheck` 时跳过预载/索引（回测提速），运行期 `activation.tpa==='skip'` 时 `judge`/门层不计算 TPA；本 spec 任何常量/字段不因停用而省略（全部迁移，含未激活路径）。
8. **`tpaCheck` dormant 面**：基线 29 pointTypes 无一激活 `tpaCheck`；临时开启对拍方式：直接以 `resolveGateActivation({tpaCheck:'active'})` 调 `decideGateLayer`（`_test_tpa_gate` E2-E5）或在测试专用注册表副本中为某 pointType policy 增加 `tpaCheck:'active'`（**不得改生产注册表/包**）。永久激活须用户裁定 + 改 `point-type-router` 注册表并重提取矩阵。
9. **`high-profit-no-backing-exit` 与 `premise-fail-exit`**：无门层豁免，受正常卖出门层管辖；`famousLifetimeBuyBnb` 在 famous 名单缺失/空时恒 0（失败方向=广泛止盈）属已知契约，须保留并在启动日志核对名单加载；无新 FA 键/无停用服务。

---

## 6. 验收清单

### 6.1 JS 基线（2026-12-24 本地实测；`perl -e 'alarm 180; exec @ARGV' node test/<file>`）

- 全部目标测试 **exit 0**：`_test_tpa_gate`（29/0）、`_test_tpa_conviction`（32/0）、`_test_factor_sell_filter`（242 断言）、`_test_sell_gate_layer`（164/0）、`_test_sell_point_type_router`（107/0）、`_test_profit_lock_exit`（45/0）、`_test_high_profit_no_backing_exit`（14/0）、`_test_weak_zhuang_system`（37/0）、`_test_stall_restart`（73/0）、`_test_participant_profile`（19/0）、`_test_entry_small_sell_bundle_exit`（20/0）、`_test_mm_shape_monitor`（97/0）、`_test_backtest_tpa_tick_time`（12/0）。
- 依赖测试（2026-12-24 本地实测）：`_test_wallet_scorer.cjs` **214 通过 / 0 失败**、`_test_wallet_profile_builder.cjs` **103 通过 / 0 失败**（O-2 权威归属另立 spec，但基线全绿可运行）。
- 仅引用锚（基线红）：`_test_entry_premise.cjs` **48 通过 / 1 失败（exit 1）**——仅 I1 `POLICY` deepEqual 因注册表 policy 臂集合漂移；与 premise-fail-exit 纯常量无关，重放时不得整文件当绿。
- `_test_sell_gate_layer.cjs` 的 H/I/J/K/L 行为段含引擎（`FourMemeWssTradingEngine`/`BacktestEngine`/`AbstractTradingEngine` 源码锁）与 `_emitSellSignal` 调用，属 M5 执行面；Rust M3 纯函数验收不含这些段，行为面由 M5 对拍闭环。

### 6.2 Rust 单元测试建议（`richer-analysis`；纯函数零 DB 零网络、时钟注入）

| 建议测试名 | 覆盖 | 对应 fixture id |
|---|---|---|
| `tpa_conviction_config_resolve` | 默认/覆盖/lines 合并/非法 throw 文案/`enabled:null`/excludeCategories | `tpa_conviction_config` |
| `tpa_conviction_compute_scenario` | 标准场景全部字段与舍入/尘门/asOf/排序/Net 三容器/5 种 unavailable | `tpa_conviction_scenario`、`tpa_conviction_unavailable` |
| `tpa_conviction_dust_and_window` | 尘线恰值/窗口闭区间/timestamp 优先/block_time Date.parse | `tpa_conviction_edges` |
| `tpa_conviction_wallet_history` | 3x5/5x2/5x1/流水盘剔除/asOf/outlier/price fallback/异常回调/disabled | `tpa_wallet_history` |
| `tpa_wallet_history_aggregate` | 加权/top3 索引 quirk/空/非正/字符串 | `tpa_wallet_history_agg` |
| `tpa_conviction_gate_order` | 四码优先级/恰线/NaN/±Infinity/lines 非法先 throw | `tpa_conviction_gate` |
| `tpa_gate_pure_core` | `resolveTpaLines`/`evaluateTpaGate` legacy×conviction×gmgnExempt×enabled×缺失/非法 `convictionLines` throw/`convictionLines:{}` 行为/`buildTpaGateRow` 五态/`buildTpaFactorsSnapshot` 34 键 | `tpa_gate_pure` |
| `tpa_gate_merge_config` | `mergeConfig` 全分支（含 walletScore null/params、conviction null/partial、gmgnFilter null） | `tpa_gate_merge` |
| `tpa_gate_service_memory` | set/init/ingest/trim（timestamp/block_time/cutoff/幂等/回拨/token 同裁；钱包/token 行数不等时 `rows` 只计钱包删行） | `tpa_gate_index` |
| `tpa_gate_evaluate_memory` | 内存索引 + 预填 tokenProfileCache 的 assess/insufficient/fail/gmgnExempt/top5/summary/conviction 命中与 unavailable/walletHistory 端到端 | `tpa_gate_evaluate` |
| `tpa_gate_pack_profile` | `_packProfile` 全字段/`isHighFreq=200` 恰线/`_normalizeTokenProfile`/`_buildHoldingFactors`/`_gmgnShareStats`/`_collectTopHolders`/`_computeFloatStats` | `tpa_gate_helpers` |
| `tpa_gate_limit_align` | `_alignClassifiedAsOf`（visMs > asOf 置 null；老数据回退 classifiedAtMs） | `tpa_gate_align` |
| `factor_sell_filter_normalize` | 全合法/非法形状与逐字 error；默认值（machineHold 缺省关）；arms 退役；quirk（minNetBuyBnb 负） | `fsf_normalize` |
| `factor_sell_filter_judge` | 全因子池×配置变体×腿变体（差分对拍旧 JS）**info 37/43 键两形状**与 rule 优先级 | `fsf_judge`、`fsf_info_nongov_37`、`fsf_info_gov_43` |
| `sell_gate_activation` | `resolveSellGateActivation` 6 键×skip/对象/truthy 变体 | `sgl_activation` |
| `sell_gate_arms` | `evaluateSellGateArms` 每个门/豁免/证据字段（含 recovery.exempt=false quirk、flex fall、spike/dip/entrySmall/profitLock/mmShape/weak） | `sgl_arms` |
| `sell_gate_decide_matrix` | 7 类型×门矩阵 + 9 类型 policy override + 配置 enabled + `!hasCfg` + 行/汇总/primary/triggerRule/value/line 逐字 | `sgl_decide`、`sgl_rows` |
| `sell_gate_judge_entry` | `judgeSellGateLayer` 恒 5 键（早退 `pointType:null, gateLayer:null` 在场）/检测腿无配置/info 来源（含非管辖 37 键传播）/pointType/section；引擎包装层早退 3 键对照（M5 契约） | `sgl_judge`、`sgl_judge_early`、`sf_evaluate_early` |
| `spike_leg_signature` | `SPIKE_LEG_SIGNATURE_RE` JS ASCII `\b` / JS `\s` 等价 matcher Unicode 边界表 + 随机差分 fuzz | `spike_leg_signature` |
| `tpa_gate_db_contracts` | `preloadRecentWalletTicks`/`preloadTokenProfiles`/`prewarmTokenProfiles`/`_fetchTokenProfiles`/`_fetchWalletTicks`/`_fetchWalletTicksBatch` DB 分支 stub supabase 形状、分页、MAX_PAGES 收缩、失败语义（throw/不写 cache/写 null） | `tpa_gate_db` |
| `tpa_gate_clock` | 固定 Clock：`evaluate` 的 `asOfMs` 回落与 `durationMs`、`initWalletTicksBuffer`/`trim` 缺省 now、`preloadRecentWalletTicks` 两处 `Date.now` | `tpa_gate_clock` |
| `sell_gate_legacy_parity` | （可选 post-impl 大样本）注入旧管辖 policy 与 `factor_sell_filter_judge` 差分（至少 fixture 记录的交叉子集 + Rust 侧 fuzz harness 可重放随机种子） | `sgl_legacy_parity` |
| `sell_side_profit_lock` | 条件模板/tiers 全字段（key/label/nameLabel）/tierClause/签名新旧/dipBounce 与 mmShapeBreak 不误识/5 条腿对象含 description 全文 | `profit_lock` |
| `sell_side_dip_premise_hp` | dipBounce/premiseFail/highProfit 常量、腿对象、签名 helper、恰线/缺键 | `sell_side_exits` |
| `stall_restart_eval` | 六腿边界/null 语义/fail 顺序/`d`=null/undefined/{}/0/false/''/NaN/5/'abc'（legs 11 键值 + fail 项数） | `stall_restart` |
| `participant_profile_top` | selectTopBuyers 聚合/尘门/排序/topN/大小写/falsy 非迭代/TypeError/字符串/opts null | `pp_top_buyers` |
| `participant_profile_aggregate` | miss/下中位/小亏带/young 分母/标签/空输入/opts null | `pp_aggregate` |
| `sell_gate_ids_and_shared_consts` | 引用 core 实际路径 `fa_shared_constants.rs`（`SELL_PASS_GATE_IDS` L273、`SELL_CAP_LINES`、`STALL_QUIET_HOLD_DEFAULTS`、`ACTIVITY_HOLD_DEFAULTS`）与 `fa_pure_monitors.rs`（`mm_shape`）；同一来源、不复制；未迁 `STALL_SIGNATURE_FACTOR`/`PREMISE_FAIL_FACTOR` 单点引用 | 复用 core fixtures |

### 6.3 Fixture 需求（建议路径 `rust/fixtures/analysis/`；QA §4.2 必补项已纳入）

- `tpa-conviction.json`（`tpa_conviction_config`、`tpa_conviction_scenario`、`tpa_conviction_unavailable`、`tpa_conviction_edges`、`tpa_wallet_history`、`tpa_wallet_history_agg`、`tpa_conviction_gate`）：输入与期望全部由 Node 探针从 JS 真实模块录制；须含 `$jsUndefined`/`$jsNumber`（NaN/±Infinity）编码、Map 编码；测试端不得自行补全输入。
- `tpa-gate.json`（`tpa_gate_pure`、`tpa_gate_merge`、`tpa_gate_index`、`tpa_gate_evaluate`、`tpa_gate_helpers`、`tpa_gate_align`、`tpa_gate_clock`、`tpa_gate_db`）：
  - `tpa_gate_pure` 须含 **`evaluateTpaGate` 非法 `convictionLines` 的 `$jsThrow`** 与 `convictionLines:{}` 的 row.line `undefined` 阈值例；
  - `tpa_gate_index` 须含「钱包与 token 各 2 行各裁 1 行 → `{rows:1,wallets:0}`」与「仅 token 删行 → `{rows:0,wallets:0}`」；
  - `tpa_gate_helpers` 须含 `_packProfile` 30 键全字段/`tokenCount=200` 恰线、`_normalizeTokenProfile` 全分支（`!r→null`、first_tick_time 字符串 vs 数字、顶层 vs profile 优先级、`Date.parse` 失败 NaN、空串→null）、`_buildHoldingFactors`/`_gmgnShareStats`/`_collectTopHolders`/`_computeFloatStats`；
  - `tpa_gate_align` 须含 `_alignClassifiedAsOf`（`categoryVisibleAtMs ?? classifiedAtMs` 严格 `>`，老数据回退 `classifiedAtMs`）；
  - `tpa_gate_clock` 固定 fake clock：`evaluate` 的 `asOfMs` 缺失/非法回落与 `durationMs`、`initWalletTicksBuffer`/`trimWalletTicksBuffer` 缺省 now、`preloadRecentWalletTicks` 两处 `Date.now`（**禁止依赖真墙钟**，O-5）；
  - `tpa_gate_db`（stub supabase 录制/断言，现有 JS 测试未覆盖）：`preloadRecentWalletTicks`（最新 id 首查、`lt('id',lastId)` 倒序分页、`MAX_PAGES=4000` 收缩、`new Date(block_time)` 过滤、升序 sort、`_liveTicksBufferStartMs = min`、失败 throw）、`preloadTokenProfiles`（100/批、并发 ≤8、`_queryTokenProfileChunk` 返回 null 不写 cache）、`_fetchTokenProfiles`（查询失败写 null）、`_fetchWalletTicks`/`_fetchWalletTicksBatch` DB 分支 query 形状与 error throw；
  - `_packProfile`/`_buildProfileFromTicks` 的 O-2 依赖：可先用 stub `buildProfileFromTicks` 锁 wrapper 字段；`evaluate` 端到端真实 profile 对拍须待 O-2 的 builder/scorer spec 落地后录制，**不得手写 profile 冒充 builder 真值**。
- `sell-gate-layer.json`（`fsf_normalize`、`fsf_judge`、`fsf_info_nongov_37`、`fsf_info_gov_43`、`sgl_activation`、`sgl_arms`、`sgl_decide`、`sgl_rows`、`sgl_judge`、`sgl_judge_early`、`sf_evaluate_early`、`sgl_legacy_parity`、`spike_leg_signature`）：
  - **B1**：`fsf_info_nongov_37`（含非管辖 `recovery_hold` 命中仍 37 键）、`fsf_info_gov_43`；断言键集合存在/缺失（不仅值；6 键缺失不补 null）；
  - **B2**：`sgl_judge_early`（`judgeSellGateLayer` 5 键，`pointType:null, gateLayer:null` 均在）、`sf_evaluate_early`（引擎包装层 3 键对照，M5 契约）；另加 `judgeSellGateLayer` 非管辖 37 键 info 传播；
  - **B7**：`spike_leg_signature` 含 Unicode `\b`/`\s` 表（`xchg5Pct`/`é chg5Pct`/NBSP/tab/U+0085/U+3000/U+FEFF/`chg5Pct <`）与随机文本差分 fuzz；
  - 每门真/假两侧 × 每条豁免链序 × 各类型 policy × 默认/显式配置（machineHold 开/关）× 检测腿/主动腿 × 手构/腿对象双形状；`rowValue`/`rowLine` 逐字字符串（含 fmt 舍入边界、-0、缺证据 '—'）；**dipBounce 签名门层豁免补 fixture（现有 JS 测试零覆盖，B10）**。
- `sell-side-analysis.json`（`profit_lock`、`sell_side_exits`、`stall_restart`、`pp_top_buyers`、`pp_aggregate`）：
  - **B3**：`PROFIT_LOCK_MCAP_TIERS` 5 完整对象（含 `key`/`label`/`nameLabel`，Low `nameLabel='低市值10以下'`）与 `PROFIT_LOCK_SELL_LEGS` 5 条**全字段（description 逐字全文）**；
  - **B5**：`pp_top_buyers`/`pp_aggregate` 含 `rows=null/undefined/false/0`、`{}`/`5`、`'abc'`、`opts=null` 的 `$jsThrow`/输出；
  - **B8**：`stall_restart` 含 `d=0/false/''/NaN/5/'abc'` 的 legs 快照（undef/NaN 用 `$jsUndefined`/`$jsNumber`）与 fail 项；
  - **N8**：dipBounce/premiseFail/highProfit 腿对象 `description` 从 JS 录制逐字全文。
- 交叉引用 fixture（不重复录制）：`core/fa-shared-constants.json`（`SELL_CAP_LINES`/`SELL_POLICY_VALUE_DOMAIN`/`STALL_QUIET_HOLD_DEFAULTS`/`ACTIVITY_HOLD_DEFAULTS`/`SELL_PASS_GATE_IDS`/`ENTRY_SMALL_SELL_BUNDLE*`/`MARKET_MAKER_BUY_TYPES`）；`core/fa-pure-monitors.json`（mm_shape）；`richer-strategy` 的 sell-point-type router fixtures（`SELL_POINT_TYPES` 注册表、分类真值表、policy resolve/validate、`effectiveSellPointTypePolicy`）。本 spec 的 §3.5 矩阵可在 Rust 集成测试中直接对 `SELL_POINT_TYPES` 注册表数据做断言。

### 6.4 inactive / dormant 临时开启对拍方式

- `sellPointTypes` 基线 7/7 全部 active → 无 inactive sellPointType；但**对象维度门**（`stallQuietHold`/`activityHold`）与 `spikeExempt` 缺省关闭，必须用实验级 policy 覆盖（`resolveSellPointTypePolicyOverride({'*':{...}})`）逐项临时开启对拍（J/K/L 段路径）。
- `tpaCheck`：无 pointType 激活（dormant）；对拍启用方式=向 `decideGateLayer` 传 `activation: resolveGateActivation({tpaCheck:'active'})`（纯函数面）或测试注册表副本给目标 type 加 `tpaCheck:'active'`；同时测 `resolveGateActivation` 缺键/脏值→skip。
- `machineHold` 缺省关：对拍需显式 `{enabled:true, famousHold:{}}` 或 `{machineHold:{enabled:true}}`（段在场即开）与缺省关两臂都测（M1-M4）。
- `profitLock` 新旧包签名（`mcapPeakBnb` vs `marketCap`）与 `PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES`（`late_pit`）两臂都测。
- 所有 29 pointType（含 inactive 18）与本 spec 无直接判定关系；其 policy `tpaCheck` 必须在 Rust `point-type-router` 全量数据中保留（缺省 skip），不得删键。

---

## 7. Rust 结构 / 切片建议（`richer-analysis`）

### 7.1 模块切分

```text
rust/crates/richer-analysis/src/
  tpa_conviction.rs      // TC1：conviction config/compute/wallet-history/gate
  tpa_gate.rs            // 纯函数核：lines/evaluate/row/snapshot/merge_config + 类型定义
  tpa_service.rs         // 内存态：TpaGateServiceState（wallet/token tick 索引、profile/token 缓存、trim）、evaluate_memory
  tpa_io.rs              // DB adapter traits（PrefetchTicks、TokenProfileRepo、Clock、Logger），实现在 richer-engine/web/cli 注入
  factor_sell_filter.rs  // 旧配置归一化 + 旧判定 + info（对拍基线）
  sell_gate_layer.rs     // 激活/arms/decide/rows/summary/section/judge；依赖 factor_sell_filter + profit_lock_exit + ...
  sell_side/
    profit_lock_exit.rs
    dip_bounce_exit.rs
    premise_fail_exit.rs
    high_profit_no_backing_exit.rs
    stall_restart.rs
    participant_profile.rs
  // 引用而非复制（richer-core 实际路径，QA N2）：
  //   fa_shared_constants.rs（SELL_CAP_LINES / SELL_POLICY_VALUE_DOMAIN / STALL_QUIET_HOLD_* /
  //     ACTIVITY_HOLD_DEFAULTS / SELL_PASS_GATE_IDS L273 + validate_sell_pass_gate L277 /
  //     MARKET_MAKER_BUY_TYPES / ACT_STAGE / ENTRY_SMALL_SELL_BUNDLE*）
  //   fa_pure_monitors.rs（MM_SHAPE_BROKEN_MIN_SEC L1402 / is_mm_shape_exempt_buy_type L1541 /
  //     is_mm_downside_exit_leg L1632）
  //   jsnum（jsnum.rs / jsnum/）
  // 未迁常量（QA N3）：STALL_SIGNATURE_FACTOR（stall-sell-leg 归属待定）/ PREMISE_FAIL_FACTOR
  //   （entry-premise 归 richer-strategy M3）需单点提供后引用，不得在 richer-analysis 复制字面量。
  // 引用而非复制（richer-strategy）：classify_sell_point_type / policy resolve/validate（或由调用方注入 ClassifiedSellPointType 以避免循环）
```

### 7.2 类型与接口建议

- `f64` 统一数值；`TimeMs = f64`（core `time`）；`Option<f64>` 无法表达「缺失 vs null vs NaN/Infinity」时，fixture 层使用 `JsValue`（`serde_json::Value` 或自建 enum，含 Missing/Undefined/Null/Bool/Number/String/Array/Object/Map），typed 生产入口接收强类型结构并在内部按 JS 语义求值。参考 `fa-pure-monitors.md` §3.1 的两层入口模式。
- `TpaTickIndex`：`HashMap<String, Vec<Tick>>` 钱包与 token 双索引（保序 Vec）；`set_wallet_ticks_index`/`init_wallet_ticks_buffer`/`ingest_wallet_tick`/`trim_wallet_ticks_buffer(now_ms)`；`trim` 返回 `Option<TrimResult>`、需保持 item 引用语义（Rust 用 `Vec::retain`/重建并记录 removed）。
- `TpaGateService`：泛型/依赖注入 `C: Clock`（`now_ms()`）、`L: Logger`、`R: TokenProfileRepo`（仅 DB 适配路径调用）；`evaluate_memory(&mut self, token_address, fa_state: &FaStateView, as_of_ms: Option<f64>) -> TpaResult` 零 DB、零系统时钟（`as_of_ms` None 时用 `clock.now_ms()`；`duration_ms` 用 clock 差）。`FaStateView` 字段：`wallet_net_tokens: OrderedMap<String,f64>`、`wallet_routed_buy_bnb: OrderedMap<String,f64>`、`creator_address: Option<String>`、`total_supply: f64`、`total_buy_tokens: f64`、`total_sell_tokens: f64`。
- `build_tpa_gate_row`/`build_tpa_factors_snapshot` 输出用 struct + serde（字段名与 JS 完全一致；`TPAPre_*` 用 serde rename 或 `#[serde(rename=...)]`；注意 `TPAPre_retention` 等 null 字段必须显式序列化为 null，不能 omit）。`tpaGate` section 在 gate-layer（M3 `gate-layer` spec）投影；本 spec 给出字段清单。
- `sell_gate_layer`：`SellGateConfig`（normalized fsf 结构 + 各段 enabled）、`SellGatePolicy`（有效 policy map，`stallQuietHold`/`activityHold` 可为 `Skip|Params`，`spikeExempt` 可选 `'active'`）；`evaluate_arms` 返回完整 `Arms`（含所有字段与 `ev`）；`decide` 返回 `SellGateDecision`（`rows` 为固定长度 7 的 `Vec<SellGateRow>`，字段完全按 §3.4.4；`exempt` 用 `JsOptionalString` 表达 `null`/`false`/string 三态——或 `enum ExemptValue { Null, False, Str(String) }`，序列化为 JS 原值）；`judge` 接受可选 `ClassifiedSellPointType` 或 classifier 回调。
- 字符串生成（`rowValue`/`rowLine`/`tpa` value）必须用 `format!` 精确复刻 JS 模板与 `jsnum::number_to_string`、`jsnum::to_fixed`、`jsnum::math_round`；建议为每个模板写 golden fixture（逐字断言）。
- `SellSide` 辅助模块均为纯常量/字符串/判定；`profit_lock_exit` 被 `stall-sell-leg`（M3 另一 spec）与 `sell_gate_layer` 共用（单一实现；`classifyExitKind` 依赖它）；`stall_restart`/`participant_profile` 纯函数。

### 7.3 建议切片（M3-T 编号供 PM 细化）

| 切片 | 内容 | 依赖 | 测试/fixture |
|---|---|---|---|
| A1 | `tpa_conviction.rs`（config/compute/walletHistory/aggregate/gate） | jsnum、core | §6.2 前 6 项 + `tpa-conviction.json` |
| A2 | `tpa_gate.rs` 纯函数核（lines/evaluate/row/snapshot/merge） | A1、jsnum | `tpa_gate_pure`/`tpa_gate_merge` |
| A3 | `tpa_service.rs` 内存态 + `evaluate_memory`（依赖 O-2 接口；DB adapter 接口留 trait） | A1/A2、wallet-profile/scorer 接口（O-2）、Clock | `tpa_gate_index`/`tpa_gate_evaluate`/`tpa_gate_helpers`/`tpa_gate_align` |
| B1 | `factor_sell_filter.rs`（归一化 + 旧判定 + info） | market_maker_types、stall_sell_leg 常量、jsnum | `fsf_normalize`/`fsf_judge` |
| B2 | `sell_gate_layer.rs`（activation/arms/decide/rows/section/judge） | B1、profit_lock/dip/premise/hp、mm_shape、entry_small、sell-point classifier（inject） | `sgl_*` + `sell-gate-layer.json` |
| C1 | 卖侧辅助：`profit_lock_exit`、`dip_bounce_exit`、`premise_fail_exit`、`high_profit_no_backing_exit` | core 常量/ConditionEvaluator（条件求值在 strategy/callers） | `profit_lock`/`sell_side_exits` |
| C2 | `stall_restart`、`participant_profile` | act_stage（core）、jsnum | `stall_restart`/`pp_*` |
| D1 | 集成/启动防线接线（M3 `gate-layer`/`point-type-router`/`abstract` 协作） | 上述 + strategy/core | `tpaCheck` dormant 激活对拍、policy 覆盖透传、M5 行为段由 M5 验证 |

依赖无环性说明：`richer-analysis` → `richer-core` / `richer-strategy`（条件求值与 sell-point 分类/校验）单向；`richer-strategy` 不再反向依赖 `richer-analysis`（`SELL_PASS_GATE_IDS` 已下沉 core）。建议 `sell_gate_layer` 决策核只接 `policy`（不直接 require classifier），`judge` 入口由上层/回调注入分类结果，彻底解耦且便于差分测试。

---

## 8. OPEN-QUESTIONS（交 Lead / 用户裁定；不得擅自改语义）

- **O-1 ledger/归属缺口**：`factor-sell-filter.js`、`sell-gate-layer.js`、`profit-lock-exit.js`、`dip-bounce-exit.js`、`premise-fail-exit.js`、`high-profit-no-backing-exit.js`、`participant-profile.js` 在 `ledger.json` 无条目（`test-matrix.json` 多标 `richer-strategy`）；`sell-point-type-router.js` 同时挂在 `analysis.point-type-router` 与 `strategy.sell-point-type-router`。请 Lead 确认本 spec 是否作为这些文件的权威 spec，并同步 ledger/test-matrix/crate 归属（本 spec 未改台账文件）。
- **O-2 `wallet-profile-builder.js`（395）与 `wallet-scorer.js`（982）权威 spec 缺失**：TPA `evaluate` 完整链路与 `TPAPre_*` 旧键（`score`/`ratio`/`zhuangScore`/... 及 `conviction.enabled=false` 回滚）依赖这两模块；本 spec 只锁了 TPA 消费接口（§3.2.7）。QA 已确认两测试基线全绿：`_test_wallet_profile_builder.cjs` **103/0**、`_test_wallet_scorer.cjs` **214/0**；按 Lead 裁定另立独立 `richer-analysis/wallet-profile-scoring.md`（或 Lead 指定）并纳入测试映射，A3 完整 `evaluate` 对拍待其落地；`scripts/shared/wallet-category.js` 的 `HIGH_FREQ_THRESHOLD=200` 尚未落 `richer-core`，需单点落定并由该 spec 引用。在此之前 `tpa_gate` 仅验收 `tpa_io` trait + stub 夹具的 TPA 自身部分（§6.3）。
- **O-3 `walletScore:null` 语义与实现冲突**：`mergeConfig` 注释「显式关闭评分」`merged.walletScore=null`，但 `evaluate` 调 `scoreTokenFromHolders(..., this._walletScore=null, ...)` 会抛 `Cannot read properties of null (reading 'strategy')` → 外层 catch 返回 `{status:'fail', reason, lines}`（fail-open 放行，实测 probe3）。按「不自行改语义」建议初版 Rust 逐位复刻该行为（fixture 记录），或请用户裁定是否修正为「跳过评分、legacy 字段置空」的等价语义并登记 `divergence.json` + 双行为 fixture。
- **O-4 `machineHold.minNetBuyBnb` 负值**：`_normalizeMachineHold` 注释写「minNetBuyBnb ≥0」，代码只做 `typeof number && finite`（实测 `{minNetBuyBnb:-1}` 被接受）；`maxChg30Pct` 允许负值属设计。建议初版按代码逐位复刻（不得私自加拒绝），请确认是否作为已知 quirk 登记。
- **O-5 非确定性字段 `durationMs` / `asOfMs` 回落时钟**：`TpaGateService.evaluate` 的 `durationMs = Date.now()-t0`（写入 `evaluateTpaGate` 结果、`buildTpaGateRow` 不显示但 gate-layer `tpaGate` section 与 `metadata.tpaFactors.TPAPre_analyzeDurationMs` 落库）；`asOfMs` 缺失时 service 取墙钟。请确认 fixture 协议：注入固定 `Clock`（优先）还是对 `durationMs` 做忽略/容差（`compare.cjs` 当前无忽略字段机制）。
- **O-6 `recovery_hold` 行的 `exempt` 三态**：源码在无证据/`stallLeg` 时返回 `false`（不是 `null`），而 famous/smart/machine 返回 `null`；`summarize` 用 truthy 计数使两者等价但 JSON 结构比对不等价。建议 Rust 保留三态枚举并写 fixture；请确认（不改 JS）。
- **O-7 `evaluateConvictionGate` 非有限阈值比较**：`zhuangStrength`/`willingness`/`convictionScore` 无 `Number.isFinite` 检查（仅 `top1HoldFrac` 有）；`-Infinity` 会命中、NaN 不中。建议逐位复刻并在 fixture 用 `$jsNumber` 编码；请确认无需归一化。
- **O-8 `evaluateTpaGate` legacy 比较的类型强制**：`score <= lines.scoreThr` 对字符串数字会做 JS 强制转换（生产只传 number）；是否要求 fixture 仅覆盖 number/null/NaN/±Infinity（typed 接口）还是也要 Value 层 JS coercion 全量对拍？建议同 `fa-pure-monitors`：typed 生产入口 + Value fixture 入口。
- **O-9 `factor-sell-filter` 与 `sell-gate-layer` 的 `fallLegSecFlex`**：旧链只读 `fallLegSecAfterEntry`/`fallLegDepthPctAfterEntry`；新核 flex 腿读 `fallLegSecFlexAfterEntry`/`fallLegDepthPctFlexAfterEntry`。两者对 flex 腿天然不等价（B 段对拍不混 flex 腿）。确认该差异为设计内（沿用源码注释 T313 续六）。
- **O-10 `stall-restart` `fail` 含 `buyers` 缺失不判**：`legs.buyers` 只留痕不参与判定；`SR_HOLDER_DUST_BNB` 被 `cheat-snapshot` 用作持仓者折算线——本 spec 保留该常量，snapshot 侧映射归 cheat-snapshot spec；请确认常量单一来源落点（core 或 analysis）。
- **O-11 `participant-profile` `youngPct` 分母细节**：分子要求 `createdAtSec > 0`，分母只过滤 `!= null`（0/负值进分母不进分子）；实测按源码；确认逐位复刻而非「修正」。
- **O-12 `tpa-gate` modular logger 共享**：JS 的 `_logger` 是模块级变量（最后构造的 service 覆盖全局 logger），Rust 建议改为每实例注入（行为在正常单实验进程下等价，多实例并行测试时 JS 会串 logger）。请确认该差异可接受（不影响判定输出）。
- **O-13 `_initFactorSellFilter({enabled:false})` 抛 TypeError（QA N4 复核补正）**：`normalizeFactorSellFilterConfig({enabled:false})` 返回 `{normalized:null}`，但 `_initFactorSellFilter` 仅 `rawCfg==null` 早退；随后 `this._factorSellFilterCfg=null` → 仍执行 `assertSellPointTypesValid` → 再读 `r.normalized.smartHold` **抛 `TypeError: Cannot read properties of null (reading 'smartHold')`**（实测，发生于 logger.info 之前）。即 `factorSellFilter:{enabled:false}` 在 JS 引擎启动路径并非「关闭机制」，而是启动抛错（`_test_factor_sell_filter` H 段只测 null/undefined 与 enabled:true）。按「不自行改语义」初版 Rust 应逐位复刻该抛错行为，或请用户裁定是否改为真正关闭并登记 `divergence.json` + 双行为 fixture；不得静默改成关闭。
- **O-14（QA N2 路径确认，非问题）**：`SELL_PASS_GATE_IDS` 已落 `richer-core/src/fa_shared_constants.rs`；`mm-shape` 实现在 `richer-core/src/fa_pure_monitors.rs`；本 spec 已按实际路径引用（§3.4.1 / §7.1）。

---

## 9. 修订记录

- 2026-12-24 初稿（rm-js-archaeologist）：读取基线 `093732b3` 全部目标 JS 源码与 13 个相关单测 + 2 条既有规格交叉引用；Node 探针实测全部数值例（`/tmp/tpa_probe/{probe,probe2,probe3,probe4}.cjs`），本地跑通全部目标单测记录基线通过数；未改 JS/Rust/其它 docs，未 commit。
