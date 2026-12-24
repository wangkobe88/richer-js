# QA 独立验证报告：M3 作弊盘检测分析（cheat-analysis）

- 验证人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit `544d99eb`（`feat(richer-analysis): M3 cheat-analysis implementation + buy-point QA B4/B5 fixes`）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；spec `docs/rust-migration/specs/richer-analysis/cheat-analysis.md` r3（sha256 `172b9b7daf5633e0926b8277f9dfedb3706d68d4db844efdd503f717ba643603`，1190 行，QA 预审 PASS）
- 验证环境：`git archive 544d99eb` 导出隔离快照 `/private/tmp/qa-m3-cheat-544d99eb`；所有编译/测试/cargo target 在 `/private/tmp`（`CARGO_TARGET_DIR=/private/tmp/qa-m3-cheat-target`，`CARGO_BUILD_JOBS=2`，`--offline`）；JS 物化只读使用现有 `node_modules`；独立探针程序位于 `/private/tmp/qa-cheat-probe` 与 `/private/tmp/qa-m3-cheat-target/release/qa-cheat-probe`、`svc_probe`；未改动工作树代码/spec/fixtures，未 commit（仅创建本报告）。
- 结论：**FAIL（存在 2 项行为差异阻断项 + 1 项 JS quirk 隐藏兜底阻断项 + 1 项跨 owner 重复实现/归属冲突阻断项）**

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
