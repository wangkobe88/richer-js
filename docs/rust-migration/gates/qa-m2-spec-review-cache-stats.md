# QA 预审报告：M2 配套规格（BacktestTickCache / BacktestWriteBuffer / ExperimentStatsService / 跑批器驱动协议）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；审阅时工作区 HEAD `7b344cea`（`git diff 093732b3..HEAD` 目标 JS/脚本文件 0 字节差异）
- 审阅对象：`docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md`（1413 行）
- 上游参照：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`；工作区内另有未跟踪的 `docs/rust-migration/specs/richer-backtest/backtest-engine.md`（1420 行，覆盖相同模块，见 B10）
- 方法：逐节对照 JS 源码（`BacktestTickCache.js` / `BacktestWriteBuffer.js` / `ExperimentStatsService.js` / `ExperimentHourlyStatsService.js` / `tmp-round-pnl.cjs` / `backtest-parallel-plan.cjs` / `run-backtests-parallel.cjs` / `tmp-run-backtests-serial.sh` / `tmp-check-running-backtest.cjs` + `BacktestEngine.js` 装载与收尾段 + `experiment-instance-lock.js` / `main.js` / `logger.js` / `AbstractTradingEngine.js` / `PortfolioCalculator.js`）；独立运行零 DB Node 探针、既有零 DB 单测全量重放、真实缓存样本解压与 sha 校验；另用 `serde_json 1.0.157` 实测 Rust 数字序列化与 Node `JSON.stringify` 差异。
- 纪律：只创建本报告；未修改任何 spec / JS / Rust 代码；未 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `tick-cache-writebuffer-stats.md` | **NEEDS-FIX** | 主体契约（缓存样本字节/CRC/ISIZE、meta 校验、delta/崩溃窗口/frozen、WriteBuffer 批次/合并/重试、Stats FIFO/回合归因、并行/串行跑批协议、已知陈旧项）经实测与源码核对基本准确；但存在 **11 项 blocking**：6 处与 JS 实测不符的规范事实错误、1 处缓存字节序列化口径缺口、1 处 sidecar 推导规则缺失、1 处 WriteBuffer 关闭路径行为遗漏、1 处统计严格对拍默认口径未闭合、1 处与伴随 M2 spec 的归属/切片冲突未获签。 |

> **实测要点**：`_test_backtest_tick_cache`（83）、`_test_backtest_load_fast`（42）、`_test_backtest_write_buffer_async`（50）、`_test_experiment_stats_fifo`（13）、`_test_round_pnl`（19）、`_test_token_returns_fifo`（18）、`_test_experiment_hourly_stats`（全过）、`_test_backtest_parallel_runner`（42）八份基线单测本机全绿；真实样本 `flap.jsonl.gz`/`flap.meta.json` 的 sha256、字节数、CRC32/ISIZE、首行文本与 spec §2.2.1 逐项一致；§4.1.2/§4.1.3/§4.2.4 全部数值例复测一致；§3.5 十类错误重试表逐条复测一致。问题集中在若干精确口径/字段名/选项强转/重试次数/退出码/关闭开关行为与跨 spec 归属。

---

## 0. 本次独立实测与探针记录（可复现，零 DB）

### 0.1 既有单测基线重放（2026-12-24，本机 Node v23.4.0）

| 测试 | 结果 | 与 spec §1.3 对照 |
|---|---|---|
| `node test/_test_backtest_tick_cache.cjs` | rc=0，**83 断言全过** | 一致 |
| `node test/_test_backtest_load_fast.cjs` | rc=0，**42 断言全过** | 一致 |
| `node test/_test_backtest_write_buffer_async.cjs` | rc=0，**50 通过 0 失败** | 一致 |
| `node test/_test_experiment_stats_fifo.cjs` | rc=0，**13 通过 0 失败** | 一致 |
| `node test/_test_round_pnl.cjs` | rc=0，**19 通过 0 失败** | 一致 |
| `node test/_test_token_returns_fifo.cjs` | rc=0，**18 通过 0 失败** | 一致 |
| `node test/_test_experiment_hourly_stats.cjs` | rc=0，全部通过 | 一致 |
| `node test/_test_backtest_parallel_runner.cjs` | rc=0，**42 断言全过** | 一致 |

### 0.2 真实存量缓存样本（`data/tick-cache/backtest/case-b052ea7e-7659-4600-967a-a69faa899e63/`，gitignore 本地文件）

| 探针 | 实测 | spec 对照 |
|---|---|---|
| base 文件大小 / gunzip 后大小 | `2,994,727` / `16,264,477` | §2.2.1 一致 |
| 换行数 / `split('\n')` 段数 / 末段空 | `26992` / `26993` / `true` | 一致 |
| 头 10 字节 hex | `1f8b0800000000000013` | 一致 |
| 尾 8 字节 hex | `7340f32b1d2df800`（CRC32 `2bf34073` + ISIZE `16264477` LE） | 一致 |
| gz sha256 | `c5c915e1c999a1595c84c442ba8717fe9d64f96f1236a3e6267b443d37ce1276` | 一致 |
| meta sha256 | `eb40b3f949ded9ad9a9b88344335a292a8ffe222d51d645d8540fea049b8d90a` | 一致 |
| meta 逐字 | 与 spec §2.2.1 L132 完全相同（含 `gzipBytes:2994727`、`columnsTag` 含 `quote_token`、`deltaRows:0`） | 一致 |
| 首行文本/字节（含 `\n`） | 615 字节，内容与 L134 逐字相同 | 一致 |
| id 严格递增 | `true`（26992 行） | 一致 |

### 0.3 gzip 最小样本 / sidecar hash / scope key 探针

| 探针 | 实测 | spec 对照 |
|---|---|---|
| 空 payload gzip | 20 字节，hex `1f8b080000000000001303000000000000000000` | §2.2.1 L141 一致 |
| `{"a":1}\n` gzip | 28 字节，hex `1f8b0800000000000013ab564a54b232ace5020046a3e87408000000` | L142 一致 |
| `windowScopeKey(2026-12-14T07:50Z, 2026-12-16T07:50Z)` | `win-20261214t075000000z_20261216t075000000z` | §2.1 L110 一致 |
| `buildCaseCacheScopeKey('ABCD-UUID')` | `case-abcd-uuid` | §2.1 L109 一致 |
| `platformKey`（fourmeme+flap） | `flap+fourmeme` | L114 一致 |
| token-meta 文件名（样例输入） | `token-meta-86b9d44ec6a0ec86.json` | L119 一致 |
| addrDigest | `dcc44f3ffe393d112893f9d63586827cd70d5fb4` | L120 一致 |
| graduation 文件名 | `graduation-9304c1d9b70f6114.json` | L121 一致 |
| null 窗口片段 | `...|flap+fourmeme|null|null|dcc44f...` | L122 一致 |

### 0.4 统计 / 回合归因探针（`Object.create(ExperimentStatsService.prototype)` 绕构造）

| 探针 | 实测 | spec 对照 |
|---|---|---|
| §4.1.2 六场景（basic/oversell/zero-output buy/failed filter/dust 1e-8/consecutive sells） | 输出与 L755-760 表逐字段一致（含 `returnRate:-25.05`、`-50`、`49.999999999999986`、`0`、`-50`、`175`） | 一致 |
| §4.1.3 `fromReturns` 样例 | `{totalTokens:3,profitCount:1,lossCount:1,winRate:33.33333333333333,totalReturn:6.25,bnbChange:0.25,totalSpent:4,totalReceived:4.25}` | L773 一致 |
| 空数组 `fromReturns` | 8 字段全 0 | 一致 |
| dust 分歧场景（buy 1/1 → sell `1-5e-9`/0.5） | 官方 `returnRate:-50` → pnl `-0.5`；`attributeRounds` `remainingCost=4.999999969612645e-9`、`tokenPnl=-0.49999999500000003`；差 `4.999999969612645e-9 > 1e-9` | §4.2.4 L860-863 一致 |
| `toFixed` 舍入例 | `(0.005).toFixed(2)="0.01"`、`(1.005)="1.00"`、`(2.5)="3"`、`(-2.5)="-3"`、`(-0).toFixed(4)="0.0000"`、`-0 >= 0 === true` | §4.1.4 L788 一致 |

### 0.5 WriteBuffer 选项强转与重试表探针（mock，`retryBaseMs=0`）

| 探针（构造 opts） | JS 实测 `_dbWriteMaxAttempts` / `_dbWriteRetryBaseMs` / `_signalUpdateConcurrency` |
|---|---|
| `dbWriteMaxAttempts:'3'` | **3**（spec L466 写“→ 4”，实为 3） |
| `dbWriteMaxAttempts:'2'` | **2**（该值下重试实际只调用 2 次） |
| `dbWriteMaxAttempts:true` | **1** |
| `dbWriteMaxAttempts:null` / `0` / `-1` / `1.5` / `undefined` | 4 |
| `dbWriteRetryBaseMs:'250'` | **250**；`null`→**0**；`false`→**0**；`-1`/`'abc'`/`undefined`→500 |
| `signalUpdateConcurrency:'4'` | **4**；`true`→**1**；`null`/`0`/`3.5`/`undefined`→8 |

`_dbCallWithRetry`（maxAttempts=4，base=0）十类错误逐条复测：`fetch failed`→4 次；`23505`→1；`{timeout,PGRST000}`→4；`{timeout,PGRST500}`→4；`57014`→4；`status 429`→4；`status 500`→4；`status 400`→1；`request aborted`→4；`42703`→1。与 §3.5 L563-576 表完全一致。

### 0.6 跑批 / 注册表 / 已知陈旧项探针

| 探针 | 实测 | spec 对照 |
|---|---|---|
| 注册表版本 | `PT333 / FP183 / SPT8`；`market_maker_regular_pit.active=true`；`market_maker_rhythm_pit.active=true` | §1.3/§9 一致 |
| serial 脚本闸门 L33 | 仍要求 `rhythm.active === false` → 当前必挂 | §1.3 第 1 条一致 |
| `EXPECT_FP` 缺省 | serial L14 / parallel L55 均 `FP75` | §1.3 第 2 条一致 |
| `seed-tick-cache.cjs` L42 `TICK_SELECT_COLUMNS` | **缺 `quote_token`** | §1.3 第 3 条一致 |
| `tmp-check-running-backtest.cjs` | 查询失败 `console.error` + exit 2；serial `2>/dev/null \|\| true` 吞掉 → 静默放行 | §5.3 L1128 / §5.2 差异表一致 |
| `tmp-round-pnl` signals 查询 | `select('token_address,token_symbol,action,executed,created_at,metadata')` **无 id**；`fetchAll` 翻页取 `data[last].id` → ≥1000 行首集时 `cur=undefined` 重复拉首页死循环 | §4.2.4 L868 一致 |
| `computeTaskScope` 实测 | source=`src:src-abc`；case=`case:abcd-uuid`；window=`win-...`；缺配置=`exp:id`；`buildCaseCacheScopeKey('ABCD-UUID')='case-abcd-uuid'`（**不等** `case:abcd-uuid`） | 见 B5 |
| `localeCompare` 探针 | 对 UUID 小写字母表 `[0-9a-f-]`，本机 default/en-US/zh-CN 下全部 char 对与随机 2000 对 UUID 均与码点序一致（`_`/大小写会不同，真实 UUID 不含） | 见 B9/N |

### 0.7 缓存行数字序列化实测（Node vs serde_json 1.0.157）

真实样本首行含 `price_bnb:5.612148472697304e-9`、`price_usd:0.0000044013061271390045`。JS `JSON.parse` 后再 `JSON.stringify` 对样本前三行逐字节稳定（`true`）。但 Rust `serde_json 1.0.157` 对同一文本 `from_str::<Value>` 后 `to_string` 实测输出：

```
{"a":1.0,"b":1e+21,"c":-0.0,"d":1e-7,"price_bnb":5.612148472697304e-9,"price_usd":4.4013061271390045e-6}
```

而 JS 输出为 `{"a":1,"b":1e+21,"c":0,"d":1e-7,...,"price_usd":0.0000044013061271390045}`（另 `1e20` JS 十进制 `100000000000000000000`，serde_json `1e+20`）。即 Rust 若把缓存行解析为 `serde_json::Value` 再序列化，**真实样本行解压 payload 字节即与 JS 不一致**。见 B1。

---

## 1. 已核对一致（无需修改的部分）

1. **文件清单/行数/导出/测试锚**：§1.1 九文件与导出一致（仅 `ExperimentHourlyStatsService.js` 实际 490 个换行/491 行显示，非实质）；`src/trading-engine/backtest/` 仅 `BacktestWriteBuffer.js` 一文件（`git ls-files` 核对）；八份单测基线全绿（见 §0.1）。
2. **TickCache 常量/路径/命名**：`CACHE_VERSION=1`、`DRAIN_THRESHOLD_BYTES=4194304`、`DELTA_COMPACTION_ROWS=300000`、`DEFAULT_CACHE_DIR=process.cwd()/data/tick-cache/backtest`、四类文件名与 `<final>.<pid>.tmp`、`_deltaCompactionRows = opts || 300000`（0→缺省）均一致；`_dirFor` 原样 scope 不 sanitize/lowercase 一致。
3. **base 文件字节契约与真实样本**：gzip 单 member、头/尾字节、CRC32/ISIZE、解压行数/换行、首行文本、meta 逐字、sha256 全部复核一致（§0.2）；空 payload 20 字节、`{"a":1}\n` 28 字节一致（§0.3）；「不要求压缩字节与 Node 一致」的兼容性定义（L144）合理、可执行。
4. **meta 校验规则**：`_readMeta` 的 `version/maxId/rows/columnsTag` 校验、delta 三字段「任一在场则三个都必须非负有限且 baseRows+deltaRows===rows」、v1 旧 meta 补默认、就地 mutate 返回、`gzipBytes` 只由 sizeOk 严格等兜底等，逐分支与源码一致。
5. **状态机全分支**：`getOrFetch` 四道入参校验与互斥、`_pendingWrites` 按 key 去重复用、①一致性校验（含 frozen throw / 失配 drop / 空目录不 drop）、forceRefresh、frozen 只读（两项行数校验、不删不建目录）、投机读顺序与 `.catch(()=>{})`、probe null + anchorExists 区分 FRESH/回缩、probe/anchor throw→bypass、FRESH/STALE 读损坏→drop+MISS、`_miss`、`_stale`（compaction 阈值与 delta 侧车分支）、`_writeSorted`/`_writeDeltaAtomic`/`_writeMetaAtomic`/`_streamRead`/`_readBaseAndDelta`/`_validateRowId`、`has/clear`、`readMetaJson/writeMetaJson` 均与 `BacktestTickCache.js` 逐行对应；错误文案抽查全部一致。
6. **崩溃窗口/撕裂尾/压缩**：delta 先 rename 后 meta、`_streamRead(maxRows)` 读满即停不解析撕裂尾、行数不足抛 `delta 行数不足`、v1 meta 追加、压缩后 meta 不带 deltaBytes、delta 写失败清 tmp 原状，均与源码及单测 S 段一致。
7. **探针/装载接缝与常量**：`TOKEN_CHUNK_SIZE=50`、`TICK_UNORDERED_LIMIT=1000`、`MAX_TICK_PAGES=2000`、`TICK_PAGE_SIZE=500`、`LOAD_POOL_CONCURRENCY=5`、`PAGE_ATTEMPTS=3`、`TICK_SELECT_COLUMNS` 字符串（含 `quote_token`）均一致；probe 无 ORDER BY、headAnchor 闭区间、count exact+limit 合一对账、单 token keyset 唯一 ORDER BY、失配 fail-loud、`maxTickRows` 抛错非截断、每平台独立起算、`_tickSourceQuery/_tickScopeEq` 位置、`_mapPool` 语义、`_loadRawTickRows` 的 `kept` 过滤与 fresh/frozen 计数、`_loadWssTicks` 链序排序/闭区间过滤/tick 对象字段、`sourceExperimentId||tickCacheScopeKey` 入参、无 cacheDir 透传，均一致。
8. **WriteBuffer 主体**：常量与批次上限（100/500）、六个 pending 数组与 `pendingCount`、`addSignalInsert` 播种累计器、`addSignalUpdate` 就地改 pending insert + 累计器全量合并 + 同 id 合并（浅合并、无 metadata update 保留旧键）、`flush` 串行链与同步 swap、`_doFlush` 四阶段顺序与 stats 字段顺序、`_batchInsert` 批切/瞬断不降级/确定性降级单条/超 50 字符列诊断、`_batchSignalUpdates` 有界 worker pool、`_batchTokenStatusUpdates` 串行与 `updated_at`、`_batchUpsert` 无调用且细节、`isTransientDbError` 判定顺序与十类重试表、`_dbCallWithRetry` 不抛错与 WARN/ERROR 语义、`flush` 失败靠 ERROR 日志+跑批器计数、引擎段边界 fire-and-forget / 尾部 await / stop await 三挂点与顺序，均一致（除 B2、B6）。
9. **StatsService 公式与数值例**：`getTrades` 查询形状（`select('*').eq().range().order('created_at',{ascending:true})`、42P01/PGRST116→[]、其它 throw）、空交易 9 字段、`tokenAddresses` 含失败行首现序、`calculateTokenPnL` 成功过滤/三级排序/FIFO/方向回落/零输出跳过/尘阈值 1e-8/超卖仍计 received/`totalCost = spent||1`、`calculateStatsFromReturns` 的 `totalReceived += totalReceived+remainingCost` quirk、数值例、统计日志模板与 `toFixed` 语义、completed+`_finalStatusSet` 才写 stats 与失败 ERROR 文案，均一致。
10. **回合归因**：`attributeRounds` 排序、`trade_direction` 仅认该键、零输出跳过、FIFO 分段、按 `take/total` 分摊 BNB、`<=1e-11` 弹队首、round pnl/roi/remainingCost 公式、票级 tokenPnl、`attributeExperiment` 的 `fetchAll`/成交字段一致性预检/信号池 ±3000ms 严格小于/逐票对账 `document` 级别 EPS 1e-9/`printTypeTable` 格式与中位（上中位）、多实验合并、CLI 退出语义、已知分歧（尘阈值/方向回落/无持仓卖/信号基准/无 `id` 列死循环）均一致。
11. **HourlyStats 纯函数**：常量（PLATFORMS/HOUR_MS/GRAD_CHUNK_MS/上限/阈值/GRAD_WEIGHT）、7 个导出纯函数（含 `null` 传播、heat 阈值边界、桶网格左闭右开、`mergeHourBuckets` granularity 归一、`buildSummary` peakHour 平手/null 与 `platforms.total` 引用重复）、编排查询红线（wss_events 无 order、单平台 eq、6h 分片、ms 中点二分、count 对账、失败平台 null 传播、token 分页 30×1000、缓存 60s/32 条、脏窗口空态、路由 `{success,...data}`/状态码）均一致（除 B4）。
12. **跑批器 parallel/serial 协议**：`windowScopeKey ≡ buildWindowCacheScopeKey`、`createPlanner` 状态机与 auto/off/all 真值表、argv 校验/重复 id 拒启/MAX_CONCURRENT 解析/FROZEN_MODE 校验、闸门①②③与版本子进程输出/退出码/失败文案、`dbClient` 压 console、实验行读取与 `trading_mode` 校验、launch/env frozen 设置与 delete/spawn 参数/超时 SIGTERM→10s SIGKILL/close/error 守卫、finishTask/pump/signal 处理（二次信号忽略）、`collectTaskResult` 日志最新 mtime 选择/三条计数/marker 截取/doneText 字段顺序/ok 判定/summary 行、serial 全流程（参数/汇总/闸门/轮询超时/日志解析/done 字段顺序/OK 条件/终态行/无 trap）及两者差异表、已知陈旧项与缺陷记录（serial rhythm 闸门必挂、FP75 缺省、seed 缺 quote_token、serial 运行中检查静默放行、日志跨 UTC 日只取最新、cut UTF-8 风险），逐项与源码一致。
13. **ENGINE 入口的 JS 行为面**：main.js 锁实现（路径/payload/pid 活性/cmdline 校验/stale 自愈/`EXPERIMENT_LOCK_HELD` 不动状态）、load→状态校验→`--force` 置 initializing→initialize→backtest 不预置 running→start→失败 releaseLock+failed+exit 1、回测不 setupGracefulShutdown/stdin.resume/不释放锁；Logger 行格式与文件名、关键 marker 行（策略包解析含 `v`与`modules=`、pointType 模块启用、pointType 激活、回放完成、收益统计已写入、实验终态）与三条完整性关键字来源，均一致（退出码见 B7）。
14. **PortfolioCalculator 周口径边界澄清**：`calculatePerformanceMetrics`/`calculateTimeframeChange`（`Date.now()`、`timestamp <= targetTime`）/`yearlyReturn`/`volatility` 总体标准差/`maxDrawdown`/`sharpeRatio`（riskFreeRate 2%）/`sortinoRatio`（无负收益 999）/`calculateTradeMetrics`/`getDefaultMetrics` 与 spec §4.4 描述一致；确认回测链路不调用它写 `experiments.stats`，仓库无“周统计”命名模块。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. 缓存行（及 sidecar）JSON 数字/值序列化口径缺失，Rust 默认实现会破坏“解压 payload 字节”对拍

**位置**：spec §2.2.1 L138-144（行契约与兼容性定义）、§2.9 L389-391（meta 逐字节例）、§2.11 L417（`bt.tick_cache.synthetic_miss_stale_frozen` 要求“输入行、期望 base payload 字节 ... 逐字节 payload”）、§2.12 L428（只提 `serde_json` / `RawValue` 可选）。

**JS 实测反例（§0.7）**：真实样本首行含 `price_usd:0.0000044013061271390045`。JS `JSON.parse`→`JSON.stringify` 保持 `0.0000044013061271390045`；`serde_json 1.0.157` 解析后序列化为 `4.4013061271390045e-6`；另 `1.0`→`1.0`（JS `1`）、`-0.0`→`-0.0`（JS `0`）、`1e20`→`1e+20`（JS 十进制）。token-meta/graduation sidecar 的 `totalSupply`/`launchPriceBnb` 等数字同样受影响。

**问题**：兼容性定义只要求“解压 payload 字节满足 JSONL 契约”（JSON 语义）与“保留行键序与 JSON 紧凑格式”，未规定数字 token 的字节形态；但 fixture `synthetic_miss_stale_frozen` 要逐字节 payload。若 S1 实现用 `serde_json::Value` 解析再写回，synthetic 的字节断言可碰巧通过，真实样本/引擎抓取行必出现 payload 字节差异；且 `deltaBytes`/`gzipBytes` 随字节数变化，meta 与 JS 产物不可比。

**正确期望**：二选一并写入 §2.2.1 与 §2.12：
- 推荐：缓存行/sidecar 的 JSON **原样保留 DB/输入 JSON 文本**（`RawValue` 或等价的原始 token 拼接，禁止 f64→serde 序列化整数/浮点重排）；或
- 实现与 Node `JSON.stringify` 逐位一致的数值格式化器（十进制阈值 `1e-6 <= |x| < 1e21` 用十进制、其余短指数且 `e+` 无前导零、整数浮点不带 `.0`、`-0` 输出 `0`），并补覆盖 `0.0000044013061271390045`/`5.612148472697304e-9`/`1.0`/`1e20`/`-0.0`/整数/字符串 numeric 行的 fixture。
- 明确验收准则：真实样本解压 payload sha256 与 fixture 期望逐字节一致；或明确降级为“JSON 深相等”并同步修改 §2.11 的“逐字节 payload”与 §2.9 字节数示例。同一规则适用于 `token-meta`/`graduation` sidecar。

---

### B2. WriteBuffer 构造选项类型强转事实错误（`'3'` 等字符串被接受而非回落缺省）

**位置**：spec §3.1 L466-468。

**JS 源码与实测**：`BacktestWriteBuffer.js` L54-62 先做 `Number(opts.x)` 再检查：`const maxAttempts = Number(opts.dbWriteMaxAttempts); Number.isInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : 4`（retryBase、conc 同款）。JS 实测（§0.5）：
- `dbWriteMaxAttempts:'3'` → **3**（`'2'` → 2，重试调用数 2；`true` → 1）；不是 spec L466 写的“`'3'` 字符串 → 4”。
- `dbWriteRetryBaseMs:'250'` → **250**；`null`/`false` → **0**（等于不等待）；不是仅 `Number.isFinite(v) && v>=0` 的原始值判断。
- `signalUpdateConcurrency:'4'` → **4**；`true` → **1**。

**正确期望**：写成“先 `Number(v)` 强转再判 `Number.isInteger && >0`（maxAttempts/conc）/`Number.isFinite && >=0`（retryBase），否则缺省 4/8/500”，并列出字符串、布尔、null 的反例；`bt.write_buffer.retry_table`/单测补相邻用例（现单测未覆盖字符串）。

---

### B3. token-meta sidecar 冻结校验与 entries 顺序描述两处与 JS 不符

**位置**：spec §2.2.4 L190（entries 顺序）、L196（entry 形状校验）。

**JS 事实**：
1. 校验（`BacktestEngine.js` L1488-1492）只检查 `!Array.isArray(_entry) || _entry.length !== 2 || !_entry[1] || typeof _entry[1] !== 'object'`，**不检查 `_entry[0]` 是 string**。spec L196 写“每个 entry 非 `[string, object]` 二元数组 → throw”，按此录制的 fixture（如 `[42, {}]` 或 `[null, {}]`）JS 不会 throw 而会 `_tokenMeta.set(42/…)`，造成 Rust/JS 反向分歧。
2. 顺序（`BacktestEngine.js` L1508-1515 `absorb`）：`collected` 的 Map 键序 = **首次遇到该 token_address 的查询返回序**；后续行若 `block_time` 更早只替换值（`Map.set` 对已有键不改插入序），**不按最早 block_time 重排**。而页面查询无 ORDER BY，重复 token_create 行时首次出现序依赖 PG 返回序。spec L190“按 block_time 最早行去重吸收后的首次出现序”会被实现成“按最早 block_time 排序 entries”，字节/序不一致。

**正确期望**：
- L196 改为“非长度 2 数组 或 entry[1] 非真值对象 → throw（entry[0] 类型不校验，任意值直接作 map 键）”。
- L190 改为“`collected` Map 首次插入序（同一地址后续更早 block_time 行仅替换值不改序）；`entries` = 按 `_platforms` 原序拼接各平台块；平台内查询页序依赖 DB 返回序，fixture 须给每平台无重复 token_address 或显式固定返回序”。并说明 `platformCounts` 键序 = `_platforms` 序（JSON.stringify 保序）。

---

### B4. HourlyStats `experimentInfo` 字段名错误 + 平台集/缺省字段偏差

**位置**：spec §4.3 L909、L911。

**JS 事实**（`ExperimentHourlyStatsService.js` L311-322、L345-351、L319）：
1. `experimentInfo` 字段是 **`tradingMode`**（camelCase，`: meta.trading_mode`），不是 spec L909 的 `trading_mode`。按 spec 写 Rust 结构体会导致 JSON 键不一致（fixture/页面字段对拍必挂）；八份基线单测未断言该键，无法兜底发现。
2. `windowSource` 在 start 非有限时为 **`'missing'`**：`windowSource: Number.isFinite(windowStartMs) ? windowSource : 'missing'`；spec 未列。
3. 平台集 `seen` 不是“`tokenRows` 出现的平台”，而是 `experimentInfo.platforms ∪ bucketTokensByHour 中出现过的平台`（`tokensByHour` 仅含 `discovered_at` 有效行；platform 为空回落 `'fourmeme'`）。`discovered_at` 非法的 token 行不会把新平台带进 `platforms`。

**正确期望**：L909 字段表改为 `id, name, tradingMode, status, platforms, windowStart, windowEnd, windowSource, windowEndSource, tokenUniverseSource`；补 `windowSource='missing'`；L911 改为基于 `tokensByHour` 键集并注明 platform 缺省回落。另 dirty-window 分支的 `summary: buildSummary([], experimentInfo.platforms)` 取的是 `expandPlatforms(config.platform)` 结果（尚未与 token 平台求并）。

---

### B5. `computeTaskScope` 的 case scope 与 `buildCaseCacheScopeKey` 并不全等

**位置**：spec §5.1 L996（“与 `buildCaseCacheScopeKey` 全等”）；§2.1 L104 标题“与 scripts/lib/backtest-parallel-plan.cjs 必须同口径”。

**JS 事实**：`scripts/lib/backtest-parallel-plan.cjs` L38 返回 `case:${String(bt.caseCollectionId).toLowerCase()}`（**冒号**，如 `case:abcd-uuid`）；`BacktestEngine.js` L229 `buildCaseCacheScopeKey` 返回 `case-${lower}`（**连字符**，如 `case-abcd-uuid`）。源实验亦不同：planner `src:<id>` vs 缓存目录 `<id>` 原样；只有窗口 key（`win-...`）逐字相同。单测 A4（`_test_backtest_parallel_runner.cjs` L39）也是分别断言两者：“planner=`case:abcd-uuid` 且 cache=`case-abcd-uuid`”，并不全等。

**正确期望**：§5.1 L996 改为“planner scope 是独立分组键（`src:` / `case:` / `exp:` 前缀），与缓存目录名不同；仅要求同一配置稳定同 scope、与引擎优先级同序；窗口 key 才与 `buildWindowCacheScopeKey` 逐字同口径”；§2.1 L104 同步改为“归一化/优先级同口径（目录名规则见本表）”，避免 Rust 实现者把 planner scope 当目录名或把 case 目录改成冒号。

---

### B6. `writeBufferEnabled=false` 路径“全部回退直写”错误：信号更新实际被静默丢弃

**位置**：spec §3.7 L639（第 7 条）；§5.4.3 L1219 把 `writeBufferEnabled` 列入必须遵守的对拍开关。

**JS 事实**：`BacktestEngine._bufferSignalUpdate`（L4734-4740）在 `_writeBufferEnabled=false` 时**空操作**（仅注释“缓冲关闭仅调试用”），`_updateSignalStatus`/`_updateSignalMetadata`（L4752-4774）全部转发它 → 回测信号行的 `executed`、`execution_status`、`execution_reason`、门层 metadata（gateLayer/cheatCheck/buyPoint 等）、强平/失败状态全部**静默不落库**。直写仅覆盖：信号 INSERT（`tradeSignal.save()`）、trades（`trade.save()`）、token INSERT（`dataService.saveToken`，失败吞错返回 false，无缓冲的 ERROR/重试/批删）、token status（`dataService.updateTokenStatus`，吞错）、snapshot（`super._createPortfolioSnapshot()`）。spec L639 写“全部写操作回退直写（dataService.saveToken/updateTokenStatus、addSnapshotInsert 分支跳过等）”与 JS 不符。

**正确期望**：L639 明确逐项列出直写路径与**信号更新丢弃**quirk（并注明 `saveToken/updateTokenStatus` 失败吞错无 ERROR 日志，导致关闭缓冲时完整性三条意义不同）；若 Lead 希望 Rust 改为 fail-fast 或补直写 UPDATE，须单列 OQ 裁定（不得自行改行为）。`bt` fixture 至少覆盖关闭缓冲下信号终态/门层 metadata 缺失这一现状。

---

### B7. `ENGINE=rust` 退出码契约与 `main.js` 回放失败行为不符 + CLI 参数名自相矛盾

**位置**：spec §5.4.3 L1210（验收硬条件 #1：“启动/初始化/回放失败 exit 非 0（与 main.js 一致，通常 1）；成功 completed exit 0”）；§5.4.2 L1190（`-e/--experiment-id`）vs L1197（`backtest --experiment <id>`）。

**JS 事实**：`BacktestEngine._runMainLoop` 用 `try/catch/finally` 包住回放，catch 仅 `logger.error('回放执行失败: ...')`（L2466，模板带失败图标前缀）并继续 finally 写 `failed` 终态（L2507-2514），**不 rethrow**；`AbstractTradingEngine.start()` L321 `await _runMainLoop()` 正常 resolve；`main.js` 无 `exitCode`/`process.exit(1)` 于回测成功返回路径 → **回放失败时 JS 进程退出码为 0**（只有 initialize/启动期 throw 被 main.js catch 后 `process.exit(1)`，锁拒启亦 exit 1）。runner 之所以仍判失败，是靠日志 `[ERROR]` 计数>0 且无“收益统计已写入”行。
另：§5.4.2 命令样例用 `--experiment`，L1190 却要求支持相同的 `-e/--experiment-id`；两处需统一（建议明确规定 CLI 参数契约，例如 `backtest -e/--experiment-id <id> --force`，runner 按此调用）。

**正确期望**：把 #1 拆成三态：锁拒启/启动或初始化异常 → exit 非 0（JS=1）；回放期失败 → JS 退出 0 但终态 `failed` + ERROR 日志 + 无 stats 行（runner 仍 FAIL）；成功 → 0。Rust 要么逐位复刻（推荐对拍 parity），要么明确写“有意改为非 0 的偏差”并同步 runner 验收/台账。统一 CLI flag 名称与 `RICHER_BIN` 调用串。

---

### B8. 重试次数措辞与 JS 实际尝试次数不符（“重试 3 次”实为“最多尝试 3 次”）

**位置**：spec §2.4 L321（探针）、L327（headAnchor）、L329（countFetch）；§4.3 L912（graduation 查询）；同模式还出现在 token_create 窗口查询（companion spec）。

**JS 事实**：`BacktestEngine._probeIncrementalTickId` L1996-2008 `PROBE_ATTEMPTS=3`、`for attempt=1..3`，仅 `attempt < 3` 时 sleep 1000 → **总请求 3 次（1 初试 + 2 重试，2 次 sleep）**；`_fetchPlatformTicksRows.countFetch` L1852-1866 与 `_fetchHeadTickId` L1956-1968 同款 `PAGE_ATTEMPTS=3`；`ExperimentHourlyStatsService._loadGraduationsForPlatform` L432-446 `GRAD_ATTEMPTS=3` 同样只 sleep 两次。错误文案也写“连续 3 次”。若实现者按字面“重试 3 次”写 4 次请求/3 次 sleep，在故障注入 fixture（调用次数、WARN/ERROR 计数、耗时）上必分歧。

**正确期望**：全文统一改为“最多尝试 N 次（1 初试 + N-1 重试，中间各 sleep 1000ms）”，或写成伪代码循环 `attempt=1..N`；补齐每个失败注入场景的 expected call count。

---

### B9. 统计严格对拍的默认口径未闭合（ST-OQ-2/3/4/5 与测试 34 自相矛盾）

**位置**：spec §4.2.4 L863（“M2 迁移必须二选一（见 §8 OQ-5）：逐字复刻两套算法…或…阈值…Rust 实现需按裁定落地”）vs §7 测试 34 L1341（“固化当前 JS 分歧：官方 -0.5 vs 归因 -0.499999995；待 ST-OQ-5 裁定后更新预期”）、§8 L1379；以及 ST-OQ-2（L965 `localeCompare` ICU）、ST-OQ-3（L966 日期无偏移按宿主 TZ）、ST-OQ-4（L967 `getTrades` 同刻跨页无契约）。

**实测证据**：
- 尘分歧实测（§0.4）：差 `4.999999969612645e-9 > 1e-9`，CLI 必 throw；两套阈值（1e-8 / 1e-11）都可逐字实现，但 spec 一处说“必须二选一/按裁定”，另一处说“固化当前 JS 分歧”，ST2 实现者不知道现在该写哪套期望值。
- `localeCompare`（§0.6）：本机 default/en-US/zh-CN 对 `[0-9a-f-]` 字母表与 2000 对随机 UUID 均等于码点序；但 182 宿主 locale 未实测；spec ST-OQ-2 未给默认。
- 日期解析：本机 `new Date('2026-10-04T22:18:20')`（无偏移）按 UTC+8 解析，与带 `Z` 差 8h；真实 DB timestamptz 通常带 `+00:00`，但 fixture/历史行可能无偏移，spec ST-OQ-3 未给默认（建议明确“真实数据带偏移；无偏移串按 182 宿主 TZ 复刻或拒入 fixture”）。
- `getTrades` 同 `created_at` 跨页：JS 现状 offset+created_at asc 无次级键，Postgres 无契约；spec ST-OQ-4 保持现状但未定义对拍/加 `id` 次级键的裁定。

**正确期望**：在 §4 与 §8 给出**可执行的默认口径**（不依赖命令/未决 OQ 阻塞纯函数切片）：
1. ST-OQ-5：默认逐字复刻两套 JS 算法（官方 1e-8、归因 1e-11，CLI 对账同款 1e-9 抛错），测试 34 固化分歧；只有当用户另行裁定统一阈值时才改 JS 与 Rust；并在 §4.2.4 删掉“必须二选一”的阻塞表述。
2. ST-OQ-2：默认对真实 UUID（小写 hex+`-`）按 UTF-8/码点字节序（附 fixture 证明 182 上 localeCompare 同序或固定 ICU collator 方案）；若需完全复刻 Node ICU，则需 Lead 确认 182 locale 并引入 `icu_collator`。
3. ST-OQ-3：明确要求所有 fixture 时间带偏移（`Z`/`+00:00`）；无偏移串按“与 JS 同宿主 TZ 解析”或“fixture 禁用”二选一。
4. ST-OQ-4：默认保持查询形状逐字复刻（created_at asc + offset 1000），fixture 保证同刻行落同页（或提供唯一 created_at/单页）；若发生产波动须复跑并记录为已知风险，不得擅改加 id。

---

### B10. 与伴随 M2 主 spec（`backtest-engine.md`）的模块归属与切片冲突未获签

**位置**：本 spec §1 L35（“BacktestEngine 主回放主循环/因子-策略管线 → 另行 M2 spec”）、§6 L1269-1287（S1–S4 / W1–W3 / ST1–ST3 / R1–R5）、§1 L7（ledger 映射）；对撞：工作区未跟踪文件 `docs/rust-migration/specs/richer-backtest/backtest-engine.md` §3.4（BacktestTickCache 全契约）、§5.3（BacktestWriteBuffer 精确契约）、§5.4（ExperimentStatsService）、§3.1.b/§3.5（token/graduation sidecar）、§10 L1341/L1346（M2-T2 数据源与缓存状态机 / M2-T7 交易账本、落库与统计，均含 `BacktestTickCache`/`BacktestWriteBuffer`/`ExperimentStatsService`）。

**问题**：两份 spec 同时把 TickCache/WriteBuffer/Stats/sidecar 的实现权与切片编号划给自己（本 spec S1–S4/W1–W3/ST1–ST3 vs 伴随 spec M2-T2/M2-T7），且伴随 spec 已写出部分不同/更粗的条款（如 `writeBufferEnabled=false` 静默丢信号更新、coercion 同样略去 `Number()` 强转）。若 Lead 不签字明确“本文为这些组件的详细权威 spec + `backtest-engine.md` 只引用并以其 §3/§5 衔接/或反之”，Rust dev 会出现重复实现、切片编号冲突与验收口径不一致（与 T4b B2 同类治理风险）。

**正确期望**：Lead 落一行裁定到两文与 ledger/task card：明确组件实现权威（建议本 spec 负责 TickCache/WriteBuffer/Stats/Runner 协议详细契约，`backtest-engine.md` 的对应节改为引用本 spec 并仅保留引擎装配上下文），并列出切片编号映射（如本 S1–S4→M2-T2，W1–W3/ST1–ST3→M2-T7，R1–R5→M2-T8/T9 或独立），避免双写。

---

### B11. sidecar 正常模式内容推导规则缺失（只给形状/hash，不给生成规则）

**位置**：spec §2.2.4 L186-198（token-meta sidecar）、§2.2.5 L199-208（graduation sidecar）。

**问题**：§2.2.5 只写“正常模式写入：查询后按 tsMs 排序再写；写失败 WARN 不阻断”，未给 events 的生成规则；§2.2.4 只给 entries 形状/hash，未给 token_create 查询/映射规则。若只按本文实现 Rust，无法生成与 JS 逐字段/逐字节一致的 sidecar（尤其 frozen 臂读 sidecar 后必须与预热臂完全同一 token 集/事件序列）。JS 实际规则（`BacktestEngine.js` L1461-1627 / L2554-2664）：
- token-meta：仅时间窗通道；`wss_events` `kind='token_create'`、`platform` 单值 eq 循环、窗口 `[startMs,endMs]` 闭区间（`gte/lte` ISO）；count exact + 无序 limit 1000 对账，count>1000 时 ms 中点二分 `[s,mid]`/`[mid+1,e]`（左右 2 并发/平台）；`blockTimeMs` 缺失锚 fail-loud；同地址按 `block_time` 取最早行去重；七键映射走 `core/token-create-meta.js`（`tokenMetaFromCreatePayload`：flap/gang `totalSupply` 缺省 1e9、`launchPriceBnb` 仅 typeof number；详见 companion §3.1.b/d）。
- graduation：`wss_events`（Case 通道 `case_events` + `collection_id` eq）`kind='graduation'` + token 地址 50/批 `.in`（并发 5）、重试 3 次；`tsMs = Number(payload.blockTimeMs) || (row.block_time ? new Date(row.block_time).getTime() : 0)`；`!tsMs` WARN 跳过；窗口闭区间 `[start,end]` 过滤；`fundsBnb: Number(payload.fundsBnb) || null`（0/NaN→null）；`quoteToken: payload.quoteToken ?? null`；按 `tsMs` 稳定排序后写（数组元素键序 `token,tsMs,fundsBnb,quoteToken`）。

**正确期望**：在 §2.2.4/§2.2.5 补全上述规则或明确引用 companion §3.1.b/§3.5 并声明以哪份为准（与 B10 一并签）；fixture `bt.tick_cache.sidecars` 覆盖同地址重复行（不同 block_time）、`fundsBnb=0`、缺 `blockTimeMs`、窗口边界行、Case 通道 `case_events` 来源，断言 sidecar 文件字节与 frozen 读回 `_tokenMeta` 写入序。

---

## 3. 非阻断勘误 / 精确化建议（建议与 blocking 一并修订）

1. **§2.6 L357-359 互斥 fail-fast 位置描述不准**：`_loadRawTickRows` L1767-1770 只检查 `cacheEnabled === false`；`forceRefreshCache === true` 的互斥只在构造函数 L493-495。行为要求（两者都 fail-fast）正确，但请把两处职责分开写，别暗示 `_loadRawTickRows` 也检 forceRefresh。
2. **§2.9 L394 锚回缩例数字与单测不符**：写“meta.maxId=80 / anchorExists(80)=false”，单测 I 实际是 `rows 1..60` → 锚行 `id=60` 消失后重拉 30 行（`_test_backtest_tick_cache.cjs` L401-416）。请把例改为 60 或注明独立合成例。
3. **§2.9 L389-391 字节数例不可复现**：`gzipBytes=257`、`deltaBytes=810`、meta 逐字串依赖“row(id)”的完整 JSON 文本，但 spec 只写“字段同 §2.2.1 字符串 numeric 版”，未给输入行原文；fixture 录制前无法手工核对。请在 §2.9 附上 2 行完整 JSON 文本（或改引夹具文件）。
4. **§3.6 L598 “写调用 2 次”歧义**：单测 F 中 `db.writes` 记的是成功写入 2 次，实际 insert 调用为 3 次（1 失败批插 + 2 单条）；建议写“2 次成功写入（另 1 次失败批插）”。同时 §3.6 可明确 `_batchSignalUpdates` worker 的完成序不对拍（WB-OQ-4 已有）。
5. **§2.2.5 缺 `scopeKey` 校验（与 JS 一致但应显式标 quirk）**：graduation frozen 校验列了 `version/addrDigest/startMs/endMs/platformKey/events` 但**不校验 `scopeKey`**（`BacktestEngine.js` L2570-2572）；token-meta 校验则校验 `scopeKey`。建议显式写出“graduation sidecar 不校验 scopeKey（文件名已含 scope hash）”以避免实现者“顺手补严”造成反向差异。
6. **§4.3 细节补全**：路由 `refresh` 真值为 `'1' || 'true'`；`_loadExperimentMeta` 错误文案含 `（res.error.message）` 尾部；`_loadDiscoveredTokens` 的 `truncated=true` 在恰好 30 满页即触发（即使总行数恰 30000 无第 31 页）；`windowEndSource` clamp 为 `'clamped'`；`experimentInfo.platforms` 最终被 `PLATFORMS` 顺序过滤结果覆盖。建议补入避免 fixture 误判。
7. **§5.4.3 #11 SIGTERM 契约含糊**：#11 标“验收硬条件”却写“建议实现与 stop() 等价 flush 或绝不把半写缓存当有效”，而 RN-OQ-11（L1262）也写“与 JS 现状一致：backtest 不注册 graceful shutdown，SIGTERM 默认终止”。请先定默认（建议：逐字对标 JS——不注册退出 flush，依赖 tmp+rename 与已 flush 批次；SIGTERM 立即退出，尾批丢失接受；runner 超时路径已判 fail），再写验收方式。
8. **§5.4.3 #4 Logger 行为**：JS Logger 在 stdout/stderr 与实验日志同 inode 时跳过 console 复读（`logger.js` `_consoleEchoDisabledFor`）；runner 场景 out 文件与日志分离故会复读。建议注明该 quirk，避免 Rust 把 echo 逻辑做成恒 echo 并影响重定向自测。
9. **§5.4.1 锁跨引擎互操作**：`acquireExperimentLock` 判持有者靠读取 `holder.pid` 的 OS cmdline（`ps -p` / `/proc`）是否含 experimentId，而非 payload.cmd；Rust 进程命令行须包含 `<id>`（`--experiment <id>` 满足），且 Rust 侧也应按同法读 OS cmdline（若只读对方 payload.cmd，遇到非本实现写入会误判）。建议写一句。
10. **切片命名不一致**：§4.7 写 `ST4` Hourly，§6 表写 `HR1/HR2`；统一编号（建议 HR1/HR2 或 ST4/ST5）。`ExperimentHourlyStatsService.js` 行数写 491（实际 490 newline）。
11. **§2.10/§2.12 gzip 空文件**：Rust 写出的空 gzip 若与 Node 20 字节不同但 CRC/ISIZE 合法、meta.gzipBytes=实际 size，按 §2.2.1 L144 兼容性定义是合格的；fixture `bt.tick_cache.empty` 的 20 字节应标为“JS oracle 期望”，Rust 写侧仅断言可被 Node gunzip 且 meta 一致，避免误判。
12. **数值/字符串边界**：Stats 的 `parseFloat(x||0)` 与回合归因 `Number(x||0)` 在非数值字符串（`'abc'`→NaN、`'0.5abc'`：parseFloat=0.5 / Number=NaN）上行为不同，spec 已写对算子但未说明 NaN 传播；建议 fixture 避免非数值字符串或补 NaN 边界断言。`ExperimentStatsService` 构造即调用 `dbManager.getClient()` 已注明。

---

## 4. 切片可实施性评估（S1–S4 / W1–W3 / ST1–ST3 / R1–R5）

| 切片 | 可实施性 | 前置/缺口 |
|---|---|---|
| **S1** TickCache 纯 codec | 基本可实施 | 须先闭 **B1**（行 JSON 字节/数字序列化）、**B3**（sidecar 校验/序）；建议附 N3 输入行原文。真实样本已验证可作 oracle。 |
| **S2** 原子文件层 | 可实施 | tmp+rename、delta 明文、流式读 maxRows/撕裂尾、清理均清晰；无新 blocker。注意 rename 覆盖原子性在 Linux/macOS 语义。 |
| **S3** 状态机 | 可实施 | getOrFetch 全分支/日志/投机读顺序已覆；TC-OQ-2/3/5 需 Lead 签字默认（建议逐字复刻 JS：无锁、按 key 去重、先排序后校验）。 |
| **S4** 引擎装载接缝 | 可实施（依赖归属签字） | 查询形状/常量/过滤已核对；须 **B10** 定主 spec 边界、**B8** 修重试次数；companion `backtest-engine.md` 已覆盖 `_loadTokenMetadata*` 与 graduation 装载，避免双写。 |
| **W1** WriteBuffer 纯逻辑 | 基本可实施 | 须先修 **B2**（opts 强转）；metadata 合并/批次/队列状态机已核对；`WriteSink` 需补 `DbError{message,code,status}` 字段契约以便分类与文案复刻。 |
| **W2** 执行器+Supabase sink | 可实施 | 阶段全序/worker 池/重试 sleep/ERROR 文案已核对；WB-OQ-4 已声明完成序不对拍。 |
| **W3** 引擎集成 | 基本可实施 | 须先修 **B6**（关闭缓冲路径）；三挂点顺序已核对；依赖 B10 的 M2 主循环切片。 |
| **ST1** 官方统计纯函数 | 基本可实施 | 公式/数值例/排序/日志模板已核对；须 **B9** 给 ST-OQ-2/3 默认；`richer-core::jsnum` 依赖需确认已验（见风险）。 |
| **ST2** 回合归因 | 基本可实施 | 算法/A–F 例/dust 实测已核对；须 **B9** 给 ST-OQ-5 默认（建议逐字双实现+固化分歧）；`attributeExperiment` 的 signals 缺 `id` 死循环已记录 ST-OQ-9，Rust CLI 应补选 `id` 并备案。 |
| **ST3** Stats 编排与写库 | 可实施 | getTrades 形状/错误码/写 stats 时机/日志已核对；依赖 M2 引擎收尾切片（B10）。 |
| **R1** 并行调度纯函数 | 基本可实施 | 须修 **B5**（case scope 不等价）；planner 真值表已验证；`windowScopeKey` 与引擎逐字一致。 |
| **R2** 任务结果解析/汇总 | 可实施 | 解析规则/done 字段/字段顺序已验证；建议补含中文/emoji 的日志 fixture 核 `cut -c` vs `.slice`（RN-OQ-12）与跨 UTC 日聚合裁定（RN-OQ-5）。 |
| **R3** 闸门 | 可实施 | git 闸门/版本 snippet/查询 fail-loud/重复 id/trading_mode 校验已验证；需 Lead 裁定 serial 陈旧闸门（RN-OQ-2）、EXPECT_FP 缺省（RN-OQ-3）。 |
| **R4** 进程编排/超时/信号 | 可实施 | spawn/env/超时双信号/finishTask/pump/SIGINT-SIGTERM 行为已验证；需定 B7 退出码与 #11 SIGTERM 契约。 |
| **R5** 单任务入口 `ENGINE=rust` | 需先修契约 | 须 **B7**（退出码/参数名）、**B10**（主循环归属）；锁/main.js 状态机/Logger/marker 已核对可用于对拍；RN-OQ-9 要求 Rust 打印自身版本。 |

---

## 5. Fixture 与严格对拍能力评估

1. **TickCache 字节兼容**：现有样本事实与 §2.2.1 定义（解压 payload + 可互读 + meta 语义）足以做严格对拍，但须按 **B1** 钉死行/sidecar 的数字字节序列化；否则 Rust 写出的缓存被 JS 读虽语义等价，`synthetic_miss_stale_frozen` 的“逐字节 payload/期望 meta 字节数”与实际运行/真实样本不一致。建议 fixture 同时保存：输入行原文、期望 payload 原文、meta（冻结 savedAt/排除该字段）、delta 原文；并加“Node gunzip Rust 写文件 + Rust 读 Node 真样本”双向用例。压缩字节不作逐字节（接受 TC-OQ-1）。
2. **统计严格对拍**：§4.1/§4.2 的公式、排序、空值、浮点尾数例已足够；真正缺口在 **B9**（尘阈值默认、locale、时区、分页）与 fixture 设计（UUID 小写 id、带偏移时间、固定 trades 顺序、避开 `created_at` 多行跨页）。建议 stats fixture 固定 `calculatedAt`/日志时间戳与容忍字段清单（仅 8 数值字段容差 1e-9；字符串/计数严格相等）。
3. **WriteBuffer 对拍**：错误分类表/重试次数/日志文案/批序列/阶段顺序均已有可执行期望；修 **B2** 后补字符串/布尔/null 选项用例；失败注入需断言日志级别（WARN vs ERROR）与次数；并发只断言请求集合+峰值≤帽（WB-OQ-4）。**B6** 关闭缓冲用例必须纳入。
4. **跑批协议对拍**：parallel/serial 的解析函数、done 字段顺序、summary 终态行、gate 错误文案均可直接从本 spec 生成 fixture；serial 脚本建议先按 Lead 裁定修陈旧闸门再作为对拍对象。

---

## 6. 未决风险 / 需 Lead 签字项

1. **归属签字（B10）**：本 spec 与 `backtest-engine.md` 的模块/切片归属与引用关系必须先签，否则上述 S1–S4/W1–W3/ST1–ST3/R1–R5 与 M2-T2/T7 冲突。
2. **TC-OQ-1/2/3/5**：gzip 压缩字节不比（同意）；跨进程无锁逐字复刻；pending 参数污染逐字复刻；`_writeSorted` 先排序（JS 数值强转比较器）后校验。建议均由 Lead 确认并在 spec 标“已裁定”。
3. **ST-OQ-1/2/3/4/5/9**：`totalReceived` 含 remainingCost quirk 保持；locale/时区/分页/尘阈值给默认（见 B9）；Rust CLI 补选 `signals.id` 修订备案。
4. **RN-OQ-1/2/3/5/6/8/9/11**：ENGINE 缺省 js、rust fail-loud；serial 闸门放宽/废弃；EXPECT_FP 必填或显式；跨 UTC 日日志聚合；serial 运行中检查 fail-loud；frozen “同快照”承诺收窄为 tick+sidecar（源实验/Case 元数据与源实验 graduation 仍查 DB）；Rust 版本自证；SIGTERM 默认契约。
5. **m1 依赖状态**：核心数值/时间 `richer-core::jsnum` 在 M1 核心叶子 QA 报告仍为 FAIL（T4b 报告 §5.1/B1·B2），ST1/ST2 的 `toFixed`/`parseFloat`/`toISOString`/数值格式化验收前需确认核心修复或豁免；本 spec §4.1.4 明确依赖 `jsnum::to_fixed`。
6. **182 环境**：locale（影响 `localeCompare` 终极 tie）与 TZ 未从本机核验；RN-OQ-9 要求跑批前打印/断言 Rust 自身版本。

---

## 7. 结论与放行条件

**结论：`tick-cache-writebuffer-stats.md` 为 NEEDS-FIX。**

缓存字节样本/meta 校验/delta 与崩溃窗口/frozen fail-loud/无序探针/headAnchor/maxTickRows、WriteBuffer 批次与 metadata 合并/flush 全序/重试分类/日志语义、Stats FIFO/回合归因/Hours 纯函数、跑批器 parallel/serial 协议与已知陈旧项等**主干语义经实测与源码核对准确**，可作为实现基础；但以下 blocking 必须在 rust-dev 开工与 fixture 录制前修正并由 Lead 签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | 缓存行/sidecar JSON 数字与值序列化口径缺失；`serde_json 1.0.157` 对真实样本 `0.0000044013061271390045` 输出科学计数，与 JS 逐字节不一致；须定 `RawValue` 原样透传或 JS `JSON.stringify` 兼容格式化 | spec L138-144、L389-391、L417、L428 |
| B2 | WriteBuffer opts 强转事实错误：`Number()` 先强转，`'3'`→3、`'2'`→2、`true`→1、`'250'`→250、`null/false`→0；spec 写 `'3'`→4 等 | spec L466-468；`BacktestWriteBuffer.js` L54-62 |
| B3 | token-meta sidecar：entry 校验 JS 不检查 `entry[0]` 为 string（`[len==2 ∧ entry[1] 真值 object]`）；entries 序是 Map 首次出现序而非最早 block_time 序；补 platformCounts 键序 | spec L190、L196；`BacktestEngine.js` L1488-1515 |
| B4 | Hourly：`experimentInfo` 字段名是 `tradingMode` 非 `trading_mode`；`windowSource` 缺 `'missing'`；平台集取自 `tokensByHour`（有效 discovered_at）而非全部 tokenRows | spec L909、L911；`ExperimentHourlyStatsService.js` L311-322、L345-351 |
| B5 | `computeTaskScope` case scope=`case:...` ≠ `buildCaseCacheScopeKey`=`case-...`；只有窗口 key 逐字相同；planner scope 非目录名 | spec L996、L104；`backtest-parallel-plan.cjs` L38；`BacktestEngine.js` L229 |
| B6 | `writeBufferEnabled=false` 信号更新（executed/状态/门层 metadata）无直写路径被静默丢弃；直写失败吞错；spec 写“全部写操作回退直写”不实 | spec L639；`BacktestEngine.js` L4734-4774 |
| B7 | 回放期失败 JS 退出码是 0（`_runMainLoop` catch 不 rethrow，终态 failed+ERROR），仅启动/锁拒绝非 0；`--experiment` 与 `-e/--experiment-id` 参数名自相矛盾 | spec L1210、L1190、L1197；`BacktestEngine.js` L2465-2467、`main.js` L205-223 |
| B8 | “重试 3 次”实为“最多尝试 3 次（1 初试+2 重试）”：probe/headAnchor/countFetch/graduation/token_create 查询均如此；影响失败注入调用数/日志计数 | spec L321、L327、L329、L912 |
| B9 | 统计严格对拍默认口径未闭合且自相矛盾：ST-OQ-5（§4.2.4 “必须二选一” vs 测试 34 “固化当前分歧”）、ST-OQ-2/3/4 未给默认；须给可执行默认 | spec L863、L965-968、L1341、L1379 |
| B10 | 与 `backtest-engine.md` 的 TickCache/WriteBuffer/Stats/sidecar 归属与切片（M2-T2/T7 vs S/W/ST）冲突未签，需 Lead 裁定引用关系 | spec L35、L1269-1287；companion §3.4/§5.3/§5.4/§10 |
| B11 | sidecar 正常模式内容推导规则缺失（token-meta 查询/二分/去重/七键映射；graduation 批50/case_events/blockTimeMs/跳过/anchor/fundsBnb 0→null/闭区间），只给形状与 hash 不足以实现逐字段一致的 sidecar | spec L186-208；`BacktestEngine.js` L1461-1627、L2554-2664 |

修订上述项（B1–B11 均为文档/契约级，无需重审公式主体）后，建议做一次**针对性复审**（核对修订文本、B9/B10 的 Lead 签字、fixture 清单同步即可）再放行 M2 配套切片。

---

## 8. v2 复验（2026-12-24，commit `c4b13a8d`）

- 复验对象：`docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md`（1623 行），sha256 `863f27e8ccc6d67cb16e1be09ec7ee63b4bf1f38f4d489f9d15723c079590dd4`（与协调消息一致）
- 复验基线：commit `c4b13a8d`（仅改本 spec；`git show --stat` 380 insertions / 169 deletions）；目标 JS/脚本相对 `093732b3` 仍 0 字节差异；审阅期间并行会话提交了伴随 `backtest-engine.md` v2（commit `7f998320`，535+/379-），其总述/§1.2 已同步引用本文为权威配套 spec 并映射 M2-T2/T7/T8（见 B10 复验）
- 方法：逐项核对 §0.1、§2.2.1–2.2.5、§2.4、§2.9、§2.11–2.13、§3.1、§3.6–3.7、§3.9–3.11、§4.0–4.8、§5.1、§5.4.1–5.4.3、§7、§10；独立 Node 复算样本/合成 payload sha256、字节数、gzip size、JSON.stringify 数字/字符串规则、opts 强转表、localeCompare；对 `BacktestEngine.js` 相关段与 `token-create-meta.js` / `ExperimentDataService.js` / `AbstractTradingEngine.js` 复核 sidecar 与 disabled 路径细节。

### 8.1 复验结论摘要

| 编号 | 复验结果 | 独立核对证据 |
|---|---|---|
| **B1** | **闭合，可实施；样本 sha 正确** | 复算真实样本解压 payload sha256 = `63ce944ff1e034d6c2146336ff0dc8f6e9ebaba42ea8be1991c9ff00a0e7caef`（16,264,477 字节，与 L164 一致）；对 26,992 行逐行 `JSON.stringify(JSON.parse(line))` 0 行差异、重写 payload sha 同值（支撑 L179 compaction 不变锚）。§2.9 合成行 1/2/3/4 各 404 字节；base 810 字节 sha `4fcf04e7…f9887c`、delta 810 字节 sha `9ec5ffb8…002486`、Node gzipSync(base)=257 字节、头 10 字节 `1f8b0800000000000013` 全部一致。Node 探针复核 L172/L172 字符串/数字规则：`1.0→1`、`100.0→100`、`1e20→100000000000000000000`、`1e21→1e+21`、`1e-6→0.000001`、`1e-7→1e-7`、`-0→0`、`0.0000044013061271390045` 十进制、`5.612148472697304e-9` 保持、`NaN/±Infinity→null`、U+2028/U+2029 与 CJK/emoji 原样、控制字符 `\u0001`；`serde_json 1.0.157` 反例仍在档。RawValue 读侧透传 + JS 兼容序列化器写新行/合并/compaction 方案可实施；§2.11 新增 `bt.tick_cache.json_serialization`，§7 测试 4/5/5b/9 与验收门槛同步。 |
| **B2** | **闭合** | 独立逐值复测 L568-586：`dbWriteMaxAttempts` `'3'→3`、`'2'→2`、`true→1`、`null/false/0/-1/1.5/3.5/'abc'/''/[]/undefined→4`；`dbWriteRetryBaseMs` `'250'→250`、`true→1`、`null/false/0/''/[]→0`、`-1/'abc'/undefined→500`、`1.5→1.5`、`3.5→3.5`；`signalUpdateConcurrency` `'4'→4`、`true→1`、其余非法→8。源码 `_dbWriteMaxAttempts` 总尝试次数语义一致；新增 `opts_coercion` fixture 与测试 19。 |
| **B3** | **闭合** | 对照 `BacktestEngine.js` L1488-1515 / L1593-1617：frozen entry 校验确为 `len===2 ∧ entry[1] 真值 object`，不校验 `entry[0]`（L265）；`absorb` 为严格 `<` 比较、Map 首次插入序不改序（L227-228）；`entries` 按 `_platforms` 块拼接、`platformCounts` 键序=`_platforms` 序（L249-254）；空窗口写空 sidecar、裁剪后置；`bt.tick_cache.sidecars` 已加对应断言。TC-OQ-7 对 `entry[0]` 非字符串键给出默认与边界说明。 |
| **B4** | **闭合** | 对照 `ExperimentHourlyStatsService.js` L287-322、L345-351、L1057-1067：`experimentInfo` 精确为 `tradingMode`（非 `trading_mode`）、`windowSource` 非有限=`'missing'`、`platforms` 覆盖为 `PLATFORMS` 过滤序；dirty 分支 `summary` 用 `expandPlatforms` 结果；平台集取自 `tokensByHour`（有效 `discovered_at`，缺省 `fourmeme`）；错误文案带回 `（res.error.message）`；30 满页截断含恰 30000 行；refresh `'1'|'true'`；路由成功/失败形状一致。 |
| **B5** | **闭合** | L1152/L1156 明确 planner `case:<lower>` ≠ 缓存目录 `case-<lower>`；仅窗口 key 逐字相同；`src:<id>` ≠ 目录 `<id>`；与 `backtest-parallel-plan.cjs` L38、`BacktestEngine.js` L229 及单测 A4 分别断言一致。 |
| **B6** | **闭合** | 逐项对照 `BacktestEngine.js` L4734-4774（`_bufferSignalUpdate` 关闭时 no-op）、L3156-3165/L4243-4251/L4586-4593（`tradeSignal.save()` 三类错误文案）、L4717-4721（`trade.save()`）、`ExperimentDataService.js` L30/L693/L717（独立 Logger `experimentId:'data-service'`、`保存代币失败:`/`更新代币状态失败:` 吞错返回 false）、`AbstractTradingEngine.js` L1600-1638（snapshot 直写真实时钟、ERROR `创建投资组合快照失败`、info `投资组合快照已创建`）。L757-766 与源码一致；新增 `bt.write_buffer.disabled_paths`、测试 28b、`WB-OQ-6` 默认照 JS。 |
| **B7** | **闭合** | 对照 `main.js` L96-223、`AbstractTradingEngine.js` L302-322、`BacktestEngine.js` L2465-2537：退出码三态准确（启动/锁拒绝非 0；回放错误内部 catch 不外抛、终态 failed、无 stats、JS 退出 0，runner 靠 ERROR/无统计行判败；成功 0）；CLI 统一 `richer-cli backtest -e <id> --force`（`--experiment-id` 等价，弃 `--experiment`），L1341 锁读 OS cmdline 与 `experiment-instance-lock.js` L28-113 一致；新增 §5.4.3 #1 验收与 §7 门槛。 |
| **B8** | **闭合** | 全部查询重试点改为“最多尝试 3 次=1 初试+2 重试（2 次 sleep 1000ms）”：§2.4 L407/413/419/421/424、§2.2.4 L235、§2.2.5 L280、§4.3 L1065；核对 `PROBE_ATTEMPTS=PAGE_ATTEMPTS=GRAD_ATTEMPTS=3` 循环与 sleep 位置一致；全文无残留“重试 3 次”旧表述（仅说明性否定句）；`probe_shapes` 增加调用次数=3/sleep=2 断言。 |
| **B9** | **闭合（Lead 默认已落文）** | §4.0 L815-830：固定 `TZ=UTC`、fixture 只带偏移时间、无偏移按 UTC；数字/locale 以 `richer-core::jsnum` 为语义源；`localeCompare` 仅两处终极 tie、fixture 小写 UUID、Rust 固定码点/UTF-8 字节序、禁 runtime locale（本机 default/en-US/zh-CN 探针与其一致，非 UUID 须录 oracle）；DB 分页确定序 `(created_at ASC, id ASC)` 与 JS 现行缺 id tie 的 divergence 登记、fixture 无跨页同刻；ST-OQ-5 双复刻 1e-8/1e-11 + 对账 1e-9 throw、测试 34 固化分歧、删除“必须二选一”阻塞；§4.1.1/§4.2.4/§4.8/§7 同步；新增测试 36/37b 与 §7 验收门槛。 |
| **B10** | **闭合（文件已签；companion 已入库交叉引用）** | §0.1 L14-39 写明本文为 TickCache/WriteBuffer/Stats/sidecar/runner 权威，`backtest-engine.md` 只负责引擎本体；切片映射 S1–S4→M2-T2、W1–W3/ST1–ST3→M2-T7、HR1/HR2→M6、R1–R5→M2-T8/T9。核对 `backtest-engine.md`（commit `7f998320`，535+/379-）：总述/§1.2/§3.4/§5.3/§5.4 已改为引用本文并声明不重复定义，与 §0.1 一致；跨引用已入库，无残余过程项。 |
| **B11** | **闭合** | §2.2.4 A L223-257 逐条核对 `_loadTokenMetadataFromEvents`（L1461-1627）：`_canUseMetaSidecar` 条件、平台并行/结果 `_platforms` 序、`absorb` 严格 `<`/Map 首次序、查询列/闭区间/无 ORDER BY/最多 3 次、`runLimited` 每平台 ≤2 并发 + 左右 `Promise.all`、count 对账/失配/≤1s 叶子、九键 `tokenMetaFromCreatePayload` 键序与 FLAP/GANG 常量（实测均 1e9）、`launchPriceBnb` 仅 number、`createdAtSec` NaN/sidecar null、同地址跨平台覆盖与 entries 保留、platformCounts 补 0、空窗口 warn、写后 `_tokenAddressFilter` 裁剪。§2.2.5 A L273-301 核对 `_loadGraduationEvents` L2554-2664：批 50/并发 5/工表 case_events + collection_id/wss_events、重试 3 次、`blockTimeMs || block_time`、`!tsMs` 跳过 WARN、闭区间过滤、`fundsBnb Number||null`（0/NaN/空串→null，负保留）、`quoteToken ?? null`、稳定 sort、sidecar 键序、失败传播、frozen 校验缺 scopeKey 与读回字段/稳定排序/日志。`bt.tick_cache.sidecars` 覆盖对应场景与字节断言。 |

### 8.2 非阻断勘误复验

- 第 1（互斥位置拆分）、2（锚回缩例 60→30）、3（合成行原文+sha，已复算吻合）、4（单测 F 成功写入 2 次/总调用 3 次）、5（graduation 不校验 scopeKey quirk）、6（Hourly refresh 真值/meta 文案/30 满页/平台集/clamp）、7（SIGTERM 默认逐字对标 JS）、8（Logger 同 inode 跳过 echo quirk）、9（锁读 OS cmdline 与跨引擎 argv 含 id）、10（HR1/HR2 命名与 Hourly 行数 490）、11（空 gzip 20 字节标 JS oracle）均已落到正文，核对一致。
- 第 12（parseFloat vs Number NaN 边界）已补 §4.1.2 L895 与 fixture L1093：`'0.5abc'` → parseFloat 0.5 / Number NaN、`'abc'` → 两者 NaN 正确；但同段的“`totalBNBReceived += NaN` 变 NaN”表述过度一般化：若仅 `input_amount='abc'` 而 `output_amount` 合法，官方 `remainingToSell=NaN` 使 while 不执行，而 `totalBNBReceived += outputAmount` 仍为非 NaN；只有 `output_amount` 也非数值时才变 NaN。属文案精度问题，不影响两算子分歧与 fixture 指引（建议 fixture 分开录 input 非法/output 合法 与 output 非法两例）。

### 8.3 剩余非阻断项（建议 v2.1 / 开工前顺手处理，不阻塞放行）

1. **B1 “既有缓存/行”透传范围的措辞**（§2.2.1 L171/L173）：建议明确写成“仅已落盘缓存文件（base/delta/sidecar）的原始行文本可 RawValue 原样透传；从 PostgREST/DB **新拉取**的行即使 HTTP 响应是原始 JSON 文本，也必须先解码为值再按 JS `JSON.stringify` 兼容规则重写（不得透传 DB 侧数字文本，如 PostgreSQL 指数 `e-06`/scale 差异）”。现 L172 的“新写缓存必须与 JS JSON.stringify 逐字节兼容”与 L173 已给出硬规则，但 L171 的“缓存/行”与 L173“而非原始 JSON 文本”易被实现者理解为 DB 原始文本可直通；补一句 + 一个 PostgREST 风格输入（如 `4.4013061271390045e-06`）规范化 fixture 即可完全固化。
2. **JS 转义十六进制大小写**：Node `JSON.stringify` 对控制字符输出小写 `\u001f`/`\u000b`；spec L172 只写 `\uXXXX`。建议补“小写 hex”并在 `json_serialization` fixture 加 `\u001f` 用例。
3. **§3.1 L581 表 `1.5 / 3.5` 的 retryBase 列写“—”，实测为 1.5 / 3.5**（`Number.isFinite && >=0` 接受）；若 fixture 不测该两值可改为“1.5 / 3.5”避免歧义。
4. **§4.1.4 L887 仍写“tradesData 按 `created_at` 升序分页”**：应与 §4.0 #4 对齐写成“严格对拍默认按 `(created_at ASC, id ASC)`；JS 现行缺 id tie 为已登记 divergence”。
5. **§4.3 L1062 括号“（窗口 clamp 若已发生则为 true）”**：clamp 后 `windowEnd = windowStart + 45d > windowStart`，不会再进 dirty 分支，dirty 分支返回的 `warnings.windowClamped` 恒 false；建议删/改写该括号。
6. **TC-OQ-7 对象键引用语义**：JS 每 entry 新对象作 Map 键按引用相等（两结构相同对象不合并），Rust 若用 Raw JSON 文本或 `Value` 值相等作键会把它们合并。建议 fixture 明确仅覆盖原始标量/单对象场景，或规定每 entry 分配唯一键槽位以逐位复刻引用语义。
7. **B9 ST-OQ-4 真实 182 A/B 残余风险（已登记）**：Rust 确定序 `(created_at,id)` 与 JS 现行无 id tie 在跨页同刻行上可能取数集合不同（单页同刻由内存三级 comparator 吸收）；单任务 A/B 若遇 >1000 行且同刻跨页需按 divergence 说明复跑/登记，非 spec 缺口。
8. **companion `backtest-engine.md` 交叉引用已随 `7f998320` 入库**（原过程项解除）。
9. **ST-OQ-10 外部前置**：ST1/ST2 依赖 `richer-core::jsnum` 修复状态，仍待 Lead/QA 在验收前确认（spec 已标风险，非本文可解）。

### 8.4 放行判断

- B1–B11 全部按预审要求闭合：B1 样本 payload sha、合成字节/sha 与 JS 序列化规则独立复算一致且实现路径可落地；B9 Lead 默认口径（UTC / 确定性排序 / locale 固定 + 两套尘阈值固化）已写入且与实测一致；B10 权威边界与切片映射已在本文与 companion 同时落文；B11 sidecar 正常模式推导规则完整且逐分支与源码吻合；12 项非阻断勘误 11 项完全闭合、第 12 项仅剩一处 NaN 文案精度问题。
- 剩余 8 条均为**非阻断**（措辞精化、表注、一处文案、边界 quirk、外部依赖前置），不影响切片开工与 fixture 录制，可在 M2 实施前顺手修订或作为实施注意事项；companion 已入库（`7f998320`）。
- **v2 复验最终结论：PASS**（无剩余阻断；原 §7 的 NEEDS-FIX 结论由本节替代）。
