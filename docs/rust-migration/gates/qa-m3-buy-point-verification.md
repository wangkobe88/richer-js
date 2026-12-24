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
| **总体判定** | **FAIL** | 主体实现与 469 个可重放 fixture ops 逐位一致、crate 测试全绿且零 warning；但仍有 **3 项阻断（B1–B3）**：非数值字符串字段的 JS TypeError 语义未逐位复刻（且有 V8 错误文案截断差异）、`deferWriteRow` 被同步执行阻塞、`evaluateFactorPreBuy` 选项过滤未按 spec 且零测试覆盖。 |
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
