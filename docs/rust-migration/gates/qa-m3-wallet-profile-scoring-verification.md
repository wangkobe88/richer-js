# QA 独立验收报告：M3 钱包画像与评分（`richer-analysis::wallet_*` / 离线画像 CLI）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：commit `f06d7c9b`（`feat(rust-analysis,rust-cli): M3 wallet-profile-scoring W6 CLI/GlobalTickCache + 417 ops fixtures`，父链含 `4407ac70` 等；后续 `24585387` 仅登记 `divergence.json`）
- 规格：`docs/rust-migration/specs/richer-analysis/wallet-profile-scoring.md`（r2 QA PASS；实测 sha256 `04a3c46301d53f8d83d2942e686e73f2120b200ef8b392a22bb5db0db4f138d0`，1397 行）
- Fixture：`rust/fixtures/analysis/wallet-profile-scoring.json`（sha256 `7bf527b1f009dec01a75d98e4f49e5cdde69c07af9c9a665d294e89dae4de289`，3,225,928 bytes；14 fixtures + 21 cliFixtures + 20 tickCacheFixtures；417 ops / 417 expectIds / 8 jsOnly）
- 验证快照：`git archive f06d7c9b | tar -x -C /tmp/qa-m3-wallet-snap`（此前 `rm -rf` 新建；全部 cargo 编译/测试/探针只在 `/tmp/qa-m3-wallet-snap` 与 `/tmp/qa-probe` 内执行，未碰主工作树代码/spec/fixtures，未 commit；本报告为唯一新增仓库文件）
- 说明：验证期间并行会话推进了工作树 HEAD（验收开始 `24585387`，结束 `b4187795`）；`divergence.json` 的 `DIV-M3-WALLET-004..011` 已按 `24585387` 单独核对；本报告结论只对应 `f06d7c9b` 快照。
- 方法：独立执行编译/全量测试、Recorder `--self-check`/`--check`、独立 Node 探针（直接 `require` 真实 JS 模块）、独立 Rust 探针（直接调用 `richer-analysis`/`richer-cli` 公开 API，不 import 研发 harness）、2,000 例独立随机 JS↔Rust 对拍、fixture 结构/元数据独立校验、源码逐项审查与静态禁用项扫描。

## 0. 结论摘要

**结论：FAIL（commit `f06d7c9b`）** — 主体编译/回归/fixture 对拍/W6 状态机均通过，但独立探针发现 **3 项 blocking**（均为 JS↔Rust 行为差异，且落在 spec 要求的 bit-exact / Value 层语义范围内）：

| 项目 | 结论 | 证据 |
|---|---|---|
| 编译 / 单测 / workspace / 告警 | PASS | `richer-analysis` + `richer-cli` 31 个二进制 **215 passed / 0 failed / 0 warning**；`richer-core` + `richer-strategy` **254 passed / 0 failed / 1 ignored / 0 warning**；workspace **1011 passed / 0 failed / 3 ignored / exit 0**（2 条 warning 均为 `richer-config` manifest 既有 unused dep，非本次 crate） |
| 生产 src 禁用项 / 依赖 / 停用服务 | PASS | 目标生产文件无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`unsafe`/`SystemTime`/`Date.now`/`.round()`（仅 CLI `println!/eprintln!` 输出）；无新外部包（`richer-cli` 仅加 workspace 内 `richer-analysis` + workspace 既有 `indexmap`，`Cargo.lock` 只增依赖边）；无 narrative/Jev/GMGN API/OPB 依赖 |
| JS 基线 / 旧测试 | PASS | 目标 13 文件相对 baseline `093732b3` 与 `HEAD` diff=0；`_test_wallet_profile_builder` 103/0、`_test_wallet_scorer` 214/0、`_test_tpa_gate` 29/0、`_test_daily_parse_summary` ALL PASS(26)；既有 Rust 测试改动仅为 `RealWalletScorer::default()` / `client_provider: None` 机械补字段，无断言弱化 |
| Recorder / fixture 元数据与独立校验 | PASS | `--self-check` 5.8s OK（14/417/21/20）；`--check` 3.3s OK，与盘上文件字节一致；`specSha256`、13 个 `sourceSha256`、`baselineCommit 093732b3` 全部匹配；独立结构校验 errs=0（无重复/缺 expect/孤儿 expect/路径泄漏）；8 个 jsOnly 在顶层 `jsOnlyExpectIds` 显式列出、parity 断言 `skipped==8`、对应 op 均保留 JS 实录期望 |
| 独立随机 JS↔Rust 对拍（W0-W5） | PASS（正常+数值/字符串/undefined/坏时间域） | 2,000 例（buildProfile/ll/tl/ga/merge/score/classify/zr/agg/zrr 各 200）：**1,963 值一致 + 37 双侧同文案报错，0 mismatch**（独立比较器：浮点 1e-9、NaN/-0/$jsUndefined 标记精确、错误文案逐字） |
| W0-W5 边界（明确要求项） | **FAIL（B1–B3）** | `computeZhuangRetail` 非可迭代静默返回空（B1）；Tier2 block NaN 未按 Set SameValueZero 命中（B2）；scorer ll/tl 与 classifier `_bucketTotal` 字符串 `+` 拼接未复刻，分值/桶翻转（B3） |
| W6 CLI / GlobalTickCache / bad_action_human | PASS（主路径+独立探针） | 21 CLI fixtures + 20 tickCache fixtures 全过；独立 Rust 探针通过 bucketOf/walletKey/Visitor/GlobalTickCache（MISS/FRESH/STALE/columnsTag 漂移/dbMax 抛错/dbNull columnsTag=null quirk/截断 gzip 损坏）/bad_action_human（1000/页×2、4 次重试 2s/4s/6s、TTL、失败保留旧集、in-flight 复位）；CLI 二进制 fail-loud 冒烟通过；残留见 N3–N5 |
| TPA 消费面（W5/W7 复用） | PASS（源码+fixture 回归） | 无条件 `get_client()`（缓存全命中仍调/抛错即失败）、`collectBreakdown` wrapper 缓存 quirk、batch/metrics/real-builder/align 均在位；`tpa_gate_units` 12、`tpa_gate` 旧 TPA fixture 回归全绿；O-3 `walletScore:null` 保持 fail-open |
| 验收边界 / 台账 / 红线 | PASS（有 PM/集成遗留） | `DIV-M3-WALLET-004..011` 与 spec §15 一致（`24585387`）；W6 真实 DB 网关按 trait 注入+fail-loud 占位（N5，需部署前接线）；fixture-index/ledger/test-matrix/README 仍为 WIP 旧状态（N7，PM 待更新）；未改代码/spec/fixture，未 commit |

## 1. 验证证据明细

### 1.1 编译与测试（全部在 `/tmp/qa-m3-wallet-snap/rust`，`CARGO_BUILD_JOBS=2 --offline`）

| 命令 | 结果 | 明细 |
|---|---|---|
| `cargo test -p richer-analysis -p richer-cli --offline` | exit 0，**215 passed / 0 failed / 0 warning** | 31 个测试二进制。`wallet_profile_scoring_parity` 2 tests（14 fixtures、`run=409 passed=409 failed=0 skipped_jsOnly=8`）；`wallet_spec_units` 20；`wallet_units` 11；`wallet_profile` 11；`m2_t8_cli` 16；`m2_t8_runner` 17；回归 `factor_checks_units` 13 / `factor_fixtures_parity` 1 / `sell_gate_layer_units` 11 / `fixtures_parity`（TPA）1 / `tpa_gate_units` 12 / `tpa_conviction_units` 6 / BP 25 / cheat 45 全绿 |
| `cargo test -p richer-core -p richer-strategy --offline` | exit 0，**254 passed / 0 failed / 1 ignored / 0 warning** | 15 个测试二进制（core 149 + 1 ignored，strategy 105） |
| `cargo test --workspace --offline` | exit 0，**1011 passed / 0 failed / 3 ignored**（115 binaries） | 2 条 warning 仅 `richer-config/Cargo.toml` 既有 `unused dependency richer-core`；`richer-analysis`/`richer-cli` 0 warning |
| 生产 src 静态禁用项 | 0 命中 | 扫描 `crates/richer-analysis/src/wallet/**`、`tpa_io.rs`、`tpa_service.rs`、`crates/richer-cli/src/wallet_profiles.rs`、`crates/richer-core/src/wallet_profile.rs`；仅 CLI 打印用 `println!/eprintln!`。测试文件的 `unwrap/SystemTime` 不计 |
| 依赖 | PASS | `richer-cli/Cargo.toml` 增 `richer-analysis = { path = "../richer-analysis" }` 与 `indexmap.workspace = true`（workspace 既有依赖）；diff 仅 `Cargo.lock` 中 `richer-cli` 依赖列表两行，无新外部 crate |
| JS 基线 | PASS | `git diff 093732b3..f06d7c9b --` 目标 13 文件为空；四份 JS 基线单测重跑 103/0、214/0、29/0、ALL PASS(26) |
| 旧 Rust 测试改动 | 合理无弱化 | `tpa_gate_units.rs`/`support/ops.rs`/`support/mod.rs` 仅补 `RealWalletScorer::default()`、`client_provider: None`、挂 `wallet_ops` 模块；无删断言/放宽比较 |

### 1.2 Recorder / Fixture

- `node scripts/rust-parity/record-m3-wallet-fixtures.cjs --self-check`（5.8s）：`self-check OK: 14 fixtures, 417 ops, 21 cli, 20 tickCache`；随后写出的 fixture 与主树 fixture sha256 完全相同（`7bf527b1…de289`）。
- `--check`（3.3s）：`--check OK`，全文件字节一致（含 21 个 CLI 子进程重录；注意 `--self-check` 本身不重跑 CLI fixtures，CLI 确定性由 `--check` 每次 `buildCliFixtures()` 重跑 21 个沙箱场景覆盖）。
- 元数据独立核对：`schemaVersion=1`、`baselineCommit=093732b3`（仓库存在 `093732b360a3…`）、`specSha256` 与规格文件一致、13 个 `sourceSha256` 全部匹配、`nodeVersion=v23.4.0`、`clock.tz=UTC/frozenNowMs=1760000000000`。
- fixture 独立结构校验：14/21/20 计数一致；417 op ids 唯一、与 `expectIds` 集合相等、每 op 有 expect、无孤儿 expect；8 个 jsOnly 均对应真实 op 且保留 JS 期望（`merge_frozen_jsOnly` / `merge_primitive_offline_jsOnly` / `merge_input_mutation_jsOnly` / `merge_ll_identity_{o,i,none}_jsOnly` / `export_frozen_flags_jsOnly` / `nanh_norm_legacy_rfc_jsOnly`）；无绝对路径泄漏。
- 说明：`jsOnly` 仅以顶层 `jsOnlyExpectIds` 标注（op 对象无 `jsOnly:true` 字段），parity 测试按该列表跳过并硬断言 `skipped==8`，属显式计数、非静默跳过。
- `jsOnly` 边界：`DIV-M3-WALLET-001`（mutate/frozen/primitive）、`003`（legacy RFC date）、`004`（frozen flags）、`007`（reference identity）均有真实 JS 实录期望，且 fixture `--check` 可复现。

### 1.3 独立探针（不依赖研发 harness）

- **独立随机对拍**：`/tmp/qa-probe/fuzz_gen.cjs` 用真实 JS 模块生成 2,000 输入（含 NaN/±Infinity/-0/null/undefined/字符串数字/坏 block_time/负时间/边界金额/随机 params 覆盖/随机 badHuman 快照），`/tmp/qa-probe/fuzz_rust.json` 由快照内临时 Rust 测试直接调用公开 API 生成；独立比较器结果：`total=2000, pass=1963, mismatch=0, bothErrSame=37, bothErrDiff=0, errOnlyJs=0, errOnlyRust=0`。
- **定向边界探针**（JS 真实模块 vs Rust 公开 API，逐项核对；详见 §2/§3）：
  - B1 `computeZhuangRetail({})` / `(42)` / `$jsSet`。
  - B2 Tier2 `block_number=NaN` 与 `violentCrashBlocks:[NaN]`。
  - B3 `lowLevelBadAction`/`tinyLevelBadAction` 字符串计数、`buckets` 字符串求和。
  - N1 `pack_profile(null)`、`is_sniper_like(null/undefined)`、`zhuang_dims(null)`、`trim(nowMs=NaN)`、`maybeRefresh(ttl=NaN)`、`setWalletTicksIndex` null 行。
  - N2 `buildProfileFromTicks`/observable 对 `$jsSet`/`$jsMap` ticks。
  - N9 `scoreProfile` 原型键 `strategy="toString"/"__proto__"/"constructor"`。
- **W6 独立探针**（临时 Rust 测试直接调 `GlobalTickCache` / `Visitor` / `BadActionHumanCache`，不通过研发 runner）：bucketOf（3 址）/walletKey/Visitor（NaN 时间过窗、outlier 跳过）；GlobalTickCache MISS→FRESH→columnsTag 漂移→dbMax 抛错保守 FRESH→dbMax=null 触发 MISS 且 meta `columnsTag:null` quirk→下次漂移重拉→坏 gzip 删 cache 并抛包装文案；截断合法 gzip（丢 trailer/CRC、meta size 同步修改）同样删 cache+包装错误；`BadActionHumanCache` 1000+1 分页、4 次重试 sleeps `[2000,4000,6000]`、loadedAt 更新、TTL 内不刷/过期刷、失败保留旧集 + 时钟退避 + in-flight 复位，全部通过。
- **CLI 二进制冒烟**：`richer build-wallet-profiles --threshold abc` → stderr `Error: --threshold 非法: abc`、exit 1；`--threshold 3 --dry-run` → 打印协议头/阶段1后 `build-wallet-profiles 失败: fetchTicksPageAfter(afterId=null): build-wallet-profiles: 真实 DB 网关未接线…`、exit 1（fail-loud 占位）。

## 2. Blocking 项（最小反例 / 期望 / spec 依据）

### B1. `compute_zhuang_retail` 对 truthy 非可迭代输入静默返回空结果（且不识别 `$jsSet`）

- **位置**：`rust/crates/richer-analysis/src/wallet/classifier.rs:218-240`（`let holders: Vec<JsVal> = match scored_holders { Array => ..., String => ..., _ => Vec::new() }`）；`tpa_adapter.rs:65-67` 固定传数组故 TPA 内不可见。
- **JS 事实**（`src/services/wallet-scorer.js` `computeZhuangRetail`）：`for (const h of (scoredHolders || []))`——
  - falsy（`null`/`undefined`/`0`/`""`/`false`/`NaN`）→ 空结果（与 spec §2.5 一致）；
  - 真可迭代：`Array`、`Set`、`Map`（迭代 entries 数组）、string、generator 等按 `for...of` 迭代；
  - **truthy 非可迭代**（`{}`、普通对象、数字 `42`、`true`）→ 抛 `TypeError: (scoredHolders || []) is not iterable`。
- **最小反例**：
  - `computeZhuangRetail({})`：JS `THROW TypeError: (scoredHolders || []) is not iterable`；Rust 返回全零对象 `{retailPct:0,…,holderCount:0,ratio:0,balance:1,…}`。
  - `computeZhuangRetail(42)`：同上。
  - `computeZhuangRetail(new Set([{floatPct:50,score:4,tokenCount:50}]))`：JS `{holderCount:1, neutralPct:100, neutralScore:4, neutralScoredCount:1, …}`；Rust 全零（`$jsSet` 编码被当成非数组/非字符串→空）。
- **期望**：非可迭代 truthy 输入返回错误 `(scoredHolders || []) is not iterable`（Value 层 jsOnly/`$jsThrow`）；可迭代输入至少支持 Array 与 `$jsSet`（及 string；Map 迭代项无 `floatPct` 自然跳过）；falsy 输入保持空结果。
- **spec 依据**：§0.7「纯函数对形状/类型错误按原文抛 TypeError/自定义 Error（不静默兜底）」；§5.13/§2.5 `scoredHolders || []`；§0.4 编码约定；§15 `DIV-M3-WALLET-008` 要求逐位。
- **连带问题**：`rich-analysis/tests/support/wallet_ops.rs:229-233` 的 `wallet.computeZhuangRetail` op 永远 `Ok(...)`，无法编码 `$jsThrow`，所以 fixture parity 结构上无法发现此差异；修复时须让 op 返回 `Result` 并补 fixture 反例（`{}` / `true` / `$jsSet`），同时 `compute_zhuang_retail` 签名改为 `Result` 或明确 typed 数组入口并登记 divergence。

### B2. Tier2 块号命中用 `strict_eq`（`NaN !== NaN`）而非 JS `Set` 的 SameValueZero

- **位置**：`rust/crates/richer-analysis/src/wallet/profile_builder.rs:406`：`let in_set = items.iter().any(|x| strict_eq(x, block));`。
- **JS 事实**（`wallet-profile-builder.js` L249-256 Tier2）：`vSet = new Set(prof.violentCrashBlocks); if (s.block != null && vSet.has(s.block) && s.bnb >= 0.6 && s.bnb < 2.0) tier2CrashBlockSellCount++`。JS `Set.has` 用 SameValueZero：`new Set([NaN]).has(NaN) === true`，`-0` 与 `+0` 互等。
- **最小反例**（fixture 可编码）：
  - ticks：`[{token_address:"A", trade_type:"sell", bnb_amount:0.7, block_time:1758500001000, block_number:{"$jsNumber":"NaN"}}]`
  - tokenProfiles：`new Map([["A",{category:"wash", firstTickTime:1758500000000, flashCrashPeriod:{peakTime:1758500000000,floorTime:1758500002000}, violentCrashBlocks:[{"$jsNumber":"NaN"}]}]])`
  - JS：`tier2CrashBlockSellCount:1, tier2Ratio:1`；Rust：`tier2CrashBlockSellCount:0, tier2Ratio:0`。
  -（对照：`-0` 块命中 `[0]` 双方已一致=1；字符串 `'555'` 与 `555` 双方均不命中。）
- **期望**：Set 成员判定采用 SameValueZero（`JsVal` 的 `PartialEq` 已实现 NaN==NaN、±0 相等，或专用 helper）；Tier2 计数按 JS 计入 NaN 块。
- **spec 依据**：§3.3.6「`vSet.has(s.block)`」「块号类型严格」；§8 Q5/DIV-M3-WALLET-008「NaN/Infinity/-0 传播与兜底逐位复刻」；§0.4。
- **修复建议**：仅把 Set 成员比较从 `strict_eq` 改为 SameValueZero（不要改普通 `===` 比较语义），并在 `wallet_spec_units` / fixture #12 补 NaN 块用例。

### B3. DIV-002 声明的 Value 层字符串动态类型未在 scorer ll/tl 与 classifier `_bucketTotal` 复刻（分值/桶翻转）

- **位置**：
  - `rust/crates/richer-analysis/src/wallet/scorer.rs:247-255`（`get_nested_count` 对每字段 `to_num`）、`:465-467`（`ll_early/ll_crash/ll_cand/ll_bad` 以 f64 加法）、`:501-503`（`tl_*` 同样）；
  - `rust/crates/richer-analysis/src/wallet/classifier.rs:29-52`（`bucket_total` 以 f64 求和，而非 JS `+` 链）。
- **JS 事实**：
  - `scoreV1`：`llEarly = (...early) || 0`、`llCand = llEarly + llCrash`、`llBad = (buy.bad||0) + (sell.bad||0)`（JS `+` 对字符串是拼接）；`tl` 同构。`_bucketTotal`：`((b.dust||0)+(b.tiny||0)+(b.small||0)+(b.medium||0)+(b.big||0)) || 1`（任一真值字符串触发拼接）。
- **最小反例 A（low-level cap 翻转）**：
  - `scoreProfile({totalBnb:80,avgBnb:4,buyCount:10,sellCount:10,effectiveTradeCount:60,largeTradeCount:10, lowLevelBadAction:{buy:{"0.6":{early:"5",bad:"5"}},sell:{"1":{crash:1,bad:"0"}}}})`
  - JS：`score=0.4`，`lowLevelCap={applied:true, llEff:0.9804, llCand:"51", llBad:"50", llEarly:"5", llCrash:1, ceiling:0.4}`（`"5"+1="51"`、`"5"+0="50"`，50/51≥0.95 → 压 0.4）；
  - Rust：`score=4.25`，`lowLevelCap={applied:false, llEff:null, llCand:null, …, ceiling:0.4}`（cand=6、bad=5、eff=0.833<0.95，不压）。
  - 同构 `tinyLevelBadAction`：`{buy:{"0.2":{early:"15",bad:"15"}},sell:{"0.2":{crash:1,bad:"0"}}}` → JS `score=0.433`，Rust `score=0.713`。
- **最小反例 B（筹码桶/分类翻转）**：
  - `classifyHolderDetail({tokenCount:50,rawTotal:10,buckets:{total:null,big:3,dust:"2"}})`
  - JS：`{bucket:"neutral", dims:{lowTiny:false,bigDom:false,rush:false}}`（求和 `"2"+0+0+0+0="2000"`，big 3/2000=0.0015≤0.3）；
  - Rust：`{bucket:"zhuang", dims:{lowTiny:false,bigDom:true,rush:false}, subtype:{dust:false,big:true}}`（sum=2，3/2=1.5>0.3）。
  - 该差异会经 `classifyHolder`/`zhuangSubtype`/`computeZhuangRetail` 改变持有人桶权重与分类结果。
- **期望**：按 JS 用 `JsVal`/`js_add`/`truthy_or_zero` 做 ll/tl 计数与 `bucket_total` 求和（保留字符串拼接、`||0` 与 `NaN` 行为）；或在 Lead 明确裁定「仅 typed 数值域」时删除/收窄 Value 入口并在 `divergence.json` 登记，而不是当前 Value API 上静默产生不同分值。
- **spec 依据**：§15 `DIV-M3-WALLET-002`「typed 入口只收数值，Value 入口（`JsValue`/`JsVal` + `jsutil::js_add`/`jsnum`）按 JS 动态类型与 `$jsThrow` 逐位复刻」；§0.2/§0.5；§5.7 ll/tl 代码；§5.12 `_bucketTotal`。
- **测试缺口**：fixture #12/Q5 覆盖了 `totalBnb`/`fallbackScore`/`merge`/`zhuanRatio` 的字符串，但未覆盖 ll/tl 计数与 `buckets.*` 字符串；随机对拍也未采样到该组合。补 3–4 条 op 即可锁死。

## 3. 非阻塞遗留与建议（不单独阻塞，但建议 Gate 前/后续收口）

| # | 项 | 事实 / 最小反例 | 建议 |
|---|---|---|---|
| N1 | Value/API 边界缺少 JS 型错误（隐藏兜底） | `TpaGateService::pack_profile(&JsVal::Null, …)` / `pack_profile_with_runtime(&Null, &{})` 返回 30 键零 profile；JS `_packProfile(null)` 抛 `TypeError: Cannot read properties of null (reading 'tokenCount')`（`tpa_service.rs:1021-1030,1127`，后者只守卫 runtime）。`is_sniper_like(null/undefined)` / `zhuang_dims(null)` Rust 返回 false/dims，JS 抛读 `tokenCount`/`lowTinyRatio`（`classifier.rs:62,83`，`classify_holder_detail` 入口有 `prop_throw` 故仅直调可达）。`set_wallet_ticks_index` 含 `null` 行 Rust 计入 noBlockTime 并跳过，JS 抛读 `block_time`（`tpa_service.rs:302-350`）。`trim_wallet_ticks_buffer(nowMs=NaN/Inf)` JS 在 `new Date(cutoffMs).toISOString()` 抛 RangeError，Rust `unwrap_or_else(|e| e)` 把 `"Invalid time value"` 当 iso 日志并返回 `Some`（`tpa_service.rs:480`）。 | 公开 `&JsVal` 入口补 `Null/Undefined` 检查并返回精确 TypeError；不要把缺字段静默归零；截窗非法时间改 `to_iso_string(...)?`；补对应单测（正常 TPA 路径不触发，非阻塞）。 |
| N2 | `ticks` 的非数组可迭代支持不完整 | `$jsSet`/`$jsMap`/generator 作为 ticks：JS `for...of` 迭代（Set 单 tick 正常计数；Map entries 全跳过→零结果）；Rust `build_profile_from_ticks`/`read_ticks_truthy`（`profile_builder.rs:99`、`observable.rs:35`）对非 Array/String 一律 `Err("ticks is not iterable")`。生产 ticks 恒 Array；spec §2.5 仅要求非可迭代抛错。 | 若 Value 层承诺通用 JS 语义，支持 Array/`$jsSet`/`$jsMap`/string 并仅对其余抛错；否则在 API/spec 注明 ticks 仅 Array/string。 |
| N3 | CLI FRESH 缓存读损坏日志流：Rust stdout vs JS stderr | JS `GlobalTickCache` 默认 logger `error: console.error`（`tick-data-cache.js:84-86,227`），CLI 用默认 logger → `[GlobalTickCache] FRESH 读失败(...) → 删缓存...` 走 **stderr**；Rust `stream_only` 把该行 `push_log` 入同一日志缓冲（`wallet_profiles.rs:504`），`run_cli_subcommand` 全量 `println!` 到 **stdout**（`:1331`）。20 个 tickCache fixtures 只校验日志字符串前缀/级别（测试侧按前缀补 `error:`），21 个 CLI fixtures 未覆盖损坏 FRESH；`parse.js` 协议行不受影响但流语义不同。 | `LogBuf` 携带 level，error 级走 `eprintln!`；补一条 CLI 沙箱损缓存 fixture 锁 stdout/stderr。 |
| N4 | CLI stage2 spill 写错误吞错 + 缺 `onPageGap`/`drainBuckets` | Rust `let _ = bucket_writers[b].write_all(...)`（`wallet_profiles.rs:1116-1117`）忽略写错误；JS 每桶监听 `error` 记录 `spillErr`，`onPageGap: drainBuckets` 在页尾检查并抛 `spill 桶写入失败: ...`（`build-wallet-profiles.cjs:240-282`）。Rust stage2 `for_each_tick(..., None, ...)` 未传 gap 回调，规格 §7.3 的背压/fail-loud 只在最终 `flush()` 体现；GzipWriter 内部 4MB 限流与同步 BufWriter 缓冲使内存有界，但瞬时/部分写失败可能静默丢行。 | `write_all` 改成 `map_err(...)?` 或记录 `spill_err`；如需逐字对齐，实现每页尾健康检查（同步写天然背压，可说明差异）。 |
| N5 | W6 真实 DB 网关未接线（`UnavailableGateway`） | `richer build-wallet-profiles` 在首个 ticks 查询即 fail-loud exit 1；符合 M2 backtest `BACKTEST_DB_UNAVAILABLE` / M4 真实 adapter 后置先例，spec §7.3/§12.1 采用 trait 注入且 fixture 全程零 DB；但 spec §12.1 也写「DB/fs/clock 由 richer-cli/engine/M5 实现」，CLI 现无法实际执行离线构建，且 `rich-supabase` 已有 PostgREST 基础件未接。 | 作为明确集成边界记录；在 182 日更 step4 切换/部署前必须补真实 Supabase TickGateway/TokenProfile/Writer 实现与集成测试；同时在 spec/ledger 标注待接线项。 |
| N6 | TPA `client_provider: None` 与 `build_profile_from_ticks(repo=None, cachedOnly=false)` 静默放行 | `TpaGateService::get_client` 对 `None` 返回 `Ok(())`（`tpa_service.rs:288-291`）；`build_profile_from_ticks` 在 `repo=None` 且缓存缺 token 时静默写 null（`:1300-1330`），而 `compute_wallet_profiles_batch` 同场景显式 Err `DB token_profiles repo unavailable (memory path)`。M5 若漏注入 provider/repo，直调 `_buildProfileFromTicks` 会静默丢失 token 分类（bad_action 全 0），掩盖接线问题。 | 区分显式 `InMemoryClient` 与缺失 provider；或缓存 miss 且无 repo 时 fail-loud（与批量路径一致）；补显式错误测试。 |
| N7 | PM 台账 / fixture-index / test-matrix / README 仍为 WIP 旧状态 | `ledger.json` 的 `analysis_wallet_profile_scoring.recorded=false/qaPass=false`，fixture 备注仍「untracked WIP」；`fixture-index.json.pendingWipFixtures` 写「untracked/expectCount 409/jsOnly 1」且未纳入 smallFixtures；README 与 `test-matrix.json` 仍写 wallet WIP、`wallet_profile_builder`/`wallet_scorer` 为 `pending-triage`（无 rustEquivalent/parityFixture）。实际 fixture 已入库 3.1MB、417 ops、8 jsOnly（409 runnable）；PM 需决定 3.1MB 文档列 smallFixtures 还是大 fixture/路径策略并登记 sha/bytes/opCount。另 spec 头「tpa-sell 资产为并行未跟踪」与 §15 尾「仅 001/002/003 需写 divergence.json」已过时（004..011 已登记 `24585387`）。 | Lead/PM 在 Gate 3 前同步：ledger 条目（recorded/qaPass/report/commit）、fixture-index（smallFixtures 或 large 策略 + sha/bytes/14 fixtures/417 ops/8 jsOnly）、test-matrix 两条映射、README 状态、spec 三处措辞。 |
| N8 | `scoreProfile` 原型链 `strategy` 键差异 | JS `STRATEGIES` 普通对象：`strategy:"toString"` 返回 `"[object Undefined]"`（调用 `Object.prototype.toString`），`"constructor"` 返回 profile 对象，`"__proto__"` 抛 `TypeError: fn is not a function`；Rust `score_profile`（`scorer.rs:840-866`）对所有非 `"v1"` 抛 `Error: [WalletScorer] unknown strategy: …`。生产仅 `v1`；属 `DIV-M3-001` 同型原型键边界。 | 在 spec/DIV 表登记（或只接受 own key 并记录为已接受差异）；不需要复刻 `Object.prototype` 调用。 |
| N9 | `bad_action_human` 适配层细节 | JS loader 成功/重试各打日志；失败文案为 PostgREST error 对象；Rust 返回 `Err(String)`、成功无日志（CLI/引擎未接 logger），`maybe_refresh` 失败也不 warn。分页最后一行 id 非有限时 Rust 回落 0.0（JS 保留原值），地址非字符串时 Rust `str_of` 把 `null` 记作 `"null"`（JS Set 存 `null`）。均为畸形 DB 行边界。 | 适配层接入 logger；非数值 id 保留/报错；地址仅收字符串。 |
| N10 | CLI stage4 桶整文件读入内存 | `wallet_profiles.rs:1186-1195` 对每桶 `fs::read` 整文件 + `lines: Vec<String>` 再解析，JS 用 readline 流式逐行；单桶过大时内存峰值高于 JS（64 桶边界仍在，但无流式保证）。 | 用 BufReader 流式读行（与 JS 等价），顺带避免为 observer 长期保留整个桶行数组。 |

## 4. 验收边界与说明

1. **W6 真实 DB 网关**：按 trait 注入实现，二进制 `UnavailableGateway` 对四接口全部返回明确错误（fail-loud），CLI 冒烟确认 exit 1；与 M2/M4 同类集成边界一致。**但这不是可部署态**：spec §7 的离线画像 CLI 实际读 `wss_price_ticks`/`token_profiles`、写 `wallet_offline_profiles`，§12.1 把 DB trait 实现归 `richer-cli`；在 182 日更 step4 或任何真实画像构建运行前必须接线真实 PostgREST 适配器（`richer-supabase` 已有 request/transport 基础）并补集成测试。本轮不将其单独判 blocking（与既有 M2/M4 验收口径一致），但列为 Gate 前必须确认的部署边界。
2. **DIV-M3-WALLET-004..011**：核对 `24585387`（仅 `divergence.json` +56 行）。004（frozen 常量 jsOnly）、005（wrapper 缓存 quirk bit-exact）、006（无条件 get_client bit-exact）、007（merge LL 不对称/身份 jsOnly）、008（NaN/Inf/-0 bit-exact）、009（CLI quirks bit-exact）、010（Clock 注入）、011（显式 bad_human 快照）与 spec §15 表一致；001/002/003 早已登记。B2/B3 当前实现未达到 008/002 的 bit-exact 承诺，修复后需复核这些 divergence 条目无需变更。
3. **fixture 大小/索引**：`wallet-profile-scoring.json` 3.1MB 已随 `f06d7c9b` 入库，PM 需按 N7 完成 fixture-index/smallFixtures（或大 fixture 策略）、ledger、test-matrix、README 更新；当前 `pendingWipFixtures`/`recorded:false` 与实际不符。
4. **红线**：全部编译/测试/探针在 `/tmp` 隔离快照和 `/tmp/qa-probe`；`--self-check` 在快照内重写 fixture 后 sha256 与主树一致；未改任何仓库代码/spec/fixture，未 commit；零 DB/网络访问（除本地 Node 模块 require）；本报告为唯一新增文件。
5. **放行条件**：修复 B1（非可迭代/`$jsSet` + op 能传错误）、B2（Tier2 SameValueZero）、B3（ll/tl 与 `_bucketTotal` JS 动态类型；或由 Lead 书面裁定收窄 Value 层并登记 divergence 后改 API/测试）；其余 N 项建议在对应 Gate/部署前收口。修复后建议重跑 `cargo test -p richer-analysis -p richer-cli --offline`、workspace、Recorder `--check` 与本报告 B1–B3 最小反例回归。
