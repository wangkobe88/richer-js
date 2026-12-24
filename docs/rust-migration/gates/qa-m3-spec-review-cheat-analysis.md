# QA 预审报告：M3 作弊盘检测分析（cheat-analysis）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对下列目标源相对基线 `git diff 093732b3..HEAD -- ...` 全部为空（审阅期间并行会话推进 HEAD 至 `2c50f542`，目标源文件未变）：
  `src/market-analysis/{cheat-snapshot,cheat-state-builder,cheat-result-mapper,cheat-grade,cheat-shadow-judge,act-judge,act-stage,stall-restart,factor-responders,CheatCheckService,BuyPointCheckService,buy-point-snapshot,holder-concentration-factor,factor-pre-buy-check,launch-price}.js`、`src/trading-engine/core/{gate-layer,AbstractTradingEngine}.js`、`src/services/FourMemeFactorAggregator.js`、`src/trading-engine/pre-check/aggregator-routers.js`、`config/default.json`、`scripts/cheat-detection/`
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-analysis/cheat-analysis.md`（1218 行；sha256 `325d967615aa4b5c471f0a59a625811cbd283925bf9f998922e0fe4ecf2fbc9d`）
- 交叉参照：`richer-analysis/{factor-checks,tpa-sell-gate,buy-point-analysis,point-type-routing}.md`、`richer-core/{fa-shared-constants,fa-pure-monitors}.md`、`design/crate-dependency-adjudication.md`、`pointtype-arm-matrix.json`、`CLAUDE.md` 作弊盘检测段、Lead 先行裁定三条
- 方法：逐节对照 JS 源码；本地 Node v23.4.0 零 DB 零网络探针（ZERODAY 夹具、合成行、真实 require 模块）；重放全部相关 `_test_*.cjs`；核对矩阵/测试锚/跨 spec 归属。只创建本报告，不改 spec/JS/Rust/台账，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `cheat-analysis.md` | **NEEDS-FIX** | 快照 182 键、常量、90 anchors、57 levels、黄金集、AF3/豁免/grade 主体公式与实测吻合；但存在 **B1–B5 阻断项**：① 与 `factor-checks`/`tpa-sell-gate`/`buy-point-analysis` 重复定义且冲突（违反 Lead「只引用不重复定义」裁定）；② `levelsFromObservation` 57 键白名单缺口未登记完整（CD410 `sell_driven_activity` 经 service 不可达、BP67 `cheatBurst` 丢 8 键、FA 丢键），只列了 routerEntryBuyPct/posHolderCount；③ 多处接口/边界与 JS 实测不符（`evaluateStallRestart` `d=null`、`cheatGateRow` fail/null value、AF 挂点 non-assessed info、null-wallet 波窗、`dt=NaN` 等）；④ 迁移范围自相矛盾（§11「不迁」与 §13 要求 `_pullTicksDb`/`_writeRow` fixture 冲突）；⑤ 多处数值例/计数错误（`shortWallet`、时间衰减 3.19、burst 合成例钱包未定、sparse_dust coop_dump、波族/后段计数、LINES/trace 计数等）。 |

> 实测要点：直接作弊相关单测 12 个全绿且计数与 §12/§15.2 逐项一致（`_test_cheat_detection_lib` 660、`_test_cheat_grade` 142、`_test_cheat_shadow_judge` 22、`_test_act_judge` 32、`_test_stall_restart` 73、`_test_act_front_gate` 74、`_test_factor_responders` 136、`_test_gate_layer` 120、`_test_cheat_detection_service` 200、`_test_cheat_gate_engine` 181、`_test_cheat_crew_roster` 17、`_test_cheat_market_reset` 20）；`_test_cheat_mem_pull_ticks` 本地 exit=1 = `UNCONFIGURED_NAME`（与 spec 说明一致）。**公式主体未发现大段误抄**，问题集中在跨 spec 归属、白名单缺键、接口边界、scope 与数值例。

---

## 0. 本次独立实测与探针记录（可复现，零 DB）

### 0.1 基线与 key 集/常量/计数

| 探针 | 实测结果 |
|---|---|
| ZERODAY `buildSnapshotFromRows` | `Object.keys(derived).length === 182`，键序与 spec §3.5 逐键一致（仅 spec 末尾多一个 `。`）；`snapshot` 键序 `tokenMeta, anchor, capped, dtBase, ticks, wallets, derived`；`anchor.tickCount=66, dtBase='created'` |
| §3.1 常量表（38 行） | 38 个常量值与 JS 源码逐值一致；spec 标注行号 38/38 与源码实际行号一致（`ACTIVITY_UNEVEN_CV` 1.0 与 JS `1` 数值相等） |
| `cheat-snapshot` 导出 | `Object.keys(...).length=28` = **7 函数 + 21 常量**（spec §3.1 L105 写「26 个常量」→ 错） |
| ZERODAY 关键值 | 与 §3.6 一致：`buyN=36/sellN=30, totalBuy=7.643916…, totalSell=7.110330…, walletCount=27, top1=7.447…%, top2=14.894…%, routerPct=83.537…%, routerBuyN=28, routerEntryBuyPct=77.8, churn60s=20, spanSec=235, tickCount=66, ticksPerMin=16.85, avg=0.2235, buyMedian=0.2475, maxDrawdown=67.4, idlePct=54, maxGap=77, actCv=1.06, sameBlockHoldPct=20.869162038639065, equalBandHoldPct=28.14055017434586, bundleBuyPct=82.9, noBuySellPct=5.8, exactEqualBlockBuyPct=24.2 (4 簇/max 2), pulseBlockCount=7/61.5/136, maxBlockBuyCount=3/13/1, sameAmountWalletPct=16, creatorBuyBnb=0.5/1 笔, posHolderCount=0, pumpDump 2/1, pumpStable 3/13/0.983/-35.54, burstLastGapSec=127、burstExitVsLaunchPct=15.6、burstWaveBuyBnb=3.6796、burstWaveWallets=13、burstWaveStartVsLaunchPct=16.6、burstWaveNetBnb=-0.4754、burstWaveBundle*=0、stallRestart 族、athVsLaunchPct=230.8、clusterRoundTripPct=93.2/SellPct=83.1/Blocks=8、priceArc，全一致 |
| `cheat-result-mapper.buildObservation` | 顶层键 5 个；`anchors` **90 键**，pct/num 分类与 spec §5.3 全一致（0 缺 0 多 0 重）；`levelsFromObservation` 输出 **10 levels / 10 buckets / 57 anchors**，57 键集合与 §6.2 逐键一致；`routerEntryBuyPct`/`posHolderCount` 不在其中（已在 §9.8 登记） |
| 42 票黄金集 | 42 例（expect 实际只有 cheat 23 / unhealthy 11 / healthy 8）；`g23 agree=28/42`、偏差 14 条与 §6.4 逐字同序；`g23NoSlowGrind=19/42`、`g23NoE=27/42`；未知 ruleset 文案一致 |
| FA 投影 | `getFactorKeys()=490`；cheat 相关 61 键（56 `cheat*` + `bpHolderConcentration` + `preCheatResult` + `priceBackToAlmostLaunch` + `cheatCrewBuyBnb`/`cheatCrewWallets`）；作弊注入块 57 个赋值 = 56 cheat* + bpHolderConcentration；34 个 `_an.*` 读键与 §9.8 逐键一致 |
| 默认（`_cg=null`）FA 投影 | 61 相关键中 56 null / 5 zero；其中本模块 59 键（57+2）= **56 null + 3 zero**（`cheatUnhealthyGrades/cheatBlocked/cheatStrongbackerLike`），roster 2 键另 0 |
| 矩阵 | `pointTypes=29`：cheatCheck policy 25 skip / 1 g23NoSlowGrind (`famous_holder_cold_pit`, active:false) / 1 g23NoE (`strongbacker_solo_dance`, active:false) / 2 缺省（`unfired_low_activity` active:false、`normal` active:true）；actFront 27 pass / 2 缺省；`gateArms.codes=119`；与 §1 一致 |

### 0.2 JS 单测重放

| 测试 | 结果 | 对照 spec |
|---|---|---|
| `_test_cheat_detection_lib.cjs` | exit 0，660 断言 | §12 一致 |
| `_test_cheat_grade.cjs` | exit 0，142 断言 | 一致 |
| `_test_cheat_shadow_judge.cjs` | exit 0，22 passed | 一致 |
| `_test_act_judge.cjs` | exit 0，32 通过 0 失败 | 一致 |
| `_test_stall_restart.cjs` | exit 0，73 passed | 一致（FP183） |
| `_test_act_front_gate.cjs` | exit 0，74 断言 | 一致 |
| `_test_factor_responders.cjs` | exit 0，136 通过 0 失败 | 一致 |
| `_test_gate_layer.cjs` | exit 0，120 通过 0 失败 | 一致 |
| `_test_cheat_detection_service.cjs` | exit 0，200 断言 | 一致 |
| `_test_cheat_gate_engine.cjs` | exit 0，181 通过 0 失败 | 一致 |
| `_test_cheat_crew_roster.cjs` | exit 0，17 通过 | 一致 |
| `_test_cheat_market_reset.cjs` | exit 0，20 断言 | 一致 |
| `_test_cheat_mem_pull_ticks.cjs` | exit 1，`UNCONFIGURED_NAME`（ethers collector 构造缺 RPC） | 与 spec §11.7/§15.2 说明一致；逻辑断言未跑 |
| `_test_factor_gate_categories.cjs`（§12 间接锁） | 124 通过 / **6 失败**（A2 键序 + C1/C2/C4 门数硬编码 + D1 PT333 快照陈旧，见 factor-checks §0.4） | spec §12 未标基线红；验收不得把它当全绿门 |

### 0.3 独立探针（反例与关键数值）

| 探针 | 实测结果 |
|---|---|
| `judgeCheatFactor()` / `(null,{ruleset})` | `{"status":"analyzed","grade":"healthy","reasons":[],levels 10 键全 null,buckets 10 键全 null,anchors 57 键全 null,"model":"factor@CF1"}`；非 g23 ruleset 加 `rawGrade:"healthy",ruleset`；key 集 7 键 |
| `judgeActFrontFactorFull/四键` | null → `{act:null,sbw:null,wash:null,arm:null,trace:null,model:'factor@AF3'}` / 四键无 arm/trace；ZERODAY prebuilt → `{status:'assessed',act:'low',sbw:'none',wash:null,path:'reject_low',version:'AF3',model:'factor@AF3',arm:'near_dead'}`；trace 26 键 |
| `gateBuyPoint` factorMode | 返回 judged；stats `factorJudged=1,gateGraded=1,gateNoted=1,alwaysRechecks=0`；judge 抛错 → `{status:'fail',reason:'factor_error'}`、`factorErrors++`；disabled / invalid_token 短路 |
| `actFrontRoute` | low/ultra/high/mid/未知 × burst × wash × coldStage × stallRestart 全组合优先序与 §8.4 一致（burst>restart>cold>reject；high wash strong→reject_wash；其余 mid_full） |
| `parseActivityExemptLevels` | 缺省/`null`→`['high']`；`[]`→空；`['high','ultra']`→集合；`'high'`/`['high',null]` 构造期抛出精确文案（与 §9.1 一致） |
| `_exemptDeniedReason` / `_applyActivityExempt` / `_isCheatExemptEligible` | 臂序 wash→dump_no_absorption(严格 <0.05)→dump_low_absorption(ratio 严格 <0.3)→burst_exit_sell_pressure(sbw=1∧≥30%∧≥0.3)→burst_bundled_wave(≥7)；矩阵 16 例全与 §9.7 一致；`0.3/0.1=2.9999999999999996` 不拦、`0.3001/0.1>=3` 拦；eligibility 8 组合一致 |
| `gate-layer` | `resolveGateActivation/gateUsage/cheatGateInfo(12 键)/compactCheatComputed/gateLayerBpPlan/decideGateLayer/t189SbwBurst` 主路径一致；**`cheatGateRow` fail/null value 与 spec 描述不符（见 B3）** |
| `evaluateStallRestart(null)` vs `({})` | `null` → `legs` 11 键全 `null`；`{}` → 11 键存在但值为 `undefined`（`JSON.stringify` 得 `{}`）；**spec §8.3 写「d=null/{} 全 undefined」错（见 B3）** |
| snapshot 合成例 | 空态 182 键；单 tick 缺失证据值全与 §3.4.1 一致；null-wallet 同块簇 `wallets=1`/等额簇 `wallets=1`；全 0 gap `spanSec=0,ticksPerMin=120,maxGapSec=null,idlePct=0`；avg 分母 ticks.length；dt 1.5s→2；`0.06154/0.06155` 不成簇；washPair 贪心 3 对 `67.333…/66.229…`；nearDump `qual=1,minAbs=0.05,sellers=4,sell=0.8,sec=8,same=0`；pumpStable 线性 5 点 `5/40/1/60/0.8/0`；pumpDump 表全一致（均匹配 §3/§10） |
| burst 合成 8 行（复现 spec 值所需钱包） | 若 t0/10/20 的 0.2 买与 t60/61/64/70 的波内买均由波钱包 d/e/f 承担（t70 也由 d）→ 与 §3.4.7 L342 全键值逐字一致（含 `burstWaveWalletNetBnb=1.55, SellBackPct=6.1`）；若 8 行用互不相同的钱包 → `burstWaveWalletNetBnb=0.9, SellBackPct=10`（spec 未给出钱包分配，示例不可复现） |
| 全部 null wallet 波窗内买入 | `_win>=2` 且买入行 wallet 全 null → `burstExitWaveEndDt=61, burstExitWaveBuyBnb=0.9, burstExitWaveWallets=0, burstWaveNetBnb=0.9`，仅 `burstWaveWalletNetBnb/SellBackPct/Avg/Median/SecSinceWaveEnd` 为 null；spec L327 的「全 null wallet → EndDt=null、BuyBnb=0」错 |
| 出口孤笔 `_win.length<2` | 10 个波族键为 null（FromDt/EndDt/BuyBnb/Wallets/SecSinceWaveEnd/WalletNet/SellBack/NetBnb/Avg/Median），`burstLastGapSec`/`burstExitVsLaunchPct`/`stallRestart*` 保留；spec 称「波族九键」 |
| `postStall` 无段内买入 | `span` 算、`buyBnb=0, buyerCount=0`，其余 **3** 键（Fresh/EqualCluster/MaxBlock）null；spec 写「其余四键」 |
| `countPumpDumps` | `[100,105,100.5,101,100.2]→{0,0,0}`；`[100×10,110,100,110,100]→{1,0,1}`；长度<3 null；opts 覆盖一致 |
| `act-judge` 边界 | `judgeActLevel({})→{act:null,arm:'no_evidence',trace:{spanSec:null,tickCount:null}}`；near_alive+idle70 保持 high；time_structure 压 high→mid；sparse_dust 覆盖 near_alive/near_decay→low；**coop_dump 提前 return，不被 sparse_dust 覆盖**；SBW 11 例一致；`LINES` 实际 28 键（spec 写 27） |
| `cheat-shadow-judge` | A/B/C 全部例与 §7 一致（含 `{}`→两题 null） |
| `cheat-grade` | A/E/L/M/N、降级、coldStage 79.9/80、N 9.9/10/null、L 24.9/25、ruleset 全一致 |
| mapper 异常 | `buildObservation({})`→TypeError `Cannot read properties of undefined (reading 'slice')`；`answers=null` 或 `id:null`→**设计 Error**「现象题 … 答案缺失或无概率分布: null」；空 probabilities→TypeError reading 'bucket' |
| state-builder | ZERODAY `promptChars=8942`、`truncated`、关键行/格式均一致；`meta.name=30000X`→`promptChars=20048, hardCap=true`，前缀一致；`shortWallet('0x123')` 实测 `'0x123…x123'`（spec 写 `'0x123…0x123'`） |
| `_cheatBurstForBp` / 57 键缺口 | `levelsFromObservation` 57 键缺失 `burstPreSegBnbPerMin/TicksPerMin、burstLastGapSec、burstExitWaveFromDt/EndDt/BuyBnb/Wallets、burstSecSinceWaveEnd、burstWaveSellBackPct、burstWaveWalletAvgBnb/MedianBnb、top1Top2HoldCircPct、top3HoldCircPct`（以及已登记的 `routerEntryBuyPct/posHolderCount`）；详见 B2 |
| 服务级 CD410 可达性 | 构造 17 行（15 笔早期买 + t620 买 0.1 + t621 卖 0.4，burstPreSegBnbPerMin=0.06、Ticks=2、burstExitSegBuy=0.1/Sell=0.4、routerEntryBuyPct=0→N unhealthy）走 `gateBuyPoint` 全链：`res.anchors` 无 burstPreSeg（undefined），结果 **healthy + exempt activity_high**；直接以完整 anchors 调 `_applyActivityExempt` → **unhealthy + exemptDenied:'sell_driven_activity'**；详见 B2 |

---

## 1. 已核对一致（无需修改的主体）

1. **cheat-snapshot §3**：182 derived 键名/键序、38 个常量值与行号、`buildSnapshotFromRows` 重排/时间基准/dt/tick 15 字段/`anchor`/`capped`/浅拷贝、`aggregateWallets` 12 字段与稳定降序、`computeDerived` 全部 13 组公式（全量计数、块/等额/精确等额/脉冲、持仓/对敲、top1/top2/circ/HHI/entities、famous、活跃度/时间衰减/临近段/尾窗/背景、stallRestart/burst 单段波/流量簇/捆绑、spike、postStall、creator 三域/peak、clusterRoundTrips、priceArc/athVsLaunch、pumpStable、nearDump、countPumpDumps）主体均与源码一致；ZERODAY 全量实测匹配。
2. **§4 state-builder**：常量、`fmtBnb/fmtBnbFine/fmtPrice/fmtDt` 边界、六段顺序与文案、PRECOMPUTED 21 项条件渲染、TICKS/WALLETS 截断、判定指引 5 行、20000 硬帽前缀（总长 20048）与 ZERODAY 8942 均一致（仅 `shortWallet` 示例错误）。
3. **§5 mapper / §6 grade / §7 shadow-judge**：题 id 域、argmax 平手规则、90 anchors 键集/pct-num 分类、容缺语义、设计异常文案、10 levels/10 buckets/57 anchors、10 个 levels 键与 57 白名单、grade A/E/L/M/N 与降级、ruleset 三值与版本串、strongbackerShapeHit 9 例、42 票黄金集 agree/diffs/rulesets、shadow 22 例全部一致。
4. **§8 act-stage / act-judge / stall-restart（除 null 语义与重复归属） / actFrontRoute**：常量/边界、判序 7 步、trace 26 键、sparse_dust、时间结构、burst 反锚、SBW 11 例、stall 9 条 fail 顺序、actFrontRoute 优先序均一致。
5. **§9 CheatCheckService**：构造默认/归一化/fail-fast、`gateBuyPoint` factor 分支、`_factorGate` 异常 fail-open、`evaluateActFront` factor/prebuilt/chain/minTicks/no_cheat_derived/coldStage/stallRestart、`_pullTicks` mem hit 形状、`_pullTicksDb` tail/head 去重/锚=tail 行数、`_shadowAudit` 对齐与 digest、`_normalizeMeta`/`_loadCreateMeta`、`_writeRow` row+digest 全键、豁免/denied 五臂与 `_applyActivityExempt` 矩阵、`alwaysRecheck` 仅 Jev v1 等，主体与源码一致。
6. **§14 结构/切片之外的 Rust 建议**：richer-core 复用点（routers/act_stage/cheat_level_scores/launch_price/jsnum）、IndexMap/稳定排序/`to_fixed(4)` 桶键、常量单点（`BURST_CONTEXT_PRESEG_*` 0.5/6）方向正确。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. 违反 Lead 归属裁定：与三份 M3 spec 重复定义且已产生冲突

**Lead 裁定**：与 `factor-checks` / `tpa-sell-gate` 重叠模块（`factor-responders` / `gate-layer` / `stall-restart` / `prepareGateLayer` 契约）**只引用不重复定义，由 Lead 统一归属**。

**位置**：
- §1 表 L24（stall-restart「全量」+ 目标 `cheat::stall_restart`）、L25（factor-responders「本 spec 覆盖」+ `cheat::responders`）、L27（gate-layer「本文只锁接口」但目标 `richer-strategy::gate_layer`）、L28（prepareGateLayer 目标 `richer-analysis::gate_layer_prep`）
- §8.3 L702–719（`stall-restart.js` 全量常量/`evaluateStallRestart`）、§8.4 L721–734（`actFrontRoute`）
- §9.2 L782–791（gate-layer 全部函数/cheat 段/行装配）、§9.4 L817–831（`prepareGateLayer` 逐条契约）
- §14.1 L1097–1127（`cheat/responders.rs`、`cheat/stall_restart.rs`、`service_contract.rs`）、§14.2 C5/C7
- §13 #8 L1075、#10 L1081–1087、#12 L1089

**对撞文档**：
- `factor-checks.md` §1.2（L89-91）/§3（L646-707）完整拥有 `factor-responders.js`，§1.3/§4（L709-860）完整拥有 `gate-layer.js`（含 cheat 段、`cheatGateInfo`/`compactCheatComputed`/`cheatGateRow`/`t189SbwBurst` 与全部公式），§12.1 落 `factor_responders.rs`/`gate_layer.rs`；
- `tpa-sell-gate.md` §1.1 表（L47）与 §3.6.5（L1053–1072）完整拥有 `stall-restart.js`（常量/legs/fail 顺序/下游），§7.1 落 `sell_side/stall_restart.rs`；
- `buy-point-analysis.md` §3.5.2（L677–692）完整拥有 `prepareGateLayer`（含「门层零 DB 读」精确边界 Q-BP-5）。

**已产生的事实冲突（不修会双份漂移）**：
1. **`evaluateStallRestart` null 语义**：本 spec §8.3 L707 写「`d=null/{}` → 全 undefined」；JS 实测 `evaluateStallRestart(null)` → `legs` **11 键全 `null`**；`evaluateStallRestart({})` → 11 键存在但值 `undefined`（JSON 省略为 `{}`）。`tpa-sell-gate.md` §3.6.5 写的是正确的（`d=null` 得 null；`d=undefined`/`{}` 得 undefined；`srNull.legs` 11 键全 null）。
2. **`cheatGateRow.value`**：本 spec §9.2 L790 写「未判定 → `未判定（status: reason）`」；JS `gate-layer.js` L440-442 实际分支按 `cheat` 真值而非 `grade/status`：`cheat` truthy 且 `grade!=='healthy'` → `` `${grade}${skippedByAf?'·活跃度门让位':''}` ``（对真实 `_factorGate` fail 对象 `{status:'fail',reason:'factor_error'}`，`grade` 为 undefined → 值 `"undefined"`；`cheat=null` → `未判定（null）`）——`factor-checks.md` §4.7 L192 写的是正确的。
3. **Rust 模块/crate 归属冲突**：`cheat::responders` vs `factor_responders.rs`；`cheat::stall_restart` vs `sell_side/stall_restart.rs`（`crate-dependency-adjudication.md` L120 说 stall-restart 归 richer-analysis M3）；gate-layer 本 spec 写 `richer-strategy::gate_layer`、factor-checks §12.1 落 `richer-analysis/gate_layer.rs`；`prepareGateLayer` 本 spec 写 `richer-analysis::gate_layer_prep` 而 BP spec 归 `BuyPointCheckService`。
4. **prepareGateLayer「零 DB 读」措辞**：本 spec §9.4 L819/L822 与 factor-checks §7.1 写「零 DB / from() 0」；BP spec §3.5.2 L692 与兄弟 QA `qa-m3-spec-review-buy-point-analysis.md` B10 已指出：ctor 预载未完成时第 11 步 `_loadArbBotWallets()` 可能 await 一次 `gmgn_wallet_profiles` 查询（注入 `arbBotWallets`/预载完成才零查库）。三方需按同一文本统一。
5. **`actFrontRoute`** 在 §8.4 与本 spec §9.3 及 `factor-checks.md` §3.5 L694-698 三处重复定义（内容一致但归属未签）。

**正确期望**：按 Lead 裁定由 Lead 统一归属并只保留一处权威定义；本 spec 删除/改为引用：`factor-responders`→`factor-checks`、`gate-layer`→`factor-checks`、`stall-restart`→tpa-sell-gate 或由 Lead 另签（含 `SR_HOLDER_DUST_BNB` 消费方引用）、`prepareGateLayer`→`buy-point-analysis`；同步 §1 范围表、§13 fixture 归属、§14 模块布局/切片，并在 `ledger.json`/`test-matrix.json` 登记单一 owner。若保留任何重复摘要，必须标「非规范，以 owner spec 为准」并消除上述 4 处冲突。

---

### B2. `levelsFromObservation` 57 键白名单缺口清单不完整：CD410 经 service 不可达、BP67/FA 丢键

**位置**：§6.2 L580-582（57 键列表及「注意…不在白名单」）、§9.7 L919-925（CD410 `sell_driven_activity`）、§9.8 L954-959（投影与 OPEN-QUESTION）、§16 Q1 L1196-1198、§13 #5 L1072 / #9 L1079 / #11 L1088。

**JS 事实（Node 实测 + 源码对照）**：
1. `cheat-grade.js` L393-497 的 `levelsFromObservation` 只挑 57 键，除 spec 已列的 `routerEntryBuyPct`、`posHolderCount` 外，还**丢掉**：
   - `burstPreSegBnbPerMin` / `burstPreSegTicksPerMin`（`cheat-result-mapper.js` L352-353 的 90 键有它；`CheatCheckService.js` L1369-1370 也传进了 `obs.anchors`）；
   - `top1Top2HoldCircPct` / `top3HoldCircPct`（`bpHolderConcentration` 的 7 个输入里另 2 个，与 `posHolderCount` 一起丢；因 `posHolderCount=null` 早退，当前结果恒 null 但清单仍应列全）；
   - `burstLastGapSec`、`burstExitWaveFromDt/EndDt/BuyBnb/Wallets`、`burstSecSinceWaveEnd`、`burstWaveSellBackPct`、`burstWaveWalletAvgBnb/MedianBnb`（这些正是 `AbstractTradingEngine._cheatBurstForBp` L2064-2082 读取的 BP67 additive 字段）。
2. **CD410 生产不可达**：`CheatCheckService._applyActivityExempt` L1136-1148 的 `sell_driven_activity` 腿读 `res.anchors.burstPreSegBnbPerMin/TicksPerMin`；而 service 的四个出口（`_chain` L1486-1488 `levelsFromObservation(obs)` → `_stickyResult` L319-327 / `_blockedResult` L1659-1671 取 `_lastGrade` / `_chain` 返回）全部只带 57 键 anchors。`_writeRow` digest 虽以 90 键 `obs.anchors` 落库（L1950-2007），但 bootstrap 恢复（L1719/L1732）再走 `levelsFromObservation` 又丢回 57 键。
   - **端到端反例（已实测）**：17 行夹具（15 笔早期小买 + t620 买 0.1 + t621 卖 0.4 → `burstPreSegBnbPerMin=0.06, burstPreSegTicksPerMin=2, burstExitSegBuyBnb=0.1, burstExitSegSellBnb=0.4, routerEntryBuyPct=0` → grade `unhealthy N_no_retail_entry0.0`）走真实 `gateBuyPoint`：`res.anchors.burstPreSeg*=undefined`，最终返回 **`grade='healthy', exempt={code:'activity_high', originalGrade:'unhealthy'}`**；同一结果对象换成完整 anchors 直接调 `_applyActivityExempt` → **`grade='unhealthy', exemptDenied='sell_driven_activity'`**（与 `_test_cheat_gate_engine` H 段直接注入完整 anchors 的用法一致——测试 H 掩盖了该缺口）。
3. **BP67 桥接丢键**：`_cheatBurstForBp(cheatInfo)` 读 `an.burstLastGapSec/exitWaveBuyBnb/exitWaveWallets/secSinceWaveEnd/waveWalletNetBnb/waveSellBackPct/waveWalletAvgBnb/waveWalletMedianBnb`，经 service 返回的 `info.anchors` 永远 undefined → 这 8 键恒 null（仅 `burstMaxGapSec/burstWaveBuyBnb/burstWaveWallets/burstExitVsLaunchPct` 在 57 内）；BP state `[ANCHOR]` 只能回退旧键。spec §9.7 未提及 `_cheatBurstForBp`/BP67 桥接消费面。

**正确期望（按 Lead「JS quirk 默认逐位复刻」）**：
- 在 §6.2 完整列出 90→57 丢键全表（33 键），在 §9.7/§9.8/§16 明确登记：**CD410 `sell_driven_activity` 仅在直接传入完整 anchors（测试/纯函数调用）可触发，经 service `_chain`/`_sticky`/`_blocked`/bootstrap 路径不可达**；`_cheatBurstForBp` 8 键经 service info 恒 null；`top1Top2HoldCircPct/top3HoldCircPct` 同缺（当前被 `posHolderCount` 早退掩盖）；**不修 JS、Rust 逐位复刻**（不得把 burstPreSeg 加回 57 键）。
- §13 fixture 增加两臂：`_applyActivityExempt` 完整 anchors 期望 `exemptDenied:'sell_driven_activity'`；service 端到端同夹具期望 `healthy/activity_high`（并断言 `anchors` 无 burstPreSeg）。`fa_projection_shape`/`gate_layer_cheat` 补 `_cheatBurstForBp`/service info 输入形状期望。

---

### B3. 接口/边界行为与 JS 实测不符（会直接打挂 fixture 或误实现）

| # | spec 位置 | 现文 | JS 实测 / 源码 | 正确期望 |
|---|---|---|---|---|
| 3.1 | §8.3 L707 | `d=null/{}` → legs 全 undefined | `stall-restart.js` L69-81 `d && d.x`：`null`→11 键全 `null`；`{}` / `undefined`→11 键存在但值 `undefined`（JSON `{}`） | 区分 null vs undefined；fixture 用 `$jsUndefined` 编码；若按 B1 改引用则同步 owner spec（tpa-sell-gate 已正确） |
| 3.2 | §9.2 L790 | `cheatGateRow`: 「未判定 → `未判定（status: reason）`」 | `gate-layer.js` L440-442：`cheat` truthy 按 `grade==='healthy'? '恒放行（无专属判据）' : `${grade}${skippedByAf?'·活跃度门让位':''}``；`cheat` falsy → ``未判定（${cheat&&cheat.status}${cheat&&cheat.reason?`: ${cheat.reason}`:''}）``。实测 `cheat={status:'fail',reason:'factor_error'}` → value `"undefined"`；`cheat=null` → value `"未判定（null）"`；`cheat=null` 但 `computed` 是 `{status:'fail',reason:'no_result'}` 时行值仍 `"未判定（null）"` | 按源码分支逐字锁；`gate_layer_cheat.json` 必须录 assessed healthy / cheat / unhealthy / fail / null 五态的 row.value、cheatCheck 段的 `grade` 为 `undefined`（JS 对象有键、JSON 省略）等 |
| 3.3 | §9.3 L815 | AF 挂点「异常/non-assessed → fail-open pass=true（`info:{status:'error'}`）」 | `AbstractTradingEngine.js` L2773-2838：仅 `catch` 返回 `{pass:true,skipCheat:false,info:{status:'error',reason}}`；**non-assessed**（`insufficient_ticks`/`fail`/`disabled`/`timeout_fail_open`/Jev assessed act=null path=fail_open）返回 `{pass:true, skipCheat:<仅 assessed skip path 为 true>, info: res}`（原 status/reason/anchorTickCount 等）；`!_actFrontGateEnabled || !service || !service.enabled` 早退 `{pass:true,skipCheat:false,info:null}`；policy `actFront==='pass'` 写 metadata 后返回 `{pass:true,skipCheat:false,info:{status:'policy_pass',policy:'actFront:pass'}}` | 区分 5 种出口形状；`info` 为原 `res`（不是 error）；补 early-return info:null 与 assessed skipCheat 判定 `res.status==='assessed'` 条件 |
| 3.4 | §3.4.7 L327 | 「`_win>=2` 但 `_buyRows` 空或 `_waveWalletBuys` 空（如全卖或全 null wallet）：`burstExitWaveEndDt=null`、`burstExitWaveBuyBnb=0`、`burstExitWaveWallets=0`，wallet 族键 null」 | 全卖：EndDt=null/BuyBnb=0/Wallets=0/netBnb 可负、wallet 族 null。**全 null-wallet 买入**：`burstExitWaveEndDt=末买 dt(61)`、`burstExitWaveBuyBnb=0.9`、`burstExitWaveWallets=0`、`burstWaveNetBnb=0.9`，仅 `burstWaveWalletNetBnb/SellBackPct/Avg/Median/SecSinceWaveEnd` null（探针实测）；`burstExitWaveFromDt` 仍为首行 dt | 分成「无 BUY 行」与「有 BUY 行但钱包全 null」两分支写清；fixture 补该边界 |
| 3.5 | §3.2 L120 / §16 | `dt = Number.isFinite(ms) && baseMs !== null ? Math.round(...) : null` 仅给公式 | 首行 `block_time` 不可解析且无 createdAt/非法 → `baseMs=NaN`；后续 **ms 有限**行 → `dt=NaN`（不是 null）；首行 ms 不可解析→null。`dts` 仅滤 `!==null/undefined` → NaN 行进入 dts/waveTicksAll；实测 [null,NaN] 时 dts=[NaN] 各类活动度 null；多行可致 `spanSec/ticksPerMin/idlePct=NaN`、`activityLevel='mid'`、波窗含 NaN 行 | 在 §3.2/§2.6/§16 写明 baseMs=NaN quirk 与 NaN dt 穿透下游的语义；fixture 录入 P-NaN 例（`$jsNumber` NaN）；不得改成 null（Lead 裁定逐位复刻） |
| 3.6 | §9.5 L837-838 | mem miss「→ 回落 `_pullTicksDb`」 | `CheatCheckService.js` L1773：`return this._pullTicksDb(token, anchorMs);`（anchorMs 必须透传） | 明文写 `_pullTicksDb(token, anchorMs)`；fixture 校验 mem miss 带 anchorMs 时 lte 截窗仍生效（否则回测前视） |

---

### B4. 迁移范围/验收口径自相矛盾（§11 vs §1/§9.5/§13；BacktestEngine 表述）

**位置**：§1 L26（scope 含 `_pullTicks*`/`_shadowAudit`/观测行落库形状）、§9.5 L833-855、§9.6 L887-896、§11 L1012、§13 #10 L1086、§14.1 L1124-1126；§11 L1019。

**问题**：
1. §11 L1012 把 `_pullTicksDb`、`_writeRow 落 cheat_detection` 列入「**Jev v1 链路（不迁）**」，但：
   - §9.5 定义 `_pullTicksDb` 查询序列/tail/head/锚=tail；§13 #10 L1086 明确要求录制 `_pullTicksDb 查询序列（supabase 链式桩…）`、`_shadowAudit digest/对齐`、`_normalizeMeta`、`_loadCreateMeta`、`_writeRow row+digest 全键（含 jev_prompt/isFirst/persist=false）`的 Rust fixture；
   - 且 v2 因子路径 `_actFrontFactorChain`（非 prebuilt）→`_actFrontPull`→`_pullTicks` 在 mem miss 时也走 `_pullTicksDb`（只是 M5 门层 prebuilt 路径不走）。
   需二选一并全篇同步：**(a)** 明确这些是「纯形状/查询规划/摘要构建」迁移、Jev 驱动状态机不迁；或 **(b)** 明确 §13 这些条目降为 `jsOnly`/不迁、Rust 只保留 §11 列出的纯函数。绝不能一边写不迁一边列为 Rust 必录 fixture。
2. §9.6 L878 等描述 Jev v1 `_chain`/`_bootstrapHistory`/sticky/blocked/inflight/awaitMs/late/alwaysRecheck/`_writeRow` 细节，但 §11 仅一句「不迁」；需把「保留的默认投影/失败语义/fail-fast」具体化成清单（如：构造期 `activityExemptLevels` 校验、`enabled=false` 默认、`persist`/`memSource` 配置默认、`_factorGate` 异常 fail-open、v2 不投影/不落表），并逐项标 `不实现`，避免 rust-dev 照 §9.6 实现整套 Jev 状态机。
3. §11 L1019「`BacktestEngine` 不跑 `CheatCheckService` Jev 链（无 `_runBuyEvaluation` Jev 链）」不准确：`BacktestEngine.js` 有 `_runBuyEvaluation`（L1097/L2901）且同时保留统一门层与原四挂点（L3169 起）；仅当策略包包 modules 为因子代（`_packFactor`）时 `factorMode=true`/`_gateLayerUnified=true`，v1 回滚包在 `signalGateReal=true` 下仍会构造 Service 并走 `_cheatGateEvaluateBinary`/`_actFrontGateEvaluate` 的 Jev 路径（persist:false）。应限定为「现役因子代包回测零 Jev；v1 包回滚基线不在本迁移验收」或明确 v1 回测行为不迁。

---

### B5. 规范数值例/计数/示例错误（fixture oracle 风险）

| 位置 | 现文 | JS 实测/正确期望 |
|---|---|---|
| §4.1 L476 | `shortWallet('0x123') → '0x123…0x123'` | `'0x123'.slice(0,6)+'…'+'0x123'.slice(-4)` = **`'0x123…x123'`**（slice(-4) 取末 4 字符 `x123`）。§13 #3 fixture 写「含 shortWallet('0x123') 重叠 quirk」须按实测真值录 |
| §3.4.6 L266 | `t=110 买 1、t=119..123 各买 0.5 → 3.19` | 5 笔（119..123）实测 **3.73**；`3.1875→3.19` 对应 t=110 买 1 + **t=120..123 四笔**各 0.5（tEnd=123）。须改例或改时间点并重录 |
| §3.4.7 L342 | 合成 8 行（未写钱包）→ `burstWaveWalletNetBnb=1.55, burstWaveSellBackPct=6.1` | 若各行钱包互不相同 → `0.9 / 10`；要得 `1.55 / 6.1` 需 t0/10/20 的 0.2 买与 t70 的 0.05 买均由波钱包（t60/61/64 的买钱包）承担。必须写全钱包分配，否则示例不可复现 |
| §8.2 L673 / §16 Q5 L1202 | sparse_dust「无条件，可能覆盖上面 1-3」/「无条件覆盖所有臂结果」 | `coop_dump` 在步骤 1 **提前 return**，不被覆盖：实测 `sellWallets=12,t10BuyN=0,ticksPerMin=10,avgTradeBnb=0.01` → `ultra/coop_dump`。应改「覆盖步骤 2-3/near_decay·near_alive·near_dead；不覆盖 coop_dump」 |
| §5.2 L537 / §10 L990 | 「缺现象题 → TypeError（非设计文案）」 | `answers={}`（键缺/undefined）→ TypeError `.slice`；**`answers=null` 或 `answers[id]=null` → 设计 Error**「现象题 id 答案缺失或无概率分布: null」。fixture 必须分别录 `{}`、null、空 probabilities；另 `_activityLevel`/`_stallBurst` 空 probabilities 也抛 `TypeError … reading 'bucket'`（未登记） |
| §3.4.9 L373 | 有段无买入 → 其余**四**键 null | 其余 **3** 键 null（FreshBuyerPct/EqualClusterPct/MaxBlockBuyPct）；实测 `span=0,buy=0,buyerCount=0` |
| §3.4.7 L318 / §10 L984 | 出口孤笔 → 波族**九**键 null | 实际 **10** 键 null：`burstExitWave{FromDt,EndDt,BuyBnb,Wallets}`、`burstSecSinceWaveEnd`、`burstWaveWalletNetBnb`、`burstWaveSellBackPct`、`burstWaveNetBnb`、`burstWaveWalletAvgBnb`、`burstWaveWalletMedianBnb`（仅 stallRestart 族与 `burstLastGapSec/burstExitVsLaunchPct` 保留） |
| §8.2 L654 / L659 | `LINES` 27 键；trace 25 个数值锚 | `Object.keys(LINES).length=28`；trace 26 键（spec 自己列了 26 个名字，计数少 1） |
| §3.1 L105 | 导出 `+26 个常量` | `Object.keys=28` = 7 函数 + **21 常量**（EQUAL_AMOUNT_MIN_BNB … ROUTER_ENTRY_MIN_BUYS） |
| §5.3 L558 | `burstPreSeg*` 位于 `burstWaveBundleAdjPairSum` 后、`burstWaveSeg*` 前 | 源码实际顺序：… `burstWaveSegSellPct`(L347-349) → `burstPreSegBnbPerMin/TicksPerMin`(L352-353) → `burstWaveBundleMaxWallets/AdjPairSum`(L356-357)（该括号句前后颠倒） |
| §9.8 L958 | 「FA 56+2 键全 null」 | 本模块 59 键（57+2）= **56 null + 3 zero**（`cheatUnhealthyGrades/cheatBlocked/cheatStrongbackerLike`）；§11 L1013 写的是准确的，§9.8 应改同文（勿写「56+2 全 null」） |
| §6.4 L613 | `expect ∈ {cheat,unhealthy,healthy,strongbacked,unclear}` | 实际 `cheat-grade-golden-42.json` 42 例 expect 仅 `{cheat:23, unhealthy:11, healthy:8}`；如保留其它域请标「工具链历史域」 |
| §14.1 L1101 | 版本常量 `G24/CF1/AF3/AF3/SB1` | 重复 `AF3`（应 G24/CF1/AF3/SB1，或 G24/CF1/AF3/AF3？核对 owner） |

---

## 3. 非阻断勘误与细节建议

1. **§9.7 L944 引擎清仓接口顺序/文案**：源码 `_cheatGateHardReject`（`AbstractTradingEngine.js` L2035-2047）顺序为：`if(res) updateSignalMetadata(cheatCheck)` → `_cheatBlockedTokens.add` → warn → `await _cheatExitPosition(tokenAddress,'cheat 判定',nowMs)` → `updateSignalStatus(signalId,'failed',{message:'作弊盘门拒买: cheat [' + codes + ']', reason:'cheat_gate_cheat'})`。spec 写成 add→metadata→status→exit 且写 `cheat_gate_cheat [codes]`，与源码顺序/字段位置不符（若 M5 按 spec 文案对拍会 diff）。
2. **§9.6 L878 `_chain` 冷却返回缺 `strongbackerLike`**：源码 step 3 返回 `{status:'fail', reason:'cooldown', strongbackerLike: ...}`；spec 仅写 `{status:'fail', reason:'cooldown'}`（step 2/6 上写了该键）。Jev v1 不迁则仅文档订正。
3. **§9.2 L775-781「零进程态」措辞**：`gateBuyPoint` factor 路径确实零 per-token 状态/零落表/零拉数，但会改 `stats.gateNoted/factorJudged/gateGraded/factorErrors`；建议改为「零 per-token 进程态（stats 计数除外）」。
4. **§9.2/§9.3 未提 `_actFrontGateEvaluate` 早退分支**：`_actFrontGateEnabled !== true || !service || !enabled` → `{pass:true, skipCheat:false, info:null}`（不落 metadata）；B3.3 修正时一并写入。
5. **§9.3 L897 `_actFrontChain` 统计**：Jev AF 链读档成功后 L632 会 `stats.analyzed++`（与 cheat `_chain` 同计数），spec 未提；仅影响 Jev v1 观测。
6. **§9.5 L850 `_shadowAudit`**：源为 `_chain` 内 fire-and-forget `this._shadowAudit(token, pull0)`（仅 `pull0.fromMem && _auditShadow`），异常全吞 `shadowErrors++`；若 Rust 抽为纯规划，需明确 `shadowDigest` 字段顺序与 `${r.price_outlier ?? false}`（`null`→`false`、字符串沿用原值）语义。
7. **§3.4.7 行 304「burstWaveWallets 无买可为 0」**：若波窗内全是卖行且 wallet truthy，`bestWalletN` 可 >0（窗口钱包数含卖行）；建议改为「无 wallet 行才为 0，全卖窗可为 >0」。
8. **§2.4 / §3.4.3 router-only 簇边界**：`sbMembers`/`eqMembers` 收集原始 `t.wallet`（未剔 router），仅因 `posNet` 无 router 键贡献 0；若簇全为 router 钱包，`bundleMembers.size>0` 而 `bundleBuyPct` 可为 0（非 null）、`clusterHoldSupplyPct` 可 null。建议在 §2.4 的「不进/照进」表补一句，避免 Rust 用「先过滤 router」实现产生 null/0 分叉。
9. **§3.4.6 时间衰减例**已列 B5；`normMin=(60*(1-exp(-2)))/60` 实测 `0.8646647167633873` 正确。
10. **§4.2 L520/§13**：`meta.name=30000` hardCap `promptChars=20048` 已实测正确；单 tick「1952 chars」依赖精确 tokenMeta，fixture 须由 JS 录制。
11. **§9.8 L954 `bpHolderConcentration` 描述**：除 `posHolderCount` 外 `top1Top2HoldCircPct/top3HoldCircPct` 也不在 57 键（B2）；且 `judgeHolderConcentration` 在 `holders===null` 首行返回 `{level:null}`，所以当前 FA 经 service 恒 null（direct `setCheatFactors` 注入完整 AN 才出数值，`_test_cheat_gate_engine` D 是后者）。
12. **§8.2 `judgeActLevel` / `judgeStallBurstWave` 入参 null**：默认参数仅覆盖 `undefined`；`judgeActLevel(null)`/`judgeStallBurstWave(null)` 会读属性 TypeError；上游 `judgeActFrontFactorFull` 已挡 null。若 fixture/调用方可能传 null，建议注明或加用例。
13. **§9.1 `_createMetaCache`**：constructor 未初始化（lazy 在 `_loadCreateMeta` L1910），spec §9.1 表已注明 lazy，无误；仅 fixture 需知道首次 `_loadCreateMeta` 才建表。
14. **§10 L999 `sell_driven` 浮点边界**：`0.3001/0.1 = 3.0009999999999994`（实测）；`0.1*3 = 0.30000000000000004`；spec §16 Q6 表述「实际两者均 false」正确（`0.3/0.1>=3` false 且 `0.3>=0.1*3` false）。
15. **§11 L1012 `_pullTicksDb` 与 Jev 语法**：即使按 (a) 保留，也应把 `_pullTicksDb` 从「Jev v1 链路（不迁）」括号中移出或限定「Jev 状态机驱动部分不迁」，否则与其 §9.5/§13 #10 的规范与 fixture 要求矛盾（见 B4）。
16. **§15.2 间接锁 `_test_factor_gate_categories`**：当前基线 124/6 红（见 0.2）；若列入对拍锚，请像 T4b §8.3 一样标基线红与原因，不要写「必须保持现有绿灯」。

---

## 4. Fixture / harness / fake clock 评估

**总体**：§13 的 11 组 fixture 覆盖面与字段粒度总体很好，绝大多数期望可由真实 JS 模块直接录制（`cheat-snapshot`/mapper/grade/shadow/act-judge/stall-restart/responders 均零 DB 纯函数；`service` 用内存桩）。但实施前需补以下项：

1. **跨 owner 拆分**：按 B1，fixture 归属应与 Rust owner 一致：`service_v2`/`service_exemption` 中 `prepareGateLayer` 归 BP spec、`judgeCheatFactor`/`judgeActFrontFactor*` 归 factor-checks、`evaluateStallRestart` 归 tpa-sell-gate（或 Lead 裁定），避免同一 case 两 spec 双录/漂移；`gate_layer_cheat.json` 归 factor-checks owner。
2. **白名单缺口用例（B2 必加）**：
   - `levelsFromObservation` 57 键白名单断言应把 `burstPreSegBnbPerMin/TicksPerMin`、`top1Top2HoldCircPct/top3HoldCircPct` 列入「缺席」断言（与 routerEntryBuyPct/posHolderCount 同一测试）；
   - CD410 双路径 fixture：直接完整 anchors → `unhealthy/exemptDenied:'sell_driven_activity'`；service `gateBuyPoint` 端到端同输入 → `healthy/exempt activity_high`（并断言返回 anchors 无 burstPreSeg）；
   - BP67 `_cheatBurstForBp` 输入为 service 57 键 anchors 时 8 个 additive 字段 null、4 个旧键有值（M5/BP 契约）。
3. **接口边界 fixture（B3 必加）**：
   - `evaluateStallRestart(null)`（legs 11 键全 null）与 `evaluateStallRestart({})`（键存在 undefined，`$jsUndefined` 编码）双例；
   - `decideGateLayer`/`cheatGateRow` 五态（healthy / cheat / unhealthy / `{status:'fail'}` / `null`）的 row.value 与 cheatCheck 段键（`grade:undefined` 的序列化必须按编码约定）；
   - `_actFrontGateEvaluate` M5 挂点形状：policy_pass / early-disabled(null) / catch(error) / reject_low / burst_exempt / insufficient_ticks 等各出口；
   - `dt=NaN`（首行 block_time 不可解析 + 后续合法行）完整 derived 子集（`$jsNumber` NaN，不可用 JSON null 代替）；
   - `_pullTicks` mem miss + anchorMs：抓取 `_pullTicksDb` 调用的 `(token, anchorMs)` 与 `.lte('block_time', iso)`；
   - 全卖窗 / 全 null-wallet 买窗 / 出口孤笔（10 键）/ 无买入 postStall（3 键）各例。
4. **fake tick / fake clock 设计未落地**：`CheatCheckService` 的 settle 竞速（`waitIdle`+`setTimeout`）、`awaitMs` 竞速/`late`、`_pullTicks` miss 的 `sleep(_settleFlushMs)`、`_shadowAudit` 的 `sleep(_settleDelayMs+2000)` 均依赖真实定时器；`deps.now` 仅覆盖冷却时间戳。§13 #10 只写「用注入 now/timer 或纯形状函数」，不可直接录确定性 fixture。建议：
   - v2 现役路径（factorMode `gateBuyPoint` 同步返回；`evaluateActFront` prebuilt 无定时器）优先用纯函数 fixture，不碰定时器；
   - 对 `_pullTicks`/`_pullTicksDb`/`_shadowAudit`/`_normalizeMeta`/`_loadCreateMeta`/`_writeRow` 拆出纯规划函数（`watermark_of`、`latest_quote_token`、`shadow_digest`、`shadow_align`、`normalize_meta`、`write_row_row_and_digest`、query plan），以确定性输入对拍；
   - 若必须测 `awaitMs`/`late`/settle，服务需支持注入 timer/sleep（`deps.setTimeout`/`sleep`），fixture 用假时钟推进；Jev v1 若不迁则仅 `jsOnly` 录制，不进入 Rust 验收。
5. **42 票黄金集 / 状态 / 映射**：fixture 由本地 `cheat-grade-golden-42.json` 直接录制（不读 DB）；须同时锁 `agree=28` 与 `diffs14` 列表；`levelsFromObservation` 57 键、`buildObservation` 90 键的顺序按 JS `Object.keys` 录制。
6. **合成例可复现性**：B5 的 burst 8 行、time-decay 例、shortWallet、postStall 计数、sparse_dust/coop_dump 例需按修正后文本生成；burst 例写明每个 tick 的钱包；`mapping` 例需含 `answers=null` vs `{}` vs 空 probabilities 三态。
7. **测试锚与基线**：直接作弊 12 个测试全绿（计数逐项见 §0.2）；`_test_cheat_mem_pull_ticks` 本地 env fail，Rust 侧用纯行环夹具（D4 partial/60min 清扫语义引用 collector spec）；`_test_factor_gate_categories` 现有 6 红（陈旧断言）需标基线红或按同时段 factor-checks 报告处理，不混入本片实现回归。
8. **停用依赖隔离**：Rust crate 不应引用 JevClient/cheat-questions/GMGN/OPB/gang/collector 构造；`cheat-snapshot` 唯一外部数据为 `config/rosters/famous-copy-wallets.json`（需显式注入/缺省路径，缺失→null）；`launch-price`/`routers`/`act_stage`/`cheat_level_scores`/`jsnum` 均走 richer-core。

---

## 5. 未决风险

1. **跨 spec 归属未签**：B1 四项 + `actFrontRoute` 重复；若 Lead 不在派工前锁定单一 owner 并同步 `ledger.json`/`test-matrix.json`，rust-dev 会双写 `factor_responders.rs`/`cheat::responders`、`stall_restart.rs` 等，验收口径也会打架。
2. **CD410/BP67 白名单缺口**：若不在 spec 明确「逐位复刻不修」，实现者很可能把 `burstPreSeg*` 加回 57 键（看似修复 arm，实则与 JS 对拍在 service 路径全面不符）或把 `_applyActivityExempt` 直接接 `obs.anchors`；B2 的 service-vs-direct fixture 是唯一保险。
3. **`dt=NaN` / 非有限数编码**：`cheat-snapshot` 中 `dts` 仅按 `!==null/undefined` 过滤，`baseMs=NaN` 时下游 `spanSec/ticksPerMin/...` 可批量变 NaN；fixture 比较器必须支持 JS NaN（不能按标准 JSON null 处理），否则随机 fuzz 必现假差异。
4. **`jsnum` 依赖边界**：state-builder 的 `toFixed/toExponential` 与 `cheat-snapshot` 多处 `toFixed`/`+str` 全依赖 `richer-core::jsnum`；`qa-m1-core-leaves-verification.md` 最新结论 PASS（BigInt/parseInt 已闭合），但本片仍需确认 target 提交的 `jsnum` 已合入（T4b 当时曾因该闸门悬置）。
5. **`_test_cheat_mem_pull_ticks` 无法本地跑**：其 collector 行环/清扫/partial 逻辑本次只做静态核对（源码与测试断言文本一致），未实际执行；Rust 行环夹具/M5 注入需在 collector spec/集成阶段验证。
6. **Jev v1 语义留档冗余**：§9.6 大段 Jev 状态机细节即使标「不迁」仍有被误实现风险；若保留，建议加醒目「非 Rust 实现范围」框与 §11 逐项清单对齐。

---

## 6. 放行条件与结论

**`cheat-analysis.md`：NEEDS-FIX。**

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | 与 factor-checks/tpa-sell-gate/buy-point-analysis 重复定义且冲突（stall-restart null 语义、cheatGateRow 分支、Rust 模块路径、prepareGateLayer 零 DB 措辞、actFrontRoute 三处）；违反 Lead「只引用不重复定义」裁定 | §1 L24/25/27/28、§8.3 L707、§8.4、§9.2 L790、§9.4、§14.1/14.2、§13 #8/#10/#12 |
| B2 | 57 键白名单缺口登记不全：CD410 service 路径恒不触发（仅完整 anchors 直调触发）、BP67 `_cheatBurstForBp` 8 键恒 null、bpHolder 另 2 键缺失；须全表登记并按 JS 复刻 + 双路径 fixture | §6.2 L580-582、§9.7 L919-925、§9.8 L959、§16 Q1、§13 #5/#9/#11 |
| B3 | 接口/边界与 JS 不符：stall-restart d=null/{}、cheatGateRow fail/null、AF 挂点 non-assessed info、null-wallet 波窗、`baseMs=NaN→dt=NaN`、mem miss 未写 anchorMs | §8.3 L707、§9.2 L790、§9.3 L815、§3.4.7 L327、§3.2 L120、§9.5 L837-838 |
| B4 | 范围/验收矛盾：§11「不迁」vs §13 `_pullTicksDb/_writeRow/_shadowAudit` fixture；§9.6 Jev v1 细节未标非实现；BacktestEngine「不跑 Jev 链」对 v1 回滚包不成立 | §11 L1012/L1019、§13 #10 L1086、§1 L26、§9.6 |
| B5 | 数值例/计数错误（shortWallet、3.19 时间点、burst 合成钱包未定、sparse_dust 不覆盖 coop_dump、postStall 3 vs 4 键、波族 10 vs 9 键、LINES 28/trace 26、导出 21 常量、burstPreSeg 顺序、FA 56+2 措辞、golden expect 域、重复 AF3） | §4.1 L476、§3.4.6 L266、§3.4.7 L342、§8.2 L673/L654/L659、§3.4.9 L373、§3.4.7 L318、§3.1 L105、§5.3 L558、§9.8 L958、§6.4 L613、§14.1 L1101 |

> 修复后建议再做定向复审（无需重读全部公式）：核对 B1 归属后的引用/模块布局与三份 owner spec、B2 白名单全表与 CD410 双路径、B3 6 处边界文本、B4 §11/§13 对齐、B5 数值例重录；并同步 `ledger.json`/`test-matrix.json` 与 fixture 清单。本报告只创建本文件，未改任何 spec/源码，未 commit。
