# richer-strategy · StrategyEngine 加载 / 校验 / 腿组装语义规格（M1-T2）

> 状态：spec 完稿，待 QA 预审 / rust-dev 实现
> 语义基线：`093732b3`（JS 冻结 tag `rust-migration-base-20261224`）
> JS 源：`src/strategies/StrategyEngine.js`（891 行，单文件；依赖 `./ConditionEvaluator`，按需 lazy require `sell-point-type-router` / `sell-gate-layer`）
> 目标 crate：`richer-strategy`
> 台账条目：`docs/rust-migration/ledger.json` → `modules[id="strategy.engine-legs"]`
> 任务卡：`docs/rust-migration/tasks/M1-T2-strategy-engine-legs.md`
> 依赖 spec：`docs/rust-migration/specs/richer-strategy/condition-evaluator.md`（T1，AST/parse/evaluate/validateCondition/collectFactorKeys/extractBuyRangeFromCondition）、`docs/rust-migration/specs/richer-core/core-pure-modules.md`（T3 §5 `sell-debounce.js`、§7 `SellConfirmDebouncer`）

本文件是**可执行语义规格**：一切行为以 JS 代码逐行核对为准，不以注释或记忆代替。Rust 必须与 JS 逐位对拍（bool/string/结构/数组顺序逐位；浮点 ≤1e-9；缺失字段 ≠ null；见 `docs/rust-migration/README.md`）。**本 spec 不修改任何策略语义**；JS 自身遗留/歧义集中列在第 6 节 `OPEN-QUESTION`。

---

## 0. 范围

### 0.1 `src/strategies/StrategyEngine.js` 导出与全部方法

模块级导出（`module.exports`，8 项）：

| 导出 | 类型 | 说明 |
|---|---|---|
| `StrategyEngine` | class | 策略装载/求值引擎 |
| `normalizeSellDebounce` | function | 卖腿 `sellDebounce` 段内形状/值域归一（不判三键齐全） |
| `normalizeSellLegDebounce` | function | 卖腿去抖整腿二选一归一（旁路 / 确认窗；含 byType） |
| `normalizeSellDebounceByType` | function | `sellDebounce.byType` 归一（卖出点位类型覆盖） |
| `normalizeSellKind` | function | 卖出信号二分类（`proactive` / `detection` + `passGate`）归一 |
| `normalizeSignalGate` | function | `signalGate` 信号源门链段归一 |
| `SIGNAL_GATE_BP_LEVELS` | `string[]` | `['good','neutral','poor','insufficient']`（导出但未被 `loadStrategies` 直接引用，供消费方/单测） |
| `SELL_DEBOUNCE_KEYS` | `string[]` | `['debounceMs','minTicks','maxWaitMs']`（顺序=报错/展示/归一键序） |

> `normalizeCards` 是模块内私有函数（**未导出**），行为必须迁移（见 §1.5.1）。

`StrategyEngine` 方法与实例状态（constructor + 12 methods；另含实例字段 `_evaluator`）：

| # | 方法 | 语义摘要 |
|---|---|---|
| 0 | `constructor(config = {})` | `_strategies=[]`；`_evaluator=new ConditionEvaluator()`；`if (config.strategies) this.loadStrategies(config.strategies)`（只传 1 参 → 三键集全 null=不校验） |
| 1 | `loadStrategies(strategyConfigs, availableFactorIds=null, preBuyAvailableFactorIds=null, gmgnAvailableFactorIds=null)` | 装载+归一+校验+按优先级稳定排序；首个错误 console.error 后**原样 rethrow** |
| 2 | `evaluate(factorResults, tokenAddress, timestamp=Date.now(), tokenData=null, actionFilter=null, opts=null)` | 遍历 eligible 策略求 `evaluate(condition)`；返回首个 true（数组已按 priority 排序）；无 → null |
| 3 | `_isStrategyEligible(strategy, tokenData, timestamp, actionFilter, excludeIds)` | `evaluate` / `mayTrigger` 共用资格过滤（§3.2） |
| 4 | `mayTrigger(factorResults, tokenAddress, timestamp=Date.now(), tokenData=null, actionFilter=null, opts=null, knownKeys=null)` | 三值预筛：任一 eligible 策略 `evaluateTri !== false` → true；全部确定 false → false；评估异常 catch → true（安全侧） |
| 5 | `evaluateCondition(condition, factorResults)` | 任意条件（字符串/AST）求值；异常 catch → `console.warn` + **false（fail-closed）** |
| 6 | `getStrategy(strategyId)` | `_strategies.find(s => s.id === strategyId)`（同 id 取首个；无 → undefined） |
| 7 | `getAllStrategies()` | `[...this._strategies]` 浅拷贝数组（元素同引用） |
| 8 | `setStrategyEnabled(strategyId, enabled)` | 找得到 → `strategy.enabled = enabled`（**不做布尔归一**）并 `console.log`，返回 true；找不到 false |
| 9 | `getStrategyStatus(strategyId, tokenAddress, timestamp=Date.now())` | 找不到 → null；否则**仅 5 键** `{id,name,action,priority,enabled}`（`tokenAddress`/`timestamp` 未使用） |
| 10 | `getAllStrategiesStatus(tokenAddress, timestamp=Date.now())` | `_strategies.map(s => getStrategyStatus(s.id,...))` |
| 11 | `getStrategyCount()` | `_strategies.length` |
| 12 | `getStatusSummary()` | `{totalStrategies, enabledStrategies, strategies:[{id,name,action,maxExecutions,priority,enabled}]}` |
| 13 | （`_evaluator` 持有） | 解析/三值编译缓存按引擎实例共享（见 T1 §2.8） |

### 0.2 边界与相关文件（归属/接口）

| 文件 / 函数 | 与本模块关系 | 归属建议 |
|---|---|---|
| `src/strategies/ConditionEvaluator.js` | `loadStrategies` 调 `parseCondition`/`validateCondition`；`evaluate`/`mayTrigger`/`evaluateCondition` 委托 | `richer-strategy`（T1，已有 spec） |
| `src/trading-engine/core/FactorBuilder.js` → `getAvailableFactorIds()` | FA 因子键集来源：硬编码 59 键 ∪ `new FourMemeFactorAggregator({}).getFactorKeys()`（基线并集 **490** 键，硬编码 59 键全为 FA 子集，无额外键） | `richer-fa`（键集接口；本模块只消费 Set） |
| `src/trading-engine/pre-check/PreBuyCheckService.js` → `static getConditionFactorKeys()` | PreBuy 条件键集：空壳跑 `_evaluateWithCondition` 捕获 `_safeEvaluate` 实收 context 的 `Object.keys`（基线 **82** 键，见 §2.2） | `richer-strategy` 键集常量（停用服务只保留键集校验） |
| `src/trading-engine/pre-check/GmgnRiskCheckService.js` → `static getConditionFactorKeys()` / `GMGN_CONDITION_FACTOR_KEYS` | GMGN 条件键集（基线 **28** 键，见 §2.2） | 同上 |
| `src/market-analysis/sell-point-type-router.js` → `SELL_POINT_TYPES` | `normalizeSellDebounceByType` 合法类型 id 来源（SPT8 共 7 个 id，含 `normal`） | `richer-analysis`（注册表；本模块接受注入的 id 列表或版本化常量） |
| `src/trading-engine/core/sell-gate-layer.js` → `SELL_PASS_GATE_IDS` | `normalizeSellKind` detection `passGate` 白名单：`['weak_zhuang']` | `richer-strategy` / `richer-core`（常量注入） |
| `src/trading-engine/core/sell-debounce.js` | 装载后消费 `strategy.bypassDebounce/sellDebounce/sellDebounceByType` | `richer-core`（T3 §5） |
| `src/web/services/StrategyLibraryService.js` → `validateLegs` / `validatePack` / `validateBurstCooldownSection` / `validateExperimentPointTypes` | 策略包入库/校验同源防线的纯函数（共享本模块归一化函数） | 纯校验可落 `richer-strategy`（web service 归 M6）；本 spec 列全规则（§2.5） |
| `src/market-analysis/module-registry.js` | 策略包 `modules` 版本键注册表（5 模块） | `richer-analysis` |
| `src/market-analysis/point-type-router.js` | `POINT_TYPES` / `resolvePointTypeOverride` / `resolvePointTypeCardQuota` / `effectivePointTypeActive` / `assertLegPointTypeBindings` / `assertPointTypesValid` | `richer-analysis`（本 spec 列数据契约与启动防线） |
| `src/market-analysis/sell-point-type-router.js` | `resolveSellPointTypeOverride` / `resolveSellPointTypePolicyOverride` / `effectiveSellPointTypeActive` | `richer-analysis`（`_resolveStrategyPack` 调用） |
| `src/trading-engine/core/entry-premise.js` | `resolveEnginePremise` / `resolvePremiseLegIds` / `isPremiseFailLeg` | `richer-strategy` / `richer-analysis`（本 spec 列接口） |
| `src/trading-engine/core/AbstractTradingEngine.js` → `_resolveStrategyPack` / `_buildStrategyConfig` | 策略包解析 → 缓存 definition + strategyResolved；按激活表过滤专属买腿 | M2/M5 引擎层；本 spec 列引擎侧数据契约与 fail-fast（§2.5.3、§4.4） |
| `src/trading-engine/implementations/FourMemeWssTradingEngine.js` / `BacktestEngine.js` 策略组装段 | 包腿白名单映射成 `strategyArray`（位置 id、字段透传、名称模板）后调 `loadStrategies` | M2/M5；本 spec 列白名单差异（§4.4） |

### 0.3 矩阵 / 测试映射

- `docs/rust-migration/pointtype-arm-matrix.json`
  - `pointTypes`：29 条（PT333；active 11 / inactive 18）；`sellPointTypes`：7 条（SPT8）；`factorKeys.keys`：490 个 FA 键；`gateArms.codes`：119 个门臂码。
  - 本模块消费这些数据的方式：`loadStrategies`/`validateLegs` 用 **490 键 FA 集**校验所有 FA 类条件字段；用 **82 键 PreBuy 集** / **28 键 GMGN 集**校验对应专用字段；用 `POINT_TYPES` 非 `normal` id 校验买腿 `pointType` 绑定；用 `SELL_POINT_TYPES` id 校验 `sellDebounce.byType` 键；`policy.factorCheckArmActivate/Exempt` 的码并非本模块校验域（由 `assertPointTypesValid` / `richer-analysis` 负责）。
- `docs/rust-migration/test-matrix.json`（均 `pending-triage`，除注明外）：

| 测试 | 对应本 spec 章节 |
|---|---|
| `test/_test_unknown_factor_reject.cjs` | §2.2 / §2.1 / §3.1（三分集与 IS NULL 校验；注：test-matrix 初分类 suggestedCrate=richer-analysis，但键集防线落本模块接口） |
| `test/_test_strategy_library_validate_legs.cjs` | §2.5.1（validateLegs 全规则）、§2.5.2（validatePack） |
| `test/_test_strategy_pack.cjs` | §2.5.2 / §2.5.3（module-registry、validatePack、_resolveStrategyPack 三分支、_buildStrategyConfig、pointType 激活、主包锁） |
| `test/_test_sell_debounce_leg_config.cjs` | §1.5（A 段归一化真值表）、§4.2（F 主包 40 卖腿锁、F24b 排序）、§4.3（去抖接线） |
| `test/_test_sell_debounce_mechanisms.cjs` | §1.3 透传字段（bypass/lockToken/cumulativeLossLockPct）、§1.5 归一/拒启矩阵 |
| `test/_test_buy_phase_routing.cjs` | §2.3.4 / §3.2（buyPhase 校验、求值路由、透传源码锁） |
| `test/_test_card_position_mechanisms.cjs` | §1.5.1（normalizeCards 全真值表）、§3.2（冷却/次数边界） |
| `test/_test_signal_gate_engine.cjs` | §1.5.5（normalizeSignalGate 全规则）、§2.3.5（互斥七字段）、§3.2（excludeStrategyIds） |
| `test/_test_signal_gate_trigger_cooldown.cjs` | §1.5.5（`triggerCooldownSec` 缺省 3、值域） |
| `test/_test_fp_retry_gate.cjs` | §1.5.5（`fpRetry` 缺省 0、值域 [0,10]） |
| `test/_test_gmgn_check_layer.cjs` | §2.1（gmgn 第四键集校验、不传跳过）、§2.2 |
| `test/_test_narrative_trigger_condition.cjs` | §2.3.3（narrativeTrigger/Call 互斥、trigger 字段未知因子校验、透传）；该测试在 test-matrix 标 `excluded-candidate` |
| `test/_test_clone_experiment.cjs` | §4.4（克隆：applyPackReference / applyPointTypes / applySellPointTypes / applySellPointTypePolicy） |
| `test/_test_signals_leg_lookup.cjs` | §4.4.3（位置 id、packLegId、strategyResolved.legs 快照、版本漂移） |
| `test/_test_backtest_trigger_factor_subset.cjs` | §3.3（mayTrigger 共用资格过滤）、§3.1（collectFactorKeys） |
| `test/_test_since_entry_factors.cjs` / `_test_entry_market_cap.cjs` | §3.4（evaluateCondition 语义） |

### 0.4 明确不在本模块范围

- 条件语法/词法/AST/求值/三值逻辑/`collectFactorKeys`/`extractBuyRangeFromCondition` 的内部实现（T1 spec 已覆盖；本模块只调其接口）。
- FA 因子计算（`richer-fa`）；`PreBuyCheckService` / `GmgnRiskCheckService` 的运行期评估/API 调用（停用或 M2+；本模块只保留键集校验与字段透传）。
- 门层（FP/AF/cheat/BP）判定、`pointType`/`sellPointType` 分类逻辑、`sell-debounce.js` 运行时去抖器（T3 §5/§7）。
- `strategy_library` DB CRUD / Web 路由 / 页面渲染（M6）；本 spec 只列引擎侧数据契约。
- 策略包 `modules` 各模块版本具体解析（`richer-analysis`；本 spec 列注册表键与错误行为）。

---

## 1. 输入 / 输出契约

### 1.1 `loadStrategies` 签名与 4 个参数

```text
loadStrategies(strategyConfigs, availableFactorIds = null, preBuyAvailableFactorIds = null, gmgnAvailableFactorIds = null)
```

| 参数 | 类型 | 缺失/null 语义 | 备注 |
|---|---|---|---|
| `strategyConfigs` | `Array<Object>` | 必需（`null/undefined` → 读 `.length` 抛 TypeError）；元素非对象在取字段时 TypeError | 引擎路径由组装层构建（§4.4） |
| `availableFactorIds` | `Set<string>\|null` | **falsy（null/undefined）→ 跳过全部 FA 集校验**（含 `condition`/`narrativeCallCondition`/`narrativePrefetchCondition`/`narrativeTriggerCondition`/`cheatCheckCondition`/`signalGate.recheckCondition`）；**空 Set 是 truthy → 全校验（一切因子皆未知）** | 引擎路径必须传 `getAvailableFactorIds()`（490 键） |
| `preBuyAvailableFactorIds` | `Set<string>\|null` | falsy → 跳过 `preBuyCheckCondition`/`repeatBuyCheckCondition` 校验 | 引擎路径传 `PreBuyCheckService.getConditionFactorKeys()`（82 键） |
| `gmgnAvailableFactorIds` | `Set<string>\|null` | falsy → 跳过 `gmgnCheckCondition` 校验 | 引擎路径传 `GmgnRiskCheckService.getConditionFactorKeys()`（28 键） |

- 构造器 `new StrategyEngine({ strategies })` 只传第 1 参 → 校验集全 null（便捷路径/单测兼容，**生产禁用**：`FourMemeWssTradingEngine` / `BacktestEngine` 都在构造后显式再调 `loadStrategies(strategyArray, FA, PreBuy, GMGN)`覆盖装载）。
- **状态副作用**：`loadStrategies` 开头先 `this._strategies = []`；逐条 push；**若第 i 条 throw，前面 i 条已 push 留在 `_strategies`（不回滚）**；抛出的 Error 是原错误对象（外層 catch 只 `console.error('❌ 加载策略失败 [i]: ' + message)` 再 `throw error`）。
- 成功尾部：`this._strategies.sort((a,b) => a.priority - b.priority)`（稳定排序，§4.1）→ `console.log('📊 加载了 N 个策略')`。

### 1.2 单条策略配置输入形状（`strategyConfigs[i]`）

字段分三类：**A=loadStrategies 消费**、**B=validateLegs/validatePack 消费**、**C=引擎组装层（live/backtest）透传**。未列出的多余键：`loadStrategies` / `validateLegs` **静默忽略**（无未知字段白名单；仅 `validatePack` 有顶层键白名单）。

| 字段 | 域 | 输入类型（JS 行为） | 缺失/null 语义 | 归一 / 校验摘要 |
|---|---|---|---|---|
| `id` | A | truthy | 缺失/`''`/`0`/`false` → throw `策略[i]缺少id` | 原样保留 |
| `name` | A | truthy | 缺失/假值 → throw `策略[i]缺少name` | 原样保留 |
| `description` | A | string | 假值 → `''` | `config.description \|\| ''` |
| `action` | A | `'buy'\|'sell'` | 缺失 → `缺少action`；其它值 → `策略[id]的action必须是 'buy' 或 'sell'` | 决定大量仅侧字段规则 |
| `priority` | A | 任意（**仅 `undefined` 拒**；null/string/NaN 通过） | `=== undefined` → throw `策略[i]缺少priority` | 原样保留；排序按 `-` 强制转数（§4.1） |
| `condition` | A | non-empty string | 假值 → `缺少condition`；非字符串/语法错 → T1 parse 抛错 | 存 AST + `conditionText` 原文；FA 集校验 |
| `enabled` | A | 任意 | `config.enabled !== false` → 默认 true（**仅字面 `false` 禁用**；`0/null/''` 仍 true） | 布尔 |
| `maxExecutions` | A | 任意 truthy | 假值 → null（`0` → null；负数/字符串保留） | 仅资格过滤 `count >= maxExecutions` 使用 |
| `buyPhase` | A | `'first'\|'repeat'` | null/`''` → null；其它非 null/非 `''` 参与校验 | 仅买腿；非买腿携带 → throw（§2.3.4） |
| `preBuyCheckCondition` | A/B | string | 假值 → null | 非空字符串走 PreBuy 82 键校验（仅当传集）；**存原始字符串** |
| `repeatBuyCheckCondition` | A/B | string | 同上 | 同上 |
| `gmgnCheckCondition` | A/B | string | 假值 → null | 非空字符串走 GMGN 28 键校验（仅当传集）；存原始字符串 |
| `cheatCheckCondition` | A/B | string | 假值 → null | 仅买腿可携带（非空时）；非空字符串走 FA 490 键校验；存原始字符串 |
| `narrativeCallCondition` | A/B | string | 假值 → null | 非空字符串走 FA 校验；与 `narrativeTriggerCondition` 互斥 |
| `narrativePrefetchCondition` | A/B | string | 假值 → null | 非空字符串走 FA 校验 |
| `narrativeTriggerCondition` | A/B | string | 假值 → null | 非空字符串走 FA 校验；与 narrativeCall 互斥 |
| `signalGate` | A/B | plain object 或 null | null/undefined → null；非对象/数组 → error | `normalizeSignalGate`（§1.5.5）；仅买腿；与七个旧门字段互斥 |
| `pointType` | B | string（注册表非 normal id） | undefined/null → 不绑定 | **仅** `validateLegs` / `assertLegPointTypeBindings` / `_buildStrategyConfig` 消费；**`loadStrategies` 不看也不写入 strategy 对象**（§6 Q2） |
| `bypassDebounce` | A/C | `=== true` 才算旁路 | 非 true（含 `'true'`/1）视为未旁路 | 卖腿二选一之一；买腿恒得 strategy=false（买腿携带 true 不报错但被忽略，§1.5.3） |
| `sellDebounce` | A/C | plain object `{debounceMs,minTicks,maxWaitMs,byType?}` | null/undefined/`{}` → 段归一=null | 卖腿：确认窗必配齐全；买腿：`sellDebounce` 非空 → throw，`{}`/null 静默通过 |
| `sellDebounceByType` | —（仅**输出**） | `{类型id: 三键}` | — | 输入只认 `sellDebounce.byType`；装载产物挂 `strategy.sellDebounceByType` |
| `sellKind` | A/B | `'proactive'\|'detection'` | null/`''`/`'proactive'` → proactive；其它 → 非法值 | 仅卖腿可携带（非 null/非 `''`）；检测腿必须配 `passGate` |
| `passGate` | A/B | string | null/`''` → null | 仅 detection 卖腿；白名单 `['weak_zhuang']`；proactive 携带 → error |
| `lockTokenAfterSell` | A/C | 任意 | `!!config.lockTokenAfterSell` | 布尔 |
| `cumulativeLossLockPct` | A/C | number（`typeof === 'number'`） | 非 number → null；**NaN/Infinity 是 number→原样保留** | 卖腿累亏闩锁阈值 |
| `cards` | A/C | number/string | `normalizeCards` → 正整数或卖腿 `'all'` 或 null | §1.5.1；`validateLegs` 对卖腿要求必配（§2.5.1） |
| `cooldownSec` | A/C | 可转 Number | 有限且 `>0` 否则 null（`'600'`→600；`30.5` 保留；`0/-5/''/null`→null） | 卖/买腿均归一；资格过滤使用 |
| `stalledScanAfterSec` | A（推测性，见 §6 Q1） | 可转 Number | 有限且 `>0` 否则 null | `loadStrategies` 会存入 strategy；**引擎组装白名单未透传**（实测恒 null） |
| `groups` | A（退役） | 任意 | `!= null && String(v).trim() !== ''` → throw | **仅 loadStrategies 拒启**；validateLegs/validatePack 放行（§2.3.1） |
| `cycle` | A（退役） | 任意 | `!= null`（含 `''`/0/false）→ throw | 同上 |
| `sellPercentage` | A/B（退役） | 任意 | `action==='sell' && != null` → throw（卖腿 `0` 也拒）；买腿携带放行且不存入 strategy | 同上 |
| `factorSellFilter` | A/B（退役） | 任意 | `!== undefined && !== null` → throw（**买/卖腿均拒**，含 `false`/`0`/`''`） | 同上 |
| `name`/`id`（validateLegs） | B | 不校验 | 随意 | validateLegs 不要求 id/name/priority/action |

**条件类字段在 strategy 对象里的表示**：仅主 `condition` 存 **AST 对象**（`strategy.condition`）+ 原文 `strategy.conditionText`；其余 7 个条件字段（`preBuyCheckCondition`、`repeatBuyCheckCondition`、`gmgnCheckCondition`、`cheatCheckCondition`、`narrativeCallCondition`、`narrativePrefetchCondition`、`narrativeTriggerCondition`）存**原始输入值**（本次校验通过后通常是字符串，见 §6 Q5；未设为 null）。`signalGate.recheckCondition` 存于 `strategy.signalGate.recheckCondition`（字符串）。

### 1.3 输出 `Strategy` 对象（精确形状）

`loadStrategies` push 的每个对象 **键集与键序固定**（JSON 严格比较要求键序无关，但键存在性必须逐位一致——**所有 28 键恒在场**，未配置值为 `null` 而非缺失；`sellPercentage`/`pointType`/`stalledScanAfterSec` 等见说明）：

```
1  id                       : any truthy (原样)
2  name                     : any truthy (原样)
3  description              : string (default '')
4  action                   : 'buy' | 'sell'
5  priority                 : any non-undefined (原样；不归一)
6  condition                : AST object (ConditionEvaluator.parseCondition 产物)
7  conditionText            : string (config.condition 原文，未 trim)
8  enabled                  : boolean (default true; 仅 false 禁用)
9  maxExecutions            : any truthy | null
10 buyPhase                 : 'first' | 'repeat' | null
11 preBuyCheckCondition     : any truthy | null (通常 string)
12 repeatBuyCheckCondition  : any truthy | null
13 gmgnCheckCondition       : any truthy | null
14 cheatCheckCondition      : any truthy | null
15 signalGate               : SignalGateNormalized | null
16 narrativeCallCondition   : any truthy | null
17 narrativePrefetchCondition: any truthy | null
18 narrativeTriggerCondition: any truthy | null
19 bypassDebounce           : boolean (卖腿=sld.bypass；买腿=false)
20 sellDebounce             : {debounceMs,minTicks,maxWaitMs} | null (键序固定 debounceMs,minTicks,maxWaitMs；旁路/买腿=null)
21 sellDebounceByType       : {类型id:{debounceMs,minTicks,maxWaitMs}} | null (仅卖腿确认窗且带 byType 时非 null)
22 lockTokenAfterSell       : boolean (!!config.lockTokenAfterSell)
23 cumulativeLossLockPct    : number | null (typeof === 'number' 原样，含 NaN/Inf)
24 cards                    : integer>0 | 'all'(仅卖) | null
25 cooldownSec              : number(>0 finite) | null
26 stalledScanAfterSec      : number(>0 finite) | null
27 sellKind                 : 'proactive' | 'detection' (买腿恒 'proactive')
28 passGate                 : string | null (买腿恒 null)
```

- **没有** `pointType`、`sellPercentage`、`groups`、`cycle`、`factorSellFilter`、`id` 以外的包内原名等键；`sellPercentage` 已退役（单测 `_test_card_position_mechanisms` 显式断言 `sellPercentage === undefined`）。
- `signalGate` 归一后的键序固定：`{maxTriggers, cheatRecheck, recheckCondition, bpPassLevels, triggerCooldownSec, fpRetry}`（见 §1.5.5；键存在性全部恒在，即使输入 `{}`）。
  - 例：`{}` → `{"maxTriggers":1,"cheatRecheck":false,"recheckCondition":null,"bpPassLevels":["good","neutral"],"triggerCooldownSec":3,"fpRetry":0}`。
- **输入 → 输出的不对称**（必须逐位保留，测试已锁）：
  - 买腿携带 `bypassDebounce: true` → 不报错，输出 `bypassDebounce:false`（因为买腿分支不调 `normalizeSellLegDebounce`）。
  - 买腿携带 `sellDebounce: {}` 或 `null` → 通过，输出 `sellDebounce:null`；携带非空合法段（如 `{debounceMs:1,minTicks:0,maxWaitMs:0}`）→ 报 `非卖腿携带 sellDebounce`；携带形状非法（如 `'x'` / 未知键 / 越界）→ 报该段错误（先于"非卖腿"检查，因为 `normalizeSellDebounce` error 先判）。
  - 卖腿旁路时 `sellDebounceByType:null`（`normalizeSellLegDebounce` 旁路分支返回对象**没有** `byType` 键，`sld.byType || null` → null）；确认窗无 byType 时 `byType` 键存在为 null。
  - 非卖腿无 sellKind/passGate → 仍写 `sellKind:'proactive'`, `passGate:null`。
  - 非买腿 `buyPhase` 缺失/空串 → null；`buyPhase:null` 不拒绝（校验条件 `!= null`）。
  - `narrativeCallCondition:5`（非字符串 truthy）→ 不触发 FA 校验（校验只处理 `typeof === 'string'`），互斥判定用 `String(5||'')` 非空；若无 trigger 则接受并原样存 5（§6 Q5）。
- **排序**：所有策略（买+卖同数组）按 `priority` 升序稳定排序；排序后 `getAllStrategies()` 顺序即评估顺序；同优先级保持输入数组相对顺序（live 组装先全部买腿再全部卖腿 → 同 priority 买腿在卖腿前，除非经 `actionFilter` 分离）。单测 `_test_sell_debounce_leg_config` F24b 锁定 40 条卖腿排序后的 id 顺序（§5.1）。

### 1.4 内部状态与缓存

- `_strategies: Strategy[]`（排序后数组）。
- `_evaluator: ConditionEvaluator`（实例级 AST 缓存 `_cache`/`_triCompiled`，见 T1 §2.8；同一引擎内相同条件字符串共享 AST）。
- 引擎**不持有** per-token 状态机：执行次数/冷却由调用方 `tokenData.strategyExecutions[strategyId] = {count, lastExecuted}` 与 `tokenData.completedPairs` 提供（`evaluate`/`mayTrigger` 只读）。`signalGate` 触发计数、`maxTriggers` 耗尽是调用方（引擎）维护的 per-token 状态（`AbstractTradingEngine._sgRecordTrigger`），不在 StrategyEngine 内；`signalGate.triggerCooldownSec` 同理由引擎消费。
- 每次 `loadStrategies` 重置 `_strategies`（不清 `_evaluator` 缓存）。
- 时钟：`evaluate`/`mayTrigger` 的 `timestamp` 参数（默认 `Date.now()`）是冷却比较时钟；回测传虚拟时钟。**纯逻辑路径不得内部读墙钟**——Rust API 要求显式 `now_ms`（不设隐式墙钟默认，或由调用层显式传 `Date.now()`）。`std::time` 只允许出现在调用层审计 `resolvedAt`（§4.4.1）与日志。

### 1.5 归一化函数契约（均纯函数、无状态）

#### 1.5.1 `normalizeCards(raw, action)`（模块内私有，必须迁移）

```text
if typeof raw === 'string':
    s = raw.trim().toLowerCase()
    if s === 'all' && action === 'sell' → 'all'
    n = Number(s)
    return Number.isInteger(n) && n > 0 ? n : null
if typeof raw === 'number':
    return Number.isInteger(raw) && raw > 0 ? raw : null
return null
```

真值表（实测）：

| raw | action | 输出 |
|---|---|---|
| `'8'` / `'  8  '` / `8` | any | `8` |
| `' ALL '` / `'all'` | sell | `'all'` |
| `'all'` | buy | `null` |
| `4` / `'4'` | buy | `4` / `4` |
| `2.5` / `0` / `-1` / `''` / `null` / `true` | any | `null` |
| `'0x10'` | any | `16`（`Number('0x10')=16`） |
| `'1e2'` | any | `100` |
| `'1.0'` | any | `1` |
| `'Infinity'` / `'  '` / `'abc'` / `[]` | any | `null`（`Number([])=0`；`[]` 非 string/number 输入直接 null） |

> Rust 须自写 `js_number_parse`（沿用 T1 §2.1.1 的严格 JS `Number()` 语义：空串→0、十六进制/科学计数/前后空白、null→0 等），勿用 `f64::from_str`；注意 `raw` 类型分派只认 string / number（boolean/array/object → null）。

#### 1.5.2 `normalizeSellDebounce(raw)`（段内归一）

- `raw == null` → `{normalized:null, error:null}`。
- `typeof raw !== 'object' || Array.isArray(raw)` → `{normalized:null, error: \`sellDebounce 必须是对象（键：minTicks/debounceMs/maxWaitMs），实际 ${JSON.stringify(raw)}\`}`。
- 按 `Object.keys(raw)` **插入序**逐键处理：
  - `byType`：调用 `normalizeSellDebounceByType(raw.byType)`；error 非空 → 原样返回该 error；normalized 非空 → 写入 `out.byType`；normalized null → 不写键。
  - 其它键：不在 `{minTicks:[0,1000,true], debounceMs:[0,600000,false], maxWaitMs:[0,600000,false]}` → error `sellDebounce 未知键 "${k}"（仅支持 minTicks/debounceMs/maxWaitMs/byType）`。
  - 值为 `null`/`undefined` → **跳过（剔除键）**。
  - 值 `v`：`n = Number(v)`；要求 `Number.isFinite(n) && n >= lo && n <= hi && (!intOnly || Number.isInteger(n))`，否则 error `sellDebounce.${k} 非法值 ${JSON.stringify(v)}（须${intOnly ? '整数' : '数值'} ∈ [${lo}, ${hi}]）`。（`Number` 强转导致 `true→1`、`'3500'→3500`、`''→0`、`[]→0`、`[5]→5`、`'0x10'→16`、`' 3500 '→3500` 均可通过值域；`false/''` 在 debounceMs 段内合法但因为 0 会在整腿检查被拒。）
  - `out[k] = n`（按原始键遇序写键）。
- 返回 `{normalized: Object.keys(out).length>0 ? out : null, error:null}`（空对象/全 null 值 → null）。
- **本函数不检查三键齐全、也不检查 debounceMs>0**（`{minTicks:8}` 无 error）。

#### 1.5.3 `normalizeSellDebounceByType(raw)`

- `raw == null` → `{normalized:null, error:null}`。
- 非对象/数组 → `sellDebounce.byType 必须是对象 {卖出点位类型 id: {debounceMs,minTicks,maxWaitMs}}，实际 ${JSON.stringify(raw)}`。
- 合法 id 集 = `SELL_POINT_TYPES.map(t=>t.id)`（SPT8 顺序：`market_maker_loss / mega_cap / ultra_cap / high_cap / mid_cap / low_cap / normal`；`normal` 合法）。按 `Object.keys(raw)` 插入序遍历：
  1. id 不在集 → `sellDebounce.byType 未知卖出点位类型 "${id}"（可用：${known.join('/')}）`。
  2. 条目非 plain object（null/数组/标量）→ `sellDebounce.byType.${id} 必须是对象 {debounceMs,minTicks,maxWaitMs}，实际 ${JSON.stringify(entry)}`。
  3. 缺三键（按 `SELL_DEBOUNCE_KEYS` 顺序，`entry[k] == null`）→ `sellDebounce.byType.${id} 三键须齐全（覆盖条目是完整确认窗），缺：${missing.join('/')}`。
  4. `!(Number(entry.debounceMs) > 0)` → `sellDebounce.byType.${id}.debounceMs=${entry.debounceMs}（确认窗冻结时间须 >0）`（**先于未知键/值域检查**；`debounceMs:'x'` → `Number('x')>0` 假 → 落此错误；`true`→1 过）。
  5. 按 `Object.keys(entry)` 遍历：未知键 → `sellDebounce.byType.${id} 未知键 "${k}"（仅支持 minTicks/debounceMs/maxWaitMs）`；值域同 §1.5.2 LIMITS → `sellDebounce.byType.${id}.${k} 非法值 ${JSON.stringify(entry[k])}（须${intOnly?'整数':'数值'} ∈ [${lo}, ${hi}]）`；`o[k] = Number(...)`。
  6. `out[id] = o`。
- 空条目 `{}` / 全部无键 → `{normalized:null,error:null}`。

#### 1.5.4 `normalizeSellLegDebounce(leg)`（整腿归一）

顺序（**每一步的错误优先级按此顺序**）：

1. `bypass = !!(leg && leg.bypassDebounce === true)`（严格 `=== true`）。
2. `sd = normalizeSellDebounce(leg ? leg.sellDebounce : null)`；`sd.error` 非空 → 立即返回 `{bypass:false, params:null, error: sd.error}`（**即使 bypass=true，非法 sellDebounce 形状先报**）。
3. `bypass && sd.normalized != null` → error `卖腿同时携带 bypassDebounce:true 与 sellDebounce（互斥）：立即卖=只留 bypassDebounce；确认窗=去掉 bypassDebounce 并配齐 sellDebounce 三键`（`bypass:true + sellDebounce:{}` → 空段=未配置，**不互斥**，走第 4 步旁路返回）。
4. `bypass` → 返回 `{bypass:true, params:null, error:null}`（注意：**无 `byType` 键**；即使 sellDebounce 只写 `{byType:...}` 也会在第 3 步被 `normalized != null` 判互斥）。
5. `sd.normalized == null` → error `卖腿未配置去抖（T263：卖腿去抖是卖出策略的一部分，无引擎级缺省）——二选一：bypassDebounce:true（立即卖）或 sellDebounce:{debounceMs,minTicks,maxWaitMs}（确认窗）`。（覆盖 `{}`、`null`、`bypassDebounce:false`、`bypassDebounce:'true'`、缺字段。）
6. 三键缺（按 `SELL_DEBOUNCE_KEYS` 序，`== null`）→ error `sellDebounce 三键须齐全（debounceMs=冻结时间 / minTicks=证据 tick 数 / maxWaitMs=等待上限；T263 起不再回落引擎级缺省），缺：${missing.join('/')}`。
7. `!(sd.normalized.debounceMs > 0)` → error `sellDebounce.debounceMs=${sd.normalized.debounceMs}（确认窗冻结时间须 >0；不冻结=立即卖请改用 bypassDebounce:true）`。
8. 构造 `params = {debounceMs, minTicks, maxWaitMs}`（**强制此键序**），返回 `{bypass:false, params, byType: sd.normalized.byType || null, error:null}`（`byType` 键存在；无则 null）。

**接线**：`loadStrategies` 卖腿分支用整腿结果写 `bypassDebounce/sellDebounce/sellDebounceByType`；买腿分支只调 `normalizeSellDebounce(config.sellDebounce)` 并拒绝非空段（§2.1 步骤 17）。`validateLegs` 同源调用。装载后运行时消费在 T3 §5 `resolveSellLegDebounce(strategy, typeKey)`（**不重复 spec**；`sellDebounceByType` 优先于内嵌 `sellDebounce.byType`）。主包 40 腿去抖分布见 §5.1。

#### 1.5.5 `normalizeSignalGate(raw)`

- `raw == null` → `{normalized:null, error:null}`。
- 非 plain object / 数组 → `signalGate 必须是对象（键：maxTriggers/cheatRecheck/bpPassLevels），实际 ${JSON.stringify(raw)}`。
- 初始默认对象（**键序固定**）：
  `{maxTriggers:1, cheatRecheck:false, recheckCondition:null, bpPassLevels:['good','neutral'], triggerCooldownSec:3, fpRetry:0}`
- 未知键扫描优先（任何不在 `maxTriggers/cheatRecheck/recheckCondition/bpPassLevels/fpRetry/triggerCooldownSec` 的键）→ `signalGate 未知键 "${k}"（仅支持 maxTriggers/cheatRecheck/recheckCondition/bpPassLevels/fpRetry/triggerCooldownSec）`（只报首个，按 keys 序）。
- 逐字段（**均 `raw.X != null` 才处理**；null/undefined 保留缺省）：
  - `maxTriggers`：`n=Number(v)`；须整数 ∈ [1,100] → 否则 `signalGate.maxTriggers 非法值 ${JSON.stringify(v)}（须整数 ∈ [1, 100]）`。
  - `cheatRecheck`：须 `typeof === 'boolean'` → 否则 `signalGate.cheatRecheck 非法值 ${JSON.stringify(v)}（须 bool）`。
  - `recheckCondition`：须 `typeof === 'string' && raw.trim()` 非空 → 否则 `signalGate.recheckCondition 非法值 ${JSON.stringify(v)}（须非空字符串因子表达式）`；长度 `>500` → `signalGate.recheckCondition 超长（${len} > 500 字符）`；**显式 `''` 也报错**（`'' != null`）；`null` 保留缺省 null。
  - `bpPassLevels`：`arr = Array.isArray(v) ? v : [v]`（标量自动包一层）；须 `arr.length>0 && arr.every(x=>SIGNAL_GATE_BP_LEVELS.includes(x))` → 否则 `signalGate.bpPassLevels 非法值 ${JSON.stringify(v)}（须 good/neutral/poor/insufficient 的非空子集）`；`out.bpPassLevels = arr.slice()`（副本；允许重复，不排序）。
  - `triggerCooldownSec`：`n=Number(v)`；须 finite ∧ `n>0` ∧ `n<=3600`（浮点允许，如 0.5）→ 否则 `signalGate.triggerCooldownSec 非法值 ${JSON.stringify(v)}（须 (0, 3600] 数值，单位秒）`。
  - `fpRetry`：`n=Number(v)`；须整数 ∈ [0,10]（`'2'`→2）→ 否则 `signalGate.fpRetry 非法值 ${JSON.stringify(v)}（须整数 ∈ [0, 10]）`。
- 返回 `{normalized: out, error:null}`。`recheckCondition` 的**语法/键域校验不在本函数**（在 `loadStrategies` 步骤 11，FA 集；`validateLegs` 在 signalGate 归一成功后校验）。

#### 1.5.6 `normalizeSellKind(leg, action)`

- `rawKind = leg ? leg.sellKind : null`；`rawPass = leg ? leg.passGate : null`。
- `hasMarker = (rawKind != null && rawKind !== '') || (rawPass != null && rawPass !== '')`。
- `action !== 'sell'`（即 `'buy'` 或任何非 sell 字符串）：
  - `hasMarker` → `{normalized:null, error:'非卖腿携带 sellKind/passGate（卖出信号二分类）：该字段仅卖腿可配，拒绝启动'}`；
  - 否则 `{normalized:null, error:null}`（注意：该分支只认 action 是否 `'sell'`；`loadStrategies` 传 config.action，`validateLegs` 传 side）。
- 卖腿：
  - `kind`：`rawKind == null || rawKind === '' || rawKind === 'proactive'` → `'proactive'`；`=== 'detection'` → `'detection'`；否则 error `sellKind 非法值 "${rawKind}"（仅支持 'proactive' | 'detection'）`（不做 trim；`' '` 非法；数字 5 走字符串化 `"5"`）。
  - `pass`：`rawPass == null || rawPass === ''` → null；否则原样。
  - detection：`pass == null` → `检测腿（sellKind='detection'）必须指定 passGate（通过门 id）`；`!SELL_PASS_GATE_IDS.includes(pass)` → `passGate 未知通过门 "${pass}"（可用：weak_zhuang）`；成功 → `{normalized:{sellKind:'detection', passGate: pass}, error:null}`。
  - proactive：`pass != null` → `主动腿（sellKind='proactive'）不得携带 passGate（通过门仅检测腿可用）`；否则 `{normalized:{sellKind:'proactive', passGate:null}, error:null}`。
- `loadStrategies` 输出：`normalized` 为 null（非卖腿无标记）时 `sellKind='proactive'`, `passGate=null`。

---

## 2. 全部校验与 fail-fast 规则

### 2.1 `loadStrategies` 逐条校验顺序（错误优先级）

对每条 `strategyConfigs[i]`（顺序严格按下列步骤；命中即 throw 并终止整个装载）：

1. `!config.id` → `策略[${i}]缺少id`。
2. `!config.name` → `策略[${i}]缺少name`。
3. `!config.action` → `策略[${i}]缺少action`。
4. `!config.condition` → `策略[${i}]缺少condition`。
5. `config.priority === undefined` → `策略[${i}]缺少priority`。
6. `!['buy','sell'].includes(config.action)` → `策略[${config.id}]的action必须是 'buy' 或 'sell'`。
7. 已删除机制字段（收集名后一次性报，名字按 `groups` → `cycle` → `sellPercentage` 序）：
   - `groups != null && String(groups).trim() !== ''` → 列入；
   - `cycle != null` → 列入；
   - `action === 'sell' && sellPercentage != null` → 列入；
   - 若有 → `策略[${config.id}] 携带已删除机制的配置字段 ${names.join('/')}（groups/cycle=cycle 周期分桶路由 2026-10-15 删除；sellPercentage=比例卖出 2026-10-24 退役）——静默失效会让腿行为偏危险方向，拒绝启动；请删除该字段（sizing 改用 cards 卡牌张数，活跃度维度改用 act* 滑窗因子族）`。
8. `condition = evaluator.parseCondition(config.condition)`：非字符串/空 string/语法错按 T1 原样 throw（外层仅 console.error 后原样 rethrow）。
9. 若 `availableFactorIds` truthy：
   - `validateCondition(condition, availableFactorIds)`；无效 → `策略[${config.id}] condition 引用未知因子: ${errors.join(', ')}——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动`。
10. 若 `preBuyAvailableFactorIds` truthy：按 `['preBuyCheckCondition','repeatBuyCheckCondition']` 顺序；每字段 `typeof raw === 'string' && raw.trim() !== ''` 才校验；无效 → `策略[${config.id}] ${field} 引用未知因子: ${errors.join(', ')}——因子名写错会让子句静默失效，拒绝启动`。
11. 若 `availableFactorIds` truthy：
    - 按 `['narrativeCallCondition','narrativePrefetchCondition','narrativeTriggerCondition','cheatCheckCondition']` 顺序；`typeof raw === 'string' && raw.trim() !== ''` 才校验；失败 → `策略[${config.id}] ${field} 引用未知因子: ${errors.join(', ')}——因子名写错会让子句静默失效，拒绝启动`。
    - 若 `config.signalGate && typeof config.signalGate === 'object'`（数组也是 object）且 `typeof rc === 'string' && rc.trim() !== ''`：校验 `signalGate.recheckCondition`（**先于**步骤 16 的 normalizeSignalGate 形状校验，且**不分 action**——卖腿携带 signalGate 且 recheck 未知键会先报未知因子而非"仅买腿"）；失败 → `策略[${config.id}] signalGate.recheckCondition 引用未知因子: ${errors.join(', ')}——因子名写错会让重判条件静默恒假（永不重检），拒绝启动`。
12. **C84 互斥**：`String(config.narrativeTriggerCondition || '').trim() !== '' && String(config.narrativeCallCondition || '').trim() !== ''` → `策略[${config.id}] 同时携带 narrativeTriggerCondition 与 narrativeCallCondition（C84 互斥）：前者=触发轮后台分析+单一买条件新链，后者=fire 同步直调旧链，拒绝启动`。
13. 若 `gmgnAvailableFactorIds` truthy：`gmgnCheckCondition` 为 trim 非空字符串才校验；失败 → `策略[${config.id}] gmgnCheckCondition 引用未知因子: ${errors.join(', ')}——因子名写错会让子句静默失效，拒绝启动`。
14. **buyPhase**：`config.buyPhase != null && config.buyPhase !== ''` 时：
    - `action !== 'buy'` → `策略[${config.id}] 非买腿携带 buyPhase（T100 首买/再买路由）：该字段仅买腿可配，拒绝启动`；
    - 否则 `!== 'first' && !== 'repeat'` → `策略[${config.id}] buyPhase 非法值 "${config.buyPhase}"（T100）：仅支持 'first' | 'repeat'，拒绝启动`。
15. **cheatCheckCondition 仅买腿**：`String(config.cheatCheckCondition || '').trim() !== '' && action !== 'buy'` → `策略[${config.id}] 非买腿携带 cheatCheckCondition（买信号驱动作弊门条件）：该字段仅买腿可配，拒绝启动`。
16. **signalGate**：`sg = normalizeSignalGate(config.signalGate)`
    - `sg.error` → `策略[${config.id}] ${sg.error}（T117 信号源门链），拒绝启动`；
    - `sg.normalized != null && action !== 'buy'` → `策略[${config.id}] 非买腿携带 signalGate（T117 信号源门链）：该字段仅买腿可配，拒绝启动`；
    - `sg.normalized != null`：检查七个旧门字段 `['narrativeTriggerCondition','narrativeCallCondition','narrativePrefetchCondition','preBuyCheckCondition','repeatBuyCheckCondition','gmgnCheckCondition','cheatCheckCondition']` 中 `String(config[f] || '').trim() !== ''` 的（按此序）；若有 → `策略[${config.id}] signalGate 与 ${conflicts.join('/')} 互斥（T117）：signalGate 腿=纯盘面门链（触发→cheat 门→BP 门→执行），旧门字段属旧链路（fire 后中段消费），并存=两套门并发行为未定义，拒绝启动`。
17. **卖腿去抖**：
    - `action === 'sell'`：`normalizeSellLegDebounce(config)`；error → `策略[${config.id}] ${error}（T109/T263 卖腿去抖），拒绝启动`。
    - 否则（买腿）：`normalizeSellDebounce(config.sellDebounce)`；error → `策略[${config.id}] ${error}（T109 卖腿确认去抖段），拒绝启动`；若无 error 且 `normalized != null` → `策略[${config.id}] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖）：该字段仅卖腿可配，拒绝启动`。
18. **factorSellFilter 退役**：`config.factorSellFilter !== undefined && config.factorSellFilter !== null` → `策略[${config.id}] 携带已退役字段 factorSellFilter（T157b 全腿化：卖出过滤=实验级 fourmemeWs.factorSellFilter 配置全腿生效，管辖臂清单在模块 arms 内圈定，不逐腿标记），拒绝启动`（**买腿携带也拒**）。
19. **sellKind/passGate**：`normalizeSellKind(config, config.action)`；error → `策略[${config.id}] ${error}（T29X 卖出信号二分类），拒绝启动`。
20. 组装 Strategy（§1.3）→ push → 打印加载日志（2 行；非契约，Rust 可经 logger 回调实现，对拍不比较 stdout）。
21. 全部完成后按 priority 稳定排序 → 打印总数。

> **注意错误叠加**：以上每步只报第一个命中的 Error；`validateLegs` 则收集全部错误（§2.5.1）。实现须保留两种 API 的差异。

### 2.2 未知因子三分集（实现来源与键集）

三分集**同口径**同时用于 `StrategyEngine.loadStrategies` 与 `StrategyLibraryService.validateLegs`（三防线之二：`ConditionEvaluator.validateCondition` 负责 IS NULL 操作数；引擎/validateLegs 负责分集校验；库入库 400）：

| 校验集 | 来源（JS） | 基线键数 | 使用字段（按校验顺序） | 停用状态说明 |
|---|---|---|---|---|
| **FA 集** | `FactorBuilder.getAvailableFactorIds()` = 59 个硬编码基础键 ∪ `new FourMemeFactorAggregator({}).getFactorKeys()`（`getFactorKeys()` 探针自动收字面量键）| **490**（硬编码 59 全部已在 FA 集内；无硬编码独有键） | `condition`；`narrativeCallCondition` / `narrativePrefetchCondition` / `narrativeTriggerCondition` / `cheatCheckCondition`；`signalGate.recheckCondition` | 叙事/GMGN/cheat 服务停用不影响键集：`narrativeRating`/`gmgnRiskCovered`/`cheatGrade` 等仍在 FA 键域（FA 投影键）或 cheat 56 键（`setCheatFactors` 投影后自动在 FA 集内）；校验照常执行 |
| **PreBuy 集** | `PreBuyCheckService.getConditionFactorKeys()`：空壳实例跑 `_evaluateWithCondition(...,'1 == 1',...)`，打桩 `_safeEvaluate` 捕获实际 context 后取 `Object.keys`（零清单漂移）；捕获失败 throw | **82** | `preBuyCheckCondition`、`repeatBuyCheckCondition` | `PreBuyCheckService` 运行期已非主链（legacy 专属），但**键集校验行为保留**：JS 引擎路径仍传该集给 `loadStrategies`。Rust 应以冻结常量（按基线 82 键）或由 KeySetProvider 注入提供；不得删 |
| **GMGN 集** | `GmgnRiskCheckService.getConditionFactorKeys()` 返回模块常量 `GMGN_CONDITION_FACTOR_KEYS` | **28** | `gmgnCheckCondition` | GMGN 服务默认关/停用，键集校验行为仍保留（JS 引擎路径照传）；Rust 同款冻结常量或注入 |

**基线键集清单（用于 fixture / Rust 常量对账；来源 = 2026-12-24 baseline `093732b3` 实跑输出）**

- PreBuy 82 键（顺序=context 键插入序，集合语义；对拍按集合）：
  `earlyTraderBlacklistCount, earlyTraderWhitelistCount, earlyTraderUniqueParticipants, earlyTraderBlacklistRatio, earlyTraderCanBuy, earlyTradesChecked, earlyTradesHighValueCount, earlyTradesHighValuePerMin, earlyTradesCountPerMin, earlyTradesVolumePerMin, earlyTradesWalletsPerMin, earlyTradesTotalCount, earlyTradesVolume, earlyTradesUniqueWallets, earlyTradesDataCoverage, earlyTradesFilteredCount, earlyTradesFinalLiquidity, earlyTradesDrawdownFromHighest, earlyTradesNetBuyRatio, earlyTradesNetBuyCovered, earlyTradesUniformBuyWallets, earlyTradesUniformBuyClusterN, earlyTradesUniformBuyClusterRatio, earlyTradesUniformBuyCovered, earlyTradesPerWallet, earlyTradesMaxWalletTrades, earlyTradesSniperHoldingPct, earlyTradesSniperWallets, earlyTradesSniperHolders, earlyTradesSniperCovered, earlyTradesTop1BuySharePct, earlyTradesTop1BuyBnb, earlyTradesBuyBnb, earlyTradesTop1BuyCovered, earlyTradesRouterPct, earlyTradesRouterCovered, earlyTradesRouterLowSideSeen, earlyTradesRouterRejectCount, earlyTradesActualSpan, earlyTradesRateCalcWindow, earlyTradesNoInnerData, walletTop3VolumeRatio, walletTop1VolumeRatio, walletTop3TradeRatio, walletTop1TradeRatio, walletDiversityIndex, oneShotBuyerRatio, maxBlockBuyRatio, maxBlockNumber, maxBlockBuyAmount, walletLabelHasFresh, walletLabelProfitableRatio, walletLabelBuySellRatio, walletLabelMatchCount, walletLabelOnlyBuyRatio, creatorIsNotBadDevWallet, strongTraderNetPositionRatio, strongTraderTotalBuyRatio, strongTraderTotalSellRatio, strongTraderWalletCount, strongTraderTradeCount, strongTraderSellIntensity, drawdownFromHighest, buyRound, lastPairReturnRate, platform, narrativeRating, narrativeCorpusLagSec, earlyReturn, gmgnUserPct, narrativeLeaderHot, narrativeLeaderCount, narrativeLeaderMaxMultiple, gmgnIssuerTokenCount, gmgnBundlerWalletRatio, gmgnRiskCovered, gmgnVisitingCount, tweetAuthorType, dataCollectionRound, strictSameNameTokenCount, strictSameNameSearchCount, strictSameNameMaxFDV`。
  - 注意与 FA 集**刻意有交叠**（如 `narrativeRating`, `platform`, `gmgn*`, `drawdownFromHighest`, `earlyReturn`）；两集之差用于防双向误报（单测 `_test_unknown_factor_reject` C2 锁 FA 专有 `buyVolumeBnb`/`tokenAgeSec` 不在 PreBuy 集）。
- GMGN 28 键：
  `gmgnIssuerTokenCount, gmgnBundlerWalletRatio, gmgnRiskCovered, gmgnVisitingCount, narrativeCategory, gmgnBuyWallets, gmgnBuyVolumeBnb, gmgnVisitorsPerBuyer, gmgnVisitorsPerBuyBnb, marketCap, gwpCovered, gwpSelected, gwpProfiled, gwpFailed, gwpCreatedClusterWallets, gwpCreatedClusterBnbPct, gwpMirrorClusterWallets, gwpNearMirrorClusterWallets, gwpFundSrcClusterWallets, gwpYoungCount, gwpYoungBnbPct, gwpFreshCount, gwpFreshBnbPct, gwpMinWalletAgeDays, gwpGmgnUserPct, gwpLeadMs, gwpJoinMs, gwpRefetchCount`。
- FA 490 键：以 `docs/rust-migration/pointtype-arm-matrix.json.factorKeys.keys` 为单一清单（T1 附录 A 已核对；本 spec 不重复抄录）。Rust 的 FA 键集由 `richer-fa` 提供（`get_factor_keys()`）；`get_available_factor_ids()` 语义 = 硬编码 59 键 ∪ FA 键（Rust 侧若 FA 键已超集，仍建议保留并集实现并按基线锁 490）。

**校验语义要点**：
- `validateCondition` 只校验 `COMPARISON` 的左右操作数（`parseFloat` 视为数字的 token 跳过；`rightString===true` 跳过）与 `IS_NULL`/`IS_NOT_NULL` 的 `operand`（hg55 事故：IS NULL operand 曾绕过校验致 `(X>=55 OR X IS NULL)` 恒真；修复后必须校验，T1 §2.4）。错误文案 `未知因子: ${key}`。
- 集合为 `Set` 精确匹配（大小写敏感）；未传集（falsy）不校验（兼容路径）；空 Set 是 truthy → 全部报未知。
- 条件字段**只校验非空字符串**（`typeof === 'string' && trim() !== ''`），非字符串/空串静默跳过（§6 Q5）；`condition` 主字段例外（必须 truthy 且先 parse）。
- 语法错误：`loadStrategies` 中 `parseCondition` 直接 throw（无额外前缀）；`validateLegs` 中 catch 收集为 `腿[i] ${field} 语法错误: ${msg}`。

### 2.3 字段级规则（逐项）

#### 2.3.1 退役/已删除机制字段（拒启方向）

| 字段 | loadStrategies | validateLegs | validatePack |
|---|---|---|---|
| `groups` | `!=null && String(v).trim() !== ''` → throw（步骤 7） | **不校验、放行**（注释：cycle 机制删除后入库层零耦合，重存自然剥离；但引擎 fail-fast 仍拦） | 透传 validateLegs（放行） |
| `cycle` | `!= null` → throw（`''`/0/false 都拒） | 放行 | 放行 |
| `sellPercentage` | 仅 `action==='sell' && != null` → throw（买腿放行、不入 strategy） | 仅 `side==='sell' && != null` → error `腿[i] 携带已退役字段 sellPercentage（2026-10-24：卡牌 cards 是唯一卖出 sizing）` | 透传 |
| `factorSellFilter` | 任何 action 且非 undefined/null → throw（步骤 18） | 任何 side 且非 undefined/null → error `腿[i] 携带已退役字段 factorSellFilter（T157b 全腿化：卖出过滤=实验级 fourmemeWs.factorSellFilter 配置全腿生效，不逐腿标记）` | 透传 |
| `stallClose`（顶层） | —（loadStrategies 不涉及） | — | validatePack 报 `stallClose: 已退役（T233 腿化——断流卖出改为 stall 签名卖腿〔condition 含 idleSecSinceLastSubstantialTick〕，请将包升级为 stall 卖腿形态）`；`_resolveStrategyPack` 对 `def.stallClose` truthy throw `[T233] 策略包 ${name} v${version} 携带已退役段 stallClose——断流卖出已腿化（stall 签名卖腿 condition 含 idleSecSinceLastSubstantialTick）。请将包升级为 stall 卖腿形态（deploy-trading-strategy.cjs 最新版产物）` |
| `gatePolicy`（顶层） | — | — | validatePack 报 `gatePolicy: 已退役（T216 迁 modules.pointType 类型路由——门控策略改由 point-type-router 注册表维护）` |

#### 2.3.2 必填与类型

- `loadStrategies`：见 §2.1 步骤 1-6（`!id/!name/!action/!condition` 是 JS 假值判断：`0`/`''`/`false`/`null`/`undefined` 都算缺失；`priority === undefined` 是严格检查，`null` 通过）。
- `validateLegs`：`side` 必须 `'buy'|'sell'`，否则 `side 必须是 'buy' 或 'sell'，实际 ${JSON.stringify(side)}`；`legs` 非空数组，否则 `腿集合必须是非空数组（空腿条目无意义）`；每个腿非对象 → `腿[i]必须是对象` 并跳过该腿；`condition` 必须 trim 非空字符串，否则 `腿[i]缺少 condition`。
- 卖腿 `cards`（仅 validateLegs/validatePack）：必须 `cards === 'all'` 或 `Number.isInteger(cards) && cards >= 1`；否则 `腿[i] 卖腿必须配置 cards（'all'=全清 或 ≥1 的整数张数；sellPercentage 已退役）`（**`loadStrategies` 不要求**；缺省 `cards:null` 合法）。
- `validateLegs` 不校验 `id/name/priority/action/maxExecutions/cooldownSec/stalledScanAfterSec/lockTokenAfterSell/cumulativeLossLockPct/enabled`。

#### 2.3.3 narrativeTriggerCondition × narrativeCallCondition 互斥（C84）

- 判据：`String(trigger || '').trim() !== '' && String(call || '').trim() !== ''`。
- `loadStrategies`：步骤 12 消息（见 §2.1）；顺序在 FA 字段校验之后、gmgn 之前。
- `validateLegs`：`腿[i] narrativeTriggerCondition 与 narrativeCallCondition 互斥（C84：触发轮后台分析新链 vs fire 同步直调旧链）`（顺序在卖腿 cards 检查之后、buyPhase 之前）。
- 单侧携带合法：仅 trigger 腿（新模型）或仅 call 腿（legacy）均通过并透传（`narrative_trigger_condition.cjs` H1/H2/H3）。

#### 2.3.4 buyPhase（T100 首买/再买路由）

- 仅买腿可配；值域严格 `'first'|'repeat'`；判定条件 `config.buyPhase != null && config.buyPhase !== ''`（`null`/`undefined`/`''` 视同未配；空白串 `' '` 非空 → 非法值）。
- `loadStrategies` 消息见 §2.1 步骤 14；`validateLegs` 消息 `腿[i] 非买腿携带 buyPhase（T100 首买/再买路由：该字段仅买腿可配）` / `腿[i] buyPhase 非法值 ${JSON.stringify(v)}（T100：仅支持 'first' | 'repeat'）`。
- 输出归一 `config.buyPhase || null`。

#### 2.3.5 signalGate（T117）与七个旧门字段互斥

- 仅买腿可配（非空归一产物 `sg.normalized != null`；注意 `signalGate:null/undefined` 无信号门；`signalGate:{}` 归一为对象 → 视为携带）。
- 互斥七字段（顺序固定）：`narrativeTriggerCondition, narrativeCallCondition, narrativePrefetchCondition, preBuyCheckCondition, repeatBuyCheckCondition, gmgnCheckCondition, cheatCheckCondition`。`loadStrategies` 消息见 §2.1 步骤 16；`validateLegs` 消息 `腿[i] signalGate 与 ${conflicts.join('/')} 互斥（T117：纯盘面门链 vs 旧链路门字段，并存行为未定义）`。
- 三个非买腿/形状检查的**顺序差异**（fixture 须区分）：
  - `loadStrategies`：步骤 11 先校验 `recheckCondition` 键域（若 signalGate 是 object）→ 步骤 16 normalize（形状/值域）→ 非买腿错误 → 互斥检查。
  - `validateLegs`：先 `normalizeSignalGate`（error → 报）；`sg.normalized != null && side !== 'buy'` → 报"仅买腿"（**不检查 conflicts/recheck**）；否则（买腿）报 conflicts（只收集 conflicts 一个 error，不早退）并**继续**校验 `recheckCondition`（语法/键域错误追加；因为 validateLegs 聚合全部错误）。
- `signalGate` 字段值域见 §1.5.5；`recheckCondition` 键域走 FA 集。

#### 2.3.6 卖腿去抖与 sellKind 规则

- 卖腿必须显式二选一（§1.5.4）：未配置/空段/部分段/缺键/冻结 0/旁路与确认窗并存 → 拒启（loadStrategies）或 400（validateLegs）。
- 两类**整包**启动防线（`_resolveStrategyPack`，在 `loadStrategies` 之前执行，逐腿收集**全部**坏腿后一次性 throw）：
  - T263：对 `def.sellLegs` 每条调 `normalizeSellLegDebounce(leg||{})`；若有坏腿 →
    `[T263] 策略包 ${name} v${version} 有 ${bad.length}/${def.sellLegs.length} 条卖腿未按新口径配置去抖（卖腿去抖是卖出策略的一部分，无引擎级缺省）——拒绝启动：\n  ${bad.join('\n  ')}\n（存量包可用 scripts/migrate-sell-debounce-legs.cjs 补齐，或在策略库页逐腿配置）`，每条格式 `卖腿[${i}]${leg&&leg.id?`(${leg.id})`:''} ${r.error}`。
  - T29X：对 `def.sellLegs` 每条调 `normalizeSellKind(leg||{}, 'sell')`；若有坏腿 → `[T29X] 策略包 ${name} v${version} 有 ${bad.length} 条卖腿卖出信号二分类配置非法——拒绝启动：\n  ${bad.join('\n  ')}`（同样 `卖腿[i](id) error`）。
- 实验级 ws 段退役键 `fourmemeWs/flapWs` 的 `sellDebounceMs/sellDebounceMinTicks/sellDebounceMaxWaitMs`：不拒启，引擎仅启动告警一次（T3 §5.1 `retiredSellDebounceKeys`）；不在 StrategyEngine 内。
- `sellKind`/`passGate` 规则见 §1.5.6；买腿携带 `sellKind:'proactive'`（或非空 `passGate`）也会被 `normalizeSellKind` 判 `hasMarker` → 拒启（`''` 不算携带）；卖腿 `sellKind:'proactive'` 显式携带且无 passGate 合法。

### 2.4 条件类字段与校验集路由表（loadStrategies vs validateLegs）

| 字段 | `loadStrategies` 校验集 | `validateLegs` 校验集 | 触发条件 | 备注 |
|---|---|---|---|---|
| `condition` | `availableFactorIds`（FA） | `faIds` | 必填 | 先 parse；validateLegs 语法错收集 |
| `narrativeCallCondition` | FA（若传） | `faIds` | trim 非空 string | 互斥检查另计 |
| `narrativePrefetchCondition` | FA（若传） | `faIds` | trim 非空 string | 回测引擎映射未透传（§6 Q3） |
| `narrativeTriggerCondition` | FA（若传） | `faIds` | trim 非空 string | 互斥检查另计 |
| `cheatCheckCondition` | FA（若传） | `faIds` | trim 非空 string | 仅买腿非空 → loadStrategies 步骤 15 / validateLegs 错 |
| `preBuyCheckCondition` | `preBuyAvailableFactorIds`（若传） | `preBuyIds` | trim 非空 string | 不分 action |
| `repeatBuyCheckCondition` | 同上 | `preBuyIds` | trim 非空 string | 不分 action |
| `gmgnCheckCondition` | `gmgnAvailableFactorIds`（若传） | `gmgnIds` | trim 非空 string | 不分 action |
| `signalGate.recheckCondition` | FA（若传；条件：signalGate 是 object 且 rc 为 trim 非空 string） | FA（仅在 `sg.normalized != null` 的买腿分支，不收集于卖腿分支） | 非空 string | 形状/长度由 normalizeSignalGate 判 |

`validateLegs` 中 `CONDITION_FIELDS` 遍历顺序（**全字段收集，错误按此序追加**）：`condition, narrativeCallCondition, narrativePrefetchCondition, narrativeTriggerCondition, cheatCheckCondition, preBuyCheckCondition, repeatBuyCheckCondition, gmgnCheckCondition`；`signalGate.recheckCondition` 在 signalGate 分支内单独校验（位于 CONDITION_FIELDS 循环之前）。

### 2.5 策略库/包校验与引擎启动解析（引擎侧数据契约）

#### 2.5.1 `validateLegs(side, legs)`（纯函数；返回 `{valid, errors:string[]}`，不 throw）

按腿 `forEach((leg,i))` 收集错误（**不中断**），每腿检查顺序：
1. leg 非对象 → `腿[i]必须是对象` 并 `return`（跳过该腿）。
2. `condition` 缺失/空串 → `腿[i]缺少 condition`（仍继续后续字段检查；之后 CONDITION_FIELDS 会对该字段跳过因为非 string）。
3. `side === 'sell'`：`sellPercentage != null` → 退役错；`cards` 非法 → 必须配置 cards 错。
4. C84 互斥错（§2.3.3）。
5. buyPhase 错（§2.3.4）。
6. 卖腿：`normalizeSellLegDebounce(leg)` error → `腿[i] ${error}（T109/T263 卖腿去抖）`。买腿：`normalizeSellDebounce(leg.sellDebounce)` error → `腿[i] ${error}（T109 卖腿确认去抖段）`；否则 `normalized != null` → `腿[i] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖：该字段仅卖腿可配）`。
7. `factorSellFilter` 非 null/undefined → 退役错（§2.3.1）。
8. `normalizeSellKind(leg, side)` error → `腿[i] ${error}（T29X 卖出信号二分类）`。
9. `cheatCheckCondition` trim 非空且 `side !== 'buy'` → `腿[i] 非买腿携带 cheatCheckCondition（CD158 买信号驱动作弊门：该字段仅买腿可配）`。
10. `pointType` 非 null/undefined：`side !== 'buy'` → `腿[i] 非买腿携带 pointType（T242 腿↔点位类型绑定：该字段仅买腿可配）`；否则需 `typeof string && id !== 'normal' && id ∈ POINT_TYPES.map(id)`，否则 `腿[i] pointType 绑定非法 ${JSON.stringify(pt)}（T242：须为注册表内非 normal 类型 id——${ids.join('/')}）`（`ids` 为 29 个注册表 id 全表含 normal，按注册表序）。**允许绑定 `active:false` 类型**（单测锁：high_hold_retail 合法，激活归实验层）。
11. `signalGate`：见 §2.3.5。
12. CONDITION_FIELDS 循环（§2.4）：每字段 parse+validate；未知因子 error `腿[i] ${field} ${v.errors.join('; ')}`；语法错 `腿[i] ${field} 语法错误: ${e.message}`。
- 单测 `_test_strategy_library_validate_legs` E 段：**side 错配放行**（买腿带 `sellPercentage` 放行；卖腿带 `preBuyCheckCondition` 放行——引擎「携带不生效」语义）。注意 `factorSellFilter` 买腿被拒、`sellPercentage` 买腿放行、`sellDebounce` 买腿非空段拒（两侧不完全对称，见逐条规则）。

#### 2.5.2 `validatePack(definition)`（纯函数；`{valid, errors}`）

- `definition` 非 plain object → errors `['definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）']`。
- 顶层键白名单 `PACK_TOP_KEYS = ['buyLegs','sellLegs','burstCooldown','modules']`；未知键 → `definition 携带未知顶层键 ${unknownKeys.join('/')}（可用：${PACK_TOP_KEYS.join('/')}）`（**顶层未知键只报一次，仍继续后续检查**）。
- `buyLegs` 非空数组否则 `buyLegs 必须是非空数组`；否则 `validateLegs('buy', buyLegs).errors` 追加（每条仍带 `腿[i] ` 序号的**包内索引**）。
- `sellLegs` 同上（消息 `sellLegs 必须是非空数组`）。
- `stallClose` 非 undefined/null → RETIRED 错误（§2.3.1，不区分形状，字符串也拦）。
- `burstCooldown` 非 undefined/null → `validateBurstCooldownSection` 错误清单：
  - 非 plain object → `burstCooldown 段形状非法（须为对象；{}=全默认启用）`（单条返回）。
  - 缺省 `check1Sec=15`, `check2Sec=30`；逐键值域：`check1Sec` 整数 [1,600]；`check1MinAbsorbBnb` 数值 [0,100]；`check2ConfirmSec` 整数 [1,600]；`check2Sec` 整数 [2,3600]；`check2MinAbsorbBnb` 数值 [0,100]；消息含字段名与范围。注意：`_intInRange/_numInRange` 要求显式 `Number.isInteger` / `typeof number && Number.isFinite`（字符串数字拒）。
  - `check2Sec <= check1Sec` → `burstCooldown.check2Sec(${c2}) 必须大于 check1Sec(${c1})——批2 观察段为空则快线/兜底永不可达`（使用**缺省回填后**的 c1/c2）。
- `gatePolicy` 非 undefined/null → RETIRED 错误（§2.3.1）。
- `modules` 非 undefined/null：非 plain object → `modules 段形状非法（须为对象：{模块名: 版本键}，键在场=模块启用）`；否则逐 entry 调 `assertModuleKey(name,key)` catch → `modules.${name}: ${e.message}`；再检查未知模块名 `modules 携带未知模块名 ${unknownMods.join('/')}（可用：${MODULE_NAMES.join('/')}）`（**注意**：未知模块名会同时收到 assertModuleKey 抛出的 `策略包 modules 携带未知模块名 ...` 与 unknownMods 追加的第二条错误，顺序=先 assert 循环错误、后 unknownMods；Rust 保留双错误或按 QA 裁定，见 §6 Q19）。
- `pointType` 绑定 ↔ `modules.pointType`：`ptModuleOn = definition.modules 是 plain object && modules.pointType !== undefined && !== null`（只判键在场，**不调用 resolveModules 校验版本键**）；若 `!ptModuleOn` 且任一买腿 `pointType !== undefined && !== null` → `买腿携带 pointType 绑定但 modules.pointType 未启用（T242：腿↔点位类型绑定依赖类型路由，无模块=绑定无消费点）`。

#### 2.5.3 `AbstractTradingEngine._resolveStrategyPack` 引擎启动解析（引擎侧契约 + fail-fast 顺序）

入参 `this._experiment.config`（`cfg`），async（仅 DB 读取 `strategy_library` + `resolveModules` 异步解析版本；Rust M1 侧应为纯函数 + 注入 `PackRow`）：

1. **SPT 卖出点位类型覆盖先解析**（先于 strategyId 分支）：
   - `resolveSellPointTypeOverride(cfg.sellPointTypes)`（脏覆盖 throw）；`effectiveSellPointTypeActive`；`resolveSellPointTypePolicyOverride(cfg.sellPointTypes?.policy)`（脏覆盖 throw）。
   - 失败消息前缀 `[sellPointType] 实验 config.sellPointTypes...`（§4.4.4）。
2. 重置入口态：`_pointTypeActiveById=null`、`_pointTypeDisabledLegs=[]`、`_pointTypeCardQuota=null`、`_premiseEnabled=false` 等（早退路径也归零，单测 E6）。
3. 若 `!cfg.strategyId`：
   - 若 `cfg.strategiesConfig.buyStrategies` 或 `sellStrategies` 是数组 → throw `[T202] 实验 ${id} 携带旧内嵌策略腿（strategiesConfig.buy/sellStrategies）——已不前向兼容。请在策略库建/选交易策略包，并把实验 config 换为顶层 strategyId（克隆脚本 clone-experiment.cjs --pack <包名> 可转换；存量实验行不迁移不删除）`；
   - 否则直接 return（后续 `_buildStrategyConfig` throw `实验 ${id} 没有配置交易策略。请在实验配置中设置顶层 config.strategyId（策略库交易策略包）。`）。
   - 注意：存在 `strategyId` 时旧内嵌腿不触发该错误（被忽略）。
4. 查库 `strategy_library.select('id,name,version,definition').eq('id',cfg.strategyId).single()`；失败/无行 → `[T202] 策略包解析失败（strategyId=${id}）: ${err||'未找到'}`。
5. `definition` 校验（**非 validatePack**，仅最小形状）：`!def || typeof !== 'object' || !Array.isArray(def.buyLegs) || buyLegs.length===0 || !Array.isArray(def.sellLegs) || sellLegs.length===0` → `[T202] 策略包 ${name} definition 非法（buyLegs/sellLegs 须为非空数组）`。
6. `resolveModules(def.modules)`：`modules == null` → `{}`；非对象/数组 → `策略包 modules 段形状非法（须为对象）`；逐键 `assertModuleKey`（未知模块/版本键 throw：`策略包 modules 携带未知模块名 ...` / `策略包 modules.<name> 携带未知版本键 ...`，可用键列表）。
7. 若 `def.modules.pointType`：`assertPointTypesValid(new FourMemeFactorAggregator({}).getFactorKeys())`（全 29 类型 condition 走 FA 490 键 validate、`premise` 形状 `assertRegistryPremisesValid`、每类型 `active` 必须 boolean、`policy` 维度/值域校验、`factorCheckArmExempt` 非空 string[]、`factorCheckArmActivate` 可空 string[]、`normal` 必须在末位；详见 `richer-analysis`）。
8. T242 pointType 激活：
   - `cfg.pointTypes` 非 undefined/null 且 `modules.pointType` 未启用 → `[pointType] 实验 config.pointTypes 在场但策略包未启用 modules.pointType——点位类型激活覆盖无消费点，拒启（请换用启用 pointType 的策略包或删除该段）`。
   - `assertLegPointTypeBindings(def.buyLegs, moduleOn)`：每条带 `pointType` 的买腿须 string ∧ != 'normal' ∧ ∈ POINT_TYPES，否则 `[pointType] 买腿[i]（P${priority??'-'}）pointType 绑定非法 ${JSON.stringify(id)}（须为注册表内非 normal 类型 id：${known.join('/')}）`；若 `!moduleOn` → `[pointType] 买腿 P${priority} 携带 pointType 绑定 ${id} 但策略包未启用 modules.pointType——绑定无消费点（腿↔类型绑定依赖类型路由），拒启`。
   - `moduleOn` 时：`resolvePointTypeOverride(cfg.pointTypes)`（形状/未知键/未知类型/非布尔/停用 normal/空覆盖 → throw `[pointType] ...`，见 §4.4.4）；`effectivePointTypeActive`；`resolvePointTypeCardQuota`；`_pointTypeDisabledLegs = bindings.filter(b => activeById[b.pointType]===false).map(b=>b.priority)`；若 `def.buyLegs.every(leg => leg.pointType && activeById[leg.pointType]===false)` → `[pointType] 实验 ${id} 的点位类型激活覆盖使买腿清空（专属腿 P${disabled.join('/P')} 全部停用）——永不触发，拒启`。
   - 审计 `strategyResolved.pointTypes = {source:'experiment'|'registry', active:[...], inactive:[...], disabledLegs:[...], cardQuota}`（仅 moduleOn 才有该键）。
9. `_premiseFailExitActive = def.sellLegs.some(isPremiseFailLeg)`；`resolveEnginePremise(POINT_TYPES, activeById, def.buyLegs)`（无启用 premise 类型→不启用）；启用时 `resolvePremiseLegIds`（腿 id = 位置 id 规则）并打日志。
10. `def.stallClose` truthy → T233 throw（§2.3.1）。
11. T263 卖腿去抖整包防线（§2.3.6）。
12. T29X sellKind 整包防线（§2.3.6）。
13. 缓存 `_strategyDefinition = def`；`_strategyResolved = {id, name, version, resolvedAt: new Date().toISOString(), modules: modulesResolved, legs: {buyLegs: def.buyLegs, sellLegs: def.sellLegs}, pointTypes?:..., sellPointTypes: {...}}`。
    - `sellPointTypes` 审计键恒在：`{version: SPT8, source: override?'experiment':'registry', active:[...], inactive:[...], policyOverride: policyById}`；`active/inactive` 按注册表顺序列布尔 true/false 的 id。
    - 写回 `cfg.strategyResolved` best-effort：updateConfig 失败/异常仅 warn，不阻塞、内存 `config` 不更新（单测 C7）。
14. `_buildStrategyConfig()`：有 `_strategyDefinition` 时
    - 若 `_pointTypeActiveById` 为 null（包无 pointType）→ 原引用返回 `{buyStrategies: def.buyLegs, sellStrategies: def.sellLegs}`（**同引用**，单测 D1/E5）；
    - 否则 `buyStrategies = def.buyLegs.filter(leg => !(leg.pointType && activeById[leg.pointType]===false))`（数组新实例，**不改写缓存 def**），`sellStrategies = def.sellLegs`（原引用）。过滤后买腿数组索引重排 → 位置 id 前移（`buy_<filteredIdx>_<priority>`）。
    - 无缓存 → throw `实验 ${id} 没有配置交易策略。请在实验配置中设置顶层 config.strategyId（策略库交易策略包）。`

### 2.6 日志与错误传播

- `loadStrategies` 每条成功：`console.log('✅ [启用|禁用] ${name}: 买入|卖出${maxExecText} | 优先级:${priority}${cardsText}${cooldownText}${sdText}')` + `console.log('   条件: ' + config.condition)`；尾部 `console.log('📊 加载了 N 个策略')`；失败：`console.error('❌ 加载策略失败 [i]: ' + error.message)` 后 `throw error`。
- 日志非语义契约（单测普遍 stub `console.log` 为空）；Rust 建议提供可选 `Logger` trait 或静默，对拍输出不比较 stdout/stderr。
- 所有 fail-fast 均为**同步 throw Error**（Rust `Result<_, StrategyError>`，错误类型建议区分所需消息与结构化 code，但 `Display` 必须逐字一致供 fixtures 对拍）。

---

## 3. 条件接口与求值语义

### 3.1 `loadStrategies` 与 `ConditionEvaluator`

- 主 `condition`：`parseCondition(config.condition)` → 存进 `strategy.condition`（**AST 对象**，不是字符串）；同时 `strategy.conditionText = config.condition`（**原文未 trim**，供卖出过滤/门层 `legConditionText` 子串签名：`chg5Pct >=`、`fallLegSec`、`idleSecSinceLastSubstantialTick`、`boughtByPointType ==`、`entryPremiseFailed` 等；T1 §4.1 事故：历史 `String(AST)` 导致 preFilter 恒 null）。
- 其余条件字段**不 parse** 存原文串（§1.2）；校验时临时 `parseCondition(raw)`。
- `loadStrategies` 校验调用 `this._evaluator.validateCondition(ast, set)`（T1 §2.4）；IS NULL/IS_NOT_NULL operand 必须校验（hg55 事故，单测 A3/A4/A6）。
- Rust API 必须显式区分 raw 与 AST（例如 `ConditionInput::Raw`/`ConditionInput::Ast(Arc<Ast>)`；`condition_text: String` 与 `condition: Arc<Ast>` 并存），提供给消费方的 `leg_condition_text(leg)` 双形状习惯（AST 读 `condition_text`，字符串腿读 `condition`）。
- 消费侧：`BacktestEngine` 用 `ConditionEvaluator.collectFactorKeys(s.condition)` 构 `_buyTriggerKeys`（AST 直传）；`extractBuyRangeFromCondition(s.condition)` 提 age 区间（AST 直传，T1 §2.6）；策略加载后 AST 不可变语义建议（T1 OPEN-QUESTION-12）。

### 3.2 `evaluate` 与资格过滤 `_isStrategyEligible`

`evaluate(factorResults, tokenAddress, timestamp = Date.now(), tokenData = null, actionFilter = null, opts = null)`：

- `tokenAddress` **完全未使用**（仅签名保留）；`timestamp` 为冷却时钟（回测虚拟时钟，实时 Date.now()）。
- `excludeIds = opts && opts.excludeStrategyIds ? opts.excludeStrategyIds : null`（Set<string> 或 null；空 Set truthy，`.has` 恒 false 无影响）。
- 遍历 `this._strategies`（已按 priority 升序稳定排序）：
  1. `_isStrategyEligible` 为 false → skip。
  2. `this._evaluator.evaluate(strategy.condition, factorResults)`（**无 try/catch**：条件求值抛错（例如 factorResults=null 读属性 TypeError）直接向上冒泡）。
  3. true → push。
- 无触发 → `null`；否则返回 `triggeredStrategies[0]`（因数组有序，等价最高优先级/首个）。

`_isStrategyEligible(strategy, tokenData, timestamp, actionFilter, excludeIds)` 顺序与精确边界：
1. `actionFilter && strategy.action !== actionFilter` → false（`actionFilter` 为 truthy 才启用过滤；`null`/`''` 不过滤）。
2. `excludeIds && excludeIds.has(strategy.id)` → false（按 `strategy.id` 字符串全等；不区分 action）。
3. `!strategy.enabled` → false（`enabled` 非 truthy 均不可用；`setStrategyEnabled` 可写任意值，常为 bool）。
4. `strategy.buyPhase != null`：
   - `completedPairs = tokenData && Array.isArray(tokenData.completedPairs) ? tokenData.completedPairs.length : 0`（缺失/非数组 → 0 = round 0）；
   - `'first'` 且 `completedPairs > 0` → false；
   - `'repeat'` 且 `completedPairs === 0` → false。
5. `strategy.maxExecutions && tokenData && tokenData.strategyExecutions`：
   - `execution = tokenData.strategyExecutions[strategy.id]`；
   - `execution && execution.count >= strategy.maxExecutions` → false（`maxExecutions` 假值不限制；`count` 缺失/undefined 时比较为 false；JS `>=` 数值强转；`maxExecutions` 为负数/非数行为按 JS 原样）。
6. `strategy.cooldownSec != null && tokenData && tokenData.strategyExecutions`：
   - `execution = tokenData.strategyExecutions[strategy.id]`；
   - `execution && execution.lastExecuted != null && (timestamp - execution.lastExecuted) < strategy.cooldownSec * 1000` → false。
   - 边界：差 `== cooldownSec*1000` → **放行**（严格 `<`）；时钟回拨差为负也 `<` → 冷却中；`lastExecuted=null/undefined` 不拦。
7. 其余 → true。

资格过滤顺序决定语义：动作过滤 → exclude → enabled → buyPhase → maxExecutions → cooldownSec；低优先级腿在高优先级腿被滤掉时自然顶上（阶梯接棒，单测 D5/B6/card 2.2）。

### 3.3 `mayTrigger`（三值预筛）

`mayTrigger(factorResults, tokenAddress, timestamp = Date.now(), tokenData = null, actionFilter = null, opts = null, knownKeys = null)`：

- 与 `evaluate` 共用 `_isStrategyEligible`（同一过滤顺序与阈值，防漂移）。
- 遍历 eligible 策略，`try { this._evaluator.evaluateTri(strategy.condition, factorResults, knownKeys) !== false → return true } catch → return true`。
- 全部 eligible 策略三值结果确定 `false` → 返回 `false`。`evaluateTri` 返回 `null`（UNKNOWN）或 `true` 都视作"可能触发"。
- `knownKeys` 语义按 T1 §2.3：
  - `null` → 不启用已知键门（所有因子操作数按 `factorResults` 读取，缺失→undefined→比较 false/UNKNOWN 行为随 T1）；
  - 空 Set → 所有因子操作数 UNKNOWN；字面量仍已知；`IS NULL` → UNKNOWN；因此形如 `x > 1 AND y < 0` 两侧 unknown → 返回 `null`（`null !== false` → mayTrigger true）；只有能确定 false（如 `x > 1 AND 1 > 2`）才 false；
  - 任意 Set → 未在 `knownKeys` 的因子操作数 UNKNOWN；Kleene AND/OR 短路（T1 §2.3.2）。
- 实测边界（`_test_backtest_trigger_factor_subset` D）：`s1=missingExpensive >= 1`（键不在 known）→ UNKNOWN（possible），排除 s1 后 `s2=tokenAgeSec>=15` 在 cheap `{tokenAgeSec:5}` 下确定 false → `mayTrigger=false`；`buyPhase='repeat'` round0 不可见 → false；`maxExecutions:1` 且 `count=1` → false；`cooldownSec:10` 且 `lastExecuted:0`：ts=1000 差 1000 < 10000 → false，ts=20000 差 20000 ≥ 10000 → true；`actionFilter` 不匹配 → false。
- 调用方（BacktestEngine）在 `mayTrigger` 抛异常时保守按可能触发继续（调用层 try/catch，不属本模块）。

### 3.4 `evaluateCondition(condition, factorResults)`

- 签名接受条件字符串（文档）或 AST（`evaluate` 支持两者）；内部 `try { return !!this._evaluator.evaluate(condition, factorResults) } catch (error) { console.warn('[StrategyEngine] 条件表达式评估失败(fail-closed): ' + condition + ' - ' + error.message); return false; }`。
- **fail 方向**：任何解析错/求值异常/缺失键异常 → 返回 `false`（不触发）+ `console.warn`（含 `condition` 与 error.message）；与 `evaluate` 的"异常向上冒泡"不同。
- 用途：`narrativeCallCondition` 同步直调条件、`recheckCondition` 等领域条件按需求值；因每次调用传字符串（非装载 AST），依赖 `_evaluator._cache` 缓存解析结果。
- 实测：`evaluateCondition('nope > 1', {})` → false（缺失键比较 false，无 warn）；`evaluateCondition('a >= &&&', {})` → false + warn `期望右操作数`；`evaluateCondition` 支持字符串等值/IS NULL 等 T1 全部语法。

### 3.5 其余读取/状态方法

- `getStrategy(id)`：线性首匹配（重复 id 取排在前者；loadStrategies 不查重 id）。
- `getAllStrategies()`：浅拷贝数组（外部修改数组长度不影响引擎，改元素对象会生效）。
- `setStrategyEnabled(id, enabled)`：找到则写 `enabled = enabled`（**不 Boolean 强转**：传 `'false'` 字符串仍 truthy）并 `console.log(`${enabled ? '启用' : '禁用'}策略: ${strategy.name}`)`，返回 true；否则 false。
- `getStrategyStatus(id, tokenAddress, timestamp)`：忽略 tokenAddress/timestamp，返回 `{id,name,action,priority,enabled}` 或 null。
- `getAllStrategiesStatus(tokenAddress, timestamp)`：对每个 `_strategies` 调 `getStrategyStatus(s.id, ...)`。
- `getStrategyCount()`：`_strategies.length`。
- `getStatusSummary()`：`{totalStrategies, enabledStrategies: filter(s=>s.enabled).length, strategies: [{id,name,action,maxExecutions,priority,enabled}]}`（对象键序固定）。

---

## 4. 优先级 / 执行次数 / 去抖接线 / 策略包数据契约

### 4.1 排序与优先级

- `_strategies.sort((a,b) => a.priority - b.priority)`：JS `Array.prototype.sort` 自 ES2019 起**稳定**（同 priority 保持输入相对序）。
- 比较器使用 JS `-`（ToNumber）：`priority` 为 number 正常；`null`→0；`'5'`→5；`true`→1；非数值字符串/NaN→比较结果 NaN（V8 视作 0，保持原相对序）。**不**对 priority 做校验/归一（仅 `=== undefined` 拒启）。Rust 实现必须逐位复刻（将 priority 做 JS ToNumber 后比较，NaN 视 0 不交换；或维护原始序稳定排序键 `(to_number_js(priority) with NaN→0?)`——注意 NaN 比较语义：V8 TimSort comparator 返回 NaN 时按 +0 处理，等价于"两元素相等、保持稳定"；若同元素与前后两次比较返回 NaN 与数值混合，严格复刻建议按 JS 排序算法行为或先验证稳定排序键等价性；fixture 覆盖混合类型见 §5.2）。
- 排序作用于**全部买+卖策略混合数组**；`evaluate` 调用方通常传 `actionFilter` 分离买/卖腿（持仓中只看卖腿以免同优先级买腿遮蔽卖出）。
- 单测 F24b 主包 40 卖腿排序结果（仅卖腿装载，输入=包顺序，stable sort 后）：
  `sell_0_0, sell_29_0, sell_30_0, sell_31_0, sell_32_0, sell_33_0, sell_34_0, sell_35_0, sell_38_0, sell_1_1, sell_2_1, sell_3_1, sell_4_1, sell_5_1, sell_6_1, sell_7_1, sell_8_1, sell_9_1, sell_10_1, sell_11_1, sell_16_1, sell_17_1, sell_18_1, sell_19_1, sell_20_1, sell_25_1, sell_26_1, sell_28_1, sell_36_1, sell_37_1, sell_12_2, sell_21_2, sell_22_2, sell_23_2, sell_24_2, sell_27_2, sell_39_2, sell_13_3, sell_14_5, sell_15_7`
  对应 `cooldownSec` 数组（同序，40 项，JS 实测/F24b 原样）：`[10, null, null, null, null, null, null, null, 10, null, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 10, 10, 10, null, 3600, 3600, 3600, 3600, 10, 10, null, 60, 60]`（fixture 直接以数组转储对拍，勿手写）。

### 4.2 执行次数 / 阶段 / 冷却字段归一

| 字段 | 归一（loadStrategies） | 运行时语义（evaluate/mayTrigger） | 备注 |
|---|---|---|---|
| `maxExecutions` | `config.maxExecutions \|\| null` | `execution.count >= maxExecutions` 时不可用；为 null/0 不限次 | 卖/买腿通用（实际主要卖腿+信号源腿用） |
| `buyPhase` | 校验后 `config.buyPhase \|\| null` | round 路由（§3.2 第 4 步） | 仅买腿 |
| `cooldownSec` | `Number(v)` 有限且 >0 否则 null（正小数保留） | `timestamp - lastExecuted < cooldownSec*1000` 不可用；恰线放行 | 腿级冷却（卖信号发出/成交写 `lastExecuted`；回测虚拟时钟由调用方传） |
| `signalGate.maxTriggers` | `normalizeSignalGate` 缺省 1，整数 [1,100] | **不在 StrategyEngine 内**：引擎用类型内触发计数 + `excludeStrategyIds` 排除耗尽腿（T117/T132） | 与 maxExecutions 独立 |
| `signalGate.triggerCooldownSec` | 缺省 3，数值 (0,3600] | **不在 StrategyEngine 内**：引擎按上次触发时刻排除本腿（T370/T386） | 与 `cooldownSec`、`maxTriggers` 独立 |
| `signalGate.fpRetry` | 缺省 0，整数 [0,10] | **不在 StrategyEngine 内**：门链 FP 重评预算（T203） | 转给门链元数据 |
| `stalledScanAfterSec` | `Number(v)` 有限且 >0 否则 null | **不在 StrategyEngine 内**：引擎读 stall 腿（`isStallSellLeg` 按 conditionText 含 `idleSecSinceLastSubstantialTick`）最大正值 ?? 缺省 45s；**引擎组装白名单未透传该字段 → 实测经 live/backtest 装载的 strategy 恒为 null**（§6 Q1） | 仅 stall 腿 |
| `cumulativeLossLockPct` | `typeof === 'number'` 否则 null（NaN/Inf 原样） | 引擎取卖腿最大值作累亏闩锁（`_cumLossLockPct = max(...)`） | 透传字段 |
| `lockTokenAfterSell` | `!!v` | 引擎卖后锁 token 机制 | 透传字段 |

### 4.3 卖腿去抖接线（引用 T3，不重复运行期实现）

- **配置载体**：卖腿去抖是卖出策略的一部分，逐腿二选一（`bypassDebounce:true` / `sellDebounce` 三键齐全），**无引擎级缺省**；`sellDebounce.byType` 按卖出点位类型覆盖（覆盖条目本身三键齐全且 `debounceMs>0`；基础三键仍必填）。退役字段 `sellDebounceMs/sellDebounceMinTicks/sellDebounceMaxWaitMs` 在实验 ws 段只告警不拒启（T3 §5.1）。
- **装载接线**：`loadStrategies` 为卖腿调 `normalizeSellLegDebounce` → `bypassDebounce`（bool）/`sellDebounce`（三键对象|null）/`sellDebounceByType`（覆盖表|null）；买腿 `bypassDebounce:false / sellDebounce:null / sellDebounceByType:null`。
- **运行时消费（T3 §5.2）**：`core/sell-debounce.js` 的 `resolveSellLegDebounce(strategy, typeKey)`（旁路 → `{immediate:true,params:null,typeKey:null}`；确认窗命中覆盖 → 覆盖三键 + `typeKey`；否则基础三键 + `typeKey:null`；非法手构腿 throw 不兜底）；`summarizeSellLegDebounce` / `maxSellDebounceMs` 供启动日志与回测收尾（`maxSellDebounceMs` 必须计入 byType 覆盖窗）。
- **主包分布（v185 40 卖腿）**：立即卖 10（`stallStop, mmShapeBreak, bundlePumpExit, mmBreakdownExit, premiseFailExit, dipBounceExit, mmStrongShapeLostExit, mmInnerTradesExit, entrySmallSellBundleExit, highProfitNoBackingExit`）；确认窗 30：
  - 1000ms·1tick·60s ×5（F 五腿）
  - 1500ms·3tick·60s ×11（spikeUpTrim、profitTakeProfit100、weakZhuang×4、profitLock×5）
  - 2500ms·3tick·60s ×10（A/B 十腿；带 `byType:{low_cap:{1000,1,60000}, mid_cap:{8000,5,60000}}`）
  - 3500ms·5tick·120s ×1（graduationTakeProfit1）
  - 3500ms·8tick·120s ×1（hardStopLoss）
  - 8000ms·5tick·60s ×2（downtrendStopAFloor/BFloor）
  - 启动摘要字符串见 F21（fixture 原样录制）。

### 4.4 策略包 / 克隆 / 当前库版展示：引擎侧数据契约

#### 4.4.1 包 definition 与 `strategyResolved` 审计

- 包 definition 顶层键（PACK_TOP_KEYS）：`buyLegs`（非空腿数组）、`sellLegs`（非空腿数组）、`burstCooldown`（可选，在场即启用 `{}`=全默认）、`modules`（可选，`{factorCheck?, cheatCheck?, actFrontGate?, buyPointCheck?, pointType?}`；键缺席=模块关；缺段=四门全关）。
- 腿字段（包级）：buy 腿含 `priority, cards, condition, pointType, maxExecutions?, buyPhase?, signalGate?, description?`（主包 22 条实见键集：`action, priority, pointType, condition, maxExecutions, buyPhase, signalGate, description, cards`）；sell 腿含 `id?, name?, action?, priority, condition, cards, maxExecutions?, cooldownSec?, bypassDebounce?, stalledScanAfterSec?, sellDebounce?, sellKind?, passGate?, description?`（主包 40 条实见键集：`id, name, action, priority, condition, cards, maxExecutions, cooldownSec, bypassDebounce, stalledScanAfterSec, description, sellDebounce, sellKind, passGate`）。
- 启动审计 `config.strategyResolved`（引擎写回，best-effort）：
  `{id, name, version, resolvedAt: ISO8601, modules: {模块名: 具体版本常量}, legs: {buyLegs, sellLegs}（启动时腿定义原样快照）, pointTypes?: {source, active[], inactive[], disabledLegs[], cardQuota}, sellPointTypes: {version, source, active[], inactive[], policyOverride}}`。
  - `pointTypes` 键仅包启用 `modules.pointType` 时出现。
  - `sellPointTypes` 恒出现（卖出类型代码侧恒生效）。
- 实验 config 顶层策略引用：`config.strategyId`（策略库行 id）；`config.pointTypes = {active?: {类型id: bool}, cardQuota?: {类型id: (0,1]}}`（≤ 仅当包启用 pointType）；`config.sellPointTypes = {active?: {类型id: bool}, policy?: {类型id 或 '*': {维度: 值}}}`；`positionManagement.perCardBNB`（卡牌开关）；`strategiesConfig` 仅允许保留 `stats/eventRecording/permanentBlockCondition` 等非腿键（旧 `buyStrategies/sellStrategies/libraryRefs` 须剥离）。

#### 4.4.2 模块注册表（module-registry）

- `REGISTRY` 模块与版本键（当前最多两代/模块）：
  - `factorCheck`: `v1`（resolve → `FACTOR_PREBUY_VERSION` = `FP183` at baseline；无 v2）
  - `cheatCheck`: `v1`（Jev 代 D3.x，async dynamic import）/ `v2`（因子代 `CHEAT_FACTOR_VERSION`=`CF1`）
  - `actFrontGate`: `v1`（AF 系）/ `v2`（`ACT_FRONT_FACTOR_VERSION`=`AF3`）
  - `buyPointCheck`: `v1`（BP 系）/ `v2`（`BUY_POINT_FACTOR_VERSION`=`BPF3`）
  - `pointType`: `v1`（`POINT_TYPE_VERSION`=`PT333`；无 v2）
- `MODULE_NAMES = ['factorCheck','cheatCheck','actFrontGate','buyPointCheck','pointType']`（序固定）。
- `assertModuleKey(name, key)` 错误消息：`策略包 modules 携带未知模块名 ${JSON.stringify(name)}（可用：${MODULE_NAMES.join('/')}）` / `策略包 modules.${name} 携带未知版本键 ${JSON.stringify(key)}（可用：${Object.keys(variants).join('/')}）`。
- `resolveModules(modules)`：null/undefined → `{}`；非 plain object/数组 → `策略包 modules 段形状非法（须为对象）`；逐 entry assert 后 resolve（异步）。
- `listModuleVersions()`：`{模块: [版本键...]}`。

#### 4.4.3 位置 id 与当前库版展示（引擎 ↔ Web 契约）

- **引擎腿 id 规则**：live：`buy_${idx}_${s.priority || 0}` / `sell_${idx}_${s.priority || 0}`；backtest：`${kind}_${idx}_${s.priority || 0}`；`idx` = **过滤掉停用专属买腿后**的数组下标；`priority || 0`（null/undefined/0 → 0；字符串原样拼接）。包腿自带 `id`（如 `stallStop`/`downtrendStopAMm`）**不进入** `strategy.id`（被位置 id 覆盖）；Web 物化保留 `packLegId = leg.id || null`。信号 `metadata.strategyId` 写位置 id。
- **Web 物化数据源优先级**：`config.strategyResolved.legs` 启动快照（存在且形状合法 → 零库拉取、无漂移注记；形状非法（如空数组）→ 不物化不冒充）→ 否则拉策略库当前版（`GET /api/strategy-library/:id`）并按 `strategyResolved.version` 与当前 version 判漂移注记（条件取自当前库版，未必是触发时腿）。买腿按 `strategyResolved.pointTypes.disabledLegs`（优先级列表）剔除后再套位置 id（与引擎过滤后编号同构）。
- **查询口径**：位置 id 精确查；带腿 id 未命中 → 返回 null + `_legLookupMiss` 留痕（不静默回退首腿）；不带腿 id（观察信号卡/无 id）→ 有意取首腿条件；手工交易（`strategyName==='手工交易'`）不查；硬出口合成 id（`stopLossPrice` 等）不挂腿条件。`_findSellLeg` 走同一份物化腿。

#### 4.4.4 实验级点位类型覆盖解析（`_resolveStrategyPack` 调用；错误消息）

- `resolvePointTypeOverride(cfgPointTypes)`（`point-type-router.js`）：
  - null/undefined → null；非对象/数组 → `[pointType] 实验 config.pointTypes 须为对象 {active: {类型 id: 布尔}, cardQuota?: {类型 id: 比例}}`；
  - 未知顶层键 → `[pointType] 实验 config.pointTypes 携带未知键 ${k}（仅支持 active / cardQuota）`；
  - `active` 非对象/数组 → `[pointType] 实验 config.pointTypes.active 须为对象 {类型 id: 布尔}`；
  - 空 active → `[pointType] 实验 config.pointTypes.active 为空（无覆盖请删除该段）`；
  - 未知类型 id → `[pointType] 实验 config.pointTypes.active 未知类型 "${id}"（可用：${known.join('/')}）`（29 id 注册表序）；
  - 非布尔 → `[pointType] 实验 config.pointTypes.active.${id} 须为布尔，实际 ${JSON.stringify(v)}`；
  - `active.normal === false` → `[pointType] normal 兜底类型不可停用——未命中任何类型的信号恒走 normal 全门语义，停用只会丢分类留痕（要停的是各类型时 normal 恒保留）`；
  - 同时调用 `resolvePointTypeCardQuota(cfgPointTypes)`：形状/空/未知类型/值非 `(0,1]` 数值 → `[pointType] 实验 config.pointTypes.cardQuota...` 错误；返回 `{类型id: 比例}` 或 null。
  - `effectivePointTypeActive(override)`：注册表每类型一键，`override[id]` 存在则取 `=== true`，否则 `type.active !== false`（布尔表）。
- `assertLegPointTypeBindings(buyLegs, moduleEnabled)`：见 §2.5.3 步骤 8（返回 `[{index, priority, pointType}]`；含 `P${leg.priority ?? '-'}`）。
- `resolveSellPointTypeOverride(cfgSellPointTypes)`：
  - null/undefined → null；非对象/数组 → `[sellPointType] 实验 config.sellPointTypes 须为对象 {active: {类型 id: 布尔}, policy: {类型 id 或 *: {维度: 值}}}`；
  - 未知顶层键（仅 active/policy）→ `[sellPointType] 实验 config.sellPointTypes 携带未知键 ${k}（仅支持 active/policy）`；
  - `active` 缺省/null：有 policy → 返回 null（只覆盖 policy，激活表无覆盖）；无 policy → `[sellPointType] 实验 config.sellPointTypes 为空（无覆盖请删除该段）`；
  - active 非对象/数组 → `[sellPointType] 实验 config.sellPointTypes.active 须为对象 {类型 id: 布尔}`；空对象且无 policy → `...active 为空（无覆盖请删除该段）`；空对象 + policy → null；
  - 未知类型 → `[sellPointType] 实验 config.sellPointTypes.active 未知类型 "${id}"（可用：${SELL_POINT_TYPES ids join('/')}）`；
  - 非布尔 → `[sellPointType] 实验 config.sellPointTypes.active.${id} 须为布尔，实际 ${JSON.stringify(v)}`；
  - `normal === false` → `[sellPointType] normal 兜底类型不可停用——未命中任何类型的卖出信号恒走 normal，停用只会丢分类留痕（要停的是各类型时 normal 恒保留）`。
- `resolveSellPointTypePolicyOverride(policy)`：null/undefined → null；非对象/数组 → `[sellPointType] 实验 config.sellPointTypes.policy 须为对象 {类型 id 或 *: {维度: 值}}`；空对象 → `...policy 为空（无覆盖请删除该键）`；未知类型/通配 → `[sellPointType] 实验 config.sellPointTypes.policy 未知类型或通配 "${id}"（可用：*/${known.join('/')}）`；每个 dims 经 `validatePolicyDims(dims, path)` 归一（维度/值域按 SPT 注册表，含 `'skip'` 门维度、对象维度 `stallQuietHold/activityHold` 等；脏值报 `...mode 非法值` / `...未知维度` 等）；空 clean → `...policy.${id} 为空对象（无覆盖请删除该键）`；合并语义 `effectiveSellPointTypePolicy(type, policyById)`：`{...type.policy, ...ov['*'], ...ov[type.id]}`（`*` 先、类型专属后覆盖；对象维度整体覆盖不逐键合并，缺键取 defaults）。

#### 4.4.5 克隆（`scripts/clone-experiment.cjs`）纯函数契约（引擎侧消费）

- `applyPackReference(cfg, packId, changes)`：
  - 旧形状（`strategiesConfig.buyStrategies|sellStrategies` 为数组）无 `packId` → throw（消息含 `--pack`）；有 `packId` → 写 `cfg.strategyId`，剥 `strategiesConfig.buyStrategies/sellStrategies/libraryRefs`（保留 `stats/eventRecording/permanentBlockCondition`），留痕含 `旧腿形状转换` 与 `剥旧内嵌腿 N 条`，返回 `{strategyId, isLegacy:true}`；
  - 新形状缺 `packId` → 沿用原 `strategyId`，**剥除陈旧 `cfg.strategyResolved`**，`isLegacy:false`；显式 `packId` → 写 `strategyId`，留痕 `换包`。
- `applyPointTypes(cfg, pointTypesArg, changes)`：`'default'` → 剥 `cfg.pointTypes`（日志）；`'id,...'` → 必须含 `normal`（否则 throw `必须包含 normal`）、未知类型 throw `未知类型 nope`、空串 throw `须为 default`；写全注册表布尔表到 `config.pointTypes.active`（保留同段 `cardQuota`？见测试行为），return active；克隆链还会在引用包未启用 `modules.pointType` 时 fail-fast（`未启用 modules.pointType——点位类型激活覆盖无消费点`）。
- `applySellPointTypes` / `applySellPointTypePolicy`：写 `config.sellPointTypes.active` / `policy`（只动对应键；`default` 只剥 active 保留 policy；继承基底 policy 不被显式激活清单覆盖丢——N15 事故反证）；产物必须过引擎同口径 `resolveSellPointTypeOverride` / `resolveSellPointTypePolicyOverride` 校验；`--sell-policy` 参数 JSON 非法/空对象/未知类型/维度非法/某类型空对象均 throw（消息见 §4.4.4 对应中文）。

#### 4.4.6 引擎组装层透传白名单（live vs backtest；必须对拍）

两者都把 `strategiesConfig.buyStrategies/sellStrategies` 转为 `strategyArray` 后调用 `loadStrategies`；**字段白名单硬编码**（漏透传=静默失效事故多发区，单测源码锁）。

| 腿字段 | live（FourMemeWss）buy | live sell | backtest buy | backtest sell | 备注 |
|---|---|---|---|---|---|
| `id`（位置） | `buy_${idx}_${priority||0}` | `sell_${idx}_${priority||0}` | 同左（`${kind}_${idx}_${priority||0}`） | 同 | 包内 id 被覆盖 |
| `name` | `买入策略 P${p}${·首买/·再买}`（忽略包 name） | `卖出策略 P${p}`（忽略包 name） | `s.name \|\| 模板` | `s.name \|\| 模板` | 显示契约差异（§6 Q21） |
| `description` | `s.description \|\| ''` | 同 | 同 | 同 | |
| `action` | `'buy'` | `'sell'` | kind | kind | |
| `condition` | 透传 | 透传 | 透传 | 透传 | |
| `priority` | `s.priority \|\| 0` | 同 | 同 | 同 | |
| `maxExecutions` | `s.maxExecutions \|\| null` | 同 | 同 | 同 | |
| `buyPhase` | 透传 `\|\| null` | — | 同 | — | |
| `preBuyCheckCondition` | 透传 `\|\| null` | — | 同 | — | |
| `repeatBuyCheckCondition` | 透传 `\|\| null` | — | 同 | — | |
| `gmgnCheckCondition` | 透传 `\|\| null` | — | 同 | — | v15 事故锁 |
| `cheatCheckCondition` | 透传 `\|\| null` | — | 同 | — | v69 事故锁；回测本身不消费门 |
| `signalGate` | 透传 `\|\| null` | — | 同 | — | 回测缺省排除 signalGate 腿；`signalGateReal` 受控解禁 |
| `narrativeCallCondition` | 透传 `\|\| null` | — | 同 | — | |
| `narrativePrefetchCondition` | **透传** `\|\| null` | — | **未透传**（缺失） | — | §6 Q3 |
| `narrativeTriggerCondition` | 透传 `\|\| null` | — | 同 | — | |
| `bypassDebounce` | — | `!!s.bypassDebounce` | 透传 `!!s.bypassDebounce`（对买腿也写） | 同 | 买腿映射未带 → undefined → false |
| `sellDebounce` | — | 原样 `s.sellDebounce` | 原样 | 原样 | 归一在 loadStrategies |
| `lockTokenAfterSell` | — | `!!s.lockTokenAfterSell` | 同 | 同 | |
| `cumulativeLossLockPct` | — | `typeof === 'number' ? v : null` | 同 | 同 | |
| `sellPercentage` | — | 原样（FAIL-FAST 靠它识别） | 原样 | 原样 | 勿归一吞掉 |
| `cards` | 原样 | 原样 | 原样 | 原样 | |
| `cooldownSec` | 原样 | 原样 | 原样 | 原样 | |
| `sellKind` / `passGate` | — | `s.sellKind \|\| null` / `s.passGate \|\| null` | 同 | 同 | T297 事故锁 |
| `groups` / `cycle` | 原样（FAIL-FAST 靠它识别） | 原样 | 原样 | 原样 | 勿剥 |
| `enabled` | `true` | `true` | `true` | `true` | |
| `pointType` | **未透传** | — | **未透传** | — | 仅包解析/过滤/前提使用 |
| `stalledScanAfterSec` | **未透传** | **未透传** | **未透传** | **未透传** | §6 Q1 |

- 引擎层 `_stalledScanAfterSec` 取值：遍历 `isStallSellLeg(lg)`（`legConditionTextOf(lg)` 含 `idleSecSinceLastSubstantialTick`）的已装载 strategy，找首个 `typeof lg.stalledScanAfterSec === 'number' && >0`，否则 `DEFAULT_STALLED_SCAN_AFTER_SEC = 45`（受 Q1 影响实际恒为 null → 45）。
- 引擎层 `_cumLossLockPct`：`getAllStrategies().filter(s => s.action==='sell' && s.cumulativeLossLockPct != null).map(...)`，非空取 `Math.max(...)`，否则 null（`Math.max` 含 NaN → NaN；见 §6 Q8）。
- 引擎层 sell 驱动/扫描/预扫：`this._stalledSellLegScanEnabled = _stallLegs.length > 0`（按签名判定，非按字段）。
- 回测另用 `_buyTriggerKeys = union(collectFactorKeys(s.condition) for buy strategies)`；`_sgExcludedIds = signalGate 腿 id 集`（`_signalGateReal` false 时）；`_excludedIds` 等传入 `evaluate` 第 6 参 `{excludeStrategyIds}`。

---

## 5. Fixture 设计

### 5.1 现行主包 fixtures（`PACK_DEFINITION` @ baseline `093732b3`；v185 形状：22 buy / 40 sell）

来源：`scripts/deploy-trading-strategy.cjs` → `PACK_DEFINITION`（与 `docs/rust-migration/pointtype-arm-matrix.json` 同基线；**不连 DB**）。当前实见：
- 顶层键：`['buyLegs','sellLegs','modules']`；`modules = {factorCheck:'v1', cheatCheck:'v2', actFrontGate:'v2', buyPointCheck:'v2', pointType:'v1'}`。
- `buyLegs` 22 条（全部带 `pointType` 绑定、`cards:4`、`signalGate` 含 `maxTriggers/recheckCondition/fpRetry/bpPassLevels/triggerCooldownSec`、多数 `buyPhase:'first'`）：

| 包内序 i | priority | pointType | buyPhase | maxExecutions | 默认 PT333 激活? |
|---|---|---|---|---|---|
| 0 | 20 | market_maker_rhythm_pit | first | — | 组装 |
| 1 | 22 | downtrend_recovery_reentry | repeat | 1 | 停用 |
| 2 | 23 | stall_recovery_reentry | repeat | 1 | 停用 |
| 3 | 26 | market_maker_regular_pit | first | — | 组装 |
| 4 | 27 | high_hold_retail | first | — | 停用 |
| 5 | 29 | mm_early_confirm | first | — | 组装 |
| 6 | 31 | market_maker_late_pit | first | — | 组装 |
| 7 | 32 | late_pit_shakeout_reclaim | first | — | 停用 |
| 8 | 21 | market_maker_low_pit | first | — | 停用 |
| 9 | 24 | mm_early_organic_momentum | first | — | 组装 |
| 10 | 25 | high_momentum_cool_turnover | first | — | 组装 |
| 11 | 33 | early_pullback_hold_refined | first | — | 组装 |
| 12 | 34 | early_pullback_hold_refined | repeat | 1 | 组装 |
| 13 | 28 | mm_early_sellpoint_block | first | — | 停用 |
| 14 | 35 | mm_early_sellpoint_famous | first | — | 停用 |
| 15 | 36 | mm_early_sellpoint_peakcap | first | — | 停用 |
| 16 | 37 | early_sell_absorption_rebound | first | — | 停用 |
| 17 | 38 | mm_early_sellpoint_effective_buy | first | — | 停用 |
| 18 | 39 | mm_early_absorption_rebound | first | — | 停用 |
| 19 | 40 | mm_early_sellpoint | first | — | 组装 |
| 20 | 30 | epr_absorption | first | — | 组装 |
| 21 | 41 | mm_early_organic_absorption | first | — | 停用 |

- 默认注册表（PT333）下 `_buildStrategyConfig` 组装结果：保留 10 条买腿，`disabledLegs = [22,23,27,32,21,28,35,36,37,38,39,41]`（按包内出现序），过滤后位置 id：`buy_0_20, buy_1_26, buy_2_29, buy_3_31, buy_4_24, buy_5_25, buy_6_33, buy_7_34, buy_8_40, buy_9_30`；全量装载后按 priority 稳定排序顺序：`buy_0_20(P20), buy_4_24, buy_5_25, buy_1_26, buy_2_29, buy_9_30, buy_3_31, buy_6_33, buy_7_34, buy_8_40`（同 priority 无冲突；full pack 中与 40 条卖腿一起按 priority 混合排序，卖腿顺序按 F24b）。
- `sellLegs` 40 条（与 `_test_sell_debounce_leg_config` F4/F5/F6/F18/F19b/F24b 锁一致）：
  - 位置 id 数组（包顺序）：`sell_0_0, sell_1_1, sell_2_1, sell_3_1, sell_4_1, sell_5_1, sell_6_1, sell_7_1, sell_8_1, sell_9_1, sell_10_1, sell_11_1, sell_12_2, sell_13_3, sell_14_5, sell_15_7, sell_16_1, sell_17_1, sell_18_1, sell_19_1, sell_20_1, sell_21_2, sell_22_2, sell_23_2, sell_24_2, sell_25_1, sell_26_1, sell_27_2, sell_28_1, sell_29_0, sell_30_0, sell_31_0, sell_32_0, sell_33_0, sell_34_0, sell_35_0, sell_36_1, sell_37_1, sell_38_0, sell_39_2`
  - priority 数组：`[0,1,1,1,1,1,1,1,1,1,1,1,2,3,5,7,1,1,1,1,1,2,2,2,2,1,1,2,1,0,0,0,0,0,0,0,1,1,0,2]`
  - 包内 id / priority / 去抖 / 分类 摘要（逐腿 fixture）：
    - `stallStop` P0 cards 'all' cooldown 10 bypass stalledScanAfterSec 45；`mmShapeBreak` P1 bypass；`bundlePumpExit` P2 bypass cooldown10；`mmBreakdownExit` P1 bypass cooldown10；`premiseFailExit` P0 bypass；`dipBounceExit` P0 bypass；`mmStrongShapeLostExit` P1 bypass cooldown10；`mmInnerTradesExit` P1 bypass cooldown10；`entrySmallSellBundleExit` P0 bypass cooldown10；`highProfitNoBackingExit` P2 bypass cooldown10
    - A 十腿（`downtrendStopAMm/Ultra/High/Mid/Low`、`downtrendStopBMm/.../Low`）P1 cards 'all' cooldown 3 bypass false sellDebounce `{debounceMs:2500,minTicks:3,maxWaitMs:60000,byType:{low_cap:{1000,1,60000},mid_cap:{8000,5,60000}}}`
    - F 五腿（`downtrendStopFMm/.../Low`）P1 cards 'all' cooldown 3 bypass false sellDebounce `{1000,1,60000}`
    - 地板两腿（`downtrendStopAFloor/BFloor`）P1 cards 'all' cooldown 3 bypass false sellDebounce `{8000,5,60000}`
    - `hardStopLoss` P2 cards 'all' cooldown null sellDebounce `{3500,8,120000}`
    - `graduationTakeProfit1` P3 cards 2 maxExecutions 1 sellDebounce `{3500,5,120000}`
    - `spikeUpTrim` P5 cards 1 cooldown 60 sellDebounce `{1500,3,60000}`；`profitTakeProfit100` P7 cards 1 maxExecutions 2 cooldown 60 sellDebounce `{1500,3,60000}`
    - `profitLockExitMega/Ultra/High/Mid/Low` P0 cards 'all' sellDebounce `{1500,3,60000}`
    - `weakZhuangTime60/180/300`、`weakZhuangProfit50` P2 cooldown 3600 cards 'all' sellDebounce `{1500,3,60000}` sellKind `'detection'` passGate `'weak_zhuang'`
  - 排序后的 40 腿顺序 = F24b 列表（§4.1）；cooldownSec 数组见 §4.1；`normalizeSellLegDebounce`/`validatePack(PACK)` 全过。
- 主包 62 条 `condition` 的 parse/validate(490 键)/collect/extract 期望见 T1 spec §3.3（本 spec fixture 引用之）。
- 默认主包触发自检夹具：`_resolveStrategyPack` + `_buildStrategyConfig`（mock pack row = PACK_DEFINITION，modules/pointType 同基线）：`disabledLegs`、active/inactive 列表、`strategyResolved` 形状（除 `resolvedAt` 注入固定时钟）。

### 5.2 合成非法配置用例（每类错误：最小输入 / 期望消息 / 行为）

约定：`legBase = {id:'L', name:'leg', action:'buy', priority:1, condition:'x > 1'}`；`sellBase = {id:'S', name:'sell', action:'sell', priority:1, condition:'x > 1', cards:1, bypassDebounce:true}`；FA 集为 `Set(['x','y','buyVolumeBnb','holderTrendGrowthRatio','platform','preCheatResult','priceBackToAlmostLaunch','cheatGrade'])`，PreBuy 集 `Set(['narrativeRating','platform','earlyTradesRouterPct'])`，GMGN 集 `Set(['gmgnRiskCovered','gmgnBundlerWalletRatio'])`（fixture 用真实基线键集也可；下表为最小化说明）。

**A. 必填 / 形状（loadStrategies）**

| id | 输入（在 legBase 上覆盖） | 期望（throw message 精确/子串） |
|---|---|---|
| SE-LOAD-001 | 缺 `id`（`undefined`） | `策略[0]缺少id`（精确） |
| SE-LOAD-002 | `id:''` / `id:0` | `策略[0]缺少id`（JS 假值） |
| SE-LOAD-003 | 缺 `name` / `name:''` | `策略[0]缺少name` |
| SE-LOAD-004 | 缺 `action` | `策略[0]缺少action` |
| SE-LOAD-005 | `condition:''` / `condition:null` | `策略[0]缺少condition`（先于 parse） |
| SE-LOAD-006 | `priority` 缺（`undefined`） | `策略[0]缺少priority` |
| SE-LOAD-007 | `action:'hold'` | `策略[L]的action必须是 'buy' 或 'sell'` |
| SE-LOAD-008 | 第二腿才错（第 0 腿合法） | 报 `策略[1]...`；`_strategies` 残留第 0 腿 |
| SE-LOAD-009 | `condition:'x >= '`（语法错） | 抛 T1 解析错误消息（`期望右操作数`），无 `策略[..]` 前缀 |
| SE-LOAD-010 | `priority:null` | **通过**，输出 priority=null（排序按 0） |
| SE-LOAD-011 | `priority:'5'` | **通过**，输出 priority='5'（排序按 5） |
| SE-LOAD-012 | `enabled:0` / `enabled:null` / `enabled:''` | 通过，输出 enabled=true；仅 `enabled:false` → false |

**B. 退役字段**

| id | 输入 | 期望 |
|---|---|---|
| SE-LOAD-020 | `groups:'cycle==3'` | `策略[L] 携带已删除机制的配置字段 groups（...）` |
| SE-LOAD-021 | `groups:'   '` / `groups:null` | 通过 |
| SE-LOAD-022 | `groups:0` | 拒（`String(0)='0'` 非空） |
| SE-LOAD-023 | `cycle:3` / `cycle:''` / `cycle:false` | 拒（`!= null`） |
| SE-LOAD-024 | 卖腿 `sellPercentage:0.5` / `sellPercentage:0` | `策略[S] 携带已删除机制的配置字段 sellPercentage（...）` |
| SE-LOAD-025 | 买腿 `sellPercentage:0.5` | 通过且输出无 `sellPercentage` 键 |
| SE-LOAD-026 | `groups:'g'` + `cycle:1` + 卖腿 `sellPercentage:0.1` | 消息字段列表 `groups/cycle/sellPercentage`（名称序） |
| SE-LOAD-027 | 买腿 `factorSellFilter:false` / 卖腿 `factorSellFilter:'x'` | `策略[id] 携带已退役字段 factorSellFilter（T157b ...），拒绝启动` |
| SE-LOAD-028 | `factorSellFilter:null` / `undefined` | 通过 |

**C. 条件字段 / 未知因子**

| id | 输入（带对应键集） | 期望 |
|---|---|---|
| SE-UNK-001 | `condition:'holderTrendGrowth >= 55'`（FA 集） | `策略[L] condition 引用未知因子: 未知因子: holderTrendGrowth——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动` |
| SE-UNK-002 | 事故形状 `condition:'buyVolumeBnb >= 1 AND (holderTrendGrowth >= 55 OR holderTrendGrowth IS NULL)'` | 同上有两条 `未知因子: holderTrendGrowth`（join `, `） |
| SE-UNK-003 | `preBuyCheckCondition:'narrativeRatings == 2'`（PreBuy 集） | `策略[L] preBuyCheckCondition 引用未知因子: ...——因子名写错会让子句静默失效，拒绝启动` |
| SE-UNK-004 | `repeatBuyCheckCondition:'fooBar > 1'` | 同上字段名 repeat |
| SE-UNK-005 | `narrativeCallCondition:'tokenAgeSecs < 90'`（FA 集） | 字段 narrativeCallCondition |
| SE-UNK-006 | `narrativePrefetchCondition:'nope > 1'` | 字段 narrativePrefetchCondition |
| SE-UNK-007 | `narrativeTriggerCondition:'notAFactor >= 1'` | 字段 narrativeTriggerCondition（`_test_narrative_trigger_condition` H3） |
| SE-UNK-008 | `cheatCheckCondition:'zzFakeCheatKey >= 1'` | 字段 cheatCheckCondition |
| SE-UNK-009 | `gmgnCheckCondition:'bundlerRatio <= 75'`（GMGN 集） | `策略[L] gmgnCheckCondition 引用未知因子: ...` |
| SE-UNK-010 | `signalGate:{recheckCondition:'preCheatReslt == 1'}`（FA 集） | `策略[L] signalGate.recheckCondition 引用未知因子: ...——因子名写错会让重判条件静默恒假（永不重检），拒绝启动` |
| SE-UNK-011 | 只传 FA 集（PreBuy/GMGN 为 null），`preBuyCheckCondition:'narrativeRating == 2'` | **通过**（跳过校验） |
| SE-UNK-012 | 不传 FA 集（null），`condition:'totallyUnknown > 1'` | 通过（constructor 兼容路径） |
| SE-UNK-013 | 传空 Set 作 FA 集，`condition:'x > 1'` | 拒 `未知因子: x`（空 Set truthy → 全校验） |
| SE-UNK-014 | PreBuy 字段使用 FA 专有 `tokenAgeSec < 90` | 拒（PreBuy 集无该键；分集防误报） |
| SE-UNK-015 | `condition:'platform != \'flap\''`（FA 含 platform） | 通过（字符串字面量右操作数不校验） |
| SE-UNK-016 | `condition:'(holderTrendGrowth >= 55 OR holderTrendGrowth IS NULL)'` | 两条错误（IS NULL operand 校验，hg55 事故） |
| SE-UNK-017 | `condition:'x > 1 AND y > 1'` + `narrativeTriggerCondition:'x > 1'` + `narrativeCallCondition:'y > 1'` | 先通过字段校验 → 步骤 12 抛 C84 互斥 |
| SE-UNK-018 | 同上但 `narrativeTriggerCondition:'zz > 1'` | 先抛 `narrativeTriggerCondition 引用未知因子`（步骤 11 先于互斥） |
| SE-UNK-019 | 卖腿 `signalGate:{recheckCondition:'preCheatReslt == 1'}` | 步骤 11 先抛 recheckCondition 未知因子（先于"非买腿携带 signalGate"） |
| SE-UNK-020 | 卖腿 `gmgnCheckCondition:'zzFakeGmgnKey >= 1'`（GMGN 集） | 步骤 13 抛 gmgn 未知因子（先于卖腿非买腿类路径检查——loadStrategies 不禁止卖腿携带 gmgn） |

**D. 字段互斥 / 仅侧 / 值域**

| id | 输入 | 期望 |
|---|---|---|
| SE-RULE-001 | `narrativeTriggerCondition:'x > 1'` + `narrativeCallCondition:'y > 1'` | `策略[L] 同时携带 narrativeTriggerCondition 与 narrativeCallCondition（C84 互斥）：...` |
| SE-RULE-002 | `buyPhase:'always'` | `策略[L] buyPhase 非法值 "always"（T100）：仅支持 'first' \| 'repeat'，拒绝启动` |
| SE-RULE-003 | 卖腿 `buyPhase:'first'` | `策略[S] 非买腿携带 buyPhase（T100 首买/再买路由）：该字段仅买腿可配，拒绝启动` |
| SE-RULE-004 | 卖腿 `cheatCheckCondition:'cheatGrade == 0'` | `策略[S] 非买腿携带 cheatCheckCondition（买信号驱动作弊门条件）：该字段仅买腿可配，拒绝启动` |
| SE-RULE-005 | 买腿 `cheatCheckCondition:5` | **通过**（非字符串不校验未禁；输出 5，§6 Q5） |
| SE-RULE-006 | 卖腿 `cheatCheckCondition:5` | 拒（`String(5||'')` 非空） |
| SE-RULE-007 | 买腿 `signalGate:'x'` | `策略[L] signalGate 必须是对象（键：maxTriggers/cheatRecheck/bpPassLevels），实际 "x"（T117 信号源门链），拒绝启动` |
| SE-RULE-008 | `signalGate:{foo:1}` | `... signalGate 未知键 "foo"（仅支持 ...）（T117 信号源门链），拒绝启动` |
| SE-RULE-009 | `signalGate:{maxTriggers:0}` / `{maxTriggers:1.5}` / `{maxTriggers:101}` | `... signalGate.maxTriggers 非法值 ...（须整数 ∈ [1, 100]）...` |
| SE-RULE-010 | `signalGate:{cheatRecheck:'yes'}` | `... signalGate.cheatRecheck 非法值 "yes"（须 bool）...` |
| SE-RULE-011 | `signalGate:{recheckCondition:5}` / `{recheckCondition:'  '}` / `{recheckCondition:'x'.repeat(501)}` | `... signalGate.recheckCondition 非法值 ...（须非空字符串因子表达式）...` / `... 超长（501 > 500 字符）...`；注意 `recheckCondition:''` 也报非法值 |
| SE-RULE-012 | `signalGate:{bpPassLevels:[]}` / `{bpPassLevels:['excellent']}` | `... signalGate.bpPassLevels 非法值 ...（须 good/neutral/poor/insufficient 的非空子集）...` |
| SE-RULE-013 | `signalGate:{bpPassLevels:'good'}` | **通过** → normalize 为 `['good']`（标量自动包数组） |
| SE-RULE-014 | `signalGate:{triggerCooldownSec:0}` / `{triggerCooldownSec:-1}` / `{triggerCooldownSec:3601}` | `... signalGate.triggerCooldownSec 非法值 ...（须 (0, 3600] 数值，单位秒）...`；`{}` 缺省 3；`0.5` / `'15'` 合法 |
| SE-RULE-015 | `signalGate:{fpRetry:-1}` / `{fpRetry:11}` / `{fpRetry:1.5}` | `... signalGate.fpRetry 非法值 ...（须整数 ∈ [0, 10]）...`；`'2'`→2；缺省 0 |
| SE-RULE-016 | 卖腿 `signalGate:{}` | `策略[S] 非买腿携带 signalGate（T117 信号源门链）：该字段仅买腿可配，拒绝启动` |
| SE-RULE-017 | 买腿 `signalGate:{}` + 任一旧门字段（七字段逐个） | `策略[L] signalGate 与 <names> 互斥（T117）：...` |
| SE-RULE-018 | `signalGate:{}` + 两个旧字段（e.g. cheatCheckCondition + narrativeCallCondition） | 冲突列表按固定七字段顺序：`narrativeTriggerCondition/...` 中按 `[narrativeTrigger,narrativeCall,narrativePrefetch,preBuy,repeatBuy,gmgn,cheat]` 序 join('/') |
| SE-RULE-019 | 卖腿无去抖字段 | `策略[S] 卖腿未配置去抖（T263：...无引擎级缺省）——二选一：...（T109/T263 卖腿去抖），拒绝启动` |
| SE-RULE-020 | 卖腿 `sellDebounce:{}` / `{minTicks:8}` / `{debounceMs:2000,minTicks:2}` / `{debounceMs:3500,minTicks:null,maxWaitMs:120000}` | 未配置 / `...三键须齐全...缺：debounceMs/maxWaitMs...` / `...缺：maxWaitMs...` / `...缺：minTicks...` |
| SE-RULE-021 | 卖腿 `sellDebounce:{debounceMs:0,minTicks:0,maxWaitMs:0}` | `... sellDebounce.debounceMs=0（确认窗冻结时间须 >0；不冻结=立即卖请改用 bypassDebounce:true）...` |
| SE-RULE-022 | 卖腿 `bypassDebounce:true` + 三键 sellDebounce | `... 卖腿同时携带 bypassDebounce:true 与 sellDebounce（互斥）：...` |
| SE-RULE-023 | 卖腿 `bypassDebounce:true` + `sellDebounce:{}` | **通过**（旁路；sellDebounce=null） |
| SE-RULE-024 | 卖腿 `bypassDebounce:false` / `bypassDebounce:'true'`、无 sellDebounce | 未配置拒（`=== true` 严格判） |
| SE-RULE-025 | 卖腿 `sellDebounce:{debounceMs:3500,minTicks:5,maxWaitMs:120000,foo:1}` | `... sellDebounce 未知键 "foo"...` |
| SE-RULE-026 | 卖腿 `sellDebounce:{minTicks:1.5,debounceMs:3500,maxWaitMs:120000}` / `debounceMs:999999` | `... sellDebounce.minTicks 非法值 ...` / `... sellDebounce.debounceMs 非法值 ...` |
| SE-RULE-027 | 卖腿 `sellDebounce:{...W, byType:{midcap:WM}}` / `byType:'x'` / `byType:{mid_cap:8000}` / 缺键 / `debounceMs:0` / 未知键 / 越界 | `... sellDebounce.byType 未知卖出点位类型 "midcap"（可用：market_maker_loss/mega_cap/ultra_cap/high_cap/mid_cap/low_cap/normal）...` 等 §1.5.3 文案 |
| SE-RULE-028 | 卖腿 `sellDebounce:{byType:{...}}`（无基础三键） | `...三键须齐全...缺：debounceMs/minTicks/maxWaitMs...`（基础窗必填） |
| SE-RULE-029 | 买腿 `sellDebounce:{minTicks:5}` / `'minTicks=5'` | `策略[L] sellDebounce 三键...` / `策略[L] sellDebounce 必须是对象...（T109 卖腿确认去抖段），拒绝启动`（`normalizeSellDebounce` 错先于非卖腿检查） |
| SE-RULE-030 | 买腿 `sellDebounce:{debounceMs:3500,minTicks:5,maxWaitMs:120000}` | `策略[L] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖）：该字段仅卖腿可配，拒绝启动` |
| SE-RULE-031 | 买腿 `sellDebounce:{}` / `null` / 缺 | 通过，sellDebounce=null |
| SE-RULE-032 | 卖腿 `sellKind:'nope'` / `sellKind:' '` / `sellKind:5` | `... sellKind 非法值 "nope"（仅支持 'proactive' \| 'detection'）...` 等 |
| SE-RULE-033 | 卖腿 `sellKind:'detection'`（无 passGate） | `... 检测腿（sellKind='detection'）必须指定 passGate（通过门 id）...` |
| SE-RULE-034 | 卖腿 `sellKind:'detection', passGate:'nope'` | `... passGate 未知通过门 "nope"（可用：weak_zhuang）...` |
| SE-RULE-035 | 卖腿 `sellKind:'proactive', passGate:'weak_zhuang'` | `... 主动腿（sellKind='proactive'）不得携带 passGate（通过门仅检测腿可用）...` |
| SE-RULE-036 | 买腿 `sellKind:'proactive'` / `sellKind:'detection'` / `passGate:'x'` | `... 非卖腿携带 sellKind/passGate（卖出信号二分类）：该字段仅卖腿可配，拒绝启动（T29X 卖出信号二分类），拒绝启动` |
| SE-RULE-037 | 买腿 `sellKind:''` / `passGate:''` | 通过（空串不算携带）→ 输出 `sellKind:'proactive',passGate:null` |
| SE-RULE-038 | 卖腿 `bypassDebounce:true` + `sellDebounce:null` + 任意合法条件 | 通过（soldKind proactive） |

**E. cards / cooldown / stalled / cumLock 归一**（可直接用 §1.3/§1.5.1/§4.2 表；fixture id `SE-NORM-*`）：
- `cards`: `'8'→8, ' ALL '→'all'(sell), 'all'→null(buy), 4→4, 2.5→null, 0→null, -1→null, '0x10'→16, '1e2'→100, '1.0'→1, ''→null, true→null, '  8  '→8`。
- `cooldownSec`: `'600'→600, 30.5→30.5, 0→null, -5→null, '0'→null, ''→null, null→null`（用例来自 `_test_card_position_mechanisms`）。
- `stalledScanAfterSec`: `45→45, '45'→45, 0→null, -1→null, 'x'→null`（直接 loadStrategies 夹具）。
- `cumulativeLossLockPct`: `-30→-30, 'bad-value'→null, NaN→NaN（typeof number）`（fixture 特殊数值编码）。
- `lockTokenAfterSell`: `true→true, false→false, 1→true, 0→false, 'yes'→true`。

### 5.3 evaluate / mayTrigger / evaluateCondition fixtures

| id | 输入 | 期望 |
|---|---|---|
| SE-EVAL-001 | 两条同 priority 策略 A、B（条件皆 true） | 返回 A（输入序稳定） |
| SE-EVAL-002 | A priority 2、B priority 1（皆 true） | 返回 B |
| SE-EVAL-003 | 混合 priority `['abc',1,0,'5']` | 输出顺序按 JS sort 规则（录制 JS 实测；Rust 复刻对拍） |
| SE-EVAL-004 | `actionFilter:'buy'` 仅卖腿 true | `null`；`actionFilter:null`/`''` → 返回卖腿 |
| SE-EVAL-005 | `opts.excludeStrategyIds:Set([id主])`，次腿 true | 返回次腿；空 Set → 主腿 |
| SE-EVAL-006 | disabled 腿（`enabled:false`）条件 true | 不返回 |
| SE-EVAL-007 | `buyPhase:'first'`，`completedPairs:[]` vs `[{}]`；`repeat` 反向；`tokenData:null` | round0：first 可见 repeat 不可见；round1 反向；null 视 round0 |
| SE-EVAL-008 | `maxExecutions:1, count:1` vs `count:0`；`maxExecutions:null` | 前者跳过；后者可；null 不限 |
| SE-EVAL-009 | `cooldownSec:600, lastExecuted:0`，ts=599000/600000 | 599000 跳过；600000 放行（恰线） |
| SE-EVAL-010 | `condition:'x > 1'`，`factorResults:null` | `evaluate` **throw TypeError**（无 catch）；`evaluateCondition` → false |
| SE-EVAL-011 | `evaluateCondition('nope > 1', {})` / `'a >= &&&'` | false（前者无 warn；后者 console.warn 含 `条件表达式评估失败(fail-closed)` + `期望右操作数`） |
| SE-EVAL-012 | `evaluateCondition` 传 AST（`strategy.condition`） | 正常工作（evaluate 支持 AST） |
| SE-MAY-001 | s1 unknown key、s2 确定 false；known={tokenAgeSec} | true；exclude s1 → false |
| SE-MAY-002 | `evaluateTri` 抛异常（构造坏条件/桩） | `mayTrigger` catch → true |
| SE-MAY-003 | `knownKeys:null` vs 空集 vs 子集（T1 Kleene 真值表组合） | 按 T1 §2.3；空集下 `a > 1` → UNKNOWN → mayTrigger true；`1 > 2` 确定 false |
| SE-MAY-004 | 资格过滤（buyPhase/maxExecutions/cooldown/action）与 `evaluate` 逐例同判 | 与 `_isStrategyEligible` 一致 |
| SE-STAT-001 | `getStrategyStatus/getAllStrategiesStatus/getStatusSummary/setStrategyEnabled/getStrategyCount/getAllStrategies` | 形状/返回值与 §3.5 一致；`getStrategy('missing')===null`（JSON null；Rust Option） |

### 5.4 validateLegs / validatePack / pack 解析 fixtures

| id | 输入 | 期望 |
|---|---|---|
| SE-VL-001 | `validateLegs('sell', [{condition:'profitPercent >= 20', cards:1, bypassDebounce:true}])` | `{valid:true, errors:[]}` |
| SE-VL-002 | `validateLegs('hold', ...)` | `errors[0]` 含 `side` |
| SE-VL-003 | `validateLegs('buy', [])` / `null` | 非空数组错误 |
| SE-VL-004 | `validateLegs('buy', [null])` | `errors[0]==='腿[0]必须是对象'` |
| SE-VL-005 | 两腿各一错 | errors.length=2（错误全收集） |
| SE-VL-006 | 卖腿缺 cards | `卖腿必须配置 cards`；`cards:1.5/0` 同拒；`'all'`、整数≥1 过 |
| SE-VL-007 | 卖腿携带 `sellPercentage:0.5` | 含 `sellPercentage` |
| SE-VL-008 | 卖腿 `pointType:'steady_trend_climb'` | 含 `仅买腿`；买腿 `normal`/`nope`/16 → `pointType 绑定非法`；买腿 `high_hold_retail`（inactive）→ 通过 |
| SE-VL-009 | `validatePack` 合法主包 | `{valid:true, errors:[]}` |
| SE-VL-010 | 顶层未知键 `side` | 含 `未知顶层键` |
| SE-VL-011 | buyLegs 缺省/空；sellLegs 缺省 | `buyLegs 必须是非空数组` / `sellLegs 必须是非空数组` |
| SE-VL-012 | `stallClose` 对象/字符串 | 含 `stallClose` 与 `T233`；`gatePolicy` 同 |
| SE-VL-013 | `burstCooldown:{check1Sec:15,check2Sec:15}` / `check1MinAbsorbBnb:999` / `'x'` | `必须大于` / 越界 / 形状非法 |
| SE-VL-014 | `modules:{factorCheck:'v9'}` / `{nope:'v1'}` / `modules:[]` | 未知版本键 / 未知模块名（含双错误见 §6 Q19） / `modules 段形状非法` |
| SE-VL-015 | 买腿 `pointType` + 无 `modules.pointType`（或 modules 仅 cheatCheck） | `买腿携带 pointType 绑定但 modules.pointType 未启用...` |
| SE-PK-001 | `_resolveStrategyPack` 旧内嵌腿无 strategyId | throw 含 `--pack` |
| SE-PK-002 | 无 strategyId 无腿 | 正常 return，不设 `_strategyDefinition`；`_buildStrategyConfig` throw 含 `strategyId` |
| SE-PK-003 | 库缺行 | `[T202] 策略包解析失败...` |
| SE-PK-004 | definition 缺 sellLegs | `[T202] 策略包 坏包 definition 非法...` |
| SE-PK-005 | modules 未知键 | `未知版本键` |
| SE-PK-006 | T263 旧口径包（40 中 2 坏） | `[T263] ... 有 2/40 条...`（逐腿点名，含 id 与错误；合规腿不列） |
| SE-PK-007 | T29X 坏卖腿 | `[T29X] ...` |
| SE-PK-008 | pointType 激活表 E1~E7 场景（仅 normal / 部分 / 全停用清空 / 绑定未知 / 绑定无模块 / 覆盖脏 / 早退归零） | 见 §2.5.3 与 `_test_strategy_pack` E 段 |
| SE-PK-009 | `_buildStrategyConfig` 包无 pointType | `buyStrategies === def.buyLegs`（引用相等）；有 pointType → 过滤新数组且缓存不改 |
| SE-PK-010 | `strategyResolved` 写回成功/失败 | 成功更新内存 config；失败 warn 不 throw、内存不更新 |
| SE-PK-011 | 主包 `strategyResolved`（固定时钟） | `legs` 快照原样；`modules` 具体版本 `{factorCheck:'FP183', cheatCheck:'CF1', actFrontGate:'AF3', buyPointCheck:'BPF3', pointType:'PT333'}`；`pointTypes` 审计（source registry / inactive 18 项按注册表序 / disabledLegs 12 项 / active 11 项）；`sellPointTypes` 审计（version SPT8 / source registry / active 7 项 / inactive [] / policyOverride null） |

### 5.5 Fixture schema 与目录

建议目录：`rust/fixtures/strategy/legs/`：

- `main-pack-v185.json`：`PACK_DEFINITION` 原样（或由基线脚本导出）+ `_resolveStrategyPack`/`_buildStrategyConfig`/`loadStrategies`（含 FA 490 / PreBuy 82 / GMGN 28 键集）期望：`disabledLegs`、loaded strategies 全量序列化（AST 用 T1 约定的 AST JSON 形态；浮点/特殊值编码沿用 T1 §3.2：`{"$jsNumber":"NaN"}`、`{"$jsUndefined":true}`、错误 `{"throw":{"message":"..."}}`）。
- `synthetic-invalid.json`：§5.2 表全部用例（id/input/expect；`expect` 支持 `{"throw":{"message":"..."}}` 或 `{"throw":{"messageContains":"..."}}`；建议对中文固定消息做**全文精确**对拍）。
- `normalization.json`：`SE-NORM-*`（cards/cooldown/stalled/cumLock/sellDebounce/byType/signalGate/sellKind）。
- `evaluate.json`：`SE-EVAL-*`/`SE-MAY-*`/`SE-STAT-*`。
- `validate-legs-pack.json`：`SE-VL-*`/`SE-PK-*`。
- `factor-key-sets.json`：三个键集基线快照（FA 490 / PreBuy 82 / GMGN 28），以及每个键在对应字段的 accept + 至少一条跨集 reject fixture（自动由基线 JS 录制）。
- `legacy-embedded.json`：旧内嵌腿形状（无 strategyId → throw；有 strategyId → 忽略）与 `strategiesConfig` 保留键。

录制方式：一切期望由 JS oracle 在 baseline `093732b3` 零 DB 运行产出（可写临时录制脚本放 scratch，不入库）；**不得手写推测期望**；主包/键集/注册表若在 baseline 后变动，fixture 必须按新 baseline 重录并在本文件与台账登记。

### 5.6 Rust 模块结构建议（`rust/crates/richer-strategy/`）

```
src/lib.rs                 pub use 统一出口（StrategyEngine, StrategyLegConfig, Strategy, normalize_*, error）
src/error.rs               StrategyError / LegValidateError（Display 与 JS message 逐字一致；可携带 code + message）
src/leg.rs                 原始输入类型（serde_json::Value 驱动 + 严格分派）与输出 Strategy / SignalGate / SellDebounce / SellKind
src/normalize.rs           normalize_cards / normalize_sell_debounce / _by_type / _leg_debounce / normalize_sell_kind / normalize_signal_gate
src/validate.rs            FactorKeySets { fa: HashSet<String>, pre_buy: Option<HashSet<String>>, gmgn: Option<HashSet<String>> }
                           load 单腿校验（按 §2.1 顺序）；validate_legs（收集 errors）；validate_pack；validate_burst_cooldown_section
src/engine.rs              StrategyEngine { strategies: Vec<Strategy>, evaluator: ConditionEvaluator }
                           load_strategies / evaluate / eligibility / may_trigger / evaluate_condition / getters
src/pack.rs                （可选，纯数据）module 键常量/校验、pointType 绑定数据契约、strategyResolved 结构、组装层位置 id 生成（从过滤后列表）
```

实现要点：
- **输入形态**：JS 输入是动态对象（多余键忽略、假值/NaN/字符串数字/尺寸混型、缺失≠null）。建议 `StrategyLegConfig` 用 `serde_json::Map<String, Value>`（或自定义 `JsValue` 分派层）保留原始类型，按 JS 精确语义归一，**不要**直接 serde 反序列化到强类型 bool/int（会拒绝 JS 接受的 `'8'`/`' ALL '`/`true→1` 等，或把缺失与 null 合并）。输出 `Strategy` 用结构化类型 + `Serialize`，确保 28 键恒在场/null。
- **`priority`**：保留原始 `serde_json::Value`（或 `PriorityValue` 枚举），排序用 T1 风格的 `js_to_number` + NaN→0 语义，稳定排序（`Vec::sort_by` 稳定）。
- **AST/条件**：复用 T1 `ConditionEvaluator`（`parse_condition`, `validate_condition`, `evaluate`, `evaluate_tri`, `collect_factor_keys`）；`Strategy.condition: Arc<Ast>`，`condition_text: String`。`_evaluator` 缓存随引擎持有（或 `Arc<RwLock<...>>` 如需共享）。
- **时钟注入**：`evaluate`/`may_trigger` 的 `now_ms: i64` 必传（不内置 `SystemTime::now()`）；`evaluate_condition` 不读时钟。
- **键集注入**：`FactorKeySets` 由调用方传入（M1 阶段由 `richer-fa` 提供 FA 490、本 crate `constants.rs` 提供 PreBuy 82 / GMGN 28 冻结常量；或全部由 `richer-analysis` 提供——见 §6 Q11）。`validate_legs`/`validate_pack` 接受相同键集参数（对应 JS 函数内部自行取集；Rust 显式注入便于零依赖单测，调用层用同一默认 provider 保持同口径）。
- **registry 依赖注入**：`sellDebounce.byType` 合法 id 列表、`pointType` 非 normal id 列表、`SELL_PASS_GATE_IDS` 建议作为参数/常量传入（默认取基线 SPT8/PT333 常量并暴露 `with_registry_ids`），避免 `richer-strategy` 反向依赖 `richer-analysis` 造成循环依赖。
- **不复制** `sell-debounce.js` 运行时逻辑（T3 已落 `richer-core`）；本 crate 只产出 `Strategies` 供其消费；`max_sell_debounce_ms`/`summarize_sell_leg_debounce` 在 `richer-core`。
- **日志**：可选 `LogSink` trait（默认 no-op）；不进入比较输出。

### 5.7 验收清单

**Rust 单测建议名**（fixture 驱动或纯单测）：

| 单测 | 覆盖 |
|---|---|
| `normalize_cards_truth_table` / `normalize_sell_debounce_truth_table` / `normalize_sell_leg_debounce_truth_table` / `normalize_sell_kind_truth_table` / `normalize_signal_gate_truth_table` | §1.5 全矩阵（A1~A23、D1~D2c、triggerCooldownSec、fpRetry） |
| `load_strategies_required_field_fail_fast` | §2.1 步骤 1-6、错误优先级 |
| `load_strategies_legacy_field_reject` | groups/cycle/sellPercentage/factorSellFilter（含不对称） |
| `load_strategies_unknown_factor_tri_set` | FA/PreBuy/GMGN 分集 + null/空集/不传 + IS NULL + recheckCondition + 字段顺序 |
| `load_strategies_mutual_exclusion_and_side_rules` | C84 / buyPhase / cheat / signalGate 七字段 / sellKind / debounce 拒启 |
| `load_strategies_output_shape_and_defaults` | §1.3 28 键恒在场、键序、null/缺省/买腿旁路非法忽略等 |
| `load_strategies_stable_priority_sort` | §4.1（含混合类型 + 主包 F24b） |
| `evaluate_eligibility_and_selection` / `may_trigger_tri_and_fail_open` / `evaluate_condition_fail_closed` | §3.2~3.4 |
| `validate_legs_collects_all_errors` / `validate_pack_rules` / `burst_cooldown_validation` | §2.5.1/2.5.2 |
| `resolve_pack_and_build_strategy_config` | §2.5.3（mock DB row / 注入 PackRow） |
| `module_registry_assert_and_resolve` | §4.4.2（若在 richer-strategy 侧留接口） |
| `point_type_override_and_bindings` | §4.4.4（若放本 crate；否则 richer-analysis 测试 + 接口对拍） |
| `main_pack_v185_parity` / `synthetic_invalid_parity` / `normalization_parity` / `evaluate_parity` | 全部 fixture 对拍（严格比较器 `scripts/rust-parity/compare.cjs` 等价逻辑） |

**对拍 / 临时开启要求**：
- **全部 29 个 pointType**（PT333；11 active + **18 inactive 全部**）：`validateLegs('buy',[leg.pointType=id])` 对每个非 normal id 均须合法（无论 active）、未知/normal 拒；`_resolveStrategyPack` 绑定校验对全部 29 个 id 建表测试；inactive 类型通过 `--point-types default` / 显式列表临时开启（引擎测试配置，不放注册表默认）；`assertPointTypesValid` 全 29 类型 condition 来自 `pointtype-arm-matrix.json`（FA 490 键校验 0 错）。
- **全部 7 个 sellPointType**（SPT8：`market_maker_loss, mega_cap, ultra_cap, high_cap, mid_cap, low_cap, normal`）：`sellDebounce.byType` 对每个 id 合法；未知 id 报错列出全部 7 id；临时开启对拍用 `clone --sell-point-types`。
- **门臂 119 个**：本模块**不**做臂表达式解析/校验（臂码出现在 pointType policy 的 `factorCheckArmActivate/Exempt`，其校验是 `assertPointTypesValid` 的字符串数组形状检查，不校验码是否存在于 119 集——「未知码=无害空操作」）；119 臂语义归 `richer-analysis`。验收本模块只需保证 `validatePack`/`_resolveStrategyPack` 不丢弃/不误解 policy 字符串（若 fixture 带完整 pointType registry 可透传）。
- **因子键**：FA 490 每键在 `condition` 都被接受（逐键 fixture）；PreBuy 82 每键在 `preBuyCheckCondition`/`repeatBuyCheckCondition` 接受、跨集拒绝；GMGN 28 每键在 `gmgnCheckCondition` 接受；FA 专有键在 PreBuy 字段拒、PreBuy 专有键在主 condition 拒（若不在 FA）——逐键表由基线 JS 录制。
- **主包 v185**：`PACK_DEFINITION` 22/40 腿全量装入（mock 包解析 + `loadStrategies`）与期望 loaded strategies 逐位对拍；`validatePack(PACK_DEFINITION)` valid；`_buildStrategyConfig` 默认 PT333 产出 10 买腿 + 40 卖腿；所有 40 卖腿经 `normalizeSellLegDebounce` 无 error（与 T3 `resolveSellLegDebounce` 消费联测）。
- 现有 JS 单测可作行为对照：§0.3 列表；建议 QA 在 JS 侧把每条 fixture 以 oracle 运行并落期望。

---

## 6. OPEN-QUESTIONS（不自行改语义，交 Lead / 用户裁定）

> 迁移默认立场：**先逐位复刻 JS 行为**（含下列遗留/不一致），任何修正必须由用户裁定并登记 `divergence.json` 与台账。

1. **Q1 `stalledScanAfterSec` 引擎透传缺口**：`loadStrategies` 支持并归一 `stalledScanAfterSec`，但 live/backtest 组装白名单均未透传该字段 → 经引擎装载的 strategy 恒 `stalledScanAfterSec:null`；引擎 `_stalledScanAfterSec` 恒回落 45s（主包腿恰好也写 45，因此不可见）。是否在 Rust 组装契约中补透传（行为变更，需用户裁定）还是保持缺失（默认）？
2. **Q2 `pointType` 不进入 Strategy 对象**：`loadStrategies` 不校验/不存储 `pointType`；引擎映射亦不透传。绑定只用于包解析过滤与前提机制。Rust `Strategy` 是否保持无 `pointType` 字段（默认），还是保留原始值供展示/调试？注意对拍输出形状。
3. **Q3 回测缺 `narrativePrefetchCondition` 透传**：live 透传、backtest 未透传 → 回测不能对 `narrativePrefetchCondition` 做未知因子校验，且 strategy 字段恒 null。保持差异（默认）还是统一（行为变更）？
4. **Q4 `groups`/`cycle` 两层口径不一致**：`validateLegs` 放行 `groups/cycle`（注释说不校验，重存自然剥离），但 `loadStrategies` 拒启；`validatePack` 不拦 `groups/cycle`。库可存入一个引擎必拒的包。保持（默认）还是入库层也拦？
5. **Q5 条件字段的非字符串 truthy 值**：`narrativeCallCondition:5`、`cheatCheckCondition:5`（买腿）等在 `loadStrategies`/`validateLegs` 中因 `typeof !== 'string'` 跳过 FA 未知因子校验，并被原样存入 strategy；互斥/仅侧判定用 `String(v||'')` 会把数字当非空。是否收紧为类型错误（行为变更，默认保持）？
6. **Q6 `normalizeSellDebounce` 的 JS Number 强转宽口**：`true→1`、`[]→0`、`[5]→5`、`'0x10'→16`、`' 3500 '` 等可进入三键（`debounceMs:true` 使确认窗合法冻结 1ms）。是否保留 JS `Number` 语义（默认，逐位对拍）还是收紧为 number/数字字符串？同理 `signalGate` 各数值键、`cooldownSec`/`stalledScanAfterSec`。
7. **Q7 `priority` 校验宽松**：仅 `=== undefined` 拒；`null`/字符串/布尔/NaN 均可入并影响排序（`-` 强转/NaN 视为 0）。是否限定数值（行为变更，默认保持）；Rust 需确认混合类型排序算法与 V8 稳定排序完全一致。
8. **Q8 `cumulativeLossLockPct` 接受 NaN/Infinity**：`typeof === 'number'` 即可；`Math.max(...)` 含 NaN/Infinity 会把引擎 `_cumLossLockPct` 变成 NaN/Infinity（比较恒 false/恒 true）。保持（默认）还是校有限数？
9. **Q9 卖腿 `cards` 在 `loadStrategies` 不要求**：`loadStrategies` 允许卖腿无 cards（输出 null=旧语义），而 `validateLegs`/`validatePack` 强制卖腿配 cards；旧内嵌实验可能绕过库校验。保持分层（默认）还是引擎也要求？
10. **Q10 两种错误报告形态**：`loadStrategies` 首错即抛且不回滚已 push 策略；`validateLegs` 全收集返回数组；`_resolveStrategyPack` 的 T263/T29X 整包收集。Rust 是否同时暴露 `load_strategies`（fail-fast）与 `validate_legs`（聚合）并共享单腿校验核心（推荐）？
11. **Q11 PreBuy/GMGN 停用服务键集落点**：`PreBuyCheckService.getConditionFactorKeys()` 是运行时空壳捕获（82 键），`GMGN_CONDITION_FACTOR_KEYS` 是常量（28 键）。迁移时是否冻结为 `richer-strategy` 常量（不重写停用服务），还是由 `richer-analysis` 提供 provider？需 Lead 确认单一真相源与更新机制（基线后键集若变如何同步）。
12. **Q12 `sellDebounce.byType` 与 pointType id 列表的版本绑定**：合法 id 列表随 `SELL_POINT_TYPES`（当前 SPT8 7 个）演化；`normalizeSellDebounceByType` 报错文案含可用 id 列表导致文案随注册表变。Rust 是否把 id 列表作为注入参数并默认绑定基线 SPT8 常量？主包 v185 `byType` 只写 `low_cap/mid_cap`，但 `normal` 等 7 类均合法（单测 G1b 显式锁 `normal: WF` 合法）。
13. **Q13 模块版本解析异步/跨 crate**：`resolveModules` 对 v1（Jev 代）需要动态 import ESM 题集文件；M1 纯计算侧是否只保留版本键校验 + 具体版本常量映射（`CF1/AF3/BPF3/PT333/FP183`），由 `richer-analysis` 提供常量，而不搬 ESM/Jev？需确认 crate 归属与 `strategyResolved.modules` 值的来源。
14. **Q14 `resolvedAt` 时钟**：审计字段用墙钟 `new Date().toISOString()`；Rust 应先注入 `Clock`/timestamp（便于零时钟单测与对拍），不直接 `SystemTime::now()`。
15. **Q15 `evaluate` 异常冒泡 vs `evaluateCondition` fail-closed**：`evaluate` 不 catch（null factorResults 抛 TypeError）；`evaluateCondition` catch 返回 false + warn；`mayTrigger` catch 返回 true。Rust 需保留这三种不同 fail 方向（不要统一成 Result/false）。
16. **Q16 `evaluate` 的 `tokenAddress` 未用与默认时间**：保持签名占位（Rust 可省略该参数或保留 `_token_address` 兼容）？时钟改为必传 `now_ms`（推荐）。
17. **Q17 日志格式/开关**：`loadStrategies` 打印每条腿两行 + 汇总；是否要求 Rust 侧同格式日志（默认不要求，仅可选 logger）？单测/对拍不应比较 stdout。
18. **Q18 `loadStrategies` 失败后部分状态**：已 push 的前 i 条留在 `_strategies`（不回滚）；Rust 是返回 `Err` 且不暴露半初始化引擎（推荐，语义等价于构造失败），还是允许 `&mut self` 失败后留部分状态（若直接复刻）？
19. **Q19 `validatePack` 未知模块名双错误**：`assertModuleKey` 抛 `策略包 modules 携带未知模块名 ...` 并被推入 errors 后，`unknownMods` 检查又推一条 `modules 携带未知模块名 ...`（内容/措辞不同）。逐位对拍需保留双错误；是否顺手去重需用户裁定（默认保留）。
20. **Q20 主包版本号（v185）**：仓库 `PACK_DEFINITION` 无内嵌版本常量（版本存 `strategy_library.version`）；基线 fixture 以 `093732b3` 的 `PACK_DEFINITION`（22 buy / 40 sell）为准，任务卡称现行主包 v185（对应 buy22/sell40）。若 182 库最新行 v185 的 definition 与仓库基线有差（例如仅部署时间差），fixture 以什么为准？建议以基线 commit 的 `PACK_DEFINITION` 为编译期 fixture，并把 DB v185 快照另存为 `fixture-index.json` 大 fixture（需确认）。
21. **Q21 组装层 leg `name` 差异**：live 引擎把买/卖 `name` 重写为 `买入策略 Pxx[·首买/·再买]` / `卖出策略 Pxx`（丢弃包内 `name`），backtest 使用 `s.name || 模板`。`Strategy.name` 是 signals 页展示字段（诊断用，不参与求值）。Rust 组装契约是复刻两边差异（默认）还是统一用包内 name？
22. **Q22 `validateLegs` 不校验 `stalledScanAfterSec`/`cooldownSec`/`maxExecutions`**：这些字段脏值（如 `stalledScanAfterSec:'x'`）在 `validatePack` 可入库，但引擎 `loadStrategies` 归一为 null（静默）。是否补入库校验（行为变更，默认保持）？
23. **Q23 `signalGate.recheckCondition` 校验顺序差异**：`loadStrategies` 在 normalize 之前、且不分 action 校验；`validateLegs` 只在买腿 normalize 成功的分支校验。保持（默认）还是统一（可能改错误优先级/消息，需对拍更新）？
24. **Q24 `getStrategyStatus` 未使用参数**：`tokenAddress`/`timestamp` 保留签名但不使用；Rust 是否保留参数占位（兼容调用方）或删除？

---

## 附录 A：基线实测摘要（供 fixture 录制对账，非契约）

- 基线 commit `093732b3`；PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3；FA 键集 490（硬编码 59 ⊂ FA）；PreBuy 键集 82；GMGN 键集 28。
- 主包 `PACK_DEFINITION`：buyLegs 22 + sellLegs 40；modules `{factorCheck:v1, cheatCheck:v2, actFrontGate:v2, buyPointCheck:v2, pointType:v1}`；`validatePack(PACK)` valid；40 条卖腿 `normalizeSellLegDebounce` 全通过；默认 PT333 组装 10 买腿（disabled `[22,23,27,32,21,28,35,36,37,38,39,41]`）+ 40 卖腿。
- 主包卖腿排序后顺序与 cooldownSec 数组见 §4.1（F24b 实测）；启动去抖摘要见 `_test_sell_debounce_leg_config` F21 期望串。
- 单测锚点：§0.3 全表（全部零 DB 零网络，可直接作为 JS oracle 与 Rust 对拍基准）。
