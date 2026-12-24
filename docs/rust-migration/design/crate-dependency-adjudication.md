# richer-fa 跨模块依赖归属裁定（M1-T4 前置）

- 任务：rm-js-archaeologist（Lead 裁定草案）——M1-T4a spec 的前置依赖归属
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 核对方式：从 `src/services/FourMemeFactorAggregator.js` 的 `require(` 静态图出发逐层展开（`fs`/`path`/`crypto`/`events` 为 Node 内建），并对照 `docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md` §2.4/§11、`docs/rust-migration/gates/qa-m1-spec-review-T1-T3.md` §2.2.1 与 `src/` 下游引用。
- 基线核对：`git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis src/trading-engine/TrendDetector.js src/trading-engine/HolderTrendDetector.js src/trading-engine/core/burst-cooldown-exit.js src/trading-engine/pre-check/aggregator-routers.js src/strategies/ConditionEvaluator.js` 为空；工作区这些文件干净。下文行号即基线行号。
- 范围：只读分析，不改 JS / 不改其它 spec / 不 commit。

---

## 0. Lead 裁定默认（本文件据此给结论）

1. **FA 所有直接依赖必须在 M1-T4 实现前或同步就位**；不得把 M1 需要编译/对拍的依赖留到 M3 现补。
2. **不改变任何业务语义**：只读模块、常量模块与算法模块同样迁移；`active:false` / 停用服务默认投影不得删键。
3. **`richer-fa` 只允许依赖 `richer-core`**（零 DB、零网络、时钟入参）。FA 与 `richer-analysis` / `richer-strategy` 之间不得有依赖边，从结构上排除循环。
4. **单一真相源、不允许复制语义**：同一个常量/纯函数只能有一份实现，另一侧通过依赖引用或极小适配器（字段名转换）复用。
5. 复杂模块允许「拆常量/拆纯函数 + 其余留原里程碑」，但拆分必须等价且两侧都改为引用共享实现，不得各自维护一份数值。
6. 跨 crate 依赖图必须无环；发现既有模块归属会形成环时，在本文 §3 给出修正方案，由 Lead 签字后同步 `ledger.json` / `test-matrix.json`。

---

## 1. FA require 图（直接 / 间接 / 非模块数据）

### 1.1 直接 `require`（`src/services/FourMemeFactorAggregator.js` L76–103、L11980）

| # | JS 模块 | 引用行 | FA 实际使用的导出 |
|---|---:|---|---|
| D1 | `src/trading-engine/TrendDetector.js` | L80 | `TrendDetector` 类（构造 L1562–1570 + T4c 趋势键内部调 `_calculateCV`/`_confirmDirection`/`_calculateTrendStrength`） |
| D2 | `src/trading-engine/HolderTrendDetector.js` | L81 | `HolderTrendDetector` 类（构造 L1571–1578 + T4c holderTrend 键） |
| D3 | `src/trading-engine/pre-check/aggregator-routers.js` | L84 | `AGGREGATOR_ROUTER_ADDRS`（9 址 Set）、`GMGN_ROUTER_ADDR` |
| D4 | `src/market-analysis/cheat-grade.js` | L86 | **仅** `CHEAT_LEVEL_SCORES`（T4h 投影映射） |
| D5 | `src/market-analysis/launch-price.js` | L87 | `resolveLaunchPriceBnb`、`floorLaunchPriceBnb`、`fitFlapP0Bnb`（`FOURMEME/FLAP_LAUNCH_PRICE_BNB` 由 T4a 的 `_perTokenLaunch` 间接经 `resolve` 使用） |
| D6 | `src/trading-engine/core/burst-cooldown-exit.js` | L88 | `BURST_COOLDOWN_DEFAULTS`、`BURST_CREW_RING_MAX`、`buildBurstCooldownView`（T4f/T4b） |
| D7 | `src/market-analysis/buy-point-snapshot.js` | L92 | `detectSwings`——**实际未被调用**（仅注释/历史引用；FA 用同文件私有 `_detectSwingsOnArr` L671 逐字等价实现，`{ts,price}` 字段版）。Rust 不应把整个 1885 行模块拖入 FA |
| D8 | `src/market-analysis/sell-point-type-router.js` | L95 | **仅** `SELL_CAP_LINES.megaCapBnb`（=40 → `_MEGA_CAP_MCAP_BNB`） |
| D9 | `src/market-analysis/mm-shape-monitor.js` | L98 | `isMmShapeAliveLoose`、`isMmShapeAliveStrict`（T4g） |
| D10 | `src/market-analysis/entry-small-sell-bundle-exit.js` | L100–103 | `ENTRY_SMALL_SELL_BUNDLE`、`ENTRY_SMALL_SELL_BUNDLE_LOOSE05`（T4d/T4e/T4f） |
| D11 | `src/market-analysis/holder-concentration-factor.js` | L11980（build 内 lazy `require`） | `judgeHolderConcentration`（T4h `bpHolderConcentration`） |
| D12 | Node 内建 `events` | L76 | `EventEmitter`（`emit('factorsUpdated', …)`） |
| D13 | Node 内建 `fs` / `path` | L77–78 + loader 内部 | `_loadFlapP0Cache`（mkdirSync/readFileSync/appendFileSync）、9 个名单文件 loader 的读文件（共 9 份 JSON 文件；`famous-copy-wallets.json` 被 `loadFamousCopyWallets`/`loadFamousBehaviorGroups` 两个 loader 复用；`loadSybilClusters` 合并 `sybil-clusters.json`+`sybil-clusters-manual.json`） |
| D14 | Node 内建 `crypto` | L79 | `_fitFlapP0` 缓存键 `sha1('flap-fit-v1|' + …)` |
| D15 | 名单数据（文件 / DB） | loader L1806–2402 | **9 个文件 JSON loader / 9 份 JSON 文件**（copy-wallet-roster、famous-copy-wallets、famousBehaviorGroups 复用 famous-copy、notorious-wallets、smartmoney-accum、machine-wallets、gmgn-profiled-wallets、sybil-clusters+sybil-clusters-manual、cheat-crew-wallets）+ **2 个 DB loader**（`loadSmartBotWallets`/`loadSniperWallets`，表 `wallets`）；`set*ForTest` 注入面（§2 #20 细化） |

### 1.2 间接 `require`（静态图展开）

| # | JS 模块 | 引入路径 | FA 是否实际调用 |
|---|---|---|---|
| I1 | `src/market-analysis/cheat-result-mapper.js` | D4 `cheat-grade.js` L315 | 否（只随模块加载；FA 只用 `CHEAT_LEVEL_SCORES` 常量） |
| I2 | `src/market-analysis/act-stage.js` | D4 L316；`stall-restart.js` L41 | 否 |
| I3 | `src/market-analysis/cheat-snapshot.js` | D7 `buy-point-snapshot.js` L28 | 否（FA 未调用 buy-point-snapshot 任何函数） |
| I4 | `src/market-analysis/stall-restart.js` | I3 `cheat-snapshot.js` L28 | 否 |
| I5 | `src/market-analysis/market-maker-types.js` | D8 L99；D9 L32 | 否（`isMmShapeAliveLoose/Strict` 不读 `MARKET_MAKER_BUY_TYPES`，只有 `isMmShapeExemptBuyType`/`isMmDownsideExitLeg` 读——FA 不调这两个） |
| I6 | `src/strategies/ConditionEvaluator.js` | D8 L98 | 否（sell-point-type-router 的注册表校验用） |
| I7 | `config/rosters/famous-copy-wallets.json` | I3 `cheat-snapshot.js` L303（`loadFamousRoster` 内 lazy） | 否（FA 自己的 loader 读同名文件但走自己的实现） |

### 1.3 QA 报告点名但需要澄清的模块

| 模块 | 与 FA 的关系 | 结论 |
|---|---|---|
| `src/market-analysis/profit-lock-exit.js` | **不在 FA require 图**；被 `sell-gate-layer.js` L111、`stall-sell-leg.js` L22 引用（二者不是 FA 依赖） | 不属 M1-FA 前置；归 M3（见 §2） |
| `src/trading-engine/core/FactorBuilder.js` | **反向依赖**：L892 lazy `require('../../services/FourMemeFactorAggregator')`（`getAvailableFactorIds`） | 不是 FA 依赖；归 M2/`richer-backtest` 或 `richer-fa` 伴生（T3 Q3），方向只能是 FactorBuilder → FA |
| `src/core/fresh-wallet-profiles.js` | FA **不 require**；引擎/回测加载后经 `setFreshWalletProfiles(Map)` 注入模块级 `_freshWalletWinrates` | 数据加载属 config/engine 层；FA M1 只实现注入面 + 默认「未注入=null」语义 |
| `src/market-analysis/factor-pre-buy-check.js` | FA 不 require（FA 仅投影 `factorPreBuyBlocked/Reason`） | 归 M3；M1 不拖入 |

### 1.4 依赖树（静态）

```
FourMemeFactorAggregator
├─(node) events, fs, path, crypto
├─ TrendDetector                       [零 require]
├─ HolderTrendDetector                 [零 require]
├─ pre-check/aggregator-routers        [零 require]
├─ market-analysis/launch-price        [零 require]
├─ trading-engine/core/burst-cooldown-exit [零 require]
├─ market-analysis/entry-small-sell-bundle-exit [零 require]
├─ market-analysis/cheat-grade
│   ├─ cheat-result-mapper             [零 require]
│   └─ act-stage                       [零 require]
├─ market-analysis/buy-point-snapshot
│   ├─ cheat-snapshot
│   │   ├─ pre-check/aggregator-routers
│   │   ├─ launch-price
│   │   ├─ stall-restart
│   │   │   └─ act-stage
│   │   └─ (lazy) config/rosters/famous-copy-wallets.json
│   └─ launch-price
├─ market-analysis/sell-point-type-router
│   ├─ strategies/ConditionEvaluator   [M1-T1 已归 richer-strategy]
│   └─ market-maker-types              [零 require]
├─ market-analysis/mm-shape-monitor
│   └─ market-maker-types
├─ (lazy) market-analysis/holder-concentration-factor [零 require]
└─ 名单文件 config/rosters/*.json + DB wallets（loader）
```

关键观察：

1. **D7/D8/D9 的传递依赖远大于 FA 实际使用面**。FA 只用 `detectSwings`（且未用）、`SELL_CAP_LINES` 一个数字、`isMmShapeAlive*` 两个纯函数（内部不读市场类型清单）、`CHEAT_LEVEL_SCORES` 一个常量映射。Rust 侧不应因此把 `cheat-snapshot`（2373 行）/`buy-point-snapshot`（1885 行）/`sell-point-type-router`（557 行）整块塞进 M1。
2. **所有 D1–D11 模块均零 DB、零网络**（`cheat-snapshot` 只有 `loadFamousRoster` 内 lazy `require` JSON 文件，FA 从不触发；`holder-concentration-factor` 零 require）。真正的 I/O 只有 FA 自身的 `fs`/`crypto` 缓存与名单 loader、以及两份 DB 名单。
3. **FA 没有任何对 `richer-analysis` / `richer-strategy` / `richer-engine` 的运行时反向边**（全库 grep：`src/market-analysis/*` 无 `require(FourMemeFactorAggregator)`，仅注释；`AbstractTradingEngine`/`FactorBuilder` 是上层消费 FA）。因此「FA 只依赖 core」可以机械成立。

---

## 2. 逐模块归属裁定

列含义：纯性=无 DB/网络/系统时钟（时钟入参）；下游=除 FA 外的引用方（按目录归类）。里程碑用 M1 前置 / M3 / M5。

| # | JS 路径（行数） | 导出（FA 用到的加粗） | 纯性 | 自身依赖 | 下游引用 | 建议 crate | 里程碑 | 理由 / 迁移方式 |
|---|---|---|---|---|---|---|---|---|
| 1 | `src/trading-engine/TrendDetector.js`（305） | **default 类 `TrendDetector`**（`detect`/`_calculateCV`/`_confirmDirection`/`_calculateTrendStrength`） | ✅ 零 require、无 I/O、无时钟 | — | 仅 `scripts/_tmp_baseline_fa.*`（测试辅助）；无 analysis/strategy/engine 引用 | **richer-fa** | **M1（T4c）** | FA 专属趋势算法；放 FA 私有模块，避免污染 core；精确复刻 CV/slope/strength 数值序与 `config.x || default` 的 falsy 语义 |
| 2 | `src/trading-engine/HolderTrendDetector.js`（361） | **default 类 `HolderTrendDetector`** | ✅ 零 require、无 I/O | — | 同上 | **richer-fa** | **M1（T4c）** | 同 1；`growthRatioThreshold` 等参数与 `maxPoints=8` 同改约束写入 T4c |
| 3 | `src/trading-engine/pre-check/aggregator-routers.js`（36） | **`AGGREGATOR_ROUTER_ADDRS`**（9 小写地址 Set）、**`GMGN_ROUTER_ADDR`** | ✅ 常量 | — | `cheat-snapshot.js`（M3）、`EarlyParticipantCheckService.js`（legacy preBuy，Gate 0 不迁，但常量仍在）、脚本 | **richer-core**（如 `routers.rs`） | **M1 前置** | 零依赖常量、被 FA 与 M3 cheat-snapshot 共用；放 core 可避免 FA→analysis。字符串集合完全一致、比较前 lowercase 的语义写入 spec |
| 4 | `src/market-analysis/cheat-grade.js`（752） | **`CHEAT_LEVEL_SCORES`**（FA 仅用）；其余 `gradeObservation`/`levelsFromObservation`/`scoreLevel`/`CHEAT_GRADE_RULES_VERSION`/`CHEAT_RULESET_IDS`/`MAIN_IDS`/`strongbackerShapeHit`/`STRONGBACKER_RULE*` | ✅ 纯函数/常量 | `cheat-result-mapper.js`、`act-stage.js` | `factor-responders.js`、`gate-layer.js`、`CheatCheckService.js`（M3）、脚本、`_test_cheat_grade` | **拆分**：`CHEAT_LEVEL_SCORES` → **richer-core**（`cheat_level_scores.rs`）；其余 → `richer-analysis` | **常量 M1 前置；其余 M3** | FA T4h 只用 5 张档位数值表（grade/level/sbw/activity/dominance）。常量下沉后 `cheat-grade`（analysis）改为引用 core 同一表（不复制）；M3 再迁 `gradeObservation` 等（依赖 `PHENOMENON_IDS` 等） |
| 5 | `src/market-analysis/cheat-result-mapper.js`（376） | `buildObservation`、`PHENOMENON_IDS`、`EXT_PHENOMENON_IDS`、`LEVEL_ORDER`、`ACTIVITY_LEVELS`、`BUNDLED_LEVELS`、`STALL_BURST_LEVELS`、`readActivityLevel`、`readStallBurst`、`readPhenomenon` | ✅ 零 require、纯函数 | — | `cheat-grade.js`、`CheatCheckService.js`、`factor-responders.js`、`replay.mjs` | **richer-analysis**（`cheat_result_mapper.rs`） | **M3** | FA 不调用；仅因 JS 顶层 require 进入图。常量拆分后 FA 完全不依赖它 |
| 6 | `src/market-analysis/act-stage.js`（45） | `ACT_STAGE_HOT_MIN_ATH_VS_PCT`、`isColdStage` | ✅ 零 require | — | `point-type-router.js`、`CheatCheckService.js`、`cheat-grade.js`、`stall-restart.js`（均在 M3/analysis） | **richer-core**（`act_stage.rs`，已随 `fa-shared-constants` spec 落盘） | **M1 前置（保留即定）** | 45 行零依赖共享阈值；**明确无 M1 直接消费者**（FA 仅经 require 闭包载入、不调用），保留于 core 的理由=它在 FA 静态 require 闭包内、随共享常量 spec 已落盘且不产生任何跨 crate 环/无行为影响；若 Lead 为缩小 core 表面积要求并入 analysis，可移至 `richer-analysis` M3（同样无环、零行为变更）。**不虚构 M1 消费者** |
| 7 | `src/market-analysis/launch-price.js`（216） | **`resolveLaunchPriceBnb`**、**`floorLaunchPriceBnb`**、**`fitFlapP0Bnb`**、`FOURMEME_LAUNCH_PRICE_BNB`、`FLAP_LAUNCH_PRICE_BNB`、`FOURMEME_P0_MAXRAISING_COEF`、`p0BnbFromMaxRaising` | ✅ 零 require、确定性纯函数（`mulberry32` + 1800 轮坐标下降；无时钟） | — | `fourmeme-ankr-ws-collector.js`（M4）、`cheat-snapshot.js`、`buy-point-snapshot.js`（M3）、backfill 脚本 | **richer-core**（`launch_price.rs`） | **M1 前置（T4a 必须）** | T4a `_perTokenLaunch`/`setLaunchPriceBnb`/flap P0 拟合与 `launchPriceBnb` 常量；M3 BP/CD 同源。**精确浮点顺序 + `mulberry32` 32 位语义 + `String(number)` 种子文本**（见 `launch-price.md` §3.4/§3.5/§4 与 T4a spec §3.5.5/§7.3） |
| 8 | `src/trading-engine/core/burst-cooldown-exit.js`（202） | `BURST_COOLDOWN_DEFAULTS`、`BURST_CREW_RING_MAX`、**`buildBurstCooldownView`**（FA）；`BURST_CREW_*`、`locateBurstCrew`、`evaluateBurstCooldown`（引擎） | ✅ 零 require、纯函数 | — | `BacktestEngine.js`、`FourMemeWssTradingEngine.js`（M2/M5）、脚本 | **richer-core**（`burst_cooldown_exit.rs`） | **M1 前置** | T3 spec 曾列 M3/analysis；但 FA（M1）直接 require 且引擎（M2/M5）共用，放 core 一次就位；**不**放 analysis（否则 FA→analysis 边）。按 §6 同步更新台账映射（无语义改动） |
| 9 | `src/market-analysis/buy-point-snapshot.js`（1885） | FA 只（名义）导入 **`detectSwings`**（L151–194，**实际未调用**，仅注释提及）；模块导出 `buildBuyPointSnapshot`/`computeBuyPointDerived`/`bpTEndOf`/`bpInWin`/`BP_*` 常量 | ✅ 纯函数（无 I/O；顶层 require cheat-snapshot/launch-price） | `cheat-snapshot`、`launch-price` | `buy-point-state-builder.js`、`BuyPointCheckService.js`（M3）、脚本 | **拆分**：zigzag 算法核心 → **richer-core**（`swings.rs`，已随 `fa-pure-monitors` spec 落盘）；其余 → **richer-analysis** | **T4c 可消费 core（非 T4a 前置）；其余 M3** | **两份 JS 实现差异必须保留在薄适配器**：FA `_detectSwingsOnArr`（L671–704）有 null/长度守卫 `if (!arr || arr.length < 2)`、输入 `{ts,price}`、`ext` 返回**新建** `{dt, priceBnb}`（丢附加字段）；BP `detectSwings`（L151–183）无 null 守卫（`rel=null` 抛 TypeError）、输入 `{dt,priceBnb}`、`ext` 返回**原输入极值对象引用**（保留 `priceBnb` 与附加字段如 `tag`/`blk`）。core 只做算法核心 `(dt,price)`；FA/BP 各适配 points `ts↔dt`、`price↔priceBnb`、ext 形状与 null 守卫、`thrPct` 5/8/20 调用点。FA 不 require buy-point-snapshot 其余部分。**T4a 不涉及**；T4c 的 FA adapter 直接依赖 core `swings` |
| 10 | `src/market-analysis/cheat-snapshot.js`（2373） | `buildSnapshotFromRows`、`isRouterWallet`、`loadFamousRoster` 等 | ✅ 纯函数（`loadFamousRoster` lazy 读 JSON 有模块级缓存；无 DB/网络） | `aggregator-routers`、`launch-price`、`stall-restart` | `buy-point-snapshot`、`buy-point-state-builder`、`CheatCheckService`、`cheat-state-builder`、脚本 | **richer-analysis** | **M3** | FA 从未调用；拆出 detectSwings 后 FA 无任何依赖。必须随 M3 spec 逐函数迁移（含锚族/剔路由/等额簇口径） |
| 11 | `src/market-analysis/stall-restart.js`（106） | `SR_*` 常量、`evaluateStallRestart` | ✅ 纯函数 | `act-stage` | `cheat-snapshot.js`、`CheatCheckService.js` | **richer-analysis** | **M3** | FA 不调用；T210 形状判据（T4h 只投影 `stallRestart*` 锚由 cheat snapshot 提供），归 M3 |
| 12 | `src/market-analysis/sell-point-type-router.js`（557） | FA 仅用 **`SELL_CAP_LINES.megaCapBnb`**（=40）；全量导出 `SELL_POINT_TYPE_VERSION`、`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`、`SELL_CAP_LINES`、`SELL_CAP_USD_PER_BNB`、`SELL_POLICY_VALUE_DOMAIN`、`STALL_QUIET_HOLD_*`、`ACTIVITY_HOLD_DEFAULTS`、`SELL_POINT_TYPES`、`sellCapUsdNote`、`sellPointTypeConditionText`、`classifySellPointType`、`assertSellPointTypesValid`、`resolve*`/`effective*`/`validatePolicyDims` | ✅ 纯函数（注册表 + ConditionEvaluator 评估；无 I/O） | `ConditionEvaluator`（richer-strategy）；`market-maker-types`（core） | `StrategyEngine.js`（L96 `SELL_POINT_TYPES`；**M1-T2**）、`sell-gate-layer.js`（M3）、`AbstractTradingEngine.js`（M5）、`web` routes（M6）、`scripts/clone-experiment.cjs`、`deploy-trading-strategy.cjs`、`extract-matrix.cjs` | **拆分**：市值线常量 → **richer-core**（`sell_cap_lines.rs`：`SELL_CAP_LINES`、`SELL_CAP_USD_PER_BNB`、`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`、`sellCapUsdNote`）；路由主体 → **richer-strategy** | **常量 M1 前置；路由器 M1-T2 前（或 M3，见 §3 环分析）** | FA T4c 只需 `megaCapBnb`。 routers 只依赖 ConditionEvaluator + market-maker-types；而 `StrategyEngine`（richer-strategy）又需要其 `SELL_POINT_TYPES`，若留 analysis 会形成 `strategy↔analysis` 环。故主体建议移入 richer-strategy（与原 ledger「analysis.point-type-router」偏离，需 Lead 签） |
| 13 | `src/market-analysis/mm-shape-monitor.js`（169） | **`isMmShapeAliveLoose`**、**`isMmShapeAliveStrict`**；`MM_SHAPE_*` 常量、`isMmShapeExemptBuyType`、`isMmDownsideExitLeg` | ✅ 纯函数 | `market-maker-types` | `sell-gate-layer.js`（M3） | **richer-core**（`mm_shape_monitor.rs`，引用 core 的 `market_maker_types`） | **M1 前置** | FA T4g 两函数 + M3 卖出门层共用；零 I/O、只依赖同一 core 的类型清单，放 core 避免 FA→analysis 或 analysis→fa |
| 14 | `src/market-analysis/entry-small-sell-bundle-exit.js`（76） | **`ENTRY_SMALL_SELL_BUNDLE`**、**`ENTRY_SMALL_SELL_BUNDLE_LOOSE05`**；`ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION`、`ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG`、`isEntrySmallSellBundleExitCondition` | ✅ 零 require、常量/纯函数 | — | `sell-gate-layer.js`（M3）、`deploy-trading-strategy.cjs`、部署脚本 | **richer-core**（`entry_small_sell_bundle.rs`） | **M1 前置** | FA 事件判定与门层/策略条件签名共用单一真相源；纯常量放 core，四方引用同值 |
| 15 | `src/market-analysis/holder-concentration-factor.js`（120） | **`judgeHolderConcentration`**、`HOLDER_*`、`LEVEL_BUCKETS` | ✅ 零 require、纯函数 | — | 仅 FA（L11980 lazy）+ `_test_holder_concentration_factor`；无其它 src 引用 | **richer-fa**（`holder_concentration.rs`） | **M1（T4h）** | FA 观察键 `bpHolderConcentration` 专用；放 FA 私有避免为仅一个消费者扩 core。若将来 BP 复用再下沉 core（无行为变化） |
| 16 | `src/market-analysis/market-maker-types.js`（72） | `MARKET_MAKER_BUY_TYPES`（13 项）、`MARKET_MAKER_BUY_TYPE_SET`、`isMarketMakerBuyType`、`marketMakerBuyTypeCondition`、`notMarketMakerBuyTypeCondition` | ✅ 零 require、纯常量/字符串生成 | — | `point-type-router`、`sell-point-type-router`、`mm-shape-monitor`、`sell-gate-layer`、`stall-sell-leg`、`factor-sell-filter`、`AbstractTradingEngine`、脚本、`extract-matrix.cjs` | **richer-core**（`market_maker_types.rs`） | **M1 前置** | FA→mm-shape-monitor→market-maker-types；M1/M3 多消费者共用。顺序/文本（`== 'x' OR …`）必须逐字一致（策略包 condition 与测试对锁）；放 core 消除跨层环 |
| 17 | `src/strategies/ConditionEvaluator.js`（773） | `ConditionEvaluator`（仅 sell-point-type-router 需要其 evaluate/validate） | ✅ 纯函数 | — | 全策略/引擎/分析/Web（M1-T1 已归 richer-strategy） | **richer-strategy** | **M1（T1 已在进行）** | FA 不直接调用；随 D8 传递入图。拆分常量后 FA 不再依赖该边；sell-point-type-router 入 strategy 后与 T1 同 crate |
| 18 | `src/market-analysis/profit-lock-exit.js`（102） | 常量 + `isProfitLockExitCondition`/`profitLockTierBasis` | ✅ 纯函数 | — | `sell-gate-layer.js` L111、`stall-sell-leg.js` L22 | **richer-strategy** 或 **richer-core**（常量/纯函数，建议随卖出门层族在 M3 落 richer-analysis 的仅当 sell-gate-layer 同 crate） | **M3** | **不在 FA require 图**（QA 点名清单澄清）。若按 §3 把 sell-gate-layer 留 analysis，则放 richer-analysis 或 core；不得造成 strategy↔analysis 环 |
| 19 | `src/trading-engine/core/FactorBuilder.js` | 因子快照白名单/时序序列化；L892 lazy require FA `getAvailableFactorIds` | ⚠ 顶层纯但反向调 FA | FA（lazy） | `FourMemeWssTradingEngine`、`BacktestEngine`、`ObservationSignalService`、`StrategyLibraryService`（web）、测试 | **richer-fa**（**裁定落定**；不归 core） | **M1 尾/M2（非 T4a 前置）** | 反向边只能是 FactorBuilder → FA；放 FA 使 web/engine/backtest 同向依赖 FA（若放 backtest，则 web/engine 为用 FactorBuilder 需依赖 backtest，层级别扭）。T4a 只需提供 `get_factor_keys`（供其 `getAvailableFactorIds` 使用，注意 T4a spec §2.5 探针副作用：已设 preFilter 时 23 键/skipped+1）；T4a 不实现 FactorBuilder |
| 20 | 名单源文件 `config/rosters/*.json`（**9 份 JSON / 9 个文件 loader**：copy-wallet-roster、famous-copy-wallets（被 `loadFamousCopyWallets` 与 `loadFamousBehaviorGroups` 两 loader 复用）、notorious-wallets、smartmoney-accum、machine-wallets、gmgn-profiled-wallets、sybil-clusters + sybil-clusters-manual（`loadSybilClusters` 合并两文件）、cheat-crew-wallets） | 结构化名单快照 | 数据 | — | FA loaders、smoke 脚本、web 接口 | **richer-config**（加载器/结构）+ 注入给 FA | **M1 接口面；T4d 完整实现** | T4a 只实现注入面与 null/empty 默认语义（11 个名单槽位：9 文件 loader + 2 DB loader 的副本字段）；文件 loader 可在 T4d 用 `std::fs` 或由 config 层注入。**丢失/空名单语义方向必须逐名单保留**（copy/sniper fail-closed vs famous/notorious/sybil 0 语义） |
| 21 | DB 名单（**2 个 DB loader**：`loadSmartBotWallets` 按 `wallets.category`、`loadSniperWallets` 按 `token_count>=50`） | Set | I/O | supabase | FA loaders | **richer-config / richer-supabase 适配器** → 注入 FA | **M4/引擎启动**（T4d 仅需注入面） | FA 核心保持零 DB；加载查询移上层，失败/抛错/降级语义（调用方 fail-open）写入 T4d spec |
| 22 | Node 内建 `events` | EventEmitter → `factorsUpdated` | — | — | 引擎监听 | richer-fa 的 Rust 事件回调/事件队列（或返回事件） | **M1-T4a** | 见 T4a spec **§2.2/§2.3**（`processTick`/`applyWalletTick` 返回与 emit 事件载荷形状）及 §9 fixture 的 events 编码；不引入 Node 事件语义 |
| 23 | Node 内建 `fs`/`path`/`crypto`（P0 缓存） | `_loadFlapP0Cache`/`_fitFlapP0` 文件缓存；SHA1 | I/O（可选） | — | — | richer-fa 实现 `_fit_flap_p0`/`_load_flap_p0_cache`（std::fs + SHA-1 纯实现/`sha1` crate）；核提供 `flap_p0_fingerprint` | **M1-T4a（文件缓存与指纹/解析均 T4a；见 launch-price spec §4）** | 缓存只加速不改输出；缓存键/种子依赖 **JS Number→String**（`richer-core::jsnum`，见 `js-numeric.md` 与 T4a spec **§7.3**）与 SHA-1 小写 hex 文本格式；文件行解析/ENOENT/写失败 warn 语义逐字复刻 |

---

## 3. 无环 crate 依赖方案（含既有归属环修正）

### 3.1 目标层级（箭头=依赖方向）

```
richer-core            （零内部依赖：types/compare/decimal/time/error + jsnum + 共享纯叶子）
  ▲   ▲   ▲   ▲   ▲
  │   │   │   │   └── richer-config / richer-supabase / richer-collector（仅 core/config/supabase）
  │   │   │   └────── richer-fa（**只依赖 richer-core**）
  │   │   └────────── richer-strategy（core；含 ConditionEvaluator、sell-point-type-router）
  │   └────────────── richer-analysis（core + strategy［仅需要条件求值/router 处］）
  └────────────────── richer-backtest / richer-engine / richer-web / richer-cli（上层组合）
```

硬规则：

- `richer-fa` 的内部 crate 依赖**只允许** `richer-core`。允许的外部 crate（M1-T4a 口径统一）：`serde`、`serde_json`（既有 workspace）、**`indexmap`**（保序 Map/Set，纯算法、确定性、无 I/O；维持 JS 插入序与浮点累加序）、**`sha1`**（或同功能纯 Rust 实现；仅用于 P0 缓存指纹/文件格式，确定性无 I/O；workspace 锁版本）。**不允许** DB/网络/异步运行时/系统时钟 crate；文件缓存只用 `std::fs`。不得依赖 config/supabase/strategy/analysis/engine。
- `richer-core` 既有依赖 `serde`/`serde_json`/`rust_decimal`；`jsnum` 首选零新依赖（`format!("{:e}")` + 自写 bignum/位运算），若需 `libm`/`num-bigint`/`ryu` 须 Lead 单批（见 `js-numeric.md` §5.3）；`launch_price` 零新依赖（SHA-1 缓存实现归 richer-fa，见 `launch-price.md` §7.4）。
- `richer-strategy` 不依赖 `richer-analysis` / `richer-fa` / `richer-engine`。
- `richer-analysis` 可以依赖 `richer-strategy` 与 `richer-core`；不得依赖 `richer-fa`（目前 JS 也无此边）。
- `richer-backtest` / `richer-engine` / `richer-web` / `richer-cli` 可依赖下层任意实际需要的 crate。
- 前置叶子 specs 已落盘并生效：`docs/rust-migration/specs/richer-core/js-numeric.md`（`richer-core::jsnum`）、`launch-price.md`（`richer-core::launch_price`）、`fa-shared-constants.md`（`routers`/`market_maker_types`/`act_stage`/`cheat_level_scores`/`sell_cap_lines`/`sell_gate_ids`/`entry_small_sell_bundle`）、`fa-pure-monitors.md`（`burst_cooldown_exit`/`swings`/`mm_shape_monitor`）。本裁定与这四份 spec 的模块/文件名、依赖口径（`jsnum` 名称、`indexmap`/`sha1`、交叉引用）保持一致。

### 3.2 发现的既有归属环及修正

1. **`sell-point-type-router`（原 ledger 归 richer-analysis M3）**：
   - JS 事实：`sell-point-type-router` → `ConditionEvaluator`（richer-strategy）；同时 `StrategyEngine`（richer-strategy L96）→ `sell-point-type-router` 取 `SELL_POINT_TYPES`。
   - 若照原表放 analysis：`strategy → analysis → strategy` **环**。
   - 修正：**路由器主体归 `richer-strategy`**（与 ConditionEvaluator 同 crate，依赖 core 的 `market_maker_types` 与 `sell_cap_lines`）；`richer-analysis` 如需 `classifySellPointType` 则依赖 strategy（方向合法）。FA 只引用 core 里的 `SELL_CAP_LINES` 常量，不碰路由器。
   - 里程碑：M1-T2 的 `normalizeSellDebounceByType` 需要 `SELL_POINT_TYPES`，故建议路由器的「常量/类型 id 清单 + classification 纯函数」在 **M1-T2/M3 前置** 落地（无 DB、依赖 T1 已就位）。台账拆分见 §6.1（`strategy.sell-point-type-router` + core 常量）。
2. **`StrategyEngine` L204 → `sell-gate-layer` 的 `SELL_PASS_GATE_IDS`**：
   - `sell-gate-layer` 若留 `richer-analysis`（T3 spec 建议 M3），则 `strategy → analysis` 又成环（即使只是取一个白名单常量）。
   - 修正：把 `SELL_PASS_GATE_IDS = ['weak_zhuang']` 下沉到 `richer-core`（或在 `richer-strategy` 内定义、sell-gate-layer 反向引用 core/strategy 均无环；推荐 core 共享常量模块 `sell_gate_ids.rs`），`sell-gate-layer` 与 `StrategyEngine` 都引用同一份，**不复制**。
   - 另：若 M3 决定 `sell-gate-layer` 放 `richer-strategy` 也可以（其依赖 sell-point-type-router/market-maker-types/stall-sell-leg/factor-sell-filter/profit-lock-exit/dip-bounce-exit/entry-small-sell-bundle-exit/mm-shape-monitor 全是纯函数）；但无论放哪，都不能让 `richer-strategy` 反向依赖 `richer-analysis`。
3. **`entry-premise`**：T3 已裁定归 `richer-strategy`（依赖 ConditionEvaluator），与 `sell-point-type-router`/`point-type-router` 的方向一致；`richer-analysis` 的 `point-type-router` 依赖 `richer-strategy` 合法。
4. **`FactorBuilder`**：依赖 FA（`getAvailableFactorIds`）。归 `richer-fa` 或 `richer-backtest`，**不得**归 `richer-core`（否则 core→fa 环）。
5. **`burst-cooldown-exit`**：从 T3 表的 `richer-analysis/M3` 调整为 `richer-core/M1`（FA M1 直接调用 + 引擎 M2/M5 共用）；T3 spec 需同步其归属表一行（无行为改动）。

### 3.3 共享模块落点汇总（richer-core 增补）

建议 `richer-core` 在 M1 增加如下只读/纯算法模块（各自零内部依赖或仅互依 core）：

| core 模块 | 来源 JS | 主要消费者 |
|---|---|---|
| `jsnum` | JS 数值语义 helper（`Number::toString` / `toFixed` / `Math.round` / `parseFloat` / truthy-coercion 辅助） | 全 workspace（FA 舍入/缓存种子、strategy/analysis 比文案、fixture） |
| `launch_price` | `launch-price.js` 全量（含 `fitFlapP0Bnb`） | richer-fa（T4a/T4c）、richer-analysis（M3）、richer-collector（M4） |
| `routers` | `aggregator-routers.js` | richer-fa、richer-analysis |
| `market_maker_types` | `market-maker-types.js` 全量 | richer-fa（经 mm-shape-monitor）、richer-strategy、richer-analysis |
| `act_stage` | `act-stage.js` | richer-analysis（M3）、richer-core 其它纯叶子 |
| `cheat_level_scores` | `cheat-grade.js` 的 `CHEAT_LEVEL_SCORES` | richer-fa（T4h）、richer-analysis（M3 cheat-grade） |
| `sell_cap_lines` | `sell-point-type-router.js` 的 `SELL_CAP_LINES`/`SELL_CAP_USD_PER_BNB`/`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`/`sellCapUsdNote` | richer-fa（T4c `tokenAgeAtMcap40Sec`）、richer-strategy（router） |
| `sell_gate_ids` | `SELL_PASS_GATE_IDS`（现 sell-gate-layer L147） | richer-strategy（T2 校验）、richer-analysis/engine 卖出门层 |
| `entry_small_sell_bundle` | `entry-small-sell-bundle-exit.js` 常量/签名纯函数 | richer-fa、richer-analysis（M3 门层） |
| `burst_cooldown_exit` | `burst-cooldown-exit.js` 全量 | richer-fa（T4f/T4b）、richer-engine（M5）、richer-backtest（M2） |
| `swings` | 一份 zigzag 算法核心（FA `_detectSwingsOnArr` 与 BP `detectSwings` 的并集语义，薄适配器保各自返回形状） | richer-fa（T4c）、richer-analysis（M3 BP） |
| `mm_shape_monitor` | `mm-shape-monitor.js` 全量（依赖同 crate `market_maker_types`） | richer-fa（T4g）、richer-analysis（M3 卖出门层） |

`richer-fa` 私有模块（不进 core）：`TrendDetector`、`HolderTrendDetector`、`holder-concentration-factor`、FA 自身全部状态机/因子。理由：当前无第二个 crate 消费者，放 FA 减少 core 表面积；未来复用再做一次「下沉」移动（无行为变更，比复制好）。

---

## 4. M1 依赖实现顺序（拓扑序）

> 原则：先 core 数值语义（舍入/字符串化一切依赖的根），再共享常量/纯叶子，再 FA T4a，再按切片推进 FA；strategy/analysis 并行在对应里程碑消费 core。

**状态**：第 1–4 项前置 spec 已全部落盘（2026-12-24）：`specs/richer-core/{js-numeric,launch-price,fa-shared-constants,fa-pure-monitors}.md`；T4a 开工无外部 spec 阻塞。

1. **`richer-core::jsnum`**（M1 前置，最高优先；spec=`docs/rust-migration/specs/richer-core/js-numeric.md` 已落盘）
   - 原因：`fitFlapP0Bnb` 种子 `String(price) + '|' + String(token)`、缓存指纹 `flap-fit-v1|…`、`parseFloat(x.toFixed(n))`、`Math.round`（负半向 +∞）都依赖 JS 数值字符串语义；错一个字符 `P0` 全错、`tradesPerSecSinceLaunch`/`freshWalletHoldPct`/`buyCountRatioPct` 尾差。
   - 验收：按 `js-numeric.md` §6/§7：`number_to_string`/`string_to_number`/`parse_float`/`to_fixed`/`round`/位运算/`mulberry32` 所需位语义 + fixture `rust/fixtures/core/js-numeric.json`（含 `String(1e-7)="1e-7"`、`String(5.546e-9)`、`String(0.000001)="0.000001"`、`String(1e21)="1e+21"`、`(1.005).toFixed(2)="1.00"`、`(2.675).toFixed(2)="2.67"`、`(-0).toFixed(2)="0.00"`、`(Infinity).toFixed(2)="Infinity"`、`Math.round(-0.5)`）。
2. **`richer-core::launch_price`**（M1 前置，T4a 必须；spec=`docs/rust-migration/specs/richer-core/launch-price.md` 已落盘）
   - 含 `resolveLaunchPriceBnb`、`floorLaunchPriceBnb`、`p0BnbFromMaxRaising`、`fitFlapP0Bnb`（`mulberry32` uint32 语义 + 1800 轮坐标下降浮点次序 + cutoff 剪枝 + 种子字符串）；**§4/§7.4 已定义 FA 调用端 `_fitFlapP0`/`_loadFlapP0Cache` 的指纹/文件格式/行解析**（T4a 实现）。
   - 验收锚：`launch-price.md` §8 + `test/_test_launch_price_p0.cjs` A/B（C 归 T4a）；35-tick 指纹 sha1 `19cb3cade…`/`3aa0fc10…`、p0 位级锚。
3. **`richer-core` 共享常量与纯叶子**（spec=`docs/rust-migration/specs/richer-core/fa-shared-constants.md` 已落盘）
   - `routers`、`market_maker_types`、`act_stage`、`cheat_level_scores`、`sell_cap_lines`（含 `sellCapUsdNote`、`SELL_PASS_GATE_IDS`）、`entry_small_sell_bundle`。
   - 每项：JS 原文件逐字常量/文本对拍（market-maker-types 的 13 类型顺序与 `OR`/`AND` 连接串、路由地址 9 项小写）；fixture `rust/fixtures/core/fa-shared-constants.json`。
4. **`richer-core` 纯监测/算法**（spec=`docs/rust-migration/specs/richer-core/fa-pure-monitors.md` 已落盘）
   - `burst_cooldown_exit`（含 `locateBurstCrew` 平手破除 `n→buyBnb→endMs` 与 `toFixed(4)` 舍入）
   - `swings`（zigzag 核心 + FA/BP 薄适配器；含 null 守卫与 `ext` 形状差异，§4.1）
   - `mm_shape_monitor`（六键三态 true/false/null；阈值常量逐字）
5. **`richer-fa` M1-T4a（本次 spec，已修订对齐 QA）**
   - 依赖：仅 `richer-core`（`jsnum`/`launch_price`；`routers` 等已就位；T4a 不直接调用 mm-shape/swings/burst/cheat 常量，但随 require 图/后续切片已就位）。
   - 实现顺序见 `M1-T4a-spec.md` §10（原 §8 文件结构）：config/state → register/lifecycle/prune → acceptPrice/price tracking → processTick 骨架 → wallet 基本聚合 → 38 键构建 → preFilter/getFactorKeys/门面 → fixture 对拍。
6. **`richer-fa` T4b→T4i 顺序**（详见 `factor-aggregator-plan.md` §6）
   - T4b 活跃度/流量（写 _activityEvents 等）→ T4c 趋势/腿/holderTrend（引入 `TrendDetector`/`HolderTrendDetector` 私有模块 + core `swings` adapter）→ T4d 集中度/名单（名单注入面/loader）→ T4e 捆绑/块表 → T4f 持仓/硬出口（`burst-cooldown` 调用）→ T4g 状态机/市场截面（`mm-shape-monitor` 调用）→ T4h 注入投影（`cheat_level_scores`）→ T4i 子集/键集完整性。
7. **`richer-strategy`**（M1-T1/T2，先于 M3 analysis 消费）
   - ConditionEvaluator（T1，已在进行）→ `sell-point-type-router` 主体（依赖 core `market_maker_types`/`sell_cap_lines`；供 T2 `normalizeSellDebounceByType`）→ StrategyEngine（T2，`SELL_PASS_GATE_IDS` 取自 core）。
8. **`richer-analysis`**（M3）
   - `cheat-grade` 完整逻辑（引用 core `cheat_level_scores`/`act_stage`/`cheat-result-mapper`）→ `cheat-result-mapper` → `buy-point-snapshot`/`cheat-snapshot`/`stall-restart`（引用 core `launch_price`/`routers`/`act_stage`/`swings`）→ `point-type-router`/门层等（如需 `sell-point-type-router` 则依赖 richer-strategy）。
9. **上层**（M2/M4/M5/M6）：`richer-backtest`/`richer-collector`/`richer-engine`/`richer-web`/`richer-cli` 按需组合下层；**`FactorBuilder` 已裁定归 `richer-fa`**（M1 尾/M2，非 T4a 前置；web/engine/backtest 统一依赖 FA）。

### 4.1 依赖 spec 文件建议

| 依赖 | spec 路径（**状态**） | 归属 | 备注 |
|---|---|---|---|
| JS 数值语义 | `docs/rust-migration/specs/richer-core/js-numeric.md`（**已落盘**） | richer-core | §7.3 舍入/`Number::toString` 的精确规则来源；先于一切字符串化 |
| launch-price | `docs/rust-migration/specs/richer-core/launch-price.md`（**已落盘**） | richer-core | 含 `fitFlapP0Bnb` PRNG/浮点序/fixtures，及 §4 FA `_fitFlapP0`/`_loadFlapP0Cache` 指纹/文件契约 |
| 共享常量（routers/market-maker-types/act-stage/cheat-level-scores/sell-cap-lines/SELL_PASS_GATE_IDS/entry-small-sell-bundle） | `docs/rust-migration/specs/richer-core/fa-shared-constants.md`（**已落盘**） | richer-core | 每常量逐字对拍；含 §10 holder-concentration 常量引用面与 §13.4 台账同步清单 |
| burst-cooldown-exit / mm-shape-monitor / swings | `docs/rust-migration/specs/richer-core/fa-pure-monitors.md`（**已落盘**） | richer-core | swings §4.1 写明 FA/BP 适配差异（null 守卫、ext 形状）；§8.4 台账同步清单 |
| TrendDetector / HolderTrendDetector | `docs/rust-migration/specs/richer-fa/trend-detectors.md`（**待产出**） | richer-fa | T4c 前置纯类 |
| holder-concentration-factor | `docs/rust-migration/specs/richer-fa/holder-concentration-factor.md`（待产出） | richer-fa | T4h |
| sell-point-type-router | `docs/rust-migration/specs/richer-strategy/sell-point-type-router.md`（待产出） | richer-strategy（修正） | 含常量抽取说明与 T2 消费面 |
| cheat-grade / cheat-result-mapper | `docs/rust-migration/specs/richer-analysis/cheat-grade.md`（待产出） | richer-analysis | M3；引用 core 常量 |
| buy-point-snapshot / cheat-snapshot / stall-restart | `docs/rust-migration/specs/richer-analysis/market-snapshots.md`（待产出） | richer-analysis | M3；引用 core leaves（swings/launch_price/routers/act_stage） |
| 名单加载（文件/DB 适配） | `docs/rust-migration/specs/richer-config/roster-loaders.md`（待产出） | richer-config | 9 文件 loader（9 JSON）+ 2 DB loader；与 FA T4d 接口对接 |
| M1-T4a（主 spec） | `docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`（**已产出，已按 QA 修订**） | richer-fa | 本文配套 |

---

## 5. 风险与裁定落定项（无阻塞）

1. **T3 归属表变更（Lead 同步台账，见 §6）**：`burst-cooldown-exit` 从 richer-analysis/M3 → richer-core/M1；`sell-point-type-router` 从 analysis/M3 → strategy（常量进 core）；`holder-concentration-factor`/`TrendDetector`/`HolderTrendDetector` → richer-fa；`FactorBuilder` → richer-fa。前置 core specs 已落盘并按此归属，本轮不再有「spec 未产出」阻塞。
2. **`SELL_PASS_GATE_IDS` 下沉**：`fa-shared-constants.md` §7.3 已落 `richer-core::sell_gate_ids`（值 `['weak_zhuang']`），`StrategyEngine` 与 sell-gate-layer 同源引用；打破潜在 `strategy↔analysis` 环。
3. **`detectSwings` 算法统一**：`fa-pure-monitors.md` §4.1 已钉死差异——FA `_detectSwingsOnArr` 有 `!arr || arr.length<2` 守卫（null/undefined 返回空结构）、输入 `{ts,price}`、`ext` 新建 `{dt,priceBnb}`（仅两键、丢附加字段）；BP `detectSwings` 无 null 守卫（`rel=null` 抛 TypeError）、输入 `{dt,priceBnb}`、`ext` 返回**原输入极值对象引用**（保留 `priceBnb` 及额外字段如 `tag`/`blk`）。Rust 共享 `detect_swings_core(&[(dt,price)])`，两薄适配器保留上述差异（FA `points` dt 取 `ts`；BP 保留原对象引用）；FA 当前导入的 `detectSwings` 未调用，T4c 走 FA adapter，core `swings` 不构成 T4a 前置。
4. **JS 数值字符串化**：`js-numeric.md` 已锁定 `number_to_string`/`to_fixed`/`round`/32 位语义；`launch-price.md` 锁定 `fitFlapP0Bnb` 种子/缓存指纹（实测 sha1 `19cb3cadefc9dbe3941e2ce6b02e34739654b5a4`/`3aa0fc10919e3c8a294c71875d4bb76173ee49ca`）。T4a 必须使用 `richer_core::jsnum` 不得用 Rust `Display`/`format!`。
5. **名单加载器边界**：FA JS 内含 **9 文件 loader（9 份 JSON 文件，famous-copy 被 famousCopy/famousBehavior 复用，sybil 合并 2 文件）+ 2 DB loader（smartBot/sniper）**；Rust FA 必须零 DB/网络。DB 名单加载上移 config/engine，文件加载可放 T4d 用 `std::fs`/config 注入；各 loader 的缺失/空/schema 错误语义必须逐 loader 保留（copy/sniper fail-closed vs famous/notorious/sybil 0；famous-copy ENOENT→空 Set；sybil manual 缺失忽略、schema 错 throw）。T4a 仅实现注入面（11 个槽位）与默认 null/empty 语义。
6. **`holder-concentration-factor` 归属**：richer-fa 私有（仅 FA 用）；若 M3 BP 复用再下沉 core，禁止在 analysis 另写一份。
7. **`profit-lock-exit` 澄清**：不在 FA require 图（只被 sell-gate-layer/stall-sell-leg 引用）；M1-T4a 不需要；归 M3 卖出门层族。
8. **Node `events` 事件语义**：Rust 用回调/事件列表替代 EventEmitter；事件载荷见 T4a spec §2.2/§2.3（`tokenAddress/factors/tick`；`tokenState` 活引用按 §12 裁定处理：回调借用视图或字段快照，fixtures 只比较序列化字段）。事件交叉引用修正为 **§2.2/§2.3**（原误写 §2.5）。
9. **Cargo 依赖口径**（统一）：`richer-core` 既有 `serde`/`serde_json`/`rust_decimal` + `jsnum` 首选零新依赖（`libm`/`num-bigint`/`ryu` 若引入需 Lead 单批）；`richer-fa` = `richer-core` + `serde`/`serde_json` + `indexmap` + `sha1`（或纯 Rust SHA-1；两外部 crate 版本入 workspace lock），文件缓存仅 `std::fs`；禁止 DB/网络/系统时钟依赖；`richer-strategy`/`analysis`/上层同理只加确定性纯 crate（regex 若引入需单批，见 `fa-pure-monitors.md` §9）。

---

## 6. Lead/PM 台账同步清单（本文不改 JSON；开工前/关闭前执行）

> 依据 QA 报告 §2.2-7；以下由 Lead/PM 在 `ledger.json` / `test-matrix.json` 更新，`richer-fa` T4a 实现不依赖这些 JSON 修改，但 spec 交叉引用以本清单为准。

### 6.1 `ledger.json`

- `modules`：
  - 拆分 `analysis.point-type-router`：保留 `point-type-router.js` 于 `richer-analysis`（M3）；新增/迁出 `sell-point-type-router.js` 主体 → `richer-strategy`（M1-T2/M3 前置），常量（`SELL_CAP_LINES`/`SELL_CAP_USD_PER_BNB`/`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC`/`sellCapUsdNote`）→ `richer-core::sell_cap_lines`；`market-maker-types.js` → `richer-core::market_maker_types`。
  - 新增/更新 `richer-core` M1 共享叶子条目：`jsnum`、`launch_price`、`routers`、`market_maker_types`、`act_stage`（保留 core，注明无 M1 直接消费者，可裁至 M3）、`cheat_level_scores`、`sell_cap_lines`、`sell_gate_ids`、`entry_small_sell_bundle`、`burst_cooldown_exit`、`swings`、`mm_shape_monitor`（对应已落盘 4 份 core specs）。
  - `richer-fa`：新增/确认 `TrendDetector.js`/`HolderTrendDetector.js`（M1-T4c）、`holder-concentration-factor.js`（M1-T4h）、`FactorBuilder.js`（M1 尾/M2，非 T4a）、`FourMemeFactorAggregator.js` 按 T4a–T4i 切片状态。
  - `richer-analysis`：`cheat-grade.js`（除常量）、`cheat-result-mapper.js`、`buy-point-snapshot.js`（除 swings 核心）、`cheat-snapshot.js`、`stall-restart.js`、`profit-lock-exit.js`、`factor-pre-buy-check.js` 等。
  - `richer-config`/`richer-supabase`：名单 9 文件 loader + 2 DB loader 适配条目。
- `m1Tasks`/`m1TaskCards`：T4a status/owner 更新；T4a scope 对齐本 spec §1.4（含 `_pruneRecentTicks`/`_pruneActivityEvents`/`_pruneBundleEvents`、`_circTokens` 标量写点；`_test_circ_denominator_cap` 跨切片拆分说明）。
- `leadDecisions`：追加本轮 T4a QA 修订裁定（严格复刻 JS 16 项、getFactorKeys 探针副作用、Cargo/indexmap/sha1、FactorBuilder→FA、act-stage 保留 core 等）。
- `qaReports`：登记 `gates/qa-m1-spec-review-T4a.md`。

### 6.2 `test-matrix.json`

- `_test_launch_price_p0.cjs`：`suggestedCrate` → `richer-core`（A/B）+ `richer-fa`（C，T4a）；当前 `richer-analysis / pending-triage` 需改（`launch-price.md` §9 Q8 已记）。
- `_test_fa_backtest_speedups.cjs` C1（P0 缓存）→ `richer-fa`（T4a）/`richer-core`（指纹部分）。
- `_test_burst_cooldown_exit.cjs` → `richer-core`（纯函数）/`richer-engine`（引擎段）。
- `_test_mm_shape_monitor.cjs`（及 T390/T399 相关）→ `richer-core`（监测函数）/`richer-analysis`（门层）。
- `_test_holder_concentration_factor.cjs` → `richer-fa`（T4h）。
- `_test_sell_point_type_router`/`_test_sellpoint_*` → `richer-strategy`（router）或 `richer-analysis`/`richer-fa` 按段拆分；`_test_platform_router_gate`（ConditionEvaluator 平台分门）仍 `richer-strategy`。
- T4a 行为 oracle 归属：`_test_token_age_sec`、`_test_holders_ex_dust`、`_test_lifetime_volume_keys`、`_test_fa_wallet_denomination`、`_test_fa_prefilter`、`_test_fa_deferred_wallet_feeding`、`_test_graduation_sell_and_anchor`、`_test_gang_graduation_progress`、`_test_backtest_fa_prune`、`_test_fresh_wallet_hold`（注明 E1 基线源码锁红、A–D 行为全过）、`_test_mcap_bnb_domain`（注明 F3 基线源码锁红、A–E 行为全过）、`_test_live_prefilter_parity`、`_test_sybil_cluster_factor`、`_test_wash_wallet_arm`、`_test_fourmeme_fa_factors` → 标 `richer-fa`（T4a/跨片）并注明明细；部分源码锁断言豁免/改为 Rust 结构断言。
- `_test_circ_denominator_cap.cjs`：跨 T4a（`_circTokens` 写点/分母公式 helper）与 T4d/T4e（top1/top2/bundle/even 键）；suggestedCrate `richer-fa`，并注明重放拆分。
