# richer-strategy · ConditionEvaluator 语义规格（M1-T1）

> 状态：spec 完稿，待 QA 预审 / rust-dev 实现
> 语义基线：`093732b3`（JS 冻结 tag `rust-migration-base-20261224`）
> JS 源：`src/strategies/ConditionEvaluator.js`（773 行，单文件，无外部依赖）
> 目标 crate：`richer-strategy`
> 台账条目：`docs/rust-migration/ledger.json` → `modules[id="strategy.condition-evaluator"]`
> 任务卡：`docs/rust-migration/tasks/M1-T1-condition-evaluator.md`

本文件是**可执行语义规格**：一切行为以 JS 代码逐行核对为准，不以注释或记忆代替。Rust 实现必须与 JS 逐位对拍（布尔/字符串/结构逐位一致，浮点 ≤ 1e-9；见 `docs/rust-migration/README.md` 对拍契约）。**本 spec 不修改任何策略语义**；JS 自身的遗留/歧义集中列在第 5 节 `OPEN-QUESTION`。

---

## 0. 范围

### 0.1 导出 API（全部 17 个方法，必须全部迁移）

| # | 方法 | 静态/实例 | 输入 | 输出 / 抛错 | 消费者 |
|---|---|---|---|---|---|
| 1 | `constructor()` | 实例 | — | 初始化 `_cache`(Map) / `_triCompiled`(WeakMap) | 所有调用方 |
| 2 | `parseCondition(condition)` | 实例 | 字符串 | AST；非字符串/空串/语法错 throw Error | StrategyEngine、router、preBuy、gmgn、entry-premise 等 |
| 3 | `collectFactorKeys(condition)` | 静态 | 字符串或 AST | `Set<string>`；字符串语法错 throw | BacktestEngine 触发因子子集（`_buyTriggerKeys`）、单测 |
| 4 | `extractBuyRangeFromCondition(condition)` | 静态 | 字符串或 AST（或任意值） | `{minAgeMinutes?,maxAgeMinutes?}` 或 `null`（失败 fail-open） | BacktestEngine / TradingEngine preFilter 注入、分析工具 |
| 5 | `_parseCondition(input)` | 实例（私有，外部未用） | 已 trim 字符串 | AST；语法错 throw | `parseCondition` |
| 6 | `validateCondition(ast, availableFactorIds = new Set())` | 实例 | AST + Set | `{valid:boolean, errors:string[]}`；显式传 `null` 会 TypeError | StrategyEngine.loadStrategies、StrategyLibraryService.validateLegs、pointType/sellPointType 启动防线 |
| 7 | `evaluate(condition, factorResults)` | 实例 | 字符串或 AST + Map/Object | `boolean`；字符串语法错 throw | StrategyEngine.evaluate/evaluateCondition、point-type-router、sell-point-type-router、PreBuyCheckService、entry-premise、gmgn、PositionAnalysisService、AbstractTradingEngine |
| 8 | `evaluateTri(condition, factorResults, knownKeys)` | 实例 | 字符串或 AST + Map/Object + Set/null | `true / false / null`（UNKNOWN）；字符串语法错 throw | StrategyEngine.mayTrigger（低成本三值预筛）、单测 |
| 9 | `_compileTriOperand(operand)` | 实例（私有，外部未用） | 操作数字符串 | 闭包 `(f,k) => value \| UNKNOWN` | `_compileTriNode` |
| 10 | `_compileTriNode(node)` | 实例（私有，外部未用） | AST 节点 | 闭包 `(f,k) => true \| false \| null` | `evaluateTri` |
| 11 | `_evaluateNodeTri(node, factorResults, knownKeys)` | 实例（私有） | AST 节点 + Map/Object + Set/null | `true \| false \| null` | **单测** `_test_fa_backtest_speedups` E1 以它为编译版 oracle；Rust 必须保留等价校验入口 |
| 12 | `_getOperandTri(operand, factorResults, knownKeys)` | 实例（私有，外部未用） | 操作数字符串 | `{known:boolean, value}` | `_evaluateNodeTri` |
| 13 | `_evaluateNode(node, factorResults)` | 实例（私有） | AST 节点 + Map/Object | `boolean` | **外部直接调用**：`PreBuyCheckService._evaluateKnownFalseTerm`（line 892）、`_test_anchor_tick_chain_order.cjs`（line 226） |
| 14 | `_evaluateComparison(node, factorResults)` | 实例（私有，外部未用） | COMPARISON 节点 | `boolean`（可能 TypeError） | `_evaluateNode`、`evaluateWithScore` |
| 15 | `_getOperandValue(operand, factorResults)` | 实例（私有，外部未用） | 操作数字符串 | 数值 / 因子值 / `undefined`（可能 TypeError） | `_evaluateNode`、`_evaluateComparison` |
| 16 | `evaluateWithScore(condition, factorResults)` | 实例 | 仅字符串 + Map/Object | `number`（0~100）；仅 `parseCondition` 错会 throw | 当前 `src/` 无调用方（仅 API 完整性/历史） |
| 17 | `_extractLeafConditions(node)` | 实例（私有，外部未用） | AST | `Array<COMPARISON>`（**排除 IS NULL / IS NOT NULL**） | `evaluateWithScore` |
| 18 | `clearCache()` | 实例 | — | 清空 `_cache`（**不清 `_triCompiled`**） | 无生产调用方，需保留 API |

> 注：表中 18 项（constructor + 17 methods）。Rust 中私有辅助函数可组织为模块内函数，但 **`_evaluateNode(node, factors)` 必须对其它 crate 可见**（PreBuyCheckService 直接调用），且 `evaluateTri` 的编译路径与递归 oracle 必须逐例等价。

### 0.2 矩阵 / 测试映射

- `docs/rust-migration/pointtype-arm-matrix.json`
  - `pointTypes`：29 条（active 11 / inactive 18）；**全部 `condition` 字符串均须进入本模块对拍语料**（inactive 不得裁剪，见 §3.3）。
  - `sellPointTypes`：7 条（全部 active）；`condition` 字段在矩阵中不存全文，由 `sell-point-type-router.js` 的 `type.condition()` 生成（`normal` 为 `null`），语料从该函数取文本（见 §3.3）。
  - `factorKeys.keys`：490 个 FA 因子键，作为 `validateCondition` 的 `availableFactorIds` 真源（实测：29 个 pointType condition + 7 个 sellPointType 条件文本 + 主包 62 条腿 condition 对该 490 键全部 `valid:true`）。
  - `gateArms.codes`（119 个）：**不是 ConditionEvaluator 的表达式字符串**，而是 `factor-pre-buy-check.js` / responders 中的 JS 谓词函数（实测 `factor-pre-buy-check.js` 不 require ConditionEvaluator）。任务卡所谓「全部 gate arm 表达式」若指字符串条件，则本模块覆盖所有 pointType/sellPointType/策略包腿/附属条件字符串；门臂谓词本体由 `richer-analysis` spec 负责。
  - `versions`：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3（仅作基线标识，不影响求值语义）。
- `docs/rust-migration/test-matrix.json` 相关条目（均 `pending-triage`）：

| 测试 | 对应本模块章节 |
|---|---|
| `test/_test_fa_prefilter.cjs`（A/C） | `extractBuyRangeFromCondition` / `_walkBuyRange` 全矩阵 + 负 age 事故反证 + FA 消费边界 |
| `test/_test_backtest_trigger_factor_subset.cjs`（A/D） | `collectFactorKeys`、`evaluateTri` 三值真值表、`StrategyEngine.mayTrigger` |
| `test/_test_fa_backtest_speedups.cjs`（E） | `evaluateTri` 编译闭包 ≡ `_evaluateNodeTri` 800 随机帧 |
| `test/_test_prebuy_known_factor_short_circuit.cjs` | `evaluate` 语义（null/字符串/IS NULL/语法错）、`_evaluateNode` 直接调用 |
| `test/_test_token_age_sec.cjs`（C/D） | `evaluate` 真值表、`tokenAgeSec` 提取（秒→分钟）、AST 输入链路 |
| `test/_test_live_prefilter_parity.cjs` | 提取区间 → FA preFilter 跳过=恒假补集、负 age |
| `test/_test_precheck_diagnose_condition.cjs` | 解析器只认字面量 `AND`/`OR`；诊断路径把 `&&`/`||` 还原（外部消费约定） |
| `test/_test_corrective_reentry.cjs`（F/G） | `validateCondition`、回补腿 range `{minAgeMinutes:0.25}` |
| `test/_test_launch_bundle_factors.cjs`（Q/R/U/Y/Z） | 字符串字面量、`>=`/`<=` 边界、null/缺键 fail-closed |
| `test/_test_high_hold_rise_leg_condition.cjs`（B1） | 严格数值比较；字符串/NaN/null/缺键全拒 |
| 其余 30+ 个引用 `ConditionEvaluator` 的单测 | 多数只用 `validateCondition(parseCondition(...), keys)` 或简单 `evaluate` 真值表，见 §3.3 语料要求 |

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

- `type` 取值仅 6 种：`AND` / `OR` / `IS_NULL` / `IS_NOT_NULL` / `COMPARISON`（解析器只会产出这 5 种；`evaluate/evaluateTri` 的 `default` 分支对未知 type 返回 false）。
- `rightString`：**仅在字符串字面量节点上存在且严格为布尔 `true`**；普通比较节点**不含此键**（不是 `false`）。求值侧判断一律 `node.rightString === true`。
- 解析器产出的 `operator` 可能是 `>` `<` `>=` `<=` `==` `=` `!=`；`=` 与 `==` 求值等价，但 AST 保留原始符号（对比时保留原样）。
- 解析器产出的 `left`/`right`/`operand` 永远是字符串；`right` 在字符串字面量时是**去引号**后的内容（可为空串）。
- **手构 AST 兼容**：`evaluate` / `evaluateTri` / `validateCondition` / `collectFactorKeys` / `extractBuyRangeFromCondition` 均接受外部构造 AST 对象（JSON 反序列化形态）。手构 AST 的字段可能非字符串（如 `right: 1`、`right: true`、`operand: 5`、`rightString: 1` 等），其行为按各方法中 `parseFloat`/`String()`/严格 `=== true` 的实际语义处理（见 §2 与 §5）。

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

### 1.5 非法语法行为（全部 8 条错误消息，精确字符串）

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

`String(operand)` 后 `parseFloat` 语义：跳过前导空白；吃可选 `+`/`-`；吃十进制整数/小数/指数（`1.`、`.5`、`1e3`、`1e-3`、`1e+3` 均合法）；遇到第一个不匹配字符即停并返回已解析前缀；`"Infinity"`/`"+Infinity"`/`"-Infinity"` 特判；无任何数字前缀（`"."`、`"-"`、`""`、`"abc"`、`"NaN"`）返回 NaN；`"0x10"` 按十进制前缀 `"0"` 解析为 `0`（**不解析十六进制**）；下划线不是数字（`"1_0"` → `1`）；指数标记后无数字时回退到指数前（`"1e"` → `1`）。

实测对照（fixture 必含）：

| 字符串 | `parseFloat` | `Number` | `isNumericLiteral`（collect） |
|---|---|---|---|
| `" 1.2"` | 1.2 | 1.2 | true（trim 后） |
| `"+1"` | 1 | 1 | true |
| `"12abc"` | 12 | NaN | false |
| `"1e"` | 1 | NaN | false |
| `"1e+3"` | 1000 | 1000 | true |
| `"1e-3"` | 0.001 | 0.001 | true |
| `".5"` | 0.5 | 0.5 | true |
| `"1."` | 1 | 1 | true |
| `"-.5"` | -0.5 | -0.5 | true |
| `"-"` | NaN | NaN | false |
| `"."` | NaN | NaN | false |
| `"0x10"` | **0** | **16** | false |
| `"Infinity"` | Infinity | Infinity | false |
| `"-Infinity"` | -Infinity | -Infinity | false |
| `"NaN"` | NaN | NaN | false |
| `"1_0"` | 1 | NaN | false |
| `"  "` | NaN | **0** | false（`trim` 后空） |
| `""` | NaN | **0** | false |
| `"+2"` | 2 | 2 | true |

**三类数值判定并不同源**（必须各自实现、不得合并）：
- `evaluate` / `evaluateTri` / `_compileTriOperand` / `validateCondition`：`parseFloat`（宽松前缀）。
- `collectFactorKeys` 的 `isNumericLiteral`：严格正则 `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i`（对 `String(v).trim()`）。
- `extractBuyRangeFromCondition`：`Number(node.right)`（完整转换，`""`/`"  "` → 0、`"0x10"` → 16、`"12abc"` → NaN）。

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
| 手构 AST 数值字段 | `node.right: 1`（number）参与 `parseFloat(1)`=1 → 数值；`node.right: true` → `parseFloat(true)`=NaN → 查因子表 key `"true"`（不会变字面 1）。 |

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
  - `null`/`undefined`：**不启用已知集过滤** → 所有因子键视为 known（等价于直接求值）。
  - `Set`（或任何实现 `.has` 的对象）：操作数不在 `knownKeys` 中 → UNKNOWN；即使在 `factorResults` 中存在该键也仍 UNKNOWN（knownKeys 是权威集合）。
  - **空 Set 是 truthy**：所有因子操作数都 UNKNOWN；纯数值字面量与 rightString 字面量仍 known。
  - 数值字面量（`parseFloat` 命中）**绕过 knownKeys**，永远 known。
  - `knownKeys` 非 null 但无 `.has` 方法（如数组）→ 运行时 TypeError（契约要求 Set|null）。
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

- **输入必须是 AST**：函数不解析字符串。传入字符串/数字/任意无 `.type` 值不会报错，直接 `{valid:true, errors:[]}`（见 OPEN-QUESTION-8）。
- `availableFactorIds` 默认 `new Set()`；**显式传 `null` 不是省略**：遇到 IS 系或非数值比较操作数时调用 `.has` 抛 `TypeError`。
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
  - `12abc`、`Infinity`、`NaN`、`0x10`、`1_0` 正则不命中 → **会被收集为因子键**（尽管求值侧把 `12abc`/`Infinity` 当字面量）；
  - 右因子名（`g == h` 的 `h`）收集。
- `IS_NULL`/`IS_NOT_NULL` 的 operand：非 null/undefined 即收集（`String(operand)`，数字 `5` → `"5"`）。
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

数值转换 `Number(node.right)` 与 `parseFloat` 的差异（§2.1.1）在本函数同样生效：

- `age < '3'`（字符串字面量 AST：`right:'3', rightString:true`）：`Number('3')=3` → `{maxAgeMinutes:3}`（**尽管求值侧 `age < '3'` 恒 false**；实现不做 rightString 判断，见 OPEN-QUESTION-4）。
- `age < 'abc'` → `Number` NaN → null；`age < ' 3 '` → 3；`age < ''`（字符串输入或 AST）→ `Number('')=0` → `{maxAgeMinutes:0}`。
- `age < 1e+3`（字符串输入）解析器丢 `+3` 得 AST `right:'1e'` → `Number('1e')=NaN` → null。
- `age < 1e-3` → AST right `'1e-3'` → Number=0.001 → `{maxAgeMinutes:0.001}`。
- 右操作数因子（`age < limit`）→ `Number('limit')` NaN → null。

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

因为标准 JSON 不能表示 `NaN` / `±Infinity` / `-0` / JS `undefined` / `Map` / 错误，定义统一编码（fixture loader 解码；对比器 `scripts/rust-parity/compare.cjs` 只吃标准 JSON）：

- 特殊数值对象：`{"$jsNumber":"NaN"}`, `{"$jsNumber":"Infinity"}`, `{"$jsNumber":"-Infinity"}`, `{"$jsNumber":"-0"}`。
- JS `undefined` 因子值：`{"$jsUndefined":true}`（等价于键缺失，但可用于验证 knownKeys 下的行为）。
- Map 形态因子表（可选）：`{"$jsMap":[[k, v], ...]}`；数组顺序即插入序（对求值无影响）。
- 错误期望：`{"throw":{"name":"Error","message":"期望右操作数"}}`；运行期 TypeError 用 `{"throw":{"name":"TypeError","messageContains":"Cannot read properties of null"}}`（TypeError 文本引擎/版本相关，建议只断言“抛错 + 类型”，或 fixture 以 JS 实际运行录制全文并允许文本轻微差异——需 QA 与 Lead 确认；见 OPEN-QUESTION-10）。
- 缺失字段 ≠ null 的对拍：期望对象用键存在性表达；`extract` 结果中缺省键不得写成 `null`。

统一 case 结构（各文件可裁剪字段）：

```json
{
  "schemaVersion": 1,
  "module": "richer-strategy.condition-evaluator",
  "baselineCommit": "093732b3...",
  "group": "parse-ast",
  "cases": [
    {
      "id": "CE-PARSE-001",
      "input": {"condition": "age > 1"},
      "expect": {"ast": {"type": "COMPARISON", "operator": ">", "left": "age", "right": "1"}}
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
      "id": "CE-TRI-001",
      "input": {
        "condition": "missing > 1 AND a < 0",
        "conditionAst": null,
        "factors": {"a": 1},
        "knownKeys": ["a"]
      },
      "expect": {"tri": false}
    },
    {
      "id": "CE-VALIDATE-001",
      "input": {"condition": "a == 1 AND b != c", "availableFactorIds": ["a", "b"]},
      "expect": {"valid": false, "errors": ["未知因子: c"]}
    },
    {
      "id": "CE-COLLECT-001",
      "input": {"condition": "a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2"},
      "expect": {"keys": ["a", "b", "c", "d"]}
    },
    {
      "id": "CE-EXTRACT-001",
      "input": {"condition": "tokenAgeSec < 90 OR age < 5"},
      "expect": {"range": {"maxAgeMinutes": 5}}
    },
    {
      "id": "CE-SCORE-001",
      "input": {"condition": "a IS NULL AND b > 1", "factors": {"a": 1, "b": 2}},
      "expect": {"score": 100}
    }
  ]
}
```

各操作输入形态约定：
- `condition`：字符串或 `$ast` 对象；`conditionKind:"string"|"ast"` 显式标注（Rust API 两条路径都要覆盖；避免 JS 旧坑 `String(AST)` 类事故复现）。
- `knownKeys`：`null` 或缺省表示 knownKeys=null；数组表示集合；空数组表示空 Set。
- 错误 case 支持 `input.expectThrow` 或 `expect.throw`；建议统一 `expect: {"throw": {"message": "..."}}` 并在 `parse-errors.json` 对 8 条消息逐条覆盖。
- 浮点比较按 README：abs/rel ≤ 1e-9；布尔/字符串/数组顺序/键存在性逐位。

### 3.3 必须覆盖的真实条件语料与 inactive 开启清单

对拍语料（每个条件至少：`parse` AST + `validateCondition`(490 键) + `collectFactorKeys`(排序数组) + `extractBuyRangeFromCondition`(含缺键 vs null) + `evaluate`/`evaluateTri` 正/负/边界因子帧）：

1. **全部 29 个 pointType condition**（`pointtype-arm-matrix.json` → `pointTypes[].condition`；`normal.condition=null` 跳过；11 active + **18 inactive 全部包含**）：
   - inactive 清单（18）：`downtrend_recovery_reentry`、`stall_recovery_reentry`、`famous_holder_cold_pit`、`strongbacker_solo_dance`、`suspected_weak_zhuang`、`smart_money_trend_climb`、`steady_trend_climb`、`market_maker_low_pit`、`mm_early_organic_absorption`、`mm_early_sellpoint_block`、`mm_early_sellpoint_famous`、`mm_early_sellpoint_peakcap`、`mm_early_sellpoint_effective_buy`、`mm_early_absorption_rebound`、`late_pit_shakeout_reclaim`、`unfired_low_activity`、`high_hold_retail`、`early_sell_absorption_rebound`。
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

4. **其它真实条件字符串来源**：
   - `market-maker-types.js` 的 `marketMakerBuyTypeCondition()` 生成的字符串（被 pointType 与 sellPointType 模板引用）。
   - `StrategyLibraryService.validateLegs` 的 8 类条件字段（`condition`、`narrativeCallCondition`、`narrativePrefetchCondition`、`narrativeTriggerCondition`、`cheatCheckCondition`、`preBuyCheckCondition`、`repeatBuyCheckCondition`、`gmgnCheckCondition`）对应键集校验（主 `condition` 用 FA 490 键；preBuy 用 `PreBuyCheckService.getConditionFactorKeys()`；gmgn 用 `GmgnRiskCheckService.getConditionFactorKeys()`）。本模块只需保证同一 AST 校验行为；键集由各 crate 提供。
   - 单测中出现的所有条件字符串（尤其是 `_test_prebuy_known_factor_short_circuit` 的 `COND_REAL` / `COND_PF`、`_test_token_age_sec`、`_test_launch_bundle_factors` Q/R/U/Y/Z、`_test_epi_absorption_*` 等）可直接收进 `edge-string-conditions.json`。

5. **gate arm 表达式边界说明**：`pointtype-arm-matrix.json.gateArms.codes` 119 个门臂代码（如 `epr_abs_fall_stale`、`high_hold_ma60_deep_fall`、`quiet_hold_post_bigbuy_churn_high` 等）是 `factor-pre-buy-check.js` / `factor-responders.js` 内的 JS 判定函数，不是 ConditionEvaluator 可解析的表达式字符串（`factor-pre-buy-check.js` 未 require ConditionEvaluator）。因此本模块交付不包含臂谓词语义；QA 的任务卡验收应在 `richer-analysis` spec 中逐臂对拍。ConditionEvaluator 侧只保证 pointType/sellPointType/pack/附属条件字符串 100% 覆盖。若 Lead 另有“把 arm 表达式文本化”的定义，请升级 OPEN-QUESTION-15。

### 3.4 差分 fuzz 要求（`scripts/rust-parity/fuzz.cjs` 接入）

- 至少 **10,000 例**随机表达式；生成器须覆盖：
  1. 合法表达式：随机原子（比较/IS NULL/IS NOT NULL）、随机括号、AND/OR 大小写混写、左结合长链、负/小数/指数（含 `1e-3`、`1e+3` 截断）、字符串字面量（含空串、含空格、未转义引号内容）、因子名（含点号、下划线、数字开头、`12abc`、`Infinity` 等歧义 token）、右操作数因子、`=`别名。
  2. 非法表达式：缺操作数/运算符/右操作数/引号/括号、尾部垃圾、词边界粘连、`!`/`++`/双引号/`===`/`!==` 等。
  3. 语义差分：对每个可解析表达式，随机抽取 0..8 个因子键（从 490 键 + 合成键中选），值域覆盖 `null`、`undefined`/缺失、`NaN`、`±Infinity`、`-0`、`0`、`1`、`-1`、小数、大数、布尔 `true/false`、字符串（`'flap'`、`'fourmeme'`、`'7'`、`''`、`'abc'`、pointType 名）；随机 `knownKeys` ∈ {null, 空集, 随机子集}。
  4. 每例比对：`parseCondition`（AST 或错误消息）、`validateCondition`、`collectFactorKeys`、`extractBuyRangeFromCondition`、`evaluate`、`evaluateTri`（`true/false/null`）、以及 `evaluateWithScore`（仅合法字符串）。遇 `null` factorResults 的 TypeError 用例单列（期望错误类型一致，不依赖错误文本）。
- 生成器必须可复现（固定 seed，记录在 fixture metadata）；fuzz 失败样例自动落 `rust/fixtures/strategy/conditions/fuzz-regressions.json`。
- 嵌套深度上限（建议 16~32），避免 JS 递归栈溢出造成非语义差异（见 OPEN-QUESTION-11）。
- 对拍比较按 README：布尔/字符串/数组/structure 逐位，浮点 abs/rel ≤1e-9；`extract` 对象键存在性逐位（`{}` vs `null` 区分；`{minAgeMinutes:0}` vs `{}` 区分）。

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
| `real-pack-legs.json` | `condition_pack_legs_baseline_v185` | `CE-LEG-*` |
| `fuzz-regressions.json` / fuzz run | `condition_fuzz_differential_10k`（parity 工具/集成） | `CE-FUZZ-*` |

---

## 4. 与 StrategyEngine 及其他消费方的接口契约

### 4.1 `StrategyEngine`（`src/strategies/StrategyEngine.js`）

| 位置 | 输入形态 | 错误处理 / 语义 |
|---|---|---|
| `constructor` (325) | 新建 `ConditionEvaluator` 实例（带 `_cache`/`_triCompiled`） | 单引擎实例共享缓存 |
| `loadStrategies` (388) | `this._evaluator.parseCondition(config.condition)` → **存 AST 到 `strategy.condition`** | 解析错 throw（原样向上）；`conditionText: config.condition` 原文另存（T183a：`factor-sell-filter` 签名匹配需字符串） |
| `loadStrategies` (391-396) | `validateCondition(condition, availableFactorIds)`；`availableFactorIds` 由调用方 `getAvailableFactorIds()`（FA 490 键）传入 | 无效 → throw `策略[${id}] condition 引用未知因子: ${errors.join(', ')}——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动` |
| `loadStrategies` 附属字段 (404-471) | `preBuyCheckCondition`/`repeatBuyCheckCondition` → preBuy 键集；`narrativeCallCondition`/`narrativePrefetchCondition`/`narrativeTriggerCondition`/`cheatCheckCondition` → FA 键集；`gmgnCheckCondition` → gmgn 键集；`signalGate.recheckCondition` → FA 键集 | 逐字段 parse+validate，无效 throw（文案含字段名与 `引用未知因子`）；空串跳过。**这些字段在 strategy 对象里保存为原始字符串**（非 AST） |
| `evaluate(factors, token, ts, tokenData, actionFilter, opts)` (679) | `strategy.condition`（AST）→ `this._evaluator.evaluate(strategy.condition, factorResults)` | 逐条 eligible 策略评估；**不 try/catch**。`_isStrategyEligible`（动作过滤 / excludeStrategyIds / enabled / buyPhase first·repeat / maxExecutions / cooldownSec 虚拟时钟 timestamp）与 `mayTrigger` 共用；命中按 `priority` 取第一个 |
| `mayTrigger(factors, token, ts, tokenData, actionFilter, opts, knownKeys)` (752) | `evaluateTri(strategy.condition, factors, knownKeys)` | 任一 eligible 策略 `!== false` → true；全部确定 false → false；**评估异常 catch → true（安全侧，可能触发）**；过滤语义与 `evaluate` 共用 `_isStrategyEligible` |
| `evaluateCondition(condition, factors)` (778) | 任意条件**字符串**（如 narrativeCallCondition、recheckCondition 等）→ `!!evaluate(condition, factors)` | try/catch **fail-closed**：异常/语法错 `console.warn` 并返回 `false` |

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

## 5. OPEN-QUESTIONS（不自行改语义，交 Lead / 用户裁定）

> 迁移默认立场：**先逐位复刻 JS 行为**（含下列遗留），任何收紧/修正必须由用户裁定并作为「JS→Rust 行为变更」登记 `divergence.json` 与台账，不得在 Rust 实现里静默“优化”。

1. **OPEN-QUESTION-1（EOF 不检查）**：解析器接受尾部垃圾（`a > 1 garbage`、`a > 1)`、`(a > 1) junk`），且不会因此被 `validateCondition` 拦下（若引用键都存在则启动校验通过）。这是历史遗留还是有意宽松？迁移建议：保持忽略尾部以逐位对拍；若用户希望收紧需同时改 JS 并增加回归用例。
2. **OPEN-QUESTION-2（关键字无词边界）**：`ORb`/`ANDb` 被当作 `OR`/`AND` + 标识符；`ISNULL`/`IS NOTNULL` 被接受；`ISNOT NULL` 报 `IS 后期望 NULL`；`AND/OR/IS/NULL` 大小写不敏感。保持原样。
3. **OPEN-QUESTION-3（三套数值判定不一致）**：
   - `parseFloat`（evaluate / tri / validate / compile）“宽松前缀”：`'12abc'`→12、`'1e'`→1、`'Infinity'`→Infinity、`'0x10'`→0、`'1_0'`→1。
   - `collectFactorKeys` 正则：`'12abc'`/`'Infinity'`/`'0x10'`/`'1_0'` 不视为数值 → 被收集为因子键；`'1e+3'` 视为数值（但解析器实际产出 `'1e'`）。
   - `extractBuyRange` `Number()`：`'0x10'`→16、`''`/`'  '`→0、`'12abc'`→NaN、`'1e+3'`→1000（但解析器产出 `'1e'`→NaN）。
   - 后果：同一条件在 evaluate 与 collectFactorKeys 的「因子键集合」可能包含字面量 token（如 `12abc`、`Infinity`）；`validateCondition` 也把它们当数值放过；`collectFactorKeys('1 == 1')` 收集左 `"1"`。迁移建议：Rust 分别实现 `js_parse_float` / `is_numeric_literal_regex` / `js_number_parse` 三个 helper，**不得合并**；保留这些反例 fixture。是否清理为单一严格数字文法由用户裁定（会同时影响 `BacktestEngine._buyTriggerKeys` 子集构建与 FA 触发键收集，风险高）。
4. **OPEN-QUESTION-4（extract 对字符串字面量右值不检查 rightString）**：`age < '3'` 求值恒 false（字符串非等值），但 `extractBuyRangeFromCondition` 产出 `{maxAgeMinutes:3}`（`Number('3')`）。当前生产条件无此形状（打包条件中字符串字面量只与 `==`/`!=` 用于 `boughtByPointType`/`platform`，无 age 字符串字面量），但 hand-crafted/未来条件可能出现「preFilter 放行区间宽于求值恒假」——方向是安全（不会漏买，仅少过滤）。是否在 extract 中补 `node.rightString !== true` 由用户裁定；迁移默认保持 JS 现状并锁 fixture。
5. **OPEN-QUESTION-5（严格相等与布尔因子的语义）**：`==`/`=`/`!=` 为严格 `===`/`!==`：`false == 0` 为 false（单测 `_test_sellpoint_cur_block_factors` 已锁）、`'0' == 0` false。因子表存在布尔值时仅关系运算隐式转数值（`true > 0` true），相等不转。Rust `FactorValue` 必须支持 Bool 以逐位复刻，勿把 bool 归并成 0/1。
6. **OPEN-QUESTION-6（NaN 语义）**：`NaN` 与任何值关系比较 false、`==` false、**`!=` true**、`IS NULL` false、`IS NOT NULL` true。测试已锁 `NaN >= 7` 等 false，但未显式锁 `NaN != x`；迁移需保留 JS 语义并加 fixture；若业务认为 `NaN != x` 应为 false 属于语义变更，需用户裁定（不建议在迁移中改）。
7. **OPEN-QUESTION-7（因子表 Object 原型链污染）**：JS `factorResults[operand]` 会读到 `Object.prototype` 属性（如 operand 为 `constructor`/`toString` 时返回函数，参与比较/IS NULL 行为异常）；`factorResults` 为 `null`/`undefined` 时抛 TypeError。生产因子表是 FA 字面量对象，不含这些键；Rust 使用显式 map，不会复制原型链。迁移建议：不支持原型链查表（fixture 不纳入这些键；如果要求 100% JS 行为可加入特殊规则，但无业务意义）。另：`Map` 与 Object 查表在缺失键上都返回 undefined，语义一致；Rust 统一 `FactorMap`。
8. **OPEN-QUESTION-8（validateCondition 不解析字符串/任意类型不报错）**：`validateCondition('bad condition', set)` 返回 `{valid:true, errors:[]}`；`validateCondition(null, set)` 同；`validateCondition(123, set)` 同。只有显式传 `null` 作为 availableFactorIds 才抛 TypeError。所有生产调用方都先 `parseCondition` 再 validate（三防线），但 API 本身不防误用。迁移建议：保持行为（返回 valid true）以逐位对拍，或在 Rust 类型上强制传 `&Ast` 从编译期避免（若 Rust 用强类型 AST 参数，则字符串无法传入，这属于 API 形状差异而非语义差异——需 QA 认可；fixture 可在 JS 侧标注该行为）。
9. **OPEN-QUESTION-9（evaluateWithScore 遗留与叶子口径）**：`src/`/`scripts/` 无调用方；`_extractLeafConditions` 排除 IS NULL/IS NOT NULL（`a IS NULL AND b > 1` 得 100）；仅接受字符串入参；叶子异常吞掉按不满足。是否仍需迁移（任务卡要求全方法）？迁移建议：按规格完整实现并配 fixture，即使当前无调用；不要顺手改成按 OR/AND 逻辑或包含 IS NULL。
10. **OPEN-QUESTION-10（错误类型/消息对比口径）**：8 条解析消息是中文固定串，应逐字对拍。运行期 `TypeError`（`factorResults=null` + 走到因子查找）的 message 文案依赖 V8 版本（如 `Cannot read properties of null (reading 'x')`）；Rust 不可能逐字复刻，建议 fixture 只断言「抛错（Error/TypeError 类别）+ 触发条件」，文本对比仅对 8 条解析错误与 validate 的 `未知因子: X` 做逐字。请 QA/Lead 确认对比器对错误对象的比较规则。
11. **OPEN-QUESTION-11（递归深度）**：解析与求值无深度上限；极深嵌套在 JS 触发 `RangeError: Maximum call stack size exceeded`。Rust 递归也可能栈溢出（abort 风险）。fuzz 限制嵌套深度；是否在 Rust 设显式深度上限并在超限时返回错误（与 JS RangeError 并不逐字等价）需裁定；生产条件嵌套深度远低于上限（实测最长嵌套 < 10）。
12. **OPEN-QUESTION-12（AST 可变/编译缓存悬垂）**：`parseCondition` 返回缓存共享的可变 AST；`evaluateTri` 编译闭包存 WeakMap 以对象身份为键。若调用方修改 AST（生产未发现），`evaluate` 会看到新值而 `evaluateTri` 的旧闭包不会更新；`clearCache()` 不清 `_triCompiled`（但新 AST 对象自然重新编译）。迁移建议：Rust AST 设为不可变（`Arc<Ast>` 内部无 `&mut`），彻底消除该悬垂类别；对拍不会出现可变 AST 用例。
13. **OPEN-QUESTION-13（`evaluateTri(null)` / 未知节点返回 false 而非 null）**：`_compileTriNode(null)` / `_evaluateNodeTri(null)` 返回 falsy 的 `false`（不是 UNKNOWN），未知 `node.type` 也返回 false；`evaluateTri(123, ...)` / `evaluateTri({type:'X'}, ...)` 同 false。`evaluate` 同 false。保持原样（不会由 parser 产出，仅手构/防御路径）。
14. **OPEN-QUESTION-14（`extract` 返回 `{}` 与 `null` 的区别）**：`age > 1 OR age < 2` 返回 `{}`；FA `setPreFilter` 将 `{}` 归一成 `[-Inf,+Inf]`（不过滤），与 `null` 行为等价；但 API 返回值本身不同（`{}` vs `null`），fixture 必须区分。`AND` 一侧 `{}` + 另一侧 null 会原样返回 `{}`；一侧 `{max:5}` 合并得 `{max:5}`。保持原样。
15. **OPEN-QUESTION-15（任务卡「全部 gate arm 表达式」与本模块边界）**：已核对 `factor-pre-buy-check.js` 等不使用 ConditionEvaluator；`gateArms` 是代码谓词而非条件字符串（仅 pointType `policy.factorCheckArmActivate` 引用臂码名）。请 Lead 确认：本 spec 的语料覆盖（29 pointType + 7 sellPointType + 62 pack 腿 + 附属条件字符串 + 单测 snippets + fuzz）即满足 T1；门臂谓词表达式由 `richer-analysis` 的 spec/fixture 覆盖，而非本 crate。
16. **OPEN-QUESTION-16（前端镜像解析器）**：`src/web/static/js/experiment_signals.js` 内有一份「与 ConditionEvaluator 同文法」的前端解析器（用于信号页 OR 臂覆盖/叶子展示，line ~7158 起）。它不在本模块 JS 源文件内，但未来 M6 若迁移/保留前端，可能与 Rust 后端语义漂移（尤其尾部垃圾、字符串等值、缺失键语义）。建议在 M6 spec 明确前端镜像是否保留以及是否复用 Rust/WASM 解析器；本 spec 不覆盖它。

---

## 附录 A：基线实测数据（供 fixture 录制对账，非契约）

- 基线 commit `093732b3`；`pointtype-arm-matrix.json` 生成时间 `2026-12-24T06:23:31.297Z`；版本 PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
- pointType 条件总数 29（active 11 / inactive 18），其中 `normal.condition = null`（无判据），实际有字符串条件 28 条。
- sellPointType 7 条全部 active；6 条有 condition 文本（`market_maker_loss`、`mega_cap`、`ultra_cap`、`high_cap`、`mid_cap`、`low_cap`），`normal` 为 null。
- 主包 `PACK_DEFINITION`（`scripts/deploy-trading-strategy.cjs` 基线）：buyLegs 22 + sellLegs 40 = 62 条 condition；对矩阵 490 键 validate 0 错误；parse 0 错误。
- 提取器实测（pointTypes）见 §3.3 列表；对拍 fixture 录制时若矩阵/包变更，须以新 baseline 重录并在本文件/台账更新基线说明（不得手改期望）。
- 单测锚点：`test/_test_fa_prefilter.cjs`、`test/_test_backtest_trigger_factor_subset.cjs`、`test/_test_fa_backtest_speedups.cjs`、`test/_test_token_age_sec.cjs`、`test/_test_prebuy_known_factor_short_circuit.cjs`、`test/_test_live_prefilter_parity.cjs`、`test/_test_precheck_diagnose_condition.cjs`、`test/_test_corrective_reentry.cjs`、`test/_test_launch_bundle_factors.cjs`、`test/_test_high_hold_rise_leg_condition.cjs`、`test/_test_quiet_hold_low_turnover_type.cjs`、`test/_test_epr_absorption*.cjs`、`test/_test_sellpoint_cur_block_factors.cjs`、`test/_test_sellside_s2_legs.cjs` 等（全部零 DB 零网络，可直接复用其条件字符串与因子帧生成 fixture）。
