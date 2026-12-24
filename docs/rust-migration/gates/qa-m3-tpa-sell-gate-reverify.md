# QA 独立复验报告：M3 TPA / 卖出过滤门层 / 卖侧分析辅助（B1–B4 + O-2 修复）

- 验证人：rm-qa（独立复验，不信任研发自测 / harness 自洽结论）
- 日期：2026-12-24
- 复验对象：commit `fc50c5c1`（`fix(richer-analysis): TPA/sell-gate QA B1-B4 + O-2 real wallet profile builder/scorer`）
- 对照基线报告：`docs/rust-migration/gates/qa-m3-tpa-sell-gate-verification.md`（FAIL B1–B4 / O-2）
- Spec：
  - `docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md`（sha256 `d3a211e031f1f00addd6ea3545414adfcc24bd3a80556f78293b6688f0c5dbd5`，与 `rust/fixtures/analysis/tpa-sell/index.json.specSha256` 一致）
  - `docs/rust-migration/specs/richer-analysis/wallet-profile-scoring.md`（sha256 `04a3c46301d53f8d83d2942e686e73f2120b200ef8b392a22bb5db0db4f138d0`）
- 隔离快照：`git archive fc50c5c1 rust src config scripts test docs package.json` → `/tmp/qa-m3-tpa-reverify-snap`；所有 Rust 构建/测试、recorder 自检与 JS 对拍均在快照内执行，未碰工作树。
- 方法：隔离快照跑 `richer-analysis` / `richer-core` / workspace 测试 + recorder self-check + 自写独立元数据校验与直接 JS 调用（不经过 `m3-tpa-sell-harness.cjs`）+ 自写 1620 例 JS↔Rust 差分探针（临时 Rust example，仅存在于快照）+ TPA `evaluate_memory` 真 builder/scorer 黑盒对拍 + 源码逐项审查 + 基线 JS 单测回归；仅创建本报告，未修改代码/spec/fixtures，未 commit。

---

## 1. 结论摘要

**最终结论：PASS（复验 2，基于 commit `d2ac71ec`；本 Gate 可放行）**

> 注：以下 §1–§8 保留初验（`fc50c5c1`）的 FAIL 记录，其中 B3-R / B5 已在 `d2ac71ec` 修复并由文末「复验 2」独立复验关闭；最终结论以文末「复验 2」为准。

此前 4 项 blocking 中，B1 的 13 个 evaluate 掩码与 stub 掩盖、B2 的共享常量、B4 的假并发均已实质修复，且 O-2 真实 builder/scorer 已在 TPA 端到端生效（含未缓存 holder 路径、缓存命中、DB fallback）。但初验存在 **2 项 blocking**：

1. **B3 修复不完整**：`sgl.typeMatrix`（`type_matrix_policy_override`）仍有与 B3 完全同类的 `policyById` 位置参数错绑；4/5 个 case 的 fixture 期望是用错误绑定录出来的（记录值与正确 5 参 JS 结果不符），Rust handler 也复刻了同一 bug，因此 parity 绿是自洽假绿。
2. **O-2 `mergeOfflineProfile` Value 层键存在性不一致**：`offline` 缺字段时 JS 返回对象仍保留这些自有键（值为 `undefined`，按 codec 编码为 `$jsUndefined`），Rust 直接省略键；`mergeOfflineProfile({}, {})` 缺 9 个键。按 spec §0.3「缺失 ≠ null ≠ undefined」与 fixture codec 协议这是可观测对拍差异（spec §11 fixture #3 明确要求缺字段用例）。TPA 运行时不调用 merge，故对 TPA 现网零影响；在完整的 wallet-profile-scoring fixture 录制时会直接失败。

另有若干 Date.parse/TimeClip 与 Value 动态类型边界、wallet-profile-scoring 完整切片（W6 CLI、wallet fixture、DIV-004..011 登记）等非阻塞遗留，详见 §6。

| 维度 | 结论 | 关键证据 |
|---|---|---|
| 隔离快照 `cargo test -p richer-analysis --offline` | **PASS** | **69 passed / 0 failed / 0 ignored / 0 warning**；12 个测试 binary（buy_point 1+5+3+9、cheat 2、engine_contract 4、fixtures_parity 1、sell_gate 10、sell_side 5、tpa_conviction 6、tpa_gate 12、wallet 11）；fixtures：run=805 passed=805 failed=0 skipped_jsOnly=6 |
| 隔离快照 `cargo test -p richer-core --offline` | **PASS** | **135 passed / 0 failed / 1 ignored / 0 warning**（1 ignored 为既有 `jsnum_fixtures_parity::dump_fuzz_samples`） |
| 隔离快照 `cargo test --workspace --offline` | **PASS** | **591 passed / 0 failed / 3 ignored**（76 个 test-result 段）；warning 仅 4 个既有骨架 manifest `unused dependency richer-core`（collector/config/engine/web 各 1 + 生成行，共 8 行）；`richer-analysis` 0 warning |
| 生产源码静态红线 / 依赖隔离 | **PASS** | `richer-analysis/src` + `richer-core/src/wallet_profile.rs`：无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`Date.now`/`.round()`/`unsafe` 代码命中（仅 2 处注释提 `Date.now()`）；无新依赖、无 Cargo.toml/Cargo.lock 变更、无停用模块依赖 |
| Fixture 元数据 / 录制自检 | **PASS** | 快照内 `record-m3-tpa-sell-fixtures.cjs --out /tmp/qa-m3-tpa-regen-reverify --self-check` exit 0：811 expectIds 重放一致 + 字节确定性 + 无路径泄漏；5 个产物 sha256 与仓库逐字节一致；index：34 fixtures / 811 ops / 811 expectIds / 6 jsOnly / 2,598,520 bytes；spec sha256 与 24 个 sourceSha256 独立重算全部匹配；仅 `sell-gate-layer.json` + `index.json` 变更，其余 3 fixture 字节未变 |
| B3：6 个已变更 expect 独立 JS 验证 | **PASS（6/6）** | 自写直接 JS 调用（不经 harness）跑真实 `judgeSellGateLayer` 5 参：6 个 expectId 均与**新** expect 一致且与**旧** expect 不同；旧错误 4 参绑定可复现旧 expect；`judge_spike_exempt` / `spike_judge_exempt_active_nbsp` → `blocked=false, rule=null, pointType=high_cap`，`spike_judge_nonmatch_chg5_lt` / `spike_judge_unicode_u0085_nonmatch` → `blocked=true, rule=famous_hold`，`judge_stall_quiet_on_override` → `blocked=true, rule=stall_quiet_hold`，`judge_activity_hold_on_override` → `blocked=true, rule=activity_hold` |
| B3：harness/ops 参数绑定全量核对 | **FAIL** | `mask` 修复只覆盖 `sgl.judge` / `sgl.judgeSummary`；`m3-tpa-sell-harness.cjs:1278-1281` 与 `tests/support/ops.rs:857-870` 的 `sgl.typeMatrix` 仍把 policyById-only 的 policy 推成第 4 参 `activeById`；`type_matrix_policy_override` 4/5 case 期望因此错误 |
| B1 / O-2：真实 builder/scorer/classifier | **FAIL（1 项 blocking + 2 项边界）** | `Unavailable*` / `StubScorer` / O-2 掩码 / `max_active_override` 已全部删除；`TpaDeps::default`、`ops.rs`、`tpa_gate_units` 均接真实 `RealWalletProfileBuilder` / `RealWalletScorer`；evaluate 13 ops 不再掩码且严格通过；自写 1620 例差分中 builder/observable/scorer/classifier/zhuang/pack/slice 与 JS 一致，但 `mergeOfflineProfile` 缺字段时键存在性不符（blocking）；Date.parse/TimeClip 与字符串参数边界见 §6 |
| B2：共享常量单一来源 | **PASS（分析侧；1 项跨 crate 非阻塞）** | `HIGH_FREQ_THRESHOLD`（core usize=200）、`STALL_SIGNATURE_FACTOR`、`PREMISE_FAIL_FACTOR` 均落 `richer-core::wallet_profile`，analysis 只 re-export/引用；`STALL_QUIET_HOLD_DEFAULTS`/`ACTIVITY_HOLD_DEFAULTS` 改用 `richer_core::fa_shared_constants`；`ops.rs` 的 `sgl.constants` 已从生产/core 派生；残留 `richer-strategy/src/strategy/point_type.rs:770` 字面量 `entryPremiseFailed`（非 analysis，见 §6） |
| B4：preload 有界并发真实性 | **PASS** | 生产 `TokenProfileRepo` trait 默认 `query_token_profile_chunks` 用 `std::thread::scope` 真线程池（`min(max_workers,n)`，默认传 8），结果按 batch 槽位保序；无 `max_active_override`；新单测：默认池 12 批 barrier→`maxActive=8` 且结果顺序逐项断言；`preload_token_profiles` 250 tokens→3 批 `maxActive=3`/`queryCount=3` |
| 非阻塞修复核对 / 回归 | **PASS（部分）** | `stallTriggerContext` 空串、`buildTpaGateRow` truthy hit、`profitLockExit` Value 错误文案、`_packProfile` null runtime、`maxHolders` slice 语义、TimeClip 范围、`fixtures_parity` 计数断言、DB 错误断言均已修；JS 基线 6 单测全绿（103/0、214/0、29/0、164/0、242 断言、107/0）；buy_point/point_type 回归在全 workspace 中通过 |

---

## 2. 隔离快照与测试证据

### 2.1 快照与构建

- 快照：`/tmp/qa-m3-tpa-reverify-snap`（`git archive fc50c5c1 rust src config scripts test docs package.json`，161MB）；`cargo`/`rustc` 1.100.1；`CARGO_BUILD_JOBS=2`；全部测试在快照内 `target` 完成。
- 未使用工作树未提交改动（工作树中 `rust/Cargo.lock`、T4f/M2 等有并行会话改动；快照只取 `fc50c5c1`）。

### 2.2 `richer-analysis`

```text
cargo test -p richer-analysis --offline   EXIT=0   57.9s
  buy_point_fixtures_parity.rs           1 passed
  buy_point_mapper_units.rs              5 passed
  buy_point_snapshot_units.rs            3 passed
  buy_point_units.rs                     9 passed
  cheat_snapshot_units.rs                2 passed
  engine_contract_units.rs               4 passed
  fixtures_parity.rs                     1 passed（39.1s）
  sell_gate_layer_units.rs              10 passed
  sell_side_units.rs                     5 passed
  tpa_conviction_units.rs                6 passed
  tpa_gate_units.rs                     12 passed
  wallet_units.rs                       11 passed
  合计 69 passed / 0 failed / 0 ignored；warning 0
```

`fixtures_parity --nocapture` 输出（再次独立执行确认）：

```text
fixture file tpa-conviction.json:     run=153 passed=153 failed=0 skipped_jsOnly=0
fixture file tpa-gate.json:           run=204 passed=204 failed=0 skipped_jsOnly=0
fixture file sell-gate-layer.json:    run=321 passed=321 failed=0 skipped_jsOnly=0
fixture file sell-side-analysis.json: run=127 passed=127 failed=0 skipped_jsOnly=6
M3 TPA-SELL FIXTURES TOTAL: run=805 passed=805 failed=0 skipped_jsOnly=6
```

`tests/fixtures_parity.rs:26-148`：无 O-2 掩码函数 / 无 `o2MaskedEvaluations`；按文件断言 op 数（153/204/321/127），并断言 `total_run==805`、`total_passed==805`、`total_failed==0`、`total_skipped==6`。**注意**：该测试之所以全绿，是因为 Rust `run_type_matrix` 复刻了 harness 的同一位置参数 bug（见 §5 B3-R），绿色不等于 typeMatrix oracle 正确。

### 2.3 `richer-core` 与 workspace

- `cargo test -p richer-core --offline`：135 passed / 0 failed / 1 ignored（`jsnum_fixtures_parity::dump_fuzz_samples`）/ 0 warning（lib 108、core_fixtures 8、fa_pure_monitors 8、fa_shared_constants 2、jsnum 5+1 ignored、launch_price 4）。
- `cargo test --workspace --offline`：**591 passed / 0 failed / 3 ignored**（76 个 test-result 段；90s 墙钟）。警告仅 4 个既有骨架 manifest `unused dependency richer-core`（`richer-collector`/`richer-config`/`richer-engine`/`richer-web`），无 error；`richer-analysis` 与 `richer-core` 零 warning。
- 回归覆盖：buy_point（fixtures/mapper/snapshot/units）、point-type routing（richer-strategy 各 fixtures/spec）、cheat_snapshot、T4a–T4i、M2、collector 等全过。

### 2.4 基线 JS 单测（快照内）

```text
test/_test_wallet_profile_builder.cjs   103 passed, 0 failed (exit 0)
test/_test_wallet_scorer.cjs            214 passed, 0 failed (exit 0)
test/_test_tpa_gate.cjs                 29 通过, 0 失败 (exit 0)
test/_test_sell_gate_layer.cjs          164 通过, 0 失败 (exit 0)
test/_test_factor_sell_filter.cjs       242 断言通过 (exit 0)
test/_test_sell_point_type_router.cjs   107 通过, 0 失败 (exit 0)
```

### 2.5 静态红线与依赖

- 生产扫描（`rust/crates/richer-analysis/src`、`rust/crates/richer-core/src/wallet_profile.rs`）无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`Date.now`/`.round()`/`unsafe` 代码命中；仅 `engine_contract.rs:554`、`tpa_service.rs:400` 注释提及 `Date.now()`。
- `git diff fc50c5c1^ fc50c5c1 -- '*.toml' 'rust/Cargo.lock'` 为空：无新增依赖、无停用模块依赖、无 feature 开关变化。`richer-analysis` 现有依赖仍仅 `richer-core`/`richer-strategy`/`serde`/`serde_json`/`indexmap`。
- 非确定迭代检查：生产新增代码用 `IndexMap` 保持插入序；`HashSet` 仅用于 `bad_human` 成员判断与线程池槽位，不参与输出迭代顺序。并发仅出现在 `tpa_io.rs` trait 默认池（`std::sync` scoped threads / Mutex / AtomicUsize），无 `unsafe`。

---

## 3. Fixtures / JS Oracle 独立验证（B3）

### 3.1 元数据与字节

自写 `/tmp/qa-m3-reverify-b3.cjs`（独立解码/编码/比较，不依赖 repo codec 或 harness）：

- `index.specSha256 == sha256(tpa-sell-gate.md)`；`baselineCommit='093732b3'`；24 个 `sourceSha256` 全部重算相等。
- 4 fixture 文件：34 fixtures / 811 ops / 811 expectIds / 6 jsOnly；每 fixture ops 与 expect 键一一对应、无多无漏；jsOnly 6 条均带 `op.jsOnly` 且在 `jsOnlyExpectIds`。
- 文件字节/sha/index：`index.json 4f4575ad…`，`tpa-conviction.json 835384d1…`，`tpa-gate.json b7f9287c…`，`sell-gate-layer.json 04dfd917…`，`sell-side-analysis.json c23da472…`；与 `index.stats` 及 `totalBytes=2,598,520` 一致。
- 相对 `fc50c5c1^`：仅 `sell-gate-layer.json`（-385 bytes，6 个 expect 变更）与 `index.json`（sha/bytes 更新）变化；`tpa-conviction.json`、`tpa-gate.json`、`sell-side-analysis.json` 字节完全未变。
- 快照内 recorder `--self-check`：exit 0，811 expectIds 重放一致、重录字节与仓库 5 文件逐字节相同、无路径泄漏。

### 3.2 6 个旧 expect 变更的独立 JS 验证（不经 harness）

在 `/tmp/qa-m3-reverify-b3.cjs` 中直接 `require` 快照 `src/trading-engine/core/sell-gate-layer.js`，按真实源码签名 `judgeSellGateLayer(cfg, factors, leg, activeById = null, policyById = null)` 以 5 参调用（policyById-only 时显式传 `null, policy`）：

| expectId | fixture / op | 独立 JS 结果（正确 5 参） | 与新 expect | 与旧 expect | 旧 4 参错绑复现旧 expect |
|---|---|---|---|---|---|
| `judge_spike_exempt` | sgl_judge / sgl.judgeSummary | `blocked=false, rule=null`, `pointType.type=high_cap`, famous/smart/machine `exempt="spike_trim"`, summary activated=3/exempt=3/blocked=0 | 一致 | 不一致 | 是 |
| `spike_judge_exempt_active_nbsp` | spike_leg_signature / sgl.judge | `blocked=false, rule=null, pointType.type=high_cap`；famous/smart/machine 行 `hit=false, exempt="spike_trim"` | 一致 | 不一致 | 是 |
| `spike_judge_nonmatch_chg5_lt` | spike_leg_signature / sgl.judge | `blocked=true, rule="famous_hold"`, pointType high_cap | 一致 | 不一致 | 是 |
| `spike_judge_unicode_u0085_nonmatch` | spike_leg_signature / sgl.judge | `blocked=true, rule="famous_hold"`（U+0085 不匹配 JS `\s`） | 一致 | 不一致 | 是 |
| `judge_stall_quiet_on_override` | sgl_judge / sgl.judgeSummary | `blocked=true, rule="stall_quiet_hold"`, pointType low_cap, policy含 `stallQuietHold:{mode:"filter"}` 且 activation.stallQuietHold=active | 一致 | 不一致 | 是 |
| `judge_activity_hold_on_override` | sgl_judge / sgl.judgeSummary | `blocked=true, rule="activity_hold"`, pointType mid_cap, policy含 `activityHold:{}` 且 activation.activityHold=active | 一致 | 不一致 | 是 |

结论：这 6 个 expect 变更本身正确，确实修正了原 B3 列出的 4 个 `sgl.judge` / `judgeSummary` 用例 + 2 个同因 override 用例。

### 3.3 其余 op 的 harness 参数绑定核对（发现残留 B3-R）

检查 harness 全部 `judgeSellGateLayer` 调用点（`m3-tpa-sell-harness.cjs:970, 1213, 1228, 1281`）：

- `:970`（decideInvariants）固定 3 参，无可选参问题。
- `:1213` / `:1228`（`sgl.judge` / `sgl.judgeSummary`）已修复：`policyById` 存在且 `activeById` 缺失时 push `null` 作第 4 参。
- **`:1278-1281`（`sgl.typeMatrix`）未修复**：

```js
const args = [I.cfg, c.factors, c.leg != null ? c.leg : null];
if (c.activeById !== undefined) args.push(c.activeById);
if (c.policyById !== undefined) args.push(c.policyById); // policyById-only 时落到第 4 参 activeById
const r = SGL.judgeSellGateLayer(...args);
```

Rust `tests/support/ops.rs:857-870` 用 `else if has_p { active = policy_raw; }` 复刻了同一错绑。`sell-gate-layer.json` 的 `sgl_decide` / `type_matrix_policy_override` 有 5 个 case：前 4 个仅传 `policyById`（无 `activeById`），第 5 个仅传 `activeById`。独立直接 JS 运行结果见 §5 B3-R。

---

## 4. 源码与行为核对

### 4.1 B1 / O-2：真实 builder / classifier / scorer / tpa_adapter

- **stub/掩码清理（PASS）**：快照 `rust/`、`scripts/` 下已无 `UnavailableProfileBuilder` / `UnavailableScorer` / `StubScorer` / `strip_o2_fields` / `mask_o2_evaluate` / `O2_SCORER_KEYS` / `max_active_override` / `o2MaskedEvaluations` 命中。
  - `tpa_io.rs::TpaDeps::default` 与 `tpa_service.rs::stub_for_helpers` 默认接 `RealWalletProfileBuilder` / `RealWalletScorer`；`ops.rs` 的 `tpaGate.service` 同样接真实实现。
  - `StubBuilder` 仅保留于 `tpaGate.alignStub` / `tpaGate.cacheEviction`（spec 明确 alignStub 为桩、不冒充 builder 真值）及若干旧单测（`tpa_gate_service_memory` 等用于锁 TPA 自身）；evaluate 主路径与 fixtures 已不依赖它。
- **evaluate 13 ops 不再掩码**：`tpa-gate.json` 未改动、期望中 `score/ratio/ratioInfinite/zhuangScore/retailScore/newWalletScore/neutralScore/minZR/gapZR/zhuangPct/newWalletPct/retailPct/neutralPct/zhuangHolderCount` 与 `topHoldersSummary[].score/className` 均在；`fixtures_parity` 严格比较，204/204 通过。13 个 op 名称与 `tpa_gate_evaluate` fixture 一致。
- **真实 builder 路径 / 缓存 / DB fallback 测试**：
  - `tpa_gate_units.rs::tpa_gate_evaluate_real_builder_and_scorer_end_to_end`：用 `CountingBuilder` 包装 `RealWalletProfileBuilder` + `RealWalletScorer`；未缓存 holder 首次 evaluate 断言 `status=assessed`、`calls==1`、`topHoldersSummary[0].score>0.25`、总分 `>0`、`wallet_profile_cache` 写入；第二次 evaluate 断言 `calls` 仍为 1（缓存命中跳过 builder）。真实可执行且有断言。
  - `tpa_gate_units.rs::tpa_gate_evaluate_db_fallback_sources`：无 tick 索引 + FakeDb（`wss_price_ticks` rows + `token_profiles` repo），调用 `evaluate_memory_with_sources`；断言 `status=assessed`、`score>0`、`token_profile_cache`/`wallet_profile_cache` 写入。真实走 DB trait 分支。
  - `tpa_gate_units.rs::tpa_gate_max_holders_slice_semantics`：`collect_top_holders` 对 `maxHoldersToAnalyze` `undefined→全部`、`-1→丢最后 1`、`null→0` 有断言；`slice_end` 与 JS `Array.slice(0,v)` 在差分探针 20 例全一致（含 Infinity/NaN/负数/字符串/bool/undefined）。
  - `tests/support/ops.rs:1317` `_packProfile` 改为 `pack_profile_with_runtime`：`runtime=null` 抛 `Cannot read properties of null (reading 'source')`，`runtime=undefined` 走默认对象（与 `tpa_gate_units::tpa_gate_pack_profile` 断言一致）；`_buildProfileFromTicks` ticks 含 `null`/`undefined` 行抛对应 TypeError 文案，`tpa_service.rs:1252` 已补。
- **真实 TPA evaluate JS↔Rust 黑盒对拍**：自写 `/tmp/qa-m3-tpa-eval-diff.cjs`，用快照 JS `TpaGateService`（注入假 `Date.now=0`、`_getClient` 为 throwing client，预填 `_tokenProfileCache`，`setWalletTicksIndex`）vs Rust `evaluate_memory`（FixedClock 0，Real builder/scorer，同归一化 cache 与 ticks）对拍 4 场景：`uncached-mixed`（2 个未缓存 holder，含 buy/sell 多 token）、`with-token-ticks-conviction`（conviction enabled）、`no-holders`（insufficient_data）、`walletScore-null`（O-3 fail）——**4/4 全字段一致**（含真实 builder 生成的 packed profile、score、zhuang*、topHoldersSummary、durationMs/asOfMs）。
- **O-2 逐函数差分探针（自写 `/tmp/qa-m3-wallet-diff.cjs` + `/tmp/qa-m3-target-edges.cjs`，Rust 临时 example 位于快照）**：
  - 覆盖 1620 例：`amount_bucket` 15、`min_ignore_null` 40、`build_profile_from_ticks` 120 随机 + 边界、`merge_offline_profile` 80+、observable 低/微/好/merge 各 60、`score_profile` 160 随机（params 覆盖含 tier2/lowFloat/lltlExtended 完整与 partial、bad_human None/∅/集合、strategy/fallback/错误）、`aggregate_token_score` 80、`score_token_from_holders` 60、`apply_low_float_penalty` 60、`classify_holder(_detail)/zhuang_subtype/is_sniper_like` 各 100、`compute_zhuang_retail` 80、`compute_zhuang_retail_ratio` 13、jstime 30+、`_packProfile` 60、slice 20。
  - 修正探针自身 slice 取值错误并统一「对象自有 undefined 键 vs 缺键」比较后，剩余差异 7 例：2 例 `mergeOfflineProfile.firstSeenMs` 畸形复合类型（对象/数组与字符串混合）+ 5 例 Date（见 §6）；其余**全部浮点/键序/分支与 JS 一致**。
  - 原始 71 例差异中 60 例即 §5 B5 的 merge 键存在性问题（未归一化 undefined-key 时必现）；详细曲线/Tier2/incidental/low-float/排序/`_packProfile`/maxHolders 均无差异。
- **O-2 未做项裁定核对**：
  - CLI 编排（W6 `richer-cli::wallet_profiles` / `GlobalTickCache`）：wallet-profile-scoring spec §12.2 将其列为独立 W6 切片，TPA/sell-gate 运行时不调用 CLI；**不阻塞本 Gate**，但 wallet-profile-scoring 完整切片尚未完成。
  - `badActionByHuman` 快照 / 模块 setter：纯函数层已按 spec §5.10.1 实现显式快照 `Option<&HashSet<String>>`（`score_profile`/`score_token_from_holders`/`classify_holder_detail`/`compute_zhuang_retail` 等），`Some(∅)` 与 `None`、大小写敏感、sniper-exempt 均由差分验证；模块 setter/load/TTL 按 §5.10.1.4 属适配层，TPA adapter 目前固定传 `None`，与 JS 现网默认全局 `null`（无生产调用方、wallets.tags 无数据）等价，**不阻塞本 Gate**；但 `TpaGateService` 尚无注入 `Some` 快照的入口（见 §6）。
  - `STRATEGIES`：按 spec §15 DIV-004 采用不可变 v1 表、未知策略抛 `[WalletScorer] unknown strategy: <name>`（差分含 `'v9'/0/''/未知数字` 等均与 JS 一致）；外部可改导出对象标 jsOnly，**不阻塞实现**；但 `divergence.json` 尚未写入 DIV-M3-WALLET-004..011（spec §14.19⑤ 派给 Lead/PM 流程项，见 §6）。
- **发现的问题**：
  - `mergeOfflineProfile` 缺字段键省略 → §5 B5（blocking）。
  - Date.parse/TimeClip 边界、`firstSeenMs` 复合比较、`holdFlatScore` 字符串参数等 → §6 非阻塞。

### 4.2 B2：常量单一真相源

- `richer-core/src/wallet_profile.rs:10`：`pub const HIGH_FREQ_THRESHOLD: usize = 200`；`rust/crates/richer-analysis/src/tpa_service.rs:1013-1016` 直接使用 core 常量（`as f64`），`wallet/constants.rs:5` re-export、`wallet/mod.rs:11` re-export；全仓无第二份 200 阈值定义（199/200 边界由 `_packProfile` + 单测 + 差分覆盖）。
- `STALL_SIGNATURE_FACTOR`（`wallet_profile.rs:14`）与 `PREMISE_FAIL_FACTOR`（:18）单点落 core；`factor_sell_filter.rs:11`、`sell_side/premise_fail_exit.rs:7` re-export；`engine_contract.rs`、`factor_sell_filter.rs`、`sell_gate_layer.rs:439,450` 均引用，不再复制字面量。`tpa_gate_units.rs:324` 断言 core 常量 `==200usize` 且 `richer_core::wallet_profile` 来源。
- `STALL_QUIET_HOLD_DEFAULTS`/`ACTIVITY_HOLD_DEFAULTS`：`sell_gate_layer.rs:141-157` 从 `richer_core::fa_shared_constants` 读字段；`engine_contract.rs:168-172` 早已引用 core；`tests/support/ops.rs:801-843` 的 `sgl.constants` 输出改为从 core 字段派生（不再硬编码 0.49/3/120/10）。`sell_gate_layer_units.rs` 中 `0.49/3.0/10.0` 为测试锚值断言（用于锁值），不是生产常量复制。
- 残留：`richer-strategy/src/strategy/point_type.rs:770` 仍用字面量 `text.contains("entryPremiseFailed")`（逻辑），`pack.rs:321`/`validate.rs:37` 错误文本仍含 `idleSecSinceLastSubstantialTick`；`richer-strategy` 已依赖 `richer-core`，建议改引用 core 常量。属跨 crate 清理项，不影响 analysis 侧单点来源，列 §6 非阻塞。

### 4.3 B3：harness / ops 参数绑定

- `sgl.judge` / `sgl.judgeSummary`：harness `:1200-1228` 与 `ops.rs:617-633` 已按「policyById 恒第 5 参、activeById 缺省显式 null」对齐真实源码签名；4 个原阻塞用例 + 2 个 override 用例重录期望经直接 JS 验证正确（§3.2）。
- **残留 blocking**：`sgl.typeMatrix` 未修（§3.3 / §5 B3-R）。`sgl.typeMatrix` 其余 2 个 op（`type_matrix_7_types` 15 cases、`type_matrix_config_variants` 4 cases）无 policyById-only 情形，不受影响。

### 4.4 B4：preload 并发真实性

- 生产：`tpa_io.rs:72-120` `TokenProfileRepo: Sync`、`query_token_profile_chunk(&self)` + 默认 `query_token_profile_chunks(&self, batches, max_workers)`：`workers = max_workers.max(1).min(n)`，`std::thread::scope` 起 `workers` 线程，`AtomicUsize` 领任务，`Vec<Mutex<Option<Result<...>>>>` 按 batch 下标写回，结果按输入顺序收集；`tpa_service.rs:648` 调 `repo.query_token_profile_chunks(&chunks, 8)`。失败 batch 在结果槽中保留 Err，`preload_token_profiles` 逐批 warn 并跳过写 cache（不污染其他批），写 cache 顺序按 chunks 顺序，与日志/JS 语义一致。
- 测试：`token_profile_repo_default_pool_is_bounded_parallel` 用 `PoolRepo`（只实现单批 `&self`，走 trait 默认池）+ `Barrier(8)` + `AtomicUsize` active/max 计数，12 批断言 `out.len()==12`、逐项结果顺序 `0xtok{i}`、`max_active==8`；随后 `preload_token_profiles` 250 tokens（3 批）用 `FakeDb`（Mutex 状态 + Barrier + active/max 原子+锁计数）断言返回 250、`stats.maxActive==3`、`query_count==3`。全仓库无 `max_active_override`。
- 注：`FakeDb::query_token_profile_chunks` 为复刻 JS fake supabase 的确定性 queryIndex 而 override 了默认池（测试内并行逻辑与生产默认池实现重复）；生产默认池由 `PoolRepo` 测试直接覆盖。非阻塞，见 §6。

### 4.5 非阻塞项修复核对

| 前次非阻塞 | 现状 |
|---|---|
| `stallTriggerContext` 空条件串 | `engine_contract.rs:92-116` `Some(t) if t.is_empty() => true`；`engine_contract_units.rs:145-149` 新断言 `tier=almost, effectiveSec=90` |
| `buildTpaGateRow` `hit` truthiness | `tpa_gate.rs:249` 改 `js_truthy()`；`tpa_gate_units.rs:148-155` 断言 `hit:1 → hit/blocked true` |
| `profit_lock_exit` Value 非字符串错误文案 | `profit_lock_exit.rs:191-252` 返回 `condText.includes is not a function` / `tiers.map is not a function`；`profit_lock_tier_basis_value` 返回 `Result`；`sell_side_units.rs:57-68` 断言；`ops.rs::err_from_string` 含 `is not a function` → `TypeError` 映射正确 |
| `_packProfile` 显式 `runtime=null` | `tpa_service.rs:1107-1119` `pack_profile_with_runtime` 抛 `Cannot read properties of null (reading 'source')`；`tpa_gate_units.rs` 断言；`ops.rs:1317` 改调它 |
| `maxHoldersToAnalyze` 畸形值 | `slice_end` 替换原两处手算；`tpa_gate_units.rs::tpa_gate_max_holders_slice_semantics` 断言；差分 20 例一致 |
| `jstime` TimeClip 范围 | `jstime.rs:229-250` 增加 `t.abs() > 8_640_000_000_000_000` → NaN 与 0 处理；`wallet_units.rs::jstime_timeclip_and_date_ms` 覆盖；残留 `-0.5` 见 §6 |
| `fixtures_parity` 计数断言 | `:144-147` 已断言 run/passed/failed/skipped；per-file op 数断言；无 O-2 掩码 |
| `tpa_gate_db_contracts` fetch 错误未断言 | `tpa_gate_units.rs:513-519` 改为 `expect_err` 并断言 `"fetchWalletTicks 失败 0xw: boom"` |
| `tpa_gate_layer` 范围说明 | `tpa_gate_layer.rs:4-9` 添加 M3 范围注释（仍是 TPA 子集占位，见 §6；非本次改动范围） |

---

## 5. Blocking（须修正后再放行）

### B3-R. `sgl.typeMatrix` 仍复刻 B3 的位置参数错绑，`type_matrix_policy_override` 4/5 个期望错误（B3 修复不完整）

- **最小反例**：
  - 位置：`scripts/rust-parity/m3-tpa-sell-harness.cjs:1278-1281`（`sgl.typeMatrix` 的 `args` 仅在 `activeById !== undefined` 时 push，`policyById` 直接 push）；`rust/crates/richer-analysis/tests/support/ops.rs:857-870`（`run_type_matrix` 中 `else if has_p { active = policy_raw; }`）。
  - Fixture：`rust/fixtures/analysis/tpa-sell/sell-gate-layer.json :: sgl_decide :: type_matrix_policy_override`（5 cases，case 0–3 仅给 `policyById`，case 4 仅给 `activeById`）。
  - 取 case 0：`cfg` 为 `FSF_CFG`，`factors={marketCap:20, sinceLastFamousBigBuySec:5, recentFamousSellBnb:0}`，`policyById={high_cap:{famousHold:'skip'}, '*':{recoveryHold:'skip'}}`（无 `activeById`）。
    - **录制期望**：`pointType:"mid_cap", blocked:true, rule:"famous_hold", summary:{total:7, activated:2, hit:1, exempt:0, blocked:1}`（这是旧 bug：policy 被当成 activeById 传入后的结果）。
    - **独立正确 JS（`judgeSellGateLayer(cfg,factors,null,null,policyById)`）**：`pointType:"high_cap", blocked:false, rule:null, summary:{total:7, activated:2, hit:1, exempt:0, blocked:0}`（`famousHold:'skip'` 生效、点类型归 high_cap、不拦）。
  - 其余 3 个 policyById-only case 同样错：
    - case 1 `policyById={'*':{famousHold:'skip'}, high_cap:{famousHold:'active'}}`：正确输出 `pointType high_cap, blocked=true, rule famous_hold, summary.activated=4`；录制值为 `mid_cap / activated=2`。
    - case 2/3 `policyById={'*':{stallQuietHold:{mode:'extend',extendIdleSec:120}}}` / `{'*':{activityHold:{minActBnb30s:0.5,maxLossPct:20}}}`：正确 `summary.activated=3`；录制值为 `activated=2`。
    - case 4（activeById-only）正确且录值一致。
  - 直接 JS 实测命令/输出（自写脚本 `/tmp/qa-m3-reverify-typematrix.cjs`）：
    ```text
    case 0: points=high_cap blocked=false rule=null sameAsRecordedExpect=false
      recorded expect: {"pointType":"mid_cap","blocked":true,"rule":"famous_hold","summary":{"total":7,"activated":2,"hit":1,"exempt":0,"blocked":1}}
      correct 5-arg  : {"pointType":"high_cap","blocked":false,"rule":null,"summary":{"total":7,"activated":2,"hit":1,"exempt":0,"blocked":0}}
      buggy-4th binding matches recorded expect: true
    case 1: ...
    case 2: ...
    case 3: ...
    case 4: ... sameAsRecordedExpect=true
    ```
- **期望 / spec 依据**：
  - JS 源码 `src/trading-engine/core/sell-gate-layer.js:704` 签名 `judgeSellGateLayer(cfg, factors, leg, activeById = null, policyById = null)`；真实引擎调用为 5 参位置（`activeById`, `policyById`）。
  - spec `tpa-sell-gate.md` §3.4.4/§3.5.3/§4.3 #13、QA B3 放行条件：harness/ops 参数装配必须与 JS 源码调用一致，`policyById` 不得错绑到 `activeById`；`sgl.typeMatrix` 的 policy 覆盖用例必须真实验证 policy override。
  - `m3-tpa-sell-harness.cjs:1551` 自述 `sgl.typeMatrix` 是「逐 case 调 judgeSellGateLayer 输出…」；当前 4/5 case 测试的是错误绑定 quirk，不是 policy 覆盖；`fixtures_parity` 全绿是因为 Rust `run_type_matrix` 同步复制了该 bug。
- **修复建议（最小改动）**：
  1. harness `:1278-1281` 改为与 `sgl.judge` 同款：
     ```js
     if (c.activeById !== undefined) {
       args.push(c.activeById);
     } else if (c.policyById !== undefined) {
       args.push(null);
     }
     if (c.policyById !== undefined) args.push(c.policyById);
     ```
  2. `ops.rs::run_type_matrix:857-870` 同步：`if has_p { if has_a { active = active_raw; } policy = policy_raw; } else if has_a { active = active_raw; }`（消除 `else if has_p { active = policy_raw; }`）。
  3. 重录 `sell-gate-layer.json`（仅 `type_matrix_policy_override` 的 4 个 case 期望变化 + `index.json` bytes/sha 更新），并加一条 `sgl.typeMatrix` policy-only 单测/Rust 断言防回归。
  4. 重录后重新跑 `record-m3-tpa-sell-fixtures.cjs --self-check` 与 `fixtures_parity`（该 fixture 期望将变为正确 5 参结果）。

### B5. O-2 `mergeOfflineProfile` 丢失 JS 自有 `undefined` 键（fixture codec 协议下可观测不一致）

- **最小反例**：`mergeOfflineProfile({}, {})`：
  - JS 实际返回对象（`Object.keys` 29 键）保留 9 个自有键但值为 `undefined`：`rawTotal, tokenCount, effectiveTokenCount, buckets, dustRatio, lowRatio, lowTinyRatio, avgHoldSeconds, medianHoldSeconds`；按 `core-fixture-codec.cjs` 编码为 `{"$jsUndefined": true}`。
  - Rust `wallet/profile_builder.rs:486-592` 的 `merge_offline_profile` 在 `push` 时显式跳过 `JsVal::Undefined`（`:591-594`），结果仅 20 键、缺上述 9 键。
  - 独立探针输出（快照 example）：
    ```text
    JS encoded keys: 29 个（rawTotal…tier2Ratio）
    Rust encoded keys: 20 个
    JS rawTotal: {"$jsUndefined": true}   Rust rawTotal: <missing>
    ```
  - 更大范围：随机 offline 含缺字段的 80 例中 60 例因此出现 key-set 差异（不是仅空对象边界）。
- **期望 / spec 依据**：
  - `wallet-profile-scoring.md` §0.3 明确「缺失 ≠ null ≠ undefined：… fixture/对拍必须能编码『键缺失』『显式 undefined』『显式 null』三者」；§2.3/§3.5 明确缺 offline 字段为 `undefined`；§11 fixture #3 要求录「缺字段 undefined 省略」边界。
  - `core-fixture-codec.cjs` 头注/`encode`：对象自有键值为 undefined 时编码为 `$jsUndefined`，键缺失才不出现；即「JSON 省略」并不等于对象键不存在。Rust `merge_offline_profile` 丢键与 JS 对象形状不符。
  - `tpa-sell-gate.md` / `wallet-profile-scoring.md` 的 Value 层要求逐位复刻 JS 动态语义（`DIV-M3-WALLET-002` 只豁免 typed 入口非数，不豁免对象键存在性）。
  - 影响：TPA 生产路径不调用 `mergeOfflineProfile`（`tpa-gate.js` 注释明确只引 `buildProfileFromTicks`），故不影响当前 TPA evaluate/实盘；但一旦按 spec §11 录制 `wallet-profile-scoring.json` 的 W1 `wallet-profile-builder-merge-001` fixture，将产生确定性 parity 失败。若 Lead 认为对象键省略可接受，则必须在 spec/divergence 中显式登记（目前无对应 divergence 条目），并保证 fixture 录制端按「undefined 键省略」归一化；否则应修实现。
- **修复建议**：
  - 在 `merge_offline_profile` 输出构建中去掉 `if !matches!(v, JsVal::Undefined)` 跳过（直接 push Undefined，让 `JsVal` 编码为 `$jsUndefined`）；或按 Lead 裁定登记 `DIV-M3-WALLET-*` 并在 fixture 协议中规范 undefined-key 归一化（二选一，不能保持“JS 有键、Rust 无键”且无登记）。
  - 补 `mergeOfflineProfile({}, {})` / 缺字段单测（目前 `wallet_units::builder_empty_and_merge_offline` 仅查值，未查键集合）。

---

## 6. 非阻塞遗留与精确化

1. **Date.parse 非法日历日期溢出（真实 JS 行为未复刻）**：`date_parse_ms("2025-02-29")` / `new Date("2025-02-29").getTime()` JS 返回 `1740787200000`（自动进到 2025-03-01），Rust `jstime.rs::date_parse_ms` 严格按 `days_in_month` 校验返回 `NaN`；`2025-04-31`、`2025-02-30T00:00:00Z`、`2025-04-31T00:00:00Z` 同样。若 fixture 的「非法串」采用这类语法合法但日历非法的字符串会失败；目前生产 DB `block_time` 为合法 timestamp、无 fixture 覆盖，列非阻塞边界；建议实现 V8 溢出（MakeDay 语义）或登记 DIV-M3-WALLET-003 扩展说明。另 `date_ms_of(-0.5)` 返回 `-0.0` 而 JS TimeClip 归一为 `+0`（`jstime.rs:236-246` 未在 trunc 后归一 0；单测 `assert_eq!(dm(-0.5),0.0)` 因 `-0.0==0.0` 通过而未检出），建议 trunc 后 `if t == 0.0 { 0.0 }` 并改用符号断言。`"Mon, 01 Jan 2026 00:00:00 GMT"` JS 可解析而 Rust NaN 属 DIV-M3-WALLET-003 已登记范围（预期差异）。
2. **`mergeOfflineProfile.firstSeenMs` 复合类型比较**：`js_lt` 仅对两侧同为 `JsVal::String` 走 UTF-16 字典序，数组/对象等复合值在 JS 关系比较中先 ToPrimitive 再按字符串比较；Rust 走 `js_to_number`（NaN→false）。例：`mergeOfflineProfile({firstSeenMs:'2'},{firstSeenMs:[1,2]})` JS 选 `[1,2]`，Rust 保留 `"2"`。生产/合法 fixture 的 `firstSeenMs` 为 number/null，列非阻塞；可在 `jsutil::js_lt` 或 minIgnoreNull 加复合 ToPrimitive 字符串分支。
3. **`score_profile` 字符串参数覆盖的 Value 强制**：`params.holdFlatScore = "1"` 时 JS 的 `totalBeforeCap` 发生数字+字符串拼接、最终 `totalBeforeCap.toFixed is not a function` 抛 TypeError；Rust `dim4=to_num(...)` 仍返回数字结果。类似 ll/tl 字符串计数在触发 cap 时可能与 JS 拼接语义不同（本轮随机数值例全匹配）。属 `DIV-M3-WALLET-002` 所述 Value 动态类型边界；生产 params 均为数值，非阻塞。
4. **wallet-profile-scoring 完整切片仍未闭合（非本 Gate 阻断，但该 spec Gate 需补）**：无 W6 `richer-cli::wallet_profiles` CLI 编排 / `GlobalTickCache`；无 `rust/fixtures/analysis/wallet-profile-scoring.json`（W1–W4 的 `*_fixture_parity`）；无 W5 `wallet-tpa-batch-metrics-001` / `_computeWalletProfile(collectBreakdown)` wrapper cache quirk 的专门 fixture；`ledger.json` 无 wallet 模块条目、`test-matrix.json` 两条 `wallet_profile_builder`/`wallet_scorer` 仍 `pending-triage`（spec §14.1 说明 Lead/PM 后补）；`divergence.json` 缺 `DIV-M3-WALLET-004`…`011` 登记（spec §14.19⑤ 需 Lead/PM 写入）。本轮 `wallet_units.rs` 仅 11 个单测，覆盖基本锚点，不替代 fixture parity。
5. **`badActionByHuman` 服务/适配层入口**：纯函数已支持 `Option<&HashSet<String>>`，但 `RealWalletScorer` 固定传 `None`，`TpaGateService` 无字段注入 `Some`；JS 现网模块级 `_badActionByHumanSet` 默认 null 且无调用方/无 tags 数据（spec §5.10.1.4），当前生产逐位等价；启用 tags 功能前需在 Tpa 服务/引擎适配层传同一快照。
6. **`TpaGateService` 缺 JS `_getClient()` 无条件句柄语义（DIV-M3-WALLET-006/W5）**：JS `_computeWalletProfilesBatch` 第一行无条件取 client；Rust 通过 `TickStore`/`TokenProfileRepo` Option 注入（缓存全命中时不取）；当前内存路径与 fixture 等价，但 W5 完整语义/测试（getter 抛错即使全命中亦失败）未建，建议 W5 落地时补 `get_client()` trait 语义。
7. **`tpa_gate_layer.rs` 仍是 TPA 子集占位**：仅实现 FP+TPA 行（AF/cheat/BP 空占位），本轮仅补范围注释；factor-checks 完整 `gate-layer` 落地前不可当通用决策核，M5 接入前必须替换（前次 N7 未变）。
8. **测试强度/重复实现小项**：
   - `FakeDb::query_token_profile_chunks` override 复刻了生产默认池的并行逻辑（为 JS 确定性 queryIndex），存在测试桩与生产实现漂移风险；生产默认池由 `PoolRepo` 单测直接覆盖，但 `preload_token_profiles` 集成走的是 FakeDb override。250-token 用例断言 cache size=250、maxActive=3、queryCount=3，未逐值断言 3 批查询结果载入的 category 内容。
   - DB fallback 用例 `tpa_gate_evaluate_db_fallback_sources` 只断言 `status/score>0/cache 写入`，未断言查询次数/批组成或严格期望分数（但已真实执行 DB trait 分支；evaluate 既有 13 ops 另有严格 expected）。
   - `preload_token_profiles` 中 `chunks.iter().zip(results.into_iter())` 对自定义 repo override 返回短 Vec 时会静默少处理尾部批次（默认 trait 与 FakeDb 均返回等长；仅防御性小项）。
   - `wallet_units` 仅 11 测，spec §13.1 建议的若干独立测试（如 `wallet_profile_builder_fixture_parity`、`wallet_scorer_default_params_exact`、`wallet_observable_actions_cases` 等）未落地为 fixture 对拍；本轮以自写差分补充验证。
   - `jstime_timeclip_and_date_ms` 对 `-0.5` 用 `assert_eq!(..., 0.0)` 无法区分 `-0.0`（见上述 #1）。

---

## 7. 放行条件（建议）

1. **修 B3-R**：对照 `sgl.judge` 的修法修 `m3-tpa-sell-harness.cjs:1278-1281` 与 `ops.rs::run_type_matrix:857-870`，重录 `sell-gate-layer.json`/`index.json`，使 `type_matrix_policy_override` 前 4 case 期望与正确 5 参 JS 一致；补一条 policy-only 的 `sgl.typeMatrix` 断言防回归，重跑 recorder `--self-check` 与 `fixtures_parity`。
2. **处理 B5**：让 `merge_offline_profile` 保留 JS 自有 undefined 键（输出 `$jsUndefined`），补齐键集合断言；或由 Lead 显式裁定「对象键省略」为可接受差异并登记 divergence/fixture 归一化规则。
3. 建议同轮补齐：`jstime` `-0.5→+0` 归一与测试符号断言；Date.parse 非法日历日期策略（实现或登记）；`richer-strategy` 的 `entryPremiseFailed`/`idleStall...` 字面量改引 core 常量；更新 divergent 004–011 与 ledger/test-matrix（若本 Gate 要对 wallet-profile-scoring spec 签字）。
4. 修正后复验：重跑 `cargo test -p richer-analysis --offline`、`-p richer-core --offline`、workspace、recorder `--self-check`、独立 JS 重放（含 `type_matrix_policy_override` 全 5 case 与 merge 缺字段用例）。

---

## 8. 验证范围声明

- 全部 Rust 构建/测试在 `git archive fc50c5c1 rust src config scripts test docs package.json` 解包快照 `/tmp/qa-m3-tpa-reverify-snap` 内完成（`CARGO_BUILD_JOBS=2`），未使用工作树未提交的并行会话改动。
- 独立验证脚本与临时探针位于 `/tmp/qa-m3-reverify-b3.cjs`、`/tmp/qa-m3-reverify-typematrix.cjs`、`/tmp/qa-m3-wallet-diff.cjs`、`/tmp/qa-m3-target-edges.cjs`、`/tmp/qa-m3-tpa-eval-diff.cjs` 与快照内临时 `examples/qa_probe.rs`（均非仓库文件，不入 git）。
- 仅创建本报告；未修改任何代码、spec、fixture、脚本；未 commit。

---

## 复验 2（commit `d2ac71ec`：B3-R / B5 闭合复验）

- 复验对象：commit `d2ac71ec`（`fix(richer-analysis): TPA reverify B3 typeMatrix binding + B5 merge undefined keys`，父 `1fd8dc67`）
- 隔离快照：`git archive d2ac71ec rust src config scripts test docs package.json` → `/tmp/qa-m3-tpa-reverify2-snap`（全部构建/测试/自检/独立 JS 对拍在快照内完成，未碰工作树）
- 方法：独立直接 JS 调用验证 `sgl.typeMatrix` 全 5 case 新期望（不经 harness）；harness/ops 全部 `judgeSellGateLayer` 调用点参数绑定审计；fixture 全量元数据/字节/sha/self-check；`mergeOfflineProfile` 键集合与 1620 例 JS↔Rust 差分探针；Date.parse/TimeClip 1128+12 例差分；`cargo test -p richer-analysis --offline`、`-p richer-core --offline`、`--workspace --offline`；JS 基线 6 单测；静态红线与依赖隔离；仅修改本报告，未改代码/spec/fixtures，未 commit。

### R2.1 最终结论

**复验 2 结论：PASS（本 Gate 可放行）**

初验的 2 项 blocking 均已闭合，且未引入新 blocking：
- **B3-R 已闭合**：`sgl.typeMatrix` 的 policyById-only 位置参数错绑已修，fixture `type_matrix_policy_override` 已重录为正确 5 参结果；独立 JS 5/5 case 逐字段一致；harness / ops 所有 `judgeSellGateLayer` 调用点已无同类错绑。
- **B5 已闭合**：`mergeOfflineProfile` 保留全部 29 个自有键（含 9 个 `$jsUndefined`），与 JS 输出逐键逐序一致；`mergeOfflineProfile({}, {})`、partial、字符串拼接等用例与 JS 完全一致。
- 附带修复（Date.parse 日历溢出、`date_ms_of(-0.5) -> +0`、`point_type.rs` 常量引用）均已独立差分验证，无回归。

### R2.2 B3-R 复验（`sgl.typeMatrix`）

- 代码修复核对：
  - `scripts/rust-parity/m3-tpa-sell-harness.cjs:1276-1285`：`activeById !== undefined` 优先传第 4 参；否则若 `policyById !== undefined` 显式 push `null` 作第 4 参；之后 push `policyById` 作第 5 参。
  - `rust/crates/richer-analysis/tests/support/ops.rs:857-871`：`activeById` 与 `policyById` 独立赋值（`active` 缺省 `Null`、`policy` 缺省 `Null`），不再将 policy 写入 active。
  - 新增回归测试 `sell_gate_layer_units.rs::judge_sell_gate_layer_typematrix_policy_only_b3r`（覆盖 case 0–4，断言 pointType/blocked/rule/summary/rows 的 activated/offBy），`sell_gate_layer_units` 由 10→11 测全过。
- 全调用点审计（无残留同类错绑）：
  - harness：`:970`（固定 3 参）、`:1207-1213`（`sgl.judge`）、`:1222-1228`（`sgl.judgeSummary`）、`:1279-1285`（`sgl.typeMatrix`）均符合 `judgeSellGateLayer(cfg, factors, leg, activeById, policyById)` 5 参位置语义。
  - ops.rs：`:618-633`（`sgl.judge`/`judgeSummary`）、`:857-871`（`sgl.typeMatrix`）已对齐；`:1680`（`engineInit`）经对象字段传 `policyById`、`:1745-1746`（`engineEvaluateScript`）为对象字段、`:3182`（不变量抽样）固定 `None,None`，均无位置错绑。
  - 全 fixture 扫描：`policyById` 存在且 `activeById` 缺失的 op 仅 `sgl.judge`（3）、`sgl.judgeSummary`（3）、`sgl.typeMatrix` cases 0–3、`tpaGate.engineInit`（非位置参数对象字段），前三类已逐一确认绑定正确。
- 独立直接 JS 验证（自写 `/tmp/qa-m3-reverify2-typematrix.cjs`，直接 require 快照 `src/trading-engine/core/sell-gate-layer.js`，按 `judgeSellGateLayer(cfg,factors,leg,activeById??null,policyById??null)` 调用并逐字段比较 rows/summary/pointType/rule/infoKeyCount）：

| case | 输入 | 独立 JS 结果 | 与新 expect 全字段一致 |
|---|---|---|---|
| 0 | policyById only `{high_cap:{famousHold:'skip'},'*':{recoveryHold:'skip'}}`, marketCap=20 | `pointType=high_cap, blocked=false, rule=null, summary={total:7,activated:2,hit:1,exempt:0,blocked:0}`；famous/recovery `offBy=["policy_skip"]` | 是 |
| 1 | policyById only `{'*':{famousHold:'skip'},high_cap:{famousHold:'active'}}`, marketCap=20 | `pointType=high_cap, blocked=true, rule=famous_hold, summary={total:7,activated:4,hit:1,exempt:0,blocked:1}` | 是 |
| 2 | policyById only `{'*':{stallQuietHold:{mode:'extend',extendIdleSec:120}}}`, marketCap=10 | `pointType=mid_cap, blocked=true, rule=famous_hold, summary={total:7,activated:3,hit:3,exempt:0,blocked:1}`；stall_quiet_hold activated=true | 是 |
| 3 | policyById only `{'*':{activityHold:{minActBnb30s:0.5,maxLossPct:20}}}`, marketCap=10 | `pointType=mid_cap, blocked=true, rule=famous_hold, summary={total:7,activated:3,hit:3,exempt:0,blocked:1}`；activity_hold activated=true | 是 |
| 4 | activeById only `{market_maker_loss:false,low_cap:true,normal:true}`, marketCap=20 | `pointType=high_cap, blocked=true, rule=famous_hold, summary={total:7,activated:4,hit:1,exempt:0,blocked:1}` | 是 |

- fixture 变更核对：
  - 相对 `fc50c5c1`，整个 `sell-gate-layer.json` 仅 `type_matrix_policy_override` 这 1 个 expectId 变化（输入未变）；5 case 中 4/5 期望变化（case 0–3），与上述正确 5 参 JS 结果一致；case 4 未变且一致；其余 320 个 op 期望全部逐字未变。
  - `tpa-conviction.json` / `tpa-gate.json` / `sell-side-analysis.json` 字节完全未变（同长度同 sha）。
  - `index.json`：`sell-gate-layer.json` bytes `1,280,241`、sha256 `e43531816a9c1f3732bc4d782a0880fc65228ffea92e51b22d5606b5d94ba4e3`；`totalBytes 2,598,306`；总 ops/expectIds 仍 811、jsOnly 6、fixtures 34。
  - 独立元数据校验（`/tmp/qa-m3-reverify2` 逻辑）：spec sha256、24 个 sourceSha256、5 文件 bytes/sha/index、811 expectIds、6 jsOnly 全部 0 fail；快照内 recorder `--self-check` exit 0：811 expectIds 全重放一致 + 5 产物与仓库逐字节相同 + 无路径泄漏。
  - 快照内 `fixtures_parity`：`tpa-conviction 153/153`、`tpa-gate 204/204`、`sell-gate-layer 321/321`、`sell-side-analysis 127/127 + 6 jsOnly`；TOTAL run=805 passed=805 failed=0 skipped_jsOnly=6。

### R2.3 B5 复验（`mergeOfflineProfile` 键集合 / undefined 编码）

- 代码核对：`rust/crates/richer-analysis/src/wallet/profile_builder.rs:523-529` 的 `push` 已去掉 `if !matches!(v, JsVal::Undefined)` 跳过，所有 29 个键按 JS 顺序写入（含 undefined 值）；`wallet_units.rs::builder_empty_and_merge_offline` 新增断言：`mergeOfflineProfile({}, {})` 对象 29 键、9 个指定键为 `{"$jsUndefined": true}`、`firstSeenMs/tier2Ratio=null`、`avgBnb=0`、`badAction=false`；partial offline 保留已有键且 `effectiveTokenCount` 为 `$jsUndefined`；共 29 键。
- 独立直接 JS↔Rust 复核（快照 example 探针）：
  - `mergeOfflineProfile({}, {})`：JS 29 键 / Rust 29 键；9 个 `$jsUndefined` 键（`rawTotal, tokenCount, effectiveTokenCount, buckets, dustRatio, lowRatio, lowTinyRatio, avgHoldSeconds, medianHoldSeconds`）完全一致；`JSON.stringify(enc(JS)) === JSON.stringify(Rust)` 为 **true**（键序也一致）。
  - 另 3 组用例（partial offline、present+missing 混合、字符串拼接 `'2'+'3'="23"`）均 `same=true`、29 键。
  - 1620 例 JS↔Rust 差分复跑：mismatch 由初验 71 例（其中 60 例 merge 键存在性）降至 **4 例**——2 例 `mergeOfflineProfile.firstSeenMs` 畸形复合类型（对象/数组与字符串混合，非生产形状）+ 2 例 JS 可解析的 legacy RFC 日期串（`Mon, 01 Jan 2026 00:00:00 GMT`，属 DIV-M3-WALLET-003 已登记不支持范围）；builder/observable/scorer/classifier/zhuang/pack/slice 全部无差异。

### R2.4 附带修复核对

- `jstime.rs`：`date_parse_ms` 取消 `days_in_month` 严格拒绝，改为 DD 01–31 + MakeDay 归一化（`days_from_civil(year,month,1)+(day-1)`），`day=00/32` 仍 NaN；`date_ms_of` 对 trunc 后 `0` 归一 `+0`（修复 `-0.5 -> -0.0`）。独立差分：1128 条日期串（年 0/1900/2000/2024/2025/2026/2100/9999 × 月 × 日 1/28/29/30/31 × 4 种时间/时区后缀 + 扩展年/非法日）对 JS `Date.parse` **0 mismatch**；12 个 `date_ms_of` 值（含 `-0.5/-0.0/1.9/-1.9/±TimeClip 边界/溢出日`）**0 mismatch**（符号亦为 +0）；`wallet_units.rs::jstime_timeclip_and_date_ms` 已补符号与溢出断言。
- `richer-strategy/src/strategy/point_type.rs:6,772`：`is_premise_fail_leg` 改用 `richer_core::wallet_profile::PREMISE_FAIL_FACTOR`，不再复制字面量；`pack.rs:321`/`validate.rs:37` 仅剩错误文案内的 `idleSec...` 文本（非逻辑常量，列非阻塞）。
- 没有新增 stub/兜底/吞错；改动文件仅 9 个（2 个 src、3 个 tests、1 个 strategy src、2 个 fixture + harness）。

### R2.5 回归测试 / 红线 / 依赖

- 快照 `cargo test -p richer-analysis --offline`：**70 passed / 0 failed / 0 ignored / 0 warning**（12 个 binary；sell_gate_layer_units 由 10→11，含新增 B3-R 回归测试；wallet_units 11 含 B5 与 jstime 新断言）；`fixtures_parity` 1 passed（805/805/6）。
- 快照 `cargo test -p richer-core --offline`：**135 passed / 0 failed / 1 ignored / 0 warning**（既有 `dump_fuzz_samples` ignored）。
- 快照 `cargo test --workspace --offline`：**679 passed / 0 failed / 3 ignored**（62 个测试 binary；3 ignored=既有 `m2_perf` 2 + `jsnum` 1）；exit 0。warning 共 29 行，全部来自父提交已引入的 `richer-collector` lib/tests（M4，unused/mut/unreachable 等）与 `richer-config/engine/web` manifest `unused dependency richer-core`；**d2ac71ec 改动范围（richer-analysis / richer-strategy / richer-core）0 warning**。
- 基线 JS 6 单测（快照内）：`wallet_profile_builder` 103/0、`wallet_scorer` 214/0、`tpa_gate` 29/0、`sell_gate_layer` 164/0、`factor_sell_filter` 242 断言、`sell_point_type_router` 107/0，全部 exit 0。
- 红线/依赖：`richer-analysis/src` + `richer-core/src/wallet_profile.rs` + `richer-strategy/src/strategy/point_type.rs` 无禁用项代码命中（仅 2 处注释 `Date.now()`）；`git diff d2ac71ec^ d2ac71ec -- '*.toml' rust/Cargo.lock` 为空（无新增依赖/停用依赖）；`src/`、`config/` 相对上一提交无改动。

### R2.6 仍存非阻塞遗留（不阻断本 Gate 放行）

1. `mergeOfflineProfile.firstSeenMs` 复合类型（对象/数组 vs 字符串）比较仍与 JS ToPrimitive 字典序不同（2/1620 畸形随机例；生产为 number/null）。
2. `Date.parse` legacy RFC 串（`Mon, 01 Jan 2026 00:00:00 GMT`）JS 可解析而 Rust NaN，属 DIV-M3-WALLET-003 已登记范围；`holdFlatScore` 为字符串覆盖时的 Value TypeError 边界未变（DIV-M3-WALLET-002 范畴；生产数值）。
3. `richer-strategy/src/strategy/{pack,validate}.rs` 错误文案中仍含 `idleSecSinceLastSubstantialTick` 字面量（仅文案/提示，非逻辑常量）。
4. wallet-profile-scoring 完整切片仍未建：W6 CLI / `GlobalTickCache`、`wallet-profile-scoring.json` fixture parity、W5 `wallet-tpa-batch-metrics` fixture、`ledger.json`/`test-matrix.json` wallet 条目、`divergence.json` DIV-M3-WALLET-004..011；`TpaGateService` 仍无 `bad_human` 快照注入与 `_getClient()` 无条件句柄语义；`tpa_gate_layer.rs` 仍为 TPA 子集占位；`FakeDb` 池 override 与测试强度小项同初验 §6。
5. `preload_token_profiles` 对自定义 repo 返回短 results Vec 仍会静默少处理尾部批（默认/FakeDb 均等长；防御性小项）。

**复验 2 最终裁定：PASS（B3-R、B5 关闭；无新增 blocking；非阻塞遗留见 R2.6，另开 wallet-profile-scoring Gate 跟踪）。**
