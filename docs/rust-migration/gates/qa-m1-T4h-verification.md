# QA 验收报告：M1-T4h `richer-fa` 注入投影与停用模块耦合（67 键）

- 验证人：rm-qa（独立 QA；不信任研发自测/harness，自写独立 Node 回放器与独立 Rust 探针，逐段核对源码）
- 日期：2026-12-24
- 验证对象：commit `0d284d61`（`feat(rust-fa): M1-T4h injection/cheat projections (67 keys, 15/15 fixtures)`）
- Fixture / Recorder：commit `dde5c2c4`（`rust/fixtures/fa/t4h/` 15 fixtures / 1025 ops / 739 expectIds；`scripts/rust-parity/fa-t4h-fixture-harness.cjs` / `record-fa-t4h-fixtures.cjs`）
- 规格：`docs/rust-migration/specs/richer-fa/M1-T4h-spec.md`（QA 预审 PASS：`gates/qa-m1-spec-review-T4h.md`）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
  - `git diff --stat 093732b3..0d284d61 -- src config` 为**空**；`test/` 仅 M0 既有 `_test_rust_parity_compare.cjs`（+67 行）
  - `git diff --stat dde5c2c4..0d284d61 -- rust/fixtures` 为**空**（fixtures 未被实现提交改动）
- 隔离说明：全部最终证据在 `git archive 0d284d61 rust src config scripts/rust-parity test` 干净快照 `/tmp/qa-t4h/snap` 获得（另从同一 commit 提取 `scripts/buy-point/data/manual-anchors.json` 供 M3 fixture 测试，见 §1 脚注）；未修改仓库代码/spec/fixtures，仅创建本报告，未 commit。

## 结论摘要

| 验收项 | 结论 | 证据 |
|---|---|---|
| `cargo test -p richer-fa --offline` | **全绿** | **156 passed / 0 failed / 0 ignored**，`richer-fa` 编译零 warning；T4a–T4g 回归全绿；T4h 13 units + 3 parity 测试全绿（默认环境 T4h fixture 11/15 PASS，4 integration + 1 both 集成段待 `T4H_INTEGRATION=1`） |
| `T4G_INTEGRATION=1 T4H_INTEGRATION=1 cargo test -p richer-fa --offline` | **全绿 + 15/15** | **156 passed / 0 failed / 0 ignored**；`T4h fixtures: 15/15 PASS (0 pending integration fixtures + 0 pending both-integration segments, T4H_INTEGRATION=true)` |
| `cargo test --workspace --offline` | **全绿** | **528 passed / 0 failed / 3 ignored**（3 项为既有 bench/fuzz ignored）；仅 4 个既有骨架 crate manifest `unused dependency richer-core` warning（8 行），与 T4h 无关；`richer-fa` 零 warning |
| Recorder `--check` / 重录字节一致 | **通过** | `--check` exit 0；重录到 `/tmp/qa-t4h/recorded` exit 0，`diff -rq` 无差异；合计 **15 fixtures / 1025 ops / 739 expectIds / 2 events / 23 jsOnlyExpectIds** |
| Fixture 元数据独立校验（自写 Node，不经研发 harness） | **15/15 通过** | `fixtureSha256` 复算一致；`expectIds`/ops/expect 同集无重复；`eventsExpectCount` 一致；`jsOnlyExpectIds` 全为 `jsOnly:true` op；`sliceKeys`=67 键（顺序=spec §1.2）、sha `8246f95e…0a00`；`integrationKeys` 仅 projections/cheat-anchor 为 `["priceBackToAlmostLaunch"]`（68 键），其余 67 键；`sourceSha256` 5 文件匹配快照实际字节；`jsOracle` 490 键/sha `07d95b24…5039` |
| 独立 Node 回放器（自写 codec+runner，15 fixtures 全重放） | **0 diff** | 1025 ops 全执行；非 jsOnly 期望 **716/716** 一致；events **2/2** 一致；jsOracle **4/4** 一致；67/67 键在 expect+events 中均有非 null 断言 |
| 独立 Node 探针（直接调快照 JS，80 项） | **80/80 通过** | 默认 golden、retryDue 真值表/边界、config 校验、issuer/FP undefined、cheat 56 键边界、bpHolder 全边界、锚轨迹与 quirk、shared/prune、neededKeys/preFilter |
| 独立 Rust 探针（外置 crate path-dep 快照） | **73/73 通过** | fixture 之外的畸形/边界语义与 JS 对齐（详见 §3.2）；记录 1 项 T4i pending 观察 |
| 静态红线 / 依赖 / 类型 | **通过** | `richer-fa/src` 禁用模式（unwrap/expect/panic/unreachable/SystemTime/std::time/Date.now/.round()/unsafe）**0 命中**；无新增依赖、未改 Cargo；不依赖 `richer-strategy`；`TimeMs=f64`；`FactorValue::Bool/Undefined` 编码正确 |
| 源码规范符合性（67 键 / API / 跨片边界 / 顺序） | **通过** | 逐键公式、默认、own-property、`??`/truthy/严格判定、退役 6 键透传、prototype quirk jsOnly、34 锚/16 档字段映射；四通道 API 与 clear 矩阵；T4b 锚 helper 单源复用 + full build 覆盖；holder_concentration 仅 re-export core；T4h 在 T4g 尾三键前无条件执行、neededKeys 不裁剪 |
| QA 勘误落实 / gmgnEntry 排除 / fixture-index | **通过（fixture-index 待 Lead）** | P11 笔误已修；integrationKeys 已落；T4b 实际签名已对齐；bpholder 负值由 core D2 覆盖且 fixture 不构造负值；gmgnEntry* 5 键无实现/ops/期望/键（仅 notes 提及）；`fixture-index.json` 无 T4h、ledger T4h `pending`（已知 Lead 待补） |
| **Blocking** | **0 项** | 无阻塞缺陷；§6 为非阻塞遗留/观察 |

**最终结论：PASS（commit `0d284d61`）**。无 blocking；§6 记录 10 项非阻塞观察/后续事项（首项为 T4i 子集路径待落与 fixture 断言强度建议）。

---

## 1. 隔离快照与测试证据

```text
快照：git archive 0d284d61 rust src config scripts/rust-parity test | tar -x -C /tmp/qa-t4h/snap
补充：git archive 0d284d61 scripts/buy-point/data/manual-anchors.json | tar -x -C /tmp/qa-t4h/snap
      （M3 `buy_point_fixtures_parity` 读取该数据文件；初版快照未含时仅该 M3 测试因缺文件失败，补提取同 commit 文件后全绿，与本片无关）
命令：cd /tmp/qa-t4h/snap/rust && cargo test -p richer-fa --offline [-- --nocapture]
      cd /tmp/qa-t4h/snap/rust && T4G_INTEGRATION=1 T4H_INTEGRATION=1 cargo test -p richer-fa --offline
      cd /tmp/qa-t4h/snap/rust && cargo test --workspace --offline
```

| 套件 | Fixtures | Units | 结果 |
|---|---:|---:|---|
| T4a | 2 测试（32 fixtures） | 23 | 全绿 |
| T4b | 2 测试（20 fixtures） | 12 | 全绿 |
| T4c | 2 测试（20 fixtures） | 29 | 全绿 |
| T4d | 2 测试（22 fixtures） | 11 | 全绿 |
| T4e | 2 测试（24 fixtures） | 20 | 全绿 |
| T4f | 2 测试（18 fixtures） | 17 | 全绿 |
| T4g | 3 测试 | 13 | 全绿 |
| T4h | **3 测试**（默认 11/15；env 开 **15/15**） | **13** | 全绿 |
| **richer-fa 合计** | — | **156 tests** | **156 passed / 0 failed / 0 ignored；0 warning** |
| **workspace** | — | — | **528 passed / 0 failed / 3 ignored**；4 条既有 manifest warning（8 行，见下） |

补充证据：
- 默认 `cargo test -p richer-fa --offline` 的 T4h parity 输出（`-- --nocapture`）：
  `integration fixtures pending: 4 fixtures (fa-t4h-bpholder-001.json, fa-t4h-cheat-anchor-001.json, fa-t4h-neededkeys-001.json, fa-t4h-projections-001.json) + 1 both-fixture integration segments (fa-t4h-prefilter-001.json) — set T4H_INTEGRATION=1 to run`；`T4h fixtures: 11/15 PASS`。
- env 开 T4h parity 输出：`T4h fixtures: 15/15 PASS (0 pending integration fixtures + 0 pending both-integration segments, T4H_INTEGRATION=true)`；同时提示 `note: requires {"T4i"} not yet landed in Rust; integration fixtures ran against the current T4h workspace surface`（见 §6-N1）。
- `richer-fa` 编译日志 `grep -c warning` = **0**（默认与 env 两次均 0）。
- workspace 警告 8 行 = `richer-collector/config/engine/web` 各 1 条既有 `unused dependency richer-core` + 生成告警 1 行，均非本片改动 crate。
- workspace 3 个 ignored：`bench_engine_load_rows`、`bench_gzip_stream_memory_shape`、`dump_fuzz_samples`（既有 bench/fuzz）。

## 2. JS oracle 重算与 fixture 元数据独立校验

### 2.1 Recorder 重算与 `--check`

| 项 | 实测 |
|---|---|
| `node scripts/rust-parity/record-fa-t4h-fixtures.cjs --check` | exit 0；`M1-T4h fixtures 校验一致：15 个文件`；67 键 sha `8246f95e…8a00` |
| 重录到 `/tmp/qa-t4h/recorded` + `diff -rq rust/fixtures/fa/t4h /tmp/qa-t4h/recorded` | 重录 exit 0；**diff 无差异（字节一致）** |
| 合计 | 15 fixtures / **1025 ops** / **739 expectIds** / **2 events** / **23 jsOnlyExpectIds** |
| `sourceSha256` 5 文件 vs 快照实际 SHA-256 | 全部一致：FA `46a010ca…fbfb82f`、cheat-grade `1b305b4c…387bd`、holder-concentration `1a88f1d2…1a227`、cheat-shadow-judge `5f2fe79f…0f0ae`、CheatCheckService `f4e3d83e…6fa9` |

### 2.2 自写 Node 元数据校验（只读 fixture JSON，不 require 研发 harness/codec）

- **15/15**：`fixtureSha256` 复算一致；`fixtureId`/`slice="M1-T4h"`/`schemaVersion=1`/`baselineCommit="093732b3"`。
- **15/15**：`projection.sliceKeys` 恰 67 键，顺序=spec §1.2 固定编号（#57 `preCheatResult` / #58 `bpHolderConcentration` / #59–60 `factorPreBuy*` / #61–66 叙事 / #67 `issuerAccountState`），`sliceKeyCount=67`，排序 sha=`8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00`；与 Rust `types.rs::T4H_KEYS` 逐项同序；集合与 spec 附录 A 67 键一致。
- **integrationKeys 槽位**：仅 `fa-t4h-projections-001` 与 `fa-t4h-cheat-anchor-001` 为 `["priceBackToAlmostLaunch"]`（`projectionKeys`=68，事件 factors 同 68 键）；其余 13 个为 `[]`（67 键）；`fullFactorsProjected=true`；15/15 的 top-level `integrationKeys` 与 `projection.integrationKeys` 一致。
- **expectIds 完整性**：15/15 `expectIds` 无重复、与 ops 带 `expectId` 同集、`expect` 键集恰等于 `expectIds`；`eventsExpectCount` 一致（narrative/projections 各 1 event）。
- **jsOnly**：23 个 `jsOnlyExpectIds`（cheat 9、issuer 7、malformed 4、cheat-anchor 3）全部对应 `jsOnly:true` op；无 `jsOnly` op 漏登记；全部 23 个 jsOnly op 均位于对应 fixture **末尾**（cheat 109–117、cheat-anchor 95–97、issuer 67–73、malformed 121–128），其后无同 token/其它 token 的非 jsOnly 期望（Rust 跳过这些 op 不影响 canonical 期望，详见 §4.2-8）。
- **scope/requires/segmentExpectIds**：15/15 合规（`independent` 10 / `integration` 4 / `both` 1；prefilter `independent=11, integration=6`，独立段无 integration expect 穿插）。
- **覆盖**：expect+events 全部 67 键独立出现且**均有非 null/undefined 值断言**（无 0 覆盖键）。
- **jsOracle**：`default-001`（keys+isoKeys 2 次）、`keys-001`、`projections-001` 共 4 次；`fullKeyCount=490`、`fullKeysSha256=07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`。
- **gmgnEntry 排除**：fixture JSON 递归扫描**无任何 `gmgnEntry*` 键/ops/期望**（仅 `description`/`notes` 文本说明归 T4d）；harness 含 `GMGN_ENTRY_KEYS` 反向守卫（出现在 `T4H_KEYS` 即 throw）。

### 2.3 自写 Node 独立回放（`/tmp/qa-t4h/indep-replay.cjs`，自写 codec + runner，不 require 研发 harness/codec）

直接加载快照 `src/services/FourMemeFactorAggregator.js`，对 15 个 fixture **全部 1025 ops** 独立解码执行（含 `newFa`/`useInstance`/`resetShared`/锚 API/四通道 API/config/preFilter/neededKeys/processTick/events/jsOracle），结果与 fixture `expect`/`events` 逐值深比较（区分 `NaN`/`-0`/own `$jsUndefined`）：

| 指标 | 结果 |
|---|---|
| 非 jsOnly expect 比对 | **716/716 一致**（15/15 fixture PASS） |
| events | **2/2 一致** |
| jsOracle | **4/4 一致** |
| `fixtureSha256` | 15/15 复算一致 |
| 67 键非 null 断言覆盖 | 67/67 |
| 差异 | **0** |

## 3. 独立探针

### 3.1 独立 Node 探针（`/tmp/qa-t4h/indep-js-probe.cjs`，直接调快照 JS，零 DB/零网络，不用 harness/fixtures）

**80/80 通过**，覆盖：
- 67 键 hash `8246f95e…8a00`；默认 golden **5 个 0 + 62 null**；有 tick 无注入 67 键 `Object.is` 一致；`getFactorKeys()` 490 键/sha `07d95b24…5039` 且含全部 T4h 键。
- 叙事 retryDue 真值表：9999→0 / 10000→1；corpusEmpty 9→0/1、10→0；两臂同真 accountOnly 优先（rounds2→1 / rounds3→0）；`inFlight` 严格 true；`inFlight:'false'/null/0` 放行；`completedAt` null/NaN/Infinity/字符串→0；`rounds` null→retry1/out0、缺省→0/out0、`''`→1/out `''`、`false`→1/out `false`。
- config：`{Infinity,0,Infinity,0}` 锁死 retry0；`intervalMs:0.5` 接受；非法 0/-1/-Infinity/1.5 拒绝；defaults 副本隔离且四键值/序列化一致。
- issuer：`unknown`→null 且 getter 保留原快照；`{}`→own undefined；非对象 truthy → undefined；FP `{}`→own undefined、`{blocked:false,reason:''}`→原样透传、与 cheat 通道独立。
- cheat §5.4 全量 56+`preCheatResult`+`bpHolderConcentration` 58 对逐值一致且 `currentVsLaunchPct=60`；`{}` 默认、`grade:'bogus'` 仅 preCheat 透传、`blocked:1`→0、`strongbackerLike:true`→0、`unhealthyGrades:'2'` 字符串透传。
- bpHolder：AN 全量 vs 60/5/0/10/10.5/null → 3/2/2/2/3/3；`{}`→null；solo_control=`{2,95,12}`→3；严格边界 top1 45 不过/45.0001 过、solo top1 90 不过（small_pool_over=2）/90.0001 过。
- 锚 API：无锚 null→`mark(60)` 0/min60→现价 +8 →1/min8→回到 +60 min 单调→重锚→`mark(null)` 首可靠价接管→clear→null；`mark(''/null/0)` false、`mark(123)` true key `'123'`；边界 10→1 / 10.000001→0 / -3→1；`-0` 保留且 build→1；大写 state raw lookup miss（`currentVsLaunchPct=60` 但 `priceBackToAlmostLaunch=null`）；NaN/±Infinity/字符串/true/null/undefined mark → `minVsLaunch:null`。
- shared/lifecycle：从未 set 四通道+锚 clear 均 false；set 空 token false；set null snapshot→true/get null/clear true→再次 false；跨实例共享；整包替换；prune 后 build null→re-register 保留 narrative/anchor 并 build 0。
- neededKeys/preFilter：JS `buildTriggerFactorMap(['cheatGrade'])` 67 键全在且与 full 逐键 `Object.is` 相等；未持仓 `['age']` 返回恰 `{age}` 且锚 min 60→8、后继 full build `priceBack=1`/`bp=2`；preFilter 出窗返回 null、`preFilterSkipped=1`、锚 min 未推进。

### 3.2 独立 Rust 探针（`/tmp/qa-t4h/rs-probe`，path 依赖快照 `richer-fa`/`richer-core`，零研发测试辅助）

**73/73 通过，0 失败**（fixture 之外边界）：
- 默认 67 键 62 null/5 zero、`f.len()==467`、probe 490 含全部 T4h 键。
- **Rust 特有边界**：`inFlight:1` 不抑制；`rounds:true`→1、`"2"`→2、`$jsNumber Infinity` 不 `<`；`completedAt:$jsNumber -0` 有限；`accountOnly:1`/`corpusEmpty:1` 不满足严格 `===true`；`now < completedAt`；config 拒绝 `-Infinity`/小数 max、接受 `-0` max/极小正 interval/`1e300` 整数；非对象 truthy cfg no-op；defaults 副本。
- issuer：snapshot `[]`/`5`/`$jsNumber 5` → own undefined；`state:$jsNumber -0` 保留 -0；`state:$jsUndefined`→undefined；`state:true`/Infinity 透传；unknown→null。
- cheat：`grade:1`/`true` 仅 preCheat 透传、`grade:$jsNumber 0` 为 falsy、`grade:$jsNumber "1"`→pre 1；`unhealthyGrades:false` 保留 false、NaN 保留 NaN；`blocked:'true'`/`strongbackerLike:'1'` 严格 0；`levels/anchors/codeLevels` 为数组→all null；codeLevels `level:false`→false、`$jsUndefined`→null；level NaN 透传；anchor 字符串透传且 bp unrated。
- bpHolder：vs 10→2（豁免）、10.000001 经 T4c round2→10→2、10.5→3；top1 45/45.0001 边界；solo top1 90/90.0001；负 0 户数；非对象/空 anchors。
- 锚：never clear/get；`mark('')`/`None` false；`mark("0")` truthy 存 key；`-0` 保留；大写 raw miss；`js_math_min_values` 行为。
- FP：snapshot `[]`/`5`/`$jsNumber 1` → undefined/undefined；`blocked:-0`/`reason:Infinity` 透传。
- 四通道：set falsy snapshot true→get None；`[]` 对象 truthy 保留；`$jsUndefined`/NaN/-0 falsy；Infinity truthy；插入序 `shift_remove` 保留（A,C）；clear 未知/未初始化 false。
- 跨片：`build_trigger_factor_map(['cheatGrade'])` 慢路径 67 键全在且与 full 逐键相等；preFilter 出窗 None + 锚不推进；`FactorValue::Bool(false/true)`/`Undefined` 编码；T4h 全键位置早于 T4g 尾三键；gmgnEntry 键存在且不属 T4H_KEYS。
- **OBS（非失败，T4i pending）**：`build_trigger_factor_map(['age'])` 当前返回 445 键慢路径 full map（含 T4h），非仅 `age`；见 §6-N1。

## 4. 源码审查

### 4.1 静态红线 / 依赖 / 类型

- `rust/crates/richer-fa/src/` 全量扫描 `\.unwrap\(\)|\.expect\(|panic!|unreachable!|todo!|unimplemented!|SystemTime|std::time|Date\.now|\.round\(\)|unsafe` → **0 命中**（含注释）。
- `richer-fa/Cargo.toml` 依赖仅 `richer-core` + `serde` + `serde_json` + `indexmap`；`0d284d61` 未改任何 Cargo.toml/Cargo.lock；无 `richer-strategy` 依赖；无 DB/网络/系统钟。
- `TimeMs = f64`；时间 `now_ms` 由入参驱动；数值编码/ToNumber/truthy 全走 `richer_core::jsnum` 与 `richer-fa::util`（无 `format!("%.2f")`/`f64::round` 替代）。
- `FactorValue`: `0d284d61` 新增 `Bool(bool)`（`Undefined` 已由 T4d 先行存在）；`types.rs` 两处 to_json、`trend_cognition::factor_value_to_json`（`lifecycle::factor_map_to_json` 复用）、T4a–T4h 各 parity harness 编码分支全部覆盖；`Undefined` 编码 `{"$jsUndefined":true}`，`Bool` 原样。

### 4.2 `injections.rs`（501 行）逐项核对

1. **67 键清单/顺序/哈希**：`types.rs::T4H_KEYS` 67 键，顺序=spec §1.2（与 fixture `sliceKeys` 逐项相等）；sha `8246f95e…8a00`；不含 `gmgnEntry*`/`priceBackToAlmostLaunch`。
2. **通道查找**：`lookup` 精确 key（无 lowercase/trim），empty token → None，`value_truthy` 复刻 `map.get(token) || null`（falsy snapshot：null/false/0/''/NaN/-0/$jsUndefined → null；`{}`/`[]`/Infinity 等 truthy）。
3. **叙事 6 键**：rating/category/superIp/slogan 用 `?? null`（仅 Null/Undefined 折 null，保留 0/false/''/NaN/Infinity/字符串/bool）；rounds 用 `?? 0`（null/缺省/undefined→0，保留 `''`/false/-0 等）；`narrativeRetryDue` 六合取严格顺序：rating 严格数字 `===1`（`"1"`/true 拒绝）、inFlight 严格布尔 true 才抑制、accountOnly/corpusEmpty 严格布尔 true、臂选择 `corpusEmpty && !accountOnly`、rounds 比较用原始字段 ToNumber（missing/undefined→NaN false、null→0、bool→0/1、字符串数字转数）、completedAt `Number.isFinite`（字符串/NaN/±Inf 拒绝）、`now - completedAt >= interval` 含等、Infinity 恒 false；未用任何时钟。
4. **issuer**：falsy 快照→null；truthy 时 `state === 'unknown'` 严格字符串→null；字段缺失/非对象 truthy/`state:$jsUndefined`→own `Undefined`；其余原值透传（null/''/任意串/数值/bool/NaN/Inf）。
5. **cheat 56 键**：
   - grade 3 键：`cheatGrade` 经 `richer_core::fa_shared_constants::cheat_grade_score_value` 仅 canonical `healthy/unhealthy/cheat` → 0/1/2，其它→null（proto quirk 由 fixture jsOnly + OPEN-Q1 口径）；`cheatUnhealthyGrades` `?? 0` 原样透传；`cheatBlocked` 严格 `=== true`。
   - codeLevels 2 键：`codeLevels` truthy → 子对象 truthy → `level ?? null`，level 0/false/字符串原样、缺失/null/$jsUndefined→null。
   - levels 16 键：字段表逐项核对无误（含 6 个退役/历史键 `abnormalBehavior`→`cheatAbnormalBehaviorRatio`、`bundledDominance`、`burstSpikeConcentration`、`creatorFrontRun`、`holdingsBalance`、`strongBackerPressure` 透传，缺失→null）；`StrongBacker` 大写 B 正确。
   - anchors 34 键：34 个 field 映射逐项核对无缺/无错名/无重复；全部 `?? null` 原样透传。
   - `cheatStrongbackerLike`：严格数字 `===1`（`$jsNumber` 标记解码后数值 1 亦满足，对应 JS 数值 1；true/'1'/2→0）。
   - `bpHolderConcentration`：`_an` null→null；truthy 时以 7 锚（`?? null`）组新对象 + 本帧 `factors.currentVsLaunchPct ?? null` 调 `holder_concentration::judge_holder_concentration`（core 单一实现）；输出 `.level`。
   - 不发射已退役 `cheatPosHolderCount`/`cheatTop1Top2HoldCircPct`/`cheatTop3HoldCircPct`/`cheatFamousDominance*`。
6. **`preCheatResult` + CD381**：`preCheatResult` 对 grade 做 JS truthy 原始透传（`'bogus'`/数值 1/true 透传；0/false/''/null/undefined→null）。锚：调用 `price_back::compute_price_back_to_almost_launch`（T4b 唯一 helper，未复制），传 `factors.currentVsLaunchPct`（Number→`Some(x)` 含 NaN/-0；Null/missing→None），再写 `priceBackToAlmostLaunch` 覆盖 T4b 占位键；raw `state.token_address` 查找（大写不匹配按 JS quirk 保留）；min 只减不增、重锚/清锚、`-0` 保留由 helper 承担（其行为经 T4b 测试 + 本片探针复核）。
7. **FP 2 键**：`_fp` truthy 则直接读 `blocked`/`reason`（缺失/非对象 truthy→own `Undefined`；false/0/''/null/数值原样）；falsy 快照→null/null；与 cheat 通道互不影响。
8. **无条件 + 顺序**：`project_injections` 由 `build_t4g_factors` 在 market 14 键之后、`mmShapeBrokenSec`/`mmShapeBrokenStrictSec`/`secSinceOrganicShape` 之前调用；不看 `neededKeys`（慢路径同样发射全部 67 键）；实测 T4h 全键位置早于 T4g 尾三键。`factor_map.rs` 的 `base_len`/`min_len` 断言计入 `T4H_KEYS.len()`（467 full / 445 needed slow 下界）。
9. **跨片 gmgnEntry**：T4h 无 gmgnEntry 分支/API/键；T4d 已单源发射 5 键（`factor_map` 中 T4d 块）；T4h 注释说明顺序槽语义保留（compare key-order 不敏感）。`priceBackToAlmostLaunch` 不属 T4H_KEYS，仅 projections/cheat-anchor 以 integrationKeys 断言。

### 4.3 四通道 API / config / shared / holder_concentration

- `shared.rs`：4 通道 × set/get/clear 复用 `snapshot_set/lookup/clear`：set 拒绝 `""`（wrapper 将 None 映射 `""`）、懒建 `Option<IndexMap>`、整包覆盖不合并、返回 true；get truthy 过滤返回 clone；clear `shift_remove` 保插入序、无 map/无 key→false；不 lowercase/trim，不校验 snapshot，无 TTL。`reset_for_test` 覆盖全部 override/anchor/config（config 回默认）。
- `narrative_factor_config`：四键独立校验——`intervalMs/noCorpusIntervalMs` 接受 `+Infinity` 或 `>0`（含正小数），拒绝 0/负数/-Infinity/NaN/字符串/bool；`maxAnalyses/noCorpusMaxAnalyses` 接受有限整数 `>=0`（含 0、-0、1e300），拒绝负数/小数/Infinity/NaN/字符串；非对象/falsy cfg no-op；部分更新保其余键；`getNarrativeFactorDefaults`/`narrative_factor_defaults` 每次新副本四键序一致。
- 锚 API（mark/get/clear）沿用 T4b 实现（`Option<&str>` + `lowercase` + `f64` + finite 判定），T4h 未改签名/未重写；helper `compute_price_back_to_almost_launch` 为 T4b 单一实现（raw token 查找、`Some(NaN)` 参与 `js_math_min_values`、`-0` 语义、返回 `Option<i64>`）。
- `holder_concentration.rs` 仅 `pub use richer_core::fa_shared_constants::{judge_holder_concentration, ..., HOLDER_*}` + 便捷取 `.level`；`richer-fa` 内无重复常量/判据逻辑；未在 T4h 重录 core `holder_concentration_judge_table`（core fixture 含 `D2_price_exempt_negative_5`）。
- FactorAggregator 暴露 14 个 T4h 静态风格方法（4 通道×3 + config 2）+ `narrative_factor_config()` 只读；`lib.rs` 重导出 `T4H_KEYS/T4H_KEY_HASH/NarrativeFactorConfig`；不导出 gmgnEntry ops（T4d 既有）。

### 4.4 旧切片测试改动审计（`0d284d61`）

- 仅 `t4a–t4g` 各 parity harness 的 `FactorValue` 编码 match 增加 `Bool(b)` 分支；`t4a/t4b/t4c/t4d/t4e/t4f` units 的键数期望由 423→490、400→467、378→445（统一 +67）；`t4d_fixtures_parity` 的 `countFactorKeys` 增加 `t4h_present` 扣除以匹配既有 out-of-slice overhead 口径（`JS_FULL_OVERHEAD=467-252` / `JS_NEEDED_OVERHEAD=445-243` 为改前既有值）。**无断言删除/放宽/跳过**。
- T4a–T4g fixtures 未改动（`dde5c2c4..0d284d61 -- rust/fixtures` 空），回归全绿。
- 备注（见 §6-N8）：该 `countFactorKeys` 减法口径对缺 T4h 键不敏感（改前对缺未来切片同样不敏感）；由 T4h 自身 `f.len()==467` + 67 键 own-property/值断言与 parity fixtures 补位。

## 5. QA 勘误落实与跨片状态

| 预审勘误/事项 | 现状核对 |
|---|---|
| P11 笔误（mark 返回值分组） | 已修：spec §0.2 P11 现为 `mark('',5)/mark(null,5)/mark(0,5)=false`；`mark(123,5)=true`（key `'123'`）；fixture `aMarkEmptyTok`/`aMarkNullTok`/`aMarkUndefTok` false、numeric 123 jsOnly true；独立 JS 探针一致 |
| `priceBackToAlmostLaunch` 投影槽位 / integrationKeys | 已落：fixture 顶层与 `projection.integrationKeys` 一致；仅 projections/cheat-anchor 为 `["priceBackToAlmostLaunch"]`（68 键），其余 67；`sliceKeyCount=67`/sha 不变；`projections-001` 明确 `markAnchor(0xfull,60)` 且 `full68.priceBack=0`；`cheat-anchor-001` 含 `dependsOn:["M1-T4c"]`/`requires`/baseline sha |
| T4b 锚实际签名 | spec §3.4 已改为 `Option<&str>` + `f64` 及 helper `Option<i64>` 实际签名；实现 `shared.rs`/`price_back.rs`/`lib.rs` 一致 |
| bpHolder 负值用例 | spec §5.5/§7.4 已说明 fourmeme 不构造负值、由 core fixture `D2_price_exempt_negative_5` 覆盖；fixture `fa-t4h-bpholder-001` 仅 0/5/10/10.5/60/null 与边界线，notes 引用 core；未重复录 core judge 表 |
| gmgnEntry 排除 | `T4H_KEYS`/fixtures/ops/expectation/投影均无 `gmgnEntry*`（递归扫描 0 键）；harness 有守卫；T4d 单源已有测试；spec 中实为 T4d 所有 |
| `fixture-index.json` 未登记 T4h | 已核对：`docs/rust-migration/fixture-index.json` 无 `t4h`（`smallFixtures=[]`，`largeFixtures` 无）；`ledger.json` M1-T4h `status:"pending"`, `owner:null`；属任务说明的 Lead 待补项 |

## 6. 非阻塞遗留与观察（不阻止 PASS）

| # | 观察 | 证据/最小反例 | 影响与建议 |
|---|---|---|---|
| N1 | **T4i 子集快路径未落**；`fa-t4h-neededkeys-001` 的 subset 断言经 `expectKeys:["age"]` 投影，无法检测 Rust 返回多余键 | 独立 Rust 探针：`build_trigger_factor_map("0xnk", now, ["age"])`（无持仓）当前走慢路径返回 **445 键 full map**（含 T4h 键），仅因投影成 `{age}` 才与 fixture 期望相等；锚副作用（60→8）与后继 full build `priceBack=1/bp=2` 均正确。fixture 自身 `scope=integration, requires:[...,T4i]`，运行日志 `requires {"T4i"} not yet landed` | 非 T4h 缺陷（spec §4.8 明示子集快路径由 T4i 实现；T4h 正确做到 neededKeys 不裁剪）。**T4i 落地后应**补齐 JS `_SUBSET_FAST_KEY_LIST`（含 `age` 等 T4a–T4c 键）并用专用 subset builder，同时在 fixture/单测显式断言返回键集合/基数（如新增 `expectKeys` 之外的返回键集 op），避免返回 full map 漏网。 |
| N2 | 默认 `cargo test -p richer-fa` 仅跑 11/15 T4h fixtures | T4h parity 输出 `11/15 PASS` + 4 个 `scope=integration` fixture 与 prefilter 的 integration 段标 pending，测试仍绿；只有 `T4H_INTEGRATION=1` 时 `15/15 PASS`。`T4G_INTEGRATION=1` 一并要求 | 验收/CI 须显式带 `T4G_INTEGRATION=1 T4H_INTEGRATION=1`；建议在 docs/CI 渠道标注，否则仅看默认绿会漏 4 个集成 fixture（bpholder/projections/cheat-anchor/neededkeys）与 prefilter 集成段。 |
| N3 | Rust parity 测试未校验 fixture 头完整性 | `t4h_fixtures_parity.rs` 校验 `sliceKeys/sha/schemaVersion/expect==expectIds/scope/jsOnly`，但未断言 `fixtureSha256`/`sourceSha256`/`jsOracle`（这些由 recorder selfCheck 与本报告独立脚本校验通过；4 次 oracle 常量在 `getFactorKeys` handler 内硬断言） | 非阻塞测试加固：建议把 `fixtureSha256`/`sourceSha256`/`jsOracle(490+sha)` 纳入 Rust metadata 测试，防未来手改 fixture 未被发现。 |
| N4 | jsOnly op 处理约定与 T4f 不同 | T4h 23 个 `jsOnly:true` op 在 Rust harness **整条跳过**（T4f 为执行但不比较）；实测 23 个 op 全部位于各 fixture 尾部且仅作用于专有 token（0xproto/0xissNum/0xmalObj/末 3 ops），后续无非 jsOnly 期望依赖，跳过安全；harness 头文件已注明 | 非阻塞；建议跨片统一约定并在 spec/harness 说明「跳过 vs 执行」的副作用边界，避免未来 jsOnly 中段 op 产生状态漂移。 |
| N5 | FactorMap 键插入顺序与 JS 非逐字一致 | T4d 块（含 `gmgnEntry*` 5 键）在 `build_t4d_factors` 统一发射（早于 T4e–T4h），未字面落于 issuer→cheat 槽；`project_injections` 在 `build_t4g_factors` 内执行（T4h 全键仍早于 T4g 尾三键，探针已验证）；`compare_json` 忽略键序 | 非阻塞（spec §4.4 允许由 T4d 等价位置填键；两引擎消费均按 key 查询）。若未来有按对象键序序列化/字节对拍的消费方，需统一顺序策略。 |
| N6 | 四通道 wrapper 签名采用 `Option<&str>` | `FactorAggregator::set_*_factors(&self, token: Option<&str>, ...)` / get/clear 对 `None`/`""` 均拒绝/false；`SharedFaState` 层为 `&str`。spec §3.4 文字写 `&str`，锚 API 为 `Option<&str>`；JS falsy 语义（null/undefined/""/0/false）由 harness `decode_token_arg` 映射，fixture 对数字 token 标 jsOnly | 语义与 JS 对齐、与 T4b 锚 API 风格一致；建议 spec §3.4 顺手把四通道 wrapper 写成 `Option<&str>`（文档级）。 |
| N7 | 非规范嵌套对象/数组值 & 引用语义边界（OPEN-Q1/Q5/Q6） | `raw_to_factor` 对非 `$jsNumber/$jsUndefined` 的对象/数组输出 `Null`（如 `state: []`、`grade: {}`、`levels.x: {}`）；JS 原样返回对象/数组；proto quirk（`__proto__`/`constructor`/`toString`）仅 canonical 判定→null。fixtures 非 jsOnly 不含这些形状（递归扫描确认），对应场景为 jsOnly 或排除；Rust 按值拥有、getter 返回 clone（JS 返回活引用） | 与 spec §2.2/§9 OPEN-Q1/Q5/Q6 一致，不阻塞；保持 fixture 对该边界显式 jsOnly/divergence 记录即可。 |
| N8 | `t4d countFactorKeys` 减法对缺未来切片不敏感（既有口径） | 改前既有 `overhead=467-252/445-243`；改后新增 `- t4h_present`。若 T4h 键缺失，`map.len()` 减少量与 `t4h_present` 减少量相同，算术仍得 467；改前对 T4e/f/g 亦同理。T4h 自身 `f.len()==467`、67 键逐键断言及 15 fixtures 覆盖完整 | 非本片引入、不阻塞；可选加固：T4d 测试直接断言 `T4H_KEYS` 件数或移除固定 overhead 改按 key 集比对。 |
| N9 | T4c 依赖元数据记录形式 | `fa-t4h-cheat-anchor-001`/`projections`/`bpholder`/`neededkeys` 头含 `dependsOn:["M1-T4c"]`、`requires`、`baselineCommit:093732b3` 与 5 个 JS sourceSha；未单独记 T4c Rust 版本号（T4c 无独立源文件，JS 源 sha 即基线） | 非阻塞；如需完全字面符合 §7.1 可在 dependsOn 旁补 T4c 实现 commit/版本快照（文档级）。 |
| N10 | 文档/台账待 Lead 同步 | `fixture-index.json` 未登记 T4h（已知）；`ledger.json` M1-T4h `pending`；`active-surface.md`/`test-matrix.json` 未含 T4h 条目；工作树存在并行会话未提交文件（未纳入本快照/验证）；本报告仅新增 gates 文档 | 非阻塞，按流程由 PM/Lead 补齐。 |

## 7. 复现命令与临时产物

```bash
# 隔离快照
rm -rf /tmp/qa-t4h/snap && mkdir -p /tmp/qa-t4h/snap
git archive 0d284d61 rust src config scripts/rust-parity test | tar -x -C /tmp/qa-t4h/snap
git archive 0d284d61 scripts/buy-point/data/manual-anchors.json | tar -x -C /tmp/qa-t4h/snap

# 测试
source "$HOME/.cargo/env"
(cd /tmp/qa-t4h/snap/rust && cargo test -p richer-fa --offline)
(cd /tmp/qa-t4h/snap/rust && T4G_INTEGRATION=1 T4H_INTEGRATION=1 cargo test -p richer-fa --offline)
(cd /tmp/qa-t4h/snap/rust && cargo test -p richer-fa --offline --test t4h_fixtures_parity -- --nocapture)
(cd /tmp/qa-t4h/snap/rust && cargo test --workspace --offline)

# Recorder / JS 独立校验 / 回放 / 探针
cd /tmp/qa-t4h/snap
node scripts/rust-parity/record-fa-t4h-fixtures.cjs --check
node scripts/rust-parity/record-fa-t4h-fixtures.cjs --out /tmp/qa-t4h/recorded && diff -rq rust/fixtures/fa/t4h /tmp/qa-t4h/recorded
node /tmp/qa-t4h/indep-replay.cjs            # 716 non-jsOnly expects + 2 events + 4 oracle, 0 diff
node /tmp/qa-t4h/indep-js-probe.cjs          # 80/80 PASS
(cd /tmp/qa-t4h/rs-probe && CARGO_TARGET_DIR=/tmp/qa-t4h/rs-target cargo run --offline)  # 73/73 PASS
```

临时产物均为 `/tmp/qa-t4h/` 下 QA 自建（`snap/`、`recorded/`、`indep-replay.cjs`、`indep-js-probe.cjs`、`rs-probe/`、`rs-target/`、`cargo-*.log`、`record.log`、`check.log`）；仓库内仅新增本报告，未改代码/spec/fixtures，未 commit。

## 8. 最终结论

**PASS（commit `0d284d61`）**。

- 测试/对拍：`richer-fa` **156 passed / 0 failed / 0 ignored**（env 开 T4h **15/15 PASS**；默认 11/15 + 4 pending integration 提示），零 warning；workspace **528 passed / 0 failed / 3 ignored**（仅 4 条既有 manifest warning）；recorder `--check` 与重录字节一致（15 fixtures / 1025 ops / 739 expectIds / 2 events / 23 jsOnly）；fixture 元数据独立校验 15/15；自写 Node 回放器 716/716 非 jsOnly 期望 + 2 events + 4 oracle 零差异；自写 Node 探针 80/80；独立 Rust 探针 73/73。
- 实现：67 键清单/顺序/sha、默认 golden、叙事 retryDue 六合取与严格类型判定、issuer/FP own-undefined、cheat 56 键公式/严格判定/退役 6 键透传、bpHolder 复用 core 单一判据、T4b 锚 helper 复用与 full build 覆盖、四通道 API/clear 矩阵/config 校验/共享语义、`FactorValue::Bool/Undefined` 编码、T4g 尾键前无条件投影与 neededKeys 不裁剪，均与 spec/JS 一致；T4a–T4g 回归全绿且测试改动仅编码分支/键数校准；基线 JS `src/config` 零改动。
- Blocking：**0 项**；§6 的 10 项非阻塞观察（首项 T4i 子集快路径待落与 fixture 键集断言加固；其余默认集成 env 提示、parity 元数据校验、jsOnly 约定、键序、API 签名文档、typed 边界、t4d 计数口径、T4c 元数据、台账同步）建议由 Lead/PM/T4i 在后续收尾处理，不影响 M1-T4h 验收通过。
