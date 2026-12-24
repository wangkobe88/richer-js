# richer-analysis · 点位类型路由运行时语义规格（M3：pointType / sellPointType 分类）

> 状态：spec 修订版 r4（r2 按 QA 预审 `docs/rust-migration/gates/qa-m3-spec-review-point-type-routing.md` 的 B1–B7 + 非阻断勘误修订；r3 修 R1（T2 `module_registry` 纯解析保持 + Gate 0 Jev v1 运行时 fail-fast）；**r4 依据 QA B-1：`effectivePolicyObject` 非 BMP 字符串 spread 登记 `DIV-M3-002`（Rust UTF-8 以 U+FFFD 有损替换，fixture `epo_emoji_utf16` 标 `jsOnly`/接受差异），其余 ASCII/中文/BMP spread 仍逐位复刻不标 jsOnly**；Lead 裁定 Q1/Q2/Q12/B4/B7 已写入）
> 语义基线：`093732b3`（JS 冻结 tag `rust-migration-base-20261224`），注册表版本 **PT333 / SPT8 / FP183**
> JS 源：`src/market-analysis/point-type-router.js`（1810 行）、`src/market-analysis/sell-point-type-router.js`（557 行）、`src/market-analysis/market-maker-types.js`（72 行）、`src/market-analysis/module-registry.js`（133 行，T2 已覆盖）
> 目标归属（**Lead 已裁定 Q1，已锁死**）：全部 pointType/sellPointType 数据、运行时分类、条件引用/快照、派生判据常量、启动断言、`effectivePolicyObject` 归 **`richer-strategy`**（复用 T2 已落 `point_types()` / `sell_point_types()` 单一注册表，不另建第二份注册表）；`richer-analysis` 显式依赖 `richer-strategy` 并 re-export/消费（不依赖 `richer-fa`）；`richer-fa` 仍仅依赖 `richer-core`。FA `FactorMap` → `FactorResults` 适配归上层调用层（见 §0.4/§7 B2）。
> 依赖 spec：`docs/rust-migration/specs/richer-strategy/condition-evaluator.md`（T1：parse/evaluate/validateCondition/AST/JS 数值语义）、`docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md`（T2：§4.4.4 覆盖/卡额/绑定/premise 数据契约、§4.4.5 克隆）、`docs/rust-migration/specs/richer-core/fa-shared-constants.md`（market-maker-types / sell 常量 / act-stage 常量）。
> 矩阵：`docs/rust-migration/pointtype-arm-matrix.json`（29 pointTypes / 7 sellPointTypes / 119 gateArms / 490 factorKeys）。

本文件是**可执行语义规格**：一切行为以 JS 源码逐行核对 + 基线 Node 实测为准；Rust 必须与 JS 逐位对拍（数组/对象键/字符串逐位；浮点 ≤1e-9）。**本 spec 不修改任何策略语义**；JS 遗留/歧义集中列在第 6 节。

---

## 0. 范围

### 0.1 JS 文件 / 导出清单（逐项必须迁移或由既有 Rust 提供）

**`src/market-analysis/point-type-router.js`**（`module.exports` 32 项）：

| 类别 | 导出 | JS 语义摘要 | Rust 现状 |
|---|---|---|---|
| 版本 | `POINT_TYPE_VERSION` | `'PT333'` | ✅ `richer-strategy` `constants::POINT_TYPE_VERSION` + `module_registry` |
| 判据常量 | `EARLY_PULLBACK_HOLD_REFINED_CONDITION` | 26 号类型判据全文 | ❌ 仅内嵌于 `point_types_v1.json`，未单独导出常量（M3 在 strategy 补） |
| 判据常量 | `EPR_ABSORPTION_CONDITION` | 25 号类型判据全文 | ❌ 同上 |
| 判据常量 | `MM_EARLY_ORGANIC_ABSORPTION_CONDITION` | 11 号类型判据全文 | ❌ 同上 |
| 判据常量 | `MM_EARLY_SELLPOINT_BLOCK_CONDITION` | 13/14/15/16/18 号基底 17 子句 | ❌ 同上 |
| 判据常量 | `MM_EARLY_SELLPOINT_FAMOUS_CONDITION` | block + `recentFamousSellBnb <= 0.795` | ❌ 同上 |
| 判据常量 | `MM_EARLY_SELLPOINT_PEAKCAP_CONDITION` | block + `peakMcapBnb <= 50` | ❌ 同上 |
| 判据常量 | `MM_EARLY_SELLPOINT_EFFECTIVE_BUY_CONDITION` | block + `curBlockBuyBnb >= 0.05` | ❌ 同上 |
| 判据常量 | `MM_EARLY_ABSORPTION_REBOUND_CONDITION` | 17 号类型 20 纯 AND | ❌ 同上 |
| 判据常量 | `MM_EARLY_SELLPOINT_CONDITION` | block + `peakMcapBnb <= 50`（与 peakcap 同文） | ❌ 同上 |
| 判据常量 | `EARLY_SELL_ABSORPTION_REBOUND_CONDITION` | 27 号类型 14 纯 AND | ❌ 同上 |
| 判据常量 | `QUIET_HOLD_LOW_TURNOVER_CONDITION` | 23 号类型 3 纯 AND | ❌ 同上 |
| 判据常量 | `MM_REGULAR_PIT_CONDITION` | 12 号类型 12 子句 | ❌ 同上 |
| 判据常量 | `MM_EARLY_CONFIRM_CONDITION` | 派生判据（T418 放宽 4 线） | ❌ 同上；须可从 `deriveEarlyConfirmCondition` 复算 |
| 判据常量 | `MM_ORGANIC_MOMENTUM_BASE_CONDITION` | 9/10 号共享底形 12 子句 | ❌ 同上 |
| 判据常量 | `MM_EARLY_ORGANIC_MOMENTUM_CONDITION` | base + `gmgnRouterBuySharePct <= 60 AND riseSpeed >= 450` | ❌ 同上 |
| 判据常量 | `HIGH_MOMENTUM_COOL_TURNOVER_CONDITION` | base + `chg30Pct >= 175 AND relTrades180s <= 70 AND buyCount <= 42` | ❌ 同上 |
| 判据常量 | `LATE_PIT_SHAKEOUT_RECLAIM_CONDITION` | 20 号类型判据全文 | ❌ 同上 |
| 函数 | `deriveEarlyConfirmCondition(regularCondition = MM_REGULAR_PIT_CONDITION)` | 字符串替换派生（片段须恰出现 1 次，否则 throw）；见 §2.9 | ❌ 未实现 |
| 判据常量 | `STEADY_TREND_CLIMB_CONDITION` | 5/6 号共享全文（4 号弱庄为同文副本 + 三键，29 个顶层 AND 组） | ❌ 同上 |
| policy 常量 | `STEADY_TREND_CLIMB_POLICY` | 6 号 policy 对象（含 `market_newborn_hot`） | ❌ 未单独导出（在 JSON 内可还原） |
| 常量 | `STEADY_ONLY_ARM_ACTIVATE` | `['market_newborn_hot']` | ❌ 未导出（在 JSON 内可还原） |
| 注册表 | `POINT_TYPES` | 29 条有序数组（含 `active`/`condition`/`policy`/`premise`） | ✅ `point_types()`（`point_types_v1.json` 内嵌：**五字段 id/active/label/condition/policy 与 JS 逐字一致、0 差异**；JSON 对 22 条无 premise 显式写 `"premise": null` 而 JS 无该键，T2 解析为 `None` 语义等价；fixture 按 §5.1 约定 `premise` 键存在性） |
| 常量 | `ACTIVITY_LINES` | `{midBnb:0.49, midTraders:2}` | ❌ 未导出（值散落条件文本；建议补常量 + 条件生成函数） |
| 常量 | `BURST_LINES` | 5 条线值表（key/op/line） | ❌ 同上 |
| 常量 | `NOT_BURST_CONDITION` | 5 条取补 + IS NULL 臂 OR 串 | ❌ 同上 |
| **分类** | **`classifyPointType(factorResults, activeById = null)`** | 30 行纯函数；**本 spec 核心增量** | ❌ 未实现 |
| 启动防线 | `assertPointTypesValid(factorKeys)` | 全类型 condition + premise + policy 校验 | ⚠️ `assert_point_types_valid` 已有，但须按 Lead Q12 修订为**逐类型先 active→condition**（含 normal）并补 `_for(registry)` 可注入入口（§2.10/B3/B6） |
| 覆盖 | `resolvePointTypeOverride(cfgPointTypes)` | 形状/未知键/未知类型/非布尔/停用 normal/空/联动 cardQuota | ✅ `resolve_point_type_override` |
| 覆盖 | `resolvePointTypeCardQuota(cfgPointTypes)` | `cardQuota` 四条消息 | ✅ `resolve_point_type_card_quota` |
| 覆盖 | `effectivePointTypeActive(override)` | 29 类型全布尔表 | ✅ `effective_point_type_active` |
| 绑定 | `assertLegPointTypeBindings(buyLegs, moduleEnabled)` | 买腿 `pointType` 校验 + 返回绑定清单 | ✅ `assert_leg_point_type_bindings` |

**`src/market-analysis/sell-point-type-router.js`**（19 项导出）：

| 类别 | 导出 | 说明 | Rust 现状 |
|---|---|---|---|
| 常量 | `SELL_POINT_TYPE_VERSION` = `'SPT8'` | | ✅ `richer-core` + `richer-strategy::constants` |
| 常量 | `MEGA_CAP_FIRST_REACH_MAX_AGE_SEC` = `180` | | ✅ `richer-core` |
| 常量 | `SELL_CAP_LINES` = `{megaCapBnb:40, ultraCapBnb:27, highCapBnb:13.4, midCapBnb:8.1, lowCapBnb:6}` | | ✅ `richer-core`（struct） |
| 常量 | `SELL_CAP_USD_PER_BNB` = `745` | | ✅ `richer-core` |
| 常量 | `SELL_POLICY_VALUE_DOMAIN` | 6 维度（famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/spikeExempt 各 `['skip']`） | ✅ `richer-core` + `richer-strategy::sell_point_type` |
| 常量 | `STALL_QUIET_HOLD_MODES` = `['filter','extend']` | | ✅ 同上 |
| 常量 | `STALL_QUIET_HOLD_DEFAULTS` = `{lowActBnb30s:0.49, maxDrawdownPct:3, mode:'filter', extendIdleSec:120}` | | ✅ `richer-core` |
| 常量 | `ACTIVITY_HOLD_DEFAULTS` = `{minActBnb30s:0.49, maxLossPct:10}` | | ✅ `richer-core` |
| 注册表 | `SELL_POINT_TYPES` | 7 条有序数组（condition 为**函数** `() => string\|null`，不是字符串） | ✅ `sell_point_types()`（条件已求值；须 fixture 锁与 JS `sellPointTypeConditionText` 逐字一致） |
| 函数 | `sellCapUsdNote(bnb)` | `Math.round(bnb*745/100)/10` → `"$<k>K"`（JS 数值转串） | ✅ `richer-core::sell_cap_usd_note` |
| 函数 | `sellPointTypeConditionText(type)` | 调 `type.condition()`；null 安全；非字符 → null | ❌ 未实现 |
| **分类** | **`classifySellPointType(factorResults, opts = {})`** | 阶梯首匹配 + policy 合并 + snapshot/note；**核心增量** | ❌ 未实现 |
| 启动防线 | `assertSellPointTypesValid(factorKeys)` | active/note/policy/condition + normal 末位 | ❌ **未实现（T2 缺口）** |
| 覆盖 | `resolveSellPointTypeOverride(cfg)` | 见 T2 §4.4.4（含只覆盖 policy → null） | ✅ `resolve_sell_point_type_override` |
| 覆盖 | `resolveSellPointTypePolicyOverride(policy)` | 见 T2 §4.4.4 | ✅ `resolve_sell_point_type_policy_override` |
| 覆盖 | `effectiveSellPointTypeActive(override)` | 7 类型全布尔表 | ✅ `effective_sell_point_type_active` |
| 覆盖 | `effectiveSellPointTypePolicy(type, policyById)` | `{...registry, ...*, ...own}` | ✅ `effective_sell_point_type_policy` |
| 参数 | `effectivePolicyObject(policy, dim, defaults)` | 对象维度 → defaults 合并 | ❌ 未实现（导出 API；JS 生产无调用；按 §2.4/B7 精确实现 JS spread，含字符串/数组/数字边界） |
| 校验 | `validatePolicyDims(dims, where)` | 逐维度校验归一 | ✅ `validate_policy_dims` |

**`src/market-analysis/market-maker-types.js`**（5 项导出）：`MARKET_MAKER_BUY_TYPES`（13 项冻结数组，顺序锁定）、`MARKET_MAKER_BUY_TYPE_SET`、`isMarketMakerBuyType`、`marketMakerBuyTypeCondition()`、`notMarketMakerBuyTypeCondition()`。Rust 已全部在 `richer-core::fa_shared_constants`（`MARKET_MAKER_BUY_TYPES`、`is_market_maker_buy_type`、`market_maker_buy_type_condition`、`not_market_maker_buy_type_condition`；`SET` 语义由 `contains` 覆盖）。

**`src/market-analysis/module-registry.js`**：T2 已覆盖；`pointType` 仅 `v1` → `POINT_TYPE_VERSION`（PT333）；**sellPointType 无包级 module 键**（代码侧恒生效）。`RESOLVE` 其余四键见 T2 §4.4.2。

### 0.2 矩阵 / 测试映射

- `pointtype-arm-matrix.json`：
  - `pointTypes`：29（active 11 / inactive 18）；**Node 探针验证与源码逐项相等**（id/active/label/condition/policy 全等，0 差异；矩阵**不含** `premise` 字段）。
  - `sellPointTypes`：7（全 active）；矩阵**不含 condition 全文**（须由 `sellPointTypeConditionText` 取）。
  - `gateArms.codes`：119（`GATE_ARM_CODES` 键）；`factorKeys.keys`：490。
- `test-matrix.json` 相关：§5.4 列出 **61 个唯一测试文件**（原表 46 个 + 基线红抽查段补全 15 个 `_test_mm_*` 全名；全部存在；另有断言/子段覆盖计数）。核心锚（基线实测全绿）：
  `test/_test_point_type_router.cjs`（90/90）、`_test_sell_point_type_router.cjs`（107/107）、`_test_point_type_card_quota.cjs`（18/18）、`_test_point_types_picker.cjs`（41/41）、`_test_gate_layer.cjs`（120/120）、`_test_sell_gate_layer.cjs`（164/164）、`_test_bought_by_point_type.cjs`（7/7）、`_test_live_restore_point_type.cjs`（5/5）、`_test_token_returns_point_type.cjs`（89/89）、`_test_signals_leg_lookup.cjs`（61/61）、`_test_fp_arm_add_mix.cjs`（59/59）、`_test_fp_arm_prune.cjs`（162 断言）、`_test_backtest_skip_normal_signal.cjs`（15/15）、`_test_t432_pointtype_gates.cjs`（8/8）、`_test_quiet_hold_low_turnover_type.cjs`（17/17）、`_test_mega_cap_first_reach.cjs`（9/9）、`_test_t429_momentum_types.cjs`（19/19）、`_test_mm_early_organic_absorption.cjs`（18/18）、`_test_mm_split_t409.cjs`（47/47）、`_test_mm_regular_type.cjs`（35/35）、`_test_mm_late_type.cjs`（20/20）、`_test_high_hold_retail.cjs`（48/48）、`_test_early_pullback_hold_refined.cjs`（13/13）、`_test_epr_absorption.cjs`（28/28）、`_test_smart_money_trend_climb.cjs`（31/31）、`_test_sellpoint_cur_block_factors.cjs`（23/23）、`_test_mm_early_sellpoint.cjs`（14/14）、`_test_mm_early_sellpoint_block.cjs`（18/18）、`_test_sellpoint_round0d_types.cjs`（12/12）、`_test_sellpoint_round0e_types.cjs`（13/13）。
  基线红（均为**旧版本号/旧 policy 清单/旧模板版本源码锁漂移**，不是分类行为失败）见 §5.4 表。

### 0.3 不在本 spec 范围

- 119 门臂各自谓词实现/门行 `hit/value/line`（`analysis.factor-gates` spec：`factor-pre-buy-check.js` / `factor-responders.js` / `gate-layer.js`）。
- 卖出过滤七门判定（`core/sell-gate-layer.js`，另一 M3/M2 spec）——本 spec 只定义其输入 `classifySellPointType` 产物与 policy 合并口径。
- 引擎门链编排/执行/卡牌/成交 hooks（M2/M5：`AbstractTradingEngine`、两引擎）——本 spec 只列消费契约与源码锁锚点。
- Web 信号页渲染（M6）；本 spec 列其读取的 metadata 字段、`/api/strategy-library/point-types`、`/api/strategy-library/sell-point-types` 路由形状与短名表锁。
- 策略包组装白名单/克隆脚本（T2 §4.4.5/4.4.6）。
- Jev v1 / 混代旧门链（`_factorGateEvaluate` 等非 unified 路径）——Gate 0 判不迁；**T2 `module_registry` 纯解析保持与 JS oracle 逐位一致（v1→D3.81/AF1/BP69 解析成功，T2 fixtures/单测不改），Gate 0 Jev v1 fail-fast 由 M3/M2 运行时消费入口执行**（见 §2.4/§4/§7.6）。

### 0.4 归属、依赖边与 ledger 条目（Lead 已裁定 Q1/Q2/B4，硬约束）

| 职责 | 归属 crate / 模块 | 说明 |
|---|---|---|
| pointType 注册表（PT333）+ 校验/覆盖/绑定/premise 数据 + **运行时 classify/refs/snapshot/派生常量** | `richer-strategy::strategy::point_type`（扩展既有 `point_type.rs`） | 单一数据源=`point_types_v1.json` → `point_types()`；运行时缓存只在其条目上派生 AST/refs，**禁止重复内嵌 29 条注册表/第二份 JSON/二次解析** |
| sellPointType 注册表（SPT8）+ 校验/覆盖/policy 合并 + **运行时 classify/refs/snapshot/conditionText/assert** | `richer-strategy::strategy::sell_point_type`（扩展既有 `sell_point_type.rs`） | 单一数据源=`sell_point_types()`（7 条）；`SELL_CAP_LINES`/`sellCapUsdNote`/defaults 在 `richer-core`（已 PASS） |
| 模块版本注册表（5 模块） | `richer-strategy::strategy::module_registry`（T2 已落） | **T2 现态**：纯解析与 JS oracle 逐位一致（`cheatCheck:v1→D3.81`、`actFrontGate:v1→AF1`、`buyPointCheck:v1→BP69` 成功解析，既有 T2 fixtures/单测不改，**尚非 fail-fast**）；`pointType:'v1'→PT333`；sell 无模块键。**Gate 0 Jev v1 fail-fast 待 M3/M2 运行时消费入口实现**（`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed`（运行时包装，不改 T2 纯 `resolve_strategy_pack` 行为）/ BacktestEngine §2.7 / 引擎启动：`modules.cheatCheck/actFrontGate/buyPointCheck` 在场且值 ∉ `v2` → 显式报错 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`/等价错误，先于 `resolveModules`、不实例化 v1 链） |
| market-maker-types / act-stage / sell 常量 / JS 数值语义 | `richer-core::fa_shared_constants` / `jsnum`（已 PASS） | 单一常量源 |
| 门激活集纯函数 `resolveGateActivation` / `gateUsage`、门层决策核 | `richer-analysis`（`analysis.factor-gates` spec） | 消费 policy 数据；不拥有注册表/分类实现 |
| **FA `FactorMap` → `FactorResults` 适配器** | **`richer-engine`**（上层组合 crate，唯一实现；`richer-backtest` 依赖 `richer-engine` 复用） | 见 §7 B2；`richer-analysis` 只接收 `&FactorResults`、不依赖 `richer-fa` |
| `richer-analysis` 依赖面 | `Cargo.toml` 增加 `richer-strategy = { path = "../richer-strategy" }`（已有 core） | 依赖/re-export `classify_point_type`/`classify_sell_point_type`/`POINT_TYPES`/`SELL_POINT_TYPES`/断言/常量；**不得反向被 strategy 依赖** |
| `richer-fa` 依赖面 | 仅 `richer-core` | 不得反向依赖 strategy/analysis（adjudication §3.1） |

**依赖边（无环）**：`core ← fa`；`core ← strategy ← analysis`；`core ← strategy ← engine ← backtest`；`fa + strategy + analysis → engine/backtest/web/cli`（上层可同时依赖两侧并运行适配器）。

**ledger / active-surface 同步要求（本 spec 不改它们；交 Lead/PM 写入）**：
1. `docs/rust-migration/ledger.json`：把 `strategy.sell-point-type-router` 扩充并改条目 id 为 **`strategy.point-type-routing`**（`crate="richer-strategy"`；`js=["src/market-analysis/point-type-router.js","src/market-analysis/sell-point-type-router.js","src/market-analysis/market-maker-types.js"]`（market-maker-types 常量在 core）；`milestone="M3"`；`spec="docs/rust-migration/specs/richer-analysis/point-type-routing.md"`；`owner="rm-rust-dev"`）；**删除/并入 `analysis.point-type-router`**（其 JS 实现已全部归 strategy；若保留仅可作 analysis 侧 re-export 依赖条目并注明「无独立实现」）；`analysis.factor-gates` 保留门层决策核；`core.fa-shared-leaves` 不变。
2. `docs/rust-migration/active-surface.md`：点类型路由实现归属从 `richer-analysis` 行改标注 `richer-strategy`（`richer-analysis` 仅依赖/re-export）；同步 `factor-checks.md` Q9（module_registry/point_type 归 strategy）与 `tpa-sell-gate.md` 分类引用。
3. Cargo 边：`richer-analysis/Cargo.toml` 加 `richer-strategy`；`richer-engine`/`richer-backtest` 按 §7 B2 加 `richer-fa`、`richer-strategy`（及 backtest→engine）边。
4. **factor-checks Q4 同步建议（由 Lead 通知/建议 PM 修改，本 spec 不改其它文件）**：`module_registry` 纯解析保持与 JS oracle 一致（v1→D3.81/AF1/BP69，T2 fixtures/单测不改）；Gate 0 Jev v1 fail-fast 由 M3/M2 运行时消费入口执行（`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed` / BacktestEngine §2.7 / 引擎启动；`cheatCheck|actFrontGate|buyPointCheck` 在场且值 ∉ v2 → `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`/等价错误，不实例化 v1 链）；`listModuleVersions` 保留 v1 键。

---

## 1. 输入 / 输出契约

### 1.1 注册表条目数据模型

**pointType（29 条，有序=优先级阶梯，首匹配胜出，`normal` 必须末位）**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 唯一；被 policy 引用/腿绑定/信号留痕/卖侧逻辑按 id 消费 |
| `active` | boolean | 注册表缺省激活；**必须**为布尔（`assertPointTypesValid` 校验）。`active:false` 仍必须可被有效激活表开启 |
| `label` | string | 展示名；`classifyPointType` 产物原样带出；收益页短名另有表（29/29 覆盖） |
| `condition` | string \| null | `ConditionEvaluator` FA 因子表达式；`normal` 恒 `null` |
| `policy` | object | 维度键：`factorCheckArms` / `actFront` / `cheatCheck` / `buyPoint` / `tpaCheck` / `factorCheckArmExempt` / `factorCheckArmActivate`（见 §2.5/§2.6） |
| `premise` | object（可选） | 7 个类型携带（见 §2.9）；`market_maker_regular_pit` 等不携带 |

**sellPointType（7 条，有序阶梯，`normal` 末位）**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 同上 |
| `active` | boolean | 当前 7 个全 `true` |
| `label` | string | |
| `condition` | `() => string` \| null | **JS 运行时是函数**；Rust 用静态 `Option<String>` 存展开后文本，须逐字等于 `sellPointTypeConditionText` |
| `note` | non-empty string | 美元备注（`sellCapUsdNote` 生成）；启动防线强制非空；随分类产物落 `metadata.sellPointType.note` |
| `policy` | object | 维度：`famousHold/smartHold/machineHold/recoveryHold/stallQuietHold/activityHold/spikeExempt`（当前注册表仅前 3 个 + 由 no-presence 组合；`ultra_cap/high_cap` 为 `{}`） |

### 1.2 `classifyPointType(factorResults, activeById = null)`

- **入参**：
  - `factorResults`：fire 时刻 FA 因子表（生产=普通 JS 对象；`ConditionEvaluator.evaluate` 兼容 Map；`null`/`undefined` → 所有非 normal 类型求值抛 TypeError 被 catch → 全不命中 → `normal`）。**无 `opts` 对象**：`activeById` 是第 2 个位置参数。
  - `activeById`：`null`/`undefined`（缺省）= 完全按注册表 `type.active !== false`；传入对象时逐类型 `Object.prototype.hasOwnProperty.call(activeById, id) ? activeById[id] === true : type.active !== false`。**缺键回落注册表缺省**；键值严格 `=== true` 才激活（非布尔 truthy 不算）；未在表内的类型按注册表缺省。
- **返回**（非 null 时**键序固定** `type, label, policy, version, snapshot`）：
  ```json
  {"type":"market_maker_rhythm_pit","label":"强势做市币-…","policy":{"factorCheckArms":"skip","factorCheckArmActivate":["…"],"actFront":"pass","cheatCheck":"skip","buyPoint":"stuffingOnly"},"version":"PT333","snapshot":{"tokenAgeSec":10,"…":0}}
  ```
  - `type` = 首个激活且 `condition === null` 或 `evaluate(AST, factorResults) === true` 的类型 id。
  - `label` = `type.label`；`version` = `'PT333'`；`policy` = **注册表对象原样引用**（不拷贝、不合并；实验级无 pointType policy 覆盖）。
  - `snapshot`：normal 恒 `{}`；命中非 normal 时按 `_refsOf(type)` 顺序只收 `k in factorResults` 的键（见 §1.5；Object 原型链 jsOnly/`DIV-M3-001`，Map 空 snapshot 复刻）。
- **不可达/异常**：若循环结束仍未返回 → `null`（仅在调用方传入手构 `activeById` 把 **normal 也置 false** 且其余全不命中时发生；引擎侧 `resolvePointTypeOverride` 恒拒绝停用 normal，故生产不可达，但 Rust 必须复刻该返回路径，见 §6.2 Q4）。
- **求值异常**：`_astOf(type)` 解析异常与 `_evaluator.evaluate` 异常都在 `try` 内 → `hit = false`（不抛；`_astOf` 的解析也包在 try 内）；遍历继续下一类型。
- **模块未启用**：本函数不感知模块；引擎 `_classifyPointType` 在 `strategyResolved.modules.pointType` 缺席时直接返回 `null`（不调用本函数）。
- **缓存/副作用**：`_astCache` 按 `type.id` 缓存 AST；`_refCache` 按 `type.id` 缓存引用键数组；纯函数无 token 状态，`now` 无（条件不含时间函数，`now` 已折算成 FA 键）。
- **Node 实测**：
  - `classifyPointType({})` / `(null)` / `(undefined)` → `{"type":"normal","label":"未归入任何类型（丢弃不交易）","policy":{},"version":"PT333","snapshot":{}}`。
  - 全激活表 29 条（`effectivePointTypeActive(null)`）下，传入命中 rhythm 的因子表（`tokenAgeSec:10, actTotalBnb:4, currentVsLaunchPct:300, tradesPerSecSinceLaunch:2, blockGapLe1Pct16:90, bundleBlockDensityPct:60, firstBlockBuyAmountSharePct:10, tradedBlkCount:10, minMaxBlockSpan:10, bundle2WalletBnbSharePct:70, launchBundleClusterSharePct:20, marketBnbPerWallet10m:1, sinceLaunchTrades:30, famousBuySharePct:0, famousHoldSharePct:0, famousLifetimeBuyN:0, blockLiquidityMedBnb:1, blockLiquidityCv:0.5, top1HolderSupplyPct:5, top2HolderCircPct:10, devSelfBuySupplyPct:0, devHoldSupplyPct:0`）→ `type=market_maker_rhythm_pit`，`snapshot` 恰含全部 22 个提供键（键序=`_refsOf` 顺序，见附录 B；注意 `tokenAgeSec` 虽在条件中出现两次只保留一次）。
  - 同一因子表传 `{market_maker_rhythm_pit:false}` → 上层全部不命中 → `type=normal`；传 `{famous_holder_cold_pit:true}` 的 MOYNOK 黄金坑帧（`tokenAgeSec:600, buyVolumeBnb:8, currentVsLaunchPct:25.7, athVsLaunchPct:76.9, mcapFromPeakPct:28.8, bigBuyersCount:9, bigBuyersHeldDust:7, famousCopyWalletCircPct:6.44, famousParticipantWallets:2, actTotalBnb15s:0.072, actTotalBnb30s:0.174, actTotalBnb60s:0.18, actTotalBnb90s:0.18, famousFollowSlotMaxWallets:4, notoriousWalletCircPct:18.7, actTotalBnb60Ex15Buy:0, actTotalBnb90Ex60Buy:0, anchorTickIsBuy:1, anchor15sMaxBuyBnb:0.006, earlyReturn:25.7, maxTickGapSec:600, tradeCount:20`）→ `famous_holder_cold_pit`。

### 1.3 `classifySellPointType(factorResults, opts = {})`

- **入参**：
  - `factorResults`：卖出评估时刻 FA 因子表；`const f = factorResults || {}`（`null/undefined/0/''/false` → `{}`）。
  - `opts.activeById`（null 缺省）与 `opts.policyById`（null 缺省）：`opts` 缺省 `{}`；`activeById` 语义同 §1.2；`policyById` 为 `resolveSellPointTypePolicyOverride` 产物（`{类型id 或 '*': dims}`），**本函数不校验**，直接透传合并。
- **返回**（非 null 时**键序固定** `type, label, policy, version, snapshot, note`）：
  ```text
  {type, label, policy, version: "SPT8", snapshot, note}
  ```
  - `policy` = `effectiveSellPointTypePolicy(type, policyById)`：无 `*` 且无自身条目时返回 **注册表 policy 原引用**；否则 `{...type.policy, ...star, ...own}`（层序 `*` 先、自身后；**对象维度整维覆盖，不逐键合并**）。
  - `snapshot`：同款 `_refsOf(type)`（此处 `_refsOf` 以 `type.id` 为缓存键、文本= `sellPointTypeConditionText(type) || ''`），`k in f` 才写；`normal` refs 为空 → `{}`。
  - `note` = `type.note`（美元备注）。
  - 全不命中或 normal 被手构停用 → `null`。
- **求值**：`type.condition != null` 的 `_astOf(type)`（按**条件文本**缓存）+ `_evaluator.evaluate(...) === true` 均包在 `try` 内，异常 → `hit=false`；`normal` 无判据直接命中。
- **Node 实测**：
  - `classifySellPointType({})` → `{"type":"normal","label":"地板市值（接近发行价）","policy":{"famousHold":"skip","smartHold":"skip","machineHold":"skip"},"version":"SPT8","snapshot":{},"note":"< 6 BNB ≈ $4.5K 以下（或市值不可得）"}`。
  - `({marketCap:30})` → `ultra_cap`，`snapshot={"marketCap":30}`，`policy={}`。
  - `({marketCap:50, boughtByPointType:"market_maker_regular_pit", tokenAgeAtMcap40Sec:100})` → `mega_cap`，`policy` = 三在场门 `skip`，`snapshot` 键序 `boughtByPointType, marketCap, tokenAgeAtMcap40Sec`（字符串字面量 token 也被 `_refsOf` 收集但不在因子表故不落；见 §1.5）。
  - `({marketCap:50, boughtByPointType:"high_hold_retail", tokenAgeAtMcap40Sec:100})` → `ultra_cap`（`mega_cap` 只认做市系买入类型）。
  - `({profitPercent:-30, boughtByPointType:"mm_early_confirm"})` → `market_maker_loss`，`snapshot={"boughtByPointType":"mm_early_confirm","profitPercent":-30}`。
  - `({}, {activeById:{normal:false}})` → `null`。
  - `({marketCap:30}, {policyById:{"*":{famousHold:"skip"},mid_cap:{machineHold:"skip"}}})` → `ultra_cap` 有效 policy = `{"famousHold":"skip"}`（注册表 `{}` + star；own 因 id≠mid_cap 不适用）。

### 1.4 `market-maker-types` 输出契约

- `MARKET_MAKER_BUY_TYPES`（顺序锁定，13 项）：
  `market_maker_rhythm_pit, mm_early_organic_momentum, high_momentum_cool_turnover, market_maker_regular_pit, mm_early_confirm, mm_early_sellpoint_block, market_maker_late_pit, mm_early_sellpoint_famous, mm_early_sellpoint_peakcap, mm_early_sellpoint_effective_buy, mm_early_absorption_rebound, mm_early_sellpoint, mm_early_organic_absorption`。
- `isMarketMakerBuyType(x)`：`Set.has(x)` 严格成员（`null/undefined/非字符串 → false`，不做字符串化）。
- `marketMakerBuyTypeCondition()`：`boughtByPointType == '<t>'` 以 `' OR '` 连接（无外层括号；调用方决定是否加括号）。
- `notMarketMakerBuyTypeCondition()`：`boughtByPointType != '<t>'` 以 `' AND '` 连接（注意：null 时每个 `!=` 求值为 false → 整体 false；要放行 null 须另加 `IS NULL` 臂）。
- 消费者（Rust 必须保证同一清单单一真相源）：
  - `point-type-router`：两回补类型用 `'(' + MM_BUY_TYPE_COND + ')'` 前缀；
  - `sell-point-type-router`：`market_maker_loss` 与 `mega_cap` 条件用 `(${MM})` 前缀；
  - `sell-gate-layer`/`factor-sell-filter`：`mmLossBrokenExempt`；
  - `stall-sell-leg.classifyExitKind`：`mm_exit` 正向子句签名；
  - `mm-shape-monitor`：`_MM_POSITIVE_TYPE_RE`（全部 13 类）与独立子集 `MM_SHAPE_EXEMPT_BUY_TYPES`（10 类：rhythm / low_pit / regular / early_confirm / sellpoint_block / sellpoint_famous / sellpoint_peakcap / sellpoint_effective_buy / absorption_rebound / sellpoint；含 low_pit，**不含** organic_momentum / HMCT / late_pit / organic_absorption）；见 §2.8；
  - `AbstractTradingEngine`：`_noBuyExitHit` / `_postFillWashExitHit` / `_postFillRtWaveExitHit` / `_firstBlockExitHit`（后者只普通做市币）等做市硬出口；
  - 包内做市专属卖腿条件由 `marketMakerBuyTypeCondition()` / `notMarketMakerBuyTypeCondition()` 生成（P22/P23 前缀、做市形态破位/做市币破位/硬止损排除/下跌止损做市币止损豁免等；单测与包字面量对锁）。

### 1.5 条件引用提取与快照（`_refsOf` / `_astOf`）

- **精确算法**（point 与 sell 同款，仅缓存键/lookup 不同）：
  1. 取条件原文 `text`（point：`type.condition`；sell：`sellPointTypeConditionText(type) || ''`）。
  2. `text.match(/[A-Za-z_][A-Za-z0-9_]*/g) || []` 得到 token 序列。
  3. 过滤掉恰等于 `'AND' | 'OR' | 'IS' | 'NOT' | 'NULL'`（区分大小写）的 token。
  4. 用 `new Set(...)` 按首次出现顺序去重 → 数组。
- **关键怪癖（必须逐位复刻）**：正则在**引号内字符串字面量**上也匹配标识符。例如 `downtrend_recovery_reentry` 的 refs 实际为：
  `boughtByPointType, market_maker_rhythm_pit, mm_early_organic_momentum, high_momentum_cool_turnover, market_maker_regular_pit, mm_early_confirm, mm_early_sellpoint_block, market_maker_late_pit, mm_early_sellpoint_famous, mm_early_sellpoint_peakcap, mm_early_sellpoint_effective_buy, mm_early_absorption_rebound, mm_early_sellpoint, mm_early_organic_absorption, lastExitKind, downtrend, riseLegSec, chg5Pct, chg10Pct, chg30Pct, surgeStartSec, riseLegAmplPct, riseConcentrationPct, tradedBlkConcPct, tradedBlkChg5Pct, secSinceLastExit, currentVsLaunchPct`。
  即 `'downtrend'` 与全部类型 id 字符串都在 refs 里；若因子表恰有同名键（生产 490 键中没有这些 id，但 `downtrend` 也不是 FA 键），snapshot 会把它们带进去。Rust 必须用同一正则/过滤集（不要用 AST 键集替代，否则 snapshot 与 JS 不一致）。
- **快照写入**：`for (const k of refs) if (k in factorResults) snapshot[k] = factorResults[k];`
  - 键序 = refs 顺序（不是因子表顺序）；只包含因子表**存在该键**的项（值 `null` 也会写入；值为 `undefined` 且键存在也写入，DB JSON 序列化时丢弃）。缺失键不写。
  - `in` 语义：普通对象走属性存在性（**包含原型链**；生产 490 键因子表为字面量、无 prototype 冲突键；Rust 用显式 map 查找不复刻 Object 原型链——与 T1 OPEN-7 一致，属 Lead 已接受的 divergence，见 §6.3 `DIV-M3-001`；原型链 fixture 标 `jsOnly`）。**JS `Map` 不是 divergence**：`'key' in map` 对普通条件 ref 键为 false（不查 Map 条目）→ snapshot 为空，但 `evaluate` 经 `Map.get` 仍可命中；Rust 用既有 `FactorResults::Map` 精确复刻（T1 已实现），fixture 用 `$jsMap` 编码，不标 jsOnly；分类本身无 `knownKeys`，`knownKeys` 夹具复用 T1 evaluate 规则。
  - `classifyPointType` 的 normal 分支根本不走 snapshot 循环（固定 `{}`）。
- **AST 缓存**：point `_astCache` 键 `type.id`；sell `_astCache` 键 = 条件文本（`sellPointTypeConditionText(type)`，`normal` 不进入因为 `condition==null`）；两处引用**各自模块级** `ConditionEvaluator` 实例（缓存 AST 对象共享）。Rust 可在注册表初始化时一次性预编译 AST（等价且更快）；若 AST 解析失败，在 `classify` 时视为该类型不命中（`assert*Valid` 在启动时另行拒启）。

### 1.6 运行时消费契约（signals / 门层 / 引擎）

**（a）买信号 fire 时刻（两引擎同构，`strategy.signalGate` 腿且进入真实门链时）**

1. `_classifyPointType(factors)`：
   - `if (!this._strategyResolved || !this._strategyResolved.modules || !this._strategyResolved.modules.pointType) return null;`
   - 否则 `classifyPointType(factorResults, this._pointTypeActiveById)`（`_pointTypeActiveById` 为 `effectivePointTypeActive` 的 29 键表；模块启用时恒非 null）。
   - **非 signalGate 腿 / 模块未启用 → 恒 `null`**（不分类、不留 metadata、不丢弃 normal、门链全现行）。
2. 分类结果写 `metadata.pointType`（4 键+snapshot 全形状）+ 内存 `signal.metadata.pointType`（成交 hooks 读内存；回测 signal 扁平对象缺 metadata 时先建）：
   - live/virtual：`_queueSignalMetadataWrite`（live 排队不挡门层）或 `await _updateSignalMetadata`；回测：写缓冲/await；fpRetry resume 走同一路径。
3. `if (_ptInfo && _ptInfo.type === 'normal')` → **丢弃不交易**：`!opts.resume` 时记录触发（`_sgRecordTrigger`）；`metadata.execution_status='blocked'`, `execution_reason='未归入任何点位类型（丢弃不交易）'`；不进门层、不执行、返回 `{success:false, reason:'未归入任何点位类型（丢弃不交易）'}`。回测另受 `backtest.writeNormalSignals`（缺省 false）：normal 信号不 INSERT 行（仅 `metrics.totalSignals++` 与内存/日志照旧）；显式 `true` 恢复落库（写 `execution_status=blocked`）。
4. 非 normal：`pointTypePolicy = _ptInfo ? _ptInfo.policy : null` → 统一门层 `GL.resolveGateActivation(policy)` → `gateUsage` → 分派各门（见 §2.4）。
5. fpRetry 重评（**仅 unified 全因子代 v2 路径**）：以重评 tick 因子重新 `_classifyPointType(factors)` 并把其 policy 带进统一门层；**重评仍拒时不覆写 `metadata.pointType`**（保持触发时刻类型）；重评通过后的续跑路径重新分类并覆写 metadata（成交挂钩 `markBoughtByPointType` 依赖续跑时刻分类）。JS 旧门链（Jev/混代 v1）fpRetry 不带 `pointTypePolicy`，仅作历史记录、不在 Rust 实现范围（§2.4/§0.4 B4）。
6. 前提确认帧补门：`_premiseConfirmGate` 以确认帧因子分类 → 经 `stripConfirmGateSkipArms` 剔除 `CONFIRM_GATE_SKIP_ARM_CODES`（12 臂，`factor-pre-buy-check.js` 侧常量）后再进门层；`metadata.pointType` 不写（signalId=null 屏蔽写入）；`gateLayer.pointType` 记录本次评估所用类型。

**（b）`metadata.gateLayer.pointType` 与 `metadata.pointType` 区别**

- `gateLayer.pointType = {type, label, version}`（无 policy/snapshot；fpRetry 重评仍拒时可能是重评时刻类型，与触发时刻 `metadata.pointType` 不同；信号页注明）。
- 其余 gateLayer 段形状见 `gate-layer.js`（`v/source/pass/pointType/snapshot/activation/summary/primary`；`factorCheck.gates` 行按激活集裁剪），属 `analysis.factor-gates` spec。

**（c）卖出侧**

- 卖信号链路：触发腿 condition → `classifySellPointType(factors, {activeById: _sellPointTypeActiveById, policyById: _sellPointTypePolicyById})` → 类型 policy 进 `judgeSellGateLayer`（`_factorSellFilterEvaluate`）。
- 仅在 `factorSellFilter` 配置存在（`cfg.famousHold` 段在场）时 `judgeSellGateLayer` 才分类；检测腿（`sellKind==='detection'`）即使无配置也进门层但 `pointType=null`（不分类，通过门照跑）。**两处早退返回形状不同（M2/M5 不得混用）**：
  - `AbstractTradingEngine._factorSellFilterEvaluate` 早退（`!cfg && !detection`）：`{blocked:false, rule:null, info:null}`（**无** `pointType` / `gateLayer` 键）；
  - `sell-gate-layer.judgeSellGateLayer` 早退（`!fh && !hasDetectionLeg`）：`{blocked:false, rule:null, info:legacy.info, pointType:null, gateLayer:null}`（两键存在且为 null）。
- 卖信号 metadata 留痕：
  - 被拦行（`_persistFactorSellFilterSignal`）：`metadata.sellPointType`（res.pointType 非空时）与 `metadata.sellGateLayer`（res.gateLayer 非空时）；`metadata.factorSellFilter` 旧 info 照旧。
  - 成交/未拦卖信号（两引擎）：当 `sellGate && sellGate.gateLayer` 在场时写 `sellPointType: sellGate.pointType` 与 `sellGateLayer`（注意 `sellGate.pointType` 可为 null 且键仍在；`sellGateLayer.sellPointType` 为 `{type,label,version}` 或 null）。
- 卖腿确认窗 `sellDebounce.byType` 的类型键：`_sellDebounceTypeKey(factors, fsf, strategy)`：
  - 腿无 `sellDebounceByType` → null；
  - 否则优先用 `fsf.pointType.type`（仅当 `typeof fsf.pointType?.type === 'string'` 才采用；与门层同一份分类；非字符串回落现分类）；
  - 门层未启用/未带分类 → 现调 `classifySellPointType(factors || {}, {activeById: this._sellPointTypeActiveById})`（**不传 policyById**，只用 `.type`）→ 无则 null。
- `classifySellPointType` 产物另供信号页卖出类型卡（`note`/`snapshot`/`policy`/`version`）与门层 policy 判定。

**（d）`boughtByPointType`（FA 键，写一次、首买定终身）**

- 买成交点 `markBoughtByPointType(token, signal.metadata.pointType.type || null)`：
  - virtual 买入成功（`_executeBuy` 成功后）；live 买入成功（`_executeBuyLive`）；回测买入成功；手工买（无 pointType → null no-op）；
  - **live/回测/虚拟重启恢复**：买入成交行 `trades.metadata.pointType`（字符串类型 id）→ `_loadHoldingsLive` / `_loadHoldings` 透传 `lastBuy.metadata.pointType` → `_restoreHeldTokenPoolState` 落 `_restoreAnchors.get(token).pointType` → 首可靠 tick 后回填 `markBoughtByPointType`（缺=`null`）。
- FA 状态写一次（`state._boughtByPointType != null` 即返回；`clearBuyState` 不重置）；FA 因子表恒出 `boughtByPointType`（无则 `null`）。
- 卖侧按此键判「做市系」：两个 sellPointType 档、`mmLossBrokenExempt`、做市专属卖腿条件、`lastExitKind=mm_exit`、三类做市硬出口等。
- 其他写一次买入锁存（同挂点）：`markEntryActivity`（`entryActTotalBnb30s`，供 `stall_quiet_hold` 门）/ `markEntryWeakZhuang`（`entryWeakZhuangShape`）/ `markRebought`（repeat 腿）——本 spec 列接口，归 FA/引擎 spec。
- 成交 trade 行 `metadata.pointType`：virtual/live 成交行写入 `signal.metadata.pointType.type`（仅当存在；无 pointType 不落空键）。

**（e）卡牌额度（`config.pointTypes.cardQuota`）**

- `_pointTypeCardQuotaFor(signal)`：读 `signal.metadata.pointType.type`；若 `_pointTypeCardQuota` 有该键 → `{type, ratio, configured:true}`；否则 `{type: type||null, ratio:1, configured:false}`（模块未启用/legacy/手工单/类型未配置均 ratio=1）。
- 金额缩放（两引擎 `_buyAmountFor` / `_calculateBuyAmount`）：只缩放买入金额：
  - 卡牌模式：`ratio === 1 ? perCardBNB*cards : perCardBNB*cards*ratio`；
  - 非卡牌：`ratio === 1 ? tradeAmount : tradeAmount*ratio`；
  - `manualAmountBnb` 最高优先、不缩放、不记卡。
- 卡账本仍按腿 `cards` 记（买半额后卖 1 卡仍是总持仓的 1/legCards）；trade metadata 写 `pointTypeCardQuota: {type, ratio, legCards}`（仅 configured）；virtual/live 路径同款。

### 1.7 `sellPointType` 注册表与覆盖接口（T2 已实现，运行时语义引用）

- `resolveSellPointTypeOverride(cfg.sellPointTypes)`：T2 §4.4.4 全量消息；要点：`undefined/null → null`；非对象/数组 throw；未知顶层键（仅 `active/policy`）throw；`active` 缺省/null 且有 `policy` → 返回 `null`（只覆盖 policy）；无 policy 且无 active → throw 空段；`active:{}` 且无 policy → throw；`active:{}` 且有 policy → `null`；未知 id/非布尔/`normal:false` throw。返回值只含实验列出的键。
- `resolveSellPointTypePolicyOverride(cfg.policy)`：`undefined/null → null`；非对象/数组 throw；空对象 throw；未知类型/通配 throw；逐条目 `validatePolicyDims(dims, "实验 config.sellPointTypes.policy.<id>")`；clean 为空对象 throw；返回 `{id|'*': 归一 dims}`。
- `effectiveSellPointTypeActive(override)`：7 键全表（注册表顺序）；有键取 `=== true`，无键 `type.active !== false`。
- `effectiveSellPointTypePolicy` 与 `effectivePolicyObject` 见 §1.3/§2.7。
- `resolvePointTypeOverride` / `resolvePointTypeCardQuota` / `effectivePointTypeActive` / `assertLegPointTypeBindings`：T2 §4.4.4/§2.5.3 已全量；要点：`resolvePointTypeOverride` 要求 `active` 存在且非空（**只写 cardQuota 不写 active 会被拒**），未知顶层键只允许 `active/cardQuota`，`normal:false` 拒，内部联动校验 `cardQuota`；`effectivePointTypeActive` 29 键全表；`assertLegPointTypeBindings` 的 `known` 为 **29 项含 normal 末位**（与 `validateLegs` 的 28 项不含 normal 不同，T2 已锁）。
- 克隆脚本实验级覆盖（T2 §4.4.5）：`--point-types default` 整段删 `cfg.pointTypes`（含 `cardQuota`）；`--point-types id,...` 写全 29 布尔表（须含 normal）且**保留同段 `cardQuota`**；`--sell-point-types` 只写/剥 `active`，保留 `policy`；`--sell-policy` 只写 `policy`，保留 `active`；产物必须过引擎同口径 resolve 校验。

---

## 2. 算法与判据

### 2.1 `classifyPointType` 精确算法

```text
function classifyPointType(factorResults, activeById = null):
  for type in POINT_TYPES (in registry order):
    active = (activeById != null && hasOwn(activeById, type.id))
             ? (activeById[type.id] === true)
             : (type.active !== false)
    if !active: continue
    if type.condition == null:
      return {type: type.id, label: type.label, policy: type.policy,
              version: POINT_TYPE_VERSION, snapshot: {}}
    try:
      hit = (evaluator.evaluate(astOf(type), factorResults) === true)
    catch:
      hit = false
    if hit:
      snapshot = {}
      for k in refsOf(type):
        if k in factorResults: snapshot[k] = factorResults[k]
      return {type: type.id, label: type.label, policy: type.policy,
              version: POINT_TYPE_VERSION, snapshot}
  return null
```

- 顺序=注册表顺序（29 条，`normal` 末位）；**首匹配胜出**。类型排序本身是语义（如 `market_maker_rhythm_pit`(7) 先于 `market_maker_low_pit`(8) 先于 organic(9) 先于 HMCT(10) 先于 organic_absorption(11) 先于 regular(12) 先于 6 个 sellpoint 系(13-18) 先于 early_confirm(19) 先于 shakeout(20) 先于 late_pit(21) 先于 unfired(22) 先于 quiet_hold(23) 先于 HHR(24) 先于 epr(25) 先于 early_pullback(26) 先于 early_sell_absorption(27) 先于 normal(28)）。
- 条件求值语义完全委托 T1 `ConditionEvaluator`（`null`/`undefined`/缺失因子：比较恒 false，`IS NULL` 恒 true，`!=` 对 nullish 恒 false，关系运算对字符串恒 false，`==`/`=`/`!=` 严格 `===`/`!==`，`NaN` 参与关系比较恒 false；`AND`/`OR` 短路；`boughtByPointType == 'x'` 右侧为字符串字面量 `rightString:true`）。
- 类型 `active:false` 缺省跳过；`activeById` 里显式 `true` 可开启（参数化对拍要求：18 个 inactive 全须可开启）。
- 命中后不再评估后续类型；snapshot 只算命中类型。

### 2.2 `classifySellPointType` 精确算法

```text
function classifySellPointType(factorResults, opts = {}):
  activeById = opts.activeById || null
  policyById = opts.policyById || null
  f = factorResults || {}
  for type in SELL_POINT_TYPES (order: market_maker_loss, mega_cap, ultra_cap, high_cap, mid_cap, low_cap, normal):
    active = (activeById && hasOwn(activeById, type.id)) ? activeById[type.id] === true : type.active !== false
    if !active: continue
    snapshot = {}
    hit = true
    if type.condition != null:
      try: hit = (evaluator.evaluate(astOf(type), f) === true)
      catch: hit = false
    if hit:
      for k in refsOf(type):
        if k in f: snapshot[k] = f[k]
      return {type: type.id, label: type.label,
              policy: effectiveSellPointTypePolicy(type, policyById),
              version: SELL_POINT_TYPE_VERSION, snapshot, note: type.note}
  return null
```

- 阶梯：`market_maker_loss` → `mega_cap` → `ultra_cap` → `high_cap` → `mid_cap` → `low_cap` → `normal`（兜底）。
- policy 合并：`effectiveSellPointTypePolicy(type, policyById)`：无 star/own 返回注册表 policy 原引用；否则按 `type.policy` → `policyById['*']` → `policyById[type.id]` 浅合并（后写覆盖；不深合并对象维度）。
- 条件边界（Node 实测 + 单测锁定，见 §3.2）：`marketCap` 用 BNB 市值，`megaCap` 须再满足 `boughtByPointType ∈ 13 做市类型` 且 `tokenAgeAtMcap40Sec <= 180`（null/缺失 → 条件 false → 落 `ultra_cap`）；`market_maker_loss` 须 `profitPercent <= -25` 且做市类型（-25 恰线命中；-24.999 不命中回落市值档）。

### 2.3 缺失 / 停用 / 异常 / NaN 方向汇总

| 情形 | pointType | sellPointType |
|---|---|---|
| `factorResults` null/undefined | 非 normal 求值异常被 catch → 全 false → `normal` | `f={}` → 全 false → `normal`（若 normal active） |
| 某类型条件求值抛错 | 仅该类型 `hit=false`，继续后续 | 同左 |
| 条件解析（`_astOf`）抛错 | 在 try 内 → 该类型不命中 | 同左 |
| 注册表 `active:false` 且 activeById 缺键/未 true | 跳过（不命中） | 跳过 |
| activeById `{id:true}` | 可开启 inactive（对拍要求） | 同左（当前全部 active） |
| activeById `{id:false}` | 停用，回落后续类型；可能落 normal | 同左（回落后续档，如停用 ultra 时 mc=30 落 high_cap） |
| normal 被手构 activeById false 且其余全不命中 | 返回 `null`（见 §6.2 Q4） | 返回 `null` |
| 因子值为 null/undefined | 比较恒 false（`IS NULL` 臂可 true）；`!=` 恒 false | 同左（如 `profitPercent=null` → 不命中 market_maker_loss） |
| 因子值为 NaN | 关系/相等比较均 false（`!=` 为 true），`IS NULL` false | 同左 |
| 因子值为字符串（如 `marketCap:"30"`） | 非等值运算恒 false；等值严格 `===` | 同左（`"30" >= 27` 为 false → 落 normal，除非另一档 `>=` 也不成立） |
| 字符串字面量比较（`boughtByPointType == 'x'`） | 缺失/null 恒 false | 同左 |
| 快照键值缺失 | 不写入 snapshot | 同左 |
| 快照键存在但值 null | 写入 snapshot（值 null） | 同左 |
| `factorResults` 为 Map | 求值走 `Map.get`（可命中）；snapshot `k in map` 为 false（普通 ref 键）→ `{}`；`FactorResults::Map` 精确复刻（`$jsMap`，非 jsOnly） | 同左 |

### 2.4 policy 维度 → 门层运行时消费（与 `gate-layer.js` / `AbstractTradingEngine` 的协作契约）

**统一门层（现役全因子代包：`cheatCheck/actFrontGate/buyPointCheck` 三模块皆 v2 且启用）**：

`resolveGateActivation(policy)`（`gate-layer.js` L45-56，纯函数）：

| 输入 policy 键 | 归一输出 | 备注 |
|---|---|---|
| `factorCheckArms` | `'skip'` → `fp='skip'`；`'cheatOnly'` → `'cheatOnly'`；缺省/其它 → `'all'` | 值域白名单 `['cheatOnly','skip']`（缺键=all） |
| `factorCheckArmExempt` | `fpExempt = array ? slice : []` | 臂差集；仅在 `fp !== 'skip'` 时由引擎传给 FP（`armExempt`） |
| `factorCheckArmActivate` | `fpActiveArms = array ? slice : []` | 见下方模式表 |
| `tpaCheck` | `p.tpaCheck === 'active' ? 'active' : 'skip'` | 当前无 pointType 使用（dormant 支持） |
| `actFront` | `'pass'` → `'pass'`；缺省 → `'active'` | 值域仅 `['pass']` |
| `cheatCheck` | `'skip'` → `'skip'`；否则 `'active'`；`cheatRuleset = CHEAT_RULESET_IDS.includes(v)? v : 'g23'` | 规则集 `g23/g23NoSlowGrind/g23NoE`；因子代下仅留痕，旧 Jev 代消费 |
| `buyPoint` | `'skip'` → `'skip'`；`'stuffingOnly'` → `'stuffingOnly'`；缺省/其它 → `'full'` | |

`gateUsage(activation)`（T447 按激活集裁剪，只算/只展示使用的门）：

| 门 | 使用条件 |
|---|---|
| `fp` | `!(fp==='skip' && fpActiveArms.length===0)`（即非 skip，或 skip 但 armed） |
| `tpa` | `tpa==='active'` |
| `af` | `af!=='pass'` |
| `cheat` | `cheat!=='skip'` |
| `bp` | `bp!=='skip'`（`full`/`stuffingOnly` 都使用塞单门；`full` 另在到达 BP 时落 `buy_point_analyses` 行） |

**FP 四模式**（`AbstractTradingEngine._gateLayerEvaluate` 传参）：

| 模式 | 判别 | 引擎传入 FP | 语义 |
|---|---|---|---|
| skip（整门直通） | `factorCheckArms==='skip'` ∧ `fpActiveArms.length===0` | 不调用 FP | `usage.fp=false`，不产生 FP 门行；FP 段 `status:'policy_pass', policy:'factorCheckArms:skip'`（`pass:true`） |
| armed（替换式） | `factorCheckArms==='skip'` ∧ `fpActiveArms.length>0` | `armAllow: fpActiveArms`（不传 armExempt） | **候选集=常规臂链命中 ∪ 显式激活臂命中，统一经 `filterArmsByClass` 按 `allow` 过滤；仅 `allow` 内臂码可拦（不在 allow 内不拦）；链序首命中=拒因**。`regularNeeded = !pruneInactiveArms \|\| (armClass!=='cheat' && (!allowArms \|\| allowArms.some(c => REGULAR_ARM_CODES.has(c))))`：**allow 含常规臂码时常规臂链必须计算并参与拦截**（当前 `REGULAR_ARM_CODES` 仅 3 码：`fam_holding_thin` / `fam_holding_dumping` / `holder_trend_loss`）；allow 不含常规码时常规臂链不计算（等价：其命中不被 allow 保留） |
| additive（叠加式） | `factorCheckArms!=='skip'` ∧ `fpActiveArms.length>0` | `armAdd: fpActiveArms`（若非 skip 且 fpExempt 非空同时传 `armExempt`） | 常规臂链照常 + 显式激活臂命中并入拦截集（`ACTIVATION_ONLY` 臂仅 add 内才保留）；差集可撤 |
| all / cheatOnly | 无 Activate（或空数组） | `armClass:'cheat'`（cheatOnly 时）；`armExempt`（非空时） | 常规臂链；`cheatOnly` 只留作弊类（当前 `CHEAT_CLASS_ARM_CODES` 为空，实际只剩 add 臂，故 cheatOnly 类型当前均无 add → 恒放行） |

- **armed 含常规臂（B5 反例，禁止写成「常规臂链不参与拦截」）**：`suspected_weak_zhuang`（15 臂）、`smart_money_trend_climb`（15 臂）、`steady_trend_climb`（16 臂）的 `factorCheckArmActivate` 均含 3 个常规臂码 `fam_holding_thin` / `fam_holding_dumping` / `holder_trend_loss` → 其 armed 评估时 `regularNeeded=true`，常规臂链会执行，`fam_holding` 两法与 `holder_trend_loss` 命中进入候选集并在 allow 内被拦。其余 armed 类型（rhythm/low_pit/regular/organic/HMCT/organic_absorption/confirm/sellpoint 系/late_pit/shakeout/quiet_hold/high_hold_retail/epr/early_pullback）allow 不含常规臂码 → 常规臂链被裁剪不计算（其命中不在 allow 内，不构成拦截）。测试须两类对拍：同一触发 `holder_trend_loss` / `fam_holding_thin` 判据的因子表下，steady/weak/smart 拒、rhythm 不因该臂拒；再验证显式臂（如 `wash_wallet_cluster`）对两类都按 allow 拦截。
- `factorCheckArmExempt` 仅在 FP 非 skip 时传入（unified 路径源码锁）；armed 模式下引擎不传 `armExempt`（`allow` 自身决定拦截面；即使 JS 低层 `filterArmsByClass` 支持 exempt，引擎路径未传）。差集对多码门（`fam_holding` 等）按子臂码匹配。
- `gateActivated(gateId, armClass, exempt, allow, addOnly)`：判定门行 `activated`：有 `allow` → `codes.some(c => allow.includes(c) && !ex.includes(c))`；全码皆 `ACTIVATION_ONLY`（如绝大多数显式臂）→ 仅 `addOnly` 内且未被差集撤才 true；其它 → `filterArmsByClass(..., armClass, ex).reason !== null`。**未知臂码（不在 `GATE_ARM_CODES` 任一子码集）恒为无害空操作**（不激活任何门行/不拦截）。
- 门行裁剪（T447）：`metadata.factorCheck.gates` 只保留 `fp.gates` 中 `activated===true` 的行 + 本 policy 使用的 tpa/af/cheat/bp 行；未使用门不调服务不落行（`analysis.factor-gates` spec 详述）。
- 结论：`decideGateLayer` 链序 `fp → tpa → af → cheat → bp`，首个「激活∧命中」有效拒为 `primary`；`pass === !primary`；`gateLayer.activation` 落 `resolveGateActivation` 结果（审计）。
- **旧门链（Jev 代/混代 v1 包）——仅记录 JS 现状，Rust M3 不实现（B4 裁定）**：JS 旧路径 `_factorGateEvaluate` 在 `factorCheckArms==='skip'` 直接 `policy_pass` 早退（不分 armed，忽略 Exempt/Activate）；`cheatOnly` 传 `armClass`、`Exempt` 传 `armExempt`、不消费 `factorCheckArmActivate`；`_actFrontGateEvaluate`/`_cheatGateEvaluateBinary`/`_bpGateEvaluate` 各有 pass/skip 早退。按 Gate 0 与 `factor-checks` §5.3 / BacktestEngine §2.7：Rust 只迁移 **unified（全因子代：三模块 v2 ∧ 启用）**的 policy 消费与 `resolveGateActivation`/`gateUsage` 纯函数；**T2 `module_registry` 纯解析保持与 JS oracle 逐位一致（v1→D3.81/AF1/BP69 解析成功，T2 fixtures/单测不改）；Jev v1 fail-fast 由 M3/M2 运行时消费入口执行**——`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed` / BacktestEngine §2.7 / 引擎启动检测 `modules.cheatCheck|actFrontGate|buyPointCheck` 在场且值 ∉ `v2` → 显式报错（回测 `code=BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`；实时/虚拟 `resolve_strategy_pack_strict`/启动等价显式错误，含 `Jev v1 module excluded by Gate 0` 定位），先于 `resolveModules`、不解析 Jev 题集版本、不实例化 v1 链；`listModuleVersions` 仍保留 v1 键；旧门链不可达、不实现、不测试旧链行为；`factorCheck:'v1'`（FP183）与 `pointType:'v1'`（PT333）仍合法。JS 旧链 fpRetry 不带 `pointTypePolicy`（仅 unified 分支重分类带 policy）亦仅作记录。

**sellPointType policy → 七门激活集**（`sell-gate-layer.resolveSellGateActivation`，接口契约）：

| policy 维度 | 激活语义 |
|---|---|
| `famousHold` / `smartHold` / `machineHold` / `recoveryHold` | 值 `'skip'` → `'skip'`（不拦）；未列出/其它 → `'active'` |
| `stallQuietHold` | 对象维度（缺省关闭）：`p[k] && p[k]!=='skip'` → `'active'`；缺席/null/`'skip'` → `'skip'`。对象键 `lowActBnb30s?`(≥0 有限数) / `maxDrawdownPct?`(≥0 有限数) / `mode?` ∈ `['filter','extend']` / `extendIdleSec?`(>0 有限数)；调用处以 `effectivePolicyObject(policy,'stallQuietHold',STALL_QUIET_HOLD_DEFAULTS)` 补默认 |
| `activityHold` | 对象维度（缺省关闭）：对象 → `'active'`；缺席/null/`'skip'` → `'skip'`。键 `minActBnb30s?`(>0 有限数) / `maxLossPct?`(>0 且 <100 有限数)；默认 `ACTIVITY_HOLD_DEFAULTS` |
| `spikeExempt` | 开关（不是门）：仅 `=== 'active'` 时冲高落袋腿（条件含 `chg5Pct >=`）免 famous/聪明钱/机器在场门；`'skip'`/未列=不豁免（当前全注册表均未列） |
| `validatePolicyDims` 通用规则 | 对 `famousHold/smartHold/machineHold/recoveryHold/spikeExempt`（含 `stallQuietHold` 的 `'skip'` 串）值域 = `SELL_POLICY_VALUE_DOMAIN[dim]` ∪ `['active']`；`validatePolicyDims` 接受 `activityHold:{...}`/`stallQuietHold:{...}` 任意子集（空对象合法）；未知维度/非法值/未知键一律 throw（精确消息见 T2 §4.4.4 / `sell_point_type.rs`） |

- 对象维度合并规则（`effectivePolicyObject(policy, dim, defaults)`）：`undefined/null` → defaults 克隆（defaults 为 null 时 null）；`'skip'` → `'skip'`；否则 `defaults ? {...defaults, ...v} : {...v}`。实验级/注册表对象维度**整体覆盖不逐键合并**（缺键取 defaults）。Node 实测：
  - `effectivePolicyObject({stallQuietHold:{mode:'extend'}}, 'stallQuietHold', DEFAULTS)` → `{"lowActBnb30s":0.49,"maxDrawdownPct":3,"mode":"extend","extendIdleSec":120}`；
  - `({}, 'stallQuietHold', DEFAULTS)` → defaults 克隆；`({stallQuietHold:'skip'}, ...)` → `'skip'`；`({activityHold:{maxLossPct:5}}, 'activityHold', ACTIVITY_DEFAULTS)` → `{"minActBnb30s":0.49,"maxLossPct":5}`。
  - **B7：非对象非 `'skip'` 的 JS spread 逐位实现；ASCII/中文/BMP 不标 jsOnly，非 BMP 标 `jsOnly`/登记 `DIV-M3-002`**：`({activityHold:'ab'}, 'activityHold', null)` → `{"0":"a","1":"b"}`（字符串按 UTF-16 code unit 展开为数字键；BMP 字符每码元一个数字键）；带 defaults 时 `({activityHold:'ab'}, 'activityHold', DEFAULTS)` → `{"0":"a","1":"b","minActBnb30s":0.49,"maxLossPct":10}`（JS 整数索引键枚举序在前，随后默认键）；`({activityHold:5}, ...)` → `{}`（数字无 enumerable 属性）；`({activityHold:[1,2]}, ..., null)` → `{"0":1,"1":2}`；`({activityHold:{a:1}}, 'activityHold', {z:0})` → `{"z":0,"a":1}`；`({activityHold:null}, ..., DEFAULTS)` → defaults 克隆；`({activityHold:true}, ..., null)` → `{}`。**非 BMP（emoji 等）字符串**：JS UTF-16 码元 spread 会拆出孤立代理项（lone surrogate）字符串，Rust UTF-8 无法表示 → 按 **`DIV-M3-002`**（`docs/rust-migration/divergence.json`，Lead 接受 2026-12-24 QA B-1）Rust 以 **U+FFFD 有损替换**该孤立代理项；fixture `epo_emoji_utf16` 标 `jsOnly:true` / 接受差异、不复刻孤立代理项，**仅此边界**（生产 policy 维度为合法短 ASCII/中文字符串，非生产畸形输入）；其余 ASCII/中文/BMP spread 仍逐位复刻、不标 jsOnly。生产调用方只传对象维度（经 `validatePolicyDims` 验证），此分支仅导出 API 对拍需要。
- 生效 policy 的消费一律走分类产物的 `policy`（实验覆盖已并入），不直接读注册表常量。
- 通过门 `weak_zhuang`（`sellKind:'detection'` + `passGate:'weak_zhuang'`）**不在** sellPointType policy 维度里：其启停由卖腿自身 `sellKind/passGate` 绑定决定（检测腿恒过/不过该门；非检测腿 `offBy:'not_detection_signal'`）；无 `famousHold` 配置时 `judgeSellGateLayer` 仍对检测腿执行通过门（仅此时 `pointType=null`，无类型 policy）。

### 2.5 29 个 pointType 全量清单（判据摘要 + policy / 激活矩阵）

> 完整条件字样见 **附录 A**（与 `pointtype-arm-matrix.json` / `point_types_v1.json` 五字段逐字一致；JSON 22 条显式 `premise:null` 见 §0.1）；下表 `policy` 列只列显式出现的维度，缺省维度按 §2.4 归一（缺 `factorCheckArms` 即 `all`；缺 `actFront` 即 `active`；缺 `cheatCheck` 即 `active`；缺 `buyPoint` 即 `full`；缺 `tpaCheck` 即 `skip`）。
> 下一表「判据核心」为**描述性摘要**，子句计数为近似（如顶层 AND 分组/子句口径）；**任何阈值/子句以附录 A 逐字原文为准**（B3/勘误）。
> `factorCheckArmActivate` 为“替换式（armed）”当且仅当 `factorCheckArms === 'skip'` 且数组非空；否则为“叠加式（additive）”。**表内 214 个 Activate 引用、6 个 Exempt 引用，去重 113 个臂名**。

| idx | id | active | label | factorCheckArms / actFront / cheatCheck / buyPoint / tpaCheck | 模式 | factorCheckArmExempt | factorCheckArmActivate |
|---|---|---|---|---|---|---|---|
| 0 | `downtrend_recovery_reentry` | false | 做市币下跌止损后·涨势恢复回补：做市币被下跌止损清仓后重新走出确认上涨腿 | "skip" / "pass" / "skip" / "stuffingOnly" / — | `skip（FP 直通）` | — | — |
| 1 | `stall_recovery_reentry` | false | 做市币断流后·交易流恢复回补：做市币被断流止损清仓后交易流恢复且恢复是上涨 | "skip" / "pass" / "skip" / "stuffingOnly" / — | `skip（FP 直通）` | — | — |
| 2 | `famous_holder_cold_pit` | false | Famous入场-大户在场-长时间冷寂-有买入的低价坑-二波潜力币 | — / "pass" / "g23NoSlowGrind" / "stuffingOnly" / — | **additive**（all+） | `act_low` `holder_trend_loss` `arb_bot_holdings` | `prior_buyers_gone` |
| 3 | `strongbacker_solo_dance` | false | 一个钱包的独舞：独自持大仓不全卖出的强庄爆拉币 | — / "pass" / "g23NoE" / — / — | `all（全部缺省）` | `fam_holding_thin` `oversell_residual` | — |
| 4 | `suspected_weak_zhuang` | false | 疑似弱庄币 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+15） | — | `wash_wallet_cluster` `fam_holding_thin` `fam_holding_dumping` `holder_trend_loss` `split_buy_mid` `gap_split_shape` `late_reheat` `crowd_buy_in` `rise_leg_too_short` `rise_leg_start_high` `tiny_buy_crowd` `dust_padded_crowd` `launch_bundle_dom` `dev_unwound` `mm_holder_stall` |
| 5 | `smart_money_trend_climb` | false | 聪明钱已买入-趋势成形-中低速持续拉盘-低位域入场-持续上涨币 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+15） | — | `wash_wallet_cluster` `fam_holding_thin` `fam_holding_dumping` `holder_trend_loss` `split_buy_mid` `gap_split_shape` `late_reheat` `crowd_buy_in` `rise_leg_too_short` `rise_leg_start_high` `tiny_buy_crowd` `dust_padded_crowd` `launch_bundle_dom` `dev_unwound` `mm_holder_stall` |
| 6 | `steady_trend_climb` | false | 趋势成形-中低速持续拉盘-低位域入场-持续上涨币 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+16） | — | `wash_wallet_cluster` `fam_holding_thin` `fam_holding_dumping` `holder_trend_loss` `split_buy_mid` `gap_split_shape` `late_reheat` `crowd_buy_in` `rise_leg_too_short` `rise_leg_start_high` `tiny_buy_crowd` `dust_padded_crowd` `launch_bundle_dom` `dev_unwound` `mm_holder_stall` `market_newborn_hot` |
| 7 | `market_maker_rhythm_pit` | ✅ true | 强势做市币-每块有交易-机械阶梯拉盘-中途深砸次低价坑-闪电毕业暴拉币 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+6） | — | `mm_micro_bundle_streak` `mm_first_block_small_bundle` `mm_uniform_buy_amount` `mm_dev_partial_sell` `mm_thin_main_blocks` `mm_small_bundle_share_high` |
| 8 | `market_maker_low_pit` | false | 低位做市币-每块有交易-多块捆绑-庄偏弱-性价比 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+6） | — | `mm_micro_bundle_streak` `mm_first_block_small_bundle` `mm_uniform_buy_amount` `mm_dev_partial_sell` `mm_thin_main_blocks` `mm_small_bundle_share_high` |
| 9 | `mm_early_organic_momentum` | ✅ true | 做市币-早买·多渠道强动能：非GMGN主路由包场-开盘快速拉升 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+13） | — | `mm_heavy_sell_pressure` `mm_giant_buy_block` `mm_big_buyer_dumping` `mm_dev_partial_sell` `mm_exact_roundtrip` `mm_thin_main_blocks` `mm_holder_stall` `mm_holder_recent4_no_growth` `mm_early_huge_block_buy` `mm_small_bundle_share_high` `mm_post_peak_small_buy_dominant` `organic_dev_selfbuy_high` `organic_max_block_buy_wallets_low` |
| 10 | `high_momentum_cool_turnover` | ✅ true | 高位强势·换手不过热：30秒急涨拉升-近180秒成交笔数克制 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+15） | — | `mm_heavy_sell_pressure` `mm_giant_buy_block` `mm_big_buyer_dumping` `mm_dev_partial_sell` `mm_exact_roundtrip` `mm_thin_main_blocks` `mm_holder_stall` `mm_holder_recent4_no_growth` `mm_early_low_exact_sell` `dev_unwound` `mm_small_bundle_share_high` `mm_post_peak_small_buy_dominant` `hmct_sybil_cluster_thin` `hmct_chg30_overextended` `hmct_holders_ex_dust_low` |
| 11 | `mm_early_organic_absorption` | false | 做市币-早买·多渠道强动能·organic形状后20~30s承接帧（最近一次 organic 满足在20~30秒前 + 连续卖主块 + 承接块：块成交额≥0.3/卖占比≤70/无小额捆绑砸盘） | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+13） | — | `mm_heavy_sell_pressure` `mm_giant_buy_block` `mm_big_buyer_dumping` `mm_dev_partial_sell` `mm_exact_roundtrip` `mm_thin_main_blocks` `mm_holder_stall` `mm_holder_recent4_no_growth` `mm_early_huge_block_buy` `mm_small_bundle_share_high` `mm_post_peak_small_buy_dominant` `organic_dev_selfbuy_high` `organic_max_block_buy_wallets_low` |
| 12 | `market_maker_regular_pit` | ✅ true | 普通做市币-每块有交易-同块钱包成对买入-台阶式拉盘-中途回调次低价坑 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+28） | — | `mm_heavy_sell_pressure` `mm_notorious_holder` `mm_giant_buy_block` `mm_double_giant_block` `mm_big_buyer_dumping` `mm_fast_block_pull` `mm_pulse_leg` `mm_burst_then_dry` `mm_holder_stall` `mm_multi_wallet_bundle` `mm_exact_roundtrip` `mm_big_block_buy` `mm_first_block_pump_fade` `mm_thin_main_blocks` `mm_tail_quiet` `mm_low_block_liquidity` `mm_micro_bundle_streak` `mm_uniform_buy_amount` `mm_dev_partial_sell` `mm_holder_recent4_weak` `mm_machine_net_buy_heavy` `mm_reg_blk_net_buy_weak` `mm_reg_act15s_overheated` `mm_reg_post_gap_buy_thin` `mm_reg_effective_buyers_thin` `mm_small_bundle_share_high` `mm_post_peak_small_buy_dominant` `mm_reg_launch_bundle_cluster_dom` |
| 13 | `mm_early_sellpoint_block` | false | 做市币-早买·健康卖点回踩：早买底形 + 略大下跌卖块完成后入场（买在卖点而非买点） | "skip" / "pass" / "skip" / "stuffingOnly" / — | `skip（FP 直通）` | — | — |
| 14 | `mm_early_sellpoint_famous` | false | 做市币-早买·健康卖点回踩（混合卖主块）+ famous近期派发过滤（recentFamousSellBnb<=0.795） | "skip" / "pass" / "skip" / "stuffingOnly" / — | `skip（FP 直通）` | — | — |
| 15 | `mm_early_sellpoint_peakcap` | false | 做市币-早买·健康卖点回踩（混合卖主块）+ 异常最高市值上限（peakMcapBnb<=50） | "skip" / "pass" / "skip" / "stuffingOnly" / — | `skip（FP 直通）` | — | — |
| 16 | `mm_early_sellpoint_effective_buy` | false | 做市币-早买·健康卖点回踩（混合卖主块）+ 有效买入下限（curBlockBuyBnb>=0.05） | "skip" / "pass" / "skip" / "stuffingOnly" / — | `skip（FP 直通）` | — | — |
| 17 | `mm_early_absorption_rebound` | false | 做市币-早买·持续卖出后承接反弹再买入（早形14子句+承接6子句；做市早期延伸） | "skip" / "pass" / "skip" / "stuffingOnly" / — | `skip（FP 直通）` | — | — |
| 18 | `mm_early_sellpoint` | ✅ true | 做市币-早买·健康卖点回踩（混合卖主块）+异常最高市值上限+recentFamousSellBnb因子门 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+2） | — | `mm_early_sellpoint_famous_sell_high` `mm_early_fall_leg_stale` |
| 19 | `mm_early_confirm` | ✅ true | 做市币-早买待确认-同块钱包成对买入-每块有交易-证据未齐先买-3秒内不成做市币即离场 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+35） | — | `confirm_age_stale` `mm_heavy_sell_pressure` `mm_notorious_holder` `mm_giant_buy_block` `mm_double_giant_block` `mm_big_buyer_dumping` `mm_fast_block_pull` `mm_burst_then_dry` `mm_holder_stall` `mm_early_high_ath` `mm_early_low_exact_sell` `mm_thin_main_blocks` `mm_micro_bundle_streak` `mm_uniform_buy_amount` `mm_dev_partial_sell` `mm_no_buyer_after_first_wave` `mm_post_peak_dry` `mm_first_big_buy_blocks` `mm_first_big_buy_stale` `mm_launch_break_big_age` `mm_holder_recent4_no_growth` `mm_holder_fast_drawdown_rebound` `mm_early_real_holders_thin` `mm_early_wave_crowd` `mm_early_first_block_pump` `mm_early_weak_momentum` `mm_early_never_dipped_floor` `mm_early_low_block_net_buy` `mm_early_holders_crowded` `mm_early_post_peak_liq_high` `mm_early_block_liq_uniform` `mm_early_age_since_first_big_buy_recent` `mm_early_same_wallet_roundtrip` `mm_small_bundle_share_high` `mm_post_peak_small_buy_dominant` |
| 20 | `late_pit_shakeout_reclaim` | false | 做市币-后段做市-波段坑位反弹：做市结构核心 + 急跌坑底反弹确认 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+6） | — | `mm_exact_roundtrip` `mm_micro_bundle_streak` `mm_uniform_buy_amount` `mm_dev_partial_sell` `mm_recent_block_rise` `mm_top2_bundle_hold_low` |
| 21 | `market_maker_late_pit` | ✅ true | 做市币-后段做市-每块有交易-同块钱包成对买入-台阶式拉盘-中途回调次低价坑 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+10） | — | `mm_late_no_pit_drop` `mm_exact_roundtrip` `mm_micro_bundle_streak` `mm_uniform_buy_amount` `mm_dev_partial_sell` `mm_recent_block_rise` `mm_top2_bundle_hold_low` `mm_late_weak_rebound_pit` `mm_small_bundle_share_high` `mm_post_peak_small_buy_dominant` |
| 22 | `unfired_low_activity` | false | 尚未过火的低活跃度票：成交稀疏、发行以来从未大涨（也非 burst 涌入） | — / — / — / — / — | **additive**（all+） | `act_low` | `crowd_buy_in` `rise_leg_absent` `spike_end_entry` |
| 23 | `quiet_hold_low_turnover` | ✅ true | 安静站住·低换手（成熟低位低换手） | "skip" / "pass" / "skip" / "skip" / — | **armed**（skip+1） | — | `quiet_hold_post_bigbuy_churn_high` |
| 24 | `high_hold_retail` | false | 高点站住的散户票：拉升后长时间不跌穿市值底线、非快拉接盘 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+20） | — | `hhr_price_vs_mean180_low` `high_hold_peak_dry` `high_hold_long_gap` `high_hold_60s_band` `high_hold_mean180_premium` `high_hold_thin_roundtrip` `high_hold_thin_turnover` `high_hold_ma60_deep_fall` `high_hold_near_peak_high_cap` `high_hold_holder_shrink` `high_hold_gap90` `high_hold_launch_mcap_dump` `high_hold_sell_tick_heavy` `high_hold_act90_heavy` `high_hold_anchor_whale_buy` `high_hold_net_buy_negative` `high_hold_sybil_cluster_overhang` `high_hold_burst_wave_sell_heavy` `high_hold_launch_big_buy_thin` `high_hold_rise_concentration_low` |
| 25 | `epr_absorption` | ✅ true | 首波后回落站住·卖后有承接（卖主释放后承接帧入场：EPR 结构+连续卖主块+块成交额+卖占比≤70+无小额捆绑砸盘） | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+3） | — | `epr_abs_fall_stale` `epr_abs_max_block_buy_wallets_low` `epr_abs_mcap_from_peak_high` |
| 26 | `early_pullback_hold_refined` | ✅ true | 首波后回落站住再启（强化）：强首波→回撤不破关键价格线/筹码留存/资金结构成立→再启买入 | "skip" / "pass" / "skip" / "stuffingOnly" / — | **armed**（skip+6） | — | `epr_rebound_chase_5s_high` `epr_gmgn_crowd_high` `epr_launch_below_140` `epr_launch_above_240` `epr_lifetime_volume_high` `epr_first_block_pump` |
| 27 | `early_sell_absorption_rebound` | false | 持续卖出后承接反弹再买入：连续卖主块后回弹买主块（早期非做市） | "skip" / "pass" / "skip" / "stuffingOnly" / — | `skip（FP 直通）` | — | — |
| 28 | `normal` | ✅ true | 未归入任何类型（丢弃不交易） | — / — / — / — / — | `normal` 兜底（不进任何门：丢弃） | — | — |

**逐类型判据摘要 / 专属腿 / 专属逻辑**（“专属腿”= 主包 v185 buyLegs 绑定该 `pointType` 的腿，包数据非代码硬编码；未列出=当前主包无绑定腿，可由历史包/实验包绑定）：

| # | id | 判据核心（阈值原文以附录 A 为准） | 专属腿（v185 主包） | 专属逻辑 / 备注 |
|---|---|---|---|---|
| 0 | `downtrend_recovery_reentry` | 做市13类前缀 ∧ `lastExitKind=='downtrend'` ∧ 上涨腿四质量门（`riseLegSec>=15 OR (chg5/10/30>0 ∧ surgeStartSec>=15)`、`riseLegAmplPct>=5`、集中度<85/60、块窗带）+ `secSinceLastExit<=300` + `curVs<=100` | P22 | 回补腿；policy 全豁+stuffingOnly；active:false |
| 1 | `stall_recovery_reentry` | 做市13类前缀 ∧ `lastExitKind=='stall'` ∧ `lastExitWeakZhuang != 1 OR IS NULL` ∧ `anchorTickIsBuy==1` ∧ `anchor15sMaxBuyBnb>=0.05` + 同四质量门 + `secSinceLastExit<=300` | P23 | 同上；active:false |
| 2 | `famous_holder_cold_pit` | 黄金坑：age≥160、buyVolume 4~15、curVs≤28.5/earlyReturn<15、curVs≤33.5、ath 40~100、mcapFromPeak≤50、bigBuyers≥3、famous 持有、多窗 act 上限、`maxTickGapSec>=300`、锚买盘 | —（P16 已随 T370 删） | FP 全门 + Exempt `act_low/holder_trend_loss/arb_bot_holdings` + Activate `prior_buyers_gone`（additive）；cheatCheck `g23NoSlowGrind`；active:false |
| 3 | `strongbacker_solo_dance` | 独舞控盘盘面 19 子句（quietSpan≥60s、surgeBuy≥0.4、curVs≤28.5、exitBigBuyers==1、latchHold>0、endWithSell==1、act60Ex15≤0.05、尾窗/簇上限、cheatCrewBuyBnb==0 等；以附录 A 为准） | —（P17 已删） | AF pass、cheatCheck `g23NoE`、Exempt `fam_holding_thin/oversell_residual`；active:false |
| 4 | `suspected_weak_zhuang` | steady 全文 + 弱庄三键（`launchPullbackN==0`、`lifetimeBuyVolumeBnb<1.49`、`tradedBlkConcPct<30 OR NULL`）；`currentVsLaunchPct∈[40,60]` 等 | —（无专属腿/当前无触发源） | policy 同 steady（skip + 15 显式臂；**allow 含 3 个常规臂码 `fam_holding_thin/fam_holding_dumping/holder_trend_loss` → armed 下常规臂链计算并可按 allow 拦截**，B5）；active:false；**卖侧**：`markEntryWeakZhuang` → `entryWeakZhuangShape`，卖出过滤门 `weak_zhuang` 通过门/检测腿判定 |
| 5 | `smart_money_trend_climb` | steady 全文 ∧ `smartLifetimeBuyN >= 1` | — | policy = steady 去 `market_newborn_hot`（15 臂；allow 含 3 常规臂码 → armed 下常规臂链可拦，B5）；排弱庄后、steady 前；active:false |
| 6 | `steady_trend_climb` | 持续上涨 29 个顶层 AND 组（age≥60、curVs 40~60、MA60 斜率 5~60、act30≤1.9、athVsFloor<150、actTotal≥0.1、chg、锚买、上限域、上涨腿质量等；以附录 A 为准） | —（P19 已删） | policy 全豁 + 16 臂（含 `market_newborn_hot`；allow 含 3 常规臂码 → armed 下常规臂链可拦，B5）；active:false |
| 7 | `market_maker_rhythm_pit` | 强势做市币：age≥3、actTotal≥3.75 或 curVs≤100、tps≥1.5、gapLe1_16≥85、bundleDensity≥55、首块占比<25、块数 7~20、span≥7、bundle2≥60、簇≤40、curVs 212~600、流动性钱包≥0.26、笔数≤80、famous 持有/份额帽、top1/top2、dev 未清仓 | P20 | 做市13类成员；armed 6 臂；active:true |
| 8 | `market_maker_low_pit` | rhythm 同文但 curVs∈[80,100]、块数≥8、span≥8 | P21 | armed 6 臂同 rhythm；active:false（T410 留档） |
| 9 | `mm_early_organic_momentum` | 早买底形 12 子句 + 2 子句（`gmgnRouterBuySharePct<=60 ∧ riseSpeed>=450`）=14 子句 | P24 | 做市13类；armed 13 臂（含 0 常规臂 → 常规臂链裁剪不计算）；active:true |
| 10 | `high_momentum_cool_turnover` | 早买底形 + `chg30Pct>=175 ∧ relTrades180s<=70 ∧ buyCount<=42` | P25 | 做市13类；armed 15 臂；active:true |
| 11 | `mm_early_organic_absorption` | `age>=3 ∧ secSinceOrganicShape∈[20,30] ∧ sellStreakBlocks>=1 ∧ curBlockTotalBnb>=0.3 ∧ curBlockSellSharePct<=70 ∧ curBlockSellBundleDump==0`（7 纯 AND） | P41 | 做市13类；armed 13 臂（同 organic）；active:false |
| 12 | `market_maker_regular_pit` | 普通做市币 12 子句（age≥3、actTotal≥2.5、tps≥1.5、gapLe1_16≥80、bundle2≥60、首块<25、簇≤40、curVs 80~300、块数 8~70、span≥8） | P26 | 做市13类；armed 28 臂；active:true |
| 13 | `mm_early_sellpoint_block` | 早买确认 12 子句（字面量，T418 前阈值）+ 5 卖点子句（curBlockChg≤-8.5、curBlockTotal≥0.47、sellShare 51.8~99、dump==0）；`recentFamousSellBnb` 不在判据 | P28 | premise（confirmType=regular、3s、confirmGate false、confirmCondition=MM_EARLY_CONFIRM_CONDITION）；armed 空数组（FP 诊断臂）；active:false |
| 14 | `mm_early_sellpoint_famous` | block 17 子句 + `recentFamousSellBnb<=0.795` | P35 | premise 同上；armed 空；active:false |
| 15 | `mm_early_sellpoint_peakcap` | block + `peakMcapBnb<=50` | P36 | premise 同上；armed 空；active:false |
| 16 | `mm_early_sellpoint_effective_buy` | block + `curBlockBuyBnb>=0.05` | P38 | premise 同上；armed 空；active:false |
| 17 | `mm_early_absorption_rebound` | 早形 12 子句 + 8 吸收子句（prevSellShare≥60、prevChg≤-5、sellStreak≥1、curBuy≥0.2、curSellShare≤50、curChg≥5、dump==0、peakMcap≤50）=20 纯 AND | P39 | premise 同上；armed 空；active:false |
| 18 | `mm_early_sellpoint` | block + `peakMcapBnb<=50`（同 peakcap 文本） | P40 | premise 同上；armed 2 臂；active:true |
| 19 | `mm_early_confirm` | 早买确认 12 子句（age≥4、actTotal≥2.1、tps≥1.5、gap≥80、bundle2≥60、首块<25、簇≤40、curVs 80~300、块数 5~70、span≥5） | P29 | **premise 机制主载体**（见 §2.9）；做市13类；armed 35 臂；active:true |
| 20 | `late_pit_shakeout_reclaim` | 后段带宽对象过滤 + 做市核心 10 条 + 浅坑反弹（dipActive==1、drop∈[-15,-12]、rebound≥5、age∈[90,420)） | P32 | 做市13类；armed 6 臂；active:false |
| 21 | `market_maker_late_pit` | age∈[120,450) + 后段做市形态 16 条（lifetimeVol≥4.8、actTotal≥2.5、act30≥2.5、act60≥4、tps≥2.5、tps30≥1.5、gap16≥80、gap64≥60、bundle2Win32≥60、首块<25、tradedBlkWin60≥16、span≥8、priceVsMean180≥10、chg30≥10、athVsLaunch≤300、curVs≤300） | P31 | 做市13类；armed 10 臂；active:true |
| 22 | `unfired_low_activity` | `(act30<0.49 OR actTraders<2) AND (NOT_BURST 5键补集+IS NULL) AND athVsLaunchPct<80 AND tradeCount<=35` | — | policy 全缺省（FP all + additive）：Exempt `act_low`、Activate `crowd_buy_in/rise_leg_absent/spike_end_entry`；active:false |
| 23 | `quiet_hold_low_turnover` | `tokenAgeSec>=300 ∧ minMcap180s>=10 ∧ actTotalBnb60s<=1`（3 纯 AND） | —（重分类式，无专属腿） | policy skip + armed 1 臂 + buyPoint:`skip`（唯一 `buyPoint:'skip'` 类型）；active:true |
| 24 | `high_hold_retail` | 高点站住 13 个顶层 AND 组（age≥180、minMcap180≥10、relTrades180≥6、marketCap≤25、holdersExDust≥15、famous/smart 至少一方、首块<29、扫筹块三条件、act30≤4.5、锚买、chg5≥0、fallLeg<15/null、riseLegAmpl≥7；以附录 A 为准） | P27 | 非做市；armed 20 臂（无常规臂）；active:false |
| 25 | `epr_absorption` | EPR 结构 10 子句（age 45~1200、athVsFloor≥100、回撤 25~60、mcapFromPeak≥20、postPeakLowAge≥15、rebound≥2、upLegNetBnb≥6、waveBuyerStillLong≥65）+ 卖后承接 4 子句（sellStreak≥1、curBlockTotal≥0.3、curSellShare≤70、dump==0）=14 纯 AND | P30 | armed 3 臂；active:true |
| 26 | `early_pullback_hold_refined` | EPR 结构 10 子句 + `buyTickBnb>=0.1 ∧ anchorTickIsBuy==1`（12 子句） | P33 / P34 | armed 6 臂；active:true |
| 27 | `early_sell_absorption_rebound` | 早期底形 8 子句 + 前卖主块/当块回弹 6 子句 =14 纯 AND | P37 | armed 空（FP 诊断臂）；active:false |
| 28 | `normal` | `condition=null`（兜底，丢弃不交易） | — | `policy={}`；`classify` 命中返回空 snapshot；引擎遇 normal 丢弃（§1.6a） |

### 2.6 119 门臂激活矩阵（`GATE_ARM_CODES` 键 → 子臂码 → 激活/豁免类型）

> 真源：`factor-pre-buy-check.js` 的 `GATE_ARM_CODES`（119 键、120 个唯一子臂码；`fam_holding` 一门两码 `fam_holding_thin/fam_holding_dumping`）。本表右边两列由 pointType 注册表 policy 反向汇总（**Activate** = `factorCheckArmActivate` 列出该子码的类型；**Exempt** = `factorCheckArmExempt` 列出该子码的类型）。臂谓词实现/阈值/门行文案归 `analysis.factor-gates` spec；本表锁定**路由激活面**。
> `policyRefCount=113`、命中子码 110；3 个 policy 引用名不是任何门子码（见 §2.6.1）。10 个子码当前未被任何 policy 引用（dormant：代码/门码保留、可临时加入 policy 开启对拍）。

| gate code（`GATE_ARM_CODES` 键） | 子臂码 | Activate 类型（`factorCheckArmActivate`） | Exempt 类型（`factorCheckArmExempt`） |
|---|---|---|---|
| `confirm_age_stale` | `confirm_age_stale` | `mm_early_confirm` | — |
| `crowd_buy_in` | `crowd_buy_in` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb`, `unfired_low_activity` | — |
| `dev_unwound` | `dev_unwound` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb`, `high_momentum_cool_turnover` | — |
| `dust_padded_crowd` | `dust_padded_crowd` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |
| `epr_abs_fall_stale` | `epr_abs_fall_stale` | `epr_absorption` | — |
| `epr_abs_max_block_buy_wallets_low` | `epr_abs_max_block_buy_wallets_low` | `epr_absorption` | — |
| `epr_abs_mcap_from_peak_high` | `epr_abs_mcap_from_peak_high` | `epr_absorption` | — |
| `epr_first_block_pump` | `epr_first_block_pump` | `early_pullback_hold_refined` | — |
| `epr_gmgn_crowd_high` | `epr_gmgn_crowd_high` | `early_pullback_hold_refined` | — |
| `epr_launch_above_240` | `epr_launch_above_240` | `early_pullback_hold_refined` | — |
| `epr_launch_below_140` | `epr_launch_below_140` | `early_pullback_hold_refined` | — |
| `epr_lifetime_volume_high` | `epr_lifetime_volume_high` | `early_pullback_hold_refined` | — |
| `epr_rebound_chase_5s_high` | `epr_rebound_chase_5s_high` | `early_pullback_hold_refined` | — |
| `fam_holding` | `fam_holding_thin`, `fam_holding_dumping` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | `strongbacker_solo_dance` |
| `gap_split` | `gap_split_shape` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |
| `hhr_price_vs_mean180_low` | `hhr_price_vs_mean180_low` | `high_hold_retail` | — |
| `hhr_weak_rebound_low` ⏸ | `hhr_weak_rebound_low` | **dormant** | — |
| `high_hold_60s_band` | `high_hold_60s_band` | `high_hold_retail` | — |
| `high_hold_act90_heavy` | `high_hold_act90_heavy` | `high_hold_retail` | — |
| `high_hold_anchor_whale_buy` | `high_hold_anchor_whale_buy` | `high_hold_retail` | — |
| `high_hold_block_liquidity_heavy` ⏸ | `high_hold_block_liquidity_heavy` | **dormant** | — |
| `high_hold_burst_wave_sell_heavy` | `high_hold_burst_wave_sell_heavy` | `high_hold_retail` | — |
| `high_hold_gap90` | `high_hold_gap90` | `high_hold_retail` | — |
| `high_hold_holder_shrink` | `high_hold_holder_shrink` | `high_hold_retail` | — |
| `high_hold_launch_big_buy_thin` | `high_hold_launch_big_buy_thin` | `high_hold_retail` | — |
| `high_hold_launch_mcap_dump` | `high_hold_launch_mcap_dump` | `high_hold_retail` | — |
| `high_hold_long_gap` | `high_hold_long_gap` | `high_hold_retail` | — |
| `high_hold_ma60_deep_fall` | `high_hold_ma60_deep_fall` | `high_hold_retail` | — |
| `high_hold_machine_net_buy` ⏸ | `high_hold_machine_net_buy` | **dormant** | — |
| `high_hold_mean180_premium` | `high_hold_mean180_premium` | `high_hold_retail` | — |
| `high_hold_near_peak_high_cap` | `high_hold_near_peak_high_cap` | `high_hold_retail` | — |
| `high_hold_net_buy_negative` | `high_hold_net_buy_negative` | `high_hold_retail` | — |
| `high_hold_peak_dry` | `high_hold_peak_dry` | `high_hold_retail` | — |
| `high_hold_rise_concentration_low` | `high_hold_rise_concentration_low` | `high_hold_retail` | — |
| `high_hold_sell_tick_heavy` | `high_hold_sell_tick_heavy` | `high_hold_retail` | — |
| `high_hold_sybil_cluster_overhang` | `high_hold_sybil_cluster_overhang` | `high_hold_retail` | — |
| `high_hold_thin_roundtrip` | `high_hold_thin_roundtrip` | `high_hold_retail` | — |
| `high_hold_thin_turnover` | `high_hold_thin_turnover` | `high_hold_retail` | — |
| `hmct_chg30_overextended` | `hmct_chg30_overextended` | `high_momentum_cool_turnover` | — |
| `hmct_holders_ex_dust_low` | `hmct_holders_ex_dust_low` | `high_momentum_cool_turnover` | — |
| `hmct_sybil_cluster_thin` | `hmct_sybil_cluster_thin` | `high_momentum_cool_turnover` | — |
| `holder_trend_loss` | `holder_trend_loss` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | `famous_holder_cold_pit` |
| `late_reheat` | `late_reheat` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |
| `launch_bundle_dom` | `launch_bundle_dom` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |
| `market_newborn_hot` | `market_newborn_hot` | `steady_trend_climb` | — |
| `mm_big_block_buy` | `mm_big_block_buy` | `market_maker_regular_pit` | — |
| `mm_big_buyer_dumping` | `mm_big_buyer_dumping` | `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_burst_then_dry` | `mm_burst_then_dry` | `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_dev_partial_sell` | `mm_dev_partial_sell` | `market_maker_rhythm_pit`, `market_maker_low_pit`, `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `mm_early_confirm`, `late_pit_shakeout_reclaim`, `market_maker_late_pit` | — |
| `mm_double_giant_block` | `mm_double_giant_block` | `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_early_age_since_first_big_buy_recent` | `mm_early_age_since_first_big_buy_recent` | `mm_early_confirm` | — |
| `mm_early_block_liq_uniform` | `mm_early_block_liq_uniform` | `mm_early_confirm` | — |
| `mm_early_fall_leg_stale` | `mm_early_fall_leg_stale` | `mm_early_sellpoint` | — |
| `mm_early_first_block_pump` | `mm_early_first_block_pump` | `mm_early_confirm` | — |
| `mm_early_first_block_share_high` ⏸ | `mm_early_first_block_share_high` | **dormant** | — |
| `mm_early_high_ath` | `mm_early_high_ath` | `mm_early_confirm` | — |
| `mm_early_holders_crowded` | `mm_early_holders_crowded` | `mm_early_confirm` | — |
| `mm_early_huge_block_buy` | `mm_early_huge_block_buy` | `mm_early_organic_momentum`, `mm_early_organic_absorption` | — |
| `mm_early_low_block_net_buy` | `mm_early_low_block_net_buy` | `mm_early_confirm` | — |
| `mm_early_low_exact_sell` | `mm_early_low_exact_sell` | `high_momentum_cool_turnover`, `mm_early_confirm` | — |
| `mm_early_micro_bundle_single` ⏸ | `mm_early_micro_bundle_single` | **dormant** | — |
| `mm_early_never_dipped_floor` | `mm_early_never_dipped_floor` | `mm_early_confirm` | — |
| `mm_early_post_peak_liq_high` | `mm_early_post_peak_liq_high` | `mm_early_confirm` | — |
| `mm_early_real_holders_thin` | `mm_early_real_holders_thin` | `mm_early_confirm` | — |
| `mm_early_same_wallet_roundtrip` | `mm_early_same_wallet_roundtrip` | `mm_early_confirm` | — |
| `mm_early_sellpoint_famous_sell_high` | `mm_early_sellpoint_famous_sell_high` | `mm_early_sellpoint` | — |
| `mm_early_wave_crowd` | `mm_early_wave_crowd` | `mm_early_confirm` | — |
| `mm_early_weak_momentum` | `mm_early_weak_momentum` | `mm_early_confirm` | — |
| `mm_exact_roundtrip` | `mm_exact_roundtrip` | `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `late_pit_shakeout_reclaim`, `market_maker_late_pit` | — |
| `mm_famous_heavy` ⏸ | `mm_famous_heavy` | **dormant** | — |
| `mm_fast_block_pull` | `mm_fast_block_pull` | `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_first_big_buy_blocks` | `mm_first_big_buy_blocks` | `mm_early_confirm` | — |
| `mm_first_big_buy_stale` | `mm_first_big_buy_stale` | `mm_early_confirm` | — |
| `mm_first_block_pump_fade` | `mm_first_block_pump_fade` | `market_maker_regular_pit` | — |
| `mm_first_block_small_bundle` | `mm_first_block_small_bundle` | `market_maker_rhythm_pit`, `market_maker_low_pit` | — |
| `mm_giant_buy_block` | `mm_giant_buy_block` | `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_heavy_sell_pressure` | `mm_heavy_sell_pressure` | `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_holder_fast_drawdown_rebound` | `mm_holder_fast_drawdown_rebound` | `mm_early_confirm` | — |
| `mm_holder_recent4_no_growth` | `mm_holder_recent4_no_growth` | `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `mm_early_confirm` | — |
| `mm_holder_recent4_weak` | `mm_holder_recent4_weak` | `market_maker_regular_pit` | — |
| `mm_holder_stall` | `mm_holder_stall` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb`, `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_late_no_pit_drop` | `mm_late_no_pit_drop` | `market_maker_late_pit` | — |
| `mm_late_shape_broken` ⏸ | `mm_late_shape_broken` | **dormant** | — |
| `mm_late_weak_rebound_pit` | `mm_late_weak_rebound_pit` | `market_maker_late_pit` | — |
| `mm_launch_break_big_age` | `mm_launch_break_big_age` | `mm_early_confirm` | — |
| `mm_low_block_liquidity` | `mm_low_block_liquidity` | `market_maker_regular_pit` | — |
| `mm_machine_net_buy_heavy` | `mm_machine_net_buy_heavy` | `market_maker_regular_pit` | — |
| `mm_micro_bundle_streak` | `mm_micro_bundle_streak` | `market_maker_rhythm_pit`, `market_maker_low_pit`, `market_maker_regular_pit`, `mm_early_confirm`, `late_pit_shakeout_reclaim`, `market_maker_late_pit` | — |
| `mm_multi_wallet_bundle` | `mm_multi_wallet_bundle` | `market_maker_regular_pit` | — |
| `mm_no_buyer_after_first_wave` | `mm_no_buyer_after_first_wave` | `mm_early_confirm` | — |
| `mm_notorious_holder` | `mm_notorious_holder` | `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_post_peak_dry` | `mm_post_peak_dry` | `mm_early_confirm` | — |
| `mm_post_peak_small_buy_dominant` | `mm_post_peak_small_buy_dominant` | `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `mm_early_confirm`, `market_maker_late_pit` | — |
| `mm_pulse_leg` | `mm_pulse_leg` | `market_maker_regular_pit` | — |
| `mm_pure_pair_share` ⏸ | `mm_pure_pair_share` | **dormant** | — |
| `mm_recent_block_rise` | `mm_recent_block_rise` | `late_pit_shakeout_reclaim`, `market_maker_late_pit` | — |
| `mm_reg_act15s_overheated` | `mm_reg_act15s_overheated` | `market_maker_regular_pit` | — |
| `mm_reg_blk_net_buy_weak` | `mm_reg_blk_net_buy_weak` | `market_maker_regular_pit` | — |
| `mm_reg_effective_buyers_thin` | `mm_reg_effective_buyers_thin` | `market_maker_regular_pit` | — |
| `mm_reg_launch_bundle_cluster_dom` | `mm_reg_launch_bundle_cluster_dom` | `market_maker_regular_pit` | — |
| `mm_reg_post_gap_buy_thin` | `mm_reg_post_gap_buy_thin` | `market_maker_regular_pit` | — |
| `mm_small_bundle_share_high` | `mm_small_bundle_share_high` | `market_maker_rhythm_pit`, `market_maker_low_pit`, `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `mm_early_confirm`, `market_maker_late_pit` | — |
| `mm_tail_quiet` | `mm_tail_quiet` | `market_maker_regular_pit` | — |
| `mm_thin_main_blocks` | `mm_thin_main_blocks` | `market_maker_rhythm_pit`, `market_maker_low_pit`, `mm_early_organic_momentum`, `high_momentum_cool_turnover`, `mm_early_organic_absorption`, `market_maker_regular_pit`, `mm_early_confirm` | — |
| `mm_top2_bundle_hold_low` | `mm_top2_bundle_hold_low` | `late_pit_shakeout_reclaim`, `market_maker_late_pit` | — |
| `mm_uniform_buy_amount` | `mm_uniform_buy_amount` | `market_maker_rhythm_pit`, `market_maker_low_pit`, `market_maker_regular_pit`, `mm_early_confirm`, `late_pit_shakeout_reclaim`, `market_maker_late_pit` | — |
| `organic_dev_selfbuy_high` | `organic_dev_selfbuy_high` | `mm_early_organic_momentum`, `mm_early_organic_absorption` | — |
| `organic_max_block_buy_wallets_low` | `organic_max_block_buy_wallets_low` | `mm_early_organic_momentum`, `mm_early_organic_absorption` | — |
| `prior_buyers_gone` | `prior_buyers_gone` | `famous_holder_cold_pit` | — |
| `quiet_hold_mcap_low` ⏸ | `quiet_hold_mcap_low` | **dormant** | — |
| `quiet_hold_post_bigbuy_churn_high` | `quiet_hold_post_bigbuy_churn_high` | `quiet_hold_low_turnover` | — |
| `quiet_hold_top2_concentrated` ⏸ | `quiet_hold_top2_concentrated` | **dormant** | — |
| `rise_leg_absent` | `rise_leg_absent` | `unfired_low_activity` | — |
| `rise_leg_start_high` | `rise_leg_start_high` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |
| `rise_leg_too_short` | `rise_leg_too_short` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |
| `spike_end_entry` | `spike_end_entry` | `unfired_low_activity` | — |
| `split_buy` | `split_buy_mid` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |
| `tiny_buy_crowd` | `tiny_buy_crowd` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |
| `wash_wallet` | `wash_wallet_cluster` | `suspected_weak_zhuang`, `smart_money_trend_climb`, `steady_trend_climb` | — |

#### 2.6.1 `active-surface.md` 8 个「policy 引用但不在 `GATE_ARM_CODES`」名溯源

| 名称 | 类别 | 运行时行为（Node 实测） |
|---|---|---|
| `fam_holding_thin` | 门 `fam_holding` 的子臂码 | **有效**：`GATE_ARM_CODES.fam_holding = ['fam_holding_thin','fam_holding_dumping']`；出现在 steady/弱庄/聪明钱 Activate 与独舞 Exempt；FP `filterArmsByClass` 的 `famousReason` 通道 + `gateActivated` 均按子码匹配 |
| `fam_holding_dumping` | 同上 | **有效**（同上） |
| `wash_wallet_cluster` | 门 `wash_wallet` 子臂码 | **有效**：ACTIVATION_ONLY；steady 家族 3 类型 Activate（armed 拦截） |
| `split_buy_mid` | 门 `split_buy` 子臂码 | **有效**：同上 |
| `gap_split_shape` | 门 `gap_split` 子臂码 | **有效**：同上 |
| `act_low` | **已删除的旧门行 id / 非臂码** | **恒惰性（无害空操作）**：当前 `GATE_ARM_CODES` 无 `act_low` 键，`buildFactorGates` 也不再产 `id:'act_low'` 行；出现在 famous_holder_cold_pit/unfired Exempt 中不匹配任何臂，只随 policy 原样留痕（`assertPointTypesValid` 不校验码域） |
| `arb_bot_holdings` | **老作弊类臂已删**（T434 老门清理 2026-12-21：`launch_squad/even_split/oversell/arb_bot/cd400/dump_pair/cd405` 整体删除；`CHEAT_CLASS_ARM_CODES=∅`） | **恒惰性**（同上） |
| `oversell_residual` | 同上 | **恒惰性**（同上） |

> 契约：**未知/已删臂码不报错、不拦截、不激活任何门行**；Rust 实现与 fixture 必须保持该行为（不要因遇到未知码 throw 或把它加入拦截集）。

### 2.7 7 个 sellPointType 全量清单

| idx | id | active | label | policy（注册表缺省） | condition |
|---|---|---|---|---|---|
| 0 | `market_maker_loss` | ✅ | 做市币止损 | `{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}` | 见 §2.7 / 附录 C |
| 1 | `mega_cap` | ✅ | 极高市值（价格已经足够高） | `{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}` | 见 §2.7 / 附录 C |
| 2 | `ultra_cap` | ✅ | 超高市值（基本确认金狗） | `{}` | 见 §2.7 / 附录 C |
| 3 | `high_cap` | ✅ | 高市值（已经大涨） | `{}` | 见 §2.7 / 附录 C |
| 4 | `mid_cap` | ✅ | 中等市值（小涨幅） | `{"smartHold":"skip","machineHold":"skip"}` | 见 §2.7 / 附录 C |
| 5 | `low_cap` | ✅ | 低市值（尚未脱离地面） | `{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}` | 见 §2.7 / 附录 C |
| 6 | `normal` | ✅ | 地板市值（接近发行价） | `{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}` | null |

**分类阶梯与条件原文**（`sellPointTypeConditionText`；`note` 由 `sellCapUsdNote` 拼出）：

| 档 | 条件表达式 | 备注 note |
|---|---|---|
| `market_maker_loss` | `(MM_BUY_COND) AND profitPercent <= -25` | 固定中文备注（见附录 C） |
| `mega_cap` | `(MM_BUY_COND) AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180` | `≥ 40 BNB ≈ $29.8K` |
| `ultra_cap` | `marketCap >= 27` | `27 ~ 40 BNB ≈ $20.1K ~ $29.8K` |
| `high_cap` | `marketCap >= 13.4` | `13.4 ~ 27 BNB ≈ $10K ~ $20.1K` |
| `mid_cap` | `marketCap >= 8.1` | `8.1 ~ 13.4 BNB ≈ $6K ~ $10K` |
| `low_cap` | `marketCap >= 6` | `6 ~ 8.1 BNB ≈ $4.5K ~ $6K` |
| `normal` | `null`（兜底） | `< 6 BNB ≈ $4.5K 以下（或市值不可得）` |

- `MM_BUY_COND` = `marketMakerBuyTypeCondition()` 的 13 项 OR 串，外层括注；期望文本见附录 B（`downtrend_recovery_reentry` 的括号串同款）。
- `sellCapUsdNote(bnb)` 实测：`40→"$29.8K"`, `27→"$20.1K"`, `13.4→"$10K"`, `8.1→"$6K"`, `6→"$4.5K"`, `10→"$7.5K"`, `12.5→"$9.3K"`（`Math.round(bnb*745/100)/10` 后 JS number→string，整数不带 `.0`）。
- 关键边界实测：`mc=40` 且 `tokenAgeAtMcap40Sec=180` 且做市类型 → `mega_cap`；`180.0001` 或键缺失/null → `ultra_cap`；`mc=40` 且 `boughtByPointType` 非 13 做市类型/null → `ultra_cap`；`mc=27` → `ultra_cap`；`mc=13.4` → `high_cap`；`mc=8.1` → `mid_cap`；`mc=6` → `low_cap`；`mc=5.999/null/缺失/NaN/字符串` → `normal`；`profitPercent=-25` 且做市类型 → `market_maker_loss`；`-24.999` 或非做市/null → 回市值档。
- 停用回落实测（有效激活表）：`{ultra_cap:false}` 时 `mc=30` → `high_cap`；`{mid_cap:false}` 时 `mc=9` → `low_cap`；`{normal:false}` → `resolveSellPointTypeOverride` throw（消息见 T2）；手构 `activeById:{normal:false}` → classify 返回 `null`。注意停用类型是**门控杠杆**（信号改走后续类型的 policy），不是纯留痕。

### 2.8 做市类型清单（13 类）在卖侧的耦合面

| 消费者 | 用法 |
|---|---|
| `sell-point-type-router` | `market_maker_loss` 与 `mega_cap` 条件前缀 `(${MM_BUY_COND})` |
| `sell-gate-layer.js` / `factor-sell-filter.js` | `isMarketMakerBuyType(boughtByPointType)` → `mmLossBrokenExempt`（做市仓位浮亏且 `blockGapLe1Pct64<MM_LOSS_BROKEN_GAP64_PCT` 或 `idleSecSinceLastSubstantialTick>=MM_LOSS_BROKEN_IDLE_SEC`）；卖侧在场门豁免链 |
| `stall-sell-leg.js` `classifyExitKind` | 条件串含正向 `boughtByPointType == '<做市类型>'`（且非 fallLegDepth 下跌腿）→ `mm_exit`；`hardStopLoss` 的 `!=` 排除臂不误归；`profitLockExit`（无 boughtByPointType）也归 `mm_exit` |
| `mm-shape-monitor.js` | `_MM_POSITIVE_TYPE_RE` = 13 类；`MM_SHAPE_EXEMPT_BUY_TYPES` 独立 10 类子集（`rhythm/low_pit/regular/early_confirm/sellpoint_block/sellpoint_famous/sellpoint_peakcap/sellpoint_effective_buy/absorption_rebound/sellpoint`；**不含** organic_momentum/HMCT/late_pit/organic_absorption）；宽松/严格形态线用于 `mmShapeBrokenSec`/`mmShapeBrokenStrictSec` |
| `AbstractTradingEngine` 硬出口 | `isMarketMakerBuyType` 门：`_noBuyExitHit`（做市无新买盘）、`_slamNoCoverExitHit`（`FA.SLAM_NO_COVER_TYPES` 独立子集）、`_postFillWashExitHit`、`_postFillRtWaveExitHit`；另有 `_firstBlockExitHit`（仅普通做市币，`_test_first_block_exit`） |
| 包内卖腿条件 | P22/P23 前缀、做市形态破位 `mmShapeBreak`、做市币破位 `mmBreakdownExit`、做市币止损 `mmStopLoss`、硬止损排除 `notMarketMakerBuyTypeCondition()`、下跌止损做市币豁免分支、卖侧「做市专属逻辑」清单=`market-maker-types.js` 单一真相源（`docs/当前最优买卖策略.md` 同步） |
| `sell-gate-layer` 卖出类型豁免 | `profitLockExit` 低档/年轻档豁免；`mmLossBrokenExempt`；`firstBlockExit` 等；具体判据属 sell-gate-layer spec |

### 2.9 买入前提确认 `premise`（消费点与判据派生）

- 注册表 7 个类型携带 premise（全部 `mm_early_*` 卖点/早买系）：`mm_early_confirm`、`mm_early_sellpoint`、`mm_early_sellpoint_block`、`mm_early_sellpoint_famous`、`mm_early_sellpoint_peakcap`、`mm_early_sellpoint_effective_buy`、`mm_early_absorption_rebound`；**字段全同**：
  ```json
  {"confirmType":"market_maker_regular_pit","timeoutSec":3,"confirmGate":false,"confirmCondition":"<MM_EARLY_CONFIRM_CONDITION>"}
  ```
- `MM_EARLY_CONFIRM_CONDITION` 由 `deriveEarlyConfirmCondition()` 从 `MM_REGULAR_PIT_CONDITION` 派生：
  1. 删除 `'tradedBlkCount >= 8 AND '` 与 `' AND minMaxBlockSpan >= 8'`（各须恰出现 1 次，否则 throw `[pointType] 早买确认判据派生：片段「…」在普通做市币判据中应恰出现一次，实际 N`）；
  2. 再替换四对片段（各须恰出现 1 次）：`actTotalBnb >= 2.5→>= 2.1`、`tradesPerSecSinceLaunch >= 1.5→>= 1.3`、`blockGapLe1Pct16 >= 80→>= 75`、`currentVsLaunchPct >= 80→>= 75`；
  3. 实测结果（290 字符）：
     `tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.3 AND blockGapLe1Pct16 >= 75 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 75 AND currentVsLaunchPct <= 300 AND tradedBlkCount <= 70`
  - 参数化调用 `deriveEarlyConfirmCondition('tokenAgeSec >= 3')` 实测抛 `片段「tradedBlkCount >= 8 AND 」…实际 0`。
  - 注意 `mm_early_sellpoint_block` / `_famous` / `_peakcap` / `_effective_buy` / `mm_early_sellpoint` 这 5 个类型的 **`condition`** 用的是 `MM_EARLY_SELLPOINT_BLOCK_CONDITION` 基底（`actTotalBnb>=2.1, tps>=1.5, gap>=80, curVs>=80, tradedBlkCount>=5, minMaxBlockSpan>=5`），与 `premise.confirmCondition`（`tps>=1.3, gap>=75, curVs>=75, 无 tradedBlkCount>=5/minMaxBlockSpan>=5`）**不同文**；`mm_early_confirm` 的 `condition` 也是 12 子句字面量（同阈值，与派生 confirmCondition 10 子句不同文）。
- 引擎消费点（两引擎同款，`AbstractTradingEngine` + `entry-premise.js`；T2 已迁 `normalize_premise`/`assert_registry_premises_valid`/`resolve_engine_premise`/`resolve_premise_leg_ids`/`is_premise_fail_leg`/`premise_leg_ids` 数据函数，**运行时状态机归本 spec / 引擎层**）：
  1. 启动 `_resolveStrategyPack`：`_premiseFailExitActive = def.sellLegs.some(isPremiseFailLeg)`（`condition`/`conditionText` 含 `entryPremiseFailed`；即使包无 pointType 模块也计算）；`pointTypeModuleOn` 时 `resolveEnginePremise(POINT_TYPES, activeById, def.buyLegs)` → `{enabled, byType}`（仅有效激活且被买腿绑定的类型）；`if enabled` 建 `createPremiseEvaluator(POINT_TYPES)`（判据 AST 按 `confirmTypeId + '\0' + confirmCondition` 缓存；评估异常/找不到类型 → false）与 `resolvePremiseLegIds`（腿 id 规则 `buy_<过滤后序号>_<priority||0>`，与两引擎组装同构）。日志横幅 `🧷 买入前提确认已启用 | …`。
  2. 买成交点 `_premiseArmAtFill(token, pointTypeId, fillMs)`：类型在 `_premiseByType` → `FA.setEntryPremise(token, {confirmTypeId, sinceMs: fillMs, timeoutMs, confirmGate, confirmCondition})`（覆盖写=每个仓位各自一份；不带 premise 的类型 → `setEntryPremise(token, null)` 清）；`fillMs` 实时=墙钟、回测=成交虚拟时刻。手工买/重启恢复持仓不经此=无前提。
  3. 持仓因子构建后 `_premiseObserve(token, factors, nowMs)`：
     - 无待确认/已确认/checking → `'none'`；`failed` → `'due'`；
     - `premiseEval.holds(confirmTypeId, factors, confirmCondition)` 为 true：
       - 若 `confirmGate !== false` 且统一门层启用 → `markEntryPremiseChecking` 后返回 `'holds'`（调用方 `await _premiseConfirmGate`: 以确认帧因子分类出类型 policy（`stripConfirmGateSkipArms`）过统一门层；过 → `confirmEntryPremise` → `'confirmed'`；拒 → `markEntryPremiseFailed` → `'due'`；异常按未确认处理 `'error'`）；
       - 否则直接 `confirmEntryPremise(token, nowMs)` → `'confirmed'`（当前 7 类型 `confirmGate:false` 走此路）；
     - 否则 `premiseOverdue(p, nowMs)`（**严格大于** `nowMs > sinceMs + timeoutMs`）→ `'due'`，否则 `'wait'`。
  4. 失效：FA 因子表发射 `entryPremiseFailed = 1`（=待确认∧未确认∧（已超时 ∨ 已判 failed）；`buildFactorMap` 写点），策略包普通因子卖腿 `premiseFailExit`（`condition: entryPremiseFailed == 1`，全清/立即卖）经正常卖信号链路离场；无 tick 票由时限扫描 `_scanPremiseExit`（实时 1s 墙钟 / 回测虚拟时钟 1s 节流；仅 `_premiseFailExitActive !== false` 时调用 `_premiseEvaluateSellPath`）兜住。
  5. 早买腿不得妨碍确认腿：① 前提腿发射不占 3 秒发射冷却（`_premiseThrottleUnanchor` → `BuySignalThrottle.unanchor`；次数帽不回退）；② 前提腿让位（`_premiseLegYields` → `premiseLegYields`：确认腿已对该票发过信号〔被门拒也算〕→ 不发射/不占冷却/不耗触发）；③ 前提离场成交后 `_revertPremiseRound` 撤回该票唯一回合 `_tokenPool.removeLastCompletedPair` + `FA.revertEntryAnchors`（七键复位）；④ 确认帧补门（`premise.confirmGate` 缺省 true；当前类型 false → 不补门）。
  - 未迁移风险：本机制触发/确认/超时状态机由 FA 与引擎持有，Rust M2/M5 必须实现；M3 只负责注册表 premise 数据、派生判据、`resolve*`（已有 T2）。

### 2.10 启动防线 / 模块与实验覆盖

- `assertPointTypesValid(factorKeys)`（**Lead Q12/B3 已裁定：检查序必须与 JS 逐位一致**；JS 源码 L1565-1614）：
  1. 先 `assertRegistryPremisesValid(registry)`（premise 形状错误优先于后续循环）；
  2. 按注册表顺序逐类型（**含 `normal`**）：
     a. `if (typeof type.active !== 'boolean') throw new Error('[pointType] 类型 ${id} 缺 active 布尔字段（2026-11-25 起必填）')` —— **必须在 `condition==null` 的 `continue` 之前**（`normal.active` 非布尔也须报）；
     b. `if (type.condition == null) continue`（normal 跳过后续 condition/premise.confirmCondition/policy 检查）；
     c. `parseCondition(type.condition)`（语法错**原样抛出不包装**）；`validateCondition(ast, known)` `valid===false` → `[pointType] 类型 ${id} condition 非法：${errors.join('；')}`；
     d. `type.premise && typeof confirmCondition === 'string'` 时 parse+validate（parse 错原样抛；无效 → `[pointType] 类型 ${id} premise.confirmCondition 非法：${errors.join('；')}`）；
     e. policy 维度校验：`factorCheckArmExempt` 须非空字符串数组；`factorCheckArmActivate` 可空字符串数组；其余维度按 `POLICY_VALUE_DOMAIN`（factorCheckArms `[cheatOnly,skip]`、actFront `[pass]`、cheatCheck `[g23,g23NoSlowGrind,g23NoE,skip]`、buyPoint `[stuffingOnly,skip]`、tpaCheck `[active]`）；未知维度/非法值 throw 上述精确文案。
  3. 末尾 `POINT_TYPES[last].id !== 'normal'` → `[pointType] normal 兜底类型必须位于阶梯末位`。
  - **Rust 现有实现修订要求（B3）**：`point_type.rs::assert_point_types_valid` 当前在循环外先遍历 raw JSON 检查全部 `active`，与 JS 相反；**必须删除循环外预检、改为上述逐类型顺序**，并新增可注入入口 `assert_point_types_valid_for(registry: &[PointTypeEntry], fa_keys: &FactorKeySet)`（公开 `assert_point_types_valid(fa_keys)` 委托 `point_types()`）。
  - **Node 实测反例（QA 预审，锁定错误优先级）**：
    - **Case A**：注册表[0] `condition='tokenAgeSec >='`（语法错）+ 注册表[1] `active='yes'`（非布尔）→ JS 抛 **`期望右操作数`**（第 0 条 condition parse 先于第 1 条 active）。
    - **Case B**：同类型（第 0 条）`active='yes'` + `condition='tokenAgeSec >='` → JS 抛 **`[pointType] 类型 downtrend_recovery_reentry 缺 active 布尔字段（2026-11-25 起必填）`**（同类型 active 先于 condition）。
    - **Case C**：`normal.active='yes'`（`condition=null`）→ JS 抛 **`[pointType] 类型 normal 缺 active 布尔字段（2026-11-25 起必填）`**（active 检查在 continue 前）。
- `assertSellPointTypesValid(factorKeys)`（**未在 Rust 实现，须 M3 补**；检查序逐类型）：`typeof active === 'boolean'` → `[sellPointType] 类型 ${id} 缺 active 布尔字段`；`typeof note === 'string' && note` → `[sellPointType] 类型 ${id} 缺 note（美元备注——用户裁定「备注中补充美元市值」）`；`validatePolicyDims(type.policy, "类型 ${id} policy")`；`condition == null` → continue（normal 仍先过 active/note/policy）；否则 `_astOf`（parse 错原样抛）+ `validateCondition`，`valid===false` → `[sellPointType] 类型 ${id} condition 非法：${errors.join('；')}`；遍历完 `SELL_POINT_TYPES[last].id !== 'normal'` → `[sellPointType] normal 兜底类型必须位于阶梯末位`。Rust 同样须提供 `assert_sell_point_types_valid_for(registry: &[SellPointTypeEntry], fa_keys)`（§7 B6 注入路径）。
  - 调用点：`_initFactorSellFilter(rawCfg)` 当 `rawCfg != null` 时（卖出过滤启用）用 `new FourMemeFactorAggregator({}).getFactorKeys()` 调用；**卖出过滤配置缺席时不调用**（但 `_sellDebounceTypeKey` 仍可能调用 `classifySellPointType`；基线条件合法，启动防线缺口属 JS 现状，见 §6.2 Q9）。
- `assertLegPointTypeBindings(buyLegs, moduleEnabled)`：T2 已迁；`known=29 含 normal`；`pointType` 必须 string、非 `normal`、∈ 注册表；`!moduleEnabled` → 绑定无消费点拒启。
- `resolvePointTypeOverride` / `effectivePointTypeActive` / `resolvePointTypeCardQuota`：T2 已迁；`pointTypes` 段存在但包未启用 `modules.pointType` → 引擎 `_resolveStrategyPack` 拒启 `[pointType] 实验 config.pointTypes 在场但策略包未启用 modules.pointType——点位类型激活覆盖无消费点，拒启（请换用启用 pointType 的策略包或删除该段）`。
- `_resolveStrategyPack` 顺序（T2 §2.5.3）：sellPointTypes 覆盖先解析（先于 strategyId 分支；`sellPtAudit` 恒写 `strategyResolved.sellPointTypes`）；pointType 表在模块启用分支（`strategyResolved.pointTypes` 仅 moduleOn 出现）。
- `strategyResolved` 审计形状：`pointTypes: {source:'experiment'|'registry', active:[id…], inactive:[id…], disabledLegs:[priority…], cardQuota}`；`sellPointTypes: {version:'SPT8', source:'experiment'|'registry', active:[id…], inactive:[id…], policyOverride}`（T2 §4.4.1）。
- 专属买腿过滤：`_buildStrategyConfig` 买腿 `def.buyLegs.filter(leg => !(leg.pointType && activeById[leg.pointType]===false))`；若过滤后买腿全被停用 → 拒启 `[pointType] 实验 ${id} 的点位类型激活覆盖使买腿清空（专属腿 P${disabled.join('/P')} 全部停用）——永不触发，拒启`；`strategyResolved.pointTypes.disabledLegs` 供 Web 物化按 priority 剔除（T2 §4.4.3）。全停用覆盖判定只看 `leg.pointType` 存在且 active false 的腿（normal 无绑定腿）。

---

## 3. 边界与反例（Node 实测）

### 3.1 实测数值例（可作 fixture 期望）

| 例 | 输入 | 实际输出 |
|---|---|---|
| PT-EMPTY-1 | `classifyPointType({})` | `{"type":"normal","label":"未归入任何类型（丢弃不交易）","policy":{},"version":"PT333","snapshot":{}}` |
| PT-NULL-1 | `classifyPointType(null)` | 同上（全非 normal 异常 catch） |
| PT-UNDEF-1 | `classifyPointType(undefined)` | 同上 |
| PT-RHYTHM-1 | §1.2 的 rhythm 命中表（全激活） | `type=market_maker_rhythm_pit`，policy=文件原对象（6 臂），snapshot 见附录 B |
| PT-OFF-1 | 同表 + `activeById={market_maker_rhythm_pit:false}` | `type=normal` |
| PT-ON-1 | MOYNOK 黄金坑表 + `activeById={famous_holder_cold_pit:true}` | `type=famous_holder_cold_pit` |
| SPT-EMPTY-1 | `classifySellPointType({})` | normal + no-presence policy + note `< 6 BNB ≈ $4.5K 以下（或市值不可得）` |
| SPT-MC30-1 | `{marketCap:30}` | `ultra_cap`，snapshot `{marketCap:30}`，policy `{}` |
| SPT-MEGA-1 | `{marketCap:50,boughtByPointType:"market_maker_regular_pit",tokenAgeAtMcap40Sec:100}` | `mega_cap`，snapshot 3 键 |
| SPT-MEGA-NONMM | 同上但 `boughtByPointType:"high_hold_retail"` | `ultra_cap` |
| SPT-LOSS-1 | `{profitPercent:-30,boughtByPointType:"mm_early_confirm"}` | `market_maker_loss` |
| SPT-NULL-1 | `({}, {activeById:{normal:false}})` | `null` |
| SPT-OV-1 | `({marketCap:30}, {policyById:{"*":{famousHold:"skip"},mid_cap:{machineHold:"skip"}}})` | `ultra_cap`，policy `{"famousHold":"skip"}` |
| NOTE-1 | `sellCapUsdNote` 全档 | `40→$29.8K, 27→$20.1K, 13.4→$10K, 8.1→$6K, 6→$4.5K` |
| DERIVE-ERR | `deriveEarlyConfirmCondition("tokenAgeSec >= 3")` | throw `[pointType] 早买确认判据派生：片段「tradedBlkCount >= 8 AND 」在普通做市币判据中应恰出现一次，实际 0` |

### 3.2 必须由 QA 差分 fuzz / 单测锁定的反例

1. **阶梯顺序**：同时满足前/后类型条件的因子表必须归靠前类型（例：同时满足 rhythm 与 regular 判据 → rhythm；同时满足 `mm_early_sellpoint_block` 与 `mm_early_confirm` 且都被激活 → block；关闭 block 后 → confirm；`suspected_weak_zhuang` 与 `steady_trend_climb` 同表 → 弱庄；`smart_money_trend_climb` 与 steady 同表且 `smartLifetimeBuyN>=1` → 聪明钱；否则 steady）。
2. **OR 臂**：条件中 OR 任一臂满足即命中；`IS NULL` 臂与空值（如 `devSelfBuySupplyPct IS NULL`、`lastExitWeakZhuang IS NULL`、`tradedBlkChg5Pct IS NULL`、`postSweepMedBlockBuyBnb IS NULL`、`sinceLastFamousBigBuySec IS NULL`、`gmgnRouterBuySharePct IS NULL`、`riseConcentrationPct IS NULL`、`tradedBlkConcPct IS NULL`、`fallLegSec IS NULL`）；缺键（undefined）`IS NULL` = true（vs 比较恒 false）。
3. **NOT_BURST 补集**：unfired 在 burst 五键全满足时不得命中（即使 burst 类型 active false）；某键 null 时应命中 unfired（补集 IS NULL 臂）；`athVsLaunchPct` 80 恰线不命中（`<80` 严格）；`tradeCount` 35 恰线命中（`<=35`）。
4. **做市/早买阈值恰线**：`market_maker_rhythm_pit` 的 `tradedBlkCount>=7`、`minMaxBlockSpan>=7`、`currentVsLaunchPct>=212`、`bundleBlockDensityPct>=55`、`firstBlockBuyAmountSharePct<25`、`top1HolderSupplyPct<=15`、`top2HolderCircPct<=40`；`mm_early_confirm` 的 `tradedBlkCount>=5`、`actTotalBnb>=2.1`、`curVs>=80`、`tokenAgeSec>=4`；`market_maker_late_pit` 的 age `120<=x<450`、`chg30Pct>=10`、`priceVsMean180Pct>=10`、`athVsLaunchPct<=300`；`epr_absorption` age `[45,1200]`、回撤 `[25,60]`；`early_pullback` 的 `buyTickBnb>=0.1`、`anchorTickIsBuy==1`；`quiet_hold` `minMcap180s>=10`、`actTotalBnb60s<=1`、age>=300。
5. **sell 档边界**：§2.7 全部恰线与缺失/NaN/字符串；`mega_cap` 三重条件（做市类型 ∧ mc≥40 ∧ 首达票龄≤180）任一不满足回落 ultra；`market_maker_loss` 做市类型 ∧ pp≤−25。
6. **快照键集/顺序**：包含 refs 中出现在因子表的全部键（含 `null`），缺失键不写；字段顺序 = refs 顺序；引号内 token 若成键也会写入（如构造 `{downtrend:1}` 命中 downtrend 类型 → snapshot 含 `downtrend:1`）；normal snapshot 恒 `{}`。
7. **快照原型/Map**：普通对象 `in` 对 `toString` 等原型键为 true（条件 refs 不含这些键，生产 490 键无影响）→ 该原型链行为标 `jsOnly`，登记 `DIV-M3-001`（§6.3）；**Map 因子表**：求值可命中、snapshot 为空，用 `$jsMap` fixture 逐位复刻，不标 jsOnly。
8. **停用/启用**：29 个类型逐一隔离表 `{id:false}`（normal 除外）确认跳过并可回落/落 normal；18 个 inactive 逐一隔离表 `{id:true}` 确认可被求值命中；normal 不能在 resolve override 停用；**activeById 继承键不生效**——`Object.create({famous_holder_cold_pit:true})` → normal（`hasOwnProperty` 语义，与 Rust map 相同，非 divergence）。
9. **异常方向**：非法条件文本（手构注册表或直接调 `_astOf` 失败）→ classify 该类型 `hit=false` 不抛；`assertPointTypesValid`/`assertSellPointTypesValid` 启动时拒启。
10. **policy 消费**：`resolveGateActivation` 全维度组合真值表（skip/armed/additive/all/cheatOnly；exempt 仅非 skip 生效）；`gateUsage` 5 门；`effectiveSellPointTypePolicy` star/own/对象维度整覆盖；`effectivePolicyObject` defaults/skip/缺省；`validatePolicyDims` 全错误消息（T2 已测）。
11. **premise 派生**：`deriveEarlyConfirmCondition()` 精确字符串（290 字符）；篡改输入片段缺失/重复时两阶段 throw 消息；`normalizePremise` 全形状错误（T2 已测）；`resolveEnginePremise` 只认被买腿绑定的有效激活类型。

---

## 4. 停用模块耦合（narrative / gmgn / gang / OPB 等）

- **叙事引擎（不迁）**：29 条 pointType 条件与 6 条 sellPointType 条件**不引用任何 `narrative*` 键**（`narrativeRating/narrativeCategory/narrativeRounds/narrativeRetryDue/narrativeSuperIp` 均未出现在任何条件文本；见附录 A/B 引用清单）。FA 因子表中这些键的默认值（`narrativeRating=null`, `narrativeCategory=null` 等）不影响分类结果；snapshot 不会收录（非 refs）。
- **Jev 代检测链与旧门链（不迁，B4 裁定）**：pointType policy 的 `cheatCheck` 规则集维度（`g23/g23NoSlowGrind/g23NoE`）在因子代下只作审计留痕（`gate-layer` 的 `cheatRuleset`），不参与决策；旧 Jev 代路径与旧门链不迁、Rust 不实现；`module_registry` 纯解析保持 JS oracle 一致（v1→D3.81/AF1/BP69，T2 fixtures 不改），`cheatCheck|actFrontGate|buyPointCheck` 的 v1 包由 M3/M2 运行时消费入口（`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed` / BacktestEngine §2.7 / 引擎启动）按 Gate 0 显式 fail-fast 拒启（`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`/等价错误，不实例化 v1 链），只有 unified v2 路径消费 policy。`tpaCheck` 维度当前无类型激活（dormant）；`cheatCheck='skip'` 在统一门层=不调用作弊门。
- **GMGN 停用服务（gmgnPreBuy 等不迁）**：条件仅引用 FA 键 `gmgnRouterBuySharePct`（490 键内，来自 GMGN 聚合路由画像；`organic` 条件要求 `<=60`、其余多为 `<=100 OR IS NULL`）。若上游未计算该键 → 缺失：比较型条件为 false（`organic` 不命中）；`IS NULL` 臂为 true（steady/弱庄通过）。**不依赖** GMGN risk/visiting 等停用服务键（`gmgnRiskCovered` 等不在条件中）。fixture 须覆盖该键缺失/null/数值三态。
- **gang 平台（不迁）**：分类逻辑平台无关（仅 FA 因子）；gang 类型清单不影响点类型路由。
- **OPB（不迁）/ token_profiles**：路由不读 `token_profiles`；仅 `gmgnRouterBuySharePct` 等 FA 键值。
- **Rust 对拍要求**：FA 因子表喂入分类时须带齐 490 键基线的键存在性语义（缺失 ≠ null；`IS NULL` 对缺失=true）；停用服务对应的因子键若 FA 不产出，fixture 按「键缺失」与「键显式 null」分别测（两者在比较与 IS NULL 上行为相同，但 snapshot 不同）。

---

## 5. 验收清单

### 5.1 Fixture 清单建议（`rust/fixtures/analysis/point-type-routing/`，由 JS oracle 录制；复用 T1 编码 `$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsThrow`）

| fixture id | 内容 |
|---|---|
| `registry_pt333.json` | 29 条 `{id,active,label,condition,policy,premise?}` + `POINT_TYPE_VERSION` + 导出常量文本（`STEADY_TREND_CLIMB_CONDITION/POLICY`、`STEADY_ONLY_ARM_ACTIVATE`、`ACTIVITY_LINES`、`BURST_LINES`、`NOT_BURST_CONDITION`、全部派生 `*_CONDITION`、`MM_EARLY_CONFIRM_CONDITION`）。**录制约定**：按 JS 对象形状，7 条有 premise 对象、22 条无 `premise` 键；Rust `point_types_v1.json` 的 22 条显式 `"premise": null` 归一为 `None`（语义等价），逐键存在性比较若需要则由 fixture 记录 `premise_key_present` 布尔，避免伪差异 |
| `classify_point_truth.json` | 逐类型正例（29）+ 每类型至少 1 个近失（翻转一个关键 AND 子句/OR 两臂皆假/恰线 -ε、+ε）+ 期望 `{type,label,policy,version,snapshot}` 全对象；**active_by_id 用 29 键隔离表（§5.2）** |
| `classify_point_activation.json` | `activeById` 真值表：缺省 null / `{}` / 逐 inactive 隔离开启（18 例）/ 逐 active 隔离停用（10 例非 normal，回落后续/normal）/ normal:false 手构（→null）/ 只给部分键（缺键回落）；每个含命中与不命中输入；隔离表须为完整 29 键（§5.2） |
| `classify_point_snapshot.json` | refs 顺序、缺失键、null 值键、undefined 值键（键存在则写入）、引号内 token 成键（`{downtrend:1}`）、**Map 输入（`$jsMap`，非 jsOnly：求值可命中、snapshot `{}`）**、normal `{}`、`factorResults=null/undefined` |
| `classify_prototype_js_only.json` | Object 原型链 `in`/属性查表用例（`{toString:…}`、污染 `Object.prototype`/`__proto__` 等），标 `jsOnly:true` + `divergence:"DIV-M3-001"`；Rust 不据此判失败（§6.3） |
| `classify_point_ladder_order.json` | 阶梯顺序表：`effectivePointTypeActive(null)`（或全 29 key true）下重叠帧归属（rhythm/low_pit、organic/HMCT/regular、sellpoint 系/confirm、weak/steady/smart、HHR/quiet_hold 等） |
| `classify_bad_ast.json` | 注入变体注册表（坏 condition 语法/未知因子）→ classify 该类型 `hit=false` 不抛、继续后续/落 normal；`assert_*_for` 另行拒启 |
| `classify_sell_truth.json` | 7 档边界全表（mc 5.999/6/8.099/8.1/13.399/13.4/26.999/27/39.999/40；pp −25/−24.999；首达票龄 180/180.001/缺失；做市 vs 非做市 vs null `boughtByPointType`）+ `{}` + null 因子表 + NaN/字符串因子；期望含 `note/policy/version/snapshot` |
| `classify_sell_override.json` | activeById 逐类型停用回落（6 例）+ 手构 all-off→null；policyById `*`/own/混合/对象维度整覆盖；`effectiveSellPointTypePolicy` 原引用等价；`effectivePolicyObject` defaults/skip/缺省/部分对象 + **B7 JS spread 边界（ASCII/中文/BMP string 展开/数字/数组/布尔/字符串带 defaults 的键序，逐位）** + `epo_emoji_utf16`（非 BMP，标 `jsOnly:true` / `DIV-M3-002` 接受 U+FFFD 有损替换） |
| `policy_dims_validation.json` | `validatePolicyDims` / resolveSellPointTypeOverride / resolveSellPointTypePolicyOverride 全错误消息（T2 已有可复用） |
| `assert_validation_errors.json` | **可注入坏注册表负例（B6/B3）**：base 注册表 + `mutations` ops（`set_active` / `set_condition` / `set_note` / `set_policy` / `set_premise` / `reorder_normal`）→ 期望 throw 文案。必含：Case A（第 0 条 condition 语法错 + 第 1 条 active 非布尔 → `期望右操作数`）、Case B（同条 active 非布尔优先 → `[pointType] 类型 downtrend_recovery_reentry 缺 active 布尔字段（2026-11-25 起必填）`）、Case C（normal active 非布尔 → 同类文案）、sell 坏 active/空 note/未知 policy 维度/坏 condition/未知因子/normal 非末位全 6 例 |
| `armed_regular_arm_block.json` | **B5 反例**：同一触发 `holder_trend_loss`/`fam_holding_thin`/`fam_holding_dumping` 判据的因子表下，weak/steady/smart 的 real policy（armed allow 含 3 常规臂）经 `evaluateFactorPreBuy(armAllow)` 拦截；rhythm 同类 armed allow 不含常规臂不拦；显式臂（如 `wash_wallet_cluster`）对两类的 allow 拦截保持不变 |
| `gate_activation_matrix.json` | 29 类型 × `resolveGateActivation(policy)` 期望（fp/fpExempt/fpActiveArms/tpa/af/cheat/cheatRuleset/bp）+ `gateUsage` + 逐类型 armed/additive/skip 模式标签 + 是否含常规臂（`regular_needed` 布尔）；119 gate ids → subcodes 清单（从 JS `GATE_ARM_CODES` 原键序录制；matrix 仅排序 codes 且缺子码映射）；3 惰性码与 10 dormant 单独字段 |
| `mm_types_condition.json` | 13 项清单、`isMarketMakerBuyType` 真值表（含 null/非串）、`marketMakerBuyTypeCondition()`/`notMarketMakerBuyTypeCondition()` 精确串 |
| `sell_registry_conditions.json` | 7 条 `sellPointTypeConditionText` 精确串 + `note` + `sellCapUsdNote` 表 + `SELL_CAP_LINES`/`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`/`SELL_POLICY_VALUE_DOMAIN`/`STALL_QUIET_HOLD_DEFAULTS`/`ACTIVITY_HOLD_DEFAULTS` |
| `premise_derive.json` | `deriveEarlyConfirmCondition()` 精确串与参数化错误消息；7 个类型的 premise 展开对象；注入坏片段缺失/重复的 throw |
| `fa_factor_adapter.json` | **B2 适配语义**：FactorMap 含缺失键 / 显式 Null / Undefined / Number(含 NaN/±Infinity) / Str / StrOwned → `FactorResults::Object` 精确编码与键序；转换次数断言（每帧 1 次）；`$jsNumber`/`$jsUndefined` 编码 |
| `gate0_jev_v1_runtime_failfast.json` | **R1/M3-M2 运行时**：`modules.cheatCheck|actFrontGate|buyPointCheck` 在场且值 ∉ `v2`（v1/未知）→ 回测 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`、实时/虚拟 `resolve_strategy_pack_strict`/启动等价显式错误（含 `Jev v1 module excluded by Gate 0` 定位），先于 `resolveModules`、不实例化 v1 链；三模块缺席/全 v2、`factorCheck:v1`、`pointType:v1` 合法；**T2 `module_registry` 纯解析 v1→D3.81/AF1/BP69 正例保留**（本 fixture 走运行时入口，不改 T2 module_registry 测试） |
| `baseline_red_oracle.json` | §5.4 基线红测试的**行为真值**（由当前 JS 函数直接录制，不采用旧测试断言） |

### 5.2 逐类型 / 逐臂参数化开启测试要求（`active:false` 也须可开启）

- **全部 29 个 pointType**：
  - 每个类型（含 18 个 inactive：`downtrend_recovery_reentry, stall_recovery_reentry, famous_holder_cold_pit, strongbacker_solo_dance, suspected_weak_zhuang, smart_money_trend_climb, steady_trend_climb, market_maker_low_pit, mm_early_organic_absorption, mm_early_sellpoint_block, mm_early_sellpoint_famous, mm_early_sellpoint_peakcap, mm_early_sellpoint_effective_buy, mm_early_absorption_rebound, late_pit_shakeout_reclaim, unfired_low_activity, high_hold_retail, early_sell_absorption_rebound`）必须有一组「最小命中因子表」与至少一组「恰线/近失因子表」，由 **JS oracle** 用下述 **29 键隔离表 `isolate(id)`** 录制（目标 `true`、其余非 normal 类型 `false`、`normal:true`；不再使用旧 `{[id]:true}` 写法）；Rust 用同一有效激活表加载同样的注册表（内嵌 JSON）逐位对拍。
  - 注意某些类型在真实因子表上会被更靠前类型抢走（如 `market_maker_low_pit` 与 rhythm、`late_pit_shakeout_reclaim` 与 late_pit、`mm_early_sellpoint_*` 与 regular/early_confirm、`early_sell_absorption_rebound` 与 epr/early_pullback、`high_hold_retail` 与 quiet_hold）；**activeById 录制规范（B6）**：
    - **隔离表 `isolate(id)`（用于逐类型正例/近失，必须完整 29 键）**：对 `POINT_TYPES` 全部 29 个 id 建表，全部置 `false`，仅目标 `id` 置 `true`（若目标非 normal 再置 `normal:true`；若目标就是 normal 则其余 28 个全 `false`、`normal:true`）。不得只传 `{[id]:true}`（缺键回落 `active:false` 之外的注册表默认激活，会被更高优先级类型抢占，录制不可复现）。
    - **阶梯顺序表**：`effectivePointTypeActive(null)`（全注册表缺省；或显式 29 键全 `true`）下用重叠正例锁首匹配顺序（相互抢占的成对类型各录一例）。
    - **缺键回落/部分表**：分别录 `{id:true}`（其余缺键→注册表默认）与 `{id:false}`（其余缺键→默认）两种，锁 `hasOwnProperty` 语义。
  - **坏注册表/坏 AST 注入（B6）**：fixture 的 `mutations`（见 §5.1 `assert_validation_errors.json` / `classify_bad_ast.json`）由测试构造本地 `PointTypeEntry[]`/`SellPointTypeEntry[]` 注入（JS oracle 在隔离进程改导出数组后恢复/退出；Rust 不修改静态 `point_types()`/`sell_point_types()`，走 §7.2 `_for`/`_with`）。
  - `assertPointTypesValid` 对 29 条 condition 全量 validate（FA 490 键）0 错；`normal.condition=null`；含 B3 的 Case A/B/C 与 B5 的 armed 常规臂反例。
- **全部 7 个 sellPointType**：每档正例/近失/恰线 + 停用回落 + policy 覆盖；`assertSellPointTypesValid` 全 6 条非 normal condition validate(490 键) 0 错、7 条 note 非空、policy 全维合法、normal 末位；坏 active/坏 note/坏 condition/坏 policy 各一负例锁精确消息。
- **全部 119 门臂**：路由侧验收（本 spec）：
  - 119 个 gate code 全部登记于 `GATE_ARM_CODES`（Rust 可从 `richer-analysis` 的 FP 注册表读取，或 fixture 快照逐项断言）；每码至少一个子臂码；`fam_holding` 双码；
  - 29 类型与注册表 policy 逐键相等（与 `point_types_v1.json` 锁）；
  - 逐类型 `resolveGateActivation`/`gateUsage` 对拍；
  - 10 个 dormant 子码（`quiet_hold_mcap_low, quiet_hold_top2_concentrated, hhr_weak_rebound_low, mm_late_shape_broken, mm_pure_pair_share, mm_famous_heavy, high_hold_machine_net_buy, mm_early_micro_bundle_single, mm_early_first_block_share_high, high_hold_block_liquidity_heavy`）必须可由合成 policy `factorCheckArmActivate:[code]`（或 add）参数化开启（arm 谓词测试在 `analysis.factor-gates` spec；路由侧只验证 policy 透传/激活判定与 armed 计算）；
  - 3 个惰性码（`act_low, arb_bot_holdings, oversell_residual`）出现在 policy 时不报错、不激活门行/不拦截（对照 3 例）。
- **premise**：7 个携带类型的 `premise` 展开（`normalizePremise`：`confirmTypeId='market_maker_regular_pit'`, `timeoutMs=3000`, `confirmGate=false`, `confirmCondition=MM_EARLY_CONFIRM_CONDITION`）；`resolveEnginePremise` 仅 moduleOn + 类型有效激活 + 买腿绑定；`resolvePremiseLegIds` 腿 id 规则；`deriveEarlyConfirmCondition` 全量。
- **模块注册表**：`pointType:'v1'` resolve 到 `PT333`（T2 已有）。

### 5.3 建议 Rust 单测名

| 单测名（`richer-strategy` 或归属 crate） | 覆盖 |
|---|---|
| `point_type_classify_truth_parity` | §1.2/§2.1/§3.1：29 类型正例/近失/阶梯顺序/snapshot 键序与缺失/null/Map `$jsMap`（非 jsOnly；snapshot 空） |
| `point_type_activation_overrides` | §1.2/§2.3：activeById 缺省/缺键/true/false、隔离表 29 键、18 inactive 开启、hand-built normal:false→None、阶梯顺序表 |
| `point_type_condition_constants_parity` | §0.1：全部导出 `*_CONDITION`/`STEADY_TREND_CLIMB_POLICY`/`STEADY_ONLY_ARM_ACTIVATE`/`ACTIVITY_LINES`/`BURST_LINES`/`NOT_BURST_CONDITION`/`deriveEarlyConfirmCondition`（含错误消息） |
| `point_type_refs_snapshot_quirk` | §1.5：正则引号内 token、`AND/OR/IS/NOT/NULL` 过滤、首次去重顺序、Object 原型链 jsOnly（`DIV-M3-001`）、**Map `$jsMap` 可命中且 snapshot 空（实现而非 jsOnly）** |
| `point_type_assert_check_order` | **B3**：`assertPointTypesValid` 逐类型 active→condition（含 normal）；Case A/B/C 错误优先级；`_for` 注入本地条目 |
| `registry_injection_negative_cases` | **B6**：`assert_point_types_valid_for`/`assert_sell_point_types_valid_for` 全坏 active/note/policy/condition/premise/unknown-factor/normal 末位；`classify_bad_ast_fail_safe`（runtime 坏 AST 不命中不抛） |
| `gate0_jev_v1_runtime_fail_fast` | **R1/B4**：M3/M2 运行时消费入口拦截 v1 Jev 模块（`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed` / 引擎启动 / BacktestEngine §2.7）；三模块 v2/缺席、factorCheck v1、pointType v1 通过；T2 `module_registry` 纯解析 v1→D3.81/AF1/BP69 仍成功 |
| `sell_point_type_classify_truth_parity` | §1.3/§2.2/§2.7：7 档边界/做市类型前缀/首达票龄/缺失 NaN 字符串/note/snapshot/version |
| `sell_point_type_override_and_policy_parity` | §1.3/§1.7/§2.4：activeById 停用回落、policyById star/own、effectivePolicyObject（含 B7 字符串/数组/数字 spread；`epo_emoji_utf16` 按 `DIV-M3-002` 标 jsOnly）、validatePolicyDims（T2 已测可扩展） |
| `sell_point_type_assert_valid` | §2.10：assertSellPointTypesValid 全量 + active→note→policy→condition 顺序 + 4 类负例消息 + normal 末位 |
| `armed_allow_regular_arms_block` | **B5**：weak/steady/smart armed allow 含 3 常规臂 → 常规臂链计算并可按 allow 拦截；rhythm 不含常规臂不因该臂拒；显式臂对两类照常拦 |
| `gate_activation_resolution_matrix` | §2.4/§2.6：29 类型 `resolveGateActivation`/`gateUsage`/armed-additive-skip 真值表 + `regular_needed` + 119 gate ids/120 子码登记 + 3 惰性码/10 dormant |
| `fa_factor_results_adapter_contract` | **B2**：FactorMap→FactorResults 转换语义（缺失/null/undefined/NaN/±Inf/string/键序）+ 每帧转换次数=1；`richer-engine` 适配器单测 |
| `market_maker_types_conditions_parity` | §1.4：13 清单/成员/两条件串（可与 richer-core 现有 parity 测试合并） |
| `point_type_routing_fixtures_parity` | 全部 fixture 对拍（严格 compare；NaN/undefined/异常编码同 T1） |
| `premise_engine_wiring_contract`（若 M3 边界含引擎状态机则 M2/M5） | §2.9：arm/observe/overdue 严格大于/confirmGate false 路径/让位/撤回（行为函数在引擎 spec，可仅测纯函数） |

### 5.4 JS 测试锚（基线 `093732b3` 实测状态）

**全绿（可直接作为行为对照）**：

| 测试 | 实测 | 对应章节 |
|---|---|---|
| `_test_point_type_router.cjs` | 90/90 | §1.2/§2.1/§1.5/§2.10（A/B/C/G/I/M/N/L/H 等段；含引擎三处消费源码锁 G13） |
| `_test_sell_point_type_router.cjs` | 107/0 | §1.3/§1.7/§2.7（A 注册表、B 真值表、C 覆盖、D 启动防线、E 源码锁） |
| `_test_point_type_card_quota.cjs` | 18/0 | §1.6e / T2 §4.4.4（含克隆脚本接线源码锁） |
| `_test_point_types_picker.cjs` | 41/0 | T2 §2.5.4（服务端/页面同口径） |
| `_test_gate_layer.cjs` | 120/0 | §2.4（决策核对拍、不变式、门行） |
| `_test_sell_gate_layer.cjs` | 164/0 | §2.4/§2.8（卖出七门/类型 policy 激活、G 段源码锁） |
| `_test_bought_by_point_type.cjs` | 7/7 | §1.6d（两引擎盖章 + 成交挂钩） |
| `_test_live_restore_point_type.cjs` | 5/0 | §1.6d（live 成交行 metadata.pointType + 重启恢复透传） |
| `_test_token_returns_point_type.cjs` | 89/0 | 收益页点位类型列（短名表 29/29、POST 子键读取） |
| `_test_signals_leg_lookup.cjs` | 61/0 | 腿 id 物化/禁用腿剔除/legLookup |
| `_test_fp_arm_add_mix.cjs` | 59/0 | §2.4 叠加式 armed/exempt |
| `_test_fp_arm_prune.cjs` | 162 断言 | §2.4/§2.6 按激活集裁剪/惰性臂 |
| `_test_backtest_skip_normal_signal.cjs` | 15/0 | §1.6a normal 不落库开关 |
| `_test_t432_pointtype_gates.cjs` | 8/0 | §2.6 五显式臂/门码/类别 |
| `_test_quiet_hold_low_turnover_type.cjs` | 17/0 | 23 号类型 |
| `_test_mega_cap_first_reach.cjs` | 9/0 | §2.7 mega_cap 首达票龄 |
| `_test_t429_momentum_types.cjs` | 19/0 | 9/10 号类型 |
| `_test_mm_early_organic_absorption.cjs` | 18/0 | 11 号类型 |
| `_test_mm_split_t409.cjs` | 47/0 | 7/8 号类型拆分 |
| `_test_mm_regular_type.cjs` | 35/0 | 12 号类型 |
| `_test_mm_late_type.cjs` | 20/0 | 21 号类型 |
| `_test_mm_early_*`（早买/卖点系） | `_test_mm_early_sellpoint.cjs` 14/0、`_test_mm_early_sellpoint_block.cjs` 18/0、`_test_sellpoint_round0d_types.cjs` 12/0、`_test_sellpoint_round0e_types.cjs` 13/0、`_test_round0f_types.cjs` 14/0、`_test_mm_early_sellpoint` 等 | 13-18 号类型 / premise |
| `_test_high_hold_retail.cjs` | 48/0 | 24 号类型 |
| `_test_early_pullback_hold_refined.cjs` / `_factors.cjs` | 13/0、16/0 | 26 号类型 |
| `_test_epr_absorption.cjs` / `_arms` / `_combo` | 28/0、25/0、19/0 | 25 号类型 |
| `_test_smart_money_trend_climb.cjs` | 31/31 | 5 号类型 |
| `_test_sellpoint_cur_block_factors.cjs` | 23/0 | 卖点因子 |
| `_test_sell_debounce_leg_config.cjs` / `_test_strategy_pack.cjs` / `_test_strategy_library_validate_legs.cjs` / `_test_clone_experiment.cjs` | 282/0、88/0、81/0、117/0 | T2 消费/克隆 |
| 其余臂/类型测试 | `_test_dev_unwound_arm` 48/0、`_test_dust_padded_crowd_arm` 40/0、`_test_tiny_buy_crowd_arm` 38/0、`_test_split_buy_arm` 21/0、`_test_wash_wallet_arm` 24/0、`_test_late_reheat_arm` 17/0、`_test_organic_dev_selfbuy_high_arm` 12/0、`_test_organic_max_block_buy_wallets_low_arm` 12/0、`_test_hhr_price_vs_mean180_low_arm` 12/0、`_test_hhr_rise_concentration_low_arm` 14/0、`_test_hmct_holders_ex_dust_low_arm` 12/0、`_test_hmct_sybil_cluster_thin_arm` 13/0、`_test_qhlt_filter_arms` 18/0、`_test_market_newborn_hot_arm` 部分绿、`_test_mm_*` 大部分绿 | 逐臂语义由 `analysis.factor-gates` |

**基线红（旧断言/源码锁漂移；禁止把其断言当 oracle，须以当前 JS 行为重录 fixture）**：

| 测试 | 实测 | 失败性质 |
|---|---|---|
| `_test_factor_gate_categories.cjs` | 124 通过 / 6 失败 | A2 类别映射镜像落后（预期集合与当前 `FACTOR_GATE_CATEGORY_BY_ID` 新增/重排不一致）+ C1/C2/C4/D1 页面镜像/DOM 初始化失败（`Cannot read properties of undefined (reading 'pathname')`——非浏览器 DOM 桩） |
| `_test_entry_premise.cjs` | exit 1（1 失败：I1） | 实测 I1 比较 `DEF.POLICY`（由普通做市币 policy 减去 `CONFIRM_GATE_SKIP_ARM_CODES` 派生）与当前 `mm_early_confirm.policy`：现行 `mm_early_confirm` 共 35 臂，末三项为 `mm_early_same_wallet_roundtrip` / `mm_small_bundle_share_high` / `mm_post_peak_small_buy_dominant`，**不含** `mm_reg_launch_bundle_cluster_dom`（该臂只在普通做市币 policy 中）；两边排列/新臂派生不同步致 I1 失败，非分类行为变更（QA 预审已实测修正） |
| `_test_high_hold_gate_arms.cjs` | 58 通过 / 9 失败 | HHR policy 旧 10 臂期望 vs 现行 20 臂（C2/C3/C5）；前端镜像/模板版本 `?v=476` 源码锁（F5/G7/H5/I7/J7） |
| `_test_market_newborn_hot_arm.cjs` | 8 通过 / 3 失败 | 版本号 FP100/PT188 vs FP183/PT333、门码总数 67 vs 119/120 源码锁 |
| `_test_loop0635_base_arms.cjs` / `_test_loop1355_base_arms.cjs` / `_test_loop0237_base_arms.cjs` / `_test_prior_buyers_gone_arm.cjs` | 4/3、7/1、6/4、30/5 失败 | 旧版本号（FP150/PT292 等）/旧 policy 末位顺序/旧信号页模板版本/类别镜像键序漂移 |
| `_test_high_hold_launch_mcap_dump.cjs` / `_test_high_hold_gap90_arm.cjs` | 8/2、11/3 失败 | 版本号/模板版本/旧 HHR 激活清单末位 |
| `_test_corrective_reentry.cjs` | 30 通过 / 4 失败 | 旧判据/policy/包腿 id（P22/P23/P30 删除后）期望漂移（T1 spec 已标基线红） |
| 若干 `_test_mm_*_arm.cjs`（`_test_mm_big_block_buy_arm.cjs` 6/5、`_test_mm_holder_stall_arm.cjs` 15/8、`_test_mm_tail_quiet_arm.cjs` 8/5、`_test_mm_pull_speed_arms.cjs` 23/5、`_test_mm_burst_then_dry_arm.cjs` 28/10、`_test_mm_exact_roundtrip_arm.cjs` 12/6、`_test_mm_famous_heavy_arm.cjs` 9/5、`_test_mm_first_block_pump_fade_arm.cjs` 10/6、`_test_mm_first_block_small_bundle_arm.cjs` 8/5、`_test_mm_holder_recent4_weak_arm.cjs` 10/2、`_test_mm_low_block_liquidity_arm.cjs` 6/5、`_test_mm_machine_net_buy_heavy_arm.cjs` 5/2、`_test_mm_multi_wallet_bundle_arm.cjs` 18/4、`_test_mm_thin_main_blocks_arm.cjs` 8/4、`_test_mm_early_same_wallet_roundtrip_arm.cjs` 5/4） | 部分失败 | 版本号/常量阈值（A1 K5 收紧）/旧 policy 邻居位置/模板版本/arm 门行位置源码锁漂移（**臂谓词真值核心段多仍通过**） |

> 结论：上述红测试里**没有**发现 `classifyPointType` / `classifySellPointType` 行为失败；红均集中在旧版本常量、旧 policy 清单顺序、模板版本号与类别镜像源码锁。QA 录制 fixture 时须用当前 JS 输出，不引用旧测试的硬编码期望。

### 5.5 对拍 / 临时开启操作口径

- 克隆实验级开启某 inactive 类型：`node scripts/clone-experiment.cjs --src <exp> --name <new> --point-types normal,<typeId>,…`（须含 `normal`；写全 29 布尔表）；或引擎测试内直接传 `activeById`。
- 卖出侧实验级停用/覆盖：`--sell-point-types <id,…>`（列出即启用，未列停用；须含 normal）/ `--sell-policy '{"*":{"stallQuietHold":{"mode":"extend"}}}'`（脏值 clone 阶段 fail-fast）。
- 回测对拍：两臂仅差 `config.pointTypes` / `config.sellPointTypes`；改代码须按红线 15 在 182 工作树 checkout + 版本硬断言（PT333/SPT8/FP183）。

---

## 6. 裁定记录与遗留 OPEN-QUESTION

> Lead 已裁定项（Q1/Q2/Q3/Q5/Q8/Q12 及 B4/B7）不再开放；其余为记录/默认行为或非阻塞事项（不作为阻塞）。

### 6.1 已裁定（Lead，B1–B7 落定）

1. **Q1（B1）crate 归属、依赖边与 ledger**：已裁定（见 §0.4）——全部运行时分类/常量/断言/快照归 `richer-strategy`，复用 T2 已有的 `point_types()` / `sell_point_types()` 单一注册表（禁止另建第二份 29/7 条注册表或重复解析 `point_types_v1.json`）；`richer-analysis` 显式依赖 `richer-strategy` 并 re-export/消费（不依赖 `richer-fa`）；`richer-fa` 仅依赖 `richer-core`。Cargo 边、文件职责、ledger/active-surface 同步条目见 §0.4 与 §7.1。不再保留“Lead 定版/二选一”。
2. **Q2（B2）FA→strategy 适配**：已裁定（见 §7.4）——FA `FactorMap` → strategy `FactorResults` 适配器**唯一实现归 `richer-engine::factor_adapter`**（`richer-backtest` 依赖 `richer-engine` 复用；`richer-analysis` 只接收 `&FactorResults`；`richer-fa` 保持仅 core、不得反向依赖 strategy）；每次买信号 fire / 独立 fpRetry / 独立 premise 评估帧**只适配一次**并共享借用，不得在 `classify_*` 或按类型反复重建 490 键 map/JSON。
3. **Q3（B7）`_refsOf` / 原型链 / Map**：已裁定——`_refsOf` 正则怪癖（引号内 token、大小写过滤、首次去重序）**逐字复刻**；**Object 原型链 `in` / 属性查表行为标 `jsOnly`，登记 divergence `DIV-M3-001`**（§6.3；**已由 Lead 写入 `docs/rust-migration/divergence.json`，commit d19f3741**）；**`FactorResults::Map` 不是 divergence**，用 `$jsMap` fixture 逐位实现（求值可命中、snapshot `{}`），`knownKeys` 夹具沿用 T1 规则。`activeById` 用 `hasOwnProperty`，继承键不覆盖（Rust map 同语义，无 divergence）。
4. **Q5（B4）旧 Jev / 混代门链**：已裁定——不迁、Rust M3 不实现；仅实现 **unified 全因子代（三模块 v2 ∧ 启用）**的 policy 消费；**T2 `module_registry` 纯解析保持与 JS oracle 逐位一致（v1→D3.81/AF1/BP69 解析成功；既有 T2 fixtures/单测不改，尚非 fail-fast）；Gate 0 Jev v1 fail-fast 由 M3/M2 运行时消费入口执行**（`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed` / BacktestEngine §2.7 / 引擎启动：三模块在场且值 ∉ v2 → `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`/等价错误，先于 `resolveModules`、不实例化 v1 链；`listModuleVersions` 保留 v1 键）；旧门链仅作 JS 现状记录，不测试旧链行为（§2.4/§4/§7.6）。
5. **Q8（B7）`effectivePolicyObject` spread**：已裁定——保留导出 API，按 JS `{...}` 语义实现（字符串按 UTF-16 code unit 展开、数组/数字/布尔/带 defaults 键序示例见 §2.4），**ASCII/中文/BMP 字符串逐位复刻、不标 jsOnly**；**非 BMP（emoji）字符串**的孤立代理项 Rust UTF-8 不能表示，按 **`DIV-M3-002`**（`docs/rust-migration/divergence.json`，Lead 接受 2026-12-24 QA B-1）采用 **U+FFFD 有损替换**，fixture `epo_emoji_utf16` 标 `jsOnly:true`/接受差异；不新增校验。
6. **Q12（B3）`assert_point_types_valid` 检查序**：已裁定——逐类型（含 `normal`）先 active→condition→premise→policy，再 normal 末位；修改 Rust 现有 `point_type.rs`（删循环外 active 预检）并补可注入 `_for` 入口；Case A/B/C 反例（§2.10）必须 fixture 锁定。
7. **B5 armed 常规臂**：已裁定按源码修正（§2.4）——weak/steady/smart armed allow 含 3 个常规臂码，常规臂链参与计算并按 allow 拦截；测试 `armed_allow_regular_arms_block`。
8. **B6 注册表可注入**：已裁定（§7.2）——`_for`/`_with` 测试接口 + 本地条目注入，静态 `point_types()`/`sell_point_types()` 只作生产默认数据源；activeById 录制固定用 29 键隔离表/阶梯表/部分表三组。

### 6.2 仍记录的行为/非阻塞项

- **Q4（手构全停用返回 null）**：保持 JS 行为——`classify_point_type_with` 返回 `Option<PointTypeInfo>`；手构 `activeById` 把 normal 置 false 且全不命中 → `None`（生产 `resolvePointTypeOverride` 拒绝停用 normal，不可达）。
- **Q6（`tpaCheck` / `cheatOnly` / 3 惰性码 / 10 dormant 子码）**：保留这些 policy 字段原样不清理；迁移 119 门/120 子码全量；3 惰性码（`act_low, arb_bot_holdings, oversell_residual`）未知码无害；10 dormant 子码可由合成 policy（armed `factorCheckArmActivate:[code]`）参数化开启对拍。
- **Q7（armed 不传 `armExempt`）**：引擎 unified 路径仅在 `fp !== 'skip'` 传 `armExempt`；armed 只传 `armAllow`，保持 JS 现状。
- **Q9（sell 启动防线调用点）**：保持 JS 调用点（仅 `factorSellFilter` 配置段存在时 `_initFactorSellFilter` 调 `assertSellPointTypesValid`）；分类仍可在 `_sellDebounceTypeKey` 被独立调用。
- **Q10（`mega_cap` 做市类型约束）**：保持（仅 13 类做市买入类型可归 `mega_cap`，其它落 `ultra_cap`）。
- **Q11（normal 落库/丢弃语义）**：live/virtual 写 blocked 行并耗触发；回测 `writeNormalSignals` 缺省 false 不写行（仍计 totalSignals/触发）；保持两引擎现状。
- **Q13（常量/注册表同步）**：`point_types_v1.json` 为 Rust 唯一内嵌注册表；全部导出 `*_CONDITION`、`STEADY_TREND_CLIMB_POLICY`、`STEADY_ONLY_ARM_ACTIVATE`、`ACTIVITY_LINES`、`BURST_LINES`、`NOT_BURST_CONDITION`、`deriveEarlyConfirmCondition` 由同源常量/生成器派生并与 `point_types()` 相互校验（parity 测试）；矩阵缺口（premise/subcodes/sell condition）由 JS oracle fixture 补齐。
- **Q14** 预编译 runtime 不依赖懒缓存键；若保留懒编译须与 `_astCache` 同键语义（point by id、sell by text）。
- **Q15** `_sellDebounceTypeKey` 现分类不传 policyById（只用 `.type`）保持。
- **Q16** `metadata.pointType` fpRetry 覆写时序保持（重评拒保留触发类型；续跑通过重分类覆写）。

### 6.3 divergence 登记（已登记 `docs/rust-migration/divergence.json`：`DIV-M3-001` Lead commit `d19f3741`；`DIV-M3-002` r4 / QA B-1 Lead 接受 2026-12-24）

```json
{
 "id": "DIV-M3-001",
 "module": "richer-strategy/point-type-routing",
 "commit": "baseline 093732b3",
 "summary": "JS 对象原型链 `in`/查表在 Rust 用显式 map 实现；仅在合成原型键输入可观测差异，标记 jsOnly fixture 并由 Lead 接受",
 "status": "accepted-lead (spec §6.3)"
}
```

- **已由 Lead 于 commit `d19f3741` 写入 `docs/rust-migration/divergence.json`**（本 spec 不改其它文件）。
- **`DIV-M3-002`（r4 / QA B-1，Lead 接受 2026-12-24）**：`effectivePolicyObject` 非 BMP 字符串（如 `"😀"`）JS UTF-16 码元 spread 产出孤立代理项字符串；Rust UTF-8 以 U+FFFD 有损替换，fixture `epo_emoji_utf16` 标 `jsOnly:true`/接受差异（非生产畸形输入，生产 policy 维度为合法短字符串）；其余 ASCII/中文/BMP spread 无 divergence、逐位复刻。`divergence.json` 条目如下：

```json
{
 "id": "DIV-M3-002",
 "module": "richer-strategy/point-type-routing",
 "commit": "269b3b42 (M3 point-type impl)",
 "summary": "`effectivePolicyObject` 对含非 BMP 字符（emoji）的字符串参数做 JS UTF-16 码元 spread 会产出孤立代理项（lone surrogate）字符串；Rust UTF-8 字符串不能表示孤立代理项，采用 U+FFFD 有损替换（输入为非生产畸形配置，生产 policy 维度均为合法短 ASCII/中文维度值）；fixture `epo_emoji_utf16` 标 jsOnly/接受差异，不复刻孤立代理项",
 "status": "accepted-lead (2026-12-24 QA B-1)"
}
```
- 口径覆盖：条件求值 `factorResults[operand]` 与 snapshot `k in factorResults` 在 JS 命中 Object.prototype 属性的合成输入；Rust 显式 map（同 T1 OPEN-7）不复刻 → `classify_prototype_js_only.json` 标 `jsOnly:true` + `divergence:"DIV-M3-001"`；生产 490 键因子表为字面量、无原型冲突键，业务语义不受影响。
- **非 divergence**：`FactorResults::Map`（用 `$jsMap` 逐位实现：求值可命中、snapshot 空）与 `activeById` 的 `hasOwnProperty` 语义；`classify_point_snapshot.json` 的 `$jsMap` 用例必须 Rust 逐位通过。

## 7. Rust 结构 / 切片建议（Lead 已裁定实现面）

### 7.1 文件职责、单一注册表与依赖边（B1，硬约束）

| 文件 / crate | 职责 | 约束 |
|---|---|---|
| `richer-strategy/src/strategy/point_type.rs`（扩展既有） | 保留 T2 既有：`PointTypeEntry`、`point_types()`（唯一 29 条注册表，来自 `point_types_v1.json`）、`assert_point_types_valid*`、`resolve_point_type_override`、`resolve_point_type_card_quota`、`effective_point_type_active`、`assert_leg_point_type_bindings`、premise 数据函数；**修改** assert 检查序；**新增** `PointTypeRuntime<'a>`（派生视图）、`classify_point_type` / `classify_point_type_with`、`point_type_refs`、`point_type_condition_text`/常量访问、`derive_early_confirm_condition`、`assert_point_types_valid_for` | **不得**新增第二份 29 条注册表/第二份内嵌 JSON/二次解析 `point_types_v1.json`；运行时只借用 `&[PointTypeEntry]` 缓存 AST/refs |
| `richer-strategy/src/strategy/sell_point_type.rs`（扩展既有） | 保留 T2 既有 `SellPointTypeEntry`/`sell_point_types()`（唯一 7 条，condition 已展开）/`validate_policy_dims`/`resolve_*`/`effective_*`；**新增** `SellPointTypeRuntime<'a>`、`classify_sell_point_type` / `_with`、`sell_point_type_condition_text`、`assert_sell_point_types_valid` / `_for`、`effective_policy_object` | 不得复制常量（`SELL_CAP_LINES`/defaults 在 `richer-core`）；可加 `#[derive(Debug, Clone)]` 方便测试构造条目 |
| `richer-strategy/src/strategy/module_registry.rs` | T2 已落；**纯解析保持 JS oracle 逐位一致**：`pointType:'v1'→PT333`、`cheatCheck:v1→D3.81`、`actFrontGate:v1→AF1`、`buyPointCheck:v1→BP69` 均解析成功；**本文件不改 v1 fail-fast**（T2 fixtures/单测保持） | 保留 `MODULE_NAMES` 与 `listModuleVersions` 键列表；Gate 0 Jev v1 fail-fast 在 M3/M2 运行时消费入口实施（§7.3 第 6 项/§7.6） |
| `richer-core/src/fa_shared_constants.rs` | market-maker-types 13 类/条件串、act-stage 80 线、sell 常量/`sell_cap_usd_note`/defaults/`SELL_PASS_GATE_IDS`（已 PASS） | 不新增重复副本 |
| `richer-analysis` | Cargo 增加 `richer-strategy = { path = "../richer-strategy" }`；新增薄 `point_type_routing.rs` 做 re-export/消费（`classify_point_type`、`classify_sell_point_type`、`POINT_TYPES`、`SELL_POINT_TYPES`、常量/断言）；`gate_layer.rs` 拥有 `resolve_gate_activation`/`gate_usage` | 不依赖 `richer-fa`；不实现/复制注册表或分类；不得形成 `richer-strategy → richer-analysis` 反向边 |
| `richer-engine/src/factor_adapter.rs` | **唯一** FA `FactorMap` → strategy `FactorResults` 适配器（§7.4）；上层引擎/回测共享 | `richer-backtest` 依赖 `richer-engine` 复用；不得在 analysis/strategy/backtest 再写第二份 |
| `richer-fa` | 保持只依赖 `richer-core`（T4 既有） | 不得依赖 strategy/analysis/engine |

- Cargo 边（需由 Lead/PM 在 Cargo 层落实，本 spec 不改代码）：`richer-analysis → richer-strategy`；`richer-engine → richer-fa, richer-strategy`（以及其既有 analysis 依赖）；`richer-backtest → richer-engine, richer-fa, richer-strategy`；**无环**。
- Ledger/active-surface/Cargo 同步条目见 §0.4（`strategy.point-type-routing` 新增/合并；`analysis.point-type-router` 改 re-export；`active-surface.md`/`factor-checks.md` Q9 对齐）。

### 7.2 可注入注册表与测试接口（B6/B3）

```rust
// 派生运行时（不复制注册表数据）：生产借用静态 point_types()/sell_point_types()，测试可注入本地 slice
pub struct CompiledPointType {
    pub ast: Option<Arc<Ast>>,        // None = condition 解析失败（classify 按该类型不命中处理，不 panic）
    pub parse_error: Option<String>,  // assert_*_for 报错用（原样 parse 错误文案）
    pub refs: Vec<String>,            // _refsOf 结果（refs 顺序即 snapshot 键序）
}
pub struct PointTypeRuntime<'a> {
    entries: &'a [PointTypeEntry],    // 生产: point_types() 静态切片（唯一真相源）
    compiled: Vec<CompiledPointType>,
}
impl<'a> PointTypeRuntime<'a> {
    pub fn from_entries(entries: &'a [PointTypeEntry]) -> Self { /* 逐条解析 AST + 算 refs；容错 */ }
    pub fn condition_text(&self, idx: usize) -> Option<&str>;
    pub fn refs(&self, idx: usize) -> &[String];
}
pub fn point_type_runtime() -> &'static PointTypeRuntime<'static> {
    static R: OnceLock<PointTypeRuntime<'static>> = OnceLock::new();
    R.get_or_init(|| PointTypeRuntime::from_entries(point_types())) // 仅派生缓存，不再内嵌/解析第二份注册表
}

pub fn classify_point_type(
    factors: &FactorResults, active_by_id: Option<&OrderedMap>,
) -> Option<PointTypeInfo> { classify_point_type_with(factors, active_by_id, point_type_runtime()) }

pub fn classify_point_type_with(
    factors: &FactorResults, active_by_id: Option<&OrderedMap>, runtime: &PointTypeRuntime<'_>,
) -> Option<PointTypeInfo>;

// 启动防线：生产 wrapper 委托给可注入版本；顺序=§2.10/B3 逐类型 active→condition→premise→policy→normal 末位
pub fn assert_point_types_valid(fa_keys: &FactorKeySet) -> Result<(), String> {
    assert_point_types_valid_for(point_types(), fa_keys)
}
pub fn assert_point_types_valid_for(
    entries: &[PointTypeEntry], fa_keys: &FactorKeySet,
) -> Result<(), String>;
```

```rust
pub struct CompiledSellPointType {
    pub ast: Option<Arc<Ast>>, pub parse_error: Option<String>, pub refs: Vec<String>,
}
pub struct SellPointTypeRuntime<'a> {
    entries: &'a [SellPointTypeEntry], // 生产: sell_point_types()；测试: 本地 Vec<&'static str/…>
    compiled: Vec<CompiledSellPointType>,
}
impl<'a> SellPointTypeRuntime<'a> {
    pub fn from_entries(entries: &'a [SellPointTypeEntry]) -> Self;
}
pub fn sell_point_type_runtime() -> &'static SellPointTypeRuntime<'static>;

pub fn classify_sell_point_type(
    factors: &FactorResults, active_by_id: Option<&OrderedMap>, policy_by_id: Option<&OrderedMap>,
) -> Option<SellPointTypeInfo> {
    classify_sell_point_type_with(factors, active_by_id, policy_by_id, sell_point_type_runtime())
}
pub fn classify_sell_point_type_with(
    factors: &FactorResults, active_by_id: Option<&OrderedMap>, policy_by_id: Option<&OrderedMap>,
    runtime: &SellPointTypeRuntime<'_>,
) -> Option<SellPointTypeInfo>;

pub fn sell_point_type_condition_text(entry: &SellPointTypeEntry) -> Option<&str>;
pub fn assert_sell_point_types_valid(fa_keys: &FactorKeySet) -> Result<(), String> {
    assert_sell_point_types_valid_for(sell_point_types(), fa_keys)
}
pub fn assert_sell_point_types_valid_for(
    entries: &[SellPointTypeEntry], fa_keys: &FactorKeySet,
) -> Result<(), String>;
```

- **可测试性**：
  - 负例/坏 AST/坏 policy/坏 active/坏 note/坏 condition：测试在本地构造 `Vec<PointTypeEntry>`/`Vec<SellPointTypeEntry>`（`PointTypeEntry` 已 `Clone`，`SellPointTypeEntry` 公开字段可直接构造，必要时加 `Clone`）→ 调 `assert_*_valid_for` / `classify_*_with`；**不要求修改静态 `OnceLock`**。生产入口 `assert_point_types_valid` / `classify_point_type` 仍与 JS 同参。
  - `classify_*_with` 对 `compiled.ast == None` 的类型按「不命中」处理（与 JS `try { _astOf/evaluate } catch { hit=false }` 同向）；`assert_*_for` 用 `parse_error` 原样返回（如 `期望右操作数`），`validateCondition` 错误用 `[pointType]/[sellPointType] 类型 ${id} condition 非法：…` 包装。
  - fixture harness 的注册表变异用 §5.1 `mutations` ops（`set_active`, `set_condition`, `set_note`, `set_policy`, `set_premise`, `reorder_normal`）在本地条目上执行，等价 JS 隔离子进程修改导出的 `POINT_TYPES`/`SELL_POINT_TYPES`（JS oracle 录制后还原/退出）。
- **fixture 字段映射（勘误）**：JS/fixture 输出键是 `type`，Rust 结构体建议字段 `type_id` 时须 `#[serde(rename = "type")]`（或 fixture adapter 显式映射）；`label/policy/version/snapshot`（sell 另有 `note`）键名/键序与 JS 一致。`snapshot` 用保序容器（`OrderedMap`/`Vec<(String, JsVal)>`，由 `FactorResults` 的 `JsValue` 转出 `JsVal` 或直接保留）序列化为 JS 对象；`policy` 用既有 `PointTypeEntry.policy`（`JsVal`），sell 用 `effectiveSellPointTypePolicy` 产物。

### 7.3 函数/常量清单（richer-strategy 新增/修订）

1. **point_type**：`classify_point_type(_with)`、`PointTypeRuntime`、`point_type_refs`/runtime refs、`point_type_condition_text`、`assert_point_types_valid_for` + 修订 `assert_point_types_valid` 顺序、`derive_early_confirm_condition`、常量/派生文本访问（`STEADY_*` 以 `point_types()` 为源：以 id 查 `condition` 的访问器 + `derive`；若导出 `&'static str` 常量则由生成器同源生成并 parity 锁）。
2. **sell_point_type**：`classify_sell_point_type(_with)`、`SellPointTypeRuntime`、`sell_point_type_condition_text`、`assert_sell_point_types_valid_for` + 新增 `assert_sell_point_types_valid`、`effective_policy_object`（按 §2.4 B7 精确 spread；不新增校验）、`SellPointTypeEntry` 可 `Clone`。
3. **richer-analysis**：`point_type_routing` 薄 re-export；`gate_layer::resolve_gate_activation`/`gate_usage` 保留（消费 policy；不导入 FA）。
4. **richer-engine**：`factor_adapter`（§7.4）；引擎调用统一门层时接收同一 `FactorResults` 引用。
5. **常量**：`ACTIVITY_LINES`/`BURST_LINES`/`NOT_BURST_CONDITION`/全部 `MM_*_CONDITION`/`EARLY_*_CONDITION`/`QUIET_HOLD_*`/`STEADY_ONLY_ARM_ACTIVATE`：由 `point_types()` 条目按 id 读取或由单一生成器生成；导出顺序/文本由 fixture 锁，禁止手抄第二份文本。
6. **Gate 0 Jev v1 运行时 fail-fast（M3/M2/M5 运行时入口，**不是** `module_registry.rs`）**：`module_registry.rs` 纯解析保持 JS oracle 逐位一致（`cheatCheck:v1→D3.81`、`actFrontGate:v1→AF1`、`buyPointCheck:v1→BP69` 成功解析；既有 T2 fixtures/单测**不改**）。在 M2/M5 运行时消费入口（`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed`/实时启动；`BacktestEngine` §2.7 启动前；T2 `resolve_strategy_pack` 纯解析保持不变）检测 `def.modules.cheatCheck|actFrontGate|buyPointCheck` **在场且值 !== 'v2'** → 显式拒启（回测 `code=BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` 且 `violations[].kind='jev_module'`；实时/虚拟 `resolveStrategyPack`/引擎启动等价显式错误至少含 `Jev v1 module excluded by Gate 0` 与模块键定位），**先于 `resolveModules`**、不解析 Jev 题集版本常量、不实例化 v1 链；三模块缺席（模块关）、全 v2、`factorCheck:'v1'`、`pointType:'v1'` 合法；`listModuleVersions` 仍保留 v1 键。新增 M3/M2 测试 `gate0_jev_v1_runtime_fail_fast`。**建议 Lead 同步 `factor-checks.md` Q4 建议文本（Lead 通知/PM 修改；本 spec 不改其它文件）**。

### 7.4 FA `FactorMap` → `FactorResults` 适配（B2，锁死归属与一次转换）

- **归属**：`richer-engine/src/factor_adapter.rs`（唯一实现；`richer-backtest` 依赖 `richer-engine` 复用；`richer-analysis` 只接收 `&FactorResults`；`richer-strategy` 不依赖 `richer-fa`；`richer-fa` 仅依赖 `richer-core`）。不把公共类型下沉 `richer-core`（不改 T1 `FactorResults` 迁移面）。
- **类型映射表**（`richer-fa::types::{FactorMap, FactorValue}` → `richer-strategy::{FactorResults, FactorObject, JsValue}`）：

| `FactorValue` | `JsValue` | 说明 |
|---|---|---|
| `Number(f64)` | `JsValue::Number(f64)` | 原样保留 f64（含 NaN/±Infinity；内存语义与 JS double 一致；fixture 用 `$jsNumber` 编码） |
| `Str(&'static str)` | `JsValue::String(s.to_string())` | |
| `StrOwned(String)` | `JsValue::String(s.clone())` | |
| `Null` | `JsValue::Null` | 显式 null（键存在） |
| `Undefined` | `JsValue::Undefined` | 显式 undefined（键存在；与缺失键不同：`IS NULL` 同为 true，但 snapshot 收录且值 `$jsUndefined`） |
| **缺失键** | **不插入** | `FactorMap.fields` 无键 → `FactorObject` 无条目；条件查表 undefined；snapshot 不写 |

```rust
// richer-engine/src/factor_adapter.rs（伪码；唯一适配实现）
pub fn factor_value_to_js_value(v: &FactorValue) -> JsValue {
    match v {
        FactorValue::Number(x) => JsValue::Number(*x),
        FactorValue::Str(s) => JsValue::String((*s).to_string()),
        FactorValue::StrOwned(s) => JsValue::String(s.clone()),
        FactorValue::Null => JsValue::Null,
        FactorValue::Undefined => JsValue::Undefined,
    }
}

pub fn fa_factor_map_to_factor_results(map: &FactorMap) -> FactorResults {
    let entries: Vec<(String, JsValue)> = map.fields.iter()       // IndexMap 插入序保留
        .map(|(k, v)| (k.clone(), factor_value_to_js_value(v)))
        .collect();
    FactorResults::Object(FactorObject::from_entries(entries))   // 一次哈希索引构建
}

/// 每次独立评估帧（买信号 fire / fpRetry 重评 / premise 扫描帧）构造一次，帧内共享借用
pub struct EvalFrame { pub factors: FactorResults }
impl EvalFrame {
    pub fn from_fa_fire_map(map: &FactorMap) -> Self {
        Self { factors: fa_factor_map_to_factor_results(map) }   // 适配计数必须 = 1
    }
}
```

- **每信号只适配一次（性能硬约束）**：
  - 买信号 fire 帧：`let frame = EvalFrame::from_fa_fire_map(&fa_map);` → `classify_point_type(&frame.factors, active)` → 统一门层/FP/AF/cheat/BP/trendFactors 全部传 `&frame.factors` 或借用视图；**29 类型求值/snapshot/门层复评共享同一 `FactorResults`**，不得在 `classify_point_type_with` 或按类型内再次转换/重建 490 键 map/JSON。
  - fpRetry 重评帧与 premise 帧各自建立新帧一次（其 factors 来自当刻 FA buildMap）；续跑/确认帧复用其帧内引用。
  - `richer-analysis` 的门层消费接口接收 `&FactorResults`（或包含同一引用的 `EvalFrame` 视图），不调用适配器。
- **验收断言/基准**：
  - 单元/夹具用 `ConversionCounter`（或 `#[cfg(test)]` 计数器/包装函数）断言：一次买信号 fire 链路 `fa_factor_map_to_factor_results` 调用次数 == 1；`classify_point_type_with` 内部再无 `FactorMap`/`serde_json` 构造；29 类型扫描不产生 map 级分配（只产生 ≤29 键 snapshot 容器）。
  - 490 键基准（miri/flamegraph 或简单 `Instant` 基准）：转换 O(490) 一次；分类 29 条浅树 AST 求值；snapshot 只查 refs（0~29 键）；禁止每个类型克隆完整 490 键 map/序列化 JSON。
  - fixture `fa_factor_adapter.json` 锁缺失/null/undefined/NaN/±Inf/string 的转换输出与键序；`$jsNumber`/`$jsUndefined` 编码沿用 T1。
- **与 `richer-analysis` 依赖规则一致**：adjudication §3.1 禁止 `richer-analysis → richer-fa`；因此 B2 候选 crate 中的 `richer-analysis` 不承载适配器（它也不依赖 `richer-fa`，只接 `&FactorResults`）；适配器唯一归同时合法依赖 FA+strategy 的 `richer-engine`（`richer-backtest` 经 `richer-engine` 复用）。`richer-fa` 不新增 strategy 依赖。

### 7.5 热路径性能与错误处理

- 分类调用点：每买信号 fire + 独立 fpRetry + premise 补门；预编译 AST 后单次为浅树评估（<30 比较），snapshot 查 refs（**0~29 键**，最大 29 为 `stall_recovery_reentry`）并只拷贝命中键；`OnceLock<PointTypeRuntime>` 从静态 `point_types()` 派生一次。
- classify 永不返回错误（AST 解析失败/求值异常→该类型不命中）；`assert_*_valid(_for)` 返回 `Result<(), String>` 且 Display 文案逐字；`derive_early_confirm_condition` 返回 `Result<String, String>`。
- 不写 stdout 作为契约（日志可经 logger 回调）。

### 7.6 切片建议（含 R1 运行时 fail-fast 与 T2 测试影响）

1. **`richer-strategy`**：`point_type.rs` 修订 assert 顺序 + 新增 runtime/classify/refs/常量/derive + `_for`；`sell_point_type.rs` 新增 runtime/classify/condition_text/assert(_for)/effective_policy_object；**`module_registry.rs` 不改纯解析逻辑（v1→D3.81/AF1/BP69 保持，T2 fixtures/单测保留）**；单测与 fixture（§5.3）。
2. **`richer-analysis`**：Cargo 加 strategy 依赖；re-export/消费；`gate_layer`/`factor_checks` 对拍 `resolveGateActivation`/`gateUsage` 与 armed/additive/regular 矩阵；不实现旧门链。
3. **`richer-engine` / `richer-backtest`**：`factor_adapter` 唯一实现 + 每帧一次转换 + 引擎消费契约（§1.6/§2.4/§2.9）；normal 丢弃/不落库、metadata/gateLayer 留痕、premise 状态机、cardQuota、`boughtByPointType` 写一次与恢复、sellPointType/sellGateLayer、`_sellDebounceTypeKey`；**并实施运行时 Gate 0 Jev v1 fail-fast**（`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed` / 实时启动 / `BacktestEngine` §2.7：三模块在场且值 ∉ v2 → 显式 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`/等价错误，先于 `resolveModules`、不实例化 v1 链；模块缺席与 `factorCheck:v1`/`pointType:v1` 合法；与 `factor-checks` Q4 建议一致，由 Lead 通知/PM 同步该 spec）。
4. **`richer-web`（M6）**：registry API（含 `?include=condition`、sell note/policy/condition/lines/labels）、`POST /api/experiment/:id/signals/point-types`、信号页类型卡/判据 chips/短名表（29 项锁）。

**受 R1 影响的既有 T2 测试/fixture 处理清单**：
- **保持不改（T2 纯解析 oracle 锁定 v1 成功解析）**：
  - `rust/crates/richer-strategy/tests/strategy_engine_spec.rs`：`validatePack` 中 `modules:{"cheatCheck":"v1"}`（约 L1737，期望绑定错误而非模块错误）、`resolve_pack_point_types_card_quota_and_premise`（约 L2126，`modules:{"cheatCheck":"v1","pointType":"v1"}` 期望解析成功）等既有 v1 成功解析用例；
  - `test/_test_strategy_pack.cjs`（JS oracle 录制口径：`resolveModules({cheatCheck:'v1',...}) → D3.x/…`、A7/A10 混合/合法组合等）与任何 `module_registry` 纯解析 fixture；
  - `listModuleVersions()` 输出保留 `cheatCheck/actFrontGate/buyPointCheck: ['v1','v2']`、`factorCheck:['v1']`、`pointType:['v1']`。
- **新增/调整（运行时消费入口，M3/M2/M5）**：
  - `gate0_jev_v1_runtime_fail_fast`（fixture `gate0_jev_v1_runtime_failfast.json`）：`resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed` / `BacktestEngine` §2.7 / 引擎启动对三模块 v1（及未知非 v2）显式拒启、先于 `resolveModules`、不解析 Jev 版本常量、不实例化旧链；三模块缺席/全 v2/factorCheck v1/pointType v1 通过；
  - 旧 Jev 混代/旧门链行为不再作为 Rust 期望（仅 JS 参考）；`factor-checks.md` Q4 建议同步为“module_registry 纯解析保持 JS oracle 一致；v1 fail-fast 于 M3/M2 运行时入口执行”（本 spec 仅记录同步建议，Lead 通知/PM 改其它 docs）。

---

## 附录 A：29 条 pointType 判据全文（PT333，与 `pointtype-arm-matrix.json` / `point_types_v1.json` 五字段逐字一致；premise 键口径见 §0.1）

### A.0 `downtrend_recovery_reentry`（active=false）

```text
(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption') AND lastExitKind == 'downtrend' AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND riseLegAmplPct >= 5 AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND secSinceLastExit <= 300 AND currentVsLaunchPct <= 100
```

### A.1 `stall_recovery_reentry`（active=false）

```text
(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption') AND lastExitKind == 'stall' AND (lastExitWeakZhuang != 1 OR lastExitWeakZhuang IS NULL) AND anchorTickIsBuy == 1 AND anchor15sMaxBuyBnb >= 0.05 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND riseLegAmplPct >= 5 AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND secSinceLastExit <= 300
```

### A.2 `famous_holder_cold_pit`（active=false）

```text
tokenAgeSec >= 160 AND buyVolumeBnb >= 4 AND buyVolumeBnb <= 15 AND (currentVsLaunchPct <= 28.5 OR earlyReturn < 15) AND currentVsLaunchPct <= 33.5 AND athVsLaunchPct >= 40 AND athVsLaunchPct <= 100 AND mcapFromPeakPct <= 50 AND bigBuyersCount >= 3 AND bigBuyersHeldDust >= 3 AND famousCopyWalletCircPct >= 5 AND famousParticipantWallets >= 2 AND actTotalBnb15s <= 0.4 AND actTotalBnb30s <= 0.4 AND actTotalBnb60s <= 0.5 AND actTotalBnb90s <= 1.0 AND actTotalBnb60Ex15Buy <= 0.15 AND actTotalBnb90Ex60Buy <= 0.12 AND famousFollowSlotMaxWallets <= 8 AND notoriousWalletCircPct <= 30 AND maxTickGapSec >= 300 AND (anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03)
```

### A.3 `strongbacker_solo_dance`（active=false）

```text
quietSpanMs >= 60000 AND quietSurgeBuyBnb >= 0.4 AND quietSurgeSec <= 30 AND quietExitVsLaunchPct >= 0 AND quietExitVsLaunchPct <= 28.5 AND currentVsLaunchPct > 0 AND currentVsLaunchPct <= 28.5 AND quietExitBigBuyers == 1 AND quietExitLatchHoldPct > 0 AND quietExitEndWithSell == 1 AND actTotalBnb60Ex15 <= 0.05 AND quietExitOthersBuyBnb <= 0.3 AND quietSurgeSellBnb <= 0.05 AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10 AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30) AND cheatCrewBuyBnb == 0
```

### A.4 `suspected_weak_zhuang`（active=false）

```text
tokenAgeSec >= 60 AND currentVsLaunchPct >= 40 AND currentVsLaunchPct <= 60 AND priceMa60SlopePct >= 5 AND priceMa60SlopePct <= 60 AND actTotalBnb30s <= 1.9 AND athVsFloorPct < 150 AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND chg10Pct >= 0 AND chg30Pct >= 0 AND anchorTickIsBuy == 1 AND (mcapFromPeakPct <= 30 OR launchMinVsFloorPct < 0) AND (lifetimeBuyVolumeBnb <= 12 OR launchMinVsFloorPct < 0) AND (sinceLastFamousBigBuySec > 60 OR sinceLastFamousBigBuySec IS NULL) AND (quietSpanMs >= 120000 OR actTotalBnb300s >= 0.5) AND (tokenAgeSec <= 1200 OR quietSpanMs < 300000 OR maxBlockBuyCircPct < 20) AND (tradesRouterPct < 90 OR chg10Pct >= 3 OR chg30Pct >= 3) AND freshWalletHoldPct < 80 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND (famousFollowSlotMaxWallets <= 8 OR launchMinVsFloorPct < -10) AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL) AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND launchPullbackN == 0 AND lifetimeBuyVolumeBnb < 1.49 AND (tradedBlkConcPct < 30 OR tradedBlkConcPct IS NULL)
```

### A.5 `smart_money_trend_climb`（active=false）

```text
tokenAgeSec >= 60 AND currentVsLaunchPct >= 40 AND currentVsLaunchPct <= 60 AND priceMa60SlopePct >= 5 AND priceMa60SlopePct <= 60 AND actTotalBnb30s <= 1.9 AND athVsFloorPct < 150 AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND chg10Pct >= 0 AND chg30Pct >= 0 AND anchorTickIsBuy == 1 AND (mcapFromPeakPct <= 30 OR launchMinVsFloorPct < 0) AND (lifetimeBuyVolumeBnb <= 12 OR launchMinVsFloorPct < 0) AND (sinceLastFamousBigBuySec > 60 OR sinceLastFamousBigBuySec IS NULL) AND (quietSpanMs >= 120000 OR actTotalBnb300s >= 0.5) AND (tokenAgeSec <= 1200 OR quietSpanMs < 300000 OR maxBlockBuyCircPct < 20) AND (tradesRouterPct < 90 OR chg10Pct >= 3 OR chg30Pct >= 3) AND freshWalletHoldPct < 80 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND (famousFollowSlotMaxWallets <= 8 OR launchMinVsFloorPct < -10) AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL) AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) AND smartLifetimeBuyN >= 1
```

### A.6 `steady_trend_climb`（active=false）

```text
tokenAgeSec >= 60 AND currentVsLaunchPct >= 40 AND currentVsLaunchPct <= 60 AND priceMa60SlopePct >= 5 AND priceMa60SlopePct <= 60 AND actTotalBnb30s <= 1.9 AND athVsFloorPct < 150 AND actTotalBnb >= 0.1 AND tokenAgeSec >= 15 AND chg10Pct >= 0 AND chg30Pct >= 0 AND anchorTickIsBuy == 1 AND (mcapFromPeakPct <= 30 OR launchMinVsFloorPct < 0) AND (lifetimeBuyVolumeBnb <= 12 OR launchMinVsFloorPct < 0) AND (sinceLastFamousBigBuySec > 60 OR sinceLastFamousBigBuySec IS NULL) AND (quietSpanMs >= 120000 OR actTotalBnb300s >= 0.5) AND (tokenAgeSec <= 1200 OR quietSpanMs < 300000 OR maxBlockBuyCircPct < 20) AND (tradesRouterPct < 90 OR chg10Pct >= 3 OR chg30Pct >= 3) AND freshWalletHoldPct < 80 AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15)) AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL) AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL) AND (famousFollowSlotMaxWallets <= 8 OR launchMinVsFloorPct < -10) AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL) AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)
```

### A.7 `market_maker_rhythm_pit`（active=true）

```text
tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyAmountSharePct < 25 AND tradedBlkCount >= 7 AND minMaxBlockSpan >= 7 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 212 AND currentVsLaunchPct <= 600 AND marketBnbPerWallet10m >= 0.26 AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100 OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.72)) AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)
```

### A.8 `market_maker_low_pit`（active=false）

```text
tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyAmountSharePct < 25 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 100 AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100) AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)
```

### A.9 `mm_early_organic_momentum`（active=true）

```text
tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND gmgnRouterBuySharePct <= 60 AND riseSpeed >= 450
```

### A.10 `high_momentum_cool_turnover`（active=true）

```text
tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND chg30Pct >= 175 AND relTrades180s <= 70 AND buyCount <= 42
```

### A.11 `mm_early_organic_absorption`（active=false）

```text
tokenAgeSec >= 3 AND secSinceOrganicShape >= 20 AND secSinceOrganicShape <= 30 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0
```

### A.12 `market_maker_regular_pit`（active=true）

```text
tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8
```

### A.13 `mm_early_sellpoint_block`（active=false）

```text
tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0
```

### A.14 `mm_early_sellpoint_famous`（active=false）

```text
tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND recentFamousSellBnb <= 0.795
```

### A.15 `mm_early_sellpoint_peakcap`（active=false）

```text
tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50
```

### A.16 `mm_early_sellpoint_effective_buy`（active=false）

```text
tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND curBlockBuyBnb >= 0.05
```

### A.17 `mm_early_absorption_rebound`（active=false）

```text
tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50 AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 AND curBlockBuyBnb >= 0.2 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5
```

### A.18 `mm_early_sellpoint`（active=true）

```text
tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5 AND curBlockChgPct <= -8.5 AND curBlockTotalBnb >= 0.47 AND curBlockSellSharePct >= 51.8 AND curBlockSellSharePct <= 99 AND curBlockSellBundleDump == 0 AND peakMcapBnb <= 50
```

### A.19 `mm_early_confirm`（active=true）

```text
tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 5
```

### A.20 `late_pit_shakeout_reclaim`（active=false）

```text
tokenAgeSec >= 90 AND tokenAgeSec < 420 AND sinceFirstTradeSec >= 120 AND lifetimeTradeVolumeBnb >= 8 AND sinceLaunchTrades >= 80 AND actTotalBnb >= 1.4 AND actTotalBnb60s >= 4 AND blockGapLe1Pct64 >= 60 AND bundle2WalletBnbShareWin32Pct >= 60 AND firstBlockBuySupplyPct < 25 AND tradedBlkWin60s >= 16 AND minMaxBlockSpan >= 8 AND athVsLaunchPct <= 500 AND currentVsLaunchPct <= 300 AND dipActive == 1 AND dipTriggerDropPct >= -15 AND dipTriggerDropPct <= -12 AND dipReboundPct >= 5
```

### A.21 `market_maker_late_pit`（active=true）

```text
tokenAgeSec >= 120 AND tokenAgeSec < 450 AND lifetimeTradeVolumeBnb >= 4.8 AND actTotalBnb >= 2.5 AND actTotalBnb30s >= 2.5 AND actTotalBnb60s >= 4 AND actTradesPerSec >= 2.5 AND actTradesPerSec30s >= 1.5 AND blockGapLe1Pct16 >= 80 AND blockGapLe1Pct64 >= 60 AND bundle2WalletBnbShareWin32Pct >= 60 AND firstBlockBuySupplyPct < 25 AND tradedBlkWin60s >= 16 AND minMaxBlockSpan >= 8 AND priceVsMean180Pct >= 10 AND chg30Pct >= 10 AND athVsLaunchPct <= 300 AND currentVsLaunchPct <= 300
```

### A.22 `unfired_low_activity`（active=false）

```text
(actTotalBnb30s < 0.49 OR actTraders < 2) AND (burstStallMs < 30000 OR burstStallMs IS NULL OR burstWaveSec > 30 OR burstWaveSec IS NULL OR burstWaveBuyBnb < 0.29 OR burstWaveBuyBnb IS NULL OR burstWaveBuyN < 3 OR burstWaveBuyN IS NULL OR burstWaveSellBnb >= 0.049 OR burstWaveSellBnb IS NULL) AND athVsLaunchPct < 80 AND tradeCount <= 35
```

### A.23 `quiet_hold_low_turnover`（active=true）

```text
tokenAgeSec >= 300 AND minMcap180s >= 10 AND actTotalBnb60s <= 1
```

### A.24 `high_hold_retail`（active=false）

```text
tokenAgeSec >= 180 AND minMcap180s >= 10 AND relTrades180s >= 6 AND marketCap <= 25 AND holdersExDust >= 15 AND (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1) AND firstBlockBuySupplyPct < 29 AND (maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL) AND actTotalBnb30s <= 4.5 AND anchorTickIsBuy == 1 AND chg5Pct >= 0 AND (fallLegSec < 15 OR fallLegSec IS NULL) AND riseLegAmplPct >= 7
```

### A.25 `epr_absorption`（active=true）

```text
tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 70 AND curBlockSellBundleDump == 0
```

### A.26 `early_pullback_hold_refined`（active=true）

```text
tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND buyTickBnb >= 0.1 AND anchorTickIsBuy == 1
```

### A.27 `early_sell_absorption_rebound`（active=false）

```text
tokenAgeSec >= 4 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.5 AND firstBlockBuySupplyPct < 25 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 300 AND tradedBlkCount >= 5 AND tradedBlkCount <= 70 AND prevBlockSellSharePct >= 60 AND prevBlockChgPct <= -5 AND sellStreakBlocks >= 1 AND curBlockTotalBnb >= 0.3 AND curBlockSellSharePct <= 50 AND curBlockChgPct >= 5
```

### A.28 `normal`（active=true）

`null`（兜底，无判据）

## 附录 B：pointType `_refsOf` 引用键与 snapshot 键序（Node 实测）

> 标记 `†` = 不在 FA 490 键集内（引号内字符串 token 或类型 id；`_refsOf` 正则产物）。snapshot 仅在因子表存在同名键时写入，键序即本表顺序。

| id | refs 数 | refs（按首次出现序） |
|---|---|---|
| `downtrend_recovery_reentry` | 27 | boughtByPointType, `market_maker_rhythm_pit`†, `mm_early_organic_momentum`†, `high_momentum_cool_turnover`†, `market_maker_regular_pit`†, `mm_early_confirm`†, `mm_early_sellpoint_block`†, `market_maker_late_pit`†, `mm_early_sellpoint_famous`†, `mm_early_sellpoint_peakcap`†, `mm_early_sellpoint_effective_buy`†, `mm_early_absorption_rebound`†, `mm_early_sellpoint`†, `mm_early_organic_absorption`†, lastExitKind, `downtrend`†, riseLegSec, chg5Pct, chg10Pct, chg30Pct, surgeStartSec, riseLegAmplPct, riseConcentrationPct, tradedBlkConcPct, tradedBlkChg5Pct, secSinceLastExit, currentVsLaunchPct |
| `stall_recovery_reentry` | 29 | boughtByPointType, `market_maker_rhythm_pit`†, `mm_early_organic_momentum`†, `high_momentum_cool_turnover`†, `market_maker_regular_pit`†, `mm_early_confirm`†, `mm_early_sellpoint_block`†, `market_maker_late_pit`†, `mm_early_sellpoint_famous`†, `mm_early_sellpoint_peakcap`†, `mm_early_sellpoint_effective_buy`†, `mm_early_absorption_rebound`†, `mm_early_sellpoint`†, `mm_early_organic_absorption`†, lastExitKind, `stall`†, lastExitWeakZhuang, anchorTickIsBuy, anchor15sMaxBuyBnb, riseLegSec, chg5Pct, chg10Pct, chg30Pct, surgeStartSec, riseLegAmplPct, riseConcentrationPct, tradedBlkConcPct, tradedBlkChg5Pct, secSinceLastExit |
| `famous_holder_cold_pit` | 21 | tokenAgeSec, buyVolumeBnb, currentVsLaunchPct, earlyReturn, athVsLaunchPct, mcapFromPeakPct, bigBuyersCount, bigBuyersHeldDust, famousCopyWalletCircPct, famousParticipantWallets, actTotalBnb15s, actTotalBnb30s, actTotalBnb60s, actTotalBnb90s, actTotalBnb60Ex15Buy, actTotalBnb90Ex60Buy, famousFollowSlotMaxWallets, notoriousWalletCircPct, maxTickGapSec, anchorTickIsBuy, anchor15sMaxBuyBnb |
| `strongbacker_solo_dance` | 18 | quietSpanMs, quietSurgeBuyBnb, quietSurgeSec, quietExitVsLaunchPct, currentVsLaunchPct, quietExitBigBuyers, quietExitLatchHoldPct, quietExitEndWithSell, actTotalBnb60Ex15, quietExitOthersBuyBnb, quietSurgeSellBnb, actTotalBnb, tokenAgeSec, launchBundleClusterSize, launchSellBundleClusterSize, launchBuyBundleWaves, launchBuyBundleDominancePct, cheatCrewBuyBnb |
| `suspected_weak_zhuang` | 27 | tokenAgeSec, currentVsLaunchPct, priceMa60SlopePct, actTotalBnb30s, athVsFloorPct, actTotalBnb, chg10Pct, chg30Pct, anchorTickIsBuy, mcapFromPeakPct, launchMinVsFloorPct, lifetimeBuyVolumeBnb, sinceLastFamousBigBuySec, quietSpanMs, actTotalBnb300s, maxBlockBuyCircPct, tradesRouterPct, freshWalletHoldPct, riseLegSec, chg5Pct, surgeStartSec, tradedBlkConcPct, tradedBlkChg5Pct, famousFollowSlotMaxWallets, gmgnRouterBuySharePct, riseConcentrationPct, launchPullbackN |
| `smart_money_trend_climb` | 27 | tokenAgeSec, currentVsLaunchPct, priceMa60SlopePct, actTotalBnb30s, athVsFloorPct, actTotalBnb, chg10Pct, chg30Pct, anchorTickIsBuy, mcapFromPeakPct, launchMinVsFloorPct, lifetimeBuyVolumeBnb, sinceLastFamousBigBuySec, quietSpanMs, actTotalBnb300s, maxBlockBuyCircPct, tradesRouterPct, freshWalletHoldPct, riseLegSec, chg5Pct, surgeStartSec, tradedBlkConcPct, tradedBlkChg5Pct, famousFollowSlotMaxWallets, gmgnRouterBuySharePct, riseConcentrationPct, smartLifetimeBuyN |
| `steady_trend_climb` | 26 | tokenAgeSec, currentVsLaunchPct, priceMa60SlopePct, actTotalBnb30s, athVsFloorPct, actTotalBnb, chg10Pct, chg30Pct, anchorTickIsBuy, mcapFromPeakPct, launchMinVsFloorPct, lifetimeBuyVolumeBnb, sinceLastFamousBigBuySec, quietSpanMs, actTotalBnb300s, maxBlockBuyCircPct, tradesRouterPct, freshWalletHoldPct, riseLegSec, chg5Pct, surgeStartSec, tradedBlkConcPct, tradedBlkChg5Pct, famousFollowSlotMaxWallets, gmgnRouterBuySharePct, riseConcentrationPct |
| `market_maker_rhythm_pit` | 22 | tokenAgeSec, actTotalBnb, currentVsLaunchPct, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundleBlockDensityPct, firstBlockBuyAmountSharePct, tradedBlkCount, minMaxBlockSpan, bundle2WalletBnbSharePct, launchBundleClusterSharePct, marketBnbPerWallet10m, sinceLaunchTrades, famousBuySharePct, famousHoldSharePct, famousLifetimeBuyN, blockLiquidityMedBnb, blockLiquidityCv, top1HolderSupplyPct, top2HolderCircPct, devSelfBuySupplyPct, devHoldSupplyPct |
| `market_maker_low_pit` | 19 | tokenAgeSec, actTotalBnb, currentVsLaunchPct, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundleBlockDensityPct, firstBlockBuyAmountSharePct, tradedBlkCount, minMaxBlockSpan, bundle2WalletBnbSharePct, launchBundleClusterSharePct, sinceLaunchTrades, famousBuySharePct, famousHoldSharePct, famousLifetimeBuyN, top1HolderSupplyPct, top2HolderCircPct, devSelfBuySupplyPct, devHoldSupplyPct |
| `mm_early_organic_momentum` | 12 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, gmgnRouterBuySharePct, riseSpeed |
| `high_momentum_cool_turnover` | 13 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, chg30Pct, relTrades180s, buyCount |
| `mm_early_organic_absorption` | 6 | tokenAgeSec, secSinceOrganicShape, sellStreakBlocks, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump |
| `market_maker_regular_pit` | 10 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan |
| `mm_early_sellpoint_block` | 14 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump |
| `mm_early_sellpoint_famous` | 15 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump, recentFamousSellBnb |
| `mm_early_sellpoint_peakcap` | 15 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump, peakMcapBnb |
| `mm_early_sellpoint_effective_buy` | 15 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump, curBlockBuyBnb |
| `mm_early_absorption_rebound` | 18 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, curBlockSellBundleDump, peakMcapBnb, prevBlockSellSharePct, prevBlockChgPct, sellStreakBlocks, curBlockBuyBnb, curBlockSellSharePct, curBlockChgPct |
| `mm_early_sellpoint` | 15 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump, peakMcapBnb |
| `mm_early_confirm` | 10 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan |
| `late_pit_shakeout_reclaim` | 16 | tokenAgeSec, sinceFirstTradeSec, lifetimeTradeVolumeBnb, sinceLaunchTrades, actTotalBnb, actTotalBnb60s, blockGapLe1Pct64, bundle2WalletBnbShareWin32Pct, firstBlockBuySupplyPct, tradedBlkWin60s, minMaxBlockSpan, athVsLaunchPct, currentVsLaunchPct, dipActive, dipTriggerDropPct, dipReboundPct |
| `market_maker_late_pit` | 17 | tokenAgeSec, lifetimeTradeVolumeBnb, actTotalBnb, actTotalBnb30s, actTotalBnb60s, actTradesPerSec, actTradesPerSec30s, blockGapLe1Pct16, blockGapLe1Pct64, bundle2WalletBnbShareWin32Pct, firstBlockBuySupplyPct, tradedBlkWin60s, minMaxBlockSpan, priceVsMean180Pct, chg30Pct, athVsLaunchPct, currentVsLaunchPct |
| `unfired_low_activity` | 9 | actTotalBnb30s, actTraders, burstStallMs, burstWaveSec, burstWaveBuyBnb, burstWaveBuyN, burstWaveSellBnb, athVsLaunchPct, tradeCount |
| `quiet_hold_low_turnover` | 3 | tokenAgeSec, minMcap180s, actTotalBnb60s |
| `high_hold_retail` | 16 | tokenAgeSec, minMcap180s, relTrades180s, marketCap, holdersExDust, famousLifetimeBuyN, smartLifetimeBuyN, firstBlockBuySupplyPct, maxBlockBuyWallets, maxBlockBuyCircPct, postSweepMedBlockBuyBnb, actTotalBnb30s, anchorTickIsBuy, chg5Pct, fallLegSec, riseLegAmplPct |
| `epr_absorption` | 12 | tokenAgeSec, athVsFloorPct, maxDrawdownFromPeakPct, mcapFromPeakPct, postPeakLowAgeSec, reboundFromPostPeakLowPct, upLegNetBnb, waveBuyerStillLongPct, sellStreakBlocks, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump |
| `early_pullback_hold_refined` | 10 | tokenAgeSec, athVsFloorPct, maxDrawdownFromPeakPct, mcapFromPeakPct, postPeakLowAgeSec, reboundFromPostPeakLowPct, upLegNetBnb, waveBuyerStillLongPct, buyTickBnb, anchorTickIsBuy |
| `early_sell_absorption_rebound` | 12 | tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, firstBlockBuySupplyPct, currentVsLaunchPct, tradedBlkCount, prevBlockSellSharePct, prevBlockChgPct, sellStreakBlocks, curBlockTotalBnb, curBlockSellSharePct, curBlockChgPct |
| `normal` | 0 | — |

## 附录 C：7 条 sellPointType 条件全文 / note / policy（SPT8）

### C `market_maker_loss`（active=true）

- policy：`{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}`
- note：`买入点位类型=做市币（强势做市币 / 普通做市币 / 早买待确认）∧ 亏损比例 ≥25%——大户在场门（famous/聪明钱/机器）不拦（亏过 25% 大概率做市者已跑）`
- condition：
```text
(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption') AND profitPercent <= -25
```
- `_refsOf`（首次出现序，†=非 FA 键）：boughtByPointType, `market_maker_rhythm_pit`†, `mm_early_organic_momentum`†, `high_momentum_cool_turnover`†, `market_maker_regular_pit`†, `mm_early_confirm`†, `mm_early_sellpoint_block`†, `market_maker_late_pit`†, `mm_early_sellpoint_famous`†, `mm_early_sellpoint_peakcap`†, `mm_early_sellpoint_effective_buy`†, `mm_early_absorption_rebound`†, `mm_early_sellpoint`†, `mm_early_organic_absorption`†, profitPercent

### C `mega_cap`（active=true）

- policy：`{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}`
- note：`≥ 40 BNB ≈ $29.8K`
- condition：
```text
(boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption') AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180
```
- `_refsOf`（首次出现序，†=非 FA 键）：boughtByPointType, `market_maker_rhythm_pit`†, `mm_early_organic_momentum`†, `high_momentum_cool_turnover`†, `market_maker_regular_pit`†, `mm_early_confirm`†, `mm_early_sellpoint_block`†, `market_maker_late_pit`†, `mm_early_sellpoint_famous`†, `mm_early_sellpoint_peakcap`†, `mm_early_sellpoint_effective_buy`†, `mm_early_absorption_rebound`†, `mm_early_sellpoint`†, `mm_early_organic_absorption`†, marketCap, tokenAgeAtMcap40Sec

### C `ultra_cap`（active=true）

- policy：`{}`
- note：`27 ~ 40 BNB ≈ $20.1K ~ $29.8K`
- condition：
```text
marketCap >= 27
```
- `_refsOf`（首次出现序，†=非 FA 键）：marketCap

### C `high_cap`（active=true）

- policy：`{}`
- note：`13.4 ~ 27 BNB ≈ $10K ~ $20.1K`
- condition：
```text
marketCap >= 13.4
```
- `_refsOf`（首次出现序，†=非 FA 键）：marketCap

### C `mid_cap`（active=true）

- policy：`{"smartHold":"skip","machineHold":"skip"}`
- note：`8.1 ~ 13.4 BNB ≈ $6K ~ $10K`
- condition：
```text
marketCap >= 8.1
```
- `_refsOf`（首次出现序，†=非 FA 键）：marketCap

### C `low_cap`（active=true）

- policy：`{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}`
- note：`6 ~ 8.1 BNB ≈ $4.5K ~ $6K`
- condition：
```text
marketCap >= 6
```
- `_refsOf`（首次出现序，†=非 FA 键）：marketCap

### C `normal`（active=true）

- policy：`{"famousHold":"skip","smartHold":"skip","machineHold":"skip"}`
- note：`< 6 BNB ≈ $4.5K 以下（或市值不可得）`
- condition：`null`（兜底）
- `_refsOf`（首次出现序，†=非 FA 键）：—
