# QA 独立验证报告：M2 多窗口实际 182 对拍报告/证据审计（smoke-30m-a / w1 / w2）

- **验证人**：rm-qa（独立验证，不依赖提交方自测结论；本报告只审计报告与证据，**未重跑 182**）
- **日期**：2026-12-25（UTC）
- **验证对象**：
  - 合并提交 `80f60b318063ef4e1c66bdd8451ffb81ea80cc11`（父：`2bc75d544f2b8d7a2e081fe4b030911c47e24254` + `0ec1d01b121e21e3a889ae51a77170469bc68790`）
  - 分支 `feat/m2-multiwindow-runs` @ `0ec1d01b1`（父 `419b12722e9afe25bd0ff8c510b65771e02a18ca`，即报告记录的运行目标提交）
  - 对象文件：`docs/rust-migration/gates/m2-multiwindow-parity-{run-report.md,run-evidence.json,smoke-30m-a-evidence.json,w1-evidence.json,w2-evidence.json,runbook.md}` 与 `scripts/rust-parity/m2-multiwindow-manifest.json`
  - 相关工具（本轮未改，审计复用）：`plan-m2-multiwindow-parity.cjs`、`summarize-m2-multiwindow-parity.cjs`、`compare-backtest.cjs`、`test/_test_rust_parity_multiwindow_plan.cjs`
- **快照 / 基线**：
  - main HEAD（验证开始时按 `git rev-parse main`）= `36b07f3bef97df73a4bdd84cb0f9e734a1557fae`
  - 验证期间并行会话推进 main 至 `f0a46d0c135249be80a59c7617a2fbdaaafbd064`（仅 PM sync r8 文档：README/ledger/test-matrix/fixture-index/pm-sync-r8，无代码改动）；本报告分支已 rebase 到该最新 main，只含本 QA 报告文件
  - 隔离 worktree：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-mw-runs main`（后 checkout `-b qa/m2-multiwindow-runs`）
  - 环境：macOS 15.1.1 arm64；Node `v23.4.0`；未安装/链接 `node_modules`；未运行 cargo（`--offline` 无构建）；**零真实外网 / 零真实 DB / 未访问 182**；未改 main、未 push、未触碰 Desktop 仓库
- **范围限定**：**仅验证「多窗口实际对拍报告/evidence/manifest/runbook 的一致性、算术自洽、诚实性与工具判定逻辑」**。182 上的实际运行、清理、DB 行状态、live 进程未触碰等远程事实仅按报告/evidence 审计（记为 N）；**不构成 M2-T9 / M2 Gate 2 完成，不改变任何 Gate 状态**。

---

## 0. 结论摘要

**结论：PASS（范围限定：多窗口实际对拍报告/evidence 审计，远程未独立重跑；B = 0；N = 7；不构成 Gate 2）**

- **报告/evidence 一致性**：三窗（`smoke-30m-a` / `w1` / `w2`）的窗口、基底 `ba669d12`、9 个实验 id/名称、版本闸门、诊断 diff=0、exact 差异数（506 / 45,472 / 51,872，全部 volatile、semantic=0、complete=true）、行计数、`tradeSignalRef`、里程碑（0/40/57）、完整性 0/0/0 + `completed`、stats/metrics（含 w1 `58 票 39.7% +0.2814 BNB +2.43%`、w2 `84 票 46.4% +2.0351 BNB +11.97%`）、耗时，**逐项与报告一致**；独立重算 exact 分项求和、ignoredHits 差值、里程碑、行 family、计时算术均自洽；`gate2Complete=false` 在 4 个 evidence JSON、manifest、报告均一致；manifest `executedRuns` / `targets[].executed` 与 evidence 一致，planner 未改且单测 PASS（未破坏 planning 语义）。
- **工具/逻辑核对**：summarizer 判定逻辑独立 probe 验证：合成输入 `PASS_DIAG_EQUAL`（rc=0）/ `FAIL_SEMANTIC_DIFF` / `FAIL_COMPLETENESS` / `FAIL_EXACT_NONVOLATILE` / `INCOMPLETE`（`--require-pass` 均 rc=1）、截断归因 `complete=false` 不误判 PASS；用三个窗口 evidence 的数值重建 compare+日志输入，summarizer 全部输出 `PASS_DIAG_EQUAL` 且 exact/volatile/ignored/milestones/stats/metrics 与 evidence 完全一致（rc=0）；三窗 evidence 篡改 16 项全部被独立校验捕获（16/16）。
- **版本误报归因（代码核对）**：`versions.match=false` 的额外 JS token `AF1/FP30/SPT2` 在目标提交源码的日志文本中确有出处（`BacktestEngine.js:834`「AF1 前置门」、`BuyPointCheckService.js:693`「FP30 臂原料」、`AbstractTradingEngine.js:2888`「自 SPT2 起不参与门控」）；`versions.rust` 提取集合恰为期望 6 token（`AF3,BPF3,CF1,FP183,PT333,SPT8`），JS 集合包含全部 6 个且无其它版本常量冲突，**未掩盖真实版本差异**（实际日志已删，属 N5 限定）。`ignoredHits` 比 exact 少 2 经 `compare-backtest.cjs` 走法独立核验：`$.observation` 对象级 ignore 计 1 次 vs exact 三个子字段差异计 3 次（−2），其余忽略路径与 exact 计数恰好对齐（smoke 504/506、w1 45470/45472、w2 51870/51872）。
- **测试/卫生**：两个脚本 `node --check` 通过；`_test_rust_parity_multiwindow_plan.cjs`、`_test_rust_parity_compare.cjs`、`_test_rust_parity_compare_backtest.cjs`（26 checks）全部 PASS；`0ec1d01b1` 仅改报告/evidence/manifest/runbook 7 文件（`80f60b318` 合并相对第一父同样仅这 7 文件）；4 个 evidence JSON 合法且均 ≤~23KB（合计 57,873 B）；无 secret/凭据/完整 URL（正则 0 命中）。
- **诚实性**：报告与 runbook 明示 `gate2Complete=false`、13 目标仅执行 3 个、不构成 M2-T9 / Gate 2、金狗需先建 case 模板、§6 验收清单未勾选；无伪造 PASS、无「未执行却标 executed」。
- **发现（B=0，N=7 均为非阻塞记录/措辞级）**：N1「未执行 10/13」与 manifest `targetsRemaining=9` 口径差（第 10 个是先前已单窗完成的 `wp`，报告/runbook 只列了 9 个名字）；N2 evidence 含 182 宿主绝对路径/IP（无凭据）；N3 性能倍率「2.4–2.5×」实际 2.34×（w1）/2.54×（w2）轻微四舍五入；N4 Rust warm 运行/DB 行状态/缓存与清理事实仅有记录无原始日志/导出可独立复核；N5 版本归因依赖已删日志，且 Rust 源码亦含描述性 SPT2/FP30 文案（提取集合本身无问题）；N6 回放行收益（0.164 / +0.16%）与「收益统计」净额（+0.2814 / +2.43%）口径不同但两侧逐位相同、报告引用准确；N7 报告 §1 182 主机状态/清理细节无法本地核验。

---

## 1. 环境 / HEAD / 提交结构核验

| 项 | 命令 / 证据 | 结果 |
|---|---|---|
| main HEAD | `git -C /Users/nobody1/Codes/richer-js rev-parse main` | `36b07f3bef97df73a4bdd84cb0f9e734a1557fae` |
| 合并结构 | `git show -s --format='%P' 80f60b318` | `2bc75d544…`（第一父）+ `0ec1d01b1…`（第二父） |
| 分支提交父 | `git show -s --format='%P' 0ec1d01b1` | `419b12722e9afe25bd0ff8c510b65771e02a18ca` |
| 分支指向 | `git branch -v feat/m2-multiwindow-runs` | `0ec1d01b1 docs(rust-migration): M2 multi-window parity 3-window run report …` |
| 分支改动范围 | `git diff --name-only 0ec1d01b1^ 0ec1d01b1` | 仅 7 文件：4 evidence JSON + 报告 + runbook + manifest；**零生产代码/零脚本改动** |
| 合并改动范围 | `git diff --name-only 2bc75d544 80f60b318` | 同上仅 7 文件（+2286/−7）；相对分支 `0ec1d01b1` 这 3 个核对文件 diff 为空 |
| 目标可达性 | `git merge-base --is-ancestor 419b12722 0ec1d01b1`、`0ec1d01b1 → 80f60b318`、perf3 `74695aead → 419b12722` | 全部成立；`419b12722` 含 perf3 / TPA active / external watcher 提交 |
| 目标提交之后本地 main 推进 | `git log --oneline 419b12722..2bc75d544`；`git diff --stat 419b12722 2bc75d544` | 仅 docs 与 `rust-collector` external watcher 修复（+对应测试/spec），**未触碰 JS/Rust backtest 代码**（与报告 §1 陈述一致） |
| 目标提交 JS 版本常量 | `git show 419b12722:src/market-analysis/{point-type-router,factor-pre-buy-check,sell-point-type-router}.js` | `POINT_TYPE_VERSION='PT333'`、`FACTOR_PREBUY_VERSION='FP183'`、`SELL_POINT_TYPE_VERSION='SPT8'` |
| 目标提交 Rust 常量 | `git show 419b12722:rust/crates/richer-strategy/src/strategy/constants.rs` | `SPT8 / PT333 / FP183 / CF1 / AF3 / BPF3`（与 evidence `versionGate` 一致） |
| 当前 tree JS 版本 | `require(...)` 实测 | `PT=PT333 FP=FP183 SPT=SPT8` |

---

## 2. 测试与静态检查

| 命令 | 结果 |
|---|---|
| `node --check scripts/rust-parity/summarize-m2-multiwindow-parity.cjs` | 通过 |
| `node --check scripts/rust-parity/plan-m2-multiwindow-parity.cjs` | 通过 |
| `node test/_test_rust_parity_multiwindow_plan.cjs` | **PASS**（exit 0；`PASS _test_rust_parity_multiwindow_plan`） |
| `node test/_test_rust_parity_compare.cjs` | **PASS**（exit 0） |
| `node test/_test_rust_parity_compare_backtest.cjs` | **PASS (26 checks)**（exit 0） |
| 4 evidence + manifest JSON 解析 | 全部合法（`require`/`JSON.parse` 成功）；文件大小：run-evidence 23,078 B、smoke 11,285 B、w1 11,746 B、w2 11,764 B（合计 57,873 B < 60KB）、manifest 20,481 B |
| secret / URL 扫描（7 变更文件） | `sk-`/`api_key`/`secret`/`password`/`private_key`/`bearer`/`SUPABASE`/`ANKR_`/`https?://`/`0x…40位` **0 命中**（仅 runbook 一句「无写/未打印 secret」文字命中关键词）；182 宿主路径 `/home/ubuntu` 与 IP 见 N2 |
| 远程/DB | 未连接 182、未连 Supabase、未跑 cargo、未做任何实验操作 |

---

## 3. 报告 / evidence 逐项一致性审计（独立脚本重算）

### 3.1 三窗核心值（evidence 独立读取 vs 报告）

| 项 | smoke-30m-a | w1 | w2 |
|---|---|---|---|
| 窗口（UTC） | `12-23T00:00:00Z ~ 00:30:00Z`（0.50h） | `12-05T03:19:14Z ~ 12-07T00:00:00Z`（44.68h） | `12-07T00:00:00Z ~ 12-08T16:00:00Z`（40.00h） |
| 基底 / 策略包 | `ba669d12…` / `479f3109…` v185（evidence `versionGate`） | 同 | 同 |
| js / rustWarm / rustFrozen id | `bda3eb72…` / `9df3dbad…` / `ead20666…` | `d7fa2b3f…` / `dfcdc7e6…` / `57184c3f…` | `d6a8fcf1…` / `9798571d…` / `7bd96dd8…` |
| 名称（`m2mw-<id>-<side>-20261225T0515Z`） | 与报告 §2/manifest 逐字一致 | 同 | 同 |
| verdict / diag | `PASS_DIAG_EQUAL` / equal=true, diffCount=0 | 同 | 同 |
| exact diff / volatile / semantic / complete | 506 / 506 / 0 / true | 45,472 / 45,472 / 0 / true | 51,872 / 51,872 / 0 / true |
| `volatileGroups` 独立求和 | **506**（=diffCount） | **45,472**（=diffCount） | **51,872**（=diffCount） |
| `semanticGroups` | `{}`（和 0） | `{}`（和 0） | `{}`（和 0） |
| 行计数（sig / trades / snap / tokenRows / tokenStatuses / perToken） | 1 / 0 / 50 / 133 / 133 / 0 | 695 / 120 / 5,014 / 11,421 / 11,421 / 58 | 1,002 / 176 / 4,638 / 13,628 / 13,628 / 84 |
| 行 js==rust==matched，missing/extra=0 | 7 family 全满足 | 全满足 | 全满足 |
| `tradeSignalRef` | checked=0 diffs=0 | checked=240 diffs=0（=2×120 ✓） | checked=352 diffs=0（=2×176 ✓） |
| `ignoredHits`（diag） | 504（=506−2） | 45,470（=45,472−2） | 51,870（=51,872−2） |
| 里程碑 common / diffs / jsCount / rustCount | 0 / 0 / 0 / 0 | 40 / 0 / 40 / 40 | 57 / 0 / 57 / 57 |
| 完整性（js、rust 各 ERROR/WRITE_FAIL/GATE_EXC，terminal） | 0/0/0 + 0/0/0，completed/completed，ok=true | 同 | 同 |
| 回放 metrics（js=rust） | 信号 1/0，交易 0，debounceFired 1029，preFilterSkipped 191，faPruned 0 | 信号 577/120，交易 120/120/0，debounceFired 130266，preFilterSkipped 16203，faPruned 13010 | 信号 845/176，交易 176/176/0，debounceFired 192234，preFilterSkipped 21004，faPruned 15338 |
| 收益统计行（js=rust 尾部逐字相同） | `0 票 \| 胜率 0.0% \| 净额 +0.0000 BNB \| 收益率 +0.00%` | `58 票 \| 胜率 39.7% \| 净额 +0.2814 BNB \| 收益率 +2.43%` | `84 票 \| 胜率 46.4% \| 净额 +2.0351 BNB \| 收益率 +11.97%` |
| statsMatch / metricsMatch | true / true | true / true | true / true |
| 计时（ms）JS load/replay/total | 1,675 / 847 / 2,633 | 12,859 / 35,165 / 48,518 | 14,090 / 49,744 / 64,377 |
| 计时（ms）Rust frozen load/replay/total | 2,492 / 616 / 3,528 | 8,604 / 82,300 / 92,313 | 13,637 / 126,416 / 142,002 |
| Rust warm replay（仅 run-evidence） | 521 | 87,541 | 129,265 |
| `versions.js` / `versions.rust` / match | 9 token（含 AF1/FP30/SPT2）/ 6 token / false | 同 | 同 |

- 独立脚本还验证：每个窗口的 `loadMs === replayReadyTs − firstTs`、`replayMs === replayDoneTs − startReplayTs`、`totalMs === statsWrittenTs − firstTs` 全部精确成立；`durationMs === timings.replayMs`；run-evidence 的 `runs` 计时/行计数/volatileGroups/ignoredHits/里程碑/完整性/verdict 与对应 per-window evidence 逐键一致；`manifest.targets[].executed` 的 verdict/exactDiff/exactSemanticDiff/diagDiff/completeness/milestones 与 evidence 一致。
- 报告 §3 引用的所有 exact 分组计数与 evidence `volatileGroups` 一致：如 w1 `signals.id` 695、`snapshots.id/created_at` 各 5,014、`tokenRows.id/created_at/updated_at` 各 11,421、`trades.id/signal_id/metadata.signalId/executed_at` 各 120、`experimentStats.calculatedAt` 与 `experimentsWrites.stats.calculatedAt/stopped_at` 各 1、`observation` 3；w2 同构（1,002 / 4,638 / 13,628 / 176）；smoke 与报告一致。
- 报告 §3.4 两条诊断归因均已独立反证（见 §4.3、§4.4）：`ignoredHits` 少 2 的差值与 `versions.match=false` 的来源均与代码逻辑吻合。

### 3.2 `gate2Complete` / 未执行缺口 / 诚实性

- 4 个 evidence JSON、manifest `executedRuns.gate2Complete` 全部为 `false`；报告第 7 行、§6、runbook 第 4 行与 §7 均明示「不构成 M2-T9 / M2 Gate 2 完成」。
- 报告/runbook **未**宣称 Gate 2 完成；runbook §6 验收清单 7 项复选框 `grep -c '[x]' = 0`（全部未勾选）。
- `manifest.targets` 共 **13** 个：本轮 `targetsExecuted` = 3（`smoke-30m-a`,`w1`,`w2`）；`targetsRemaining` = 9（`w3`,`latest-w0..w4`,`golden-dog-68`,`golden-dog-big`,`smoke-30m-b`）；`wp` 为 `done-single-window`（既有单窗完成）。三窗 status=`executed-parity-pass-3sides` 且带 `executed`；其余 9 个保持 `needs-new-rows` / `case-needs-manual-template`，无「未执行却标 executed」。
- 金狗按报告要求标注 `case-needs-manual-template`（需先手工建 case 模板基底）；未伪造金狗结果。
- **planning 语义**：`plan-m2-multiwindow-parity.cjs` 本轮未改；manifest 新增的 `executed` 字段为纯记录，planner 仍仅按 `existing` 计算 `pendingSides`（单测 A 仍断言 w1 `needsNewRows=true`、3 个克隆 step + set-window；case 目标 commit 拒绝等全部 PASS），规划/安全语义未破坏。

---

## 4. 独立 probe（合成判定 / evidence 重建 / 篡改反证）

所有 probe/tamper 在本地临时目录执行，脚本与副本已删除；未修改被测代码/evidence 实体。

### 4.1 summarizer 合成输入判定（CLI `--spec` + `--require-pass`）

| 用例 | 期望 | 实测（rc / verdict / 关键字段） |
|---|---|---|
| P1 正常差异仅 volatile | PASS | rc=0 `PASS_DIAG_EQUAL`；diag=0；exact=17（volatile=17,semantic=0,complete=true）；`gate2Complete=false` |
| P2 语义字段（`gateLayer.pass`）差异 | FAIL_SEMANTIC_DIFF | rc=1 `FAIL_SEMANTIC_DIFF`；diag=1；`semanticGroups={"$.signals[].metadata.gateLayer.pass \| value-diff":1}` |
| P3 Rust 日志注入 `[ERROR]` | FAIL_COMPLETENESS | rc=1 `FAIL_COMPLETENESS`；rust ERROR=2；ok=false |
| P4 预计算 exact 非 volatile 差异 + diag 相等 | FAIL_EXACT_NONVOLATILE | rc=1 `FAIL_EXACT_NONVOLATILE`；exact semantic=1 |
| P5 日志缺失 | INCOMPLETE | rc=1 `INCOMPLETE`；completeness.ok=false |
| P6 exact 截断（diffCount=100, shown=1, complete=false） | 不得 PASS | rc=1 `FAIL_EXACT_NONVOLATILE`；`complete=false, volatileCount=1, diffCount=100` |

### 4.2 用三窗 evidence 数值重建 compare+日志输入跑 summarizer

以 evidence 的 `volatileGroups` 作 `diffGroups`、`diag` 行/关系/`ignoredHits`、`statsLine`、`replay.metrics`、里程碑数与窗口重建输入（非原始导出，仅验证判定与字段重算）：

| 窗口 | rc | verdict | exact diff / vol / sem / complete | diag / ignored | 里程碑 | statsMatch / metricsMatch | 与 evidence 一致 |
|---|---|---|---|---|---|---|---|
| smoke-30m-a | 0 | `PASS_DIAG_EQUAL` | 506 / 506 / 0 / true | 0 / 504 | 0 | true / true | **true** |
| w1 | 0 | `PASS_DIAG_EQUAL` | 45,472 / 45,472 / 0 / true | 0 / 45,470 | 40 | true / true | **true** |
| w2 | 0 | `PASS_DIAG_EQUAL` | 51,872 / 51,872 / 0 / true | 0 / 51,870 | 57 | true / true | **true** |

（此重建使用纯 banner 日志，`versions.match=true`；真实 evidence 的 `versions.match=false` 由 §4.4 代码核对解释。）

### 4.3 `ignoredHits` 少 2 独立复核

`compare-backtest.cjs` 在 `walk` 入口对忽略路径计数一次：exact 看到的 `$.observation.durationMs/maxYieldMs/replayYields` 三个子字段差异（3）在 diag 被 `$.observation` 整体忽略计 1 次 → 恰好 −2；其余忽略路径（`signals[*].id`、`trades[*].id/signal_id/metadata.signalId/executed_at`、`snapshots[*].id/created_at`、`tokenRows[*].id/created_at/updated_at`、`calculatedAt/stopped_at`）每个命中与 exact 子字段差异一一对应。逐窗算术：smoke 504=506−2；w1 45470=45472−2；w2 51870=51872−2，**全部吻合，无未归因差异**。

### 4.4 `versions.match=false` 归因代码核对

- 正则 `\b(?:PT|FP|SPT|CF|AF|BPF)\d+\b` 扫整份日志（`summarize-m2-multiwindow-parity.cjs:251`）。目标提交 JS 源码中存在带这些词干的日志文本：
  - `src/trading-engine/implementations/BacktestEngine.js:834`：`' / AF1 前置门=开'` → `AF1`
  - `src/market-analysis/BuyPointCheckService.js:693`：`（FP30 臂原料，静态快照重启生效）` → `FP30`
  - `src/trading-engine/core/AbstractTradingEngine.js:2888`：`'…自 SPT2 起不参与门控）'` → `SPT2`
- evidence `versions.rust` = `AF3,BPF3,CF1,FP183,PT333,SPT8`（恰为期望的 6 个版本常量）；`versions.js` 为同一 6 个 + `AF1,FP30,SPT2`（9 个），无其它版本号冲突，因此**未掩盖真实版本差异**。
- 限定（N5）：实际日志已随清理删除，无法逐行复看；Rust 源码 `engine_contract.rs:294` 与 `buy_point/service.rs:962` 亦含 SPT2/FP30 描述性文案（可能在 backtest 路径未打印或未触发），但提取集合本身已证明 Rust 仅出现期望 6 token。另注：`versions/stats/metrics/milestones` 不参与 verdict（此前 QA N9），本 evidence 中除 `versions.match` 告警外三者均匹配且报告有解释。

### 4.5 篡改反证（独立校验器，16/16 捕获）

对内存/副本篡改 evidence 与 manifest 后跑独立校验器（基线 0 errors）：

| 篡改 | 捕获 | 篡改 | 捕获 |
|---|---|---|---|
| T1 run-evidence w1 `volatileGroups` 合计 −1 | ✓（run 求和 + ev/run 不一致） | T9 smoke evidence 加 semantic group | ✓ |
| T2 run-evidence w1 `diag.equal=false` | ✓ | T10 w2 里程碑 common +1 | ✓ |
| T3 w1 `exact.diffCount` +1 | ✓（6 项不一致） | T11 manifest `targetsExecuted` 加 w3 | ✓ |
| T4 w1 `completeness.rust.ERROR=1` | ✓ | T12 run-evidence `gate2Complete=true` | ✓ |
| T5 w1 `statsLine.rust` 39.7→39.8 | ✓（stats 尾部不一致） | T13 w1 rust `replayMs` +1 | ✓（计时算术/时长） |
| T6 manifest w1 去掉 `executed` | ✓ | T14 w1 `tradeSignalRef.diffs=1` | ✓ |
| T7 manifest w1 窗口 end +1s | ✓（manifest/run/ev 窗口） | T15 manifest `targetsRemaining` 少一项 | ✓ |
| T8 run-evidence w2 窗口 start +1s | ✓ | T16 w1 replay metrics 差异 | ✓ |

---

## 5. 发现清单

### B（阻塞）— 无

未发现报告/evidence 伪造 PASS、算术矛盾、版本错配或 Gate 2 越界声明。

### N（非阻塞记录 / 措辞级）

| # | 级别 | 内容 | 建议 / 影响 |
|---|---|---|---|
| N1 | 低（措辞/口径） | 报告 §0 与 runbook §7 写「13 目标中剩余/未执行 **10/13**」但只列举 9 个名字；manifest `targetsRemaining=9`。第 10 个是 `wp`（先前已单窗完成 `done-single-window`，非本轮未执行也未列入 remaining）。manifest 自身一致，报告/runbook「10/13」按 13−3 计数但措辞「未完成」易误读（报告 §6 仅写「13 个目标中只执行了 3 个」并列出 9 个未执行名） | 建议改为「本轮未执行 10/13（含既有单窗完成的 wp）；尚需新建/执行 9 个」。不影响「未完成 Gate 2」结论（反而更保守） |
| N2 | 低（宿主路径） | 7 变更文件中 `/home/ubuntu` / `43.153.196.182` 共 64 处：per-window evidence 的 `paths.*`、`source.manifest/runsDir`；run-evidence 的 `host`/`isolatedWorktree`/`cacheEvidence`/`cleanup`；报告/runbook 运行记录。**无凭据、无 secret、无完整 URL**。既有 QA（`qa-m2-182-rerun-perf-verification.md` N5）曾对同类宿主机路径记低风险 N | 如后续 gate 证据要求零宿主路径，可在 summarizer 输出中改相对路径/占位符；当前不阻断 |
| N3 | 低（数字表述） | 报告 §6「Rust frozen 回放约为 JS 的 2.4–2.5×」：实测 w1 `82,300/35,165 = 2.34×`、w2 `126,416/49,744 = 2.54×`（报告同时给出原始秒数，未失真） | 可写「~2.34× / ~2.54×（2.3–2.5×）」 |
| N4 | 低（可审计边界） | Rust **warm** 运行（replay 521 / 87,541 / 129,265ms、integrity 0/0/0、terminal completed、头条与 JS/frozen 一致）仅记录在合并 run-evidence 与报告；三份 per-window evidence 仅含 JS vs `rustFrozen` 单 run（`paths.rustLog=…-rustfrozen.out`），原始日志/导出已删。DB 9 行 `completed` 留行、182 清理、缓存/回放数据就绪（ticks/tokens/graduation/sidecar 文件名大小）、`commitErrors=[]`、`createdVerification` 逐行明细、包 v185/`479f3109` 亦仅见证于记录，无法本地独立重算 | 报告 §3.4 已如实披露「warm 未单独导出对拍」；建议后续把 warm 日志的关键行（回放行/终态/完整性计数）也存小 evidence 摘要，便于独立复核 |
| N5 | 低（版本归因限定） | `versions.match=false` 归因「JS 描述性文本误报」经源码核对成立；但日志已删不可逐行复核，且 Rust 源码也含 SPT2/FP30 描述性文案（`engine_contract.rs:294`、`buy_point/service.rs:962`），只是本次提取的 Rust 集合不含它们。另 summarizer 的 `versions/stats/metrics/milestones` 仍只作观测告警、不参与 verdict（沿袭此前 QA N9），本次三窗除版本告警外观测均匹配 | 非语义差异，不影响本批 PASS；如需防未来回归，可把「期望版本 token 必须全部出现」升级为硬门或单独 evidence 字段 |
| N6 | 观察（非差异） | 回放行 `初始 100 → 最终 100.164 / 收益 0.164 (+0.16%)`（w1）与「收益统计」`净额 +0.2814 BNB / 收益率 +2.43%` 数值口径不同；w2 为 `1.8549 (+1.85%)` vs `+2.0351 / +11.97%`。**JS/Rust 两侧逐位相同**（`metricsMatch=true`、`statsMatch=true`），报告仅引用收益统计行与 metrics，未混用；属既有引擎双口径语义，不是对拍差异 | 留档说明避免读者误以为矛盾 |
| N7 | 低（远程事实） | 182 主机状态（`HEAD 3edb9f6e3`、跟踪干净、`origin/main` fetch、磁盘 14G、无并发进程、live `a000d92c` 未触碰）、9 行 `completed` 保留、清理动作（worktree/target/大导出删除）、summarizer 实际 rc=0，均为报告/evidence 陈述，按任务约束未连接 182 / 未连 DB 独立核验 | 记 N；与本地可核验部分（commit/文件/版本/算术/判定逻辑）无矛盾 |

---

## 6. 诚实边界

- **远程未独立重跑**：本 QA 未访问 182、未执行任何回测/克隆/DB 查询；报告中的远程运行结果（三窗实际输出、耗时、清理、DB 行状态、live 未触碰）只能按提交的 evidence/报告审计，不能等同于独立复现。记 N。
- **不构成 Gate 2 / M2-T9**：本轮仅 3/13 目标；`w3`、`latest-w0..latest-w4`、`golden-dog-68`、`golden-dog-big`、`smoke-30m-b` 未执行；金狗需先建 case 模板；`action` 最终验收仍需用户审批。既有缺口（exact=0 未达成、每 pointType/arm 完整矩阵、真实 M1-T4+M3+M5 e2e、生产默认 0 个 `tpaCheck=active`）不变。
- **原始大导出/日志已删**：无法独立重算 exact/diag 原始差异或复看版本/完整性日志行；本审计基于小 evidence JSON、manifest、报告与工具代码逻辑（含源码级归因与合成/重建 probe）。
- **未修改被测代码/提交物**：仅在 main 之上新建本 QA 报告文件；分支 `qa/m2-multiwindow-runs` 只提交本文件，不 push。

---

## 7. 最终结论

**PASS（范围限定：M2 多窗口实际 182 对拍报告/evidence/manifest/runbook 的独立审计；B=0，N=7；远程 182 运行未独立重跑；不构成 M2-T9 / M2 Gate 2 完成）**

报告与三窗 evidence 在窗口/基底/实验 id/版本闸门/诊断 diff/exact 归因/行计数/里程碑/完整性/统计/耗时/清理状态与诚实边界上**内部自洽且相互一致**；工具判定逻辑经合成与 evidence 数值重建 probe 验证，篡改 16/16 可捕获；未发现伪造 PASS 或 Gate 2 越界。
