# QA 独立验证报告：M3 作弊盘检测分析（cheat-analysis）

- 验证人：rm-qa（独立验证）
- 日期：2026-12-25
- 首验对象：commit `544d99eb`（`feat(richer-analysis): M3 cheat-analysis implementation + buy-point QA B4/B5 fixes`）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；spec `docs/rust-migration/specs/richer-analysis/cheat-analysis.md` r3（sha256 `172b9b7daf5633e0926b8277f9dfedb3706d68d4db844efdd503f717ba643603`，1190 行，QA 预审 PASS）
- 首验环境：`git archive 544d99eb` 导出隔离快照 `/private/tmp/qa-m3-cheat-544d99eb`；所有编译/测试/cargo target 在 `/private/tmp`（`CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-target`，`CARGO_BUILD_JOBS=2`，`--offline`）；JS 物化只读使用现有 `node_modules`；独立探针程序位于 `/private/tmp/qa-cheat-probe` 与 `/private/tmp/qa-m3-cheat-target/release/qa-cheat-probe`、`svc_probe`；未改动工作树代码/spec/fixtures，未 commit（仅创建本报告）。
- 首验结论：**FAIL（存在 2 项行为差异阻断项 + 1 项 JS quirk 隐藏兜底阻断项 + 1 项跨 owner 重复实现/归属冲突阻断项）**
- 复验 2 对象：commit `b02e7bd0`（父 `27ceeeec` factor-checks owner 收口），隔离快照 `/private/tmp/qa-m3-cheat-b02e7bd0`；cargo target `/private/tmp/qa-m3-cheat-b02-target`、探针 target `/private/tmp/qa-m3-cheat-b02-target-probe`；独立探针 `/private/tmp/qa-cheat-probe-b02`；同样只改本报告、未 commit。
- 复验 2 结论：**FAIL（仅 1 项阻断项 B5：B4 收口遗留 owner 单一真相源重复常量；B1、B2 已闭合，B3 主路径已闭合，B4 三主件已闭合；另有 2 个非阻塞 state quirk 反例与文档/台账未同步）——详见 §7。**
- 复验 3 对象：commit `0ae868f2`（`fix(rust-analysis): factor-checks QA B1-B3 (-Inf famous guard, actFront pull TypeError, constants owner)`，父 `64ebb057`；含 B5 常量 owner 收口），隔离快照 `/private/tmp/qa-m3-cheat-0ae868f2`；cargo target `/private/tmp/qa-m3-cheat-b02-target`；只读审查 + 定向/全量 `richer-analysis` 测试；只改本报告、未 commit。
- 复验 3 结论：**FAIL（B5 未完全闭合：版本常量本地字面量已清除，`types.rs:30` / `responders.rs:13` 统一从 `richer_strategy::strategy::constants` 再导出，`version_js`/`version_key_str` 与 owner 一致；但 `cheat_service/types.rs:32` 仍本地重复定义 `factor_model`，JS/Rust owner 为 `factor_responders`/`factor_checks::responders::factor_model`，且新增源码锁未覆盖它）——详见 §8。**
- 复验 4 对象：commit `6d2a5129`（`fix(rust-analysis): cheat B5 factor_model re-export from factor-checks owner`，父 `fb364280`；3 文件 +24/-4），隔离快照 `/private/tmp/qa-m3-cheat-6d2a5129`；cargo target `/private/tmp/qa-m3-cheat-b02-target`；只读审查 + `richer-analysis` 全量测试；只改本报告、未 commit。
- **复验 4 结论（最新）：PASS（B1–B5 全部闭合）——`cheat_service/types.rs` 本地 `factor_model` 已删除并改为 `pub use crate::factor_checks::responders::factor_model`，经 `types::*` 同符号导出；源码锁与单测补齐；`richer-analysis` 全量 143 passed / 0 failed / 0 ignored / 0 warning；无重复实现/无本地版本字面量；fixtures/JS 未改——详见文末 §9。**

---

## 0. 结论摘要

| 维度 | 结论 | 关键证据 |
|---|---|---|
| Rust 单测（richer-analysis） | 通过 | 117 passed / 0 failed（21 个 test binary；含 cheat 8 个文件 42 tests、BP 31、TPA 等） |
| richer-core + richer-strategy | 通过 | 252 passed / 0 failed |
| workspace 全量 | 通过 | 778 passed / 0 failed / 0 ignored，exit 0（另见 3 条 cargo manifest 警告，见 §1.2） |
| 生产 src 禁用项 | 通过 | cheat 生产 16 个文件 0 命中 `.unwrap(`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`unsafe`/`SystemTime`/`Date.now`/`.round()`；无新依赖；无 JevClient/LLM/网络实现 |
| Recorder 字节一致 | 通过 | 隔离快照内 `record-m3-cheat-fixtures.cjs --self-check`（该脚本无 `--check` 参数）exit 0：583 expectIds 全重放一致 + 9 文件字节不变 + 无路径泄漏；产物与提交 fixtures `diff -rq` exit 0 |
| Fixture 元数据独立校验 | 通过 | 29 fixtures / 583 ops / 583 expectIds / 16 jsOnly / 3,632,033 bytes；sha256、bytes、expectIds↔ops、jsOnly、specSha、19 个 sourceSha256 对 `git 093732b3` blob 全部一致 |
| 独立 JS/Rust 探针 | 大部分通过，发现 3 个行为差异 | zeroday snapshot/state 逐位一致、golden-42 28/42 与 23/11/8、CD381/CD410、57/33 白名单、59 键 FA 投影、mapper/grade/shadow/豁免/AF/service/hook 探针通过；**strongbackerShapeHit NaN/非数值串、state builder 持仓时长 NaN、fmt*/writeRow 非数值隐藏兜底** 不一致（见 §3） |
| JS 基线 | 通过 | `src/` 目标 JS 相对 `093732b3` 与 HEAD diff 均为 0；12 个 JS 基线测试在快照内全部 exit 0（计数 660/142/22/32/73/74/136/120/200/181/17/20） |
| 跨 owner 归属 | **不通过** | `cheat_service/af_compat.rs` 复制了 factor-checks 的 AF3 全量规则/`actFrontRoute`；`cheat_service/mod.rs` 重复 `judge_cheat_factor`；`cheat_service/fa_projection.rs` 重复 richer-fa 已有 `project_cheat`；且重复件已实际漂移（`opts=null`），spec §14.1/§11.1/§13 #11 明确不得建副本（见 §3.4） |
| Gate 0 排除 Jev v1 | 基本通过，有合成返回需收口 | 无 Jev v1 状态机/LLM 实现/依赖；`factorMode=false && enabled=true` 时 `gate_buy_point`/`evaluate_act_front` 返回自创 `{status:'fail',reason:'jev_v1_not_migrated'}`（非 JS 语义，非 fail-fast），见 §4.6 |
| jsOnly 显式计数 | 通过 | 16 = service_v2 15（v1 flow ×14 + bootstrap ×1）+ service_exemption 1（CD410 service 端到端）；测试显式断言 `skipped==16 / ran==272`（另有 pure `skipped==0 / ran==295`），总计 567 可执行+16 jsOnly=583 |
| 文档/台账登记 | 未登记 | `docs/rust-migration/ledger.json` 的 `analysis.snapshots-tpa` 仍 pending、`test-matrix.json` cheat JS 测试仍 pending-triage（rustEquivalent/parityFixture null）、`fixture-index.json` smallFixtures 空、`divergence.json` 无 M3 cheat 条目（famous roster `include_str!` 等未登记），见 §4.12 |

---

## 1. 单测 / 编译 / 静态红线

### 1.1 测试计数（隔离快照 `/private/tmp/qa-m3-cheat-544d99eb/rust`，`RUSTFLAGS="-D warnings"`）

| 命令 | 结果 | 明细 |
|---|---|---|
| `cargo test -p richer-analysis --offline -- --test-threads=2` | **exit 0**，117 passed / 0 failed / 0 ignored | buy_point_fixtures_parity 1、buy_point_mapper_units 5、buy_point_snapshot_units 3、buy_point_units 16、**cheat_fixtures_parity 2**、**cheat_grade_units 6**、**cheat_mapper_units 6**、**cheat_service_units 10**、**cheat_shadow_judge_units 3**、**cheat_snapshot_quirk_units 8**、**cheat_snapshot_units 2**、**cheat_state_builder_units 5**、engine_contract_units 4、fixtures_parity 1、sell_gate_layer_units 11、sell_side_units 5、tpa_conviction_units 6、tpa_gate_units 12、wallet_units 11；0 rustc warning |
| `cargo test -p richer-core -p richer-strategy --offline` | **exit 0**，252 passed / 0 failed | 无 warning |
| `cargo test --workspace --offline -- --test-threads=2` | **exit 0**，778 passed / 0 failed / 0 ignored（90 test binaries） | 覆盖 richer-fa/richer-analysis/richer-strategy/richer-core/richer-cli 等无回归 |

### 1.2 警告与依赖/红线

- 目标 crate（richer-analysis/core/strategy）编译 **0 rustc warning**（`-D warnings`）。
- workspace 有 3 条 cargo manifest 警告：`richer-config`、`richer-engine`、`richer-web` 的 `unused dependency richer-core`——三个 crate 均不在 `544d99eb` 改动范围，属既有 manifest 警告，不阻塞本片。
- `544d99eb` 未改 `rust/Cargo.toml` / 任何 `Cargo.toml` / `Cargo.lock`，无新依赖。
- 生产 cheat 源码（`cheat_grade.rs`、`cheat_result_mapper.rs`、`cheat_shadow_judge.rs`、`cheat_state_builder.rs`、`cheat_snapshot/**`、`cheat_service/**` 共 16 文件）禁用项扫描 0 命中：`.unwrap(`、`.expect(`、`panic!`、`unreachable!`、`todo!`、`unimplemented!`、`unsafe`、`SystemTime`、`Date.now`、`.round()`。
- Gate 0 泄漏扫描：生产 cheat 源码无 `JevClient`、`cheat-questions`、`_ensureLlm`、`_runJev`、`_bootstrapHistory`、`_chain`（仅 `act_front_factor_chain` 方法名）、`fetch(`、`reqwest`、`tokio`、openai/anthropic/http；`richer-analysis/Cargo.toml` 依赖仅 `richer-core`、`richer-strategy`、`serde`、`serde_json`、`indexmap`。
- `cheat_service/fa_projection.rs` 的 59 键投影与 richer-fa 已有 `injections.rs::project_cheat` 重复（归属问题见 §3.4；行为上本独立探针验证其为 JS 正确）。

---

## 2. 独立验证证据（不依赖研发 harness）

所有 JS 侧证据由独立脚本直接 `require` 快照内真实 JS 模块并与独立 Rust 探针（`/private/tmp/qa-cheat-probe`，直接调用 `richer_analysis` 库，不经过 `tests/support/*` 或 `m3-cheat-harness.cjs`）逐值/逐键序比对；数字比较 abs/rel ≤1e-9，对象键序敏感，支持 NaN/±Inf/-0/$jsUndefined/$jsThrow。

### 2.1 Recorder 字节一致与元数据

- `NODE_PATH=… TZ=UTC node scripts/rust-parity/record-m3-cheat-fixtures.cjs --out /private/tmp/qa-cheat-out --self-check`：**exit 0**；输出 `自检通过：583 expectIds 全部重放一致 + 字节不变 + 无路径泄漏`；`diff -rq /private/tmp/qa-cheat-out rust/fixtures/analysis/cheat` **exit 0（0 差异）**。
- 脚本参数：实际提供 `--self-check`（用法文本），**没有 `--check` 选项**（传未知参数会 throw）。
- 独立元数据校验（不调用 recorder）：9 文件 / 29 fixtures / 583 ops / 583 expectIds / 16 jsOnly / 3,632,033 bytes；逐文件 bytes/sha256 与 index 一致；`expectIds` 与 flatten ops 顺序完全一致；`jsOnlyExpectIds` 与 `op.jsOnly===true` 完全一致；无重复/多余/缺失 expectId；无 `/private/tmp|/tmp|/Users` 路径泄漏；`specSha256` 与 spec 实算一致；`baselineCommit=093732b3`、`nodeVersion=v23.4.0`；19 个 `sourceSha256` 与 `git cat-file blob 093732b3:<rel>` 实算全部一致。
- 16 个 jsOnly 清单：`service_exemption.json:cd410_service_end_to_end_jsOnly` + `service_v2.json` 15 个（14 个 `flow_*` v1 状态机 + `bootstrap_history_query_and_recovery`），与 spec §11/§13 的 Gate 0 排除项一致；测试显式断言 `skipped==16`、`ran==272`、pure `skipped==0`、`ran==295`，总计 583，不静默。

### 2.2 独立 JS/Rust 探针结果表

| 抽查块 | 独立探针结果 | 关键实测 |
|---|---|---|
| `snapshot` ZERODAY 66-tick（自带 fixtures 之外的独立调用） | **PASS** | JS vs Rust 全 snapshot 一致；derived 182 键键序一致；tokenMeta/anchor/capped/dtBase/ticks/wallets/derived 顶层顺序一致；`buyN=36, sellN=30, routerPct=83.5370205118128, routerEntryBuyPct=77.8, maxDrawdownPct=67.4, clusterRoundTripPct=93.2, athVsLaunchPct=230.8` |
| `state` ZERODAY | **PASS** | promptChars=8942/8942，state sha256 前缀 `27b6a37c052002e0` 完全相同，truncated 全 false |
| `snapshot` micro 独立用例（17 组） | **PASS** | baseMs=NaN（dt `[null, NaN, NaN]`、spanSec/ticksPerMin/idlePct/weighted/throughput=NaN、maxGapSec=null、activityLevel=mid、priceArc.athDt=NaN、pumpStablePoints=null）；null-wallet 簇 wallets=1/walletCount=0；0.06154/0.06155 toFixed(4) 不成簇、0.06155×2 成簇；washPair 贪心 3 对 `67.333…/66.229…`；burst 合成 8 行全键（`ExitWaveBuyBnb=1, ExitWaveWallets=3, NetBnb=0.9, WalletNetBnb=1.55, SellBackPct=6.1, Avg=0.3333, Median=0.4, SegSellPct=9.1, PreSeg=3/0.6, ExitSegSellPct=8.7` + stallRestart 9 键）；出口孤笔 10 键 null；全 null-wallet 买窗 EndDt=61/BuyBnb=0.9/Wallets=0/NetBnb=0.9；纯卖窗 EndDt=null/Wallets=0/NetBnb=-0.9；postStall 无买入 span/buy=0/buyerCount=0 其余 3 键 null；nearDump 0.05 恰线 sec=8；pumpStable 线性 5 点 5/40/1/60/0.8/0；router-only 簇 wallets=1、walletCount=0、bundleBuyPct=0（非 null）、clusterHoldSupplyPct=null；famous roster null/空/命中与跟单 60s 窗；同秒 0 gap maxGapSec=null/ticksPerMin=120；dt 1.5→2/avg 分母含 dt=null 行 |
| `snapshot` weird-type fuzz | **PASS** | 120 随机 DB-like 行（无 fuzz 失败）+ 200 随机 weird 类型（字符串/负数/NaN/缺失字段/大写地址/quote/ROUTER 第二址/duplicate block-log/坏时间/字符串 tokenMeta/options 字符串/NaN anchor 等）**badCases=0**（全 snapshot/182 derived/键序/NaN 编码一致） |
| `countPumpDumps` 表 | **PASS** | 6 组（含 null/zigzag/opts 覆盖）JS vs Rust 及期望全一致 |
| 顶层输入边界 | 通过 11/12 | tokenMeta undefined/null/string、rows null/undefined/string、options undefined/string、anchor 字符串/NaN、capped truthy 均一致；**`options=null` 不一致（JS TypeError reading 'anchorTickCount'，Rust 当空对象）**，见 §4.4 |
| `state` synthetic 边界 | **PASS** | 单 tick/quote+creator/capped anchor 3/first_tick/400 tick 截断（promptChars=20048 hardCap）/50 wallets 截断/name=30000 硬帽（20048）；JS 与 Rust 全文逐字节一致 |
| `state` fuzz 200 | **FAIL（6/200 同因）** | 6 例全部为 holdingsProfile NaN 首卖距首买：JS `首卖距首买 NaN 秒` vs Rust `首卖距首买 0 秒`（case75/79/97/119/135/151）；其余 194 例全文一致；定向 weird state 另发现 fmt* 非数值隐藏兜底（§3.3） |
| `mapper` 正常/平手/旧档/三态异常 + fuzz 120 | **PASS** | 90 anchors 键序一致；3 现象/6 ext/activity/bundledDominance 一致；`{}`→TypeError `.slice`、`null`/`id:null`→设计 Error `…: null`、空 probabilities→TypeError `.bucket`；`readActivityLevel/readStallBurst` 空 probabilities TypeError；fuzz 120 全一致；另见 §4.5 非 schema 边缘（string/bool prob、原型桶名、整数键序） |
| `grade` golden-42 + 通道 + 三 ruleset + fuzz 150 | **PASS** | 42 例 JS vs Rust 全一致；`agree=28/42`、14 偏差逐字一致、`expectDist={cheat:23,unhealthy:11,healthy:8}`、ruleset 28/19/27；A(8 strong/降级 lone pump burst/modAll)/E(low×burst×cold 79.9/80×noSlowGrind/noE)/L(24.9/25)/M/N(9.9/10/null)、null/NaN/负数锚、未知/null ruleset throw 文案均一致；150 fuzz 全一致 |
| `strongbackerShapeHit` 13 标准例 + 100 fuzz | **FAIL** | 13 标准例一致；**NaN/非数值字符串反例不一致**（§3.1）：`burstWaveBuyBnb:NaN` 或 `"abc"`、`top2HoldSupplyPct:"abc"` JS=false Rust=true |
| `levelsFromObservation` 57 白名单 / 33 丢键 / `in` 缺口语义 | **PASS** | JS/Rust 输出 57 键且顺序一致；33 丢键全部 `'k' in anchors===false`（含 `burstPreSegBnbPerMin/TicksPerMin/routerEntryBuyPct/posHolderCount/top1Top2HoldCircPct/top3HoldCircPct/burstLastGapSec/burstExitWave*/burstSecSinceWaveEnd/burstWaveSellBackPct/...`）；signed 两键 `burstWaveWalletNetBnb=-0.5`/`burstWaveNetBnb=-0.3` 保留；90 键 90→57 丢 33 正确 |
| FA 投影 59 键（默认/curated/service 57 链） | **PASS（但对象是 richer-analysis 重复件，见 §3.4）** | 默认 `cg=null`：59 键=**56 null + 3 zero**（`cheatUnhealthyGrades/cheatBlocked/cheatStrongbackerLike=0`），roster `cheatCrewBuyBnb/cheatCrewWallets=0` 另计；curated 59 键 JS FA vs Rust 重复件逐值一致；service 57 键路径 `cheatRouterEntryBuyPct/bpHolderConcentration` 恒 null；BP67 `_cheatBurstForBp` 从 57 键得到 7 additive null + `burstWaveWalletNetBnb=-0.3`/4 旧键保留；生产 richer-fa `project_cheat` 由 workspace T4h 测试覆盖并通过（但 cheat fixture 未直测它） |
| `shadow_judge` 表 + 80 fuzz | **PASS** | A/B/C 全分支与 80 随机（含边界/NaN/字符串）JS vs Rust 一致 |
| 豁免矩阵 / CD410 / denied 五臂顺序 | **PASS** | 23 组矩阵（cheat/unhealthy × high/ultra × sbw × wash × dump005/0049/ratio030/lowAbs/burstSell/bundle7/adj7/seg 浮点）+ 150 随机 JS vs Rust 全一致；`0.3/0.1=2.9999999999999996` 不拦、`0.3001/0.1` 拦；五臂顺序 wash→dump_no_absorption→dump_low_absorption→burst_exit_sell_pressure→burst_bundled_wave；`denied` 优先于豁免；`sell_driven_activity` 双路（57 键 service 不可达→healthy activity_high；完整 90 键直调→unhealthy sell_driven_activity）；CD410 18 行 derived `buyN=17, routerEntryBuyPct=0, burstPreSeg=0.03/1, burstSegBuy/Sell=0.1/0.4/80, burstLastGapSec=61, activityLevel=low` 与 spec 一致 |
| CD381 `almost_launch` 10 恰线 | **PASS** | JS FA `markCheatGateEvaluated` + `buildFactorMap` vs Rust `CheatFaState`：mark 10→1、10.0000001→0、mark60+tick8%→1、mark10+tick0%→1、mark10+tick60%→1、remark60+tick60%→0；min 单调更新、clear 后 null、无锚 null |
| `gate_buy_point` v2 factor | **PASS** | 8 组独立用例（default CF1 两次、alwaysRecheck 配置、disabled、invalid_token、自定义 judge cheat/unhealthy 各两次零进程态、judge throw fail-open `{status:'fail',reason:'factor_error'}`+warn、malformed grade）JS vs Rust results/stats/state sizes/logs 全一致 |
| `evaluateActFront` prebuilt/chain | **PASS** | 13 prebuilt（zeroday/minTicks=100/no_cheat_derived/reject_low/burst_exempt/reject_wash/high_skip/mid_full/cold 79.9/80/null/judge throw/disabled&invalid）+ 10 chain（mem hit、mem miss anchorMs、capped head lte、insufficient_ticks、judge throw、cooldown via `_failUntil`、waitIdle hit/timeout、waitIdle no mem settleFlush、无 waitIdle 固定 settle）结果/stats/waits/pullArgs/dbQueries/logs 全一致；stallRestart 正例命中 `restart_exempt` + `{hit:true,legs…,fail:[]}` JS vs Rust 一致（另独立验证） |
| DB I/O 契约 | **PASS** | 11 pull 用例（memHit 形状/anchor 缺/quote/空 rows 视 miss/memMiss wait 600+anchor 透传/无 mem 直 DB/DB 空/partial no anchor/partial anchor lte/capped head dedup/tail error/head error）+10 shadowAudit（一致/watermark 后新行过滤/缺行 mismatch/wm null/block null/DB err/digest null-vs-false/string 'false'/string '1' vs true/0 vs false/wait=settleDelay+2000）+7 normalizeMeta（full/createdAtMs=0 falsy/creator fallback/no createMeta/RangeError 数字与字符串/NaN falsy）+5 loadCreateMeta（txHash/tx_hash/no row/error fail-open 缓存/missing fields）+6 writeRow（首行+次行 jev_prompt/observed/timeout/raw null/persist=false skipped/insert error loud warn/CF1 version）JS vs Rust 全一致（含 dbQueries 形状与 log 文本） |
| 引擎 hooks | **PASS** | AF hook 21 例（early flag false/service null/service disabled/policy_pass 有/无 signal/reject low·ultra·wash/skip burst·restart·high/mid_full/catch throw/non-assessed insufficient·fail·disabled·timeout/metadata throw 仅告警/real anchorMs 与 factorMode opts 透传/meta 构造）+ cheat factor hook 6 例（healthy/unhealthy/cheat 无 signal/no grade/null/throw）JS vs Rust result/metadataCalls/statusCalls/ctxCalls 全一致 |
| Service hooks 独立 | **PASS** | 覆盖五类出口、`if(signalId)` 才写 metadata/status、`作弊门拒买: ${grade} [${codes}]`、`作弊门拒买（${grade} [${codes}]）`、`cheat_gate_${grade}`、healthy `cheatGateInfo` 12 键（11 固定+条件 model）、`_actFrontGateEvaluate` 早退 `info:null`/policy_pass/非 assessed `info:res`/catch `{status:'error',reason}` |
| JS 基线 12 测试（快照内） | **PASS** | `_test_cheat_detection_lib` 660、`_test_cheat_grade` 142、`_test_cheat_shadow_judge` 22、`_test_act_judge` 32/0、`_test_stall_restart` 73、`_test_act_front_gate` 74、`_test_factor_responders` 136、`_test_gate_layer` 120、`_test_cheat_detection_service` 200、`_test_cheat_gate_engine` 181、`_test_cheat_crew_roster` 17、`_test_cheat_market_reset` 20；全部 exit 0。`_test_cheat_mem_pull_ticks` 需 env/RPC 未跑；`_test_factor_gate_categories` 基线红 6 未作为门 |
| JS 基线 diff | **PASS（0）** | `git diff --stat 093732b3..544d99eb -- <目标 JS 源/config/scripts/cheat-detection/test>` 对 `src/market-analysis/*`、`src/trading-engine/core/{gate-layer,AbstractTradingEngine}.js`、`src/services/FourMemeFactorAggregator.js`、`config/`、`scripts/cheat-detection/` 全部为空；`093732b3..HEAD` 目标 JS 源 diff 也为空 |
| shared `cheat_snapshot`（buy-point） | **PASS** | `buy_point/snapshot.rs` 仅 `use crate::cheat_snapshot` + `try_build_snapshot_from_rows`，无第二套快照实现；`cheat_snapshot_units.rs` 241 snapshot.build/computeDerived 跑通 + buy-point 4 组 parity/units 通过；`cheat_snapshot_units` 仅新增 `skipped_other_ops` 计数与 4 条精确计数断言（241/39/82/362），无去跳过/弱化 |
| `af_compat` 行为 vs JS（默认） | 通过但归属不合格 | `judgeActLevel` 120 随机 derived、`judgeStallBurstWave` 120 随机、`judgeActFrontFactorFull` 120 随机、`actFrontRoute` 720 组合、`judgeCheatFactor` 默认/带 ruleset 全一致；但 `judge_cheat_factor(opts=null)` 与 JS/future factor-checks 不一致（§3.4） |

---

## 3. 阻断项（Blocking）

> 最小反例、期望与 spec 依据如下；以下均为独立 JS/Rust 探针实测（零 DB，快照内实跑），非推断。

### B1（行为错误）`strongbackerShapeHit` 对 NaN / 非数值字符串的 `>=` 语义错误

- **位置**：`rust/crates/richer-analysis/src/cheat_grade.rs:466-478` `gte_coerced`（`!js_lt(v, threshold)`），调用点 L493（`burstWaveBuyBnb >= 2.2`）、L504（`top2HoldSupplyPct >= 4.5`）。
- **JS 基线**：`src/market-analysis/cheat-grade.js:558-568`：
  - `if (!((derived.burstWaveBuyBnb ?? 0) >= STRONGBACKER_RULE.burstWaveBuyBnbMin)) return false;`
  - `if (!((derived.top2HoldSupplyPct ?? 0) >= STRONGBACKER_RULE.top2HoldSupplyPctMin)) return false;`
- **Spec**：`cheat-analysis.md` §6.3 L625（`strongbackerShapeHit` 精确公式与用例）+ §2.6/§2.7（NaN/JS 数值语义逐位）。
- **最小反例**：
  1. `derived = {burstWaveBuyBnb: NaN, top2HoldSupplyPct: 4.5, sameAmountWalletPct: 14.9, washPairCount: null, activityLevel: 'mid'}`
     - JS：`(NaN ?? 0) >= 2.2` → `NaN >= 2.2` → **false**
     - Rust：`!js_lt(NaN, 2.2)` → `!false` → **true**（错误）
  2. `burstWaveBuyBnb: "abc"`（或 `top2HoldSupplyPct: "abc"`）同理：JS `"abc" >= 2.2` → false；Rust `!js_lt("abc", 2.2)` → true。
- **影响**：任何 NaN/不可数值化强转进入 derived 时会把非强庄票判成 strongbackerLike（观察键，FA 投影 `cheatStrongbackerLike=1`）；fixture `strongbacker_rule_SB1` 13 ops 与单测 `cheat_grade_units.rs:439-461` 均未覆盖 NaN/字符串，因此测试全绿但逐位语义不符。
- **最小修复建议**：nullish→0 后直接用 `js_gte(&v, &JsVal::Number(threshold))`（与 JS `>=` 同义；`js_gte` 对 NaN 返回 false），或对 `js_to_number(v).is_nan()` 返回 false；补 3 个 fixture/单测（burst NaN、burst "abc"、top2 "abc"）。

### B2（行为错误）`cheat_state_builder` 持仓时长 `Math.max(0, Math.round(...))` 把 NaN 强制成 0

- **位置**：`rust/crates/richer-analysis/src/cheat_state_builder.rs:469-478`：
  ```rust
  let r = round(diff);
  let m = if r.is_nan() || r < 0.0 { 0.0 } else { r };
  format!("，首卖距首买 {} 秒", jsnum::number_to_string(m))
  ```
- **JS 基线**：`src/market-analysis/cheat-state-builder.js:239-240`：
  ```js
  const holdSec = e.firstBuyDt !== null && e.firstSellDt !== null
    ? `，首卖距首买 ${Math.max(0, Math.round(e.firstSellDt - e.firstBuyDt))} 秒` : '';
  ```
  JS `Math.max(0, NaN) === NaN`，模板串输出 `NaN`（不是 0）。
- **Spec**：§4.2 L505（holdingsProfile 行格式）与 §2.7/§16.22（Lead 裁定 NaN 穿透逐位复刻，不得改成 null/0）。
- **最小反例**（已实跑）：tokenMeta `{createdAt:null,totalSupply:1e9,creatorAddress:null,platform:'flap'}`；rows（sorted by block_number）：
  1. `block=1, block_time:'bad', trade_type:'buy', bnb 0.1, wallet B, token_amount 100`
  2. `block=2, block_time:A(1s), trade_type:'buy', bnb 0.2, wallet A, token_amount 100`
  3. `block=3, block_time:A(2s), trade_type:'sell', bnb 0.05, wallet A, token_amount 50`
  → `derived.holdingsProfile` 中 wallet A 的 `firstBuyDt=NaN, firstSellDt=NaN`；JS `buildCheatState` 输出 `首卖距首买 NaN 秒`；Rust 输出 `首卖距首买 0 秒`。
  - 200 例随机 state fuzz 中同因 6 例（promptChars 相差 2，如 5336 vs 5332），其余 194 例全文逐字节一致。
- **最小修复建议**：仅把负数钳 0，保留 NaN：`let m = if r < 0.0 { 0.0 } else { r };`（`number_to_string(NaN)` 已为 `"NaN"`）；补 state fixture 覆盖 baseMs=NaN + 持仓首买/首卖均为 NaN 的组合。

### B3（JS quirk 隐藏兜底）state `fmtBnb/fmtBnbFine/fmtPrice`（及 writeRow digest）对非数值输入静默兜底/强转，JS 为 TypeError

- **位置**：
  - `rust/crates/richer-analysis/src/cheat_state_builder.rs:67-108`：`fmt_bnb` / `fmt_bnb_fine` / `fmt_price` 对非 `Number` 输入直接返回 `"?"`（`fmt_bnb` 注释明示 `Mirror String fallback safely`）。
  - `rust/crates/richer-analysis/src/cheat_service/pull.rs:226-239` `build_digest`：`bnb_v.js_to_number()` 把字符串金额强转为数字（JS 为 `+=` 字符串拼接后 `.toFixed(4)` TypeError）。
- **JS 基线**：`cheat-state-builder.js:27-43` `x >= 0.01 ? x.toFixed(3) : x.toFixed(4)`；`CheatCheckService.js:1946-1952` `buyBnb += r.bnb_amount || 0` 后 `Number(buyBnb.toFixed(4))`（外层 try/catch 计 `writeFailed` 并 loud warn）。
- **Spec**：§4.1（fmt 公式）、§2.7（JS 数值语义不得替代）、§9.6 `_writeRow` 失败语义；偏差未在 spec/`divergence.json` 登记为接受差异。
- **最小反例**（已实跑）：
  - rows 含 `bnb_amount:'0.1'`（字符串）→ `buildSnapshotFromRows` 得 `derived.totalBuyBnb="00.1"`、`wallets[0].buyBnb="00.1"`；
  - JS `buildCheatState(snapshot)` 抛 `TypeError: x.toFixed is not a function`；
  - Rust 返回完整 state（`promptChars=2337`，不抛错），对应 `[PRECOMPUTED]`/`[TICKS]`/`[WALLETS]` 用 `"?"` 冒充。
  - service `write_row` 同输入：JS 捕获 TypeError → `writeFailed++` + `落库失败（行丢，loud 留痕）` 日志且不 insert；Rust 正常写入 digest `buyBnb:0.1`。
- **期望**：非 number 非 nullish 值应按 JS 抛 TypeError（state builder 需可传播错误；或若 Lead 裁定生产不可达，须在 `divergence.json` 明确登记并补 `jsOnly` 用例，不能静默返回 `"?"`/强转）。
- **最小修复建议**：`fmt_*` 返回 `Result<String, JsThrowError>` 并在 `build_cheat_state` 传播（或至少与 JS 同文案 TypeError）；`build_digest` 用 `js_add` 语义累计金额并在 `to_fixed` 前按 JS 对非 number 抛错（`write_row` 已有失败吞错分支，可复用）。

### B4（跨 owner 生成副本/归属冲突，且已发生漂移）`af_compat.rs` + `judge_cheat_factor` + `fa_projection.rs` 重复 owner 实现

- **位置与事实**（快照 `544d99eb`）：
  1. `rust/crates/richer-analysis/src/cheat_service/af_compat.rs`（471 行）完整实现 AF3 规则表：`ACT_JUDGE_VERSION/JUDGE_*` 常量、`act_front_route`、`judge_stall_burst_wave`、`judge_act_level`（含 trace/全部臂/上限）、`judge_act_front_factor_full`、`judge_act_front_factor`；文件头自述 “Until that module lands… this file provides the exact AF3 semantics”。
  2. `rust/crates/richer-analysis/src/cheat_service/mod.rs:67-164` 重复实现 `CHEAT_FACTOR_VERSION`/`judge_cheat_factor_default`/`judge_cheat_factor`（factor-responders 的 CF1 应答器）。
  3. `rust/crates/richer-analysis/src/cheat_service/fa_projection.rs`（354 行）重复实现 FA 作弊 59 键投影与 CD381 锚；而 `rust/crates/richer-fa/src/injections.rs:237-490` + `price_back.rs` 已存在生产实现 `project_cheat` / `project_pre_cheat_and_price_back` / `compute_price_back_to_almost_launch`（richer-fa T4h 已测）。cheat fixture `fa_projection_shape` 的 Rust 侧测的是 richer-analysis 重复件，不是生产 richer-fa。
- **Spec 依据**：
  - §14.1（L1090）：“**本 spec 不创建 `cheat/responders.rs`、`cheat/stall_restart.rs`、`act_judge.rs`、`act_front.rs`、`gate_layer_prep` 或任何 `gate_layer.rs`/`factor_responders.rs` 副本**（均由对应 owner 落在同 crate）”；§14.1 布局无 `af_compat.rs`/`fa_projection.rs`。
  - §11.1（L974）：“**跨 owner 仅引用，不在本模块迁移/对拍**：`actFrontRoute`/`act-judge`… /`judgeActFrontFactorFull`/`judgeActFrontFactor`/`judgeCheatFactor`… 归 `factor-checks.md` §3.5（`factor_responders.rs`/`act_judge.rs`/`act_front.rs`）”。
  - §13 #11（L1051）：“`fa_projection_shape.json`（**如归 richer-fa 则引用**）”；fixture `index.json` gaps 亦自述“FA 投影属 richer-fa 域”；§1 表第 9 行 `factor-responders.js` owner = factor-checks。
- **已实测漂移证据**：`cheat_service::judge_cheat_factor(null, null)`：
  - JS `factor-responders.judgeCheatFactor(null, null)` 抛 `TypeError: Cannot read properties of null (reading 'ruleset')`；
  - Rust 重复件返回 `{status:'analyzed', grade:'healthy', … model:'factor@CF1'}`（`prop(Null,"ruleset")` 被当 Undefined→默认 g23）；
  - 并行工作树（非 544d99eb 提交态）的未跟踪 `factor_checks/responders.rs` 已实现该 TypeError 语义，且工作树已把 `af_compat.rs` 改为 13 行 `pub use crate::factor_checks::…`；这反证 544d99eb 的副本应被收口。工作树同时把 `cheat_service` 对 `buy_point::gate_layer::cheat_gate_info` 的依赖与 factor_checks/gate_layer 重组，存在接口改名/路径冲突风险。
- **期望**：在 544d99eb 验收态不应保留第二套 AF3/CF1/FA 投影实现；应引用 factor-checks owner（`factor_checks::{responders, act_judge, act_front}`）与 richer-fa 投影；若确需临时 seam，必须在 spec/divergence.json/ledger 登记 owner、期限与回归锁（并保证行为与 owner 一致），且 `fa_projection_shape` fixture 应直测生产 richer-fa 或迁回其 owner。当前并行工作树的收口改动尚未提交到本 commit，验收需以待提交后复验为准。

---

## 4. 非阻塞遗留与观察项

1. **famous roster `include_str!` 构建期快照（运维差异未登记）**：`cheat_snapshot/wallets.rs:43-58` 以 `include_str!("../../../../../config/rosters/famous-copy-wallets.json")` 编入二进制；JS `loadFamousRoster()` 为运行期 `require` + 模块级缓存。差异：名单文件更新后 Rust 需**重新编译**（JS 只需重启进程）；当前文件 51 个钱包无重复，fixture `loadFamousRoster` 期望 size=51 一致；但 Rust 返回 `Vec` 未按 JS `Set` 去重（未来名单若含重复项，`size`/`set` 会与 JS 不一致；非字符串数字元素 `serde_json::Value::to_string()` 与 JS `String(w)` 在 `1.0` 等值上也可能不同）。建议登记 `divergence.json`（运维编译快照）并补去重/字符串化语义或改运行期注入加载器。
2. **布局差异**：spec §14.1 建议的 `cheat_snapshot/{clusters,holdings,burst}.rs` 未拆，逻辑全部在 `cheat_snapshot/mod.rs`（3400 行）；文件头注释说明为保持 `computeDerived` 逐句求值顺序/位级一致而刻意保留单函数。行为已由 120+200 fuzz 与 micro 验证，属非实质差异。
3. **`compute_derived` 包装吞错**：`cheat_snapshot/mod.rs:379-384` `compute_derived` 将 `Err` 吞成 `JsVal::Null`（`try_build_snapshot_from_rows`/`compute_derived_checked` 正确传播）。JS `computeDerived` 畸形输入会抛错；直接调用 wrapper 的新消费方会静默得 null。建议移除吞错或标注仅测试用。
4. **`options=null` 边界**：`buildSnapshotFromRows(rows, meta, null)` JS 抛 `TypeError: Cannot read properties of null (reading 'anchorTickCount')`；Rust `prop(Null, …)` 当 undefined 返回默认值；同理 `countPumpDumps(prices, null)`（JS `opts.minPct` 抛错 vs Rust 默认）。默认参数只对 `undefined` 生效，属 spec 未列边界；建议按 JS 抛错或登记。
5. **mapper 非 schema 边缘**：`readPhenomenon/readActivityLevel/readStallBurst` 的 `prob` JS 保留原值（string `"0.3"`、boolean、undefined），Rust 强制转 `Number`（`0.3`/`1`/`NaN`）；桶名为 `toString`/`constructor` 时 JS 命中 `LEVEL_ORDER` 原型属性（返回函数不抛），Rust 抛未知桶；`probabilities` 含整数型键时 JS `Object.entries` 会先按数值升序排整数键，Rust 按插入序。这些输入不在题集 schema，建议登记为 jsOnly/接受差异（参考 `DIV-M3-001`）。
6. **Gate 0 fail-fast 未落实为拒绝**：`cheat_service/mod.rs:182-208`（`gate_buy_point`）与 `:243-273`（`evaluate_act_front`）在 `factorMode=false && enabled=true` 返回自创 `{status:'fail', reason:'jev_v1_not_migrated'}`，无日志/无 throw；`read_v1` 状态机本就不迁，但 spec §11.5 要求运行时消费入口按 Gate 0 fail-fast（`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` / `Jev v1 module excluded by Gate 0`）。建议改为构造/入口显式拒绝或由 M5 闸门确保不可达，避免静默 fail-open；`CheatCheckService::now()` 在未注入 `deps.now` 时返回 0.0（非 fail-fast），也应要求显式注入或拒绝。
7. **错误文案/极端返回**：
   - 未注入 `db` 且非 prebuilt AF 链触发 `_pullTicksDb` 时 JS `_client()` 读环境报 `SUPABASE_URL 环境变量未设置`（被 catch 为 reason），Rust 返回 `dbClient missing (inject CheatDb seam)`；M5 必注入 DB，属 seam 文案差异。
   - `cheat_gate_factor_evaluate` 的 `reasonCodes` 对非数组 `reasons`：JS `.map` 抛错（外层无 catch 会 reject），Rust 当空列表；malformed judge 结果边界。
   - `CheatCheckService._factorGate` 对自定义 judge 返回 `null`：JS 读 `.grade` 抛 TypeError→catch 计 `factorErrors`+`factor_error`；Rust 返回 null 不抛（自定义 judge 契约应返回对象）。
   - `guards`：`strongbackerShapeHit` 与 state fmt 的 B1–B3 即上述 quirk 的同类问题。
8. **`cheat_service` query plan 的真实性边界**：fixture `dbQueries` 的 `select/eq/lte/order/limit` 链由测试 fake（`tests/support/cheat_service_ops.rs::SharedDb` 与我们的独立 fake）生成；生产 `cheat_service/contract.rs` 只通过 `CheatDb::pull_ticks_tail/pull_ticks_head(token, anchor_iso, limit)` seam 传递参数与调用顺序。M5 真实 DB adapter 必须实现 `.lte(block_time, anchorIso)`、tail `.order(block_number desc).order(log_index desc)` / head `asc` 与 `.limit` 语义；本片 fixture 不能捕获未来 adapter 的排序错误，建议 M5 adapter 单测/集成锁。
9. **`load_create_meta` 的 `cheat_service` cache 语义**：当前与 JS 一致（错误吞错后缓存 `{}`、无行缓存 `{}`、命中不查库）；已在独立探针覆盖。无问题，仅记录。
10. **`famous` 名单 `load_default_famous_roster` 重复项**：当前名单 51 项唯一，无实际差异；见 §4.1。
11. **旧 `cheat_snapshot_units` 变更**：diff 仅新增 `skipped_other_ops` 计数与 4 个精确断言（`ran=241 / out_of_scope=39 / skipped_other_ops=82 / total=362`），无删除断言/跳过；符合“仅去跳过/显式计数”。
12. **文档/台账未同步**：
    - `docs/rust-migration/ledger.json` 仅有 `analysis.snapshots-tpa`（JS 列表含 `cheat-snapshot.js`、`buy-point-snapshot.js`、`tpa-*`、`act-stage.js`、`stall-restart.js`）且 `status:"pending"`, `spec:null`, `owner:null`；无 cheat 独立任务行。
    - `docs/rust-migration/test-matrix.json` 中 8 个 `_test_cheat_*` 仍 `status:"pending-triage"`、`rustEquivalent:null`、`parityFixture:null`、`owner:null`。
    - `docs/rust-migration/fixture-index.json` `smallFixtures: []` / `largeFixtures: []`，未登记 29 个 cheat fixture。
    - `docs/rust-migration/divergence.json` 无 M3 cheat 条目（`include_str!` roster、非 schema quirk 若接受需登记）。
    - `docs/rust-migration/README.md`/`active-surface.md` 的 M3 状态未更新（当前 commit 验收前应同步）。
13. **Fixture 注释差异**：spec §13 #10 写 `_writeRow` digest activity 30 键，JS 实际 29 键（26 数值锚 + level/cv/uneven）；Rust 与 fixture 均为 29（正确，测试断言 29）；仅 spec 文本计数笔误，不阻塞。
14. **JS 基线测试环境**：`_test_cheat_mem_pull_ticks.cjs` 本地需 `.env/RPC` 未跑（符合 spec）；`_test_factor_gate_categories.cjs` 基线红 6 未作为门（符合 spec §15.2）。

---

## 5. 复现命令（隔离快照）

```bash
# 快照
cd /Users/nobody1/Desktop/Codes/richer-js && git archive 544d99eb | tar -x -C /private/tmp/qa-m3-cheat-544d99eb

# Rust 测试（/tmp target，离线）
source "$HOME/.cargo/env"
cd /private/tmp/qa-m3-cheat-544d99eb/rust
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-target RUSTFLAGS="-D warnings" \
  cargo test -p richer-analysis --offline -- --test-threads=2        # 117 passed
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-target RUSTFLAGS="-D warnings" \
  cargo test -p richer-core -p richer-strategy --offline -- --test-threads=2  # 252 passed
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-target RUSTFLAGS="-D warnings" \
  cargo test --workspace --offline -- --test-threads=2               # 778 passed

# Recorder 字节一致
cd /private/tmp/qa-m3-cheat-544d99eb
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC \
  node scripts/rust-parity/record-m3-cheat-fixtures.cjs --out /private/tmp/qa-cheat-out --self-check
diff -rq /private/tmp/qa-cheat-out rust/fixtures/analysis/cheat

# 独立探针（不依赖 m3-cheat-harness / tests/support）
cd /private/tmp/qa-cheat-probe
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node probe.cjs        # 18 checks / 1 fail（strongbacker）
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node svc_indep.cjs    # 5 checks / 0 fail
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node micro_fuzz.cjs   # 17 micro PASS；weird fuzz 200 PASS；state fuzz 1 fail（NaN holdSec）
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node top_state_fuzz.cjs # state fuzz 200：6 同因 NaN holdSec；mapper/levels/grade 120 PASS
```

> 阻断项的原始输出见 `/private/tmp/qa-cheat-probe/state_quirk.cjs` 与 `dbg_state.cjs`；独立元数据校验 pass 输出见本次会话命令记录（`independent fixture metadata validation: PASS files=9 fixtures=29 ops=583 jsOnly=16 bytes=3632033 baselineSources=19`）。

---

## 6. 验收建议

1. 修 B1（`strongbackerShapeHit` 用真正 `>=`/拒绝 NaN 强转）、B2（保留 NaN `Math.max(0, Math.round(...))`）、B3（按 JS 抛 TypeError 或登记 divergence 并补 `jsOnly` 用例），并补齐对应 fixture/单测 + 回归独立探针。
2. 收口 B4：将 `cheat_service/af_compat.rs` 改为唯一引用 `factor_checks::{act_judge,act_front}`（工作树已有未提交改动，需提交后复验）；`cheat_service/mod.rs` 的 `judge_cheat_factor*` 引用 `factor_checks::responders`；`cheat_service::fa_projection` 去重或明确只供 fixture 且登记 owner，优先直测 richer-fa 生产实现；必要时把临时 seam 登记到 `divergence.json`/`ledger.json`。
3. 同步台账与文档：ledger/test-matrix/fixture-index/divergence/README；登记 famous roster `include_str!` 运维差异与 §4 中接受的非 schema quirk。
4. 修复/复验后重跑：`-p richer-analysis`、`-p richer-core -p richer-strategy`、workspace、`record --self-check` + 字节 diff、独立探针（probe/svc_indep/micro_fuzz/top_state_fuzz）与本报告证据表。

> 本次仅创建本报告文件，未修改任何代码/spec/fixtures，未 commit。

---

## 7. 复验 2（commit `b02e7bd0`）：B1–B4 闭合度复核

- 验证对象：`b02e7bd0`（父 `27ceeeec`；`git show --stat` 18 文件：B1/B2/B3 源码与测试 + AF/FA owner 收口 + fixtures 595 ops）。隔离快照 `/private/tmp/qa-m3-cheat-b02e7bd0`（`git archive b02e7bd0`）。
- 语义基线：`093732b3`；spec 未改（sha256 `172b9b7daf...` 一致）。未改工作树代码/spec/fixtures，未 commit（仅更新本报告）。
- **复验 2 结论：FAIL（阻断项仅 1 项 B5：owner 单一真相源残留重复；B1、B2 已闭合，B3 主路径已闭合，B4 三主件已闭合）。**

### 7.1 复验总表

| 维度 | 结论 | 关键证据 |
|---|---|---|
| B1 `strongbackerShapeHit` NaN/非数值 `>=` | **PASS（闭合）** | `gte_coerced` 改 `js_gte(v, Number(threshold))`（`cheat_grade.rs:466-470`）；独立定向探针 31 例（NaN、`"abc"`、`"2.2"`、`"4.5"`、Infinity、null/undefined、`sa` true/`""`、wash `"0"`/false/1、activity low/undefined 等）JS vs Rust 全一致；旧探针 100 fuzz 通过；fixture `strongbacker_rule_SB1` 17 ops 含新增 NaN/字符串/数字字符串 4 例 |
| B2 `holdSec` NaN 保留 | **PASS（闭合）** | `cheat_state_builder.rs:470-478` 只对 `<0` clamp，NaN 保留；定向 NaN 首卖距首买、负值 clamp、`:NaN`/负 0.4/Infinity 边界 7 例 JS vs Rust 全文一致；state fuzz 200 例 `bad=0`（首验 6 例 NaN 全消）；fixture `state_hold_sec_nan` 期望 promptChars=3208 含 `首卖距首买 NaN 秒` |
| B3 fmt*/buildCheatState/pull digest/writeRow | **PASS（主路径闭合；2 类手工 malformed-derived quirk 非阻塞）** | `fmt_bnb/fmt_bnb_fine/fmt_price` 返回 `Result<JsThrowError>` 逐位 V8 文案；`build_cheat_state` 返回 `Result` 并 `?` 传播；`build_digest` 用 `js_add` 累加 + `js_to_fixed_expr("buyBnb"/"sellBnb")`；`write_row` Err → `writeFailed++` + loud error 日志 + return（不 insert、不 mark prompt）。独立：fmt 22 值 ×3 全一致；state 55 个 TypeError/求值序用例 54 一致（1 例为手工 derived 守卫差异，见 §7.4）；writeRow 14 例全一致（含 8 个新增定向：buy/sell 字符串、object、true、array、null、负数、先成功后失败） |
| B4 owner 收口（af_compat/judge/fa_projection） | **主件 PASS；收口残留 B5 阻断** | `af_compat.rs`、`fa_projection.rs` 已删；`cheat_service/mod.rs` 委托 `factor_checks::{act_front::act_front_route, act_judge::{judge_act_front_factor*, ACT_JUDGE_VERSION}, responders::judge_cheat_factor_default}`；`judgeCheatFactor(null,null)` 已抛 JS 同款 `TypeError: Cannot read properties of null (reading 'ruleset')`；AF 独立探针 120 fuzz + 720 路由全一致；测试 oracle 移至 `tests/support/cheat_fa_projection_reference.rs`（仅测试编译，不在 src）；生产 richer-fa `project_cheat`/CD381 由 workspace `t4b/t4h` 测试通过。**但 `cheat_service/types.rs:30-35,428,438` 仍重复定义 CF1/AF3/factor_model 且 service `*_version` 使用本地副本（B5）** |
| Fixtures 自检/字节/元数据 | **PASS** | recorder `--self-check` exit 0：595 expectIds 全部重放一致 + 9 文件字节不变 + 无路径泄漏；regen 目录与提交 fixtures 全部 `cmp` 一致；独立统计 29 fixtures / 595 ops / 595 expectIds / 16 jsOnly / 3,671,575 bytes；19 个 sourceSha 对 `git 093732b3` 与 b02 快照全部一致；16 jsOnly 非静默 |
| 单测/回归/红线 | **PASS** | `richer-analysis` 140 passed / 0 failed / 0 ignored（24 result lines，exit 0，`-D warnings` 0 warning）；`richer-core + richer-strategy` 254 passed / 0 failed / 1 ignored（既有 `dump_fuzz_samples`），0 warning；workspace 908 passed / 0 failed / 3 ignored（2 bench + 1 既有 ignored）exit 0；14 个生产 cheat 源文件禁用项/Gate0 泄漏 0 命中；无依赖改动 |
| JS 基线 / 语义 diff | **PASS** | 12 个 JS 基线测试快照内全部 exit 0（660/142/22/32/73/74/136/120/200/181/17/20 断言）；`git diff --name-only 093732b3..b02e7bd0`（及 `..HEAD`）目标 JS/config/cheat 脚本/测试 diff=0 |
| 文档/台账 | **未同步** | `ledger.json` 仍写 cheat FAIL B1–B4；`fixture-index.json` 仍 583 ops；`test-matrix`/`fixture-index smallFixtures` 未收口；见 §7.8 |

### 7.2 B1 闭合证据

- 代码：`cheat_grade.rs` `gte_coerced` 旧实现 `!js_lt`（NaN 取反成 true）已改为 `js_gte(v, &JsVal::Number(threshold))`；`lt_coerced` 未变（`sameAmountWalletPct < 15` 保持 JS 强制转换/NaN false）。
- 独立定向探针（`b1234_targeted.cjs` B1 段，31 例全 PASS）：`burstWaveBuyBnb:NaN`→false、`"abc"`→false、`"2.2"`→true、`2.1999`→false、`true`→false、`Infinity`→true；`top2HoldSupplyPct:NaN/"abc"`→false、`"4.5"`→true、null/undefined→false；`sameAmountWalletPct:null/undefined/NaN/"abc"/15`→false、`"10"`→true、`14.999`→true、`true`/`""`→true（JS ToNumber）；`washPairCount:"0"/false/1`→false、`0`/null/undefined→true；activity `low`→false、undefined→true。
- 回归探针 `probe.cjs` strongbacker 100 fuzz PASS；b02 新 fixture 4 例（`sb_burst_nan_false`、`sb_burst_str_abc_false`、`sb_top2_str_abc_false`、`sb_burst_numeric_str_true`）由 JS 实跑录制并经 Rust parity 通过。

### 7.3 B2 闭合证据

- 代码：`hold_sec` 改为 `let r = round(diff); let m = if r < 0.0 { 0.0 } else { r };`（JS `Math.max(0, Math.round(NaN))`→NaN；仅负值归 0），`js_to_number` 强制转换与 JS `-` 一致。
- 独立探针（`b1234_targeted.cjs`）：直接 `firstBuyDt=NaN, firstSellDt=5` → 两边 `首卖距首买 NaN 秒` 全文一致；负值 clamp `0 秒`；补测 `diff=-0.4→0`、`Infinity`、`NaN`、同刻 0 全部 `SAME`；按 rows 最小反例（首行坏 `block_time` + `createdAt:null`）JS/Rust 全文一致。
- 回归：`top_state_fuzz.cjs` state fuzz 200 例 `bad=0`（首验 6 例 case75/79/97/119/135/151 全部不再出现）；fixture `state_hold_sec_nan`（3 行，含坏时间）期望 `promptChars=3208` 且 `持仓分布` 含 `首卖距首买 NaN 秒`。

### 7.4 B3 闭合证据（含残余 quirk）

- 主路径：
  - `fmt_bnb`/`fmt_bnb_fine`/`fmt_price` 返回 `Result<String, JsThrowError>`：Null/Undefined→`"?"`，Number 按 JS 分支，非 number 非 nullish 抛 `TypeError` 精确文案（`fmt_bnb`: `x.toFixed is not a function`；`fmt_bnb_fine`: `js_gte(0.0001)` 真→`x.toFixed...`，假→`x.toExponential is not a function`；`fmt_price`: `p.toExponential is not a function`）；独立 fmt 22 值（含 NaN/±Inf/字符串/布尔/对象/数组/空串等）×3 全一致（`diffs=0`）。
  - `build_cheat_state` 逐调用 `?` 传播，`to_fixed_v` 按 JS 源码表达式名生成 V8 文案；独立 state 55 例中 54 例逐位一致，含：`x.toFixed`（totalBuy/BuySell/postStall/creatorBuy/Sell/tick/wallet/holdings）、`d.top1BuyPct/d.top2BuyPct/d.washPairSellPct/d.washPairBuyPct/d.noBuySellPct/d.noBuySellVolumePct/d.sameAmountWalletPct/d.exactEqualBlockBuyPct/d.top1HoldSupplyPct/d.top1HoldCircPct/e.supplyPct/e.circPct/d.top1Top2HoldSupplyPct/d.top1Top2HoldCircPct/d.top3HoldCircPct/d.creatorPeakHoldSupplyPct/d.sameBlockHoldCircPct/d.equalBandHoldCircPct/d.clusterRoundTripPct/d.clusterRoundTripSellPct/b.sellBnb/c.buyBnb/c.amt`、`p.toExponential`（priceArc first/ath/last、tick priceBnb）、`x.toExponential`（fmtBnbFine `{}`/`[]`）。
  - 求值序反例均一致：`exactEqualBlockClusters[].amt` 先于 `d.exactEqualBlockBuyPct`；cluster `b.sellBnb` 先于 `c.buyBnb` 先于 `d.clusterRoundTripPct`；`priceArc` first→ath→last；tick bnb→priceBnb；`top1` 在 `top2` 前；supply 在 circ 在 buy/sell 前；`undefined` 值进入未 null 守卫抛 `Cannot read properties of undefined (reading 'toFixed')`。
  - `pull.rs::build_digest` 用 JS `+`（`js_add`）累加，字符串拼接后抛 `buyBnb`/`sellBnb` TypeError；`contract.rs::write_row` Err 分支：`stats.write_failed += 1`、`log("error", "落库失败（行丢，loud 留痕） | {token} {message}")`、直接 return（不 insert、不 mark `prompt_written`）。
  - `svc_indep.cjs` writeRow 14 例全一致（原 6 + 新 8）。关键实测：
    - buy `bnb_amount:"abc"` / object / `[0.1]`：`rowsWritten=0, writeFailed=1, persistSkipped=0, inserts=0, prompt=0`，日志 `CheatCheck 落库失败（行丢，loud 留痕） | 0xtok buyBnb.toFixed is not a function`；
    - sell `bnb_amount:"abc"`：同上但日志 `sellBnb.toFixed is not a function`；
    - 首调用正常 + 次调用 buy string：`rowsWritten=1, writeFailed=1, inserts=1, prompt=1` + 同款错误日志；
    - `true`/`null`/`-0.1` 金额：JS `0+true=1`、`null||0=0`、负数均正常落库，与 Rust 一致。
- **非阻塞残余（手工 malformed-derived，正常 `buildSnapshotFromRows` 管道产物不可达）**：
  1. `burstExitWaveBuyBnb` 为 truthy 非 Number（`"3"`/true/`[1]`）时，JS `>0` 强制成立后 `fmtBnb` 抛 `x.toFixed is not a function`；Rust 守卫 `matches!(Number n if n>0)` 落入孤儿分支不抛（`burstLastGapSec=31` 下 state 8920 vs JS throw）。零买入分支 `burstWaveNetBnb="-2"` 同样（`<0` 仅 Number 匹配）。正常管道若任一买行为非 number，必先污染 `totalBuyBnb` 并在首个 `fmtBnb(totalBuyBnb)` 两边同抛，故仅手工构造 derived 触发。
  2. `creatorWallet=null` 且 `holdingsProfile[].w=null`：JS `e.w === (d.creatorWallet || '')` 为 `null===''`→false 渲染创建者行；Rust 直接 `js_strict_eq(e.w, creatorWallet)`→null===null true 跳过该行。正常管道 `holdingsProfile[].w` 来自钱包键恒字符串。
  3. 结构非数组（`exactEqualBlockClusters`/`clusterRoundTrips`/`blocks`/`ticks`/`wallets` 为对象或字符串）：JS 抛 `cls.slice is not a function`/`...is not iterable` 等，Rust 当空数组继续；同属手工畸形快照，`buildSnapshotFromRows` 固定产出数组。

### 7.5 B4 收口与 B5（阻断项）

- **已闭合**：
  - `rust/crates/richer-analysis/src/cheat_service/af_compat.rs`、`fa_projection.rs` 从 b02 删除（`test -f` 不存在；源码无 `af_compat`/`fa_projection` mod）。
  - `cheat_service/mod.rs:22-24`：`pub use crate::factor_checks::act_front::act_front_route;`、`use crate::factor_checks::act_judge::{judge_act_front_factor, judge_act_front_factor_full, ACT_JUDGE_VERSION};`；`:110` `judge_cheat_factor_default()` 走 `crate::factor_checks::responders`。
  - 独立探针 `judgeCheatFactor(null,null)` → JS/Rust 同为 `TypeError: Cannot read properties of null (reading 'ruleset')`；`judgeCheatFactor(null,{})`、`undefined` 与 JS 全一致；旧 120 fuzz derived / 720 actFrontRoute / AF full judge 在 b02 探针全 PASS。
  - `tests/support/cheat_fa_projection_reference.rs` 头部声明 TEST-ONLY；仅由 `tests/cheat_fixtures_parity.rs`/`tests/cheat_service_units.rs` `#[path] mod` 引入，`src/` 无引用，生产 `richer-analysis` 不依赖 `richer-fa`；生产 owner `richer-fa/src/injections.rs::project_cheat` + `price_back.rs` 由 workspace `t4h_units`（13 tests，含 `t4h_cheat_projection_full_and_retired_passthrough`/`t4h_default_golden_and_own_properties`/`t4h_anchor_full_build_trajectory_and_apis`）与 `t4b/t4h` fixture parity 覆盖并通过。`fa_projection_shape.json` 5 ops 仍由测试 oracle 重放（非生产 richer-fa 直测），已登记为非阻塞归属观察项。
- **B5（阻断，B4 收口残留）owner 单一真相源仍有重复常量/fn**
  - 位置：`rust/crates/richer-analysis/src/cheat_service/types.rs:30-35` 仍 `pub const CHEAT_FACTOR_VERSION: &str = "CF1"; pub const ACT_FRONT_FACTOR_VERSION: &str = "AF3"; pub fn factor_model(version: &str) -> String { ... }`；`:428`/`:438` `version_js`/`version_key_str` 读本地 `CHEAT_FACTOR_VERSION`；`pub use types::*`（`mod.rs:30`）对外导出。`ACT_FRONT_FACTOR_VERSION`/`factor_model` 在 cheat_service 内无使用点。
  - Spec 依据：§14.1 L1091「`CHEAT_FACTOR_VERSION='CF1'` / `ACT_FRONT_FACTOR_VERSION='AF3'` / `ACT_JUDGE_VERSION='AF3'` 归 factor-checks §3.5（`factor_responders.rs`/`act_judge.rs`）——**不重复列 AF3**」；§14.1 L1090 跨 owner 引用不复制；JS `CheatCheckService.js:96` 从 `./factor-responders` 导入 `CHEAT_FACTOR_VERSION, ACT_FRONT_FACTOR_VERSION`（单一源）。
  - 最小反例（静态）：`grep -n 'pub const CHEAT_FACTOR_VERSION\|pub const ACT_FRONT_FACTOR_VERSION\|pub fn factor_model'` 命中 owner `factor_checks/responders.rs:13/14/25` 与 `cheat_service/types.rs:30/31/33` 两处；行为当前恰好同值（"CF1"/"AF3"/`factor@`）故现有 fixture 不暴露；但下次 owner bump 时 `CheatCheckService._version`/`question_version` 不会跟随 `judge_cheat_factor` 的 `model`，将产生版本域漂移。
  - 期望：删除 `types.rs` 三个定义，改由 `crate::factor_checks::responders::{CHEAT_FACTOR_VERSION, ACT_FRONT_FACTOR_VERSION, factor_model}` 引用/再导出（`mod.rs` 加 import；`pub use types::*` 测试命名不受影响）；在 `cheat_service_units.rs` B4 源码锁补断言无本地常量/fn 定义。修复后无需改 fixtures（行为/output 不变）。

### 7.6 Fixtures 独立复验（b02）

- Recorder：`NODE_PATH=… TZ=UTC node scripts/rust-parity/record-m3-cheat-fixtures.cjs --out /private/tmp/qa-b02-fixtures-regen --self-check` → **exit 0**，`自检通过：595 expectIds 全部重放一致 + 字节不变 + 无路径泄漏`；9 个 domain all `✓ 重放一致`/`✓ 字节不变`。对提交快照 fixtures 逐文件 `cmp`（含 `index.json`）全部一致，0 字节差异。
- 独立元数据（不依赖 recorder/index 自述）：9 文件 / 29 fixtures / 595 ops / 595 expectIds / 16 jsOnly / 3,671,575 bytes（较首验 583 ops / 3,632,033 bytes +12 ops / +39,542 bytes）。文件分布：snapshot_zeroday 7、snapshot_micro 77、state_builder 24、mapper 32、grade 133、shadow 33、service_exemption 153（jsOnly 1）、service_v2 131（jsOnly 15）、fa_projection 5；纯函数 306 ops + service/fa 273 ops = 579 可执行 + 16 jsOnly = 595。
- `expectIds` 与 flatten ops 顺序/集合一致、`jsOnlyExpectIds` 与 `op.jsOnly===true` 一致；16 jsOnly 明细：`service_exemption.json:cd410_service_end_to_end_jsOnly` + `service_v2.json` 15（14 个 `flow_*` v1 状态机 + `bootstrap_history_query_and_recovery`），测试断言 `skipped==16 / ran==273`、pure `skipped==0 / ran==306`，总计 579+16=595，不静默。
- 独立 hash 校验：9 文件 bytes/sha256 与 `index.json` 一致；`specSha256=172b9b7daf...` 与 b02 spec 一致；19 个唯一 `sourceSha256` 既等于 `git show 093732b3:<rel>` 也等于 b02 快照文件实测；无 `/private/tmp`、`/Users`、`rec-work` 路径泄漏；`baselineCommit=093732b3`。`index.json` 顶层 `files` 9 项 bytes/sha 全部匹配。
- 新 fixtures 覆盖：`state_hold_sec_nan`、`state_string_bnb_throws`、`state_buildSnapshot_top1_string_throws`、4 个 `state.fmtSingle_*_throws`、`strongbacker_rule_SB1` 4 个新例、`writeRow_string_bnb_typeerror`。

### 7.7 全量回归 / 红线 / JS 基线

| 命令（隔离快照 `/private/tmp/qa-m3-cheat-b02e7bd0/rust`） | 结果 | 备注 |
|---|---|---|
| `RUSTFLAGS="-D warnings" cargo test -p richer-analysis --offline -- --test-threads=2` | **exit 0**，140 passed / 0 failed / 0 ignored（22 test binary + doctest 0） | 24 条 `test result: ok`；richer-analysis 0 rustc warning |
| `RUSTFLAGS="-D warnings" cargo test -p richer-core -p richer-strategy --offline -- --test-threads=2` | **exit 0**，254 passed / 0 failed / 1 ignored（既有 `jsnum dump_fuzz_samples`） | 0 warning |
| `CARGO_TARGET_DIR=… cargo test --workspace --offline -- --test-threads=2` | **exit 0**，908 passed / 0 failed / 3 ignored（`m2_perf` 2 bench + `jsnum dump_fuzz_samples`） | 107 test binaries；仅 4 条非本片 warning（richer-engine `m5_factor_adapter` unused import、`m5_hard_exit` unused mut；richer-config/richer-web manifest unused dep richer-core），目标 crate 0 warning；含 t4b/t4h 等 richer-fa 全量 |
| 生产 cheat 源码静态红线（14 文件：cheat_grade/mapper/shadow/state_builder + cheat_snapshot/* + cheat_service/*） | **0 命中** | `.unwrap(/.expect(/panic!/unreachable!/todo!/unimplemented!/unsafe/SystemTime/Date.now/.round()`；Gate0 扫描无 JevClient/cheat-questions/LLM/reqwest/tokio/http；`richer-analysis/Cargo.toml` 依赖仍仅 5 项，b02 未改 Cargo.toml/lock |
| JS 基线 12 测试（快照内） | **全部 exit 0** | `_test_cheat_detection_lib` 660、`_test_cheat_grade` 142、`_test_cheat_shadow_judge` 22、`_test_act_judge` 32、`_test_stall_restart` 73、`_test_act_front_gate` 74、`_test_factor_responders` 136、`_test_gate_layer` 120、`_test_cheat_detection_service` 200、`_test_cheat_gate_engine` 181、`_test_cheat_crew_roster` 17、`_test_cheat_market_reset` 20 |
| JS 语义 diff | **0** | `git diff --name-only 093732b3..b02e7bd0` 与 `..HEAD` 对 `src/market-analysis`、`FourMemeFactorAggregator.js`、`gate-layer/AbstractTradingEngine`、`config/`、`scripts/cheat-detection/`、目标 12 测试均 0 文件 |
| b02 变更范围 | 18 文件，仅 rust/richer-analysis、tests/support（oracle 迁移）、fixtures、rust-parity harness/recorder | 未改 spec、Cargo 依赖、JS 源 |

独立探针复跑汇总（b02，均直接调 `richer_analysis` 库，不经 harness）：`probe.cjs` 17 checks / 0 failed / 2267 calls（zeroday snapshot/state、golden42 28/42 与 23/11/8、CD410、57/33 白名单、59 键 JS 基线、mapper、state 边界、shadow、strongbacker 100 fuzz、grade 150 fuzz、snapshot 120 fuzz、AF 120 fuzz + 720 routes、exemption 150 fuzz）；`svc_indep.cjs` 5 checks / 0 failed（writeRow 14 例）；`micro_fuzz.cjs` 4 checks / 0 failed（weird snapshot 200 bad=0，state 25 bad=0）；`top_state_fuzz.cjs` state fuzz 200 bad=0 + mapper/levels/grade 120 bad=0（仅既有 `options=null` DIFF）；`sr_test.cjs` PASS true；`b1234_targeted.cjs` 97 checks / 95 pass / 2 fail（上述 2 个手工 quirk）；`edge_probe.cjs` 14 例中 10 例 diff（手工结构非数组/非数值真值）。

### 7.8 非阻塞遗留更新（复验 2）

- 首验 §4.1–§4.14 仍有效（famous roster `include_str!`、布局差异、`compute_derived` 吞错、`options=null`、mapper 非 schema 边缘、Gate0 合成返回、query plan seam、错误文案边界、`_test_cheat_mem_pull_ticks` 未跑等）。
- 新增非阻塞：§7.4 的 3 类手工 malformed snapshot/derived quirk（`burstExitWaveBuyBnb`/`burstWaveNetBnb` 非数值真值与零分支、`creatorWallet||''`、结构字段非数组）；均需手工构造，正常 `buildSnapshotFromRows` 产物不触发；建议按 JS 收紧守卫或登记 `divergence.json`。
- `fa_projection_shape.json` 的 Rust 侧 parity 仍走测试 oracle `tests/support/cheat_fa_projection_reference.rs`，不是生产 richer-fa 直测（生产由 richer-fa `t4h`/`t4b` 覆盖）；B4 允许测试 oracle，但建议后续把 fixture 迁到 richer-fa 或标注引用关系。
- 测试注释小漂移：`tests/cheat_fixtures_parity.rs:711` 注释仍写「583 ops」，下两行断言已为 595；建议随 B5 一起改注释。
- 文档/台账待同步：`docs/rust-migration/ledger.json` 仍 `cheat-analysis FAIL B1–B4`、`fixture-index.json` 仍写 cheat `583 ops`（实为 595）；`test-matrix.json` cheat 条目/`smallFixtures`/`divergence.json` 尚未收口，需在 B5 修复后随报告一并更新。

### 7.9 复验 2 复现命令

```bash
# 快照
git archive b02e7bd0 | tar -x -C /private/tmp/qa-m3-cheat-b02e7bd0
# Rust 测试（target /tmp，离线）
source "$HOME/.cargo/env"; cd /private/tmp/qa-m3-cheat-b02e7bd0/rust
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-b02-target RUSTFLAGS="-D warnings" \
  cargo test -p richer-analysis --offline -- --test-threads=2            # 140 passed
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-b02-target RUSTFLAGS="-D warnings" \
  cargo test -p richer-core -p richer-strategy --offline -- --test-threads=2  # 254 passed
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-b02-target \
  cargo test --workspace --offline -- --test-threads=2                   # 908 passed / 3 ignored
# Recorder 自检 + 字节
cd /private/tmp/qa-m3-cheat-b02e7bd0
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC \
  node scripts/rust-parity/record-m3-cheat-fixtures.cjs --out /private/tmp/qa-b02-fixtures-regen --self-check
for f in rust/fixtures/analysis/cheat/*.json; do cmp "$f" "/private/tmp/qa-b02-fixtures-regen/$(basename "$f")" || echo DIFF; done
# 独立 JS/Rust 探针（b02）
cd /private/tmp/qa-cheat-probe-b02/js
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node probe.cjs         # 17/0
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node svc_indep.cjs     # 5/0（writeRow 14）
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node micro_fuzz.cjs    # 4/0
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node top_state_fuzz.cjs # state 200 bad=0
NODE_PATH=/Users/nobody1/Desktop/Codes/richer-js/node_modules TZ=UTC node b1234_targeted.cjs # 97 checks / 2 手工 quirk
```

### 7.10 复验 2 下一步

1. 修 B5：`cheat_service/types.rs` 删除 `CHEAT_FACTOR_VERSION`/`ACT_FRONT_FACTOR_VERSION`/`factor_model` 本地定义，统一引用 `factor_checks::responders`（或再导出）；补 B4 源码锁；建议同时修状态守卫 3 类 quirk 或登记 `divergence.json`，并改 `cheat_fixtures_parity.rs:711` 注释 583→595。
2. 同步 `ledger.json`（cheat 595 ops / QA 结论）、`test-matrix.json`、`fixture-index.json`、`divergence.json`、README/active-surface。
3. B5 修复后重跑：`cargo test -p richer-analysis`（140+）、`-p richer-core -p richer-strategy`、workspace；fixtures 无需重录（行为不变）但可复跑 recorder `--self-check` 与探针；届时可更新为 **PASS**。

---

## 8. 复验 3（commit `0ae868f2`）：B5 owner 常量收口复核

- 验证对象：`0ae868f2`（父 `64ebb057`；commit 标题 `fix(rust-analysis): factor-checks QA B1-B3 (-Inf famous guard, actFront pull TypeError, constants owner)`；8 文件，含作弊相关 `cheat_service/types.rs`、`cheat_service/mod.rs`、`factor_checks/responders.rs` 及 `factor_checks_units.rs` 新源码锁）。隔离快照 `/private/tmp/qa-m3-cheat-0ae868f2`（`git archive 0ae868f2`）。
- 验证环境：复用 `/private/tmp/qa-m3-cheat-b02-target`（`CARGO_BUILD_JOBS=2`、`--offline`、`RUSTFLAGS="-D warnings"`）；未改工作树代码/spec/fixtures，未 commit（仅更新本报告）。
- **复验 3 结论：FAIL（B5 部分闭合：版本常量本地字面量已清除且 version 字段引用 owner；仅剩 `cheat_service/types.rs:32` 本地 `factor_model` 重复，及源码锁未覆盖该函数）。**

### 8.1 核对表

| 核对项 | 结论 | 实测证据 |
|---|---|---|
| `types.rs` 本地 `CHEAT/ACT_FRONT_FACTOR_VERSION` 字面量 | **PASS（闭合）** | `cheat_service/types.rs:30` 已删两条 `pub const ... = "CF1"/"AF3"`，改为 `pub use richer_strategy::strategy::constants::{ACT_FRONT_FACTOR_VERSION, CHEAT_FACTOR_VERSION};`；`grep 'pub const CHEAT_FACTOR_VERSION\|pub const ACT_FRONT_FACTOR_VERSION'` 在 src 内无命中（仅 tests 源码锁断言字符串含该文本） |
| 常量 owner 单一真相源 | **PASS** | 唯一定义=`richer-strategy/src/strategy/constants.rs:25-27`（`CHEAT_FACTOR_VERSION="CF1"`, `ACT_FRONT_FACTOR_VERSION="AF3"`, `BUY_POINT_FACTOR_VERSION="BPF3"`）；`factor_checks/responders.rs:13-16` 与 `cheat_service/types.rs:30` 均为 `pub use`（非字面量）；`factor_checks/registry.rs` `FACTOR_PREBUY_VERSION` 也 re-export；`factor_checks/eval.rs` 不再写 `"FP183"` 改 `FACTOR_PREBUY_VERSION` |
| `version_js` / `version_key_str` 引用来源无漂移 | **PASS** | `cheat_service/types.rs:425-438`：`version_js` 用 `JsVal::str(CHEAT_FACTOR_VERSION)`、`version_key_str` 用 `CHEAT_FACTOR_VERSION.to_string()`；该名来自 L30 `pub use richer_strategy::strategy::constants::CHEAT_FACTOR_VERSION`（非本地常量），与 owner 同符号；测试 `cheat_service_units.rs:185` 断言 `version_js()=="CF1"`、`:1116` 断言 row `question_version=="CF1"`，全量单测通过 |
| cheat_service 其它本地版本字面量 | **PASS** | `grep -rn '"CF1"\|"AF3"\|"BPF3"' rust/crates/richer-analysis/src/cheat_service` 仅命中 `mod.rs:7` 注释，无代码字面量；`mod.rs:24/250/317` 使用 owner `factor_checks::act_judge::ACT_JUDGE_VERSION`（见 §8.3 注） |
| **`factor_model` 归属/本地重复** | **FAIL（B5 残余阻断）** | JS owner：`src/market-analysis/factor-responders.js:52` 定义 `factorModel(version) { return \`factor@${version}\`; }`、`:160` 导出；`CheatCheckService.js:96` 只导入 `judgeCheatFactor/judgeActFrontFactor*/CHEAT_FACTOR_VERSION/ACT_FRONT_FACTOR_VERSION`，不导入 factorModel。Rust owner：`factor_checks/responders.rs:24-26` 同名函数 + `factor_checks/mod.rs:53`、`buy_point/responder.rs:4` 再导出。**但 `cheat_service/types.rs:32-34` 仍本地定义 `pub fn factor_model(version: &str) -> String { format!("factor@{}", version) }`**（重复 owner，且经 `mod.rs:30 pub use types::*` 对外导出于 `cheat_service::factor_model`）；该本地函数无消费方（src 内仅 responders 与 types 两个定义；tests 仅调用 `factor_checks` owner 的 `factor_model`） |
| 新增源码锁检查 | **部分覆盖，未锁 factor_model** | `factor_checks_units.rs:1168-1230` `version_constants_reexport_richer_strategy_owner`：断言各常量值 == `richer_strategy::strategy::constants` owner；锁 `responders.rs`/`cheat_service/types.rs` 无 `pub const CHEAT_FACTOR_VERSION/ACT_FRONT_FACTOR_VERSION` 且含 `richer_strategy::strategy::constants`；锁 `registry.rs` 无 `pub const FACTOR_PREBUY_VERSION`、`eval.rs` 无 `"FP183"`。**未断言 `//! types.rs` 无 `pub fn factor_model`，也未断言 `version_js`/`version_key_str` 引用符号**；定向跑该测试退出 0（1 passed） |
| `richer-analysis` 回归（0ae 快照） | **PASS** | `RUSTFLAGS="-D warnings" cargo test -p richer-analysis --offline -- --test-threads=2` → **exit 0**，143 passed / 0 failed / 0 ignored（24 result lines，23 test binaries，0 warning）；含 `cheat_service_and_fa_fixture_parity`（273+16 jsOnly）、`cheat_pure_modules_fixture_parity`（306）、`cheat_service_units`、`cheat_state_builder_units`、`factor_checks_units` 13 tests |
| 0ae 改动范围/无回归面 | **PASS（仅作弊侧检查）** | 相对 b02：`git diff --name-only` 对 `rust/fixtures/analysis/cheat`、`scripts/rust-parity/m3-cheat-*`、`src/market-analysis/cheat*`/`CheatCheckService.js`/`factor-responders.js`、cheat-analysis/factor-checks spec 均为空；0ae 自身仅 8 文件（含与 B5 无关的 factor-checks B1–B3 修复、`mod.rs` `pull_v` null 守卫）；fixtures 未改无需重录；未重跑 workspace（richer-analysis 全量已覆盖本片，b02 workspace 结果见 §7.7） |

> 说明：`richer_strategy::strategy::constants` 被 `factor-checks.md:1049/1367/1386` 指定为版本常量权威（本 crate 不复制常量定义），`factor_checks::responders` 与 `cheat_service::types` 均仅 re-export，满足单一来源；但 cheat-analysis spec §14.1 L1091 仍写「跨 owner 归 factor-checks §3.5」——措辞应按实施现状同步为「权威 richer-strategy::strategy::constants，经 factor-checks 再导出」（文档同步项，非行为阻断）。JS 行为与当前值（CF1/AF3）仍逐字一致。

### 8.2 B5 残余阻断项（最小反例/期望/spec 依据）

- **事实**：`rust/crates/richer-analysis/src/cheat_service/types.rs:32-34` 仍存在本地 `pub fn factor_model`，实现与 `factor_checks/responders.rs:24-26` 相同；JS `factor-responders.js` 是该函数唯一 owner（`CheatCheckService` 不导入它，仅消费 `j.model`）。
- **Spec 依据**：cheat-analysis.md §11.1 L974「**跨 owner 仅引用，不在本模块迁移/对拍**：… `buildFactorObservation`/`factorModel` 归 `factor-checks.md` §3.5（`factor_responders.rs`/…）」；§14.1 L1090「**本 spec 不创建 … `factor_responders.rs` 副本**」；factor-checks.md §3.5/§12.1 导出清单含 `factorModel`。
- **风险**：当前两处实现 bit 相同因而不暴露；但本模块导出 public `cheat_service::factor_model` 是第二份定义，若 owner 调整 `factorModel`（模型串格式/版本语义），此处会静默漂移；同时新增源码锁未覆盖，回归时无法自动发现。
- **最小修复**：删除 `types.rs:32-34` 本地函数，改为 `pub use crate::factor_checks::responders::factor_model;`（保留对外路径则由此再导出；无消费方也可直接删）；在 `version_constants_reexport_richer_strategy_owner` 补 `assert!(!cheat_types_src.contains("pub fn factor_model"))`（若选择 re-export，再断言 `cheat_types_src.contains("factor_checks::responders::factor_model")`），可选补断言 `version_js`/`version_key_str` 片段使用 `CHEAT_FACTOR_VERSION` 且无 `"CF1"` 字面量。此改动不改变任何行为/fixtures。
- **非阻塞观察（owner 侧）**：`factor_checks/act_judge.rs:12` 仍有 `ACT_JUDGE_VERSION="AF3"`（factor-checks spec L1379 文件布局明确列归 act_judge）且 `:673/:688` 两处 `"factor@AF3"` 字面量；cheat_service `mod.rs:250/317` 的 `version` 字段使用 `ACT_JUDGE_VERSION`（JS 用 `ACT_FRONT_FACTOR_VERSION` 同值 "AF3"）。按 factor-checks spec 当前固定值行为一致，属 owner 内部常量命名，未计入 cheat B5；若未来 AF3 bump，需 owner 一起同步（建议后续统一经 `factor_model(ACT_FRONT_FACTOR_VERSION)` 或常量引用）。

### 8.3 复验 3 结论与下一步

- **B5 状态**：版本常量本地字面量部分**已闭合**（`types.rs:30`/`responders.rs:13` re-export `richer-strategy::strategy::constants`，`version_js`/`version_key_str` 引用同一 owner 符号、无本地 `"CF1"/"AF3"` 字面量）；**`factor_model` 本地重复仍未闭合**，且源码锁未覆盖 → 综合仍 **FAIL**。
- 下一步（仅一项小修）：`cheat_service/types.rs` 改为复用 `crate::factor_checks::responders::factor_model`（或删除）；补源码锁断言；同步 cheat-analysis spec L1091 与 `mod.rs:7` 注释关于 richer-strategy 权威的表述；重跑 `cargo test -p richer-analysis --offline`（预期仍 143 passed）与锁测试即可改判 **PASS**。fixtures/JS 无需改动。

复现命令：

```bash
git archive 0ae868f2 | tar -x -C /private/tmp/qa-m3-cheat-0ae868f2
source "$HOME/.cargo/env"; cd /private/tmp/qa-m3-cheat-0ae868f2/rust
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-b02-target RUSTFLAGS="-D warnings" \
  cargo test -p richer-analysis --offline -- --test-threads=2            # 143 passed / 0 failed / 0 warning
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-b02-target RUSTFLAGS="-D warnings" \
  cargo test -p richer-analysis --offline --test factor_checks_units \
  version_constants_reexport_richer_strategy_owner -- --exact             # 1 passed
grep -rn 'pub const CHEAT_FACTOR_VERSION\|pub const ACT_FRONT_FACTOR_VERSION\|pub fn factor_model' \
  crates/richer-analysis/src crates/richer-strategy/src                 # 仅 richer-strategy 常量定义 + responders/types 两处 factor_model
```

---

## 9. 复验 4（commit `6d2a5129`）：B5 闭合复核与最终判定

- 验证对象：`6d2a5129`（`fix(rust-analysis): cheat B5 factor_model re-export from factor-checks owner`，父 `fb364280`；仅 3 文件：`cheat_service/types.rs` 6 行、`tests/cheat_service_units.rs` 8 行、`tests/factor_checks_units.rs` 14 行；+24/-4）。隔离快照 `/private/tmp/qa-m3-cheat-6d2a5129`（`git archive 6d2a5129`）。
- 验证环境：cargo target 复用 `/private/tmp/qa-m3-cheat-b02-target`（`CARGO_BUILD_JOBS=2`、`--offline`、`RUSTFLAGS="-D warnings"`）；只读审查 + `richer-analysis` 全量测试；只改本报告、未 commit。
- **复验 4 结论（最新）：PASS（B1–B5 全部闭合）**。

### 9.1 核对表

| 核对项 | 结论 | 证据 |
|---|---|---|
| B5 `factor_model` 本地重复 | **PASS（闭合）** | `cheat_service/types.rs:31-32` 已删除本地 `pub fn factor_model`，改为 `/// factorModel(version): single owner is factor_checks::responders` + `pub use crate::factor_checks::responders::factor_model;`；全 workspace 扫描 `pub fn factor_model\|fn factor_model` 仅 `factor_checks/responders.rs:24`（另有源码锁中 `contains("pub fn factor_model")` 断言字符串）；`cheat_service`/`responders.rs` 内 `format!("factor@` 仅 owner `responders.rs:25` 一处 |
| 同符号导出 / public 路径 | **PASS** | `cheat_service/mod.rs:30` `pub use types::*` 使 `richer_analysis::cheat_service::factor_model` 与 owner 同符号；`cheat_service_units.rs:190-198` 新增断言 `cheat_service::factor_model("CF1") == factor_checks::responders::factor_model("CF1")` 且 `== "factor@CF1"`；`factor_checks_units.rs:1237-1239` 新增 `cheat_service::factor_model("X") == factor_model("X") == "factor@X"` 并通过 |
| 版本常量 / `version_js` / `version_key_str` | **PASS** | 常量仍单一定义于 `richer-strategy/src/strategy/constants.rs:25-27`，`types.rs:30` 与 `responders.rs:13-16` 仅 re-export；`types.rs:425-438` `version_js`/`version_key_str` 使用 `CHEAT_FACTOR_VERSION`（owner 符号，无本地字面量）；源码锁新增精确断言 `contains("JsVal::str(CHEAT_FACTOR_VERSION)")` / `contains("CHEAT_FACTOR_VERSION.to_string()")`；`cheat_service_units.rs:185-190` 补 `version_key_str()=="CF1"` 与 false 分支 `"null"` |
| 源码锁补强 | **PASS** | `factor_checks_units.rs:1224-1246` 已加 `!cheat_types_src.contains("pub fn factor_model")`、`!cheat_types_src.contains("format!(\"factor@{}")`、`contains("crate::factor_checks::responders::factor_model")`、version_js/key_str 引用检查、`mod.rs` `pub use types::*` 检查及同符号/值断言；旧的本地实现文本会被 `contains("pub fn factor_model")` 与 `format!("factor@{}` 两条同时捕获 |
| 重复实现 / 本地字面量扫描 | **PASS** | 全局扫描：`pub fn factor_model` 仅 `factor_checks/responders.rs:24`；`pub const CHEAT_FACTOR_VERSION/ACT_FRONT_FACTOR_VERSION`（src）仅 `richer-strategy::strategy::constants.rs:25-26`；`cheat_service` 无 `"CF1"/"AF3"/"BPF3"` 字面量（仅 `mod.rs:7` 注释）；`factor_checks/act_judge.rs` 的 `ACT_JUDGE_VERSION="AF3"` 与 `"factor@AF3"` 为 §8.2 已登记 owner 观察项（本次未改，非 cheat_service 重复） |
| 回归（`richer-analysis` 全量） | **PASS** | `RUSTFLAGS="-D warnings" cargo test -p richer-analysis --offline -- --test-threads=2` → **exit 0**，**143 passed / 0 failed / 0 ignored**（24 result lines / 23 test binaries，0 rustc warning）；含 `cheat_fixtures_parity`（306+273+16 jsOnly）、`cheat_service_units`、`factor_checks_units`（13 tests，含 `version_constants_reexport_richer_strategy_owner`）与全部 cheat 单测 |
| 改动范围/fixtures/JS | **PASS** | `6d2a5129` 仅 3 文件；`git diff --name-only b02e7bd0..6d2a5129` 对 cheat fixtures、rust-parity cheat harness/recorder、`src/market-analysis/cheat*`/`CheatCheckService.js`/`factor-responders.js`、cheat/factor-checks spec 均为 0；fixtures 595 ops 未变无需重录；JS 基线/语义 diff 仍 0 |

### 9.2 B5 闭合说明

- `0ae868f2` 已把 `CHEAT_FACTOR_VERSION`/`ACT_FRONT_FACTOR_VERSION` 统一到 `richer-strategy::strategy::constants`（经 `factor_checks::responders`、`cheat_service::types` 再导出），消除了本地常量字面量；本次 `6d2a5129` 进一步删除 `cheat_service/types.rs` 本地 `factor_model` 定义，改为 `pub use crate::factor_checks::responders::factor_model;`，与 JS `factor-responders.js:52/160`、Rust owner `factor_checks/responders.rs:24` 一致。
- 源码锁与行为断言双覆盖：静态锁锁定「无本地 `pub fn factor_model`/无 `format!("factor@{}` 本地模板/含 re-export 路径/含 mod `pub use types::*`/version 两方法引用 `CHEAT_FACTOR_VERSION`」；运行时断言 `cheat_service::factor_model` 与 `factor_checks::responders::factor_model` 同符号输出与字面值 `factor@CF1`/`factor@X`；`version_js`/`version_key_str` 断言 CF1/null。
- 本次不改变任何运行时输出：修复前本地 `factor_model` 与 owner 实现相同，且无业务调用点；fixtures/JS 无需重录或对拍重跑。

### 9.3 最终判定与遗留

| 阻断项 | 状态 |
|---|---|
| B1 strongbacker NaN/非数值 `>=` | 已闭合（复验 2，§7.2） |
| B2 state holdSec NaN 保留 | 已闭合（复验 2，§7.3） |
| B3 fmt*/buildCheatState/writeRow TypeError/落库失败 | 主路径闭合（复验 2，§7.4；手工 malformed-derived 3 类 quirk 为非阻塞） |
| B4 af_compat/judge/fa_projection owner 收口 | 主件闭合（复验 2，§7.5；测试 oracle 仅测试） |
| B5 常量/factor_model owner 单一真相源 | 已闭合（复验 3 常量 + 复验 4 `factor_model`） |

- 最终结果：**PASS**（M3 cheat-analysis B1–B5 全部闭合；`richer-analysis` 143 passed / 0 failed / 0 warning；fixtures 29/595 ops/16 jsOnly 与 JS 基线保持）。
- 仍为非阻塞遗留（不影响本片验收，建议后续随文档/运维批次收口）：§7.8/§9.1 所列 famous roster `include_str!`、布局差异、`compute_derived` 吞错、`options=null`、mapper 非 schema 边界、Gate0 合成返回、query plan seam、手工 malformed snapshot 3 类 quirk；文档/台账（`ledger.json`、`fixture-index.json`、`test-matrix.json`、`divergence.json`、README）与 cheat spec L1091 / `mod.rs:7` 注释中「版本常量归 richer-strategy::strategy::constants」的措辞同步；`factor_checks/act_judge.rs` 的 `ACT_JUDGE_VERSION`/`factor@AF3` owner 观察项。

复现命令：

```bash
git archive 6d2a5129 | tar -x -C /private/tmp/qa-m3-cheat-6d2a5129
source "$HOME/.cargo/env"; cd /private/tmp/qa-m3-cheat-6d2a5129/rust
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-b02-target RUSTFLAGS="-D warnings" \
  cargo test -p richer-analysis --offline -- --test-threads=2            # 143 passed / 0 failed / 0 warning
grep -rn 'pub fn factor_model\|fn factor_model' crates --include='*.rs'   # 仅 responder owner + 源码锁断言
grep -rn 'pub const CHEAT_FACTOR_VERSION\|pub const ACT_FRONT_FACTOR_VERSION' crates \
  --include='*.rs' | grep -v tests                                         # 仅 richer-strategy constants
```



