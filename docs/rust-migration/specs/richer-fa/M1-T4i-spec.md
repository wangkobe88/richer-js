# M1-T4i 实现规格：richer-fa 横切切片（子集快路径 / 触发预筛 / 热路径 / 键集完整性）

- 任务：M1-T4i（0 新键；校验既有 490 键）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；`git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js` 为空
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- JS 源：`src/services/FourMemeFactorAggregator.js`（12,349 行）；消费侧 `src/strategies/ConditionEvaluator.js` / `StrategyEngine.js` / `src/trading-engine/implementations/BacktestEngine.js` / `FourMemeWssTradingEngine.js`
- 目标 crate：`richer-fa`（本片主体：键常量/FA 路径；消费侧契约只读参照 `richer-strategy`，**Lead Q6：`richer-fa` 不得依赖 `richer-strategy` 形成循环**）
- 矩阵单一真相源：`docs/rust-migration/pointtype-arm-matrix.json`（`factorKeys.count = 490`）
- 说明：本 spec 的所有“实测”均为 2026-12-24 本地零 DB/零网络 Node 探针与 JS 单测实跑结果（Node v22 环境；命令与数据见各节）；不修改任何 JS/Rust 业务代码。
- 修订轮次：**r2（2026-12-24）** — 依据 `docs/rust-migration/gates/qa-m1-spec-review-T4i.md`（NEEDS-FIX B1–B4 + §2 非阻断勘误）与 Lead 裁定 Q2/Q5/Q6 修订：无 state 的 skip/build 谓词限定、移除不可复现固定差值/等值键数与样例改 JS oracle 录制、§2.4 base 445 缺席/占位修正、T4b §4.5 L428 告示、测试锚/harness/Key 常量归属同步。**490 键/三清单 sha 不变**。

---

## 0. 结论摘要与实测基线

### 0.1 键集与 sha 实测（零 DB/零网络）

sha 口径：`sha256(sorted(keys).join("\n"))`（UTF-8、字典序、无末尾换行）。

| 对象 | 数量 | 去重 | sha256（排序） | 备注 |
|---|---:|---:|---|---|
| JS `new FA({}).getFactorKeys()` | **490** | 490 | `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039` | 空实例、无 preFilter、feed off |
| `pointtype-arm-matrix.json.factorKeys.keys` | 490 | 490 | 同上 | 与 JS 集合逐键相等，0 多 0 少 |
| 9 切片（T4a–T4h，plan §5.2）并集 | 490 | 490 | 同上 | 任意两切片两两无交集；T4i 0 键 |
| `_SUBSET_FAST_KEY_LIST` | **176** | 176 | `f3d25d08708d3286f99d015948e776273ee7f8cb288cfc736906322caac1a27b` | 源序 sha `c4d4ecd4…fa1e`；无重复；全部 ∈ 490 |
| `_TRIGGER_CHEAP_KEY_LIST` / `TRIGGER_CHEAP_KEYS` | **108** | 108 | `7a1558dacc1645550531d99e8a57cab97bc3de5d7f6665f786c7214211e4a2cd` | 108 键全部 ⊆ `_SUBSET_FAST_KEY_LIST` |
| `_ORGANIC_SHAPE_DEPENDENCY_KEYS` | **12** | 12 | `2cd95ac873601d6e88d30b433f32833fb1e12f4ef0b564991f7dddac398cd8ab` | 12 键全部 ⊆ fast list |
| cheap ∪ organic | **110** | 110 | — | 交集 10 键（`tokenAgeSec, tradesPerSecSinceLaunch, blockGapLe1Pct16, bundle2WalletBnbSharePct, firstBlockBuySupplyPct, currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, gmgnRouterBuySharePct, riseSpeed`）；仅 `actTotalBnb` / `launchBundleClusterSharePct` 为 cheap 外新增 |
| fast ∪ cheap ∪ organic | 176 | 176 | 同 fast list | 三者并集 == fast list |

键集分解（实测，空实例 `_buildFactorMap` 探针 + 源码顶层属性解析）：

| 组成 | 数量 | 说明 |
|---|---:|---|
| `_buildFactorMap` 字面量（L10616–11650） | **370** | 顶层属性解析实测 370 唯一键（含多键同行写法；正则逐行只数到 368，勿用行正则当清单）；无重复；`fdv` 字面量初值 0 后于 L11652 被 `factors.fdv = factors.marketCap` 覆盖（键位置不变） |
| 无条件追加赋值（literal 之后） | **75** | 实测前缀构成：`cheat*` 56 + `narrative*` 6 + `gmgn*` 5 + 其他 8（`issuerAccountState, bpHolderConcentration, preCheatResult, priceBackToAlmostLaunch, factorPreBuyBlocked, factorPreBuyReason, mmShapeBrokenSec, mmShapeBrokenStrictSec`）；**字面量后尾部（L11652–12106）** 共 102 个唯一 `factors.X=` 赋值键（104 个赋值点），其中 1 个与 literal 重复（`fdv`）、26 个属条件组、其余 75 个即此组；整个 `FourMemeFactorAggregator.js` 共 247 唯一/256 赋值点 |
| **base 键集**（完整路径带 `neededKeys` 必在场） | **445** | 370 literal + 75 无条件追加 |
| 条件组（完整路径按需） | **45** | `trend*` 11 + `holderTrend*` 14 + firstBigBuy 12 + holderHistory 7 + `secSinceOrganicShape` 1 |
| **合计** | **490** | 445 + 45 = 490 |

`_buildFactorMap(state, now)` 完整路径实测键数（随数据状态变化，不是恒定 490）：

| 状态 | 键数 | 缺失的 490 键 |
|---|---:|---|
| 仅 `registerToken` 空态 | **467** | 23 个渐进键（trend 11 + holderTrend 12；`holderTrendDataPoints` / `holderTrendDataPointsExSniper` 在空态因 holderTrend 块无条件运行而**在场**；`trendDataPoints` 在场 = 0） |
| 10 tick（priceSeries 2 点，holderSeries 有 8 点） | **486** | 4 个 trend 方向键（`trendPriceUp/trendMedianUp/trendSlope/trendStrengthScore`，需 prices≥4） |
| 260 tick 丰富状态 | **490** | 无 |
| 空实例 `getFactorKeys()` | **490** | 无（空态完整构建 467 ∪ 显式 23 渐进键 = 490） |

`getFactorKeys()` 的 23 个显式渐进键（与空态完整构建缺失的 23 键**逐键相等**）：
`trendTotalReturn, trendRiseRatio, trendCV, trendRecentDownCount, trendRecentDownRatio, trendConsecutiveDowns, trendDrawdownFromWindowHigh, trendPriceUp, trendMedianUp, trendSlope, trendStrengthScore` + `holderTrendGrowthRatio, holderTrendRiseRatio, holderTrendCV, holderTrendRecentDecreaseCount, holderTrendRecentDecreaseRatio, holderTrendConsecutiveDecreases, holderTrendHolderCountUp, holderTrendMedianUp, holderTrendSlope, holderTrendStrengthScore, holderTrendSlopeExSniper, holderTrendRecent4RiseCount`。

点类型/腿条件引用覆盖实测（零 DB）：

| 集合 | 键数 | 不在 490 中 |
|---|---:|---:|
| `POINT_TYPES[].condition`（29 条，normal 无 condition） | 126 | 0 |
| `premise.confirmCondition` + `point-type-router` 导出 `*_CONDITION` 常量 + `sell-point-type-router` 6 档 condition（`sell-point-type-router` 函数生成） | 与上并集 | 0 |
| 主包 `PACK_DEFINITION.buyLegs[].condition` | **85**（旧注释/plan 写 92/56 已陈旧；当前实测 85） | 0 |
| 主包 `PACK_DEFINITION.sellLegs[].condition` | 32 | 0 |
| 以上全部条件表达式并集 | **149** | **0** |
| 主包 buy 触发键 ∩ `TRIGGER_CHEAP_KEYS` | **53** | 0 |
| 主包 buy 触发键 ∩ `_SUBSET_FAST_KEY_LIST` | **85（全部 ⊆ fast list）** | 0 |

> `gateArms`（119 个 code）不是 ConditionEvaluator 表达式字符串，而是 `factor-pre-buy-check.js` / `factor-responders.js` 代码谓词；按 T1 spec OPEN-15 归 `richer-analysis`（M3）。T4i 只负责「490 键全集完整性 + 条件表达式引用闭包」；`policyMissingFromGateArms` 8 个名字也不是 FA 键。

### 0.2 关键行为实测（最小例，均 Node 实跑）

| 探针场景（10 tick 状态；`createdAtMs=T0`、`totalSupply=1e9`、`now=T0+20000`） | 实测结果 |
|---|---|
| `buildTriggerFactorMap(token, now, null)` | 等价 `buildFactorMap`：486 键 |
| `buildTriggerFactorMap(token, now, [])`（未持仓） | 子集路径、**0 键 `{}`**（先过 preFilter 谓词；无 preFilter 不跳） |
| `buildTriggerFactorMap(token, now, new Set())`（未持仓） | 0 键 `{}` |
| `buildTriggerFactorMap(token, now, ['age'])`（未持仓） | **1 键** `{age}`（子集路径） |
| `buildTriggerFactorMap(token, now, ['age'])`（持仓后） | **445 键**（走完整路径 with neededKeys：base 445；`age` 为真实值，其余按 §2.4 占位表） |
| `buildTriggerFactorMap(token, now, ['notAKey'])`（未持仓） | 445 键（未知键不在 fast → 完整路径；未知键不抛错，返回 base 445 + 占位） |
| `buildTriggerFactorMap(token, now, ['age','trendSlope','cheatGrade'])` | **452 键** = 445 + 7 个 trend 键（任一 trend 键触发整组 7 键，即使只请求 1 个） |
| `buildTriggerFactorMap(token, now, ['trendDataPoints'])` | 452 键（`trendDataPoints` 在 base literal，任何 trend 键请求都令 `_needTrend=true`） |
| `buildTriggerFactorMap(token, now, ['holderTrendDataPoints'])` | **459 键** = 445 + 14 个 holderTrend 键（整组；该状态 holderTrend 全部 14 键可达） |
| `buildTriggerFactorMap(token, now, ['tokenAgeSecSinceFirstBigBuy05'])` | 446 键 = 445 + 仅请求的 1 个 firstBigBuy 键（loop 内 `if (_need(k))`） |
| `buildTriggerFactorMap(token, now, ['holderRecent4BlockNetChange'])` | 446 键 = 445 + 仅请求的 1 个 holderHistory 键 |
| `buildTriggerFactorMap(token, now, ['secSinceOrganicShape','notAKey'])` | **446 键** = base 445 + organic 1（`_needOrganicShape=true`，organic latch 推进；mmShape 不推进；12 依赖键已在 base 内且因 `_neededKeys|=deps` 被真实计算） |
| `buildTriggerFactorMap(token, now, ['secSinceOrganicShape'])`（未持仓） | **13 键** = organic + 12 依赖键（子集路径；空态同样 13 键，依赖值为默认/null） |
| `buildTriggerFactorMap(token, now, 全部 490 键)`（同状态） | 486 键，与同刻 `buildFactorMap` 逐键 `Object.is` 相等（490 含非 fast 键 → 完整路径；`_need` 全真 → 所有可达键等于完整构建） |
| `buildTriggerFactorMap(token, now, ['minVsFirstPricePct'])` | 445 键（非 fast → 完整路径；该键虽在 subset 函数内发射但**不在 fast list**） |
| `buildTriggerFactorMap(token, now, Map/Set 外的字符串 'abc')` | JS `new Set('abc')` = `{'a','b','c'}` → 全非 fast → 445 键（jsOnly quirk） |
| `buildTriggerFactorMap(token, now, 数字 5)`（有 state） | 抛 `TypeError: number 5 is not iterable ...`（jsOnly；无 state 时先返回 `null`，不抛） |
| `neededKeys` 数组重复 `['age','age']` | 去重为 1 键 `{age}` |
| 未持仓 `['notAKey']`：`full(486)` vs `base(445)` 值差 | 值差键数**随数据状态变化，不是常量**（同规格另一 10-tick 序列实测 113 不同/332 相等；空态仅 2 不同/443 相等；不得写死固定差值数）；fixture 期望由真实 JS oracle 逐键录制（`keySetSorted` + base 值 + full-vs-base 差值键清单），不手写数值/样例 |
| 无 state 未知 token（有/无 preFilter、任意 neededKeys） | `shouldSkipTickBuild('0xunknown', now) === false`；`buildFactorMap`/`buildTriggerFactorMap`（含 `new Set()`/数字等）均 `null`（先于 neededKeys 解析，不抛）；`preFilterSkipped` 不增；无状态变化 |
| 空实例 `getFactorKeys()` | 490 键，sha `07d95b…`；`preFilterSkipped` 不增、stats 不增、探针 state 不入 `_states`、无事件 |
| 实例 `setPreFilter([{minAgeMinutes:5,maxAgeMinutes:10}])` 后 `getFactorKeys()` | **23 键**（仅显式渐进键），`preFilterSkipped` 0→1，探针 age≈0 被跳过；区间含 0（如 `[-1,10]`）→ 490 键 + skipped 不变 |
| preFilter 区间 `[2,10]`，age 取 `1.999/2/10/10.001` | `shouldSkipTickBuild` = `true/false/false/true`（边界恰等不跳） |
| preFilter 区间 `{minAgeMinutes:NaN,maxAgeMinutes:NaN}` | 永不跳过（`age<NaN`/`age>NaN` 均 false → `!(false||false)=true`） |
| preFilter 字符串界 `{'2','10'}`（JS） | 与数值 2/10 同等比较结果（JS 关系运算 ToNumber；Rust 边界 `value_to_number` 同） |
| preFilter 出窗 + `buildTriggerFactorMap(..., ['age'])` / `buildFactorMap` / `shouldSkipTickBuild` | 三者均 null/true，各计 1 次 skip（同一状态连续调用计数累加 3） |
| 持仓后出窗 `buildFactorMap` / `shouldSkipTickBuild` / `buildTriggerFactorMap(..., ['age'])` | 均不跳过：`shouldSkip=false`；`buildTrigger` 因持仓走完整路径返回 445 键（`age` 真实） |
| `processTick(..., {emitFactors:false})` | 返回 `{factors:null, priceAccepted:true, priceOutlier:false}`；events 0；`factorsEmitted` 不增；`ticksProcessed` +1（state 照建） |
| `processTick(..., {emitFactors:true, deferWallet:true})` | 返回 `factors`（空态 467 键）；emit 1 条 `factorsUpdated`；`factorsEmitted` +1 |
| `applyWalletTick(..., {emitFactors:false})` | 返回 `null`；events 不增；`walletDeferredApplied` +1；`factorsEmitted` 不增 |
| `applyWalletTick(..., {emitFactors:true})` | 返回 factors；emit 1 条（tick.timestamp 作为 as-of）；`factorsEmitted` +1 |
| preFilter 出窗 + `processTick(emitFactors:true)` | 返回 `{factors:null,…}`；events 0；`factorsEmitted` 0；`preFilterSkipped` +1 |
| 子集路径 `secSinceOrganicShape`（空态） | 返回 13 键；`_organicShapeLastEvalMs = now`、`_organicShapeLastMs = null`、`_mmShapeLastEvalMs = null`（未推进） |
| 完整路径无 opts（空态） | `_mmShapeLastEvalMs = now`、`_organicShapeLastEvalMs = now`（两个状态机都推进） |
| 完整路径带 neededKeys `['notAKey']`（空态） | 445 键；`_organicShapeLastEvalMs = null`、`_mmShapeLastEvalMs = null`（都不推进；但 mmShape 两键仍以只读值输出） |
| 完整路径无 opts vs 带 neededKeys 全 490（同状态不同实例） | 基键值相同；状态不同：前者 mmShape 推进、后者不推进；organic 两者都推进（490 含 organic 键） |

> **B2 可复现口径（JS oracle 逐键录制）**：完整 vs base 的差值键数依赖具体 tick 序列与状态（同规格另一序列可不同），**不得手写固定差值数或样例值**。§10.3 `fa-t4i-neededkeys-001` 固定了一组 10-tick 序列与时钟（见 fixture 定义，录制时由 JS oracle 落盘 `keySetSorted` + base 445 逐键值 + full 逐键值 + 差值键清单）；复现命令：`node scripts/rust-parity/record-fa-t4i-fixtures.cjs --only fa-t4i-neededkeys-001`（真实 JS 运行生成期望）。如需独立探针核对，按 §10.3 的 tick 序列构造同一 state 后逐键比较，不以任何手写计数作 oracle。

### 0.3 基线 JS 单测实跑（T4i 相关锚，零 DB/零网络；2026-12-24 本地）

| 测试文件 | 实跑结果 | 说明/基线陈旧项 |
|---|---|---|
| `test/_test_backtest_trigger_factor_subset.cjs` | **18 通过 / 0 失败** exit 0 | B 段主包键集动态计算；B1 注释“56 键/388+ 键”已陈旧（实测 85 键 / 490 全量），断言为范围 `>=40 && <200`，仍绿；B3 先用 `allKeys=getFactorKeys()` 调 `buildTriggerFactorMap`，再分别遍历 `Object.keys(full)` 与 `Object.keys(sub)` 做 `Object.is` 全键比较（并非“只比共有键”），缺的是显式 `keySetSorted` 顺序数组与 `undefined`/缺席语义区分（T4i 补） |
| `test/_test_fa_factor_map_hot_path.cjs` | **7 通过 / 0 失败** exit 0 | A1 字面量区禁 `...` 结构锁；A2 比值锁 `<4`（本机 `_test` 通过；独立复测 ratio≈1.14–1.20）；A3 V8 对照；B 段 dump 指针归 T4d，非 T4i 语义但同文件锚 |
| `test/_test_fa_backtest_speedups.cjs` | **7 通过 / 0 失败** exit 0 | E1 `evaluateTri` 编译闭包 ≡ `_evaluateNodeTri` 800 随机帧；A/B/C/D/F 属 T4b/T4c/T4e/T4a 辅助 |
| `test/_test_fa_prefilter.cjs` | **40 断言全通过** exit 0 | A/C `extractBuyRangeFromCondition` 矩阵 + 负 age 事故反证；B FA preFilter（含 `setBuyState` 持仓豁免 B3——JS 侧持仓 API 属 T4f） |
| `test/_test_live_prefilter_parity.cjs` | **24 通过 / 0 失败** exit 0 | A 引擎注入段真身 AST 提取；B/C 开/关双实例 emit 对拍；D 源码形状 |
| `test/_test_backtest_tick_build_skip.cjs` | **39 通过 / 0 失败** exit 0 | A9 谓词⇔build-null 9 采样含 held 生命周期；D3 判定式两处同形源码锁；源码默认 `!== false`（默认开）；**部分注释写“默认 false/现状”陈旧**，行为以代码/测试为准 |
| `test/_test_backtest_dust_tick_gate.cjs` | **36 通过 / 0 失败** exit 0 | 尘 tick 门（缺省开）只跳 FA processTick 一行；与 preFilter 同属回测性能面 |
| `test/_test_organic_shape_memory.cjs` | **24 通过 / 0 失败** exit 0 | H1/H2 子集强制 12 依赖逐键 Object.is + latch；I1/I2/I3 cheap 路径/幂等/ctl 零污染；L1 白名单；O1 preFilter |
| `test/_test_early_pullback_hold_refined_factors.cjs` | **16 通过 / 0 失败** exit 0 | C1 六键 fast/cheap、`buildTriggerFactorMap` 六键等价且只返回六键 |
| `test/_test_sellpoint_cur_block_factors.cjs` | **23 通过 / 0 失败** exit 0 | E1 满量/子集/cheap 三路径 Object.is；清单源码锁 |
| `test/_test_round0f_cur_block_buy.cjs` | **6 通过 / 0 失败** exit 0 | A6 三路径 Object.is + 清单/收键 |
| `test/_test_peak_mcap_factor.cjs` | **6 通过 / 0 失败** exit 0 | A6 defer/full/subset/cheap 一致 |
| `test/_test_mm_early_organic_absorption.cjs` | **18 通过 / 0 失败** exit 0 | C1 getFactorKeys/cheap/条件键；D3 卖侧；G1 preFilter |
| `test/_test_t429_momentum_types.cjs` | **19 通过 / 0 失败** exit 0 | D3 新腿引用键 ⊂ fast list；E1 子集市场截面键逐位等于全量 |
| `test/_test_fourmeme_fa_factors.cjs` | **42 通过 / 0 失败** exit 0 | **依赖 `.git` 与 `git show 7cbbdee`**，并在进程内临时写/删 `src/services/tpa-factor-keys.js`；getFactorKeys 断言是相对旧基线的 added/lost diff，**不锁 490 计数/sha**；Rust fixture 不得依赖历史 commit |
| `test/_test_fa_deferred_wallet_feeding.cjs` | **49 通过 / 0 失败** exit 0 | 两阶段双 emit / 写点恰计一次 |
| `test/_test_stall_sell_leg.cjs` | **134 通过 / 0 失败** exit 0 | T4b 水位键专门单测（非 T4i 但 fixture 覆盖矩阵引用） |
| `test/_test_dust_padded_crowd_arm.cjs` | **40 通过 / 0 失败** exit 0 | T4b 小单/尘埃口径（非 T4i） |
| `test/_test_corrective_reentry.cjs` | **未跑；T1 spec 明确基线已有 4 项失败**（D2/E2/E3/F1 测试漂移） | 不作 T4i 全绿 oracle；只可引用条件文本/提取事实并重录 |

### 0.4 文档/plan 已知偏差与须修订项（非阻塞但须 Lead/切片 spec 对签）

| 编号 | 位置 | 现文 | JS 实测/源码 | 处理 |
|---|---|---|---|---|
| D1 | T4b spec §4.5 **L428**（原误引 L403） | “有 neededKeys 慢路径：键集仍为完整字面量 **490 键**（T4i 验收）” | 完整路径带 neededKeys 返回 **base 445 键**（370 literal + 75 无条件追加）；45 个条件键仅在对应组被请求且达门槛时发射；无 opts 全量随数据状态 467–490（见 §2.3/§4） | Lead Q1 已签以实测为准；**T4b spec 已按 r4 勘误 L428**；T4i 以实测为准 |
| D2 | plan §6 T4i / `_test_backtest_trigger_factor_subset` B1 注释 | “主包 92 键 / 当前包 56 键”“388+ 键” | 当前主包 buy condition 引用 **85 键**；触发键 ∩ cheap = 53；全量 490 | 注释陈旧；测试动态断言不受影响 |
| D3 | plan §8.9 / §11 Q4 / T4i fixture 描述 | plan 只记 subset 函数有 **2 个**死发射键不在 fast list（`minVsFirstPricePct`、`maxTickGapAfter20TradesSec`） | **死发射**（仅内部直调可达，公共 API 不可达）：`minVsFirstPricePct`、`maxTickGapAfter20TradesSec`，以及 **`HOLDER_HISTORY_FACTOR_KEYS` 7 键**（subset 内 `L9672–9675` 块存在但 7 键均不在 fast list）；**仅 `needAny` 条件出现、无发射**（内部直调返回 `{}`）：`famousCopyWalletSupplyPct`（L9643/L9645）、`top2HolderSupplyPct`、`top3HolderShare`、`top5HolderShare`、`sniperHolderShare`、`gmgnUserPct`。均不在 `_SUBSET_FAST_KEY_LIST`，公共 `buildTriggerFactorMap` 永远回落完整路径 | 保持 JS 语义不修；不加入 fast list；登记 OPEN-QUESTION |
| D4 | `_SUBSET_FAST_KEY_LIST` 注释 | “主包 92 ∪ TRIGGER_CHEAP_KEYS(86) ∪ 窗口地板 7” | 实测 176 键 = 主包 85（全部 fast）等动态并集；cheap 108 | 注释陈旧，清单以代码为准 |
| D5 | T4a spec `fa-t4a-keys-001` / `t4a_units.rs` / `fa-t4a-fixture-harness.cjs` | 空实例 Rust 期望恰 61 键；`build_trigger_factor_map(Some)` 报 `UnsupportedNeededKeys`；harness 拒绝非 null neededKeys | T4i 终态必须 490；preFilter 出窗仍 23；`Some` 路径须实现 | T4i 必须同步更新上述 T4a 断言/harness（见 §10.1；§10.2） |
| D6 | `_test_backtest_tick_build_skip` 头注与 B4 文案 | “开关关（默认）/默认 false=现状恒 build” | 源码 L968 `_tickBuildSkip = backtestConfig.tickBuildSkip !== false`（**默认开**）；测试 C1 源码锁 `!== false` | 注释陈旧；行为以源码/测试为准 |
| D7 | T4a `getFactorKeys` market feed 探针行 | “feed on 时 `_getMarketSnapshot` 写模块级 memo” | 需 feed on 且 `_marketRegime` 有数据；静态 `_marketRegime` 非公开属性，无法从类上直接读；探针在 feed 开且 memo 计算时确会写 `snapMinute/snap` | T4g fixture 用 `computeMarketSnapshot`/行为观察；T4i keys fixture feed off |

---

## 1. 范围与切片边界

### 1.1 本片负责的 JS 符号（行号）

| 符号 | 行号 | 职责 |
|---|---|---|
| `_ORGANIC_SHAPE_DEPENDENCY_KEYS` | 1339–1342 | 12 个 organic 依赖键清单（注释的“12 依赖”单一真相源）；静态导出 `ORGANIC_SHAPE_DEPENDENCY_KEYS`（frozen 副本，L12316） |
| `_TRIGGER_CHEAP_KEY_LIST` / `_TRIGGER_CHEAP_KEY_SET` | 1344–1384 | 108 个低成本预筛键；静态导出 `TRIGGER_CHEAP_KEYS`（frozen 副本，L12315） |
| `_SUBSET_FAST_KEY_LIST` / `_SUBSET_FAST_KEY_SET` | 1393–1446 | 176 个子集快路径支持键（私有常量，无静态导出） |
| `_finiteNum` / `_isOrganicShapeMatched` | 1457–1488 | organic 14 子句 / 12 唯一键谓词；静态导出 `isOrganicShapeMatched`（L12317）；非有限/缺键/null → 子句 false |
| `getFactorKeys()` | 2413–2429 | 空 state 探针完整构建 + 显式并入 23 渐进键的 `Set`；含副作用（见 §6.5） |
| `buildFactorMap(token, now=Date.now())` | 4447–4457 | 无 state→null；否则 `_buildFactorMap(state, now)`（全 opts=null） |
| `buildTriggerFactorMap(token, now=Date.now(), neededKeys=null)` | 4458–4493 | 门面：无 state null；falsy neededKeys→完整；真值→keySet；未持仓 ∧ 全 fast→`shouldSkipTickBuild`+`_buildSubsetFactorMap`；否则 `_buildFactorMap(state,now,{neededKeys})` |
| `setPreFilter(ranges)` | 4538–4555 | 区间归一化/清除（T4a 所有，T4i 验证/联动） |
| `getPreFilterSkipped()` | 4556–4569 | 返回跳过计数 |
| `shouldSkipTickBuild(token, now)` | 4570–4581 | 与 `_buildFactorMap` 同一 age 谓词；出窗计数并 true |
| `_canUseSubsetFactorMap(keySet)` | 9178–9191 | 逐键查 `_SUBSET_FAST_KEY_SET`，任一未支持→false（空集→true） |
| `_buildSubsetFactorMap(state, now, neededKeys)` | 9192–9747 | 子集快路径：只算并返回 neededKeys（∪ organic 12 依赖，当请求 `secSinceOrganicShape`）；公式与完整路径逐字同形 |
| `_buildFactorMap(state, now, opts=null)` | 9748–12107 | 完整路径；opts.neededKeys 有效化（9749–9761）、preFilter（9782–9789）、字面量 370 键（10616–11650）、`fdv` 覆盖（11652）、无条件追加 75 键 + 条件组（11653–12088） |
| 静态导出 | 12315–12317 | `TRIGGER_CHEAP_KEYS`、`ORGANIC_SHAPE_DEPENDENCY_KEYS`、`isOrganicShapeMatched` |

消费侧（只读契约，不属 `richer-fa` 实现，但 T4i 必须给出接线与对拍，见 §5/§6）：
- `ConditionEvaluator.collectFactorKeys`（L55–94）、`extractBuyRangeFromCondition`/`_walkBuyRange`（L110–175）、`evaluateTri`/`_compileTriNode`（L426–529）
- `StrategyEngine.mayTrigger`（L747–769）与 `_isStrategyEligible`（L706–745）
- `BacktestEngine`：触发键收集 L741–764、preFilter 注入 L853–866、`_tickBuildSkip` L968、主循环 tick skip L2258–2270、`_runBuyEvaluation` 触发子集/cheap 预筛 L2916–2968、`_evaluateBuyPath` triggerOnly 全量重建 L3033–3044
- `FourMemeWssTradingEngine` preFilter 注入 L993–1012（默认开；live 不调 `shouldSkipTickBuild`，靠 `_buildFactorMap` 返回 null 不 emit；Flap 继承不覆写）

### 1.2 本片负责的 Rust 实现

- 常量：`SUBSET_FAST_KEYS`（176）、`TRIGGER_CHEAP_KEYS`（108）、`GRADUAL_KEYS`（23，T4a 已有）、全量键数 490 与 hash 校验；`ORGANIC_SHAPE_DEPENDENCY_KEYS`（12）由 T4g spec 定义（单一真相源；T4i 只引用该常量，禁止复制第二份清单）。
- API：`build_factor_map`（T4a 已落壳，T4i 负责完整路径 needed 语义）、`build_trigger_factor_map`（取代 T4a 的 `UnsupportedNeededKeys` 占位）、内部 `build_subset_factor_map`、`get_factor_keys`、`is_organic_shape_matched`、`set_pre_filter`/`get_pre_filter_skipped`/`should_skip_tick_build`（T4a 已落，`T4i` 校验/必要时修正共享谓词）。
- 热路径结构/性能约束与回归锁；fixture 对拍与键集审计脚本/单测。
- **不新增任何因子键**；不改任何既有键的公式/默认值/写点归属。

### 1.3 跨切片所有权与依赖（须 Lead 签字项见 §14）

| 切片 | T4i 依赖/关系 | 所有权裁定 |
|---|---|---|
| T4a（已落 Rust 骨架） | `TokenState`/`FactorMap`/`setPreFilter`/`shouldSkipTickBuild`/`processTick`/`applyWalletTick`/emit 骨架；T4a 38 键公式；`GRADUAL_KEYS` | preFilter 实现与 emit 代码归 T4a；T4i 负责跨路径校验与 `getFactorKeys`/`buildTrigger` 门面。T4a 单测/harness 的 61 键与 `UnsupportedNeededKeys` 断言由 T4i 更新 |
| T4b | 36 个 T4b fast 键、17 个 T4b cheap 键；`_relPriceTrend`/`_pruneRelPriceTrend`/活动环等 | 公式与状态写点归 T4b；T4i 子集/占位契约必须与 T4b §4.5 对齐（§14 Q1） |
| T4c | 32 个条件键（trend 11 + holderTrend 14 + holderHistory 7）全不在 base；`_trendCognitionFactors(state,now,neededKeys)` 的 `_need` 门控；25 个 fast 键 | T4c 必须接受 `neededKeys` 参数并按 `_need` 门控；T4i 提供条件组发射/副作用规则；T4c spec §6.12 已声明 |
| T4d | 23 个 fast 键；名单/famous/holders 组占位行为（如 `holdersExSybil` 依赖 `_needSybil`） | 公式/名单语义归 T4d；T4i 负责「未请求时占位值」逐键对拍（fixture 带 roster） |
| T4e | 32 个 fast 键；launchBundle/firstBigBuy/curBlock/prevBlock/块表 | 公式归 T4e；firstBigBuy 12 条件键归 T4i 的组发射规则（loop 内 `_need`） |
| T4f | 7 个 fast 键；`_positions`/`setBuyState`/`clearBuyState`；持仓豁免与 held→完整路径分支 | 状态/API 归 T4f；**Lead Q2 裁定：T4i 持仓 fixture 直接引用 T4f 的 `PositionState` 强类型（部分键 patch 编码），fixture 用 T4f 规则种 positions，不再等独立类型**（§9.2/§10.2/§14 Q2） |
| T4g | 31 键含 `mmShapeBrokenSec/mmShapeBrokenStrictSec`（base 2 键）+ `secSinceOrganicShape`（条件 1 键）+ organic/mmShape 状态机/predicate | T4g spec 已落盘：`_noteMmShape*`/`_noteOrganicShapeState`/`_isOrganicShapeMatched`/`_ORGANIC_SHAPE_DEPENDENCY_KEYS` 及其静态导出归 T4g；T4i 负责引用该常量并实现子集/完整 neededKeys 路径的 union 扩展与调度（§14 Q9 对签） |
| T4h | 67 键（投影/停用服务）→ 全部 67 键在 base 445 内（56 cheat + 6 narrative + issuerAccountState + bpHolderConcentration + preCheatResult + factorPreBuyBlocked/Reason 均无条件追加）；另有 gmgn 5（T4d）、priceBackToAlmostLaunch（T4b）、mmShapeBrokenSec/StrictSec（T4g）也在追加 base 75 内 | T4h 定义逐键投影/默认值；T4i 只负责「完整路径带 neededKeys 仍无条件输出这些键及其占位/真实值」 |
| T1/T2（richer-strategy） | `collect_factor_keys` / `extract_buy_range_from_condition` / `evaluate_tri` / `may_trigger` 已实现；T4i 消费并加集成 fixture | 归 `richer-strategy`；T4i 不重写；仅新增消费侧接线契约与 fixture |
| M3（richer-analysis） | 119 gateArms 代码谓词 / 8 policyMissing | 归 M3；T4i 仅做 490 键闭包审计 |

---

## 2. 输入/输出契约（T4i 视角）

### 2.1 `buildFactorMap` / `buildTriggerFactorMap` 精确契约

```js
buildFactorMap(tokenAddress, now = Date.now()) {
  const state = this._states.get(tokenAddress);
  if (!state) return null;
  return this._buildFactorMap(state, now);
}

buildTriggerFactorMap(tokenAddress, now = Date.now(), neededKeys = null) {
  const state = this._states.get(tokenAddress);
  if (!state) return null;                       // ★先于 neededKeys 处理：无 state 时非可迭代 neededKeys 也不抛
  if (!neededKeys) return this._buildFactorMap(state, now);   // falsy: null/undefined/false/0/''
  const keySet = neededKeys instanceof Set ? neededKeys : new Set(neededKeys);
  if (state._positions.size === 0 && this._canUseSubsetFactorMap(keySet)) {
    if (this.shouldSkipTickBuild.call(this, tokenAddress, now)) return null; // 计数+1；内部不重复写判定式
    return this._buildSubsetFactorMap(state, now, keySet);
  }
  return this._buildFactorMap(state, now, { neededKeys: keySet });
}
```

| 输入形态 | JS 行为 | Rust typed API |
|---|---|---|
| `token` 无 state | 两个 API 均 `null`；无任何计数/状态变化（含 `neededKeys` 为任意值） | `None` |
| `neededKeys` 为 `null`/缺省 | 完整路径（等价 `buildFactorMap`，含完整状态推进） | `None` |
| `neededKeys=[]` / `new Set()`（真值） | 未持仓+在窗→子集路径返回空 `FactorMap{}`（先过 preFilter 谓词：出窗→`null`+计数）；持仓→完整路径 with 空 neededKeys → base 445 占位 | `Some(&[])`（与 `None` 不同） |
| `neededKeys` 含且仅含 fast 键 | 未持仓：`shouldSkipTickBuild` → 子集路径；持仓：完整路径 | 内部 `IndexSet`/`IndexSet<&str>` 去重 |
| `neededKeys` 含任一非 fast 键 | 完整路径 with neededKeys → base 445 + 请求的条件组；未知键不抛、被忽略（`_need` 永远 false） | 同；未知字符串允许 |
| `neededKeys` 为数组/任意可迭代 | `new Set(...)` 去重；顺序无契约 | 边界接受 `&[String]`（或 `NeededKeys`）；不支持非字符串值（jsOnly fixture） |
| `neededKeys` 数字/非可迭代（有 state） | `TypeError: number X is not iterable...`（V8 文案；jsOnly） | Rust 类型边界拒绝（`jsOnly` 标 fixture；不要求 Rust 复刻 V8 TypeError 文案） |
| `neededKeys` 为字符串（有 state） | 每字符成键（`'abc'`→a/b/c），全非 fast → 完整路径 445 | 不鼓励；若 fixture 收录标 `jsOnly` |
| `now` | JS 缺省 `Date.now()`；业务周期一律用入参 | `now_ms: i64` 必传；库内禁系统钟 |
| 返回值 | `FactorMap`（普通对象）或 `null`；输入 `neededKeys` 不被修改 | `Option<FactorMap>`；不得修改调用方键集 |

### 2.2 返回键集与值等价总则

1. **完整路径（无 opts）**：返回 `base 445 + 本状态可达条件组`（467–490 键，随数据增长）；值按 T4a–T4h 各键规格。
2. **完整路径 with neededKeys**：返回键集 = **base 445 恒定全在场** + 条件组按「请求了该组任一键」发射（组内规则见 §2.3）；未请求的 base 键按各处 `_need`/`_needAny` 守卫取源文件字面量占位值（不是简单统一 null/0；见 §2.4）。**不得**因 neededKeys 缩减 base 键集。
3. **子集路径**：返回键集 = `requested ⌢ (requested 含 secSinceOrganicShape ? _ORGANIC_SHAPE_DEPENDENCY_KEYS : ∅)`（集合 ∪）；`requested ⊆ fast set` 由调用方保证；不存在 base 占位键。对任一 fast 键，其值与同状态同 `now` 完整构建逐键 **`Object.is`** 相等（测试 B2/B4/B5/B6b/H/I 锁定）。
4. **null vs 缺失**：FactorMap 中缺席键（如渐进键未达门槛、条件组未请求）与显式 `null` 不同；Rust 不得给缺席键补 null（除非该键占位值本身为 null）。
5. **数值**：沿用 T4a §7.3 `richer-core::jsnum`（toFixed/parseFloat/Math.round 等）；本片不引入新数值运算，但子集路径的每个表达式必须与完整路径同序同式（尤其 `_walletNetTokens` 迭代序、`_buyerVolume` 累加序、`_blockLiqMap` 值序、`sort` 稳定序）。
6. **键顺序**：JS 对象键序非本模块对外契约（`compare.cjs` 对象键序无关）；`getFactorKeys` 返回 Set/IndexSet，fixture 编码前排序。但 Rust `FactorMap` 用 `IndexMap` 保插入序更便于排查；**不得出现重复键覆盖意外**（唯一例外 `fdv` 的预期覆盖语义见 §2.5）。

### 2.3 45 个条件组的精确发射规则（完整路径）

| 组 | 键数 | 触发条件 | 组内发射规则 / 门槛（逐字对齐 JS） |
|---|---:|---|---|
| trend | 11 | `_needTrend = need_any(_TREND_FACTOR_KEYS)`；`_TREND_FACTOR_KEYS` = 12 键（含 base literal 的 `trendDataPoints`） | `prices = _needTrend ? state._priceSeries.map(p=>p.price) : []`；`trendDataPoints` 在 literal 恒在场（值 = `prices.length`，未请求时为 0）。若 `_needTrend && prices.length >= 2` 发射 7 键：`trendTotalReturn, trendRiseRatio, trendCV, trendRecentDownCount, trendRecentDownRatio, trendConsecutiveDowns, trendDrawdownFromWindowHigh`；若 `prices.length >= 4` 再发射 4 键：`trendPriceUp, trendMedianUp, trendSlope, trendStrengthScore`。**任一 trend 键请求→整组；不按单键过滤**（实测 `['trendDataPoints']` → 452 = 445+7） |
| holderTrend | 14 | `need_any(_HOLDER_TREND_FACTOR_KEYS)`（14 键清单） | 块内：恒发 `holderTrendDataPoints`、`holderTrendDataPointsExSniper`；`holderCounts.length >= 2` 发 `holderTrendGrowthRatio, holderTrendRiseRatio, holderTrendCV, holderTrendRecentDecreaseCount, holderTrendRecentDecreaseRatio, holderTrendConsecutiveDecreases`（**`len>=2` 正常计算**）与 `holderTrendRecent4RiseCount`（**仅此键 `len<5` 时显式 `null`**）；`len >= 4` 发 `holderTrendHolderCountUp, holderTrendMedianUp, holderTrendSlope, holderTrendStrengthScore`；`exSniperCounts.length >= 4` 发 `holderTrendSlopeExSniper`。**整组不由单键过滤**（实测 `['holderTrendDataPoints']` → 459 = 445+14） |
| firstBigBuy | 12 | `need_any(_FIRST_BIG_BUY_FACTOR_KEYS)`（05/08 两套各 6 键） | 调 `_firstBigBuySinceFactors(state, now)` 后**逐键 `if (_need(k))` 发射**（实测只请求 1 键 → 446） |
| holderHistory | 7 | `need_any(HOLDER_HISTORY_FACTOR_KEYS)` | 调 `_holderHistoryFactors(state)` 后**逐键 `if (_need(k))` 发射**（实测只请求 1 键 → 446） |
| organic | 1 | `_needOrganicShape = !opts.neededKeys || opts.neededKeys.has('secSinceOrganicShape')` | 若真：`_neededKeys = rawNeededKeys ∪ 12 deps`（有效键集，驱动 need/needAny 与 helper 入参）；字面量之后 L12085 调 `_noteOrganicShapeState(state, now, factors)` 并发射 `secSinceOrganicShape`（推进 organic latch/lastEval）。若假：不发射、不推进 organic、不并入 deps（deps 若有自己的请求照常算） |

`_TREND_FACTOR_KEYS`（12）：`trendDataPoints, trendTotalReturn, trendRiseRatio, trendCV, trendRecentDownCount, trendRecentDownRatio, trendConsecutiveDowns, trendDrawdownFromWindowHigh, trendPriceUp, trendMedianUp, trendSlope, trendStrengthScore`。
`_HOLDER_TREND_FACTOR_KEYS`（14）：`holderTrendDataPoints, holderTrendGrowthRatio, holderTrendRiseRatio, holderTrendCV, holderTrendRecentDecreaseCount, holderTrendRecentDecreaseRatio, holderTrendConsecutiveDecreases, holderTrendHolderCountUp, holderTrendMedianUp, holderTrendSlope, holderTrendStrengthScore, holderTrendDataPointsExSniper, holderTrendSlopeExSniper, holderTrendRecent4RiseCount`。
`_FIRST_BIG_BUY_FACTOR_KEYS`（12）：`tokenAgeSecSinceFirstBigBuy05, tradedBlkCountSinceFirstBigBuy05, tradesPerSecSinceFirstBigBuy05, minMaxBlockSpanSinceFirstBigBuy05, launchToFirstBigBuy05Sec, buyVolumeBnbSinceFirstBigBuy05` 与同赛后缀 `08` 的 6 键。
`HOLDER_HISTORY_FACTOR_KEYS`（7）：`holderRecent4BlockNetChange, holderFastDrawdownHit, holderFastDrawdownAbs, holderFastDrawdownDropBlocks, holderFastDrawdownRecoveryBlocks, holderFastDrawdownRecoveryMs, holderFastDrawdownReboundJump`。

### 2.4 base 445 键在完整路径 with neededKeys 下的占位语义

原则：**base 445 键恒存在**；每个键是否被真实计算由源码中它的 `_need`/`_needAny` 守卫/局部变量默认值决定；未请求时取字面量默认或 `_ACTIVITY_FACTOR_EMPTY` / `_BUNDLE_CLUSTER_ZERO` / `_LAUNCH_BUNDLE_ZERO` / `_EARLY_PULLBACK_HOLD_EMPTY` / trendCog 占位对象 / `_dip*` 初值 / `_wf*` 默认等（各切片 spec 已逐字给出键公式与 `_need` 守卫）。本片按源码实测的几条硬规则（rust-dev 必须逐条复刻，fixture 逐键 Object.is）：

| 位置/组 | 未请求时的行为 |
|---|---|
| 字面量直接由 state 读的便宜键（如 `age, tokenAgeSec, sinceFirstTradeSec, currentPrice*, firstPrice*, earlyReturn, riseSpeed, drawdownFromHighest, marketCap, mcapFromPeakPct, currentVsLaunchPct, athVsLaunchPct, athVsFloorPct, launchConstVsPct, launchMinVsFloorPct, currentVsFloorPct, holders, holdersExDust, tradeCount, buyCount, sellCount, uniqueTraderCount, buyVolumeBnb, buyWallets, lifetime*, txVolumeU24h, tvl, tradesRouterPct, gmgnRouterBuySharePct, maxBlockBuyBnb, top2BlockBuyBnb, maxBlockDropPct, max5sRisePct, max10sDropPct, maxTickGapSec, blockGapLe1Pct16/64, bundleBlockDensityPct, bundle2WalletBnbSharePct, quietSpanMs/quietSurge*, idle*, prevTickGap*, maxTickGapAfter20TradesSec, entryBundle*, sinceLaunchTrades, tradesPerSecSinceLaunch, firstBlockBuyShare/SupplyPct/AmountSharePct, mmShapeBrokenSec/StrictSec 等） | **仍计算实际值**（不因 `_need` 变占位；其中 `currentVsLaunchPct` 在 literal 内的 IIFE 无条件执行，故完整路径 with neededKeys 恒有真实值）。与完整构建相等的键数随状态变化，**不得写死固定比例**（B2）；fixture 以 JS oracle 逐键录制 |
| `market*` 14 键 | `_needAny(_MARKET_SNAPSHOT_FACTOR_KEYS)` 假 → `_mkt=null` → 14 键全 `null`；任一请求 → `_getMarketSnapshot(now)` 后 **14 键全发真实值**（非单键过滤） |
| activity 31 键 | `_needAny(_ACTIVITY_FACTOR_KEYS)` 假 → 全部取 `_ACTIVITY_FACTOR_EMPTY`（实测例 `actTotalBnb=0`、`actTraders=0`、`actTradesPerSec=0`、`actTradersPerBnb=null`、`actAvgTradeBnb=null`、`splitBuySharePct90=null`、`anchorTickIsBuy=0`、`buyTickBnb=null`）；任一请求 → 调 `_activityFactors(state,now,_neededKeys)`，literal 发射全部 31 键（组内 `_needSet`/`_needSplit` 再门控集合/拆单部分；T4b §4.5/§5.1 逐项） |
| `buyCount60s/tinyBuySharePct60s` | 未请求 → `{count:0, tinySharePct:null}`；任一请求→两键同算 |
| `crashSpeedPctPerSec/risePct5m/riseVel5m` | 未请求 `_SCAN_RECENT_FACTOR_KEYS` → 0/null/null；任一请求→`_scanRecentTicks` 同算三键（literal 无单键门控） |
| window floor 7 键 | 未请求 `_WINDOW_FLOOR_FACTOR_KEYS` → `_wf` 默认值（`minMcap*=null, minCurVs*=null, relTrades180s/60s=0, priceVsMean180Pct=null`）；任一请求→同算 7 键 |
| RSI 2 键 | 各键单独 `_need('rsi14Sec')`/`_need('rsi9Bar5mRt')` → 未请求 `null` |
| `_TREND_COG_FACTOR_KEYS` 21 键 | 未请求 → 默认对象（`legPreGapBuyBnb=0, legPostGapBuyBnb=0`，其余 `null`）；任一请求 → `_trendCognitionFactors(state,now,_neededKeys)`，literal 恒发 21 键（非门控键照算，`_need` 门控键未请求保默认） |
| flex 4 键 / EPR 5 键 / blockRise `minMaxBlockSpan` / tradedBlkChg 4 键 / netBuyWin 3 键 / blkNetBuy 1 键 | 各自组 `_needAny` 假时取代码默认（flex 全 null；EPR `_EARLY_PULLBACK_HOLD_EMPTY` 全 null；`minMaxBlockSpan=null`；blkChg=`tradedBlkChg5Pct:null, tradedBlkChg10Pct:null, tradedBlkChg20Pct:null, tradedBlkCount:0`；**netBuyWin 按 T4b §4.5 键名为 `tradesNetBuyRatioShortWin:null, tradesNetBuyShortWinBnb:0, tradesNetBuyRatioLongWin:null`**；blkNetBuy null）；任一请求→对应 helper 同算（literal 组内全发） |
| `tradedBlkWin30s/60s`、`crowdWallets30s`、`washWalletCount`、`machineNetBuy180`、`bundle2WalletBnbShareWinPct/32Pct`、`postPeakLiqPct`、`recentBlockDropPct`、`chg*`、`priceMa60SlopePct`、`reboundFromLow5sPct` | 逐键 `_need` 假 → 代码默认（`tradedBlkWin*=0`、`crowdWallets30s=null`、`washWalletCount=0`、`machineNetBuy180=0`、`bundle2*Win*=null`、`postPeakLiqPct=null`、`recentBlockDropPct=null`、`chg*=null`、`priceMa60SlopePct=null`、`reboundFromLow5sPct=null`） |
| top20 组（`top2HolderCircPct, top2HolderSupplyPct, top3HolderShare, top5HolderShare, sniperHolderShare, gmgnUserPct, devHoldSupplyPct`） | 未请求 → `_top20=[]`、`_posTotal=0`、`_gmgnPos=0`、`_devHoldNet=0`；派生值按字面量算（例 `gmgnUserPct=0`、`top2HolderCircPct=0`（分子默认 0）、`top3/top5=0`、`devHoldSupplyPct=0` 或 supply 0→null、`sniperHolderShare` 另有自身 `_need`→null）；任一请求 → 整组 top20 扫描；`sniperHolderShare` 仍需自身 `_need && _sniperWallets` |
| sybil 3 键（`sybilClusterHolderCircPct, holdersExSybil, buyVolumeBnbExSybil`） | **`_needSybil = _needAny(_SYBIL_FACTOR_KEYS)`**；假 → `_sybilRosterActive=false` → `sybilClusterHolderCircPct=0`、`holdersExSybil=holderCount`（**即使名单已加载也不扣**）、`buyVolumeBnbExSybil=totalBuyBnb`；任一请求 → 名单活跃时同算（`sybilClusterHolderCircPct` 1 位小数 `Math.round(x*1000)/10`） |
| bundleCluster 12 键 | **base 445 始终含全部 12 键**：`_BUNDLE_CLUSTER_ZERO` 是 helper 结果对象，未请求簇键时字面量仍输出 12 个 0；仅请求 `maxBlockBuyCircPct` 时其余 11 键仍以 0 在场（实测 445 键、`maxBlockBuyCircPct=18.3`、其余 0）；请求任一完整簇键 → 全量 `_bundleClusterFactors`（T4e） |
| bigHolder 3 / counterparty 2 / sweep 2 / groupedAvg 2 / launchBundle 15 / famousGroup 16 / dip 5 / curBlock 5 / prevBlockExtra 4 | 组级 `_needAny` 假取各自默认对象（如 `_LAUNCH_BUNDLE_ZERO`、famousGroup zero、dip 初值、blockLiquidity null）；任一请求→对应 helper 计算；组内是否按单键过滤以代码为准（launchBundle/circ/… 在 literal 全发）；holderTrend/trend 整组 |
| **firstBigBuy 12 / holderHistory 7（条件组，不属 base）** | **base 445 中这 19 键缺席（不是默认值/不是 null）**；仅当 `_needAny(_FIRST_BIG_BUY_FACTOR_KEYS)` / `_needAny(HOLDER_HISTORY_FACTOR_KEYS)` 为真时调 helper，并组内逐键 `if (_need(k))` 发射（请求 1 键 → 446 键）；base 不含这 19 键（也不含 trend 11 / holderTrend 14 / organic 1）；若给 base 补这 19 个默认键会得到 464 而非 445 |
| `devSelfBuySupplyPct` / `devHoldSupplyPct` | 在 top20 组扫描里算 `_devHoldNet`；`devSelfBuySupplyPct` 每次真实算（只读 state）；`devHoldSupplyPct` 依赖 `needAny([... 'devHoldSupplyPct'])`，未请求时 `_devHoldNet=0` → `0` 或 `null`(supply 0) |
| `famousCopyWalletSupplyPct` / `notoriousWallet*` / `famous*SharePct` / `smart*` / `cheatCrew*` | 按 T4d 逐键 `_need`/组守卫；注意未请求 famous 组时 `famousCopyWalletCircPct/SupplyPct` 为 0；未请求 notorious 时两键均 0（即使 supply 缺失，与“名单活跃但 supply 缺失→null”分支不同）；`famousHoldSharePct` 依赖 famous 组与 `_posNetSum`（后者由 `_CIRC_DEN_FACTOR_KEYS` 任一请求时计算） |
| `top1HolderSupplyPct` / `top1HolderCircPct` / `maxCopyWalletHolderCircPct` / `maxBlockBuyCircPct` | 各自轻量分支/自身 `_need`；`top1HolderSupplyPct` 例如未请求时 `_top1Net=0` → `0`/`null`（T4d 精确表） |
| 追加的 75 键 | **全部无条件执行**（即使 neededKeys 空/不含）：narrative 6（无 override 全默认值）、`issuerAccountState(null)`、gmgnEntry 5（checked 0 等）、cheat 56（缺 snapshot 全 null/0）、`preCheatResult(null)`、`priceBackToAlmostLaunch`（无锚 null；有锚则整块仍执行并更新 anchor min）、`factorPreBuyBlocked/Reason(null)`、`mmShapeBrokenSec/StrictSec`（只读；不推进） |
| `fdv` | literal 初值 0，L11652 `factors.fdv = factors.marketCap` 后真实覆盖（**与 `marketCap` 同值**；键位置保持在 literal 位置） |

> 结论：**不能**把「完整路径 with neededKeys」实现成「只保留 requested 键」或「统一占位 null」。Rust 实现必须逐键保留 `_need`/`_needAny` 守卫与对应默认/占位，且全部 base 445 键在场；fixture `fa-t4i-neededkeys-001` 会以全键集 + 值逐键对拍。

### 2.5 值等价与状态副作用矩阵

| 副作用 | 完整无 opts | 完整 with neededKeys | 子集快路径 |
|---|---|---|---|
| preFilter 出窗判定（仅 `positions.size==0`） | `_buildFactorMap` 内判定；出窗 `_preFilterSkipped++` 返回 null，**先于一切推进** | 同左 | 仅由 `buildTriggerFactorMap` 先调 `shouldSkipTickBuild`（同谓词、计数同点）；出窗返回 null；`_buildSubsetFactorMap` 本体不判 preFilter |
| `_positions` 的 `peakProfitPct` running max 推进 | 是（在 preFilter 之后、读取前） | 是（无条件，不受 neededKeys 影响） | **否**（持仓票不会进子集路径；本路径不碰 positions） |
| `_positionFactors` 顶层持仓因子读取 | 是 | 是 | 否（不产生持仓键） |
| `_noteMmShapeState` / `_noteMmShapeStrictState` 推进 | 是 | **否**（`if (!_neededKeys)` 才推进；两键仍输出只读值） | **否**（不调用、不输出两键） |
| `_noteOrganicShapeState` 推进 + 发键 | 是（恒） | 仅当 `leftNeeded` 含 `secSinceOrganicShape` | 仅当 requested 含 `secSinceOrganicShape`（同函数同序，输出 13 键含 12 deps） |
| `_cheatGatePriceAnchor.get(token).minVsLaunch` 更新 | 是（anchor 存在且 `currentVsLaunchPct != null` 时 min 单调更新；key 查找用 raw `state.tokenAddress`，`markCheatGateEvaluated` 写入小写——大小写不匹配时 miss 的 JS quirk 保留） | 是（`currentVsLaunchPct` 在 literal 无条件真算，因此仍更新） | 是（条件 `_needCurVsLaunch || _hasCheatAnchor`：仅 anchor 存在时也会算 `_curVsLaunchVal` 并更新；不发射除非 requested） |
| `_getMarketSnapshot(now)` 模块级 memo 写（feed on） | 是（调用） | 仅当请求任一 market 键（`_mkt` 否则 null） | 仅当请求任一 market 键 |
| `_holderSeries` 脏重建（T4c） | 是（holderTrend 组运行） | 仅当请求任一 holderTrend 键 | 否（fast list 无 holderTrend 键） |
| `_holderHistory` 重建（若 helper 有脏标志） | 是（组运行） | 仅当请求 holderHistory 键 | 仅当请求 holderHistory 键 |
| 其它状态写点（`processTick`/`applyWalletTick` 计数/环） | `_buildFactorMap` 不做；仅 `_preFilterSkipped`、`peakProfitPct`、mmShape/organic/anchor/memo/rebuild | 同左（除 mmShape 不推进） | 仅 `_preFilterSkipped`（caller）、organic（若请求）、anchor、被请求 helper 可能触发的重建 |
| `emit('factorsUpdated')` | 仅 `processTick`/`applyWalletTick` 尾部当 `emitFactors` 真且 factors 非 null；`buildFactorMap`/`buildTriggerFactorMap` 不 emit | 同 | 同 |

---

## 3. 子集快路径 `_buildSubsetFactorMap`（9192–9747）

### 3.1 `_canUseSubsetFactorMap`（9178–9191）

```js
_canUseSubsetFactorMap(keySet) {
  for (const k of keySet) if (!_SUBSET_FAST_KEY_SET.has(k)) return false;
  return true;
}
```

- 空 keySet 按 all-of-empty 为 true。
- keySet 值若为非字符串（如数字）通常 false（Set.has 严格身份）→ 完整路径；Rust 边界仅字符串键。
- 集合成员必须与 §12.1 的 176 键清单完全一致；不可运行时从全量键推导。

### 3.2 控制流（逐字）

```js
_buildSubsetFactorMap(state, now, neededKeys) {
  const _wantOrganicShape = neededKeys.has('secSinceOrganicShape');
  const _effNeeded = _wantOrganicShape
      ? new Set([...neededKeys, ..._ORGANIC_SHAPE_DEPENDENCY_KEYS])
      : neededKeys;
  const need = (k) => _effNeeded.has(k);
  const needAny = (ks) => { for (const k of ks) if (_effNeeded.has(k)) return true; return false; };
  const factors = {};
  // 共享标量：bnbUsd, currentPriceBnb, firstPriceBnb, currentPrice, firstPrice,
  //   _ageMs, age, tokenAgeSec, sinceFirstTradeSec, earlyReturn, riseSpeed, drawdownFromHighest
  // 按代码顺序逐组：if (need('k')) factors.k = <与完整路径同式表达式>;
  // 组级 helper：只有 needAny(组键) 才调 helper；组内再 if (need(k)) 写入；
  //   _activityFactors(state, now, _effNeeded) / _trendCognitionFactors(state, now, _effNeeded) 传 _effNeeded；
  //   _launchBundleFactors / _holderHistoryFactors / _curBlockPriceFactors / _prevBlockPriceFactors / _peakMcapFactor 等不带 neededKeys 的 helper 返回全组后按 need 取。
  // currentVsLaunchPct：if (need('currentVsLaunchPct') || _hasCheatAnchor) 计算 _curVsLaunchVal；
  //   if (need('currentVsLaunchPct')) emit；if (_hasCheatAnchor) 更新 anchor.minVsLaunch（min 单调）。
  // 末尾：if (_wantOrganicShape) factors.secSinceOrganicShape = _noteOrganicShapeState(state, now, factors);
  return factors;
}
```

- **不**调用 `_noteMmShapeState`/`Strict`，**不**更新 `peakProfitPct`，**不**判 preFilter，**不**做 `_neededKeys` 有效化（等价于 `_effNeeded`）。
- **输出键集**：正常公共可达输入下 = `requested ∪ (requested 含 secSinceOrganicShape ? 12 deps : ∅)`。实测：
  - `['age']` → 1 键
  - 全 176 fast 键 → 176 键，逐键与完整路径 `Object.is`
  - 108 cheap → 110 键（cheap ∪ deps，10 重叠），逐键相等
  - `['secSinceOrganicShape']` → 13 键（含 12 deps；空态同样 13，deps 默认/null）
  - 含未知键 → 公共 API 不进入本函数（`_canUse` false → 完整路径）
- **不可达漂移分支**（保持原样不修，登记 §14 Q3）：
  - **死发射**（仅内部直调可达，公共 API 不可达）：`minVsFirstPricePct`、`maxTickGapAfter20TradesSec` 在函数内有 `if (need(k))` 发射，但不在 `_SUBSET_FAST_KEY_LIST`；另有 **`HOLDER_HISTORY_FACTOR_KEYS` 7 键**（subset 内 `L9672–9675` 块存在但 7 键均不在 fast list，内部直调可发射、公共 API 不可达）。
  - **仅 `needAny` 条件出现、无发射**（内部直调返回 `{}`）：`famousCopyWalletSupplyPct`（L9643/9645）、`top2HolderSupplyPct`、`top3HolderShare`、`top5HolderShare`、`sniperHolderShare`、`gmgnUserPct`；均不在 fast list，公共 `buildTriggerFactorMap` 永远回落完整路径（445 键）。
- **状态副作用**：仅 `secSinceOrganicShape` 被请求时推进 organic（`_organicShapeLastEvalMs=now`；匹配时 `_organicShapeLastMs=now`）；anchor 存在时更新 `minVsLaunch`；被请求 helper 若内部有重建副作用照实发生（T4c 等 spec）；不碰 mmShape/positions/peakProfit。
- **返回空对象**：`buildTriggerFactorMap(token, now, [])` 未持仓且在窗 → `{}`；若出窗则先被 `shouldSkipTickBuild` 拦成 `null` 并计 skip（不是 `{}`）。
- **不保证的键**：subset 路径不返回任何未请求的 base 键/条件组键（除 organic 12 deps 强制加入）；调用方不得假设 subset 输出含完整因子表——触发确认后必须按 BacktestEngine 约定重建完整表（§5.3）。

### 3.3 子集快路径覆盖的键组（逐键公式以 JS L9192–9747 与 T4a–T4h 各键规格为准）

- 身份/标量：`platform, age, tokenAgeSec, sinceFirstTradeSec, currentPrice, currentPriceBnb, firstPrice, firstPriceBnb, earlyReturn, riseSpeed, highestPrice, drawdownFromHighest`
- 市场截面 14（`_getMarketSnapshot(now)`，未 feed 全 null）
- dip/shakeout 5（现读 `_dipState`/`_shakeoutState`，`now` 判存活 `DIP_EPISODE_MS`；与完整同式）
- 块流动性 2（`_blockLiqMap` 中位/CV 的内联镜像；与完整同式：升序 `floor(n/2)` 中位 `toFixed(4)`；CV=总体标准差÷均值 `toFixed(3)`；单块 CV null）
- 市值/发行价锚族：`marketCap, mcapFromPeakPct, athVsLaunchPct, currentVsLaunchPct, athVsFloorPct, launchConstVsPct, launchMinVsFloorPct, currentVsFloorPct`（锚表达式 `floorLaunchPriceBnb(_perTokenLaunch(state), _minRelPriceBnb||_firstBuyPriceBnb) ?? _relFirstPriceBnb`；`minVsFirstPricePct` 死发射见上）
- 人气/量：`holders, holdersExDust, tradeCount, buyCount, sellCount, uniqueTraderCount, buyVolumeBnb, lifetimeBuyVolumeBnb, lifetimeTradeVolumeBnb, freshWalletHoldPct, buyWallets, txVolumeU24h, tvl, tradesRouterPct, gmgnRouterBuySharePct, bigBuyersCount, bigBuyersHeldDust`
- 入场/离场锁存：`boughtByPointType, entryActTotalBnb30s, entryWeakZhuangShape, lastExitKind, secSinceLastExit, rebought, lastExitWeakZhuang`
- quiet/burst/块节奏/断流：`quietSpanMs, quietSurgeBuyBnb, quietSurgeSellBnb, quietSurgeSec, quietExitVsLaunchPct, quietExitBigBuyers, quietExitOthersBuyBnb, quietExitTailBuyBnbEx, quietExitEndWithSell, quietExitLatchHoldPct, blockGapLe1Pct16, blockGapLe1Pct64, bundleBlockDensityPct, bundle2WalletBnbSharePct, bundle2WalletBnbShareWinPct, bundle2WalletBnbShareWin32Pct, tradedBlkWin30s, tradedBlkWin60s, maxBlockBuyBnb, top2BlockBuyBnb, maxBlockDropPct, max5sRisePct, max10sDropPct, maxTickGapSec, maxTickGapAfter20TradesSec(死发射), entryBundleBuyClusters, entryBundlePairGapSec, sinceLaunchTrades, tradesPerSecSinceLaunch, firstBlockBuyShare, firstBlockBuySupplyPct, firstBlockBuyAmountSharePct`
- 窗口地板 7：`_wfLaunch` 共享；`_dualWindowFloorStats(state._relPriceTrend, state._relPriceTrendLastPruned, now)`；`firstBlockRiseFromLaunchPct` 共用 `_wfLaunch`
- 动量/趋势/块：`chg5Pct, chg10Pct, chg30Pct, priceMa60SlopePct, minMaxBlockSpan`（`_blockRiseLegFactors`）、`_TREND_COG_FACTOR_KEYS` 21（`_trendCognitionFactors(state, now, _effNeeded)`）、`tradedBlkChg5Pct/10Pct/20Pct/tradedBlkCount`（`_tradedBlockChgFactors`）、`_EARLY_PULLBACK_HOLD_FACTOR_KEYS` 5（`_earlyPullbackHoldFactors(state, now)`）
- 活跃度 31（`_activityFactors(state, now, _effNeeded)`；`actTotalBnb*`、`anchor*`、`buyTickBnb`、`tailBuyBnb*`、`splitBuy*`、`actTrades*` 等）
- 出生窗捆绑 15（`_launchBundleFactors(state)` 后按 `need(k)`）
- 集中度/名单/偏置：`_circDen`（`needAny(_CIRC_DEN_FACTOR_KEYS)` 时算 Σ正净持仓）、`maxBlockBuyCircPct`（轻量分支 `Math.round(x*10)/10`）、`_sweepBlockStats` 2、`top1HolderSupplyPct`、`top2HolderCircPct`、`devSelfBuySupplyPct`、`devHoldSupplyPct`、`famousCopyWalletCircPct`（`famousCopyWalletSupplyPct` 镜像条件但无发射—见上）、`famousBuySharePct`、`famousHoldSharePct`、`notoriousWalletCircPct`、`notoriousWalletSupplyPct`、`cheatCrewBuyBnb`、`famousFollowSlotMaxWallets`、`famousLifetimeBuyBnb`、`famousLifetimeBuyN`、`famousParticipantWallets`、`smartLifetimeBuyN`、`famousEarlyBuySharePct`、`sinceLastFamousBigBuySec`、`recentFamousSellBnb`（`_famousSellWindowBnb(state, now)` 4 位）
- 持有者历史 7（`_holderHistoryFactors(state)`；**内部直调可达、公共快路径不可达**——7 键不在 fast list；见 §3.2 不可达漂移）
- 当前块 5（`_curBlockPriceFactors(state)` + `_curBlockSellBundleDump(state)`）；前块扩展 4（`_prevBlockPriceFactors(state)` + `_peakMcapFactor(state)`）
- organic：末位 `secSinceOrganicShape`（`_noteOrganicShapeState`）

清单的精确 176 键文本与顺序见 §12.1；cheap 108 / organic 12 同节。子集内任何公式若与完整路径有重复实现，必须做 `Object.is` 单测（B2/B4/B5/B6b + H1/H2 + I1/I2 + C1/E1/A6 + T4i 新 fixture）。

---

## 4. 完整路径 `_buildFactorMap(state, now, opts)` 的 neededKeys 有效化与门控

### 4.1 入口（9749–9761）

```js
const _rawNeededKeys = opts && opts.neededKeys
    ? (opts.neededKeys instanceof Set ? opts.neededKeys : new Set(opts.neededKeys))
    : null;                                  // undefined/null/空数组? 注意：[] 在外层 buildTrigger 已转 Set([])（真值）
const _needOrganicShape = !_rawNeededKeys || _rawNeededKeys.has('secSinceOrganicShape');
const _neededKeys = (_rawNeededKeys && _needOrganicShape)
    ? new Set([..._rawNeededKeys, ..._ORGANIC_SHAPE_DEPENDENCY_KEYS])
    : _rawNeededKeys;
const _need = (k) => !_neededKeys || _neededKeys.has(k);
const _needAny = (ks) => !_neededKeys || ks.some((k) => _neededKeys.has(k));
```

注意：若直接调用 `_buildFactorMap(state, now, { neededKeys: [] })`，`opts.neededKeys` 是空数组（truthy）→ `_rawNeededKeys = new Set([])`（非 null）；虽然公共 `buildTriggerFactorMap` 会把空数组送子集路径，但内部单测/未来调用须与 JS 一致：`_neededKeys` 为空 Set（truthy）→ `_need` 恒 false、`_needOrganicShape=false`。

### 4.2 preFilter（9782–9789）

在**所有**推进/计算之前：
```js
if (this._preFilter && state._positions.size === 0) {
  const inAnyRange = this._preFilter.some(r => !(age < r.minAgeMinutes || age > r.maxAgeMinutes));
  if (!inAnyRange) { this._preFilterSkipped++; return null; }
}
```
`age` 公式与 `shouldSkipTickBuild` 完全一致（`state.createdAtMs ? (now - createdAtMs)/60000 : 0`）。完整路径带 neededKeys 也执行此判定；skipped 返回 null 不做任何状态推进/不发射键（`mmShape`/organic/anchor/peakProfit 全不推进）。

### 4.3 顺序骨架

1. 解析 opts/needed 有效集（4.1）
2. 共享标量（bnbUsd/currentPriceBnb/.../age/tokenAgeSec/sinceFirstTradeSec）
3. **preFilter 判定**（若跳→计数+null 返回；**必须在 earlyReturn/riseSpeed/drawdown 计算、H 组 peakProfit 推进与一切构建之前**）
4. `earlyReturn` / `riseSpeed` / `drawdownFromHighest` 计算（无副作用）
5. H 组 peakProfitPct 推进（所有 positions；needed 路径也无条件执行）
6. 顶层 `positionFactors`（`_lastPositionKey` 最新仓 `_positionFactors(state,pos,now)`；无仓默认对象）
7. `_mkt = _needAny(_MARKET_SNAPSHOT_FACTOR_KEYS) ? _getMarketSnapshot(now) : null`
8. 单趟 top20 / `_posTotal/_gmgnPos/_devHoldNet`（仅 `_needAny([...])` 时）
9. 名册组 helpers：sniper/bigHolder/counterparty/RSI/scanRecent/activity/tinyBuyCrowd/trendCog/flexFall/blockRise/blkChg/netBuyWin/blkNetBuy/`_circDen`/bundleCluster/bundledAvg/launchBundle/名单各族/sybil/cheatCrew/trend prices/windowFloor/.../dip/EPR（均按各自 `_need`/`_needAny` 守卫；未请求取默认对象/占位）
10. **字面量 `const factors = { ... }`**（L10616–11650，370 键，**无对象展开**；键值引用上述变量/内联计算）
11. `factors.fdv = factors.marketCap`（L11652）
12. trend 条件组（L11655 起；`_needTrend && prices.length>=2/4`，整组发射 7/11）
13. holderTrend 条件组（`_needAny(_HOLDER_TREND_FACTOR_KEYS)`；`_holderSeriesDirty` 时先 `_rebuildHolderSeries(state)`；按门槛发 2 + 7 + 4 + 1 键）
14. narrative 6 键（无条件赋值）
15. firstBigBuy 条件组（`_needAny` 调 `_firstBigBuySinceFactors`，loop `if (_need(k))`）
16. holderHistory 条件组（`_needAny` 调 `_holderHistoryFactors`，loop `if (_need(k))`）
17. issuerAccountState（无条件）
18. gmgnEntry 5 键（无条件）
19. cheat 56 键（无条件块；值按 snapshot/默认）
20. preCheatResult / priceBackToAlmostLaunch（无条件块；anchor 存在时 min 更新读 `factors.currentVsLaunchPct`）
21. factorPreBuyBlocked / Reason（无条件）
22. `if (!_neededKeys) _noteMmShapeState(state, now, factors);` → `factors.mmShapeBrokenSec = _mmShapeBrokenSecAt(state, now)`
23. `if (!_neededKeys) _noteMmShapeStrictState(state, now, factors);` → `factors.mmShapeBrokenStrictSec = _mmShapeBrokenStrictSecAt(state, now)`
24. `if (_needOrganicShape) factors.secSinceOrganicShape = _noteOrganicShapeState(state, now, factors);`
25. return `factors`

> 顺序敏感的可见副作用：`_noteOrganicShapeState` 依赖本帧 factors 的 12 依赖键（必须在其值已算好后调用；needed 路径依赖 `_neededKeys` 已并入 deps）；`priceBackToAlmostLaunch` 的 anchor min 依赖 literal 的 `currentVsLaunchPct`（完整路径恒在场真值）；`mmShape` 两键必须在可能推进之后读取（无 opts）或直接读取（needed 路径）。

### 4.4 完整路径 with neededKeys 的键集/值检查清单

- base 445 键全在场（实测 445）。
- 条件组 45 键：按 §2.3 门槛/请求发射；未满足门槛仍缺席（如空态 trend 11 键、holderTrend 12 键）。
- 未请求键值取 §2.4 占位；不得因未请求而删键（base 内）。
- 特殊覆盖/边界：`fdv` 与 `marketCap` 同值；`currentVsLaunchPct` 恒真算；`priceBackToAlmostLaunch` 更新 anchor min；`mmShapeBrokenSec` 不推进；`_needOrganicShape` 真时并入 deps 且推进 organic。
- 全部 490 作为 neededKeys：因 490 含非 fast 键→完整路径；`_need` 全真；返回本状态可达全键（空态 467、10-tick 486、丰富 490），值等于同刻完整构建；但**状态推进差异**：带 neededKeys 不推进 mmShape（值仍等于完整构建之后读取的值的前提是 mmShape 状态此前相同；若先各建新实例，完整构建版 `mmShapeBrokenSec` 可能因刚推进而不同——fixture 须按真实调用顺序录制）。

---

## 5. 触发键收集与低成本预筛（消费侧契约）

### 5.1 `ConditionEvaluator.collectFactorKeys`（T1 已实现；只读契约）

- 输入：字符串或 AST；字符串新建 `ConditionEvaluator` 解析（语法错 throw）；AST 接受 `{type}` 对象。
- 收集规则（L55–94）：
  - `AND`/`OR` 递归 left→right（Set 插入序；T1 实现 BTreeSet，顺序无契约）。
  - `IS_NULL`/`IS_NOT_NULL`：`operand != null` → `String(operand)` 加入。
  - `COMPARISON`：`left != null` 必加 `String(left)`；若 `rightString !== true && right != null && !isNumericLiteral(right)` 再加 `String(right)`。
  - `isNumericLiteral(v)`：`v != null`，`String(v).trim() !== ''` 且匹配 `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i`。
- 实测最小例（单测 A1/A2）：
  - `"a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2 AND e IS NOT NULL AND f > -0.5 AND g == h"` → `['a','b','c','d','e','f','g','h']`（排序后）。
  - 同字符串 AST 输入 → 同键集。
- 收集失败（非法条件）在 `BacktestEngine` 初始化处 try/catch 忽略该腿；合法条件已由 `loadStrategies` 拒启防线保证。

### 5.2 BacktestEngine 触发键/cheap 键组装（L741–764，逐字）

```js
const _buyTriggerKeySet = new Set();
for (const _s of this._strategyEngine.getAllStrategies()) {
  if (_s.action !== 'buy' || !_s.condition) continue;
  try { for (const k of ConditionEvaluator.collectFactorKeys(_s.condition)) _buyTriggerKeySet.add(k); }
  catch (_e) { /* 非法条件已由 loadStrategies 拒启；保守忽略，缺键时全量兜底 */ }
}
this._buyTriggerKeys = _buyTriggerKeySet.size > 0 ? _buyTriggerKeySet : null;

const _cheapKeySet = new Set();
const _cheapList = FourMemeFactorAggregator.TRIGGER_CHEAP_KEYS || [];
for (const _k of _cheapList) if (_buyTriggerKeySet.has(_k)) _cheapKeySet.add(_k);
this._triggerCheapKeys = _cheapKeySet.size > 0 ? _cheapKeySet : null;
```

- 仅 `action === 'buy'` 且 `condition` 真值的腿参与；卖腿/`narrative*`/`signalGate` 额外字段不收集（它们不是买触发 condition；`signalGate` 腿的 `condition` 仍参与）。
- 主包实测：`_buyTriggerKeys` 85 键，`_triggerCheapKeys` 53 键；两集合都 ⊆ fast list（主包全部触发键 ⊆ fast → 走子集路径）。
- 空集→`null`（完整构建兜底）。

### 5.3 `_runBuyEvaluation` 接线顺序（L2916–2968）

```js
const _useTriggerMap = !!(this._buyTriggerKeys && this._buyTriggerKeys.size > 0
  && token.status !== 'bought' && typeof this._factorAggregator.buildTriggerFactorMap === 'function');

if (_useTriggerMap && this._triggerCheapKeys && this._strategyEngine
    && typeof this._strategyEngine.mayTrigger === 'function') {
  const _cheapFactors = this._factorAggregator.buildTriggerFactorMap(tokenAddress, fireTs, this._triggerCheapKeys);
  if (!_cheapFactors) return Promise.resolve();          // preFilter 出窗/无因子表 → 跳过
  let _cheapPossible = true;
  try {
    const _exclCheap = this._signalGateReal
      ? this._signalGateExcludedIds(tokenAddress, fireTs) : this._sgExcludedIds;
    _cheapPossible = this._strategyEngine.mayTrigger(
      _cheapFactors, tokenAddress, fireTs, token, 'buy',
      _exclCheap ? { excludeStrategyIds: _exclCheap } : null, this._triggerCheapKeys);
  } catch (_e) { _cheapPossible = true; }                 // 保守：按可能触发继续
  if (!_cheapPossible) { if (this._perf) this._perf.fireCheapSkip++; return Promise.resolve(); }
}
const factors = _useTriggerMap
  ? this._factorAggregator.buildTriggerFactorMap(tokenAddress, fireTs, this._buyTriggerKeys)
  : this._factorAggregator.buildFactorMap(tokenAddress, fireTs);
if (!factors) return Promise.resolve();
if (token.status === 'bought') return Promise.resolve();  // 注意：status=bought 时 _useTriggerMap=false，早已走完整 build 保留 peak 副作用
const p = this._evaluateBuyPath(token, factors, tick, fireTs, _useTriggerMap ? { triggerOnly: true } : {})
```

- `mayTrigger` 的 `knownKeys` 必须传 `_triggerCheapKeys` 本身（**不**并入 organic deps）。若 cheap 集含 `secSinceOrganicShape`，其 build 返回 cheap ∪ 12 deps；但 evaluateTri 只对条件操作数键查 knownKeys，deps 若不是条件操作数不影响；若某条件直接引用某 dep 而该 dep 不在 cheap 集，该操作数 UNKNOWN → 保守。
- 早退检查（token 不存在/`_buyingTokens`/黑名单/`_tokenLocks`/累亏锁）先于上述逻辑；`held`（status bought）仍走到 build 之后才 return，以保留 `peakProfitPct` side-effect 序。
- `_evaluateBuyPath` `opts.triggerOnly && !opts.resume`（L3033–3044）：先 `strategyEngine.evaluate` 选腿；有腿触发才 `buildFactorMap(tokenAddress, nowTs)` 重建完整表，若返回非 null 替换 `factorResults`，随后门层/分类/metadata/T110 全用全量；`resume`（FP 重试续跑）不重建。`_perf.fireFullBuild/fireFullCount` 记录。
- 测试 C1–C7 锁定以上行为：C4 验证 triggerOnly 后 `tradeCount` 来自全量（7 而非子集 99）；C6 mayTrigger=false 跳过 trigger build；C7 异常保守继续。

### 5.4 `evaluateTri` 与 `mayTrigger`（T1/T2；契约重述与集成要求）

- `evaluateTri(condition, factorResults, knownKeys)`（L426–529）：Kleene 三值；返回 `true | false | null`。
  - 操作数：数值字面量→常量；因子键→若 `knownKeys && !knownKeys.has(operand)` → UNKNOWN；否则从 `factorResults`（Map 或对象）取值（缺键→undefined）。
  - `AND`：左 false→false；右 false→false；两者 true→true；否则 null。`OR`：左 true→true；右 true→true；两者 false→false；否则 null。
  - `IS_NULL/IS_NOT_NULL`：UNKNOWN→null；否则 `v == null` / `v != null`（null 与 undefined 都为 nullish）。
  - `COMPARISON`：任一 UNKNOWN→null；任一侧 `== null`→false（nullish 比较恒 false，含 `null == null` 这种 `==` 也为 false！）；非等值运算符（`>`/`<`/`>=`/`<=`）且任一侧为 string→false；等值 `==`/`=`/`!=` 用 JS 严格相等 `===`/`!==`；其它未知运算符→false。
  - 字符串右操作数 `rightString===true`：常量；仅等值有意义。
  - 编译闭包与递归 `_evaluateNodeTri` 必须等价（`_test_fa_backtest_speedups` E1：6 条件 × 800 随机帧 × 随机 knownKeys 逐例 Object.is）。
- 最小真值表（单测 A3，known={a,b,c,platform,n}，factors:{a:1,b:2,c:null,n:5,platform:'flap'}）：
  `evaluateTri('missing > 1')===null`；`'missing > 1 AND a < 0'===false`；`'a < 0 AND missing > 1'===false`；`'missing > 1 OR a >= 1'===true`；`'missing > 1 OR a < 0'===null`；`'c > 1'===false`；`'c IS NULL'===true`；`'c IS NOT NULL'===false`；`"platform != 'flap'"===false`；`"platform > 'a'"===false`；全键已知时与 `evaluate` 逐位相同。
- **缺失 / null / 未知 三态**：键不在 `knownKeys` → `UNKNOWN(null)`（AND 中仅被确定 false 子句可短路成 false；OR 中仅被确定 true 子句短路成 true）；键在 `knownKeys` 但 map 缺该键 → 值为 `undefined`（已知），比较运算恒 false、`IS NULL` 为 true；键在 `knownKeys` 且 map 值为 `null` → 已知 null（比较 false、IS NULL true）。cheap 路径正常生产流程中 `knownKeys` 与构建请求键集相同且 fast 路径保证每个 requested 键都有发射，故不会出现“已知但缺键”；完整路径 with neededKeys 若由调用方直接构造 `knownKeys` 才可能触发该语义，Rust 必须保持与 JS 一致。
- `StrategyEngine.mayTrigger(factorResults, tokenAddress, timestamp=Date.now(), tokenData=null, actionFilter=null, opts=null, knownKeys=null)`（L747–769）：
  - 遍历 `_strategies`；先 `_isStrategyEligible`（L706–745）：`actionFilter` 匹配、`excludeIds`、`enabled`、`buyPhase`（first/repeat 与 `tokenData.completedPairs.length`）、`maxExecutions`（`tokenData.strategyExecutions[id].count`）、`cooldownSec`（`timestamp - lastExecuted < cooldownSec*1000`）；资格不满足跳过。
  - 资格满足：`evaluateTri(strategy.condition, factorResults, knownKeys) !== false` → 立即 true；异常 catch → true。
  - 全部确定 false → false。
  - 实测（单测 D）：`s1=missingExpensive >= 1（UNKNOWN）`, `s2=tokenAgeSec>=15`，cheap `{tokenAgeSec:5}`, known `{tokenAgeSec}` → true；排除 s1 → false；`buyPhase:'repeat'` 在 `completedPairs=[]` → 不被评估（false），`completedPairs=[{}]` → true；`maxExecutions:1 && count:1` → false；`cooldownSec:10,lastExecuted:0` 在 ts=1000 → false、ts=20000 → true；`actionFilter='buy'` 过滤 sell 腿 → false。
  - Rust：`richer-strategy::StrategyEngine::may_trigger` 已实现且 `KnownKeys::Set(&cheap_set)`；时钟 `timestamp/now_ms` 显式传入，禁系统钟。

---

## 6. `preFilter` / `shouldSkipTickBuild` / `emitFactors` 契约

### 6.1 `setPreFilter(ranges)`（T4a 实现，T4i 联动校验）

- 清除：`!ranges`（null/undefined/false/0/''）或空数组 `[]` → `_preFilter=null`；**不清 `_preFilterSkipped`**。
- 归一化：非数组真值→包成 `[ranges]`；数组逐元素：
  `minAgeMinutes = r.minAgeMinutes ?? -Infinity`（仅 null/undefined 填默认；0/NaN/字符串/布尔保留原值，后续 JS 关系比较做 ToNumber）
  `maxAgeMinutes = r.maxAgeMinutes ?? Infinity`
- 关键边界（实测/单测）：
  - `minAgeMinutes` 缺省 **-∞ 不是 0**（负 age 真实存在；事故 17da408e：锚晚于首 tick，`tokenAgeSec<90` 对负 age 为真；填 0 会误杀）。
  - `[{}]` → `{min:-Infinity,max:Infinity}`（JSON 编码时 `$jsNumber`；勿把 JSON null 当语义值）。
  - `{min:0}` 保留 0；`min:NaN,max:NaN` → 永不跳过（见 §0.2）。
  - `setPreFilter([null])`（QA N11）：JS 访问 `null.minAgeMinutes` 抛 `TypeError`（`jsOnly`）；Rust `parse_age_ranges` 对非对象 `get` 返回 None → `[-Infinity, Infinity]`；公共 fixture 不收录，若纳入须标 `jsOnly` 或显式定语义。
  - `ranges=null`/`[]` 后 `_preFilter=null`，后续 `shouldSkipTickBuild` 恒 false、不计数。
- `preFilter` 是实例级状态；`getFactorKeys` 探针会读取它（§6.5）。

### 6.2 判定谓词（两处同形 + 单一 Rust helper）

```js
age = state.createdAtMs ? (now - state.createdAtMs) / 60000 : 0;
inAnyRange = ranges.some(r => !(age < r.minAgeMinutes || age > r.maxAgeMinutes));
skip = preFilter != null && state exists && state._positions.size === 0 && !inAnyRange;
```

- 边界：`[2,10]` → age 恰 2/10 **不跳**（`age<min` false、`age>max` false）；1.999/10.001 跳；`-Infinity` 下界不拦负 age；`createdAtMs=0`/缺失（`registerToken` 兜底 0 不可能，除非 patch）→ age=0。
- `shouldSkipTickBuild(token, now)`（L4570）：无 preFilter→false；无 state→false；持仓→false；出窗→`_preFilterSkipped++` + true；否则 false。**不**检查 `registered`、不 emit、不改其它状态。
- `_buildFactorMap` 内（L9782）：条件相同；持仓豁免；出窗计数 + 返回 null（在 H 组推进与一切计算前）。
- Rust 要求：**唯一谓词函数**（如 `should_skip_age(age, ranges) -> bool`）供 `should_skip_tick_build` 与完整构建调用；两个调用点的 `age` 算式相同（JS 源码锁 D3 断言两处逐字同形）。**不变式限定（QA B1）**：仅对**已在 `_states` 中**的 token，单测锁定 `should_skip_tick_build(token,now) == build_factor_map(token,now).is_none()`（在窗/出窗/持仓采样，且计数同点）；**未知 token（无 state）单独断言**：`should_skip_tick_build=false`、`build_factor_map=None`、`build_trigger_factor_map=None`（先于 neededKeys 解析，数字等非可迭代也不抛）、`pre_filter_skipped` 不增、无状态变化。

### 6.3 引擎注入与区间提取（消费侧；红线 14）

- 提取 `ConditionEvaluator.extractBuyRangeFromCondition(condition)`（T1）：
  - 字符串→`parseCondition`（失败/空→null）；AST（有 `type`）直接用；其它→null。
  - `_walkBuyRange`：
    - `AND`：两侧都 null→null；一侧 null→另一侧；两侧都有→键并集，`minAgeMinutes` 取 `Math.max`（更紧下界），`maxAgeMinutes` 取 `Math.min`（更紧上界）；仅非 null 值写入。
    - `OR`：**两侧都非 null** 才有区间→并包络 `min = min(l.min ?? -∞, r.min ?? -∞)`、`max = max(l.max ?? ∞, r.max ?? ∞)`，仅有限值写键（可能得 `{}` 表示完全无约束，仍是 truthy → 被引擎推入 ranges，但不产生过滤效果）；任一臂 null → 整体 null（fail-open 不过滤）。
    - `COMPARISON`：`num = Number(node.right)`，`!Number.isFinite(num)`→null；`left==='age'`：`<`/`<=`→`{maxAgeMinutes:num}`，`>`/`>=`→`{minAgeMinutes:num}`；`left==='tokenAgeSec'`：同上但 `num/60`；其它→null。
    - 其它节点（`IS_NULL` 等）→null。
  - 最小实测：`age > 1.2` → `{minAgeMinutes:1.2}`；`age <= 3` → `{maxAgeMinutes:3}`；`age >= 1.33 AND age <= 30 AND volume > 5` → `{min:1.33,max:30}`；`(age > 1 AND x < 2) AND age < 5` → `{min:1,max:5}`；`age > 1 OR volume > 5` → null；`(age > 1 AND x < 2) OR y > 3` → null；`age > abc` → null；`tokenAgeSec < 90 OR (tradeCount >= 25 AND tokenAgeSec < 600)` → `{max:10}`；`tokenAgeSec < 90 OR tradeCount >= 25`（裸 OR，无帽）→ null；`(age >= 1 AND age <= 5) OR (age >= 10 AND age <= 20)` → `{min:1,max:20}`。
  - **AST 直传红线**：`StrategyEngine.loadStrategies` 存的是 AST 对象；若调用 `String(s.condition)` 会变成 `"[object Object]"` 解析失败→恒 null（e50 事故）。引擎必须把 `s.condition`（AST）直接传 `extractBuyRangeFromCondition`。
- BacktestEngine 注入（L853–866）：`backtestConfig.faPreFilter !== false`（默认开）时对所有 `action==='buy'` 且 `condition` 真值的腿提取；`ranges.length > 0 ? setPreFilter(ranges) : setPreFilter(null)`；日志 `FA preFilter 已启用…age∈[…]`。
- FourMemeWssTradingEngine（L993–1012）：`_mergedWsConfig().faPreFilter !== false`（默认开）；同款提取与 `setPreFilter`；Flap 继承不覆写；**live 不调 `shouldSkipTickBuild`**，出窗票由 `_buildFactorMap` 返回 null → `processTick`/`applyWalletTick` 尾部不 emit（同族副作用序列：TPA/OPB per-tick 停，OPB 有 60s 扫描兜底）。`fourmemeWs.faPreFilter===false` / `backtest.faPreFilter===false` 可关闭。
- **红线 14（age 子句并集）**：preFilter 区间 = **全部买腿**（含 `buyPhase:'repeat'` 回补腿）condition AST 的 age/tokenAgeSec 子句并集；repeat 腿下界须 ≥ 首回合买腿最小下界（**主包 3s = 0.05 分钟**；repeat 腿为 15s/45s，旧写“主包 15s”陈旧），否则改变首回合进入 build/去抖的时点；不是单腿独立预筛。改后核对引擎日志「FA preFilter 已启用…age∈[…]」，A/B 两臂 `preFilterSkipped` 计数相同，跑 `_test_reentry_leg` D 段。
- Backtest 主循环 `tickBuildSkip`（L968，`backtestConfig.tickBuildSkip !== false`，默认开）：持仓票恒 `buildFactorMap`（含持仓峰值推进）；未持仓票先 `shouldSkipTickBuild(tick.token_address, tick.timestamp)`，true → `continue`（跳过 build/touch/卖腿/graduation 消费，与 build-null 异步等价）；窗内未持仓票不在 tick 路径 build（fire 评估时独立构建）；显式 false 恢复每 tick 全量 build。测试 `_test_backtest_tick_build_skip` A9 锁定 9 采样点（含中途 setBuyState/clearBuyState）`predicate ⇔ build === null`。

### 6.4 `emitFactors` 与事件

- `processTick(tick, opts)`：
  - `emitFactors = opts.emitFactors !== false`（缺省 true）；`deferWallet = opts.deferWallet === true`。
  - 校验 `token_address` 与 `timestamp` 假值 → 返回 null（不计数）。
  - `_stats.ticksProcessed++`；建 state（即使 emit false）；价格/流量段/钱包段（非 defer）正常执行。
  - 尾部：`let factors = null; if (emitFactors) { factors = this._buildFactorMap(state, ts); if (factors) { this._stats.factorsEmitted++; this.emit('factorsUpdated', {tokenAddress, factors, tick:{token_address, trade_type, price_bnb, price_usd: tick.price_usd || null, block_number, timestamp: ts, tx_hash: tick.tx_hash || null, log_index: tick.log_index != null ? tick.log_index : null}, tokenState: state}); } }`
  - 返回 `{factors, priceAccepted, priceOutlier}`；`emitFactors:false` → `factors:null`、events 0、`factorsEmitted` 不增、**不调用 build**（故 `preFilterSkipped` 也不增）。
  - 出窗（emit true）：build 返回 null → 不 emit、`factorsEmitted` 不增、`preFilterSkipped++`；返回 factors null。
- `applyWalletTick(tick, opts)`：
  - 校验 token/timestamp 假值→null（不计数）；无 state→**throw** 逐字 `[FA] applyWalletTick: token <token> 无 state——价格段必须先行（processTick deferWallet）`（T4a §2.3/单测）；`walletDeferredApplied++`；钱包段聚合；`_noteSlamEvent`。
  - `opts.emitFactors !== false` 时 `_buildFactorMap(state, tick.timestamp)`（**用该 deferred tick 自己的 ts 作为 as-of**，乱序回推时可为旧 now）并 emit 同形状事件；否则不 build、返回 null（但 wallet 段照做且 `walletDeferredApplied` 已增）。
- 两段（defer）同一 tick 各 emit 一次（价格段、wallet 段）；消费侧按 `tx_hash:log_index` 去重（T4a/T4b 详述；T4i fixture 锁 emit-off/true 基本形状）。
- `buildFactorMap` / `buildTriggerFactorMap` 不 emit、不改 `factorsEmitted`。

### 6.5 `getFactorKeys()` 探针与副作用

```js
getFactorKeys() {
  const state = this._createEmptyState('__FACTOR_KEY_PROBE__', Date.now());
  const factors = this._buildFactorMap(state, Date.now());
  const keys = new Set(Object.keys(factors || {}));
  for (const k of [23渐进键]) keys.add(k);
  return keys;
}
```

- 探针 state：
  - tokenAddress 恰为 `'__FACTOR_KEY_PROBE__'`；createdAtMs = 第一次 `Date.now()`（若传 0/falsy 则再 Date.now()）；**不加入 `this._states`**；`trackedTokens` 不变；`_stats` 不变；无事件。
  - 调完整构建（`_buildFactorMap(probe, now)`，opts=null）：因此会读取实例 `_preFilter`、模块级 `_marketFeedEnabled`/shared overrides（按探针地址查，若恰好键名命中则值变、键集不变）。
  - 空态完整构建产 467 键（§0.1）；`getFactorKeys` 再并 23 渐进键 → **490** 键；sha `07d95b…`。
  - `_noteMmShapeState`/`_noteOrganicShapeState` 只改探针 state（不存 `_states`）；market feed on 且 memo 计算时 `_getMarketSnapshot(now)` 写模块级 `_marketRegime.snapMinute/snap`（T4g 验收副作用）；`_cheatGatePriceAnchor` 探针 raw key 为大写，`markCheatGateEvaluated` 小写写入，公共 API 无法命中（若直接注入 Map 另论）。
  - **preFilter 副作用**（实测）：实例 `setPreFilter([{minAgeMinutes:5,maxAgeMinutes:10}])`，探针 createdAt≈Date.now()、build now≈Date.now() 同刻（固定钟）→ age=0 出窗 → `_buildFactorMap` 返回 null 且 `_preFilterSkipped++`（+1）→ `Object.keys(null||{}) = []` → 返回恰 **23 个显式渐进键**。区间含 0（如 `[-1,10]`）→ 490 键且 skipped 不增。
  - 时钟：JS 两次 `Date.now()`；fixture 固定为同一值；Rust `get_factor_keys(now_ms)` 同 `now_ms` 创建探针与构建（age=0），不读系统钟。
- Rust 契约（沿用 T4a Q2/Q17 默认严格复刻）：必须走「探针 state + 完整构建（受实例 preFilter 影响）+ 合 23 键」路径；**不得**实现为纯静态键表绕过 preFilter 计数与状态/memo 副作用。T4a 阶段 61 键断言在 T4i 升级为 490；preFilter 出窗 23/1 保持。
- 键集来源/稳定性：490 = 370 literal + 75 追加 + 45 条件组；在空探针下条件组中 `holderTrendDataPoints/ExSniper`(2)+firstBigBuy(12)+holderHistory(7)+organic(1)=22 键在场、trend(11)+holderTrend(12)=23 缺席后显式补齐；**构造参数（maxTrackedTokens/maintainClassifierTracks/ignoreLaunchPriceBnb/flapP0CachePath）、`registerToken`、10 个名单 setter、fresh/sybil 注入、narrative/cheat/gmgn/issuer/factorPreBuy 静态 override、market feed 开关均不改变空实例键集**（override 仅当 key 恰为探针地址 `'__FACTOR_KEY_PROBE__'` 时改变对应值，不改变键集）；只有 preFilter 出窗跳过（返 23）或未来代码改键集会变。

---

## 7. 键集完整性、重复键与审计

### 7.1 490 键来源核对

- 全量 `getFactorKeys` 集合 == `pointtype-arm-matrix.json.factorKeys.keys`（逐键，490/490），sha `07d95b…`。
- 9 切片（T4a 38、T4b 82、T4c 80、T4d 75、T4e 81、T4f 36、T4g 31、T4h 67、T4i 0）两两无交，并集 490、sha 同。
- 无重复键：490 集合 0 重复；literal 370 唯一；追加赋值唯一 102（仅 `fdv` 与 literal 重叠且为预期覆盖）；`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST`/`_ORGANIC_SHAPE_DEPENDENCY_KEYS` 各自 0 重复。
- 顺序：JS 对象键序无契约；`fdv` 赋值不改键位置（JS 首次定义位置）；Rust 用 `IndexMap` 按源顺序插入，`FactorMap::insert_*` 对已存在键覆盖保持原位置（同 JS assignment）。`getFactorKeys` 返回 `Set`/`IndexSet`；fixture 比较前排序（`$jsSet`）。

### 7.2 点类型/臂引用键闭包审计（验收脚本/单测）

T4i 必须提供（Rust test 或脚本）以下闭包检查，输入固定为基线源码/矩阵（零 DB）：
1. `get_factor_keys(now)` 排序 sha256 == `07d95b…`，集合 == 矩阵 `factorKeys.keys`。
2. 9 切片键清单并集 == 490（并应用 spec 常量校验：`SUBSET_FAST_KEYS`(176) sha、`TRIGGER_CHEAP_KEYS`(108) sha、`ORGANIC_SHAPE_DEPENDENCY_KEYS`(12) sha；cheap ⊆ fast，organic ⊆ fast，cheap∪organic=110）。
3. 用 `richer-strategy::ConditionEvaluator::collect_factor_keys` 对下列条件文本集合收集键并断言 ⊆ 490：
   - `POINT_TYPES[].condition`（29 条中 28 非空）
   - `premise.confirmCondition`（存在 premise 的类型）
   - `point-type-router.js` 导出 `*_CONDITION` 常量（MM 系列/MM_REGULAR_PIT_CONDITION/STEADY_TREND_CLIMB_CONDITION/QUIET_HOLD_LOW_TURNOVER_CONDITION/EPR_ABSORPTION_CONDITION/EARLY_PULLBACK_HOLD_REFINED_CONDITION/EARLY_SELL_ABSORPTION_REBOUND_CONDITION/HIGH_MOMENTUM_COOL_TURNOVER_CONDITION/LATE_PIT_SHAKEOUT_RECLAIM_CONDITION/NOT_BURST_CONDITION/MM_ORGANIC_MOMENTUM_BASE_CONDITION 等）
   - `sell-point-type-router.js` `SELL_POINT_TYPES[].condition()` 生成的文本（6 档非 normal；实测引用 **4 键** `marketCap`, `tokenAgeAtMcap40Sec`, `boughtByPointType`, `profitPercent`——`market_maker_loss`/`mega_cap` 含后二者；4 键均 ⊆ 490，总并集仍 149）
   - `PACK_DEFINITION.buyLegs[].condition` 与 `sellLegs[].condition`
   - 实测并集 **149 键，0 不在 490**（基线 `093732b3`）。
4. 主包触发键推导：`collectFactorKeys` 并集 85 键、∩`TRIGGER_CHEAP_KEYS` 53 键、全部 ⊆ fast list；用 fixture `fa-t4i-trigger-keys-001` 固定（见 §10）。
5. 119 gateArms 代码谓词与 8 policyMissing 名：归 M3，不在 T4i 条件键闭包内；但 M3 消费的因子键若补齐需回到本审计确认 ∈ 490。

### 7.3 键集 sha 核对方法（可复现）

Node：
```js
const crypto = require('crypto');
const keys = [...new FA({}).getFactorKeys()];
const sha = crypto.createHash('sha256').update([...keys].sort().join('\n')).digest('hex');
// 期望 07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039
```
9 切片并集：
```js
// 从 plan §5.2 各 #### M1-T4x 代码块解析，或直接取矩阵 keys 分片
const union = [...slicesA, ...slicesB, ..., ...slicesH]; // 长度 490，Set 490，两两交 0
sha([...union].sort()) === fullSha  // 实测 true
```
Rust test：`fa_t4i_key_integrity` 断言 `get_factor_keys(now)` 排序 join("\n") sha256（用 `sha2` 或 richer-core 现有 sha 工具；T4a 已用 `sha256_hex`）等于常量；同时断言排序 Vec 长度 490、与矩阵 keys 相同（矩阵以 test fixture 嵌入或从 `docs/rust-migration/pointtype-arm-matrix.json` include 路径读取）。

---

## 8. 热路径性能约束与回归锁

### 8.1 JS 事故与锁（必须继承到 Rust 设计）

- 事故 1de81d7b：`_buildFactorMap` 的字面量中混入 `...this._dumpingBuyerFactors(...)` → V8 放弃对象字面量快路径；小票 buildFactorMap 48µs→800µs（17×），活跃基准 13s→91s，182 36h 回放 100s→10min；350 个功能单测全绿（性能回退静默）。
- `_test_fa_factor_map_hot_path.cjs` 三个锁：
  - A1 结构锁：`_buildFactorMap` 中 `const factors = { ... };` 区域不得出现任何 `...`（`_test` 切片长度 >50000 且含 dumpingBuyerMaxBuyBnb/maxBlockBuyBnb）；
  - A2 相对耗时锁：3000 次 `buildFactorMap` 耗时 ÷ 同大小因子表 3000 次 `JSON.parse` 耗时 **< 4**（本机独立复测 ratio≈1.14–1.20；单测整文件 7/0）；
  - A3 对照：385 键字面量中放展开耗时 ≥20×（V8 机制对照）。
- B1–B4 的 `_dumpBest` 暴力对拍属 T4d，但同文件锚点；T4i 跑整文件作为回归闸门之一。

### 8.2 Rust 对应约束（等价防退化）

1. **禁止热路径对象展开等价物**：`FactorMap` 构建不得用「先建全量 map 再 extend/filter/clone」做子集；子集路径不得分配/填充 490 键 map；不得在 build 内序列化（`serde_json`/`to_json`/`Debug` 格式化）或日志。
2. **预分配容量**：为 `FactorMap` 增加 `with_capacity(usize)`；完整构建预留 490 + 条件组余量（或按可达数 467 起）；子集构建容量 = `eff_needed.len()`（organic 请求时为 requested ∪ deps 大小）；cheap 构建约 110 容量。
3. **按需分配/短路**：所有组先 `need_any` 再调 helper；`_effNeeded` 仅在请求 `secSinceOrganicShape` 时合并 12 deps（其余借用原集合，不复制全量 Set）；`if (need(k))` 逐键检查用 O(1)（`IndexSet`/`HashSet`）；未经请求的昂贵 helper（活动环、趋势扫描、钱包循环、扫块统计、名单循环、市场快照）零调用。实测 JS 子集相对耗时（本机背景观测，3000 次，120-tick 活跃状态；非验收阈值，benchmark 报告须记录环境与 seed）：完整 191.3ms；176 fast 键 141.5ms（0.74×）；110 cheap 键 58.0ms（0.30×）；8 键子集 13.4ms（0.07×）；完整/JSON ratio 1.2。
4. **共享公式避免漂移与重复**：完整/子集/trigger 路径对同一键必须走同一公式核（或逐字同式），避免两套实现造成值漂移与重复分配；用 `Object.is` fixture 锁定。
5. **`getFactorKeys`**：走探针完整构建（一次 490 构建成本）；不得缓存为静态表绕过 preFilter；可在测试中记录耗时但非热路径。
6. **基准门槛（Lead Q5 已裁定）**：
   - **主目标**：同状态/同请求键集下，Rust 子集/触发路径 vs JS `buildFactorMap`（或等价 JS 基线）**≥2×** 加速；若纯 subset 无法直接对 JS 同函数，则对比 **Rust full build vs JS full build ≥2×**，并报告 subset 相对 Rust full 的加速比。
   - **须附 benchmark 脚本与数据**：提交可复跑脚本（如 `scripts/rust-parity/bench-fa-t4i.cjs` 或 `rust/crates/richer-fa/benches/fa_t4i_bench.rs`）+ 输出数据报告（同机 JS baseline 与 Rust 数据、固定状态/seed/请求键集、预热次数/N、耗时与比值、中位数/分位）；缺脚本或数据不接受。
   - 次要结构性比值（参考）：完整 `build_factor_map`（490 键状态）耗时 ÷ 同 490-key `FactorMap` clone/JSON 解析耗时 **< 4**（镜像 A2）；8 键子集 ≤ 0.25× 完整构建；110 cheap ≤ 0.5× 完整构建；报告同机/seed/环境。
   - **Lead Q5 口径确认（2026-12-24，依据 QA `qa-m1-T4i-verification.md` 实测）**：≥2× 主目标的同键集样本为 **full（490）/ fast（176）/ cheap（108）**（覆盖生产 85 触发键/53 cheap 键集；实测 2.28–2.36× / 3.80× / 3.06×）；**极小键集（如 8 键）**固定开销占主导，同键集相对 JS 为 ~1.28–1.29× 属参考项不单独判 blocking，但须报告其相对 JS full 加速（实测 27.8×）与相对 Rust full 比值（≤0.25×）。若未来要求在极小键集上也 ≥2×，另立优化任务；A2 镜像以 `full / 同 490-key JSON parse < 4` 为准（`full / clone` 非有效镜像）。
   - 结构/测试锁：`fa_t4i_hot_path_guard`（或 code review 清单）检查 `factor_map`/`subset` 源码不调用 `serde_json`、不 `clone` 全量 `FactorMap`、子集函数不含对完整构建函数的调用；`debug_assert!` 检查完整 base/全量键数（§9.1）与无重复键（**例外**：`fdv` 在字面量插入 0 后由 `factors.fdv = factors.marketCap` 覆盖；按“单次插入时写最终值”或“显式允许 `fdv` 覆盖且保留键位”建模，不得因此触发重复键断言；单测锁 `fdv == marketCap` 与键位置）。

### 8.3 回归锁对应关系

| JS 锁 | Rust 对应测试（建议名） |
|---|---|
| `_test_fa_factor_map_hot_path` A1/A2/A3 | `fa_t4i_hot_path_structural` + `fa_t4i_perf_relative`（bench，ignored/独立脚本） |
| `_test_fa_backtest_speedups` E1 | 由 `richer-strategy` T1 fixture 覆盖（T4i 复用） |
| `_test_backtest_trigger_factor_subset` B2/B5/B6b | `fa_t4i_subset_parity` + fixture `fa-t4i-subset-001/cheap-001` |
| `_test_backtest_trigger_factor_subset` B3 | `fa_t4i_needed_keys_shape` + `fa-t4i-neededkeys-001`（补键集形状断言，JS B3 缺） |
| `_test_backtest_tick_build_skip` A9/D3 | `fa_t4i_prefilter_predicate_equivalence` + `fa-t4i-prefilter-001` |
| `_test_organic_shape_memory` H/I/L | `fa_t4i_organic_union` + `fa-t4i-organic-001` |
| `_test_fourmeme_fa_factors` 键集 | `fa_t4i_key_integrity`（490 + sha + 矩阵） |

---

## 9. Rust API 与文件结构设计要求

### 9.1 公开/内部 API

```rust
// types.rs（新增）
impl FactorMap {
    pub fn with_capacity(cap: usize) -> Self;
    pub fn contains_key(&self, key: &str) -> bool;
    // insert_* 保持 IndexMap 语义：已存在键覆盖值、保留原插入位置；返回旧值可选
}

// keys.rs（新模块，导出常量；顺序=JS 源清单顺序，sha 常量用于测试；键常量留 richer-fa）
pub const SUBSET_FAST_KEYS: [&str; 176];
pub const TRIGGER_CHEAP_KEYS: [&str; 108];
pub use crate::organic::ORGANIC_SHAPE_DEPENDENCY_KEYS; // T4g organic.rs 单一实现（12 键），禁止在 keys.rs 复制第二份声明
pub const GRADUAL_KEYS: [&str; 23]; // T4a 已有
pub const ALL_FACTOR_KEYS_COUNT: usize = 490;
pub const ALL_FACTOR_KEYS_SHA256: &str = "07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039";
pub const SUBSET_FAST_KEYS_SHA256: &str = "f3d25d08708d3286f99d015948e776273ee7f8cb288cfc736906322caac1a27b";
pub const TRIGGER_CHEAP_KEYS_SHA256: &str = "7a1558dacc1645550531d99e8a57cab97bc3de5d7f6665f786c7214211e4a2cd";
pub const ORGANIC_SHAPE_DEPENDENCY_KEYS_SHA256: &str = "2cd95ac873601d6e88d30b433f32833fb1e12f4ef0b564991f7dddac398cd8ab";

// factor_map/subset or factor_map.rs
pub use crate::organic::is_organic_shape_matched; // T4g organic.rs 单一实现（14 子句/12 键；非有限/缺/null → false），禁止第二份谓词

impl FactorAggregator {
    // T4a 已有，T4i 补齐全部 490 键语义
    pub fn build_factor_map(&mut self, token: &str, now_ms: i64) -> Option<FactorMap>;
    // T4i：None=完整无 opts；Some(&[]) 与 None 不同（未持仓→子集 {}；持仓→完整 base 445 占位）
    pub fn build_trigger_factor_map(
        &mut self, token: &str, now_ms: i64, needed_keys: Option<&[String]>
    ) -> Option<FactorMap>;
    // 内部：完整/子集分离；有效键集为 IndexSet<&str> 或借用
    fn can_use_subset_factor_map(keys: &IndexSet<&str>) -> bool;
    fn build_subset_factor_map(&mut self, token: &str, now_ms: i64, keys: &IndexSet<&str>) -> FactorMap;
    fn build_full_factor_map(&mut self, token: &str, now_ms: i64, needed: Option<&IndexSet<&str>>) -> Option<FactorMap>;
    // T4a 已有方法保持：get_factor_keys(&mut self, now_ms) -> IndexSet<String>;
    // set_pre_filter / get_pre_filter_skipped / should_skip_tick_build(&mut self, token, now_ms) -> bool;
}
```

- 建议签名取舍：当前 T4a `build_trigger_factor_map` 返回 `Result<Option<FactorMap>, FaError>`，T4i 可改为 `Option<FactorMap>`（推荐，去除 `UnsupportedNeededKeys`）或保留 `Result` 并恒 `Ok`；若改签名需同步更新 `rust/crates/richer-fa/tests/t4a_units.rs`（`UnsupportedNeededKeys` 断言）与 T4a harness。**不得**保留 `UnsupportedNeededKeys` 作为生产路径兜底。
- `needed_keys: Option<&[String]>`：内部 `IndexSet<&str>` 去重；空切片与 `None` 严格区分；未知字符串允许（按 JS 落完整路径）；非字符串/不可迭代仅 JS 边界（Rust 边界不需要模拟 `new Set('abc')`/TypeError，fixture 标 `jsOnly`）。
- `build_trigger_factor_map` 顺序（必须与 §2.1 一致）：先查 state 存在（否则 None）→ `None` 转完整 → 构键集 → `positions==0 && can_use_subset` 则 `should_skip_tick_build`（可能返回 None+计数）→ `build_subset_factor_map`；否则 `build_full_factor_map(Some(keys))`。
- 借用/可变冲突：`should_skip_tick_build` 需要 &mut self（计数），实现时先读取 state 的 `position_count`/存在性，再调谓词，再取 state mut 构建；保持 JS 先判 state 无副作用语义。
- `get_factor_keys(&mut self, now_ms)`：沿用当前探针路径，完整构建须返回 490（空实例）；构造探针 `TokenState::new("__FACTOR_KEY_PROBE__", now_ms)`，`now_ms` 同时用于 build（age=0）；合并 `GRADUAL_KEYS`；preFilter 出窗保持返回 23 且 `pre_filter_skipped += 1`；不插入 `states`、不动 `stats`。
- `is_organic_shape_matched(&FactorMap)`：按 JS L1460–1488 精确 14 子句：`tokenAgeSec>=3, actTotalBnb>=2.1, tradesPerSecSinceLaunch>=1.5, blockGapLe1Pct16>=80, bundle2WalletBnbSharePct>=60, firstBlockBuySupplyPct<25, launchBundleClusterSharePct<=40, currentVsLaunchPct>=80, currentVsLaunchPct<=300, tradedBlkCount>=5, tradedBlkCount<=70, minMaxBlockSpan>=5, gmgnRouterBuySharePct<=60, riseSpeed>=450`；每个值必须 `typeof number && finite` 否则该子句 false；缺键/null/其他类型 false；与 `ConditionEvaluator.evaluate` 同条件 2000 随机帧实测一致（organic test G）。T4g 负责 `_noteOrganicShapeState` 调用，T4i 保证子集/needed 路径在正确时机把依赖键物化后调用（§14 Q9 对签）。

### 9.2 文件结构建议（在 T4a 基础上）

```
rust/crates/richer-fa/src/
  keys.rs            # SUBSET_FAST_KEYS / TRIGGER_CHEAP_KEYS + sha 常量；re-export T4g 的 ORGANIC_SHAPE_DEPENDENCY_KEYS / is_organic_shape_matched（单一实现，不复制）
  factor_map/
    mod.rs           # build_factor_map / build_trigger_factor_map / get_factor_keys 门面
    full.rs          # 完整路径（490 键；opts.neededKeys；占位；条件组；状态推进次序）
    subset.rs        # 子集路径（仅 fast 键；effNeeded organic 并集；anchor 副作用）
    shared_scalars.rs / groups... # 与 T4a–T4h 共享键公式核（避免重复实现）
  prefilter.rs       # 已有；共享 should_skip_age；检查 NaN/Infinity/字符串边界的 JS 语义
```

- `FactorMap` 与 builders 分文件；禁止在 full/subset 内复制两份公式核（或由 T4a–T4h helper 导出）；`full.rs` 不得出现 `serde_json`/`to_json`/`clone` 全表/动态 `extend`；`subset.rs` 不得调用 `full` 构建。
- 状态字段：T4i 需 `TokenState` 已有 `_organic_shape_last_ms/_organic_shape_last_eval_ms`、`_mm_shape_*`、`_positions`（**Lead Q2 裁定：直接引用 T4f 的 `PositionState` 强类型（部分键 patch 编码）；fixture 用 T4f 规则种 positions，不再等独立类型**）；`encode.rs` 快照/patch 需补这些字段（含 T4f `PositionState` 的 `_positions` 编码规则；当前 `DEFAULT_STATE_FIELDS`/`EXTRA_STATE_FIELDS` 未含 organic/mmShape/_positions）。

### 9.3 消费侧（richer-strategy / engine 接线）要求

- 消费侧（`richer-strategy`/引擎层；**`richer-fa` 不依赖 `richer-strategy`**，Lead Q6）直接复用 `richer-strategy` 现有：`ConditionEvaluator::collect_factor_keys`、`extract_buy_range_from_condition`、`evaluate_tri`、`StrategyEngine::may_trigger`（T1/T2 已实现）；T4i 只加消费侧集成 fixture（复用 T1/T2 fixture），不重写。
- **Lead Q6 裁定**：键常量（fast/cheap/organic）留 `richer-fa`；消费侧 `collect_factor_keys`/`evaluate_tri`/`may_trigger`（及 `extract_buy_range_from_condition`）留 `richer-strategy`（已迁移）；**禁止 `richer-fa` 依赖 `richer-strategy` 形成循环**（`deriveTriggerKeys` 若在引擎层实现，以参数接收 `richer_fa::TRIGGER_CHEAP_KEYS`）。
- 触发键派生参考实现（消费侧：`richer-strategy`/引擎层，入参传 `richer_fa` 常量；不得反向依赖）：
  ```rust
  // 输入 buy 策略条件（AST/字符串）列表与 FA 导出的 TRIGGER_CHEAP_KEYS
  // 返回 (buy_trigger_keys: Option<BTreeSet<String>>, trigger_cheap_keys: Option<BTreeSet<String>>)
  // 语义逐字对齐 BacktestEngine L741–764：
  //   仅收集 action==='buy' && condition 真值；每条 condition collect_factor_keys；
  //   解析错误忽略该腿；size==0 → None；cheap = buy_set ∩ cheap_list；size==0 → None。
  ```
- preFilter 区间收集参考实现：遍历所有 `action==='buy'` 且有 condition 的腿（包括 buyPhase repeat），`extract_buy_range_from_condition` 非 null 推入 `ranges`；`ranges` 非空→`set_pre_filter(Some(ranges))`，否则 `None`；开关默认 `fa_pre_filter !== false`。不按 buyPhase 过滤（红线 14）。

---

## 10. 测试锚、fixture 与录制清单

### 10.1 必改/必补的 Rust 测试与 harness

| 对象 | 当前状态 | T4i 要求 |
|---|---|---|
| `rust/crates/richer-fa/tests/t4a_units.rs` | `get_factor_keys` 期望 61；`build_trigger_factor_map(Some)` 期望 `UnsupportedNeededKeys` | 更新为空实例 490、preFilter 出窗 23/1；`Some(['age'])` 未持仓→1 键/持仓→445；删除 `UnsupportedNeededKeys` 断言 |
| `rust/crates/richer-fa/tests/t4a_fixtures_parity.rs` | `getFactorKeys` 只返回 T4a 61 键投影；`buildTriggerFactorMap` 非 null neededKeys 报错 | 参数化/新增 T4i mode：键集按实际完整 490（或 fixture 指定投影）对拍；允许 neededKeys 数组/null；新增 T4i fixture 集 |
| `rust/fixtures/fa/t4a/fa-t4a-keys-001.json` / `-keys-prefilter-001.json` | -001 期望 61 投影；-prefilter 现有两次调用：`keysOut1=23/sk=1`、`keysOut2=23/sk=2`、`keysIn=61(投影)/sk=0` | T4i 后 -001 的全量断言改 490（或保留 61 作为子集投影 + 新增 T4i keys fixture 锁 490/sha）；-prefilter 保持 **23/1 与 23/2**（区间含 0 的 `keysIn` 按 61 投影/490 全量语义） |
| `scripts/rust-parity/fa-t4a-fixture-harness.cjs` / `record-fa-t4a-fixtures.cjs` | 投影 38 键；`getFactorKeys` 硬断言 61/23；拒绝 non-null neededKeys | 见 §10.2 的具体扩展清单（**优先复用/合流工作树已出现的 `fa-t4b-fixture-harness.cjs`/slice 参数化，或新建 `fa-t4i-fixture-harness.cjs`；不复制第三套 harness**；既有 T4a **32** fixtures 不回归） |
| Rust 单测（建议） | — | `fa_t4i_subset_parity`、`fa_t4i_cheap_keys`、`fa_t4i_needed_keys_envelope`、`fa_t4i_prefilter_predicate_equivalence`、`fa_t4i_organic_union_latch`、`fa_t4i_key_integrity`、`fa_t4i_key_lists_sha`、`fa_t4i_hot_path_structural`、`fa_t4i_perf_relative`（ignored bench）、`fa_t4i_trigger_key_derivation`、`fa_t4i_emit_off` |

### 10.2 Fixture harness 扩展清单（可执行）

基于 `scripts/rust-parity/fa-t4a-fixture-harness.cjs`（当前 612 行）与 `core-fixture-codec.cjs`：

1. **投影参数化**：`T4A_KEYS` 38 键投影 → `slice`/`projectKeys` 模式；T4i 模式缺省投影 **结果对象的全部自有键**（不因某些键缺失抛错），并在每个快照结果额外输出 `keySetSorted: Object.keys(result).sort()`（用于捕获 base 445 / 452 / 446 / 0 / 23 等键集形状；值对象同时保留 `undefined` 的 `$jsUndefined` 编码以区分缺席）。`events[].factors` 同投影；`events` 可加 `factorsKeyCount`。
2. **`buildTriggerFactorMap` op**：允许 `neededKeys` 为 `null`（完整）、数组（含 `[]`、重复键、未知键、176 fast 全量、108 cheap）；harness 侧 `neededKeys === null || undefined ? null : new Set(op.neededKeys)`（JS 语义）；若 fixture 要测字符串/数字 jsOnly，加 `rawNeededKeys` 分支直接传原值并捕获 `$jsThrow`；返回 null 或 factors（带 keySetSorted）。
3. **`getFactorKeys` op 参数化**：T4i 模式不再硬断言 61/23；记录实际 `fullKeyCount/fullKeysSha256` 到 `jsOracle`；期望 `$jsSet` 为实际排序数组（T4i keys fixture 期望 490 / 出窗 23）；保留 T4a 61 投影仅用于 T4a fixture（避免回归）。
4. **新 ops**：
   - `getTriggerCheapKeys` → 返回 `FA.TRIGGER_CHEAP_KEYS`（数组）；`getOrganicDependencyKeys` → 返回 `FA.ORGANIC_SHAPE_DEPENDENCY_KEYS`；`isOrganicShapeMatched`（factors 对象 → bool）；可选 `readSubsetFastKeys`（读源文件常量，仅录制 oracle 元数据，不是 JS API）。
   - `collectFactorKeys`（cond 字符串/AST → 排序数组）；`extractBuyRangeFromCondition`（同上 → `{minAgeMinutes?,maxAgeMinutes?}`，±Infinity 用 `$jsNumber`）；`evaluateTri`（cond、factors、knownKeys 数组/null → true/false/null）；`mayTrigger` **复用 T1/T2 strategy fixture `rust/fixtures/strategy/engine/eval-sort-cases.json`（已覆盖 mayTrigger 54 处），不新增 op**。
   - `deriveTriggerKeys`（输入 legs `[{action, condition}]` → `{buyTriggerKeys: sorted|null, triggerCheapKeys: sorted|null}`）逐字镜像 BacktestEngine L741–764；可对主包条件录 85/53；错误条件腿捕获忽略。
   - `getTokenState` 字段白名单扩展：`_organicShapeLastMs, _organicShapeLastEvalMs, _mmShapeBrokenSinceMs, _mmShapeLastEvalMs, _mmShapeStrictBrokenSinceMs, _mmShapeStrictLastEvalMs, _priceSeries, _holderSeries, _holderExSniperStartBlock, _holderHistorySnapshots, _dipState, _shakeoutState, _blockLiqMap, _entrySmallSellBlocks, _walletNetTokens, _buyerVolume, _blockBuyWalletsAll, _blockBuyBnbAll, _maxBuyBlockWallets, _famousSellEvents, _smartSellEvents` 等 T4i 组合/占位 fixture 需要的字段（按 owning slice spec 追加；`getTokenState` 字段缺失时 `$jsUndefined`）。
   - 持仓种子（**Lead Q2 裁定**）：T4i 持仓 fixture 引用 T4f 的 `PositionState` 强类型（部分键 patch 编码），fixture 用 T4f 规则种 positions（harness 提供 `setBuyState`/`patchTokenState` `_positions`，按 T4f §9.1 的 `$jsMap`/强类型形状）；Rust `encode.rs` 按 T4f `PositionState` 规则支持快照/patch `_positions`；**不再等独立类型**。
5. **`emitFactors`**：现有 `processTick/applyWalletTick` 已透传 opts 并记录 events；T4i 模式需在 events 记录 `factors` 全键（或投影）+ `events` 空数组表示 0 事件；`getStats` 已可用。
6. **时钟/编码**：`Date.now` 固定为 fixture clock（现有 `this._origDateNow`/clockTarget 机制保持）；`getFactorKeys` 两次 `Date.now()` 固定同值（或 Rust 用同一 now_ms）；数值 `Infinity/-Infinity/NaN/-0` 一律 `$jsNumber`；`undefined` → `$jsUndefined`；`Set` → `$jsSet`（getFactorKeys 排序）；`Map` → `$jsMap`。
7. **录制器**：新增 `scripts/rust-parity/record-fa-t4i-fixtures.cjs`（或扩展 T4a 录制器），输出 `rust/fixtures/fa/t4i/<id>.json`，含 `baselineCommit:"093732b3"`、`sourceSha256`（至少 FA/ConditionEvaluator/StrategyEngine/BacktestEngine/point-type-router/sell-point-type-router/pack 部署脚本）、`fixtureSha256`；每 fixture 重 require FA 并重置共享静态态；所有期望来自真实 JS 运行，禁止手写数值。
8. **比较器使用**：`node scripts/rust-parity/compare.cjs --js out-js.json --rust out-rust.json`；对象键序无关；但 `keySetSorted` 是数组，顺序敏感（恰好锁键集形状）；非浮点/结构逐位；浮点 ≤1e-9；舍入键可由 JS 实数精确断言（`Object.is` 在 Rust 单测）。

### 10.3 必含 fixture 清单（`fa-t4i-*`）

| fixture id | 场景 | 关键断言 |
|---|---|---|
| `fa-t4i-keys-001` | 空实例 `getFactorKeys`（preFilter=null、feed off）；另建实例 preFilter `[5,10]` 与 `[-1,10]` 各调一次 | 空实例排序集合 490 + sha `07d95b…`；出窗实例 23 键且 `preFilterSkipped` 0→1；含 0 实例 490 + skipped 0；`trackedTokens` 空、`stats` 不变；探针不入 `_states` |
| `fa-t4i-subset-001` | 确定性 260 tick 流（seed 20261215，与 `_test_backtest_trigger_factor_subset` 同源）+ 全名单/behavior 注入；检查点 40/90/130/180/230/末 | 未持仓：完整 vs `neededKeys=全部 176 fast` → 176 键逐键 `Object.is`；单键若干（含 `actTotalBnb`, `maxBlockBuyCircPct`, `quietExit*`, `market*`, `chg5Pct`, `fallLegSec` 等）；`cheap` 108 → 110 键（cheap∪deps）逐键相等 |
| `fa-t4i-organic-001` | H1/H2/I1/I2/I3 形状：请求 `secSinceOrganicShape ± 5 条件键`、cheap∩条件键、ctl 不含新键；空态；later 非匹配帧 | 子集输出 = requested∪12 deps，键逐键等于完整；latch `_organicShapeLastMs/_organicShapeLastEvalMs` 与完整路径一致；ctl 零额外键、latch null；mmShape 状态不被 subset 推进 |
| `fa-t4i-neededkeys-001` | **固定完整 10-tick 序列与时钟**（fixture 落盘定义全部 tick；依次请求 `null`, `[]`, `Set()`, `['age']`, `['notAKey']`, `['age','trendSlope','cheatGrade']`, `['trendDataPoints']`, `['holderTrendDataPoints']`, `['tokenAgeSecSinceFirstBigBuy05']`, `['holderRecent4BlockNetChange']`, `['secSinceOrganicShape','notAKey']`, `['minVsFirstPricePct']`, 全 490；另持仓实例请求 `[]`/`['age']`/`['notAKey']`） | 键集长度 486/0/0/1/445/452/452/459/446/446/446/445/486；持仓 445；`keySetSorted` 精确；**base 445 逐键值与 full(整帧) 逐键值均由 JS oracle 录制**（含占位/跳算差值键清单；差值个数随状态变化，不写死固定数或样例值）；条件组门槛/整组/逐键发射；持仓种子按 T4f 规则（§10.2/§14 Q2） |
| `fa-t4i-cheap-001` | `TRIGGER_CHEAP_KEYS` / `ORGANIC_SHAPE_DEPENDENCY_KEYS` 导出值；`isOrganicShapeMatched` 好/坏/缺键/非有限；`collectFactorKeys` 单测 A1/A2；`evaluateTri` 真值表 A3；`deriveTriggerKeys` 用主包全部买腿条件（实测 85/53）；`mayTrigger` D 场景**复用 T1/T2 strategy fixture（`rust/fixtures/strategy/engine/eval-sort-cases.json` 已覆盖 mayTrigger 54 处），不新增 mayTrigger op** | 常量逐元素/sha；谓词 14 子句边界；collect/evaluateTri/mayTrigger 与 JS 逐位（复用 T1/T2 fixture）；主包键集 85/53 与 `TRIGGER_CHEAP_KEYS` 交集正确 |
| `fa-t4i-prefilter-001` | `setPreFilter` null/[]/单对象/多区间/缺省下界 -∞/NaN 界/字符串界；`getPreFilter` 归一化；边界 `[2,10]` age 1.999/2/10/10.001；`shouldSkipTickBuild` vs `buildFactorMap` vs `buildTriggerFactorMap(fast)` 同结果同计数；持仓豁免（需 position seed）；`setPreFilter(null)` 后恢复；计数不清零 | 见 §0.2 实测值；计数逐次累加；持仓不跳；subset 出窗返回 null 且计数+1（无重复计）；NaN 界永不跳 |
| `fa-t4i-emit-off-001` | `processTick({emitFactors:false})` / `{emitFactors:true,deferWallet:true}` / `applyWalletTick({emitFactors:false})` / `{emitFactors:true}`；preFilter 出窗 + emit true | 返回 factors null / 真实 map；events 0/1/0/1 及 `tick` 字段全量（`price_usd||null`, `block_number`, `tx_hash||null`, `log_index`）；`factorsEmitted`、`walletDeferredApplied`、`preFilterSkipped`、`ticksProcessed` 逐项一致；emit false 不触发 build（skipped 不增） |
| `fa-t4i-errors-001` | 无 state `buildFactorMap/buildTriggerFactorMap(null/[]/Set()/数字)`（含 preFilter 开/关）；非可迭代 neededKeys（有 state，标 jsOnly）；未知 token `shouldSkipTickBuild` false、`buildFactorMap`/`buildTriggerFactorMap` null 且 skipped 不增；无 state `applyWalletTick` 仍抛 T4a 逐字；`neededKeys` 重复数组/空数组 | 逐条返回值/`$jsThrow`/计数；不因报错产生状态污染；未知 token 三断言（skip=false/build=None/trigger=None） |
| `fa-t4i-random-001..003`（可选更多） | 确定性 PRNG 200–400 tick（直接/defer 乱序/chainLate/尘 tick/离群价）；随机 rosters/behavior/fresh/override；随机 factorParams（排除非有限或单独编码）；随机检查点 `neededKeys` 子集（从 fast 中随机抽、空集、全 fast、cheap、含 organic） | 每个检查点：完整 vs subset Object.is；键集精确 = requested∪(organic deps)；neededKeys 完整路径逐键对拍（含占位）；状态推进按 §2.5（不推进 vs 推进差异记录）；随机种子/最小反例落盘 |
| `fa-t4i-large-001`（182） | 历史窗口 1–2 token 全量 tick（链上序 + 随机 wallet 回推） | 子集/cheap/完整 Object.is；大文件登记 `fixture-index.json`，不进 git |

录制注意：`fa-t4i-subset-001` 等跨路径对比时，若同实例先调完整再调子集，注意完整构建已推进 mmShape/organic 状态；建议用**独立新建实例**或按真实操作顺序录制并双记状态字段；不可对 `tradesNetBuy*` 尾窗/两阶段时序做超范围断言（见 T4b QA B1，属 T4b 语义）。

---

## 11. 验收清单（T4i）

1. `get_factor_keys(now)` 空实例恰 490 键，排序 sha256 == `07d95b…`，与矩阵 `factorKeys.keys` 逐键相等；preFilter 出窗实例恰 23 键且 `pre_filter_skipped` +1；feed off。
2. 三份常量（176/108/12）与 sha 常量逐键匹配 JS；cheap ⊆ fast、organic ⊆ fast、cheap∪organic=110，无重复；`fast ∪ cheap ∪ organic` == fast 176。
3. 子集快路径：未持仓任意 `requested ⊆ fast` 返回键集 `requested ∪ (含 organic ? 12 deps : ∅)`；对全部 176 单键 + 全 fast + cheap 逐键与完整路径 `Object.is`（T4a–T4h 全部键公式已落 Rust 后）。
4. 完整路径 with neededKeys：base 445 键恒在场；45 条件组按 §2.3 门槛/整组/逐键规则发射；占位/跳算值与完整构建的差值键清单由 JS oracle 逐键录制（`fa-t4i-neededkeys-001`，不写死差值个数）；`neededKeys=全部 490` 与完整可达键值一致；状态推进表（mmShape/organic/anchor/peakProfit/memo）逐项与 §2.5 一致。
5. 触发键收集/cheap：`collect_factor_keys`、`extract_buy_range_from_condition`、`evaluate_tri`、`may_trigger` 复用 `richer-strategy` 且 T1/T2 测试仍过；主包实测 85/53 与 fixture；cheap 预筛 false 跳过触发 build、throw 保守继续、triggerOnly 触发后全量重建（BacktestEngine 接线单测语义在 Rust 引擎层落位并锁定；FA 层保证 `build_trigger` 行为）。
6. preFilter：`set_pre_filter` 归一化/清除/边界/负 age/NaN/Infinity；单一谓词；**已注册 token** `should_skip_tick_build ⇔ build_factor_map 为 null`（含在窗/持仓/出窗）；**未知 token（无 state）** `should_skip=false`、`build_factor_map=null`、`build_trigger_factor_map=null`（任意 neededKeys 含数字不抛）、skipped 不增；subset 出窗不双计；`get_factor_keys` 出窗 23/1；引擎注入红线 14（全部买腿含 repeat 并集）在消费侧测试/文档锁定。
7. emitFactors：false 不构建不 emit 不增 factorsEmitted；true 出窗不 emit；两段事件形状与 tick 字段（含 `||null`/`!=null` 语义）逐项；apply 两段恰一次。
8. 键完整性审计：149 条件引用键 ⊆ 490；9 切片并集/互斥；矩阵 490；无重复键；`fdv` 覆盖语义；不引入未知因子。
9. 热路径：结构审查无展开等价物/全表 clone/serde 序列化；**Lead Q5 性能目标**：同状态/同请求键集下 Rust 子集/触发路径 vs JS `buildFactorMap`（或等价）**≥2×**（若纯 subset 无法直接对 JS 同函数，则 Rust full vs JS full ≥2× 并报告 subset 相对 full 加速）；**附 benchmark 脚本与数据报告**（固定状态/seed/同机 JS baseline）；次要结构比值（<4 / ≤0.25× / ≤0.5×）作报告参考；不回归 `fa-t4a` **32 fixtures** 与 `t4a` 单测（除已计划的 61→490、`UnsupportedNeededKeys` 更新）。
10. Fixture：§10.3 全必含场景录制并 JS↔Rust `compare.cjs` 通过（`keySetSorted` 数组精确）；错误/非有限编码正确（`$jsNumber`/`$jsThrow`/`$jsUndefined`）；fixture sha 与 source sha 固定基线 `093732b3`；T4a harness 不回归。
11. `cargo test --manifest-path rust/Cargo.toml --workspace` 全绿、`cargo clippy`/warning 零新增；零 DB/零网络/无系统钟（`get_factor_keys` 等显式 `now_ms`）。
12. 跨切片对签：T4a/b/c/d/e/f/g/h 与 T1/T2 相关 spec 的所有权/断言修订完成（§14）；Lead 对 OPEN-QUESTION 逐条落定。

---

## 12. 附录 A：键清单常量（可直接落 Rust 常量）

### 12.1 `_SUBSET_FAST_KEY_LIST`（176，源序；sorted sha `f3d25d08708d3286f99d015948e776273ee7f8cb288cfc736906322caac1a27b`）

```text
actTotalBnb, actTotalBnb15s, actTotalBnb300s, actTotalBnb30s, actTotalBnb60Ex15,
actTotalBnb60Ex15Buy, actTotalBnb60s, actTotalBnb90Ex60Buy, actTotalBnb90s, age,
actTradesPerSec, actTradesPerSec30s, tradedBlkWin30s, tradedBlkWin60s,
anchor15sMaxBuyBnb, anchorTickIsBuy, athVsFloorPct, athVsLaunchPct, bigBuyersCount,
bigBuyersHeldDust, blockGapLe1Pct16, blockGapLe1Pct64, blockLiquidityCv, blockLiquidityMedBnb,
boughtByPointType, bundle2WalletBnbSharePct, bundle2WalletBnbShareWinPct,
bundle2WalletBnbShareWin32Pct, bundleBlockDensityPct, buyCount, buyVolumeBnb, buyWallets,
cheatCrewBuyBnb, chg10Pct, chg30Pct, chg5Pct, currentPrice, currentPriceBnb,
currentVsFloorPct, currentVsLaunchPct, devHoldSupplyPct, devSelfBuySupplyPct,
drawdownFromHighest, earlyReturn, entryActTotalBnb30s, entryBundleBuyClusters,
entryBundlePairGapSec, entryWeakZhuangShape, fallLegSec, famousBuySharePct,
famousCopyWalletCircPct, famousEarlyBuySharePct, famousFollowSlotMaxWallets,
famousHoldSharePct, famousLifetimeBuyBnb, famousLifetimeBuyN, famousParticipantWallets,
firstBlockBuyAmountSharePct, firstBlockBuyShare, firstBlockBuySupplyPct,
firstBlockRiseFromLaunchPct, firstPrice, firstPriceBnb, freshWalletHoldPct,
gmgnRouterBuySharePct, highestPrice, holders, holdersExDust, lastExitKind,
lastExitWeakZhuang, launchBundleClusterSharePct, launchBundleClusterSize,
launchBuyBundleDominancePct, launchBuyBundleWaves, launchConstVsPct,
launchFirstBlockWallets, launchFirstWaveWallets, launchMinVsFloorPct,
launchSellBundleClusterSize, lifetimeBuyVolumeBnb, lifetimeTradeVolumeBnb, marketCap,
max10sDropPct, max5sRisePct, maxBlockBuyBnb, maxBlockBuyCircPct, maxBlockBuyWallets,
maxBlockDropPct, maxTickGapSec, mcapFromPeakPct, minCurVs180sPct, minCurVs300sPct,
minMaxBlockSpan, minMcap180s, minMcap300s, notoriousWalletCircPct, notoriousWalletSupplyPct,
platform, postSweepMedBlockBuyBnb, priceMa60SlopePct, priceVsMean180Pct, quietExitBigBuyers,
quietExitEndWithSell, quietExitLatchHoldPct, quietExitOthersBuyBnb, quietExitTailBuyBnbEx,
quietExitVsLaunchPct, quietSpanMs, quietSurgeBuyBnb, quietSurgeSec, quietSurgeSellBnb,
rebought, relTrades180s, relTrades60s, riseConcentrationPct, riseLegAmplPct,
riseLegSec, riseSpeed, secSinceLastExit, sellCount, sinceFirstTradeSec,
sinceLastFamousBigBuySec, sinceLaunchTrades, smartLifetimeBuyN, surgeStartSec,
tokenAgeSec, top1HolderSupplyPct, top2BlockBuyBnb, top2HolderCircPct, tradeCount,
tradedBlkChg10Pct, tradedBlkChg20Pct, tradedBlkChg5Pct, tradedBlkConcPct,
tradedBlkCount, tradesPerSecSinceLaunch, tradesRouterPct, tvl, txVolumeU24h,
uniqueTraderCount,
dipActive, dipTriggerDropPct, dipPreHighMcap, dipReboundPct, shakeoutReclaim,
marketNewbornCount1h, marketRocketRate30m, marketYoungMeanRet30m,
marketDeathRate30m, marketFlowBsRatio10m,
marketBuyBnb10m, marketSellBnb10m, marketTotalBnb10m, marketTradeCount10m,
marketActiveWallets10m, marketActiveBuyers10m, marketActiveSellers10m,
marketAvgTradeBnb10m, marketBnbPerWallet10m,
postPeakLowAgeSec, reboundFromPostPeakLowPct, maxDrawdownFromPeakPct,
upLegNetBnb, waveBuyerStillLongPct, buyTickBnb,
curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump, curBlockBuyBnb,
recentFamousSellBnb,
peakMcapBnb, prevBlockSellSharePct, prevBlockChgPct, sellStreakBlocks,
secSinceOrganicShape
```

切片分布：T4a 28、T4b 36、T4c 25、T4d 23、T4e 32、T4f 7、T4g 25（含 organic）；T4h 0。

### 12.2 `_TRIGGER_CHEAP_KEY_LIST` / `TRIGGER_CHEAP_KEYS`（108，源序；sorted sha `7a1558dacc1645550531d99e8a57cab97bc3de5d7f6665f786c7214211e4a2cd`）

```text
platform, age, tokenAgeSec, sinceFirstTradeSec, earlyReturn, riseSpeed,
currentPrice, currentPriceBnb, firstPrice, firstPriceBnb, highestPrice,
drawdownFromHighest, marketCap, mcapFromPeakPct, athVsLaunchPct, athVsFloorPct,
holders, holdersExDust, tradeCount, buyCount, sellCount, uniqueTraderCount,
buyVolumeBnb, lifetimeBuyVolumeBnb, lifetimeTradeVolumeBnb, sinceLaunchTrades,
tradesPerSecSinceLaunch, buyWallets, freshWalletHoldPct, tradesRouterPct,
gmgnRouterBuySharePct, txVolumeU24h, tvl,
boughtByPointType, lastExitKind, secSinceLastExit, rebought,
lastExitWeakZhuang, entryWeakZhuangShape, entryActTotalBnb30s,
bigBuyersCount, bigBuyersHeldDust,
quietSpanMs, quietSurgeBuyBnb, quietSurgeSellBnb, quietSurgeSec,
quietExitVsLaunchPct, quietExitBigBuyers, quietExitOthersBuyBnb,
quietExitTailBuyBnbEx, quietExitEndWithSell, quietExitLatchHoldPct,
blockGapLe1Pct16, blockGapLe1Pct64, bundleBlockDensityPct,
bundle2WalletBnbSharePct, maxBlockBuyBnb, top2BlockBuyBnb,
maxBlockDropPct, max5sRisePct, max10sDropPct, maxTickGapSec,
entryBundleBuyClusters, entryBundlePairGapSec,
firstBlockBuyShare, firstBlockBuySupplyPct,
firstBlockRiseFromLaunchPct, firstBlockBuyAmountSharePct,
famousLifetimeBuyBnb, famousLifetimeBuyN, famousParticipantWallets,
smartLifetimeBuyN, famousFollowSlotMaxWallets, famousEarlyBuySharePct,
famousBuySharePct, sinceLastFamousBigBuySec, devSelfBuySupplyPct,
launchMinVsFloorPct, launchConstVsPct, currentVsFloorPct, currentVsLaunchPct,
tradedBlkCount, tradedBlkChg5Pct, tradedBlkChg10Pct, tradedBlkChg20Pct,
minMaxBlockSpan,
dipActive, dipTriggerDropPct, dipPreHighMcap, dipReboundPct, shakeoutReclaim,
postPeakLowAgeSec, reboundFromPostPeakLowPct, maxDrawdownFromPeakPct,
upLegNetBnb, waveBuyerStillLongPct, buyTickBnb,
curBlockChgPct, curBlockTotalBnb, curBlockSellSharePct, curBlockSellBundleDump, curBlockBuyBnb,
recentFamousSellBnb,
peakMcapBnb, prevBlockSellSharePct, prevBlockChgPct, sellStreakBlocks,
secSinceOrganicShape
```

切片分布：T4a 28、T4b 17、T4c 12、T4d 12、T4e 21、T4f 7、T4g 11。无 `actTotalBnb`、无常量 `tradedBlkWin30s/60s`、无 `buyCount60s/tinyBuySharePct60s`（注意与 fast list 的差）。

### 12.3 `_ORGANIC_SHAPE_DEPENDENCY_KEYS`（12，源序；sorted sha `2cd95ac873601d6e88d30b433f32833fb1e12f4ef0b564991f7dddac398cd8ab`）

```text
tokenAgeSec, actTotalBnb, tradesPerSecSinceLaunch, blockGapLe1Pct16,
bundle2WalletBnbSharePct, firstBlockBuySupplyPct, launchBundleClusterSharePct,
currentVsLaunchPct, tradedBlkCount, minMaxBlockSpan, gmgnRouterBuySharePct, riseSpeed
```

与 cheap 交集 10；cheap 外仅 `actTotalBnb`、`launchBundleClusterSharePct`（故 cheap∪deps=110）。14 子句逐字见 §9.1 `is_organic_shape_matched`；实测边界：命中帧 `secSinceOrganicShape` 输出 `0.0`（先更新 latch 再读，`Math.round(((now-lastMs)/1000)*100)/100`）；now=T0+29.99s → `29.99`；T0+30.01s → `30.01`；非有限 now → `null` 不推进；now<lastEval 不推进不倒退；相同 now 允许重复评估；未命中帧也推进 `lastEval` 但不改 `lastMs`（单测 C/D/E/H/I）。

---

## 13. 附录 B：关联文件（绝对路径）

- `/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- `/Users/nobody1/Desktop/Codes/richer-js/src/strategies/ConditionEvaluator.js`
- `/Users/nobody1/Desktop/Codes/richer-js/src/strategies/StrategyEngine.js`
- `/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/implementations/BacktestEngine.js`
- `/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/implementations/FourMemeWssTradingEngine.js`
- `/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/implementations/FlapWssTradingEngine.js`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/pointtype-arm-matrix.json`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4b-spec.md`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4c-spec.md`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4f-spec.md`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4g-spec.md`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-strategy/condition-evaluator.md`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md`
- `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- `/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/fa-t4a-fixture-harness.cjs`
- `/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/record-fa-t4a-fixtures.cjs`
- `/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/compare.cjs`
- `/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{lib.rs,factor_map.rs,prefilter.rs,lifecycle.rs,types.rs,state.rs,encode.rs}`
- `/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/tests/{t4a_units.rs,t4a_fixtures_parity.rs}`
- `/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-strategy/src/{lib.rs,condition_evaluator.rs,strategy/engine.rs}`
- JS 测试锚：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_backtest_trigger_factor_subset.cjs`、`_test_fa_factor_map_hot_path.cjs`、`_test_fa_backtest_speedups.cjs`、`_test_fa_prefilter.cjs`、`_test_live_prefilter_parity.cjs`、`_test_backtest_tick_build_skip.cjs`、`_test_backtest_dust_tick_gate.cjs`、`_test_organic_shape_memory.cjs`、`_test_early_pullback_hold_refined_factors.cjs`、`_test_sellpoint_cur_block_factors.cjs`、`_test_round0f_cur_block_buy.cjs`、`_test_peak_mcap_factor.cjs`、`_test_mm_early_organic_absorption.cjs`、`_test_t429_momentum_types.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_fa_deferred_wallet_feeding.cjs`、`_test_stall_sell_leg.cjs`、`_test_dust_padded_crowd_arm.cjs`

---

## 14. 跨切片所有权与 OPEN-QUESTIONS（交 Lead/用户裁定，不自行改语义）

| 编号 | 问题 | 实测/现状 | 建议裁定（默认严格复刻 JS，不改策略语义） |
|---|---|---|---|
| Q1 | T4a–T4h 与 T4i 的 `neededKeys` 键集/占位契约对签 | T4b spec §4.5 原写“完整字面量 490 键”；实测完整 neededKeys 返回 base 445 + 按请求条件组，未请求组占位/缺席（45 条件键）；T4a spec 的 61 键与 `UnsupportedNeededKeys` 与 T4i 冲突 | Lead Q1 已签：以本 spec §2/§4 为准；**T4b spec §4.5 L428 已按 r4 勘误为 base 445 + 条件组**；T4a spec/harness/单元测试按 §10.1 更新；T4c/T4e/T4g 条件组与 T4h 投影占位逐键对拍 |
| Q2 | T4i 持仓路径/preFilter 豁免 fixture 依赖 T4f 的 `_positions` 类型 | T4f spec 已落盘（`_positions` 强类型 `PositionState` + `setBuyState`/`clearBuyState`）；JS 用 `setBuyState`/`clearBuyState`；T4i 需要 held 票测 `buildTriggerFactorMap` 走完整路径（445 键）与 preFilter 豁免 | **Lead 裁定：T4i 持仓 fixture 引用 T4f 的 `PositionState` 强类型（部分键 patch 编码），fixture 用 T4f 规则种 positions；不再等独立类型。**（§9.2/§10.2） |
| Q3 | 子集函数内不可达漂移键 | 死发射（仅内部直调可达）：`minVsFirstPricePct`、`maxTickGapAfter20TradesSec`、`HOLDER_HISTORY_FACTOR_KEYS` 7 键；仅 `needAny` 出现无发射（内部直调 `{}`）：`famousCopyWalletSupplyPct`、`top2HolderSupplyPct`、`top3HolderShare`、`top5HolderShare`、`sniperHolderShare`、`gmgnUserPct`；plan 只记前 2 个 | 不修 JS 语义；不加入 fast list；Rust 保持公共 API 不可达（非 fast → 完整路径）；如在 `subset` 核中顺手实现死分支，须保证公共路径不可达且不误加入常量；登记 divergence |
| Q4 | `tickBuildSkip` 注释 vs 代码默认 | 代码 `_tickBuildSkip = backtestConfig.tickBuildSkip !== false`（默认开）；部分注释/测试标签写“默认 false” | 行为以代码为准（默认开）；T4i fixture/单测按默认开；JS 注释清理不在本迁移范围（如做需另立任务） |
| Q5 | Rust 热路径性能门槛 | JS A2 比值 <4（本机实测 1.14–1.20）；子集/cheap 相对耗时见 §8.2；M1 Rust benchmark 尚未定绝对阈值 | **Lead 裁定**：定义可测性能目标——主目标键集 full（490）/ fast（176）/ cheap（108）同状态/同请求键集 Rust vs JS **≥2×**，须附 benchmark 脚本与数据；极小键集（8 键）固定开销主导，作参考项并报告相对 JS full 与相对 Rust full 比值，不单独判 blocking（2026-12-24 口径确认，见 §8.2 item 6；若未来要求极小键集也 ≥2× 另立优化任务） |
| Q6 | 消费侧触发键/preFilter 区间辅助函数 crate 归属 | `richer-strategy` 已有 `collect_factor_keys`、`extract_buy_range_from_condition`、`evaluate_tri`、`may_trigger`，但无 `TRIGGER_CHEAP_KEYS`；BacktestEngine 接线在 `richer-backtest`/`richer-engine` | **Lead 裁定：键常量（fast/cheap/organic）留 `richer-fa`；消费侧 `collectFactorKeys`/`evaluateTri`/`mayTrigger` 留 `richer-strategy`（已迁移）；禁止 `richer-fa` 依赖 `richer-strategy` 循环。**引擎层以参数传入 `richer_fa::TRIGGER_CHEAP_KEYS`（§9.3） |
| Q7 | `getFactorKeys` 探针副作用是否简化 | T4a Q2/Q17 已裁严格复刻（preFilter 出窗 23/1）；feed on memo 写由 T4g 落 | 保持严格复刻；Rust `get_factor_keys(now_ms)` 同 now 建探针与构建；不实现纯静态表。若未来 Lead 允许纯键表须登记 divergence 并改 T4a/T4i 两侧 |
| Q8 | 常量导出面 | JS `_SUBSET_FAST_KEY_LIST` 私有（仅静态导出 TRIGGER_CHEAP_KEYS、ORGANIC_SHAPE_DEPENDENCY_KEYS、isOrganicShapeMatched） | Rust 推荐公开 `SUBSET_FAST_KEYS`/`TRIGGER_CHEAP_KEYS`/`ORGANIC_SHAPE_DEPENDENCY_KEYS`（只增可测性，不改行为）；若要求与 JS 导出面严格一致则 `SUBSET_FAST_KEYS` 可 `pub(crate)` + 测试可读；由 Lead 定 |
| Q9 | organic 谓词/依赖清单/latch 的跨切片归属 | T4g spec 已落盘并声明 `_ORGANIC_SHAPE_DEPENDENCY_KEYS`、`isOrganicShapeMatched`、`_noteOrganicShapeState`/状态字段归 T4g；T4i spec 的 union 扩展须消费同一常量/谓词；T4e/T4c/T4b 提供 deps 键公式 | 按 T4g spec 落定：T4g 为常量/谓词/latch 唯一实现；T4i 只引用并实现两路径有效键集 union 与调度；两 spec 对拍同一组 fixture（§10.3 `fa-t4i-organic-001` 与 T4g organic fixture）；禁止双份常量或双份谓词 |
| Q10 | JS 输入边界 quirk 是否在 Rust 复刻 | `neededKeys` 字符串按字符集合、数字不可迭代 TypeError（有 state）、非字符串键 ⊆ Set、`famousCopyWalletSupplyPct` 死条件、anchor raw key 大小写、NaN/字符串 preFilter 界等 | 默认语义路径严格复刻；Rust typed API 不模拟 V8 TypeError/fixture 标 `jsOnly`；常量/NaN/Infinity/字符串数值 coercion 必须保留（`AgeRange` 解析已用 ToNumber）；新增 `jsOnly` 清单在 fixture 注明 |
| Q11 | 文档陈旧项清理 | D1/D2/D4/D6 等（§0.4） | 不在本迁移改业务代码；由 Lead 决定是否另开文档/注释清理；T4i 验收以实测与 spec 为准 |
| Q12 | 触发键 derived helper 的 fixture 归属 | T4i fixture 想用 `deriveTriggerKeys` 锁主包 85/53；属于设计工具，不是 JS FA API | 允许在 harness 新增镜像 op（期望由 JS 运行真实 pack 得出）；若 Rust 侧只验 FA 层，可把该 op 结果作为 M2 引擎层验收，但 fixture 仍保留供闭检 |

---

## 15. 完成报告要求（T4i spec 交付）

- 本 spec 文件路径：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4i-spec.md`（仅此文件新增/修改；不 commit；不改 JS/Rust 代码）。
- 键集核对：JS `getFactorKeys` 490 键与矩阵/9 切片并集 sha `07d95b…` 三方一致；三清单 176/108/12 sha 与包含关系；主包条件 85 键、cheap 53 键、全部条件引用 149 键 0 缺失。
- 实测行为：见 §0.2/§0.3；已捕获 T4a/T4b/T4c/plan 的 7 处文档偏差（§0.4）与 12 条 OPEN-QUESTION（§14）。
- 风险：T4f `PositionState` 种子（Q2 已裁：引用 T4f 强类型/按其规则种 positions）、T4g/T4i organic 归属对签（Q9 已核）、T4a harness/单测更新（Q1 已裁，T4b L428 已勘误）、性能目标（Q5 已裁：≥2× + 附 benchmark 脚本与数据）、Q6 已裁（常量留 richer-fa，消费侧留 richer-strategy，禁止反向依赖）、工作区并行会话文件改动可能影响合并（本 spec 只新增本文件）。
