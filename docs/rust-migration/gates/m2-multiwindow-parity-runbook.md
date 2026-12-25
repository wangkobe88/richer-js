# M2 Gate 2 多窗口 JS↔Rust 回测对拍 Runbook（准备版）

- 日期：2026-12-25（UTC）
- 性质：**准备文档 + 可复现工具**；**不表示 M2-T9 / M2 Gate 2 完成**。`gate2Complete=false` 写死在工具输出与 evidence JSON 中。
- 适用仓库：`richer-js`（本地 main `75de9e10c`；182 主树 inventory 时 HEAD `3edb9f6e`，daily cron 自动同步、滞后 ≤12h）。
- 配套工具（本次新增，零外部依赖）：
  - `scripts/rust-parity/m2-multiwindow-manifest.json` — 多窗口目标清单（可编辑）
  - `scripts/rust-parity/plan-m2-multiwindow-parity.cjs` — 只读规划/校验/克隆编排（复用 `scripts/clone-experiment.cjs` + `scripts/tmp-mm-set-window.cjs`）
  - `scripts/rust-parity/summarize-m2-multiwindow-parity.cjs` — 多窗口对拍汇总（复用 `export-backtest-parity.cjs` 导出物 / `compare-backtest.cjs` 比较核）
  - `test/_test_rust_parity_multiwindow_plan.cjs` — 零 DB 零网络单测（plan/汇总/篡改反证）
- 前序必读：`m2-182-parity-run-report.md`、`m2-182-parity-rerun-b1-closed.md`、`m2-perf-round2-report.md`。

---

## 1. 只读盘点（2026-12-25 04:30Z~04:40Z，182 只读小查询）

> 盘点方式：182 `/home/ubuntu/richer-js` 内 `dbManager` 单次小查询（`trading_mode=backtest` 的 250 行元数据 + 指定 id 的 config 投影；无全表聚合/无写/未打印 secret）；缓存目录 `ls/du`；`ps`/`git worktree list`/`df`/`uptime`。
> 182 当时状态：perf3 并行会话**正在跑** `483611ea-48c2-4374-ae88-94fbee338c3a`（`m2perf3-rust-full-base`，worktree `/home/ubuntu/richer-js-r3`，`BACKTEST_TICK_CACHE_FROZEN=1 R3PROF=1`，CARGO_TARGET_DIR `/home/ubuntu/richer-js-r3-target`）；live `a000d92c` 进程在跑；load≈2.3 / 4 vCPU；根盘 178G 已用 157G，**仅 ~14G 可用**；255 个 git worktree。**因此本轮未运行任何回测/构建/commit，仅交付工具+文档。**

### 1.1 当前可用 JS / Rust 对拍基线实验

DB `experiments` 中 `trading_mode=backtest` 共 250 行、12 个不同窗口；**当前无任何 `sourceExperimentId` 或 `caseCollectionId` 的回测行**。所有以下行均为 **backtest / stopped 或 completed / platform=both / strategyId `479f3109-41ac-4424-bb2b-5309c47ee88a`（trading-standard-v1 v185）/ signalGateReal=true / initialBalance=100**（外层 name/状态见下表）：

| 实验 id（短） | 名称 | 窗口（UTC） | 状态 | 作用 / 备注 |
|---|---|---|---|---|
| `23460660` | m2parity-js-20261225T0049Z | 12-23T00:00 ~ 12-24T04:40（28.67h） | completed | **JS 基线**（832 signals / 108 trades / 3364 snapshots / 15079 tokenRows） |
| `2cc810e9` | m2perf2-rust-warm-20261225T035842Z | 同上 | completed | **Rust perf2 warm**（装载 68.9s / 回放 205.2s；diag diff=0） |
| `8d4167e9` | m2perf2-rust-frozen-20261225T035842Z | 同上 | completed | **Rust perf2 frozen**（装载 14.0s / 回放 206.6s；diag diff=0） |
| `45a54c75` / `57e1b9d1` | m2parity-rust-b1closed-warm/frozen | 同上 | completed | B1 关闭复核（warm/frozen；diag diff=0） |
| `a714ff92` / `e4b81b8c` | m2parity-rust-relwarm/relfrozen | 同上 | completed | 首轮 release 基线（未优化 17×） |
| `37c2b5a4` / `68e158d9` | m2parity-rust-warm/frozen（debug） | 同上 | stopped | debug 中止 / 未运行；**留行不删** |
| `ce55df11` | m2parity-opt-full-frozen-20261225 | 同上 | completed | 回放优化版 full frozen（276.9s） |
| `3a151ab6` | m2parity-js-w1240-20261225 | 12-23T12:40 ~ 13:10（30m） | completed | 30m JS 对照（70 signals / 2 trades） |
| `8b1d19ee` | m2parity-js-w30m-20261225 | 12-23T00:00 ~ 00:30（30m） | completed | 30m JS 对照 |
| `de6dabbb` / `4b130a0b` / `e33754d5` | m2parity-prof/opt/cleanopt-w1240 | 12-23T12:40 ~ 13:10 | completed | 30m Rust 剖析/优化/干净补丁版 |
| `8896476d` | m2parity-prof-w30m-20261225T015802Z | 12-23T00:00 ~ 00:30 | stopped | 零数据留行 |
| `1b14f5db` | m2perf3-rust-30m-base | 12-23T00:00 ~ 00:30 | completed | perf3 并行会话 30m 基线（在途性能构建，**不作干净对拍基线复用**） |
| `483611ea` | m2perf3-rust-full-base | 12-23T00:00 ~ 12-24T04:40 | **running** | 盘点时正在跑（perf3 并行会话）；勿干扰 |
| `ba669d12` | pl1610-trt-wp | 12-23T00:00 ~ 12-24T04:40 | completed | **wp 基底模板**（clone 源；pack 479f3109） |

单窗对拍结论（沿用既有报告，不重复宣告）：JS `23460660` vs perf2 warm/frozen **诊断 diff=0**、exact 53,235 全 volatile（随机 UUID/墙钟 + observation 计时，无 IdKind/Clock 注入）、行全 matched、tradeSignalRef 216/0、完整性三条 0/0/0。**该结论只覆盖单代表窗口，不等于多窗口 Gate 2。**

### 1.2 CLAUDE 主测窗口 / 金狗集合 / 现行五窗

| 对象 | 定义 / 集合 | DB 中是否有 backtest 行 | 缓存（182 主树或工作树） | 缺口 |
|---|---|---|---|---|
| 金狗 68 集合 | Case 集合 `afd3c34f-19d7-431a-a13f-19d94f9aab0c`（近期新一轮金狗） | **0 行**（无 `caseCollectionId` 回测行；旧 `a890427c` 已不在 DB） | 主树 `case-afd3c34f-...` **114MB** | 需手工建 case 模板基底 + 新建 JS/Rust 行；DB 现有成员 **353**（历史文档 68 已扩容） |
| 大金狗集合 | Case 集合 `a8414632-7c24-4762-9253-c49bb0f53105` | **0 行** | 主树 `case-a8414632-...` **75MB** | 同上；DB 现有成员 **145** |
| CLAUDE w1 | 2026-12-05T03:19:14Z ~ 2026-12-07T00:00:00Z（44.68h，断流前） | **0 行**（历史基线行已归档删除） | 主树 `win-20261205t031914000z_20261207t000000000z` 28MB | 需新建 JS/Rust 行（base `ba669d12` 克隆后 `tmp-mm-set-window` 改窗）；历史基线数字因版本漂移不可直接比 |
| CLAUDE w2 | 2026-12-07T00:00:00Z ~ 2026-12-08T16:00:00Z（40h，断流前；断流 16:06Z） | **0 行** | 主树 `win-20261207t000000000z_20261208t160000000z` 51MB | 同上 |
| CLAUDE w3 | 2026-12-10T00:25:55Z ~ 2026-12-12T04:30:00Z（52.07h，断流后样本外） | **0 行** | 主树 `win-20261210t002555000z_20261212t043000000z` 89MB | 同上（历史注：~491,922 ticks / 22,190 tokens） |
| CLAUDE w4（构造位） | 现行五窗组对应 2026-12-12T14:40:00Z ~ 2026-12-14T14:40:00Z（48h）；模板 `6fc54ef4-20e2-4284-b186-b33f08ba7e0c`（`loop-20261223-1340Z-combo3-w4`） | 模板行存在（completed），**无 JS/Rust 对拍行** | 主树无 14:40 窗口缓存（仅有 12-12T04:30/07:50 等旧 scope） | 需新建 JS/Rust 行；base 窗口已匹配，无需 set-window |
| 现行五窗 w0~w3 | 12-20~12-22 / 12-18~12-20 / 12-16~12-18 / 12-14~12-16（各 48h，14:40Z 锚） | 模板：`18d16343`(w0) / `d0ceed92`(w1) / `45f62073`(w2) / `6b24be41`(w3)（pl1610-trt-w0..w3）；**无 JS/Rust 对拍行** | 主树 cache 快照未见 14:40 窗口（需 warm 拉取或从源 worktree 复制） | 需新建 JS/Rust 行 |
| 30m smoke 子窗 | 12-23T00:00~00:30 / 12-23T12:40~13:10 | JS 行 `8b1d19ee`/`3a151ab6` 存在；Rust 仅有 perf3/历史插桩行 | `m2parity-rerun` 工作树 ~1MB / 1.6MB | 干净同提交行需新建（smoke 用） |

> 历史数据提示：`wss_price_ticks` 于 2026-12-08 清过老数据，保留自 12-05 03:19 起；CLAUDE w1/w2/w3 缓存仍在主树，但运行前应以 warm 模式重新验证 sidecar/窗口装载（不要直接信任历史 sidecar）。执行前若 DB 查询显示目标窗口 tick 为空/异常，立即停手记录，不要用空结果冒充对拍。

### 1.3 需要新建的实验行与预计资源

- **需要新建独立 JS/Rust backtest 实验行**（每窗口建议 3 行：`js`、`rustWarm`、`rustFrozen`；同窗同包同模式，仅名称不同）：`w1`、`w2`、`w3`、`latest-w0`~`latest-w4`、`smoke-30m-a/b`（可选）、以及两个金狗集合（case 通道，需手工建模板基底）。`wp` 已有可复用行（`existing` 写进 manifest），无需新建。
- **预计耗时**（基于单窗 28.67h 实测，仅估算；48h 窗口按 tick 比例放大）：
  - 28.67h：JS 装载 54s + 回放 66s ≈ **2min**；Rust warm 装载 69s + 回放 205s ≈ **4.6min**；Rust frozen 装载 14s + 回放 207s ≈ **3.7min**；导出+对拍 ~1–2min。一轮三行 ≈ **8–9min**。
  - 48h 窗口（tick 约 1.4–1.8× 代表窗）：JS ≈ 90–120s 回放；Rust ≈ 290–380s 回放；**每窗三行 ≈ 9–13min**（串行）。
  - 30m smoke 子窗：JS 秒级 / Rust 十几秒（单窗 28.67h 的 ~1.7%）；适合先验证工具链。
  - 全量 13 目标（含 case）串行预计 **1.5–2.5h+**（不含构建/故障重试）；建议先 smoke + w1 再逐窗推进。
- **磁盘**（根盘仅 ~14G 可用）：每 48h 窗口 tick cache ~30–120MB；每侧导出 JSON ~30–60MB（pair ~60–120MB）；exact 全量 compare 明细可 ~20MB；Rust release target ~0.2–1GB（`CARGO_TARGET_DIR` 独立目录）。**每窗导出+比较完成后立即删除大 JSON（保留小 evidence）；勿在 182 同时保留多个 worktree/target；先清 target 再开始下一窗。** 实验行永不删除。

---

## 2. 工具说明

### 2.1 Planner：`plan-m2-multiwindow-parity.cjs`

```bash
# 纯 dry-run（零 DB / 零网络 / 零写；本地可跑，无需 node_modules）
node scripts/rust-parity/plan-m2-multiwindow-parity.cjs \
  --manifest scripts/rust-parity/m2-multiwindow-manifest.json \
  --target w1 --run-tag 20261225T050000Z --dry --json --out logs/m2mw-plan-w1.json

# 182 只读 DB 校验（base/existing 行形状、同窗口同包、JS/Rust config 去 name/desc/strategyResolved 后逐键一致、m2mw-* 命名冲突、running backtest 告警）
node scripts/rust-parity/plan-m2-multiwindow-parity.cjs --target w1 --run-tag <tag> --check-db --json

# 182 新建实验行（仅 window 目标；调用既有 clone-experiment.cjs；base 窗口不匹配时再调用 tmp-mm-set-window.cjs）
node scripts/rust-parity/plan-m2-multiwindow-parity.cjs --target w1 --run-tag <tag> --commit --json --out logs/m2mw-commit-w1.json
```

安全语义：
- 默认 dry-run；`--commit` 自动先 `--check-db`；任何校验错误存在时**不克隆任何行**。
- 只允许 `tradingMode=backtest`；`cloneArgs` 禁止 `--mode/--no-gates/--executor/--reuse-wallet`。
- **case 目标 `--commit` 明确拒绝**（existing `clone-experiment.cjs` 不支持切换 `backtest.caseCollectionId`；须按既有 `scripts/tmp-create-case-backtest.cjs` 口径手工建一个 case 模板行，把它作为 manifest `baseExperimentId` 后再规划/克隆）。
- 新行名 `m2mw-<id>-<js|rustwarm|rustfrozen>-<runTag>`；`--commit` 绝不修改/删除既有实验行；`NEW_ID` 解析失败/后续失败时已建行仍保留（不删）。克隆后自动做只读校验（`createdVerification`）：新行必须 `backtest` / `stopped` / 名称与窗口符合计划 / `strategy_signals=0` 且 `trades=0`；校验失败仅记录 error，不修不删。
- `tmp-mm-set-window.cjs` 已有断言：backtest / stopped / 零信号零成交 / 时间窗通道 / 写后回读；仅在 base 窗口 ≠ 目标窗口时作为克隆后步骤。

### 2.2 Summarizer：`summarize-m2-multiwindow-parity.cjs`

```bash
# 方式 A：manifest + 运行目录约定（m2mw-<id>-js.json / m2mw-<id>-rustfrozen.json / 同名 .out / 可选 -cmp-exact.json/-cmp-diag.json）
node scripts/rust-parity/summarize-m2-multiwindow-parity.cjs \
  --manifest scripts/rust-parity/m2-multiwindow-manifest.json \
  --runs-dir /home/ubuntu/m2mw-out/<tag> --target w1 \
  --target-commit $(git rev-parse HEAD) --out /tmp/m2mw-evidence-w1.json
# 方式 B：显式 spec JSON（含每 run 的 paths）
node scripts/rust-parity/summarize-m2-multiwindow-parity.cjs --spec <spec.json> [--dry] [--json] [--require-pass]
```

- 若提供 `-cmp-exact.json`/`-cmp-diag.json` 则直接汇总；否则用 `compare-backtest.cjs` 在进程内计算：
  - **exact**：无 ignore，`--max-diffs` 默认 60000（归因需要全量）。
  - **diagnostic**：`--ignore-volatile` + `$.snapshots[*].created_at` + `$.tokenRows[*].id/created_at/updated_at`（与单窗报告口径一致；绝不冒充 exact）。
- 每 run 输出：exact/diag `equal/diffCount/shown/rows/relations/ignoredHits/attribution`（`volatileCount`/`semanticCount`/`complete`/`semanticGroups`/`volatileGroups`/`diffGroups`）、完整性三条（`[ERROR]`/`落库失败`/`因子门异常`）+ terminal、装载/回放/总耗时、回放里程碑对拍（common/diffs）、版本 token（PT/FP/SPT/CF/AF/BPF）、stats/metrics 一致性、`verdict`：
  - `PASS_DIAG_EQUAL`：diag equal（diff=0）∧ 完整性三条 0 + terminal completed（两侧）∧ exact 要么 equal 要么仅 volatile 且归因完整。
  - `FAIL_SEMANTIC_DIFF`：diag 有差异（含非 volatile 归因）。
  - `FAIL_COMPLETENESS`：diag 相等但完整性/terminal 异常。
  - `FAIL_EXACT_NONVOLATILE`：exact 存在非 volatile 差异（即使 diag 相等）。
  - `INCOMPLETE`：导出/日志/compare 缺失或输入错误。
- `--require-pass`：任一 run 非 `PASS_DIAG_EQUAL` 时退出码 1。
- **不输出大 diff 数组**；evidence 小 JSON 附带 `gate2Complete=false` 与已知缺口 notes。

### 2.3 单测

```bash
node test/_test_rust_parity_multiwindow_plan.cjs
node test/_test_rust_parity_compare.cjs
node test/_test_rust_parity_compare_backtest.cjs
```

`_test_rust_parity_multiwindow_plan.cjs` 覆盖：真实 manifest 结构、clone/set-window 命令、case commit 拒绝、manifest 篡改（重复 id/非法窗口/同 id JS/Rust/复用基底/跨 target 复用 existing/live 模式/禁止 cloneArgs/计划名冲突）、DB 快照纯校验（base 非 backtest/包不符/源通道改窗/对拍 config 不一致/窗口不符/running/existing 复用覆盖）、汇总 PASS/FAIL 路径、volatile vs semantic 归因、完整性/里程碑/缺失日志/截断归因/预计算 compare、manifest 自动发现、CLI 退出码。零 DB 零网络零写入。

---

## 3. 逐窗执行步骤（182）

> 前置：确认 182 无 perf3/GMGN/cargo/回测在跑（`ps -eo pid,etime,pcpu,args | grep -E 'cargo|rustc|richer-cli|start-experiment|run-backtest'`；`uptime`；`df -h /` 至少留 ~5G）。**若并行会话在跑任何回测/构建，等其结束或暂停本轮**，禁止并发抢 182。不要让任何进程碰 live 实验。

### 3.1 隔离工作树 + 版本闸门

```bash
cd /home/ubuntu/richer-js && git fetch origin main
TARGET=<target-commit-sha>
git worktree add --detach /home/ubuntu/richer-js-m2mw-$TARGET_SHORT $TARGET
WT=/home/ubuntu/richer-js-m2mw-$TARGET_SHORT
ln -s /home/ubuntu/richer-js/node_modules $WT/node_modules
cp /home/ubuntu/richer-js/config/.env $WT/config/.env && chmod 600 $WT/config/.env   # 绝不打印内容
cd $WT
git merge-base --is-ancestor $TARGET HEAD && echo ancestor-ok
git status --short | grep -v '^??'    # 期望空
git rev-parse --short HEAD

# JS 版本闸门（在树内打印并断言）
node -e '
const R=require("./src/market-analysis/point-type-router.js");
const FP=require("./src/market-analysis/factor-pre-buy-check.js");
const S=require("./src/market-analysis/sell-point-type-router.js");
console.log("PT="+R.POINT_TYPE_VERSION,"FP="+FP.FACTOR_PREBUY_VERSION,"SPT="+S.SELL_POINT_TYPE_VERSION);'

# Rust 常量对齐核对（读文件，不改）
grep -nE 'POINT_TYPE_VERSION|FACTOR_PREBUY_VERSION|SELL_POINT_TYPE_VERSION' \
  rust/crates/richer-strategy/src/strategy/constants.rs

# 独立 target + release（--offline；缺锁包时先 cargo fetch 仅锁文件既有包，不改 Cargo.*）
export CARGO_TARGET_DIR=/home/ubuntu/richer-js-m2mw-target-$TARGET_SHORT
source ~/.cargo/env
cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli
ls -lh $CARGO_TARGET_DIR/release/richer-cli
```

版本闸门记录：`PT333 / FP183 / SPT8`、策略包 `trading-standard-v1` 当前最新版本（v185 at inventory；运行前查 DB `strategy_library` 确认，并核对两引擎启动横幅一致）。**若树上版本与期望不符，停手（旧代码上的对拍比不跑更糟）**。

DB 空闲检查（service key 只读小查询；任何 `running/initializing` backtest 必须 0）：

```bash
cd $WT && node -e '
const path=require("path");
require("dotenv").config({path:path.join(process.cwd(),"config/.env")});
const {dbManager}=require("./src/services/dbManager");
(async()=>{const db=dbManager.getClient();
 const q=await db.from("experiments").select("id,experiment_name,status").eq("trading_mode","backtest").in("status",["running","initializing"]).limit(50);
 if(q.error) throw new Error(q.error.message);
 console.log("runningBacktests="+q.data.length, JSON.stringify(q.data));
 process.exitCode=q.data.length===0?0:3;})();'
```

同时确认主树/其它工作树无 cargo/backtest 进程。

### 3.2 规划 + 只读校验 + 新建实验行（每窗）

```bash
TAG=$(date -u +%Y%m%dT%H%M%SZ)
OUT=/home/ubuntu/m2mw-out/$TAG; mkdir -p $OUT
node scripts/rust-parity/plan-m2-multiwindow-parity.cjs --target w1 --run-tag $TAG --dry --json --out $OUT/plan-w1-dry.json
node scripts/rust-parity/plan-m2-multiwindow-parity.cjs --target w1 --run-tag $TAG --check-db --json --out $OUT/plan-w1-db.json
# 人工复核输出：base 行 backtest/同包/窗口或 set-window 警告；无 errors；runningBacktests=[]。
node scripts/rust-parity/plan-m2-multiwindow-parity.cjs --target w1 --run-tag $TAG --commit --json --out $OUT/commit-w1.json
```

记录 `created` 中 3 个新 id（`js` / `rustWarm` / `rustFrozen`）与 `createdVerification`（须全部 OK：backtest/stopped/零信号零成交/名称与窗口一致）。`--commit` 只调用 `clone-experiment.cjs`（base 窗口不匹配时再调 `tmp-mm-set-window.cjs`），随后只读校验新行。**不得删除或改写任何既有行**；若中途失败，保留已建行（零数据 stopped）并记入执行记录，换新 `--run-tag` 重来。

case 目标（金狗）：先按既有 `scripts/tmp-create-case-backtest.cjs` 口径建一个 `status=stopped/backtest` 的 case 模板（`backtest={caseCollectionId:<id>, maxTickRows, signalGateReal}`，无 `startTime/endTime/sourceExperimentId`），验证零信号零成交后写入 manifest 的 `baseExperimentId`，再按上面流程 clone；planner 的 `--commit` 对 case 目标始终拒绝。

### 3.3 运行（串行；同窗先 JS warm → Rust warm → Rust frozen）

```bash
cd $WT
# JS warm（同时预热/写入本 scope tick cache + token-meta/graduation sidecar）
node main.js start-experiment -e <jsId> --force > logs/m2mw-w1-js.out 2>&1
# Rust warm（正常缓存模式：校验 probe/delta，同 cwd 共享 data/tick-cache/backtest）
env TZ=UTC $CARGO_TARGET_DIR/release/richer-cli backtest -e <rustWarmId> --force > logs/m2mw-w1-rustwarm.out 2>&1
# Rust frozen（只读同一 scope 缓存/sidecar；缺失/失配 fail-loud，绝不回落 DB 拉取）
env TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1 $CARGO_TARGET_DIR/release/richer-cli backtest -e <rustFrozenId> --force > logs/m2mw-w1-rustfrozen.out 2>&1
```

- **不要并发跑多窗**（182 4 vCPU/14G；历史事故 MAX_CONCURRENT=2 曾触发 `更新信号失败 fetch failed`；跑批一律串行）。
- 每步启动前确认无其它 backtest 在跑；不得启动 live/virtual；不得跑 web。
- 注意 Rust frozen 需要 JS 先预热出同 scope 缓存；若只做快速 smoke，可只跑 JS + Rust frozen，但正式证据建议 warm+frozen 都跑（验证 warm/frozen 语义一致 + 缓存链路）。
- 目标窗口未缓存时，JS warm 会拉取（可能较慢，注意 14G 磁盘）；若从历史工作树复制既有 cache，只读复制到**本隔离工作树**，不要写主树 cache。

### 3.4 导出 + 对拍

```bash
cd $WT
node scripts/rust-parity/export-backtest-parity.cjs --exp <jsId> \
  --log logs/m2mw-w1-js.out --out $OUT/m2mw-w1-js.json
node scripts/rust-parity/export-backtest-parity.cjs --exp <rustFrozenId> \
  --log logs/m2mw-w1-rustfrozen.out --out $OUT/m2mw-w1-rustfrozen.json

# 方式 1（推荐）：summarizer 自动计算 exact + diagnostic 并输出小 evidence
node scripts/rust-parity/summarize-m2-multiwindow-parity.cjs \
  --manifest scripts/rust-parity/m2-multiwindow-manifest.json --runs-dir $OUT --target w1 \
  --target-commit $(git rev-parse --short HEAD) --out $OUT/evidence-w1.json --require-pass
# 注（N10）：默认 FAIL/INCOMPLETE 仍 exit 0，脚本/自动化调用务必带 --require-pass（非零退出）
# 方式 2：显式 compare（可用于复核/把 compare JSON 留给 summarizer 汇总）
node scripts/rust-parity/compare.cjs --module backtest \
  --js $OUT/m2mw-w1-js.json --rust $OUT/m2mw-w1-rustfrozen.json \
  --max-diffs 60000 --json > $OUT/m2mw-w1-cmp-exact.json
node scripts/rust-parity/compare.cjs --module backtest \
  --js $OUT/m2mw-w1-js.json --rust $OUT/m2mw-w1-rustfrozen.json \
  --ignore-volatile --ignore '$.snapshots[*].created_at' \
  --ignore '$.tokenRows[*].id' --ignore '$.tokenRows[*].created_at' --ignore '$.tokenRows[*].updated_at' \
  --max-diffs 500 --json > $OUT/m2mw-w1-cmp-diag.json
```

期望：`verdict=PASS_DIAG_EQUAL`；`diag.equal=true,diffCount=0`；exact `diffCount` 若 >0 且 `attribution.complete=true`、`semanticCount=0`（全部为随机 UUID/墙钟/observation volatile）；行全 matched、`tradeSignalRef diffs=0`；`completeness.ok=true`；`milestones.parity.diffs=0`；`versions.match=true`；`statsMatch=true`、`metricsMatch=true`。**若 exact 归因 `complete=false`（diff 被 maxDiffs 截断）或出现任何 semantic group → 不算通过，保留证据并排查。**

### 3.5 完整性三条（额外手工复核）

```bash
for f in logs/m2mw-w1-js.out logs/m2mw-w1-rustfrozen.out logs/m2mw-w1-rustwarm.out; do
  echo "== $f =="
  grep -ac '\[ERROR\]'  "$f" || true
  grep -ac '落库失败'     "$f" || true
  grep -ac '因子门异常'   "$f" || true
  grep -a '实验终态'      "$f" | tail -1
  grep -a '收益统计已写入' "$f" | tail -1
  grep -a '策略包解析'    "$f" | head -1
done
```

三条必须全 0，terminal 必须 `completed`，两侧统计行/metrics 数值一致（observation 除外）。**结果出现「零效应/逐位相同」或全部通过时，先核对运行树 HEAD 与版本横幅，而不是直接下结论。**

### 3.6 多窗汇总

各窗 evidence 收集完后：把每窗小 evidence JSON 汇总（可再跑一次 `summarize` 指定同一 `--runs-dir` 与多个 `--target`，输出一份 `m2-multiwindow-evidence.json`）；只把小 evidence + 报告提交到 `docs/rust-migration/gates/`（大导出 JSON 不入 git）。**报告必须写明 `gate2Complete=false` 与残余缺口，不得标 Gate 2 完成。**

### 3.7 清理（不删实验行）

- 进程：确认 JS/Rust 回测进程全部退出；复核 DB `runningBacktests=[]`。
- 大文件：比较完成后删除 `$OUT/m2mw-*-js.json` / `-rust*.json`、全量 exact 明细（可重建）；保留小 evidence / 关键 compare 摘要。
- 构建：删除本轮 `CARGO_TARGET_DIR`（~0.2–1GB）；删除临时 build log。
- 工作树：保留 logs（或复制到本地后删除）；删除 `config/.env` 副本（0600）与 `node_modules` 符号链接；确认主树未被修改（`git -C /home/ubuntu/richer-js status --short | grep -v '^??'` 空、HEAD 未变）。
- **实验行：全部保留（不删除）。** 仅当用户明确裁定后才可用 `exp-cleanup` 归档删除。

---

## 4. 失败 / 回滚

- **回测失败/中止/脏行**：停进程；实验行保留（不删）；置/确认 stopped 走既有流程或留 terminal failed；记录原因。**不要用已有部分数据的行重跑**——换新 `--run-tag` 新建洁净行。
- **克隆命名冲突**：换 `--run-tag`（planner DB check 会报 `计划实验名已存在`）。
- **base/existing 校验失败**（非 backtest、包不一致、窗口不一致、config 不一致、running）：planner 不克隆；修正 manifest/base 或换基底模板。
- **Rust frozen fail-loud**（缓存/侧车缺失或失配）：只在本隔离工作树内重跑 JS warm 重建缓存，再 frozen；不得回落读主树/他人工作树缓存冒充。
- **对拍出现 semantic diff**：保存小 evidence + 必要 diff 摘要；不要改 main 代码掩盖；在报告标注失败并停在该窗口，交 QA/研发定位。
- **磁盘不足**：按 §3.7 先清 target/大导出/旧隔离工作树（用户确认后）；不要在 93% 已用盘上继续跑大窗口。
- **并行会话干扰**：若检测到 182 有 perf3/GMGN/cargo/backtest 进程，立即等待/让路，不 kill 他人进程、不发写 DB 操作。

---

## 5. 已知边界（诚实缺口；写报告时必须保留）

1. **exact=0 未达成**：生产运行未注入 IdKind/idScript/Clock，随机 UUID 与墙钟字段（`tokenRows.id/created_at/updated_at`、`snapshots.id/created_at`、`signals.id`、`trades.id/signal_id/metadata.signalId/executed_at`、`calculatedAt/stopped_at`、`observation` 计时）必然不同；本工具分开报告 exact 与 diagnostic，**diagnostic 不得冒充 exact**。
2. **性能未收口**：perf2 后 Rust release 相对 JS 同窗约 **3.1× 回放**（205.2s vs 66.4s）/ **~1.27× warm 装载**（68.9s vs 54.4s）；frozen 装载 14s 但回放同速。perf round 3 在并行会话在途（`feat/m2-perf-round3` 分支本地无新提交；182 `/home/ubuntu/richer-js-r3` 有正在跑的 R3 构建/实验），**本 runbook/工具不依赖 perf3**，也不要将其未验证产物混入对拍基线。
3. **TPA active 未覆盖**：当前注册表无 `tpaCheck=active` 类型，运行日志「跳过 TPA 门预载与钱包索引」；TPA 真实路径不在本对拍范围。
4. **每 pointType / sellPointType / 门臂完整 ReplayEngine tick→snapshot 矩阵**、**真实 M1-T4+M3+M5 端到端** 仍未做（见 `m2-coverage-report.json` remainingFullGateGaps；该报告 count=172 vs parent index 187 stale）。
5. **历史窗口版本漂移**：w1/w2/w3/现行五窗模板由历史代码/包版本产出；本对拍只要求同提交两侧 JS↔Rust 一致，不把旧基线数字当对照；旧缓存 sidecar 需 warm 重新验证。
6. **金狗 case 通道**：`clone-experiment.cjs` 不支持切换 caseCollectionId；需先建 case 模板行；且集合成员已扩容（`afd3c34f` DB 353 vs 历史 68；`a8414632` 145），报告需注明成员数来源与拓扑（case_ticks 副本）。
7. **`m2-coverage-report.json` 未同步**；既有残余 CLI/compare/F8/specSha 项不在本任务内。
8. **Gate 2 / M2-T9 full gate 仍未完成**；本 runbook 只准备多窗口对拍这一缺口，最终 Gate 2 需用户审批。

---

## 6. 后续 Gate 2 多窗验收清单（待 perf3 收口/用户排期后执行）

- [ ] 目标提交已在 182 隔离工作树 checkout + 版本闸门（PT/FP/SPT/包版本 + HEAD ancestor + tracked clean + Rust constants 对齐）
- [ ] 启动前 DB 无 running/initializing backtest；逐窗串行
- [ ] `w1`、`w2`、`w3`、`latest-w0..w4` 各新建 JS + Rust warm/frozen 行（留行不删）
- [ ] `golden-dog-68` / `golden-dog-big` case 模板 + JS/Rust 行（按裁定范围）
- [ ] 每窗：`summarize` verdict=`PASS_DIAG_EQUAL`；diag diff=0；exact 全 volatile 且归因完整；完整性 0/0/0；terminal completed；里程碑 diffs=0；版本横幅含期望 PT/FP/SPT 与包版本
- [ ] 小 evidence JSON 与报告提交到 `docs/rust-migration/gates/`；报告明示 `gate2Complete=false` 及残余缺口（TPA active、真实 e2e、exact=0、性能、per-type 矩阵）
- [ ] 清理完成：进程退出、target/大 JSON 删除、.env 副本与 node_modules 链接删除、主树未改动、实验行保留、DB running=0

---

## 7. 已执行记录（2026-12-25，部分执行；**gate2Complete=false**）

> 报告全文：`docs/rust-migration/gates/m2-multiwindow-parity-run-report.md`；合并 evidence：`docs/rust-migration/gates/m2-multiwindow-parity-run-evidence.json`（各窗原始 evidence：`m2-multiwindow-parity-<target>-evidence.json`）。
> 目标提交 `419b12722e9afe25bd0ff8c510b65771e02a18ca`（含 perf3）；182 隔离工作树 `richer-js-m2mw-419b1272`（测后删除）；run-tag `20261225T0515Z`；基底 `ba669d12`（`479f3109` v185）；版本闸门实测 `PT333 / FP183 / SPT8`（Rust 常量对齐；横幅 `CF1 AF3 BPF3`）。

- 已执行 3 个窗口（每窗 JS + Rust warm + Rust frozen，共 9 个新实验行，全部 completed 且**保留不删**；`--check-db` 无 errors、每次启动前人工断言 DB running backtest=0；summarizer 带 `--require-pass`，三窗 rc=0）：

| target | 实验 id（js / rustWarm / rustFrozen） | 行匹配 | diag diff | exact（volatile/semantic） | 完整性 | 里程碑 | verdict |
|---|---|---|---|---|---|---|---|
| `smoke-30m-a` | `bda3eb72…` / `9df3dbad…` / `ead20666…` | 1 sig / 0 trades / 50 snap / 133 tokRows | 0 | 506（506/0，complete） | 0/0/0 | 0/0 | PASS_DIAG_EQUAL |
| `w1` | `d7fa2b3f…` / `dfcdc7e6…` / `57184c3f…` | 695 sig / 120 trades / 5014 snap / 11421 tokRows / 58 perToken | 0 | 45472（45472/0，complete） | 0/0/0 | 40/0 | PASS_DIAG_EQUAL |
| `w2` | `d6a8fcf1…` / `9798571d…` / `7bd96dd8…` | 1002 sig / 176 trades / 4638 snap / 13628 tokRows / 84 perToken | 0 | 51872（51872/0，complete） | 0/0/0 | 57/0 | PASS_DIAG_EQUAL |

- 完整 id 与耗时/缓存/sidecar 细节见报告与 manifest `executedRuns` / `targets[].executed`。
- 未执行（10/13）：`w3`、`latest-w0..latest-w4`、`golden-dog-68`、`golden-dog-big`、`smoke-30m-b`。§6 验收清单**未整体勾选**，不构成 M2-T9 / Gate 2 完成。
- 已知观测告警归因：三窗 summarizer `versions.match=false` 为 JS 日志描述性文本含 `AF1/FP30/SPT2` 字样导致的提取误报（实际横幅两侧一致）；`ignoredHits` 比 exact diff 少 2 系 `$.observation` 对象级 ignore 计一次所致。
- 清理：回测进程全部退出、DB running backtest=[]、隔离 worktree/target/大导出/`.env` 副本已删、182 主树 HEAD 仍 `3edb9f6e3`、实验行保留。
