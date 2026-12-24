# QA 预审报告：M1-T2（richer-strategy · StrategyEngine 加载/校验/腿组装）spec

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；当前 HEAD `783adc03`
  - 已核对：`093732b3` 是 HEAD 祖先；`git diff 093732b3..HEAD -- <本 spec 涉及的 JS/测试/脚本>` 为空（本报告引用 JS 行号即基线行号）。
- 审阅对象：`docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md`（1075 行）
- 方法：逐节对照 JS 源码与 `test/_test_*.cjs`；独立执行零 DB 零网络单测；独立 node 探针直接 require JS 复核主包 fixture、键集、归一化、错误消息与边界；未修改任何 JS/实现/其它文件，未 commit。
- 关键文件：
  - `src/strategies/StrategyEngine.js`（891 行）
  - `src/strategies/ConditionEvaluator.js`（接口与错误消息）
  - `src/web/services/StrategyLibraryService.js`（488 行）
  - `src/trading-engine/core/FactorBuilder.js`（L865-896）
  - `src/trading-engine/pre-check/PreBuyCheckService.js`（L959-977）/ `GmgnRiskCheckService.js`（L48-60、L260-262）
  - `src/market-analysis/point-type-router.js`（L1565-1738）/ `sell-point-type-router.js`（L297-491）/ `module-registry.js`（L27-133）
  - `src/trading-engine/core/AbstractTradingEngine.js`（L472-726）
  - `src/trading-engine/implementations/FourMemeWssTradingEngine.js`（L848-964、L1058-1071）/ `BacktestEngine.js`（L650-739、L744-772、L1038-1051）
  - `scripts/deploy-trading-strategy.cjs`（`PACK_DEFINITION` L215-910、L982）/ `scripts/clone-experiment.cjs`（L112-131、L226-255、L300-354、L573-579）
  - `src/web/static/js/experiment_signals.js`（L6633-6702）

---

## 结论摘要

| 项 | 结论 |
|---|---|
| 总评 | **NEEDS-FIX**（主体语义/顺序/默认值/主包 fixture 大部分经实测一致；但存在若干**阻断对拍/实现的明显误抄与遗漏**，见 §3 blocking 清单） |
| 21 步校验顺序与错误优先级 | 与 JS **逐条一致**（`StrategyEngine.js` L345-664），已验证 |
| `signalGate` 6 键缺省 | spec **正确**：`triggerCooldownSec` 缺省 **3**（不是 1/null），`fpRetry` 0、`maxTriggers` 1、`bpPassLevels` `['good','neutral']`；键序/示例与 JS L262 输出逐字一致 |
| 未知因子三分集 | FA **490**（硬编码 59 ⊂ FA）、PreBuy **82**、GMGN **28**，集合与顺序均与 JS 实测**完全一致**；停用服务键集校验**应保留** |
| 主包 v185 fixture | 22 buy / 40 sell、modules、`disabledLegs`、过滤后 id、稳定排序、cooldown 数组、去抖分布、60 条卖腿摘要 **全部与基线 `PACK_DEFINITION` + JS 实测一致**（`v185` 版本号本身存 DB，仓库无内嵌常量，无法本地核对库行版本） |
| Blocking | **8 项**（§3）：pointType id 列表 28↔29 写反；SE-RULE-029 期望误抄；priority 混合类型排序指引错误；§4.4.6 backtest sell 透传列错误；validateLegs signalGate 消息模板缺失；validateExperimentPointTypes 规则/消息/测试锚点缺失；recheckCondition 步骤 11 顺序/set 依赖与 SE-RULE-011 期望冲突；getStrategy 缺失返回 undefined≠null |
| 其余 | 若干文档事实错误/精度缺口（§4），不阻断开工但须在 fixture 录制前修正 |

> 说明：默认立场仍为「逐位复刻 JS」；本报告发现的 blocking 均为**spec 自述与 JS 实测不符**（照 spec 写会对拍失败），不是主张改策略语义。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 独立运行 JS 单测（零 DB 零网络，全部在基线 `093732b3` 同内容工作树上）

| 测试 | 结果 |
|---|---|
| `node test/_test_unknown_factor_reject.cjs` | 24 通过 / 0 失败 |
| `node test/_test_strategy_library_validate_legs.cjs` | 81 通过 / 0 失败 |
| `node test/_test_strategy_pack.cjs` | 88 通过 / 0 失败 |
| `node test/_test_sell_debounce_leg_config.cjs` | 282 通过 / 0 失败 |
| `node test/_test_sell_debounce_mechanisms.cjs` | 109 通过 / 0 失败 |
| `node test/_test_buy_phase_routing.cjs` | 31 通过 / 0 失败 |
| `node test/_test_card_position_mechanisms.cjs` | 28 通过 / 0 失败 |
| `node test/_test_signal_gate_engine.cjs` | 143 通过 / 0 失败 |
| `node test/_test_signal_gate_trigger_cooldown.cjs` | 30 通过 / 0 失败（A1 锁缺省 3） |
| `node test/_test_fp_retry_gate.cjs` | 全绿 |
| `node test/_test_gmgn_check_layer.cjs` | 78 通过 / 0 失败 |
| `node test/_test_narrative_trigger_condition.cjs` | **46 通过 / 1 失败**（基线既有红：H5 源码挂点序锁过期；H1/H2/H3 全过；见 §4-11） |
| `node test/_test_clone_experiment.cjs` | 117 通过 / 0 失败 |
| `node test/_test_signals_leg_lookup.cjs` | 61 通过 / 0 失败 |
| `node test/_test_backtest_trigger_factor_subset.cjs` | 18 通过 / 0 失败 |
| `node test/_test_since_entry_factors.cjs` | 109 通过 / 0 失败 |
| `node test/_test_entry_market_cap.cjs` | 28 通过 / 0 失败 |
| 补充（spec 漏列锚点）：`_test_point_type_router.cjs` | 90/90 通过 |
| 补充：`_test_sell_point_type_router.cjs` | 107 通过 / 0 失败 |
| 补充：`_test_point_type_card_quota.cjs` | 18 通过 / 0 失败 |
| 补充：`_test_point_types_picker.cjs` | 41 通过 / 0 失败 |
| 补充：`_test_narrative_signal_gate.cjs` | 13 通过 / 0 失败 |

### 0.2 独立 node 探针（直接跑 JS，不只看 spec）

1. **键集**（`check2.cjs`）：`getAvailableFactorIds().size === 490`；`new FourMemeFactorAggregator({}).getFactorKeys()` 返回 `Set(490)`；硬编码 59 键全部 ∈ FA（无硬编码独有键）；`PreBuyCheckService.getConditionFactorKeys().length === 82`（unique 82）；`GmgnRiskCheckService.getConditionFactorKeys().length === 28`（unique 28）；spec §2.2 两份清单**顺序/集合逐字相同**。
2. **主包**（`check3.cjs`）：`PACK_DEFINITION` 顶层键 `['buyLegs','sellLegs','modules']`；22 buy / 40 sell；modules `{factorCheck:'v1',cheatCheck:'v2',actFrontGate:'v2',buyPointCheck:'v2',pointType:'v1'}`；`validatePack(PACK)` → `{valid:true, errors:[]}`；`resolveModules` → `{factorCheck:'FP183',cheatCheck:'CF1',actFrontGate:'AF3',buyPointCheck:'BPF3',pointType:'PT333'}`；`disabledLegs=[22,23,27,32,21,28,35,36,37,38,39,41]`；过滤后买腿 `buy_0_20, buy_1_26, buy_2_29, buy_3_31, buy_4_24, buy_5_25, buy_6_33, buy_7_34, buy_8_40, buy_9_30`；装载排序后买 `buy_0_20,buy_4_24,buy_5_25,buy_1_26,buy_2_29,buy_9_30,buy_3_31,buy_6_33,buy_7_34,buy_8_40`；卖排序与 cooldown 数组与 spec §4.1/F24b 逐项相同；去抖分布 `{bypass:10, 2500/3/60000:10, 3500/8/120000:1, 3500/5/120000:1, 1500/3/60000:11, 1000/1/60000:5, 8000/5/60000:2}`；`Strategy` 输出 28 键及键序与 spec §1.3 逐项一致。
3. **归一化/错误消息**：`normalizeSignalGate({})` → `{"maxTriggers":1,"cheatRecheck":false,"recheckCondition":null,"bpPassLevels":["good","neutral"],"triggerCooldownSec":3,"fpRetry":0}`；`normalizeCards` 真值表、`normalizeSellDebounce` Number 强转怪例、`normalizeSellLegDebounce` 全分支、`normalizeSellKind` 全分支、`normalizeSignalGate` 全分支均与 spec §1.5 一致（逐条已跑）。
4. **validateLegs / validatePack / validateExperimentPointTypes**：`validateLegs` 消息模板逐条对照（§2.5.1 列出的均一致）；发现 pointType id 列表差异（§3 B-T2-1）、signalGate 分支缺消息模板（§3 B-T2-5）、`validateExperimentPointTypes` 规则缺失（§3 B-T2-6）。
5. **优先级排序**：混合 `priority` 实测（§3 B-T2-3）；`['abc',1,0,'5']` → `[abc, 0, 1, '5']`；`['5',3,'abc',1]` → `[1, 3, '5', 'abc']`；`[3,NaN,1]` → `[3, NaN, 1]`（未重排）；`[null,2,NaN,1]` → 原样。
6. **recheckCondition 顺序探针**（§3 B-T2-7）：见该节实测输出。
7. **消费侧契约**：`isStallSellLeg`（`stall-sell-leg.js` L84-95）按 `condition`/`conditionText` 含 `idleSecSinceLastSubstantialTick`；`_stalledScanAfterSec` 在 live L1062-1066 / backtest L1042-1046 取**首个**正值（不是最大，见 §4-3）；`_cumLossLockPct` 两引擎均 `Math.max(...)`；`_buildStrategyConfig` 返回引用语义与 spec 一致；Web 物化 `packLegId`/`strategyResolved.legs`/`disabledLegs`（`experiment_signals.js` L6647-6686）与 §4.4.3 描述一致。

---

## 1. 覆盖完整性审核

### 1.1 已核对一致（JS 源行号）

- **`StrategyEngine.js` 导出与全部方法**：导出 8 项（L882-891）；constructor L323-331；`loadStrategies` L345-664；`evaluate` L679-703；`_isStrategyEligible` L710-743；`mayTrigger` L752-767；`evaluateCondition` L778-785；`getStrategy` L792-794；`getAllStrategies` L800-802；`setStrategyEnabled` L810-818；`getStrategyStatus` L827-840；`getAllStrategiesStatus` L848-852；`getStrategyCount` L858-860；`getStatusSummary` L866-879。无一漏方法/漏导出。
- **归一化函数**：`normalizeCards` L18-29（私有未导出，spec 已注明）；`normalizeSellDebounce` L46-79；`normalizeSellDebounceByType` L91-131；`normalizeSellLegDebounce` L152-173；`normalizeSellKind` L184-214；`normalizeSignalGate` L257-316。错误文案、分支顺序、`LIMITS`、`SELL_DEBOUNCE_KEYS` 顺序、`bypass` 无 `byType` 键、`{}`→`normalized:null`、Number 强转怪例、`recheckCondition` 非 trim 存储等均一致。
- **21 步校验顺序**（`loadStrategies` L353-552）：
  1) `!id` → 2) `!name` → 3) `!action` → 4) `!condition` → 5) `priority === undefined` → 6) action 值域 → 7) `groups/cycle/sellPercentage` 收集序（`groups`→`cycle`→`sellPercentage`）→ 8) `parseCondition` → 9) `condition` FA 集校验 → 10) preBuy/repeat（PreBuy 集）→ 11) FA 四字段（`narrativeCall/narrativePrefetch/narrativeTrigger/cheatCheck`）+ `signalGate.recheckCondition`（先于 normalize，且不分 action）→ 12) C84 互斥 → 13) `gmgnCheckCondition`（GMGN 集）→ 14) `buyPhase`（仅买腿+值域）→ 15) `cheatCheckCondition` 仅买腿 → 16) `signalGate`（normalize error → 仅买腿 → 七字段互斥固定顺序）→ 17) 卖腿去抖 / 买腿 `sellDebounce` 拒 → 18) `factorSellFilter` → 19) `sellKind/passGate` → 20) 组装/push/日志 → 21) `sort((a,b)=>a.priority-b.priority)`（L661）。与 spec §2.1 逐步骤、逐错误消息一致（含外层 `console.error` 后原样 rethrow、失败不回滚已 push）。
- **输出 Strategy 28 键**（L555-636）与 spec §1.3 键集/键序/缺省/不对称行为逐位一致（实测）。`signalGate` 归一默认对象键序与 spec §1.3/§1.5.5 一致。
- **`evaluate` / `mayTrigger` / 资格过滤**：过滤顺序 `actionFilter → excludeIds → enabled → buyPhase → maxExecutions → cooldownSec`（L710-743）、`evaluate` 无 try/catch、`mayTrigger` catch→true、`evaluateCondition` catch→false+warn、`excludeIds` 真值语义、`completedPairs` 缺失=0、`lastExecuted` 缺失不拦、恰线放行，均与 spec §3.2-3.4 一致。
- **`validateLegs`**（`StrategyLibraryService.js` L84-222）：前置 `side`/`legs` 校验、逐腿检查顺序（condition → 卖侧 sellPercentage/cards → C84 → buyPhase → debounce → factorSellFilter → sellKind → cheat 仅买 → pointType → signalGate → CONDITION_FIELDS 8 字段顺序）、`side` 错配放行（E 段）、`groups/cycle` 不校验、错误聚合与消息模板（除 §3 findings 外）均一致。
- **`validatePack`**（L238-295）：非对象单错返回、顶层键白名单、buy/sell 分别 `validateLegs`、`stallClose`/`gatePolicy` retired、`burstCooldown` 校验与 `check2Sec<=check1Sec` 文案、modules 形状/assert/unknownMods 双错误顺序、`ptModuleOn` 只判 `modules.pointType` 非 null 且不调 resolveModules、买腿 pointType 绑定须配模块，均与 spec §2.5.2 一致。
- **`_resolveStrategyPack`**（`AbstractTradingEngine.js` L472-698）：SPT 覆盖先解析 → 状态归零 → `!strategyId` legacy throw/早退 → DB 查询 → definition 最小形状（非 validatePack）→ `resolveModules` → `assertPointTypesValid` → pointTypes 覆盖/绑定/清空拒启 → premise → `stallClose` T233 → T263 整包 → T29X 整包 → 缓存/审计/`sellPointTypes` 恒在/写回 best-effort。顺序、消息、审计键形状与 spec §2.5.3 一致（细节精度见 §4）。
- **`module-registry.js`**（L27-133）：5 模块/v1/v2 代次、`MODULE_NAMES` 序、`assertModuleKey`/`resolveModules`/`listModuleVersions` 文案一致。
- **`point-type-router.js` / `sell-point-type-router.js`**：`resolvePointTypeOverride`（L1623-1656，含内部调 `resolvePointTypeCardQuota`）、`resolvePointTypeCardQuota`（L1669-1696）、`effectivePointTypeActive`（L1703-1711）、`assertLegPointTypeBindings`（L1721-1738）、`assertPointTypesValid`（L1565-1614）与 `resolveSellPointTypeOverride`（L386-423）、`resolveSellPointTypePolicyOverride`（L435-457）、`effectiveSellPointTypePolicy`（L460-466）、`effectiveSellPointTypeActive`（L483-491）、`validatePolicyDims`（L297-348）主规则与消息与 §4.4.4 一致（summary 级精度见 §4）。
- **组装层白名单**（`FourMemeWssTradingEngine.js` L856-955；`BacktestEngine.js` L658-729）：`id`/`name`/`description`/`action`/`condition`/`priority`/`maxExecutions`/`cards`/`cooldownSec`/`groups`/`cycle`/`enabled`/`sellPercentage`/`bypassDebounce`/`sellDebounce`/`lockTokenAfterSell`/`cumulativeLossLockPct`/`sellKind`/`passGate` 等逐项核对；live 与 backtest 的差异（`narrativePrefetchCondition` 仅 live 有、`pointType`/`stalledScanAfterSec` 均无、名字模板差异）一致——**除 backtest sell 列错误见 B-T2-4**。
- **克隆纯函数**（`clone-experiment.cjs`）：`applyPackReference` L112-131、`applyPointTypes` L226-255、`applySellPointTypes` L300-330、`applySellPointTypePolicy` L339-354、clone 阶段 `modules.pointType` fail-fast L573-579 与 §4.4.5 一致（细节见 §4）。
- **Web 物化**（`experiment_signals.js` L6633-6702）：快照优先/库版漂移注记/`disabledLegs` 剔除/位置 id 覆盖/`packLegId`/未命中留痕与 §4.4.3 一致。

### 1.2 覆盖完整性问题（汇总，详见 §3/§4）

1. `validateLegs` pointType 错误消息可用 id 列表：spec 写 29 含 normal，JS 为 28 不含 normal（B-T2-1）。
2. `validateExperimentPointTypes` 在 §0.2 声称「本 spec 列全规则（§2.5）」，但 §2.5/§5.6 均未写其规则、消息与测试锚点（B-T2-6）。
3. `validateLegs` signalGate 分支缺 4 条错误消息模板（B-T2-5）。
4. `recheckCondition` 步骤 11 parse 错误传播与 set 依赖未写明（B-T2-7）。
5. §4.4.6 表 backtest sell 列 8 个字段错误标 `—`（B-T2-4）。
6. §4.2 `stalledScanAfterSec`「最大正值」与 JS/§4.4.6「首个正值」矛盾（§4-3）。
7. §2.2 停用状态说明把 `gmgnRiskCovered` 列入 FA 键域（实测不在 FA 490，见 §4-1）。
8. §5.3 SE-STAT-001 `getStrategy('missing')===null`（实测 `undefined`，B-T2-8）。
9. §2.5.2 burstCooldown 除 `check2Sec<=check1Sec` 外未给精确消息；§4.4.4 `resolvePointTypeCardQuota`/`validatePolicyDims` 未给精确消息（§4-5、§4-6）。
10. §0.3 测试锚点漏列 `_test_point_types_picker.cjs`（validateExperimentPointTypes E 段）、`_test_point_type_router.cjs`、`_test_sell_point_type_router.cjs`、`_test_point_type_card_quota.cjs` 等；`_test_narrative_trigger_condition.cjs` 未注明基线 H5 红（§4-11）。
11. §4.4.6 表未列 `factorSellFilter` 行（两引擎均不透传；normal 路径靠 validatePack 拦截，§4-8）。
12. §2.5.1 未写明 `validateLegs` 顶层 `side`/`legs` 前置校验短路（side 错只返回 1 条、不逐腿）；`condition` 非字符串 truthy 也落 `缺少 condition`（§4-9）。
13. §2.5.3 步骤 9 premise 解析实际包在 `if (pointTypeModuleOn)` 内；步骤 13 写回在 updateConfig 返回非 `{success:false}`（含 undefined/null）时也会更新内存 config（§4-7、§4-10）。

---

## 2. 主包 v185 fixture 实测对账（本地 require，零 DB）

`scripts/deploy-trading-strategy.cjs` 的 `PACK_DEFINITION`（`ENTRY_NAME = trading-standard-v1`，无内嵌 version 常量；v185 为 182 库行版本，本地无法核对）：

| 项 | spec | JS 实测 | 结论 |
|---|---|---|---|
| 顶层键 | `['buyLegs','sellLegs','modules']` | 同 | ✅ |
| modules | `{factorCheck:v1, cheatCheck:v2, actFrontGate:v2, buyPointCheck:v2, pointType:v1}` | 同 | ✅ |
| 腿数 | 22 buy / 40 sell | 同 | ✅ |
| buy 键集 | `action, priority, pointType, condition, maxExecutions, buyPhase, signalGate, description, cards` | 同 | ✅ |
| sell 键集 | `id, name, action, priority, condition, cards, maxExecutions, cooldownSec, bypassDebounce, stalledScanAfterSec, description, sellDebounce, sellKind, passGate` | 同 | ✅ |
| `validatePack(PACK)` | valid | `{valid:true, errors:[]}` | ✅ |
| buy 表 22 行（priority/pointType/buyPhase/maxExecutions/激活） | §5.1 表 | 逐行一致（含 row 1/2/7/8/13-18/21 停用、其余组装） | ✅ |
| `disabledLegs` | `[22,23,27,32,21,28,35,36,37,38,39,41]` | 同（包内出现序） | ✅ |
| 过滤后买腿位置 id | `buy_0_20, buy_1_26, buy_2_29, buy_3_31, buy_4_24, buy_5_25, buy_6_33, buy_7_34, buy_8_40, buy_9_30` | 同 | ✅ |
| 装载后买排序 | `buy_0_20,buy_4_24,buy_5_25,buy_1_26,buy_2_29,buy_9_30,buy_3_31,buy_6_33,buy_7_34,buy_8_40` | 同 | ✅ |
| 卖包顺序位置 id / priority 数组 | §5.1（与 F5/F6 一致） | 同 | ✅ |
| 卖排序后 40 id | §4.1 列表 | 与 F24b 逐项一致 | ✅ |
| 卖排序后 cooldownSec 40 项 | §4.1 数组 | 逐项一致 `[10,null,null,null,null,null,null,null,10,null,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,10,10,10,null,3600,3600,3600,3600,10,10,null,60,60]`（按 F24b 实测） | ✅ |
| 去抖分布 | 立即卖 10 / 1000·1·60 ×5 / 1500·3·60 ×11 / 2500·3·60 ×10（带 byType）/ 3500·5·120 ×1 / 3500·8·120 ×1 / 8000·5·60 ×2 | 同 | ✅ |
| bypass 10 腿清单/顺序 | §4.3 | 同（F18 一致） | ✅ |
| 逐腿摘要（stallStop/A/B/F/地板/hardStop/graduation/spike/profit100/profitLock/weakZhuang） | §5.1 | 同 | ✅ |
| modules 解析值 | FP183/CF1/AF3/BPF3/PT333 | 同 | ✅ |
| pointTypes 审计 | active 11 / inactive 18 / disabledLegs 12 / source registry | 同（顺序=注册表序） | ✅ |
| sellPointTypes 审计 | SPT8 / registry / active 7 / inactive [] / policyOverride null | 同 | ✅ |
| `stalledScanAfterSec` 装配后 | 恒 null（Q1） | 实测 50 条 loaded strategy 全 null | ✅ |
| Strategy 键集/键序（28） | §1.3 | 逐位一致 | ✅ |

---

## 3. Blocking 清单（含 spec 行号 / 最小输入 / JS 实测证据）

### B-T2-1 `validateLegs` pointType 非法消息的 id 列表：29 含 normal → 实际 28 不含 normal

- spec：`strategy-engine-legs.md` **L479**（"`ids` 为 29 个注册表 id 全表含 normal，按注册表序"）。
- JS：`src/web/services/StrategyLibraryService.js` **L178-181**：
  ```js
  const ids = POINT_TYPES.filter((t) => t.id !== 'normal').map((t) => t.id);
  ...
  `腿[${i}] pointType 绑定非法 ${JSON.stringify(leg.pointType)}（T242：须为注册表内非 normal 类型 id——${ids.join('/')}）`
  ```
- JS 实测（最小输入）：
  ```js
  validateLegs('buy', [{ condition: 'tradeCount >= 8', pointType: 'nope' }]).errors[0]
  // → '腿[0] pointType 绑定非法 "nope"（T242：须为注册表内非 normal 类型 id——downtrend_recovery_reentry/.../early_sell_absorption_rebound）'
  // 列表恰 28 项，不含 normal
  ```
- 注意**两处消息列表不同**（spec 应分别写明，避免 Rust 统一实现导致一边错）：
  - `validateLegs`：`ids` = **28 项不含 normal**（registry 顺序，`normal` 已滤掉）。
  - `assertLegPointTypeBindings`（`point-type-router.js` L1722-1729）：`known = POINT_TYPES.map(t=>t.id)` = **29 项含 normal（在末位）**；实测消息末尾为 `.../early_sell_absorption_rebound/normal）`。spec L517 只写了 `${known.join('/')}` 未说明包含 normal。
- 修正：L479 改 28 不含 normal；L517 注明 `known` 为 29 项全表含 normal；fixture 锁两条完整消息。

### B-T2-2 `SE-RULE-029` 买腿 `sellDebounce:{minTicks:5}` 期望消息误抄

- spec：**L900**（SE-RULE-029）：`买腿 sellDebounce:{minTicks:5} / 'minTicks=5'` → `策略[L] sellDebounce 三键... / 策略[L] sellDebounce 必须是对象...`。
- 实际机制：买腿分支只调 `normalizeSellDebounce(config.sellDebounce)`（`StrategyEngine.js` L527-535），**不检查三键齐全**；`{minTicks:5}` 段归一成功（`normalized={minTicks:5}`）→ 命中"非卖腿携带 sellDebounce"。
- JS 实测：
  ```js
  // legBase={id:'L',name:'leg',action:'buy',priority:1,condition:'x > 1'}
  loadStrategies([{...legBase, sellDebounce:{minTicks:5}}])
  // → 策略[L] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖）：该字段仅卖腿可配，拒绝启动
  loadStrategies([{...legBase, sellDebounce:'minTicks=5'}])
  // → 策略[L] sellDebounce 必须是对象（键：minTicks/debounceMs/maxWaitMs），实际 "minTicks=5"（T109 卖腿确认去抖段），拒绝启动
  ```
- 修正：拆成两行期望（`{minTicks:5}` → 非卖腿携带；`'minTicks=5'` → 必须是对象）；"normalizeSellDebounce 错先于非卖腿检查" 仅适用于后者。

### B-T2-3 `priority` 混合类型排序指引错误（`NaN→0` 键排序 ≠ JS comparator）

- spec：**L619**（§4.1 备注，带不确定措辞）与 **L1001**（§5.6 实现要点，明确要求："排序用 T1 风格的 `js_to_number` + NaN→0 语义，稳定排序"）。
- JS：`StrategyEngine.js` **L661** `this._strategies.sort((a, b) => a.priority - b.priority)`。comparator 返回 `NaN` 时 V8 视作 +0（不交换），**不是**把 NaN 映射为数值 0 再排序；且比较器非传递，算法行为取决于 V8 TimSort。
- JS 实测：
  ```
  输入 priority: ['5', 3, 'abc', 1]  → 输出 id 顺序: ['5', 3, 'abc', 1] 的 1, 3, '5', 'abc'
      即结果 [1, 3, '5', 'abc']
      （若按 NaN→0 键排序 → ['abc'(0), 1, 3, '5'] ✗ 不一致）
  输入 [3, NaN, 1] → [3, NaN, 1]（NaN 阻断比较，1 不上移）
  输入 [null, 2, NaN, 1] → [null, 2, NaN, 1]（原样）
  输入 [true, '0', 2, 'abc', -1] → [-1, '0', true, 2, 'abc']
  输入 ['abc', 1, 0, '5'] → ['abc', 0, 1, '5']（恰好与 NaN→0 键排序结果相同）
  ```
- 关键：spec SE-EVAL-003（L924）只用 `['abc',1,0,'5']`，**恰好掩盖了键排序与 JS 的差异**；按 §5.6 实现会通过该 fixture 却在 `['5',3,'abc',1]` / `[3,NaN,1]` 上对拍失败。
- 修正：
  1. 删掉 §5.6 "js_to_number + NaN→0 语义" 的处方；改为明确 comparator 语义：计算 `diff = to_number_js(a.priority) - to_number_js(b.priority)`；`diff` 为 NaN 时比较结果按 `Equal`（不交换）；并注明比较器对含 NaN 输入非传递、结果依赖 V8 TimSort，Rust 必须用与 V8 等价算法/比较器并逐例对拍，不能化简为总序键排序。
  2. fixture 增补 `[3,NaN,1]`、`['5',3,'abc',1]`、`[null,2,NaN,1]`、`[true,'0',2,'abc',-1]` 等由 JS oracle 录制（含非有限数编码），并明确"仅数值 priority"是否作为业务输入约束（如限定，需登记 divergence；不能私自改 JS 语义）。
  3. 如 Lead 认定 Rust 稳定排序在非传递比较器上与 V8 无法逐位保证，须在 spec/divergence 明确裁定（例如禁止混合类型输入 fixture，或引入 V8 TimSort 等价实现）。

### B-T2-4 §4.4.6 透传表 backtest sell 列错误（8 个字段）

- spec：**L719-748** 表，在 `buyPhase`(L728)、`preBuyCheckCondition`(L729)、`repeatBuyCheckCondition`(L730)、`gmgnCheckCondition`(L731)、`cheatCheckCondition`(L732)、`signalGate`(L733)、`narrativeCallCondition`(L734)、`narrativeTriggerCondition`(L736) 八行把 **backtest sell** 标为 `—`。
- JS：`src/trading-engine/implementations/BacktestEngine.js` **L658-729** 对 `[['buy',...], ['sell',...]]` 使用**同一个对象字面量**：sell 腿同样写入这 8 个字段（均为 `s.X || null`）；live sell（`FourMemeWssTradingEngine.js` L917-955）确实不透传这 8 个字段。
- 影响（最小例）：
  - 卖腿携带 `cheatCheckCondition:'cheatGrade == 0'`（validateLegs 会 400，但若是直接 config / 存量脏包）：backtest 组装会传入 → `loadStrategies` throw `策略[S] 非买腿携带 cheatCheckCondition（买信号驱动作弊门条件）：该字段仅买腿可配，拒绝启动`；live 组装丢弃该字段 → 正常通过。
  - 卖腿合法携带 `preBuyCheckCondition`（validateLegs 允许错配放行）：backtest 装载后的 `Strategy.preBuyCheckCondition` 非 null，live 装载恒 null → 装载结果对拍差异。
- 修正：把 backtest sell 列改为"同 backtest buy（整字面量共用）"这 8 行；补标 backtest 对买/卖腿都写 `bypassDebounce:!!s.bypassDebounce`、`sellPercentage` 等已有条目已正确；建议表改为直接列出两个组装函数的字段集合（或逐字段 4 列真值表）并由 fixture 锁 `strategyArray` 源码形状/输出。

### B-T2-5 `validateLegs` signalGate 分支缺 4 条错误消息模板

- spec：**L430-437**（§2.3.5）、**L480-481**（§2.5.1 step 11）只给了 conflicts 消息，未给 shape error / 非买腿 / recheckCondition 未知因子 / recheckCondition 语法错模板。
- JS：`StrategyLibraryService.js` **L186-208**：
  - shape/值域错误：``腿[${i}] ${sg.error}（T117 信号源门链）``
  - 非买腿：``腿[${i}] 非买腿携带 signalGate（T117 信号源门链：该字段仅买腿可配）``
  - 冲突：``腿[${i}] signalGate 与 ${conflicts.join('/')} 互斥（T117：纯盘面门链 vs 旧链路门字段，并存行为未定义）``（spec 已有）
  - recheck 未知因子：``腿[${i}] signalGate.recheckCondition ${v.errors.join('; ')}``（例：`腿[0] signalGate.recheckCondition 未知因子: zzFake`）
  - recheck 语法：``腿[${i}] signalGate.recheckCondition 语法错误: ${e.message}``
- JS 实测（最小输入）：
  ```js
  validateLegs('buy', [{condition:'tradeCount >= 8', signalGate:{recheckCondition:'zzFake >= 1'}}]).errors
  // → ['腿[0] signalGate.recheckCondition 未知因子: zzFake']
  validateLegs('buy', [{condition:'tradeCount >= 8', signalGate:{recheckCondition:'x >='}}]).errors
  // → ['腿[0] signalGate.recheckCondition 语法错误: 期望右操作数']
  validateLegs('sell', [{condition:'profitPercent >= 20', cards:1, signalGate:{}}]).errors
  // → 含非买腿消息（仅 1 条；不检查 conflicts/recheck）
  validateLegs('buy', [{condition:'tradeCount >= 8', signalGate:'x'}]).errors
  // → 腿[0] signalGate 必须是对象（键：maxTriggers/cheatRecheck/bpPassLevels），实际 "x"（T117 信号源门链）
  ```
- 修正：把 4 条模板写入 §2.3.5/§2.5.1，并注明 validateLegs 走 `else if` 分支：sg.error 时不报非买腿/conflicts/recheck；非买腿时不报 conflicts/recheck。

### B-T2-6 `validateExperimentPointTypes` 规则/消息/测试锚点缺失（与 spec 自述"列全规则"矛盾）

- spec：**L64** 表格把 `validateExperimentPointTypes` 列入本 spec 范围并称"本 spec 列全规则（§2.5）"；但 §2.5 三小节与 §5.6 均未写它；§0.3 测试表也未列其测试锚点。
- JS：`StrategyLibraryService.js` **L307-320**：
  1. `try { resolvePointTypeOverride(pointTypes) } catch(e) { errors.push(e.message) }`（错误消息即 §4.4.4 的 `[pointType] ...` 全套；注意 `resolvePointTypeOverride` 内部还会校验 `cardQuota`）
  2. 再检查 `packDefinition.modules.pointType == null`（非对象/数组/null/undefined 均算未启用；**不校验版本键**）→ 追加 `引用策略包未启用 modules.pointType——点位类型激活覆盖无消费点（请换启用 pointType 的包，或不提交 pointTypes）`
  3. `pointTypes` 为 null/undefined 且包启用 → `{valid:true, errors:[]}`；两条错误可同时出现（脏形状 ∧ 无模块 → 2 条，不互相遮蔽）。
- JS 实测：
  ```js
  validateExperimentPointTypes({active:{normal:false}}, {modules:{pointType:'v1'}})
  // → {valid:false, errors:['[pointType] normal 兜底类型不可停用——未命中任何类型的信号恒走 normal 全门语义，停用只会丢分类留痕（要停的是各类型时 normal 恒保留）']}
  validateExperimentPointTypes({active:{normal:true}}, {})
  // → {valid:false, errors:['引用策略包未启用 modules.pointType——点位类型激活覆盖无消费点（请换启用 pointType 的包，或不提交 pointTypes）']}
  validateExperimentPointTypes(null, {modules:{pointType:'v1'}})
  // → {valid:true, errors:[]}
  validateExperimentPointTypes({active:{}}, {})
  // → errors.length === 2（两错并列，见 _test_point_types_picker E4）
  ```
- 测试锚点：`test/_test_point_types_picker.cjs` E 段（E1-E4，实测 41 通过）；另 `_test_point_type_router` / `_test_point_type_card_quota` 覆盖 `resolvePointTypeOverride`/`cardQuota`。
- 修正：在 §2.5.2 或新增 §2.5.4 补全上述规则与消息；§0.3 补测试锚点；§5.6 `validate.rs` 补 `validate_experiment_point_types`。

### B-T2-7 `signalGate.recheckCondition` 步骤 11 的 parse 错误传播与 FA 集依赖；SE-RULE-011 期望与引擎路径冲突

- spec：**L351**（§2.1 step 11）、**L310**（§1.5.5）、**L882**（SE-RULE-011）。
- JS：`StrategyEngine.js` **L436-445**：当 `availableFactorIds` truthy 时，先 `parseCondition(rc)` + `validateCondition`；`parseCondition` 抛错**不包装**（无 `策略[..]` 前缀，外层 catch 仅 log 后原样 rethrow）；`availableFactorIds` falsy 时整段跳过（rc 只做 normalize 类型/长度校验，**语法不校验**）。
- JS 实测：
  ```js
  // fa=null
  loadStrategies([{...legBase, signalGate:{recheckCondition:'x'.repeat(501)}}])
  // → 策略[L] signalGate.recheckCondition 超长（501 > 500 字符）（T117 信号源门链），拒绝启动
  // fa=Set(['x','y'])
  loadStrategies([{...legBase, signalGate:{recheckCondition:'x'.repeat(501)}}], fa)
  // → 期望比较运算符（parse 错误直接抛出，无策略前缀）
  // 合法长表达式（545 字符，parse+validate 通过）
  loadStrategies([{...legBase, signalGate:{recheckCondition:'x > 1 OR x > 1 ...(×60)'}}], fa)
  // → 策略[L] signalGate.recheckCondition 超长（545 > 500 字符）（T117 信号源门链），拒绝启动
  // fa=null
  loadStrategies([{...legBase, signalGate:{recheckCondition:'zz >'}}], null)
  // → PASS（无 FA 集时语法错不校验）
  // fa=Set(['x'])
  loadStrategies([{...legBase, signalGate:{recheckCondition:'zz >'}}], fa)
  // → 期望右操作数（裸 parse 错误）
  ```
- SE-RULE-011 的 `'x'.repeat(501)` 期望只有在**不传 FA 集**（或换成合法长表达式）时成立；§5.2 约定又给出了最小 FA 集（含 `x`），按该约定传集会先得到 `期望比较运算符`。`_test_signal_gate_engine` D2c 锁的是未知因子路径。
- 修正：§2.1 step 11 写明 parse 错误裸抛（无前缀）、FA 集 null 时跳过（含语法）；SE-RULE-011 拆成"无 FA 集 normalize 路径"与"传 FA 集路径"两组最小输入/期望；并说明 D 表每条 fixture 是否传最小键集（建议 fixture JSON 显式给出 `keySets`，见 §4-12）。

### B-T2-8 `getStrategy('missing')` 实际返回 `undefined` 不是 `null`

- spec：**L938**（SE-STAT-001）："`getStrategy('missing')===null`（JSON null；Rust Option）"；与同文件 L44 "无 → undefined" 自相矛盾。
- JS 实测：`new StrategyEngine().getStrategy('missing') === null` → `false`；`=== undefined` → `true`（`StrategyEngine.js` L793 `.find()`）。
- 影响：fixture 若用严格比较（README「缺失字段 ≠ null」）写 `null` 会失败；Rust `Option::None` 序列化为 `null` 需约定与 JS undefined 的映射（建议 fixture 标 `$jsUndefined` 或在比较器声明 Option 归一策略）。
- 修正：SE-STAT-001 改为 `undefined`（标注 JSON 编码）；补充 `getAllStrategiesStatus` 重复 id 退化（见 §4-13）可作为可选说明。

---

## 4. 非阻断但应修的事实错误 / 精度缺口（fixture 录制前）

1. **§2.2 L378 `gmgnRiskCovered` 不在 FA 490 键域**：实测 `new FourMemeFactorAggregator({}).getFactorKeys()` 的 gmgn 键只有 `gmgnUserPct, gmgnProfiledBuyerPct, gmgnRouterBuySharePct, gmgnEntryChecked, gmgnEntryPresent, gmgnEntrySmartWallets, gmgnEntryWhaleWallets, gmgnEntryRenownedWallets`；`gmgnRiskCovered` 只 ∈ PreBuy 82 与 GMGN 28。该句把 `gmgnRiskCovered` 说成 FA 投影键是错的（`narrativeRating`/`cheatGrade`/`preCheatResult`/`priceBackToAlmostLaunch` 确在 FA）。修正该句；不要把它放进 FA 最小集。
2. **§2.5.2 L491-494 `validateBurstCooldownSection` 精确消息缺失**：除 `check2Sec<=check1Sec` 外实际五条为：
   - `burstCooldown.check1Sec 须为整数 [1,600]（批1 检查点秒）`
   - `burstCooldown.check1MinAbsorbBnb 须为数值 [0,100]（批1 承接冷盘线 BNB）`
   - `burstCooldown.check2ConfirmSec 须为整数 [1,600]（批2 枯竭确认窗秒）`
   - `burstCooldown.check2Sec 须为整数 [2,3600]（批2 兜底检查点秒）`
   - `burstCooldown.check2MinAbsorbBnb 须为数值 [0,100]（批2 承接冷盘线 BNB）`
   另：`check1Sec:null`/`check2Sec:null` 非 undefined → 报整数错，且 c1/c2 用 `null` 参与 `c2<=c1`（JS `null`→0）；仅 `undefined` 回填 15/30。建议补齐。
3. **§4.2 L635 `stalledScanAfterSec` "最大正值" 与 JS/§4.4.6 L750 矛盾**：`FourMemeWssTradingEngine.js` L1062-1066 / `BacktestEngine.js` L1042-1046 均为**首个** `typeof === 'number' && >0`（按已装载排序后 strategy 顺序），否则 `DEFAULT_STALLED_SCAN_AFTER_SEC=45`；不是 `Math.max`。所有主包 stall 腿当前为 null（Q1）故线下不可见，但自定义包多 stall 腿会差。修正 §4.2 为"首个正值"。
4. **§4.4.4 L694 `resolvePointTypeCardQuota` 消息 summary**：实际四条为 `[pointType] 实验 config.pointTypes.cardQuota 须为对象 {类型 id: 比例(0,1]}` / `...cardQuota 为空（无覆盖请删除该键）` / `...cardQuota 未知类型 "${id}"（可用：${29 ids}）` / `...cardQuota.${id} 须为 (0,1] 的数（1=全额，0.5=半额；不激活请用 active:false），实际 ${JSON.stringify(v)}`；`resolvePointTypeOverride` 未知顶层键实际 `unknownKeys.join('/')`（非单 `${k}`）。建议补精确文案或明确归 `richer-analysis` spec。
5. **§2.5.2 L496 未知模块名双错误**：实际顺序/文案确认无误（`modules.${name}: 策略包 modules 携带未知模块名 ...` 后 `modules 携带未知模块名 ...`），建议在 fixture 中固定为两条全量字符串；`ptModuleOn` 句建议补"modules 块内仍经 assertModuleKey 校验版本键，ptModuleOn 只是不再 resolve"。
6. **§4.4.5 L712 `applyPointTypes` 保留 cardQuota**："？见测试行为" 可定稿：`clone-experiment.cjs` L249-252 显式保留同段 `cardQuota`（丢弃其它未知键）；`default` 分支 delete 整个 `cfg.pointTypes`（cardQuota 一并剥，测试 L274）。建议写明。
7. **§2.5.3 L520 步骤 9 premise 有条件**：实际 `resolveEnginePremise`/`createPremiseEvaluator`/`resolvePremiseLegIds` 全在 `if (pointTypeModuleOn)` 内（`AbstractTradingEngine.js` L598-616）；`_premiseFailExitActive` 无条件算（L593）。spec 写清归一条件。
8. **§4.4.6 表漏 `factorSellFilter`**：两引擎组装白名单均无该字段（live L856-955 / backtest L658-729）；若直接在 config 中携带会被静默剥掉（库路径 validatePack 会拦，但旧内嵌/直构路径会失明）。建议表中加一行 `—/—/—/—` 并在备注说明。
9. **§2.5.1 顶层短路与 condition 非字符串**：`validateLegs` L85-90 `side` 错/`legs` 非数组直接返回单错、不逐腿；L118 `typeof condition !== 'string'` 也会报 `腿[i]缺少 condition`（不只是缺失/空串）。补两句即可执行。
10. **§2.5.3 L526 写回内存 config 的精确条件**：实际 `if (result && result.success === false) warn; else this._experiment.config = merged;`（L688-693）——只有显式 `success===false` 或 throw 不更新内存；`undefined/null` 返回会当成功更新。`result.success === false` 是 C7 锁的场景。建议精确描述。
11. **测试锚点**：`_test_narrative_trigger_condition.cjs` 在基线 **46 过 / 1 错（H5 引擎源码锁过期，与本 spec 无关；H1/H2/H3 通过）**，§0.3 L92 应注明"基线该文件 H5 红，本 spec 仅引用 H1/H2/H3"（同 T1 报告对 `_test_corrective_reentry` 的处理）；§0.3 补列 `_test_point_types_picker.cjs`（validateExperimentPointTypes）、`_test_point_type_router.cjs`、`_test_sell_point_type_router.cjs`、`_test_point_type_card_quota.cjs`、`_test_entry_premise.cjs` 等（§2.5.3 pointType/premise 锚点）。
12. **§5.2 fixture 约定与 keySets**：D 表大量行以 `x/y` 为因子名（`legBase.condition='x > 1'`），必须用 §5.2 声明的最小键集；若误传真实基线 FA 集（不含 `x`/`y`）会在步骤 9 先报未知因子。建议 fixture 每条显式带 `keySets`（`{fa:'minimal'|'baseline', preBuy:..., gmgn:...}`），并在 loader 断言；`SE-LOAD-*`/`SE-RULE-*`/`SE-UNK-*` 尤其需标明。
13. **`getAllStrategiesStatus` 重复 id 退化（可选记录）**：`StrategyEngine.js` L848-852 对每个 `_strategies` 元素调用 `getStrategyStatus(strategy.id)`；重复 id 时全部条目返回首个匹配项。若 fixture 不覆盖重复 id 可忽略，但建议在 §3.5 注一句。
14. **非有限数与 fixture 编码**：§5.2 E 段 `cumulativeLossLockPct: NaN→NaN`、`priority: NaN` 会出现在输出；`serde_json::Value` 不能表示 NaN/±Infinity，`scripts/rust-parity/compare.cjs` L40-46 对 NaN 判不等（T1 报告 OPEN-10 已提）。需明确 Strategy 序列化的 `$jsNumber` 编码或限制 fixture 仅有限输出，并约定错误/undefined 编码。
15. **§1.2 L151 引用小误**：买腿 `bypassDebounce:true` 的不对称说明引"§1.5.3"，应为 §1.5.4；§1.5.2 L263 `false/''` 描述建议写清"段内合法=0，整腿/买腿拒在后续检查"（检查无误，仅措辞）。
16. **§1.5.5 `recheckCondition` 存储未 trim**：`out.recheckCondition = raw.recheckCondition`（`StrategyEngine.js` L290）保留原串（含前后空白；非空判定 trim）；`#validateCondition` 内部 parse 会 trim。建议规格注明"校验看 trim，存储保原文"。
17. **§5.6 L992 `FactorKeySets`**：`validate_legs`/`validate_pack` 在 JS 内**始终**构造并使用完整三集（无 null 跳过路径，`StrategyLibraryService.js` L97-100）；只有 `loadStrategies` 允许 null/falsy 跳过。建议 Rust 把 `validate_legs` 签名定为非 Option 全量键集（或由默认 provider 填充），避免调用方传 None 造成行为偏离；同时保留 `load_strategies` 的 `Option<HashSet>`（区分 null 与空 Set truthy）。

---

## 5. OPEN-QUESTIONS（24 条）QA 建议

原则：**默认逐位复刻 JS**；任何收紧/更正必须用户裁定并登记 `divergence.json`/台账。下表 "#" 对应 spec §6 编号。

| # | 建议 |
|---|---|
| 1 `stalledScanAfterSec` 透传缺口 | **保持缺失（默认）**：M1 不改透传；组装白名单继续不透传，strategy 字段恒 null，引擎取缺省 45s（且注意是"首个正值"非 max，见 §4-3）。fixture 锁 live/backtest loaded strategy 全 null。若要补透传=行为变更，另行裁定登记。 |
| 2 `pointType` 不进 Strategy | **保持无该字段**（28 键恒在，严格对拍）；`pointType` 只消费于包解析/绑定过滤/premise。fixture 锁 `Object.keys(strategy)` 无 `pointType`。 |
| 3 回测缺 `narrativePrefetchCondition` | **保持差异（默认）**：backtest 组装不透传（字段恒 null、未知因子不校验），live 透传；fixture 明确两引擎形状。统一=行为变更，需用户裁定。 |
| 4 `groups/cycle` 两层不一致 | **保持**：`validateLegs`/`validatePack` 放行，`loadStrategies` 拒启；fixture 双侧都锁。入库层不新增拦截。 |
| 5 条件字段非字符串 truthy | **保持 JS 门宽**（`typeof === 'string'` 才校验，`|| null` 存原文，互斥/仅侧用 `String(v||'')`）。建议输入层用 `serde_json::Value` 完整复刻并锁 SE-RULE-005/006；如 Rust 强类型输入拒绝非字符串，须列 divergence（不推荐，破坏对拍）。 |
| 6 `Number` 强转宽口 | **保持 JS Number 语义**（复用 T1 `js_number_parse`：`'0x10'`、`' 3500 '`、`true`、`[]`、`[5]` 等），用于 sellDebounce 三键/byType、signalGate 数值、cooldownSec、stalledScanAfterSec、cards。fixture 已列多数怪例，建议再补 `debounceMs:[]`（→0，整腿拒）与 `debounceMs:true`（→1 合法）。 |
| 7 `priority` 宽松与混合排序 | **保持 JS 语义**（仅 undefined 拒；null/string/bool/NaN 入列）；**必改 §5.6 处方**：不能简化为 NaN→0 键排序（B-T2-3）；按 comparator `a-b`、NaN→Equal 实现并补混合类型/Nan 阻断 oracle fixture；如 Rust 无法保证与 V8 TimSort 逐位一致，交 Lead 裁定 fixture 输入边界/divergence。 |
| 8 `cumulativeLossLockPct` NaN/Inf | **保持** `typeof === 'number'` 原样（含 NaN/Inf）；引擎 `Math.max` 行为照抄。需在 fixture 契约补非有限数编码与 Rust Option/f64 序列化约定（§4-14）；不收紧。 |
| 9 卖腿 cards 分层 | **保持分层**：`loadStrategies` 允许卖腿无 cards（输出 null），`validateLegs`/`validatePack` 必配；fixture 双侧锁。引擎不新增要求。 |
| 10 两种错误报告形态 | **同意推荐**：同 crate 暴露 fail-fast `load_strategies` + 聚合 `validate_legs` + `validate_pack` + 整包 T263/T29X 防线，共享单腿核心与消息模板；fixture 锁 `loadStrategies` 半失败保留前 i 条（如需）与 `validateLegs` 全收集。 |
| 11 PreBuy/GMGN 停用服务键集 | **保留校验**（JS 两引擎仍传集给 `loadStrategies`）；推荐冻结为 `richer-strategy` 常量：PreBuy 82（基线快照 + 捕获来源+哈希）、GMGN 28（含 GWP 18 键，即使服务停用），并提供 injection 以便未来 provider 覆盖；同时保留与 JS 的键集对拍测试防漂移。不要重写停用服务求值链。 |
| 12 byType id 列表版本绑定 | **注入参数 + 默认 SPT8 常量**（7 id 序）；错误消息使用运行时列表；fixture 锁 7 id 合法（含 `normal`）、未知 id 列出全部 7；主包只写 `low_cap/mid_cap`。注册表演化时 bump 常量。 |
| 13 模块版本解析异步/跨 crate | M1 只保留版本键校验 + 具体版本常量映射（基线 `FP183/CF1/AF3/BPF3/PT333` 由 provider 注入；`v1` 的 cheat/act/BP 值来自 ESM 题集，M1 不搬 ESM/Jev；若 fixture 需 v1 审计值，由 M3 题集常量 provider 提供或在 fixture 中仅锁键校验/用 v2 值录制）。 |
| 14 `resolvedAt` 时钟 | **注入 Clock/timestamp**，纯计算层不读墙钟；fixture 固定时间（`new Date(ts).toISOString()` 等价格式需与 JS Date 一致，建议 fixture 直接给固定 ISO 或注入自定时间源）。 |
| 15 三种 fail 方向 | **保留差异**：`evaluate` 异常向上传（Rust 返回 `Result` 或显式 panic 策略需选定并写进 API 文档；fixture 锁 JS TypeError 类名而非 V8 文案）、`evaluateCondition` catch→false+warn、`mayTrigger` catch→true。不要统一。 |
| 16 `tokenAddress` 未用与默认时间 | 接受省略 `_token_address`（或保留占位）；`now_ms` 必传（无隐式墙钟）；`evaluate_condition` 不读时钟。fixture 标注签名差异为 js-only。 |
| 17 日志格式/开关 | **不要求** Rust 输出同格式日志（对拍不比较 stdout）；保留可选 `LogSink`/no-op，关键错误消息走 Error Display。 |
| 18 `loadStrategies` 失败后部分状态 | 推荐 Rust `load_strategies` 返回 `Result` 且不暴露半初始化引擎（构造失败语义等价）；JS 半保留状态仅作为 fixture 记录（或标 `js-only`）。需 Lead 确认无调用方依赖部分状态（构造路径无）。 |
| 19 未知模块名双错误 | **保持双错误逐字且同序**（`modules.nope: 策略包 modules 携带未知模块名 ...` 后 `modules 携带未知模块名 ...`）；不去重；fixture 锁 SE-VL-014 全量 errors。 |
| 20 主包版本号 v185 | 编译期 fixture 以基线 commit `093732b3` 的 `PACK_DEFINITION`（22/40）为准；另把 182 库 v185 definition 快照入 `fixture-index.json` 大 fixture 供核对（本地无 DB 无法核对差异）；`strategyResolved.version` 属运行期 DB 字段，fixture 用 mock version。 |
| 21 组装层 leg `name` 差异 | **复刻两边差异**（live 固定模板丢弃包 name；backtest `s.name || 模板`）；`Strategy.name` 仅展示；fixture 两种组装输出都锁。统一需用户裁定。 |
| 22 `validateLegs` 不校验 stalled/cooldown/maxExec | **保持**：入库放行脏值、`loadStrategies` 静默归一 null 为 JS 现状（Q22 原文如此）；fixture 锁脏值经 loadStrategies → null/quirk；不在 validateLegs 新增校验。 |
| 23 `recheckCondition` 顺序差异 | **保持**：`loadStrategies` 步骤 11 在不分 action、normalize 前校验（FA 集 truthy 时 parse 裸抛；fa null 跳过）；`validateLegs` 仅在买腿 `sg.normalized != null` 后以 normalize 产物校验（并补 B-T2-5 消息模板）。fixture 两侧分别锁（含 501 字符/语法错/卖腿/fa null 四例）。 |
| 24 `getStrategyStatus` 未用参数 | 输出恒 5 键；Rust 可省参数或保留 `_token_address`/`_timestamp` 占位（兼容调用方）；与 `getStrategy` 缺失返回（`Option`，注意 B-T2-8 的 undefined/null 编码）一并记入 fixture 契约。 |

**新增建议登记为 Q25-Q28（供 Lead 决策，不阻断核心开工）：**
- Q25：`priority` 混合非数值排序能否在 Rust 与 V8 TimSort 逐位一致（B-T2-3）；若不保证，允许的 fixture 输入范围或 divergence。
- Q26：非有限数（`cumulativeLossLockPct` NaN/Inf、`priority` NaN）输出/输入的 fixture 编码与比较规则（配合 T1 OPEN-10）。
- Q27：`validate_legs`/`validate_pack` 键集参数是否强制非空（推荐强制，JS 恒取全量三集）；以及 PreBuy/GMGN 冻结常量的更新流程/单一真相源（Q11 细化）。
- Q28：`getStrategy` 缺省返回 `undefined` 与 Rust `Option::None`→`null` 的对拍编码约定。

---

## 6. 验收与 fixture 建议（研发前）

1. **先修 §3 的 8 项 blocking**，再由 JS oracle 在基线 `093732b3` 零 DB 录制全部 fixture；禁止手写推测期望（§5.5 原则正确）。
2. **主包 fixture**：直接把 `PACK_DEFINITION` 导出为 `main-pack-v185.json` + 录制 `resolveStrategyPack`（mock row）/`_buildStrategyConfig`/live-style 与 backtest-style 两种 `loadStrategies` 输出；`strategyResolved` 固定 `resolvedAt` 时钟；确认 22/40、disabledLegs、排序/cooldown、去抖分布（§2 已用本地 JS 预演，可直接比对）。
3. **fixture 增补**：
   - `synthetic-invalid.json`：修正 SE-RULE-029；拆分 SE-RULE-011（无 FA 集 vs FA 集）；所有 D 表显式携带 `keySets`；补 `signalGate.recheckCondition` 语法/长度/卖腿/`fa:null` 组合；补 validateLegs signalGate 四条消息；补 validateExperimentPointTypes 全错例。
   - `normalization.json`：§1.5 全矩阵 + Number 强转怪例 + `recheckCondition` 未 trim 原文 + 非有限数/undefined 编码。
   - `evaluate.json`：增补混合 priority 排序反例（`['5',3,'abc',1]`、`[3,NaN,1]`、`[null,2,NaN,1]`、`[true,'0',2,'abc',-1]`）；`getStrategy` 缺失编码改为 undefined/约定值；补 `getAllStrategiesStatus`（可选重复 id）。
   - `validate-legs-pack.json`：补 validatePack modules 未知模块双错误全量字符串、burstCooldown 五条精确消息、pointType 28 vs 29 消息差异。
   - `factor-key-sets.json`：FA 490/PreBuy 82/GMGN 28 基线快照 + 每键 accept + 跨集 reject（逐键录制）；务必不含 `gmgnRiskCovered` 于 FA 集。
4. **键集来源可追溯**：fixture 记录 PreBuy 82 键捕获（`PreBuyCheckService.getConditionFactorKeys()`）与 GMGN 28 键（`GMGN_CONDITION_FACTOR_KEYS` 含 `GWP_FACTOR_KEYS`）的基线 SHA/来源，Rust 常量与之逐键对拍。
5. **源码锁/单测**：Rust 单测覆盖 §5.7 清单，并加 `validate_legs` 聚合顺序、`loadStrategies` 首错即抛与半状态、`recheckCondition` 顺序/set 差异、`byType` 7 类型、全部 29 pointType 绑定、premise 条件（无 pointTypeModuleOn 不解析）。
6. **日志**：不比较 stdout/stderr；错误 Display 逐字一致。

---

## 7. 未决风险

- V8 `Array.sort` 对非传递 comparator（含 NaN priority）的行为与 Rust 稳定排序的等价性未验证（B-T2-3 修完需实际双语言对拍验证）。
- 非有限数/undefined 在 JSON fixture 与 `compare.cjs`/`compare.rs` 的表示（NaN 判不等；serde_json 非有限数限制）仍待 Lead 统一契约（与 T1 OPEN-10 关联）。
- PreBuy 82 键为运行时捕获产物、GMGN 28 键依赖 `GmgnWalletStatsService.GWP_FACTOR_KEYS`；冻结常量后若上游变化会漂移，需明确更新流程与基线对拍。
- 182 库现行主包 v185 与基线 `PACK_DEFINITION` 是否逐字一致本地无法核对（无 DB）；需在 182 fixture 录制时确认，避免用库行版本与仓库基线混用。
- `_test_narrative_trigger_condition` H5 基线既有红（与本 spec 无关）已在报告记录；不应视为本 spec 引入的失败原因，但也说明冻结层存在漂移测试。

---

## 附：本次关键最小反例与实测输出速查

- `validateLegs('buy',[{condition:'tradeCount >= 8',pointType:'nope'}])` → 列表 28 项（不含 normal）。
- `assertLegPointTypeBindings([{priority:5,pointType:'nope'}], true)` → `[pointType] 买腿[0]（P5）pointType 绑定非法 "nope"（须为注册表内非 normal 类型 id：.../early_sell_absorption_rebound/normal）`（29 项含 normal）。
- 买腿 `{sellDebounce:{minTicks:5}}` → `策略[L] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖）：该字段仅卖腿可配，拒绝启动`。
- 买腿 `{sellDebounce:'minTicks=5'}` → `策略[L] sellDebounce 必须是对象（键：minTicks/debounceMs/maxWaitMs），实际 "minTicks=5"（T109 卖腿确认去抖段），拒绝启动`。
- `priority` 输入 `['5',3,'abc',1]` → 排序 `1,3,'5','abc'`；`[3,NaN,1]` → 原序。
- `validateLegs` signalGate recheck：`'zzFake >= 1'` → `腿[0] signalGate.recheckCondition 未知因子: zzFake`；`'x >='` → `腿[0] signalGate.recheckCondition 语法错误: 期望右操作数`。
- `signalGate.recheckCondition:'x'.repeat(501)`：fa=null → `策略[L] signalGate.recheckCondition 超长（501 > 500 字符）（T117 信号源门链），拒绝启动`；fa=Set(['x','y']) → `期望比较运算符`。
- `getStrategy('missing')` → `undefined`（`===null` 为 false）。
- `validateExperimentPointTypes({active:{}}, {})` → 2 条错（主校验 + 无消费点）；`validateExperimentPointTypes(null,{modules:{pointType:'v1'}})` → `{valid:true, errors:[]}`。
- `FA.getFactorKeys()` 无 `gmgnRiskCovered`；PreBuy/GMGN 集有。
- 主干排序/主包 fixture 实测见 §0.2/§2（与 spec 一致，无需改动）。
