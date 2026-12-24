# QA 预审报告：M1-T4h（richer-fa 注入投影与停用模块耦合，67 键）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；实测 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/cheat-grade.js src/market-analysis/holder-concentration-factor.js` 为空
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4h-spec.md`（1112 行）
  - 文件 sha256 实测：`0eebbabd59fee31dc9c91cfb5e1e4b16ab19bd9e53597dc4763ed64b59f8ecea`（与协调消息一致）
  - 本片 67 键排序清单 sha256 实测：`8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00`（与协调消息 `8246f95e…8a00` 一致）
- 目标 JS 及依赖 sha256 实测：
  - `src/services/FourMemeFactorAggregator.js` = `46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f`（一致）
  - `src/market-analysis/cheat-grade.js` = `1b305b4c37ce4729e0523b176f983fb88cd3faada5b9c79daec358946c6387bd`（一致）
  - `src/market-analysis/holder-concentration-factor.js` = `1a88f1d2882588f6576347f0b26948aaa2f1dfc6fe4f87afea2f359f0471a227`（一致）
  - `src/market-analysis/cheat-shadow-judge.js` = `5f2fe79fa2e6b90b273dc3f4b8f0e381c78d23aa066224c6f801925011abf0ae`（一致）
  - `src/market-analysis/CheatCheckService.js` = `f4e3d83e42daa30fd6e3a57763d8358a8c43147b14025f87162e3b9144236fa9`（一致）
- 当前工作区 HEAD：`7bc8860c`（spec L4 记录的是编制时 HEAD `77bacfed`；基线源码文件未变，属非语义元数据漂移）
- 上游参照：`factor-aggregator-plan.md`、`M1-T4b-spec.md`（r3）、`M1-T4d-spec.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`、`rust/crates/richer-fa/src/*`（工作树含并行 T4b 未提交实现）
- 方法：逐节对照 JS 源码；独立运行零 DB/零网络 Node 探针（`node` 本地直接 require，未连 DB/网络）；重放 spec §7.5 列出的全部 JS 单测并核对基线红；只创建本报告，不改 spec/代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4h-spec.md` | **PASS** | 67 键清单/sha/矩阵/空态 golden、全部投影公式与默认值、四通道 API 与锚 API 语义、§5 全部数值例、§7.5 测试锚与基线红均经独立探针/源码/单测重放逐项核实一致；Lead 关于 gmgnEntry 归 T4d、priceBack 归 T4b r3、停用服务默认值投影的三项裁定在 spec 内全文一致。仅发现若干文档性/协调性小勘误（见 §2），不影响公式、键集或验收口径，无需阻塞 rust-dev 开工。 |

> **实测要点**：67 键与 plan §5.2、`pointtype-arm-matrix.json.factorKeys`（490）、`getFactorKeys()`（Set 490 / sha `07d95b24…539`）完全一致、与 T4d 75 键（含 5 个 `gmgnEntry*`）及 T4b 82 键无重无缺；空态 5 个 0 + 62 null 与 §5.1 golden 逐键 diff=0；§5.2/5.3/5.4/5.5/5.6/5.7/5.8 全部数值例与探针逐项一致；§7.5 测试通过数与基线红逐项吻合。

---

## 0. 独立实测记录

### 0.1 键集、哈希、矩阵与空态（零 DB / 零网络）

| 探针 | 实测结果 |
|---|---|
| 附录 A 67 键解析 / 去重 | 67 键，unique 67，sha256(`sorted.join("\n")`) = `8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00` |
| §1.2 表格编号行 | 67 行，编号 1–67 连续；键集与附录 A 完全相同（0 缺 0 多） |
| 与 plan §5.2 T4h 清单逐项对比 | 长度 67，顺序逐项相同 |
| 与 T4d 75 键 / T4b 82 键交叉 | T4h∩T4d = ∅；T4h∩T4b = ∅；T4h 不含任何 `gmgnEntry*`；`gmgnEntry*` 5 键在 T4d #69–#73；`priceBackToAlmostLaunch` 在 T4b #82、不在 T4h |
| 67 键 ⊆ `pointtype-arm-matrix.json.factorKeys.keys` | 是（0 缺）；matrix 共 490 键 |
| `new FourMemeFactorAggregator({}).getFactorKeys()` | 返回 `Set`，size 490，sha256 = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`（与 plan / spec 一致）；T4h 67/67 在内 |
| `registerToken('0xdef',{createdAtMs:T0,totalSupply:1e9})` 后 `buildFactorMap(T0+60000)` | 67 键 `hasOwnProperty` 全真；5 个 0 = `cheatBlocked, cheatStrongbackerLike, cheatUnhealthyGrades, narrativeRetryDue, narrativeRounds`；其余 62 个全 `null`；`others=[]` |
| 有 tick 无注入态对照 | 与空态 67 键逐键 `Object.is` 相等 |
| §5.1 golden JSON 逐键对比 | 67 键集合相等，diff=[]（0 差异） |
| `buildTriggerFactorMap(token, now, ['cheatGrade'])`（完整带 neededKeys，含注入） | T4h 67/67 own-property 在场，且与完整 `buildFactorMap` 67 键逐键 `Object.is` 相等（values diff=[]） |
| `buildTriggerFactorMap(token, now, ['age'])`（未持仓子集） | 返回恰 1 键 `['age']`；无 T4h 键；但锚 min 推进副作用仍发生（见 §0.2 锚/子集探针） |
| `_SUBSET_FAST_KEY_LIST` / `_TRIGGER_CHEAP_KEY_LIST` 长度及 ∩T4h | 176 / 108，均与 T4h 67 键交集为空（源码解析实测） |

### 0.2 独立 Node 探针（全部零 DB / 零网络；业务时钟固定 `T0=1700000000000`，`FM=4496173469e-18`）

| 探针 | 实测结果 / 反证要点 |
|---|---|
| P1 空态 golden | 见 §0.1，与 §5.1 逐键一致 |
| P2 叙事注入 `{rating:2,rounds:1,completedAt:T0+1500,accountOnly:false,corpusEmpty:false,inFlight:false,category:'project',superIp:1,recognizedEntitySlogan:0}` @T0+2000 | `narrativeRating=2, narrativeRounds=1, narrativeCategory='project', narrativeSuperIp=1, narrativeSuperIpSlogan=0, narrativeRetryDue=0` |
| P3 叙事 retryDue 边界与臂优先 | 9999/10000 → `0/1`；corpusEmpty rounds=9 @9999/10000 → `0/1`；corpusEmpty rounds=10 @10000 → `0`；两臂同真 rounds=2 @10000 → `1`、rounds=3 → `0`（accountOnly 臂 maxAnalyses=3 封顶）；`inFlight:true→0`，`'false'/null/0→1`；`rating:'1'/3/9/null→0`；`accountOnly:false,corpusEmpty:false→0`；`completedAt:null/NaN/Infinity/'1700000000000'/未来时刻→0` |
| P15 叙事畸形 rounds | `rounds:null` → 输出 0 / retry 1；字段缺省(undefined) → 输出 0 / retry 0；`rounds:''` → 输出 `''` / retry 1；`rounds:false` → 输出 `false` / retry 1；`rounds:-0` → 输出 `-0`（`Object.is` 真）/ retry 1；`rating:NaN` 输出 NaN、`superIp:true`、`slogan:'1'` 原样透传 |
| P4/P16 config | `setNarrativeFactorConfig({intervalMs:Infinity,maxAnalyses:0,noCorpusIntervalMs:Infinity,noCorpusMaxAnalyses:0})` + rating=1/rounds=0 @+1e9 → retry 0；`{intervalMs:0.5}` 接受（completedAt=T0 @T0 → 0、@T0+1 → 1）；`{intervalMs:0,maxAnalyses:-1}`、`{intervalMs:NaN,maxAnalyses:1.5}`、`{intervalMs:'x'}` 均拒绝（默认值不变）；`getNarrativeFactorDefaults()` 返回 `{intervalMs:10000,maxAnalyses:3,noCorpusIntervalMs:10000,noCorpusMaxAnalyses:10}` 且改写副本不影响后续；`setNarrativeFactorConfig(null/0)` no-op |
| P5 issuer | `{state:'active'/'deleted'/'tweets_gone'}` → 原串；`{state:'unknown'}→null`（getter 保留原对象）；`{state:null}→null`；`{}` 与非对象 truthy `'deleted'` → **undefined**（own-property 存在）；整体 falsy snapshot `null/false/0/''` → null；getter truthy 过滤与 clear 返回矩阵一致 |
| P12 factorPreBuy | `{blocked:1,reason:'fam_holding_thin'}`→`1/'fam_holding_thin'`；`{blocked:0,reason:null}`→`0/null`；`{}`→`undefined/undefined`（own-property 真）；`{reason:'x'}`→`undefined/'x'`；`{blocked:false,reason:''}`→`false/''`；`{blocked:1}`→`1/undefined`；`null/false`→`null/null` |
| P7 作弊典型 LV/AN/codeLevels/SB1（§5.4 输入原样 JSON） | `currentVsLaunchPct=60`；输出 58 对（56 cheat + preCheatResult + bp）与 §5.4 文本逐对 diff=0：`cheatGrade=1, cheatUnhealthyGrades=2, cheatBlocked=0, cheatWashPairCodeLevel=3, cheatInsiderSupplyCodeLevel=1, cheatStrongbackerLike=1, preCheatResult='unhealthy', bpHolderConcentration=3`，其余档位/锚透传逐一相等 |
| P8 作弊退化 | `{}`→grade null/unh 0/blocked 0/sb 0/其余 null/pre null；`{grade:'healthy'}`→0/pre healthy；`{grade:'bogus'}`→null/pre `'bogus'`；`{grade:'cheat',blocked:true,unhealthyGrades:3,strongbackerLike:1}`→`2/3/1/1`；`{blocked:1}`→blocked 0；`{strongbackerLike:true}`→0；`{grade:'unhealthy',unhealthyGrades:'2',blocked:1,strongbackerLike:2}`→grade 1、unh `'2'`（`typeof 'string'`）、blocked 0、sb 0 |
| P17 原型 quirk | `grade:'__proto__'`→对象 `Object.prototype`（`[Object: null prototype] {}`）；`'constructor'`→Function(Object)；`'toString'`→Function(toString)；`preCheatResult` 三者均为原串；与 §0.2 P17 一致（OPEN-Q1 提议 canonical-only + jsOnly 合理） |
| P9 bpHolderConcentration | 完整 AN（23/53.4/76.1/78.5）：vs 60→3、vs 5→2、vs 10→2、vs 10.5→3、vs null→3；`anchors:{}`→null；`{posHolderCount:2,top1:95,buyers:12}` vs null→3；`{posHolderCount:3,top1:95,buyers:5}` vs60→2；`{posHolderCount:7,top1:50,sameBlock:55}` vs60→3；`{posHolderCount:7,top1:50}` vs60→2；`{posHolderCount:20}`→null；`{top1:40,top2:56}`→3；`{top1:40,top3:71}`→3；`top1=15`/`top2=35` 恰线→1；`equalBandHoldCircPct=50`→3；`anchors:{top1HoldCircPct:...}` 非规范对象→null。judge 源码常量/分支/严格 `>`·`>=`·`<=` 线/价格豁免只压 3→2 与 `holder-concentration-factor.js` L30–111 逐行一致 |
| P10/P11 锚轨迹与 API | 无锚 +60→null；`mark(60)`→0/min60；回落 +8→1/min8；回到 +60 不重锚→1/min8；重锚 mark(60)→0/min60；mark(null)+现价60→0/min60；clear→null；无 tick mark(null)→null/min null；无 tick mark(60)→0/min60；mark(10)→1；mark(10.000001)→0；mark(-3)→1；mark(-0)→anchor 保留 `-0`（`Object.is` 真，build→1）；mark('5'/NaN/Infinity/null)→`{minVsLaunch:null}`；`mark('',5)/mark(null,5)/mark(0,5)` 全 false；`mark(123,5)`→**true** 且 key `'123'`；`mark('0xAbC',60)` 后 `get('0xAbC')/get('0xabc')` 均 `{minVsLaunch:60}`，但含 tick 的大写 state `0xAbC` build → `currentVsLaunchPct=60` 而 `priceBackToAlmostLaunch=null`（raw lookup miss） |
| P14 prune / 复流 | `pruneStaleTokens(1000,new Set(),T0+5000)` 返回 1；旧 state build=null；重新 `registerToken` 后仍得 `narrativeRating=3`、anchor `{minVsLaunch:60}`、`priceBackToAlmostLaunch=0`（override/锚不随 prune 清） |
| P13 跨实例/整包替换/clear | 两实例共享模块 Map；`setCheatFactors` 一次 set 可见；二次 `{grade:'healthy'}` 整包替换后 `grade=0/unh=0/blocked=0`；clear 后 null；从未 set 时四通道+锚 `clear*` 均 false；`set*('',…)` 全 false；未知 token get null / clear false；`set*` 存 falsy snapshot 返回 true、get 返回 null、clear 返回 true |
| 畸形整体/字段 | 整体 truthy 非对象 `'str'`/`1`：narrative 全默认、issuer undefined、FP 两键 undefined、cheat 默认、pre null；`levels/anchors` truthy 非对象→相关全 null；`codeLevels.washPair=1`→null，`{level:'2'}`→`'2'`，`insiderSupplySell:{}`→null；`_an` 非对象 5 → bp null |
| 子集路径锚副作用 | `markCheatGateEvaluated('0xsub',60)`，`buildTriggerFactorMap('0xsub',T0+2100,['age'])` 返回 `['age']` 且 anchor 仍 60；随后价格 +8 tick，再子集 build → anchor min 更新为 8、子集返回值仍无 `priceBackToAlmostLaunch`；之后完整 build 得 `priceBackToAlmostLaunch=1` |
| 锚 API 大小写/空键 | `getCheatGatePriceAnchor(null/'')` 查 key `''`；`clear` 对应 false；mark 写入 lowercase；build 使用 raw token |
| T4h 键的 `undefined` 输出 | 仅 `issuerAccountState`（缺 `state`/非对象 truthy）与 `factorPreBuyBlocked/Reason`（缺字段/非对象 truthy）可产生 own-property undefined；其余 64 键均不可能 undefined（与 §2.2 一致） |

### 0.3 JS 单测重放（`node test/_test_*.cjs`，零 DB / 零网络）

| 测试 | 实测结果 | 与 spec §7.5 |
|---|---|---|
| `_test_fa_narrative_factors.cjs` | 37 通过 / 0 失败（exit 0） | 一致 |
| `_test_narrative_retry_config.cjs` | 35 通过 / 2 失败（exit 1）：C1、D11 | 一致（基线红） |
| `_test_fa_issuer_account_state.cjs` | 24 通过 / 1 失败（exit 1）：E1 块提取过长（<2000 断言），A–D + E2–E4 全过 | 一致（基线红） |
| `_test_fourmeme_fa_factors.cjs` | 42 通过 / 0 失败（exit 0）；依赖 `git show 7cbbdee`（repo 有该 commit）；67 键全在 ADDED_KEYS（409 项）且非 T4h 值断言 | 一致 |
| `_test_cheat_gate_engine.cjs` | 181 通过 / 0 失败（exit 0）；D 段 need 47 项=46 T4h+priceBack，对 41 个 T4h 键值断言 | 一致 |
| `_test_cheat_grade.cjs` | 142 断言全过 | 一致 |
| `_test_cheat_detection_service.cjs` | 200 断言全过；L972/984 提及两退役键 | 一致 |
| `_test_cheat_detection_lib.cjs` | 660 断言全过 | 一致 |
| `_test_cheat_shadow_judge.cjs` | 22 通过 / 0 失败 | 一致 |
| `_test_holder_concentration_factor.cjs` | 24 通过 / 0 失败 | 一致 |
| `_test_signal_gate_engine.cjs` | 143 通过 / 0 失败 | 一致 |
| `_test_factor_responders.cjs` | 136 通过 / 0 失败 | 一致 |
| `_test_gmgn_entry_check.cjs` | 43 通过 / 0 失败（归 T4d 行为重放） | 一致 |
| `_test_narrative_trigger_condition.cjs` | 46 通过 / 1 失败（exit 1）：H5 引擎挂点源码锁 | 一致（基线红） |
| `_test_narrative_preload.cjs` | 26 通过 / 0 失败 | 一致 |
| `_test_account_health_monitor.cjs` | 17 通过 / 0 失败 | 一致 |
| `_test_account_recheck_engine.cjs` | 18 通过 / 0 失败 | 一致 |
| `_test_gate_layer.cjs` | 120 通过 / 0 失败 | 一致 |
| `_test_factor_prebuy_check.cjs` | 19 通过 / 0 失败 | 一致 |
| `_test_strategy_library_validate_legs.cjs` | 81 通过 / 0 失败 | 一致 |
| `_test_backtest_trigger_leg.cjs` | 12 通过 / 0 失败 | 一致 |
| `_test_high_hold_gate_arms.cjs` | 58 通过 / 9 失败（exit 1）：C2/C3/C5/E7/F5/G7/H5/I7/J7，0 个 T4h 键提及 | 一致（基线红） |
| `_test_qhlt_filter_arms.cjs` | 18 通过 / 0 失败，0 个 T4h 键提及 | 一致 |
| `_test_cheat_crew_roster.cjs` | 17 通过 / 0 失败，0 个 T4h 键提及 | 一致 |
| `_test_dust_padded_crowd_arm.cjs` | 40 通过 / 0 失败，0 个 T4h 键提及 | 一致 |
| `_test_gmgn_check_layer.cjs` | 78 通过 / 0 失败 | 一致 |
| `_test_superip_slogan_class.cjs` | 52 通过 / 0 失败 | 一致 |
| 补充：`_test_backtest_trigger_factor_subset.cjs` | 18 通过 / 0 失败；提及 4 个 T4h 键并覆盖 `buildTriggerFactorMap(neededKeys)` 全量/子集；spec §7.5 未列（不阻塞） | 建议补列 |

另：`_test_fourmeme_fa_factors.cjs` 的 `ADDED_KEYS` 实测 409 项、包含全部 67 T4h 键；无临时文件残留（`src/services/_fa_baseline_tmp.cjs` 已清理）。

---

## 1. 已核对一致（无需修改）

1. **键集/哈希/所有权**：67 键与 plan §5.2、matrix、JS `getFactorKeys()` 一致；与 T4b/T4d 无重；gmgnEntry 5 键归 T4d、priceBack 归 T4b r3、T4b r3 helper 返回 `Option<i64>` 的口径与 T4b spec §5.15 一致；§1.4/§4.4/§7.2/§7.4/§8 中 T4h 不实现/不投影/不录 gmgnEntry 的表述全文自洽（`fa-t4h-gmgnentry-001` 已取消）。
2. **源码行号与模块级状态**：模块级声明 1095–1128、叙事投影 11766–11804、issuer 11818–11832、gmgnEntry 11834–11856、cheat 11858–12026、CD381 12028–12052、FP 12054–12065、T4g 尾 12067–12086、动态 require L11980 全部核对准确；20 个 static 方法（T4h 14 / 锚 3 / gmgnEntry 3）与 §3.2 逐项一致。
3. **投影公式**：§4.2 叙事六键与 retryDue 公式、§4.3 issuer、§4.5.1 别名 `_cg/_lv/_an`、§4.5.2 56 cheat 键（grade 3 + codeLevels 2 + levels 16 + anchors 34 + strongbackerLike 1；脚本比对 §1.2 表与 JS 的 16 lv / 34 an 字段映射 0 偏差）、§4.5.3 bpHolder judge 常量与分支、§4.5.4 preCheatResult、§4.6 锚与 priceBack、§4.7 FP 均与 JS 逐行一致。
4. **默认值/停用服务**：§5.1 golden 实测 diff=0；§6.1/§6.2 默认投影与 fail-closed/fail-open 方向准确；回测零接线（BacktestEngine 仅 `setNarrativeFactors` 注入，无 cheat/accountHealth/gmgnEntry/FP/锚调用）核对源码一致。
5. **API 语义**：§3.2.1 set/get/clear（falsy token 拒绝、懒建 Map、truthy 过滤、整包替换、clear 返回 bool）、§3.2.2 锚 API（`Number.isFinite`、lowercase 写/get/clear、raw lookup quirk、`-0` 保留、falsy token）、§3.2.3 config（四键独立校验、0 合法、Infinity、正小数、文件默认值副本）全部通过探针。
6. **§5 数值例**：§5.2 全表（含 null vs undefined rounds、双臂优先、边界 9999/10000、未来 completedAt、字符串 completedAt）、§5.3、§5.4（58 对输出）、§5.5、§5.6（§5.6 复现命令实测 `null / 0 / 1 / {"minVsLaunch":8}`）、§5.7、§5.8 全部复测一致；§5.6 大写 raw lookup miss 与 -0 编码行为确认。
7. **跨路径/neededKeys**：完整 `buildFactorMap`、完整带 neededKeys、`getFactorKeys` 探针均 67 键在场；未持仓子集路径不发射 T4h 键但保留锚 min 推进副作用；preFilter 出窗路径在投影前返回 null（源码确认），与 §4.8 一致。
8. **测试锚与基线红**：§7.5 表格的通过数、失败数与基线红名称逐项与实测吻合；`_test_cheat_grade` 142、`_test_cheat_detection_service` 200、`_test_cheat_detection_lib` 660、`_test_fourmeme_fa_factors` 42/0 等均核对；`_test_fourmeme_fa_factors` 的 `git show 7cbbdee` 依赖属实现状。
9. **依赖/停用隔离**：`richer-fa` 仅依赖 `richer-core`/serde/indexmap；`richer-core::fa_shared_constants` 已含 `CHEAT_LEVEL_SCORES`/`cheat_grade_score_value`/`judge_holder_concentration` 及 core fixtures `cheat_grade_projection_lookup`、`holder_concentration_constants_exact`、`holder_concentration_judge_table`；T4h 不新增外部服务/DB/网络依赖。
10. **Rust 现状衔接**：工作树内 `factor_map.rs` 已为 `shared: &mut SharedFaState`，`lifecycle.rs`/`process_tick.rs`/`wallet.rs` 调用点已是 mutable guard（并行 T4b 实现已先落此改动）；`price_back.rs` 已提供 `compute_price_back_to_almost_launch(vs_launch: Option<f64>, token: &str, anchors: &mut Option<IndexMap<String, CheatGatePriceAnchor>>) -> Option<i64>`，返回值/`-0`/NaN 行为与 spec 一致。

---

## 2. 非阻断勘误与建议（建议 rust-dev/fixture 录前顺手澄清，不阻塞放行）

1. **§0.2 P11 行（spec L57）文本笔误**：该行把 `mark(123,5)` 列在返回 `false/false/false` 的三个调用里，与同句“`mark(123,5)` 存 key `'123'`”以及 §3.2.2 L325、§5.6 L772 矛盾。JS 实测：`mark('',5)=false`、`mark(null,5)=false`、`mark(0,5)=false`、`mark(123,5)=true`（key `'123'`）、`mark('0xAbC',60)=true`。正确期望：三个 false 调用是 `('',5)/(null,5)/(0,5)`；P11 行应把 `mark(123,5)` 从 false 组移出并注明返回 true。
2. **T4h fixture 的 `priceBackToAlmostLaunch` 投影槽位需明确（L447 vs L857/L909/L914/L915）**：§7.1 写 `projection.sliceKeys` = 67 键、`expect[snap]` 是 67 键投影对象；但 §4.4 说 `projectFactors` 加 T4b 跨切片 `priceBackToAlmostLaunch` 集成项，§7.4 的 `projections-001`/`cheat-anchor-001` 又要求断言该键 0/1/null。`compare.cjs` 要求 expected 与 actual 键集严格一致，建议明确一种写法（例如：T4h 切片投影 67 键；fixture 顶层另设 `integrationKeys:["priceBackToAlmostLaunch"]` 或在 anchor 相关 fixture 的 `expect` 中显式多列该键，同时保持 `sliceKeyCount:67`/`sliceKeySha256` 指向 67 键清单），并给 `fa-t4h-projections-001` 写明 `markCheatGateEvaluated` 的 token/vsLaunchPct（避免期望值悬空）。另：`fa-t4h-cheat-anchor-001` 需在 T4c 接线后录，建议 fixture 头部记依赖 T4c 版本。
3. **§3.4 锚 API 接口契约与工作树 T4b 实现签名不一致（L357–L361）**：spec 写 `mark_cheat_gate_evaluated(&mut self, token: &str, vs: &Value) -> bool` / `get_cheat_gate_price_anchor(&self, token: &str) -> Option<Value>` / `clear_...(token: &str)`；当前工作树 T4b 已落实现为 `mark_cheat_gate_evaluated(Option<&str>, f64)`、`get_cheat_gate_price_anchor(Option<&str>) -> Option<&CheatGatePriceAnchor>`、`clear_cheat_gate_price_anchor(Option<&str>) -> bool`（`shared.rs`/`lib.rs`）。T4h 不实现这三个方法，但 T4h harness 要调用并断言 `mark` 对 `null/$jsUndefined/字符串` 的处理（`Number.isFinite` 语义），若按 spec 的 `&Value` 契约改造会与 T4b 冲突；建议 T4h spec 改为“以 T4b r3 实际接口为准，harness 层把非数值（null/undefined/字符串等）映射为 NaN 后再调 T4b API”。另：工作树 `t4b_factors.rs` L125–130 已在 T4b 段调用 helper 且传入 `current_vs_launch_pct=None` 并写入 `priceBackToAlmostLaunch`；T4h 集成时必须用 T4c 因子表中的实际值调用 helper 并覆盖该键，避免留下 T4b 占位值（min 只减不增/NaN 传播下重复调用幂等，但占位值若未覆盖会恒 null）。
4. **`fa-t4h-bpholder-001` 的 vsLaunch=-5 构造提示（L742/L913/L935）**：JS 实测在 `platform:'fourmeme'` 下先 tick `1.6×FM` 再 tick `0.95×FM`，因 `_floorLaunchPriceBnb` 取滚动最低价，`currentVsLaunchPct=0`（不是 -5）；`platform` 缺省/gang（走回落首可靠价）才得 `-40.63`（要恰 -5 需配合首/次价比例）。虽 `vsLaunch=0` 与 `-5` 的 bp 输出同为 2（断言仍会过），但不会真正覆盖负值价格豁免分支。建议 spec 注明负值用例须用未知/gang 平台（或核对 `judge` 负值分支已由 core fixture `D2_price_exempt_negative_5` 覆盖，T4h 只验 0/正值耦合）。
5. **小行号/范围勘误**：
   - `_buildSubsetFactorMap` 锚推进块实际 L9305–9328（spec L198 写 `9309–9330`、L570 写 `9305–9330`；9330 已是下一 block 起始）；
   - 静态 API 实际方法体 L12108–12295（spec L94 写 `12091–12299`，12091 为注释起、12299 为静态挂载行）；
   - §4.5.3 L515 / §7.5 L939 写 core fixture 覆盖 `A1–A7/B1–B4/C1–C4/D1–D5/E1–E4`，实际 `holder_concentration_judge_table` 还含 `A8/A9/B5/C5/C6/D6/D7`（“A1–A7…”可读作范围举例，但建议写全以免漏引）。
6. **§1.2 行 59/60 类型列**：`factorPreBuyBlocked/Reason` 类型列写 `0|1|null` / `string|null`，但规范允许 own-property `undefined`（非对象 truthy 或缺字段）；§2.2 L237 与 §4.7 已说明，建议类型列补 `undefined` 以免 fixture 写手按列裁键。
7. **§7.5 测试锚补列**：`_test_backtest_trigger_factor_subset.cjs`（18/0）提及 `cheatGrade/narrativeRating/cheatBlocked/issuerAccountState` 且覆盖 `buildTriggerFactorMap(token, now, neededKeys)` 全量/子集语义，与 T4i 接口相关，建议补入 §7.5（标注 T4i 联调/参考）。
8. **元数据漂移**：spec L4 的“当前工作区 HEAD 77bacfed”与当前 HEAD `7bc8860c` 不同；所列 3 个基线文件 sha 与 `git diff 093732b3..HEAD` 均未变，不构成语义偏差，可在最终版顺手更新。

---

## 3. 未决风险

1. **core 叶子验收状态**：T4h 的 `judgeHolderConcentration` / `CHEAT_LEVEL_SCORES` / `jsnum` 编解码全部复用 `richer-core`；T4b QA 报告 §5 已记录 core 叶子闸门曾被判 FAIL（jsnum BigInt 比较等）。T4h 验收前须由 Lead 确认 core 叶子已复验通过或仅依赖已验路径（不影响本 spec 语义正确性）。
2. **并行实现基线**：工作树内 T4b（`price_back.rs`/`t4b_factors.rs`/`factor_map.rs` 等）为未提交状态，`factor_map.rs` 已改为 `&mut SharedFaState`；T4h 开工前须按红线 15 固定提交/工作树并打印相关版本（`POINT_TYPE_VERSION`/主包版本/键集 sha），避免在 T4b 半成品上并行改写签名。
3. **OPEN-Q 待 Lead 确认项**：OPEN-Q1（非 canonical grade 原型 quirk 记 jsOnly）、OPEN-Q4（退役 6 键按 JS 透传而非强制 null）、OPEN-Q5/Q6（引用语义/非规范对象值 jsOnly）、OPEN-Q7（`FactorValue::{Bool,Undefined}` 扩展）、OPEN-Q8（统一 harness 还是新建 `fa-t4h-fixture-harness.cjs`）。其中 Q4/Q7 是 JS 真值与 fixture 编码所必需，spec 已在正文按严格复刻落定，建议 Lead 在签字时一并确认，避免 rust-dev 返工。

---

## 4. 结论

**`M1-T4h-spec.md`：PASS（无 blocking 项）。**

- 67 键清单/哈希/矩阵、空态 golden、全部投影公式与默认值、四通道 API/锚 API/config 语义、§5 全部数值例、§7.5 测试锚与基线红，均已用独立 Node 探针 + JS 源码逐行对照 + 全部相关 `_test_*.cjs` 重放核实一致（diff=0/逐项符合）。
- Lead 已裁定项（gmgnEntry 5 键归 T4d 单一实现并从 T4h 排除；priceBack 锚 API/helper 归 T4b r3、T4h 只做 full build 集成；停用服务字段按默认值/空值逐键投影）在 spec 全文一致且与 T4b/T4d spec 无冲突。
- §2 的 8 项为文档/接口同步级非阻断建议；建议在录制 T4h fixtures 前顺手修订（尤其 P11 笔误、fixture `priceBackToAlmostLaunch` 期望槽位、T4b 锚 API 实际签名对齐），无需重开公式/键集复审。
