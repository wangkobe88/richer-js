# QA 独立验收报告：M3 factor-checks（FP183 / CF1 / AF3 / BPF3 / GL2）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：commit `27ceeeec`（`feat(rust-analysis): M3 factor-checks owner (FP183/AF3/gate-layer GL2) + owner consolidation (1946/1947 ops)`）
- 规格：`docs/rust-migration/specs/richer-analysis/factor-checks.md`（r3 QA PASS；sha256 `7c487073fff4709470bb0efc96bd5550307ad6885f281270eb4498ad9711b269`，快照内复算一致）
- 验证快照：`git archive 27ceeeec | tar -x -C /tmp/qa-m3-fc`（隔离快照；所有编译/测试/探针均在 `/tmp/qa-m3-fc`、`/tmp/qa-probe`、`/tmp/qa-m3-fc-target` 内执行；未碰主工作树代码）
- 固定证据：
  - `cargo test -p richer-analysis --offline`：**137 passed / 0 failed / 0 warning**（24 个 test binary/suite；`factor_fixtures_parity` 1946 run + 1 jsOnly，BP 654，TPA 805，cheat 567〔295+272〕+16 jsOnly）
  - `cargo test -p richer-core -p richer-strategy --offline`：**254 passed / 0 failed / 0 warning**
  - `cargo test --workspace --offline`：**118 suites / 905 passed / 0 failed / 3 ignored / exit 0**（8 条 warning 均为提交外既有：`richer-engine` 两个测试文件 unused import/mut、`richer-config`/`richer-web` manifest unused dep；`richer-analysis` 0 warning）
  - Recorder `--check`：`OK --check：11 files + index 字节一致（1947 ops / 1947 expectIds / 22021476 bytes）`
  - 独立 JS↔Rust 探针：**5081 cases / 5067 pass / 14 fail**；独立策略矩阵：**3538/3538 pass**；独立 80,660 矩阵全量重算：**0 差异**；独立 fixture 抽样回放：**1746/1746 pass**
- 结论：**FAIL**（2 项行为/文案阻断 + 1 项单源归属阻断；核心 119 门判据/评估/GL2 决策核/AF3 规则表在正常输入域与独立探针下高度一致）

---

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 单测/编译/告警/静态约束 | **PASS** | 137/137、254/254、workspace 905/905；目标 crate 0 warning；生产 src 无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unsafe`/`SystemTime`/`Date.now`/`.round()`；无新依赖、无 `richer-fa`、无 Jev/narrative/DB/network；仅 `registry.rs` 一处只读 `OnceLock` 缓存 |
| Recorder / fixtures 索引与基线一致性 | **PASS** | `--check` 字节一致；index `fileCount=11/fixtureCount=47/ops=1947/jsOnly=1`；11 文件 sha/bytes/count 自校 0 错；19 个 sourceSha 全匹配；5 目标 JS sha 与 spec 头一致；无路径泄漏；fixtures 提交 `409a23f9` 是 `27ceeeec` 祖先且本提交未改 fixture |
| FP 注册表/119 门/120 臂码/117/12/152/顺序/哈希/模板 | **PASS** | 独立 JS 运行时 + 源码解析 `onlyHits` + 6 条 spec 哈希全对；模板 119 行 label/category/clean-line 与 JS 一致；28 旧门 id 与 23 个具名旧导出在 JS 运行时均不存在（源码已无旧逻辑） |
| FP 119 门边界 / 45 自定义臂 / 6 个无 finite 臂 / eval 全流程 | **PASS（除 B1 famous -Infinity）** | 119/119 臂命中表（真实 JS 逐臂验证 reason=code）；枚举/豁免/快照统计/fuzz（1900+ 随机组合）、allow/add/exempt/prune/cheatClass、错误 TypeError 文案全部逐位一致；唯一不一致见 B1 |
| AF3 / act_judge / actFrontRoute / responders | **PASS** | 64 组合 route + truthiness/默认参数；28 LINES/判序/coop_dump/caps/burst/opts.lines fuzz 550+；responders 10 导出（ruleset 差集、observation、AF 包装、answerBp）全对；严格键序/Object.is 比较 0 差异 |
| GL2 决策核 / 80,660 矩阵 / 15 导出 | **PASS（正常输入域）** | 15 导出齐；29 policy→activation/usage/gateActivated 3538/3538；矩阵全量 80,660 投影/摘要字典/`sectionsDigestAll=22a9b2…` 独立重算 0 差；随机决策 fuzz 900+；边界 null/非法参数差异见非阻塞 N1–N3 |
| 保留三旧判据 | **PASS** | `judgeMaliciousDump/judgeCrashNumeric/judgeCrashForm` 边界+fuzz 120×3 全对；与 JS 同为 finite 守卫；非门链 |
| 服务接缝（cheat AF/CF） | **FAIL（B2）** | prebuilt null/undefined、pullErr、gateBuyPoint disabled/invalid/throw 均对；**prebuilt 缺 pull / pull=null 的 TypeError 文案与 errors 计数不符（B2）** |
| owner 收口 / 单源 / API | **FAIL（B3，轻微）** | `buy_point::{gate_layer,judges,responder}`、`cheat_service::af_compat` 已改纯 re-export，旧重复实现删除，无第二份判据；**但 5 个版本常量在 `factor_checks` 内重复定义，违反 spec §5.3「本 crate 不复制常量定义」（B3）**；`af_compat` 两函数返回类型变为 `Result`（N4） |
| M5 `gate_orchestrator` 端口可对接性 | **PASS（需薄适配器）** | `GateDecisionKernel`/`GateServices` 全部方法均可由 `factor_checks::gate_layer::*` + 两个 service 薄适配；生产 adapter 尚未落地（属 M5） |
| 验收边界 / 红线 | **PASS** | fpRetry 状态机在 `richer-core::fp_retry_tracker` + M5（spec §4.8 明定）；fixtures 未重录且与当前 JS 一致；jsOnly 真实 `$jsThrow` 显式计数；未改代码/spec/fixture；未 commit |

---

## 1. 编译、单测、静态约束与红线

| 检查 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-analysis --offline` | 137 passed / 0 failed / 0 warning | 24 个 suite 全绿；`factor_fixtures_parity` 44.9s 通过；jsOnly 唯一 `bad_row_big_buyer_dumping_string_lastSellSec` 显式断言 `$jsThrow`、计数 1；BP `buy_point_fixtures_parity` asserted 654/666-12；TPA `fixtures_parity` 805/851-6；cheat `cheat_fixtures_parity` 295 + 272 = 567 + 16 jsOnly |
| `cargo test -p richer-core -p richer-strategy --offline` | 254 passed / 0 failed / 0 warning | 含 `strategy_engine_spec`（E1 v1 纯解析合法用例）、`point_type_routing_spec`（gate0 权威）等全绿 |
| `cargo test --workspace --offline` | 905 passed / 0 failed / 3 ignored | exit 0；8 warning 均为提交外既有（`richer-engine` 测试 `m5_factor_adapter`/`m5_hard_exit`、`richer-config`/`richer-web` manifest）；非本次改动引入 |
| 生产 src 禁用项 | 0 命中 | 在 `richer-analysis/src`（含 `factor_checks/**`、`buy_point/{gate_layer,judges,responder}.rs`、`cheat_service/**`）grep `.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `unsafe` / `SystemTime` / `Date.now` / `.round()` 均无（仅注释出现 Date.now 字样） |
| 依赖/停用服务 | PASS | commit 未改任何 `Cargo.toml`/`Cargo.lock`；`richer-analysis` 仍仅依赖 `richer-core`、`richer-strategy`、serde/serde_json/indexmap，无 `richer-fa`、无 reqwest/tokio/chrono/rand；factor_checks 无 narrative/Jev/LLM/DB/network；Gate0/module_registry 未在 analysis 复制（仅注释引用） |
| holder concentration 单源 | PASS | 仅以 `richer_core::fa_shared_constants::judge_holder_concentration` 消费（`cheat_service/fa_projection.rs`），未在 factor_checks 重写 |
| 全局可变状态 | 可接受 | `factor_checks/registry.rs:19` 唯一 `OnceLock<HashSet>` 惰性只读常量集合（After init 不变；等价 JS module-level Set），无其它 static mut/cache |
| 红线（无 DB/网络/时钟、不删数据、不动主树） | PASS | 纯函数路径零 I/O；本报告为唯一新增文件；未 commit |

---

## 2. 独立探针设计与结果（不依赖研发 harness/fixtures）

工具（均位于 `/tmp/qa-probe`，独立实现，未 import `scripts/rust-parity/m3-factor-checks-harness.cjs`）：
- `driver.cjs`：直接 `require` 生产 JS（`factor-pre-buy-check.js` / `factor-responders.js` / `gate-layer.js` / `act-judge.js` / `CheatCheckService.js`），自写 fixture schema 编解码与严格比较器（对象**键序敏感**、数组序敏感、数字 `Object.is`〔NaN 相等、`-0` 区分〕、`undefined`/缺失/`null` 三分、`$jsThrow` 逐字）；同一输入交 `/tmp/qa-probe` Rust bin（直接调 `richer-analysis` 公开 API，非测试 ops）后逐字段比对。
- `policy_check.cjs`：29 pointType policy ×（resolve/usage/strip + 119 gate `gateActivated`）直接 JS↔Rust。
- `matrix_check.cjs`：从 `matrixSpec` 独立重建全部 80,660 组合，调真实 JS `decideGateLayer` 重算投影、摘要与 `sectionsDigestAll`，与 fixture 比对。
- `fixture_spotcheck.cjs`：用真实 JS 独立回放 fixture 中非 service/harness 专用 ops 的期望。

### 2.1 探针总表

| 探针 | 规模 | 结果 | 覆盖点 |
|---|---:|---|---|
| 注册表独立 dump | 24 项检查 | **全 pass** | `GATE_ARM_CODES` 119/120 码、`ACTIVATION_ONLY=117`、`CONFIRM_GATE_SKIP=12`、常规 3、`onlyHits` 117（源码解析）、`GATE_ROW_ORDER` 119（真实 clean gates）、9 类、152 映射、模板 119 id/label/category/line、6 条 spec hash、FP/FR/GL 导出数（357/10/15）、旧导出缺失 |
| `driver.cjs` JS↔Rust | 5081 cases | 5067 pass / 14 fail（根因 3 组，见 §3/§4） | 119 臂命中表；45 自定义臂+legacy+快照臂；6 无 finite 臂 NaN/±Inf/-0/字符串/布尔/null/缺失；famous 全分支（含 -Inf 命中差异 B1）；prior/dust/holderShrink 快照统计边界；retained judges 边界+fuzz；allow/add/exempt/prune/armClass/坏输入；responders 10 导出；act judge/stall/route 64+truthiness/opts.lines；GL 15 导出/decide/rows/section/summary/cheatInfo/bpPlan/fpEffective/stuffing；cheat service prebuilt/gateBuy/pullErr；fp fuzz 400+900、act fuzz 150+400、decide fuzz 300+600、judge fuzz 120×3 |
| 29 policy 独立探针 | 3538 checks | **3538 pass** | resolve/usage/strip 全 29；每 policy ×119 门 `gateActivated`（engine opts 语义）；激活门数逐类型与 spec §8 完全一致（2/14/15/6/13/28/35/10/5/20/3/6/1 等）；`strip` 实测 `mm_early_confirm` 35→32、`market_maker_regular_pit` 28→17 |
| 80,660 矩阵独立重算 | 80,660 | **0 差异** | 24 个样本全节 24/24；全量 tuple 逐字段、3 个字典（reasons 15/primary 13/statuses 244）、`sectionsDigestAll=22a9b2321d6bd8bd9d5879506044f30f0a9228ab829828455dd833ebb47576cb` 全部一致；组合去重 80,660 唯一且覆盖 `37×(4×12×5×9+4×1×1×5×1)` |
| Fixture 独立 JS 回放 | 1746 ops | **1746 pass** | `fp_arms_boundary` 910、`fp_activation_modes` 104、`fp_special_arms` 240、responders js.* 166+、`js_num_and_strings` 非 jsOnly、`registry_constants` callExport/full、`gate_layer` js.callExport+cheatCompact 部分（58 个 harness-service/policy/matrix/registry-probe ops 单独覆盖：矩阵/策略/注册表已各自验证） |
| Fixture 索引独立校验 | 11 文件 | **0 错** | sha/bytes/opCount/expectCount/fixtureIds 全对；总 1947/1947、47 ids；spec sha、19 sourceSha；路径泄漏 0；jsOnly map 唯一 |

严格比较器在以上所有通过项中同时验证了**对象键插入顺序**与数字逐位语义（Object.is）；无键序不一致。fixture parity 自带 `compare_json` 忽略键序且有 1e-9 浮点容差，因此本独立探针是其补充（见 N7）。

---

## 3. Blocking 项（最小反例 / 期望 / spec 依据）

### B1（行为错误）`judgeFamousDanger` 对 `-Infinity` 误加 finite 守卫，丢失 `fam_holding_thin/dumping`

- **位置**：`rust/crates/richer-analysis/src/factor_checks/arms.rs:1907`（`fin(&trace.prop("totalBuyBnb"))`）与 `:1937`（`fin(&trace.prop("chg30Pct"))`）。
- **JS 事实**（`src/market-analysis/factor-pre-buy-check.js` §2.5.1）：`trace.totalBuyBnb`/`trace.chg30Pct` 只做 `typeof === 'number'` 收集；判定为 `trace.totalBuyBnb !== null && trace.totalBuyBnb < 2` 与 `trace.chg30Pct !== null && trace.chg30Pct < -15`——**仅 null 守卫，无 `Number.isFinite`**；`-Infinity` 参与比较为 true。
- **最小反例 1（dumping）**：`judgeFamousDanger({buyDerived:{famousTraces:{wallets:['0xf'],groupBuyBnb:1,groupSellBnb:0.5},chg30Pct:-Infinity},cheatDerived:{totalBuyBnb:3}})`
  - JS：`{"hit":1,"branch":"fam_holding_dumping","reason":"fam_holding_dumping",...}`
  - Rust：`{"hit":0,"branch":"fam_clear","reason":null,...}`
- **最小反例 2（thin）**：同 snap 但 `chg30Pct:null`、`cheatDerived:{totalBuyBnb:-Infinity}`、`famousFollowBnb:null`
  - JS：`hit:1, branch/reason:"fam_holding_thin", trace.famousFollowBnb:null, trace.followExempt:false`
  - Rust：`hit:0, branch:"fam_clear"`，且缺 `famousFollowBnb`/`followExempt`
- **经 `evaluateFactorPreBuy` 的可观测后果**（fuzz 2 例复现）：同一 v4 snapshot 下 JS `pass:false, reason:"fam_holding_thin", arms:["fam_holding_thin"], fam_holding 行 hit/blocked:true`；Rust `pass:true, reason:null, arms:[]`，门行 hit/blocked false。
- **期望**：`trace.totalBuyBnb`/`chg30Pct` 判定按 JS 仅判「是否 number 且非 null」后比较（`-Infinity < 2` / `-Infinity < -15` 为 true；`+Infinity`/`NaN` 自然为 false）；thin 分支跟随豁免与 trace 扩展键与 JS 一致。
- **spec 依据**：§2.5.1（`trace.totalBuyBnb !== null && trace.totalBuyBnb < 2` / `trace.chg30Pct !== null && trace.chg30Pct < -15`）；§2.1.2 与 §14「非有限数按 IEEE-754 比较逐位复刻」；QA 预审 B9/Q7 同原则。
- **建议**：改用 `match trace.prop(k) { JsVal::Number(n) if ... }`（不要经 `fin`），并补 `single()` 两例（-Inf totalBuy / -Inf chg30）到 `fp_famous_danger_table`、`factor_checks_quirk_units.rs` 与 JS↔Rust 对拍。

### B2（服务错误文案/计数偏差）`_actFrontFactorFromPrebuilt` 缺 `pull` 或 `pull=null` 时 JS 抛 TypeError，Rust 误走 `no_cheat_derived`

- **位置**：`rust/crates/richer-analysis/src/cheat_service/mod.rs:188-200`（仅拦了 `prebuilt` 本身 null/undefined；随后 `let pull_v = prop(prebuilt,"pull"); let anchor_count = prop(&pull_v,"anchorTickCount")`，`prop` 对 nullish 返回 `Undefined`，`js_lt(Undefined, minTicks)` 为 false，继续到 `no_cheat_derived`）。
- **最小反例 A**：`CheatCheckService({enabled:true, settleDelayMs:0, minTicks:5}, factorMode:true)._actFrontFactorFromPrebuilt({})`
  - JS：`{"status":"fail","reason":"Cannot read properties of undefined (reading 'anchorTickCount')"}`；`stats.errors=1`, `actFrontRouted.fail_open=1`；warn 日志 `AF 因子链（统一门层）异常 | Cannot read properties of undefined (reading 'anchorTickCount')`
  - Rust：`{"status":"fail","reason":"no_cheat_derived"}`；`stats.errors=0`, `fail_open=1`
- **最小反例 B**：同上 `prebuilt={pull:null}` → JS `"Cannot read properties of null (reading 'anchorTickCount')"`，`errors=1`；Rust `no_cheat_derived`，`errors=0`。
- **期望**：`prebuilt` 非 nullish 但 `prebuilt.pull` 为 null/undefined 时，在读取 `anchorTickCount` 处产生对应 TypeError（`null` vs `undefined` 词面），由既有 catch 转 `{status:'fail', reason:<exact message>}`、`stats.errors++`、warn 前缀不变；与 `prebuilt=null/undefined`（现已正确报 reading 'pull'）同构。
- **spec 依据**：§3.5.4 step1 `const pull = prebuilt.pull; if (pull.anchorTickCount < this._minTicks)` + step5 catch `reason = e?.message || String(e)`；§10.5 `fr_service_factor_paths` 错误文案契约；§12.2「不得静默兜底」。
- **建议**：`pull_v` 为 `JsVal::Null/Undefined` 时返回 Err（`"Cannot read properties of {null|undefined} (reading 'anchorTickCount')"`）；补 fixture `prebuilt:{}`、`{pull:null}` 两条并纳入 parity/独立探针。注意 `pull` 为非 nullish 原语（数字/字符串/数组）时 JS 不抛（`undefined < min` false → `no_cheat_derived`），Rust 现行为已一致，勿一并改成抛。

### B3（单源归属）版本常量在 `factor_checks` 内重复定义，违反 spec §5.3/§12.1

- **位置**：
  - `rust/crates/richer-analysis/src/factor_checks/registry.rs:11`：`pub const FACTOR_PREBUY_VERSION: &str = "FP183";`
  - `rust/crates/richer-analysis/src/factor_checks/responders.rs:13-17`：`CHEAT_FACTOR_VERSION="CF1"`、`ACT_FRONT_FACTOR_VERSION="AF3"`、`BUY_POINT_FACTOR_VERSION="BPF3"`、`BUY_POINT_QUESTIONS_VERSION="BP69"`
  - 权威定义已存在：`rust/crates/richer-strategy/src/strategy/constants.rs:20-32`（`POINT_TYPE_VERSION/SELL_POINT_TYPE_VERSION/FACTOR_PREBUY_VERSION/CHEAT_FACTOR_VERSION/ACT_FRONT_FACTOR_VERSION/BUY_POINT_FACTOR_VERSION/CHEAT_QUESTIONS_VERSION/ACT_FRONT_QUESTIONS_VERSION/BUY_POINT_QUESTIONS_VERSION`）。
  - 现状：`factor_checks/mod.rs:58-60` 已从 strategy re-export 了 `ACT_FRONT_QUESTIONS_VERSION/CHEAT_QUESTIONS_VERSION/POINT_TYPE_VERSION`，但上述 5 个仍是本地字面量（同名遮蔽），形成双份常量。
- **期望**：`factor_checks` 的这 5 个常量改为 `pub use richer_strategy::strategy::constants::{...}`（或模块内直接 `use` 复用），不在 analysis 保留第二份字面量；补一条指针/等价测试。
- **spec 依据**：§5.3「版本常量权威=`richer-strategy::strategy::constants`（已有 FP183/CF1/AF3/BPF3/D3.81/AF1/BP69/PT333）；本 crate 不复制常量定义」；§12.1「版本常量引用 richer-strategy::strategy::constants（不重复定义）」。
- **影响**：当前值与 strategy 一致故无行为差异；但任一版本 bump 只改一处就会漂移，且 `af_compat`/`responders` 两处 `version` 来源可能分叉。严重度中低，但属明确验收条款。

---

## 4. 非阻塞遗留与观察（建议修改/文档补充，不单独阻塞）

| # | 项 | 事实 / 最小反例 | 建议 |
|---|---|---|---|
| N1 | `cheatGateInfo(null/undefined)` 宽容 | `GL.cheatGateInfo(null)` JS 抛 `TypeError: Cannot read properties of null (reading 'status')`；Rust `cheat_gate_info` 返回 `{status:undefined,grade:undefined,...}`。`decideGateLayer` 只在 `cheat` truthy 时调用，生产不可达 | 在 spec §4.4 明确输入契约，或 Rust 对 nullish 返回等价错误/在入口断言；至少纳入 quirk 文档 |
| N2 | `decideGateLayer({passLevels:null|0|{}})` | JS assessed BP 分支 `passLevels.includes` 抛 `TypeError: Cannot read properties of null (reading 'includes')` / `passLevels.includes is not a function`；Rust 无匹配 → 拒 `bp_gate_assessment`。spec §4.6 已声明「调用方不得传非数组」 | 保持 spec 契约或让 Rust 同抛；建议在 spec/单测锁定「非数组=调用方错误」 |
| N3 | `buildGateLayerSection({prep:{ok:true}})` 缺 `pull` | JS 读 `p.pull.anchorTickCount` 抛 `TypeError: Cannot read properties of undefined (reading 'anchorTickCount')`；Rust 输出 `snapshot.anchorTickCount: undefined`。spec §4.7 已注明「prep ok 必带 pull/容错」；`pull:{}`（有 pull 缺 anchor）双方均输出 undefined 已一致 | 明确 spec：pull 缺席为调用方错误；或 Rust 同抛 |
| N4 | `cheat_service::af_compat` 公开签名变更 | 旧 `judge_stall_burst_wave(&JsVal)->&'static str` / `judge_act_level(&JsVal,bool)->JsVal` → 新 re-export 返回 `Result<_, JsThrowError>`；workspace 无外部调用者，编译/测试全绿 | 记录为 owner 收口接口变化；若需保留旧签名可提供兼容包装 |
| N5 | DIV-M3-FC-001 描述窄于实际 JS 行为 | JS 只要 `dumpingBuyerLastSellSec != null` 且非 number（即使 `dumpingBuyerMaxBuyBnb` 缺失/非正/非有限）就在门行模板 `bd.lastSellSec.toFixed(1)` 抛 `TypeError: bd.lastSellSec.toFixed is not a function`（实测 4 组合）；fixture 用例 `maxBuy=2,lastSellSec="1"` 真实 `$jsThrow`、`jsOnly:true`、显式 1 条计数，无漏 | 把 divergence 描述放宽为「任意 non-null 非 number lastSellSec」；保持 jsOnly |
| N6 | spec「24 个旧函数导出」vs 实际 23 | JS 基线已无 retail_pvp/CD 四臂逻辑（`grep judgeRetailPvp` 等 0 命中）；`_test_factor_prebuy_check.cjs` A3 列 23 个、fixture `fp_legacy_exports_absent` 同 23 个且 live JS 全 `undefined`；28 旧门 id 全不在 `GATE_ARM_CODES`（fixture false 全对） | spec §0.1/§10.1 数字 24→23（或列出第 24 个名字）；确认不是漏迁 |
| N7 | 测试基础设施弱断言 | `tests/support/factor_checks_ops.rs::op_probe_exports` 的 `exportKeys/exportCount` 直接回显静态 `FP_EXPORT_KEYS`，`functions` 仅硬编码 4 个名字，未验证 Rust 实际导出面；fixture parity `compare_json` 忽略对象键序且浮点容差 1e-9（`jval`/`to_fixture_json` 经 serde_json Map 排序）；`factor_checks_units::gate_layer_resolution_usage_plan` 两处把 `actFront` 误写成 `actFrontGate`（断言仅查 fp/bp，仍绿）；famous 单测/table 缺 `-Infinity` 故未拦住 B1 | 键序/逐位断言可复用本报告严格比较器或增强 compare；修正测试键名；补 -Inf 单测；exportKeys 改为 Rust 实际公开面清单或明确其只是 JS oracle 锁 |
| N8 | 防御性默认分支 | `arms::eval_explicit_arm` 未知 code → `skip_arm()`；`gates::push_row` 未找到模板 id → 静默 return；当前 119/119 模板与全部显式臂均覆盖（119 臂命中表验证），无用户可达路径 | 可改为 `debug_assert!/unreachable`（非必须；不构成兜底掩盖问题） |
| N9 | workspace 既有 warning | 8 条（`m5_factor_adapter` unused import、`m5_hard_exit` unused mut、`richer-config`/`richer-web` manifest unused dep）均在本次提交未触碰的文件；目标 crate 0 warning | 归各自 owner 清理；非 factor-checks 阻塞 |
| N10 | 版本常量/激活逻辑复用面 | `resolveGateActivation` 复用 `richer_strategy::resolve_gate_activation`（与 JS 独立对拍 50 policy 全同，无第二实现）；`registry_policies` 用 T2 `gate_usage`，而 raw `gate_usage_val` 另写一份（供 null/原始形状），两处当前等价 | 可选：让 `registry_policies` 也走 `gate_usage_val(act.to_js_val())` 消除小双源；非必须 |
| N11 | 独立探针覆盖边界 | 58 个 harness 专用 fixture ops 未用独立 JS 回放：80,660 矩阵、29 policy、registry 探针已分别独立验证；cheat AF chain 7 ops/BP service 8+8+2 ops 仅经 fixture+parity（fixture 由真实 JS 录制且 `--check` 字节一致）；BP ops 属 buy-point owner | 如需更严格，可补 chain/BP service 独立 JS 回放；不改变 factor-checks 主体结论 |
| N12 | 极端合成输入 | `filter_arms_by_class`/`armAllow`/`armExempt` 对非字符串数组项做 `js_to_string` 后匹配；理论上 `new String('x')`/对象等合成输入与 JS Set identity 语义不同（生产数组均为字符串） | 如追求全输入逐位可改为保持 raw JsVal 比较；不阻塞 |

---

## 5. 源码审查要点（与独立探针互补）

1. **119 门/120 码/117 显式/3 常规/12 skip/9 类/152 映射/117 onlyHits**：`registry_generated.rs` 由 JS oracle fixture 生成，独立 runtime/源码解析比对逐项一致；`buildFactorGates` 行序与 clean JS 119 行逐行一致，无 trend 行；25 个直读行由同一 `tf_fin` 体系与臂函数阈值一致（fuzz+边界全过，未发现双源漂移）。
2. **45 自定义臂与快照统计**：`dev_unwound` 中间区间、`mm_dev_partial_sell` 互斥/eps、`mm_pure_pair_share` typical(5 键)/solo(4 键) 豁免与缺键不豁免、`mm_low_block_liquidity`/`mm_early_huge_block_buy`/`mm_small_bundle_share_high` 豁免、`hmct_sybil_cluster_thin` 三证据、`high_hold_launch_mcap_dump` 非正输入、`prior_buyers_gone` cut= tEnd-3/尘/ tok_missing/原样大小写钱包、`lastMinBuyStatsAll` 窗半开与 capped 不查、`dust_padded_crowd` 互补、`holderShrink` 峰并列/outlier/dust/tok/wallet 缺失、`burstContextBackgroundCold` null 抛错——独立探针全一致。
3. **错误文案/TypeError**：`evaluateFactorPreBuy(null/undefined/opts=null)` 双端消息逐字一致；`judgeCheatFactor(opts=null)`、`judgeActLevel(null/opts=null)`、`judgeStallBurstWave(null/opts=null)`、`judgeMaliciousDump(null/undefined)` 等一致；`judgeStallBurstWave`/`judgeActLevel` 参数求值顺序（`sbwBurst`→`lines`→derived）与 JS 一致。
4. **AF3 规则表**：28 `LINES` 键序/数值、`num` finite-only、证据门（仅 `spanSec/tickCount` trace）、7 步判序、`coop_dump` 直接返回与 3 个追加 trace 键、`near_decay` 不立即返回、dense 三反锚（color/bg）、`near_dead` 两腿、`sparse_dust` 覆盖、全窗背景 4 cap（`near_alive` 豁免非 force、`one_way_dead`/`sparse_four_legs`/`time_structure` force）、`burst_raised` 反锚、`opts.lines` `Object.assign` 语义——逐字与探针一致。
5. **GL2**：`resolveGateActivation` 键序 `fp,fpExempt,fpActiveArms,tpa,af,cheat,cheatRuleset,bp`；`gateUsage(null)` 五 true/ tpa false；`fpEffectivePass`/`gateLayerBpPlan` 全组合；`decideGateLayer` FP→TPA→AF→cheat→BP 链序、`faProjection`（仅 FP assessed 写，pass 也投影 `{blocked:0,reason:null}`，AF/cheat/BP 拒绝不撤销，skip/prep 失败/error 为 null）、`writeBpRow`/`t189SbwBurst`/`skipCheat`/`prep`、`compactCheatComputed` 仅 not_reached/skipped_by_act_front、行装配顺序/字段、`buildGateLayerSection` 键序、`summarizeGateLayer` hit:null 计数、`stuffingEqWallets` 三分支——独立矩阵/探针全一致。
6. **owner 收口**：`buy_point/gate_layer.rs`、`judges.rs`、`responder.rs` 均只剩 re-export，旧 1337/545/36 行实现已删；`cheat_service/af_compat.rs` 13 行纯 re-export；`cheat_service/judge_cheat_factor*` 委托 responders；`act_judge`/`act_front`/`gate_layer`/`retained_judges` 各仅一份实现（grep 唯一）。B3 的常量双份除外。
7. **M5 `gate_orchestrator` 对接**（`richer-engine::abstract::gate_orchestrator` 现有 trait）：
   - `resolve_activation`↔`resolve_activation_val`（同签名）；`gate_usage`↔`gate_usage_val`（同签名）；
   - `fp_effective_pass`/`bp_plan`/`build_section`/`decide` 的 trait 为拆分参数，Rust factor_checks 为单 `JsVal` input 对象——薄适配器组对象即可；`decide` 的 `BpError=JsThrowError` 映射 `String`；
   - `GateServices` 各方法与现有 `CheatCheckService`/`BuyPointCheckService` 可通过 Crate 内现有包装 trait（`CheatFactorGateService`/`CheatCheckService::evaluate_act_front`）与 `PrepareOpts::from_jsval` 适配（token `&str`→`JsVal`；BP `evaluate_factor_pre_buy`/`evaluate_factor_bp` 的 `Result` 转 fail 形状）。无签名不可对接项；生产 adapter 留待 M5。
8. **fpRetry 验收边界**：spec §4.8 明确重评资格/预算/200ms 间隔/30s 地平线状态机在 `richer-core::fp_retry_tracker` + 引擎 M5；核实 `richer-core/src/fp_retry_tracker.rs` 存在且 workspace 测试通过；factor_checks 纯核无时间/状态，未越界实现，符合 spec 边界。
9. **旧测试改动**：仅 `cheat_service_units.rs`/`support/cheat_service_ops.rs` 随 `PullTicksSource` 改 `Result<JsVal,String>`（`Ok(...)` 包装，断言未删未弱化）；其余为新增 `factor_checks_units.rs`(12 tests)/`factor_checks_quirk_units.rs`(7 tests)/`factor_fixtures_parity.rs` 与 support；测试实质，无 ignored/todo。
10. **验收边界事实**：
    - `module-registry` 纯解析与 Gate 0 仍唯一在 `richer-strategy`（commit 未改）；`strategy_engine_spec` E1 v1 合法用例全绿，T2 未破坏。
    - `retail_pvp`/CD 四臂/28 旧门/旧导出：基线 `093732b3` JS 源码即无这些函数/判据（`grep` 0、`_test_factor_prebuy_check` A1–A4 锁、fixture `fp_legacy_exports_absent` 28 门 false + 23 函数 undefined 且 live JS 复验）；**确为基线/Gate0 事实，不是漏迁**（spec 写「24 个」与实际 23 有 1 个数差，见 N6）。
    - `bad_row_big_buyer_dumping_string_lastSellSec`：fixture op 标 `jsOnly:true`，expect 为 `{"$jsThrow":{"name":"TypeError","message":"bd.lastSellSec.toFixed is not a function"}}`；`factor_fixtures_parity` 断言 skipped=1 且 id 精确匹配；属真实 JS `$jsThrow`、显式计数、非静默跳过。
    - cheat QA B4（AF compat 重复 owner）已被本提交收口（`af_compat` re-export + `judge_cheat_factor` 委托）；cheat B1–B3 所在 `cheat_snapshot/cheat_state_builder/cheat_grade` 本提交未触及，属 cheat-analysis 范围；workspace 905 绿。

---

## 6. 放行条件

1. 修复 **B1**：`judge_famous_danger` 对 `trace.totalBuyBnb`/`trace.chg30Pct` 去掉 finite 守卫，按 JS `!== null` + IEEE 比较；补 `-Infinity` 两例（thin via totalBuyBnb=-Inf、dumping via chg30Pct=-Inf）到单测与 fixture/独立对拍。
2. 修复 **B2**：`_actFrontFactorFromPrebuilt` 对 `prebuilt.pull` 为 null/undefined 产出 JS 同款 TypeError 文案（`reading 'anchorTickCount'`，错误词面区分 null/undefined），走既有 catch（`errors++`）+ 补 fixture/单测；保留非 nullish 原语 `pull` 的现有 `no_cheat_derived` 行为。
3. 修复 **B3**：`factor_checks` 的 5 个版本常量改为从 `richer_strategy::strategy::constants` re-export，删除本地字面量。
4. 非阻塞 N1–N12 可由 Lead 决定是否随本次一并处理（建议至少修 N7 的测试键名 typo/增补 -Inf 断言、N5 文案、N6 数字）。

修复上述三项后，建议做一次定向复验：B1/B2 最小反例 + 新增单测/fixture `--check` + `cargo test -p richer-analysis`；已通过的主体（119 门判据、AF3、GL2 矩阵、注册表、幂等与 owner 边界）无需重审。当前主体质量高：在 5081 独立 JS↔Rust 探针 + 3538 策略检查 + 80,660 矩阵重算 + 1746 fixture 回放中，正常输入域无其它差异。

---

**验收完成：2026-12-25（rm-qa 独立验证；隔离快照 `git archive 27ceeeec`；零 DB/零网络本地 Node+Rust 探针；未改代码/spec/fixtures，仅创建本报告，未 commit）**
