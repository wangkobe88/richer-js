# QA 预审报告：M3 买入点位分析（buy-point-analysis）语义规格

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对目标 JS 源相对基线 `git diff 093732b3..HEAD` 为空（审阅期间 HEAD 已推进到 `25064d0c`，目标源文件未变）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-analysis/buy-point-analysis.md`（1024 行）
- 交叉参照：`richer-core/{fa-shared-constants,fa-pure-monitors}.md`、`richer-analysis/{point-type-routing,cheat-analysis,factor-checks}.md`、`tools/analysis-tools.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`、`CLAUDE.md` 买入点位分析段、Lead 先行裁定四条
- 方法：逐节对照 JS 源码（snapshot / state-builder / mapper / service / participant-profile / cheat-snapshot / gate-layer / factor-responders / factor-pre-buy-check / engine 接缝 / scripts/buy-point），独立运行 Node 零 DB 探针与相关 `_test_*.cjs` 重放；只写本报告，不改 spec/代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `buy-point-analysis.md` | **NEEDS-FIX** | 公式/门链/常量/导出/测试锚主体与 JS 一致且键盘实测吻合；但存在 **B1–B10** 阻断级问题：`dt=NaN` quirk 描述与 JS 实测相反、人工锚点集重建口径错误（两条锚点 locator 与 set 点数不同 + 一条 #mark 锚 + 一条 seqNo=null + entryShape 3 条非 1 条）、Lead 裁定（state-builder/Jev v1/LLM 停用 fail-fast）未落进 spec/fixture/验收、`evaluateFactorBp` persist 统计口径错误、嵌套 anchors 非有限数语义缺失、投影缺口清单不完整、矩阵 gateArms 事实错误、gate-layer/W3 公式错误、若干 fixture 无 JS oracle（CHIP_GATE_ENABLED=true、mapper_error、可控时钟），以及 BP-11/§5.7 与 tools/point-type/factor-checks 的跨 spec 归属冲突。 |

> 实测要点：目标源相对基线 diff 为空；snapshot 17 / mapper 15 / state 2 / participant-profile 5 导出与顺序逐项一致；`buyDerived` 76 键、`activity` 28 键、`win[W]` 11 键、`anchors` 146 键（键集与键序逐项与 spec §2.3/§3.4 完全一致）；rowsA 18-tick 探针值与 §3.2.24 一致；`detectSwings` 数值例、mapper 全部数值例（stuffing 7/8、pattern/entry/exempt/obsBlocked、未知桶文案、空 probabilities TypeError）一致；基线单测 15 个文件结果与 §0.3 表格逐项一致（含 2 个基线陈旧红与 588/43/19/136/120 断言数）。

---

## 0. 独立实测与探针记录（可复现，零 DB）

### 0.1 基线文件与单测重放

```
git diff 093732b3..HEAD --stat -- \
  src/market-analysis/{buy-point-snapshot,buy-point-state-builder,buy-point-result-mapper,BuyPointCheckService,participant-profile,cheat-snapshot,factor-responders,module-registry}.js \
  src/market-analysis/llm/buy-point-questions.mjs \
  src/trading-engine/core/gate-layer.js src/market-analysis/factor-pre-buy-check.js scripts/buy-point/
# 输出为空（HEAD=25064d0c，仅 docs/rust/其它并行会话改动）
```

| 测试 | 实测 | 对照 spec §0.3 |
|---|---|---|
| `_test_buy_point_lib.cjs` | 通过，脚本自报 588 断言（exit 0） | 一致 |
| `_test_buy_point_check_service.cjs` | 通过，43 断言（exit 0） | 一致 |
| `_test_participant_profile.cjs` | 19 passed / 0 failed | 一致 |
| `_test_factor_responders.cjs` | 136 通过 / 0 失败 | 一致 |
| `_test_gate_layer.cjs` | 120 通过 / 0 失败 | 一致 |
| `_test_factor_prebuy_check.cjs` | 19 passed / 0 failed | 一致 |
| `_test_crash_form_gate.cjs` | 30 通过 / 0 失败 | 一致 |
| `_test_launch_bundle_dom.cjs` | 26 通过 / 0 失败 | 一致 |
| `_test_dust_padded_crowd_arm.cjs` | 40 通过 / 0 失败 | 一致 |
| `_test_fp_arm_prune.cjs` | 162 断言通过 | 一致 |
| `_test_fp_arm_add_mix.cjs` | 59 通过 / 0 失败 | 一致 |
| `_test_cheat_market_reset.cjs` | 20 断言通过 | 一致 |
| `_test_backtest_mem_pullticks.cjs` | 11 断言通过 | 一致 |
| `_test_prior_buyers_gone_arm.cjs` | **基线陈旧红** 30 passed / 5 failed | 一致 |
| `_test_factor_gate_categories.cjs` | **基线陈旧红** 124 passed / 6 failed | 一致 |

### 0.2 Node 探针（关键输出）

| 探针 | 实测 |
|---|---|
| 导出 | snapshot=17（5 函数 + 12 常量）、mapper=15（1 函数 + 14 常量）、state=2（`buildBuyPointState,MAX_STATE_CHARS`）、participant-profile=5、service `module.exports={BuyPointCheckService,BUY_POINT_CHECK_DEFAULTS}` |
| `getFactorKeys`/快照键集 | `buyDerived` 76 键（顺序与 spec §2.2 逐项相同）；`activity` 28 键；`win[30/60/120]` 各 11 键；`chip` 13；`openSeg` 7；mapper `anchors` 146 键（键集与键序与 spec §2.3 逐项相同，无重复） |
| rowsA（`_test_buy_point_lib` 18-tick） | `dtBase=created, anchor.tickCount=18, tokenAgeSec=215, spanSec=210, currentVsAthPct=-20, secSinceAth=105, madeHigh120=true, chg5/10/30=6.67/6.67/14.29, maxChg5=null, maxDn5=-2.5, nearMaxUp5=null, nearMaxDn5=-2.5, launch=1e-9, curVs=60, athVs=100, minVs=20, gap=40, launchMinVsFloorPct=null, mcap=1.6/2/20, holders=7/-1, top1Buy=44.4, top1Sell=100, routerBuy=0, half=6/5/flat, burst={n:2,buyBnb:0.7,wallets:2}, bundled={block:1020,n:1,buyBnb:1,wallets:1,dt:20}, totalVolume=5.17, exactEq=0/[], dump=null/null, bigHolderSell=0, exitSeller=1, minRatio=null, oversell=0/0/8/null, firstBuy=0.5/11.2/5/CREATOR, launchSquad={waveWallets:1,domPct:0}, launchDefer={bigBuyBnb:2.8,sinceFirstTradeSec:210,minVsFloorPct:null,firstWaveCleared:false,laterHolders:3,famBlockPct:0}, swing points/legs、win30/60/120、openSeg、activity、chip 均与 §3.2.24 一致；`buildBuyPointState` promptChars=8451 |
| `detectSwings` | thr=20 → `points=[{dt:2,price:0.75,kind:'low'}]`；thr=15 → `[{dt:1,price:1.25,kind:'high'}]`、legs `[{1→3,-20}]`；`(1/1.25-1)*100=-19.999999999999996` |
| mapper 例 | 全门 neutral/gates_passed；stuffing 8→poor/stuffing_gate、7→neutral；pattern `famous_monopoly .91`→poor .91/pattern_gate；entry `crash .92`→poor .92/entry_gate；malicious_dump+tv50→neutral+exempt；tv5.17→poor .86/entry_gate；obsBlocked（dumpBlock.followBuyRatio=null）→不豁免；ratio=1.2→豁免；未知桶 throw `题 market_pattern 未知桶名 'golden_point'（题集/映射漂移——桶域须同步）`；空 probabilities → `TypeError: Cannot read properties of null (reading 'bucket')` |
| 空快照（`buildBuyPointSnapshot([],{})`） | `activity` 28 键全 null；`chip` 仅 `posHolderCount=0/buyersTotal=0`，余全 null；mapper anchors 有 **33 个非 null 0**（holdersNow=0、win30/60/120 各 9 个 0、exactEqualBlockMaxWallets=0、totalVolumeBnb=0、exitSellerCount60=0、chipPosHolderCount=0、chipBuyersTotal=0）；默认 roster 文件存在（51 钱包），不传 `famousRoster` 时 `famousTraces` 为对象（wallets=[]）而非 null |
| participant-profile 探针 | 与 §3.6 数值例一致（含 early-return `{version:'PP1',selected:0,profiled:0}` 缺键） |
| 矩阵 | 29 pointTypes（active 11/inactive 18）、7 sellPointTypes、119 `gateArms.codes`、490 factorKeys；buyPoint 分布 25 stuffingOnly / 1 skip(`quiet_hold_low_turnover`) / 3 缺省(`strongbacker_solo_dance`、`unfired_low_activity`、`normal`)；`gateArms.codes` **不含** `arb_bot_holdings`/`oversell_residual`（二者只在 8 项 `policyMissingFromGateArms` 中） |
| manual-anchors | 95,357 bytes、87 锚、version 1、case BP13；kind tick10/ladder16/set38/signal22/trade1；expect.bucket neutral28/poor55/good3/null1；79 锚带 model（五键齐全）；**3 锚**带 expect.entryShape（见 B2） |

### 0.3 关键反例探针（本报告 B 项的原始证据）

| 编号 | 探针输入/结果 |
|---|---|
| P-NaN-1 | rows 仅 1 行 `block_time:'bad'`、无 createdAt → `dt=null`、`bpTEndOf=null` |
| P-NaN-2 | 排序首行 `block_time:'bad'`（block_number=1）+ 后续两行合法 `block_time`（block 2/3）、无 createdAt → `dt=[null, NaN, NaN]`、`bpTEndOf=NaN`、`tokenAgeSec=NaN`、`spanSec=NaN`、`win120={all 0 except buySharePct:null}`、`totalVolumeBnb=0.6`、`holdersNow=3`、`holdersDelta60=1`、`openSeg={buyBnb:0,buyN:0,buySharePct:0,bigBuyN:0,bigBuyBnb:0,lateBuyBnb:null,lateTicksPerMin:null}`、`firstBuySharePct=16.7,firstBuyDtSec=null`、`priceBuckets.length=2`、`swingHighCount=0`；`Number.isNaN(tEnd)=true` |
| P-persist | `BuyPointCheckService({enabled:true,persist:false})` 调 `evaluateFactorBp(prep,{},{writeRow:true})` → `{status:'assessed'}`，`stats.analyzed=1, factorAnswered=1, persistSkipped=0`（未调用 `_writeRow`） |
| P-nested | mapper 输入 anchors 嵌套字段含 NaN/Infinity：`dumpBlockBnb=Infinity, dumpBlockDropPct=NaN, dumpBlockFollowBuyRatio=Infinity, dumpBlockFollowBuyBnb=-Infinity, dumpBlockSecToAnchor=5, bundledBlockN=NaN, bundledBlockDt=Infinity, burst5N=NaN, burst5Wallets=NaN`（均原样透传）；同输入标量 `totalVolumeBnb=null`、`exactEqualBlockMaxWallets=null`（`_num` finite 过滤） |
| P-anchor-1 | `bp-2026-11-06-v73-signals` 点 BP-S064 `anchorTickCount=13`，人工锚 BPA-073 locator `anchorTickCount=26`；BP-S054=28 vs BPA-079=102 |
| P-anchor-2 | BPA-045 locator `{set:'bp-2026-11-05-v73-trades-signals#mark',pointId:null,triggeredAt:'2026-11-05T08:16:17Z'}`，无 `anchorTickCount`；marks 首条 `{at:'2026-11-05T08:16:17.01+00:00',legId:'buy_5_6',tickNo:3,totalTicks:70}` |
| P-anchor-3 | BPA-007 locator `{tickId:11147037,seqNo:null,blockNumber:131763639,logIndex:15,blockTime:'2026-11-05T05:49:33Z',txPrefix:'0x2d3e3b0fd5',priceBnb:9.370517807575567e-9}` |
| P-anchor-4 | entryShape 3 锚：BPA-085 `{bucket:'neutral',entryShape:'normal_dip'}`、BPA-086 `{bucket:'poor',entryShape:'malicious_dump'}`、BPA-087 `{bucket:null,entryShape:'normal_dip'}` |

---

## 1. 已核对一致（无需修改的主体）

1. **导出与键集**：snapshot 17 项清单/顺序、mapper 15 项/顺序、state 2 项、participant-profile 5 项、`BuyPointCheckService` 方法名集合、`stats` 28 键、`DEFAULTS` 8 键与 `num()` min 规则均与 JS 一致；`buyDerived` 76 键键序、`activity` 28 键、`win` 11 键、`chip` 13 键、`openSeg` 7 键与嵌套对象字段逐项一致；mapper `anchors` 146 键清单/键序逐项一致（探针对账 0 差异）。
2. **常量值**：mapper 14 常量（`DIMENSION_IDS` 5 项、各桶域、`STUFFING_MAX_EQ_WALLETS=8`、`DUMP_EXEMPT_TOTAL_VOLUME_BNB=20`、`NORMAL_ENTRY_LAUNCH_PCT=28.5`、`CHIP_GATE_ENABLED=false`、`PATTERN_GATE_POOR_BUCKETS`、`ENTRY_GATE_POOR_BUCKETS`）、snapshot 导出常量、内部阈值（`BP_LAUNCH_COVER_TOL=90`、`BP_TURNOVER_SELL_DUST_BNB=0.005`、`BP_OVERSELL_*=0.3/1.5`、`BP_DUMP_*=8/0.3/60/10/120`、`BP_PHASE_*_DUST_BNB=0.05/0.01`、`BP_FAM_BURST_*=30/5/0.001`、`BP_LAUNCH_SQUAD_*=90/0.015/2/5`、`BP_LAUNCH_DEFER_*=0.001/0.01/0.19/10/0.1/0.1/0.5`）与 participant-profile 常量、`PP1` 标签、`BOT_TAGS` 全部一致。
3. **快照派生公式主体**：§3.2 全 23 族逐行核对 JS，窗口（`bpInWin` 半开）、`tEnd=max dt` 正常路径、可靠价过滤、`chgOf`、`maxChg5/maxDn5/nearMax*/recentDip5*` 双队列、`priceBuckets`、摆动 `detectSwings`/rise 前低、`win`/`newBuyers` 首见 quirk、top1/router 分母舍入、`halfTpm` 边界、`burst5In120` 滑窗、`bundledBlock`、`exactEqualBlock*`、`dumpBlock/dump2Block`（含 BP82/BP85/BP88 规则）、`phaseSplit`、卖压族与 tokMissing、mcap supply、holders 双遍、launch 族（BP63/BP78/T134 地板）、activity 前 20 透明 + 后 8 自算、chip、oversell/arbBot、openSeg、firstBuy 舍入 quirk、famousTraces（A9/A9b/BP63/traces/follow/cohort/postSellTrough）、famBurstWave、burstWaveQuality（并查集合并）、launchSquad、launchDefer（含豁免键与 Math.round key）均与 JS 分支一致；数值例（rowsA、F2、A11、A14、BP85 0.1443、V/W/T/T2/X/Y、launch 三平台/低开/突破末位）逐项与测试/探针相符。
4. **mapper 门链**：5 维 `_choice`（缺答 null、argmax 严格大于平局首项、未知桶精确 throw、空 probabilities TypeError 真实）、⓪塞单 ≥8 → ①盘型 → ②点位（含 BP78/BP82 `obsBlocked`）→ ③活跃度（空 arms 死分支保留）→ ④筹码（`CHIP_GATE_ENABLED=false` 分支保留）→ neutral；`NORMAL_ENTRY_LAUNCH_PCT` 导出但不消费；`activity_level` 答案忽略；146 anchors 投影逐键与 §3.4 一致；无 verdict/grade/score/recommendation。
5. **service 主链与形状**：`prepareGateLayer` 全部 7 种返回、`evaluateFactorBp` stuffingOnly/full/mapper_error/chain_error 形状与 stats 主要计数、`evaluateFactorPreBuy` prebuilt/非 prebuilt/disabled/error 透传、`_chain` 各状态（Jev 停用留档）、`_writeRow` 行键与 digest 全键（含 `qualities` 恒 null、`bp` 18 键）、首行 `jev_prompt` 防线、`_pullTicks/_pullTicksDb` tail/head/capped/watermark/quoteToken、`_shadowAudit` 对齐与 digest、`_loadArbBotWallets` 分页/标签/失败空集、`_participantProfile` 分批/失败/空 top 形状、`_log` receiver、`_client` 单层 `../` 均与源码一致；`prepareGateLayer` 首次 arbBot 预载可能触发一次 DB（spec §3.5.2 已注明）与 Lead 裁定“允许注入/缓存设计、生产首次 await DB 照旧”方向一致（但 §8 Q6 未收口，见 B3）。
6. **participant-profile**：`selectTopBuyers` 只认小写 `'buy'`、COALESCE、聚合后尘门、稳定降序、topN 默认 10；`aggregateParticipantProfile` 下中位、`num()` null 不得变 0、smallLoser `(-2000,0]`、youngPct 分母含 `createdAtSec=0` quirk、bot tags 三标签大小写敏感、`PP1` 完整键序与探针数值一致。
7. **跨模块契约**：`prepareGateLayer` 的 pullTicks 契约（live `pullTokenTicks` 排序/帽/partial、回测 `memPullTicksFromIndex` anchorMs 二分/vt/timestamp/block_time 补写/head 去重/无 partial）、`gate-layer.js` 多数 BP 分支（`resolveGateActivation`/`gateUsage`/`gateLayerBpPlan` 结构、`decideGateLayer` BP 分支形状、`bpFailMessage`/`prepFailText`/`stuffingGateRow` 文案、`buildGateLayerSection`）、`factor-responders` BPF3 常量与空答案、`module-registry` v1/v2 文案、`BacktestEngine` 构造参数主体均核对一致。
8. **停用/活动面事实**：`DIMENSION_IDS` 5 维；`buildBuyPointQuestions()` 恰 3 题（`market_pattern`/`entry_shape`/`holder_concentration`），旧桶名/编号/地址在题面中绝迹；`CHIP_GATE_ENABLED=false`；`crash/malicious_dump` 仍在 `ENTRY_GATE_POOR_BUCKETS`；`judgeMaliciousDump/judgeCrashNumeric/judgeCrashForm` 导出但 `evaluateFactorPreBuy` 未调用（`_test_factor_prebuy_check` A 组与 `_test_crash_form_gate` 锁定）；`arb_bot_holdings`/`oversell_residual` 已删臂、仅快照/预载/矩阵 `policyMissingFromGateArms` 保留；`config/default.json` 无 `participantProfile` 段、`buyPointCheck.enabled=false`、`memSource.auditShadow=true`、`factorCheck` 无 `enabled`。
9. **基线红/断言数**：§0.3 测试表实测全部如实（含两个基线陈旧红的文件与通过/失败数）；§6.2 人工锚点集字节数/锚数/version/case/kind 分布/expect 分布/model 锚数 79 均如实。

---

## 2. Blocking 缺口（须修订后再派实现/fixture 录制）

### B1. `dt=NaN` quirk 描述与 JS 实测相反；`bpTEndOf` 对 NaN 的口径也不完整

**位置**：spec §2.1 L187、§3.1 L326（`bpTEndOf`）、§4 Q-BP-14 L866、§8 Q7 L1018。

**实测反例（P-NaN-1 / P-NaN-2）**：
- 单行 `block_time:'bad'`、无 createdAt → `dt=null`（不是 NaN），`bpTEndOf=null`。
- 排序首行 `block_time:'bad'`（无有效 createdAt → `baseMs=NaN`）+ 后续合法 block_time 行 → ticks 的 `dt=[null, NaN, NaN]`；`bpTEndOf` 返回 **`NaN`**（不是 null）；`tokenAgeSec=NaN`、`spanSec=NaN`；`bpInWin` 对所有行恒 false（NaN 比较恒 false，窗口内 `win120` 全 0）；但 `t.dt !== null` 为真，NaN 行仍进入 `holdersAt(NaN)`、`rel`（价格族/摆动/桶）、`firstBuy`、`openSeg` 等只做 null 判断的循环——实测 `holdersDelta60=1`、`openSeg={buyBnb:0,buyN:0,buySharePct:0,...}`、`firstBuySharePct=16.7, firstBuyDtSec=null`、`priceBuckets.length=2`、`totalVolumeBnb=0.6`。
- 若全部行 block_time 不可解析 → 所有 `dt=null`，不会出现 NaN。

**正确期望**：dt 公式本身写对但解释必须改为：
- `dt = Number.isFinite(ms) && baseMs !== null ? Math.round((ms - baseMs)/1000) : null`；`baseMs` 可为 `NaN`（排序首行 block_time 不可解析且 createdAt 缺失/非法）。
- 因此 **某行 block_time 可解析（ms finite）且 baseMs=NaN** 时 → `dt=NaN`；该行 block_time 不可解析（ms=NaN）时 → `dt=null`。
- `bpTEndOf` 只跳过 `null/undefined`；遇到首个 `NaN` dt 时 `tEnd` 置 `NaN`（`tEnd===null` 分支），后续 `>` 比较恒 false，故返回 `NaN` 而非 `null`；§3.1 “无有效 dt → null”须限定为“全部 dt 为 null/undefined 或空 ticks”，NaN dt 返回 NaN。
- Q-BP-14 的“穿透窗过滤”表述不准确：`bpInWin` 对 NaN dt/NaN tEnd 恒 false（不纳入窗口），但 NaN 行会通过 `!== null` 守卫进入其它族循环；fixture 必须锁 P-NaN-2 的完整下游值。
- 按 Lead 裁定，默认逐位复刻，不修 JS；§8 Q7 应关闭为“复刻（不登记修复分歧）”。

### B2. 人工锚点集 87 锚的重建口径与统计多处错误，按现文重建会算错窗口

**位置**：spec §6.2 L975–978。

**JS/数据实测**：
1. **`kind=signal` 不能用 set point 的 `anchorTickCount`**：`bp-2026-11-06-v73-signals` 中 BP-S064=`13` 而 BPA-073 locator.anchorTickCount=`26`；BP-S054=`28` 而 BPA-079 locator.anchorTickCount=`102`（其余 19 条 signal 与 set point 相同）。人工锚点显式抬高了锚窗，按 spec 现文用 set 会取错 rows。
2. **BPA-045 无法按现文重建**：locator `{set:'bp-2026-11-05-v73-trades-signals#mark',pointId:null,triggeredAt:'2026-11-05T08:16:17Z'}`，无 `anchorTickCount`；该 `#mark` 文件只有 `marks`（无 `points`/`anchorTickCount`）。token `0xeefe…` 的 marks 首条即 `{legId:'buy_5_6',tickNo:3,totalTicks:70,at:'2026-11-05T08:16:17.01+00:00'}`，需按 mark `tickNo=3`（或 marks 中匹配 legId/at）重建；ticks 文件为 `bp-2026-11-06-v73-signals-ticks`。
3. **BPA-007 的 `seqNo=null`**：kind=`tick`，locator 有 `tickId/blockNumber/logIndex/blockTime/txPrefix/priceBnb` 但 `seqNo` 为 null；不能直接“取前 seqNo 行”，须按 `blockNumber/logIndex`（或 blockTime）定位锚行并校验。
4. **entryShape 实为 3 锚而非 1 锚**：BPA-085 `{bucket:'neutral',entryShape:'normal_dip'}`、BPA-086 `{bucket:'poor',entryShape:'malicious_dump'}`、BPA-087 `{bucket:null,entryShape:'normal_dip'}`。spec 现文“1 锚（BPA-087）另带 expect.entryShape='normal_dip'，expect.bucket=null”漏掉 BPA-085/086 且误述数量。
5. **model 锚说明**：79 锚五键齐全如实，但 `questionVersion` 以 BP13(18)/BP15(29)/BP17(6) 等历史版本为主，仅 2 锚是 BP69（BPA-086/087）；“如 questionVersion=BP69”容易让 fixture 误按 BP69 过滤；应写“版本分布跨 BP12~BP69，不得按单一版本筛选”。BPA-085 本身无 model。
6. **set 文件数**：`git ls-files scripts/buy-point/sets/*.json` 实为 **16** 个（13 个带 points 的 set + 1 个 marks + 1 个 `btv104-trades-context.json` + 1 个 `kol-study-pool.json`），非“14 个”；另工作区有未跟踪 `epr-absorption-hits.json`。

**正确期望**：
- `kind=signal/trade`：`anchorTickCount = locator.anchorTickCount ?? setPoint.anchorTickCount`；`#mark` 锚（BPA-045）按 mark 的 `tickNo`（或 marks 匹配 legId/triggeredAt 的 tickNo）+ 所属 signals 集的 ticks 文件重建，并校验 mark 的 at/legId/priceBnb。
- `kind=tick`：优先 `seqNo`；`seqNo=null`（BPA-007）按 `blockNumber/logIndex` 在 token 前序行定位（校验 blockTime/txPrefix/priceBnb）并取包含该行的前 N 行。
- `kind=set`：locator 无 anchorTickCount，取 set point 的 `anchorTickCount`（38/38 匹配）。
- 统计改为：3 锚带 entryShape（列出三条 expect）；set 文件数按 git 跟踪实际说明（或区分点集/marks/元数据）。
- 人工锚点录制按每条锚实际 locator 规则生 expected，不能统一“set anchorTickCount”。

### B3. Lead 先行裁定未落入 spec：state-builder / Jev v1 / 旧门链 / 题面文本 / participant-profile 归属仍按旧口径要求

**位置**：§3.3 L549–588、§5.2 L899–902、§5.4 L908、§6.1 BP-9/BP-10/BP-11 L930–932、§6.2 fixture #1 L945/#22 L966/#25 L969、§7 item 2 L993/item 11 L1005、§8 Q4/Q5/Q6/Q7/Q10/Q11 L1015–1022。

**Lead 裁定（本次核对基线）**：
1. “Jev v1/LLM 停用不迁，state-builder 只保 v2 确定性路径/默认字段，遇 Jev 路径 fail-fast。”
2. “以现行代码运行语义为准（BPF3/mapper 5 维/活跃度门已删/位置门已退役/CHIP_GATE_ENABLED=false/crash 不在 FP 挂链）；但 crash/malicious_dump 等纯函数臂/判据仍须完整迁移供 pointType/历史臂与参数化测试（不重新挂回 FP 链）。”
3. “prepareGateLayer 首次 arbBot 预载：允许带注入/缓存设计（fixture 注入 Set 零 DB），生产首次 await DB 照旧语义。”
4. “146 anchors 投影缺口严格保持现状，不补齐；JS quirk 默认逐位复刻（dt NaN、anchorTickCount、舍入等）。”
5. “ledger 缺条目由 Lead/PM 后补。”

**spec 现状冲突**：
- **state-builder 全文逐字节契约未收窄**：§3.3 要求全量 7 分区 state / 判定指引 / 硬帽 / D 组断言；BP-10 要求逐字节渲染；fixture #22 要求 D 组全断言；§7.2 仍要求 state 2 导出；§7.11 要求“每个断言都能在 Rust 侧找到等价单测/fixture”。按裁定应改为：state-builder 不作为迁移交付，v2 恒 `state=null`/`jev_prompt=null`（确定性默认字段），v1/Jev 路径 fail-fast；§3.3 可保留为“停用参考”并明确不作实现/验收；fixture #22、§7.2 state 导出锁、§7.11 对应 D 组断言移出验收。
- **`PARTICIPANT_PROFILE` 被错误归入 v1 prompt 文本**：§5.2 L901 写“`buildBuyPointState`/`PARTICIPANT_PROFILE` 的 v1 prompt 文本…可仅留参考并在 v1 配置下 fail-fast”，但 `participant-profile.js`（PP1）是现行 v2 观察段（T193），BP-8 与 fixture #27 要求全量纯函数迁移，service 挂点默认关零 DB。须拆开表述，`PARTICIPANT_PROFILE` 不随 Jev 停用。
- **旧 `_chain`/`gateBuyPoint`（非统一门层）/`_bpGateEvaluate` 边界未收口**：BP-9 写“旧 `_chain`/Jev 路径按 fail-fast（保留 factorMode `gateBuyPoint` 可选）”；fixture #25 “service/legacy-chain（若保留参考实现）”；§3.5.5/§3.7.5 保留旧链完整契约。但 Lead 裁定 Jev v1/LLM 停用不迁 + `point-type-routing.md` §0.1/§4 B4 明确“旧门链 Rust 不实现不测试、`cheatCheck|actFrontGate|buyPointCheck` v1 fail-fast”。须明确：`gateBuyPoint` 非 unified 路径/旧 `_bpGateEvaluate`/`_chain` Jev 路径按 fail-fast 或仅参考不实现；fixture #25 删除；BP-9 不应把 `pull_ticks_db`/`shadow_audit` 列为必迁（除非保留非 unified factorMode 路径，而该路径在 Rust 无合法调用方）。
- **题面文本仍要测试**：§3.7.3 L783 与 BP-11 L932/F 组题面锁仍要求题面清洗/匿名例≥15；§5.2 已写“题面文本与 LLM 调用不迁”，须同步把 §3.7.3 标注为 JS 参考、BP-11 验收只保留 `BP69` 版本与桶域常量；§7.11 对应 F 组文本断言移出“每个断言等价”。
- **§8 各 OPEN-QUESTION 状态未按裁定关闭/改写**：Q2/Q3（现行语义、crash 纯函数仍迁且不挂回）、Q4/Q5（state-builder 停用）、Q6（arbBot 注入/缓存 + 生产首次 await DB 照旧）、Q7（quirks 复刻，不修；`anchorTickCount` 不校验也按 quirk 复刻）、Q8（146 严格保留）、Q10（v1 fail-fast）均应写为已裁定；spec 现文仍停留在“请裁/待确认/双选”。Q1 ledger 注明 Lead/PM 后补；Q11 early-return quirk 按 quirk 复刻、统一门层不调用；Q12 基线红仅报告不阻塞。
- **crash/malicious 纯函数迁移未在 BP 范围显式登记**：BP spec §0.4 把 factor-pre-buy-check 全部臂/判据划归 factor-gates；`factor-checks.md` 已列 retained_judges（judgeMaliciousDump/judgeCrashNumeric/judgeCrashForm + 常量）与 fixtures。BP spec 应按 Lead 裁定补一句显式交叉引用（完整迁移、不挂回 FP 链、不在 BP 模块重复实现），避免被“28 已删门”误读为不迁。

### B4. `evaluateFactorBp` 的 `persist=false` / `persistSkipped` 口径写错（与 §2.5 自身也不一致）

**位置**：spec §3.5.3 L698（guard）与 L701（“persist=false 时 `_writeRow` 跳过并 `persistSkipped++`”）、§2.5 L302、fixture #24 L968。

**JS 事实（P-persist）**：
- `evaluateFactorBp`：`if (opts.writeRow === true && this._persist) { ... _writeRow ... }` —— `persist=false` 时**根本不调用 `_writeRow`**，`stats.persistSkipped` **保持 0**（实测 `analyzed=1, factorAnswered=1, persistSkipped=0`）。
- `_writeRow` 首行 `if (!this._persist) { this.stats.persistSkipped++; return; }` 只有在 `_chain`（无 `_persist` guard 直接调用）或直接调用 `_writeRow` 时才触发（`_test_buy_point_check_service` I 用 `gateBuyPoint`→`_chain` 测 `persistSkipped>=1`）。

**正确期望**：
- `evaluateFactorBp`：`writeRow===true && persist===false` → 零写且 `persistSkipped` **不增**（guard 短路）；`writeRow===false` 同样不写不增。
- `_chain`/直接 `_writeRow`：`persist===false` → 每次调用 `persistSkipped++` 并返回。
- §3.5.3 L701 与 fixture #24 “stats 计数”须按路径分别列期望（B3 若裁掉 legacy 路径，则仅保留 `evaluateFactorBp` 的 0 增量断言）。

### B5. mapper 嵌套 anchors 的非有限数/typeof 语义未写，fixture #20 明确要测 non-finite 会踩空

**位置**：spec §3.4.2 L618–619、§3.4.4 L644、fixture #20 L964（“anchors null/non-finite 字段”）。

**JS 事实（P-nested）**：
- 标量 `_num`/`_winNum`/`_actNum`/`_chipNum`/`_openNum` 使用 `typeof v==='number' && Number.isFinite(v)` → NaN/±Infinity/字符串 → null。
- **嵌套对象读取**（`burst5In120`、`bundledBlock`、`dumpBlock`、`dump2Block`、`phaseSplit`）使用**仅 `typeof x === 'number'`**，不做 `Number.isFinite`：NaN/±Infinity 原样透传（P-nested：`dumpBlockBnb=Infinity`、`dumpBlockDropPct=NaN`、`dumpBlockFollowBuyRatio=Infinity`、`dumpBlockFollowBuyBnb=-Infinity`、`bundledBlockN=NaN`、`bundledBlockDt=Infinity`、`burst5N=NaN`、`burst5Wallets=NaN`），字符串数字仍 → null。
- `launchCovered`：`null/undefined→null`，否则按 JS truthy 转 1/0（非布尔真值亦 1，spec 现文只写 boolean）。
- `_choice`：`p > best.prob` 不做数值/有限校验（非数字/NaN 概率按 JS 关系比较，NaN 永不替换 best；`levels.includes(best.bucket)` 仍校验）；`probabilities:{}` → TypeError 已在 Q-BP-08 记为 quirk。

**正确期望**：在 §3.4.2/§3.4.4 明确区分标量 finite 守卫与嵌套 typeof 守卫；给出 P-nested 期望（`$jsNumber` 编码 NaN/±Infinity）；fixture #20 的 non-finite 用例按两套规则分别落 expected；补 `launchCovered` 真值转换与 `_choice` 非有限概率行为（或明确 fixture 域）。

### B6. §2.3“未投影进 anchors 的 buyDerived 键”清单不完整（fixture #21 依赖该表）

**位置**：spec §2.3 L249；fixture #21 L965。

**实测缺口（146 anchors 键集对账）**：清单列出 20 个顶层键 + `win[W].maxBuyBnb` + 3 chip + 7 activity，但还漏了以下嵌套字段：
- `bundledBlock.block`（anchors 仅 `bundledBlockBnb/Wallets/N/Dt`，无 block）
- `dumpBlock.block / block2 / dt / endDt` 与 `dump2Block.block / block2 / dt / endDt`（anchors 每侧仅 7 字段，无这 4 个）
- `phaseSplit.firstSellDt / preDustBuyN / preDustSellN / postBundledBlock.block`（anchors 仅 10 个 phaseSplit* 键；`phaseSplitPostBundledN` 有但无 block）

**正确期望**：把上述嵌套字段补入“未投影清单”（或声明清单仅列顶层+跨对象字段，并给出完整逐键 diff 表）；fixture #21 应用程序化 diff 142/146 确认（当前实测无其它遗漏：`openSeg` 7/7、`burst5In120` 3/3、`win` 10/11×3、`activity` 21/28、`chip` 10/13 均有对应）。

### B7. §0.3 矩阵元素事实错误：`gateArms` 不含 `arb_bot_holdings`/`oversell_residual`

**位置**：spec §0.3 L75。

**JS/矩阵实测**：`pointtype-arm-matrix.json` 的 `gateArms.codes` 119 项中 `includes('arb_bot_holdings')===false`、`includes('oversell_residual')===false`；二者只出现在 `gateArms.policyMissingFromGateArms`（8 名：`act_low, arb_bot_holdings, fam_holding_dumping, fam_holding_thin, gap_split_shape, oversell_residual, split_buy_mid, wash_wallet_cluster`）。spec 写成“`gateArms` 仍含…且 policyMissing…含这两个（矩阵自动提取仍保留）”会误导矩阵全量覆盖/提取实现。

**正确期望**：改为“`gateArms.codes`（119）不含二者；二者仅列于 `policyMissingFromGateArms`（8 名）；FP 侧已删臂，矩阵仅留引用缺失记录”。

### B8. `gate-layerBpPlan` / BacktestEngine 统一门层公式写错（与源码及 factor-checks spec 不符）

**位置**：spec §3.7.4 L789、§3.7.5 L811；另 §3.5.2 L692 交叉引用错（写 OPEN-QUESTION-5，实为 Q6）。

**JS 事实（`src/trading-engine/core/gate-layer.js` L130–163 / BacktestEngine L805–837）**：
- `afReject = afActive && isAfReject(af)`，其中 `isAfReject(af) = !!(af && af.status === 'assessed' && AF_REJECT_PATHS.has(af.path))`；`cheatSkippedByAf = afActive && !afReject && isAfSkipCheat(af)`，`isAfSkipCheat` 同理要求 `af.status==='assessed'` 且 path ∈ `AF_SKIP_CHEAT_PATHS`（spec 现文写 `afActive&&af.isAfReject` 与 `AF_SKIP_PATHS`，既不是真实属性名也漏了 `status==='assessed'` 门）。`factor-checks.md` §4.5 的写法才是正确的。
- `_gateLayerUnified` 实际条件：`_packFactor('cheatCheck') && _packFactor('actFrontGate') && _packFactor('buyPointCheck') && _cheatCheckService.factorMode===true && _cheatCheckService.enabled && _buyPointCheckService.factorMode===true && _buyPointCheckService.enabled && _buyPointCheckService.factorEnabled` —— 只有 **cheat/bp 两个 service** 有 `factorMode`（非“三服务”）；actFrontGate 无独立 service。现文“三服务 factorMode===true”不准确。
- `§3.5.2` L692 “见 §8 OPEN-QUESTION-5”应为 Q6。

**正确期望**：按上述源码/factor-checks 节改写；补 `isAfReject`/`isAfSkipCheat` 的 status 条件与准确常量名；`_gateLayerUnified` 改“三模块 packFactor ∧ cheat/bp 两服务 factorMode===true ∧ 两服务 enabled ∧ bp.factorEnabled”。（BP 门行 prep 失败时 `hit=false/blocked=false`、决定仍 fail-closed 的 JS 行为已探针确认，建议在 Q-BP-22 明确写入门行期望。）

### B9. 若干 fixture 无 JS oracle/不可按现文实施（28 类清单需修订）

**位置**：spec §6.2 fixture #2 L946、#20 L964、#22 L966、#23 L967、#24 L968、#25 L969、#1 L945；§7.7 L1001；fuzz §6.2 L983–986。

1. **#20 `CHIP_GATE_ENABLED=true` 参数化**：JS `CHIP_GATE_ENABLED` 是模块级 `const`，`buildBuyPointObservation` 无参数可切；不修改 JS 源码无法用原 JS oracle 录 true 分支。spec 需定义可执行 oracle（如录制器用 `vm`/受控源码替换只读模块；或明确 true 分支为 Rust 单测固定期望表、不纳入 JS fixture），否则 fixture 写手无法录制。
2. **#24 `mapper error` 与 stats**：factorMode 下 `answerBuyPointQuestions` 无法注入答案；`buildBuyPointObservation({}, snapshot.buyDerived)` 空答案不 throw；要触发 `mapper_error` 需要抛异常的 getter/Proxy 或替换模块（JSON fixture 无法编码）；且 stats 须按 B4 分路径。应明确“构造非法快照”的具体可编码方式/测试专用 op，或降为 Rust 单测固定期望。
3. **#23 “可控时钟”**：JS service 只有 `deps.now` 时钟注入，`setTimeout`/`sleep` 硬编码不可注入；`waitIdle` 超时/settle 分支只能用真实短延时或测试 monkeypatch timer。spec 需写明录制器策略（不要求真时钟纯性，fixture 记录实际 timing 结果，或新增确定性测试钩子仅用于录制），否则“可控时钟”不可实施。
4. **#2 空快照描述不精确**：实测 `activity` 28 键全 null（非 0）；`chip` 仅 `posHolderCount=0/buyersTotal=0`，余 null；mapper anchors 有 33 个非 null 0；默认 roster 有 51 钱包，不传 `famousRoster` 时 `famousTraces` 是对象（wallets=[]，各汇总 0/null）而非 null。fixture 写手需精确期望或显式注入 `famousRoster:null`；建议按实测列出。
5. **#1/#22/#25**：随 B3 调整（state-builder 不再全量；legacy-chain 不再保留）；#1 去掉“7 分区 state（若 BP-10）”或标 dormant 参考。
6. **默认 roster 环境依赖**：snapshot 默认 `famousRoster` 读 `config/rosters/famous-copy-wallets.json`（当前 51 钱包）；随机 fuzz / 非 famous 用例若依赖默认文件，环境漂移会改 `famousTraces`/`famBurstWave` 输出。应在 fixture 协议规定：除专门测默认加载的用例外，显式传 `famousRoster:null` 或注入固定 Set，并记录 config sha256。
7. **#20 hold strong 参数化与 Q-BP-20**：true 分支同 1；#20 还需写明 `activity_level` 键答案（含未知桶）被整体忽略（不触发 throw）的 expected。
8. **fuzz**：随机 rows 必须纳入 `block_time` 不可解析/首行不可解析、NaN/±Infinity bnb/price/tok、dt 逆序/NaN、重复块号、非字符串 trade_type；随机 answers 需纳入 non-finite 概率、`probabilities:{}`、未知桶；随机 policy 需沿用 `resolveGateActivation/gateLayerBpPlan` 穷举；且明确“NaN 编码 `$jsNumber`、比较器接受非有限值/逐位比较”。

### B10. 跨 spec 归属冲突与条款漂移

**位置**：spec §5.7 L912、BP-11 L932、§0.1 L7/§3.7.3、§0.3 L75；对齐对象：`tools/analysis-tools.md` §0.1/§2.2（T2）、`richer-analysis/point-type-routing.md` §0.1/§4 B4、`richer-analysis/factor-checks.md` §4.5/§7.1。

1. **`scripts/buy-point/*` 纯函数与 CLI**：`analysis-tools.md` 已把 `scripts/buy-point/{lib.mjs,build-set.mjs,mine-ladder.mjs,run.mjs,build-set-signals.cjs}` 划为本 spec（tools.cli M3-T2），并完整定义 `lib.mjs`/`mine-ladder.mjs` 纯函数；BP spec §5.7/BP-11 仍写“lib.mjs 纯函数与 mine-ladder.mjs 属 M3 工具链…若 CLI 纳入”，Q9 未决，存在双写/双验收风险。应明确单一归属（建议：工具纯函数/CLI 归 tools spec + `richer-cli`，BP spec 只引用其契约；或 BP spec 只保留 `buy-point` 模块侧依赖），并删除重复的 `anchorCountAt/dedupe/sliceAsOf/...` 验收条或标注转载来源。
2. **`module-registry` / `factor-responders`**：`point-type-routing.md` §0.1 写 module-registry T2 已覆盖（`richer-strategy::module_registry`）；BP-11 又要求 `buy_point::registry_and_tools` 实现 module-registry `buyPointCheck` 解析/v1 fail-fast；须指定由 `richer-strategy` 现有实现承载，BP-11 仅做 `answerBuyPointQuestions`/桶域常量/版本投影，不重复实现注册表。
3. **gate-layer/factor-responders 归属**：`factor-checks.md` 已拥有 gate-layer 15 导出、`evaluateFactorBp` 接缝与 `fr_service_factor_paths` fixture；BP spec §3.7.4/§3.7.5 有重复转述且已出现 B8 漂移。建议 BP spec 只锁 BP 侧契约并回链 factor-checks 为准，双方条款同步（含 factor-checks §7.1 “prepareGateLayer 全程零 DB from()”与 BP §3.5.2 “首次 arbBot 预载可能 await DB”按 Lead 裁定统一为“注入 Set 零 DB；生产首次 await loader/DB 同 JS”）。
4. **B3 裁定同步**：B3 所列 Q2/Q3/Q4/Q6/Q7/Q8/Q10 应同步到 `ledger.json`/`test-matrix.json` 由 Lead/PM 处理（Lead 已说明缺条目后补）。

---

## 3. 非阻断勘误与精度建议

1. **题集对象形状**（L783）：`buildBuyPointQuestions()` 3 题中，**`entry_shape`** 才有 `{type,id,question,instructions,criteria}`；`market_pattern` 与 `holder_concentration` 只有 `{type,instructions,criteria}`（探针实测）。请改述。
2. **`phaseSplit.postBundledBlock` 比较精度**（L423）：JS 选优是 `e.buyBnb > postBundledBlock.buyBnb`，而 RHS 的 `postBundledBlock.buyBnb` 已是 `+toFixed(4)` 的舍入值（LHS 为 raw）——候选 raw 1.00004→1.00002 时后者会替换前者。spec 应写明该 quirk 或列 Q-BP 编号；`famousTraces.wallets` 排序用 raw `buyBnb`（输出再舍入），也建议明示“排序 raw、输出 rounded”，避免实现用 rounded 排序改变 tie/序。
3. **`launchCovered` 转换**（L644）：`b.launchCovered` 非 null/undefined 时按 JS truthy `1/0`（非 bool 真值也 1），非“boolean→1/0”。
4. **导出/方法计数**（L35/L37/L47）：snapshot 17 项=5 函数（`buildBuyPointSnapshot,computeBuyPointDerived,bpTEndOf,bpInWin,detectSwings`）+12 常量，不是“2 函数 + 15 常量/helper”；service 方法/accessor 实测 **25 项 + ctor**（含 `_loadArbBotWallets/_participantProfile/_log/_pullTicks/_pullTicksDb/_shadowAudit/_watermarkOf/_latestQuoteToken/_normalizeMeta/_loadCreateMeta/_runJev` 等），不是“15 项”；service 导出键名是 **`BUY_POINT_CHECK_DEFAULTS`**（不是 `DEFAULTS`，导出形如 `{BuyPointCheckService, BUY_POINT_CHECK_DEFAULTS: DEFAULTS}`）。
5. **launch 探针例补输入**（L460）：`perTokenP0=2e-9 → launchPrice=2e-9,currentVs=80,athVs=80,minVs=50` 的复现输入未给出；实测对应 rows 价格为 `[2e-9, 3e-9, 3.6e-9]`（首 BUY 2e-9），补上可复现（其余例子已复测一致）。
6. **§3.7.6 读取面**（L815–823）：`judgeCrashNumeric` 实际还读 `bd.activity.nearTail10BuyN`（arm B `tailBuyPresent` 用），且 `judgeMaliciousDump/judgeCrashNumeric` 在 `test/` 无直接单测（仅 `scripts/buy-point/run.mjs` 调用；`_test_crash_form_gate` 只测 `judgeCrashForm`）——请把“离线 runner/单测/历史臂”改为准确表述；末句“`snapshot.wallets` 被上述…间接使用吗”是半问句，应直接写成明确契约（三者只读 ticks/capped；wallets 由 BP/cheat 用）。
7. **§6.2 set 文件数**（L979）：`git ls-files` 为 16 个 JSON（13 点集 + 1 marks + 2 元数据/上下文），非 14；或注明“14 个跑批 set（含 marks？）”。`run.mjs` 对 `state` 的录制随 B3 变为 dormant 参考。
8. **`Q-BP-12` 的 `_participantProfile` 空 top 早退**（L734）：已实测 `{version:'PP1',selected:0,profiled:0}` 缺其余键；Lead 裁定 JS quirk 复刻，建议 Q11 明确“逐位复刻 + 统一门层不调用”并给出 fixture 期望。`Q-BP-15` `anchorTickCount undefined` 已实测：`undefined < minTicks` 为 false 越过预门，同时 `pull.anchorTickCount` 保持 undefined、`snapshot.anchor.tickCount` 回落 `rows.length`（buildSnapshotFromRows 默认）——建议把这一双层结果写进 Q-BP-15 与契约测试。
9. **`prepareGateLayer` 首次 arbBot 预载**（L692/L1017）：Probe 源码 `await this._loadArbBotWallets()` 无条件；即使 service 构造时 `enabled:false/factorEnabled:false`（ctor 不预热）调用 `prepareGateLayer` 仍会触发加载路径；spec 已说明“唯一潜在 DB”，建议按 Lead 裁定明确 Rust 接口：构造注入 `arbBotWallets: Option<Set>`；未注入时生产首次 load（与 JS 同语义）；fixture/单测必须注入 Set 断言 `from()` 0 调用；不新增信号路径 DB。
10. **`_loadCreateMeta` 错误也被终身缓存**（§2.6 L312）：代码 catch 后仍把 `{}` 写入 `_createMetaCache`（失败/无行同缓存，进程终身不再查）；spec 只说“错误吞掉返回 {}”+“终身缓存”，建议明确“失败结果同样缓存”。
11. **`_persist=false` 与 stats 汇总**（§2.5 L302 / §3.5.3 L701）：按 B4 修正后，在 §2.5 说明只有真正进入 `_writeRow` 的路径才累加 `persistSkipped`。
12. **`evaluateFactorBp` stuffOnly `eqW=NaN`**（L696）：`typeof bd.exactEqualBlockMaxWallets==='number'` 对 NaN 为真 → `hit=false` 但返回带 `stuffingEqWallets:NaN`（`eqW!==null`）；spec 公式已写对，建议与 B5 一并列入 non-finite 期望。
13. **`§0.3` 测试表**：`_test_buy_point_check_service` 43 断言/`factor_responders` 136 等均准确；可补列 `_test_factor_responders` 的 F/G/H 与 `_test_gate_layer` B/C 覆盖说明（非必须）。
14. **`§7.7` v1 fail-fast 对拍**（L1001）：JS 侧 v1 合法（resolve BP69，不 fail-fast），不存在 JS 错误文案/退出码 oracle；Rust 期望应引自 M3 注册表/策略包 spec 的 Rust 单测，不要写“对拍”。
15. **`§3.2.8` F2 尘卖说明**：rows79 中 `SELL 0.005@t9` 为尘卖、`SELL 0.25@t10` 为首笔像样卖；spec 写“首卖尘卖 0.005 不打断（首卖 t+10）”容易读成 0.005 是首卖；建议改“首笔尘卖 0.005 不算首卖，首笔像样卖 @t10”。

---

## 4. Fixture / fuzz 独立对拍能力评估

**总体**：§6.2 28 类 fixture 覆盖面好，绝大多数可直接由 JS oracle 录制（snapshot 族、mapper 静态门链、participant-profile、gate-layer-bp 已具备单测等价夹具；大 fixture manual-anchors 需先按 B2 修重建规则）。但当前存在以下实施阻断/缺口：

1. 按 B1/B2/B3/B5/B6/B8 修正条款与期望后，再录 fixture；否则 Q-BP-14/人工锚点/嵌套 non-finite/state/legacy 会把错误期望固化。
2. 需要补充可执行 fixture 协议细节：录制脚本 `scripts/rust-parity/record-buy-point-fixtures.cjs`（或等效）的 op 清单（snapshot/mapper/state[参考]/prepareGateLayer/evaluateFactorBp/gateLayer/participantProfile/anchors）、DB/clock/waitIdle/arbBot stub 注入方式、famousRoster 固定策略、async 等待策略；现有 spec 只写“建议脚本”，未给 harness 接口（对比 T4b 的 harness 清单）。
3. #20/#22/#23/#24/#25 的具体缺口见 B9/B3；#2 空快照精确期望见 B9；#21 对照缺键清单须按 B6 修正。
4. 大 fixture：manual-anchors 按 B2 规则重建 87 锚（含 2 条 locator≠set、BPA-045 #mark、BPA-007 seqNo null）并在 182 导出 per-anchor rows JSON 或复用 sets/*-ticks；`sets/*.json` 计数按实际；`bp-run-*.json` 只取关键样本。
5. fuzz 清单方向正确，但应显式加入 NaN/dt 逆序/非法 block_time、非有限价格/金额/token、未知/空概率、nested non-finite anchors、随机 policy 全组合与 `CHIP_GATE_ENABLED` 参数化（若用 Rust 单测则单独列）；并规定 seed 记录与 `$jsNumber` 编码/非有限比较规则。

---

## 5. 未决风险

1. **Lead 裁定→spec/台账同步未完成**：B3 列出的 §5/§6/§7/§8 多处需改文，且 `ledger.json`/`test-matrix.json` 的 BP 条目（新 `analysis.buy-point`、tools、module-registry 归属）由 Lead/PM 后补；若不同步，后续 rust-dev 会按旧文实现 state-builder/legacy 链或重复实现 tools/module-registry。
2. **跨 spec 漂移**：`factor-checks.md`（gate-layer/evaluateFactorBp/prepareGateLayer 零 DB 措辞）、`cheat-analysis.md`（prepareGateLayer 零 DB `from()` 措辞）、`point-type-routing.md`（旧门链不实现、v1 fail-fast）、`tools/analysis-tools.md`（buy-point 工具归属）与 BP spec 现文有重复/细差；需统一以 Lead 裁定与单一 owner 为准。
3. **默认 roster/环境依赖**：`config/rosters/famous-copy-wallets.json` 当前 51 钱包，`famousTraces/famBurstWave/launchDefer` 默认路径依赖它；fixture/fuzz 须固定注入或锁文件 sha，否则跨环境对拍漂移。
4. **JS quirk 覆盖面**：B1/B5/B9 的 NaN、非有限嵌套、空对象 TypeError、`anchorTickCount` undefined 等需在 fixture 中显式锁，否则 Rust 容易“好心修复”造成 parity 分叉（Lead 已裁定复刻）。
5. **基线红**：`_test_prior_buyers_gone_arm`（30/5）与 `_test_factor_gate_categories`（124/6）为其它模块/页面文案陈旧红，BP 验收不阻塞但须在后续报告保留说明。

---

## 6. 结论与放行条件

**`docs/rust-migration/specs/richer-analysis/buy-point-analysis.md`：NEEDS-FIX。**

主体公式/门链/常量/146 投影/服务形状与测试锚经独立探针核对基本准确，可作为实现基础；但以下 **B1–B10** 必须在 rust-dev 开工与 fixture 录制**前**修正并由 Lead/PM 确认：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | `dt=NaN` quirk 描述反了（仅“后续可解析行”在 baseMs=NaN 时得 NaN；坏行本身 dt=null；`bpTEndOf` 可返回 NaN；`bpInWin` 恒 false 但 NaN 行进入其它循环）；Q-BP-14/Q7 按裁定写“复刻” | spec L187、L326、L866、L1018 |
| B2 | 人工锚点重建：BPA-073/079 locator.anchorTickCount≠set point（26≠13 / 102≠28）；BPA-045 `#mark` 无 anchorTickCount 需 tickNo=3；BPA-007 seqNo=null；entryShape 3 锚非 1；model questionVersion 跨版本非 BP69；set JSON 实际 16 跟踪（13 点集+1 marks+2 其它） | L975–979 |
| B3 | Lead 裁定未落入：state-builder 停用/fail-fast（§3.3/BP-10/fixture22/§7.2/§7.11）；`PARTICIPANT_PROFILE` 误标 v1 prompt（实为 v2 观察 BP-8/27）；legacy `_chain`/`gateBuyPoint`/fixture25/BP-9 与 v1 fail-fast 冲突；题面文本 F 组验收；§8 Q2–Q11 状态未更新；crash/malicious 纯函数须显式交叉引用 factor-checks 全量迁移 | L549–588、L899–902、L930–932、L945–972、L993、L1005、L1015–1022 |
| B4 | `evaluateFactorBp` `persist=false` 不调用 `_writeRow`、`persistSkipped` 不增（实测 0）；与 §2.5/§3.5.3 L701 矛盾；fixture #24 stats 期望需分路径 | L302、L698–701、L968 |
| B5 | mapper 嵌套 anchors 用 `typeof==='number'` 非 finite（NaN/±Inf 透传），标量 `_num` finite→null；`launchCovered` truthy 1/0；`_choice` 非有限概率；fixture #20 non-finite 必须区分 | L618–619、L644、L964 |
| B6 | §2.3 未投影清单漏 `bundledBlock.block`、`dumpBlock/dump2Block.block/block2/dt/endDt`、`phaseSplit.firstSellDt/preDustBuyN/preDustSellN/postBundledBlock.block` | L249、L965 |
| B7 | `gateArms.codes` 不含 `arb_bot_holdings/oversell_residual`（只在 `policyMissingFromGateArms` 8 名） | L75 |
| B8 | gate-layer `afReject`/`cheatSkippedByAf` 漏 `status==='assessed'` 且属性名错；Backtest `_gateLayerUnified` 是两服务非“三服务”；交叉引用 Q5→Q6 | L692、L789、L811 |
| B9 | fixture 可实施性缺口：#20 CHIP=true 无 oracle；#24 mapper_error 无注入/非法快照编码；#23 可控时钟 JS deps 不存在；#2 空快照期望不准（activity 全 null、chip 仅两 0、anchors 33 个 0、默认 roster 51 钱包）；#22/#25 随 B3；默认 roster 需固定；fuzz 需补 NaN/非有限 | L945–972、L983–986 |
| B10 | 跨 spec 归属冲突：`scripts/buy-point` 纯函数/CLI 与 analysis-tools T2 重叠；module-registry 与 point-type-routing/T2 重叠；gate-layer/factor-responders 与 factor-checks 漂移（含 prepareGateLayer 零 DB 措辞）；Lead 裁定同步 ledger/test-matrix | L912、L932、factor-checks §4.5/§7.1、analysis-tools §2.2、point-type-routing §0.1/§4 |

> 上述 B1/B2/B3/B4/B6/B7/B8 为可直接定位的 JS/数据反例与文档矛盾；B5/B9/B10 为验收/对拍可实施性与跨 spec 治理缺口。非阻断项（§3）建议同轮清理（尤其 phaseSplit 舍入、题集 id 位置、导出名/计数、launch 例输入、§3.7.6 读取面）。修正后建议做一次针对性复审（重点复核 B1–B10 的改文与 Lead 裁定落文），无需重新推导全部公式主体。

---

## 7. r1 复验（2026-12-24，commit `7da8fb98`）

- 复验对象：`docs/rust-migration/specs/richer-analysis/buy-point-analysis.md`（1071 行），commit `7da8fb98`，实测 sha256 = `272d5c47de21ee93f137ed56f47e5825e8ebc3ef9513127a9aeb2324fa55e0ae`（与协调消息一致）；HEAD=`7da8fb98`，目标 JS 源相对基线 `093732b3` diff 仍为空。
- 方法：读 r1 全量 diff + 关键改文；独立 Node 探针复测 P-NaN-1/2（a/b/d/e）、P-nested、`_choice` 非有限/字符串概率、`launchCovered` truthy 表、`stuffingOnly` 的 NaN/±Infinity/字符串、`evaluateFactorBp` 各路径 stats、人工锚点 locator/tick 计数、roster sha256；核对 Lead 七条裁定与 fixture #20/#23/#24/#25/#29。**本报告未触网、未连接 Supabase/DB**（仅核对 spec 的 stub 约束文本；未复核修订者自报的 `buy_point_analyses id=313` 删除动作）。

### 7.1 B1–B10 复验结论

| 项 | 复验结果 | 说明 |
|---|---|---|
| B1 `dt=NaN` | **主体闭合，fixture #29 残留输入不全（R3）** | §2.1/§3.1/Q-BP-14 的规则、P-NaN-1、P-NaN-2(b)（坏行 px=1e-9 时）及下游值逐项探针一致；但 #29 (b)/(d)/(e) 未给坏行 `price_bnb` 等完整字段，(d)/(e) 的 `secSinceAth/madeHigh120` 期望依赖坏行价（见 R3） |
| B2 人工锚点 | **主体闭合（非阻断措辞残留）** | BPA-073/079 locator 优先、BPA-045 `#mark` tickNo=3（实测 ticks 70 行 `<= triggeredAt` =3）、BPA-007 seqNo=null、entryShape 3 锚、model 版本分布、16 跟踪文件均已写对；仅 line 1020“38/38 locator 与 set 点一致”措辞不实（set locator 无该键），见 N1 |
| B3 Lead 裁定/范围 | **闭合** | state-builder 停用不迁（§3.3 仅参考、BP-10 改 responder_and_constants、fixture #22 休眠）、`PARTICIPANT_PROFILE` 明确 v2 现行（§3.5.6/§3.6/BP-8/#27）、旧链不实现不测试（§3.5.5/BP-9/#25 删除）、题面文本不迁（§3.7.3/§7.11）、crash/malicious/crashNumeric/crashForm 交叉引用 factor-checks retained_judges、Q1–Q12 全部落裁定记录；与 Lead 七条裁定一致 |
| B4 `persistSkipped` | **主体闭合，fixture #24 stats 残留错值（R2）** | §2.5/§3.5.3/§3.8/§7.4 的 evaluateFactorBp guard 语义、P-persist 与 fixture #24 stub dbClient 要求均已写对；但 line 1003 “full clear `factorAnswered=1, analyzed=0`”错（应 analyzed=1） |
| B5 mapper 嵌套 non-finite | **主体闭合，+Infinity 在 stuffingOnly 路径残留错判（R1）** | §3.4.2/§3.4.4/§3.4.5/Q-BP-08/Q-BP-26 两套守卫、P-nested（逐项探针一致）、`_choice` 非有限/字符串概率、`launchCovered` truthy 表均写对；但 line 1042 把 stuffingOnly “非有限不命中”写死，+Infinity 实际命中 poor/stuffing_gate（见 R1） |
| B6 投影缺口 | **闭合** | §2.3 已补 `bundledBlock.block`、dump/dump2 4+4、phaseSplit 4 嵌套字段；fixture #21 改程序化 diff（注：“（24）”顶层计数实际列出 20，见 N4） |
| B7 矩阵 | **闭合** | §0.3/Q3/§7.7 已改为 codes 不含二者、仅 `policyMissingFromGateArms` 8 名单 |
| B8 gate-layer | **闭合** | §3.7.4 已写 `isAfReject/isAfSkipCheat` 的 `status==='assessed'` 与 `AF_SKIP_CHEAT_PATHS`；§3.7.5 `_gateLayerUnified` 改为 cheat/bp 两服务条件；§3.5.2 交叉引用改 Q6；仅 fixture #10 的 Q 编号笔误见 N3 |
| B9 fixture 可实施性 | **主体闭合，残留 #24/#29 两处（R2/R3）** | 录制 op/注入约定、#20 CHIP true 内存源码 oracle（实测替换串与模块导出可行）、#23 real-1ms 或测试作用域虚拟 timer、#24 stub dbClient 与 getter mapper_error、#2 空快照精确期望（33 个 0/famousTraces 对象/activity 全 null/chip 两 0）、roster sha256=`7efe…ce2a`+51 钱包、默认 roster 注入规则、#25 删除、fuzz 扩 NaN/非有限均闭合；残留见 R1/R2/R3 |
| B10 跨 spec 归属 | **BP spec 侧闭合，外部 spec 有轻微同步项（N4）** | §3.7.3/§5.8/BP-9/BP-10/§7.13/Q9/Q10 已把 tools/analysis-tools、module-registry→richer-strategy、gate-layer→factor-checks 归属明确；`cheat-analysis.md` §... 已有 arbBot 精确边界同文，`factor-checks.md` L981 仍留“全程零 DB from() 调用”旧措辞（见 N4） |

### 7.2 剩余阻断（r1 残留，需 r2 修正后再放行）

#### R1（B5 残留）`stuffingOnly` +Infinity 语义写反：Infinity 实际**命中**塞单门

**位置**：spec L998（#20 “eqW 非有限→null 按缺省，塞单不命中；`stuffingOnly` 路径同款 NaN 语义单列一例”）、L1042（§7.4 “`stuffingOnly` 路径…equW NaN/null/非有限不命中”）、L721（§3.5.3 只列 NaN，未列 ±Infinity）。

**JS 实测**（`evaluateFactorBp(prep, {}, {stuffingOnly:true})`，prep.snapshot.buyDerived.exactEqualBlockMaxWallets 逐值）：
- `Infinity` → `{bucket:'poor',prob:null,rule:'stuffing_gate'}`，`stuffingEqWallets:Infinity`（`typeof number` 真、`Infinity >= 8` 真）→ **拒**；
- `-Infinity` / `NaN` → `{bucket:'neutral',prob:null,rule:'policy_stuffing_only'}`，`stuffingEqWallets:-Infinity/NaN`；
- `8` → poor/stuffing_gate；`7` → neutral/policy_stuffing_only + `stuffingEqWallets:7`；
- `'8'`/`null` → neutral/policy_stuffing_only，**无** `stuffingEqWallets` 键。
- 对照：mapper 全门路径 `eqWallets` 用 `Number.isFinite` → Infinity/NaN/'x' 均 null，不命中（L998 前半句仅对全门路径成立）。

**正确期望**：§3.5.3/§4 Q-BP-26/§6.2 #20/#24/§7.4 分开写两条路径：
- 全门 mapper：`Number.isFinite` → 非有限/字符串 → null → 不命中；
- `stuffingOnly`：`typeof number` 即保留 → **+Infinity 命中 poor/stuffing_gate**；`-Infinity`/NaN 不命中；字符串/null 退 null（无 `stuffingEqWallets`）；
- #24 stuffingOnly 用例补 `Infinity/-Infinity/NaN/'8'/null` 真值表（含 `analyzed=1, factorAnswered=0`）。

#### R2（B4/B9 残留）fixture #24 的 `full clear` stats 期望写错

**位置**：spec L1003 “stats 按路径拆分：full clear `factorAnswered=1, analyzed=0`；full hit `factorAnswered=1`；stuffingOnly `analyzed=1` 且 `factorAnswered=0`…”。

**JS 实测**：`evaluateFactorBp` 全门正常返回（`writeRow:false` 或 `persist:false`）走 L350–405 第 3/5 步：`factorAnswered++` 与 `analyzed++` 均发生 → `factorAnswered=1, analyzed=1, persistSkipped=0`（P-persist 探针即 `analyzed=1,factorAnswered=1`；§3.5.3 L718 自己也写了 `stats.analyzed++`）。全门塞单命中（eqWallets=8）同样 `analyzed=1, factorAnswered=1`，`assessment=poor/stuffing_gate`。只有 `mapper_error` 路径是 `factorAnswered=1, errors=1, analyzed=0`。

**正确期望**：`full clear` = `factorAnswered=1, analyzed=1`（全门 hit 同）；`mapper_error` = `factorAnswered=1, analyzed=0, errors=1`；`stuffingOnly` = `analyzed=1, factorAnswered=0`；写失败 = `analyzed=1, factorAnswered=1, writeFailed=1`（stub insert error）。请更正 L1003 并把各字段写全。

#### R3（B1/B9 残留）fixture #29 `(b)/(d)/(e)` 的 canonical 输入未给全，所标 `secSinceAth/madeHigh120` 依赖未写字段

**位置**：spec L1008–1013（#29 “canonical 输入与实测输出… (b)/(d)/(e)”）。

**JS 实测**：`priceArc` 遍历全部非 outlier/非 null 价格（**不过滤 `dt=null`**），`ath` 更新行决定 `athDt`；`secSinceAth/madeHigh120` 取 `arc.athDt`。因此坏行（`dt=null`）的 `price_bnb` 会改变结果，而 #29 (b)/(d)/(e) 只写 bnb/wallet/有效行价格，未写坏行 `price_bnb`：
- (b) `[坏行 0.1@0xaa, +10s 0.2@0xbb(1.1e-9), +20s 0.3@0xcc(1.2e-9)]`：坏行 px=1e-9 时实测全部列值吻合（`secSinceAth=NaN, madeHigh120=false, chg=9.09, priceBuckets` 两 NaN-dt、holdersDelta60=1、openSeg/firstBuy/swing/launch* 一致）；若坏行 px>1.2e-9 则 `ath` 落在坏行 → `secSinceAth=null, madeHigh120=null`，与列值不符。
- (d) `[有限行(t0,0.1,0xaa,1e-9), 坏行(0.2,0xbb)]`：坏行 px=1e-9（或 ≤1e-9）→ 实测 `secSinceAth=0, madeHigh120=true`（与 spec 列的 null/null 不符）；坏行 px>1e-9（如 2e-9）→ `athDt=null` → null/null（但此时 `currentVsLaunchPct` 等随坏行价变化，spec 未列）。即 spec 的 null/null 只有在坏行价高于好行价时成立，输入未写。
- (e) `[坏行, 有限行(+10s,1.1e-9), 坏行]`：坏行 px=1e-9 时实测 `secSinceAth=NaN, madeHigh120=false`（非 spec 的 null/null）；要得 null/null 需最大价落在坏行（px≥1.1e-9 且 > 有限行价），输入未写。
- (a) 与 P-NaN-2 规则文字已核对一致；P-NaN-2 (b) 的下游值（chg=9.09/priceBuckets/holdersDelta60/openSeg/firstBuy/swing/launchCovered）全部复测吻合（在坏行 px=1e-9 前提下）。

**正确期望**：fixture #29 的 (a)–(f) 每例给出**完整行字段**（含坏行 `price_bnb`、`token_amount`、`block_number`、`log_index`、`trade_type`、`tx_hash` 与 meta），并把对应 `secSinceAth/madeHigh120` 按实际值更正（或明确“以 recorder oracle 为准”，删掉依赖未写字段的断言值）；(c) 规则补一句“athDt 取决于 priceArc 的最大价行（含 dt=null 的坏行）”。recorder 录制时用规范输入逐键生成 expected，避免再凭描述手算。

### 7.3 非阻断残留（r1 文档/引用级）

| # | 位置 | 问题 | 建议 |
|---|---|---|---|
| N1 | L1020 | “`kind=set` … 38/38 实测 locator 与 set 点 `anchorTickCount` 一致”——38 个 set 锚 locator **没有** `anchorTickCount` 键（实测 `with locator anchorTickCount=0`），仅 set point 38/38 都有 | 改“set point 38/38 均有 anchorTickCount；locator 无该键，走 fallback” |
| N2 | L1021 | kind=tick “anchorTickCount=匹配行（含）之前的行数”语义易读成不含匹配行；按 row 含匹配行（1-based index / sliceAsOf 含锚） | 改为“含匹配行的行数（= 匹配行 1-based 序号）” |
| N3 | L988 / L958 / L1068 / §2.3 / L1039 / L1042 | 交叉引用/笔误：L988 写 `Q-BP-26` 实为 `Q-BP-25`；L958 BP-9 的 `prepare_gate_layer（§3.7.1）`、`arbbot_preload（§3.7.2）` 应为 `§3.5.2`/`§3.5.6`（§3.7.1 是 cheat-snapshot、§3.7.2 是 launch-price）；L1068 列了仓库不存在的 `mine-set-meta.mjs`（实际 scripts/buy-point 只有 build-set/build-set-signals/run/lib/mine-ladder）；§2.3 “顶层…（24）”实际列出 20 项（+嵌套 26 项）；L1039 “BP-1..8（含 BP-10…）”；L1042 `equW` 拼写 | 顺手修正 |
| N4 | 跨 spec | `factor-checks.md` L981 仍写 `prepareGateLayer` “全程零 DB `from()` 调用”未带 arbBot 首次等待/注入 nuance（`cheat-analysis.md` §... 已带）；BP/cheat/factor-checks 引用可互链统一；`scripts/buy-point`/module-registry 归属在其它 spec 已存在，无需再改 | Lead/PM 同步 factor-checks 一处措辞 |
| N5 | 流程 | 修订者自报误写 `buy_point_analyses` 一行（id=313, token=0xabc）并已精确删除回读。spec L973/L1003 已强制 #24 所有写路径用 stub `deps.dbClient`（本 QA 已核对该文本）；本 QA 未触库验证删除动作，建议 Lead 按 DB 只读单条核验或要求修订者附回读记录 | 留档确认即可 |

### 7.4 最终结论

**`buy-point-analysis.md` r1（sha256 `272d5c47…e0ae`，1071 行）：FAIL（剩余 3 项轻量阻断 R1–R3；B1–B10 主体均已闭合/改写到位，Lead 七条裁定全部落文）。**

- B1–B10 的原始阻断项（dt=NaN 规则、人工锚点重建、Jev/state/旧链范围、persistSkipped、嵌套 non-finite、投影缺口、矩阵 gateArms、gate-layer 公式、fixture 协议/CHIP oracle/stub db、跨 spec 归属）均已逐项复核闭合；r1 未引入公式主体错误。
- R1/R2/R3 均为**局部错值/未给全输入**（`stuffingOnly` +Infinity、fixture #24 `analyzed`、fixture #29 坏行价与期望），直接改文即可，无需重审公式主体。修正 R1–R3（并顺带清理 N1–N4）后，建议判 **PASS** 进入实现/fixture 录制；在此之前按纪律不宣称“没有问题”。

---

## 8. r2 定向复验（最终结论）

**对象**：`docs/rust-migration/specs/richer-analysis/buy-point-analysis.md` r2（提交 `9bed7c23`，sha256 `6d7bccb6c424753e0ec168d94c9ceba3c1a12999abd23fc9817793304ba04d97`，1089 行；工作区无修改）。
**范围**：按协调要求仅定向复验 R1–R3、N1–N4（含 fixture 真值表与 Node 零 DB 实测），并核对 r2 未引入新错值。

### 8.1 R1–R3 闭合

| 项 | r2 修正位置 | 复验证据 | 状态 |
|---|---|---|---|
| R1 `stuffingOnly` +Infinity 语义 | §3.5.3 L721–723 拆全门 mapper 与 `stuffingOnly` 两条路径；§4 Q-BP-20（L900）、Q-BP-26（L906）；#20（L1001）；#24 真值表（L1011 附近）；§7.4（L1060） | 文本与 JS `evaluateFactorBp` 逐条一致：mapper 全门 `Number.isFinite` 过滤（±Infinity/NaN→null 不命中）；`stuffingOnly` 仅 `typeof number` 守卫，+Infinity 命中 poor/stuffing_gate、-Infinity/NaN 不命中（判 neutral/policy_stuffing_only 且带原值）、'8'/null/undefined 退 null 无 `stuffingEqWallets` 键；两路径 `analyzed++`（`stuffingOnly` 不增 `factorAnswered`） | **闭合** |
| R2 fixture #24 full clear stats | #24 重写为 canonical 行模板 + stub `dbClient`（L1006–1021）；stats 表分 full clear/hit、mapper_error、stuffingOnly、writeFailed、persist=false | 与 JS 实测/源码逐项一致：full clear/hit `analyzed=1, factorAnswered=1`；mapper_error `factorAnswered=1, analyzed=0, errors=1`；stuffingOnly `analyzed=1, factorAnswered=0`；写失败 `analyzed=1, factorAnswered=1, writeFailed=1, rowsWritten=0, errors=0`；persist=false 零写且 `persistSkipped=0`；insert 计数（full 写成功=1，mapper_error/stuffingOnly/persist=false=0） | **闭合** |
| R3 fixture #29 canonical 输入与期望 | #29 给出 (a)–(f) 完整行字段（含坏行 `price_bnb`/`token_amount`/`block_number`/`log_index`/`trade_type`/`tx_hash` 与 meta）及逐例期望（L1026–1032）；(c) 规则明确 `athDt` 取 `priceArc` 最大价行（含 `dt=null` 坏行） | 用 Node 零 DB 探针按 r2 canonical 行模板实测 (a)(b)(d)(e)(f)，所列值全部吻合：`(a)` dt `[null]`、tokenAge/span/secSinceAth/madeHigh120 null、openSeg 7 null、firstBuy `0.1/100/null/0xaa`、win120 `0/0`、launch* null；`(b)` dt `[null,NaN,NaN]`、tEnd/tokenAge/span/secSinceAth NaN、madeHigh120 false、chg 9.09、priceBuckets 两 NaN-dt、holdersDelta60=1、holdersNow=3、totalVolume 0.6、openSeg buyShare 0、firstBuy `0.1/16.7/null/0xaa`、swing `0/0/0/null`、launchCovered false、nearTail `0/0`；`(d)` dt `[0,null]`、secSinceAth 0、madeHigh120 true、priceBuckets `[]`、holdersDelta60=2、totalVolume 0.3、holdersNow=2、openSeg buyBnb .1/buyN 1/share 100/big 0、firstBuyShare 33.3、win120 `.1/1/100`、launchCovered true/launchPrice 1e-9、launchSquad `{1,0}`、launchDefer 全 0/false/null、nearTail 33.3/1；`(e)` dt `[null,NaN,null]`、tEnd/tokenAge/secSinceAth NaN、spanSec null、madeHigh120 false、currentVsAthPct -9.09、priceBuckets `[]`、holdersDelta60=2、totalVolume 0.6、holdersNow=3、openSeg 全 0、firstBuyShare 16.7、win120 `0`、launchCovered false、nearTail `0/0`；`(f)` dtBase=created、dt `[null,10]`、tokenAge 10、spanSec null、secSinceAth 0、madeHigh120 true、currentVsAthPct 0、launchCovered true、priceBuckets `[]`、holdersDelta60=2、totalVolume 0.3、holdersNow=2、chg 全 null | **闭合** |

### 8.2 N1–N4 闭合

| # | 状态 | 证据 |
|---|---|---|
| N1 人工锚点 set `anchorTickCount` | **闭合** | §6.2（L1038）已改为 set point 38/38 均有 `anchorTickCount`；locator 无该键、走 fallback；与实测一致 |
| N2 tick 锚 `anchorTickCount` 含匹配行 | **闭合** | §6.2（L1039）已改为“含匹配行的行数（= 匹配行 1-based 序号）”，并保留 BPA-045 `#mark` tickNo=3/70 行例 |
| N3 交叉引用/笔误（7 处） | **闭合** | 逐项 grep 核对：Q-BP-25 已改（L991）；BP-9 引用已改为 `§3.5.2`/`§3.5.6`（L961）；`mine-set-meta.mjs` 已删除，配套脚本统一列 `build-set-signals.cjs`（L14/L943/L1086）；§2.3 已写“实列 20 项；嵌套 26 键”（L259 附近）；L1039/L1057 已改“BP-1..8 + BP-10”；`equW` 拼写已改 `eqW`（L1060） |
| N4 跨 spec `factor-checks.md` 措辞 | **非阻断残留（已收窄）** | `factor-checks.md` L1104 现已带 `arbBotWallets:await _loadArbBotWallets()`，L1097 亦述 prebuilt 零 DB；但仍保留“全程零 DB `from()` 调用（`_test_gate_layer` B1b 锁）”字样、未同句写“首次未注入才 await loader/注入 Set 零 DB”的 nuance。`prepareGateLayer` 权威在 BP spec §3.5.2/§3.5.6，BP spec 文本已精确（注入 Set → 零 DB；生产首次 await loader 照 JS），不构成阻塞；建议 Lead/PM 顺手把 factor-checks 该句对齐即可 |

**N5（流程留档）**：r2 #24 已在 fixture 文本强制 persist:true 录制使用 stub `deps.dbClient`（L1006–1021 已核），本 QA 仍未触库复核历史误写行的删除；该动作属运维留档，不影响 spec 结论，建议 Lead 留存只读回读记录。

### 8.3 新引入问题核查

- r2 改动范围仅上述 R1–R3/N1–N3 文本与 #24/#29 fixture 模板，公式/投影/服务主体未改；逐项抽查 #20 CHIP oracle 例（空 answers + `market_pattern none`/`entry_shape normal_dip`/`holder_concentration strong` → `poor/chip_gate` prob 0.9，P-nested 实测一致）与 #29 canonical 实测无新错值。
- r2 未改变先前已复核的 76/28/11/146 键数、BP 导出数、BPF3 门链（塞单门为唯一 BPF3 代码拒因）、Jev/state/旧链不迁边界与矩阵口径。

### 8.4 最终结论

**`buy-point-analysis.md` r2（sha256 `6d7bccb6…4d97`，1089 行）：PASS。**

- R1–R3 三项阻断全部按实测闭合；N1–N3 已清理，N4 仅剩跨 spec 一句非阻断措辞（权威在 BP spec 且已准确），N5 为流程留档。
- 无剩余阻断，可进入实现/fixture 录制（#24 录制须按 spec 使用 stub `deps.dbClient`；#29 用 `recorder` 以 canonical 输入生成 expected，勿再手算）。

