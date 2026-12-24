# M1-T4h 实现规格：richer-fa 注入投影与停用模块耦合（67 键）

- 编制：rm-js-archaeologist（2026-12-24）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；`git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/cheat-grade.js src/market-analysis/holder-concentration-factor.js` 为空（编制时 HEAD `77bacfed`；QA 预审时工作区 HEAD `7bc8860c`；所列基线文件未变）
- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`（12,349 行；源 sha256 `46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f`）
- 关联常量/纯函数源：
  - `/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/cheat-grade.js`（sha256 `1b305b4c37ce4729e0523b176f983fb88cd3faada5b9c79daec358946c6387bd`，FA 仅取 `CHEAT_LEVEL_SCORES`）
  - `/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/holder-concentration-factor.js`（sha256 `1a88f1d2882588f6576347f0b26948aaa2f1dfc6fe4f87afea2f359f0471a227`）
- 上游计划：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`（§2.5 / §4.F7 / §5.1–5.2 / §6 T4h / §9 / §11）
- 依赖裁定：`docs/rust-migration/design/crate-dependency-adjudication.md`（§2 #4/#15、§3.3；`CHEAT_LEVEL_SCORES` 归 `richer-core`，`holder-concentration-factor` 归 `richer-fa` 私有模块）
- 已落盘前置 core：`docs/rust-migration/specs/richer-core/fa-shared-constants.md` §6（`cheat_level_scores`）与 §10（`holder-concentration-factor` 精确值/judge 表）
- 本片键集：**67 键**，排序键清单 sha256 = `8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00`（已实测，见 §0.1）
- 审阅边界：本 spec 只读 JS，不改任何 JS/Rust 代码；所有数值/行为均由本地零 DB 零网络 Node 探针实测（见 §0）。

---

## 0. 结论摘要与实测记录

### 0.1 键集、哈希与覆盖（Node 实测）

| 探针 | 实测结果 |
|---|---|
| §1.1 清单 67 键解析 | 67 键、去重 67（无多无少） |
| 67 键排序后 `sha256(sorted.join("\n"))` | `8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00`（与 plan §5.1 一致） |
| `new FourMemeFactorAggregator({}).getFactorKeys()` | 490 键，sha256 `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`（与 plan 全量一致） |
| 67 键 ⊆ `getFactorKeys()` | 是（0 缺） |
| 67 键 ⊆ `pointtype-arm-matrix.json.factorKeys.keys` | 是（67/67） |
| 全量路径 `buildFactorMap` 输出中 67 键 own-property 存在 | 67/67（`hasOwnProperty` 恒真；无键缺席） |
| 空态（仅 `registerToken`，无 tick）默认值 | 5 键为 `0`（`cheatBlocked`/`cheatStrongbackerLike`/`cheatUnhealthyGrades`/`narrativeRetryDue`/`narrativeRounds`），其余 **62 键全 `null`**；与有 tick 无注入态逐键相同 |
| `buildTriggerFactorMap(token, now, ['cheatGrade'])`（完整路径带 neededKeys） | T4h 67 键 **67/67 全在场**（投影块不使用 `_need`；不按 neededKeys 裁剪） |
| `buildTriggerFactorMap(token, now, ['age'])`（未持仓 → 子集快路径） | 返回仅请求键（1 键）；T4h 键 0 个在场 |
| `_SUBSET_FAST_KEY_LIST`(176) / `_TRIGGER_CHEAP_KEY_LIST`(108) ∩ T4h 67 键 | 均 0 键（T4h 键只走完整路径；子集路径仅保留 cheat anchor 推进副作用，见 §4.6） |
| `getFactorKeys()`（空实例探针）收键 | 67/67 在探针键集内 |

> 复算键哈希命令（键清单逐字复制 §1.1；零 DB 零网络）：
> ```bash
> node -e 'const c=require("crypto");const K=[/* 复制 §1.2 的 67 键 */];console.log(K.length,c.createHash("sha256").update([...K].sort().join("\n")).digest("hex"))'
> # 实测输出：67 8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00
> ```

### 0.2 关键行为探针记录（可复现，全部 0 DB / 0 网络）

以下探针均用 `require('./src/services/FourMemeFactorAggregator')` 直接实例化，`logger={info(){},warn(){},error(){}}`，业务时钟固定 `T0=1700000000000`：

| # | 探针（命令/操作） | 实测结果（写入 §5 数值例） |
|---|---|---|
| P1 | 默认快照：`fa.registerToken('0xdef',{createdAtMs:T0,totalSupply:1e9}); fa.buildFactorMap('0xdef',T0+60000)` | 67 键：62 null + 5 个 0（§5.1） |
| P2 | 叙事注入 `{rating:2,rounds:1,completedAt:T0+1500,accountOnly:false,corpusEmpty:false,inFlight:false,category:'project',superIp:1,recognizedEntitySlogan:0}` → `buildFactorMap(addr,T0+2000)` | `narrativeRating=2, narrativeRounds=1, narrativeCategory='project', narrativeSuperIp=1, narrativeSuperIpSlogan=0, narrativeRetryDue=0`（§5.2） |
| P3 | 叙事 retryDue 边界：`{rating:1,rounds:2,completedAt:T0,accountOnly:true,inFlight:false}` at `T0+9999` / `T0+10000` | `0` / `1`（`>=` 含等）；corpusEmpty 臂 rounds=9 at +9999/+10000 → `0` / `1`；双臂同真 rounds=3 → `0`（accountOnly 臂优先） |
| P4 | `setNarrativeFactorConfig({intervalMs:Infinity,maxAnalyses:0,noCorpusIntervalMs:Infinity,noCorpusMaxAnalyses:0})` → rating=1/rounds=0 在 `+1e9` | `narrativeRetryDue=0`（回测锁死） |
| P5 | `issuerAccountState`: `{state:'active'}` / `'deleted'` / `'tweets_gone'` / `'unknown'` / `{state:null}` / `{}` / `'deleted'`(非对象 truthy 快照) | `'active'`/`'deleted'`/`'tweets_gone'`/`null`/`null`/`undefined`/`undefined`（getter 对 unknown 保留原值） |
| P6 | （跨切片，归 **T4d**）`_gmgnEntryOverrides` / `gmgnEntry*` 5 键投影 / `set/get/clearGmgnEntryFactors` | **不在 T4h 实现/对拍范围**；口径、默认值与探针结果见 `M1-T4d-spec.md`（T4h 不重写、不双份、不录这 5 键 fixture/op） |
| P7 | 作弊 L1（`_test_cheat_gate_engine` 典型 LV/AN，见 §5.4） | 45+ 键逐键值见 §5.4；`cheatGrade='unhealthy'→1`、`cheatBlocked(false)→0`、`cheatSameBlockBuyWave=3`、`preCheatResult='unhealthy'` |
| P8 | `cheat` 退化：`{}` / `{grade:'healthy'}` / `{grade:'bogus'}` / `{grade:'cheat',blocked:true,unhealthyGrades:3,strongbackerLike:1}` / `{blocked:1}` / `{strongbackerLike:true}` | `{}`→cheatGrade null/unhealthyGrades 0/blocked 0/strongbackerLike 0/其余 null；`'healthy'`→0、preCheatResult `'healthy'`；`'bogus'`→cheatGrade null 但 preCheatResult `'bogus'`；cheat→2/3/1/1；`blocked:1`→cheatBlocked **0**（严格 `===true`）；`strongbackerLike:true`→0（严格 `===1`） |
| P9 | `bpHolderConcentration`（AN：posHolderCount 23/top1 53.4/前二 76.1/前三 78.5，vsLaunch=+60 / 换票 +5） | `3`（monopoly_sat）/ `2`（price_exempt，level 3→2）；`anchors:{}`→null；`anchors:{posHolderCount:2,top1HoldCircPct:95,buyerWalletCount:12}` at vsLaunch null → `3`（solo_control） |
| P10 | 锚轨迹（CD381，fourmeme 常量 `FM=4496173469e-18`）：无锚 +60 → `mark(60)` → tick +8 → tick +60 → `mark(60)` → `mark(null)` → 清锚 | `null` → `0` → `1`（min=8）→ `1`（min 只减不增）→ `0`（重锚复位）→ `0`（min 由首个可靠价 60 接管）→ `null`；`mark(10)` → `1`（`<=10` 含等）；`mark(10.000001)` → `0`；`mark(-3)` 存 -3 ≤10 → `1` |
| P11 | 锚 API 退化：`mark('',5)` / `mark(null,5)` / `mark(0,5)` → false；`mark(123,5)` → **true**（存 key `'123'`）；`mark('0xAbC',60)` 后 `get('0xAbC')`/`get('0xabc')`；大写 token state 构建 | `mark('',5)=false`、`mark(null,5)=false`、`mark(0,5)=false`；`mark(123,5)=true` 且 `get('123')={minVsLaunch:5}`；`get` 两种大小写均返回 `{minVsLaunch:60}`；**大写 state `0xAbC`/`0xRL` 构建查锚恒 miss**（`priceBackToAlmostLaunch=null`） |
| P12 | `factorPreBuy`: `{blocked:1,reason:'fam_holding_thin'}` / `{blocked:0,reason:null}` / `{}` / `{reason:'x'}` / `{blocked:false,reason:''}` | `1/'fam_holding_thin'` / `0/null` / **undefined/undefined（own-property 存在）** / `undefined/'x'` / `false/''` |
| P13 | 跨实例共享与覆盖：fa1/fa2 共用模块级 Map；`setCheatFactors(addr,{grade:'cheat',blocked:true})` → fa2 见 2；二次 `{grade:'healthy'}` 整包替换 → 0/unhealthyGrades 0；clear 后 fa1 见 null；`clearCheatFactors('0xnone')`=false | 共享成立；整包替换；clear 返回 bool；`set*( '', ...)` 全 false、`get*` 未知 token null、`clear*` 未知 false（T4h 四组快照 API 矩阵一致；`gmgnEntry` 3 API 归 T4d 另测） |
| P14 | prune 与复流：set narrative rating=3 + mark(60) → prune 旧 state → build null → 重新 register → build | 旧 state build 返回 null；re-register 后仍得 `narrativeRating=3`、anchor `{minVsLaunch:60}`、`priceBackToAlmostLaunch=0`（**override 不随 prune/清空**） |
| P15 | 叙事畸形值：`rounds:null` / `rounds:undefined` / `rounds:''` / `rounds:false` / `rating:'1'` / `inFlight:null` / `inFlight:0` | retryDue：`1` / `0` / `1` / `1` / `0` / `1` / `1`；`rounds:null` 输出 0、`''` 输出 `''`、`false` 输出 `false`（`??` 只兜 null/undefined） |
| P16 | `narrativeRetryDue` 配置：`setNarrativeFactorConfig({intervalMs:0.5})` | 接受（非整数正数），`completedAt=T0` 在 `T0` → 0、`T0+1` → 1；`{intervalMs:0,maxAnalyses:-1}`、`{intervalMs:NaN,maxAnalyses:1.5}`、`{intervalMs:'x'}` 均被拒（现值不变）；`getNarrativeFactorDefaults()` 返回副本（外部改写无效） |
| P17 | 模板/原型 quirk：`setCheatFactors(addr,{grade:'__proto__'})` / `'constructor'` / `'toString'` | JS `_CHEAT_LEVEL_SCORES.grade[g]` 走原型链：`__proto__` → `{}`（输出对象）、`constructor`/`toString` → 函数（JSON 序列化丢键）；**规范/迁移口径见 OPEN-Q1（仅 canonical 三档映射，非 canonical 记 jsOnly）** |

### 0.3 与 plan / 其它切片的关键偏差与已裁定项（详 §1.4/§9.1）

1. **T4h 实际投影块 ≠ plan 行号 11806–12088 全段**：叙事块起于 **11766**（plan 写 11806）；11806–11816 是 T402/HOLDER_HISTORY（T4c/T4e）；**12067–12086 是 T4g 的 `mmShapeBrokenSec`/`mmShapeBrokenStrictSec`/`secSinceOrganicShape`**。T4h 实际实现为 **11766–11804 + 11818–11832 + 11858–12065**；其中 **11834–11856 是 `gmgnEntry*` 5 键顺序槽（归 T4d 单一实现）**，T4h 不实现。
2. **跨切片键所有权（Lead 已裁定）**：`gmgnEntry*` 5 键投影/默认/静态 API 归 **T4d 单一实现**；T4h **排除这 5 键**（不重写、不双份、不在 T4h 67 键/fixtures/ops 中），仅在顺序槽 11834–11856 引用 T4d 投影/输出（§1.4）。`priceBackToAlmostLaunch` 归 **T4b**（T4b r3：实现锚 API+helper，helper 返回 integer `0|1|null`）；T4h 只做 full build 集成（`fa-t4h-cheat-anchor-001`，§1.4/§4.6）。
3. **plan "cheat 59 键" 构成**：56 个 `cheat*` + `preCheatResult` + `priceBackToAlmostLaunch` + `bpHolderConcentration` = 59；T4h 67 键 = 59 − `priceBack`(T4b) + 叙事 6 + `issuerAccountState` 1 + FP 2。
4. **plan "cheatAbnormalBehaviorRatio 恒 null" 不精确**：JS 是 `_lv.abnormalBehavior ?? null` 透传；当前 writer `levelsFromObservation` 已删该键 → 生产恒 null，但旧快照/`_test_cheat_gate_engine` 的 LV 携带 `abnormalBehavior:2` 时输出 **2**（探针/测试均证）。`cheatBurstSpikeConcentration` 同理（`levels.burstSpikeConcentration` 透传）。**须按 JS 透传实现**。
5. **plan "CHEAT_LEVEL_SCORES 映射键" 易误读**：FA 投影仅对 `cheatGrade` 查 `_CHEAT_LEVEL_SCORES.grade`；16 个题档键是 `levels.* ?? null` **数值原样透传**（字符串/非数值也原样），FA 不做 `scoreLevel` 字符串映射（那在 `cheat-grade.js` L339/L354，M3 迁）。
6. **`ALMOST_LAUNCH_PCT` 注释 vs 代码**：CD381 注释写 `=20`（L12033），代码常量 **10**（L1128）；以 **10** 为准（`<=10` 含等）。
7. **gmgnEntry（归 T4d，参考）**：`gmgnEntry*` 5 键及其 `unknown`/缺字段/默认语义全部归 `M1-T4d-spec.md`；T4h 不实现、不投影、不设默认、不录该 5 键 fixture（详见 §1.3/§4.4）。
8. **plan T4h 测试清单 5 个文件误列/归属**：`_test_gmgn_entry_check.cjs`（B 段 5 键投影归 **T4d**，T4h 不重放/不实现）、`_test_cheat_crew_roster.cjs`（`cheatCrew*` 属 T4d）、`_test_high_hold_gate_arms.cjs`、`_test_qhlt_filter_arms.cjs`、`_test_dust_padded_crowd_arm.cjs` 对 67 键 **0 提及/0 值断言**；`_test_cheat_detection_service.cjs` 仅间接提到两个退役键。准确锚见 §7.5。
9. **测试覆盖缺口**：19 个键在任何现有测试中**无值断言**（§7.5）；`_test_fourmeme_fa_factors.cjs` 对 67 键仅白名单提及，且依赖 `git show 7cbbdee`。Rust fixtures 必须补齐。

---

## 1. 范围与切片边界

### 1.1 本片实现的方法 / 常量 / 行号（JS 基线）

| 区域 | JS 行号 | 说明 |
|---|---|---|
| 模块级 override 声明 | 1095–1128 | `_narrativeFactorOverrides`(1095)、`_NARRATIVE_FACTOR_DEFAULTS`(1100)、`_narrativeFactorConfig`(1101)、`_accountHealthOverrides`(1105)、`_gmgnEntryOverrides`(1110，**归 T4d 实现**)、`_cheatFactorOverrides`(1114)、`_cheatGatePriceAnchor`(1120)、`_factorPreBuyOverrides`(1124)、`ALMOST_LAUNCH_PCT=10`(1128) |
| `_CHEAT_LEVEL_SCORES` 导入 | 86 | `require('../market-analysis/cheat-grade').CHEAT_LEVEL_SCORES` |
| `_buildFactorMap` 叙事投影 | 11766–11804（代码块 11775–11804） | 6 键 + `narrativeRetryDue` 公式 |
| `_buildFactorMap` 账号复检投影 | 11818–11832（代码块 11825–11832） | `issuerAccountState` |
| `_buildFactorMap` GMGN 进场投影 | 11834–11856（代码块 11845–11856） | **归 T4d 单一实现（跨切片顺序槽）**；T4h 不实现/不重写，仅保持 11845–11856 位置并引用 T4d 投影/输出（§4.4） |
| `_buildFactorMap` 作弊投影 | 11858–12026（代码块 11906–12026） | 56 键（grade 3 + codeLevels 2 + level 16 + anchor 34 + strongbackerLike 1）+ `bpHolderConcentration` |
| `_buildFactorMap` CD381 双键 | 12028–12052（代码块 12037–12052） | `preCheatResult` + `priceBackToAlmostLaunch`（跨切片键） |
| `_buildFactorMap` FP 投影 | 12054–12065（代码块 12060–12065） | `factorPreBuyBlocked`/`factorPreBuyReason` |
| （不属于 T4h，但必须保持顺序）T4g 尾三键 | 12067–12086 | `mmShapeBrokenSec`/`mmShapeBrokenStrictSec`/`secSinceOrganicShape`；T4h 必须在其**之前**执行 |
| 静态 API | 12091–12299（方法体 12108–12295；12091 为注释起，12299 为静态挂载行） | 20 个 static 方法：T4h 实现 14（4 快照通道×3 + config 2）；锚 API 3 归 T4b；`gmgnEntry` API 3 归 T4d（§3.2） |
| 动态 `require` | 11980 | 每次 build 内 lazy `require('../market-analysis/holder-concentration-factor').judgeHolderConcentration`（Rust 改为静态依赖 core/私有模块，无 DB/网络） |

> `plan §5.3` 的"反证/弱覆盖"对 T4h 的实测细化见 §7.5。

### 1.2 T4h 67 键逐键清单（固定编号 = plan §5.2 顺序；`sliceKeySha256` 按排序后计算）

**条件串列代码约定**（`是否进条件串`，证据仅来自仓库/测试/文档；DB `strategy_library` 最新版为生产真相源，本地不可连 DB 核全量）：
- `RC`：现行主包 `signalGate.recheckCondition`（`docs/当前最优买卖策略.md` L288/651/719：`preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1` / `priceBackToAlmostLaunch == 1`）
- `CC`：`cheatCheckCondition` 示例/校验（`_test_cheat_gate_engine`、`_test_strategy_library_validate_legs` 等）
- `NAR`：C84/叙事触发与买条件键（tests/注释：`narrativeRating == 2 OR == 3`、`narrativeRetryDue == 1`、`narrativeCategory` GMGN  issuer 门、superIp/Slogan `== 1`）
- `SELL`：账号健康卖臂条件（`_test_fa_issuer_account_state` C：`issuerAccountState == 'deleted' OR == 'tweets_gone'`）
- `OBS`：可进条件串（FA 因子域全量可引用；注释"投影键可进条件串"），但属观察/门侧 snapshot 消费，仓库无引用证据
- `OBS*`：纯观察（注释明示 grade 零消费：`cheatStrongbackerLike`）
- `B`：观察键（`holder-concentration-factor.js` 注释"条件串可直接引用"；chip gate 停用中零门消费）
- `FP-OBS`：FP 投影观察/审计键（无引用证据）
- `NR-OBS`：叙事快照观察键（无引用证据）

**通道/停用投影列**：全部 67 键均属**停用服务/组件投影**（叙事引擎、AccountHealthMonitor、GmgnEntryCheckService、CheatCheckService/Jev、FP 因子门均 Gate 0 不迁，生产由引擎/回测注入 snapshot → FA 纯投影）；`bpHolderConcentration` 是 cheat snapshot 派生；`priceBackToAlmostLaunch`（跨切片）是 FA 内部锚状态（非 snapshot 投影，见 §4.6）。

| # | 键 | 输出类型（规范） | 无注入默认 | 公式 / 来源（JS L11775–12065） | 通道 / 停用投影 | 条件串 |
|---|---|---|---|---|---|---|
| 1 | `cheatAbnormalBehaviorRatio` | number\|null | null | `_lv.abnormalBehavior ?? null`；当前 writer 已删该键→实际 null（旧快照透传） | 作弊 / 是（cheat） | OBS |
| 2 | `cheatActivityLevel` | number\|null | null | `_lv.activityLevel ?? null` | 作弊 / 是（cheat） | OBS |
| 3 | `cheatAmountTiering` | number\|null | null | `_lv.amountTiering ?? null` | 作弊 / 是（cheat） | OBS |
| 4 | `cheatAnchorBuySellRatio` | number\|null | null | `_an.anchorBuySellRatio ?? null` | 作弊 / 是（cheat） | OBS |
| 5 | `cheatBlocked` | 0\|1 | 0 | `_cg && _cg.blocked === true ? 1 : 0` | 作弊 / 是（cheat） | OBS |
| 6 | `cheatBundledDominance` | number\|null | null | `_lv.bundledDominance ?? null`；当前 writer 缺键→实际 null | 作弊 / 是（cheat） | OBS |
| 7 | `cheatBurstMaxGapSec` | number\|null | null | `_an.burstMaxGapSec ?? null` | 作弊 / 是（cheat） | OBS |
| 8 | `cheatBurstSpikeConcentration` | number\|null | null | `_lv.burstSpikeConcentration ?? null`；题退役当前 writer 缺席→实际 null（旧快照透传） | 作弊 / 是（cheat） | OBS |
| 9 | `cheatBurstWaveBuyBnb` | number\|null | null | `_an.burstWaveBuyBnb ?? null` | 作弊 / 是（cheat） | OBS |
| 10 | `cheatBurstWaveWallets` | number\|null | null | `_an.burstWaveWallets ?? null` | 作弊 / 是（cheat） | OBS |
| 11 | `cheatBuyerWalletCount` | number\|null | null | `_an.buyerWalletCount ?? null` | 作弊 / 是（cheat） | OBS |
| 12 | `cheatClusterHoldSupplyPct` | number\|null | null | `_an.clusterHoldSupplyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 13 | `cheatCoordinatedSellBack` | number\|null | null | `_lv.coordinatedSellBack ?? null` | 作弊 / 是（cheat） | OBS |
| 14 | `cheatCreatorFrontRun` | number\|null | null | `_lv.creatorFrontRun ?? null`；当前 writer 缺键→实际 null | 作弊 / 是（cheat） | OBS |
| 15 | `cheatCreatorPeakHoldSupplyPct` | number\|null | null | `_an.creatorPeakHoldSupplyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 16 | `cheatEqualAmountSplit` | number\|null | null | `_lv.equalAmountSplit ?? null` | 作弊 / 是（cheat） | OBS |
| 17 | `cheatEqualBandHoldCircPct` | number\|null | null | `_an.equalBandHoldCircPct ?? null` | 作弊 / 是（cheat） | OBS |
| 18 | `cheatEqualBandHoldPct` | number\|null | null | `_an.equalBandHoldPct ?? null` | 作弊 / 是（cheat） | OBS |
| 19 | `cheatExactEqualBlockBuyPct` | number\|null | null | `_an.exactEqualBlockBuyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 20 | `cheatGrade` | 0\|1\|2\|null | null | `_CHEAT_LEVEL_SCORES.grade[_cg.grade] ?? null`（仅 healthy/unhealthy/cheat） | 作弊 / 是（cheat） | CC |
| 21 | `cheatHoldingsBalance` | number\|null | null | `_lv.holdingsBalance ?? null`；题退役当前 writer 缺席→实际 null | 作弊 / 是（cheat） | OBS |
| 22 | `cheatInsiderSellBuyPct` | number\|null | null | `_an.insiderSellBuyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 23 | `cheatInsiderSellPct` | number\|null | null | `_an.insiderSellPct ?? null` | 作弊 / 是（cheat） | OBS |
| 24 | `cheatInsiderSellWallets` | number\|null | null | `_an.insiderSellWallets ?? null` | 作弊 / 是（cheat） | OBS |
| 25 | `cheatInsiderSupplyCodeLevel` | number\|null | null | `_cg.codeLevels && _cg.codeLevels.insiderSupplySell ? (_cg.codeLevels.insiderSupplySell.level ?? null) : null` | 作弊 / 是（cheat） | OBS |
| 26 | `cheatInsiderSupplySell` | number\|null | null | `_lv.insiderSupplySell ?? null` | 作弊 / 是（cheat） | OBS |
| 27 | `cheatMaxBlockBuyCount` | number\|null | null | `_an.maxBlockBuyCount ?? null` | 作弊 / 是（cheat） | OBS |
| 28 | `cheatMaxBlockBuyPct` | number\|null | null | `_an.maxBlockBuyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 29 | `cheatMaxBlockPreGapSec` | number\|null | null | `_an.maxBlockPreGapSec ?? null` | 作弊 / 是（cheat） | OBS |
| 30 | `cheatNoBuySellPct` | number\|null | null | `_an.noBuySellPct ?? null` | 作弊 / 是（cheat） | OBS |
| 31 | `cheatNoBuySellVolumePctExCreator` | number\|null | null | `_an.noBuySellVolumePctExCreator ?? null` | 作弊 / 是（cheat） | OBS |
| 32 | `cheatNoBuySellWalletsExCreator` | number\|null | null | `_an.noBuySellWalletsExCreator ?? null` | 作弊 / 是（cheat） | OBS |
| 33 | `cheatRouterEntryBuyPct` | number\|null | null | `_an.routerEntryBuyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 34 | `cheatSameAmountWalletPct` | number\|null | null | `_an.sameAmountWalletPct ?? null` | 作弊 / 是（cheat） | OBS |
| 35 | `cheatSameBlockBuyWave` | number\|null | null | `_lv.sameBlockBuyWave ?? null` | 作弊 / 是（cheat） | OBS |
| 36 | `cheatSameBlockHoldCircPct` | number\|null | null | `_an.sameBlockHoldCircPct ?? null` | 作弊 / 是（cheat） | OBS |
| 37 | `cheatSameBlockHoldPct` | number\|null | null | `_an.sameBlockHoldPct ?? null` | 作弊 / 是（cheat） | OBS |
| 38 | `cheatSellDispersion` | number\|null | null | `_lv.sellDispersion ?? null` | 作弊 / 是（cheat） | OBS |
| 39 | `cheatSlowGrindPump` | number\|null | null | `_lv.slowGrindPump ?? null` | 作弊 / 是（cheat） | OBS |
| 40 | `cheatSpikeBuyPctInBurst` | number\|null | null | `_an.spikeBuyPctInBurst ?? null` | 作弊 / 是（cheat） | OBS |
| 41 | `cheatSpikeHoldPctAll` | number\|null | null | `_an.spikeHoldPctAll ?? null` | 作弊 / 是（cheat） | OBS |
| 42 | `cheatStallBurstWave` | number\|null | null | `_lv.stallBurstWave ?? null` | 作弊 / 是（cheat） | OBS |
| 43 | `cheatStrongBackerPressure` | number\|null | null | `_lv.strongBackerPressure ?? null`；当前 writer 缺键→实际 null | 作弊 / 是（cheat） | OBS |
| 44 | `cheatStrongbackerLike` | 0\|1 | 0 | `_cg && _cg.strongbackerLike === 1 ? 1 : 0` | 作弊 / 是（cheat） | OBS* |
| 45 | `cheatT1PlusClusterSupplyPct` | number\|null | null | `_an.t1PlusClusterSupplyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 46 | `cheatTop1HoldCircPct` | number\|null | null | `_an.top1HoldCircPct ?? null` | 作弊 / 是（cheat） | OBS |
| 47 | `cheatTop1HoldSupplyPct` | number\|null | null | `_an.top1HoldSupplyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 48 | `cheatTop1Top2FirstBuyGapSec` | number\|null | null | `_an.top1Top2FirstBuyGapSec ?? null` | 作弊 / 是（cheat） | OBS |
| 49 | `cheatTop1Top2HoldSupplyPct` | number\|null | null | `_an.top1Top2HoldSupplyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 50 | `cheatTop2HoldSupplyPct` | number\|null | null | `_an.top2HoldSupplyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 51 | `cheatUnhealthyGrades` | number | 0 | `_cg ? (_cg.unhealthyGrades ?? 0) : 0` | 作弊 / 是（cheat） | OBS |
| 52 | `cheatWashPair` | number\|null | null | `_lv.washPair ?? null` | 作弊 / 是（cheat） | OBS |
| 53 | `cheatWashPairBuyPct` | number\|null | null | `_an.washPairBuyPct ?? null` | 作弊 / 是（cheat） | OBS |
| 54 | `cheatWashPairCodeLevel` | number\|null | null | `_cg.codeLevels && _cg.codeLevels.washPair ? (_cg.codeLevels.washPair.level ?? null) : null` | 作弊 / 是（cheat） | OBS |
| 55 | `cheatWashPairCount` | number\|null | null | `_an.washPairCount ?? null` | 作弊 / 是（cheat） | OBS |
| 56 | `cheatWashPairSellPct` | number\|null | null | `_an.washPairSellPct ?? null` | 作弊 / 是（cheat） | OBS |
| 57 | `preCheatResult` | string\|null | null | `_cgPc && _cgPc.grade ? _cgPc.grade : null`（truthy 判定，未知字符串原样透传） | 作弊 / 是（cheat） | RC |
| 58 | `bpHolderConcentration` | 0\|1\|2\|3\|null | null | `_an ? judgeHolderConcentration({7 锚 ?? null}, currentVsLaunchPct ?? null).level : null` | 作弊派生 / 是（cheat snapshot 派生） | B |
| 59 | `factorPreBuyBlocked` | 0\|1\|null\|undefined（缺字段/非对象 truthy→own-property undefined） | null | `_fp ? _fp.blocked : null`（快照在场但缺字段→undefined） | FP 门 / 是（FP 门） | FP-OBS |
| 60 | `factorPreBuyReason` | string\|null\|undefined（缺字段/非对象 truthy→own-property undefined） | null | `_fp ? _fp.reason : null`（快照在场但缺字段→undefined） | FP 门 / 是（FP 门） | FP-OBS |
| 61 | `narrativeCategory` | string\|null | null | `_nar ? (_nar.category ?? null) : null` | 叙事 / 是（叙事） | NAR |
| 62 | `narrativeRating` | 1\|2\|3\|9\|null | null | `_nar ? (_nar.rating ?? null) : null` | 叙事 / 是（叙事） | NAR |
| 63 | `narrativeRetryDue` | 0\|1 | 0 | §4.2 六合取公式（`now` = build 入参） | 叙事 / 是（叙事） | NAR |
| 64 | `narrativeRounds` | number | 0 | `_nar ? (_nar.rounds ?? 0) : 0` | 叙事 / 是（叙事） | NR-OBS |
| 65 | `narrativeSuperIp` | 0\|1\|null | null | `_nar ? (_nar.superIp ?? null) : null` | 叙事 / 是（叙事） | NAR |
| 66 | `narrativeSuperIpSlogan` | 0\|1\|null | null | `_nar ? (_nar.recognizedEntitySlogan ?? null) : null` | 叙事 / 是（叙事） | NAR |
| 67 | `issuerAccountState` | 'active'\|'deleted'\|'tweets_gone'\|null | null | `_ah && _ah.state !== 'unknown' ? _ah.state : null`（unknown→null） | 账号复检 / 是（账号） | SELL |

> 说明 A：`_cg`/`_lv`/`_an` 别名定义见 §4.5：`_cg = 快照 truthy ? 快照 : null`；`_lv = _cg && _cg.levels ? _cg.levels : null`；`_an = _cg && _cg.anchors ? _cg.anchors : null`。16 个题档键仅受 `_lv` truthy 控制；34 个锚键与 `bpHolderConcentration` 仅受 `_an` truthy 控制；`codeLevels` 两键仅受 `_cg.codeLevels.<sub>` truthy 控制。
> 说明 B：当前 writer `levelsFromObservation`（`cheat-grade.js` L362–379）只产出 10 个 levels 键：`equalAmountSplit, coordinatedSellBack, sellDispersion, stallBurstWave, amountTiering, sameBlockBuyWave, insiderSupplySell, slowGrindPump, washPair, activityLevel`；其余 6 个 level 输出键（`cheatAbnormalBehaviorRatio, cheatBundledDominance, cheatBurstSpikeConcentration, cheatCreatorFrontRun, cheatHoldingsBalance, cheatStrongBackerPressure`）在当前 writer 缺席 → 生产 `null`，仅旧快照/手工快照透传（§0.2 P7/P8 与 `_test_cheat_gate_engine` D 的 LV 手工带全 16 键）。
> 说明 C：`cheatGrade` 是唯一做数值映射的键；53 个档位/锚/代码档/SB1 键全部**原样透传** `?? null` / 严格判定，不得在 FA 再做 `CHEAT_LEVEL_SCORES.level` 映射（否则 `levels` 携带字符串的 JS 行为不一致）。
> 说明 D：`bpHolderConcentration` 输入中 `_an.posHolderCount`、`_an.top1Top2HoldCircPct`、`_an.top3HoldCircPct` **只消费、不发射为 FA 键**（历史 `cheatPosHolderCount/cheatTop1Top2HoldCircPct/cheatTop3HoldCircPct` 已删，见台账 7834；不得因规格重加）。
> 说明 E：`cheatFamousDominancePct`/`cheatFamousDominance`/`cheatRealParticipation` 已退役且不在 490 键/本片清单；FactorBuilder 中残留的透传字段 `cheatFamousDominance*` 恒取旧信号 null，不应在 FA 发射。

### 1.3 本片**不实现**但必须对接的跨切片键/块

| 项 | 归属 | 与 T4h 的接口 |
|---|---|---|
| `gmgnEntryChecked/Present/SmartWallets/WhaleWallets/RenownedWallets`（5 键） | **T4d 单一实现**（Lead 已裁定；`M1-T4d-spec.md`：`_gmgnEntryOverrides` Map、`set/get/clearGmgnEntryFactors`、5 键投影/默认/测试锚） | **T4h 排除这 5 键**：不实现投影/API/默认值、不重写/不双份、不在 T4h 67 键/哈希/fixtures/ops 中；JS L11834–11856 为 issuer 与 cheat 间的顺序槽，T4h `factor_map.rs` 在该槽调用 T4d 投影（或由 T4d 同序填键），不得漏调/复制；`fa-t4h-gmgnentry-001` 取消，归 T4d fixture 覆盖 |
| `priceBackToAlmostLaunch`（1 键）+ `_cheatGatePriceAnchor` + `markCheatGateEvaluated/getCheatGatePriceAnchor/clearCheatGatePriceAnchor` | 键清单属 **T4b**（82 键列表）；**T4b r3 分片**（`M1-T4b-spec.md` §5.15 已更新）：T4b 实现锚 API + 纯 helper `compute_price_back_to_almost_launch(vs_launch: Option<f64>, token: &str, anchors: &mut ...) -> Option<i64>`，返回键域 integer `0|1|null`；`fa-t4b-priceback-001` 锁默认 null/锚 API/JS 可达 null/helper 0/1 | **T4h 只做 full build 集成**：在 L12037–12052 调用 T4b 同一 helper/锚状态（含 min 写副作用），不另实现锚/helper/不复制公式；`fa-t4h-cheat-anchor-001`（T4c `currentVsLaunchPct` 接线后）验收 full build 级 0/1 与 min 推进；两份验收各自必过 |
| `mmShapeBrokenSec`/`mmShapeBrokenStrictSec`/`secSinceOrganicShape` | **T4g**（L12067–12086） | T4h 必须在它们之前执行；不得在 T4h 发射/推进其状态 |
| `currentVsLaunchPct`（T4c 键） | **T4c** | T4h 读 `factors.currentVsLaunchPct` 作为 `bpHolderConcentration` 第二参（`?? null`）与 `priceBack` 的 `_vsL`；T4h 不起算该键 |
| `_buildSubsetFactorMap` 锚推进副作用（L9305–9328） | **T4i**（子集快路径） | 子集路径不发 `priceBackToAlmostLaunch` 键，但若 `state.tokenAddress` 命中锚（raw 大小写）仍会更新 `anchor.minVsLaunch`；T4i 必须保持该副作用（§4.6） |
| `state.tokenAddress`/`_positions` 等 token 状态 | T4a/T4f | T4h 不新增/不写 `TokenState` 字段；T4h 集成只能经 T4b helper 触发 `_cheatGatePriceAnchor[...].minVsLaunch` 更新，不得改其它 shared 字段 |
| `tweetAuthorType`(恒 0)、`dataCollectionRound` | T4a（§5.2 已归 T4a） | 叙事耦合的另两键已由 T4a 实现；T4h 不重复发射 |

### 1.4 跨切片所有权裁定与对接

1. **`gmgnEntry*` 5 键（Lead 已裁定：归 T4d 单一实现；OPEN-Q2 已关闭，§9.1）**：键表/默认/投影/静态 API `set/get/clearGmgnEntryFactors` 均由 **T4d**（`M1-T4d-spec.md`）完整实现并验收（T4d §5 #69–#73、§7、§8 fixtures）。
   - **T4h 必须排除这 5 键**：不实现 `_gmgnEntryOverrides`/三 API/5 键投影/默认公式；不在 T4h 67 键表/哈希、T4h fixtures/ops/期望中；不设 `fa-t4h-gmgnentry-001`（归 T4d fixtures）。
   - **T4h 只保留顺序槽引用**：JS `_buildFactorMap` L11834–11856 位于 issuer 与 cheat 之间；T4h 的 `factor_map.rs` 集成必须在该位置调用 T4d 模块提供的 gmgnEntry 投影（或由 T4d 以等价顺序填键），`project_injections` 不含 gmgnEntry 分支；不得漏调用/复制第二份。
2. **`priceBackToAlmostLaunch`（T4b r3 对齐，Lead 裁定；OPEN-Q3 已关闭，§9.1）**：`M1-T4b-spec.md` r3 已明确：**T4b 实现锚 API（`markCheatGateEvaluated`/`getCheatGatePriceAnchor`/`clearCheatGatePriceAnchor`）+ 纯 helper `compute_price_back_to_almost_launch(vs_launch: Option<f64>, token: &str, anchors: &mut ...) -> Option<i64>`**，helper 返回键域 integer **`0|1|null`**（内部锚 `minVsLaunch: Option<f64>` 维护 min；T4b §5.15）。`fa-t4b-priceback-001` 锁默认 null/锚 API 契约/JS 可达 null/helper 真值表。
   - **T4h 只做 full build 集成**：在 `_buildFactorMap` L12037–12052 调用 T4b 同一 helper/锚状态（含 min 写副作用），不另实现锚 Map/API/helper/公式、不得双份；`build_factor_map_inner` 的 `shared` 需 `&mut SharedFaState` 以允许 min 写回（若 T4b helper 内部完成写回则 T4h 按 T4b 签名传 `&mut`）。`fa-t4h-cheat-anchor-001` 在 T4c `currentVsLaunchPct` 接线后验 full build 级 0/1 与 min 推进；与 T4b `fa-t4b-priceback-001` 各自必过。
3. **T4h 投影块边界**：plan 写 `_buildFactorMap` 11806–12088；实测 T4h 块为 11766–11804 + 11818–12065（11806–11816 属 T402/HOLDER_HISTORY，不归 T4h；12067–12086 属 T4g）。T4h 必须在完整字面量构建完成后、T4g 尾三键之前执行（顺序不可换：T4g 读当前 factors，且 `priceBack` 需 T4c 的 `currentVsLaunchPct` 已在表中）。
4. **`bpHolderConcentration` judge 归属（plan §11 Q3）**：已由 `crate-dependency-adjudication.md` §2 #15/§3.3 裁定为 `richer-fa` 私有模块 `holder_concentration.rs`；且 `richer-core::fa_shared_constants` 已落盘 `judge_holder_concentration` 与常量（core spec §10）。**提议**：`richer-fa::holder_concentration` 作为薄适配/重导出层调用 `richer_core::fa_shared_constants::judge_holder_concentration`（单一真相源，禁止复制 120 行逻辑）；已录 fixture `holder_concentration_constants_exact` / `holder_concentration_judge_table`（`rust/fixtures/core/fa-shared-constants.json`）是唯一种子，T4h **不得**再录第二份；裁定中提到的独立 `holder-concentration-factor.md` 可后续由本 spec §4.5.3 拆出，内容以本 spec 为准。
5. **T4b/T4c/T4d/T4i 等跨切片协同**：T4b/T4c/T4d 等 spec 已落盘（实现推进中）。T4h 实现时须把 `build_factor_map_inner` 的 `shared` 由 `&SharedFaState` 改为 `&mut SharedFaState`（锚 min 写副作用），并同步所有调用点（`lifecycle.rs`、`process_tick.rs`、`wallet.rs`）为可变 guard；这一点必须写入 M1-T4i/T4g 实现前置。
6. **非阻断事实偏差**（已在 §0.3 列出，均是 JS 真值）：`ALMOST_LAUNCH_PCT` 代码=10（注释 20）；`cheatAbnormalBehaviorRatio` 当前 writer 缺席但旧快照透传；plan T4h 测试清单误列/归属文件见 §0.3 #8。`gmgnEntry unknown` 细节归 T4d spec。

---

## 2. 输入 / 输出契约（T4h 视角）

### 2.1 注入快照的规范形状（canonical writers，供 fixture 与 Rust 类型主路径）

所有快照按 `token` 键注入模块级 Map；FA **不校验形状、不拷贝、不做类型转换**（除投影表达式里的 `??` / `===` / truthy）。生产 writer 的规范形状：

| 通道 | snapshot 规范形状 | writer 位置（参考，M1 不迁） |
|---|---|---|
| 叙事 `_narrativeFactorOverrides` | `{ rating: null\|1\|2\|3\|9, rounds: number, completedAt: number\|null, accountOnly: boolean, corpusEmpty: boolean, inFlight: boolean, category?: string\|null, superIp?: 0\|1\|null, recognizedEntitySlogan?: 0\|1\|null }` | `FourMemeWssTradingEngine._projectNarrativeFactors` L2438；回测 `BacktestEngine._preloadNarrativeRows` L1313 |
| 账号复检 `_accountHealthOverrides` | `{ state: 'active'\|'deleted'\|'tweets_gone'\|'unknown'\|null, checkedAt?: number }` | `FourMemeWssTradingEngine` L3993 等 |
| 作弊 `_cheatFactorOverrides` | `{ grade: 'cheat'\|'unhealthy'\|'healthy'\|null, unhealthyGrades?: number, blocked?: boolean, levels?: object\|null, anchors?: object\|null, strongbackerLike?: 0\|1, codeLevels?: { washPair?: { level: number\|null, ... }, insiderSupplySell?: { level: number\|null, ... } }\|null }` | `AbstractTradingEngine._projectCheatFactors` L3030；service 返回 `CheatCheckService` L1567–1573 / `_stickyResult` L323–331；`levelsFromObservation` L354；`judgeCodeLevels`（`cheat-shadow-judge.js` L110） |
| 锚（独立） `_cheatGatePriceAnchor` | `Map<lowercase(token) → { minVsLaunch: number\|null }>`；由 `markCheatGateEvaluated(token, vsLaunchPct)` 写入 | 引擎 `AbstractTradingEngine` L2403/L2597；`FourMemeWssTradingEngine` L2661 |
| FP `_factorPreBuyOverrides` | `{ blocked: 0\|1, reason: string\|null }` | `AbstractTradingEngine` L2236/L2729；`setFactorPreBuyFactors` 仅在 `status==='assessed'` 调用 |
| 叙事 config `_narrativeFactorConfig` | `{ intervalMs: number\|Infinity, maxAnalyses: number, noCorpusIntervalMs: number\|Infinity, noCorpusMaxAnalyses: number }` | 实时引擎 ctor L692 四键全传；回测 ctor `BacktestEngine.js` L924 锁 `{Infinity,0,Infinity,0}` |

> 跨切片归属：`_gmgnEntryOverrides` 及 `gmgnEntry*` 5 键（规范形状/writer/默认/投影/静态 API）归 **T4d 单一实现**（见 `M1-T4d-spec.md`）；T4h 不定义/不消费/不投影这 5 键。

> 规范形状之外，FA 的 JS 表达式仍能处理多种退化解（`null`/falsy 快照、缺字段、非对象 truthy 快照、非数值、`$jsUndefined`/`$jsNumber` 编码）；§4 逐条锁定语义，§5 给出实测。

### 2.2 输出类型 / 缺失 vs null vs undefined

- **类型**：输出值可为 `Null`、`Number(f64)`、`String`、`Bool`、`Undefined`（仅限 JS 可产出的 own-property `undefined`：`issuerAccountState` 缺 `state`、`factorPreBuyBlocked/Reason` 缺字段；`gmgnEntry*Wallets` 归 T4d 不在 T4h 输出；以及非规范快照透传 boolean/string 等）。
- **own-property 恒存在**：67 键在完整路径的 `factors` 对象上恒为 own property（`hasOwnProperty === true`），值可能为 `undefined`（被 `JSON.stringify` 省略但 codec 须编码 `{"$jsUndefined":true}`）。
- **Rust `FactorValue` 扩展（必须）**：现有 `richer-fa/src/types.rs` 的 `FactorValue::{Number, Str(&'static str), StrOwned(String), Null}` 需新增：
  - `Bool(bool)`（例如 `factorPreBuyBlocked: false`、非法快照透传）
  - `Undefined`（编码 `{"$jsUndefined":true}`，`richer_core::jsnum::encode_value(&JsValue::Undefined)`）
  - `FactorValue` encode（`tests`/`encode.rs` 的 `project_factors`）同步加两分支；T4a 既有 fixtures 不得变化（新变体不影响既有 38 键）。
  - 非规范对象/数组字段值（如 `levels.washPair = {a:1}`）与原型 quirk（P17）不进入 typed parity；若 fixture 必须记录，标 `jsOnly`（§9 OPEN-Q1/OPEN-Q6）。
- **missing ≠ null**：fixture/codec 严格区分缺键、`null`、`$jsUndefined`；投影输出 67 键恒存在（缺键只可能出现在输入 snapshot 对象字段上，读取语义等价 `undefined`）。
- **数值**：`f64` / `jsnum` 序列化；整数计数值按 JS number 输出（JSON 整数形式，如 `3`）；NaN/±Infinity/-0 用 `$jsNumber` 编码；`-0` 保留（锚 `minVsLaunch=-0` 探针 `Object.is(-0)` 为真，`<=10` 为真）。
- **不透明透传 vs 类型化**：`levels.*`/`anchors.*`/`codeLevels.*.level`/`narrativeRating`/`narrativeRounds`/`narrativeCategory`/`narrativeSuperIp*`/`factorPreBuyBlocked/Reason`/`issuerAccountState` 在 JS 中均**原样透传**（只 `??` 或严格等值判定）。Rust 快照存储建议沿用现有 `SharedFaState` 的 `serde_json::Value`（fixture 编码值），投影时用 `jsnum::decode_value`/`value_truthy`/`to_number_value`/`value_strict_number_opt` 读取，保证非规范输入与 JS 同形；强类型化（如 `NarrativeSnapshot`）须保留 `Option<JsValue>`/`Value` 字段以不丢透传语义。

### 2.3 token 键与大小写口径（重要）

- T4h 4 个快照通道（narrative/accountHealth/cheat/factorPreBuy；`gmgnEntry` 归 T4d 同口径）Map 键 = **`registerToken` 传入的 `tokenAddress` 原样**（不 lowercase、不 trim）；build 读取用 `state.tokenAddress && map ? map.get(state.tokenAddress) || null : null`（**精确大小写**）。
- 锚通道（`_cheatGatePriceAnchor`）：
  - `markCheatGateEvaluated(token, vs)` / `clearCheatGatePriceAnchor(token)` / `getCheatGatePriceAnchor(token)` 统一 `String(token).toLowerCase()`（get/clear 为 `String(token || '').toLowerCase()`）；`mark`/`get` 大小写输入均可互查。
  - **build 查找用 `_cheatGatePriceAnchor.has(state.tokenAddress)` 原样（未 lowercase）** → 若 `state.tokenAddress` 含任何大写字母，锚永远不命中（即使 mark 用同串或小写），`priceBackToAlmostLaunch` 恒 null；探针 P11 与 T4b QA 0.2 均复现。**按 JS 现状严格复刻，不"修"大小写**；fixture 主用全小写 token 地址，另设 `jsOnly` 用例锁 quirk。
- T4h 4 个快照 Map 的 `get*`/`clear*` 不做 lowercase；调用方大小写不一致即 miss（`gmgnEntry` 归 T4d）。
- `tokenAddress` 为空串/其他 JS falsy：所有 `set*` 返回 `false`（不写）；`mark`/`get`/`clear` 按 §3.4；build 侧 `state.tokenAddress` falsy 直接视作无快照/无锚（但 `registerToken` 本身对 falsy token 直接 return 不建 state）。

### 2.4 时间 / 过期（TTL / 窗口）

- **无 TTL、无自动过期、无后台清理**：T4h 四快照通道 + 锚(T4b) + gmgnEntry(T4d) 共六类状态与 config 均进程级持久；`checkedAt` 等时间戳字段**从不被 FA 读取**；`pruneStaleTokens` 不清理任何 override（探针 P14：prune 后 re-register 仍读到旧 rating/锚）。
- **唯一时间计算**：`narrativeRetryDue` 使用 `completedAt`（快照字段）与 `now`（`buildFactorMap(token, now)` / `buildTriggerFactorMap(token, now, …)` 入参）及 `_narrativeFactorConfig`；**严禁 `Date.now`/系统钟**（`_test_fa_narrative_factors` G1 源码锁 + 实测投影段无 `Date.now`）。
- 引擎生命周期清理点（M1 不迁引擎，供 M4/M5 接线参考）：`FourMemeWssTradingEngine` stop L1993–2034 逐 token 清 narrative/cheat/anchor/FP/accountHealth/gmgnEntry；`BacktestEngine` L2798 清 narrative。FA 不承担清理。
- Rust：`build_factor_map(token, now_ms)` 的 `now_ms` 原样参与 `narrativeRetryDue`；其余投影不使用时钟。

### 2.5 顺序与确定性

- 5 个快照通道与锚查找均为 Map O(1) 精确 key；投影输出与 Map 插入序无关（每 token 独立投影；不遍历其它 token）。
- 同一快照/同一 `now` 的连续 build：除 `priceBack` 的锚 min 单调更新（幂等：第二次同值）外，输出逐位相同；无随机、无浮点累计。
- `bpHolderConcentration` 读取本帧 `factors.currentVsLaunchPct`（T4c 已写入），不是从 state 重算；`priceBack` 同样读 `factors.currentVsLaunchPct`。
- 投影执行点：完整 `_buildFactorMap` 内，T4c 的 `currentVsLaunchPct` 已发射后、T4g 尾三键（`_noteMmShapeState` 等）之前。T4h 的输出键插入顺序按 JS 块顺序（§4.1），fixture 可逐键/整对象比较（compare 不依赖键序，但 events/factors JSON 快照建议按 JS 序）。

---

## 3. 模块级状态与静态 API

### 3.1 模块级（进程级共享）状态槽

与 `richer-fa/src/shared.rs` 现有字段对齐（T4a 已预留）：

| JS 变量 | 初值 | Rust `SharedFaState` 字段（现状） | 说明 |
|---|---|---|---|
| `_narrativeFactorOverrides` | `null` | `narrative_factor_overrides: Option<IndexMap<String, Value>>` | 懒建 Map；存 snapshot 值（规范/编码 `Value`） |
| `_narrativeFactorConfig` | `{intervalMs:10000,maxAnalyses:3,noCorpusIntervalMs:10000,noCorpusMaxAnalyses:10}` | `narrative_factor_config: NarrativeFactorConfig`（默认值已一致） | 模块级可变；`setNarrativeFactorConfig` 改它 |
| `_NARRATIVE_FACTOR_DEFAULTS` | 同上常量 | `NarrativeFactorConfig::default()` / 常量 | 单一真相源；`getNarrativeFactorDefaults` 返回副本 |
| `_accountHealthOverrides` | `null` | `account_health_overrides: Option<IndexMap<String, Value>>` | 懒建 |
| `_gmgnEntryOverrides` | `null` | `gmgn_entry_overrides: Option<IndexMap<String, Value>>` | **归 T4d 单一实现**（T4h 不实现/不读写；字段保留给 T4d） |
| `_cheatFactorOverrides` | `null` | `cheat_factor_overrides: Option<IndexMap<String, Value>>` | 懒建 |
| `_cheatGatePriceAnchor` | `null` | `cheat_gate_price_anchor: Option<IndexMap<String, Value>>` | 建议改强类型 `Option<IndexMap<String, CheatGateAnchor>>`，`CheatGateAnchor { min_vs_launch: Option<f64> }`；JS 对象形状 `{minVsLaunch: number\|null}`；状态/API 归 T4b（§1.4），T4h 集成只触发 min 更新 |
| `_factorPreBuyOverrides` | `null` | `factor_pre_buy_overrides: Option<IndexMap<String, Value>>` | 懒建 |

- **实例 vs 模块级**：以上全部为模块级（JS 类静态闭包变量），**跨 FA 实例共享**（`newFa` 两实例互相可见，探针 P13）；不随 `pruneStaleTokens`/`clearBuyState`/实验 stop（后者由引擎显式逐 token clear）变化；无 `reset` API。
- **Rust 隔离**：fixture 每例新建 `SharedFaState`（等价 JS `loadFreshFA()` reload 模块）；同一 fixture 多实例共享同一 `Arc<Mutex<SharedFaState>>`；`SharedFaState::reset_for_test()`（现有 `*self = Default::default()`）清空全部 override Map 并把 config 恢复默认（等价 fresh module）。
- **注意**：JS `_narrativeFactorOverrides` 等初始 `null`（不是空 Map）——影响 `clear*` 在"从未 set 过"时返回 `false`（`if (!map) return false;`）；首次有效 `set` 才创建 `Map`。Rust 用 `Option<IndexMap>` 复刻懒建与返回值差异。
- **锚 Map 独立**：不随 cheat snapshot 清理而清；`clearCheatFactors` 不清锚；引擎 stop 两者同批调用仅因同生命周期。

### 3.2 静态 API 全量语义（JS L12091–12299；方法体 12108–12295；20 个 static 方法：T4h 实现 14 / 锚 3 归 T4b / gmgnEntry 3 归 T4d）

> **通道优先级与覆盖**：全模块六类（T4h 四通道 narrative / accountHealth / cheat / factorPreBuy；锚归 T4b；gmgnEntry 归 T4d）键集互斥，**通道间无优先级、互不覆盖**；同通道后 `set` **整包覆盖**（不合并、不保留旧字段），`clear` 后回到默认。`bpHolderConcentration` 只读 cheat 的 `anchors` 与本帧 `currentVsLaunchPct`；`preCheatResult` 只读 cheat 的 `grade`；`priceBackToAlmostLaunch` 只读独立锚 Map；`factorPreBuy*` 独立于 cheat（`setCheatFactors` 不会清 FP，反之亦然）。

所有方法为 `FourMemeFactorAggregator` 的 **static**（模块级，不依赖实例）。Rust 对应建议在 `SharedFaState` 上提供同名方法，并在 `FactorAggregator` 上提供以 `&Arc<Mutex<SharedFaState>>` 为参的静态风格包装（与现有 `set_market_feed_enabled`/`set_fresh_wallet_profiles` 一致）。

#### 3.2.1 快照通道通用 set/get/clear（T4h 4 通道 × 3 = 12；`gmgnEntry` 3 方法归 T4d）

适用于 T4h 的 4 通道：`NarrativeFactors`、`AccountHealthFactors`、`CheatFactors`、`FactorPreBuyFactors`（`CheatFactors` 的 clear 独立位于 L12242）。`GmgnEntryFactors` 的 `set/get/clear`（L12166–12183）及 `_gmgnEntryOverrides` **归 T4d 单一实现**（见 `M1-T4d-spec.md`），T4h 不实现、不提供该 3 op、不录该 3 op 的 fixture。

| 方法 | JS 精确行为 | 返回值 |
|---|---|---|
| `set<X>Factors(tokenAddress, snapshot)` | `if (!tokenAddress) return false;`（JS falsy：`''`/`null`/`undefined`/`0`/`false`/`NaN`）；若模块槽 `null` 则 `new Map()`；`map.set(tokenAddress, snapshot)` **整包替换、不合并、不深拷贝、无校验** | `true`（即使 snapshot 为 `null`/`undefined`/falsy） |
| `get<X>Factors(tokenAddress)` | `(map && map.get(tokenAddress)) || null`（**JS truthy 过滤**：falsy 存储值如 `null/false/0/''/NaN` 返回 `null`；对象/字符串/非零数返回**同一引用**） | snapshot 引用或 `null` |
| `clear<X>Factors(tokenAddress)` | `if (!map) return false; return map.delete(tokenAddress);`（map 已建但 key 不存在→`false`；删后 Map 保留为空 Map 不置 null） | `boolean` |

- 精确 token key（不 lowercase）；get/clear 未知 token 不报错。
- **引用语义（JS quirk）**：`set` 存引用、`get` 返回引用；调用方后续修改 snapshot 对象会影响 build 输出（探针：`snap.rating=3` 后 build 得 3；`get() === snap` true）。Rust 按值拥有（拷贝），生产 writer 不会在 set 后再改对象 → 与 JS 可观察业务结果一致；fixture 无"set 后改对象"公开 op，记 divergence / `jsOnly`（§9 OPEN-Q5）。
- 模块槽 `null` 与空 Map 的区别只影响 `clear` 返回值：从未 set（`null`）→`clear` 返回 `false`；set 过一次再清空 → 空 Map 上 `clear` 仍返回 `false`（`Map.delete` 不存在 key），但 Map 不再是 `null`（后续 set 不重建但等价）。
- 参数类型边界：JS 对 `tokenAddress` truthy 非字符串（如数字 `123`）也接受（Map key 为数字）；Rust typed `&str` 只接受字符串，`""`→false；数字/undefined/bool token 标 `jsOnly`（fixture 只测 `""` 与合法字符串；若需锁 `null`/`$jsUndefined` 用专用 `jsOnly` 用例）。

#### 3.2.2 锚 API（3 方法，L12221–12239；实现归属 T4b，T4h 集成调用；本节锁 JS 语义）

| 方法 | JS 精确行为 | 返回值 |
|---|---|---|
| `markCheatGateEvaluated(tokenAddress, vsLaunchPct)` | `if (!tokenAddress) return false;`；懒建 `_cheatGatePriceAnchor = new Map()`；`set(String(tokenAddress).toLowerCase(), { minVsLaunch: Number.isFinite(vsLaunchPct) ? vsLaunchPct : null })` | `true` |
| `getCheatGatePriceAnchor(tokenAddress)` | `(map && map.get(String(tokenAddress || '').toLowerCase())) || null`（返回**活引用**；build 会修改其 `minVsLaunch`） | `{minVsLaunch: number\|null}` 或 `null` |
| `clearCheatGatePriceAnchor(tokenAddress)` | `if (!map) return false; return map.delete(String(tokenAddress || '').toLowerCase())` | `boolean` |

- `Number.isFinite(vs)`：仅 `typeof number && finite`；`null`/`undefined`/`NaN`/`±Infinity`/字符串（含 `'5'`）/boolean → `minVsLaunch:null`；`0`/负有限数/小数接受；`-0` 存 `-0`（`Object.is` 保留，`<=10` 为真）。
- `mark(null/undefined/'')` → `false`（不建 Map、不写）；`mark(0)`→false（falsy）；`mark(123,5)`→true，key `'123'`。
- `get(null)`/`get('')` → 查 key `''`（通常 null）；`clear(null)` → 删 key `''`（通常 false）。
- **build 查找不用 lowercase**（§2.3）：`state.tokenAddress` 原样 `has/get`；大写 token 地址永远 miss（探针 P11）。全小写 token 地址 + mark 任意大小写可命中。
- 锚值在 build 中被原地更新（`anchor.minVsLaunch = …`）；`get` 返回引用，外部可见更新；Rust getter 返回 `{minVsLaunch}` 的 JSON 视图（值拷贝不影响对拍）。
- 优先级：锚通道与 `_cheatFactorOverrides` **独立**；`mark` 不写 cheat snapshot，`setCheatFactors` 不清/不覆盖锚。

#### 3.2.3 叙事 config（2 方法，L12276–12295）

```js
const _NARRATIVE_FACTOR_DEFAULTS = { intervalMs: 10000, maxAnalyses: 3, noCorpusIntervalMs: 10000, noCorpusMaxAnalyses: 10 };
let _narrativeFactorConfig = { ..._NARRATIVE_FACTOR_DEFAULTS };
```

`static setNarrativeFactorConfig(cfg)`：
- `if (!cfg) return;`（返回 `undefined`，不改状态；JS falsy：`null/undefined/false/0/''/NaN`）。
- 逐键独立条件更新（部分注入保其余键；未知键忽略）：
  - `intervalMs`：`typeof cfg.intervalMs === 'number' && (cfg.intervalMs === Infinity || cfg.intervalMs > 0)` → 写入；**正小数也接受**（探针 P16 `0.5` 生效）；`0`/负数/`-Infinity`/`NaN`/字符串/boolean 拒绝。
  - `maxAnalyses`：`Number.isInteger(cfg.maxAnalyses) && cfg.maxAnalyses >= 0` → 写入（`0` 合法；负数/小数/Infinity/字符串拒绝）。
  - `noCorpusIntervalMs`：同 `intervalMs` 规则。
  - `noCorpusMaxAnalyses`：同 `maxAnalyses` 规则。
- `static getNarrativeFactorDefaults()`：返回 `{ ..._NARRATIVE_FACTOR_DEFAULTS }` **浅拷贝新对象**（键序 `intervalMs, maxAnalyses, noCorpusIntervalMs, noCorpusMaxAnalyses`）；外部修改返回值不影响模块 config（探针 P16）。
- 无 getter 观察当前 config；效果只能经 `narrativeRetryDue` 观察（fixture 用 build 断言）。Rust 可提供 `narrative_factor_config(&self)` 只读供测试/内部，但不作为 JS 公共 API 对拍。
- 引擎接线（M1 不迁，仅契约）：回测 ctor `BacktestEngine.js` L924 锁 `{intervalMs: Infinity, maxAnalyses: 0, noCorpusIntervalMs: Infinity, noCorpusMaxAnalyses: 0}` → retryDue 恒 0；实时引擎 ctor L676–698 用 `getNarrativeFactorDefaults()` 补全四键后全传；同进程跨实验共享 config，后起进程覆盖前值（故两引擎都全传）。

### 3.3 非 static 观察面

- 无 `set` 之外的写口；`pruneStaleTokens`、`registerToken`、`processTick`、`applyWalletTick` **不读写**这些 Map（除 `processTick`/`applyWalletTick`/`buildFactorMap` 末尾 build 会投影并可能更新锚 min）。
- build 入口 `buildFactorMap(token, now)` / `buildTriggerFactorMap(token, now, neededKeys)` 先 `this._states.get(token)`；无 state → 返回 `null`，**不执行投影/不推进锚**。
- `getFactorKeys()` 探针 token `__FACTOR_KEY_PROBE__` 会走完整 build（若 override Map 恰好有该 key 会投影；正常无）。

### 3.4 Rust 实现映射与借用要求

- `SharedFaState` 增加上述**T4h 14 个方法**的 Rust 版本（4 快照通道 ×3 =12 + config 2；返回 `bool` / `Option<&Value>` / `Value`）；**锚 3 方法（mark/get/clear）按 T4b r3 归 T4b 的 `price_back.rs`/shared 锚接口实现**，T4h 集成调用（语义同 §3.2.2，不重复实现）；**`gmgnEntry` 3 方法归 T4d**（`M1-T4d-spec.md`），T4h 不实现、不导出：
  - `set_*_factors(&mut self, token: &str, snapshot: Value) -> bool`：`token.is_empty()` → false；`get_or_insert_with(IndexMap::new).insert(token.to_string(), snapshot)`；true。
  - `get_*_factors(&self, token: &str) -> Option<&Value>`：lookup 后 `value_truthy(v)` 为真才 `Some`，否则 `None`（复刻 `|| null`）。
  - `clear_*_factors(&mut self, token: &str) -> bool`：`map.as_mut().map(|m| m.shift_remove(token)).unwrap_or(false)`（或 `swap_remove`? **必须保插入序 → 用 `shift_remove`**；JS Map.delete 不重排剩余插入序）。
  - 锚 3 方法（**T4b r3 实现、T4h 集成调用；以下与工作树 `shared.rs`/`price_back.rs` 实际签名一致，T4h 不实现/不改签名**）：
    - `SharedFaState::mark_cheat_gate_evaluated(&mut self, token_address: Option<&str>, vs_launch_pct: f64) -> bool`：`None` 或 `Some("")` → `false`；`vs_launch_pct.is_finite()` 才写 `Some(vs)`，非有限（NaN/±Infinity）→ `min_vs_launch=None`；key `token.to_lowercase()`；`true`。`FactorAggregator::mark_cheat_gate_evaluated(&self, Option<&str>, f64) -> bool` 锁 shared 转调。
    - `SharedFaState::get_cheat_gate_price_anchor(&self, token_address: Option<&str>) -> Option<&CheatGatePriceAnchor>` / `FactorAggregator::get_cheat_gate_price_anchor(&self, Option<&str>) -> Option<CheatGatePriceAnchor>`（克隆；`CheatGatePriceAnchor { min_vs_launch: Option<f64> }`）；key `token_address.unwrap_or("").to_lowercase()`。
    - `SharedFaState::clear_cheat_gate_price_anchor(&mut self, token_address: Option<&str>) -> bool` / `FactorAggregator` 同名锁 shared 转调；key 同上，无 map/键不存在→`false`。
    - helper（T4b `price_back.rs`）：`compute_price_back_to_almost_launch(vs_launch: Option<f64>, token: &str, anchors: &mut Option<IndexMap<String, CheatGatePriceAnchor>>) -> Option<i64>`，返回 integer `0|1|null`；`vs_launch: Some(NaN)` 参与 `Math.min`（JS 语义），`None` 不更新 min；token raw 查（大小写不匹配 miss）；mutates `anchor.min_vs_launch`。
    - **Harness 映射**：T4h op 层把 fixture 的 `token: null/undefined/""` → `None`（非字符串数字等边界标 `jsOnly`）；`vsLaunchPct` 按 JS `typeof number` 取数（含 `$jsNumber` 的 NaN/Infinity/-0，finite 保留），其它（`null`/`undefined`/字符串/bool）按 `Number.isFinite=false` 语义映射为 `f64::NAN` 再调用 T4b API（`-0` 保留）。
    - **集成注意**：工作树 `t4b_factors.rs` 当前在 T4b 段以 `current_vs_launch_pct=None` 调用 helper 并写入 `priceBackToAlmostLaunch` 占位；**T4h 集成时必须用 T4c 因子表实际 `currentVsLaunchPct`（finite→`Some(v)`；null→`None`）调用同一 helper 并覆盖该键**，不得留下占位 null（min 单调/NaN 传播下重复调用幂等，但漏覆盖会恒 null）。
  - `set_narrative_factor_config(&mut self, cfg: &Value)`：按 §3.2.3 精确条件；`cfg` 非对象/falsy → no-op（JS `if (!cfg) return`；Rust `value_truthy` false 即返回）。
  - `narrative_factor_defaults() -> NarrativeFactorConfig`（返回常量副本）。
- **借用/锁改动（必须）**：`build_factor_map_inner` 增加 `&mut SharedFaState`（锚 min 更新）；`FactorAggregator::build_factor_map`（`lifecycle.rs` L364）、`get_factor_keys`（L407）、`process_tick.rs` L105/L413、`wallet.rs` L169/L199 的 `shared_guard` 改为 `let mut shared_guard = crate::lock_shared(shared);` 并传 `&mut *shared_guard`；`wallet.rs` 签名 `shared: &SharedFaState` 相应改 `&mut SharedFaState` 或保持 Arc 锁入口（`apply_wallet_tick` 从 `self.shared` 取锁）。T4h 投影只能经 T4b helper 触发 `cheat_gate_price_anchor` 的 min 更新，不得改其它 shared 字段。
- `SharedFaState::reset_for_test()` 已覆盖全部新槽（`*self = Default::default()` 保留 `NarrativeFactorConfig::default()`）。
- `encode.rs`：`FactorValue::{Bool, Undefined}` 序列化；`project_factors` 扩展；T4h parity harness 支持 §7.2 ops。

---

## 4. 投影块精确算法

### 4.1 投影块总览与执行顺序

JS `_buildFactorMap(state, now, opts)` 中，T4h 相关键的发射顺序与条件（逐字）：

```
... 所有 T4a–T4g 前置因子字面量已写入 factors（含 T4c currentVsLaunchPct）...
[L11766–11804] 叙事 6 键（无条件）
[L11806–11816] T402 firstBigBuy + HOLDER_HISTORY（T4c/T4e；非 T4h）
[L11818–11832] issuerAccountState（无条件）
[L11834–11856] gmgnEntry 5 键（无条件；**归 T4d 单一实现的顺序槽**，T4h 不实现；由 T4d 投影在 issuer 与 cheat 之间产出）
[L11858–12026] 作弊 56 键 + bpHolderConcentration（无条件）
[L12028–12052] preCheatResult + priceBackToAlmostLaunch（无条件；含锚 min 写副作用）
[L12054–12065] factorPreBuyBlocked/Reason（无条件）
[L12067–12086] T4g: mmShapeBrokenSec / mmShapeBrokenStrictSec / secSinceOrganicShape
return factors;
```

- **无条件**：T4h 投影**不检查 `_need(k)`/`_neededKeys`**，无论完整无 opts 还是完整带 `neededKeys` 路径都全量发射（探针 §0.1）。子集快路径 `_buildSubsetFactorMap` 不调用本块，故不发射任何 T4h 键（除锚推进副作用，§4.6/§T4i）。
- **纯读 state（除锚）**：投影不修改 `TokenState`；不调用 `Date.now`；只读 `state.tokenAddress` 与 `factors.currentVsLaunchPct`；唯一写是锚 Map 的 `minVsLaunch`。
- **顺序约束**：必须在 `currentVsLaunchPct` 已写入 `factors` 之后（T4c），在 T4g `_noteMmShapeState`/`_noteMmShapeStrictState`/`_noteOrganicShapeState` 之前（它们读当前 factors）。T4h 各子块互不依赖彼此输出（除 `priceBack` 读锚、`bpHolder` 读 currentVsLaunchPct），但为对拍顺序仍按上列。
- **查找模式统一**：每个通道先判 `state.tokenAddress` truthy 且模块 Map 非 null，再 `map.get(state.tokenAddress) || null`（JS truthy 过滤），结果记为 `_nar/_ah/_ge/_cg/_an/_lv/_fp`。下文用此别名。

### 4.2 叙事投影（6 键，L11775–11804）

```js
const _nar = state.tokenAddress && _narrativeFactorOverrides
    ? _narrativeFactorOverrides.get(state.tokenAddress) || null : null;
factors.narrativeRating = _nar ? (_nar.rating ?? null) : null;
factors.narrativeRounds = _nar ? (_nar.rounds ?? 0) : 0;
factors.narrativeCategory = _nar ? (_nar.category ?? null) : null;
factors.narrativeSuperIp = _nar ? (_nar.superIp ?? null) : null;
factors.narrativeSuperIpSlogan = _nar ? (_nar.recognizedEntitySlogan ?? null) : null;
factors.narrativeRetryDue = (_nar
    && _nar.rating === 1 && _nar.inFlight !== true
    && (_nar.accountOnly === true || _nar.corpusEmpty === true)
    && _nar.rounds < (_nar.corpusEmpty === true && _nar.accountOnly !== true
        ? _narrativeFactorConfig.noCorpusMaxAnalyses : _narrativeFactorConfig.maxAnalyses)
    && Number.isFinite(_nar.completedAt)
    && now - _nar.completedAt >= (_nar.corpusEmpty === true && _nar.accountOnly !== true
        ? _narrativeFactorConfig.noCorpusIntervalMs : _narrativeFactorConfig.intervalMs))
    ? 1 : 0;
```

逐项语义（严格按 JS，非规范 Type 也要可复现）：

1. `_nar` 为 falsy 存储值或缺失 → 所有默认（rating null / rounds 0 / category null / superIp null / slogan null / retryDue 0）。
2. `??` 只把 `null`/`undefined` 换默认；**其它 falsy 保留**：`rounds:''→''`、`rounds:false→false`、`rating:0→0`、`superIp:0→0`（探针 P15/PT）。
3. `rating` 严格 `=== 1`（数字 1；字符串 `'1'`、`true` 不满足）；`inFlight !== true`（仅布尔 `true` 抑制；`null/0/'false'/undefined` 放行）；`accountOnly`/`corpusEmpty` 严格 `=== true`（`1`/`'yes'` 不满足）。
4. **臂选择**：`noCorpusArm = (corpusEmpty === true && accountOnly !== true)`；真→用 `noCorpusMaxAnalyses/noCorpusIntervalMs`；假（含两臂同真或都假）→ `maxAnalyses/intervalMs`。两臂同真时 accountOnly 臂优先（探针 P3）。
5. `rounds < limit`：JS 关系比较（ToNumber）：`null→0`、`''→0`、`false→0`、`true→1`、自然数字串→数、`undefined`/非数字串/`NaN`→`NaN`（比较恒 false）；`-Infinity` 可 `<`。**注意判断用的是 snapshot 原始 `rounds`，不是输出 `?? 0` 后的值**（`undefined` 比 `null` 不同：null→0→可 `<`，undefined→NaN→false；探针 P15）。
6. `Number.isFinite(completedAt)`：仅有限 number；字符串/boolean/null/undefined/NaN/±Infinity → false（直接 0）。
7. `now - completedAt >= intervalMs`：f64 减法；`>=` 含等；`intervalMs=Infinity` 恒 false（finite - finite 不可能 ≥ Infinity）；`now` 为 build 入参（i64→f64）；`completedAt` 可大于 now（负差，通常 false，除非负 interval —— config 拒绝负 interval）。
8. 输出 `1`/`0` 数字（永不 null）。

### 4.3 账号复检投影（1 键，L11825–11832）

```js
const _ah = state.tokenAddress && _accountHealthOverrides
    ? _accountHealthOverrides.get(state.tokenAddress) || null : null;
factors.issuerAccountState = _ah && _ah.state !== 'unknown' ? _ah.state : null;
```

- `_ah` 缺失/falsy → `null`。
- `_ah.state === 'unknown'`（严格字符串）→ `null`（刻意与未检测不可区分；getter 仍返回原快照供审计）。
- 其他：返回 `_ah.state` **原值**：
  - `'active'|'deleted'|'tweets_gone'|null|''|'任意串'` → 原样；
  - 字段缺失 / `undefined` → **`undefined`（own-property 输出 `$jsUndefined`）**；
  - 非对象 truthy 快照（如字符串 `'deleted'`）→ 读取 `.state` 为 `undefined` → 输出 `undefined`（探针 P5）；
  - 数值/boolean 等非规范值 → 原样透传（typed 主路径只保证字符串/null/undefined；其它记 `jsOnly`）。

### 4.4 GMGN 进场投影（5 键，L11845–11856）——归 T4d，T4h 不实现

- **裁定（Lead；§9.1 已关闭 OPEN-Q2）**：`gmgnEntryChecked/Present/SmartWallets/WhaleWallets/RenownedWallets` 5 键的键定义/默认值/投影公式、模块级 `_gmgnEntryOverrides` Map、`setGmgnEntryFactors/getGmgnEntryFactors/clearGmgnEntryFactors` 静态 API **全部归 T4d 单一实现**（`docs/rust-migration/specs/richer-fa/M1-T4d-spec.md` §5 #69–#73、§7、§8 fixtures）。规范快照、`unknown`/缺字段/默认（checked 0 / present null / 三计数 null）、探针与测试锚（`_test_gmgn_entry_check.cjs` B 段）均以 T4d spec 为准。
- **T4h 排除这 5 键**：T4h 不实现该 5 键投影与默认值、不实现 `_gmgnEntryOverrides` 与三静态 API、不在 T4h 67 键表/哈希、`fa-t4h-*` fixtures/ops/expect 中录入；`fa-t4h-gmgnentry-001` 取消（归 T4d fixtures，如 `fa-t4d-*`）。
- **顺序槽引用（唯一集成义务）**：JS `_buildFactorMap` 中 L11834–11856 位于 `issuerAccountState`（L11818–11832）与作弊块（L11858 起）之间。T4h 的 `factor_map.rs`/`project_injections` **不得包含 gmgnEntry 分支**，但完整 build 必须在该同序位置调用 T4d 模块提供的 gmgnEntry 投影（或由 T4d 在等价顺序位置填键），以保证全量 490 键输出与 JS 顺序一致；不得漏调、不得在本 crate 复制第二份公式/默认值。
- **对拍边界**：T4h fixtures 的 `projectFactors` 投影键集 = 67 键 `sliceKeys` ∪ 可选顶层 `integrationKeys`（仅 `["priceBackToAlmostLaunch"]` 用于 §4.6 的 T4b 跨切片集成；即 67 或 68 键，`sliceKeyCount`/sha 始终按 67 键清单）；`gmgnEntry*` 不要求出现在 T4h 期望中、也不得因缺键而报错；若需整表联合对拍，由 T4d slice 负责该 5 键的期望与断言。

### 4.5 作弊投影（56 键 + `bpHolderConcentration`，L11906–12026）

#### 4.5.1 通道查找与别名

```js
const _cg = state.tokenAddress && _cheatFactorOverrides
    ? _cheatFactorOverrides.get(state.tokenAddress) || null : null;
const _lv = _cg && _cg.levels ? _cg.levels : null;
const _an = _cg && _cg.anchors ? _cg.anchors : null;
```

- `_cg` falsy/缺失 → 下述全部默认（`cheatUnhealthyGrades=0`、`cheatBlocked=0`、`cheatStrongbackerLike=0`，其余 53 键 `null`；`preCheatResult` 单独 §4.5.4）。
- `_lv` / `_an` 为 `_cg.levels` / `_cg.anchors` 的 **JS truthy 值**（对象、非空串、非零数、数组等）；falsy（null/undefined/false/0/''/NaN）→ null，对应组全 null。`levels:{}` truthy 但每字段缺失 → 全 null；`anchors:{}` 同。
- `?? null`：把 `null/undefined` 转 null；保留 `0/false/''/NaN` 等（非规范值的透传）。

#### 4.5.2 逐键映射规则（与 §1.2 表一致）

- **grade 3 键**：
  - `cheatGrade = _cg ? (_CHEAT_LEVEL_SCORES.grade[_cg.grade] ?? null) : null`；映射仅 `{healthy:0, unhealthy:1, cheat:2}`；未知/null/undefined/空串/0 → `null`（canonical typed：`cheat_grade_score_value`；JS 原型键 quirk 见 §0.2 P17/OPEN-Q1）。
  - `cheatUnhealthyGrades = _cg ? (_cg.unhealthyGrades ?? 0) : 0`（缺失/null→0；**其他类型如 `'2'` 原样输出**，探针 P8 注）。
  - `cheatBlocked = _cg && _cg.blocked === true ? 1 : 0`（严格 boolean true；`1`/`'true'` → 0，探针 P8）。
- **codeLevels 2 键**：
  - `cheatWashPairCodeLevel = _cg && _cg.codeLevels && _cg.codeLevels.washPair ? (_cg.codeLevels.washPair.level ?? null) : null`
  - `cheatInsiderSupplyCodeLevel = _cg && _cg.codeLevels && _cg.codeLevels.insiderSupplySell ? (_cg.codeLevels.insiderSupplySell.level ?? null) : null`
  - 先判 `codeLevels` truthy、再判子对象 truthy；子对象 truthy 但 `.level` 缺失/null → null；`level:0` → 0；`level` 字符串原样透传（探针：`{level:'2'}`→`'2'`）；`washPair:1`（truthy 非对象）→ `.level` undefined → null。
- **levels 16 键**（`cheat<Key> = _lv ? (_lv.<field> ?? null) : null`）：
  - 键→字段：`cheatEqualAmountSplit←equalAmountSplit`、`cheatCoordinatedSellBack←coordinatedSellBack`、`cheatCreatorFrontRun←creatorFrontRun`、`cheatSellDispersion←sellDispersion`、`cheatStallBurstWave←stallBurstWave`、`cheatAmountTiering←amountTiering`、`cheatSameBlockBuyWave←sameBlockBuyWave`、`cheatInsiderSupplySell←insiderSupplySell`、`cheatSlowGrindPump←slowGrindPump`、`cheatWashPair←washPair`、`cheatHoldingsBalance←holdingsBalance`、`cheatBurstSpikeConcentration←burstSpikeConcentration`、`cheatStrongBackerPressure←strongBackerPressure`、`cheatActivityLevel←activityLevel`、`cheatBundledDominance←bundledDominance`、`cheatAbnormalBehaviorRatio←abnormalBehavior`（**字段名不是 `abnormalBehaviorRatio`，且 `StrongBacker` 大写 B**）。
  - 值一律原样透传（当前 writer 数值为 0/1/2/3 或 null）；当前 writer 缺 6 键见 §1.2 说明 B。
- **anchors 34 键**（`cheat<Key> = _an ? (_an.<field> ?? null) : null`）：逐键字段见 §1.2 表（34 个字段名与键名多数仅去前缀；注意 `cheatExactEqualBlockBuyPct←exactEqualBlockBuyPct`、`cheatRouterEntryBuyPct←routerEntryBuyPct`、`cheatT1PlusClusterSupplyPct←t1PlusClusterSupplyPct`、`cheatTop1Top2FirstBuyGapSec←top1Top2FirstBuyGapSec`、`cheatMaxBlockPreGapSec←maxBlockPreGapSec` 等）。值原样透传；缺失/null→null。
- **`cheatStrongbackerLike`**：`_cg && _cg.strongbackerLike === 1 ? 1 : 0`（严格数字 1；`true`/`'1'`/`2`→0，探针 P8）。
- **`bpHolderConcentration`**：见 §4.5.3。

#### 4.5.3 `bpHolderConcentration` 与 `judgeHolderConcentration`

```js
factors.bpHolderConcentration = _an ? (() => {
    const { judgeHolderConcentration } = require('../market-analysis/holder-concentration-factor');
    return judgeHolderConcentration({
        posHolderCount: _an.posHolderCount ?? null,
        top1HoldCircPct: _an.top1HoldCircPct ?? null,
        top1Top2HoldCircPct: _an.top1Top2HoldCircPct ?? null,
        top3HoldCircPct: _an.top3HoldCircPct ?? null,
        sameBlockHoldCircPct: _an.sameBlockHoldCircPct ?? null,
        equalBandHoldCircPct: _an.equalBandHoldCircPct ?? null,
        buyerWalletCount: _an.buyerWalletCount ?? null,
    }, factors.currentVsLaunchPct ?? null).level;
})() : null;
```

- `_an` 为 null/absent → `null`（不调用 judge）。`_an` truthy（含 `{}`、非对象 truthy）→ 调用 judge，7 锚缺失即 null；`currentVsLaunchPct` 取本帧 factors 值（T4c）；缺失/null → 传 `null`；数值原样。
- `judgeHolderConcentration(a, vsLaunchPct)` 完整行为（`holder-concentration-factor.js` L30–111；精确规格已在 core spec §10 登记；core `fa_shared_constants.rs::judge_holder_concentration` 已实现，**单一真相源**，T4h 不得重写第二份）：
  - 输入归一：`fin(v) = typeof v === 'number' && Number.isFinite(v) ? v : null`（字符串/bool/NaN/±Infinity → null；负有限值保留）；`a` falsy → `{}`；`vsLaunchPct` 同 `fin`。
  - 常量：`HOLDER_STRONG_TOP1_PCT=45`、`TOP2=55`、`TOP3=70`；`LAYER_MIN_WALLETS=10`、`MIN_MID_WALLETS=6`；`SOLO_TOP1_PCT=90`、`SOLO_MIN_BUYERS=10`、`SOLO_MAX_HOLDERS=2`；`CLUSTER_MIN_CIRC_PCT=50`；`WEAK_TOP1_PCT=15`、`WEAK_TOP2_PCT=35`；`PRICE_EXEMPT_MAX_VS_LAUNCH_PCT=10`；`LEVEL_BUCKETS=['none','weak','moderate','strong']`。
  - 分支（严格顺序）：
    1. 不可评：`holders === null || (top1===null && top2===null && top3===null)` → `{level:null,bucket:null,branch:'unrated',trace}`。
    2. `overLine = (top1!==null && top1 > 45) || (top2!==null && top2 > 55) || (top3!==null && top3 > 70)`（**严格大于**，恰线不过）。
    3. `clusterBacking = (sbCirc!==null && sbCirc >= 50) || (eqCirc!==null && eqCirc >= 50)`（**≥**）。
    4. `soloControl = holders <= 2 && top1!==null && top1 > 90 && buyers!==null && buyers >= 10`（**≤2 ∧ >90 ∧ ≥10**）。
    5. 分层：
       - `holders >= 10`：overLine→`3/'monopoly_sat'`；否则 weakTop（`top1>=15 || top2>=35`）→`1/'weak_top'`；否则 `0/'scattered'`。
       - `holders >= 6`（6–9）：overLine ∧ clusterBacking →`3/'monopoly_cluster'`；overLine →`2/'monopoly_unsupported'`；weakTop→`1/'weak_top'`；否则 `0/'scattered'`。
       - 其余（≤5，含负/0）：soloControl→`3/'solo_control'`；overLine→`2/'small_pool_over'`；weakTop→`1/'weak_top'`；否则 `0/'scattered'`。
    6. 价格豁免：仅 `level===3 && vsLaunch!==null && vsLaunch <= 10` → `level=2, branch='price_exempt'`（含破发负值；`vsLaunch` null 不豁免；只压 3→2）。
    7. 返回 `{level, bucket: LEVEL_BUCKETS[level], branch, trace}`；FA 只取 `.level`（number|null；`bucket` 映射 `none=0/weak=1/moderate=2/strong=3`）。
  - 探针 P9：vsLaunch=+60、AN（posHolderCount=23、top1=53.4、前二=76.1、前三=78.5）→ `3`；同 AN 但 vsLaunch=+5 → `2`（price_exempt）；`anchors:{}`→null；`{posHolderCount:2, top1HoldCircPct:95, buyerWalletCount:12}` + vsLaunch null → `3`（solo_control）。
  - 只读 `_an` 7 键；`_an` 里其它字段（`posHolderCount` 以外的锚、`top3HoldCircPct` 等）除上述 7 个外不参与 judge，且 `posHolderCount/top1Top2HoldCircPct/top3HoldCircPct` 不发射为 FA 键。
  - fixture：core `fa-shared-constants.json` 的 `holder_concentration_constants_exact` 与 `holder_concentration_judge_table`（A1–A9/B1–B5/C1–C6/D1–D7/E1–E4 共 31 例全分支含 trace，含 `D2_price_exempt_negative_5`）为 judge 表唯一录制；T4h 只补 `bpHolderConcentration` 端到端（含 vsLaunch 从 FA 取值的耦合）用例，不复制 judge 全表。

#### 4.5.4 `preCheatResult`（L12037–12040）

```js
const _cgPc = state.tokenAddress && _cheatFactorOverrides
    ? _cheatFactorOverrides.get(state.tokenAddress) || null : null;
factors.preCheatResult = _cgPc && _cgPc.grade ? _cgPc.grade : null;
```

- 与 `_cg` 同通道重新 lookup（独立变量，值相同），truthy 过滤后判 `grade` **JS truthy**（truthy 非空串/非零数/true），返回原始 `grade`（**不查映射表**）：
  - `'healthy'|'unhealthy'|'cheat'` → 原串；`'bogus'|'constructor'|'__proto__'` → 原串（探针 P8/P17）；`null`/`undefined`/`''`/`0`/`false` → `null`。
- 无 snapshot/falsy → `null`。

#### 4.5.5 故障 / 未评估状态（FA 输出契约）

- **从未判定/未注入**：`cheatGrade=null`、`cheatUnhealthyGrades=0`、`cheatBlocked=0`、`cheatStrongbackerLike=0`、其余 52 个 cheat 键 `null`、`preCheatResult=null`、`bpHolderConcentration=null`；无锚则 `priceBackToAlmostLaunch=null`（§5.1 golden）。
- **引擎写者与故障边界**（M1 不迁引擎，仅约束 FA 语义解释，源码 `AbstractTradingEngine` L2378–2410 / L2595–2603；`FourMemeWssTradingEngine` L3588–3610）：
  - `gateBuyPoint` 返回 `res.grade` 存在（`healthy|unhealthy|cheat`）→ 引擎先 `markCheatGateEvaluated(token, fire 时 currentVsLaunchPct（非有限→null）)`，再 `_projectCheatFactors(token,res)`（整包 set）；`res.grade` 不存在（`insufficient_ticks`/`fail`/异常/`timeout_fail_open` 无 grade）→ **不重锚、不投影**，保留上一次 FA 投影与锚（若从未成功判定则保持默认 null/0）；`timeout_fail_open` 的迟到结果有 grade 时由 late 回调补投影+重锚（L2595–2603）。
  - 投影失败（`buildFactorMap` 返回 null 等）消费侧 fail-open；FA 层不补默认值、不重算 grade。
  - `cheatBlocked` 由引擎 `blocked: res.grade === 'cheat' || _cheatBlockedTokens.has(token)` 传入（`AbstractTradingEngine` L3033）；FA 只做 `=== true → 1`，不推断拉黑态。`cheatUnhealthyGrades` 来自 service 累计计数；`strongbackerLike` 来自 service 粘滞观察值（0/1）。
  - 回测（`BacktestEngine`）零接线：不调任何 cheat/锚/FP/accountHealth/gmgnEntry setter → 上述键恒默认 null/0（唯一例外：叙事 preload 注入 rating 等，config 锁死 retryDue=0）。
- **FP 未评估**：`evaluateFactorPreBuy` 只在 `status==='assessed'` 才 `setFactorPreBuyFactors`（`AbstractTradingEngine` L2729 附近 `if (info.status === 'assessed')`）；disabled/insufficient/error/异常均不 set → 默认 `null/null`；异常时旧值保留。

### 4.6 CD381 锚与 `priceBackToAlmostLaunch`（L12037–12052；跨切片键）

```js
const _cgPc = ...; // 同上
factors.preCheatResult = _cgPc && _cgPc.grade ? _cgPc.grade : null;
if (state.tokenAddress && _cheatGatePriceAnchor && _cheatGatePriceAnchor.has(state.tokenAddress)) {
    const _anchor = _cheatGatePriceAnchor.get(state.tokenAddress);
    const _vsL = factors.currentVsLaunchPct;
    if (_vsL != null) {
        _anchor.minVsLaunch = _anchor.minVsLaunch == null ? _vsL : Math.min(_anchor.minVsLaunch, _vsL);
    }
    factors.priceBackToAlmostLaunch = _anchor.minVsLaunch != null
        ? (_anchor.minVsLaunch <= ALMOST_LAUNCH_PCT ? 1 : 0) : null;
} else {
    factors.priceBackToAlmostLaunch = null;
}
```

精确语义：

1. **无锚**（Map null / key 不存在 / `state.tokenAddress` falsy / 大小写不匹配）→ **`null`**（fail-closed；条件裸比较恒 false）。
2. **有锚**：读取本帧 `factors.currentVsLaunchPct`（T4c；完整路径恒在；值可为 number|null）：
   - `_vsL != null`（JS 宽松非空：`null`/`undefined` 跳过；**`NaN` 通过该判断**）→
     - `anchor.minVsLaunch == null`（null 或 undefined）→ 设为 `_vsL`；
     - 否则 `anchor.minVsLaunch = Math.min(anchor.minVsLaunch, _vsL)`（**只减不增**；`Math.min(x, NaN) = NaN`；`Math.min(-0, 0)` 等 JS 语义用 `jsnum`/显式实现）。
   - `_vsL == null` → 不改 min。
3. **输出**：`minVsLaunch != null ? (minVsLaunch <= 10 ? 1 : 0) : null`。
   - `min` 为 NaN（仅有 `_vsL=NaN` 时理论可达；当前 T4c 完整路径 `_relPriceBnb<=0/NaN` 产 `currentVsLaunchPct=null`，故实际不可达）→ `NaN <= 10` false → 输出 **0**（有证据零值）；`min` 为 `-0`/负 → ≤10 → 1；恰 `10` → 1；`10.000001` → 0。
4. **写副作用时序**：min 更新发生在**输出取值之前**，且发生在每次完整 build（`buildFactorMap`、`buildTriggerFactorMap` 完整路径、`processTick`/`applyWalletTick` emit 的 build、`getFactorKeys` 探针 build）。第一次 build 用当前 `currentVsLaunchPct` 推 min 并以此算输出（例如 mark(60) 后现价 8 → min=8 → 1；mark(60) 后现价 60 → min=60 → 0）。
5. **重锚/清锚**：`markCheatGateEvaluated(token, vs)` 整项覆盖为 `{minVsLaunch: finite?vs:null}`（回落史清零；探针 P10）；`mark(null)` 置 min=null，之后首个可靠 `currentVsLaunchPct` 接管（probe: mark(null)+现价 60 → 0；无 tick/无可靠价 + min null → 仍 null）；`clearCheatGatePriceAnchor(token)` 删除 key → 之后 build null。
6. **大小写 quirk**：锚 Map 写/读 API lowercase key；build 用 raw `state.tokenAddress` 查 → 大写 token 地址永远不命中（§2.3、探针 P11）。不修。
7. **子集快路径副作用（T4i 责任）**：`_buildSubsetFactorMap` L9305–9328 在 `state.tokenAddress && _cheatGatePriceAnchor && _cheatGatePriceAnchor.has(state.tokenAddress)` 时也会计算 `_curVsLaunchVal` 并更新 `anchor.minVsLaunch`（但不发射 `priceBackToAlmostLaunch` 键）；T4i 实现子集路径时必须保持此副作用（与 T4b §5.15 一致）。
8. **Rust（按 T4b r3）**：锚状态/API/纯 helper 的唯一实现归 **T4b**：`compute_price_back_to_almost_launch(vs_launch: Option<f64>, token: &str, anchors: &mut ...) -> Option<i64>`（`price_back.rs` / `SharedFaState.cheat_gate_price_anchor`；内部锚 `minVsLaunch: Option<f64>`，helper 返回键域 **integer `0|1|null`**，见 `M1-T4b-spec.md` §5.15）。**T4h 只做 full build 集成**：在 L12037–12052 调用同一 helper/锚状态取得 0/1/null 并映射为 `FactorValue::Number(0/1)` / `Null`（`build_factor_map_inner` 的 `shared` 需 `&mut SharedFaState` 以允许 min 写回）；不另实现/不复制锚 Map/API/公式。JS 语义不变：`Math.min` 用 JS 语义（任一 NaN→NaN；-0 规则），min 只减不增。T4h `fa-t4h-cheat-anchor-001` 只验收 full build 集成（T4c `currentVsLaunchPct` 接线后），不替代 T4b `fa-t4b-priceback-001`（各自必过）。

### 4.7 FP 因子买前门投影（2 键，L12060–12065）

```js
const _fp = state.tokenAddress && _factorPreBuyOverrides
    ? _factorPreBuyOverrides.get(state.tokenAddress) || null : null;
factors.factorPreBuyBlocked = _fp ? _fp.blocked : null;
factors.factorPreBuyReason = _fp ? _fp.reason : null;
```

- `_fp` 缺失/falsy → `null`/`null`。
- `_fp` truthy（对象/非对象 truthy）→ 读取属性原样：
  - `{blocked:1, reason:'fam_holding_thin'}` → `1` / `'fam_holding_thin'`；`{blocked:0, reason:null}` → `0` / `null`；
  - `{blocked:false, reason:''}` → `false` / `''`（原样，不转 0/1）；
  - `{}` → **`undefined` / `undefined`**（own-property 输出 `$jsUndefined`；探针 P12）；
  - 缺 `blocked` → `undefined`；缺 `reason` → `undefined`；
  - 非对象 truthy 字符串/数字：读属性 → `undefined`（与 issuer 同型；typed 主路径）。 
- 独立通道：`setCheatFactors`/`clearCheatFactors` 不影响 FP；反之亦然（`_test_gate_layer` spy 只验证 setter 调用）。
- `_factorPreBuyOverrides` 只有引擎 `status==='assessed'` 时 set（`AbstractTradingEngine` L2236/L2729）；disabled/insufficient/error 不 set → 默认 null（观察/审计方向）。

### 4.8 与 T4g 的边界与 neededKeys/子集路径

- T4h 投影块在 T4g 尾三键之前结束（L12065 后紧接 L12067）；T4g 的 `_noteMmShapeState(state, now, factors)` 等会读当前 factors（包含 T4h 注入值）——顺序必须保持。
- `buildTriggerFactorMap(..., neededKeys=null)` → 完整 build（含 T4h）。
- `buildTriggerFactorMap(..., neededKeys=[...])`：
  - 未持仓且全部 key 在 `_SUBSET_FAST_KEY_SET` → `_buildSubsetFactorMap`（不发射 T4h 键；若锚存在仍推进 min；T4i 实现）。
  - 其它（含持仓票或含任意非 fast 键，如 `cheatGrade`）→ `_buildFactorMap(state, now, {neededKeys})` 完整字面量路径：**T4h 67 键仍全部发射**（探针 §0.1），值与非 needed 完整路径一致；这是 T4i 的占位契约一部分（不得因 `_need` 把 T4h 键裁掉）。
- `preFilter` 出窗：`buildFactorMap` 在进入投影前返回 `null` 并 `preFilterSkipped++` → 不投影、不推进锚；`buildTriggerFactorMap` 子集路径在 `shouldSkipTickBuild` 出窗同点返回 null（T4a/T4i）。

---

## 5. 数值例与边界（全部 Node 探针实测；见 §0.2）

> 探针环境：Node v23.4.0（同 T4a fixture header），本地 `require('./src/services/FourMemeFactorAggregator')`，`logger` 空实现，零 DB 零网络。下述 `T0=1700000000000`、`FM=4496173469e-18`（`launch-price.FOURMEME_LAUNCH_PRICE_BNB`）、`addr` 默认全小写。

### 5.1 默认 golden（全停用、无注入；`fa-t4h-default-001` 期望）

空态（仅 `registerToken('0xdef',{createdAtMs:T0,totalSupply:1e9})`）与有 tick 无注入态逐键相同：

```json
{
  "cheatAbnormalBehaviorRatio": null, "cheatActivityLevel": null, "cheatAmountTiering": null,
  "cheatAnchorBuySellRatio": null, "cheatBlocked": 0, "cheatBundledDominance": null,
  "cheatBurstMaxGapSec": null, "cheatBurstSpikeConcentration": null, "cheatBurstWaveBuyBnb": null,
  "cheatBurstWaveWallets": null, "cheatBuyerWalletCount": null, "cheatClusterHoldSupplyPct": null,
  "cheatCoordinatedSellBack": null, "cheatCreatorFrontRun": null, "cheatCreatorPeakHoldSupplyPct": null,
  "cheatEqualAmountSplit": null, "cheatEqualBandHoldCircPct": null, "cheatEqualBandHoldPct": null,
  "cheatExactEqualBlockBuyPct": null, "cheatGrade": null, "cheatHoldingsBalance": null,
  "cheatInsiderSellBuyPct": null, "cheatInsiderSellPct": null, "cheatInsiderSellWallets": null,
  "cheatInsiderSupplyCodeLevel": null, "cheatInsiderSupplySell": null, "cheatMaxBlockBuyCount": null,
  "cheatMaxBlockBuyPct": null, "cheatMaxBlockPreGapSec": null, "cheatNoBuySellPct": null,
  "cheatNoBuySellVolumePctExCreator": null, "cheatNoBuySellWalletsExCreator": null,
  "cheatRouterEntryBuyPct": null, "cheatSameAmountWalletPct": null, "cheatSameBlockBuyWave": null,
  "cheatSameBlockHoldCircPct": null, "cheatSameBlockHoldPct": null, "cheatSellDispersion": null,
  "cheatSlowGrindPump": null, "cheatSpikeBuyPctInBurst": null, "cheatSpikeHoldPctAll": null,
  "cheatStallBurstWave": null, "cheatStrongBackerPressure": null, "cheatStrongbackerLike": 0,
  "cheatT1PlusClusterSupplyPct": null, "cheatTop1HoldCircPct": null, "cheatTop1HoldSupplyPct": null,
  "cheatTop1Top2FirstBuyGapSec": null, "cheatTop1Top2HoldSupplyPct": null, "cheatTop2HoldSupplyPct": null,
  "cheatUnhealthyGrades": 0, "cheatWashPair": null, "cheatWashPairBuyPct": null,
  "cheatWashPairCodeLevel": null, "cheatWashPairCount": null, "cheatWashPairSellPct": null,
  "preCheatResult": null, "bpHolderConcentration": null, "factorPreBuyBlocked": null,
  "factorPreBuyReason": null, "narrativeCategory": null, "narrativeRating": null,
  "narrativeRetryDue": 0, "narrativeRounds": 0, "narrativeSuperIp": null,
  "narrativeSuperIpSlogan": null, "issuerAccountState": null
}
```

> 复现：`node -e 'const FA=require("./src/services/FourMemeFactorAggregator");const fa=new FA({});fa.registerToken("0xdef",{createdAtMs:1700000000000,totalSupply:1e9});const f=fa.buildFactorMap("0xdef",1700060000000);console.log(JSON.stringify(f.cheatGrade),f.narrativeRating,f.narrativeRounds,f.narrativeRetryDue,f.issuerAccountState)'` → `null null 0 0 null`；完整 67 键探针见 §0.2 P1。

### 5.2 叙事注入与 retryDue 真值表（探针 P2/P3/P15/P16）

| 快照（`completedAt=T0` 除非注明；now=`T0+50000`） | rating | rounds 输出 | retryDue |
|---|---|---|---|
| 无快照 / `null` / 空对象 | null | 0 | 0 |
| `{rating:2, rounds:1, category:'project', superIp:1, recognizedEntitySlogan:0}` | 2 | 1 | 0 |
| `{rating:1, rounds:1, accountOnly:true, inFlight:false}` | 1 | 1 | 1 |
| 同上 `inFlight:true` | 1 | 1 | 0；`inFlight:'false'`/`null`/`0` → 1 |
| 同上 `accountOnly:false, corpusEmpty:false` | 1 | 1 | 0 |
| `rating:3` / `rating:9` / `rating:'1'` / `rating:null` | 3/9/'1'/null | 1/… | 均 0（严格 `===1`） |
| `{rating:1, rounds:2, completedAt:T0, accountOnly:true}` at `T0+9999` / `T0+10000` | 1 | 2 | **0 / 1**（`>=10000` 含等） |
| `{rating:1, rounds:9, accountOnly:false, corpusEmpty:true}` at `T0+9999` / `T0+10000` | 1 | 9 | **0 / 1**（noCorpus 10s 节奏；上限 10） |
| 同上 `rounds:10` at `T0+10000` | 1 | 10 | 0（`10 < 10` false） |
| `{rating:1, rounds:2, accountOnly:true, corpusEmpty:true}` at `T0+10000` | 1 | 2 | 1（两臂同真走 accountOnly 臂） |
| 同上 `rounds:3` | 1 | 3 | 0（accountOnly maxAnalyses=3 封顶；若误走 noCorpus 会翻 1） |
| `completedAt:null` / `NaN` / `Infinity` / `'1700000000000'`（字符串） | 1 | 1 | 均 0（`Number.isFinite` 仅数字有限） |
| `completedAt:T0+100000`，now=`T0+50000`（完成时刻在未来） | 1 | 1 | 0（`now - completedAt = -50000 < 10000`） |
| `{rating:1, rounds:null, completedAt:T0, accountOnly:true}` | 1 | 0 | **1**（`null < 3` → `0<3`；输出 rounds 为 0） |
| `{rating:1, rounds:undefined, …}`（字段缺省） | 1 | 0 | **0**（`undefined < 3` → NaN→false；输出 rounds 0） |
| `{rating:1, rounds:'', …}` | 1 | `''` | 1（`''→0<3`；输出 `''`） |
| `{rating:1, rounds:false, …}` | 1 | `false` | 1（`false→0`；输出 `false`） |

- config 锁死：`setNarrativeFactorConfig({intervalMs:Infinity,maxAnalyses:0,noCorpusIntervalMs:Infinity,noCorpusMaxAnalyses:0})` + rating=1/rounds=0 + `T0+1e9` → `0`（探针 P4）。
- 部分注入：先只传 `{intervalMs:5000}`（maxAnalyses 保持当前值）→ 只改 interval；非法值（0/-1/NaN/'x'/1.5/interval 'x'/max 非整数）逐键被拒（现值不变；探针 P16）。
- 默认值对象：`getNarrativeFactorDefaults()` → `{"intervalMs":10000,"maxAnalyses":3,"noCorpusIntervalMs":10000,"noCorpusMaxAnalyses":10}`；改写返回对象不影响后续默认值（探针 P16）。

### 5.3 issuer / FP 的缺失与 undefined（探针 P5/P12；`gmgnEntry` 归 T4d，见 T4d spec）

| 通道 | 快照 | 输出（含 own-property） |
|---|---|---|
| issuer | 无 / `{state:'unknown'}` / `{state:null}` | `null`（getter 对 unknown 返回 `{state:'unknown'}`） |
| issuer | `{state:'active'}` / `'deleted'` / `'tweets_gone'` | 对应字符串 |
| issuer | `{}`（缺 state）；非对象 truthy `'deleted'` | `undefined`（属性存在，编码 `$jsUndefined`） |
| FP | 无 / `null` | blocked null, reason null |
| FP | `{}` | blocked `undefined`, reason `undefined` |
| FP | `{blocked:1, reason:'x'}` / `{blocked:0, reason:null}` / `{blocked:false, reason:''}` | 1/'x' / 0/null / false/'' |
| FP | `{reason:'x'}` / `{blocked:1}` | undefined/'x' / 1/undefined |

### 5.4 作弊全量快照示例（探针 P7：`_test_cheat_gate_engine` 典型 LV/AN + codeLevels + 锚）

输入（token `0xfull`，fourmeme 平台，价格 `FM → 1.6×FM` 使 `currentVsLaunchPct=60`）：

```json
{
  "levels": {
    "equalAmountSplit": 2, "coordinatedSellBack": null, "creatorFrontRun": 1, "sellDispersion": 0,
    "stallBurstWave": 1, "amountTiering": null, "sameBlockBuyWave": 3, "insiderSupplySell": null,
    "slowGrindPump": 2, "washPair": 3, "activityLevel": 0, "bundledDominance": 2,
    "holdingsBalance": 3, "abnormalBehavior": 2, "burstSpikeConcentration": 3, "strongBackerPressure": 3
  },
  "anchors": {
    "sameBlockHoldPct": 66.1, "equalBandHoldPct": 57.2, "sameBlockHoldCircPct": 12, "equalBandHoldCircPct": 7,
    "buyerWalletCount": 12, "washPairCount": 10, "washPairSellPct": 95.1, "washPairBuyPct": 27.3,
    "top1HoldSupplyPct": 25.6, "top1HoldCircPct": 53.4, "top2HoldSupplyPct": 9.4,
    "top1Top2HoldSupplyPct": 35.0, "top1Top2FirstBuyGapSec": 1, "posHolderCount": 23,
    "top1Top2HoldCircPct": 76.1, "top3HoldCircPct": 78.5, "clusterHoldSupplyPct": 14.5,
    "t1PlusClusterSupplyPct": 40.1, "burstMaxGapSec": 65, "burstWaveBuyBnb": 1.02,
    "burstWaveWallets": 5, "noBuySellPct": 63.3, "insiderSellPct": 12.5, "insiderSellBuyPct": 2.5,
    "insiderSellWallets": 3, "noBuySellWalletsExCreator": 4, "noBuySellVolumePctExCreator": 33.3,
    "maxBlockBuyCount": 8, "maxBlockBuyPct": 58.8, "maxBlockPreGapSec": 412, "sameAmountWalletPct": 66.7,
    "creatorPeakHoldSupplyPct": 35.2, "spikeBuyPctInBurst": 99.3, "spikeHoldPctAll": 96.7,
    "anchorBuySellRatio": 4.74, "routerEntryBuyPct": 42.9, "exactEqualBlockBuyPct": 18.2
  },
  "grade": "unhealthy", "unhealthyGrades": 2, "blocked": false, "strongbackerLike": 1,
  "codeLevels": { "washPair": {"level": 3}, "insiderSupplySell": {"level": 1} }
}
```

`buildFactorMap` 作弊块输出（**逐键实测**；与 §1.2 表公式一致）：

```
cheatGrade=1, cheatUnhealthyGrades=2, cheatBlocked=0,
cheatWashPairCodeLevel=3, cheatInsiderSupplyCodeLevel=1,
cheatEqualAmountSplit=2, cheatCoordinatedSellBack=null, cheatCreatorFrontRun=1, cheatSellDispersion=0,
cheatStallBurstWave=1, cheatAmountTiering=null, cheatSameBlockBuyWave=3, cheatInsiderSupplySell=null,
cheatSlowGrindPump=2, cheatWashPair=3, cheatHoldingsBalance=3, cheatBurstSpikeConcentration=3,
cheatStrongBackerPressure=3, cheatActivityLevel=0, cheatBundledDominance=2,
cheatSameBlockHoldPct=66.1, cheatEqualBandHoldPct=57.2, cheatSameBlockHoldCircPct=12,
cheatEqualBandHoldCircPct=7, cheatBuyerWalletCount=12, cheatWashPairCount=10, cheatWashPairSellPct=95.1,
cheatWashPairBuyPct=27.3, cheatTop1HoldSupplyPct=25.6, cheatTop1HoldCircPct=53.4,
cheatTop2HoldSupplyPct=9.4, cheatTop1Top2HoldSupplyPct=35, cheatTop1Top2FirstBuyGapSec=1,
cheatClusterHoldSupplyPct=14.5, cheatT1PlusClusterSupplyPct=40.1, cheatBurstMaxGapSec=65,
cheatBurstWaveBuyBnb=1.02, cheatBurstWaveWallets=5, cheatNoBuySellPct=63.3,
cheatInsiderSellPct=12.5, cheatInsiderSellBuyPct=2.5, cheatInsiderSellWallets=3,
cheatNoBuySellWalletsExCreator=4, cheatNoBuySellVolumePctExCreator=33.3, cheatAbnormalBehaviorRatio=2,
cheatMaxBlockBuyCount=8, cheatMaxBlockBuyPct=58.8, cheatMaxBlockPreGapSec=412,
cheatSameAmountWalletPct=66.7, cheatCreatorPeakHoldSupplyPct=35.2, cheatSpikeBuyPctInBurst=99.3,
cheatSpikeHoldPctAll=96.7, cheatAnchorBuySellRatio=4.74,
cheatStrongbackerLike=1, cheatExactEqualBlockBuyPct=18.2, cheatRouterEntryBuyPct=42.9,
preCheatResult='unhealthy', bpHolderConcentration=3
```

> 注：当前 writer `levelsFromObservation` **不含** `abnormalBehavior`/`burstSpikeConcentration`/`holdingsBalance`/`creatorFrontRun`/`bundledDominance`/`strongBackerPressure` 六键，上例是历史/手工快照形状（用于锁透传）；真实生产这些键为 `null`。`bpHolderConcentration=3` 因 vsLaunch=+60 不过价格豁免（>10）。

退化解（P8）：`{}` → cheatGrade null / unhealthyGrades 0 / blocked 0 / strongbackerLike 0 / 其它 null；`{grade:'bogus'}` → cheatGrade null 但 preCheatResult `'bogus'`；`{grade:'unhealthy', unhealthyGrades:'2', blocked:1, strongbackerLike:2}` → 1 / `'2'` / 0 / 0。

### 5.5 `bpHolderConcentration` 数值例（探针 P9）

| `_an` 关键输入 | vsLaunch（factors.currentVsLaunchPct） | 输出 |
|---|---:|---:|
| 完整 AN（posHolderCount 23，top1 53.4，前二 76.1，前三 78.5） | 60 | **3**（monopoly_sat） |
| 同 AN | 5 / 10（fourmeme 平台可构造；0 亦豁免） | **2**（price_exempt，level 3→2） |
| 同 AN | null | **3**（缺席不豁免） |
| `{posHolderCount:2, top1HoldCircPct:95, buyerWalletCount:12}` | null | **3**（solo_control） |
| `{posHolderCount:3, top1HoldCircPct:95, buyerWalletCount:5}` | 60 | **2**（≤5 豁免域：small_pool_over） |
| `{posHolderCount:7, top1HoldCircPct:50, sameBlockHoldCircPct:55}` | 60 | **3**（monopoly_cluster） |
| `{posHolderCount:7, top1HoldCircPct:50}` | 60 | **2**（monopoly_unsupported） |
| `{}` / `anchors:null` / `{posHolderCount:20}`（top1/2/3 全 null） | 任意 | **null**（unrated） |

> 负值 vsLaunch（如 -5）注意：fourmeme 平台 `_floorLaunchPriceBnb` 取滚动最低价，回落 tick 的 `currentVsLaunchPct` 不会为负（实测先 `1.6×FM` 再 `0.95×FM` → `currentVsLaunchPct=0` 而非 -5）；负值用例须用未知/gang 平台（走首可靠价回落，实测可得负值如 -40.63，恰 -5 需按首/次价比例构造）。`judgeHolderConcentration` 的负值豁免分支（`D2_price_exempt_negative_5`）已由 core fixture `holder_concentration_judge_table` 覆盖；T4h 端到端用 fourmeme 的 0/正值 + null 验证耦合。

### 5.6 锚轨迹数值例（CD381，探针 P10/P11）

> 归属说明（Lead/T4b r3）：锚 API 与纯 helper（`compute_price_back_to_almost_launch` 返回 integer `0|1|null`）由 T4b 实现并以 `fa-t4b-priceback-001` 验收；下表为 JS 实测轨迹，T4h 仅将其作为 **full build 集成**（`fa-t4h-cheat-anchor-001`，T4c 接线后）与 min 推进副作用的期望。

前置：`0xrl2` 注册 `platform:'fourmeme'`；tick1 `price=FM`（发行价 0%），tick2 `price=FM*1.6`（+60%）。`FA.getCheatGatePriceAnchor('0xrl2')` 读 min。

| 步骤 | 操作 | 输出 `priceBackToAlmostLaunch` | anchor `minVsLaunch` |
|---|---|---:|---:|
| 1 | 无锚 build（现价 +60） | `null` | 无（get ⇒ `null`） |
| 2 | `markCheatGateEvaluated('0xrl2', 60)` → build（现价 +60） | `0` | 60 |
| 3 | tick 价格 `FM*1.08`（+8）→ build | `1`（8 ≤ 10） | 8（Math.min） |
| 4 | tick 回到 `FM*1.6`（+60）→ build（不重锚） | `1` | 8（只减不增） |
| 5 | `markCheatGateEvaluated('0xrl2', 60)` → build | `0`（重锚复位） | 60 |
| 6 | `markCheatGateEvaluated('0xrl2', null)`（min=null）→ build（现价 +60） | `0`（首个可靠价接管 min=60） | 60 |
| 7 | `clearCheatGatePriceAnchor('0xrl2')`（返回 true）→ build | `null` | 无（get ⇒ `null`） |
| 8 | 新 token 无 tick：`mark(null)` → build | `null` | null |
| 9 | 新 token 无 tick：`mark(60)` → build | `0` | 60 |
| 10 | 现价 +60：`mark(10)` → build | `1`（恰 10 含等） | 10（若 min 仍 10） |
| 11 | 现价 +60：`mark(10.000001)` → build | `0` | 10.000001 |
| 12 | 现价 +60：`mark(-3)` → build | `1`（-3 ≤ 10） | -3 |
| 13 | `mark('5')`/`mark(NaN)`/`mark(Infinity)`/`mark(null)` → get | — | `{minVsLaunch:null}`（仅 `Number.isFinite` 数值接受） |
| 14 | `mark(-0)` → get | — | `{minVsLaunch:-0}`（`Object.is` true；JSON.stringify 显示 0；fixture 编码 `$jsNumber:"-0"`） |
| 15 | `markCheatGateEvaluated('', 5)` / `mark(null,5)` / `mark(0,5)` | — | 返回 `false`，不写入 |
| 16 | 大写 token `0xRL`（state 原样）`mark('0xRL',60)` 后 build | **`null`**（raw lookup miss） | `get('0xRL')`/`get('0xrl')` 均 `{minVsLaunch:60}` |

> 复现命令（核心链路）：
> ```bash
> node -e '
> const FA=require("./src/services/FourMemeFactorAggregator");const FM=require("./src/market-analysis/launch-price").FOURMEME_LAUNCH_PRICE_BNB;
> const T0=1700000000000,fa=new FA({},{info(){},warn(){},error(){}});
> fa.registerToken("0xrl2",{createdAtMs:T0,totalSupply:1e9,platform:"fourmeme"});
> const tk=(p,h,t,l)=>fa.processTick({token_address:"0xrl2",trade_type:"buy",trader_address:"0xt",price_bnb:p,price_usd:1,bnb_amount:0.01,token_amount:1e6,block_number:1,timestamp:t,tx_hash:h,log_index:l,price_outlier:false},{emitFactors:false});
> tk(FM,"t1",T0+1000,0);tk(FM*1.6,"t2",T0+2000,1);
> console.log(fa.buildFactorMap("0xrl2",T0+2100).priceBackToAlmostLaunch);
> FA.markCheatGateEvaluated("0xrl2",60);console.log(fa.buildFactorMap("0xrl2",T0+2200).priceBackToAlmostLaunch);
> tk(FM*1.08,"t3",T0+3000,2);console.log(fa.buildFactorMap("0xrl2",T0+3100).priceBackToAlmostLaunch);
> console.log(JSON.stringify(FA.getCheatGatePriceAnchor("0xrl2")));'
> ```
> 实测输出：`null` / `0` / `1` / `{"minVsLaunch":8}`；完整 P10 表见 §0.2。

### 5.7 跨实例 / 覆盖 / 清理 / prune 行为例（探针 P13/P14）

- **模块级共享**：fa1/fa2 两实例，`setCheatFactors(addr,{grade:'cheat',blocked:true})` → `fa1.buildFactorMap(...).cheatGrade=2`、`fa2` 同样 2。
- **整包替换**：再 `setCheatFactors(addr,{grade:'healthy'})` → 两实例 `cheatGrade=0, cheatUnhealthyGrades=0`（旧 `blocked:true` 不残留 → `cheatBlocked=0`）。
- **getter truthy 过滤**：`set*(addr, null)` / `false` 后 `get*` 返回 `null`（存储仍在 Map 内），`clear*` 返回 `true`。
- **clear 返回值**：从未 set 过任何 token（模块槽 `null`）→ `clear*(addr)` 返回 `false`；set 过 Map 已建但删未知 token → `false`；删存在 token → `true`，再删 → `false`。
- **prune 不清 override**：`setNarrativeFactors('0xpr',{rating:3,...})` + `markCheatGateEvaluated('0xpr',60)` → `pruneStaleTokens(1000,new Set(),T0+5000)` 返回 1 → `buildFactorMap('0xpr',...)` 返回 `null`（无 state）→ `registerToken('0xpr',...)` → build 得 `narrativeRating=3`、anchor `{minVsLaunch:60}`、`priceBackToAlmostLaunch=0`（重建后的新 state 无 tick：min 仍 60 → `60 <= 10` false → 0；说明 override/锚未被 prune 清掉）。
- **默认值 copy**：`getNarrativeFactorDefaults()` 修改 `intervalMs` 不影响后续调用（§5.2）。

### 5.8 畸形输入 / 缺失 vs null 汇总（必测边界）

| 输入情形 | JS 结果 |
|---|---|
| snapshot 字段显式为 `undefined`（fixture `{"$jsUndefined":true}`） | 所有读点等价缺字段（`??` 生效；`rounds` 比较为 NaN；非 `?.` 属性读得 undefined → 输出 $jsUndefined） |
| snapshot 整体 `null`/`false`/`0`/`''` | `map.get || null` 视为未回填：getter `null`；build 默认值；**setter 仍返回 true** |
| snapshot 整体 truthy 非对象（如 `'str'`） | `_nar/_ah/_cg/_fp` truthy；属性读均 undefined（`narrativeRating`→null via `??`；`issuerAccountState`→undefined；`cheat` 除 0/null 默认外全 null；`factorPreBuy` 两键 undefined；`preCheatResult` null；`gmgnEntry` 归 T4d 另测） |
| `levels`/`anchors` 非对象 truthy（如 `1`/`'x'`） | 各字段读 undefined → `?? null` → 全 null；`codeLevels.washPair` 同理若 truthy 非对象 → null |
| `bpHolderConcentration` 的 `_an` 非对象 truthy（如 `5`） | judge 输入全 null → `unrated` → level null |
| `gmgnEntry` 通道（归 T4d） | 不在 T4h 表格/单测/对拍范围；见 `M1-T4d-spec.md` |
| `completedAt` 非 finite | `Number.isFinite` false → retryDue 0 |
| `cheatBlocked`=1 / `'true'` / `strongbackerLike`=true / 2 | 0 / 0 |
| `cheatGrade`未知串 `'bogus'` | cheatGrade null；preCheatResult `'bogus'` |
| `narrativeRating` NaN/±Infinity/布尔/字符串 | 输出原样（fixture 编码 `$jsNumber`/bool/string；不转 null，因 `??` 非 nullish） |
| 输出 `-0` | `JSON.stringify` 显示 0，但 codec encode 对 `-0` 输出 `{"$jsNumber":"-0"}`（`Object.is` 保留） |

---

## 6. 停用服务耦合、默认值与对拍要求

### 6.1 停用服务清单（Gate 0 不迁，但 FA 投影键必须保留）

| 停用/未迁服务 | FA 键/通道 | 默认（无注入） | 说明 |
|---|---|---|---|
| 叙事引擎（NarrativeAnalyzer/Jev/prefetch/重试状态机） | 叙事 6 键 + config | rating null / rounds 0 / retryDue 0 / category null / superIp null / slogan null | 引擎不迁；M1 仅 FA 投影 + 注入面。`tweetAuthorType=0`、`dataCollectionRound` 属 T4a（已实现） |
| AccountHealthMonitor | `issuerAccountState` | null | `unknown`→null fail-open；引擎 writer 不迁 |
| GmgnEntryCheckService（**归 T4d 单一实现**） | `gmgnEntry*` 5 键（跨切片） | checked 0 / present null / counts null | T4h 不实现/不投影/不设默认；口径、默认与对拍见 `M1-T4d-spec.md`；T4h 只在顺序槽引用 T4d 输出 |
| CheatCheckService / Jev / CheatGate 门 | cheat 56 + preCheatResult + bpHolderConcentration + 锚 + `priceBackToAlmostLaunch` | 56 cheat 中 grade/unhealthyGrades/blocked/strongbackerLike 默认 null/0；其余 null；preCheat null；bp null；priceBack null | 服务不迁；FA 纯投影/锚；回测未接线（默认全 null/0） |
| FP 因子门（factor-pre-buy-check，M3） | `factorPreBuyBlocked/Reason` | null/null | 投影独立通道；服务不迁 |
| `gmgnWalletStats` / `onlineProfile` / `gmgnPreBuy` | **无 FA 因子键** | — | `participantProfile` 仅 signal metadata；onlineProfile 仅消费 `_maintainCls` 轨迹（T4a `maintainClassifierTracks` 开关，不产 490 键） |
| story/gang 等其它停用 | 无本片键 | — | `platform='gang'` 分支保留（T4a Q7） |

### 6.2 默认投影的硬要求

- **不得删键、不得以"停用=可省略"处理**；停用服务默认值必须在 `fa-t4h-default-001` golden 中逐键锁定（§5.1）。
- fail-closed / fail-open 方向（消费侧条件语义，FA 只产值）：
  - `narrativeRating=null` → `narrativeRating == 2 OR == 3` 恒 false（fail-closed 不买）；
  - `issuerAccountState=null` → `== 'deleted' / 'tweets_gone'` 恒 false（fail-open 不误卖）；
  - `gmgnEntryPresent=null`（T4d 归属）→ `gmgnEntryChecked == 1 AND gmgnEntryPresent == 0` 恒 false（fail-open 不误卖）；T4h 不实现该 5 键；
  - `cheatGrade=null`/`cheat*` null → 裸比较恒 false；放行须显式 `cheatGrade IS NULL OR` 臂（消费侧责任）；
  - `preCheatResult=null` / `priceBackToAlmostLaunch=null` → recheckCondition 裸比较恒 false（无锚不触发重检，fail-closed）；
  - `factorPreBuyBlocked=null` → 未评估（观察侧）。
- 回测零接线：`BacktestEngine` 不调用 `setCheatFactors`/`setAccountHealthFactors`/`setGmgnEntryFactors`/`setFactorPreBuyFactors`/`markCheatGateEvaluated`（`_test_fa_issuer_account_state` E2、`_test_gmgn_entry_check` D5 锁定）；仅 `_preloadNarrativeRows` 注入叙事快照（forensic snapshot 用途；config 锁死 retryDue=0）。`_test_fa_narrative_factors` G2/G3 锁定回测锁死形状与实时全传。
- 生产引擎 stop 清除点（M4/M5 参考）：`FourMemeWssTradingEngine` L1993–2034（narrative/cheat/anchor/FP/accountHealth/gmgnEntry 逐 token 清）；`BacktestEngine` L2798 清 narrative。M1 FA 不实现清理；`SharedFaState` 进程级共享在 fixture 中通过每例新建/`reset_for_test` 隔离。

---

## 7. 对拍 fixture、测试锚、Rust 结构与验收

### 7.1 Fixture 录制（沿用 T4a §9.1 / 编码协议）

- 目录：`rust/fixtures/fa/t4h/`（小 fixture 进 git）；录制脚本建议 `scripts/rust-parity/record-fa-t4h-fixtures.cjs` + `fa-t4h-fixture-harness.cjs`（复用 `core-fixture-codec.cjs`；或按 T4b §8.1 提议把 T4a harness 参数化——见 7.2）。
- 顶层元数据：`fixtureId, slice:"M1-T4h", schemaVersion:1, baselineCommit:"093732b3", nodeVersion, generatedBy, sourceSha256, projection, config, clock, shared, ops, expect`。
- `sourceSha256`（基线实测）：
  - `src/services/FourMemeFactorAggregator.js`: `46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f`
  - `src/market-analysis/cheat-grade.js`: `1b305b4c37ce4729e0523b176f983fb88cd3faada5b9c79daec358946c6387bd`
  - `src/market-analysis/holder-concentration-factor.js`: `1a88f1d2882588f6576347f0b26948aaa2f1dfc6fe4f87afea2f359f0471a227`
  - 可选（快照形态来源）：`cheat-shadow-judge.js` `5f2fe79fa2e6b90b273dc3f4b8f0e381c78d23aa066224c6f801925011abf0ae`、`CheatCheckService.js` `f4e3d83e42daa30fd6e3a57763d8358a8c43147b14025f87162e3b9144236fa9`
- `projection`：`{sliceKeys: <§1.2 67 键顺序>, sliceKeyCount: 67, sliceKeySha256:"8246f95e…0a00", fullFactorsProjected: true}`；**跨切片 T4b 键 `priceBackToAlmostLaunch` 不进 `sliceKeys`**（67 键 sha 不变），如需在 fixture 中断言它，在**顶层另设** `integrationKeys:["priceBackToAlmostLaunch"]`（缺省/`[]`=不投影跨切片键）；投影键集恒为 `projectionKeys = sliceKeys ∪ integrationKeys`（67 或 68 键），`expect[snap]` 与 `events[].factors` 的键集都必须**精确等于** `projectionKeys`（`compare.cjs` 键集严格一致）。`fullFactorsProjected: true` 表示录制时逐键断言 JS `factors` 对 `projectionKeys` 全部 own-property 存在（值为 `undefined` 时编码 `$jsUndefined`，不视为缺席）。`fa-t4h-cheat-anchor-001` 等依赖 T4c 的 fixture 另在头部记 `dependsOn:["M1-T4c"]` 与录制时 T4c 源 sha/版本（`currentVsLaunchPct` 接线后录制）。
- 编码协议：`$jsNumber`（NaN/±Infinity/-0）、`$jsUndefined`、`$jsSet`、`$jsMap`、`$jsThrow`；snapshot 输入可含 `$jsNumber`/`$jsUndefined`；期望输出 `undefined` 必须 `$jsUndefined`；缺失键 ≠ null。
- `clock.nowMs` 固定；所有 build op 显式给 `now`；`narrativeRetryDue` 由 op `now` 驱动。

### 7.2 Harness 改动（可执行清单）

当前 `scripts/rust-parity/fa-t4a-fixture-harness.cjs` 硬编码 `T4A_KEYS`(38)、`projectFactors` 只投影 38 键、`getFactorKeys` 硬断言 61 键——T4h 必须参数化或新建 `fa-t4h-fixture-harness.cjs`（推荐复用 T4b §8.1 的 slice 参数化方案，统一为 `fa-fixture-harness.cjs`，兼容 T4a/T4b/T4c/T4h 各 slice）。

**新增 op（全部静态 class 方法调用 `this.FA.<method>`；`newFa` 创建的实例共享同一模块/SharedFaState）：**

| op | 参数 | JS 调用 / 返回捕获 |
|---|---|---|
| `setNarrativeFactors` | `{token, snapshot}` | `FA.setNarrativeFactors(token, decode(snapshot))` → bool |
| `getNarrativeFactors` | `{token}` | 返回 snapshot 或 null（codec 编码） |
| `clearNarrativeFactors` | `{token}` | bool |
| `setAccountHealthFactors` / `getAccountHealthFactors` / `clearAccountHealthFactors` | 同上 | 同上 |
| `setCheatFactors` / `getCheatFactors` / `clearCheatFactors` | 同上 | 同上 |
| `setFactorPreBuyFactors` / `getFactorPreBuyFactors` / `clearFactorPreBuyFactors` | 同上 | 同上 |
| `markCheatGateEvaluated`（T4b API；T4h fixture 仅作 setup/集成） | `{token, vsLaunchPct}`（数值/`$jsNumber`/null/字符串） | bool；`vsLaunchPct` 缺省为 `undefined`（可测） |
| `getCheatGatePriceAnchor`（T4b API，观察用） | `{token}`（可 null/空串/大小写） | `{minVsLaunch}` 或 null |
| `clearCheatGatePriceAnchor`（T4b API，setup） | `{token}` | bool |
| `setNarrativeFactorConfig` | `{cfg}`（可含 `$jsNumber:Infinity`；null/缺省） | undefined |
| `getNarrativeFactorDefaults` | `{}` | 四键对象副本 |

> T4d 归属 ops：`setGmgnEntryFactors` / `getGmgnEntryFactors` / `clearGmgnEntryFactors` **不在 T4h harness/fixture**，归 T4d harness（`M1-T4d-spec.md` §8）；T4h 不录这 3 op、期望中不检查 gmgnEntry 5 键。
> T4b 归属：锚 3 op/helper 的实现与真值表验收归 T4b（`fa-t4b-priceback-001`）；T4h harness 仅在 `fa-t4h-cheat-anchor-001` 中以 `mark/clear/get` 作 setup 并断言 **full build 集成** 的 `priceBackToAlmostLaunch` 与 min 副作用。

**沿用 ops**：`registerToken`、`processTick`（emitFactors/deferWallet）、`applyWalletTick`、`buildFactorMap`、`buildTriggerFactorMap`（T4h fixture 用 `neededKeys=null`；非 null 用例归 T4i 或联调）、`getFactorKeys`、`getStats`、`getTokenState`（可选）、`patchTokenState`、`pruneStaleTokens`、`newFa`、`useInstance`、`resetShared`。

**参数化/行为要点**：
- `projectFactors(factors, projectionKeys)` 对 `projectionKeys = sliceKeys ∪ integrationKeys` 全部键检查 `hasOwnProperty`（**不是 `!== undefined`**），值为 `undefined` 时编码 `$jsUndefined`；`events[].factors` 与 build/processTick/applyWalletTick 返回值用同一投影。`integrationKeys` 缺省 `[]`（T4h 67 键）；仅 `fa-t4h-projections-001` 与 `fa-t4h-cheat-anchor-001` 显式声明 `["priceBackToAlmostLaunch"]`（68 键）。`sliceKeyCount:67` / `sliceKeySha256` 始终指向 67 键清单。
- `getFactorKeys`：记录 JS oracle `fullKeyCount=490`、`fullKeysSha256=07d95b24…`；T4h fixture 的 slice 断言仅检查 `set.has(k)` ∀67（不硬断言 61/143 等其它切片并集键数）；preFilter/feed off 空实例条件保持（T4h `getFactorKeys` 用例限空实例）。
- `resetShared`：JS 无清 override API；现有 T4a `resetShared` 只 reload 模块并清 fresh/market/rosters，**不会清旧实例闭包里的旧模块 Map**。T4h 规定：fixture 内跨用例隔离以「每 fixture fresh module reload + 显式 `clear*` ops」为准；若 `resetShared` 后还需使用 override 状态，必须重新 `newFa`（新实例使用 reload 后的新类/module）并断言旧实例不再被使用；或对已知 token 显式 clear。Rust `SharedFaState::reset_for_test()` 一次清全部（等价 fresh 模块），在 fixture runner 每例新建 shared 即可；Rust harness 不得依赖 JS `resetShared` 的 reload 细节做 override 清理对拍。
- 多实例共享：同一 fixture 内 `newFa faA` / `faB` 共用同一 `SharedFaState`（JS 同模块）；`fa-t4h-shared-001` 断言两实例看到同一 snapshot/锚；Rust 每 fixture 新建 `Arc<Mutex<SharedFaState>>` 供全部实例共享。
- `expectIds` 校验（同 T4b 提议）：`def.expect` 键集合恒等于声明 `expectIds`；events 期望条数/顺序显式声明。

### 7.3 Rust harness / encode 改动清单

1. `types.rs`：`FactorValue` 增 `Bool(bool)`、`Undefined`；`encode.rs`/`project_factors` 编码 `Undefined → {"$jsUndefined":true}`、`Bool → Value::Bool`；`FactorMap` helper（如 `insert_bool/insert_undefined`）。T4a 既有 fixtures 必须零 diff。
2. `shared.rs`：新增 **T4h 14 个方法**（4 快照通道×3 + config 2；§3.4）；`CheatGateAnchor` 强类型 + `IndexMap`（lowercase key）归 T4b `price_back.rs`/shared 接口；`gmgn_entry_overrides`/3 API 归 T4d（T4h 不新增/不改其语义）；`narrative_factor_config` 已有（确认四键 f64/默认值/序列化）；`reset_for_test` 已覆盖。
3. `factor_map.rs`：新增 `project_injections(factors: &mut FactorMap, state: &TokenState, now_ms: i64, shared: &mut SharedFaState)`（或拆 `injections.rs`：`project_narrative`, `project_issuer`, `project_cheat`, `project_pre_cheat_and_price_back`, `project_factor_pre_buy`, `judge_holder...` 薄封装；**不含 `project_gmgn_entry`**），在 `_buildFactorMap` 尾部 T4g 之前调用；**无条件执行**（不看 `needed_keys`）。在 issuer 与 cheat 之间的顺序槽 11834–11856 调用 **T4d 的 gmgnEntry 投影**（`gmgn_entry.rs`，由 T4d 提供；不得在 T4h 复制）。签名 `build_factor_map_inner(... shared: &mut SharedFaState ...)`；所有调用点（`lifecycle.rs`/`process_tick.rs`/`wallet.rs`）改 mutable guard。
4. `injections.rs` 读取工具：复用 `util::{value_truthy, value_strict_number_opt, value_is_nullish, value_to_number, value_string_opt}` + `jsnum::{decode_value, to_number_value, encode_number, encode_value}`；`FactorValue` 从 snapshot 值透传的转换函数 `factor_value_from_js_field(Option<&Value>)`：missing/$jsUndefined→Undefined，Null→Null，Number→Number，String→StrOwned，Bool→Bool，`$jsNumber`标记→Number，其它嵌套值→按 `jsOnly` 排除（typed 主路径不出现）；`?? null` helper 把 Undefined/Null→Null。
5. `holder_concentration.rs`：薄封装 `pub use richer_core::fa_shared_constants::{judge_holder_concentration, HolderConcentrationJudgment, ...}`（或本 crate re-export 常量 + judge）；不复制核心逻辑；单测引用 core fixture id（不双录）。
6. `cheat_level_scores`：直接调用 `richer_core::fa_shared_constants::cheat_grade_score_value`（canonical 字符串；未知/非串→None）。**不**在 T4a `lib.rs` 重导出 T4h 专用 API 之外新增全局状态。
7. `encode.rs` / Rust parity harness：新增 7.2 的 T4h 快照/config/锚（setup）ops 分发与 expect 编码；`get_*` 返回 stored `Value` 经 truthy 过滤后克隆（编码原样）；anchor getter 编码 `{minVsLaunch}`（-0 → `$jsNumber:"-0"`；null → null）；T4h 不实现 gmgnEntry ops/投影（T4d 负责）。
8. `build_factor_map_inner` 的 `shared` 现为 `&SharedFaState`；改 `&mut` 是 T4h 与 T4g/T4i 的**共享前置**——T4b/T4c/T4d 若早于 T4h 落码，需预留可变 guard 或在 T4h PR 中统一修改并跑全部既有 fixtures。

### 7.4 必含 fixture 清单（`fa-t4h-*`）

| fixture id | 场景 | 关键断言 / 覆盖 |
|---|---|---|
| `fa-t4h-default-001` | **全停用默认快照 golden**：仅 `registerToken`（createdAtMs=T0）后 `buildFactorMap(T0+60000)`；另加一有 tick 无注入的检查点对照 | §5.1 67 键 golden（62 null + 5 zero）；全部 own-property 存在；`getFactorKeys` 含 67 键（oracle 490/sha） |
| `fa-t4h-projections-001` | 单 token `0xfull`（全小写）fourmeme 平台：tick `FM`@T0+1000、`1.6×FM`@T0+2000，`markCheatGateEvaluated('0xfull', 60)`@T0+2500（setup），build@T0+3000 → `currentVsLaunchPct=60`；同时注入叙事/账号/cheat(§5.4 LV/AN/codeLevels/SB1)/FP；不注入/不期望 `gmgnEntry` 5 键（归 T4d）。**`projection.integrationKeys:["priceBackToAlmostLaunch"]`** | 投影 68 键 = T4h 67 键 + `priceBackToAlmostLaunch`（此处期望 `0`，因 min=60>10）逐键值（§5.4/§5.1）；事件 factors 用同一 68 键投影（不含 gmgnEntry）；gmgnEntry 期望归 T4d fixture |
| `fa-t4h-narrative-001` | 叙事 set/get/clear 生命周期、覆盖、isolated token、retryDue 真值表（P3/P15）、config 启/锁/部分注入/非法拒绝/默认值副本（P4/P16）、`$jsUndefined`/falsy snapshot | narrative 6 键全值/边界（§5.2）；getter 返回值；`narrativeRetryDue` 0/1 全表；config 四键独立与 Infinity |
| `fa-t4h-issuer-001` | active/deleted/tweets_gone/unknown/null/missing/非对象 truthy/空串/数字；getter 保留 unknown 原值；clear | `issuerAccountState` 全值 + `$jsUndefined`（§5.3）；set/get/clear 返回 |
| `fa-t4h-cheat-001` | 典型 LV/AN/codeLevels/SB1（§5.4）；`{}`/grade 三档/未知/null/空串/0/`__proto__`(jsOnly)；blocked 严格；strongbackerLike 严格；levels/anchors null vs `{}`；levels/anchors 值 0/null/缺字段/字符串；codeLevels 变体；退役键携带 vs 缺席；get/clear | 56 cheat 键全值（§5.4/P8）；`preCheatResult` truthy 透传；bpHolder 见下 |
| `fa-t4h-bpholder-001` | `bpHolderConcentration` 端到端：`_an` 7 锚在/缺/`{}`/null/非对象；vsLaunch（T4c currentVsLaunchPct）60/5/0/10/10.5/null（fourmeme 可构造的 0/正值与 null）；**负值豁免分支不靠 fourmeme 构造**（fourmeme `_floorLaunchPriceBnb` 取滚动最低价，回落 tick 的 currentVsLaunchPct 不为负；需求负值须未知/gang 平台按首/次价比例构造），负值由 core fixture `holder_concentration_judge_table` 的 `D2_price_exempt_negative_5` 覆盖 | 输出 0–3/null（§5.5）；core fixture `holder_concentration_judge_table` 引用不重录（只验 FA 取 `.level` + vsLaunch 耦合；fourmeme 下 0/正值 + null） |
| `fa-t4h-cheat-anchor-001` | **T4h full build 集成验收**（T4b r3 分片；头部 `dependsOn:["M1-T4c"]` 并记 T4c 源 sha/版本，**须在 T4c `currentVsLaunchPct` 接线后录制**）：以 T4b 锚 API `mark/clear` 作 setup，跑 §5.6 全轨迹的 full build 集成（无锚/60→0/+8→1/min 单调/重锚/清锚/无 tick/无可靠价/边界 10/大写 raw lookup miss/共享实例）。**`projection.integrationKeys:["priceBackToAlmostLaunch"]`** | 投影 68 键 = T4h 67 键 + `priceBackToAlmostLaunch`：full build 级 null/0/1/边界与 anchor min 推进副作用；锚 API 返回/helper 真值表归 T4b `fa-t4b-priceback-001`（各自必过，不替代）；T4h 不重写 helper/锚逻辑 |
| ~~`fa-t4h-gmgnentry-001`~~ | **取消（归 T4d）** | `gmgnEntry*` 5 键投影/默认/API/fixtures 全部由 `M1-T4d-spec.md` 实现与验收；T4h 不录该 fixture、ops、期望 |
| `fa-t4h-factorprebuy-001` | pass/blocked/`{}`/缺字段/`{blocked:false,reason:''}`/非对象 truthy；set/get/clear；与 cheat 通道互不覆盖（先 set cheat 再 set FP、反向） | 2 键值 + `$jsUndefined`（§5.3）；独立通道性 |
| `fa-t4h-malformed-001` | 各通道 `{}`/缺字段/null 字段/`$jsUndefined` 字段/整体 falsy snapshot/整体真值非对象/`levels` 非对象/`rounds` null/''/false/`completedAt` NaN/Inf/字符串；`$jsNumber`/`$jsUndefined` 编码输出 | §5.8 全表；own-property/undefined 编码；非规范对象字段标 `jsOnly` |
| `fa-t4h-shared-lifecycle-001` | `newFa faA/faB` 共享；覆盖整包替换；getter 引用/truthy；T4h 四通道 clear 返回矩阵（map null vs empty）；`pruneStaleTokens` 后 re-register 保留 override；`setNarrativeFactorConfig` 跨实例共享（不含 gmgnEntry/锚测试） | §5.7（gmgnEntry 行归 T4d）；两实例同值；clear bool；prune 保留 |
| `fa-t4h-neededkeys-001`（T4i 联调/可标 slice:"M1-T4i"；`integrationKeys: []` 仅 67 键，避免子集路径无 `priceBackToAlmostLaunch` 的键集歧义） | `buildTriggerFactorMap(token,now,['cheatGrade'])`（完整带 neededKeys）→ 67 键全在且值同完整 build；`['age']` 未持仓子集 → 返回恰 `['age']` 无 T4h 键；有锚时子集路径更新 min（副作用，经 `getCheatGatePriceAnchor` 或后续完整 build 单独检查） | §0.1 实测 + §4.6 #7；T4i 验收口径（不在此 fixture 混入 priceBack 期望槽） |
| `fa-t4h-keys-001` | 空实例 `getFactorKeys()`（preFilter=null/feed off） | 67 键全在探针集；oracle 490/sha 记录 |
| `fa-t4h-random-001..N`（可选） | 确定性 PRNG 注入快照 + build 交错；覆盖 nil/边界/多 token | 与 JS 逐键对拍；排除对象字段/原型的 `jsOnly` 值；非有限编码 `$jsNumber` |
| `fa-large-t4h-001..`（可选，182） | 真实窗口 token 流 + 注入快照检查点 | 大文件不进 git，登记 `fixture-index.json` |

> 投影槽位约定汇总：所有 `fa-t4h-*` fixture 顶层 `projection.sliceKeys`=/§1.2 67 键、`sliceKeyCount:67`、`sliceKeySha256:8246f95e…0a00`；`projection.integrationKeys` 缺省 `[]`（投影 67 键），仅 `fa-t4h-projections-001` 与 `fa-t4h-cheat-anchor-001` 为 `["priceBackToAlmostLaunch"]`（投影 68 键）；`expect` 键集必须精确等于 `sliceKeys ∪ integrationKeys`。

### 7.5 现有 JS 测试锚（实测重放范围与基线红）

**独立运行结果（2026-12-24 本地，零 DB/零网络）**：

| 测试 | 结果 | 与 T4h 的关系 / 重放范围 |
|---|---|---|
| `_test_fa_narrative_factors.cjs` | 37 通过 / 0 失败（exit 0） | A–H 全行为（set/get/clear、注入 6 键、retryDue 真值/边界/now、config 锁/部分/非法/默认值、corpusEmpty 臂）；G 段为源码锁（改 Rust 结构断言）；全部重放 |
| `_test_narrative_retry_config.cjs` | 35 通过 / **2 失败（exit 1）** | **基线红**：C1（web-server route 两 secKey 循环文案漂移）、D11（模板平台选段文案漂移），与本片 FA 无关；E4（FA noCorpus 默认值）等通过；T4h 重放 E4 对应结构断言，不把 C1/D11 当 Rust 回归 |
| `_test_fa_issuer_account_state.cjs` | 24 通过 / **1 失败（exit 1）** | **基线红**：E1「块提取失败（过长=锚错位）」——测试以 `'── 账号信息复检注入（C166'` 到下一 `return factors;` 切片并断言 `<2000` 字符；投影块后续增长导致超长，非行为失败。A–D + E2–E4 行为全过；Rust 重放 A–D/E2–E4，跳过 E1 切片断言（改用结构断言） |
| `_test_fourmeme_fa_factors.cjs` | 42 通过 / 0 失败（exit 0） | 67 键全部在 `ADDED_KEYS` 白名单（防意外新增）；**仅键名/键集与存量场景，非 T4h 值断言**；测试依赖 `git show 7cbbdee` 历史文件——**Rust fixtures 不得依赖该 commit**，以当前基线输出+sha 录制 |
| `_test_cheat_gate_engine.cjs` | 181 通过 / 0 失败（exit 0） | D 段：FA 投影 47 键 `need` 列表（46 T4h + priceBack）+ 通过 `fm.*` 值断言 41 个 T4h 键 + CD381 `preCheatResult`/`priceBack`/重锚/清锚；A 段 set/get/clear 生命周期；事故反证（Set 探针）；全行为重放（Rust 用投影/API 断言） |
| `_test_cheat_grade.cjs` | 142 断言全过 | `CHEAT_LEVEL_SCORES` 数值序（G1，L606–620）、`levelsFromObservation`（FA 不调用，M3 迁）；FA 只需保证常量映射 `grade` 与 pass-through 一致 |
| `_test_cheat_detection_service.cjs` | 200 断言全过 | M3 service/Jev 链；仅 L972/984 注释提及两个退役 FA 键；T4h 不重放 service 行为 |
| `_test_cheat_detection_lib.cjs` | 660 断言全过 | Jev 观测/levels/buckets 生成（M3）；参考 |
| `_test_cheat_shadow_judge.cjs` | 22 通过 / 0 失败 | `codeLevels` 产物形状（`{washPair:{level},insiderSupplySell:{level}}`）来源；FA 只是消费方 |
| `_test_holder_concentration_factor.cjs` | 24 通过 / 0 失败（exit 0） | judge 纯函数 A1–A9/B1–B5/C1–C6/D1–D7/E1–E4（31 例）；Rust 重放用 core fixture `holder_concentration_judge_table`（与 core spec 对锁，不双录） |
| `_test_signal_gate_engine.cjs` | 143 通过 / 0 失败 | A4b `markCheatGateEvaluated`（fire vsLaunch 透传、factorResults 缺席重锚 min:null、insufficient 不重锚）、recheckCondition 组合、清锚；行为重放锚 API 生命周期 |
| `_test_factor_responders.cjs` | 136 通过 / 0 失败 | L463–475/L573 `clearCheatGatePriceAnchor`/`clearCheatFactors` 清态与投影重置；锚生命周期辅助 |
| `_test_gmgn_entry_check.cjs` | 43 通过 / 0 失败 | **归 T4d 行为重放**：B 段（L145–184）验 `gmgnEntry*` 5 键投影/条件真值，D9 静态 API 形状；**T4h 不重放/不拥有这 5 键**（Lead 裁定，§1.4/§9.1） |
| `_test_narrative_trigger_condition.cjs` | 46 通过 / **1 失败（exit 1）** | **基线红**：H5 引擎挂点序源码锁（未迁移）；E/F/I 的 FA 投影调用（setNarrativeFactors 含 category/superIp/slogan、config 四键全传）通过；T4h 重放 FA 投影形状部分 |
| `_test_narrative_preload.cjs` | 26 通过 / 0 失败 | 回测 `_preloadNarrativeRows` 注入叙事快照形状（含 superIp 推导）参考 |
| `_test_account_health_monitor.cjs` | 17 通过 / 0 失败 | producer service（不迁）；非 FA |
| `_test_account_recheck_engine.cjs` | 18 通过 / 0 失败 | 引擎 set/clear 接线；非 FA |
| `_test_gate_layer.cjs` | 120 通过 / 0 失败 | FP setter 被调 spy（L718–720）；不验 FA 值 |
| `_test_factor_prebuy_check.cjs` | 19 通过 / 0 失败 | FP 判据纯函数（M3）；非 FA |
| `_test_strategy_library_validate_legs.cjs` | 81 通过 / 0 失败 | `cheatGrade == 0`/`cheatGrade IS NULL OR cheatGrade == 0` 条件校验（消费侧） |
| `_test_backtest_trigger_leg.cjs` | 12 通过 / 0 失败 | 回测 trigger 腿（narrativeRetryDue 条件） |
| `_test_backtest_trigger_factor_subset.cjs` | 18 通过 / 0 失败 | 提及 `cheatGrade/narrativeRating/cheatBlocked/issuerAccountState` 4 个 T4h 键；覆盖 `buildTriggerFactorMap(token, now, neededKeys)` 全量/子集路径语义；T4i 联调/参考（补列） |
| `_test_high_hold_gate_arms.cjs` | 58 通过 / **9 失败（exit 1）** | **与 T4h 无关**：0 个 T4h 键提及；基线红为 C2/C3/C5/E7/F5/G7/H5/I7/J7（注册表策略/模板版本/源码锁，T345/T405 等），QA T4b 报告亦记录 58/9 |
| `_test_qhlt_filter_arms.cjs` | 18 通过 / 0 失败 | 0 个 T4h 键提及（仅策略字段 `cheatCheck:'skip'`）；非 T4h 锚 |
| `_test_cheat_crew_roster.cjs` | 17 通过 / 0 失败 | 键 `cheatCrewBuyBnb`/`cheatCrewWallets` 属 T4d（不在 T4h 67）；非 T4h 锚 |
| `_test_dust_padded_crowd_arm.cjs` | 40 通过 / 0 失败 | 0 个 T4h 键提及（`cheatDerived` 是 FP 输入字段名）；非 T4h 锚 |
| `_test_gmgn_check_layer.cjs` | 78 通过 / 0 失败；`_test_superip_slogan_class.cjs` 52 通过 / 0 失败 | 叙事/超 IP 条件层旁证；非 T4h 投影 |
| `_test_narrative_retry_config.cjs` 等 | 见上 | `_test_gmgn_entry_check` 归 T4d，不属 T4h 重放范围 |

**覆盖缺口（实测）**：
- **19 个 T4h 键在全部现有 JS 测试中无值断言**（部分仅键名/need 列表/白名单）：`cheatAmountTiering, cheatBuyerWalletCount, cheatCreatorFrontRun, cheatEqualBandHoldCircPct, cheatExactEqualBlockBuyPct, cheatInsiderSellBuyPct, cheatInsiderSellPct, cheatInsiderSellWallets, cheatInsiderSupplyCodeLevel, cheatInsiderSupplySell, cheatNoBuySellVolumePctExCreator, cheatNoBuySellWalletsExCreator, cheatSameBlockHoldCircPct, cheatSellDispersion, cheatSlowGrindPump, cheatWashPairCodeLevel, bpHolderConcentration, factorPreBuyBlocked, factorPreBuyReason`。其中 13 键只在 `_test_fourmeme_fa_factors.cjs` 白名单出现（`cheatBuyerWalletCount, cheatEqualBandHoldCircPct, cheatInsiderSellBuyPct, cheatInsiderSellPct, cheatInsiderSellWallets, cheatInsiderSupplyCodeLevel, cheatNoBuySellVolumePctExCreator, cheatNoBuySellWalletsExCreator, cheatSameBlockHoldCircPct, cheatWashPairCodeLevel, bpHolderConcentration, factorPreBuyBlocked, factorPreBuyReason`）；5 键（`cheatAmountTiering/cheatCreatorFrontRun/cheatSellDispersion/cheatInsiderSupplySell/cheatSlowGrindPump`）仅在 `_test_cheat_gate_engine` 的 `need` 键列表出现（无 `fm.*` 值断言）；`cheatExactEqualBlockBuyPct` 仅在 `_test_fourmeme_fa_factors.cjs` 白名单与 `_test_cheat_grade` 的说明字符串中出现（`_test_cheat_grade` 断言的是原料字段 `exactEqualBlockBuyPct`，非 FA 投影键）。`fa-t4h-cheat-001`/`fa-t4h-bpholder-001`/`fa-t4h-factorprebuy-001` 为首个真值断言。
- `_test_fourmeme_fa_factors.cjs` 对 67 键全为白名单提及（plan §5.3 的"仅 1 测试文件提及"名单中 T4h 实际为 13 键，与 plan 合并表不同）；本 spec §0.1/§7.5 为准确拆分。
- 基线红全部为源码锁/模板/版本/策略表漂移（`_test_fa_issuer_account_state` E1、`_test_narrative_retry_config` C1/D11、`_test_narrative_trigger_condition` H5、`_test_high_hold_gate_arms` 9 项）；**行为断言全部通过**。验收报告须逐项注明跳过/改结构断言，不接受把基线红计为 Rust 回归，也不接受把跳过项冒充通过。

### 7.6 建议 Rust 单测与模块结构

推荐扁平模块（不与 T4a/T4b/T4c 现有文件冲突）：

```
rust/crates/richer-fa/src/
  shared.rs            # 扩展 T4h 快照/config 14 个静态风格 API；锚 3 API 归 T4b（price_back.rs）；gmgnEntry 3 API 归 T4d
  price_back.rs        # （T4b 提供）锚状态/3 API/纯 helper；T4h 完整 build 调用，不重复实现
  injections.rs        # T4h 投影块：project_narrative / issuer / cheat / pre_cheat_price_back / factor_pre_buy（不含 gmgn_entry）
  gmgn_entry.rs        # （T4d 提供）gmgnEntry 5 键投影 + 3 API；T4h build 在顺序槽 11834–11856 调用，不重复实现
  holder_concentration.rs  # 薄封装/重导出 richer_core::fa_shared_constants::judge_holder_concentration（禁止复制）
  factor_map.rs        # build_factor_map_inner 尾部按 JS 顺序调用 project_injections；shared: &mut
  types.rs             # FactorValue::{Bool, Undefined}
  encode.rs            # FactorValue 新变体编码 + T4h fixture ops/快照
  # tests: fa_t4h_projections.rs / fa_t4h_narrative.rs / fa_t4h_cheat.rs / fa_t4h_anchor.rs / fa_t4h_fixtures_parity.rs
```

建议 Rust 单测名：`fa_t4h_default_golden`、`fa_t4h_key_set_sha`、`fa_t4h_narrative_retry_truth_table`、`fa_t4h_config_validation`、`fa_t4h_issuer_states`、`fa_t4h_cheat_projection_full`、`fa_t4h_cheat_retired_passthrough`、`fa_t4h_bp_holder_end_to_end`、`fa_t4h_anchor_trajectory`、`fa_t4h_anchor_case_quirk`、`fa_t4h_factorprebuy_undefined`、`fa_t4h_shared_lifecycle`、`fa_t4h_prune_persistence`、`fa_t4h_malformed_inputs`、`fa_t4h_neededkeys_full_path`、`fa_t4h_fixtures_parity`。

---

## 8. 验收清单（T4h）

1. `cargo test -p richer-fa` 全绿、零警告；零 DB/零网络；生产代码无 `SystemTime::now()`/`std::time::SystemTime`/`Date.now` 等价；数值输出遵循 `jsnum`（无 `format!("%.2f")`/`f64::round()` 替代）。
2. 67 键全在完整路径输出（空态与正常态均 own-property 在场）；清单 sha 复核 `8246f95e…0a00`；全量 `getFactorKeys` 490/sha `07d95b24…539` 不变（T4i 最终锁定；T4h 记录 oracle）。
3. JS↔Rust 对拍：§7.4 全部 `fa-t4h-*` fixtures 通过 `compare.cjs`（编码协议；缺失≠null；`$jsUndefined`/`$jsNumber`）；投影键集严格按 `sliceKeys ∪ integrationKeys`（默认 67 键；`projections-001`/`cheat-anchor-001` 为 68 键含 `priceBackToAlmostLaunch`）；`fa-t4h-default-001` golden 逐键一致（62 null + 5 zero）。
4. T4h 四快照通道（narrative/accountHealth/cheat/factorPreBuy）静态 API 行为逐项：set/get/clear 返回值矩阵（空 token/未知 token/map null vs empty）、整包替换、truthy 过滤、config 精确校验/默认值副本；跨实例共享与 `prune` 持久性。锚 API/helper 真值归 T4b（T4h 仅集成 setup）；`gmgnEntry` 3 API 归 T4d（T4h 不实现/不验收）。
5. 投影逐分支：narrative retryDue 六合取 + 双臂优先级 + 边界 9999/10000 + 畸形类型（null/undefined/''/false/string rating/inFlight 非 true）；issuer/FP 的 unknown/缺失/`$jsUndefined`；cheat 等级映射/透传/严格判定/退役键旧快照；bpHolder 全分支 + vsLaunch 豁免；锚 min 单调/重锚/清锚/无 tick/无可靠价/大写 quirk 的 **full build 集成**（helper/API 真值归 T4b）；`preCheatResult` truthy 透传；`gmgnEntry*` 5 键不在 T4h 验收（归 T4d）。
6. 所有权与接口：**`gmgnEntry*` 5 键按 Lead 裁定归 T4d 单一实现，T4h 排除**（不实现/不重写/不双份/无 T4h fixture/op/期望；仅在顺序槽 11834–11856 调用 T4d 投影）；**`priceBackToAlmostLaunch` 按 T4b r3**：T4b 实现锚 API+helper（返回 integer `0|1|null`），T4h 只做 full build 集成调用（无第二套锚/helper）；`build_factor_map_inner` `&mut SharedFaState` 贯通 `lifecycle/process_tick/wallet`；T4g 顺序（T4h 在 T4g 尾三键之前）；`neededKeys` 完整路径 67 键全发射、子集路径不发 T4h 键但保持锚推进副作用（T4i 联调确认）。
7. 停用服务默认值：不得删键/改 0；`fa-t4h-default-001` 与无注入场景通过；回测零接线形状不因 T4h 改写。
8. 现有 JS 行为 oracle 重放（§7.5 逐段）：重放行为段；基线红/源码锁改结构断言并报告列明；`_test_fourmeme_fa_factors` 的 `git show` 依赖不得进入 Rust fixtures。
9. 夹具/harness：新增 T4h 快照/config 14 op（4 通道×3 + config 2）与锚 setup 3 op（共 17；不含 gmgnEntry 3 op）及 slice 投影参数化落地（`projection.sliceKeys`=67 + `integrationKeys`=可选 `["priceBackToAlmostLaunch"]`；`fullFactorsProjected:true` 用 own-property 判定；T4h 投影不含 gmgnEntry）；`fa-t4h-*` 全录制并登记 `fixture-index.json`（**无 `fa-t4h-gmgnentry-001`**，该 5 键 fixture 归 T4d）；`sourceSha256` 与基线 commit 写入每个 fixture 头部。
10. 文档/台账：发现的新古怪行为回填 §9/`divergence.json`；Lead 同步 `ledger.json`/`test-matrix.json`（本 spec 不改 JSON）；T4h 67 键/接口进入 `active-surface.md` 由 Lead 维护。

---

## 9. OPEN-QUESTIONS（真正未决；其余按「严格逐位复刻 JS」落定）

| # | 事项 | JS 事实 / 现状 | 提议（待 Lead/用户裁定） |
|---|---|---|---|
| OPEN-Q1 | 非 canonical `grade` 的 JS 原型 quirk（`__proto__`/`constructor`/`toString`） | `_CHEAT_LEVEL_SCORES.grade[g]` 走原型链：`__proto__`→`{}`、`constructor`/`toString`→函数（JSON 序列化丢键）；core `cheat_grade_score*` 仅三 canonical 串，其他→None | 按 core spec 口径：仅 `healthy|unhealthy|cheat` 映射 0/1/2，其它→null；原型键记 `jsOnly`/divergence，不进 typed 对拍，除非用户要求逐字复刻对象/函数怪异值 |
| OPEN-Q4 | `cheatAbnormalBehaviorRatio`/`cheatBurstSpikeConcentration`（及 `cheatCreatorFrontRun`/`cheatHoldingsBalance`/`cheatStrongBackerPressure`/`cheatBundledDominance`）"恒 null" vs 透传 | plan 写"恒 null（题退役）"；实际 JS `_lv.<field> ?? null` 透传，旧快照/测试 LV 携带时为数值（`_test_cheat_gate_engine` D 断言 `cheatAbnormalBehaviorRatio=2`/`cheatBurstSpikeConcentration=3`） | 按 JS 严格透传（当前 writer 缺席→生产 null；旧/手工快照保留值）。需 Lead 确认不把 plan 文字当"强制 null"改写 JS 语义 |
| OPEN-Q5 | snapshot 引用语义 | `set` 存引用、`get` 返回引用、外部 mutation 影响 build（探针 `get===snap`、改 rating 后 build 3）；Rust 值拷贝 | Rust 按值拥有；生产 writer 不 mutate；fixture 不设可变 op，记 divergence（若 QA 要在 JS fixture 里锁 mutation，需新增 JS-only op `mutateSnapshot` 并仅 JS 断言） |
| OPEN-Q6 | 非规范对象/数组字段透传（如 `levels.washPair={a:1}`、`anchors.*` 对象） | JS `?? null` 原样输出对象/数组（JSON 可表示）；Rust `FactorValue` 暂无 Object/Array 变体 | 提议 typed parity 仅覆盖 primitive 字段；非规范对象/数组值记 `jsOnly`/divergence，不扩 `FactorValue::Json`（除非 Lead 要求全值域逐位） |
| OPEN-Q7 | `factorPreBuyBlocked/Reason` 等 own-property `undefined` 输出 | JS 可产出 own-property undefined（`{}` 快照/缺字段），JSON.stringify 丢键但 `hasOwnProperty` 真；codec encode `$jsUndefined` | 采用 `FactorValue::Undefined` + fixture `$jsUndefined` 编码（与 T4a 编码协议一致）；不把 undefined 折成 null 或删键；需 rust-dev 同步扩展既有 FactorValue 枚举与 encode（T4a 回归零 diff） |
| OPEN-Q8 | Harness 结构（T4a 硬编码 61/38） | `fa-t4a-fixture-harness.cjs` 现硬断言 T4A keys/61；T4b spec §8.1 提议 slice 参数化；T4h 另有 14 个快照/config 静态 ops + 3 个锚 setup ops（共 17；gmgnEntry 3 ops 归 T4d） | 提议按 T4b §8.1 统一为参数化 `fa-fixture-harness.cjs`（兼容 T4a/b/c/h），T4h 新增 17 op（不含 gmgnEntry 3 op）；若暂不统一则新建 `fa-t4h-fixture-harness.cjs` 复用 codec；需 Lead/集成确认，避免 T4a 回归 |
| OPEN-Q9 | "是否进条件串"列的证据边界 | 本地无法连接 `strategy_library` 最新版/DB；本表基于仓库源码/测试/文档（`docs/当前最优买卖策略.md` 等） | 表中标注 `RC`/`CC`/`NAR`/`SELL` 等为仓库可见证据；若验收需以 DB 最新包逐键引用为准，请 QA/Lead 在 182 导出库条件串快照核对（仅文档/清单，无行为变更） |
| OPEN-Q10 | `_NARRATIVE_FACTOR_DEFAULTS` 与引擎/DB 的关系 | FA 默认 `noCorpusIntervalMs=10000/noCorpusMaxAnalyses=10`（10s×10）；旧案注释曾写 60s×8；config 只影响 `narrativeRetryDue` | 以基线代码为准（10s×10）；已在 §3.2.3 锁定；无悬空 |

### 9.1 已由 Lead 裁定 / 既有裁定闭合的项（不重复开题）

- **OWNER-Q2（原 OPEN-Q2，已关闭）**：Lead 裁定 `gmgnEntry*` 5 键投影/默认/静态 API 归 **T4d 单一实现**；T4h 排除这 5 键（不重写/不双份），仅在 JS 顺序槽 L11834–11856 引用 T4d 投影/输出；T4h 67 键表/哈希与 `fa-t4h-*` fixtures/ops 不含这 5 键，`fa-t4h-gmgnentry-001` 取消（归 T4d）。已同步 §0.3/§1.1/§1.3/§1.4/§2.1/§3.1/§3.2/§3.4/§4.1/§4.4/§5.3/§5.8/§6.1/§7.2/§7.3/§7.4/§7.5/§7.6/§8 与本节。
- **OWNER-Q3（原 OPEN-Q3，已关闭）**：Lead 裁定按 **T4b r3** 对齐——T4b 实现锚 API + 纯 helper（`compute_price_back_to_almost_launch(...) -> Option<i64>`，返回 integer `0|1|null` 口径；内部锚 `minVsLaunch: Option<f64>`）；**T4h 只做 full build 集成**（调用同一 helper/锚状态与 min 写副作用），不另实现/不双份；`fa-t4b-priceback-001`（helper/API/可达 null）与 `fa-t4h-cheat-anchor-001`（T4c 接线后 full build 0/1/min）两份验收各自必过。T4b spec 已更新为 `Option<i64>` 口径；若后续再调整以 T4b r3 为准。
- plan §11 Q1（模块级全局状态生命周期）→ 已由 T4a §12 Q1 落定：显式 `SharedFaState` + `new(config, shared)` + `reset_for_test`；本片沿用。
- plan §11 Q2（停用服务默认值逐字锁定）→ 本 spec §1.2/§5.1/§6 已逐键锁定并纳入 golden fixture。
- plan §11 Q3（`bpHolderConcentration` 跨 crate 依赖）→ 已由 `crate-dependency-adjudication.md` §2 #15/§3.3 与 core spec §10 裁定：richer-fa 私有 `holder_concentration.rs`（复用 core 单一实现/fixture，不双写）。
- plan §11 Q4–Q12（子集漂移/`neededKeys`/smartmoney 路径/flap 缓存/TrendDetector 归属/gang/`git show` 基线/性能/`getFactorKeys` 探针）→ 分别属 T4a/T4c/T4i/T4b 已落定或无需本片重开；T4h 只承接 §4.8 的 neededKeys/子集接口。

---

## 10. 关联文件（绝对路径）

- 目标 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 依赖常量/函数：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/cheat-grade.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/holder-concentration-factor.js`
- 计划：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`
- 前置 core specs：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/fa-shared-constants.md`、`.../js-numeric.md`
- 同片 specs：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`、`M1-T4b-spec.md`（r3：`priceBackToAlmostLaunch` 锚 API+helper `Option<i64>`）、`M1-T4c-spec.md`、`M1-T4d-spec.md`（`gmgnEntry*` 5 键投影/默认/API 单一实现）
- QA 预审（标准）：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- 既有 core fixture（holder/cheat 份额与 judge 表）：`/Users/nobody1/Desktop/Codes/richer-js/rust/fixtures/core/fa-shared-constants.json`
- 既有 T4a Rust/harness：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{shared.rs,factor_map.rs,types.rs,encode.rs,lib.rs}`、`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/{fa-t4a-fixture-harness.cjs,core-fixture-codec.cjs,compare.cjs}`、`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/tests/t4a_fixtures_parity.rs`
- 相关 JS 单测（绝对路径 = `/Users/nobody1/Desktop/Codes/richer-js/test/` 下）：`_test_fa_narrative_factors.cjs`、`_test_fa_issuer_account_state.cjs`、`_test_cheat_gate_engine.cjs`（`_test_gmgn_entry_check.cjs` 归 T4d 行为重放，非 T4h）、`_test_cheat_grade.cjs`、`_test_cheat_detection_service.cjs`、`_test_holder_concentration_factor.cjs`、`_test_signal_gate_engine.cjs`、`_test_factor_responders.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_narrative_retry_config.cjs`、`_test_narrative_trigger_condition.cjs`、`_test_narrative_preload.cjs`、`_test_gate_layer.cjs`、`_test_factor_prebuy_check.cjs`
- 策略库条件引用旁证：`/Users/nobody1/Desktop/Codes/richer-js/docs/当前最优买卖策略.md`（L288/651/719 recheckCondition）
- 引擎 writer/清理点（M1 不迁，仅供 M4/M5 接线）：`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/core/AbstractTradingEngine.js`（L2236/L2403/L2597/L2729/L3030）、`src/trading-engine/implementations/FourMemeWssTradingEngine.js`（L676–698/L1993–2034/L2438/L3993/L4168）、`src/trading-engine/implementations/BacktestEngine.js`（L924/L1313/L2798）

---

## 附录 A：67 键排序清单（用于 sha256 复算）

```text
bpHolderConcentration
cheatAbnormalBehaviorRatio
cheatActivityLevel
cheatAmountTiering
cheatAnchorBuySellRatio
cheatBlocked
cheatBundledDominance
cheatBurstMaxGapSec
cheatBurstSpikeConcentration
cheatBurstWaveBuyBnb
cheatBurstWaveWallets
cheatBuyerWalletCount
cheatClusterHoldSupplyPct
cheatCoordinatedSellBack
cheatCreatorFrontRun
cheatCreatorPeakHoldSupplyPct
cheatEqualAmountSplit
cheatEqualBandHoldCircPct
cheatEqualBandHoldPct
cheatExactEqualBlockBuyPct
cheatGrade
cheatHoldingsBalance
cheatInsiderSellBuyPct
cheatInsiderSellPct
cheatInsiderSellWallets
cheatInsiderSupplyCodeLevel
cheatInsiderSupplySell
cheatMaxBlockBuyCount
cheatMaxBlockBuyPct
cheatMaxBlockPreGapSec
cheatNoBuySellPct
cheatNoBuySellVolumePctExCreator
cheatNoBuySellWalletsExCreator
cheatRouterEntryBuyPct
cheatSameAmountWalletPct
cheatSameBlockBuyWave
cheatSameBlockHoldCircPct
cheatSameBlockHoldPct
cheatSellDispersion
cheatSlowGrindPump
cheatSpikeBuyPctInBurst
cheatSpikeHoldPctAll
cheatStallBurstWave
cheatStrongBackerPressure
cheatStrongbackerLike
cheatT1PlusClusterSupplyPct
cheatTop1HoldCircPct
cheatTop1HoldSupplyPct
cheatTop1Top2FirstBuyGapSec
cheatTop1Top2HoldSupplyPct
cheatTop2HoldSupplyPct
cheatUnhealthyGrades
cheatWashPair
cheatWashPairBuyPct
cheatWashPairCodeLevel
cheatWashPairCount
cheatWashPairSellPct
factorPreBuyBlocked
factorPreBuyReason
issuerAccountState
narrativeCategory
narrativeRating
narrativeRetryDue
narrativeRounds
narrativeSuperIp
narrativeSuperIpSlogan
preCheatResult
```

> 复算：`node -e 'const fs=require("fs"),c=require("crypto");const K=fs.readFileSync(process.argv[1],"utf8").trim().split("\n");console.log(K.length,c.createHash("sha256").update(K.slice().sort().join("\n")).digest("hex"))' <(sed -n '/^bpHolderConcentration$/,/^preCheatResult$/p' docs/rust-migration/specs/richer-fa/M1-T4h-spec.md)`（需取附录内代码块，按实际文件解析；实测 67 + `8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00`）。
