# M2 多窗口 JS↔Rust 真实 182 对拍执行报告（3 窗：smoke-30m-a / w1 / w2）

- 日期：2026-12-25（UTC）
- 执行人：rm-integration-dev/qa
- 目标提交：`419b12722e9afe25bd0ff8c510b65771e02a18ca`（执行时本地 `main` 与 182 `origin/main` 已 fetch 对齐；含 perf3 `74695aead`、TPA active、external watcher；执行后并行会话将本地 `main` 推进至 `2bc75d544`（QA 文档 + rich-collector external watcher 修复，未触碰 backtest 代码），本分支按要求保持在 `419b12722`）
- 本地分支：`feat/m2-multiwindow-runs`（仅提交本报告 + 小 evidence JSON + manifest/runbook 执行记录；**未 push**）
- **范围限定：`gate2Complete=false`。本报告只记录 13 个 manifest 目标中实际执行的 3 个窗口（`smoke-30m-a` / `w1` / `w2`），不构成 M2-T9 / M2 Gate 2 完成，不改变任何 Gate 状态。**

---

## 0. 结论摘要

| 窗口 | 窗口（UTC） | 基底 | JS 行 | Rust warm 行 | Rust frozen 行 | verdict | diag diff | exact diff（归因） | 完整性 0/0/0 | 里程碑 |
|---|---|---|---|---|---|---|---|---|---|---|
| `smoke-30m-a` | 12-23 00:00 ~ 00:30（30m） | `ba669d12` | `bda3eb72` | `9df3dbad` | `ead20666` | **PASS_DIAG_EQUAL** | **0** | 506（volatile 506 / semantic 0 / complete） | 0/0/0 | 0/0 |
| `w1` | 12-05 03:19:14 ~ 12-07 00:00（44.68h） | `ba669d12` | `d7fa2b3f` | `dfcdc7e6` | `57184c3f` | **PASS_DIAG_EQUAL** | **0** | 45,472（volatile 45,472 / semantic 0 / complete） | 0/0/0 | 40 common / 0 diffs |
| `w2` | 12-07 00:00 ~ 12-08 16:00（40h） | `ba669d12` | `d6a8fcf1` | `9798571d` | `7bd96dd8` | **PASS_DIAG_EQUAL** | **0** | 51,872（volatile 51,872 / semantic 0 / complete） | 0/0/0 | 57 common / 0 diffs |

- 三窗均为同提交（419b12722）隔离工作树内**新建独立 backtest 实验行**（每窗 js/rustWarm/rustFrozen 3 行，共 9 行，全部 `completed`，**全部保留未删**）；基底 `ba669d12-4bbc-4877-9001-d0b81bf0f5c8`（`pl1610-trt-wp`，backtest/`479f3109` v185），克隆后经 `scripts/tmp-mm-set-window.cjs` 改为目标窗口（planner 校验/克隆，`createdVerification` 全 OK）。
- 版本闸门：`PT=PT333 FP=FP183 SPT=SPT8`；Rust `constants.rs` 对齐；两侧启动横幅 `trading-standard-v1 v185 | modules=pointType:PT333 cheatCheck:CF1 factorCheck:FP183 actFrontGate:AF3 buyPointCheck:BPF3 | 卖出点位类型 SPT8`。DB 策略包最新版确认 `trading-standard-v1` v185（id `479f3109-41ac-4424-bb2b-5309c47ee88a`）。
- 三窗 `diag.equal=true, diffCount=0`，全部行 matched（missing=0 extra=0）、`tradeSignalRef` diffs=0、stats/metrics 逐项相同；exact 差异**全为**随机 UUID/墙钟/observation 计时（归因 `complete=true`, `semanticCount=0`）。
- **未完成**：`w3`、`latest-w0..latest-w4`、`golden-dog-68`、`golden-dog-big`、`smoke-30m-b`（13 目标中剩余 10 个）。

---

## 1. 环境 / 闸门 / 隔离

| 项 | 值 |
|---|---|
| 182 主机 | 43.153.196.182，4 vCPU / 14G RAM，根盘 178G（执行前可用 14G，清理后 14G） |
| 182 主树 | `/home/ubuntu/richer-js`，HEAD **`3edb9f6e3`**（未改动；跟踪文件干净）；为取目标提交执行了 `git fetch origin main`，`origin/main` `51d1db6ef → 419b12722`（仅远端跟踪 ref） |
| 182 隔离工作树 | `/home/ubuntu/richer-js-m2mw-419b1272`（`git worktree add --detach … 419b12722`；`node_modules` 软链 + `.env` 0600 副本；测后已删除） |
| 本地隔离工作树 | `/private/tmp/rm-m2-multiwindow-runs`（分支 `feat/m2-multiwindow-runs` @ `419b12722`） |
| 版本闸门（树内实测） | JS：`PT=PT333 FP=FP183 SPT=SPT8`；Rust `constants.rs`：`SELL_POINT_TYPE_VERSION="SPT8"` / `POINT_TYPE_VERSION="PT333"` / `FACTOR_PREBUY_VERSION="FP183"` |
| 策略包 | `trading-standard-v1` v185（id `479f3109-41ac-4424-bb2b-5309c47ee88a`）；三 base 行均为 backtest / 包 479f3109 / signalGateReal=true / initialBalance=100 |
| Rust 构建 | `CARGO_TARGET_DIR=/home/ubuntu/richer-js-m2mw-target-419b1272`，`cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli`（**1m41s**；无缺锁包/无 fetch；二进制 18M；测后已删） |
| 运行期并发检查 | 执行前/各窗启动前：无 cargo/backtest 进程；DB `running/initializing` backtest = `[]`；live `a000d92c` 进程未触碰；未跑 live/virtual/web；逐窗串行 |
| 工具/命令 | `plan-m2-multiwindow-parity.cjs`（`--dry` → `--check-db` → `--commit`）、`main.js start-experiment -e <js> --force`、`env TZ=UTC [BACKTEST_TICK_CACHE_FROZEN=1] richer-cli backtest -e <id> --force`、`export-backtest-parity.cjs`、`summarize-m2-multiwindow-parity.cjs --require-pass` |
| N5/N10 处理 | `--check-db` 全局 running 只 warning → 人工另跑 DB 断言 `runningBacktests=0`（每次启动前）；summarizer **带 `--require-pass`**（N10），三窗 rc=0 |

---

## 2. 新建实验行（全部保留，不删）

`--run-tag 20261225T0515Z`；`commitErrors=[]`；`createdVerification` 9/9 `ok=true`（backtest / stopped / 名称与窗口一致 / `strategy_signals=0` `trades=0`，克隆校验后由回测置 completed）。

| 目标 | 侧 | 实验 id | 名称 |
|---|---|---|---|
| smoke-30m-a | js | `bda3eb72-dbe3-4154-a388-d94525c755fd` | `m2mw-smoke-30m-a-js-20261225T0515Z` |
| smoke-30m-a | rustWarm | `9df3dbad-ec72-4983-83ef-b4700f2b9312` | `m2mw-smoke-30m-a-rustwarm-20261225T0515Z` |
| smoke-30m-a | rustFrozen | `ead20666-ccc3-4969-8c8b-5cab6f8ab6e5` | `m2mw-smoke-30m-a-rustfrozen-20261225T0515Z` |
| w1 | js | `d7fa2b3f-9208-4a89-8957-b491b3068e0a` | `m2mw-w1-js-20261225T0515Z` |
| w1 | rustWarm | `dfcdc7e6-0c29-430d-95c9-f20eb24d8110` | `m2mw-w1-rustwarm-20261225T0515Z` |
| w1 | rustFrozen | `57184c3f-c07b-4653-8186-83109d72a790` | `m2mw-w1-rustfrozen-20261225T0515Z` |
| w2 | js | `d6a8fcf1-e3d6-4e44-9a7f-0401c1cc9011` | `m2mw-w2-js-20261225T0515Z` |
| w2 | rustWarm | `9798571d-4dbf-411a-a5db-a512ea3edfea` | `m2mw-w2-rustwarm-20261225T0515Z` |
| w2 | rustFrozen | `7bd96dd8-411d-45d3-9d4a-dced4e022924` | `m2mw-w2-rustfrozen-20261225T0515Z` |

复核：9 行状态全部 `completed`；DB `runningBacktests=0`。planner 拒绝修改/删除既有行；本轮未删除任何实验行。

---

## 3. 逐窗结果

### 3.1 `smoke-30m-a`（12-23T00:00:00Z ~ 12-23T00:30:00Z）

- 缓存：只读复制自 `/home/ubuntu/richer-js-m2parity-rerun`（1MB；主树 cache 未动）。JS warm：`fourmeme: fresh 22 行 / maxId=16429058`；`flap: stale cacheMax=17229079 → +4 = 9400 行 / maxId=17297255`（delta 侧车 4 行）。回放数据就绪：**1441 ticks / 141 tokens**；graduation 0。
- 耗时：JS load 1,675ms / replay **847ms**；Rust warm replay **521ms**；Rust frozen load 2,492ms / replay **616ms**。
- 结果：信号行 1（replay `信号 1/0`，metrics `signalCount=1 signalExecuted=0`）、交易 0、snapshots 50、tokenRows/tokenStatuses 133、perToken 0；收益统计 `0 票 / 0.0% / +0.0000 BNB / +0.00%`（两侧相同；signal 被门拒无成交，用于工具链快速验证）。
- 对拍：`PASS_DIAG_EQUAL`；diag `equal=true diffCount=0`，全部 7 个 row family matched（missing=0 extra=0），`tradeSignalRef checked=0 diffs=0`；exact 506 全 volatile（`signals.id` 1、`snapshots.id/created_at` 各 50、`tokenRows.id/created_at/updated_at` 各 133、`experimentStats.calculatedAt` 1、`experimentsWrites.stats.calculatedAt/stopped_at` 各 1、`observation` 3）；归因 `complete=true, semantic=0`；里程碑 `0 common / 0 diffs`；stats/metrics match。
- 完整性：js / rustwarm / rustfrozen 三条均 **0/0/0**，terminal 均 `completed`。

### 3.2 `w1`（12-05T03:19:14Z ~ 12-07T00:00:00Z，44.68h）

- 缓存：只读复制自 182 主树 `data/tick-cache/backtest/win-20261205t031914000z_20261207t000000000z`（28MB；主树 cache 未写）。JS warm 校验为 stale 并增量（delta 侧车，base 未重压缩）：
  - `flap: cacheMax=13413306 → probeObserved=17233979 | 旧 218886 + 增量 1261 = 220147 行 / maxId=17265745`
  - `fourmeme: cacheMax=13427053 → probeObserved=15712052 | 旧 18365 + 增量 58 = 18423 行 / maxId=17150232`
  - 回放数据就绪：**217,587 ticks / 13,352 tokens**；graduation 45；JS warm 产出 `token-meta-40a92bee9873d54f.json`（13,352 票）与 `graduation-1a17591faf117471.json`（45）；Rust frozen 只读命中这两个 sidecar（零 DB）。
- 耗时：

| 侧 | 装载 | 回放 | 总耗时（日志 first → stats） |
|---|---|---|---|
| JS | 12,859ms | **35,165ms** | 48,518ms |
| Rust warm | 未单列（cache 校验+sidecar 构建；约 13–14s） | **87,541ms** | — |
| Rust frozen | 8,604ms（含 sidecar frozen 命中） | **82,300ms** | 92,313ms |

- 结果：回放 `信号 577/120 | 交易 120（成功 120 失败 0）`；导出 rows：signals **695**（含 blocked 行）、trades **120**、snapshots **5,014**、tokenRows/tokenStatuses **11,421**、perToken **58**；收益统计 `58 票 | 胜率 39.7% | 净额 +0.2814 BNB | 收益率 +2.43%`；metrics `signalCount=577 signalExecuted=120 trades=120 debounceFired=130266 preFilterSkipped=16203 faPruned=13010`。JS / warm / frozen 头条数字与统计行逐项相同。
- 对拍：`PASS_DIAG_EQUAL`；diag `equal=true diffCount=0`；rows matched 全满（experimentsWrites 1/1、perToken 58/58、signals 695/695、snapshots 5,014/5,014、tokenRows 11,421/11,421、tokenStatuses 11,421/11,421、trades 120/120；missing=0 extra=0）；`tradeSignalRef checked=240 diffs=0`；`ignoredHits=45470`。
  - exact：`diffCount=45,472`，`attribution.complete=true`，`volatileCount=45,472`，`semanticCount=0`。分组：`signals.id` 695；`snapshots.id` 5,014 + `snapshots.created_at` 5,014；`tokenRows.id/created_at/updated_at` 各 11,421；`trades.id/signal_id/metadata.signalId/executed_at` 各 120；`experimentStats.calculatedAt` 1；`experimentsWrites.stats.calculatedAt/stopped_at` 各 1；`observation`（durationMs/maxYieldMs/replayYields）3。
  - 里程碑：**40 common / 0 diffs**（jsCount=rustCount=40）；statsMatch=true、metricsMatch=true。
- 完整性：js / rustwarm / rustfrozen 三条均 **0/0/0**，terminal 均 `completed`。

### 3.3 `w2`（12-07T00:00:00Z ~ 12-08T16:00:00Z，40h）

- 缓存：只读复制自 182 主树 `win-20261207t000000000z_20261208t160000000z`（51MB；主树 cache 未写）。JS warm 校验 stale + 增量：
  - `flap: cacheMax=13698692 → probeObserved=17220462 | 旧 312887 + 增量 3188 = 316075 行 / maxId=17317897`
  - `fourmeme: cacheMax=13696039 → probeObserved=17312956 | 旧 30434 + 增量 3015 = 33449 行 / maxId=17320937`
  - 回放数据就绪：**310,204 ticks / 16,425 tokens**；graduation 59；sidecar `token-meta-202a3f63c58e9b94.json`（16,425 票）与 `graduation-91ecb33db2ced4de.json`（59）；Rust frozen 只读命中（零 DB）。
- 耗时：

| 侧 | 装载 | 回放 | 总耗时（日志 first → stats） |
|---|---|---|---|
| JS | 14,090ms | **49,744ms** | 64,377ms |
| Rust warm | 未单列（cache 校验+sidecar 构建；约 18–19s） | **129,265ms** | — |
| Rust frozen | 13,637ms（含 sidecar frozen 命中） | **126,416ms** | 142,002ms |

- 结果：回放 `信号 845/176 | 交易 176（成功 176 失败 0）`；导出 rows：signals **1,002**（含 blocked 行）、trades **176**、snapshots **4,638**、tokenRows/tokenStatuses **13,628**、perToken **84**；收益统计 `84 票 | 胜率 46.4% | 净额 +2.0351 BNB | 收益率 +11.97%`；metrics `signalCount=845 signalExecuted=176 trades=176 debounceFired=192234 preFilterSkipped=21004 faPruned=15338`。JS / warm / frozen 头条数字与统计行逐项相同。
- 对拍：`PASS_DIAG_EQUAL`；diag `equal=true diffCount=0`；rows matched 全满（experimentsWrites 1/1、perToken 84/84、signals 1,002/1,002、snapshots 4,638/4,638、tokenRows 13,628/13,628、tokenStatuses 13,628/13,628、trades 176/176；missing=0 extra=0）；`tradeSignalRef checked=352 diffs=0`；`ignoredHits=51870`。
  - exact：`diffCount=51,872`，`attribution.complete=true`，`volatileCount=51,872`，`semanticCount=0`。分组：`signals.id` 1,002；`snapshots.id` 4,638 + `snapshots.created_at` 4,638；`tokenRows.id/created_at/updated_at` 各 13,628；`trades.id/signal_id/metadata.signalId/executed_at` 各 176；`experimentStats.calculatedAt` 1；`experimentsWrites.stats.calculatedAt/stopped_at` 各 1；`observation` 3。
  - 里程碑：**57 common / 0 diffs**（jsCount=rustCount=57）；statsMatch=true、metricsMatch=true。
- 完整性：js / rustwarm / rustfrozen 三条均 **0/0/0**，terminal 均 `completed`。

### 3.4 诊断性告警归因（非差异）

1. **`versions.match=false`（三窗均出现）— 日志正则误报（N9 类观测项）**：summarizer 从整份 JS 日志抽取 `AF/FP/SPT/PT/...` token，JS 日志描述性文本里含 `AF1 前置门`、`FP30 臂原料`、`SPT2 起不参与门控` 等字样；Rust 日志无这些说明行。两侧真实横幅一致：`trading-standard-v1 v185 | modules=pointType:PT333 cheatCheck:CF1 factorCheck:FP183 actFrontGate:AF3 buyPointCheck:BPF3 | SPT8`；`versions.rust` 提取集合 `AF3,BPF3,CF1,FP183,PT333,SPT8` 与 JS 横幅一致。**非语义差异**。
2. **`ignoredHits` 比 exact diff 少 2**：diag ignore 模式 `$.observation` 在对象入口整体命中一次，而 exact 对子字段（durationMs/maxYieldMs/replayYields）记 3 条；smoke 504 vs 506、w1 45470 vs 45472、w2 51870 vs 51872，精确吻合，无未归因项。
3. Rust warm/frozen 未单独导出对拍（按 runbook 对拍侧取 `rustFrozen`）；warm/frozen 头条计数、stats 行、完整性三条一致，frozen 只读缓存/sidecar 命中生效（零 DB）。

---

## 4. 证据文件

小 evidence JSON（合计 < 60KB，随本报告提交）：
- `docs/rust-migration/gates/m2-multiwindow-parity-run-evidence.json` — 本轮 3 窗合并元数据（窗口/基底/9 实验 id/版本闸门/缓存/耗时/对拍摘要/清理状态/剩余缺口；`gate2Complete=false`）
- `docs/rust-migration/gates/m2-multiwindow-parity-smoke-30m-a-evidence.json` — summarizer 原始输出（11KB）
- `docs/rust-migration/gates/m2-multiwindow-parity-w1-evidence.json` — summarizer 原始输出（11KB）
- `docs/rust-migration/gates/m2-multiwindow-parity-w2-evidence.json` — summarizer 原始输出（11KB）

大导出（`m2mw-*-js.json`/`-rustfrozen.json`，w1 各 ~30MB、w2 各 ~40MB、日志 ~3–4MB）已在 182 测后删除；`/home/ubuntu/m2mw-out/20261225T0515Z/` 仅留 136KB 小文件（plan/commit/evidence/summarize 文本）。

---

## 5. 清理状态

- 进程：JS/Rust 回测进程全部退出；`ps` 仅余既有 live `a000d92c` 进程（未触碰）；DB `running/initializing` backtest = `[]`。
- 182 隔离工作树 `/home/ubuntu/richer-js-m2mw-419b1272`：已 `git worktree remove --force`（`.env` 副本、`node_modules` 软链、worktree 内 cache/logs 随之移除）。
- 构建：`/home/ubuntu/richer-js-m2mw-target-419b1272`（175M）与 `/home/ubuntu/m2mw-build.log` 已删。
- 大文件：`$OUT/m2mw-*.json`、`$OUT/m2mw-*.out` 已删；仅保留小 evidence/plan/commit/summarize 文本（136KB）。
- 182 主树：HEAD 仍 **`3edb9f6e3`**，跟踪文件干净，主树 cache 元数据文件 mtime 未变（w1/w2 cache 仅只读复制到隔离工作树后使用）；`origin/main` 经 fetch 更新至 `419b12722`。
- 实验行：9 个新行全部 `completed` **保留不删**；未删除/修改任何既有实验行。
- 本地：仅分支 `feat/m2-multiwindow-runs` 提交本报告 + 4 个小 evidence JSON + manifest/runbook 执行记录；未 push；未触碰 Desktop 仓库与 main。

---

## 6. 剩余缺口（诚实边界）

- 13 个 manifest 目标中只执行了 3 个（`smoke-30m-a`、`w1`、`w2`）；`w3`、`latest-w0..latest-w4`、`golden-dog-68`、`golden-dog-big`、`smoke-30m-b` 未执行（金狗 case 还需先建 case 模板基底）。
- **`gate2Complete=false`**：本报告不构成 M2-T9 / Gate 2 最终验收，最终验收需用户审批。
- 既有边界不变：exact=0 未达成（无 IdKind/Clock 注入）；无每 pointType/arm 完整 ReplayEngine 矩阵；无真实 M1-T4+M3+M5 端到端；生产注册表默认仍 0 个 `tpaCheck=active` 类型；性能仅测这 3 窗（Rust frozen 回放约为 JS 的 2.4–2.5×：w1 82.3s vs 35.2s、w2 126.4s vs 49.7s；warm 回放 87.5s / 129.3s；frozen 装载 8.6s / 13.6s）。
- `smoke-30m-a` 仅 1 信号 0 成交，只证明工具链与无成交路径对拍；真实成交/里程碑对拍证据由 w1（120 trades / 40 milestones）与 w2（176 trades / 57 milestones）提供。
