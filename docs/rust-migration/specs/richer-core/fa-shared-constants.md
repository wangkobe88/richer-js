# M1：FA 共享常量叶子规格（richer-core）

- 任务：rm-js-archaeologist（M1 core 共享叶子，配套 `crate-dependency-adjudication.md` §2/§3/§4.1）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：**richer-core**（`fa-shared-constants` 族；零 DB、零网络、无内部依赖，仅可依赖 richer-core 既有 `jsnum`/types）
- 对应裁定：`docs/rust-migration/design/crate-dependency-adjudication.md` §2 #3/#4/#6/#8/#12/#13/#14/#15/#16、§3.2/§3.3、§4.1
- 对应 `test-matrix.json`：见各节「测试锚」；多数条目当前为 `pending-triage` / `suggestedCrate=richer-analysis`，按裁定应同步为 `richer-core`（详见 §13）
- QA 预审：`docs/rust-migration/gates/qa-m1-spec-review-core-leaves.md` §3 —— **PASS**（非阻塞勘误已全部清理：基线 F5 红注记 / Math.round 措辞 / fixture header 类型 / holder 用例归属 / sellPointTypes 7 项 / holder falsy / 行号主锚）；已与已录制 `rust/fixtures/core/fa-shared-constants.json`（**19 例**）逐例对齐（见 §12）
- 范围纪律：只读分析，不改 JS；常量/字符串**逐字**对拍；标 `OPEN-QUESTION` 的由 Lead/用户裁定，不得擅自“优化”。

---

## 1. 范围与文件清单

| # | JS 源文件（行数） | 本 spec 覆盖导出 | 目标 core 模块 | 里程碑 / 归属 | 主要下游消费者 |
|---|---|---|---|---|---|
| 1 | `src/trading-engine/pre-check/aggregator-routers.js`（36） | `AGGREGATOR_ROUTER_ADDRS`、`GMGN_ROUTER_ADDR` | `routers.rs` | M1 / richer-core | FA（L2601、L3891、L6584）、`cheat-snapshot.js`、`EarlyParticipantCheckService.js`、脚本 |
| 2 | `src/market-analysis/market-maker-types.js`（72） | `MARKET_MAKER_BUY_TYPES`、`MARKET_MAKER_BUY_TYPE_SET`、`isMarketMakerBuyType`、`marketMakerBuyTypeCondition`、`notMarketMakerBuyTypeCondition` | `market_maker_types.rs` | M1 / richer-core | `point-type-router.js`、`sell-point-type-router.js`、`mm-shape-monitor.js`、`sell-gate-layer.js`、`stall-sell-leg.js`、`factor-sell-filter.js`、`AbstractTradingEngine.js`、策略包条件、脚本 |
| 3 | `src/market-analysis/act-stage.js`（45） | `ACT_STAGE_HOT_MIN_ATH_VS_PCT`、`isColdStage` | `act_stage.rs` | M1 / richer-core | `point-type-router.js`、`CheatCheckService.js`、`cheat-grade.js`、`stall-restart.js`（经 require 图入 FA 依赖闭包，FA 不直接调用） |
| 4 | `src/market-analysis/cheat-grade.js`（752） | **仅** `CHEAT_LEVEL_SCORES`（其余导出留 M3/richer-analysis） | `cheat_level_scores.rs` | 常量 M1 / richer-core；`gradeObservation` 等 M3 | FA（L86、L11912 仅 `.grade`）、`cheat-shadow-judge` 注释、M3 `cheat-grade` |
| 5 | `src/market-analysis/sell-point-type-router.js`（557） | 常量部分：`SELL_CAP_LINES`、`SELL_CAP_USD_PER_BNB`、`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`、`sellCapUsdNote`、`SELL_POLICY_VALUE_DOMAIN`、`STALL_QUIET_HOLD_MODES`、`STALL_QUIET_HOLD_DEFAULTS`、`ACTIVITY_HOLD_DEFAULTS`（路由器主体归 richer-strategy） | `sell_cap_lines.rs`（+ `sell_policy_domain.rs` / `sell_debounce` 同族常量） | 常量 M1 / richer-core；router M1-T2/M3 / richer-strategy | FA（L95-96 仅 `SELL_CAP_LINES.megaCapBnb`）、`StrategyEngine.js`（T2）、`sell-gate-layer.js`（M3）、web routes/脚本 |
| 6 | `src/trading-engine/core/sell-gate-layer.js`（仅常量部分） | `SELL_PASS_GATE_IDS`（确认来源**不在** `sell-point-type-router.js`，而在 `sell-gate-layer.js` L147） | `sell_gate_ids.rs` | M1 / richer-core（裁定 §3.2 明确要求下沉） | `StrategyEngine.js` L204-206（`passGate` 校验）、`sell-gate-layer.js`（M3） |
| 7 | `src/market-analysis/entry-small-sell-bundle-exit.js`（76） | 全部导出：`ENTRY_SMALL_SELL_BUNDLE`、`ENTRY_SMALL_SELL_BUNDLE_LOOSE05`、`ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION`、`ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG`、`isEntrySmallSellBundleExitCondition` | `entry_small_sell_bundle.rs` | M1 / richer-core | FA（L100-103、L8832+、L8983+）、`sell-gate-layer.js`、`scripts/deploy-trading-strategy.cjs`、`scripts/deploy-entry-small-sell-bundle-pack.cjs` |
| 8 | `src/trading-engine/core/burst-cooldown-exit.js`（202，仅常量部分） | `BURST_COOLDOWN_DEFAULTS`、`BURST_CREW_LOOKBACK_MS`、`BURST_CREW_WIN_MS`、`BURST_CREW_END_GRACE_MS`、`BURST_CREW_RING_MAX`（函数见 `fa-pure-monitors.md`） | `burst_cooldown_exit.rs`（同模块） | M1 / richer-core | FA（L88）、`FourMemeWssTradingEngine.js`、`BacktestEngine.js` |
| 9 | `src/market-analysis/holder-concentration-factor.js`（120） | 全部导出（常量与 `judgeHolderConcentration`）——**实现规格归属后续 richer-fa T4h**，本节仅列精确值/引用面 | richer-fa `holder_concentration.rs` | M1 / **richer-fa（T4h）**，本 spec 仅引用登记 | FA L11980 lazy require（`bpHolderConcentration`）、`_test_holder_concentration_factor.cjs` |

> 本 spec 不包含任何 pointType 判据正文、门臂新增或因子新逻辑；只锁定**共享常量/字符串生成器/纯判定**。`pointtype-arm-matrix.json` 中直接对应项：`sellCapLines`、`stallQuietHoldDefaults`、`activityHoldDefaults`、`marketMakerBuyTypes`、`sellPolicyValueDomain`、`sellPointTypes`（7 项，常量值/生成文本来源）、factorKeys `bpHolderConcentration`/`secSinceEntrySmallSellBundle`/`entrySmallSellBundleWallets`。

---

## 2. 通用契约

1. **零 DB、零网络、零系统时钟**：本 spec 全部导出为常量或纯函数；不含 `Date.now`/`Math.random`。
2. **冻结/可变语义**（JS 事实，Rust 侧对应不可变 `static`/`const`）：
   - `Object.freeze`：`MARKET_MAKER_BUY_TYPES`、`ENTRY_SMALL_SELL_BUNDLE`、`ENTRY_SMALL_SELL_BUNDLE_LOOSE05`、`ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG`、`BURST_COOLDOWN_DEFAULTS`、`SELL_CAP_LINES`、`STALL_QUIET_HOLD_MODES`、`STALL_QUIET_HOLD_DEFAULTS`、`ACTIVITY_HOLD_DEFAULTS`、`MM_SHAPE_*`（见 monitors；不在本文件）等。
   - **未冻结**（JS 运行时可被改，但生产代码不改；fixture 只锁值）：`AGGREGATOR_ROUTER_ADDRS`（`Set`）、`MARKET_MAKER_BUY_TYPE_SET`（`Set`）、`SELL_POLICY_VALUE_DOMAIN`（对象及其值数组）、`CHEAT_LEVEL_SCORES`（对象）。
3. **缺失 ≠ null**：见各函数边界；常量对象无缺失键语义。
4. **JS 数值/字符串格式化**：`sellCapUsdNote` 涉及 `Math.round` + `${number}` 模板（JS `Number::toString` 最短往返表示，整数不带 `.0`）。统一由 `richer-core::jsnum` 提供 `js_round`/`js_tostring_number`/`js_to_fixed` 等 helper（见 `js-numeric.md` 及 core-pure-modules §3.2 Q4）。
5. **地址大小写语义**（routers）：常量集合内**全部小写**；JS `Set` 本身**不做** lower-case 归一化——所有生产调用点在 `.has()`/`===` 前显式 `String(x).toLowerCase()`。Rust 侧保留「常量全小写 + 调用方/搜索 helper 先 ASCII lowercase」的口径，不得改成 insensitive hash 而在 fixture 中丢掉 raw `.has` 对照用例。
6. **比较运算符精确性**：阈值比较一律按 JS 原式（`<` / `<=` / `>` / `>=` 严格按源码，不得合并/改写）；数值均 IEEE-754 f64。

---

## 3. `aggregator-routers.js` → `richer-core::routers`

### 3.1 源与导出（L20-36）

```js
const AGGREGATOR_ROUTER_ADDRS = new Set([
  '0x1de460f363af910f51726def188f9004276bf4bc', // GMGN swap 路由（BSC）
  '0x9689992f5b5c09447f15906d8d11214944488341', // 2026-11-05 补录：聚合路由（94+ 票）
  '0x3508dca95a64c9378cb07ef6f40553a50905372a', // 同批补录
  '0xd36b6d646ac6e23672e9eedec558164c7f2d6deb', // 同批补录
  '0x9e698d361bb2375bd335dad156accbbad45bf364', // 同批补录
  '0x01a21c857a3219991fba2b1a2824b1b758966b54', // 同批补录
  '0x296b00198dc7ec3410e12da814d9267bb8df506a', // 同批补录
  '0x90497450f2a706f1951b5bdda52b4e5d16f34c06', // 同批补录
  '0x168303a96a767e2a6b2e00cb862eb95e416f72fa', // 同批补录
]);
const GMGN_ROUTER_ADDR = '0x1de460f363af910f51726def188f9004276bf4bc';
module.exports = { AGGREGATOR_ROUTER_ADDRS, GMGN_ROUTER_ADDR };
```

- **精确值**（Node require 实测）：Set size=9；`[...AGGREGATOR_ROUTER_ADDRS]` 顺序逐字为上列 9 项；`GMGN_ROUTER_ADDR === '0x1de460f363af910f51726def188f9004276bf4bc'`；`AGGREGATOR_ROUTER_ADDRS.has(GMGN_ROUTER_ADDR) === true`。
- 全部条目 42 字符（`0x` + 40 hex）且全小写；`0x1de460…`（GMGN）在首项。

### 3.2 行为与边界

- `AGGREGATOR_ROUTER_ADDRS` 是 `Set<string>`：只支持精确字符串 membership；`has('0x1DE460…')`（含大写）→ **false**；数字/对象/null/undefined → false；不抛错。
- 生产消费者的归一化契约（逐处核对）：
  - FA L2601：`AGGREGATOR_ROUTER_ADDRS.has(String(tick.trader_address).toLowerCase())`（仅 `isBuy && tick.trader_address` 时；计入 `totalRouterBuyBnb`；同点 L2606 `String(tick.trader_address).toLowerCase() === GMGN_ROUTER_ADDR` → `gmgnRouterBuyBnb`）；
  - FA L3891：`wallet` 段 `_walletRoutedBuyBnb` 写点同款 lower-case；
  - FA L6584 `_trackEqualBundleBuy`：`const w = String(walletAddr).toLowerCase(); if (AGGREGATOR_ROUTER_ADDRS.has(w)) return;`（等额捆绑簇剔路由）；
  - `cheat-snapshot.js` L286-287 `isRouterTrader`：`String(row.trader_address).toLowerCase()`；L2335 `isRouterWallet`：`String(wallet).toLowerCase()`；
  - `EarlyParticipantCheckService.js` L866：`const trader = String(t.trader_address || '').toLowerCase(); if (AGGREGATOR_ROUTER_ADDRS.has(trader)) …`；
  - `cheat-snapshot.js` L451 等注释以 9 址全集算 `routerEntryBuyPct`。
- **错误**：模块加载不抛错；lookup 对任意非字符串/空串返回 false（JS Set 语义）。
- **fail 方向**：缺 `trader_address`（null/undefined/''）时生产调用点先短路 `&& tick.trader_address` 或不入 `.has` → 不认定为 router（不是 fail-closed 门，只是分类不命中）。

### 3.3 Rust API 建议（`richer-core/src/routers.rs`）

```rust
pub const AGGREGATOR_ROUTER_ADDRS: [&str; 9] = [ /* 按上列顺序 9 项小写 */ ];
pub const GMGN_ROUTER_ADDR: &str = "0x1de460f363af910f51726def188f9004276bf4bc";

/// 原始 JS Set.has 语义：入参必须已小写；不做大小写转换。
pub fn has_aggregator_router_raw(addr: &str) -> bool;
/// 消费者口径：ASCII lowercase 后查表（等价 String(x).toLowerCase()）。
pub fn is_aggregator_router_addr(raw: &str) -> bool;
pub fn is_gmgn_router_addr(raw: &str) -> bool; // ASCII lowercase == GMGN_ROUTER_ADDR
```

- 若仅需集合 membership，可用 `phf`/`OnceLock<HashSet>` 或线性 9 项查找；**顺序数组保留可见**以锁定清单。
- `is_aggregator_router_addr` 只做 `to_ascii_lowercase()`（地址域 ASCII；`String(x).toLowerCase()` 对非 ASCII 的 Unicode lower 行为在地址域不可达，若 fixture 含非 ASCII 输入按 JS 录制值另注）。

### 3.4 测试锚与 fixture 清单

- 测试锚：`test/_test_gmgn_router_share.cjs`（A1-A4、B3 `GMGN_ROUTER_ADDR` 在集内、B 探针）；`test/_test_fa_early_trades_factors.cjs`（tradesRouterPct A2/A4/E2 源码锁）；`test/_test_gmgn_user_pct_factor.cjs`（`gmgnUserPct` 写点）；`test/_test_fa_deferred_wallet_feeding.cjs`（GMGN 常量）；`test/_test_cheat_detection_lib.cjs`（router 伪钱包剔）。
- fixture（`rust/fixtures/core/fa-shared-constants.json`）：
  1. `routers_constants_exact`：`op:"AGGREGATOR_ROUTER_ADDRS"`/`GMGN_ROUTER_ADDR` → 9 项数组（按序）+ size=9 + GMGN 值 + 每项全小写断言（jsOnly 断言可由 fixture 额外 `"allLower":true` 表达）。
  2. `routers_lookup_case_contract`：raw `.has` 对小写 GMGN → true；对 `GMGN_ROUTER_ADDR.toUpperCase()`（`0X...`）→ false；对 `'0x1DE460...'` 混合大小写 → false；对非字符串/null/空串 → false；消费者 lower-case 后再查对混合大小写 → true（`op:"isAggregatorRouterAddr"`）。
  3. `routers_gmgn_member`：`AGGREGATOR_ROUTER_ADDRS.has(GMGN_ROUTER_ADDR) === true`。

---

## 4. `market-maker-types.js` → `richer-core::market_maker_types`

### 4.1 精确常量（L30-49）

`MARKET_MAKER_BUY_TYPES`（`Object.freeze` 数组，顺序=策略条件与单测逐字对锁，**13 项**）：

```json
[
  "market_maker_rhythm_pit",
  "mm_early_organic_momentum",
  "high_momentum_cool_turnover",
  "market_maker_regular_pit",
  "mm_early_confirm",
  "mm_early_sellpoint_block",
  "market_maker_late_pit",
  "mm_early_sellpoint_famous",
  "mm_early_sellpoint_peakcap",
  "mm_early_sellpoint_effective_buy",
  "mm_early_absorption_rebound",
  "mm_early_sellpoint",
  "mm_early_organic_absorption"
]
```

- `MARKET_MAKER_BUY_TYPE_SET = new Set(MARKET_MAKER_BUY_TYPES)`（未冻结；与数组元素完全一致）。
- 版本背景：T440 2026-12-21 重列（前 6 类在役 + 后续 Round0d/e/f/g/P-20261223 追加到 13）；`market_maker_low_pit`、`late_pit_shakeout_reclaim` 已移出本清单（但前者仍在 `MM_SHAPE_EXEMPT_BUY_TYPES`，见 monitors spec §5；属 JS 现状，勿跨表合并）。

### 4.2 函数契约

#### `isMarketMakerBuyType(pointTypeId) -> boolean`（L52-54）

- 实现：`MARKET_MAKER_BUY_TYPE_SET.has(pointTypeId)`。
- 严格相等查集：仅当入参为上述 13 个字符串之一 → true；`undefined`/`null`/`''`/其它字符串/数字/布尔/对象 → false；**不做** `String()` 强转。
- 不抛错。

#### `marketMakerBuyTypeCondition() -> string`（L57-59）

- 实现：`MARKET_MAKER_BUY_TYPES.map((t) => \`boughtByPointType == '${t}'\`).join(' OR ')`。
- 精确全文（Node 打印，单行，逗号/TEMPLATE 无多余空格）：

```text
boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'mm_early_sellpoint_block' OR boughtByPointType == 'market_maker_late_pit' OR boughtByPointType == 'mm_early_sellpoint_famous' OR boughtByPointType == 'mm_early_sellpoint_peakcap' OR boughtByPointType == 'mm_early_sellpoint_effective_buy' OR boughtByPointType == 'mm_early_absorption_rebound' OR boughtByPointType == 'mm_early_sellpoint' OR boughtByPointType == 'mm_early_organic_absorption'
```

- 语义：`boughtByPointType` 为 `null` 时每个 `==` 比较恒 false（OR 整体 false）；没有 `IS NULL` 臂；要放行 null 须另配臂（NOTE 在源码注释 L56）。
- 每次调用都重新生成新字符串（无缓存；纯函数）。

#### `notMarketMakerBuyTypeCondition() -> string`（L62-64）

- 实现：`MARKET_MAKER_BUY_TYPES.map((t) => \`boughtByPointType != '${t}'\`).join(' AND ')`。
- 精确全文：

```text
boughtByPointType != 'market_maker_rhythm_pit' AND boughtByPointType != 'mm_early_organic_momentum' AND boughtByPointType != 'high_momentum_cool_turnover' AND boughtByPointType != 'market_maker_regular_pit' AND boughtByPointType != 'mm_early_confirm' AND boughtByPointType != 'mm_early_sellpoint_block' AND boughtByPointType != 'market_maker_late_pit' AND boughtByPointType != 'mm_early_sellpoint_famous' AND boughtByPointType != 'mm_early_sellpoint_peakcap' AND boughtByPointType != 'mm_early_sellpoint_effective_buy' AND boughtByPointType != 'mm_early_absorption_rebound' AND boughtByPointType != 'mm_early_sellpoint' AND boughtByPointType != 'mm_early_organic_absorption'
```

- 语义：`boughtByPointType IS NULL` 时每个 `!=` 恒 false → `AND` 整体 false；要放行 null 须另配 `IS NULL` 臂（源码注释 L61）。

### 4.3 下游消费者（全量核对）

- 买侧：`point-type-router.js` L44-45 `const MM_BUY_TYPE_COND = marketMakerBuyTypeCondition();`（注册表 condition 生成）。
- 卖侧：`sell-point-type-router.js` L99 require；`market_maker_loss` 与 `mega_cap` 的 `condition: () =>` 模板（约 L168–195，以符号名为主锚）使用 `marketMakerBuyTypeCondition()`；`mm-shape-monitor.js` L32 用 `MARKET_MAKER_BUY_TYPES` 拼 `_MM_POSITIVE_TYPE_RE`。
- 卖门/过滤：`sell-gate-layer.js` L110 `isMarketMakerBuyType`；`factor-sell-filter.js` L101 `isMarketMakerBuyType`（`mmLossBrokenExempt`）；`stall-sell-leg.js` L24/L128/L133 用 `MARKET_MAKER_BUY_TYPES` 静态字面量识别做市卖腿 → `classifyExitKind` 归 `mm_exit`；`AbstractTradingEngine.js` L28/L3334/L3407/L3451 `isMarketMakerBuyType`。
- 策略包/脚本：`scripts/deploy-trading-strategy.cjs`、`scripts/extract-matrix.cjs` 等条件文本来源。
- 测试锚：`test/_test_mm_early_organic_absorption.cjs` D1/D3（13 项、新类型、条件包含、卖腿继承）、`test/_test_mm_early_sellpoint.cjs` E1（清单冻结、条件全文逐字）、`test/_test_mm_early_sellpoint_block.cjs` E1、`test/_test_t440_sell_split_legs.cjs` A3/A4（新清单、cond/notCond 全文）、`test/_test_entry_premise.cjs` L759-762（子集断言）、`test/_test_mm_breakdown_low_point.cjs` L32/L96。
- `pointtype-arm-matrix.json`：`marketMakerBuyTypes` 数组与之一致（13 项，见 §1）。

### 4.4 Rust API 建议（`richer-core/src/market_maker_types.rs`）

```rust
pub const MARKET_MAKER_BUY_TYPES: [&str; 13] = [ /* 上列顺序 */ ];
pub fn is_market_maker_buy_type(point_type_id: &str) -> bool;
pub fn is_market_maker_buy_type_value(v: &serde_json::Value) -> bool; // 非字符串→false；等价 Set.has
pub fn market_maker_buy_type_condition() -> String;
pub fn not_market_maker_buy_type_condition() -> String;
```

- `is_market_maker_buy_type` 接受 `&str`（Rust 侧无 `undefined`；调用方对缺失字段短路/传 None：`Option<&str>` → `None => false`）。
- 条件串可预生成 `OnceLock<String>`，但必须与上述逐字一致（建议 fixture 逐字节比对；并验证 `NOT` 串 13 个 `AND` 无尾随空格）。

### 4.5 fixture 清单（`fa-shared-constants.json`）

1. `mm_types_list_order_frozen`：13 项数组逐项 + `length=13` + `Object.isFrozen` 断言（jsOnly 标记 frozen；Rust 用 `const` 语义）。
2. `mm_condition_strings_exact`：`marketMakerBuyTypeCondition()` 与 `notMarketMakerBuyTypeCondition()` 全文（逐字符）。
3. `mm_is_type_truth_table`：13 个 id 各 true；`market_maker_low_pit`、`late_pit_shakeout_reclaim`、`normal`、`high_hold_retail`、`''`、`null`、`undefined`、`123`、`{}` 各 false；`'market_maker_rhythm_pit '` 尾空格 false。

---

## 5. `act-stage.js` → `richer-core::act_stage`

### 5.1 精确值（L32-45）

- `ACT_STAGE_HOT_MIN_ATH_VS_PCT = 80`（number；f64 80.0）。
- 模块导出：仅 `{ ACT_STAGE_HOT_MIN_ATH_VS_PCT, isColdStage }`。

### 5.2 `isColdStage(athVsLaunchPct) -> boolean`（L40-43）

```js
return typeof athVsLaunchPct === 'number' && Number.isFinite(athVsLaunchPct)
  && athVsLaunchPct < ACT_STAGE_HOT_MIN_ATH_VS_PCT;
```

- 判据：必须为有限 number 且**严格小于** 80 → true；其余 false。
- 边界/反例：
  - `79.999999` true；`80` **false**（恰线不算冷）；`80.01` false；`0` true；负数（`-1`、`-50`）true（只要有限数 < 80）；
  - `null` / `undefined` / 字符串（`'50'`、`''`）/ 布尔 / 对象 / 数组 → false（不抛、不强转）；
  - `NaN` → false（`Number.isFinite` 兜住）；`Infinity` → false；`-Infinity` → **false**（finite 为假，尽管 `-Infinity < 80` 为 true，但 `&&` 前项拦住）；
  - 空字符串/`false` 不 `Number()` 强转（`typeof` 门）。
- fail 方向：null/证据缺席 → **false = 照拦（放行方向 fail-closed）**；消费点用 `_stageCold = enabled && isColdStage(...)`，`enabled` 灰度键（`cheatCheck.gate.actStageColdExempt`）缺省 false 时零行为。
- 消费者（逐行核对）：
  - `point-type-router.js` L39/L1350：注册表条件文本内联 `athVsLaunchPct < ${ACT_STAGE_HOT_MIN_ATH_VS_PCT}`（同值 80，用于 unfired_low_activity 分类条件）；
  - `CheatCheckService.js` L90/L576/L710/L776：`isColdStage(_stageAth)`（AF1 reject_low 分流与 cheat gate 灰度）；
  - `cheat-grade.js` L316/L669：`ex.enableActStageCold === true && isColdStage(ex.stageAthVsLaunchPct)`（G23/E 通道阶段前提；E 不产 unhealthy）；
  - `stall-restart.js` L41/L58：`SR_ATH_MAX_PCT = ACT_STAGE_HOT_MIN_ATH_VS_PCT`；
  - `factor-pre-buy-check.js` 当前**不直接 require** `act-stage`（FP 侧同值逻辑按源码内存留，不在本 spec 范围；见裁定 §2 #6 注）。
- 测试锚：`test/_test_stall_restart.cjs` L24/L104 `SR_ATH_MAX_PCT === ACT_STAGE_HOT_MIN_ATH_VS_PCT`；`test/_test_cheat_grade.cjs` 中 E 通道/阶段前提用例（grep `isColdStage`/`enableActStageCold`）；`test/_test_stall_restart.cjs` 覆盖 SR ⑤ 线。
- Rust API 建议：

```rust
pub const ACT_STAGE_HOT_MIN_ATH_VS_PCT: f64 = 80.0;
/// JS: typeof x === 'number' && Number.isFinite(x) && x < 80
pub fn is_cold_stage(x: Option<f64>) -> bool; // None/NaN/±Inf → false
/// 对 serde_json::Value 入口（字符串/布尔/null 一律 false，不 parse）
pub fn is_cold_stage_value(v: &serde_json::Value) -> bool;
```

- fixture：`act_stage_constants_and_cold_stage_table`：常量 80；输入 `79.999999,80,80.01,0,-1,null,undefined,"50",false,$jsNumber NaN,$jsNumber Infinity,$jsNumber -Infinity` → true/false 同上；`$jsUndefined` 与缺键区分（值 false）。

---

## 6. `cheat-grade.js` 的 `CHEAT_LEVEL_SCORES` → `richer-core::cheat_level_scores`

### 6.1 精确常量（L327-336）

```js
const CHEAT_LEVEL_SCORES = {
  grade: { healthy: 0, unhealthy: 1, cheat: 2 },
  level: { none: 0, weak: 1, moderate: 2, strong: 3 }, // 四档现象/EXT 题
  sbw: { none: 0, burst: 1 },                          // 停滞突发二桶
  activity: { low: 0, mid: 1, high: 2, ultra: 3 },     // 活跃度档
  dominance: { low: 0, mid: 1, high: 2 },              // 捆绑主导度档
};
```

- Node 实测 JSON：`{"grade":{"healthy":0,"unhealthy":1,"cheat":2},"level":{"none":0,"weak":1,"moderate":2,"strong":3},"sbw":{"none":0,"burst":1},"activity":{"low":0,"mid":1,"high":2,"ultra":3},"dominance":{"low":0,"mid":1,"high":2}}`。
- **无 `abnormal` 键**（D3.77/CD419 随题退役；历史 `abnormal_behavior_ratio` 档位不进此表）。
- 对象**未冻结**；键序按上列（对象键序对 JSON 比较无关，但若 fixture 需要键集，逐键锁定）。
- 值域全部 number（整数 0..3）。
- 注意：失败/未知档位/`null` → 返回 `null` 的逻辑在 `scoreLevel(map, value)`（`cheat-grade.js` L339-342，**M3/richer-analysis 迁**，不在本常量模块）；本常量模块不提供查找函数（如提供纯查表 helper 可放 core 供双方引用，但 `scoreLevel` 对 `null`/unknown/`hasOwnProperty` 的精确语义随 M3 spec，避免本文件提前定义行为）。

### 6.2 下游消费者

- FA L86 `require('../market-analysis/cheat-grade')` 仅取 `CHEAT_LEVEL_SCORES`；L11912 `factors.cheatGrade = _cg ? _CHEAT_LEVEL_SCORES.grade[_cg.grade] ?? null : null;`（注意 `_cg.grade` 未知值/undefined 时 JS 属性访问返回 undefined，`?? null` 落 null；Rust 投影须逐字复刻：仅 `healthy|unhealthy|cheat` 三个键有值，其它 → None）。
- 其余 `cheat-grade.js` 导出（`gradeObservation`、`levelsFromObservation`、`CHEAT_GRADE_RULES_VERSION='G24'`、`CHEAT_RULESET_IDS`、`MAIN_IDS`、`strongbackerShapeHit`、`STRONGBACKER_RULE*`）**归 M3/richer-analysis**；该模块改为引用 core 同一 `CHEAT_LEVEL_SCORES`，不复制数值（裁定 §2 #4）。`levelsFromObservation` 用 `CHEAT_LEVEL_SCORES.level/sbw/activity` 做投影（M3 spec 展开）。
- 测试锚：`test/_test_cheat_grade.cjs` L609-618（grade/level/sbw/activity/dominance 数值序与 `scoreLevel` 未知/null 返回 null）；黄金集重放依赖 M3。
- Rust API：

```rust
pub struct CheatLevelScores {
    pub grade: [(&'static str, i32); 3],
    pub level: [(&'static str, i32); 4],
    pub sbw: [(&'static str, i32); 2],
    pub activity: [(&'static str, i32); 4],
    pub dominance: [(&'static str, i32); 3],
}
pub const CHEAT_LEVEL_SCORES: CheatLevelScores = ...; // 或手写查找函数
/// 仅精确查表（null/unknown→None）；行为契约见 M3 scoreLevel
pub fn cheat_grade_score(grade: &str) -> Option<i32>;
```

- fixture：`cheat_level_scores_exact_table`：`op:"CHEAT_LEVEL_SCORES"` → 完整对象（5 个键、子键值逐项 + 无 `abnormal` 键）；另 `cheat_grade_projection_lookup`：`healthy→0, unhealthy→1, cheat→2, 未知→null`（FA 投影口径）。

---

## 7. `sell-point-type-router.js` 常量部分 → `richer-core::sell_cap_lines` 等

> 路由主体（`SELL_POINT_TYPES`、`classifySellPointType`、`assertSellPointTypesValid`、`resolve*`/`effective*`/`validatePolicyDims` 等）归 **richer-strategy**（M1-T2/M3；裁定 §3.2 环修正）；此处只锁定 FA 与 T2 共用的常量。

### 7.1 精确常量（L101-167）

| 常量 | 源行 | 值（Node 实测） | 冻结/属性 |
|---|---:|---|---|
| `SELL_POINT_TYPE_VERSION`（参考，router 主体） | L101 | `'SPT8'` | 字符串 |
| `MEGA_CAP_FIRST_REACH_MAX_AGE_SEC` | L107 | `180` | number |
| `SELL_CAP_LINES` | L109-115 | `{"megaCapBnb":40,"ultraCapBnb":27,"highCapBnb":13.4,"midCapBnb":8.1,"lowCapBnb":6}` | `Object.freeze` |
| `SELL_CAP_USD_PER_BNB` | L118 | `745` | number |
| `SELL_POLICY_VALUE_DOMAIN` | L138-147 | 见下 | **未冻结**（对象和数组） |
| `STALL_QUIET_HOLD_MODES` | L154 | `["filter","extend"]` | `Object.freeze` |
| `STALL_QUIET_HOLD_DEFAULTS` | L161 | `{"lowActBnb30s":0.49,"maxDrawdownPct":3,"mode":"filter","extendIdleSec":120}` | `Object.freeze` |
| `ACTIVITY_HOLD_DEFAULTS` | L167 | `{"minActBnb30s":0.49,"maxLossPct":10}` | `Object.freeze` |

- `SELL_CAP_LINES` 键序/精确值（f64）：`megaCapBnb: 40`、`ultraCapBnb: 27`、`highCapBnb: 13.4`、`midCapBnb: 8.1`、`lowCapBnb: 6`（源码写作 `6.0`，JS number 与 JSON 输出为 `6`；Rust f64=6.0）。
- `SELL_POLICY_VALUE_DOMAIN` 精确：

```js
{
  famousHold: ['skip'],
  smartHold: ['skip'],
  machineHold: ['skip'],
  recoveryHold: ['skip'],
  stallQuietHold: ['skip'],
  spikeExempt: ['skip'],
}
```

  - `Object.keys` 插入序 = 上列 6 键；每个值是**单元素**数组 `['skip']`（未 freeze 值数组）；不是对象维度（`stallQuietHold` 对象参数与 `activityHold` 对象维度由 `validatePolicyDims` 单独校验，见 router spec；`spikeExempt` 是开关维度，`'active'|'skip'`，注册表缺省不列——注意白名单值域只列 `'skip'`，实验级覆盖的 `'active'` 由 router 校验逻辑处理，不在本常量值域数组）。
- `STALL_QUIET_HOLD_MODES` = `['filter','extend']`（顺序固定）；`STALL_QUIET_HOLD_DEFAULTS` 键值顺序 `lowActBnb30s, maxDrawdownPct, mode, extendIdleSec`；`ACTIVITY_HOLD_DEFAULTS` 键值顺序 `minActBnb30s, maxLossPct`。`SGL.ACTIVITY_HOLD_DEFAULTS === R.ACTIVITY_HOLD_DEFAULTS`（同一对象引用，测试 A23b 锁定——迁移后两边必须引用同一 core 常量，不得复制）。

### 7.2 `sellCapUsdNote(bnb) -> string`（L121-124）

```js
const k = Math.round(bnb * SELL_CAP_USD_PER_BNB / 100) / 10;
return `$${k}K`;
```

- 算法逐字：先 `bnb * 745`，再 `/100`，`Math.round`（**JS `Math.round` 语义，见 `js-numeric.md` §3.9；不可用 `floor(x+0.5)` 近似**——对 `0.49999999999999994` 等边界会错），再 `/10`，模板字符串转 number 为 JS `Number::toString`（1 位小数，尾零不输出：`10.0 → "10"`、`29.8 → "29.8"`、`0.0 → "0"`），前后缀 `$`/`K`。
- 精确样例（Node 实测）：

| 输入 `bnb` | 输出 |
|---:|---|
| 40 | `$29.8K` |
| 27 | `$20.1K` |
| 13.4 | `$10K` |
| 8.1 | `$6K` |
| 6 | `$4.5K` |
| 100 | `$74.5K` |
| 1 | `$0.7K` |
| 5.6 | `$4.2K` |
| 0 | `$0K` |
| 0.001 | `$0K` |
| 0.1 | `$0.1K` |
| 0.67 | `$0.5K` |
| 0.675 | `$0.5K` |
| 0.067 | `$0K` |
| 0.0672 | `$0.1K` |
| 0.0001 | `$0K` |
| 0.5 | `$0.4K` |
| 9.999 | `$7.4K` |
| 1000 | `$745K` |

（上表共 19 组，前 13 组为 spec 样例、后 6 组为已录制 fixture 的 edge 样例，全部与 `sell_cap_usd_note_table` 的 `results` 逐项一致。）

- 边界/js 数值语义：`bnb` 假设为非负有限数（注册表只传常量线）；非数/字符串会因 `*` 隐式转数（`'40' → 40`），`null → 0`，`NaN/Infinity` 语义按 JS 原式；Rust typed 入参 `f64`，若需 Value adapter 按 JS 强转。`0.67 * 745 / 100 = 4.9915` → `Math.round=5` → `0.5`；`0.675*745/100=5.02875` → `5` → `0.5`。**舍入必须调用 `richer-core::jsnum` 的 JS `Math.round` 语义**（见 `js-numeric.md` §3.9；勿 Rust `.round()`，也不得用 `floor(x+0.5)` 替代）。
- 生成文本（`sellPointTypeConditionText`，router 主体，作为本常量/条件生成器集成锚；M1-T2 锁逐字）：
  - `mega_cap` = `(` + `marketMakerBuyTypeCondition()` + `) AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180`
  - `market_maker_loss` = `(` + `marketMakerBuyTypeCondition()` + `) AND profitPercent <= -25`
  - 其余（router 主体，行 L176-250）：`ultra_cap` = `marketCap >= 27`；`high_cap` = `marketCap >= 13.4`；`mid_cap` = `marketCap >= 8.1`；`low_cap` = `marketCap >= 6`；`normal` = `null`。
  - **fixture 归属说明**：`sellPointTypeConditionText` 不在 `fa-shared-constants.json` 中录制（已录制 19 例无此 op），由 T2 `sell-point-type-router` 的 spec/fixture 覆盖；上述两段模板仅作跨 spec 集成锚，不能误当作已录制 fixture。
- 下游消费者：
  - FA L95-96：`const _MEGA_CAP_MCAP_BNB = _SELL_CAP_LINES.megaCapBnb;`（=40；FA L2759、L4849 用于 `tokenAgeAtMcap40Sec` 首达 40 BNB 锁存；SPT mega_cap 条件引用 `tokenAgeAtMcap40Sec <= 180`，但 FA 不导入 `MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`，条件字符串由 router 生成）；
  - router 主体（`sell-point-type-router.js`）使用 `SELL_CAP_LINES`/`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`/`sellCapUsdNote`/`SELL_POLICY_VALUE_DOMAIN`/`STALL_QUIET_HOLD_*`/`ACTIVITY_HOLD_DEFAULTS`；
  - `sell-gate-layer.js` 使用 `ACTIVITY_HOLD_DEFAULTS`（同对象引用）、`SELL_POINT_TYPES`（见 SG 门层）；
  - `StrategyEngine.js` 使用 `SELL_POINT_TYPES` / policy 校验（经 router）。
- 测试锚：`test/_test_sell_point_type_router.cjs` A1（SPT8）、A11（SELL_CAP_LINES 值）、A12/A13（USD 率与 5 个 note 精确串）、A10（DOMAIN 6 键全 `['skip']`）、A23（MODES/DEFAULTS 值+frozen）、A23b（ACTIVITY_HOLD_DEFAULTS 值+frozen+与 SGL 同一对象）、A5c/A14（mega_cap/market_maker_loss 条件文本含 `marketMakerBuyTypeCondition` 全文）、A22/A22b（两对象维度缺省关闭）；`test/_test_t440_sell_split_legs.cjs`；`test/_test_mm_breakdown_low_point.cjs` L32。
- Rust API 建议：

```rust
pub const MEGA_CAP_FIRST_REACH_MAX_AGE_SEC: f64 = 180.0;
pub struct SellCapLines { pub mega_cap_bnb: f64, pub ultra_cap_bnb: f64, pub high_cap_bnb: f64, pub mid_cap_bnb: f64, pub low_cap_bnb: f64 }
pub const SELL_CAP_LINES: SellCapLines = ...; // serde rename camelCase
pub const SELL_CAP_USD_PER_BNB: f64 = 745.0;
pub fn sell_cap_usd_note(bnb: f64) -> String; // 用 jsnum::js_round + js_tostring_number
pub const SELL_POLICY_VALUE_DOMAIN: [(&str, &[&str]); 6] = ...;
pub const STALL_QUIET_HOLD_MODES: [&str; 2] = ["filter", "extend"];
#[derive(...)] pub struct StallQuietHoldDefaults { low_act_bnb30s: f64, max_drawdown_pct: f64, mode: &'static str, extend_idle_sec: f64 }
pub const STALL_QUIET_HOLD_DEFAULTS: StallQuietHoldDefaults = ...; // serde camelCase: lowActBnb30s/maxDrawdownPct/mode/extendIdleSec
#[derive(...)] pub struct ActivityHoldDefaults { min_act_bnb30s: f64, max_loss_pct: f64 }
pub const ACTIVITY_HOLD_DEFAULTS: ActivityHoldDefaults = ...; // serde camelCase
```

- 注意：`STALL_QUIET_HOLD_DEFAULTS.mode` 是字符串 `'filter'`（默认 `STALL_QUIET_HOLD_MODES[0]`）；字段顺序按 JS 字面量锁定。

### 7.3 `SELL_PASS_GATE_IDS`（来源确认：`src/trading-engine/core/sell-gate-layer.js` L147，导出 L728）

```js
const SELL_PASS_GATE_IDS = Object.freeze(['weak_zhuang']);
```

- **确认**：该常量**不在** `sell-point-type-router.js`；定义于 `sell-gate-layer.js` L147（与 `SELL_GATE_CHAIN`/`SELL_GATES` 同文件，`weak_zhuang` 为 `kind:'pass'` 通过门），导出 L728。
- 值：冻结单元素数组 `['weak_zhuang']`；长度 1；仅此 id。
- 消费者：`src/strategies/StrategyEngine.js` L204-206 lazy `require('../trading-engine/core/sell-gate-layer')` 校验检测腿 `passGate`；不在此白名单 → 返回 `{normalized:null, error: 'passGate 未知通过门 "<pass>"（可用：weak_zhuang）'}`（错误文案中 `SELL_PASS_GATE_IDS.join('/')`）。M3 `sell-gate-layer` 自身使用。
- 裁定（adjudication §3.2 #2 / §3.3）：**下沉到 richer-core `sell_gate_ids.rs`**，`StrategyEngine`（richer-strategy）与 `sell-gate-layer`（M3）共同引用同一份，避免 `strategy→analysis→strategy` 环；不允许复制字面量。
- 测试锚：`test/_test_weak_zhuang_system.cjs` L225 源码锁 `const SELL_PASS_GATE_IDS = Object.freeze(['weak_zhuang']);`；`test/_test_sell_gate_layer.cjs`（门层/通过门行为，M3）。
- fixture：`sell_pass_gate_ids_exact_and_source`：值 `['weak_zhuang']`、length=1、frozen（jsOnly）、登记来源文件/行号/源码原文（`sell-gate-layer.js` L147 `const SELL_PASS_GATE_IDS = Object.freeze(['weak_zhuang']);`）、`StrategyEngine.normalizeSellKind` 未知 passGate 错误文案 `passGate 未知通过门 "foo"（可用：weak_zhuang）` 与合法通过门归一结果 `{sellKind:'detection', passGate:'weak_zhuang'}`。
- Rust API：`pub const SELL_PASS_GATE_IDS: [&str; 1] = ["weak_zhuang"];`（或 slice）；校验 helper 由 strategy 使用。

---

## 8. `entry-small-sell-bundle-exit.js` → `richer-core::entry_small_sell_bundle`

### 8.1 精确导出（L23-76；Node `require` 全量打印）

```js
ENTRY_SMALL_SELL_BUNDLE = Object.freeze({
  SIGNATURE_FACTOR: 'secSinceEntrySmallSellBundle',
  WALLETS_FACTOR: 'entrySmallSellBundleWallets',
  MIN_WALLETS: 10,
  MIN_WALLET_BNB: 0.015,
  MAX_WALLET_BNB: 0.15,
  MAX_PRIOR_BUY_SHARE: 0.2,
  WINDOW_SEC: 30,
  DRAWDOWN_PCT: -20,
});
ENTRY_SMALL_SELL_BUNDLE_LOOSE05 = Object.freeze({
  MIN_WALLETS: 5,
  MAX_MEDIAN_BNB: 0.055,
  MIN_NO_PRIOR_BUY_SHARE: 0.8,
});
```

- 精确值：`MIN_WALLETS:10`、`MIN_WALLET_BNB:0.015`、`MAX_WALLET_BNB:0.15`、`MAX_PRIOR_BUY_SHARE:0.2`、`WINDOW_SEC:30`、`DRAWDOWN_PCT:-20`（**负数 −20**）；LOOSE05：`MIN_WALLETS:5`、`MAX_MEDIAN_BNB:0.055`、`MIN_NO_PRIOR_BUY_SHARE:0.8`。均 `Object.freeze`；键序如上。

`ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION`（primitive string，非冻结）：

```text
secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20
```

- 由模板拼出：`${SIGNATURE_FACTOR} <= ${WINDOW_SEC} AND drawdownFromHighestSinceLastBuy <= ${DRAWDOWN_PCT}`（`-20` 字符串化）。

`ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG`（`Object.freeze` 对象，键序如下）：

```js
{
  id: 'entrySmallSellBundleExit',
  name: '买入后小额捆绑砸盘-回撤确认全清',
  action: 'sell',
  cards: 'all',
  priority: 0,
  condition: 'secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20',
  bypassDebounce: true,
  cooldownSec: 10,
  maxExecutions: null,
  description: '【T443 买入后小额捆绑砸盘确认离场腿】买入后同一 block 内 ≥10 个卖方钱包各卖 0.015~0.15 BNB 且 ≥80% 卖方此前无本票买入记录（马甲/分发特征；FakeCZ 案 10 钱包含 9 个无前买马甲）→ 事件成立；事件完成后 30 秒内持仓期最高点回撤 ≥20%（secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20）→ 立即全清（cards:all、bypassDebounce、P0、冷却 10s）。sell-gate-layer 按签名豁免 famous/smart/machine/recovery 四个在场门（exempt=small_sell_bundle_exit）。',
}
```

- `priority: 0`（number）；`maxExecutions: null`（JSON null，不是缺键）；`condition === ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION`；`cards:'all'`（不是数组）；`bypassDebounce:true`；`cooldownSec:10`。
- 名称/描述中字符（`≥` U+2265、`~`、全角括号/顿号）逐字锁定；fixture 用 UTF-8 逐字节比较。

#### `isEntrySmallSellBundleExitCondition(condText) -> boolean`（L65-68）

```js
return typeof condText === 'string'
  && condText.includes(ENTRY_SMALL_SELL_BUNDLE.SIGNATURE_FACTOR);
```

- 行为：仅当入参为 string 且包含子串 `'secSinceEntrySmallSellBundle'` → true；否则 false（`null`/`undefined`/数字/对象/空串 → false）；不抛错。
- 子串匹配宽松：`'x secSinceEntrySmallSellBundle_extra'` → true；`'secSinceEntrySmallSellBundle'` 单独 → true；`'secSinceEntrySmallSellBundleX'` 也 true（只是 `includes`，没有词边界）。
- 用途：卖出门层签名识别（`sell-gate-layer.js` 引入，按签名识别作弊确认离场腿 → famous/smart/machine/recovery 四在场门豁免，exempt=`small_sell_bundle_exit`）。

### 8.2 下游消费者

- FA（L100-103 常量、L8832+ 块内集合与 `_curBlockSellBundleDump`〔约 L8976〕、`_entrySmallSellBundleFactors`〔约 L9025+〕；以符号名为准）：
  - 逐 tick 钱包块聚合中，单钱包本块累计卖额 `[MIN_WALLET_BNB, MAX_WALLET_BNB + 1e-9]` 才计合格；合格钱包数 ≥ `MIN_WALLETS`（10）进候选；
  - exact 事件：卖家合格钱包数 `q ≥ 10` 且 `(q - qNoPrior)/q <= MAX_PRIOR_BUY_SHARE + 1e-9`（前买占比 ≤20%+容差）；前买=`firstBuyBlock` 缺失或 `> 卖出块号` 的补集（即首次买入块号 ≤ 卖出块号算前买；同块先买后卖保守归前买）；
  - loose05 分支（`_curBlockSellBundleDump`）：块内卖方钱包数 `n ≥ MIN_WALLETS(5)` ∧ 无前买占比 `noPriorAll/n ≥ MIN_NO_PRIOR_BUY_SHARE - 1e-9` ∧ 块卖额 > 块买额 ∧ 全部卖方块内卖额中位 ≤ `MAX_MEDIAN_BNB(0.055)`；中位偶数取中间两数平均（升序排序后）；
  - 因子读点 `_entrySmallSellBundleFactors`：只认事件块 `e.ts ∈ [pos.buySignalAt ?? pos.buyTime, now]`；`secSinceEntrySmallSellBundle = parseFloat(max(0,(now - latestTs)/1000).toFixed(2))`（无合格事件 null）；`entrySmallSellBundleWallets = 最大合格事件块 q`（无=0）。
- 卖门层：`sell-gate-layer.js` 引入 `isEntrySmallSellBundleExitCondition`，用于四在场门豁免及标签 `small_sell_bundle_exit`（`SELL_GATE_EXEMPT_LABELS`，M3 spec）。
- 策略包/脚本：`scripts/deploy-trading-strategy.cjs` 把 `ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG` 放进主包卖腿（40 腿，倒数第二；`_test_entry_small_sell_bundle_exit.cjs` E2 锁定与模块字面量逐键相等）；`scripts/deploy-entry-small-sell-bundle-pack.cjs` A/B 派生。
- 测试锚：`test/_test_entry_small_sell_bundle_exit.cjs` A1（常量 deepStrictEqual）、A2（卖腿字段/条件/签名）、A3（ConditionEvaluator 边界 null fail-closed）、B1-B10（FA 事件判定语义，供 FA T4 spec 复用）、C1/C2（直推/defer 等价与乱序收敛）、D1/D2（门层四门豁免）、E1-E3（键/快照/包校验）；`_test_t440_sell_split_legs.cjs`/主包 E2。
- Rust API：

```rust
/// 常量键名全大写蛇形（SIGNATURE_FACTOR/...），serde 逐键 rename 或直接用静态查找表。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct EntrySmallSellBundle {
    #[serde(rename = "SIGNATURE_FACTOR")] pub signature_factor: &'static str,
    #[serde(rename = "WALLETS_FACTOR")] pub wallets_factor: &'static str,
    #[serde(rename = "MIN_WALLETS")] pub min_wallets: f64,
    #[serde(rename = "MIN_WALLET_BNB")] pub min_wallet_bnb: f64,
    #[serde(rename = "MAX_WALLET_BNB")] pub max_wallet_bnb: f64,
    #[serde(rename = "MAX_PRIOR_BUY_SHARE")] pub max_prior_buy_share: f64,
    #[serde(rename = "WINDOW_SEC")] pub window_sec: f64,
    #[serde(rename = "DRAWDOWN_PCT")] pub drawdown_pct: f64,
}
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct EntrySmallSellBundleLoose05 {
    #[serde(rename = "MIN_WALLETS")] pub min_wallets: f64,
    #[serde(rename = "MAX_MEDIAN_BNB")] pub max_median_bnb: f64,
    #[serde(rename = "MIN_NO_PRIOR_BUY_SHARE")] pub min_no_prior_buy_share: f64,
}
pub const ENTRY_SMALL_SELL_BUNDLE: EntrySmallSellBundle = ...;
pub const ENTRY_SMALL_SELL_BUNDLE_LOOSE05: EntrySmallSellBundleLoose05 = ...;
pub const ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION: &str =
    "secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20";
pub fn entry_small_sell_bundle_exit_sell_leg() -> serde_json::Value; // 或 typed struct，键序/字段名见 §8.1（含 maxExecutions: null）
pub fn is_entry_small_sell_bundle_exit_condition(cond_text: &str) -> bool;
```

- 字段名 `SIGNATURE_FACTOR` 等在 fixture JSON 中为全大写蛇形；Rust 逐键 `#[serde(rename = "...")]` 锁定（不要改成 camelCase）。`ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG` 的 `priority` 是 number `0`，`maxExecutions` 必须显式序列化为 `null`（`Option<serde_json::Value>::None` 默认被 serde 省略时须处理，确保键在场）；`description` 全文见 §8.1。

### 8.3 fixture 清单（`fa-shared-constants.json`）

1. `entry_small_sell_bundle_constants_leg_exact`：`ENTRY_SMALL_SELL_BUNDLE`、`ENTRY_SMALL_SELL_BUNDLE_LOOSE05`、`ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION`、`ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG` 全字段（含 description 全文、priority=0、maxExecutions=null、frozen jsOnly）。
2. `entry_small_sell_bundle_signature_fn_table`：已录制 13 组——`leg_condition`/`factor_with_operator`/`factor_embedded`/`factor_suffix_no_boundary`/`factor_only` → true；`other_condition`/`empty_string`/`null`/`undefined`/`number_123`/`object`/`boolean_true`/`array` → false（宽松 `includes`，无词边界；非 string 一律 false）。

---

## 9. `burst-cooldown-exit.js` 常量部分 → `richer-core::burst_cooldown_exit`

（函数 `locateBurstCrew`/`buildBurstCooldownView`/`evaluateBurstCooldown` 的完整规格见 `fa-pure-monitors.md` §3。）

### 9.1 精确常量（L34-49）

```js
BURST_COOLDOWN_DEFAULTS = Object.freeze({
  check1Sec: 15,
  check1MinAbsorbBnb: 0.1,
  check2ConfirmSec: 8,
  check2Sec: 30,
  check2MinAbsorbBnb: 0.05,
});
BURST_CREW_LOOKBACK_MS = 60000;
BURST_CREW_WIN_MS = 5000;
BURST_CREW_END_GRACE_MS = 5000;
BURST_CREW_RING_MAX = 2000;
```

- Node 实测：`{"D":{"check1Sec":15,"check1MinAbsorbBnb":0.1,"check2ConfirmSec":8,"check2Sec":30,"check2MinAbsorbBnb":0.05},"L":60000,"W":5000,"G":5000,"R":2000}`。
- `BURST_COOLDOWN_DEFAULTS` 键序：`check1Sec, check1MinAbsorbBnb, check2ConfirmSec, check2Sec, check2MinAbsorbBnb`（全部 number；冻结）。`BURST_CREW_RING_MAX=2000` 是 ring 行数上限（FA 写 ring 时 `if (ring.length > BURST_CREW_RING_MAX) ring.splice(0, ring.length - BURST_CREW_RING_MAX)`，FIFO 丢最旧=数组头）。
- 下游消费者：FA L88（`BURST_COOLDOWN_DEFAULTS`、`BURST_CREW_RING_MAX`、`buildBurstCooldownView`；L3781 ring 裁剪；L4529 `getBurstCooldownView` 缺省 cfg）；`FourMemeWssTradingEngine.js` L43/L1108-1112/L3733（`BURST_COOLDOWN_DEFAULTS` 做 config 归一缺省，`evaluateBurstCooldown`）；`BacktestEngine.js` L32/L1058-1062/L3883（同款）；
- 边界/注意：`BURST_COOLDOWN_DEFAULTS` 中 `check1MinAbsorbBnb`/`check2MinAbsorbBnb` 在 `evaluateBurstCooldown` 用 `!= null` 取值（0 可生效），时间秒在 `buildBurstCooldownView`/`evaluateBurstCooldown` 用 `||` 取值（0 回落缺省）——见 monitors spec §3.2/§3.4，不得在常量迁移时改配置语义。
- 测试锚：`test/_test_burst_cooldown_exit.cjs` L233-239 线值锁定（15/0.1/8/30/0.05）。
- fixture：`burst_cooldown_constants_exact`：完整 defaults + 4 个 `BURST_CREW_*` 常量（含 frozen jsOnly）。

---

## 10. `holder-concentration-factor.js` 引用面（实现归属：richer-fa T4h，后续 spec）

> 裁定 §2 #15 / §3.3：**richer-fa 私有模块**（`holder_concentration.rs`），不进 richer-core（当前唯一消费者是 FA 观察键 `bpHolderConcentration`；若未来 BP 复用再下沉，不得复制）。本 spec 只登记精确常量/函数契约供 T4h 与共享常量对拍，**实现与完整 fixture 归 `docs/rust-migration/specs/richer-fa/holder-concentration-factor.md`（待产出）**。

### 10.1 精确常量（L30-48，Node 实测）

| 常量 | 值 |
|---|---|
| `HOLDER_STRONG_TOP1_PCT` | `45` |
| `HOLDER_STRONG_TOP2_PCT` | `55` |
| `HOLDER_STRONG_TOP3_PCT` | `70` |
| `HOLDER_LAYER_MIN_WALLETS` | `10` |
| `HOLDER_LAYER_MIN_MID_WALLETS` | `6` |
| `HOLDER_SOLO_TOP1_PCT` | `90` |
| `HOLDER_SOLO_MIN_BUYERS` | `10` |
| `HOLDER_SOLO_MAX_HOLDERS` | `2` |
| `HOLDER_CLUSTER_MIN_CIRC_PCT` | `50` |
| `HOLDER_WEAK_TOP1_PCT` | `15` |
| `HOLDER_WEAK_TOP2_PCT` | `35` |
| `HOLDER_PRICE_EXEMPT_MAX_VS_LAUNCH_PCT` | `10` |
| `LEVEL_BUCKETS` | `['none','weak','moderate','strong']`（顺序固定） |

- 均未 freeze（常量 number/array）；导出 12 个常量 + `judgeHolderConcentration`（L113-120）。

### 10.2 `judgeHolderConcentration(a, vsLaunchPct) -> {level, bucket, branch, trace}`（L58-111）

- 输入 `a`: `{posHolderCount, top1HoldCircPct, top1Top2HoldCircPct, top3HoldCircPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount}`；每键经 `fin(v) = typeof number && Number.isFinite ? v : null`（字符串/NaN/Infinity → null；`fin` 不拒负，负有限数保留）。`a` 为 **falsy**（null/undefined/0/''/false/NaN）→ `a || {}` 统一走 `{}`（不抛）；非对象 truthy 值如数组按对象读属性得 undefined。`vsLaunchPct` 同样 `fin`。
- `trace` 键序固定：`posHolderCount, top1HoldCircPct, top1Top2HoldCircPct, top3HoldCircPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount, currentVsLaunchPct`（全部经 `fin`，缺失/null/非有限→null）。
- 分支（严格按顺序）：
  1. 不可评：`holders === null || (top1 === null && top2 === null && top3 === null)` → `{level:null, bucket:null, branch:'unrated', trace}`（`bucket` 为 null，不是 `undefined`）。
  2. `overLine` = `(top1!==null && top1 > 45) || (top2!==null && top2 > 55) || (top3!==null && top3 > 70)`（**严格大于**；恰 45/55/70 不过线）。
  3. `clusterBacking` = `(sbCirc!==null && sbCirc >= 50) || (eqCirc!==null && eqCirc >= 50)`（**≥**；null 无佐证）。
  4. `soloControl` = `holders <= 2 && top1!==null && top1 > 90 && buyers!==null && buyers >= 10`（`≤2` 且 `>90` 且 `≥10`）。
  5. 分层：
     - `holders >= 10`：`overLine` → `level=3, branch='monopoly_sat'`；否则 `(top1!==null && top1 >= 15) || (top2!==null && top2 >= 35)` → `level=1, branch='weak_top'`；否则 `level=0, branch='scattered'`。
     - `holders >= 6`（即 6~9）：`overLine && clusterBacking` → `3, 'monopoly_cluster'`；`overLine` → `2, 'monopoly_unsupported'`；weak 线（同上 `>=15`/`>=35`）→ `1, 'weak_top'`；否则 `0, 'scattered'`。
     - 其余（`holders <= 5`，含负数/0）：`soloControl` → `3, 'solo_control'`；`overLine` → `2, 'small_pool_over'`；weak 线 → `1, 'weak_top'`；否则 `0, 'scattered'`。
  6. 价格豁免：仅当 `level === 3 && vsLaunch !== null && vsLaunch <= 10` → `level=2; branch='price_exempt'`（含破发负值；`vsLaunch` null 不豁免；`>10` 不豁免；只压 3→2，不改 2/1/0）。
  7. 返回 `{ level, bucket: LEVEL_BUCKETS[level], branch, trace }`（键序 `level, bucket, branch, trace`）。
- 下游：FA L11980 lazy require（唯一 src 消费者）：`factors.bpHolderConcentration = _an ? judgeHolderConcentration({7 锚键取自 _an, 缺→null}, factors.currentVsLaunchPct ?? null).level : null;`（只取 `.level`）；条件串可直接引用 `bpHolderConcentration`（0-3 数值序；null 裸比较恒 false fail-closed）。
- 测试锚：`test/_test_holder_concentration_factor.cjs` A1-A7（≥10 分层/恰线不过/轴 null）、B1-B4（6~9 佐证/无佐证）、C1-C4（≤5 一人控盘/豁免域）、D1-D5（价格豁免含破边/null）、E1-E4（全缺失/null/unrated/桶序）。
- fixture 归属（QA 非阻塞勘误已对齐）：`rust/fixtures/core/fa-shared-constants.json` **已录制** `holder_concentration_constants_exact` 与 `holder_concentration_judge_table`（A1-A7/B1-B4/C1-C4/D1-D5/E1-E4 的全分支输入/输出含 trace 逐键）。规范化归属：常量 + 已录制 judge 表当前唯一位于本文件（已录 19 例之一）；T4h 的 `docs/rust-migration/specs/richer-fa/holder-concentration-factor.md` 应**引用同一 fixture id/文件**，不得在 richer-fa fixture 再录一份造成双源漂移；若 Lead 批准把 judge 表迁入 richer-fa fixture，须同步删除本文件对应例并更新本 spec，迁移前以本文件已录制版本为准。Rust 侧 `holder_concentration.rs`（richer-fa）保持 `fin` 逻辑与键序；trace 字段为空时显式 null。

---

## 11. 其它共享引用的边界说明（避免误入本 spec）

- **`MARKET_MAKER_BUY_TYPE_SET` vs `MM_SHAPE_EXEMPT_BUY_TYPES`**：两清单独立（源码 L27-28 明确不随彼此变更）；`MM_SHAPE_EXEMPT_BUY_TYPES` 10 项含 `market_maker_low_pit`，不含 `mm_early_organic_momentum` / `high_momentum_cool_turnover` / `market_maker_late_pit` / `mm_early_organic_absorption`；见 `fa-pure-monitors.md` §5。**不要**用 market-maker-types 统一生成豁免清单。
- **`SELL_POINT_TYPES` 完整注册表、`sellPointTypeConditionText`、`classifySellPointType`、policy resolve/validate**：归 `richer-strategy`（`sell-point-type-router` spec）；本 spec 仅锁定上述常量与生成器/文本交叉锚。
- **`strategy` 侧 8 个 policy 引用但不在 `GATE_ARM_CODES` 的名字**（`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster`）：不属本共享常量文件；按 README 说明由 M1 其它 spec 核对来源，未在本文件引入任何映射。
- **narrative/gmgn 停用字段**：本共享常量无 narrative/gmgn 字段依赖；无默认值投影需求。
- **`pointtype-arm-matrix.json`**：`marketMakerBuyTypes`/`sellCapLines`/`stallQuietHoldDefaults`/`activityHoldDefaults`/`sellPolicyValueDomain`/`sellPointTypes` 与本文件逐项一致（§1）；本 spec 不修改矩阵文件（由 Lead/PM 同步 ledger/test-matrix）。

---

## 12. fixture 清单汇总（`rust/fixtures/core/fa-shared-constants.json`）

**已录制文件**：`rust/fixtures/core/fa-shared-constants.json`（**19 例**，`generatedBy=scripts/rust-parity/record-core-shared-fixtures.cjs`，`nodeVersion=v23.4.0`，`baselineCommit=093732b3`，`sourceSha256` 逐源文件；本 spec 与已录制文件逐例对齐）。

已录制文件头（`jsModule` 为**数组**，与旧 `core-pure-modules` 早期样例的单字符串不同；fixture loader 须同时允许 string 与 string[]，或按类型分支）：

```json
{
  "schemaVersion": 1,
  "file": "fa-shared-constants.json",
  "module": "richer-core::fa_shared_constants",
  "jsModule": [
    "src/trading-engine/pre-check/aggregator-routers.js",
    "src/market-analysis/market-maker-types.js",
    "src/market-analysis/act-stage.js",
    "src/market-analysis/cheat-grade.js",
    "src/market-analysis/sell-point-type-router.js",
    "src/trading-engine/core/sell-gate-layer.js",
    "src/market-analysis/entry-small-sell-bundle-exit.js",
    "src/trading-engine/core/burst-cooldown-exit.js",
    "src/market-analysis/holder-concentration-factor.js"
  ],
  "baselineCommit": "093732b3",
  "nodeVersion": "v23.4.0",
  "generatedBy": "scripts/rust-parity/record-core-shared-fixtures.cjs",
  "sourceSha256": { /* 九个源文件的 sha256 */ },
  "consumerEvidence": { /* 跨模块消费证据（如 StrategyEngine normalizeSellKind 文案） */ },
  "fixtures": [ /* 下列 19 例 */ ]
}
```

编码规则（与 `core-pure-modules.md` §13.0.1 一致）：缺失键 ≠ `null`；`NaN`/`±Infinity`/`-0`/`undefined`/`Set`/`Map`/错误用单键对象 `$jsNumber`/`$jsUndefined`/`$jsSet`/`$jsThrow` 编码；数组顺序敏感、对象键序无关；非浮点逐位一致、浮点 abs/rel ≤ 1e-9。已录制用例形状：单次调用 `{ id, module, op, sourceTest, description, input, expected }`；真值表 `input:{cases:[{name,...}]}`、`expected:{results:[{name,result}]}`；仅 JS 可观测事实放可选 `jsOnly`（冻结/引用同一性/插入序/私有符号说明）。

| # | fixture id（与已录制 19 例一致） | 覆盖输入/操作 | 关键 expected / jsOnly 注 |
|---:|---|---|---|
| 1 | `routers_constants_exact` | 9 址 Set + GMGN 值 | 9 项按序数组、`size=9`、`isSet=true`、全小写 0x+40hex、GMGN 首项且 `has(GMGN)=true`、GMGN 值 |
| 2 | `routers_lookup_case_contract` | raw `.has`（小写/全大写/混合/第二址/尾空格/空串/null/undefined/数字/布尔/对象/数组）+ consumer lower-case 查询（混合/大写/第二址/尾空格/null/undefined/数字/空串） | 20 条 results：raw 仅小写两项 true、其余 false；consumer lower-case 后混合/大写/第二址 true、其余 false |
| 3 | `routers_gmgn_member` | `AGGREGATOR_ROUTER_ADDRS.has(GMGN_ROUTER_ADDR)` | `true` |
| 4 | `mm_types_list_order_frozen` | `MARKET_MAKER_BUY_TYPES` 与 `MARKET_MAKER_BUY_TYPE_SET` | `types` 13 项逐字、`length=13`、`setEntries` 同序、`setSize=13`、`setOrderEqualsArray=true`；`jsOnly:{typesFrozen:true,setFrozen:false,setIsSet:true}` |
| 5 | `mm_condition_strings_exact` | `marketMakerBuyTypeCondition()` / `notMarketMakerBuyTypeCondition()` | 两段全文逐字（见 §4.2） |
| 6 | `mm_is_type_truth_table` | 13 id + `removed_market_maker_low_pit`/`removed_late_pit_shakeout_reclaim`/`normal`/`high_hold_retail`/空串/null/undefined/数字/布尔/对象/数组/尾空格/大写（26 条） | 13 成员 true；其余全 false |
| 7 | `act_stage_constants_and_cold_stage_table` | `ACT_STAGE_HOT_MIN_ATH_VS_PCT` + 22 组 `isColdStage` 输入（79.999999/80/80.01/0/-0/-1/-50/79/81/null/undefined/'50'/'79.999999'/''/false/true/对象/数组/NaN/Infinity/-Infinity/no_arg） | 常量 80；仅有限 number 且 <80 为 true（含 `-0`、`-1`）；其余 false |
| 8 | `cheat_level_scores_exact_table` | `CHEAT_LEVEL_SCORES` 全量 | 5 子对象逐键值与键序、`topKeys`/`subKeys` 数组、`hasAbnormalTopKey=false`、`hasAbnormalLevelKey=false`；`jsOnly:{frozen:false}` |
| 9 | `cheat_grade_projection_lookup` | FA 投影片段查表（healthy/unhealthy/cheat/unknown/abnormal/''/null/undefined/数字/布尔，10 条） | healthy→0/unhealthy→1/cheat→2；其余全 null |
| 10 | `sell_cap_lines_exact` | `SELL_CAP_LINES`、`SELL_CAP_USD_PER_BNB`、`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`、`SELL_POINT_TYPE_VERSION` | 5 键值+`SELL_CAP_LINES_keys` 键序、745、180、`SPT8`；`jsOnly:{SELL_CAP_LINES_frozen:true}` |
| 11 | `sell_cap_usd_note_table` | `sellCapUsdNote` 19 组（13 spec + 6 edge：0.067/0.0672/0.0001/0.5/9.999/1000） | 见 §7.2 全表（`$29.8K`…`$745K`），每项 `{name,result}` |
| 12 | `sell_policy_domain_modes_defaults_exact` | `SELL_POLICY_VALUE_DOMAIN`、`STALL_QUIET_HOLD_MODES`、`STALL_QUIET_HOLD_DEFAULTS`、`ACTIVITY_HOLD_DEFAULTS` | 6 键均单元素 `['skip']`、键序/values 长度、MODES/DEFAULTS 键序与值、`activityHoldDefaultsSameRefInSellGateLayer=true`、`stallQuietDefaultsModeEqualsModes0=true`；`jsOnly` 记 DOMAIN 及值数组未冻结、两 DEFAULTS/MODES 冻结 |
| 13 | `sell_pass_gate_ids_exact_and_source` | `SELL_PASS_GATE_IDS` + 来源 + `StrategyEngine.normalizeSellKind` | `['weak_zhuang']`、length=1；`sourceFile`/`sourceLine=147`/`sourceLineText` 逐字；未知 `foo` 错误文案逐字；合法 `weak_zhuang` → `{sellKind:'detection',passGate:'weak_zhuang'},error:null`；`jsOnly:{frozen:true}` |
| 14 | `entry_small_sell_bundle_constants_leg_exact` | 五导出全量 | 常量与键序、condition 全文、leg 全字段（含 description 全文、priority=0、maxExecutions=null、leg 键序）、`legConditionEqualsCondition=true`；`jsOnly` 三项 frozen=true |
| 15 | `entry_small_sell_bundle_signature_fn_table` | `isEntrySmallSellBundleExitCondition` 13 组 | 见 §8.3-2（5 true / 8 false） |
| 16 | `burst_cooldown_constants_exact` | defaults + 4 crew 常量 | `15/0.1/8/30/0.05`（含键序数组）；`60000/5000/5000/2000`；`jsOnly:{BURST_COOLDOWN_DEFAULTS_frozen:true}` |
| 17 | `holder_concentration_constants_exact` | 12 常量 + `LEVEL_BUCKETS` + `exportNames` | 见 §10.1；`exportNames` 14 项；`jsOnly:{LEVEL_BUCKETS_frozen:false}`（归属 T4h，当前已录于本文件） |
| 18 | `holder_concentration_judge_table` | A1-A7/B1-B4/C1-C4/D1-D5/E1-E4 全分支输入 | 输出 `{level,bucket,branch,trace}` 逐键（归属 T4h；当前**已录制于本文件**，T4h 引用同一文件/id，不双录） |
| 19 | `frozen_flags_summary` | 全共享常量 `Object.isFrozen` 汇总 | `AGGREGATOR_ROUTER_ADDRS_frozen:false`、`MARKET_MAKER_BUY_TYPES_frozen:true`、`MARKET_MAKER_BUY_TYPE_SET_frozen:false`、`CHEAT_LEVEL_SCORES_frozen:false`、`SELL_CAP_LINES_frozen:true`、`SELL_POLICY_VALUE_DOMAIN_frozen:false`、6 个值数组 frozen 均 false、`STALL_QUIET_HOLD_MODES/DEFAULTS/ACTIVITY_HOLD_DEFAULTS` true、`SELL_PASS_GATE_IDS` true、entry-small 三对象 true、`BURST_COOLDOWN_DEFAULTS` true、`LEVEL_BUCKETS` false |

---

## 13. 验收测试清单

### 13.1 Rust 单元测试（建议名，crate `richer-core`）

- `routers`：`routers_exact_nine_lowercase_and_gmgn`、`routers_raw_vs_lowercased_lookup_contract`、`routers_gmgn_member`、`routers_fixture_parity`
- `market_maker_types`：`mm_types_order_len_13`、`mm_is_buy_type_strict_membership`、`mm_condition_strings_byte_exact`、`mm_fixture_parity`
- `act_stage`：`act_stage_const_80`、`is_cold_stage_truth_table_and_nonfinite`、`act_stage_fixture_parity`
- `cheat_level_scores`：`cheat_level_scores_full_table_no_abnormal`、`cheat_grade_projection_unknown_null`、`cheat_level_scores_fixture_parity`
- `sell_cap_lines`：`sell_cap_lines_and_usd_rate`、`sell_cap_usd_note_js_number_format`、`sell_policy_domain_modes_defaults_exact`、`sell_pass_gate_ids_exact`、`sell_cap_lines_fixture_parity`
- `entry_small_sell_bundle`：`entry_small_sell_bundle_objects_and_strings_exact`、`is_entry_small_sell_bundle_condition_includes_semantics`、`entry_small_sell_bundle_fixture_parity`
- `burst_cooldown_exit`（常量部分）：`burst_cooldown_defaults_and_crew_consts_exact`、`burst_cooldown_constants_fixture_parity`
- （后续 T4h）`holder_concentration`：`holder_constants_exact`、`judge_holder_concentration_branches_and_price_exempt`、`holder_concentration_fixture_parity`

> 每个 `*_fixture_parity` 读 `rust/fixtures/core/fa-shared-constants.json`，按 core-pure-modules §13.0.4 比较器契约（编码后的标准 JSON，逐位/浮点容差）。

### 13.2 JS 侧对拍锚（回归时必须确认未变）

```bash
node test/_test_gmgn_router_share.cjs
node test/_test_fa_early_trades_factors.cjs   # 基线既有红：20 通过 / 1 失败（F5 源码锁 state 仍含 _earlyBuyBnb/_earlyFamousBuyBnb 两字段）；本文件相关 tradesRouterPct 断言全过，非本改动回归
node test/_test_gmgn_user_pct_factor.cjs
node test/_test_fa_deferred_wallet_feeding.cjs
node test/_test_mm_early_organic_absorption.cjs
node test/_test_mm_early_sellpoint.cjs
node test/_test_mm_early_sellpoint_block.cjs
node test/_test_t440_sell_split_legs.cjs
node test/_test_entry_premise.cjs          # L759-762 子集；整文件 I1 旧断言既有红，仅看该段
node test/_test_stall_restart.cjs
node test/_test_cheat_grade.cjs
node test/_test_sell_point_type_router.cjs
node test/_test_weak_zhuang_system.cjs
node test/_test_entry_small_sell_bundle_exit.cjs
node test/_test_burst_cooldown_exit.cjs
node test/_test_holder_concentration_factor.cjs   # 后续 T4h 前置锚
```

基线状态注记（QA §0.1 实测，供回归判定，不视为本 spec 改动引入）：`_test_fa_early_trades_factors.cjs` 在基线 `093732b3` 即为 **20 通过 / 1 失败**（失败项 F5：`state` 仍有三字段 `_earlyBuyBnb/_earlyFamousBuyBnb`），但本文件相关的 router 因子断言通过；`_test_entry_premise.cjs` 整文件另有 I1 旧断言既有红（只看 L759-762 段）。其余本表测试在基线全绿。

### 13.3 inactive pointType / 门臂临时开启对拍

- 本文件的共享常量本身不新增 pointType/门臂/因子键；但两处**全集常量**必须纳入 M1/M3 全量对拍：
  - `marketMakerBuyTypes`（13 项）与 `MM_SHAPE_EXEMPT_BUY_TYPES`（10 项）各自的全部类型纳入 `pointtype-arm-matrix.json` 覆盖统计（含 `active:false` 的 `market_maker_low_pit` 等在豁免清单中的留存语义；对拍时按源码清单一致即可，不改注册表）。
  - `sellPointTypes` 7 档 policy 依赖 `SELL_CAP_LINES`/`SELL_POLICY_VALUE_DOMAIN`/两对象缺省：M1-T2 路由实现须全 7 档（含 normal 兜底）逐档对拍；本文件只锁常量值，不单独开关类型。
- `CHEAT_LEVEL_SCORES` 覆盖 `grade/level/sbw/activity/dominance` 全档位（含 `activity.ultra` 等即使当前类型未用到的值），M3 `cheat-grade` 改引用 core 后须跑 `_test_cheat_grade.cjs` + 42 票黄金集对拍。

### 13.4 台账/归属同步（需 Lead/PM 操作，本 spec 不改 JSON）

- `crate-dependency-adjudication.md` §2 #3/#4/#6/#8/#12/#13/#14/#15/#16 指定归属与 `ledger.json`/`test-matrix.json` 当前条目有不一致：`burst_cooldown_exit` 当前 test-matrix `suggestedCrate=richer-analysis`、`mm_shape_monitor`/`mm_strong_shape_lost`/`entry_small_sell_bundle_exit`/`holder_concentration_factor` 同为 `richer-analysis/pending-triage`；`market-maker-types`/`sell-point-type-router` 等 mix 归 `analysis.point-type-router`。按裁定应更新：常量/纯叶子 → `richer-core`；`holder_concentration-factor` → `richer-fa`；`sell-point-type-router` 主体 → `richer-strategy`。见 §14。
- `SELL_PASS_GATE_IDS` 从 `sell-gate-layer` 下沉 `richer-core::sell_gate_ids`；M3 时 `sell-gate-layer` 必须改为引用该常量（不复制），并同步 `StrategyEngine` 消费点。

---

## 14. OPEN-QUESTIONS / 需 Lead 确认

1. **`holder-concentration-factor.js` 归属与 fixture**：裁定 §2 #15 / §3.3 为 `richer-fa`（T4h），但 `test-matrix.json` 当前 `suggestedCrate=richer-analysis`；请 Lead 同步台账并确认 T4h spec 文件名（本文 §10 仅引用面/精确值登记）。fixture 现状已录制 `holder_concentration_constants_exact`/`holder_concentration_judge_table` 于 `fa-shared-constants.json`（19 例之一）；规范化归属：常量+judge 表由本文件唯一持有，T4h 引用同文件同 id 不双录，若 Lead 批准迁移 judge 表，须同步删本文件对应例与本节/§12 行。**无行为分歧**。
2. **`SELL_PASS_GATE_IDS` 落点**：裁定建议 core `sell_gate_ids.rs`（当前在 `sell-gate-layer.js`）；本 spec 按 core 写，M3 需同步改引用；若 Lead 决定改放 `richer-strategy`，仅路径变化、值与文案不变。
3. **`market_maker_low_pit` 在 `MM_SHAPE_EXEMPT_BUY_TYPES` 中但不在 `MARKET_MAKER_BUY_TYPES`**：JS 现状（L52-65 注释称 Round 追加前清单，旧类型留档）且 `_test_mm_shape_monitor.cjs` 未单测该成员；本 spec 按源码锁定两者清单、不合并。请用户/Lead 知悉（若未来删除 `low_pit`，须同步改豁免清单与 fixture）。
4. **`SELL_POLICY_VALUE_DOMAIN` 未冻结且 `spikeExempt` 值域只列 `'skip'`**：`'active'` 由 router 的 `validatePolicyDims`/覆盖逻辑处理；本常量 spec 原样保留，不将 `'active'` 加进数组（否则改变 `SELL_POLICY_VALUE_DOMAIN` 对拍值）。
5. **`sellCapUsdNote` 的 JS `Math.round`/数字格式化**：依赖 `richer-core::jsnum` helper；若 `jsnum` 尚未提供 `Number::toString` 最短往返格式，本模块不能在卖腿备注文本上对拍（需先完成 `js-numeric.md` 前置）。仅对现行非负有限输入给出 fixture 表（§7.2）。
