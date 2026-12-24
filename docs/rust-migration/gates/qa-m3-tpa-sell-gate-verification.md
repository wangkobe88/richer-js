# QA 独立验证报告：M3 TPA 门 / 卖出过滤门层 / 卖侧分析辅助实现

- 验证人：rm-qa（独立验证，不信任研发自测/harness）
- 日期：2026-12-24
- 验证对象：commit `6adcc285`（`docs(rust-migration): M4 external-market spec`，含 M3 TPA/卖门实现提交 `1fd6582c`；fixtures 提交 `88000577`）
- Spec：`docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md`（r2，sha256 `d3a211e031f1f00addd6ea3545414adfcc24bd3a80556f78293b6688f0c5dbd5`；与 `index.json.specSha256` 及 `git show 6adcc285:...` 逐字节一致）
- Fixtures：`rust/fixtures/analysis/tpa-sell/`（34 fixtures / 811 ops / 6 jsOnly；`88000577` 为祖先，`88000577..6adcc285` 对 fixtures/harness/recorder diff = 0）
- 隔离快照：`git archive 6adcc285 rust src config` → `/tmp/qa-m3-tpa-snap`（避开工作区未提交的 T4f/M2 中间态）；所有 Rust 构建/测试均在快照内执行
- 方法：隔离快照跑 Rust 测试 + recorder `--self-check` 复算字节 + 自写独立 Node runner（不引用 `m3-tpa-sell-harness.cjs` / recorder 执行逻辑）重放与探针 + 源码逐模块审查 + 基线 JS diff/JS 基线单测 + workspace 回归；仅创建本报告，未改代码/spec/fixtures，未 commit。

---

## 1. 结论摘要

**结论：FAIL（NEEDS-FIX）**

TPA/sell-gate 的主体语义实现与 805 个 fixture op 的 Rust 对拍通过（含独立 Node 重放、数值锚、既有 JS 单测与 workspace 回归），但存在 **4 项必须修正的 blocking**（fixture oracle 位置参数错误、测试侧伪造并发 maxActive、共享常量单一来源/Lead 裁定违规、O-2 端到端对拍未闭合且掩码未在 fixture 元数据/结论中显式登记）。另有若干非阻塞边缘差异与测试质量问题。

| 维度 | 结论 | 关键证据 |
|---|---|---|
| 隔离快照 `cargo test -p richer-analysis --offline` | **PASS** | 33 tests 全过（engine_contract 4 + fixtures_parity 1 + sell_gate 9 + sell_side 5 + tpa_conviction 6 + tpa_gate 8）；fixtures：run=805 passed=805 failed=0 skipped_jsOnly=6；**0 warning** |
| 隔离快照 `cargo test --workspace --offline` | **PASS** | **446 passed / 0 failed / 1 ignored**（56 个 test-result 段）；T1/T2/T4a–T4e、M2、core、strategy、backtest 全绿；warning 仅 4 个既有骨架 manifest `unused dependency richer-core`（collector/config/engine/web，非本切片，`richer-analysis` 0 warning） |
| 生产源码静态红线 | **PASS** | `richer-analysis/src/` 无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`Date.now`/`.round()`/`unsafe` 代码命中（仅 4 处注释提及 `Date.now`/`Math.round`）；无网络/DB/系统时钟；无非确定迭代（仅一处 HashSet 做成员判断） |
| Fixture 元数据 / 录制自检 | **PASS** | `record-m3-tpa-sell-fixtures.cjs --out /tmp/... --self-check` exit 0：811 expectIds 重放一致 + 字节确定性 + 路径无泄漏；5 个产物 sha256 与仓库逐字节相同；spec/sourceSha256/34 fixtures/811 ops/6 jsOnly 全自洽 |
| 独立 Node 重放（非研发 harness） | **PASS** | 657 个纯函数 op + 13 个 `tpaGate.service.evaluate` op 全匹配录制期望；关键探针（69.7/42.3/56、walletHistory、34 键快照、throw/`{}`、SG8 7 门、info 37/43、5 键/3 键早退、profitLock 5 档、stall-restart 11 键、participant、trim、SPIKE Unicode 表、O-13/O-3/O-4）全通过 |
| 基线 JS diff / JS 回归 | **PASS** | `git diff 093732b3..6adcc285 -- src config` = **0 行**；13 个目标 JS 单测基线全绿（29/0、32/0、242 断言、164/0、107/0、45/0、14/0、37/0、73/0、19/0、20/0、97/0、12/0）；`_test_wallet_scorer` 214/0、`_test_wallet_profile_builder` 103/0；`_test_entry_premise` 48/1 基线红（与 spec 标注一致） |
| 语义与源码审查 | **FAIL（4 blocking）** | 见 §5：B1 O-2 掩码/端到端前置、B2 共享常量单点违规、B3 spike judge fixture 位置参数 oracle 错误、B4 `preloadTokenProfiles` 串行实现 + 测试伪造 `maxActive` |

---

## 2. 隔离快照与测试证据

### 2.1 `richer-analysis` 测试

```text
cd /tmp/qa-m3-tpa-snap/rust && cargo test -p richer-analysis --offline
  engine_contract_units.rs        4 passed
  fixtures_parity.rs              1 passed（45.6s）
  sell_gate_layer_units.rs        9 passed
  sell_side_units.rs              5 passed
  tpa_conviction_units.rs         6 passed
  tpa_gate_units.rs               8 passed
  doc-tests                       0
  合计 33 passed / 0 failed / 0 ignored；0 warning
```

`fixtures_parity` 打印（`--nocapture`）：

```text
fixture file tpa-conviction.json:  run=153 passed=153 failed=0 skipped_jsOnly=0 o2MaskedEvaluations=0
fixture file tpa-gate.json:        run=204 passed=204 failed=0 skipped_jsOnly=0 o2MaskedEvaluations=13
fixture file sell-gate-layer.json: run=321 passed=321 failed=0 skipped_jsOnly=0 o2MaskedEvaluations=0
fixture file sell-side-analysis.json: run=127 passed=127 failed=0 skipped_jsOnly=6 o2MaskedEvaluations=0
M3 TPA-SELL FIXTURES TOTAL: run=805 passed=805 failed=0 skipped_jsOnly=6
```

### 2.2 Workspace 回归（隔离快照）

- `cargo test --workspace --offline`：**446 passed / 0 failed / 1 ignored**（1 ignored 为既有 `richer-core/jsnum_fixtures_parity::dump_fuzz_samples`）。
- T1/T2/T4 与相关回归全绿：
  - `richer-fa`：T4a 2+23、T4b 2+12、T4c 2+29、T4d 2+11、T4e 2+20（fixtures 与 units 全过）。
  - `richer-strategy`：lib 14、`condition_evaluator_spec` 25、`condition_fixtures_parity` 3、`point_type_routing_fixtures_parity` 2、`point_type_routing_spec` 19、`priority_sort_oracle` 2、`strategy_engine_spec` 35、`strategy_fixtures_parity` 3。
  - `richer-core`：core_fixtures 8、fa_pure_monitors 8、fa_shared_constants 2、jsnum 5(+1 ignored)、launch_price 4。
  - `richer-backtest` M2 全部（fixtures 14、hourly 4、parallel 4、stats 9、tick_cache 13、units 5、write_buffer 11）。
- 编译 warning：仅 `richer-collector` / `richer-config` / `richer-engine` / `richer-web` 的既有 `unused dependency richer-core` manifest 警告；`richer-analysis` 零 warning（`cargo test -p richer-analysis` 输出无任何 warning）。

### 2.3 基线 JS 独立复核

- `git diff --stat 093732b3..6adcc285 -- src config | wc -l` = **0**；工作区 `src/`、`config/` 及 M3 目标 fixture/scripts 相对 `6adcc285` 无改动。
- 实跑 13 个目标 JS 单测 + 2 个 O-2 依赖单测：全部 exit 0 且通过数与 spec §6.1 一致（`_test_tpa_gate` 29/0、`_test_tpa_conviction` 32/0、`_test_factor_sell_filter` 242 断言、`_test_sell_gate_layer` 164/0、`_test_sell_point_type_router` 107/0、`_test_profit_lock_exit` 45/0、`_test_high_profit_no_backing_exit` 14/0、`_test_weak_zhuang_system` 37/0、`_test_stall_restart` 73/0、`_test_participant_profile` 19/0、`_test_entry_small_sell_bundle_exit` 20/0、`_test_mm_shape_monitor` 97/0、`_test_backtest_tpa_tick_time` 12/0、`_test_wallet_scorer` 214/0、`_test_wallet_profile_builder` 103/0）；`_test_entry_premise` 48 通过 / 1 失败（exit 1，spec 已标注的基线红 I1）。

---

## 3. Fixtures / JS Oracle 独立验证

### 3.1 元数据与录制自检

- 录制器自检（输出到 `/tmp/qa-m3-tpa-regen`，不触碰仓库）：
  - `node scripts/rust-parity/record-m3-tpa-sell-fixtures.cjs --out /tmp/qa-m3-tpa-regen --self-check` → exit 0；34 fixtures / 811 ops / 6 jsOnly；811 expectIds 全部重放一致；重录字节稳定；无路径泄漏。
  - 与仓库逐文件 sha256 一致：`index.json d82cdcc2…`、`tpa-conviction.json 835384d1…`、`tpa-gate.json b7f9287c…`、`sell-gate-layer.json 98663768…`、`sell-side-analysis.json c23da472…`。
- 独立脚本校验（不引用研发 harness）：
  - `index.specSha256 == sha256(spec) == d3a211e0…`；`baselineCommit=093732b3`；`generatedBy` 正确。
  - `sourceSha256` 23 个文件逐个重算相等；4 个 fixture 文件 sha256/bytes/ops/fixtureCount/jsOnly 计数与 index 全等。
  - 34 fixtures / 811 ops / 6 jsOnly；全部 `ops[].expectId` 与 `expect` 键一一对应，无缺漏/多余；jsOnly 6 个 op 均带 `jsOnly:true` 且列入 `jsOnlyExpectIds`。
- **跳过账目**：`jsOnly` 6 项显式登记（`pp_top_rows_string_char_iter_jsOnly` / `pp_top_rows_object_throw_jsOnly` / `pp_top_rows_number_throw_jsOnly` / `pp_agg_top_object_throw_jsOnly` / `pp_agg_top_number_throw_jsOnly` / `pp_agg_top_string_char_iter_jsOnly`）；parity 测试断言 `total_skipped == 6`，无静默跳过。对象 throw 在 `sell_side_units::participant_profile_top` 另有单测覆盖；其余字符串/数字边界未在 Rust 单测覆盖（见 N10）。
- **未登记的掩盖**：13 个 `tpaGate.service` evaluate op 的 O-2 scorer 字段掩码仅存在于 `fixtures_parity.rs` 注释与 stdout，`index.json`/fixture 元数据没有对应声明，测试也未断言 `o2MaskedEvaluations == 13`（见 B1）。

### 3.2 独立 Node 重放（自写 runner，不用研发 harness）

自写 `/tmp/qa-m3-independent-check.cjs`，直接 `require` 真实 JS 模块、自实现 `$jsNumber/$jsUndefined/$jsMap/$jsSet/$jsThrow` 解码与递归比较（浮点容差 1e-9）：

| 范围 | 结果 |
|---|---|
| 纯函数 op 重放（通过自写 JS 调用，与 fixture expect 逐值比较） | **657/657 match**：tpa-conviction 153、tpa-gate 84、sell-gate-layer 293、sell-side-analysis 127（另 6 jsOnly 显式跳过） |
| `tpaGate.service` 13 个 evaluate op（真实 JS service + fixed `Date.now`，含 cache-hit/top5/conviction/walletHistory/O-3/gmgn） | **13/13 match**；另探针确认 13 个 op 均未调用 `buildProfileFromTicks`（stub builder 抛错时 0 次失败） |
| 关键 fixture 探针 | 全部通过（见下表） |

关键探针明细：

| 探针 | 独立实测 |
|---|---|
| conviction 标准场景 | `zhuangStrength=69.7`、`retailWillingness=42.3`、`convictionScore=56`；完整 fixture `scenario_standard` 与实时 JS 输出逐值一致 |
| walletHistory | `wh_3x_5x` `{score:6.966,counted:3,hit2x:3,tokens:3,bestMultiple:5}`；`wh_f2_excluded_categories` `{score:3.322,counted:1,excluded:3,hit2x:1}`；`wh_f4_outlier_true` `{score:2.322,counted:1,bestMultiple:5}` |
| TPA 行 / 快照 / throw / `{}` | `buildTpaFactorsSnapshot` 恰 34 键（`TPAAnalyzed=1`、`TPAPre_retention=null`、`TPAPre_asofRelFirst=null`）；conviction 行 `value="庄强度 69.7 / 散户意愿 44.1 / 综合 56.9 / 最大持仓留存 1.00 / holders 6"`、11 键；非法 `convictionLines` 抛 `[TpaConviction] conviction.lines.zhuangStrengthThr 非法（=NaN，须有限数值 ≥0 ≤100）`；`convictionLines:{}` 原样输出且 row.line 阈值显示 `undefined` |
| SG8 / info 37-43 / 早退 | `SELL_GATE_LAYER_VERSION=SG8`，`SELL_GATE_CHAIN` 7 门；非管辖 info 37 键（含非管辖 recovery_hold 命中仍 37 键），管辖 info 43 键（末尾 6 键顺序正确）；`judgeSellGateLayer(null,{},null)` 恰 5 键（`pointType:null,gateLayer:null` 在场）；真实 `AbstractTradingEngine.prototype._factorSellFilterEvaluate` 早退恰 3 键 |
| profitLock / stall-restart | 5 档完整（Low `label="低市值<10"`、`nameLabel="低市值10以下"`），5 条腿名与 description 全文；`evaluateStallRestart` 11 键恒在，`d=null/0/false/""/NaN/undefined/{}/5/"abc"` 的 legs/fail 项数全部复现（`d=0` fail 恰 6 项，其余 9 项） |
| participant / trim / SPIKE | `selectTopBuyers` sender||trader 小写聚合、尘门/排序；`aggregateParticipantProfile` 下中位/小亏带/young 分母/miss；真实 `TpaGateService.trimWalletTicksBuffer` 钱包/token 各 2 行各裁 1 行返回 `{rows:1,wallets:0}`（token 删行不计）；`SPIKE_LEG_SIGNATURE_RE` 对全部显式/随机 strings 结果与 fixture 一致 |
| O-13 / O-4 / O-3 | `ATE.prototype._initFactorSellFilter({enabled:false})` 抛 `TypeError: Cannot read properties of null (reading 'smartHold')`；`normalizeFactorSellFilterConfig({enabled:true,machineHold:{minNetBuyBnb:-1}})` 接受且值 -1；`walletScore:null` 的 `evaluate` 返回 `{status:'fail', reason:"Cannot read properties of null (reading 'strategy')"}` |

---

## 4. 源码逐模块核对（一致项）

1. **`tpa_conviction.rs`**：配置解析/错误文案/`enabled` 仅字面 false 关闭/`excludeCategories` 校验、账本循环（尘 tick 严格 `<`、`ts===asOf` 计入、`_walletOf` 回落、非 buy/sell 建账）、holder 排序/份额/留存/承诺、散户四分量、`_r1.._r4`、unavailable 顺序、walletHistory 闭区间/outlier 严格 true/log2/hit2x、aggregate 原始索引 top3 quirk、gate 优先级与 NaN/±Infinity 无 finite 检查 quirk（O-7）、5 参/6 参接口均与 JS/spec 一致。独立重放 153/153 + Rust parity 全过。
2. **`tpa_gate.rs`**：`resolveTpaLines`（原始值文案/字符串数字/Infinity throw）、`evaluateTpaGate` legacy×conviction×gmgnExempt×enabled 与 30+ 输出键、`buildTpaGateRow` 5 态/11 键/fmt、`buildTpaFactorsSnapshot` 34 键及 nullable/百分比转换、`mergeConfig`（walletScore null/params、gmgnFilter null、conviction null/部分 lines、顶层 lines 不深合并）均核对一致（22 merge ops + 62 pure ops 全过）。逐位/NaN/-0/undefined 由 fixture `$jsNumber`/`$jsUndefined` 覆盖。
3. **`tpa_service.rs`**：构造校验（gmgnFilter 显式 true、exemptPct 0-100、liveTicksRetainHours）、`setWalletTicksIndex`/`init`/`ingest`/`trim`（timestamp 优先、token 索引同裁且删行不计入 rows、起点单调）、preload 最新 id→`lt(id)` 倒序分页/MAX_PAGES 4000 收缩/排序/`Math.min(null,...)` quirk、`fetchWalletTicks(Batch)` 内存开区间与 DB 分页/错误包装、`_normalizeTokenProfile`/`_packProfile` 30 键/`isHighFreq=200`、`_buildHoldingFactors`/`_gmgnShareStats`/`_collectTopHolders`/`_computeFloatStats`、缓存 TTL（负差命中）/200000 清表、`_alignClassifiedAsOf` 严格 `>` 与回退、`evaluate` 主链（top20 剔 GMGN、top5 摘要、conviction、walletHistory、ratioInfinite、gmgnExempt、durationMs/asOfMs、O-3 显式 null 检查）均与 JS/spec 一致；fixtures/units 全过。
4. **`factor_sell_filter.rs`**：normalize 全形状/未知键/arms 退役/键序/JSON.stringify 文案/O-4 负值接受；judge 全分支、管辖双条件、recovery 独立、info 37/43 键两形状（不补 null）与优先级 famous>smart>machine>recovery 均一致（独立重放 64 normalize + 61 judge + 4 compact 全过）。
5. **`sell_gate_layer.rs`**：7 门/标签/豁免链序、`resolveSellGateActivation`（含对象维度脏字符串 spread quirk）、arms 全字段（flex fall、late_pit 例外、recovery.exempt=false 三态、profitLock 高低档、dip/small/mmShape/spike/weak）、decide 矩阵/offBy/rows/value/line/summary/section、`judgeSellGateLayer` 5 键与 legacy.info 传播、spike 正则 JS ASCII `\b`/JS `\s` 手写匹配器（U+0085/NBSP/U+3000/FEFF/é/中文）均一致；独立重放 293 ops + legacy parity 201,600 grid/400,000 fuzz digest 全过。
6. **`sell_point_classifier.rs`**：无本地注册表/判据，直接委托 `richer_strategy::classify_sell_point_type`（single registry），`opts` 缺省/null TypeError 与 `policyById`/`activeById` 透传形状与 JS 一致；`sgl_judge` 等分类结果全过。
7. **`sell_side/*`**：profitLock（5 档/腿名/description 全文/条件真值网格/ConditionEvaluator 求值）、dip-bounce/premise-fail/high-profit（常量、条件全文、腿对象、签名 helper）、stall-restart（常量/11 键/fail 顺序/falsy d）、participant-profile（selectTopBuyers/aggregate/下中位/小亏带/young 分母/空输入/opts null）均核对一致（独立重放 127/127 + Rust fixtures 全过）。
8. **`jstime.rs` / `jsutil.rs`**：复用 `richer_core::jsnum`（round/floor/max/min/toFixed/number_to_string/log2）与 `richer_strategy::JsVal`；`date_ms_of`/`date_parse_value`/`date_parse_ms`/`to_iso_string` 覆盖 DIV-M3-WALLET-003 的 observed 支持集（ISO Z/±hh:mm/无时区 UTC、数字 ms 向零截断、null→0、bool→0/1、undefined→NaN、非法/纯数字串→NaN），legacy 非 ISO 文法按登记 divergence 返回 NaN；`spike_leg_signature` 与 JS `/\bchg5Pct\s*>=/` 语义逐字等价；`js_add`/`num_or_zero`/`to_fixed_num` 与 JS 一致。
9. **`engine_contract.rs` / `tpa_gate_layer.rs`**：`_factorSellFilterEvaluate` 早退 3 键/检测腿进核/日志文案/去重/落库形状、`_persistFactorSellFilterSignal` metadata 键序与 `signal.reason`/`metadata.execution_reason` 差异、`stallTriggerContext` 基本分支、`_initFactorSellFilter` O-13 抛错均与 JS 一致；`tpa_gate_activation_value` 经 richer-strategy `resolve_gate_activation` 单一实现；TPA section 投影 25 键与 fixture 一致（边界问题见 §5/§6）。

---

## 5. Blocking（须修正后再放行）

### B1. O-2 端到端 scorer/builder 未实现 + 13 个 evaluate op 字段掩码未显式登记，提交声明「805 ops 0 diff」不准确

- **现状/最小反例**：
  - 生产 `tpa_io.rs:74-131` 只有 `WalletProfileBuilder`/`WalletScorer` trait 与 `Unavailable*`；`tpa_service.rs:1377-1426` 调 trait，默认 `TpaDeps::default()`（`tpa_io.rs:141-150`）为不可用实现。M3 未迁移 `wallet-profile-builder.js` / `wallet-scorer.js`。
  - `tests/fixtures_parity.rs:42-93` 对 `tpaGate.service` 的 evaluate step 删除 14 个顶层键（`score, ratio, ratioInfinite, zhuangScore, retailScore, newWalletScore, neutralScore, minZR, gapZR, zhuangPct, newWalletPct, retailPct, neutralPct, zhuangHolderCount`）及 `topHoldersSummary[].score/className`；`o2MaskedEvaluations=13`（11 个 `tpa_gate_evaluate` assessed op + 2 个 `tpa_gate_clock` op，共 15 个 evaluate step）。测试只断言 `total_failed==0` 与 `skipped==6`（`:223`），未断言掩码数，也未在 `index.json`/fixture 元数据中登记这 13 个 op 的排除字段。
  - 独立 real-vs-stub 实验（用真实 JS scorer vs 与 Rust StubScorer 等价 stub 重放 13 个 evaluate op）：实际出现差异的路径恰为 `score / neutralScore / neutralPct / zhuangHolderCount / topHoldersSummary[].score`，全部属于被掩码的 scorer 派生字段；`hit/pass/code/legacyHit/legacyCode` 未掩码但**恰好都一致**，因为真实 score 为 1.107/1.295 且 stub score 为 0，均 `<= scoreThr(2)`（巧合而非真正的 legacy 判定对拍）。O-3 `walletScore:null` 由 Rust 显式 Null 检查匹配真实 throw（未受掩码影响），`eval_fail_walletScore_null_O3` 比较有效。
  - 13 个 evaluate op 的 top holders 全部命中 `_walletProfileCache`（`presetCache` 覆盖；`eval_gmgn_exempt_D3` 的未缓存 holder 被 gmgnFilter 剔出 top），另用 throw-on-call stub builder 独立验证：13 个 op 中 builder 调用次数 = **0**。即 evaluate fixtures 根本未覆盖 `_buildProfileFromTicks`/`_packProfile` 与 scorer 的端到端联动。
- **期望 / spec 依据**：
  - spec §8 O-2 与 §6.3：O-2 未落地前「tpa_gate 仅验收 `tpa_io` trait + stub 夹具的 TPA 自身部分」，「完整 evaluate 对拍待 O-2 落地后录制」。因此若本 Gate 以 **spec O-2/§6.3 的切片范围**验收，O-2 是**明确前置**而非本切片缺陷；但 commits/验证口径把 `805 ops 0 diff` 当作端到端全严格对拍、而 fixture 元数据不披露掩码，属于口径错误，应修正为显式登记（例如 `index.json` 增加 `o2MaskedExpectIds`/排除字段清单，测试断言掩码恰好 13 op/15 step），并在 Gate 报告写明「未含真实 scorer/builder 端到端」。
  - 若 Lead 要求 **端到端 M3 TPA Gate 必须真实 scorer/builder**，则 B1 直接 **blocking**：须实现 O-2 并重录/开启非掩码 evaluate（含非缓存 holder 触发 builder 路径）对拍。
  - 另：`hit/pass/code/legacyHit/legacyCode` 在这些 op 的“一致”依赖阈值巧合；在 O-2 落地前建议对 legacy 派生字段同样显式标注依赖 stub 或改用 conviction-enabled 场景断言。

### B2. 共享常量单一来源 / Lead 裁定违规（3 处）

- **B2a `HIGH_FREQ_THRESHOLD`**：
  - 现状：`rust/crates/richer-analysis/src/tpa_service.rs:21` `pub const HIGH_FREQ_THRESHOLD: f64 = 200.0;`，`tpa_gate_units.rs:315` 从 analysis 常量断言；`rust/crates/richer-core/src/` 下无 `wallet_profile.rs`。
  - Lead 裁定（已先于实现提交 `46b1da8a`/QA PASS `4565dcfa` 落盘）：`wallet-profile-scoring.md` L17/L1190/L1344/L1356 明确「单一落点 `richer-core::wallet_profile::HIGH_FREQ_THRESHOLD`（`usize=200`），`richer-analysis`/TPA 画像模块单点引用，禁止复制字面量」。
  - 期望：新增/等待 `richer-core/src/wallet_profile.rs` 提供唯一常量，analysis 引用同一常量（类型 usize 或与消费点比较时显式转换），不得在 `tpa_service.rs` 保留重复字面量。
- **B2b `STALL_SIGNATURE_FACTOR` / `PREMISE_FAIL_FACTOR`**：
  - 现状：`factor_sell_filter.rs:9-11` 定义 `pub const STALL_SIGNATURE_FACTOR`；`sell_side/premise_fail_exit.rs:5-8` 定义 `pub const PREMISE_FAIL_FACTOR`（注释 "kept as the single analysis-side constant"）；`richer-strategy/src/strategy/point_type.rs:770` 另有字面量 `entryPremiseFailed`；core/strategy 均未导出对应常量。
  - spec 依据：`tpa-sell-gate.md` L52-53、L1367-1368 明确「尚未入 core…需单点提供后引用，**不得在 richer-analysis 复制字面量**」；§6.2 `sell_gate_ids_and_shared_consts` 要求「未迁 STALL_SIGNATURE_FACTOR/PREMISE_FAIL_FACTOR 单点引用」。当前 unit 断言的是 analysis 侧常量，未校验来源。
  - 期望：由归属模块（`richer-strategy` 的 entry-premise / `richer-core` 或 Lead 指定模块）单点导出，`richer-analysis` 引用；若确需临时落点，须 Lead 明确豁免并登记而非写「不得复制」下直接复制。
- **B2c `STALL_QUIET_HOLD_DEFAULTS` / `ACTIVITY_HOLD_DEFAULTS` 复制已有 core 常量**：
  - 现状：`sell_gate_layer.rs:141-155` 本地 `quiet_defaults()`/`activity_defaults()` 重抄 `0.49/3/filter/120` 与 `0.49/10`；`richer_core::fa_shared_constants` 已在 L239-272 导出 `STALL_QUIET_HOLD_DEFAULTS`/`ACTIVITY_HOLD_DEFAULTS`；测试 `sgl.constants` 的 Rust handler 也硬编码这两组字面量（`tests/support/ops.rs:826-843`）。
  - spec 依据：`tpa-sell-gate.md` §1.2/§3.4.3/§6.2 L1306/§7.1 要求引用 core 实际路径，「同一来源、不复制」。
  - 期望：`sell_gate_layer.rs` 直接 import core 常量（转 JsVal 时取字段），测试 handler 从生产/core 导出派生；并清理 `ops.rs` 硬编码。
- **影响**：当前数值均正确，不影响 fixture 输出；但直接违反 Lead 裁定与 spec 的单点来源约束，后续 wallet-profile-scoring / stall-sell-leg / entry-premise 落地会出现双份常量与漂移风险（`HIGH_FREQ_THRESHOLD` 类型 f64 vs usize 已不一致）。

### B3. 4 个 `sgl.judge`/`judgeSummary` fixture 的 `policyById` 位置参数错误，oracle 断言与用例意图相反

- **最小反例**：
  - `scripts/rust-parity/m3-tpa-sell-harness.cjs:1200-1209`（及 `:1211-1220`）按「存在才 push」构造位置参数 `[cfg,factors,leg]`，仅提供 `policyById`（无 `activeById`）时它被推成第 4 参 `activeById`，`policyById` 实为 undefined。`tests/support/ops.rs:610-635` 明确复刻了该 quirk（注释 "only policyById present → it binds to the 4th param"）。
  - 受影响 4 个 fixture：
    - `sell-gate-layer.json :: spike_leg_signature :: spike_judge_exempt_active_nbsp`（`record-m3-tpa-sell-fixtures.cjs:2405-2409`）
    - `spike_judge_nonmatch_chg5_lt` / `spike_judge_unicode_u0085_nonmatch`
    - `sell-gate-layer.json :: sgl_judge :: judge_spike_exempt`
  - 以 `spike_judge_exempt_active_nbsp` 为例，输入 `cfg=FSF_DEF`、`factors={marketCap:20, ... profitPercent:105, currentVsLaunchPct:15, chg5Pct:35}`、`leg={conditionText:"chg5Pct\u00a0>= 30 AND profitPercent >= 20"}`、`policyById={high_cap:{spikeExempt:"active"}}`。按真实引擎调用形状 `judgeSellGateLayer(cfg,factors,leg, activeById=null, policyById)`：
    - 独立 JS 实测与 Rust 临时探针（`judge_sell_gate_layer(..., Some(Null), Some(policy))`）均返回 `blocked=false, rule=null, pointType=high_cap`，`famous_hold/smart_hold/machine_hold` 行 `hit=false, exempt="spike_trim"`。
    - 但 fixture 记录（因 harness 把 policy 当 activeById 传入）为 `blocked=true, rule="famous_hold", pointType=mid_cap`，`exempt:null`，且 fixture `description` 声称验证「门层 spikeExempt 集成」。这测试的是 harness 位置参数 quirk，而非 spikeExempt 豁免 / judge 层 policy 覆盖。
- **期望 / spec 依据**：spec §3.4.4/§3.5.3/§4.3 #13 与 B7 要求 `spikeExempt='active'` 时 famous/smart/machine 豁免 `spike_trim`；§4.2 要求 `spike_leg_signature` 覆盖 Unicode 边界与门层集成。应修正 harness 与 `ops.rs` 的参数装配（输入两键齐全时按 `activeById ?? null` / `policyById` 显式传 5 参；或 recorder 对 4 个 op 补 `activeById:null`），重新录制并让 Rust judge 走正确的 5 参路径。
- **影响**：生产 Rust `judge_sell_gate_layer` 本身实现正确（已独立验证正确 5 参输出），但 oracle 无效、Judge+policyById 生产路径在 fixtures/单测中完全未覆盖，且现有 4 个 fixture 名实不符，可能误导后续回归。spikeExempt 逻辑仅在 `sgl.arms`/`sgl.decide` 通过 `policy` 直接覆盖中被验证。

### B4. `preloadTokenProfiles` 生产串行 + 测试伪造 `maxActive` 掩盖并发偏差

- **现状/最小反例**：
  - 生产 `tpa_service.rs:623-673`（`preload_token_profiles`）以 `for batch in chunks.iter()` 逐批 `await`/调用 `query_token_profile_chunk`，并发度为 1；JS `tpa-gate.js` 使用 `Math.min(8, chunks.length)` worker 池（spec L450「worker 并发 ≤8」、L1317 fixture 要求「100/批、并发 ≤8」）。
  - 最小反例：250 tokens → 3 批（fixture `db_preload_token_profiles_chunks`）。JS 实测 fake DB `maxActive=3`；Rust 生产串行实际 `maxActive=1`，但 `tests/support/ops.rs:1413-1415`（及 `prewarmTokenProfiles` `:1427`）在调用后执行 `fake.max_active_override = Some(q.min(8))`，`fake_db.rs:334-346` 直接用该 override 输出 `maxActive`；因此 fixture 期望 `maxActive:3` 被硬造通过。
- **期望 / spec 依据**：spec §3.2.2/L450/L1317 与 JS 语义要求有界 worker 池（并发 ≤8，实际 `min(8, chunks)`）；严禁以测试覆盖伪造实际可观测指标。应实现真正的有界 8 worker 并发（结果/缓存语义与查询顺序保持），或若 Lead 接受串行化差异，则移除 `max_active_override`、在 fixture 中如实录制并登记 divergence（不得测试端改数）。
- **影响**：缓存内容/查询批组成一致，但 live 启动 `preloadTokenProfiles`（可达数千 token→数十批）延迟按 8 倍退化；测试对并发行为的断言失效。

---

## 6. 非阻塞遗留与精确化

1. **`stallTriggerContext` 空条件串边界**（`engine_contract.rs:92-117`）：JS `hasAlmostTier = !leg || !condText || includes(...)`，`condText === ""` 时 `!condText` 为真 → `curVs<=10` 时 `{tier:'almost', effectiveSec:90}`；Rust `Some("") => contains(...) = false` → `{tier:null, effectiveSec:55}`。生产 stall 腿条件串非空，非阻断；建议改为 `cond_text.as_deref().map(|t| t.is_empty() || contains).unwrap_or(true)` 并补单测。
2. **`buildTpaGateRow` 的 `hit` 严格布尔**（`tpa_gate.rs:248`）：JS `hit = !!(assessed && tpa.hit)` 用 truthiness；Rust `matches!(prop(tpa,"hit"), Bool(true))`，`hit:1` 时 JS `hit=true, blocked=true` 而 Rust `false`。生产 `evaluateTpaGate` 产出的 `hit` 恒布尔，非阻断。
3. **`profit_lock_exit` Value 层非字符串边界**：`is_profit_lock_exit_condition_value(5)` JS 抛 `condText.includes is not a function`，Rust 返回 `Err("5 is not a function")`；`build_profit_lock_condition_value(5)` JS `tiers.map is not a function`，Rust 返回带 ` (5)` 后缀文案；`profit_lock_tier_basis_value(5)` JS 抛，Rust 返回 `marketCap`。生产 typed 调用传字符串，非阻断（Value fixture 未覆盖）。
4. **`_packProfile` 显式 `runtime=null`**（`tpa_service.rs:977`）：JS 默认参数仅对 undefined 生效，显式 null 会抛 `Cannot read properties of null (reading 'source')`；Rust `Option<&JsVal>` 将 null 视作无 source 返回。fixture 未覆盖；`evaluate_tpa_gate_val` 对 `Null` 输入也不抛（`tests/support/ops.rs:189-197` 在测试 handler 里补 throw），typed 入口约定已足够。
5. **`maxHoldersToAnalyze` 畸形值**：`collect_top_holders` 对负值按 JS `slice` 处理（`len+max`），`walletHistory` 的 `topH`（`tpa_service.rs:1604-1611`）对 `max<=0` 直接取 0，负数时与 JS `slice(0,-n)` 不一致；`maxHoldersToAnalyze: undefined` 在 JS `slice(0,undefined)` 取全部，Rust 转 `NaN` 后取 0。配置合法（正数/默认 20）时无影响。
6. **`evaluate_memory` 的 DB/缓存回退缺口**（`tpa_service.rs:1296-1375`）：`allow_db` 恒 false（两处调用均 false），`if allow_db {} else {}` 为同文案死分支；未缓存 holder 需构建、或 tick 涉及 token_profiles 缓存缺失时直接 `Err("DB tick store unavailable (memory path)")`→evaluate `status:'fail'` fail-open，而 JS 在 live 未命中时会查 DB。M5 live/backtest 接入前必须注入真实 `WalletProfileBuilder`/`WalletScorer`（O-2）并明确 cache-miss DB 适配或保证全量预热；这也是 O-2 端到端未闭合的一部分。
7. **`tpa_gate_layer.rs` 局部重复实现**（`:114-382`, `:385-420`）：`tpa_decide_gate_layer_projection` 是 `gate-layer.js decideGateLayer` 的 TPA 场景子集（FP/TPA/AF/cheat/BP 简化逻辑）；`tpa_gate_layer_rows_value` 仅输出 FP（activated filter）+ TPA 行，AF/cheat/BP 行为空注释占位，且 fixtures 只覆盖 fp=null、af='pass'、cheat/bp='skip'。按 factor-checks spec，完整 `gate-layer` 决策核/门行归其 `gate_layer.rs`（TPA 行经注入 builder）；当前 pub 函数命名暗示通用能力，M5 若误用会静默丢 AF/cheat/BP 行。建议改名/收进测试支持或在 factor-checks 落地时删除并由完整实现替换；FP 行过滤路径目前无 fixture/单测覆盖。
8. **`engine_contract.rs` 重复/M5 边界**：`persist_blocked_signal_shape`（`sell_gate_layer.rs:1666`）与 `build_blocked_signal_shape`（`engine_contract.rs:554`）是两套构造器（前者未被调用）；`stallTriggerContext` 常量与 stall-sell-leg 副本；`engine_init_factor_sell_filter` 不调用 `assertSellPointTypesValid`（JS 会调用；Rust registry 编译期固定）。这些是纯 M5 合同仿真，验收时 M5 实际引擎必须直接使用 `judge_sell_gate_layer`/统一构造路径并保持同步，勿把仿真代码当生产引擎。
9. **`jstime` 细节**：与 DIV-M3-WALLET-003 observed 支持集一致；但 `date_ms_of` 未实施 JS TimeClip 的 ±8.64e15 范围限制（超范围有限 ms 返回截断值而非 NaN），且 `to_iso_string` 错误仅返回字符串 `Invalid time value`（JS 为 RangeError）。当前 TPA 生产/ fixture 形状（ISO block_time、合法 ms）不触发；wallet-profile-scoring Q5/fixture #12 落地前建议补边界。
10. **测试质量/覆盖弱点**：
    - `tests/support/ops.rs` 多处硬编码期望常量/键序而非从生产输出派生：`sgl_constants_json` 的版本/链/标签/SPIKE source/默认参数、`pp_constants` 的 SMALL_LOSER/YOUNG（JS 未导出，源文本常量）、`fsf.constants` 默认值、`sgl.activation` 的 `keys`、`judge_summary_json.topKeys`、`profit_lock_constants_json` 的 `tierKeys/legKeys`、`sell_side_constants_json` 的 `legKeys`。虽生产值经独立重放核对正确且实测 JSON 键序与 JS 一致（temp probe 核对），但若生产常量后续改坏，这些 fixture 不会报警。
    - `fixtures_parity.rs` 不 assert `run==805`/`o2MaskedEvaluations==13`；`tpa_gate_db_contracts` 末尾 `fetch_wallet_ticks` 错误仅 `let _ =` 未断言（fixture `db_fetch_wallet_ticks_error_throw` 经 parity 覆盖）；`engine_init` 只比日志长度与三个子串，不比整条日志；6 个 jsOnly 中 3 个 string/number 字符迭代用例未在 Rust 单测复盖（对象 throw 有单测）。
11. **其它小项**：`tpa_service.rs` `normalize_token_profile`/`trim` 等在 NaN cutoff 下日志时间错误处理与 JS RangeError 不同；`preloadRecentWalletTicks` 无 supabase==null 检查（trait 参数无法为 null）；`tpa_gate.rs` `default_conviction_config()` 与 `ConvictionConfig::default()` 双份默认值；`_keep_default_lines` 等 dead helper 以 `#[allow(dead_code)]` 保留；`profit_lock_exit.rs` `tiers_value` dead helper。

---

## 7. 放行条件（建议）

1. 修 B3（harness/ops 位置参数 + 重录 4 个 fixture）并补 `judgeSellGateLayer` 正确 5 参 + `policyById` 覆盖的 fixture/单测。
2. 修 B4：实现有界 8 worker 并发或经 Lead 裁定登记 divergence 后改 fixture 期望；删除 `max_active_override`。
3. 修 B2：按 Lead 裁定落 `richer-core::wallet_profile::HIGH_FREQ_THRESHOLD`；按归属落 `STALL_SIGNATURE_FACTOR`/`PREMISE_FAIL_FACTOR` 单点；`sell_gate_layer.rs` 改用 core 的 `STALL_QUIET_HOLD_DEFAULTS`/`ACTIVITY_HOLD_DEFAULTS`，清理测试硬编码。
4. B1 二选一：若本 Gate 为端到端 TPA Gate → 实现 O-2 builder/scorer 并移除掩码重录对拍；若按 spec O-2/§6.3 接受切片验收 → 在 `index.json`/fixture 元数据显式登记 O-2 掩码字段/op、测试断言掩码计数，并修正 commit/报告「805 ops 0 diff」为「805 op 中 13 op（15 evaluate step）排除 O-2 scorer 派生字段」。
5. 非阻塞项可按需同轮清理，尤其是 `stallTriggerContext` 空条件与 `_packProfile` null runtime 的 Value 边界。

---

## 8. 验证范围声明

- 本报告全部 Rust 构建/测试在 `git archive 6adcc285 rust src config` 快照 `/tmp/qa-m3-tpa-snap` 内完成，未纳入工作区未提交 T4f/M2 中间态。
- 仅创建本报告；未修改任何代码、spec、fixture、脚本；未 commit。
- 独立 Node runner 位于 `/tmp/qa-m3-independent-check.cjs`（非仓库文件）；Rust 临时边界探针仅存在于 `/tmp/qa-m3-tpa-snap` 快照，不入仓库。
