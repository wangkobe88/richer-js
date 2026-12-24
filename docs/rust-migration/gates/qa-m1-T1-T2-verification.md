# QA 验证报告：M1-T1 ConditionEvaluator / M1-T2 StrategyEngine 实现

- 审阅人：rm-qa（独立 QA）
- 日期：2026-12-24
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；验证时 HEAD `04c6d535`（`2215c157` 为 M1-T1/T2 实现提交）
  - 已核对：`git diff 093732b3..HEAD -- src/strategies src/web/services/StrategyLibraryService.js src/market-analysis src/trading-engine/core/entry-premise.js src/trading-engine/core/sell-gate-layer.js src/trading-engine/pre-check scripts/deploy-trading-strategy.cjs` 为空；T2 fixture 的 21 个 `sourceDigests` 全部与当前文件一致。
  - 验证期间工作树中 `rust/crates/richer-strategy`、`rust/fixtures/strategy` 无改动（`git status --porcelain` 为空）。
- 被测对象：
  - T1：`rust/crates/richer-strategy/src/{condition_evaluator,ast,error,js_value,numeric}.rs` 及 `tests/condition_evaluator_spec.rs`、`tests/condition_fixtures_parity.rs`
  - T2：`rust/crates/richer-strategy/src/strategy/{engine,normalize,validate,pack,point_type,sell_point_type,module_registry,priority,leg,value,constants,constants_generated}.rs`、`strategy/point_types_v1.json` 及 `tests/strategy_engine_spec.rs`、`tests/strategy_fixtures_parity.rs`
  - fixtures：`rust/fixtures/strategy/conditions/*.json`、`rust/fixtures/strategy/engine/*.json`、`rust/crates/richer-strategy/tests/fixtures/main_pack_*.json`
- spec：`docs/rust-migration/specs/richer-strategy/condition-evaluator.md`、`docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md`

## 结论摘要

**结论：FAIL（有 blocking 项；主体语义与现有 fixture 对拍通过，但存在 strict parity 语义不一致、priority 排序契约违约与 T1 验收缺口）**

| 项 | 状态 |
|---|---|
| `cargo test -p richer-strategy` | 全绿：72 tests passed / 0 failed（14 unit + 23 T1 spec + 3 T1 parity + 29 T2 spec + 3 T2 parity） |
| T1 fixtures 1578 例（1552 通过 / 26 jsOnly / 5 fixture-declared skip） | 通过，0 diff；来源已独立重录验证 |
| T2 fixtures 564 例（564 执行 / 564 通过 / 0 跳过 / 2 个带 jsOnly 标记仍实际执行通过） | 通过，0 diff；来源已独立重录验证 |
| 相关 JS oracle 单测（19 个文件） | 全绿 |
| T1 公开/递归 knownKeys falsy 分叉 | 按真实 JS 两路径分别复刻（见 §3.1） |
| T2 21 步校验顺序 / signalGate 6 键 / 28 vs 29 / main pack v185 / getStrategy / 三键集 / 版本常量 | 抽查通过（例外见 blocking） |
| 严格对拍/验收缺口 | **FAIL**：6 项 blocking（见 §2） |

## 0. 执行命令与原始结果

### 0.1 Rust 测试

```bash
export PATH="$HOME/.cargo/env:$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-strategy -- --nocapture
```

结果：`EXIT=0`；72 个测试全绿（日志 `/tmp/qa_richer_strategy_test_rerun.log`，重复运行结果一致）：

| test target | 结果 |
|---|---|
| `unittests src/lib.rs` | 14 passed; 0 failed |
| `tests/condition_evaluator_spec.rs` | 23 passed; 0 failed |
| `tests/condition_fixtures_parity.rs` | 3 passed; 0 failed（见下表） |
| `tests/strategy_engine_spec.rs` | 29 passed; 0 failed |
| `tests/strategy_fixtures_parity.rs` | 3 passed; 0 failed |
| Doc-tests | 0 |

T1 fixture 逐文件输出：

| 文件 | total | compared | passed | skipped_jsOnly | skipped_fixture_declared | diffs |
|---|---:|---:|---:|---:|---:|---:|
| `edge-syntax-eval.json` | 979 | 953 | 953 | 26 | 3 | 0 |
| `fuzz-corpus.json` | 500 | 500 | 500 | 0 | 0 | 0 |
| `real-conditions.json` | 99 | 99 | 99 | 0 | 2 | 0 |
| **合计** | **1578** | **1552** | **1552** | **26** | **5**（非 case） | **0** |

- 26 个 `jsOnly` 组成：Object 原型链 12、tri 非 Set knownKeys 8、validate 纯数值短路线 1、T5 1、validate 非 AST 入参 4。
- 5 条 `skipped` 是语料条目（非 case）：`normal` pointType/sellPointType（condition=null）2；boxed String、`Object.create(null)`、Map 对象身份键 3。
- `real-conditions.json` 覆盖恰为：28 pointType（含全部 18 inactive）+ 6 sellPointType + 62 pack legs + 1 premise.confirmCondition + 2 marketMaker 条件 = 99；每例 13~148 帧。

T2 fixture 文件与用例数（fixture 自身 `counts`，3 个测试均 ok）：

| 文件 | cases | 说明 |
|---|---:|---|
| `pack-v185-load.json` | 16 | 主包 validate/resolve/load + assembly-contract |
| `invalid-cases.json` | 463 | 必填/退役/未知因子/rule/normalize/validateLegs/validatePack/EPT/resolve pack |
| `eval-sort-cases.json` | 85 | priority-sort 10 / evaluate 31 / mayTrigger 25 / evaluateCondition 10 / statMethods 5 / constructor 4 |
| **合计** | **564** | **564 执行、564 通过、0 跳过、0 diff** |

- `eval-sort-cases.json` 中 2 个带 `jsOnly: true`（`SE-MAY-002a/b`，非 Set knownKeys）；T2 harness 未实现 skip 分支，**实际执行并断言通过**（Rust `KnownKeys::Raw` 正确复现 T3 TypeError / mayTrigger catch → true），因此“跳过数=0”。
- 注意：T2 harness 对缺失 fixture 会静默打印 skip 并返回 0，且测试只在 `n > 0` 时断言下限（见 §4.2）；本次三文件均在位，实际 count 来自 fixture 文件用例数并与下限断言一致。

### 0.2 JS oracle 单测（零 DB 零网络）

逐个直接运行均 exit 0：

- `_test_unknown_factor_reject` 24/0、`_test_strategy_library_validate_legs` 81/0、`_test_strategy_pack` 88/0、`_test_sell_debounce_leg_config` 282/0、`_test_card_position_mechanisms` 28/0、`_test_signal_gate_engine` 143/0、`_test_point_types_picker` 41/0、`_test_point_type_router` exit 0、`_test_sell_point_type_router` 107/0、`_test_point_type_card_quota` exit 0；
- `_test_fa_prefilter` 40 断言、`_test_backtest_trigger_factor_subset` 18/0、`_test_fa_backtest_speedups` 7/0、`_test_prebuy_known_factor_short_circuit` 59/0、`_test_token_age_sec` 43/0、`_test_live_prefilter_parity` 24/0、`_test_launch_bundle_factors` 141/0、`_test_high_hold_rise_leg_condition` 6/0、`_test_sellside_s2_legs` 41/0。

### 0.3 fixture 真实性复核（独立重录，不写盘到仓库）

```bash
node scripts/rust-parity/record-strategy-fixtures.cjs --out-dir /tmp/qa-t1-fixtures
node scripts/rust-parity/record-strategy-engine-fixtures.cjs --out-dir /tmp/qa-t2-fixtures
```

对 6 个 fixture 文件做结构 diff：**每个文件仅 `.recordedAtGitHead` 不同**（重录时 HEAD 已前进），`cases/expect/counts/versions/sourceDigests` 全部一致；主包 `tests/fixtures/main_pack_v185.json` 与 `scripts/deploy-trading-strategy.cjs` 的 `PACK_DEFINITION` 当前值逐位一致（22 buy / 40 sell，modules `factorCheck:v1, cheatCheck:v2, actFrontGate:v2, buyPointCheck:v2, pointType:v1`）；`tests/fixtures/main_pack_expected.json` 的 `live_buy/live_sell/bt_buy/bt_sell` 与 JS oracle 录制的 `pack-v185-load.json` 子集（SE-PACK-007/009 按 action 过滤）结构逐位一致，`resolve` 摘要与 SE-PACK-004 一致。

### 0.4 版本常量与三键集核对（对 JS 基线实时计算）

| 常量/键集 | Rust | JS 实测 | 结论 |
|---|---:|---:|---|
| `FACTOR_PREBUY_VERSION` | FP183 | FP183 | 一致 |
| `CHEAT/ACT_FRONT/BUY_POINT_FACTOR_VERSION` | CF1 / AF3 / BPF3 | CF1 / AF3 / BPF3 | 一致 |
| `POINT_TYPE_VERSION` / `SELL_POINT_TYPE_VERSION` | PT333 / SPT8 | PT333 / SPT8 | 一致 |
| Jev v1 常量 | D3.81 / AF1 / BP69 | D3.81 / AF1 / BP69 | 一致 |
| FA 键集（含硬编码 59 并集） | 490，顺序/集合一致 | 490 | 一致；`gmgnRiskCovered` 不在 FA |
| PreBuy 键集（停用服务保留校验） | 82，顺序/集合一致 | 82 | 一致 |
| GMGN 键集（停用服务保留校验） | 28，顺序/集合一致 | 28 | 一致 |
| `point_types_v1.json`（PT333） | 29 条 | 29 条 | `id/active/condition/policy/premise/顺序` 全一致；**均缺 `label` 字段**（见 §4） |
| sellPointType 条件/policy（SPT8） | 7 条 | 7 条 | 条件全文与 policy 一致（Rust 侧均缺 `label`） |

无 DB/网络依赖：`richer-strategy` 依赖仅 `serde`/`serde_json`/`richer-core`（`richer-core` 当前未被 lib 使用，cargo 报 unused dependency warning），src 中无 `reqwest`/`supabase`/`std::net`/`std::time::{SystemTime,Instant}`/`Date.now`；tests 仅用 `std::fs` 读 fixture。

## 1. 抽查结论（spec / JS 源码 / QA 已确认语义）

### 1.1 T1 ConditionEvaluator

- **公开 `evaluateTri` 与内部递归 `_evaluateNodeTri` 的 knownKeys falsy 分叉：按真实 JS 分别复刻（通过）。**
  - JS 实测（Node v23.4.0）：`evaluateTri('missing IS NULL', {}, null)` → `true`（`_compileTriOperand`: `if (knownKeys && !knownKeys.has(operand))`，falsy=不过滤）；`_evaluateNodeTri(ast, {}, null)` → `null`（`_getOperandTri`: `if (!knownKeys || !knownKeys.has(operand)) return {known:false}`）。
  - Rust：`condition_evaluator.rs:300-303`（编译路径 Falsy → 直接查因子）与 `958-959`（递归路径 Falsy → UNKNOWN）分别复刻；`tests/condition_evaluator_spec.rs:967-1005` 断言两路径在 `KnownKeys::All`/`Raw(0)` 的分叉及 truthy Set 一致；fixtures 中 edge 9 例 `triRefObserved` + fuzz 166 例 `evaluateTriRefObserved` 均对拍到 JS 私有递归观测值。
  - ⚠ 文档一致性（非阻断）：recorder `fixtureContract` 写「不要求 Rust 复刻该私有实现分叉；Rust 递归参考实现应对齐公开 evaluateTri 语义」，`ledger.json` 写「以公开 API 为准」，而实现/测试按 Lead「严格逐位复刻 JS 行为」复刻了私有分叉。公开 API（生产路径，`StrategyEngine.may_trigger` 用 `evaluate_tri_arc`）行为正确；建议 Lead 统一 spec §2.3.3/§2.3.4（现文“语义完全相同”与真实 JS 不符）与 ledger 文案。
- **错误消息逐字（基本通过，数值 ToString 例外见 B-2）**：8 条解析错误（含优先级表）、`条件表达式必须是字符串`、T1–T7 TypeError 文案、`未知因子: <key>` 均由 JS oracle fixtures + 单测锁定；`ConditionError::Display`/`name()` 与 `$jsThrow` 编码一致。`_evaluateNode` 保持对其它 crate 可见（`pub fn evaluate_node`）。
- **解析/求值/校验/收集/提取/评分**：解析器逐行对照 JS（无 EOF 检查、AND/OR/IS/NULL 无词边界+ASCII 大小写不敏感、三套数值 helper 独立、`[A-Za-z0-9_.]` 词法、单引号无转义、8 错误优先级）；短路/异常顺序（`1 == 2 AND x > 1` with null → false；`1 == 1 AND x > 1` with null → T1 TypeError）；Map/Object 查找与 hand AST JsValue 类型保留；`validateCondition` IS NULL 操作数校验；`collectFactorKeys` 左值无条件收集 + ASCII `[0-9]` 正则 + 非 ASCII 数字入键；`extractBuyRangeFromCondition` 的 `{}` vs `null`（`Option<AgeRange>`）与 `rightString` 不看、`Number()` 转换；`evaluateWithScore` 叶子异常吞掉/OR 不短路；均与源码一致，fixture 0 diff。
- **API/性能小风险（非阻断）**：`evaluate_tri(ConditionInput::Ast(&Ast))`（`condition_evaluator.rs:764-779`）每次重新编译，未走 `Arc` 身份缓存；JS `WeakMap` 对同一 AST 对象缓存。`evaluate_tri_arc`（`:792-800`）已缓存且 `StrategyEngine::may_trigger`（`engine.rs:720`）使用它；M2/M5 调用方须用 `_arc`/字符串路径，避免性能回退。

### 1.2 T2 StrategyEngine / legs / validation

- **21 步校验顺序与错误优先级**：逐行对照 `StrategyEngine.js:345-680`，Rust `engine.rs:203-577` 命中顺序一致（必填→action→退役字段 groups/cycle/sellPercentage→parse→FA condition→PreBuy 两字段→FA 四字段+signalGate.recheckCondition→C84 互斥→GMGN→buyPhase→cheat 仅买→signalGate normalize/仅买/七字段互斥→去抖→factorSellFilter→sellKind→组装）；`invalid-cases.json` 463 例（含 rule 87、unknown-factor 22、load-required 20、load-legacy 15 等）0 diff。
- **signalGate 6 键**：`normalize.rs:664-827` 键白名单与顺序 `maxTriggers/cheatRecheck/recheckCondition/bpPassLevels/triggerCooldownSec/fpRetry`、缺省 `1/false/null/['good','neutral']/3/0`、字段校验顺序、未 trim 原文保留、标量 bpPassLevels 包装、长度按 UTF-16、`''` 报错、各 JSON 文案均与 `StrategyEngine.js:220-310` 一致；`invalid-cases` 36 例 normalizeSignalGate + rule 互斥用例通过。
- **priority 排序**：**不通过（见 B-1）**。当前主包 62 条（全有限数值）及 fixtures 85 例（最长 priority 数组 5）通过；混合类型 / NaN 长数组（≥64）与 V8 TimSort 不一致。
- **validateLegs / validatePack / validateExperimentPointTypes 与 28/29 差异**：通过。`validate.rs` 与 `StrategyLibraryService.js:84-320` 逐条一致（顶层 side/legs 短路；leg 对象/condition/cards/C84/buyPhase/去抖/factorSellFilter/sellKind/cheat/pointType/signalGate 4+1 模板与 else-if 短路/CONDITION_FIELDS 收集序；validatePack 顶层键白名单、burstCooldown 五条消息、modules 未知模块双错误同序不去重、pointType 模块绑定；EPT 双错误并列）。28 vs 29：`validateLegs` 用 `non_normal_point_type_ids()`（28 项，不含 normal）于 `point_type.rs:225-258`；`assertLegPointTypeBindings` 用 `point_type_ids()`（29 项含 normal 末位）于 `:297-360`；`SE-VL-008g/l` 输出逐字符合 JS。
- **main pack v185 输出**：通过。`pack-v185-load.json` 16 例 + `strategy_engine_spec` 的 `main_pack_v185_parity_live_and_backtest`/`main_pack_resolve_oracle` 覆盖：`validatePack` valid；默认 PT333 过滤 10 买腿（disabled `[22,23,27,32,21,28,35,36,37,38,39,41]`）、40 卖腿、F24b 顺序与 cooldown 数组；`strategyResolved` 形状/版本 `{FP183,CF1,AF3,BPF3,PT333}`/审计 `sellPointTypes`/premise（`mm_early_confirm`, `mm_early_sellpoint`）；live/backtest 组装差异用例 SE-PACK-013~018 通过。
- **getStrategy undefined / status null**：通过（空数组 id 例外见 B-4）。Rust `get_strategy` 返回 `Option<&Strategy>`（missing → None，`engine.rs:759`）；fixture `$jsUndefined:true` 与 `getStrategyStatus` missing `null` 区分；`SE-STAT-001b`（probeId `no-such-id`）真查 missing 并期望 `$jsUndefined`；重复 id 退化首项也已锁。
- **停用服务键集校验**：通过。PreBuy 82 / GMGN 28 冻结常量与 JS 基线集合/顺序完全一致并仍参与 `loadStrategies`/`validateLegs` 校验（`constants.rs`、`validate.rs`）；`factor_key_sets_baseline` 逐键验证 490/82/28 接受与跨集拒绝，`gmgnRiskCovered` 不在 FA 集。
- **版本常量来源**：通过。`constants.rs` 六项基线常量与三项 Jev v1 常量均等于当前 JS 源导出；`module_registry` 变体表与 JS `REGISTRY` 一致；`$m0` diff 为空，非硬编码过期值。

## 2. Blocking 清单（最小反例与证据行号）

### B-1 priority 排序在长混合/NaN 数组上与 V8 TimSort 不一致（契约违约）

- 契约：spec §4.1 + §5.6 + Lead 裁定 Q7/Q25 明文——必须复刻 `(a,b)=>a.priority-b.priority` 的 V8 TimSort 比较序列，**逐位一致，不得以输入边界或 divergence 回避；实测不一致即修实现**。
- 证据：
  - `rust/crates/richer-strategy/src/strategy/priority.rs:26-27` `min_gallop` 字段 dead code；`merge_low`（`:310-330`）/`merge_high`（`:332-353`）为通用线性合并，缺少 V8/Java TimSort `MergeLow/MergeHigh` 的退化/跳跃逻辑（例如 MergeLow 预置 B[0] 与 `len1 == 1` 快速分支）；`merge_collapse`（`:385-399`）亦缺第二条件。最小反例正是 gallop 修剪后 `len1 == 1` 的 MergeLow 分支。
  - 现有覆盖不足：`eval-sort-cases.json` priority 数组最大长度 5（`SE-EVAL-003a~j`），`strategy_engine_spec.rs:1276` 单测最长 7；主包 62 腿全为有限数值（传递 comparator，恰好一致）。
- 独立最小反例（本机 Node v23.4.0 对真实 JS `StrategyEngine.loadStrategies`；Rust 对实际 `StrategyEngine::load_strategies` / `sort_permutation_by_priority`）：
  - 64 条买腿，`priority`：`s0=1`、`s33=NaN`、其余 63 条 `=0`（`condition:'x > 1'`）。
  - JS 结果顺序：`s1,s2,...,s63,s0`
  - Rust 结果顺序：`s1,s2,...,s32,s0,s33,...,s63`
  - 即单个 NaN + 一个 1 + 其余 0、长度 64 即可复现；随机混合/NaN 数组扫描 1000 例中 184 例不一致（全部 `len≥64`；最短 64）。
- 影响：当前主包（全数值）与 ≤63 元素数组不受影响；但 Q7/Q25 明文要求支持混合类型/NaN 且禁止登记 divergence 或按边界规避。**必须改为复刻 V8 TimSort**（补齐 MergeLow/MergeHigh 的 B[0] 预置、`len1==1`/`len2==0` 分支、minGallop 跳跃合并与 MergeCollapse 完整条件），并在 `eval-sort-cases.json` 增补 ≥64 混合/NaN 反例（含上述最小例）。

### B-2 JS `Number::toString` 最短表示平局规则不一致（T1/T2 双模块影响）

- 证据：`rust/crates/richer-strategy/src/numeric.rs:155-204` 用 Rust `format!("{:e}", abs)` 生成最短表示（`:169`）；Rust 与 V8 的最短平局取舍不同（tie-odd vs V8 tie-even）。
- 独立实测（正确位模式输入，排除 serde_json 解析误差）：30,000 个随机有限 double 位模式中 7 例不一致（0.023%），例：
  - `619768206561690.2`：JS `String` = `"619768206561690.2"`，Rust `js_number_to_string` = `"619768206561690.3"`（另有 `-1785568599259355.2`、`1802677504824551.2`、`-11386215960006.062`、`-209233491811365.12` 等；两种十进制串 parse 回同一 double，但 ToString 文本不同）。
- 实际 API 反例（直接对当前 crate 与 JS 运行）：
  - T1：`ConditionEvaluator.collectFactorKeys({type:'IS_NULL', operand:619768206561690.2})` → JS `["619768206561690.2"]`，Rust `{"619768206561690.3"}`（`js_value.rs:371` / `condition_evaluator.rs:1150-1180`）。
  - T2：`loadStrategies([{id:619768206561690.2,name:'n',action:'hold',priority:1,condition:'x > 1'}])` → JS `策略[619768206561690.2]的action必须是 'buy' 或 'sell'`，Rust `策略[619768206561690.3]的action必须是 'buy' 或 'sell'`（`engine.rs:243-250` 经 `JsVal::js_to_string`；同样影响 `collectFactorKeys` 输出、错误消息中的 `JSON.stringify`/模板、手构 AST 非数值查表键以外的 ToString 结果）。
- 影响：T1 错误消息/收集结果与 T2 错误消息/数值转字符串字段在极端 double 值上不逐位一致（spec §2.1.1/§2.1.4、§1.5.1 要求 JS 语义）。建议复用已落地的 `richer-core` 最短/tie-even 数字实现（或修正 tie-even 规则），并补该反例 fixture。

### B-3 `StrategyEngine` 构造器对 `null` 配置行为不一致

- 证据：`rust/crates/richer-strategy/src/strategy/engine.rs:79-90` `from_config` 将 `config.is_nullish()` 一律归一为无 strategies 并返回 `Ok(engine)`。
- 最小反例：
  - JS：`new StrategyEngine(null)` → `TypeError: Cannot read properties of null (reading 'strategies')`（`StrategyEngine.js:323-333`；默认参数 `config = {}` 只对 `undefined` 生效）。
  - Rust：`StrategyEngine::from_config(&JsVal::Null)` → `Ok` 且 `get_strategy_count()==0`，不报错。
- 现有测试：`SE-CONSTRUCT-001~004` 未覆盖 `null` 配置。要求：`JsVal::Null` 返回对应 `TypeError`（`Undefined` 走默认 `{}`），并补 fixture/单测。

### B-4 `JsVal::js_strict_eq` 将不同空数组/空对象判为严格相等

- 证据：`rust/crates/richer-strategy/src/strategy/value.rs:339-355` 对 Array/Object 使用 `same_ref(a.as_ptr(), b.as_ptr())`；空 `Vec` 的 dangling ptr 相同且非 null，导致两个不同空数组/空对象返回 `true`。
- 最小反例（实际 crate vs JS）：
  - JS：`[] === []` / `{} === {}` 为 false；`engine.getStrategy([])` 在 `id: []` 策略上返回 `undefined`。
  - Rust：`JsVal::Array(vec![]).js_strict_eq(&JsVal::Array(vec![])) == true`；`JsVal::Object(vec![]).js_strict_eq(&JsVal::Object(vec![])) == true`；`engine.get_strategy(&JsVal::Array(vec![]))` 返回 `Some`。
- 影响：`getStrategy`（`engine.rs:759`）、`setStrategyEnabled`（`:779`）、`isStrategyEligible` 的 `excludeStrategyIds` 匹配（`:608`）在空数组/空对象 id 上误命中；`id: []` 是 truthy 合法 id。要求修正严格相等（聚合值仅在确有同一身份时 true，不能靠空 Vec dangling pointer；必要时明示 Rust Value API 的引用身份限制并补反例测试）。

### B-5 T1 差分 fuzz 验收未完成（<10k 且 fuzz.cjs 仍为占位）

- 证据：`scripts/rust-parity/fuzz.cjs:2,10-11` 仍 `NOT_READY M0` / `exit 2`；提交的 `rust/fixtures/strategy/conditions/fuzz-corpus.json` 仅 **500 例**且按 recorder 说明“默认仅生成合法表达式”；无 `fuzz-regressions.json`，无 Rust 回放器。
- 契约：`docs/rust-migration/tasks/M1-T1-condition-evaluator.md:15` 与 spec §3.4 要求随机合法/非法表达式 **≥10,000 例**、`fuzz.cjs` 接入并支持 `evaluateTri` vs 递归随机对拍；QA 预审 `qa-m1-spec-review-T1-T3.md:136,314` 明确要求先实现 fuzz 驱动。当前 1578 fixture 中的 fuzz 仅为 500 例合法表达式，未达验收。
- 要求：实现 `fuzz.cjs` JS oracle + Rust replay（固定 seed，落 regressions 文件），跑 ≥10k 例并记录 seed/结果；或用正式 Lead 豁免并同步修订任务卡/spec（目前台账/spec 无豁免记录）。

### B-6 T1 性能基准验收缺失

- 证据：`docs/rust-migration/tasks/M1-T1-condition-evaluator.md:17` 要求“条件求值性能不低于 JS（目标 ≥2×，记录报告）”；`scripts/rust-parity/benchmark.cjs:2,10-11` 仍是 M2 占位（exit 2）；`docs/rust-migration/` 下无 T1 benchmark 报告，`condition_evaluator_spec.rs` 无基准。
- 要求：补 T1 条件求值（含 `evaluate`/`evaluateTri` 编译缓存命中 vs JS）基准报告，或由 Lead 明确书面豁免并更新任务卡。

## 3. 非阻塞观察 / 测试质量风险

1. **T2 parity harness 存在恒真/替代字段（未掩盖已发现的实现 bug，但削弱对拍独立性）**：
   - `strategy_fixtures_parity.rs:296-303` `getStrategyMissing` 恒输出 `$jsUndefined`、`getStrategyMissingIsNull` 恒 false；`314-315` `getAllStrategiesIsCopy`/`getAllStrategiesElementsSameRefs` 恒 true；
   - `:418-421` `buySameAsDefinitionBuyLegs` 用 `point_type_active_by_id.is_none()` 代替实际与定义数组比较、`sellSameAsDefinitionSellLegs` 恒 true；
   - `:513-522` `updateConfigMergedHasResolved`/`memoryConfigObjectReplaced` 用 `update_called`/`memory_updated` 代替检查 merged 内容。
   - 真正的 missing 与 merged 内容在 `SE-STAT-001b` 和 `strategy_engine_spec` 单测中有覆盖；建议把这些字段改为真实比较或明确标为不可用 JSON 表达。
2. **T2 harness 缺失 fixture 静默跳过**：`strategy_fixtures_parity.rs:597-600,630-651` 文件缺失时 `n=0` 且测试仍通过（仅当 `n>0` 断言下限）。建议缺失直接 panic/`unwrap`。
3. **T1 jsOnly 略保守**：26 例中 `CE-EDGE-TRI-060~067`（非 Set knownKeys）、`VALIDATE-010`（T4 纯数值短路）、`VALIDATE-TYPEERROR-002`（T5）、`VALIDATE-NONAST-001~004` Rust 实际均能表达且已实现，但 fixture 因 spec 允许而标 jsOnly 跳过；对应行为由 `condition_evaluator_spec.rs:889-965` 单测覆盖（本 QA 抽查通过），未发现借 jsOnly 掩盖 bug。`proto-object` 12 例属 OPEN-7 允许的 jsOnly。
4. **fixture 编码器排序 key 与错误消息键序**：`strategy-fixtures-encoding.cjs:71-75` 将输入对象 key 字典序输出，而 JS 错误消息多处嵌入 `JSON.stringify(raw)` / `Object.keys` 首键；现有用例未暴露（均通过），但非规范键序的多未知键/JSON.stringify 错误文案未被 fixture 锁定。实现侧 `JsVal` 反序列化保留插入序（`value.rs:700+`），但 `JsVal::from_json_value` 因 serde_json 默认 BTreeMap 会排序（`value.rs:60-72`），M2/M5 接线须注意用有序反序列化并补单测。
5. **数值输入解析 1 ulp 风险（环境/依赖）**：`Cargo.toml` 的 `serde_json` 未启 `float_roundtrip`；实测 `serde_json::from_str("6.214220940698814e+302")` 与正确舍入相差 1 ulp（0x...89a0 vs 0x...899f）。T1/T2 现有 fixture 数值简单未受影响，但高精度配置/JSON 输入在 M2/M5 需评估（T3 已有同类讨论）。
6. **T2 `assert_point_types_valid` 差异（基线不可达）**：缺 JS 的 `type.active` 布尔检查；condition/premise parse 异常被包装成 `...解析失败：...` 而 JS 裸抛；policy 校验对 `normal`（JS 因 condition==null 跳过）照算。因注册表为内嵌快照且基线合法，当前无行为差异；注册表编辑/新版本同步时须补。
7. **注册表 label 缺失（M3 交接）**：`point_types_v1.json` 29 条全部缺 `label`；`PointTypeEntry` 与 `SellPointTypeEntry` 均无 `label`（sell 侧 `note` 为简化文本，非 JS 全文/美元备注）。T2 纯校验/审计不消费 label，但 M3 分类产物/信号页需要 `label`/`note`，须在 M3 spec 补齐，勿视为已迁移。
8. **`build_strategy_config` 引用身份**：spec §2.5.3 步骤 14 要求无 pointType 时返回 `buyStrategies` 与 definition 同引用；Rust `JsVal` 为值类型，`pack.rs:440-480` 返回 clone（值相等但非同引用）；harness 用 surrogate 布尔掩盖。若 M2/M5 不依赖外部就地修改则功能等价，否则需明确 Value 语义/返回共享引用或登记差异。
9. **`load_strategies(&mut self)` 失败后半状态**：JS 保留前 i 条；Rust `engine.rs:164-201` 同样保留（fixture 未断言）；spec Q18 写“Rust 不暴露半初始化引擎”，`with_strategies`/`from_config` 满足，但直接复用 `&mut StrategyEngine` 调用后仍可观察前 i 条；建议文档明确或失败回滚。
10. **`evaluate_tri` Ast 入口未缓存**（见 §1.1）；`PointTypes` snapshot 缺 label 见上条。
11. **`JsVal` 空聚合严格相等**已列 B-4；另 `JsVal::js_to_string` 对字符串的 `prop` 取索引按 char 而非 UTF-16 code unit、`resolve_modules`/`from_config` 等边缘弱类型输入存在非生产差异，建议后续补齐边界单测。

## 4. 建议 Gate 前置动作

1. 修 B-1：复刻 V8 TimSort 的 MergeLow/MergeHigh（含 B[0] 预置、`len1==1`/`len2==0`、minGallop 跳跃）与 MergeCollapse 第二条件；补 ≥64 混合/NaN priority fixtures（含 64 项 `1 + NaN + 0` 最小例）并加 fuzz/随机长数组对拍；不得登记 divergence。
2. 修 B-2：将 `js_number_to_string` 改为与 V8 一致的最短 tie-even（建议复用 `richer-core` 已落数字实现或移植），补 tie 反例；修 B-3 `from_config(null)` TypeError；修 B-4 空聚合 `js_strict_eq` 并补单测/fixture。
3. 补 B-5：实现 `scripts/rust-parity/fuzz.cjs` 的 JS oracle + Rust 回放与 ≥10k 随机合法/非法表达式差分 fuzz（记录 seed / regressions），或取得 Lead 书面豁免并更新任务卡/spec。
4. 补 B-6：补 T1 条件求值基准报告（JS vs Rust，含编译缓存命中），或取得 Lead 书面豁免。
5. 清理 §4 非阻塞测试质量问题（尤其是 harness 替代字段、缺失 fixture 静默跳过、key 序编码）并与 Lead 同步 `knownKeys` falsy 分叉在 spec/ledger 与 recorder 注释中的口径；M3 交接前补齐 `label`/`note`。

## 5. 复现命令/最小反例（供研发复核）

```bash
# 1) Rust 全量
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-strategy -- --nocapture

# 2) JS oracle 重录（只写 /tmp）
node scripts/rust-parity/record-strategy-fixtures.cjs --out-dir /tmp/qa-t1-fixtures
node scripts/rust-parity/record-strategy-engine-fixtures.cjs --out-dir /tmp/qa-t2-fixtures
```

- B-1 最小例：64 条策略，priority 依次为 `[1,0,...,0(NaN 在第 33 项),0,...]`；JS `StrategyEngine` 顺序 `s1..s63,s0`，Rust `s1..s32,s0,s33..s63`（可用 64 项 `priority` 数组直接对拍 `Array.prototype.sort((a,b)=>a-b)` 与 `sort_permutation_by_priority`）。
- B-2 最小例：`ConditionEvaluator.collectFactorKeys({type:'IS_NULL',operand:619768206561690.2})` → JS `619768206561690.2` vs Rust `619768206561690.3`；或 `loadStrategies` 数字 id `619768206561690.2` 的 action 错误消息。
- B-3 最小例：`new StrategyEngine(null)` JS 抛 `TypeError: Cannot read properties of null (reading 'strategies')`；Rust `from_config(&JsVal::Null)` 返回 `Ok`。
- B-4 最小例：`getStrategy([])` 对 `id: []` 策略 JS 返回 `undefined`，Rust 返回 `Some`；`JsVal::Array(vec![]).js_strict_eq(&JsVal::Array(vec![]))` Rust 为 `true`、JS 为 `false`。

## 6. 结论

**FAIL**：当前实现主体语义、T1/T2 已录 fixture 与 JS oracle 对拍质量较高（1578 + 564 例 0 diff，JS oracle 单测全绿，版本/键集/主包快照均验证一致），但存在 B-1 priority 长混合/NaN 数组契约违约、B-2 数值 ToString 平局差异、B-3 构造器 null 分歧、B-4 空聚合严格相等误判，以及 B-5/B-6 两项 T1 验收缺口；需修复/豁免并补齐覆盖后重验。
