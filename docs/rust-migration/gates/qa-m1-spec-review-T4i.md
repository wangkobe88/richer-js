# QA 预审报告：M1-T4i（richer-fa 横切：子集快路径 / 触发预筛 / 热路径 / 键集完整性）

> **r2 复验最终结论（2026-12-24 追加）：PASS — B1–B4 与非阻断勘误已闭合，Lead Q2/Q5/Q6 裁定已写入 spec 并核对一致；剩余阻断 0 项。详见文末 §6。**

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；`git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js` 为空
- 审阅开始 HEAD：`aa1b0b20`（审阅期间并行会话在工作树留下未提交的 `rust/crates/richer-fa/**` 改动及未跟踪 `scripts/rust-parity/fa-t4b-fixture-harness.cjs` / `record-fa-t4b-fixtures.cjs`；本报告涉及 Rust 现状的陈述均以 HEAD 为准，开工前须按红线 15 固定目标提交）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4i-spec.md`（1004 行）
- 上游参照：`factor-aggregator-plan.md`（§5.2 / §6 / §8 / §11）、`M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4g-spec.md`、`pointtype-arm-matrix.json`、`scripts/rust-parity/fa-t4a-fixture-harness.cjs`、`rust/crates/richer-fa/**`、`rust/crates/richer-strategy/**`
- 方法：逐节对照 JS 源码与 Rust 现状，独立运行零 DB/零网络 Node 探针（键集/sha、子集与完整 Object.is、neededKeys 占位与状态副作用、preFilter、emitFactors、消费侧契约）并重跑全部 T4i 相关 JS 单测；只创建本报告，不改 spec/代码、不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4i-spec.md` | **NEEDS-FIX** | 490 键/三清单 sha 与逐序、9 切片并集、条件引用闭包、子集 176 键逐键 Object.is、neededKeys 键数矩阵、状态副作用与全部 JS 测试锚经独立实测均属实；Lead 裁定的 Q9/Q3/Q1 已逐条核对通过。但仍有 **3 项 blocking**（无 state 时 `shouldSkipTickBuild ⇔ build=null` 的验收表述与 JS 相反；§0.2/§2.4/§10.3 的 102/343 差值数与样例缺少可复现 tick 序列且换一个同规格 10-tick 状态实测为 113/332；§2.4 把 `firstBigBuy`/`holderHistory` 误列为 base 默认对象，实际为缺席条件键）及 T4b spec 的 Q1 勘误项、若干非阻断事实错误。 |

---

## 0. 独立实测记录（可复现）

### 0.1 键集、sha、切片与常量性（零 DB / 零网络）

| 探针 | 实测结果 |
|---|---|
| `new FA({}).getFactorKeys()` | 490 键，去重 490，排序 sha256 = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`（与 spec §0.1/§7.3 一致） |
| `pointtype-arm-matrix.json.factorKeys.keys` | 490 键，与 JS 集合逐键相等，sha 同上 |
| plan §5.2 9 切片（T4a–T4h）解析并集 | 38+82+80+75+81+36+31+67+0=**490**，两两交 0，排序 sha 同上 |
| `_SUBSET_FAST_KEY_LIST` | **176** 键，0 重复，全 ∈ 490；排序 sha `f3d25d08708d3286f99d015948e776273ee7f8cb288cfc736906322caac1a27b`；源序（`join("\n")`）sha `c4d4ecd48c691b171e8cdb91f1d1302172301112fd968029ddbb5d722299fa1e`；与 spec §12.1 逐键逐序一致 |
| `_TRIGGER_CHEAP_KEY_LIST` | **108** 键，0 重复，全 ⊆ fast；排序 sha `7a1558dacc1645550531d99e8a57cab97bc3de5d7f6665f786c7214211e4a2cd`；与 §12.2 逐键逐序一致 |
| `_ORGANIC_SHAPE_DEPENDENCY_KEYS` | **12** 键，全 ⊆ fast；排序 sha `2cd95ac873601d6e88d30b433f32833fb1e12f4ef0b564991f7dddac398cd8ab`；与 §12.3 逐键逐序一致 |
| 集合关系 | cheap∩organic=10（110 并集）；fast∪cheap∪organic=176；cheap 外新增仅 `actTotalBnb`/`launchBundleClusterSharePct` |
| 静态导出 | `FA.TRIGGER_CHEAP_KEYS`（108，frozen）与 `FA.ORGANIC_SHAPE_DEPENDENCY_KEYS`（12）逐键相等；`FA.isOrganicShapeMatched` 存在 |
| `_buildFactorMap` 字面量（L10616–11651） | 自写 JS 词法扫描（含 shorthand/注释/字符串）实测 **370** 唯一键、0 重复 |
| literal 后尾部赋值（L11652–12106） | `factors.X=` 104 个赋值点 / 102 唯一键；与 literal 仅 `fdv` 重叠；26 属条件组 → 无条件追加 **75**；370+75=**445** base |
| 空态完整构建 | 467 键；缺失 490 中 23 个（trend 11 + holderTrend 12；`trendDataPoints`/`holderTrendDataPoints`/`holderTrendDataPointsExSniper` 等在场） |
| 10-tick（priceSeries 2 / holderSeries 8）完整构建 | 486 键；缺 `trendPriceUp`/`trendMedianUp`/`trendSlope`/`trendStrengthScore` |
| 260-tick 丰富状态（seed 20261215）完整构建 | 490 键 |
| `buildTriggerFactorMap(token, now, ['notAKey'])`（未持仓/持仓） | 均 **445** 键（base，无 19 个 firstBigBuy/holderHistory 键、无 trend/holderTrend 条件键、无 organic 键） |
| `getFactorKeys` 23 显式渐进键 vs 空态缺失 23 键 | 逐键相等 |
| 条件引用闭包（point-type-router `POINT_TYPES` 29/28 非空、premise 7 条、`*_CONDITION` 19 个、sell-point-type-router 6 档、主包 buyLegs 22 条 / sellLegs 40 条） | POINT_TYPES 126 键；全并集 **149** 键，0 不在 490；主包 buy 条件 **85** 键、sell **32** 键；buy∩cheap=**53**；buy 全部 ⊆ fast |
| T4h 切片构成 | 67 键 = 56 cheat + 6 narrative + `issuerAccountState` + `bpHolderConcentration` + `preCheatResult` + `factorPreBuyBlocked/Reason`；`gmgnEntry*` 5 键在 T4d；全部在 base 445 内 |

### 0.2 行为探针（全部实际运行，非纯静态结论）

| 场景（10-tick 状态，createdAtMs=T0、totalSupply=1e9、now=T0+20000） | 实测 |
|---|---|
| `buildTriggerFactorMap` `null` | 486 键，与 `buildFactorMap` 逐键 Object.is 相等 |
| `[]` / `new Set()`（未持仓，在窗） | `{}`（0 键）；出窗时先经 `shouldSkipTickBuild` → `null` + skipped+1 |
| `['age']` 未持仓 / 持仓 | 1 键 `{age}` / **445** 键 |
| `['notAKey']` 未持仓 / 持仓 | 445 / 445 |
| `['age','trendSlope','cheatGrade']` | 452 = 445 + 7 trend 键（`trendSlope` 因 prices=2 仍缺席，7 键为 totalReturn…drawdown） |
| `['trendDataPoints']` / `['holderTrendDataPoints']` | 452 / 459（整组，不按单键过滤） |
| `['tokenAgeSecSinceFirstBigBuy05']` / `['holderRecent4BlockNetChange']` | 446 / 446（仅请求的 1 键） |
| `['secSinceOrganicShape','notAKey']` | 446；12 依赖键值与完整路径逐键 Object.is（0 diff），organic latch 推进、mmShape 不推进 |
| `['secSinceOrganicShape']`（空态） | 13 键；`_organicShapeLastEvalMs=now`、`_organicShapeLastMs=null`、`_mmShapeLastEvalMs=null` |
| 全 490 请求（同状态独立实例 vs 完整） | 486 键，值逐键 Object.is 相等（0 diff）；空态 467 键；rich 状态 490 |
| `['minVsFirstPricePct']` / 字符串 `'abc'` / 数字 `5` | 445 键 / 445 键（`new Set('abc')` 全非 fast）/ 有 state 抛 `TypeError: number 5 is not iterable ...`（无 state 先返回 null） |
| 重复 `['age','age']` | 去重为 `{age}`（1 键） |
| 子集快路径穷举：176 单键 + 全 176 fast + 108 cheap（10-tick、260-tick、roster/behavior 全注入态、organic 命中态） | 键集形状全部精确（单键 1 键，organic 单键含 12 deps；cheap=110），值对完整路径 **0 diff**（Object.is） |
| 不可达 subset 分支直接内部调用 | `minVsFirstPricePct`/`maxTickGapAfter20TradesSec` 发射；`famousCopyWalletSupplyPct`/`top2HolderSupplyPct`/`top3HolderShare`/`top5HolderShare`/`sniperHolderShare`/`gmgnUserPct` 返回 `{}`；`holderRecent4BlockNetChange` 可发射（但均不在 fast 清单，公共 API 不可达） |
| `preFilter` 边界 `[2,10]` age 1.999/2/10/10.001 | `shouldSkip` = true/false/false/true；build null 同形；连续三调用 skipped 1→2→3 |
| `preFilter` NaN 界 / 字符串界 `{'2','10'}` / `{}` / 负 age / 清除 | NaN 永不跳；字符串界与数值同；`[{}]`→`[-Infinity,Infinity]`；`min=0` 拦负 age；`setPreFilter(null)` 清 `_preFilter=null` 但 skipped 保留 |
| 持仓出窗 | `shouldSkipTickBuild=false`；`buildFactorMap` 486 键不跳；`buildTriggerFactorMap(['age'])` 445 键 |
| `getFactorKeys`（空实例） | 490 键；stats 不变、tracked 空、探针不在 `_states`、skipped=0 |
| `getFactorKeys`（preFilter `[5,10]` / `[-1,10]`） | 23 键 + skipped=1 / 490 键 + skipped=0 |
| `processTick` emit false / emit true defer / `applyWalletTick` emit false / emit true | 返回形状、events 0/1/0/1、`factorsEmitted`、`ticksProcessed`、`walletDeferredApplied`、`preFilterSkipped` 全部与 spec §0.2/§6.4 一致；event `tick` 字段（`price_usd\|\|null`、`tx_hash\|\|null`、`log_index`、`timestamp`、`block_number`）一致 |
| 状态副作用 | 完整无 opts：mmShape `lastEval`/brokenSince 推进 + organic 推进；完整 with neededKeys：均不推进（mmShape 两键只读输出）；全 490：organic 推进、mmShape 不推进；peakProfitPct 在 neededKeys 路径照常推进；anchor（小写 token）full/needed/subset 均单调更新 min，大写 token raw lookup miss 且 `priceBackToAlmostLaunch=null` |
| 消费侧 | `collectFactorKeys` A1/A2、`evaluateTri` A3 真值表（含已知但缺键：比较 false / IS NULL true）、`mayTrigger` D、`BacktestEngine` 85/53 推导与 L741–764/L853–866/L968/L2916–2968/L3033–3044、`FourMemeWss` `_mergedWsConfig().faPreFilter !== false`、Flap 继承且 live 不调 `shouldSkipTickBuild`，均与 spec §5/§6 一致 |

### 0.3 JS 单测重跑（零 DB / 零网络；全部 exit 0 除非注明）

| 测试 | 结果 |
|---|---|
| `_test_backtest_trigger_factor_subset.cjs` | 18 通过 / 0 失败 |
| `_test_fa_factor_map_hot_path.cjs` | 7 / 0 |
| `_test_fa_backtest_speedups.cjs` | 7 / 0 |
| `_test_fa_prefilter.cjs` | 40 断言全通过 |
| `_test_live_prefilter_parity.cjs` | 24 / 0 |
| `_test_backtest_tick_build_skip.cjs` | 39 / 0 |
| `_test_backtest_dust_tick_gate.cjs` | 36 / 0 |
| `_test_organic_shape_memory.cjs` | 24 / 0 |
| `_test_early_pullback_hold_refined_factors.cjs` | 16 / 0 |
| `_test_sellpoint_cur_block_factors.cjs` | 23 / 0 |
| `_test_round0f_cur_block_buy.cjs` | 6 / 0 |
| `_test_peak_mcap_factor.cjs` | 6 / 0 |
| `_test_mm_early_organic_absorption.cjs` | 18 / 0 |
| `_test_t429_momentum_types.cjs` | 19 / 0 |
| `_test_fourmeme_fa_factors.cjs` | 42 / 0（确认依赖 `.git` + `git show 7cbbdee`，临时写删 `src/services/tpa-factor-keys.js`） |
| `_test_fa_deferred_wallet_feeding.cjs` | 49 / 0 |
| `_test_stall_sell_leg.cjs` | 134 / 0 |
| `_test_dust_padded_crowd_arm.cjs` | 40 / 0 |
| `_test_corrective_reentry.cjs` | 30 通过 / 4 失败（D2/E2/E3/F1，基线红，与 spec §0.3 一致） |

### 0.4 Lead 先行裁定核对

| 裁定 | 独立核对 | 结论 |
|---|---|---|
| **Q9** organic 常量/谓词/latch 归 T4g，T4i 只引用同一 helper 做 union 调度，禁止双份实现 | T4g spec §1.2/§3.5/§4.3/§9 明确 organic 常量 `_ORGANIC_SHAPE_DEPENDENCY_KEYS`、`_isOrganicShapeMatched`、`_noteOrganicShapeState` 与 `organic.rs` 归 T4g；T4i §1.2/§9.2/§14 Q9 声明引用同一常量/谓词 | **通过**；仅 §9.1 代码块把 `ORGANIC_SHAPE_DEPENDENCY_KEYS` 写入 `keys.rs` 常量清单，建议明确为 `pub use` T4g 模块的 re-export（见 §3.8） |
| **Q3** 3 个不可达漂移键保持 JS 语义、不进 fast list | JS 源码与内部直调实测确认：`minVsFirstPricePct`/`maxTickGapAfter20TradesSec` 有死发射、`famousCopyWalletSupplyPct` 只 `need()` 无发射；公共 API 因非 fast 均回落完整 445 键；fast list 均不含它们 | **通过**（但发现另有同类的不可达引用，见 §3.7） |
| **Q1** T4b spec 若与 JS 实测 base 445 不符，以 JS 实测为准，列为 T4b errata | JS 实测完整 neededKeys 路径返回 **base 445**（370 literal + 75 无条件追加），45 条件组仅在请求且达门槛时发射；无 opts 全量空态 467 / 10-tick 486 / rich 490，亦非恒定 490；T4b spec L428 写“键集仍为完整字面量 490 键”与实测不符 | **确认勘误项**（见 B4），Lead 裁定与实测一致 |

---

## 1. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. §6.2 / §11.6 的 `shouldSkipTickBuild ⇔ buildFactorMap === null` 断言在无 state 时与 JS 相反

- **位置**：spec L563（§6.2 Rust 要求“单测锁定 `should_skip_tick_build(token,now) == (build_factor_map(token,now).is_none())` 在跨窗/持仓/无 state 采样上恒等，且计数同点”）、L836（§11 验收 6 “`should_skip_tick_build ⇔ build_factor_map null`（含持仓/无 state/出窗）”）。
- **JS 实测反例**（零 DB，`new FA({})`）：
  - 无 preFilter：`shouldSkipTickBuild('0xunknown', 1000) === false`，`buildFactorMap('0xunknown', 1000) === null`，`getPreFilterSkipped() === 0`；
  - `setPreFilter([{minAgeMinutes:5,maxAgeMinutes:10}])` 后同样 `false` / `null` / skipped 0。
  - 只有**已存在 state 的 token** 才有 `shouldSkipTickBuild === (buildFactorMap === null)`（且 skip 计数同点累计）；持仓恒 `false` + build 非空。
- **正确期望**：把不变式限定为「token 已在 `_states` 中」：`should_skip_tick_build == build_factor_map.is_none()`（在窗/出窗/持仓采样）；未知 token 单独断言 `should_skip=false`、`build=None`、`build_trigger=None`（先于 neededKeys 解析，数字也不抛）、不计数。T4a `_test_backtest_tick_build_skip` A9 的 9 个采样点全部是已注册 token，故它并未反证“无 state 恒等”。须改 L563 与 L836 的验收文字及对应 Rust 单测范围。

### B2. §0.2 / §2.4 / §10.3 的“102 处差值 / 343/445 相等 / 特定 full 样例值”缺少 10-tick 序列，无法复现；换一个同规格 10-tick 状态实测不成立

- **位置**：L68（场景只给了 `createdAtMs=T0、totalSupply=1e9、now=T0+20000`，未给 T0 与 10 条 tick 内容）、L88（“**102 个键值不同**”及 `actTotalBnb:0.1→0`、`crowdWallets30s:5→null`、`tradesNetBuyRatioShortWin:0→null`、`currentVsLaunchPct:9→9`、`marketCap:10.9→10.9` 等样例）、L262（“实测 343/445 键在此探针下相等”）、L817（`fa-t4i-neededkeys-001` 断言“含占位默认与 102 处差值；343/445 无条件相等键值”）。
- **JS 实测反例**（独立构造同规格 10-tick 状态：T0=1758500000000，10 条 tick 位于 T0+1s…10s，价格 5e-9×(1+0.01i)、bnb 0.1+0.01i、买卖买…交替、单钱包、块 100..109；now=T0+20000）：
  - 完整 486 键，base（`['notAKey']`）445 键，**值差 113 个键 / 相等 332 个键**（非 102/343）；
  - full 样例实测为 `actTotalBnb=0.19`（base 0）、`chg5Pct=4.81`、`crowdWallets30s=7`（base null）、`tradesNetBuyRatioShortWin=55`（base null）、`currentVsLaunchPct=21.21`、`marketCap=5.450000000000001`；
  - 空态更极端：完整 467 vs base 445 仅 **2** 个键值不同（`launchPullbackN`、`launchMaxPullbackPct`）。
  - 可见差值集合与个数是**状态相关**的（哪些键恰好等于占位默认值），不是固定常量。
- **正确期望**：要么在 spec 给出完整 10 条 tick（含 T0、trade_type、bnb、price、block、钱包、tx/log）使 §0.2 数字可复现；要么删除固定 102/343 与样例 full 值，明确“差值个数随状态变化（同一规格另一序列实测 113/332）”，fixture 期望一律以真实 JS oracle 逐键录制（`keySetSorted` + base 值 + full-vs-base 差值清单），不得手写 102/343。T4b QA 已因同类不可复现数值例判 NEEDS-FIX，此处同样处理。

### B3. §2.4 把 `firstBigBuy 12` 与 `holderHistory 7` 误列为 base 445 的默认对象占位键（实际在 base 中缺席）

- **位置**：L275（“bigHolder 3 / counterparty 2 / sweep 2 / groupedAvg 2 / launchBundle 15 / famousGroup 16 / dip 5 / curBlock 5 / prevBlockExtra 4 / **holderHistory 7 / firstBigBuy 12** | 组级 `_needAny` 假取各自默认对象…”）与 §0.1 L36–38 / §2.3 L247–248 自相矛盾。
- **JS 实测反例**（10-tick 状态，`buildTriggerFactorMap(token,now,['notAKey'])`，445 键）：
  - `tokenAgeSecSinceFirstBigBuy05` 等 12 个 firstBigBuy 键全部 `!(k in base)`；
  - `holderRecent4BlockNetChange` 等 7 个 holderHistory 键全部不在 base；
  - 仅当 `_needAny` 为真才由 helper 计算并按 `if (_need(k))` 发射（请求 1 键 → 446 键）；
  - 空态完整构建 467 键之所以含这 19 键，是因为完整路径 `_needAny` 恒真，不是 base 445。
- **正确期望**：把 `firstBigBuy 12`/`holderHistory 7` 从“base 默认对象”行移出，明确 `_needAny` 假时**键缺席**（不是默认值/不是 null），组内逐键 `_need`；base 445 不含这 19 键（也不含 trend 11 / holderTrend 14 / organic 1）。若 rust-dev 按现表给 base 补 19 个默认键，键集将是 464 而非 445。
- **同表须一并修正的占位细节**：
  - L270 `netBuyWin 3 键` 默认值写 `0,null,null`，按 T4b §4.5 的键序实际是 `tradesNetBuyRatioShortWin=null, tradesNetBuyShortWinBnb=0, tradesNetBuyRatioLongWin=null`（实测 base 一致）；请写成带键名的映射，避免按序误解。
  - L246 holderTrend 行：`len<5` 时显式 `null` 的只有 `holderTrendRecent4RiseCount`；`holderTrendGrowthRatio/RiseRatio/CV` 在 `len>=2` 正常计算（源码 L11703–11735）。
  - L274 bundleCluster：base 445 始终含全部 12 个键；`_BUNDLE_CLUSTER_ZERO` 是 helper 结果对象，未请求簇键时字面量仍输出 12 个 0；仅请求 `maxBlockBuyCircPct` 时其余 11 个仍以 0 在场（实测 445 键、`maxBlockBuyCircPct=18.3`、其余 0）。

### B4.（跨 spec 勘误，Lead Q1 已签）T4b spec §4.5 的“neededKeys 返回完整 490 键”须改为 base 445 + 请求条件组

- **位置**：`M1-T4b-spec.md` **L428**（T4i spec D1 L134 误引为 `§4.5 L403`）；T4i spec §2.4/§4 实测正确。
- **JS 实测**：
  - 10-tick 未持仓/持仓 `buildTriggerFactorMap(token,now,['notAKey'])` → **445** 键；
  - 空态 `buildFactorMap` 无 opts → 467 键；带 `['notAKey']` → 445；10-tick 无 opts → 486；rich 260-tick → 490。
  - 条件组 45 键（trend 11 + holderTrend 14 + firstBigBuy 12 + holderHistory 7 + organic 1）仅在对应组被请求且达门槛/逐键 `_need` 时发射；未请求条件组缺席，base 未请求的昂贵组取各切片占位。
- **正确期望**：T4b spec L428 改为“完整路径带 neededKeys 恒在 base 445 键（370 literal + 75 无条件追加）；条件组 45 键按请求/门槛发射；无 opts 全量随数据状态 467–490”。T4i D1 行号同步改 L428。Lead 裁定 Q1 已签“以 JS 实测为准”，故作为 T4b spec 的正式勘误项登记。

---

## 2. 非阻断勘误与细节建议（须修订，但不必重开全量语义评审）

1. **§7.2 L638 `sell-point-type-router` 引用键数错误**：写“实测引用 2 键 `marketCap`, `tokenAgeAtMcap40Sec`”；实测 `SELL_POINT_TYPES[].condition()`（6 档非 normal）引用 **4 键**：`marketCap, tokenAgeAtMcap40Sec, boughtByPointType, profitPercent`（`market_maker_loss` 与 `mega_cap` 两档含后二者）。4 键均 ⊆ 490，总并集仍为 149，不影响结论；请改数字/键名。
2. **§6.3 L578 “主包 15s” 陈旧**：实测 `ConditionEvaluator.extractBuyRangeFromCondition` 遍 `PACK_DEFINITION.buyLegs`：first 腿最小下界 = **0.05 分钟 = 3s**（P41 organic 等 `tokenAgeSec >= 3`），repeat 腿为 0.25 分钟（15s）与 0.75 分钟（45s）。红线“repeat 下界 ≥ 首回合最小下界”仍成立（0.25 ≥ 0.05），但括号内应改“主包 3s（0.05 分钟）”。
3. **§10.1 L789 / §11.9 L839 “T4a 27 fixtures” 陈旧**：实际 `rust/fixtures/fa/t4a/` 有 **32** 个 fixture 文件（与 T4a QA commit `7548a55e` “32 fixtures/23 units” 一致）；验收门槛应写 32。另工作树现有并行会话未跟踪的 `fa-t4b-fixture-harness.cjs`/`record-fa-t4b-fixtures.cjs`（向后兼容 T4a harness 的 slice 参数化），T4i 开工时应与其合流/复用，避免再复制第三套 harness。
4. **§0.3 L110 B3 描述不准确**：实际 B3（test L186–197）先用 `allKeys=getFactorKeys()` 调 `buildTriggerFactorMap`，再分别遍历 `Object.keys(full)` 与 `Object.keys(sub)` 做 `Object.is` 全键比较，并非“只比共有键”；它缺的是显式 `keySetSorted` 顺序数组与值是 `undefined`/缺席的区分。T4i 补 `keySetSorted` 仍正确，但说明应改写为“B3 对全 490 输入比较两对象的键值，未显式输出 keySetSorted/未覆盖 undefined-缺席语义”。
5. **§0.1 L35 “源文件共 102 个唯一 `factors.X=` 赋值键” 范围表述错误**：实测 `_buildFactorMap` 字面量之后尾部（L11652–12106）为 102 唯一/104 赋值点；整个 `FourMemeFactorAggregator.js` 共 247 唯一/256 赋值点。建议改“字面量后尾部”。
6. **行号/交叉引用**：§0.4 D1 L134 `T4b spec §4.5 L403` → 实为 **L428**；D5 L138 “见 §9.3/§10.1” → §9.3 无 T4a 更新内容，应为 §10.1；§10.1 L788 “`-prefilter` 期望 23+skipped1” → 实际现有 fixture 两次调用：`keysOut1=23/sk=1`、`keysOut2=23/sk=2`、`keysIn=61(投影)/sk=0`，建议表述为“23/1 与 23/2 保持”。
7. **§0.4 D3 L136 / §3.3 L370 / §14 Q3 L985：不可达 subset 分支比 3 个键更多**：
   - 死发射（仅直调内部可达，公共 API 不可达）：`minVsFirstPricePct`、`maxTickGapAfter20TradesSec`，以及 **`HOLDER_HISTORY_FACTOR_KEYS` 7 键**（subset L9672–9675 块存在但 7 键均不在 fast list）；
   - 仅在 `needAny` 条件出现、无发射：`famousCopyWalletSupplyPct` 以及 `top2HolderSupplyPct`、`top3HolderShare`、`top5HolderShare`、`sniperHolderShare`、`gmgnUserPct`（内部直调均返回 `{}`）。
   - 均不在 `_SUBSET_FAST_KEY_LIST`，公共 `buildTriggerFactorMap` 永远回落完整路径（非 fast），保持 JS 语义、不要加入 fast 清单即可。§3.3 L370 把“持有者历史 7”列为 subset 覆盖，应注明“内部直调可达、公共快路径不可达”。
8. **§9.1 L715 / §9.2 L753 / Q9：organic 常量须明确为 re-export**：T4g spec 已把 `ORGANIC_SHAPE_DEPENDENCY_KEYS`/`is_organic_shape_matched` 定义在 T4g `organic.rs`（T4g spec L1311/L1328）。T4i §9.1 把 `ORGANIC_SHAPE_DEPENDENCY_KEYS` 列在 `keys.rs` 常量块，容易被实现成第二份声明；请把该行/注释改为 `pub use crate::organic::ORGANIC_SHAPE_DEPENDENCY_KEYS;`（同一实现），并按 Lead Q9 禁止复制清单/谓词。
9. **§2.4 L262 / §0.2 L88 的 343/102**：同 B2，若保留数字必须附完整 tick 序列；另 L74 行“持仓后 `['age']` 445 键（…仅 age 真实值）”表述易误导（实际大量 literal 便宜键仍真实计算，§2.4 已纠正），建议改为“age 为真实值；其余见 §2.4 占位表”。
10. **§8.2 item 6 / `debug_assert` 无重复键**：完整路径 `fdv` 在字面量插入 0 后由 `factors.fdv = factors.marketCap` 覆盖（JS 键位置保持）。Rust 若以“两次 insert + 无重复 debug_assert”实现会冲突；建议按「单次插入时即写入最终值或显式允许 `fdv` 覆盖」建模，并在测试锁定 `fdv == marketCap` 与键位置。
11. **§6.1 `setPreFilter([null])` 边界未记录**：JS `null.minAgeMinutes` 会抛 TypeError，Rust `parse_age_ranges` 对非对象元素 `get` 返回 None → `[-Infinity, Infinity]`；若纳入边界 fixture 须标 `jsOnly` 或显式定语义（当前 fixture 清单未收录，风险低）。
12. **§8.2 性能实测数字**（完整 191.3ms / 176 fast 141.5ms / 110 cheap 58.0ms 等）为特定机器/状态的观测值，未在本次复测锁定；作为背景可保留，验收阈值仍以 Lead Q5 裁定为准，建议报告中记录环境与 seed。
13. **§10.2/§10.3 与现有 strategy fixture 协调**：`fa-t4i-cheap-001` 写“mayTrigger D 场景（若 harness/策略引擎可复用）”，§10.2 新 op 清单未列 mayTrigger；实际 `rust/fixtures/strategy/engine/eval-sort-cases.json` 已覆盖 `mayTrigger`（54 处），可明确“复用 T1/T2 strategy engine fixture”，避免重复造 op。

---

## 3. Fixture / harness 可实施性评估

**总体**：§10.2 的扩展清单可执行，且与现有 T4a harness（612 行）结构匹配——需要且已经点名的改动包括：投影参数化（`T4A_KEYS` → slice/全键 + `keySetSorted` + `$jsUndefined`）、`buildTriggerFactorMap` 允许 neededKeys 数组/null、`getFactorKeys` 参数化（T4i 490/23，保留 T4a 61 投影）、新 ops（`getTriggerCheapKeys`、`getOrganicDependencyKeys`、`isOrganicShapeMatched`、`collectFactorKeys`、`extractBuyRangeFromCondition`、`evaluateTri`、`deriveTriggerKeys`）、`ALL_STATE_FIELDS` 扩展（已核对清单内字段在 JS state 中均存在：`_organicShapeLastMs/_organicShapeLastEvalMs/_mmShapeBrokenSinceMs/_mmShapeLastEvalMs/_mmShapeStrictBrokenSinceMs/_mmShapeStrictLastEvalMs/_priceSeries/_holderSeries/_holderExSniperStartBlock/_holderHistorySnapshots/_dipState/_shakeoutState/_blockLiqMap/_entrySmallSellBlocks/_walletNetTokens/_buyerVolume/_blockBuyWalletsAll/_blockBuyBnbAll/_maxBuyBlockWallets/_famousSellEvents/_smartSellEvents` 等）。JS codec 已支持 `$jsSet/$jsMap/$jsNumber/$jsUndefined`，时钟/重载机制已有。

须注意：

1. **Q2 未决（持仓种子）**：`fa-t4i-neededkeys-001` 持仓三请求、`fa-t4i-prefilter-001` 持仓豁免、`fa-t4i-organic-001` 等需要 `setBuyState` 种子。审阅开始时 HEAD 的 Rust `_positions: Vec<()>`、`encode.rs` 未含 `_positions`、无 `set_buy_state`；审阅期间工作树并行改动已出现 `PositionSeed`（state.rs/types.rs/encode.rs，未提交）但尚无 `set_buy_state` API。须 Lead 按 Q2 定「T4f 先行落 PositionState/set_buy_state」或「held fixture 延至 T4f 集成验收」并在开工前锁定。
2. **T4a 回归口径**：现有 32 个 T4a fixture（含 `fa-t4a-keys-001` 61 投影、`-keys-prefilter-001` 23/1+23/2）与 `t4a_units.rs` 61 断言、`t4a_fixtures_parity.rs` 61 硬断言必须同步更新/参数化；`fa-t4a-fixture-harness.cjs` 可以保持不动，新建 `fa-t4i-fixture-harness.cjs` 或使用已出现的 T4b slice harness。T4i D5 写“27 fixtures”须改 32。
3. **“与 §0.2 同形”不可操作**：`fa-t4i-neededkeys-001`、`fa-t4i-keys-001` 需固定具体 tick 序列/时钟（B2）；建议把 §0.2 探针脚本的输入序列直接落成 fixture 场景或明示“以 JS 录制 oracle 为准，不硬编码差值数”。
4. **停用依赖泄漏**：未发现 T4i 引入对已停用服务（叙事/Jev/GMGN 服务/OPB/accountHealth/gmgnEntry/gmgnPreBuy/gang）的运行时依赖；T4i 只要求这些键按 T4h 默认值/注入值无条件输出（T4h 负责实现），fixture 侧 `getFactorKeys` 走 feed off/无 override 空态，`fa-t4i-cheap-001` 的 `mayTrigger` 复用 richer-strategy，不触达停用服务。
5. **热路径约束可测性**：§8.2 的结构约束（禁 serde/全表 clone/动态 extend、子集不得调用 full、容量预分配）适合以源码/静态检查测试 + 相对 bench 锁定；Q5 阈值待 Lead 定，绝对耗时数据依赖环境，不纳入硬门禁前须记录同机基线。

---

## 4. 未决风险

1. **Q2（持仓种子）**、**Q5（Rust 热路径性能门槛）**、**Q6（触发键/preFilter helper crate 归属）** 仍未获 Lead 裁定；其中 Q2 直接决定 held fixture 是否能在 T4i 内闭环，Q6 与 §11.5“BacktestEngine 接线单测语义在 Rust 引擎层落位并锁定”存在范围张力（§14 Q6 说 T4i 只锁 FA 侧 API/常量与 deriveTriggerKeys；§11.5 说需在 Rust 引擎层锁定），须在开工前定清。
2. **工作树并发改动**：审阅期间 `rust/crates/richer-fa/**`（state/encode/types/lifecycle 等 13 文件）及未跟踪 T4b harness 被并行会话修改；T4i 开工与验收必须按红线 15 固定提交并在树内打印版本，避免拿混合快照对拍。
3. **跨切片集成顺序**：T4i 的 490 键/neededKeys 占位 fixture 只能在 T4a–T4h 全部落地后成立；当前 Rust 仅落 T4a（61 键），T4b/T4g 等尚未 commit。建议 T4i 在 Rust 侧先落常量/keys/审计与 T4a 可测部分，全量 fixture/490 断言随各切片合流后启用（与 T4c spec §6.12 “200 键集成门禁”同款策略）。
4. **fixture 噪声**：全 490/neededKeys 对拍涉及 `_mmShape*`/organic 状态推进差异，须按 spec §4.4 的提示以独立实例或真实操作顺序录制并双记状态字段；随机 fixture 应记录种子与最小反例。
5. **性能数据与 Q5**：JS 相对耗时/ratio 阈值与 Rust 绝对阈值需同机复测后落定；当前建议值未确认前不应作为 CI 红灯。

---

## 5. 结论与放行条件

**`M1-T4i-spec.md`：NEEDS-FIX。**

核心键集/常量/sha、子集快路径逐键等价、neededKeys 键数矩阵、preFilter/emit/状态副作用与 JSON 侧测试锚均经独立探针与单测验证准确，可作为实现基础；但以下 **4 项 blocking/勘误** 必须在 rust-dev 开工与 fixture 录制**前**修正并由 Lead 确认：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | `should_skip_tick_build ⇔ build_factor_map null` 在无 state 时反向（JS 实测 skip=false / build=null）；须限定为已存在 state 并单列未知 token 断言 | spec L563、L836 |
| B2 | §0.2/§2.4/§10.3 的 102/343 差异数与 full 样例值依赖未给出的 10-tick 序列；同规格另一序列实测 113/332（空态 2/443）；须补序列或删固定数字、改 JS oracle 录制 | spec L68、L88、L262、L817 |
| B3 | §2.4 将 `firstBigBuy 12`/`holderHistory 7` 误列为 base 默认对象；实测在 base 445 中**缺席**（请求组才逐键发射）；同表并修 netBuy 默认键序、holderTrend `len<5` 范围、bundleCluster 在场措辞 | spec L246、L270、L274、L275 |
| B4 | T4b spec L428 “neededKeys 返回 490” 与 JS 实测 base 445 不符（Lead Q1 已签以实测为准）；D1 行号 L403 → L428 | `M1-T4b-spec.md` L428；T4i L134 |

> 其余非阻断勘误（§2）建议随本轮修订一并处理；Q9/Q3/Q1 已核对通过，Q2/Q5/Q6 需 Lead 落定后方可进入实现/fixture 录制。修订后建议做一次针对性复审（重点复核 B1–B4 修订文本、§2.4 占位表与 §10.3 fixture 期望的可复现性即可，无需重审已验证的键集/子集探针结论）。

---

## 6. r2 复验与最终结论（2026-12-24 追加）

### 6.1 复验对象与快照

| 项 | 核对结果 |
|---|---|
| `docs/rust-migration/specs/richer-fa/M1-T4i-spec.md` | commit `0dc4a975`（r2）；sha256 `8bd3a905f25dd077e1a4796cf63a69a29db1f04541d4dc57132d39cfcde981a5` 与 Lead 给定一致 |
| `docs/rust-migration/specs/richer-fa/M1-T4b-spec.md` | r4（同 commit `0dc4a975`）；sha256 `809ea50866c2f021457fc0efb39327797ac21f202d4a019beba73360cac355ef` 与 Lead 给定一致 |
| 变更范围 | `0dc4a975` 只改上述两份 spec（`--name-only` 无其它文件）；`git diff 093732b3..0dc4a975 -- src/services/FourMemeFactorAggregator.js` 为空 |
| 当前 HEAD | `6b7a2d5b`（`0dc4a975` 之后已有 T4b 实现/fixtures 等提交；T4i/T4b spec 未再变动） |
| 键清单复测 | r2 §12.1/§12.2/§12.3 三份清单与 JS 源清单逐键逐序再次比较：176/108/12 全部相等（`true`）；四份 64 位 sha 常量与实测一致 |
| 既有独立探针 | §0 的 JS 探针与 19 个单测结果仍以未变的 JS 基线 `093732b3` 为准，继续有效 |

### 6.2 B1–B4 闭合核对

| 编号 | r2 修订位置与内容 | 独立核对 | 结论 |
|---|---|---|---|
| **B1** | L569（§6.2 “不变式限定 QA B1”：仅**已注册 token** 断言 `should_skip_tick_build == build_factor_map.is_none()`；未知 token 单独断言 skip=false / build=None / trigger=None / 数字不抛 / skipped 不增）；L844（§11.6 同步）；L90（§0.2 新增无 state 行）；L829（`fa-t4i-errors-001` 三断言）；§10.3 `fa-t4i-errors-001` 含 preFilter 开/关 | 复述 JS 实测：无 preFilter/preFilter 下 `shouldSkipTickBuild('0xunknown',1000)=false`、`buildFactorMap=null`、`buildTriggerFactorMap(...,5)=null`、skipped=0；与修正后文字一致；“已注册 token” 不变式与 T4a A9 9 个采样点范围吻合 | **闭合** |
| **B2** | L89（删除固定 102/343 与 full 样例值，改为“随数据结构变化，同规格另一序列实测 113/332，空态 2/443；不得写死”）；L108（新增“B2 可复现口径”：fixture oracle 逐键落盘 `keySetSorted` + base 值 + full 值 + 差值清单，不手写）；L262（“不得写死固定比例”）；L825（`fa-t4i-neededkeys-001` 固定 10-tick 序列/时钟、JS oracle 录制）；L842（验收 4 “不写死差值个数”） | 搜全文已无 `102 处` / `343/445` 固定断言；数值与本次独立探针（113/332、2/443、486/445/467/490）一致；已明确 oracle 驱动而非手写 | **闭合**（实现时须在 fixture 定义中钉死完整序列，见 §6.5 残留注 2） |
| **B3** | L250 holderTrend（`len>=2` 正常算 6 键；仅 `holderTrendRecent4RiseCount` 在 `len<5` 显式 null）；L274 netBuyWin 改为带键名三键默认值；L278 bundleCluster（base 始终含 12 键；仅 maxBlockBuyCircPct 请求时余 11 键 0）；L280 新增独立行：`firstBigBuy 12 / holderHistory 7` 不属 base，**base 445 缺席**，请求组才逐键发射，补默认会得 464；原 L275 行已把这两组移出 | 逐条对照 JS 源码/探针：base 445 实测 19 键全部 `!(k in base)`；空态 full 467 因全量 `_needAny` 才含这 19 键；netBuy 默认 `tradesNetBuyRatioShortWin:null, tradesNetBuyShortWinBnb:0, tradesNetBuyRatioLongWin:null`；bundleCluster 与 holderTrend 行为逐项一致 | **闭合** |
| **B4** | `M1-T4b-spec.md` L428 改为“base 445 键（370 literal + 75 无条件追加）+ 条件组 45 键按请求组/门槛/逐键 `_need` 发射；未请求条件组缺席；无 opts 全量 467–490”；r4 修订注记同步；T4i D1 L138 行号改 `L428`（原误引 L403）并标注 T4b 已按 r4 勘误 | `M1-T4b-spec.md` L428 新文本与 B4 要求的正确期望一致；T4b 82 键 sha 未变；T4i Q1/L138 一致 | **闭合** |

### 6.3 非阻断勘误闭合核对

| 原报告项 | r2 位置/修订 | 结论 |
|---|---|---|
| SPTR 键数 2→4 | L644：改为 4 键 `marketCap, tokenAgeAtMcap40Sec, boughtByPointType, profitPercent` | 闭合 |
| 主包 15s → 3s | L584：改“主包 3s = 0.05 分钟；repeat 腿 15s/45s，旧写主包 15s 陈旧” | 闭合 |
| T4a 27 fixtures → 32；harness 复用 | L797：`32` fixtures、优先复用/合流 `fa-t4b-fixture-harness.cjs`/slice 参数化；L847 §11.9 改 32；`record-fa-t4a-fixtures` 说明同步 | 闭合（T4b harness 已在 `267e54e4` 提交，可复用） |
| B3 测试描述纠正 | L114：改为遍历 `Object.keys(full)` 与 `Object.keys(sub)` 全键 Object.is，并非“只比共有键”，缺 `keySetSorted`/undefined 缺席语义 | 闭合 |
| “源文件 102 赋值键”范围 | L36：改“字面量后尾部（L11652–12106）102 唯一/104 点；整个文件 247 唯一/256 点” | 闭合（独立扫描一致） |
| D1 行号 / D5 交叉引用 / prefilter fixture 值 | L138 L428；L142 “见 §10.1；§10.2”；L793 `keysOut1=23/sk=1`、`keysOut2=23/sk=2`、`keysIn=61(投影)/sk=0` | 闭合 |
| D3 不可达分支补全 | L140/L375/L994：补齐死发射 9 键（含 `HOLDER_HISTORY_FACTOR_KEYS` 7）与 `needAny` 无发射 6 键；§3.2 明确公共 API 不可达；§3.3 标注“内部直调可达、公共快路径不可达” | 闭合（与独立内部直调探针一致） |
| organic 常量 re-export | L722/L731：`pub use crate::organic::ORGANIC_SHAPE_DEPENDENCY_KEYS` / `pub use crate::organic::is_organic_shape_matched`，禁止复制；§9.2 同步 | 闭合（符合 Q9） |
| holderTrend `len<5` 范围 | L250：仅 `holderTrendRecent4RiseCount` len<5 null；其余 6 键 len>=2 正常计算 | 闭合 |
| bundleCluster / netBuy 键名 | L278 / L274 已按实测重写 | 闭合 |
| fdv 重复键断言例外 | L691：显式例外 fdv 覆盖、按键位建模，不触发重复键断言；单测锁 fdv==marketCap | 闭合 |
| `setPreFilter([null])` 边界 | L554：JS TypeError（jsOnly）/ Rust `parse_age_ranges` 得 `[-Inf,Inf]`；公共 fixture 不收录，纳入须标 jsOnly | 闭合 |
| 性能数字背景化 | L680：明确本机背景观测、非验收阈值；benchmark 须记录环境/seed；阈值改 Q5 裁定 | 闭合 |
| mayTrigger fixture 复用 | L809/L826：复用 `rust/fixtures/strategy/engine/eval-sort-cases.json`（54 处 mayTrigger），不新增 op | 闭合 |
| “仅 age 真实值”措辞 | L75：改为“age 为真实值，其余按 §2.4 占位表” | 闭合 |

### 6.4 Lead 裁定 Q2 / Q5 / Q6 核对

| 裁定 | spec 落点 | 独立核对 | 结论 |
|---|---|---|---|
| **Q2**：T4i 持仓 fixture 直接引用 T4f 的 `PositionState` 强类型（部分键 patch 编码），按 T4f 规则种 positions，不再等独立类型 | L191（T4f 行）、L770（§9.2 状态字段）、L812（§10.2 持仓种子）、L992（Q2）、L1011（风险） | T4f spec 已落盘 `PositionState` 强类型、`setBuyState`/`clearBuyState` 与 `_positions` 编码/patch 规则（T4f spec L282/L925/L951/L955）；T4i 各节文字一致；当前 HEAD `encode.rs` 已出现 `_positions` 字段（T4b 落地后状态已前移，见 §6.5） | **一致，已落盘** |
| **Q5**：同状态/同请求键集 Rust 子集/触发路径 vs JS `buildFactorMap` ≥2×；若无法直接对 JS 同函数则 Rust full vs JS full ≥2× 并报告 subset 相对 full 加速；附 benchmark 脚本与数据 | L687–691（§8.2 item 6 主目标/须附脚本数据/次要参考/结构锁）、L847（§11.9）、L995（Q5）、L1011 | 旧“仅建议比值”门槛已替换为 ≥2× 主目标 + benchmark 脚本与数据报告硬要求；次要比值降为参考；验收与 Q5 一致；当前尚无 benchmark 脚本/数据（T4i 实现交付物，见 §6.5） | **一致，已落盘** |
| **Q6**：键常量（fast/cheap/organic）留 `richer-fa`；消费侧 `collectFactorKeys`/`evaluateTri`/`mayTrigger` 留 `richer-strategy`；禁止 `richer-fa` 依赖 `richer-strategy` 循环；引擎层以参数传 `richer_fa::TRIGGER_CHEAP_KEYS` | L7（目标 crate 约束）、L194（T1/T2 归属）、L774–775（§9.3 直接复用+裁定）、L996（Q6）、L1011；§10.2 `mayTrigger` 复用 strategy fixture | `rust/crates/richer-fa/Cargo.toml` 当前依赖仅 `richer-core/serde/serde_json/indexmap`，无 `richer-strategy`；`richer-strategy` 也无反向依赖；spec 全文无要求 richer-fa 依赖 richer-strategy 的生产路径；`TRIGGER_CHEAP_KEYS` 由 richer-fa 定义、引擎层参数传入 | **一致，已落盘**（§7.2 测试落点见 §6.5 残留注 3） |

### 6.5 剩余非阻断观察项（不影响 PASS）

1. **fixture/录制器尚待实现**：L108 提到 `node scripts/rust-parity/record-fa-t4i-fixtures.cjs --only fa-t4i-neededkeys-001`，该脚本与 `fa-t4i-*` fixtures 目前尚未创建（属 T4i 实现交付物）；实现时须按 L825 在 fixture 定义中钉死完整 10-tick 序列与时钟，确保 B2 的 oracle 可复现。
2. **fixture 名称小不一致**：§7.2 L647 写 `fa-t4i-trigger-keys-001`，§10.3 清单中实际对应为 `fa-t4i-cheap-001`（含 `deriveTriggerKeys` 85/53 断言）；建议实现/录制时统一名称或补一条 fixture 指针。
3. **Q6 测试落点提示**：§7.2 L640/L647 的闭包审计若在 Rust 侧调 `richer-strategy::ConditionEvaluator::collect_factor_keys`，应放在脚本、消费侧 crate（richer-strategy/richer-backtest）测试或 fixture 录制器，不要把 `richer-strategy` 加进 `richer-fa` 依赖（轻则 dev-dep，亦违背 Q6 “禁止 richer-fa 依赖 richer-strategy”字面）；当前 Cargo 无此依赖。
4. **Rust 现状描述随时间前移**：§9.2 L770/L1011 等“当前 `DEFAULT_STATE_FIELDS`/`EXTRA_STATE_FIELDS` 未含 `_positions`”在 HEAD `6b7a2d5b` 已不准确（T4b 实现已把 `_positions` 纳入 encode）；开工时按红线 15 以实际树为准，非 spec 语义缺陷。
5. **Q2 “部分键 patch 编码”与 T4f §9.1 形状对齐**：T4f §9.1 要求 patch `_positions` 用完整 PositionState 形状（最小字段仅限特定只读用例）；T4i L812 已指向 T4f §9.1 的 `$jsMap`/强类型形状，实现时按 T4f 规则即可。
6. **Q8/Q10/Q11/Q12 保持默认建议**：均非本次修订范围，spec 中已有默认口径（Q8 公开常量可测性、Q10 jsOnly 边界、Q11 文档清理、Q12 deriveTriggerKeys harness 镜像 op）；不构成 T4i 实现阻断。

### 6.6 最终结论

| 对象 | 最终结论 |
|---|---|
| `M1-T4i-spec.md` r2（commit `0dc4a975`） | **PASS** |
| `M1-T4b-spec.md` r4（commit `0dc4a975`） | **PASS**（B4/Q1 勘误已闭合） |
| 剩余阻断 | **0 项** |

> 复验结论：原报告的 4 项 blocking（B1–B4）与全部非阻断勘误均已按独立 JS 探针/源码证据修正；Lead Q2/Q5/Q6 裁定已逐条落入 spec 且无内部矛盾；490 键与 176/108/12 清单/sha 未变。**准予进入 M1-T4i 实现与 fixture 录制阶段**；§6.5 的 6 条为实施期非阻断提示，无需再次重审 spec。
