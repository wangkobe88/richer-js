# QA 独立验证报告：M3 买入点位分析（buy-point-analysis）实现

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-24
- 验证对象：commit `9a4c35c6b417675ec224aec2fff0be0a095bd7db`（`feat(richer-analysis): M3 buy-point-analysis 实现（27 blocks 469 ops 0 diff + cheat_snapshot prereq）`）
- 规格：`docs/rust-migration/specs/richer-analysis/buy-point-analysis.md` r2（sha256 `6d7bccb6c424753e0ec168d94c9ceba3c1a12999abd23fc9817793304ba04d97`，1089 行；commit `9bed7c23`，已核对为 `9a4c35c6` 祖先）
- fixtures：commit `b222adec`（22 文件 / 27 fixtures / 481 ops / 12 jsOnly / 6,653,850 bytes；已核对为 `9a4c35c6` 祖先；index `specSha256` 与 r2 一致）
- 方法：为避开工作树中并行会话未提交改动（TPA / M2 / M4 / T4g），用 `git archive 9a4c35c6 rust src config scripts docs/rust-migration/specs/richer-analysis` 导出隔离快照到 `/tmp/qa-m3-bp`，所有构建、单测、recorder、Node 重放与差分探针只在该快照及 `/tmp` 下独立探针工程执行；未修改仓库代码 / spec / fixtures，未触网/DB，未 commit。本报告为仓库内唯一新增文件。

## 结论摘要

| 项目 | 结果 | 摘要 |
|---|---|---|
| **总体判定** | **FAIL（复验 2 后）** | 首验 **B1 字符串/TypeError/V8 文案主体**与 **B3** 已闭合；B2 即时返回闭合但仍存异步收口缺陷（B5）；另发现 ±Infinity 累加 NaN 重置差异（B4）。详见 §7「复验 2」。 |
| `cargo test -p richer-analysis --offline` | PASS | 53 个测试函数全部通过（含 BP 469 ops、TPA 805 ops 两套 fixture parity）；crate 编译/测试 0 warning。 |
| `cargo test --workspace --offline` | PASS（4 条既有 manifest warning） | 9a4c35c6 快照全 workspace 0 failed；`richer-collector/config/engine/web` 共 4 条 `unused dependency richer-core` manifest warning，属其它 crate 既有问题，非本提交引入。 |
| 静态红线（生产 src） | PASS | 新增 `buy_point/*`、`cheat_snapshot.rs` 无 `unwrap(` / `expect(` / `panic!` / `unreachable!` / `SystemTime` / `Date.now` / `.round()` / `unsafe`；整 crate 仅两处既有注释提到 `Date.now`。无停用依赖。 |
| recorder `--check` | PASS | 22 文件 / 27 fixtures / 481 ops / 12 jsOnly 全部重算一致、字节不变、481 expectIds 重放一致；14 个 `sourceSha256` 0 差异。 |
| 独立 Node 重放（自写 runner） | PASS（469/469） | 不依赖研发 harness，自写 codec、fake DB、logger、CHIP oracle 与各 op 执行器：非 jsOnly 469 ops 逐位一致；12 个 jsOnly 全为 `legacy.gateBuyPoint` 并在测试中显式计数。 |
| Rust 侧独立差分（探针 + fuzz） | 部分 FAIL | 严格契约域 snapshot 600/600、mapper 200/200、pp 80/80、gateLayer bpPlan/rows 106/106 全过；非数值字符串 bnb/price 的 JS throw 语义与 V8 文案出现阻断级差异；另有若干越界类型/畸形输入差异。 |
| 基线 JS diff | PASS | `git diff 093732b3 9a4c35c6 -- <目标 JS 文件>` 为空；fixtures 记录的 14 个源文件 sha256 与快照一致。 |
| cheat_snapshot 前置 | 功能一致（非阻断项） | 独立回放 cheat 官方 snapshot fixtures 82/84 ops 全一致（另 2 op：38 常量值人工核对一致、routerEntryBoundary 未重放）；但缺 21 个导出常量、目录布局与 cheat spec §14.1 不同、且 Rust 测试未接 cheat fixtures。 |
| 跨 spec 边界 | 需协调（非阻断项） | `buy_point::gate_layer` 实现了 factor-checks owner 的完整决策核且直连 TPA 行 builder，未按 factor-checks spec 注入；目前无重复实现，但后续 cheat/factor-checks 切片若不收口会双写。 |

## 1. 测试与闸门证据

### 1.1 Cargo 测试（离线、隔离快照）

```text
cargo 1.100.1 / rustc 1.100.1
cargo test -p richer-analysis --offline
  Compiling ... richer-core / richer-strategy / richer-analysis
  Finished test profile in 9.55s（零 warning）
  buy_point_fixtures_parity: 1 passed（内部断言 run=469 / passed=469 / skipped_jsOnly=12）
  buy_point_mapper_units: 5 passed（内部断言 mapper+judges run=122）
  buy_point_snapshot_units: 3 passed（内部断言 snapshot.build run=138）
  buy_point_units: 9 passed
  cheat_snapshot_units: 2 passed
  fixtures_parity (TPA): 1 passed（内部断言 skipped_jsOnly=6；fixture 统计 811 ops - 6 = 805 runnable）
  sell_gate_layer_units 9 / sell_side_units 5 / tpa_conviction_units 6 / tpa_gate_units 8 / engine_contract_units 4
  test result: ok（合计 53 个测试函数，0 failed）
```

- TPA 计数核对：`rust/fixtures/analysis/tpa-sell/index.json` `stats.totalOps=811, totalJsOnly=6`（321+133+153+204=811）→ 805 runnable，与任务卡一致。注：`fixtures_parity.rs` 只断言 `total_skipped==6` 与 `failed==0`，未像 BP 那样断言 `total_run==805`（非阻断测试硬化项）。
- Workspace：`cargo test --workspace --offline` 全部 test binary `ok`、0 failed（含 M2/T4a–T4f/TPA/strategy）。仅出现 4 条 `unused dependency richer-core` manifest warning（`richer-collector`/`richer-config`/`richer-engine`/`richer-web`），不在本提交改动范围内；`richer-analysis` 自身零 warning。

### 1.2 静态红线扫描

```text
grep -rnE '\bunsafe\b|\.unwrap\(|\.expect\(|panic!|unreachable!|SystemTime|Date\.now|\.round\(\)' rust/crates/richer-analysis/src/
  engine_contract.rs:553  /// ... mirroring Date.now()).        （既有注释，非新文件）
  tpa_service.rs:401      /// trimWalletTicksBuffer(nowMs = Date.now()).（既有注释）
  新增 buy_point/* 与 cheat_snapshot.rs：0 命中
```

- 依赖：`richer-analysis/Cargo.toml` 仅 `richer-core` / `richer-strategy` / `serde` / `serde_json` / `indexmap`，无 Jev/DB/网络/停用依赖。
- 注：源码存在多处非 panicking 的 `unwrap_or`/`unwrap_or_default`，不触发 `unwrap(` 红线；其中 `service.rs:1277` 的 `decode_fixture(...).unwrap_or(JsVal::Null)` 是静默兜底，见 §4 非阻断项。

### 1.3 Recorder `--check` 与 metadata

- 命令：`node scripts/rust-parity/record-m3-buy-point-fixtures.cjs --check`（在 `/tmp/qa-m3-bp` 快照执行，spec 文件在场）。
- 结果：22 个 fixture 文件逐文件「重算一致 + 字节不变」；`index.json` 重算 `fixtures=27 ops=481 jsOnly=12 bytes=6653850`；自检 `481 expectIds 全部重放一致 + 字节不变 + 无路径泄漏`，退出码 0。
- 独立核对：`index.files` 22 项与磁盘 22 个 fixture 文件（另 1 个 index.json）一致；每文件 bytes/sha256/fixtureCount/opCount 与 `jsOnlyExpectIds` 均一致；`specSha256` 与 r2 实际 sha256 一致；14 个 `sourceSha256` 与快照文件一致。
- 12 个 jsOnly 全部为 `service_legacy_js_ref.json` 的 `legacy.*`（Lead 裁定旧链不迁）；`buy_point_fixtures_parity.rs` 显式断言 `total_skipped==12 && total_run==469 && total_passed==469`，无静默跳过。Rust 侧 `support/ops.rs` 未知 op 返回 `Err("harness: 未知 op")` 不会静默漏跑。

### 1.4 自写独立 Node 重放（不依赖研发 harness）

- 位置：`/tmp/qa-bp-independent/runner.cjs`（另写 codec、fake DB、日志捕获、CHIP_GATE_ENABLED=true 内存 oracle、所有非 legacy op 执行器；仅 `require` 9a4c35c6 快照的 `src/` 模块）。
- 结果：`checked=469, ok=469, bad=0, skippedJsOnly=12`。覆盖快照全部 138 build、mapper 87+projection、judges 35、participant-profile 36、service prepare/arbbot/evaluate 63、gateLayer 117、primitives 24、meta 1、manual-anchors 1。
- 与 Rust 结果互证：Rust fixture parity 也跑 469/469 通过；说明 fixture 期望确由 9a4c35c6 JS 源码产生，且 Rust 与 fixture 匹配。

### 1.5 独立 Rust 探针与差分 fuzz

在 `/tmp/qa-bp-probe` 建外部探针 crate（path 依赖快照内 `richer-analysis/richer-core/richer-strategy`），不修改快照代码：

| 探针 / 差分集 | 结果 |
|---|---|
| cheat `snapshot_zeroday_66.json` + `snapshot_micro_cases.json` 全部 snapshot.* ops | 82/84 通过（0 diff）；2 跳过：`snapshot.constants`（38 常量值人工核对 38/38 一致）、`snapshot.routerEntryBoundary`（未重放） |
| 严格契约域 snapshot fuzz（600 例随机 rows，bnb/price/tok 为数值/±Inf/NaN/null，允许坏 block_time/缺字段/重复 block；options 含 lower-case 注入 roster/arbBot） | 600/600 全过 |
| 首轮随机 fuzz（740 例，覆盖 mapper/pp/gateLayer/primitives/snapshot） | mapper 200/200、pp 80/80、gateLayer.bpPlan 51/51、gateLayer.rows 55/55 全过；`gateLayer.decide` 9 例失败全部落在畸形输入（`passLevels:null` 或 `activation:null/undefined`，JS 抛 TypeError、Rust 容缺）；primitives.bpTEndOf 4 例为 `dt` 为字符串 `"5"` 时 JS 原样返回字符串、Rust 转成数字；snapshot 失败见 B1 与 §4 |
| `deferWriteRow` 时序探针（见 B2） | JS 0ms 返回、82ms 后落库；Rust 80ms 返回且返回时已写 1 行 |
| `evaluateFactorPreBuy` 选项转发探针（见 B3） | Rust judge 收到原始 opts 全部 8 个键；未注入 judge 返回 `factor_prebuy_judge_unavailable` |

## 2. Blocking（阻断级）

### B1. 非数值字符串 `bnb_amount` / `price_bnb` 的 JS TypeError 语义未逐位复刻；V8 错误文案截断不一致

**spec 依据**
- `buy-point-analysis.md` §6.2（L1047）差分 fuzz 明确要求：「显式含不可解析 `block_time`……**NaN/±Infinity/非数值的 `bnb_amount`/`price_bnb`/`token_amount`/supply**」；§0.2 Lead 裁定 5：「JS quirk 默认逐位复刻」；§2.1 行字段表面类型虽然标 number，但既有 fixture `snapshot_fuzz.json::fuzz_nonfinite_numeric` 已包含字符串 `bnb_amount:"0.1"` / `token_amount:"1e6"`，且其 JS oracle 期望本身就是 `{$jsThrow:{name:"TypeError", message:"segSellBnbSum.toFixed is not a function"}}`，证明该域已进入验收。

**最小反例 1（`bnb_amount` 字符串）**
```js
// 输入（其余字段略，tokenMeta={}，options={famousRoster:null}）
rows = [{
  block_time:'2026-11-05T00:00:00Z', block_number:1, log_index:0, tx_hash:'0x1',
  trade_type:'sell', bnb_amount:'0.1', token_amount:1, price_bnb:1e-9,
  price_outlier:false, trader_address:'0xaa', sender_address:'0xaa', quote_token:null
}]
```
- JS `buildBuyPointSnapshot(rows, {}, {famousRoster:null})`：**throw `TypeError: sellBnb.toFixed is not a function`**（`BUY` 同形则 `buyBnb.toFixed is not a function`）。
- Rust `buy_point::snapshot::build_buy_point_snapshot(...)`：**返回 Ok 完整快照**（`cheatDerived.totalSellBnb="00.1"`，`buyDerived.totalVolumeBnb=0.1`，`totalSellBnb` 等按数值完成），**不抛错**。
- 原因定位：JS BP 派生多处直接 `x += t.bnb || 0` 后调用 `x.toFixed(...)`（如 `snapshot.rs:844-848` 的 `totalVolumeRaw += p_or_zero(...)` 用了数值化 `p_or_zero`，而 JS 会做字符串拼接）；`snapshot.rs:1731-1766` 的 `to_fixed_num(rel0_price,10)` 对字符串直接转数字，而 JS `rel[0].priceBnb.toFixed(10)` 对字符串抛 TypeError。

**最小反例 2（`price_bnb` 字符串）**
```js
// 同上单行，trade_type:'buy' 或 'sell'，bnb_amount:0.1，price_bnb:'1e-9'
```
- JS：**throw `TypeError: rel[0].priceBnb.toFixed is not a function`**。
- Rust：**返回 Ok 快照**。

**错误文案差异（V8 截断）**
- `cheat_snapshot.rs:1837` 把表达式名写死为 `"buyAmts[Math.floor((buyAmts.length - 1) / 2)]"`，`cheat_snapshot.rs:113-124` 生成 `"<name>.toFixed is not a function"`；Node 23/V8 对计算成员调用报错文案实际截短为：
  - JS：`buyAmts[Math.floor(...)].toFixed is not a function`
  - Rust：`buyAmts[Math.floor((buyAmts.length - 1) / 2)].toFixed is not a function`
- 该差异被 `fuzz_nonfinite_numeric` 提前在 `segSellBnbSum.toFixed` 抛出掩盖（fixture 未走到 `buyMedianBnb` 行）。

**影响**：对畸形/脏 DB 行（字符串数值）的行为与错误文案不逐位一致；`snapshot_fuzz` 只锁了一个抛错点，未覆盖其它抛错点与文案。
**最小修复**：在 BP snapshot 对应 JS `+expr.toFixed(...)` 调用点保留 JsVal 类型（非 number 时按 JS 规则抛出同文案 TypeError；`str_of` 字符串拼接按 JS 语义），并把 `buyAmts` 错误名改为 V8 截断文案；补 `snapshot_fuzz` 三例（单 sell 字符串 bnb、单 buy 字符串 price、触发 buyMedian 抛错的 token 字符串）及与 JS 对拍。（若 Lead 裁定「字符串数值不在契约内」，则须同步收窄 spec §6.2 并删除/改写现有 fixture 的 nonnumeric-string 期望，不能维持现状。）

### B2. `evaluateFactorBp` 的 `deferWriteRow` 被同步执行，违反「异步写、不阻塞门层判定」（LAT-11）

**spec 依据**
- §3.5.3 第 4 步（L717）：`opts.deferWriteRow===true` → `_writeRow(...).catch(warn 'BP 分析行落库失败（异步，不阻断门层判定）')`（LAT-11）；§4 Q-BP-21（L901）：「`deferWriteRow:true` 异步写失败只 warn」；§7.4（L1060）：「`deferWriteRow` 异步且不阻塞结果」。

**Rust 现状**（`rust/crates/richer-analysis/src/buy_point/service.rs:1075-1087`）
```rust
if matches!(prop(opts, "writeRow"), JsVal::Bool(true)) && self.persist {
    ...
    // JS `deferWriteRow:true` fires `_writeRow(...).catch(...)` fire-and-forget (LAT-11)...
    // There is no async executor in this crate; the write is executed inline...
    self.write_row(token, meta, pull, &obs, Some(&raw), context, snapshot, &JsVal::Null);
}
```
- `opts.deferWriteRow` **完全未被读取**；无论 true/false 均在返回前同步调用 `write_row`。
- `write_row` 也同步调用 `DbClient::insert_buy_point_analysis`（trait 为同步 fn）。

**最小反例 / 实测**
- JS（stub dbClient `insert` 延迟 80ms resolve）：
  ```text
  evaluate resolved at 0 ms  status assessed  rowsWritten 0
  insert completes at 82 ms
  after wait: rowsWritten 1
  ```
- Rust（stub `DbClient` insert `sleep(80ms)` 后 Ok）：
  ```text
  evaluate returned at 80ms  status=assessed  rows_written=1  write_failed=0
  ```
- 输出对象在「等待后台完成」后与 fixture 一致（`defer_writeRow_success/failed` 最终 stats/log/insert 均匹配），但**时序语义不等价**：JS 立即返回（返回瞬间 `stats.rowsWritten=0`，失败日志在后台到达）；Rust 会阻塞在 DB insert/失败日志上，若 DB 卡住则门层判定永远不返回，直接违背 LAT-11 live pass 路径不阻塞广播的设计目标，且调用方在 `evaluate_factor_bp` 返回后立刻读 `stats` 结果也与 JS 不同。

**建议**：在 `service`（或 M5 引擎适配层）提供显式异步/后台落库接缝（例如 `RowSink::spawn_insert` / 引擎侧 task），保持 `evaluate_factor_bp` 返回时零等待；若当前同步 crate 设计经 Lead 批准，则须在 spec/divergence 中登记并确保引擎层异步 offload，同时补「insert pending 时 evaluate 立即返回」测试。

### B3. `evaluateFactorPreBuy` 选项过滤未按 spec，且 prebuilt 接缝零测试、默认无 judge

**spec 依据**
- §3.5.4（L726–733）：「`evaluateFactorPreBuy` prebuilt 接缝（FP 判据归 factor-checks）」「参数透传：只有非空数组/true 才写选项；`armClass` 仅 `'cheat'`；`pruneInactiveArms` 仅 true；`trendFactors` 原样」；§7.6（L1062）验收要求 `evaluateFactorPreBuy` prebuilt 接缝与旧入口结论一致。

**Rust 现状**（`service.rs:1100-1220`）
- 实现 `evaluate_factor_pre_buy` 的 prebuilt 分支（取 `opts.prebuilt.ok===true` → `prebuilt.snapshot`）、disabled/invalid_token/factorNoted/factorAssessed/factorBlocked/factorErrors 基本形状；
- 但 **第 1194–1197 行把引擎原始 `opts` 整对象传给 judge**：
  ```rust
  let verdict = match self.prebuy_judge.as_mut() {
      Some(j) => j.judge(&snapshot, opts)?,
      None => return Err("factor_prebuy_judge_unavailable".to_string()),
  };
  ```
- 独立探针输出：
  ```text
  judge_seen_opts_keys=["prebuilt","armClass","armExempt","armAllow","armAdd","pruneInactiveArms","trendFactors","extra"]
  no_judge_result={"status":"error","reason":"factor_prebuy_judge_unavailable"}  factor_errors=1
  ```
  JS 等价调用（同输入 `armClass:'all', armExempt:[], armAllow:[], armAdd:[], pruneInactiveArms:false, trendFactors:{x:1}, extra:123`）只会向 `evaluateFactorPreBuyJudge` 传 `{trendFactors:{x:1}}`（其余键不写）。Rust 把 `prebuilt` 整快照、空数组、false、非白名单键都透传给了 judge。
- 额外偏差：
  1. 未配置 `prebuy_judge` 时返回 `status:'error', reason:'factor_prebuy_judge_unavailable'`（fail-open error），JS 无此分支；M5/策略层必须记得注入 judge，否则 FP 门永远 error fail-open（门形同虚设）。
  2. `verdict.pass` 用 `matches!(prop(&verdict,"pass"), JsVal::Bool(true))` 严格 `=== true`，JS 是 `if (!verdict.pass)` 真值判断；非 bool truthy（如 `1`）JS 视为通过，Rust 视为 blocked。
  3. 非 prebuilt 路径为简化实现（无 waitIdle/settle 等待、无 mem miss 后 `_pullTicksDb` 回落、无 `_loadCreateMeta`；`anchorTickCount` 缺失时 Rust 回落 rows.length，JS `_pullTicks` mem 返回保持 undefined→`undefined < minTicks` 越过预门），且 spec 本身把非 prebuilt 标为 JS 参考、统一门层只用 prebuilt；但 Rust 公开该路径且未标 deprecated/fail-fast。
- **测试缺口**：全仓库无任何 fixture op / 单测调用 `evaluate_factor_pre_buy`（`grep` 仅 service 定义与 `prebuy_judge: None` 初始化）；`buy_point_fixtures_parity` 469 ops 不含它。因此 `evaluate_factor_pre_buy` 的 prebuilt 接缝实际上未被验收。
- **建议**：构造仅含白名单键的 `optsJ` 传给 judge（逐字按 JS 条件展开）；`pass` 改 `verdict.pass` 真值语义；为 prebuilt 分支补 fixture/单测（含选项过滤 capture、judge error fail-open、disabled/invalid_token、判 verdict 形状 spread 覆盖 status）；非 prebuilt 路径要么删除/标 fail-fast，要么按 JS 补全并测试。

## 3. 非阻断遗留 / 风险与建议

| # | 项 | 证据/现状 | 建议 |
|---|---|---|---|
| N1 | `detectSwings(rel, thrPct)` 与 spec 措辞 | JS `function detectSwings(rel, thrPct)` 无默认参数；缺省 `thrPct=undefined` → 所有阈值比较 `NaN` 恒 false。Rust `primitives.rs:194-206` 以 `Option<f64>`，`None → f64::NAN`，行为与 JS 一致；fixture `primitives_swings.json::swings_default_thr` 已锁定 `{points:[],legs:[],lastDir:0,ext:...}`。spec §3.1 L345 写「`thrPct` 百分比（默认调用 `BP_SWING_THRESHOLD_PCT=20`）」易误读为函数默认参数。 | 实现/ fixture 正确，仅 spec 补注：「JS 无默认参数；仅内部模块调用显式传 20；缺省为 undefined→NaN 恒 false」。非阻断文档项。 |
| N2 | `cheat_snapshot.rs` 与 cheat-analysis spec 一致性与组织 | 功能上独立回放 cheat 官方 snapshot fixtures 82/84 通过（另 38 常量值 38/38 一致、routerEntryBoundary 未重放）；BP snapshot 输出含 `cheatDerived` 且 `prepareGateLayer` 锁 `cheatDerived == buildSnapshotFromRows().derived`，依赖合理。但：① `cheat_snapshot.rs` 只 `pub const` 2 个 router 常量，cheat spec §3.1 要求 21 个导出常量 + 38 常量表（当前其余 36 个私有），fixture `snapshot.constants` 未接入 Rust 测试；② 单文件 3991 行，cheat spec §14.1 建议 `cheat_snapshot/{mod,constants,model,wallets,activity,clusters,holdings,burst}.rs` 目录布局；③ `cheat_snapshot_units.rs` 只读 BP 的 snapshot fixtures，未跑 `rust/fixtures/analysis/cheat/snapshot_*.json`，且对文件缺失/expect 缺失用 `else { continue }` 静默跳过。 | M3 后续 cheat 实现必须**复用** `richer_analysis::cheat_snapshot`（本轮查无第二份实现，不构成当前重复）；建议把 cheat snapshot 官方 fixtures 接入 parity 测试、补齐 21 个导出常量（或由 Lead 明确调整 spec 导出面）、拆分/登记模块布局、去掉静默 `continue`。 |
| N3 | `gate_layer.rs` 与 factor-checks / TPA 边界 | `buy_point/gate_layer.rs`（1337 行）实现了完整 `gate-layer.js` 决策核（FP/TPA/AF/cheat/BP 全分支、cheatGateInfo/compactCheatComputed），而 factor-checks spec §1.0/§4/§14.1 把 gate-layer 归 `crate::gate_layer` 且要求 TPA 行 builder 注入（`buildGateLayerRows(..., tpa_row_builder)`）。当前 `gate_layer.rs:11` 直接 import、L612 直接调用 `crate::tpa_gate::build_tpa_gate_row_val`，未走注入；`resolveGateActivation`/`gateUsage` 已复用 `richer-strategy`。78 个 gateLayer fixture ops 全过，当前无重复实现。 | Lead/PM 在派发 factor-checks slice 前裁定归属（迁移到 `richer-analysis::gate_layer` 或改 spec owner）；按 factor-checks 契约加 TPA builder 注入缝，避免后续双写。 |
| N4 | famous roster `include_str!` 内嵌 | `cheat_snapshot.rs:297-312` 用 `include_str!("../../../../config/rosters/famous-copy-wallets.json")` 编译期嵌入；JS 为运行期 `require` 读文件（模块级缓存）；richer-fa M1 用动态 `RosterLoader`（文件/override/stub）。生产 `prepareGateLayer` 不传 `famousRoster`，因此 famous 族完全依赖该编译期快照；若部署后只更新 config 不改二进制，Rust 与 JS 名单不一致。快照文件当前 sha `7efe0942…ce2a`（51 钱包）与 fixture 一致；spec/台账未登记此运维/构建差异。 | 建议改用运行期文件/ `RosterProvider` 或由部署流程保证 rebuilding；至少在 spec/ledger 登记「famous 名单为构建期快照」的运维要求与文件 sha。 |
| N5 | `service.rs:1277` 静默兜底 | `participant_profile` 中 `let seg = decode_fixture(&seg_value).unwrap_or(JsVal::Null);`：解码失败会静默返回 null，不增 `ppErrors`、不记日志（违背「谨慎兜底」纪律与 fail-open 可观测要求）。 | 改为 `?` 进入 catch：`ppErrors++` + warn、返回 `{version,error}`。 |
| N6 | arbBot 预载去重/大小写与注入契约 | JS `_loadArbBotWallets` 用 `new Set().add` 去重且保留注入 Set 原大小写；Rust `load_arb_bot_wallets` 用 `Vec` `push` 未去重（DB PK 地址唯一，正常不触发；注入可重复）。`list_from_wallet_container`（`cheat_snapshot.rs:314-339`）对 injected roster/arbBot 列表统一 `to_lowercase`，JS harness 注入 `new Set(list)` 不改大小写：最小反例 `options.arbBotWallets={injected:['0xAA']}` + wallet `'0xaa'`：JS `arbBotHoldCircPct=0`，Rust `-200`（已在 fuzz `f_snap16` 复现；fixture 协议约定 injected lower，属契约边界）。 | 注入路径保序去重（Set 语义）且不改变大小写；或在 API/文档明确注入必须小写并测非法输入。 |
| N7 | 若干「越界类型」差异（契约外，仅记录） | ① `block_number` 为 NaN/字符串时 JS `sort` 比较器非传递（V8 TimSort）与 Rust `sort_by` 顺序不同（严格域 fuzz 600/600 过；spec 行类型 number\|null，fuzz 仅要求 block 重复/null）；② `bpTEndOf` 遇到 `dt:"5"` JS 原样返回字符串 `"5"`、Rust 转 number 5（tick dt 正常为 number/null）；③ `gateLayer.decide` 传 `passLevels:null` 或 `activation:null` 时 JS 抛 TypeError、Rust 容缺返回决策（spec 已说明调用方不得传非数组）。 | 若要扩大 fuzz 域需按这些 quirk 修实现或收窄/写明契约；当前不影响正常 DB 行与合法 policy/activation 调用。 |
| N8 | `prepareGateLayer` 延迟埋点缺失 | JS 调 `latencyTrace.markActive(token, 'settleStartAt/settleDoneAt/prepareDoneAt', Date.now())`；Rust 忽略（`_context` 未用），spec 注明可选 tracer。 | 若 M5 延迟观测需要该链路预留可选 tracer 接口；功能无影响。 |
| N9 | `WaitIdle` trait 布尔建模限制 | JS `waitIdle` 返回 Promise：resolve（即使值 false）即不 sleep，reject/挂起则由 race/timeout 分支；Rust trait `fn wait_idle(&mut self, token)->bool`（true=resolved，false=timeout）无法表达 reject/同步 throw；fixture harness 将 immediate/false 都映射 true，输出一致。 | 生产适配器需保证 resolve→true、reject/timeout→false（或改 Result/枚举）；补 reject/异常路径契约文档。 |
| N10 | 测试硬化项 | ① `fixtures_parity.rs`（TPA）未断言 `total_run==805`（仅断言 skipped=6/failed=0）；② `cheat_snapshot_units.rs` 文件/expect 缺失时 `continue`；③ `buy_point_units.rs` 的 forbidden 列表不含 `unsafe`（本轮独立扫描确认无 unsafe）；④ `buy-point_fixtures` 无 `evaluateFactorPreBuy` / `deferWriteRow` pending 时序用例。 | 补断言/用例，避免未来 fixture 改名或缩减导致静默少跑。 |

## 4. 关键项逐条核对表（任务清单）

| 任务要求 | 结果 | 证据 |
|---|---|---|
| 隔离快照 `git archive 9a4c35c6 rust src config` | 完成 | `/tmp/qa-m3-bp`；额外 archive `scripts`、`docs/rust-migration/specs/richer-analysis` 仅用于本地重放，均来自 9a4c35c6 |
| spec r2 sha `6d7bccb6…` | 一致 | 实际 sha256 `6d7bccb6c424…4d97`；commit `9bed7c23` 祖先校验 rc=0 |
| fixtures `b222adec` 27 blocks/481 ops | 一致 | commit 祖先 rc=0；index/stats/磁盘逐文件核对 0 差异 |
| `cargo test -p richer-analysis --offline`（BP 469+12、TPA 805+6、units） | PASS | 53 测试函数全绿；BP parity 断言 469/12；TPA fixtures 统计 805/6 且测试绿；crate 零 warning |
| workspace 回归 | PASS | 全 workspace 0 failed（M2/T4a-f/TPA/strategy 等）；4 条其它 crate manifest warning |
| 生产 src 禁词/停用依赖 | PASS | 新文件 0 命中；`richer-analysis` 无新增/停用依赖 |
| recorder `--check` 字节/metadata/jsOnly | PASS | 22 文件 27 fixtures 481 ops 12 jsOnly、6,653,850 bytes 重算一致、字节不变；sourceSha256 14/14 |
| 自写 Node runner 独立重放关键 blocks | PASS | 469/469；覆盖空快照、rowsA/146 anchors/投影、windows/dt NaN、dump/stuffing/phase/launch/famous/burst/launchDefer、service prepare/evaluate（full/stuffingOnly ±Inf/NaN/mapper_error/chain_error/writeFailed/persist=false/stats 28 键）、mapper 5 维/塞单/豁免/retained judges、participant_profile、manual_anchors_ref、CHIP true oracle |
| `cheat_snapshot.rs` 与 cheat spec 一致性/越界重复 | 功能一致，组织有缺口 | 独立 82/84 cheat snapshot fixture ops 0 diff；38 常量值一致；缺 21 导出常量/目录布局/测试接线（N2）；无第二份实现，BP 依赖合理 |
| `detectSwings thrPct` spec 差异 | 实现与 fixture 正确 | `None→NaN` 与 JS 无默认参一致；`swings_default_thr` 锁定；spec 措辞需补注（N1） |
| `deferWriteRow` 同步 vs JS 异步 | **FAIL（B2）** | 实测 JS 0ms 返回/82ms 落库，Rust 80ms 阻塞返回且 rows_written=1 |
| famous roster `include_str!` 运营差异 | 未登记（N4） | 编译期嵌入 vs JS 运行期/richer-fa 动态 loader；spec/ledger 无登记 |
| `evaluateFactorPreBuy` prebuilt 接缝 / 旧非 prebuilt | **FAIL（B3）** | 选项未过滤（8 键透传 vs JS 1 键）、无默认 judge、非 prebuilt 简化、零测试 |
| `gate_layer.rs` 与 factor-checks/TPA 边界/重复 | 边界未收口（N3） | 完整决策核落在 `buy_point::gate_layer`，直连 `build_tpa_gate_row_val`；78 ops 通过；尚无重复实现 |
| jsOnly 12 项显式计数/无静默 | PASS | fixture index + parity 测试断言 12；独立 runner 显式跳过同一 12；全为 legacy old chain |
| fixture 跳过是否掩盖生产差异 | 部分需硬化 | BP parity 无静默；cheat fixtures 未接、cheat_snapshot_units 有静默 continue、无 evaluateFactorPreBuy/defer 时序用例（N10 及 B1–B3） |
| 基线 JS diff 0 | PASS | `git diff 093732b3 9a4c35c6 -- <目标 JS>` 为空；sourceSha256 14/14 |

## 5. 复现入口（隔离快照）

```text
/tmp/qa-m3-bp/rust                         # 9a4c35c6 快照
  cargo test -p richer-analysis --offline
  cargo test --workspace --offline
/tmp/qa-m3-bp/scripts/rust-parity/record-m3-buy-point-fixtures.cjs --check
/tmp/qa-bp-independent/runner.cjs          # 自写独立 JS 重放（469/469，12 jsOnly skip）
/tmp/qa-bp-independent/fuzz_cases.cjs      # 首轮随机差分用例生成
/tmp/qa-bp-independent/fuzz_contract.cjs   # 严格契约域 fuzz（600/600）
/tmp/qa-bp-probe/                          # 独立 Rust 探针（cheat snapshot、通用 op 差分、defer/prebuy 时序/选项探针）
```

## 6. 最终判定

**FAIL（3 项 blocking：B1–B3）。**

- 主体质量良好：138 snapshot ops、87 mapper ops、117 gateLayer ops、63 service ops、35 judges、36 participant-profile、24 primitives 等 469 个非 legacy fixture ops 在 Rust 侧与 JS oracle 逐位一致；严格契约域 600 例随机 snapshot 差分 0 失败；crate 单测零 warning；静态红线干净；fixtures 字节/meta/source hash 全部可重算；workspace 无回归。
- 但按 spec 逐位 parity 与现行契约，**B1（非数值字符串字段 TypeError/错误文案）、B2（deferWriteRow 同步阻塞）、B3（evaluateFactorPreBuy 选项过滤/无测试/无默认 judge）** 必须修正并由 QA 复验；B1/B2 另需 Lead 明确是修实现还是修订 spec/登记 divergence（按现有 spec 文本应修实现）。非阻断项 N1–N10 建议同轮清理，尤其 N2/N3 涉及后续 cheat/factor-checks 切片的复用与单点归属，避免重复实现。

## 7. 复验 2（commit `d889285a`）

- 复验对象：`d889285a335a7dc3039928a713a87ed31177a91a`（`fix(richer-analysis): buy-point QA B1-B3`；parent `e8272e8a`；`9a4c35c6` 为其祖先，rc=0）。
- 隔离快照：`/tmp/qa-m3-bp2`（`git archive d889285a rust src config scripts docs/rust-migration/specs/richer-analysis`）。全部构建、测试、recorder、独立 Node/Rust 探针仅在 `/tmp` 快照与外部探针工程执行；未修改仓库代码 / spec / fixtures，未 commit。
- 基线与范围：spec 仍为 r2 sha256 `6d7bccb6c424753e0ec168d94c9ceba3c1a12999abd23fc9817793304ba04d97`（`git diff 9a4c35c6 d889285a -- docs/rust-migration/specs/richer-analysis` 为空）；目标 JS 与 roster `git diff 093732b3 d889285a -- src/market-analysis/{BuyPointCheckService,buy-point-snapshot,buy-point-result-mapper,participant-profile,cheat-snapshot,factor-pre-buy-check,factor-responders}.js src/trading-engine/core/gate-layer.js config/rosters/famous-copy-wallets.json` = 0 行。

### 7.1 复验结论

**FAIL（复验 2 后仍为 FAIL：2 项阻断 B4、B5）。**

| 首验阻断 | 复验 2 判定 | 摘要 |
|---|---|---|
| B1 非数值字符串 TypeError / V8 文案 | **主体闭合，但发现 B1 域残余 B4** | 单 SELL/BUY 字符串 `bnb_amount`、单字符串 `price_bnb`、`buyAmts[...]` 等 V8 截断文案均已与 JS 逐字一致；1820 例独立 fuzz 中 1819 例一致，1 例 `±Infinity` 累加触发 `map.get(...)||0` 的 NaN 重置差异（B4）。`v8_sort` 对非 undefined 的 NaN/字符串 comparator 排序 684/684 一致；undefined 元素为契约外差异（N11）。 |
| B2 `deferWriteRow` 同步阻塞 | **即时返回闭合；异步收口残余 B5** | `evaluate_factor_bp(deferWriteRow:true)` 返回时 `rowsWritten=0`、inserts=0、后台 flush/poll/失败日志/不重试/persist=false 基本成立；但注入执行器把任务完成后，`flush/shutdown/Drop` 不收集已完成的 poll 结果，完成结果（含失败日志/统计）被丢弃；默认 `QueuedDeferredWriter` 也无后台执行器（B5）。 |
| B3 `evaluateFactorPreBuy` | **闭合** | 选项白名单过滤、空数组/false 剔除、`trendFactors` truthy、`pass` truthy（1/'yes'）、`status` spread 覆盖、verdict null/undefined 抛错、judge throw fail-open、缺 judge fail-loud、非 prebuilt 全链路（含 mem 命中、DB tail/head 合并）均逐项对拍一致；唯一测试缺口 `fp_nonprebuilt_db_capped` 配置无效（N13，代码经 QA 独立验证正确）。 |

### 7.2 证据表

| 项目 | 结果 | 证据 |
|---|---|---|
| 回归单测（隔离快照） | PASS（0 failed / 0 warning） | `cd /tmp/qa-m3-bp2/rust && CARGO_BUILD_JOBS=2 cargo test -p richer-analysis -p richer-core -p richer-strategy --offline`：richer-analysis 12 个 test binary 共 74 个测试函数全绿；`m3_buy_point_fixtures_parity` 内部 `run=605 passed=605 failed=0 skipped_jsOnly=12`；TPA `m3_tpa_sell_fixtures_parity` 内部 `run=805 passed=805 failed=0 skipped_jsOnly=6`（并新增断言 total_run=805）；richer-core 135 passed + 1 ignored、richer-strategy 105 passed。 |
| workspace 编译/API 回归 | PASS（4 条既有 warning） | `cargo check --workspace --offline` RC=0；仅 `richer-collector/config/engine/web` 4 条既有 `unused dependency richer-core` manifest warning。全 workspace 无 `ServiceDeps`/`DeferredWriter` 等新 API 的使用方，无调用方破坏；本轮未重跑全 workspace tests（9a4c35c6 首验已全过）。 |
| fixtures 统计与 recorder | PASS | 磁盘 24 文件 / 123 fixtures / 617 ops / 12 jsOnly / 7,407,682 bytes；index `files=24`、逐文件 bytes/sha256/fixtureCount/opCount/jsOnly 零差异；`sourceSha256` 14/14 匹配；recorder `--check` RC=0，输出「617 expectIds 全部重放一致 + 字节不变 + 无路径泄漏」。新增 `snapshot_strings.json` 95 ops、`service_evaluate_factor_pre_buy.json` 28 ops 均由主 BP parity（605 ops）全量重放断言。 |
| 静态红线 / 依赖 | PASS | 修改生产文件（`service.rs`/`snapshot.rs`/`primitives.rs`/`cheat_snapshot.rs`/`v8_sort.rs`/`jsutil.rs`/`jstime.rs`/`lib.rs`）无 `unsafe`/`.unwrap(`/`.expect(`/`panic!`/`SystemTime`/`Instant::now`/`sort_unstable`；相对 parent 未改 `Cargo.toml`/依赖（无新增停用依赖）。 |
| 独立 JS↔Rust snapshot fuzz（自写 codec/runner + 外部 Rust 探针） | 1819/1820 PASS，1 FAIL（B4） | 1820 例：300 严格数值 + 1200 含字符串/NaN/±Infinity/缺失 + 80 深 weird（60–239 行）+ 120 深 strict + 20 定向 + 100 meta weird。单 SELL `bnb_amount:"0.1"` / 单 BUY `bnb_amount:"0.1"` / 单 `price_bnb:"1e-9"`（未知平台）三例 JS/Rust 均为同名同文案 `TypeError`（`sellBnb.toFixed`/`buyBnb.toFixed`/`rel[0].priceBnb.toFixed`）；失败例见 B4。 |
| `v8_sort` 与 V8 TimSort | 684/684 非 undefined PASS；undefined 39 例 FAIL（N11） | 1209 例直接对拍 `Array.prototype.sort`：primitive/对象字段，comparator 含 `a-b`、`b-a`、`<`/`>` 字典序，值含 NaN/±Infinity/-0/数字串/非数字串/null，长度 2..1000，含大量 tie/反向/非传递比较。过滤含 undefined 元素后 684/684 全一致；39 个失败全部数组含 undefined（与 V8 的 undefined 后置规则不一致，B1 目标 NaN/字符串 comparator 本身一致）。 |
| B2 异步 defer 探针 | 即时 PASS；收口 FAIL（B5） | 立即返回/rowsWritten=0/inserts=0/pending=1 PASS；`persist:false` 零 submit/零写/persistSkipped=0 PASS；失败日志/统计/无重试在 flush 路径 PASS。注入执行器已完成场景失败见 B5。 |
| B3 独立直接对拍（非 harness） | 12/12 PASS + 非 prebuilt 2 场景 PASS | 自建 JS `BuyPointCheckService`（module-cache stub judge）与 Rust `BuyPointCheckService`（FactorPreBuyJudge stub）：12 个 prebuilt 用例 result/seen judgeOpts/stats 全部一致（仅 QA 自写 logger 前缀空格差异）；非 prebuilt 直接对拍 25 行（tail 10+head 10，capped=true, anchor=10, 20 行）与 15 行（head/tail 重叠去重）均与 JS 逐字段一致。 |
| 首轮 N5/N6/N8 消化 | 已修 | N5 `participant_profile` 改为 `decode_fixture(...)?` 进 catch；N6 注入 roster/arbBot 保序去重且保留大小写（单测断言 `0xAA` 不匹配 `0xaa`）；N8 已加 `LatencyTracer` 并在 prepareGateLayer 记录 `settleStartAt/settleDoneAt/prepareDoneAt`。 |

### 7.3 Blocking（复验 2）

#### B4（阻断，B1 域残余）：`map.get(k) || 0` 的 NaN 重置语义未复刻——±Infinity 累加最小反例

**spec 依据**：`buy-point-analysis.md` §6.2 差分 fuzz 明确将「**NaN/±Infinity**/非数值的 `bnb_amount`」纳入验收；§0.2 裁定 5「JS quirk 默认逐位复刻」。

**最小反例（4 行，合法 `$jsNumber` 数值；其余字段齐全，`tokenMeta={}`、`options={}`）**
```js
const T0 = '2026-11-03T10:00:00Z';
rows = [
  { block_time: at(10), block_number: 1, log_index: 0, trade_type: 'buy',  bnb_amount: Infinity,  token_amount: 1000, price_bnb: 1e-9, ...wallet '0xaa' },
  { block_time: at(11), block_number: 2, log_index: 0, trade_type: 'sell', bnb_amount: -Infinity, token_amount: 1000, price_bnb: 1e-9, ...wallet '0xaa' },
  { block_time: at(12), block_number: 3, log_index: 0, trade_type: 'buy',  bnb_amount: 0.05,      token_amount: 1000, price_bnb: 1e-9, ...wallet '0xaa' },
  { block_time: at(40), block_number: 4, log_index: 0, trade_type: 'buy',  bnb_amount: 0.1,       token_amount: 1000, price_bnb: 1e-9, ...wallet '0xbb' },
]
```
- **JS** `buildBuyPointSnapshot(rows, {}, {})`：`ok=true`，`cheatDerived.nearPre10Wallets = 1`。
- **Rust** `build_buy_point_snapshot_checked`：`ok=true`，`cheatDerived.nearPre10Wallets = 0`（其它 1819 例一致）。
- **根因**：`src/market-analysis/cheat-snapshot.js:1224` 为 `_preBgBnb.set(t.wallet, (_preBgBnb.get(t.wallet) || 0) + (t.bnb || 0))`；累加为 `Infinity + (-Infinity) = NaN` 后，下一次 `NaN || 0` 归 0，再 `+0.05 = 0.05`（`>= 0.02` 计数 1）。`cheat_snapshot.rs:2003-2004` 取 `prev = pre_bg_bnb.get(&k).cloned().unwrap_or_else(jz)` 后 `js_add(&prev, &t.bnb_or_zero())`，NaN 永不自复位 → 计数 0。
- **范围**：同型 JS `map.get(...) || 0` 累加点在 `cheat-snapshot.js`/`buy-point-snapshot.js` 共 38 处（Rust 对应 `unwrap_or_else(jz)` / `unwrap_or(jz())` 多处）；字符串/普通数值不触发，但 NaN 值可传染后续累加。
- **修复方向**：Rust 取旧值时用 `js_or_zero(prev)`（对齐 `prev || 0`；同时覆盖 NaN/空串/null/falsy 归 0），并补 `±Infinity` 序列的 snapshot fixture 与 `nearPre10Wallets` 断言。

#### B5（阻断，B2 残余）：异步 `DeferredWriter` 的已完成 poll 结果在 `flush/shutdown/Drop` 丢失；默认队列无后台执行

**spec 依据**：`buy-point-analysis.md` §3.5.3 第 4 步（LAT-11，`deferWriteRow:true` 异步写、失败仅告警不回滚判定）、§4 Q-BP-21、§7.4「`deferWriteRow` 异步且不阻塞结果」；新增 `DeferredWriter` 文档自身承诺 `pending()`=已提交未收集结果数、`flush_deferred_writes()`=刷完所有 pending、`Drop` 刷 pending。

**最小反例（注入后台执行器模型：`submit` 立即完成并把 `Written` 结果放入 `poll` 队列；`drain` 只处理尚未完成任务）**
```text
after eval:  status=assessed analyzed=1 rows_written=0 pending=1 submitted=1 inserts=0   # 即时返回正确
after flush: returned=0 rows_written=0 pending=1 drained=1 polls=0 inserts=0             # flush 未收集已完成结果
after poll:  returned=1 rows_written=1 pending=0
caseB (不 poll 直接 Drop): drained=1 polls=0 outcomes_len=1 inserts=0 logs=[]             # 完成结果（含失败日志）丢弃
```
- Rust 实测输出（外部探针 `defer2`；`ImmediateWriter` 模拟后台线程已完成、结果待 `poll` 收集）：`flush_deferred_writes()` 仅调 `deferred.drain(...)`，从不调用 `deferred.poll()`；`shutdown()`/`Drop` 同样只 `flush`。完成但未收集的结果（成功依赖统计 `rowsWritten`、失败依赖 error log/`writeFailed`）在 `Drop` 后永久丢失。
- 现有单测 `service_deferred_writer_poll_drop_shutdown` 只覆盖「先 poll 再 drop / 仅默认队列 drop」，未覆盖「任务已完成但未 poll 即 flush/shutdown/drop」；`JournalWriter` 的 `drain` 也不返回已完成 outcomes，存在测试盲区。
- **附带设计问题**：默认 `QueuedDeferredWriter` 不是后台执行器——`poll()` 恒空，任务只能等显式 `flush` 或 `Drop` 才写；若 M5 引擎不注入执行器/不周期 poll，live 路径的 `deferWriteRow` 行会在长生命周期进程内无限滞留（与 JS 立即发起 `_writeRow` fire-and-forget 不等价）。文档虽注明「M5 可注入」，但当前 crate 默认行为会静默排队。
- **修复方向**：`flush_deferred_writes`/`shutdown`/`Drop` 先 `poll()` 收集已完成结果再 `drain()`（或明确 trait 契约要求 `drain` 返回全部已提交未收集结果，并补两种 writer 的单测）；默认路径提供真正的后台线程/异步执行器，或明确 fail-fast 要求注入 writer 并在 spec/变更说明登记；补成功/失败两种「completed-unpolled → flush/drop」断言。

### 7.4 非阻断遗留 / 新发现

| # | 项 | 证据/现状 | 建议 |
|---|---|---|---|
| N11 | `v8_sort` 的 undefined 语义与原始 row 元素的越界差异 | JS `Array.prototype.sort` 在调用 comparator 前把 `undefined` 移到末尾；`v8_sort_by` 仅按 caller `cmp` 处理。1209 例中 39 例（全部含 undefined）不一致，例：`["2","10",undefined,"1","NaN","NaN",-0]` sub_asc JS `[0,"1","2","10","NaN","NaN",undefined]` vs Rust `["2","10",undefined,"1","NaN","NaN",0]`。另 rows 数组元素为 `undefined`/`null` 时 JS `buildBuyPointSnapshot` 抛 `TypeError: Cannot read properties of undefined (reading 'block_time')`/`null (reading 'block_number')`，Rust 返回 Ok 快照。生产 DB 行不会含 undefined/null 元素，且非 undefined 的 NaN/字符串 comparator 684/684 一致。 | 在 `v8_sort_by` 包装层把 undefined 元素分离到末尾（对齐 V8 SortCompare 前置规则）或至少文档化「不含 undefined」；若需全面 parity，row 元素 null/undefined 应抛同文案 TypeError。 |
| N12 | `cheat_snapshot_units` 的 32 个 skip 仍无断言 | 复验输出 `cheat_snapshot snapshot.build parity: ran=201 failed=0 buyDerivedThrowSkipped=32`；这些用例在 `buy_point_fixtures_parity` 605 ops 中已全量覆盖（95 个 `snapshot_strings` ops 属主 parity），故非静默漏测，但单看 cheat 单测会误以为未测。 | 在 cheat 单测对 skipped 数量断言/留注释说明主 parity 覆盖，或改由调用完整 BP snapshot 断言。 |
| N13 | `fp_nonprebuilt_db_capped` fixture 配置无效（测试缺口） | 该 case 传 `config.pullLimit=3, headLimit=10`；JS/Rust 构造器对 pullLimit 的 min 为 10（`num(v,dflt,min)`），3 被丢弃回落 3000。fixture 实际 db 查询 `limit.n=3000`、5 行全尾段，`capped=false`——**capped tail+head 分支未被 fixture 执行**。QA 独立直接对拍（pullLimit=10/headLimit=10，25 行与 15 行）与 JS 均一致（anchorTickCount=10、capped=true、行数 20/15、去重/顺序一致）。 | 将 fixture 改为 `pullLimit:10, headLimit:10` 且 DB 行 ≥10（并包含 head/tail 重叠块），使该分支真正被断言。 |
| N14 | 首轮其余非阻断项状态 | N1（spec detectSwings 措辞）、N2（cheat 导出常量/官方 fixture 接线/布局）、N3（gate_layer 归属/TPA 注入）、N4（famous roster `include_str!` 构建期快照）、N7 部分越界、N9 `WaitIdle` bool 建模仍遗留；N5/N6/N8 已修，N10 中 TPA 已补 `total_run=805`、BP 主 parity 已补 605 断言。 | 按首轮建议收口；N5/N6/N8 可从待办移除。 |

### 7.5 复验 2 最终判定

**FAIL（2 项 blocking：B4、B5）。**

- 首验 B1 的字符串 TypeError/V8 文案、B3 的选项过滤/非 prebuilt/judge fail-loud 均已修复并取得独立对拍证据；回归测试、recorder、fixtures 字节、静态红线、workspace API 编译全部通过。
- 但 B1 域 fuzz 仍能稳定复现 `±Infinity` 累加时 JS `||0` NaN 复位 vs Rust 保留 NaN 的输出差异（`nearPre10Wallets` 1 vs 0，B4）；B2 新异步 API 在后台任务已完成但未 poll 时，`flush/shutdown/Drop` 丢弃结果与日志统计（B5），且默认 `QueuedDeferredWriter` 无后台落库。上述两项均给出最小复现与修复方向，需修复并复验后再判 PASS。
