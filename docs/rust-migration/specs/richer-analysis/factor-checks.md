# M3 规格：richer-analysis · factor-checks（因子购买前检查门 / 因子应答器 / 门层决策核 / 模块注册表）

> 状态：spec r1（已按 QA 预审 B1–B10 + 非阻断勘误修订，见 §15；待 QA 复验）
> 修订：2026-12-24 r1（rm-js-archaeologist）
> 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；本工作树 HEAD `1f9ad3e3`，目标 JS 文件相对基线 `git diff` 为空（已核对）
> 注册表版本：**PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3**
> 目标 crate：**richer-analysis**（可依赖 `richer-core`、`richer-strategy`；不得依赖 `richer-fa`，见 `design/crate-dependency-adjudication.md` §3.1）
> 目标 JS 文件（sha256 / 行数）：
> - `src/market-analysis/factor-pre-buy-check.js`（5802 行；`8616363d8a5483310c81b70e084ef0f8d0bfeb2ee078efb525782b48f1d42a39`）
> - `src/market-analysis/factor-responders.js`（167 行；`9038af5d690cd301ca99baf0d6cdb9266dd28fa56f00a4e042359221189e7549`）
> - `src/trading-engine/core/gate-layer.js`（514 行；`016740f13978073e530ac90ffde64b38652eb87afe3b0d2027ffffc45d3ff2ae`）
> - `src/market-analysis/module-registry.js`（133 行；`8d9a929a9b85006b0282de7d8ab5faeec57fe6a1294ac0d39bb1d019f3156060`）
> - `src/market-analysis/holder-concentration-factor.js`（120 行；`1a88f1d2882588f6576347f0b26948aaa2f1dfc6fe4f87afea2f359f0471a227`——归属 `richer-fa`/T4h，见 §6）
> 只读依赖接口（细节归各自 spec）：`CheatCheckService.js`、`BuyPointCheckService.js`、`act-judge.js`、`cheat-grade.js`、`cheat-result-mapper.js`、`buy-point-result-mapper.js`、`tpa-gate.js`、`point-type-router.js`
> 关联 spec：`richer-core/fa-shared-constants.md`、`richer-core/fa-pure-monitors.md`、`richer-core/js-numeric.md`、`richer-strategy/condition-evaluator.md`、`richer-strategy/strategy-engine-legs.md`、`richer-analysis/point-type-routing.md`、`richer-fa/M1-T4h-spec.md`

本文件是**可执行语义规格**：全部判据、阈值、优先级、键名、门行字段顺序、失败方向均由 JS 源码逐行核对 + 基线零 DB 零网络 Node 探针实测。**不修改任何策略语义**；JS 遗留/歧义状态见 §13 裁定状态表。

---

## 0. 结论摘要与范围修正（必读）

### 0.1 任务书与实际基线的事实差（Lead 必看）

任务书描述「`factor-pre-buy-check.js`（5802 行，全部 183 臂/FP 判据/retail_pvp 判定树）」「CD 四臂升格、dump/burst/死盘/残局/机器持筹等 30+ 组」「matrix 119 臂」。**基线 `093732b3` 的实际代码不是这样**，已逐项核对：

| 事实 | 实测值（Node `require` + 源码） | 说明 |
|---|---|---|
| `FACTOR_PREBUY_VERSION` | `'FP183'` | 版本号是 FP183（不是 183 个臂） |
| `GATE_ARM_CODES` | **119 个门 id**、**120 个臂码**（唯一） | 多出的 1 个：`fam_holding` 门对应 `['fam_holding_thin','fam_holding_dumping']` 两码 |
| 显式激活臂（ACTIVATION_ONLY） | **117 个臂码** | 不进常规臂链；仅 `armAllow`（替换式）或 `armAdd`（叠加式）激活才拦 |
| 常规臂（REGULAR_ARM_CODES） | **3 个臂码**：`fam_holding_thin` / `fam_holding_dumping` / `holder_trend_loss` | `CHEAT_CLASS_ARM_CODES` 为**空集**（源码 L5174 明文「2026-12-21 老门清理」） |
| retail_pvp 判定树 / CD 四臂升格 | **已删除，不在基线** | 2026-12-21 老门清理删 28 门：`pvp`、`launch_squad`、`big_buy_defer`、`holder_scatter`、`even_split_crew`、`tail_dip_knife`、`stall_restart`、`act_idle`、`act_dust`、`act_near_dead`、`cd400`、`dump_pair`、`cd405`、`burst_weak`、`lifecycle_burst`、`lifecycle_sell`、`tail_no_buyer`、`launch_fail_dead`、`oversell_residual`、`arb_bot_holdings`、`fam_harvest`、`tail_activity`、`fam_dom_fall`、`fam_low_exit`、`fam_early_flip`、`malicious_dump`、`crash_numeric`、`crash_form`（`test/_test_factor_prebuy_check.cjs` A1-A4 锁定） |
| `judgeRetailPvp` / `judgeActivityLevel` / `judgeTailPhaseActivity` / `armDumpNoAbsorption` 等 24 个旧函数导出 | **不存在**（`undefined`，`_test_factor_prebuy_check.cjs` A3 锁定） | 任何旧注释里的「retail_pvp 判定树/机器持筹/sniper」均非现行 FP 行为 |
| 仍保留的旧纯判据导出（**未接入 FP 门链**） | `judgeMaliciousDump` / `judgeCrashNumeric` / `judgeCrashForm`（+ `MD_*`/`CRASH_*`/`SWING_*`/`DIP_*`/`ARM_A_*`/`CRASHFORM_*` 常量） | `judgeMaliciousDump`/`judgeCrashNumeric` 仅被 `scripts/buy-point/run.mjs` 观测使用；`judgeCrashForm` 真值表由 `_test_crash_form_gate.cjs` 锁定、已不产生门行/不拦买 |
| 门分类表 | `FACTOR_GATE_CATEGORIES` 9 类；`FACTOR_GATE_CATEGORY_BY_ID` **152 键** = 119 门 + 33 历史/门层保留键 | `factorGateCategory(未登记)` → `null` |
| 趋势值门 | **已移除**（T447）：传 `trendFactors` 不再产生 `category:'trend'` 行 | 但 `trendFactors` 仍喂 117 个显式臂求值 |
| 新建 `buildFactorGates` 门行数 | **119 行**（顺序与 `GATE_ARM_CODES` 键序**不完全相同**，见 §2.6） | 无 trend 行；每行 `category` 非空 |

> **范围裁定建议**：M3 `richer-analysis` 必须迁移 119 门 / 120 臂码 / 117 显式激活臂（含 dormant）× 全量 29 pointType 的 policy 激活语义；**不复活**已删的 28 门 / retail_pvp / CD 四臂（代码已无判据可迁，且 active 策略零引用）；**保留导出** `judgeMaliciousDump`/`judgeCrashNumeric`/`judgeCrashForm` 及其常量（脚本/测试/历史对拍需要，但明确标注「非门链」）。若 Lead 要求恢复 28 门，须按 git 历史另行立项，不在本 spec 范围。

### 0.2 `pointtype-arm-matrix.json` 核对结果（119 臂口径不一致）

实测 diff（Node 探针，matrix `gateArms.codes` vs `Object.values(GATE_ARM_CODES).flat()`）：

- matrix `gateArms.count = 119`、`codes.length = 119`；但 matrix 列表里**混入了 4 个门 id**：`fam_holding`、`wash_wallet`、`split_buy`、`gap_split`；**缺了 5 个真实臂码**：`fam_holding_thin`、`fam_holding_dumping`、`wash_wallet_cluster`、`split_buy_mid`、`gap_split_shape`。
- 真实代码：**门 id 119 个，臂码 120 个**（`fam_holding` → 2 码）。matrix 数字 119 恰好等于**门 id 个数**，不是臂码个数。
- matrix `policyReferencedCount = 113`（29 类型 policy 的 `factorCheckArmExempt` ∪ `factorCheckArmActivate` 去重）。其中：
  - **3 个名字不在代码任何地方**（既非门 id 也非臂码）：`act_low`、`arb_bot_holdings`、`oversell_residual`——是 2026-12-21 已删旧臂的残留 policy 豁免名；在当前 FP 中是**惰性字符串**（`filterArmsByClass` 在候选集过滤时无匹配；`assertPointTypesValid` 明文允许未知臂码=无害空操作）。
  - **5 个名字是臂码而非门 id**：`fam_holding_thin`、`fam_holding_dumping`、`wash_wallet_cluster`、`split_buy_mid`、`gap_split_shape`——存在，只是 matrix 错把门 id 写进 codes。
  - 其余 105 个名字 = 真实门 id（或同名臂码）。
- matrix `policyMissingFromGateArms` 的 8 个名字（`act_low`/`arb_bot_holdings`/`fam_holding_dumping`/`fam_holding_thin`/`gap_split_shape`/`oversell_residual`/`split_buy_mid`/`wash_wallet_cluster`）来源已全部溯源如上：**3 个死名 + 5 个臂码（存在于 GATE_ARM_CODES 值，不在键列表）**。**不是 8 个待实现臂**。
- 建议 Lead/PM 修 `extract-matrix.cjs`：`gateArms.codes` 改取 `Object.values(GATE_ARM_CODES).flat()`（120 项），另出 `gateIds`（119 项），并剔除 3 个死残留名（或标注 ignored）。

### 0.3 覆盖/停用统计（Node 实测）

| 指标 | 数值 |
|---|---:|
| pointType 总数 / active / inactive | 29 / 11 / 18（与 matrix 一致，`POINT_TYPE_VERSION=PT333`） |
| 被任意 pointType policy 引用的门 id | **109 / 119** |
| 被 `active:true` 类型 policy 引用的门 id（按真实激活映射） | 见 §8 逐类型表（另有 10 门全注册表零激活=dormant） |
| **全注册表零激活（dormant）门 / 臂** | 10：`quiet_hold_mcap_low`、`quiet_hold_top2_concentrated`、`hhr_weak_rebound_low`、`mm_late_shape_broken`、`mm_pure_pair_share`、`mm_famous_heavy`、`high_hold_machine_net_buy`、`mm_early_micro_bundle_single`、`mm_early_first_block_share_high`、`high_hold_block_liquidity_heavy` |
| 显式激活臂中「无任何 policy 激活」 | 同上 10 码（其余 107 显式码 + 3 常规码=110 码至少被一个 policy 引用；117+3=120） |
| `CONFIRM_GATE_SKIP_ARM_CODES` | 12 码（见 §2.1） |
| 门行与测试文件映射 | 119 门 **0 门无测试**（每个门 id/臂码至少被 1 个 `test/_test_*.cjs` 引用） |

### 0.4 基线单测红绿（2026-12-24 本地实测）

在 129 个直接引用目标模块的 `test/_test_*.cjs` 中：**102 绿 / 27 红**。红均为**测试硬编码陈旧**（版本号/门数/末位顺序/模板 `?v=`/policy 清单/新臂未纳入），非本次要迁移的 FP 逻辑变更；但 QA 不得假定修复方式，需逐条核对（详见 §11.2）。核心单测全绿：

- `_test_factor_prebuy_check`（19/0）
- `_test_gate_layer`（120/0；含 C 段 80,660 组穷举对拍）
- `_test_fp_arm_add_mix`（59/0）、`_test_fp_arm_prune`（162/0）
- `_test_factor_responders`（136/0）、`_test_holder_concentration_factor`（24/0）
- `_test_act_judge`、`_test_act_front_gate`、`_test_cheat_grade`（142/0）、`_test_crash_form_gate`（30/0）、`_test_cheat_gate_engine`（181/0）、`_test_tpa_gate`（29/0）、`_test_qhlt_filter_arms`（18/0）、`_test_wp_combo_k_arms`、`_test_wp_k5_thresholds`

**唯一红的核心门测试**：`_test_factor_gate_categories`（124/6）：A2 是 `JSON.stringify` 对象键序比较失败（前后端 map 键集完全相同、仅末 10 个新键插入序不同）；C1/C2/C4 分块头门数硬编码（当前实际分类计数：liquidity 13 / participation 35 / entry 47 / dumping 7 / famous 2 / anti_cheat 3 / organized 12）；D1 两条为 PT333 快照夹具陈旧。

---

## 1. 范围、文件与导出清单

### 1.0 跨 spec 单一归属（Lead 裁定，2026-12-24）

| JS 模块/主题 | 唯一归属 | 本 spec 角色 |
|---|---|---|
| `factor-pre-buy-check.js` 119 门判据 / 120 臂码 / 117 显式激活 / 门行模板 / 保留三判据 | **factor-checks.md（本文）** | 权威完整展开 |
| `factor-responders.js` 全 10 导出 | **factor-checks.md（本文）** | 权威完整展开（内部调用 `cheat-analysis` 的 act-judge 等接口，不复制判据） |
| `gate-layer.js` 纯决策核 15 导出 | **factor-checks.md（本文）** | 权威完整展开；`cheat-analysis`/`buy-point-analysis` 只引用，不重复定义 |
| `module-registry.js` 纯解析（`resolveModules`/`assertModuleKey`/`listModuleVersions`/v1 版本值） | **richer-strategy T2（`strategy::module_registry`，已落盘）** | 本文记录 JS 契约与与 JS oracle 逐位对拍；Rust 不再复制第二份 |
| `module-registry` 运行时 v1 fail-fast（Gate 0） | **M3/M2 运行时消费入口**（`resolveStrategyPack` / `BacktestEngine §2.7` / 引擎启动） | 本文定义 gate 谓词/错误码/清单（§5.3）；M2/M5 实现调用 |
| `act-judge.js` / `act-stage.js` / `stall-restart.js` / `cheat-snapshot.js` / `cheat-state-builder.js` / `cheat-result-mapper.js` / `cheat-grade.js` / `CheatCheckService.js` | **`cheat-analysis.md`** | 只引用接口（§3.4/§3.5/§7.2）；不复制判据 |
| `tpa-conviction.js` / `tpa-gate.js` / `factor-sell-filter.js` / `sell-gate-layer.js` / `profit-lock-exit.js` / `dip-bounce-exit.js` / `premise-fail-exit.js` / `high-profit-no-backing-exit.js` / `participant-profile.js` | **`tpa-sell-gate.md`** | `gate-layer` 仅经注入接口调用 `buildTpaGateRow`（§4.7）；不复制 TPA 判据/行模板 |
| `buy-point-snapshot.js` / `buy-point-result-mapper.js` / `buy-point-state-builder.js` / `BuyPointCheckService.js`（含 `prepareGateLayer` / `evaluateFactorPreBuy` 服务包装） | **`buy-point-analysis.md`** | 只读消费快照/结果形状（§7.1/§7.4） |
| `point-type-router.js` / `sell-point-type-router.js` / 注册表与分类 | **`point-type-routing.md` + `richer-strategy`** | 消费 29 policy 数据（§8） |
| 分析工具（`scripts/buy-point/*` 等） | **`analysis-tools.md`** | 保留三 judge 纯函数供工具调用 |

### 1.1 `src/market-analysis/factor-pre-buy-check.js`（CJS，零 require、零 DB、零网络、零系统时钟）

- 顶层常量：`FACTOR_PREBUY_VERSION='FP183'`；`FAM_*`、`MD_*`、`CRASH_*`、`CRASHFORM_*`、`SWING_*`、`DIP_*`、`ARM_A_*`；各 arm 阈值常量（逐个见 §2.4 表）；`FACTOR_GATE_CATEGORIES`（9 项 frozen）、`FACTOR_GATE_CATEGORY_BY_ID`（152 键）。
- 注册表：`GATE_ARM_CODES`（119 门）、`ACTIVATION_ONLY_ARM_CODES`（Set 117 码）、`_ACTIVATION_ONLY_ARM_CODES_BASE`（内部）、`CONFIRM_GATE_SKIP_ARM_CODES`（Set 12 码）、`REGULAR_ARM_CODES`（Set 3 码）、`CHEAT_CLASS_ARM_CODES`（Set 空）、`FAMOUS_REASON_CODES`（内部 Set 2 码）。
- 纯函数（导出）：`filterArmsByClass`、`gateActivated`、`buildFactorGates`、`evaluateFactorPreBuy`、`factorGateCategory`、`judgeFamousDanger`、`judgeMaliciousDump`、`judgeCrashNumeric`、`judgeCrashForm`、`burstContextBackgroundCold`、`priorBuyersStats`、`armPriorBuyersGone`、`lastMinBuyStatsAll`、`armDustPaddedCrowd`、`holderShrinkStats`、`armHighHoldHolderShrink`、全部 `arm*` 臂函数（全部 `arm*` / `isMm*` 导出函数共 118 项：116 个 `arm*` + 2 个 `isMm*`；涵盖 117 个显式臂及常规臂函数等；导出总计 357 项，以 `module.exports` L5671-5802 为准）、`stripConfirmGateSkipArms`（引擎确认帧补门用）、`isMmPurePairExempt`/`isMmPurePairSoloSellExempt`（内部也导出）等。
- 非导出内部：`finalizeGateRows`、`judgeFamousDanger` 依赖的 `_priorBuyersEmpty`、`_mmOkNum`、`arm*` 部分私有辅助。

### 1.2 `src/market-analysis/factor-responders.js`（CJS，纯函数，零 DB/网络；require `cheat-result-mapper` + `cheat-grade` + lazy `act-judge`）

导出 10 项：`CHEAT_FACTOR_VERSION='CF1'`、`ACT_FRONT_FACTOR_VERSION='AF3'`、`BUY_POINT_FACTOR_VERSION='BPF3'`、`factorModel`、`buildFactorObservation`、`cheatFactorLevels`、`judgeCheatFactor`、`judgeActFrontFactorFull`、`judgeActFrontFactor`、`answerBuyPointQuestions`。

### 1.3 `src/trading-engine/core/gate-layer.js`（CJS，纯函数决策核，零 DB/网络/Date.now）

导出 15 项：`GATE_LAYER_VERSION='GL2'`、`GATE_CHAIN=['fp','tpa','af','cheat','bp']`、`AF_REJECT_PATHS`、`AF_SKIP_CHEAT_PATHS`、`DEFAULT_BP_PASS_LEVELS`、`resolveGateActivation`、`gateUsage`、`cheatGateInfo`、`gateLayerBpPlan`、`fpEffectivePass`、`decideGateLayer`、`buildGateLayerRows`、`summarizeGateLayer`、`buildGateLayerSection`、`stuffingEqWallets`。（注：`buildGateLayerRows` 内部 lazy require `tpa-gate.buildTpaGateRow`。）

### 1.4 `src/market-analysis/module-registry.js`（CJS；`resolveModules` 异步仅因 v1 Jev ESM 动态 import）

> 归属：JS 行为规格见 §5；Rust 纯解析唯一实现已落 `richer-strategy::strategy::module_registry`（T2，见 §5.3/§12.1）；本 crate **不复制**。

导出 6 项：`assertModuleKey`、`resolveModules`、`listModuleVersions`、`MODULE_NAMES`、`FACTOR_GENERATION_KEY='v2'`、`isFactorGeneration`。

### 1.5 `src/market-analysis/holder-concentration-factor.js`

归属 **richer-fa T4h**（裁定 §2 #15 / §3.3）；核心常量 + `judgeHolderConcentration` 已在 `richer-core::fa_shared_constants` 落盘（`fa-shared-constants.md` §10，fixture `holder_concentration_*` 已录于 `rust/fixtures/core/fa-shared-constants.json`）；本 spec 只登记其与 FA/BP 的接线（§6），**禁止在 richer-analysis 再写第二份判据**。

### 1.6 测试锚（test-matrix.json 当前分类，请 Lead 同步）

| 测试文件 | 当前 suggestedCrate | 本 spec 建议 |
|---|---|---|
| `_test_factor_prebuy_check.cjs` | richer-analysis | richer-analysis |
| `_test_factor_responders.cjs` | richer-analysis | richer-analysis |
| `_test_factor_gate_categories.cjs` | richer-analysis | richer-analysis（含前端镜像锁，Web 静态归 M6 仍比对） |
| `_test_fp_arm_add_mix.cjs` / `_test_fp_arm_prune.cjs` | richer-analysis | richer-analysis |
| `_test_gate_layer.cjs` | richer-strategy | **拆分归属**：A/C 段纯核决策/gate-layer 常量/门行归 richer-analysis（本 spec）；B 段 service/`prepareGateLayer`/BP/AF 服务包装归 `buy-point-analysis`（prepareGateLayer/BP）与 `cheat-analysis`（CheatCheckService）；D 段引擎编排/FA 投影归 M5。`_test_factor_responders` 10 导出归 richer-analysis（本 spec，Lead 裁定） |
| `_test_crash_form_gate.cjs` | richer-analysis | richer-analysis（A 段真值表；C 段 BPF3 mapper；E 段 service） |
| `_test_holder_concentration_factor.cjs` | richer-analysis | **richer-fa**（T4h）；core fixture 双引用 |
| `_test_point_type_router.cjs` | richer-strategy | richer-strategy（已由 point-type-routing.md 覆盖）；policy 数据供 §8 |
| 约 100 个 `_test_*_arm.cjs` / `_test_high_hold_*.cjs` / `_test_epr_*.cjs` / `_test_qhlt_*` / `_test_wp_*` 等 | 多为 pending-triage | richer-analysis（FP 臂）+ 少量 richer-fa（FA 因子键）+ M6（前端镜像锁） |

---

## 2. `factor-pre-buy-check.js` 规格

### 2.1 输入/输出契约

#### 2.1.1 `evaluateFactorPreBuy(snapshot, opts = {})`

**输入 `snapshot`（`BuyPointCheckService.buildBuyPointSnapshot` / `buildBuyPointSnapshot` 产物）**：

| 字段 | 类型 | FP 消费点 | 说明 |
|---|---|---|---|
| `snapshot.ticks` | Array< tick > | `priorBuyersStats`、`lastMinBuyStatsAll`、`holderShrinkStats` | 快照 tick 形状：`{i, dt:int|null, side:'BUY'\|'SELL', bnb:number, tok:number|null, priceBnb:number|null, wallet:string|null, tr:string|null, se:string|null, block, txHash, viaRouter, outlier:boolean, quote, senderMissing}`；`dt` = 相对 createdAt/first_tick 的**整数秒**（`Math.round`） |
| `snapshot.capped` | boolean | `priorBuyersStats` / `holderShrinkStats` | `true` → 两臂 fail-open（`reason:'capped'`）；**`lastMinBuyStatsAll` 不检查 capped**（保留 JS 行为） |
| `snapshot.buyDerived.launchSquad.domPct` | number | `armLaunchBundleDom` | `snapshot.buyDerived` 缺/`launchSquad` 缺 → `{hit:false,domPct:null}` |
| `snapshot.buyDerived.famousTraces` | object\|null | `judgeFamousDanger` | `{wallets:Array, groupBuyBnb:number, groupSellBnb:number, famousFollowBnb?:number, groupBuyPct?:number, presenceNetBnb?:number}`；`wallets` 非数组或长度 0 → `no_famous`；`famousTraces` falsy → `roster_missing` |
| `snapshot.buyDerived.chg30Pct` | number | `judgeFamousDanger` | 一法 dumping 分支线 `<-15` |
| `snapshot.cheatDerived.totalBuyBnb` | number | `judgeFamousDanger` | 一法 thin 分支线 `<2` |
| 其余 `snapshot` 键 | — | 无 | 当前 119 臂不读 `buyDerived.activity`（旧 pvp/act 已删）、不读 `snapshot.wallets` |

**输入 `opts`（`evaluateFactorPreBuy` 第 2 参）**：

| 键 | 缺省 | 语义 |
|---|---|---|
| `trendFactors` | `null`（`opts.trendFactors \|\| null`） | fire 因子表（对象；形如 FA `buildFactorMap` 产物）。117 显式臂全部从此读键；键缺失/`null`/非 number → 各臂 fail-open（hit=false），非有限数按各臂资格规则（多数要求 `Number.isFinite`） |
| `enableFamous` | 未显式 `false` 即开（判断 `opts.enableFamous !== false`） | `false` → `famous={hit:0,branch:'disabled',reason:null,trace:{}}`；不影响 `trendFactors`/显式臂 |
| `armAllow` | `null`（必须为非空数组才生效） | **替换式**显式激活臂集（engine 在 `policy.factorCheckArms==='skip' && factorCheckArmActivate.length>0` 时传）；`parts.arms = arms.concat(onlyHits)` 后只留 allow 内臂码；**allow 非空时 `armAdd` 被忽略** |
| `armAdd` | `null`（`!armAllow && Array.isArray && length`） | **叠加式**显式激活臂集（engine 在 `fp!=='skip' && factorCheckArmActivate.length>0` 时传）；常规臂链照常 + onlyHits 中属于 add 且未被 `armExempt` 撤的码并入 |
| `armExempt` | `[]` | 臂差集（数组；对 allow/add/常规均过滤；`gateActivated` 接收 Set 时会归一化） |
| `armClass` | `null`（仅严格 `'cheat'` 生效） | `'cheat'` → 只留 `CHEAT_CLASS_ARM_CODES`（空集）∪ 被 add 的显式臂；`'all'`/其它值按 `null` |
| `pruneInactiveArms` | `false`（严格 `=== true`） | `true` → 显式臂按 `needExplicit(code)` 按需计算；常规臂链按 `regularNeeded` 决定；输出 `gates` 只保留 `activated===true` 行；`rawHits` 基于裁剪后门行 |

**输出形状（精确键序，源码 L5665-5668）**：

```jsonc
{
  "pass": true,              // reason===null（不变式 pass === !gates.some(g=>g.blocked)）
  "reason": null,            // 首个有效拒绝码；null=放行
  "version": "FP183",
  "famous": { "hit": 0, "branch": "roster_missing", "reason": null, "trace": {"groupBuyPct": null} },
  "arms": [],                // effArms：本 policy 的有效拦截臂码数组（序=决策优先序，见 §2.3）
  // 仅 armClass==='cheat' 时附加：
  // "armClass": "cheat"
  "gates": [ /* 119 行（pruneInactive=false）或 activated 子集（pruneInactive=true） */ ],
  "rawHits": [],             // gates 中 hit===true && code 的 code 去重（保序，按 gates 行序）
  "trace": { "fam": "roster_missing" }   // fam=famous.branch；旧 pvp/activity/tail/observe/stallRestart 等键已删
}
```

> 注意：**旧返回段已删除**——`_test_factor_prebuy_check.cjs` A4 明确断言返回对象**不含** `pvp`、`activity`、`tail`、`observe`、`stallRestart`、`tailDipExempt`、`tailNoBuyerExempt`；Rust 不得补回。
>
> **坏输入契约（Node 实测）**：`evaluateFactorPreBuy(null)` / `evaluateFactorPreBuy(undefined)` → **TypeError**（`Cannot read properties of null/undefined (reading 'buyDerived')`，由 `judgeFamousDanger(snapshot)` 读 `snapshot.buyDerived` 触发，常规臂启用路径）；`evaluateFactorPreBuy(clean, null)` → **TypeError**（`Cannot read properties of null (reading 'enableFamous')`，默认参数仅对 `undefined` 生效）。`snapshot={}` / 缺字段 / `trendFactors` 缺键均安全（hit=false / 对应 fail-open）。服务层 `evaluateFactorPreBuy` 的 catch 把上述异常转 fail-open `{status:'error',reason}`；Rust 纯函数须对 null/undefined/opts=null 返回等价 `JsTypeError`（或显式 `Err` 供服务 catch），不得静默当空对象。
#### 2.1.2 数值/空值总则

- 多数显式臂：`typeof v === 'number' && Number.isFinite(v)` 才可评；任一所需键不满足 → `hit:false`（**fail-open 方向**），trace/读数键给 `null`。
- **无 finite 守卫的臂共 6 个**（仅 `typeof x === 'number'`，未调 `Number.isFinite`）：5 个旧式显式臂 `armWashWalletCluster`、`armSplitBuyMid`、`armGapSplitShape`、`armLateReheat`、`armHolderTrendLoss` + **快照臂 `armLaunchBundleDom`**（`snapshot.buyDerived.launchSquad.domPct` 仅 `typeof === 'number' && >= 30`；`domPct=Infinity` → hit=true，value 文案 `捆绑块占开盘买入Infinity%`）。`NaN` 参与比较恒 false；`±Infinity` 可满足比较（如 `wash.buyCountRatioPct=Infinity, wash.wallets=Infinity` 会 hit；`launch_bundle_dom` 见上）——**必须按 JS IEEE-754 比较逐位复刻**，不得私自加 finite 守卫。
- 字符串/布尔/对象输入：`typeof` 检查直接失败 → hit=false；不抛错。**内部数值须用支持 NaN/±Infinity/-0 的 typed f64**（不能用 `serde_json::Value` 的 JSON number 直接承载，JSON 无法表达非有限数）；fixture 边界用 `{"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}` / `{"$jsUndefined":true}` 编码（见 §10.9/§12.2）。
- 快照统计中的 `toFixed(2)`/`toFixed(3)` 舍入按 `richer-core::jsnum::to_fixed`（`Number.prototype.toFixed` 语义）；模板字符串数值插值按 `jsnum::number_to_string`。

### 2.2 臂分类/激活/门行收口（精确算法）

#### 2.2.1 常量表（逐字）

```js
// L3156-3397（键序见 §2.6 附录；Object.freeze 浅冻结）
const GATE_ARM_CODES = { /* 119 keys -> string[1|2] */ };
// 117 codes = 120 codes - {fam_holding_thin, fam_holding_dumping, holder_trend_loss}
const ACTIVATION_ONLY_ARM_CODES = new Set([...]); // 117
const CONFIRM_GATE_SKIP_ARM_CODES = new Set([
  'mm_multi_wallet_bundle','mm_exact_roundtrip','mm_big_block_buy','mm_first_block_pump_fade',
  'mm_famous_heavy','mm_tail_quiet','mm_low_block_liquidity','mm_micro_bundle_streak',
  'mm_uniform_buy_amount','mm_dev_partial_sell','mm_holder_recent4_weak','mm_machine_net_buy_heavy'
]); // 12
const REGULAR_ARM_CODES = new Set(Object.values(GATE_ARM_CODES).flat().filter(c => !ACTIVATION_ONLY_ARM_CODES.has(c))); // 3
const CHEAT_CLASS_ARM_CODES = new Set([]);
const FAMOUS_REASON_CODES = new Set(['fam_holding_thin','fam_holding_dumping']);
```

`stripConfirmGateSkipArms(policy)`（导出）：`!policy || !Array.isArray(policy.factorCheckArmActivate)` → 原对象返回；`factorCheckArmActivate` 不含任何 skip 码 → 原对象返回；否则返回 `{...policy, factorCheckArmActivate: filter(...)}`（浅拷贝，不改原对象）。

#### 2.2.2 `filterArmsByClass(parts, armClass, exempt = [], allow = null, add = null)`

- `parts = {arms:string[], famousReason?:string|null}`（`arms` 已按候选顺序排好）。
- `ex = Array.isArray(exempt) && exempt.length ? new Set(exempt) : null`；`addSet = !allow && Array.isArray(add) && add.length ? new Set(add) : null`；`_isOnly(c)=ACTIVATION_ONLY_ARM_CODES.has(c)`；`_added(c)=addSet && addSet.has(c)`；`_fx(r)= ex && r && ex.has(r) ? null : r`。
- **allow 分支**（`allow` truthy；注意空数组 `[]` 也 truthy！调用方 `armAllow` 已保证非空，但直接调此函数传 `[]` 时：`allowed=new Set([])`，`arms=[]`，`reason=null`）：
  `arms = (ex ? parts.arms.filter(c=>!ex.has(c)) : parts.arms).filter(c=>allowed.has(c))`；
  `return {arms, reason: arms.length ? arms[0] : null}`。
  **不检查 `ACTIVATION_ONLY`**；顺序保持 `parts.arms` 原序。
- **非 cheat 分支**（`armClass !== 'cheat'`）：
  `eff = (ex || addSet) ? parts.arms.filter(c => !(ex && ex.has(c)) && (!_isOnly(c) || _added(c))) : parts.arms`；
  `reason = _fx(parts.famousReason) || (eff.length ? eff[0] : null)`；
  `return {arms: eff, reason}`。
  → **famousReason 优先于 arms[0]**（即使 `parts.arms` 首项是 `holder_trend_loss`）。
- **cheat 分支**（`armClass === 'cheat'`）：
  `arms = (ex || addSet ? parts.arms.filter(c=>!(ex&&ex.has(c))) : parts.arms).filter(c => CHEAT_CLASS_ARM_CODES.has(c) || (_isOnly(c) && _added(c)))`；
  `reason = arms.length ? arms[0] : null`；返回 `{arms, reason}`。
- 注意：`parts.arms` 里可能含被 `ex` 撤掉的 famousReason（famous 命中必有对应 arms 项？evaluate 中 famous 命中 push `famous.reason`；`_fx` 过滤 reason）。

#### 2.2.3 `gateActivated(gateId, armClass, exempt, allow = null, addOnly = null)`

- `codes = GATE_ARM_CODES[gateId]`；不存在/空 → `false`。
- `ex` 归一化：`Array.isArray(exempt) ? exempt : (exempt ? [...exempt] : [])`（**T286 事故修复**：调用方 `finalizeGateRows` 传 Set；不得对原参调 `.includes`）。
- `if (allow) return codes.some(c => allow.includes(c) && !ex.includes(c))`（只判 allow，不看 addOnly/armClass/`_isOnly`）。
- `only = codes.filter(c => ACTIVATION_ONLY_ARM_CODES.has(c))`：
  - `only.length === codes.length`（纯显式激活门）→ `!!(addOnly && addOnly.length) && only.some(c => addOnly.includes(c) && !ex.includes(c))`。
  - 否则（含常规码的门）→ `filterArmsByClass({arms: codes.slice(), famousReason: codes.find(c=>FAMOUS_REASON_CODES.has(c)) || null, actLevel:..., pvpReason:..., tailReason:...}, armClass, ex).reason !== null`（后三个历史字段被 `filterArmsByClass` 忽略；保留形状）。
- 观察到的**语义缝隙（保留）**：多码常规门 `fam_holding` 在 `allow` 模式下，`gateActivated('fam_holding', null, null, ['fam_holding_dumping'])` 返回 `true`（任意码在 allow），但若实际命中是 `fam_holding_thin`、allow 未列 thin，则决策放行（`arms` 过滤后不含 thin）——此时门行 `activated:true, blocked:false`；不变式 `pass === !gates.some(blocked)` 仍成立。**Rust 必须逐位复刻**（fixture 锁此例）。

#### 2.2.4 `finalizeGateRows(rows, gatePolicy)`（内部）

- 对每行：`if (row.group === 'trend') return row`（当前无此组；保留分支）。
- `codes = GATE_ARM_CODES[row.id] || []`；拆出 `hitCode`；`hit = rest.hit === true`。
- 返回 `{...rest, code: codes.length===1 ? codes[0] : (hit ? (hitCode || codes[0] || null) : null), activated: gateActivated(row.id, policy.armClass ?? null, policy.exempt ?? null, policy.allow ?? null, policy.addOnly ?? null), blocked: hit && codes.some(c => c === policy.reason || policy.blocking.includes(c)), source:'gate', group:'fp'}`。
- `gatePolicy` 来自 evaluate：`{armClass, exempt: Array.isArray(opts.armExempt)&&opts.armExempt.length ? new Set(opts.armExempt) : null, blocking: effArms, reason, allow: allowArms, addOnly: addArms}`。
- 行键序：`category`（build 时先加）→ `id,label,value,line,hit[,hitCode]` → finalize 后 `code,activated,blocked,source,group`。`hit` 恒布尔（当前 119 门无 null）。

#### 2.2.5 `evaluateFactorPreBuy` 求值流程（顺序 = 决策优先级源）

1. 参数归一（见 §2.1.1）：`allowArms = Array.isArray(opts.armAllow) && opts.armAllow.length ? opts.armAllow : null`；`addArms = !allowArms && Array.isArray(opts.armAdd) && opts.armAdd.length ? opts.armAdd : null`；`pruneInactive`；`regularNeeded = !pruneInactive || (armClass !== 'cheat' && (!allowArms || allowArms.some(c => REGULAR_ARM_CODES.has(c))))`；`needExplicit(code) = !pruneInactive || (allowSet ? allowSet.has(code) : addSet ? addSet.has(code) : false)`；`evalArm(code, fn) = needExplicit(code) ? fn() : SKIP_ARM`，`SKIP_ARM` 是 freeze 对象 `{hit:false, skipped:true}` 的 Proxy（缺键访问返回 `null`）。
2. 常规臂（顺序固定）：
   - `holderTrendLoss = regularNeeded ? armHolderTrendLoss(opts.trendFactors || null) : SKIP_ARM`；hit 则 `arms.push('holder_trend_loss')`。
   - `famous = regularNeeded && enableFamous ? judgeFamousDanger(snapshot) : {hit:0,branch:'disabled',reason:null,trace:{}}`；`famous.hit === 1` 则 `arms.push(famous.reason)`。
   - 因此 `arms` 常规段顺序 = `['holder_trend_loss'(若命中), 'fam_holding_thin'|'fam_holding_dumping'(若命中)]`。
3. 117 个显式臂逐个 `evalArm(code, fn)`，命中码按**固定 `onlyHits` 顺序**收集（§2.3）。**注意**：即使 `pruneInactive=true` 且该臂未激活，`evalArm` 返回 `SKIP_ARM`，所有引用 `parts.<var>` 的 `buildFactorGates` 行都以 `hit:false` 构造；`needExplicit` 不评估函数。
4. 有效臂集：
   - `addHits = addArms ? onlyHits.filter(c => addArms.includes(c) && !(Array.isArray(opts.armExempt) && opts.armExempt.includes(c))) : []`。
   - `candidateArms = allowArms ? arms.concat(onlyHits) : (addHits.length ? arms.concat(addHits) : arms)`。
   - `{arms: effArms, reason} = filterArmsByClass({arms: candidateArms, famousReason: famous.reason}, armClass, opts.armExempt, allowArms, addArms)`。
5. `allGates = buildFactorGates({...117 parts..., trendFactors, gatePolicy: {armClass, exempt:Set|null, blocking:effArms, reason, allow:allowArms, addOnly:addArms}})`。
6. `gates = pruneInactive ? allGates.filter(r => r.activated === true) : allGates`。
7. `rawHits = [...new Set(gates.filter(r => r.hit === true && r.code).map(r => r.code))]`。
8. 返回 §2.1.1 形状。

**不变式（`_test_gate_layer` A 段 4 policy × 模糊快照全量锁）**：
- `pass === !gates.some(g => g.blocked)`
- `∀g: g.blocked ⇒ g.hit === true ∧ g.activated === true`
- `reason !== null ⇔ arms.includes(reason)`
- `pass ⇒ reason === null`；`!pass ⇒ gates.some(blocked)`（除非门行被策略裁剪？被裁剪行都 activated false；若被拒必有 blocked 行）
- `g.source === 'gate'`、`g.group === 'fp'`、`g.activated/g.blocked` 布尔、`g.hit` 布尔（当前无 null）
- 门行 id 集合（未裁剪时）=== `Object.keys(GATE_ARM_CODES)`（排序后）；顺序=buildFactorGates 顺序（§2.6）。

### 2.3 显式臂命中优先级（`onlyHits` 字面顺序，117 码）

evaluate 中 `onlyHits` 由一个大数组字面量 + 17 个 `if (x.length) onlyHits.push(...)` 组成（源码 L5627-5648）。**该顺序就是 `armAllow` 替换式与 `armAdd` 叠加式下多臂同命中的拒因顺序**，也是 `parts.arms` 尾部顺序。逐字顺序（117 项，Node 解析确认无重复）：

```
wash_wallet_cluster, split_buy_mid, gap_split_shape, late_reheat, crowd_buy_in, rise_leg_absent,
spike_end_entry, rise_leg_too_short, rise_leg_start_high, tiny_buy_crowd, dust_padded_crowd,
launch_bundle_dom, dev_unwound, mm_heavy_sell_pressure, mm_notorious_holder, mm_giant_buy_block,
mm_double_giant_block, mm_big_buyer_dumping, prior_buyers_gone, mm_pure_pair_share, mm_fast_block_pull,
mm_pulse_leg, mm_burst_then_dry, mm_holder_stall, high_hold_peak_dry, high_hold_long_gap,
mm_multi_wallet_bundle, high_hold_60s_band, mm_exact_roundtrip, mm_big_block_buy,
high_hold_mean180_premium, mm_first_block_pump_fade, mm_famous_heavy, high_hold_machine_net_buy,
mm_early_high_ath, mm_early_low_exact_sell, market_newborn_hot, high_hold_thin_roundtrip,
high_hold_thin_turnover, high_hold_ma60_deep_fall, high_hold_near_peak_high_cap,
high_hold_holder_shrink, mm_thin_main_blocks, mm_tail_quiet, mm_low_block_liquidity,
mm_micro_bundle_streak, mm_first_block_small_bundle, mm_uniform_buy_amount, mm_dev_partial_sell,
mm_no_buyer_after_first_wave, mm_recent_block_rise, mm_post_peak_dry, mm_first_big_buy_blocks,
mm_first_big_buy_stale, mm_launch_break_big_age, mm_holder_recent4_no_growth,
mm_holder_fast_drawdown_rebound, high_hold_gap90, high_hold_launch_mcap_dump, mm_holder_recent4_weak,
mm_top2_bundle_hold_low, mm_machine_net_buy_heavy, mm_early_real_holders_thin,
high_hold_sell_tick_heavy, high_hold_act90_heavy, mm_reg_blk_net_buy_weak,
mm_reg_act15s_overheated, mm_reg_post_gap_buy_thin, mm_early_wave_crowd, mm_early_first_block_pump,
mm_early_weak_momentum, mm_early_never_dipped_floor, mm_early_low_block_net_buy,
mm_early_holders_crowded, high_hold_anchor_whale_buy, mm_late_weak_rebound_pit,
high_hold_net_buy_negative, mm_early_post_peak_liq_high, mm_early_micro_bundle_single,
mm_reg_effective_buyers_thin, mm_early_block_liq_uniform, mm_early_first_block_share_high,
high_hold_sybil_cluster_overhang, high_hold_block_liquidity_heavy, high_hold_burst_wave_sell_heavy,
mm_early_age_since_first_big_buy_recent, mm_early_same_wallet_roundtrip, mm_early_huge_block_buy,
mm_small_bundle_share_high, mm_post_peak_small_buy_dominant, epr_gmgn_crowd_high, epr_launch_below_140,
epr_launch_above_240, epr_lifetime_volume_high, epr_first_block_pump, mm_reg_launch_bundle_cluster_dom,
high_hold_launch_big_buy_thin, high_hold_rise_concentration_low, hmct_sybil_cluster_thin,
hmct_chg30_overextended,
// 其后按 if(...push) 顺序追加：
quiet_hold_post_bigbuy_churn_high, quiet_hold_mcap_low, quiet_hold_top2_concentrated,
hhr_weak_rebound_low, hhr_price_vs_mean180_low, hmct_holders_ex_dust_low, organic_dev_selfbuy_high,
organic_max_block_buy_wallets_low, confirm_age_stale, epr_rebound_chase_5s_high, mm_late_shape_broken,
mm_late_no_pit_drop, epr_abs_fall_stale, epr_abs_max_block_buy_wallets_low,
epr_abs_mcap_from_peak_high, mm_early_fall_leg_stale, mm_early_sellpoint_famous_sell_high
```

**决策优先级结论**：
- 默认 / `armAdd`（常规非 cheat）：`reason = 未被豁免的 famous.reason（fam_holding_thin/dumping）优先 → 否则 effArms[0]`；effArms 顺序 = 常规 arms（`holder_trend_loss` 在前、famous 在后；再经 ex/add 过滤）+ addHits（按上表 onlyHits 顺序）。例：famous 与 holder_trend_loss 同命中 → reason=`fam_holding_thin`, `arms=['holder_trend_loss','fam_holding_thin']`（`_test_gate_layer` A3a）。
- `armAllow`（替换式；engine 仅 `fp==='skip' && fpActiveArms.length>0` 传）：`reason = filtered parts.arms[0]`；若 allow 同时含 `fam_holding_thin` 与 `holder_trend_loss` 且均命中 → 因 parts.arms 常规顺序 holder 在前，**reason=`holder_trend_loss`**（与默认相反；Node 实测确认）；allow 只含 `fam_holding_dumping` 而命中 thin → pass=true。
- `armClass==='cheat'`：**`filterArmsByClass` 先判 allow 分支**——若 `armAllow` 非空（直调组合）则走 allow 分支，差集 `armExempt` 后**保留任意 allow 码（含常规码）**，不进入 cheat 过滤（Node 实测 `armClass:'cheat', armAllow:['holder_trend_loss']` 命中 → 拒 `holder_trend_loss`）；**仅当 allow 缺省/空**时才进入 cheat 过滤：仅 `CHEAT_CLASS_ARM_CODES`（空集）∪ add 内显式臂按 onlyHits 顺序存活，常规码被清空。engine `cheatOnly` 传 `armAdd` 不传 `armAllow`，故现役组合只出现无 allow 的 cheat 过滤路径。

### 2.4 全量 119 门 / 120 臂判据表（按 `buildFactorGates` 门行顺序）

记号：`finite(v)` = `typeof v==='number' && Number.isFinite(v)`；所有阈值严格按源码运算符（`<` / `<=` / `>` / `>=` / `===`）；未列出的 trace 键仅展示不参与判定。除 `fam_holding`、`holder_trend_loss` 两门外，全部门行 `group:'fp'`、`source:'gate'`；AO=显式激活臂（ACTIVATION_ONLY），REG=常规臂。**所有门行均 `category` 非空**（见 §2.6 分类表）。测试锚：每个臂均有对应单测（见 §11.1）；下表不再逐行重复文件名。

| # | 门 id | 臂码 | 类 | 组 | 判据（精确式；缺键/非有限→hit=false，除非注明） |
|---:|---|---|---|---|---|
| 1 | quiet_hold_post_bigbuy_churn_high | 同 id | liquidity | AO | `finite(tradesPerSecSinceFirstBigBuy05) && >= 0.33`（qhlt 唯一激活；0.29/0.329 fail；RH1/RH2/hhr_weak dormant） |
| 2 | quiet_hold_mcap_low | 同 id | liquidity | AO | `finite(marketCap) && <= 15`（dormant） |
| 3 | quiet_hold_top2_concentrated | 同 id | participation | AO | `finite(top2HolderCircPct) && >= 20`（dormant） |
| 4 | hhr_weak_rebound_low | 同 id | entry | AO | `finite(reboundFromLow5sPct) && <= 7`（dormant） |
| 5 | organic_max_block_buy_wallets_low | 同 id | participation | AO | `finite(maxBlockBuyWallets) && <= 4` |
| 6 | hhr_price_vs_mean180_low | 同 id | entry | AO | `finite(priceVsMean180Pct) && <= 1.56` |
| 7 | hmct_holders_ex_dust_low | 同 id | participation | AO | `finite(holdersExDust) && <= 21` |
| 8 | organic_dev_selfbuy_high | 同 id | participation | AO | `finite(devSelfBuySupplyPct) && >= 7.5` |
| 9 | confirm_age_stale | 同 id | entry | AO | `finite(tokenAgeSec) && >= 8` |
| 10 | epr_rebound_chase_5s_high | 同 id | entry | AO | `finite(chg5Pct) && >= 20` |
| 11 | mm_late_shape_broken | 同 id | entry | AO | `finite(mmShapeBrokenStrictSec) && >= 5`（dormant） |
| 12 | mm_late_no_pit_drop | 同 id | entry | AO | `finite(maxBlockDropPct) && <= 5` |
| 13 | epr_abs_max_block_buy_wallets_low | 同 id | participation | AO | `finite(maxBlockBuyWallets) && <= 5` |
| 14 | epr_abs_mcap_from_peak_high | 同 id | entry | AO | `finite(mcapFromPeakPct) && >= 40` |
| 15 | epr_abs_fall_stale | 同 id | entry | AO | `finite(fallLegSec) && >= 9` |
| 16 | mm_early_fall_leg_stale | 同 id | entry | AO | `finite(fallLegSec) && >= 0.55` |
| 17 | mm_early_sellpoint_famous_sell_high | 同 id | dumping | AO | `finite(recentFamousSellBnb) && > 0.795`（严格 >；恰 0.795 放行） |
| 18 | fam_holding | `fam_holding_thin` / `fam_holding_dumping` | famous | REG | `judgeFamousDanger`：见 §2.5.1；`hit=reason∈{thin,dumping}`；`code=hitCode=reason`（未命中 `code:null`，两码门） |
| 19 | holder_trend_loss | 同 id | participation | REG | `typeof holderTrendSlope==='number' && typeof holderTrendGrowthRatio==='number' && slope <= -0.05 && gr <= -25`（**无数值有限守卫**；缺任一放行） |
| 20 | wash_wallet | `wash_wallet_cluster` | anti_cheat | AO | `typeof buyCountRatioPct==='number' && typeof washWalletCount==='number' && ratio > 80 && wash >= 6`（**无 finite 守卫**；line 文案写「≥4」为陈旧文案） |
| 21 | split_buy | `split_buy_mid` | participation | AO | `typeof splitBuyBnb90==='number' && bnb >= 0.3 && bnb < 1`（**无 finite**；常量 `SPLIT_BUY_MIN_N=3`/share 15/30 在 FP 臂未消费，仅上游 FA 键语义） |
| 22 | gap_split | `gap_split_shape` | entry | AO | `typeof legMaxGapSec==='number' && sec >= 95 && typeof legGapRatioPct==='number' && ratio >= 90 && typeof legPrePostBuyRatioPct==='number' && rr > 400`（**无 finite**；严格 >400） |
| 23 | late_reheat | 同 id | liquidity | AO | `typeof tokenAgeSec==='number' && age >= 300 && typeof actTotalBnb30s==='number' && act30 >= 0.3`（**无 finite**） |
| 24 | crowd_buy_in | 同 id | participation | AO | `finite(crowdWallets30s) && >= 12` |
| 25 | rise_leg_absent | 同 id | entry | AO | `finite(riseLegSec) && riseLegSec === 0 && finite(fallLegSec) && fallLegSec > 0` |
| 26 | spike_end_entry | 同 id | entry | AO | `finite(riseLegTailJumpSharePct) && >= 50` |
| 27 | rise_leg_too_short | 同 id | entry | AO | `finite(riseLegSec) && riseLegSec < 30`（负数/0 均 hit） |
| 28 | rise_leg_start_high | 同 id | entry | AO | `finite(riseLegStartVsFirstPct) && > 30` |
| 29 | tiny_buy_crowd | 同 id | participation | AO | `finite(buyCount60s) && buyCount >= 5 && finite(tinyBuySharePct60s) && share >= 75` |
| 30 | dust_padded_crowd | 同 id | participation | AO | `lastMinBuyStatsAll(snapshot)` 全含尘口径 `n>=5 && tinySharePct>=75` ∧ **`armTinyBuyCrowd(tf).hit === false`**（两臂互补；snapshot 无 capped 守卫；snapshot.ticks 含尘 tick；详见 §2.5.3） |
| 31 | launch_bundle_dom | 同 id | organized | AO | `snapshot.buyDerived.launchSquad.domPct` `typeof === 'number' && >= 30`（**无 finite 守卫（第 6 个）**；`Infinity` 命中，value `捆绑块占开盘买入Infinity%`；数据源 snapshot 非 trendFactors） |
| 32 | dev_unwound | 同 id | participation | AO | `finite(devSelfBuySupplyPct) && selfBuy >= 7.5 && finite(devHoldSupplyPct) && (hold >= selfBuy*0.5 \|\| hold <= 1)`（中间区间 1<hold<50% 放行） |
| 33 | mm_heavy_sell_pressure | 同 id | dumping | AO | `finite(blkNetBuyRatioPct) && < 0 && finite(currentVsLaunchPct) && > 110` |
| 34 | mm_notorious_holder | 同 id | famous | AO | `finite(notoriousWalletCircPct) && >= 10 && finite(notoriousWalletSupplyPct) && >= 10` |
| 35 | mm_giant_buy_block | 同 id | organized | AO | `finite(maxBlockBuyBnb) && >= 3.2` |
| 36 | mm_double_giant_block | 同 id | organized | AO | `finite(top2BlockBuyBnb) && >= 2.6` |
| 37 | mm_big_buyer_dumping | 同 id | dumping | AO | `finite(dumpingBuyerMaxBuyBnb) && > 0 && >= 1.5 && finite(dumpingBuyerLastSellSec) && <= 10`（mb<=0 → hit false 且 trace.maxBuyBnb=null） |
| 38 | prior_buyers_gone | 同 id | participation | AO | `priorBuyersStats(snapshot).reason===null && decent >= 5 && holdPct !== null && holdPct < 25`（holdPct = round2(held/decent*100)，先用舍入值比较；详见 §2.5.2） |
| 39 | mm_pure_pair_share | 同 id | organized | AO | `finite(bundle2WalletBnbSharePct)`；`< 92` 不命中；`>= 92` 命中当且仅当不满足任一豁免：**typical_mm**：**5 键全 finite**（`blockGapLe1Pct16, maxBlockBuyBnb, blockLiquidityCv, blockLiquidityMedBnb, bigBuyersCount`）∧ `blockGapLe1Pct16>=90 ∧ 0.55<=maxBlockBuyBnb<=0.8 ∧ blockLiquidityCv<=0.65 ∧ blockLiquidityMedBnb>=0.4 ∧ bigBuyersCount>=4`；**solo_sell**：4 键全 finite ∧ `singleSellerBlockSellBnb>=0.8 ∧ tradesNetBuyRatioLongWin>=62 ∧ riseSpeed<=1000 ∧ riseLegSec>=2`（`bundle2WalletBnbSharePct` 是外层 arm 门槛，不在豁免键内；typical 先判；exemptBy 留痕；缺任一豁免键=不豁免照拦）（dormant） |
| 40 | mm_fast_block_pull | 同 id | entry | AO | `finite(tradedBlkChg10Pct) && >= 50` |
| 41 | mm_pulse_leg | 同 id | entry | AO | `finite(riseConcentrationPct) && >= 98` |
| 42 | mm_burst_then_dry | 同 id | entry | AO | `finite(maxBlockBuyBnb) && >= 1.41 && finite(postPeakLiqPct) && < 15` |
| 43 | mm_holder_stall | 同 id | participation | AO | `finite(holderTrendMedianUp) && === 0`（严格 0；-0 == 0 为真） |
| 44 | high_hold_peak_dry | 同 id | entry | AO | `finite(postPeakLiqPct)&&<=8 && finite(athVsLaunchPct)&&>=100 && finite(relTrades60s)&&<=15` |
| 45 | high_hold_long_gap | 同 id | liquidity | AO | `finite(maxTickGapSec)&&>=300 && finite(secSinceLastLongTickGap)&&<600` |
| 46 | mm_multi_wallet_bundle | 同 id | participation | AO | `finite(bundle4WalletBuyerSharePct)&&>=60 && finite(bundle4WalletPerWalletMedianBnb)&&<0.14` |
| 47 | high_hold_60s_band | 同 id | entry | AO | `finite(chg60Pct) && (v < -10 \|\| v > 45)`（开带内 [-10,45] 放行；恰线 -10/45 放行） |
| 48 | mm_exact_roundtrip | 同 id | anti_cheat | AO | `finite(exactRoundTripSellSharePct)&&>=85 && finite(crossWalletExactSellCount)&&>=2` |
| 49 | mm_big_block_buy | 同 id | entry | AO | `finite(maxBlockBuyBnb) && >= 2.6` |
| 50 | high_hold_mean180_premium | 同 id | entry | AO | `finite(priceVsMean180Pct) && > 25` |
| 51 | mm_first_block_pump_fade | 同 id | entry | AO | `finite(firstBlockRiseFromLaunchPct)&&>=50 && finite(firstBlockBuyAmountSharePct)&&>=25` |
| 52 | mm_famous_heavy | 同 id | participation | AO | `finite(famousBuySharePct) && >= 12`（dormant） |
| 53 | high_hold_machine_net_buy | 同 id | organized | AO | `finite(machineNetBuy180) && >= 0.149`（dormant） |
| 54 | mm_early_high_ath | 同 id | entry | AO | `finite(athVsFloorPct) && >= 200` |
| 55 | mm_early_low_exact_sell | 同 id | participation | AO | `finite(exactRoundTripSellSharePct) && < 20` |
| 56 | market_newborn_hot | 同 id | liquidity | AO | `finite(marketNewbornCount1h) && >= 98` |
| 57 | high_hold_thin_roundtrip | 同 id | anti_cheat | AO | `finite(share)&&>=60 && finite(cross)&&>=2 && finite(actAvgTradeBnb) && finite(marketAvgTradeBnb10m)&&>0 && actAvg/mktAvg <= 0.1` |
| 58 | high_hold_thin_turnover | 同 id | liquidity | AO | `finite(marketCap)&&>=12 && finite(actTotalBnb60s) && marketCap>0 && vol60/marketCap < 0.03` |
| 59 | high_hold_ma60_deep_fall | 同 id | entry | AO | `finite(priceMa60SlopePct) && < -15` |
| 60 | high_hold_near_peak_high_cap | 同 id | entry | AO | `finite(marketCap)&&>=25 && finite(mcapFromPeakPct)&&<=20` |
| 61 | high_hold_holder_shrink | 同 id | participation | AO | `holderShrinkStats(snapshot)`：`reason===null && (delta <= -5 \|\| (growthPct!==null && growthPct <= -10))`；growthPct=round2(delta/holdersAtHigh*100)；详见 §2.5.4 |
| 62 | mm_thin_main_blocks | 同 id | organized | AO | `finite(waves)&&>=2 && finite(wmw)&&>=8 && finite(wmax)&&<=0.17`（`launchBuyBundleWaves`/`launchBundleWaveMinWallets`/`launchBundleWaveMaxWalletBnb`） |
| 63 | mm_tail_quiet | 同 id | liquidity | AO | `finite(tailBuyBnb6s)&&<=0.99 && finite(prevTickGapBlocks)&&>=5`（`tailBuyBnb4s`/`prevTickGapSec` 仅展示） |
| 64 | mm_low_block_liquidity | 同 id | liquidity | AO | `finite(med)&&med<=0.22` 且 **非豁免**（豁免需 `raw && finite(bcr)&&bcr>=73.9 && finite(big)&&big>=8`；`raw` 本身要求 med finite<=0.22） |
| 65 | mm_micro_bundle_streak | 同 id | organized | AO | `finite(microBundleBlockStreak) && >= 3` |
| 66 | mm_first_block_small_bundle | 同 id | organized | AO | `finite(launchFirstBlockWallets)&&>=4 && finite(firstBlockBuyMaxWalletBnb)&&<=0.17 && finite(firstBlockBuyTotalBnb)&&>=0.49` |
| 67 | mm_uniform_buy_amount | 同 id | organized | AO | `finite(buyAmountCoreRatio)&&<=2.2 && finite(buyAmountCoreCount)&&>=10` |
| 68 | mm_dev_partial_sell | 同 id | participation | AO | `finite(sb)&&sb>=7.5 && finite(h)&&h>=6 && h > sb*0.5 && h <= sb*0.75 + 1e-6`（⚠ sb=7.5 时 h>=6 与 h<=5.625+ε 互斥→最小可命中 sb≈8；retainPct 展示用 `parseFloat((h/sb*100).toFixed(2))`，sb>0 否则 null） |
| 69 | mm_no_buyer_after_first_wave | 同 id | participation | AO | `finite(launchFirstSecondBuyBnb)&&>=1.47 && finite(launchPostFirstSecondMaxWalletBuyBnb)&&<0.21` |
| 70 | mm_recent_block_rise | 同 id | entry | AO | `finite(recentMaxBlockRisePct) && >= 40`（`maxBlockRisePct` 仅展示） |
| 71 | mm_post_peak_dry | 同 id | entry | AO | `finite(postPeakLiqPct) && < 16`（严格 <） |
| 72 | mm_first_big_buy_blocks | 同 id | liquidity | AO | `(finite(tradedBlkCountSinceFirstBigBuy05) && < 5) \|\| (finite(tradedBlkCountSinceFirstBigBuy08) && < 5)`（短路 OR；缺键侧不成立） |
| 73 | mm_first_big_buy_stale | 同 id | entry | AO | `finite(tokenAgeSecSinceFirstBigBuy08) && > 20` |
| 74 | mm_launch_break_big_age | 同 id | entry | AO | `finite(minVsFirstPricePct)&&<0 && finite(tokenAgeSecSinceFirstBigBuy08)&&>11` |
| 75 | mm_holder_recent4_no_growth | 同 id | participation | AO | `finite(holderRecent4BlockNetChange) && <= 0` |
| 76 | mm_holder_fast_drawdown_rebound | 同 id | participation | AO | `finite(holderFastDrawdownHit) && ===1` ∧ `abs>=3` ∧ `dropBlocks<=3` ∧ `recoveryBlocks<=4` ∧ `recoveryMs<=2000` ∧ `reboundJump>=5`（五键全 finite；见 `_test_mm_holder_history_gates`） |
| 77 | high_hold_gap90 | 同 id | liquidity | AO | `finite(maxTickGapAfter20TradesSec)&&>90 && finite(famousLifetimeBuyBnb)&&<1.0`（严格 >90） |
| 78 | high_hold_launch_mcap_dump | 同 id | entry | AO | `finite(mc)&&mc>0 && finite(fp)&&fp>0 && finite(cp)&&cp>0 && finite(earlyReturn)` → `launchMcap=mc*fp/cp`；`hit launchMcap>25 && earlyReturn<0`（展示 `launchMarketCapBnb`） |
| 79 | mm_holder_recent4_weak | 同 id | participation | AO | `finite(holderTrendRecent4RiseCount) && < 2` |
| 80 | mm_top2_bundle_hold_low | 同 id | participation | AO | `finite(top2BundleClusterHoldCircPct)&&<=12 && finite(famousLifetimeBuyBnb)&&<1.0` |
| 81 | mm_machine_net_buy_heavy | 同 id | organized | AO | `finite(machineNetBuy180) && >= 0.45` |
| 82 | mm_early_real_holders_thin | 同 id | participation | AO | `finite(holdersExSybil) && <= 2` |
| 83 | high_hold_sell_tick_heavy | 同 id | participation | AO | `finite(buyCountRatioPct) && <= 56.71` |
| 84 | high_hold_act90_heavy | 同 id | entry | AO | `finite(actTotalBnb90s) && >= 6.7491026058394485` |
| 85 | mm_reg_blk_net_buy_weak | 同 id | dumping | AO | `finite(blkNetBuyRatioPct) && <= 45` |
| 86 | mm_reg_act15s_overheated | 同 id | entry | AO | `finite(actTotalBnb15s) && >= 8.0` |
| 87 | mm_reg_post_gap_buy_thin | 同 id | entry | AO | `finite(legPostGapBuyBnb)&&<=0.594 && finite(legMaxGapSec)&&>0` |
| 88 | mm_early_wave_crowd | 同 id | participation | AO | `finite(launchFirstWaveWallets) && >= 20` |
| 89 | mm_early_first_block_pump | 同 id | entry | AO | `finite(firstBlockRiseFromLaunchPct) && >= 71.84` |
| 90 | mm_early_weak_momentum | 同 id | entry | AO | `finite(earlyReturn) && <= 32.45` |
| 91 | mm_early_never_dipped_floor | 同 id | entry | AO | `finite(launchMinVsFloorPct) && >= 59.83` |
| 92 | mm_early_low_block_net_buy | 同 id | dumping | AO | `finite(blkNetBuyRatioPct) && <= 15.56` |
| 93 | mm_early_holders_crowded | 同 id | participation | AO | `finite(holdersExDust) && >= 24` |
| 94 | high_hold_anchor_whale_buy | 同 id | participation | AO | `finite(anchor15sMaxBuyBnb) && >= 0.2943118412427969` |
| 95 | mm_late_weak_rebound_pit | 同 id | entry | AO | `finite(reboundFromLow5sPct) && <= 14.58` |
| 96 | high_hold_net_buy_negative | 同 id | dumping | AO | `finite(tradesNetBuyRatioLongWin) && <= 15` |
| 97 | mm_early_post_peak_liq_high | 同 id | entry | AO | `finite(postPeakLiqPct) && >= 56.8` |
| 98 | mm_early_micro_bundle_single | 同 id | organized | AO | `finite(microBundleBlockStreak) && >= 1`（dormant） |
| 99 | mm_reg_effective_buyers_thin | 同 id | participation | AO | `finite(bundledEffBuyers300)&&<=14 && finite(buyCount60s)&&>=1` |
| 100 | mm_early_block_liq_uniform | 同 id | liquidity | AO | `finite(blockLiquidityCv) && <= 0.423` |
| 101 | mm_early_first_block_share_high | 同 id | entry | AO | `finite(firstBlockBuyAmountSharePct) && >= 37.62`（dormant） |
| 102 | high_hold_sybil_cluster_overhang | 同 id | participation | AO | `finite(sybilClusterHolderCircPct) && >= 40`（源码线 40；旧文案 18.8/单测 25 已陈旧，见 §11.2） |
| 103 | high_hold_block_liquidity_heavy | 同 id | liquidity | AO | `finite(blockLiquidityMedBnb) && >= 0.1988`（dormant） |
| 104 | high_hold_burst_wave_sell_heavy | 同 id | dumping | AO | `finite(burstWaveSellBnb) && >= 3.02` |
| 105 | mm_early_age_since_first_big_buy_recent | 同 id | entry | AO | `finite(tokenAgeSecSinceFirstBigBuy05) && <= 3.8` |
| 106 | mm_early_same_wallet_roundtrip | 同 id | participation | AO | `finite(share)&&share>=60 && finite(cross)&&cross>=0 && cross<=0`（等价 finite cross===0） |
| 107 | mm_early_huge_block_buy | 同 id | entry | AO | `finite(maxBlockBuyBnb) && >=2.42` ∧ 非豁免；豁免需 `huge && finite(med)&&med>=0.83 && finite(cv)&&cv<=0.72`；cv/med 缺→不豁免照拦 |
| 108 | mm_small_bundle_share_high | 同 id | participation | AO | `finite(smallBundle5WalletBuyerSharePct) && >60`（严格 >）∧ 非豁免；豁免需 `finite(maxSingleBuyTickBnb)&&>=0.5 && finite(top1HolderCircPct)&&<=20`；豁免键缺→不豁免 |
| 109 | mm_post_peak_small_buy_dominant | 同 id | entry | AO | `finite(pl)&&pl<27 && finite(sb)&&sb>=20 && finite(sc)&&sc>=70`（`postPeakLiqPct`/`postPeakSmallBuyShareBnbPct`/`postPeakSmallBuyShareCntPct`） |
| 110 | epr_gmgn_crowd_high | 同 id | participation | AO | `finite(gmgnUserPct) && >= 75` |
| 111 | epr_launch_below_140 | 同 id | entry | AO | `finite(currentVsLaunchPct) && < 140` |
| 112 | epr_launch_above_240 | 同 id | entry | AO | `finite(currentVsLaunchPct) && > 240` |
| 113 | epr_lifetime_volume_high | 同 id | liquidity | AO | `finite(lifetimeTradeVolumeBnb) && >= 30` |
| 114 | epr_first_block_pump | 同 id | entry | AO | `finite(firstBlockRiseFromLaunchPct) && >= 150` |
| 115 | mm_reg_launch_bundle_cluster_dom | 同 id | organized | AO | `finite(launchBundleClusterSharePct) && >= 25.2` |
| 116 | high_hold_launch_big_buy_thin | 同 id | participation | AO | `finite(launchBigBuyBnb) && <= 1.01` |
| 117 | high_hold_rise_concentration_low | 同 id | entry | AO | `finite(riseConcentrationEndPct) && <= 50.1` |
| 118 | hmct_sybil_cluster_thin | 同 id | participation | AO | `finite(sybilClusterHolderCircPct)&&sy<=0` ∧ `finite(holdersExSybil)` ∧ `finite(holders)` ∧ (`hes < holders` \|\| (`finite(buyVolumeBnbExSybil) && bv > 0`))；hit 需 sy/hes/holders 全 finite；`buyVolumeBnbExSybil` 可替代证据 |
| 119 | hmct_chg30_overextended | 同 id | entry | AO | `finite(chg30Pct) && >= 211.5` |

**门行/臂函数双源核对（Node 实测）**：`buildFactorGates` 里 25 个门行**直接**从 `parts.trendFactors` 读键按同式重算 hit（不读 `parts.<arm>` 结果），其余 94 行用 `parts.<arm>`（含 snapshot 臂）或常规 parts 结果。25 个直读行：`quiet_hold_post_bigbuy_churn_high, quiet_hold_mcap_low, quiet_hold_top2_concentrated, hhr_weak_rebound_low, organic_max_block_buy_wallets_low, hhr_price_vs_mean180_low, hmct_holders_ex_dust_low, organic_dev_selfbuy_high, confirm_age_stale, epr_rebound_chase_5s_high, mm_late_shape_broken, mm_late_no_pit_drop, epr_abs_max_block_buy_wallets_low, epr_abs_mcap_from_peak_high, epr_abs_fall_stale, mm_early_fall_leg_stale, mm_early_sellpoint_famous_sell_high, epr_gmgn_crowd_high, epr_launch_below_140, epr_launch_above_240, epr_lifetime_volume_high, epr_first_block_pump, high_hold_launch_big_buy_thin, high_hold_rise_concentration_low, hmct_chg30_overextended`。当前双源公式逐字等价（阈值相同、finite 守卫相同）——**Rust 端应由单一常量/单一判据生成臂判定与门行，不得保留双源漂移风险**（但输出必须与当前 JS 逐位一致；变更须同步单测/对拍）。

### 2.5 特殊纯函数/快照统计臂精确契约

#### 2.5.1 `judgeFamousDanger(snapshot)` 与 `fam_holding`（FP3 两法）

- 输入：`bd = snapshot.buyDerived || {}`、`cd = snapshot.cheatDerived || {}`、`ft = bd.famousTraces`。
- `!ft || !Array.isArray(ft.wallets) || ft.wallets.length === 0` → `{hit:0, branch: ft ? 'no_famous' : 'roster_missing', reason:null, trace:{groupBuyPct: (ft && ft.groupBuyPct !== undefined) ? ft.groupBuyPct : null}}`。（`ft` 为 `{}` 无 wallets 数组也算 `no_famous`。）
- 否则：
  - `groupBuy = typeof ft.groupBuyBnb==='number' ? ft.groupBuyBnb : 0`；`groupSell` 同；`soldRatio = groupBuy > 0 ? groupSell/groupBuy : null`。
  - `trace = {groupBuyPct: typeof ft.groupBuyPct==='number'? ft.groupBuyPct:null, soldRatio: soldRatio!==null ? +(soldRatio.toFixed(3)) : null, totalBuyBnb: typeof cd.totalBuyBnb==='number'? cd.totalBuyBnb:null, chg30Pct: typeof bd.chg30Pct==='number'? bd.chg30Pct:null, presenceNetBnb: typeof ft.presenceNetBnb==='number'? ft.presenceNetBnb:null, wallets: ft.wallets.length}`。
  - 仅当 `soldRatio !== null && soldRatio < 0.70`：
    - 若 `trace.totalBuyBnb !== null && trace.totalBuyBnb < 2`（常量 `FAM_THIN_TOTAL_BUY_BNB=2`；注释「<3」陈旧）：
      - `fb = typeof ft.famousFollowBnb==='number' ? ft.famousFollowBnb : null`；`followExempt = fb !== null && fb >= 0.05 && fb < 0.2`（常量 `FAM_THIN_FOLLOW_EXEMPT_MIN_BNB=0.05` / `MAX=0.2`；恰 0.2 不豁免）。
      - 不豁免 → `hit:1, branch:'fam_holding_thin', reason:'fam_holding_thin', trace:{...trace, famousFollowBnb:fb, followExempt:false}`。
      - 豁免 → `hit:0, branch:'fam_holding_thin_exempt_follow', reason:null, trace:{...trace, famousFollowBnb:fb, followExempt:true}`。
    - 否则若 `trace.chg30Pct !== null && trace.chg30Pct < -15`（`FAM_DUMPING_CHG30_PCT=-15`，严格 <）→ `hit:1, branch:'fam_holding_dumping', reason:'fam_holding_dumping', trace`。
    - 否则落到 `fam_clear`。
  - 默认 `hit:0, branch:'fam_clear', reason:null, trace`。
- **实测边界**：thin hit `{groupBuyBnb:1,groupSellBnb:0.69,totalBuyBnb:1.99}`；follow 0.05 豁免、0.2 不豁免；dumping `chg30=-15.01` hit、`-15` 不 hit；`soldRatio=0.70` → clear。注意 thin 分支优先于 dumping；若 totalBuyBnb null 直接跳过 thin 判 dumping。

#### 2.5.2 `priorBuyersStats(snapshot)` / `armPriorBuyersGone(snapshot)`（prior_buyers_gone）

- `ticks = Array.isArray(snapshot.ticks) ? snapshot.ticks : []`；空快照/无 tick/`snapshot.capped===true` 返回全 null + reason（`'capped'` / `'no_ticks'` / `'anchor_missing'` / `'tok_missing'`）。
- `tEnd` = ticks 中 `Number.isFinite(t.dt)` 的**最大值**；无 → `anchor_missing`。
- `cut = tEnd - 3`（`PRIOR_BUYERS_GONE_TRIGGER_SKIP_SEC=3`）；只处理 `Number.isFinite(t.dt) && t.dt <= cut` 的行（`dt===cut` 计入；窗口后 3 秒的行不计买家、也不减净持仓）。
- 行金额 `b=Number(t.bnb)`：非有限或 `<=0` 跳过；`b < 0.001`（`PRIOR_BUYERS_GONE_DUST_BNB=0.001`）跳过（买卖都跳过，尘行 token 缺失不判 tok_missing）。
- 对未跳过行：`tk=Number(t.tok)`；若 `!(tk>0)` → **立即返回** `_priorBuyersEmpty('tok_missing')`（整臂 fail-open；`tok` 缺失/0/负/NaN 任何一行都使整臂不可评，即使该行是卖单）。
- 钱包 `w = t.se || t.tr`；falsy 跳过（钱包未知行不计入总量）。**键用原样字符串（不 lower-case）**（snapshot `se`/`tr` 已是 lower-case；直调测试须注意）。
- `side === 'BUY'` → `tok+=tk, buy+=b, buyBnb+=b`；否则（任意非 `'BUY'`）→ `tok-=tk, sellBnb+=b`。
- 统计：遍历 net.values()：`buy>0` 才计 `buyers++`；若 `buy >= 0.03`（`PRIOR_BUYERS_GONE_DECENT_BNB`）→ `decent++`，且 `tok > 0` → `held++`。
- 返回 `{decent, held, holdPct: decent>0 ? Number(((held/decent)*100).toFixed(2)) : null, buyers, buyBnb: Number(buyBnb.toFixed(4)), sellBnb: Number(sellBnb.toFixed(4)), reason: null}`。
- `armPriorBuyersGone` hit = `st.reason===null && st.decent >= 5 && st.holdPct !== null && st.holdPct < 25`（`MIN_WALLETS=5`, `MAX_HOLD_PCT=25`；**用舍入后的 holdPct 比较**）。
- 实测：`decent=4` 不命中、5 全走 0% 命中；`5 剩1=20%` 命中、`4 剩1=25%` 不命中、`21 剩5=23.81%` 命中；`capped` 不命中；空 tick（`ticks:[{}]`，无 dt）→ `{reason:'anchor_missing', decent:null, ...}` 不命中（有 dt 但无合格买入 → `decent:0, reason:null` 不命中）。门行 value：有 decent 时 `买点前像样买家${decent}个 仍持有${held}个（${d(holdPct!=null ? Number(holdPct.toFixed(1)) : null, '%')}）｜买过${buyers}个钱包 买${buyBnb}B 卖${sellBnb}B`（`d` 缺失输出 `-`；实测 5/1→`（20%）`、4/1→`（25%）`、21/5→`（23.8%）`、5/5→`（100%）`、5/0→`（0%）`）；否则 `买点前像样买家 —（${pg && pg.reason ? pg.reason : '未评估'}）`。

#### 2.5.3 `lastMinBuyStatsAll(snapshot)` / `armDustPaddedCrowd(tf, snapshot)`

- `lastMinBuyStatsAll`：`ticks = snapshot && Array.isArray(snapshot.ticks) ? snapshot.ticks : []`；`tEnd` = 所有 `dt` 非 null/undefined 的 tick 最大 `dt`（**含卖单、不要求 finite**；NaN 会污染比较但照代码）；无 → `null`。
- 窗 `t.dt > tEnd - 60 && t.dt <= tEnd`（**下界 exclusive、上界 inclusive**；整数秒）。仅 `side==='BUY'`；`b=Number(t.bnb)` 必须 finite 且 `>0`，否则跳过；`n++`；`b < 0.049` → `tinyN++`；`b < 0.0029` → `dustN++`（尘单是 tiny 子集；`b===0.049` 不算 tiny；`b===0.0029` 不算 dust）。
- 返回 `{n, tinyN, tinySharePct: n>0 ? parseFloat((tinyN/n*100).toFixed(2)) : null, dustN}`。
- `armDustPaddedCrowd`：`base = armTinyBuyCrowd(tf)`；`st = lastMinBuyStatsAll(snapshot)`；`allHit = !!st && st.n>=5 && st.tinySharePct!==null && st.tinySharePct>=75`；返回 `{hit: allHit && !base.hit, baseHit, allN, tinyAllN, tinyShareAllPct, dustN, baseBuyCount, baseTinySharePct}`。
- 互补不变式：两臂不同时命中；并集 = 含尘口径判定（基数窗口口径差 1 秒边界：FA 键窗 `[now-60000ms,∞)` vs 快照窗 `(tEnd-60, tEnd]`，已知留档 `_test_dust_padded_crowd_arm` E4）。
- 注意：`lastMinBuyStatsAll` **不检查 snapshot.capped**；空快照/无 tick → null → hit false。

#### 2.5.4 `holderShrinkStats(snapshot)` / `armHighHoldHolderShrink(snapshot)`

- 空/非数组 → `{holdersAtHigh:null,holdersNow:null,delta:null,growthPct:null,peakDt:null,reason:'no_ticks'}`；`capped===true` → reason `'capped'`；空 ticks → `no_ticks`。
- 第一遍找峰：跳过 `t` 假值、`Number(t.bnb)` 非 finite 或 `< 0.001`（`HIGH_HOLD_HOLDER_SHRINK_DUST_BNB`）；对剩余行若 `t.dt` 非 finite → 返回 `dt_missing`；价格 `p=Number(t.priceBnb)`，`t.outlier===true` 或 `!(finite(p)&&p>0)` 跳过；`p > maxPrice` 更新 `maxPrice/peakDt`（严格大于，并列保留最早）；无峰 → `no_price`。
- 第二遍计数：跳过 `t` 假值、`Number(t.bnb)` 非 finite 或 `<=0`、`<0.001`；`tk=Number(t.tok)` 非 finite 或 `<=0` → 返回 `tok_missing`；`rawW=t.wallet || t.se || t.tr` 假 → 返回 `wallet_missing`；`w=String(rawW).toLowerCase()`；`net[w] += (t.side==='BUY' ? tk : -tk)`；按 `prev<=0 && cur>0` → count++，`prev>0 && cur<=0` → count--；若 `t.dt <= peakDt` 更新 `holdersAtHigh = count`（在每次净持仓变化后比较）。`holdersNow = count`；`holdersAtHigh===null` → 置 0。
- `delta=holdersNow - holdersAtHigh`；`growthPct = holdersAtHigh>0 ? parseFloat(((delta/holdersAtHigh)*100).toFixed(2)) : null`。
- 返回 `{holdersAtHigh, holdersNow, delta, growthPct, peakDt, reason:null}`。
- `armHighHoldHolderShrink` hit = `reason===null && (delta <= -5 || (growthPct !== null && growthPct <= -10))`（`MIN_DELTA=-5`, `MIN_GROWTH_PCT=-10`；用舍入 growthPct 比较）。
- 实测：5 钱包 + 第6钱包（dt=10，price=2 峰）后 5 钱包全卖（dt=11）→ `{holdersAtHigh:6,holdersNow:1,delta:-5,growthPct:-83.33,peakDt:10,reason:null}` → hit；门行 value `峰值秒持币 6 → 现 1（Δ-5 / -83.33%）`，缺证据 `—（no_price）`。

#### 2.5.5 保留导出旧判据（非门链；Rust 仍应迁以保脚本/对拍）

- `judgeMaliciousDump(bd)`（`bd=snapshot.buyDerived`）：
  - `!bd` → `{hit:false, branch:null, exempt:null, trace:全null}`。
  - `d1=bd.dumpBlock`, `d2=bd.dump2Block`。
  - `followKindOf(row)`：`ratio=fin(row.followBuyRatio)`；`ratio!==null` → `ratio < 0.5 ? 'ratio' : null`；否则 `sec=fin(row.secToAnchor)`，若 `sec!==null && sec < 10` 则 `buy=fin(followBuyBnb), sell=fin(sellBnb)`，任一 null 或 `sell<=0` → null，否则 `buy/sell < 0.30 ? 'anchor' : null`；否则 null。
  - `assess(row)`：缺 row → null；`sell/drop/sellers` 全 finite 否则 null；`followKind===null` → null；`legs = sell>=0.5 && drop<=-10 && sellers>=4`；`top=fin(topSellerPct)`；`whale = sell>=1.0 && top!==null && top>=30`；`legs||whale` 才有效；`kind = whale&&!legs ? 'whale' : whale ? 'legs_whale' : 'legs'`。
  - 两行都不有效 → hit false。
  - 豁免：`tv=fin(bd.totalVolumeBnb)`；`r1=fin(d1?.followBuyRatio), r2=fin(d2?.followBuyRatio)`；`hasDumpRow=!!d1||!!d2`；`obsBlocked=hasDumpRow && r1===null && r2===null`；若 `tv!==null && tv>=20 && !obsBlocked` → `{hit:false,branch:null,exempt:'dump_total_volume',trace:{...trace,totalVolumeBnb:tv}}`。
  - 命中：`row=a2?d2:d1`；`branch = `${a2?'pair':'single'}_${kind}${followKind==='anchor'?'_anchor':''}``；hit true；trace `{row: a2?'pair':'single', sellBnb, dropPct, sellers, followBuyRatio, followBuyBnb, secToAnchor, topSellerPct, followKind}`。
  - 实测：`sell 0.5/drop -10/sellers 4/ratio 0.49` → `single_legs`；ratio 0.5 → no hit；whale anchor `sell1/topSellerPct30/followBuyBnb0.29/sec9.9` → `single_whale_anchor`；`secToAnchor=10` → no hit；`totalVolumeBnb=20` → exempt；贴锚（两行 ratio null/缺）豁免失效。
- `judgeCrashNumeric(bd)`：
  - `!bd` → hit false branch null；读 `act=bd.activity||{}`。
  - `chg5>0 && unrecovered > -20` → hit false `rebound_kit`（`recentDip5UnrecoveredPct`）。
  - `momentum = chg5<=-10 && chg10!==null && |chg5-chg10|<=5`；`riseLeg = swingRiseSec>=60 && swingRisePct>=20`；`swing = riseLeg && secSinceSwingHigh<=60 && currentVsSwingHighPct<=-25`；`wave = riseLeg && recentDip5Pct<=-15 && recentDip5SecAgo<=30 && unrecovered<=-20`；任一 → hit true branch momentum/swing/wave_aftermath（优先级 momentum>swing>wave）。
  - `dipDeep = recentDip5Pct<=-18 && recentDip5SecAgo<=30`；`tailBuyPresent = nearTail10BuyN>=3 && nearTail10BuyBnb>=0.1`（需非 null）。dipDeep：若 tailBuyPresent → false `arm_b_buyforce`；若 unrecovered<=-20 → true `arm_b`；否则 false `arm_b_pass`。
  - `chg5 < 0`：`w120=bd.win?.[120]||{}`；`nearSwap = w120Buy>=0.5 && w120Max>=0.19`；若 !nearSwap：`tailBuyDead = nearTail10BuyBnb!==null && <0.1`；`tail5Dead = nearTail5BuyN === 0`；`tailSellStrong = nearTail10SellBnb!==null && >=0.4`；`tailArm=(tailBuyDead||tail5Dead)&&tailSellStrong`；`nearBuyDead = w120Buy!==null && (w120Buy===0 || (w120Max!==null && w120Max<0.19)) && w120Sell!==null && w120Sell>=0.4`；任一 → true `arm_a`。
  - 其余 false `pass`。注意 trace 的 `win120*` 仅在 `chg5<0` 分支写入（其余时 null）。
- `judgeCrashForm(bd)`（旧 FP48；现仅导出+测试）：
  - 读 `chg5,chg30,currentVsAthPct,nearMaxDn5Pct,curVsMinGapPct,recentDip5Pct`（`fin`），`act=bd?.activity||{}`，`nearTail10BuyN`/`nearTail10SellBnb`。
  - `!bd` → false `no_snapshot`；`chg5/dip5/tailBuyN/tailSellBnb` 任一 null → false `anchors_missing`。
  - `hint = (vsAth!==null&&<=-25) || (chg30!==null&&<=-25) || (nearDn5!==null&&<=-15) || (minGap!==null&&<=2)`；无 → `no_hint`。
  - `chg5 > -1.5` → `rebounding`；`tailBuyN > 0` → `turnover_present`；`!(tailSellBnb > 0)` → `no_sell`；否则 hit true `crash_form`。
  - 常量 `CRASHFORM_VS_ATH_MAX=-25, CHG30_MAX=-25, NEAR_DN5_MAX=-15, MIN_GAP_MAX=2, CHG5_MAX=-1.5, TAIL_BUY_N_MAX=0`。
- `burstContextBackgroundCold(cd)`：若 `cd.burstPreSegBnbPerMin` 或 `cd.burstPreSegTicksPerMin` 非 number → false；否则 `bnbPerMin < 0.5 && ticksPerMin < 6`（两常量 `BURST_CONTEXT_PRESEG_MIN_BNB=0.5`, `..._TICKS=6`）。**无 cd 空守卫**（cd null/undefined 会 TypeError）；FP 门链当前不调用。

### 2.6 门行（buildFactorGates）输出契约与文案

- **顺序**：`gates` 数组顺序=buildFactorGates 中的 push 顺序（=§2.4 表行序），与 `GATE_ARM_CODES` 对象键序**仅局部不同**：行序中 `fam_holding`、`holder_trend_loss` 位于第 18、19 位（在 17 个新显式臂之后、`wash_wallet`/`split_buy`/`gap_split`/`late_reheat`/`crowd_buy_in` 之前），而 registry 键序中 `crowd_buy_in` 在 index 17、`fam_holding` 18、`wash_wallet` 19、`holder_trend_loss` 20、`split_buy` 21、`gap_split` 22、`late_reheat` 23。其余顺序一致。**两处顺序都必须逐位保留**（`gates` 行序影响 `rawHits` 序；registry 键序影响测试/矩阵序列化）。两份顺序的 sha256 锚见 §10。
- 每行键：`category,id,label,value,line,hit,code,activated,blocked,source:'gate',group:'fp'`（多码门另在 `hit` 后临时有 `hitCode`，finalize 后移除）。
- `category` 来自 `factorGateCategory(row.id)`（`FACTOR_GATE_CATEGORY_BY_ID`）；9 类顺序：`participation`（参与结构）/ `organized`（组织性协同）/ `anti_cheat`（反作弊识别）/ `dumping`（砸盘出货）/ `liquidity`（活跃度流动性）/ `entry`（点位形态）/ `famous`（famous / 聪明钱行为）/ `pathway`（通路）/ `trend`（上涨趋势，当前无行）。
- `FACTOR_GATE_CATEGORY_BY_ID` 152 键 = 119 门 + 33 非门键：
  `pvp, big_buy_defer, holder_scatter, launch_squad, even_split_crew, oversell_residual, arb_bot_holdings, cd405, stuffing_gate (organized), cheat_factor (organized), top2_extreme, cd400, dump_pair, tail_no_buyer, lifecycle_sell, act_idle, act_dust, act_near_dead, tail_activity, launch_fail_dead, burst_weak, lifecycle_burst, af_act_level (liquidity), tail_dip_knife, malicious_dump, crash_numeric, crash_form (entry), fam_harvest, fam_low_exit, fam_early_flip, fam_dom_fall, stall_restart (pathway), tpa_position (participation)`（其余历史键为 `entry`/`dumping`/`liquidity`/`famous`/`participation`/`organized` 等，见 fixture 精确快照；`FACTOR_GATE_CATEGORY_BY_ID` 键序与 hash 锁 §10）。
- `value` 类型：119 行中 **7 行** `value` 直接是 `number|null`（`epr_gmgn_crowd_high, epr_launch_below_140, epr_launch_above_240, epr_lifetime_volume_high, epr_first_block_pump, high_hold_rise_concentration_low, hmct_chg30_overextended`）；其余为 string（缺失值用 `—`/`-` 文案，具体模板以 JS 为准，见 `_test_factor_gate_categories` B11）。`hit` 恒 boolean；`line` 恒 string（中文判据/阈值说明，含模板插值）。
- 数字格式化：`d(v, unit)` = `v===null||undefined ? '-' : `${v}${unit}``；大量行用 `Number(x.toFixed(1/2))` 去除尾零、`Number((ratio*100).toFixed(1))` 等；一律用 `jsnum::to_fixed` / `number_to_string` 复刻（不得用 `format!` 默认浮点格式）。
- 门行模板（119 行 label/value/line）必须逐字对拍；建议 fixture 录制**未裁剪模式**断言下 `evaluateFactorPreBuy` 的完整 `gates`（含所有 value/line 占位文案）与多组命中快照的 value 数值渲染。JS label 全 119 唯一（已测）。
- T447 裁剪：`evaluateFactorPreBuy` 恒先调 `buildFactorGates` 生成全部 119 行（含 25 个直读 trendFactors 双源的判据/文案渲染），再按 `pruneInactive` 过滤：`pruneInactive=true` 时输出只保留 `activated===true` 行；未激活显式臂函数不执行（`evalArm → SKIP_ARM`，直读行 build 时仍算但输出被滤）；趋势行已不存在；`summary.valueGates` 恒 0（无 hit=null 行）。

### 2.7 边界与反例清单（Node 实测 + 既有单测锚）

以下均为本地零 DB 探针实测（`evaluateFactorPreBuy(clean(), {armAllow:[code], pruneInactiveArms:true, trendFactors})`；`clean` 快照= `{ticks:[{dt:400}],wallets:[{maxBuyBnb:0.2994}],buyDerived:{activity:{nearTail10BuyN:3,nearTail10SellBnb:0.2}},cheatDerived:{}}`）：

| 臂 | 边界用例 → 结果（命中→reason=code；不命中→pass） |
|---|---|
| wash_wallet_cluster | `(80,6)`→不中；`(80.0001,6)`→中；`(81,5)`→不中；`(81,6)`→中 |
| split_buy_mid | `0.3`→中；`0.9999`→中；`1`→不中；`0.2999`→不中 |
| gap_split_shape | `(95,90,400)`→不中（严格 >400）；`400.01`→中 |
| late_reheat | `(300,0.3)`→中；`(299,0.3)`→不中；`(300,0.2999)`→不中 |
| crowd_buy_in | `12`→中；`11.999`→不中 |
| rise_leg_absent | `rise0/fall0.1`→中；`rise0/fall0`→不中；`rise0.1/fall0.1`→不中 |
| spike_end_entry | `50`→中；`49.99`→不中 |
| rise_leg_too_short | `29.99`→中；`30`→不中 |
| rise_leg_start_high | `30.01`→中；`30`→不中 |
| tiny_buy_crowd | `(5,75)`→中；`(4,75)`不中；`(5,74.99)`不中 |
| dev_unwound | `sb7.5/h3.75`→中；`sb7.5/h1`→中（绝对尘线）；`h1.01`不中；`h3.74`不中；`sb7.49/h4`不中 |
| mm_heavy_sell_pressure | `(-0.01,110.01)`→中；`(0,111)`不中；`(-1,110)`不中 |
| mm_notorious_holder | `(10,10)`→中；`(9.99,10)`不中 |
| mm_giant_buy_block | `3.2`→中；`3.1999`不中；`Infinity`不中（finite 守卫）；`"3.2"`不中 |
| mm_double_giant_block | `2.6`→中；`2.5999`不中 |
| mm_thin_main_blocks | `(2,8,0.17)`→中；`maxWallet0.1701`不中 |
| mm_tail_quiet | `(0.99,5)`→中；`0.991`不中；`gap4`不中 |
| mm_low_block_liquidity | `med0.22`→中；`med0.22+bcr73.9+big8`→不中（豁免）；`bcr73.8`→中 |
| mm_micro_bundle_streak | `3`→中；`2.99`不中 |
| mm_uniform_buy_amount | `(2.2,10)`→中；`2.21`不中；`count9`不中 |
| mm_dev_partial_sell | `sb7.5,h6`不中；`sb8,h6`中；`sb10,h7.5`中；`sb10,h5.0001`不中；`h5.625`= 恰 50% 不中（严格 >） |
| mm_no_buyer_after_first_wave | `(1.47,0.2099)`→中；`0.21`不中 |
| mm_recent_block_rise | `40`→中；`39.99`不中 |
| mm_post_peak_dry | `15.99`→中；`16`不中 |
| mm_first_big_buy_blocks | `n05=4`中；`n08=4`中；`两者5`不中 |
| mm_first_big_buy_stale | `20.01`中；`20`不中 |
| mm_launch_break_big_age | `(-0.01,11.01)`中；`(0,12)`不中 |
| mm_holder_recent4_no_growth | `0`中；`0.01`不中 |
| mm_holder_fast_drawdown_rebound | `hit=1` 且五键恰线 `(abs=3,dropBlocks=3,recoveryBlocks=4,recoveryMs=2000,reboundJump=5)`→中；hit=0→不中；任一阈值越界/缺键/非有限→不中（`_test_mm_holder_history_gates`） |
| mm_holder_recent4_weak | `1`中；`2`不中 |
| mm_multi_wallet_bundle | `(60,0.1399)`中；`med0.14`不中 |
| mm_exact_roundtrip | `(85,2)`中；`cross1`不中 |
| mm_big_block_buy | `2.6`中；`2.599`不中 |
| mm_pure_pair_share | `share92`中（无豁免键）；typical 豁免全过→不中；solo 豁免全过→不中；`share91.99`不中 |
| mm_fast_block_pull | `50`中；`49.99`不中 |
| mm_pulse_leg | `98`中；`97.99`不中 |
| mm_burst_then_dry | `(1.41,14.99)`中；`15`不中；`mb1.409`不中 |
| mm_holder_stall | `0`中；`0.01`不中 |
| mm_top2_bundle_hold_low | `(12,0.99)`中；`famous1.0`不中；`top2 12.01`不中 |
| mm_machine_net_buy_heavy | `0.45`中；`0.449`不中 |
| mm_early_real_holders_thin | `2`中；`2.01`不中 |
| mm_early_high_ath | `200`中；`199.99`不中 |
| mm_early_low_exact_sell | `19.99`中；`20`不中 |
| mm_early_same_wallet_roundtrip | `(60,0)`中；`(60,1)`不中 |
| mm_early_huge_block_buy | `mb2.42`中；`+med0.83+cv0.72`不中（豁免）；`med0.82`中 |
| mm_small_bundle_share_high | `share60.01`中；`60`不中；`61+single0.5+top1 20`不中（豁免）；`single0.49`中 |
| mm_post_peak_small_buy_dominant | `(26.99,20,70)`中；`pl27`不中 |
| mm_reg_blk_net_buy_weak | `45`中；`45.01`不中 |
| mm_reg_act15s_overheated | `8`中；`7.99`不中 |
| mm_reg_post_gap_buy_thin | `(0.594,gap0.01)`中；`gap0`不中；`buy0.595`不中 |
| high_hold_peak_dry | `(8,100,15)`中；`8.01`不中 |
| high_hold_long_gap | `(300,599.99)`中；`rec600`不中 |
| high_hold_60s_band | `-10.01`中；`-10`不中；`45`不中；`45.01`中 |
| high_hold_mean180_premium | `25.01`中；`25`不中 |
| high_hold_machine_net_buy | `0.149`中；`0.1489`不中 |
| high_hold_thin_roundtrip | `(60,2,0.1,1)`中；`avg0.101`不中 |
| high_hold_thin_turnover | `(mc12,vol0.3599)`中（换手 2.999%）；`vol0.36`恰好 3%→不中；`mc11.99`不中 |
| high_hold_ma60_deep_fall | `-15.01`中；`-15`不中 |
| high_hold_near_peak_high_cap | `(25,20)`中；`20.01`不中 |
| high_hold_sell_tick_heavy | `56.71`中；`56.72`不中 |
| high_hold_act90_heavy | `6.7491026058394485`中；`6.749`不中 |
| high_hold_net_buy_negative | `15`中；`15.01`不中 |
| high_hold_anchor_whale_buy | `0.2943118412427969`中；`0.2943`不中 |
| high_hold_launch_big_buy_thin | `1.01`中；`1.0101`不中 |
| high_hold_rise_concentration_low | `50.1`中；`50.11`不中 |
| high_hold_sybil_cluster_overhang | `40`中；`39.99`不中 |
| high_hold_block_liquidity_heavy | `0.1988`中；`0.1987`不中 |
| high_hold_burst_wave_sell_heavy | `3.02`中；`3.019`不中 |
| high_hold_gap90 | `(90.01,0.99)`中；`gap90`不中；`famous1.0`不中 |
| high_hold_launch_mcap_dump | `mc25/fp1/cp0.99/er-0.1`中；`cp1.01`不中 |
| epr_gmgn_crowd_high | `75`中；`74.99`不中 |
| epr_launch_below_140 | `139.99`中；`140`不中 |
| epr_launch_above_240 | `240.01`中；`240`不中 |
| epr_lifetime_volume_high | `30`中；`29.99`不中 |
| epr_first_block_pump | `150`中；`149.99`不中 |
| epr_rebound_chase_5s_high | `20`中；`19.99`不中 |
| epr_abs_max_block_buy_wallets_low | `5`中；`5.01`不中 |
| epr_abs_mcap_from_peak_high | `40`中；`39.99`不中 |
| epr_abs_fall_stale | `9`中；`8.99`不中 |
| mm_early_fall_leg_stale | `0.55`中；`0.549`不中 |
| mm_early_sellpoint_famous_sell_high | `0.7951`中；`0.795`不中 |
| hmct_sybil_cluster_thin | `(sy0,hes1,h2)`中；`(sy0,hes2,h2)`不中（无 bv 证据）；`(sy0,hes2,h2,bv0.1)`中 |
| hmct_chg30_overextended | `211.5`中；`211.49`不中 |
| hmct_holders_ex_dust_low | `21`中；`21.01`不中 |
| organic_dev_selfbuy_high | `7.5`中；`7.49`不中 |
| organic_max_block_buy_wallets_low | `4`中；`4.01`不中 |
| confirm_age_stale | `8`中；`7.99`不中 |
| mm_late_shape_broken | `5`中；`4.99`不中 |
| mm_late_no_pit_drop | `5`中；`5.01`不中 |
| quiet_hold_post_bigbuy_churn_high | `0.33`中；`0.329`不中 |
| quiet_hold_mcap_low | `15`中；`15.01`不中 |
| quiet_hold_top2_concentrated | `20`中；`19.99`不中 |
| hhr_weak_rebound_low | `7`中；`7.01`不中 |
| hhr_price_vs_mean180_low | `1.56`中；`1.57`不中 |
| market_newborn_hot | `98`中；`97.99`不中 |
| mm_reg_launch_bundle_cluster_dom | `25.2`中；`25.19`不中 |
| mm_early_wave_crowd | `20`中；`19.99`不中 |
| mm_early_first_block_pump | `71.84`中；`71.83`不中 |
| mm_early_weak_momentum | `32.45`中；`32.46`不中 |
| mm_early_never_dipped_floor | `59.83`中；`59.82`不中 |
| mm_early_low_block_net_buy | `15.56`中；`15.57`不中 |
| mm_early_holders_crowded | `24`中；`23.99`不中 |
| mm_late_weak_rebound_pit | `14.58`中；`14.59`不中 |
| mm_early_post_peak_liq_high | `56.8`中；`56.79`不中 |
| mm_early_micro_bundle_single | `1`中；`0.99`不中 |
| mm_reg_effective_buyers_thin | `(14,1)`中；`buyCount0`不中 |
| mm_early_block_liq_uniform | `0.423`中；`0.4231`不中 |
| mm_early_first_block_share_high | `37.62`中；`37.61`不中 |
| mm_early_age_since_first_big_buy_recent | `3.8`中；`3.81`不中 |
| mm_first_block_small_bundle | `(4,0.17,0.49)`中；`max0.171`不中 |
| mm_first_block_pump_fade | `(50,25)`中；`rise49.99`不中 |
| mm_famous_heavy | `12`中；`11.99`不中 |
| mm_big_buyer_dumping | `(1.5,10)`中；`(1.5,10.01)`不中 |
| fam_holding / holder_trend_loss / prior / dust / holderShrink / retained judges | 见 §2.5 实测 |

**fuzz 建议**：对 `evaluateFactorPreBuy` 做固定种子随机快照 × 4 policy（同 `_test_gate_layer` A 段），比较 `pass/reason/arms/gates（逐键、逐序）/rawHits`；特别 fuzz `opts` 组合（allow/add/exempt/armClass/prune 全排列）与 factor 值域含 `null/0/±1e-9/±阈值/±inf/NaN/字符串/缺键`；对快照统计函数 fuzz 随机 tick 序列（含无序 dt、同秒、dust、outlier、缺字段）。

---

## 3. `factor-responders.js` 规格

### 3.1 常量与 model 标记

- `CHEAT_FACTOR_VERSION='CF1'`、`ACT_FRONT_FACTOR_VERSION='AF3'`、`BUY_POINT_FACTOR_VERSION='BPF3'`。
- `factorModel(version) => `factor@${version}``（`factor@CF1` / `factor@AF3` / `factor@BPF3`）。

### 3.2 `buildFactorObservation(levels = {}, anchors = null)`

- 顶层 `lv = levels || {}`。
- 返回键序：`phenomena` → `extLevels` → `activityLevel` → `bundledDominance` → `anchors`。
- `phenomena`：按 `PHENOMENON_IDS`（3 项，顺序）`equal_amount_split, coordinated_sell_back, sell_dispersion`，值 `lv[id] ?? null`（保留空字符串/0 等非 null 非 undefined 值）。
- `extLevels`：按 `EXT_PHENOMENON_IDS`（6 项，顺序）`stall_burst_wave, amount_tiering, same_block_buy_wave, insider_supply_sell, slow_grind_pump, wash_pair`，值 `lv[id] ?? null`。
- `activityLevel`：`lv.activity_level ? {bucket: lv.activity_level, prob: null} : null`（falsy 空串/null/undefined→null）。
- `bundledDominance: null`；`anchors: anchors || {}`（不复制/只引用）。
- 未知题 id 忽略；不抛错（unknown bucket 校验是 Jev 读档 `buildObservation` 的事，因子代绕过它——精简代全 null 不走 strict）。

### 3.3 `cheatFactorLevels(_snapshot = null)` → `{}`（恒空对象；忽略快照）。

### 3.4 `judgeCheatFactor(snapshot = null, opts = {})`

- `obs = buildFactorObservation(cheatFactorLevels(snapshot), null)`（全 null levels，anchors `{}`）。
- `graded = gradeObservation(obs, {})`：空档位/空锚 → `{grade:'healthy', reasons:[], version:'G24'}`（Node 实测）。
- `obs.grade = graded.grade; obs.gradeReasons = graded.reasons; obs.gradeVersion = graded.version`（**原地写 obs**；之后 `levelsFromObservation(obs,{})` 不消费 grade/gradeReasons/gradeVersion，仅消费 phenomena/extLevels/activityLevel/anchors/bundledDominance）。
- `ruleset = CHEAT_RULESET_IDS.includes(opts.ruleset) ? opts.ruleset : 'g23'`（`CHEAT_RULESET_IDS=['g23','g23NoSlowGrind','g23NoE']`）；`gateGraded = ruleset==='g23' ? graded : gradeObservation(obs,{ruleset})`。
- `{levels,buckets,anchors} = levelsFromObservation(obs,{})`。
- 返回（键序）：
  - `status:'analyzed'`
  - `grade: gateGraded.grade`
  - `reasons: gateGraded.reasons`
  - 仅当 `gateGraded !== graded`（即 ruleset 为合法非 g23）：`rawGrade: graded.grade`、`ruleset`
  - `levels`（10 键，全 null；键序：`equalAmountSplit, coordinatedSellBack, sellDispersion, stallBurstWave, amountTiering, sameBlockBuyWave, insiderSupplySell, slowGrindPump, washPair, activityLevel`）
  - `buckets`（同 10 键，全 null）
  - `anchors`（`levelsFromObservation` 产出的 57 键全 null，键序见 §10 fixture）
  - `model:'factor@CF1'`
- **实测**：`judgeCheatFactor(null,{ruleset:'g23NoE'})` → grade healthy, rawGrade:'healthy', ruleset:'g23NoE'；`ruleset:'bogus'` → 按 g23（无 rawGrade/ruleset）；`unhealthyGrades` 键**不在**应答器产物（service 若补则另算；`gate-layer.cheatGateInfo` 用 `?? 0`）。
- 与下游关系：`gradeObservation` 规则集语义/通道（A/E/L/M/N/豁免）归 `cheat-grade` 独立 spec；本 spec 只保证输入形状与路由（空档位恒 healthy）。

### 3.5 `judgeActFrontFactorFull(snapshot = null)` 与 `judgeActFrontFactor(snapshot = null)`

- **接口契约（本 spec 范围）**：
  - `derived = (snapshot && snapshot.derived) || null`。注意调用参数形态：`judgeActFrontFactor` 的旧入口 `_actFrontFactorChain` 传 `snapshot`（含 `.derived`）；`judgeActFrontFactorFull` 的 prebuilt 入口传 `{derived}`（`_actFrontFactorFromPrebuilt` 传 `{ derived: snapshot.cheatDerived }`）。传 `null`/`{}` → derived null。
  - `!derived` → full `{act:null, sbw:null, wash:null, arm:null, trace:null, model:'factor@AF3'}`；四键版 `{act:null,sbw:null,wash:null,model:'factor@AF3'}`。
  - 否则 lazy 调用 `cheat::act_judge`：`sbw = judge_stall_burst_wave(derived) -> 'burst' | 'none'`；`level = judge_act_level(derived, { sbw_burst: sbw === 'burst' }) -> { act: 'low'|'mid'|'high'|'ultra'|null, arm: string|null, trace: JsValue|null }`；full 返回 `{act: level.act, sbw, wash: null, arm: level.arm ?? null, trace: level.trace ?? null, model:'factor@AF3'}`；四键版剥离 arm/trace。`wash` 在因子代恒 null（不做 wash 判定，由 upstream derived 供值）。
  - 实测 nuance：`snapshot={derived:{}}` → `{act:null, sbw:'none', wash:null, arm:'no_evidence', trace:{spanSec:null,tickCount:null}, model:'factor@AF3'}`（derived 存在即调用；`sbw` 非 null）；`snapshot=null` → sbw null。
- **判据单一权威（Lead 裁定 B6）**：`act-judge.js` 全部判序/阈值/`LINES`/`ACT_JUDGE_VERSION='AF3'`，以及 `act-stage.js`、`stall-restart.js`、`CheatCheckService`（含 `actFrontRoute` 路由表与 `_actFrontFactorFromPrebuilt`）的完整规格唯一归 **`docs/rust-migration/specs/richer-analysis/cheat-analysis.md` §8.1–§8.4**。**本 spec 不重复阈值/路由定义，不形成第二份真相源**；Rust `factor_responders` 只调用 `crate::cheat::act_judge::{judge_stall_burst_wave, judge_act_level}` 并包装返回，`actFrontRoute`/coldStage/stallRestart 由 cheat-analysis 的服务契约负责，`factor_responders` 不实现路由。
- **消费接口形状（仅供对拍/接线，权威见 cheat-analysis §8.4）**：`CheatCheckService.actFrontFactorFromPrebuilt` 产出 `{status:'assessed', act, sbw, wash, path, version:'AF3', model:'factor@AF3', arm, trace, ...}`；`path` 由 `actFrontRoute(act, sbw==='burst', wash, coldStage, stallRestart)` 计算；`pull.anchorTickCount < minTicks` → `{status:'insufficient_ticks', anchorTickCount}`；缺 `cheatDerived` → `{status:'fail',reason:'no_cheat_derived'}`；异常 catch → `{status:'fail',reason}`。旧入口四键形状（无 arm/trace）由 `_test_gate_layer` B6 锁定。

### 3.6 `answerBuyPointQuestions(_snapshot = null)`

- 恒返回 `{answers: {}, model: 'factor@BPF3', usage: null}`（无 `factor` 等额外键）。
- 下游 `buildBuyPointObservation(answers, anchors)`：`DIMENSION_IDS = ['price_trend','holder_concentration','price_level','market_pattern','entry_shape']`（注意 order！）；空 answers → dimensions 五键全 null；`market_pattern`/`entry_shape` 门从不触发；`activity` 门空；`chipArms` 空/停用（`CHIP_GATE_ENABLED=false`）；唯一代码门=塞单门 `exactEqualBlockMaxWallets >= STUFFING_MAX_EQ_WALLETS(8)` → `{bucket:'poor',prob:null,rule:'stuffing_gate'}`；否则 `{bucket:'neutral',prob:null,rule:'gates_passed'}`。`stuffingEqWallets` 锚数值原样传出；`assessment.exempt` 不再产生（malicious_dump 答案不存在）。
- `BuyPointCheckService.evaluateFactorBp(prebuilt, context, opts)`：`opts.stuffingOnly===true` → 仅塞单门：`{status:'assessed', assessment: hit? poor/stuffing_gate : neutral/policy_stuffing_only, dimensions:null, anchors:null, model:null, usage:null, policy:'stuffingOnly', ...(eqW!==null?{stuffingEqWallets:eqW}:{})}`（**不落行**）；否则 `answerBuyPointQuestions` → `buildBuyPointObservation` → 可选 `_writeRow`（`writeRow && persist`；`deferWriteRow` 异步不阻断；backtest persist=false 零落行）；mapper 异常 → `{status:'fail', reason:'mapper_error'}`；外层异常 → `{status:'fail', reason:'chain_error'}`。
- `CheatCheckService.gateBuyPoint` factorMode：`_factorGate()` → `judgeCheatFactor()`；异常 → `{status:'fail',reason:'factor_error'}`（fail-open 方向）；不拉数、不写表、无粘滞/拉黑/竞速/inflight；`judgeCheatFactor` 每信号现评（`_test_factor_responders` F1-F7b 锁定）。`factorMode` 由 `deps.factorMode===true` 注入（模块版本键 `v2`）。

---

## 4. `gate-layer.js` 规格（纯函数决策核）

### 4.1 常量与导出

- `GATE_LAYER_VERSION='GL2'`；`GATE_CHAIN = Object.freeze(['fp','tpa','af','cheat','bp'])`；`AF_REJECT_PATHS = new Set(['reject_low','reject_ultra','reject_wash'])`；`AF_SKIP_CHEAT_PATHS = new Set(['burst_exempt','restart_exempt','high_skip'])`；`DEFAULT_BP_PASS_LEVELS = Object.freeze(['good','neutral'])`。
- 依赖 lazy `require('../../market-analysis/tpa-gate').buildTpaGateRow`（仅 `buildGateLayerRows` 内）与顶置 `CHEAT_RULESET_IDS`（cheat-grade）、`STUFFING_MAX_EQ_WALLETS`（buy-point-result-mapper=8）。
- 源码扫描零 `Date.now`（`_test_gate_layer` C9）。

### 4.2 `resolveGateActivation(policy)`

- `p = policy || {}`；返回新对象（数组通过 `.slice()` 复制）：
  - `fp`: `p.factorCheckArms === 'skip' ? 'skip' : (p.factorCheckArms === 'cheatOnly' ? 'cheatOnly' : 'all')`
  - `fpExempt`: Array.isArray(p.factorCheckArmExempt) ? copy : []
  - `fpActiveArms`: Array.isArray(p.factorCheckArmActivate) ? copy : []
  - `tpa`: `p.tpaCheck === 'active' ? 'active' : 'skip'`（缺键/其它=skip）
  - `af`: `p.actFront === 'pass' ? 'pass' : 'active'`
  - `cheat`: `p.cheatCheck === 'skip' ? 'skip' : 'active'`
  - `cheatRuleset`: `CHEAT_RULESET_IDS.includes(p.cheatCheck) ? p.cheatCheck : 'g23'`（仅留痕；因子代无消费）
  - `bp`: `p.buyPoint === 'skip' ? 'skip' : (p.buyPoint === 'stuffingOnly' ? 'stuffingOnly' : 'full')`
- 对象键序固定：`fp, fpExempt, fpActiveArms, tpa, af, cheat, cheatRuleset, bp`（`metadata.gateLayer.activation` 逐键对拍）。

### 4.3 `gateUsage(activation)`

- `a=activation||{}`；`fpActiveArms = Array.isArray(a.fpActiveArms) ? a.fpActiveArms : []`。
- 返回 `{fp: !(a.fp==='skip' && fpActiveArms.length===0), tpa: a.tpa==='active', af: a.af!=='pass', cheat: a.cheat!=='skip', bp: a.bp!=='skip'}`。
- 注意：`gateUsage(null)` 返回 `{fp:true,tpa:false,af:true,cheat:true,bp:true}`（undefined !== 'skip'）；调用方必须传 `resolveGateActivation` 结果。
- 引擎编排契约：未使用的门不调服务、不落门行/不留 computed；FP skip 且无激活臂时 `usage.fp=false`（但 `gateActivated` 对常规门仍返回 true——必须用 `gateUsage.fp` 判是否计算/出 FP 行）。

### 4.4 `cheatGateInfo(res)` 与 `compactCheatComputed(info)`

- `cheatGateInfo(res)` 返回（键序）：`status, grade, cached: res.cached===true, reasons: res.reasons||[], unhealthyGrades: res.unhealthyGrades??0, levels: res.levels??null, buckets: res.buckets??null, anchors: res.anchors??null, strongbackerLike: res.strongbackerLike??0, exempt: res.exempt??null, unblocked: res.unblocked===true, ...(res.model ? {model:res.model} : {})`。
  - 与引擎 `_cheatGateInfo` 同形（`_test_gate_layer` C8 锁）。
- `compactCheatComputed(info)`（**内部函数，不在 15 个导出中**；computed 留痕紧凑版）：`{status, grade: info.grade ?? null}`；仅当 `reasons.length>0` 加 `reasons`；对 `levels/buckets/anchors`，仅当是对象且 `Object.values(v).some(x => x!==null && x!==undefined)` 才包含原值；`cached` 真加 `cached:true`；`unhealthyGrades` 真加；`strongbackerLike` 真加；`exempt` 真加；`unblocked` 真加；`model` 真加。注意值为 0 的键不加；空对象不加；全 null map 不加。**对拍锁定方式**：因未导出，不得要求 oracle 直接调用；通过 `decideGateLayer` 输出的 `sections.actFrontGate.computed` / `sections.cheatCheck.computed`（assessed / fail / marked / not_reached 分支）驱动并录制（§10.6 `gl_cheat_info_compact`）。

### 4.5 `fpEffectivePass({activation, prep, fp})` 与 `gateLayerBpPlan({activation, prep, fp, tpa, af, cheat})`

`fpEffectivePass`（导出的引擎惰性 TPA 判定用）：
1. `!(prep && prep.ok===true)` → true。
2. `activation.fp==='skip' && activation.fpActiveArms.length===0` → true。
3. `!(fp && fp.status==='assessed' && fp.pass!==true)`（即非 assessed 或 pass===true → true；assessed 且 pass 非 true → false）。
- ⚠ 曾出现「fpEffectivePass 未导出事故」（`_test_gate_layer` D1t 回归锁）；Rust 必须公开导出/可调用此纯函数。

`gateLayerBpPlan`（纯函数）：
- `prepOk = !!(prep && prep.ok===true)`
- `fpPass = fpEffectivePass(...)`；`tpaActive = fpPass && activation.tpa==='active'`；`tpaReject = tpaActive && !!(tpa && tpa.status==='assessed' && tpa.hit===true)`；`tpaPass = !tpaReject`
- `afActive = fpPass && tpaPass && activation.af!=='pass' && prepOk`；`afReject = afActive && isAfReject(af)`；`cheatSkippedByAf = afActive && !afReject && isAfSkipCheat(af)`
- `cheatReject = fpPass && tpaPass && !afReject && activation.cheat!=='skip' && !cheatSkippedByAf && isCheatReject(cheat)`
- `reached = fpPass && tpaPass && !afReject && !cheatReject`
- 返回 `{reached, tpaPass, stuffingOnly: activation.bp==='stuffingOnly', writeBpRow: reached && activation.bp==='full' && prepOk, skipCheat: cheatSkippedByAf}`
- `isAfReject(af) = !!(af && af.status==='assessed' && AF_REJECT_PATHS.has(af.path))`；`isAfSkipCheat` 同理 `AF_SKIP_CHEAT_PATHS`；`isCheatReject(cheat) = !!(cheat && (grade==='cheat'||grade==='unhealthy'))`。

### 4.6 `decideGateLayer(input)` 全分支

**输入契约**（最关键）：`fp` 必须是 **service 包装结果** `{status:'assessed', ...evaluateFactorPreBuy(...)}`，不是裸 `evaluateFactorPreBuy` 产物；`bp` 是 `evaluateFactorBp` 结果（`status:'assessed'|'insufficient_ticks'|'fail'|...`）；`af` 是 `evaluateActFront` 结果（`status:'assessed'` 等）；`cheat` 是 `gateBuyPoint` 结果（`status:'analyzed'` 或 `fail` 等）；`tpa` 是 `TpaGateService.evaluate` 结果；`prep` 是 `prepareGateLayer` 结果或 null。`passLevels` 缺省 `['good','neutral']`（若显式传 null 会在 assessed BP 分支 `passLevels.includes` 抛错——调用方不得传非数组）。
**输出**（键序）：`{pass, primary, reason, sections:{factorCheck,tpaGate,actFrontGate,cheatCheck,buyPoint}, statusUpdate, faProjection, writeBpRow, t189SbwBurst, skipCheat, prep}`。

`prep = normPrep(input.prep)`：`prep && prep.ok===true ? prep : (prep || {status:'insufficient_history', reason:'pullTicks_absent', anchorTickCount:0})`；`prepOk = prep.ok===true`。
`fp = prepOk ? input.fp : null`；`tpa = input.tpa || null`；`af = prepOk && usage.af ? input.af : null`；`cheat = usage.cheat ? (input.cheat || null) : null`；`bp = prepOk ? input.bp : null`。
`cheatComputed = usage.cheat ? (cheat ? cheatGateInfo(cheat) : {status:'fail', reason:'no_result'}) : null`；`cheatCompact = cheatComputed ? compactCheatComputed(cheatComputed) : null`。

**① factorCheck（FP 门，链序先）**：
- `fpArmed = activation.fp==='skip' && activation.fpActiveArms.length>0`。
- `activation.fp==='skip' && !fpArmed` → `{status:'policy_pass', policy:'factorCheckArms:skip', pass:true}`（不投影 FA、不算/不留痕）。
- 否则若 `!prepOk` → `prepFailSection(prep)`（`{status, anchorTickCount, [reason]}`；fail-open：`fpPass=true`）。
- 否则若 `fp && fp.status==='assessed'` → `{status:'assessed', pass:p, reason, version, pvp: fp.pvp??null, arms: fp.arms??null, trace: fp.trace??null, gates: fp.gates??null, rawHits: fp.rawHits??[], observe: fp.observe??null}`；`p = fp.pass===true`；`faProjection = {blocked: p?0:1, reason: factorCheck.reason}`（**pass 也投影 `{blocked:0, reason:null}`**；仅此 assessed 分支设置，skip 非 armed / prep 失败 / fp error 均为 null）；`if !p` → `fpPass=false; primary={gate:'fp', code:`factor_gate_${reason}`}; reasonText=`因子门拒买（${reason}）`; statusUpdate={message:`因子门拒买: ${reason}`, reason:primary.code}`。
- 否则（fp 非 assessed 或 null/error）→ `fp ? {...fp} : {status:'error', reason:'no_result'}`（fail-open，fpPass 保持 true；无 FA 投影）。

**② tpaGate（TPA 持仓因子门，FP 后惰性）**：
- `!fpPass` → `{status:'not_reached'}`（无 computed）。
- `activation.tpa==='skip'` → `{status:'policy_pass', policy:'tpaCheck:skip'}`。
- `tpa && tpa.status==='assessed'` → 键（顺序）：`status:'assessed', pass: tpa.pass===true, hit: tpa.hit===true, code: tpa.code??null, score: tpa.score??null, ratio: tpa.ratio??null, ratioInfinite: !!tpa.ratioInfinite, zhuangScore, retailScore, newWalletScore, neutralScore, minZR, gapZR, zhuangPct, newWalletPct, retailPct, neutralPct, zhuangHolderCount: tpa.zhuangHolderCount??0, walletHoldingPct, gmgnUserPct, gmgnExempt: tpa.gmgnExempt??0, holdersAnalyzed: tpa.holdersAnalyzed??0, durationMs, asOfMs, lines`（各 `??null` 除注明）；`if (tpa.hit===true)` → `tpaPass=false; primary={gate:'tpa', code:`tpa_gate_${tpa.code}`}; reasonText=`TPA 持仓门拒买（${tpa.code==='low_score'?`score ${tpa.score}`:tpa.code==='low_zhuang_ratio'?`ratio ${tpa.ratio}`:tpa.code}）`; statusUpdate={message:`TPA 持仓门拒买: ${tpa.code}`, reason:primary.code}`。
- `tpa && (status==='insufficient_data'||status==='fail')` → `{status:tpa.status, pass:true, reason:tpa.reason??null}`（fail-open）。
- 否则 → `{status:'error', reason:'no_result'}`（fail-open；注意无 `pass` 字段）。
- 决策只看 `tpa.hit===true`；`tpa.pass` 仅透出字段（TPA 契约 hit==!pass）。

**③ actFrontGate（AF3 活跃度门）**：
- `afComputed = usage.af ? (prepOk ? (af || {status:'fail', reason:'no_result'}) : prepFailSection(prep)) : null`。
- `!fpPass || !tpaPass` → `usage.af ? {status:'not_reached', computed: afComputed} : {status:'not_reached'}`。
- `activation.af==='pass'` → `{status:'policy_pass', policy:'actFront:pass'}`（作弊门照走；不嵌 computed）。
- `!prepOk` → `prepFailSection(prep)`（fail-open 进 cheat）。
- 否则 → `actFrontGate = afComputed`；`if isAfReject(af)` → `afPass=false; primary={gate:'af', code:`act_front_${af.path.replace('reject_','')}`}; reasonText=`活跃度前置门拒买（${primary.code}）`; statusUpdate={message:`活跃度前置门拒买: ${af.path}（act=${af.act}）`, reason:primary.code}`。
- 非 assessed（fail/error/insufficient）或 null → fail-open，pass 保持 true。

**④ cheatCheck（作弊门 CF1）**：
- `!fpPass || !tpaPass || !afPass` → `usage.cheat ? {status:'not_reached', computed: cheatCompact} : {status:'not_reached'}`。
- `activation.cheat==='skip'` → `{status:'policy_pass', policy:'cheatCheck:skip', levels:{stallBurstWave:null}}`。
- `plan.skipCheat`（AF 路由 burst_exempt/restart_exempt/high_skip 且 afActive）→ `{status:'skipped_by_act_front', path: actFrontGate.path??null, act, sbw, wash, version, levels:{stallBurstWave: actFrontGate.sbw==='burst'?1:null}, computed: cheatCompact}`。
- 否则 `cheatCheck = cheatComputed`；`if isCheatReject(cheat)` → `cheatPass=false; reasonCodes=(cheat.reasons||[]).map(r=>r.code).join(','); primary={gate:'cheat', code:`cheat_gate_${cheat.grade}`}; reasonText=`作弊门拒买（${cheat.grade} [${reasonCodes}]）`; statusUpdate={message:`作弊门拒买: ${cheat.grade} [${reasonCodes}]`, reason:primary.code}`。无 grade/异常 → fail-open 放行进 BP。
- `t189SbwBurst = !!(cheatCheck.levels && cheatCheck.levels.stallBurstWave === 1)`（在 cheatCheck 后立刻计算；not_reached 无 levels → false；policy_pass levels null → false；skipped_by_act_front sbw burst → true；cheatComputed levels 有 1 → true）。
- 注：cfg/cheat 输入为 `null` 且 usage.cheat 时 `cheatComputed={status:'fail',reason:'no_result'}`，isCheatReject(null) false → pass。

**⑤ buyPoint（BP 塞单/全门，fail-closed）**：
- `writeBpRow = plan.writeBpRow`（`reached && bp==='full' && prepOk`；即使 BP assessed poor 也为 true）。
- `!plan.reached` → `usage.bp ? {status:'not_reached', computed: bpComputedSection(bp, passLevels)} : {status:'not_reached'}`；`bpComputedSection(bp,passLevels)`：`bp` 空→null；否则 `{status: bp.status, ...(bp.assessment?{assessment:bp.assessment}:{}), ...(bp.reason?{reason:bp.reason}:{}), ...(bp.stuffingEqWallets!=null?{stuffingEqWallets:bp.stuffingEqWallets}:{}), passLevels, passed:false}`。
- `activation.bp==='skip'` → `{status:'policy_pass', policy:'buyPoint:skip'}`。
- `!prepOk` → `{...prepFailSection(prep), passLevels, passed:false}`；`bpPass=false; primary={gate:'bp', code:`bp_gate_${prep.status}`}; reasonText=`BP 门拒买（${prep.status}${prep.reason?`: ${prep.reason}`:''}）`; statusUpdate={message: bpFailMessage(buyPoint), reason:primary.code}`（注：plan.reached 在 !prepOk 时可 true 当 cheat 不拒/healthy；此时走此分支 fail-closed）。
- `bp && bp.status==='assessed'`：`bucket = bp.assessment?.bucket ?? null`；`bpPass = bucket != null && passLevels.includes(bucket)`；`buyPoint = {status:'assessed', assessment: bp.assessment??null, dimensions: bp.dimensions??null, anchors: bp.anchors??null, passLevels, passed: bpPass, model: bp.model??null, usage: bp.usage??null, ...(bp.participantProfile?{participantProfile}:{}), ...(bp.policy?{policy}:{}), ...(bp.stuffingEqWallets!=null?{stuffingEqWallets}:{})}`；`if !bpPass` → `primary={gate:'bp', code:'bp_gate_assessment'}; reasonText=`BP 门拒买（assessed: ${bucket}）`; statusUpdate={message:`BP 门拒买: ${bucket}`, reason:primary.code}`。
- 否则（fail/error/unknown/缺）：`buyPoint = bp ? {...bp, passLevels, passed:false} : {status:'insufficient_history', reason:'no_result', anchorTickCount: prep.anchorTickCount??0, passLevels, passed:false}`；`bpPass=false; primary={gate:'bp', code:`bp_gate_${buyPoint.status}`}; reasonText=`BP 门拒买（${buyPoint.status}${buyPoint.assessment?.bucket?`: ${bucket}`: buyPoint.reason?`: ${buyPoint.reason}`:''}）`; statusUpdate={message: bpFailMessage(buyPoint), reason:primary.code}`。
- `bpFailMessage(info)`：status `insufficient_ticks` → `BP 门拒买: 锚窗 tick 不足（${info.anchorTickCount??'?'}<minTicks，数据不足）`；`insufficient_history` → `BP 门拒买: 内存行环历史不完整（${info.reason||'?'}），数据不足=挡住`；else `BP 门拒买: ${info.status}${info.reason?` (${info.reason})`:''}`。

**⑥ gates 行装配**：`gates = buildGateLayerRows({fp, activation, tpa, af, cheat, bp, prep, passLevels})`；`factorCheck = {...factorCheck, gates}`（覆盖 assessed 分支初值）。最终 `pass = fpPass && tpaPass && afPass && cheatPass && bpPass`；`primary/reason/statusUpdate` 为链序首个有效拒的产物（因后者仅在前者通过时产生，最多一个）。`faProjection` 只由 FP assessed 分支写（`{blocked:0|1, reason}`，**pass 亦为 `{blocked:0,reason:null}`**；FP skip 非 armed / prep 失败 / error 为 null）；`writeBpRow`、`t189SbwBurst`、`skipCheat`、`prep` 原样返回。

**实测样例（Node）**：
- 缺省 `policy={}` + 全 healthy/mid/neutral + prep ok（**传入 assessed fp pass**）：pass true, primary null, rows 5（fam_holding, holder_trend_loss, af_act_level, cheat_factor, stuffing_gate），statuses factorCheck assessed / tpa policy_pass / af assessed / cheat analyzed / bp assessed, writeBpRow true, **faProjection `{"blocked":0,"reason":null}`**（assessed pass 也投影）。`gateLayer` section `v:'GL2', source:'memory', pass:true, pointType:null, snapshot:{anchorTickCount:12,capped:false,complete:true}, activation:{...}, summary:{total:5,activated:5,hit:0,blocked:0,valueGates:0}, primary:null`。
- 全直通 policy `{factorCheckArms:'skip',actFront:'pass',cheatCheck:'skip',buyPoint:'skip'}`：pass true，rows `[]`，factorCheck policy_pass，tpa policy_pass，af policy_pass，cheat policy_pass，bp policy_pass，writeBpRow false，faProjection null。
- `prep={ok:false,status:'insufficient_history',reason:'ring_partial',anchorTickCount:12}` + cheat healthy + 缺省 policy：pass false，primary `{gate:'bp',code:'bp_gate_insufficient_history'}`，FP section insufficient_history（fail-open），AF insufficient_history（fail-open），cheat analyzed，BP insufficient_history/passed:false，rows `[af_act_level, cheat_factor, stuffing_gate]`，writeBpRow false。
- FP 先拒：primary gate fp code `factor_gate_<reason>`；后续 TPA 段 `{status:'not_reached'}`（无 computed）；AF/cheat/BP 段 not_reached 且 usage.af/usage.cheat/usage.bp 时分别带 `computed`（afComputed/cheatCompact/bpComputedSection）；FA 投影 `{blocked:1,reason}`；不落 BP 行。
- AF reject_low（fp 为 assessed pass）：primary `{gate:'af', code:'act_front_low'}`；cheat/bp not_reached；**faProjection `{"blocked":0,"reason":null}`**（因 FP assessed pass 已写；仅当 fp 非 assessed（skip 非 armed/prep 失败/error/null）时 faProjection 为 null）。
- AF burst_exempt：cheatCheck `{status:'skipped_by_act_front', path:'burst_exempt', ..., levels:{stallBurstWave:1}}`；t189SbwBurst true；pass 由 BP 决定。
- BP 塞单 assessed poor：primary `bp_gate_assessment`，statusUpdate `BP 门拒买: poor`，rows stuffing hit/blocked true；writeBpRow true（到达且 full）。
- TPA active：FP 有效通过且 service 存在才计算；hit → primary `tpa_gate_<code>`，后续三门 not_reached；数据不足 → `{status:'insufficient_data', pass:true, reason}` fail-open；service 缺席 → `tpa={status:'fail',reason:'tpa_service_absent'}` → tpaGate `{status:'fail',pass:true,reason:'tpa_service_absent'}` 放行（该字面量拼装在 `AbstractTradingEngine.js` L2188，不在 gate-layer；gate-layer 只透传 fail 形状）。

### 4.7 门行装配（`buildGateLayerRows` / `buildGateLayerSection` / 汇总）

`buildGateLayerRows({fp, activation, tpa, af, cheat, bp, prep, passLevels})`：
1. `p = normPrep(prep); prepOk = p.ok===true`；`fpUsed = gateUsage(activation).fp`。
2. **FP 行**：`fpUsed && Array.isArray(fp && fp.gates)` → `fp.gates.filter(r => r && r.activated===true).map(r => ({...r}))`；否则 `[]`。**不再按本次 activation 重过滤**（依赖引擎用同一 policy 调 service 传入的 `fp.gates` 已按 policy 收口；直调测试需传匹配的 fp）。
3. **TPA 行（注入接口）**：`if (activation.tpa==='active') rows.push(tpa_row_builder(activation.tpa, tpa))`。
   - 行字段/文案/`hit/activated/blocked/code` 全由 **`docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md`** 的 `buildTpaGateRow(activation, tpa)`（§3.2）锁定；`tpa` 为 null（未计算）亦调用并产出未算态行；**本 spec 不复制其行模板**。
   - Rust 注入签名：`type TpaGateRowFn = fn(&str, Option<&JsVal>) -> GateRow;`（或等价 trait）；`build_gate_layer_rows(..., tpa_row_builder: &TpaGateRowFn)`，`decide_gate_layer` 经 `GateLayerDeps` 注入；默认绑定 `crate::tpa_sell_gate::build_tpa_gate_row`；返回行原样 push，不改字段。
4. **AF 行**：`if (activation.af!=='pass') rows.push(afGateRow(activation, prepOk?af:null, p))`。
   - 字段：`category:'liquidity', id:'af_act_level', group:'af', source:'gate', label:'AF3·活跃度判档', value, line:'low/ultra ∧ sbw≠burst → 拒；low ∧ burst / 停滞再启动 → 豁免作弊门；high → 跳过作弊门；mid → 照走', hit:isAfReject(af), activated: activation.af!=='pass', blocked: hit&&activated, code: hit?`act_front_${af.path.replace('reject_','')}`:null`。
   - value：assessed → `act=${af.act} arm=${af.arm ?? '-'} sbw=${af.sbw ?? '-'} path=${af.path}`；否则 prepOk → `未判定（${af ? af.status : 'no_result'}${af && af.reason ? ': '+af.reason : ''}）`；否则 `prepFailText(prep)`（`insufficient_ticks` → `数据不足（锚窗 ${prep.anchorTickCount??0} ticks）`；`insufficient_history` → `历史不完整（${prep.reason||'行环缺失'}）`；否则 `取数异常（${prep.reason||prep.status}）`）。
   - 判序数值锚 trace 只在段内留一份，门行不带。
5. **作弊行**：`if (activation.cheat!=='skip') rows.push(cheatGateRow(activation, isAfSkipCheat(af) && activation.af!=='pass', cheat))`。
   - `category:'organized', id:'cheat_factor', group:'cheat', source:'gate', label:'作弊门 CF1（因子代）', value, line:'因子代作弊门不产拒（组织性作弊形状由因子门作弊类臂承接）；数值门另立案', hit:isCheatReject(cheat), activated: activation.cheat!=='skip' && !skippedByAf, blocked: hit&&activated, code: hit?`cheat_gate_${grade}`:null`。
   - value：cheat 存在且 grade==='healthy' → `恒放行（无专属判据）`；否则 `${grade}${skippedByAf?'·活跃度门让位':''}`；cheat 缺失 → `未判定（${cheat&&cheat.status}${cheat&&cheat.reason?': '+cheat.reason:''}）`。
6. **BP 塞单行**：`if (activation.bp!=='skip') rows.push(stuffingGateRow(activation, prepOk, prepOk?bp:null, p))`。
   - `category:'organized', id:'stuffing_gate', group:'bp', source:'gate', label:'BP77·同块等额塞单', value, line:'同一区块 ∧ 金额四位小数全等 ∧ ≥8 钱包（BP 门，纯代码）', hit: eqW!==null && eqW>=8, activated: activation.bp!=='skip', blocked: hit&&activated, code: hit?'stuffing_gate':null`。
   - `eqW = stuffingEqWallets(bp)`：bp 空→null；`typeof bp.stuffingEqWallets==='number'` → 它；否则 `bp.anchors && typeof bp.anchors.exactEqualBlockMaxWallets==='number'` → 它；否则 null。
   - value：prepOk ? (`eqW===null ? '同块等额买入最大簇 —（锚缺席）' : `同块等额买入最大簇 ${eqW} 钱包``) : prepFailText(prep)。
- 行顺序恒为：FP 行（按 fp.gates 原序，仅 activated）→ TPA（若 active）→ AF（若 af≠pass）→ cheat（若 cheat≠skip）→ BP（若 bp≠skip）。

`summarizeGateLayer(rows, primary)`：`{total:list.length, activated: count(activated===true), hit: count(hit===true), blocked: count(blocked===true), valueGates: count(hit===null)}`（`primary` 入参未使用）。

`buildGateLayerSection({activation, prep, rows, primary, pass, pointTypeInfo})`：
```
v: 'GL2',
source: 'memory',
pass,
pointType: pointTypeInfo ? {type: pointTypeInfo.type ?? null, label: pointTypeInfo.label ?? null, version: pointTypeInfo.version ?? null} : null,
snapshot: p.ok===true ? {anchorTickCount: p.pull.anchorTickCount, capped: p.pull.capped===true, complete:true}
                     : {status:p.status, reason:p.reason??null, anchorTickCount:p.anchorTickCount??0, complete:false},
activation,                       // resolveGateActivation 产物
summary: summarizeGateLayer(rows, primary),
primary,                          // {gate,code}|null
```
（键序固定如上；`snapshot` ok 分支不含 status/reason；prep ok 但 `pull.anchorTickCount` 缺失会成 undefined→JSON 省略/需按 fixture 容错；引擎 prep ok 必带 pull）。

### 4.8 重评/续跑纯函数契约（引擎编排归 M5）

- `decideGateLayer` 本身无状态、幂等；同一输入恒同一输出（OrderedMap 确定性）。`buildGateLayerSection` 的 `pointType` 取调用方传入的本次评估类型 `pointTypeInfo`（fpRetry 重评仍拒时=重评时刻类型；`metadata.pointType` 不覆写由引擎保证，见 `_test_gate_layer` D7d）。
- 续跑（resume）契约：引擎把首评 `gateLayer`/五段结果直传复用，**零二次取数**（`_test_gate_layer` D7c 锁 pull 次数=1）；重评通过后续跑携带本次评估结果；重评仍拒只写五段+gateLayer，不覆写 `metadata.pointType`。
- 重评资格/预算/200ms 间隔/30s 地平线状态机在 `richer-core::fp_retry_tracker` + 引擎 M5；纯核不涉及时间。
- FA 投影：仅 FP `assessed` 分支产生 `faProjection`（`{blocked:0|1, reason}`；pass 也投影 blocked:0）；引擎调用 `FourMemeFactorAggregator.setFactorPreBuyFactors(token, faProjection)`；skip/prep 失败/error 不投影。
- BP 落行：仅 `writeBpRow===true`（到达 BP∧full∧prepOk）时引擎写一行 `buy_point_analyses`；BP poor 也落；stuffingOnly/skip/前门拒/取数失败不落。
- `t189SbwBurst` 给 burstCooldown 资格（引擎买成交后 arm bag）；纯函数只按 cheatCheck levels 计算。
- 行为一致性证明：`_test_gate_layer` C 段实际为 **5 取数态 × 37 policy（29 注册表 policy + 8 自定义：空 / FP直通 / FP作弊类 / AF直通 / 作弊门跳过 / BP直通 / 全直通 / FP直通+BP全门；无 `tpa active`）× FP 4 态 / AF 12 态 / cheat 5 态 / BP 9 态（ok 时；取数失败各 1 态）= 80,660 组**（测试输出「C1 穷举对拍 80660 组」），与旧挂点转录 `legacyDecide` 对 `pass/primary.code/faProjection/writeBpRow/t189SbwBurst/四段 status` 逐位相等。
- ⚠ **C 段 `fpOptsOf` 口径**：测试 C 段 `fpOptsOf` 对任何带 `policy.factorCheckArmActivate` 的 policy **均传 `armAllow`**（不区分 `fp==='skip'`）；而引擎 `_gateLayerEvaluate` 对 skip 传 `armAllow`、对非 skip 传 `armAdd`。fixture 必须复刻「测试所造 fp 状态输入」；引擎 FP opts 映射另由 §8/`fp_activation_modes` 按引擎语义锁定，二者不得混称。
- ⚠ 若新增自定义 policy 含 `tpa active`，须在 fixture 中另补 tpa 状态维（hit/insufficient_data/fail/error/skip）与期望；当前 C 段不传 tpa（tpa active 时命中 `error/no_result` fail-open，不覆盖 TPA 拒路径），**不得静默扩充 37/80,660 计数**。
- **FA 投影不变式**：仅 `fp && fp.status==='assessed'` 分支写 `faProjection`（pass → `{blocked:0,reason:null}`；fail → `{blocked:1,reason}`）；AF/cheat/BP 拒绝不撤销已写投影；skip 非 armed / prep 失败 / fp error / fp null → null。

---

## 5. `module-registry.js` 规格（纯解析归 T2 richer-strategy；运行时 v1 gate 归 M3/M2）

### 5.1 REGISTRY（5 模块，键序＝`MODULE_NAMES`；JS 实际形状）

```js
const MODULE_NAMES = Object.freeze(['factorCheck','cheatCheck','actFrontGate','buyPointCheck','pointType']);
const FACTOR_GENERATION_KEY = 'v2';
const REGISTRY = {
  factorCheck: {
    v1: { resolve: () => require('./factor-pre-buy-check').FACTOR_PREBUY_VERSION }, // 'FP183'
  },
  cheatCheck: {
    v1: { resolve: async () => (await import('./llm/cheat-questions.mjs')).CHEAT_QUESTIONS_VERSION }, // 'D3.81'（Jev ESM；运行时 Gate 0 排除）
    v2: { resolve: () => require('./factor-responders').CHEAT_FACTOR_VERSION },                       // 'CF1'
  },
  actFrontGate: {
    v1: { resolve: async () => (await import('./llm/cheat-questions.mjs')).ACT_FRONT_QUESTIONS_VERSION }, // 'AF1'（Jev；Gate 0 排除）
    v2: { resolve: () => require('./factor-responders').ACT_FRONT_FACTOR_VERSION },                        // 'AF3'
  },
  buyPointCheck: {
    v1: { resolve: async () => (await import('./llm/buy-point-questions.mjs')).BUY_POINT_QUESTIONS_VERSION }, // 'BP69'（Jev；Gate 0 排除）
    v2: { resolve: () => require('./factor-responders').BUY_POINT_FACTOR_VERSION },                            // 'BPF3'
  },
  pointType: {
    v1: { resolve: () => require('./point-type-router').POINT_TYPE_VERSION }, // 'PT333'
  },
};
```

JS oracle 实测（`resolveModules` 异步签名，因 v1 动态 ESM import）：
- `cheatCheck:'v1'` → `'D3.81'`；`actFrontGate:'v1'` → `'AF1'`；`buyPointCheck:'v1'` → `'BP69'`；`factorCheck:'v1'` → `'FP183'`；`pointType:'v1'` → `'PT333'`。
- 三模块 `'v2'` → `CF1` / `AF3` / `BPF3`。

### 5.2 函数契约（JS 行为；Rust 纯解析逐位一致）

- `isFactorGeneration(key)` → `key === 'v2'`（严格字符串）。
- `assertModuleKey(name, key)`：非字符串或不在 `REGISTRY` 自有属性 → throw `策略包 modules 携带未知模块名 ${JSON.stringify(name)}（可用：factorCheck/cheatCheck/actFrontGate/buyPointCheck/pointType）`；版本键非字符串或不在 `REGISTRY[name]` 自有属性 → throw `策略包 modules.${name} 携带未知版本键 ${JSON.stringify(key)}（可用：${Object.keys(variants).join('/')}）`；合法返回 `true`。
- `resolveModules(modules)`（async）：
  - `modules == null` → `{}`（null 或 undefined）。
  - 非对象或 Array → throw `策略包 modules 段形状非法（须为对象）`。
  - 按 `Object.entries(modules)`（插入序）逐个 `assertModuleKey` 并通过 `await REGISTRY[name][key].resolve()` 收集到新对象；任一非法/解析失败即 reject（第一个错误抛）。
  - 实测：`{factorCheck:'v1',cheatCheck:'v2',actFrontGate:'v2',buyPointCheck:'v2',pointType:'v1'}` → `{factorCheck:'FP183',cheatCheck:'CF1',actFrontGate:'AF3',buyPointCheck:'BPF3',pointType:'PT333'}`；`factorCheck:'v2'` / `cheatCheck:'v3'` / `bogus:'v1'` / `[]` 全部 throw 上述文案。
- `listModuleVersions()` → `{factorCheck:['v1'],cheatCheck:['v1','v2'],actFrontGate:['v1','v2'],buyPointCheck:['v1','v2'],pointType:['v1']}`（键序与 REGISTRY 一致；Web `/api/strategy-library/module-versions` 单一真相源）。

### 5.3 归属（Lead 裁定 B5）与运行时 Gate 0 fail-fast

**A. 纯解析（`MODULE_NAMES`/`module_variants`/`assert_module_key`/`resolve_modules`/`list_module_versions`）**：
- 唯一实现留 **T2 `richer-strategy::strategy::module_registry`**（已落盘，同步签名，带 `ModuleVersionProvider` + 默认 `resolve_default`）；**richer-analysis 不再建第二份 `module_registry.rs`**。
- 与 JS oracle **逐位一致**：`cheatCheck/actFrontGate/buyPointCheck` 的 `v1` 纯解析返回 `D3.81` / `AF1` / `BP69` 可解析结果（供 Web 下拉/历史包审计/`strategyResolved` 读取）；`factorCheck:'v1'`→`FP183`、`pointType:'v1'`→`PT333`；三模块 `v2`→`CF1/AF3/BPF3`；`null/undefined`→`{}`；非法模块名/版本键/形状错误文案与 §5.2 同（fixture 逐字）。
- **既有 T2 测试不改**（`strategy_engine_spec.rs` 中 `modules:{"cheatCheck":"v1","pointType":"v1"}` 合法用例继续通过）。版本常量权威在 `richer-strategy::strategy::constants`（现有 `FACTOR_PREBUY_VERSION/CF1/AF3/BPF3/D3.81/AF1/BP69/PT333`；本文不复制常量定义）。

**B. 运行时 Gate 0 v1 fail-fast（执行入口归 M3/M2；本 spec 定义谓词/错误码/清单）**：
- 常量（建议放 `richer_analysis::module_registry_gate` 或由 `richer-strategy` 提供谓词给 M3/M2 共用，单一定义）：
  - `GATE0_EXCLUDED_JEV_V1_MODULES = ["cheatCheck", "actFrontGate", "buyPointCheck"]`（Jev 代 v1 检测链不迁：`llm/*`、`JevClient`、v1 题集）；
  - 三模块运行时执行**必须** `key === "v2"`（`FACTOR_GENERATION_KEY`）；`factorCheck`/`pointType` 仅 `"v1"` 合法且允许运行时消费（纯代码）。
- **gate 谓词（在纯解析成功之后、引擎/回测/服务构造之前执行）**：对 `modules` 的每个 `(name, key)`：
  - 若 `name ∈ GATE0_EXCLUDED_JEV_V1_MODULES` 且 `key === "v1"` → 返回 `Err(Gate0V1Excluded { module:name, key:"v1" })`；
  - `key === "v2"` → 通过；模块键缺席 → 该模块停用（通过，不算 v1 错误）；
  - 未知模块名/版本键/非对象形状 → 仍由纯解析 `assert_module_key`/`resolve_modules` 先拒绝（等价 JS 文案），不进入运行时 gate。
  - 混合包（三模块任一为 v1，即使其余为 v2）→ 拒绝；`factorCheck:"v1"` 与 `pointType:"v1"` 允许。
- **错误码与结构**（fixture 锁）：`code: "GATE0_JEV_V1_MODULE_EXCLUDED"`；结构 `{code, module, key:"v1"}`；message 模板：`Jev v1 模块已按 Gate 0 排除：modules.${module}="${key}" 不可用于运行时执行（仅纯解析/审计可读；现役执行须 "${module}":"v2"）`；不得回落 v2、不得静默 `{}`、不得 panic。
- **执行入口清单（M3/M2 实现，消费同一谓词）**：
  1. `richer-strategy::strategy::pack::resolve_strategy_pack` / 引擎启动（`AbstractTradingEngine._resolveStrategyPack`）——纯解析 + 合法性校验后立即调 gate，拒则引擎启动失败；
  2. `richer-backtest` `BacktestEngine` §2.7 实验配置/module 校验——引擎构造/回放前调 gate；
  3. M3 服务构造入口：`CheatCheckService`/`BuyPointCheckService` 因子代构造只接受 v2；若上层传入 v1 module map，启动 gate 先拒绝（`factor_responders`/`gate_layer` 不会被 v1 调用）；不得在服务内部再建第二套 v1 fail-fast 语义。
- `listModuleVersions` 仍保留三模块 `['v1','v2']`（Web/审计可见；不得静默删 v1 键）。

---

## 6. `holder-concentration-factor.js` 边界与接线（不重复实现）

- 归属 `richer-fa`（T4h，`holder_concentration.rs`），单一真相源=`richer-core::fa_shared_constants::judge_holder_concentration`（`fa-shared-constants.md` §10；fixture `holder_concentration_constants_exact` / `holder_concentration_judge_table` 已录于 `rust/fixtures/core/fa-shared-constants.json`，T4h 引用同文件同 id，不双录）。
- 接线（只读）：`FourMemeFactorAggregator.js` L11979-11990（`buildFactorMap` 里 `_an ? judgeHolderConcentration({posHolderCount, top1HoldCircPct, top1Top2HoldCircPct, top3HoldCircPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount}, factors.currentVsLaunchPct ?? null).level : null`）→ `factors.bpHolderConcentration`（0/1/2/3|null；观察键；`FactorBuilder.js` L679 透传）。
- 当前 **不参与 FP 任何臂 / 不参与 gate-layer 门行 / 不参与 BP 活跃门（BPF3 不答维度题；chip gate 停用 `CHIP_GATE_ENABLED=false`）**；只进 FA 因子表供条件串/研究/未来 BP 恢复筹码门消费。Rust 不得在 richer-analysis 另写 judge 副本；`bpHolderConcentration` 由 richer-fa 提供。
- 关键数值（仅引用，详 §10 core spec）：`level=null` 仅当 `posHolderCount==null` 或 top1/top2/top3 全 null；三线 >45/>55/>70；分层 ≥10 / 6..9 / ≤5；一人控盘 `holders<=2 ∧ top1>90 ∧ buyers>=10`；簇佐证 ≥50；weak 线 top1>=15 ∨ top2>=35；价格豁免 `level===3 ∧ vsLaunch<=10（含负）` → level=2 branch `price_exempt`。

---

## 7. 服务调用接口（只读契约；内部实现在各自 spec）

### 7.1 `BuyPointCheckService`（`src/market-analysis/BuyPointCheckService.js`）

> 归属：`BuyPointCheckService` 全服务（含 `prepareGateLayer`/`evaluateFactorPreBuy` 服务包装/`evaluateFactorBp`）权威=`buy-point-analysis.md`；本 spec 仅登记因子门接缝契约。

- `evaluateFactorPreBuy(tokenAddress, tokenMeta={}, context={}, opts={})`（async）：
  - `_factorEnabled=false` → `{status:'disabled', reason:'factor_check_disabled'}`；空 token → `{status:'error', reason:'invalid_token'}`；`stats.factorNoted++`（入口先记 noted，再进 `_factorMode`/链分支）。
  - `opts.prebuilt`（`prepareGateLayer` 产物 `ok===true`）在场 → 跳过 settle/拉数/建快照，直接用 `prebuilt.snapshot`。
  - 非 prebuilt：settle（waitIdle 与 `settleDelayMs` 竞速；无 pullTicks 再等 `settleFlushMs`）→ `_pullTicks(token, anchorMs)`；`anchorTickCount < _minTicks` → `{status:'insufficient_ticks', anchorTickCount}`（**不放行拒**，交给 BP 门 fail-closed 兜底）；`_loadCreateMeta`（可能读 wss_events，旧入口；统一门层 prebuilt 路径零 DB）→ `_normalizeMeta` → `buildBuyPointSnapshot(rows, meta, {capped, anchorTickCount, signalInfo?, arbBotWallets})`。
  - 调 `evaluateFactorPreBuyJudge(snapshot, optsJ)`：仅透传非空 `armClass==='cheat'`、`armExempt`、`armAllow`、`armAdd`、`pruneInactiveArms===true`、`trendFactors`（`opts.trendFactors`）。
  - 返回 `{status:'assessed', ...verdict}`；异常 catch → `stats.factorErrors++` + WARN `因子门异常（fail-open 放行）` + `{status:'error', reason}`（**fail-open 方向**：service 层异常不拒）。
  - stats：`factorNoted/factorAssessed/factorBlocked/factorInsufficient/factorErrors`。
- `prepareGateLayer(tokenAddress, tokenMeta={}, context={}, opts={})`（async）：
  - 空 token → `{ok:false,status:'error',reason:'invalid_token'}`。
  - settle（waitIdle racing `settleDelayMs`）→ 必须 `opts.pullTicks` 函数，否则 `{ok:false,status:'insufficient_history',reason:'pullTicks_absent',anchorTickCount:0}`（**绝不回落 DB**）。
  - `mem=await pullTicks(token, anchorMs)`；`!mem || !Array.isArray(mem.rows) || rows.length===0` → `insufficient_history/ring_miss`；`mem.partial===true` → `insufficient_history/ring_partial`（D4 行环残缺）；`pull={rows,anchorTickCount,capped,partial:false,fromMem:true,watermark,quoteToken}`；`anchorTickCount < _minTicks` → `{ok:false,status:'insufficient_ticks',anchorTickCount}`；`meta=_normalizeMeta(token,tokenMeta,pull,null)`；`snapshot=buildBuyPointSnapshot(pull.rows,meta,{capped:pull.capped,anchorTickCount:pull.anchorTickCount,arbBotWallets:await _loadArbBotWallets()})`；返回 `{ok:true,token,snapshot,pull,meta}`。全程零 DB `from()` 调用（`_test_gate_layer` B1b 锁）；异常 catch → `{ok:false,status:'error',reason}`。
  - 快照 `cheatDerived` ≡ `buildSnapshotFromRows(same rows, same meta).derived` 逐位一致（AF 门复用）。
- `evaluateFactorBp(prebuilt, context={}, opts={})`：见 §3.6；`opts.stuffingOnly`、`opts.writeRow`、`opts.deferWriteRow`；落行 `buy_point_analyses`（`persist=false` 零写）。
- `gateBuyPoint`：factorMode 直跑 `_chain`（无 inflight/awaitMs 竞速）；`_chain` 在因子代路径用 `answerBuyPointQuestions`（BPF3）与 `buildBuyPointObservation`；旧 Jev 路径不迁。

### 7.2 `CheatCheckService`（`src/market-analysis/CheatCheckService.js`）

> 归属：`CheatCheckService` 全服务（含 `actFrontRoute`/`_actFrontFactorFromPrebuilt`/`_actFrontFactorChain`/因子门）权威=`cheat-analysis.md`；本 spec 仅登记 responder 接线契约。

- `factorMode = deps.factorMode===true`；`_version = factorMode ? 'CF1' : …`；`_factorJudge = deps.factorJudge || judgeCheatFactor`；`_actFrontFactorJudgeFull = deps.actFrontFactorJudgeFull || judgeActFrontFactorFull`。
- `gateBuyPoint` 入口早退（在 `_factorMode` 分支前）：`_enabled===false` → `{status:'disabled'}`；空/非字符串 token（`String(tokenAddress||'').toLowerCase()` 为空）→ `{status:'invalid_token'}`；随后 `stats.gateNoted++`，再进 `_factorMode → _factorGate()` 或旧链（L360-368）。
- `gateBuyPoint` factorMode → `_factorGate()`：调用 `judgeCheatFactor()`（不传 opts/ruleset，恒 g23）→ 统计 `factorJudged/gateGraded` → 返回 analyzed 行（含 `model`）；异常 catch → `stats.factorErrors++` + WARN `因子代作弊门判定异常（fail-open 放行）` + `{status:'fail',reason:'factor_error'}`。**不拉数、不落表、无粘滞/拉黑/冷却/inflight/竞速/豁免变换**。
- `evaluateActFront` factorMode：`opts.prebuilt.ok===true` → `_actFrontFactorFromPrebuilt`；否则 `_actFrontFactorChain`（拉数/冷却/minTicks/快照 → `actFrontRoute`；因子代链不建 state，state 是旧 Jev 链产物）；预门 `pull.anchorTickCount < _minTicks` → `{status:'insufficient_ticks',anchorTickCount}`（stats `actFrontRouted.fail_open++`）；`opts`/`_gateActStageCold`/`stallRestart` 见 §3.5。
- `actFrontRoute` 导出（纯函数）；`CHEAT_CHECK_DEFAULTS` 等配置属其他 spec。

### 7.3 `TpaGateService` / `tpa-gate.js`（只读接口）

- `evaluate` 返回 `{status:'assessed', pass, hit, code, ...数值字段, lines, convictionLines, model}` 或 `{status:'insufficient_data'|'fail', reason?, ...}`；`buildTpaGateRow(activation,tpa)` 权威见 `tpa-sell-gate.md`（§3.2；本 spec 仅 §4.7 slim 注入接口）；`buildTpaFactorsSnapshot(tpa)` 仅 `assessed` 产 `TPAPre_*` 快照（归 TPA spec/引擎）。
- gate-layer 只消费 `hit/status/code` 及透传字段；TPA 判据/conviction 细节不属本 spec。

### 7.4 BP mapper（`buy-point-result-mapper.js`，只读契约）

- `buildBuyPointObservation(answers, anchors)` 产物：`{dimensions, assessment:{bucket,prob,rule[,exempt]}, anchors:flat+...}`；BPF3 下 dimensions 全 null；塞单门 `STUFFING_MAX_EQ_WALLETS=8`；`CHIP_GATE_ENABLED=false`。BP 服务 `evaluateFactorBp` 使用该产物；`gate-layer` 只消费 `status/assessment.bucket/anchors`（及 `stuffingEqWallets`/`policy`/`participantProfile` 透传）。

---

## 8. 29 个 pointType 的 policy 差异与逐类型参数化测试清单

数据源：`point-type-router.js POINT_TYPES` 与 `pointtype-arm-matrix.json` 逐字一致（Node 核对 `polMatch=true`：29/29）。引擎 `_gateLayerEvaluate` 的 FP 选项映射规则：
- `armClass='cheat'` ⇔ `activation.fp==='cheatOnly'`；
- `armExempt=activation.fpExempt` ⇔ `activation.fp!=='skip' && fpExempt.length>0`（⚠ skip 模式不传 armExempt 给 FP，只用 armAllow 过滤；`gatePolicy.exempt` 仍由 FP 内部 opts.armExempt 决定——engine 对 skip 不传 armExempt，**但 `evaluateFactorPreBuy` 的 gatePolicy.exempt 取 opts.armExempt**；js 里 engine 明确 `activation.fp !== 'skip' && fpExempt.length` 条件；若 skip 且 policy 有 exempt，engine 不传 → 实际不生效）；
- `armAllow=fpActiveArms` ⇔ `activation.fp==='skip' && fpActiveArms.length>0`；
- `armAdd=fpActiveArms` ⇔ `activation.fp!=='skip' && fpActiveArms.length>0`；
- 恒 `pruneInactiveArms:true`；`trendFactors:ctx.fireFactors`。

逐类型表（`gates` 数=用 `gateActivated(engine opts)` 在各类型 policy 上得到的**激活门 id 数**，仅用于参数化断言；实际门行受 `usage.fp` 裁剪：`skip+无激活臂` 时 FP 不计算/不落行，尽管 `gateActivated` 对常规两门仍返回 true）：

| # | pointType id | active | policy（矩阵原文摘要） | 解析 activation（fp/tpa/af/cheat[规则]/bp） | usage（fp,tpa,af,cheat,bp） | 激活门 id（gateActivated 数/清单要点） |
|---:|---|---|---|---|---|---|
| 1 | downtrend_recovery_reentry | false | `{factorCheckArms:'skip',actFront:'pass',cheatCheck:'skip',buyPoint:'stuffingOnly'}` | skip/skip/pass/skip[g23]/stuffingOnly | F,F,F,F,T | 2（常规 fam_holding, holder_trend_loss；但 usage.fp=false → 实际 FP 不跑） |
| 2 | stall_recovery_reentry | false | 同 #1 | 同上 | F,F,F,F,T | 2（同上） |
| 3 | famous_holder_cold_pit | false | `{factorCheckArmExempt:['act_low','holder_trend_loss','arb_bot_holdings'],factorCheckArmActivate:['prior_buyers_gone'],actFront:'pass',cheatCheck:'g23NoSlowGrind',buyPoint:'stuffingOnly'}` | all/skip/pass/active[g23NoSlowGrind]/stuffingOnly | T,F,F,T,T | 2（fam_holding, prior_buyers_gone；holder_trend_loss 被豁免；act_low/arb_bot_holdings 死名） |
| 4 | strongbacker_solo_dance | false | `{actFront:'pass',cheatCheck:'g23NoE',factorCheckArmExempt:['fam_holding_thin','oversell_residual']}` | all/skip/pass/active[g23NoE]/full | T,F,F,T,T | 2（fam_holding[dumping 仍可拦], holder_trend_loss） |
| 5 | suspected_weak_zhuang | false | `skip` + 15 activate（wash_wallet_cluster,fam_holding_thin,fam_holding_dumping,holder_trend_loss,split_buy_mid,gap_split_shape,late_reheat,crowd_buy_in,rise_leg_too_short,rise_leg_start_high,tiny_buy_crowd,dust_padded_crowd,launch_bundle_dom,dev_unwound,mm_holder_stall） | skip/skip/pass/skip[g23]/stuffingOnly | T,F,F,F,T | 14（15 码去重到 14 门；fam_holding 含两码） |
| 6 | smart_money_trend_climb | false | 同 #5（弱庄/聪明钱=family 公共清单） | 同上 | T,F,F,F,T | 14 |
| 7 | steady_trend_climb | false | #5 + `market_newborn_hot`（16 码） | 同上 | T,F,F,F,T | 15 |
| 8 | market_maker_rhythm_pit | **true** | `skip` + 6 activate（mm_micro_bundle_streak, mm_first_block_small_bundle, mm_uniform_buy_amount, mm_dev_partial_sell, mm_thin_main_blocks, mm_small_bundle_share_high） | skip/skip/pass/skip[g23]/stuffingOnly | T,F,F,F,T | 6 |
| 9 | market_maker_low_pit | false | 同 #8 | 同上 | T,F,F,F,T | 6 |
| 10 | mm_early_organic_momentum | **true** | 13 activate（mm_heavy_sell_pressure, mm_giant_buy_block, mm_big_buyer_dumping, mm_dev_partial_sell, mm_exact_roundtrip, mm_thin_main_blocks, mm_holder_stall, mm_holder_recent4_no_growth, mm_early_huge_block_buy, mm_small_bundle_share_high, mm_post_peak_small_buy_dominant, organic_dev_selfbuy_high, organic_max_block_buy_wallets_low） | 同上 | T,F,F,F,T | 13 |
| 11 | high_momentum_cool_turnover | **true** | 15 activate（mm_heavy_sell_pressure, mm_giant_buy_block, mm_big_buyer_dumping, mm_dev_partial_sell, mm_exact_roundtrip, mm_thin_main_blocks, mm_holder_stall, mm_holder_recent4_no_growth, mm_early_low_exact_sell, dev_unwound, mm_small_bundle_share_high, mm_post_peak_small_buy_dominant, hmct_sybil_cluster_thin, hmct_chg30_overextended, hmct_holders_ex_dust_low） | 同上 | T,F,F,F,T | 15 |
| 12 | mm_early_organic_absorption | false | 同 #10（13 activate） | 同上 | T,F,F,F,T | 13 |
| 13 | market_maker_regular_pit | **true** | 28 activate（见矩阵 L310-339：heavy_sell,notorious,giant,double_giant,dumping,fast_block_pull,pulse_leg,burst_then_dry,holder_stall,multi_wallet_bundle,exact_roundtrip,big_block_buy,first_block_pump_fade,thin_main_blocks,tail_quiet,low_block_liquidity,micro_bundle_streak,uniform_buy_amount,dev_partial_sell,holder_recent4_weak,machine_net_buy_heavy,reg_blk_net_buy_weak,reg_act15s_overheated,reg_post_gap_buy_thin,reg_effective_buyers_thin,small_bundle_share_high,post_peak_small_buy_dominant,reg_launch_bundle_cluster_dom） | 同上 | T,F,F,F,T | 28 |
| 14 | mm_early_sellpoint_block | false | `skip` + `factorCheckArmActivate:[]` | skip/skip/pass/skip[g23]/stuffingOnly | **F**,F,F,F,T | 2（gateActivated 常规；usage.fp=false → FP 整门直通，无 FP 行） |
| 15 | mm_early_sellpoint_famous | false | 同 #14 | 同上 | F,F,F,F,T | 2（同上） |
| 16 | mm_early_sellpoint_peakcap | false | 同 #14 | 同上 | F,F,F,F,T | 2（同上） |
| 17 | mm_early_sellpoint_effective_buy | false | 同 #14 | 同上 | F,F,F,F,T | 2（同上） |
| 18 | mm_early_absorption_rebound | false | 同 #14 | 同上 | F,F,F,F,T | 2（同上） |
| 19 | mm_early_sellpoint | **true** | `skip` + 2 activate（mm_early_sellpoint_famous_sell_high, mm_early_fall_leg_stale） | skip/skip/pass/skip[g23]/stuffingOnly | T,F,F,F,T | 2 |
| 20 | mm_early_confirm | **true** | `skip` + 35 activate（confirm_age_stale + **8 做市门**，mm_heavy_sell_pressure, mm_notorious_holder, mm_giant_buy_block, mm_double_giant_block, mm_big_buyer_dumping, mm_fast_block_pull, mm_burst_then_dry, mm_holder_stall + 其余 26 项：mm_early_high_ath, mm_early_low_exact_sell, thin_main_blocks, micro_bundle_streak, uniform_buy_amount, dev_partial_sell, no_buyer_after_first_wave, post_peak_dry, first_big_buy_blocks, first_big_buy_stale, launch_break_big_age, holder_recent4_no_growth, holder_fast_drawdown_rebound, early_real_holders_thin, early_wave_crowd, early_first_block_pump, early_weak_momentum, early_never_dipped_floor, early_low_block_net_buy, early_holders_crowded, early_post_peak_liq_high, early_block_liq_uniform, early_age_since_first_big_buy_recent, early_same_wallet_roundtrip, small_bundle_share_high, post_peak_small_buy_dominant；**含 3 个 CONFIRM_GATE_SKIP 码** mm_micro_bundle_streak, mm_uniform_buy_amount, mm_dev_partial_sell，其余 9 skip 码不在列表） | 同上 | T,F,F,F,T | 35 |
| 21 | late_pit_shakeout_reclaim | false | `skip` + 6 activate（exact_roundtrip, micro_bundle_streak, uniform_buy_amount, dev_partial_sell, recent_block_rise, top2_bundle_hold_low） | 同上 | T,F,F,F,T | 6 |
| 22 | market_maker_late_pit | **true** | `skip` + 10 activate（mm_late_no_pit_drop, exact_roundtrip, micro_bundle_streak, uniform_buy_amount, dev_partial_sell, recent_block_rise, top2_bundle_hold_low, late_weak_rebound_pit, small_bundle_share_high, post_peak_small_buy_dominant） | 同上 | T,F,F,F,T | 10 |
| 23 | unfired_low_activity | false | `{factorCheckArmExempt:['act_low'],factorCheckArmActivate:['crowd_buy_in','rise_leg_absent','spike_end_entry']}`（无 factorCheckArms 键） | all/skip/active/active[g23]/full | T,F,T,T,T | 5（fam_holding, holder_trend_loss, crowd_buy_in, rise_leg_absent, spike_end_entry；act_low 死名） |
| 24 | quiet_hold_low_turnover | **true** | `skip` + 1 activate（quiet_hold_post_bigbuy_churn_high），`buyPoint:'skip'` | skip/skip/pass/skip[g23]/skip | T,F,F,F,**F** | 1 |
| 25 | high_hold_retail | false | `skip` + 20 activate（hhr_price_vs_mean180_low, high_hold_peak_dry, high_hold_long_gap, high_hold_60s_band, high_hold_mean180_premium, high_hold_thin_roundtrip, high_hold_thin_turnover, high_hold_ma60_deep_fall, high_hold_near_peak_high_cap, high_hold_holder_shrink, high_hold_gap90, high_hold_launch_mcap_dump, high_hold_sell_tick_heavy, high_hold_act90_heavy, high_hold_anchor_whale_buy, high_hold_net_buy_negative, high_hold_sybil_cluster_overhang, high_hold_burst_wave_sell_heavy, high_hold_launch_big_buy_thin, high_hold_rise_concentration_low） | skip/skip/pass/skip[g23]/stuffingOnly | T,F,F,F,T | 20 |
| 26 | epr_absorption | **true** | `skip` + 3 activate（epr_abs_fall_stale, epr_abs_max_block_buy_wallets_low, epr_abs_mcap_from_peak_high） | 同上 | T,F,F,F,T | 3 |
| 27 | early_pullback_hold_refined | **true** | `skip` + 6 activate（epr_rebound_chase_5s_high, epr_gmgn_crowd_high, epr_launch_below_140, epr_launch_above_240, epr_lifetime_volume_high, epr_first_block_pump） | 同上 | T,F,F,F,T | 6 |
| 28 | early_sell_absorption_rebound | false | `skip` + `activate:[]` | 同上 | F,F,F,F,T | 2（usage.fp=false） |
| 29 | normal | **true** | `{}` | all/skip/active/active[g23]/**full** | T,F,T,T,T | 2（fam_holding, holder_trend_loss；AF/cheat/BP 全门） |

**逐类型参数化测试清单（Rust 建议）**：
- 对每类型从 fixture `fp_point_type_policies`（含 29 条 policy 原文）构造 `resolveGateActivation/gateUsage`，断言上表解析值与 `gateActivated` 激活门集合（按 policy 顺序/集合与 JS 逐位）；测试名 `test_policy_resolution_<id>` 或表驱动 `test_all_29_point_type_policies`。
- 对每类型跑一组固定快照（正常/FP 命中/多臂同命中/AF low/AF burst/cheat cheat/cheat unhealthy/BP poor/取数失败）过 `decideGateLayer`，断言 `pass/primary/sections 状态/rows 集合与顺序/faProjection/writeBpRow/t189SbwBurst`；`inactive` 18 类型同样全覆盖（临时在 fixture 中把 `active` 视为 true 不影响 policy→门映射，因为 policy 数据独立；点类型分类切换在 point-type-routing spec 覆盖）。
- 对每类型 `evaluateFactorPreBuy`（用 engineOpts(policy) + prune=true）在“全键命中表”（每臂一个可命中值）下断言 `reason/arms/rawHits/gates`：`skip+空激活` 类型（#1/#2/#14-#18/#28）不调 FP，断言 `decideGateLayer` FP 段为 `policy_pass` 且无 FP 行；armed skip 类型断言只算 allow 内臂（`pruneInactive` 行数=激活门数）；all+add 类型（#3,#4,#23,#29）断言常规链+add 并存。
- `stripConfirmGateSkipArms` 实测：`mm_early_confirm` policy **35→32**（与 12 skip 码交集仅 3 码：`mm_micro_bundle_streak, mm_uniform_buy_amount, mm_dev_partial_sell`；原对象不改）；`market_maker_regular_pit` policy **28→17**（交集 11 码：`mm_multi_wallet_bundle, mm_exact_roundtrip, mm_big_block_buy, mm_first_block_pump_fade, mm_tail_quiet, mm_low_block_liquidity, mm_micro_bundle_streak, mm_uniform_buy_amount, mm_dev_partial_sell, mm_holder_recent4_weak, mm_machine_net_buy_heavy`）。fixture 必须录制剥离前后数组逐项（id `strip_confirm_gate_skip_arms`）。
- 验收：29/29 解析一致、19 个 active/inactive 组全过、fixture id `fp_policy_activation_table`、`fp_point_type_gate_behavior`。

---

## 9. 停用模块耦合与默认值/空值投影

1. **叙事/Jev v1（不迁）**：FP 119 臂不读任何 narrative 键；`evaluateFactorPreBuy` 无 `narrativeCallCondition`/`narrativeTriggerCondition` 逻辑。条件串/因子表中 narrative 键（`narrativeRating=null`、`narrativeCategory=null`、`narrativeRounds/RetryDue` 等）由 FA 默认投影；本 spec 不消费。`module-registry` 的 `cheatCheck/actFrontGate/buyPointCheck v1`（Jev）按 §5.3 fail-fast 拒绝；`factorCheck v1`/`pointType v1` 是纯代码，照常解析。
2. **已删 28 门（retail_pvp/CD 等）**：代码已无判据；`FACTOR_GATE_CATEGORY_BY_ID` 保留历史键只为旧信号页归类（`factorGateCategory` 对它们仍返回类别，但新信号 `gates` 永不出现这些 id）；`policy` 中残留 `act_low`/`arb_bot_holdings`/`oversell_residual` 为合法惰性字符串（validator 允许未知臂码；`filterArmsByClass` 不匹配即无操作）。**不得为它们恢复判据**（Q1 已关闭）。
3. **保留旧判据导出**：`judgeMaliciousDump`/`judgeCrashNumeric`/`judgeCrashForm` + 常量仍导出；不进门链、不产门行；`scripts/buy-point/run.mjs` 观测仍调用前两者；`_test_crash_form_gate.cjs` 锁 `judgeCrashForm` 真值表并要求 FP 门链不拦。Rust 必须保留纯函数等价实现（否则脚本/离线统计漂移），但标注非门链。
4. **active:false pointType（18 个）**：分类跳过只影响类型命中/回落，**不影响 policy 数据与门语义迁移**；Rust 须迁全部 29 policy 映射（§8），测试用 fixture 临时启用全部类型/臂；不得以 inactive 裁剪代码。
5. **dormant 臂（10 个全注册表零引用）**：`ACTIVATION_ONLY_ARM_CODES` 与 `GATE_ARM_CODES` 必须保留，`gateActivated` 在 allow 含它们时仍可激活（临时开启对拍）；默认无任何类型激活。它们的单测（如 `_test_qhlt_filter_arms` A4/A5、`mm_pure_pair` C6、`high_hold_gate_arms` C3 等）验证 dormant 保留。
6. **GMGN/AVE/外部 API**：FP 不调 API；`epr_gmgn_crowd_high` 只读 FA 键 `gmgnUserPct`（FA 已算或 null；无键/非有限 fail-open）。`gmgnPreBuy`/`gmgnWalletStats`/`accountHealthCheck`/`gmgnEntryCheck` 与本模块无关。
7. **OPB / 叙事 / gang**：不涉及；`factor-pre-buy-check.js` 无平台分支、无 gang 特判。
8. **Gate 0 排除项对拍要求**：纯解析留 `richer-strategy`（v1 三模块可解析 D3.81/AF1/BP69，与 JS oracle 逐位一致）；运行时执行入口按 §5.3 Gate 0 fail-fast 拒绝 v1 三模块（`GATE0_JEV_V1_MODULE_EXCLUDED`）；fixture 分 `pure_resolver_parity`（T2）与 `runtime_v1_gate_table`（M3/M2）两条录制；所有停用模块键默认值不参与 FP 判据，fixture 需对含全 null 因子表与缺键因子表的 `evaluateFactorPreBuy` 结果锁 bit 一致。

---

## 10. Fixture 需求（建议存放在 `rust/fixtures/analysis/factor-checks/`）

所有 fixture 由零 DB/零网络 Node 录制（或 Rust 双跑对拍），**录制器只调用真实 JS 导出/服务，不得手写期望**；建议录制器 `scripts/rust-parity/record-factor-checks-fixtures.cjs`。**特殊值编码（沿用 T4 harness / `scripts/rust-parity/core-fixture-codec.cjs`）**：输入/输出中的 `NaN`、`±Infinity`、`-0` 用 `{"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}`；`undefined` 用 `{"$jsUndefined":true}`；缺失键用省略键。比较规则：对象键序无关（除明确有序对象按 fixture 序列化序），数组顺序敏感，`缺失 ≠ null ≠ undefined`，`$jsNumber` 按精确语义（NaN/符号 Inf/-0 与 0 区分），数值无浮点容差（逐位）。所有 fixture 文件位于 `rust/fixtures/analysis/factor-checks/`，由 `fixture-index.json` 登记 `{id, file, caseCount, sha256}`；`compare.cjs` 的 schema 建议含 `id`/`expected`/`$jsNumber`/`$jsUndefined` 标签（复用 core fixture schema v1）。建议 fixture 文件与 id：

### 10.1 `registry_constants.json`

| fixture id | 内容 | 期望（Node 实测） |
|---|---|---|
| `fp_version_constants` | `FACTOR_PREBUY_VERSION`、`CHEAT_FACTOR_VERSION`、`ACT_FRONT_FACTOR_VERSION`、`BUY_POINT_FACTOR_VERSION`、`GATE_LAYER_VERSION`、`GATE_CHAIN`、`DEFAULT_BP_PASS_LEVELS`、`AF_REJECT_PATHS`、`AF_SKIP_CHEAT_PATHS` | FP183 / CF1 / AF3 / BPF3 / GL2 / `["fp","tpa","af","cheat","bp"]` / `["good","neutral"]` / `["reject_low","reject_ultra","reject_wash"]` / `["burst_exempt","restart_exempt","high_skip"]` |
| `fp_gate_arm_codes_exact` | `GATE_ARM_CODES` 全对象 + `gateIds`(119) + `armCodes`(120) + `activationOnly`(117) + `confirmGateSkip`(12) | `registrySha=sha256(JSON.stringify(GATE_ARM_CODES))`=`0704d1c6af8854e066b6984e6982bcad9790da4fadbe31327b42d8cbd84a1a9e`；`activationOnlySha=sha256([...ACTIVATION_ONLY_ARM_CODES].join("\n"))`=`56ef1908a6a6520b148c64c1110f9cab16d1000177f680e30d46aa5e492e9892`；`armCodes = Object.values(GATE_ARM_CODES).flat()`（registry 键序 + 子码序，120 项）；`gateIds = Object.keys(GATE_ARM_CODES)`（附录 A 键序，非排序）；`activationOnly` 按 `ACTIVATION_ONLY_ARM_CODES` Set 插入序、`confirmGateSkip` 按 Set 插入序；键序=`registry_order`（§10.2） |
| `fp_gate_row_order` | 默认快照未裁剪 `gates.map(g=>g.id)`（119 项） | `rowIdsSha=sha256(gates.map(g=>g.id).join("\n"))`=`a81c4e6c8633e79842691df1b4a51219e9b7874ca2ff414b44a19514a63839bf`；顺序见 §2.4 表 |
| `fp_gate_labels_categories` | 119 项 `id:label` + `FACTOR_GATE_CATEGORIES`(9) + `FACTOR_GATE_CATEGORY_BY_ID`(152 键，全量) | `rowLabelsSha=sha256(gates.map(g=>g.id+":"+g.label).join("\n"))`=`ede593833f9b67fc1785fd8561dbc92ccd76b92b7cb522989751d152f1d6c0b9`；`catsSha=sha256(JSON.stringify(FACTOR_GATE_CATEGORIES))`=`7ecaa898692ea819b86ea115de804d21180177a2b7d1e9a3a94c92a572c3a268`；`mapSha=sha256(JSON.stringify(FACTOR_GATE_CATEGORY_BY_ID))`=`decdfb6bcf5b41b4aca774e1352a3ae587bf7da68b889d0ceacc6451a1ec2f3b`；category 计数 `{liquidity:13,participation:35,entry:47,dumping:7,famous:2,anti_cheat:3,organized:12}` |
| `fp_legacy_exports_absent` | 已删 28 门名 + 24 旧函数名 | 全部不在 GATE_ARM_CODES / 无导出（负例） |
| `fp_retained_judges_present` | `judgeMaliciousDump`/`judgeCrashNumeric`/`judgeCrashForm` + 常量 | 导出在场；非门链（`evaluateFactorPreBuy` 不引用） |

### 10.2 `orders_and_hashes`

- `registry_order`：`GATE_ARM_CODES` 键序 119（逐字，Node 录制）。
- `onlyHits_order`：§2.3 的 117 码顺序（`onlyHits` 顺序；解析自源码，Node 校验 117 唯一）。
- `gate_row_order`：§2.4 表顺序（119）。
- `confirm_gate_skip` 12 码顺序（见 §2.2.1）。
- 这些顺序影响 `arms`/`reason`/`rawHits`/`gates` 输出，fixture 必须逐项序列化而非仅集合比较。

### 10.3 `fp_arms_boundary.json`（119 门全量参数化）

- 每条门/臂至少 **6 例**：`hit`（阈值恰线）、`hit_inside`、`miss_below`、`miss_above`、`fail_open_null`（所有依赖键 null）、`fail_open_missing`（空 trendFactors/空 snapshot 对应缺键），对快照臂额外 `capped/corrupt`（缺 tok / 缺 dt / 缺 wallet / outlier）。建议固定生成器：对每臂按其阈值±ε 与运算符合成；当前实测样例见 §2.7，可直接转用例。
- `hit` 期望：通过 `evaluateFactorPreBuy(clean, {armAllow:[code], pruneInactiveArms:true, trendFactors})` 记录 `{pass, reason, rawHits, gates（该臂行 value/hit/blocked/code）}`；另录未激活 `pruneInactive:false` 的 `hit/activated:false/blocked:false` 行。
- **多码门 armAllow 行查找映射**：5 个臂码名 ≠ 门 id（`wash_wallet_cluster→wash_wallet`、`split_buy_mid→split_buy`、`gap_split_shape→gap_split`、`fam_holding_thin/dumping→fam_holding`）。测试从 `armAllow:[code]` 查门行必须经 `GATE_ARM_CODES` 反查门 id（`Object.keys(GATE_ARM_CODES).find(id => GATE_ARM_CODES[id].includes(code))`）或按返回行 `code` 匹配（fam_holding 命中行 `code`=命中臂码，未命中 `code:null`）；**不得** `gates.find(g => g.id === code)`（会错配/undefined）。
- **非有限数边界**：6 个无 finite 守卫臂（§2.1.2）必测 `NaN`/`+Infinity`/`-Infinity`（fixture 输入用 `$jsNumber`）：`wash_wallet_cluster`/`gap_split_shape`/`late_reheat`/`holder_trend_loss`/`launch_bundle_dom` 的 `+Infinity` 可满足比较（`launch_bundle_dom` value `捆绑块占开盘买入Infinity%`）；`split_buy_mid` bnb=Infinity 不命中（`<1` false）；`NaN` 恒不命中；finite 臂遇 Infinity 必须不命中（如 `mm_giant_buy_block`）。
- 多键组合臂（若/或/豁免）：每豁免分支正反例；`mm_pure_pair_share` 必须含 typical_mm 全过/单键越线/缺键（缺键不豁免照拦）与 solo_sell 同理（typical_mm 5 键：`blockGapLe1Pct16,maxBlockBuyBnb,blockLiquidityCv,blockLiquidityMedBnb,bigBuyersCount`；`bundle2WalletBnbSharePct` 为外层门槛）；`mm_low_block_liquidity` 豁免两键恰线；`mm_early_huge_block_buy` 豁免缺 cv/med；`mm_small_bundle_share_high` 豁免缺键；`hmct_sybil_cluster_thin` 三证据分支；`high_hold_launch_mcap_dump` 非法输入（mc<=0/fp<=0/cp<=0）。
- 专门 fixture：`fp_famous_danger_table`（thin/dumping/follow 边界/roster/branch/trace）、`fp_prior_buyers_gone_table`（含触发窗 cut===dt、尘行、tok 缺失立即 fail-open、capped、舍入 holdPct、钱包原样键）、`fp_last_min_buy_stats_table`（窗界 exclusive/inclusive、含尘、坏行、占比舍入、全 null）、`fp_dust_padded_crowd_complement`（两臂互补/并集、baseHit 留痕、capped 不拦）、`fp_holder_shrink_table`（峰秒、并列峰、outlier、dust、tok/wallet 缺、growthPct 舍入、capped）、`fp_retained_judge_malicious_dump_table`、`fp_retained_judge_crash_numeric_table`、`fp_retained_crash_form_table`（A1-A12 全分支，来自 `_test_crash_form_gate`）。

### 10.4 `fp_activation_modes.json`

- 四种模式夹具（来自 `_test_gate_layer` A / `_test_fp_arm_add_mix` / `_test_fp_arm_prune`）：
  - 默认全臂：fam thin / fam dumping / follow exempt / holder_trend_loss 单真·双真 / fam+holder 同中（arms 顺序与 reason 优先）；`armExempt` 单豁/双豁；`armClass:'cheat'`（常规全放行）。
  - allow 替换式：`['wash_wallet_cluster']`、`['high_hold_peak_dry']`、allow 含 `fam_holding_dumping` 而命中 thin（pass 但 activated true 边界）、allow 含 fam+holder 同中（reason=holder_trend_loss）、allow+armExempt。
  - armAdd 叠加式：unfired `{armExempt:['act_low'],armAdd:['crowd_buy_in','rise_leg_absent','spike_end_entry']}`；fam 命中 + add 臂未命中（仍 fam 拒）；fam+add 同中（reason fam、两行 blocked）；add+exempt 撤。
  - pruneInactive：`prune=true` vs false 对每策略（29 policy）全快照集合 `pass/reason/arms` 与拦截行为（blocked 门/rawHits 相关）不变；`gates` 只含 activated；未激活显式臂不计算（可利用 `armAllow` 仅激活单臂断言 `rawHits`/行数=1；直读行 build 时仍算但输出被滤）；`armAllow` 空/缺时 FP 不计算由 gate-layer usage 测。**对拍不得断言整对象相等**：`prune=true` 且 allow 不含常规码时 `regularNeeded=false` → famous 置 disabled（`{hit:0,branch:'disabled',reason:null,trace:{}}`、`trace.fam='disabled'`），而 prune=false 同快照 famous 可 hit；只比 `pass/reason/arms` 与拦截行为，不比 `famous`/`trace`/完整 verdict。
  - fuzz 生成器：固定种子（建议 `mulberry32(20261228)`）生成 ≥2000 个快照×opts 组合，逐位比较 JS 与 Rust 的 `pass/reason/arms/rawHits/gates`（含 value/line/code/顺序）；随机值覆盖 ±ε、0、负、`$jsNumber` NaN/±Inf/-0、缺键、null、字符串/布尔。
  - 边界：`armAllow:[]` 与 `armAdd:[]` 等价缺省；`armAllow` 与 `armAdd` 同传（allow 优先）；`armExempt` 非数组/空；`armClass:'all'`/垃圾字符串按 null；`enableFamous:false`。

### 10.5 `responders.json`

| fixture id | 内容 |
|---|---|
| `fr_versions_models` | CF1/AF3/BPF3 + factorModel 三值 |
| `fr_build_observation` | 默认/空对象/部分题/activity_level 各值/未知 id/anchors null vs 对象；期望完整键序与值（§3.2） |
| `fr_judge_cheat` | `judgeCheatFactor(null)` 全输出（含 10 levels/10 buckets/57 anchors 全 null，model）；ruleset `g23`/`g23NoE`/`g23NoSlowGrind`/`bogus`/缺失；断言 rawGrade/ruleset 仅有效非 g23 在场；`unhealthyGrades` 缺席 |
| `fr_judge_act_front` | `null` / `{}` / `{derived:{}}` / 真实 derived 样本（来自 `_test_factor_responders` B4/B5、`_test_act_judge` 样本：low/mid/high/ultra、burst none/burst、no_evidence）；四键版 vs full 版；arm/trace 一致 |
| `fr_answer_buy_point` | 空快照/带 crash 形状/任意 buyDerived → `{answers:{},model:'factor@BPF3',usage:null}`；下游 mapper 断言（dimensions 五键 null、塞单 8/7/缺锚、crash 形状不拦） |
| `fr_service_factor_paths` | `CheatCheckService({factorMode:true})` gateBuyPoint 正常/异常 fail-open；evaluateActFront prebuilt 形状（assessed/reject/burst_exempt/high_skip/insufficient_ticks/fail/no_cheat_derived）；`BuyPointCheckService` evaluateFactorBp stuffingOnly/full、writeRow/persist 隔离、factorMode 缺省 false |

### 10.6 `gate_layer.json`

- `gl_policy_resolution`：29 注册表 policy + **9 自定义**（空、FP直通、FP作弊类、AF直通、作弊门跳过、BP直通、全直通、FP直通+BP全门、**自定义 tpa active**）→ `resolveGateActivation`/`gateUsage` 精确对象（仅解析，用于 policy→activation 映射；**与下一项 C 段 37 policy 不同**）。
- `gl_decide_matrix`：复刻 `_test_gate_layer` C 段穷举——取数 5 态 × **37 policy**（29 注册表 policy + 8 自定义：空 / FP直通 / FP作弊类 / AF直通 / 作弊门跳过 / BP直通 / 全直通 / FP直通+BP全门；**无 tpa active**）× FP 4 态（ok）/1 态（取数失败）× AF 12 态（ok）/1 态 × cheat 5 态 × BP 9 态（ok）/1 态 = **80,660 组**。测试 C 段 `fpOptsOf` 对带 `factorCheckArmActivate` 的 policy 一律传 `armAllow`（不区分 skip），与引擎非 skip 传 `armAdd` 不同（§4.8）；fixture 输入须照录该测试口径。断言 `pass, primary, reason, sections 状态与关键字段, faProjection, writeBpRow, t189SbwBurst, skipCheat`。必须包含：FP 拒（后续 TPA not_reached 无 computed；AF/cheat/BP not_reached 带 computed）、AF 拒（fp assessed pass 时 faProjection 仍 `{blocked:0,reason:null}`）、AF burst 让位、cheat cheat/unhealthy 拒、BP poor/insufficient_ticks/insufficient_history/fail/error 拒、tpa hit/insufficient_data/fail/error/skip（能覆盖的路径；tpa active 若要测须另列扩维）、prep 5 态、full skip policy、armed policy 行集。存储建议：完整 sections 逐组录制会过大，可存 `{inputHash, pass, primary, reason, faProjection, writeBpRow, t189SbwBurst, skipCheat, sectionStatuses, sectionsDigest}` 全 80,660 组投影 + 代表样例完整 sections（含 5 取数态/POLICY 全 37 的 pass/primary/faProjection 全字段）+ `sha256` 全量投影锁；生成器与投影 schema 在 fixture-index.json 登记。
- `gl_gate_rows_shapes`：缺省 policy prep ok 的 5 行（2 fp+af+cheat+bp）完整 JSON；armed wash 命中行；TPA active 行；prep 失败 3 行（af/cheat/stuffing，无 fp）；BP stuffingOnly 行；`buildGateLayerSection` 逐键（含 pointType null/对象、snapshot ok/fail）。
- `gl_cheat_info_compact`：`cheatGateInfo`（导出）全字段样例（healthy/cheat/unhealthy/fail/cached/exempt/unblocked/model 有/无）。`compactCheatComputed` **未导出**，不得直接调用 oracle；通过导出的 `decideGateLayer` 输出 `sections.actFrontGate.computed`（assessed / fail / marked / not_reached 分支）与 `sections.cheatCheck.computed`（assessed / policy_pass / skipped_by_act_front / not_reached / fail）路径录制其去空/保留有值（0 不加、空对象不加、全 null map 不加）规则。数字源须用可触发各分支的 cheat 结果（cached/exempt/strongbackerLike/unblocked/levels 有值/全 null）。
- `gl_helpers`：`stuffingEqWallets` 三分支（bp.stuffingEqWallets number / anchors.exactEqualBlockMaxWallets / null/其他）；`summarizeGateLayer`（含 hit:null 的历史行）；`fpEffectivePass`（prep 失败/skip 非 armed/skip armed/fp null/error/assessed pass/fail）；`gateLayerBpPlan` 组合表。

### 10.7 `module_registry.json`

- **`pure_resolver_parity`（T2 `richer-strategy::strategy::module_registry`，既有 T2 测试不改）**：常量 `MODULE_NAMES` 顺序、`FACTOR_GENERATION_KEY='v2'`、`isFactorGeneration` 真值表；`listModuleVersions()` 精确输出；`resolveModules` 合法 5 键（factorCheck v1, pointType v1, 三模块 v2）→ 版本值；`cheatCheck/actFrontGate/buyPointCheck` **v1 → `D3.81`/`AF1`/`BP69` 可解析**（与 JS oracle 实测逐位一致）；`null/undefined` → `{}`；`[]`/字符串/数字 → throw；未知模块名/未知版本键/`factorCheck:v2` → throw（文案逐字 fixture）；`assertModuleKey` 返回值/错误文案。
- **`runtime_v1_gate_table`（M3/M2 运行时执行 gate；§5.3）**：5 模块 × `v1`/`v2`/未知/缺席 × 运行态——`cheatCheck|actFrontGate|buyPointCheck` `v1` → 拒绝 `{code:'GATE0_JEV_V1_MODULE_EXCLUDED', module, key:'v1'}` 与 message 逐字模板；`v2` 通过；缺席通过（该模块停用）；`factorCheck:'v1'`/`pointType:'v1'` 通过；混合包任一排除模块 v1 → 拒；未知键仍由纯解析先抛。入口断言：`resolveStrategyPack`/`BacktestEngine §2.7`/引擎启动/服务构造在解析成功后调 gate，拒时启动失败不 panic。

### 10.8 `policy_activation_table.json`

- 29 行 §8 数据：id/active/policy/resolveGateActivation/gateUsage/engineFP opts/gateActivated 列表；从 `point-type-router.js` 与 `pointtype-arm-matrix.json` 对锁录制（现有 matrix 29/29 policy 匹配；修正 119/120 计数后再生）。

### 10.9 `js_num_and_strings.json`

- 对门行 value/line 中所有 `.toFixed`/数字插值边界的录制：`0.3599/12` 换手 `'3.00%'`、`0.36/12` `'3.00%'`、`-0`、`1e-7`、`1e21`（JS number toString 指数格式）、`NaN`/`Infinity` 在 `d()`（`'NaN'`/`'Infinity'`）；`to_fixed` 舍入平局（如 `1.005.toFixed(2)` 等）——直接引用 `js-numeric.md` fixture 并补本模块实际值。
- **非有限数/特殊值边界编码**：输入/期望中的 NaN/±Infinity/-0 用 `{"$jsNumber":...}`（§10 前言），undefined 用 `{"$jsUndefined":true}`；`prior_buyers_gone` 门行 value 实测：holdPct=20→`（20%）`、25→`（25%）`、100→`（100%）`、23.81→`（23.8%）`、0→`（0%）`、null（有 decent）→`（-）`；缺失分支 reason 存在→括号内 reason，否则 `未评估`；`priorBuyersStats` 空 tick（无 dt）→ `reason:'anchor_missing', decent:null`；有 dt 无合格买入 → `decent:0, reason:null`。
- **坏输入异常**：`evaluateFactorPreBuy(null)` / `(undefined)` / `(clean, null)` 的 TypeError message 逐字 fixture（§2.1.1）；Rust 纯函数返回等价 `JsTypeError`/Err，服务层 catch→fail-open。

---

## 11. 测试锚与基线红清单

### 11.1 核心绿锚（必须在 Rust 移植中逐条覆盖）

| 测试文件 | 覆盖 | 状态 |
|---|---|---|
| `test/_test_factor_prebuy_check.cjs` | A 老门清理回归（28 门不在 GATE_ARM_CODES/新 gates 无 28 门/119 门行/GATE_ARM_CODES 键集一致/旧导出不存在/旧返回段不存在）；B fam_holding 两法/豁免/差集/cheatOnly/旧 fam_harvest 已删/holder_trend_loss；C 显式激活 armed/allow/prune/armAdd/不变式；D 趋势值门已删/FP183/filterArmsByClass/gateActivated | 19/0 绿 |
| `test/_test_gate_layer.cjs` | A FP 纯函数+模糊快照不变量（4 policy）；B service prepareGateLayer 零 DB/三短路/因子门 prebuilt≡旧入口/BP 判定/AF3 prebuilt/四键旧形状；C 决策核穷举对拍 80,660 组（37 policy/5 取数态）+ 门行/汇总/gateLayer 段/cheatGateInfo/零 Date.now；D 引擎编排器（五段/拒因/让位/armed/FA 投影/fpRetry 重评/续跑/源码锁） | 120/0 绿 |
| `test/_test_fp_arm_add_mix.cjs` | T286 事故反证（Set 差集+allow 不抛、叠加式语义、常规链不替换）、F/H/G/T292/T293 臂真值表/激活面/链序/差集/版本锁 | 59/0 绿 |
| `test/_test_fp_arm_prune.cjs` | prune true vs false 逐位不变；未激活显式臂不算不留痕；激活臂照拦；常规链裁剪；gateUsage/decide 裁剪；29 类型策略不变量 | 162/0 绿 |
| `test/_test_factor_responders.cjs` | A 版本；B AF3 null/稀疏 low/mid_full；C cheat CF1（healthy/全 null/规则集差集/未知规则集/反证档位→A/E/N）；D BPF3 空 answers/crash 形状不拦；E 派生包；F service 因子模式（无粘滞/拉黑/落表/异常 fail-open）；G 引擎挂点；H 零依赖锁 | 136/0 绿 |
| `test/_test_crash_form_gate.cjs` | A judgeCrashForm 真值表（A1-A12）；B crash_form 已删出门链/类别保留；C BPF3 不答；D 单一真相源/版本/旧门链挂点已删；E service 端到端 | 30/0 绿 |
| `test/_test_act_judge.cjs` | AF3 judgeActLevel/judgeStallBurstWave 真实样本/反锚/线值 | 绿 |
| `test/_test_act_front_gate.cjs` | actFrontRoute 全分支、AF1 旧 Jev 路径（含 gate 挂点；v1 不迁但源码锁含） | 绿 |
| `test/_test_cheat_grade.cjs` | gradeObservation 规则集/通道/黄金集；`CHEAT_LEVEL_SCORES` 常量 | 142/0 绿 |
| `test/_test_holder_concentration_factor.cjs` | judgeHolderConcentration 全分支（归 richer-fa T4h） | 24/0 绿 |
| 臂专属测试（约 100 个，例：`_test_qhlt_filter_arms`、`_test_wp_combo_k_arms`、`_test_wp_k5_thresholds`、`_test_mm_giant_buy_block_arm`、`_test_mm_pure_pair_arm`、`_test_wash_wallet_arm`、`_test_prior_buyers_gone_arm`、`_test_dust_padded_crowd_arm`、`_test_tiny_buy_crowd_arm`、`_test_high_hold_gate_arms`、`_test_mm_holder_history_gates`、`_test_epr_*`、`_test_mm_early_*`、`_test_mm_*_arm`、`_test_hmct_*`、`_test_high_hold_*`、`_test_seed_*` 等） | 每臂真值表/激活面/门行/镜像/源码锁 | 除下表外均绿 |

（注：每门/臂至少 1 个测试文件引用，已用脚本核对 119 门零遗漏；代表性映射：`mm_pure_pair_share`→`_test_mm_pure_pair_arm`，`wash_wallet_cluster`→`_test_wash_wallet_arm`，`prior_buyers_gone`→`_test_prior_buyers_gone_arm`，`tiny/dust`→`_test_tiny_buy_crowd_arm`/`_test_dust_padded_crowd_arm`，`qhlt 4 臂`→`_test_qhlt_filter_arms`，`wp combo K 4 臂`→`_test_wp_combo_k_arms`，`K5 14 阈值`→`_test_wp_k5_thresholds`。）

### 11.2 基线红（27 个，均为陈旧断言，需 QA 逐条确认）

| 测试 | 失败概要（实测 2026-12-24） | 归类/备注 |
|---|---|---|
| `_test_factor_gate_categories` | A2 映射对象键序比较（键集相同，顺序末 10 键不同：`hmct_holders_ex_dust_low` vs `hhr_price_vs_mean180_low`）；C1/C2/C4 硬编码分块门数（测试期望参与结构 30 门、点位形态 35 门；实际分类计数 `{liquidity:13,participation:35,entry:47,dumping:7,famous:2,anti_cheat:3,organized:12}` → 分块实际 35/47 等）；D1 两条 PT333 快照夹具 | 陈旧计数/键序夹具；**不是判据错误** |
| `_test_entry_premise` | I1 `DEF.POLICY` 与现注册表 mm_early_confirm policy 深度不等（新增 confirm_age_stale 等臂） | 陈旧 policy 副本 |
| `_test_high_hold_gap90_arm` | C1/D1/D2 policy 末尾臂/版本 FP140/PT280/模板 `?v=497`/源码锁 | 版本/顺序/模板锁陈旧 |
| `_test_high_hold_gate_arms` | C2/C3/C5 policy 十臂/集合序/新臂（hhr_price_vs_mean180_low 等）未列入；E7 传 `priceVsMean180Pct:0` 现被 `hhr_price_vs_mean180_low<=1.56` 拦（actual 拒 `hhr_price_vs_mean180_low` vs expected 放行）；F5 模板版本/镜像 | 大部分陈旧；E7 是 FP178 新臂带来的**预期行为变化**（测试未跟） |
| `_test_high_hold_launch_mcap_dump` | C1 版本/常量/注册末位；C2 模板/源码锁 | 陈旧 |
| `_test_loop0237_base_arms` | A1 版本/门码总数；C1 sybil 夹具用 25 但当前阈值 40 → 门行未激活；C3 policy 末位/激活面；D1 镜像/模板 | ⚠ C1 阈值代码=40、测试=25（源码注释 18.8 也陈旧）；需确认 40 为现行（K5/FP147 后） |
| `_test_loop0635_base_arms` | A1 版本；A2 末位/激活面；D1 镜像/模板 | 陈旧 |
| `_test_loop1355_base_arms` | D1 镜像/模板 | 陈旧 |
| `_test_market_newborn_hot_arm` | B1 版本/门码总数；C1 源码锁；C2 注册表清单位置 | 陈旧 |
| `_test_mm_big_block_buy_arm` | 版本/常量/门码数/激活面/确认帧 skip 集合/门行末位/源码锁 | 陈旧（阈值 K5 已改 2.6） |
| `_test_mm_burst_then_dry_arm` | A6 门码数/激活集；C2/C3 普通做市清单数；C4 注册表源码形状；D4 门行末位 | 陈旧 |
| `_test_mm_early_same_wallet_roundtrip_arm` | B1/B2/C1/C2 版本 FP178/门码 90/激活位次/模板 | 陈旧 |
| `_test_mm_exact_roundtrip_arm` | 版本/激活面/确认帧 skip/门行末位（阈值 K5 85） | 陈旧 |
| `_test_mm_famous_heavy_arm` | 版本/激活面（T384 停用后测试陈旧）/skip/门行末位 | 陈旧 |
| `_test_mm_first_block_pump_fade_arm` | 版本/激活面/确认帧 skip/链序/门行末位 | 陈旧 |
| `_test_mm_first_block_small_bundle_arm` | 版本/激活面（K5?）/门行末位/源码锁/D1 FA 案源值 | 陈旧（部分为测试期望旧阈值/旧清单） |
| `_test_mm_holder_recent4_weak_arm` | C1 激活面末位；E1 源码锁 | 陈旧 |
| `_test_mm_holder_stall_arm` | A3/C1/C2/C3/D4 门码/激活面/清单/末位 | 陈旧 |
| `_test_mm_low_block_liquidity_arm` | 版本/激活面/门行末位/镜像版本/源码锁 | 陈旧 |
| `_test_mm_machine_net_buy_heavy_arm` | B1 激活面；D1 源码锁 | 陈旧 |
| `_test_mm_multi_wallet_bundle_arm` | 版本/激活面/确认帧 skip/门行末位 | 陈旧 |
| `_test_mm_pull_speed_arms` | 版本/门码数/清单链序/门行位置/镜像版本/E1 门集合 | 陈旧 |
| `_test_mm_tail_quiet_arm` | 版本/激活面/门行末位/源码锁/D1 案源 arms 列表（现多出新增臂，reason 仍 mm_tail_quiet） | 陈旧 |
| `_test_mm_thin_main_blocks_arm` | 版本/激活面/门行末位/源码锁 | 陈旧 |
| `_test_prior_buyers_gone_arm` | A1 版本/激活集位次/C8 版本注记/D1/D3 镜像键序/D4 源码锁 | 陈旧 |
| `_test_smart_unwound_release` | H1 FA 写点源码锁（与本模块无关的 FA 写点位置变化） | 非本模块；代查 |
| `_test_strategy_loop_case` | docs/config/agent 接线断言 | 非本模块；环境/文档陈旧 |

**结论**：红例均未显示 FP 判据逻辑回归；其中 `_test_loop0237_base_arms` C1（线值差）与 `_test_high_hold_gate_arms` E7（新臂）最需要 QA 二次确认「线值/激活面确实应为现行源码」。**不得为了跑绿而改 JS 判据**；修测试须单独评估。

---

## 12. Rust 结构与切片建议（richer-analysis）

### 12.1 模块划分

```
rust/crates/richer-analysis/src/
  factor_checks/
    mod.rs                 # 导出/注册表顺序; 版本常量引用 richer-strategy::strategy::constants（不重复定义）
    registry.rs            # GATE_ARM_CODES (119), ACTIVATION_ONLY, CONFIRM_GATE_SKIP, REGULAR, categories/map
    types.rs               # SnapshotView / TickView / EvalOpts / Verdict / GateRow / GateValue / FamousResult / Trace / JsTypeError
    arms/
      mod.rs               # 119 臂统一求值入口（按 arm code 派发；单一阈值表）
      legacy.rs            # wash/split/gap/reheat/holder_trend_loss（typeof-number 语义，无 finite）
      famous.rs            # judgeFamousDanger + fam_holding
      snapshot_arms.rs     # priorBuyersStats/armPriorBuyersGone, lastMinBuyStatsAll/armDustPaddedCrowd, holderShrinkStats/armHighHoldHolderShrink, launchBundleDom（无 finite）
      mm.rs / high_hold.rs / early.rs / epr.rs / hmct.rs / organic.rs / qhlt.rs ...
    eval.rs                # evaluateFactorPreBuy / filterArmsByClass / gateActivated / stripConfirmGateSkipArms
    gates.rs               # buildFactorGates 119 行模板（label/value/line/value 类型）/ finalizeGateRows
    retained_judges.rs     # judgeMaliciousDump / judgeCrashNumeric / judgeCrashForm / burstContextBackgroundCold
  factor_responders.rs     # CF1/AF3/BPF3 应答器 + buildFactorObservation + judgeCheatFactor + AF/BP 包装；调 cheat-analysis 的 act_judge
  gate_layer.rs            # 决策核（resolveGateActivation/gateUsage/decideGateLayer/rows/section）；TPA 行 builder 注入
  module_registry_gate.rs  # 运行时 Gate 0 v1 fail-fast 谓词/错误码/排除清单（纯解析不在本 crate，见 §5.3）
```

- **跨 spec 归属（Lead 裁定 §1.0）**：
  - `module_registry` 纯解析唯一实现=`richer-strategy::strategy::module_registry`（T2，已落盘）；**禁止**在 richer-analysis 新建 `module_registry.rs` 或复制 `REGISTRY`/`resolve_modules`。版本常量权威=`richer-strategy::strategy::constants`（FP183/CF1/AF3/BPF3/D3.81/AF1/BP69/PT333）；`richer-analysis` 依赖引用或由 M3/M2 消费入口共享，不重复定义第二份。
  - `module_registry_gate.rs`：仅运行时 Gate 0 谓词 `gate0_check(modules) -> Result<(), Gate0V1Excluded>`、排除清单与错误码；纯解析成功后由 M2/M5 入口调用（§5.3）。
  - `factor_responders` 依赖 `crate::cheat::act_judge::{judge_act_level, judge_stall_burst_wave}`（**权威归 cheat-analysis**）、`crate::cheat::grade::{grade_observation, levels_from_observation, CHEAT_RULESET_IDS}`、`crate::cheat::result_mapper` 的题 id；AF 路由/`stall-restart`/`cheat-service` 不在本模块；`buy_point_result_mapper`（BPF3）由上游 service 调用，responders 不直接 require。
  - `factor_checks` 零外部依赖（仅 core jsnum/types/serde）；与 JS 一致**不依赖 richer-fa**。
  - `gate_layer` 依赖 `factor_checks` 常量/行类型（可选，gate-layer 只透传 fp.gates）、`cheat::grade::CHEAT_RULESET_IDS`、`buy_point::mapper::STUFFING_MAX_EQ_WALLETS`、以及**注入的 TPA 行 builder**（默认绑定 `crate::tpa_sell_gate::build_tpa_gate_row`，权威归 tpa-sell-gate；禁止复制 TPA 行模板/判据）。
  - `holder_concentration` 不在本 crate（richer-fa re-export core，§6）。

### 12.2 数据类型与关键实现约束

- **数值模型必须支持 NaN/±Infinity/-0，不能直接用 `serde_json::Value` 承载因子表**：内部用 typed f64（`FactorValue::{Number(f64), String, Bool, Null, Undefined, Other}` 或 `richer_core::jsnum::JsValue` / `richer_strategy::strategy::value::JsVal`）；fixture 边界经 `$jsNumber`/`$jsUndefined` 标签与 core-fixture-codec 互转（§10.9）。`serde_json::Value` 只能用于 JSON 可表示的外层 fixture/section 投影；若中途经其 `as_f64()` 会丢 NaN/Inf/-0，且无法区分 missing/null/undefined。
- 每个臂按 JS 原式取键：**区分 `typeof number` 与 `finite` 两类守卫**——6 个无 finite 臂（5 legacy + `armLaunchBundleDom`，§2.1.2）只要求 `typeof === 'number'`（`Number`/f64 含非有限）；其余臂要求 `Number.isFinite`。值强转严格照 JS `Number(x)`（`Number(null)=0`、`Number(undefined)=NaN`、`Number('3.2')=3.2`、`Number('')=0` 等），用 jsnum 的 `to_number_value`；不得用 `serde_json::Value::as_f64()` 代替（它不做 JS 字符串强转且非 number 一律 None）。不得用 `hasattr` 式通用魔法或试错兜底。
- 输出 `GateRow` 用固定结构 + `serde`（字段名 camelCase），`value` 为 `enum GateValue { Str(String), Num(Option<f64>) }`（7 个直数行）；`hit/activated/blocked` bool；`code: Option<String>`；`hit_code` 仅在 build 中间态存在、finalize 移除（内部类型分离）。`Verdict` 中 `famous` 等键全部显式 `Option` 序列化为 `null`（不得 `skip_serializing_if`，除非 fixture 确认 JS 键存在；JS 恒输出 null 键）。
- 数组/键序：`gates` 顺序=模板常量数组顺序；`arms`/`rawHits` 顺序按 §2.3；`FACTOR_GATE_CATEGORY_BY_ID` 用 `IndexMap` 或固定数组+查找表；`GATE_ARM_CODES` 键序单独保留（119 键固定列表 + `Vec<&'static [&'static str]>` 映射）。
- 字符串模板：门行 `label/value/line` 共 119 组（含中文与阈值插值），建议数据驱动模板（`&'static str` + 参数格式化函数）；所有数字插值走 `richer_core::jsnum::number_to_string` / `to_fixed`；`Number(x.toFixed(2))` 这类「toFixed 后 parse 回 f64 再 toString」用 `to_fixed_to_f64` 再 `number_to_string`。`priorBuyersStats` 的 `toFixed(4)`、`holdPct` 的 `toFixed(2)`、`holderShrinkStats.growthPct`、`lastMinBuyStatsAll.tinySharePct`、`mmDevPartialSell.retainPct`、`judgeFamousDanger.soldRatio` 全部用 jsnum，禁止 std 格式。
- 快照结构：实现 `TickView` 从 JSON/typed 输入读取 `dt`（`Option<i64/f64>`）、`side`（字符串 `'BUY'` 判等）、`bnb`（注意 JS `Number(t.bnb)` 对数字/字符串/None 的转换行为——快照内部来自数字，但直接 API fixture 可能测字符串；严格按 JS `Number(...)`：用 `jsnum::to_number_value` 仅当需要完整 JS 强转；注意 `Number(null)=0`、`Number(undefined)=NaN`，而 `t.bnb` 缺失时 `Number(undefined)=NaN`；`t.tok` 同）。`wallet` 键：prior 用 `t.se || t.tr`（JS truthiness：`''`/null fallback），holderShrink 用 `t.wallet || t.se || t.tr` + `String(...).toLowerCase()`；必须逐字复刻。
- 无状态/无时钟：所有函数纯；无 `SystemTime::now`/`Instant`；无全局可变缓存（JS 模块级 Set 只读常量）；`evaluateFactorPreBuy` 不得修改输入 snapshot/factors（JS 未修改；只在返回新对象）。
- 错误策略：**`evaluateFactorPreBuy(null)`/`(undefined)`/`(snapshot, null)` 在 JS 抛 TypeError**（实测 message 见 §2.1.1；`snapshot={}`/缺字段/缺键安全）。Rust 对 null/undefined/opts=null 返回等价 `JsTypeError`（含 `snapshot.buyDerived` / `opts.enableFamous` 定位），**服务层** catch 后 fail-open `{status:'error',reason}`；纯函数臂遇缺键/坏类型不抛（hit=false）；`buildFactorGates` 不抛；不得 panic 代替业务异常；`gateActivated` 对未知 gate 返回 false；`gate-layer` 对非 assessed 形状容缺（`_test_gate_layer` C1 已测 error/fail/insufficient 无 gates 不抛）。
- `module_registry` 纯解析（richer-strategy T2）：`v1` 三模块可解析返回 D3.81/AF1/BP69，**不在纯解析层拒绝**；`module_registry_gate` 在运行时入口对三模块 `v1` 返回 `Err(Gate0V1Excluded)`（§5.3）；不引入 Jev 依赖；保留 `listModuleVersions`。

### 12.3 切片与里程碑

1. **T-A 常量/注册表/分类**：`FACTOR_GATE_CATEGORIES`/`CATEGORY_BY_ID`（152）/`GATE_ARM_CODES` 119/120 码/`ACTIVATION_ONLY`/`REGULAR`/`CONFIRM_GATE_SKIP`/版本常量；纯数据，先落 fixture 与逐字对拍。
2. **T-B 臂求值层**：119 门判据（含 6 个无 finite 臂：5 legacy typeof + `launch_bundle_dom`、snapshot 三臂、famous）→ `fp_arms_boundary` fixture；Rust 单测 `test_fp_arm_<code>` 表驱动；非有限数用 `$jsNumber` 编码。
3. **T-C 门行与评估入口**：`buildFactorGates` 119 模板 + `filterArmsByClass`/`gateActivated`/`finalize`/`evaluateFactorPreBuy`/`stripConfirmGateSkipArms` + prune/allow/add 四种模式 → `fp_activation_modes` + JS 模糊对拍 test harness。
4. **T-D 应答器**：`factor_responders` + 与 cheat-grade/result-mapper/act-judge/BP mapper 的接口测试（依赖其他 spec 就位；act-judge 若未落则先以真实 fixture 输入录输出）。
5. **T-E 决策核**：`gate_layer` 全部函数 + 80,660 组穷举对拍（37 policy/5 取数态，复用 `_test_gate_layer` C 段生成器；fixture 投影 schema 见 §10.6）；TPA 行经注入 builder；`compactCheatComputed` 经 `decideGateLayer` 输出路径对拍。
6. **T-F 注册表门 & 收尾**：`module_registry_gate`（运行时 v1 fail-fast 谓词/错误码，纯解析复用 richer-strategy T2）、holder 接线复核、全部 29 pointType fixture、`stripConfirmGateSkipArms` 实测 fixture。

---

## 13. 裁定状态（Q1–Q15：已关闭 / 保留风险）

> Lead 跨 spec 归属裁定与 QA 预审（`docs/rust-migration/gates/qa-m3-spec-review-factor-checks.md`）后状态：**Q1–Q10、Q14 已关闭/按 JS quirk 逐位复刻；Q11/Q12 已由 QA 确认为测试陈旧；Q13 建议保留待签；Q15 保留风险**。本节不再作为阻塞 OPEN-QUESTION 清单。

| # | 状态 | 裁定/结论 |
|---|---|---|
| Q1 | **已关闭** | 不复活已删 28 门 / retail_pvp / CD 四臂；基线=119 门/120 臂码。恢复需另立历史版本 spec。 |
| Q2 | **已关闭** | 保留迁移三旧判据 `judgeMaliciousDump`/`judgeCrashNumeric`/`judgeCrashForm` + 常量（标 `legacy_non_gate`；不对门链断言拦截）。 |
| Q3 | **已关闭** | 以代码实测为准：119 门 id / 120 臂码；matrix 提取器按 §0.2 修正（codes=120、gateIds=119、3 死名标 ignored）。 |
| Q4 | **已关闭** | 纯解析留 T2 `richer-strategy::strategy::module_registry`（与 JS oracle 逐位一致：v1→D3.81/AF1/BP69 可解析；既有 T2 测试不改）。Gate 0 v1 fail-fast 归 M3/M2 运行时消费入口（`resolveStrategyPack`/`BacktestEngine §2.7`/引擎启动/服务构造），错误码 `GATE0_JEV_V1_MODULE_EXCLUDED`，排除清单 `cheatCheck/actFrontGate/buyPointCheck`，见 §5.3。 |
| Q5 | **已关闭（按 JS quirk 逐位复刻）** | 门行 `line` 陈旧文案（`wash_wallet≥4`、`fam_holding<3B`、等）逐字保留 JS；文案修正另立 UI 变更单。 |
| Q6 | **已关闭（按 JS 实测）** | `gateActivated` allow 多码门缝隙保留；`filterArmsByClass` allow 分支优先于 armClass 并保留任意 allow 码含常规码（§2.2.2/§2.3，Node 实测）；engine cheatOnly 传 armAdd 不传 armAllow。 |
| Q7 | **已关闭（按 JS 逐位复刻）** | 无 finite 守卫臂 **6 个**：5 legacy + `launch_bundle_dom`；Infinity/NaN 按 IEEE-754 比较；fixture 用 `$jsNumber` 编码。 |
| Q8 | **已关闭（保留 JS 行为）** | `priorBuyersStats` 钱包键不 lower-case（依赖快照 `se/tr` 已小写）；原样保留。 |
| Q9 | **已关闭** | `module_registry` 纯解析归 `richer-strategy` T2；`holder_concentration` 归 `richer-fa`/core；本 crate 不重复实现。 |
| Q10 | **已关闭（条目删除）** | `act-judge.js`/`act-stage.js`/`stall-restart.js`/`CheatCheckService` 等唯一权威=`cheat-analysis.md §8.1–§8.4`；§3.5 已改为接口引用不再复述判据（§1.0 归属表）。 |
| Q11 | **已关闭（QA 确认）** | 分类计数 `{liquidity:13,participation:35,entry:47,dumping:7,famous:2,anti_cheat:3,organized:12}` 为现行真值；A2 键序仅夹具差异；测试修复归 QA/Web，不改判据。 |
| Q12 | **已关闭（QA 确认）** | 红例为测试未跟随后续 FP 版本（`_test_loop0237` sybil 25 vs 代码 40、`_test_high_hold_gate_arms` E7 新臂），非判据 bug；不改阈值。 |
| Q13 | **建议保留（待 Lead 签字）** | 门层 assessed 分支保留历史键 `pvp:null` / `observe:null` 以保持 metadata 形状兼容；默认按保留实现。 |
| Q14 | **已关闭（按 JS quirk 逐位复刻）** | `lastMinBuyStatsAll` 不检查 `snapshot.capped`；`dust_padded_crowd` capped 仍可命中；原样保留。 |
| Q15 | **保留风险（非阻塞，已缓解）** | `buildFactorGates` 25 个直读行 vs 臂函数双源：Rust 单源实现以「JS 现行输出 + 完整 fixture 逐位等价」为准（§10.1/§10.3）；若未来 JS 两处漂移，先录 fixture 再裁定，不自行猜测。 |

---

## 14. 验收清单（M3 factor-checks）

- [ ] 119 门 / 120 臂码 / 117 显式激活 / 3 常规 / 12 confirm-skip / 9 分类 / 152 分类映射 全部逐字对拍（`registry_constants.json` 哈希一致；6 条 hash 序列化公式按 §10.1 可复现）。
- [ ] 119 臂边界 fixture（hit+两侧 miss+null/missing fail-open + 聚合臂豁免分支）Rust 单测 `test_fp_arm_<code>_boundary` 与 JS 录制逐位一致；6 个无 finite 臂（5 legacy + `launch_bundle_dom`）含 `$jsNumber` Infinity/NaN/-0/字符串例；`mm_pure_pair_share` typical_mm 5 键豁免。
- [ ] `evaluateFactorPreBuy` 四种模式（默认 / allow 替换 / add 叠加 / cheatOnly）× 29 policy × 固定种子 fuzz 对拍：`pass/reason/arms/rawHits/gates（含顺序/value/line/code）/famous/trace` 逐位相等；prune true/false 结论不变（只比 pass/reason/arms/拦截行为，不比 famous/trace，§10.4）、`gates` 裁剪正确；null/undefined/opts=null 抛 TypeError 契约锁定；多码门 armAllow 行查找按映射（§10.3）。
- [ ] 门行模板 119 行 `label/value/line/value 类型` 全量对拍（含 7 数字 value 行、`toFixed`/`number_to_string` 边界）；`FACTOR_GATE_CATEGORIES/BY_ID` 与信号页镜像一致（M6 接入时）。
- [ ] `judgeFamousDanger`/`priorBuyersStats`/`lastMinBuyStatsAll`/`holderShrinkStats`/保留三 judge 全分支 fixture 对拍；`capped/tok_missing/no_price/outlier/dust/舍入` 边界。
- [ ] `factor-responders` 全部 10 导出对拍：`buildFactorObservation`、`judgeCheatFactor`（4 ruleset）、`judgeActFrontFactorFull/4键`（null/empty/derived/真实样本）、`answerBuyPointQuestions`；service 因子模式异常 fail-open/零表/零粘滞（契约级）。
- [ ] `actFrontRoute` 全分支与 `judgeStallBurstWave`/`judgeActLevel` 接口测试（act-judge 完整 spec 就位后全量判序）。
- [ ] `gate-layer` 15 导出逐字对拍：`resolveGateActivation/gateUsage/cheatGateInfo/compact(经 decideGateLayer computed 路径)/gateLayerBpPlan/fpEffectivePass/decideGateLayer/buildGateLayerRows/summarize/buildGateLayerSection/stuffingEqWallets`；**80,660 组（37 policy/5 取数态）** 穷举 fixture 全 PASS（C 段 fpOptsOf 传 armAllow 口径 §4.8/§10.6）；`decideGateLayer` 输入 fp 为 service 包装（含 status）的契约测试；`faProjection`（assessed pass 投影 blocked0；AF 拒不撤销；skip/prep 失败/error null）/`writeBpRow`/`t189SbwBurst`/`skipCheat` 全分支；TPA 行经注入 builder。
- [ ] `module-registry`：纯解析（richer-strategy T2，既有 T2 测试不改）对拍 `MODULE_NAMES`/`listModuleVersions`/`resolveModules`（含 v1→D3.81/AF1/BP69 可解析）/`assertModuleKey`/`isFactorGeneration`；`module_registry_gate` 运行时 v1 fail-fast（`GATE0_JEV_V1_MODULE_EXCLUDED` + message + 5 模块表 + 混合包；入口 `resolveStrategyPack`/`BacktestEngine §2.7`/引擎启动/服务构造）对拍。
- [ ] `holder_concentration-factor` 不在本 crate 重写；`bpHolderConcentration` 由 richer-fa/core 单一实现提供，链路断言通过（FA→FactorBuilder 透传）。
- [ ] 29 pointType 逐类型 policy→activation/usage/activated gates/FP opts fixture 全过（含 18 inactive 临时启用）；`stripConfirmGateSkipArms` 实测行为测试（mm_early_confirm 35→32 仅去 3 码、普通做市币 28→17，fixture 录前后数组）。
- [ ] 停用依赖检查：richer-analysis 不依赖 richer-fa；无 narrative/Jev/gmgn API/DB/网络/系统时钟；`gate-layer.js` 无 Date.now 源码锁以 Rust 静态检查保证。
- [ ] 基线红测试（27 个）已由 QA 复核分类，测试夹具更新归入 QA/Web 任务，不混入判据迁移；核心绿测试对应的 Rust 测试全绿。
- [ ] `jsnum` 函数覆盖：所有 `toFixed/parseFloat/number_to_string` 调用点有测试；数值与 JS 逐位（f64 compare 或字符串 compare 按 fixture schema）。

---

### 附录 A：`GATE_ARM_CODES` 注册表键序（119 门，逐字，Node 录制）

```
quiet_hold_post_bigbuy_churn_high, quiet_hold_mcap_low, quiet_hold_top2_concentrated, hhr_weak_rebound_low,
organic_max_block_buy_wallets_low, hhr_price_vs_mean180_low, hmct_holders_ex_dust_low, organic_dev_selfbuy_high,
confirm_age_stale, epr_rebound_chase_5s_high, mm_late_shape_broken, mm_late_no_pit_drop,
epr_abs_max_block_buy_wallets_low, epr_abs_mcap_from_peak_high, epr_abs_fall_stale, mm_early_fall_leg_stale,
mm_early_sellpoint_famous_sell_high, crowd_buy_in, fam_holding, wash_wallet, holder_trend_loss, split_buy, gap_split,
late_reheat, rise_leg_absent, spike_end_entry, rise_leg_too_short, rise_leg_start_high, tiny_buy_crowd, dust_padded_crowd,
launch_bundle_dom, dev_unwound, mm_heavy_sell_pressure, mm_notorious_holder, mm_giant_buy_block, mm_double_giant_block,
mm_big_buyer_dumping, prior_buyers_gone, mm_pure_pair_share, mm_fast_block_pull, mm_pulse_leg, mm_burst_then_dry,
mm_holder_stall, high_hold_peak_dry, high_hold_long_gap, mm_multi_wallet_bundle, high_hold_60s_band, mm_exact_roundtrip,
mm_big_block_buy, high_hold_mean180_premium, mm_first_block_pump_fade, mm_famous_heavy, high_hold_machine_net_buy,
mm_early_high_ath, mm_early_low_exact_sell, market_newborn_hot, high_hold_thin_roundtrip, high_hold_thin_turnover,
high_hold_ma60_deep_fall, high_hold_near_peak_high_cap, high_hold_holder_shrink, mm_thin_main_blocks, mm_tail_quiet,
mm_low_block_liquidity, mm_micro_bundle_streak, mm_first_block_small_bundle, mm_uniform_buy_amount, mm_dev_partial_sell,
mm_no_buyer_after_first_wave, mm_recent_block_rise, mm_post_peak_dry, mm_first_big_buy_blocks, mm_first_big_buy_stale,
mm_launch_break_big_age, mm_holder_recent4_no_growth, mm_holder_fast_drawdown_rebound, high_hold_gap90,
high_hold_launch_mcap_dump, mm_holder_recent4_weak, mm_top2_bundle_hold_low, mm_machine_net_buy_heavy,
mm_early_real_holders_thin, high_hold_sell_tick_heavy, high_hold_act90_heavy, mm_reg_blk_net_buy_weak,
mm_reg_act15s_overheated, mm_reg_post_gap_buy_thin, mm_early_wave_crowd, mm_early_first_block_pump, mm_early_weak_momentum,
mm_early_never_dipped_floor, mm_early_low_block_net_buy, mm_early_holders_crowded, high_hold_anchor_whale_buy,
mm_late_weak_rebound_pit, high_hold_net_buy_negative, mm_early_post_peak_liq_high, mm_early_micro_bundle_single,
mm_reg_effective_buyers_thin, mm_early_block_liq_uniform, mm_early_first_block_share_high, high_hold_sybil_cluster_overhang,
high_hold_block_liquidity_heavy, high_hold_burst_wave_sell_heavy, mm_early_age_since_first_big_buy_recent,
mm_early_same_wallet_roundtrip, mm_early_huge_block_buy, mm_small_bundle_share_high, mm_post_peak_small_buy_dominant,
epr_gmgn_crowd_high, epr_launch_below_140, epr_launch_above_240, epr_lifetime_volume_high, epr_first_block_pump,
mm_reg_launch_bundle_cluster_dom, high_hold_launch_big_buy_thin, high_hold_rise_concentration_low, hmct_sybil_cluster_thin,
hmct_chg30_overextended
```

### 附录 B：`gates` 行序（buildFactorGates 顺序，119）

与附录 A 仅 6 处移位：`fam_holding` / `holder_trend_loss` 在第 18/19 位（0-based 17/18），`wash_wallet` 第 20、`split_buy` 21、`gap_split` 22、`late_reheat` 23、`crowd_buy_in` 24（其余同）；精确序列见 §2.4 表行号 1-119（=`rowIdsSha=a81c4e6c8633e79842691df1b4a51219e9b7874ca2ff414b44a19514a63839bf`）。

### 附录 C：`levelsFromObservation` anchors 57 键顺序（factor-responders 输出 `anchors` 键序）

```
sameBlockHoldPct, equalBandHoldPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount,
washPairCount, washPairSellPct, washPairBuyPct, top1HoldSupplyPct, top1HoldCircPct, top2HoldSupplyPct,
top1Top2HoldSupplyPct, top1Top2FirstBuyGapSec, clusterHoldSupplyPct, t1PlusClusterSupplyPct, burstMaxGapSec,
burstWaveBuyBnb, burstWaveWallets, burstWaveStartVsLaunchPct, burstExitVsLaunchPct, burstWaveWalletNetBnb,
burstWaveNetBnb, nearDumpQualBlocks, nearDumpMinAbsorbBnb, nearDumpWorstSellers, nearDumpWorstSellBnb,
nearDumpWorstSecToAnchor, nearDumpWorstSameBlkBuyBnb, burstExitSegBuyBnb, burstExitSegSellBnb, burstExitSegSellPct,
burstWaveSegBuyBnb, burstWaveSegSellBnb, burstWaveSegSellPct, burstWaveBundleMaxWallets, burstWaveBundleAdjPairSum,
noBuySellPct, noBuySellVolumePct, insiderSellPct, insiderSellBuyPct, insiderSellWallets, noBuySellWalletsExCreator,
noBuySellVolumePctExCreator, spikeBuyPctInBurst, spikeHoldPctAll, anchorBuySellRatio, exactEqualBlockBuyPct,
exactEqualBlockClusterCount, exactEqualBlockMaxWallets, pulseBlockCount, pulseBlockBuyPct, pulseMaxGapBlocks,
maxBlockBuyCount, maxBlockBuyPct, maxBlockPreGapSec, sameAmountWalletPct, creatorPeakHoldSupplyPct
```

（以上 57 键在 CF1 空观测下全为 null；顺序=JS 对象字面量构造序，供 JSON 逐位对拍；若 Rust 用 `IndexMap` 保持。）

---

---

## 15. 修订记录

### r1（2026-12-24；按 QA 预审 B1–B10 + §3 非阻断 + Lead 跨 spec 归属裁定修订）

- **B1**：§4.6/§4.8 FA 投影修正——FP `assessed` pass 也投影 `{blocked:0,reason:null}`；AF 拒在前门 FP assessed pass 时同样保留投影；仅 FP 未 assessed（skip 非 armed / prep 失败 / error / null）为 null；删除自问自答例句。示例/不变式/验收同步。
- **B2**：§4.8/§10.6 `_test_gate_layer` C 段改 **37 policy × 5 取数态 = 80,660 组**（29 注册表 + 8 自定义；无 tpa active）；明确 C 段 `fpOptsOf` 对带 activate 的 policy 均传 `armAllow`、引擎非 skip 传 `armAdd`；`gl_policy_resolution` 另保留 29+9（含 tpa active）解析 fixture。
- **B3**：§8 #20 与 strip 断言按实测重写——`mm_early_confirm` 35→32（仅去 `mm_micro_bundle_streak, mm_uniform_buy_amount, mm_dev_partial_sell`），行 20 含 3 个 CONFIRM_GATE_SKIP 码、8 个做市门；普通做市币 28→17（11 码）；fixture 录前后数组。
- **B4**：删除 row 81 `mm_machine_net_buy_heavy`、row 104 `high_hold_burst_wave_sell_heavy` 的 dormant 标（分别由 regular/high_hold_retail 激活）；row 39 `mm_pure_pair_share` 标 dormant；dormant 10 清单不变；引用统计按此复核。
- **B5**：§5 整节重写——纯解析归 T2 `richer-strategy::strategy::module_registry`（v1→D3.81/AF1/BP69 可解析、既有 T2 测试不改）；JS REGISTRY 代码块改为真实 `v1: { resolve: ... }` 形状与 v1 具体返回值；Gate 0 v1 fail-fast 归 M3/M2 运行时入口（§5.3 谓词/错误码 `GATE0_JEV_V1_MODULE_EXCLUDED`/清单/入口）；Q4/Q9 关闭；§10.7 fixture 拆 pure_resolver_parity + runtime_v1_gate_table。
- **B6**：新增 §1.0 跨 spec 单一归属表（Lead 裁定；与 §1.6/§7/§12.1 一致）；§3.5 删重复判据/路由定义，改为 responder 接口 + 引用 `cheat-analysis.md §8.1–§8.4` 为唯一权威；§4.7 TPA 行改 slim 注入接口并引用 `tpa-sell-gate.md`；删除 OPEN Q10；§7.1/§7.2 归属注记。
- **B7**：§2.5.2 `priorBuyersStats` 门行 value 改 `Number(holdPct.toFixed(1))` 渲染（20→`（20%）`、25、100、23.81→`（23.8%）`）；缺失分支 `${pg && pg.reason ? pg.reason : '未评估'}`；空 tick（无 dt）→ reason `anchor_missing`、decent null，有 dt 无合格买入 → decent 0。§2.4 row 39 `mm_pure_pair_share` typical_mm 改 5 键（`bundle2WalletBnbSharePct` 为外层门槛）。
- **B8**：§2.2.2/§2.3 allow+cheat 修正为实测——allow 分支优先于 armClass、差集后保留任意 allow 码（含常规码）；cheat 过滤仅无 allow 时生效（CHEAT_CLASS 空 ∪ add 显式臂）；engine cheatOnly 传 armAdd。
- **B9**：内部数值类型改 typed f64 / JsValue（支持 NaN/±Infinity/-0），fixture 边界 `$jsNumber`/`$jsUndefined` 编码（§10 前言/§10.9/§12.2）；无 finite 臂 6 个（5 legacy + `launch_bundle_dom`，Infinity 命中）；`evaluateFactorPreBuy(null/undefined)`、`(snapshot,null)` 抛 TypeError 契约（§2.1.1/§12.2）；§10.9 记录坏输入/Infinity/prior 边界。
- **B10**：§10.1 补 6 个 sha256 可复现序列化公式与 armCodes 顺序；§10.3 补多码门 armAllow 查找映射（反查 GATE_ARM_CODES 或按行 code；5 码名≠门 id）；§10.4 prune 只比 pass/reason/arms 与拦截行为、不比 famous/trace，固定 seed fuzz；§4.4/§10.6 `compactCheatComputed` 未导出→经 `decideGateLayer` 输出路径录制；§10.6 80,660 投影/存储 schema 与 fixture-index 建议。
- **非阻断 §3**：`pruneInactive` 措辞（先 build 全 119 行再 filter，未激活显式臂不评）；FP 先拒后续段 computed 明细与 TPA `tpa_service_absent` 归属（AbstractTradingEngine L2188）；§7.2 删除 state 描述；§7.1 补 disabled/empty token/`gateNoted++`；§2.2.1 L3156-3397；§1.1 `arm*/isMm*` 共 118 项；§2.7 补 `mm_holder_fast_drawdown_rebound` 边界；§4.6 删除自问自答；§11.2 分类计数实测值；§12/§14 同步（6 无 finite、80,660、module gate、fixture 编码、TPA 注入）。
- **Q 状态**：§13 更新为裁定状态表（Q1–Q10/Q14 关闭；Q11/Q12 QA 确认；Q13 建议保留待签；Q15 保留风险）。

**编制完成：2026-12-24 r1（rm-js-archaeologist，零 DB/零网络本地探针 + 源码逐行核对；仅修改本 spec，未改 JS/Rust/其它 docs，未 commit）**
