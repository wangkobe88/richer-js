# QA 验收报告：M1-T4g `richer-fa` 状态机派生（dip/mmShape/organic/EPR/峰后）+ 市场截面（31 键）

- 验证人：rm-qa（独立 QA；不依赖研发 harness/recorder 的结论，自写 fixture 元数据校验器与独立 JS 重放器；逐文件核对源码与 spec）
- 日期：2026-12-24
- 验证对象：commit `5dad7434`（测试接线/元数据门禁/根导出）
  - 实现 commit：`8d09a2da`（`feat(rust-fa): M1-T4g factors implementation + fixtures (19 fixtures/805 expects)`）
  - Recorder 自检增强：`1bf6cb57`（`test(rust-parity): harden T4g recorder selfCheck`）
  - 测试接线：`5dad7434`（`test(rust-fa): T4g parity metadata/segment gating + root exports (19/19 integration)`）
  - 中间夹带 `0b039f8c`（backtest-engine spec 文档同步，不涉及 T4g 代码/fixtures）
- 规格：`docs/rust-migration/specs/richer-fa/M1-T4g-spec.md`；现行文件 sha256 = `fe60f4d08676ceedb26f8add7aeabd8f9f40c9f666ab5d5e7216540ee6f50764`（与 QA 预审 r3 PASS 记录一致）；31 键清单 sha256 = `90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf`（与 plan §5.1、JS `getFactorKeys()`、Rust `T4G_KEYS` 一致）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；`git diff --name-only 093732b3..5dad7434 -- src/ config/` = **0 文件**
- 隔离说明：全部代码证据来自 `/tmp/qa-t4g/snap`（`git archive 5dad7434 rust src config scripts/rust-parity test` 解包；另从同提交补齐 `scripts/buy-point/data` 与 `scripts/deploy-trading-strategy.cjs` 以跑全 workspace / JS 锚点测试）。期间未改仓库代码/spec/fixtures，仅创建本报告，未 commit。工作树并行未提交改动未纳入验证。

## 结论摘要

| 验收项 | 结论 | 证据 |
|---|---|---|
| `cargo test -p richer-fa --offline`（隔离快照） | **全绿** | **140 passed / 0 failed / 0 ignored**；`richer-fa` 零 warning；T4a–T4f 全回归；**T4g units 13 passed**、**T4g parity 3 passed** |
| `T4G_INTEGRATION=1 cargo test -p richer-fa --test t4g_fixtures_parity --offline` | **19/19 PASS** | 输出 `T4g fixtures: 19/19 PASS (0 pending integration fixtures + 0 pending both-integration segments, T4G_INTEGRATION=true)`；3 passed / 0 failed |
| 默认（未设 `T4G_INTEGRATION`）parity | **显式 pending、非静默** | 输出 `12/19 PASS (7 pending integration fixtures + 5 pending both-integration segments, T4G_INTEGRATION=false)` 及待跑 fixture 名单 |
| `cargo test --workspace --offline --no-fail-fast` | **全绿** | **512 passed / 0 failed / 3 ignored**（3 ignored 为既有 bench/fuzz：`bench_engine_load_rows`/`bench_gzip_stream_memory_shape`/`dump_fuzz_samples`）；仅 4 条既有 manifest warning（`unused dependency richer-core`，collector/config/engine/web），richer-fa 零 warning |
| Recorder 重算字节一致 | **19/19 逐字节一致** | 重录到 `/tmp/qa-t4g/recorded/t4g` 与仓内 fixtures `diff -rq` rc=0；合计 **19 fixtures / 2503 ops / 805 expectIds / 227 events / 1 jsOnly** |
| Fixture 元数据/独立性独立校验 | **19/19 通过** | 自写 Node 校验（不 require 研发 codec/harness）：`fixtureSha256` 复算、规范序列化字节、`sourceSha256` 2 文件匹配快照实际字节、31 键 sliceKeys/sha、`expectIds/segmentExpectIds/jsOnlyExpectIds` 一致性、无外部路径/URL/env/文件 op |
| 独立 JS 重放（自写 codec + 自写 op 解释器，直调快照 JS） | **19/19 通过** | 805 expects + 227 events 与 fixture 逐值相等（含 jsOnly `negMkThrow` 的 TypeError），不使用研发 harness/recorder |
| 源码红线 / 依赖 / TimeMs | **通过** | 生产 `src/` `.unwrap()/.expect(/panic!/unreachable!/todo!/unimplemented!/SystemTime/std::time/Date.now/.round()/unsafe` **0 命中**；依赖仅 `richer-core`+serde+serde_json+indexmap；`TimeMs=f64`；无残余时间语义 i64；无墙钟 |
| 规范符合性（31 键/42 字段/写点序/quirks/边界） | **通过** | 逐项对照 spec §2–§9：dip/shakeout、mmShape 宽松/严格、organic 14 子句/12 依赖、EPR key/heap/pending/`-0`、postPeak 稀疏洞、market 单例/memo/14 映射、cls 7 字段与 T4c 峰链归属、slow 组级 all-or-nothing 与 subset 投影恢复、defer 顺序、T4h/T4i 未越界 |
| T4a–T4g 旧测试/旧 fixtures 回归审计 | **通过** | 旧切片 tests 仅计数 +31 / 投影减法适配，无断言删除或放松；T4a–T4f fixtures 字节未改且全绿 |
| JS 行为锚（快照可跑部分） | **通过（受快照缺 `axios` 限制）** | `_test_mm_shape_monitor` 97/0、`_test_organic_shape_memory` 24/0、`_test_early_pullback_hold_refined_factors` 16/0、`_test_market_regime` 73/0、`_test_mm_post_peak_dry_arm` 11/0、`_test_mm_post_peak_small_buy_dominant_arm` 16/0；另 2 个文件因快照无 node_modules/`axios` 各 1 项加载失败（非断言失败） |
| **Blocking** | **0 项** | 无阻塞缺陷；非阻塞观察见 §5 |

**最终结论：PASS（commit `5dad7434`）**。无 blocking；§5 列出 12 项非阻塞观察与遗留（其中 `fixture-index.json` 未登记、T4i 前置未落地需 Lead/PM 在 Phase 2 收口处理）。

---

## 1. 隔离快照与测试证据

```text
快照：git archive 5dad7434 rust src config scripts/rust-parity test | tar -x -C /tmp/qa-t4g/snap
补充（仅测试依赖，同提交 5dad7434）：scripts/buy-point/data、scripts/deploy-trading-strategy.cjs
命令：source "$HOME/.cargo/env"
      cd /tmp/qa-t4g/snap/rust
      cargo test -p richer-fa --offline --no-fail-fast
      T4G_INTEGRATION=1 cargo test -p richer-fa --test t4g_fixtures_parity --offline
      cargo test -p richer-fa --test t4g_fixtures_parity --offline -- --nocapture   # 默认 pending 提示
      cargo test --workspace --offline --no-fail-fast
```

| 套件 | Fixtures/测试数 | 结果 |
|---|---:|---|
| T4a | parity 2 / units 23 | 全绿 |
| T4b | parity 2 / units 12 | 全绿 |
| T4c | parity 2 / units 29 | 全绿 |
| T4d | parity 2 / units 11 | 全绿 |
| T4e | parity 2 / units 20 | 全绿 |
| T4f | parity 2 / units 17 | 全绿 |
| **T4g** | **parity 3 / units 13** | **全绿；parity 1.04s（integration 全量 19 fixtures）** |
| **richer-fa 合计** | — | **140 passed / 0 failed / 0 ignored；零 warning** |
| **workspace** | — | **512 passed / 0 failed / 3 ignored**；4 条既有 manifest warning（collector/config/engine/web `unused dependency richer-core`） |

T4g parity 测试三项：`t4g_all_fixtures_parity`（默认独立段 / `T4G_INTEGRATION=1` 全量）、`t4g_fixture_projection_metadata_matches_keys`（19 文件 scope/requires/sliceKeys 顺序/31 键 sha/schemaVersion）、`t4g_state_field_whitelist_covers_slices`（42 字段白名单）。

说明（为何 `T4G_INTEGRATION=1` 能跑过 requires 含 `T4i` 的 fixture）：测试打印 `note: requires {"T4i"} not yet landed in Rust; integration fixtures ran against the current T4g workspace surface (T4G_INTEGRATION=1)`。T4g 按 spec §1.3 提供 31 键 slow/subset 分支，且 T4d 遗留 subset 占位路径被 T4g 扩展（§4.6），因此 `slow-groups`/`neededkeys` 等当前可通过；T4i 终态（490 键、完整 fast list、cheap 调度）仍未落地，不能据此宣布 Phase 2 完成（§5-N3）。

## 2. Recorder / Fixtures / 独立校验 / 独立重放

### 2.1 Recorder 重算与自检

- 重录：`node scripts/rust-parity/record-fa-t4g-fixtures.cjs --out /tmp/qa-t4g/recorded/t4g`
  - 输出合计：**19 fixtures / 2503 ops / 805 expectIds / 227 events**
  - 每文件 `scope/requires/ops/expectIds/events` 与仓内清单一致
- 字节比对：`diff -rq rust/fixtures/fa/t4g /tmp/qa-t4g/recorded/t4g` → **rc=0（19/19 逐字节一致）**
- `1bf6cb57` 自检增强审查（仅 strengthens，无弱化）：
  - 新增落盘字节稳定性断言（`text === JSON.stringify(fixture,null,2)+'\n'`）
  - 新增 spec §9.1 item 6 禁用 patch 组合守卫（同一 `patchTokenState` 中 `_eprWalletFirstBuyKey` 与 `_eprPendingHeap` 结构相同 key 直接抛错）
  - 新增独立解码态的确定性二次重放（expect/events/jsOracle 均比对）
- `5dad7434` 测试接线改动审查：
  - `lib.rs` 根导出：`is_mm_shape_alive_{loose,strict}`、`is_organic_shape_matched`、`ORGANIC_SHAPE_DEPENDENCY_KEYS`、`post_peak_liq_pct_of`（补全 spec §9.4 导出面）
  - `t4g_fixtures_parity.rs` 新增 `fixture_meta`（scope/requires/segment 分区合法性）、`independent_op_limit`（both 独立段边界：要求所有 independent expectId 位于首个 integration expectId 之前并逐个覆盖）、`run_with_limit`、元数据测试；未见删除断言/放宽期望
  - 噪声：删除了未使用 compat fn `t4f_default_state_fields_compat`（无引用）

### 2.2 Fixture 元数据与独立性独立校验（自写 Node 脚本，不 require 研发 harness）

- 19/19 `fixtureSha256` 复算一致（去 `fixtureSha256` 后 `JSON.stringify(obj,null,2)` sha256）；落盘字节等于规范序列化 + `\n`
- 19/19 `fixtureId == 文件名`、`slice="M1-T4g"`、`schemaVersion=1`、`baselineCommit="093732b3"`
- `sourceSha256` 恰 2 键且与快照实际字节一致：
  - `src/services/FourMemeFactorAggregator.js` = `46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f`
  - `src/market-analysis/mm-shape-monitor.js` = `ea52524c54d4eb96db7686595d756d5478197390c6954488497b24bd3b8b85f2`
- 19/19 `projection.sliceKeys` = 31 键数组、无重、`sliceKeyCount=31`、排序 sha = `90bbeb6b…`、`fullFactorsProjected=false`
- 19/19 `expectIds` 与 ops 带 `expectId` 的集合完全一致且无重复；`expect` 键集 = `expectIds`；`segmentExpectIds` 为 `expectIds` 的合法二分（independent/integration 互斥无漏）；scope 与分段一致性通过；`jsOnlyExpectIds ⊆ expectIds`（仅 `fa-t4g-market-001: ["negMkThrow"]`）；`events.length == eventsExpectCount`
- 独立性：全部 19 fixtures 的 ops 仅含纯内存 op，无外部文件读写/网络/URL/绝对路径/env 引用；无 `readCacheFile`/`writeCacheFile`/`fsStub`/roster 文件读取；`clock.nowMs` 固定；`recorder` 无 `Math.random`/裸 `Date.now`（随机流用固定 seed `mulberry32`：20261224 / 987654321 / 314159265）；`$jsNumber`（NaN/±Inf/-0）共 53 处 op + 7 处 expect，`$jsUndefined/$jsMap/$jsSet/$jsThrow` 覆盖；所有 op 实际在 Rust harness 有分派实现（无静默跳过）
- `scope/requires` 与 spec §9.2 逐项一致：

| fixture | scope / requires | ops | expect | events | ind/int | jsOnly |
|---|---|---:|---:|---:|---:|---:|
| fa-t4g-cls-001 | both / ["T4a","T4c"] | 68 | 22 | 0 | 14/8 | 0 |
| fa-t4g-default-001 | independent / [] | 14 | 11 | 0 | 11/0 | 0 |
| fa-t4g-defer-order-001 | integration / ["T4b","T4c","T4e","T4i"] | 56 | 9 | 42 | 0/9 | 0 |
| fa-t4g-dip-001 | independent / ["T4a"] | 83 | 60 | 0 | 60/0 | 0 |
| fa-t4g-epr-001 | independent / ["T4a"] | 181 | 97 | 0 | 97/0 | 0 |
| fa-t4g-keys-feedon-001 | independent / ["T4a"] | 8 | 6 | 0 | 6/0 | 0 |
| fa-t4g-keys-independent-001 | independent / [] | 10 | 10 | 0 | 10/0 | 0 |
| fa-t4g-keys-integration-001 | integration / ["T4b","T4c"] | 1 | 1 | 0 | 0/1 | 0 |
| fa-t4g-market-001 | independent / ["T4a"] | 197 | 59 | 2 | 59/0 | 1 |
| fa-t4g-mmshape-001 | both / ["T4b","T4c","T4e","T4i"] | 158 | 126 | 20 | 115/11 | 0 |
| fa-t4g-neededkeys-001 | integration / ["T4b","T4c","T4e","T4i"] | 99 | 53 | 0 | 0/53 | 0 |
| fa-t4g-organic-001 | both / ["T4b","T4c","T4e","T4i"] | 380 | 173 | 160 | 157/16 | 0 |
| fa-t4g-postpeak-001 | both / ["T4c"] | 93 | 36 | 3 | 24/12 | 0 |
| fa-t4g-prune-001 | both / ["T4b","T4c","T4e","T4i"] | 25 | 13 | 0 | 6/7 | 0 |
| fa-t4g-random-001 | integration / ["T4b","T4c","T4e","T4i"] | 407 | 39 | 0 | 0/39 | 0 |
| fa-t4g-random-002 | integration / ["T4b","T4c","T4e","T4i"] | 340 | 32 | 0 | 0/32 | 0 |
| fa-t4g-random-003 | integration / ["T4b","T4c","T4e","T4i"] | 340 | 32 | 0 | 0/32 | 0 |
| fa-t4g-slow-groups-001 | integration / ["T4i"] | 32 | 20 | 0 | 0/20 | 0 |
| fa-t4g-state-encode-001 | independent / ["T4a"] | 11 | 6 | 0 | 6/0 | 0 |
| **合计** | — | **2503** | **805** | **227** | — | **1** |

- jsOracle 校验：`default-001`（1 次）、`keys-feedon-001`（1 次）、`keys-independent-001`（4 次：490/sha、出窗 23/sha `4a2b8b28…`、含 0 区间 490、清 prefilter 后 490）、`keys-integration-001`（1 次）均记录 `fullKeyCount=490`、`fullKeysSha256=07d95b24…`（出窗 23 键除外）
- 42 状态字段校验：Rust `encode.rs` `EXTRA_STATE_FIELDS` 含 spec §9.1 全部 42 字段（4 个 postPeak 计数在 T4c 段落、38 个在 T4g 段落，并集完整）；每个字段在 `encode_state_field` 与 `patch_state_field` 各恰 1 个 match arm；`state-encode-001` patch 43 字段（42 + `_relPriceBnb`）、getTokenState 覆盖 42 字段

### 2.3 独立 JS 重放（自写重放器，不依赖研发 harness/recorder）

脚本 `/tmp/qa-t4g/independent-replay.cjs`：自写 `$js*` 解码器（NaN/±Inf/-0/undefined/Map/Set/Throw）+ 自写 op 解释器，直接 `require` 快照 `src/services/FourMemeFactorAggregator.js` 与 `src/market-analysis/mm-shape-monitor.js`；每 fixture 清模块缓存重建（含模块级 market 单例）、固定 `Date.now` 为 fixture clock、按 op 时刻规范化快照（稀疏数组洞→null，匹配 fixture JSON roundtrip 协议）。

结果：**19/19 fixtures REPLAY OK**（805 expects + 227 events 逐值相等，含 jsOnly `negMkThrow` 抛 `TypeError` 名称/文案完全一致；events 含 defer 双 emit、190+ 条 factors 投影）。该独立重放同时验证了 `input → 期望` 可自洽复现，排除了“fixture 手写期望/依赖研发 harness 逻辑”的可能。

## 3. 源码审查与规范符合性

### 3.1 静态红线 / 依赖 / TimeMs

- 生产 `rust/crates/richer-fa/src` 禁用模式扫描：`.unwrap()/.expect(/panic!/unreachable!/todo!/unimplemented!/SystemTime/std::time/Date.now/.round()/unsafe/reqwest/tokio/rand::/chrono/Instant` **0 命中**
- `richer-fa/Cargo.toml` 依赖未增：`richer-core` + `serde` + `serde_json` + `indexmap`；无 DB/网络/系统钟
- `TimeMs = f64`（types.rs:15）；`FaTick.timestamp`、`EventTick.timestamp`+`to_json`（`encode_number`）、`TradedBlockPrice.ts`+`traded_block_json`/`decode_traded_blocks`、`TokenInfo.created_at_ms`、`PositionSeed.buy_time`、T4b 各模块 `ts/now_ms`、`state.rs` 所有时间字段/映射值、`encode.rs` 时间键均已放宽 f64；残余 i64 仅 `block_number/log_index/seq/count/block 键`（及 `js_max_i64` 仅用于块号/计数：`gaps.rs` block gap、`t4e_factors.rs` 买方计数、`entry_small_sell.rs` 计数）
- 舍入全部走 `richer_core::jsnum::to_fixed + parse_float`（`round_fixed`）与 `jsnum::round`（organic）；`parse_float("-0.0000")` 保留 `-0`（core `signed_zero`，units 断言 `is_sign_negative`）；`encode_number` 区分 NaN/±Inf/-0 为 `$jsNumber` 标记

### 3.2 键集 / 哈希 / 状态字段

- 独立脚本从 Rust `T4G_KEYS` 与 spec §1.1、plan §5.2 逐项比对：31 键、顺序一致、排序 sha = `90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf`；`SUBSET_FAST_T4G_KEYS` 25 键与 JS `_SUBSET_FAST_KEY_LIST ∩ T4G` 完全一致（缺 6 键 = mmShape 2 + postPeakBuy/LiqPct/两份额）
- `T4G_EXTRA_STATE_FIELDS` / Rust `EXTRA_STATE_FIELDS` 覆盖 42 字段；空态 7 个 0 + 24 个 null 与 spec §7.1/fixture `default-001` 完全一致
- `shared.rs`：`MarketRegimePlaceholder` 已替换为强类型 `MarketRegime`；`set_market_feed_enabled` 三态与 JS 一致（on 幂等不重建、off 清空、重建空对象）；`resetShared` harness 用 `SharedFaState::default()` 重建（见 §5-N10）

### 3.3 逐模块语义核对（关键 quirk / 边界）

| 模块 | 核对结果 |
|---|---|
| `dip.rs` | 常量 15000/15000/60000/-12/300000/60000 与 JS 一致；单调递减队列 `<=` pop、窗严格 `>`、episode 严格 `>`、冷却严格 `>`、`-12` 含等线、trough 严格 `<`、`reboundPct` 正常恒 ≥0、shakeout 收复 `>=` / 恰 holdUntil 保留 / 5min 严格 `>`；读点 `now` 非有限保留事件、`shakeoutReclaim` 需 finite、`totalSupply` 守卫、读点不改 state；写点紧随 `push_rel_price_trend`、在 block 链之前 |
| `mm_shape.rs` | 宽松/严格 6 键三态（缺失/非有限/非数→null；各线严格 `<`；恰线 alive；curVs 仅下沿）；状态机非有限 now 不动、`now < lastEval` 跳过、同 now 重评 last-wins、alive true/null 清 since、连续破位保持起点、宽松/严格字段独立；`brokenSecAt` 严格 `<` now 判 0 + toFixed(1) 走 jsnum；完整 build 尾部推进、slow 只读 |
| `organic.rs` | 14 子句/12 键逐字（`firstBlockBuySupplyPct < 25` 严格、curVs [80,300]、tradedBlkCount [5,70]、其余 `>=`/`<=`）；每子句 finite 守卫；latch 只写最近匹配永不清零、`_organicShapeLastEvalMs` 单调水位、非有限 now 返回 null 不改状态、`factors=null` finite now 仍推进 lastEval、输出 `Math.round(((now-lastMs)/1000)*100)/100`（units 锁 1234/5655/1005ms） |
| `epr.rs` | `_eprChainKey` 双有限才保留 bn/li；`_eprKeyCmp` 方向 `<=0` 不晚于、混合回退 ts/seq、null 规则、NaN 传播；0-based 0 根二叉堆 push/pop 与 JS 同交换算法（物理序快照锁定）；`_eprTickKey` tx→b→f 优先级、空串回落、0 合法、`String()` 数值串（typed 边界见 §5-N8）；数据面三值 outlier 规则 + 0.001 尘线；deque 递增价格 `>=` pop、180s 严格 `<`、首峰/严格新高/严格更低低点；`upLegNetBnb` round4 锁存含 `-0`（units + fixture `eNegZero`）；pending 按 tickKey 去重、出队 `count>0` 保护、`pendingCount>0` wave=null；firstBuyKey 严格更早更新、成员/入堆懒惰晋升、`wasLong/nowLong` 增量；读点 `postPeakLowAgeSec` `Math.max(0,…)` NaN 传播、rebound 用 `_relPriceBnb`、wave round1；`_eprOnWalletRow` 位于 `_applyWalletAggregation` 最顶、`_marketOnWalletTick`→pending 出队→agg 顺序一致 |
| `post_peak.rs` | `postPeakLiqPctOf`：非数组 null、严格 `>` 并列最早、after 仅 `>0`、升序中位数、偶数均值、round2；`_secVol` 仅 `bnbAmount>0`、floor 秒、[0,600] 闭、稀疏洞→None、`||0` 累加（`-0/NaN` 假→0）、长度=最后写入秒+1；`accumulate_post_peak_buy` 条件含 `!chainLate && !postReset && relHighest>0 && isBuy && bnb>0 && firstTickAt!==null && ts-first<=600000`，小单 `<0.08`/`<0.1` 恰线语义；读点 `Number(x)||0`、Bnb 份额双守卫 vs Cnt 份额单守卫；`-0` 保留 |
| `market.rs` | 单例存于 `SharedFaState` 跨实例共享；`register_birth` startedAt 先设、registry write-once、`birth>0`、40m 注册门、原始大小写 key；`_marketBucket` 11 槽 `k===mk` 复用、旧分钟 null、新分钟清空、`mk=0` 写入但不计、负/NaN/Inf mk 抛 `FaError::JsTypeError`（message 与 JS 逐字 `Cannot read properties of undefined (reading 'k')`，units 锁定）；`_marketNoteWallet` lower/掩码 1/2/3/插入序；`on_tick` flow/count 含 bnb=0、`lastTs` 无 max 回拨、firstPrice 冻结、peakRelPct 初 null `rel>0` 才置值、FIFO 65m 写时裁剪 `<=`；`on_wallet_tick` 只补 mask；`get_market_snapshot` memo `snapMinute===mk`（Option 相等与 JS `===` 对 NaN/±Inf/±0 一致）、cohort/newborn/rocket/death/retSum 顺序、无下界 `mk-s.k<11`、14 键映射全 raw 无 round；`computeMarketSnapshot` 缺省/null now 走固定时钟语义由 harness 承接 |
| `cls_tracks.rs` | `_maintainCls = config.maintainClassifierTracks !== false`（缺省 true，显式 false 才关）；`_relHighestPriceUsd` 用旧 `_relHighestPriceBnb` 条件、USD≤0/缺→0 非峰不回填；afterFirst9s 恰 9000 闭端、count→runningMin→peak→beforeMin 顺序、Infinity 初值；`_clsTicks` 全量 tick（含非可靠/离群/尘/price0）、priceUsd 仅 `>0` 否则 null（typed 边界 §5-N8）；`_lastBigTickAt` `>=0.05` 闭端直接赋值无 max；`prune_cls_ticks` `peakCutoff=_relHighestAt||0`、`min(now-window, peakCutoff)`、严格 `<` 只从头剪、超 1500 `slice(-max)` 语义（含 0/负/小数/Inf 边界复刻 JS ToIntegerOrInfinity）；**不写** `_relHighestPriceBnb/_relHighestAt`（全库仅 `t4c_factors.rs` 写） |
| `t4g_factors.rs` | 慢路径组级 all-or-nothing：dip 5 / EPR 5 / market 14 任一请求→整组实值（整组未请求→默认/null 键仍在场）；`postPeakLiqPct` 单键 `_need`；`postPeakBuy*` 3 键无条件；mmShape 2 键恒在场（slow 只读不推进）；`secSinceOrganicShape` slow 仅含本键时发射并推进、不含缺席；发射顺序 EPR→dip→postPeak→market→（T4h 投影预留槽）→mmShape→organic；`factor_map.rs` 将 `secSinceOrganicShape` 请求并入 12 有机依赖到有效键集 |
| `process_tick.rs` / `wallet.rs` 写点序 | 首 tick `firstTickAt` 后→`register_birth`；`_secVol` 在 lifetime 之后；EPR 数据面/价格行在 outlier/reliable 判定后、wallet 段/pending 前；直推 `apply_wallet_aggregation` 最顶调 EPR 钱包行；defer 价格段登记 pending（按 tickKey 去重、计数恰一次）；`_updateDipState` 在 `push_rel_price_trend` 后、block 链前；cls relHighestUsd/afterFirst9s 在 T4d C–G 后、RSI/峰链前（用旧峰值）；T4c 峰链返回同 tick `post_peak_reset`；postPeak 累计在 priceReliable 块外、recentTicks 前；clsTicks push/prune 在 recentTicks 后、marketOnTick 前；marketOnTick 在 quiet 前（defer 传 null）；`applyWalletTick`：marketOnWalletTick→EPR pending 出队→agg→T4f slam note→emit（用 tick.timestamp）；`_marketOnTick` 错误用 `?` 上抛 |
| `encode.rs` / `state.rs` | 42 字段 snapshot/patch 全臂；`_secVol` hole→null 长度保真、patch 非数组报错；`$jsMap` 保持插入序（`_eprPendingWallet`/`_eprWalletNet`/`_eprWalletFirstBuyKey`）、`$jsSet` 保持插入序（`_eprWaveMembers`）、`_eprPendingHeap` 物理序保真；`-0`（`_eprUpLegNetBnb`）/Infinity 初值经 `$jsNumber`；`_relHighestAt`/各时间字段用 `encode_number`/`decode_f64`；state 初值逐项符合 spec §3.1 |

### 3.4 T4h / T4i 边界与接口槽位

- **T4h 未越界**：未实现 `CHEAT_LEVEL_SCORES` 注入、叙事投影、`priceBackToAlmostLaunch` 归属调整等；`t4g_factors.rs` 在 market 14 与 mmShape 尾三键之间留明确 T4h 投影槽位注释；`SharedFaState` 既有 T4h override 占位字段未动
- **T4i 未越界**：未实现 490 键全集/full fast list/`_TRIGGER_CHEAP_KEY_LIST`/cheap 预筛/专用 `_buildSubsetFactorMap`；`get_factor_keys` 当前返回 423 键（T4a+g+gradual 中间态，units 断言）
- **接口槽位**：T4g 在既有 T4d subset 占位路径上补了 T4g 25 fast 键 + `platform`（JS fast list 内）与「完整构建后投影 + mmShape/organic/market memo 副作用保存/恢复」，并标注 T4i 将以专用 subset builder 替换。该占位行为在 T4g fixtures 下与 JS 等价（完整构建仅有的状态副作用为 mmShape/organic/market memo，且 subset 仅无持仓时进入；`advance_peak_profit_pct` 无持仓为 no-op）；但若单独请求 T4a/T4b/T4c 的 fast 键（如 `tokenAgeSec` 单独）当前会落慢路径而 JS 走 subset（§5-N7，T4i 待办，非 T4g 越界）
- **`_relHighestPriceBnb/_relHighestAt` 所有权（R1 裁定）**：运行期唯一写点 `t4c_factors.rs:79-80`；cls 模块只读；`fa-t4g-cls-001` 独立段 patch 固定 `{_relHighestPriceBnb:1,_relHighestAt:0}` 隔离峰链（不主张峰链耦合），integration 段用真实 T4c 峰链，符合 spec §1.5 Phase 1b

### 3.5 场景覆盖核对（spec §9.2）

fixtures 覆盖：default（空态/fractional now/多实例）；dip（-12 恰线、15s/60s 严格边界、trough/rebound、shakeout 全生命周期、totalSupply=0、now NaN/Inf 读点、chainLate/dust、direct callUpdateDipState、patch 负 rebound）；epr（首峰/相等高低/新峰、180s 恰线、并列最低取最晚、数据面 A/B/C/D 四子场景、outlier/price_outlier:false、chainLate、重复 tickKey、defer 乱序/pending/heap 晋升、`-0`、asOf/NaN/Inf、prune、tickKey/cmp 7 例）；postpeak（600s 恰线、0.08/0.1 恰线、份额守卫不对称、稀疏数组/undefined/null/非数组、outlier/dust 累计、T4c 真实峰链.reset/defer 对比）；market（feed off/on 无 tick、基本流量+钱包 mask、memo 同分钟冻结/下分钟解冻/跨实例、11 槽滑窗+窗内旧分钟累加+窗外丢弃+lastTs 回拨、newborn/cohort/rocket/death/flowBsRatio 边界、bnb=0、TTL 65m、40m birth 门/patch zero、feed off 首 tick 不补注册、prune 复活 write-once、defer+memo、negMkThrow/mk=0、NaN/Inf/0/null/省略 now）；cls（独立段 maintain true/false、afterFirst9s、clsTicks 字段/非可靠/尘/chainLate、lastBigTick 回拨、prune 60/1500、cmpOn/cmpOff；集成段真实峰链 USD 零值/非峰不回填/peakCutoff）；mmshape（6 键×三态+逐线边界、状态机全边界、brokenSec 349/350/250/70050ms、slow 只读、E2–E5、defer 三臂独立期望）；organic（14 子句逐边界+12 键×6 非法态、latch/舍入/非有限/同 now、live 混时钟、defer 三臂、subset/slow）；slow-groups/neededkeys（B2 组值、subset 25 键逐键、6 非 fast、organic 12 依赖、三路径矩阵、mmShape 只读）；keys-independent（preFilter 出窗 23/skipped+1、含 0 区间）；keys-feedon（memo 写副作用冻结）；keys-integration（231 精确集合）；state-encode（42 字段往返、-0/Infinity/Map/Set/heap 序/稀疏 secVol）；defer-order（direct/defer 正序/defer 逆序三臂 + 42 events + 同分钟 market memo quirk）；prune（状态无残留 + market write-once/TTL）；random-001..003（seed 固定 PRNG、direct+defer 乱序、ts 跳跃/缺 block/li/chainLate/dust/price0/outlier/随机 feed 开关、不同 factorParams：marketMinCohort 1/2/3、mature 10s/60s/5s、cohort 30s/240s/15s、cls 参数三档）。

### 3.6 旧测试审计与 JS 锚点

- 旧切片测试改动（`8d09a2da`）全部为计数/投影适配，无断言弱化：
  - `t4a_units`/`t4b_units`/`t4c_units`/`t4d_units`/`t4e_units`/`t4f_units`：键总数 +31（392→423；full build 369→400；needed 348→378 等）
  - `t4d_fixtures_parity`：count 比较前多减 `t4g_present`（若 T4g 键缺失/多出会改变减法结果而失败，算术核对不构成掩盖）
  - T4a–T4f fixtures 目录字节未改（`git diff --name-only 8d09a2da^..5dad7434 -- rust/fixtures` 仅新增 t4g/*.json）
- 快照 JS 行为锚实跑：6 个纯 FA 文件全绿（计数见摘要）；`_test_mm_shakeout_reclaim` 10/1、`_test_t429_momentum_types` 18/1 的唯一失败均为快照缺 `axios` node_modules（`src/core/ave-api` 加载失败），非断言失败；JS 源码 093732b3..5dad7434 零 diff，其余锚点结论沿用 spec §9.3 基线

## 4. Blocking 缺陷

无（0 项）。

## 5. 非阻塞遗留与观察（不阻止 PASS）

| # | 观察 | 证据/影响 | 建议 |
|---|---|---|---|
| N1 | `docs/rust-migration/fixture-index.json` 未登记 T4g（且当前 `smallFixtures`/`largeFixtures` 均为空，T4a–T4f 也未登记）；`ledger.json` T4g 仍 `pending`；`test-matrix.json` 无 T4g 条目 | spec §9.1 要求逐条登记 smallFixtures（fixtureId/slice/scope/path/sha256/keyCount/requires）与 largeFixtures。实际影响：**无运行/测试消费方**（全仓 grep 无脚本/routes 读取该文件；仅 `scripts/rust-parity/README.md` 流程说明与 M3 注释引用），fixtures 本身齐全且可自验证；属项目级索引/台账同步欠账 | Lead/PM 按流程同步 fixture-index/ledger/test-matrix（20 行登记可由 recorder 元数据生成；`fa-t4g-cls-001` 标 scope both/requires ["T4a","T4c"]） |
| N2 | `fa-large-t4g-001`（182 可选大 fixture）未录制 | spec §9.2 标「可选，182」；不影响小 fixture 对拍与 31 键覆盖 | 可选；若要在 Phase 2 补录，登记 largeFixtures 182 路径+sha256 |
| N3 | `T4G_INTEGRATION=1` 时未对 `requires` 未落地项硬门禁/跳过，只打印 note 后照跑并判 PASS | `prereq_landed` 不含 T4h/T4i；当前 T4i 未落地，`slow-groups`/`neededkeys`/`random-*` 标 requires T4i 仍执行通过（靠 T4g slow/subset 分支 + T4d 占位）。输出显式 `note: requires {"T4i"} not yet landed...`，非静默。spec §9.2 另写「requires 未满足时集成段 pendingIntegration」；spec §9.5 item 13/15 要求 Phase 2 签字前 T4i 已落且打印/断言版本 | 视为 Phase 2 门禁流程项：T4g 切片可验收（Phase 1/1b/当前面），但 T4g「完成」签字须等 T4i 落地后重跑并去掉 note；建议 T4i 落地后把 `prereq_landed` 改为硬断言或按 requires pending |
| N4 | Rust parity 测试未校验 fixture 头完整性（`fixtureSha256`/`sourceSha256`/`jsOracle`/expectIds 重复等） | `t4g_fixture_projection_metadata_matches_keys` 只断言 scope/requires/sliceKeys/31 sha/schemaVersion；这些项由 recorder selfCheck 与本次独立脚本验证通过 | 可选加固：把 recorder selfCheck 的元数据校验搬进 Rust 测试或 CI 脚本，防手改 fixture |
| N5 | `compare_json` 浮点容差 + `check_rounded_keys_exact` 严格列表未含 T4g 舍入键/时间字段 | `check_rounded_keys_exact` STRICT 仅 5 个既有键；T4g 舍入键（`dipTriggerDropPct`/`dipReboundPct`/`dipPreHighMcap`/`postPeakLiqPct`/两份额/`postPeakLowAgeSec`/`reboundFromPostPeakLowPct`/`maxDrawdownFromPeakPct`/`upLegNetBnb`/`waveBuyerStillLongPct`/`mmShapeBroken(Strict)Sec`/`secSinceOrganicShape`）与 epoch-ms 时间字段受 rel 1e-9 容差（1.7e12 量级约 1700ms）；`-0`/NaN/Inf 走 `$jsNumber` 标记，compare 要求字符串/类型精确匹配，仍被严格锁定（`eNegZero`、`upLegNetBnb=-0` 通过） | 非阻塞测试加固：把 T4g 舍入键纳入 bit-exact 列表、时间字段改绝对精确比较（与 T4f N4 同类） |
| N6 | 独立段 events 比对按实际条数截取 JS 前缀 | `run_fixture_file` 独立模式 `arr[..events_actual.len()]`：若 Rust 独立段尾部少发事件而仍与截短前缀相同，可能被放过；完整 integration 模式（`T4G_INTEGRATION=1`）对 227 events 精确长度+逐条比较且校验 `eventsExpectCount`，已覆盖 | 非阻塞测试加固：独立模式按 independent 段应发事件数（或 op 限界）截取 JS 期望而非按实际长度 |
| N7 | subset 占位路径 fast-list 未含 T4a/T4b/T4c fast 键（T4i 领地） | 当前 `is_fast` 仅 T4D 23 + T4E 32 + T4F 7 + T4G 25 + `platform`；JS `_SUBSET_FAST_KEY_LIST` 还含 `tokenAgeSec`/`age` 等 T4a/T4b/T4c 键（`SUBSET_FAST_T4B_KEYS` 已定义但未接入）。最小差异示例：无持仓调 `buildTriggerFactorMap(token, now, ["tokenAgeSec"])`，JS 走 subset 投影到 31 键为 `{}`，Rust 缺该 fast 判定将走慢路径输出 30 个 T4g 默认键。T4g fixtures 均用 T4g fast 键或带非 fast 键触发慢路径，不受影响；spec §1.3 明确 fast list 归 T4i | T4i 落地时补全 fast list（含 T4a/b/c）并替换占位 full-build+project 方案；当前不阻塞 T4g |
| N8 | 非规范/畸形 typed 输入边界（生产不可达；fixtures 全为规范类型） | 例：① raw tick `block_number/log_index=""`：JS `_eprChainKey` 视空串缺省，Rust `FaTick` `value_to_opt_i64` 经 ToNumber 得 `Some(0)`；② 非整数 block_number 被 `as i64` 截断；③ `tx_hash` 非字符串（数字）JS `String()` 而 Rust `Option<String>` 丢弃；④ `price_usd` 非数值串 JS 保留原值而 Rust `Option<f64>` 转数；⑤ patch `$jsUndefined` 对 `Option<f64>` 字段与 null 同归 None（如 `_dipLastTriggerTs`/`_mmShape*`/`_orig*LastEval`：JS undefined 与 null 判等语义不同）；⑥ `decode_shakeout_state` 缺 `reclaimedAt` 键视 None（JS undefined 走非 null 分支）；⑦ malformed `_dipState` 缺字段解码失败 | 全部位于 spec §2.1/§9.1 声明的 typed 形状之外；当前 19 fixtures 输入字段类型清点均为 canonical（num/str/bool/null）且全过。建议在 T4g/T4e typed-patch 边界文档显式声明（同 T4f N6/N7） |
| N9 | `should_skip_tick_build` 的 age 真值判断与 JS 不一致（既有 T4a 路径，非 T4g 引入） | `lifecycle.rs:333` 用 `state.created_at_ms != 0.0`，JS `shouldSkipTickBuild` 用 `state.createdAtMs ? ... : 0`（NaN 假）；仅当 patch `createdAtMs=NaN`（或 undefined→由 decoder 映射）且 preFilter 非空、无持仓、subset 路径时，JS age=0 而 Rust age=NaN → skip 判定可能相反。`build_factor_map_inner` 自身用 `js_truthy_f64` 正确 | 非 T4g 改动（8d09a2da 未触碰该函数）；建议 T4i/T4a 维护时统一为 `js_truthy_f64(state.created_at_ms)` |
| N10 | 未提供独立 `reset_shared` helper | spec §9.4 提到 `reset_shared` 清 regime 且 `market_feed_enabled=false`；当前以 `SharedFaState::default()` 重建达到等价，Rust harness `resetShared` 采用重建新 Arc；T4g fixtures 未使用 `resetShared` 操作（0 处） | 无阻塞；可后续补 `reset_shared` 或文档注明等价重建 |
| N11 | `fa-t4g-neededkeys-001` 中 `nkOutside` 命名与语义不符 | 该 op 请求 `["platform"]` 并命名为「fast 外键」，但 JS `_SUBSET_FAST_KEY_LIST` 实际含 `platform`（L1415）；fixture 期望 `{}` 是 subset 投影到 T4G 键的结果，Rust 因补 `platform` fast 判定一致通过。真正的非 fast 键由 `mmShapeBrokenSec` 等 slow 用例覆盖 | 仅命名/注释小瑕疵；可在后续重录时改名或留注 |
| N12 | jsOnly `negMkThrow` 不由 Rust parity 比较 | Rust harness 照常执行并记录 error 后从比较中剔除（`jsOnlyExpectIds`）；单元测试 `t4g_units.rs:948-955` 已断言 `err.name()=="TypeError"` 与 message 逐字，本次独立 JS 重放亦验证 JS 期望。`_test_mm_shakeout_reclaim`/`_test_t429_momentum_types` 在快照仅因缺 `axios` 无法加载 1 项 | 无阻塞；如要 fixture 级覆盖可考虑单独非 jsOnly 断言（受 harness 错误编码限制） |

## 6. 复现命令与临时产物

```bash
# 隔离快照与 Rust 测试
rm -rf /tmp/qa-t4g/snap && mkdir -p /tmp/qa-t4g/snap
git archive 5dad7434 rust src config scripts/rust-parity test | tar -x -C /tmp/qa-t4g/snap
git archive 5dad7434 scripts/buy-point/data scripts/deploy-trading-strategy.cjs | tar -x -C /tmp/qa-t4g/snap
source "$HOME/.cargo/env"
(cd /tmp/qa-t4g/snap/rust && cargo test -p richer-fa --offline --no-fail-fast)
(cd /tmp/qa-t4g/snap/rust && T4G_INTEGRATION=1 cargo test -p richer-fa --test t4g_fixtures_parity --offline)
(cd /tmp/qa-t4g/snap/rust && cargo test -p richer-fa --test t4g_fixtures_parity --offline -- --nocapture)
(cd /tmp/qa-t4g/snap/rust && cargo test --workspace --offline --no-fail-fast)

# Recorder 重算与字节比对
cd /tmp/qa-t4g/snap
node scripts/rust-parity/record-fa-t4g-fixtures.cjs --out /tmp/qa-t4g/recorded/t4g
diff -rq rust/fixtures/fa/t4g /tmp/qa-t4g/recorded/t4g

# 独立 JS 重放（自写 codec/解释器，直调快照 JS；零 DB 零网络）
node /tmp/qa-t4g/independent-replay.cjs
```

临时产物均为 `/tmp/qa-t4g/` 下 QA 自建（`snap/`、`recorded/`、`independent-replay.cjs`、`cargo-fa.log`、`cargo-fa-integ.log`、`cargo-ws.log`、`cargo-ws2.log`、`record-t4g.log`）；仓库内仅新增本报告，未改代码/spec/fixtures，未 commit。

## 7. 最终结论

**PASS（commit `5dad7434`）**。

- 测试/对拍：richer-fa **140 passed / 0 failed / 0 ignored**（T4g units 13 + parity 3）；`T4G_INTEGRATION=1` **19/19 fixtures PASS**（0 pending）；默认运行显式 pending 7 个 integration fixtures + 5 个 both 集成段；workspace **512 passed / 0 failed / 3 ignored**（既有 bench/fuzz）；richer-fa 零 warning。
- 独立验证：Recorder 重算 19/19 逐字节一致；fixtures 元数据/独立/42 字段/31 键/sha 独立校验全过；自写独立 JS 重放 19/19 通过（805 expects + 227 events 全等，含 `negMkThrow`）；JS 基线零 diff；无禁用 API/依赖/墙钟，TimeMs f64 完整。
- 源码：dip/mmShape/organic/EPR/postPeak/market/cls 语义与 spec 逐项一致（含 `-0`/Infinity/稀疏洞/EPR key 比较/0-based heap/memo 冻结/lastTs 回拨/组级 all-or-nothing/subset 副作用恢复/写点顺序）；T4h/T4i 未越界，T4c 峰链写点归属保持不变。
- Blocking：**0**；§5 的 12 项非阻塞观察（重点：fixture-index 未登记、T4i 前置未落地与非强制 requires 门禁、测试加固项、typed 边界）建议由 Lead/PM 在 T4i 落地与 Phase 2 收口时处理，不影响 M1-T4g 切片验收通过。
