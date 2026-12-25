# M2 182 真实窗口 B1 复核 + 回放性能剖析与优化报告

- 日期：2026-12-25（UTC）
- 作者：rm-integration-dev / rm-qa agent
- 目标提交：`4bf7023ec32d1579f5dc93d465a260fc88f4987a`（`origin/main` 合并 `89500e38e` 的报告分支；包含 `01679c505` / `2991958b6` 的 `trendFactors` 模板修复）
- 182 主树：`/home/ubuntu/richer-js`（HEAD `3edb9f6e`，未改动；仅 `git fetch origin main` 更新远端引用）
- 182 隔离工作树：`/home/ubuntu/richer-js-m2parity-rerun`（detached `4bf7023ec`；已跟踪文件初始干净；`node_modules` 符号链接主树、`config/.env` 只读副本 0600、`data/tick-cache/backtest/win-20261223t000000000z_20261224t044000000z/` 43 MB 复制自上一轮隔离工作树）
- Rust 构建目录：`CARGO_TARGET_DIR=/home/ubuntu/richer-js-m2parity-target-rerun`；`cargo build --release --offline -p richer-cli --bin richer-cli` 1m46s（registry 已有锁定包，本轮**未**再 `cargo fetch`），二进制 18.1 MB
- 报告分支（本地，不 push）：`feat/m2-182-rerun-b1-closed`，本地工作树 `/private/tmp/rm-m2-182-rerun`

## 1. 结论摘要

1. **B1 已关闭**：在 `4bf7023ec` 上以同一窗口/同一配置/同一 frozen 缓存重跑 Rust release 生产回测，JS 基线（`23460660`）vs 新 Rust frozen（`57e1b9d1`）：
   - **exact（无任何 ignore）`equal=false, diffCount=53,235`**，逐条归因后**全部**为随机 UUID / 墙钟时间字段（与上一轮 volatile 部分 53,235 逐项同数）；上一轮 1,488 条 `cheatFamousDominance` / `cheatFamousDominancePct` 差异**全部消失**。
   - **诊断模式（`--ignore-volatile` + 额外仅忽略 `snapshots[*].created_at`、`tokenRows[*].id/created_at/updated_at`）：`equal=true, diffCount=0`**（`ignoredHits=53233`）。
   - 行匹配全 `matched`（signals 832 / trades 108 / snapshots 3364 / tokenRows 15079 / tokenStatuses 15079 / perToken 52 / experimentsWrites 1）；`tradeSignalRef checked=216, diffs=0`；stats 9 键与 metrics 除 `calculatedAt`/观测字段外逐位相等；完整性三条 `[ERROR]=0 / 落库失败=0 / 因子门异常=0`；终态 `completed`。
2. **Warm 复核**：新 warm 实验（`45a54c75`，原始 main 二进制，正常缓存探测/拉取）见 §5（结果：completed；装载 239.8s / 回放 1,167.3s；JS vs warm **exact 53,235（全 volatile）/ 诊断 0**；warm vs frozen **诊断 0**（exact 53,235 全 volatile）；完整性三条 0/0/0；stats/metrics 逐位相等。）。
3. **性能**：上一轮 17× 慢的根因已定位到**逐买触发热路径**：
   - `BacktestRuntime::signal_gate_excluded_ids` 在每次 buy fire（本窗 229,267 次 debounce fire）**无条件**调用 `all_strategies_jsval()`，把全部 51 条策略 `to_fixture_json()` → `JsVal` 完整转换一遍（每 fire）；小窗实测占回放 **35%**（9.35s/26.5s），并在 `do_evaluate_buy_path` 内再次调用（重复计费）。
   - 每次 buy fire 重新构造 108 键 `FactorKeySet`（`HashSet<JsValue>` + `HashSet<Box<str>>`，每 fire ~216 次分配；小窗 1.12s）。
   - 两处低风险语义保持优化（仅 `rust/crates/richer-backtest/src/backtest_runtime.rs`）已实现并验证：**真实窗口 full frozen 回放 1,146.5s → 276.9s（4.14× 加速）**，且优化二进制与 JS 基线 **exact 53,235 / 诊断 0**。
   - 优化后仍剩 3 大成本：`WriteBuffer` flush 112.6s（串行 HTTP 批写，JS 并发 32.2s）、`eval_buy_path` 56.8s（12,816 次，含 2,303 次 BuyEval 命中后的 full factor map rebuild/门层）、`FA::process_tick` 27.0s；warm 装载 208s 仍因 chunk 查询串行（JS `_mapPool` 并发 5）。详见 §6。
4. **尚未达到 M2 完整 Gate**：仅复核单代表窗口；w1~w4/金狗集合窗口、TPA active、IdKind/Clock 注入（exact=0）、Rust 全面性能收口（相对 JS 仍 ~4.2× 回放 / ~3.8× warm 装载）仍为遗留缺口。

## 2. 环境与版本闸门

- 182：Ubuntu，4 vCPU / 15 GB RAM；磁盘 15 GB 可用（完成后清理见 §9）。
- Node `v24.12.0`；Rust `rustc 1.100.1` / `cargo 1.100.1`。
- 版本闸门（隔离工作树内打印并断言）：
  - `git merge-base --is-ancestor 01679c505 HEAD` / `2991958b6` 均通过；`HEAD=4bf7023ec`（= 开工时 `origin/main`），已跟踪树干净。
  - JS 注册表：`POINT_TYPE_VERSION=PT333`、`FACTOR_PREBUY_VERSION=FP183`、`SELL_POINT_TYPE_VERSION=SPT8`。
  - 策略包（DB）：`trading-standard-v1` v185，id `479f3109-41ac-4424-bb2b-5309c47ee88a`（与上一轮相同）。
  - 两侧启动横幅一致：`买11/40 腿（包 22 买腿，专属腿停用 P22/P23/P32/P21/P28/P35/P36/P37/P38/P39/P41）| modules=pointType:PT333 cheatCheck:CF1 factorCheck:FP183 actFrontGate:AF3 buyPointCheck:BPF3 | 卖出点位类型 SPT8（注册表缺省）`；激活点位类型 11 个（cloned from base 继承）。
  - 上一轮目标 `b0da6d05` → 本目标 `4bf7023ec` 之间：`src/`、`config/`、`rust/crates/richer-fa`、`rust/crates/richer-strategy` **零改动**；Rust 侧对回测语义相关的改动仅为 `richer-engine/src/abstract/lifecycle.rs` 的 `TEMPLATE_FACTOR_KEYS` 增两键（B1 修复）与 `backtest_runtime.rs` `force_sell` metadata `trendFactors` 嵌套修复（+6/-4 行）。因此 JS 基线实验 `23460660`（上一轮 `b0da6d05` 产物）仍为有效对照。
- DB 空闲检查：启动每个回测前 `experiments` 中 `trading_mode=backtest ∧ status∈{running,initializing}` 均为 0 条；未触碰主树 live 进程 `a000d92c`（PID 1465911）。

## 3. 窗口、配置与实验行（全部保留，不删除）

- 窗口：`2026-12-23T00:00:00Z ~ 2026-12-24T04:40:00Z`（28.67h，`platform=both`，`backtest.signalGateReal=true`，`initialBalance=100`）；17298 票 / 330590 tick / 131882 块 / 50 graduation。
- 配置一致性：从上一轮 `e4b81b8c`（或基底 `ba669d12`）克隆，剔除 `name/description/strategyResolved` 后与基底 `ba669d12`/上一轮 `23460660`/`a714ff92` **逐键相等**（脚本断言 `sameCfg=true`；`config.backtest` 一致）。克隆只建行不启动。
- 本轮新建实验行：

| 用途 | 实验 id | 名称 | 终态 |
|---|---|---|---|
| B1 复核 frozen（未改 main，release） | `57e1b9d1-5f56-4640-8b97-3661eb320159` | `m2parity-rust-b1closed-frozen-20261225T015120Z` | completed |
| B1 复核 warm（未改 main，release，正常缓存） | `45a54c75-3498-4e42-85ca-ccd4341f173d` | `m2parity-rust-b1closed-warm-20261225T015120Z` | completed |
| 优化版 full frozen（prof+opt 临时构建） | `ce55df11-40ac-45a6-b60d-11c02953fb3c` | `m2parity-opt-full-frozen-20261225` | completed |
| 优化版干净补丁 30m 复核（去插桩后重编译） | `e33754d5-8013-4d07-8445-43b1008a7eb8` | `m2parity-cleanopt-w1240-20261225` | completed |
| 30m 子窗 JS 对照（12:40~13:10） | `3a151ab6-5a63-4902-a8df-fe97ff93df8f` | `m2parity-js-w1240-20261225` | completed |
| 30m 子窗 Rust 基线（临时插桩构建） | `de6dabbb-8688-4929-b678-34e62a38b233` | `m2parity-prof-w1240-20261225` | completed |
| 30m 子窗 Rust 优化版（临时插桩构建） | `4b130a0b-b614-4295-a495-aeb8041a6a40` | `m2parity-opt-w1240-20261225` | completed |
| 30m 子窗 JS 对照（00:00~00:30，留档未用） | `8b1d19ee-f832-4532-8986-b45b1d5587e6` | `m2parity-js-w30m-20261225` | completed |
| 30m 子窗 Rust 留档未运行（00:00~00:30） | `8896476d-c578-4a71-87ef-c60b2dac78b0` | `m2parity-prof-w30m-20261225T015802Z` | stopped（零数据） |

- JS 基线：`23460660-e661-40e8-ba1a-1bf57357c3de`（`m2parity-js-20261225T0049Z`，completed；本轮只读导出，无改写）：832 signals / 108 trades / 3364 snapshots / 15079 tokenRows；metrics `signalCount=692, trades=108, debounceFired=229267, preFilterSkipped=23581, faPruned=16185`，stats `52 票 | 胜率 63.5% | 净额 +2.5705 BNB | 收益率 +24.72%`。
- 30m 子窗（12:40~13:10，JS 挑选的信号最密 30 分钟）：8581 tick / 582 票 / 70 signals / 2 trades / 60 snapshots / 449 tokenRows——用于成本分解与优化前后对拍。

## 4. 复跑结果（B1 关闭）：未改 main，frozen

### 4.1 运行（`TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1 richer-cli backtest -e 57e1b9d1 --force`）

- 时间线：首行 `01:51:30.475Z` → `回放数据就绪` `01:51:48.454Z` → `开始回放` `01:51:50.932Z`（**装载 20.46s**）→ `回放完成，耗时 1146497ms` `02:10:57.429Z` → `实验终态: completed` → `收益统计已写入` `02:10:57.852Z`；总 1167.4s。
- 回放结果行：`初始 100 → 最终 102.4537 BNB | 收益 2.4537 (+2.45%) | 信号 692/108 | 交易 108（成功 108 失败 0）| debounceFired=229267 | preFilterSkipped=23581 | faPruned=16185 | 事件循环让出=75859次(最长占用50374ms)`（与上一轮 frozen `1149387ms` 同量级；除观测字段外逐项与 JS 相同）。
- 装载锚：`token 元数据 frozen 快照命中 17298 票（token-meta-c1f5a33e911626e1.json，零 DB 查询；savedAt=01:03:48.262Z）`；`flap: frozen → 342124 行 / maxId=17241771（含 delta 150 行）`；`fourmeme: frozen → 19980 行 / maxId=17240461（含 delta 3 行）`；`graduation 50 个（frozen 快照）`；`回放数据就绪: 330590 笔 tick / 17298 代币`；`亚秒块时钟: 330590 tick / 131882 块 / 回钳 0`。
- 完整性三条：`[ERROR]=0`、`落库失败=0`、`因子门异常=0`；终态 `completed`；DB 行数 832 / 108 / 3364 / 15079；stats 9 键与 JS 除 `calculatedAt` 外逐位相等。

### 4.2 对拍（`export-backtest-parity.cjs` → `compare.cjs --module backtest`）

**exact（无 ignore）**：`equal=false, diffCount=53235`；行匹配与引用对账：

| section | js | rust | matched | missing | extra |
|---|---|---|---|---|---|
| signals | 832 | 832 | 832 | 0 | 0 |
| trades | 108 | 108 | 108 | 0 | 0 |
| snapshots | 3364 | 3364 | 3364 | 0 | 0 |
| tokenRows | 15079 | 15079 | 15079 | 0 | 0 |
| tokenStatuses | 15079 | 15079 | 15079 | 0 | 0 |
| perToken | 52 | 52 | 52 | 0 | 0 |
| experimentsWrites | 1 | 1 | 1 | 0 | 0 |

`tradeSignalRef: checked=216, diffs=0`。全部 53,235 条差异分类（`--max-diffs 60000` 全量）：

| 类别 | 条数 |
|---|---|
| `$.tokenRows[*].id` / `.created_at` / `.updated_at` | 15079×3 = 45237 |
| `$.snapshots[*].id` / `.created_at` | 3364×2 = 6728 |
| `$.signals[*].id` | 832 |
| `$.trades[*].id` / `.signal_id` / `.metadata.signalId` / `.executed_at` | 108×4 = 432 |
| `$.experimentStats.calculatedAt` | 1 |
| `$.experimentsWrites[*].stats.calculatedAt` / `.stopped_at` | 2 |
| `$.observation.durationMs` / `.replayYields` / `.maxYieldMs` | 3 |

**B1 的 4 条 `cheatFamousDominance*` 路径（692×2 + 52×2 = 1488 条）已完全消失**；53,235 与上一轮 volatile 部分逐项同数。

**诊断**（`--ignore-volatile --ignore '$.snapshots[*].created_at' --ignore '$.tokenRows[*].id' --ignore '$.tokenRows[*].created_at' --ignore '$.tokenRows[*].updated_at'`）：
`equal=true, diffCount=0, shown=0, ignoredHits=53233, tradeSignalRef checked=216 diffs=0`。即除未注入时钟/UUID 的 volatile 字段外，整份输出（832 信号全部 metadata 五段+factors+trendFactors、108 成交、3364 快照、15079 tokenRows、52 perToken、stats、metrics）逐键一致。

- 回放里程碑（每 5000 tick 信号/交易数，61 点）：JS vs 新 frozen `common=61, diffs=0`（见证据 JSON）。

## 5. Warm 复核（未改 main，正常缓存）

- 实验：`45a54c75-3498-4e42-85ca-ccd4341f173d`（`m2parity-rust-b1closed-warm-20261225T015120Z`，原始 main release 二进制，正常缓存模式 `TZ=UTC richer-cli backtest -e 45a54c75 --force`）。
- 时间线：首行 `03:03:16.491Z` → `回放数据就绪` `03:07:13.808Z` → `开始回放` `03:07:16.313Z`（**装载 239.8s**，上一轮 208.7s；DB 网络波动）→ `回放完成，耗时 1167307ms`（1,167.3s）`03:26:43.620Z` → `completed` → `收益统计已写入` `03:26:44.061Z`；总 1407.6s。
- 装载锚：`flap ticks 装载锚定 headId=17274003（(17241771, 17274003]）`；`flap: stale → cacheMax=17241771 → probeObserved=17270521 | 旧行 342124 + 增量 436 = 342560 行 / maxId=17274003（delta 侧车 586 行）`；`fourmeme: stale → 旧行 19980 + 增量 38 = 20018 行 / maxId=17271285（delta 侧车 41 行）`；`graduation 50 个`；`回放数据就绪: 330590 笔 tick / 17298 代币`（增量行 `block_time` 为 2026-12-25，窗口过滤后仍与 frozen 同为 330590 tick / 131882 块）。这同时验证了 `存全量、运行期过滤` 与 warm/frozen 一致。
- 回放结果行：`初始 100 → 最终 102.4537 BNB | 收益 2.4537 (+2.45%) | 信号 692/108 | 交易 108（成功 108 失败 0）| debounceFired=229267 | preFilterSkipped=23581 | faPruned=16185 | 事件循环让出=76172次(最长占用54010ms)`；完整性三条 0/0/0；DB 行数 832/108/3364/15079；stats 9 键与 metrics 与 JS 逐位相同（`calculatedAt` 除外）。
- 对拍：
  - **JS 基线 vs 新 warm**：exact `equal=false, diffCount=53235`（分类与 JS-vs-frozen 逐项相同：全部 volatile，无 B1）；**诊断 `equal=true, diffCount=0, ignoredHits=53233`**；行全 matched，`tradeSignalRef 216/0`；里程碑 `common=61, diffs=0`。
  - **新 frozen vs 新 warm**：exact `diffCount=53235`（全部 volatile：tokenRows id/created_at/updated_at 15079×3、snapshots id/created_at 3364×2、signals.id 832、trades id/signal_id/metadata.signalId/executed_at 108×4、calculatedAt/stopped_at、observation 3）；**诊断 `equal=true, diffCount=0, ignoredHits=53233`**；`tradeSignalRef 216/0`；里程碑 `common=61, diffs=0`。
  - 结论：warm 与 frozen 语义逐键一致；B1 修复在 warm 路径同样关闭。warm 回放 1,167.3s 与 frozen 1,146.5s 同量级（+1.8%，纯回放计算为主，非装载）。

## 6. 性能剖析与优化

### 6.1 基线实测（真实窗口，330590 tick）

| 运行 | 二进制 | 装载 | 回放 | 相对 JS 回放 | 说明 |
|---|---|---|---|---|---|
| JS 基线 `23460660`（上一轮） | Node | 54.4s | **66.4s** | 1× | 其中 WriteBuffer flush 合计 32.2s（62 次，并发 HTTP） |
| Rust 上一轮 warm `a714ff92` | 未改 `b0da6d05` release | 208.7s | 1132.9s | 17.1× | flush 合计 115.0s |
| Rust 上一轮 frozen `e4b81b8c` | 未改 `b0da6d05` release | 22.0s | 1149.4s | 17.3× | 零 DB 装载查询 |
| **Rust 本轮 frozen `57e1b9d1`** | 未改 `4bf7023ec` release | 20.5s | **1146.5s** | 17.3× | flush 合计 108.8s；复现上一轮 |
| **Rust 优化版 full frozen `ce55df11`** | 临时 prof+opt release | 12.7s* | **276.9s** | **4.17×** | **4.14× 加速**；flush 合计 112.4s；R2PROF 含少量计时开销 |

\* 优化版装载 02:57:38.844→02:57:51.541（12.7s；文件页缓存温热；上一轮 frozen 20–22s）。优化版回放 276,940ms 含 R2PROF 临时计时（~0.1% 级）；相对未改 main 的 1,146,497ms 提速 **4.14×**。与 JS 的差距从 17.3× 收敛到 4.17×。

### 6.2 成本分解（30m 子窗 8581 tick；`R2_PROFILE=1` 临时插桩，未提交）

小窗基线（`de6dabbb`，26,499ms；其中 periodic flush 6,205ms）：

| 项 | 基线 ms | 优化后 ms（`4b130a0b`，11,273ms） |
|---|---|---|
| 买 debounce fire 分发（`dispatch_buy_fires`，4141 次） | **15,537** | **1,663** |
| — `signal_gate_excluded_ids` | **9,351**（4,141 次，2.26ms/次） | 6 |
| — `evaluate_buy_path`（823 次） | 3,976（其中 `excl_ids` 再 ~1.86s） | 1,139（其中 excl 2ms；adapter+pools 18ms；strategy.evaluate 6ms） |
| — `FactorKeySet::from_strings(cheap)`（4141 次） | 1,115 | 0 |
| — cheap 子集构建 / trigger 子集构建 / may_trigger / adapter | 408 / 389 / 71 / 22 | 173 / 177 / 35 / 14 |
| 进度+periodic flush（slot 11） | 6,205 | 5,646 |
| `FA::process_tick`（8581 tick，slot 5） | 1,176 | 915 |
| held 路径（58 held tick，slot 7） | 438 | 311 |
| 其他（查找/快照/注册/未持仓 touch/毕业等） | ~1,800 | ~1,500 |
| 回放合计（日志 `回放完成`） | 26,499 | 11,273 |

（小窗 flush 占比高：JS 同窗 2 次 flush 1.67s，Rust 优化版 2 次 flush 8.06s；其中 final flush 在回放日志耗时外。）

优化后真实窗口 full（`ce55df11`，回放 276,940ms，R2PROF 分段）：

```
0 loop+yield+stall=2.8s 1 debounce_adv+dispatch=83.4s 2 snap+prune=4.5s 3 reg=4.3s
4 scans=0.37s 5 fa.process_tick=27.0s 6 lookup+build/skip=12.5s 7 held=23.3s
8 unheld=5.5s 9 stoploss_scan=0.02s 10 grad=0.11s 11 progress+flush=112.6s 12 gap=0.25s
dispatch_buy: 229,267 calls / 79.4s  |  dispatch_sell: 27 calls / 0.25s
rt: cheapbuild=8.6s(229,267) adapter=1.15s(229,267) excl_ids=0.23s(229,267)
    keyset=0.012s(229,267) may_trigger=1.94s(229,267) triggerbuild=3.27s(12,816)
    eval_buy_path=56.76s(12,816) do_eval_excl=0.018s do_eval_adapter+pools=0.514s
    do_eval_strategy_eval=0.094s | BuyEval 命中 2,303 次
```

### 6.3 已实现优化（语义保持，仅 `rust/crates/richer-backtest/src/backtest_runtime.rs`）

1. **`BacktestRuntime::signal_gate_excluded_ids` 直读策略对象（P0）**
   - 原实现：每次调用先 `all_strategies_jsval()` → 对 51 条策略逐条 `Strategy::to_fixture_json()`（递归 AST→serde_json）再 `JsVal::from_json_value()`，之后才检查 `trigger_counts.get(token)`；本窗每次 buy fire 调用 1 次（cheap 预筛），加上 `do_evaluate_buy_path` 内再 1 次（12,816 次）。JS 原实现（`AbstractTradingEngine._signalGateExcludedIds`）是**先查 `counts` 再遍历原生 strategy 对象**。
   - 优化：先 `let counts = self.trigger_counts.get(token_address)?;`（无计数直接返回 None）；遍历 `self.init.strategy_engine.strategies()`，只读 `s.signal_gate`（归一化 `SignalGate { max_triggers, trigger_cooldown_sec }`）与 `s.id`；与旧逻辑语义逐项一致（非字符串 id 跳过、`count >= maxTriggers`、`cdSec` 有限且 >0 时检查 `now - last < cdSec*1000`、顺序保持不变）；`all_strategies_jsval` 保留并标注 `#[allow(dead_code)]`。
2. **预热 `cheap_key_set`（P0）**
   - `RuntimeInit` 新增 `cheap_key_set: Option<FactorKeySet>`，`from_backtest` 用 `bundle.trigger_cheap_keys` 一次性构造；`run_buy_evaluation` 直接借用（缺失时才回落旧构造）。消除每 fire 108 键双 HashSet 重建（~216 次分配/fire）。

优化后证据：

- 30m 子窗（8581 tick / 70 信号 / 2 成交）：优化版 vs JS 诊断 `equal=true diffCount=0`；优化版 vs 基线插桩版诊断 `equal=true diffCount=0`；tradeSignalRef 4/0；完整性三条均 0。
- 真实窗口 full（`ce55df11` vs JS `23460660`）：exact `53235`（同一 volatile 集合）、**诊断 `equal=true diffCount=0`**、`tradeSignalRef 216/0`、行全 matched、stats/metrics 逐位相同、完整性三条 0；回放里程碑 JS vs optfull `common=61, diffs=0`、frozen vs optfull `common=61, diffs=0`。
- 干净补丁复核：在 182 撤销全部临时插桩后仅应用本优化补丁重新 release 构建（32.7s，0 warning），新实验 `e33754d5-8013-4d07-8445-43b1008a7eb8`（同 30m 子窗、frozen）回放 13,488ms（=基线插桩 26,499ms / 优化插桩 11,273ms，差异主要来自 flush 网络波动）；对 JS 小窗与基线小窗诊断均 `equal=true diffCount=0`；完整性三条 0。相关 Rust 测试：`m2_t5_buy_path` 14 passed、`m2_t5_t7_row_fixtures` 3 passed、`m2_t9_fixtures` 16 passed（均 0 failed）。
- 未改动 `Cargo.toml`/`Cargo.lock`；未改任何策略/因子/门层阈值或旁路逻辑；临时 prof 插桩（`R2_PROFILE` 环境变量开关 + 计时静态量）**不进入**本报告分支提交。

### 6.4 剩余热点与优化清单（按预计收益/风险排序）

| 优先级 | 热点（优化后 full 实测） | 位置 | 建议 | 预计收益 | 风险 / parity |
|---|---|---|---|---|---|
| P1 | **WriteBuffer flush 112.6s（占回放 40.7%）**；JS 同窗 flush 32.2s（并发 Promise.all）；Rust `do_flush` 串行：Phase2 按 `tables`/批次 round-robin 顺序逐请求，Phase1/3/4 串行 | `rust/crates/richer-backtest/src/write_buffer.rs::do_flush/insert_batch/batch_signal_updates/batch_token_status_updates`；`prod.rs` 传输 | 同一轮内把 tables/batches 并发（受限并发 2–4），或把周期 flush 移到后台线程（JS 语义 await 链；需保持 flush 间顺序）；保留输入序合并结果 | 保守 50–70s（回放再降 ~20–25%） | 中：M2 fixtures 断言 round-robin 调用序（需 fixture mock 层保持确定性或同步更新）；DB 写入无跨表 FK 依赖（除 signals→trades 已分 phase） |
| P1 | **`eval_buy_path` 56.8s / 12,816 次**（每次 4.4ms；子计时仅 ~0.6s）：`do_evaluate_buy_path` 在 strategy 命中（2303 次 BuyEval）后 step 4 `triggerOnly` 全量 rebuild 490 键 FactorMap、统一门层/pointType/快照/trendFactors JsVal 转换 | `backtest_runtime.rs::do_evaluate_buy_path`；`richer-fa` 全量 build | 先细分计时 step 4–16；对全量 rebuild 只在真正要落信号/门层帧构建（仍与 JS 同帧），优化 full factor map 序列化/JsVal 转换；避免为被 T110/前提让位早退的帧构建 | 估计 20–40s | 中：门层输入/metadata 必须逐键一致（用现有 row fixtures + 30m/full 对拍锁定） |
| P2 | **`FA::process_tick` 27.0s（330590 tick → 82µs/tick）**；状态内 `_recent_ticks`/`_activity_events` 以 `serde_json::Value::Object` 每 tick 分配 | `richer-fa/src/process_tick.rs` step 36、`wallet.rs`、`activity.rs`（`write_activity_wallet_segment`/`parse_activity_events`） | 把热环事件改结构化 struct（保留 JSON 投影仅边界处）；避免每 tick 构造/扫描 serde Map | 10–15s | 中高：FA 因子表/快照 parity 敏感，需全量 T4 fixtures + 窗口对拍 |
| P2 | **held 路径 23.3s / 9,794 held tick（2.4ms/tick）**：`hard_exit_hit` 对 5 个非止损 kind 每 tick 调用 `factor_map_to_jsval(factors)`（全表） | `backtest_runtime.rs::hard_exit_hit` 及自 `richia-engine/abstract/lifecycle.rs` 的 JsVal 适配 | 每个 held tick 只构建一次 `JsVal`/`FactorResults` 复用；或先按配置/状态短路不适用的 hard exit | 10–15s | 中：须保证 hard exit 判定与当前逐位一致 |
| P2 | **`lookup+build/skip` 12.5s（330k tick × 38µs）**：主循环每 tick `get_pool_token(...).cloned()` 克隆整个 `PoolToken`（含 raw_api_data/策略执行等） | `replay.rs::run_inner` step ⑨；`ReplayState::get_pool_token` | 非 held/未成交分支只借用判 status，必要时克隆轻量字段；held 分支保留 clone | ~8–10s | 低（借用重构）/ 中（保持状态语义） |
| P2 | **Warm 装载 208s vs JS 54s**：`probe_max_id`/`fetch_rows_with_head`/`load_graduation_events` 尽管注释为 `_mapPool(...,5)`，实际循环内同步逐个请求（`map_pool` 同步实现） | `richer-backtest/src/tick_source.rs`、`data_sources.rs::load_graduation_events`、`prod.rs` Postgrest 客户端 | 用 `std::thread::scope` 真并发 chunk（并发 5；保持按输入序合并、错误短路语义）；确认 `TickQueryClient/GraduationSource` 可 `Send+Sync`（PostgrestStore cheap-clone） | warm 装载 ~208s→~55–70s（3×） | 中：需保持结果合并顺序与错误短路（fixtures 已锁序）；frozen 路径不受影响 |
| P3 | 编译配置：`rust/Cargo.toml` 无 `[profile.release]`（默认 opt3 / codegen-units=16 / 无 LTO） | `rust/Cargo.toml` | 实测 thin LTO / codegen-units=1（构建时间↑）收益；不涉语义 | 5–15% | 低（仅性能；需基准与二进制体积权衡） |
| P3 | `adapter_for_frame` 每 fire 克隆 108 个 key String（full 1.15s）+ `eval_buy_path` 2,303 次 `to_fixture_json` | `richer-engine/factor_adapter.rs`、`backtest_runtime.rs` | 键字符串驻留/借用视图；仅命中帧构建 cards | 1–3s | 中（`FactorObject` 查找结构改动面广） |

### 6.5 相对 JS 仍慢的归因

优化后 276.9s 中：flush 112.6s（40.7%，JS 32.2s，差 ~80s）+ 剩余计算 164.3s（JS 计算约 34s，差 ~130s，主要在 `eval_buy_path` 56.8s、`process_tick` 27s、held 23.3s、lookup 12.5s、cheap/trigger build 12s、门层）。因此把 flush 并发化 + `eval_buy_path` 细分后预计可到 ~1.5–2× JS。Warm 装载为独立串行化问题（frozen 装载 12–20s 已可接受）。

## 7. 发现与遗留

- **已关闭**：上一轮 B1（`trendFactors` 缺 `cheatFamousDominance/Pct` 两键，1488 条）→ 本轮 diag 0、exact 仅 volatile。
- **新发现并已实现**：N1（Rust 回放 17× 慢）主因 = 逐 fire `signal_gate_excluded_ids` 全策略 JsVal 转换 + 逐 fire `FactorKeySet` 重建；优化后 4.14× 加速、parity 保持。
- **遗留（不阻塞语义）**：
  1. 性能：flush 并发/后台化、`eval_buy_path` 细分与门层/全量因子构建、FA process_tick、warm 装载并行、LTO 尚未落；当前相对 JS 仍 4.2× 回放 / ~3.8× 装载。
  2. exact=0 仍受生产时钟/UUID 未注入限制（53,235 volatile）；IdKind/Clock/idScript 录制仍缺。
  3. 仅复核单代表窗口（2026-12-23~24）；w1~w4 五窗/金狗集合、每 pointType/arm 完整矩阵、TPA active（本窗日志无 `tpaCheck=active` 类型，未覆盖）、M1-T4+M3+M5 端到端未在本轮范围。
  4. 优化版与 warm 复核均基于同一窗口缓存；warm/frozen 侧车一致性见 §5。
- 未跑 live/真实发单；未启动 web server；未改 182 主树；未删除任何实验行。

## 8. 复现步骤与清理

### 8.1 复现（182，隔离工作树）

```bash
cd /home/ubuntu/richer-js && git fetch origin main
git worktree add --detach /home/ubuntu/richer-js-m2parity-rerun 4bf7023ec32d1579f5dc93d465a260fc88f4987a
WT=/home/ubuntu/richer-js-m2parity-rerun
ln -s /home/ubuntu/richer-js/node_modules $WT/node_modules
cp /home/ubuntu/richer-js/config/.env $WT/config/.env && chmod 600 $WT/config/.env
mkdir -p $WT/data/tick-cache/backtest
cp -a /home/ubuntu/richer-js-m2parity-b0da/data/tick-cache/backtest/win-20261223t000000000z_20261224t044000000z $WT/data/tick-cache/backtest/
cd $WT && git rev-parse --short HEAD && git status --short | grep -v '^??'
# 版本闸门：PT333 / FP183 / SPT8；git merge-base --is-ancestor 01679c505 HEAD
source ~/.cargo/env
CARGO_TARGET_DIR=/home/ubuntu/richer-js-m2parity-target-rerun \
  cargo build --release --offline --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli
# 克隆（只建行；配置与基底/上一轮逐键一致）
node scripts/clone-experiment.cjs --src e4b81b8c-aab0-49eb-9e9f-ddcac101e019 --name m2parity-rust-b1closed-frozen-<ts>
node scripts/clone-experiment.cjs --src e4b81b8c-aab0-49eb-9e9f-ddcac101e019 --name m2parity-rust-b1closed-warm-<ts>
# 运行（先 frozen 后 warm；启动前 DB 无 running/initializing backtest）
env TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1 /home/ubuntu/richer-js-m2parity-target-rerun/release/richer-cli backtest -e <frozenId> --force > logs/m2parity-rerun-rust-frozen.out 2>&1
env TZ=UTC /home/ubuntu/richer-js-m2parity-target-rerun/release/richer-cli backtest -e <warmId> --force > logs/m2parity-rerun-rust-warm-run.out 2>&1
# 导出+对拍
OUT=/home/ubuntu/m2parity-out
node scripts/rust-parity/export-backtest-parity.cjs --exp 23460660-e661-40e8-ba1a-1bf57357c3de --log /home/ubuntu/richer-js-m2parity-b0da/logs/m2parity-js-run.out --out $OUT/js-warm.json
node scripts/rust-parity/export-backtest-parity.cjs --exp <frozenId> --log logs/m2parity-rerun-rust-frozen.out --out $OUT/rust-rerun-frozen.json
node scripts/rust-parity/compare.cjs --module backtest --js $OUT/js-warm.json --rust $OUT/rust-rerun-frozen.json --max-diffs 60000 --json > $OUT/cmp-rerun-exact-js-frozen.json
node scripts/rust-parity/compare.cjs --module backtest --js $OUT/js-warm.json --rust $OUT/rust-rerun-frozen.json \
  --ignore-volatile --ignore '$.snapshots[*].created_at' --ignore '$.tokenRows[*].id' --ignore '$.tokenRows[*].created_at' --ignore '$.tokenRows[*].updated_at' \
  --max-diffs 100 --json > $OUT/cmp-rerun-diag-js-frozen.json
```

### 8.2 性能剖析复现（临时插桩，**不提交**）

- 插桩方式：临时在 `replay.rs::run_inner` 各阶段（tick 克隆+让出/扫、debounce+dispatch、快照/清理、注册、扫描、`process_tick`、查池/构建、held/unheld、止损扫描、毕业、进度/flush）与 `backtest_runtime.rs::run_buy_evaluation`（cheap 构建、adapter、excl、keyset、may_trigger、trigger 构建、eval_buy_path；`do_evaluate_buy_path` excl/adapter+tokens/strategy.evaluate）加 `R2_PROFILE=1` 开关计时，累计 ns 并以 `R2PROF` 行输出；用完即回退（未入分支）。
- 30m 子窗：`clone-experiment.cjs --src ba669d12...` + `tmp-mm-set-window.cjs <id> 2026-12-23T12:40:00Z 2026-12-23T13:10:00Z`；先 JS（预热缓存/参考输出），再 Rust `BACKTEST_TICK_CACHE_FROZEN=1 R2_PROFILE=1`。优化前/后各一条独立实验行。
- 优化版 full：同窗口冻结缓存 + 新实验行 `ce55df11`，`R2_PROFILE=1 BACKTEST_TICK_CACHE_FROZEN=1`。
- 优化补丁：`rust/crates/richer-backtest/src/backtest_runtime.rs`（见本分支 commit；无其他文件改动）。

### 8.3 清理

- 进程：本轮启动的 JS/Rust 回测进程均已退出；未触碰主树 live 进程。清理后复核 DB 无 running/initializing backtest。
- 182 工作树：清理前已 `git checkout -- rust/crates/richer-backtest/src/{replay.rs,backtest_runtime.rs}` 撤销临时 profiling/opt 改动，恢复跟踪文件干净（`git status` 已跟踪脏=0，HEAD=`4bf7023ec`）；已删除 `config/.env` 副本（0600）与 `node_modules` 符号链接；保留日志 `logs/m2parity-*`（5.3MB，含 warm/frozen/opt/30m 各轮）与 `data/tick-cache/backtest/`（46MB，full 窗口 43MB + 30m 小缓存）。优化补丁只在本分支提交，不留 182 工作树。
- 182 构建：已删除 `CARGO_TARGET_DIR`（220MB；含 release/clean-opt 二进制 sha256 `5b792171…`，原 main 二进制 sha256 `3c744cf4…`）与 `/home/ubuntu/m2parity-rerun-build.log`、临时补丁副本 `/home/ubuntu/m2parity-rerun-patch_*.py`。
- 182 导出物：`/home/ubuntu/m2parity-out/` 清理后 12MB（保留 `evidence-summary-rerun.json` 36.6KB、compare 摘要、小型 30m 导出 `js-w1240.json`/`rust-w1240-*.json` 约 2.6MB/份与上一轮小摘要），删除 37MB 级 full 导出 JSON（`js-warm.json`/`rust-rerun-frozen.json`/`rust-rerun-warm.json`/`rust-optfull.json`）与 18MB 级 exact 全量明细（可重建）；`evidence-summary-rerun.json` 已复制入本分支 `docs/rust-migration/gates/m2-182-parity-rerun-b1-closed-evidence.json`。
- 实验行：全部新建行保留（不删除）：`57e1b9d1`(completed)、`45a54c75`(completed)、`ce55df11`(completed)、`3a151ab6`(completed)、`de6dabbb`(completed)、`4b130a0b`(completed)、`e33754d5`(completed)、`8b1d19ee`(completed)、`8896476d`(stopped，零数据)；本报告未删除任何历史实验行。
- 本地：`/private/tmp/rm-m2-182-rerun` 分支 `feat/m2-182-rerun-b1-closed`，未 push；未修改 182 主树；未修改 `Cargo.toml`/`Cargo.lock`；未触碰 live 实验/进程。

