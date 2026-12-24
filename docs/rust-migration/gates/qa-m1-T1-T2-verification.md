# QA 验证报告：M1-T1 ConditionEvaluator / M1-T2 StrategyEngine（含 B-1..B-6 复验）

- 审阅人：rm-qa（独立 QA）
- 日期：2026-12-24（复验）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；验证时 HEAD `0b0ea7be`
  - 相关提交：`2215c157`（T1/T2 初版实现）→ `cf7195ea`（QA blocking B-1..B-4 + 非阻塞修复）→ `66db0fb2`（fuzz 10k + benchmark 工具/报告）→ `87e62291`（ConditionEvaluator hot path 优化 + ToPrimitive 关系比较）→ `0b0ea7be`（richer-core jsnum 修复，T1/T2 复验在其上通过）。
  - JS 基线核对：`git diff 093732b3..HEAD -- src/strategies src/web/services/StrategyLibraryService.js src/market-analysis src/trading-engine/core/entry-premise.js src/trading-engine/core/sell-gate-layer.js src/trading-engine/pre-check scripts/deploy-trading-strategy.cjs` 为空；T1/T2 相关 JS 源与 oracle 未被改动。
  - 验证时工作树：`rust/crates/richer-strategy`、`rust/crates/richer-cli`、`rust/fixtures/strategy`、`scripts/rust-parity/{fuzz,benchmark,condition-parity-cli}.cjs` 干净；仅 `docs/rust-migration/gates/qa-m1-T1-T2-verification.md`（本报告）由 QA 更新，未改代码、未 commit。
- 被审对象：
  - T1：`rust/crates/richer-strategy/src/{condition_evaluator,ast,error,js_value,numeric,fast,fast_plan}.rs`、`tests/condition_evaluator_spec.rs`、`tests/condition_fixtures_parity.rs`
  - T2：`rust/crates/richer-strategy/src/strategy/{engine,normalize,validate,pack,point_type,sell_point_type,module_registry,priority,leg,value,constants,constants_generated}.rs`、`strategy/point_types_v1.json`、`tests/strategy_engine_spec.rs`、`tests/strategy_fixtures_parity.rs`、`tests/priority_sort_oracle.rs` + `tests/fixtures/priority_sort_oracle.json`
  - 工具：`rust/crates/richer-cli/src/{condition,main}.rs`、`scripts/rust-parity/{fuzz,benchmark,condition-parity-cli}.cjs`
- 前次 QA 报告（`730652b0` 归档前状态）结论为 FAIL（B-1..B-6）；本次为独立复验。

## 结论摘要

**结论：PASS（B-1..B-6 全部闭合；未发现新阻断/偷工；仅余非阻断文档与覆盖改进项，见 §5）**

| 项 | 结果 |
|---|---|
| `cargo test -p richer-strategy` | 全绿：**82 tests passed / 0 failed**（14 unit + 25 T1 spec + 3 T1 parity + 2 priority oracle + 35 T2 spec + 3 T2 parity） |
| `cargo test -p richer-cli` | 全绿：6 passed / 0 failed |
| T1 fixtures 1578 例（1552 过 / 26 jsOnly / 5 语料跳过） | 0 diff（与上轮一致） |
| T2 fixtures 564 例（564 执行 / 564 过 / 0 跳过） | 0 diff（与上轮一致） |
| B-1 priority V8 TimSort | **闭合**：412 oracle + QA 独立 3000 随机混合/NaN 0 diff；QA 最小 64 腿反例逐位一致 |
| B-2 Number::toString | **闭合**：zmij 最短 + ES 阈值；QA 独立 30,000 bit-exact double 0 diff；最小 `619768206561690.2` T1/T2 反例一致 |
| B-3 `from_config(null)` | **闭合**：精确 `TypeError: Cannot read properties of null (reading 'strategies')`；undefined 走默认 |
| B-4 空聚合严格相等 | **闭合**：`Arc` 身份；不同 `[]`/`{}` 严格不等、`getStrategy([])` 不误命中 |
| B-5 T1 差分 fuzz | **闭合**：真实 10,000 mixed / 10,000 valid / 10,000 invalid / 第二 seed 5,000 全 PASS 0 diff |
| B-6 T1 性能基准 | **闭合**：独立 benchmark 纯求值 **4.46× / 2.97× / 2.54× / 2.80×**（evaluate / evaluateTri / evaluateAst / evaluateTriAst），checksum 两侧一致 |

## 0. 执行命令与原始结果

### 0.1 Rust 测试（HEAD 0b0ea7be）

```bash
export PATH="$HOME/.cargo/env:$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-strategy -- --nocapture
cargo test --manifest-path rust/Cargo.toml -p richer-cli
```

`richer-strategy`：`EXIT=0`，82 tests passed / 0 failed：

| test target | 结果 |
|---|---|
| `unittests src/lib.rs` | 14 passed; 0 failed |
| `tests/condition_evaluator_spec.rs` | 25 passed; 0 failed（新增 ToPrimitive 关系比较、深混合嵌套等） |
| `tests/condition_fixtures_parity.rs` | 3 passed; 0 failed |
| `tests/priority_sort_oracle.rs` | 2 passed; 0 failed（412 oracle + 最小 64 反例） |
| `tests/strategy_engine_spec.rs` | 35 passed; 0 failed（新增 from_config null、strict_eq 聚合身份、number tie、key 序、label、tri 三入口） |
| `tests/strategy_fixtures_parity.rs` | 3 passed; 0 failed |
| Doc-tests | 0 |

T1 fixture 逐文件（未变）：`edge-syntax-eval` 979 total / 953 compared / 953 passed / 26 jsOnly / 3 fixture-declared / 0 diff；`fuzz-corpus` 500 / 500 / 500 / 0 / 0 / 0；`real-conditions` 99 / 99 / 99 / 0 / 2 / 0；合计 **1578 total / 1552 passed / 26 jsOnly / 0 diff**。

T2 fixture（未变）：`pack-v185-load.json` 16 + `invalid-cases.json` 463 + `eval-sort-cases.json` 85 = **564 例全部执行并断言通过，0 跳过**（2 个 `jsOnly` 标记用例由 Rust 实际执行通过）。

`richer-cli`：6 passed / 0 failed。相关 JS oracle 源文件相对基线 diff 为空（上一轮 19 个 JS 单测全绿，本轮仅验证 Rust 变更未破 fixture）。

### 0.2 B-1 复核：priority V8 TimSort

- 实现：`strategy/priority.rs` 已逐行移植 V8 `array-sort.tq` TimSort（`CountAndMakeRun` / `BinaryInsertionSort` / `GallopLeft` / `GallopRight` / `MergeAt` / `MergeLow` / `MergeHigh` 含 `minGallop` 持久状态 / `MergeCollapse` 含第二条 invariant / `MergeForceCollapse`），`tests/priority_sort_oracle.rs` 锁 412 例。
- QA 独立复核：
  1. 对 `tests/fixtures/priority_sort_oracle.json` 的 412 例用 Node v23.4.0 的 `Array.prototype.sort((i,j)=>vals[i]-vals[j])` 重新计算期望：**412/412 一致**（fixture 非手写）。
  2. QA 独立随机生成 3,000 组混合/NaN priority 数组（含 `null/bool/字符串/""/NaN/±Infinity/-0/大数/空格数字`，长度 1..520；1,800 组 len≥64）对拍 V8：**3000/3000 0 diff**。
  3. 上轮最小反例（64 腿 `s0=1, s33=NaN, 其余 0`）走实际 `StrategyEngine::load_strategies` 与 JS `StrategyEngine.loadStrategies`：两者均为 `s1,s2,...,s63,s0`；`sort_permutation_by_priority` 返回 `[1..63,0]`。**闭合。**

### 0.3 B-2 复核：JS `Number::toString`

- 实现：`numeric.rs:155+` 改为 `zmij` 最短数字串 + ES `Number::toString` 记数阈值，修正 tie-even；`condition_evaluator_spec` / `strategy_engine_spec` 补 tie 反例。
- QA 独立复核（bit-exact 输入，避免 serde 解析误差）：30,000 个随机有限 double 位模式（去重后 29,992）+ 特殊值（0/-0/subnormal/1e±300/2^53/大数/tie 例）与 Node `String(n)` 对比：**29,992/29,992 0 diff**（修复前为 7 例不一致）。
- 上轮最小反例（实际 crate vs JS）：
  - `collectFactorKeys({type:'IS_NULL', operand:619768206561690.2})` → 两侧均 `"619768206561690.2"`；
  - `loadStrategies([{id:619768206561690.2,name:'n',action:'hold',priority:1,condition:'x > 1'}])` → 两侧错误消息均为 `策略[619768206561690.2]的action必须是 'buy' 或 'sell'`。**闭合。**

### 0.4 B-3 / B-4 复核

- **B-3**：`engine.rs:79-94` 对 `JsVal::Null` 返回 `TypeError: Cannot read properties of null (reading 'strategies')`，`Undefined` 走默认空配置。独立 probe 与 JS `new StrategyEngine(null)` / `new StrategyEngine(undefined)` 输出一致；单测 `from_config_null_throws_and_undefined_defaults` 已加。**闭合。**
- **B-4**：`strategy/value.rs` 的 `JsVal::Array/Object` 改为 `Arc` 承载共享身份；`js_strict_eq` 对聚合按身份比较，空数组/空对象不再因 dangling ptr 误等。独立 probe：`JsVal::array(vec![]).js_strict_eq(&另一空数组)==false`、空对象 `false`；对 `id: []` 策略 `get_strategy(&[] )` 为 `None`，与 JS `getStrategy([])===undefined` 一致；单测 `js_strict_eq_aggregate_identity` 已加。**闭合。**

### 0.5 B-5 复核：真实差分 fuzz

```bash
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224 --only-valid
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224 --only-invalid
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 5000  --seed 987654321
```

独立实测结果（均 exit 0）：

| 运行 | cases | valid/invalid/real/special/random | ops 比较 | jsOnly skip | 结果 |
|---|---:|---|---:|---:|---|
| mixed seed 20261224 | 10,000 | 5572 / 4428 / 78 / 45 / 9712 | 75,523 | 31 | PASS 0 diff（Rust CLI wall 989ms，elapsed 1951ms） |
| `--only-valid` | 10,000 | 10000 / 0 / 78 / 0 / 9854 | 80,000 | 0 | PASS 0 diff |
| `--only-invalid` | 10,000 | 0 / 10000 / 0 / 0 / 9955 | 70,000 | 0 | PASS 0 diff |
| second seed 987654321 | 5,000 | 2800 / 2200 / 78 / 45 / 4712 | 37,751 | 31 | PASS 0 diff |

- 真实性检查：`scripts/rust-parity/fuzz.cjs`（1,216 行，非占位）使用真实 JS `ConditionEvaluator`（`record-strategy-fixtures.cjs` 的 `runOp`）作 oracle，Rust 侧经 `richer` CLI（`rust/crates/richer-cli/src/condition.rs:261+`）调用 `richer_strategy` 公开 API 逐 op 比对；比较用 `scripts/rust-parity/compare.cjs`；无硬编码期望/跳过失败路径。
- 31 个 jsOnly skip 分布：T3 非 Set knownKeys ×10、T5 非 Set availableFactorIds ×5、OPEN-7 Object 原型链 ×16（符合 spec §3.2/§3.4 允许范围）。QA 另独立构造 **134 例扩展差分**（fuzz 随机值域外的数组/对象因子值关系比较、同因子聚合 `b == b`、Map knownKeys、Map availableFactorIds、T3/T5 非 Set 原始值）对拍 JS 与 Rust CLI：**134/134 0 diff**，确认 skip 未掩盖缺陷、ToPrimitive 新语义正确。
- 代码审阅：`87e62291` 新增 `fast.rs` / `fast_plan.rs` 的 TLS 4-slot plan cache 仅缓存编译计划（内容精确比较 key + evaluator id + clear_cache generation；不缓存求值结果）；`evaluate_tri_ast_borrowed`/`evaluate_tri_arc` 指针缓存有 `strong_count>0` 存活校验；`evaluate_str` 空串/trim/缓存错路径与 JS 一致。**B-5 闭合。**

### 0.6 B-6 复核：性能基准

```bash
export PATH="$HOME/.cargo/env:$HOME/.cargo/bin:$PATH"
node scripts/rust-parity/benchmark.cjs --module strategy.condition \
  --expressions 300 --frames 100 --iters 7 --warmup 2 --json
```

本机（Apple M3 / arm64，Node v23.4.0 / V8 12.9，rustc 1.100.1，`richer` **release**）独立结果：`EXIT=0`、`checksumOk=true`（四 mode 均 `0xb5399662`，JS↔Rust 逐 mode 一致）、`targetMet=true`（`>=2x (pure ns/op)`），总 300 表达式 × 100 帧 = 30,000 op/轮，预热 2 + 计时 7 轮：

| mode | JS median ns/op | Rust 纯求值 median ns/op | 纯求值加速比 | target ≥2× | Rust CLI wall (ms) | e2e 加速比 | checksum |
|---|---:|---:|---:|---|---:|---:|---|
| `evaluate`（字符串，parse/TLS 计划缓存命中） | 197.4 | 44.3 | **4.46×** | 是 | 64.3 | 3.31× | 0xb5399662 一致 |
| `evaluateTri`（字符串，parse+tri 编译缓存） | 136.6 | 46.0 | **2.97×** | 是 | 64.3 | 2.29× | 一致 |
| `evaluateAst`（AST，编译计划缓存） | 161.4 | 63.6 | **2.54×** | 是 | 64.3 | 2.71× | 一致 |
| `evaluateTriAst`（AST，tri 编译缓存） | 114.5 | 41.0 | **2.80×** | 是 | 64.3 | 1.92× | 一致 |

（与协调方上一轮数 3.94×/3.05×/2.47×/3.01× 的差异在运行波动范围内；四 mode 纯求值均 ≥2×，唯一低于 2× 的是 `evaluateTriAst` 的 e2e 口径 1.92×，主口径纯求值达标。）

- 数字真实性检查：`scripts/rust-parity/benchmark.cjs`（394 行，非占位）JS 侧用真实 `ConditionEvaluator` + `process.hrtime.bigint()`；Rust 侧用 `richer parity condition-bench` 进程内 `Instant::now()`，`condition.rs:638-704` 每轮真实调用 `evaluate_str` / `evaluate_tri_str` / `evaluate_ast` / `evaluate_tri_arc` 并 `black_box` + 计算 FNV-1a checksum，无结果缓存/硬编码；原始 7 轮耗时数组非恒定（如 evaluate Rust 1.32-1.34ms/iter，JS 5.73-6.62ms/iter），checksum 对锁通过。**B-6 闭合。**

### 0.7 前次非阻断项复核（已一并修复）

- `strategy_fixtures_parity.rs` 替代/恒真字段已改为真实断言：`missing_is_null`/`missing_val`、`all_is_copy`（两次调用数组指针不同）、`all_same_refs`、`buySameAsDefinitionBuyLegs`/`sellSameAsDefinitionSellLegs`（`js_strict_eq` 真实比较）、`updateConfigMergedHasResolved`（`merged_config` 实际检查）；缺失 fixture 由 `load_fixture` 直接 panic，不再静默跳过；测试不再 `if n > 0` 绕过下限。
- `point_types_v1.json` / `PointTypeEntry` / `SellPointTypeEntry` 已补 `label`（29 条 pointType + 7 条 sellPointType）；`assert_point_types_valid` 已补 `active` 布尔检查与裸 parse 语义对齐。
- `richer-core` 的 `serde_json` 已开启 `preserve_order` 与 `float_roundtrip`（Cargo feature 统一）；T1/T2 fixture 键序/精度风险已下降。

## 1. B-1..B-6 闭合对照表

| # | 原问题 | 修复证据 | 独立复验 | 状态 |
|---|---|---|---|---|
| B-1 | priority 长混合/NaN 与 V8 TimSort 不一致 | `priority.rs` V8 逐行移植 + `priority_sort_oracle.rs`/412 fixture | 412 oracle Node 重算一致；3000 随机 0 diff；最小 64 腿一致 | **闭合** |
| B-2 | `Number::toString` tie-odd | `numeric.rs` zmij 最短 + ES 阈值 + tie 单测 | 30k bit-exact double 0 diff；`619768206561690.2` T1/T2 一致 | **闭合** |
| B-3 | `from_config(null)` 未抛错 | `engine.rs:79-94` + 单测 | 实际 probe/JS 均 TypeError 精确消息；Undefined 默认 | **闭合** |
| B-4 | 空聚合 strict_equal 误等 | `JsVal` 改 `Arc` 身份 + 单测 | 空数组/空对象严格不等；`getStrategy([])` 不命中 | **闭合** |
| B-5 | T1 差分 fuzz 仅 500 / fuzz.cjs 占位 | 真实 fuzz 驱动 + CLI + 报告 | 10k mixed/valid/invalid + seed2 全 PASS 0 diff；非占位 | **闭合** |
| B-6 | T1 无性能基准 / 未达 2× | `87e62291` hot path + benchmark 工具 | 独立 benchmark 纯求值 4.46×/2.97×/2.54×/2.80×，checksum 一致 | **闭合** |

## 2. 新回归 / 偷工检查

- 旧 fixtures（T1 1578 例 + T2 564 例）与新单测（82 tests）全绿；JS 基线源 diff 为空。
- `fast.rs` / `fast_plan.rs` 的缓存均只缓存解析/编译计划（非求值结果），带精确 key 比较、evaluator id + clear_cache generation 失效、Arc 存活校验；`evaluate_tri(Ast)` 也已接入计划缓存（上轮性能 API 小风险已闭合）。
- fuzz 与 benchmark 均走真实 JS oracle 与 Rust `richer` CLI 公开 API；未发现按 fixture 名称/seed 硬编码结果、伪造 checksum 或恒定返回；独立重算 412 priority 期望、30k double ToString、134 扩展差分均 0 diff。
- ToPrimitive 修复后，开发报告曾记载的 5 例数组/对象因子值差异在当前 HEAD 已消除（QA 独立复现 `a < b, a=[], b=[1,2]` 两侧 `true`）；`condition_evaluator_spec` 新增 `relational_to_primitive_arrays_objects` 覆盖。

## 3. 前次验收抽查项复核（仍通过）

- T1 公开 `evaluateTri` vs 内部递归 `knownKeys` falsy 分叉：仍按真实 JS 两路径分别复刻（`condition_evaluator.rs` 编译/递归路径 + 单测/`triRefObserved`）；生产 `may_trigger` 使用 `evaluate_tri_arc`（编译路径）。文档口径建议仍见 §4。
- 错误消息逐字：解析 8 错 + T1-T7 + `未知因子:`；本轮新增 tie/键序单测与 fuzz 10k 覆盖通过。
- T2 21 步校验顺序 / signalGate 6 键 / 28 vs 29 消息 / validateLegs/validatePack/EPT：T2 564 fixtures + 35 spec 测试全绿。
- main pack v185：fixture 与当前 `PACK_DEFINITION`（22 buy/40 sell，modules v1/v2/v2/v2/v1）一致；10 买/40 卖、F24b 顺序、cooldown、`strategyResolved`（FP183/CF1/AF3/BPF3/PT333）通过。
- `getStrategy` missing `$jsUndefined` / status `null`、停用服务三键集（FA 490 / PreBuy 82 / GMGN 28，顺序/集合一致）、版本常量与 JS 导出一致、无 DB/网络/墙钟依赖：均保持通过。

## 4. 非阻断观察 / 文档与覆盖改进项

1. **开发证据报告已陈旧（非阻断，但 Gate 归档前须更新）**：`docs/rust-migration/gates/m1-t1-fuzz-benchmark.md` 仍停留在 `66db0fb2` 时的结论（HEAD `cf7195ea`、性能“0.33–0.48× 未达 2×”、ToPrimitive 数组/对象差异未修、数组/对象因子值移出随机值域）。当前 HEAD（含 `87e62291`）实测已全面 ≥2× 纯求值且 ToPrimitive 已修；建议 rust/integration-dev 按本报告独立数据更新该证据报告并归档，避免 Gate 材料口径矛盾。QA 结论不依赖该陈旧报告，而是基于本节独立复跑。
2. **fuzz 随机值域仍不含数组/对象因子值**：`fuzz.cjs:119-127` 注释仍称其为域外行为并排除；spec §3.4 本身也不含该值域，但实现现已支持（ToPrimitive）。QA 用 134 例扩展差分独立验证 0 diff；建议后续把数组/对象（及 Map/Set）因子值纳入随机 palette 作为退化回归防线。
3. **fuzz jsOnly 略保守**：`fuzz.cjs` 将 Map knownKeys / Map availableFactorIds 也归入 T3/T5 jsOnly（Map 有 `.has`，且 Rust `KnownKeys::Raw`/`AvailableFactorIds::Other` 已实现）；QA 独立验证这些类别 0 diff，属覆盖可加强项，不掩盖失败。
4. **`fuzz-regressions.json` 自动落盘未实现**：spec §3.4 提到失败样例自动落该文件；当前 10k 全部 0 diff，失败路径在 stdout/JSON 输出首差异/最短反例/复现命令。建议在后续失败路径补充文件落盘。
5. **文档口径**：`ledger.json` / recorder 注释中“公开 evaluateTri 以公开 API 为准、不要求复刻私有分叉”与实现/单测复刻私有分叉（严格按真实 JS）需 Lead 统一措辞；不影响生产路径（公开 API 正确）。
6. **`evaluateTriAst` e2e 口径 1.92×**：纯求值 2.80× 达标；若 Lead 要求 e2e 也 ≥2× 需进一步优化 CLI/JSON 外层，否则按任务卡纯求值口径记录即可。
7. **其余**：`JsVal::from_json_value` 仍从 `serde_json::Map` 迭代（在 feature 统一后有序）；M2/M5 接线建议用直接 `JsVal` 反序列化保序并补单测。

## 5. 复现命令（本轮独立执行）

```bash
export PATH="$HOME/.cargo/env:$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-strategy -- --nocapture
cargo test --manifest-path rust/Cargo.toml -p richer-cli

node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224 --only-valid
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224 --only-invalid
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 5000  --seed 987654321

node scripts/rust-parity/benchmark.cjs --module strategy.condition \
  --expressions 300 --frames 100 --iters 7 --warmup 2 --json
```

关键原始输出摘要（本轮）：
- `cargo test -p richer-strategy`：`82 passed; 0 failed`；fixtures 1578 / 1552 / 26 / 5 / 0 diff；564 / 564 / 0 skip / 0 diff；priority oracle 2 passed。
- fuzz：`PASS 10000/10000 cases, 75523/75523 ops 全部一致`（mixed）；`PASS 10000/10000 cases, 80000/80000 ops`（valid）；`PASS 10000/10000 cases, 70000/70000 ops`（invalid）；`PASS 5000/5000 cases, 37751/37751 ops`（seed2）。
- benchmark：`checksumOk=true`、`targetMet=true`；`evaluate 4.46× / evaluateTri 2.97× / evaluateAst 2.54× / evaluateTriAst 2.80×`（纯求值 median）。

## 6. 最终结论

**PASS**。B-1..B-6 全数闭合，QA 最小反例（64 腿 priority、619768206561690.2、`from_config(null)`、空聚合 `getStrategy([])`）与独立随机/差分测试均通过；无新回归，未发现偷工或硬编码规避实现。非阻断项（重点：`m1-t1-fuzz-benchmark.md` 需按当前 HEAD 实测更新）建议在 Gate 归档前处理，但不影响 T1/T2 技术验收结论。
