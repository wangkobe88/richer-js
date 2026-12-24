# richer-analysis · 买入点位分析（Buy Point / BP）语义规格（M3）

> 状态：spec 修订版 v2（rm-js-archaeologist，2026-12-24；已按 QA M3 预审 `docs/rust-migration/gates/qa-m3-spec-review-buy-point-analysis.md` B1–B10 与非阻断项修订，并落文 Lead 先行裁定）；待 QA 复审
> 语义基线：`093732b3`（tag `rust-migration-base-20261224`）；本文件目标 JS 文件相对基线 `git diff` 为空（2026-12-24 本地核对；当前 HEAD `25064d0c`，目标 JS 文件相对基线 `git diff` 仍为空）
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3；`pointtype-arm-matrix.json` 基线 093732b3
> 目标 crate：`richer-analysis`
> ledger 映射（现状 + 建议）：`analysis.snapshots-tpa`（其 `js` 列表含 `buy-point-snapshot.js`，但**未列** result-mapper / BuyPointCheckService / participant-profile；建议新增 `id="analysis.buy-point"`；Lead 已说明缺条目由 Lead/PM 后补，见 §8 Q1）
> JS 源（本文件权威范围）：
> - **`src/market-analysis/buy-point-snapshot.js`**（1885 行）
> - `src/market-analysis/buy-point-state-builder.js`（394 行；**停用参考——Jev v1/prompt 停用不迁，Rust 不实现/不验收**）
> - **`src/market-analysis/buy-point-result-mapper.js`**（567 行）
> - **`src/market-analysis/BuyPointCheckService.js`**（999 行）
> - **`src/market-analysis/participant-profile.js`**（134 行）
> - 配套数据资产：`scripts/buy-point/data/manual-anchors.json`（87 锚）、`scripts/buy-point/sets/*.json`（16 个跟踪文件）；`scripts/buy-point/{lib.mjs,build-set.mjs,run.mjs,mine-ladder.mjs,build-set-signals.cjs}` 的纯函数/CLI 归 `docs/rust-migration/specs/tools/analysis-tools.md` §2.2（M3-T2，`richer-cli`），本文件只引用其契约与数据资产（§5.8/§8 Q9）
> 被依赖/接缝（权威归各自 spec，本文件只锁契约）：
> - `src/market-analysis/cheat-snapshot.js`（2373 行；`buildSnapshotFromRows`/`aggregateWallets`/`computeDerived`/`isRouterWallet`/`loadFamousRoster`）→ 归 `analysis.snapshots-tpa` 的 cheat-snapshot 子 spec
> - `src/market-analysis/launch-price.js`（216 行）→ 已迁：`docs/rust-migration/specs/richer-core/launch-price.md`
> - `src/market-analysis/factor-responders.js`（167 行）→ 归 `factor-checks.md` §3.6/§5；`src/market-analysis/module-registry.js`（133 行）→ 已落 `richer-strategy::module_registry`（`point-type-routing.md` §0.1/§4/§5.3）
> - `src/trading-engine/core/gate-layer.js`（514 行）→ 权威归 `factor-checks.md` §4（本文件仅锁 BP 侧契约并回链，不重复定义）
> - `src/market-analysis/factor-pre-buy-check.js`（5802 行）→ 权威归 `factor-checks.md`；本文件仅列其当前对 BP 快照的读取面（§3.7）。**Lead 裁定**：`judgeMaliciousDump`/`judgeCrashNumeric`/`judgeCrashForm` 及常量由 `factor-checks.md` 完整迁移（保留纯函数供 pointType/历史臂/参数化测试），**不重新挂回 FP 门链、不在 BP 模块重复实现**。
> - 引擎编排 `AbstractTradingEngine._gateLayerEvaluate` / `BacktestEngine` 门链接线 → M5/M2 spec；本文件列调用契约（§3.7）。旧挂点 `_bpGateEvaluate` 与旧门链 `_chain`/非 unified `gateBuyPoint` 仅 JS 参考、Rust 不实现（§5/§8 Q10）
> 数值语义：`toFixed`/`toExponential`/`Number` 等一律按 `docs/rust-migration/specs/richer-core/js-numeric.md`（JS oracle，半入，非 Rust 半偶）；本文件所有数值例来自 **2026-12-24 Node 探针实测**或既有单测实测输出（正文标注），不手算。

本文件是**可执行语义规格**：逐分支、阈值、优先级、null/0 两态、排序/稳定序、fail-open/closed 方向均按 JS 源码逐行核对。**本 spec 不修改策略语义**；JS 代码与题面/文档的漂移/裁定已收敛在 §8 裁定记录（原 OPEN-QUESTION）。Rust 要求：非浮点字段逐位一致；浮点 abs/rel ≤ 1e-9；缺失 ≠ null；不得因 `active:false`/停用裁剪算法与常量。

---

## 0. 范围与覆盖统计

### 0.1 模块导出与方法清单

| 文件 | 行数 | 导出（数量） | 核心入口/行号 |
|---|---|---|---|
| `buy-point-snapshot.js` | 1885 | 17（**5 函数**：`buildBuyPointSnapshot/computeBuyPointDerived/bpTEndOf/bpInWin/detectSwings` + **12 常量**） | `bpTEndOf` L128；`bpInWin` L138；`detectSwings` L151；`computeBuyPointDerived` L196；`buildBuyPointSnapshot` L1851；导出 L1867–1885 |
| `buy-point-state-builder.js` | 394 | 2（**停用参考，不迁移/不验收**） | `buildBuyPointState` L59；`MAX_STATE_CHARS` L22/394；格式化 helper L31–52 |
| `buy-point-result-mapper.js` | 567 | 15（1 函数 + 14 常量） | 常量 L82–190；`_choice` L196；`_num/_winNum/_actNum/_chipNum/_openNum` L219–262；`buildBuyPointObservation` L272；导出 L551–567 |
| `BuyPointCheckService.js` | 999 | 2（`BuyPointCheckService` + 导出常量键 **`BUY_POINT_CHECK_DEFAULTS`**，值=DEFAULTS） | `DEFAULTS` L74–83；ctor L111–174；`evaluateFactorPreBuy` L205；`prepareGateLayer` L290；`evaluateFactorBp` L350；`gateBuyPoint` L418；`_chain` L460；`_writeRow` L923；导出 L999 |
| `participant-profile.js` | 134 | 5 | 常量 L28–37；`selectTopBuyers` L40；`median` L59；`aggregateParticipantProfile` L72；导出 L128–134 |

`buy-point-snapshot.js` 导出的 17 项（L1867–1885，**导出清单本身是测试锚，须逐项一致**）：
`buildBuyPointSnapshot`、`computeBuyPointDerived`、`bpTEndOf`、`bpInWin`、`BP_WINDOWS`、`BP_TOP_HOLDER_N`、`BP_BURST_SEC`、`BP_PRICE_BUCKETS`、`BP_SWING_THRESHOLD_PCT`、`BP_OPEN_SEG_SEC`、`BP_OPEN_BIG_BUY_BNB`、`BP_TAIL_SEC`、`BP_PHASE_BUY_DUST_BNB`、`BP_PHASE_SELL_DUST_BNB`、`BP_BURST_WAVE_WIN_SEC`、`BP_BURST_WHALE_BNB`、`detectSwings`。
（其余常量如 `BP_LAUNCH_COVER_TOL`/`BP_DUMP_*`/`BP_STUFF_DUST_BNB`/`BP_NEAR_SPEED_SEC`/`BP_RECENT_DIP_SEC`/`BP_FAM_BURST_*` 等只在文件内可见，Rust 仍须实现并测试。）

`buy-point-result-mapper.js` 导出 15 项（L551–567）：
`buildBuyPointObservation`、`DIMENSION_IDS`、`PRICE_TREND_LEVELS`、`ACTIVITY_LEVELS`、`STUFFING_MAX_EQ_WALLETS`、`DUMP_EXEMPT_TOTAL_VOLUME_BNB`、`HOLDER_CONCENTRATION_LEVELS`、`PRICE_LEVEL_LEVELS`、`MARKET_PATTERN_LEVELS`、`PATTERN_GATE_POOR_BUCKETS`、`NORMAL_ENTRY_LAUNCH_PCT`、`ENTRY_SHAPE_LEVELS`、`ENTRY_GATE_POOR_BUCKETS`、`CHIP_GATE_ENABLED`、`ASSESSMENT_LEVELS`。

`BuyPointCheckService` 实例方法/访问器（**25 项 + ctor**；`Object.getOwnPropertyNames(prototype)` 实测 26 项含 `constructor`）：`constructor`（L111）、`enabled` getter（L176）、`factorEnabled` getter（L178）、`factorMode` getter（L181）、`drain`（L184）、`evaluateFactorPreBuy`（L205）、`prepareGateLayer`（L290）、`evaluateFactorBp`（L350）、`gateBuyPoint`（L418）、`_chain`（L460）、`_ensureLlm`（L632）、`_version` getter（L646）、`_now`（L650）、`_client`（L652）、`_loadArbBotWallets`（L671）、`_participantProfile`（L709）、`_log`（L734）、`_pullTicks`（L751）、`_pullTicksDb`（L773）、`_shadowAudit`（L819）、`_watermarkOf`（L842）、`_latestQuoteToken`（L848）、`_normalizeMeta`（L855）、`_loadCreateMeta`（L873）、`_runJev`（L898）、`_writeRow`（L923）。

### 0.2 现行运行时与两代语义（先读，防按旧文档实现）

本模块有**两代判定形态**（同一套 snapshot/state/mapper/落行骨架）：

| 维度 | v1 Jev 代（停用留档；Gate 0 不迁 LLM） | **v2 因子代（现行，BPF3）** |
|---|---|---|
| 策略包键 | `modules.buyPointCheck = 'v1'`（解析 `BUY_POINT_QUESTIONS_VERSION='BP69'`，`module-registry.js` L52–58） | `modules.buyPointCheck = 'v2'` → `BUY_POINT_FACTOR_VERSION='BPF3'`（`factor-responders.js` L49/L152–154） |
| 维度题答案来源 | `JevClient.ask(state, buildBuyPointQuestions())` | `answerBuyPointQuestions(snapshot)` 恒返回 `{answers:{}, model:'factor@BPF3', usage:null}`（不答任何维度题） |
| state 构建 | `buildBuyPointState(snapshot).state` 进 prompt | 不建（`state = null`，L533；`evaluateFactorBp` 写行 raw.state=null） |
| 实际拦截 | mapper 纯门链：⓪塞单门 → ①盘型门（famous_monopoly/one_wave_dump）→ ②点位门（crash/malicious_dump + 总成交额豁免）→ ④筹码门（停用 `CHIP_GATE_ENABLED=false`）→ neutral | **只剩塞单门**（`exactEqualBlockMaxWallets >= 8`）与 service `minTicks` 预门；其余 mapper 维度全 null → 放行 neutral/gates_passed |
| 引擎门层 | 旧挂点 `_bpGateEvaluate`（串行；`gateBuyPoint` inflight join + `awaitMs` 竞速 fail-closed） | 全因子代包走统一门层 `AbstractTradingEngine._gateLayerEvaluate`（`_gateLayerUnified`）：`prepareGateLayer` 一次内存取数 → `evaluateFactorBp`（无 inflight/竞速/冷却） |
| 回测 | `BacktestEngine` 不接（signalGate 腿排除） | `signalGateReal:true` 且三模块 v2 时接统一门层（`persist:false` 零写全局表，`anchorMs` 截断防前视） |

**Lead 先行裁定（已固化，作为 Rust 边界与验收依据）**：
1. **Jev v1 / LLM / prompt 停用不迁**：`buy-point-state-builder.js` 与 `llm/buy-point-questions.mjs` 题面文本不迁移、不验收；v2 恒 `state=null`/`jev_prompt=null`（只保 v2 确定性数据字段：`answers_raw.model='factor@BPF3'`、`answers_raw.answers={}`、`question_version='BPF3'`）；Rust 遇 Jev v1/legacy 路径 **fail-fast**（`module_registry` 由 `richer-strategy` T2 承载，`Jev v1 module excluded by Gate 0`）。
2. **以现行代码运行语义为准**：BPF3 / mapper 5 维 / 活跃度门已删 / 位置门已退役 / `CHIP_GATE_ENABLED=false` / crash 不在 FP 挂链；但 crash/malicious_dump 等纯函数臂/判据仍由 `factor-checks.md` **完整迁移**（供 pointType/历史臂与参数化测试），不重新挂回 FP 链、不在 BP 模块重复实现。
3. **`prepareGateLayer` 首次 arbBot 预载**：允许注入/缓存设计（fixture/单测注入 Set → `from()` 0 调用）；生产首次 `await _loadArbBotWallets()` 触发加载/DB 照 JS 语义；不新增信号路径 DB。
4. **146 anchors 投影严格保持现状，不补齐**（缺口只记录在 §2.3）。
5. **JS quirk 默认逐位复刻**（`dt=NaN`、`anchorTickCount` 未校验、舍入/排序/tie 等），不登记修复分歧。
6. **`PARTICIPANT_PROFILE`（`participant-profile.js`，PP1）是现行 v2 观察段**（T193），**不随 Jev 停用**：纯函数与 service 观察挂点保留迁移/验收（默认关、零 DB、不进门）。
7. **旧门链不迁**：`gateBuyPoint`（非 unified 路径）/`_chain`（legacy Jev 路径）/`_bpGateEvaluate` 仅作 JS 现状参考，Rust 不实现、不测试旧链行为；统一门层只走 `prepareGateLayer` + `evaluateFactorBp` + `evaluateFactorPreBuy(prebuilt)`。

**关键事实（与任务卡旧描述/部分文档的漂移，按现役代码）**：
1. 维度题清单 `DIMENSION_IDS` 只有 **5 个**：`price_trend`、`holder_concentration`、`price_level`、`market_pattern`、`entry_shape`（mapper L82–88）。**`activity_level` 已被移出**（T144/BP68，活跃度门整门删除——mapper 的 `gateArms=[]` L338–339）；`price_trend`/`price_level` 题对象已删但保留在 `DIMENSION_IDS` 做旧档桶域校验；题集 `buildBuyPointQuestions()` 当前只有 **3 题**：`market_pattern`、`entry_shape`、`holder_concentration`（`llm/buy-point-questions.mjs` L46–151；文件头注释“现行 4 题”为陈旧注记）。
2. **活跃度门（③ low/ultra/burst）在 mapper 已不存在**（T144/BP68）：`gateArms = []`，`ACTIVITY_GATE_POOR_BUCKETS` 导出不存在；low/ultra 判定原迁 FP 因子门（`judgeActivityLevel` 为旧名，后随 2026-12-21 老门清理变化/已删）；按 Lead 裁定以现行代码为准（活跃度门不在 BP、也不在 FP 现行臂链；见 §8 Q2/Q3 已裁定）。
3. **统一位置门（⑤ `NORMAL_ENTRY_LAUNCH_PCT=28.5`）在 mapper 已不消费**（T156）：常量仍导出（L127），`vsLaunch` 在 `buildBuyPointObservation` 内被算出但**未使用**（L277–278 死变量）；`none` 盘面不再因价格位置拒。
4. **crash / malicious_dump 两桶仍保留在 mapper 门链**（`ENTRY_GATE_POOR_BUCKETS=['crash','malicious_dump']` L162），但 BPF3 空答案下不会触发；代码侧数值判序函数在 `factor-pre-buy-check.js` 导出（`judgeMaliciousDump` L4891、`judgeCrashNumeric` L4964、`judgeCrashForm` L5058），**当前 `evaluateFactorPreBuy` 未挂接它们**（`_test_factor_prebuy_check.cjs` L36–49 将 `malicious_dump`/`crash_numeric`/`crash_form` 列入 28 个已删门；`_test_crash_form_gate.cjs` 只单测 `judgeCrashForm`；`scripts/buy-point/run.mjs` L131–132 离线调用前两者）。按 Lead 裁定：**完整迁移归 `factor-checks.md`（retained_judges），不挂回 FP 链、不在 BP 模块重复实现**（见 §8 Q3）。
5. **筹码门（④）停用开关**：`CHIP_GATE_ENABLED=false`（mapper L177）。`chipArms` 照算（holder_concentration=strong），但仅在开关为 true 时进入决策（L358–360）。本文件要求 Rust **保留该代码分支与常量**，测试可参数化置 true 对拍。
6. **塞单门（⓪）为当前 BPF3 唯一代码拒因**：`stuffingHit = eqWallets !== null && eqWallets >= STUFFING_MAX_EQ_WALLETS(8)`（mapper L348–351；`STUFFING_MAX_EQ_WALLETS` L133；service 另有同式 `stuffingOnly` 快路径 L354–368 / L539–554）。

### 0.3 矩阵 / 测试映射

- `pointtype-arm-matrix.json`：
  - 29 pointType（active 11 / inactive 18）、7 sellPointType、119 `gateArms` 码、490 FA 因子键。
  - **buyPoint policy 分布（Node 实测自矩阵）**：`stuffingOnly` 25 类；`skip` 1 类（`quiet_hold_low_turnover`，active）；`buyPoint` 缺省 3 类（`strongbacker_solo_dance` inactive、`unfired_low_activity` inactive、`normal` active）。`normal` 缺省经 `resolveGateActivation` 落为 `full`（`gate-layer.js` L55）。active 11 类 = 9 类 `stuffingOnly` + `quiet_hold_low_turnover` `skip` + `normal` `full`。
  - 与 BP 直接相关的矩阵元素：`gateArms.codes`（119）**不含** `stuffing_gate`（塞单门是 BP 门的代码门行，不是 FP 臂码），也**不含** `arb_bot_holdings`/`oversell_residual`（Node 实测 `includes` 均 false）；`arb_bot_holdings`/`oversell_residual` 只列于 `gateArms.policyMissingFromGateArms`（8 名：`act_low, arb_bot_holdings, fam_holding_dumping, fam_holding_thin, gap_split_shape, oversell_residual, split_buy_mid, wash_wallet_cluster`，对应部分 policy 的旧豁免引用）；FP 侧已删臂，矩阵仅留引用缺失记录（见 §8 Q3）。
  - 本模块**不定义** pointType / FA 因子键。
- 测试矩阵（`test-matrix.json` 相关建议 crate=`richer-analysis` / `richer-strategy`）与基线实测（2026-12-24 本地 `node test/<file>`，零 DB 零网络）：

| 测试 | 基线结果 | 覆盖/锚点 |
|---|---|---|
| `test/_test_buy_point_lib.cjs` | 通过（脚本自报 **588 断言**） | 快照全键手算（A）、famousTraces（A9/A9b）、cheatBurst（A10）、塞单/砸块（A11）、famBurstWave（A12）、burstWaveQuality（A13）、BP85 闪进闪出（A14）、窗边界（B）、两态（C）、state（D）、mapper 门链/透传（E）、题集/清洗（F/F2）、buy-point lib（G–L）、launchSquad（T）、launchDefer（T2）、oversell（V）、arbBot（W）、famousFollowBnb（X）、launchDefer 豁免（Y） |
| `test/_test_buy_point_check_service.cjs` | 通过（**43 断言**） | 五状态（A）、迟到丢弃（B）、prompt 首行（C）、inflight（D）、settle（E）、signalInfo（F）、冷却（G）、源码防线（H）、anchorMs/persist（I）、BP55 退役（P）、FP 门（FP） |
| `test/_test_participant_profile.cjs` | 通过（19 passed / 0 failed） | top 买家（A1–A5）、聚合（B1–B8）、service 挂点与回测门控（C）、源码锁（D） |
| `test/_test_factor_responders.cjs` | 通过（136 通过 / 0 失败） | 版本常量、BPF3 `answerBuyPointQuestions`（D1/D 段）、service 因子模式（F）、引擎挂点（G）、零依赖（H） |
| `test/_test_gate_layer.cjs` | 通过（120 通过 / 0 失败） | A 纯函数层（门行三元组/模糊）；B service `prepareGateLayer`/`evaluateFactorBp`/AF；C 决策核穷举对拍；D 引擎编排 |
| `test/_test_factor_prebuy_check.cjs` | 通过（19 passed / 0 failed） | A 老门清理 28 门已删回归（含 crash/malicious_dump 门不在 GATE_ARM_CODES）；B–D |
| `test/_test_crash_form_gate.cjs` | 通过（30 通过 / 0 失败） | `judgeCrashForm` 纯函数分支（当前不挂 FP 臂链） |
| `test/_test_launch_bundle_dom.cjs` | 通过（26 通过 / 0 失败） | `armLaunchBundleDom`（读 `buyDerived.launchSquad.domPct`） |
| `test/_test_dust_padded_crowd_arm.cjs` | 通过（40 通过 / 0 失败） | 读 `snapshot.ticks` 的显式臂 |
| `test/_test_fp_arm_prune.cjs` | 通过（162 断言） | 按 policy 裁剪门行（含塞单门行） |
| `test/_test_fp_arm_add_mix.cjs` | 通过（59 通过 / 0 失败） | 显式激活臂/policy 防线 |
| `test/_test_cheat_market_reset.cjs` | 通过（20 断言） | 快照/issue 联动 |
| `test/_test_backtest_mem_pullticks.cjs` | 通过（11 断言） | `memPullTicksFromIndex` 契约（回测门层取数） |
| `test/_test_prior_buyers_gone_arm.cjs` | **基线陈旧红**（30 passed / 5 failed） | FP 版本/注册表/信号页文字过期（非 BP 目标）；不以其为 BP 行为 oracle |
| `test/_test_factor_gate_categories.cjs` | **基线陈旧红**（124 passed / 6 failed） | FP 分类与页面旧文案/旧门列表过期（非 BP 目标） |

### 0.4 明确不在本文件范围

- `cheat-snapshot.js` 的 `computeDerived` 全量实现（本文件只列 BP 消费到的字段与精确公式/行号，契约见 §3.2/§3.7）。
- `factor-pre-buy-check.js` 全部臂与判据（权威归 `factor-checks.md`；含保留纯函数 `judgeMaliciousDump`/`judgeCrashNumeric`/`judgeCrashForm` 的完整迁移，本文件不重复实现，只列其读 `snapshot`/`snapshot.buyDerived` 的键，§3.7）。
- `gate-layer.js` 非 BP 门/决策全貌与 15 导出（权威归 `factor-checks.md` §4；本文件只锁 BP 侧契约并回链）。
- 引擎编排 `_gateLayerEvaluate`、`BacktestEngine` 装载与回测接线（M5/M2 spec；本文件锁调用契约及回测零写语义）；旧挂点 `_bpGateEvaluate` 仅 JS 参考，Rust 不实现（§5/§8 Q10）。
- Web/信号页渲染（M6）、runbook/CLI 部署工具。
- Jev 题面文本、state-builder 与 LLM 调用（Gate 0/Lead 裁定不迁；本文件仅列 v2 默认字段/常量与 fail-fast 要求）。
- 门控阈值/pointType 判据（注册表数据，单一真相源为 `point-type-router.js` 与 `strategy_library` 最新版）。

---

## 1. 现行运行时拓扑

### 1.1 全因子代统一门层（现行主路径）

```
买信号 fire（引擎信号源门链）
  → AbstractTradingEngine._gateLayerEvaluate (L2111)
      1) 组 meta（内存：token/faState；无 DB）
      2) bpSvc.prepareGateLayer(token, meta, context, {pullTicks, anchorMs})
         settle(waitIdle/race/延时) → pullTicks(token, anchorMs) → 行环完整性/空检
         → minTicks(默认 6) → _normalizeMeta(=null createMeta) → buildBuyPointSnapshot
         → {ok:true, token, snapshot, pull, meta} | {ok:false, status, ...}
      3) 按 pointType policy 激活集（gateUsage）：
         FP  evaluateFactorPreBuy(..., {prebuilt: prep, pruneInactiveArms:true, ...})
         TPA（tpaCheck:'active' 且 FP 有效通过）
         AF   evaluateActFront(..., {prebuilt: prep})       (actFront≠pass)
         cheat gateBuyPoint(...)                           (cheatCheck≠skip，独立取数)
      4) plan = gateLayerBpPlan(...)  // reached / stuffingOnly / writeBpRow
      5) 若 prepOk && usage.bp:
            bpSvc.evaluateFactorBp(prep, context,
                 {stuffingOnly: plan.stuffingOnly, writeRow: plan.writeBpRow,
                  deferWriteRow: isLive===true})
      6) decideGateLayer(...) → 五段+gateLayer 写 metadata；BP 拒→failed
```

- `prepareGateLayer` 在 `_gateLayerEvaluate` 中**无论 usage.bp 与否都会被调用**（它是所有门的共享取数）；`usage.bp=false`（policy `buyPoint:'skip'`）时只跳过 `evaluateFactorBp` 与塞单门行生成。
- 共享给 cheat/AF/FP 的快照：`prep.snapshot.cheatDerived` 与 `buildSnapshotFromRows(rows, meta, {capped, anchorTickCount}).derived` **逐位一致**（`_test_gate_layer.cjs` B1c 锁）。
- BP 判定结果进入 `decideGateLayer` 的 `sections.buyPoint`；`writeBpRow` 仅在「到达 BP（FP/TPA/AF/cheat 均无有效拒）∧ `activation.bp==='full'` ∧ prepOk」时为真（`gate-layer.js` L145–163）。

### 1.2 旧挂点 / 混代包路径（回滚基线；Rust 按 Gate 0 对 v1 拒启）

```
引擎旧挂点 _bpGateEvaluate (L2467)
  → bpSvc.gateBuyPoint(token, meta, context, {anchorMs?, cheatBurst?, stuffingOnly?, awaitMs?})
      factorMode=true：直接 await _chain（无 inflight join / 无 awaitMs 竞速）
      factorMode=false：inflight join + Promise.race(awaitMs)；超时返回 {status:'timeout', late:chain} 且 late 继续落行
  → _chain：settle →（非 factorMode 加载 LLM）→ 失败冷却 → 拉数(双源) → minTicks
      → createMeta(wss_events) → normalizeMeta → buildBuyPointSnapshot(signalInfo, cheatBurst, arbBotWallets)
      →（非 factorMode）buildBuyPointState → stuffingOnly 快路径 / participantProfile / Jev或BPF3 → mapper → _writeRow
```

### 1.3 BPF3 默认行为（现行主包 v185 三模块 v2）

- `answerBuyPointQuestions(snapshot)` 恒 `{answers:{}, model:'factor@BPF3', usage:null}`。
- `buildBuyPointObservation({}, snapshot.buyDerived)`：
  - `dimensions` 5 键全 null；
  - `patternArms=[]`、`entryArms=[]`、`gateArms=[]`、`chipArms=[]`；
  - `eqWallets` 来自 `snapshot.buyDerived.exactEqualBlockMaxWallets`（finite number 才非 null）；
  - `stuffingHit` 真 → `assessment={bucket:'poor',prob:null,rule:'stuffing_gate'}`；否则 `{bucket:'neutral',prob:null,rule:'gates_passed'}`；
  - `anchors` 仍按 146 键完整投影（digest/signal metadata 可观测）。
- `stuffingOnly` 路径（policy 25 类、含 9 个 active 类）：不调 `answerBuyPointQuestions`/mapper；命中→`{bucket:'poor',prob:null,rule:'stuffing_gate'}`，未中→`{bucket:'neutral',prob:null,rule:'policy_stuffing_only'}`；`policy:'stuffingOnly'`；`dimensions/anchors/model/usage=null`；命中或 eqW 非 null 时带 `stuffingEqWallets`。
- 判决：BPF3 全门路径**唯一代码拒因 = 塞单门**（见 §8 Q2/Q3 已裁定：crash/malicious_dump judge 归 factor-checks 完整迁移、不在 BP/FP 门链）。

---

## 2. 输入 / 输出契约

### 2.1 输入：DB 行 `rows`、`tokenMeta`、`options`

**行字段（`wss_price_ticks` 行；来自 service 的 `TICK_SELECT_COLUMNS` L90 或回测/回归行）**：

| 字段 | 类型 | 语义/归一化（`cheat-snapshot.js` L334–386） |
|---|---|---|
| `block_time` | ISO 字符串 | `Date.parse` 算 `dt`；解析失败 → `ms=NaN`（`dt` 计算见下） |
| `block_number` | number\|null | 链上真序排序主键（`?? 0`）；`tick.block = r.block_number ?? null` |
| `log_index` | number\|null | 次键（`?? 0`） |
| `tx_hash` | string\|null | `tick.txHash = r.tx_hash ?? null` |
| `trade_type` | 任意 | `=== 'buy'` → `side='BUY'`；**其余一律 `'SELL'`**（L353） |
| `bnb_amount` | number | `tick.bnb = r.bnb_amount`（不 `Number()` 强转；后续多处 `t.bnb || 0`） |
| `token_amount` | number\|null | `tick.tok = r.token_amount ?? null` |
| `price_bnb` | number\|null | `tick.priceBnb = r.price_bnb ?? null` |
| `price_outlier` | bool | `tick.outlier = r.price_outlier === true`（仅严格 true） |
| `trader_address` | string\|null | `tick.tr = lower-case 或 null`；`viaRouter = isRouterTrader(r)`（trader 层命中聚合路由 9 址） |
| `sender_address` | string\|null | `tick.se = lower-case 或 null`；`senderMissing = !r.sender_address` |
| `quote_token` | string\|null | `tick.quote = r.quote_token ?? null` |
| `wallet` | 派生 | `walletOf(r) = r.sender_address || r.trader_address || null`（**原样大小写**，不回小写；L280–282） |

- 排序：`sorted = [...rows].sort((a,b) => (a.block_number ?? 0)-(b.block_number ?? 0) || (a.log_index ?? 0)-(b.log_index ?? 0))`（JS 稳定排序，L335–339）。`tick.i` = 排序后下标（0 基）。
- 时间基准：`createdMs = tokenMeta.createdAt ? Date.parse(tokenMeta.createdAt) : null`；`baseMs = Number.isFinite(createdMs) ? createdMs : (sorted.length ? Date.parse(sorted[0].block_time) : null)`；`dtBase = Number.isFinite(createdMs) ? 'created' : 'first_tick'`。`dt = Number.isFinite(ms) && baseMs !== null ? Math.round((ms - baseMs)/1000) : null`（L341–352）。**`dt=NaN` 精确语义（实测 P-NaN-1/2）**：`baseMs` 可为 `NaN`（createdAt 缺失/非法且排序首行 `block_time` 不可解析）；**某行 `block_time` 可解析（`ms` finite）且 `baseMs=NaN` 时该行 `dt=NaN`**；**该行 `block_time` 不可解析（`ms=NaN`）时 `dt=null`**。因此全坏行/单行坏行所有 `dt=null`，不会出现 NaN；只有「排序首行坏 + 后续可解析行」才得 `[null,NaN,NaN,…]`。`dt=NaN` 的 `bpTEndOf` 与下游后果见 §3.1/§4 Q-BP-14。
- `anchor.tickCount = Number.isFinite(options.anchorTickCount) ? options.anchorTickCount : ticks.length`（L376）。
- `capped = options.capped === true`；`tokenMeta = {...tokenMeta}`（浅拷贝）。
- 钱包聚合 `wallets = aggregateWallets(ticks, tokenMeta)`（L394–413）：跳过 `!t.wallet` 与 `isRouterWallet(t.wallet)`（小写命中 9 址）；字段 `{w, buyBnb, buyN, sellBnb, sellN, buyTok, sellTok, maxBuyBnb, firstBuyDt, firstSellDt, lastActDt, isCreator}`；按 `buyBnb` 降序（稳定，等值保持首次出现序）；`isCreator = w.toLowerCase() === creatorAddress.toLowerCase()`；`firstBuyDt`/`firstSellDt` 仅首笔非 null dt 写入（先遇先得）；`lastActDt = max 非 null dt`；`maxBuyBnb` = 单笔 BUY 最大（`bnb || 0`，含尘；不累计）。`buyTok/sellTok` 行缺列按 0 累加（L403）。
- `cheatDerived = base.derived = computeDerived(snapshot, options.famousRoster)`（L384；只列 BP 消费字段，§3.2/§3.7）。

**`tokenMeta`（service `_normalizeMeta` L855–867 / 引擎构造 L2120–2129）**：
`{address(token 小写), symbol|null, name|null, platform|null, quoteToken(来自 pull 尾扫最后非空 quote_token) | null, createdAt(tokenMeta.createdAtMs ? new Date(createdAtMs).toISOString() : (tokenMeta.createdAt || null)), totalSupply(number|null), creatorAddress(tokenMeta.creatorAddress || createMeta.creator || null), createTxHash(createMeta.txHash || null)}`。
注意：`createdAtMs=0` 为 falsy → 走 `createdAt`；非法 `createdAtMs` 使 `toISOString()` 抛 RangeError（被 `prepareGateLayer` catch 为 `status:'error'`）。`tokenMeta.launchPriceBnb` 若 >0 可作为逐票 P0（snapshot L858–863），`_normalizeMeta` **不透传**该字段（仅离线 runner 直接传 meta 时可用）；`prepareGateLayer` meta 也无 `launchPriceBnb`。

**`buildBuyPointSnapshot(rows, tokenMeta, options={})`（L1851–1865）options**：
- `capped`（bool）：透传；
- `anchorTickCount`（number）：状态锚（state 展示/锚语义）；
- `famousRoster`：`undefined`=读默认名单文件（`loadFamousRoster()`，模块级缓存，config 缺失→null）；`null`=名单缺失（famous 轴 null）；`Set<string>`=注入（元素须小写）；
- `arbBotWallets`：`undefined`/`null`=未注入（两键 null）；`Set<string>`（空集也有效）=计算（空集→0/0）；
- `signalInfo`：`{signalId, createdAt, firePriceBnb, strategyName}` 或 null；
- `cheatBurst`：cheat 门 burst 透传对象或 null（BP67，仅 state `[ANCHOR]` 渲染用，见 L97–104）。

**输出 `BuyPointSnapshot`**（L1853–1864）：
```
{ tokenMeta, anchor:{tickCount}, capped:boolean, dtBase:'created'|'first_tick',
  ticks:[Tick...], wallets:[Wallet...], cheatDerived: Derived,
  buyDerived: BuyDerived, signalInfo: options.signalInfo || null,
  cheatBurst: options.cheatBurst || null }
```
`prepareGateLayer` 的 `prep.snapshot.signalInfo`/`cheatBurst` 恒 null（未传）。

### 2.2 `buyDerived` 全键（76 键；Node 探针空输入键序实测）

按返回对象字面量顺序（L1750–1836）：
`tokenAgeSec, spanSec, currentVsAthPct, secSinceAth, madeHigh120, chg5Pct, chg10Pct, chg30Pct, maxChg5Pct, maxDn5Pct, nearMaxUp5Pct, nearMaxDn5Pct, recentDip5Pct, recentDip5SecAgo, recentDip5UnrecoveredPct, priceBuckets, swingPoints, swingLegs, swingHighCount, swingLowCount, swingLastDir, secSinceSwingHigh, secSinceSwingLow, currentVsSwingHighPct, currentVsSwingLowPct, swingRisePct, swingRiseSec, swingMaxAmplPct, launchPriceBnb, currentVsLaunchPct, athVsLaunchPct, minVsLaunchPct, curVsMinGapPct, launchCovered, launchMinVsFloorPct, launchSquad, launchDefer, mcapBnb, mcapPeakBnb, mcapFromPeakPct, holdersNow, holdersDelta60, win, top1BuyPct60, top1SellPct60, routerBuyPct60, halfTpmEarly, halfTpmLate, rateTrend, burst5In120, bundledBlock, exactEqualBlockMaxWallets, exactEqualBlockClusters, dumpBlock, dump2Block, totalVolumeBnb, bigHolderSellBnb60, exitSellerCount60, bigHolderSellerMinBuyRatio60, oversellBnb, oversellerN, anchorWalletN, oversellSecToAnchor, arbBotHoldCircPct, arbBotHolderN, activity, chip, openSeg, firstBuyBnb, firstBuySharePct, firstBuyDtSec, firstBuyWallet, phaseSplit, famousTraces, burstWaveQuality, famBurstWave`。

嵌套形状：
- `win`: `{30:{buyBnb,sellBnb,buyN,sellN,netBnb,buySharePct,ticksPerMin,buyers,sellers,maxBuyBnb,newBuyers}, 60:{...}, 120:{...}}`（键在 JS 对象里为字符串 `"30"` 等）。
- `priceBuckets`: `Array<{dt:number|null, price:number}>`。
- `swingPoints`: `Array<{dt,price,kind:'high'|'low'}>`；`swingLegs`: `Array<{fromDt,toDt,amplPct}>`（`swingPoints`/`swingLegs` 为 null 当 `<2` 可靠价）。
- `launchSquad`: `{waveWallets, domPct}|null`；`launchDefer`: `{bigBuyBnb, sinceFirstTradeSec, minVsFloorPct, firstWaveCleared, laterHolders, famBlockPct}|null`。
- `burst5In120`: `{n, buyBnb, wallets}|null`；`bundledBlock`: `{block,n,buyBnb,wallets,dt}|null`。
- `exactEqualBlockClusters`: 最多 3 条 `{block,amt,wallets,n,sumBnb,firstDt}`；`dumpBlock`/`dump2Block`: `{block,block2,sellBnb,dropPct,sellers,topSellerPct,dt,endDt,followBuyRatio,followBuyBnb,secToAnchor}|null`。
- `activity`: **恰 28 键**（空输入实测键序）：`spanSec,tickCount,idlePct,buyMedianBnb,throughputBnbPerMin,maxDrawdownPct,nearSegTickN,nearSegTicksPerMin,nearSegBuyMedianBnb,nearSegBnbPerMin,nearSegMaxGapSec,nearSegBuyN,nearSegSellN,nearTail10TickN,nearTail10BnbPerMin,nearPre20BnbPerMin,nearTail10SellWallets,actWeightedThroughputBnbPerMin,nearPre10GapSec,nearPre10Wallets,nearTail5TickN,nearTail5BuyN,nearTail5BuyBnb,nearTail5BuySharePct,nearTail7BuyN,nearTail10BuyN,nearTail10BuyBnb,nearTail10SellBnb`。
- `chip`: 13 键 `famousDominancePct,famousFollowerTop3Pct,famousGroupBuyPct,posHolderCount,top1HoldCircPct,top1Top2HoldCircPct,top3HoldCircPct,holderHHI,holderHHIEntities,circSupplyPct,sameBlockHoldPct,equalBandHoldPct,buyersTotal`。
- `openSeg`: `{buyBnb,buyN,buySharePct,bigBuyN,bigBuyBnb,lateBuyBnb,lateTicksPerMin}`。
- `phaseSplit`: `{firstSellDt, secSinceFirstSell, preBuyBnb, preBuyN, preDustBuyN, preDustSellN, preBuySharePct, postBuyBnb, postBuyN, postSellBnb, postSellN, postBundledBlock:{block,n,buyBnb}|null}|null`。
- `famousTraces`: `null`（roster null）或 `{wallets:[{w,buyBnb,buyN,firstBuyDt,firstBuyPriceBnb,lastSellDt,sellBnb,sellN,firstSellDt,netBnb,entryVsLaunchPct,holdSec,fastFlip}], lastSellDt, lastSellPriceBnb, lastSellVsLaunchPct, lastSellToAnchorSec, groupBuyBnb, groupBuyPct, famousFollowBnb, famousCohortMaxWallets, groupEntryAvgBnb, postEntryMinBnb, postSellTroughPct, groupSellBnb, groupSellPct, groupFirstBuyDt, groupFirstBuyRank, netSumBnb, presenceNetBnb, inCustodyCount, lowEntryN, fastFlipN, holdingN, fastFlipArmReady}`。
- `famBurstWave`: `null` 或 `{stallSec, waveFromDt, waveToDt, waveRows, waveBuyN, waveBuyBnb, famSysSharePct, famousFirstInWave, mirrorClusters, anchorNearWave}`。
- `burstWaveQuality`: `null` 或 `{exitDt, waveBuyBnb, waveWallets, whaleWallets, whaleMergedGroups, preWaveBuyBnb}`。

### 2.3 mapper 输出 `BuyPointObservation`

`buildBuyPointObservation(answers, anchors=null)`（L272–549）返回：
```
{
  dimensions: { price_trend, holder_concentration, price_level, market_pattern, entry_shape }, // 全 5 键恒在场；值 {bucket,prob}|null
  assessment: { bucket:'good'|'neutral'|'poor'|'insufficient', prob:number|null, rule:string, [exempt:{code,totalVolumeBnb}] },
  anchors: { ...146 键（见下） }
}
```
- `dimensions` 键序固定为 `DIMENSION_IDS`（L82–88）；每个值 `_choice(answers, id, DIMENSION_LEVELS[id], false)` → 缺答案/无 `probabilities` → null；在场 → argmax（`p > best.prob` 严格大于，平局取 `Object.entries` 首键）+ 桶域校验；未知桶名 throw（文案见 §3.4）。
- `anchors` 恰 **146 键**（Node 探针实测，键序见 L385–547）：先时点位置/发行价/市值/holder/动量/速度/暴跌/首买/摆动 38 键 → `win` 30 键（`win30BuyBnb…win120NewBuyers`）→ 参与/节奏/burst/bundled/stuffing → `dumpBlock*` 7 + `dump2*` 7 + totalVolume → phaseSplit 10 → 卖压 2 → `act*` 21 → `chip*` 10 → `openSeg*` 7。
- 完整 146 键清单（探针 `Object.keys` 实测顺序）：
  `tokenAgeSec,spanSec,currentVsAthPct,secSinceAth,launchPriceBnb,currentVsLaunchPct,athVsLaunchPct,minVsLaunchPct,curVsMinGapPct,launchCovered,mcapBnb,mcapPeakBnb,mcapFromPeakPct,holdersNow,holdersDelta60,chg5Pct,chg10Pct,chg30Pct,maxChg5Pct,maxDn5Pct,nearMaxUp5Pct,nearMaxDn5Pct,recentDip5Pct,recentDip5SecAgo,recentDip5UnrecoveredPct,firstBuyBnb,firstBuySharePct,firstBuyDtSec,swingHighCount,swingLowCount,swingLastDir,secSinceSwingHigh,secSinceSwingLow,currentVsSwingHighPct,currentVsSwingLowPct,swingRisePct,swingRiseSec,swingMaxAmplPct,win30BuyBnb,win30SellBnb,win30BuyN,win30SellN,win30NetBnb,win30BuySharePct,win30TicksPerMin,win30Buyers,win30Sellers,win30NewBuyers,win60BuyBnb,win60SellBnb,win60BuyN,win60SellN,win60NetBnb,win60BuySharePct,win60TicksPerMin,win60Buyers,win60Sellers,win60NewBuyers,win120BuyBnb,win120SellBnb,win120BuyN,win120SellN,win120NetBnb,win120BuySharePct,win120TicksPerMin,win120Buyers,win120Sellers,win120NewBuyers,top1BuyPct60,top1SellPct60,routerBuyPct60,halfTpmEarly,halfTpmLate,burst5N,burst5BuyBnb,burst5Wallets,bundledBlockBnb,bundledBlockWallets,bundledBlockN,bundledBlockDt,exactEqualBlockMaxWallets,dumpBlockBnb,dumpBlockDropPct,dumpBlockSellers,dumpBlockTopSellerPct,dumpBlockFollowBuyRatio,dumpBlockFollowBuyBnb,dumpBlockSecToAnchor,dump2BlockBnb,dump2BlockDropPct,dump2BlockSellers,dump2BlockTopSellerPct,dump2BlockFollowBuyRatio,dump2BlockFollowBuyBnb,dump2BlockSecToAnchor,totalVolumeBnb,phaseSplitSecSinceFirstSell,phaseSplitPreBuyBnb,phaseSplitPreBuyN,phaseSplitPreBuySharePct,phaseSplitPostBuyBnb,phaseSplitPostBuyN,phaseSplitPostSellBnb,phaseSplitPostSellN,phaseSplitPostBundledBnb,phaseSplitPostBundledN,bigHolderSellBnb60,exitSellerCount60,actSpanSec,actTickCount,actIdlePct,actBuyMedianBnb,actThroughputBnbPerMin,actMaxDrawdownPct,actNearSegTickN,actNearSegTicksPerMin,actNearSegBuyMedianBnb,actNearSegBnbPerMin,actNearSegMaxGapSec,actNearSegBuyN,actNearSegSellN,actNearTail5TickN,actNearTail5BuyN,actNearTail5BuyBnb,actNearTail10TickN,actNearTail10BnbPerMin,actNearPre20BnbPerMin,actNearTail10SellWallets,actNearTail5BuySharePct,chipFamousDominancePct,chipFamousFollowerTop3Pct,chipFamousGroupBuyPct,chipPosHolderCount,chipTop1HoldCircPct,chipTop1Top2HoldCircPct,chipTop3HoldCircPct,chipSameBlockHoldPct,chipEqualBandHoldPct,chipBuyersTotal,openSegBuyBnb,openSegBuyN,openSegBuySharePct,openSegBigBuyN,openSegBigBuyBnb,openLateBuyBnb,openLateTicksPerMin`。
- 观测记录**无 `verdict`/`grade`/`score`/`recommendation` 键**（`_test_buy_point_lib` E 断言 JSON 反证）；`rule` 是门来源留痕。
- 未投影进 anchors 的 `buyDerived` 字段（parity 缺口；**Lead 裁定严格保持现状，不补齐**；按程序化全键 diff，除下表外 146 anchors 与 derived 无其它遗漏：`openSeg` 7/7、`burst5In120` 3/3、`win` 10/11×3、`activity` 21/28、`chip` 10/13）：
  - **顶层整对象/数组/标量**（实列 20 项；嵌套缺项 26 键）：`madeHigh120`、`priceBuckets`、`swingPoints`、`swingLegs`、`launchMinVsFloorPct`、`launchSquad`、`launchDefer`、`rateTrend`、`exactEqualBlockClusters`、`bigHolderSellerMinBuyRatio60`、`oversellBnb`、`oversellerN`、`anchorWalletN`、`oversellSecToAnchor`、`arbBotHoldCircPct`、`arbBotHolderN`、`famousTraces`、`burstWaveQuality`、`famBurstWave`、`firstBuyWallet`（另 `win`/`activity`/`chip`/`bundledBlock`/`dumpBlock`/`dump2Block`/`phaseSplit` 见嵌套缺项）；
  - **嵌套缺项**：`win[W].maxBuyBnb`（3 键）、`activity.nearTail7BuyN`、`activity.nearTail10BuyN`、`activity.nearTail10BuyBnb`、`activity.nearTail10SellBnb`、`activity.actWeightedThroughputBnbPerMin`、`activity.nearPre10GapSec`、`activity.nearPre10Wallets`（7 键）、`chip.holderHHI`、`chip.holderHHIEntities`、`chip.circSupplyPct`（3 键）、`bundledBlock.block`（1 键：anchors 仅有 `bundledBlockBnb/Wallets/N/Dt`）、`dumpBlock.block`、`dumpBlock.block2`、`dumpBlock.dt`、`dumpBlock.endDt`（4 键）、`dump2Block.block`、`dump2Block.block2`、`dump2Block.dt`、`dump2Block.endDt`（4 键）、`phaseSplit.firstSellDt`、`phaseSplit.preDustBuyN`、`phaseSplit.preDustSellN`、`phaseSplit.postBundledBlock.block`（4 键）。消费方可直接从 `buyDerived` 读（FP/研究工具如此）。

### 2.4 service 输出契约

- `prepareGateLayer` 返回：
  - `{ok:true, token, snapshot, pull, meta}`（L335）；
  - `{ok:false, status:'error', reason:'invalid_token'}`（空 token，L292）；
  - `{ok:false, status:'insufficient_history', reason:'pullTicks_absent', anchorTickCount:0}`（L308）；
  - `{ok:false, status:'insufficient_history', reason:'ring_miss', anchorTickCount:0}`（L314）；
  - `{ok:false, status:'insufficient_history', reason:'ring_partial', anchorTickCount: mem.anchorTickCount ?? mem.rows.length}`（L318）；
  - `{ok:false, status:'insufficient_ticks', anchorTickCount: pull.anchorTickCount}`（L326）；
  - `{ok:false, status:'error', reason: e?.message || String(e)}`（L339 catch）。
  - `pull` 对象：`{rows, anchorTickCount, capped, partial:false, fromMem:true, watermark, quoteToken}`（L320–323）。
- `evaluateFactorBp(prebuilt, context={}, opts={})` 返回：
  - `stuffingOnly`：`{status:'assessed', assessment:{bucket:'poor'|'neutral', prob:null, rule:'stuffing_gate'|'policy_stuffing_only'}, dimensions:null, anchors:null, model:null, usage:null, policy:'stuffingOnly', [stuffingEqWallets:number]}`（L360–368）；
  - 全门：`{status:'assessed', assessment, dimensions, anchors, model, usage}`（L392–399；model=`'factor@BPF3'`，usage=null）；
  - mapper 异常：`{status:'fail', reason:'mapper_error'}`（L378）；
  - 外层异常：`{status:'fail', reason:'chain_error'}`（L403）。
- `gateBuyPoint`（旧路径）：`{status:'disabled'|'invalid_token'|'assessed'|'timeout'+late|'insufficient_ticks'|'fail', ...}`（L418–456；详见 §3.5）。
- `_chain`（旧路径）：`assessed` 返回 `{status, assessment, dimensions, anchors, model, usage, [participantProfile]}`；失败 `{status:'fail', reason:'llm_load'|'cooldown'|'jev_timeout'|'jev_error'|'mapper_error'|'chain_error'}`；不足 `{status:'insufficient_ticks', anchorTickCount}`。
- `evaluateFactorPreBuy`（FP 门，同服务）：`{status:'assessed', pass, reason, version:'FP183', arms, gates, rawHits, observe, ...}` / `{status:'insufficient_ticks', anchorTickCount}` / `{status:'disabled'|'error', reason}` / `{status:'disabled', reason:'factor_check_disabled'}`（L205–272；判据归 FP spec）。

### 2.5 落库契约（`buy_point_analyses`；`_writeRow` L923–996）

行（L972–986）：
```
{ token_address: token,
  platform: meta.platform || null,
  question_version: this._version,           // factorMode ? 'BPF3' : (llm? BUY_POINT_QUESTIONS_VERSION : null)
  verdict: mapped.verdict ?? 'assessed',
  assessment: mapped.assessment ? mapped.assessment.bucket : null,
  dimensions: mapped.dimensions ?? null,
  answers_raw: raw ? {answers: raw.answers, model: raw.model || null, usage: raw.usage || null} : null,
  jev_prompt: raw && isFirst ? raw.state : null, // 每 (token, version) 首行落全文
  snapshot_digest: digest,
  anchor_tick_count: pull.anchorTickCount,
  fail_reason: mapped.failReason || null,
  signal_id: context.signalId || null,
  source_experiment_id: context.experimentId || null }
```
`snapshot_digest`（L936–971）：
```
{ tickCount: pull.anchorTickCount, capped: pull.capped, watermark: pull.watermark,
  quoteToken: pull.quoteToken || null,
  buyBnb: Number(buyBnb.toFixed(4)), sellBnb: Number(sellBnb.toFixed(4)), // 遍历 pull.rows：trade_type==='buy' 计买，其余计卖；r.bnb_amount||0
  assessment: mapped.assessment ?? null, qualities: mapped.qualities ?? null,
  dimensions: mapped.dimensions ?? null, anchors: mapped.anchors ?? null,
  bp: { tokenAgeSec, spanSec, currentVsAthPct, chg5Pct, chg10Pct, chg30Pct,
        swingHighCount, swingLowCount, swingLastDir, secSinceSwingHigh,
        currentVsSwingHighPct, currentVsSwingLowPct, swingMaxAmplPct,
        mcapBnb, mcapPeakBnb, mcapFromPeakPct, holdersNow, holdersDelta60 }, // 各 ?? null
  participantProfile: participantProfile ?? null }
```
- `_persist=false`（回测隔离）两条路径语义不同（Lead/QA B4）：**`evaluateFactorBp` 的 guard 是 `if (opts.writeRow === true && this._persist)`（L380）→ `persist=false` 时根本不调用 `_writeRow`，零写且 `stats.persistSkipped` 保持 0（实测 P-persist：`analyzed=1, factorAnswered=1, persistSkipped=0`）**；只有真正进入 `_writeRow` 的路径（旧 `_chain` JS 参考路径或直接调用 `_writeRow`）才在 L926 `stats.persistSkipped++` 并返回。Rust 统一门层仅保留前者（`evaluateFactorBp`）路径。
- 写失败：`stats.writeFailed++` + logger.error，不重试不抛（L992–995）。
- 首行防线：进程内 `_promptWritten` Set（键 `${token}\0${version}`），仅首行成功写后加入；版本变化会再落一次；`raw=null`（timeout/error 行）不置 Set 也不写 prompt。
- 全局表 `buy_point_analyses` 行属 token 级资产；服务无粘滞/拉黑/终态（`_test_buy_point_check_service` H 锁 `_sticky/isBlocked/_blacklist` 绝迹）。

### 2.6 其他 DB / 外部接口

- `_pullTicksDb(token, anchorMs)`（L773–813，**仅旧 `_chain` 参考，Rust 不迁**）：`SELECT TICK_SELECT_COLUMNS`（L90：`block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token`）`.eq('token_address', token)`；anchorMs 非空 → `.lte('block_time', new Date(anchorMs).toISOString())`（tail 与 head 查询**两处**均加，源码锁 `_test_buy_point_check_service` I）；tail：`order('block_number', desc).order('log_index', desc).limit(pullLimit)`；空→`{rows:[],anchorTickCount:0,capped:false,watermark:null,quoteToken:null}`；未满帽→反转 tail 为升序，`anchorTickCount=rows.length, capped:false`；满帽（tail.length === pullLimit）→ head 查询 `order asc limit headLimit`，按 `${block_number}:${log_index}` 去重，`rows = headOnly.concat(tailRows.reverse())`，`anchorTickCount = tailRows.length`（=pullLimit，不是 rows.length），`capped:true`（L789–812）。错误即 throw（由 `_chain` 外层 catch 为 `chain_error`）。
- `_watermarkOf(rowsAsc)`：最后一行 `block_number` 非 null → `{block: last.block_number, log: last.log_index ?? null, key: `${block}:${log ?? 0}`}`；否则 null（L842–846）。
- `_latestQuoteToken(rowsAsc)`：从尾向前找首个 truthy `quote_token`（L848–853）。
- `_loadCreateMeta(token)`（L873–895，**仅旧路径参考，Rust 不迁**）：查 `wss_events.select('payload').eq('token_address',token).eq('kind','token_create').limit(1)`；`out = {creator: p.creator || null, txHash: p.txHash || p.tx_hash || null}`；**错误/无行吞掉返回 `{}` 且失败结果同样写入 `_createMetaCache`（Map，token 级终身缓存——后续不再查）**。只在旧 `_chain`/`evaluateFactorPreBuy` 非 prebuilt 路径调用；统一门层 `prepareGateLayer` 不调（零 DB）。
- `gmgn_wallet_profiles`（T193 观察段 / T198 arbBot 预载）：见 §3.5/§3.6。
- `pullTicks(token, anchorMs)` 契约（引擎注入，`prepareGateLayer` 必传函数；回测 `memPullTicksFromIndex` L171–212；实时 collector `pullTokenTicks(token, pullLimit=3000, headLimit=300)`）：
  - 返回 `null` → `ring_miss`；`rows` 非数组或空 → `ring_miss`；`partial===true` → `ring_partial`（D4：非 TokenCreate 播种条目/被清扫后复活条目）；
  - `{rows, anchorTickCount, capped, partial?}`；实时环：`e.total <= pullLimit` → tail 全量（链上真序，`anchorTickCount=e.total,capped=false`）；超帽 → `anchorTickCount=tail.length(=pullLimit), capped=true`，`rows=headOnly(最早300去重)+tail`；`partial` 原样；
  - 回测 `memPullTicksFromIndex`: 小写 token 查索引；空→`{rows:[],anchorTickCount:0,capped:false}`；anchorMs>0 按 `vt ?? timestamp ?? parse(block_time) ?? Infinity` 上界二分 `<= anchorMs`；缺 `block_time` 就地按 timestamp 补 ISO（T148d 副作用）；`asOf.length<=3000` 全量返回；否则 `head=rows.slice(0,300)` 去重 + 末 3000，`anchorTickCount=tail.length,capped=true`；无 `partial` 字段（回测索引恒完整）。
  - `prepareGateLayer` **不校验** `mem.anchorTickCount` 为 finite（若调用方漏传，`undefined < minTicks` 为 false 会越过预门）——见 §4 Q-BP-15。

---

## 3. 算法与判据

### 3.1 时间/窗口/摆动原语

**`bpTEndOf(ticks)`（L128–135）**：遍历 ticks，跳过 `dt===null||undefined`；`if (tEnd===null || t.dt > tEnd) tEnd=t.dt`。**NaN 语义（实测 B1）**：只跳过 null/undefined——**遇到首个非 null 的 `NaN` dt 时 `tEnd===null` 分支成立，`tEnd` 置 `NaN`**；后续 `t.dt > NaN` 恒 false（即使后续是有限数也不替换）→ **返回 `NaN` 而非 null**。仅当全部 dt 为 null/undefined 或空 ticks 时返回 null；若首个非 null dt 是有限数、其后出现 NaN，则保持有限数（`NaN > finite` 为 false）。注意它取 max dt，不是 ticks 末行 dt（与 `famousTraces` 内 `tEndFt=ticks[last].dt` 及 `oversell` 内 `_ticks[last].dt` 不同）。
**`tEnd=NaN` 下游后果（实测 P-NaN-2：3 行全 BUY，首行 `block_time:'bad'`、后两行 10s/20s，无 createdAt → `dt=[null,NaN,NaN]`、`bpTEndOf=NaN`、`dtBase='first_tick'`）**：
- `bpInWin(t,NaN,W)` 对所有行恒 false（`dt > NaN`/`dt <= NaN` 均 false），窗口族 `win[W]` 全 0（`buySharePct:null`）；`top1*`/`halfTpm*`/`burst5In120` 等基于 `bpInWin` 的族同空（`burst5In120`/`bundledBlock` 不依赖窗，照算）。
- 但 `t.dt !== null/undefined` 为真，**NaN 行仍进入只做 null 守卫的其它族循环**：`tokenAgeSec=NaN`、`spanSec=NaN`、`holdersNow=3`、**`holdersDelta60=1`**（`holdersAt(null)` 计全部 3 行含 null-dt 行；`holdersAt(NaN)` 跳过 `t.dt===null` 行、`t.dt > NaN` 恒 false 计 2 行 → 3−2=1）；`openSeg`：`dts` 过滤后只剩 `[NaN,NaN]`，`Math.min(...dts)=NaN`，`NaN===null` 与 `NaN>90` 均 false 故进入；循环跳过 null-dt 行，NaN 行 `dt<30` 为 false 落入 late 分支，`openBuy` 全 0、`buySharePct=0`（totalBuyBnb=0.6>0）、`lateBuyBnb/lateTicksPerMin=null`（`spanSec=NaN` → `hasLate=false`）；`firstBuy`：首笔 BUY=坏行 `bnb=0.1`、`firstBuySharePct=16.7`（0.1/0.6）、`firstBuyDtSec=null`；`priceBuckets.length=2`（rel 含两个 NaN-dt 行，桶 `dt:NaN`）、`swingHighCount=0/swingLowCount=0/swingLastDir=0/swingMaxAmplPct=null`、`chg=9.09`（NaN 比较不选 prev → 自 rel[0] 起算）；`totalVolumeBnb=0.6`；`launchCovered=false/launchPriceBnb=null`；`launchSquad/launchDefer=null`；`activity.nearTail*` 全 0；`madeHigh120=false`、`secSinceAth=NaN`（`tEnd-arc.athDt`）。
- fixture 必须锁 P-NaN-2 这批完整下游值（见 §4 Q-BP-14 / fixture #29）。

**`bpInWin(t, tEnd, W)`（L138–140）**：`tEnd !== null && t.dt !== null && t.dt !== undefined && t.dt > tEnd - W && t.dt <= tEnd`。半开区间 `(tEnd-W, tEnd]`，下界严格大于；`dt` 等于 `tEnd−W` 不入窗（B 组单测锁 L1056）。`tEnd=NaN` 或 `t.dt=NaN` 时恒 false（`bpInWin({dt:NaN},NaN,30)===false` 实测），**不纳入窗口**；但 NaN 值本身不是 null，会被其它只判 null 的循环处理（见上条）。

**`detectSwings(rel, thrPct)`（L151–182）**：输入 `rel` 为可靠价 tick 数组（按链上真序），`thrPct` 百分比（默认调用 `BP_SWING_THRESHOLD_PCT=20`）。
- `rel.length < 2` → `{points:[], legs:[], lastDir:null, ext:null}`（注意空结构 `ext:null`）。
- 状态：`points=[]`、`dir=0`、`ext=rel[0]`、`runMax=rel[0]`、`runMin=rel[0]`；遍历 i=1..n-1，`t=rel[i]`：
  - `dir===0`：
    - `if (t.priceBnb >= runMax.priceBnb) { runMax=t; ext=t; }`
    - `else if (t.priceBnb <= runMin.priceBnb) { runMin=t; ext=t; }`
    - `else`：`fromMax=(t.price/runMax.price-1)*100`；`fromMin=(t.price/runMin.price-1)*100`；`if (fromMax <= -thrPct) push {dt:runMax.dt, price:runMax.priceBnb, kind:'high'}, dir=-1, ext=t` **`else if (fromMin >= thrPct) push low, dir=1, ext=t`**（同点两阈同时命中时**峰优先**）。
  - `dir===1`（涨段）：`if (t.price >= ext.price) ext=t; else if ((t.price/ext.price-1)*100 <= -thrPct) { push high(ext); dir=-1; ext=t; }`
  - `dir===-1`（跌段）：`if (t.price <= ext.price) ext=t; else if ((t.price/ext.price-1)*100 >= thrPct) { push low(ext); dir=1; ext=t; }`
- `seq = points.map(({dt,price})).concat([{dt:ext.dt, price:ext.priceBnb}])`；`legs[i] = {fromDt:seq[i-1].dt, toDt:seq[i].dt, amplPct: +(((seq[i].price/seq[i-1].price)-1)*100).toFixed(2)}`。
- 返回 `{points, legs, lastDir:dir, ext}`。`points` 元素字段是 **`price`**（非 `priceBnb`）。
- Node 探针（浮点边界，必须照抄 IEEE 运算序）：
  - `detectSwings([{dt:0,priceBnb:1.0},{dt:1,priceBnb:1.25},{dt:2,priceBnb:0.75},{dt:3,priceBnb:1.0}], 20)` → `points=[{dt:2,price:0.75,kind:'low'}]`（在 t=0.75 处直接更新 runMin，随后 1.0 处 `(1/1.25-1)*100 = -19.999999999999996` **不 ≤ -20**，未确认峰）。`thr=15` 时同输入 → `points=[{dt:1,price:1.25,kind:'high'}]`（峰优先确认；legs `[{fromDt:1,toDt:3,amplPct:-20}]`）。

**通用数值/序约定**：
- 所有 `+x.toFixed(n)` 为 JS `toFixed` 后转 Number（去掉尾随 0；`-0` 可能保留）；`toFixed` 对非有限数（NaN/±Infinity）返回 `"NaN"/"Infinity"` 再 `+` 得 NaN/Infinity（除非上游 null 守卫）。
- `t.bnb || 0`：`null/undefined/0/NaN/''` → 0（**NaN 被归 0**）；`t.tok || 0` 同。
- 缺证据两态：窗内无行=0（有证据零值）；缺原料（无可靠价、tok 缺失、supply 缺失、roster 缺失）=null（不以 0 冒充）。
- 所有集合遍历按链上真序（`ticks` 已排序）；Map/Set 插入序决定 tie-break。

### 3.2 快照派生（`computeBuyPointDerived`，L196–1836）

输入 `snapshot`（来自 `buildSnapshotFromRows`：`ticks/wallets/derived/tokenMeta/capped`）；`tEnd=bpTEndOf(ticks)`；`dts = ticks.map(t=>t.dt).filter(v=>v!=null)`；`arc = snapshot.derived?.priceArc || null`（`{first,ath,athDt,last}`；由 cheat-snapshot L2025–2032 仅滤 `outlier`/`priceBnb == null`，不滤 `price<=0`；`ath` 严格大于更新，`athDt=t.dt`）。

#### 3.2.1 时点位置族（L202–209）
- `tokenAgeSec = tEnd`（`number|null`）。
- `spanSec = dts.length>=2 ? Math.max(...dts)-Math.min(...dts) : null`（注意用全部 ticks 的 dt，含 outlier 行）。
- `currentVsAthPct = arc && arc.ath>0 ? +(((arc.last/arc.ath)-1)*100).toFixed(2) : null`。
- `secSinceAth = arc && arc.athDt != null && tEnd!==null ? tEnd - arc.athDt : null`。
- `madeHigh120 = arc && arc.athDt != null && tEnd!==null ? (arc.athDt > tEnd-120 && arc.athDt <= tEnd) : null`（严格下界/闭上界）。

#### 3.2.2 价格族（可靠价：`!t.outlier && t.priceBnb != null && t.priceBnb>0 && t.dt != null`；L211–309）
`rel = ticks.filter(...)`（保持链上真序）。
- `chgOf(W)`（L214–221）：`rel.length<2` → null；`lastPrice = rel[rel.length-1].priceBnb`；遍历 rel：每个 `t.dt <= tEnd-W` 都赋值 `prev=t.priceBnb`（即**rel 序最后一个满足者**）；若 `prev===null` 取 `rel[0].priceBnb`；返回 `+(((lastPrice/prev)-1)*100).toFixed(2)`。`chg5Pct/chg10Pct/chg30Pct = chgOf(5/10/30)`（BP6 短窗；无 chg60/120 键）。
- `maxChg5Pct`（L227–240）：`rel.length>=2` 时维护价格单调递增双端队列（存储下标；`while dq 尾.price >= rel[j].price pop`；push j；`while rel[j].dt - rel[dq头].dt > 5 shift`；若 `dq[0] < j` 则 `chg=(rel[j].price/rel[dq[0]].price-1)*100` 取最大）；最后 `+max.toFixed(2)`，无段 null。`rel.length<2` → null。
- `maxDn5Pct / nearMaxUp5Pct / nearMaxDn5Pct / recentDip5*`（L247–297，同循环双队列）：
  - `dqLo`（队头最低）、`dqHi`（队头最高）维护；`while rel[j].dt - dq[0].dt > 5 shift`。
  - `maxDn5Pct`：对每个 j（`dqHi[0] < j`）算 `chg=(rel[j].price/rel[dqHi[0]].price-1)*100` 取最小；`+toFixed(2)`；无段 null。
  - `if (tEnd !== null && rel[j].dt >= tEnd - 120)`（**含边界**）：用 dqLo 取最大涨 → `nearMaxUp5Pct`；用 dqHi 取最小跌 → `nearMaxDn5Pct`（均 `+toFixed(2)`；起点可早于段界，滑窗自身 ≤5s 限制）。
  - `if (rel[j].dt >= tEnd - 30 && dqHi[0] < j)`：同跌 `chg` 取严格最小（`chg < recentDip5Pct`）→ `recentDip5Pct=chg`、`recentDip5SecAgo=+(tEnd-rel[j].dt).toFixed(0)`、`recentDip5StartIdx=dqHi[0]`；循环后若 `recentDip5Pct !== null`：`recentDip5Pct=+toFixed(2)`；`recentDip5UnrecoveredPct=+((rel[rel.length-1].priceBnb/rel[recentDip5StartIdx].priceBnb-1)*100).toFixed(2)`（现价取 **rel 末行**，不是 max dt 行）；`recentDip5SecAgo` 保持整数秒。
  - 单测实测（A/M fixture）：A fixture `maxChg5=null, maxDn5=-2.5, nearMaxUp5=null, nearMaxDn5=-2.5, recentDip5*=null`；M fixture `maxChg5=50, maxDn5=-23.08, nearMaxUp5=50, nearMaxDn5=-23.08, recentDip5=-23.08/2/0`；族二 B fixture `-25/6/-24`（L174–214）。
- `priceBuckets`（L299–309）：`rel.length>=2` 时 `n=rel.length; per=n/20`；对 b=0..19：`start=Math.floor(b*per), end=Math.floor((b+1)*per)`；`end<=start` 跳过；push `{dt: rel[Math.min(end,n)-1].dt, price: rel[Math.min(end,n)-1].priceBnb}`。`rel.length<2` → `[]`。rowsA（n=17 可靠价）实测 `length=17`，首桶 `{dt:5, price:1e-9}`，末桶 `{dt:215, price:1.6e-9}`（L417–419）。

#### 3.2.3 摆动结构族（L316–345）
`rel.length<2` → `swingPoints/swingLegs/swingHighCount/swingLowCount/swingLastDir/secSinceSwingHigh/secSinceSwingLow/currentVsSwingHighPct/currentVsSwingLowPct/swingRisePct/swingRiseSec/swingMaxAmplPct` 全 null。
否则 `s=detectSwings(rel, 20)`；`lastPrice=rel[last].priceBnb`；`lastHigh=[...s.points].reverse().find(p=>p.kind==='high')||null`；`lastLow` 同构；`highIdx = lastHigh ? s.points.lastIndexOf(lastHigh) : -1`；`legFromPt = highIdx>0 ? s.points[highIdx-1] : null`；`legFromPrice = legFromPt ? legFromPt.price : (rel[0]? rel[0].priceBnb : null)`；`legFromDt = legFromPt ? legFromPt.dt : (rel[0]? rel[0].dt : null)`。
- `points=s.points`；`legs=s.legs`；`lastDir=s.lastDir`；
- `highCount/lowCount` = 各 kind 计数；
- `secSinceHigh = lastHigh && tEnd!==null ? tEnd-lastHigh.dt : null`；`secSinceLow` 同；
- `vsHighPct = lastHigh && lastHigh.price>0 ? +((lastPrice/lastHigh.price-1)*100).toFixed(2) : null`；`vsLowPct` 同；
- `risePct = lastHigh && lastHigh.price>0 && legFromPrice>0 ? +((lastHigh.price/legFromPrice-1)*100).toFixed(2) : null`；`riseSec = lastHigh && legFromDt!==null ? +((lastHigh.dt-legFromDt).toFixed(1)) : null`（**前一确认点=前一摆点，或序列起点 rel[0]**）；
- `maxAmplPct = legs.length ? Math.max(...legs.map(l=>Math.abs(l.amplPct))) : null`。
- rowsA 实测：points `[{dt:5,price:1e-9,kind:'low'},{dt:110,price:2e-9,kind:'high'}]`；legs `[{5,110,100},{110,185,-30}]`；`swingHighCount=1, swingLowCount=1, swingLastDir=-1, secSinceSwingHigh=105, secSinceSwingLow=210, currentVsSwingHighPct=-20, currentVsSwingLowPct=60, swingRisePct=100, swingRiseSec=105, swingMaxAmplPct=100`。
- 题面化事故（F2 单测）：`points` 元素字段误读为 `priceBnb` 曾致 `risePct` 恒 null（L2025–2036）；A9b 证明首买 outlier/高低开锚反例。

#### 3.2.4 近窗族 `win[W]`（W=30/60/120；资金不滤 outlier，人数剔 router；L348–382）
对每个 W：遍历全部 ticks（`bpInWin(t,tEnd,W)` 才计）：
- `bnb=t.bnb||0`；`isBuy = t.side==='BUY'`；买：`buyBnb+=bnb; buyN++; if (bnb>maxBuyBnb) maxBuyBnb=bnb`；否则（side SELL）：`sellBnb+=bnb; sellN++`；`if (t.wallet && !isRouterWallet(t.wallet)) (isBuy?buyers:sellers).add(t.wallet)`。
- `win[W] = {buyBnb:+toFixed(4), sellBnb:+toFixed(4), buyN, sellN, netBnb:+(buyBnb-sellBnb).toFixed(4), buySharePct: buyBnb+sellBnb>0 ? +((buyBnb/(buyBnb+sellBnb))*100).toFixed(1) : null, ticksPerMin:+(((buyN+sellN)/W)*60).toFixed(2), buyers:buyers.size, sellers:sellers.size, maxBuyBnb:+maxBuyBnb.toFixed(4)}`。
- `newBuyers`（L370–382）：`firstBuyDtOf` Map 按链上真序记录每个非 router 且 wallet truthy 的 BUY 钱包**首次出现**的 `t.dt`（若首次为 null 则记 null 且后续不再更新——quirk）；每个 W 统计 `dt !== null && dt > tEnd-W && dt <= tEnd` 的数量。
- rowsA 实测：win30 `{buyBnb:0.15,sellBnb:0,buyN:2,sellN:0,netBnb:0.15,buySharePct:100,ticksPerMin:4,buyers:2,sellers:0,maxBuyBnb:0.1,newBuyers:0}`；win60 `{0.27,0.4,3,2,-0.13,40.3,5,3,1,0.12,0}`；win120 `{1.57,0.45,8,3,1.12,77.7,5.5,4,2,0.6,3}`。
- 边界（B fixture）：dt 恰 `tEnd−30` 不入 30s 窗；伪钱包行资金照计、人数不计；同票 `win30.buyN=1, sellN=1` 实测（L1043–1054）。

#### 3.2.5 总成交额 / 参与结构 / 节奏 / burst / bundled（L384–489）
- `totalVolumeBnb`（L387–389）：全 ticks `Σ(t.bnb||0)`，`+toFixed(4)`（0 行=0）。rowsA 实测 `5.17`（含 outlier 0.4 资金）。
- `top1BuyPct60 / top1SellPct60 / routerBuyPct60`（L392–413）：60s 窗内；`viaRouter` 仅在 BUY 累计 `routerBuyBnb60`；buyBy/sellBy 按非 router wallet 聚合 raw bnb；`maxOf(m)=m.size?Math.max(...m.values()):null`；`top1BuyPct60 = win60.buyBnb>0 && mb!==null ? +((mb/win60.buyBnb)*100).toFixed(1) : null`（分母是**四舍五入后的 win60.buyBnb**，分子是原始聚和）；`top1SellPct60` 同；`routerBuyPct60 = win60.buyBnb>0 ? +((routerBuyBnb60/win60.buyBnb)*100).toFixed(1) : null`。rowsA 实测 `44.4/100/0`。
- `halfTpmEarly / halfTpmLate / rateTrend`（L418–430）：120s 窗内计数；`t.dt > tEnd-60` → late 计数，否则 early（恰 `tEnd-60` 归 early）；若 `nE>0||nL>0`：`halfTpmEarly=nE, halfTpmLate=nL, rateTrend = nE===0 ? 'up' : (nL/nE>1.2 ? 'up' : nL/nE<0.8 ? 'down' : 'flat')`；两段皆 0 → 三者全 null。rowsA 实测 `6/5/flat`。
- `burst5In120`（L434–460）：`wave = ticks.filter(120窗).sort((a,b)=>a.dt-b.dt)`（stable）；`wave.length>=2` 时双指针滑窗（窗宽 5s，`while t.dt-wave[j].dt > 5` 逐出；curWallets Map 计同钱包笔数，逐出为 0 删除；`if (curN > bestN)` 严格更新 bestN/bestBuy/bestWalletN——bestBuy 为当前窗内 BUY raw 和、bestWalletN=当前去重钱包数，含 router 钱包）；返回 `{n:bestN, buyBnb:+bestBuy.toFixed(4), wallets:bestWalletN}`；`wave.length<2` → null。rowsA 实测 `{n:2,buyBnb:0.7,wallets:2}`。
- `bundledBlock`（L467–489）：按 block 聚合 BUY（`block != null`、`!wallet` 或 `isRouterWallet(wallet)` 跳过）；`e={block,n,buyBnb,wallets:Set,dt:t.dt}`（dt 为首次建项行）；best 取 `e.buyBnb > best.buyBnb`（严格，平局保留先遇块）；输出 `{block,n,buyBnb:+toFixed(4),wallets:size,dt}`；无合格 BUY → null。rowsA 实测 `{block:1020,n:1,buyBnb:1,wallets:1,dt:20}`；C 段 router 剔除实测（L1075–1092）：块 500 含 router 两笔 + W_B 0.05 → 仅 0.05；块 502 两钱包 0.34 胜出。

#### 3.2.6 塞单簇 `exactEqualBlock*`（BP77；L498–533）
- 块聚合：仅 BUY、`block != null`、`wallet != null`（**不调用 isRouterWallet**；router 行因钱包同址去重后 <2 不成簇，但两个不同 router 地址同块同额可成簇——quirk）。
- 对每块建 bucket：跳过 `(t.bnb||0) < BP_STUFF_DUST_BNB(0.001)`；key=`Number(t.bnb).toFixed(4)`；同额放同数组。
- 对每个 bucket：`wallets = new Set(rows.map(t=>t.wallet)).size`；`<2` 跳过；cluster `{block: rows[0].block, amt: Number(k), wallets, n: rows.length, sumBnb: Σraw bnb, firstDt: rows[0].dt}`。
- 若 `clusters.length>0`：按 `y.sumBnb - x.sumBnb` 降序（稳定）；`exactEqualBlockMaxWallets = max(wallets)`；`exactEqualBlockClusters = clusters.slice(0,3)`；初始 `exactEqualBlockMaxWallets=0`、`clusters=[]`（无合格簇=0 有证据零值；mapper 塞单门消费）。
- 测试（A11 L684–711）：8 钱包×0.25 同块 7000 → maxWallets=8，簇 sum 2.0 居首；7001 3×0.5 sum 1.5 次；0.0005 尘不入；同钱包两笔不+；router 同址不成簇。塞单门阈值 `STUFFING_MAX_EQ_WALLETS=8`（mapper L133；`>=8` 拒，7 不拦）。

#### 3.2.7 恶意砸块 `dumpBlock` / `dump2Block`（BP77/BP82/BP85/BP88；L549–651）
- 块聚合（遍历全部 ticks，`block != null`）：`e={firstDt:该块首行dt, endDt:该块末行dt（随行更新）, firstPx:null,lastPx:null,sells:Map,sellBnb:0}`；价格为 `typeof t.priceBnb==='number' && t.priceBnb>0` 的首个/末个（**含 outlier**——价格影响事实口径）；SELL 行 `sellBnb += t.bnb||0`（全量），`if (t.wallet && !isRouterWallet(t.wallet)) sells.add wallet += bnb||0`（卖方剔 router）。
- `dropOf(a,b) = (a && b) ? +(((b/a)-1)*100).toFixed(2) : null`。
- `blockWalletSold` Set：全部 SELL 行（block 且 wallet 非 null）`${block}\u0000${wallet}`（BP85，无序匹配：先卖后买同剔）。
- `followObs(endDt, sellBnb)`：`tEnd===null || endDt==null` → `{buyBnb:null,ratio:null,sec:null}`；遍历 ticks BUY 且 dt 非 null；若 `t.block != null && t.wallet != null && blockWalletSold.has(`${t.block}\0${t.wallet}`)` 跳过（同块闪进闪出）；`if (t.dt > endDt && t.dt <= endDt+60) buy += t.bnb||0`（**含 router 承接**）；`ratio = (tEnd-endDt >= 10 && sellBnb>0) ? +(buy/sellBnb).toFixed(3) : null`；返回 `{buyBnb:+buy.toFixed(4), ratio, sec:+(tEnd-endDt).toFixed(1)}`。
- `mkDump(...)`：`{block, block2, sellBnb:+toFixed(4), dropPct, sellers:sells.size, topSellerPct: sellBnb>0 ? +((Math.max(0,...sells.values())/sellBnb)*100).toFixed(1) : null, dt:firstDt, endDt, followBuyRatio:fo.ratio, followBuyBnb:fo.buyBnb, secToAnchor:fo.sec}`。
- 时间隔断 `dumpStale(endDt)`（BP88）：`tEnd!==null && endDt!=null && (tEnd-endDt) >= BP_DUMP_MAX_SEC_TO_ANCHOR(120)`（恰 120 隔断；tEnd 缺失不过滤）。
- 单块候选：遍历 `blocks` Map（插入序）：`d=dropOf(firstPx,lastPx)`；`d===null || d > -8` 跳过；`sellBnb < 0.3` 跳过；`dumpStale(endDt)` 跳过；`if (e.sellBnb > best1Bnb)`（初始 -1，严格）更新 `best1`。
- 相邻对候选：遍历 `[b1,e1]`：`e2=blocks.get(b1+1)`（要求块号相邻且存在）；`sellBnb=e1.sellBnb+e2.sellBnb`；`d=dropOf(e1.firstPx, e2.lastPx)`；同预筛（跌幅 ≤-8、合并卖 ≥0.3、对末 `e2.endDt` 判隔断）；`sellBnb > best2Bnb` 更新；合并 sells Map 求并集求和；`mkDump(b1,b1+1,sellBnb,d,merged,e1.firstDt,e2.endDt)`。
- 测试实测：A11 `dumpBlock` 块 4001 `sellBnb=0.5,dropPct=-11,sellers=1,topSellerPct=100,dt=20,endDt=21,ratio=1.2,buyBnb=0.6,secToAnchor=39`；`dump2Block` 4001+4002 `1.0,-20,2,50,ratio=0.6,secToAnchor=30`；观察窗不足（5s<10）ratio null，已见买入 0.05、距锚 5s；outlier 跌幅计入（-40）；BP88 旧砸盘（距锚 190s）隔断、近 30s 0.4B 递补，边界 120 隔断/119 保留、对以末块判距（L727–818）；BP85 事故：闪进闪出剔后 `followBuyBnb 0.4634→0.1443`，10s 窗 ratio null，相邻对 0.1246（L1011–1019）。

#### 3.2.8 买期/卖期分界 `phaseSplit`（BP79/BP83；L663–716）
- 仅当 `ticks.length >= 4`；找链上真序首笔 `side==='SELL' && (bnb||0) >= BP_PHASE_SELL_DUST_BNB(0.01)` 的下标 `firstSellIdx`；无 → `phaseSplit=null`。
- 遍历全部 ticks（按索引 i 与 firstSellIdx 比较）：
  - BUY：`bnb >= BP_PHASE_BUY_DUST_BNB(0.05)`：i<firstSellIdx → preBuyBnb/preBuyN；i>=firstSellIdx → postBuyBnb/postBuyN（由于 firstSellIdx 是 SELL，等价 i>firstSellIdx）；否则（尘买）i<firstSellIdx → preDustBuyN++（后段尘买不计数）。
  - SELL：i>=firstSellIdx → postSellBnb += bnb（**含尘卖**）/postSellN++；i<firstSellIdx → preDustSellN++。
- `postBundledBlock`：从 `i=firstSellIdx` 起 BUY 且 block 非 null、wallet truthy 且非 router，按 block 计 n/buyBnb；选 `e.n>=2 && (!best || e.buyBnb > best.buyBnb)`（严格；**quirk Q-BP-25**：LHS `e.buyBnb` 是 raw、RHS `best.buyBnb` 已是 `+toFixed(4)` 的舍入值——实测 raw 1.00004→存储 1；随后 raw 1.00002 > 1 成立而替换，最终输出 `block` 属后者、`buyBnb` 均舍入为 1）；输出 `{block,n,buyBnb:+toFixed(4)}`。
- 对象：`firstSellDt=firstSell.dt`；`secSinceFirstSell = tEnd!==null && firstSell.dt!=null ? tEnd-firstSell.dt : null`；`preBuyBnb/preBuySharePct = totalSubBuy>0 ? +((preBuyBnb/totalSubBuy)*100).toFixed(1) : null`（totalSubBuy=preBuyBnb+postBuyBnb）；post 各 +toFixed(4)。
- 测试 F2（L1936–1988）：**首笔尘卖 0.005 不算首卖（不打断轴），首笔像样卖 @t+10（0.25）**；preBuy 0.9×3、preDustSellN 1、preBuyShare 80.4%、postBuy 0.22×2（尘买 0.039 不计）、postSell 0.4×2、postBundled 块 9900 3 笔 0.259（含尘买，无尘门）；零像样卖 → null 且 state 不渲染。

#### 3.2.9 卖压族（token 域；`tokMissing` fail-closed；L718–766）
`tokMissing = ticks.some(t => t.tok === null || t.tok === undefined)`；若 true → `bigHolderSellBnb60=null, exitSellerCount60=null, bigHolderSellerMinBuyRatio60=null`。
否则：
- `netTok` Map：对每条 `wallet truthy && !router`：`BUY +t.tok||0 / 其他 -`；`posSorted` = 正净 `[wallet,net]` 按 net 降序（稳定）；若 `posSorted.length>0`：
  - `topSet` = 前 `BP_TOP_HOLDER_N=5` 钱包；
  - `bigHolderSellBnb60`：60s 窗内 `side==='SELL'` 且 wallet 在 topSet（含 router? wallet in topSet ensures not router）累加 bnb||0，`+toFixed(4)`；
  - `bigHolderSellerMinBuyRatio60`（T230/FP45）：60s 窗内 topSet 的 wb(买)/ws(卖) 聚合；对每个 `ws` 中卖出 `sv > BP_TURNOVER_SELL_DUST_BNB(0.005)` 的钱包算 `r = sv>0 ? (wb||0)/sv : 0`，取最小值；`minRatio===null ? null : +toFixed(4)`（0=存在窗内纯卖方；无合格卖出者 null）。
  - 若 `posSorted.length===0` → bigHolderSell/minBuyRatio 保持 null。
- `exitSellerCount60`（恒算，不依赖 posSorted 非空）：60s 窗内 SELL、wallet truthy 且非 router，`netTok.get(wallet)||0 <= 0` 的去重钱包数（**净持仓看全窗**）。
- 测试 C/T230 实测：tok 缺失全 null；无正净持有人 `bigHolderSellBnb60=null` 但 `exitSellerCount60=1`、minRatio null；形状 1/2/3/4 minRatio=3/0/null/0（L1126–1160）。

#### 3.2.10 市值位置族（L768–779）
`supply = snapshot.tokenMeta && Number(snapshot.tokenMeta.totalSupply)>0 ? Number(...) : null`；若 `arc && supply!==null && arc.last>0 && arc.ath>0`：`mcapBnb=+(arc.last*supply).toFixed(2)`、`mcapPeakBnb=+(arc.ath*supply).toFixed(2)`、`mcapFromPeakPct=+((1-arc.last/arc.ath)*100).toFixed(2)`；否则三键 null（supply 缺失 fail-closed）。rowsA 实测 `1.6 / 2 / 20`。

#### 3.2.11 holder 流向族（L781–801）
若 `tokMissing` → `holdersNow=null, holdersDelta60=null`。否则 `holdersAt(untilDt)`：遍历 ticks，若 `untilDt!==null && (t.dt==null || t.dt>untilDt)` 跳过；跳过 `!wallet` 或 router；净持仓 Map `BUY +tok||0 / SELL -tok||0`；计 **>0** 数量。`holdersNow=holdersAt(null)`；若 `tEnd!==null` → `holdersDelta60 = holdersNow - holdersAt(tEnd-60)`（else null）。rowsA 实测 `7 / -1`；supply 缺失不影响该族。

#### 3.2.12 发行价位置族（BP5/BP39/BP43/BP44/BP58/BP63/T145；L803–923）
外门 `if (rel.length >= 1)`（无可靠价 → 整族保持 null，连 `launchCovered` 也 null）：
- `firstDt = dts.length ? Math.min(...dts) : null`（**全部 ticks 的 dt**，含 outlier/零价；非 rel）；`launchCovered = tEnd!==null && firstDt!==null && firstDt <= BP_LAUNCH_COVER_TOL(90)`。
- `quoteToken = ticks.some(t=>t.quote) ? 'quote' : null`（仅传参，`resolveLaunchPriceBnb` 自 2026-11-09 起不分流）。
- `perTokenP0 = (snapshot.tokenMeta && snapshot.tokenMeta.launchPriceBnb > 0) ? snapshot.tokenMeta.launchPriceBnb : null`；
- `constLaunch = perTokenP0 !== null ? perTokenP0 : resolveLaunchPriceBnb(snapshot.tokenMeta ? snapshot.tokenMeta.platform : null, quoteToken)`（fourmeme=`4.496173469e-9`，flap=`6.14/(107036752+1e9)`，其余 null；权威 `launch-price.md`）。
- `famousEntryLaunchBnb`（BP63 未地板研究锚）：`if (launchCovered && rel[0].priceBnb>0) = rel[0].priceBnb`（原值精度）；`else if (constLaunch!==null) = constLaunch`；否则 null。
- `launchAnchor`：
  - 若 `constLaunch !== null`：`minRel = min price>0 over rel`（初 0）；`launchAnchor = floorLaunchPriceBnb(constLaunch, minRel)`（=min(const, minRel)，常量平台恒有效不看 launchCovered）。另 `firstBuyRel = 首个 side==='BUY' && !outlier && priceBnb>0 的 price`（初 0；**不限 dt**）；`floorAnchor = floorLaunchPriceBnb(constLaunch, firstBuyRel)`；若 `floorAnchor>0 && minRel>0` → `launchMinVsFloorPct = +((100*(minRel/floorAnchor -1)).toFixed(2))`。
  - else if `launchCovered && rel[0].priceBnb>0`：`launchAnchor = +rel[0].priceBnb.toFixed(10)`（旧口径）。
- 若 `launchAnchor !== null && arc && arc.last > 0`：
  - `launchPriceBnb = launchAnchor`；
  - `currentVsLaunchPct = +(((arc.last/launchPriceBnb)-1)*100).toFixed(1)`；
  - `if (arc.ath>0) athVsLaunchPct = +(((arc.ath/launchPriceBnb)-1)*100).toFixed(1)`；
  - 涨起后最低：`exitThreshold = launchPriceBnb*1.1`；`exitIdx` = rel 中首个 `priceBnb > exitThreshold`（严格大于）；若 `exitIdx>=0 && exitIdx < rel.length-1`：`minRel = min over rel[exitIdx..end]`（含突破笔）；`if (minRel>0) minVsLaunchPct = +(((minRel/launchPriceBnb)-1)*100).toFixed(1)`；否则 null（从未突破/突破点在末位/刚离开无回落）。
  - `if (minVsLaunchPct !== null) curVsMinGapPct = +(currentVsLaunchPct - minVsLaunchPct).toFixed(1)`。
- 测试实测：rowsA（meta 无 platform，launchCovered）`launchPriceBnb=1e-9, currentVsLaunch=60, athVsLaunch=100, minVsLaunch=20, curVsMinGap=40, launchMinVsFloorPct=null`；探针（rows [1e-9→1.2e-9]）fourmeme/flap/null 三平台：`launchPriceBnb=1e-9,currentVs=20,athVs=20,minVs=null,launchCovered=true,launchMinVsFloorPct=0/0/null`；perTokenP0=2e-9 用例（复现输入：meta `{platform:'fourmeme',launchPriceBnb:2e-9}`，rows 价格 `[2e-9(BUY),3e-9(BUY),3.6e-9(BUY)]`，首 BUY 2e-9）→ `launchPrice=2e-9,currentVs=80,athVs=80,minVs=50,curVsMinGap=30`；首买 1e-9、后 0.85e-9 且 fourmeme：`launchPrice=8.5e-10,currentVs=0,launchMinVsFloorPct=-15,minVs=0`；突破点在末位 → `minVs=null,curVsMinGap=null`。A9b 高开票 famous 锚=首可靠价（非常量，entryVs 0 vs 常量伪算 +30.1）；fallback 场景首行 dt=300>90 → famous 锚=平台常量、entryVs +10.0（L600–632）。

#### 3.2.13 锚前尾段与活跃度对象（L925–1020）
- `cd = snapshot.derived || {}`。
- `nearTail7BuyN`：`tEnd!==null` 时统计 `bpInWin(t,tEnd,7)` 的 BUY 笔数；`tEnd===null` → null。
- `nearTail5*`：`tEnd!==null` 时统计 5s 窗内行数 `nearTail5TickN`、BUY 笔数 `nearTail5BuyN`、BUY bnb 和 `nearTail5BuyBnb=+toFixed(4)`；`nearTail5BuySharePct = winBuyBnb>0 ? +((bb5/winBuyBnb)*100).toFixed(1) : 0`（`winBuyBnb`=全窗 BUY bnb 和，资金不滤 outlier；有证据零值 0）。`tEnd===null` → 全 null。
- `nearTail10BuyN/BuyBnb/SellBnb`：`tEnd!==null` 时 10s 窗内 BUY 笔数、BUY bnb（+toFixed(4)）、SELL bnb（+toFixed(4)）；tEnd null → null。
- `activity` 对象（28 键）：前 20 键从 `cd` 同名 `?? null` 透传（`spanSec,tickCount,idlePct,buyMedianBnb,throughputBnbPerMin,maxDrawdownPct,nearSegTickN,nearSegTicksPerMin,nearSegBuyMedianBnb,nearSegBnbPerMin,nearSegMaxGapSec,nearSegBuyN,nearSegSellN,nearTail10TickN,nearTail10BnbPerMin,nearPre20BnbPerMin,nearTail10SellWallets,actWeightedThroughputBnbPerMin,nearPre10GapSec,nearPre10Wallets`）+ 8 个 BP 侧自算键（上述 `nearTail5TickN/BuyN/BuyBnb/BuySharePct`、`nearTail7BuyN`、`nearTail10BuyN/BuyBnb/SellBnb`）。注意 `cd` 中的 `nearSegBuyBnb/nearSegSellBnb` 未透传进 `activity`；`cd.nearTail5*` 被 BP 自算值覆盖（bpInWin 以 max dt 为锚 vs cheat 用末行 dt）。
- rowsA 实测 activity 关键值：`nearTail5TickN=1,nearTail5BuyN=1,nearTail5BuyBnb=0.1,nearTail5BuySharePct=2.2,nearTail7BuyN=1,nearTail10BuyN=1,nearTail10BuyBnb=0.1,nearTail10SellBnb=0,spanSec=210,tickCount=18,idlePct=0,nearTail10TickN=1,nearTail10BnbPerMin=0.6,nearPre20BnbPerMin=0.15,nearTail10SellWallets=0,actWeightedThroughputBnbPerMin=0.8,nearPre10GapSec=15,nearPre10Wallets=7`。

#### 3.2.14 筹码结构 `chip`（L1022–1050）
`hp = Array.isArray(cd.holdingsProfile) ? cd.holdingsProfile : []`；`buyersTotal = Σ(snapshot.wallets 中 (buyN||0)>0 ? 1 : 0)`；对象 13 键：
`famousDominancePct/famousFollowerTop3Pct/famousGroupBuyPct/posHolderCount/top1Top2HoldCircPct/top3HoldCircPct/holderHHI/holderHHIEntities/circSupplyPct/sameBlockHoldPct/equalBandHoldPct` 来自 `cd ?? null`；`top1HoldCircPct = hp.length>0 ? hp[0].circPct ?? null : null`；`buyersTotal` 见上。rowsA 实测：`posHolderCount=7, top1HoldCircPct=55.08474576271186, top1Top2=67.41140215716487, top3=79.37211093990754, holderHHI=0.34982741315903804, holderHHIEntities=0.3619356465203074, circSupplyPct=259.6, sameBlockHoldPct=null, equalBandHoldPct=20.7492795389049, buyersTotal=8`；famous 三键（默认名单无命中）null。

#### 3.2.15 分仓出货残局 `oversell*`（T197/FP29/T235；L1052–1085）
`ws = snapshot.wallets || []`；**空 → `{oversellBnb:null, oversellerN:null, anchorWalletN:null, oversellSecToAnchor:null}`**。否则：超卖钱包 = `e.sellBnb >= 0.3 && e.sellBnb > e.buyBnb*1.5`（严格）；`oversellBnb = Σ sellBnb`（+toFixed(4)），`oversellerN=n`，`anchorWalletN=ws.length`。`oversellSecToAnchor`：当 `n>0 && _ticks.length`：`tEnd = _ticks[_ticks.length-1].dt`（末行 dt，非 max）；`lastSell = max dt` among SELL rows with `t.dt != null && oversellers.includes(t.wallet)`（**精确字符串匹配**）；若 `tEnd!==null && lastSell!==-Infinity` → `Math.max(0, Math.round(tEnd - lastSell))`；否则 null。测试 V 段（L2333–2404）：MOLLY 超卖 1.321/1户/8钱包/距锚0；CI 反证 1.26 倍不算；1.47 不命中、1.53 命中；0.29 尘门外；router 行不入 wallets → 全 null；两户合计 0.65；3beb 距锚 58。

#### 3.2.16 arbBot 持筹 `arbBot*`（T198/FP30；L1087–1108）
`if (!arbBotWallets)`（undefined/null）→ `{null,null}`（空 Set truthy 进入计算）→ 空 wallets → null/null；`posTotal = Σ max((buyTok−sellTok),0)` over ws；`grpNet/grpN` 对 `arbBotWallets.has(e.w)`（**按 e.w 原样大小写**）：`net=(buyTok||0)-(sellTok||0)`；`posTotal<=0` → null/null；输出 `arbBotHoldCircPct=+((grpNet/posTotal)*100).toFixed(2)`（可负），`arbBotHolderN=grpN`。测试 W（L2406–2440）：单址 W_B 55.08/1；两址 13.69/2；未注入 null；空集 0/0；清仓净 0 → 0/0；组净负 -200/0；router 址注入无效 0。

#### 3.2.17 开盘段结构 `openSeg`（BP18；L1110–1147）
`firstDtAll = dts.length ? Math.min(...dts) : null`（`dts` 含 NaN 时 `Math.min(...dts)=NaN`，`NaN===null`/`NaN>90` 均 false 故**仍进入分支**——P-NaN-2 实测见 §3.1）；`firstDtAll===null || firstDtAll > 90` → 七键全 null。否则遍历 ticks（`dt==null` 跳过）：`totalBuyBnb += BUY bnb`；`dt < 30`（严格）：BUY → `openBuyBnb/openBuyN`，且 `bnb>=0.3` → `bigBuyN++, bigBuyBnb+=bnb`；`dt>=30`：`lateN++`，BUY → `lateBuyBnb += bnb`。`hasLate = spanSec!==null && spanSec>30`（spanSec 用全部 dts）；返回 `{buyBnb:+toFixed(4), buyN, buySharePct: totalBuyBnb>0 ? +((openBuyBnb/totalBuyBnb)*100).toFixed(1) : null, bigBuyN, bigBuyBnb:+toFixed(4), lateBuyBnb: hasLate ? +toFixed(4) : null, lateTicksPerMin: hasLate ? +((lateN/(spanSec-30))*60).toFixed(2) : null}`。rowsA 实测 `{1.5,2,33.6,2,1.5,2.97,5.33}`；截窗首行>90 全 null（A/C 段）；`dt=NaN` 行（P-NaN-2）`dt<30` false 归 late、但 `spanSec=NaN` 使 `hasLate=false` → 输出 `{0,0,0,0,0,null,null}`（`buySharePct=0`）。

#### 3.2.18 首笔买入族（BP69；L1149–1173）
遍历 ticks：仅 BUY；`totalBuyBnb2 += bnb||0`；首笔 BUY（链上真序）记 `{bnb:+toFixed(4), wallet:t.wallet||null, dtSec:t.dt ?? null}`；无 BUY → 四键全 null；`sharePct = totalBuyBnb2>0 ? +((fb.bnb/totalBuyBnb2)*100).toFixed(1) : null`（**分子为已四舍五入 4 位的 fb.bnb**，分母为原始全窗 BUY 和——quirk）。返回扁平键 `firstBuyBnb/firstBuySharePct/firstBuyDtSec/firstBuyWallet`。rowsA 实测 `0.5 / 11.2 / 5 / CREATOR`；先卖后买首买=首笔 BUY（2.5/99.6/9/W_C）；无 BUY 全 null。

#### 3.2.19 famous 痕迹 `famousTraces`（BP53/BP63/BP70/T166/T167/T167b/T167d/T171/T200/JG6；L1175–1416）
`rosterFamous = famousRoster !== undefined ? famousRoster : loadFamousRoster()`；`famousTraces=null` 当 `!rosterFamous`（undefined/null）。否则：
- 钱包聚合（遍历 ticks）：仅 `t.wallet` 且 `rosterFt.has(t.wallet.toLowerCase())`；按小写 `w` 聚合 `{w,buyBnb,buyN,firstBuyDt,firstBuyPriceBnb,lastSellDt,sellBnb,sellN,firstSellDt,netBnb}`：
  - BUY：`buyBnb+=bnb; buyN++; netBnb+=bnb`；`dt != null && (firstBuyDt===null || t.dt < firstBuyDt)` → 更新 `firstBuyDt=t.dt`，并 `firstBuyPriceBnb = (!t.outlier && priceBnb!=null && priceBnb>0) ? priceBnb : null`（**只取首买笔自身价；outlier/零价→null，不回退后续买笔**）。
  - SELL：`sellBnb+=bnb; sellN++; netBnb-=bnb`；`firstSellDt` 取最小非 null dt；`lastSellDt` 取最大非 null dt。
- `wallets` 按 **raw `buyBnb`** 降序（稳定，tie 保持 Map 首现序；**排序在舍入前、输出字段再舍入 4 位**——实现不得用 rounded 值排序，否则 tie/序可能漂移）；逐钱包映射：
  - `entryVsLaunchPct = firstBuyPriceBnb!==null && famousEntryLaunchBnb!==null ? +(((firstBuyPriceBnb/famousEntryLaunchBnb)-1)*100).toFixed(1) : null`；
  - `holdSec = firstBuyDt!==null && lastSellDt!==null && lastSellDt>firstBuyDt ? lastSellDt-firstBuyDt : null`；
  - `netR = +e.netBnb.toFixed(4)`；返回 `{...e, buyBnb:+toFixed(4), sellBnb:+toFixed(4), netBnb:netR, entryVsLaunchPct, holdSec, fastFlip: holdSec!==null && holdSec<=60 && netR<=0.005}`。
- 汇总：`groupBuyBnb = +Σ w.buyBnb.toFixed(4)`（用已舍入的每钱包值再求和）；`groupSellBnb` 同；`groupBuyPct = cd.totalBuyBnb>0 ? +((groupBuyBnb/cd.totalBuyBnb)*100).toFixed(1) : null`；`groupSellPct` 同（分母 cd.totalSellBnb）；`netSumBnb = +Σ w.netBnb.toFixed(4)`；`presenceNetBnb = +Σ(netBnb>0 的 w.netBnb).toFixed(4)`；`inCustodyCount = Σ(w.netBnb>0)`。
- `groupFirstBuyDt = min(非 null wallet.firstBuyDt)`（无 → null）；`groupFirstBuyRank`：`wallets.length>0` 时遍历 ticks 中 BUY 行（**所有 BUY 行包括 wallet null/router**）`rank++`，首个 `t.wallet && rosterFt.has(lower)` 命中记 rank（可为 null）。
- `famousFollowBnb`（T200/FP31，同 slot+2）：`famFirstBlock = min block` among BUY rows with `block != null && wallet in roster(lower)`；null → `famousFollowBnb=null`；否则遍历 ticks BUY 且 block 非 null：`dBlk=t.block-famFirstBlock`；`dBlk<0 || dBlk>2` 跳过；`if (t.wallet && rosterFt.has(lower))` 跳过；`fb += t.bnb||0`（**wallet null 的行也被计入跟单**——quirk）；`+toFixed(4)`。
- `famousCohortMaxWallets`（JG6/FP33）：`buyWalletsByBlock` block→Set(lowercase wallet)（BUY 且 block 非空且 wallet truthy）；对每个 famous BUY 行（block 非空、wallet in roster）统计该块中非 famous 钱包数；取最大；`mx` 初 0（roster 有命中但无 famous 买 → 0）；roster 缺失时整对象已 null。
- 末笔可靠卖 `lastRelSell`（T167/FP10）：SELL 且 wallet in roster、`!outlier && priceBnb>0 && dt!=null`；`dt > best.dt` 严格（等 dt 取先遇）。
- `groupEntryAvgBnb`（T167b）：famous BUY 可靠价行（`!outlier && priceBnb>0`）`entryCostSum += (bnb||0)*priceBnb; entryAmtSum += bnb||0`；`entryAmtSum>0 ? entryCostSum/entryAmtSum : null`。
- `postEntryMinBnb`：若 `groupFirstBuyDt!==null`，可靠价行中 `dt != null && dt >= groupFirstBuyDt` 的最小 `priceBnb`；否则 null。
- `postSellTroughPct`（T167d）：`lastRelSell && !snapshot.capped` 时遍历 ticks：`tk=Number(t.tok)||0`；BUY `fl+=tk, ci+=tk`；SELL `fl-=tk`；当 `t.dt!=null && t.dt >= lastRelSell.dt && ci>0` 记录最小 `fl`（严格 `< trough`）及当时 `troughCirc=ci`；结果 `trough!==null && troughCirc>0 ? +((trough/troughCirc)*100).toFixed(1) : null`。`capped=true` 或 `lastRelSell=null` → null。
- 顶层：`lastSellDt=lastRelSell?lastRelSell.dt:null`；`lastSellPriceBnb=...`；`lastSellVsLaunchPct = lastRelSell && launchPriceBnb!==null && launchPriceBnb>0 ? +(((lastRelSell.priceBnb/launchPriceBnb)-1)*100).toFixed(1) : null`（用 T134 地板锚）；`lastSellToAnchorSec = lastRelSell && tEndFt!=null ? tEndFt-lastRelSell.dt : null`（`tEndFt=ticks.length?ticks[last].dt:null`——末行 dt，不是 max dt）。
- 三要件计数：`lowEntryN = wallets.filter(e => e.entryVsLaunchPct!==null && <=15 && e.buyBnb>=0.05).length`；`fastFlipN = wallets.filter(e=>e.fastFlip).length`；`holdingN = wallets.filter(e=>e.netBnb>0.005).length`；`fastFlipArmReady = wallets.length>0 && lowEntryN>=1 && holdingN===0 && fastFlipN===wallets.length`。
- 测试 A9/A9b 实测：roster 2 钱包 `groupBuyBnb=0.65, groupBuyPct=65.0, groupSellPct=100.0, netSumBnb=0, inCustodyCount=1, presenceNetBnb=0.01, groupFirstBuyDt=0, groupFirstBuyRank=1, postSellTroughPct=6.5, lastSellDt=11, lastSellVsLaunchPct=5.0, lastSellToAnchorSec=19`；per-wallet FA/FB entryVs 0/10, holdSec 5/3, fastFlip false/true, lowEntryN 2/fastFlipN 1/holdingN 1；BP63 五形状（三要件全真、小四反锚、慢走 195s、outlier 首买 entryVs null、高开票首价锚、fallback 常量）见 L535–632。

#### 3.2.20 `famBurstWave`（T166/FP9；L1418–1495）
- `if (!rosterFamous) return null`。
- 静默出口：遍历 i=1..n-1，`a=ticks[i-1].dt,b=ticks[i].dt`，任一 null 跳过；`if (b-a >= BP_FAM_BURST_STALL_SEC=30) { exitIdx=i; stallSec=b-a; }`——**取最后一个** ≥30 间隙（不 break）。
- 无 exitIdx → null。波尾 `waveEnd=ticks.length`：i=exitIdx+1..：任一 dt null → waveEnd=i break；`b-a >= BP_FAM_BURST_TAIL_GAP_SEC(5)` → waveEnd=i break。`wave=ticks.slice(exitIdx, waveEnd)`（含出口行）。
- `waveBuys=wave.filter(side BUY)`；`waveBuyBnb=Σ bnb||0`；镜像簇：BUY 且 `bnb>=0.001`、block 非 null，key=`${block}|${(bnb||0).toFixed(4)}`；簇 `xs.length>=2 && xs.some(wallet in roster(lower))` → `mirrorClusters++`，全部成员 `String(wallet).toLowerCase()` 入 mirrorWallets。
- `famSysBnb=Σ waveBuys 中 (lower wallet in roster || in mirrorWallets)`；`famousFirstInWave`：遍历全部 ticks BUY，按 lower wallet 首次见（seenFirstBuy），若 in roster 且 `t.dt!=null && t.dt >= waveFromDt` → true（早先首买则 false；初始 false，一旦 true 保持）。
- `tEndWave = ticks[ticks.length-1].dt`；返回 `{stallSec:+toFixed(1), waveFromDt:wave[0].dt, waveToDt:wave[last].dt, waveRows:wave.length, waveBuyN:waveBuys.length, waveBuyBnb:+toFixed(4), famSysSharePct: waveBuyBnb>0 ? +((famSysBnb/waveBuyBnb)*100).toFixed(1) : null, famousFirstInWave, mirrorClusters, anchorNearWave: tEndWave!=null && (tEndWave-wave[last].dt) < 5}`。
- 测试 A12 实测：stall 35/wave 4/0.891/88.9%/mirror 1/firstInWave true/anchorNearWave true；早进 false/share0；无静默 null；roster null null；波尾截断 2 行/anchorNearWave false；0.0009 尘不入簇（99.7）。

#### 3.2.21 `burstWaveQuality`（T174/FP13/T174b；L1497–1599）
- 静默出口定位同 famBurstWave（最后 ≥30 间隙）；无 → null。`exitDt=ticks[exitIdx].dt`；`winEnd=exitDt+BP_BURST_WAVE_WIN_SEC(60)`。
- perWallet：遍历 ticks，skip `dt==null || dt<exitDt || dt>winEnd`（**两端闭区间**），仅 BUY，`amt=bnb||0`，`waveBuyBnb+=amt`，wallet truthy → lower 累加；`waveWallets=perWallet.size`。
- 合并口径（T174b）：并查集节点=perWallet 钱包；同块组：窗口内 BUY 且 block 非空且 wallet truthy → block→Set(lower)，组内首与其他 union；同额组：perWallet 的 `b.toFixed(4)` 相同（≥2 自动成组）→ union；实体聚合 `entityBnb/entityMembers`；`b >= BP_BURST_WHALE_BNB(0.15)` → `whaleWallets++`，`entityMembers[root].length>=2` → `whaleMergedGroups++`。
- `preWaveBuyBnb`：遍历 ticks：`dt==null` skip；`if (t.dt >= exitDt) break`（依赖链序 dt 非降——quirk）；BUY `+= bnb||0`；`+toFixed(4)`。
- 返回 `{exitDt, waveBuyBnb:+toFixed(4), waveWallets, whaleWallets, whaleMergedGroups, preWaveBuyBnb:+toFixed(4)}`。
- 测试 A13 实测：exitDt 60、waveBuy 0.24/3 户、whale 0、preWave 0.8；0.15 恰过/0.1499 不过；preWave=1.0 不拦；同块合并 3×0.05→1 大户组 1；同额跨块 0.08+0.08→1；2×0.05=0.10 仍 0。

#### 3.2.22 `launchSquad`（T180/FP17/T295；L1601–1660）
- `winRows = ticks.filter(t => t.dt!=null && t.dt <= 90)`（含 SELL/outlier/零价）；`firstDt = winRows.length ? winRows[0].dt : null`（**链序首行 dt，非 min**）；要求 `firstDt!==null && firstDt <= 90` 否则 `launchSquad=null`。
- 遍历 winRows：`blk = t.block ?? null`；`if (blk!==null && !blkFirstDt.has(blk)) blkFirstDt.set(blk,t.dt)`（**所有行包括 SELL**）；`if (t.side!=='BUY') continue`；`winBuyBnb += bnb||0`；`if (!t.wallet || blk===null) continue`；`wBuy`、`firstBuyBlk`（钱包首块，仅首个）、`blkBuys`（block→Map(wallet→Σbnb)）。
- `if (winBuyBnb > 0)`：`dust(w) = (wBuy.get(w)||0) >= 0.015`；`fbBlk = winRows[0].block ?? null`；`fbTs = fbBlk!==null ? blkFirstDt.get(fbBlk) : undefined`；`waveBlocks = new Set(fbBlk!==null ? [fbBlk] : [])`；若 `fbTs !== undefined`：遍历 `[blk,ts]`：`blk!==fbBlk && ts - fbTs <= 2` → add（差值负数也会 add——quirk）。
- `waveWallets = Σ firstBuyBlk 中 dust(w) && waveBlocks.has(blk)`；`squadBlockBnb = Σ_blk (若该块 dust 钱包数 n>=5 则 Σ 这些钱包的 bnb)`；`launchSquad = {waveWallets, domPct: +(100*squadBlockBnb/winBuyBnb).toFixed(1)}`；`winBuyBnb===0` → null（整段 null，不是 0）。
- 测试 T 实测（L2211–2256）：waveWallets 9、domPct 41.5；有机盘 wave 12/dom 0；首行 120>90 整段 null；尘 5×0.01 → 0/0；零买 → null。

#### 3.2.23 `launchDefer`（T201/FP32/FP42；L1662–1748）
- `winRows` 同 launchSquad（dt≤90）；`firstDt=winRows[0].dt`；要求 `firstDt!==null && firstDt<=90` 否则 null。
- 遍历 winRows（链序）：
  - `if (t.wallet && t.side!=='BUY') wSell += t.bnb||0`（全量卖，含尘）；
  - `if (t.side!=='BUY' || (t.bnb||0) < 0.001) continue`；
  - `if (t.wallet)`：`wCum += bnb`；首次见：`wFirst.set(w,{blk:t.block??null, bnb:bnb})`、`wFirstDt.set(w,t.dt)`；若 `t.block!=null`：`blkBuy` 累加 bnb、wallets.add(w)、`fam = fam || (rosterFamous && rosterFamous.has(t.wallet))`（**此处未小写**——quirk，与 famousTraces 不同）；
  - `exemptWinBuyBnb += bnb`（所有 ≥0.001 的 BUY，含 wallet null）；
  - `if (firstTradeDt===null && !t.outlier && t.priceBnb>0) firstTradeDt=t.dt`（仅 ≥0.001 的 BUY 行、可靠价）。
- 同块等额合并：对每个 wFirst `{blk,bnb}`：`blk===null || bnb<0.01` 跳过；key=`blk + '|' + (Math.round(bnb*1e4)/1e4)`（**Math.round 而非 toFixed**）；组 ≥2 成员全部入 `grouped`。
- `bigBuyBnb`：未分组钱包 `wCum>=0.19` 累加；每组 ≥2 合并 `Σ wCum`，若 `merged>=0.19` 累加。
- 首波/后波：`exemptEarlyCut = firstDt + 10`；对 `wCum>=0.1` 且 `wFirstDt` 非 null 的钱包，`fd <= cut` → earlyWs，否则 laterWs（注意 `fd` 若为 null 已跳过；JS null 比较 quirk不触发）。
- 返回 `{bigBuyBnb:+toFixed(4), sinceFirstTradeSec: firstTradeDt!==null && tEnd!==null ? +((tEnd-firstTradeDt).toFixed(1)) : null, minVsFloorPct: launchMinVsFloorPct, firstWaveCleared: earlyWs.length<1 ? null : earlyWs.every(w => (wCum-wSell) <= wCum*0.1), laterHolders: laterWs.filter(w => (wCum-wSell) >= wCum*0.5).length, famBlockPct: rosterFamous && exemptWinBuyBnb>0 ? +(100*Σ(blkBuy where fam && wallets.size>=2 of bnb)/exemptWinBuyBnb).toFixed(1) : null}`。
- 测试 T2/Y 实测：bigBuyBnb 1.2207 / sFT 21；同块等额 1.1176；分单累计 0.7；outlier 不设 sFT（10）；首行 120 null；尘 <0.001 不计（0.19）；flap minVsFloorPct 负/无平台 null；Y1–Y7（首波清仓 true/false/null、laterHolders 3、famBlockPct 0/29.9/null）。

#### 3.2.24 快照实测总表（rowsA，18 tick / 8 钱包 / 220s；Node 探针）

`rowsA` 见 `test/_test_buy_point_lib.cjs` L95–114（T0=`2026-11-03T10:00:00Z`；metaA 无 platform、totalSupply=1e9、creatorAddress=CREATOR）。探针实测：`dtBase='created', anchor.tickCount=18, tokenAgeSec=215, spanSec=210, currentVsAthPct=-20, secSinceAth=105, madeHigh120=true, chg5Pct=6.67, chg10Pct=6.67, chg30Pct=14.29, maxChg5Pct=null, maxDn5Pct=-2.5, nearMaxUp5Pct=null, nearMaxDn5Pct=-2.5, recentDip5*=null, launchPriceBnb=1e-9, currentVsLaunchPct=60, athVsLaunchPct=100, minVsLaunchPct=20, curVsMinGapPct=40, launchCovered=true, launchMinVsFloorPct=null, mcapBnb=1.6, mcapPeakBnb=2, mcapFromPeakPct=20, holdersNow=7, holdersDelta60=-1, top1BuyPct60=44.4, top1SellPct60=100, routerBuyPct60=0, halfTpmEarly=6, halfTpmLate=5, rateTrend='flat', burst5In120={n:2,buyBnb:0.7,wallets:2}, bundledBlock={block:1020,n:1,buyBnb:1,wallets:1,dt:20}, totalVolumeBnb=5.17, exactEqualBlockMaxWallets=0, exactEqualBlockClusters=[], dumpBlock=null, dump2Block=null, bigHolderSellBnb60=0, exitSellerCount60=1, bigHolderSellerMinBuyRatio60=null, oversellBnb=0, oversellerN=0, anchorWalletN=8, oversellSecToAnchor=null, arbBotHoldCircPct=null, arbBotHolderN=null, firstBuyBnb=0.5, firstBuySharePct=11.2, firstBuyDtSec=5, firstBuyWallet=CREATOR, launchSquad={waveWallets:1,domPct:0}, launchDefer={bigBuyBnb:2.8,sinceFirstTradeSec:210,minVsFloorPct:null,firstWaveCleared:false,laterHolders:3,famBlockPct:0}, famBurstWave=null, burstWaveQuality=null, swingPoints/legs、win[30/60/120]、openSeg、phaseSplit、activity、chip 值见 §3.2.3/4/13/14/17/8 对应条`。

### 3.3 state-builder（Jev prompt；**停用参考——Lead 裁定不迁移、不验收**）

**Lead 裁定（B3）**：Jev v1/LLM 停用不迁；`buy-point-state-builder.js` 与题面 prompt 文本**不实现、不验收**（原 BP-10/fixture #22 逐字节验收取消；JS 侧对应 `_test_buy_point_lib` D 组/F 组题面断言移出 Rust 必对拍范围）。v2 确定性默认字段：`state=null`、`jev_prompt=null`、`answers_raw={answers:{},model:'factor@BPF3',usage:null}`、`question_version='BPF3'`。以下仅作为 JS 现状字段级参考（若将来复活 v1 需另行立项）：

`buildBuyPointState(snapshot)`（L59–392）返回 `{state:string, promptChars:number, truncated:{ticks:boolean, wallets:boolean, hardCap:boolean}}`。**纯函数禁 Date.now**；仅读 snapshot 字段。若复活，文本须逐字节一致，格式化统一用 `jsnum`（`toFixed/toExponential`）。

常量（L22–25）：`MAX_STATE_CHARS=20000`、`TICK_SHOW_MAX=300`、`TICK_HEAD_KEEP=50`、`WALLET_SHOW_MAX=40`。

格式化 helper（L31–52）：
- `fmtBnb(x)`：null/undefined→`'?'`；`x >= 0.01 ? x.toFixed(3) : x.toFixed(4)`；
- `fmtPrice(p)`：null/undefined→`'?'`；`p.toExponential(2)`；
- `shortWallet(w)`：!w→`'UNKNOWN'`；`s.slice(0,6)+'…'+s.slice(-4)`；
- `fmtDt(dt)`：null/undefined→`'?'`；`'t+'+dt+'s'`；
- `fmtPct(x, suffix='%')`：null/undefined→`'?'`；`x.toFixed(1)+suffix`；
- `yn(v)`：null/undefined→`'?'`；truthy `'是'` 否则 `'否'`。

分区（按 parts 顺序 `\n\n` 连接）：
1. `[TOKEN]`（L66–80）：address/symbol/name/platform；`meta.quoteToken` 非空则追加 quote 说明行；created/creator(shortWallet)/createTx 前 8 位（去 0x）；`snapshot.dtBase==='first_tick'` 追加警告行；固定聚合路由说明行。
2. `[ANCHOR]`（L82–106）：`snapshot.anchor.tickCount` as-of 声明；`snapshot.capped` 截断注记；`snapshot.signalInfo` 若在场渲染 signalId/createdAt/strategyName/firePrice；`snapshot.cheatBurst` 若在场渲染 BP67 burst 判定行（字段回退链：`lastGapSec ?? maxGapSec ?? '?'`、`exitWaveBuyBnb ?? waveBuyBnb ?? '?'`、`exitWaveWallets ?? waveWallets ?? '?'`、`waveWalletNetBnb`、`waveSellBackPct ?? '?'`、`secSinceWaveEnd`）。
3. `[PRECOMPUTED]`（L108–314；标题 `[PRECOMPUTED]（代码端已算事实，直接采信）`）：按以下条件逐行渲染（**行条件即字段契约**，详句模板见源 L112–312）：
   - 时点位置（恒）；发行价位置（恒）；市值位置（恒）；holder 流向（恒）；近窗动量（恒）；回看速度（恒）；
   - 近期暴跌段行：仅 `b.recentDip5Pct != null`；
   - 趋势打断行：`b.secSinceSwingHigh != null || (b.chg5Pct != null && b.chg5Pct <= -15)`（摆点轴/chg 同深轴两分支；含上升腿 swingRisePct/Sec 与打断家族指引）；
   - 近窗流量（恒，win30/60/120）；节奏趋势与最密 5s 波（恒）；
   - 买期/卖期分界行：仅 `b.phaseSplit` 真；卖占首卖后成交在渲染层现算 `postSum=postSellBnb+postBuyBnb`，`sellShare=postSum>0 ? +((postSellBnb/postSum)*100).toFixed(1):null`；`postBundledBlock` 真才加尾句；
   - 同块等额买单行：`eqMax = b.exactEqualBlockMaxWallets` 非 null 且 `>= 2`；簇 `c.amt.toFixed(4)` 前 3；
   - 恶意砸块(单block) 行：`b.dumpBlock` 真；恶意砸块(相邻两block) 行：`b.dump2Block` 真（含距锚/承接比/已见买入/贴锚判读句）；
   - 参与结构（恒）；卖压（恒）；全窗背景（恒）；活跃度数值（恒）；
   - 临近买点段行：`d.nearSegTickN != null`；
   - 锚前尾段(最后5秒)行：`b.activity.nearTail5TickN != null`；
   - 临近尾窗(尾10秒/前20秒)行：`b.activity.nearTail10TickN != null`；
   - 锚前尾段买卖对比(最后10秒)行：`b.activity.nearTail10BuyN != null`；
   - 筹码结构行（恒）；famous 痕迹行（恒；三形状：`ft==null` → `?（名单缺失，famous 轴不可评）`；`ft.wallets.length===0` → `0 个（无 famous 活动证据，famous 轴不适用）`；否则逐钱包行+合计+在场净额+BP63 三要件计数/臂成立态；`groupBuyBnb < 0.5` 追加零星量级注记）；
   - 价格拱行（恒；`d.priceArc` 空 → `无可靠价行`）；首笔买入行：仅 `b.firstBuyBnb != null`；开盘段结构行：仅 `b.openSeg.bigBuyN != null`；
   - 全窗持仓前三行：`d.holdingsProfile` 数组非空；同块对敲行：`d.washPairCount != null`；零买入纯卖方行：`d.noBuySellPct != null`；outlier 注记行：`ticks.filter(outlier).length > 0`。
4. `[PRICE]`（L316–324）：`b.priceBuckets || []` 按每 5 桶一行 `fmtDt(dt)@fmtPrice(price)`；空 → `（可靠价不足，无轨迹）`。
5. `[TICKS]`（L326–342）：`ticks.length > 300` → `shown = 前 50 + 末 250`，`truncated.ticks=true` 并加说明行；否则全量。行格式：`fmtDt dt side fmtBnb(bnb) @fmtPrice(priceBnb) w=…`；`w=`：`t.senderMissing && isRouterWallet(t.wallet) ? 'w=UNRESOLVED*' : 'w='+shortWallet(t.wallet)`；`blk=` 当 `t.block !== null`；`tx=` 当 txHash 真（去 0x 前 8 位）；flags：`[OUTLIER]`（t.outlier）、`[CREATOR]`（wallet 与 meta.creatorAddress 小写相等）。
6. `[WALLETS]`（L344–374）：`snapshot.wallets` 取前 40（超则 `truncated.wallets=true`）；渲染前先按 `bpInWin(t,tEnd,120)` 统计各非 router 钱包近 120s 买卖额/笔（`recent` Map）；每行含买/卖、最大单笔、首买/首卖/末动、`｜近120s 买 … 卖 …`、`[CREATOR]`（`e.isCreator`）。
7. `[判定指引]`（L376–384）：静态多行指引（含旧门链描述：盘型/点位性质/活跃度/筹码/统一位置门 28.5/薄窗 insufficient 指引等）。该文本是 Jev 代 prompt 的一部分，**与现行 mapper 已不完全一致**；Lead 裁定 Jev 停用不迁，**不实现**（见 §8 Q4/Q5 已裁定）。
8. 硬帽（L386–391）：`state.length > 20000` → `truncated.hardCap=true`；`state = 前缀(约 48 字符警告行) + state.slice(0,20000)`；`promptChars = state.length`。

测试锚（D 组，JS 参考、非 Rust 验收）：7 分区在场；signalInfo；tc；maxBuyBnb 单笔口径；BP55/BP67 已迁行绝迹；chg/卖压/活跃度/尾段/临近尾窗/市值/holder/发行价/回看速度/摆动行已删；判定指引旧句锁；筹码/famous 行；320 ticks → 首50+末250 截断；60 钱包 → top40；name 25000 字 → hardCap 且 `state` 以警告符开头（源码字面 `U+26A0`）；rowsA state 探针实测 `promptChars=8451, truncated={ticks:false,wallets:false,hardCap:false}`。

### 3.4 mapper 与门链

#### 3.4.1 常量与桶域（L82–190）

| 常量/域 | 值（精确 JS） |
|---|---|
| `DIMENSION_IDS` | `['price_trend','holder_concentration','price_level','market_pattern','entry_shape']`（L82–88） |
| `PRICE_TREND_LEVELS` | `['fast_up','slow_up','fast_down','slow_down','flat','volatile']`（L91） |
| `ACTIVITY_LEVELS` | `['low','mid','high','ultra','burst']`（L96；仅导出/旧档域；无 DIMENSION_LEVELS 映射） |
| `HOLDER_CONCENTRATION_LEVELS` | `['none','weak','moderate','strong']`（L98） |
| `PRICE_LEVEL_LEVELS` | `['almost_launch','near_launch','low','mid','high','very_high']`（L99） |
| `MARKET_PATTERN_LEVELS` | `['famous_monopoly','one_wave_dump','none']`（L112） |
| `PATTERN_GATE_POOR_BUCKETS` | `['famous_monopoly','one_wave_dump']`（L118） |
| `NORMAL_ENTRY_LAUNCH_PCT` | `28.5`（L127；导出但 mapper 不再消费，T156） |
| `STUFFING_MAX_EQ_WALLETS` | `8`（L133；`>=` 拒） |
| `DUMP_EXEMPT_TOTAL_VOLUME_BNB` | `20`（L143；`>=` 豁免） |
| `ENTRY_SHAPE_LEVELS` | `['crash','malicious_dump','spike','normal_dip','flat']`（L148） |
| `ENTRY_GATE_POOR_BUCKETS` | `['crash','malicious_dump']`（L162；spike 判型落档不拦 BP68） |
| `CHIP_GATE_ENABLED` | `false`（L177；BP54 停用开关——恢复=置 true） |
| `ASSESSMENT_LEVELS` | `['good','neutral','poor','insufficient']`（L181；good 不再产出，域保留供 bpPassLevels/历史行） |
| `DIMENSION_LEVELS` | 5 个在役维度 id → 上述域（L184–190） |

#### 3.4.2 `_choice` 与锚读取
`_choice(answers, id, levels, strict)`（L196–213）：
- `a = answers && answers[id]`；`if (!a || !a.probabilities)` → `strict ? throw '题 '+id+' 答案缺失或无概率分布: '+shape(≤120) : null`；
- 遍历 `Object.entries(a.probabilities)`：`if (best===null || p > best.prob) best={bucket,prob:p}`（**平局取首项；`p > best.prob` 不做数值/有限性校验**——JS 关系比较：`NaN` 永不替换已定 best；字符串数字按 JS 比较/原样保留，如 `fast_up:'0.8', slow_up:0.2` → `prob:'0.8'` 字符串；`fast_up:NaN, slow_up:0.5` → 先选 `fast_up`（best 初 null 免比较）→ `prob:NaN`（fixture 用 `$jsNumber` 编码）；见 §3.4.5））；
- `if (!levels.includes(best.bucket)) throw "题 ${id} 未知桶名 '${best.bucket}'（题集/映射漂移——桶域须同步）"`。
- 边界：`probabilities:{}` 空对象 → `best=null` → `levels.includes(best.bucket)` 抛 `TypeError: Cannot read properties of null (reading 'bucket')`（非自定义消息，实测）——quirk Q-BP-08；`strict` 实际调用点恒 false（`buildBuyPointObservation` L275），质量题 strict 层已随 BP48 删除。
`_num(anchors,key)`（L219–222）：`typeof v==='number' && Number.isFinite(v) ? v : null`（**标量 finite 守卫**；负数保留；NaN/±Infinity/字符串→null）。
`_winNum(anchors,W,key)`（L228–232）：`anchors.win[W][key]` 同 finite 校验；`_actNum`/`_chipNum`/`_openNum` 分别从 `anchors.activity`/`anchors.chip`/`anchors.openSeg` 取值同校验。
**与嵌套 anchors 的守卫差异（B5 关键）**：`burst5In120`、`bundledBlock`、`dumpBlock`、`dump2Block`、`phaseSplit` 的嵌套字段读取是**仅 `typeof x === 'number'`**（不做 `Number.isFinite`）→ **NaN/±Infinity 原样透传**，字符串/其他→null；`launchCovered` 在 `null/undefined→null` 之外按 **JS truthy** 转 1/0（非布尔真值也变 1：实测 `0→0, 1→1, ''→0, 'yes'→1, true→1, false→0, NaN→0, -1→1, null→null, undefined→null`）。

#### 3.4.3 门链（现行代码，L272–365）
`buildBuyPointObservation(answers, anchors=null)` 执行序：
1. 维度读完（全 5 键，缺答 null）。
2. `eqWallets`：`anchors.exactEqualBlockMaxWallets` finite number 才非 null；否则 null。
3. **⓪ 塞单门（BP77）**：`stuffingHit = eqWallets !== null && eqWallets >= 8`（L348）。命中→`{bucket:'poor', prob:null, rule:'stuffing_gate'}`（L350–351）。
4. **① 盘型门（BP18/BP30/BP59/BP60/BP67）**：仅 `dimensions.market_pattern` 在场且 `bucket ∈ PATTERN_GATE_POOR_BUCKETS`（`famous_monopoly`, `one_wave_dump`）→ 该维度对象入 `patternArms`（L286–296）。命中→`poor/prob=该对象prob/rule:'pattern_gate'`。`none` 不再有位置臂（L292–295 注释与 T156）。
5. **② 点位性质门（BP58/BP68/BP77/BP78/BP82）**：`entryArms = dimensions.entry_shape && ENTRY_GATE_POOR_BUCKETS.includes(bucket) ? [obj] : []`（L302–304；crash / malicious_dump）。`spike`/`normal_dip`/`flat` 放行；答案缺席 null → 门失效容缺放行。
   - **malicious_dump 总交易额豁免（BP78 + BP82 收紧）**（L312–333）：若 `entryArms.length && bucket==='malicious_dump'`：
     - `tv = _num(anchors,'totalVolumeBnb')`；
     - `d1=anchors.dumpBlock`, `d2=anchors.dump2Block`；`_fin(v)=finite number ? v : null`；`r1=d1 ? _fin(d1.followBuyRatio) : null`；`r2=d2 ? _fin(d2.followBuyRatio) : null`；`hasDumpRow=!!d1 || !!d2`；`obsBlocked = hasDumpRow && r1===null && r2===null`；
     - `if (tv !== null && tv >= 20 && !obsBlocked) { entryArms=[]; entryExempt={code:'dump_total_volume', totalVolumeBnb:tv}; }`。
     - 语义：贴锚形状（砸块行在场且两条 ratio 均 null，观察窗未启）不吃总成交额豁免；砸块行缺席（旧档重放/越题）保持旧语义（可豁免）；任一 ratio 非 null → 豁免照常。
     - 注意读取的是**嵌套 dumpBlock/dump2Block**（非扁平 dumpBlockFollowBuyRatio 键）。
   - 命中→`poor/prob=entryArms[0].prob/rule:'entry_gate'`（L354–355）；豁免命中后 `entryArms=[]` 进入后续门，最终若全过 `assessment` 带 `exempt:{code,totalVolumeBnb}`（L365）。
6. **③ 活跃度门（已删，T144/BP68）**：`gateArms = [].filter(Boolean) = []`（L338–339）——**无活跃度拦截**；`activity_level` 不在 DIMENSION_IDS、即使 answers 含 `activity_level` 也不消费（旧档答案忽略不 throw；activity_gate 规则分支 L356–357 仅当 gateArms 非空才可达，现状死代码；保留规则串以兼容假想恢复）。
7. **④ 筹码门（BP14/BP49/BP54）**：`chipArms = [dimensions.holder_concentration && bucket==='strong' ? obj : null].filter(Boolean)`（L342–344）；仅在 `CHIP_GATE_ENABLED === true` 且 chipArms 非空时 `poor/prob=chipArms[0].prob/rule:'chip_gate'`（L358–360）；当前 false → 不拦（chipArms 照算，无留痕输出）。
8. **⑤ 统一位置门（BP58/BP69/T156 已删）**：`NORMAL_ENTRY_LAUNCH_PCT=28.5` 仅导出；`vsLaunch` 计算后未消费（L277–278）；无位置拒分支。
9. **fallthrough**：`bucket='neutral', prob=null, rule='gates_passed'`（L361–364）。**无 good/insufficient 产出**；`prob` 仅在各门命中时取该臂 prob（当前至多一个臂）。

规则域（当前可达）：`stuffing_gate`、`pattern_gate`、`entry_gate`、`gates_passed`（+停用开关可恢复 `chip_gate`；死代码保留 `activity_gate`）；另 service `stuffingOnly` 未中产出 `policy_stuffing_only`（不由 mapper 产出）。

#### 3.4.4 锚透传（L366–547）
- `flat`：W∈30/60/120，k∈`['buyBnb','sellBnb','buyN','sellN','netBnb','buySharePct','ticksPerMin','buyers','sellers','newBuyers']` → `win${W}${Cap(k)}`（**不含 `maxBuyBnb`**）。
- 其余逐键 `_num`/嵌套读取（见 146 键清单）。`launchCovered`：`null/undefined → null`，否则按 JS truthy 转 1/0（非 bool 真值亦 1）。
- **嵌套 non-finite 实测（P-nested，fixture #20 必含）**：输入 `burst5In120:{n:NaN,buyBnb:Infinity,wallets:NaN}` → `burst5N:NaN, burst5BuyBnb:Infinity, burst5Wallets:NaN`；`bundledBlock:{n:NaN,buyBnb:Infinity,wallets:NaN,dt:Infinity}` → `bundledBlockN:NaN, bundledBlockBnb:Infinity, bundledBlockWallets:NaN, bundledBlockDt:Infinity`；`dumpBlock:{sellBnb:5,dropPct:NaN,sellers:NaN,topSellerPct:Infinity,followBuyRatio:Infinity,followBuyBnb:-Infinity,secToAnchor:5}` → `dumpBlockBnb:5, dumpBlockDropPct:NaN, dumpBlockSellers:NaN, dumpBlockTopSellerPct:Infinity, dumpBlockFollowBuyRatio:Infinity, dumpBlockFollowBuyBnb:-Infinity, dumpBlockSecToAnchor:5`；`phaseSplit:{secSinceFirstSell:Infinity,preBuyBnb:NaN,preBuyN:NaN,preBuySharePct:NaN,postBundledBlock:{n:NaN,buyBnb:Infinity}}` → `phaseSplitSecSinceFirstSell:Infinity, phaseSplitPreBuyBnb:NaN, phaseSplitPreBuyN:NaN, phaseSplitPreBuySharePct:NaN, phaseSplitPostBundledBnb:Infinity, phaseSplitPostBundledN:NaN`；同时标量 `totalVolumeBnb:NaN, exactEqualBlockMaxWallets:Infinity, currentVsLaunchPct:NaN, win30BuyBnb:NaN, win30BuyN:Infinity` → **全部 null**（`_num/_winNum` finite 守卫）。JSON fixture 以 `$jsNumber` 编码 NaN/±Infinity（comparator 逐位接受非有限值）。

#### 3.4.5 Node 探针实测（mapper）
在 rowsA（`d`）上：
- 全门答案（`price_trend fast_up .8/0.2`、`holder_concentration none .7/0.3`、`price_level near_launch .7/0.3`、`market_pattern none .8/0.2`、`entry_shape normal_dip .9/0.1`）→ `assessment={bucket:'neutral',prob:null,rule:'gates_passed'}`，dimensions 5 项 argmax 原值，anchors 146 键，其中 `chg5Pct=6.67, win60BuyBnb=0.27, totalVolumeBnb=5.17, launchCovered=1, exactEqualBlockMaxWallets=0, dumpBlockBnb=null`。
- `exactEqualBlockMaxWallets=8` → `poor/stuffing_gate/prob:null`；`=7` → `neutral/gates_passed`。
- `market_pattern famous_monopoly .91` → `poor/prob 0.91/pattern_gate`。
- `entry_shape crash .92` → `poor/prob 0.92/entry_gate`。
- `entry_shape malicious_dump .86` + `totalVolumeBnb=50` → `neutral/gates_passed/exempt={code:'dump_total_volume',totalVolumeBnb:50}`；`=5.17` → `poor/prob 0.86/entry_gate`。
- `market_pattern golden_point` → throw 消息：`题 market_pattern 未知桶名 'golden_point'（题集/映射漂移——桶域须同步）`。

### 3.5 `BuyPointCheckService`

#### 3.5.1 配置、默认值与状态

`DEFAULTS`（L74–83）：`timeoutMs:30000`、`settleDelayMs:4000`、`minTicks:6`、`failCooldownMs:10000`、`pullLimit:3000`、`headLimit:300`、`gateAwaitMs:15000`、`settleFlushMs:600`。
校验 `num(v,dflt,min=0) = Number.isFinite(v) && v >= min ? v : dflt`（L112）：`Infinity`/NaN/字符串/低于 min 回默认；`timeoutMs/gateAwaitMs/minTicks` min=1；`pullLimit/headLimit` min=10；其余 min=0（`settleDelayMs:0` 合法，回测用）。
ctor（L111–174）：
- `this._enabled = config.enabled === true`（缺段/缺键=false；物化语义）；
- `_timeoutMs`, `_settleDelayMs`, `_minTicks`, `_failCooldownMs`, `_pullLimit`, `_headLimit`, `_gateAwaitMs = num(config.gate && config.gate.awaitMs, 15000, 1)`, `_settleFlushMs`；
- `_factorEnabled = !!(config.factorCheck && config.factorCheck.enabled === true)`；
- `_ppEnabled = !!(config.participantProfile && config.participantProfile.enabled === true)`；
- `_auditShadow = config.memSource ? config.memSource.auditShadow !== false : true`；
- `_persist = config.persist !== false`；
- `_factorMode = deps.factorMode === true`；
- `_arbBotWallets = deps.arbBotWallets instanceof Set ? deps.arbBotWallets : null`；若 `(this._factorEnabled || this._enabled) && !this._arbBotWallets` → `this._loadArbBotWallets().catch(()=>{})`（预热）；
- 进程态：`_failUntil` Map、`_inflight` Map、`_promptWritten` Set、`_llm=null`；
- `stats` 28 键（L161–173）：`analyzed, skippedInsufficientTicks, cooldownSkipped, rowsWritten, writeFailed, timeouts, errors, inflightJoined, gateNoted, gateTimeouts, gateAssessed, settleIdleHits, settleIdleTimeouts, shadowAudits, shadowMismatches, shadowErrors, persistSkipped, factorAnswered, factorNoted, factorAssessed, factorBlocked, factorInsufficient, factorErrors, ppAggregated, ppErrors, ppSkippedDisabled, gateLayerPrepared, insufficientHistory`（均初始 0）。
- getters：`enabled`→`_enabled`；`factorEnabled`→`_factorEnabled===true`；`factorMode`→`_factorMode`。
- `drain(maxWaitMs=5000)`：等 `_inflight` 全部 settle 或超时（仅非 factorMode `gateBuyPoint` 用）。
- `_log(level,msg)`：`this._logger && this._logger[level]` → `this._logger[level]('', 'BuyPointCheck', msg)`（member call，测试 H 锁）；否则 `(console[level]||console.log)('', 'BuyPointCheck', msg)`；日志异常吞。
- `_client()`：注入 `deps.dbClient` 优先；否则 `require('../services/dbManager').getClient()`（单层 `../` 路径锁，测试 H；anon RLS 红线）。

#### 3.5.2 `prepareGateLayer(tokenAddress, tokenMeta={}, context={}, opts={})`（L290–341）
逐行契约：
1. `token = String(tokenAddress||'').toLowerCase()`；空 → `{ok:false,status:'error',reason:'invalid_token'}`（**不**增 `gateLayerPrepared`）。
2. `stats.gateLayerPrepared++`；`latencyTrace.markActive(token,'settleStartAt',Date.now())`（追踪用墙钟；回测无 collector 但调用仍发生）。
3. settle：`waitIdle = deps.waitIdle`；`if (waitIdle && settleDelayMs>0) await Promise.race([Promise.resolve(waitIdle(token)), setTimeout(settleDelayMs)])`；`else if (settleDelayMs>0) await sleep(settleDelayMs)`；**无 settleFlushMs 尾随等待**（内存源立即可读）。`markActive settleDoneAt`。
4. `opts.pullTicks` 非函数 → `stats.insufficientHistory++`，`{ok:false,status:'insufficient_history',reason:'pullTicks_absent',anchorTickCount:0}`（**绝不回落 DB**）。
5. `anchorMs = Number.isFinite(opts.anchorMs) && opts.anchorMs>0 ? opts.anchorMs : null`；`mem = await opts.pullTicks(token, anchorMs)`。
6. `!mem || !Array.isArray(mem.rows) || mem.rows.length===0` → `insufficientHistory++`，`ring_miss`。
7. `mem.partial === true` → `insufficientHistory++`，`ring_partial`，`anchorTickCount: mem.anchorTickCount ?? mem.rows.length`（D4）。
8. `pull = {rows:mem.rows, anchorTickCount:mem.anchorTickCount, capped:!!mem.capped, partial:false, fromMem:true, watermark:_watermarkOf(mem.rows), quoteToken:_latestQuoteToken(mem.rows)}`。
9. `if (pull.anchorTickCount < this._minTicks)` → `stats.skippedInsufficientTicks++`，`{ok:false,status:'insufficient_ticks',anchorTickCount}`。
10. `meta = this._normalizeMeta(token, tokenMeta, pull, null)`（**不查 wss_events**；creator 仅取入参 tokenMeta.creatorAddress；createTxHash=null）。
11. `snapshot = buildBuyPointSnapshot(pull.rows, meta, {capped:pull.capped, anchorTickCount:pull.anchorTickCount, arbBotWallets: await this._loadArbBotWallets()})`（**不传 signalInfo/cheatBurst**）。
12. `markActive prepareDoneAt`；返回 `{ok:true, token, snapshot, pull, meta}`。
13. catch：`stats.errors++`，warn 日志，`{ok:false,status:'error',reason:e?.message||String(e)}`。
- “门层零 DB 读”精确边界（Lead 裁定 / 与 `factor-checks.md`/`cheat-analysis.md` 对齐）：`prepareGateLayer` 自身无 DB 调用；唯一潜在 DB 是第 11 步 `await this._loadArbBotWallets()`（即便 service `enabled:false/factorEnabled:false` 未预热也会触发加载路径）。**fixture/单测必须注入 `deps.arbBotWallets` Set（或等待 ctor 预载完成后）断言 `from()` 0 调用**；**生产首次未预载完成时 await 该次 loader/DB 查询照 JS 语义**。Rust 接口约定：构造可注入 `arbBotWallets: Option<Set>`；未注入时生产首次 load 同 JS 语义；不新增信号路径 DB（见 §8 Q6 已裁定）。

#### 3.5.3 `evaluateFactorBp(prebuilt, context={}, opts={})`（L350–405）
1. `try` 解构 `prebuilt.{token,meta,pull,snapshot}`。
2. `if (opts.stuffingOnly === true)`：`bd=snapshot.buyDerived||{}`；`eqW = typeof bd.exactEqualBlockMaxWallets==='number' ? bd.exactEqualBlockMaxWallets : null`；`hit = eqW!==null && eqW >= 8`；`stats.analyzed++`；info 日志 `BP 塞单门-only（包策略） | eqWallets=… → 拒/放行 | token`；返回 assessed 形状（见 §2.4；`assessment` 未中 `neutral/policy_stuffing_only`，命中 `poor/stuffing_gate`；`policy:'stuffingOnly'`；eqW 非 null 带 `stuffingEqWallets`；dimensions/anchors/model/usage=null）。
3. 否则全门：`res = answerBuyPointQuestions(snapshot)`（BPF3 恒空答案）；`stats.factorAnswered++`；`obs = buildBuyPointObservation(res.answers, snapshot.buyDerived)`（异常→`stats.errors++`，error 日志，返回 `{status:'fail',reason:'mapper_error'}`）。
4. `if (opts.writeRow === true && this._persist)`：`_rowArgs=[token, meta, pull, obs, {answers:res.answers, model:res.model, usage:res.usage, state:null}, context, snapshot, null]`；`opts.deferWriteRow===true` → `_writeRow(...).catch(warn 'BP 分析行落库失败（异步，不阻断门层判定）')`（LAT-11）；否则 `await _writeRow`。
5. `stats.analyzed++`；返回 `{status:'assessed', assessment:obs.assessment, dimensions:obs.dimensions, anchors:obs.anchors, model:res.model||null, usage:res.usage||null}`。
6. catch 外层：`stats.errors++`，error 日志带 stack，返回 `{status:'fail',reason:'chain_error'}`。
- 注意：`evaluateFactorBp` **不检查 `_enabled`/`_factorEnabled`**（引擎仅在统一门层（要求 enabled/factorEnabled）调用）；不计算 `participantProfile`；无冷却/无 inflight/无 `_failUntil`。`writeRow` 仅由 gate-layer `plan.writeBpRow` 给旗标。**`persist=false` 语义（B4 修正）**：guard `if (opts.writeRow === true && this._persist)` 短路 → **不调用 `_writeRow`、零写、且 `stats.persistSkipped` 保持 0**（实测 P-persist：`analyzed=1, factorAnswered=1, persistSkipped=0`）；`writeRow=false` 同样不写不增。只有旧 `_chain`/直接调 `_writeRow` 的 JS 参考路径才会在 `_writeRow` 首行 `persistSkipped++`（Rust 不迁旧路径）。
- **`stuffingOnly` 与 mapper 全门的 eqW 守卫是两条不同路径（R1 修正）**：
  - **service `stuffingOnly`**（L354–368）：`eqW = typeof bd.exactEqualBlockMaxWallets === 'number' ? bd.exactEqualBlockMaxWallets : null`；`hit = eqW !== null && eqW >= 8`；**不做 `Number.isFinite`**。真值表（实测）：`+Infinity` → `hit=true` → `{bucket:'poor',prob:null,rule:'stuffing_gate'}` 且带 `stuffingEqWallets:Infinity`（拒）；`-Infinity`/`NaN` → `hit=false` → `{bucket:'neutral',prob:null,rule:'policy_stuffing_only'}` 且带 `stuffingEqWallets:-Infinity/NaN`（放行）；`8` → poor/stuffing_gate；`7` → neutral/policy_stuffing_only + `stuffingEqWallets:7`；`'8'`/`null`/`undefined` → `eqW=null` → neutral/policy_stuffing_only 且**无 `stuffingEqWallets` 键**；任何分支均 `stats.analyzed++`、`factorAnswered` 不变（0）。
  - **mapper 全门路径**：`buildBuyPointObservation` 的 `eqWallets` 用 `Number.isFinite`（L277–278）→ `Infinity/-Infinity/NaN/'8'/null` 均 null → 不命中（neutral/gates_passed 或后续门）。
  - fixture 用 `$jsNumber` 编码 NaN/±Infinity。

#### 3.5.4 `evaluateFactorPreBuy`（FP 门接缝，L205–272；权威判据归 `factor-checks.md` §7.1）
- `if (!this._factorEnabled) return {status:'disabled',reason:'factor_check_disabled'}`；token 空→`{status:'error',reason:'invalid_token'}`；`stats.factorNoted++`。
- `prebuilt = opts.prebuilt && opts.prebuilt.ok===true ? opts.prebuilt : null`；**统一门层（Rust 唯一合法调用方）恒传 `prebuilt`（`prepareGateLayer` 成功产物）** → `snapshot=prebuilt.snapshot`（跳过 settle/拉数/minTicks/createMeta/建快照）。
- 非 prebuilt 分支（JS 旧入口/直接调用；**旧 `_bpGateEvaluate` 已不迁，Rust 统一门层无此调用方 → 仅 JS 参考，不列为必迁/必测**）：settle（waitIdle race + `!pullTicks` 时 `settleFlushMs`，或固定 sleep）→ `_pullTicks(token, anchorMs)` → `< minTicks` → `stats.factorInsufficient++`，`{status:'insufficient_ticks',anchorTickCount}` → `_loadCreateMeta`（可能读 wss_events）→ `_normalizeMeta` → `buildBuyPointSnapshot(rows, meta, {capped,anchorTickCount,signalInfo?,arbBotWallets})`（**不传 cheatBurst**）。
- `evaluateFactorPreBuyJudge(snapshot, {armClass?,armExempt?,armAllow?,armAdd?,pruneInactiveArms?,trendFactors?})`（判据归 `factor-checks.md`）；`stats.factorAssessed++`；`!verdict.pass` → `factorBlocked++`；返回 `{status:'assessed', ...verdict}`。
- catch：`stats.factorErrors++`，warn `因子门异常（fail-open 放行）`，返回 `{status:'error',reason}`（**fail-open 方向**）。
- 参数透传：只有非空数组/true 才写选项；`armClass` 仅 `'cheat'`；`pruneInactiveArms` 仅 true；`trendFactors` 原样。
- 回测/实时统一门层对 service 的调用契约见 `cheat-analysis.md` §9.3/§9.4 与 `factor-checks.md` §7.1（`prebuilt` 由 `prepareGateLayer` 提供）。

#### 3.5.5 旧路径 `gateBuyPoint` / `_chain` / `_ensureLlm` / `_runJev`（**JS 现状参考；Lead 裁定 Rust 不实现、不测试旧链**）

> **边界（B3/§8 Q10 已裁定）**：`gateBuyPoint` 非 unified 路径、`_chain`（含 factorMode `gateBuyPoint`）、`_bpGateEvaluate`、`_ensureLlm`/`_runJev` 在 Rust **均不实现**（Jev v1 包键由 `richer-strategy::module_registry` fail-fast；旧门链不可达；`point-type-routing.md` §0.4 B4 同裁）。以下仅保留 JS 现状记录，供历史行为对照；**不作为 Rust 验收/fixture 范围**。
- `gateBuyPoint`（L418–456）：`!enabled`→`{status:'disabled'}`；空 token→`invalid_token`；`stats.gateNoted++`。`factorMode` → `const result = await this._chain(...)`；assessed 时 `gateAssessed++`；直接返回（无 inflight/awaitMs/timeout）。非 factorMode：按 token inflight join（并发同 token 单链；joined 计数）；`awaitMs = finite opts.awaitMs>0 ? opts.awaitMs : _gateAwaitMs`；`Promise.race([chain, timeout])` 超时返回 `{status:'timeout', late: chain}`（late 链继续落行），否则返回结果。
- `_chain`（L460–628）阶段：
  1. settle：waitIdle race（`settleDelayMs>0`）→ `idle` 计 `settleIdleHits/settleIdleTimeouts`；若 `!deps.pullTicks` 追加 `sleep(settleFlushMs)`；未注入/延时>0 sleep。
  2. 非 factorMode：`_ensureLlm()`（`deps.loadLlm` 或 dynamic import `../narrative/analyzer/llm/JevClient.mjs` + `./llm/buy-point-questions.mjs`）；失败 `stats.errors++`、`_failUntil.set(token, now+failCooldownMs)`、返回 `{status:'fail',reason:'llm_load'}`。
  3. 失败冷却：`now() < _failUntil.get(token)||0` → `stats.cooldownSkipped++`，`{status:'fail',reason:'cooldown'}`（**factorMode 也执行此步**；`mapper_error`/`chain_error` 会写 `_failUntil`）。
  4. `pull = await _pullTicks(token, anchorMs)`（内存优先，miss 等 `settleFlushMs` 后 DB）；`if (pull.fromMem && _auditShadow)` → fire-and-forget `_shadowAudit`。
  5. `pull.anchorTickCount < _minTicks` → `skippedInsufficientTicks++`，info 日志，`{status:'insufficient_ticks',anchorTickCount}`。
  6. `_loadCreateMeta` → `_normalizeMeta` → `buildBuyPointSnapshot(pull.rows, meta, {capped,anchorTickCount,signalInfo: context.signalId?{...}:null, cheatBurst: opts.cheatBurst||null, arbBotWallets: await _loadArbBotWallets()})`；`state = factorMode ? null : buildBuyPointState(snapshot).state`。
  7. `stuffingOnly===true`：与 §3.5.3 同形（`stats.analyzed++`；直接返回）。
  8. `participantProfile`：若 `_ppEnabled`：`_persist ? await _participantProfile(pull.rows) : stats.ppSkippedDisabled++`。
  9. 判定：factorMode → `{ok:true, result: answerBuyPointQuestions(snapshot)}`，`stats.factorAnswered++`；非 factorMode → `await _runJev(state, this._llm.buildBuyPointQuestions())`（超时竞速：超时 `{ok:false,kind:'timeout'}`；迟到成功/失败丢弃并 warn；callback 时未 settled 才 resolve）。
  10. Jev 失败：timeout → `stats.timeouts++`，写行 `{verdict:'timeout', failReason:'jev_timeout_'+timeoutMs+'ms'}`；error → `stats.errors++`，写行 `{verdict:'error', failReason:'jev_error: '+msg}`；均 `_failUntil.set(token, now+failCooldownMs)`，warn，返回 `{status:'fail', reason:'jev_timeout'|'jev_error'}`。
  11. mapper：`try obs=buildBuyPointObservation(res.result.answers, snapshot.buyDerived)`；异常 `stats.errors++`，写行 `{verdict:'error', failReason:'mapper: '+msg}`，`_failUntil.set(...)`，返回 `{status:'fail',reason:'mapper_error'}`。
  12. 成功：`_writeRow(token, meta, pull, obs, {answers,model,usage,state}, context, snapshot, participantProfile)`；`stats.analyzed++`；info 日志（pattern/trend/act/holder 档位与综合/exempt/ticks）；返回 `{status:'assessed', assessment:{bucket,prob,rule,[exempt]}, dimensions, anchors, model, usage, [participantProfile]}`。
  13. 外层 catch：`stats.errors++`，`_failUntil.set(...)`，error 日志 `分析链异常（已吞，调用方拒）`，返回 `{status:'fail',reason:'chain_error'}`。
- `_version` getter（L646–648）：factorMode → `BUY_POINT_FACTOR_VERSION('BPF3')`；否则 `_llm ? _llm.BUY_POINT_QUESTIONS_VERSION : null`（Rust v2 恒 BPF3）。
- `_ensureLlm`（L632–643) 与 `_runJev`（L898–917）仅 v1 用；Gate 0 不迁 LLM，v1 包键按 §5 fail-fast。

#### 3.5.6 拉数、对拍、预载与观察段
- `_pullTicks`（L751–766，**仅旧 `_chain` 参考，Rust 不迁**）：`deps.pullTicks` 存在 → `mem=await pullMem(token,anchorMs)`；`mem && Array.isArray(mem.rows) && mem.rows.length>0` → 返回 `{rows, anchorTickCount:mem.anchorTickCount, capped:!!mem.capped, watermark, quoteToken, fromMem:true}`（**不检查 partial**）；否则 info 日志 `mem拉数miss（600ms+DB 兜底）`，sleep `_settleFlushMs` 后 `_pullTicksDb`。
- `_shadowAudit`（L819–840，**仅旧 `_chain` 参考，Rust 不迁**）：sleep `settleDelayMs+2000`；`_pullTicksDb(token)`（无锚）；`stats.shadowAudits++`；`watermark` null → return；对齐 DB 行：`b = r.block_number ?? MAX_SAFE_INTEGER；b !== wm.block ? b < wm.block : (r.log_index??0) <= (wm.log??0)`；digest 每行 `block:log:trader:sender(null 字面):bnb:trade_type:price:outlier(??false)` 分号连接；不一致 `shadowMismatches++` + warn；异常 `shadowErrors++`。仅旧 `_chain` mem 路径；统一门层不跑。
- `_loadArbBotWallets`（L671–702）：已注入 Set 直接返回；否则单例 Promise：分页 `gmgn_wallet_profiles.select('address,tags').order('address').limit(1000)`，首页无 `.gt`，后续 `.gt('address', after)`（after=上页末行 raw address）；`error` → throw→catch warn「arbBot 钱包集加载失败（fail-open 空集=臂钝化）」；`tags.some(t => ARB_BOT_TAGS.has(t))`（`ARB_BOT_TAGS={'arbitrager','sandwich_bot','wash_trader'}`，**大小写敏感**）→ `set.add(String(r.address||'').toLowerCase())`；`data.length<1000` break；成功后 info 日志「arbBot 钱包集预加载完成：N 址」；结果存 `_arbBotWallets`（空集也缓存；失败也存空集）。仅 ctor 预载 + snapshot 调用 `await`；`_test_buy_point_check_service` FP5 断言恰一次查询。
- `_participantProfile(tickRows)`（L709–732，**v2 观察段 helper——保留迁移/验收（Lead 裁定，不随 Jev 停用）**）：`require('./participant-profile')` 的 `{selectTopBuyers, aggregateParticipantProfile, PARTICIPANT_PROFILE_VERSION}`；`top=selectTopBuyers(tickRows)`；空 → 返回 `{version:'PP1', selected:0, profiled:0}`（**注意该早退形状缺少 median*/pct*/wallets 键**——quirk Q-BP-12）；否则按 50 一批 `.from('gmgn_wallet_profiles').select('address,tags,created_at_sec,token_num,realized_profit,winrate').in('address', batch)`；错误 throw；`profiles` Map 小写 address→row；`seg=aggregateParticipantProfile(top, profiles, {nowSec: Math.floor(this._now()/1000)})`；`stats.ppAggregated++`；返回 seg。catch：`stats.ppErrors++`，warn「参与者画像聚合失败（fail-open 段级容错）」，返回 `{version:'PP1', error: message}`。调用门控：`_ppEnabled && _persist`（回测 `persist:false` 不跑；`_test_participant_profile` C/D 锁）；**统一门层/evaluateFactorBp 不调用**（现行 JS 仅在旧 `_chain` 调用）；Rust 保留该方法作为默认关观察工具（直调/单测可验收，不进门链、不产生信号路径 DB 查询）。

### 3.6 `participant-profile.js`（T193 **现行 v2 观察段**；不进门不拦截；Lead 裁定保留迁移/验收）

常量（L28–37）：`PARTICIPANT_PROFILE_VERSION='PP1'`；`BOT_TAGS=['gmgn','gmgn_go','arbitrager']`（大小写敏感）；`SMALL_LOSER_MIN_USD=-2000`；`YOUNG_MAX_AGE_DAYS=30`；`DEFAULTS={topN:10, minBuyBnb:0.01}`。

`selectTopBuyers(tickRows, opts={})`（L40–56）：
- `topN = Number.isFinite(opts.topN) && opts.topN>0 ? Math.floor(opts.topN) : 10`；`minBnb = Number.isFinite(opts.minBuyBnb) && opts.minBuyBnb>=0 ? opts.minBuyBnb : 0.01`。
- 遍历行：`!r || r.trade_type !== 'buy'` 跳过（**只认小写 'buy'**）；`w = String(r.sender_address || r.trader_address || '').toLowerCase()`；空跳过；`bnb = Number(r.bnb_amount) || 0`；按 w 累加（**不做 router 剔除**）。
- 过滤聚合后 `bnb >= minBnb`；按 bnb 降序（稳定）；slice(0,topN)；映射 `{wallet, bnb: Number(bnb.toFixed(4))}`。
- 测试 A1–A5：COALESCE/仅 buy/聚合/尘门=聚合后 ≥0.01（0.005×3=0.015 过、0.009 不过）/topN 默认 10。

`median(values)`（L59–63）：空→null；复制升序数值排序；返回 `s[Math.floor((s.length-1)/2)]`（偶数取**下中位**；奇数取中位）。

`aggregateParticipantProfile(topBuyers, profiles, opts={})`（L72–126）：
- `nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : null`；`profiles` 为 Map（小写 wallet→行）。
- 逐买家：`row=profiles.get(b.wallet)`；miss → `wallets.push({wallet:b.wallet,buyBnb:b.bnb,miss:true})`，不进 hit；hit → `tags=Array.isArray(row.tags)? row.tags.map(String): []`；`num(v)= v==null ? null : Number.isFinite(Number(v)) ? Number(v) : null`（**null/undefined 不得变 0**；空串→0，DB 数值列场景无影响）；`hitInfo={wallet,buyBnb:b.bnb,miss:false,tags,tokenNum:num(row.token_num),realizedProfit:num(row.realized_profit),winrate:num(row.winrate),createdAtSec:num(row.created_at_sec)}`；hit.push、wallets.push。
- 统计：
  - `tokNums/rps/wrs = hit.map(k).filter(Number.isFinite)`；
  - `botHit = hit.filter(tags.some(t=>BOT_TAGS.includes(t)))`；
  - `smallLoser = rps.filter(v => v <= 0 && v > -2000)`（含 0；-2000 不含）；
  - `youngCount = nowSec==null ? null : withAge.filter(h=> nowSec - h.createdAtSec <= 30*86400).length`，`withAge = hit.filter(createdAtSec != null && >0)`；分母为 `hit.filter(createdAtSec != null).length`（**createdAtSec=0 进分母不进分子**——quirk Q-BP-12）；
  - `pct(part,total) = total>0 ? Number((part/total*100).toFixed(1)) : null`。
- 返回（键序固定）：`{version:'PP1', selected:(topBuyers||[]).length, profiled:hit.length, medianTokenNum: median(tokNums), medianRealizedProfit: rps.length ? Number(median(rps).toFixed(2)) : null, medianWinrate: median(wrs), smallLoserPct: pct(smallLoser.length, rps.length), youngPct: youngCount==null ? null : pct(youngCount, hit.filter(createdAtSec!=null).length), botTagPct: pct(botHit.length, hit.length), wallets}`。
- 探针实测：top `[{0xaa,0.1},{0xbb,0.05}]`（0.004 尘排除）；profiles 0xaa `{tags:['gmgn','kol'],created_at_sec:1700000000,token_num:10,realized_profit:-500,winrate:0.4}`、0xbb `{tags:['gmgn'],created_at_sec:1600000000,其余 null}`、nowSec=1800000000 → `{version:'PP1',selected:2,profiled:2,medianTokenNum:10,medianRealizedProfit:-500,medianWinrate:0.4,smallLoserPct:100,youngPct:0,botTagPct:100,wallets:[...]}`。测试 B1–B8 另锁 miss 分叉、下中位、小亏带边界、young null 分母、bot 三标签、亿级伪值中位免疫。

### 3.7 跨服务契约

#### 3.7.1 `cheat-snapshot.js`（快照基座；BP 消费面）
- `buildSnapshotFromRows`（L334–386）：见 §2.1；输出 `{tokenMeta, anchor:{tickCount}, capped, dtBase, ticks, wallets, derived}`；调用 `aggregateWallets` 与 `computeDerived(snapshot, options.famousRoster)`。
- `isRouterWallet(w)`（L2334–2336）：`w !== null && AGGREGATOR_ROUTER_ADDRS.has(String(w).toLowerCase())`（9 址常量在 `src/trading-engine/pre-check/aggregator-routers.js`，随 core/fa 迁移；必须迁移）。
- `isRouterTrader(row)`（L285–288）：仅看 `trader_address` 小写是否在 router 集合；`tick.viaRouter` 用它。
- `loadFamousRoster()`（L299–310）：模块级缓存 undefined→读 `config/rosters/famous-copy-wallets.json`；`parsed.wallets` 非数组→null；Set 元素小写；读取失败→null。
- BP 消费的 `derived`（cheatDerived）字段与定义（行号）：
  - `totalBuyBnb/totalSellBnb/buyN/sellN`（L427–432；全行不滤 outlier、含 router）；`walletCount`（wallets.length）；
  - `priceArc`（L2025–2032；见 §3.2）；`holdingsProfile`（L1906–1919；posSorted 前 3，`circPct = netTok/posTokTotal*100`、`supplyPct`、`buyBnb/buyN/sellBnb/sellN/firstBuyDt/firstSellDt/firstBuyBlock`）；
  - `famousDominancePct/famousFollowerTop3Pct/famousGroupBuyPct`（L929–990；roster 命中、跟单窗 60s；`famousGroupBuyPct=(famous∪followers 的 buyBnb 和)/totalBuyBnb*100`）；
  - `posHolderCount`（L834）、`top1Top2HoldCircPct`（L836–837）、`top3HoldCircPct`（L838–839）、`holderHHI`（L847–848）、`holderHHIEntities`（L901–913，同首买块合并实体）、`circSupplyPct`（L857–858，Σ正净 token ÷ totalSupply×100）；
  - `sameBlockHoldPct`（L692–704）、`equalBandHoldPct`（L705–719，±2% 对数带 `Math.log(1.02)`，bucket `Math.round(log(bnb)/bandBase)`，带内 ≥3 钱包）、`washPairCount/washPairSellPct/washPairBuyPct`（L750–774）、`noBuySellPct`（L485；总卖>0 ? 纯卖方卖额/总卖×100 : null）；
  - 活跃度字段（L1005–1234）：`spanSec=lastDt-firstDt`（dts 升序假定：`dts[last]-dts[0]`）、`tickCount=dts.length`、`ticksPerMin=+((dts.length/Math.max(1,spanSec))*60).toFixed(2)`、`maxGapSec`、`idlePct`（相邻 gap≥20s 合计/spanClamped×100 toFixed1）、`avgTradeBnb`、`buyMedianBnb`（下中位）、`throughputBnbPerMin`、`maxDrawdownPct`（可靠价运行峰回撤）、`nearSeg*` 七键（仅 `spanSec>30`，窗口 `(lastDt-30,lastDt]`，`nearSegTicksPerMin=segN/30*60`、`nearSegBnbPerMin=segBnbSum/30*60`、`nearSegBuyMedianBnb`、`nearSegMaxGapSec`、`nearSegBuyN/SellN`; `nearSegBuyBnb/SellBnb` 也计算但不进 BP.activity）、`nearTail10TickN/BnbPerMin/Pre20BnbPerMin/SellWallets`、`nearPre10GapSec/nearPre10Wallets`（段前背景）、`actWeightedThroughputBnbPerMin`（τ=60s，120s 窗，`wsum / ((60*(1-e^-2))/60)` 即 `wsum/(1-e^-2)`? 源 L1105 `normMin=(60*(1-Math.exp(-2)))/60 = 1 - e^-2`；代码 `wsum/normMin`——实现照抄）、`nearTail10BuyN/BuyBnb`（cheat 侧也计算，但 BP.activity 自算覆盖）。
  - 注意：cheat `computeDerived` 所有公式由 cheat 单测锁定；BP spec 不重复展开其余未消费字段。

#### 3.7.2 `launch-price.js`（已迁）
`resolveLaunchPriceBnb(platform, quoteToken)` 返回 `fourmeme=4496173469e-18`、`flap=6.14/(107036752+1e9)`、其余 null；`floorLaunchPriceBnb(const, minRel)`：const 非正/null→null；minRel 非空 >0 且 <const→minRel 否则 const。详见 `richer-core/launch-price.md`（含 `p0BnbFromMaxRaising`/`fitFlapP0Bnb`）。

#### 3.7.3 `module-registry.js` / `factor-responders.js`（**归属对齐 B10**）

> 归属：`module-registry.js` 已由 `richer-strategy::module_registry` 实现（`point-type-routing.md` §0.1/§5.3），本文件**不重复实现**，只引用其 `buyPointCheck` 解析与 v1 fail-fast 契约；`factor-responders.js` 归 `factor-checks.md` §3.6/§5，本文件只锁 `answerBuyPointQuestions`/`BPF3` 投影。`scripts/buy-point/*` 纯函数/CLI 归 `tools/analysis-tools.md` §2.2（M3-T2，`richer-cli`），本文件不重复验收。
- `REGISTRY.buyPointCheck`（L52–60）：`v1.resolve = async () => (await import('./llm/buy-point-questions.mjs')).BUY_POINT_QUESTIONS_VERSION`（='BP69'）；`v2.resolve = () => require('./factor-responders').BUY_POINT_FACTOR_VERSION`（='BPF3'）。
- `FACTOR_GENERATION_KEY='v2'`（L74）；`isFactorGeneration(key)`；`assertModuleKey(name,key)` 未知模块→throw `策略包 modules 携带未知模块名 ${JSON.stringify(name)}（可用：factorCheck/cheatCheck/actFrontGate/buyPointCheck/pointType）`；未知版本→throw `策略包 modules.${name} 携带未知版本键 ${JSON.stringify(key)}（可用：…）`；`resolveModules` 非对象/数组→throw `策略包 modules 段形状非法（须为对象）`；`listModuleVersions()`。
- `factor-responders.js`：`BUY_POINT_FACTOR_VERSION='BPF3'`（L49）；`factorModel(version)='factor@'+version`；`answerBuyPointQuestions(_snapshot=null) => ({answers:{}, model:'factor@BPF3', usage:null})`（L152–154；不消费快照、无 factor 留痕键）。版本常量必须与 `_test_factor_responders` A1 对齐（CF1/AF3/BPF3）。
- 题集 `llm/buy-point-questions.mjs`（**JS 参考——题面文本/LLM 停用不迁**）：`BUY_POINT_QUESTIONS_VERSION='BP69'`（L18）；导出桶域常量（`PRICE_TREND_LEVELS/ACTIVITY_LEVELS/HOLDER_CONCENTRATION_LEVELS/PRICE_LEVEL_LEVELS/MARKET_PATTERN_LEVELS/ENTRY_SHAPE_LEVELS`，与 mapper 逐桶对锁）；`buildBuyPointQuestions()` 3 题（`market_pattern`/`entry_shape`/`holder_concentration`）：**形如探针实测——仅 `entry_shape` 为 `{type,id,question,instructions,criteria}`；`market_pattern` 与 `holder_concentration` 只有 `{type,instructions,criteria}`（无 `id`/`question`）**；criteria 键序=桶域。题面清洗/匿名例≥15/无编号等 JS 测试断言**仅作 JS 参考，移出 Rust 必对拍/验收范围**（Rust 只保留版本 `BP69`、3 题 id、桶域常量与 criteria 桶键对锁，见 §7/§8 Q4）。

#### 3.7.4 `gate-layer.js`（BP 侧契约；**权威归 `factor-checks.md` §4**，如有出入以该 spec 为准）
- `GATE_LAYER_VERSION='GL2'`（L27）；`GATE_CHAIN=['fp','tpa','af','cheat','bp']`（L29）；`DEFAULT_BP_PASS_LEVELS=['good','neutral']`（L32）。
- `resolveGateActivation(policy)`（L43–57）：`bp = p.buyPoint==='skip' ? 'skip' : (p.buyPoint==='stuffingOnly' ? 'stuffingOnly' : 'full')`（缺省/未知值→'full'）。
- `gateUsage(activation)`（L68–78）：`bp = a.bp !== 'skip'`。
- `gateLayerBpPlan({activation,prep,fp,tpa,af,cheat})`（L145–163）：`prepOk=prep?.ok===true`；`fpPass=fpEffectivePass(...)`（prep 不 ok 时 true；policy skip 且无 armed 时 true；assessed 且 pass!==true 时 false）；`tpaActive=fpPass && activation.tpa==='active'`；`tpaReject=tpaActive && tpa.status==='assessed' && tpa.hit===true`；`tpaPass=!tpaReject`；`afActive=fpPass&&tpaPass&&activation.af!=='pass'&&prepOk`；`isAfReject(af) = !!(af && af.status==='assessed' && AF_REJECT_PATHS.has(af.path))`（`AF_REJECT_PATHS={reject_low,reject_ultra,reject_wash}`）；`isAfSkipCheat(af) = !!(af && af.status==='assessed' && AF_SKIP_CHEAT_PATHS.has(af.path))`（`AF_SKIP_CHEAT_PATHS={burst_exempt,restart_exempt,high_skip}`）；`afReject = afActive && isAfReject(af)`；`cheatSkippedByAf = afActive && !afReject && isAfSkipCheat(af)`；`cheatReject=fpPass&&tpaPass&&!afReject&&activation.cheat!=='skip'&&!cheatSkippedByAf&&(grade cheat|unhealthy)`；`reached=fpPass&&tpaPass&&!afReject&&!cheatReject`；返回 `{reached, tpaPass, stuffingOnly: activation.bp==='stuffingOnly', writeBpRow: reached && activation.bp==='full' && prepOk, skipCheat: cheatSkippedByAf}`。
- `decideGateLayer` BP 分支（L313–354）：
  - `!plan.reached`：`buyPoint = usage.bp ? {status:'not_reached', computed: bpComputedSection(bp,passLevels)} : {status:'not_reached'}`（bpPass=true；未使用 BP 无 computed）；`bpComputedSection(bp,passLevels)`（L372–376）= `{status, [assessment], [reason], [stuffingEqWallets], passLevels, passed:false}`；
  - `activation.bp==='skip'`：`{status:'policy_pass', policy:'buyPoint:skip'}`；
  - `!prepOk`（且非 skip）→ 拒：`buyPoint={...prepFailSection(prep), passLevels, passed:false}`；`primary={gate:'bp',code:'bp_gate_'+prep.status}`；`statusUpdate.message=bpFailMessage(buyPoint)`（`insufficient_ticks`: `BP 门拒买: 锚窗 tick 不足（N<minTicks，数据不足）`；`insufficient_history`: `BP 门拒买: 内存行环历史不完整（reason），数据不足=挡住`；其它：`BP 门拒买: status (reason)`）；`prepFailSection(prep)` = `{status, anchorTickCount: prep.anchorTickCount ?? 0, [reason]}`；
  - `bp && bp.status==='assessed'`：`bucket=bp.assessment?.bucket ?? null`；`bpPass = bucket != null && passLevels.includes(bucket)`；`buyPoint={status:'assessed', assessment, dimensions, anchors, passLevels, passed:bpPass, model, usage, [participantProfile], [policy], [stuffingEqWallets]}`；不通过→primary `bp_gate_assessment`；
  - 其他（fail/error/unknown）→ fail-closed 拒：`buyPoint = bp ? {...bp, passLevels, passed:false} : {status:'insufficient_history', reason:'no_result', anchorTickCount: prep.anchorTickCount ?? 0, passLevels, passed:false}`；primary `bp_gate_<status>`。
- `buildGateLayerRows`（L394–410）：`activation.bp !== 'skip'` 时 `rows.push(stuffingGateRow(activation, prepOk, prepOk?bp:null, p))`；`stuffingGateRow`（L452–467）：
  `{category:'organized', id:'stuffing_gate', group:'bp', source:'gate', label:'BP77·同块等额塞单', value: prepOk ? (eqW===null ? '同块等额买入最大簇 —（锚缺席）' : `同块等额买入最大簇 ${eqW} 钱包`) : prepFailText(prep), line:'同一区块 ∧ 金额四位小数全等 ∧ ≥8 钱包（BP 门，纯代码）', hit, activated: activation.bp!=='skip', blocked: hit && activation.bp!=='skip', code: hit ? 'stuffing_gate' : null}`；
  `stuffingEqWallets(bp)`（L470–475）：优先 `bp.stuffingEqWallets` number；否则 `bp.anchors.exactEqualBlockMaxWallets` number；否则 null。`prepFailText(prep)`（L384–386）：`insufficient_ticks`→`数据不足（锚窗 N ticks）`；`insufficient_history`→`历史不完整（reason||行环缺失）`；其它→`取数异常（reason||status）`。
- `buildGateLayerSection`（L490–508）：`{v:'GL2', source:'memory', pass, pointType, snapshot: prepOk ? {anchorTickCount:prep.pull.anchorTickCount, capped:prep.pull.capped===true, complete:true} : {status:prep.status, reason:prep.reason??null, anchorTickCount:prep.anchorTickCount??0, complete:false}, activation, summary, primary}`。
- 结论：`pass = fpPass && tpaPass && afPass && cheatPass && bpPass`（L359）。

#### 3.7.5 引擎编排接缝（M5/M2 用；本文件锁 BP 侧）
- `_gateLayerEvaluate`（AbstractTradingEngine L2111–2266）：
  - meta（L2120–2129）：`{address: token.token, symbol, name, platform: token.platform || faState?.platform || null, createdAtMs: token.createdAt ? token.createdAt*1000 : null, creatorAddress: token.creatorAddress || faState?.creatorAddress || null, totalSupply: faState?.totalSupply ?? null}`；context：`{experimentId, signalId, signalCreatedAt, firePriceBnb, strategyName}`。
  - `prepareGateLayer(tokenAddress, meta, context, {pullTicks:(t,a)=>this._gateLayerPullTicks(t,a), ...(anchorMs?{anchorMs}:{})})`（L2138–2141）。
  - `evaluateFactorBp(prep, context, {stuffingOnly: plan.stuffingOnly, writeRow: plan.writeBpRow, ...(isLive?{deferWriteRow:true}:{})})`（L2201–2203）。
  - passLevels：`strategy.signalGate.bpPassLevels` 非空数组否则 `['good','neutral']`（L2207–2209）。
  - 写 metadata 六段：`factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint` + `gateLayer`（`_queueSignalMetadataWrite`；L2219–2230）；BP 拒 `_updateSignalStatus(signalId,'failed',statusUpdate)`（L2231–2233）；FP 投影独立（L2234–2241）。
- 旧挂点 `_bpGateEvaluate`（L2467–2610，**JS 参考——旧门链不迁，Rust 不实现/不测试**）：policy `buyPoint==='skip'` → `info={status:'policy_pass',policy:'buyPoint:skip'}` 放行；服务缺席/`!enabled` → warn+failed `bp_gate_disabled` 拒；调用 `gateBuyPoint(...)`；assessed 按 passLevels 判；timeout/insufficient_ticks/fail 均 fail-closed；接线异常 catch 也 fail-closed（`bp_gate_error`）；metadata 写 `{buyPoint: info}`。
- 实时 `_gateLayerPullTicks`（FourMemeWssTradingEngine L1834–1836）→ `_cheatRingPull(token)`（按平台 selector 找 collector → `collector.pullTokenTicks(token)`）；回测 `_gateLayerPullTicks`（BacktestEngine L2967–2968）→ `memPullTicksFromIndex(this._tokenTickIndex, token, anchorMs)`。`prepareGateLayer` 对 `pullTicks` 返回 `null` 一律 ring_miss（不回落 DB）。
- 回测构造（BacktestEngine L805–837）：`BuyPointCheckService({...wsCfg.buyPointCheck, persist:false, settleDelayMs:0, enabled: _packMod('buyPointCheck'), factorCheck:{...wsCfg.buyPointCheck.factorCheck, enabled:_packMod('factorCheck')}}, logger, {...memDeps, factorMode:_packFactor('buyPointCheck')})`；**`_gateLayerUnified` 实际条件（B8 修正）：三模块 packFactor（`cheatCheck/actFrontGate/buyPointCheck`）∧ `_cheatCheckService.factorMode===true ∧ _cheatCheckService.enabled ∧ _buyPointCheckService.factorMode===true ∧ _buyPointCheckService.enabled ∧ _buyPointCheckService.factorEnabled`（只有 cheat/bp 两个 service 有 `factorMode`；actFrontGate 无独立 service）**；回测门层零 DB。
- `signal metadata` 的 `buyPoint` 段（全因子代）与 `metadata.gateLayer` 之 BP 相关行形状：见 §3.7.4；`gateLayer.summary` 由 `summarizeGateLayer(rows, primary)`（L478–487）统计 total/activated/hit/blocked/valueGates（本门无 valueGates）。

#### 3.7.6 `factor-pre-buy-check.js` 对 BP 快照的读取面（契约，非本 spec 判据）
当前 `evaluateFactorPreBuy(snapshot, opts)`（L5215+）实际消费：
- `judgeFamousDanger(snapshot)`（L5119–5160，L5236 调用）：`snapshot.buyDerived.famousTraces`（wallets/groupBuyBnb/groupSellBnb/groupBuyPct/presenceNetBnb/famousFollowBnb）、`snapshot.cheatDerived.totalBuyBnb`、`snapshot.buyDerived.chg30Pct`；
- `armDustPaddedCrowd(tf, snapshot)`（L2899，L5278）：`snapshot.ticks`（经 `lastMinBuyStatsAll` L2855）；
- `armLaunchBundleDom(snapshot)`（L419–423，L5282）：`snapshot.buyDerived.launchSquad`（domPct ≥30）；
- `armPriorBuyersGone(snapshot)`（L1139，L5306）：`snapshot.ticks`、`snapshot.capped`（经 `priorBuyersStats` L1090）；
- `armHighHoldHolderShrink(snapshot)`（L1967，L5546）：`snapshot.ticks`、`snapshot.capped`（经 `holderShrinkStats` L1912）。
- 导出但**当前不挂 evaluateFactorPreBuy** 的 BP 判据函数（**保留纯函数，由 `factor-checks.md` retained_judges 完整迁移；不挂回 FP 链、不在 BP 模块重复实现**）：`judgeMaliciousDump(bd)`（L4891，读 `bd.dumpBlock/dump2Block/totalVolumeBnb`）、`judgeCrashNumeric(bd)`（L4964，读 `bd.chg5Pct/chg10Pct/activity.{nearTail5BuyN,nearTail10BuyN,nearTail10BuyBnb,nearTail10SellBnb}/recentDip5*/swing*/win[120].{buyBnb,maxBuyBnb,sellBnb}`）、`judgeCrashForm(bd)`（L5058，读 `bd.chg5Pct/chg30Pct/currentVsAthPct/nearMaxDn5Pct/curVsMinGapPct/recentDip5Pct/activity.{nearTail10BuyN,nearTail10SellBnb}`）。调用面现状：`scripts/buy-point/run.mjs` L131–132 离线观测调用 `judgeMaliciousDump/judgeCrashNumeric`（`test/` 中**无**这两者的直接单测）；`_test_crash_form_gate.cjs` 真值表锁 `judgeCrashForm` 并断言 FP 门链不拦。
- `armHighHoldLaunchBigBuyThin`（`high_hold_launch_big_buy_thin`）等名称同族但读 FA 因子表，不读 BP 快照（以实际代码为准）。
- 因此 BP snapshot 的 `ticks`、`capped`、`buyDerived`、`cheatDerived` 必须保持字段/语义稳定；**上述 `priorBuyersStats`/`lastMinBuyStatsAll`/`holderShrinkStats` 只读 `snapshot.ticks`（加 `snapshot.capped`），不读 `snapshot.wallets`；`wallets` 仅由 BP/cheat 自身使用**（明确契约，非问句）。

### 3.8 失败语义速查（BP 侧）

| 场景 | 结果 | 方向 |
|---|---|---|
| `prepareGateLayer`: pullTicks 缺席/环空/partial | `insufficient_history`（reason pullTicks_absent/ring_miss/ring_partial） | 门层 BP 拒（非 skip 类型）；FP/AF fail-open |
| `prepareGateLayer`: anchorTickCount `< minTicks`（默认 6） | `insufficient_ticks`，不建快照 | 门层 BP 拒；旧 `_bpGateEvaluate`/`_chain` 仅 JS 参考（不迁）；`evaluateFactorPreBuy` 非 prebuilt 分支仅 JS 参考（统一门层不调用；JS 行为=返回 insufficient，引擎 FP fail-open 后 BP 兜底） |
| `prepareGateLayer`: 异常 | `{ok:false,status:'error',reason}` | 门层 BP 拒 |
| `evaluateFactorBp`: mapper 异常 | `{status:'fail',reason:'mapper_error'}` | 门层 BP 拒（非 assessed） |
| `evaluateFactorBp`: 外层异常 | `{status:'fail',reason:'chain_error'}` | BP 拒 |
| `evaluateFactorBp` BPF3 全门：塞单 ≥8 | `poor/stuffing_gate`（prob null） | BP 拒（唯一代码拒因） |
| `evaluateFactorBp` stuffingOnly：塞单 ≥8 | `poor/stuffing_gate` | BP 拒 |
| `evaluateFactorBp` stuffingOnly：未中 | `neutral/policy_stuffing_only` | 放行 |
| `evaluateFactorBp` 全门：未中 | `neutral/gates_passed` | 放行 |
| legacy Jev `_chain`（**JS 参考，Rust 不迁**）: Jev 超时/错误/mapper 错/LLM 加载错/冷却 | `fail`（timeout/jev_timeout/jev_error/mapper_error/llm_load/cooldown） | 旧挂点 fail-closed |
| legacy `gateBuyPoint` 非 factorMode 竞速超时（**JS 参考，Rust 不迁**） | `{status:'timeout', late}`，late 续跑落行 | 调用方 fail-closed 拒本笔 |
| 回测/`evaluateFactorBp` `persist:false` | 判定照常、guard 不调用 `_writeRow`（零写、`persistSkipped` 保持 0）；旧 `_chain`/直接 `_writeRow`（JS 参考）才 `persistSkipped++` | 无全局表污染 |
| 写库失败 | 吞并 logger.error（writeFailed++），不重试不抛 | 判定已返回；行丢可观测 |
| `participantProfile` 查表失败 | 段 `{version:'PP1', error}` | 观察键 fail-open，不拦门 |
| arbBot 预载失败 | 空集 Set + warn | 臂钝化（当前臂已删，仅观测键归零） |

---

## 4. 边界与反例（必测清单与历史事故反证）

以下 ID 建议作为 fixture 前缀（`bp-quirk-<id>` / `bp-edge-<id>`），Rust 必须逐位复刻 JS 行为（修复只能登记 `divergence.json` + Lead 裁定 + 双行为 fixture）。

| ID | 事实/反例（来源） | 必测断言 |
|---|---|---|
| Q-BP-01 | 半开窗 `(tEnd-W, tEnd]`：下界严格大于；`dt` 恰 `tEnd-30` 不入窗（B 组 L1046/1056） | `win[30]` 边界行不计；tEnd 行计入 |
| Q-BP-02 | `tEnd=max dt`（bpTEndOf）与 `tEndFt=ticks[last].dt`、`oversell` 的末行 dt 三处口径不同（链序 dt 非单调时分歧） | 构造块序与块时间倒退行，锁三函数各自取值 |
| Q-BP-03 | `trade_type !== 'buy'` 一律当 SELL（含未知/空）；`t.bnb\|\|0` 把 NaN 归 0 | 输入 `trade_type:'BUY'`/`''`/null → 计卖；bnb NaN → 0 |
| Q-BP-04 | 可靠价仅 `!outlier && price>0`；资金不滤 outlier；`priceArc` 不滤 `price<=0`（只滤 null/outlier） | 全 outlier → 价格族 null、资金照计（C 段 L1096–1100）；price=0 行入 priceArc 但不入 rel |
| Q-BP-05 | 缺 tok（任一行 `token_amount` null/undefined）→ 卖压族与 holder 流向族全 null；supply 缺失 → 市值族 null；两族独立（C 段 L1102–1110） | tok/supply 缺失逐族断言 |
| Q-BP-06 | `launchCovered=false`（首行 dt>90）不抑制平台常量锚（T134 滚动地板启动后）；旧口径（无平台常量）才受 launchCovered 门（C 段 L1112–1118） | fourmeme/flap 首行 200s 仍有 launchPriceBnb；null 平台为 null |
| Q-BP-07 | `fallLeg`/涨起后最低边界：突破判据 `price > 1.1×launch`（严格大于，恰 +10% 不算离开）；突破点为末位 → null；`curVsMinGapPct` null 同（探针） | 行价恰 1.1× + 下一行回落；突破在最后一行 |
| Q-BP-08 | `_choice` 空 `probabilities:{}` 抛 `TypeError: Cannot read properties of null (reading 'bucket')` 而非自定义错误；flat 平局取首项；未知桶 throw 精确文案；**非有限/非数字概率按 JS 关系比较**：`{fast_up:NaN,slow_up:0.5}` → 首项 `fast_up` 被选且 `prob:NaN`（`best===null` 免比较；后续 NaN 永不替换）；`{fast_up:'0.8',slow_up:0.2}` → `prob:'0.8'` 字符串原样保留（`0.2 > '0.8'` 为 false） | fixture 断言异常类型/消息；两键等概率；non-finite/字符串概率用 `$jsNumber`/原串锁 expected |
| Q-BP-09 | 浮点比较边界：`detectSwings` `(1/1.25-1)*100 = -19.999999999999996`，`<= -20` 为 false；`thr=15` 时同点双侧同时命中峰优先（探针） | 精确 IEEE 顺序；禁止重排算术 |
| Q-BP-10 | 塞单簇：不调用 `isRouterWallet`，靠钱包同址去重；同钱包多笔 n 计多但 wallets=1 不成簇；同额 key 用 `Number(bnb).toFixed(4)`；尘 `<0.001` 不入（A11 L684–711） | 8 钱包簇/7 钱包不命中/尘/同钱包/router 五形状 |
| Q-BP-11 | 砸块：`firstPx/lastPx` 含 outlier（价格影响事实）；`endDt` 取块末行 dt（非 max dt）；`sellers` 剔 router 但 `sellBnb` 全量；`followObs` 含 router 承接但剔同钱包同块往返（BP85）；`ratio` 观察窗 `<10s` 为 null 且 `followBuyBnb` 仍给已见部分和（BP82）；`dump2` 需 `b1+1` 块相邻且存在；时间隔断 `>=120s` 恰界隔断、对以末块判距（BP88）；预筛 8%/0.3 线宽于四腿 10%/0.5（A11/A14 L675–1040） | 7 组 fixture：A11 手算、观察窗不足、outlier、BP88 边界、BP85 主案（0.4634→0.1443）、无序匹配/跨块回补、并列卖额先遇 |
| Q-BP-12 | `participant-profile`（现行 v2 观察段，保留迁移/验收）：`smallLoserPct` 含 0、`> -2000` 开下界；`median` 偶数取下中位；`realized_profit=null` 不入分母；`youngPct` 分母含 createdAtSec=0 但分子仅 >0；`_participantProfile` 空 top 早退形状 `{version:'PP1',selected:0,profiled:0}` 缺 median*/pct*/wallets 键（L713，Lead 裁定逐位复刻；fixture 锁该形状） | 全部 B 组断言 + 空 top 形状 |
| Q-BP-13 | `famousTraces`：首买 outlier → `firstBuyPriceBnb=null` 不回退后续；锚优先票自身首可靠价（高开票反证）→ 覆盖出生段才用，否则平台常量 fallback；`roster` 大小写按 `toLowerCase()`；`launchDefer.famBlockPct` 用原始 `t.wallet`（不 lower）比较 roster；`famousFollowBnb` 计入 wallet null 跟单行；`groupFirstBuyRank` 计入所有 BUY 行 | A9/A9b/X 段逐形状 |
| Q-BP-14 | `block_time`/`baseMs` NaN：`baseMs` 可 NaN（createdAt 缺失/非法且排序首行 `block_time` 不可解析）；**坏行（ms=NaN）本身 `dt=null`**；**仅后续可解析行（ms finite）在 `baseMs=NaN` 时 `dt=NaN`**（全坏行 dt 全 null，不会 NaN）。`bpTEndOf` 只跳 null/undefined → 首个非 null dt 为 NaN 时 `tEnd=NaN` 且后续 `>` 比较恒 false（返回 NaN；若先有有限 dt 则 NaN 不覆盖）。`bpInWin` 对 NaN dt/NaN tEnd 恒 false（不进窗），但 NaN 行不满足 `===null` 守卫，仍进入 `holdersAt`（`holdersDelta60`）/`openSeg`（firstDtAll=NaN 仍进入分支）/`rel`（价格族/桶/摆动）/`firstBuy` 等循环。P-NaN-2 实测：3 行全 BUY `[bad,10s,20s]` 无 createdAt → `dtBase='first_tick'`、`dt=[null,NaN,NaN]`、`tEnd=NaN`、`tokenAgeSec=NaN`、`spanSec=NaN`、`win[W]` 近似全 0（`buySharePct:null`）、`totalVolumeBnb=0.6`、`holdersNow=3`、`holdersDelta60=1`、`openSeg={buyBnb:0,buyN:0,buySharePct:0,bigBuyN:0,bigBuyBnb:0,lateBuyBnb:null,lateTicksPerMin:null}`、`firstBuyBnb=0.1,firstBuySharePct=16.7,firstBuyDtSec=null,firstBuyWallet=0xaa`、`priceBuckets` 2 条（`dt:NaN`）、`swingHighCount=0,swingLowCount=0,swingLastDir=0,swingMaxAmplPct=null`、`chg=9.09`、`launchCovered=false`、`madeHigh120=false`、`secSinceAth=NaN`、`launchSquad/launchDefer=null` | **Lead 裁定逐位复刻**（不修、不登记 divergence）；fixture 锁 P-NaN-1（单坏行 dt=null/tEnd null）与 P-NaN-2 完整下游（§3.1） |
| Q-BP-15 | `prepareGateLayer` 不校验 `mem.anchorTickCount` 为有限数；调用方返回 `undefined` → `undefined < minTicks` 为 false **越过预门**；且 `pull.anchorTickCount` 保持 `undefined`，而 `snapshot.anchor.tickCount` 在 `buildSnapshotFromRows` 因 `Number.isFinite(undefined)===false` **回落为 `rows.length`**（双层结果同时发生） | **Lead 裁定逐位复刻**（不加校验）；契约测试锁 `prep.ok=true`、`prep.pull.anchorTickCount` 缺失/undefined、`prep.snapshot.anchor.tickCount===rows.length` |
| Q-BP-16 | `computeBuyPointDerived` 中 `firstBuySharePct` 分子用已舍入 `fb.bnb`；`top1BuyPct60/top1SellPct60/routerBuyPct60` 分母用已舍入 `win60.buyBnb`；`famousTraces.groupBuyBnb` 用已舍入每钱包值求和；`exactEqualBlock` `sumBnb` 未舍入、`amt` 为 Number(k) | 构造四舍五入敏感输入（如 4 位边界） |
| Q-BP-17 | `burst5In120` 含 router 钱包计数；`bundledBlock` 剔 router 钱包；`exactEqualBlock` 不剔 router 地址但同址去重；`openSeg` 资金不滤 outlier、首行判据用全部 dts；`firstBuy` 首笔取链序（含尘/不滤 outlier） | 混合 router/outlier 夹具 |
| Q-BP-18 | `launchSquad` 以 `winRows[0].dt` 判出生覆盖（非 min dt）；`blkFirstDt` 含 SELL 行；`waveBlocks` 用 `ts-fbTs <= 2`（未钳负值）；`launchDefer` 同块等额 key 用 `Math.round(bnb*1e4)/1e4`（不是 toFixed）；`preWaveBuyBnb` 遇 `dt >= exitDt` 即 break（依赖链序 dt 非降） | T/T2/V 段 + 非单调 dt 反例 |
| Q-BP-19 | 题集/桶域：版本 `BP69`、恰 3 题（`market_pattern/entry_shape/holder_concentration`）、`entry_shape` 独有 `id/question` 字段、criteria 桶键序=桶域、mapper/ESM 桶域常量对锁；**`activity_level` 答案（含未知桶）整体忽略；退役维度答案忽略；在役维度未知桶 throw；`retail_pvp`/`golden_point`/旧盘型桶名 throw**。JS F 组题面文本验收（无编号/判例名/演进词/匿名例≥15/清洗回归）**仅 JS 参考，Lead 裁定移出 Rust 验收** | Rust 验收只锁版本/3 题 id/桶域常量/桶键对锁 + mapper 答案域行为；JS F 组文本断言不作 Rust 等价要求 |
| Q-BP-20 | BPF3 空答案下 mapper 行为：dimensions 5 键全 null；mapper 全门 stuffing 8→poor/stuffing_gate，7/0/null/非数/±Infinity/NaN→neutral/gates_passed（`Number.isFinite` 过滤）；`exempt` 只在 malicious_dump+tv≥20+非 obsBlocked 出现。**service `stuffingOnly` 路径独立 `typeof number` 守卫：+Infinity→poor/stuffing_gate + `stuffingEqWallets:Infinity`；-Infinity/NaN→neutral/policy_stuffing_only + 键带 `-Infinity/NaN`；8→poor；7→neutral+键；`'8'`/null/undefined→eqW=null 无键**（两条路径分开验收） | `_test_gate_layer` B4 + `_test_factor_responders` D/F11 + fixture #20/#24 真值表 |
| Q-BP-21 | 回测隔离：`evaluateFactorBp` guard `writeRow===true && persist` → `persist:false` 即使 `writeRow:true` 零写且 **`persistSkipped` 保持 0**；`writeRow:false` 不写不增；`deferWriteRow:true` 异步写失败只 warn；`prepareGateLayer` 零 DB（注入 arbBotWallets 后 `from()` 0 调用；生产首次预载未完成时 await loader/DB 同 JS） | `_test_gate_layer` B1/B4 + 实测 P-persist（`analyzed=1,factorAnswered=1,persistSkipped=0`） |
| Q-BP-22 | D4 行环：`pullTicks_absent` / `ring_miss` / `ring_partial` 三短路；`ring_partial` 的 anchorTickCount 取 `mem.anchorTickCount ?? rows.length`；**prep 失败时 BP 门行 `hit=false`/`blocked=false`（塞单门未评估不命中），value=`取数失败文案`（`历史不完整（…）`/`数据不足（锚窗 N ticks）`/`取数异常（…）`），但 `decideGateLayer` 决策仍 fail-closed 拒（`primary={gate:'bp',code:'bp_gate_'+prep.status}`，非门行 blocked）** | `_test_gate_layer` B2 + B4 门行 + 决策组合（拒但无 blocked 门行且主拒门为 BP 的不变式） |
| Q-BP-23 | 旧 `_chain` 细节（**JS 参考，Lead 裁定 Rust 不实现/不测旧链**）：失败冷却在 factorMode 也生效；`_promptWritten` 首行防线；`mapper_error` 会落 error 行并设冷却；`_runJev` 超时后迟到成功/失败丢弃；`_pullTicks` 内存 miss 等 600ms 兜底 DB；`_shadowAudit` 对齐/不一致计数 | 仅 JS 参考（fixture #25 已删除，不作 Rust 验收） |
| Q-BP-24 | 旧 `_bpGateEvaluate`（**JS 参考，Rust 不实现**）：服务缺席/未启用 fail-closed（`bp_gate_disabled`）；timeout/insufficient/fail 全拒；catch 也拒；policy skip 放行 | 仅 JS 参考 |
| Q-BP-25 | `phaseSplit.postBundledBlock` 选优 LHS raw vs RHS 已舍入（`+toFixed(4)`）→ 候选 raw 1.00004（存 1）后被 raw 1.00002（>1）替换（实测输出 `block` 为后者、`buyBnb=1`）；`famousTraces.wallets` 按 **raw `buyBnb`** 排序后输出字段再舍入 4 位（不得用 rounded 排序） | 舍入敏感 fixture 锁 block/序；`famousTraces` 构造 raw 差 <1e-4 的两钱包 |
| Q-BP-26 | mapper 锚透传两套守卫：标量 `_num/_winNum/_actNum/_chipNum/_openNum` 用 `typeof number && Number.isFinite`（NaN/±Infinity→null）；**嵌套 `burst5In120/bundledBlock/dumpBlock/dump2Block/phaseSplit` 仅 `typeof==='number'`（NaN/±Infinity 原样透传，字符串→null）**；`launchCovered` 非 null/undefined 按 truthy→1/0；`_choice` 非有限/字符串概率按 JS 比较原样带出。**本行仅 mapper 全门路径；service `stuffingOnly` 的 +Infinity 命中语义见 Q-BP-20/§3.5.3** | P-nested fixture（§3.4.4/§3.4.5）+ `$jsNumber` 编码 |

历史事故反证（台账）：
- **BP77 塞单门**：`exactEqualBlockMaxWallets >= 8` 是用户明裁的纯代码门（“判形状归 Jev 总则的唯一例外”），7 钱包带不拦；`on` 状态为 BPF3 唯一 BP 拒因。
- **BP85 同块闪进闪出**（「幕后」`0x6957ace8…7777`）：旧口径把同钱包同块买→卖回 0.3191 计入承接 → 34.5% 过 30% 参考线放行后 79s 断流止损；新口径剔后 0.1443（10.7%）判无人接。fixture 断言主案数值（A14）。
- **BP88 旧砸盘时间隔断**（ZKind `0xa79e7364…7777`）：距锚 ≥120s 的砸块不进候选；仅旧砸盘时 dumpBlock/dump2 均 null 且 state 不渲染。
- **BP82 贴锚豁免收紧**：`obsBlocked = hasDumpRow && r1===null && r2===null` 时总成交额豁免失效（T003 33s 窗 20.5B 贴锚反例）。
- **BP78 总成交额豁免**：≥20 BNB 且非贴锚 → `malicious_dump` 不拦并留 `exempt`；crash 不豁免；仅 `malicious_dump` 域。
- **BP63 高开票 famous 锚反转**：常量优先曾使首 tick 高开 +12~41% 票 entryVs 伪算 +30~69%、lowEntryN 全 0；修法=覆盖出生段时取票自身首可靠价（A9b 形状五），未覆盖才回落常量（形状六 +10.0）。
- **BP54 筹码门停用**：holder strong 不再拒（`CHIP_GATE_ENABLED=false`），chipArms 照算；恢复=置 true + 改断言。
- **T144/BP68 活跃度门删除**：activity_level answers 全忽略；low/ultra 拦截已不属 BP；旧档 replay 不 throw。
- **T156 位置门退役**：none + curVs 28.6/40/null 一律 neutral/gates_passed；dA (+60%) 不再拒。
- **BP60/BP59 桶域收口**：旧盘型桶（strong_backer/early_sniper_decay/blended_unremarkable/golden_point/restart/sustained_climb）与 retail_pvp 传入即 throw；`one_wave_dump` 硬拒桶无位置放行臂。
- **BP48 质量题退役**：quals 键从 observation/service 返回删除；旧档带质量题答案忽略不 throw；service 返回无 `qualities`。
- **T193 participantProfile**：观察键不进门（FP 零消费源码锁 `_test_participant_profile` D1）；回测不跑（`_persist` 门控 D2）；fail-open 段级容错。
- **T198 arbBot 预载**：进程启动预加载一次、信号路径零查库（FP5 锁）；但臂 `arb_bot_holdings` 已于 2026-12-21 清理删除（FP6 锁）——仅快照键与预载留存。

---

## 5. 停用模块耦合与默认投影（Gate 0 约束）

Gate 0（`active-surface.md`）+ 本次 Lead 先行裁定（§0.2）：叙事/Jev v1/LLM 停用不迁；本模块边界如下：
1. **v1 模块键 fail-fast（归属 `richer-strategy::module_registry`，`point-type-routing.md` §0.1/§4/§5.3）**：策略包 `modules.buyPointCheck === 'v1'`（以及 `cheatCheck|actFrontGate` 的 `v1`）在启动校验阶段 **fail-fast 显式拒绝**（建议错误文案含 `Jev v1 module excluded by Gate 0`；不得回落 v2、不得静默 {}、不得 panic；`listModuleVersions` 保留 `['v1','v2']` 供审计/历史包解析）。`assertModuleKey/resolveModules` 未知模块/版本/非对象 modules 保持 fail-fast。Rust 不实现旧 Jev 门链（`_chain`/非 unified `gateBuyPoint`/`_bpGateEvaluate`/`_runJev`/`_ensureLlm`）——仅 JS 现状参考，不测试旧链行为（`point-type-routing.md` B4）。混代包（含任一 Jev v1 键）同样拒启。
2. **题集与 state-builder（停用，不迁移/不验收）**：
   - `BUY_POINT_QUESTIONS_VERSION='BP69'`、3 题 id 与桶域常量保留在 Rust 常量/注册表元数据（用于 `strategyResolved`/版本审计/矩阵）；**题面文本、题面清洗断言、匿名例、`buildBuyPointQuestions()`、`buildBuyPointState`、`llm/*` 均不迁**；Rust 不提供 LLM 路径。
   - **v2 确定性默认字段**：`state=null`、`jev_prompt=null`、`answers_raw={answers:{},model:'factor@BPF3',usage:null}`、`question_version='BPF3'`、`model='factor@BPF3'`。（`v1` 包在模块解析处 fail-fast，因此不存在 v1 prompt 默认路径；旧档 BP69 历史行只做数据兼容读取，不重新走 Jev。）
   - mapper 的维度/门链代码**不属于停用服务**：BPF3 仍调用 `buildBuyPointObservation`；按 Lead 裁定全量分支保留并对拍（含 `CHIP_GATE_ENABLED` 可置 true 的代码路径、entry/pattern/exempt 分支、退役维度容缺、BPF3 空答案路径）。
3. **`PARTICIPANT_PROFILE`（`participant-profile.js`，PP1）是现行 v2 观察段（T193）——不随 Jev 停用**：纯函数（`selectTopBuyers`/`median`/`aggregateParticipantProfile`）与 service `_participantProfile` 观察 helper 保留迁移/验收（默认关、零 DB、不进门、不产生信号路径查询）；见 BP-8 与 fixture #27。**上条 v1 prompt 停用范围不含本模块。**
4. **Jev 专属服务字段默认值**：
   - `question_version`：factorMode 下恒 `BPF3`；`answers_raw={answers:{},model:'factor@BPF3',usage:null}`；`jev_prompt=null`；`model='factor@BPF3'`。
   - 若旧档/历史行被读取（Web/研究），需能解析 `BP69` 的旧维度答案与 `qualities`（仅数据兼容，不重新走 Jev）。
5. **默认关服务/观察段**：
   - `participantProfile.enabled` 默认 false（`config/default.json` 无该段）；统一门层不调用；Rust 实现纯函数与 service 挂点以便参数化对拍，但默认关闭、零 DB 查询。
   - `arbBot` 钱包集预载：仅因历史快照键 `arbBotHoldCircPct/arbBotHolderN` 仍计算；当前 FP 无消费臂（`arb_bot_holdings` 已删）。Rust 可保留预载接口与快照计算（供矩阵/全量迁移），但不得在门层热路径新增查询；预载按 JS 语义每进程一次。
   - `gmgn_wallet_profiles` 为外部只读表（离线脚本回填）；participantProfile 查表失败 fail-open 段。
6. **叙事/GMGN/legacy preBuy**：BP 链路不消费叙事/GMGN/preBuy 因子/服务；`signalGate` 腿与七个旧门字段互斥由策略加载层强制（非本模块）。`gmgnPreBuy`/`gmgnWalletStats`/`accountHealthCheck`/`gmgnEntryCheck` 默认关且与本模块无接线（`gmgnWalletStats` 仅有表数据被 participantProfile 使用）。
7. **OPB/在线分类**：不迁；`token_profiles` 读取归 Web/TPA，与 BP 无直接耦合。
8. **CLI（`scripts/buy-point/*`）归属（B10 对齐）**：`scripts/buy-point/{lib.mjs,build-set.mjs,mine-ladder.mjs,run.mjs,build-set-signals.cjs}` 的纯函数/CLI 归 **`tools/analysis-tools.md` §2.2（M3-T2，`richer-cli buy-point`）**，本文件**不重复定义/验收**；本文件只引用其数据资产（`manual-anchors.json`、`sets/*.json`、`sets/*-ticks/`）与 `run.mjs` 对 `judgeMaliciousDump/judgeCrashNumeric` 的离线观测交叉表。工具侧契约（`anchorCountAt` 恰边界/非单调、`created_at=executed_at||created_at`、ladder 源锚=`rowIndexOfToken`/触发行 block_time、`tick-time-from-meta` 的 `tokenCreateTime+tokenAgeSec*1000` 与 `metadata.buyPoint.anchors.actTickCount` hint 优先）以 analysis-tools 为准。

---

## 6. Rust 切片建议与 fixture 需求

### 6.1 切片建议（crate `richer-analysis`；编号 BP-1…BP-10）

| 切片 | 内容 | 依赖 | 验收要点 |
|---|---|---|---|
| **BP-1** `buy_point::primitives` | 全部快照常量、`bp_t_end_of`、`bp_in_win`、`detect_swings` | 无（纯 Rust） | Q-BP-01/02/09；导出常量值逐位 |
| **BP-2** `buy_point::snapshot_time_price_swing` | §3.2.1–3.2.3（时点/价格族/动量/速度/暴跌/桶/摆动） | BP-1 + `cheat_snapshot` 的 `priceArc` 输入 | rowsA 全键值；浮点边界；dt=NaN 行为（fixture #29） |
| **BP-3** `buy_point::snapshot_flows` | §3.2.4–3.2.8（win/top1/rate/burst/bundled/stuffing/dump/phaseSplit） | BP-2 | A11/A14/BP88/BP85 夹具 |
| **BP-4** `buy_point::snapshot_supply` | §3.2.9–3.2.12（卖压/mcap/holders/launch族） | BP-1 + `richer-core::launch_price` | 缺 tok/supply/平台三态；BP63 锚 |
| **BP-5** `buy_point::snapshot_activity_launch` | §3.2.13–3.2.18（activity/chip/oversell/arbBot/openSeg/firstBuy） | BP-3/4 | 28 键 activity；T/V/W 段 |
| **BP-6** `buy_point::snapshot_famous` | §3.2.19–3.2.23（famousTraces/famBurstWave/burstWaveQuality/launchSquad/launchDefer）+ 顶层 `compute_buy_point_derived`/`build_buy_point_snapshot` 汇总 | BP-2..5 + roster 注入 | A9/A9b/A12/A13/T/T2/X/Y；76 键完整 |
| **BP-7** `buy_point::mapper` | §3.4 全部常量/`_choice`/`_num` 族/门链/豁免/146 锚投影/BPF3 行为；`CHIP_GATE_ENABLED` 参数化 | BP-6 的 `BuyDerived` 类型 | Q-BP-08/19/20；CHIP true/false 两态；空概率 TypeError |
| **BP-8** `buy_point::participant_profile` | §3.6 纯函数（T193 **现行 v2 观察段**，保留迁移/验收） | 无 | A1–A5/B1–B8；早退形状 quirk |
| **BP-9** `buy_point::service` | §3.5 异步服务（**仅 unified 现行链**）：`prepare_gate_layer`（§3.5.2）、`evaluate_factor_bp`（§3.5.3）、`write_row`（注入口/`persist` 语义 §2.5）、`arbbot_preload`（注入 Set 或生产首次 await，§3.5.6）、`participant_profile_hook`（§3.5.6，默认关 v2 观察，保留迁移/验收）、`evaluate_factor_pre_buy` prebuilt 接缝（§3.5.4，FP 判据归 factor-checks）。**不实现**：旧 `_chain`/非 unified `gateBuyPoint`/`_bpGateEvaluate`/`_pullTicksDb`/`_shadowAudit`/`_runJev`/`_ensureLlm`/`_loadCreateMeta` Jev 路径（Lead 裁定，§5/§8 Q10） | BP-7/8 + I/O 抽象（`TickPull`/`Clock`/`Sleeper`/`WaitIdle`/`ProfileStore`/`AnalysisRowSink`/`RosterProvider`/`Logger`） | Q-BP-21/22/23；28 stats 键；注入桩后零 DB；返回/缺省字段与 JS 逐键一致 |
| **BP-10** `buy_point::responder_and_constants` | `answerBuyPointQuestions` 的 BPF3 投影（`answers:{},model:'factor@BPF3',usage:null`）；`BUY_POINT_FACTOR_VERSION`；v2 用到的题集 id/桶域常量与 `BUY_POINT_QUESTIONS_VERSION='BP69'` 历史常量（供版本记录/映射，不加载题面文本）。**`module-registry` 的 v1/v2 判定与 v1 fail-fast 归 `richer-strategy`（T2，见 `point-type-routing.md`）；`scripts/buy-point` 归 `tools/analysis-tools.md` §2.2（M3-T2，`richer-cli`）** | BP-7 + core | BPF3 投影精确；桶域与 mapper 对锁；不做题面文本/state builder |

**依赖拓扑注意**：
- `cheat_snapshot`（`buildSnapshotFromRows`/`aggregateWallets`/`computeDerived`/`isRouterWallet`/`loadFamousRoster`）是 BP-2 的硬前置。建议 M3 先生成 `buy_point::SnapshotInput` 标准结构或与 `cheat_snapshot` 同 crate 模块化；`ticks` 字段名/形状须与 cheat 共用同一 `Tick` 类型，避免两份口径漂移。
- `famousRoster` 三态（缺省读文件/显式 null/注入 Set）在 Rust 用枚举 `RosterSource { Default, Missing, Injected(BTreeSet<String>) }`（Set 仅做 contains，顺序无关；但 `wallets` 输出来自 ticks 首现 Map 顺序 + buyBnb 稳定排序，须用 `IndexMap`/稳定排序）。测试统一注入固定 roster 或 `Missing`，仅专用默认加载用例读取 `config/rosters/famous-copy-wallets.json`（§6.2）。
- `arbBotWallets` 同样区分 `Option<HashSet<String>>`（None 容缺 null；Some(empty) → 0/0）；纯函数层只收 Set，BP-9 生产预载第一次 `await` 触发一次查询（与 JS 一致，§3.5.6）。
- 全链路禁 `SystemTime::now`（BP-1..8 纯函数零时间源）；BP-9 时间/睡眠/now 由 deps 注入；`latencyTrace` 可接可选 tracer。`buy_point::state_builder` **不设切片**：`buy-point-state-builder.js` 仅作 §3.3 休眠参考，不实现、不验收；v1 路径启动 fail-fast 归 `richer-strategy`。

### 6.2 fixture 需求

**协议**：小 fixture 进 `rust/fixtures/analysis/buy-point/`（git），大 fixture 存 182 + `docs/rust-migration/fixture-index.json` 登记路径/sha256。编码沿用 `scripts/rust-parity/core-fixture-codec.cjs` 特殊值（`$jsNumber` 表示 NaN/±Infinity/-0；`$jsUndefined`；`$jsMap`；`$jsThrow` 带精确 message）。录制脚本建议 `scripts/rust-parity/record-buy-point-fixtures.cjs`（由 JS oracle 直接产出 expected 全量 JSON；Rust 用 `compare.cjs` 严格比较，abs/rel ≤1e-9）。**每例须含** `id`、输入（rows/tokenMeta/options/answers 等）、expected（或 throw 类型+消息）、来源（单测行号/台账 case）。

**录制操作与注入约定（B9，必须按此实现 recorder，禁止触网/触库）**：
- `op` 枚举：`snapshot`（`buildBuyPointSnapshot`，返回 `buyDerived` 全键）、`mapper`（`buildBuyPointObservation`，可选 `chipGateEnabled` 内存 oracle）、`participantProfile`（§3.6 纯函数与/或服务 `_participantProfile` 桩）、`prepareGateLayer`（`BuyPointCheckService` 实例 + 注入）、`evaluateFactorBp`（prebuilt 或 prepare 产物 + 注入）、`gateLayerBp`（`resolveGateActivation`/`gateLayerBpPlan`/`decideGateLayer` 纯函数）、`anchorReconstruct`（manual anchors 重建 rows，见下）。`state_ref` 仅可选参考产物（`buy-point-state-builder`），**不作为任何验收项的 expected**。
- `prepareGateLayer` / `evaluateFactorBp` 录制须注入：`config.settleDelayMs:0`（跳过 waitIdle 与 sleep，分支确定；测 waitIdle 命中/超时单独一例设 `settleDelayMs:1` 并注入 `deps.waitIdle` 立即 resolve 或永挂，等待真实 1ms 后记录；须在 fixture 元数据注明使用真实计时器，或 recorder 进程只在测试作用域临时替换 `global.setTimeout` 按虚拟调度记录结果，不改仓库 JS，详见 #23）；`deps.pullTicks` 返回罐头 `{rows,anchorTickCount,capped,partial}`（或按 #23 故意缺省/null）；`deps.arbBotWallets = new Set(...)`（零 DB 注入路径；另设一例不注入、wrapper 用假 `_loadArbBotWallets`/stub 记录调用次数）；`deps.dbClient` 为假 client（记录 `from().insert()` 参数；**`persist:true` 的 `evaluateFactorBp` 录制必须用 stub dbClient，绝不接真 Supabase**）；`deps.now` 固定常数（`_now()` 唯一时间源；Jev 退役后无其它墙钟决策字段）；logger 收集消息文本。
- **默认 roster 固定**：除专用“默认加载 roster”用例外，所有 fixture 注入 `famousRoster: null`（显式缺省=null 路径）或固定小 Set；专用默认加载用例读取仓库 `config/rosters/famous-copy-wallets.json`（Node 实测 51 个钱包，文件 sha256=`7efe094251f9ccd0220ffd8dd8339f17a808dfb9acc051a0daee83675b52ce2a`），fixture 元数据记录文件 sha256 + 钱包数；Rust 测试注入同一文件内容或固定集合。禁止 recorder 隐式依赖 roster 文件当前版本。
- **非有限数与比较**：expected JSON 一律经 codec 编码；`compare.cjs` 必须支持 `$jsNumber` 的 NaN/±Infinity/-0 精确比较（NaN == NaN 视为一致、Infinity 符号一致；不得把 NaN 当差异或当 null）。字符串与数值不互转；缺失键 ≠ null。
- **共享输入去重**：fixture 文件可把大 `rows` 放 `inputs/*.json` 并引用；每例记录 `source`（单测名/行号/台账 case）。

**小 fixture 建议清单（每项至少 1 例，边界项多例）**：
1. `snapshot/rowsA`：18-tick 全键（76 键 + 嵌套）+ anchor/dtBase。来源 `_test_buy_point_lib` A（探针值见 §3.2.24）。**不要求 state 7 分区**（state builder 休眠参考，若 recorder 顺带记录标 `state_ref` 仅对照）。
2. `snapshot/empty`：空 rows/全 null meta。实测期望（default roster；另录 `famousRoster:null` 变体）：顶层 76 键；`activity` 28 键全 null；`chip` 为 `posHolderCount=0,buyersTotal=0` 其余 null（13 键）；顶层非 null 仅 `priceBuckets=[]`、`holdersNow=0`、`exactEqualBlockMaxWallets=0`、`exactEqualBlockClusters=[]`、`totalVolumeBnb=0`、`exitSellerCount60=0`；`famousTraces`（default roster 51 钱包）= `{wallets:[],lastSellDt:null,lastSellPriceBnb:null,lastSellVsLaunchPct:null,lastSellToAnchorSec:null,groupBuyBnb:0,groupBuyPct:null,famousFollowBnb:null,famousCohortMaxWallets:0,groupEntryAvgBnb:null,postEntryMinBnb:null,postSellTroughPct:null,groupSellBnb:0,groupSellPct:null,groupFirstBuyDt:null,groupFirstBuyRank:null,netSumBnb:0,presenceNetBnb:0,inCustodyCount:0,lowEntryN:0,fastFlipN:0,holdingN:0,fastFlipArmReady:false}`（`famousRoster:null` 时整段 null）；`launchPriceBnb/launchSquad/launchDefer/tokenAgeSec/spanSec=null`；`answerBuyPointQuestions` → `{answers:{},model:'factor@BPF3',usage:null}`；mapper `assessment={bucket:'neutral',prob:null,rule:'gates_passed'}`, 5 维全 null, `anchors` 146 键中 33 非 null=0（win30/60/120 各 9 个数值键=27 + holdersNow/exactEqualBlockMaxWallets/totalVolumeBnb/exitSellerCount60 + chip 嵌套 posHolderCount/buyersTotal）。
3. `snapshot/window-boundaries`：dt 恰 `tEnd-W`；`dt=null` 行；tEnd=null；链序 dt 倒退（Q-BP-02）。
4. `snapshot/outlier-dust-tok-supply`：全 outlier；price=0；tokMissing；supply 缺失；outlier 价格入 dump 不入 rel。
5. `snapshot/swings`：A fixture、同点峰优先（thr15）、浮点 `-19.999…`（thr20）、rise 前低路径（F2 rows79L：risePct 100/riseSec 120）、<2 可靠价。
6. `snapshot/window-family`：B 组（半开边界/伪钱包/router 双口径）；`win.maxBuyBnb`；`newBuyers` 首买 null dt；`top1*60` 舍入差。
7. `snapshot/burst-bundled`：burst5 tie/有序；bundledBlock router 剔除/多钱包胜出/无 BUY null。
8. `snapshot/stuffing`：A11 簇（8/7001/尘/同钱包/router）；7 钱包；无簇=0+[]；两个不同 router 地址同额（quirk 观察）。
9. `snapshot/dump`：A11 手算；观察窗 <10s；outlier；BP88 边界 120/119；BP85 主案 + 无序匹配/跨块回补；并列卖额。
10. `snapshot/phase`：F2 主夹具（首卖尘卖/占比/捆绑）；零像样卖 null；<4 行 null；**F2 postBundledBlock 原始值比较 quirk（§4 Q-BP-25：best 已 toFixed(4) 舍入、候选按原始 raw 比较，1.00004 被 1.00002 替换后输出后者舍入值 1）新增一行锁定**。
11. `snapshot/sell-pressure`：tokMissing；无正净；T230 四形状；净持仓全窗 vs 卖出 60s 窗。
12. `snapshot/holders-mcap`：rowsA；holdersDelta60；supply null；dt 缺失时序。
13. `snapshot/launch`：rowsA 旧口径；fourmeme/flap/null 平台；perToken P0（实测输入 `meta={platform:'fourmeme',launchPriceBnb:2e-9}`、三行 BUY 价 `[2e-9,3e-9,3.6e-9]` → `launchPriceBnb=2e-9,currentVsLaunchPct=80,athVsLaunchPct=80,minVsLaunchPct=50,curVsMinGapPct=30`）；首买低于常量地板；突破末位；高开票 famous 锚（A9b 形状五/六）；launchMinVsFloorPct；minVs 多轮回落/创新高。
14. `snapshot/tails-activity`：rowsA 尾段；tEnd null 全 null；`nearTail5BuySharePct` 全窗零买=0；activity 28 键键集锁。
15. `snapshot/chip-open-firstbuy`：rowsA chip；openSeg 截窗/span≤30；A/B 首买（先卖后买、无 BUY）；firstBuy 舍入 quirk。
16. `snapshot/oversell-arbbot`：V 段全分支；W 段全分支（含负份额、空集、未注入、清仓）。
17. `snapshot/famous`：A9/A9b 全部形状；X 段 follow 三形状；postSellTrough capped/null；roster null/固定注入集合/默认加载用例（元数据登记文件 sha256）/空命中；大小写钱包。
18. `snapshot/fam-burst`：A12 主案/早进/无静默/roster null/波尾截断/尘；A13 主案、边界 0.15、压箱 1.0、同块/同额合并、合并不足。
19. `snapshot/launch-squad-defer`：T 段 T1–T5；T2 U1–U7；Y1–Y7。
20. `mapper/answers-gates`：全门 neutral；各维度缺答/未知桶 throw（含精确文案）；空 probabilities / 空对象 / 非数值答案；平局（首键胜）；stuffing 7/8/0/null/'x'/Infinity（**全门 mapper 路径** eqW 经 `Number.isFinite`→非有限/字符串均 null→不命中；**service `stuffingOnly` 路径真值表单列于 #24**）；pattern 两桶；entry crash/malicious_dump/spike/normal_dip/flat；malicious_dump 豁免（tv 19.99/20/46.85、null、'x'、crash 不豁免、贴锚 obsBlocked 单/双 ratio 四种、dump 行缺席）；**`holder_concentration=strong` 默认 `CHIP_GATE_ENABLED=false` → neutral/gates_passed，开关 true oracle → poor/chip_gate**；activity low/ultra/burst 忽略且退役维度/质量题忽略；旧桶 throw；dA/dE 透传 146 锚。**非有限与 truthy 专项（P-nested 实测）**：嵌套 `dumpBlock/dump2Block/bundledBlock/burst5In120/phaseSplit` 用 `typeof==='number'` 只判类型，NaN/±Infinity **原样透传**（如 `dumpBlockBnb:5,dropPct:NaN,sellers:NaN,topSellerPct:Infinity,followBuyRatio:Infinity,followBuyBnb:-Infinity,secToAnchor:5` 全部保留；`bundledBlock` NaN/Infinity 同；`burst5In120`、`phaseSplit` 同）；标量 `_num/_winNum` finite 过滤（`totalVolumeBnb:NaN→null, exactEqualBlockMaxWallets:Infinity→null, currentVsLaunchPct:NaN→null, win30BuyBnb:NaN→null, win30BuyN:Infinity→null`）；`_choice` 非有限概率原样保留（`{fast_up:NaN,slow_up:0.5}`→`{bucket:'fast_up',prob:NaN}`，因为是严格 `>`，首键 NaN 仍胜；字符串概率 `'0.8'` 原样输出 prob 字符串）；空对象 `{}` → `TypeError: Cannot read properties of null (reading 'bucket')`（_record 精确消息与栈无关性）；`launchCovered` truthy 转换（0→0,1→1,''→0,'yes'→1,true→1,false→0,NaN→0,-1→1,null/undefined→null）。
    - **CHIP_GATE_ENABLED=true JS oracle 录制法（不修改仓库 JS）**：recorder 读 `src/market-analysis/buy-point-result-mapper.js` 源码，在内存把字面行 `const CHIP_GATE_ENABLED = false;` 替换为 `const CHIP_GATE_ENABLED = true;`（或等价的 `vm`/`Module._compile` 加载，`m.filename` 设原路径以保持相对 `require` 解析），断言副本导出 `CHIP_GATE_ENABLED===true`；对同一 answers+anchors 同时跑原模块与内存副本记录两态（例：answers `{market_pattern:{probabilities:{none:0.9}},entry_shape:{probabilities:{normal_dip:0.8}},holder_concentration:{probabilities:{strong:0.9}}}` + 空 anchors → 原模块 `{bucket:'neutral',prob:null,rule:'gates_passed'}`，副本 `{bucket:'poor',prob:0.9,rule:'chip_gate'}`）；fixture 元数据记录替换串 sha256，仓库源码保持不变。Rust 侧直接以参数/常量测试 true 分支，并断言前序门（stuffing/pattern/entry）优先于 chip。
21. `mapper/anchors-projection`：146 键精确键集+键序；用程序化 diff：`buyDerived` 的 76 顶层键递归展开 vs 146 锚输出映射表，生成“未投影键/嵌套字段”清单并与 §2.3 逐项断言（含 `bundledBlock.block`、`dumpBlock/dump2Block` 内未投影字段、`phaseSplit` 嵌套未投影字段、`madeHigh120`、`launchSquad/Defer`、`famousTraces`、`oversell*`、`arbBot*`、`maxBuyBnb`、chip 未投影、activity 未投影）；不写死手抄 146。
22. `state/builder`（**休眠参考，Lead 裁定不迁移/不验收；不设 Rust 必过 fixture**）：仅当 recorder 需要记录 JS 参考时标 `state_ref`；`_test_buy_point_lib` D 组/F 组题面文本断言移出 Rust 必对拍范围（见 §5 与 §7）。
23. `service/prepare-gate-layer`：B1/B2（ok、pullTicks_absent、ring_miss、ring_partial、insufficient_ticks、error、invalid_token）；**注入 `deps.arbBotWallets`（或 stub loader）并断言零 DB 调用**（无 `from()`）；`snapshot.cheatDerived` 与 `buildSnapshotFromRows` 逐位比较；anchorMs 透传；默认 `settleDelayMs:0` 确定分支；waitIdle 注入/超时分支**实现方式写明**：(a) 设 `settleDelayMs:1` 且 `deps.waitIdle` 分别为立即 resolve / 永挂，真实等待 ≤1ms；或 (b) 在 recorder 进程内测试作用域临时替换 `global.setTimeout` 为确定性虚拟调度器（不改仓库 JS），fixture 元数据注明方式；两条结果必须一致（分支只由谁先 resolve 决定）；`deps.now` 固定；stats 计数逐键。
24. `service/evaluate-factor-bp`：保真覆盖以下路径与真值表（全部用 stub `deps.dbClient`；`persist:false` 路径亦可用 stub 确认零调用；**绝不接真 Supabase**）：
    - **full 全门成功（clear/hit）**：`writeRow:false` 或 `persist:false` 时 `status:'assessed'`, `model:'factor@BPF3'`；**`stats.analyzed=1` 且 `stats.factorAnswered=1`**（不是 analyzed=0）；`eqWallets=0` → `neutral/gates_passed`；`eqWallets=8` → `poor/stuffing_gate`（两者 stats 同）；`persist:false` 另 `rowsWritten=0, persistSkipped=0`。
    - **full mapper_error**：构造 prebuilt `snapshot` 为普通对象加 getter `get buyDerived(){ throw new Error('...') }`——`answerBuyPointQuestions` 是常量投影不读 snapshot，`buildBuyPointObservation({}, snapshot.buyDerived)` 在求值实参时抛错被 L376 内层 catch 捕获 → `{status:'fail',reason:'mapper_error'}`，**`stats.factorAnswered=1, errors=1, analyzed=0`**，无 insert（`rowsWritten=0`）；Rust 用可注入 mapper 接缝或等价构造，断言同字段/计数。
    - **stuffingOnly**（`opts.stuffingOnly:true`，`snapshot.buyDerived.exactEqualBlockMaxWallets` 逐值；**均 `stats.analyzed=1, factorAnswered=0`**）：真值表——`+Infinity` → `{bucket:'poor',prob:null,rule:'stuffing_gate'}` 且带 `stuffingEqWallets:Infinity`（**命中拒**）；`-Infinity` → `neutral/policy_stuffing_only` + `stuffingEqWallets:-Infinity`；`NaN` → `neutral/policy_stuffing_only` + `stuffingEqWallets:NaN`；`8` → `poor/stuffing_gate` + `stuffingEqWallets:8`；`7` → `neutral/policy_stuffing_only` + `stuffingEqWallets:7`；`'8'` / `null` / `undefined` → `neutral/policy_stuffing_only` 且**无 `stuffingEqWallets` 键**（`eqW=null`）；全部分支 `status:'assessed'`, `policy:'stuffingOnly'`, dimensions/anchors/model/usage=null。
    - **写路径与统计**：`writeRow:true + persist:true` → 1 次 insert（stub 记录 row 参数；`deferWriteRow:true` 等 promise 完成，异步失败仅 warn 不改变返回 `status:'assessed'`）；`writeRow:false` → 0 insert；`writeRow:true + persist:false` → 0 insert 且 `persistSkipped=0`（调用点 L380 守卫先于 `_writeRow`）；**写失败（persist:true + stub insert 返回 `{error:{message}}`）→ `status:'assessed'`, `stats.analyzed=1, factorAnswered=1, writeFailed=1, rowsWritten=0, errors=0, persistSkipped=0`**。
    - **统计真值表**：

| 路径 | status | analyzed | factorAnswered | errors | writeFailed | rowsWritten | persistSkipped | insert 次数 |
|---|---|---|---|---|---|---|---|---|
| full clear/hit（writeRow=false 或 persist=false） | assessed | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| full clear/hit（persist=true, writeRow=true, stub 成功） | assessed | 1 | 1 | 0 | 0 | 1 | 0 | 1 |
| full writeFailed（persist=true, stub 返回 error） | assessed | 1 | 1 | 0 | 1 | 0 | 0 | 1 |
| mapper_error（任意 writeRow） | fail/mapper_error | 0 | 1 | 1 | 0 | 0 | 0 | 0 |
| stuffingOnly（任意 eqW） | assessed | 1 | 0 | 0 | 0 | 0 | 0 | 0 |

    participantProfile 在 unified 不产出。
25. `service/legacy-chain`：**已删除（Lead 裁定旧 `_chain`/非 unified `gateBuyPoint` 不实现、不验收；v1 包键 fail-fast 归 `richer-strategy` T2，见 §5/§8 Q10）**。不设 fixture。
26. `service/arbbot-participant`：FP5 预载恰一次、标签并集、分页 keyset、失败空集（用 stub client/注入 loader 记录调用；生产首次未注入时 await 语义由 `arbbot_preload` 单测覆盖）；participantProfile 灰度/回测门控/空 top/查表失败/分批 50——**T193 现行 v2 观察段保留迁移/验收**（默认关、不进门、不拦截，§3.6）；注意 unified 门层不调用它。
27. `participant-profile`：A1–A5、B1–B8；null/0/负数/空串边界；`_participantProfile` 空 top 早退形状 `{version:'PP1',selected:0,profiled:0}`（缺其余键）逐位锁定（Q-BP-12/§8 Q11）。
28. `gate-layer-bp`：B1–B5、C 段决策穷举（至少覆盖 BP 直通/全门/塞单/取数失败/前门去/not_reached）；门行形状与文案；stuffingOnly writeBpRow=false；prep fail → BP 行 `hit=false/blocked=false` + 决策 fail-closed 拒；`decideGateLayer` 与 `_test_gate_layer` C 基线转录。
29. `snapshot/dt-nan`（B1；R3 补全 canonical 输入）：全部例无 `tokenMeta.createdAt`（除 (f)），`tokenMeta={}`；所有行统一字段模板——第 i 行 `i=0,1,2`：`{trade_type:'buy', bnb_amount:<见下>, block_time:<见下>, tx_hash:'0x'+i, log_index:i, block_number:i+1, sender_address:<见下>, price_bnb:<见下>, token_amount:1}`；时间串 `t0='2026-11-05T00:00:00.000Z'`、`t1='2026-11-05T00:00:10.000Z'`、`t2='2026-11-05T00:00:20.000Z'`，坏串=`'bad'`；NaN 以 `$jsNumber` 编码。四例 canonical 实测输出（a/b/d/e；c 规则、f 附加例；全部由 recorder 用下列完整输入逐键生成 expected）：
    - (a) 单行：i0 `{bnb:0.1, block_time:'bad', wallet:'0xaa', px:1e-9}` → `dtBase='first_tick'`, `dt:[null]`, `tokenAgeSec=null`, `spanSec=null`, `secSinceAth=null`, `madeHigh120=null`, `currentVsAthPct=0`, `priceBuckets=[]`, `holdersDelta60=null`, `totalVolumeBnb=0.1`, `holdersNow=1`, `openSeg` 七键全 null, `firstBuyBnb=0.1/firstBuySharePct=100/firstBuyDtSec=null/firstBuyWallet='0xaa'`, `swingHighCount/swingLowCount/swingLastDir/swingMaxAmplPct` 全 null, `chg5/10/30=null`, `launchCovered=null/launchPriceBnb=null/launchSquad=null/launchDefer=null`, activity `nearTail5BuySharePct/nearTail5BuyN=null`, `win120.buyBnb=0/buyN=0/buySharePct=null`（坏行自身 dt=null，不出现 NaN）。
    - (b) 三行：i0 `{0.1,'bad','0xaa',1e-9}`；i1 `{0.2,t1,'0xbb',1.1e-9}`；i2 `{0.3,t2,'0xcc',1.2e-9}`（坏行 px=1e-9 ≤ 末行 1.2e-9，下列列值成立）→ `dtBase='first_tick'`, `dt:[null,NaN,NaN]`（中间/末行可解析但 `ms-NaN=NaN`）；`bpTEndOf=NaN`；`tokenAgeSec=NaN`、`spanSec=NaN`、`secSinceAth=NaN`、`madeHigh120=false`、`currentVsAthPct=0`；`priceBuckets=[{dt:NaN,price:1.1e-9},{dt:NaN,price:1.2e-9}]`；`win120` 全 0（`buySharePct:null`）；`totalVolumeBnb=0.6,holdersNow=3,holdersDelta60=1`；`openSeg={buyBnb:0,buyN:0,buySharePct:0,bigBuyN:0,bigBuyBnb:0,lateBuyBnb:null,lateTicksPerMin:null}`；`firstBuyBnb=0.1,firstBuySharePct=16.7,firstBuyDtSec=null,firstBuyWallet='0xaa'`；`swingHighCount=0,swingLowCount=0,swingLastDir=0,swingMaxAmplPct=null`；`chg5Pct=chg10Pct=chg30Pct=9.09`；`launchCovered=false,launchPriceBnb=null,launchSquad=null,launchDefer=null`；activity 尾部 `nearTail5BuySharePct=0,nearTail5BuyN=0`；mapper `assessment={bucket:'neutral',prob:null,rule:'gates_passed'}`。
    - (c) 规则：`dt = Number.isFinite(ms) && baseMs !== null ? round((ms-baseMs)/1000) : null`；当 baseMs=NaN（首行不可解析且无 createdAt）时 `baseMs !== null` 为真 → 可解析行得 NaN；坏行自身恒 dt=null；`bpTEndOf` NaN sticky 仅在首个非 null dt 为 NaN 时锁死（后续有限 dt 用 `>` 不覆盖）；`bpInWin` NaN 恒 false；`spanSec` 只按 `dts.length>=2` 计算（dts 过滤 null/undefined，不过滤 NaN）。**`priceArc` 遍历全部非 outlier/非 null 价格且不过滤 `dt=null` 行，`secSinceAth/madeHigh120` 取最大价行的 `athDt`；故坏行 `price_bnb` 会改变这两个值**（如 (b) 坏行 px>1.2e-9 → ath 落坏行 → `secSinceAth=null,madeHigh120=null`）。
    - (d) 两行：i0 `{0.1,t0,'0xaa',1e-9}`；i1 `{0.2,'bad','0xbb',1e-9}`（坏行 px=1e-9）→ `dtBase='first_tick'`, `dt:[0,null]`；`tokenAgeSec=0`、`spanSec=null`、**`secSinceAth=0`、`madeHigh120=true`**、`currentVsAthPct=0`、`priceBuckets=[]`、`holdersDelta60=2`、`totalVolumeBnb=0.3`、`holdersNow=2`、`openSeg={buyBnb:0.1,buyN:1,buySharePct:100,bigBuyN:0,bigBuyBnb:0,lateBuyBnb:null,lateTicksPerMin:null}`、`firstBuySharePct=33.3`、`win120.buyBnb=0.1/buyN=1/buySharePct=100`、`launchCovered=true,launchPriceBnb=1e-9,launchSquad={waveWallets:1,domPct:0},launchDefer={bigBuyBnb:0,sinceFirstTradeSec:0,minVsFloorPct:null,firstWaveCleared:false,laterHolders:0,famBlockPct:0}`、尾部 `nearTail5BuySharePct=33.3,nearTail5BuyN=1`（若坏行 px>1e-9 则 sec/made 变 null，输入不同例另录）。
    - (e) 三行：i0 `{0.1,'bad','0xaa',1e-9}`；i1 `{0.2,t1,'0xbb',1.1e-9}`；i2 `{0.3,'bad','0xcc',1e-9}` → `dtBase='first_tick'`, `dt:[null,NaN,null]`；`bpTEndOf=NaN`、`tokenAgeSec=NaN`、`spanSec=null`（dts=[NaN] 长度<2）、**`secSinceAth=NaN`、`madeHigh120=false`、`currentVsAthPct=-9.09`**、`priceBuckets=[]`、`holdersDelta60=2`、`totalVolumeBnb=0.6`、`holdersNow=3`、`openSeg` 全 0（late 两键 null）、`firstBuySharePct=16.7`、`win120` 全 0、`launchCovered=false`、尾部 `nearTail5BuySharePct=0,nearTail5BuyN=0`。
    - (f) 附加例（createdAt 有限）：`tokenMeta={createdAt:'2026-11-05T00:00:00.000Z'}`；两行 i0 `{0.1,'bad','0xaa',1e-9}`、i1 `{0.2,t1,'0xbb',1.1e-9}` → `dtBase='created'`, `dt:[null,10]`, `tokenAgeSec=10`, `spanSec=null`, `secSinceAth=0`, `madeHigh120=true`, `currentVsAthPct=0`, `launchCovered=true`, `priceBuckets=[]`, `holdersDelta60=2`, `totalVolumeBnb=0.3`, `holdersNow=2`, `chg5/10/30=null`；另加 `tokenAgeSec` 为 NaN 时在 Rust 侧不得序列化为 null（`$jsNumber` 精确比较）。

**大 fixture（182，不进 git，登记 `fixture-index.json.largeFixtures`）**：
- `scripts/buy-point/data/manual-anchors.json`（**95,357 bytes；87 锚**；version 1，case BP13）。实测统计：kind `tick 10 / ladder 16 / set 38 / signal 22 / trade 1`；expect.bucket `neutral 28 / poor 55 / good 3 / null 1`；79 锚带 `model` 快照（bucket/prob/rule/run/questionVersion）；`questionVersion` 分布跨 BP12~BP69：`BP13 18 / BP15 29 / BP14 1 / 'BP12（生产）' 1 / BP17 6 / BP22 3 / BP23 1 / BP26 2 / BP27 1 / BP28 1 / BP31 3 / BP32 1 / BP35 1 / BP36 3 / BP37 1 / BP38 1 / BP39 4 / BP69 2`（**不得按 model.questionVersion=BP69 过滤**；BP69 仅 BPA-086/087）；**3 锚带 `expect.entryShape`**：BPA-085 `{bucket:'neutral',entryShape:'normal_dip'}`（无 model 快照）、BPA-086 `{bucket:'poor',entryShape:'malicious_dump'}`、BPA-087 `{bucket:null,entryShape:'normal_dip'}`。
  对拍用法（逐锚重建 `rows`，规则按 kind）：
  - **`kind=signal`**：优先 `locator.anchorTickCount ?? setPoint.anchorTickCount`，并校验 set 点存在；**定位器覆盖规则实测**：21 个非 mark signal 锚中 19 个 locator 与 set 点一致，2 个不一致——BPA-073（locator 26，set 点 BP-S064 为 13）、BPA-079（locator 102，set 点 BP-S054 为 28），**取 locator 的 26/102**（以 locator 为准是点位上沿锚，set 点记录的是旧构建值）；BPA-045 为 mark 锚：locator `{set:'bp-2026-11-05-v73-trades-signals#mark', pointId:null, legId:'buy_5_6', legName:'v1-t6 首触发（tick3/70，vsFirst +10.1%）, triggeredAt:'2026-11-05T08:16:17Z'}`，其 marks 记录在同名 set 文件 `scripts/buy-point/sets/bp-2026-11-05-v73-trades-signals.json` 的 `marks` 对象（token `0xeefe…` 首条 `{at:'2026-11-05T08:16:17.01+00:00',legId:'buy_5_6',leg:'t6',triggerNo:1,tickNo:3,totalTicks:70,priceBnb:5.983650613e-9,vsFirstPct:10.1,exec:'failed',reason:'bp_gate_insufficient_ticks'}`），`anchorTickCount=tickNo=3`；其 ticks 文件 `sets/bp-2026-11-06-v73-signals-ticks/0xeefe9f2fcb5453d4d08f62c8b8a07b798b384444.json` 共 70 行，`count(block_time <= triggeredAt)=3` 已核对。
  - **`kind=set`**：set 文件对应 point **38/38 均有 `anchorTickCount`**；**38 个 set 锚的 `locator` 均无 `anchorTickCount` 键**（实测 with key=0），故一律走 fallback 取 set point 的 `anchorTickCount`；ticks 文件 `sliceAsOf` 截到 anchor。
  - **`kind=tick`**：优先 `locator.seqNo`；**BPA-007 `seqNo:null`**（唯一 null 锚）→ 用 `blockNumber=131763639 + logIndex=15` 在 rows 中匹配（校验 `blockTime='2026-11-05T05:49:33Z'`、`txPrefix='0x2d3e3b0fd5'`、`priceBnb=9.370517807575567e-9`），anchorTickCount=**含匹配行的行数（= 匹配行 1-based 序号；sliceAsOf 含锚）**，由 recorder 实测记录；其余 tick 锚用 `locator.tickId` 或 blockNumber+logIndex 定位并校验字段一致。
  - **`kind=ladder`**：用 `locator.set` + `pointId`（或 `ladder.rowIndexOfToken`）取 set 文件 point；按 `triggeredAt/rowBlockTime` 截断（如 `bp-2026-11-06-v73-ladder` BP-L034 `legId:t1, triggeredAt:2026-11-05T05:48:33Z`），从 ticks 文件重建并校验定位行 `blockTime≈triggeredAt`。
  - **`kind=trade`（1 锚）**：按 locator 的 trades/set 指针取成交时刻与 token ticks 截窗（见 `scripts/buy-point/run.mjs` 的 trades 源口径），recorder 记录 anchorTickCount 与定位字段；manifest 记入 `anchor-reconstruction.json` 供复盘。
  - 用 JS oracle 录制每锚的 snapshot（`buyDerived` 全键）与（若重建 answers 可得）mapper 观测；Rust 对拍 snapshot 全键与固定 key 集合。`expect.bucket` 是人工裁定（含 3 个 good 历史桶），**不直接作为 mapper 输出 oracle**（BPF3 不产 good）；作为人工一致性报告（固定表输出 agreement，不判 pass/fail）；带 `model` 的锚可校验模型记录快照字段（如 `questionVersion` 分布）与旧答案兼容（若提供 answers）。锚的 ticks 需 DB 拉取（单条/小结果可在 182 导出为 per-anchor rows JSON 大 fixture；或按 set 分组复用 `sets/*-ticks/`）。
- `scripts/buy-point/sets/*.json`（**git 跟踪 16 个文件**：13 个 points set = `bp-2026-11-03-live4`、`bp-2026-11-05-live3-t6gate`、`bp-2026-11-05-live3-trades`、`bp-2026-11-05-v73-trades`、`bp-2026-11-06-v73-ladder`、`bp-2026-11-06-v73-signals`、`bp-t029-signals`、`bp-t034-signals`、`bp-t035-signals`、`btv103-r2-trades`、`btv104-trades`、`btv109-trades`、`btv111-trades` + 1 marks 文件 `bp-2026-11-05-v73-trades-signals.json`（`marks` 对象，BPA-045 用）+ 2 metadata/context `btv104-trades-context.json`、`kol-study-pool.json`；另 `epr-absorption-hits.json` 为 untracked 41-point 研究产物不入库）+ `scripts/buy-point/sets/*-ticks/`（被 `.gitignore` 排除，182 保存；约 7.9M sets + 大 ticks）。可用 `run.mjs --dry` 等价 Rust 子命令对拍：每个 point 的 `anchorTickCount`、`snapshot.buyDerived`、`anchors`、`codeFactors`（`judgeMaliciousDump/judgeCrashNumeric` 属 FP spec，可合录但非 BP 门链）；`state` 仅可选 `state_ref`。
- `scripts/buy-point/data/bp-run-*.json`（历史运行存档/prompts，8.7M 含 prompts）：**休眠参考，不作 Rust 验收语料**；如需关键样本仅作历史对照并标 `state_ref`。

**差分 fuzz 点（QA/研发）**：
- 随机 rows（1..200 行，固定 seed 并写入 fixture 元数据）：随机字段缺失/类型/outlier/block 重复或 null/非字符串 trade_type/dt 逆序/价格 0/极小/极大/浮点边界；**显式含不可解析 `block_time`（非法字符串/`null`/缺字段）**、**首行不可解析**、**NaN/±Infinity/非数值的 `bnb_amount`/`price_bnb`/`token_amount`/supply**、**NaN/Infinity dt**；对比 JS↔Rust 全 snapshot JSON（含 NaN 编码）。
- 随机 answers：随机维度 presence/概率（含 tie/空对象/未知桶/非数值/**NaN/±Infinity 概率/字符串概率/多键含非有限**）；锁定 throw 行为与消息。
- 随机 anchors：**标量 NaN/±Infinity**、**嵌套 dumpBlock/dump2Block/bundledBlock/burst5In120/phaseSplit 字段 NaN/±Infinity/字符串/null/缺键**、`launchCovered` 真值/假值/非布尔/undefined、`holder_concentration=strong` 开关两态、`stuffing` eqW NaN/Infinity/字符串；随机组合验证标量 finite 过滤 vs 嵌套透传差异。
- 随机 policy 集合（activation）：`resolveGateActivation`/`gateUsage`/`gateLayerBpPlan`、门行三元组不变式 `pass === !gates.some(blocked)` 或 BP 数据类拒例外（同 `_test_gate_layer` C）；覆盖 29 个 pointType 的 undefined/skip/stuffingOnly/full 组合与 18 inactive。
- `toFixed` 半入边界用 `richer-core` jsnum 随机位型 fuzz 交叉验证所有 `+x.toFixed(n)` 字段（含 phaseSplit/anchors 舍入）；`$jsNumber` 比较在 fuzz 中必须启用。

---

## 7. 验收清单

1. **纯函数对拍**：BP-1..8 + BP-10（常量/BPF3 投影）单测 + 上述小 fixture 全绿；`compare.cjs` 非浮点逐位（含 NaN/Infinity/缺失≠null）、浮点 ≤1e-9；`toFixed` 依赖 jsnum 已过 tie/大数闸门。
2. **键集/导出锁**：`buyDerived` 76 键、`activity` 28 键、`win[W]` 11 键、`anchors` 146 键、mapper 15 导出、snapshot 17 导出（5 函数 + 12 常量）、service 2 导出（`BuyPointCheckService` 与 `BUY_POINT_CHECK_DEFAULTS`；prototype 25 个方法 + constructor = 26 名字，不含状态机已删方法）、participant-profile 5 导出逐项一致；`_test_buy_point_lib` 的退役导出绝迹断言（`FAMOUS_DOMINATION_LEVELS` 等 9+3 常量不存在）同样满足。**state-builder 导出（2）不要求**（休眠参考，不实现）。
3. **门链参数化**：`CHIP_GATE_ENABLED` 作为可配置常量/参数验证 true 分支（holder strong → `poor/chip_gate`，P-nested 实测 prob 0.9）与 false 默认（neutral/gates_passed）；fixture #20 由内存 oracle 录制（不改仓库 JS），Rust 直接参数化并对锁两态；`ENTRY_GATE_POOR_BUCKETS`/`PATTERN_GATE_POOR_BUCKETS` 全桶穷举；`NORMAL_ENTRY_LAUNCH_PCT` 导出但不参与决策；`activity_level` 答案忽略。
4. **BPF3 现行链路**：空 answers 下仅塞单门可拒；`stuffingOnly` 路径 rule 区分 `policy_stuffing_only`/`stuffing_gate`（**eqW 真值表：+Infinity 命中 poor/stuffing_gate + `stuffingEqWallets:Infinity`；-Infinity/NaN 不命中但键带原值；'8'/null/undefined 退 null 无键；mapper 全门路径则 finite 过滤、±Infinity/NaN→null 不命中**）；`writeBpRow` 仅 full+reached+prepOk；回测 `persist:false` 零写且 **`persistSkipped=0`**（调用点守卫先于 `_writeRow`）；`writeRow:false` 零写；`deferWriteRow` 异步且不阻塞结果；`_version='BPF3'`；stats 各路径计数（full clear/ hit、stuffingOnly、mapper_error、writeFailed）逐项锁定；`mapper_error` 返回 `{status:'fail',reason:'mapper_error'}` 且无落行。
5. **service 零 DB 断言（与 `factor-checks.md`/`cheat-analysis.md` 对齐）**：`prepareGateLayer` + `evaluateFactorBp` 在注入 `pullTicks`/`arbBotWallets`/stub `dbClient`/logger 后零 DB 调用（无 `.from()`）；**未注入时生产首次 `_loadArbBotWallets()` await 语义照 JS**（单独用 stub loader 测恰一次预载/分页/失败空集），统一门层不新增信号路径 DB；`pullTicks` 缺失/空/partial/不足四短路；`ring_partial` D4 拒；`_loadCreateMeta` 不进 prepare（其错误缓存属旧 Jev 链，不迁）。
6. **状态机/故障方向**：prepare/evaluate 各失败路径结果形状与 stats；旧 `gateBuyPoint`/`_chain` **不实现、不测**；`evaluateFactorPreBuy` prebuilt 接缝与旧入口结论一致（FP 判据由 FP spec 验）；`factor-responders` 的 crash/malicious_dump/crash_numeric 数值判序函数归 `factor-checks.md` 全量迁移，不在 BP 模块重复实现也不挂回 FP/BP 链；mapper 仍保留历史答案桶解析（`ENTRY_GATE_POOR_BUCKETS`）用于旧档重放。
7. **inactive pointType / policy 覆盖（用户裁定全量）**：
   - 矩阵 29 pointType 全量策略路由测试：`resolveGateActivation` 对每个类型 policy 产出（含 18 个 inactive 类型；`strongbacker_solo_dance`/`unfired_low_activity`/`normal` 缺省 undefined→`full`，`quiet_hold_low_turnover`→`skip`，其余 25→`stuffingOnly`）；矩阵 `gateArms.codes` 不含 `arb_bot_holdings`/`oversell_residual`（仅 `policyMissingFromGateArms` 8 名单有）。
   - 临时激活 inactive 类型（测试配置）跑门层：`full` 类型走 BPF3 全门（塞单+落行）、`stuffingOnly` 只评塞单且不落行、`skip` 不调用 BP/不出门行。
   - `CHIP_GATE_ENABLED` 临时 true 对拍（#20 oracle）；**v1 `buyPointCheck` 包键/旧路径 fail-fast 由 `richer-strategy` module_registry 的 Rust 单测验证（错误码/文案按 `point-type-routing.md`），不对 JS 跑对拍**；本 crate 不加载 Jev/题集/prompt。
8. **门层契约（归 `factor-checks.md` §4 拥有，本文件交叉引用）**：BP 门行形状/`value` 文案（prep 三态）/`hit/activated/blocked/code`；`sections.buyPoint` 各状态形状；`gateLayer.bp` 计划与 `decideGateLayer` 穷举对拍（沿用 `_test_gate_layer` C 的基线转录）；prep 失败行 `hit=false/blocked=false` 且决策仍 fail-closed 拒；`afReject`/`cheatSkippedByAf` 公式要求 `status==='assessed'`（见 §3.7）；六段 metadata 写入顺序/内容。
9. **观察段**：`participant-profile.js`（PP1 v2）保留迁移/验收：默认关零调用；`enabled:true && persist:true` 时 topN/批次/聚合形状与失败段；回测 persist:false 跳过；空 top 早退形状逐位；FP/BP 门零消费源码检查（Rust 层无引用）；unified 门层不调用 `_participantProfile`。
10. **文档/版本审计**：`answerBuyPointQuestions` model 字符串 `factor@BPF3`、`answers={}`、`usage=null`；`BUY_POINT_FACTOR_VERSION` 与 `question_version='BPF3'`；`BUY_POINT_QUESTIONS_VERSION='BP69'` 仅历史常量/记录兼容，不参与运行；v1 启动 fail-fast 归 strategy 层；`strategyResolved` 相关字段由引擎/strategy 侧按 `point-type-routing.md` 输出。
11. **基线测试映射**：`_test_buy_point_lib`（588）、`_test_buy_point_check_service`（43）、`_test_participant_profile`（19）、`_test_factor_responders`（136）、`_test_gate_layer`（120）中**非休眠部分**的每个断言都能在 Rust 侧找到等价单测/fixture；`_test_buy_point_lib` 的 D 组（state builder）/F 组（题面文本/清洗）与目录/脚本类断言移出 Rust 必过范围；已知基线红（prior_buyers_gone_arm 30/5、factor_gate_categories 124/6）不阻塞 BP 验收但须在 Q&A 报告说明。
12. **建议 Rust 单测名**：`buy_point_primitives`、`buy_point_snapshot_a_fixture`、`buy_point_snapshot_windows`、`buy_point_snapshot_dump_stuffing`、`buy_point_snapshot_launch`、`buy_point_snapshot_famous_burst`、`buy_point_snapshot_dt_nan`、`buy_point_mapper_gates`、`buy_point_mapper_anchors`、`buy_point_responder_constants`、`buy_point_service_prepare`、`buy_point_service_evaluate_factor_bp`、`buy_point_service_arbbot_participant`、`buy_point_participant_profile`、`buy_point_gate_layer_seam`、`buy_point_manual_anchors_parity`（大 fixture 需 182）。
13. **跨 spec 对齐**：`scripts/buy-point/*` 工具归 `analysis-tools.md` §2.2（M3-T2，`richer-cli`）；`module-registry`/v1 fail-fast 归 `point-type-routing.md`/`richer-strategy` T2；`gate-layer`/`prepareGateLayer`/`factor-responders`/保留 judges 归 `factor-checks.md` §4；gate-layer 的“零 DB”精确边界以本文件/§3.5.2/§8 Q6 与 `cheat-analysis.md` 同款表述为准：预载/注入完成后信号路径零 DB，`arbBot` 首次未预载按 JS 语义 await。**注记（Lead/该 spec r2 同步）**：`factor-checks.md` L981 仍有“全程零 DB `from()` 调用”旧措辞，已报 Lead 由该 spec r2 同步，此处不修改它文件。

---

## 8. 裁定记录与残余问题（原 OPEN-QUESTION；Q1–Q12 状态）

1. **ledger 归属（待 Lead/PM 登记，已明确不阻塞）**：`BuyPointCheckService.js`/`buy-point-state-builder.js`/`buy-point-result-mapper.js`/`participant-profile.js` 未列入 `analysis.snapshots-tpa` 的 `js` 列表；Lead 已说明缺条目由 Lead/PM 后补，建议新增 `analysis.buy-point`（crate=`richer-analysis`）。本 spec 按全量覆盖统计；登记动作不在本文件范围。
2. **门链现行状态 vs 任务卡/旧文档（已裁定）**：以现行代码为准（Lead 裁定）：5 维（无 `activity_level`）、activity 门与 position 门已删（`gateArms=[]`；`NORMAL_ENTRY_LAUNCH_PCT=28.5` 仅导出不决策）、chip 门停用可参数化复活、BPF3 空答案下仅塞单门生效。Rust 按「保留可复活 mapper 分支/常量 + BPF3 默认」验收，不按旧描述恢复已删门。
3. **crash / malicious_dump 去向与矩阵漂移（已裁定）**：`judgeMaliciousDump`/`judgeCrashNumeric`/`judgeCrashForm` 及纯函数由 `factor-checks.md` 完整迁移（retained_judges），**不挂回 `evaluateFactorPreBuy` 链、不在 BP 模块重复实现**；BP mapper 保留旧答案桶解析分支供历史重放。矩阵 `gateArms.codes` 实测不含 `arb_bot_holdings`/`oversell_residual`（仅 `policyMissingFromGateArms` 8 名单留引用缺失记录）；以当前代码/矩阵为准，旧 policy 名视为历史无效项，清理/登记属 factor-gates 范围。
4. **state-builder / 题面文本迁移深度（已裁定）**：Jev v1/LLM/prompt **不迁移、不验收**；`buy-point-state-builder.js` 与题面文本常量不实现（state_builder 切片不设、fixture #22 取消）；Rust 只保留 `answerBuyPointQuestions` BPF3 投影、版本/桶域常量。`_test_buy_point_lib` D/F 组与题面文本断言移出 Rust 必对拍。
5. **state [判定指引] 与 mapper 不一致（已裁定）**：随 Q4 关闭（v1 不迁，文本不再固化；若将来复活 v1 另行立项并 bump 题集版本）。
6. **`prepareGateLayer` 零 DB 读与 arbBot 预载（已裁定）**：`prepareGateLayer` 自身无 DB；唯一潜在 DB 是第 11 步 `await this._loadArbBotWallets()`（未注入/未预热时）。契约：预载/注入完成后信号路径零 DB；测试一律注入 `deps.arbBotWallets` Set 或 stub 后断言 `from()` 0 调用；**生产首次未预载完成时 await 那次 loader/DB 查询照 JS 语义**（与 cheat-analysis 一致；factor-checks L981 旧“全程零 DB”措辞待该 spec r2 同步，Lead/PM 对齐）。`arb_bot_holdings` 臂虽已删，快照键/预载路径保留以位一致（Lead 裁定）；Rust 构造可注入 `Option<HashSet<String>>`，未注入时生产首次 load 同 JS；不新增信号路径 DB。
7. **`dt=NaN` quirk（Q-BP-14）与 `pullTicks` anchorTickCount 未校验（Q-BP-15）（已裁定）**：**逐位复刻，不登记 divergence**：坏行自身 `dt=null`；当首行不可解析导致 `baseMs=NaN` 时后续可解析行 `dt=NaN`，`bpTEndOf` 可返 NaN，`bpInWin(NaN)` 恒 false 但 NaN 行仍进入 holdersDelta60/openSeg/firstBuy 等其它循环（见 §3.1/§4 Q-BP-14/15 与 fixture #29）；`pullTicks` 返回的 `anchorTickCount` 原样使用不做行数一致性校验（JS 语义）。
8. **mapper anchors 投影缺口（已裁定）**：严格保持 146 键，不补齐；新增键只进 `buyDerived`/内部 digest。`bundledBlock.block`、dump/phaseSplit 嵌套未投影字段等清单见 §2.3/§4 Q-BP-21 与 fixture #21 程序化 diff。
9. **route/工具链范围（已裁定）**：`scripts/buy-point/{lib.mjs,build-set.mjs,run.mjs,mine-ladder.mjs,build-set-signals.cjs}` 的 DB 拉取/CLI 归 `docs/rust-migration/specs/tools/analysis-tools.md` §2.2（M3-T2，`richer-cli`）；本 spec 只引用其契约与数据资产（`manual-anchors.json`、16 个跟踪 set 文件、182 大 fixture 导出/sha256 登记），不在 BP crate 内实现工具 CLI。
10. **旧路径实现边界（已裁定）**：`gateBuyPoint`/`_chain`（含 factorMode `gateBuyPoint`）/`_bpGateEvaluate`/`_runJev`/`_ensureLlm`/`_shadowAudit`/`_pullTicksDb`/`_loadCreateMeta`（Jev 路径）在 Rust **均不实现**；v1/混代 `buyPointCheck` 包键由 `richer-strategy::module_registry` 启动 fail-fast，错误码/文案归策略层（`point-type-routing.md` §0.4 B4 同裁）；BP crate 仅实现 unified 链；`richer-strategy` 用 Rust 单测验证 fail-fast，不对 JS 跑对拍。
11. **participantProfile 早退形状与位置（已裁定）**：`_participantProfile` 空 top 返回 `{version:'PP1',selected:0,profiled:0}`（缺其余键）；**逐位复刻，fixture #27 锁定**。统一门层不调用 participantProfile（现 JS 不调用），Rust 不补；T193 v2 观察段保留迁移/验收（默认关、不进门、persist=false 跳过）。
12. **基线红（已裁定）**：`_test_prior_buyers_gone_arm`（30/5）、`_test_factor_gate_categories`（124/6）属其它模块/页面文案过期，BP 验收范围外；由对应模块任务修复或按原流程留档，本 spec 仅报告，不改测试/页面。
