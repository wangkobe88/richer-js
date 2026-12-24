# richer-strategy · ConditionEvaluator 语义规格（M1-T1）

> 状态：spec 完稿（已按 QA 预审报告 `docs/rust-migration/gates/qa-m1-spec-review-T1-T3.md` 修订：补 `_walkBuyRange`、5 种 AST type、`premise.confirmCondition` 语料、对拍编码协议、16 条 Lead 裁定），待 rust-dev 实现
> 语义基线：`093732b3`（JS 冻结 tag `rust-migration-base-20261224`）
> JS 源：`src/strategies/ConditionEvaluator.js`（773 行，单文件，无外部依赖）
> 目标 crate：`richer-strategy`
> 台账条目：`docs/rust-migration/ledger.json` → `modules[id="strategy.condition-evaluator"]`
> 任务卡：`docs/rust-migration/tasks/M1-T1-condition-evaluator.md`

本文件是**可执行语义规格**：一切行为以 JS 代码逐行核对为准，不以注释或记忆代替。Rust 实现必须与 JS 逐位对拍（布尔/字符串/结构逐位一致，浮点 ≤ 1e-9；见 `docs/rust-migration/README.md` 对拍契约）。**本 spec 不修改任何策略语义**；JS 自身的遗留/歧义集中列在第 5 节 `OPEN-QUESTION`。

---

## 0. 范围

### 0.1 导出 API（constructor + 18 个方法，共 19 项，必须全部迁移）

导出形态：`module.exports = { ConditionEvaluator }`（具名导出；`require('.../ConditionEvaluator.js')` 返回 `{ ConditionEvaluator }` 对象，取 `ConditionEvaluator` 类）。实测方法清单（`Object.getOwnPropertyNames(ConditionEvaluator)` / `.prototype`）：
- 静态方法 3 个：`collectFactorKeys`、`extractBuyRangeFromCondition`、`_walkBuyRange`（另含 JS 内建 `length`/`name`/`prototype`）。
- 实例方法 15 个 + `constructor`：`parseCondition`、`_parseCondition`、`validateCondition`、`evaluate`、`evaluateTri`、`_compileTriOperand`、`_compileTriNode`、`_evaluateNodeTri`、`_getOperandTri`、`_evaluateNode`、`_evaluateComparison`、`_getOperandValue`、`evaluateWithScore`、`_extractLeafConditions`、`clearCache`。

| # | 方法 | 静态/实例 | 输入 | 输出 / 抛错 | 消费者 |
|---|---|---|---|---|---|
| 1 | `constructor()` | 实例 | — | 初始化 `_cache`(Map) / `_triCompiled`(WeakMap) | 所有调用方 |
| 2 | `parseCondition(condition)` | 实例 | 字符串 | AST；非字符串/空串/语法错 throw Error | StrategyEngine、router、preBuy、gmgn、entry-premise 等 |
| 3 | `collectFactorKeys(condition)` | 静态 | 字符串或 AST | `Set<string>`；字符串语法错 throw | BacktestEngine 触发因子子集（`_buyTriggerKeys`）、单测 |
| 4 | `extractBuyRangeFromCondition(condition)` | 静态 | 字符串或 AST（或任意值） | `{minAgeMinutes?,maxAgeMinutes?}` 或 `null`（失败 fail-open） | BacktestEngine / TradingEngine preFilter 注入、分析工具 |
| 5 | `_walkBuyRange(node)` | 静态（私有，外部未直接调用） | AST 节点（或任意值） | `{minAgeMinutes?,maxAgeMinutes?} \| null` | `extractBuyRangeFromCondition`（核心递归遍历；`_test_fa_prefilter`/`_test_token_age_sec` 间接覆盖） |
| 6 | `_parseCondition(input)` | 实例（私有，外部未用） | 已 trim 字符串 | AST；语法错 throw | `parseCondition` |
| 7 | `validateCondition(ast, availableFactorIds = new Set())` | 实例 | AST + Set | `{valid:boolean, errors:string[]}`；显式传 `null` 会 TypeError（非 Set 对象见 §1.5.1） | StrategyEngine.loadStrategies、StrategyLibraryService.validateLegs、pointType/sellPointType 启动防线 |
| 8 | `evaluate(condition, factorResults)` | 实例 | 字符串或 AST + Map/Object | `boolean`；字符串语法错 throw | StrategyEngine.evaluate/evaluateCondition、point-type-router、sell-point-type-router、PreBuyCheckService、entry-premise、gmgn、PositionAnalysisService、AbstractTradingEngine |
| 9 | `evaluateTri(condition, factorResults, knownKeys)` | 实例 | 字符串或 AST + Map/Object + Set/null | `true / false / null`（UNKNOWN）；字符串语法错 throw | StrategyEngine.mayTrigger（低成本三值预筛）、单测 |
| 10 | `_compileTriOperand(operand)` | 实例（私有，外部未用） | 操作数字符串 | 闭包 `(f,k) => value \| UNKNOWN` | `_compileTriNode` |
| 11 | `_compileTriNode(node)` | 实例（私有，外部未用） | AST 节点 | 闭包 `(f,k) => true \| false \| null` | `evaluateTri` |
| 12 | `_evaluateNodeTri(node, factorResults, knownKeys)` | 实例（私有） | AST 节点 + Map/Object + Set/null | `true \| false \| null` | **单测** `_test_fa_backtest_speedups` E1 以它为编译版 oracle；Rust 必须保留等价校验入口 |
| 13 | `_getOperandTri(operand, factorResults, knownKeys)` | 实例（私有，外部未用） | 操作数字符串 | `{known:boolean, value}` | `_evaluateNodeTri` |
| 14 | `_evaluateNode(node, factorResults)` | 实例（私有） | AST 节点 + Map/Object | `boolean` | **外部直接调用**：`PreBuyCheckService._evaluateKnownFalseTerm`（line 892）、`_test_anchor_tick_chain_order.cjs`（line 226） |
| 15 | `_evaluateComparison(node, factorResults)` | 实例（私有，外部未用） | COMPARISON 节点 | `boolean`（可能 TypeError） | `_evaluateNode`、`evaluateWithScore` |
| 16 | `_getOperandValue(operand, factorResults)` | 实例（私有，外部未用） | 操作数字符串 | 数值 / 因子值 / `undefined`（可能 TypeError） | `_evaluateNode`、`_evaluateComparison` |
| 17 | `evaluateWithScore(condition, factorResults)` | 实例 | 仅字符串（非字符串一律 throw）+ Map/Object/null | `number`（0~100）；仅 `parseCondition` 错会 throw（叶子异常吞掉） | 当前 `src/` 无调用方（仅 API 完整性/历史） |
| 18 | `_extractLeafConditions(node)` | 实例（私有，外部未用） | AST | `Array<COMPARISON>`（**排除 IS NULL / IS NOT NULL**） | `evaluateWithScore` |
| 19 | `clearCache()` | 实例 | — | 清空 `_cache`（**不清 `_triCompiled`**） | 无生产调用方，需保留 API |

> 注：表中 19 项（constructor + 18 methods；静态 3 + 实例 15 + constructor）。Rust 中私有辅助函数可组织为模块内函数，但 **`_evaluateNode(node, factors)` 必须对其它 crate 可见**（PreBuyCheckService 直接调用），且 `evaluateTri` 的编译路径与递归 oracle 必须逐例等价。

### 0.2 矩阵 / 测试映射

- `docs/rust-migration/pointtype-arm-matrix.json`（由 `scripts/rust-parity/extract-matrix.cjs` 生成）
  - `pointTypes`：29 条（active 11 / inactive 18）；**28 条非空 `condition` 字符串均须进入本模块对拍语料**（`normal.condition=null`；inactive 不得裁剪，见 §3.3）。
  - `sellPointTypes`：7 条（全部 active）；`condition` 字段在矩阵中不存全文，由 `sell-point-type-router.js` 的 `type.condition()` 生成（`normal` 为 `null`），语料从该函数取文本（见 §3.3）。
  - `factorKeys.keys`：490 个 FA 因子键，作为 `validateCondition` 的 `availableFactorIds` 真源（实测：28 个 pointType condition + 6 个 sellPointType 条件文本 + 1 条 premise.confirmCondition + `marketMakerBuyTypeCondition()`/`notMarketMakerBuyTypeCondition()` + 主包 62 条腿 condition 对该 490 键全部 `valid:true`）。
  - **矩阵缺口（must know）**：`pointTypes[]` 字段仅 `id/active/label/condition/policy`，**不含 `premise`**；`sellPointTypes[]` 不含 `condition` 全文；也不含 `marketMakerBuyTypeCondition()` / `notMarketMakerBuyTypeCondition()`。因此 **fixture 生成器不得只读矩阵**：必须 `require()` 源码（或扩展 `extract-matrix.cjs` 增加 `premise.confirmCondition`、`sellPointTypes[].condition`、`marketMaker` 段后再重生成矩阵）。本次 spec 已在此列出 7 个 premise 类型与去重文本（§3.3-4），可重跑提取命令见 §3.3。
  - `gateArms.codes`（119 个）：**不是 ConditionEvaluator 的表达式字符串**，而是 `factor-pre-buy-check.js` / responders 中的 JS 谓词函数（实测 `factor-pre-buy-check.js` 不 require ConditionEvaluator）。**Lead 裁定（OPEN-15）**：119 臂谓词不走 ConditionEvaluator、**不纳入 T1 fixture**，归 `richer-analysis`（M3）逐臂覆盖；`gateArms.policyMissingFromGateArms` 8 个名字（`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster`）在 M3 台账登记责任人。T1 只覆盖所有条件表达式字符串（pointType/sellPointType/premise/pack/附属/随机 fuzz）。
  - `versions`：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3（仅作基线标识，不影响求值语义）。
- `docs/rust-migration/test-matrix.json` 相关条目（均 `pending-triage`）。**测试锚核对（2026-12-24 基线 `093732b3` 实测，零 DB 零网络）**：

| 测试 | 对应本模块章节 | 基线实测状态 |
|---|---|---|
| `test/_test_fa_prefilter.cjs`（A/C） | `extractBuyRangeFromCondition` / `_walkBuyRange` 全矩阵 + 负 age 事故反证 + FA 消费边界 | 全绿（40 断言） |
| `test/_test_backtest_trigger_factor_subset.cjs`（A/D） | `collectFactorKeys`、`evaluateTri` 三值真值表、`StrategyEngine.mayTrigger` | 全绿（18 通过 / 0 失败） |
| `test/_test_fa_backtest_speedups.cjs`（E） | `evaluateTri` 编译闭包 ≡ `_evaluateNodeTri` 800 随机帧 | 全绿（7 通过 / 0 失败） |
| `test/_test_prebuy_known_factor_short_circuit.cjs` | `evaluate` 语义（null/字符串/IS NULL/语法错）、`_evaluateNode` 直接调用 | 全绿（59 通过 / 0 失败） |
| `test/_test_token_age_sec.cjs`（C/D） | `evaluate` 真值表、`tokenAgeSec` 提取（秒→分钟）、AST 输入链路 | 全绿（43 通过 / 0 失败） |
| `test/_test_live_prefilter_parity.cjs` | 提取区间 → FA preFilter 跳过=恒假补集、负 age | 全绿（24 通过 / 0 失败） |
| `test/_test_precheck_diagnose_condition.cjs` | 解析器只认字面量 `AND`/`OR`；诊断路径把 `&&`/`||` 还原（外部消费约定） | 全绿（13 通过 / 0 失败） |
| `test/_test_corrective_reentry.cjs`（F/G） | `validateCondition`、回补腿 range `{minAgeMinutes:0.25}` | **非全绿 oracle：基线已有 4 条失败（D2 / E2 / E3 / F1，属基线测试漂移，非本 spec 引入）**；整文件输出「30 通过，4 失败」。不得把它当全绿回归锚；只能引用其条件文本事实，且抽取 `{minAgeMinutes:0.25}` 前须以当前 HEAD 的 JS `extractBuyRangeFromCondition` 重录（QA 已证当前仍为 0.25） |
| `test/_test_launch_bundle_factors.cjs`（Q/R/U/Y/Z） | 字符串字面量、`>=`/`<=` 边界、null/缺键 fail-closed | 全绿（141 通过 / 0 失败） |
| `test/_test_high_hold_rise_leg_condition.cjs`（B1） | 严格数值比较；字符串/NaN/null/缺键全拒 | 全绿（6 通过 / 0 失败） |
| `test/_test_quiet_hold_low_turnover_type.cjs` | PT330 条件/提取等 | 全绿（17 通过 / 0 失败） |
| `test/_test_sellpoint_cur_block_factors.cjs` | 严格相等 `false == 0` 等 | 全绿（23 通过 / 0 失败） |
| `test/_test_sellside_s2_legs.cjs` | 卖腿条件与签名 | 全绿（41 通过 / 0 失败） |
| `test/_test_epr_absorption.cjs`（及 `_arms`/`_combo` 变体） | 条件文本/提取 | 全绿：`_test_epr_absorption` 28 通过 / 0 失败、`_test_epr_absorption_arms` 25 通过 / 0 失败、`_test_epr_absorption_combo` 19 通过 / 0 失败 |
| 其余 30+ 个引用 `ConditionEvaluator` 的单测 | 多数只用 `validateCondition(parseCondition(...), keys)` 或简单 `evaluate` 真值表，见 §3.3 语料要求 | 单测本身不是 fixture 期望源；期望一律由 JS oracle 录制 |

### 0.3 明确不在本模块范围

- `PreBuyCheckService._parseCondition` / `_diagnoseCondition` / `_stringifyTerm` / `_evaluateKnownFalseTerm` 的拆项与展示逻辑（只消费本模块 AST 与 `_evaluateNode`，其契约见 §4.2）。
- 前端镜像解析器 `src/web/static/js/experiment_signals.js`（约 line 7086-7230，用于信号页条件树展示；不是本 JS 源文件，是否随 M6 迁移另议，见 OPEN-QUESTION-16）。
- FA 的 `setPreFilter` / `buildFactorMap` 内部实现（`richer-fa`），但本 spec 给出其对本模块输出的消费契约（§2.6.3）。
- 策略包/注册表数据校验规则（`StrategyLibraryService`、`point-type-router.assertPointTypesValid` 等），清单见 §4.2。

---

## 1. 完整语法与词法

### 1.1 输入契约与解析缓存

- `parseCondition(condition)`：
  1. `if (!condition || typeof condition !== 'string') throw new Error('条件表达式必须是字符串')`。
     - 触发值：`''`、`0`、`false`、`null`、`undefined`、`NaN`、任意非字符串（含 `new String('...')` 对象）。
     - **空白串 `'   '` 不在此处拒绝**（truthy 字符串），会进入解析器并抛 `'期望操作数'`。
  2. `const trimmed = condition.trim()`（JS `String.prototype.trim`，剥离 JS 空白含 `\u00a0` 等）。
  3. 缓存查找：`_cache`（实例级 `Map<string, AST>`），键 = `trimmed`。命中直接返回**同一 AST 对象引用**。
  4. 否：`_parseCondition(trimmed)` → 成功写入缓存并返回；抛错时**不写缓存**。
- 缓存无容量上限、无 TTL；`clearCache()` 仅 `this._cache.clear()`。
- 空格差异 `' a > 1 '` 与 `'a > 1'` 命中同一缓存项；字符串内部的空白只在词法 skip 处生效。
- 解析是递归下降 + 手写词法（不预分词）。**解析器不在结尾检查 EOF**（见 §1.4 / OPEN-QUESTION-1）。

### 1.2 词法规则（精确到字符类）

| Token | 规则（JS 实现） | 说明 |
|---|---|---|
| 空白 | 循环跳过 `/\s/.test(ch)` 的字符 | 空格、`\t`、`\n`、`\r`、`\v`、`\f`、`\u00a0` 等 JS `\s`；仅在 `skipWhitespace()` 调用点跳过 |
| 左操作数 | 连续字符 `[\w.]`（`[A-Za-z0-9_.]`） | 允许数字开头、下划线、点（如 `a.b.c`）；**不允许 `-`、`+`、`$`、非 ASCII** |
| 逻辑关键字 `OR` | 任意位置 `substr(pos,2).toUpperCase() === 'OR'` | 大小写不敏感（`or`/`Or`）；**无词边界**（`a > 1 ORb == 2` 解析为 `a > 1 OR b == 2`） |
| 逻辑关键字 `AND` | `substr(pos,3).toUpperCase() === 'AND'` | 大小写不敏感；**无词边界**（`a > 1 ANDb == 2` → `a > 1 AND b == 2`） |
| 空值语法 | `IS NOT NULL` / `IS NULL`，逐段大小写不敏感、段间跳过空白 | **无词边界**：`x ISNULL`、`x IS NOTNULL` 都被接受；`x is not null` 合法；`x ISNOT NULL` → 抛 `'IS 后期望 NULL'`；`x IS NOT X` → `'IS NOT 后期望 NULL'` |
| 比较运算符（两字符） | `>=`、`<=`、`==`、`!=`（区分大小写不适用，纯符号） | 先尝试两字符；`=` 是 `==` 的别名 |
| 比较运算符（单字符） | `>`、`<`、`=` | 无 `!`、无 `<>`、无 `===`、无 `!==`（`a ! 1` → `'期望比较运算符'`；`a !== 1`/`a === 1`/`a<>1` → `'期望右操作数'`） |
| 字符串字面量 | 仅单引号 `'...'`，位于运算符+可选空白之后 | 取 `input.indexOf("'", pos+1)` 作右引号；**无转义**（`'a\'b'` 在反斜杠后的第一个 `'` 闭合）；不支持双引号（`a == "x"` → `'期望右操作数'`）；允许空串 `''` |
| 右操作数 | 连续字符 `[-\w.]`（`[A-Za-z0-9_.-]`） | 允许 `-` 出现在任意位置（`-0.5`、`1e-3`、`.5`、`1.`）；**不允许 `+`**（`a > +2` → `'期望右操作数'`；`a > 1e+3` 只吃到 `1e`，尾部 `+3` 被丢） |
| 括号 | `(` / `)` | 仅在 primary 位置识别 `(` |

补充词法事实（均已用 JS 实测）：

- `a>1` 无空格可解析；`a\t>\t1`、`a\u00a0>\u00a01`、`a > 1\nAND b > 2`、多行 CRLF 均可解析。
- 左操作数不允许负号：`-1 < a` → `'期望操作数'`。
- 右操作数允许科学计数法仅限 `1e3` / `1e-3`（`+` 被字符类排除）；`1E-3` 保留原串进 AST（`right: "1E-3"`）。
- 左操作数允许点号：`a.b.c >= 2` 解析为左 `"a.b.c"`（FA 真实键无点，但解析器不拒绝；未知因子校验负责拦）。
- 单引号内容原样保存（去引号，不 trim，不转义）；字符串字面量不参与 `parseFloat`。
- 空字符串条件 `''` 在 `parseCondition` 入口拒绝；空白串在 `parseComparison` 因左操作为空抛 `'期望操作数'`。

### 1.3 文法与优先级

递归下降函数：`parseOr → parseAnd → parsePrimary → parseComparison`。

```
input      := parseOr  // 不检查 EOF，尾部残留被忽略
parseOr    := parseAnd ( 'OR' parseAnd )*          // 左结合；OR 大小写不敏感、无词边界
parseAnd   := parsePrimary ( 'AND' parsePrimary )* // 左结合；AND 大小写不敏感、无词边界
parsePrimary := '(' parseOr ')'                    // 缺 ')' → '括号不匹配'
             | parseComparison
parseComparison := ident IS_NOT? NULL
                 | ident op ( "'" string "'" | rightToken )
ident      := [A-Za-z0-9_.]+
op         := '>=' | '<=' | '==' | '!=' | '>' | '<' | '='
rightToken := [A-Za-z0-9_.-]+
```

- 优先级：`AND` 高于 `OR`；括号分组；同级左结合。
  - 例：`a > 1 OR b > 1 AND c > 1` → `OR(a>1, AND(b>1, c>1))`。
  - 例：`(a > 1 OR b > 2) AND c > 3` → `AND(OR(a>1,b>2), c>3)`。
  - 例：`(a > 1) AND (b > 2) OR c > 3` → `OR(AND(a>1,b>2), c>3)`。
- `parseComparison` 顺序（错误优先级由此决定）：
  1. `skipWhitespace()`；扫描左操作数；为空 → **`'期望操作数'`**。
  2. `skipWhitespace()`；若接下来 6 字符大小写不敏感为 `IS NOT` → 消费 6，skip，要求接下来 4 字符 `NULL`，否 → `'IS NOT 后期望 NULL'`；若接下来 2 字符为 `IS` → 消费 2，skip，要求 `NULL`，否 → `'IS 后期望 NULL'`。
  3. 解析运算符（先两字符，再单字符）；无 → **`'期望比较运算符'`**。
  4. `skipWhitespace()`；若当前位置是 `'` 走字符串字面量（无右引号 → `'字符串字面量未闭合（缺右单引号）'`）；否则扫描右操作数，为空 → **`'期望右操作数'`**。
- **EOF 不检查**：`_parseCondition` 直接 `return parseOr();`，尾部未被消费的字符静默丢弃。
  - `a > 1 garbage` → AST 仅 `a > 1`。
  - `a > 1)` → AST 仅 `a > 1`（不报括号不匹配）。
  - `(a > 1) junk` → AST 仅 `a > 1`。
  - `a > 1e+3` → 右操作数只吃 `1e`，`+3` 被丢 → AST `right:"1e"`。
  - 反面：`a > 1 AND` → 消耗 AND 后解析右项，左操作为空 → `'期望操作数'`。
  - 括号缺失：`(a > 1` → `'括号不匹配'`；但 `(a > 1 AND` → AND 后右项左空 → `'期望操作数'`（错误优先级）。
  - `(` 单独 → `'期望操作数'`（进入 parseOr→parseComparison 左空），不是 `'括号不匹配'`。
  - `OR a > 1` / `AND a > 1` → 左操作数字符类先吃掉 `OR`/`AND` 作标识符，随后无运算符 → `'期望比较运算符'`（不是 `期望操作数`）。
- 无递归深度上限（JS 栈溢出会抛 `RangeError`）；fuzz 测试需限制嵌套深度（建议 ≤ 32），见 §3.4。

### 1.4 AST 节点 shape（精确键集）

所有节点均为普通对象；对象键序在对比契约中无关，但键集必须精确（无多余键）：

```json
// AND / OR
{"type": "AND", "left": <node>, "right": <node>}
{"type": "OR",  "left": <node>, "right": <node>}

// IS NULL / IS NOT NULL
{"type": "IS_NULL",     "operand": "<leftOperand>"}
{"type": "IS_NOT_NULL", "operand": "<leftOperand>"}

// COMPARISON（数值/因子右操作数）
{"type": "COMPARISON", "operator": ">", "left": "age", "right": "1"}

// COMPARISON（单引号字符串字面量右操作数）
{"type": "COMPARISON", "operator": "==", "left": "platform", "right": "flap", "rightString": true}
```

- `type` 取值仅 **5 种**（JS 源码全量枚举，`grep -n "type:" src/strategies/ConditionEvaluator.js` 只有 5 处产出）：`AND` / `OR` / `IS_NULL` / `IS_NOT_NULL` / `COMPARISON`。解析器只会产出这 5 种；`evaluate/evaluateTri` 的 `default` 分支对未知 type 返回 false。无其它隐藏节点类型。
- `rightString`：**仅在字符串字面量节点上存在且严格为布尔 `true`**；普通比较节点**不含此键**（不是 `false`）。求值侧判断一律 `node.rightString === true`。
- 解析器产出的 `operator` 可能是 `>` `<` `>=` `<=` `==` `=` `!=`；`=` 与 `==` 求值等价，但 AST 保留原始符号（对比时保留原样）。
- 解析器产出的 `left`/`right`/`operand` 永远是字符串；`right` 在字符串字面量时是**去引号**后的内容（可为空串）。
- **手构 AST 兼容**：`evaluate` / `evaluateTri` / `validateCondition` / `collectFactorKeys` / `extractBuyRangeFromCondition` 均接受外部构造 AST 对象（JSON 反序列化形态）。手构 AST 的字段可能非字符串（如 `right: 1`、`right: true`、`right: null`、`right: undefined`、`right: []`、`operand: 5`、`rightString: 1` 等），其行为按各方法中 `parseFloat`/`Number()`/`String()`/严格 `=== true`/Map vs Object 键查找的实际语义处理（**逐点定义见 §2.1.1–§2.1.5、§2.6.2**）。
- **Rust AST 字段类型裁定（实现规则）**：AST 字段（`left`/`right`/`operand`/`operator`）不得简单归一成 `String`——`String()` 归一会在手构 AST 上改变行为：`extract` 的 `Number(right)`（`true→1`、`null→0`）不再成立；`Map.get(operand)` 的身份键（`true` vs `"true"`）不再成立；`Set.has(operand)` 同理；`validateCondition` 报错文本/`collectFactorKeys` 的 `String(v)` 与 `Map` 键查找也被混淆。Rust 用 `JsValue`（至少含 `String | Number(f64) | Bool | Null | Undefined | Array(Vec<JsValue>) | Object(BTreeMap<String, JsValue>) | Map(Vec<(JsValue, JsValue)>)`）承载手构 AST 字段；解析器产出的 AST 恒为 `JsValue::String`（可走无分支快路径，但类型不得丢失原值）。各算子对 `JsValue` 的 coercion 规则逐条列在 §2.1.1–§2.1.5，不得合并或省略。

实测 AST 示例：

```json
// (a > 1 OR b IS NULL) AND c == 'flap'
{
  "type": "AND",
  "left": {
    "type": "OR",
    "left": {"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"},
    "right": {"type": "IS_NULL", "operand": "b"}
  },
  "right": {"type": "COMPARISON", "operator": "==", "left": "c", "right": "flap", "rightString": true}
}

// a > 1 OR b > 2 AND c > 3
{
  "type": "OR",
  "left": {"type": "COMPARISON", "operator": ">", "left": "a", "right": "1"},
  "right": {
    "type": "AND",
    "left": {"type": "COMPARISON", "operator": ">", "left": "b", "right": "2"},
    "right": {"type": "COMPARISON", "operator": ">", "left": "c", "right": "3"}
  }
}
```

### 1.5 非法语法行为（全部 8 条解析错误消息，精确字符串；运行期 TypeError 另见 §1.5.1）

抛出的都是 `new Error(message)`（`error.name === 'Error'`，无自定义错误类/错误码）。错误消息属可观测行为（日志/单测/诊断依赖），Rust 必须逐字保留（建议 `ParseError` 带 `message()`，或错误枚举映射到同字面串）。

| 序 | 消息 | 触发条件 | 最小示例 |
|---|---|---|---|
| 1 | `条件表达式必须是字符串` | `parseCondition` 入参 falsy 或非 string | `parseCondition('')`、`parseCondition(0)`、`parseCondition(null)`、`parseCondition(5)` |
| 2 | `期望操作数` | 比较项左操作数为空（含空白串、`(` 后无内容、AND/OR 后无内容、以 `OR` 开头左侧为空后已由左空触发另述） | `parseCondition('   ')`、`parseCondition('a > 1 AND')`、`parseCondition('(')`、`parseCondition('-1 < a')` |
| 3 | `IS NOT 后期望 NULL` | 见到 `IS NOT` 后跳过空白未得到 `NULL` | `parseCondition('a IS NOT X')` |
| 4 | `IS 后期望 NULL` | 见到 `IS`（非 `IS NOT`）后未得到 `NULL`；也覆盖 `a ISNOT NULL` | `parseCondition('a IS X')`、`parseCondition('a ISNOT NULL')` |
| 5 | `期望比较运算符` | 左操作数之后（且非 IS 系）未找到运算符 | `parseCondition('a ! 1')`、`parseCondition('NOT a > 1')`、`parseCondition('OR a > 1')` |
| 6 | `字符串字面量未闭合（缺右单引号）` | 运算符后当前位置为 `'` 但后面无 `'` | `parseCondition("a == 'x")` |
| 7 | `期望右操作数` | 运算符后非字符串字面量且右操作数扫描为空 | `parseCondition('a ==')`、`parseCondition('a == "x"')`、`parseCondition('a > +2')`、`parseCondition('a !== 1')` |
| 8 | `括号不匹配` | `parsePrimary` 消费 `(` 后解析表达式，skip 后不是 `)` | `parseCondition('(a > 1')` |

错误优先级示例（fixture 必须锁定）：

| 输入 | 实际抛错 |
|---|---|
| `''` | `条件表达式必须是字符串` |
| `'   '` | `期望操作数` |
| `'(a > 1 AND'` | `期望操作数`（AND 后左为空先于缺 `)`） |
| `'a > 1 AND ('` | `期望操作数`（`(` 后空表达式） |
| `'a > 1)'` | **不抛错**（尾部 `)` 被忽略，AST=`a > 1`） |
| `'a > 1 OR'` / `'OR a > 1'` / `'AND a > 1'` | `期望操作数` / `期望比较运算符` / `期望比较运算符` |
| `'a > 1 AND )'` | `期望操作数` |
| `'a IS NOT'` | `IS NOT 后期望 NULL` |
| `'a IS'` | `IS 后期望 NULL` |
| `'a >'` | `期望右操作数` |
| `'a'` | `期望比较运算符` |

#### 1.5.1 运行期错误（TypeError）与 Rust 错误 Display 契约

除上表 8 条 `Error` 与 `validateCondition` 的 `未知因子: <key>`、`evaluateWithScore`/`parseCondition` 的 `条件表达式必须是字符串` 外，运行期还有 TypeErrors（`error.name === 'TypeError'`）。**Lead 裁定（OPEN-10）**：所有错误用统一 `$jsThrow` 编码记录 `{name, message}`（§3.2）；**Rust 错误类型的 `Display`/`message` 必须与 JS `Error.message` 逐字一致**，对拍按字符串精确比较（`compare.cjs` 把 `$jsThrow` 当普通嵌套对象比较，无需扩展 compare 逻辑）。V8 错误文案在基线 Node 版本（本机实测 Node 23.4.0）下确定；录制器须固定基线 Node，任何升级导致文案变化须重录 fixture 并同步更新 Rust 文案构造。

| # | 触发 | JS `error.name` | JS `error.message`（模板/实测） |
|---|---|---|---|
| T1 | factorResults 为 `null`，走到 Object 路径因子查找 `factorResults[operand]` | `TypeError` | `Cannot read properties of null (reading '<key>')`，`<key>` = `ToPropertyKey(operand)` 的字符串（如 `operand='a'`→`a`；`true`→`true`；`5` 不触发查找因 `parseFloat(5)=5` 视作字面量；`null`→`null`；`undefined`→`undefined`；`[]`→ 注意 V8 实测为**无 reading 段** `Cannot read properties of null`；`{}`→`#<Object>`；`new Map()`→`#<Map>`；`[1,2]`→ 无 reading 段） |
| T2 | factorResults 为 `undefined`，同上 | `TypeError` | `Cannot read properties of undefined (reading '<key>')`（同 T1 的 key 规则；`undefined[true]` 实测 `reading 'true'`） |
| T3 | `evaluateTri` / `_evaluateNodeTri` / `_compileTriOperand` 中 `knownKeys` 为 truthy 但无 `.has` 方法（数组、数字、字符串、普通对象等） | `TypeError` | `knownKeys.has is not a function`（`knownKeys=null/undefined` 是 falsy→当作不过滤，不抛） |
| T4 | `validateCondition` 的 `availableFactorIds` 显式为 `null` | `TypeError` | `Cannot read properties of null (reading 'has')`（仅当走到需校验的 operand/左/右；纯数值 `1 == 1` 因 `&&` 短路不调用 `.has`，实测返回 `{valid:true}`） |
| T5 | `validateCondition` 的 `availableFactorIds` 为非 Set 且无 `.has`（数组等） | `TypeError` | `availableFactorIds.has is not a function` |
| T6 | `parseCondition` / `evaluate` / `evaluateTri` / `collectFactorKeys` / `evaluateWithScore` 的字符串入参为非字符串/空串（`evaluateWithScore` 任意非字符串） | `Error` | `条件表达式必须是字符串` |
| T7 | `validateCondition` 未知键 | `Error` 不抛，进 `errors[]` | `未知因子: <key>` 其中 `<key>` 为 JS 字符串拼接（`node.operand`/`node.left`/`node.right`：数字 `5`→`5`；缺失 `undefined`→`undefined`；`null`→`null`；`{}`→`[object Object]`；`new Map()`→`[object Map]`；`[]`→空串即 `未知因子: `） |

补充实测：
- `evaluate('a > 1', 5)` 不抛（非 null/undefined 基本类型装箱取属性得 `undefined` → 比较 nullish false）。
- `evaluate('1 == 2 AND a > 1', null)` → `false`（AND 短路不触查找）；`evaluate('1 == 1 AND a > 1', null)` → T1。
- `evaluateTri('1 == 2 AND a > 1', {}, ['a'])` → `false`（AND 短路，不调 `.has`）；`evaluateTri('1 == 1', {}, ['a'])` → `true`（字面量不调 `.has`，数组 knownKeys 也不抛）。
- `validateCondition(ast, undefined)` → JS 默认参数生效 = `new Set()`（不抛）；只有显式 `null` 才抛 T4。
- `evaluateWithScore` 入参 `null`/`123`/`{}`/AST 对象均抛 `条件表达式必须是字符串`。
- Rust API 是强类型时（如 `&HashSet` 代替可传数组的 `availableFactorIds`），JS-only 用例（数组/非 Set/非字符串 AST 入参）在 fixture 中以 `jsOnly: true` 标注，不入 Rust 对拍；但**错误文案表中的 T1–T7 与 8 条解析错全部要求 Rust 逐字一致**。

### 1.6 词法/语法非显然行为核对表（必须逐项进 fixture）

| # | 行为 | 最小示例 → 结果 |
|---|---|---|
| Q-LEX-1 | 尾部残留静默忽略 | `a > 1 garbage` → 只有 `a > 1`；`a > 1)` → 同；`(a > 1) junk` → 同 |
| Q-LEX-2 | AND/OR 无词边界 | `a > 1 ORb == 2` → `OR(a>1, b==2)`；`a > 1 ANDb == 2` → `AND(a>1, b==2)` |
| Q-LEX-3 | AND/OR/IS/NULL 大小写不敏感 | `a > 1 and b < 2` 合法；`a is not null` → `IS_NOT_NULL` |
| Q-LEX-4 | IS 与 NULL 无需空格 | `x ISNULL` → `IS_NULL(x)`；`x IS NOTNULL` → `IS_NOT_NULL(x)` |
| Q-LEX-5 | `=` 是相等别名 | `a = 3` 解析 `operator:"="`，求值等价 `==` |
| Q-LEX-6 | 双字符优先 | `>=`/`<=`/`==`/`!=` 先匹配；`a !== 1`/`a === 1`/`a<>1` → `期望右操作数` |
| Q-LEX-7 | `+` 不在右操作数字符类 | `a > +2` → `期望右操作数`；`a > 1e+3` → AST `right:"1e"`（`+3` 被丢） |
| Q-LEX-8 | 负号可在右操作数任意位置 | `age < -0.5`、`a > 1e-3`、`a > .5`、`a > 1.` 合法；左操作数不得负 |
| Q-LEX-9 | 单引号无转义 | `a == 'x\\'y'` 的字符串值到第一个 `'` 截止；`a == ''` 合法空串；双引号不支持 |
| Q-LEX-10 | 标识符含点号 | `a.b.c >= 2` → 左 `"a.b.c"`（无点号语义） |
| Q-LEX-11 | `1 == 1` 合法且左是字面量 | AST 左 `"1"`、右 `"1"`；`evaluate` true；`validate` 跳过左检查；`collectFactorKeys` **仍收集左 `"1"`** |
| Q-LEX-12 | 右操作数可为因子名 | `g == h` → 右 `h` 是因子引用（非字面量） |
| Q-LEX-13 | 空白串与空串错误不同 | `''` → `条件表达式必须是字符串`；`'   '` → `期望操作数` |

---

## 2. 求值语义

### 2.1 操作数取值（`_getOperandValue` / `_getOperandTri` / `_compileTriOperand`）

三个入口共享同一套「先数值字面量、后因子表」判定，但返回形态不同：

```js
// _getOperandValue(operand, factorResults)
if (!isNaN(parseFloat(operand))) return parseFloat(operand);
if (factorResults instanceof Map) {
  const value = factorResults.get(operand);
  return value !== undefined ? value : undefined;
}
const value = factorResults[operand];
return value !== undefined ? value : undefined;

// _getOperandTri(operand, factorResults, knownKeys)
if (!isNaN(parseFloat(operand))) return { known: true, value: parseFloat(operand) };
if (!knownKeys || !knownKeys.has(operand)) return { known: false, value: undefined };
if (factorResults instanceof Map) return { known: true, value: factorResults.get(operand) };
return { known: true, value: factorResults[operand] };

// _compileTriOperand(operand)
if (!isNaN(parseFloat(operand))) { const literal = parseFloat(operand); return () => literal; }
return (factorResults, knownKeys) => {
  if (knownKeys && !knownKeys.has(operand)) return _TRI_UNKNOWN;
  if (factorResults instanceof Map) return factorResults.get(operand);
  return factorResults[operand];
};
```

要点（必须逐位复刻）：

1. **`parseFloat` 优先于因子表**：任何能 `parseFloat` 出非 NaN 的操作数（包括 `"1e3"`、`"12abc"`、`"Infinity"`、`"0x10"`、`"1_"`）都按字面量处理，不查因子表。因子键如 `age`、`tokenAgeSec`、`a`、`_a1`、`a.b` 均返回 NaN → 走因子查找。
2. **`isNaN(parseFloat(x))` 判断**：`parseFloat` 返回 `Infinity`/`-Infinity` 时 `isNaN` 为 false → 视为**数值字面量**（`"Infinity"`、`"-Infinity"`、`"+Infinity"` 是合法字面量）。`"NaN"` 的 `parseFloat` 为 NaN → 回落因子查找，查 key `"NaN"`。
3. 因子表缺失键 → `undefined`（Map 与 Object 同）；存在键且值为 `null` → `null`；存在键且值为 `undefined` → `undefined`（生产 JS 对象可含显式 undefined）。
4. `factorResults` 为 `null`/`undefined` 时，若走到因子查找，会在 `factorResults[operand]` / `instanceof` 处抛 `TypeError`（`Cannot read properties of null (reading '...')`）。是否会走到取决于短路（§2.2）；该异常由外层消费者按各自 fail 方向捕获（§4.2）。
5. Object 路径是直接属性访问（`factorResults[operand]`），会命中原型链属性（如 `toString`/`constructor`）——生产因子表是字面量对象，不含这些键；Rust 用显式 map 查找不复制原型链（见 OPEN-QUESTION-7）。

#### 2.1.1 JS `parseFloat` 精确行为（Rust 必须自写 helper，勿用 `f64::from_str`）

JS `parseFloat(arg)` 先 `ToString(arg)`（**不是 `Number(arg)`**）。`ToString` 后语义：
1. 跳过前导 **ECMAScript StrWhiteSpace**（`\t \n \v \f \r ` 空格、`\u00a0` NBSP、`\ufeff` BOM 等；与 JS `String.prototype.trim` 同空白集）；**符号后不能再有空白**（`" + 1"`/`"- 1"` → NaN）。
2. 吃可选单个 `+`/`-`。
3. 特判 `Infinity`：**大小写敏感**（必须正好 `Infinity`，前缀匹配即可）：`"Infinity"`/`"+Infinity"`/`"-Infinity"`/`"  Infinity"`/`"Infinityabc"` → `±Infinity`；`"infinity"`/`"INFINITY"` → NaN。
4. 否则吃十进制数字：整数/小数（`1.`、`.5`、`+.5`、`.5e2`）；指数（`e`/`E` 后可选 `+`/`-` 加数字；**指数标记后无数字时回退到指数前**：`"1e"`/`"1e+"`/`"1e-"` → `1`）；遇第一个不匹配字符即停并返回已解析前缀（`"12abc"`→12、`"1..2"`→1、`"1_0"`→1）。前导零允许（`"00.5"`→0.5、`"01"`→1、`"-01"`→-1）。
5. **不解析非十进制前缀**：`"0x10"`/`"0X10"` 按十进制前缀 `"0"` → `0`；`"-0x10"` → `-0`；`"+0x10"` → `0`；`"0b10"` → `0`；`"0o10"` → `0`。
6. 无任何数字前缀（`"."`、`"-"`、`"+"`、`""`、`"abc"`、`"NaN"`、`"-NaN"`、`"+NaN"`、`".e1"`）返回 NaN。`"+0"`/`"-0"` 返回 `+0`/`-0`（`isNaN` 为 false → 视作数值字面量 0）。
7. 非字符串参数的 `parseFloat(arg)` 先 `String(arg)`：实测 `parseFloat(null)=NaN`（`String(null)="null"`）、`parseFloat(undefined)=NaN`、`parseFloat(true)=NaN`、`parseFloat(false)=NaN`、`parseFloat([])=NaN`（`String([])=""`）、`parseFloat([3])=3`、`parseFloat([1,2])=1`（`"1,2"`）、`parseFloat([' 3 '])=3`、`parseFloat({})=NaN`、`parseFloat(new String('7'))=7`；**注意 `Number(null)=0` 而 `parseFloat(null)=NaN` 不同**。

实测对照（fixture 必含）：

| 字符串/值 | `parseFloat` | `Number` | `isNumericLiteral`（collect） |
|---|---|---|---|
| `" 1.2"` | 1.2 | 1.2 | true（trim 后） |
| `"+1"` | 1 | 1 | true |
| `"12abc"` | 12 | NaN | false |
| `"1e"` | 1 | NaN | false |
| `"1e+"` | 1 | NaN | false |
| `"1e-"` | 1 | NaN | false |
| `"1e+3"` | 1000 | 1000 | true |
| `"1e-3"` | 0.001 | 0.001 | true |
| `"1E-3"` / `"1E+3"` | 0.001 / 1000 | same | true |
| `".5"` | 0.5 | 0.5 | true |
| `"1."` | 1 | 1 | true |
| `"-.5"` | -0.5 | -0.5 | true |
| `"+.5"` | 0.5 | 0.5 | true |
| `".5e2"` | 50 | 50 | true |
| `"1..2"` | 1 | NaN | false |
| `".e1"` | NaN | NaN | false |
| `"-"` / `"."` | NaN | NaN | false |
| `"0x10"` / `"0X10"` | **0** | **16** | false |
| `"-0x10"` / `"+0x10"` | **-0** / **0** | **NaN** / **NaN** | false |
| `"0b10"` | **0** | **2** | false |
| `"0o10"` | **0** | **8** | false |
| `"Infinity"` / `"+Infinity"` / `"-Infinity"` | ±Infinity | ±Infinity | false |
| `"  Infinity"` / `"Infinityabc"` | ±Infinity | NaN | false |
| `"infinity"` / `"INFINITY"` | NaN | NaN | false |
| `"NaN"` / `"-NaN"` / `"+NaN"` | NaN | NaN | false |
| `"1_0"` | 1 | NaN | false |
| `"1 2"` | 1 | NaN | false |
| `" 1 "` | 1 | 1 | true |
| `"  "` / `""` | NaN | **0** | false（`trim` 后空） |
| `"+"` | NaN | NaN | false |
| `"01"` / `"00.5"` / `"000"` | 1 / 0.5 / 0 | same | true |
| `"-0"` / `"+0"` | -0 / 0 | -0 / 0 | true |
| `"1e400"` / `"-1e400"` | Infinity / -Infinity | same | true（正则命中） |
| `" + 1"` / `"- 1"` | NaN | NaN | false |
| `"\u00a01"` / `"\ufeff1"` | 1 | 1 | true（trim 同集） |
| `null` / `undefined` / `true` / `false` / `[]` / `{}` | NaN | 0 / NaN / 1 / 0 / 0 / NaN | —（按 `String(v)`） |
| `[3]` / `[1,2]` / `[' 3 ']` | 3 / 1 / 3 | 3 / NaN / 3 | —（按 `String(v)`） |
| `new String('7')` | 7 | 7 | —（按 `String(v)`） |
| `"１２"`（全角）/ `"١"`（阿拉伯-印地） | NaN | NaN | **false → 被收集为因子键** |

**三类数值判定并不同源**（必须分别实现 3 个独立 helper、不得合并）：
- `evaluate` / `evaluateTri` / `_compileTriOperand` / `validateCondition`：`js_parse_float`（宽松前缀，上表规则）。
- `collectFactorKeys` 的 `isNumericLiteral`：`js_numeric_literal_regex`，对 `String(v).trim()` 测 `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i`。
- `extractBuyRangeFromCondition`：`js_number_parse`（`Number(v)` 完整转换，见 §2.1.3）。

#### 2.1.2 `isNumericLiteral` 的 `\d` 语义（ASCII 限定）

JS 正则无 `u` 标志时 `\d` = **ASCII `[0-9]`**，不是 Unicode 数字。Rust `regex` crate 默认 `\d` 是 Unicode 数字类——**必须显式写 `[0-9]`**（或关闭 Unicode 类），等价正则：`^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$`。

- 反例（必进 fixture）：`"１２"`（U+FF11 全角数字）、`"١"`（U+0661 阿拉伯-印地数字）→ 实测 regex 均 `false` → 它们作为右操作数会被 `collectFactorKeys` 收集为因子键（`String(v)` 原样）。Rust 若用 Unicode `\d` 会误判为数值而不收集 → 与 JS 分叉。
- `i` 标志只影响 `e`/`E`；`+`/`-` 只在开头及指数处允许；小数点两侧至少一侧有数字（`.` 单独不命中）。
- 该 helper 只用于 `collectFactorKeys` 右侧；`validateCondition`/`evaluate` 走 §2.1.1 `parseFloat`（`"12abc"`/`"Infinity"`/`"0x10"` 判定结果与正则不同，见上表）。

#### 2.1.3 `Number(v)` 完整转换（`extractBuyRangeFromCondition` 用）

`Number(v)` 与 `parseFloat` 语义不同：**整串匹配**（允许首尾空白，无前缀截断），且解析 `0x`/`0b`/`0o` 前缀（仅无符号）、支持 `Infinity` 与科学计数法。非数字空串/空白串 → `0`。

- 字符串实测：`""`/`"  "`→0；`" 1 "`→1；`" 1.2"`→1.2；`"+1"`→1；`"1."`→1；`".5"`→0.5；`"+.5"`→0.5；`"01.5"`→1.5；`"000"`→0；`"-00.0"`→-0；`"0x10"`/`"0X10"`→16；`"0b10"`→2；`"0o10"`→8；`"-0x10"`/`"+0x10"`/`"+0X10"`/`"-0X10"`→NaN；`"1e+3"`→1000；`"1E-3"`→0.001；`"1e400"`→Infinity；`"Infinity"`/`"+Infinity"`→Infinity；`"-Infinity"`→-Infinity；`"infinity"`→NaN；`"12abc"`→NaN；`"1_0"`→NaN；`"1 2"`→NaN；`"1e"`/`"1e+"`/`"1e-"`→NaN；`"1..2"`→NaN；`"0x"`/`"0b"`/`"0o"`→NaN；`"+"`/`"-"`/`"."`→NaN；`".e1"`→NaN；`"NaN"`→NaN；`"１２"`/`"١"`→NaN。
- 非字符串实测（手构 AST 必含）：`Number(null)=0`、`Number(undefined)=NaN`、`Number(true)=1`、`Number(false)=0`、`Number([])=0`、`Number([null])=0`、`Number([3])=3`、`Number([1,2])=NaN`、`Number(['3'])=3`、`Number([' 3 '])=3`、`Number({})=NaN`、`new String('7')`→7。
- `Number()` 输出 `-0` 时（如 `"-0"`/`"-00.0"`）在 `extract` 上表现为 `{maxAgeMinutes:-0}`；对拍按 JS 数值比较（`-0 == 0` 为 true；若需区分 sign 用 `$jsNumber:"-0"` 编码）。

#### 2.1.4 手构 AST 操作数的查找语义（`Map` vs `Object`，非字符串字段）

`_getOperandValue` / `_getOperandTri` / `_compileTriOperand` 的顺序固定：先 `parseFloat(operand)`（§2.1.1），非 NaN 即字面量、**不查表**；否则看 `factorResults instanceof Map` 分支：

- **Map 路径**：`map.get(operand)` / `map.has(operand)`，键用 **SameValueZero 原值**——**不做字符串强转**。`operand=true` 找的是布尔 `true` 键，不会命中字符串 `"true"`；`operand=null`/`undefined`/`[]`/`{}`/`new Map()` 均按身份/原值（原始值按值）匹配；字符串按值匹配。
- **Object 路径**（普通对象；含 `Object.create(null)` 与原型链）：`obj[operand]` 用 **ToPropertyKey**（非 Symbol 一律 `ToString`）强转：`true`→`"true"`、`null`→`"null"`、`undefined`→`"undefined"`、`[]`→`""`、`[1,2]`→`"1,2"`、`{}`→`"[object Object]"`、`new Map()`→`"[object Map]"`。因此 `Object` 路径下 `operand=new Map()` 会命中因子表键 `"[object Map]"`；而 `Map` 路径下 `map.get(new Map())` 永远不命中字符串键（除非同一个 Map 对象作键，JSON 无法表达身份键 → 该组合标 `jsOnly`）。
- **`parseFloat(operand)` 先行造成的优先级**（实测）：
  - `operand=5` → `parseFloat(5)=5` → 字面量 5，**不查表、不抛错**（即使 `factorResults=null`：`evaluate({type:'IS_NULL',operand:5}, null)` 返回 `false`）。
  - `operand=true` → `parseFloat(true)=NaN` → 查表：Object `obj["true"]`；Map `map.get(true)`；`{a:1}` 下有/无键示例：`evaluate({operator:'==',left:true,right:1},{true:1})` → true；`evaluate({...}, new Map([['true',1]]))` → false；`new Map([[true,1]])` → true。
  - `operand=null`/`undefined` → `parseFloat=NaN` → 查表键 `"null"`/`"undefined"`（Object）；Map 查 `null`/`undefined` 键。
  - `operand=[]` → `parseFloat([])=NaN` → 查表键 `""`（Object）；Map 按数组身份。
  - `operand=[5]` → `parseFloat([5])=5` → **字面量 5**（不是查表）。
  - `operand={}` → `parseFloat({})=NaN` → Object 键 `"[object Object]"`；Map 按对象身份。
- **`rightString === true` 时**：右值直接取 `node.right` 原值（不经过 `_getOperandValue`、不 parseFloat、不查表），因此手构 `{right: 1, rightString: true}` 直接得到 `1`（number）；但 `rightString` 必须**严格 `=== true`**，`rightString: 1` 不生效（走正常 `_getOperandValue`）。
- **`_getOperandTri` / `_compileTriOperand` 的 knownKeys**：`knownKeys` 为 truthy 时先 `knownKeys.has(operand)`（**原始值**，Set 不做字符串强转 → `Set(['true']).has(true)` false，`Set([true]).has(true)` true）；不在则 UNKNOWN；在则再 `Map.get` / `obj[operand]`。`knownKeys` 为 `null`/`undefined` 不过滤。`knownKeys` truthy 但无 `.has` → TypeError T3（§1.5.1）。
- **`collectFactorKeys` / `validateCondition` 的字符串化**与查找不同：`collect` 用 `String(node.left/right/operand)`（`true`→`"true"`、`5`→`"5"`、`null`→`"null"`、`[]`→`""`、`{}`→`"[object Object]"`、`new Map()`→`"[object Map]"`）；实测 `collectFactorKeys({type:'COMPARISON',operator:'>',left:new Map(),right:new Map()})` → `Set(['[object Map]'])`（左无条件收集，右去重）；`validateCondition` 报错文案用 `+node.<field>` 同款 `String` 拼接（`未知因子: [object Map]`、`[]`→`未知因子: `）。`validate` 的 `.has` 同样用原始值（`Set(['true']).has(true)` false → 报 `未知因子: true`）。
- 右操作数非字符串在 `extract` 的 `Number(node.right)` 见 §2.1.3/§2.6.2（`right:undefined` → `Number(undefined)=NaN` → null；`right:null`→0；`right:true`→1；`right:[]`→0）。

#### 2.1.5 Object 原型链查表行为（实测，OPEN-7 裁定）

生产因子表是 FA 构造的普通字面量对象，不含原型链键；但手构 AST/外部调用可能用 `toString`/`constructor` 等键。实测（`factorResults = {}` 普通对象）：

| 条件 | 结果 | 原因 |
|---|---|---|
| `toString IS NULL` | `false` | `{}.toString` 是函数（非 nullish） |
| `toString IS NOT NULL` | `true` | 同上 |
| `toString != 3` | `true` | 函数 `!== 3`（严格不等） |
| `toString == 'x'` | `false` | 函数不严格等于 `'x'`；`{toString:'x'}` 时为 `true` |
| `toString > 0` | `false` | 函数关系比较转 NaN；`{toString:5}` → `true` |
| `constructor == 1` | `false`；`constructor > 0` → `false` | 函数 |
| `hasOwnProperty > 0` | `false` | 函数 |
| `valueOf IS NULL` / `__proto__ IS NULL` | `false` / `false` | 原型链属性存在（`__proto__` 是对象） |
| `toString IS NULL` on `Object.create(null)` | `true` | 无原型链 |
| `toString IS NULL` / `constructor > 0` on `new Map()` | `true` / `false` | Map 无原型属性（`Map.get` 只查自身条目） |

**Lead 裁定（OPEN-7）**：Rust 使用显式 map 查找，**不复刻 Object 原型链**；`factorResults` 为 Rust `FactorMap`（map）时，未显式插入的键一律等于缺失（`toString`/`constructor`/`valueOf`/`hasOwnProperty`/`__proto__` 不做原型查找）。fixture 中：以 `$jsMap` 形态喂这些键必须与 JS 逐位一致（Map 无原型，可直接要求 Rust 通过）；以普通 Object 形态喂这些键的用例标 `jsOnly: true` 仅作 JS 行为记录，不得要求 Rust 通过；`divergence.json` 记录 `proto-chain-object-js-only`。生产条件不引用这些键，无业务语义。

### 2.2 二值求值 `_evaluateComparison` / `_evaluateNode` / `evaluate`

#### 2.2.1 `_evaluateComparison(node, factorResults)`

```js
const leftValue = _getOperandValue(node.left, factorResults);
const rightValue = node.rightString === true
  ? node.right
  : _getOperandValue(node.right, factorResults);
// 注：left 永远走 _getOperandValue(node.left)；right 在 rightString===true 时直接取
// node.right 字面值（不经 parseFloat/因子表），否则走 _getOperandValue(node.right)。
if (leftValue == null || rightValue == null) return false;
const isEqOp = node.operator === '==' || node.operator === '=' || node.operator === '!=';
if (!isEqOp && (typeof leftValue === 'string' || typeof rightValue === 'string')) return false;
switch (node.operator) {
  case '>':  return leftValue >  rightValue;
  case '<':  return leftValue <  rightValue;
  case '>=': return leftValue >= rightValue;
  case '<=': return leftValue <= rightValue;
  case '==': case '=': return leftValue === rightValue;
  case '!=': return leftValue !== rightValue;
  default:   return false;
}
```

语义规则（逐条锁定）：

| 规则 | 说明 / 边界 |
|---|---|
| nullish 短路 | 任一侧为 `null` 或 `undefined` → 一律 `false`。**包括 `!=`**：`x != 3` 在 `x=null` 或缺失时为 `false`（不是 `true`）；`x == null` 格式不受支持（只能用 IS NULL）。`NaN` 不是 nullish。 |
| 字符串非等值恒 false | 运算符为 `>` `<` `>=` `<=` 时，只要任一侧 `typeof === 'string'` → `false`（即使两侧都是字符串或一侧字符串数字）。包括右操作数 `'3'`（rightString）、左因子为字符串（`boughtByPointType`/`platform`/`lastExitKind`）。 |
| 相等严格 `===` / `!==` | 无类型强转：`2 == 2` true；`'2' == 2` false；`'2' == '2'` true；`false == 0` false；`'true' == true` false；`'flap' == 'flap'` true；`'flap' != 'fourmeme'` true；`-0 == 0` true；`NaN == NaN` false；`NaN != NaN` true；`NaN != 3` true。 |
| 关系运算 JS 数值语义 | 仅非字符串、非 nullish 可走到：数字按 IEEE-754 double 比较；若因子表给布尔值则 JS 隐式 `true→1`/`false→0`（如 `true > 0` true）；`NaN` 参与任意 `< > >= <=` 均 false；`±Infinity` 正常比较；`-0` 与 `0` 等价。 |
| 未知运算符 | `default: false`（手构 AST `operator:"~"` 等 → false）。 |
| 两因子比较 | `a > b` / `g == h` 合法：两端都从因子表/字面量求值；任一端缺失 → false。 |
| rightString 严格判定 | 仅 `node.rightString === true` 时走字面值；手构 AST `rightString: 1` 不生效（仍按 `node.right` 走 `_getOperandValue` → `parseFloat` 或因子查找）。 |
| 手构 AST 数值字段 | `node.right: 1`（number）参与 `parseFloat(1)`=1 → 数值；`node.right: true` → `parseFloat(true)`=NaN → 查因子表（Object 键 `"true"`；Map 键布尔 `true`，见 §2.1.4；不会变字面 1）；`node.right: null` → `parseFloat(null)=NaN` → 查键 `"null"`（Object）/ `null`（Map）；`node.right: undefined` → 查键 `"undefined"`；`node.right: []` → 查键 `""`（Object）。 |
| Map 与 Object 查找差异 | 同条件同数据除 `$jsMap` 外：`{type:'COMPARISON',operator:'==',left:'a',right:true}` with `{a:1,true:1}` → true；with `new Map([['a',1],['true',1]])` → false（Map 不找字符串 `"true"`）；with `new Map([['a',1],[true,1]])` → true。 |

`evaluate` 返回的是 `_evaluateNode` 结果：AND/OR 结果恒为 boolean（子节点均为 boolean / default false），所以 `evaluate` 返回 `true`/`false`。

#### 2.2.2 `_evaluateNode(node, factorResults)`

```js
if (!node) return false;
switch (node.type) {
  case 'AND': return _evaluateNode(left) && _evaluateNode(right); // JS && 短路：left false 不评 right
  case 'OR':  return _evaluateNode(left) || _evaluateNode(right);  // JS || 短路：left true 不评 right
  case 'IS_NULL':     return _getOperandValue(node.operand, factorResults) == null;
  case 'IS_NOT_NULL': return _getOperandValue(node.operand, factorResults) != null;
  case 'COMPARISON':  return _evaluateComparison(node, factorResults);
  default: return false;
}
```

- `IS NULL`：`val == null` → `null` 或 `undefined` 为 true；`0`、`''`、`false`、`NaN`、缺失键为 false（缺失键取值为 undefined → true！）。注意：缺失键 `IS NULL` = true（与比较恒 false 方向相反，写成 `x IS NULL OR x >= 5` 时缺键会走 NULL 臂）。
- `IS NOT NULL`：`null`/`undefined`/缺失 → false；其余（含 `0`/`''`/`false`/`NaN`）→ true。
- `node` 为 falsy（null/undefined/0/''/false）→ false；未知 `type` 或非对象（如 `evaluate(123, f)`：`_evaluateNode(123)`，`node.type` undefined）→ false（不抛错）。
- 短路对异常可观测：`evaluate('1 == 2 AND x > 1', null)` → `false`（AND 左侧 false，不访问 null factorResults）；`evaluate('1 == 1 AND x > 1', null)` → 抛 `TypeError`。`OR` 对称。
- `evaluate(condition, factorResults)`：
  - `typeof condition === 'string'` → 先 `parseCondition(condition)`（缓存 + 可能抛语法错）。
  - 否则直接把 `condition` 当 AST 节点（**不校验类型**）；所以 `evaluate(null, {})`/`evaluate(123, {})`/`evaluate({type:'NOPE'}, {})` 都返回 false。
  - `evaluate` 自身不 try/catch：语法错/TypeError 向上抛（由调用方处理，§4.2）。

实测行为示例：

| 条件 | factorResults | 结果 |
|---|---|---|
| `a >= 1` | `{a:1}` | true |
| `a >= 1` | `{a:'1'}` | false（字符串 + 非等值） |
| `a == 1` | `{a:'1'}` | false（严格 ===） |
| `a == 0` | `{a:false}` | false（严格 ===，单测已锁） |
| `a > 0` | `{a:true}` | true（JS 关系隐式转数值） |
| `a == 0` | `{a:-0}` | true |
| `a != 3` | `{a:null}` / `{}` | false / false |
| `a != 3` | `{a:NaN}` | true |
| `a > 1` | `{a:NaN}` | false |
| `a IS NULL` | `{}` / `{a:null}` / `{a:undefined}` | true / true / true |
| `a IS NULL` | `{a:NaN}` / `{a:0}` | false / false |
| `platform != 'flap'` | `{platform:'flap'}` | false |
| `platform != 'flap'` | `{platform:'fourmeme'}` | true |
| `platform != 'flap'` | `{platform:null}` / `{}` | false / false |
| `platform > 'a'` | `{platform:'flap'}` | false（字符串非等值） |
| `a > '3'` | `{a:4}` | false（rightString 字符串非等值） |
| `a == 'flap'` | `{a:'flap'}` | true |
| `a == '2'` | `{a:2}` | false |
| `a == 12abc` | `{a:12}` | true（parseFloat 前缀 12） |
| `a > Infinity` | `{a:1e9}` | false（字面 Infinity） |
| `a > b` | `{a:3,b:2}` | true |
| `a > 1 garbage` | `{a:2}` | true（尾部忽略） |
| `a > 1 OR b > 1 AND c > 1` | `{a:2,b:0,c:0}` | true（AND 优先：`2>1 OR (0>1 AND 0>1)`；若左结合会得 false） |

### 2.3 三值求值 `evaluateTri`（Kleene 逻辑）

#### 2.3.1 接口与 UNKNOWN

- 内部 UNKNOWN 用模块级 `Symbol('tri_unknown')` 表示；**对外返回值只有 `true` / `false` / `null`**（`null` 代表 UNKNOWN/需完整表复核）。
- `evaluateTri(condition, factorResults, knownKeys)`：
  1. `typeof condition === 'string'` → `this.parseCondition(condition)`（同实例缓存；语法错 throw）。
  2. 否则 `ast = condition`。
  3. 若 `ast && typeof ast === 'object'`：在 `this._triCompiled`（WeakMap，键=AST 对象身份）取编译闭包；无则 `_compileTriNode(ast)` 并写入。
  4. 执行闭包 `fn(factorResults, knownKeys)` 返回 `true|false|null`。
- `knownKeys` 语义：
  - `null`/`undefined`：**不启用已知集过滤** → 所有因子键视为 known（等价于直接求值）。`undefined` 与 `null` 同（JS `if (knownKeys && ...)`）。
  - `Set`（或任何实现 `.has` 方法的对象，如 `Map`——`Map.has` 也可用）：操作数不在 `knownKeys` 中 → UNKNOWN；即使在 `factorResults` 中存在该键也仍 UNKNOWN（knownKeys 是权威集合）。`.has` 用**原始 operand 值**（不做字符串强转，`Set(['true']).has(true)` false、`Set([true]).has(true)` true，见 §2.1.4）。
  - **空 Set 是 truthy**：所有因子操作数都 UNKNOWN；纯数值字面量与 rightString 字面量仍 known。
  - 数值字面量（`parseFloat` 命中）**绕过 knownKeys**，永远 known（即使 `knownKeys` 是数组也先命中字面量分支，不调用 `.has`）。
  - `knownKeys` truthy 但无 `.has` 方法（数组、数字、字符串、普通对象）→ 运行时 `TypeError: knownKeys.has is not a function`（§1.5.1 T3）。短路可避免该异常：`evaluateTri('1 == 2 AND a > 1', {}, ['a'])` → `false`（AND 左短路不查 `a`）；`evaluateTri('1 == 1', {}, ['a'])` → `true`（字面量不调 `.has`）。
  - fixture 编码：`knownKeys` 为 `null` 或缺省 → null；`{"$jsSet":[<jsValue>,...]}` → JS Set（元素按 JS 值保留类型）；其它 JSON 值（`["a"]`、`5`、`"a"`、`{}`）→ 原样 JS 值（用于 TypeError / 无 `.has` 用例）。（§3.2）
- **`rightString` 字面量永远 known**，不看 knownKeys；数值字面量同理。
- **`evaluateTri(null, f, k)` / `evaluateTri(undefined, ...)` 返回 `false`**（`_compileTriNode(null)` → `() => false`），不是 UNKNOWN。未知 `node.type` 也返回 `false`（`default: () => false`）。注意这与「键未知」返回 null 不同。
- **与 `evaluate` 的关系**：当所有被引用因子键都在 `knownKeys`（或 `knownKeys === null`）时，`evaluateTri` 与 `evaluate` 逐位一致（`evaluate` 的 boolean 可直接比较；`evaluateTri` 不会返回 null，除非？——不会：所有键 known → 所有操作数 known → 每个比较/IS NULL 返回 boolean）。单测 `_test_backtest_trigger_factor_subset` A3 / `_test_fa_backtest_speedups` E1 锁定。
- **未知与确定性的保守方向**：`false` 表示在「已计算键与全量因子表一致」前提下条件绝不可能成立；`true` 表示已确定成立（需复核以取完整因子的旁路仍会走，但逻辑上已真）；`null` 表示可能成立。

#### 2.3.2 Kleene 真值表与短路

| 左 \ 右 | AND 结果（右是否求值） | OR 结果（右是否求值） |
|---|---|---|
| false | **false**（短路，不求值右） | false（求值右）：F∨T=T, F∨U=U, F∨F=F |
| true | true（求值右）：T∧T=T, T∧U=U, T∧F=F | **true**（短路，不求值右） |
| UNKNOWN(null) | U（求值右）：U∧T=U, U∧U=U, **U∧F=F** | U（求值右）：U∨F=U, U∨U=U, **U∨T=T** |

实现语义：

```js
AND: l = left(f,k); if (l === false) return false;
     r = right(f,k); if (r === false) return false;
     return (l === true && r === true) ? true : null;
OR:  l = left(f,k); if (l === true) return true;
     r = right(f,k); if (r === true) return true;
     return (l === false && r === false) ? false : null;
```

#### 2.3.3 `IS_NULL` / `IS_NOT_NULL` / `COMPARISON` 三值契约

- `IS_NULL`：
  - 操作数 UNKNOWN → `null`。
  - 否则 `value == null` → true（null/undefined）；false 否则（0/''/false/NaN）。
  - 键在 `knownKeys` 中但 `factorResults` 缺失 → known, value=undefined → **true**；`knownKeys` 为 null 且缺失 → 同 true。
  - 键不在 `knownKeys` → null（即使因子表里有值）。
- `IS_NOT_NULL`：UNKNOWN → null；否则 `value != null`。
- `COMPARISON` 求值顺序（**顺序本身可观测**）：
  1. 求左操作数闭包；若 UNKNOWN → 返回 `null`（不查右）。
  2. 求右操作数：`node.rightString === true` → 常量 `node.right`；否则闭包；若 UNKNOWN → 返回 `null`。
  3. 任一侧 `== null` → `false`。
  4. `!isEqOp && (typeof lv === 'string' || typeof rv === 'string')` → `false`。
  5. switch 同 §2.2.1（`>` `<` `>=` `<=` `==`/`=` `!=` strict；`default` false）。

  顺序后果（fixture 必含）：
  - `platform > missing`，`knownKeys={platform}`，`factors={platform:'flap'}`：左 known，右 UNKNOWN → **`null`**（不是在步骤 4 直接 false）。
  - `platform > missing` 但 `knownKeys` 含 `missing` 且因子表无该键 → 右 known value=undefined → 步骤 3 nullish → `false`（与 `evaluate` 一致）。
  - `platform > 'flap'` 且 `platform` 不在 `knownKeys` → 左 UNKNOWN → `null`（即使右字面量 known）。
  - `platform > 'flap'` 且 `platform` known → 左/右 known → 字符串非等值 → `false`。
- `_evaluateNodeTri` / `_getOperandTri` 是编译前的等价递归实现，**语义完全相同**；`_test_fa_backtest_speedups` E1 用 800 随机构造（含 null/undefined/negative/字符串/随机 knownKeys）断言 `evaluateTri(ast, f, k)` 与 `_evaluateNodeTri(ast, f, k)` 逐例 `Object.is` 相同。Rust 建议保留一个未编译递归参考实现或测试专用 oracle 做交叉对拍，但生产编译路径与递归路径必须一致。

实测三值示例：

| 条件 | factors | knownKeys | 结果 |
|---|---|---|---|
| `a >= 1` | `{a:1}` | `{a}` | true |
| `missing > 1` | `{}` | `{}` | null |
| `missing IS NULL` | `{}` | `{}` | null |
| `missing IS NOT NULL` | `{}` | `{}` | null |
| `missing > 1 AND a < 0` | `{a:1}` | `{a}` | false（U∧F=F，右求值） |
| `a < 0 AND missing > 1` | `{a:1}` | `{a}` | false（短路右不求值） |
| `missing > 1 AND a >= 1` | `{a:1}` | `{a}` | null |
| `missing > 1 OR a >= 1` | `{a:1}` | `{a}` | true（U∨T=T） |
| `a >= 1 OR missing > 1` | `{a:1}` | `{a}` | true（短路） |
| `missing > 1 OR a < 0` | `{a:1}` | `{a}` | null |
| `(missing > 1 OR a < 0) AND b == 2` | `{a:1,b:2}` | `{a,b}` | null |
| `c > 1` | `{c:null}` | `{c}` | false |
| `c IS NULL` | `{c:null}` | `{c}` | true |
| `c IS NOT NULL` | `{c:null}` | `{c}` | false |
| `c > 1` | `{c:null}` | `{}` | null |
| `c IS NULL` | `{c:null}` | `{}` | null |
| `a > 1` | `{a:1}` | `null` | false（同 evaluate） |
| `missing IS NULL` | `{}` | `null` | true（knownKeys null = 全 known，缺键=undefined） |
| `missing IS NULL` | `{}` | `{a}` | null |
| `a > 1` | `{}` | `{a}` | false（known 但值缺失→undefined→nullish false） |
| `a IS NULL` | `{}` | `{a}` | true |
| `platform != 'flap'` | `{platform:'flap'}` | `{platform}` | false |
| `platform == 'flap'` | `{platform:'flap'}` | `{platform}` | true |
| `platform > 'a'` | `{platform:'flap'}` | `{platform}` | false |
| `platform > missing` | `{platform:'flap'}` | `{platform}` | null |
| `a >= 1` | `{a:1}` | `{}` | null（因子操作数不在 knownKeys） |
| `1 == 1` | `{}` | `{}` | true（数值字面量绕过 knownKeys） |
| `null`（AST 传入 null） | `{}` | `{}` | false |
| `{type:'NOPE'}` | `{}` | `{}` | false |
| `1 == 2 AND x > 1` | `null`(factorResults 为 null) | `null` | false（短路不求值右） |
| `1 == 1 AND x > 1` | `null` | `null` | TypeError（与 evaluate 同） |

#### 2.3.4 编译闭包与缓存语义（`_compileTriOperand` / `_compileTriNode`）

- AST 对象首次进入 `evaluateTri` 时编译为纯闭包树并存入实例 `_triCompiled`（WeakMap，键为 AST 对象身份）；之后同一 AST 对象重复求值零重编译、零 AST 遍历、零 `{known,value}` 对象分配（T234 回测提速第四批）。
- 等价性要求：**编译闭包与递归 `_evaluateNodeTri` 对所有输入（含 null factorResults、null knownKeys、缺失键、NaN/Infinity、字符串因子、未知节点）返回 `Object.is` 相同**。
- 闭包不缓存求值结果；每调用重新读 `factorResults`（因子值可变）。
- `evaluateTri` 传字符串每次走 `parseCondition`（同实例缓存命中同一 AST → 编译缓存命中）；`clearCache()` 后新 AST 对象会重新编译，旧闭包随 AST 被 GC（WeakMap 不阻止回收）。
- 生产侧 `StrategyEngine` 在 `loadStrategies` 时已把 `strategy.condition` 存为 AST，因此 `mayTrigger` 每次传 AST，稳定命中编译缓存。

### 2.4 `validateCondition(ast, availableFactorIds = new Set())`

- **输入必须是 AST**：函数不解析字符串。传入字符串/数字/任意无 `.type` 值不会报错，直接 `{valid:true, errors:[]}`（JS-only 行为，见 OPEN-QUESTION-8 裁定）。
- `availableFactorIds` 默认 `new Set()`：省略或显式传 `undefined`（JS 默认参数生效）→ `new Set()`；**显式传 `null` 不是省略**：遇到 IS 系或非数值比较操作数时调用 `.has` 抛 `TypeError: Cannot read properties of null (reading 'has')`（§1.5.1 T4）。纯数值比较 `1 == 1` 因 `leftIsNumber`/`rightIsNumber` 为 true 使 `&&` 短路、不调用 `.has`，故 `validateCondition(parseCondition('1 == 1'), null)` 实测返回 `{valid:true, errors:[]}`（fixture 必含）。
- `availableFactorIds` 为非 Set 且无 `.has`（数组等）→ `TypeError: availableFactorIds.has is not a function`（§1.5.1 T5；`validateCondition(parseCondition('a > 1'), ['a'])` 实测抛出）。`availableFactorIds.has` / `node.operand` 等用**原始值**（`Set(['true']).has(true)` false；`IS_NULL` operand 为非字符串时用 `String(operand)` 拼错误（`未知因子: 5`/`未知因子: `（空数组）/`未知因子: [object Map]`）。
- 遍历（DFS，左后右，不提前退出；所有 errors 全量收集）：
  - `if (!node) return;`
  - `AND`/`OR`：先 `validateNode(node.left)` 再 `validateNode(node.right)`。
  - `IS_NULL`/`IS_NOT_NULL`：`if (!availableFactorIds.has(node.operand)) errors.push('未知因子: ' + node.operand)`。（2026-10-03 hg55 事故防线：IS NULL operand 也校验，防 `X >= 55 OR X IS NULL` 写错名恒真。）
  - `COMPARISON`：
    ```js
    const leftIsNumber = !isNaN(parseFloat(node.left));
    const rightIsNumber = !isNaN(parseFloat(node.right));
    if (!leftIsNumber && !availableFactorIds.has(node.left)) errors.push(`未知因子: ${node.left}`);
    if (node.rightString !== true && !rightIsNumber && !availableFactorIds.has(node.right))
      errors.push(`未知因子: ${node.right}`);
    ```
  - 其它 type：忽略。
- 关键边界：
  - 数值判定用 `parseFloat`（§2.1.1）：`12abc`、`Infinity`、`1e` 被视为数值而跳过；`NaN`/`abc` 视为因子名。
  - 左操作数即使是数字字面量（解析器允许 `1 == 1` 左 `"1"`）也被 `leftIsNumber` 跳过校验。
  - `rightString === true` 跳过右侧校验（哪怕右侧内容是 `"5"` 或 `"foo bar"`）；手构 AST `rightString: 1` 不跳过。
  - 不校验 operator 合法性、不校验 AST 结构完整性（如缺 right 时 `parseFloat(undefined)`=NaN，会报 `未知因子: undefined`）。
  - 同一未知键出现两次会 push 两条 error；顺序 = DFS 顺序；格式固定 `未知因子: <key>`（JS 模板字符串，数字/undefined 转字符串）。
- 返回 `{ valid: errors.length === 0, errors }`；`errors` 是数组（顺序稳定）。

示例：
- `validateCondition(parseCondition('zzz IS NULL'), new Set())` → `{valid:false, errors:['未知因子: zzz']}`；传 `Set(['zzz'])` → `{valid:true, errors:[]}`。
- `validateCondition(parseCondition('a == 1 AND b != c AND d == \'5\''), Set(['a','b','d']))` → `{valid:false, errors:['未知因子: c']}`（`'5'` 因 rightString 跳过）。
- `validateCondition(parseCondition('1 == 1'), new Set())` → valid true（两侧均数值）。
- `validateCondition('unknownVar > 1', new Set())` → valid true（字符串未解析；调用方必须先 parse）。

### 2.5 `collectFactorKeys(condition)`（静态方法）

```js
const out = new Set();
let ast = condition;
if (typeof condition === 'string') ast = new ConditionEvaluator().parseCondition(condition); // 语法错直接 throw
const isNumericLiteral = (v) => {
  if (v == null) return false;
  const s = String(v).trim();
  return s !== '' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s);
};
walk(node):
  if (!node) return;
  if (node.type === 'AND' || node.type === 'OR') { walk(node.left); walk(node.right); return; }
  if (node.type === 'IS_NULL' || node.type === 'IS_NOT_NULL') {
    if (node.operand != null) out.add(String(node.operand)); return;
  }
  if (node.type === 'COMPARISON') {
    if (node.left != null) out.add(String(node.left));
    if (node.rightString !== true && node.right != null && !isNumericLiteral(node.right))
      out.add(String(node.right));
  }
if (ast && ast.type) walk(ast);
return out;
```

契约与边界：

- 字符串输入：内部新建 `ConditionEvaluator` 解析（**不共享实例缓存**）；空串抛 `'条件表达式必须是字符串'`；语法错抛对应解析错误（**不 catch**）。
- 非字符串：直接当作 AST；falsy 或 `ast.type` falsy（数字、数组、空对象等）→ 返回空 Set；未知 type 被忽略。
- **左操作数无条件收集**（只要 `!= null`），包括数字字面量左（`'1 == 1'` → `{'1'}`；`'1 == 1 AND a > 2'` → `{'1','a'}`）。这是实现事实，与 `validateCondition` 跳过数值左不同。
- 右操作数收集条件：`rightString !== true` ∧ `right != null` ∧ `!isNumericLiteral(right)`。因此：
  - 字符串字面量（`'flap'`）不收集；
  - 数值正则命中（`1`、`-0.5`、`1e-3`、`1e+3`、`.5`、`1.`、`+1`）不收集；
  - `12abc`、`Infinity`、`NaN`、`0x10`、`1_0` 正则不命中 → **会被收集为因子键**（尽管求值侧把 `12abc`/`Infinity` 当字面量）；非 ASCII 数字 `"１２"`/`"١"` 也因 ASCII `\d` 不命中被收集（§2.1.2）；
  - 数值字面量 AST 手构右值：`'+1'`/`'1e+3'`/`' 1'`/`'1 '`/`'-0'`/`'+0'` 经 `String(v).trim()` 后命中正则 → 不收集；`rightString: true` 一律不收集（即使内容 `'foo'`）；`rightString: 1` 不跳过（`'foo'` 被收集）；右值非字符串 `5`/`true`/`[]`：`5`→`"5"` 命中不收集；`true`→`"true"` 不命中→收集 `"true"`；`[]`→`String([])=""` 空串不命中→收集 `""`（实测 `collectFactorKeys({type:'COMPARISON',operator:'>',left:[],right:[1,2]})` → `Set(['','1,2'])`）；`right: null`/`undefined` 因 `node.right != null` 门不收集（`left` 同）；
  - 右因子名（`g == h` 的 `h`）收集。
- `IS_NULL`/`IS_NOT_NULL` 的 operand：非 null/undefined 即收集（`String(operand)`，数字 `5` → `"5"`，`new Map()` → `"[object Map]"`，`[]` → `""`）；operand 缺失/null/undefined 不收集。
- 手构字段 `null`/`undefined` 不收集（`node.left != null` / `node.right != null`）；`{type:'IS_NULL'}` 缺 operand → 空；`{type:'AND'}` 缺左右 → 空；输入 `{}`/`[]`/`123`/`null` → 空 Set。
- 手构 AST 缺字段安全：`{type:'COMPARISON', operator:'>', left:'a'}` → `{'a'}`；`{type:'IS_NULL'}` → 空；`{type:'AND'}` → 空。
- 返回 Set 去重；fixture 建议按排序数组比较（集合语义，顺序非契约）。

单测锚点（`_test_backtest_trigger_factor_subset` A1/A2）：
- `"a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2 AND e IS NOT NULL AND f > -0.5 AND g == h"` → `{'a','b','c','d','e','f','g','h'}`。
- AST 输入与字符串输入同键集。

### 2.6 `extractBuyRangeFromCondition(condition)` / `_walkBuyRange(node)`

#### 2.6.1 入口契约

```js
static extractBuyRangeFromCondition(condition) {
  if (!condition) return null;                        // '' , 0, false, null, undefined, NaN 等 falsy
  try {
    const ast = typeof condition === 'string'
      ? new ConditionEvaluator().parseCondition(condition)  // 每次新建实例，不共享缓存
      : (condition.type ? condition : null);
    if (!ast) return null;
    return ConditionEvaluator._walkBuyRange(ast);
  } catch {
    return null;                                        // 语法错/运行错 → fail-open 不过滤
  }
}
```

- 字符串：解析错误一律吞掉返回 `null`（fail-open 方向：不过滤）。
- 非字符串：将 `condition.type` 为真值的对象视为 AST；无 `.type`（普通对象/数组/数字/布尔等）→ `null`（不抛错）。注意 `true` 是 truthy，访问 `true.type` 得 undefined → null；`NaN` falsy 提前返回 null。
- 返回对象字段：`minAgeMinutes?: number` / `maxAgeMinutes?: number`。**字段缺省 ≠ 0**：缺省表示无界（消费端填 `-Infinity` / `+Infinity`）；下界绝不能填 0（发现墙钟锚晚于链上首 tick，负 age 真实存在——2026-10-12 perf 臂事故）。
- 返回值可能为 `{}`（完全无约束但两侧均非 null 的 OR 包络，如 `age > 1 OR age < 2`），**不是 null**；消费端 FA 会归一为 `[-Inf, +Inf]` 等价不过滤。`extractBuyRangeFromCondition('age > 1 OR age < 2')` → `{}`。

#### 2.6.2 `_walkBuyRange` 逐分支

| 节点 | 算法 | 示例 → 结果 |
|---|---|---|
| falsy | `null` | `_walk(null)` → null |
| `AND` | `l=_walk(left); r=_walk(right);` 若都不存在 → null；仅一侧 → 返回该侧；两侧都有：合并键集 `{minAgeMinutes,maxAgeMinutes}`，`min` 取 `Math.max`（收紧下界），`max` 取 `Math.min`（收紧上界）；只输出非 nullish 值 | `age >= 1.33 AND age <= 30 AND volume > 5` → `{minAgeMinutes:1.33,maxAgeMinutes:30}`；`(age > 1 AND x < 2) AND age < 5` → `{minAgeMinutes:1,maxAgeMinutes:5}`；`age < 30 AND (buyVolumeBnb >= 5 OR age < 45)` → `{maxAgeMinutes:30}`（OR 单侧无约束返回 null，AND 忽略之）；`age > 1 AND (buyVolumeBnb >= 5 OR age < 45)` → `{minAgeMinutes:1}` |
| `OR` | `l=_walk(left); r=_walk(right);` **任一为 null → 返回 null**（该 OR 对任意 age 可能真）；两侧都有：`lo=Math.min(l.min ?? -Inf, r.min ?? -Inf)`，`hi=Math.max(l.max ?? Inf, r.max ?? Inf)`；仅当 `Number.isFinite(lo)` 写 `minAgeMinutes`；仅当 finite 写 `maxAgeMinutes`；返回对象（可为 `{}`） | `tokenAgeSec < 90 OR age < 5` → `{maxAgeMinutes:5}`；`(tokenAgeSec < 90 OR (tradeCount >= 25 AND tokenAgeSec < 600)) AND marketCap < 20000` → `{maxAgeMinutes:10}`；`age > 1 OR age < 2` → `{}`；`age > 1 OR volume > 5` → null |
| `COMPARISON` | `const num = Number(node.right)`；若 `!Number.isFinite(num)` → null；`left === 'age'`：`<`/`<=` → `{maxAgeMinutes:num}`，`>`/`>=` → `{minAgeMinutes:num}`；`left === 'tokenAgeSec'`：同运算符但值 `num / 60`（JS f64 除法）；其它 left 或运算符（`==`/`=`/`!=`）→ null | `age > 1.2` → `{minAgeMinutes:1.2}`；`age < 3`/`age <= 3` → `{maxAgeMinutes:3}`；`age > -2` → `{minAgeMinutes:-2}`；`tokenAgeSec < 90` → `{maxAgeMinutes:1.5}`；`tokenAgeSec <= 120` → `{maxAgeMinutes:2}`；`tokenAgeSec > 30` → `{minAgeMinutes:0.5}`；`tokenAgeSec < 100` → `{maxAgeMinutes:1.6666666666666667}`；`age > 1e-3` → `{minAgeMinutes:0.001}`；`age < ''` → `{maxAgeMinutes:0}`；`age == 2` → null；`age > abc` → null；`volume < 5` → null |
| `IS_NULL` / `IS_NOT_NULL` / 未知 type | null | `age IS NOT NULL` → null；`a IS NULL` → null |

数值转换 `Number(node.right)` 与 `parseFloat` 的差异（§2.1.1 / §2.1.3）在本函数同样生效：

- `age < '3'`（字符串字面量 AST：`right:'3', rightString:true`）：`Number('3')=3` → `{maxAgeMinutes:3}`（**尽管求值侧 `age < '3'` 恒 false**；实现不做 rightString 判断，见 OPEN-QUESTION-4）。
- `age < 'abc'` → `Number` NaN → null；`age < ' 3 '` → 3；`age < ''`（字符串输入或 AST）→ `Number('')=0` → `{maxAgeMinutes:0}`；`tokenAgeSec < '90'` → `{maxAgeMinutes:1.5}`；`age < '-0'` → `{maxAgeMinutes:-0}`（数值等价 0）。
- `age < 1e+3`（字符串输入）解析器丢 `+3` 得 AST `right:'1e'` → `Number('1e')=NaN` → null；`age < 1e-3` / `1E-3` → 0.001；`age < 1E-3` → `{maxAgeMinutes:0.001}`。
- 右操作数因子（`age < limit`）→ `Number('limit')` NaN → null。
- **手构 AST 右值实测（fixture 必含）**：`right: 3`（number）→ `{maxAgeMinutes:3}`；`right: true` → `Number(true)=1` → `{maxAgeMinutes:1}`；`right: null` → `Number(null)=0` → `{maxAgeMinutes:0}`；`right: undefined` → NaN → null；`right: []` → `Number([])=0` → `{maxAgeMinutes:0}`；`right: [5]` → 5；`right: {}` → NaN → null；`right: '3', rightString: 1` → `{maxAgeMinutes:3}`（`rightString` 非 `===true` 也不影响，extract 根本不读 rightString）。
- **AND/OR 包络实测（fixture 必含）**：`age > 1 OR age < 2` → `{}`；`age > 1 OR volume > 5` → null；`(age > 1 OR age < 2) AND age < 5` → `{maxAgeMinutes:5}`；`(age > 1 OR age < 2) AND volume > 5` → `{}`（l=`{}` truthy；r=null 时 AND 返回 l，即 `{}`）；`volume > 5 AND (age > 1 OR age < 2)` → `{}`；`age < 5 AND (age > 1 OR age < 2)` → `{maxAgeMinutes:5}`；`age > 1 AND (buyVolumeBnb >= 5 OR age < 45)` → `{minAgeMinutes:1}`；`age < 30 AND (buyVolumeBnb >= 5 OR age < 45)` → `{maxAgeMinutes:30}`；`age > 1 AND age < 2 OR age > 5` → `{minAgeMinutes:1}`（OR 包络 `[1,2] ∪ [5,∞)` → 只保留 finite 下界 1）；`age > 1 OR age < 2 AND age < 5` → `{}`（AND 优先）；`tokenAgeSec < 90 AND (holderTrendGrowthRatio >= 55 OR holderTrendGrowthRatio IS NULL)` → `{maxAgeMinutes:1.5}`。
- **返回类型（Rust 实现规则）**：`Option<AgeRange>`，`AgeRange { min_age_minutes: Option<f64>, max_age_minutes: Option<f64> }`；序列化省略 `None` 键；`{}` = `Some(AgeRange{None,None})`，失败/无约束 = `None`（null）——二者不可混同（OPEN-14）。

#### 2.6.3 FA 消费契约（preFilter 边界安全，供 `richer-fa` 对拍）

`FourMemeFactorAggregator.setPreFilter(ranges)`：

- `!ranges` 或空数组 → 清除过滤（`_preFilter = null`）。
- 非数组包装为单元素数组；每项归一：`{minAgeMinutes: r.minAgeMinutes ?? -Infinity, maxAgeMinutes: r.maxAgeMinutes ?? Infinity}`（仅 nullish 用默认值；`0` 保留 `0`；`NaN` 保留会导致比较恒 false/行为异常——本模块不会产出）。
- 跳过判定（`shouldSkipTickBuild` / `_buildFactorMap` 同式）：
  ```js
  const age = state.createdAtMs ? (now - state.createdAtMs) / 60000 : 0; // 分钟
  const inAnyRange = ranges.some(r => !(age < r.minAgeMinutes || age > r.maxAgeMinutes));
  if (!inAnyRange) { _preFilterSkipped++; return null; }
  ```
  - 区间含端点：`age == min` 或 `age == max` **不跳过**（把 `<`/`<=` 边界交回 condition 评估，保证不漏买）。
  - 出界严格：`age < min` 或 `age > max` 才不包含；缺键上界/下界由 `-Infinity`/`+Infinity` 兜底（负 age 永不因缺下界被跳过）。
  - 持仓票（`_positions.size > 0`）永不跳过；未注入 preFilter 不跳过。
  - 进入条件评估前被跳过 ⇔ condition 在该 age 下恒 false（安全边界验证见 `_test_live_prefilter_parity` B1-B4）。

### 2.7 `evaluateWithScore(condition, factorResults)`

```js
const ast = this.parseCondition(condition);   // 仅接受字符串；AST/非字符串 → throw '条件表达式必须是字符串'
const leaves = _extractLeafConditions(ast);   // DFS 左→右收集 COMPARISON；排除 IS_NULL / IS_NOT_NULL
if (leaves.length === 0) return 0;
let satisfied = 0;
for (const cond of leaves) {
  try { if (this._evaluateComparison(cond, factorResults)) satisfied++; } catch (e) { /* 视为不满足 */ }
}
return (satisfied / leaves.length) * 100;
```

- 叶子口径：仅 `COMPARISON`；`IS NULL`/`IS NOT NULL` 不计入分子也不计入分母；`AND`/`OR` 只递归拼接叶子（不按 OR 语义短路，逐叶计满足率）。
- 叶子评估异常（如 `factorResults` 为 null 且叶子需查因子）被吞掉，按不满足；`parseCondition` 的语法/类型错**不被吞**，直接 throw。
- 空叶子（如 `'a IS NULL'`、`{type:'AND',left:null,right:null}`）→ `0`。
- 返回值是 JS Number（可能非整数，如 2/3 → 66.66666666666666；fixture 浮点 tolerance 1e-9）。
- 实测：
  - `evaluateWithScore('a IS NULL AND b > 1', {a:1,b:2})` → `100`（只有 1 个叶子 `b>1` 且满足；`a IS NULL` 不参与）。
  - `evaluateWithScore('a IS NULL', {a:null})` → `0`（0 叶子）。
  - `evaluateWithScore('a > 1 OR b > 1', {a:0,b:0})` → `0`；两叶都真 → `100`。
  - `evaluateWithScore('1 == 1', null)` → `100`（无因子查找）；`evaluateWithScore('a > 1', null)` → `0`（叶子 TypeError 被吞）。
  - `evaluateWithScore(parseCondition('a > 1'), ...)` → `条件表达式必须是字符串`。
- 当前 `src/`、`scripts/`、`test/` 均无调用方（仅保留 API 完整性；迁移时必须保留并配 fixture，见 OPEN-QUESTION-9）。

### 2.8 缓存、纯度、时钟与并发

- **无时钟依赖**：本模块不读 `Date.now()`/`Math.random()`；全部纯函数（除实例缓存）。
- `_cache`: `Map<string, AST>`；键 = `trim()` 后的原文；实例级；无淘汰；`clearCache()` 只清它。
- `_triCompiled`: `WeakMap<object, function>`；AST 对象身份为键；`clearCache()` 不清；AST 被释放后自动回收。
- AST 对象是**按引用共享的不可变对象**（缓存命中返回同一引用）。生产代码不修改 AST；若调用方在缓存后修改 AST，`evaluate` 会看到修改而 `evaluateTri` 编译闭包保持旧值（见 OPEN-QUESTION-12）。Rust 建议 AST 不可变（`Arc<Ast>`），缓存编译形态挂在 AST 包装/独立缓存。
- 求值无副作用、可重入；并发只读同一 AST/因子表安全（JS 单线程；Rust 可通过 `Arc` 共享只读 AST，解析/编译缓存需线程安全或每线程实例，语义无差别）。

---

## 3. 最小输入→输出示例与对拍 fixture 清单

### 3.1 最小示例汇总（全部已与 JS 实测核对）

#### 3.1.1 解析 / AST

| # | 输入 | 输出 / 抛错 |
|---|---|---|
| P1 | `age > 1` | `{"type":"COMPARISON","operator":">","left":"age","right":"1"}` |
| P2 | `platform != 'flap'` | `{"type":"COMPARISON","operator":"!=","left":"platform","right":"flap","rightString":true}` |
| P3 | `a = 3` | `{"type":"COMPARISON","operator":"=","left":"a","right":"3"}` |
| P4 | `holders IS NULL` | `{"type":"IS_NULL","operand":"holders"}` |
| P5 | `a is not null` | `{"type":"IS_NOT_NULL","operand":"a"}` |
| P6 | `x ISNULL` | `{"type":"IS_NULL","operand":"x"}` |
| P7 | `x IS NOTNULL` | `{"type":"IS_NOT_NULL","operand":"x"}` |
| P8 | `(a > 1 OR b IS NULL) AND c == 'flap'` | 见 §1.4 |
| P9 | `a > 1 OR b > 2 AND c > 3` | 见 §1.4（AND 优先） |
| P10 | `(a > 1) AND (b > 2) OR c > 3` | `OR(AND(a>1,b>2), c>3)` |
| P11 | `a > 1 garbage` | 仅 `a > 1`（尾部忽略） |
| P12 | `(a > 1) junk` | 仅 `a > 1` |
| P13 | `a > 1)` | 仅 `a > 1` |
| P14 | `a > 1 ORb == 2` | `OR(a>1, b==2)`（无词边界） |
| P15 | `a > 1 ANDb == 2` | `AND(a>1, b==2)` |
| P16 | `a > 1e+3` | `{"type":"COMPARISON","operator":">","left":"a","right":"1e"}`（`+3` 丢弃） |
| P17 | `a > 1E-3` | `right:"1E-3"` |
| P18 | `a > -0.5` | `right:"-0.5"` |
| P19 | `a == ''` | `{"...","right":"","rightString":true}` |
| P20 | `a.b.c >= 2` | `left:"a.b.c"` |
| P21 | `  a > 1  ` | 同 P1；缓存键 `a > 1` |
| P22 | 同字符串两次 parse | 返回同一 AST 引用（`===`） |

#### 3.1.2 求值 / 三值 / 校验 / 收集 / 提取 / 评分

见 §2.2–2.7 表（全部为最小固定用例，直接作为 fixture 初始集）。补关键反例：

| 类别 | 用例 | 期望 |
|---|---|---|
| evaluate | `a > 1` / `{a:1}` | false（严格 `<`） |
| evaluate | `a >= 1` / `{a:1}` | true（含恰线） |
| evaluate | `age < 30 AND tokenAgeSec < 90` / `{age:1.2,tokenAgeSec:72}` | true |
| evaluate | `sinceFirstTradeSec > 45` / `{sinceFirstTradeSec:null}` | false |
| evaluate | `riseLegAmplPct >= 7` / `{riseLegAmplPct:'7'}` | false（字符串） |
| evaluate | `riseLegAmplPct >= 7` / `{riseLegAmplPct:NaN}` | false |
| evaluate | `curBlockSellBundleDump == 0` / `{curBlockSellBundleDump:false}` | false（严格 ===） |
| evaluate | `cheatGrade IS NULL OR cheatGrade == 0` / `{cheatGrade:null}` | true（NULL 臂） |
| evaluateTri | `a >= 1` / `{a:1}` / `{}` | null（因子键不被 knownKeys 认） |
| evaluateTri | `a >= 1` / `{a:1}` / null | true |
| evaluateTri | `1 == 1` / `{}` / `{}` | true（字面量） |
| evaluateTri | `c IS NULL` / `{c:null}` / `{c}` | true |
| evaluateTri | `missing IS NULL` / `{}` / `{a}` | null |
| validate | `unknownVar > 1` 传字符串（未 parse） | `{valid:true, errors:[]}`（OPEN-QUESTION-8） |
| validate | `zzz IS NULL` / `Set()` | `{valid:false, errors:['未知因子: zzz']}` |
| validate | `a == '5'` / `Set(['a'])` | `{valid:true, errors:[]}`（rightString 跳过） |
| collect | `1 == 1` | `{'1'}` |
| collect | `d == 12abc AND e == Infinity` | `{'d','12abc','e','Infinity'}` |
| collect | `'a >'`（字符串语法错） | 抛 `期望右操作数` |
| collect | `null` / `123` | 空 Set |
| extract | `tokenAgeSec < 90 OR age < 5` | `{maxAgeMinutes:5}` |
| extract | `age < 30 AND (buyVolumeBnb >= 5 OR age < 45)` | `{maxAgeMinutes:30}` |
| extract | `tokenAgeSec < 90 AND (holderTrendGrowthRatio >= 55 OR holderTrendGrowthRatio IS NULL)` | `{maxAgeMinutes:1.5}`（e50 事故形状） |
| extract | `age > 1 OR age < 2` | `{}`（非 null） |
| extract | `age > 1 OR volume > 5` | null |
| extract | `(age > 1 OR age < 2) AND age < 5` | `{maxAgeMinutes:5}` |
| extract | `age < '3'`（字符串条件，解析为 rightString AST） | `{maxAgeMinutes:3}`（OPEN-QUESTION-4） |
| extract | `age < ''` | `{maxAgeMinutes:0}`（`Number('')=0`；OPEN-QUESTION-4） |
| extract | `age < abc` / `age < 1e+3` | null |
| extract | `''` / `null` / `123` / `true` / `[]` / `{}` / `NaN` | null |
| extract | `age IS NOT NULL` | null |
| score | `a IS NULL AND b > 1` / `{a:1,b:2}` | 100 |
| score | `a > 1 OR b > 1` / `{a:0,b:0}` | 0 |
| score | `a IS NULL` / `{a:null}` | 0 |
| score | `a > 1` / null | 0（叶子异常吞掉） |
| score | `1 == 1` / null | 100 |
| score | AST 入参 | 抛 `条件表达式必须是字符串` |

### 3.2 建议 fixture 目录与 schema

建议路径：`rust/fixtures/strategy/conditions/`。

因为标准 JSON 不能表示 `NaN` / `±Infinity` / `-0` / JS `undefined` / `Map` / `Set` / 抛错，定义统一编码协议（**Lead 裁定，冻结为 schemaVersion 1**；fixture loader 按此解码为 JS/Rust 值；对比器 `scripts/rust-parity/compare.cjs` 与 `rust/crates/richer-core/src/compare.rs` 只吃标准 JSON，**不需要扩展数值语义**——这些编码在 fixture 的输入/期望中以普通嵌套对象/字符串出现，输出侧也不出现裸非有限数）：

| 编码 | 含义 | 解码规则（JS oracle / Rust harness 各自实现同协议） |
|---|---|---|
| `{"$jsNumber":"NaN"}` / `"Infinity"` / `"-Infinity"` / `"-0"` | JS 特殊数值 | 分别解码为 `NaN` / `+Inf` / `-Inf` / `-0.0`；其它字符串值 = schema 错（fail-fast） |
| `{"$jsUndefined":true}` | JS `undefined` | 解码为 `undefined`（对象属性值位置 = 显式 `undefined` 自有键，不同于缺键；入参位置 = `undefined`） |
| `{"$jsMap":[[k,v],...]}` | JS `Map` | 按插入序构造 `Map`；`k`/`v` 各自递归按本协议解码（键保留 JS 类型）；对象/数组身份键 JSON 不能表达（需 `$jsRef`，T1 不引入；身份键用例标 `jsOnly`） |
| `{"$jsSet":[v,...]}` | JS `Set` | 按数组顺序构造 `Set`；元素递归解码；仅用于 `knownKeys`/`availableFactorIds` |
| `{"$jsThrow":{"name":"Error"\|"TypeError","message":"<exact JS Error.message>"}}` | 期望抛错（输出侧） | JS oracle 捕获异常后产出该对象；Rust 侧把 `Err(e)` 编码为 `{"$jsThrow":{"name":e.name(),"message":e.message()}}`；对比器逐字比较 `name` 与 `message` 字符串 |

- **Rust 错误 Display/message 契约**：Rust 错误类型的 message 必须与 JS `Error.message` **逐字一致**（含 8 条解析错误、`条件表达式必须是字符串`、`未知因子: <key>`、以及 §1.5.1 的 T1–T7 TypeError 文案）。fixture 里的 `$jsThrow.message` 由 JS oracle 在基线 Node（23.4.0）录制；Rust 构造对应错误时输出同字面串。任何 V8 版本变化须重录并更新 Rust 文案（见 §1.5.1）。
- **对比语义**：`$jsThrow`/`$jsNumber` 在 `expect` 中是普通 JSON 对象 → `compare.cjs` 按其通用对象比较（键序无关、字符串/布尔逐位、数字容差）；**不需要也不允许**给 compare 增加特殊分支或 NaN 对比规则。输入侧的特殊编码只由 fixture loader 解码为真实 JS/Rust 值，不进入 compare。
- **非有限输出**：本模块合法输出（AST/布尔/分数/范围/校验）均不含裸 NaN/Infinity（`extract` 用 `Number.isFinite` 过滤，`score` 有限，`evaluate` 布尔）；若将来新增输出含非有限数，统一输出 `{"$jsNumber":...}` 编码，禁止裸 NaN/Infinity（JSON 无法表达）。
- 缺失字段 ≠ null 的对拍：期望对象用键存在性表达（compare 区分缺失与 null）；`extract` 结果中缺省键不得写成 `null`；`{}` 与 `null` 分别用 `{}` 与 `null`。

统一 case 结构（各文件可裁剪字段；`seed`/`sourceTest` 可选）：

```json
{
  "schemaVersion": 1,
  "module": "richer-strategy.condition-evaluator",
  "baselineCommit": "093732b3...",
  "group": "parse-ast",
  "cases": [
    {
      "id": "CE-PARSE-001",
      "input": {"condition": "age > 1", "conditionKind": "string"},
      "expect": {"ast": {"type": "COMPARISON", "operator": ">", "left": "age", "right": "1"}}
    },
    {
      "id": "CE-PERR-001",
      "input": {"condition": "a ==", "conditionKind": "string"},
      "expect": {"$jsThrow": {"name": "Error", "message": "期望右操作数"}}
    },
    {
      "id": "CE-EVAL-001",
      "input": {
        "condition": "a > 1",
        "conditionKind": "string",
        "factors": {"a": 1}
      },
      "expect": {"value": false}
    },
    {
      "id": "CE-EVAL-002",
      "input": {
        "condition": "a > 1",
        "conditionKind": "string",
        "factors": {"a": {"$jsNumber": "NaN"}}
      },
      "expect": {"value": false}
    },
    {
      "id": "CE-TRI-001",
      "input": {
        "condition": "missing > 1 AND a < 0",
        "conditionKind": "string",
        "factors": {"a": 1},
        "knownKeys": {"$jsSet": ["a"]}
      },
      "expect": {"tri": false}
    },
    {
      "id": "CE-TRI-002",
      "input": {
        "condition": "a > 1",
        "conditionKind": "string",
        "factors": {"a": 2},
        "knownKeys": ["a"]
      },
      "jsOnly": true,
      "expect": {"$jsThrow": {"name": "TypeError", "message": "knownKeys.has is not a function"}}
    },
    {
      "id": "CE-VALIDATE-001",
      "input": {"condition": "a == 1 AND b != c", "conditionKind": "string", "availableFactorIds": {"$jsSet": ["a", "b"]}},
      "expect": {"valid": false, "errors": ["未知因子: c"]}
    },
    {
      "id": "CE-VALIDATE-002",
      "input": {"condition": "a > 1", "conditionKind": "string", "availableFactorIds": null},
      "expect": {"$jsThrow": {"name": "TypeError", "message": "Cannot read properties of null (reading 'has')"}}
    },
    {
      "id": "CE-COLLECT-001",
      "input": {"condition": "a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2", "conditionKind": "string"},
      "expect": {"keys": ["a", "b", "c", "d"]}
    },
    {
      "id": "CE-EXTRACT-001",
      "input": {"condition": "tokenAgeSec < 90 OR age < 5", "conditionKind": "string"},
      "expect": {"range": {"maxAgeMinutes": 5}}
    },
    {
      "id": "CE-SCORE-001",
      "input": {"condition": "a IS NULL AND b > 1", "conditionKind": "string", "factors": {"a": 1, "b": 2}},
      "expect": {"score": 100}
    }
  ]
}
```

各操作输入形态约定（schema v1）：
- `condition` + `conditionKind`：
  - `"string"`：`condition` 为 JSON 字符串，按 JS 字符串传入（覆盖 `parseCondition`/`evaluate`/`evaluateTri`/`collectFactorKeys`/`extractBuyRangeFromCondition`/`evaluateWithScore`）。
  - `"ast"`：`condition` 为手构 AST 对象（字段内可嵌 `$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsSet`/数组/对象），以 JS 对象形态传入（不经 `parseCondition`；`evaluateWithScore` 传 `"ast"` 期望抛 `条件表达式必须是字符串`）。
  - `"raw"`：`condition`（或字段 `value`）为任意解码 JS 值（`""`、`"   "`、`0`、`false`、`null`、`{"$jsUndefined":true}`、`{"$jsNumber":"NaN"}`、`123`、`{}`、`[]`），原样传入（覆盖 parseCondition 非字符串拒绝、evaluate/collect/extract 非字符串输入、字符串未解析的 validate）。缺省 `conditionKind` 时按 `typeof condition === 'string' ? "string" : "ast"` 推断，但显式标注优先。
- `factors`：缺省 → JS `undefined`；`null` → null；普通 JSON 对象 → JS 普通对象（含原型链；键值为 `$jsUndefined` 时保留自有键且值 `undefined`）；`{"$jsMap":[[k,v],...]}` → JS Map；其它原始值 → 原样。
- `knownKeys`：缺省或 `null` → JS `null`；`{"$jsSet":[...]}` → JS Set；`{"$jsUndefined":true}` → undefined；其它（`["a"]`、`5`、`"a"`、`{}`）→ 原样 JS 值（TypeError/falsy 测试）。
- `availableFactorIds`：缺省 → 不传（JS 默认 `new Set()`）；`{"$jsUndefined":true}` → `undefined`（默认参数生效）；`{"$jsSet":[...]}` → Set；`null` → null；其它（数组等）→ 原样（TypeError 测试）。
- 期望键：`ast` / `value` / `tri` / `valid`+`errors` / `keys`（排序数组，集合语义）/ `range`（键存在性；`{}` 保留）/ `score`（数字，容差 1e-9）/ `$jsThrow`。期望抛错**只允许** `$jsThrow` 形态（不再用 `throw`/`messageContains`）。`jsOnly: true` 标记 Rust 强类型 API 无法表达、仅记录 JS 行为的用例（如 `validateCondition(字符串)`、非 Set `availableFactorIds`、Object 原型链键、Map 身份键）。
- 浮点比较按 README：abs/rel ≤ 1e-9；布尔/字符串/数组顺序/键存在性逐位；`2/3` 等分数以 `66.66666666666666` 录制并容差比较。

#### 3.2.1 fixture 增补清单（QA 预审要求，研发前录制）

- `parse-ast.json`：P1..P22 + Q-LEX-1..13 + `a > .5`、`a > 1.`、`a > -0.5`、`a > 1e-3`、`a > 1E-3`、`a == ''`、`a == ' x '`、`a == 'x\ny'`、`a == '\\''`（无转义截断）、`a > -1-2`、`1 == 1`、`a.b.c`；非字符串 `raw` 入参 `''`/`'   '`(string)/`0`/`false`/`null`/`undefined`（`$jsUndefined`）/NaN/`123`/`{}`/`[]`/`new String('a > 1')`（对象不可 JSON 表达则录 `jsOnly` 或省略）；缓存语义（Rust 单测：同字符串含前后空白返回同一 `Arc`、`clearCache()` 后重新解析）。
- `parse-errors.json`：8 条错误各 ≥1 例 + §1.5 错误优先级表 12 行全量 + `a IS NOT`/`a IS`/`a >`/`a`。
- `eval-comparisons.json` / `eval-logic.json`：§2.2 全部真值表逐行 + `{a: undefined}`（`$jsUndefined`）与缺键对照（Object 与 `$jsMap` 两种形态）；手构 AST `right` 为 number 1、bool true、null、undefined、`[]`；`rightString` 省略/`false`/`0`/`1`/`true`；`operator:"~"`/缺 operator；`left` 为 number 5/bool true/array/object；`operand` 为 5/true；`node` 为 null/undefined/0/''/false/123/`{type:'NOPE'}`/`{type:'AND'}`；短路与异常（`1==2 AND x>1` with null → false；`1==1 AND x>1` with null → `$jsThrow` T1；OR 对称；`IS NULL` with null factors → T1）；Map 路径（`$jsMap`）与 Object 路径对照（含非字符串键 §2.1.4）。
- `tri-kleene.json`：§2.3 所有示例；`knownKeys` 为 null/缺省/`$jsSet:[]`/部分子集/含未在 factors 的键/含值为 `$jsUndefined` 的键/原始数组（T3）/数字（T3）；`evaluateTri(123,..)`、`{type:'X'}`、`null`、`undefined` AST；`rightString` 常量不被 knownKeys 过滤；`platform > missing` 顺序后果 4 例；`c > 1` `{c:null}` known/unknown 组合；`1==2 AND x>1` null factors 短路；`Set(['true'])` vs `Set([true])` 与手构 operand true。
- `tri-compiled-parity.json`：复用 `_test_fa_backtest_speedups` E1 的 800 随机帧（种子 5150，6 条件；含 null/undefined/negative/字符串/随机 knownKeys），期望由 JS 录制 `{tri, refTri}` 并断言与 `_evaluateNodeTri` `Object.is` 相同；Rust 双路径一致。
- `validate.json`：重复未知键（顺序、条数）；未知 operand 的 IS NULL；手构缺 right（`未知因子: undefined`）；operand number 5（`未知因子: 5`）/数组（`未知因子: `）/对象（`未知因子: [object Object]`）/Map（`未知因子: [object Map]`）；`availableFactorIds` null（T4）/数组（T5）/`undefined`（默认 Set）；非 AST 入参（字符串/null/123/{} → `{valid:true}`，`jsOnly`）；`rightString:1` 不跳过 vs `rightString:true` 跳过；`a == '5'`/`a == 'foo bar'`；`1==1` with null（短路线不抛）。
- `collect-keys.json`：`1 == 1`；`d == 12abc AND e == Infinity`；`a == 0x10`；`a == 1_0`；AST 右 `'+1'`/`'1e+3'`（不收集）与字符串解析 `a == 1e+3`（right `'1e'` → 收集）；`a == .5`/`1.`；左操作数数字；手构 AST 字段 null/undefined/true/5/array/object/Map；`{type:'IS_NULL'}` 缺 operand；`{}`/`[]`/123/null；字符串语法错 `$jsThrow`；`conditionKind:"ast"`；非 ASCII 数字 `"１２"`/`"١"` 被收集；结果按排序数组比较。
- `extract-range.json`：全部 28 个非空 pointType + 6 个 sellPointType + 62 pack legs + 1 条 premise.confirmCondition + `marketMakerBuyTypeCondition()`/`notMarketMakerBuyTypeCondition()` 的提取期望（由 JS 录制）；手构 AST：`right` number 3 / true / null / undefined / `[]` / `[5]` / `{}`；`rightString:true` 的 `age < '3'`、`age < 'abc'`、`age < ' 3 '`、`age < ''`、`age < '-0'`；`tokenAgeSec < '90'`；`age =`/`==`/`!=`；`age <=`/`>=`；OR/AND 包络（§2.6.2 全部实测例）；`age < 1e+3`→null、`age < 1e-3`→0.001；`true`/NaN/数组/对象/`{}`/123/字符串语法错→null；`{}` vs null vs `{minAgeMinutes:0}` 键存在性逐位断言。
- `score.json`：§2.7 全部示例 + 多叶 AND/OR 满足率（OR 不短路逐叶计）+ 仅 IS NULL 叶→0 + 叶子异常吞掉 + 非字符串（AST/null/123/{}）→ `$jsThrow` `条件表达式必须是字符串` + `2/3` 精度容差。
- `real-pointtypes.json` / `real-sellpointtypes.json` / `real-pack-legs.json`：每个条件至少 6 类帧：satisfying、单子句边界翻转（恰线/±ε）、每个引用键 null、缺键、数值子句字符串值（`'7'`）、NaN；期望全部由 JS oracle 录制并写 `baselineCommit`，不得手写。
- **新增 `real-premise-confirm.json`**：7 类型共用 1 条 confirmCondition 文本（§3.3-4）；含满足/失配/缺键/字符串 `boughtByPointType` 帧。
- **新增 `market-maker-types.json`**：`marketMakerBuyTypeCondition()`（662 字符）与 `notMarketMakerBuyTypeCondition()`（13 项 `!=`）文本的 parse/collect/extract/evaluate 帧（含全部 13 个做市类型名、null、非做市类型、恰等值）。
- `real-premise`/`market-maker`/`sellpointtypes` 源文本都**不在** `pointtype-arm-matrix.json` 中（矩阵只存 pointType 的 `id/active/label/condition/policy`）；由 §3.3 的可重跑提取命令从源码取，矩阵需由 `extract-matrix.cjs` 补字段（见 §3.3）。

### 3.3 必须覆盖的真实条件语料与 inactive 开启清单

对拍语料（每个条件至少：`parse` AST + `validateCondition`(490 键) + `collectFactorKeys`(排序数组) + `extractBuyRangeFromCondition`(含缺键 vs null) + `evaluate`/`evaluateTri` 正/负/边界因子帧）：

1. **全部 29 个 pointType**（`pointtype-arm-matrix.json` → `pointTypes[]`；`normal.condition=null` 跳过 → **28 条非空 condition 字符串**；11 active + **18 inactive 全部包含**）：
   - inactive 清单（18）：`downtrend_recovery_reentry`、`stall_recovery_reentry`、`famous_holder_cold_pit`、`strongbacker_solo_dance`、`suspected_weak_zhuang`、`smart_money_trend_climb`、`steady_trend_climb`、`market_maker_low_pit`、`mm_early_organic_absorption`、`mm_early_sellpoint_block`、`mm_early_sellpoint_famous`、`mm_early_sellpoint_peakcap`、`mm_early_sellpoint_effective_buy`、`mm_early_absorption_rebound`、`late_pit_shakeout_reclaim`、`unfired_low_activity`、`high_hold_retail`、`early_sell_absorption_rebound`。
   - 带 `premise` 的类型（7，见第 4 条）：`mm_early_confirm`、`mm_early_sellpoint`（active），`mm_early_sellpoint_block`、`mm_early_sellpoint_famous`、`mm_early_sellpoint_peakcap`、`mm_early_sellpoint_effective_buy`、`mm_early_absorption_rebound`（inactive）。
   - **临时开启对拍方式**（不得改注册表默认值）：Rust 侧只用条件字符串，不读 `active`；`richer-analysis` 的 `classifyPointType` / `effectivePointTypeActive` 对拍时传 `effectivePointTypeActive({ [id]: true })`。若走引擎/实验，则实验配置临时 `--point-types` 激活（仅测试配置，不提交）。对应 JS 单测已逐类型做的模式见 `test/_test_*`（例如 `_test_high_hold_rise_leg_condition.cjs`、`_test_mm_breakdown_low_point.cjs` 等）。
   - inactive 类型对语法覆盖价值：`downtrend_recovery_reentry`/`stall_recovery_reentry`（长字符串 OR 链 + IS NULL + 括号）；`suspected_weak_zhuang`/`smart_money_trend_climb`/`steady_trend_climb`（负阈值 + IS NULL OR + 嵌套括号）；`unfired_low_activity`/`high_hold_retail`/`market_maker_low_pit`（`IS NULL` 嵌套 OR 豁免臂）；`late_pit_shakeout_reclaim`（双侧 age）；`mm_early_sellpoint_*` 等（负阈值 AND）。
   - 提取区间实测（可作 fixture 期望，全部为 null 或单/双边；基线 PT333 形状）：
     - `downtrend_recovery_reentry`/`stall_recovery_reentry`/`unfired_low_activity` → `null`（OR 含非 age/IS NULL 臂）
     - `famous_holder_cold_pit` → `{minAgeMinutes:2.6666666666666665}`
     - `strongbacker_solo_dance` → `{minAgeMinutes:0.25}`
     - `suspected_weak_zhuang`/`smart_money_trend_climb`/`steady_trend_climb` → `{minAgeMinutes:1}`
     - `market_maker_rhythm_pit`/`market_maker_regular_pit`/`mm_early_organic_momentum`/`high_momentum_cool_turnover`/`mm_early_organic_absorption`/`market_maker_low_pit` → `{minAgeMinutes:0.05}`
     - `mm_early_sellpoint_block`/`_famous`/`_peakcap`/`_effective_buy`/`mm_early_absorption_rebound`/`mm_early_sellpoint`/`mm_early_confirm`/`early_sell_absorption_rebound` → `{minAgeMinutes:0.06666666666666667}`
     - `late_pit_shakeout_reclaim` → `{minAgeMinutes:1.5,maxAgeMinutes:7}`
     - `market_maker_late_pit` → `{minAgeMinutes:2,maxAgeMinutes:7.5}`
     - `quiet_hold_low_turnover` → `{minAgeMinutes:5}`
     - `high_hold_retail` → `{minAgeMinutes:3}`
     - `epr_absorption`/`early_pullback_hold_refined` → `{minAgeMinutes:0.75,maxAgeMinutes:20}`
   - 因子帧要求：每个类型至少 `satisfying`（positive）、单个子句边界翻转（negative）、每个引用键 `null` 与缺键（fail-closed）、数值子句的字符串值（`'7'`）与 `NaN`；期望全部由 JS oracle 录制。可复用各 `_test_*` 内已有 GOOD 帧。

2. **全部 7 个 sellPointType 条件**（`SELL_POINT_TYPES[i].condition?.()`，基线 SPT8；`normal` 为 null 跳过）：`market_maker_loss`、`mega_cap`（含 13 项做市买入类型 `OR` 字符串等值链）、`ultra_cap`（`marketCap >= 27`）、`high_cap`（`>= 13.4`）、`mid_cap`（`>= 8.1`）、`low_cap`（`>= 6`）。全部 active，但内容包含字符串等值 + 长 OR + 负数；建议独立 fixture `real-sellpointtypes.json`，帧含每个做市类型名与 `null`/非做市类型名、恰线值。注意矩阵 `sellPointTypes` 不含 condition 全文，fixture 生成器需从 `sell-point-type-router.js` 读取（或运行 JS require 录制；条件文本是函数返回值）。

3. **策略包腿条件（`scripts/deploy-trading-strategy.cjs` → `PACK_DEFINITION`，基线 v185：buyLegs 22 + sellLegs 40 = 62 条）**：全部纳入 `real-pack-legs.json`；已实测 62 条全部 parse 成功、对 490 键 validate 全 valid、collect/extract 可计算。覆盖：`IS NULL` 15 条、单引号字符串 12 条（全为 `==`/`!=`，无字符串关系比较）、负阈值 22 条、括号 20、OR 20；无科学计数法/无点号标识符/无 `NOT`。提取范围（buy legs 22 条实测）：P20 `{minAgeMinutes:0.05}`、P21 `{minAgeMinutes:0.05}`、P22 `{minAgeMinutes:0.25}`、P23 `{minAgeMinutes:0.25}`、P24 `{minAgeMinutes:0.05}`、P25 `{minAgeMinutes:0.05}`、P26 `{minAgeMinutes:0.05}`、P27 `{minAgeMinutes:3}`、P28 `{minAgeMinutes:0.06666666666666667}`、P29 `{minAgeMinutes:0.06666666666666667}`、P30 `{minAgeMinutes:0.75,maxAgeMinutes:20}`、P31 `{minAgeMinutes:2,maxAgeMinutes:7.5}`、P32 `{minAgeMinutes:1.5,maxAgeMinutes:7}`、P33 `{minAgeMinutes:0.75,maxAgeMinutes:20}`、P34 `{minAgeMinutes:0.75,maxAgeMinutes:20}`、P35–P40 各 `{minAgeMinutes:0.06666666666666667}`、P41 `{minAgeMinutes:0.05}`；sell 腿 40 条中仅 `highProfitNoBackingExit` 提取到 `{minAgeMinutes:0.5}`，其余 39 条 null。若主包版本演进，fixture 必须按 baseline commit 重新录制并在 spec/台账登记指向新基线的更新，不得以旧期望硬编码。

4. **`premise.confirmCondition`（7 个类型，去重 1 条文本）**：`point-type-router.js` 中 `MM_EARLY_CONFIRM_CONDITION`（290 字符）被 7 个类型的 `premise.confirmCondition` 引用：`mm_early_sellpoint_block`、`mm_early_sellpoint_famous`、`mm_early_sellpoint_peakcap`、`mm_early_sellpoint_effective_buy`、`mm_early_absorption_rebound`、`mm_early_sellpoint`、`mm_early_confirm`；同时经 `assertPointTypesValid` 启动防线调用 `parseCondition` + `validateCondition`（`point-type-router.js` L1580-1584）并由 `entry-premise` 消费。完整文本（需进 `real-premise-confirm.json`）：
   ```
   tokenAgeSec >= 3 AND actTotalBnb >= 2.1 AND tradesPerSecSinceLaunch >= 1.3 AND blockGapLe1Pct16 >= 75 AND bundle2WalletBnbSharePct >= 60 AND firstBlockBuySupplyPct < 25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 75 AND currentVsLaunchPct <= 300 AND tradedBlkCount <= 70
   ```
   实测：对 490 键 `validateCondition` 全 valid；`extractBuyRangeFromCondition` = `{minAgeMinutes:0.05}`。**`pointtype-arm-matrix.json` 暂未含 `premise`**（`pointTypes[]` 仅 `id/active/label/condition/policy`）——须二选一：扩展 `scripts/rust-parity/extract-matrix.cjs` 把 `premise.confirmCondition`（及第 5 条 `sellPointTypes[].condition`、`marketMaker`）写入矩阵后重生成；或在 fixture 生成器中直接从源码 require 取（二者必行其一；本 spec 已列出 7 类型与全文作为当前真相）。

5. **`market-maker-types.js` 条件生成器（两个都要）**：
   - `marketMakerBuyTypeCondition()`（662 字符，生成 `boughtByPointType == '<MM类型>' OR ...` 的 13 类型 OR 链；被 pointType/sellPointType 模板与 P22/P23 回补腿引用）→ 进 `market-maker-types.json`，`extract` = null，validate 490 键全 valid。
   - `notMarketMakerBuyTypeCondition()`（实测 13 项 `boughtByPointType != '<MM类型>' AND ...` 链；同样被回补腿引用）→ 同文件，`extract` = null，validate 490 键全 valid。
   - 13 个做市类型名以 `MARKET_MAKER_BUY_TYPES` 为真源（当前：`market_maker_rhythm_pit`、`mm_early_organic_momentum`、`high_momentum_cool_turnover`、`market_maker_regular_pit`、`mm_early_confirm`、`mm_early_sellpoint_block`、`market_maker_late_pit`、`mm_early_sellpoint_famous`、`mm_early_sellpoint_peakcap`、`mm_early_sellpoint_effective_buy`、`mm_early_absorption_rebound`、`mm_early_sellpoint`、`mm_early_organic_absorption`）。

6. **可重跑提取命令 / 脚本建议**（不依赖矩阵，直接 `require()` 源码；fixture 录制器建议落为 `scripts/rust-parity/extract-condition-corpus.cjs`）：
   ```bash
   node -e "
   const R = require('./src/market-analysis/point-type-router.js');
   const S = require('./src/market-analysis/sell-point-type-router.js');
   const M = require('./src/market-analysis/market-maker-types.js');
   const out = {
     pointTypes: R.POINT_TYPES.map(t => ({ id: t.id, active: !!t.active, condition: typeof t.condition === 'string' ? t.condition : null,
       confirmCondition: t.premise && t.premise.confirmCondition || null })),
     sellPointTypes: S.SELL_POINT_TYPES.map(t => ({ id: t.id, active: !!t.active, condition: (t.condition && t.condition()) || null })),
     premiseConfirmDistinct: [...new Set(R.POINT_TYPES.filter(t => t.premise && t.premise.confirmCondition).map(t => t.premise.confirmCondition))],
     marketMaker: { types: M.MARKET_MAKER_BUY_TYPES, buyCondition: M.marketMakerBuyTypeCondition(), notBuyCondition: M.notMarketMakerBuyTypeCondition() },
   };
   console.log(JSON.stringify(out));
   " > /tmp/condition-corpus.json
   ```
   实测输出核对：pointTypes 29（28 条非空 condition；7 条带 confirmCondition；去重 1 条）；sellPointTypes 7（6 条非空 condition，`normal` null）；marketMaker types 13。

7. **其它真实条件字符串来源**：
   - `StrategyLibraryService.validateLegs` 的 8 类条件字段（`condition`、`narrativeCallCondition`、`narrativePrefetchCondition`、`narrativeTriggerCondition`、`cheatCheckCondition`、`preBuyCheckCondition`、`repeatBuyCheckCondition`、`gmgnCheckCondition`）对应键集校验（主 `condition` 用 FA 490 键；preBuy 用 `PreBuyCheckService.getConditionFactorKeys()`；gmgn 用 `GmgnRiskCheckService.getConditionFactorKeys()`）。本模块只需保证同一 AST 校验行为；键集由各 crate 提供。
   - 单测中出现的所有条件字符串（尤其是 `_test_prebuy_known_factor_short_circuit` 的 `COND_REAL` / `COND_PF`、`_test_token_age_sec`、`_test_launch_bundle_factors` Q/R/U/Y/Z、`_test_epr_absorption*` 等）可直接收进 `edge-string-conditions.json`。

8. **gate arm 边界（Lead 裁定，OPEN-15 已决）**：`pointtype-arm-matrix.json.gateArms.codes` 的 **119 个门臂代码**是 `src/market-analysis/factor-pre-buy-check.js`（及 responders）内的**代码谓词函数**，不是 ConditionEvaluator 可解析的表达式字符串（实测 `factor-pre-buy-check.js` 不 require ConditionEvaluator）。**因此不纳入 T1 fixture**，归 `richer-analysis`（M3）的责任范围，M3 spec/fixture 必须逐臂 100% 覆盖；`policyMissingFromGateArms` 8 个名字（`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster`）在 M3 台账登记归属。**T1 fixture 的验收范围 = 全部 pointType（28 条 condition + 7 条 premise.confirmCondition）+ 7 sellPointType（6 条 condition）+ 62 pack 腿 condition + marketMaker buy/notBuy + 附属条件字符串 + 随机合法/非法表达式 fuzz**；不含 gate arm 谓词。

### 3.4 差分 fuzz 要求（`scripts/rust-parity/fuzz.cjs` 接入）

- 至少 **10,000 例**随机表达式；生成器须覆盖：
  1. 合法表达式：随机原子（比较/IS NULL/IS NOT NULL）、随机括号、AND/OR 大小写混写、左结合长链、负/小数/指数（含 `1e-3`、`1e+3` 截断、`1e+`/`1e-`、`1.`、`.5`）、字符串字面量（含空串、含空格、未转义引号内容）、因子名（含点号、下划线、数字开头、`12abc`、`Infinity`、`0x10`、`1_0`、非 ASCII 数字等歧义 token）、右操作数因子、`=` 别名。
  2. 非法表达式：缺操作数/运算符/右操作数/引号/括号、尾部垃圾、词边界粘连、`!`/`++`/双引号/`===`/`!==` 等。
  3. 语义差分：对每个可解析表达式，随机抽取 0..8 个因子键（从 490 键 + 合成键中选），值域覆盖 `null`、`undefined`/缺失、`NaN`、`±Infinity`、`-0`、`0`、`1`、`-1`、小数、大数、布尔 `true/false`、字符串（`'flap'`、`'fourmeme'`、`'7'`、`''`、`'abc'`、pointType 名）；随机 `knownKeys` ∈ {null, 空集 `$jsSet:[]`, 随机子集}`。
  4. 每例比对：`parseCondition`（AST 或 `$jsThrow`）、`validateCondition`、`collectFactorKeys`、`extractBuyRangeFromCondition`、`evaluate`、`evaluateTri`（`true/false/null`）、以及 `evaluateWithScore`（仅合法字符串）；**另加 `evaluateTri` 与 `_evaluateNodeTri` 的随机递归对拍维度**（每帧双算断言 `Object.is`）。遇 `null` factorResults 的 TypeError 用例单列，期望同样用 `$jsThrow` 编码（Rust 必须逐字一致，见 §1.5.1）。
- 生成器必须可复现（固定 seed，写进 fixture metadata）；fuzz 失败样例自动落 `rust/fixtures/strategy/conditions/fuzz-regressions.json`（含 seed/case/最小反例）。`scripts/rust-parity/fuzz.cjs` 目前仍是 M0 占位（`NOT_READY M0`，exit 2），须先实现 JS oracle 驱动 + Rust 回放器。
- **深度与长度上限（OPEN-11 裁定）**：生成器限制嵌套深度 ≤ 16~32、平铺 AND/OR 链项数 ≤ 64、总节点数 ≤ 256，避免 JS 递归栈溢出产生 RangeError 非语义差异；Rust 实现侧不加静默深度上限（求值/校验/收集用显式栈迭代实现，不因深链栈溢出；若设安全上限须 ≥1024 嵌套 / ≥100k 链且仅作为防 abort 护栏并登记 divergence，不得静默拒绝合法条件）。
- 对拍比较按 README 与 §3.2：布尔/字符串/数组顺序/结构逐位，浮点 abs/rel ≤1e-9；`extract` 对象键存在性逐位（`{}` vs `null` 区分；`{minAgeMinutes:0}` vs `{}` 区分）；特殊值/错误编码按 §3.2（`$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsSet`/`$jsThrow`）。

### 3.5 建议 Rust 单测名与 fixture id 映射

| fixture 文件 | Rust 单测（建议） | 关键 id 前缀 |
|---|---|---|
| `parse-ast.json` | `condition_parse_ast_matches_oracle` | `CE-PARSE-*` |
| `parse-errors.json` | `condition_parse_errors_exact_messages` | `CE-PERR-*` |
| `eval-comparisons.json` | `condition_evaluate_comparison_matrix` | `CE-CMP-*` |
| `eval-logic.json` | `condition_evaluate_logic_short_circuit` | `CE-LOG-*` |
| `tri-kleene.json` | `condition_evaluate_tri_kleene_and_known_keys` | `CE-TRI-*` |
| `tri-compiled-parity.json` | `condition_tri_compiled_equals_recursive_oracle` | `CE-TRI-EQ-*` |
| `validate.json` | `condition_validate_factor_and_null_operand` | `CE-VAL-*` |
| `collect-keys.json` | `condition_collect_factor_keys` | `CE-KEY-*` |
| `extract-range.json` | `condition_extract_buy_range_walk` | `CE-RNG-*` |
| `score.json` | `condition_evaluate_with_score` | `CE-SCR-*` |
| `real-pointtypes.json` | `condition_matrix_pointtypes_all_including_inactive` | `CE-PT-*` |
| `real-sellpointtypes.json` | `condition_matrix_sellpointtypes` | `CE-SPT-*` |
| `real-premise-confirm.json` | `condition_premise_confirm_condition_text_and_eval` | `CE-PREM-*` |
| `market-maker-types.json` | `condition_market_maker_buy_type_conditions` | `CE-MMT-*` |
| `real-pack-legs.json` | `condition_pack_legs_baseline_v185` | `CE-LEG-*` |
| `fuzz-regressions.json` / fuzz run | `condition_fuzz_differential_10k`（parity 工具/集成） | `CE-FUZZ-*` |

---

## 4. 与 StrategyEngine 及其他消费方的接口契约

### 4.1 `StrategyEngine`（`src/strategies/StrategyEngine.js`）

| 位置 | 输入形态 | 错误处理 / 语义 |
|---|---|---|
| `constructor` (`StrategyEngine.js` L323) | 新建 `ConditionEvaluator` 实例（带 `_cache`/`_triCompiled`） | 单引擎实例共享缓存 |
| `loadStrategies` (`StrategyEngine.js` L345-471；parseCondition L389 附近) | `this._evaluator.parseCondition(config.condition)` → **存 AST 到 `strategy.condition`** | 解析错 throw（原样向上）；`conditionText: config.condition` 原文另存（T183a：`factor-sell-filter` 签名匹配需字符串） |
| `loadStrategies` (`StrategyEngine.js` L345-471) | `validateCondition(condition, availableFactorIds)`；`availableFactorIds` 由调用方 `getAvailableFactorIds()`（FA 490 键）传入 | 无效 → throw `策略[${id}] condition 引用未知因子: ${errors.join(', ')}——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动` |
| `loadStrategies` 附属字段 (`StrategyEngine.js` L404-471) | `preBuyCheckCondition`/`repeatBuyCheckCondition` → preBuy 键集；`narrativeCallCondition`/`narrativePrefetchCondition`/`narrativeTriggerCondition`/`cheatCheckCondition` → FA 键集；`gmgnCheckCondition` → gmgn 键集；`signalGate.recheckCondition` → FA 键集 | 逐字段 parse+validate，无效 throw（文案含字段名与 `引用未知因子`）；空串跳过。**这些字段在 strategy 对象里保存为原始字符串**（非 AST） |
| `evaluate(factors, token, ts, tokenData, actionFilter, opts)` (`StrategyEngine.js` L679-751) | `strategy.condition`（AST）→ `this._evaluator.evaluate(strategy.condition, factorResults)` | 逐条 eligible 策略评估；**不 try/catch**。`_isStrategyEligible`（动作过滤 / excludeStrategyIds / enabled / buyPhase first·repeat / maxExecutions / cooldownSec 虚拟时钟 timestamp）与 `mayTrigger` 共用；命中按 `priority` 取第一个 |
| `mayTrigger(factors, token, ts, tokenData, actionFilter, opts, knownKeys)` (`StrategyEngine.js` L752-777) | `evaluateTri(strategy.condition, factors, knownKeys)` | 任一 eligible 策略 `!== false` → true；全部确定 false → false；**评估异常 catch → true（安全侧，可能触发）**；过滤语义与 `evaluate` 共用 `_isStrategyEligible` |
| `evaluateCondition(condition, factors)` (`StrategyEngine.js` L778-790) | 任意条件**字符串**（如 narrativeCallCondition、recheckCondition 等）→ `!!evaluate(condition, factors)` | try/catch **fail-closed**：异常/语法错 `console.warn` 并返回 `false` |

**AST 缓存的坑（必修契约）**：
- `loadStrategies` 存的是 **AST 对象**，不是字符串。历史上 `BacktestEngine` preFilter 注入点曾写 `String(s.condition)`，把 AST 变成 `"[object Object]"` → 解析失败 → 提取恒 null（e50 `3fcea181` 事故，所有 preFilter 失效）。**Rust API 必须显式区分字符串 vs 已解析 AST，两个入口都支持**（例如 `ConditionInput::Raw(&str)` / `ConditionInput::Ast(&Ast)`，禁止任何隐式 `to_string()` 转换 AST）。
- `extractBuyRangeFromCondition` / `collectFactorKeys` 都必须接受 AST 直传（`strategy.condition`）；`parseCondition` 只接受字符串。
- 同一字符串前缀/空格差异命中原实例缓存同一 AST；`conditionText` 保留未 trim 原文，用于策略卖出过滤签名（`factor-sell-filter` 规范化空白后匹配）——迁移到 Rust 时 `StrategyLeg` 需同时保留 paraphrase/原文与 AST/编译缓存。

### 4.2 其他消费方（全部通过 public 或 `_evaluateNode` 依赖本模块）

| 消费方 | 调用 | 输入 | 错误/fail 方向 |
|---|---|---|---|
| `point-type-router.js` `_astOf` / `classifyPointType` | `parseCondition(type.condition)` + `evaluate(_astOf(type), factors)`；启动 `assertPointTypesValid` 用 `validateCondition(ast, factorKeys)` | 字符串（type.condition）缓存于模块 `_astCache`（by type.id）；`_astCache` 与 evaluator._cache 双缓存 | 解析/校验失败 → 启动 throw；分类 `evaluate(...) === true`；**不读 active**（active 由 `effectivePointTypeActive` 在调用前筛） |
| `sell-point-type-router.js` `_astOf` | 同理；condition 来自 `type.condition()` 文本，`_astCache` 键为文本 | 字符串 | 启动 validate throw；分类 `=== true` |
| `PreBuyCheckService` | `_safeEvaluate` → `evaluate(condition, context)`（try/catch → false, logger.error）；`_evaluateKnownFalseTerm` → `parseCondition(condText)`（catch → null）+ `_evaluateNode(term, known)`；`_diagnoseCondition` 先把 `&&`/`||` 还原为 `AND`/`OR` 再 `_safeEvaluate`；`getConditionFactorKeys`/`validateCondition` 分集 | 字符串（preBuy 条件/诊断段）与 AST 节点（拆项 term） | 主评估异常 fail-closed false；已知因子短路解析错 fail-open null（交给正常路径）；`_evaluateNode` 可能因 known 对象缺失键抛？外层无 catch（但 knownCtx 由同源构造） |
| `GmgnRiskCheckService.evaluateFactors` | `evaluator.parseCondition(cond)` + `evaluate(...) === true` | 字符串（gmgnCheckCondition） | 空条件/covered!=1 → fail-open；表达式异常 → **fail-closed 拒** `passed:false, evaluated:true, reason:gmgn_check_error(...)` |
| `entry-premise.js` | `parseCondition(p.confirmCondition)`（启动校验）/ `parseCondition(cond)` + `evaluate(ast, factors) === true` | 字符串→AST 缓存 | 异常按未确认/拒绝（入口由调用方兜） |
| `StrategyLibraryService.validateLegs` | `evaluator.validateCondition(evaluator.parseCondition(raw), keySet)`；8 类条件字段分集；另 `validatePack` | 字符串 | 收集 errors 返回 400/校验失败（不 throw 中断全部字段） |
| `AbstractTradingEngine._fpRetryLegConditionPasses` | `evaluate(strategy.condition [AST], factors) === true` | AST | try/catch → **false**（跳过本次重评，不烧预算） |
| `AbstractTradingEngine` recheckCondition | `parseCondition` → `evaluate` | 字符串 | catch → **false**（不重检），warn |
| `BacktestEngine` 触发子集/preFilter | `collectFactorKeys(_s.condition)`（AST）；`extractBuyRangeFromCondition(s.condition)`（AST直传） | AST | 触发键集构建；range null 不过滤；`collectFactorKeys` 遇坏 AST 不会抛（AST 已 parse）；preFilter 语义见 §2.6.3 |
| `PositionAnalysisService._evalExpression` | `evaluate(ast, factors)`（表达式过滤） | 字符串 parse 一次缓存于 service | 异常 catch → false；注意它构造的 factors 仅含数值/TPAAnalyzed/trigger_snapshot 字段，`verdict` 等字符串字段需用 UI 下拉（旧注释说仅数值，实际本模块支持字符串等值） |
| `factor-sell-filter` / `sell-gate-layer` | **不直接调用** ConditionEvaluator，但通过 `strategy.conditionText` 原文/子串匹配腿条件（`idleSecSinceLastSubstantialTick`、`chg5Pct >=`、`boughtByPointType ==` 等） | 字符串原文 | 强调 `conditionText` 原文必须保留；AST 重排/重格式化会破坏签名匹配 |

### 4.3 性能与编译缓存要求

- 任务卡目标：条件求值性能不低于 JS，目标 ≥ 2×（记录 benchmark 报告）。
- 必须保留的语义等价优化：
  1. **解析缓存**：同 evaluator 实例重复解析同一（trim 后）字符串零重解析；返回同一 AST（Rust 可返回 `Arc<Ast>`，`Arc::ptr_eq` 命中缓存；缓存命中不得克隆整棵 AST）。
  2. **三值编译缓存**：AST 首次 `evaluateTri` 编译为无分配闭包/紧凑指令，后续 `evaluateTri` 零 AST 遍历、零 `{known,value}` 临时对象分配；键查找 O(1)（`HashMap`/`HashSet`）。
  3. 二值 `evaluate` 也建议支持编译（可选，结果必须与递归一致）；至少不得比 JS 递归慢；若做编译缓存需与 `evaluateTri` 同款不可变 AST 语义。
  4. 短路必须保留（AND 左 false 不求右 / OR 左 true 不求右；Tri 对应短路按 §2.3.2），不仅是性能，也决定 null factorResults 是否抛错（§2.2.2）。
  5. `factorResults` 建议使用借用 map（`&HashMap<String, FactorValue>` / `&BTreeMap` / 只读 `FactorMap`），避免每次求值克隆 490 键因子表；`knownKeys: Option<&HashSet<String>>`。
  6. 不可变 AST + 缓存并发安全：同一 `ConditionEvaluator` 若跨线程共享，需 `Mutex<RwLock>`/`DashMap` 或 `OnceLock` 节点编译；也可提供每线程实例并共享 AG（Arc）AST 缓存；语义不要求缓存跨实例共享（JS 是每实例缓存 + 共享 `_triCompiled` 仅限本实例）。但性能目标下应避免 `evaluateTri` 每调用从字符串重新解析。
  7. 公开 API 不得改变 fail 方向：`Result` 显式返回错误，由调用方按 §4.2 选择 catch/fail-open/fail-closed；不要在底层把解析错误静默变成 false（那会破坏 `StrategyEngine.loadStrategies` fail-fast 与 PreBuy/诊断行为）。

### 4.4 停用模块字段与条件耦合

- 本模块本身不引用 narrative/gmgn/cheat/BP 字段；它只按因子表求值。停用模块（叙事、Jev、gang、GMGN 默认关服务）涉及的条件字符串仍可能出现于：
  - `active:false` pointType（如 `downtrend_recovery_reentry`/`stall_recovery_reentry` 含 `boughtByPointType` 字符串等值；`suspected_weak_zhuang` 等）。
  - 历史/策略库条件中的 `narrativeRating == 2 OR == 3`、`platform != 'flap'`、`gmgn*`、`cheat*` 等键。
- 对拍要求（README 第 5 条）：这些键在停用态按默认空值/缺键投影（如 `narrativeRating=null`、`narrativeCategory=null`、`gmgnRiskCovered=0` 等），求值结果必须与 JS 一致（fail-closed：null 比较 false；`IS NULL` 为真；缺键同 nullish 语义）。`ConditionEvaluator` 不负责默认值注入（由 FA / 各 service / PreBuy knownCtx 提供），但 fixture 必须包含这些键的 `null` / 缺失 / 字符串值组合，以验证迁移后停用字段对拍等价。

---

## 5. Lead 裁定（16 条 OPEN-QUESTION 全部已决，不再留悬空）

> 总原则（Lead 2026-12-24 裁定）：**默认严格逐位复刻 JS 行为、不修任何遗留**；任何收紧/修正必须由用户另行裁定并作为「JS→Rust 行为变更」登记 `divergence.json` 与台账，不得在 Rust 实现里静默“优化”。

1. **OPEN-1（EOF 不检查）— 保持**：Rust 解析器不检查 EOF，尾部残留静默忽略；`a > 1 garbage`/`a > 1)`/`(a > 1) junk` 进 `parse-ast.json`（P11–P13）。`validateCondition` 不因此拦（若引用键存在则通过）。
2. **OPEN-2（关键字无词边界/大小写）— 逐位复刻**：`OR`/`AND`/`IS`/`NULL` 大小写不敏感、无词边界；`ISNULL`/`IS NOTNULL` 合法；`ISNOT NULL` 报 `IS 后期望 NULL`。Q-LEX-2/3/4 入 fixture。
3. **OPEN-3（三套数值判定）— 分别实现，不得合并**：Rust 提供三个独立 helper：`js_parse_float`（`parseFloat`，规则 §2.1.1）、`js_numeric_literal_regex`（`collectFactorKeys` 正则，**ASCII `[0-9]`**，§2.1.2）、`js_number_parse`（`Number()`，§2.1.3）。保留全部反例 fixture（`12abc`/`Infinity`/`0x10`/`1_0`/`1e`/`1e+3`/全角与阿拉伯数字等）。不清理为单一严格数字文法。
4. **OPEN-4（extract 不看 rightString）— 保持**：`extractBuyRangeFromCondition` 继续用 `Number(node.right)`、不检查 `rightString`；`age < '3'` → `{maxAgeMinutes:3}`、`age < ''` → `{maxAgeMinutes:0}` 锁 fixture（方向安全：preFilter 只会更宽、不漏买）。
5. **OPEN-5（严格相等与布尔因子）— 逐位复刻**：`FactorValue` 必须区分 `Bool` 与 `Number`（禁止把 bool 归并成 0/1）；`==`/`=`/`!=` 用严格同类型同值（`false == 0` false、`'0' == 0` false）；关系运算 `>`/`<`/`>=`/`<=` 对 bool 隐式转 1/0（`true > 0` true）。补全 bool/string/num 真值表 fixture（§2.2 表）。
6. **OPEN-6（NaN 语义）— 保持 JS**：`NaN` 与任何值 `>`/`<`/`>=`/`<=` 为 false、`==`/`=` false、`!=` true、`IS NULL` false、`IS NOT NULL` true；入 fixture（含 `a != 3` with `{a:NaN}` → true）。
7. **OPEN-7（原型链查表）— 不支持原型链，显式 map**：Rust `FactorMap` 只做显式键查找，未插入键 = 缺失；不复刻 `Object.prototype`。fixture 规则：`$jsMap` 形态喂 `toString`/`constructor`/`valueOf`/`hasOwnProperty`/`__proto__` 必须与 JS 逐位一致（Map 无原型，Rust 必过）；普通 Object 形态喂这些键标 `jsOnly: true` 仅作 JS 行为记录（实测表见 §2.1.5）；`divergence.json` 记 `proto-chain-object-js-only`。`Map` 与 Object 在缺失键都返回 undefined；Rust 统一 `FactorMap`（但手构 AST 非字符串键的 Map/Object 差异见 §2.1.4，必须按 `JsValue` 复刻）。
8. **OPEN-8（validateCondition 不解析字符串）— Rust 强类型 + jsOnly 记录**：Rust API `validate_condition(&Ast, &FactorSet)` 只接受 AST（编译期杜绝字符串误用）；JS 的 `validateCondition('bad', set) → {valid:true}` / `null` / `123` 行为在 fixture 标 `jsOnly: true`，`divergence.json` 记 `validate-non-ast-returns-valid-js-only`。`availableFactorIds` 显式 null 的 TypeError 行为作为 Rust 错误路径保留（T4，若 API 允许 Option/null）。
9. **OPEN-9（evaluateWithScore 遗留）— 完整实现 + fixture**：保留完整语义（仅字符串入参；`_extractLeafConditions` 排除 IS NULL/IS NOT NULL；叶子异常吞掉；OR 不短路逐叶满足率）；不得改成按 AND/OR 逻辑或包含 IS NULL。覆盖 §2.7 全部示例 + 2/3 精度。
10. **OPEN-10（错误对比口径）— 用 `$jsThrow` 逐字比较**：统一期望编码 `{"$jsThrow":{"name":"Error"|"TypeError","message":"<exact JS Error.message>"}}`（§3.2）；**Rust 错误的 Display/message 必须与 JS message 逐字一致**（含 8 条解析错 + `条件表达式必须是字符串` + `未知因子: <key>` + T1–T7 TypeError 文案，§1.5.1），按字符串精确比较。`$jsThrow` 在 compare 里是普通嵌套对象，**不需要扩展 compare 数值语义**。JS oracle 在基线 Node 23.4.0 录制，V8 文案变化须重录并更新 Rust 文案。Rust 强类型 API 无法表达的 JS-only 入参（数组 availableFactorIds 等）标 `jsOnly: true`。
11. **OPEN-11（递归深度）— 不在 Rust 设静默硬上限**：求值/校验/收集/遍历用显式栈迭代实现，避免深链栈溢出；生产输入不受深度拒绝。fuzz 生成器限制嵌套 ≤16~32、平铺链 ≤64、总节点 ≤256（避免 JS oracle RangeError 造成非语义差异）。若将来必须加防 abort 护栏，阈值须 ≥1024 嵌套 / ≥100k 链并提前登记 `divergence.json`，不得静默拒绝合法条件。
12. **OPEN-12（AST 可变/编译缓存悬垂）— Rust AST 不可变**：`Arc<Ast>` 内部无 `&mut`；解析缓存返回同一 `Arc`（`Arc::ptr_eq`）；三值编译缓存按 `Arc` 身份（`Arc::as_ptr`，需保证 AST 存活期间指针稳定）或内容键；`clear_cache()` 只清解析缓存——JS 不清 `_triCompiled` 的悬垂类别在不可变 AST 下无可观测差异，登记 `mutable-ast-dangling-not-migrated`。**provider 不得接受可变 AST 修改；无 mutable-AST fixture**。
13. **OPEN-13（null/未知节点）— 保持 false**：`evaluate` / `evaluateTri` 对 `null`/`undefined`/falsy 节点、未知 `type`、非对象 AST 均返回 `false`（不是 null/UNKNOWN）。fixture 含 null/undefined/0/''/123/未知 type。
14. **OPEN-14（extract `{}` vs null）— 逐位保持**：键存在性语义不变；Rust 用 `Option<AgeRange>` 区分 `None`(null) 与 `Some(AgeRange{None,None})`(`{}`)；fixture 显式断言 `{}`、`null`、`{minAgeMinutes:0}` 三类及 AND/OR 混合（§2.6.2）。
15. **OPEN-15（gate arm 边界）— 已裁定，归 M3**：119 个 `GATE_ARM_CODES` 是 `factor-pre-buy-check.js` 代码谓词、不走 ConditionEvaluator；**不纳入 T1 fixture**，归 `richer-analysis`（M3）逐臂 100% 覆盖；8 个 `policyMissingFromGateArms` 名在 M3 台账登记归属（§3.3-8）。T1 fixture 范围 = 28 pointType condition + 7 premise.confirmCondition + 6 sellPointType condition + 62 pack legs + marketMaker buy/notBuy + 附属条件字符串 + 随机合法/非法 fuzz。
16. **OPEN-16（前端镜像解析器）— 不属 T1，M6 裁定**：`src/web/static/js/experiment_signals.js` 的前端解析器不在本模块范围；在 `divergence.json`/风险台账登记「前端镜像可能与 Rust 后端漂移（尾部垃圾/字符串等值/缺键语义）」；由 M6 spec 决定保留镜像或复刻 Rust/WASM。本 spec 不覆盖、不修改它。

---

## 附录 A：基线实测数据（供 fixture 录制对账，非契约）

- 基线 commit `093732b3`；`pointtype-arm-matrix.json` 生成时间 `2026-12-24T06:23:31.297Z`；版本 PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
- pointType 总数 29（active 11 / inactive 18），其中 `normal.condition = null`（无判据），实际有字符串条件 **28 条**；**7 个类型带 `premise.confirmCondition`**（`mm_early_confirm`、`mm_early_sellpoint`、`mm_early_sellpoint_block`、`mm_early_sellpoint_famous`、`mm_early_sellpoint_peakcap`、`mm_early_sellpoint_effective_buy`、`mm_early_absorption_rebound`；去重后 1 条 290 字符文本 = `MM_EARLY_CONFIRM_CONDITION`，`extract` = `{minAgeMinutes:0.05}`；**矩阵暂未含 premise**）。
- sellPointType 7 条全部 active；6 条有 condition 文本（`market_maker_loss`、`mega_cap`、`ultra_cap`、`high_cap`、`mid_cap`、`low_cap`），`normal` 为 null（文本取自 `SELL_POINT_TYPES[i].condition()`，不在矩阵中）。
- `market-maker-types.js`：`MARKET_MAKER_BUY_TYPES` 13 个；`marketMakerBuyTypeCondition()` 662 字符、`notMarketMakerBuyTypeCondition()` 13 项 `!=` 链，二者对 490 键 validate 全 valid、`extract` 均 null；均不在矩阵中。
- 主包 `PACK_DEFINITION`（`scripts/deploy-trading-strategy.cjs` 基线）：buyLegs 22 + sellLegs 40 = 62 条 condition；对矩阵 490 键 validate 0 错误；parse 0 错误。
- 提取器实测（pointTypes）见 §3.3 列表；对拍 fixture 录制时若矩阵/包变更，须以新 baseline 重录并在本文件/台账更新基线说明（不得手改期望）。
- 单测锚点（2026-12-24 基线实测；详见 §0.2 状态表）：`test/_test_fa_prefilter.cjs`、`test/_test_backtest_trigger_factor_subset.cjs`、`test/_test_fa_backtest_speedups.cjs`、`test/_test_token_age_sec.cjs`、`test/_test_prebuy_known_factor_short_circuit.cjs`、`test/_test_live_prefilter_parity.cjs`、`test/_test_precheck_diagnose_condition.cjs`、`test/_test_corrective_reentry.cjs`（**基线已有 4 条失败 D2/E2/E3/F1，非全绿 oracle**）、`test/_test_launch_bundle_factors.cjs`、`test/_test_high_hold_rise_leg_condition.cjs`、`test/_test_quiet_hold_low_turnover_type.cjs`、`test/_test_epr_absorption*.cjs`、`test/_test_sellpoint_cur_block_factors.cjs`、`test/_test_sellside_s2_legs.cjs` 等（全部零 DB 零网络；除注明者外实测全绿；期望一律由 JS oracle 录制，单测只作参考）。
