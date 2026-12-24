# QA 预审报告：M3 point-type-routing（pointType / sellPointType 运行时语义 spec）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/market-analysis/point-type-router.js src/market-analysis/sell-point-type-router.js src/market-analysis/market-maker-types.js src/market-analysis/module-registry.js src/trading-engine/core/gate-layer.js src/trading-engine/core/sell-gate-layer.js src/market-analysis/factor-pre-buy-check.js src/trading-engine/core/factor-sell-filter.js` 为空
- 当前 HEAD：`5744dfdc`（审阅基于 `docs/rust-migration/specs/richer-analysis/point-type-routing.md` 工作树版本，1192 行）
- 上游参照：`docs/rust-migration/pointtype-arm-matrix.json`、`docs/rust-migration/active-surface.md`、`docs/rust-migration/design/crate-dependency-adjudication.md`、`docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md`、`docs/rust-migration/specs/richer-analysis/{factor-checks,tpa-sell-gate}.md`、现有 Rust `richer-strategy` / `richer-core`
- 方法：逐节对照 JS 源码、Node v23.4.0 零 DB / 零网络探针、相关 `test/_test_*.cjs` 独立重放；只创建本报告，不改 spec / 代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `specs/richer-analysis/point-type-routing.md` | **NEEDS-FIX** | 数据面（29 pointType / 7 sellPointType / 119 臂 / 490 键 / 附录 A-B-C / 主包 22 买腿映射）实测与 JS 0 差异，`classify*`/policy/snapshot 实测一致；但 **Lead 先行裁定 Q1/Q2/Q12 均未写入 spec**（仍写成待定/建议，且 §7 设计出重复注册表），**§2.4 旧 Jev 门链要求与 §4“不迁”自相矛盾**，**armed 模式语义句写反了常规臂链（会改变 weak/steady/smart 拦截行为）**，以及 **负例/坏注册表 fixture 的测试注入路径缺失**。 |

> 核心实测：29 pointTypes 与 matrix 在 `id/active/label/condition/policy` 上逐项 JSON 相等（0 差异）；7 sellPointTypes 在 `id/active/label/note/policy` 上 0 差异，且 `sellPointTypeConditionText` 7 条逐字等于附录 C；附录 A/B/C 与 JS 源码逐字相等；`GATE_ARM_CODES` 119 键 / 120 唯一子码 / 1 门双码；policy 引用 214 Activate + 6 Exempt、去重 113 名、3 惰性名 + 10 dormant 子码、8 个 `policyMissingFromGateArms` 名全部对上；FA 键 490 / PreBuy 82 / GMGN 28；主包 `PACK_DEFINITION` 22 买 / 40 卖，§2.5 的专属腿优先级映射逐项一致；`assertPointTypesValid`/`assertSellPointTypesValid` 在 490 键域均 0 错通过。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 注册表 / 矩阵 / 常量

| 探针 | 实测结果 |
|---|---|
| `require('./src/market-analysis/point-type-router.js')` 导出数 | 32（与 spec §0.1 一致）；`sell-point-type-router.js` 19；`market-maker-types.js` 5 |
| `POINT_TYPES` ↔ `pointtype-arm-matrix.json.pointTypes` | 29 ↔ 29；`id/active/label/condition/policy` 逐项 `JSON.stringify` 相等（0 差异，含 policy 键序）；矩阵无 `premise` 字段；JS 7 条带 premise（`mm_early_sellpoint_block/famous/peakcap/effective_buy/absorption_rebound/sellpoint/early_confirm`），值完全相同 |
| `SELL_POINT_TYPES` ↔ matrix.sellPointTypes | 7 ↔ 7；`id/active/label/note/policy` 0 差异；矩阵无 condition；`sellPointTypeConditionText` 7 条与附录 C 逐字相等 |
| 附录 A（29 条 condition 文本） | 28 条非 normal 逐字相等（0 差异），normal 为 `null` |
| 附录 B（29 条 `_refsOf`） | 数量与顺序全部相等（0 差异；最大 refs 数 29，非 spec §7 L904 写的“~10-70 键”） |
| 附录 C（7 条 condition / note / policy / refs） | 全部逐字相等，含 `sellCapUsdNote` 表（40→`$29.8K`、27→`$20.1K`、13.4→`$10K`、8.1→`$6K`、6→`$4.5K`、10→`$7.5K`、12.5→`$9.3K`） |
| `GATE_ARM_CODES` | 119 键、120 唯一子码；仅 `fam_holding` 双码 `[fam_holding_thin, fam_holding_dumping]`；与 matrix `codes` **集合相等**（matrix 为排序列表，JS 键序非排序——若 fixture 要锁序须按 JS 原序录制） |
| policy 引用统计 | Activate 214 引用/110 名；Exempt 6 引用/5 名；并集去重 113 名；不在任何门子码的 3 名=`act_low, arb_bot_holdings, oversell_residual`；未被引用的 10 个 dormant 子码=`quiet_hold_mcap_low, quiet_hold_top2_concentrated, hhr_weak_rebound_low, mm_late_shape_broken, mm_pure_pair_share, mm_famous_heavy, high_hold_machine_net_buy, mm_early_micro_bundle_single, mm_early_first_block_share_high, high_hold_block_liquidity_heavy`；`policyMissingFromGateArms` 8 名全部有 §2.6.1 溯源 |
| FA 键集 | JS `FactorBuilder.getAvailableFactorIds().size = 490`；Rust `FA_BASELINE_FACTOR_IDS` 490 与 matrix `factorKeys.keys` 集合相等；PreBuy 82、GMGN 28 |
| 主包 v185 腿映射 | `scripts/deploy-trading-strategy.cjs` `PACK_DEFINITION`：22 买 / 40 卖；买腿 pointType↔priority 与 spec §2.5 专属腿列逐项一致（含 P22/P23 回补、P33/P34 双腿、P30、P41、13 类做市腿） |
| `point_types_v1.json` ↔ JS `POINT_TYPES` | `id/active/label/condition/policy` 0 差异；**但 JSON 中 22 条无 premise 条目显式写 `"premise": null`，JS 条目无该键**（7 条有 premise 对象）→ spec L44 “与 JS 逐字一致，实测 0 差异”仅在五字段语义层成立，raw JSON 形状并非 0 差异（T2 Rust 解析为 `None`） |
| 条件文本引用扫描 | 29 pointType + 6 sellPointType 条件无任何 `narrative*` token；`gmgn*` 仅 `gmgnRouterBuySharePct`；除引号内类型 id、`downtrend`、`stall` 外全部 token ∈ FA 490（含 `profitPercent`）；`assertPointTypesValid(490 keys)` / `assertSellPointTypesValid(490 keys)` 均通过 |

### 0.2 `classify*` / policy / snapshot 探针

| 探针 | 实测结果 |
|---|---|
| `classifyPointType({}) / (null) / (undefined)` | 均 `{"type":"normal","label":"未归入任何类型（丢弃不交易）","policy":{},"version":"PT333","snapshot":{}}`；返回键序 `type,label,policy,version,snapshot` |
| rhythm 命中表 + `effectivePointTypeActive(null)` | `market_maker_rhythm_pit`，snapshot 22 键且顺序 = `_refsOf` 序；`policy` 为注册表原引用；键 `{market_maker_rhythm_pit:false}` → `normal` |
| MOYNOK 黄金坑表 + `{famous_holder_cold_pit:true}` | `famous_holder_cold_pit`（全注册表缺省 active 表下为 `normal`，因该类型 inactive） |
| `activeById` 语义 | `hasOwnProperty` 才覆盖；缺键回落 `type.active !== false`；值仅 `=== true` 激活（`'true'` 不激活）；原型上的键不覆盖（`Object.create({famous_holder_cold_pit:true})` → `normal`） |
| 快照怪癖 | `{downtrend:1}` 命中 `downtrend_recovery_reentry` 时 snapshot 含 `downtrend:1`；`{stall:2}` 同理；键存在值为 `undefined` 也写入 snapshot（`hasOwnProperty` 为真）；缺失键不写；null 值写 null；`Map` 因子表可命中但 snapshot 为空（jsOnly）；Proxy getter 抛错被 evaluate 的 try 吞掉 → 继续后续类型最终 `normal` |
| sell 档位边界 | mc `5.999→normal, 6→low_cap, 8.099→low_cap, 8.1→mid_cap, 13.399→mid_cap, 13.4→high_cap, 26.999→high_cap, 27→ultra_cap, 39.999→ultra_cap, 40→mega_cap`；NaN/`"30"`/null → `normal`；pp `-25/-25.001→market_maker_loss`，`-24.999→ultra_cap`；首达年龄 `180→mega_cap`、`180.001/null/undefined→ultra_cap`；13 类做市类型全 mega、非做市类型/null/数字均 ultra_cap |
| sell 快照 / policy | 默认无覆盖返回注册表 policy 原引用；star/own 产生新对象且层序 `type.policy → '* ' → own`，对象维度整覆盖；`({}, {activeById:{normal:false}})` → `null`；`ultra_cap:false` mc=30→`high_cap`，`mid_cap:false` mc=9→`low_cap` |
| `effectivePolicyObject` | `{stallQuietHold:{mode:'extend'}}`→补全 4 键 defaults；`{}`→defaults 克隆；`'skip'`→`'skip'`；`{activityHold:{maxLossPct:5}}`→`{minActBnb30s:0.49,maxLossPct:5}` |
| `deriveEarlyConfirmCondition()` | 290 字符，与 spec §2.9 L668 逐字相等；参数化为 `'tokenAgeSec >= 3'` 抛 `[pointType] 早买确认判据派生：片段「tradedBlkCount >= 8 AND 」在普通做市币判据中应恰出现一次，实际 0` |
| `assertSellPointTypesValid` 负例 | 坏 active→`[sellPointType] 类型 market_maker_loss 缺 active 布尔字段`；空 note→`…缺 note（美元备注——用户裁定「备注中补充美元市值」）`；未知 policy 维度→`… policy 携带未知维度 foo`；未知因子→`[sellPointType] 类型 ultra_cap condition 非法：未知因子: zzFake`；语法错裸抛 `期望右操作数`；normal 非末位→`[sellPointType] normal 兜底类型必须位于阶梯末位` |

### 0.3 独立运行 JS 单测锚

| 测试 | 实测 | 与 spec §5.4 对照 |
|---|---|---|
| `_test_point_type_router` / `_test_sell_point_type_router` | 90/90、107/0（exit 0） | 一致 |
| `_test_point_type_card_quota` / `_test_point_types_picker` | 18/0、41/0 | 一致 |
| `_test_gate_layer` / `_test_sell_gate_layer` | 120/0、164/0 | 一致 |
| `_test_bought_by_point_type` / `_test_live_restore_point_type` | 7/7、5/0 | 一致 |
| `_test_token_returns_point_type` / `_test_signals_leg_lookup` | 89/0、61/0 | 一致 |
| `_test_fp_arm_add_mix` / `_test_fp_arm_prune` | 59/0、162 断言 | 一致 |
| `_test_backtest_skip_normal_signal` / `_test_t432_pointtype_gates` | 15/0、8/0 | 一致 |
| `_test_quiet_hold_low_turnover_type` / `_test_mega_cap_first_reach` / `_test_t429_momentum_types` | 17/0、9/0、19/0 | 一致 |
| `_test_mm_early_organic_absorption` / `_test_mm_split_t409` / `_test_mm_regular_type` / `_test_mm_late_type` | 18/0、47/0、35/0、20/0 | 一致 |
| `_test_high_hold_retail` / `_test_early_pullback_hold_refined` / `_test_epr_absorption` / `_test_smart_money_trend_climb` | 48/0、13/0、28/0、31/31 | 一致 |
| `_test_sellpoint_cur_block_factors` / `_test_mm_early_sellpoint` / `_test_mm_early_sellpoint_block` / `_test_sellpoint_round0d_types` / `_test_sellpoint_round0e_types` / `_test_round0f_types` | 23/0、14/0、18/0、12/0、13/0、14/0 | 一致 |
| `_test_sell_debounce_leg_config` / `_test_strategy_pack` / `_test_strategy_library_validate_legs` / `_test_clone_experiment` | 282/0、88/0、81/0、117/0 | 一致 |
| 基线红：`_test_factor_gate_categories` | 124/6 | 一致 |
| 基线红：`_test_entry_premise` | exit 1，I1 失败（1 失败） | 数量一致，**失败原因描述有误**（见 §3） |
| 基线红：`_test_high_hold_gate_arms` / `_test_market_newborn_hot_arm` / `_test_corrective_reentry` / `_test_high_hold_launch_mcap_dump` / `_test_high_hold_gap90_arm` | 58/9、8/3、30/4、8/2、11/3 | 一致 |
| 基线红：`_test_loop0635_base_arms` / `_test_loop1355_base_arms` / `_test_loop0237_base_arms` / `_test_prior_buyers_gone_arm` | 4/3、7/1、6/4、30/5 | 一致 |
| 基线红抽查 `_test_mm_*_arm`（big_block_buy / holder_stall / tail_quiet / pull_speed / burst_then_dry / exact_roundtrip / famous_heavy / first_block_pump_fade / first_block_small_bundle / holder_recent4_weak / low_block_liquidity / machine_net_buy_heavy / multi_wallet_bundle / thin_main_blocks / early_same_wallet_roundtrip） | 6/5、15/8、8/5、23/5、28/10、12/6、9/5、10/6、8/5、10/2、6/5、5/2、18/4、8/4、5/4（对应文件名 `_test_mm_pull_speed_arms.cjs`） | 计数一致；spec 写 `pull_speed` 应写全名 `_test_mm_pull_speed_arms.cjs` |

> spec §0.2 L89 写“本 spec 直接锚定 73 个以上测试（见 §5.4）”：实际 §5.4 仅出现 **46 个唯一测试文件**（全存在；计数可能按断言/子段统计，请修正口径）。

### 0.4 门层 policy 消费与引擎消费点（源码对照）

- `gate-layer.js` `resolveGateActivation(policy)` / `gateUsage(activation)` 与 spec §2.4 表逐项一致（含 `gateUsage(null)` 的 `{fp:true,tpa:false,af:true,cheat:true,bp:true}`）。
- `cheatOnly`：`CHEAT_CLASS_ARM_CODES = ∅`，`filterArmsByClass(..., 'cheat', ...)` 在无 add 时返回空臂 → 恒放行；与 spec L380 一致。
- **armed：`evaluateFactorPreBuy` L5223 `regularNeeded = ... (!allowArms || allowArms.some(c => REGULAR_ARM_CODES.has(c)))`，allow 走 `filterArmsByClass` L5194-5202 对 `parts.arms`（含常规臂链命中）按 `allowed` 过滤**；`suspected_weak_zhuang`/`smart_money_trend_climb`/`steady_trend_climb` 的 allow 均含 `fam_holding_thin,fam_holding_dumping,holder_trend_loss`（三者是仅有的 3 个常规臂码）→ **armed 下常规臂链确实参与拦截**（见 B5）。
- `factorCheckArmExempt` 仅 `activation.fp !== 'skip'` 传 FP（`AbstractTradingEngine.js` L2155）；armed 只传 `armAllow`，不传 exempt（L2160）；additive 传 `armAdd`，非 skip 且 exempt 非空时同时 `armExempt`（L2155/L2161）——与 spec §2.4 一致。
- `_gateLayerEvaluate` 读取 `pointTypePolicy` → `resolveGateActivation` → `gateUsage` → 分派；`gateLayer.pointType` 只在 `buildGateLayerSection` 取 `pointTypeInfo` 的 `{type,label,version}`；`metadata.pointType` 在 `FourMemeWssTradingEngine.js` L2811-2827（resume 路径同样分类）、`BacktestEngine.js` L3096-3099 条件 `_signalGateReal`；normal 丢弃返回字面量与 spec 一致。
- `_sellDebounceTypeKey`（`AbstractTradingEngine.js` L2924-2930）与 spec §1.6(c) 逐行一致：无 `sellDebounceByType`→null；`fsf.pointType.type` 为字符串优先（注意 spec 只写“优先用 fsf.pointType.type”，JS 还校验 `typeof === 'string'`）；否则现调 `classifySellPointType(factors || {}, {activeById})`（不传 policyById）。
- fpRetry：`__fpRetryTickInner` L1925 统一门层重评以当刻 factors 重分类带 policy；L1935 注释与代码不覆写 `metadata.pointType`，只落 `gateLayer.pointType`；通过后续跑路径重分类覆写——与 spec §1.6(a)⑤ 一致（仅统一门层路径；旧链不带 policy，见 B4）。
- premise：`entry-premise.js` `premiseOverdue` 严格 `>`、`createPremiseEvaluator` 异常/缺类型 false；`_premiseObserve`/`_premiseConfirmGate` 与 spec §2.9 一致；`CONFIRM_GATE_SKIP_ARM_CODES` 12 项；`stripConfirmGateSkipArms` 只过滤 `factorCheckArmActivate`；FA `entryPremiseFailed` 写点（L10589）与 `_premiseArmAtFill`、`markEntryPremiseFailed` 行为一致。
- 停用依赖隔离：条件文本无 `narrative*`、仅 `gmgnRouterBuySharePct`；`mm-shape-monitor.js` `MM_SHAPE_EXEMPT_BUY_TYPES` 10 类与 `_MM_POSITIVE_TYPE_RE` 13 类与 spec 一致；`stall-sell-leg.classifyExitKind` 常规/`profitLockExit`→`mm_exit` 与 spec §2.8 一致。

---

## 1. 已核对一致（无需修改）

1. **注册表数据面**：29 pointType 的 id/顺序/active/label/condition/policy/premise（7 条）、7 sellPointType 的 id/顺序/label/note/policy/展开条件、13 做市类型、附录 A/B/C 与矩阵/JS 源码完全一致；`GATE_ARM_CODES` 119 键、子码映射、policy 反向引用、8 个非门名溯源、10 dormant 子码全部核对一致。
2. **classify 算法主体**：§1.2/§1.3/§2.1/§2.2 的循环、active 判定、condition==null 兜底、try/catch 异常方向、首匹配阶梯、normal 丢弃、返回键序、snapshot 键集/键序、`_refsOf` 正则（含引号内 token、大小写过滤）、Map/undefined/null 行为与 JS 源码逐条一致。
3. **policy 与覆盖语义**：`resolveGateActivation` / `gateUsage` 全维度、`effectiveSellPointTypePolicy` 原引用/star/own/整维覆盖、`effectivePolicyObject` 四例、`validatePolicyDims` 全错误、`resolve*Override` 要点、`assertLegPointTypeBindings` 28 vs 29 差异、`cardQuota` 缩放语义均一致。
4. **运行时消费契约**：normal 丢弃字符串/回测 `writeNormalSignals`、metadata `pointType`/`sellPointType`/`sellGateLayer` 留痕、`gateLayer.pointType` 形状、`_sellDebounceTypeKey`、`boughtByPointType` 写一次与恢复、cardQuota、premise 状态机关键节点与 JS 源码一致。
5. **测试锚与基线红**：§5.4 列出的 46 个测试文件全部存在；核心绿测计数与基线红计数经独立重放一致（除 §3 所述 `_test_entry_premise` 失败原因措辞）。
6. **停用依赖**：§4 的无 narrative / 仅 `gmgnRouterBuySharePct` / 无 OPB 读取结论经条件 token 扫描证实。

---

## 2. Blocking 缺口（须修正并写入 Lead 裁定后再派 rust-dev / 录制 fixture）

### B1. Lead Q1 未落 spec，且 §7 设计出与既有 T2 注册表并行的第二份 `PointTypeRuntime`（重复真相源）

**位置**：spec L6、L858（OPEN-Q1）、L879-883、L907；对撞已有实现 `rust/crates/richer-strategy/src/strategy/point_type.rs:1-84`、`sell_point_type.rs:1-107`、`richi-strategy/Cargo.toml`、`richer-analysis/Cargo.toml`、`design/crate-dependency-adjudication.md` §3.1。

**问题**：
1. Lead 已裁定：运行时分类/常量/断言落 `richer-strategy`（复用 T1 ConditionEvaluator/FactorResults），`richer-analysis` 依赖并 re-export；**T2 已迁 `point_type/sell_point_type` 与新运行时模块合并职责写清**。spec 仍保留“建议……需 Lead 定版……或维持本 spec 在 richer-analysis 目录但实现进 richer-strategy”两种选项（L6/L858），未体现定版；`richer-analysis/Cargo.toml` 当前只有 `richer-core`，未写依赖边 `richer-analysis → richer-strategy` 与 re-export 接口。
2. §7 L880 要求“新增 `PointTypeRuntime`（`OnceLock` 初始化：29 条 `{id, active, label, condition_text, ast, refs, policy, premise}`）”——这会**再造一份 29 条注册表/OnceLock**，与既有 `point_types()`（`point_type.rs:56-60` 已 OnceLock 解析 `point_types_v1.json`）和 `sell_point_types()`（`sell_point_type.rs:31-107`）重复；违反单一真相源与 Lead“避免重复 AST/环”的要求。且 `PointTypeEntry` 已含 `condition: Option<String>`、`policy: JsVal`、`premise`，`SellPointTypeEntry` 已有 7 条展开 condition/note；新增 runtime 应挂在其上而非复制。
3. L907 说补 `assert_sell_point_types_valid` + `sell_point_type_condition_text` + `effective_policy_object` + 派生常量/refs/AST 预编译 + 两个 classify——但未说这些函数是扩展 `point_type.rs` / `sell_point_type.rs`（及新增缓存）还是另起模块，也未列 `ledger.json` / `active-surface.md` 修正项（当前 ledger L105/L297 仍为 `analysis.point-type-router`/`strategy.sell-point-type-router` 分列）。

**正确期望**：
- 明确单一归属与文件职责：所有运行时分类/refs/snapshot/派生常量/`assert_sell_point_types_valid`/`effective_policy_object` 落 `richer-strategy`；分类/refs/AST 缓存以既有 `point_types()` / `sell_point_types()` 为唯一数据源（可新增 runtime 模块接收 `&[PointTypeEntry]`/`&[SellPointTypeEntry]`，或以 `OnceLock` 缓存按现有条目派生，但不得重复内嵌 29/7 条常量或重复 `point_types_v1.json` 解析）。
- `richer-analysis` 显式依赖 `richer-strategy` 并 re-export/消费；不得形成 `richer-strategy → richer-analysis` 反向边；同步更新 Cargo/ledger/active-surface（与 adjudication §3.1/§6.1 一致）。

---

### B2. Lead Q2 未闭合：FA→strategy 的 `FactorResults` 边界与“每信号一次适配/借用”无方案

**位置**：spec L859（OPEN-Q2）、L879-883、L900、L904。

**问题**：
- spec 写“需确认 `richer-fa` ↔ `richer-strategy` 的边缘类型（当前 `richer-fa` 仅依赖 core，`richer-strategy` 可依赖 `FactorResults` 公共类型抽到 core 或由调用层适配）”，仍是待确认二选一；Lead 已裁定要求明确边界与不重复构建大 map 的方案（每信号一次适配/借用）。
- 实测边界：`richer-fa::FactorMap { fields: IndexMap<String, FactorValue> }`（`rust/crates/richer-fa/src/types.rs:660-662`，`build_factor_map_inner` 返回 `Option<FactorMap>`）；`richer-strategy::FactorResults { Object(FactorObject), Map(...), Null, Undefined, Other(...) }`（`rust/crates/richer-strategy/src/js_value.rs:675-683`）；adjudication 硬规则（§3.1）要求 `richer-fa` 只依赖 core、`richer-strategy` 不依赖 `richer-fa`，因此 **`richer-strategy` 不能直接定义/调用依赖 FA 类型的适配函数**，当前 spec 的“由调用层适配”没有指定调用层、签名、生命周期与只适配一次的边界。
- 另：§7 L900 声称 snapshot 值支持 `Undefined/Null/Number/String/Bool/Array/Object/Map`，但 `FactorResults` 在 T1 中已有独立 `Map` 变体，`FactorMap` 无 Map 因子值；需明确转换表（缺失键 vs null vs undefined、数字 NaN/Infinity 编码）与消费者共享方式。

**正确期望**：明确写出：
- 一处归属（如 `richer-engine`/M2 上层或 `richer-fa` 产出端旁边）把 `FactorMap` 转为 `FactorResults`（或等价的借用视图）的实现与签名，**每次买入信号 fire（及独立的 fpRetry/premise 评估帧）只适配一次**，后续 29 类型求值/门层/条件复评共享同一结果，不得在 classify 内或按类型反复重建 490 键 map/JSON；
- 若选择把公共类型抽到 `richer-core`，需同步修订 T1 spec / `js_value` 迁移面并给出兼容方案，不能只写“或”；
- 给出性能验收断言/基准（例如 490 键表转换次数=1/信号、无逐类型拷贝）和转换语义 fixture（缺失/null/NaN/字符串）。

---

### B3. Lead Q12 未落入 spec：`assert_point_types_valid` 检查序仍写“建议/差异”，未要求改成 JS 逐类型 active→condition

**位置**：spec L49（“注意 OPEN-Q12 顺序差异”）、L686（§2.10 描述）、L869（OPEN-Q12）。

**问题**：
- Lead 已裁定 Q12：assert 检查序对齐 JS **逐类型 active→condition**。spec 仍写“建议 M3 顺手改为与 JS 同序，或冻结注册表输入为合法 JSON 并记录 divergence。默认：改为 JS 同序”；§2.10 未将其列为硬要求，也未给负例 fixture/测试名。
- JS 源码 `point-type-router.js:1570-1576`：`for (const type of POINT_TYPES) { if (typeof type.active !== 'boolean') throw ...; if (type.condition == null) continue; const ast = parseCondition(...); ... }`。**Node 实测反例**（在独立子进程中修改导出注册表）：
  - Case A：`POINT_TYPES[0].condition = 'tokenAgeSec >='`（第 0 条 condition 语法错），`POINT_TYPES[1].active = 'yes'`（第 1 条 active 非布尔）→ JS 抛 **`期望右操作数`**（第 0 条 condition 先于第 1 条 active）。
  - Case B：`POINT_TYPES[0].active = 'yes'` 且同条 condition 语法错 → JS 抛 **`[pointType] 类型 downtrend_recovery_reentry 缺 active 布尔字段（2026-11-25 起必填）`**（同类型 active 先于 condition）。
- 现有 Rust `point_type.rs:86-104` 在循环外先遍历 raw JSON 检查所有 `active`，再进入逐类型 cond/policy 循环：对 Case A 会先报第 1 条的 active 错误（与 JS 相反）；且若直接照搬“先检查完 active 再 condition”，还要注意 JS 的 active 检查发生在 `normal` 的 `condition == null` continue **之前**（normal 的 active 也要检查）。

**正确期望**：把「逐类型先 active 后 condition/premise/policy」写成 M3 硬要求并修改 Rust 现有函数（含 normal 的 active 检查）；补 Rust 单测/fixture 锁定 Case A/B 错误优先级（需可注入/手构注册表，见 B6）；更新 §0.1 的 Rust 现状标注与 OPEN-Q12 为已裁定。

---

### B4. 旧 Jev/混代门链：§2.4 要求“M3 保留两路径差异”与 §4“旧 Jev 代路径不迁”及 Gate 0 排除面自相矛盾

**位置**：spec L386（§2.4 旧门链末尾“M3 迁移须保留两路径差异（现役全因子代走 unified；fpRetry 重评也走 unified）”）、L862（OPEN-Q5“建议 Rust 保留两路径（M2 引擎层）”）；对撞 L738（§4“Jev 代检测链（不迁）……旧 Jev 代路径不迁”）、`active-surface.md` L29（“不迁 Jev/LLM 代码”）、`factor-checks.md` §5.3 L909-914（`cheatCheck|actFrontGate|buyPointCheck` 的 `'v1'`/Jev 路径 fail-fast 拒绝）。

**问题**：
- `_gateLayerUnified` 的 JS 条件（`FourMemeWssTradingEngine.js:501-507`、`BacktestEngine.js:825-831`）要求三模块皆 `_packFactor`（v2）且 service factorMode；旧门链（`_factorGateEvaluate` / `_actFrontGateEvaluate` / `_cheatGateEvaluateBinary` / `_bpGateEvaluate`）只服务 Jev 代/混代 v1 包滚动回滚。按 Gate 0 与 `factor-checks` 的 v1 fail-fast 裁定，Rust 侧 v1 包应拒启，旧链不可达；但 §2.4 要求“M3 保留两路径差异”，会迫使 M3 重新引入 Jev 时代行为/服务或形成不可测死路径；同时 §2.4 写的“旧门链 skip 早退/不消费 Activate/Exempt/Exempt 仅非 skip”若被 Rust 实现为可达路径，会与 §4 停用隔离冲突。
- 另：spec L386 说“fpRetry 重评也走 unified”是对的，但 L217 未说明旧链 fpRetry 不带 pointTypePolicy（`AbstractTradingEngine.js:1920-1934` 仅 unified 分支重分类带 policy），两处对旧链的行为口径也不一致。

**正确期望**：二选一并写死：
- 若遵守 Gate 0/Jev v1 fail-fast：明确旧门链（Jev/混代 v1）**不在 Rust M3 迁移范围**，仅迁移 unified（全因子代 v2）policy 消费；`resolveGateActivation`/`gateUsage` 纯函数保留；v1 包按 module-registry fail-fast 拒启（与 factor-checks Q4 对齐），把 §2.4 L386 改为“仅记录 JS 现状，Rust 不实现旧链”并删去“M3 迁移须保留两路径差异”；
- Lead 另有裁定保留旧链则需明确去除 Jev 依赖的可达子集及测试范围，并同步 active-surface；当前“两份文档互相矛盾”不能放行。

---

### B5. §2.4 armed 模式“常规臂链不参与拦截”与 JS 源码相反（会改变 weak/steady/smart 的实际拦截行为）

**位置**：spec L378（armed 行：`只拦 armAllow 内臂码（候选集=常规臂链命中 + 显式臂命中，经 filterArmsByClass allow 过滤；链序首命中=拒因）；常规臂链不参与拦截`）。

**JS 实测/源码反例**：
- `factor-pre-buy-check.js:5223`：`regularNeeded = !pruneInactive || (armClass !== 'cheat' && (!allowArms || allowArms.some((c) => REGULAR_ARM_CODES.has(c))))` —— armed 时若 allow 含常规臂码，常规臂链**会被执行**。
- `REGULAR_ARM_CODES` = 全部子码 − `ACTIVATION_ONLY_ARM_CODES` = **仅 3 个**：`fam_holding_thin, fam_holding_dumping, holder_trend_loss`。
- Node 探针：`suspected_weak_zhuang` / `steady_trend_climb` / `smart_money_trend_climb` 的 `factorCheckArmActivate` 均包含上述 3 个常规臂码（15/16/15 臂中 3 个为常规臂）；`filterArmsByClass` L5194-5202 的 allow 分支对 `parts.arms`（含常规臂链命中）按 `allowed` 过滤后返回首个命中，因此这些 armed 类型的 regular 臂命中**会拦截**（仅未被 allow 的其它常规臂不拦）。
- 若 Rust 按“常规臂链不参与拦截”字面实现，会漏掉 weak/steady/smart 的 `fam_holding_*` / `holder_trend_loss` 拒绝；当前主包 v185 这批腿是 active 的。

**正确期望**：改为“候选集=常规臂链命中 ∪ 显式臂命中，统一经 `filterArmsByClass` 按 `allow` 过滤（不在 allow 内的臂不拦）；allow 是否包含 `REGULAR_ARM_CODES` 决定常规臂链是否需要计算（`regularNeeded`）；链序首命中=拒因”，并加 armed 含常规臂（`fam_holding_thin`/`holder_trend_loss`）与不含常规臂（rhythm）两类对拍 fixture。

---

### B6. 负例/坏注册表 fixture 与 `assert*` 可测试性缺失（静态 OnceLock 注册表不可注入）

**位置**：spec L687（§2.10 `assertSellPointTypesValid(factorKeys)` 签名/检查序）、L768-771（§5.2 要求 29 类正/近失、坏 active/坏 note/坏 condition/坏 policy 负例）、L791（测试名 `sell_point_type_assert_valid`）、L880-898（API 全部只收 `fa_keys`，注册表来自静态 `OnceLock`）。

**问题**：
1. JS 验证负例可直接修改导出的 `POINT_TYPES` / `SELL_POINT_TYPES`（**实测可写**：`SELL_POINT_TYPES[0].active='yes'` / `.note=''` / `.policy={foo:'skip'}` / `.condition=()=>'marketCap >='` 后调 `assertSellPointTypesValid` 均得到预期错误；`POINT_TYPES` 同理可改）。Rust 现有 `point_types()` / `sell_point_types()` 返回 `&'static [...]` 且 `OnceLock` 只初始化一次；spec 给出的 `assert_sell_point_types_valid(fa_keys: &FactorKeySet)` / `assert_point_types_valid(fa_keys)` 没有注册表入参或测试注入面，**无法在 Rust 中构造坏 active/note/policy/condition 负例**；`classify_*` 要测“AST 解析失败该类型不命中”（§3.2 #9）也无法从静态合法注册表触发。
2. 同类问题也影响 `PointTypeRuntime`（L880）若预编译 AST 失败分支：需要可注入的入口或内部 `*_for_registry` 函数。
3. 正例 fixture 的 active 表 recipe 不够可执行：§5.2 L768 写 `classifyPointType(fx, {[id]:true})`，但缺键回落 `type.active !== false`（L133/§2.1），只传 `{[id]:true}` 会被注册表缺省激活的高优先级类型抢走（spec L769 也点名了 low_pit/early_sellpoint_*/high_hold_retail 等）；需明确统一录制法（如构造完整 29 键表：目标 `true`、其余全部 `false`，再单独测阶梯顺序/缺键回落），否则 oracle 录制不可复现。

**正确期望**：
- 在 §7 明确可测试接口（例如 `assert_point_types_valid_for(registry/raw_json, fa_keys)`、`assert_sell_point_types_valid_for(registry, fa_keys)`、`classify_*_for_registry` 或 `#[cfg(test)]` 注入入口；对外公开 API 仍保持 JS 同参），并在 §5.1/§5.2 定义 fixture harness 的注册表变异/恢复 op（或说明 Rust 单测直接测内部入口）；
- 在 §5.2 给出 activeById 录制规范（全 29 键隔离表 + 阶梯顺序表两组），并补对应 fixture 清单；
- 补 `normal.active` 非布尔（JS 在 `condition==null` continue 前检查）与 `SELL_POINT_TYPES` 末位校验的负例顺序（与 B3 同一组 fixture）。

---

### B7. JS quirk 分歧（OPEN-Q3 / OPEN-Q8）未获裁定也未登记 `divergence.json`

**位置**：spec L201（“Rust 用显式 map 查找不复刻原型链”）、L860（OPEN-Q3 默认“不复制 Object 原型链”、Map jsOnly）、L865（OPEN-Q8 非对象非 'skip' 的 spread 行为标 `jsOnly`/按 JS 原样实现——措辞二选一未定）、L201/L788/L840；对撞 `docs/rust-migration/divergence.json` 当前无 point-type 相关条目。

**问题**：
- Lead 指示“其余 JS quirk 默认逐位复刻；如需 divergence 须明确”。spec 一处说“按 JS 原样实现”、另一处说“标 jsOnly”；`divergence.json` 的规则要求“任一 Gate 必须清零相关 divergence”且现行无登记。`Map` 因子表 JS `evaluate` 可命中且 snapshot 为空是 T1 已实现 `FactorResults::Map` 可复刻的行为（不必 jsOnly）；原型链在 490 生产键无碰撞，但 fixture 若含 `toString` 等原型键会分叉。
- `effectivePolicyObject` 的 string spill 行为（`{...'abc'}` → `{'0':'a','1':'b','2':'c'}`）可精确复刻；spec 不应留“或 jsOnly”。

**正确期望**：按 Lead 默认复刻 JS 实现（至少 `FactorResults::Map` snapshot 为空、原型链查找若 T1 已有既定 OPEN-7 则须由 Lead 签字并登记到 `divergence.json`；`effectivePolicyObject` 字符串 spread 给出确定实现/测试）；若保留任何 jsOnly/偏离，必须在 spec 明确“divergence”并补 `divergence.json` 条目（DIV-M3-xxx）由 Lead 签收。

---

## 3. 非阻断勘误与精度缺口

1. **§0.1 L44 / §0.2 L86 “point_types_v1.json 与 JS 逐字一致，实测 0 差异”**：字段值（id/active/label/condition/policy）确实 0 差异，但 `point_types_v1.json` 的 22 条无 premise 项含额外键 `"premise": null`，JS 对象无该键（7 条有 premise 对象）。T2 Rust 解析为 `None` 语义等价；建议改为“五字段逐字一致；JSON 对 22 条显式 `premise:null`（语义等价）”，并在 fixture 录制约定中明确 `premise` 键存在性/序列化（`#[serde(skip_serializing_if)]`/fixture 输入形状），避免 `registry_pt333.json` 逐字段比较误报。
2. **§5.4 L838 `_test_entry_premise` 基线红原因**：实测 I1 失败是 `DEF.POLICY`（由普通做市币 policy 减去 `CONFIRM_GATE_SKIP_ARM_CODES` 派生）与当前 `mm_early_confirm.policy` 差异：现行 `mm_early_confirm` 共 35 臂，末三项为 `mm_early_same_wallet_roundtrip/mm_small_bundle_share_high/mm_post_peak_small_buy_dominant`，**不含** `mm_reg_launch_bundle_cluster_dom`（该臂在普通做市币 policy）；spec 写“当前 policy 已追加……`mm_reg_launch_bundle_cluster_dom` 等新臂”与实测不符（应描述为：普通做市币新增 `mm_reg_launch_bundle_cluster_dom` 等而早买 policy 未同步加入 `same_wallet_roundtrip` 排列/新臂，按实际 diff 重录）。
3. **§0.2 L89 “73 个以上测试”**：§5.4 唯一测试文件名 46 个（全部存在）；请改为正确口径（46 个测试文件/或按断言/段计并注明）。
4. **§5.4 L844 `pull_speed`**：实际文件名 `test/_test_mm_pull_speed_arms.cjs`（复数 arms），建议写全名以免重放找不到。
5. **§2.5 描述性子句计数笔误**（附录 A 逐字正确，不影响实现）：L454 第 9 号 `mm_early_organic_momentum` 写“早买底形（13 子句）+ …”，实际底形 12 子句（+2=14）；L469 第 24 号 `high_hold_retail` 写“14 子句”，按顶层 AND 计为 13 组；L449 第 3 号“独舞八键”与 A.3 18 子句不符。建议逐条核对描述或注明“以附录 A 为准”。
6. **§1.6 L216 交叉引用**：`见 §2.5` 应为 `见 §2.4`（§2.5 是 29 类型清单，policy 消费在 §2.4）。
7. **§1.6(c) L228 早退返回形状**：`_factorSellFilterEvaluate` 早退返回 `{blocked:false, rule:null, info:null}`（无 `pointType/gateLayer` 键）；`judgeSellGateLayer` 早退返回 `{blocked:false, rule:null, info:legacy.info, pointType:null, gateLayer:null}`（有键为 null）；§1.6(c) 把两者写成同一个形状，建议分开列明以免 M2/M5 写 metadata/测试对拍时混淆。
8. **§1.6(c) `_sellDebounceTypeKey` 精度**：JS L2926 是 `typeof fsf.pointType.type === 'string'` 才采用，非字符串会走现分类；spec 只写“优先用 fsf.pointType.type”，建议补类型检查条件。
9. **§7 L904 描述**：“snapshot 仅 refs（~10-70 键）”实际 refs 最大 29（stall_recovery_reentry），建议改“~0-29 键”。
10. **§7 L900 值类型**：`FactorObject` 存 `JsValue`（含 Map 变体），但 §1.2/§2.3 的 snapshot 输入在 JS 侧 `Map` 仅 jsOnly；建议统一口径（T1 已支持 `FactorResults::Map`）。
11. **§1.6(a)⑤ / §2.4**：旧链 fpRetry 不带 pointTypePolicy（`AbstractTradingEngine.js:1920-1934` 仅 unified 分支重分类带 policy）；若 B4 决定不迁旧链，请在 §2.4/§1.6 注明“仅 unified 路径”，避免实现者误以为旧链也要带 policy。
12. **§5.1 fixture 输出字段名**：§7 Rust 结构体字段 `type_id` 而 JS/fixture 形状是 `type`；请在 §5.1/§7 明确 serde rename/适配器映射（`type_id` ↔ `type`），否则 fixture `classify_point_truth.json` 严格比较会不匹配。

---

## 4. Fixture / 组合覆盖可实施性评估

1. **数据 fixture 可实施**：§5.1 的 `registry_pt333.json` / `sell_registry_conditions.json` / `market_maker_types_condition.json` / `premise_derive.json` / `gate_activation_matrix.json` 均可由 JS 直接录制（我已核对所有源数据可访问、值逐字一致）；注意：
   - `gate_activation_matrix.json` 的 `GATE_ARM_CODES` 子码映射须从 JS `factor-pre-buy-check.js` 录制（matrix 仅存排序 `codes` 列表，不含 subcodes；且 JS 键序与 matrix 排序不同）；`pointtype-arm-matrix.json` 不含 `premise`、sell condition 全文，全部须走 JS oracle 而非直接拷贝 matrix（OPEN-Q13 已提示）。
   - `registry_pt333.json` 的 `premise` 键缺失/null 口径须先定（见 §3.1）。
2. **逐类型/逐臂参数化开启**：
   - §5.2 的“逐 inactive 开启 / 逐 active 停用 / 10 dormant 参数化开启 / 3 惰性码无害”设计方向正确且可实施；但需按 B6 写死 `activeById` 隔离配方（完整 29 键表，目标 true 其余 false；另加缺键回落/阶梯顺序两张表），否则 `{[id]:true}` 会被缺省激活的高优先级类型抢走，录制结果不可复现。
   - 119 臂路由侧测试可实施：119 个 `GATE_ARM_CODES` 键/子码/`policy` 反向汇总、dormant 用 `factorCheckArms:'skip'`+`factorCheckArmActivate:[code]` 的 armed 透传、3 惰性码无门行/不拦截；但需与 `analysis.factor-gates` spec 的 `GATE_ARM_CODES` 单一实现约定（避免 richer-analysis 与 strategy 各一份）。
3. **负例/坏注册表**：按 B6，需补注册表注入/变异测试 API；当前 §7 API 无法直接支撑 §5.2 L771 / §3.2 #9。
4. **测试锚/基线红**：§5.4 的绿测计数和红测计数实测吻合（46 文件；详见 §0.3）；`_test_entry_premise` 失败性质描述须修正；spec 应把基线红重放范围逐行标注（避免 QA 把模板/版本源码锁红当作 Rust 回归）。
5. **主包腿映射**：§2.5 专属腿列与本地 `PACK_DEFINITION`（22 买/40 卖，v185 形状）逐项一致，可据此做组合测试；实际实验主包以 DB 最新版为准不在本地。

---

## 5. 未决风险

1. **Cross-spec 归属未统一**：`factor-checks.md` Q9 仍在问 `module_registry` 归属（`richer-analysis` vs `richer-strategy`），而 point-type-routing spec / 现有 Rust 已将 `module_registry.rs`、`point_type.rs`、`sell_point_type.rs` 放在 `richer-strategy`；B1 落定前应同步 `factor-checks.md` Q9、`tpa-sell-gate.md`（其 §2 已声明分类本体归 point-type-routing）、`ledger.json` 与 `active-surface.md`（否则 M3 两个 crate 可能双实现）。
2. **依赖裁定与 Q2 边界**：`design/crate-dependency-adjudication.md` 明确 `richer-fa` 只依赖 core、`richer-strategy` 不依赖 richer-fa；若 B2 未定，M2/M5 可能在 engine 层各写一份适配器，或误在 strategy 引入 FA 类型。
3. **T1 OPEN-7 原型链/ Map jsOnly**：若按 T1 既有选择不复刻 JS `in` 原型链，需确认是否已在 T1 被 Lead 接受并在 `divergence.json` 有对应条目；本 spec 的 Q3/Q8 需与之一致。
4. **Rust 现有 `point_types_v1.json` premise:null 与序列化**：fixture 若对注册表对象做逐键存在性比较，需约定 null 与缺失键的编码；否则 `registry_pt333.json` 对拍会出现伪差异。
5. **`richer-core` 叶子验收状态**：本 spec 只依赖既有 `richer-core` 常量/sell_cap 等（已核对数值一致）；若 `richer-core` 叶子 QA 仍有未闭合项，按项目 Gate 流程自行确认（与 M3 无新增依赖，不阻塞本 spec 的语义结论）。

---

## 6. 结论与放行条件

**`docs/rust-migration/specs/richer-analysis/point-type-routing.md`：NEEDS-FIX。**

数据面与 `classify*`/policy/snapshot 主体经独立 Node 探针与源码逐行核对无差异，可作为实现基础；以下 **7 项 blocking** 必须在派 rust-dev / 录制 fixture 前修正并由 Lead 签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | Lead Q1 未落定 + `PointTypeRuntime` 重复注册表；`richer-analysis → richer-strategy` 依赖与 re-export、文件职责、ledger 未写死 | spec L6、L858、L879-883、L907 |
| B2 | Lead Q2 未闭合：FA `FactorMap` → strategy `FactorResults` 适配归属/签名/每信号一次共享方案缺失（`richer-fa` 只允许依赖 core） | spec L859、L900、L904；`richer-fa/src/types.rs:660`、`js_value.rs:675`、adjudication §3.1 |
| B3 | Lead Q12 未落定：`assert_point_types_valid` 须逐类型 active→condition（含 normal）；JS Case A/B 反例已锁定 | spec L49、L686、L869；JS `point-type-router.js:1570-1576`；Rust `point_type.rs:86-104` |
| B4 | §2.4 旧 Jev/混代门链“保留两路径”与 §4/active-surface/factor-checks 的 Jev v1 不迁/fail-fast 矛盾；旧链 fpRetry 不带 policy 未说明 | spec L386、L738、L862、L217 |
| B5 | armed 模式“常规臂链不参与拦截”与 JS 相反：weak/steady/smart 的 allow 含 3 个常规臂码（`fam_holding_thin/dumping, holder_trend_loss`），常规臂链会拦 | spec L378；JS `factor-pre-buy-check.js:5194-5202,5223,3386-3388` |
| B6 | 负例/坏注册表/坏条件 fixture 无可注入路径（静态 OnceLock 注册表 + `assert*` 只收回 keys）；activeById 隔离录制 recipe 未写死 | spec L687、L768-771、L791、L880-898 |
| B7 | JS quirk 分歧（原型链 `in`、Map jsOnly、`effectivePolicyObject` string spread）未定版且 `divergence.json` 无登记；违反 Lead“默认逐位复刻，divergence 须明确” | spec L201、L860、L865；`divergence.json` |

> 建议修正 B1–B7 并与 §3 勘误（至少 §3.1/§3.2/§3.3/§3.7）一并更新后，做一次针对性复审（重点核对 Q1/Q2/Q12 裁定文本、旧链范围、armed 语义、负例测试接口与 fixture 清单即可，无需重审已核对一致的注册表/附录数据）。

---

## 7. r2 复验（2026-12-24，commit `2c50f542`）

**复验对象**：`docs/rust-migration/specs/richer-analysis/point-type-routing.md`，commit `2c50f542`（`docs(rust-migration): M3 point-type-routing spec r2（B1-B7 闭合）`），1398 行；实测 sha256 = `3ccc327a86e0d39ff22357611f7f70e5e0533347a9f1f16f49de8374bd8c6c5c`（与协调者提供一致）。本轮只读核对 spec / 源码 / Rust 现态并重跑探针，未改 spec 或代码；仅更新本报告。

### 7.1 r2 独立探针记录

| 探针 | 实测结果 | 对照 spec r2 |
|---|---|---|
| 附录 A / B / C 与 JS `POINT_TYPES` / `SELL_POINT_TYPES` / `sellPointTypeConditionText` | 全部逐字相等（0 差异） | r2 未破坏数据面 |
| §2.5 29 类型表 label / Exempt / Activate 与 JS 注册表 | 0 差异（顺序与集合全等） | 一致 |
| §5.4 唯一测试文件数 | **61 个**（`test/_test_*.cjs` 全部存在；全 spec 唯一文件名也是 61） | 与 r2 L89 “61 个唯一测试文件”一致 |
| B7 `effectivePolicyObject` spread 全例（Node） | `'ab',null → {"0":"a","1":"b"}`；`'ab',DEFAULTS → {"0":"a","1":"b","minActBnb30s":0.49,"maxLossPct":10}`；`5 → {}`；`[1,2] → {"0":1,"1":2}`；`{a:1}`+`{z:0} → {"z":0,"a":1}`；`null,DEFAULTS → defaults`；`true → {}`；`'😀' → {"0":"\ud83d","1":"\ude00"}`（UTF-16 code unit） | 与 §2.4 L425 逐项一致 |
| B3 Case C（`normal.active='yes'`，`condition=null`） | JS 抛 `[pointType] 类型 normal 缺 active 布尔字段（2026-11-25 起必填）` | 与 §2.10 L725 一致（Case A/B 已在 §0.2/§2.10 锁定） |
| B5 armed allow 常规臂全集探针（全部 armed 类型） | `REGULAR_ARM_CODES` 恰 3 码 `fam_holding_thin/fam_holding_dumping/holder_trend_loss`；仅 `suspected_weak_zhuang`(15 臂)/`smart_money_trend_climb`(15)/`steady_trend_climb`(16) 的 allow 含这 3 码；其余 18 个 armed 类型交集为 0（含 rhythm/low_pit/regular/organic/HMCT/organic_absorption/confirm/sellpoint/late_pit/shakeout/quiet_hold/high_hold_retail/epr/early_pullback） | 与 §2.4 L405 一致 |
| B2 适配类型映射 | `richer-fa::types::FactorValue` 实测变体恰 5 个：`Number/Str/StrOwned/Null/Undefined`；`FactorMap { fields: IndexMap<String, FactorValue> }`；`richer-strategy::js_value::FactorResults` 有 `Object/Map/Null/Undefined/Other`；`richer-engine` crate 存在（M0 骨架） | 与 §7.4 映射表 / 伪码一致 |
| B4 当前 Rust 实现现态 | `module_registry.rs:27-31` 变体表含 v1；`:76-83` 将 `cheatCheck:v1→CHEAT_QUESTIONS_VERSION(D3.81)`、`actFrontGate:v1→AF1`、`buyPointCheck:v1→BP69` **成功解析**，无 fail-fast；`strategy_engine_spec.rs:1737/2126` 等 T2 测试仍以 `cheatCheck:'v1'` / `{"cheatCheck":"v1","pointType":"v1"}` 可解析为期望 | **不与 r2 §0.4 L108 / §7.1 L959 “T2 已落 Jev 三键 v1 fail-fast” 一致** → 见 R1 |
| `divergence.json` 现态 | 尚无 `DIV-M3-001` 条目；r2 §6.3 L937-949 给出待写入 JSON 并注明“由 Lead 写入” | 流程门项（非 spec 文本缺陷） |

### 7.2 B1–B7 闭环核对

| 项 | r2 状态 | 依据 / 说明 |
|---|---|---|
| B1 Lead Q1 归属 + 单一注册表 | **闭合（spec 层）** | §0.4 L102-123、§7.1 L953-966：全部 runtime/classify/refs/snapshot/常量/断言/`effectivePolicyObject` 归 `richer-strategy` 并**扩展既有** `point_type.rs`/`sell_point_type.rs`；显式禁止第二份注册表/JSON；`PointTypeRuntime<'a>` 只借用 `point_types()` 切片；`richer-analysis → richer-strategy` re-export；`richer-fa` 仅 core。ledger/active-surface/Cargo 同步项已列（待 Lead/PM 落地，属流程项） |
| B2 Lead Q2 FA→strategy 适配 | **闭合** | §0.4 L111/120、§7.4 L1054-1104：唯一实现归 `richer-engine::factor_adapter`；类型映射表覆盖 `FactorValue` 全 5 变体；缺失键不插入；`EvalFrame` 每 fire/fpRetry/premise 帧一次转换并共享借用；`ConversionCounter` 断言=1；`richer-backtest` 经 `richer-engine` 复用；禁止 strategy/analysis 依赖 FA |
| B3 Lead Q12 assert 顺序 | **闭合** | §2.10 L712-725 明确逐类型（含 normal）active→condition→premise→policy→normal 末位；指出当前 Rust 循环外 active 预检须删除；Case A/B/C 已由 Node 实测锁定并列入 `assert_validation_errors.json`；测试名 `point_type_assert_check_order` |
| B4 旧 Jev 门链范围 | **部分闭合（剩 R1）** | §2.4 L410、§4 L777、§6.1 L918 已裁定旧 Jev/混代门链不迁、只迁移 unified v2；`cheatCheck|actFrontGate|buyPointCheck` 的 v1 fail-fast；旧链 fpRetry 口径已注明。**但 §0.4 L108 / §7.1 L959 误称 `module_registry.rs`（T2 已落）已 Jev v1 fail-fast，且 §7.3/§7.6 切片未列该修改、未列现有 T2 测试期望需更新 → 见 R1** |
| B5 armed 常规臂 | **闭合** | §2.4 L401-405 已改“候选集=常规臂链命中 ∪ 显式臂命中，按 allow 过滤；allow 含常规臂码时 regularNeeded=true、常规臂链计算并参与拦截”；weak/steady/smart 三类型与其余 armed 类型集合经探针逐项验证；测试 `armed_allow_regular_arms_block` / `armed_regular_arm_block.json` |
| B6 可注入注册表 / 负例 / 隔离表 | **闭合** | §7.2 L968-1044 给出 `PointTypeRuntime`/`SellPointTypeRuntime`、`classify_*_with`、`assert_*_valid_for`、本地条目构造、`parse_error` 处理；§5.1 `assert_validation_errors.json` / `classify_bad_ast.json` 定义 `mutations` ops；§5.2 L814-818 固定 29 键隔离表/阶梯表/部分表三组；静态 `point_types()` 不被修改 |
| B7 quirk divergence / Map / spread | **闭合（spec 层；登记待 Lead 写入）** | §1.5 L222、§2.4 L425、§6.1 L917/919、§6.3 L937-949：正则怪癖复刻；`Map` 用 `$jsMap` 逐位实现（非 jsOnly）；`effectivePolicyObject` 按 JS spread 精确实现（不标 jsOnly）；原型链标 jsOnly + `DIV-M3-001`；`activeById` hasOwnProperty 无 divergence。**流程项：`divergence.json` 尚无 DIV-M3-001（spec 明确由 Lead/PM 写入；写入前按该文件规则 Gate 不得关闭相关 divergence）** |

### 7.3 非阻断勘误核对

- 已闭合：premise:null 口径（§0.1 L44 / §5.1 L792 录制约定）；61 个唯一测试文件（实测 61 全部存在）；`_test_entry_premise` 基线红原因（§5.4 L878-ish 已按实测改正）；`_test_mm_pull_speed_arms.cjs` 全名；§1.6 L237 交叉引用改 §2.4；§1.6 两处早退返回形状拆分（L249-251）；`_sellDebounceTypeKey` 非字符串回落（L257）；snapshot refs 0~29（§7.5 L1102/L1108）；`type_id`→`type` serde rename 映射（§7.2 L1044）；描述性子句计数加“近似、以附录 A 为准”（§2.5 L432/L474/L477/L480）。
- 仅存轻量措辞残留（非阻断）：§5.2 L811 首句仍写 `JS oracle（classifyPointType(fx, {[id]:true})，其余类型按需置 false）`，而紧接着 L814 隔离表明确“不得只传 `{[id]:true}`”；建议首句同步改为引用隔离表，避免录制者误用旧写法。

### 7.4 剩余阻断项

#### R1（阻断，轻量文档/切片修正）：Jev v1 fail-fast 的“当前实现状态/切片归属/T2 测试影响”与仓库现态不符

**位置**：spec §0.4 L108（`module_registry` 行称“T2 已落……Jev v1 三键 fail-fast（Gate 0）”）、§7.1 L959（同款表述）、§7.3 L1046-1052 与 §7.6 L1114-1118 切片清单（均未列 `module_registry` 改动）。

**仓库实测反例**：
- `rust/crates/richer-strategy/src/strategy/module_registry.rs:75-85`：`resolve_default` 对 `("cheatCheck","v1")`、`("actFrontGate","v1")`、`("buyPointCheck","v1")` 分别返回 `CHEAT_QUESTIONS_VERSION`（`D3.81`）、`ACT_FRONT_QUESTIONS_VERSION`（`AF1`）、`BUY_POINT_QUESTIONS_VERSION`（`BP69`），**没有 fail-fast / Unsupported 错误**；`assert_module_key`（L95-117）也接受 v1（因 `module_variants` 含 v1）。
- `rust/crates/richer-strategy/tests/strategy_engine_spec.rs:1737`（`validatePack` 用 `modules:{"cheatCheck":"v1"}` 期望绑定错误而非模块错误）、`:2126`（`resolve_pack_point_types_card_quota_and_premise` 用 `{"cheatCheck":"v1","pointType":"v1"}` 期望解析成功）等现有 T2 测试以 **v1 成功解析**为期望；`test/_test_strategy_pack.cjs:130/139/167` 的 JS oracle 也录制 v1 解析成功。若按 Lead/B4 对 v1 实施 fail-fast，这些 T2 Rust 测试与 fixture 会失败，必须同步修订/标注 Gate 0 divergence。
- `docs/rust-migration/specs/richer-analysis/factor-checks.md` §13 Q4 仍标为 OPEN（未随本次 commit 同步）；两 spec 对 v1 错误文案/是否保留 listModuleVersions 的口径尚未统一。

**正确期望（修正后可 PASS）**：
1. 删除/修正 §0.4 L108 与 §7.1 L959 的“T2 已落 Jev v1 fail-fast”表述，改为“**待 M3 实现（T2 现态：v1 解析为 D3.81/AF1/BP69，尚非 fail-fast）**”；把 `module_registry.rs` 的 v1 fail-fast 改动列入 M3 切片/实施清单（或明确由 `factor-checks` 切片承担并同步 Q4 裁定与文案），保证“unified v2 可达、v1 不可达”的 B4 结论可落地。
2. 列出受影响的既有 T2 测试/fixture（`strategy_engine_spec.rs:1737/2126` 等、`test/_test_strategy_pack.cjs` 录制口径）与更新方式：即 `resolveModules`/`assertModuleKey` 对 `cheatCheck|actFrontGate|buyPointCheck` 的 v1 返回显式 Unsupported 错误（建议文案 `Jev v1 module excluded by Gate 0`），`listModuleVersions` 保留 `v1` 列表，同时把相关 Rust 测试的 v1 期望改为 fail-fast（对照 JS oracle 的 v1 成功解析行为按 Gate 0 豁免登记，不冒充逐位对拍）。
3. 同步 `factor-checks.md` Q9/Q4 / `ledger.json` / `active-surface.md`；`divergence.json` 补 `DIV-M3-001`（两者均为 r2 已注明的 Lead/PM 流程项，不阻塞 spec 文本复核但阻塞 Gate 关闭）。

### 7.5 r2 最终结论

**FAIL（NEEDS-FIX；仅剩 R1 一项轻量阻断，B1–B7 语义口径已基本闭合）**

- B1、B2、B3、B5、B6 的 spec 修订经源码/探针核对**闭合**；B7 的 spec 口径闭合（仅 `divergence.json` 登记与 Cargo/ledger/active-surface 同步为 r2 已明示的 Lead/PM 流程项）；B4 的范围矛盾已裁定消解，但“module_registry Jev v1 fail-fast 已落”的现态表述错误且未列入切片/未处理既有 T2 v1 测试期望，**R1 属放行前必须修正项**。
- R1 修正（spec 两处表述 + 切片/测试影响清单）并同步 `factor-checks` Q4、`divergence.json`、ledger/active-surface 后，建议做一次轻量文本复核即可 **PASS**，无需重审注册表/附录/classify 主体数据。

---

## 8. r3 定向复验（2026-12-24，commit `daf5d33f`）

**复验对象**：`docs/rust-migration/specs/richer-analysis/point-type-routing.md`，commit `daf5d33f`（`docs(rust-migration): M3 point-type-routing spec r3（R1 闭合：v1 运行时 fail-fast 归属）`），1413 行；实测 sha256 = `4c9ab6cc0f88fdf2e31b4ccac4eacbd2f40af9fb3ea6c2ae31ef453844661d6c`（与协调者提供一致）。本次仅修改 `point-type-routing.md`（+31/-16），未改代码；本轮只读核对 spec / BacktestEngine §2.7 / Rust 现态并做数据面回归探针，仅更新本报告。

### 8.1 定向核对结果

| 项 | 实测 / 源码对照 | 结论 |
|---|---|---|
| R1-① T2 纯解析保真 | r3 §0.3 L100、§0.4 L108、§7.1 L964、§7.3 L1058、§6.1 L921 均改为：**T2 `module_registry.rs` 纯解析保持 JS oracle 逐位一致（`cheatCheck:v1→D3.81`、`actFrontGate:v1→AF1`、`buyPointCheck:v1→BP69` 成功解析），既有 T2 fixtures/单测不改，尚非 fail-fast**；核对 `rust/crates/richer-strategy/src/strategy/module_registry.rs:75-85` 与 `constants.rs`（`D3.81/AF1/BP69`）逐字一致；现有 `strategy_engine_spec.rs:1737/2126` 与 `test/_test_strategy_pack.cjs` 的 v1 成功解析期望被明确列为“保持不改” | **闭合** |
| R1-② M3/M2/M5 运行时 v1 fail-fast 归属 | §0.4 L108/121、§2.4 L411、§4 L778、§7.3 第 6 项 L1058、§7.6 第 3 项 L1122：fail-fast 唯一归 **M3/M2/M5 运行时消费入口**（`AbstractTradingEngine.resolveStrategyPack` / 实时启动 / `BacktestEngine` §2.7 启动前），**不是** `module_registry.rs`；判定=`modules.cheatCheck|actFrontGate|buyPointCheck` 在场且值 `!== 'v2'` → 显式拒启，先于 `resolveModules`、不解析 Jev 题集版本常量、不实例化 v1 链；`factorCheck:'v1'` / `pointType:'v1'` / 三模块缺席 / 全 v2 合法；`listModuleVersions` 保留 v1 键 | **闭合**（与 `docs/rust-migration/specs/richer-backtest/backtest-engine.md` §2.7 已核实一致） |
| R1-③ 错误格式与 M2 对齐 | r3 写回测 `code=BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` 且 `violations[].kind='jev_module'`，实时/虚拟 `resolveStrategyPack`/启动等价显式错误至少含 `Jev v1 module excluded by Gate 0` 与模块键定位；对照 `backtest-engine.md` §2.7 L347-352：错误码、`violations` 字段、模块文案 `策略包 modules.<module>=<JSON key> 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移`、扫描顺序与“先于 `resolveModules`”全部吻合 | **闭合** |
| R1-④ 测试/fixture 处理清单 | §5.1 `gate0_jev_v1_runtime_failfast.json`、§5.3 `gate0_jev_v1_runtime_fail_fast`、§7.6 L1125-1132 明确：T2 `module_registry` 纯解析正例/旧 `strategy_engine_spec` 用例**保持不改**；新增运行时 fail-fast fixture/测试覆盖三模块 v1/未知非 v2 拒启、三模块缺席/全 v2/`factorCheck:v1`/`pointType:v1` 通过 | **闭合** |
| §5.2 措辞修正 | r3 L815 已把旧首句 `classifyPointType(fx, {[id]:true})` 改为“用下述 29 键隔离表 `isolate(id)` 录制（目标 `true`、其余非 normal `false`、`normal:true`；不再使用旧 `{[id]:true}` 写法）”；L817-819 保留隔离表/阶梯表/部分表 recipe；脚本探测旧字符串不存在 | **闭合** |
| 数据面回归（r3 未改坏） | 附录 A/B/C 与 JS `POINT_TYPES` / `SELL_POINT_TYPES` / `sellPointTypeConditionText` 逐字 0 差异；§2.5 29 类型 label/Exempt/Activate 0 差异；§5.4 61 个唯一测试文件全部存在（前轮已验） | **一致** |
| 跨文档流程项（非 spec 阻断） | r3 §0.4 L121/§7.3 L1058 明确建议 Lead/PM 同步 `factor-checks.md` Q4（“纯解析保持 JS oracle、v1 fail-fast 在 M3/M2 运行时入口”）与 Q9；`divergence.json` 仍待写入 `DIV-M3-001`（r2 已列）；ledger / active-surface / Cargo 边同步待 Lead/PM 落实（r2 已列） | **非阻断流程门项**（按 `divergence.json` 规则 Gate 关闭前须清零） |

### 8.2 r3 最终结论

**PASS**

R1 的全部残留（T2 纯解析保真、M3/M2/M5 运行时 v1 fail-fast 归属与错误格式、既有 T2 测试/fixture 不受影响与新增测试清单）已按 BacktestEngine §2.7 与仓库现态精确闭合；§5.2 的旧 `{[id]:true}` 措辞已修正；r3 仅改该 spec 文本，附录/表格数据 0 回归。**无剩余阻断项**。

放行后需由 Lead/PM 执行的流程项（不阻塞本 spec PASS）：同步 `factor-checks.md` Q4/Q9 建议文本；写入 `divergence.json` 的 `DIV-M3-001`；按 §0.4 落实 ledger / active-surface / Cargo 边更新；按 §7 实施切片推进（含新增运行时 fail-fast 与 `fa_factor_results_adapter_contract`、`gate0_jev_v1_runtime_fail_fast` 等测试）。
