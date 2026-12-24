# M1-T1 差分 fuzz 与性能基准证据报告（QA B-5 / B-6）

- 交付人：rm-integration-dev
- 日期：2026-12-24
- 验证时 HEAD：`cf7195ea`（`fix(richer-strategy): M1-T1/T2 QA 4 项 blocking 修复`）+ 本次未提交集成层改动
- 语义基线：`093732b3`（`rust-migration-base-20261224`）
- 范围：仅 M1-T1 `ConditionEvaluator`（`strategy.condition`）；零 DB 零网络。
- 状态：**fuzz 通过（≥10,000 例，0 真实差异）；benchmark 完成且 checksum 两侧一致，但性能目标 ≥2× 未达成（Rust 当前比 JS 慢，详见 §4，需 Lead/rust-dev 知悉）**

## 1. 交付物

| 文件 | 作用 |
|---|---|
| `rust/crates/richer-cli/src/condition.rs` | `parity condition`（stdin JSON 数组/JSONL → stdout JSONL，调用公开 `ConditionEvaluator` API）与 `parity condition-bench`（预热+编译缓存后进程内计时） |
| `rust/crates/richer-cli/src/main.rs` | 子命令接线：`richer parity condition` / `richer parity condition-bench`（另提供顶层别名 `condition` / `condition-bench`） |
| `rust/crates/richer-cli/Cargo.toml` | 增加 `richer-strategy = { path = "../richer-strategy" }` 依赖 |
| `scripts/rust-parity/condition-parity-cli.cjs` | JS 侧 Rust CLI 驱动：定位/增量构建 release 二进制、批量 `parity condition`、`parity condition-bench` |
| `scripts/rust-parity/fuzz.cjs` | 差分 fuzz 驱动（JS 真实 `ConditionEvaluator` oracle ↔ Rust CLI），生成器复用/扩展 `record-strategy-fixtures.cjs` 语料与编码 |
| `scripts/rust-parity/benchmark.cjs` | 同语料/同因子帧 JS ↔ Rust 基准（纯求值 median ns/op、吞吐、加速比、checksum 对锁、CLI e2e 参考） |
| `docs/rust-migration/gates/m1-t1-fuzz-benchmark.md` | 本报告 |

未改动：`richer-strategy` / `richer-core` 实现、`docs/rust-migration/specs/`、`rust/fixtures/`、`docs/rust-migration/divergence.json`；未 commit。

## 2. Rust CLI 契约（`richer parity condition`）

- stdin：JSON 数组（用例数组）或 JSONL（每行一个用例），两者都支持；stdout：逐条 JSONL `{"id":..., "result":...}`（harness 级错误为 `{"id":..., "error":...}`，进程退出码 1；输入非法/用法错误退出码 2）。
- 每用例：`{"id","op","input":{...}}`，同时兼容平铺 `{id,op,condition,conditionKind,factorResults|factors,knownKeys?,availableFactorIds?}`。
- 支持 op：`parseCondition` / `evaluate` / `evaluateNode` / `evaluateTri` / `evaluateTriRef` / `validateCondition` / `collectFactorKeys` / `extractBuyRangeFromCondition` / `walkBuyRange` / `evaluateWithScore` / `cacheSemantics` / `clearCache`（与既有 fixture harness `run_edge_case` 输出形状一致；`evaluateTri` 只输出 `{tri}`，递归结果由 `evaluateTriRef` 单独回放）。
- 编码：全部复用 `richer-strategy` 公开 API——`JsValue::{from,to}_fixture_json`、`FactorResults::from_fixture_json`、`KnownKeysOwned::from_fixture_json`、`AvailableFactorIdsOwned::from_fixture_json`、`ConditionError::to_fixture_json`、`AgeRange::to_json_value`；`evaluateWithScore` 的 f64 经 `JsValue::Number(score).to_fixture_json()` 输出以保留 `-0`/非有限编码一致性。
- **API 充分性说明**：`richer-strategy` 的公开 API 足够实现全部 op（未向 crate 内添加任何语义实现）；缺失的仅是既有 fixture 测试文件里的「op 分派壳子」（`run_edge_case` 为 test 内部函数，未公开）。本 CLI 内只放了同形通用分派与输入/输出胶水，不包含比较/解析/三值语义实现。
- 构建/测试：

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-cli     # 6 tests passed / 0 failed
cargo build --release --manifest-path rust/Cargo.toml -p richer-cli
```

- 交叉验证：用新 CLI 回放既有 `edge-syntax-eval.json`（953 op 用例）与 `fuzz-corpus.json`（500 例 × 8 op = 4000）全部与已录 expect **0 diff**（含 `evaluateTriRef` 递归结果），确认 CLI 分派壳与既有 fixture harness 等价。

## 3. 差分 fuzz（B-5）

### 3.1 命令与结果

```bash
# 主验收：混合合法/非法 10,000 例（固定 seed）
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224
# 结果：PASS 10000/10000 cases, 75523/75523 ops 全部一致（exit 0）
```

实测摘要（seed `20261224`，mode `mixed`，10,000 例）：

| 指标 | 数值 |
|---|---|
| 用例数 | 10,000（valid 5,572 / invalid 4,428；其中含真实条件 78、手构特殊用例 45、随机 9,712） |
| op 记录总数 | 75,554 |
| Rust 实际比较 op | 75,523（**0 diff**） |
| jsOnly 跳过 op | 31（按 spec 规则仅跑 JS oracle 记录，跳过 Rust 比较并计数：T3 非 Set truthy knownKeys ×10、T5 非 Set availableFactorIds ×5、OPEN-7 Object 原型链 ×16） |
| `evaluateTri` vs `_evaluateNodeTri` JS 递归双算 | 3,574 次断言（`Object.is`，knownKeys truthy），0 mismatch |
| Rust CLI 批量回放 wall | ~815 ms（75,554 例一次性批喂） |
| 总耗时（含 JS oracle） | ~1.8 s |

补充运行（同脚本/同 seed）：

| 命令 | 结果 |
|---|---|
| `--cases 10000 --seed 20261224 --only-valid` | **PASS** 10,000/10,000 cases，80,000/80,000 ops 一致（exit 0） |
| `--cases 10000 --seed 20261224 --only-invalid` | **PASS** 10,000/10,000 cases，70,000/70,000 ops 一致（exit 0） |
| `--cases 5000 --seed 987654321`（mixed，第二 seed） | **PASS** 5,000/5,000 cases，37,751/37,751 ops 一致（exit 0） |
| `--module bad.module` / 缺 `--module` | exit 2（不支持/缺参数） |
| `--help` | exit 0 |
| 假 CLI 强制差异（`RICHER_CLI_BIN=/tmp/fake-richer.cjs`） | exit 1，JSON 输出含 `firstDiff` / `minimalCounterexample` / `reproCommand` |

### 3.2 生成器覆盖

- 合法表达式：复用 `record-strategy-fixtures.cjs` 的语法生成器思路并扩展——随机原子（比较 / IS NULL / IS NOT NULL 大小写混写）、括号、AND/OR 大小写/空白（空格/tab/换行/NBSP）、左结合链、平铺长链（≤12 项，节点总数 ≤ OPEN-11 的 256）、深括号 16 层、`>`/`>=`/`<`/`<=`/`==`/`=`/`!=`、负/小数/指数（`1e-3`、`1e+3`、`1e`、`1e+`、`1e-`、`1.`、`.5`、`-0`、`0x10`、`1_0`、`12abc`、`1e400`、`1e-400`、大数 `619768206561690.2` / `1e21`）、字符串字面量（空串/空格/换行/pointType 名）。
- 真实引用键：`docs/rust-migration/pointtype-arm-matrix.json` 的 490 个因子键 + 合成键；每例 0..8 个随机键并叠加被引用键（80% 给值），值域按 spec §3.4：`null`、缺键、显式 `undefined`、`NaN`、`±Infinity`、`-0`、0/1/-1/小数/大数、布尔、字符串（含 pointType 名）；因子表 15% 为 `$jsMap` 形态、其余 Object 形态。
- 真实条件语料：当前基线 78 条去重 condition（pointTypes / premise.confirmCondition / sellPointTypes / marketMaker buy·notBuy / 主包 62 腿）纳入 `mixed` 与 `--only-valid`。
- 非法表达式：70+ 非法模板（缺操作数/运算符/右操作数/引号/括号、尾部垃圾、`!`/`++`/`===`/`!==`/`<>`/`=>`/`=<`、双引号、`1..2`、`IS NULLL`、全角/阿拉伯数字、悬空 AND/OR 等）+ 合法表达式随机变异 + 随机 token 垃圾（候选必须实测 parse 抛错）。
- 手构/特殊值：手构 AST（缺失字段、非字符串 operator、`rightString` 缺失/true/1、大数 operand、嵌套/未知 type）、`factors` 为 null/undefined/数字/字符串/布尔/数组（含 `length` 属性）/Map、condition 为 raw 特殊值（null/undefined/数字/布尔/NaN/±Infinity/数组/对象/Map/Set）、knownKeys 为 null/undefined/空 Set/子集/原始值（T3）、availableFactorIds 为缺省/undefined/null（T4）/Set/非 Set（T5）、Object 原型链键（OPEN-7 jsOnly）与 Map 对照（必须通过）。
- 每例比对 op：`parseCondition`、`validateCondition`、`collectFactorKeys`、`extractBuyRangeFromCondition`、`evaluate`、`evaluateTri`、`evaluateTriRef`、`evaluateWithScore`（仅合法字符串）；以及 `evaluateTri` ↔ JS `_evaluateNodeTri` 递归双算（truthy knownKeys 断言 `Object.is`，falsy knownKeys 的已录分叉不做断言，改由 `evaluateTriRef` 对拍 JS 递归结果与 Rust 递归实现）。
- 比较契约：直接复用 `scripts/rust-parity/compare.cjs`（非浮点/布尔/字符串/数组顺序/结构/`$js*` 编码逐位；浮点 abs/rel ≤1e-9；缺失≠null）。

### 3.3 域外发现（如实上报，不计入本次 10k 通过口径）

在首次探索性运行中，生成器把**数组/对象作为因子值**（`[]`、`[1,2]`、`{}`）也纳入了随机值域，发现 5 例 / 9 个 op 的 JS↔Rust 差异，根因均为关系比较 `< > <= >=` 的 JS `ToPrimitive` 字符串化语义未在 Rust `compare_values` 复刻，例如：

- `CE-FUZZ:09424`：`idleSecSinceLastSubstantialTick < b`，factors `{idleSecSinceLastSubstantialTick: [], b: [1,2]}` → JS `'' < '1,2'` = `true`，Rust `false`（`evaluate` / `evaluateTri` / `evaluateTriRef` / `evaluateWithScore` 均受影响）。
- `CE-FUZZ:00448`、`01482`、`02185`、`09994`：同类数组/对象因子值参与比较（含 `evaluateWithScore` 叶子命中数差异）。
- 最小直接复现：

```bash
printf '%s\n' '{"id":"x","op":"evaluate","input":{"condition":"a < b","factors":{"a":[],"b":[1,2]}}}' \
  | rust/target/release/richer parity condition
# Rust: {"id":"x","result":{"value":false}}；JS 真实 ConditionEvaluator.evaluate('a < b', {a:[], b:[1,2]}) === true
```

spec §3.4 的值域**不含数组/对象因子值**，且生产 `FA` 因子恒为数值/字符串/布尔/null/undefined，因此已将数组/对象移出随机因子值域（仍保留为手构特殊用例中的 raw/AST 字段与 `factors` 非对象容器用例）；上列差异作为域外观察上报 Lead，未登记 `divergence.json`（本次未改该文件权限范围）。若 Lead 要求“对所有 JS 值类型严格逐位”，需由 rust-dev 在 `compare_values`/操作数取值层补 JS `ToPrimitive`/数组·对象 `js_to_string` 语义并重跑 fuzz。

另：spec §3.4 提到失败样例自动落 `rust/fixtures/strategy/conditions/fuzz-regressions.json`；本次任务写入范围限定为脚本 + richer-cli + 本报告，且 10k 验收 0 diff，故未写该 fixture 文件；失败路径在 stdout/JSON 中输出首个差异、最短 input 反例与可复现 seed/命令（已用假 CLI 验证 exit 1 行为）。

## 4. 性能基准（B-6）

### 4.1 命令与环境

```bash
node scripts/rust-parity/benchmark.cjs --module strategy.condition \
  --expressions 300 --frames 100 --iters 7 --warmup 2 --seed 20261224 --json
```

- 机器：Apple M3（8 核）/ macOS Darwin 24.1.0 arm64 / 8 GB RAM
- Node：v23.4.0（V8 12.9.202.28-node.11）
- Rust：rustc 1.100.1 (20ddd0171 2026-11-25)，`richer-cli` **release** 二进制
- 语料：300 条合法表达式（78 条真实条件 + 222 条随机合法表达式）× 100 个固定因子帧 = 30,000 op/轮；预热 2 轮 + 计时 7 轮；两侧 checksum（FNV-1a 32-bit）逐 mode 一致（`0xb5399662`）。
- 计时口径：JS 为同进程 `process.hrtime.bigint()`；Rust 纯求值为 CLI 进程内 `Instant::now()`（不含进程启动/JSON I/O）。`CLI wall` 为该批全部 4 个 mode（含 warmup+计时）整进程 wall；`e2e ns/op` 为 CLI wall 摊销到该进程全部求值次数（含启动/JSON/warmup）的参考值。

### 4.2 结果（300 表达式 × 100 帧）

| mode | JS median ns/op | Rust 纯求值 median ns/op | 纯求值加速比（JS/Rust） | Rust 纯吞吐 (ops/s) | Rust CLI wall (ms) | e2e ns/op（含 IO/启动，摊销） | e2e 加速比 | checksum 一致 | ≥2× |
|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `evaluate`（字符串，parse 缓存命中） | 203.2 | 573.4 | **0.35×** | 1,743,844 | 457.7 | 423.8 | 0.48× | true | 否 |
| `evaluateTri`（字符串，parse+tri 编译缓存命中） | 142.9 | 319.0 | **0.45×** | 3,134,701 | 457.7 | 423.8 | 0.34× | true | 否 |
| `evaluateAst`（AST，编译缓存命中） | 167.8 | 504.0 | **0.33×** | 1,984,258 | 457.7 | 423.8 | 0.40× | true | 否 |
| `evaluateTriAst`（AST，tri 编译缓存命中） | 119.8 | 248.0 | **0.48×** | 4,032,484 | 457.7 | 423.8 | 0.28× | true | 否 |

（重复运行间 median 波动约 ±5%，结论不变。）

真实条件子集单独运行（78 条真实条件 × 100 帧，seed/参数同上）：

```bash
node scripts/rust-parity/benchmark.cjs --module strategy.condition \
  --expressions 78 --frames 100 --iters 7 --warmup 2 --seed 20261224
```

| mode | JS median ns/op | Rust pure median ns/op | 纯加速比 | Rust 纯吞吐 (ops/s) | e2e ns/op | ≥2× |
|---|---:|---:|---:|---:|---:|---|
| `evaluate` | 231.5 | 690.0 | 0.34× | 1,449,286 | 529.1 | 否 |
| `evaluateTri` | 185.3 | 432.3 | 0.43× | 2,313,025 | 529.1 | 否 |
| `evaluateAst` | 208.9 | 558.8 | 0.37× | 1,789,401 | 529.1 | 否 |
| `evaluateTriAst` | 139.9 | 314.4 | 0.44× | 3,180,860 | 529.1 | 否 |

### 4.3 结论与后续建议

- **任务卡「性能基准：条件求值不低于 JS（目标 ≥2×）」未达成**：当前 Rust release 实现在纯求值上比 JS 慢约 **2.1×–3.0×**（加速比 0.33×–0.48×）；e2e（含 CLI 进程启动/JSON I/O）更慢。checksum 两侧逐 mode 一致，说明基准跑的是同一批语义求值，差异不是口径/语料错位导致。
- 本次任务按范围**未修改** `richer-strategy` / `richer-core` 实现；从代码路径观察，Rust 侧每 op 开销主要来自：
  1. `evaluate_tri_str`/`parse_condition` 每 op 两次 `Mutex` 锁 + `String` 哈希查表 + `Arc` 克隆；
  2. `evaluate_node` / `evaluate_tri` / `CompiledNode::eval` 每次求值分配 `Vec` 任务栈/值栈，而 JS V8 编译闭包零分配；
  3. `CompiledOperand::eval` 每次克隆 `JsValue` 操作数键，`FactorResults::Object` 使用 `BTreeMap<String, JsValue>` 字符串查找，对比 V8 对象内联缓存/Map 字符串表；
  4. 字符串路径每 op 还伴随 `js_trim` 与缓存哈希。
- 建议 rust-dev 后续在不改语义前提下优化（然后重跑本 benchmark 归档）：缓存查询改用整数/摘要键或预解析 AST 句柄、复用线程本地任务栈或小栈数组、操作数键预内部化、因子表改 `HashMap`/有序小数组并减少 `JsValue` clone；优化后需保持 fuzz 10k 与既有 fixtures 0 diff。
- 若 Lead 认为 ≥2× 目标应基于「含 JSON/进程的端到端」或「纯求值」，本报告已分别给出两列；两种口径下当前均未达 2×，如实留档。

## 5. 复现命令汇总

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-cli
cargo build --release --manifest-path rust/Cargo.toml -p richer-cli

# fuzz 主验收
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224 --only-valid
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224 --only-invalid
node scripts/rust-parity/fuzz.cjs --module strategy.condition --cases 10000 --seed 20261224 --json

# benchmark
node scripts/rust-parity/benchmark.cjs --module strategy.condition --expressions 300 --frames 100 --iters 7 --warmup 2 --seed 20261224
node scripts/rust-parity/benchmark.cjs --module strategy.condition --expressions 300 --frames 100 --iters 7 --warmup 2 --seed 20261224 --json
```
