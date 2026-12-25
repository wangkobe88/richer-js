# M2-T9 182 真实窗口 JS↔Rust 生产回测 warm/frozen 对拍报告

- 日期：2026-12-25（UTC）
- 作者：rm-integration-dev / rm-qa 混合 agent
- 目标提交：`b0da6d05c4ea369183352554f1461a4499062318`（`docs(rust-migration): QA M2 prod CLI reverify PASS (B1/B2 closed; N residuals)`；本次审计时 `origin/main`）
- 182 主树：`/home/ubuntu/richer-js`（HEAD `3edb9f6e`，未改动；仅 `git fetch origin main` 更新远端引用）
- 182 隔离工作树：`/home/ubuntu/richer-js-m2parity-b0da`（detached `b0da6d05c`；已跟踪文件干净；`node_modules` 符号链接至主树、`config/.env` 只读副本 0600）
- Rust 构建目录：`CARGO_TARGET_DIR=/home/ubuntu/richer-js-m2parity-target-b0da`（`--offline`）：
  - debug profile：二进制 136 MB，构建 46.27s；**回放实测过慢**（330590 tick 回放投影 ~80min，见 §6），仅用于初始 dry-run/加载验证，正式对拍改用 release。
  - release profile：`cargo build --release --offline -p richer-cli --bin richer-cli`，构建 1m38s，二进制 15.85 MB（`release/richer-cli`，`richer 0.1.0` / `migrationStage=M2-batch2`）。
- 报告分支（本地，不 push）：`feat/m2-182-parity-run`，本地工作树 `/private/tmp/rm-m2-182-parity`

## 1. 结论摘要

**在目标提交 `b0da6d05c` 上完成 182 真实窗口（2026-12-23T00:00:00Z ~ 2026-12-24T04:40:00Z，28.67h，17298 票 / 330590 窗口内 tick / 50 graduation）JS vs Rust release 生产回测对拍：行级/语义层高度一致，但严格 exact 存在可完全归因的差异，不能宣称 M2-T9 full gate 通过。**

- 产出规模两侧完全一致：`strategy_signals=832`、`trades=108`、`portfolio_snapshots=3364`、`experiment_tokens=15079`、`tokenStatuses=15079`、`perToken=52`、`experimentsWrites=1`；compare 行匹配全部 `matched`，`missing=0 extra=0`；trades→signals 引用对账 `checked=216, diffs=0`。
- 实验结果一致：最终 `102.4537 BNB`、收益 `2.4537 (+2.45%)`、`信号 692/108`、`交易 108（成功 108 失败 0）`、`debounceFired=229267`、`preFilterSkipped=23581`、`faPruned=16185`；9 键 stats 除 `calculatedAt` 外逐位相等；回放 61 个 5000-tick 进度里程碑（信号数/交易数）逐点相等、0 差异。
- **exact 对拍（不忽略任何字段）**：`equal=false, diffCount=54723`，全部逐条归因到三类：
  1. 随机 UUID 与墙钟时间字段：`tokenRows` id/created_at/updated_at（15079×3）、`snapshots` id/created_at（3364×2）、`signals.id`（832）、`trades` id/signal_id/metadata.signalId/executed_at（108×4）、`experimentStats.calculatedAt`、`experimentsWrites` calculatedAt/stopped_at、`observation` 3 项 = 53,235 条；无注入 Clock/IdGenerator 的真实生产运行必然不同，且 `tradeSignalRef` 对账 0 差异证明引用语义一致。
  2. **真实语义差异 1,488 条（B1，见 §7）**：Rust 信号/成交 metadata 的 `trendFactors` 缺 2 个 JS 显式 null 模板键 `cheatFamousDominance` / `cheatFamousDominancePct`（692 个 BUY 信号 ×2 + 52 笔成交 ×2）。根因=目标提交 `b0da6d05c` 的 Rust `build_factor_values_for_time_series` 尚未实现 JS 410-key 显式模板；该修复已在**未推送**的本地 main 提交 `2991958b6`/`01679c505`（`M2 T5/T6/T7 row-level scenario fixtures + trendFactors/force-sell metadata parity fixes`）中出现，需合并后复验。
  3. 其余所有字段（含信号/成交全部 metadata 门层五段、pointType、sellPointType、factorCheck、actFrontGate、cheatCheck、buyPoint、gateLayer、factors 全部 keys、snapshots token_positions/metadata、perToken、metrics、stats 数值）在忽略上述 volatile 字段与 2 个已知缺失键后 **compare 返回 `EQUAL=true diffCount=0`**。
- **Rust warm vs frozen**（release，同一 scope 缓存/sidecar）：**语义完全一致**——compare 诊断（忽略 volatile 字段）`equal=true diffCount=0`；exact diffCount=53,235，全部为随机 UUID/墙钟字段；回放 61 个里程碑（5000…305000 tick 信号/交易数）逐点相同（0 差异）；DB 行数与 9 键 stats 逐键相同（仅 calculatedAt 不同）；完整性三条均 0。frozen 装载确认 `token 元数据 frozen 快照命中 17298 票（零 DB 查询）`、`graduation 事件装载 50 个（frozen 快照，零 DB 查询）`、`flap/fourmeme frozen → 342124/19980 行（只读快照，零探针/零拉取，含 delta 150/3 行）`、`回放数据就绪: 330590 笔 tick / 17298 代币`、`亚秒块时钟 131882 块 / 回钳 0`；frozen 装载 22.0s（warm 208.7s，9.5×；JS cold 54.4s）。
- JS vs Rust frozen：exact diffCount=54,723、诊断 diffCount=1,488，与 JS vs Rust warm 逐类完全相同（同一 B1 两键 + volatile）。
- **性能（警告，见 §6）**：Rust release 回放 warm `1,132,942ms`（18.88min）/ frozen `1,149,387ms`（19.16min）vs JS `66.4s`（约 17×慢）；frozen 与 warm 回放同速说明主要成本为纯回放计算而非 DB 装载；warm 装载因 50-token 分块探针/拉取/graduation 查询串行（`map_pool` 同步实现，无 JS 的并发 5）比 JS 慢 3.8×。debug 构建回放慢到不可用（投影 ~80min，已中止）。
- **是否达到 M2-T9 full gate**：未达到。已完成「182 真实代表窗口 JS vs Rust 生产 CLI warm/frozen 端到端对拍（窗口级真实 ticks/策略/门层/写库/stats）」这一此前缺失环节；但严格 exact 仍有 B1（已在上游未推送提交修复）+ 未注入时钟/ID 的 volatile 差异；完整 Gate 另缺 w1~w4/金狗多窗、每 pointType/arm 完整 ReplayEngine 重放、M1-T4+M3+M5 端到端、IdKind/idScript 录制、TPA active、性能收口（Rust 回放/装载优化）。

## 2. 环境与就绪审计（阶段 A）

- 182：Ubuntu；4 vCPU / 14 GB RAM；磁盘 `/` 约 16 GB 可用（开工时 92% 已用，完成后清理见 §9）。
- 工具链：Node `v24.12.0`；Rust `rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1`；`~/.cargo/registry` 初始 36 MB、53 个 `.crate`（缺 13 个 `Cargo.lock` 锁定包：`foldhash`、`syn 2.0.119`、`wasm-bindgen*`、`bumpalo`、`wasip2`、`wasi`、`r-efi`、`wit-bindgen`、`rustversion`、`zerocopy-derive`）。
  - **环境偏差（如实记录）**：`cargo build --offline` 因 registry 缺锁定包失败；按「不改 Cargo.toml/不加依赖」原则，仅对 `Cargo.lock` 既有锁定包执行 `cargo fetch --manifest-path rust/Cargo.toml`（联网下载 13 个 crate，registry 36 MB→46 MB），随后 `cargo build --offline -p richer-cli --bin richer-cli` 成功（46.27s，0 error）。未新增任何依赖、未改 `Cargo.toml`/`Cargo.lock`。
- 182 主树 `config/.env` 存在（键名检查含 `SUPABASE_URL/SUPABASE_ANON_KEY/SUPABASE_KEY/SUPABASE_SERVICE_KEY/ANKR_WS_URL/ENCRYPTION_KEY` 等，未打印值）；`config/rosters/` 存在（tracked）；`config/strategy-packs/` 主树不存在（生产策略包走 DB `strategy_library`，不需要该目录）。
- 182 主树无 `richer-cli` 可执行文件、`rust/target` 仅 194 MB（未完整构建）；本次使用独立 `CARGO_TARGET_DIR`，未触碰主树 `rust/target`。
- DB 空闲检查（service key 只读）：启动前及每次新起实验前 `experiments` 中 `trading_mode=backtest ∧ status∈{running,initializing}` 均为 0 条。
- 既有 tick 缓存 `/home/ubuntu/richer-js/data/tick-cache/backtest` 共 4.1 GB（w1~w4 等窗口缓存），未写入/改动主树缓存（隔离工作树内使用独立 `data/tick-cache/backtest`）。
- `git fetch origin main` 后（审计时）`origin/main = b0da6d05c`，包含本地目标提交。注：审计期间本地 main 并行新增 2 个提交（`2991958b6`/`01679c505`，M2 T5/T6/T7 row fixtures + trendFactors/force-sell metadata parity fixes），审计时不在 `origin/main`；本次 182 对拍基于 `b0da6d05c`。**运行结束后远端 main 已前进至 `b1dd6ab15`（包含 `01679c505`）**——即本报告 §7 B1 的修复现已进入 `origin/main`，但本次未在该新提交上重跑（建议 QA 复验）。
- git 版本闸门（工作树内打印并断言）：
  - JS 注册表：`POINT_TYPE_VERSION=PT333`、`FACTOR_PREBUY_VERSION=FP183`、`SELL_POINT_TYPE_VERSION=SPT8`；激活点位类型 11 个（与基线一致）。
  - Rust 常量：`rust/crates/richer-strategy/src/strategy/constants.rs` → `POINT_TYPE_VERSION="PT333"`、`FACTOR_PREBUY_VERSION="FP183"`、`SELL_POINT_TYPE_VERSION="SPT8"`。
  - 策略包（DB）：`trading-standard-v1` v185，id `479f3109-41ac-4424-bb2b-5309c47ee88a`；两侧启动横幅一致：`买11/40 腿 … modules=pointType:PT333 cheatCheck:CF1 factorCheck:FP183 actFrontGate:AF3 buyPointCheck:BPF3 | 卖出点位类型 SPT8（注册表缺省）`。
  - `richer-cli --help/status`：`richer 0.1.0`，`migrationStage=M2-batch2`，`backtest -e <id> [--force] [--dry-run]` 可用。
  - Rust `--dry-run`（不带 `--force`）按预期 exit 1：`实验已停止，不能启动。只有 initializing 状态的实验才能启动。使用 --force 强制重启。`；带 `--force --dry-run` exit 0，输出 `{"ok":true,"dryRun":true,"initialized":true,...}` 且零写状态。

## 3. 窗口与实验（阶段 C）

- 代表窗口：`2026-12-23T00:00:00Z ~ 2026-12-24T04:40:00Z`（28.67 h，`platform=both`，`backtest.signalGateReal=true`，`initialBalance=100`）；时间窗通道派生 token 集 **17298 票**（fourmeme 3626 / flap 13672）；窗口内有效 tick **330590 笔 / 131882 块**；graduation 事件 **50 个**。
- 基底实验：`ba669d12-4bbc-4877-9001-d0b81bf0f5c8`（`pl1610-trt-wp`，completed，同窗口，主包 `trading-standard-v1` v185 id `479f3109-41ac-4424-bb2b-5309c47ee88a`；832 signals / 108 trades）。
- 克隆（`scripts/clone-experiment.cjs`，只建行不启动；同基底同窗口同包；配置除 name/description 与运行期写回的 `config.strategyResolved` 外逐键相同，已脚本断言 `sameCfg_exclNameDescStrategyResolved=true`，`trading_mode=backtest`）：
  - JS warm：`23460660-e661-40e8-ba1a-1bf57357c3de`（`m2parity-js-20261225T0049Z`）→ completed
  - Rust warm（debug 构建，**中止，不用于对拍**）：`37c2b5a4-1be1-4a97-a983-fef58702feed`（`m2parity-rust-warm-20261225T0049Z`）——debug profile 回放实测过慢（见 §6），已 kill 并置 `stopped` 留行（含部分已 flush 数据：signals 7 / trades 2 / snapshots 191 / tokens 493；未删）。
  - Rust frozen（debug 构建，**未运行**）：`68e158d9-6495-4f09-af49-c94edb7a44a3`（`m2parity-rust-frozen-20261225T0049Z`，留行 stopped，未写入任何数据）。
  - Rust warm（**release 构建，实际对拍用**）：`a714ff92-549f-40b2-8ed4-1b3fde520c04`（`m2parity-rust-relwarm-20261225T0108Z`）→ completed
  - Rust frozen（**release 构建，实际对拍用**）：`e4b81b8c-aab0-49eb-9e9f-ddcac101e019`（`m2parity-rust-relfrozen-20261225T0108Z`）→ completed
- 所有实验行均保留（不删除）。
- tick 缓存预热与稳定：
  - JS 先运行 warm；初始从其它工作树复制的缓存（仅 base+meta，无 delta）被 JS 判失配并全量重拉（fourmeme 19977 行 11.4s，flap 341974 行 49.0s），写入 `WT/data/tick-cache/backtest/win-20261223t000000000z_20261224t044000000z/`（base gz + meta + `token-meta-*.json` + `graduation-*.json`）。
  - Rust warm（release）正常模式对 base 做增量探测，发现 live DB 新写入的窗口外 tick：`flap.delta 96 行`（maxId 17238818→17241771，meta 150 行）与 `fourmeme.delta 2 行`（17238645→17240461，meta 3 行），`block_time` 均为 `2026-12-25`（晚于窗口终点 `2026-12-24T04:40:00Z`）；窗口过滤后两侧仍同为 **330590 tick / 131882 块 / 50 graduation**（Rust 日志 `📊 回放数据就绪: 330590 笔 tick，17298 个代币元数据`、`亚秒块时钟标注完成: 330590 tick / 131882 块 … 秒边界对齐 350 次 / 回钳 0 次`，与 JS 日志逐字相同）。这验证了「缓存存全量、运行期按窗口过滤」语义。
  - Rust frozen：见 §6。

## 4. 运行与完整性（阶段 D）

### 4.1 JS warm（`node main.js start-experiment -e 23460660... --force`，cwd=隔离工作树）

- 时间线：日志首行 `00:50:35.146Z` → 回放开始 `00:51:29.667Z`（装载≈54.5s）→ `回放完成，耗时 66432ms`（`00:52:36.099Z`）→ `收益统计已写入`（`00:52:36.304Z`）；进程退出。
- 回放结果行：`初始 100 → 最终 102.4537 BNB | 收益 2.4537 (+2.45%) | 信号 692/108 | 交易 108（成功 108 失败 0）| debounceFired=229267 | narrativeBlocked=0 | memCacheHit=0 | earlyReplayHit=0 | preFilterSkipped=23581 | faPruned=16185 | 事件循环让出=6761次(最长占用201ms)`。
- 收益统计：`52 票 | 胜率 63.5% | 净额 +2.5705 BNB | 收益率 +24.72%`；DB `stats` 9 键与基底 `pl1610-trt-wp` 逐键相等（仅 `calculatedAt` 不同）——JS oracle 自身跨运行确定。
- 完整性三条：`[ERROR]=0`、`落库失败=0`、`因子门异常=0`；终态 `completed`。
- DB 行数：`strategy_signals=832`（BUY 636 / SELL 196；execution_status failed 584 / blocked 140 / executed 108）、`trades=108`、`portfolio_snapshots=3364`、`experiment_tokens=15079`。

### 4.2 Rust warm（release：`TZ=UTC richer-cli backtest -e a714ff92... --force`，cwd=隔离工作树）

- 时间线：首行 `01:03:40.492Z` → 回放开始 `01:07:09.147Z`（装载≈208.7s）→ `回放完成，耗时 1132942ms`（`01:26:02.089Z`）→ `实验终态: completed` → `收益统计已写入`（`01:26:02.470Z`）；进程 exit 0。
- 回放结果行：`初始 100 → 最终 102.4537 BNB | 收益 2.4537 (+2.45%) | 信号 692/108 | 交易 108（成功 108 失败 0）| debounceFired=229267 | narrativeBlocked=0 | memCacheHit=0 | earlyReplayHit=0 | preFilterSkipped=23581 | faPruned=16185 | 事件循环让出=75239次(最长占用37200ms)`——除 `事件循环让出`（observation，墙钟调度）外逐项与 JS 相同。
- 收益统计行与 DB `stats`：`52 票 | 胜率 63.5% | 净额 +2.5705 BNB | 收益率 +24.72%`；9 键与 JS 除 `calculatedAt` 外逐位相等。
- 完整性三条：`[ERROR]=0`、`落库失败=0`、`因子门异常=0`；终态 `completed`。
- DB 行数：`strategy_signals=832`、`trades=108`、`portfolio_snapshots=3364`、`experiment_tokens=15079`（与 JS 完全一致）。

### 4.3 Rust frozen（release + `BACKTEST_TICK_CACHE_FROZEN=1`：`TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1 richer-cli backtest -e e4b81b8c... --force`，cwd=隔离工作树）

- 时间线：首行 `01:26:16.689Z` → 回放开始 `01:26:38.687Z`（装载≈22.0s）→ `回放完成，耗时 1149387ms`（`01:45:48.074Z`）→ `实验终态: completed` → `收益统计已写入`（`01:45:48.440Z`）；进程 exit 0。
- 装载日志锚：`时间范围通道 token 集 (fourmeme): 3626 票 / (flap): 13672 票`；`🧊 token 元数据 frozen 快照命中: 17298 票（token-meta-c1f5a33e911626e1.json，零 DB 查询；savedAt=01:03:48.262Z）`；`flap: frozen → 342124 行 / maxId=17241771 / 0.0s（只读快照，零探针/零拉取，含 delta 150 行）`；`fourmeme: frozen → 19980 行 / maxId=17240461 / 0.0s（含 delta 3 行）`；`🎓 graduation 事件装载: 50 个（frozen 快照，零 DB 查询）`；`回放数据就绪: 330590 笔 tick，17298 个代币元数据`；`亚秒块时钟标注完成: 330590 tick / 131882 块（秒边界对齐 350 次 / 回钳 0 次）`；`开始回放：330590 笔 tick，51 个策略`。
- 回放结果行：`初始 100 → 最终 102.4537 BNB | 收益 2.4537 (+2.45%) | 信号 692/108 | 交易 108（成功 108 失败 0）| debounceFired=229267 | narrativeBlocked=0 | memCacheHit=0 | earlyReplayHit=0 | preFilterSkipped=23581 | faPruned=16185 | 事件循环让出=76479次(最长占用43758ms)`——除 `事件循环让出` 外与 JS/warm 逐项相同。
- 收益统计/DB stats：`52 票 | 胜率 63.5% | 净额 +2.5705 BNB | 收益率 +24.72%`；9 键与 JS/warm 除 `calculatedAt` 外逐位相等。
- 完整性三条：`[ERROR]=0`、`落库失败=0`、`因子门异常=0`；终态 `completed`。
- DB 行数：`strategy_signals=832`、`trades=108`、`portfolio_snapshots=3364`、`experiment_tokens=15079`（与 JS/warm 完全一致）。

### 4.4 回放进度里程碑对拍（日志级独立证据）

- 从三份日志抽取每 5000 tick 的 `回放进度: N/330590（%） 信号=X 交易=Y`（各 61 个：5000…305000）：
  - JS vs Rust warm：common=61，**diffs=0**。
  - JS vs Rust frozen：common=61，**diffs=0**。
  - Rust warm vs Rust frozen：common=61，**diffs=0**。

## 5. 对拍结果（阶段 E）

导出工具：`scripts/rust-parity/export-backtest-parity.cjs`（随本报告分支提交；DB 行 → compare.cjs 约定 sections，仅剥 `experiment_id`；随机 id / 墙钟字段原样保留；`--log` 解析确定性 metrics）。小型证据摘要：`docs/rust-migration/gates/m2-182-parity-run-evidence.json`（对拍分组计数、完整性、里程碑、frozen 装载锚）。导出物（37 MB 级，运行比较后已从 182 删除；可重建，不入 git）：`js-warm.json`、`rust-relwarm.json`、`rust-relfrozen.json`。

### 5.1 JS warm vs Rust warm（release）

**exact（无任何 ignore）**：`equal=false, diffCount=54723`。分节行匹配：

| section | js | rust | matched | missing | extra |
|---|---|---|---|---|---|
| signals | 832 | 832 | 832 | 0 | 0 |
| trades | 108 | 108 | 108 | 0 | 0 |
| snapshots | 3364 | 3364 | 3364 | 0 | 0 |
| tokenRows | 15079 | 15079 | 15079 | 0 | 0 |
| tokenStatuses | 15079 | 15079 | 15079 | 0 | 0 |
| perToken | 52 | 52 | 52 | 0 | 0 |
| experimentsWrites | 1 | 1 | 1 | 0 | 0 |

- 引用对账 `tradeSignalRef: checked=216, diffs=0`（108 trades × `signal_id` + `metadata.signalId`）。
- 全部 54,723 条差异逐类计数（`--max-diffs 60000` 全量导出核对，分类之和=54,723）：

| 类别 | 条数 | 说明 |
|---|---|---|
| `$.tokenRows[*].id` | 15079 | 随机 UUID |
| `$.tokenRows[*].created_at` | 15079 | 墙钟写库时间 |
| `$.tokenRows[*].updated_at` | 15079 | 墙钟写库时间 |
| `$.snapshots[*].id` | 3364 | 随机 UUID |
| `$.snapshots[*].created_at` | 3364 | 墙钟写库时间 |
| `$.signals[*].id` | 832 | 随机 UUID |
| `$.signals[*].metadata.trendFactors.cheatFamousDominance` | 692 | **真实语义差异 B1**（JS=null / Rust 缺键） |
| `$.signals[*].metadata.trendFactors.cheatFamousDominancePct` | 692 | **真实语义差异 B1** |
| `$.trades[*].id` / `signal_id` / `metadata.signalId` / `executed_at` | 108×4=432 | 随机 UUID / 墙钟执行时间 |
| `$.trades[*].metadata.factors.trendFactors.cheatFamousDominance` | 52 | **真实语义差异 B1** |
| `$.trades[*].metadata.factors.trendFactors.cheatFamousDominancePct` | 52 | **真实语义差异 B1** |
| `$.experimentStats.calculatedAt` | 1 | 墙钟统计时间 |
| `$.experimentsWrites[*].stats.calculatedAt` / `.stopped_at` | 2 | 墙钟时间 |
| `$.observation.durationMs` / `.replayYields` / `.maxYieldMs` | 3 | 墙钟/调度观测 |

**诊断（`--ignore-volatile` + 额外仅忽略 `snapshots[*].created_at`、`tokenRows[*].id/created_at/updated_at`；不作为 exact 证据）**：`equal=false, diffCount=1488`，且全部 1488 条恰为上述 4 个 `cheatFamousDominance*` 路径（692×2 + 52×2），无其它差异；`tradeSignalRef` 仍 `checked=216, diffs=0`。

**进一步隔离证明**：在诊断 ignore 基础上再加忽略这 4 个已知缺失键路径 → **`equal=true, diffCount=0`**。即：除未注入时钟/ID 的 volatile 字段与 B1 两键外，整份输出（832 信号全部 metadata 五段+全部 factors、108 成交、3364 快照、15079 tokenRows、52 perToken、stats、metrics）逐键一致。

### 5.2 Rust warm vs Rust frozen 及 JS vs Rust frozen

**Rust warm vs Rust frozen**：

- exact（无 ignore）：`equal=false, diffCount=53235`——全部为 volatile 字段（`tokenRows` id/created_at/updated_at 15079×3、`snapshots` id/created_at 3364×2、`signals.id` 832、`trades` id/signal_id/metadata.signalId/executed_at 108×4、`experimentStats.calculatedAt`、`experimentsWrites` calculatedAt/stopped_at、`observation` 3；分组与 JS-vs-warm 的 volatile 部分逐项同数）。行匹配/section 行数全等，`tradeSignalRef: checked=216, diffs=0`。
- 诊断（`--ignore-volatile` + 忽略 `snapshots[*].created_at`、`tokenRows[*].id/created_at/updated_at`）：**`equal=true, diffCount=0`**（`ignoredHits=53233`，`tradeSignalRef checked=216 diffs=0`）。即 warm 与 frozen 两份输出在语义层逐键完全相同（含 stats、metrics、全部 metadata、perToken、tokenRows/tokenStatuses）。

**JS warm vs Rust frozen**：

- exact：`equal=false, diffCount=54723`（与 JS-vs-warm 完全相同分类：volatile 53235 + B1 两键 1488）。
- 诊断：`equal=false, diffCount=1488`——全部为同一 B1 的 4 个 `cheatFamousDominance*` 路径（692×2 + 52×2）；`tradeSignalRef checked=216 diffs=0`。
- 结论：frozen 与 warm 对 JS 的差异集合完全一致；frozen 正确复用了 JS→Rust warm 预热出的同一缓存快照与 sidecar，且零 DB 装载查询。

## 6. 性能与 warm/frozen（阶段 E）

- JS warm：总耗时 `00:50:35.146→00:52:36.304 = 121.2s`；装载 `54.5s`（时间窗 token 集 ~4.5s；fourmeme 19977 行 11.4s；flap 341974 行 49.0s；graduation 50 个 8.3s；sidecar/索引 ~1.5s）；回放 `66.432s`；回放让出 6761 次（最长占用 201ms）；RSS 未单独埋点（Node 进程峰值未采集）。
- Rust warm（release）：总耗时 `01:03:40.492→01:26:02.470 = 1342.0s（22.37min）`；装载 `208.7s（3.48min）`；回放 `1132.942s（18.88min）`；RSS 峰值约 1.59 GB（`ps` 观测）。
  - 装载细分：start→token 集 1.5s + 6.2s；FA rosters/preFilter + token-meta sidecar（savedAt `01:03:48.262Z`，17298 票）至 `01:03:51.554Z`；flap 探针 41.5s（`01:03:51.55→01:04:33.05`）；flap delta 拉取 39.0s；fourmeme 探针 36.0s；fourmeme delta 拉取 39.8s；graduation 39.6s；block clock+索引 1.5s。缓慢根因：Rust `tick_source.rs` 的 probe/fetch 与 `data_sources.rs::load_graduation_events` 按 `GRAD_BATCH=50`/分块逐批**同步顺序**调用（`map_pool` 逻辑并发实现为同步循环），17298 token 产生 ~346 次 HTTP/平台，无 JS 的 Promise 并发 5；JS 相同逻辑约 54s（仅 cold fetch）。
  - 回放 18.88min vs JS 66.4s（约 17×慢）。frozen（零装载 DB 查询）回放同样 `1,149,387ms`（19.16min）——与 warm 的 1132.9s 同量级（+1.4%），说明差距主要来自 Rust 回放逐 tick 计算/写缓冲 flush，而非 DB 装载。写缓冲 flush 约每 5000 tick 一次、每次 0.2~1.7s（~66 次共约 ~80s），不是主因；疑似 Rust 未实现 JS 回测提速（如 `buildTriggerFactorMap` 便宜键子集/低成本预筛）或单线程热路径，待后续专项 profiling（N 级性能项）。
  - debug 构建对照（已中止）：回放 200s 仅推进约 25k/330590 tick（~125 tick/s，投影 ~80min），终止；正式对拍全部使用 release。
- Rust frozen（release）：总耗时 `01:26:16.689→01:45:48.440 = 1171.75s（19.53min）`；装载 `22.0s`（`01:26:16.689→01:26:38.687`；时间窗 token 集 3.2s；token-meta frozen 命中 + FA init 5.4s；ticks frozen 读 342124/19980 行含 delta 150/3 行 0.0s；flap/fourmeme 装配至 graduation ~5.1s；graduation frozen 50 个零 DB；block clock 0.04s；索引 2.5s）；回放 `1149.387s（19.16min）`，回放让出 76479 次（最长占用 43758ms）；RSS 未单独采样（warm 同二进制峰值约 1.59 GB 供参考）。frozen 装载较 warm 快 9.5×（208.7s→22.0s），直接验证 frozen 零 DB 查询/零探针/零拉取的装载加速。
- 缓存一致性：warm/frozen 均读同一 scope `win-20261223t000000000z_20261224t044000000z`；frozen 日志 `flap: frozen → 342124 行 / maxId=17241771（只读快照，零探针/零拉取，含 delta 150 行）`、`fourmeme: frozen → 19980 行 / maxId=17240461（含 delta 3 行）`、`token 元数据 frozen 快照命中: 17298 票（零 DB 查询）`、`graduation 事件装载: 50 个（frozen 快照，零 DB 查询）`；窗口过滤后 `330590 tick / 131882 块 / 50 graduation` 与 warm/JS 一致。

## 7. 发现（B/N）与差异分析（阶段 F）

### B1（阻断 exact 语义对拍；已在上游未推送提交修复，需合并后复验）

- 现象：目标 `b0da6d05c` 上 Rust 输出的 `signals[].metadata.trendFactors` 与 `trades[].metadata.factors.trendFactors` 缺少 `cheatFamousDominance`、`cheatFamousDominancePct` 两键（JS 为显式 `null`）；共 1,488 条差异（692 BUY 信号 ×2 + 52 成交 ×2；88 个 SELL 信号与 56 笔 SELL 成交的 trendFactors 不含这两键，两侧一致）。
- 根因：JS `FactorBuilder.js:689-690` 在显式快照模板中以 `?? null` 输出这两键；目标提交 Rust `richer-engine/src/abstract/lifecycle.rs::build_factor_values_for_time_series` 尚无 410-key 显式模板（直接拷贝 Rust FA FactorMap，而 Rust FA 不产出这两个已退役键，见 `FourMemeFactorAggregator.js:11871/12007` 注释「已随 G20/CD416 退役」）。
- 上游状态：本地 main 提交 `2991958b6` → 合并 `01679c505`（`feat(rust-backtest): M2 T5/T6/T7 row-level scenario fixtures ... + trendFactors/force-sell metadata parity fixes`）已加入 `TEMPLATE_FACTOR_KEYS`（含两键 `TplFallback::Null`）并修复 `force_sell_one` metadata `trendFactors` 嵌套；审计时该提交尚未推送，**运行结束后远端 main 已前进至 `b1dd6ab15` 并包含 `01679c505`**（本次未在新提交上重跑）。
- 处置：本次不在 182 改代码/补跑；建议在 `b1dd6ab15`（或后续 main）上重跑本对拍，预期诊断 diff=0（需由 QA 复验，不凭本报告预设通过）。

### N1（性能）：Rust release 回放较 JS 慢约 17×

- 同窗口同 330590 tick：Rust release 1132.9s vs JS 66.4s；frozen 若同速则与 DB 装载无关，属回放热路径性能；debug 构建慢至不可用（~80min 投影）。不阻塞语义/正确性，但阻塞以 Rust 替换生产跑批的可行性；需 profiling，优先检查 JS 已有回测提速（trigger keys 子集、cheap 预筛、fire 路径）在 Rust 是否缺位。

### N2（性能）：Rust warm 装载串行化

- probe_max_id / fetch chunks / graduation batches 在 Rust 为同步顺序（`map_pool` 逻辑并发仅记序），无 JS 的并发 5；17298 token 场景 warm 装载 208.7s vs JS cold 54.4s（JS 有缓存时更快）。frozen 模式规避了这些 DB 访问（22.0s，9.5× 加速），但正常 warm 跑批明显偏慢。属于性能/实现问题，不影响语义。

### N3（观察/可复现性）：真实生产运行无 Clock/IdGenerator 注入

- 随机 UUID（signals/trades/snapshots/tokenRows）与墙钟时间（executed_at/snapshots.created_at/tokenRows.created_at/updated_at/calculatedAt/stopped_at）必然无法 exact 相等；本次用 compare 的 `--ignore-volatile` + 明确列出的墙钟路径做诊断并逐条归因，exact 报告如实给出 54,723。若 Gate 要求 exact=0，需要 IdKind/idScript/Clock 注入式录制（spec 已列为缺口）。

### N4（小）：Rust 缓存 meta `savedAt` 写为 `1970-01-01T00:00:00.000Z`

- debug warm 首次 append delta 后 `flap.meta.json`/`fourmeme.meta.json` 的 `savedAt` 为 epoch 0（JS 写 ISO 当前时间）；不影响装载/过滤/frozen 校验（frozen 正常通过），但与 JS 元数据可观测字段不一致，建议核实（`ClockSite` 未注入/默认 0）。

### N5（日志差异，非输出语义）

- JS 日志逐次打印 `BuyEval`（758 行触发），Rust 仅打印部分（首次/稀疏）；Rust 额外有 25k `回放进度`/WriteBuffer flush 日志；`事件循环让出=75239次(最长占用37200ms)` 因回放墙钟长度不同而不同（observation）。不影响语义对拍。

## 8. 诚实缺口与未完成项

- **未达到 M2-T9 完整 Gate / M2 Gate 2**：仅完成一个真实代表窗口（28.67h）的 JS vs Rust release 生产 CLI warm/frozen 对拍；w1~w4 五个 48h 基线与金狗集合窗口、跨窗口统计、性能 benchmark 全套未跑。
- **B1 未在修复提交上复验**：`01679c505` 未推送/未合入 `origin/main`，本地未在 182 跑该提交；需合并后复跑确认 diag diff=0。
- **exact=0 未达成（生产时钟/UUID 未注入）**；IdKind/idScript/Clock 完整录制仍缺。
- **每 pointType / sellPointType / 119 门臂的完整 ReplayEngine tick→snapshot 重放**仍以既有 fixture 覆盖（本次窗口虽有 11 激活点位类型真实运行，但未做逐类型全量对拍矩阵）。
- **TPA active 基线类型**：当前注册表无激活 `tpaCheck=active` 类型，本次日志 `跳过 TPA 门预载与钱包索引`，TPA 真实路径未覆盖（与既有 QA 缺口一致）。
- **性能收口**：Rust release 回放 17× 慢 + warm 装载串行化 + debug 不可用；本次只记录未优化（未改 182 代码）。
- **Rust frozen 完整对拍**：已完成（frozen release completed；JS vs frozen 同 JS vs warm 差异集合；warm vs frozen 诊断 diff=0；里程碑 61/61 全等）。frozen 仅验证了「缓存已预热后只读」路径；「冷缓存直接 frozen fail-loud」未在本次 182 数据上单独构造（由既有单元测试覆盖）。
- 未跑真实发单/live；未启动 web server；未修改 182 主树；未删除任何实验行。

## 9. 复现步骤与清理（阶段 G）

### 9.1 复现步骤（182，隔离工作树）

```bash
# 1) 隔离工作树（target 必须是 origin/main 已推送提交；不碰主树）
cd /home/ubuntu/richer-js && git fetch origin main
git worktree add --detach /home/ubuntu/richer-js-m2parity-b0da b0da6d05c4ea369183352554f1461a4499062318
WT=/home/ubuntu/richer-js-m2parity-b0da
ln -s /home/ubuntu/richer-js/node_modules $WT/node_modules
cp /home/ubuntu/richer-js/config/.env $WT/config/.env && chmod 600 $WT/config/.env
cd $WT
git rev-parse --short HEAD                     # 期望 b0da6d05
git status --short | grep -v '^??'             # 期望空

# 2) 版本闸门（JS 侧；Rust 常量见 constants.rs）
node -e '
const R=require("./src/market-analysis/point-type-router.js");
const FP=require("./src/market-analysis/factor-pre-buy-check.js");
const S=require("./src/market-analysis/sell-point-type-router.js");
console.log("PT="+R.POINT_TYPE_VERSION,"FP="+FP.FACTOR_PREBUY_VERSION,"SPT="+S.SELL_POINT_TYPE_VERSION);
if(R.POINT_TYPE_VERSION!=="PT333"||FP.FACTOR_PREBUY_VERSION!=="FP183"||S.SELL_POINT_TYPE_VERSION!=="SPT8") process.exit(3);'

# 3) 构建（首次离线缺 13 个锁定 crate 时先 cargo fetch；见 §2）
export CARGO_TARGET_DIR=/home/ubuntu/richer-js-m2parity-target-b0da
source ~/.cargo/env
cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli

# 4) DB 空闲检查（service key）：experiments backtest ∧ status∈{running,initializing} 必须 0 条
# 5) 克隆（基底 ba669d12-4bbc-4877-9001-d0b81bf0f5c8，同窗口/同包；只建行）
node scripts/clone-experiment.cjs --src ba669d12-4bbc-4877-9001-d0b81bf0f5c8 --name m2parity-js-<ts>
node scripts/clone-experiment.cjs --src ba669d12-4bbc-4877-9001-d0b81bf0f5c8 --name m2parity-rust-relwarm-<ts>
node scripts/clone-experiment.cjs --src ba669d12-4bbc-4877-9001-d0b81bf0f5c8 --name m2parity-rust-relfrozen-<ts>

# 6) JS warm（填充/预热缓存）
node main.js start-experiment -e <jsExpId> --force > logs/m2parity-js-run.out 2>&1

# 7) Rust warm（正常模式；同 cwd 共享 data/tick-cache/backtest）
env TZ=UTC $CARGO_TARGET_DIR/release/richer-cli backtest -e <rustWarmId> --force \
  > logs/m2parity-rust-relwarm-run.out 2>&1

# 8) Rust frozen（只读同一 scope 缓存/sidecar；独立实验行）
env TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1 $CARGO_TARGET_DIR/release/richer-cli backtest -e <rustFrozenId> --force \
  > logs/m2parity-rust-relfrozen-run.out 2>&1

# 9) 导出 + 对拍（导出脚本随本报告分支提交）
node scripts/rust-parity/export-backtest-parity.cjs --exp <jsExpId> \
  --log logs/m2parity-js-run.out --out /home/ubuntu/m2parity-out/js-warm.json
node scripts/rust-parity/export-backtest-parity.cjs --exp <rustWarmId> \
  --log logs/m2parity-rust-relwarm-run.out --out /home/ubuntu/m2parity-out/rust-relwarm.json
node scripts/rust-parity/export-backtest-parity.cjs --exp <rustFrozenId> \
  --log logs/m2parity-rust-relfrozen-run.out --out /home/ubuntu/m2parity-out/rust-relfrozen.json

# exact（不忽略任何字段）
node scripts/rust-parity/compare.cjs --module backtest \
  --js /home/ubuntu/m2parity-out/js-warm.json --rust /home/ubuntu/m2parity-out/rust-relwarm.json \
  --max-diffs 100 --json > /home/ubuntu/m2parity-out/cmp-exact-js-relwarm.json
# 诊断（仅忽略随机 id / wall-clock 字段；不作为 exact 证据）
node scripts/rust-parity/compare.cjs --module backtest \
  --js /home/ubuntu/m2parity-out/js-warm.json --rust /home/ubuntu/m2parity-out/rust-relwarm.json \
  --ignore-volatile \
  --ignore '$.snapshots[*].created_at' \
  --ignore '$.tokenRows[*].id' \
  --ignore '$.tokenRows[*].created_at' \
  --ignore '$.tokenRows[*].updated_at' \
  --max-diffs 100 --json > /home/ubuntu/m2parity-out/cmp-diag-js-relwarm.json
```

### 9.2 清理（已实际执行）

- 进程：本次启动的所有进程均已退出（JS `23460660`、Rust warm debug `37c2b5a4` 已 kill 并置 stopped、Rust warm release `a714ff92`、Rust frozen release `e4b81b8c`）；未触碰其它实验/进程；清理后复核 DB `runningBacktests=[]`。
- 182 隔离工作树 `/home/ubuntu/richer-js-m2parity-b0da`：保留用于证据（`logs/m2parity-*.out` 5 份、`data/tick-cache/backtest/win-20261223...` 43 MB 缓存）；已删除 `config/.env` 副本（0600）与 `node_modules` 符号链接、以及两个未跟踪脚本副本（同内容已入本地报告分支）；`git status` 已跟踪脏=0，HEAD=`b0da6d05`。
- 182 构建产物：已删除 `CARGO_TARGET_DIR`（debug 1.2 GB + release 156 MB，共 1.4 GB）与 `/home/ubuntu/m2parity-build*.log`；磁盘可用由清理前 13 GB 回升至 15 GB。未触碰主树 `rust/target`。
- 182 导出物：`/home/ubuntu/m2parity-out/` 保留小型证据（`evidence-summary.json` 15 KB、6 份 compare 摘要 JSON 约 1.4 MB、`cmp-diag-js-relwarm-minus-known.json`、`cmp-diag-warm-frozen.json`）；三份 37 MB 导出 JSON（`js-warm.json`/`rust-relwarm.json`/`rust-relfrozen.json`）与 18.7 MB 全量 exact 明细 `cmp-exact-full-js-relwarm.json` 已在比较完成后删除（可由导出脚本重建），均不入 git。
- 实验行：5 个新建实验行全部保留（不删除）：`23460660`(completed)、`a714ff92`(completed)、`e4b81b8c`(completed)、`37c2b5a4`(stopped，debug 中止含部分数据：signals 7 / trades 2 / snapshots 191 / tokens 493)、`68e158d9`(stopped，未运行)。
- 未 push；未修改 182 主树（HEAD `3edb9f6e`，已跟踪脏=0）；未修改 `Cargo.toml`/`Cargo.lock`；crates 缓存新增 13 个锁定 crate（registry 36 MB→46 MB，约 10 MB）保留在 `~/.cargo/registry`；`/tmp/richer-curl-*.conf` 已清理。
