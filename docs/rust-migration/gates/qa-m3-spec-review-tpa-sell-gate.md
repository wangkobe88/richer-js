# QA 预审报告：M3 TPA 门 / 卖出过滤门层 / 卖侧分析辅助（tpa-sell-gate）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；本地核对 15 个目标 JS 文件相对基线 `git diff --stat` 为空（未变）
- 审阅时工作区 HEAD：`25064d0c`（审阅期间并行会话推进；本 spec 最近提交为 `5744dfdc`，文件未改动）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md`（1321 行；sha256 `373f706ed8186d397257ad6e73b1b10d598f0fe7087ca121128bdba362973cff`）
- 上游参照：`richer-core/fa-shared-constants.md`（§4/§7/§8）、`richer-core/fa-pure-monitors.md`（§5）、`richer-strategy/strategy-engine-legs.md`（§4.4.4/§4.4.6）、`richer-analysis/point-type-routing.md`、`docs/rust-migration/ledger.json`、`pointtype-arm-matrix.json`、`test-matrix.json`
- 方法：逐节对照 JS 源码、独立 Node 零 DB 探针、重放相关 `_test_*.cjs`、核对矩阵/ledger/test-matrix；只创建本报告，未改 spec/JS/Rust/台账，未 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `tpa-sell-gate.md` | **NEEDS-FIX** | TPA conviction-v1 公式/阈值/命中序、TPA 服务主链、卖出门层判据与 7×sellPointType 矩阵、卖侧辅助公式与 §数值例主体核对正确，13 个目标 JS 单测基线全绿；但存在 **7 项契约级/边界级错误**（`judgeFactorSellFilter` info 为 37/43 键两形状而非固定 44 键、`judgeSellGateLayer` 早退返回 5 键 null 而非无 pointType/gateLayer 键、`PROFIT_LOCK_MCAP_TIERS` 缺 nameLabel 致 Low 腿名错、`evaluateTpaGate` 可 throw、`selectTopBuyers` 非数组行为、`execution_reason` 文案、`SPIKE_LEG_SIGNATURE_RE` JS 正则语义未锁），另有若干测试锚/计数/常量路径勘误与 O-2 依赖缺口。 |

> 补充核对基线事实：**本基线卖出门链是 7 门（SG8：`weak_zhuang` + 6 过滤门），不是 8 门**——`strong_downtrend_hold` 已于 T438（2026-12-21）删除（`sell-gate-layer.js` L128/L133-141 与 `_test_sell_gate_layer` I 段锁定）；spec §3.4.1/§3.4.4 按 7 门书写是正确的，任务口述的「8 门」需以基线源码为准。

---

## 0. 实测记录（可复现）

### 0.1 版本、基线与矩阵

| 检查 | 实测结果 |
|---|---|
| 目标 JS 文件相对 `093732b3` | 15 个目标文件 `git diff --stat 093732b3..HEAD -- ...` 为空 |
| spec sha256 / 行数 | `373f706e…973cff` / 1321 行 |
| `pointtype-arm-matrix.json` | `pointTypes` 29（active 11 / inactive 18）、`sellPointTypes` 7（全 active）、**带 `tpaCheck` 键的 pointType = 0**（TPA 默认 dormant） |
| `resolveGateActivation` | `undefined/null/{}` → `tpa:'skip'`；`{tpaCheck:'active'}` → active；`{tpaCheck:'yes'}` / `true` / `'skip'` → skip |
| `ledger.json` 缺失条目（O-1） | 以下 7 文件无独立 module 条目：`factor-sell-filter.js`、`sell-gate-layer.js`、`profit-lock-exit.js`、`dip-bounce-exit.js`、`premise-fail-exit.js`、`high-profit-no-backing-exit.js`、`participant-profile.js`；另有 `analysis.point-type-router` / `strategy.sell-point-type-router` 双挂 `sell-point-type-router.js`；`test-matrix.json` 对应 15 条为 `pending-triage`（O-2 两文件亦在其中） |

### 0.2 JS 单测重放（`perl -e 'alarm N; exec @ARGV' node test/<file>`）

| 测试文件 | 实测结果 | 备注 |
|---|---|---|
| `_test_tpa_gate.cjs` | **29 通过 / 0 失败**（exit 0） | 与 spec §4.1/§6.1 一致 |
| `_test_tpa_conviction.cjs` | **32 通过 / 0 失败** | 一致 |
| `_test_factor_sell_filter.cjs` | **242 断言通过** | 一致 |
| `_test_sell_gate_layer.cjs` | **164 通过 / 0 失败** | 一致 |
| `_test_sell_point_type_router.cjs` | **107 通过 / 0 失败** | 一致 |
| `_test_profit_lock_exit.cjs` | **45 通过 / 0 失败** | 一致 |
| `_test_high_profit_no_backing_exit.cjs` | **14 通过 / 0 失败** | 一致 |
| `_test_weak_zhuang_system.cjs` | **37 通过 / 0 失败** | 一致 |
| `_test_stall_restart.cjs` | **73 通过 / 0 失败** | 一致 |
| `_test_participant_profile.cjs` | **19 通过 / 0 失败** | 一致 |
| `_test_entry_small_sell_bundle_exit.cjs` | **20 通过 / 0 失败** | 一致 |
| `_test_mm_shape_monitor.cjs` | **97 通过 / 0 失败** | 一致 |
| `_test_backtest_tpa_tick_time.cjs` | **12 通过 / 0 失败** | 一致 |
| 补充依赖：`_test_wallet_scorer.cjs` | **214 通过 / 0 失败** | spec §6.1 写「未跑但须登记」；实际基线可跑且全绿 |
| 补充依赖：`_test_wallet_profile_builder.cjs` | **103 通过 / 0 失败** | 同上 |
| 补充锚：`_test_entry_premise.cjs` | **48 通过 / 1 失败（exit 1）** | **基线红**：仅 I1（`POLICY` deepEqual，注册表 policy 臂集合漂移：多 `mm_reg_launch_bundle_cluster_dom` 等/少 `mm_early_same_wallet_roundtrip` 等）；与 premise-fail-exit 纯常量无关，但 spec §3.6.3 未标注基线红 |

### 0.3 独立 Node 零 DB 探针（关键输出）

| 探针/主题 | 实测输出 | 对照 spec |
|---|---|---|
| conviction 标准场景 | `tickCount:9, holderCount:5`；庄 `top1SharePct:36.36, top3SharePct:81.82, bigCount:4, top1HoldFrac:0.8, top3HoldFracAvg:0.9333, bigHoldFracAvg:0.95, retention:0.8944, top3BuyBnbSum:1, commitment:0.5, strength:69.7`；散户 `holderCount:2, buyerCount:3, buyersStillHold:2, buyerHoldRate:0.6667, buyBnb:0.5, sellBnb:0.26, retention:0.4, breadth:0.1333, recentBuyBnb:0.4, recentSellBnb:0.38, recentSellRatio:0.4872, recentBuyers:2, recentBuyersStillHold:1, recentHoldRate:0.5, willingness:42.3`；`convictionScore:56` | §3.1.2 一致 |
| conviction gate | 标准 → `low_retail_willingness(42.3≤60)`；`hf=0.7999`→`zhuang_dumped`、`0.8`→pass；`strength=65` 命中；四低→`zhuang_dumped`；`zhuangStrength:-Infinity`→`weak_zhuang value:-Infinity`；全 NaN→pass | §3.1.5 一致 |
| unavailable 顺序 | `no_token_ticks` → `no_as_of_ms` → `no_net_tokens` → `no_ticks_in_window` → `no_positive_holders` | §3.1.2 一致 |
| walletHistory | 3×5x → `{score:6.966,counted:3,hit2x:3,tokens:3,bestMultiple:5}`；F2 三流水类剔除 → `excluded:3,counted:1,score:3.322`；F4 outlier 跳过 → `score:2.322`；aggregate 例 → `{score:4,top3Score:5,holderCount:4,holdersWithHistory:3}` | §3.1.3/§3.1.4 一致 |
| TPA 行 / 快照 | conviction 行 `value:"庄强度 69.7 / 散户意愿 44.1 / 综合 56.9 / 最大持仓留存 1.00 / holders 6"`、line 全文、code `low_retail_willingness`；legacy 行 `score 1.2 / ratio null / holders 5`；snapshot 恰 **34 键**（`TPAPre_zhuangHoldRetentionPct:90, TPAPre_retailHoldRetentionPct:40, TPAPre_retailSellRatioPct:30, TPAAnalyzed:1`）；默认服务单 holder → `hit:true, code:'weak_zhuang', score:1.431, ratio:null, ratioInfinite:true, holdersAnalyzed:1` | §3.2.1/§3.2.3 一致 |
| O-3 `walletScore:null` | `evaluate` → `{status:'fail', reason:"Cannot read properties of null (reading 'strategy')"}` | §3.2.1/§8 O-3 一致 |
| sell-gate 矩阵例 | `at(10,FAME,null)` summary `{total:7,activated:2,hit:1,exempt:0,blocked:1}`；`at(5,FAME)` `normal` 放行 summary `1/1/0/0`；`at(20,FAME)` `high_cap` 三门激活；`mega_cap` famous skip；recovery 例、stall/activity 对象维度例、dip/small/mmShape/spike/profitLock/smartUnwound/weak_zhuang 例全部与 §3.4.4 一致 | §3.4.4 一致 |
| sellPointType 分类例 | mega_cap / market_maker_loss / normal 的 type、policy、snapshot、note 与 §3.5.1 一致；`normal` 兜底 snapshot `{}`；`mmCond` 13 类型文本与 §3.5.1 逐字一致 | §3.5.1 一致 |
| `judgeFactorSellFilter` info 形状 | **非管辖**（`pp=20, curVs=9`）→ **37 键**；**管辖**（`pp=20, curVs=10`）→ **43 键**；非管辖 recovery 命中仍 **37 键**；差异恰 6 键（见 B1） | **与 spec §3.3.3 L651/L690-695/L703 不符** |
| `judgeSellGateLayer` 早退 | `judgeSellGateLayer(null,{},null)` → `{blocked:false,rule:null,info:null,pointType:null,gateLayer:null}`，键集 5 键（均在场）；`_factorSellFilterEvaluate` 早退才是 3 键 | **与 spec §3.4.4 L912 括号矛盾** |
| `evaluateTpaGate` 非法 convictionLines | `{conviction:{available:true}, convictionLines:{zhuangStrengthThr:'x'}, score:5, ratio:5}` → **throw** `[TpaConviction] conviction.lines.zhuangStrengthThr 非法（=NaN，须有限数值 ≥0 ≤100）` | **与 §2.2 L83「无 throw」不符** |
| `selectTopBuyers` 非数组 | `null/undefined/false/0` → `[]`；**`{}` / `5` → throw TypeError `(tickRows || []) is not iterable`**；`'abc'` → 迭代字符返回 `[]`；`opts=null` → throw reading `topN` | **与 §2.2 L98「非数组→[]」不符** |
| `stall-restart` | full 命中；`d=null` legs 11 键全 null；`d=undefined/{}` JSON legs `{}`；**`d=0` legs 各键=0、`d=false`=false、`d=''`=''、`d=5/'abc'`=undefined** | §3.6.5 只覆盖 null/undefined/{}；见 B8 |
| `participant-profile` | 下中位/小亏带/young 分母/bot 标签/B4=50%/B6 `medianRealizedProfit:-300`/空输入形状全与 spec 一致；`aggregateParticipantProfile(..., null)` 抛 reading `nowSec` | §3.6.6 主体一致；opts=null 边界见 B5 |
| `trimWalletTicksBuffer` | 钱包与 token 索引各 2 行、各裁 1 行 → 返回 `{rows:1,wallets:0}`（**只统计钱包 map 的删行**，token 删行不进 rows） | 与 §3.2.2 L442 措辞需精确化（见 B9） |
| `PROFIT_LOCK_MCAP_TIERS`/腿 | 5 项各有 `key`/`label`/`nameLabel`；**Low `nameLabel='低市值10以下'`（label 为 `低市值<10`）**；`PROFIT_LOCK_SELL_LEGS[4].name='高点回撤锁利-低市值10以下-即刻全清'` | **§3.6.1 L1014/L1019 缺字段/错值** |
| `_packProfile` 键数 | 实测 **30 键**（spec L513 写 34）；`buildProfileFromTicks` 实测 29 键（spec L583 正确），`_packProfile` 实际读取 28 个（未读 `effectiveTokenCount`） | 见 N1 |
| `SPIKE_LEG_SIGNATURE_RE` | `chg5Pct >= 30` true；`xchg5Pct >= 30` false；`é chg5Pct >= 1` true；`chg5Pct\u00a0>= 1` true；`chg5Pct\u0085>= 1` false；`chg5Pct\t>= 1` true | 需锁 JS `\b`/`\s` 语义（见 B7） |
| info 键数（`info` 文内自身） | 非管辖 37 键、管辖 43 键；**不存在 44 键形状**（spec L651 写 44 且称固定） | 见 B1 |

---

## 1. 已核对一致（无需修改的部分）

1. **TPA conviction-v1**（§3.1）：
   - 配置解析/默认值/`_assertNum` 错误文案（含 `=NaN`）/`enabled` 仅字面 `false` 关/`excludeCategories` 校验均与 `tpa-conviction.js` 一致；`computeConviction` 的账本、尘 tick 严格 `<`、asOf `ts===asOf` 计入、`_walletOf` 回落、留存/投入/散户四分量、`_r1.._r4`、排序与输出形状、5 种 unavailable reason 顺序、`computeWalletHistoryQuality` 首买/闭区间/outlier 严格 `true`/log2/hit2x 恰线/配置异常、`aggregateWalletHistoryQuality` 的原始索引 top3 quirk、`evaluateConvictionGate` 优先级与恰线/无 finite 检查 quirk（O-7）均实测一致。
   - 标准数值 `69.7 / 42.3 / 56`、B2/B3/B4 边界反证、walletHistory F1-F4 数值与 §3.1 全一致。
2. **TPA gate 纯函数核与 service**（§3.2）：
   - `resolveTpaLines` 文案用原始值、`evaluateTpaGate` legacy×conviction×gmgnExempt×enabled 逻辑与输出全集、`buildTpaGateRow` 五态/11 键/文案、`buildTpaFactorsSnapshot` **34 键**（实测恰 34，字段顺序/可空转换正确）、`mergeConfig` 各分支（含 `walletScore:null`、`gmgnFilter:null`、`conviction:null`、lines 无子键合并）均一致。
   - `TpaGateService` 构造/`_walletScoreParams`/`_gmgnFilter` 显式 `===true` 与 exemptPct 校验/`liveTicksRetainHours` 校验、索引注入/`ingest`/`trim`（timestamp 优先、`>= cutoff`、起点单调、token 索引同裁）、`evaluate` 主链（top20 剔除 GMGN、`_gmgnShareStats`、top5 摘要、conviction、walletHistory、`ratioInfinite`、`durationMs/asOfMs`）、`_fetchWalletTicksBatch` 内存开区间与 DB 查询形状、`_fetchWalletTicks`、`preloadRecentWalletTicks` 的 id 倒序游标/MAX_PAGES/窗口/起点、`preloadTokenProfiles` 100/8 并发与失败不写、`_fetchTokenProfiles` 失败写 null、`_buildProfileFromTicks` 的 cachedOnly/`_alignClassifiedAsOf`、`_normalizeTokenProfile`、`_queryTokenProfileChunk` 列清单、`packProfile` 字段清单与 `isHighFreq=200` 均与源码一致（仅 L513 键数笔误见 N1）。
   - **内存零 DB**：注入索引/缓存路径 `evaluate` 不触 `.from`（`_test_tpa_gate` C1-C3 通过）；DB adapter 契约（trait 化、`Clock` 注入、`asOfMs` 缺省回落、durationMs）与源码一致（O-5 见 §5）。
   - **引擎/门层协作**：`AbstractTradingEngine._gateLayerEvaluate` 仅在 `activation.tpa==='active' && fpEffectivePass` 调 TPA；FP 拒时 tpa=null；`decideGateLayer` 投影字段不含 conviction/legacyHit；`buildGateLayerRows` 仅激活时出行；`buildTpaFactorsSnapshot` 仅 assessed 写 `tpaFactors` 均与源码一致。**注意：TPA 使用自有 wallet/token 索引，不消费 `prepareGateLayer`/行环快照**（源码注释与调用顺序确认）；spec 未明写此「不消费」负极约束，建议补一句防止 M5 误接线（非阻断）。
   - 激活 dormant/脏值 skip：已核对（见 §0.1）。
3. **卖出门层 / factor-sell-filter**（§3.3–§3.5）：
   - Gate 注册表/链序/文案、7 门（SG8）判据、`resolveSellGateActivation`（含直接调用脏字符串 `'active'` 的 quirk）、`evaluateSellGateArms` 所有门/豁免/证据字段/`recovery.exempt=false`（O-6）、`decideSellGateLayer` rows/offBy/summary/primary/triggerRule、`rowValue`/`rowLine` 模板（含 `fmt`/`-0`、`smart_hold` T318 段、stall/activity/weak 文案）、`judgeSellGateLayer` 主路径、7 个 sellPointType policy 矩阵、`effectiveSellPointTypePolicy`、policy 维度与 `SELL_PASS_GATE_IDS` 归属均核对一致（除 B1/B2/B6/B7）。
   - 全部豁免链序（small bundle＞dip bounce＞smart unwound＞profit lock/fs＞spike trim＞mm loss broken＞mm shape broken＞downtrend confirmed＞famous cheap exit）、触发腿特例（下跌腿压 famous/smart、断流腿压 recovery）、profitLock 高/低档与 late_pit 例外、O-4 `machineHold.minNetBuyBnb<0` 接受、归一化默认/错误/`arms` 退役文案、`judgeFactorSellFilter` 判断树与优先级（除 B1 info 形状）均与 JS 一致。
   - 引擎被拦视同未触发：清确认窗、`_startSellLegCooldown`、不调 `_emitSellSignal`、连续拦截 `(token|leg)` 同 rule 去重/放行清键、高优先级冷却不遮低优先级均与 `AbstractTradingEngine` 两引擎接线一致（`_factorSellFilterEvaluate` 早退只对非检测腿、检测腿过通过门均正确）。
4. **卖侧辅助模块**（§3.6）：
   - `dip-bounce-exit` 条件/腿字段（条件逐字一致）、`premise-fail-exit` 条件/腿字段/来源常量、`high-profit-no-backing-exit` 常量/条件/腿/签名 helper（不接入 gate）、`stall-restart` 全部常量/fail 9 项顺序/边界（59/60、0.0299/0.03、2/3、11/12、5/6、0.549/0.55、79.9/80、4.999/5）/`null` 行为、`participant-profile` 常量/`selectTopBuyers` 聚合及排序/`median` 下中位/`aggregateParticipantProfile` 下中位、小亏带 `(-2000,0]`、young 分母 `!=null` 细节、bot tags、空输入、服务 `_participantProfile` 50/批查询/fail-open/digest/统计均核对一致。
   - `profit-lock-exit` 公式/条件串/tierClause/旧新签名/`PROFIT_LOCK_SELL_LEGS` 结构/去抖配置与真值表一致（仅 tiers 展开缺字段见 B3、描述未全文见 N）。
5. **数值例**：§3.1.2 标准场景、§3.1.3 F1/F2/F4、§3.1.4 aggregate、§3.2.1 行/快照、§3.2.3 单 holder、§3.4.4 各 `at/sg*` 例、§3.6.5 stall 边界、§3.6.6 participant B4/B6/B8、§3.4.4/§3.6 相关数值均独立复测（结果见 §0.3；其中 convictionScore JS 为 `56`，`56.0` 仅测试标题写法）。
6. **核心纯模块只引用不重复 / 分类归属**：spec §3.6.7 引用 `fa-pure-monitors.md` §5 与 `fa-shared-constants.md` §8；§3.5 只放运行时 policy 矩阵，分类本体明确归 `point-type-routing`；无完整重复实现（仅 L738 的 `SELL_PASS_GATE_IDS` 代码块重述与路径名见 N2）。
7. **停用依赖泄漏**：目标 JS 模块不依赖 narrative/Jev/OnlineProfileBuilder/GMGN API；`tpaGate.gmgnFilter` 仅读 FA 内存 `_walletRoutedBuyBnb`；`participant-profile` 只读保留的 `gmgn_wallet_profiles` 且默认关闭/回测 `_persist` 门控；无停用服务泄漏。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. `judgeFactorSellFilter` 的 `info` 是 **37/43 键两形状**，不是固定 44 键

- **spec 位置**：§3.3.3 L651（「`info` 键序固定（实测 44 键）」）、L690-695（把 6 个键列在固定表内）、L703（「不管辖也带完整 info 留痕」）；同时影响 §3.4.5 L941 / §3.7 的 `metadata.factorSellFilter` 形状。
- **JS 实测反例**（`factor-sell-filter.js` L432-467 建 37 键；L540-548 非管辖早退；L564-566、L582-584 仅在管辖路径追加 6 键）：
  - `judgeFactorSellFilter(normalize({enabled:true}).normalized, {profitPercent:20, currentVsLaunchPct:9}, null)` → `{blocked:false, rule:null, info}`，`Object.keys(info).length === 37`，**不存在** `famousCopyWalletCircPct / sinceLastFamousAnyBuySec / releaseNoBuySec / smartCopyWalletCircPct / sinceLastSmartAnyBuySec / smartReleaseNoBuySec`。
  - 同配置 `{profitPercent:20, currentVsLaunchPct:10}`（或 `pp≥50`）→ `info` 43 键（末尾追加上述 6 键）。
  - 非管辖但 recovery 命中 `{profitPercent:20, currentVsLaunchPct:9, peakProfitPct:97, chg5Pct:6.2}` → `blocked:true, rule:'recovery_hold'`，`info` 仍 **37 键**。
  - 经 `judgeSellGateLayer` 同样传播：`{marketCap:10, profitPercent:20, currentVsLaunchPct:5, sinceLastFamousBigBuySec:5, recentFamousSellBnb:0}` → `blocked:true, rule:'famous_hold', pointType:'mid_cap', info` **37 键**。
- **正确期望**：明确写两形状并给出逐键清单/顺序：
  - 始终 37 键（L432-467 + L484-486 + L510-513 + L524-525，即 §3.3.3 L653-689 的 37 键）；
  - 仅在 `ppGoverned || curVsGoverned`（L540-548 不早退）时，末尾追加 6 键（L690-695），共 43 键；
  - 去掉「44 键」「固定」「完整 info」表述；fixture 必须同时覆盖非管辖（含 recovery 非管辖）37 键与管辖 43 键，且 Rust 输出应保留键缺失而不是补 null。

### B2. `judgeSellGateLayer` 早退返回 **5 键（pointType/gateLayer 为 null）**，不是「无这两键」

- **spec 位置**：§3.4.4 L912（同一句既写 `{..., pointType:null, gateLayer:null}` 又写「**无 `gateLayer`/`pointType` 键**」）；§2.2 L96 写「无 famousHold 段且非检测腿→恒放行无留痕」也易误读；§3.4.5 L940 描述的是引擎包装层早退。
- **JS 实测**：`sell-gate-layer.js` L710-711 `judgeSellGateLayer(null, {}, null)` 返回 `{blocked:false, rule:null, info:null, pointType:null, gateLayer:null}`（`Object.keys` = `['blocked','rule','info','pointType','gateLayer']`，5 键均在）。只有 `AbstractTradingEngine._factorSellFilterEvaluate` L2939 的无配置非检测腿早退返回 3 键 `{blocked:false, rule:null, info:null}`（`_test_weak_zhuang_system` E3 锁 3 键）。
- **正确期望**：区分两层——`judgeSellGateLayer` 恒返回 5 键（早退时 `pointType/gateLayer` 显式为 null）；引擎包装层早退才是不含两键的 3 键。fixture 须分别断言键存在性与值。

### B3. `PROFIT_LOCK_MCAP_TIERS` 缺 `key`/`nameLabel`，Low 档 `nameLabel` 与 `label` 不同 → 直接导致 Low 卖腿名错误

- **spec 位置**：§3.6.1 L1014（表用 `...` 省略 Ultra/High/Mid/Low 的 `key`，且给 Low 只写 `label:'低市值<10'`、未写 `nameLabel`；其余档也未写 `nameLabel`）、L1019（腿名模板 `高点回撤锁利-${nameLabel}-即刻全清`）。
- **JS 实测**（`profit-lock-exit.js` L45-51、L82-100）：
  - 5 档完整对象各含 `key`、`label`、`nameLabel`：
    - Mega `key:'Mega', label:'极高市值≥40', nameLabel:'极高市值≥40'`
    - Ultra `key:'Ultra', label:'超高市值27~40', nameLabel:'超高市值27~40'`
    - High `key:'High', label:'高市值15~27', nameLabel:'高市值15~27'`
    - Mid `key:'Mid', label:'中高市值10~15', nameLabel:'中高市值10~15'`
    - **Low `key:'Low', label:'低市值<10', nameLabel:'低市值10以下'`**（两者不等）
  - 实际腿名：`高点回撤锁利-极高市值≥40-即刻全清` / `…超高市值27~40…` / `…高市值15~27…` / `…中高市值10~15…` / **`高点回撤锁利-低市值10以下-即刻全清`**（按 spec 以 label 代入会得到错误的「低市值<10」）。
- **正确期望**：补全 5 个 tier 的全部字段（尤其 `key`/`nameLabel`）及 5 条腿名；`PROFIT_LOCK_SELL_LEGS` 每项 `description` 全文（L93-99 生成的 5 段）也应补入或明确要求 fixture 从 JS 录音，不能以 `description:...` 让实现者猜。

### B4. `evaluateTpaGate` 并非「无 throw」：`convictionLines` 非法会向外抛 `[TpaConviction]` 错误

- **spec 位置**：§2.2 L83（`evaluateTpaGate(input)` 失败/异常方向写「无 throw（纯计算；`input.lines` 原样传出）」）。
- **JS 实测**：`tpa-gate.js` L109-125 在 `convictionInput && convictionEnabled !== false` 时调用 `evaluateConvictionGate(convictionInput, convictionLines)`，后者 L437 先 `_resolveLines(lines)`；探针：
  `evaluateTpaGate({lines: DEFAULT_LINES, conviction:{available:true}, convictionLines:{zhuangStrengthThr:'x'}, score:5, ratio:5})`
  → **抛出** `[TpaConviction] conviction.lines.zhuangStrengthThr 非法（=NaN，须有限数值 ≥0 ≤100）`。
  仅当 `conviction` 缺失或 `convictionEnabled === false` 时不进入校验；`TpaGateService.evaluate` 因外层 try/catch 会转 `{status:'fail',...}`，不能反推纯函数不抛。
- **正确期望**：改为「纯函数核在 `convictionEnabled` 时透传 `evaluateConvictionGate` 的 `lines` 校验异常；`input.lines` 本身不做校验；service 外层 catch 兜底」；Value 入口 fixture 须覆盖该 throw（`$jsThrow`）或明确 typed 入口只接收已校验配置并单测该语义。

### B5. `selectTopBuyers` 的「非数组→[]」不成立；`opts=null` / 非可迭代 truthy 值会抛错

- **spec 位置**：§2.2 L98（缺失/空值语义「非数组→`[]`」）；§3.6.6 L1079-1082 只写 `opts` 为 undefined 默认 `{}` 与 `tickRows || []`；§4.3 L1175 又列 `opts 缺省/null/NaN/…`。
- **JS 实测**（`participant-profile.js` L40-56）：
  - `selectTopBuyers(null/undefined/false/0)` → `[]`；
  - `selectTopBuyers({})` / `selectTopBuyers(5)` → **throw TypeError** `(tickRows || []) is not iterable`；
  - `selectTopBuyers('abc')` → 逐字符迭代（`r.trade_type` undefined）→ `[]`（不是非数组即空，而是恰好跳过）；
  - `selectTopBuyers(rows, null)` → **throw** `Cannot read properties of null (reading 'topN')`（`aggregateParticipantProfile(..., null)` 同理读 `nowSec`）。
- **正确期望**：表行改为「falsy（null/undefined/false/0）→ []；truthy 非可迭代（对象/数字）→ TypeError；字符串按字符迭代」；`opts` 仅 undefined 走 `{}`，显式 null 抛错；在 fuzz/fixture（Value 入口）中编码这些错误，不要吞成 `[]`。

### B6. `_persistFactorSellFilterSignal` 的 `execution_reason` 不带盾牌前缀，且 spec 漏了 TradeSignal 身份字段

- **spec 位置**：§3.4.5 L941（先定义 `reason:'🛡 因子卖出过滤拦截（<rule>）'`，metadata 又写 `execution_reason: reason`）。
- **JS 实测**（`AbstractTradingEngine.js` L2993-3026）：
  - 局部变量 `const reason = '因子卖出过滤拦截（' + res.rule + '）'`（**无** `🛡 `）；
  - `signal.reason = '🛡 ' + reason`；
  - `metadata.execution_reason = reason`（**无** `🛡 `）；`metadata.reason` 不存在。
  - 另 `TradeSignal` 构造还传 `experimentId`、`tokenAddress: token?.token`、`tokenSymbol: token?.symbol || null`、`chain: 'bsc'`；spec L941 未列，精确信号行对拍时缺这四键会 diff。
- **正确期望**：区分 `signal.reason`（含 `🛡 `）与 `metadata.execution_reason`（不含）；补全构造字段与全部 metadata 键序（`execution_status, execution_reason, factorSellFilter, strategyId, strategyName, price, currentPrice, profitPercent, 条件 stallClose/sellPointType/sellGateLayer`）。

### B7. `SPIKE_LEG_SIGNATURE_RE` 未锁 JS 正则语义（`\b` 为 ASCII word boundary、`\s` 为 JS 空白集）

- **spec 位置**：§3.4.1 L739 仅给出 `SPIKE_LEG_SIGNATURE_RE = /\bchg5Pct\s*>=/`，§3.4.3 L770 直接说 `.test(condText)`；未像 `mm-shape-monitor`（core spec §5.4 QA F4）那样规定 JS 等价 matcher。
- **JS 实测**（`sell-gate-layer.js` L150）：
  - `/\bchg5Pct\s*>=/.test('é chg5Pct >= 1')` → **true**（`é` 非 ASCII word，边界成立）；
  - `'chg5Pct\u00a0>= 1'` → **true**（NBSP 属 JS `\s`）；
  - `'chg5Pct\t>= 1'` → **true**；`'xchg5Pct >= 30'` → **false**；
  - `'chg5Pct\u0085>= 1'` → **false**（U+0085 不属 JS `\s`）。
  若 Rust 直接用默认 `regex`（Unicode `\b`/`\s`），U+0085/NBSP/非 ASCII 前缀行为会不同，可能把非冲高腿误判为冲高腿豁免。
- **正确期望**：在 §3.4.1/§4.3 引用 core `fa-pure-monitors.md` §5.4 的手写 JS 等价 matcher 约束（精确 `\s` 字符集 + ASCII `\b`），新增 `spike_leg_signature` fixture 覆盖上述反例，并与 JS `RegExp.prototype.test` 做随机文本差分 fuzz。

### B8. `stall-restart` `d` 的 falsy 非 null 边界与 `stallRestart*` 九键口径不一致

- **spec 位置**：§2.2 L97（`d null → legs 全 null；d undefined/{} → legs 键缺失`）、§3.6.5 L1058（只写 null/undefined/{}）、§4.3 L1174（`d` 含非对象数字/字符串）、§3.6.5 L1072（「`stallRestart*` 九键（`burstLastGapSec` 及 **8 个** `stallRestart*`）」）。
- **JS 实测**（`stall-restart.js` L69-81）：`d && d.key` 对 **所有 falsy** 返回 `d` 本身：
  - `d=null` → 11 键全 null；`d=undefined` / `{}` → 11 值 undefined（JSON `{}`）；
  - **`d=0` → legs 各键=0；`d=false` → false；`d=''` → ''；`d=NaN` → NaN**；
  - `d=5` / `'abc'` → 11 值 undefined（JSON `{}`）。
  - `cheat-snapshot.js` 实际产出 **9 个 `stallRestart*`**（ExitSide/ExitBnb/ExitToAnchorSec/WaveRows/EarlyWallets/VolPreBnb/Holders/Buyers/Retention）+ `burstLastGapSec` + `athVsLaunchPct`（共 11 个输入键）；L1072 的「九键（burstLastGapSec + 8 个 stallRestart*）」少算 1 个 `stallRestart*` 且漏 `athVsLaunchPct`。
- **正确期望**：按 `d &&` 的 JS falsy 语义逐值写清（Value 入口必须区分 null/undefined/falsy 标量/truthy 原语），fixture 覆盖 `d=0/false/''/NaN/5/'abc'`；下游键数改为「9 个 `stallRestart*` + `burstLastGapSec` + `athVsLaunchPct`（共 11 键）」。

### B9. `trimWalletTicksBuffer` 返回的 `rows` 只统计钱包索引删行，不含 token 索引删行

- **spec 位置**：§3.2.2 L441-442（钱包循环 `removedRows += removed`；token 循环仅写「同款 filter…（**不计入返回的 `wallets`**）」）。
- **JS 实测**（`tpa-gate.js` L531-554）：token map 裁掉的 `kept` 不累加 `removedRows`；构造钱包与 token 各 2 行、各裁 1 行 → 返回 `{rows:1, wallets:0}`（不是 `rows:2`）。只有 token 索引有行、钱包没有时返回 `{rows:0,wallets:0}`。
- **正确期望**：L442 改为「token 索引同款 filter，但删行数与空条目均不计入返回的 `rows`/`wallets`（返回仅钱包索引统计）」；fixture 加「钱包/token 行数不等」用例锁返回值。

### B10. 测试锚事实错误 / 基线红未标注（QA 重放与 fixture 规划会误判）

- **spec 位置**：§3.6.2 L1035（`_test_sell_gate_layer.cjs`（dipBounce 相关 E/L 段））；§3.6.3 L1042（`_test_entry_premise.cjs` 部分）；§6.1 L1200（`_test_wallet_scorer.cjs`、`_test_wallet_profile_builder.cjs`「未跑但须登记」）。
- **实测**：
  - `grep -n 'dipBounce\|dip_bounce\|late_pit_shakeout_reclaim' test/_test_sell_gate_layer.cjs` **零命中**；该测试无 dipBounce 相关 E/L 段（`sgDipBounce`/`sgSmallBundle` 是作者 /tmp probe，不是现有测试）。实际 dipBounce 签名只被 `_test_profit_lock_exit` A6 负例覆盖（不被误识为 profitLock）；需在 spec 标注新 fixture 或补测试，而不是指向不存在的 E/L 段。
  - `_test_entry_premise.cjs` 基线 **48 通过 / 1 失败**（I1 `POLICY` deepEqual 因注册表 policy 臂集合漂移，与 premise-fail-exit 纯常量无关）；spec §3.6.3 只写「部分」，未标基线红；若按整文件重放会误判为 Rust 回归/或阻塞验收。
  - `_test_wallet_scorer.cjs`（214/0）与 `_test_wallet_profile_builder.cjs`（103/0）实际基线全绿，spec §6.1 称「未跑」应改为实测基线并纳入 O-2 测试映射。
  - 现有 JS 测试**没有**覆盖：`preloadRecentWalletTicks` / `preloadTokenProfiles` / `prewarmTokenProfiles` 的 DB 查询形状与失败语义、`_alignClassifiedAsOf`、`_normalizeTokenProfile` 全分支、`_packProfile` 高频率边界、`buildTpaRow` 非法 convictionLines throw；spec §6.3 只笼统列 fixture，需显式加入（见 §4）。

---

## 3. 非阻断勘误与精确化建议

1. **N1 `_packProfile` 键数**：§3.2.4 L513「输出 34 键」实测 **30 键**（列出字段本身完整，仅数字笔误；`buildTpaFactorsSnapshot` 才是 34 键）。§3.2.7 L583 说「`_packProfile` 实际消费的字段全集 = 该函数返回的 29 键」实际 builder 返回 29 键、`_packProfile` 读取其中 28 个（未读 `effectiveTokenCount`），建议改为「builder 输出 29 键；`_packProfile` 消费除 `effectiveTokenCount` 外的 28 键并产出 30 键」。
2. **N2 共享常量路径/模块名**：§3.4.1 L738 注释「已下沉 core `sell_gate_ids.rs`」实际不存在该文件；`SELL_PASS_GATE_IDS` 在 `rust/crates/richer-core/src/fa_shared_constants.rs` L273（并有 `validate_sell_pass_gate` L277）。§7.1 的 `richer-core::mm_shape_monitor` 实际在 `richer-core/src/fa_pure_monitors.rs`（常量 `MM_SHAPE_BROKEN_MIN_SEC` L1402、`is_mm_shape_exempt_buy_type` L1541、`is_mm_downside_exit_leg` L1632）。请按实际模块路径引用。
3. **N3 未迁依赖常量**：`STALL_SIGNATURE_FACTOR='idleSecSinceLastSubstantialTick'`（`stall-sell-leg.js` L27）与 `PREMISE_FAIL_FACTOR='entryPremiseFailed'`（`entry-premise.js` L29）目前都不在 `richer-core` 导出面；spec §1.1 行 14/15 只说「仅引用」，未给 Rust 归属。Lead 已定 `entry-premise` 归 `richer-strategy`（M3），`stall-sell-leg` 仍缺归属；建议明确由 `richer-core`/`richer-strategy` 单点提供并由 `richer-analysis` 引用，避免在 `richer-analysis` 复制字面量（与 Lead「只引用不重复」一致）。
4. **N4 `_initFactorSellFilter` 启动日志/断言条件**：§3.4.5 L946 写「启用时跑 `assertSellPointTypesValid` 与启动日志类型 policy 行」；JS L2848-2889 实际仅 `rawCfg == null` 早退，`{enabled:false}`（normalized null）仍会执行 assert 与打印「因子卖出过滤门启用」日志。若 M5 需要逐位行为，补齐该 quirk 并写明 `r.error` 包装文案 `factorSellFilter 配置非法：${r.error}，拒绝启动`。
5. **N5 `_isTpaGateActiveForLoad` 条件不完整**：§3.2.5 L570 只说扫描有效激活 pointType 的 `tpaCheck==='active'`；JS L1172-1182 另外要求 `this._strategyResolved.modules.pointType` 为真，并使用实验级 `_pointTypeActiveById`。补上模块前置条件（虽当前 tpaCheck 全 dormant，未来启用相关）。
6. **N6 `evaluateStallRestart` 的 `legs` 对象内存 vs JSON**：JS 对 `d=undefined`/`{}`/`5` 实际创建 11 个值为 `undefined` 的键（`Object.keys(legs)` 有 11 个，`JSON.stringify` 才变 `{}`）；若 fixture 链路直接读对象键存在性（而非 JSON 序列化），需区分「键存在值为 undefined」与「键缺失」。至少与 B8 一并写清。
7. **N7 `_packProfile`/`_normalizeTokenProfile`/`buildProfileFromTicks` 字段全集**：§3.2.4 未逐字说明 `buildProfileFromTicks` 29 键的完整公式（归 O-2）；`_packProfile` 字段列表正确但未注明 `className` 不在其中（`topHoldersSummary` 的 `className` 恒 null 已在 L470 说明，可再交叉引用）。
8. **N8 `profit-lock`/`dip-bounce`/`premise-fail`/`high-profit` 腿 `description` 全文**：spec 多处写 `description:...`；`PROFIT_LOCK_SELL_LEGS` 实际 description 由 L93-99 模板生成，测试只检查部分子串，但若 fixture 逐键比较整腿对象必须提供全文（或声明「description 以 JS 录制为准、Rust 逐字嵌入」）。
9. **N9 `normalizeFactorSellFilterConfig` 错误文案中的 `${keys}` 简写**：§3.3.2 L642-644 用 `${keys}` 代替完整键序；实际错误消息为：
   - `smartHold`：`enabled/maxSinceBuySec/sellReleaseBnb/releaseNoBuySec/unwoundReleasePct`
   - `recoveryHold`：`enabled/minPeakProfitPct/maxLaunchPct/minChg5Pct`
   - `machineHold`：`enabled/minNetBuyBnb/maxChg30Pct`
   建议展开，避免实现者猜键序。
10. **N10 行号/文案细节**：§3.4.5 L935 `_factorSellFilterEvaluate` 实际结束于 L2984（非 2989），`_persistFactorSellFilterSignal` 结束于 L3026（非 3034）；§3.2.5 L557 引擎评估块 L2184-2197；§1.1 L40 `AbstractTradingEngine.js` 路径实为 `src/trading-engine/core/AbstractTradingEngine.js`；§3.2.3 L485 单 holder 默认服务实测 `retailWillingness:20 / convictionScore:41.3`（spec 未列不冲突）。
11. **N11 `evaluateSellGateArms` 的 `stallQuiet`/`activityHold` `params` 与直接脏值**：§3.4.1 L755 记录了 `resolveSellGateActivation({stallQuietHold:'active'})` quirk；`evaluateSellGateArms` 对非法字符串维度会走对象展开 `{...defaults, ...'active'}`（得到字符索引键），evaluate 直接调用时也需逐字复刻或 fixture 标明仅 policy 校验后的 `'skip'|object` 输入（非阻断，属于 Value layer 边界）。
12. **N12 `evaluateTpaGate` `input.lines={}` 行为**：§2.2 L83/§3.2.1 L290 已写不合并默认（`lines` 原样输出，legacy 比较 `undefined` 恒 false）；建议补一句 `convictionLines` 传 `{}` 时 `evaluateConvictionGate` 内部 `_resolveLines` 会补默认但输出 `convictionLines` 仍为 `{}`（行文案显示 undefined 阈值）。非阻断。
13. **N13 `walletHistory` `ratioInfinite` null quirk**：§3.2.3 L484 写 `ratioInfinite = !Number.isFinite(zhuangRetailRatio)`；当 `zhuangRetailRatio===null`（如 `_computeZhuangRetailRatio` 返回 null）时该式为 `true`（不是 false）；建议在 fuzz/边界注明。

---

## 4. Fixture / harness 独立对拍能力评估

### 4.1 已有测试/接口覆盖
- 目标 13 个 JS 单测文件基线全绿（见 §0.2）；O-2 两个依赖测试（`_test_wallet_profile_builder` 103/0、`_test_wallet_scorer` 214/0）基线也可直接跑通。
- 纯函数面（§3.1/§3.3/§3.4/§3.6）可直接 Node require 录制 fixture；`tpa-gate` service 内存路径可通过 `setWalletTicksIndex`/`initWalletTicksBuffer`/`ingestWalletTick` + 预填 `_tokenProfileCache` + `_getClient` 覆写（throwingClient）录制，零 DB。
- `compare.cjs` 与 recorder 已支持 `$jsNumber`/`$jsUndefined`/`$jsMap`/`$jsSet`/`$jsThrow`（`scripts/rust-parity/record-core-shared-fixtures.cjs` L11-16），可编码 NaN/±Infinity/undefined/Map/异常；fixture harness 需复用该 codec。

### 4.2 必须补的 fixture / harness 项（除 B1-B10 已点名的用例）
1. **B1 两形状**：`fsf_info_nongov_37`（含 `recovery_hold` 非管辖）、`fsf_info_gov_43`；断言键集合存在性（不仅值）。
2. **B2 两入口形状**：`sgl_judge_early`（5 键 null）、引擎包装层 `sf_evaluate_early`（3 键）；另需 `judgeSellGateLayer` 非管辖 info 37 键的传播 fixture。
3. **B3 常量/腿**：`PROFIT_LOCK_MCAP_TIERS` 完整 5 对象（含 `key`/`label`/`nameLabel`）+ `PROFIT_LOCK_SELL_LEGS` 5 条全字段（含 description 全文）。
4. **B4/B5/B7/B8**：`evaluateTpaGate` 非法 `convictionLines` 的 `$jsThrow`；`selectTopBuyers`/`aggregateParticipantProfile` 对 `{}`/`5`/`'abc'`/`opts:null` 的 `$jsThrow`/输出；`spike_leg_signature` 的 Unicode `\b`/`\s` 表；`stall_restart` 的 `d=0/false/''/NaN/5/'abc'` legs 快照。
5. **DB adapter 契约**：`preloadRecentWalletTicks`（首查最新 id、id 倒序分页、`MAX_PAGES` 收缩、`new Date(block_time)` 过滤、`sort` 升序、`_liveTicksBufferStartMs = min`、失败 throw）、`preloadTokenProfiles`（100/批、并发 ≤8、`_queryTokenProfileChunk` null 不写缓存）、`_fetchTokenProfiles`（null 写 null）、`_fetchWalletTicks`/`_fetchWalletTicksBatch`（DB 分支 query 形状与错误 throw）需用 stub supabase 录制/断言（现有测试未覆盖）。
6. **`_alignClassifiedAsOf` / `_packProfile` / `_normalizeTokenProfile`**：`categoryVisibleAtMs ?? classifiedAtMs` 严格 `>`、`tokenCount=200` 恰线、`first_tick_time` 字符串/数字、顶层 vs profile 优先级、`Date.parse` 失败 NaN；`tpa_gate_helpers`/`tpa_gate_align` 需真正落到 fixture。
7. **Clock（O-5）**：`TpaGateService` 构造及 `evaluate`（`asOfMs` 缺失/非法回落、`durationMs`）、`initWalletTicksBuffer`/`trimWalletTicksBuffer`（缺省 now）、`preloadRecentWalletTicks` 两处 `Date.now` 均需固定 `Clock`；fixture 用单值 fake clock，禁止依赖真墙钟（否则 `durationMs` 逐位对拍不可能）。
8. **引擎行为**：§3.4.5 的 `_factorSellFilterEvaluate`/`_persistFactorSellFilterSignal`/`_evaluateSellPath`/`_reconfirmAndSell` 行为属 M5；Rust 纯函数 fixture 只能对 `judgeSellGateLayer`/`decide` 等；spec 可保留，但不要把这些字段列入 M3 纯函数验收（spec §6.1 已部分说明，补上 `_test_sell_gate_layer` H/I/J/K/L 的引擎段归类）。
9. **O-2 接口 fixture**：在 `tpa_gate_evaluate` 中若要端到端对拍 `evaluateTpaGate`，必须等 O-2 的 builder/scorer spec 落地后录制真实 profile；当前可用 `_packProfile`/`_buildProfileFromTicks` stub 夹具锁 wrapper 字段，但不得以手写 profile 冒充 builder 真值。

---

## 5. 未决风险与 Lead 裁定核对

- **O-1（ledger/test-matrix 缺口）**：已确认 ledger 缺 7 文件条目、`test-matrix.json` 15 条 `pending-triage`；按 Lead 裁定不阻塞本 spec；请同步 `ledger.json`/`test-matrix.json`/crate 归属（尤其 `factor-sell-filter`/`sell-gate-layer` 归 `richer-analysis`，`sell_point_type_router` 仍按 `point-type-routing` 建议落 `richer-strategy` 或注入）。
- **O-2（wallet-profile-builder/scorer 另立 spec）**：按 Lead 裁定不阻塞 TPA 消费接口验收，但 A3 完整 `evaluate` 无法闭环。缺口/范围建议（独立 `richer-analysis/wallet-profile-scoring.md` 或按 Lead 指定）：
  - `wallet-profile-builder.js`（395 行）：`buildProfileFromTicks(ticks, tokenProfiles, {largeTradeBnb, asOfMs, recentMs})` 全部分支/常量（金额桶阈值、`BAD_ACTION_RECENT_MS`、`EFFECTIVE_TRADE_BNB`、`AVG_AGG_GAP_MS`、bad 类别集合、earlyLargeBuy/crashLargeSell/badBuy/badSell/badCount14d/badRatio、Tier2 窗口、FIFO 持仓时间、输出 29 键），测试映射 `_test_wallet_profile_builder.cjs`（基线 103/0）；
  - `wallet-scorer.js`（982 行）：`DEFAULT_PARAMS` 全阈值、`scoreV1` 四维/恶意 cap/badActionByHuman cap/lowVol/Tier2/lowFloat/fallback、`scoreProfile`、`scoreTokenFromHolders`（creator 1.5 提升）、`aggregateTokenScore`、`applyLowFloatPenalty`、`classifyHolder`/`_zhuangDims`/`zhuangSubtype`/`computeZhuangRetail`/`computeZhuangRetailRatio`、`_badActionByHumanSet` 加载/热刷新，测试映射 `_test_wallet_scorer.cjs`（基线 214/0）；
  - 另 `scripts/shared/wallet-category.js` 的 `HIGH_FREQ_THRESHOLD=200` 目前未落 `richer-core`；建议在 core/analysis 常量单点落定并在 O-2 spec 引用；
  - TPA 侧消费接口（§3.2.7）已覆盖所需字段/调用形状，可在 O-2 落地前先实现 `tpa_io` trait + stub 夹具验收 `evaluate_memory` 的 TPA 自身部分；这符合 Lead「不阻塞 TPA 消费接口验收」。
- **O-3/O-4/O-6/O-7 严格复刻**：spec §3.2.1/§3.8 已正确记录并实测确认——O-3 `walletScore:null` 抛 `Cannot read properties of null (reading 'strategy')`；O-4 `machineHold.minNetBuyBnb:-1` 被接受；O-6 `recovery.exempt=false`（非 null）；O-7 `evaluateConvictionGate` 仅 `top1HoldFrac` 有 finite 检查，`-Infinity` 命中、NaN 不中。无需修正；fixture 须分别编码。
- **O-5 注入时钟**：spec §0.1/§7.2/§8 O-5 已给「注入固定 Clock（优先）」；按 Lead 裁定采用确定性 fixture。需补 §6.3 fixture 具体字段（见 §4.2 #7），并确保 `durationMs/asOfMs` 回落都用同一 fake clock，不用真墙钟。
- **已迁 core 纯模块只引用不重复**：总体符合；但 §3.4.1 的 `SELL_PASS_GATE_IDS` 路径、§7.1 模块名不准确（N2），§3.6.7 的消费契约摘要可接受（不重复实现）；`mm-shape-monitor`/`entry-small-sell-bundle-exit` 的符号全部已在 `richer-core` 落盘，未发现重复实现要求。
- **sellPointType 分类本体归属**：spec §3.5 只做 policy 消费矩阵/实测锚，明确归 `point-type-routing`；与 Lead 裁定一致。但 `richer-analysis` 依赖 `richer-strategy` 分类实现（或注入 `ClassifiedSellPointType`）的依赖边需在切片开工前落定（当前 `richer-analysis/Cargo.toml` 仅依赖 `richer-core`，`richer-strategy` 已存在 `sell_point_type` 基础但分类本体按 `point-type-routing` 尚未实现）。
- **其它 OPEN-QUESTIONS（O-8~O-12）**：O-8（legacy 比较 JS 强制转换）建议按 Lead 默认严格复刻 + Value fixture；O-9（flex fall 新旧门差异）为设计内；O-10（`SR_HOLDER_DUST_BNB` 单一来源）待落位；O-11（young 分母）spec 已正确描述；O-12（logger 模块级→实例级）不影响判定输出，但需记录。
- **Rust workspace 现状**：`richer-analysis` 仍为 M0 skeleton（仅 `lib.rs`）；`richer-core` 已有 `fa_shared_constants`/`fa_pure_monitors`/`jsnum` 等；本 spec 依赖 `fa_shared_constants`/`fa_pure_monitors` 的实际模块名见 N2。无实现可跑 Rust parity；本轮仅 JS oracle 基线+探针。

---

## 6. 结论与放行条件

**`tpa-sell-gate.md`：NEEDS-FIX。**

主体公式、TPA conviction-v1 语义、TPA service 内存/DB 契约、7 门判据与 sellPointType policy 矩阵、卖侧辅助判定与 §数值例均已核对，可作为实现基础。但以下 **B1–B10** 必须在 rust-dev 开工与 fixture 录制前修正（至少 B1-B8 属输出/错误方向/边界契约）：

| 编号 | 内容 | 关键 spec 位置 |
|---|---|---|
| B1 | `judgeFactorSellFilter` info 为 **37/43 键两形状**（非固定 44 键；非管辖缺 6 键）；重写 §3.3.3 并补两形状 fixture | L651、L690-695、L703 |
| B2 | `judgeSellGateLayer` 早退返回 **5 键（pointType/gateLayer=null）**，仅引擎包装层早退为 3 键；消除自相矛盾 | L912、L96、L940 |
| B3 | `PROFIT_LOCK_MCAP_TIERS` 补齐 5 档 `key`/`label`/`nameLabel`；**Low `nameLabel='低市值10以下'`**（≠ label）；补 `PROFIT_LOCK_SELL_LEGS` 全字段/description | L1014、L1019 |
| B4 | `evaluateTpaGate` 在 conviction 启用且 `convictionLines` 非法时会 throw；修正 §2.2 错误方向并加 `$jsThrow` fixture | L83、L109-125 |
| B5 | `selectTopBuyers` 非数组行为：falsy→[]；truthy 非可迭代→TypeError；字符串按字符迭代；`opts=null` 抛错；补 Value 边界 | L98、L1079-1082、L1175 |
| B6 | `_persistFactorSellFilterSignal`：`signal.reason` 带 `🛡 `、`metadata.execution_reason` 不带；补 TradeSignal 四身份字段 | L941 |
| B7 | `SPIKE_LEG_SIGNATURE_RE` 必须按 JS ASCII `\b`/`\s` 语义实现（引用 core §5.4 约束）+ 边界 fixture | L739、L770 |
| B8 | `stall-restart` falsy 非 null `d` 的 legs 宽度；`9 个 stallRestart* + burstLastGapSec + athVsLaunchPct` 口径修正 | L97、L1058、L1072、L1174 |
| B9 | `trimWalletTicksBuffer` 返回 `rows` 仅钱包索引删行，token 删行不计入 `rows`/`wallets` | L441-442 |
| B10 | 测试锚纠错：`_test_sell_gate_layer` 无 dipBounce E/L 段；`_test_entry_premise` I1 基线红未标注；wallet 两测试实测全绿（214/0、103/0）；补缺失 fixture/harness 清单 | L1035、L1042、L1200 |

> 非阻断项 N1-N13（键数笔误、常量路径、未迁依赖常量、`_initFactorSellFilter` quirk、`_isTpaGateActiveForLoad` 模块门、`description` 全文、错误消息 `${keys}` 展开、行号等）建议同轮修订，避免 fixture/实现阶段返工。

**放行建议**：修正 B1-B10 并核对上述非阻断项后，由 Lead 确认 O-1/O-2 归属与 O-5 Clock 协议、O-8~O-12 默认严格复刻，即可进入 `richer-analysis` M3 实现与 fixture 录制；本报告未修改任何其它文件，未 commit。

---

## 7. r2 复验（2026-12-24，commit `2a4ddf62`）

- 复验对象：`docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md`（1420 行；sha256 `d3a211e031f1f00addd6ea3545414adfcc24bd3a80556f78293b6688f0c5dbd5`，与协调消息一致；提交 `2a4ddf62` 仅改动该 spec 一文件）
- 语义基线/JS 未变：`git diff 093732b3..HEAD -- <15 个目标 JS 文件>` 仍为空；上一轮 13 个目标 JS 单测及 O-2 两个依赖测试基线结果沿用（本轮未改 JS/Rust，只新增独立 Node 探针复核 r2 新增断言）
- 方法：读取 `5744dfdc..2a4ddf62` 全量 diff 与 r2 全文；独立 Node 探针复测 B1/B2/B3/B4/B5/B8/N11/N12/N13/O-13 及 r2 新数值例；逐字比对 `PROFIT_LOCK_SELL_LEGS` 五条 description 模板；只修改本报告，未改 spec/其它文件，未 commit。

### 7.1 B1–B10 / N1–N13 逐项闭合判定

| 项 | 复核结果 | r2 证据与独立实测 |
|---|---|---|
| B1 info 37/43 两形状 | **闭合** | §3.3.3 L656-706 已改写为「基础 37 键 + 管辖内追加 6 键（共 43）」；探针：`{profitPercent:20,currentVsLaunchPct:9}`→37 键、`{...,currentVsLaunchPct:10}`→43 键、非管辖 recovery 命中→37 键、`judgeSellGateLayer` 非管辖 famous 拦截→37 键，全部与 r2 一致 |
| B2 judge 早退 5 键 | **闭合** | §3.4.4 L924 明确 `judgeSellGateLayer` 恒 5 键（早退 `pointType:null,gateLayer:null` 在场）；仅 `_factorSellFilterEvaluate` 无配置非检测腿早退 3 键；探针 `Object.keys(judgeSellGateLayer(null,{},null))` 为 `['blocked','rule','info','pointType','gateLayer']` |
| B3 profitLock tiers/腿名 | **闭合** | §3.6.1 L1056-1075 给出 5 档完整 `id,key,minMcap,maxMcap,drawdownPct,label,nameLabel`（含 Low `nameLabel='低市值10以下'` 的 label≠nameLabel 注记）、5 条腿名与 description 模板；探针实测 `PROFIT_LOCK_SELL_LEGS[4].name='高点回撤锁利-低市值10以下-即刻全清'`；用 r2 L1075 模板代入五档后与 JS 五条 description 逐字符全等 |
| B4 evaluateTpaGate throw | **闭合** | §2.2 L83、§3.2.1 L330 已改为「convictionEnabled 时透传 convictionLines 校验异常」；探针复现 `[TpaConviction] … 非法（=NaN，须有限数值 ≥0 ≤100）` |
| B5 selectTopBuyers/opts 边界 | **闭合** | §3.6.6 L1140-1153 已列 falsy→[]、`{}`/`5`→TypeError、`'abc'` 字符迭代、`opts=null` 抛错（含 aggregate）；探针八种 `tickRows` 与 opts 行为逐项一致 |
| B6 execution_reason/信号字段 | **闭合** | §3.4.5 L953-981 区分局部 `reason` 无盾牌、`signal.reason='🛡 …'`、`metadata.execution_reason=reason`；补齐 `experimentId/tokenAddress/tokenSymbol/chain` 与 metadata 全键；与 JS L2993-3026 逐键一致，§3.7 L1181 同步 |
| B7 SPIKE 正则 JS 语义 | **闭合** | §3.4.1 L757 已给 ASCII `\b`、JS `\s` 精确字符集（含不含 U+0085）、两条实现路径、反例表与 `spike_leg_signature` fixture；§3.4.3 L782 引用；探针反例逐项一致 |
| B8 stall-restart falsy d + 九键口径 | **闭合** | §3.6.5 L1115-1121 逐值列 `d=null/0/false/''/NaN/undefined/{}/5/'abc'/true`，并给出 `d=0` fail 恰 6 项；探针逐值一致（含 `d=0` 6 项、其余 9 项）；L1134 改为 9 个 `stallRestart*` + `burstLastGapSec` + `athVsLaunchPct`（共 11 输入键） |
| B9 trim token 删行不计 rows | **闭合** | §3.2.2 L444 明确 token 删行/清空不计 `removedRows`/`removedWallets`，返回仅钱包统计（附 `{rows:1,wallets:0}` 与 token-only `{rows:0,wallets:0}`） |
| B10 测试锚/基线红 | **闭合** | §3.6.2 L1092 纠错 dipBounce 无 E/L 段；§3.6.3 L1099/§4.1 L1207 标注 `_test_entry_premise` 48/1 基线红及原因；§4.1 L1205-1206 补 wallet_scorer 214/0、wallet_profile_builder 103/0；L1209 列明未覆盖面与新增 fixture 清单 |
| N1 `_packProfile` 键数 | **闭合** | L516 改 30 键；L587 明确 builder 29 键、`_packProfile` 读 28（未读 `effectiveTokenCount`）产 30 键 |
| N2 核心路径/模块名 | **闭合** | L748/L1360-1365 改 `richer-core/src/fa_shared_constants.rs`（L273/L277）与 `fa_pure_monitors.rs`（L1402/1541/1632）；O-14 登记 |
| N3 未迁常量归属 | **闭合（登记为待办）** | L52-53、L1367-1368 明确 `STALL_SIGNATURE_FACTOR`/`PREMISE_FAIL_FACTOR` 尚未入 core，要求单点提供后引用、不得复制；归属仍待 Lead（不阻塞） |
| N4 `_initFactorSellFilter` quirk | **闭合（新增 O-13）** | L986 已写 JS 实测 `{enabled:false}` 抛 `TypeError: Cannot read properties of null (reading 'smartHold')`、仅 `rawCfg==null` 早退、错误包装文案；独立裸对象调用原型复现同一 TypeError；O-13 交 Lead 裁定 |
| N5 `_isTpaGateActiveForLoad` 前置 | **闭合** | §3.2.5 L574 补 `modules.pointType` 前置与 `_pointTypeActiveById` 有效激活判定；另 L564 补 TPA 不消费 `prepareGateLayer`/行环负极约束 |
| N6 stall legs 对象键存在性 | **闭合** | L1117-1120 区分 11 键存在值为 null/falsy/undefined 与 JSON 序列化省略 |
| N7 pack/normalize 字段与公式 | **闭合（O-2 归口）** | L516/L537-541/L587 细化 30/29/28 键与 `_normalizeTokenProfile` 分支；完整 builder/scorer 仍按 Lead 裁定 O-2 另立 spec |
| N8 description 全文 | **闭合** | §3.6 L1051 通用约定 + L1074-1075 profitLock 全文模板；fixture 要求从 JS 逐字录制，禁省略号 |
| N9 归一化错误消息 `${keys}` | **闭合** | L642-649 已展开 famousHold/smartHold/recoveryHold/machineHold 的完整允许键序；探针三组非对象文案逐字一致 |
| N10 行号/路径 | **闭合** | §1.1 L40/L42、§3.1.5 行号、§3.4.5 L947/L953、§3.2.5 L560/L573 已改实际路径/行号（`src/trading-engine/core/...`、L2932-2984、L2993-3026 等） |
| N11 对象维度脏字符串展开 | **闭合** | L767 记录字符串 spread 产生字符索引键与默认参数；探针 `{stallQuietHold:'active'}`/`{activityHold:'active'}` 输出一致 |
| N12 `convictionLines:{}` | **闭合** | L331 记录输出 `{}`、内部 `_resolveLines({})` 按默认、row.line 阈值 `undefined` 全文；探针 line 逐字一致 |
| N13 `ratioInfinite` null quirk | **闭合** | L487 记录 `Number.isFinite(null)===false` → `ratioInfinite=true`、`ratio` null；Infinity 同理 |

### 7.2 复核中未发现新阻断问题

- r2 新增的 O-13/O-14、§6.2 测试建议与 §6.3 fixture 需求（B1/B2/B3/B5/B7/B8/N8、`tpa_gate_db`/`tpa_gate_clock`）与源码/实测一致，未引入新的语义错误。
- 测试基线说明（13 个目标测试 + `_test_wallet_scorer` 214/0 + `_test_wallet_profile_builder` 103/0 + `_test_entry_premise` 48/1 基线红）均已按 §0.2/§4.1 标注，无重放口径歧义。
- 残余非阻断观察（不影响 PASS）：
  1. §9 修订记录仍只有初稿一行，未追加 r2 修订条目（纯文档记录）。
  2. O-13 为 r2 新增 OPEN-QUESTION：`factorSellFilter:{enabled:false}` 在 JS 启动路径抛 TypeError。按 Lead 总原则（严格逐位复刻）不阻塞 spec，但需 Lead 确认初版复刻该抛错还是另案修正并登记 `divergence.json`。
  3. O-1（ledger 7 文件缺条目 + `test-matrix` pending-triage）、O-2（wallet-profile-builder/scorer 另立 spec）、O-3/O-4/O-5/O-6/O-7 与 O-8~O-12 仍按 Lead 既有裁定/O-14 记录执行；不阻塞本 spec 验收。

### 7.3 r2 最终结论

**PASS**。B1–B10 与 N1–N13 全部闭合，独立探针复核通过，未发现新的契约级/阻断级问题；无剩余阻断项。建议 Lead 按既有裁定/O-13 确认后，进入 `richer-analysis` M3 实现与 fixture 录制。
