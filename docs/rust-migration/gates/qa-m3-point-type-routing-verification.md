# QA 独立复验报告：M3 point-type-routing 实现

- 审阅人：rm-qa（独立复验）
- 日期：2026-12-24
- 复验对象：commit `269b3b4225aba5269673ad0d4b755cf9d6606861`（`feat(richer-strategy): M3 point-type-routing 运行时分类/策略/断言实现（16 fixtures 844 ops 0 diff）`）
- Fixtures：commit `3f381382`（16 fixtures / 1116 ops / 1116 expectIds）
- Spec：`docs/rust-migration/specs/richer-analysis/point-type-routing.md`
  - 实现/fixture 录制时所处版本：sha256 `ba4dd47b37b176281249abfc6ba3f530750fc1ff731a821af961c66ce1f46dd9`（r3 `daf5d33f` sha `4c9ab6cc…` + `b8a4fe43` 仅 helper 名同步；`index.json.specSha256` 与 269b3b42/3f381382 的 spec 逐字节一致）
  - 复验时工作区 HEAD：`289bdcf5`（仅 docs 提交，spec 再改为 `2f4c1f54…`，只把 Gate 0 helper 名 cleanup 为 `resolve_strategy_pack_strict`/`assert_gate0_jev_modules_allowed`，无语义变化）
- 工作区并行污染隔离方式：`git archive 269b3b42 rust src config` → `/tmp/qa-m3-ptr`；`git archive 269b3b42`（全树）→ `/tmp/qa-m3-full`（`node_modules` 软链）。工作区 T4e 未提交改动未进入任何构建/测试。
- 方法：隔离快照跑 Rust 测试 + 独立运行 recorder `--check` + 独立 Node 重放（不引用 `m3-point-type-harness.cjs` / recorder 执行逻辑）+ 源码逐项审查 + 基线 JS diff / divergence 核对；仅创建本报告，不改代码 / spec / fixtures，不 commit。
- **最终结论（增量复验 2026-12-24，修复提交 `6c6d6700` + spec r4 + `DIV-M3-002` 后）：PASS**（初验唯一阻塞 B-1 已闭合；R-1/R-2/R-4 非阻塞修已复核；见 §7。下文 §1–§6 保留初验 `269b3b42` 记录。）

## 结论摘要（初验 `269b3b42`；最终结论见 §7）

**初验 FAIL（NEEDS-FIX；核心功能与数据面对拍全部通过，仅 1 项阻塞：孤立 surrogate 的 U+FFFD 行为差异未登记 divergence 且被测试改写 oracle）**

| 维度 | 结论 | 关键证据 |
|---|---|---|
| 隔离快照单测 `richer-strategy` | **PASS** | 100/100 通过（实际 **100** tests，非 102；0 failed / 0 ignored；**0 warning**） |
| 隔离快照 workspace 测试 | **PASS** | 388 passed / 1 ignored / 0 failed；warning 仅 5 个既有 crate manifest `unused dependency richer-core`（非本切片） |
| T1/T2 既有 fixtures / priority oracle | **PASS** | T1 fixture 3 文件（979 / 500 / 99 cases）全过；T2 engine/fixtures 3+35 tests 全过；priority oracle 2 tests（412 cases）全过；既有测试文件 diff=0 |
| Fixture 重录确定性与哈希 | **PASS** | 快照内 `--check` exit 0：16 fixtures + index 逐字节一致；spec/source/fixture 三类 sha256 与 expectIds/jsOnly 全部自洽 |
| 独立 JS oracle 重放 | **PASS** | 独立 Node 重放 **1116/1116** 全匹配（含 253 个 analysis 片 ops）；非研发 harness |
| 策略侧 parity 覆盖与跳过清单 | **PASS**（含 1 项切片边界说明） | 844 compared / 844 passed；253 skipped 全属 `analysis.factor-gates` ops；19 skipped 全为已登记 jsOnly；无 unknown / 无静默跳过策略 op |
| 生产源码约束（无 panic/clock/禁用依赖/单注册表） | **PASS**（新改文件） | 新改 4 生产文件 0 bare unwrap/expect/panic/SystemTime/Date::now/.round()；单一注册表复用；无 narrative/gmgn risk 依赖；既有 crate 其它文件有 17 处旧 unwrap/expect（非本次引入） |
| 语义与研发偏差 | **FAIL（阻塞 1 项）** | `js_spread_into` 把孤立 surrogate 映射 U+FFFD，与 spec B7 “精确实现 JS spread / 代理对按码元 / 不标 jsOnly” 不一致；fixture parity 测试把 oracle 中的 `\ud83d/\ude00` 改写为 `\ufffd` 后比较；`divergence.json` 未登记该差异 |
| 基线 JS 与 DIV-M3-001 | **PASS** | `git diff 093732b3..269b3b42 -- src/` = 0 行；`DIV-M3-001` 已在 269b3b42 `divergence.json` 登记 |

---

## 1. 隔离快照测试证据

### 1.1 `cargo test -p richer-strategy --offline`（`/tmp/qa-m3-ptr`）

实际 **100 passed**（`---totals--- passed=100 failed=0 ignored=0`），8 个测试二进制无 warning：

| 测试目标 | 数量 | 结果 |
|---|---|---|
| lib unit tests | 14 | ok |
| `condition_evaluator_spec.rs` | 25 | ok |
| `condition_fixtures_parity.rs` | 3 | ok（edge 979 / fuzz 500 / real-conditions 99 cases） |
| **`point_type_routing_fixtures_parity.rs`** | **2** | ok（含 `gate_policy_arm_coverage_119`） |
| **`point_type_routing_spec.rs`** | **16** | ok |
| `priority_sort_oracle.rs` | 2 | ok（412 cases oracle） |
| `strategy_engine_spec.rs` | 35 | ok |
| `strategy_fixtures_parity.rs` | 3 | ok |
| doc-tests | 0 | ok |

说明：任务提示 “102 tests?” 实测为 **100**（14+25+3+2+16+2+35+3）；无任何失败/ignored。

关键单测名（全绿）：`armed_allow_regular_arms_block_b5`、`gate_activation_resolution_matrix_matches_js`、`gate0_jev_v1_runtime_fail_fast_helper`、`effective_policy_object_b7_exact_spread`、`point_type_assert_check_order_cases_abc`、`sell_point_type_assert_valid_order_and_negatives`、`classify_all_29_types_isolated_positive_and_near_miss`、`classify_snapshot_quirks_and_map_inputs`、`classify_activation_tables_and_has_own_property_semantics`、`classify_ladder_order_overlaps`、`classify_runtime_injection_bad_ast_and_bad_active`、`classify_sell_truth_boundaries_and_js_examples`、`registry_order_ids_labels_refs_parity`、`point_and_sell_condition_constants_derive_parity`、`classify_point_truth_examples_match_js`、`sell_activation_fallbacks_and_policy_overrides`。

### 1.2 `cargo test --workspace --offline`（同快照）

- 48 个 test result 段：**passed=388, failed=0, ignored=1**（ignored 为 richer-core 既有 `js_numeric_fixture_parity` 5 passed / 1 ignored，非本切片）。
- 编译警告仅 5 个既有 manifest `unused dependency richer-core`（richer-analysis / richer-collector / richer-config / richer-engine / richer-web）；`richer-strategy` 无 warning。
- 结论：快照（提交干净树）workspace 可编译可测全绿；工作区并行 T4e 未提交改动未被带入。

---

## 2. JS Oracle / Fixtures 独立验证

### 2.1 录制器重放与哈希

| 项 | 实测 |
|---|---|
| 快照 `/tmp/qa-m3-full`（269b3b42）执行 `node scripts/rust-parity/record-m3-point-type-fixtures.cjs --check` | `check_exit=0`；`OK --check：16 fixtures + index 字节一致（1116 ops / 1116 expectIds）`；node v23.4.0（与 fixture `nodeVersion` 一致） |
| 当前工作区执行同 `--check` | 16 files+index 全部 MISMATCH——原因是 HEAD 已前进到 `289bdcf5`（spec sha `2f4c1f54…` ≠ index `ba4dd47b…`），每份 fixture header 内嵌 specSha256；**非 fixtures 漂移**（`git diff 3f381382..HEAD -- rust/fixtures/analysis/point-type scripts/rust-parity/m3-point-type-*.cjs` = 0 行） |
| `index.specSha256` | `ba4dd47b…` == `git show 269b3b42:…point-type-routing.md` == `git show 3f381382:…point-type-routing.md` |
| `sourceSha256`（8 文件） | 逐文件与 `git show 093732b3:<path>` 的 sha256 全等（0 mismatch） |
| 每份 `fixtureSha256` | `sha256(JSON.stringify(raw-without-fixtureSha256, null, 2))` 逐文件自洽，且与 `index.fixtures[].fixtureSha256` 全等 |
| 结构性不变量 | 16 fixtures / 1116 ops / 1116 expectIds；每文件 `ops[].expectId` 顺序 == `expectIds` == `Object.keys(expect)`；`jsOnlyExpectIds` == ops 中 `jsOnly===true` 顺序 == index 记录；全 0 异常 |

### 2.2 独立 Node 重放（不使用研发 harness / recorder）

自写 `/tmp/qa-replay.cjs`：直接 `require` 真实 JS 模块（point-type-router / sell-point-type-router / market-maker-types / factor-pre-buy-check / gate-layer / entry-premise），独立实现 `$js*` 编解码、mutations（Module._compile fresh 模块）、原型/proto/throw-getter 与 `evaluateFactorPreBuy` 白盒探针参数重组，然后逐 op 与 fixture `expect` 做**键序敏感** JSON 比较。

结果：**1116/1116 match，fail=0**（16 文件全过）：

| File | ops | match |
|---|---:|---:|
| registry_pt333 | 3 | 3 |
| classify_point_truth | 177 | 177 |
| classify_point_activation | 86 | 86 |
| classify_point_snapshot | 49 | 49 |
| classify_prototype_js_only | 6 | 6 |
| classify_point_ladder_order | 37 | 37 |
| classify_bad_ast | 7 | 7 |
| classify_sell_truth | 81 | 81 |
| classify_sell_override | 98 | 98 |
| policy_dims_validation | 113 | 113 |
| assert_validation_errors | 87 | 87 |
| armed_regular_arm_block | 83 | 83 |
| gate_activation_matrix | 206 | 206 |
| mm_types_condition | 25 | 25 |
| sell_registry_conditions | 40 | 40 |
| premise_derive | 18 | 18 |
| **合计** | **1116** | **1116** |

关键抽查点均可由独立重放确认：`registry_pt333`（29 条目/32 export/常量键序/premiseKeyPresent 7 true）、`classify_point_truth`（177）、`classify_point_activation`（86，隔离表/停用回落/proto 非 own）、`snapshot`（refs 36 ops + snapshot 键序/缺失/`$jsMap` 命中且 snapshot 空）、`prototype jsOnly`（6）、`ladder`（37）、`bad AST`（7：分类 fail-safe 落后续；assert 原始 parse 错误）、`sell truth`（81）、`sell override`（98：activeBy、policyById star/own、effectivePolicyObject 22 例、ref identity 14 jsOnly）、`policy_dims_validation`（113）、`assert_validation_errors`（87：Case A/B/C、检查序、全错误文案）、`armed regular allow`（83：weak/steady/smart allow 含 `fam_holding_thin/fam_holding_dumping/holder_trend_loss` 拦截，rhythm 不含常规臂不拦，显式臂照拦）、`gate activation matrix`（206：5 resolve + 2 usage + 29 probe + 129 FP 探针 + 39 gateActivated + getGateArmCodes + policyRefCounts）、`mm types`（25）、`premise derive`（18）。

独立重放为复刻 fixture 约定做了两处显式处理（均**非**隐藏差异，已在 index/说明中记录）：
1. `refsOf(point, normal)`：raw JS 私有 `_refsOf(normal)` 因 `condition=null` 抛 TypeError；fixture 约定录 `[]`（index `specGapsAndNotes` 明示；Rust `point_type_refs(normal)=[]`）。
2. `validatePolicyDims` 无 `where` 的 op：fixture 录制时默认 `where="类型 test policy"`，重放按此默认调用，113/113 匹配。

### 2.3 策略侧 parity 与跳过清单核对

`point_type_routing_fixtures_parity` 实测输出：

- `TOTAL ops=1116 compared=844 passed=844 skipped_jsOnly=19 skipped_other={"analysis.factor-gates (ACTIVATION_ONLY_ARM_CODES)": 3, "analysis.factor-gates (GATE_ARM_CODES / filterArmsByClass)": 43, "analysis.factor-gates (GATE_ARM_CODES subcodes)": 1, "analysis.factor-gates (factor-pre-buy-check GATE_ARM_CODES)": 1, "analysis.factor-gates (factor-pre-buy-check arm predicates)": 205}`
- 844 = 1116 − 253 − 19；`compared == passed == 844`，测试断言无 `unknown` 跳过、且 `compared >= 800`。
- **253 分析片跳过逐 kind 核对**：`evaluateFactorPreBuyProbe` 205（armed_regular 76 + gate_activation_matrix 129）、`gateActivated` 43（4+39）、`filterArmsByClass` 3（armed）、`getGateArmCodes` 1、`policyRefCounts` 1（gate_activation_matrix）。脚本核对所有这 5 类 op 所在文件 `module` 均为 `richer-analysis::…`，且均属 `factor-checks` spec 的 `factor-pre-buy-check.js` 纯函数/常量域；**无策略侧 op 混入**。
- **19 jsOnly 跳过**：`classify_prototype_js_only.json` 5（`classifyPointTypeProtoInherited`×2、`classifyPointTypeObjectPrototypePollution`、`classifySellPointTypeObjectPrototypePollution`、`classifyPointTypeThrowingGetter`）+ `classify_sell_override.json` 14（`effectiveSellPointTypePolicyRefIdentity`）；脚本核对这 5 类 op **全部** `jsOnly===true`（无未标 jsOnly 被静默吞）。
- **切片边界说明（非静默）**：`armed_regular_arm_block.json` 83 ops 全部为 analysis 片（76 probe + 4 gateActivated + 3 filterArmsByClass），strategy parity 中 0/83 compared；strategy 侧以 `armed_allow_regular_arms_block_b5`（纯模型 `fp_arm_blocks_code`/`fp_arm_policy`/`fp_regular_needed`）锁定 B5 策略语义，`gate_policy_arm_coverage_119` 用 fixture 录制的 JS `GATE_ARM_CODES` 作 oracle 核对 119 门/120 子码/3 常规臂/117 activation-only/3 惰性码/10 dormant/214+6 policy 引用计数。真正 FP 探针行为需由 `analysis.factor-gates` 切片（`armed_regular_arm_block.json` / `gate_activation_matrix.json` 的 253 ops）验收。

---

## 3. 源码审查

### 3.1 禁用模式扫描（新增/修改生产文件）

扫描 `rust/crates/richer-strategy/src/strategy/{point_type,sell_point_type,gate0,gate_activation}.rs`（269b3b42 修改/新增全部生产文件）：

- bare `.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `SystemTime` / `Date::now` / `.round()` / `todo!` / `unimplemented!`：**0**（仅 `unwrap_or*` / `unwrap_or_default` / `unwrap_or_else` 等安全兜底）。
- 全 crate 复扫：17 处既有 bare unwrap/expect + 1 处 `#[cfg(test)]` panic，均属**本次未改动的旧文件**（`fast.rs` 8、`normalize.rs` 3、`pack.rs` 1、`value.rs` 1、`js_value.rs` 1+2 test、`engine.rs` 1、`ast.rs` 1 test）；本次 diff 新增行 0 处（`git show 269b3b42 -- src/ | grep '^+'` 仅 `unwrap_or*`）。
- 依赖：`richer-strategy/Cargo.toml` 仍仅 `richer-core / serde / serde_json / zmij`；新代码无网络/DB/clock/停用服务依赖（无 narrative/gmgn risk/gang/OPB/Jev 调用；条件串只出现允许的 FA 键 `gmgnRouterBuySharePct`）。

### 3.2 逐项审查结果

| 审查项 | 结论 | 证据 / 说明 |
|---|---|---|
| 单一注册表复用 | **一致** | point：仅 `constants_generated.rs` `include_str!("point_types_v1.json")` 一处 → `parse_registry()` → `point_types()`；runtime 只借用静态 slice 派生 AST/refs/Plan，无第二份 JSON/注册表。sell：`sell_point_types()` 单一 literal 7 条；做市清单单一源 `richer-core::market_maker_buy_type_condition()`（旧硬编码 `MM_BUY_TYPES` 已删）；常量访问器/derive 均从注册表条目派生，无手抄第二份文本。fixture 16 文件 0 diff 锁定。 |
| PointTypeRuntime 预编译/借用/性能 | **一致** | `PointTypeRuntime::from_entries(&[PointTypeEntry])` 一次 parse + `Plan::compile` + refs；生产 `point_type_runtime()` `OnceLock` 仅建一次；`classify_point_type_with` 复用 runtime 借用，每帧 O(29×浅树) 不做注册表重建/二解析。sell 同构 `SellPointTypeRuntime`。 |
| `condition_refs` 正则 + 引号 token quirk | **一致** | ASCII `[A-Za-z_][A-Za-z0-9_]*` 扫描、去引号外都一样收集（含字符串字面量 token）、过滤 `AND/OR/IS/NOT/NULL`、首次去重保序；`refsOf` 36 ops + `classify_all_29_types_isolated` 全过。normal refs=[] 为 fixture 约定（raw private `_refsOf` 会抛；classify normal 分支不调用它；Rust `point_type_refs(normal)=[]` 不抛，符合 index specGapsAndNotes）。 |
| snapshot 键序/缺键/Map | **一致** | `Vec<(String,JsValue)>` 按 refs 序；仅存在 key 入 snapshot；`FactorResults::Map` 求值走 Map.get 可命中、snapshot 取 own 查找为 {}（`snap_point_map_hit_snapshot_empty` / `snap_sell_map_hit_snapshot_empty` 非 jsOnly 逐位过）；`normal` snapshot 恒 `{}`；测试显式断言 rhythm 22 键顺序。 |
| classification normal 丢弃/停用/activeById 隔离 | **一致** | `normal` `ConditionState::Absent` 直接返回（不 eval/不 snapshot）；`active_by_id` 仅 `Bool(true)` 生效、缺键回注册表 `active !== false`；手构 normal=false 全不中返回 `None`；86 activation ops + 177 truth + 37 ladder + 16 spec tests 全过。 |
| assert 顺序 Case A/B/C 与精确错误 | **一致（fixture/测试）**；见非阻塞 R-1（embedded active_raw） | `assert_registry_premises_valid` 先于循环；逐类型 active→condition(parse 原样抛/validate 包装)→premise.confirmCondition→policy dims；normal 末位；87 assert ops + `point_type_assert_check_order_cases_abc`（A:`期望右操作数`、B:active 错、C:normal active）全过；`assert_sell_point_types_valid_for` 同序 active→note→policy→condition，22 sell mutations + 测试全过。 |
| policy spread（B7） | **部分不一致（阻塞 B-1：surrogate）**；其余一致 | 22 个 effectivePolicyObject ops + 测试覆盖 string/array/number/bool/null/defaults 键序、整数索引在前、defaults 覆盖同键原位；UTF-16 code unit 展开对 BMP 全对；**非 BMP 字符（`😀`）Rust 输出 U+FFFD，JS/期望为孤立 `\ud83d/\ude00`**，见 B-1。 |
| `effectiveSellPointTypePolicy` | **一致** | 无 star/own（含 falsy star/own）返回 `type.policy.clone()`（Arc 指针同一，测试 `Arc::ptr_eq` 锁）；star/own truthy 时 `type.policy`→`*`→own 浅覆盖 + JS 枚举序；对象维度整维覆盖；21 ops + 测试全过。 |
| `validatePolicyDims`/override 接口 | **一致** | 113 ops（T2 现有实现 + 新 fixture）全过，精确错误文案/值域/归一。 |
| `sell_point_type_condition_text_checked` | **一致** | `None`/自身 nullish → `Ok(None)`；override `Absent` → `Ok(None)`；`Returns` 非字符串 → `Ok(None)`（JS `typeof text !== 'string' ? null`）；`Throws(msg)` → `Err(msg)`；`NotCallable` → `Err("type.condition is not a function")`（V8 TypeError 文案）；正常文本 → `Ok(Some(text))`。8 个 raw mode ops 全过。注：不抛版本 `sell_point_type_condition_text` 对 Error 返回 `None`，仅便利访问器，分类/断言均走 state/checked。 |
| gate_activation armed/additive/skip/cheatOnly | **一致（模型）**；见非阻塞 R-2 | `resolveGateActivation` 5 ops（null/undefined/{}/cheatOnly 自定义/非法值回退）全过；`gateUsage` 2 ops（null/undefined 全真除 tpa）；`gateProbe` 29 类型全过（mode/regularArmsInAllow/regularNeededPruneTrue）；B5 测试锁定 weak/smart/steady 三个 armed allow 含 3 常规臂且可拦、rhythm 等不含不拦、unfired/famous additive、strongbacker all、skip 不拦、10 dormant 合成 armed 可激活、3 inert 无害；`gate_policy_arm_coverage_119` 断言 119 gate/120 子码/117 activation-only/3 regular/214+6 refs/3 inert/10 dormant。注：fixture `gateProbe.regularNeededPruneTrue` 对 `usage.fp=false` 记 false，而 `JS_GATE_ACTIVATION.regular_needed` 记原始公式 true；Rust 两处分别实现且均与对应 oracle 一致。`fp_arm_blocks_code` 对任意非 3 个 INERT 名的未知码返回 true（见 R-2；仅测试使用）。 |
| gate0.rs（Gate 0 Jev v1 fail-fast） | **一致** | `collect_gate0_jev_module_violations` 只认 `value` 严格字符串 `"v2"` 为合法；`v1/v3/null/1/["v1"]` 全违规；`Object.entries` 原序不短路；`key` 仅字符串值 `Some`；非对象/数组/nullish 返回空违规（留给 `resolveModules` 形状报错）；聚合文案逐字匹配 `factor-checks.md` §5.3 与 `point_type_routing_spec.rs` L2342-2344；`assert_gate0_jev_modules_allowed` 错误含 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` + `Jev v1 module excluded by Gate 0` + `modules.<name>=<json>`；纯解析 `resolve_modules` 对三模块 v1 仍解析 D3.81/AF1/BP69、`listModuleVersions` 保留 `['v1','v2']`；`module_registry.rs` / `pack.rs` 未改，T2 纯解析不变。可选 `resolve_strategy_pack_strict` 未实现（factor-checks r3 标可选；见非阻塞 R-4）。 |
| 研发偏差：raw 注入字段生产均为 None | **确认** | `parse_registry` 生产条目 `condition_raw: None` / `active_raw: None`；`sell_point_types()` 7 条 `condition_override/note_raw/active_raw: None`；`PointTypeEntry::new` / `SellPointTypeEntry::new` 全 None；仅测试 `with_raw_*`/`with_condition_override` 注入。 |
| 研发偏差：`point_type.rs` 原 unwrap/expect 清理语义 | **有轻微语义变化（非阻塞 R-1）** | 3 处 `expect/ unwrap` 清理：①`parse_registry` 原 `serde_json::from_str(...).expect(...)` → 现 `Err(_) => JsVal::Null`（损坏静态 JSON 时返回空注册表而非 panic/显式错）；②旧循环外 raw JSON 重读 + active 布尔全局预检删除（符合 Q12/B3），但新逐类型 active 检查仅当 `active_raw: Some` 才执行，而 embedded 条目 `active_raw=None` → 生产入口实际不再执行 active 类型检查；③`normalize_premise` `target.unwrap()` 改为 match，语义等价；`id_val.as_str().unwrap()` 在已校验错误分支后改 `unwrap_or_default`，语义等价。 |
| T2 既有行为 / 测试期望 | **未误改** | 269b3b42 未修改任何既有测试/fixture 文件（`git diff 269b3b42^ 269b3b42 -- tests/strategy_engine_spec.rs …` = 0）；现有 T1/T2 测试全绿；point_type/sell_point_type 既有函数行为变更均对应 spec 要求（assert 顺序、premise nullish 等价 JS、effective policy truthy 对齐 JS）或被新测试锁定。 |
| 基线 JS diff & DIV-M3-001 | **PASS** | `git diff 093732b3..269b3b42 -- src/` = 0 行；`git show 269b3b42:docs/rust-migration/divergence.json` 含 `DIV-M3-001`（`richer-strategy/point-type-routing`，baseline 093732b3，accepted-lead spec §6.3）。 |

---

## 4. 阻塞项

### B-1（唯一阻塞）：非 BMP 字符串 spread 的孤立 surrogate 被映射为 U+FFFD，未登记 divergence 且测试改写 oracle

- **位置**：
  - `rust/crates/richer-strategy/src/strategy/sell_point_type.rs:597-605`（`js_spread_into`：`String::from_utf16_lossy(&[unit])` 逐 code unit 转换）
  - `rust/crates/richer-strategy/tests/point_type_routing_fixtures_parity.rs:34-77`（`sanitize_lone_surrogates`：加载 fixture 前把未配对高/低 surrogate escape 替换为 `\ufffd`）
  - `rust/fixtures/analysis/point-type/classify_sell_override.json:1806-1809`（`epo_emoji_utf16` 录制期望）
- **最小反例**：
  `effectivePolicyObject({"activityHold":"😀"}, "activityHold", null)`
  - JS 录制/原始 fixture 期望：`{"0":"\ud83d","1":"\ude00"}`（两个孤立 UTF-16 code unit；fixture 文件原字面为 `"0": "\ud83d", "1": "\ude00"`）
  - Rust 实测（隔离探针 `/tmp/qa-probe` 调 `effective_policy_object`）：`{"0":"\uFFFD","1":"\uFFFD"}`（`to_fixture_json`/`js_json_stringify` 均为 `{"0":"�","1":"�"}`）
- **spec 依据**：
  - §2.4 B7（L426）：`effectivePolicyObject` 非对象非 `'skip'` 的 JS spread **逐位实现，不标 jsOnly**；明确写明“字符串按 UTF-16 code unit 展开为数字键；**代理对按码元**”，并给出 Node 实测 `({activityHold:'ab'})` 等边界。
  - §6.1 Q8：保留导出 API，“按 JS `{...}` 语义精确实现（字符串按 UTF-16 code unit 展开为数字键…），不标 jsOnly、不新增校验”。
  - §6.3 目前只登记 `DIV-M3-001`（Object 原型链），未登记 surrogate 差异；`divergence.json` 无对应条目。
  - 现状实际效果：parity 测试通过 `sanitize_lone_surrogates` 把 oracle 的 `\ud83d/\ude00` 改成 `\uFFFD` 后与 Rust 输出比较，因此“16 fixtures 844 ops 0 diff”对该 op 并非按原始 JS oracle 字节成立；这是**静默改写 oracle**，不能作为“不标 jsOnly 精确实现”的证据。
- **影响面**：生产调用方仅传经 `validatePolicyDims` 验证的对象维度/`'skip'`（B7 自述“此分支仅导出 API 对拍需要”），生产策略不触发字符串 spread；但该导出 API 是 spec 明确要求逐位对拍的 B7 行为，且 fixture/测试声称 0 diff。属门禁级规范符合性问题。
- **最小修复二选一**：
  1. 实现层保留 JS 精确码元（在 `JsVal`/序列化层支持 WTF-8/转义表示，或对孤立 surrogate 输出 `\ud83d`/`\ude00` escape 等价表示，使 fixture 原始期望可逐字节比较）；或
  2. 按流程登记 divergence（如 `DIV-M3-002`，Lead 接受）+ 修订 spec §2.4/§6.3 明确“Rust `String` 不可表达孤立 surrogate → U+FFFD（仅非 BMP 字符 spread，生产不可达）”，同步更新 fixture 录制/测试约定（不再把 oracle 隐式改写为 U+FFFD，而是显式记录该 divergence/转换），并重跑 `--check` 与 parity。

---

## 5. 非阻塞遗留 / 建议

1. **R-1 `point_type.rs` embedded active 检查缺口与静默解析兜底**：
   - `parse_registry` 第 101-103 行将 `serde_json::from_str` 错误静默转为 `JsVal::Null`（旧实现 `.expect` fail-loud）；同时 embedded 29 条 `active_raw: None`。
   - `assert_point_types_valid_for`（L184）仅当 `active_raw.is_some()` 检查 active 布尔 → 生产入口 `assert_point_types_valid(&fa)` / `assert_point_types_valid_for(point_types(), …)` 对 embedded 条目**实际不做 active 布尔检查**（spec §2.10 要求逐类型含 normal 检查 active）。
   - 最小反例（手改内嵌数据）：把 `point_types_v1.json` 某项 `active` 改为 `"yes"` → JS `assertPointTypesValid` 抛 `[pointType] 类型 X 缺 active 布尔字段（…）`；Rust `parse_registry` 将其折成 `active=false` 且 `active_raw=None`，`assert_point_types_valid_for` 返回 `Ok(())` 并静默停用该类型（构建后若未跑 fixture parity 测试则无告警）。
   - 建议：`parse_registry` 对每条写 `active_raw: Some(item.prop("active"))`（`point_type_active_default` 已支持 raw）或初始化时 fail-loud；损坏 JSON 建议 `debug_assert!`/构造期校验，避免静默空注册表。当前有效基线由 fixture parity 锁死，故不阻塞。
2. **R-2 `fp_arm_blocks_code` 任意未知臂码**：`gate_activation.rs:367` 仅特判 3 个 `INERT_POLICY_ARM_CODES`；最小反例 `resolve_gate_activation({"factorCheckArms":"skip","factorCheckArmActivate":["zzz_unknown"]})` 后 `fp_arm_blocks_code(&a,"zzz_unknown") == true`，而 spec §2.4 “未知臂码（不在 `GATE_ARM_CODES` 任一子码集）恒为无害空操作（不激活任何门行/不拦截）”与 JS `gateActivated` 对未知码恒不激活。该 helper 目前仅测试调用、未接引擎，但后续若作决策核会被误用；建议判断码是否属于 120 子码集合（或仅允许已知码集合）。
3. **R-3 analysis 片 253 ops 与 `armed_regular_arm_block.json`（切片边界）**：`armed_regular_arm_block.json` 83/83 与 `gate_activation_matrix.json` 170/206 在本切片显式跳过（仅 analysis.factor-gates 归属，见 §2.3），无静默策略跳过；Rust 当前只以纯模型测试覆盖 B5，真实 `evaluateFactorPreBuy` armed/additive 探针需在 `analysis.factor-gates` 切片验收时补齐并核对“回测完整性三条（ERROR/落库失败/因子门异常 全 0）”。
4. **R-4 运行时 Gate 0 接入与可选 strict 包装**：本提交提供 `gate0.rs` 4 函数 + 常量 + 权威测试，但未加 `resolve_strategy_pack_strict`（factor-checks r3 标“可选/非必须”），也未在 engine/backtest 入口接线；按 spec 切片归 M2/M5 实施，需在对应切片验证“先于 `resolveModules`、错误码映射 `violations[].kind='jev_module'`”。
5. **R-5 ledger / active-surface / Cargo 边未随本次更新**：269b3b42 的 `ledger.json` 仍是 `analysis.point-type-router`（richer-analysis）/`strategy.sell-point-type-router`，`active-surface.md` 仍写 richer-analysis；`richer-analysis/Cargo.toml` 未加 `richer-strategy`（工作区并行 T4e 已有 `tpa_gate_layer.rs` 调 `richer_strategy::resolve_gate_activation`）。spec §0.4/§7.1 注为由 Lead/PM 同步，非本实现提交阻塞项；另注意 spec §0.4/§7.1 仍把 `resolve_gate_activation`/`gate_usage` 拥有者写为 `richer-analysis::gate_layer.rs`，实际落在 `richer-strategy::strategy::gate_activation`（建议 Lead 同步归属文本或让 analysis re-export）。
6. **R-6 spec sha / 注释漂移**：`point_type_routing_spec.rs:4` 头注释仍引用 r3 `4c9ab6cc…`；fixtures/index 为 `ba4dd47b…`（269b3b42/3f381382 spec）；HEAD `289bdcf5` spec 为 `2f4c1f54…`。当前工作区 `--check` 因此全量 MISMATCH；建议在 spec 定稿后统一重录/同步 header，避免下次误判。
7. **R-7 细小边界（仅注入/畸形输入）**：
   - `assert_leg_point_type_bindings` 对 truthy 非数组 `buyLegs`（如 `"abc"`/`{}`）Rust 当空数组返回 `Ok([])`，JS `(buyLegs || []).forEach` 抛 TypeError；fixture 仅覆盖 `null/[]/数组`。
   - `classify_sell_point_type` 对注入的 `note_raw` 为非字符串时回退静态 `entry.note`（`SellPointTypeInfo.note` 为 String），JS 会返回原始非字符串 note；仅测试注入可观测，生产 `note_raw=None`。
   - `sell_point_type_condition_text` 不抛版本把 Error 状态折成 `None`；需对错输入求语义时用 `_checked`。
8. **R-8 既有 crate bare unwrap/expect**：`richer-strategy/src` 其它未改动文件存在 17 处生产 bare unwrap/expect（`fast.rs`/`normalize.rs`/`pack.rs`/`value.rs`/`js_value.rs`/`engine.rs`）与 2 处 test unwrap、1 处 test panic；不是本次引入，按“新改文件 0 处”通过，但若团队规则要求全 crate 清零需另立清理项。

---

## 6. 复验方法附录（可复现命令）

```bash
# 隔离快照
rm -rf /tmp/qa-m3-ptr /tmp/qa-m3-full
mkdir -p /tmp/qa-m3-ptr /tmp/qa-m3-full
git archive 269b3b42 rust src config | tar -x -C /tmp/qa-m3-ptr
git archive 269b3b42 | tar -x -C /tmp/qa-m3-full
ln -s "$PWD/node_modules" /tmp/qa-m3-full/node_modules

# 测试
cd /tmp/qa-m3-ptr/rust
CARGO_TARGET_DIR=/tmp/qa-m3-target cargo test -p richer-strategy --offline          # 100 passed
CARGO_TARGET_DIR=/tmp/qa-m3-target cargo test --workspace --offline                 # 388 passed / 1 ignored

# 确定性重录（目标提交快照内）
cd /tmp/qa-m3-full
node scripts/rust-parity/record-m3-point-type-fixtures.cjs --check                   # exit 0

# 独立重放（不依赖研发 harness）
node /tmp/qa-replay.cjs                                                             # 1116/1116 match
```

（本报告仅新增于 `docs/rust-migration/gates/qa-m3-point-type-routing-verification.md`。）

---

## 7. 增量复验（2026-12-24，修复提交 `6c6d6700` + spec r4 + `DIV-M3-002`）：最终 **PASS**

- 复验对象：commit `6c6d6700dfa1b9a1f9a94a7922b7f08fe863dd23`（`fix(richer-strategy): point-type QA B-1（DIV-M3-002 显式处理）+ 非阻塞修复`，仅改 `richer-strategy` 8 个文件）；隔离快照 `git archive 6c6d6700 rust src config` → `/tmp/qa-m3-fix`、全树 → `/tmp/qa-m3-fix-full`。
- Spec r4：`output sha256 = daa2b6f4b44cef92a3833cd18f762b312bdf72a71505e681f97dfad5ea540a36`，commit `314eb02a`（+ `c1d9bf0f` 修正 DIV-M3-002 commit 引用）；`divergence.json` 含 `DIV-M3-002`（`accepted-lead (2026-12-24 QA B-1)`，commit `62659b32` 登记）。注：协调者提及的 `b2dd6a20` 在本地 refs/对象库中不存在；`6c6d6700` 树已含上述 r4 spec 与 divergence 条目。
- 相对初验 `269b3b42`：`git diff 269b3b42..6c6d6700 --stat` 仅 `richer-strategy` 8 文件（+433/−104）；`src/` diff 仍为 0；`rust/fixtures/analysis/point-type` 与 `scripts/rust-parity/m3-point-type-*.cjs` diff 仍为 0。

### 7.1 增量测试证据

| 项 | 实测 | 结论 |
|---|---|---|
| `cargo test -p richer-strategy --offline`（`/tmp/qa-m3-fix`） | **103 passed / 0 failed / 0 ignored / 0 warning**（14 + 25 + 3 + 2 + 19 + 2 + 35 + 3；`point_type_routing_spec` 16→19，新增 3 测试） | PASS |
| 新增 3 测试 | `embedded_registry_fail_loud_and_active_raw_checked`、`fp_arm_blocks_code_unknown_codes_are_noops`、`resolve_strategy_pack_strict_gate0_wrapper` 全绿 | PASS |
| `cargo test --workspace --offline`（同快照） | **413 passed / 1 ignored / 0 failed**；warning 仍仅 5 个既有 crate manifest `unused dependency richer-core`（richer-strategy 无 warning） | PASS |
| parity 输出（`--nocapture`） | `TOTAL ops=1116 compared=843 passed=843 skipped_jsOnly=19 acceptedDIV-M3-002=1 skipped_other={analysis.factor-gates: 3+43+1+1+205=253}`；`classify_sell_override.json: ops=98 compared=83 skipped=15`（14 jsOnly + 1 acceptedDIV）；测试断言 `compared+skipped_jsOnly+accepted_divergence+skipped_other.sum()==total` 且 `accepted_divergence==1` | PASS（1116 全有账） |
| 新增行禁用模式 | `git show 6c6d6700 -- src/` 新增行 0 处 bare unwrap/expect/panic/unreachable/SystemTime/Date::now/.round() | PASS |
| 基线 JS / fixtures 稳定性 | `git diff 093732b3..6c6d6700 -- src/` = 0；`git diff 3f381382..6c6d6700 -- rust/fixtures/analysis/point-type scripts/rust-parity/m3-point-type-*` = 0（fixtures 原样保留，含原始 surrogate oracle） | PASS |

### 7.2 B-1（孤立 surrogate）闭合核对

| 核对点 | 实测 | 结论 |
|---|---|---|
| 不再整文件静默 sanitize | `point_type_routing_fixtures_parity.rs` 删除旧 `sanitize_lone_surrogates` 全文件改写；新 `load_fixture` 仅对 `classify_sell_override.json::expect.epo_emoji_utf16` 切片提取原始 `\ud83d`/`\ude00` 为 sentinel，并断言其余内容未动（`assert_eq!(def["expect"]["epo_emoji_utf16"], sentinel shape)`） | 闭合 |
| 原始 oracle 显式断言 | `raw_emoji_oracle` 要求原始文件该 expect 恰含一次 `\ud83d` 与一次 `\ude00`，否则 panic；fixture 原文件未改（`classify_sell_override.json:1806-1809` 仍为 `"\ud83d"/"\ude00"`） | 闭合 |
| Rust 输出显式断言 + 独立分类计数 | `epo_emoji_utf16` 不进 compared/`jsOnly` 计数：单独断言 Rust `run_op` 输出 `{"0":"\uFFFD","1":"\uFFFD"}`，`accepted_divergence += 1`，并计入总账（843+19+1+253=1116）；非静默 pass 冒充 | 闭合 |
| Spec / divergence 接受 | spec r4 §2.4 B7 / §6.1 Q8 / §6.3 明确非 BMP 字符按 `DIV-M3-002` 接受 U+FFFD 有损替换；`divergence.json` `DIV-M3-002` = `accepted-lead (2026-12-24 QA B-1)`；不再与 §2.4 “精确实现 / 不标 jsOnly” 冲突 | 闭合 |
| 其余 843 ops | 与初验相同 oracle/fixtures/JS；初验独立重放 1116/1116 的结论对未变部分继续成立（fixtures/JS diff=0） | PASS |

### 7.3 非阻塞修复核

| 项 | 实测证据 | 结论 |
|---|---|---|
| R-1 embedded active 真实校验 | `parse_point_types_registry(text) -> Result<Vec<PointTypeEntry>, String>`：校验顶层数组/条目对象/id 字符串/label 字符串/policy 对象；每条 `active_raw: Some(active_val)`（原值保留）、非字符串 condition 保留 `condition_raw`；`parse_registry()` 对 Err 写 `[fatal] {msg}` 到 stderr 并 `std::process::abort()`（无 panic/expect，无静默空注册表）；生产 29 条 `active_raw` 均 `Some(JsVal::Bool(_))`（新测试断言）；sell_point_types 7 条 `active_raw: Some(JsVal::Bool(true))`；测试：坏 JSON/非数组/缺字段均 Err，`active:"yes"` 经 `assert_point_types_valid_for` 命中 `[pointType] 类型 downtrend_recovery_reentry 缺 active 布尔字段（2026-11-25 起必填）`，基线 roundtrip 29 条 assert Ok | 闭合 |
| R-2 未知臂码无害 | 新增 `KNOWN_GATE_ARM_SUBCODES: [&str; 120]` + `is_known_gate_arm_code`；独立脚本核对 Rust 120 项与 fixture `gate_arm_codes.uniqueSubcodes` **集合与顺序完全一致（0 missing/0 extra）**，3 个 INERT 名均不在已知集合；`fp_arm_blocks_code` 改为 `!is_known_gate_arm_code(code) => false`；新测试锁 armed/additive 下 `"zzz_unknown"` 恒 false、3 INERT false、120 已知/3 regular true | 闭合 |
| R-4 `resolve_strategy_pack_strict` | `pack.rs` 新增并从 `strategy::mod`/`lib.rs` 导出；仅当 `cfg_in.strategyId` truthy ∧ `deps.pack_row` 存在 ∧ `deps.pack_error.is_none()` 时先对 `row.definition.prop("modules")` 调 `assert_gate0_jev_modules_allowed`，Err 直接返回，再委托原 `resolve_strategy_pack`（纯函数本身不调 Gate 0、不改签名/行为，T2 测试仍全绿）；新测试覆盖合法 v1 包 pure==strict、v1 模块 + 后段卖腿 debounce 错误时 gate 先返回（不含 `sellDebounce`）、有效包 v1 模块 pure Ok / strict Gate 0 Err、无 strategyId / pack 缺失 / pack 读取错误委托 pure 且报错一致 | 闭合（engine/backtest 入口接线仍归 M2/M5） |

### 7.4 剩余非阻塞项（不阻塞 PASS）

1. **specSha / recorder `--check` 仍漂移**：在 `6c6d6700` 全树快照运行 `record-m3-point-type-fixtures.cjs --check` 仍 exit 1（16 files+index MISMATCH）；因 fixtures/JS 相对 `3f381382` diff=0，唯一变化是 spec r4 sha `daa2b6f4…` ≠ fixture/index 记录的 `ba4dd47b…`（每文件 header 与 index 内嵌 specSha）。若门禁要求 `--check` 可复现，需重录（会改 specSha 字段）或把 specSha 与 oracle 解耦；当前不影响行为对拍，记录为 R-6 遗留。
2. **spec/divergence 措辞 vs fixture 元数据**：spec r4/divergence 写“fixture `epo_emoji_utf16` 标 `jsOnly:true`/接受差异”，实际 fixture 文件未改：`classify_sell_override.json` 与 `index.json` 的 `jsOnlyExpectIds` 仍为 14 项、不含 `epo_emoji_utf16`；实现改为 parity 测试显式 `acceptedDIV-M3-002=1` 独立计数（与协调者给定总账一致）。建议把 spec/divergence 措辞改为“显式 accepted 项（独立计数 acceptedDIV=1，不改 fixture jsOnlyExpectIds）”，避免读者误以为 fixture 元数据已改。
3. **KNOWN_GATE_ARM_SUBCODES 防漂移**：当前集合/顺序与 fixture `uniqueSubcodes` 完全一致（QA 脚本验证），但 Rust 测试只断言 len=120/已知/regular/非 inert，未直接与 fixture `gate_arm_codes.uniqueSubcodes` 比较；若保留该冻结表到 analysis 切片落地，建议补一行 fixture 等价断言（或 analysis 切片以单一源替换）。
4. **R-3 analysis 片 253 ops**：仍为 `analysis.factor-gates` 切片归属（`armed_regular_arm_block.json` 83/83 与 `gate_activation_matrix.json` 170/206 等）；strategy 侧仍以纯模型测试覆盖 B5，真实 `evaluateFactorPreBuy` armed/additive 探针待 factor-checks 片验收并核对完整性三条。
5. **R-5/R-7/R-8 遗留不变**：ledger / active-surface / `richer-analysis → richer-strategy` Cargo 边同步仍待 Lead/PM；`assert_leg_point_type_bindings` 对 truthy 非数组、`classify_sell_point_type` 对非字符串 `note_raw` 的注入边界、`sell_point_type_condition_text` 不抛版本对 Error 折 None 均为非生产/注入边角；既有 crate 旧文件 17 处 bare unwrap/expect 非本次引入（本次新增 0）。

### 7.5 最终结论

**PASS** —— 初验唯一阻塞 B-1 经 spec r4 + `DIV-M3-002`（accepted-lead）+ parity 测试显式 raw-oracle/U+FFFD 断言闭合，不再静默改写 oracle，计数 `843 compared + 19 jsOnly + 1 acceptedDIV + 253 analysis = 1116` 全有账；`richer-strategy` 103/103、workspace 413 passed/1 ignored、0 failed、0 warning（strategy），R-1/R-2/R-4 非阻塞修复核通过。剩余均为非阻塞文档/流程/切片边界遗留（§7.4）。
