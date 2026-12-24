# QA 预审报告：M1-T1（ConditionEvaluator）与 M1-T3（core 纯模块）spec

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；当前 HEAD `a6001e5a`
  - 已核对：`093732b3` 是 HEAD 祖先；`git diff 093732b3..HEAD -- src/strategies/ConditionEvaluator.js src/strategies/StrategyEngine.js src/trading-engine/core/` 为空（本报告引用的 JS 行号即基线行号）。
- 审阅对象：
  1. `docs/rust-migration/specs/richer-strategy/condition-evaluator.md`（997 行）
  2. `docs/rust-migration/specs/richer-core/core-pure-modules.md`（1061 行）
- 方法：逐节对照 JS 源码与 `test/_test_*.cjs`，独立执行零 DB 零网络单测 + 独立 node 探针验证 spec 非显然断言；未修改任何 JS/实现/其它文件。

## 结论摘要

| spec | 结论 | 一句话理由 |
|---|---|---|
| `condition-evaluator.md` | **NEEDS-FIX（轻度）** | 语义主体经逐条抽查与 JS 完全一致（8 条错误消息、词法/解析、三值 Kleene、validate/collect/extract/score 均核对通过）；但方法清单漏静态 `_walkBuyRange`（计数错）、节点类型计数 6↔5 自相矛盾、真实条件语料漏 7 个 pointType 的 `premise.confirmCondition`、测试锚点引用的 `_test_corrective_reentry` 在基线已红 4 条、fixture 错误/非有限数对比契约未定。 |
| `core-pure-modules.md` | **NEEDS-FIX** | 8 个模块的逐函数语义大部分准确（且全部零 `require`）；但 BlockClock「相邻块间隔 ≥ blockIntervalMs」不变量与 JS 实现矛盾（同秒连续回钳 gap=0）、real 模式时钟/定时器契约与现有 `richer-core::time::Clock(i64)` 冲突且不可执行、fixture 状态机 step/非 JSON 编码缺失、归属表依赖多处写错且 M1 FA 实际依赖 M3 归属的纯模块、`unanchor` 的现有单测锚点漏引（`_test_entry_premise` J1/J2/J2b）。 |

> 两份 spec 均**未发现核心算法级误抄**；上表 NEEDS-FIX 主要针对可执行性/对拍契约缺口与文档事实错误。T1 的实现主体可按现有 prose 开工，但 fixture 录制前必须补齐下述契约与语料；T3 的 real 模式与 BlockClock 不变量应在 rust-dev 开工前修正。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 独立运行 JS 单测（零 DB 零网络）

| 测试 | 结果 |
|---|---|
| `node test/_test_fa_prefilter.cjs` | 40 断言全过 |
| `node test/_test_backtest_trigger_factor_subset.cjs` | 18 通过 / 0 失败 |
| `node test/_test_fa_backtest_speedups.cjs` | 7 通过 / 0 失败 |
| `node test/_test_prebuy_known_factor_short_circuit.cjs` | 59 通过 / 0 失败 |
| `node test/_test_token_age_sec.cjs` | 43 通过 / 0 失败 |
| `node test/_test_live_prefilter_parity.cjs` | 24 通过 / 0 失败 |
| `node test/_test_precheck_diagnose_condition.cjs` | 13 通过 / 0 失败 |
| `node test/_test_high_hold_rise_leg_condition.cjs` | 6 passed / 0 failed |
| `node test/_test_sellpoint_cur_block_factors.cjs` | 23 passed / 0 failed |
| `node test/_test_platform_router_gate.cjs` | 37 通过 / 0 失败 |
| `node test/_test_backtest_block_clock.cjs` | 76 通过 / 0 失败（D1 实测 98.76%） |
| `node test/_test_replay_yield.cjs` | 36 通过 / 0 失败 |
| `node test/_test_sell_debounce_leg_config.cjs` | 282 通过 / 0 失败 |
| `node test/_test_sell_debounce_mechanisms.cjs` | 109 通过 / 0 失败 |
| `node test/_test_tick_debouncer.cjs` | 17/17 |
| `node test/_test_buy_signal_throttle.cjs` | 47 通过 / 0 失败 |
| `node test/_test_fp_retry_gate.cjs` | 全绿 |
| `node test/_test_corrective_reentry.cjs` | **30 通过 / 4 失败（基线既有红）**：D2 / E2 / E3 / F1（见 §1.1.5） |
| `node test/_test_entry_premise.cjs` | 整体 exit 1（I1 旧断言），但 **J1/J2/J2b 全部通过**（BuySignalThrottle.unanchor 的现成 oracle） |
| `node test/_test_gang_architecture.cjs` | 本机 120s 未完成被终止（A 段 `resolvePlatforms` 断言在文件开头；全文件行为待单独定位，见 §2.3.7） |

### 0.2 独立 node 探针（直接跑 JS，不只看 spec）

- `ConditionEvaluator`：全部 8 条错误消息与优先级表、`ORb/ANDb/ISNULL/ISNOT`、`1e+3` 截断、`1==1` collect、`validateCondition` 非 AST / null Set、短路 TypeError、`evaluateTri` 全部示例、`extract` 全部怪例、`evaluateWithScore` 6 例 —— 与 spec §1–§3 逐条一致。
- 矩阵对账：`pointTypes` 29（active 11 / inactive 18）、`sellPointTypes` 7（全 active）、`factorKeys.keys` 490（与运行期 `FA.getFactorKeys()` = 490 相同）、`gateArms.codes` 119；29+7 条件对 490 键 `validateCondition` 0 错；`PACK_DEFINITION` 22 买 + 40 卖 = 62 腿全部 parse/validate 通过；spec §3.3 的 22 条买腿与 1 条卖腿提取区间逐一吻合；`mega_cap` 含 13 项做市类型 OR（`market-maker-types.js`）。
- Core：8 个模块 `require` 数均为 0；`src/trading-engine/core/` 恰 28 文件与 §2 表一一对应；`src/core/` 条目全在表内；`_test_sell_debounce_leg_config` F21 摘要与 spec 逐字一致；localeCompare 与码点序在当前标签集一致。

---

## 1. M1-T1 `condition-evaluator.md` 预审

### 1.1 覆盖完整性

#### 1.1.1 已核对一致（JS 源行号）
- 导出/方法实现：`src/strategies/ConditionEvaluator.js` L32-47（parseCondition 缓存）、L55-86（collectFactorKeys）、L110-121（extractBuyRangeFromCondition）、L131-175（`_walkBuyRange`）、L183-346（递归下降）、L354-395（validateCondition）、L403-437（evaluate/evaluateTri）、L440-526（三值编译）、L528-596（三值递归）、L605-704（二值求值）、L713-763（evaluateWithScore/叶子）、L768-770（clearCache）。
- 8 条错误消息逐字一致（L34/240/258/271/280/302/312/334）；错误优先级表（spec §1.5）已用 node 逐行验证。
- 词法怪例 Q-LEX-1..13 全部验证一致（含 `a > 1 ORb == 2`、`x ISNULL`、`x IS NOTNULL`、`a === 1`/`a !== 1`/`a<>1`、`a > 1e+3`→`right:"1e"`、`a.b.c`、`a == ''`、`a > 1)` 不抛错）。
- AST 节点含 `rightString` 仅在单引号字面量上为 `true`（L316-322、L337-342）。
- `_evaluateNode` 短路与 TypeError（`evaluate('1==2 AND x>1', null)`→false；`1==1 AND x>1`→TypeError）一致。
- `evaluateTri` 顺序/UNKNOWN/编译 vs 递归等价与 `_test_fa_backtest_speedups.cjs` E1（L267-302，800 次×6 条件）一致。
- `validateCondition`（IS NULL operand 也校验 L363-368；数值左跳过、rightString===true 跳过、重复 error 顺序）与 spec §2.4 一致。
- `collectFactorKeys`（左操作数无条件收集、`12abc`/`Infinity` 被当键、`1 == 1`→`{'1'}`）与 L55-86 一致。
- `extractBuyRangeFromCondition` / `_walkBuyRange` 全分支与 L110-175 一致；`{}` 与 `null` 区别、`Number()` vs `parseFloat` 差异均已验证。
- `evaluateWithScore` / `_extractLeafConditions`（排除 IS NULL 系、吞叶子异常）与 L713-763 一致。
- `FA.setPreFilter` / `skip` 消费契约（spec §2.6.3）与 `FourMemeFactorAggregator.js` L4538-4556、L4563-4581、L9778-9789 一致（负 age 缺省 `-Infinity`）。
- 消费方契约 §4 抽查：`StrategyEngine` `constructor`/`loadStrategies`/`evaluate`/`mayTrigger`/`evaluateCondition`（`StrategyEngine.js` L323/L345-471/L679-790）；`PreBuyCheckService._evaluateKnownFalseTerm` 直接调 `_evaluateNode`（`PreBuyCheckService.js` L892）；`_test_anchor_tick_chain_order.cjs` L226 直接调 `_evaluateNode`；`point-type-router` 的 `_astCache` by id（L1536-1542/L1760）、`sell-point-type-router` 的 `_astCache` by text（L260-267/L516）；`entry-premise`（L22/L185/L207/L212）；均一致。
- 矩阵/包实测数字与 spec §0.2/§3.3/附录 A 一致（见 §0.2）。

#### 1.1.2 事实错误 / 遗漏（需修文档）
1. **方法清单漏静态 `_walkBuyRange`，计数错**：spec §0.1 L16 标题「全部 17 个方法」，表格 18 行（constructor + 17 methods）未列 `_walkBuyRange`；JS `ConditionEvaluator._walkBuyRange` 是静态方法（L131-175），是 `extractBuyRangeFromCondition` 的核心且 `_test_fa_prefilter` / `_test_token_age_sec` 隐式覆盖。实际为 constructor + 18 methods。应补表行并改成 18 methods。
2. **节点类型计数自相矛盾**：spec §1.4 L170「`type` 取值仅 6 种」后文列 5 种：`AND` / `OR` / `IS_NULL` / `IS_NOT_NULL` / `COMPARISON`。JS 只有这 5 种。改为 5。
3. **真实条件语料漏 `premise.confirmCondition`**：spec §3.3 只列 29 pointType 的 `condition` 字段 + 7 sellPointType + 62 pack legs + 附属字段 + 单测片段；但注册表 7 个类型带 `premise.confirmCondition`（290 字符，`mm_early_confirm` / `mm_early_sellpoint*` / `mm_early_absorption_rebound`，`point-type-router.js` L1109/L1127/L1145/L1163/L1180/L1198/L1237 引用，`MM_EARLY_CONFIRM_CONDITION`），进入 `validateCondition` 启动防线（`point-type-router.js` L1580-1584）并被 entry-premise 消费。`pointtype-arm-matrix.json` 的 `pointTypes[]` 只有 `id/active/label/condition/policy`，**不含 premise**（已核实）。应在 §3.3 增补 `premise.confirmCondition` 语料（7 条或去重 1 条文本 + 出现类型列表），fixture 生成器从注册表源码取，不能只读矩阵。同类遗漏：`market-maker-types.js` 的 `notMarketMakerBuyTypeCondition()`（spec 只提 `marketMakerBuyTypeCondition()`，虽然 pack 腿里通常包含 NOT 版本，可一并列全）。
4. **测试锚点 `_test_corrective_reentry.cjs` 在基线已红**：spec §0.2 L60 把它列为 oracle（F/G：validateCondition、回补腿 range `{minAgeMinutes:0.25}`；L996 也列）。实测 `node test/_test_corrective_reentry.cjs` 30 通过 4 失败：D2（判据做市类型清单过期）、E2（P22/P23 类型子句仍为旧 6 类型）、E3（断言 P30 已删但基线包仍有 P30/P32 等新腿）、F1（`reentry.length` 期望 2 实际 3）。这些是基线已有的测试漂移（非本 spec 引入），但 spec 不应把「F/G 可复用」写成全绿 oracle；应注明「基线该文件整体红，仅抽取其所引 `{minAgeMinutes:0.25}` 事实前先重录 JS oracle」。
5. **行号小漂移**：§4.1 表写 `constructor (325)`（JS L323）、`loadStrategies (388)`（JS 定义 L345，parseCondition 调用 L389）；建议改为区间引用（`StrategyEngine.js` L323/L345-471），避免实现时按行号定位失效。
6. **§0.1 行 16 `evaluateWithScore` 输入写成「仅字符串 + Map/Object」**：JS 接受 `factorResults = null`（叶子异常被吞，spec §2.7 已写 0），建议输入列注明 `Map/Object/null`。
7. **§0.2 把 29 条 pointType condition 全部纳入语料**：实际 `normal.condition=null`（spec 后文有写），29 条中 28 条字符串；无实质问题但 fixture 生成器断言应写「28 条非空」。

#### 1.1.3 可执行性 / 语义细节缺口
1. **JS `parseFloat` helper 仍不够精确**（spec §2.1.1 L292-294）：spec 说了跳前导空白、可选 +/-、小数/指数、Infinity 特判、遇错停；但未写明以下 JS 实测行为（均已用 node 验证）：
   - `Infinity` 大小写敏感且允许尾随字符：`parseFloat("Infinity")/"+Infinity"/"-Infinity"/"  Infinity"/"Infinityabc"` → ±Infinity；`"infinity"/"INFINITY"` → NaN。
   - 空白集是 ECMAScript StrWhiteSpace（含 `\u00a0`、`\ufeff`）；`" + 1"`/`"- 1"` → NaN（符号后不能有空白）。
   - `"1e+"`/`"1e-"` → 1；`"1..2"` → 1；`"0b10"` → 0；`".e1"` → NaN；`"+.5"` → 0.5；`".5e2"` → 50。
   - `parseFloat` 对非字符串参数先 `String()`（spec L294 已写），但 `parseFloat([1,2])` vs `String([1,2])` 路径同为 1，手构 AST 数组/对象场景需 fixture 明确期望。
   建议把这组实测表并入 §2.1.1，并在 Rust 写独立 `js_parse_float` 单测。
2. **`isNumericLiteral` 正则 `\d` 语义**（spec §2.1.1 L322）：JS 无 `u` 标志时 `\d` = ASCII `[0-9]`；Rust regex crate 默认 `\d` 是 Unicode 数字。必须注明 `[0-9]` 或 `(?u:false)`，并加非 ASCII 数字 fixture（如 `"١"`/全角 `"１"` → 不应命中）。
3. **`Number(node.right)` 对手构 AST 非字符串值未定义**（spec §2.6.2 L628-637）：spec 只给字符串表；JS `Number(null)=0`、`Number(undefined)=NaN`、`Number(true)=1`、`Number(false)=0`、`Number([])=0`、`Number([3])=3`、`Number({})=NaN`。应列明（或声明 fixture 只喂字符串 AST）。
4. **手构 AST 非字符串 operand 在 `_getOperandValue`/`_getOperandTri`/`_compileTriOperand` 的查找语义**（spec §1.4 L174、§2.1 L286-290）：JS `Map.get(true)` 用布尔身份键（不会命中字符串 `"true"`），而 Object 路径 `obj[true]` 强转 `"true"`；`parseFloat(5)=5` 直接成数值字面量（不查因子）。spec 示例只覆盖 `node.right: 1/true`，建议明确 Rust `AstNode` 字段类型策略（推荐统一 `String` 并在 JSON 反序列化时 `String()` 归一，或保留 `Value` 并逐点定义），再加 fixture 锁行为。
5. **错误对象对比契约缺失**（spec OPEN-10）：Rust `compare.cjs` / `compare.rs` 只能比较 JSON；运行期 TypeError（null factorResults / 无 `.has` 的 knownKeys）文案随 V8 版本变化。需决定 fixture 期望形式：建议 `expect.throw = {name:"Error", message:"<逐字>"}`（8 条解析错 + validate `未知因子: X` 逐字），TypeError 类只断言 `name=="TypeError"`（或 `type_error:true`）不比较 message；并在 fixture loader 中把「抛错」规范化为对象再交给 compare。无此约定 fixture 无法自动对拍。
6. **递归深度与长链**（spec §1.3 L148 / OPEN-11）：JS 解析用循环构造左深树，但 `evaluate`/`_evaluateNodeTri`/`validateCondition`/`collectFactorKeys` 对树**递归遍历**——不仅嵌套括号，**超长平铺 AND/OR 链**（如 2 万项）也会 JS 栈溢出。fuzz 生成器需同时限制嵌套深度与算子总数；Rust 若设深度上限必须记录为 divergence，不得静默拒绝合法条件。
7. **Rust API 形状差异需显式登记**：
   - `validateCondition(ast, null)` / `knownKeys` 无 `.has` 的 TypeError 在 Rust 强类型 `&HashSet` 下不可表达；建议类型化 API + JS 侧 fixture 标 `jsOnly`，在 `divergence.json` 注明。
   - `evaluate(condition, null)` 短路抛 TypeError：Rust `Option<&FactorMap>` 可模拟（None 时查找返回错误/panic?）；需定策略（推荐 `Option` 并在 fixture 中把「需因子查找且 factorResults=None」定义为 `Err`/None 语义与 JS 对齐，或标 JS-only）。
   - Object 原型链查找（OPEN-7）：建议显式 map + 排除 `toString`/`constructor` 等键并在 divergence 登记，不要伪造。
   - AST 不可变（OPEN-12）：推荐 `Arc<Ast>`，`_triCompiled` 缓存按 `Arc` 身份或内容；`clearCache` 不清 compiled 的语义在不可变 AST 下无可见差异，记录说明即可。
8. **`evaluateWithScore` 的 AST/非字符串入参**：spec 已写 throw；fixture schema 需能表达「`condition` 为 AST 对象时调用 evaluateWithScore 期望 条件表达式必须是字符串」，字段 `conditionKind:"ast"` 加入。

#### 1.1.4 对拍契约 / fixture 缺口（建议研发前补齐）
spec §3 的 fixture 清单方向正确，但不完整；建议新增以下文件/用例（ID 前缀沿用 spec）：
1. `parse-ast.json` 增补：
   - P1..P22 + Q-LEX-1..13 全量；另加 `a > .5`、`a > 1.`、`a > -0.5`、`a > 1e-3`、`a > 1E-3`、`a == ''`、`a == ' x '`、`a == 'x\ny'`、`a == '\\''`（反斜杠无转义截断）、右值 `a > -1-2`（char class）、左值 `1 == 1`、点号左 `a.b.c`。
   - 非字符串入参：`''`、`'   '`、`0`、`false`、`null`、`undefined`（`$jsUndefined`）、`NaN`（`$jsNumber`）、`123`、`{}`、`[]`、`new String('a > 1')`（如编码可行）；空串与空白串错误不同（spec 已列，必须入 fixture）。
   - 8 条错误消息各至少 1 例 + §1.5 错误优先级表 12 行全量；`a IS NOT`/`a IS`/`a >`/`a`。
   - 缓存语义（Rust 单测）：同字符串（含前后空白）返回同 AST（`Arc::ptr_eq`）；`clearCache()` 后重新解析；`_triCompiled` 语义（若暴露）。
2. `eval-comparisons.json` / `eval-logic.json` 增补：
   - §2.2 全部真值表逐行 + `{a:undefined}`（`$jsUndefined`）与缺键对照（Object 与 `$jsMap` 两种形态）。
   - 手构 AST：`right` 为 number 1、bool true、null、undefined；`rightString:1`（不生效）vs `rightString:true`；`operator:"~"`、缺 operator；`left` 为 number 5；`operand` 为 5/true；`node` 为 null/0/''/false/123/`{type:'NOPE'}`/`{type:'AND'}`（缺 left/right）。
   - 短路与异常：`1 == 2 AND x > 1` with null；`1 == 1 AND x > 1` with null → TypeError；OR 对称；`IS NULL` with null factorResults 必然 TypeError（`_getOperandValue` 访问 null）。
   - Map 路径（`$jsMap`）与 Object 路径同输出（除原型/非字符串键差异）。
3. `tri-kleene.json` 增补：
   - §2.3 所有示例；`knownKeys` = null / 缺省 / `[]` / 部分 / 含未在 factors 的键 / 含值为 `$jsUndefined` 的键；`knownKeys` 为数组（TypeError）；`evaluateTri(123, ...)`、`{type:'X'}`、`null`、`undefined` AST；`rightString` 常量不被 knownKeys 过滤；`platform > missing` 顺序后果 4 例；`c > 1` `{c:null}` known/unknown 组合；`1==2 AND x>1` null factorResults 短路。
   - 与 `_evaluateNodeTri` 随机对拍：建议 fixture harness 直接跑 800 随机帧（复用 `_test_fa_backtest_speedups` L269-301 种子 5150/条件列表），期望由 JS 录制 `{tri, refTri}` 并断言 `Object.is`。
4. `validate.json` 增补：
   - 重复未知键（error 顺序、条数）、未知 operand 的 IS NULL、手构缺 right（`未知因子: undefined`）、operand number 5（`未知因子: 5`）、`availableFactorIds:null`（TypeError）、非 AST 入参（字符串/null/123/{} → valid true）、rightString:1 生效校验、`a == '5'` / `a == 'foo bar'` 跳过。
5. `collect-keys.json` 增补：
   - `1 == 1`、`d == 12abc AND e == Infinity`、`a == 0x10`、`a == 1_0`、`a == +1`、`a == .5`、`a == 1.`、`a == 1e+3`、`a == 1e`（区分正则与 parseFloat）、左操作数数字、手构 AST 字段 null/undefined/true/5/缺失、`{type:'IS_NULL'}` 缺 operand、`{}`/`[]`/123/null、字符串语法错抛错、`conditionKind:"ast"`。Set 结果按排序数组比较（spec 已写）。
6. `extract-range.json` 增补：
   - 全部 29 pointType（28 字符串）+ 7 sellPointType（6 字符串）+ 62 pack legs + 7 个 key 去重后的 `premise.confirmCondition` 的提取期望（由 JS 录制；spec §3.3 已列 pointType 数值，需实测复核并固化到 fixture）。
   - 手构 AST：`right` 为 number 3 / true / null / undefined / []；`rightString:true` 的 `age < '3'`、`age < 'abc'`、`age < ' 3 '`、`age < ''`；`tokenAgeSec < '90'`；`age =`/`==`/`!=`；`age <=`/`>=`；`age > 1 OR age < 2`→`{}`；`age > 1 OR volume > 5`→null；`(age > 1 OR age < 2) AND age < 5`；`AND` 一侧 `{}` + 另一侧 null/`{max:5}`；嵌套 OR/AND；`age < 1e+3`→null、`age < 1e-3`→0.001；`true`/`NaN`/数组/对象/`{}`/123/字符串语法错 → null。
   - 对象键存在性（`{}` vs null vs `{minAgeMinutes:0}`）按 README「缺失字段 ≠ null」逐位断言。
7. `score.json` 增补：spec §2.7 全部示例 + 多叶 AND/OR 计满足率（含 OR 不短路语义）+ 仅 IS NULL 叶 → 0 + 叶子异常吞掉 + 非字符串（AST/null/123）抛错 + 2/3 精度（`66.66666666666666`，容差 1e-9）。
8. `real-pointtypes.json` / `real-sellpointtypes.json` / `real-pack-legs.json`：
   - 每个条件至少 6 类帧：satisfying、单子句边界翻转（恰线/±ε）、每个引用键 null、缺键、数值子句字符串值（`'7'`）、NaN；期望全部由 JS oracle 录制并写 `baselineCommit`；不得手写。
   - **新增 `real-premise-confirm.json`**（7 类型共用 confirmCondition 文本；含满足/失配/缺键/字符串 `boughtByPointType` 帧）。
   - **新增 `market-maker-types.json`**：`marketMakerBuyTypeCondition()` 与 `notMarketMakerBuyTypeCondition()` 文本的 parse/collect/extract/evaluate 帧（含全部 13 个类型名、null、非做市类型、恰等值）。
9. **错误/异常对比与编码统一**：
   - fixture loader 统一 `$jsNumber`（NaN/±Infinity/-0）、`$jsUndefined`、`$jsMap`；输出侧若出现非有限数需约定编码（建议同样 `$jsNumber` 或确保输出无 NaN/Inf；`compare.cjs` 的 `numbersEqual` 对 NaN 会判 diff——已核对 `scripts/rust-parity/compare.cjs` L40-46）。
   - 错误期望 `expect.throw.{name,message?}`，与 OPEN-10 的裁定绑定。
10. **fuzz**：`scripts/rust-parity/fuzz.cjs` 目前仍是 M0 占位（`NOT_READY M0`，exit 2）。§3.4 的 10,000 例差分 fuzz 需先实现 JS oracle 驱动 + Rust 回放器；建议固定种子、输出 seed/case/最小反例到 `fuzz-regressions.json`；生成器同时限制嵌套深度（≤16~32）与平铺链长度（如 ≤64 项），覆盖 spec §3.4 的四类；对 `evaluateTri` 增加与 `_evaluateNodeTri` 的随机对拍维度。
11. **gate arm 覆盖边界**：spec §3.3.5 / OPEN-15 的结论经核对属实——`gateArms.codes` 119 个是 `factor-pre-buy-check.js` 等零依赖纯 JS 谓词，不是 ConditionEvaluator 字符串；`factor-pre-buy-check.js` 不 require ConditionEvaluator。但：
    - 任务卡「全部 gate arm（条件表达式）」若指臂谓词，T1 无法覆盖；必须由 Lead/PM 书面裁定归 `richer-analysis`（或 M1 另立任务），并保证 `pointtype-arm-matrix.json` 的 119 臂在 M3 spec/fixture 100% 覆盖。
    - `gateArms.policyMissingFromGateArms` 现有 8 个名字（`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster`）仍未归属；README Gate0 已知项 2 未闭合，应在 M1/M3 台账登记责任人，不得在 T1 里丢弃。

### 1.2 阻止 Rust 实现的缺口/矛盾（blocking 判定）

**未发现阻断条件求值核心实现的语义矛盾**（核心算法、错误消息、三值逻辑、extract、validate 均经 JS 探针核对一致）。以下两项属于「开工前必须落地的对拍/范围契约」，否则 Rust 写出后无法验收：
- **B-T1-1（fixture 错误与非有限数契约）**：OPEN-10 + 非 JSON 值编码/错误期望形式未定（见 §1.1.3-5、§1.1.4-9）。
- **B-T1-2（真实语料范围）**：漏 `premise.confirmCondition`（7 类型）与 `notMarketMakerBuyTypeCondition`，且 gate arm 边界未获 Lead 确认（OPEN-15）；fixture 录制清单未闭合前不能声明「全量真实条件覆盖」。

其余（文档事实错误、parseFloat 细则、测试锚点 stale、行号）列为 **must-fix before merge/implementation sign-off**，不阻断先写核心求值器。

### 1.3 OPEN-QUESTIONS QA 建议（T1）
原则：**迁移默认逐位复刻 JS**；任何收紧/修正必须用户裁定并登记 `divergence.json`/台账。

| # | 建议 |
|---|---|
| 1 EOF 不检查 | 按 JS 保持（忽略尾部），把 P11-P13 入 fixture；不在 Rust 加 EOF 校验。 |
| 2 关键字无词边界/大小写 | 逐位复刻；Q-LEX-2/3/4 入 fixture。 |
| 3 三套数值判定 | 分别实现 `js_parse_float` / ASCII 数字正则 / `js_number_parse`，**不得合并**；按 §1.1.3-1/2/3 补全规则与反例。 |
| 4 extract 不看 rightString | 保持现状（`age < '3'`→3）；方向偏安全，补 fixture 锁定；不在迁移中改行为。 |
| 5 严格相等与布尔因子 | `FactorValue` 必须区分 `Bool` 与 `Number`；关系运算 bool→1/0，等值严格不转；补全 bool/string/num 真值表 fixture。 |
| 6 NaN 语义 | 保持 JS（`NaN != x` true、`==` false、关系 false、`IS NULL` false、`IS NOT NULL` true）；入 fixture。 |
| 7 原型链 | 不支持原型链查找（显式 map）；fixture 排除 `toString`/`constructor` 等键，在 divergence 记录「JS Object 原型可读、Rust 显式 map」；如 Lead 要求 100% 需另加特殊表。 |
| 8 validate 非 AST 返回 valid | Rust 用强类型 `&Ast` 即可（编译期杜绝误用）；在 fixture 中把 JS 侧该行为标 `js-only` 记录，不要求 Rust 接受字符串。 |
| 9 evaluateWithScore 遗留 | 保留完整实现 + fixture（含 AST 抛错、叶子异常吞掉、IS NULL 排除、OR 不短路）；不顺手改语义。 |
| 10 错误对比 | 建议：8 条解析错 + validate `未知因子: X` 逐字比较；TypeError 只比较抛出类别/触发条件，不比 V8 文案。需 Lead 确认。 |
| 11 递归深度 | 不在 Rust 加静默硬上限；fuzz 限制嵌套深度与平铺长度（见 §1.1.3-6）；若必须设防护上限，选足够大值（如 ≥1024 嵌套/≥100k 链）并标 divergence，不改变生产输入行为。 |
| 12 AST 可变 | Rust 用不可变 `Arc<Ast>`；`_triCompiled` 语义不暴露 mutation fixture；在 divergence 记录「JS 可变 AST 悬垂」不迁移。 |
| 13 null/未知节点 false | 保持 false（不是 null）；fixture 含 null/undefined/数字/未知 type AST。 |
| 14 extract `{}` vs null | 逐位保持（键存在性），fixture 显式断言 `{}`、`null`、`{minAgeMinutes:0}` 三类。 |
| 15 gate arm 边界 | 接受「T1 只覆盖条件表达式字符串，臂谓词归 richer-analysis」；但需 Lead/PM 书面确认并登记 119 臂归属 + 8 个 policyMissing 名；否则 T1 不能宣布其验收口径闭合。 |
| 16 前端镜像解析器 | M6 再定；M6 spec 应决定保留镜像还是复刻 Rust/WASM；在 divergence/风险台账登记前端语义漂移风险；不属 T1。 |

### 1.4 T1 建议补充 fixture（研发前）
汇总：`parse-ast` 增非字符串/空白/深链/缓存；`parse-errors` 8 消息+优先级表；`eval-*` 手构 AST 非字符串与 Map/Object/undefined；`tri-kleene` 顺序后果+knownKeys 全组合+随机递归对拍；`validate` 多错误顺序+null Set；`collect-keys` 三套数值差异；`extract-range` 手构 AST 非字符串右值+全部真实条件；`score` 全示例；`real-premise-confirm`（新增）；`market-maker-types`（新增）；错误/非有限数编码与 compare 规则约定；fuzz 驱动实现与回归文件。

---

## 2. M1-T3 `core-pure-modules.md` 预审

### 2.1 覆盖完整性

#### 2.1.1 已核对一致
- 文件清单：`src/trading-engine/core/` 恰 28 文件，与 §2 归属表逐行对应，无漏/重；`src/core/` 6 个条目 + 子目录均在 §1.2/§2 覆盖。
- 8 个展开模块 `require` 均为 0（实测），符合 §1.1/§3.1。
- `block-clock.js`（L36-118）：构造校验区间 (0,1000) 开区间与错误文案、`timeOf` 五分支（noBlock/首块或倒退/同块/推进含 timeRegress/clampUp/clampDown）、`checkCadence` 含端 0.01、`annotate` 跳过 `!t || timestamp==null` 并只写 vt —— spec §4 与源码一致；A1-A17 真值表/随机流/停顿流/440ms 反证与单测一致。
- `sell-debounce.js`（L29-196）：8 个导出 + 常量顺序、`_isWindowParams` 有限数门、`sellLegDebounceByType` 优先 `sellDebounceByType`（`{}` 不回落）、`resolveSellLegDebounce` 7 步与错误文案、bypass/fire trace（type/forced 键仅在 truthy/===true 时出现、waitMs round 下限 0）、summarize 两趟（第二趟跳过严格旁路、byType 只计合法窗口）、maxSellDebounceMs 含 byType、`localeCompare` 排序 —— spec §5 与源码逐条一致；F21 摘要文本与 spec 一致（`_test_sell_debounce_leg_config.cjs` L568-570）。
- `replay-yield.js`（L28-65）：校验/默认/错误文案、`tick` 严格小于时间片、gap 请求时算/完成时锚、stats 新对象、clock 回拨 —— spec §6 一致；`_test_replay_yield` B1-B5/C2 实测全过。
- `SellConfirmDebouncer.js`（L63-237）：`tickIdentity`（camel/snake、`||` 回退、`logIndex != null`、0 有效）、`_touchTypeKey`、touch 三分支（debounce<=0 3 参 / 已有 pending dedup+suppressed+ticksSeen+seenKeys 封顶 / 新 pending virtual/real）、`_tryFire` 双门与 force、`_fire` 快照键集、`advance` force 含端、clear/clearAll 不动 stats、size —— spec §7 一致；`_test_sell_debounce_mechanisms` / `_test_sell_debounce_leg_config` C 段全过。
- `TickDebouncer.js`（L23-140）：构造、touch 三分支（debounce<=0 的 `touchTs === undefined` 回退、virtual reset burstStart 不改、real 重设 debounceTimer 保留 maxTimer/burstStart、fire 闭包取最新 e.tick）、advance 到期条件与 `fireTs=min(lastTouch+debounce, burstStart+maxWait)`、clear/clearAll —— spec §8 一致；`_test_tick_debouncer` 17/17、block_clock B/C9 实测一致。
- `BuySignalThrottle.js`（L38-123）：构造四舍五入 clamp/缺省、cap→time→tick→记账顺序、半开窗边界、被拦不记账、tickCount 非有限 fail-open、`st.prevFireAt/prevFireTicks` 保存、unanchor 校验与恢复、clear 不清计数 —— spec §9 一致；`_test_buy_signal_throttle` 47 通过。
- `FpRetryTracker.js`（L46-128）：构造默认、register `Number(budget)`/Integer/`signalId==null` no-op/覆盖、pendingOf 引用、noteSkip、tickCheck expired 严格 > 优先于 eval >=、recordResult attempts n/reason||null/pass truthy/耗尽/返回快照、clear/clearAll —— spec §10 一致；`_test_fp_retry_gate` 全绿。
- `platforms.js`（L19-29）：`both` 不含 gang、未知/非字符串落 fourmeme、返回新数组 —— spec §11 一致。

#### 2.1.2 事实错误 / 矛盾（需修）
1. **BlockClock 不变量写错（会误导实现）**：spec §4.3 L161「相邻块间隔 ≥ blockIntervalMs（抬升只会拉大间隔；回钳场景下理论间隔仍 ≥ interval？见 A13 随机流：断言 ≥400ms 在 ±1ms 抖动下；固定 450 节拍无回钳）」。
   - JS 代码（`block-clock.js` L80-83）在 `y >= hi` 时直接 `y = hi - 1`，**没有**防同刻/倒退保护；当连续两个块落在同一秒且前一块已 clampDown 时，第二块也回钳到同一 `lastSecMs+999`，`vt` 相同（间隔 0），且 `clampDown` 再 +1。
   - 独立实测：`new BlockClock()` 依次 `timeOf(103,S)`、`timeOf(104,S)` → `S+999`、`S+999`，stats `{blocks:5? 以独立实例为 (103,S),(104,S) 两调用}` 实际序列 `100:S→S,101:S→S+450,102:S→S+900,103:S→S+999,104:S→S+999`，stats `{blocks:5,clampUp:0,clampDown:2,...}`。测试 A13 的 ≥400ms 只是 seed=20261206 随机流上的经验性质，不是实现不变量。
   - 修正：删掉「恒 ≥ interval」不变量，改写为「正常推进且块所在秒前进时相邻间隔 ≥ interval；同秒连续回钳可出现同刻（gap=0）」；§4.3 真值表/§13.1 增补上述连续回钳用例（必须 fixture 锁定）。
2. **TickDebouncer §8.6 L706 写法与 JS 不符**：`fireTs = touchTs ?? tick.timestamp` —— JS `TickDebouncer.js` L43/L48 是 `touchTs === undefined ? tick.timestamp : touchTs`；`touchTs=null` **不回退**而是原样 null（§8.3 L666 与 §13.4-7 已写对，§8.6 写法会误导）。改为 `touchTs === undefined ? ...`。
3. **TickDebouncer §8.4 L693 尾部 drain 数字文本错乱**：`不是 60200+600000? 实际 620000` —— JS `_test_tick_debouncer.cjs` L114-115 是 `advance(lastTickTs + 10*60*1000)` = `60000+600000` = `660000`，断言 fireTs=`60200`。normative 值 60200 对，但括号文字错（620000/60200+600000 都不对）。改为「而非推进时刻 660000」。
4. **§3 通则「非法构造参数/非法腿配置 throw/Err」与各节矛盾**：`FpRetryTracker`（L46-51）、`SellConfirmDebouncer`（L87-95）、`TickDebouncer`（L23-30）构造函数均**无校验**（接受任意值；Q11 已暴露 SellConfirm debounceMs 缺失 quirk）。应改成「除各节明示无校验者外」；否则 Rust dev 可能加校验导致行为差异。
5. **§13.5-9 `bst_unanchor` 的 oracle 锚点写错**：spec 写「`_test_fp_retry_gate` 无单测？实际 `_test_buy_signal_throttle` 未覆盖 unanchor——需要从 JS 真值补录」。实际 `test/_test_entry_premise.cjs` L786-812 有 J1 / J2 / J2b 三组完整 unanchor 断言（J1：早买撤回后 1500 可发、第二次撤回 false、次数帽不回退；J2：不撤回时 1600 被冷却拦；J2b：未知票/早于锚/超 2s/NaN/undefined 全 false 且锚不动，4000 满 3s 放行）；J1/J2/J2b 本次实测通过。应把它们列入 §1.3/§13.5/§14.2 的测试锚点（`_test_fp_retry_gate` 确实不测 unanchor，但 `_test_entry_premise` 测）。
6. **§5.3 `summarizeSellLegDebounce` 的 localeCompare 说明有自相矛盾措辞**（L350）：「`冻结800ms` 排在 `冻结8000ms` 之前/之后取决于字符比较……故 `冻结8000ms` 排在 `冻结800ms` 前」——前半句不该有「之前/之后」二选一。实测当前 Node `localeCompare` 与码点序都给 `8000ms` 在 `800ms` 前（见 §0.2），建议直接写死结论并给 fixture。
7. **§7.5 `SellConfirmDebouncer` 缺 `debounceMs` 缺省 quirk 未展开**：Q11 已提，但 §7.2 L517 只说「undefined <= 0 false，建 pending 时 timer/比较用 undefined 行为见下」；下游 §7.5/§7.6 未写清「undefined 时 elapsed>=undefined 恒 false、real `setTimeout(fn, undefined)` 视为 0ms 但 `_tryFire` timeOk 仍 NaN→false，maxTimer 仍可 force」。需在 §7 正文写明 JS 行为并决定 Rust 构造函数策略（建议：要求 `Option<f64>` 显式传值，`sellDebouncerCtorParams` 提供 0；不伪造 undefined 语义，标 divergence）。
8. **§5.4 消费侧 `_sellDebounceTypeKey` 门控条件漏写**：spec 说「优先门层分类产物 `pointType.type`，无产物时现分类」；实际 `AbstractTradingEngine.js` L2924-2930 先 `if (!strategy || !strategy.sellDebounceByType) return null;` —— **腿无 sellDebounceByType 时不分类、typeKey 恒 null**；有 byType 且 `fsf.pointType.type` 为字符串才用，否则现分类。补上这一门控。
9. **§10.3 `recordResult` 标题自相矛盾**：L834「`pass === true`（JS truthy？代码 `if (pass)`，所以任何 truthy 走 pass）」——标题应为 `if (pass)` truthy（`verdict` 也是 `pass ? 'pass' : 'reject'`）；改标题并决定是否把非布尔 truthy 纳入 fixture（建议纳入 lock quirk）。
10. **`SellConfirmDebouncer` §7.4 step 7 漏写 `existing.tick` 不被后续 touch 更新**（JS L119-141 只改 ticksSeen/seenKeys，不改 `existing.tick`）；§13.3-1 已说 fire 带首真 tick，但 §7.4 明写更稳妥。

#### 2.1.3 可执行性缺口
1. **real 模式时钟/定时器契约与现有 `richer-core::time::Clock` 冲突**（spec Q10 / §3.4）：
   - JS 两个 debouncer real 模式直接读 `Date.now()` 与 `setTimeout/clearTimeout`（`SellConfirmDebouncer.js` L111/L139/L154-165/L184-185/L218-219；`TickDebouncer.js` L43/L70/L77-86/L121-122）。
   - 现有 `rust/crates/richer-core/src/time.rs` L3-6 定义 `pub trait Clock { fn now_ms(&self) -> i64; }`（整数毫秒）；而 T3 spec §3.2 要求时间/间隔用 `f64`（`blockIntervalMs` 可小数、虚拟 `fireTs` 可小数毫秒），`ReplayYielder`/debouncer fake clock 可能用小数时刻。需二选一：保留 `Clock<i64>` 用于 real 墙钟 + 状态机内部 f64；或新增/扩展 f64 时钟 trait（不要破坏 M0 既有 API）。
   - `TimerScheduler` trait 只提了 `set_timeout(ms, cb)`/`clear(handle)`，未定义：句柄类型、到期同刻时的排序（Node 同延迟通常按插入序；debounceTimer 与 maxTimer 竞争时谁先 fire 影响 `fired`/`forced`/onFire 次数）、回调内再次 touch/clear 的重入语义。必须写成可执行契约 + 假调度器 fixture 步进协议（见下）。
2. **fixture schema 不足以执行状态机/real 模式**（§13 开头）：
   - 缺非 JSON 值编码（§13.1-7 明确含 `NaN`、`undefined`；§13.5-1 含 `NaN`/`Infinity`）——沿用 T1 的 `$jsNumber`/`$jsUndefined` 约定并写进 core fixture schema。
   - 缺错误期望编码（ctor/sell-debounce throw 的 message 子串/全文）。
   - `steps` 只有「`{op, ...}`」抽象字样，未命名 op 集合与返回捕获。建议明确：`touch(addr, tick, legOpts)`、`advance(nowTs)`、`clear(addr)`、`clearAll()`、`admit(token, now, tickCount?)`、`unanchor(token, emissionMs)`、`register(...)`、`tickCheck(...)`、`recordResult(...)`、`noteSkip(...)`、`pendingOf(...)`、`size()`、`stats()`、`blockClock.timeOf(...)`、`annotate(...)`、`checkCadence()`、`yielder.tick(now?)`/`complete(pending, now)`、`advanceClock(ms)`、`fireDueTimer(handle/id)`；每步输出 `returns` + 可选 `stats`/`pending` 快照；`seenKeys` 以插入序数组记录（JS Set 迭代序）；`-Infinity` 锚内部态如何表达。
   - real 模式 fixture 不能由真实 `sleep` 录制（JS 原测有 sleep 波动）；需在 JS 侧用 global stub（假 `Date.now` + 假 `setTimeout/clearTimeout` 队列）生成确定性 transcript；spec 需给出该 harness 的协议，Rust 侧用同协议假调度器重放。
3. **BlockClock/serde 字段名未定**：§4.6 `BlockClockStats` 字段 `clamp_up/clamp_down/time_regress/no_block` 未写 `#[serde(rename_all="camelCase")]`，JS `stats` 是 `clampUp/clampDown/timeRegress/noBlock`；`CadenceReport` 只有注释 `{ok, clamp_down_ratio, blocks, clamp_down}` 未定义 Rust 类型/序列化名。对拍 JSON 需逐键一致，请明确 camelCase 映射或 typed compare。
4. **`BlockClock::annotate(&mut [serde_json::Value])` 与 M0 `Tick` 类型**：现有 `rust/crates/richer-core/src/types.rs` `Tick.timestamp: Option<i64>` 无 `vt` 字段；BlockClock 的 `vt` 是 `f64`（可小数）。需定义 `vt` 承载（扩展 Tick 加 `vt: Option<f64>` 或对拍用 `Value`），并注意 serde 序列化 `vt` 小数精度（compare 容差 1e-9）。
5. **非有限数在 compare 层不可表示**：`scripts/rust-parity/compare.cjs` L40-46 `numbersEqual(NaN,NaN)` 返回 false（SafeInt false → `a===b` false → diff NaN → 容差比较 false）；`rust/crates/richer-core/src/compare.rs` 的 `numbers_equal` 同理，且 `serde_json::Value` 无法存 NaN/Infinity。若任何输出含非有限数（异常输入下的 `vt`/`fireTs`/`reason` 等），对拍路径需约定编码或明确 fixtures 只覆盖有限输出；写进 README/契约或 spec。
6. **`sellDebouncerCtorParams` Rust API 形状**（§5.5 L401）：JS 返回对象含 `onFire` 引用并断言 `cp.onFire === fn0`（`_test_sell_debounce_leg_config.cjs` L160-162）；Rust 建议函数无 onFire 参数但返回结构也无 onFire，fixture 无法表达「原样透传」的断言。建议改为 `sell_debouncer_ctor_params(mode: &str, on_fire: F) -> SellDebouncerCtorParams<F>` 或明确「onFire 由消费方单独持有，fixture 跳过该字段断言（标 js-only）」。
7. **`_test_gang_architecture.cjs` 本机运行 120s 超时**：spec §14.2 要求把它列为 JS 锚点；A 段 platforms 断言在文件头部但整文件在本机未完成（可能与环境初始化/等待有关，未深查，已终止进程）。建议 §14.2 标注「全文件运行需先定位耗时/挂起原因；platforms.js 语义可单独用 A 段或 `_test_backtest_case_channel` E4 + 独立小脚本锁定」。

### 2.2 归属与范围（任务卡点）

#### 2.2.1 归属表准确性（§2）
- **遗漏文件**：无。`src/trading-engine/core/` 28 文件全部在表；`src/core/` 的 `token-pool.js`、`fresh-wallet-profiles.js`、四个 API 目录、`narrative/` 均列。
- **依赖/纯性标注错误或不完整**：
  1. `factor-sell-filter.js`（表 L68 依赖写「无（FA 因子表输入）」）：实际 L100-101 `require('./stall-sell-leg')`、`require('../../market-analysis/market-maker-types')`。不是零依赖；M3 排序需 stall-sell-leg 在前。
  2. `sell-gate-layer.js`（表 L67 依赖写「同口径转录自 factor-sell-filter；sell-point-type policy」）：实际 L107-116 还 require `stall-sell-leg`、`sell-point-type-router`、`market-maker-types`、`profit-lock-exit`、`dip-bounce-exit`、`entry-small-sell-bundle-exit`、`mm-shape-monitor`；依赖面被低估。
  3. `gate-layer.js`（表 L66 依赖写「cheat-grade、buy-point-result-mapper 常量」）：实际 L23-24 之外，L395 还 lazy require `market-analysis/tpa-gate`（tpa-gate 自身依赖 tpa-conviction 等）。M3 依赖图需补。
  4. `token-create-meta.js`（表 L72 依赖写「常量 FLAP_TOTAL_SUPPLY/GANG_TOTAL_SUPPLY（lazy require）」）：实际 L32/L35 lazy require **collector 模块** `../../collectors/flap-ankr-ws-collector` / `gang-ankr-ws-collector`（重模块，且 gang collector 属停用留档面）。M2 移植时不能把「纯函数」直接放核心 crate 而拖入 collector 依赖；应把两个常量下沉到纯模块/常量 crate 或传参，并在归属表注明。
  5. `FactorBuilder.js`（表 L74 纯性「✅ 多为纯函数」）：实际 L892 lazy `require('../../services/FourMemeFactorAggregator')`，并非纯函数；若放 M1/M2 需确定与 richer-fa 的依赖方向，不能归 `richer-core`。
  6. `external-trailing-exit.js`（表 L79）：依赖 `decimal.js`；需统一为 `richer-core` Decimal 类型（M0 已有 `richer-core/src/decimal.rs`），否则 M4 crate 与核心 Decimal 语义两套。
  7. `entry-premise.js`（表 L70，Q2）：依赖 `strategies/ConditionEvaluator`（richer-strategy），test-matrix 建议 `richer-strategy`；spec 建议 `richer-analysis`。若放 richer-analysis，需确认 analysis→strategy 的 crate 依赖方向允许（比 strategy→core 反向更自然），或归 richer-strategy M1/M3。
  8. `src/core/fresh-wallet-profiles.js` 表 L87 标 M1 伴随 FA（非纯）；spec §1.2 正确，但 M1 任务卡未写该文件（T4 规格应显式包含或拆出数据适配）。
  9. `live-trader`/`collector` 停用项等其余表项与代码一致（sell-gate-layer SG8 7 门、gate-layer GL2 链序 fp/tpa/af/cheat/bp 等已核对）。
- **T3 spec 范围外但 M1 依赖阻塞**：M1-T4（richer-fa 全量因子键）实现 `FourMemeFactorAggregator.js` 时直接 require：
  - `src/trading-engine/TrendDetector.js`、`src/trading-engine/HolderTrendDetector.js`（零依赖纯，但未在 T3 §2 表中！）
  - `src/trading-engine/pre-check/aggregator-routers.js`（常量；FA L84）
  - `src/market-analysis/cheat-grade.js`（及 `cheat-result-mapper.js`、`act-stage.js`）— 表归 M3
  - `src/market-analysis/launch-price.js`（零依赖纯）— 未列归属
  - `src/trading-engine/core/burst-cooldown-exit.js` — 表归 M3
  - `src/market-analysis/buy-point-snapshot.js`（→ `cheat-snapshot.js`、`launch-price.js`）— 未列
  - `src/market-analysis/sell-point-type-router.js` — 表未列（M3）
  - `src/market-analysis/mm-shape-monitor.js` — 未列
  - `src/market-analysis/entry-small-sell-bundle-exit.js` — 未列
  - `src/market-analysis/holder-concentration-factor.js` — 未列
  - `src/market-analysis/profit-lock-exit.js` — 未列
  - `src/market-analysis/market-maker-types.js`（ConditionEvaluator/sellPointType 语料与 strategy 共用）— 未列
  - `src/trading-engine/core/FactorBuilder.js`（lazy require FA）
  Lead 必须裁定：这些纯 helper 是提前并入 M1（推荐把零依赖纯叶子 `launch-price` / `market-maker-types` / `TrendDetector` / `HolderTrendDetector` / `holder-concentration-factor` / `act-stage` / `cheat-result-mapper` / `mm-shape-monitor` / `entry-small-sell-bundle-exit` / `buy-point-snapshot`+`cheat-snapshot` / `burst-cooldown-exit` 归 M1 或明确允许 M1 跨依赖 M3 crate），否则 M1-T4 无法在 Milestone 顺序内落地/对拍。

#### 2.2.2 5 个建议纳入 M1 的纯模块
**同意纳入 M1（richer-core），但有前置条件**：`SellConfirmDebouncer`、`TickDebouncer`、`BuySignalThrottle`、`FpRetryTracker`、`platforms` 均零 `require`、无 DB/网络、时钟全入参（real 模式除外），是 M2 回测与 M5 引擎共用机制核；避免各写两份。前置条件：
1. 先解决 §2.1.3-1 的 Clock/Timer trait 契约（或明确 M1 只交付 virtual 状态机 + trait 定义，real driver/M5 定时器实现后置）。
2. 更新 `docs/rust-migration/ledger.json` `core.pure-modules.js` 清单与 `test-matrix.json` suggestedCrate（现分别散在 richer-strategy/richer-analysis/richer-engine/excluded-candidate）。
3. `platforms` 的 gang 回归锚点在 stop 测试 `_test_gang_architecture` 里（excluded-candidate）；M1 fixture 应独立覆盖 `resolvePlatforms` 全表（§13.8 已计划），不依赖 gang 引擎测试。

#### 2.2.3 其它建议纳入 M1 的纯模块
- **建议 M1（richer-fa 伴随）**：`src/trading-engine/TrendDetector.js`、`src/trading-engine/HolderTrendDetector.js`（零依赖纯算法，FA L80-81 必需）。
- **建议 M1（richer-strategy）**：`src/market-analysis/market-maker-types.js`（零依赖纯 + 条件串生成器，T1 fixture 语料、sell-point-type-router、stall-sell-leg、point-type-router 都用；归属表未列）。
- **建议 M1（richer-fa / 常量）**：`src/market-analysis/launch-price.js`（零依赖纯，FA L87 的 currentVsLaunchPct 分母、BP/CD 同源）、`src/market-analysis/act-stage.js`（零依赖纯，cheat-grade/FP 共用）、`src/market-analysis/holder-concentration-factor.js`（零依赖纯，FA L11980 lazy 引用）、`src/market-analysis/cheat-result-mapper.js`、`src/market-analysis/cheat-grade.js`（零依赖/仅依赖前者，FA L86 用常量 CHEAT_LEVEL_SCORES）、`src/trading-engine/pre-check/aggregator-routers.js`（零依赖常量，FA L84）。
- **勉强 M1/或 M2 前置纯叶子**：`src/market-analysis/mm-shape-monitor.js`（仅依赖 market-maker-types）、`src/market-analysis/entry-small-sell-bundle-exit.js`（零依赖）、`src/market-analysis/buy-point-snapshot.js`+`cheat-snapshot.js`（只依赖 launch-price；FA L92 只用 detectSwings，可裁剪）、`src/market-analysis/profit-lock-exit.js`（纯常量/签名，stall-sell-leg/sell-gate-layer 需要）。
- `src/market-analysis/factor-pre-buy-check.js`（零依赖、119 臂谓词）不是 M1 core/strategy 范围，但必须由 M3 spec 逐臂覆盖（见 T1 §1.1.4-11）；`src/market-analysis/tpa-gate.js`/`tpa-conviction.js` 等 M3 分析逻辑不属 M1。
- `FactorBuilder.js` **不建议**入 M1 核心（见上，非纯且有 FA lazy 依赖）。

### 2.3 阻止 Rust 实现的缺口/矛盾（blocking）

- **B-T3-1（BlockClock 不变量矛盾）**：§4.3 L161 与 JS `block-clock.js` L82-83 矛盾；按现文实现可能给 Rust 加「保证 gap≥interval」逻辑，破坏逐位对拍。必须修正正文 + §4.3 真值表 + §13.1 增补同秒连续回钳用例。
- **B-T3-2（real 模式 Clock/Timer 契约不可执行 + 与现有 Clock 冲突）**：Q10 未定；现有 `richer-core/src/time.rs` L3-6 `Clock::now_ms -> i64` 与 spec f64 时间模型不一致；`TimerScheduler` 句柄/同刻排序/重入语义未定义；real 模式 fixture 生成协议（假 Date.now/setTimeout）未给出。在解决前，`SellConfirmDebouncer`/`TickDebouncer` 的 real 模式无法保证逐位实现与对拍（virtual 模式不受影响）。
- **B-T3-3（fixture schema 不可执行）**：缺 `$jsNumber`/`$jsUndefined` 等非 JSON 编码、错误期望格式、状态机 `steps` op 名/返回/快照（尤其 Set/Map/内部 `-Infinity` 锚）、real 假调度步进协议；且 compare.cjs/compare.rs 对 NaN 判不等、serde_json 不能存非有限数——不先定契约，fixture 无法录制/比较。
- **B-T3-4（M1 归属/里程碑依赖）**：M1-T4 FA 实际依赖多个表内归 M3/未列的模块（清单见 §2.2.1）；`core.pure-modules.js` 扩列 5 项需 Lead 确认（Q1）；归属表依赖多处写错（factor-sell-filter / sell-gate-layer / gate-layer / token-create-meta / FactorBuilder）。影响 T3→T4 的接口与 crate 划分，须 Lead 裁定后更新 ledger 再分工。
- **B-T3-5（测试锚点）**：`unanchor` 现成 oracle 在 `_test_entry_premise.cjs` L786-812（J1/J2/J2b，已实测通过），spec §13.5-9 误称无单测；修正锚点并据此补 fixture（不影响实现，但影响验收证据链）。

### 2.4 T3 OPEN-QUESTIONS QA 建议

| # | 建议 |
|---|---|
| Q1 归属扩列 | 同意 5 模块入 M1/richer-core；同步 ledger 与 test-matrix；以 Q10 trait 契约为前置。 |
| Q2 entry-premise | crate 归 richer-strategy（依赖方向自然、ConditionEvaluator 同 crate）；里程碑可 M1（纯函数，point-type/策略需）或 M3，由 Lead 定；不要放 richer-core（会引入 core→strategy 反向依赖）。 |
| Q3 FactorBuilder | 归 richer-fa（随 M1-T4）或 richer-backtest（M2）；**不得**归 richer-core 纯模块（L892 lazy require FA）。 |
| Q4 JS Number::toString | 建议在 richer-core 提供统一的 JS 数值格式化 helper（含 Number::toString 最短往返/指数阈值语义），摘要标签、reason 字符串、收尾日志共用；fixture 先锁现行整数/常规小数，非配置域超大/科学计数法逐字对比需 Lead 明确。 |
| Q5 BlockClock 字符串强转 | 建议 Rust 公开 API 用 typed f64（非数值直接 Err）；fixture 只喂 JSON number；把 `'250'`/`timeOf('100')` 这种 JS quirk 记入 divergence（若 Lead 要求任意 JSON bit 对拍，再加 Value adapter 复刻 Number()）。 |
| Q6 localeCompare | 采用确定性码点/UTF-8 序比较器并在 fixture 锁当前全部标签（实测当前标签集 localeCompare 与码点序一致）；文档化「ICU 全量排序不复刻」，未来出现非 ASCII/特殊标点 id 时重评。 |
| Q7 BuySignalThrottle 内部锚 | 内部表示自由（`Option<f64>` + `Option<Option<f64>>`）；对外只输出 `{ok,fireCount|reason}`、`unanchor bool`、getters；不要求序列化内部状态；补齐 J1/J2/J2b fixture（含 diff=2000 恰界、diff=2001、多次 admit、首次撤回）。 |
| Q8 FpRetry 强转与 reason | 建议在 tracker 入口保留 JS `Number(budget)` 与 `reason || null` 语义（成本低且 fixture 可锁）；typed adapter 可作为上层约束；明确非字符串 truthy reason 原样保留或按 Q8 裁定。 |
| Q9 非字符串 typeKey | 引擎域恒字符串；建议 Rust 签名 `Option<&str>`，fixture 只锁 7 个 sellPointType id + 未知字符串 + null/空串；数字 typeKey 匹配 `'5'` 键返回 number 的 JS quirk 标 js-only（或返回值用 Value 保留类型，二选一由 Lead 定）。 |
| Q10 real 模式定时器抽象 | trait + 纯状态机放 richer-core（复用/协调现有 `Clock`，建议 real 墙钟可用 i64→f64 转换，fake clock 用 f64）；`TimerScheduler` trait 定义句柄、同到期排序、clear 语义；M5 实现真实定时器；补假调度器协议与 fixture。 |
| Q11 debounceMs 缺失 quirk | 建议 Rust 构造要求 `debounceMs: f64` 显式传入（或 `Option<f64>` 缺省 0 与 `sellDebouncerCtorParams` 一致）；不复制「undefined 永不 fire」怪语义，记 divergence；fixture 只走引擎形状或显式记录 js-only。 |
| Q12 尾 drain 常量 | M2 spec 锁定：TickDebouncer `advance(lastTickTs + 10min)`；SellConfirmDebouncer `advance(lastTickTs + _maxSellDebounceMs + 1)`；当前值写入 M2 任务卡与 fixture。 |
| Q13 `_test_replay_yield` A 段 | 同意不 1:1 移植 A（Node 事件循环饿死为本机现象复现）；test-matrix 标 A=js-only；Rust 以注入时钟/调度的统计语义 + C2 决策中性测试覆盖；验收报告说明 JS A 仍保留回归。 |

### 2.5 T3 建议补充 fixture（研发前）
- `block-clock.json`：增补 §2.1.2-1 同秒连续 clampDown（`(103,S),(104,S)` → `S+999,S+999`, clampDown=2）、clampDown 恰 999 边界、clampUp 后同秒、timeRegress 同秒/跨秒、reanchor 后状态、`annotate` 对 `timestamp:0` 行/`block_number:null` 行（noBlock++ 但 vt=ts 且计数）、缺失 timestamp 不产生 noBlock、同一 tick 对象重 annotate 覆盖、cadence 边界（0 blocks、100/1 ok、100/2 fail、200/2 ok=1%、200/3 fail）、随机流 200×400 全部种子/统计、停顿流 N=20000/STALL_EVERY=400、440ms 流、`blockIntervalMs:'250'`（依 Q5 决定是否入 fixture）、NaN/Infinity/undefined 输入编码。
- `sell-debounce.json`：B1-B20 全量 + B13 扩展（键值 null/undefined 在场、数组/字符串/数字、空键串）、错误文案逐字（含 JSON.stringify 缺省 undefined 键、键序 bypassDebounce/sellDebounce、id 缺失 `?` vs `undefined`、`sellDebounce` 非对象/数组）、fire trace 半毫秒舍入矩阵（0.5→1、1.5→2、2.5→3、-0.5→0、超 `1e9`？按 Q4）、typeKey 数值/空串/number 0、summarize 全部 F21 摘要 + 800/8000/localeCompare 边界 + 无卖腿/非法卖腿 throw + byType 仅合法窗口 + 第二趟严格旁路跳过、max 含 bypass 腿合法 byType + raw byType、`sellDebouncerCtorParams` 字段/默认（onFire 用 js-only 标）。
- `sell-confirm-debouncer.json`：§13.3 1-12 全量 + 明确 fake timer steps 协议；补 `existing.tick` 不变、`advance` 遍历序（Map 插入序）、onFire 内 touch/clear 重入、force 与 maxWaitMs<=0/armed false、`debounceMs` 缺失/NaN（若纳入）、`touch` virtual debounce<=0 tick=null TypeError、`seenKeys` minTicks=0/1/3 封顶、dedup key 同 tx 不同 logIndex、txHash=''/0 回退、logIndex=null 回退 tx_hash 的 log_index、clearAll 后 stats 不变。
- `tick-debouncer.json`：§13.4 1-9 全量 + fake timer 协议；补 touchTs=null/0/小数、virtual tick=null、debounceMs<=0 且 touchTs=null 的 fireTs=null、maxWaitMs=0/负/NaN、clear/clearAll stats 保持、advance 内 onFire touch 同 token 的重入、多 token fire 顺序（Map 插入序）。
- `buy-signal-throttle.json`：A/A9 全量 + `_test_entry_premise` J1/J2/J2b 全量 + diff=2000 恰可撤/2001 拒、首次撤回后再次 admit 锚恢复、两次 admit 只撤最近、clear 保留三计数、cap 优先于 cooldown、tickCount 字符串/Infinity/NaN/undefined fail-open、分数参数 floor（负/0.5）、reason 三条精确串（含大数/小数格式化，依 Q4）。
- `fp-retry-tracker.json`：B/C/E 全量 + horizon 边界 30000/30001、expired 优先于 eval、attempts 返回数组浅拷贝隔离、覆盖旧 pending 与 no-op 不覆盖、budget '2'/true/null/''/1.5/Infinity、pass 非布尔 truthy、reason ''/0/false/null/undefined/非字符串 truthy（依 Q8）、noteSkip 不改时间/预算、clear/clearAll、pendingOf 引用语义。
- `replay-yield.json`：B1-B5 + C2 + log format + validation 6 非法 + 缺省/2.5 合法 + `createReplayYielder(null)`（js-only）+ 请求/完成不同刻 maxGap + 回拨 + stats 新对象 + scheduler 抛错（js-only）。
- `platforms.json`：§13.8 全表 + 多次调用独立数组（Rust 单测）+ `DUAL_PLATFORM` 常量。
- 全 fixture 文件统一 schema：增加 `$jsNumber`/`$jsUndefined`、elided/缺失字段表达、错误期望、`steps` op 命名与输出捕获、pending/stats 快照序列化（Set→插入序数组、内部 -Infinity 锚明确是否输出）、baselineCommit/seed/sourceTest。

---

## 3. 综合建议的研发前动作（按优先级）

1. **Lead/PM 裁定**：
   - T1 OPEN-10（错误对比规则）、OPEN-15（gate arm 边界 + 8 个 policyMissing 名归属）、OPEN-7/11/12（原型链/深度/AST 可变）与 T3 Q1/Q2/Q5/Q9/Q10/Q11。
   - M1 归属：5 模块扩列；FA 依赖的零依赖纯 helper 提前入 M1 或明确跨里程碑依赖；修正归属表 6 处依赖/纯性。
2. **spec 作者修文档**：
   - T1：补 `_walkBuyRange` 表行与计数、5 种节点、`premise.confirmCondition`+`notMarketMakerBuyTypeCondition` 语料、`_test_corrective_reentry` 基線红说明、行号、parseFloat/正则/Number 细则、非字符串 AST 语义、错误/非 JSON fixture 契约。
   - T3：修 BlockClock 不变量与同秒连续回钳真值表、TickDebouncer `??` 与 620000 文本、SellConfirm debounceMs 缺失说明、§3 通则限定、`_test_entry_premise` unanchor 锚点、`_sellDebounceTypeKey` 门控、recordResult truthy 表述、serde camelCase、Clock/Timer 契约与 fake-timer fixture 协议、fixture schema 编码。
3. **实现 fixture 平台前**：实现 `scripts/rust-parity/fuzz.cjs` 真实 JS oracle 驱动与录制脚本；生成 `rust/fixtures/strategy/conditions/*` 与 `rust/fixtures/core/*`；在 JS 侧先跑全量录制并确认 `_test_*` oracle（T1 相关全绿；`_test_corrective_reentry` 修复或排除其红断言；`_test_gang_architecture` 挂起原因定位）。
4. **实现顺序建议**：先 T3 virtual 纯函数（block-clock/sell-debounce/replay-yield/SellConfirm/Tick virtual/BuySignalThrottle/FpRetry/platforms）+ T1 ConditionEvaluator 核心（解析/二值/三值/validate/collect/extract/score），再补 real 定时器 driver 与全部 fixture parity；Rust 单测与 `compare.cjs`/`compare.rs` 全量跑过后再进 QA 正式验证。

---

## 4. 附：本次检查到的边界/反证摘录（供 fixture 绘制参考）

- `ConditionEvaluator`：`a > 1e+3` → `right:"1e"`；`a > 1)` 不抛错；`OR a > 1`/`AND a > 1` → `期望比较运算符`；`a ISNOT NULL` → `IS 后期望 NULL`；`validateCondition('unknownVar > 1', new Set())` → `{valid:true}`；`collectFactorKeys('d == 12abc AND e == Infinity')` → `{d,12abc,e,Infinity}`；`extractBuyRangeFromCondition('age < \'3\'')` → `{maxAgeMinutes:3}`；`age < ''` → `{maxAgeMinutes:0}`；`age > 1 OR age < 2` → `{}`；`evaluateTri('1 == 1 AND x > 1', null, null)` → throw；`_test_fa_backtest_speedups` E1 800×6 对拍。
- `BlockClock`：同秒连续回钳 `(103,S)`/`(104,S)` 均 `S+999`、clampDown=2；`(400,S+1000),(401,S)`→`S+1450`、timeRegress=1；停顿流 20000 块 clampDown=0、平均间隔≈452.5 失败反证；440ms 流 450 失败/440 通过。
- `SellConfirmDebouncer`：T109 3 真笔×双投递 deduped=3/suppressed=2 凑不满 minTicks=5；T109b 6 真笔×12 交错 ticksSeen=5/deduped=6，minTicks=10 不 fire；seenKeys 上界 `≤minTicks+1`（minTicks=3 时 30 key 封顶 4）；T270 上限 3s 时 BUY 到达 forced=true/ticksSeen=0/fireTs=BUY，上限 60s 时非强制等证据，死票 T0+59999 不 fire、T0+60000 强制。
- `TickDebouncer`：`advance(35000)` 对 touch 25000/debounce 200 → fireTs=25200；touch 0,300,600,900/maxWait 1000 → advance 1200 fireTs=1000；尾 drain `advance(660000)` → fireTs=60200。
- `BuySignalThrottle`：`unanchor` 可撤首次发射（prevFireAt=-Infinity 存在），恢复后下次 admit 立即可发；J1/J2/J2b（`_test_entry_premise.cjs` L786-812）。
- `FpRetryTracker`：horizon 严格 >30000 expired，恰 30000 不 expired；expired 优先于 eval；register no-op 不覆盖旧 pending。
- 打包/注册表：pointType 提取区间与 spec §3.3 全表一致；62 腿提取仅 `highProfitNoBackingExit` → `{0.5}`；7 个 premise.confirmCondition 未入矩阵。
