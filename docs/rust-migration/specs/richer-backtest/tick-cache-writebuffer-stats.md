# M2 配套模块语义规格：BacktestTickCache / BacktestWriteBuffer / ExperimentStatsService / 跑批器

- 任务：M2 配套（rm-js-archaeologist）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）。核对于 2026-12-24：`git diff 093732b3..HEAD` 对本文全部目标 JS/脚本文件为 0 字节（制定时本机 HEAD `d5269f27`；v1 入库 `7b344cea`；本版 v2 基于 `7b344cea` 按 QA 预审修订）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：**`richer-backtest`**（tick 缓存 / 写缓冲 / 统计纯函数）；**`richer-cli`**（跑批器接管与 `ENGINE=rust` 入口）；**`richer-web`**（`ExperimentHourlyStatsService`，M6 消费）
- 对应台账：`docs/rust-migration/ledger.json` → `backtest.engine`（M2，`richer-backtest`；`js` 列含 `BacktestEngine.js` / `BacktestTickCache.js` / `BacktestWriteBuffer.js` / `ExperimentStatsService.js`）、`tools.cli`（`M2/M3`，含 `scripts/run-backtests-parallel.cjs`）
- 对应 `test-matrix.json` 条目（均 `pending-triage`，截至 2026-12-24）：`_test_backtest_tick_cache.cjs`、`_test_backtest_load_fast.cjs`、`_test_backtest_write_buffer_async.cjs`、`_test_experiment_stats_fifo.cjs`、`_test_round_pnl.cjs`、`_test_backtest_parallel_runner.cjs`（均 `suggestedCrate=richer-backtest`）；`_test_experiment_hourly_stats.cjs`（`suggestedCrate=richer-web`）；`_test_token_returns_fifo.cjs`（`suggestedCrate=richer-analysis`，前端展示口径，非回测结果）
- 对应 `pointtype-arm-matrix.json`：**本 spec 模块不定义任何 pointType / sellPointType / 门臂 / FA 因子键**（无 `active:false` 临时开启项）。唯一关联是跑批闸门读取 `POINT_TYPE_VERSION` / `FACTOR_PREBUY_VERSION` / 普通做市币 `active` 状态（见 §5.4）
- 本机验证环境（所有「Node 实测」均在此环境，2026-12-24）：Node `v23.4.0` / V8 `12.9.202.28-node.11` / zlib `1.3.0.1-motley` / ICU `76.1` / `Intl` locale `zh-CN` / 宿主 TZ `UTC+8`（`getTimezoneOffset()=-480`） / macOS Darwin。**严格对拍默认环境固定 `TZ=UTC`（Lead 2026-12-24 裁定，§4.0）；本机探针中所有带时区偏移的时间串在 UTC+8 与 UTC 下解析结果一致，无偏移串的差异已按 ST-OQ-3 闭合。**
- 约束：本 spec 只读取源码、运行只读 Node 探针与既有零 DB 单测；不改任何 JS/Rust/其它 docs。
- 修订记录：v2（2026-12-24）按 QA 预审 `docs/rust-migration/gates/qa-m2-spec-review-cache-stats.md`（NEEDS-FIX B1–B11 + 非阻断勘误）与 Lead 裁定修订；B1–B11 逐项闭合见 §10。v2.1（2026-12-24，QA 复验 §8.3 非阻断项）：修正 sidecar hash 样例为统一 2026 输入（graduation `2e6d2ca24219e4a6`）、B1 RawValue 透传范围/小写 hex/PostgREST 规范化、B2 retryBase 1.5/3.5、§4.1.4 确定序口径、§4.3 dirty 分支 clamp 文案、TC-OQ-7 对象键引用语义、NaN 文案精度、ST-OQ-10 验收前置说明。v2.2（2026-12-25，QA M2 第二批 B4/B5/B6 同步）：§5.3 明示 serial 失败输出顺序（done 块→FAIL note→成功 note→结束/SERIAL_DONE）；§5.4.1 状态写回 payload 三路径（running/initializing/启动失败 failed）与 Rust CLI `BacktestApp` 负责 running 的接口边界（不双写）；§5.4.3 #3 同步；§5.2.1 FROZEN_MODE 空串回落 auto 注记。

### 0.1 权威边界与切片映射（Lead 2026-12-24 裁定，B10）

- **本 spec 是实现权威**：`BacktestTickCache`（文件格式/状态机/delta 侧车/frozen/meta/sidecar 推导与校验）、`BacktestWriteBuffer`（含 `writeBufferEnabled=false` 语义）、`ExperimentStatsService` + `tmp-round-pnl` 统计/回合归因口径、`backtest-parallel-plan.cjs` + `run-backtests-parallel.cjs` / `tmp-run-backtests-serial.sh` / `tmp-check-running-backtest.cjs` 驱动协议与 `ENGINE=rust` 入口契约、以及窗口 token-meta / graduation sidecar 的正常模式推导规则与 frozen 校验规则。Rust dev/QA 对以上实现与验收以本文为准。
- **`backtest-engine.md` 的职责边界**：只负责 `BacktestEngine` 本体（构造/配置解析/装载编排 `_runLoadPipeline`/回测主循环 `_runMainLoop`/买卖路径/硬出口/交易账本与引擎写点接线/装配）。其 §3.4（TickCache 全契约）、§5.3（WriteBuffer）、§5.4（Stats）、§3.1.b/§3.5（token/graduation sidecar）**改为引用本 spec，不再独立定义/重复实现**；其 M2-T2/M2-T7 中对上述组件的描述以本 spec 为准。本 spec 不重定义主循环/门链/买卖路径。
- **切片映射（消除双切片冲突）**：

| 本 spec 切片 | 映射到 M2 任务切片（`backtest-engine.md` §10） | 说明 |
|---|---|---|
| `S1` TickCache 纯 codec（含 sidecar schema/hash/校验） | **M2-T2**（`token-create-meta` 纯映射依赖 **M2-T1**） | `tokenMetaFromCreatePayload` 的纯函数实现归 M2-T1（companion §3.1.d）；本 spec §2.2.4 是 sidecar 推导/写入/校验权威，消费该纯映射 |
| `S2` TickCache 原子文件层 | **M2-T2** | tmp+rename、流式读、delta/meta 写、清理 |
| `S3` TickCache 状态机 | **M2-T2** | getOrFetch/FRESH/STALE/frozen/bypass/压缩/并发去重 |
| `S4` TickCache 引擎装载接缝（查询形状/probe/headAnchor/maxTickRows/多平台/行过滤） | **M2-T2**（编排序见 M2-T3） | 引擎主循环/编排不在本 spec |
| `W1` WriteBuffer 纯逻辑（opts 强转/分类器/metadata 合并/队列） | **M2-T7** | 可先于 M2-T7 主循环独立开发 |
| `W2` WriteBuffer 执行器 + Supabase sink | **M2-T7** | 四阶段/worker 池/重试/ERROR 文案 |
| `W3` WriteBuffer 引擎集成（含 `writeBufferEnabled=false` 路径/三挂点） | **M2-T7** | 与 `backtest-engine.md` §5.1/§5.2/§4.5 写点接缝 |
| `ST1` 官方统计纯函数（PnL/FIFO/from_returns/日志格式化） | **M2-T7**（纯函数可前置） | 依赖 `richer-core::jsnum` |
| `ST2` 回合归因 | **M2-T7**（纯函数可前置） | `tmp-round-pnl` 纯函数 + CLI |
| `ST3` Stats 编排与写库（getTrades/写 stats 时机） | **M2-T7** | 引擎 finally 写点归 companion M2-T7 主循环接线 |
| `HR1/HR2` HourlyStats 纯函数/编排 | **非 M2-T 切片**（`richer-web`，M6） | 不阻塞 M2 |
| `R1` 并行调度纯函数 | **M2-T8** | planner/scope |
| `R2` 任务结果解析/done/summary 协议 | **M2-T8** | 日志解析/字段顺序 |
| `R3` 闸门 | **M2-T8** | git/版本/running 查询 |
| `R4` 进程编排/超时/信号 | **M2-T8** | spawn/env/超时/信号 |
| `R5` `ENGINE=rust` 单任务入口契约（退出码/CLI flag/锁/日志/状态机） | **M2-T8**（跨引擎对拍/验收见 **M2-T9**） | 单任务入口与切换归 T8；fixture/大窗口/切换验收归 T9 |

> 其余 M2-T1（纯函数与配置层，含 `token-create-meta` 纯映射）、M2-T3（装载管线编排）、M2-T4（主循环骨架）、M2-T5/T6（买卖路径）由 `backtest-engine.md` 负责；本 spec 仅在 T1 消费 `tokenMetaFromCreatePayload` 输出、在 T3/T4 保留装载/收尾/写缓冲三挂点接口缝、在 T7 提供写点与统计契约、在 T8 提供 runner/入口契约；两边不得重复定义同一组件（尤其 TickCache/WriteBuffer/Stats/sidecar 以本文为准）。

---

## 1. 范围、文件清单与测试基线

### 1.1 目标文件一览

| 文件（仓库相对路径） | 行数 | 导出 / 入口 | 角色 | M2 归属 |
|---|---:|---|---|---|
| `src/trading-engine/core/BacktestTickCache.js` | 613 | `{ BacktestTickCache, BACKTEST_TICK_CACHE_VERSION }` | 回测 ticks 本地 gzip 缓存（probe/增量/delta 侧车/frozen/sidecar 读写） | `richer-backtest` 主实现 |
| `src/trading-engine/backtest/BacktestWriteBuffer.js` | 512 | `{ BacktestWriteBuffer }` | 回测批量写库缓冲（批插/批更新/token 状态串行/重试/并发帽） | `richer-backtest` 主实现 |
| `src/web/services/ExperimentStatsService.js` | 226 | `{ ExperimentStatsService }` | 回测结束官方收益统计（`experiments.stats`）+ FIFO 单票 PnL | `richer-backtest` 纯统计 + I/O 适配 |
| `src/web/services/ExperimentHourlyStatsService.js` | 490（`wc -l`；编辑器显示 491 行） | 类 + 7 个纯函数 + 常量 | 实验统计监控（按小时×平台新票/毕业/热度） | `richer-web`（M6；本文给完整纯函数契约） |
| `scripts/tmp-round-pnl.cjs` | 186 | `{ attributeRounds }` + CLI | 回合口径盈亏归因（与官方 FIFO 逐票对账） | `richer-backtest`（纯函数）+ `richer-cli`（CLI） |
| `scripts/lib/backtest-parallel-plan.cjs` | 140 | `{ windowScopeKey, computeTaskScope, createPlanner }` | 并行跑批纯调度（scope 推导 + warm/frozen 状态机） | `richer-backtest` 或 `richer-cli` 纯模块 |
| `scripts/run-backtests-parallel.cjs` | 350 | CLI 主脚本 | 并行回测跑批器（闸门/派生/超时/日志判据/汇总） | `richer-cli` 接管入口契约 |
| `scripts/tmp-run-backtests-serial.sh` | 72 | bash 脚本 | 串行回测跑批器 | `richer-cli` 接管入口契约 |
| `scripts/tmp-check-running-backtest.cjs` | 24 | CLI（供 serial 调用） | 运行中 backtest 查询辅助 | `richer-cli` 闸门辅助 |

相关但不在本文件实现范围、被 BacktestEngine 调用/共用的 M2 邻接模块（已有 M1 spec 或他处覆盖）：

- `src/trading-engine/core/block-clock.js`、`replay-yield.js`、`SellConfirmDebouncer.js`、`TickDebouncer.js`、`BuySignalThrottle.js`、`FpRetryTracker.js`、`platforms.js`、`token-create-meta.js` → 见 `docs/rust-migration/specs/richer-core/core-pure-modules.md`
- `src/strategies/ConditionEvaluator.js` / `StrategyEngine.js` → `docs/rust-migration/specs/richer-strategy/{condition-evaluator,strategy-engine-legs}.md`
- `BacktestEngine.js` 主回放主循环/因子-策略管线 → 另见 `docs/rust-migration/specs/richer-backtest/backtest-engine.md`；**权限边界（Lead 2026-12-24 裁定，§0.1）**：该 spec 负责 BacktestEngine/配置/装载编排/主循环，其 TickCache/WriteBuffer/Stats/sidecar 详细契约引用本 spec；本 spec 只固定它与本 spec 的接缝（装载出口、写缓冲 flush 顺序、stats 写入时机、日志协议、缓存 scope key）

### 1.2 `src/trading-engine/backtest/` 目录逐文件判定

`git ls-files src/trading-engine/backtest/` 仅 1 个文件：

| 文件 | 用否 | 判定 |
|---|---|---|
| `src/trading-engine/backtest/BacktestWriteBuffer.js` | **在用** | 被 `BacktestEngine._initializeDataSources`（L1073-1075）实例化；`backtest.writeBufferEnabled !== false`（缺省开）时所有 signal/trade/snapshot/experiment_token 写入与 signal 更新均走本缓冲。**M2 必须迁移**（本文 §3） |

无其它文件（无隐藏文件、无未跟踪文件；2026-12-24 `ls -la` 与 `git ls-files` 核对）。

### 1.3 测试锚与基线运行结果（2026-12-24 本机实测，全部零 DB）

| 测试文件 | 本机结果 | 覆盖要点 | 备注 |
|---|---|---|---|
| `test/_test_backtest_tick_cache.cjs` | **通过**（83 断言，rc=0） | A–S：MISS/FRESH/STALE/delta 侧车/探针/回缩/损坏/空集/双平台/时间窗/并发去重/cacheEnabled=false/MAX_SAFE_INTEGER/columnsTag/锚定探针/无序拉取矩阵/投机读撕裂尾/压缩/v1 meta/delta 写失败 | 零 DB（fake supabase + tmp 目录） |
| `test/_test_backtest_load_fast.cjs` | **通过**（42 断言，rc=0） | frozen 只读、token-meta sidecar、graduation sidecar、frozen 透传、PreBuy 跳过源码锁 | 零 DB |
| `test/_test_backtest_write_buffer_async.cjs` | **通过**（50 断言，rc=0） | swap/串行化/尾部语义/metadata 合并/失败降级/批次大小/瞬断重试/并发帽/确定性不重试/源码锁 | 零 DB mock |
| `test/_test_experiment_stats_fifo.cjs` | **通过**（13 断言，rc=0） | 三级排序、返回序免疫、executed_at 缺省、胜率计数、源码锁 | 零 DB（`Object.create(prototype)`） |
| `test/_test_round_pnl.cjs` | **通过**（19 断言，rc=0） | 回合归因 A–F 事故反证（连卖/分批回补/未平仓/同秒/未匹配） | 零 DB |
| `test/_test_token_returns_fifo.cjs` | **通过**（18 断言，rc=0） | 前端 `experiment_token_returns.js` / `experiment_trades.js` 卡牌 FIFO 展示口径 | 与官方 `ExperimentStatsService` **不是同一算法**（见 §4.4） |
| `test/_test_experiment_hourly_stats.cjs` | **通过**（全段） | 小时/平台统计纯函数 + 编排 mock + 查询红线 | 零 DB（require-cache 打桩） |
| `test/_test_backtest_parallel_runner.cjs` | **通过**（42 断言，rc=0） | `computeTaskScope` / planner 真值表 / runner 源码锁 | 零 DB |

**基线陈旧 / 需注意项（不是上述单测的红灯）**：

1. `scripts/tmp-run-backtests-serial.sh` 的版本闸门仍要求 `market_maker_rhythm_pit.active === false`（L33）。2026-12-24 实测注册表 `rhythm.active === true`、`regular.active === true`（`PT333/FP183`）→ **serial 脚本现在直接跑会过不了闸门**；`run-backtests-parallel.cjs` 已在 T362 起放宽为只要求 `regular.active === true ∧ rhythm 存在`（L115）。M2 接管统一闸门时必须向 Lead 确认（§8 OQ-9）。
2. 两脚本 `EXPECT_FP` 缺省值仍为 `FP75`（serial L14、parallel L55），当前注册表 `FP183`；跑批必须显式传 `EXPECT_FP=FP183`，否则闸门失败。
3. `scripts/seed-tick-cache.cjs` 的 `TICK_SELECT_COLUMNS`（L42）缺 `quote_token` 列，与当前引擎 `TICK_SELECT_COLUMNS`（含 `quote_token`）不一致 → 用该脚本生成的缓存会被 `columnsTag` 判废重拉（§2.3）。属历史工具漂移，本 spec 不改它，M2 若复用须补列或直接废弃。
4. 以上各 `_test_*.cjs` 本机无一红灯；`_test_backtest_parallel_runner.cjs` 的源码锁不执行 serial 脚本，因此不暴露第 1 项。

---

## 2. `BacktestTickCache`（`src/trading-engine/core/BacktestTickCache.js`）

### 2.1 常量、构造参数、路径与命名

源码常量（读自 L71-74）：

| 常量 | 值 | 说明 |
|---|---|---|
| `CACHE_VERSION`（导出 `BACKTEST_TICK_CACHE_VERSION`） | `1` | meta `version` 严格匹配 |
| `DEFAULT_CACHE_DIR` | `path.join(process.cwd(), 'data/tick-cache/backtest')` | 依赖进程 cwd（跑批器 `chdir(WT)`；单测用 `cacheDir` 注入） |
| `DRAIN_THRESHOLD_BYTES` | `4194304`（`1<<22`，4MB） | gzip 写流背压阈值（`gz.writableLength > 阈值` 才等 `drain`） |
| `DELTA_COMPACTION_ROWS` | `300000` | delta 侧车行数 ≥ 阈值 → 全量合并重压缩 |

构造函数 `new BacktestTickCache(opts = {})`：

| 参数 | 缺省 | 语义 / 边界 |
|---|---|---|
| `opts.logger` | `{info,warn,error}` console 三参 `(experimentId, tag, msg)` | `_log(level,msg)` 以 `logger[level](this._experimentId, 'BacktestTickCache', msg)` 调用 |
| `opts.experimentId` | `null` | 仅日志归属（回测实验 id，不是缓存 scope） |
| `opts.cacheDir` | `DEFAULT_CACHE_DIR` | 缓存根目录；`_dirFor` 直接 `path.join(cacheDir, sourceExperimentId)`（scope 字符串原样作目录名，**不 sanitize、不 lowercase**） |
| `opts.deltaCompactionRows` | `DELTA_COMPACTION_ROWS` | `opts.deltaCompactionRows || 300000`：**传 `0` 视为缺省 300000**；非法/负值不做校验 |
| 内部 `_pendingWrites` | `new Map()` | 键 `${sourceExperimentId}::${platform}` → Promise；进程内同 key 并发去重（**不同参数/不同 frozen 的并发调用共享首个调用结果**） |

文件命名（四类，均位于 `<cacheDir>/<scope>/`，scope = `sourceExperimentId || win-... || case-...`）：

| 逻辑 | 文件名 | 路径方法 |
|---|---|---|
| base 数据 | `<platform>.jsonl.gz` | `_dataPath(scope, platform)` |
| meta | `<platform>.meta.json` | `_metaPath(scope, platform)` |
| delta 侧车 | `<platform>.delta.jsonl` | `_deltaPath(scope, platform)` |
| 窗口 token 元数据 sidecar | `token-meta-<sha1(scopeKey|platformKey) 前16hex>.json` | `BacktestEngine` 生成文件名，经 `readMetaJson/writeMetaJson(scope, filename)` |
| graduation 事件 sidecar | `graduation-<sha1(scopeKey|platformKey|startMs|endMs|addrDigest) 前16hex>.json` | 同上 |

临时文件命名：所有原子写均为 `<最终路径>.<pid>.tmp`（pid 后缀；两进程并发写同 key 只浪费不损坏，靠 rename 原子性与下次 gzipBytes 校验兜底）。

Scope key 生成规则（B5 修正）：**缓存目录名（`BacktestEngine.js`）与并行跑批 planner 的分组 scope（`scripts/lib/backtest-parallel-plan.cjs`）不是同一字符串**——只有窗口 key 逐字相同；planner 的 `src:`/`case:`/`exp:` 是独立分组键，绝不可当作缓存目录名，也不可把 case 目录改成冒号。两处仅保持「通道优先级同序（source > case > window）与 `win-...`/case lower 归一化口径一致」。

| 通道 | 缓存目录 scope（引擎 `getOrFetch` 实参） | 引擎函数（实测例） | planner 分组 scope（**非目录名**） |
|---|---|---|---|
| 源实验 | `sourceExperimentId` 原样（如 `src-abc`） | 直接传入 → 目录 `src-abc` | `src:<id>`（`src:src-abc`） |
| Case 集合 | `buildCaseCacheScopeKey(id)` = `` `case-${String(id).toLowerCase()}` `` | `'ABCD-UUID'` → 目录 `case-abcd-uuid`（连字符） | `case:<lower>`（`case:abcd-uuid`，**冒号，不等目录名**） |
| 时间窗 | `buildWindowCacheScopeKey(startMs,endMs)` = `` `win-${new Date(ms).toISOString().toLowerCase().replace(/[^a-z0-9]/g,'')}_${...}` `` | `Date.UTC(2026,11,14,7,50,0)`~`Date.UTC(2026,11,16,7,50,0)` → `win-20261214t075000000z_20261216t075000000z`（Node 实测，**与 planner `windowScopeKey` 逐字相同**） | 同 `win-...` |
| 配置不完整（仅 planner 兜底；引擎启动会 fail-fast） | 不会走到缓存路径：引擎 `getOrFetch` 入参为 `this._sourceExperimentId || this._tickCacheScopeKey`，本通道两者皆无 | — | `exp:<experimentId>` |

- `scripts/lib/backtest-parallel-plan.cjs` 实测（QA §0.6 / 本机复核）：`computeTaskScope('id1',{backtest:{startTime,..}})` → `win-...`；`computeTaskScope('id2',{backtest:{sourceExperimentId:'src-abc'}})` → `src:src-abc`；`computeTaskScope('id3',{backtest:{caseCollectionId:'ABCD-UUID'}})` → `case:abcd-uuid`；`buildCaseCacheScopeKey('ABCD-UUID')` → `case-abcd-uuid`（**两者不等**）；`computeTaskScope('id4',{backtest:{startTime:'bad',endTime:'bad2'}})` → `exp:id4`。`_test_backtest_parallel_runner.cjs` A4 分别断言两者。

Sidecar hash 规则（`sha1Hex(s) = crypto.createHash('sha1').update(String(s)).digest('hex')` 小写 40 hex，取前 16 位）：必须与 JS **逐字节一致**，否则同一缓存目录下 Rust/JS 找不到彼此 sidecar。

- `platformKey = [...platforms].sort().join('+')`（JS 默认 `Array.sort` 按 UTF-16 码点；平台名均为小写 ASCII，照 `fourmeme+flap` 排序后为 `flap+fourmeme`）。
- token-meta：hash 输入 `${scopeKey}|${platformKey}`。
- graduation：`addrDigest = sha1Hex([...tokenMeta.keys()].slice().sort().join(','))`；hash 输入 `${scopeKey}|${platformKey}|${startTimeFilter}|${endTimeFilter}|${addrDigest}`（**JS 模板字符串插值**：`null` → `"null"`；数字 → 十进制最短串，如 `1791590400000`）。
- Node 实测样例（**统一 2026-10-10~2026-10-12 UTC 输入**：`start=1791590400000`、`end=1791763200000`，对应 scope `win-20261010t000000000z_20261012t000000000z`；platform `fourmeme`+`flap`，地址 `['0xAAA','0xBBB']`）：
  - `platformKey='flap+fourmeme'`
  - `token-meta` 哈希输入 `win-20261010t000000000z_20261012t000000000z|flap+fourmeme` → 文件名 `token-meta-86b9d44ec6a0ec86.json`
  - `addrDigest='dcc44f3ffe393d112893f9d63586827cd70d5fb4'`
  - graduation 哈希输入 `win-20261010t000000000z_20261012t000000000z|flap+fourmeme|1791590400000|1791763200000|dcc44f3ffe393d112893f9d63586827cd70d5fb4` → 文件名 `graduation-2e6d2ca24219e4a6.json`
  - 缺省窗口（`null`）输入片段为 `...|flap+fourmeme|null|null|dcc44f...`
  - 校正说明（QA 复验）：旧版样例误用 2025 毫秒值 `1760054400000`/`1760227200000` 配 2026 scope，得出错误 `9304c1d9b70f6114`；统一 2026 输入后 graduation 文件名应为 `2e6d2ca24219e4a6`（本版已更正，fixture/单测以本值为准）。

### 2.2 磁盘格式契约（JS 现有缓存兼容性 / 字节级）

#### 2.2.1 base 文件 `<platform>.jsonl.gz`

- 容器：单个 RFC1952 gzip member（无 filename/comment 字段）。**真实存量样本**（`data/tick-cache/backtest/case-b052ea7e-7659-4600-967a-a69faa899e63/flap.jsonl.gz`，2026-11-28 写入）读测：
  - 文件大小 `2,994,727` 字节；解压后 `16,264,477` 字节（26,992 行，每行以 `\n` 结尾 → 26,992 个 `\n`，`split('\n')` 得 26,993 段且末段为空）
  - 前 10 字节头（hex）：`1f8b0800000000000013`（`ID1=0x1f ID2=0x8b CM=0x08 FLG=0x00 MTIME=0 XFL=0x00 OS=0x13`）
  - 尾 8 字节（hex）：`7340f32b1d2df800` = CRC32 LE `0x2bf34073`（`zlib.crc32(uncompressed)=0x2bf34073`）+ ISIZE LE `16264477`（= 解压字节数）
  - meta 内容（逐字）：`{"version":1,"maxId":1391194,"rows":26992,"gzipBytes":2994727,"savedAt":"2026-11-28T01:06:22.423Z","tokenCount":66,"columnsTag":"id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform, quote_token","baseMaxId":1391194,"baseRows":26992,"deltaRows":0}`
  - 文件 sha256：`c5c915e1c999a1595c84c442ba8717fe9d64f96f1236a3e6267b443d37ce1276`；meta sha256：`eb40b3f949ded9ad9a9b88344335a292a8ffe222d51d645d8540fea049b8d90a`；**解压 payload sha256：`63ce944ff1e034d6c2146336ff0dc8f6e9ebaba42ea8be1991c9ff00a0e7caef`（16,264,477 字节，B1 逐字节验收锚）**
- 首行（真实样本，615 字节含 `\n`）：`{"id":1320765,"token_address":"0xb6a4ee76fc04fdeae4f550fcb6cfb92ef5237777","trade_type":"buy","trader_address":"0x162eb2b988573ad43e89bbbbf0c025e3b09df503","sender_address":"0x162eb2b988573ad43e89bbbbf0c025e3b09df503","price_bnb":5.612148472697304e-9,"price_usd":0.0000044013061271390045,"bnb_amount":0.6152581620847319,"token_amount":121972173.46331687,"block_number":125626963,"block_time":"2026-10-04T06:18:12+00:00","tx_hash":"0xeeffa22f321caff7dd9dfbeb2ca8f16ef6bb6d4dde9683480f410836f2c4e895","log_index":106,"price_outlier":false,"platform":"flap","quote_token":"0x20d6015660b3fe52e6690a889b5c51f69902ce0e"}`
- 解压 payload 契约：
  1. UTF-8、无 BOM、无空行（JS 写路径逐行 `JSON.stringify(row) + '\n'`；`JSON.stringify` 字符串不可能含裸换行，故一行恰一 JSON 对象；最后一行也带 `\n`）。
  2. 行序严格按 `id` 数值升序（`rows.sort((a,b)=>a.id-b.id)`；测试与真实样本均验证 `rows[i].id` 严格递增）。
  3. 行 = Supabase 返回的原始 DB 行**原样**（不增删字段、不改值类型）。真实样本字段与类型：`id` number(int)、`token_address` string(小写 hex)、`trade_type` string(`buy`/`sell`)、`trader_address` string、`sender_address` string|null、`price_bnb` number、`price_usd` number|null、`bnb_amount` number、`token_amount` number、`block_number` number、`block_time` string（Postgres 风格 `2026-10-04T06:18:12+00:00`；亦可能是 `...Z`）、`tx_hash` string、`log_index` number、`price_outlier` boolean、`platform` string、`quote_token` string|null。**注意**：缓存不强制 numeric 列是字符串——真实 DB 行里 `price_bnb` 已是 JSON number；单测合成行可能给字符串（`"1.25e-8"`）；消费侧 `BacktestEngine._loadWssTicks` 才 `Number(row.price_bnb)`。因此缓存层必须**原样保存值类型**，不得强制转字符串/数字。
  4. **键序与数字/值文本字节（B1 修订，Lead 2026-12-24 裁定）**：JS 写侧保留输入对象键序与 `JSON.stringify` 的紧凑文本（真实样本顺序如上；对象键序 = DB/输入行原序）。缓存行（及 sidecar）的**解压后 payload 字节必须与 JS `JSON.stringify` 输出一致**，逐字节验收冻结到 fixture（见 §2.11）。硬规则：
     - **Rust 读取已落盘缓存文件（base/delta/sidecar）的原始行文本可 RawValue 原样透传，不得重序列化**：用 `serde_json::value::RawValue`/原始行字节或等价「原始 token 保留」表示；禁止 `from_str::<serde_json::Value>` 再 `to_string`（QA 实测 `serde_json 1.0.157`：`0.0000044013061271390045` → `4.4013061271390045e-6`、`1.0` → `1.0`、`-0.0` → `-0.0`、`1e20` → `1e+20`，与 JS 字节不一致）。从磁盘既有 base/delta 读出后返回/STALE 追加/compaction 合并/重写时，旧行必须保留**原文件中的行 JSON 文本**（逐字节不变）；frozen 读同样透传。**范围限定（QA §8.3.1）**：仅「已落盘缓存文件里的行文本」可原样透传；**从 PostgREST/DB 新拉取的行即使 HTTP 响应是原始 JSON 文本，也必须先解码为值，再按下述 JS `JSON.stringify` 兼容规则重写——不得透传 DB 侧数字文本**（PostgreSQL 可能输出 `4.4013061271390045e-06`、不同 scale/尾零等，与 JS `JSON.stringify` 不等；例：DB 文本 `4.4013061271390045e-06` 必须先解码，JS 写出应为 `0.0000044013061271390045`）。引擎消费仍按字段取语义值（`Number(row.price_bnb)` 等），但缓存层/对拍层不得改写已落盘行的原始文本。
     - **Rust 新写缓存（MISS/STALE 增量/compaction 的新行）必须与 JS `JSON.stringify` 逐字节兼容**：紧凑无空格、`:`/`,` 分隔；字符串转义按 JS `JSON.stringify`（引号/反斜杠/控制字符 `\n\t\r\b\f\uXXXX`，**`\uXXXX` 的 hex 为小写**，如 `\u001f`/`\u000b`/`\u0001`；非 ASCII/CJK/emoji/U+2028/U+2029 原样输出——Node 实测 `JSON.stringify({u2028:'\u2028'})` 输出字面字符，`ctrl '\u0001'` 输出 `\u0001`）；**数字格式化必须与 JS Number→String 的 JSON 规则一致**：`-0` → `0`；有限整数/整值浮点不带 `.0`（`1.0`→`1`、`100.0`→`100`）；十进制阈值 `1e-6 <= |x| < 1e21` 用十进制（`1e20` → `100000000000000000000`、`0.0000044013061271390045` → `0.0000044013061271390045`、`0.000001` → `0.000001`）；阈值外短指数且指数无前导零、正指数带 `+`（`1e21`→`1e+21`、`1e-7`→`1e-7`、`5.612148472697304e-9` 保持不变）；`NaN`/`±Infinity` 按 JS JSON 输出 `null`（合法 DB 行不应出现，fixture 无需但保留规则）。Node 实测样例：`JSON.stringify({a:1.0,b:1e+21,c:-0.0,d:1e-7,price_bnb:5.612148472697304e-9,price_usd:0.0000044013061271390045})` → `{"a":1,"b":1e+21,"c":0,"d":1e-7,"price_bnb":5.612148472697304e-9,"price_usd":0.0000044013061271390045}`；parse→stringify 对真实样本前三行逐字节稳定（`true`）。**实现口径**：读取既有文件用 RawValue 透传；从 DB 新拉取的行先解码为值与类型，再用 JS 兼容序列化器写新行/新 sidecar/新 delta；compaction 重写时旧（缓存原行）保留原文本、新（增量）按 JS 兼容规则序列化；不得直接 `serde_json::to_string(Value)`。由 `< 1e-6 / 1e20 / 1e21 / -0 / 1.0 / 1e-7 / 0.0000044013061271390045 / \u001f` 与 PostgREST 输入 `4.4013061271390045e-06` 规范化 fixture 锁定。同一规则适用于 `token-meta`/`graduation` sidecar 的数值与字符串（`createdAtSec`、`totalSupply`、`launchPriceBnb`、`tsMs`、`fundsBnb` 等；sidecar 由值构造，全部按 JS 兼容规则序列化）。
     - 若输入行来自数据库驱动而非原始 JSON 文本，DB 驱动解码后构造的行值必须按上述 JS 兼容规则序列化；`id` 整数不得输出为 `1.0`/指数；**不得把 DB 原始数字文本直接拼入 JSON**（如 PostgreSQL `e-06`）。
- 压缩字节可移植性声明（TC-OQ-1 已按 Lead 裁定闭合）：**deflate 压缩流不要求跨实现字节一致**（Node zlib 1.3.0.1-motley level 6 vs Rust 压缩器可不同），**但解压后 payload 字节必须逐字节一致**，且 meta 语义与 `gzipBytes`（= 实际写入的压缩文件 size）自洽。Node 23.4.0 实测（JS oracle 期望，写侧不强制）：
  - 空 payload gzip 恰 20 字节：`1f8b080000000000001303000000000000000000`
  - payload `{"a":1}\n` 的 gzip 恰 28 字节：`1f8b0800000000000013ab564a54b232ace5020046a3e87408000000`
  - 空 base 文件 JS 侧 meta `gzipBytes=20`；Rust 写空 base 只要求 Node `gunzip` 可解、解压 0 字节、CRC/ISIZE 合法、`meta.gzipBytes` 等于 Rust 实际文件 size（可 ≠20）。
  - 结论：「与 JS 现有磁盘缓存完全兼容」的**可执行定义**为：① 容器是 Node `zlib.gunzipSync`/`createGunzip` 可解且 CRC/ISIZE 校验通过的 gzip（Rust 读侧也必须校验 CRC/ISIZE 并把截断/坏流当错误，不得静默当 EOF）；② 解压 payload 字节**逐字节满足上述 JSONL + JS 序列化契约**（真实样本解压 sha256 与 JS 写出的等价输入逐字节一致）；③ meta 语义与 `gzipBytes === 实际 base 文件 size`；④ 既有 JS 写出的缓存文件（如上述样本）Rust 能直接读且**原样透传行文本/值**、frozen 不重写不改 mtime；⑤ Rust 写出的文件 JS 能直接读（含 FRESH/STALE/frozen）且 JS 重新写出同一输入的 payload 与 Rust 逐字节一致（压缩字节本身除外）。
- 一个样本冻结断言（B1）：fixture 存该 2.99MB 样本或截取/登记 182 路径（`fixture-index.json`）；断言 Rust 读入 26992 行、**解压 payload sha256 = `63ce944ff1e034d6c2146336ff0dc8f6e9ebaba42ea8be1991c9ff00a0e7caef`（逐字节一致）**、原始行文本透传；若 Rust 对该输入触发 compaction 重写，解压 payload sha256 必须保持同值；frozen/FRESH 返回行保持原始 JSON 文本；Rust 新写同一输入行的 base/delta payload 与 JS `JSON.stringify` 产出逐字节相同（详见 `bt.tick_cache.json_serialization`）。

#### 2.2.2 delta 侧车 `<platform>.delta.jsonl`

- 明文 UTF-8 JSON Lines（不压缩）；每行 `JSON.stringify(row)`；非空时 `parts.join('\n') + '\n'`（每行含行尾 `\n`，无空行）；0 行时写空文件（0 字节）。
- 行序严格按 `id` 数值升序；不变量：**全部 delta 行 `id > meta.baseMaxId`**；`base(id 升序) ++ delta(id 升序) = 全局 id 升序`。该不变量由 `fetchRows(meta.maxId)` 的契约保证，**写路径不显式校验 `id > baseMaxId`**（只校验有限数/≤MAX_SAFE_INTEGER）。
- Node 实测（2 行增量，合成行）：delta 文件 810 字节，内容即两行 JSON + 各 `\n`；meta 追加 `deltaRows:2, deltaBytes:810`。

#### 2.2.3 meta `<platform>.meta.json`

紧凑 JSON（`JSON.stringify(m)`，无尾换行/无缩进）。字段写路径与读侧校验：

| 字段 | 类型 | 写路径来源 | `_readMeta` 校验 | 说明 |
|---|---|---|---|---|
| `version` | number | 恒 `1` | `!== CACHE_VERSION` → null | |
| `maxId` | number | 最大行 id（空 0） | `Number.isFinite` 必须真（字符串不接受） | 探针锚 `probeMaxId(meta.maxId)` |
| `rows` | number | 总行数 | `Number.isFinite` | 是否等于 baseRows+deltaRows 只在 delta 字段在场时校验 |
| `gzipBytes` | number | base 文件 `statSync().size`（tmp rename 前取） | 一致性校验 `meta.gzipBytes === fs.statSync(dataPath).size`（严格 `===`） | crash 窗口检测核心 |
| `savedAt` | string | `new Date().toISOString()`（墙钟，毫秒 3 位 + `Z`） | 不校验 | 非确定性字段，对拍应排除 |
| `tokenCount` | number\|null | `Array.isArray(addresses) ? addresses.length : null` | 不校验 | 仅诊断（不从缓存过滤 token） |
| `columnsTag` | string\|null | `columnsTag || null` | 若调用方传 `columnsTag`（`!= null`），要求严格 `===`；否则不校验 | 引擎传 `TICK_SELECT_COLUMNS`（含空格分隔） |
| `baseMaxId` | number | `_writeSorted` 写 `maxId`；delta 追加沿用旧值 | 见下 | v1 旧 meta 可缺省 |
| `baseRows` | number | `_writeSorted` 写行数；delta 追加沿用旧值 | 见下 | v1 旧 meta 可缺省 |
| `deltaRows` | number | `_writeSorted` 写 `0`；delta 追加写 `deltaBatch.length` | 见下 | v1 旧 meta 可缺省 |
| `deltaBytes` | number | **仅** delta 侧车路径写（`statSync(deltaPath).size`） | 不校验 | `_writeSorted` 写出的 meta **无此键** |

`_readMeta` 规则（逐分支）：

1. `JSON.parse(fs.readFileSync(metaPath,'utf8'))` 任何异常 → 返回 `null`（含 ENOENT、坏 JSON）。
2. `!m || m.version !== 1` → null；`!Number.isFinite(m.maxId) || !Number.isFinite(m.rows)` → null；`columnsTag != null && m.columnsTag !== columnsTag` → null。
3. `hasDeltaFields = m.baseMaxId != null || m.baseRows != null || m.deltaRows != null`。
   - 三个都缺（v1 旧 meta）→ 读侧补默认 `baseMaxId=m.maxId; baseRows=m.rows; deltaRows=0`，**不强制重建**、不判损坏。
   - 任一在场 → **三个都必须** `Number.isFinite(v) && v >= 0`；且 `m.baseRows + m.deltaRows === m.rows`；否则返回 null（调用方按失配 drop + MISS）。
4. 返回 `m`（就地补默认后）。

`columnsTag` 单一来源（读自 `BacktestEngine.js` L76）：
`'id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform, quote_token'`
（样本 meta 逐字一致。任一列增删/改序/空格变化都会让旧缓存判废重拉。）

#### 2.2.4 窗口 token 元数据 sidecar（`token-meta-*.json`）——含正常模式推导规则（B3/B11）

- 适用条件：**仅时间范围通道**，`_canUseMetaSidecar = !!(_tickCache && _tickCacheScopeKey && !_sourceExperimentId && !_caseCollectionId)`；源实验通道与 Case 通道**不写不读** token-meta sidecar（frozen 下它们的 token 元数据仍查 DB）。文件名/哈希见 §2.1：`token-meta-<sha1(`${scopeKey}|${platformKey}`).slice(0,16)>.json`。
- 文件根：`<cacheDir>/<scopeKey>/`；写入经 `writeMetaJson`（tmp+rename）；正常模式写失败只 WARN `窗口 token 元数据 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: ${e.message}`，不阻断装载。

**A. 正常模式推导规则（`_loadTokenMetadataFromEvents` 正常分支，B11 补全）**

1. 通道分支（`_loadTokenMetadata`）：仅当 `sourceExperimentId` 与 `caseCollectionId` 均无才走本函数（引擎启动已校验 `startTime+endTime` 有限且 `start < end`；`_startTimeFilter/_endTimeFilter` 为毫秒数）。
2. 每平台并行：`Promise.all(this._platforms.map(p => loadPlatform(p)))`；`loadPlatform(platform)` 返回 `{platform, collected}`。**平台间并行，但结果按 `_platforms` 原序归并**（entries/platformCounts/日志序按 `_platforms`）。
3. `collected = new Map()`；`absorb(rows)`：逐行 `prev = collected.get(row.token_address)`；若 `!prev || new Date(row.block_time).getTime() < new Date(prev.block_time).getTime()` → `collected.set(row.token_address, row)`；否则不动。
   - **Map 键序 = 首次遇到该 token_address 的查询返回/absorb 顺序**；后续行更早 `block_time` 仅**替换 value**，`Map.set` 不改变已有键插入位置（**不是按最早 block_time 重排**）；`block_time` 相等保留先 absorb 的行。
4. 窗口查询（`fetchWindowOnce(startMs,endMs)`）：
   `wss_events.select('id, token_address, platform, payload, block_time', {count:'exact'})`
   `.eq('kind','token_create').eq('platform',platform)`
   `.gte('block_time', new Date(startMs).toISOString())`
   `.lte('block_time', new Date(endMs).toISOString())`
   `.limit(1000)`（`EVENT_PAGE_LIMIT=1000`；**闭区间** `[startMs,endMs]`；**禁止 ORDER BY**）。
   - 重试语义：**最多尝试 3 次**（`PAGE_ATTEMPTS=3`：`for attempt=1..3`，仅 `attempt < 3` 时 `sleep(1000)` → 1 初试 + 2 重试、共 3 次请求、2 次 sleep）；第 3 次仍 error → throw `读取窗口 token_create 事件失败（${platform} ${new Date(startMs).toISOString()}~${new Date(endMs).toISOString()}，连续 3 次）: ${err.message}`。
5. 平台内窗口二分递归（`loadWindow(startMs,endMs)`，经 `runLimited` 限制**每平台最多 2 并发**；两平台并行 → 全局最多 4 并发；左右分支 `Promise.all`）：
   - `runLimited`：`_active < 2` 立即执行，否则入队等待前一个 settle 后执行；拒绝/完成都释放槽位。
   - `res.count == null` → throw `wss_events token_create count 形状异常（null）: platform=${platform}`。
   - `count === 0` → return（不 absorb）。
   - `count <= 1000`：`data.length !== count` → throw `窗口 token_create 对账失配（无序页 ${data.length} ≠ count ${res.count}）: platform=${platform} ${startISO}~${endISO}`；相等 → `absorb(data)`（按 `data` 返回序）。
   - `count > 1000`：若 `endMs - startMs < 1000`（严格 `<`）→ throw `窗口二分到 ≤1s 仍 ${res.count} 行 > 页上限（数据形状异常，宁拒不漏）: platform=${platform} ${startISO}~${endISO}`；否则 `mid = Math.floor((startMs + endMs)/2)` → `Promise.all([loadWindow(startMs, mid), loadWindow(mid + 1, endMs)])`（左 `[s,mid]` / 右 `[mid+1,e]`，ms 整数分割无重无漏）。
   - 根调用 `await loadWindow(this._startTimeFilter, this._endTimeFilter)`。
   - 注意：左右并发分支 absorb 的先后取决于 DB 响应时序；同一 token 若在两分支都有行且 `block_time` 相等，最终保留哪一行及 `collected` 首次插入序可能依赖时序（fixture 应避免跨分支重复 token，或固定响应序）。
6. 九键 meta 映射（`tokenMetaFromCreatePayload(row.platform, row.payload, row.block_time)`，实现归 M2-T1 / `src/trading-engine/core/token-create-meta.js`；本 spec 固定 sidecar 推导所需输出）：
   - `plat = row.platform || 'fourmeme'`（调用传 `row.platform`；**不是**循环变量 platform，但查询已 eq 同值）；`p = row.payload || {}`。
   - `totalSupply`：`Number(p.totalSupply) || 0`；若 `plat === 'flap'` → `FLAP_TOTAL_SUPPLY`；`plat === 'gang'` → `GANG_TOTAL_SUPPLY`（两常量从 collector 模块 lazy require，当前均 `1e9`；M2 要求下沉为纯常量/注入，不得拖 collector 进核心 crate）。
   - 返回对象**键序固定为九键**：`symbol: p.symbol || ''`, `name: p.name || ''`, `platform: plat`, `createdAtSec: blockTime ? new Date(blockTime).getTime() / 1000 : null`, `totalSupply`, `creator: p.creator || null`, `graduationThresholdBnb: Number(p.gradAmtBnb) > 0 ? Number(p.gradAmtBnb) : null`, `createTxHash: p.txHash || null`, `launchPriceBnb: (typeof p.launchPriceBnb === 'number' && p.launchPriceBnb > 0) ? p.launchPriceBnb : null`。
   - 边界：`gradAmtBnb` 为字符串数字时经 `Number` 接受（`'20'→20`）；`launchPriceBnb` 只认 `typeof === 'number'`（字符串 `'1e-8'` → `null`）；`gradAmtBnb=0/NaN/负` → `null`；`blockTime` 缺失 → `createdAtSec=null`；非法时间串 → `new Date(...).getTime()/1000 = NaN`（内存中为 NaN，sidecar `JSON.stringify` 输出 `null`）；窗口通道**没有** `blockTimeMs`/`blockTimeIso` 缺失 fail-loud（`blockTimeIso` 形状防线属 Case 通道 `_loadTokenMetadataFromCaseSet`，见 companion §3.1.c）。
7. 归并：按 `results`（`_platforms` 序）逐平台：`_platformCounts[platform] = collected.size`；对 `collected` 按 Map 插入序遍历：`_meta = tokenMetaFromCreatePayload(row.platform, row.payload, row.block_time)`；`this._tokenMeta.set(address, _meta)`（同地址跨平台后者覆盖，但 `entries` 保留每平台各自条目）；`_entries.push([address, _meta])`；log `时间范围通道 token 集 (${platform}): 窗口 token_create ${collected.size} 票`。
8. 写入形状（对象字面量键序）：`{version:1, scopeKey, platformKey, startMs, endMs, savedAt: new Date().toISOString(), platformCounts, entries}`：
   - `platformKey = this._platforms.slice().sort().join('+')`；
   - `startMs/endMs = this._startTimeFilter/this._endTimeFilter`（毫秒数或 null）；
   - `platformCounts`：先每平台 `collected.size`，再对 `_platforms` 中缺键补 `0`（**键序 = `_platforms` 序**，`JSON.stringify` 保序）；
   - `entries = [[address, metaObj], ...]`（平台块按 `_platforms` 序；平台内按 Map 首次插入序；**不是按最早 block_time 排序**）。该顺序也是 frozen 读回 `_tokenMeta` 的写入序（**对拍冻结**）。
   - 数字/字符串序列化遵守 §2.2.1 B1 规则（sidecar 解压/原文逐字节对拍）。
9. 空窗口：`_tokenMeta.size === 0` → warn `窗口内无 token_create 事件（${startISO} ~ ${endISO}）——空 token 集合法形状，回放将零信号`（合法，不 throw）；仍会写空 sidecar（`entries:[]`，`platformCounts` 全 0）。
10. 写入后回到 `_loadTokenMetadata` 汇合点，应用 `_tokenAddressFilter` 裁剪 `_tokenMeta`（sidecar 本身保存裁剪前的窗口全集；frozen 亦同，读取后再裁剪）。

**B. frozen 读校验（`_frozenTickCache === true && _canUseMetaSidecar`，任一不符 throw fail-loud，不删文件）**

- `readMetaJson(scopeKey, file)` 返回 null → `frozen 只读模式缺少窗口 token 元数据快照（${scopeKey}/${file}）——请先用正常模式（不设 BACKTEST_TICK_CACHE_FROZEN）跑一次预热缓存`。
- JSON 损坏 → `readMetaJson` 抛 `装载元数据缓存损坏（${path}）: ...`。
- 形状：`version !== 1` ∨ `scopeKey !== tickCacheScopeKey` ∨ `platformKey !== _metaPlatformKey` ∨ `startMs !== _startTimeFilter` ∨ `endMs !== _endTimeFilter` ∨ `!Array.isArray(entries)` ∨ `!platformCounts || typeof platformCounts !== 'object'` → `窗口 token 元数据快照形状不符（${scopeKey}/${file}）：清掉该 sidecar 后用正常模式重跑预热`。
- 对 `_platforms` 每平台 `typeof platformCounts[p] !== 'number'` → `窗口 token 元数据快照缺平台计数 ${p}（${scopeKey}/${file}）`。
- 每条 entry 校验（**B3 修正**）：`!Array.isArray(entry) || entry.length !== 2 || !entry[1] || typeof entry[1] !== 'object'` → `窗口 token 元数据快照条目形状不符（${scopeKey}/${file}）`。**不校验 `entry[0]` 类型**（可为 number/null/object 等任意 JSON 值；JS 直接 `_tokenMeta.set(entry[0], entry[1])` 作 Map 键；Rust 若用 `String` 键会引入分歧——请求形状须支持原始 JSON 值或按 JS 键等价处理，见 §2.13 OQ）。
- 通过后**严格按文件 entry 序** `this._tokenMeta.set(entry[0], entry[1])`（重复键后覆盖但保留首次插入序）。
- 通过后逐平台 log `时间范围通道 token 集 (${p}): 窗口 token_create ${platformCounts[p]} 票`；log `🧊 token 元数据 frozen 快照命中: ${entries.length} 票（${file}，零 DB 查询；savedAt=${savedAt || '?'}）`；空集再打个 warn（同正常模式）；**不调用任何 DB**。

#### 2.2.5 graduation 事件 sidecar（`graduation-*.json`）——含正常模式推导规则（B11）

- 适用条件：`_canUseGradSidecar = !!(this._tickCache && this._tickCacheScopeKey)` → **窗口通道与 Case 通道**有 sidecar；**源实验通道 `_tickCacheScopeKey === null` → 无 graduation sidecar**（即便缓存目录存在，frozen 该通道不读 sidecar，仍查 DB）。文件名/哈希见 §2.1（`addrDigest = sha1Hex([...tokenMeta.keys()].slice().sort().join(','))`；hash 输入含 `scopeKey|platformKey|startTimeFilter|endTimeFilter|addrDigest`）。文件写 `writeMetaJson`；正常模式写失败 WARN `graduation 事件 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: ${e.message}`，不阻断。

**A. 正常模式推导规则（`_loadGraduationEvents` 非 frozen 分支，B11 补全）**

1. `addresses = [...this._tokenMeta.keys()]`（当前 Map 插入序）；`_gradPlatformKey = (this._platforms || []).slice().sort().join('+')`；`_gradAddrDigest = sha1Hex(addresses.slice().sort().join(','))`（默认 `Array.sort` 码点序）。
2. 查询按 50 一批（`BATCH=50`，避免 `.in` URL 超 8KB）：`batches = [addresses.slice(i,i+50)...]`；批间并发 `_mapPool(batches, LOAD_POOL_CONCURRENCY=5, fetchGradBatch)`（结果按批输入序返回）。
3. 单批查询（`fetchGradBatch(batch)`）：
   - 表源：`supabase.from(this._caseCollectionId ? 'case_events' : 'wss_events')`；`.select('token_address, payload, block_time')`；若 `_caseCollectionId` 则先 `.eq('collection_id', this._caseCollectionId)`（**supabase-js filter 必须在 select 之后**）；
   - 再 `.eq('kind','graduation').in('token_address', batch)`（无 `.order`、无 `platform`/窗口过滤；窗口在内存过滤）；
   - 重试语义：**最多尝试 3 次**（`PAGE_ATTEMPTS=3`：`attempt=1..3`，仅 `attempt<3` sleep 1000ms → 1 初试 + 2 重试、共 3 次请求）；第 3 次仍 error → throw `读取 wss_events graduation 失败（连续 3 次）: ${error.message}`（**Case 通道也用这条硬编码 `wss_events` 文案**）；成功返回 `res.data`（`data || []`）。
4. 逐行转换（`batchRows` 按批序、批内按返回行序）：
   - `payload = row.payload || {}`；
   - `tsMs = Number(payload.blockTimeMs) || (row.block_time ? new Date(row.block_time).getTime() : 0)`（`blockTimeMs` 为 0/NaN/缺失时回落 `block_time` 解析；两者皆无效得 0/NaN）；
   - `if (!tsMs)`（0/NaN/undefined）→ WARN `graduation 事件缺时间锚，跳过 | ${row.token_address}` 并 continue（**跳过，不 fail**）；
   - 窗口过滤（闭区间）：`if (_startTimeFilter && tsMs < _startTimeFilter) continue; if (_endTimeFilter && tsMs > _endTimeFilter) continue;`（恰等边界保留）；
   - push `{token: row.token_address, tsMs, fundsBnb: Number(payload.fundsBnb) || null, quoteToken: payload.quoteToken ?? null}`；`total++`。
     - `fundsBnb`：`Number(payload.fundsBnb) || null` → `0`/`NaN`/缺失/空串 → `null`；正数保留；负数保留（truthy）。
     - `quoteToken`：`payload.quoteToken ?? null` → `null`/`undefined` → `null`；其它值（含 `''`/`0`/字符串）原样。
5. 全部批完成后 `this._graduationEvents.sort((a, b) => a.tsMs - b.tsMs)`（JS 稳定排序：同 `tsMs` 保持批/行吸收序）；`total` 仅统计通过过滤并 push 的事件数。
6. 写入形状（键序）：`{version:1, scopeKey: _tickCacheScopeKey, platformKey: _gradPlatformKey, startMs: _startTimeFilter, endMs: _endTimeFilter, addrDigest: _gradAddrDigest, savedAt: new Date().toISOString(), events: _graduationEvents}`；`events` 元素键序 `{token, tsMs, fundsBnb, quoteToken}`（B1 序列化规则适用）。
7. 日志 `🎓 graduation 事件装载: ${total} 个（token 集合 ${addresses.length}，窗口内）`；frozen 分支日志要求含 `；frozen 快照，零 DB 查询`（见下）。
8. 失败语义：任一批 3 次尝试耗尽 throw → `_mapPool` 等在飞 settle 后 rethrow 首错 → 整个 `_loadGraduationEvents` 抛错（不写 sidecar，引擎装载失败）。

**B. frozen 读校验（`_frozenTickCache === true && _canUseGradSidecar`）**

- 缺失 → `frozen 只读模式缺少 graduation 事件快照（${scopeKey}/${file}）——请先用正常模式（不设 BACKTEST_TICK_CACHE_FROZEN）跑一次预热缓存`（token 集不同 → addrDigest 不同 → 文件名不同 → 同样走缺失文案，单测 C6）。
- 形状：`version !== 1` ∨ `addrDigest !== _gradAddrDigest` ∨ `startMs !== _startTimeFilter` ∨ `endMs !== _endTimeFilter` ∨ `platformKey !== _gradPlatformKey` ∨ `!Array.isArray(events)` → `graduation 事件快照形状不符（${scopeKey}/${file}）——清掉该 sidecar 后用正常模式重跑预热`。
- **quirk（与 JS 保持一致，勿顺手补严）**：graduation frozen 校验**不校验 `scopeKey`**（文件名已含 scope hash；token-meta 校验 scopeKey，graduation 不校验）。
- 每条事件：`!ev || typeof ev.token !== 'string' || !Number.isFinite(ev.tsMs)` → `graduation 事件快照条目形状不符（${scopeKey}/${file}）`。
- 读回：`this._graduationEvents.push({token: ev.token, tsMs: ev.tsMs, fundsBnb: ev.fundsBnb ?? null, quoteToken: ev.quoteToken ?? null})`（逐条按文件序），然后 `this._graduationEvents.sort((a,b)=>a.tsMs-b.tsMs)`（稳定）；log `🎓 graduation 事件装载: ${this._graduationEvents.length} 个（token 集合 ${addresses.length}，窗口内；frozen 快照，零 DB 查询）`；**不调用 DB**。

#### 2.2.6 通用 JSON sidecar 原语 `readMetaJson` / `writeMetaJson`

- `readMetaJson(scope, filename)`：路径 `<cacheDir>/<scope>/<filename>`；读文件异常：`e.code === 'ENOENT'` → 返回 `null`；其它读错误 throw；`JSON.parse` 失败 → `throw new Error('装载元数据缓存损坏（'+p+'）: '+e.message)`。
- `writeMetaJson(scope, filename, obj)`：确保目录；tmp=`<final>.<pid>.tmp`；`writeFileSync(tmp, JSON.stringify(obj))`；`renameSync(tmp, final)`；失败 `rmSync(tmp,{force:true})` 后 rethrow；成功返回 finalPath。无 fsync。

### 2.3 状态机：`getOrFetch(d)` 全分支

入参校验（先于任何 I/O）：

1. `!d || typeof d !== 'object'` → throw `BacktestTickCache.getOrFetch: 参数必传`
2. `!sourceExperimentId || !platform` → throw `BacktestTickCache.getOrFetch: sourceExperimentId/platform 必传`
3. `typeof fetchRows !== 'function' || typeof probeMaxId !== 'function' || typeof anchorExists !== 'function'` → throw `BacktestTickCache.getOrFetch: fetchRows/probeMaxId/anchorExists 必传`
4. `d.frozen === true && d.forceRefresh === true` → throw `BacktestTickCache.getOrFetch: frozen 与 forceRefresh 互斥（只读冻结模式不能重建缓存）`
5. 进程内去重：`key = `${sourceExperimentId}::${platform}``；若 `_pendingWrites.has(key)` 直接返回已有 Promise（**同 key 不同参数也复用**，返回同一结果对象引用）；否则 `_getOrFetchInner(d).finally(()=>_pendingWrites.delete(key))` 并登记。

`_getOrFetchInner` 分支（按执行顺序）：

**① 一致性校验**（`meta = _readMeta(metaPath, columnsTag)`；`dataExists = existsSync(dataPath)`；`sizeOk = dataExists && meta && meta.gzipBytes === statSync(dataPath).size`；`deltaOk = !(meta && meta.deltaRows > 0) || existsSync(deltaPath)`）：

- 任一不满足（`!dataExists || !meta || !sizeOk || !deltaOk`）：
  - `frozen === true` → throw `frozen tick cache 不可用（${platform}: data=${dataExists}, meta=${!!meta}, sizeOk=${sizeOk}, deltaOk=${deltaOk}）——只读冻结模式不重建缓存，请先用正常模式跑一次预热`。**不删文件、不建目录、不调 probe/fetch/anchor**。
  - 否则若 `dataExists || meta`（有残留）→ log `info` `${platform}: 缓存失配（data=..., meta=..., sizeOk=..., deltaOk=...）→ 删除全量重拉`；`_dropCache(data,meta,delta)`（逐个 `rmSync(force)` 忽略错误）→ `_miss`。
  - 否则（全新空目录）→ 直接 `_miss`（不 drop、不打失配日志）。
- `forceRefresh === true`（通过一致性校验后）→ `_dropCache` → `_miss`（即使本无文件也走）。

**② frozen 只读快照**（`frozen === true`，已在 ① 通过一致性）：

- `await _readBaseAndDelta(dataPath, deltaPath, meta.deltaRows)`；任何异常（含 delta 行数不足、gzip/JSON 损坏）→ throw `frozen tick cache 读取失败（${platform}: ${e.message}）——缓存文件损坏；清掉该目录后用正常模式重拉`。
- `base.length !== meta.baseRows` → throw `frozen tick cache base 行数不符（${platform}: 实际 ${base.length} ≠ meta.baseRows ${meta.baseRows}）`
- `rows = base`；逐行 `push` delta（**禁 spread**）；`rows.length !== meta.rows` → throw `frozen tick cache 总行数不符（${platform}: 实际 ${rows.length} ≠ meta.rows ${meta.rows}）`
- log `info` `${platform}: frozen → ${rows.length} 行 / maxId=${meta.maxId} / ${秒.1位}s（只读快照，零探针/零拉取${meta.deltaRows ? `，含 delta ${meta.deltaRows} 行` : ''}）`
- 返回 `{rows, source:'frozen'}`。**全程零 probe/fetch/anchor、零文件写/删、不改 mtime**。

**③ 正常路径 — 投机读（P15）**：

- `baseRead = _readBaseAndDelta(dataPath, deltaPath, meta.deltaRows)` **立即发起**（不 await），并附 `.catch(()=>{})` 防未 await 分支 unhandledRejection（bypass/MISS/回缩）。
- 随后 `probeMax = await probeMaxId(meta.maxId)`（探针形状：`_probeIncrementalTickId`，见 §2.4）：
  - 抛异常 → log `warn` `${platform}: 锚定探针失败(${e.message}) → 绕过缓存直拉（缓存原状）`；`rows = await fetchRows(0)`；返回 `{rows, source:'bypass'}`（**完全不读写/不删缓存文件**；baseRead 被丢弃但已挂 catch）。
- `probeMax == null`（JS `== null`：仅 `null`/`undefined`；`NaN`/`0` 不算 miss）分支：
  - 若 `meta.maxId === 0 && meta.rows === 0` → 直接返回 `{rows: [], source:'fresh'}`（**不 await baseRead、不校验锚行、不打日志**；空集形态）。
  - 否则 `alive = await anchorExists(meta.maxId)`（`_anchorRowExists`）：
    - 抛异常 → log `warn` `${platform}: 锚行核验失败(${e.message}) → 绕过缓存直拉（缓存原状）`；`fetchRows(0)`；返回 `{rows, source:'bypass'}`。
    - `false`（表空/回缩/删行）→ log `info` `${platform}: 锚行 id=${meta.maxId} 不存在（表空/回缩/删行）→ 删除缓存全量重拉`；`_dropCache`；`_miss`。
    - `true`（FRESH）→ `try { const {base,delta}=await baseRead; rows=base; push delta; log info '${platform}: fresh → N 行 / maxId=M / Xs（零 DB 拉取[，含 delta K 行]）'; return {rows, source:'fresh'} }`；读损坏异常（含 delta 行数不足 `delta 行数不足（实际 n < meta K）`）→ log `info` `${platform}: 缓存读损坏(${e.message}) → 删除缓存，本次全量重拉`；`_dropCache`；`_miss`。
- probe 返回非 null（增量区间有行；观测值仅日志）→ `_stale`（§2.3.2）。

**`_miss({dataPath, metaPath, deltaPath, platform, addresses, fetchRows, columnsTag})`**：

- `rows = await fetchRows(0)`（抛错原样上抛，不写文件）。
- `{rows:n, maxId} = await _writeSorted(dataPath, metaPath, rows, {addresses, columnsTag, deltaPath})`（排序/校验/写 gzip/meta/清 delta；失败清 tmp rethrow）。
- log `info` `${platform}: miss → 全量拉取 ${n} 行 / maxId=${maxId} / ${秒.1位}s → 缓存落盘`
- 返回 `{rows, source:'miss'}`（`rows` 已被 `_writeSorted` 就地按 id 升序排序）。

**`_stale({..., meta, probeMax, baseRead})`**：

1. `try { ({base, delta} = await baseRead) } catch(e) { log info '${platform}: STALE 旧缓存读损坏(${e.message}) → 删除缓存全量重拉'; _dropCache; return _miss(...) }`。
2. `oldCount = base.length + delta.length`（push 前快照，仅日志）。
3. `incRows = await fetchRows(meta.maxId)`（抛错原样上抛；**原 base/meta/delta 未动**，下次可再增量）。
4. `deltaBatch = delta`；逐行 push `incRows`；`deltaBatch.sort((a,b)=>a.id-b.id)`（批内全局 id 升序；兼容跨 chunk 乱序）。
5. **压缩分支**：`deltaBatch.length >= this._deltaCompactionRows`：
   - `rows = base`；push `deltaBatch`；`{rows:n,maxId} = await _writeSorted(dataPath, metaPath, rows, {addresses, columnsTag, deltaPath})`（base 全量重写、meta delta 字段归零、删 delta 文件）。
   - log `info` `${platform}: stale→compact（delta ${deltaBatch.length} 行 ≥ 阈值 ${this._deltaCompactionRows}）| cacheMax=${meta.maxId} → probeObserved=${probeMax} | 旧行 ${oldCount} + 增量 ${incRows.length} = ${n} 行 / maxId=${maxId} / ${秒.1位}s`
   - 返回 `{rows, source:'stale'}`（rows 已升序）。
6. **delta 侧车分支**：
   - `maxId = meta.maxId`；对 `deltaBatch` 逐行 `id = _validateRowId(row)`：`!Number.isFinite(Number(row && row.id))` → throw `tick 行 id 非数值（row=${JSON.stringify(row).slice(0,120)}）`；`id > Number.MAX_SAFE_INTEGER` → throw `tick 行 id=${row.id} 超 Number.MAX_SAFE_INTEGER，JSON 往返丢精度，拒绝入缓存`；若 `id > maxId` 更新 `maxId`；`parts[i]=JSON.stringify(row)`。
   - `deltaBytes = _writeDeltaAtomic(deltaPath, parts)`：同目录 tmp（`.pid.tmp`）写 `parts.length ? parts.join('\n')+'\n' : ''` → rename → 返回 `statSync(deltaPath).size`；失败删 tmp rethrow（原 delta/meta 未动）。
   - `_writeMetaAtomic(metaPath, {version:1,maxId,rows:base.length+deltaBatch.length,gzipBytes:meta.gzipBytes,savedAt:new Date().toISOString(),tokenCount:Array.isArray(addresses)?addresses.length:null,columnsTag:columnsTag||null,baseMaxId:meta.baseMaxId,baseRows:meta.baseRows,deltaRows:deltaBatch.length,deltaBytes})`（tmp+rename；无失败清理）。
   - log `info` `${platform}: stale → cacheMax=${meta.maxId} → probeObserved=${probeMax} | 旧行 ${oldCount} + 增量 ${incRows.length} = ${base.length + deltaBatch.length} 行 / maxId=${maxId} / ${秒.1位}s（增量走 delta 侧车 ${deltaBatch.length} 行，base 未重压缩）`
   - `rows = base`；push `deltaBatch`；返回 `{rows, source:'stale'}`。

**`_writeSorted(dataPath, metaPath, rows, {addresses, columnsTag, deltaPath})`**：

1. `_ensureDir(dirname(dataPath))`；`tmp = `${dataPath}.${process.pid}.tmp``；`_makeWriter(tmp)`：`fs.createWriteStream(tmp)` + `zlib.createGzip()` pipe；`finished` Promise 监听 `out.finish`/`out.error`/`gz.error`；`writeLine(row)` 写 `JSON.stringify(row)`，不以 `\n` 结尾则补 `\n`。
2. `rows.sort((a,b)=>a.id-b.id)` 就地排序；`maxId=0`；逐行 `_validateRowId`、`maxId = max`、`writeLine`、`await _drainIfNeeded(gz)`（`gz.writableLength > 4MB` 时 `await once(gz,'drain')`）。
3. `_finishWriter`：`gz.end()`；`await finished`；`size = statSync(tmp).size`；`renameSync(tmp, dataPath)`；返回 size。
4. `_writeMetaAtomic(metaPath, {version:1,maxId,rows:rows.length,gzipBytes:size,savedAt:ISO,tokenCount:Array.isArray(addresses)?addresses.length:null,columnsTag:columnsTag||null,baseMaxId:maxId,baseRows:rows.length,deltaRows:0})`。
5. 若 `deltaPath` 给定：`rmSync(deltaPath,{force:true})` 忽略错误。
6. 任一步骤抛错 → `_abortWriter(gz,tmp)`（`gz.destroy()` + `rmSync(tmp,force:true)`）后 rethrow；返回 `{rows: rows.length, maxId}`。

**`_writeMetaAtomic(metaPath, m)`**：`tmp = `${metaPath}.${process.pid}.tmp``；`writeFileSync(tmp, JSON.stringify(m))`；`renameSync(tmp, metaPath)`。**注意**：此处无 try/catch 清理 tmp（与 `_writeDeltaAtomic`/`writeMetaJson` 不对称，失败可能残留 `.pid.tmp`，下次写会覆盖同名 tmp）。

**`_validateRowId(row)`**：`id = Number(row && row.id)`；`!Number.isFinite(id)` → throw（文案见上）；`id > Number.MAX_SAFE_INTEGER` → throw；返回 `id`。边界（读代码+Node 语义）：`row=null` → `Number(null)=0` 通过；`row.id=null` → 0 通过；`row.id='5'` → 5 通过；`row.id=-1` → -1 通过（只挡上界与 NaN/±Infinity）；`row.id=MAX_SAFE_INTEGER+1` → throw（单测 O）。

**流式读 `_streamRead(file, onRow, maxRows, opts)`**：`source=createReadStream(file)`；`opts.plain` 为真读明文，否则 `createGunzip()` 并 `source.pipe(gun)`；`readline.createInterface({input: gun||source, crlfDelay: Infinity})`；显式监听 `source.error` 与 `gun.error`（置 `streamErr` 并 `rl.close()`，规避 Node readline 在底层流 error 时 async iterator 可能静默正常结束的坑）；`for await (line of rl)`：若 `streamErr` throw；空行跳过（不计 `n`）；`onRow(JSON.parse(line))`；`n++`；若 `maxRows != null && n >= maxRows` → `rl.close(); source.destroy(); if(gun) gun.destroy(); return n`（超过 maxRows 的尾行不解析）；循环结束再查 `streamErr` throw；返回 `n`。

**`_readBaseAndDelta(dataPath, deltaPath, deltaRows)`**：`base = _readAllRows(dataPath)`（全量流式读 gzip）；`delta=[]`；若 `deltaRows > 0`：`n = await _streamRead(deltaPath, r=>delta.push(r), deltaRows, {plain:true})`；`n < deltaRows` → throw `delta 行数不足（实际 ${n} < meta ${deltaRows}）`；返回 `{base, delta}`。**注意**：`deltaRows === 0` 时不读 delta 文件（即使残留也会被忽略）。正常模式不检查 `base.length === meta.baseRows` 也不检查总行数（依赖 gzip CRC/ISIZE + gzipBytes 大小匹配 + delta 行数下限）；**frozen 模式才做两项行数校验**（§2.2.3/②）。

**损坏/失配语义总表**：

| 场景 | 正常模式 | frozen 模式 |
|---|---|---|
| data/meta 缺、`gzipBytes` 不符、columnsTag 漂移、delta 声明>0 但文件缺 | 有残留先 drop（info 日志）→ MISS 全量重拉 | throw `frozen tick cache 不可用（...）`（不删） |
| meta JSON 坏 / 版本/字段非法 / 总数不自洽 | `_readMeta` 返回 null → 同上失配（若 meta 文件在则 drop） | throw 不可用（不删） |
| base gzip CRC/截断/坏 JSON 行 / delta 行数不足 | FRESH/STALE 读到损坏 → drop → MISS 重拉；日志 `缓存读损坏` / `STALE 旧缓存读损坏` | throw `frozen tick cache 读取失败（platform: ...）`（不删） |
| data/meta base 行数与 meta 不符（正常可读） | 不检测，按文件实际行返回（STALE 会按实际重算 rows） | base 行数不符 throw / 总行数不符 throw |
| probe 抛错 / anchorExists 抛错 | WARN → `fetchRows(0)` 直拉，缓存原状（source=`bypass`） | 不调用 |
| 锚行不存在（表中 maxId 被删/清表） | info 日志 → drop → MISS | frozen 不校验锚行（只校验文件一致性） |
| fetchRows(0) 抛错 | 原样上抛（不写文件；缓存若已被 drop 则无文件） | 不调用 |
| fetchRows(inc) 抛错（STALE） | 原样上抛；原 base/meta/delta 保留 | 不调用 |
| `_writeSorted` 写/rename/meta 失败 | 清 tmp → 原样上抛；旧 base/meta 可能已被 rename 覆盖（若在 meta 前失败则旧 meta 与旧 base 的 gzipBytes 可能失配 → 下次判失配重拉） | 不写 |
| `_writeDeltaAtomic` 写/rename 失败 | 删 tmp → 原样上抛；旧 delta/meta 原状（单测 S18-S20） | 不写 |
| `_writeMetaAtomic` 失败（delta 路径） | 原样上抛；delta 已 rename 新内容但 meta 仍旧 → 下次读按旧 deltaRows 截尾/或行数不足判损坏 → 自愈 | 不写 |

### 2.4 探针、锚与无序形状约束（调用方契约，M2 必须逐字保留查询形状）

`BacktestTickCache` 自身不碰 DB；DB 形状由 `BacktestEngine` 注入的三个回调决定（相关常量均读自源码：`TOKEN_CHUNK_SIZE=50`、`TICK_UNORDERED_LIMIT=1000`、`TICK_PAGE_SIZE=500`、`MAX_TICK_PAGES=2000`、`LOAD_POOL_CONCURRENCY=5`、`PAGE_ATTEMPTS=3`（探针 `PROBE_ATTEMPTS=3`）；统一口径「最多尝试 3 次 = 1 初试 + 2 重试」，非「重试 3 次」）：

1. **`probeMaxId(anchor)` → `_probeIncrementalTickId(supabase, addresses, platform, afterId)`**：
   - `anchored = Number.isFinite(afterId) && afterId > 0`
   - tokens 按 50 一批（`TOKEN_CHUNK_SIZE=50`）；每批查询（**无 ORDER BY**）：
     `_tickSourceQuery(supabase).select('id')` → `_tickScopeEq`（Case 通道 `.eq('collection_id', caseId)`）→ `.in('token_address', chunk)` → `.eq('platform', platform)`；若 anchored 加 `.gt('id', afterId)` → `.limit(1)`。
   - 单批**最多尝试 3 次**（`PROBE_ATTEMPTS=3`：`attempt=1..3`，仅 `attempt<3` 时 `sleep(1000)` → **1 初试 + 2 重试 = 3 次请求、2 次 sleep**；不是「重试 3 次」共 4 次请求），3 次均失败 throw `wss_price_ticks 增量探针失败（连续 3 次）: ...`（Case 通道消息仍硬编码 `wss_price_ticks`）。失败注入 fixture 断言调用次数=3、sleep 次数=2。
   - 批间并发 `_mapPool`，并发上限 `LOAD_POOL_CONCURRENCY=5`；结果按输入序返回后取 `max`（任一批返回行 id 非 null 即增量存在）；全 null → `null`。空 addresses → chunks 空 → `null`。
   - 形状红线：`id > 锚` 区间内**任意一行**存在性（非 max）；禁止 `ORDER BY`（见 `_test_backtest_tick_cache.cjs` R/Q 段与源码注释事故沿革）。
2. **`anchorExists(id)` → `_anchorRowExists(supabase, id)`**：
   - `_tickSourceQuery().select('id')` → `_tickScopeEq` → `.eq('id', id)` → `.limit(1)`；error → throw `wss_price_ticks 锚行核验失败: ...`；返回 `!!(data && data.length > 0)`。**单次查询**（单测 Q3 断言恰一次）。
3. **`fetchRows(afterId)` → `_fetchPlatformTicksRows(supabase, addresses, platform, afterId, priorRowCount=0)`**：
   - `headAnchor = await _fetchHeadTickId(supabase)`：`_tickSourceQuery().select('id')` → `_tickScopeEq` → `.order('id',{ascending:false}).limit(1)`，**最多尝试 3 次**（`PAGE_ATTEMPTS=3`：1 初试 + 2 重试，中间各 sleep 1000ms；共 3 次请求）；空表 → `0`；3 次均失败 throw `wss_price_ticks 表头锚获取失败（连续 3 次）: ...`。**headAnchor 是表头/集合子树最右 id，非当前 token 集 max**。
   - 之后的 count/keyset 查询全部加 `.gt('id', afterId)` 与 `.lte('id', headAnchor)` 闭区间——装载中途采集器新写入（id > headAnchor）不进本批，由下次 STALE 探针 `gt(meta.maxId)` 补；count 与 fetch 在固定区间上对账确定性一致。
   - 列清单 `TICK_SELECT_COLUMNS` 单值 `.eq('platform', platform)`；token `.in('token_address', chunk)` 每 50 一批；**无 ORDER BY** 的 count exact + limit 1000 合一请求：`.select(cols,{count:'exact'})`；**最多尝试 3 次**（`PAGE_ATTEMPTS=3`：1 初试 + 2 重试，中间各 sleep 1000ms；共 3 次请求）；`count == null` → throw `wss_price_ticks count 形状异常（null）: platform=...`。
   - `count === 0` → 跳过（零行）。
   - `count <= 1000 && data.length === count` → 全收（`rows.push`；`metrics.processedDataPoints += data.length`；`guardMaxRows()`）。
   - `count > 1000` 或对账失配：`chunk.length === 1` → `keysetFetchToken(token, count)`：`.eq('token_address', token).eq('platform', platform).gt('id', cursor).lte('id', headAnchor).order('id',{ascending:true}).limit(500)` 分页（唯一允许 ORDER BY 的等值形状；每页**最多尝试 3 次** = 1 初试 + 2 重试，中间各 sleep 1000ms），逐页 push/计数/guard；拉完 `got !== expectedCount` → throw `wss_price_ticks 单 token 对账失配（keyset 拉到 ${got} ≠ count ${expectedCount}）: ${token}`；`chunk.length > 1` → 拆半递归（左/右串行）。
   - 外层 chunks 并发 `_mapPool(chunks, 5, loadChunk)`；首个错误传播（等在飞 settle 后 rethrow）。
   - `maxTickRows` 护栏（**非截断，是 fail-loud**）：`maxTickRows = experiment.config?.backtest?.maxTickRows || MAX_TICK_PAGES*TICK_PAGE_SIZE`（`MAX_TICK_PAGES=2000`、`TICK_PAGE_SIZE=500` → 缺省 **1,000,000**；`||` 使 0/NaN 回落缺省）；`guardMaxRows`: `priorRowCount + rows.length > maxTickRows` → throw `回放 tick 总量超出分页保护上限（${maxTickRows}）`；`priorRowCount` 在引擎内恒 0，双平台并行下**每平台独立起算**；并发下过冲最多为在飞 chunk 数 × 单次 push 量（注释口径 ≤ limit×1000 ≈ 5000 行）才触发。守卫是防「拉错集合」意外，正确性靠行数对账。
   - `LOOP 上限`：单 token keyset 最多 `MAX_TICK_PAGES=2000` 页（每页 500）；源实验代币元数据分页也复用 `MAX_TICK_PAGES`（另一处）。
   - `_tickSourceQuery(supabase)`：`supabase.from(this._caseCollectionId ? 'case_ticks' : 'wss_price_ticks')`；**supabase-js 2.x filter 必须在 `.select()` 之后**；`_tickScopeEq` 必须在 select 后调用（Case 通道 `case_ticks.id` 全表不唯一，漏带 `collection_id` 会读别集合行）。
   - `_mapPool(items, limit, fn)`：有界并发池，结果按输入序，首个错误停止派发、等在飞 settle 后 rethrow 首错。
   - 注意：FRESH/STALE 时 `_fetchPlatformTicksRows` 不跑；BYPASS/MISS/STALE 增量跑；`_miss` 走 `fetchRows(0)`（无 `gt(id,0)`？`afterId=0` 时 `_fetchPlatformTicksRows` 仍加 `.gt('id', 0)`，因为 countFetch 无条件 `.gt('id', afterId)`；探针无锚形状是 afterId 不追加 gt，两者不同）。

### 2.5 delta 侧车不变量、崩溃窗口与压缩

- **不变量**：delta 所有行 `id > baseMaxId`；base 升序、delta 升序，合并返回 base 后接 delta = 全局 `id` 升序（与旧「全量重写排序」返回口径一致）；`meta.rows = meta.baseRows + meta.deltaRows`；使用 delta 时 `meta.gzipBytes` 仍是 base 文件字节数（base 未动）。
- **追加路径不重压 base**：`_writeDeltaAtomic` 重写整个 delta 明文小文件（读旧 delta + 新 inc 后整文件 tmp+rename），base 文件零字节变化、mtime 不变（单测 D2/S2 断言）。
- **压缩阈值**：合并后 `deltaBatch.length >= deltaCompactionRows` → `_writeSorted` 全量合并重压缩（base 重写、delta 清空、meta delta 字段归零）。缺省 300,000；单测注入小值（2）强制覆盖。压缩后 `_writeSorted` 的 meta 不带 `deltaBytes` 键。
- **崩溃窗口**：
  - base 写：gzip tmp → rename base → 写 meta（tmp+rename）。若在 rename 后、meta 前崩溃：旧 meta（若存在）gzipBytes 与[新 base 或旧 base]不匹配 → 下次失配 drop+MISS；无旧 meta 同理。meta 先写不可能（顺序固定）。
  - delta 追加：先写 delta tmp → rename delta → 写 meta tmp → rename meta。若 delta rename 后、meta 前崩溃：新 delta 行数 > 旧 meta.deltaRows → 下次读 `_streamRead` 只读前 `deltaRows` 行（**读满即停，尾部多余/撕裂行不解析**），随后 STALE 重拉增量（`fetchRows(旧 meta.maxId)`）并重写 delta → 幂等自愈（单测 S5-S6 复现：追加撕裂行 `{"id":999,"torn":truncated` 后仍读 33 行；下次 STALE 后 delta 恰 4 行全合法 JSON）。
  - delta 外部删改：meta.deltaRows>0 但 delta 文件不存在 → 一致性校验 `deltaOk=false` → 失配 drop+MISS（单测 S7-S8）；delta 被截短（行数 < deltaRows）→ `_readBaseAndDelta` throw `delta 行数不足` → 正常模式当损坏 drop+MISS（单测 S9）；frozen 模式 throw 读取失败。
  - delta 写失败（tmp 被目录占位等）：删 tmp、rethrow、无半成品、meta 原状、下次再增量（单测 S18-S20）。
- **投机读顺序**：一致性通过后、`probeMaxId` await 前即发起 `_readBaseAndDelta`（单测 S16 断言顺序 `read` 先于 `probe`）；bypass 分支不 await 但已挂 `.catch(()=>{})`，单测 S17 断言零 unhandledRejection。
- **进程内并发**：同 key 并发 `getOrFetch` 共享同一 Promise/结果引用，`fetchRows` 只调一次（单测 M）；不同 platform/scope 并行（`BacktestEngine._loadRawTickRows` 用 `Promise.all(this._platforms.map(...))`）。
- **跨进程并发**：pid 后缀 tmp 避免互踩；rename 原子；最终一致性由下次读时 `gzipBytes` 校验兜底（无文件锁）。

### 2.6 frozen 只读模式

- 启用途径（`BacktestEngine`）：`config.backtest.frozenTickCache === true` 或 env `BACKTEST_TICK_CACHE_FROZEN === '1'`（构造 L488-499 与 `_loadRawTickRows` L1765-1766 双处读取）。
- 启动期互斥 fail-fast（**B/非阻断 #1 修正：两处职责不同**）：
  - **构造函数 L488-495**（两处都检查）：`frozen && backtest.cacheEnabled === false` → throw `backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）`；`frozen && backtest.forceRefreshCache === true` → throw `backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）`。
  - **`_loadRawTickRows` L1765-1770**（只检查 `cacheEnabled === false`；**不检查 forceRefreshCache**）：`frozen && cacheEnabled === false` → 同前一条错误文案（防御绕过构造注入场景）。
  - 此外 `BacktestTickCache.getOrFetch` 自身对 `d.frozen && d.forceRefresh` throw（§2.3）。
- frozen 行为：① tick 缓存只读 base+delta（§2.3②），不调用 probe/fetch/anchor、不写/删任何缓存文件、不建目录；缺失/失配/损坏/行数不符一律 throw（错误文案见 §2.3）；② 窗口 token 元数据 sidecar（仅时间窗通道）只读且缺失/损坏/形状不符 throw；③ graduation sidecar（时间窗+Case 通道）只读缺失/形状不符 throw；④ **源实验通道与 Case 通道的 token 元数据仍查 DB**（`_loadTokenMetadataFromSourceExperiment` / `_loadTokenMetadataFromCaseSet` 无 frozen 分支），Case 成员同步状态校验也仍查 DB；⑤ 一切其它 DB 查询（例如预载、初始化写回 `strategyResolved`）不因 frozen 而停——frozen 的「同一快照」保证范围仅限 tick 行 + 上述 sidecar（见 §8 OQ-4）。
- 日志：构造期 `🧊 装载只读冻结模式（frozenTickCache）已启用：tick 缓存/窗口元数据只读既有快照，不探测/不增量拉取/不写缓存（缺失即 fail-loud）`；每次 platform 命中 `frozen → N 行 / maxId=M / Xs（只读快照，零探针/零拉取[，含 delta K 行]）`；`BacktestEngine._loadRawTickRows` 记 `source=frozen`（`_test_backtest_load_fast.cjs` A/D 覆盖）。

### 2.7 与 `BacktestEngine` 装载管线的接缝

1. `_loadRawTickRows(supabase, addresses)`：
   - `cacheEnabled === false`：直接 `Promise.all(_platforms.map(p => _fetchPlatformTicksRows(supabase, addresses, p, 0, 0)))`，拼接 raw，`filterTickRowsByTokenSet(raw, tokenAddressFilter)`；不创建 cache 目录（单测 N）。
   - 否则取/建 `this._tickCache = new BacktestTickCache({logger, experimentId})`（注意：**无 cacheDir 配置透传**，固定 `cwd/data/tick-cache/backtest`）；每 platform 并行调 `getOrFetch({sourceExperimentId: this._sourceExperimentId || this._tickCacheScopeKey, platform, addresses, forceRefresh, frozen, columnsTag: TICK_SELECT_COLUMNS, fetchRows: afterId=>_fetchPlatformTicksRows(...,afterId,0), probeMaxId: anchor=>_probeIncrementalTickId(...,anchor), anchorExists: id=>_anchorRowExists(id)})`。
   - 每 platform 返回后 `kept = filterTickRowsByTokenSet(rows, _tokenAddressFilter)`（缓存存源实验全量行，单票实验必须二次过滤——m4ga-v12 事故防线）；若 `source === 'fresh' || 'frozen'` 才把 `kept.length` 计入 `metrics.processedDataPoints`（miss/stale/bypass 已在 fetch 内部计数，防双计）。
   - 日志：`${platform}: raw ticks 装载 source=${source}, ${kept.length} 行[（token 集限定过滤 N → K）]`。
2. `_loadWssTicks()`：
   - `raw` 跨平台拼接后 `raw.sort(compareByChainOrder)`：`(block_number, log_index, id)` 升序（**不是 id 序**；链上真序，id 仅最终 tie）。
   - 时间窗过滤：`block_time` 解析 `ts = new Date(row.block_time).getTime()`；`startTimeFilter && ts < start` skip；`endTimeFilter && ts > end` skip（闭区间）；记录链序下 `block_time` 倒退行数，>0 打 WARN `⚠️ 链上真序下 block_time 倒退 N 行...`（不中断）。
   - 组 `_ticks` 对象字段：`token_address, trade_type, trader_address, sender_address (stripSenderAddress=true → null，否则 row.sender_address||null), price_bnb:Number, price_usd: row.price_usd===null?null:Number, bnb_amount:Number(row.bnb_amount||0), token_amount:Number(row.token_amount||0), block_number, timestamp:ts, tx_hash, log_index, price_outlier: row.price_outlier||false, platform, quote_token: row.quote_token||null`；**不带 `block_time`**（`ensureTicksBlockTime` 另处补）。
   - 缓存「存全量、运行期过滤」：时间窗过滤只在内存层，缓存文件不随窗口裁剪（单测 L2）。

### 2.8 运维 / cleanup / 资源

- `has(sourceExperimentId, platform)`：`existsSync(_dataPath(...))`（只看 base，不看 meta/delta）。
- `clear(sourceExperimentId, platform?)`：给定 platform → `_dropCache(data,meta,delta)`（各自 `rmSync(force:true)` 忽略错误）；不给 platform → `rmSync(dirFor(scope), {recursive:true, force:true})`（连同该 scope 下所有 sidecar/tmp）。
- **无自动清理 / 无 TTL / 无容量淘汰**（源码头注：不做静默 TTL 删数据；182 磁盘监控项手动 `clear()` 或删目录）。M2 Rust 必须保持「不自动清理」，避免破坏多臂共享缓存与磁盘可审计性。
- 无 fsync；原子性依赖同目录 rename（进程崩溃安全；掉电一致性不保证）。tmp 垃圾（崩溃残留 `.pid.tmp`）不主动清扫。
- `_dropCache` 只删三件套（data/meta/delta），不清 sidecar；`clear(scope)` 无平台才删目录。

### 2.9 边界与 Node 实测数值例

1. **MISS + STALE + frozen 完整链路**（Node 探针 2026-12-24，tmp cacheDir；合成行原文如下，**可直接复算字节数**；非阻断勘误 #3 已补全输入行）：

   输入行 `row(1)` 与 `row(2)`（键序如下；每行与末尾 `\n` 拼接成 payload）：
   ```
   {"id":1,"token_address":"0xAAA","trade_type":"buy","trader_address":"0xT","sender_address":"0xS","price_bnb":"1.25e-8","price_usd":"7.5e-6","bnb_amount":"0.01","token_amount":"800000","block_number":1000001,"block_time":"2026-12-14T07:50:00+00:00","tx_hash":"0x0000000000000000000000000000000000000000000000000000000000000001","log_index":1,"price_outlier":false,"platform":"fourmeme","quote_token":null}
   {"id":2,"token_address":"0xAAA","trade_type":"buy","trader_address":"0xT","sender_address":"0xS","price_bnb":"1.25e-8","price_usd":"7.5e-6","bnb_amount":"0.01","token_amount":"800000","block_number":1000002,"block_time":"2026-12-14T07:50:00+00:00","tx_hash":"0x0000000000000000000000000000000000000000000000000000000000000002","log_index":2,"price_outlier":false,"platform":"fourmeme","quote_token":null}
   ```
   每行文本 404 字节（不含 `\n`）；base 解压 payload = 2 行各带 `\n` 共 **810 字节**，sha256 `4fcf04e723fbd02c1c08486a213d9ba2e5a4e204979e26457ff115c56bf9887c`（Node 复算一致）。
   - 输入 fetchRows 返回 `[row(2), row(1)]`（乱序）→ `source='miss'`，返回 rows id `[1,2]`（已排序）。
   - meta 逐字：`{"version":1,"maxId":2,"rows":2,"gzipBytes":257,"savedAt":"2026-12-24T08:37:40.316Z","tokenCount":1,"columnsTag":null,"baseMaxId":2,"baseRows":2,"deltaRows":0}`（`gzipBytes=257` 是 Node 压缩后 base 文件 size；Rust 写侧压缩字节可不同、以实际 size 填 `gzipBytes`，但 payload 必须逐字节同上述 810 字节）。
   - base 头 10 字节 `1f8b0800000000000013`；解压 payload = 上述两行 + `\n`（`price_bnb` 保持输入字符串 `"1.25e-8"`）。
   - 第二次 `probeMaxId` 返回 `4`、`fetchRows(2)` 返回 `[row(4),row(3)]` → 日志证明 `afterId=2`；`source='stale'`，返回 rows id `[1,2,3,4]`；meta 逐字：`{"version":1,"maxId":4,"rows":4,"gzipBytes":257,"savedAt":"2026-12-24T08:37:40.318Z","tokenCount":1,"columnsTag":null,"baseMaxId":2,"baseRows":2,"deltaRows":2,"deltaBytes":810}`（注意 `gzipBytes` 仍 257、新增 `deltaBytes=810`）。
   - delta 明文（`row(3)`/`row(4)` 同模板：id=3/4、block_number=1000003/1000004、tx_hash 末尾 `...0003`/`...0004`、log_index=3/4）共 **810 字节**（2×404 + 2 个 `\n`），sha256 `9ec5ffb8a7b7a7ccc00dc6c966c5d462233b4a6e514d62152240311ca7002486`。
   - frozen 再读（fetch/probe/anchor 全部 throw 不可达）：`source='frozen'`，rows id `[1,2,3,4]`；日志 `fourmeme: frozen → 4 行 / maxId=4 / 0.0s（只读快照，零探针/零拉取，含 delta 2 行）`。
2. **空集**：MISS fetchRows 返回 `[]` → meta 逐字 `{"version":1,"maxId":0,"rows":0,"gzipBytes":20,"savedAt":"...","tokenCount":0,"columnsTag":null,"baseMaxId":0,"baseRows":0,"deltaRows":0}`（`gzipBytes=20` 是 **JS oracle**；Rust 写空 base 只需合法 gzip/0 字节 payload/meta.gzipBytes=实际 size）；JS 空 base 文件 20 字节（`1f8b080000000000001303000000000000000000`）；再次 `probeMaxId(null)` → 直接 `{rows:[],source:'fresh'}`（不调 anchorExists；单测 J2/J 验证）。
3. **锚回缩**：单测 I：初始 rows id `1..60` → MISS 落盘 `meta.maxId=60`；DB 删掉 id>30（锚行 id=60 消失）→ probe 返回 null、`anchorExists(60)=false` → drop + MISS，日志含 `回缩`，按 DB 重拉 30 行（`_test_backtest_tick_cache.cjs` L401-416）。
4. **delta 撕裂尾**：meta.deltaRows=3、文件追加第 4 行非法 JSON 无换行 → 读 33 行（3 delta）不解析撕裂行；之后 STALE 重写 delta 为 4 行合法 JSON（单测 S5-S6）。
5. **压缩**：`deltaCompactionRows=2`、增量 2 行 → `stale→compact`，delta 文件被删，base 重写 32 行升序，meta `deltaRows=0/baseRows=32/rows=32`（单测 S11-S13）。
6. **v1 meta**（剥离 baseMaxId/baseRows/deltaRows）→ STALE 正常追加 delta 2 行，不触发失配；追加后 meta 带 `deltaRows=2/baseRows=30`（单测 S14-S15）。
7. **id 超界**：`Number.MAX_SAFE_INTEGER+1000` → throw 含 `MAX_SAFE_INTEGER`（单测 O）。
8. **columnsTag 漂移**：篡改 meta.columnsTag → 判废 MISS 重拉并复原（单测 P）。
9. **种子脚本漂移**：`seed-tick-cache.cjs` 缺 `quote_token` 的 columnsTag 与当前引擎列串不等 → 判废（读码结论）。

### 2.10 外部依赖注入点与零 DB 单测策略

- 现成注入点：`logger`（三参）、`experimentId`、`cacheDir`、`deltaCompactionRows`；DB 全部通过三个回调 `fetchRows/probeMaxId/anchorExists` 注入；时钟仅用于日志耗时与 `savedAt`（`Date.now/new Date().toISOString()`，业务结果不依赖时钟）。
- 零 DB 单测（JS 现状）：真实 tmp 目录 + 假回调 + fake supabase（测引擎接缝时）。Rust 策略：
  - 拆 `TickCacheCodec`（meta 解析/校验、JSONL/gzip 编解码、排序/行 id 校验、delta/meta 构造、sidecar 校验、hash 规则）为纯模块；
  - `TickCacheStore`（路径、tmp+rename 原子写、流式读、背压、目录清理）以 `Fs` trait 或直接 tmp_dir 测试；
  - `TickCacheStateMachine` 以 `TickSource` trait（`fetch_rows / probe_max_id / anchor_exists`）注入，`Clock` 注入 `savedAt`；单测不触网不触 DB。
  - 冻结时钟可让 `savedAt` 对拍逐字节；否则对拍忽略 `savedAt`。
- 测试锚：`test/_test_backtest_tick_cache.cjs`（83 断言，2026-12-24 通过）、`test/_test_backtest_load_fast.cjs`（42 断言，2026-12-24 通过）；`test/_test_backtest_tick_cache.cjs` 含引擎接缝 fake supabase + `_test_backtest_load_fast.cjs` 含 frozen/sidecar 源码锁。均零 DB，无陈旧红。

### 2.11 Fixture 录制需求（建议 id / 内容）

| fixture id（建议） | 内容 / 来源 | 断言 |
|---|---|---|
| `bt.tick_cache.sample_js_base` | 现有真实样本 `case-b052ea7e-7659-4600-967a-a69faa899e63/flap.jsonl.gz` + `.meta.json`（sha256 见 §2.2.1；若仓库不宜存 3MB，可登记 `fixture-index.json` 182 路径 + 本地小样本） | Rust 解码行数 26992、首/末行逐字段等、首/末 id、解压 sha256、meta 全字段校验 |
| `bt.tick_cache.synthetic_miss_stale_frozen` | 上述 §2.9 的 2+2 行合成序列：**输入行原文 JSON 文本**（base payload sha256 `4fcf04e7…`、行 1/2 完整文本见 §2.9；delta 文本 sha256 `9ec5ffb8…`）、期望 base payload 字节、meta JSON（固定/排除 savedAt）、delta 文件字节、期望返回 rows | **逐字节 payload**（解压后）+ meta 字段 + source 枚举；Rust 写出 payload 与 JS `JSON.stringify` 逐字节一致 |
| `bt.tick_cache.json_serialization` | 数值/字符串边界表：`1.0`→`1`、`1e20`→`100000000000000000000`、`1e21`→`1e+21`、`-0.0`→`0`、`1e-7`→`1e-7`、`5.612148472697304e-9`、`0.0000044013061271390045`、`0.000001`、**PostgREST 原始文本 `4.4013061271390045e-06` → 规范化输出 `0.0000044013061271390045`（DB 新行先解码再 JS 兼容序列化，禁直通 DB 文本）**、字符串数字 `"1.25e-8"`、含引号/反斜杠/换行/中文/emoji/U+2028/U+0001 的字符串、**控制字符 `\u001f`/`\u000b` 小写 hex**、嵌套对象、行键序；sidecar numeric（`createdAtSec`/`totalSupply`/`launchPriceBnb`/`tsMs`/`fundsBnb`） | Rust JS 兼容序列化器逐字节与 Node `JSON.stringify` 一致；Rust 读**已落盘**缓存行 RawValue 原样透传不改写数字 token（DB 新行不得直通原文）；禁止 serde Value roundtrip |
| `bt.tick_cache.empty` | 空集 meta + 20 字节空 gzip（**20 字节=JS oracle 期望**） | JS 写侧断言 20 字节；Rust 写侧断言 Node gunzip 可解、0 字节 payload、CRC/ISIZE 合法、meta.gzipBytes=实际 size；FRESH/frozen 空数组、meta 校验 |
| `bt.tick_cache.meta_invalid` | 坏 JSON / 缺 version / maxId 字符串 / baseRows+deltaRows≠rows / 只给部分 delta 字段 / columnsTag 不等 | `_readMeta` 返回 null → 失配/MISS 或 frozen throw |
| `bt.tick_cache.delta_cases` | v1 meta、撕裂尾、delta 截短、delta 缺失、delta 行数 > deltaRows、压缩阈值 2、原行 RawValue 跨 STALE/compaction 字节不变 | §2.5 全部分支与日志 + 字节透传 |
| `bt.tick_cache.frozen_errors` | 缺 base/meta、size 不符、columnsTag 不符、缺 delta、base 行数不符、总行数不符、坏 gzip | 逐条错误文案与「不删文件/不建目录」 |
| `bt.tick_cache.sidecars` | token-meta：正常（平台并行/同地址重复不同 block_time 取最早值但保留首次插入序/跨平台同地址覆盖/空窗口/缺/坏/形状不符/platformCounts 缺平台/entry[0] 非字符串合法（如 `42`/`null`）/entry[1] 非对象非法）；graduation：正常（批 50/重试最多 3 次/case_events 来源/blockTimeMs 优先、缺失回落 block_time、两者皆空跳过/`fundsBnb=0→null`/`quoteToken ?? null`/窗口闭区间边界/同 ts 稳定排序/源实验通道无 sidecar）、缺/digest 不符/不校验 scopeKey quirk/条目非法 | 文件字节（B1 序列化）+ 文件名 hash + 校验 + `_tokenMeta` 写入序 + 事件排序 + sidecar 推导规则（B11） |
| `bt.tick_cache.probe_shapes` | 引擎接缝：anchored/un-anchored 探针查询、headAnchor 闭区间、count/keyset 拆半、count 失配、maxTickRows 超限、**失败注入调用次数=3/sleep=2** | fake supabase 调用记录 + 抛错文案（对齐 JS 单测 Q/R 段） |

### 2.12 Rust crate 映射与切片建议

- 归属：`richer-backtest::tick_cache`（纯格式/状态机/IO 适配）+ `richer-backtest::tick_cache::sidecar`；`BacktestEngine` 的查询形状生成（probe/fetch/headAnchor SQL 形状）随 M2 回测装载器切片，放 `richer-backtest::tick_source`（或 `richer-supabase` 查询构造器）。
- 依赖（B1 修订）：`serde_json`（**必须**使用 `serde_json::value::RawValue` / 原始行字节保留读取行文本；**禁止** `from_str::<serde_json::Value>` 后 `to_string` 写回——必须使用自研/绑定的 JS `JSON.stringify` 兼容序列化器处理新写行与 sidecar，覆盖数字规则与字符串转义，见 §2.2.1）；gzip 解码/编码 crate（读侧必须校验 CRC32/ISIZE 并把截断/坏流当错误；写侧压缩字节可与 Node 不同）；`sha1`（sidecar 命名）；时间格式化（`savedAt` 毫秒 3 位 ISO Z）；`walkdir`/std fs。
- 切片建议（每片可独立 QA 对拍；切片→M2-T 映射见 §0.1）：
  1. **S1 纯 codec**：meta 读取/校验与构造、`_validateRowId`、排序、JSONL 行序列化（RawValue 透传 + JS `JSON.stringify` 兼容数字/字符串格式化）、gzip 编解码（读 JS 样本、写后可被 Node gunzip 读）、hash 规则、sidecar 推导 schema。fixture：`sample_js_base`、`synthetic`、`json_serialization`、`meta_invalid`、`sidecars`（纯部分）。
  2. **S2 原子文件层**：tmp+rename、流式写背压、delta 明文写、meta 原子写、删除/清理、流式读 maxRows/撕裂尾/错误传播。fixture：`delta_cases`、`frozen_errors` 文件级部分。
  3. **S3 状态机**：`get_or_fetch` 全分支（MISS/FRESH/STALE/回缩/bypass/frozen/forceRefresh/并发去重/投机读顺序语义）。fixture：JS 单测全部场景 + 日志断言。
  4. **S4 引擎接缝**：查询形状（probe/headAnchor/count/keyset/maxTickRows）+ 多平台并行 + token 集过滤 + 装载 `source` 与 `processedDataPoints` 计数。fixture：`probe_shapes`。
- 性能注意：真实样本 26,992 行解压 16MB；全量行在内存约百 MB 级（大窗口 128 万行级注释）；Rust 应流式 gzip 读/写、避免二次全量拷贝；gzip 写背压阈值 4MB 语义保留（不影响外部可见性但影响内存峰值）。

### 2.13 裁定 / 默认口径 / 残余 OPEN-QUESTION（BacktestTickCache）

- **TC-OQ-1（gzip 字节对拍口径，已裁定）**：压缩后的 gzip 字节不要求与 Node 一致（deflate 实现差异）；**解压后 payload 字节必须与 JS `JSON.stringify`/现存样本逐字节一致**（B1）；meta 语义与 `gzipBytes`=实际写入文件 size 自洽；双向可读。验收按 §2.2.1 / §2.11 执行，不再阻塞。
- **TC-OQ-2（跨进程并发写语义，默认）**：默认**逐字复刻 JS**：无文件锁，pid tmp + rename + 下次 `gzipBytes` 校验兜底（两进程并发写同 key 可能互相判废重拉但不损坏）。如需加锁属行为变更，须 Lead/用户另裁。
- **TC-OQ-3（`_pendingWrites` 参数污染，默认）**：默认**逐字复刻 JS**（同 `sourceExperimentId::platform` 未决调用共享首个 Promise/结果引用，后到参数被忽略），并用 fixture 锁定该行为；不新增参数校验以免改变对拍。
- **TC-OQ-4（frozen 快照覆盖范围，默认）**：默认**保持 JS 现状**：frozen 只冻结 tick 行 + 窗口 token-meta + 窗口/Case graduation sidecar；源实验/Case 通道 token 元数据、Case 成员仍查 DB，源实验通道无 graduation sidecar。runner 注释「零 DB 装载查询/同快照」按 §5.6 RN-OQ-8 收窄；不新增 sidecar（行为变更需另裁）。
- **TC-OQ-5（`_writeSorted` 排序对 `id` 的 JS 强转，默认）**：默认**逐字复刻 JS 顺序**：先 `rows.sort((a,b)=>a.id-b.id)`（按 JS 减号/数值强转语义，含 NaN 比较器视为 0 的实际引擎行为）再逐行 `_validateRowId` 校验/报错；补坏 id 多行 fixture 锁定触发顺序与文案。Rust 不得先校验后排序。
- **TC-OQ-6（`_readMeta` 对 `gzipBytes` 缺失/非数，默认）**：逐字保持：`_readMeta` 只校验 version/maxId/rows/columnsTag/delta 字段；`gzipBytes` 缺失/非数交给 sizeOk 严格等判失配 → 正常模式 `缓存失配` drop+MISS、frozen 报 `frozen tick cache 不可用`（而非 `meta 损坏`）。fixture 断言文案。
- **TC-OQ-7（token-meta entry[0] 非字符串的 Map 键语义，B3 衍生，QA §8.3.6）**：JS 不校验 `entry[0]` 类型且用任意值作 `Map` 键：原始值按 SameValueZero（`42` 与 `"42"` 不同、`null` 合并、`42` 重复合并），**对象/数组键按引用相等**——frozen 读时每条 entry 的 `entry[0]` 是独立解析出的新对象，两个结构相同的对象键**不会合并**（各占独立条目）。Rust 若用 Raw JSON 文本或 `Value` 值相等作键，会把两个同结构对象键错误合并。**默认规则**：(a) fixture 仅覆盖 JS 语义可确定的场景——字符串地址、数值/布尔/null 等原始标量（按 JS 值语义），以及「单个对象键不重复」场景（覆盖不 throw）；不把「两个同结构对象键」的合并/不合并当作可移植对拍点（若必须，Rust 读侧须为每条 entry 的非原始键分配唯一键槽位/引用 id 以逐位复刻 JS 引用语义）；(b) 正常生产 sidecar 只含字符串地址；(c) 如需限制为字符串须先改 JS 并登记 divergence。

---

## 3. `BacktestWriteBuffer`（`src/trading-engine/backtest/BacktestWriteBuffer.js`）

### 3.1 常量、构造参数与批次上限

读自源码 L6-31/50-77：

| 常量 / 参数 | 值 / 缺省 | 说明 |
|---|---|---|
| `BATCH_INSERT_LIMIT` | `500` | 除下表外的 INSERT 批大小 |
| `BATCH_INSERT_LIMIT_BY_TABLE` | `{ strategy_signals: 100 }`（冻结对象） | `batchLimitFor(table)=BATCH_INSERT_LIMIT_BY_TABLE[table] || 500`；`strategy_signals` 单行 metadata 20~30KB 防单请求 12~15MB（注释明确：100 行/批**不是** 72s 超时根因的修复，只是无害加固；根因是事件循环饿死 `replay-yield.js`） |
| `DEFAULT_DB_WRITE_MAX_ATTEMPTS` | `4` | 1 次初试 + 3 次退避重试 |
| `DEFAULT_DB_WRITE_RETRY_BASE_MS` | `500` | 延迟 `min(4000, base*2^(attempt-1))` → 500/1000/2000ms |
| `MAX_DB_WRITE_RETRY_DELAY_MS` | `4000` | 重试延迟上限 |
| `DEFAULT_SIGNAL_UPDATE_CONCURRENCY` | `8` | 信号更新 worker pool 并发上限（注释：并行跑批 MAX_CONCURRENT 上限 3 下的支撑值） |

构造 `new BacktestWriteBuffer(supabase, logger, opts={})`：

- `supabase`：注入的 PostgREST 客户端（BacktestEngine 传 `dbManager.getClient()`，service key）；链式 `from(table).insert(rows)` / `.update(payload).eq('id', id)` / `.upsert(rows,{onConflict})` 返回 `{error}` 或 Promise。
- `logger`：三参/四参实验 Logger（`info/warn/error(experimentId, 'BacktestWriteBuffer', msg)`）。
- **opts 强转（B2 修正，逐字 JS：先 `Number(v)` 再判）**：
  - `dbWriteMaxAttempts`：`const maxAttempts = Number(opts.dbWriteMaxAttempts); Number.isInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : 4`。
  - `dbWriteRetryBaseMs`：`const retryBase = Number(opts.dbWriteRetryBaseMs); Number.isFinite(retryBase) && retryBase >= 0 ? retryBase : 500`。
  - `signalUpdateConcurrency`：`const conc = Number(opts.signalUpdateConcurrency); Number.isInteger(conc) && conc > 0 ? conc : 8`。
  - Node 实测（本机，2026-12-24；`undefined` 按缺省）：
    | 输入值 `v` | `dbWriteMaxAttempts` | `dbWriteRetryBaseMs` | `signalUpdateConcurrency` |
    |---|---:|---:|---:|
    | `'3'`/`'2'`/`'250'`/`'4'` | `'3'`→3、`'2'`→2 | `'250'`→250 | `'4'`→4 |
    | `true` | 1 | 1 | 1 |
    | `null` | 4 | 0 | 8 |
    | `false` | 4 | 0 | 8 |
    | `0` | 4 | 0（合法） | 8 |
    | `-1` | 4 | 500 | 8 |
    | `1.5` / `3.5` | 4（非整数） | 1.5 / 3.5（`Number.isFinite && >=0` 接受） | 8（非整数） |
    | `'abc'` | 4（Number→NaN） | 500 | 8 |
    | `''` | 4（Number('')=0） | 0 | 8 |
    | `[]` | 4（Number('')=0） | 0 | 8 |
    | `undefined` | 4 | 500 | 8 |
  - 注意 `true→1`（`Number(true)=1`，对 maxAttempts/concurrency 合法 >0）；`null→0`（retryBase 合法返回 0 = 不等待）；`''`/`[]` 数值化为 0（retryBase 0 合法，其它 0 非法回落缺省）。`maxAttempts` 是**总尝试次数**（1 初试 + maxAttempts−1 次重试），`'2'` 下总请求 2 次（1 初试+1 重试）；默认 4 = 1 初试 + 3 重试。

内部状态：

| 字段 | 类型 | 语义 |
|---|---|---|
| `_pendingSignalInserts` | Array | `addSignalInsert` 入队 |
| `_pendingTradeInserts` | Array | `addTradeInsert` |
| `_pendingSnapshotInserts` | Array | `addSnapshotInsert`（portfolio_snapshots） |
| `_pendingSignalUpdates` | Array<{signalId, updateData}> | 同 signalId 合并 |
| `_pendingTokenInserts` | Array | `addTokenInsert`（experiment_tokens；回测每票首次注册） |
| `_pendingTokenStatusUpdates` | Array<{experimentId,tokenAddress,status}> | 入队序保留 |
| `_signalMetaAcc` | Map<signalId, object> | **每信号累计全量 metadata**（buffer 生命周期内不清理；跨批 flush 后 update 仍带初始键——T240 事故 bt-v328 29/570 丢键修复） |
| `_flushChain` | Promise\|null | inflight flush 串行化 |

### 3.2 入队与 metadata 合并算法

- `addSignalInsert(dbData)`：`push(dbData)`；若 `dbData && dbData.id && dbData.metadata`：`prev = acc.get(id) || {}`；`acc.set(id, {...dbData.metadata, ...prev})`（若理论上有先到的 update 元数据，update 键优先）。
- `addSignalUpdate(signalId, updateData)`（逐字节语义）：
  1. 若 `updateData.metadata` 为真值（对象；源码注释契约 `toDatabaseFormat` 的 metadata 恒对象）：
     - `insertRow = _pendingSignalInserts.find(r => r.id === signalId)`；若命中且 `insertRow.metadata`：
       `merged = {...insertRow.metadata, ...updateData.metadata}`；`insertRow.metadata = merged`（**就地改待插行**）；`updateData = {...updateData, metadata: {...merged}}`。
     - `acc = _signalMetaAcc.get(signalId) || {}`；`mergedAcc = {...acc, ...updateData.metadata}`；`_signalMetaAcc.set(signalId, mergedAcc)`；`updateData = {...updateData, metadata: {...mergedAcc}}`。
     - 注意：此为**浅合并**（顶层键覆盖；嵌套对象不深合并，update 的嵌套值整块覆盖 insert 的嵌套值）。
  2. 与 `_pendingSignalUpdates` 中同 `signalId` 已有项合并：
     - 若 `updateData.metadata && existing.updateData.metadata`：`existing.updateData = {...existing.updateData, ...updateData, metadata: {...existing.updateData.metadata, ...updateData.metadata}}`（非 metadata 字段新覆盖旧；metadata 浅合并旧→新）。
     - 否则 `existing.updateData = {...existing.updateData, ...updateData}`。
     - 若不存在：`push({signalId, updateData: {...updateData}})`。
- 无 metadata 的 update（如仅 `{executed:true}`）：不触碰 insertRow/acc；同 id 合并时旧 metadata（若有）保留（因新对象无 metadata 键不覆盖旧键）。
- `pendingCount` = 六个 pending 数组 length 之和（getter）。

Node 实测（2026-12-24，`dbWriteRetryBaseMs:0`，mock db）：
- 入队：`addSignalInsert({id:'s1',metadata:{price:100,strategyId:'x'}})`；`addSignalUpdate('s1',{metadata:{a:1},executed:false})`；`addSignalUpdate('s1',{metadata:{a:2,b:3}})` → `pendingCount=2`（1 insert + 1 merged update）。
- flush 后写调用恰 2 次，顺序：
  1. `insert strategy_signals` rows `[{"id":"s1","metadata":{"price":100,"strategyId":"x","a":2,"b":3}}]`
  2. `update strategy_signals` payload `{"metadata":{"price":100,"strategyId":"x","a":2,"b":3},"executed":false}`，eq `[["id","s1"]]`
- stats：`{signalsInserted:1, tradesInserted:0, snapshotsInserted:0, signalsUpdated:1, analysesUpserted:0, tokensInserted:0, tokenStatusUpdated:0, durationMs:1, errors:[]}`
- info 日志逐字：`flush 完成 | signals=1, trades=0, snapshots=0, signalUpdates=1, analyses=0, tokens=0, tokenStatus=0 | 用时 1ms`（`durationMs` 随墙钟）。

### 3.3 `flush(experimentId)` 串行化与 swap 语义

```
async flush(experimentId):
  while (this._flushChain) await this._flushChain;      // 等此前 inflight 批完成（正常时零等待）
  batch = { signalInserts: this._pendingSignalInserts, tradeInserts: ..., snapshotInserts: ...,
            signalUpdates: ..., tokenInserts: ..., tokenStatusUpdates: ... }   // 六个引用整体摘走
  this._pending* = []                                    // 同步 swap，无 await（微秒级）
  this._flushChain = new Promise(r => release = r)
  try { return await this._doFlush(batch, experimentId) }
  finally { release(); this._flushChain = null }
```

- **swap-then-write**：flush 开头同步摘走全部 pending 再写库；flush 挂起期间的新 `add*` 落新数组，属于下一批（单测 A）。调用方可以 fire-and-forget（引擎段边界）或 `await`（尾部/停机收尾；`await flush()` 返回时本调用时点之前的所有 pending 连同此前的 inflight 批都已写完——单测 C）。
- **串行化**：并发 flush 排队（单测 B：A 批先于 B 批；B 批 signals INSERT 先于 B 批 UPDATE 全序保持）。
- **同批性前提**（码注，勿破坏）：引擎每 tick drain inflight 评估，signal 的 insert+update 恒同 tick 入队 → 同一 pending 批 → `addSignalUpdate` 的「合并进 pending insert 行」锚点不受 swap 影响；跨批分离（insert 已 flush）仍由 `_signalMetaAcc` 累积器兜住（单测 H：跨批 update 携带初始键 + 后写键覆盖）。
- 异常：`_doFlush` 意外抛错 → finally 释放 `_flushChain` 后向上传播（`_dbCallWithRetry` 本身不抛错，见 §3.5；真正抛错来自 mock/客户端同步异常或代码 bug）；引擎段边界 fire-and-forget 带 `.catch(err => logger.error(... '段边界异步 flush 意外异常: ...'))`，尾部/停机 `await flush()` 抛错则回放失败（终态 failed）。

### 3.4 `_doFlush(batch, experimentId)` 四阶段全序

stats 对象字段顺序（返回值）：`{signalsInserted, tradesInserted, snapshotsInserted, signalsUpdated, analysesUpserted, tokensInserted, tokenStatusUpdated, durationMs, errors}`；初始全 0 / `errors: []` / `durationMs:0`。`errors` **从未被填充**；`analysesUpserted` **恒 0**（`_batchUpsert` 存在但 `_doFlush` 不调用，见 §3.7）。

1. **阶段一 — 信号 INSERT**：`batch.signalInserts.length > 0` → `stats.signalsInserted = await _batchInsert('strategy_signals', batch.signalInserts, experimentId)`。**必须先行完成**：`trades.signal_id` 外键引用 `strategy_signals`，并行时 trades 可能先到 → FK 23503 整批丢弃。
2. **阶段二 — 其余 INSERT 并行（Promise.all）**：
   - `trades`（`batch.tradeInserts`）→ `stats.tradesInserted`
   - `portfolio_snapshots`（`batch.snapshotInserts`）→ `stats.snapshotsInserted`
   - `experiment_tokens`（`batch.tokenInserts`）→ `stats.tokensInserted`
   - 表间无外键依赖；空数组跳过。
3. **阶段三 — 信号 UPDATE**：`batch.signalUpdates.length > 0` → `stats.signalsUpdated = await _batchSignalUpdates(batch.signalUpdates, experimentId)`（等 INSERT 完成，否则 UPDATE 找不到行）。有界并发 worker pool。
4. **阶段四 — token 状态 UPDATE**：`batch.tokenStatusUpdates.length > 0` → `stats.tokenStatusUpdated = await _batchTokenStatusUpdates(...)`；**按入队序串行**（同 token monitoring→bought→sold→bought 多轮迁移保序；且必须等 experiment_tokens INSERT 落地，否则 UPDATE 空匹配）。
5. `stats.durationMs = Date.now() - _flushT0`；若 logger 存在且 `signalsInserted || tradesInserted || snapshotsInserted || signalsUpdated || analysesUpserted || tokensInserted || tokenStatusUpdated` 任一为真 → info 日志：
   `flush 完成 | signals=${signalsInserted}, trades=${tradesInserted}, snapshots=${snapshotsInserted}, signalUpdates=${signalsUpdated}, analyses=${analysesUpserted}, tokens=${tokensInserted}, tokenStatus=${tokenStatusUpdated} | 用时 ${durationMs}ms`
   （全 0 时不打日志；空批 flush 返回全 0 stats、零写调用——单测 E）。

各表 DB 写形状（PostgREST）：

| 操作 | 调用形状 |
|---|---|
| 批量 INSERT | `supabase.from(table).insert(batch)`（batch 为行数组） |
| 单条降级 INSERT | `supabase.from(table).insert([record])` |
| 信号 UPDATE | `supabase.from('strategy_signals').update(updateData).eq('id', signalId)` |
| token 状态 UPDATE | `supabase.from('experiment_tokens').update({status: u.status, updated_at: new Date().toISOString()}).eq('experiment_id', u.experimentId).eq('token_address', u.tokenAddress)` |
| 批量 UPSERT（当前无调用方） | `supabase.from(table).upsert(batch, {onConflict})` / 单条 `upsert([record], {onConflict})` |

### 3.5 瞬断错误分类与重试（`isTransientDbError` + `_dbCallWithRetry`）

`isTransientDbError(err)` 判定顺序（逐字；`msg = String(err.message || err)`；`code = err.code != null ? String(err.code) : ''`；`status = Number(err.status || err.statusCode || 0)`）：

1. `!err` → `false`。
2. `/^(22|23)/.test(code)` → `false`（PostgreSQL 220xx/23xxx 数据/约束/类型错误，**优先于 msg 匹配**，即使 message 含 timeout 也不重试）。
3. `/^PGRST/.test(code) && !/timeout/i.test(msg)` → `false`（PGRST 确定性错误；但 msg 含 timeout 的 PGRST 继续走后续规则）。
4. `code === '57014'` → `true`（statement timeout）。
5. `status === 408 || status === 425 || status === 429 || (status >= 500 && status < 600)` → `true`。
6. `msg` 匹配 `/fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|socket hang up|UND_ERR|aborted|network|请求超时|超过 72 秒|timeout|timed out/i` → `true`。
7. 否则 `false`。

Node 实测（`_dbCallWithRetry`，mock 恒返回 error，`dbWriteMaxAttempts=4`、`retryBaseMs=0`）：

| 错误对象 | 判定 | attempts（调用次数） |
|---|---|---:|
| `{message:'fetch failed'}` | transient | 4 |
| `{message:'x',code:'23505'}` | 非 transient（23xxx） | 1 |
| `{message:'timeout',code:'PGRST000'}` | transient（msg 含 timeout 绕过 PGRST 排除） | 4 |
| `{message:'timeout',code:'PGRST500'}` | transient | 4 |
| `{message:'x',code:'57014'}` | transient | 4 |
| `{message:'x',status:429}` | transient | 4 |
| `{message:'x',status:500}` | transient | 4 |
| `{message:'x',status:400}` | 非 transient | 1 |
| `{message:'request aborted'}` | transient（aborted） | 4 |
| `{message:'column does not exist',code:'42703'}` | 非 transient | 1 |

`_dbCallWithRetry(fn, {op, table, experimentId})`：

- 循环 `attempt = 1..maxAttempts`：`try { res = await fn(); err = res && res.error ? res.error : null; if (!err) return {ok:true,error:null,attempts:attempt}; lastError = err } catch(e) { lastError = {message: e?.message ?? String(e), code: e?.code, status: e?.status} }`（**客户端 throw 同样进重试流程**——单测 P）。
- 若 `!isTransientDbError(lastError) || attempt >= maxAttempts` → 返回 `{ok:false,error:lastError,attempts:attempt}`。
- 否则 WARN 日志 `${op} ${table} 瞬断重试 ${attempt}/${maxAttempts}: ${lastError.message}`；延迟 `Math.min(4000, base * 2^(attempt-1))`（>0 时 sleep）。循环结束兜底返回 `{ok:false,error:lastError,attempts:maxAttempts}`。
- 语义：**中间重试成功只记 WARN，不记 ERROR**（不污染跑批完整性三条的 ERROR 计数）；最终失败由调用方记 ERROR。

### 3.6 各批量写函数与失败/降级语义

**`_batchInsert(table, records, experimentId)`**：

- `limit = batchLimitFor(table)`（`strategy_signals` 100，其余 500）；按顺序切批（`records.slice(i,i+limit)`），`batchNo = floor(i/limit)+1`。
- 每批 `_dbCallWithRetry(() => supabase.from(table).insert(batch), {op:'批量插入',table,experimentId})`。
  - `ok` → `inserted += batch.length`；continue。
  - 失败：**无条件**记 ERROR：`批量插入 ${table} 失败: ${error.message} (batch ${batchNo}${attempts>1 ? `，已尝试${attempts}次` : ''})`。
  - 若 `isTransientDbError(error)` → **不再降级逐条**（网络故障逐条同样失败且放大 N 倍请求），continue 下一批（该批行丢失，但 ERROR 已记）。单测 O：3 次尝试后放弃，3 条 trades → `insertCalls=3`、`tradesInserted=0`、1 条 ERROR 含 `已尝试3次` + 2 条 WARN。
  - 确定性错误 → **降级逐条**（定位坏行）：对 batch 每行 `_dbCallWithRetry(() => insert([record]), {op:'单条插入',...})`；
    - 成功 → `inserted++`；失败 → ERROR：`单条插入 ${table} 失败: ${singleError.message}, id=${record.id}`，并计算 `longCols = Object.entries(record||{}).filter(([,v])=>typeof v==='string' && v.length>50).map(([k,v])=>`${k}(${v.length})`)`，若非空追加 ` | 超 50 字符列: ${longCols.join(' ')}`（T242 诊断：trades 多列 varchar(50) 超长定位；单测 I 实测坏行 `reason(110)` 被点名、好行照常落库）。
- 返回 `inserted`（实际成功行数；坏行静默丢弃但 ERROR 留痕）。
- Node 实测批次：250 条 `strategy_signals` → 批大小 `[100,100,50]`；600 条 `trades` → `[500,100]`，`signalsInserted=250, tradesInserted=600`（单测 J）。
- 确定性批插错误单测 F（**非阻断勘误 #4 精确化**）：首批 insert 报错（error 无 code/message 含 varchar）→ `isTransientDbError` 为 false（message `'value too long for type character varying(50)'` 不匹配任何 transient 正则）→ 降级两条单条均成功 → `signalsInserted=2`、**成功写入 2 次**（`db.writes` 记 2 条 insert）——实际 insert 调用共 **3 次**（1 次失败批插 + 2 次单条）；批级失败仍记 1 条 ERROR（单测 F 未断言 logger，但源码必打）。

**`_batchSignalUpdates(signalUpdates, experimentId)`**：

- `concurrency = Math.max(1, Math.min(this._signalUpdateConcurrency, signalUpdates.length))`（单条即 1；空数组不进本函数）。
- 共享 `nextIdx=0`；启动 `concurrency` 个 worker：循环 `idx = nextIdx++`，越界 return；取 `{signalId, updateData}`；`_dbCallWithRetry(() => supabase.from('strategy_signals').update(updateData).eq('id', signalId), {op:'更新信号',table:'strategy_signals',experimentId})`；成功 `updated++`；失败 ERROR：`更新信号失败: ${r.error.message}, signalId=${signalId}${r.attempts>1 ? `（已尝试${r.attempts}次）` : ''}`。
- `await Promise.all(workers)`；返回 `updated`。
- 单测 L：40 条更新、并发配置 4 → 全部成功且峰值并发 ∈ (1,4]；单测 K：前 3 次 fetch failed、第 4 次成功 → 4 次调用、WARN、0 ERROR、`signalsUpdated=1`；单测 M：42703 确定性 → 1 次调用、1 ERROR、无 WARN（另一条 good 成功 → updated=1，总调用 2）。

**`_batchTokenStatusUpdates(tokenStatusUpdates, experimentId)`**：

- 严格 `for...of` 串行（不并发）；每项 `_dbCallWithRetry(() => supabase.from('experiment_tokens').update({status:u.status, updated_at:new Date().toISOString()}).eq('experiment_id',u.experimentId).eq('token_address',u.tokenAddress), {op:'token status UPDATE',table:'experiment_tokens',experimentId})`。
- 失败 ERROR：`token status UPDATE 失败: ${u.tokenAddress} → ${u.status}: ${r.error.message}`；成功 `updated++`；不中断后续（与直写 updateTokenStatus 吞错返回 false 语义一致）。
- `updated_at` 取当前墙钟 ISO（每秒条更新时各取一次）——对拍需冻结时钟或排除该字段。

**`_batchUpsert(table, records, onConflict, experimentId, maxRetries=3)`（当前无调用方）**：

- 批大小固定 `BATCH_INSERT_LIMIT=500`（不走 `batchLimitFor`）；每批最多 `maxRetries` 次（缺省 3）`upsert(batch,{onConflict})`，失败每次记 ERROR `批量 upsert ${table} 失败 (尝试 ${attempt}/${maxRetries}): ${msg} (batch ${batchNo})` 并 `sleep(500*attempt)`；耗尽后记 ERROR `批量 upsert ${table} 重试耗尽，降级单条: ...`，逐条 `upsert([record],{onConflict})` 失败 ERROR `单条 upsert ${table} 失败: ${msg}, token=${record.token_address}`，成功 `upserted++`。
- 与 `_dbCallWithRetry` 不同：这里不区分瞬断/确定性（任何 error 都重试）；`grep` 全仓无调用点（仅定义）；M2 可移植为独立工具函数或按 Lead 裁定省略（§8 OQ-7）。

### 3.7 失败语义汇总与 M2 所需 fail-loud 行为

JS 现状：**`flush` 本身对 DB 写失败不抛错**（所有 `_dbCallWithRetry` 吞 error 返回 `{ok:false}`；`_batchInsert`/`_batchSignalUpdates`/`_batchTokenStatusUpdates` 记 ERROR 后继续；`_batchUpsert` 同理）；只有 `_doFlush` 自身意外异常/客户端同步 throw 逃出 `_dbCallWithRetry` 才 reject。`stats.errors` 恒 `[]`，调用方不能靠返回值发现失败。

对拍/验收口径（跑批器完整性三条依赖日志而非返回值）：
- **瞬断重试成功**：只出 WARN `瞬断重试`，**不得**出 `[ERROR]`。
- **瞬断重试耗尽（INSERT）**：出 1 条 ERROR `批量插入 <table> 失败: ... (batch N，已尝试K次)`；不逐条降级；该批行丢失。
- **确定性 INSERT 错**：批级 ERROR 1 条 + 每条坏行单条 ERROR（含 `id=` 与超长列诊断）；好行照常落库。
- **信号 UPDATE 失败**：每条 ERROR `更新信号失败: ..., signalId=...`。
- **token status UPDATE 失败**：每条 ERROR `token status UPDATE 失败: ...`。
- **任何 ERROR 行**：实验 Logger 格式带 `[ERROR]`（`[timestamp] [ERROR][module][expId] ...`），跑批器 `grep -c '[ERROR]'` 必须为 0 才算任务成功。因此 M2 Rust 写缓冲必须保证：① 重试成功路径只 WARN；② 最终失败必须逐次打带 `[ERROR]` 的等价日志（文本关键字与计数语义一致）；③ 不得把失败静默为 INFO/WARN 或塞进返回值了事（fail-loud 在日志层，对应 JS 现有行为）；④ 尾部 `await flush()` 后若仍有失败，日志 ERROR 已产生 → 跑批器判 FAIL（即使进程退出码 0）；⑤ 引擎外部 `回放执行失败`/`回放代币落库失败`/`因子门异常` 等关键字计数也须由 M2 引擎侧保持（§5）。
- **若 Rust 想改成真抛错**：会改变 JS 语义（失败批后仍继续后续阶段/后续批次），不得自行改变；如需 fail-fast 应提议给 Lead（§8 OQ-8）。

**与回测结束/停机的 flush 顺序（必须逐字保持）**：

1. 主循环（`BacktestEngine._runMainLoop`）尾部：stall 追赶扫描（若启用）→ `_buyDebouncer.advance(lastTickTs + 10min)` → `_sellConfirmDebouncer.advance(lastTickTs + _maxSellDebounceMs + 1)` → `await Promise.all(_inflightEvals)` → `await _consumeGraduationEvents(Infinity)` → `await _forceSellAllRemaining()`（强平产生的 trade/signal 也进 buffer）。
2. **尾部 await flush**：`if (_writeBufferEnabled && _writeBuffer && pendingCount > 0) await _writeBuffer.flush(experimentId)`（在打「回放完成」与置 completed **之前**；抛错则回放失败终态 failed）。
3. `logger.info ... ✅ 回放完成 ...`；`completedSuccessfully = true`。
4. 离开 `try/finally`：`finally` 段写终态 `_updateExperimentStatus('completed'|'failed')` 并置 `_finalStatusSet`；仅 `completed && _finalStatusSet` 时计算并写 `experiments.stats`（此时 trades 已全部落库，`getTrades` 可读全）。
5. 周期段边界：每处理 5000 ticks 时若 `pendingCount > 0` 调 `flush(experimentId).catch(err => logger.error(... '段边界异步 flush 意外异常: ...'))`——**无 await**（fire-and-forget；内部串行链保证顺序，尾部 await 等待其完成）。
6. 中途停机 `BacktestEngine.stop()`：若 `! _finalStatusSet` 且 `pendingCount > 0` → `await _writeBuffer.flush(experimentId)` 再 `super.stop()`（写 stopped；flush 失败原样上抛 → 信号处理器留痕后退出，stopped 不落库提示停机不完整）；已终态后到达的停机信号只置本地标志不再 flush。
7. `backtest.writeBufferEnabled === false`（**B6 修正，逐项对照 JS；关闭缓冲仅调试用**）：
   - **信号 UPDATE 静默丢弃（无任何直写路径）**：`_bufferSignalUpdate(signalId, updateData)` 在关闭时是**空操作**（`if (!signalId) return; if (_writeBufferEnabled && _writeBuffer) addSignalUpdate(...); // else 注释「无直写路径（缓冲关闭仅调试用）」`）。`_updateSignalStatus`（写 `{executed: status==='executed', metadata:{execution_status, execution_reason?, execution_error?}}`）与 `_updateSignalMetadata`（写 `metadata` 增量 + 可选 `gmgn_security_raw_data/gmgn_token_info_raw_data`）全部转发它，另有 `burstCooldownArm` 等 `_bufferSignalUpdate` 调用 → 关闭缓冲时**这些终态/门层 metadata/归因段全部不落库**（signal 行保留 insert 时的初值；executed 状态/execution_status/失败原因/gateLayer/cheatCheck/buyPoint 等缺失）。
   - **直写的只有以下五类**：
     1. **信号 INSERT**：`await tradeSignal.save()`（买/卖/强平信号各自 try/catch；失败 ERROR 文案分别 `信号保存失败 | ${symbol} ${msg}`（BuyEval/SellEval）、`强平信号保存失败 | ${tokenAddress} ${msg}`（BacktestEngine），并 return/continue）。
     2. **trades INSERT**：仅成功交易 `await trade.save()`（`executeTrade` 成功分支；失败交易在任何模式下都不落表——`markAsFailed` 后直接返回）；`trade.save()` 抛错向上传播到 `_executeBuy`/`_executeSell` 的 catch → ERROR `异常(回放) | ${msg}`。
     3. **experiment_tokens INSERT**：`await this.dataService.saveToken(experimentId, {...})`。`ExperimentDataService.saveToken` **内部 catch 所有 DB error**（唯一冲突 23505 返回 true），打日志到**独立 logger** `logs/experiment-data-service-<date>.log`（`experimentId:'data-service'`，`保存代币失败:`），返回 `false`；调用方 `_registerToken` 不检查返回值 → **实验日志无 ERROR**、失败 token 行丢失、无重试/批处理（`_registerToken` 外层 catch 的 `回放代币落库失败 | ...` 仅在 saveToken 意外 throw 时触发，正常 DB error 不会）。
     4. **experiment_tokens 状态 UPDATE**：`await this.dataService.updateTokenStatus(experimentId, addr, 'bought'|'sold')`。同样内部 catch（日志到 data-service logger，`更新代币状态失败:`），返回 false，调用方不检查 → **实验日志无 ERROR**、状态更新丢失、无重试（`updated_at` 用 `new Date().toISOString()`）。
     5. **portfolio_snapshots INSERT**：`await super._createPortfolioSnapshot()`（直插 DB；失败用 `this._logger.error('创建投资组合快照失败',{error})` → 写实验日志 `[ERROR]`；成功 info `投资组合快照已创建`；`snapshot_time/metadata.timestamp` 用 `new Date().toISOString()` 真实时钟而非虚拟时间——与缓冲版 `snapshotTime` 虚拟时间不同）。
   - 尾部无 buffer flush（`pendingCount` 恒 0）；统计仍读 DB（因信号终态/metadata 丢、token 状态失败不可见，关闭缓冲时统计与完整性三条的意义不同：`[ERROR]` 只覆盖信号/交易/快照直写失败，不覆盖 saveToken/updateTokenStatus）；`writeBufferEnabled=false` 的回测历史信号页看不到执行终态与门层归因（现状 quirk，不得在 Rust 顺手补直写 UPDATE；如需修复须 Lead 另裁，§8 OQ-8）。
   - fixture `bt.write_buffer.disabled_paths` 必须覆盖：关闭缓冲下 ①信号 insert 落库但后续 update 缺失（signal 行无 executed/execution_status/gateLayer）、②trade.save 成功/失败路径、③saveToken/updateTokenStatus 失败只写 data-service logger 且实验日志无 ERROR、④snapshot 直写 ERROR 文案与真实时钟。

**测试锚**：`test/_test_backtest_write_buffer_async.cjs`（50 断言，2026-12-24 本机通过；覆盖 A–P + G 引擎源码锁含「尾部与停机两处保留 await flush」计数=2）。无陈旧红。

### 3.8 外部依赖注入点与零 DB 单测策略

- 注入：`supabase` 客户端（仅四类方法调用）、`logger`、三个 opts（重试次数/退避基值/并发帽）。时钟仅 `durationMs`、token status `updated_at`、重试 sleep。
- 零 DB 单测：mock supabase（可控 `pause()/resume()` 门、注入 error、统计并发峰值、记录写顺序）；Rust 设计 `WriteSink` trait（`insert(table, rows) -> Result<(), DbError>`、`update_signal(id, payload)`、`update_token_status(...)`、`upsert(...)`）+ `Clock`/`Sleeper` trait（单测 0ms sleep）→ `BacktestWriteBuffer` 纯状态机可完全确定性测试（含 swap/queue/retry 计数/日志序列）。
- 对拍注意：`durationMs`、`updated_at`、日志时间戳为墙钟；`savedAt`/`calculatedAt` 同理。对象键序不纳入比较（README 契约：对象键序无关）。
- 测试锚：`test/_test_backtest_write_buffer_async.cjs`（50 断言，2026-12-24 通过；零 DB mock supabase）。

### 3.9 Fixture 录制需求（backtest write buffer）

| fixture id | 内容 | 断言 |
|---|---|---|
| `bt.write_buffer.opts_coercion` | §3.1 实测表全组合：`dbWriteMaxAttempts` `'3'`/`'2'`/`true`/`null`/`0`/`-1`/`1.5`/`false`/`[]`/undefined；`dbWriteRetryBaseMs` `'250'`/`null`/`false`/`-1`/`'abc'`/`true`/`''`/undefined/`1.5`/`3.5`；`signalUpdateConcurrency` `'4'`/`true`/`null`/`0`/`3.5`/`false`/`''`/undefined | 三个内部字段值逐项与 JS 实测一致（含 `'2'` 下 `_dbCallWithRetry` 总调用 2 次；retryBase `1.5`/`3.5` 保留原值） |
| `bt.write_buffer.disabled_paths` | `writeBufferEnabled=false`：信号 INSERT + 后续状态/metadata update；`saveToken`/`updateTokenStatus` 失败；快照直写失败/成功（冻结时钟） | 信号 update 全部缺失；saveToken/updateTokenStatus 失败只写 data-service logger（实验日志无 ERROR、返回 false 调用方不知）；trade.save 成功/失败传播；snapshot 真实时钟与 ERROR 文案 |
| `bt.write_buffer.queue_swap` | 操作序列（insert s1 → pause flush → add s2 → resume → flush；并发 flush A/B） | 写入顺序、batch 内容、pendingCount、stats、`_flushChain` 清空 |
| `bt.write_buffer.meta_merge` | 同批 insert+update、跨批 update 两次、无 metadata update、insert 无 metadata | insertRow.metadata / update payload 的全量键集与值（含初始键保留、后写覆盖） |
| `bt.write_buffer.batch_sizes` | 250 signals + 600 trades + 600 snapshots + 600 token inserts | 批序列 `[100,100,50]` / `[500,100]`、inserted 计数 |
| `bt.write_buffer.retry_table` | §3.5 十类错误对象（含 thrown Error） | `ok/attempts`、WARN/ERROR 文案与次数、延迟序列（base→min(4000, base*2^(n-1))） |
| `bt.write_buffer.fail_downgrade` | batch 确定性错 + 单条成功/失败（含 >50 字符列） | inserted 计数、ERROR 文案（含 `id=bad` 与超长列）、好行落库 |
| `bt.write_buffer.transient_exhausted` | 批插瞬断耗尽（maxAttempts=3） | 不降级、3 次调用、1 ERROR + 2 WARN |
| `bt.write_buffer.update_pool` | 40 条更新并发 4、失败混合 | maxActive ≤ 4 且 >1、updated 计数、ERROR 逐条 |
| `bt.write_buffer.token_status_order` | 同 token 多轮迁移序 + 一条确定性失败 | 串行入队序、updated_at 字段（冻结时钟）、失败继续后续 |
| `bt.write_buffer.empty_flush` | 空 pending | 全 0 stats、零写调用、无日志 |

### 3.10 Rust crate 映射与切片建议

- 归属 `richer-backtest::write_buffer`（纯状态机+批处理+重试判定）；DB 适配 `richer-supabase` 或 `richer-backtest::write_buffer::supabase_sink`。
- 切片（→M2-T7，见 §0.1）：
  1. **W1 纯逻辑**：构造 opts `Number()` 强转表（§3.1）、`is_transient_db_error`（判定顺序精确）、metadata 累计/合并（含跨批）、批次切分与 stats、flush 队列状态机（用 `WriteSink` trait；`DbError{message,code,status}` 字段须保留以复刻分类/日志文案）。
  2. **W2 执行器**：阶段全序（插入依赖）、有界并发 worker pool（tokio Semaphore 或固定 worker，注意与 JS 相同的「任意时刻活跃 ≤ 并发帽」语义）、重试 sleep（`Sleeper` trait）、日志四类文案。
  3. **W3 集成**：与 M2 回放主循环的段边界 fire-and-forget / 尾部 await / 停机 await 接线（§3.3 前提：每 tick drain 后同批 insert+update；M2 Rust 必须保持同一入队时机，否则 metadata 合并锚点失效——但 `_signalMetaAcc` 可兜底跨批）；含 `writeBufferEnabled=false` 的直写/静默丢弃 quirk（§3.7 第 7 条，fixture `disabled_paths`）。
- 依赖：`serde_json`、`tokio`（并发/定时）、可选 `async-trait`、日志写入接口；不得在核心状态机里绑 tokio 以保证单测确定性（可提供同步/异步两层）。

### 3.11 OPEN-QUESTION（BacktestWriteBuffer）

- **WB-OQ-1（失败返回语义，默认）**：默认**照搬 JS**：`flush` 不因 DB 失败 reject，靠 ERROR 日志 + 跑批器完整性三条计数判败；重试成功只 WARN；确定性/瞬断耗尽按 §3.6 日志与降级语义。改为结构化返回/fail-fast 属行为变更，需 Lead 另裁。
- **WB-OQ-2（`_batchUpsert` 去留，默认）**：默认保留纯移植（不进 `_doFlush`，`grep` 全仓无调用）；省略需 Lead 确认。其 `maxRetries=3` 是**最多 3 次尝试**（loop 1..3，参数名与语义不一致，照 JS）。
- **WB-OQ-3（`updated_at` 与墙钟，默认）**：token status update 的 `updated_at` 取 `new Date().toISOString()`；Rust 注入 `Clock`，对拍冻结时钟或排除该列。
- **WB-OQ-4（并发 worker 调度顺序，默认）**：JS worker pool 完成序不保证；Rust 只保证「每个 signalId 至多一条 update、内容与计数一致、并发≤帽、请求集合相同」，不得对完成顺序做对拍断言。
- **WB-OQ-5（`errors` 字段/`analysesUpserted`，默认）**：默认保持 `errors: []`、`analysesUpserted: 0` 逐位对拍（README 非浮点字段逐位一致）；填充 `errors` 会破坏对拍，需 Lead 修订基线后才可改。
- **WB-OQ-6（`writeBufferEnabled=false` 路径，默认）**：默认**逐字复刻 JS 现状**（信号 update 静默丢弃；直写失败语义见 §3.7 第 7 条）；Rust 不得自行补直写 UPDATE 或改 `saveToken/updateTokenStatus` 吞错行为——如需修复，须先改 JS/用户裁定并登记 divergence（fixture `bt.write_buffer.disabled_paths` 锁定现状）。

---

## 4. 统计口径：`ExperimentStatsService`、回合 PnL、小时/周统计

### 4.0 统计严格对拍默认口径（Lead 2026-12-24 裁定，B9 闭合）

以下为**唯一默认、可直接实现与验收**，不再以未决 OQ 阻塞 ST1/ST2/ST3：

1. **固定 `TZ=UTC`**：所有 JS oracle 采集/回放命令与 Rust 运行环境/测试强制 `TZ=UTC`；时间串一律解析为 UTC epoch ms；fixture 中所有时间必须带显式偏移（`Z` 或 `+00:00`）；**禁止**无偏移时间串进入 fixture（若真实历史行出现无偏移串，按 `TZ=UTC` 语义解析，不得按运行机本地时区）。带偏移串在 UTC+8 与 UTC 环境结果相同（已测）。
2. **数字格式化/locale 与 JS Node 默认一致，禁止依赖运行环境 locale**：
   - 数值格式化（`toFixed`/`toPrecision`/`parseFloat`/`Number`/日志格式化/JSON 数字）以 `richer-core::jsnum` 为唯一语义源（`to_fixed`、`parse_float`、`number_to_string` 等；ST1 验收前须确认 M1 `jsnum` 修复状态，见 §6 风险）。
   - `localeCompare` **仅用于已记录的排序点**（`ExperimentStatsService.calculateTokenPnL` 与 `attributeRounds` 三级排序的 `String(a.id).localeCompare(String(b.id))` 终极 tie）且输入固定：fixture 的 id 使用真实小写 UUID（`[0-9a-f-]`）；QA 实测本机 default/en-US/zh-CN 2000 对随机 UUID 及 `b1/s1/aaa1/zzz9` 下 `localeCompare` 与码点/UTF-8 字节序完全一致 → **Rust 默认按固定码点/UTF-8 字节序比较，不查询运行环境 locale**；任何非 UUID（含大写字母、`_`、非 ASCII 等可能触发 ICU 排序分歧的值）必须先录 JS 实测固定顺序/映射，不得依赖 182 宿主 locale（§8 ST-OQ-2 已闭合）。
3. **ST-OQ-3 默认（TZ=UTC）**：见第 1 条；Rust 不使用本地时区；fixture 只用 `Z`/`+00:00`；`new Date(x)` 对带偏移串与 Rust 解析结果必须逐毫秒相等；无偏移串不入 fixture。
4. **ST-OQ-4 默认（DB 分页确定序）**：统计取数 `getTrades` 的严格对拍默认查询形状为**确定序**：
   `supabase.from('trades').select('*').eq('experiment_id', id).order('created_at', {ascending:true}).order('id', {ascending:true}).range(offset, offset+999)`（`created_at` 业务主序 + **`id` 确定序 tie**；每页 1000，offset 翻页；逻辑等价 `ORDER BY created_at ASC, id ASC`，也可用等价的 id 确定序分页实现但必须产出同一序列）。
   - `tokenAddresses` 首次出现序、每票 `tradesData` 传入子集顺序与浮点累加序均以该确定序结果为准。**确定序默认固定为 `(created_at ASC, id ASC)`**（以 `id` 消除同刻平手；若改纯 `id ASC` 主序虽也是确定序，但会改变 `tokenAddresses` 首现序与浮点累加序，故不采用；任何 DB 分页实现必须产出与此相同序列）。
   - **divergence 登记**：JS 源码现行仅 `.order('created_at', {ascending:true})` 无 `id` 次级键（单测源码锁 E1 只锁内存 comparator，不锁查询）；跨页同 `created_at` 时 Postgres 无确定序。严格对拍 fixture 必须保证同刻行不跨页（单页或唯一 `created_at`），使 JS 现行查询与确定序 oracle 逐位一致；跨页同刻场景以确定序 oracle 为准，JS 冻结前由 Lead/PM 安排同步或登记 divergence。不得因该风险擅自在 JS 改查询（本 spec 不改 JS）。
   - 内存内三级排序（`created_at||executed_at` → `executed_at||0` → `id`）**不变**。
   - **182 A/B 残余风险（QA §8.3.7，已登记）**：确定序 `(created_at,id)` 与 JS 现行无 id tie 在「>1000 行且同刻跨页」时可能取数集合不同（单页同刻由内存三级 comparator 吸收）；单任务 A/B 若遇该形状需按 divergence 说明复跑/登记，非 spec 缺口。
5. **ST-OQ-5 默认（逐字复刻两套 JS 阈值）**：**同时逐字复刻**：官方 `ExperimentStatsService.calculateTokenPnL` 尘阈值 `<= 1e-8`（弹出队列）、回合归因 `attributeRounds` 尘阈值 `<= 1e-11`、CLI 对账容差 `EPS=1e-9` 超差 throw。测试 34 **固化当前分歧**（官方 `-0.5` vs 归因 `-0.499999995`，差 `4.999999969612645e-9`），不再有「必须二选一」阻塞；只有用户另行裁定统一阈值时才允许同时改 JS 与 Rust（并重录 fixture/台账）。
6. **验收执行**：§7 测试 29–35、37 及 `bt.stats.*`/`bt.round_pnl` fixture 在 `TZ=UTC` 下运行；fixture 时间全带偏移、id 用 UUID、DB 响应按确定序单页或无跨页同刻；确定性字段（8 数值 + 计数/字符串）按 README 严格对拍（非浮点逐位、浮点 abs/rel ≤1e-9），`calculatedAt`/日志时间戳/`updated_at` 等墙钟字段冻结或排除；分歧与 quirk（`totalReceived` 含 remainingCost、1e-8 vs 1e-11）按本文锁定，不接受「运行环境 locale/TZ」作为差异来源。

### 4.1 `ExperimentStatsService`（官方收益统计，回测结束写 `experiments.stats`）

#### 4.1.1 入口与 DB 查询形状

- 构造：`new ExperimentStatsService()` → `this.supabase = dbManager.getClient()`（service key；**构造即取 DB 客户端** → 纯函数单测必须 `Object.create(ExperimentStatsService.prototype)` 绕构造，或注入）。
- `calculateExperimentStats(experimentId)`：
  1. `tradesData = await this.getTrades(experimentId)`。
  2. 若 `!tradesData || tradesData.length === 0` → 返回（9 字段，`calculatedAt = new Date().toISOString()`）：
     `{ tokenCount: 0, profitCount: 0, lossCount: 0, winRate: 0, totalReturn: 0, bnbChange: 0, totalSpent: 0, totalReceived: 0, calculatedAt }`
  3. `tokenAddresses = [...new Set(tradesData.map(t => t.token_address))]`（**包含失败交易行**的去重 token；首次出现序 = 分页返回序；严格对拍默认按 §4.0 第 4 条确定序 `(created_at ASC, id ASC)`；fixture 保证无跨页同刻 tie）。
  4. `tokenReturns = tokenAddresses.map(addr => this.calculateTokenPnL(addr, tradesData)).filter(pnl => pnl !== null)`。
  5. `stats = this.calculateStatsFromReturns(tokenReturns)`。
  6. 返回 `{ tokenCount: stats.totalTokens, profitCount: stats.profitCount, lossCount: stats.lossCount, winRate: stats.winRate, totalReturn: stats.totalReturn, bnbChange: stats.bnbChange, totalSpent: stats.totalSpent, totalReceived: stats.totalReceived, calculatedAt: new Date().toISOString() }`。
  7. 任何异常：`console.error(\`计算实验统计数据失败 ${experimentId}:\`, error); throw error`。
- `getTrades(experimentId)` 查询形状：
  - **JS 现行源码**：`pageSize = 1000`；`offset=0`；循环：
    ```
    supabase.from('trades')
      .select('*')
      .eq('experiment_id', experimentId)
      .range(offset, offset + pageSize - 1)
      .order('created_at', { ascending: true })
    ```
  - **严格对拍默认（Lead 裁定 §4.0 第 4 条）**：在 JS 基础上固定 `id` 确定序 tie → 逻辑 `ORDER BY created_at ASC, id ASC`（`.order('created_at',{ascending:true}).order('id',{ascending:true})`），offset 仍 1000；Rust 实现按确定序取数；JS 现行缺 id tie 记为 divergence（单测 E1 源码锁只锁内存 comparator，不受影响）。fixture 保证无跨页同刻 tie，使 JS 现行与确定序 oracle 同结果。
  - `error`：`error.code === '42P01' || error.code === 'PGRST116'` → **返回 `[]`（表不存在语义）**；其它 error → `throw new Error(\`查询交易数据失败: ${error.message}\`)`。
  - `data.length > 0` → `allData = allData.concat(data)`；`offset += 1000`；`hasMore = data.length === 1000`；否则 `hasMore=false`。
  - 风险（已按 §4.0 闭合）：JS 现行仅按 `created_at` 排序 + offset 分页，同刻跨页 Postgres 行序无契约；fixture 必须单页或 `created_at` 唯一/同刻不跨页；对拍以确定序 oracle 为准并登记 divergence，不得擅改 JS。

#### 4.1.2 `calculateTokenPnL(tokenAddress, tradesData)`（纯函数）

逐分支语义：

1. 过滤：`tradesData.filter(t => t.token_address === tokenAddress && (t.status === 'success' || t.trade_status === 'success'))`。
   - 成功判定**只看 `status`/`trade_status`**，不看 `success` 列（`tmp-round-pnl` 显式校验两套字段一致，不一致抛错）。
2. 排序（三级键，事故 pr1b 修复；源码锁单测 E1 锁形状）：
   ```
   (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at))
     || (new Date(a.executed_at || 0) - new Date(b.executed_at || 0))
     || String(a.id).localeCompare(String(b.id))
   ```
   - JS 语义：第一级结果为 `NaN`/`0`（falsy）时落到第二级；第二级 `NaN`/`0` 时落到第三级 `localeCompare`。`created_at` 缺失空串时第一级用 `executed_at`；`executed_at` 缺失时第二级用 `Date(0)`（epoch 0）。三级排序目的是让回测同秒 buy/sell（同 `created_at` 虚拟时间）按真实落库墙钟 `executed_at` 恢复业务执行序，再以 `id` 字典序作终极确定性 tie（`_test_experiment_stats_fifo.cjs` A/B/C 事故反例：0xcc4d…7777 形状 buy 先=-25.05% vs sell 先=+74.95%）。
   - `localeCompare`（**ST-OQ-2 已按 §4.0 闭合**）：仅在此类已记录排序点使用；fixture id 固定为真实小写 UUID（`[0-9a-f-]`），本机 default/en-US/zh-CN 实测与码点/UTF-8 字节序一致；Rust 默认用固定码点/字节比较、**不依赖运行环境 locale**；非 UUID/大写/`_`/非 ASCII 输入须先录 JS oracle 固定序，不得拿运行机 locale 对拍。
   - 日期解析（**ST-OQ-3 已按 §4.0 闭合：固定 `TZ=UTC`**）：带 `Z` 或 `+00:00` 的 ISO 串解析为 UTC epoch ms（本机 UTC+8 与 UTC 同值，实测 `2026-10-04T22:18:20+00:00`/`Z` 均 `1791152300000`）；fixture 所有时间必须带偏移；无偏移串不入 fixture（若历史行无偏移，JS oracle 在 `TZ=UTC` 下解析与 Rust 按 UTC 解析一致；本机 UTC+8 实测无偏移串 `1791123500000` 仅说明宿主依赖，已被默认 TZ=UTC 消除）。无法解析 → `NaN`；`new Date(null)=0`、`new Date(0)=0`。
3. 若过滤后 `tokenTrades.length === 0` → 返回 `null`（`calculateExperimentStats` 过滤掉）。
4. 初始化：`buyQueue=[]`（FIFO）；`totalBNBSpent=0`；`totalBNBReceived=0`。
5. 逐笔遍历：
   - `direction = trade.trade_direction || trade.direction || trade.action`；`isBuy = direction === 'buy' || direction === 'BUY'`。**注意**：凡非 `'buy'`/`'BUY'`（含 `'sell'`、`'SELL'`、`null`、未识别值）一律走卖出分支。
   - **买入分支**：`inputAmount = parseFloat(trade.input_amount || 0)`；`outputAmount = parseFloat(trade.output_amount || 0)`；`unitPrice = parseFloat(trade.unit_price || 0)`。若 `outputAmount > 0`：`buyQueue.push({amount: outputAmount, cost: inputAmount, price: unitPrice})`；`totalBNBSpent += inputAmount`。若 `outputAmount <= 0`（或 NaN）：**该买入整笔跳过**（不入队、不计 spent；unitPrice 只存队列不参与后续 FIFO 计算）。
   - **卖出分支**：`inputAmount = parseFloat(trade.input_amount || 0)`；`outputAmount = parseFloat(trade.output_amount || 0)`；`remainingToSell = inputAmount`；`costOfSold = 0`（计算后未使用）。
     ```
     while (remainingToSell > 0 && buyQueue.length > 0):
       oldest = buyQueue[0]
       sellAmount = Math.min(remainingToSell, oldest.amount)
       unitCost = oldest.cost / oldest.amount
       costOfSold += unitCost * sellAmount
       remainingToSell -= sellAmount
       oldest.amount -= sellAmount
       oldest.cost -= unitCost * sellAmount
       if (oldest.amount <= 0.00000001) buyQueue.shift()     // 1e-8 尘阈值
     totalBNBReceived += outputAmount                          // 无论队列是否够卖
     ```
     - 队列空时（无持仓/超卖）：`remainingToSell` 原样保留，但 `totalBNBReceived += outputAmount` 仍执行（卖所得全额计入票级）。
     - `oldest.cost` 用浮点减法逐步扣减，可能残留极小正/负值。
     - **非数值字符串边界（非阻断勘误 #12，Node 实测 + QA §8.2 精度修正）**：官方用 `parseFloat(x || 0)`，回合归因用 `Number(x || 0)`；`x||0` 先把 `''/false/null/undefined` 变 `0`（两者都得 0），但对非数值字符串分歧：`'"0.5abc"'` → 官方 `parseFloat=0.5`、归因 `Number=NaN`；`'"abc"'` → 两者均 `NaN`。**NaN 传播精确语义**：卖出分支 `remainingToSell = inputAmount` 为 NaN 时 `remainingToSell > 0` 为 false → FIFO while 不执行、buyQueue 原样保留；随后 `totalBNBReceived += outputAmount` 仍执行——**若仅 `input_amount` 非数值而 `output_amount` 合法，`totalBNBReceived` 仍为合法数值**（NaN 只留在 remainingToSell/未消耗队列侧，返回的 `totalReceived` 正常、`remainingCost` 保留队列成本）；只有 `output_amount` 也非数值时 `totalBNBReceived += NaN` 才使 `totalReceived` 变 NaN；买入分支 `outputAmount=NaN` 使 `outputAmount > 0` 为 false → 该买入跳过（不计 spent）。fixture 分开录两例：① input 非法/output 合法；② output 非法。禁止把两者统一成同一解析器（官方保留 parseFloat，归因保留 Number）。
6. 收尾：`remainingCost = Σ buyQueue[i].cost`（未卖部分按买入成本计，不按市价）。
7. 收益：`totalCost = totalBNBSpent || 1`（**spent=0 时分母变 1**）；`totalValue = totalBNBReceived + remainingCost`；`returnRate = ((totalValue - totalCost) / totalCost) * 100`。
8. 返回 `{ returnRate, totalSpent: totalBNBSpent, totalReceived: totalBNBReceived, remainingCost }`（`totalReceived` 仅已实现卖出所得，不含 remainingCost）。

Node 实测数值例（`Object.create` 绕构造，`token_address='0xT'`，`trade_status='success'`，`created_at='2026-10-04T22:18:20+00:00'`；`unit_price=1`）：

| 场景（输入 → 输出） | 实测结果 |
|---|---|
| buy 0.4/31688.0557（executed_at `.417`）→ sell 31688.0557/0.2998（`.420`） | `{returnRate:-25.05, totalSpent:0.4, totalReceived:0.2998, remainingCost:0}` |
| 无买入直接 sell 100/0.5（超卖） | `{returnRate:-50, totalSpent:0, totalReceived:0.5, remainingCost:0}`（spent=0 → 分母 1 → `(0.5-0-1)/1*100=-50`） |
| buy output=0（0.5）被跳过 → buy 0.1/100 → sell 100/0.15 | `{returnRate:49.999999999999986, totalSpent:0.1, totalReceived:0.15, remainingCost:0}`（注意浮点尾数；输出 0 的 buy 不计 spent） |
| buy 0.2/100 → sell 100/0.1（`trade_status:'failed'`） | `{returnRate:0, totalSpent:0.2, totalReceived:0, remainingCost:0.2}`（失败行被过滤；未实现=按成本计 → 0%） |
| buy 1/1 → sell `1-5e-9`/0.5（尘阈值边界） | `{returnRate:-50, totalSpent:1, totalReceived:0.5, remainingCost:0}`（卖后剩 `5e-9 <= 1e-8` → shift，剩余成本清零） |
| buy 0.2/2000 → sell 500/0.10 → sell 1500/0.45（连续两卖） | `{returnRate:175, totalSpent:0.2, totalReceived:0.55, remainingCost:0}`（两笔卖所得均计入） |

#### 4.1.3 `calculateStatsFromReturns(tokenReturns)`（纯函数）

- `totalTokens = tokenReturns.length`
- `profitCount = count(returnRate > 0)`（=0 不计胜也不计负）
- `lossCount = count(returnRate < 0)`
- `winRate = totalTokens > 0 ? profitCount / totalTokens * 100 : 0`
- `totalSpent = Σ t.totalSpent`
- `totalReceived = Σ (t.totalReceived + t.remainingCost)`（**quirk：stats.totalReceived 含未实现持仓成本；命名与单票 `totalReceived` 不同语义**）
- `totalReturn = totalSpent > 0 ? (totalReceived - totalSpent) / totalSpent * 100 : 0`
- `bnbChange = totalReceived - totalSpent`
- 返回 `{totalTokens, profitCount, lossCount, winRate, totalReturn, bnbChange, totalSpent, totalReceived}`。
- Node 实测：`[{returnRate:0,totalSpent:1,totalReceived:1.2,remainingCost:0},{returnRate:-10,totalSpent:2,totalReceived:1.8,remainingCost:0},{returnRate:25,totalSpent:1,totalReceived:0,remainingCost:1.25}]` → `{totalTokens:3, profitCount:1, lossCount:1, winRate:33.33333333333333, totalReturn:6.25, bnbChange:0.25, totalSpent:4, totalReceived:4.25}`；空数组 → 全 0（`totalTokens:0, profitCount:0, lossCount:0, winRate:0, totalReturn:0, bnbChange:0, totalSpent:0, totalReceived:0`）。
- 注意累加顺序（tokenReturns 顺序）影响浮点尾数；对拍用 1e-9 容差或固定输入序（tokenAddresses 首现序）。

#### 4.1.4 回测结束 stats 写入时机与日志协议（`BacktestEngine._runMainLoop` finally 段 L2500-2537）

顺序（必须逐位保持，跑批器依赖）：

1. 主循环结束前：尾部冲刷（stall 追赶、debounce advance、inflight drain、graduation 尾部 drain、`_forceSellAllRemaining()`）→ `if writeBufferEnabled && pendingCount>0: await writeBuffer.flush()`。
2. 日志 `✅ 回放完成，耗时 ... | 初始 ... → 最终 ... BNB | 收益 ... | 信号 X/Y | 交易 ...（成功 ... 失败 ...）| ...`（`completedSuccessfully=true`）。
3. finally：`finalStatus = completedSuccessfully ? 'completed' : 'failed'`；`await _updateExperimentStatus(finalStatus)`；成功置 `_finalStatusSet=true`；日志 `📊 实验终态: ${finalStatus}`（失败日志 `更新实验状态失败: ...`，不置 `_finalStatusSet`）。
4. **仅当 `finalStatus === 'completed' && _finalStatusSet`**：
   - `statsService = new ExperimentStatsService()`；`stats = await statsService.calculateExperimentStats(experimentId)`；
   - `await this._getClient().from('experiments').update({ stats }).eq('id', experimentId)`；若 `error` → `throw new Error(error.message)`。
   - 成功日志（逐字模板，`STATS` 字段来源）：
     `📊 收益统计已写入: ${stats.tokenCount} 票 | 胜率 ${Number(stats.winRate).toFixed(1)}% | 净额 ${stats.bnbChange >= 0 ? '+' : ''}${Number(stats.bnbChange).toFixed(4)} BNB | 收益率 ${stats.totalReturn >= 0 ? '+' : ''}${Number(stats.totalReturn).toFixed(2)}%`
     Node 实测样例（`{tokenCount:3,winRate:33.33333333333333,bnbChange:0.25,totalReturn:6.25}`）：`📊 收益统计已写入: 3 票 | 胜率 33.3% | 净额 +0.2500 BNB | 收益率 +6.25%`；`bnbChange=-0.1234` → `净额 -0.1234`；JS `toFixed` 舍入实测：`(0.005).toFixed(2)="0.01"`、`(1.005).toFixed(2)="1.00"`、`(2.5).toFixed(0)="3"`、`(-2.5).toFixed(0)="-3"`；`-0 >= 0` 为 true → 前缀 `+` 且 `(-0).toFixed(4)="0.0000"`。Rust 必须用 `richer-core::jsnum::to_fixed` 语义逐位对齐。
   - 失败（任何一个异常，包括 `getTrades` 抛错、`update` 返回 error）：日志需为 ERROR 级：`回测结束 stats 计算失败（终态不受影响）: ${statsError.message}`（经 Logger 落 `[ERROR]`）→ 跑批器完整性检查会判任务失败；终态保持 completed 不回滚。**注意**：`calculateExperimentStats` 内部 catch 还会先 `console.error(计算实验统计数据失败 ...)`（走 stderr 进 out 文件，不写实验日志）。
- 对拍固定字段与排序：
  - `experiments.stats` 规范键（固定集合，不可缺/不可多）：`tokenCount, profitCount, lossCount, winRate, totalReturn, bnbChange, totalSpent, totalReceived, calculatedAt`。前 8 个为 number（浮点容差 1e-9 abs/rel；计数/胜率等非浮点也应严格相等）；`calculatedAt` 为墙钟 ISO，对拍排除或冻结时钟。
  - 单票输入排序固定为三级 comparator（§4.1.2）；`tokenAddresses` 顺序固定为 tradesData 首现序（**严格对拍默认按 §4.0 #4 确定序 `(created_at ASC, id ASC)` 分页**；JS 现行仅 `created_at` 升序缺 id tie 为已登记 divergence）；byToken 浮点累加序随该顺序固定。
  - 回合归因（§4.2）byType 表排序：按 `pnl` 降序（`[...byType.entries()].sort((x,y)=>y[1].pnl - x[1].pnl)`）；`rois` 排序升序后中位取 `rois[Math.floor(n/2)]`（偶数取上中位）；`w` 计数 `pnl > 1e-9`；打印格式（4 位 BNB、2 位%、1 位逐轮中位、2 位均值；`padStart` 对齐）见 §4.2。

### 4.2 回合口径盈亏归因 `scripts/tmp-round-pnl.cjs`

#### 4.2.1 纯函数 `attributeRounds(trades, classifyBuy)`

常量与参数：`EPS = 1e-9`；`classifyBuy(buyTrade) -> {type:string, sym?:string} | null`；输入 trades 任意顺序（内部复制排序，不改原数组）。`require` 时零 DB 零网络（CLI 入口才加载 dotenv/dbManager/ExperimentStatsService）。

算法：

1. 排序：与 `ExperimentStatsService` **同一三级 comparator**（`created_at||executed_at` → `executed_at||0` → `String(id).localeCompare`）。
2. `queue = []`（元素 `{tokens, cost, round}`）；`rounds = []`；`spent=0`；`received=0`。
3. 遍历每笔 `t`：`isBuy = t.trade_direction === 'buy' || t.trade_direction === 'BUY'`（注意：这里**只认 `trade_direction`**，不回落 `direction`/`action`；与 `calculateTokenPnL` 的 `direction` 回落不同——`tmp-round-pnl` CLI 前置已按 `status/trade_status` 过滤成功行并喂入）。
   - 买入：`out = Number(t.output_amount || 0)`；`cost = Number(t.input_amount || 0)`；若 `!(out > 0)` continue（引擎同款）；建 `round = {type:'unknown', cost, received:0, soldCost:0, remainingCost:0, pnl:0, roiPct:0}`；`c = classifyBuy(t)`，命中则 `type=c.type` 且若 `c.sym` 传 `sym`；`rounds.push(r)`；`queue.push({tokens: out, cost, round:r})`；`spent += cost`。
   - 卖出：`amt = Number(t.input_amount || 0)`；`bnb = Number(t.output_amount || 0)`；先找 FIFO 段：
     ```
     seg=[]; need=amt;
     for i in 0..queue.length while need>0:
       b=queue[i]; take=Math.min(need, b.tokens)
       if take>0: seg.push({b,take}); need-=take
     total = Σ take
     if total <= 0: received += bnb; continue        // 无持仓卖出：计入票级，不归任何回合
     for {b,take} in seg:
       unit = b.cost / b.tokens
       tokCost = unit * take
       b.tokens -= take; b.cost -= tokCost
       b.round.received += bnb * (take / total)       // 按数量占比分摊 BNB（不是逐段成本比例）
       b.round.soldCost += tokCost
     received += bnb
     while queue.length && queue[0].tokens <= 1e-11: queue.shift()
     ```
     - 注意分摊口径：整笔卖 BNB 按各段 `take / total` 分摊（`total`=该笔卖覆盖的总数量，可能小于 `amt` 当队列不足；超出部分 BNB 仍全部按 total 分摊？若 total>0 且 need>0，`bnb` 全额分给已匹配段；`received += bnb`）。
     - 队列弹出阈值 `1e-11`（与官方 `1e-8` 不同，见 §4.2.4 分歧）。
4. 收尾每回合：`remainingCost = Math.max(0, r.cost - r.soldCost)`；`pnl = r.received + r.remainingCost - r.cost`；`roiPct = r.cost > 0 ? r.pnl / r.cost * 100 : 0`。
5. 票级：`remainingCost = Σ queue[i].cost`；`tokenPnl = received + remainingCost - spent`；返回 `{rounds, tokenPnl, spent, received, remainingCost}`。
   - 不变量/设计铁律：`tokenPnl = Σ rounds[i].pnl`（数学上：每回合 pnl=received+remainingCost−cost；未入回合的无持仓卖只进 `received`，若存在则 `Σround.pnl ≠ tokenPnl`——CLI 对账会暴露；见 `_test_round_pnl` 未覆盖无持仓卖与官方对账）。`_test_round_pnl` A–F 实测：
     - A 两回合（buy0.2/1000→sell1000/0.15→buy0.2/800→sell800/0.28）：rounds pnl `[-0.05, +0.08]`、tokenPnl `0.03` = 官方。
     - B 连卖（buy0.2/2000→sell500/0.10→sell1500/0.45）：单回合 received `0.55`、pnl `+0.35`（旧逐笔算法丢第二笔只得 −0.10）。
     - C 分批卖后回补（buy0.2/2000→sell1000/0.22→buy0.2/900→sell1000/0.18→sell900/0.24）：首回合 received `0.40`/pnl `+0.20`；回补回合 received `0.24`/pnl `+0.04`；tokenPnl `0.24`。
     - D 未平仓（buy0.2/1000→sell400/0.05）：remainingCost `0.12`、pnl `-0.03`、tokenPnl 同官方。
     - E 同秒四笔（created_at 全等，executed_at 定序，id 与真实序相反且输入打乱）：两回合 pnl `[-0.05,+0.08]`，与官方一致。
     - F 失败成交先由调用方过滤；`classifyBuy` 返回 null → `type='unknown'`。

#### 4.2.2 CLI `attributeExperiment(db, svc, expId)`（182 只读）

- `fetchAll(mk)`：keyset 按 `id` 升序 `limit 1000`，`gt('id', cur)` 翻页，直到短页；失败 throw。
- trades：`trades select * eq experiment_id`（全量）；signals：`strategy_signals select token_address,token_symbol,action,executed,created_at,metadata eq experiment_id eq action='buy' eq executed=true`。
- 成交判定一致性预检：`engineOk(t) = t.status==='success' || t.trade_status==='success'`；`flagOk(t) = t.success===true || t.success==='true'`；若任一行 `engineOk !== flagOk` → `throw Error('成交成功字段不一致：N 行的 success 列 ≠ trade_status 列（请先核对数据）')`（对账前防线）。
- `okT = trades.filter(engineOk)`；`tokens = unique okT.token_address`（首现序）。
- 买信号池 per token：`{ts: Date.parse(s.created_at), type: s.metadata?.pointType?.type || 'unknown', sym: s.token_symbol}`（保持查询返回序？signals 查询无 order——由 fetchAll 按 id 升序，故按 id 序；匹配按距离）。
- 每 token：`rows = okT.filter(token_address===a)`；`classifyBuy(buy)`：`ts = Date.parse(buy.created_at)`；在未使用池中找 `|pool[i].ts - ts|` 最小且 `< 3000`（±3s 容差；**`< 3000` 严格小于**；平手保留池中更早（先遍历到）者）；找不到 `unmatched++` 返回 null；命中则 `pool.splice(best,1)` 消耗。
- 逐票对账（铁律 2）：`official = svc.calculateTokenPnL(a, trades)`（注意传全量 `trades`，非 `okT`，但函数内部同款过滤；若某种形状过滤结果不同——如 `direction` 回落——可能暴露）；`offPnl = official ? official.totalReceived + official.remainingCost - official.totalSpent : 0`；若 `Math.abs(mine.tokenPnl - offPnl) > 1e-9` → **throw** `对账失败 ${expId.slice(0,8)} 票 ${a}：回合口径 ... ≠ 引擎官方 ...`（不输出任何汇总）。
- `perToken.push({addr, pnl: offPnl})`；把 `mine.rounds` 累入 `byType[type]`：`{n, w (pnl>EPS), pnl, cost, rois[]}`；`rets = tokens.map(a=>svc.calculateTokenPnL(a,trades)).filter(Boolean)`；`st = svc.calculateStatsFromReturns(rets)`；返回 `{byType, perToken, st, unmatched}`。
- `printTypeTable` 格式（逐字模板）：
  - 表头 `类型                          | 回合  胜率 | 净额(B)    | 成本(B)  | ROI(净额/成本) | 逐轮中位 | 逐轮均值`
  - 每行：`${pt.padEnd(28)} | ${String(s.n).padStart(3)} ${String(Math.round(s.w / Math.max(1,s.n) * 100)).padStart(3)}% | ${sgn(s.pnl).padStart(10)} | ${s.cost.toFixed(2).padStart(8)} | ${(s.pnl / Math.max(1e-9, s.cost) * 100).toFixed(2).padStart(13)}% | ${(med>=0?'+':'') + med.toFixed(1).padStart(6)}% | ${(mean>=0?'+':'') + mean.toFixed(2).padStart(6)}%`
  - `sgn(x,n=4) = (x>=0?'+':'') + x.toFixed(n)`；`rois` 升序；`med = rois[Math.floor(rois.length/2)]`（空→NaN）；`mean = Σ/n`。
  - 合计行：`合计（回合口径）` 汇总 N/W/P/C；ROI `P/Math.max(1e-9,C)*100`。
  - 多实验合并：把各实验 byType 的 n/w/pnl/cost/rois 累加后再次 `printTypeTable`。
- CLI 输出（stdout）：每实验 `━━ <id> ━━ 引擎官方：X 票 胜 Y（W%）净额 ... B 收益率 ...% ｜ 逐票对账全部通过 ｜ 买信号未匹配 N`；退出语义：`.catch(e => { console.error(...); process.exit(1); }).finally(()=>process.exit(0))`——`process.exit(1)` 同步立即终止，finally 不执行，故异常路径退出码 1、正常路径 finally 退出 0（读码结论；Rust CLI 规范为失败非 0）。

#### 4.2.3 单测锚 `_test_round_pnl.cjs`

零 DB；自带一份 `official()` 独立重写（不 require `ExperimentStatsService` 以守零 DB），与生产 `tmp-round-pnl.cjs` 调引擎原函数构成双点对拍；19 断言全过（2026-12-24）。Rust 应对两份实现同时 fixture 化。

#### 4.2.4 已知分歧 / 风险（必读）

- **尘阈值分歧**：官方 `calculateTokenPnL` 队列弹出阈值 `<= 1e-8`；`attributeRounds` 弹出阈值 `<= 1e-11` 且只在每笔卖后检查队首。Node 实测（buy 1/1 → sell `1-5e-9`/0.5）：
  - 官方：`{returnRate:-50, totalSpent:1, totalReceived:0.5, remainingCost:0}`；官方 pnl = `-0.5`
  - `attributeRounds`：`rounds[0].remainingCost = 4.999999969612645e-9`、`pnl = -0.49999999500000003`、`tokenPnl = -0.49999999500000003`
  - `|mine.tokenPnl - offPnl| = 4.999999969612645e-9 > EPS 1e-9` → CLI 对账会 **throw**。这不是理论值：卡牌/税损尾/长期部分卖残留都可能落在此区间。
  - **默认已按 §4.0 第 5 条（ST-OQ-5）闭合**：逐字复刻两套 JS 算法（官方 `1e-8`、归因 `1e-11`、CLI 对账 `EPS=1e-9` throw）；测试 34 固化分歧（官方 `-0.5` vs 归因 `-0.499999995`）。不再存在「二选一」阻塞；只有用户另行裁定统一阈值时才同步修改 JS/Rust 并重录 fixture/台账收窄该分歧。
- **方向字段分歧**：官方 `calculateTokenPnL` 用 `trade_direction || direction || action`；`attributeRounds` 只读 `trade_direction`。
- **无持仓卖出**：`attributeRounds` 将其 BNB 计入票级 `received` 但不归回合，`tokenPnl` 仍等于官方（官方也把 output 全计 received）；但若同时有回合，`tokenPnl` 可能 ≠ `Σround.pnl`（未在单测断言）——CLI 对账只对 `tokenPnl` 与官方，不对 `Σround.pnl`。
- **信号匹配时间基准**：`classifyBuy` 用 `buy.created_at`（不是 `executed_at`），±3000ms 严格小于；同票多轮回补一买一信号消耗；未匹配 unknown。
- **买信号未匹配计数**只反映 `classifyBuy` 回 null 的次数，不影响 tokenPnl；CLI 只打印。
- **`fetchAll` 与 signals 列清单不一致（工具缺陷，读码发现）**：`attributeExperiment` 的 signals 查询 `select('token_address,token_symbol,action,executed,created_at,metadata')` **未选 `id`**，而 `fetchAll` 翻页用 `cur = data[data.length-1].id` + `q.gt('id', cur)`（且 `.order('id')`）。当该实验 `action='buy' && executed=true` 的信号数 ≥ 1000（首页恰 1000 行）时，`cur` 为 `undefined` → 下一轮 `if (cur)` 为假、重复拉同一页 → **死循环/重复累积（不是少行）**；恰好 <1000 行才正常。`trades` 用 `select('*')` 含 id 不受影响。M2 若迁移 CLI：Rust 实现必须补选 `id` 或避开此翻页形状（建议补 `id` 并作为行为修订向 Lead 备案，§8 ST-OQ-9）；JS 侧未修（本 spec 不改）。
- `trades` 全量拉取用 `id > cursor` keyset（与 `getTrades` 的 offset+created_at 形状不同），两者对同一实验的「全部成功交易集合」应相同（前提无并发删改）；排序后以三级 comparator 定序。

### 4.3 小时×平台统计 `ExperimentHourlyStatsService`（`src/web/services/ExperimentHourlyStatsService.js`）

> 归属 `richer-web`（M6）；与回测结果统计（§4.1）无耦合，但同属「统计口径」且 `test-matrix` 标 `richer-web`。若 M2 需要监控页服务可提前实现纯函数部分；本 spec 给全量纯函数与查询红线以便 M6 直接落地。

常量（Node 实测加载值）：

- `PLATFORMS = ['fourmeme','flap','gang']`
- `HOUR_MS = 3600000`；`GRAD_CHUNK_MS = 21600000`（6h）；`GRAD_PAGE_LIMIT = 1000`；`GRAD_ATTEMPTS = 3`；`TOKEN_PAGE_SIZE = 1000`；`TOKEN_PAGE_CAP = 30`；`CACHE_TTL_MS = 60000`；`CACHE_MAX_ENTRIES = 32`；`MAX_WINDOW_MS = 45*24*HOUR_MS`（3,888,000,000ms）
- `GRAD_WEIGHT = 5`
- `HEAT_THRESHOLDS = {fourmeme:{hot:150,active:60,calm:15}, flap:{hot:30,active:12,calm:4}, gang:{hot:15,active:6,calm:2}, total:{hot:180,active:70,calm:18}}`

纯函数契约（均为 module 导出）：

1. `expandPlatforms(raw)`：`'both'→['fourmeme','flap']`；`'gang'→['gang']`；`'flap'→['flap']`；`'fourmeme'→['fourmeme']`；其它/缺省 → `['fourmeme']`（Node 实测 `weird→['fourmeme']`）。
2. `computeHeatLabel(scope, newTokens, gradTotal)`：若 `gradTotal == null` → `null`（未知不冒充档位）；`th = HEAT_THRESHOLDS[scope] || HEAT_THRESHOLDS.total`；`score = (newTokens||0) + 5*(gradTotal||0)`；`>= th.hot → 'hot'`，`>= th.active → 'active'`，`>= th.calm → 'calm'`，否则 `'cold'`。Node 实测：`('fourmeme',150,0)→hot`、`('fourmeme',149,0)→active`、`('flap',30,0)→hot`、`('flap',0,6)→hot`（0+5×6=30）、`('total',180,0)→hot`、`('total',0,36)→hot`、`('gang',10,null)→null`、`('x',1,1)→cold`（fallback total 阈值）。
3. `bucketTokensByHour(rows)`：rows `[{platform, discovered_at}]`；`ms = row.discovered_at ? new Date(row.discovered_at).getTime() : NaN`；非有限 → `skippedNull++` 跳过；`h = floor(ms/3600000)*3600000`；`p = row.platform || 'fourmeme'`；计数。返回 `{byHour: Map<hourMs, Map<platform, count>>, skippedNull}`。Node 实测：two fourmeme 01:10/01:50 + flap 02:20 + null → `01:00 fourmeme:2`、`02:00 flap:1`、`skippedNull=1`。
4. `bucketGraduationsByHour(rows, discoveredSet)`：rows `[{platform, token_address, block_time}]`；`ms` 非有限 → `unplaced++`（不按平台分）；否则按平台累加 `{total, discovered}`，`token_address ∈ discoveredSet`（大 Set 不分平台）→ `discovered++`。返回 `{byHour, unplaced}`。Node 实测（set `{'0xt1'}`）：01:00 fourmeme `{total:1,discovered:1}`；02:00 fourmeme `{total:1,discovered:0}`；03:00 flap `{total:1,discovered:1}`；`unplaced=1`。
5. `buildHourSeries(startMs, endMs, tokensByHour, gradsByHour, failedGradPlatforms, platformList)`：
   - `endMs <= startMs` → `[]`。
   - bucket 网格：`first=floorHour(startMs)`、`last=floorHour(endMs-1)`，步长 1h（左闭右开窗口语义：结束整点若为整点则不计入，因 `last=floor(end-1)`；首尾不满 1h 各占一个整点桶）。
   - 每桶：`platforms = {}`；`total={newTokens:0,gradTotal:0,gradDiscovered:0}`；`keys = platformList && length ? new Set(platformList) : new Set([...tmap.keys(), ...gmap.keys(), ...failed])`。
   - 每平台：`newTokens = tmap.get(p)||0`；`gradTotal = gmap.get(p)?.total ?? 0`；`gradDiscovered = gmap.get(p)?.discovered ?? 0`；若 `failed.has(p)` → 两者 `null`；`platforms[p]={newTokens,gradTotal,gradDiscovered}`；`total.newTokens += newTokens`；`total.gradTotal = sumNullable(total.gradTotal, gradTotal)`（任一 null → null）；`total.gradDiscovered` 同理。
   - `heat`：对 `{...platforms, total}` 每 scope `computeHeatLabel(scope, cell.newTokens, cell.gradTotal)`。
   - 输出 `{hourStart: new Date(h).toISOString(), platforms, total, heat}`。
   - Node 实测（窗口 2026-11-18T01:10Z~03:20Z，`failedGradPlatforms={'flap'}`，platformList `['fourmeme','flap']`）→ 3 桶 01/02/03 点；flap grad 恒 null、total.gradTotal/gradDiscovered 恒 null、对应 heat null；fourmeme 各桶 heat 均 `'cold'`（01 桶 newTokens=2 grad=1 → score=7 <15）；03 桶 fourmeme `{newTokens:0,gradTotal:0,gradDiscovered:0}`。
6. `mergeHourBuckets(hours, granularityHours)`：`granMs = Math.max(1, Math.floor(Number(granularityHours)||1)) * HOUR_MS`（非法/0 → 1h）；按 `floor(ms/granMs)*granMs` 分桶；逐桶合并各平台与 total（`newTokens` 数值加；grad 字段 `sumNullable`）；跳过 `hourStart` 非法行；输出按 bucket ms 升序，重算 `heat`。Node 实测（上例 3 桶合并 4h）：单桶 `hourStart=2026-11-18T00:00:00.000Z`，fourmeme `{newTokens:2,gradTotal:2,gradDiscovered:1}`，flap `{newTokens:1,gradTotal:null,gradDiscovered:null}`，total `{newTokens:3,gradTotal:null,gradDiscovered:null}`，heat 同 null/cold。
7. `buildSummary(hours, platforms)`：
   - `agg = {total:{newTokens:0,gradTotal:0,gradDiscovered:0}}`，每平台同样；`heatCounts = {total:{hot,active,calm,cold:0}, 每平台}`。
   - 逐小时、逐 `Object.keys(agg)`（**顺序：total 先，再 platforms 传参序**）：`src = p==='total' ? h.total : h.platforms[p]`；无则跳过；累加 `newTokens`/`sumNullable` grad；`label = h.heat && h.heat[p]` 非空则 `heatCounts[p][label]++`。
   - `peakHour`：仅当 `h.total.gradTotal != null` 算 `score = (h.total.newTokens||0) + 5*h.total.gradTotal`，否则 `-Infinity`；`score > 当前 peak.score` 才替换（严格大于 → 平手保留先出现小时）；最终 `peakHour = peakHour && Number.isFinite(score) ? peakHour : null`（返回 `{hourStart, score}`）。
   - 返回 `{platforms: agg, total: agg.total, heatCounts, peakHour}`（注意 `platforms` **包含 `total` 键**，且 `total` 是同一对象引用；JSON 序列化会出现 `platforms.total` 与顶层 `total` 两份）。
   - Node 实测（上例 3 桶）：`platforms.total` 与 `total` 均为 `{newTokens:3,gradTotal:null,gradDiscovered:null}`；`heatCounts.total` 全 0（total heat null）；`heatCounts.fourmeme.cold=3`；`peakHour=null`（total.gradTotal null）。

编排 `getHourlyStats(experimentId,{refresh=false})` / `_build`：

- 内存缓存 per experiment：命中且 `now-hit.at < 60000` 且 `!refresh` → 返回 `{...hit.data, cachedAt: new Date(hit.at).toISOString(), fresh:false}`；否则 `_build` 后存 `{at: Date.now(), data}`，Map 超过 32 条时删 `at` 最小者，返回 `{...data, cachedAt, fresh:true}`。
- `_loadExperimentMeta`：`experiments.select('id, experiment_name, trading_mode, status, started_at, stopped_at, created_at, config').eq('id', experimentId).single()`；error/无行 → Error `` `实验不存在或查询失败: ${experimentId}${res.error ? `（${res.error.message}）` : ''}` ``（**后面带回 `（error.message）` 尾**，非阻断 #6），`err.status=404`。
- 时间窗：`start`: `config.backtest.startTime`(source `backtest-config`) → `started_at` → `created_at`；`end`: `config.backtest.endTime`(`backtest-config`) → `stopped_at` → `Date.now()`(`now`)；若可有限且 `end-start > 45d` → `end = start + 45d`、`windowClamped=true`、`windowEndSource='clamped'`。
- token 宇宙：`tokenUniverseId = backtest.sourceExperimentId || experimentId`；`tokenUniverseSource = backtest.sourceExperimentId ? 'source-experiment:'+id : 'self'`。
- **`experimentInfo` 字段（B4 修正，精确键名/缺省）**：`{ id: meta.id, name: meta.experiment_name, tradingMode: meta.trading_mode, status: meta.status, platforms: expandPlatforms(config.platform), windowStart: Number.isFinite(windowStartMs) ? new Date(windowStartMs).toISOString() : null, windowEnd: Number.isFinite(windowEndMs) ? new Date(windowEndMs).toISOString() : null, windowSource: Number.isFinite(windowStartMs) ? windowSource : 'missing', windowEndSource, tokenUniverseSource }`。
  - 注意键名是 **`tradingMode`（camelCase）** 不是 `trading_mode`；`windowSource` 非有限时固定 `'missing'`；`windowStart/windowEnd` 非有限为 null；`windowEndSource` 取已解析来源（含 `'clamped'`）。
- 窗口非有限或 `end <= start`（dirty-window）→ WARN `时间窗不可用（start=... end=...），返回空序列`，返回 `{experiment: experimentInfo, heatThresholds, gradWeight, hours:[], summary: buildSummary([], experimentInfo.platforms), warnings}`——**summary 的 platforms 取 `expandPlatforms(config.platform)`（尚未与 token 平台求并）**；warnings 初值 `{windowClamped:false, tokenRowsTruncated:false, unplacedGraduations:0, skippedTokenRows:0, platformErrors:{}}`。**注意（QA §8.3.5）**：clamp 仅在 `start/end` 有限且 `end-start>45d` 时发生，clamp 后 `end=start+45d > start` 必不进 dirty 分支 → dirty 分支的 `warnings.windowClamped` **恒为 false**（不存在「clamp 后又 dirty」的路径）。
- token 拉取：`experiment_tokens.select('token_address, platform, discovered_at').eq('experiment_id', universeId).order('discovered_at',{ascending:true}).range(offset, offset+999)`；`TOKEN_PAGE_SIZE=1000`、`TOKEN_PAGE_CAP=30`（`for page=0..29`；短页 `<1000` 立即返回 truncated=false；**30 页均满即 `truncated=true`**，即使总行数恰为 30,000 无第 31 次查询）→ WARN `experiment_tokens 超过 30000 行保护上限，截断统计`；error throw `experiment_tokens 拉取失败（offset=${offset}）: ...`。
- 平台集（**B4 修正**）：`seen = new Set(experimentInfo.platforms)`；遍历 `tokensByHour.values()` 的每个平台计数 Map 的键加入 `seen`（**基于 `bucketTokensByHour` 的有效 `discovered_at` 行**，`platform` 缺省回落到 `'fourmeme'`；`discovered_at` 非法被 `skippedNull` 跳过的 token 行**不会**把其平台带进平台集）→ `platforms = PLATFORMS.filter(p => seen.has(p))`（固定 fourmeme/flap/gang 序）→ 覆盖 `experimentInfo.platforms = platforms`。
- 毕业查询（**红线**）：每平台单值 `.eq` 循环；`wss_events.select('token_address, block_time',{count:'exact'}).eq('kind','graduation').eq('platform',platform).gte('block_time', ISO(s)).lt('block_time', ISO(e)).limit(1000)`；**无 `.order`**（同表 ORDER BY 8.2s timeout 红线）；**最多尝试 3 次**（`GRAD_ATTEMPTS=3`：1 初试 + 2 重试，仅前两次失败 sleep 1000ms；3 次均失败 throw `wss_events graduation 查询失败（${platform} ${ISO(s)}~${ISO(e)}，连续 3 次）: ${lastErr.message}`）；`count == null` throw `wss_events graduation count 形状异常（null）: platform=${platform}`；`count===0` 返回；`count<=1000` 要求 `data.length === count` 否则 throw `毕业窗口对账失配（无序页 A ≠ count B）`；`count>1000` 且 `e-s < 1000` throw `毕业窗口二分到 ≤1s 仍 N 行 > 页上限（数据形状异常，宁拒不漏）`；否则 `mid = floor((s+e)/2)` 递归 `[s,mid)` + `[mid,e)`（左闭右开无重无漏）；外层按 6h 分片 `[s, min(s+6h, end)]` 顺序翻。单平台失败被 try/catch 捕获 → `failedGradPlatforms.add(platform)`、`warnings.platformErrors[platform]=err.message`、ERROR 日志 `毕业事件拉取失败（platform=...）: ...`；其它平台继续。
- 最终 `hours = buildHourSeries(startMs,endMs,tokensByHour,gradsByHour,failedGradPlatforms,platforms)`；`summary=buildSummary(hours,platforms)`；返回 `{experiment: experimentInfo, heatThresholds: HEAT_THRESHOLDS, gradWeight: GRAD_WEIGHT, hours, summary, warnings}`。
- 路由：`GET /api/experiment/:id/hourly-stats[?refresh=1]`，其中 `refresh = req.query.refresh === '1' || req.query.refresh === 'true'`（**只认这两个真值**）；成功 `res.json({success:true, ...data})`；错误 `res.status(error.status || 500).json({success:false, error:error.message})`。
- 零 DB 单测锚 `_test_experiment_hourly_stats.cjs`（require-cache 打桩 dbManager/Logger；A1–A5 纯函数 + B1–B10 编排；B2 锁查询形状无 order、单平台 eq；B6 二分；B7 失配 null 传播；B8 截断；B9 缓存；B10 脏窗口）。M2/M6 建议 fixture 覆盖上述 Node 实测值。

### 4.4 「周统计口径」与前端/Tracker 相邻口径（边界澄清）

1. **`BacktestEngine` / `ExperimentStatsService` 没有周统计**：回测结果唯一官方统计是 `experiments.stats`（§4.1，票级 FIFO 全期）；时间桶统计只有 §4.3 小时级热力监控（前端可 1h/4h/1d 合并）。
2. **仓库中唯一的「周」指标**在 `src/portfolio/calculators/PortfolioCalculator.js`：
   - `calculatePerformanceMetrics(snapshots, trades, timeframe)`：若 `!snapshots || snapshots.length < 2` → `getDefaultMetrics()`（全 `Decimal(0)` + trade 计数 0）；否则 **就地** `snapshots.sort((a,b)=>a.timestamp-b.timestamp)`；`initial = snapshots[0].totalValue`、`current = 末快照`；`totalReturn = current-initial`（Decimal）；`totalReturnPercent = initial>0 ? totalReturn/initial*100 : 0`。
   - `dailyChange = calculateTimeframeChange(sortedSnapshots, 1)`；`weeklyChange = (snapshots, 7)`；`monthlyChange = (snapshots, 30)`。`calculateTimeframeChange(snapshots, days)`：`now = Date.now()`；`targetTime = now - days*86400000`；从末往前找首个 `timestamp <= targetTime` 的快照（`<=`）；找不到 → `ZERO`；否则 `targetValue > 0 ? (currentValue - targetValue)/targetValue*100 : 0`（Decimal）。**依赖 `Date.now()` 墙钟**——回测快照 `timestamp` 是虚拟时间还是墙钟会直接决定 weekly 是否为 0；且回测链路并不调用该 calculator 写 `experiments.stats`（只 Web `/api/experiment/:id/portfolio` 性能展示用）。
   - 其余字段：`yearlyReturn = totalReturnPercent * (365 / Math.max(1, (current.timestamp - initial.timestamp)/86400000))`；`volatility`（相邻快照收益率总体标准差，<2 点 0）；`maxDrawdown`（峰谷回撤最大 ×100）；`sharpeRatio = (totalReturnPercent - 2)/volatility`（volatility 0 → 0）；`sortinoRatio`（负收益半方差口径；无负收益且 totalReturnPercent>0 → 999，否则 0）；`...calculateTradeMetrics(trades)`（`trades.filter(t=>t.pnl !== undefined)`；winRate=pnl>0/完成数×100；profitFactor=总盈利/总亏损（无亏且有盈→999，否则 0）；averageWin/Loss；consecutiveWins/Losses 最大连胜/连败；averageHoldingPeriod 天均值需 buyTime&sellTime）。
   - 默认指标字段（`getDefaultMetrics`）：`totalReturn,totalReturnPercent,dailyReturn,weeklyReturn,monthlyReturn,yearlyReturn,volatility,maxDrawdown,sharpeRatio,sortinoRatio`（Decimal 0）+ `winRate:0, profitFactor:Decimal(0), totalTrades:0, winningTrades:0, averageWin:Decimal(0), averageLoss:Decimal(0), consecutiveWins:0, consecutiveLosses:0, averageHoldingPeriod:0`。
   - **是否纳入 M2 回测结果对拍**：否（无 `_test_portfolio*` 测试、不被 `BacktestEngine` 调用、含 `Date.now()`）。若 M2/M5 需迁移 PortfolioCalculator，应单独开 spec 并固定时间注入/Decimal 口径。**OPEN-QUESTION 记录**：若 Lead 所说「周统计」指其他工具/报表（本仓库未找到「周统计」命名的代码/测试/文档），请指明文件；当前本文按「唯一周口径=PortfolioCalculator timeframe」+「时间桶=HourlyStats」覆盖。
3. **前端代币收益页 FIFO（`src/web/static/js/experiment_token_returns.js` / `experiment_trades.js`）**：另一套**展示层**卡牌配对算法（4 卡/in 单价、`fullCloseSeen` 尾部税损吸收、同秒双卖事故修复、`executed_at` 决胜）；由 `_test_token_returns_fifo.cjs`（18 断言）锁定，**与 `ExperimentStatsService.calculateTokenPnL` 数值口径不同**（页面对比/人工判定用）。不作为回测 `experiments.stats` 对拍字段；若 M6 迁移 Web 静态脚本需另立 spec（`test-matrix` 标 `richer-analysis` 建议 crate，需 PM 复核）。

### 4.5 统计模块外部依赖注入点与零 DB 单测策略

- `ExperimentStatsService`：DB 仅 `constructor` + `getTrades`；纯函数 `calculateTokenPnL`/`calculateStatsFromReturns` 无状态 → `Object.create(prototype)` 零 DB 测试。Rust 拆为 `pnl_fifo` 纯函数 + `TradesSource` trait；`calculate_experiment_stats` 编排接受 `TradesSource`，时钟注入 `calculatedAt`。
- `attributeRounds`：纯函数零 DB；`attributeExperiment` 依赖 db/svc → Rust 可拆纯归因 + Repository trait；CLI 保留为 `richer-cli` 只读命令。
- `ExperimentHourlyStatsService`：纯函数 7 个零依赖；编排依赖 `HourlyStatsSource` trait + `Clock`（缓存 TTL / 窗口 now）；日志注入。
- 日期解析/格式化：全部使用 JS Date 语义（尤其本地时区/无时区串、`toFixed`、`localeCompare`）→ 必须走 `richer-core` 统一数值/时间语义层；对拍 fixture 固定 UTC 偏移与 UUID id。
- 测试锚：`test/_test_experiment_stats_fifo.cjs`（13 断言，2026-12-24 通过）、`test/_test_round_pnl.cjs`（19 断言，通过）、`test/_test_experiment_hourly_stats.cjs`（通过）、`test/_test_token_returns_fifo.cjs`（18 断言，通过；前端显示口径另案）；均零 DB，无陈旧红。

### 4.6 Fixture 录制需求（统计）

| fixture id | 输入 | 断言 |
|---|---|---|
| `bt.stats.token_pnl_basic` | §4.1.2 实测 6 场景（basic/oversell/zero-output buy/failed filter/dust 1e-8/consecutive sells）+ 非数值字符串 NaN 边界（`'0.5abc'` parseFloat≠Number、`'abc'`），**分开录：① input 非法/output 合法（totalReceived 仍正常、remainingCost 保留队列）② output 非法（totalReceived=NaN）** | returnRate/totalSpent/totalReceived/remainingCost 逐字段（1e-9）；NaN 传播按各自算子与精确分支 |
| `bt.stats.token_pnl_order` | 同秒 buy/sell（executed_at `.417/.420`）、返回序漂移、executed_at 反序、executed_at 缺失、部分缺失、created_at 优先于 executed_at（单测 C）；**id 用小写 UUID**；时间全带 `Z`/`+00:00`；`TZ=UTC` 下执行 | 与 `_test_experiment_stats_fifo` A/B/C 一致；固定 id tie 顺序（码点/字节序，不依赖 locale） |
| `bt.stats.from_returns` | §4.1.3 实测样例 + 空数组 + totalSpent=0 + returnRate=0（既不胜也不负） | 8 字段精确值 |
| `bt.stats.experiment_empty` | getTrades 返回 []（含 error 42P01/PGRST116） | 9 字段（calculatedAt 除外） |
| `bt.stats.get_trades_paging` | 多页 trades（>1000 行）按确定序 `(created_at ASC, id ASC)`；单页同刻不跨页；断言查询调用形状与拼接顺序 | 严格对拍默认确定序（§4.0 #4）；JS 现行无 id tie 差异登记 divergence |
| `bt.stats.log_format` | stats 样本（正/负/零/-0/浮点舍入边界） | 逐字日志模板与 `toFixed` 结果 |
| `bt.round_pnl` | `_test_round_pnl` A–F 六场景 + 无持仓卖 + **dust 分歧场景（`1-5e-9`）固化两套阈值**；id 用小写 UUID/带偏移时间 | rounds/tokenPnl/byType 聚合/中位口径；官方 1e-8 vs 归因 1e-11 分歧按 §4.0 #5 固化 |
| `bt.hourly_stats.pure` | §4.3 实测输入输出（heat 阈值边界、bucket、buildHourSeries failed 平台 null 传播、merge 4h、summary peakHour 平手/全 null）；`experimentInfo` 含 `tradingMode`/`windowSource='missing'`/dirty 分支 summary 平台、平台集来自 `tokensByHour` | 逐字段 + Map 转有序数组 |
| `bt.hourly_stats.orchestration` | 假客户端脚本（token 30 满页截断含恰好 30000 行/毕业 count 二分/失配/平台失败 null 传播/缓存/refesh '1'\|'true'/脏窗口/元数据错误文案含 `（message）`/clamp `'clamped'`） | 调用序列（无 order、单平台 eq、最多尝试 3 次）+ 返回/warnings |

### 4.7 Rust crate 映射与切片建议

- `richer-backtest::stats`：
  1. `stats::pnl_fifo`（`calculate_token_pnl`、`stats_from_returns`、`experiment_stats` 编排 trait）——依赖 `richer-core::jsnum`（parseFloat/Number/string、to_fixed）、固定 `TZ=UTC` 时间解析（带偏移串逐毫秒一致；无偏移按 UTC）。
  2. `stats::round_attribution`（`attribute_rounds`、`attribute_experiment` trait）——依赖同 cmp。
  3. `stats::compare`（三级 comparator，供两处共用；id tie 默认按固定码点/UTF-8 字节序，禁止 runtime locale；非 UUID 输入须 fixture 固定或上游拦截）。
- `richer-web::hourly_stats`（M6）或 `richer-backtest::hourly_stats_pure` 供 M6 复用；纯函数不依赖 DB/clock（除编排窗口/缓存）。
- 切片（→M2-T7，见 §0.1；M6 另立 HR1/HR2）：
  - **ST1 纯 PnL/FIFO** + from_returns + log 格式化（fixtures `token_pnl_*`、`from_returns`、`log_format`）。
  - **ST2 回合归因**（fixtures `round_pnl`；dust 分歧按 §4.0 #5 固化）。
  - **ST3 编排与 DB 形状**：`get_trades` 确定序分页/错误码语义、`experiments.update({stats})`、`calculateExperimentStats` 触发时机与日志（由 M2-T7 引擎切片接）。
  - **HR1/HR2 Hourly 纯函数+编排**（M6 或提前；见 §6 表与 §0.1）。

### 4.8 裁定 / 默认口径 / 残余 OPEN-QUESTION（统计）

- **ST-OQ-1（`totalReceived` 语义 quirk，默认）**：默认**保持逐字兼容**：`stats.totalReceived = Σ(realized + remainingCost)` 含未平仓成本、`bnbChange/totalReturn` 随之计算。修订会破坏历史/未来可比性，需用户裁定。
- **ST-OQ-2（`localeCompare` 排序，已闭合）**：按 §4.0 默认：仅记录排序点使用；fixture id 用真实小写 UUID（码点/UTF-8 字节序与 JS Node 默认 localeCompare 实测一致）；Rust 用固定码点比较，**禁止依赖运行环境 locale**；非 UUID 输入须录 JS oracle 固定序。
- **ST-OQ-3（Date 解析与时区，已闭合）**：按 §4.0 固定 `TZ=UTC`；fixture 时间必须带 `Z`/`+00:00`；Rust 统一 UTC 解析；无偏移串不入 fixture（历史无偏移行按 UTC，与 `TZ=UTC` JS oracle 一致）。
- **ST-OQ-4（`getTrades` 分页，已闭合）**：按 §4.0 #4 默认确定序 `(created_at ASC, id ASC)`（id 作确定 tie），fixture 单页/同刻不跨页；JS 现行缺 id tie 登记 divergence；不得擅改 JS（单测 E1 源码锁仅锁内存 comparator，不受影响）。
- **ST-OQ-5（尘阈值分歧，已闭合）**：按 §4.0 #5 默认**逐字复刻两套 JS 阈值**（官方 1e-8、归因 1e-11、对账 1e-9 throw），测试 34 固化分歧；非阻塞、不再要求二选一。统一阈值需用户另裁。
- **ST-OQ-6（`ExperimentHourlyStatsService` 归属，默认）**：归 `richer-web`（M6），本 spec 只给契约；不阻塞 M2（映射见 §0.1 HR1/HR2），是否提前由 PM 定。
- **ST-OQ-7（`tmp-round-pnl` CLI 退出码，默认）**：正常路径 `.finally(()=>process.exit(0))` 退出 0；异常路径 catch `process.exit(1)` 立即终止 → 1。Rust CLI 保持「失败非 0、成功 0」并显式测试。
- **ST-OQ-8（「周统计」指向，边界）**：仓库无「周统计」命名的模块/测试；已覆盖唯一周口径 `PortfolioCalculator` timeframe 与小时统计；如 Lead 指其它报表/脚本另行补 spec。
- **ST-OQ-9（`tmp-round-pnl` signals 缺 id 死循环，默认）**：Rust CLI **必须补选 `id`**（`select('id,token_address,token_symbol,action,executed,created_at,metadata')`）或改用不依赖返回 id 的确定 keyset，规避 ≥1000 条买信号死循环；作为行为修订登记 divergence 并备案 Lead；JS 侧另单修复（本 spec 不改 JS）。
- **ST-OQ-10（`richer-core::jsnum` 验收前置）**：ST1/ST2 依赖 `to_fixed`/`parse_float`/`number_to_string`；QA 预审指出 M1 `jsnum` 修复状态仍待确认——ST1 验收前须由 Lead/QA 确认该依赖已 PASS 或给出豁免；非本 spec 可解。

---

## 5. 回测跑批器与调度：`backtest-parallel-plan.cjs` / `run-backtests-parallel.cjs` / `tmp-run-backtests-serial.sh`

### 5.1 纯调度 `scripts/lib/backtest-parallel-plan.cjs`（零依赖、零 I/O、可直接 require）

导出 `{ windowScopeKey, computeTaskScope, createPlanner }`。

**`windowScopeKey(startMs, endMs)`**（与 `BacktestEngine.buildWindowCacheScopeKey` 逐字同口径；单测 A1 对锁）：

```js
const compact = (ms) => new Date(ms).toISOString().toLowerCase().replace(/[^a-z0-9]/g, '');
return `win-${compact(startMs)}_${compact(endMs)}`;
```

- Node 实测：`windowScopeKey(Date.UTC(2026,11,14,7,50,0), Date.UTC(2026,11,16,7,50,0)) === 'win-20261214t075000000z_20261216t075000000z'`；与引擎 `buildWindowCacheScopeKey` 全等。
- 边界：非法 ms 会由 `new Date(NaN).toISOString()` 抛 RangeError（`computeTaskScope` 先 `Number.isFinite` 守卫，不传非法值进来）。

**`computeTaskScope(experimentId, config)`** → `{scope, freezable}`：

- `bt = (config && config.backtest) || {}`；`freezable = bt.cacheEnabled !== false`（缺省 `undefined` → true；显式 `false` → false）。
- 优先级（单测 A7 多字段同在场 source 优先，与引擎分支同序）：
  1. `bt.sourceExperimentId` 真值 → `{scope: 'src:'+bt.sourceExperimentId, freezable}`（**原样大小写，不 lower**；单测 A3 `src:src-abc`；与引擎缓存目录 key `sourceExperimentId` 对应）
  2. `else if (bt.caseCollectionId)` 真值 → `{scope: 'case:'+String(bt.caseCollectionId).toLowerCase(), freezable}`（**B5 修正**：planner 分组键带冒号 `case:abcd-uuid`，与引擎缓存目录 `buildCaseCacheScopeKey`=`case-abcd-uuid`（连字符）**不等**；单测 A4 分别断言两者，不得把 planner scope 当缓存目录名）
  3. `else if (bt.startTime && bt.endTime)` 且 `new Date(start).getTime()`、`new Date(end).getTime()` 均有限 → `{scope: windowScopeKey(s,e), freezable}`（单测 A2）
  4. 否则（配置不完整；引擎启动会 fail-fast）→ `{scope: 'exp:'+experimentId, freezable}`（独立 scope，不共享缓存假设；单测 A5）
- 注意优先级分支依次用真值判断（`bt.sourceExperimentId` / `bt.caseCollectionId` / 时间串）；空串会被跳过。
- **planner scope 与缓存目录名用途区分（B5）**：planner scope 是进程内分组键（`src:` / `case:` / `exp:` 前缀 / `win-...`），仅用于「同 scope 不并发 warm / warm 成功后才 frozen」调度；引擎缓存目录名由 §2.1 表决定（源实验 `<id>` 原样、Case `case-<lower>`、时间窗 `win-...`）。只有时间窗 `windowScopeKey` 与 `buildWindowCacheScopeKey` 逐字相同；源实验 planner `src:<id>` ≠ 目录 `<id>`；Case planner `case:<lower>` ≠ 目录 `case-<lower>`。

**`createPlanner(rawTasks, mode='auto')`**：

- `mode` 仅接受 `'auto'|'all'|'off'`，否则 `throw Error('未知 FROZEN_MODE: '+mode)`。
- 内部任务对象：`{id, scope, freezable: t.freezable !== false, index, status:'pending', frozen:null, ok:null}`（保留输入顺序）。
- `scopeStates: Map<scope, {snapshotReady:false, normalRunning:false, frozenRunning:0}>`（按需创建）。
- 返回对象方法（全部同步纯状态机；无时钟/无 I/O）：
  - `nextRunnable()`：按任务输入顺序找首个可运行任务，返回 `{task, frozen}` 或 `null`：
    - `'all'`：若 `task.freezable` → 立即 `{task, frozen:true}`（**不看 snapshotReady、不要求同 scope 互斥、忽略正常/冻结在跑——假设外部已预热，缺失由引擎 fail-loud**）；否则（不可冻结）仅当 `!ss.normalRunning && ss.frozenRunning === 0` → `{task, frozen:false}`。
    - `'off'`：仅当 `!ss.normalRunning && ss.frozenRunning === 0` → `{task, frozen:false}`（全部正常；同 scope 串行，不同 scope 并行）。
    - `'auto'`：
      1. 若 `task.freezable && ss.snapshotReady && !ss.normalRunning` → `{task, frozen:true}`（**同 scope 其他 frozen 正在跑允许并发**；单测 B4/B10）。
      2. 否则必须正常模式：仅当 `!ss.normalRunning && ss.frozenRunning === 0` → `{task, frozen:false}`（写缓存期间同 scope 冻结读也禁止共存；单测 B2/B5/D5）。
      3. 不满足 → 继续扫描下一任务。
  - `onStart(task, frozen)`：非 `pending` → throw `onStart 非 pending 任务: ${id}`；置 `status='running'`、`frozen=frozen===true`；若 frozen `ss.frozenRunning++`；否则 `ss.normalRunning=true; ss.snapshotReady=false`（正在写缓存，期间不派发 frozen）。
  - `onFinish(task, ok)`：非 `running` → throw `onFinish 非 running 任务: ${id}`；置 `status='done'`、`ok=ok===true`；若 frozen：`ss.frozenRunning--`（<0 throw `frozenRunning 计数异常`），且 **`!task.ok` → `ss.snapshotReady=false`**（frozen 失败视为快照不可信，后续同 scope 退回正常预热）；否则（normal）：`ss.normalRunning=false`；`ss.snapshotReady = task.ok`（正常成功才可作为 frozen 快照源）。
  - `allDone()`：所有任务 `status==='done'`；`activeCount()`：`status==='running'` 计数。
- 真值表（`_test_backtest_parallel_runner.cjs` B/C/D 段 42 断言全过）Node 实测序列示例：tasks `[A1,A2,B1]`（scope A/A/B，全 freezable），auto：
  `nextRunnable→{A1,warm}` → onStart → `nextRunnable→{B1,warm}`（A2 被同 scope warm 阻塞）→ onStart → nextRunnable=null（两 warm 运行中）→ `onFinish(A1,true)` → `nextRunnable→{A2,frozen}` → 并发 frozen；若 `onFinish(A1,false)` → 下一任务 A2 走 warm；若 A2 frozen 后 `onFinish(A2,false)` → snapshotReady=false，A3 退回 warm（单测 D7/D8）。
- 与 `run-backtests-parallel.cjs` 的契约：runner 把 `plan.nextRunnable()` 结果交给 `launch`；`launch` 按 `frozen` 注入/移除 env `BACKTEST_TICK_CACHE_FROZEN`；`finishTask` 调 `plan.onFinish(task, res.ok)`（**只有完整性/退出码/横幅全部通过才 ok=true**，否则 frozen 失败会重置快照）；runner `pump()` 在每个 close/error/finish 回调重入派发。

### 5.2 `scripts/run-backtests-parallel.cjs`

#### 5.2.1 CLI 与 env

- 用法：`[MAX_CONCURRENT=2] [EXPECT_FP=FP…] [FROZEN_MODE=auto|all|off] node scripts/run-backtests-parallel.cjs <ancestor提交> <标签> <超时秒> <期望PT> <期望主包版本> <实验id> [<实验id>…]`
- `argv.length < 6` → usage 到 stderr，exit 1（注意实际要求 6 个位置参数：ancestor/tag/timeout/PT/pack/至少1个id；`length < 6` 恰好放行 6 个）。
- 参数校验（L47-54）：`ANCESTOR && TAG && Number.isFinite(TIMEOUT_S) && TIMEOUT_S > 0 && EXPECT_PT && EXPECT_PACK && IDS.length`，否则 stderr `参数不合法（...）` exit 1；`IDS` 含重复（`new Set(IDS).size !== IDS.length`）→ `实验 id 列表含重复：拒绝启动（避免同实验并发互相覆盖数据）` exit 1。
- env：
  - `EXPECT_FP` = `process.env.EXPECT_FP || 'FP75'`（**缺省已陈旧**，当前 `FP183`）。
  - `MAX_CONCURRENT` = `Math.max(1, Number.parseInt(env.MAX_CONCURRENT || '2', 10) || 2)`（缺省 2；`0`/非数 → 2；负 → 1）。
  - `FROZEN_MODE` = `process.env.FROZEN_MODE || 'auto'`（**空串 `""` 同未设 → `auto`**）；不在 `{'auto','all','off'}` → stderr `FROZEN_MODE 仅支持 auto|all|off（当前 X）` exit 1。
- 工作根 `WT = path.resolve(__dirname, '..')`，进程 `process.chdir(WT)`（**`DEFAULT_CACHE_DIR` 依赖 cwd**）；`LOG_DIR = WT/logs`（不存在 `mkdirSync recursive`）；汇总文件 `logs/run-parallel-<TAG>-summary.txt` 启动即 `writeFileSync('',)` 清空。
- 日志行格式：`note(...)` → stdout 与追加 summary：`[${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}] ${args.join(' ')}`（ISO 秒级 Z）。`fail(msg)`：note `FAIL ...` → summary 追加 `PARALLEL_DONE ${TAG} rc=1` → `process.exit(1)`。`finalize(rc)`：note `并行回测结束 rc=${rc}` → summary `PARALLEL_DONE ${TAG} rc=${rc}` → exit rc。

#### 5.2.2 闸门 `gateAndPlan()`（顺序与失败文案）

1. **闸门① 工作树干净 + HEAD 包含 ancestor**：
   - `git status --short` 过滤掉以 `??` 开头的行，其余（已跟踪修改/暂存/重命名等）非空 → fail `工作树有已跟踪文件改动: ...`（**未跟踪文件允许**）。
   - `head = git rev-parse --short HEAD`；`git merge-base --is-ancestor <ANCESTOR> HEAD` 失败/异常 → fail `HEAD ${head||'?'} 不含指定提交 ${ANCESTOR}`。
   - note `━━ 闸门① 工作树已跟踪文件干净；HEAD 含指定提交 ${ANCESTOR}`。
2. **闸门② 树内版本断言**（`execFileSync(process.execPath, ['-e', snippet, head, EXPECT_PT, EXPECT_FP], {cwd:WT, encoding:'utf8'})`）：
   - snippet require `point-type-router.js`（`R`）、`factor-pre-buy-check.js`（`FP`）、`sell-point-type-router.js`（`S`）。
   - 打印 `VERSION_CHECK HEAD=<head> PT=<POINT_TYPE_VERSION> FP=<FACTOR_PREBUY_VERSION> SPT=<SELL_POINT_TYPE_VERSION> active=<active 类型 id 逗号>`；打印 `  普通做市币因子门激活臂=<JSON(mm.policy.factorCheckArmActivate)>`（mm=`market_maker_regular_pit`）。
   - 退出码：`R.POINT_TYPE_VERSION===argv[2] && !!mm && mm.active===true && !!R.POINT_TYPES.find(id==='market_maker_rhythm_pit') && FP.FACTOR_PREBUY_VERSION===argv[3] ? 0 : 3`。
   - 失败 → 打印该子进程 stdout → fail `树内版本断言不过（期望 ${EXPECT_PT} / ${EXPECT_FP} / 普通做市币激活；T362 起强势做市币可激活，不再要求其停用）`。
   - 注意：**只校验 rhythm 存在、regular active，不校验 rhythm.active**；`mm.policy` 若不存在会在子进程抛 TypeError → stderr 进 e.stderr（未打印）→ 判闸门失败。默认 `EXPECT_FP=FP75` 今天会失败。
3. **闸门③ 无其它回测在跑**：`dbClient()`（`require('dotenv').config({path: WT/config/.env})` → `require('../src/services/dbManager')`；初始化期间临时 `console.log=()=>{}` 防污染 stdout）→
   `db.from('experiments').select('id, experiment_name').in('status',['running','initializing']).eq('trading_mode','backtest')`（**无 order**）。
   - error → fail `查询运行中回测失败: ${rErr.message}`（**fail-loud**）。
   - 有行 → fail `有别的回测在跑（本跑批器只在无其它回测时启动，避免 DB/缓存争用）：${id name ; ...}`。
   - 虚拟/实盘不拦。note `闸门通过：HEAD=${head}`。
4. **任务行读取与 scope**：`db.from('experiments').select('id, experiment_name, config, trading_mode').in('id', IDS)`（无 order）；error → fail `读取实验行失败: ...`；按 IDS 顺序逐个：
   - 不存在 → fail `实验不存在: ${id}`；
   - `trading_mode !== 'backtest'` → fail `实验 ${id} 不是 backtest 模式（trading_mode=...）`；
   - `sc = computeTaskScope(id, row.config || {})`；任务 `{id, scope:sc.scope, freezable:sc.freezable, name:row.experiment_name||''}`。
   - 返回任务数组（保持 IDS 序）。

#### 5.2.3 主调度、启动、超时与信号

- `plan = createPlanner(rawTasks, FROZEN_MODE)`；note `◆ 并行跑批标签=${TAG} | MAX_CONCURRENT=... | FROZEN_MODE=... | 任务 N 个`；逐任务 note `  · ${id} scope=${scope}${freezable?'':'（不可冻结：cacheEnabled=false）'} name=${name}`。
- `launch(task, frozen)`：
  - `outPath = logs/run-parallel-<TAG>-<id>.out`；`fd = fs.openSync(outPath,'w')`。
  - `env = {...process.env}`；若 frozen → `env.BACKTEST_TICK_CACHE_FROZEN='1'`；否则 **`delete env.BACKTEST_TICK_CACHE_FROZEN`**（保证 warm 任务不被外部 env 污染）。
  - `spawn(process.execPath, ['main.js','start-experiment','-e',task.id,'--force'], {cwd:WT, env, stdio:['ignore',fd,fd]})`（stdout+stderr 合并进 out 文件；stdin 忽略）。
  - `t0=Date.now()`；`active.set(task.id, entry)`；超时定时器 `TIMEOUT_S*1000`：置 `timedOut=true` → `child.kill('SIGTERM')` → 10s 后 `child.kill('SIGKILL')`。
  - note `━━ ${id} 开始（MODE=${frozen?'frozen 只读快照':'warm 正常预热'}，scope=${scope}）`。
  - `child.on('close',(code,signal))`：仅首次（`entry.done` 守卫）；清定时器与 killTimer；关 fd；`active.delete(id)`；`finishTask(task, frozen, code, signal, entry.timedOut, t0, outPath)`。
  - `child.on('error', err)`：置 done/清定时器/关 fd/删 active；note `FAIL ${id} spawn 失败: ${err.message}`；`finishTask(task, frozen, 1, null, false, t0, outPath)`。
- `finishTask`：`collectTaskResult` → 写 done 文件 `logs/run-parallel-<TAG>-<id>-done.txt`（内容见 5.2.4）→ note done 文本（多行缩进 4 空格）→ summary 追加 done 文本 → `plan.onFinish(task, res.ok)` → `!res.ok` 则 `rc=1`，否则 note `${id} 跑批完成（用时 Xs | MODE=... | STATS）` → `pump()`。
- `pump()`：若 `finished` 返回；`stopping` 时等 `active.size===0` → `finalize(1)`；否则 `while (active.size < MAX_CONCURRENT) { next=plan.nextRunnable(); if(!next) break; plan.onStart(next.task,next.frozen); launch(task,frozen) }`；若 `plan.allDone() && active.size===0` → `finalize(rc)`；若 `active.size===0` 但未 allDone（调度器防空）→ note `FAIL 调度器无活跃任务但仍有未完成任务: ...` → `finalize(1)`。
- 信号：`SIGINT`/`SIGTERM` 首次触发 `stopping=true`，note `收到 ${sig}：停止派发新任务，终止 N 个在跑任务`，对 active 全部 `SIGTERM`；若 `active.size===0` 立即 `finalize(1)`；否则等子进程 close 触发 `pump()` → active 清空后 `finalize(1)`。第二次信号被 `stopping` 忽略（不会升级 SIGKILL）。
- 顶层 `main().catch`：note `FAIL 跑批器异常: ...`；追加 `PARALLEL_DONE <TAG> rc=1`；exit 1。

#### 5.2.4 单任务结果判定 `collectTaskResult`（输出协议核心）

1. 耗时 `elapsed = Math.round((Date.now()-t0)/1000)`；若 `timedOut` note `FAIL ${id} 超时 ${TIMEOUT_S}s，已 kill`。
2. 找最新实验日志：扫描 `LOG_DIR` 中以 `experiment-<id>-` 开头且 `.log` 结尾的文件，取 `mtimeMs` 最大者（`>=` 更新）；无 → note `FAIL ${id} 找不到日志（out: ...）`，返回 `{ok:false, doneText:'EXP=...\nHEAD=...\nRC=...\nMODE=...\nSCOPE=...\nLOG=NONE\n'}`（无其它字段）。
3. `content = readFileSync(logPath,'utf8')`；`lines = content.split('\n')`。
   - `E = countLinesWith(lines, '[ERROR]')`；`W = countLinesWith(lines, '落库失败')`；`G = countLinesWith(lines, '因子门异常')`（逐行 `includes` 计数；**完整性三条**）。
   - `stats = afterLastMarker(lastLineWith(lines, '收益统计已写入'), '📊 ')`：取最后一条含该子串的行，再截去最后一个 `'📊 '` 之前（找不到 marker 返回整行）。
   - `replay = afterLastMarker(lastLineWith(lines, '回放完成'), '✅ ')`。
   - `packLine = afterLastBracket(lastLineWith(lines, '策略包解析')).slice(0,260)`：取最后一条含 `策略包解析` 的行，截去最后一个 `'] '` 之前，截 260 码元。
   - `ptLine = afterLastBracket(lastLineWith(lines, 'pointType 模块启用')).slice(0,200)`。
   - `typeLines`：所有满足 `(/点位类型|pointType/) && (/激活|不激活|停用/)` 的行，`slice(0,4)`（**前 4 条**），每条 `afterLastBracket(...).slice(0,300)`，`join('\n')`。
   - `rcStr = code != null ? String(code) : 'signal:'+(signal||'?')`。
   - `HEAD = execSync('git rev-parse --short HEAD',{cwd:WT})`（每次取当前短 HEAD）。
4. `doneText` 字段顺序（逐行，固定）：
   ```
   EXP=<id>
   HEAD=<short>
   RC=<rcStr>
   MODE=<frozen?'frozen':'warm'>
   SCOPE=<task.scope>
   LOG=<logPath>
   ERROR=<E> WRITE_FAIL=<W> GATE_EXC=<G>
   REPLAY=<replay>
   STATS=<stats>
   PACK=<packLine>
   PT=<ptLine>
   TYPES=<typeLines 多行>
   ```
   （`TYPES` 内嵌换行；done 文件完整写入；note 时多行统一缩进 4 空格）。
5. `ok` 判定（全部满足才 true）：
   - `code === 0 && !timedOut`；否则 note `FAIL ${id} 引擎退出码 ${rcStr}（见 ...）`。
   - `E === 0 && W === 0 && G === 0`；否则 note `FAIL ${id} 完整性三条不为 0（ERROR=... ...）`。
   - `content.includes('收益统计已写入')`；否则 note `FAIL ${id} 日志无「收益统计已写入」`。
   - `content.includes(EXPECT_PACK)`；否则 note `FAIL ${id} 引擎横幅没有主包 ${EXPECT_PACK}`。
   - `content.includes(EXPECT_PT)`；否则 note `FAIL ${id} 引擎横幅没有 ${EXPECT_PT}`。
   - 注意：`EXPECT_PACK`/`EXPECT_PT` 是**全日志子串包含**（不是仅横幅行），理论上任意行含该串即通过；文档/版本文档须避免误命中。
6. `summaryLine = 用时 ${elapsed}s | MODE=${frozen?'frozen':'warm'} | ${stats}`（ok 时 note）。
7. 日志解析依赖（M2 Rust 引擎必须逐字产出，见 §5.4）：
   - `收益统计已写入` 行由 `BacktestEngine._runMainLoop` finally 写（格式 §4.1.4）。
   - `回放完成` 行由 `_runMainLoop` 成功路径写（格式 §4.1.4 第 2 步；完整模板见 `BacktestEngine.js` L2447-2458，含 `回放完成，耗时 ... | 初始 ...`）。
   - `策略包解析` 行由 `AbstractTradingEngine._resolveStrategyPack` 写：`📦 策略包解析 | ${name} v${version} | 买X/Y 腿...`，含 `v<version>`；`EXPECT_PACK` 即此 `v…`。
   - `pointType 模块启用` 行：`🧭 pointType 模块启用 | ${POINT_TYPE_VERSION}`（仅当包 `modules.pointType` 启用）；同时还有 `🧭 pointType 激活（注册表缺省/实验级覆盖）| 激活 ... | 未激活 ... | 专属腿停用 ...` 提供 `TYPES`。
   - `[ERROR]` 由 `Logger`（`[ISO] [ERROR][module][expId] msg`）；`落库失败` 关键字来自引擎/基类错误文案（如 `回放代币落库失败`、`因子卖出过滤拦截行落库失败（已吞）`、live 相关 `落库失败` 等），`因子门异常` 来自 `AbstractTradingEngine` 的 WARN `因子门异常（fail-open 放行） | ...`（**无 `[ERROR]` 但跑批器仍单独计数 G**——三者独立判 0）。
   - Logger 文件名：`logs/experiment-<expId>-<UTC 日期 YYYY-MM-DD>.log`（`toISOString().split('T')[0]`）。跑批器只取**最新 mtime 的一个**日志文件；跨 UTC 午夜的长跑会把前半段留在旧日期文件 → `E/W/G` 与 marker 可能只统计后半段（风险，§8 OQ-12）。

### 5.3 `scripts/tmp-run-backtests-serial.sh`

- 用法：`[EXPECT_FP=FP75] setsid nohup bash scripts/tmp-run-backtests-serial.sh <ancestor提交> <标签> <超时秒> <期望 PT> <期望主包版本> <实验id> [<实验id>…]`；脚本 `set -uo pipefail`（**无 `-e`**，未定义变量/管道失败语义按 opt）。
- `WT="$(cd "$(dirname "$0")/.." && pwd)"`；`cd "$WT"`；`mkdir -p logs`。
- 位置参数：`ANCESTOR=$1 TAG=$2 TIMEOUT_S=${3:-3600} EXPECT_PT=$4 EXPECT_PACK=$5 shift 5`；校验前五非空且剩余 ≥1 id，否则 usage exit 1。`EXPECT_FP=${EXPECT_FP:-FP75}`。
- 汇总 `logs/run-serial-$TAG-summary.txt`（`rm -f` 重置）；`note` `[$(date -u +%FT%TZ)] $* | tee -a "$SUM"`；`fail` note `FAIL $*` + `SERIAL_DONE $TAG rc=1` → exit 1。
- 闸门：
  1. `OTHER=$(git status --short | grep -v '^??' || true)` 非空 → fail；`git merge-base --is-ancestor "$ANCESTOR" HEAD` 失败 → fail `HEAD $(git rev-parse --short HEAD) 不含指定提交 $ANCESTOR`。
  2. 树内版本断言 node -e（同 parallel 的 require 与打印，传 `head EXPECT_PT EXPECT_FP`）但 `ok` 额外要求 `R.POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit').active===false` → **当前注册表 rhythm.active=true，闸门必挂**（陈旧）。失败文案 `树内版本断言不过（期望 ... / 普通做市币激活 / 强势做市币不激活）`。
  3. 运行中回测检查：`RUNNING_BT=$(node scripts/tmp-check-running-backtest.cjs 2>/dev/null || true)`；非空 → fail `有别的回测在跑（同一时间只跑一个回测）：...`。**坑**：`tmp-check-running-backtest.cjs` 查询失败 exit 2 且错误打 stderr（被 2>/dev/null 吞）→ `|| true` 后变量为空 → **静默放行闸门**（parallel 对查询失败 fail-loud）。
  - note `闸门通过：HEAD=$(git rev-parse --short HEAD)`。
- 逐 ID 串行循环（`for ID in "$@"`）：
  - note `━━ $ID 开始`；`node main.js start-experiment -e "$ID" --force > logs/run-serial-$TAG-$ID.out 2>&1 &`；`PID=$!`；`T0=$(date +%s)`。
  - 轮询 `kill -0 "$PID"` 每 5s；`[ $(( $(date +%s) - T0 )) -gt "$TIMEOUT_S" ]` → `kill "$PID"`（只 SIGTERM，不 SIGKILL、不等退出）→ `fail "$ID 超时 ${TIMEOUT_S}s，已 kill"`（**fail 直接 exit 1，后面任务不跑，不发 SERIAL_DONE 之外的汇总**；子进程可能仍在写）。
  - `wait "$PID"; ERC=$?`（注意 `set -e` 未开）。
  - `LOG=$(ls -t logs/experiment-${ID}-*.log 2>/dev/null | head -1)`；空 → note `FAIL $ID 找不到日志`，`RC=1; continue`（**continue 后续任务**）。
  - `E=$(grep -ac '\[ERROR\]' "$LOG")`；`W=$(grep -ac '落库失败' "$LOG")`；`G=$(grep -ac '因子门异常' "$LOG")`（`grep -c` 计匹配行数；`-a` 当文本）。
  - `STATS=$(grep -a '收益统计已写入' "$LOG" | tail -1 | sed 's/.*📊 //')`；`REPLAY=$(grep -a '回放完成' "$LOG" | tail -1 | sed 's/.*✅ //')`；`PACKLINE=$(grep -a '策略包解析' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-260)`；`PTLINE=$(grep -a 'pointType 模块启用' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-200)`；`TYPES=$(grep -a '点位类型\|pointType' "$LOG" | grep -a '激活\|不激活\|停用' | head -4 | sed 's/^.*\] //' | cut -c1-300)`。
  - done 文件 `logs/run-serial-$TAG-$ID-done.txt` 与追加 summary（`tee` 两次：先 tee done 再 tee -a summary）：字段顺序：
    ```
    EXP=$ID
    HEAD=$(git rev-parse --short HEAD)
    RC=$ERC
    LOG=$LOG
    ERROR=$E WRITE_FAIL=$W GATE_EXC=$G
    REPLAY=$REPLAY
    STATS=$STATS
    PACK=$PACKLINE
    PT=$PTLINE
    TYPES=$TYPES
    ```
    （**无 MODE/SCOPE/LOG 位置差异**：serial 把 LOG 放在 RC 后；parallel 有 MODE/SCOPE 在 LOG 前。）
  - 输出顺序（B5，stdout 与 summary 同序）：先 `tee done.txt | tee -a summary` 写 done 块（stdout+summary），**之后**逐条 FAIL note（`FAIL $ID 引擎退出码 …` → 完整性三条 → 无收益统计 → 主包 → PT；顺序固定），再成功时 note `$ID 跑批完成（用时 Ns）`；失败不中断（继续下一 ID，`RC=1`）。
  - `OK=1`；逐条：`ERC == 0`（`$?` 为数值；信号终止时 shell `wait` 得 `128+signal`，如 SIGTERM=143、SIGKILL=137、SIGINT=130——非 parallel 的 `signal:SIGTERM` 字符串）；`E=0 && W=0 && G=0`；日志含 `收益统计已写入`；日志含 `EXPECT_PACK`；日志含 `EXPECT_PT`；任一失败 note `FAIL $ID ...` 并 `OK=0`；全过 note `$ID 跑批完成（用时 Ns）`。
- 结束：note `串行回测结束 rc=$RC`；追加 `SERIAL_DONE $TAG rc=$RC`；exit `$RC`。
- `ENGINE_FALLBACK=js`（§5.4.2，serial 同样适用）：仅 spawn 级故障时可在 note `━━ $ID 开始` 之后追加 `▷ $ID ENGINE=rust spawn 级故障，按 ENGINE_FALLBACK=js 回退: <msg>` 并以 JS 命令重试；env 原样继承（serial 不增删 `BACKTEST_TICK_CACHE_FROZEN`）。

**与 parallel 的关键差异表（M2 统一/保留需明确）**：

| 维度 | parallel | serial |
|---|---|---|
| 并发 | `MAX_CONCURRENT`，同 scope 编排（warm/frozen） | 严格单任务串行 |
| 闸门 rhythm.active | 不要求停用（T362+） | **要求 `false`（陈旧，必挂）** |
| 默认 EXPECT_FP | FP75（陈旧） | FP75（陈旧） |
| 运行中回测查询失败 | fail-loud | 静默放行（`|| true` + stderr 吞） |
| 目标实验行校验 | 存在 + `trading_mode==='backtest'` | 无（仅按 id 直接启动） |
| 重复 ID | 拒绝 | 不检查（`--force` 重跑同实验，可能重复写入/污染） |
| frozen env | frozen 设置 `BACKTEST_TICK_CACHE_FROZEN=1`，warm 主动 `delete` | 不设置也不删除（继承调用方 env；若外部已设 frozen 会全任务 frozen） |
| 超时处理 | SIGTERM → 10s SIGKILL；timedOut 记失败并继续后续任务 | SIGTERM 后立即 fail 退出（不 SIGKILL/不等；后续任务不跑） |
| 单任务失败 | 继续跑其它任务，rc=1 | 继续跑其它任务（超时/闸门除外），rc=1 |
| 找不到日志 | done 写 `LOG=NONE` 短形状；继续 | note FAIL + `RC=1; continue`（不写该任务 done） |
| done 字段 | 含 MODE/SCOPE | 无 MODE/SCOPE |
| 汇总终态行 | `PARALLEL_DONE <TAG> rc=<rc>` | `SERIAL_DONE <TAG> rc=<rc>` |
| 信号 | SIGINT/SIGTERM 优雅停派发+杀活跃 → finalize(1) | 无 trap |
| 日志解析 | JS `lastLineWith/afterLastMarker/afterLastBracket` | grep/sed/cut（等价但 sed 贪婪规则需 fixture 核对） |

### 5.4 M2 Rust 接管入口与 `ENGINE=rust` 回退设计契约

> 以下为**对 Runner/CLI 的契约要求与建议**（本 spec 不改 JS/脚本；具体落地由 M2 任务卡定）。目标：在不改跑批器解析/汇总协议的前提下，可把单任务引擎从 `node main.js start-experiment -e <id> --force` 切到 Rust，并可回退 JS。

#### 5.4.1 当前启动命令（必须等价替换的接口面）

- parallel：`spawn(process.execPath, ['main.js','start-experiment','-e',id,'--force'], {cwd:WT, env, stdio:['ignore',fd,fd]})`
- serial：`node main.js start-experiment -e "$ID" --force > logs/run-serial-$TAG-$ID.out 2>&1 &`
- 两者：`cwd = WT`（缓存目录 `data/tick-cache/backtest`、日志目录 `logs/`、`config/.env` 均相对 cwd）；`env` 继承（frozen 见上）；stdout/stderr 进 `logs/run-<kind>-<TAG>-<id>.out`；**实验日志另由 Logger 写 `logs/experiment-<id>-<UTC 日期>.log`**（跑批器只读实验日志，不读 out 文件做判定，除报错提示）。
- `main.js start-experiment` 行为面（Rust 必须复刻或等价提供）：
  1. 加载 `config/.env`；`dbManager` 连接（service key）。
  2. `acquireExperimentLock(experimentId)`：`os.tmpdir()/richer-js-exp-<id>.lock`，`writeFileSync(wx)` 原子抢锁，payload `{pid, cmd: process.argv.join(' '), acquiredAt: ISO}`；撞锁读 holder → pid 活性（`kill(pid,0)`，EPERM 算活）→ **读 holder.pid 的 OS 命令行** `/proc/<pid>/cmdline`（linux）或 `ps -p pid -o command=`（**不是**读 payload.cmd）→ 命令行含实验 id → 拒启 `EXPERIMENT_LOCK_HELD`（**exit 1 且不改实验状态**）；pid 死/损坏/复用 → 删锁重试（最多 3 轮）；3 轮不收敛 → fail-closed 拒启；`unknown-alive`（cmdline 读不到）→ fail-closed。**跨引擎互操作（非阻断 #9）**：Rust 进程 argv 必须包含实验 id（`-e <id>` / `--experiment-id <id>` 满足）否则 JS 侧/cmdline 检查会误判为 pid 复用；Rust 读锁时也必须按 OS cmdline 判定（不得只读 payload.cmd，遇到 JS 进程写入只含诊断 cmd 也恰是 argv，但读 OS 才是契约）。
  3. 加载实验（experimentFactory.load）；不存在 → 抛错 → `updateStatus(id,'failed')` → exit 1。
  4. 状态校验：非 `initializing` 时 `--force` → `updateStatus(id,'initializing')`（payload **仅 `{status:'initializing'}`**：无 `updated_at`、不调 Date；`ExperimentFactory.updateStatus` 内部 catch DB 错返回 false，main.js 不因失败中止）继续；否则按状态报错（`实验已在运行中/已完成/启动失败/已停止，不能启动…`）→ exit 1。
  5. 按 `tradingMode` 创建引擎；`backtest` → `BacktestEngine`；`engine.initialize(id)`；`start()`（**JS 回测 main.js 不预置 running**；`engine.start()` 内 `_updateExperimentStatus('running')` 写 `{status:'running', updated_at, started_at, stopped_at:null}`；完成/停止写 `completed`/`stopped` 且带 `stopped_at`，回放内部失败写 `failed` **不带 `stopped_at`**（`{status:'failed', updated_at}`，同 #7））；回测自动跑完，不 setupGracefulShutdown/不 `process.stdin.resume()`，不释放锁（正常退出后下次靠 pid 死自愈）。**Rust CLI 边界（B4 Lead 裁定）**：`richer-cli backtest` 保持 `BacktestApp` 在 `initialize` 成功后、`engine.start()` 前写 running 的拆法（`StatusUpdate::running` 同一 payload 与 Clock 次序 `ExperimentStatusUpdatedAt`→`ExperimentStatusStartedAt`），与 JS 可观察 DB 序列/Clock 等价；`BacktestEngineRun::start` 不得再写 running（不双写）。
  6. 启动期失败捕获（**B7 关键**）：`main.js` 的 `catch` 只捕获 `--force`/load/状态校验/`initialize` 等抛到 `startByExperimentId` 的异常 → 非锁错误 `releaseExperimentLock(id)` + `updateStatus(id,'failed')` + **`process.exit(1)`**；`updateStatus('failed')` payload = `{status:'failed', stopped_at: Clock ISO}`（**无 `updated_at`**；JS 两次 `new Date().toISOString()`，后者覆盖 stopped_at → `ExperimentStatusStoppedAt` ×2 取第二次）；锁拒启 `EXPERIMENT_LOCK_HELD` → **exit 1 且不动状态**。
  7. 回测引擎运行时：`_runMainLoop` 整体 `try/catch/finally`：回放期任何异常（含尾部 flush 抛错）被 **内部 catch 吞掉**（只 `logger.error('❌ 回放执行失败: ...')` + stack，不外抛），`completedSuccessfully=false` → finally 写终态 `failed`（**`_updateExperimentStatus('failed')` → payload `{status:'failed', updated_at}`，不写 stopped_at**；`_finalStatusSet=true` 若状态写成功）→ 不写 stats → `start()` 正常 resolve → **main.js 退出码 0**；成功路径写 `completed` + stats + 日志，退出 0；`initialize` 期装载失败才走第 6 条 exit 1；finally 状态写失败则日志 `更新实验状态失败: ...`、`_finalStatusSet=false`、不写 stats、退出 0（runner 仍因 ERROR/无 stats 行判败）。具体主流程需 `backtest-engine.md` 覆盖；本 spec 固定其输出面与退出码语义。
- Rust 接管入口契约（**B7 修正统一**）：`richer-cli backtest -e <id> --force`（`--experiment-id <id>` 为长名等价；**不再使用 `--experiment`**）；二进制路径 `RICHER_BIN`（缺省 `rust/target/release/richer-cli`，相对 WT）；必须支持 `-e/--experiment-id` 与 `--force` 及等价副作用（argv 含 id 满足锁检查）。runner `ENGINE=rust` 按此固定调用串。若保留 `start-experiment` 别名，同样支持 `-e/--experiment-id`。

#### 5.4.2 `ENGINE` 分发与回退设计（契约）

| env | 取值 | 行为 |
|---|---|---|
| `ENGINE` | 未设 / `js` | 现状：`node main.js start-experiment -e id --force`（**M2 首阶段缺省值，保证回退**） |
| `ENGINE` | `rust` | 用 Rust 引擎启动：`<RICHER_BIN> backtest -e <id> --force`（`--experiment-id <id>` 等价，**不用 `--experiment`**）；cwd/env/stdio 与 JS 完全相同（含 frozen env 处理） |
| `ENGINE` | 其它 | fail-fast 报错退出（不得静默回落 JS） |
| `RICHER_BIN` | 缺省 `rust/target/release/richer-cli` | `ENGINE=rust` 时使用；不存在/不可执行 → 见回退策略 |
| `ENGINE_FALLBACK` | `off`（建议缺省）/ `js` | **仅 spawn 级故障**（ENOENT/EACCES/二进制缺失）且设为 `js` 时可改走 JS；**不在 Rust 进程已成功启动后中途失败时自动回退**（中途失败已写部分 DB/缓存/日志，回退会双写与污染统计） |

- **强烈建议默认策略**：`ENGINE` 缺省 `js`；`ENGINE=rust` 时任何 Rust 故障都按任务失败处理（rc=1 + done/summary 记录），回退靠操作者显式改 `ENGINE=js` 重跑（`--force`）。理由：中途自动回退会产生重复 signal/trade/token 行、双重 `experiments.stats` 计算与竞争同一 tick 缓存；且 frozen 模式下回退 JS 会读同一缓存目录，若 Rust 半途写过则破坏「同窗同快照」前提。
- `ENGINE` 必须作为普通环境变量传给子进程（Rust 进程可见并可打印到启动日志供留痕；建议引擎横幅打印 `ENGINE=rust ...` 但不影响闸门子串）。
- Runner 解析/汇总协议**完全不因 ENGINE 改变**：done 文件字段、summary 终态行、`MODE/SCOPE`、完整性三条、版本断言、STATS/REPLAY 截取全部沿用。

#### 5.4.3 Rust 引擎必须满足的输出与副作用清单（验收硬条件）

| # | 契约 | 细节 / 来源 | 验收方式 |
|---|---|---|---|
| 1 | 退出码（**B7 三态**） | ① 锁拒启/实验不存在/load/initialize/启动期异常（`main.js` catch 路径）→ **exit 非 0（JS=1）**（锁拒启不改状态；其它启动失败 `updateStatus failed`）；② **回放期失败 → JS exit 0**（`_runMainLoop` 内部 catch 吞错，终态 `failed` + ERROR `❌ 回放执行失败: ...` + 无 `收益统计已写入`；runner 靠 E>0/无 stats 行判 FAIL）；③ 成功 completed → exit 0。Rust 默认**逐位复刻三态**；若有意改为「回放失败非 0」须 Lead 批准并同步 runner 验收/台账 | runner `RC=` 判 0；故障注入验证 ② 的 JS 实跑退出码=0 且 done 判 FAIL |
| 2 | 单实例锁 | 同 JS：`<tmpdir>/richer-js-exp-<id>.lock`（`wx` + pid 活性 + **读 OS cmdline** 校验含 id + stale 自愈；锁拒启不改实验状态）；Rust argv 必须含 id；Rust 判他人锁同样读 OS cmdline | 双启并发测试（JS↔Rust 互锁）；锁拒启 exit 非 0 且状态不变 |
| 3 | 状态迁移 | `initializing` → 运行中 → `completed`/`failed`；`--force` 对非 initializing 置 initializing（payload 仅 `{status:'initializing'}`）；启动失败置 failed（payload `{status:'failed', stopped_at}`，时钟两次取第二；锁拒启除外）；回放失败 finally 置 failed（payload `{status:'failed', updated_at}` 无 stopped_at）；running payload 含显式 `stopped_at:null` | DB 行断言/时钟脚本断言 |
| 4 | 日志文件 | `logs/experiment-<id>-<UTC YYYY-MM-DD>.log`，追加写 UTF-8；行格式 `[ISO-Z-ms] [LEVEL][module][expId] message[ | json]`（`LEVEL∈{DEBUG,INFO,WARN,ERROR}`）；同时按 JS Logger 行为 echo 到 stdout/stderr（out 文件）——**quirk（非阻断 #8）**：JS `_consoleEchoDisabledFor(file)` 在 fd1/fd2 与实验日志文件同 dev+ino 时**跳过 console 复读**（防 truncate/append 互踩）；runner 场景 out 文件与实验日志不同 inode，故 echo 同时发生；重定向自测同文件时应禁用 echo | fixture 文本解析；`[ERROR]` 计数；echo 开关 fixture |
| 5 | 关键 marker 行 | `策略包解析`（含 `v<version>` 与 `modules=...`）、`pointType 模块启用`（含 `PT###`）、`pointType 激活（...）`（含 激活/未激活/停用；供 `TYPES` 前 4 行）、`回放完成`（含 `✅ `）、`收益统计已写入`（含 `📊 `，模板 §4.1.4）、`实验终态: completed|failed` | 跑批器解析断言（fixture 对齐 §5.2.4） |
| 6 | 版本字符串 | `POINT_TYPE_VERSION`（如 `PT333`）全文出现（经 `pointType 模块启用` 行）；主包 `v<version>` 出现（经 `策略包解析` 行）；FP 版本在闸门子进程已校验（Rust 引擎不参与闸门，但日志建议打印） | `content.includes(EXPECT_PT/EXPECT_PACK)` |
| 7 | 完整性三条 | 日志中 `[ERROR]`、`落库失败`、`因子门异常` 计数必须为 0（成功任务）。Rust 必须：瞬断重试成功→WARN；最终失败→ERROR（含语义一致文案）；因子门评估异常（fail-open 放行）→ WARN 且含子串 `因子门异常`（否则会漏检）；落库失败类文案保留 `落库失败` 关键词（或若 Rust 重构文案需 Lead 关闭/替换跑批器检查——不建议） | 正常跑批 E=W=G=0；故障注入场景计数对齐 |
| 8 | 写库完整性与顺序 | 尾部 `await flush`/写入完成后才写状态 completed 与计算 stats；trades/signals 全部落库后 stats 可读到全部成交；失败批 ERROR 已产生 | DB 快照 + 日志；对比 `_test_backtest_write_buffer_async` |
| 9 | stats 写入 | 仅 `completed && _finalStatusSet` 计算并 `update experiments.stats`（9 键）；失败打 ERROR `回测结束 stats 计算失败（终态不受影响）: ...`；成功打 `📊 收益统计已写入: ...`（模板 §4.1.4） | 对拍 stats 对象逐字段 + 日志行 |
| 10 | 缓存/冻结/开关 | 遵守 `BACKTEST_TICK_CACHE_FROZEN=1`、`backtest.frozenTickCache`、`cacheEnabled`、`forceRefreshCache`、`writeBufferEnabled`、`writeNormalSignals`、`signalGateReal` 等实验 config 开关；读写路径/格式与 §2 完全兼容；**`writeBufferEnabled=false` 按 §3.7 第 7 条逐字复刻**（信号 update 静默丢弃、saveToken/updateTokenStatus 吞错、snapshot 真实时钟与 ERROR） | 缓存目录文件对比 + frozen 测试 + fixture `disabled_paths` |
| 11 | 超时信号（**默认已定，逐字对标 JS**） | JS 回测 main.js **不注册 graceful shutdown**（仅非 backtest 调用 `setupGracefulShutdown`/`stdin.resume`）；SIGTERM 默认终止进程，未 flush 的尾部批次丢失接受，依赖已周期 flush 批次 + tmp+rename（缓存半写不会冒充有效）；SIGKILL 同理无法捕获。Rust 默认同样不注册退出 flush、收到 SIGTERM 立即退出（保证不写坏缓存/不留半成品 meta）；runner 超时路径（SIGTERM→10s SIGKILL，timedOut 判 FAIL）保持不变 | 注入超时/发 SIGTERM 后校验：进程退出、缓存文件可读/失配自愈、无半写 meta；不要求尾批落库 |
| 12 | 不污染 stdout 协议 | stdout/stderr 仅作 ops 日志（进 out 文件）；不得依赖 stdout 作为机器协议（runner 不解析 out）；探测 `dbManager` 初始化日志不影响（runner 已压 console；Rust 同样避免在 `$(...)` 通道输出） | 执行核验 |
| 13 | 并行安全 | 同 scope frozen 多臂读同一 base+delta 快照；warm 单写；不同 scope 可并行；进程间锁文件/tmp pid 后缀 | `_test_backtest_parallel_runner` 场景 + 实跑 |

#### 5.4.4 Runner 侧 M2 建议改造点（需另任务卡，本 spec 只列契约）

1. **启动分发可注入**：把 `launch` 的命令构造抽成函数（`engine === 'rust' ? [RICHER_BIN, 'backtest', ...] : [process.execPath, 'main.js', ...]`）并改为可单测；serial 脚本同理（`$ENGINE` 分支，注意 shell 数组/quote 与 `exec`）。
2. **日志解析纯函数化**：把 `countLinesWith/lastLineWith/afterLastMarker/afterLastBracket/collectTaskResult` 与 done 文本构造抽到 `scripts/lib/backtest-task-result.cjs`（或 Rust 对应 CLI 的测试模块），用 fixture 日志做零 DB 单测；当前嵌在 runner 主脚本内，无法被 `test-matrix` 单测直测。
3. **跨 UTC 日日志聚合**：按 run 开始时间筛选该实验本次运行涉及的所有 `experiment-<id>-*.log`（或让引擎单文件/固定命名），否则错误计数/STATS 可能漏前半段（OQ-12）。
4. **闸门统一**：serial 与 parallel 的 rhythm.active 断言、EXPECT_FP 缺省、running 查询失败语义、目标实验行校验、重复 ID、frozen env 处理对齐（需 Lead 裁定 serial 是否放宽，OQ-9）。
5. **超时/失败 kill 语义**：serial 超时目前只 SIGTERM 即 exit；建议与 parallel 一致（SIGTERM→等待→SIGKILL），避免孤儿进程继续写库/缓存。
6. **`seed-tick-cache.cjs`、`tmp-check-running-backtest.cjs` 失败语义**：前者补 `quote_token` 或废弃；后者查询失败应返回非 0 并被 serial 识别（或 serial 改内联查询 fail-loud）。
7. **汇总字段版本化**：保持现有字段名/顺序（ops 脚本可能解析）；若新增 `ENGINE=` 字段只能追加在末尾，不得改已有行。

### 5.5 测试锚、fixture 与 Rust 映射（跑批器）

- 测试锚：`test/_test_backtest_parallel_runner.cjs`（42 断言全过；A 组 scope/窗口 key 对锁（A4 分别断言 planner `case:` 与引擎 `case-` 不等）、B auto、C off/all、D 失败/不可冻结、E runner 源码锁子串断言：`git merge-base --is-ancestor`、运行中 backtest 查询、PT/FP 断言、`row.trading_mode !== 'backtest'`、完整性三条、完成/横幅、`env.BACKTEST_TICK_CACHE_FROZEN='1'`、`PARALLEL_DONE`、require planner、重复 id 检查）。serial 脚本**无单测**（只被 ops 手工调用；其陈旧闸门因此长期未被测出）。
- 外部依赖注入点与零 DB 单测策略：`backtest-parallel-plan.cjs` 已零依赖纯函数可直接 fixture 对拍；runner 主脚本的 DB/git/spawn 全部集中且未导出——Rust 侧拆为 `GateGit`/`VersionProbe`/`ExperimentQuery`/`Spawner`/`Clock` trait，纯解析函数独立可测（fixture 日志文本）；JS 侧现状以源码锁 + 真机 ops 跑批验证，M2 引入 Rust 后建议把解析抽纯（§5.4.4 第 2 条）补零 DB 单测。runner 的真实 DB 只在闸门③/读实验行两处（service key；失败即 fail-loud），子进程本身自带 DB 写入。
- Fixture 建议：
  - `bt.runner.scope_planner`：`computeTaskScope` 全分支 + `createPlanner` auto/off/all + 失败序列（直接对应单测 A–D 真值表，作为 Rust `parallel_plan` 对拍）。
  - `bt.runner.task_result_parse`：合成实验日志文本（含前缀 `[2026-…Z] [INFO][BacktestEngine][exp] ...`、`[ERROR]`、`落库失败`、`因子门异常`、策略包/pointType/回放完成/收益统计行），断言解析出的 `E/W/G/REPLAY/STATS/PACK/PT/TYPES` 与 doneText 逐字（parallel 规则与 serial sed/cut 规则分别 fixture）。
  - `bt.runner.gate_snippets`：记录闸门 node 片段在当前注册表下的输出与退出码（PT333/FP183；注意 serial 陈旧断言）。
  - `bt.runner.engine_contract`：M2 Rust 引擎的日志样本必须通过同一 parser fixture；`ENGINE=js|rust` 两路解析结果相同字段结构。
- Rust 映射：`richer-backtest::parallel_plan`（或 `richer-cli::parallel_plan`）：`window_scope_key`、`compute_task_scope`、`Planner` 纯状态机；`richer-cli::runner`：任务结果解析、闸门检查（git + 版本子进程 + PostgREST 查询）、子进程派发/超时/信号、summary/done 写入；`richer-cli::backtest`：单任务引擎入口（调用 `richer-backtest` 回放）。切片：
  1. **R1 纯调度**（夹具 `scope_planner`）。
  2. **R2 解析/协议**（夹具 `task_result_parse`；含 JS serial/parallel 差异字段表）。
  3. **R3 闸门与 DB 查询**（Fake Supabase 测 ③ 查询形状与失败语义；git 闸门集成测试）。
  4. **R4 子进程编排**（可注入 spawn/时钟/信号；对拍 dry-run 顺序与 done/summary 字节）。
  5. **R5 `richer-cli backtest` 单任务入口**（见 §5.4.3 截图清单；与 M2 引擎集成测试）。

### 5.6 OPEN-QUESTION（跑批器 / M2 接管）

- **RN-OQ-1（默认 ENGINE 与回退策略）**：建议缺省 `ENGINE=js`、`ENGINE=rust` fail-loud 不回退、可选 `ENGINE_FALLBACK=js` 仅处理 spawn 级故障；请 Lead 确认。是否需要在 gate 通过后根据环境自动切 rust（不建议：回测结果对拍窗口需要显式控制）。
- **RN-OQ-2（serial 脚本陈旧闸门）**：serial 要求 `rhythm.active===false`，当前注册表 `rhythm.active===true` → 已不可用。选择：① 放宽到与 parallel 一致的断言（推荐，T362 裁定已有）；② 维持并视为「serial 已废弃，统一用 parallel」；③ 显式加开关。需 Lead 裁定（涉及脚本行为变更，本 spec 不改）。
- **RN-OQ-3（EXPECT_FP 缺省）**：两脚本缺省 `FP75` 已陈旧；建议改为必填或读注册表当前值并断言（显式传值更防呆）；M2 Rust 闸门同样需明确期望 FP/PT/主包版本来源（从环境/参数，不从树内自读以免自证）。
- **RN-OQ-4（`EXPECT_PACK`/`EXPECT_PT` 全文 includes 过宽）**：当前匹配全日志，任意行包含即通过；Rust 引擎日志若在别的行出现 `v185`/`PT333` 会造成假通过。建议改为匹配特定行前缀（改 runner 时同步升级契约与 fixture）。
- **RN-OQ-5（日志跨 UTC 日）**：Logger 文件按 UTC 日期切换，runner 只取最新文件；长跑跨日会漏统计前一日 ERROR/stats 位置差异（stats 在末尾通常不受影响，但 E/W/G 会少计）。建议引擎单 run 单文件或 runner 聚合本次运行所有日期文件；需改动 Logger/Runner，请 Lead 定。
- **RN-OQ-6（`tmp-check-running-backtest.cjs` 假阴性）**：查询失败返回 2 被 serial `|| true` 吞 → 闸门静默放行；建议 serial 改为直接检查退出码（或内联查询 fail-loud）。
- **RN-OQ-7（serial 超时/重复 ID/目标行校验）**：serial 缺 parallel 的防呆；若保留 serial，建议补齐或声明只读兼容；M2 是否要求 serial 支持 `ENGINE=rust`（建议支持，统一入口）。
- **RN-OQ-8（frozen 快照覆盖范围与 runner 承诺，默认已收窄）**：runner 注释称 frozen「零 DB 装载查询/同窗同行快照」；实际 §2.6/TC-OQ-4 默认保持 JS 现状：源实验/Case 通道 token 元数据与 Case 成员仍查 DB，源实验通道无 graduation sidecar；同窗同快照仅覆盖 tick 行 + 窗口 token-meta + 窗口/Case graduation sidecar。**默认**：Rust 逐字保持 + runner 注释/文档按此收窄；是否扩展 sidecar 覆盖源实验/Case 通道属行为变更，需 Lead 另裁。
- **RN-OQ-9（gate 子进程版本断言与 Rust 引擎版本）**：闸门验证的是**树内 JS 注册表版本**；Rust 引擎的 PT/FP/主包版本必须另行自证一致（Rust 横幅打印期望版本 + 对拍 fixture 锁定），否则「树内版本正确但 Rust 二进制旧」的假通过。建议 M2 任务卡要求：Rust 引擎启动日志打印其编译时注册表/FP/包版本并与闸门期望比对（runner 已检查日志含 EXPECT_PT/EXPECT_PACK，但需确保 Rust 打印的是自身版本而非读 JS 注册表）。
- **RN-OQ-10（`ENGINE=rust` 下统计与日志时间格式）**：`savedAt/calculatedAt/updated_at/日志时间戳` 仍取墙钟；对拍需固定/排除；Rust 时间格式（毫秒 3 位 ISO Z）必须与 JS `toISOString()` 一致（日志解析不校验时间戳但 ops 依赖）。
- **RN-OQ-11（超时 SIGTERM 行为，默认已定）**：默认**逐字对标 JS**：回测不注册 graceful shutdown（`main.js` 仅非 backtest 设 `setupGracefulShutdown`/`stdin.resume`）；SIGTERM 立即终止，尾部未 flush 批次丢失接受；依赖周期 flush 的已落库批次 + 缓存 tmp+rename 原子性；runner 超时仍 SIGTERM→10s SIGKILL、timedOut 判 FAIL。§5.4.3 #11 已按此写验收；改为退出前 flush 属行为变更需 Lead 另裁。
- **RN-OQ-12（serial `STATS/REPLAY/PACK` 与 parallel 截取差异）**：`sed 's/^.*\] //'` 与 `afterLastBracket` 等价性依赖行内含 `] ` 的位置；若日志消息本身含 `] `（如 `[T202]`、数组 JSON）两种解析可能不同（serial 贪婪到最后一个 `] `，parallel 也是 lastIndexOf `'] '`，等价；但 `cut -c` 与 JS `.slice` 在非 ASCII 字符上不同：`cut -c` 按字节还是字符取决于 locale，中文可能切出半个字符；parallel `.slice` 按 UTF-16 码元）。建议 fixture 用含中文/emoji 的日志行锁两侧输出（`PACK/PT/TYPES` 字段）。**风险**：serial `cut -c1-260` 在 UTF-8 下多数 GNU cut 按字节可能截断多字节；实测本机/182 需核。

---

## 6. Rust crate 总映射与切片优先级

| 切片 | crate / 模块 | JS 对应 | 依赖 | 主要 fixture | 建议顺序 / 前置 |
|---|---|---|---|---|---|
| **S1** TickCache 纯 codec | `richer-backtest::tick_cache::codec` | `BacktestTickCache` meta/行/排序/hash/JSONL/gzip | `serde_json`、gzip、sha1、`richer-core` 时间 | `bt.tick_cache.sample_js_base`、`synthetic_miss_stale_frozen`、`meta_invalid` | M2 首批（无 tokio/DB） |
| **S2** TickCache 原子文件层 | `richer-backtest::tick_cache::store` | `_readMeta/_writeMetaAtomic/_writeDeltaAtomic/_writeSorted/_streamRead/clear` | S1、std fs | `delta_cases`、`frozen_errors` | S1 |
| **S3** TickCache 状态机 | `richer-backtest::tick_cache::state` | `getOrFetch/_getOrFetchInner/_miss/_stale` | S1/S2、trait `TickSource`、`Logger`、`Clock` | JS 单测所有场景 + `probe_shapes`（接口层） | S2 |
| **S4** 引擎装载接缝 | `richer-backtest::tick_source` + loader | `_fetchPlatformTicksRows/_fetchHeadTickId/_probeIncrementalTickId/_anchorRowExists/_mapPool` + `_loadRawTickRows/_loadWssTicks` | `richer-supabase`、S3、`richer-core::jsnum`、token 过滤纯函数 | `bt.tick_cache.probe_shapes`、`_test_backtest_case_channel` 相关段 | S3 + DB 适配（用 Fake client 单测） |
| **W1** WriteBuffer 纯逻辑 | `richer-backtest::write_buffer` | `isTransientDbError`/metadata 合并/批切分/flush 队列 | `serde_json`、`richer-core::jsnum`（日志格式化） | `bt.write_buffer.*`（除集成） | M2 并行 S1 |
| **W2** WriteBuffer 执行器+Supabase sink | `richer-backtest::write_buffer::executor` / `richer-supabase` | `_doFlush/_batchInsert/_batchSignalUpdates/_batchTokenStatusUpdates/_dbCallWithRetry/_batchUpsert` | W1、tokio/异步、Clock/Sleeper | `retry_table`、`fail_downgrade`、`transient_exhausted`、`update_pool` | W1 |
| **ST1** 官方统计纯函数 | `richer-backtest::stats::pnl_fifo` | `calculateTokenPnL`/`calculateStatsFromReturns` | `richer-core::jsnum`、时间解析、可选 ICU collator | `token_pnl_basic/order`、`from_returns`、`experiment_empty`、`log_format` | M2 首批（纯） |
| **ST2** 回合归因 | `richer-backtest::stats::round_attribution` | `attributeRounds`/`attributeExperiment`（纯部分） | ST1 同 cmp/parseFloat | `bt.round_pnl`（含 dust 分歧记录） | ST1 |
| **ST3** Stats 编排与写库 | `richer-backtest::stats::experiment` | `calculateExperimentStats`/`getTrades` + 引擎 finally 写入段 | ST1、`TradesSource` trait、Clock | `experiment_empty`、DB 形状单测 | ST1 + M2 引擎主流程 |
| **HR1** 小时统计（M6） | `richer-web::hourly_stats`（或 `richer-backtest::hourly_pure`） | `ExperimentHourlyStatsService` 纯函数 7 个 | `serde_json`、时间桶 | `bt.hourly_stats.pure` | 独立（不阻塞 M2 回放） |
| **HR2** 小时统计编排（M6） | `richer-web::hourly_stats::service` | `_build/_load*/缓存/查询红线` | HR1、trait DB、Clock、Logger | `hourly_stats.orchestration` | HR1 |
| **R1** 并行调度纯函数 | `richer-backtest::parallel_plan`（或 `richer-cli`） | `windowScopeKey/computeTaskScope/createPlanner` | 无 | `bt.runner.scope_planner` | M2 跑批切换前 |
| **R2** 任务结果解析/done/summary | `richer-cli::runner::result` | `collectTaskResult`/serial grep/sed 等价 | 无 | `bt.runner.task_result_parse` | R1 |
| **R3** 闸门 | `richer-cli::runner::gate` | git + 版本子进程 + 运行中回测查询 | `richer-supabase`、子进程 trait | `bt.runner.gate_snippets` + fake DB | R2 |
| **R4** 进程编排/超时/信号 | `richer-cli::runner::driver` | `main/pump/launch/finishTask/信号` | R1/R3、进程/Clock trait | dry-run 顺序 + summary 字节 | R1-R3 |
| **R5** 单任务入口 `ENGINE=rust` | `richer-cli backtest` | `main.js start-experiment` 契约 + `BacktestEngine` 装配 | 锁、DB、S1-S4/W/ST、M2 回放主循环 | `bt.runner.engine_contract` | M2 引擎主流程就绪后 |

**依赖/架构注意**：
- `richer-cli` 可依赖 `richer-backtest` / `richer-supabase`；`richer-web` 可依赖 `richer-core`（与既有裁定一致：上层按需组合下层）。`ExperimentHourlyStatsService` 纯函数不拖拽 DB 进 `richer-backtest`。
- TickCache/WriteBuffer/Stats 的**纯逻辑层不得绑定 tokio/reqwest/supabase 客户端**，I/O 通过 trait 注入，保证「零 DB 零网络单测」与 JS 既有断言可移植。
- 数值与时间语义统一走 `richer-core::jsnum`（`to_fixed`、`parse_float`、`number_to_string` 等；见 `docs/rust-migration/specs/richer-core/js-numeric.md`）与统一时间解析模块；禁止 Rust `Display`/`format!` 直接产出 JS 数值字符串。
- 并行安全：同 scope warm 互斥、frozen 并发只读由 planner + 文件级协议共同保证；Rust 不得自行加「跳过 planner 直接并发 warm」的捷径。

---

## 7. 验收测试清单（Rust 建议单测名 + fixture id）

> 命名约定：`<crate>::<module>::tests::<name>`；fixture 引用 §2.11/§3.9/§4.6/§5.5 的 `bt.*` id。每个用例必须零 DB 零网络（临时目录 + Fake trait/Clock）。

**TickCache（`richer-backtest`）**

1. `tick_cache::codec::meta_legacy_v1_defaults` — fixture `bt.tick_cache.delta_cases`（v1 段）+ `meta_invalid`。
2. `tick_cache::codec::meta_delta_fields_consistency` — `meta_invalid`（缺任一/负数/总数不自洽/columnsTag 漂移）。
3. `tick_cache::codec::row_id_guard` — `MAX_SAFE_INTEGER+1000` throw、NaN throw、null/字符串 numeric 通过（§2.9）。
4. `tick_cache::codec::sample_js_cache_decode` — fixture `bt.tick_cache.sample_js_base`（26992 行、首末行、解压 payload sha256、**行原文 RawValue 透传**、meta 字段）。
5. `tick_cache::codec::json_serialization_js_compatible` — `bt.tick_cache.json_serialization`（B1：数字/字符串/键序/嵌套/`-0`/`1e20`/`1e21`/`1e-7`/`0.0000044013061271390045`/控制字符小写 hex `\u001f`/PostgREST `4.4013061271390045e-06` 规范化/sidecar numeric 逐字节等于 Node `JSON.stringify`；已落盘行 RawValue 透传、DB 新行不得直通；禁止 serde Value roundtrip）。
5b. `tick_cache::codec::gzip_roundtrip_with_node` — 写后 Node `gunzipSync` 校验**解压 payload 字节**；Rust 写空 base 合法 gzip/0 字节/meta.gzipBytes=实际 size（20 字节仅 JS oracle 断言）；读侧坏 CRC/截断/ISIZE 判错。
6. `tick_cache::codec::sidecar_hash_names` — `token-meta-86b9d44ec6a0ec86.json` / `graduation-2e6d2ca24219e4a6.json`（2026 输入 `1791590400000`/`1791763200000`，含 null 窗口 + addrDigest）。
7. `tick_cache::store::atomic_write_meta_and_delta` — tmp 清理、rename 失败回滚、delta 0 行空文件、写入字节与 `deltaBytes`、原行字节跨 STALE/compaction 不变。
8. `tick_cache::store::stream_read_maxrows_torn_tail` — `delta_cases`（撕裂尾/截短/多余尾/空行跳过）。
9. `tick_cache::state::miss_stale_delta_frozen_flow` — `synthetic_miss_stale_frozen`（返回行、source、meta、base 不动；payload 逐字节/sha256）。
10. `tick_cache::state::fresh_empty_anchor_reshrink` — J/I 段 + `empty`。
11. `tick_cache::state::bypass_and_speculative_catch` — E/S17 段（probe/anchor throw → bypass，缓存原状，无 unhandled）。
12. `tick_cache::state::corruption_paths` — G/损坏/S9 段（正常 drop+MISS；frozen throw 且不删）。
13. `tick_cache::state::frozen_fail_loud` — `frozen_errors` 全条（缺/size/columnsTag/baseRows/rows/坏 gz/缺 delta）。
14. `tick_cache::state::force_refresh_and_pending_dedup` — F/M 段（同 key 共享 Promise/引用；逐字复刻 TC-OQ-2/3 默认）。
15. `tick_cache::state::compaction_threshold` — S11-S13（delta≥阈值 全量重写 + 清 delta）。
16. `tick_cache::state::sidecar_token_meta` / `sidecar_graduation` — `bt.tick_cache.sidecars`（B3/B11：正常模式推导/重复 token 取最早值保首次序、entry[0] 非 string 不校验、graduation 不校验 scopeKey/批50/case_events/blockTimeMs 回落/fundsBnb 0→null/闭区间/同 ts 稳定排序、hash、缺/坏/形状不符）。
17. `tick_source::probe_anchor_head_shapes` — `probe_shapes`（anchored/un-anchored、headAnchor lte、count/keyset、对账失配、maxTickRows 抛错文案；fake 客户端调用序列断言无 order 探针、无 platform `.in`）。
18. `tick_source::load_wss_ticks_chain_order_and_filters` — 既有 `_test_backtest_tick_cache` K/L + `_test_backtest_chain_order` 相关段。

**WriteBuffer（`richer-backtest`）**

19. `write_buffer::tests::opts_number_coercion` — `opts_coercion`（B2：`Number()` 先强转表，`'3'`→3、`'2'`→2、`true`→1、`'"250"'`→250、`null/false→0` retryBase 等）。
19b. `write_buffer::tests::transient_classifier_table` — `retry_table`（10 类错误判定与 attempts）。
20. `write_buffer::tests::metadata_acc_merge` — `meta_merge`（同批/跨批/无 metadata/初始键保留/后写覆盖）。
21. `write_buffer::tests::flush_swap_and_serialize` — `queue_swap`（swap、并发排队、空批）。
22. `write_buffer::tests::batch_split_counts` — `batch_sizes`（100/500 与 inserted）。
23. `write_buffer::tests::deterministic_downgrade_single` — `fail_downgrade`（坏行点名/超长列/好行落库/ERROR 计数）。
24. `write_buffer::tests::transient_exhausted_no_downgrade` — `transient_exhausted`（不降级、1 ERROR + WARN 序列）。
25. `write_buffer::tests::signal_update_pool_concurrency` — `update_pool`（峰值并发 ≤帽、updated 计数、ERROR 逐条）。
26. `write_buffer::tests::token_status_serial_order` — `token_status_order`（入队序、updated_at 冻结时钟）。
27. `write_buffer::tests::do_flush_phase_order` — 阶段顺序（signals 先于 trades/snapshots/tokens；updates 后；token status 最后）。
28. `write_buffer::tests::flush_failure_observability` — 所有失败均产生等价 ERROR 文案（供 runner E 计数）。
28b. `write_buffer::tests::disabled_paths_quirk` — `disabled_paths`（B6：信号 update 静默丢弃、saveToken/updateTokenStatus 吞错仅 data-service logger、trade.save/snapshot 直写 ERROR）。

**Stats（`richer-backtest`）**

29. `stats::pnl_fifo::token_pnl_scenarios` — `bt.stats.token_pnl_basic`（6 场景，含 oversell -50、zero-output buy、failed filter、1e-8 尘、连卖）。
30. `stats::pnl_fifo::tie_breaker_order` — `stats_token_pnl_order`（三级排序、返回序漂移、sell-first 反证 +74.95/-25.05，来自 `_test_experiment_stats_fifo` A/B/C）。
31. `stats::pnl_fifo::from_returns_and_empty` — `from_returns` / `experiment_empty`（含 totalSpent=0 → totalReturn=0；未实现成本计入 stats.totalReceived）。
32. `stats::pnl_fifo::log_line_formatting` — `log_format`（toFixed 舍入、正负号、-0）。
33. `stats::round_attribution::accident_cases` — `bt.round_pnl` A–F（连卖、分批回补、未平仓、同秒、未匹配）。
34. `stats::round_attribution::dust_divergence_pinned` — `bt.round_pnl` dust 场景（**按 §4.0 #5 固化当前 JS 分歧**：官方 `-0.5`（1e-8）vs 归因 `-0.499999995`（1e-11）、差 `4.999999969612645e-9 > 1e-9` CLI 抛错；无「待裁定」条件）。
35. `stats::round_attribution::by_type_aggregation` — byType n/w/pnl/cost/rois 中位/均值/排序（`printTypeTable` 同算）。
36. `stats::experiment::get_trades_pagination_shape` — Fake repo：**严格对拍确定序** `.order('created_at',asc).order('id',asc)` + `.range(offset,offset+999)`（JS 现行缺 id tie 登记 divergence）；42P01/PGRST116 → []；其他 throw；多页拼接顺序；`bt.stats.get_trades_paging`。
37. `stats::experiment::completed_only_write_stats` — 引擎编排契约（M2 集成测试：failed 不算 stats；completed 且 finalStatusSet 才算；update error → ERROR 日志）。
37b. `stats::defaults::tz_and_locale_independence` — §4.0 验收：`TZ=UTC` 下带偏移时间解析逐毫秒一致；UUID id 排序固定（不读运行 locale）；无偏移串不入 fixture。所有统计单测在 `TZ=UTC` 下运行。

**Hourly（`richer-web`，M6/可选提前）**

38. `hourly_stats::pure::heat_thresholds` — `bt.hourly_stats.pure`（含 null、恰等阈值）。
39. `hourly_stats::pure::bucket_and_series` — 实测 3 桶、failed 平台 null 传播、end 排他、首尾整点。
40. `hourly_stats::pure::merge_and_summary` — 4h 合并、peakHour 平手/null、heatCounts。
41. `hourly_stats::service::query_redlines` — `orchestration`（B4/非阻断#6：`tradingMode` 字段、`windowSource='missing'`、平台集来自 `tokensByHour`、dirty 分支 summary 平台、无 order、单平台 eq、最多尝试 3 次、二分、失配、30 满页截断（含恰 30000 行）、缓存/refresh '1'|'true'、元数据错误含 `（message）`、clamp `'clamped'`）。

**Runner（`richer-cli` / `richer-backtest::parallel_plan`）**

42. `parallel_plan::scope_table` — `bt.runner.scope_planner`（A1–A7，含 `windowScopeKey ≡ buildWindowCacheScopeKey`）。
43. `parallel_plan::auto_planner` — B/D 真值表（warm 串行、warm 成功→frozen 并发、warm 失败→重 warm、frozen 失败→作废、frozen 运行中非冻结等待）。
44. `parallel_plan::off_all_modes` — C 段。
45. `runner::result_parse_fixture` — `bt.runner.task_result_parse`（E/W/G、STATS/REPLAY/PACK/PT/TYPES、done 字段顺序、LOG=NONE）。
46. `runner::gate_checks` — R3（git ancestor/tracked dirty、版本子进程输出/退出码、running backtest 查询失败 fail-loud、目标非 backtest 拒启、重复 id 拒启）。
47. `runner::timeout_and_signals` — 注入 spawn/clock：SIGTERM→10s SIGKILL、timedOut 判败、SIGINT/SIGTERM 停派发并 finalize(1)。
48. `runner::engine_dispatch` — `ENGINE=js|rust` 命令构造、frozen env 设置/删除、ENGINE 非法 fail-fast、RICHER_BIN 缺失按 OQ 裁定。
49. `engine_contract::rust_log_parse_equivalence` — `bt.runner.engine_contract`（Rust 引擎日志经同一 parser 得与 JS 相同字段结构；M2 集成）。

**验收门槛（与现有 JS 对拍）**：
- 所有上述 Rust 单测零 DB 零网络、确定性（时钟/随机注入）；统计类在 `TZ=UTC` 下执行；不依赖运行环境 locale。
- JS 侧既有 `_test_backtest_tick_cache`（83）、`_test_backtest_load_fast`（42）、`_test_backtest_write_buffer_async`（50）、`_test_experiment_stats_fifo`（13）、`_test_round_pnl`（19）、`_test_experiment_hourly_stats`、`_test_backtest_parallel_runner`（42）保持全绿（本 spec 不改 JS）。
- 缓存字节（B1）：真实样本（`fixture-index.json` 182 路径 + 本地小样本）**解压 payload sha256 逐字节一致**；Rust 读侧 RawValue 透传（frozen/FRESH/STALE/compaction 行文本不变）；Rust 新写同一输入 payload 与 JS `JSON.stringify` 逐字节一致（`bt.tick_cache.json_serialization`）；JS 读 Rust 写文件 FRESH/STALE/frozen 行为一致；压缩字节不比。
- 单任务 A/B（同一实验 id 克隆两臂，`ENGINE=js` vs `ENGINE=rust`，`TZ=UTC`）：`experiments.stats` 8 数值字段 1e-9 内一致（非浮点/计数/字符串逐位；`calculatedAt` 排除）；trades/signals 行数与关键字段一致；缓存文件解压 payload 逐字节一致；日志 STATS/REPLAY/PACK/PT/TYPES 同解析结果；完整性三条全 0。
- 退出码（B7）：Rust 启动/锁失败非 0、回放失败 exit 0（failed+ERROR+无 stats，runner FAIL）、成功 0；`ENGINE=rust` 命令串 `backtest -e <id> --force`；锁 JS↔Rust 互操作。
- **外部前置（ST-OQ-10，验收前阻塞）**：ST1/ST2 的 `to_fixed`/`parse_float`/`number_to_string` 等数值语义依赖 `richer-core::jsnum`；在 Lead/QA 确认 M1 `jsnum` 修复 PASS（或书面豁免）之前，ST1/ST2 不得宣告验收通过；该前置独立于本 spec 文档修订。

---

## 8. OPEN-QUESTION 汇总（按优先级）

| ID | 状态 | 内容 / 默认口径 | 影响 / 后续 |
|---|---|---|---|
| B1 | **已闭合** | 缓存行/sidecar 读取 RawValue 原样透传；新写 JS `JSON.stringify` 兼容；解压 payload 逐字节 fixture 验收；压缩字节不比 | §2.2.1/§2.12/§2.11/§7 |
| B2 | **已闭合** | WriteBuffer opts 先 `Number()` 强转（`'3'`→3、`'2'`→2、`true`→1、`'250'`→250、`null/false→0` retryBase） | §3.1 + `opts_coercion` |
| B3 | **已闭合** | token-meta entry 校验仅 `[len==2 ∧ entry[1] 真值 object]`（entry[0] 任意）；entries=Map 首次出现序不改序；platformCounts=`_platforms`序 | §2.2.4 |
| B4 | **已闭合** | Hourly `experimentInfo.tradingMode`（非 trading_mode）、`windowSource='missing'`、平台集取 `tokensByHour`、dirty summary 平台 | §4.3 |
| B5 | **已闭合** | planner scope `case:<lower>` ≠ 缓存目录 `case-<lower>`；仅窗口 key 同口径；源实验 `src:<id>` ≠ `<id>` | §2.1/§5.1 |
| B6 | **已闭合** | `writeBufferEnabled=false`：信号 update 静默丢弃；仅五类直写且失败语义各异（saveToken/updateTokenStatus 吞错仅 data-service logger） | §3.7#7 + `disabled_paths` |
| B7 | **已闭合** | 退出码三态（启动失败非0/回放失败 exit 0 靠 ERROR+无stats判败/成功0）；CLI 统一 `backtest -e <id> --force`（`-e/--experiment-id`） | §5.4.1/5.4.2/5.4.3#1 |
| B8 | **已闭合** | 全部「重试 3 次」改「最多尝试 3 次=1初试+2重试」 | §2.4/§4.3/§2.2.4/§2.2.5 |
| B9 | **已闭合（Lead 裁定）** | `TZ=UTC`；数字/locale 与 Node 默认一致、localeCompare 仅记录排序点固定输入禁 runtime locale；DB 分页确定序 `(created_at,id)`；ST-OQ-5 双复刻固化分歧 | §4.0/§4.1.1/§4.2.4/§4.8 |
| B10 | **已闭合（Lead 裁定）** | 本文为 TickCache/WriteBuffer/Stats/sidecar/runner 权威；`backtest-engine.md` 引用本 spec；切片映射 S/W/ST/R → M2-T2/T7/T8/T9 | §0.1/§6 |
| B11 | **已闭合** | token-meta/graduation sidecar 正常模式推导规则全量补全（查询/二分/去重/九键映射/批50/case_events/blockTimeMs/跳过/fundsBnb 0→null/闭区间） | §2.2.4/§2.2.5 |
| RN-OQ-1 | 默认（待确认可选） | 缺省 js；rust fail-loud；可选 `ENGINE_FALLBACK=js` 仅 spawn 级 | 跑批切换安全 |
| RN-OQ-2 | 待 Lead | serial 闸门 rhythm.active 陈旧（当前必挂）→ 统一放宽或声明废弃 | serial 不可用 |
| RN-OQ-3 | 默认/待定 | EXPECT_FP 缺省 FP75 陈旧 → 必填或显式传 FP183 | 闸门误挂 |
| RN-OQ-5/12 | 默认/待定 | 跨 UTC 日日志只取最新 + cut 字节/字符截断 → 聚合本次 run 全部日志/单文件；中文 fixture 核 cut | 跑批判据 |
| RN-OQ-6 | 默认/待定 | serial running 检查失败静默放行 → fail-loud | 并发回测争用 |
| RN-OQ-8 | 默认已收窄 | frozen 快照只覆盖 tick+窗口 token-meta+窗口/Case graduation；源/Case token 元数据仍查 DB；runner 文档收窄 | 同窗臂承诺 |
| RN-OQ-9 | 默认/待定 | Rust 启动日志打印自身版本并纳入断言（防树内 JS 版本正确而 Rust 旧） | 假通过风险 |
| RN-OQ-11 | **默认已定** | 逐字对标 JS：不注册 graceful shutdown，SIGTERM 立即退出，尾批丢失接受，tmp+rename 保缓存；超时 runner 判 FAIL | §5.4.3#11 |
| TC-OQ-1 | **已裁定** | 压缩字节不比；解压 payload 逐字节 + meta 自洽 + 互读 | 已并入 B1 |
| TC-OQ-2/3 | 默认（逐字复刻） | 无锁/pid tmp/rename/gzipBytes 兜底；同 key pending 共享首调用结果 | 如需加锁另裁 |
| TC-OQ-4 | 默认（逐字复刻） | frozen 只冻结 tick+窗口 token-meta+窗口/Case graduation，其余仍查 DB | 与 RN-OQ-8 一致 |
| TC-OQ-5 | 默认（逐字复刻） | `_writeSorted` 先排序后校验；JS 数值强转/NaN 比较器语义；补 fixture | 错误顺序对拍 |
| TC-OQ-6 | 默认（逐字复刻） | gzipBytes 缺失/非数交 sizeOk → 失配/MISS 或 frozen「不可用」文案 | 文案差异锁定 |
| TC-OQ-7 | 默认（见 §2.13） | token-meta entry[0] 任意 JSON 键语义；fixture 覆盖非字符串不 throw | 自由键 |
| WB-OQ-1/2/3/4/5/6 | 默认（逐字复刻） | flush 不抛错；`_batchUpsert` 纯移植不入 flush；clock 注入；完成序不对拍；errors 空/analyses 0；disabled 路径照 JS | §3.11 |
| ST-OQ-1 | 默认 | stats.totalReceived 含 remainingCost 保持逐字兼容 | 历史可比性 |
| ST-OQ-2 | **已闭合** | 仅记录排序点 localeCompare；fixture 小写 UUID；Rust 固定码点序，禁 runtime locale | §4.0 #2 |
| ST-OQ-3 | **已闭合** | 固定 TZ=UTC；fixture 带偏移；Rust UTC 解析；无偏移串不入 fixture | §4.0 #1/#3 |
| ST-OQ-4 | **已闭合** | DB 分页确定序 `(created_at ASC, id ASC)`；fixture 同刻不跨页；JS 现行缺 tie 登记 divergence | §4.0 #4 |
| ST-OQ-5 | **已闭合** | 双复刻（1e-8/1e-11/对账 1e-9 throw），测试 34 固化分歧 | §4.0 #5 |
| ST-OQ-6 | 默认 | Hourly 归 `richer-web` M6，不阻塞 M2 | 排期 |
| ST-OQ-7 | 默认 | `tmp-round-pnl` CLI 成功 0/失败 1；Rust 显式测试 | 退出码 |
| ST-OQ-8 | 边界 | 仓库无「周统计」；已覆盖 PortfolioCalculator timeframe 与小时统计 | 范围 |
| ST-OQ-9 | 默认 | Rust CLI 补选 `signals.id`（行为修订备案）；JS 另单修 | 死循环 |
| ST-OQ-10 | 依赖前置 | ST1/ST2 依赖 `richer-core::jsnum` M1 修复确认 | 验收前置 |
| seed 脚本 | 风险 | `seed-tick-cache.cjs` columnsTag 缺 quote_token | 废弃或补列（另任务卡） |

---

## 9. 附：Node 实测命令与环境记录（可复现）

- 运行环境：`node v23.4.0`，`Intl locale zh-CN`，`getTimezoneOffset()=-480`（UTC+8）。
- 既有单测（2026-12-24）：`node test/_test_backtest_tick_cache.cjs`（83 通过）、`_test_backtest_load_fast.cjs`（42）、`_test_backtest_write_buffer_async.cjs`（50）、`_test_experiment_stats_fifo.cjs`（13）、`_test_round_pnl.cjs`（19）、`_test_token_returns_fifo.cjs`（18）、`_test_experiment_hourly_stats.cjs`（全部通过）、`_test_backtest_parallel_runner.cjs`（42）。
- 缓存样本读取：`data/tick-cache/backtest/case-b052ea7e-7659-4600-967a-a69faa899e63/flap.{jsonl.gz,meta.json}`；`gunzipSync` 解压 16,264,477 字节 / 26,992 行 / 26,993 `\n`；head hex `1f8b0800000000000013`；trailer `7340f32b1d2df800`（CRC32 `2bf34073` + ISIZE `16264477`）；sha256 见 §2.2.1。
- 临时目录探针（合成 2+2 行）输出 meta/base/delta/frozen 日志见 §2.9 与 §3.2；探针脚本仅写系统 tmp 目录并已清理，未修改仓库文件（除本 spec）。
- v2 修订补充探针（2026-12-24）：真实样本解压 payload sha256=`63ce944ff1e034d6c2146336ff0dc8f6e9ebaba42ea8be1991c9ff00a0e7caef`（16,264,477 字节）；合成 2 行 payload sha256=`4fcf04e7…`（810 字节）、delta sha256=`9ec5ffb8…`（810 字节）；Node `JSON.stringify` 数字/字符串边界见 §2.2.1/§3.1；`serde_json 1.0.157` 数字差异见 QA 报告 §0.7；WriteBuffer opts `Number()` 强转表见 §3.1（本机实测）；`localeCompare` UUID 等价与 `toFixed` 舍入见 §4.0/§4.1.4；`tmp-round-pnl` dust 分歧仍为 `4.999999969612645e-9`。
- 注册表实测：`POINT_TYPE_VERSION=PT333`、`FACTOR_PREBUY_VERSION=FP183`、`SELL_POINT_TYPE_VERSION=SPT8`、`market_maker_regular_pit.active=true`、`market_maker_rhythm_pit.active=true`（解释 serial 陈旧闸门）。
- `git diff 093732b3..HEAD` 目标文件无差异（语义基线锁定）。

---

## 10. QA 预审（NEEDS-FIX）修订闭合清单（v2，2026-12-24）

预审报告：`docs/rust-migration/gates/qa-m2-spec-review-cache-stats.md`。Lead 裁定（2026-12-24）：B10 权威边界与切片映射、B1 缓存字节口径、B9 统计严格对拍默认口径已写入 §0.1/§2.2.1/§4.0；本 spec 为 TickCache/WriteBuffer/Stats/sidecar/runner 权威，`backtest-engine.md` 仅负责 BacktestEngine/配置/装载/主循环并引用本 spec。

| 编号 | 闭合位置 | 修订摘要 |
|---|---|---|
| **B1** | §2.2.1 / §2.12 / §2.11 / §7 | 仅**已落盘缓存文件**行文本可 RawValue 透传不重序列化；DB/PostgREST 新拉取行必须解码后按 JS `JSON.stringify` 兼容规则重写（含 PostgREST `4.4013061271390045e-06` 规范化、控制字符 `\uXXXX` 小写 hex、数字/`-0`/`1e20`/`1e21`/`1e-7`/字符串转义/键序）；解压 payload 逐字节 fixture 验收；压缩字节不比；新增 `bt.tick_cache.json_serialization`；`serde_json` 依赖口径改为必须 RawValue + JS 兼容序列化器 |
| **B2** | §3.1 / §3.9 / §7 | opts 改为先 `Number(v)` 再判 `Number.isInteger/Number.isFinite`，列出 `'3'`→3、`'2'`→2、`true`→1、`'250'`→250、`null/false`→0 retryBase、`1.5/3.5` retryBase 保留原值等实测表；新增 `opts_coercion` fixture/单测 |
| **B3** | §2.2.4 / §2.11 / §7 | entry 校验改为仅 `len===2 ∧ entry[1] 真值 object`（不校验 entry[0]）；entries 序改 Map 首次出现序（早 block_time 仅替换值不改序），platformCounts 键序=`_platforms` 序；补同地址重复/跨平台/entry[0] 非字符串 fixture |
| **B4** | §4.3 / §4.6 / §7 | `experimentInfo.tradingMode`（非 trading_mode）、`windowSource='missing'`、平台集取 `tokensByHour`（有效 discovered_at，platform 缺省 fourmeme）、dirty 分支 summary 用 expandPlatforms 结果 |
| **B5** | §2.1 / §5.1 | planner scope（`src:`/`case:`/`exp:`）≠ 缓存目录（`<id>`/`case-`）；仅窗口 key 逐字同口径；A4 分别断言两者 |
| **B6** | §3.7#7 / §3.9 / §5.4.3#10 | `writeBufferEnabled=false`：信号 update 静默丢弃（`_bufferSignalUpdate` 空操作）；五类直写逐项（signal save/trade save/saveToken 吞错 data-service logger/updateTokenStatus 吞错/snapshot 直写真实时钟+ERROR）；新增 `disabled_paths` fixture；WB-OQ-6 默认照 JS |
| **B7** | §5.4.1 / §5.4.2 / §5.4.3#1 / §7 | 退出码三态拆分（启动/锁失败非 0；回放失败 JS exit 0 靠 ERROR/无 stats 判败；成功 0）；CLI 统一 `richer-cli backtest -e <id> --force`（`--experiment-id` 等价，弃 `--experiment`） |
| **B8** | §2.4 / §2.2.4 / §2.2.5 / §4.3 / §7 | 全文改「最多尝试 3 次 = 1 初试 + 2 重试（2 次 sleep）」；probe/headAnchor/countFetch/keyset/token_create/graduation 逐处修正，fixture 断言调用次数=3/sleep=2 |
| **B9** | §4.0 / §4.1.1 / §4.2.4 / §4.8 / §7 | Lead 裁定默认：`TZ=UTC`；数字/locale 与 Node 默认一致、localeCompare 仅记录排序点固定 UUID 输入、禁 runtime locale；DB 分页确定序 `(created_at ASC, id ASC)`；ST-OQ-5 双复刻（1e-8/1e-11/对账 1e-9 throw）测试 34 固化分歧；测试 36/37b 与验收门槛同步 |
| **B10** | §0.1 / §1.1 / §6 | 权威边界与引用关系；切片映射 S1–S4→M2-T2、W1–W3/ST1–ST3→M2-T7、R1–R5→M2-T8（跨引擎验收 M2-T9）、HR1/HR2→M6/richer-web；消除与 `backtest-engine.md` 双切片冲突 |
| **B11** | §2.2.4 A / §2.2.5 A / §2.11 / §7 | 补全 sidecar 正常模式推导：token-meta 平台并行/Map 首次序/查询闭区间无 ORDER BY/最多 3 次/每平台 2 并发/ms 中点二分/九键映射（flap/gang 常量、launchPriceBnb 仅 number 等）/platformCounts 补齐/空窗口；graduation 批 50/case_events+collection_id/最多 3 次/并发 5/blockTimeMs 回落/跳过无锚/闭区间/fundsBnb 0→null/quoteToken ??/稳定排序/失败语义 |

**非阻断勘误闭合**：

1. §2.6 互斥 fail-fast 位置/职责拆清（构造检两条、`_loadRawTickRows` 只检 cacheEnabled=false）。
2. §2.9 锚回缩例改为单测 I 实际 60→30 行。
3. §2.9 补全合成行 1/2 完整 JSON 文本、payload/delta sha256 与字节数（可直接复算）。
4. §3.6 单测 F 改「成功写入 2 次（另 1 次失败批插，总 insert 调用 3 次）」。
5. §2.2.5 显式标 graduation frozen **不校验 scopeKey** quirk（勿顺手补严）。
6. §4.3 补 refresh 真值 `'1'||'true'`、meta 错误文案尾、30 满页截断（含恰 30000）、clamp `'clamped'`、platforms 最终覆盖。
7. §5.4.3#11 / RN-OQ-11 SIGTERM 默认逐字对标 JS（不注册 graceful shutdown、立即退出、尾批丢失接受、tmp+rename）。
8. §5.4.3#4 Logger `_consoleEchoDisabledFor` 同 inode 跳过 echo quirk。
9. §5.4.1 锁跨引擎互操作：读 OS cmdline 而非 payload.cmd；Rust argv 须含实验 id。
10. 切片命名统一 HR1/HR2（§0.1/§4.7/§6）；Hourly 文件行数标 490（`wc -l`）。
11. `bt.tick_cache.empty` 20 字节标 JS oracle；Rust 写侧只断言合法 gzip/0 字节/meta 实际 size。
12. §4.1.2 补 parseFloat vs Number 非数值字符串/NaN 传播边界与 fixture 指引；v2.1 按 QA §8.2/§8.3 精度修正为「input 非法/output 合法时 totalReceived 不 NaN；仅 output 非法才 NaN」并拆分 fixture 两例。

**v2.1（QA 复验 §8.3 非阻断项闭合）**：

- sidecar hash 样例统一 2026 输入：`start=1791590400000`、`end=1791763200000`，graduation 文件名 `graduation-2e6d2ca24219e4a6.json`（旧 `9304c1d9b70f6114` 为 2025 ms 配 2026 scope 的错误样例，已删）；§7 测试 6 同步。
- B1 RawValue 透传范围收紧为「仅已落盘缓存文件行文本」；DB/PostgREST 新拉取行必须解码后按 JS 兼容规则重写（新增 PostgREST `4.4013061271390045e-06` → `0.0000044013061271390045` fixture）；控制字符 `\uXXXX` 标明**小写 hex** 并加 `\u001f` 用例。
- §3.1 强转表 `1.5/3.5` 的 retryBase 改 1.5/3.5（非 `—`），`opts_coercion` fixture 同步。
- §4.1.4 对齐确定序 `(created_at ASC, id ASC)`；§4.3 删除「clamp 后 dirty」错误括号并写明 dirty 分支 `windowClamped` 恒 false。
- TC-OQ-7 补对象键引用相等语义与 fixture 边界（不把两同结构对象键合并/不合并作可移植对拍点；需要时每 entry 唯一键槽位）；§4.0 #4 登记 182 跨页同刻 A/B 残余风险。
- ST-OQ-10 写入 §7 验收前置：`richer-core::jsnum` 修复确认前 ST1/ST2 不得宣告验收通过。

## 附录：M2 perf round 2 并发实现注记（2026-12-25；不改变 §3 语义）

- `BacktestWriteBuffer._doFlush`（§3.4）：Phase 2 `trades` / `portfolio_snapshots` / `experiment_tokens` 按 JS `Promise.all(insertTasks)` 语义改为每非空表一个并发 worker（上限 3），**表内** chunk（500/表）仍串行、相位屏障（Phase1 signals → Phase2 三表 → Phase3 signal updates → Phase4 token status）不变；Phase 3 有界并发 `signalUpdateConcurrency`（默认 8）；Phase 1/4 串行、`flush` 串行门闩 + swap-then-write、`stats.errors` 恒 `[]` 不变。
- 失败语义（§3.5/§3.6）：瞬断分类/退避重试/确定性错误降级逐条/23505 不重试/日志文案逐字不变；并发仅改变 Phase 2 表间调用到达顺序，不改变任何行内容、批次切分、统计计数或阶段顺序。fixture 驱动（`m2_fixtures_parity.rs`）对连续 Phase-2 非 `strategy_signals` INSERT 段按 `(table, per-table callIndex)` 规范化（与 WB-OQ-4 对并发信号更新排序规范化同类），阶段边界/表内批次序/内容仍严格比对。
- 传输并发：`PostgrestStore` 新增 `PerRequest` transport 槽（每次请求新建无状态 transport）与 `is_per_request_transport()`；`new`/`from_env`/`with_timeout` 仍为 `Shared`（单 Mutex 串行，保证 mock/fixture 确定性）。生产 `richer-cli backtest` 用 `from_env_concurrent`；`PostgrestBacktestClient::parallel_clones` 仅在 per-request store 返回 Some。TPA `load_token_profiles` 分块（100/块）在 per-request store 下并发 ≤5、输入序拼接、块序首错。
- 其它：`TickQueryClient::parallel_clones` / `GraduationSource::parallel_clones` 默认 `None`（串行确定性 fallback）；none 形态与查询形状（§2.4/§2.6）零改动。详见 `gates/m2-perf-round2-report.md`。

（完）

## 附录：M2 perf round 3 写缓冲/转换注记（2026-12-25；不改变 §3 语义）

- `serde_to_js`/`js_to_serde` 改为直接 `serde_json::Value ↔ JsonValue` 转换（不再 stringify+parse）：数值保留 JS `JSON.stringify`→`serde_json::from_str` 的整数/浮点存储选择（安全整数直存；>2^53 且 <1e21 整数走 JS 最短十进制字符串解析；±0→0；非有限→null），Raw 保持旧 `serde_json::from_str(raw)`；差分/随机测试锁定。
- `BacktestWriteBuffer::add_signal_insert`/`add_signal_update` 用引用 + `obj_spread_entries` 减少 metadata 深克隆，合并键序、覆盖优先级、跨批 accumulator、错误注入/日志语义不变。
- `ProdReplaySink::direct_signal_insert` 新增 opt-in 异步模式（仅 `richer-cli backtest` 启用）：后台线程执行同款 `insert_rows` + 同款 WARN 文案；`ReplaySink::drain_direct_writes`（默认 no-op）在 `ReplayEngine::run` finally 调用 + `Drop` join；默认同步路径与 `m2_cli_prod` 既有断言逐字保持。详见 `gates/m2-perf-round3-report.md`。

## 附录：M2 perf round 4 写缓冲/计数注记（2026-12-25；不改变 §3 语义）

- `ProdReplaySink` 新增 opt-in 后台周期 flush（见 backtest-engine round4 附录）；flush 统计/行内容/键序/日志格式不变；`BacktestWriteBuffer` 的 flush gate 保证后台周期 flush 与终态 flush 串行，`drain_background_flushes`/Drop 确保全部批次落地后才停止/退出。
- `add_signal_update` metadata 合并新增 `obj_spread_with_metadata`（避免深克隆随后被覆盖的 metadata）与 accumulator 为空时一次拷贝快路径；base-only key、覆盖优先级、同批/跨批键序与旧 `obj_spread+obj_set` 语义逐位一致（`m2_write_buffer::metadata_acc_preserves_base_only_keys_on_same_batch_merge` 锁定）。
- 新增测试：`m2_perf_round4` 6 项（flap 预计算命中/miss、TokenMetaMap 索引、FA prune 顺序、eligibility 差分、run/stop drain 顺序）；`m2_cli_prod` +2（异步定期 flush 非阻塞/顺序/drain/Drop/错误日志/默认同步）；`m2_write_buffer` +1。详见 `gates/m2-perf-round4-report.md`。

## 附录：M2 perf round 5 写缓冲/传输注记（2026-12-25；不改变 §3/§4 语义）

- 写缓冲 Phase 3 信号 UPDATE 改按 `signalUpdateConcurrency` 连续分块后经 `WriteSink::update_signals_batch` 批量首试（其余 phase/批次切分 100/500/相位顺序/串行 tokenStatus 不变）；瞬断重试/退避/日志/计数与旧 `db_call_with_retry` 逐项一致（`m2_perf_round5` 锁定）。错误语义：插入/更新失败仍只记 ERROR 日志，`WriteBufferStats.errors` 保持 `[]`，同步/异步 flush 均返回 `Ok(())`；后台周期 flush 改单 `FlushWorker`（queued ≤1 合并 + drain 关闭通道 + Drop join），`flush_gate` RAII 释放。
- 传输层 `run_curl_batch`：单 curl 进程 `--next` 多请求复用连接，临时 config/body/out 文件均 `0600`（目录 `0700`、RAII 清理）；单请求与多请求响应解析/错误映射/超时/重定向语义一致。详见 `gates/m2-perf-round5-report.md` 与 backtest-engine round5 附录。
