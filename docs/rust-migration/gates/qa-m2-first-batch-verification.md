# QA 独立验证报告：M2 第一批（TickCache / WriteBuffer / Stats / Hourly / Planner+TaskResult）

- 验证人：rm-qa（独立验证）
- 日期：2026-12-24
- 验证对象：commit `b8410a78`（`feat(richer-backtest): M2 第一批 fixtures 对拍 34/34 PASS（TickCache/WriteBuffer/Stats/Hourly/runner 60 tests）`）
- 规格：`docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md` v2.1，sha256 `663febc26694811986d71ff23180308183c043e73ea72188c98c44534b98b0ad`（与任务一致；fixture index 记录一致）
- fixtures：`rust/fixtures/backtest/**`（34 fixtures，录制提交 `04db1fee`；本次重录字节一致）
- 语义基线：`093732b3`（tag `rust-migration-base-20261224`）
- 隔离方式：`git archive b8410a78 rust src config scripts test package.json` 解压至 `/tmp/qa-m2-snap`；补齐本机真实缓存样本 `data/tick-cache/backtest/case-b052ea7e-.../flap.{jsonl.gz,meta.json}` 后独立运行；未使用并行会话未提交的 `richer-fa`/`richer-strategy` 改动。
- 纪律：只创建本报告；未修改任何代码 / spec / fixture；未 commit。所有探针与临时脚本均在 `/tmp`。

## 0. 结论摘要

**结论：FAIL（NEEDS-FIX）**。主体纯模块对拍质量高（34 fixtures 重录字节一致、60 个 Rust 测试全绿、核心公式/序列化/缓存字节/sidecar 错误文案/事务顺序与 JS 逐条吻合），但存在若干 **blocking**：JSON 解析器在畸形输入上 panic / 栈溢出 / 宽松接受非法 `\u`、任务结果 note 文案与真实 runner 不一致且 fixture oracle 用了假 outPath、TC-OQ-3 结果引用语义被测试伪造、计分/分页与孤立代理项 divergence 未登记、gzip 读侧放过畸形尾字节、Hourly 编排缺少 spec 规定的 WARN/ERROR 日志、engine_load 缺少 frozen+forceRefresh 构造期互斥、以及大窗口流式/内存红线未满足。

| 维度 | 结论 | 一句话 |
|---|---|---|
| `cargo test -p richer-backtest --offline` | **PASS** | 60/60 通过、0 ignored（含真实样本测试实际运行）、0 warning |
| `cargo test --workspace --offline` | **PASS** | 全部通过 0 failed；仅 6 条其它 crate 历史 manifest `unused dependency richer-core` warning |
| JS oracle 重录/fixture 字节 | **PASS** | 独立重录 34/34 一致，6 个文件与仓内逐字节相同；index sha/数量/artifact/sidecar hash 全通过 |
| 独立 Node 重放（不依赖研发 parity 测试） | **PASS（抽查）** | stats/round/hourly pure/planner/write_buffer/synthetic cache/dedup 全部 0 diff |
| 源码安全/健壮性审查 | **FAIL** | js_json panic/栈溢出/非法转义接受；gzip 畸形尾字节放过；大窗口内存/流式风险 |
| 范围/治理 | **FAIL** | 多个 divergence 未登记；T1–T9、R3–R5 未做（研发已登记未覆盖，但需按此界定验收范围） |

---

## 1. 独立验证证据表

### 1.1 隔离构建与测试（commit 内容核对）

在 `/tmp/qa-m2-snap`（b8410a78 内容 + 本机真实样本）执行：

| 命令 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-backtest --offline` | **60 passed / 0 failed / 0 ignored，0 warning** | `m2_fixtures_parity` 14、`m2_hourly` 4、`m2_parallel_plan` 4、`m2_stats` 9、`m2_tick_cache` 13、`m2_units` 5、`m2_write_buffer` 11 |
| 同上（移除真实样本前） | 全过，但 `real_sample_cache_decode_if_present` / `bt.tick_cache.sample_js_base` **静默跳过真实样本断言**（仅 eprintln） | 补齐样本后重跑，真实样本测试实际执行并通过（见 N11） |
| `cargo test --workspace --offline` | 全绿 0 failed | 仅 6 条其它 crate 的 `unused dependency 'richer-core'` manifest warning（不在本提交改动文件内） |
| 生产 src 静态扫描 | 无裸 `.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `SystemTime` / `Instant::now` / f64 `.round()` / 随机数 | 时钟/ID 均走注入；`std::process::id()` 仅用于 spec 规定的 `.pid.tmp` 文件名 |
| 依赖/停用服务 | `richer-backtest` 仅依赖 `richer-core`、`serde`、`serde_json` | 无 tokio/reqwest/supabase/DB/网络绑定；无 gang 等停用服务依赖 |

> 注：`richer-backtest` 的测试在干净 checkout（无 `data/tick-cache` 样本）下不会真正校验真实样本；本次 QA 使用本机合法样本补齐并实跑通过。

### 1.2 JS oracle 重录与 34 fixtures 完整性

| 检查 | 结果 | 证据 |
|---|---|---|
| 重跑 recorder 到 `/tmp/qa-m2-fixtures` | 34/34 自检一致 | `node scripts/rust-parity/record-m2-cache-stats-fixtures.cjs --out /tmp/qa-m2-fixtures --self-check`（spec sha 打印 `663febc2…`） |
| 与仓内 6 文件逐字节比较 | **全部 IDENTICAL** | `index.json`、`tick_cache.json`（1,291,773B / `02d165d9…`）、`write_buffer.json`（515,251B / `1d491eda…`）、`stats.json`（377,370B / `ebad9b04…`）、`hourly_stats.json`（199,224B / `ed46c77b…`）、`scope_planner.json`（104,775B / `b44c739f…`） |
| index/fixture id/数量 | 34 个唯一 id；index 文件 sha/bytes/fixtureCount 全部一致 | 独立脚本 `/tmp/qa-verify-fixtures.cjs` |
| 编码合法性 | 所有 input/expected 通过 `validateEncoded` | 同上 |
| artifacts 自洽 | 所有 `.jsonl.gz`/`.meta.json`/*.jsonl 的 `bytes`/`sha256`/`payloadBytes`/`payloadSha256`/`payloadText`/meta `gzipBytes` 自洽；46 个 sidecar 文件逐字节 compact JSON，文件名 hash 与内容一致（排除故意 corrupt/mutation 的负向 case） | 同上（仅 2 条预期中的 `frozen_corrupt` 故意坏 JSON 被脚本标出，非缺陷） |
| sidecar 哈希样例 | `token-meta-86b9d44ec6a0ec86.json`、addrDigest `dcc44f3f…`、`graduation-2e6d2ca24219e4a6.json` 独立 Node 复算一致 | 独立脚本 |
| frozen phases 查询 | 所有 `frozen*` phase `queries=[]` | fixture 检查 |
| 真实样本 | gzip 2,994,727B sha `c5c915…`；payload 16,264,477B sha `63ce944f…`；26,992 行/换行；头 `1f8b0800000000000013`；尾 CRC `2bf34073`（`zlib.crc32` 独立复算）+ ISIZE `16264477`；meta sha `eb40b3…`；首/末行/严格递增 id 全一致 | 独立 Node 脚本 |
| `json_serialization` | 7 组 stringify、3 组 parse→stringify、sidecar numeric 文本与 Node `JSON.stringify` 逐字节一致；PostgREST `4.4013061271390045e-06` 新行规范化为 `0.0000044013061271390045`，已落盘行文本透传；控制字符小写 hex、U+2028/2029、emoji 均对 | 独立 Node 脚本；cacheWrite payload/meta 自洽 |

### 1.3 独立 Node 重放（不依赖研发 parity 测试）

| Fixture/域 | 重放方式 | 结果 |
|---|---|---|
| `bt.stats.token_pnl_basic/order`、`from_returns`、`log_format` | 直接 require 真实 `ExperimentStatsService.js`（stub dbManager，`Object.create(prototype)`）逐 case 重算；日志模板按 spec 表达式重算 | **0 diff** |
| `bt.stats.experiment_empty/get_trades_paging` | 真实 `getTrades` + 自写 fake supabase（错误码/分页），核对行数/首末行/ids | **0 diff** |
| `bt.round_pnl`（7 roundCases + 4 attributeExperimentCases） | 真实 `scripts/tmp-round-pnl.cjs` `attributeRounds`；attributeExperiment 按 JS 源码逻辑独立复算 + 真实 `calculateTokenPnL` 对账；含 dust 两套阈值、对账 throw、printTypeTable | **0 diff** |
| `bt.hourly_stats.pure`（7 组纯函数） | 真实 `ExperimentHourlyStatsService.js` 纯函数逐 case 重算（含 Map 有序展开、4h 合并、summary/peakHour） | **0 diff** |
| `bt.runner.scope_planner`（scopeCases/keyCases/14 planner 场景） | 真实 `buildParallelPlan.cjs` 逐 step 重放 | **0 diff** |
| `bt.write_buffer.opts_coercion`（34 项）| 真实 `BacktestWriteBuffer` 构造读内部字段 | **0 diff** |
| `bt.write_buffer.retry_table`（15 项） | 真实 `_dbCallWithRetry` + 自写 mock / 虚拟 timer，核对 ok/attempts/logs/delays | **0 diff** |
| `bt.write_buffer.meta_merge` / `do_flush_phase_order` / `transient_exhausted` / `fail_downgrade` / `token_status_order` | 真实 `BacktestWriteBuffer` + 自写 supabase mock/错误规则/冻结时钟/虚拟定时器 | **0 diff**（actions/calls/writes/logs） |
| `bt.tick_cache.synthetic_miss_stale_frozen` | 真实 `BacktestTickCache` + 自写回调，复现 MISS→STALE(delta)→frozen；核对 source/rows/logs/payload text+sha | **0 diff** |
| `bt.tick_cache.concurrent_dedup` | 真实 `BacktestTickCache` 两并发 getOrFetch + 延迟 gate；JS 侧 `sameResultRef === true`、`sameRowsRef === true`、fetch2Calls=0 | **0 diff（JS oracle）**；但 Rust 实现只值拷贝（见 B4） |
| `bt.tick_cache.probe_shapes` | 独立检查 24 case 的 query ops（probe/count/head/anchor 无 ORDER、keyset 唯一 order id asc）、3 次尝试=2 次 sleep（`[1000,1000]`）、count null/maxTickRows 文案 | 全部符合；probe_shapes 中 4 个故障注入 case 均 3 次请求/2 sleep |
| `bt.runner.task_result_parse`（8 case） | 独立提取真实 `collectTaskResult`（剥离 `main()`、fake fs/process）重放：8/8 与 fixture 一致；**同时发现 fixture oracle 的 outPath 与真实 runner 不一致（见 B3）** | oracle 重放一致；发现 oracle 缺陷 |

### 1.4 纯 Rust gzip / JSON / 时间边界实测

| 探针 | 结果 |
|---|---|
| Node zlib 样本（stored/fixed/dynamic，level 0/1/6/9，空/JSONL/重复/随机/UTF-8，45 组）→ Rust `gunzip` | 正常样本 payload 全部逐字节一致；截断/坏 magic/坏 CM/错 CRC/错 ISIZE 全部报错 |
| Rust `gzip` → Node `zlib.gunzipSync`（空、小、重复、随机、JSONL 5 组） | 全部 gunzip 成功且 payload 一致；空 gzip 恰 20B 与 Node 相同 |
| Rust gzip 畸形 fuzz（27,000 随机/bitflip/truncate） | **0 panic**；全部返回 Ok 或 Err |
| 尾部垃圾字节（900 组：Node gzip 前插入 1–3 字节再放 trailer） | **48/900 被 Rust `gunzip` 接受，Node 全部拒绝**（见 B6） |
| JSON 随机畸形 fuzz（200,000 串，含引号/反斜杠/`\u`/中文/emoji/控制字符） | **13 次 panic**（均 `js_json.rs:365` 字节切片非 char boundary，见 B1） |
| JSON 深嵌套（100,000 个 `[`） | Rust **栈溢出 SIGABRT**；Node 返回 SyntaxError（见 B1） |
| JSON 对照 Node（数字/键序/重复键/\u lone surrogate/`\u+123`） | 数字、键序、重复键一致；`"\ud800"` Rust→U+FFFD vs Node 保留并 stringify `"\ud800"`（见 B2）；`"\u+123"` Rust 接受为 `ģ`、Node SyntaxError（见 B1） |
| 日期解析对照 Node（43 个 ISO/边界串） | 40/43 一致；差异：非法日历日（`2026-02-30`、`2025-02-29`）Node 顺延而 Rust NaN；首尾空白串 Node NaN 而 Rust trim 后解析（见 N4） |
| `engine_load` 真实样本（release） | 26,992 行 ~**2.0s**（debug 8.85s）；`gzip` 16MB payload ~280ms（压缩出 4.47MB，压缩字节不比属允许）；Rust 写 payload 与样本逐字节一致 |

---

## 2. Blocking（须修复/裁定后复审）

### B1. `js_json` 解析器在畸形输入上 panic / 栈溢出 / 接受非法 `\u`

**位置**：`rust/crates/richer-backtest/src/js_json.rs:335-412`（`parse_string`）、`:251-286`/`:414-478`（递归解析）。

**最小反例（独立实测）**：
1. `js_json::parse_json("\"\\u你你\"")` → **panic**：`end byte index 7 is not a char boundary; it is inside '你'`（`js_json.rs:365` `&self.text[self.i..self.i + 4]`；低代理分支 `:374` 同型风险）。Node `JSON.parse` 抛 `SyntaxError: Bad Unicode escape in JSON at position 3`。
2. `js_json::parse_json("\"\\u+123\"")` → **Ok(`"ģ"`)**；Node `JSON.parse` → `SyntaxError: Bad Unicode escape`（`u32::from_str_radix("+123", 16)` 接受 `+`）。
3. `js_json::parse_json(&"[".repeat(100000))` → **stack overflow / SIGABRT**；Node `JSON.parse` 秒返 `SyntaxError: Unexpected end of JSON input`。

**期望**：所有畸形 JSON 必须返回 `Err`，绝不 panic / 栈溢出（加递归深度上限，按字节校验 4 位 hex，避免按 byte offset 对 `&str` 切片）。
**spec 依据**：§2.2.1/§2.2.3/§2.2.6（损坏缓存/meta/sidecar JSON 走 `_readMeta` null 或 `装载元数据缓存损坏` 错误，不得崩进程）；红线「新机制零 DB 零网络单测」与 QA 审阅「不 panic」。
**建议补测**：上述三个最小反例加入 `m2_units`/`m2_tick_cache` 负向用例；并补 `\u` 后接非 ASCII JSON 的 corrupt meta/sidecar 文件 case。

### B2. 孤立代理项 U+FFFD 行为差异未实现/未登记 divergence

**位置**：`js_json.rs:387-392`（`\uD800-\uDFFF` 未配对 → `\u{FFFD}`）；`js_json.rs:488-494`（`slice_utf16` 对半截代理对也输出 U+FFFD）。

**最小反例**：`JSON.parse("\"\\ud800\"")` 在 Node 得到 lone surrogate（`charCodeAt(0)=0xd800`），`JSON.stringify` 输出 `"\ud800"`；Rust 得到 `"\u{FFFD}"`，stringify 输出 `"�"` 字节不同。若 DB 新拉取行/sidecar 字符串含 lone surrogate（如 token name/symbol），Rust 重写新行/新 sidecar 将写 U+FFFD，破坏 B1「新写与 JS `JSON.stringify` 逐字节兼容」。
**现状**：`divergence.json` 在 `b8410a78` 无对应条目；fixture 无 lone surrogate 用例；`slice_utf16` 切在代理对中间时 in-memory 值不同（写 UTF-8 文件字节恰好同为 `ef bf bd`，且 fixture `chinese_emoji_utf16_truncation` 刻意让切口落在完整字符边界，未覆盖分裂情形）。
**期望**：二选一——(a) 在 JSON 值/序列化层支持携转义（或 WTF-8/显式 `\udXXX`）保留 lone surrogate；或 (b) 按流程登记 Lead 接受的 divergence（参照后续 M3 `DIV-M3-002` 的 lone-surrogate 处理），同步在 spec §2.2.1/§2.13/§7 与 fixture 中显式记录（禁止静默改写 oracle）。
**spec 依据**：§2.2.1 B1「字符串转义与数字按 JS `JSON.stringify` 逐字节兼容」；§2.13/§7；任务要求核实 U+FFFD 差异是否需登记 divergence。

### B3. `task_result` note 文案与真实 JS runner 不一致，且 fixture oracle 用了简化 outPath

**位置**：
- `rust/crates/richer-backtest/src/task_result.rs:14-30`（`TaskResultInput` 无 `out_path`/`tag`）、`:111-126`（缺日志 note 拼 `logs_dir/<id>.out`）、`:172-179`（退出码 note 拼 `logs/<id>.out`）。
- JS 真实 runner：`scripts/run-backtests-parallel.cjs:270` `outPath = logs/run-parallel-${TAG}-${task.id}.out`；`:189` `FAIL ${task.id} 找不到日志（out: ${outPath}）`；`:223` `FAIL ... 引擎退出码 ...（见 ${path.relative(WT, outPath)} 尾部）` → 输出 `logs/run-parallel-<TAG>-<id>.out`。
- fixture oracle 缺陷：`scripts/rust-parity/m2-cache-stats-harness.cjs:2176-2177` 用 `c.outPathName || `${c.task.id}.out`` 作为 outPath 调 `collectTaskResult`，未按真实 runner 命名，导致 fixture 期望为 `logs/exp5.out` / `__TMP__/wt/logs/exp6.out`。

**最小反例**：fixture `bt.runner.task_result_parse` 的 `timedout_signal_kill` / `missing_log_short_shape`：
- fixture 期望 note：`FAIL exp6 找不到日志（out: __TMP__/wt/logs/exp6.out）` / `（见 logs/exp5.out 尾部）`。
- 真实 runner（TAG 非空）应产生：`...（out: <logsDir>/run-parallel-<TAG>-exp6.out）` / `（见 logs/run-parallel-<TAG>-exp5.out 尾部）`。
- Rust `collect_task_result` 无从得知 TAG/out_path，必然输出前者，与真实 runner 行为不一致。

**期望**：`collect_task_result` 接受 `out_path`（或 `tag`/runner 命名规则），note 用真实 outPath/path.relative 语义；fixture 用真实 `run-parallel-<TAG>-<id>.out` 重录；补带非空 TAG 的 note 断言。
**spec 依据**：§5.2.3 launch `outPath = logs/run-parallel-<TAG>-<id>.out`；§5.2.4 步骤 2/5 note 文案；§5.2.2/5.2.4 汇总协议对拍要求。

### B4. TC-OQ-3「共享同一结果引用」未实现，且 parity 测试把引用检查改写成值相等

**位置**：
- `rust/crates/richer-backtest/src/tick_cache/state.rs:247-256`：`get_or_fetch` 对非 owner 等待者 `return res.clone();`（owner 返回自己的 result）；`FetchOutcome`/`rows` 均为独立拷贝，非共享引用。
- parity 测试 `tests/m2_fixtures_parity.rs:3224-3225`：
  `"sameResultRef": r1.source == r2.source && rows_equal && fetch2_calls == 0`、`"sameRowsRef": rows_equal` —— 用值相等 + fetch2=0 人工把 JS 的 `true` 对上，**未验证 Rust 引用同一性**（实际 `r1`/`r2` 是两份拷贝）。

**JS 实测**：独立 Node 重放 `bt.tick_cache.concurrent_dedup`：`sameResultRef: true`、`sameRowsRef: true`（`r1 === r2`、`r1.rows === r2.rows`）。
**期望**：按 TC-OQ-3 默认「逐字复刻 JS：同 key pending 共享首个 Promise/结果引用」——Rust 需返回共享结果（如 `Arc<FetchOutcome>` / 共享 rows，或明确接口只读但登记 divergence 并改 fixture 诚实字段）；不得用值相等伪装 reference true。
**spec 依据**：§2.13 TC-OQ-3；§2.3 入参校验第 5 条；§2.11/§7 测试 14。

### B5. `get_trades` JS 缺 id tie divergence 未登记；ST-OQ-9 / ST-OQ-10 治理未闭合

**位置**：`docs/rust-migration/divergence.json`（`b8410a78` 仅含 M1/M3 条目，无任何 M2 / `get_trades` / `ST-OQ-9` / surrogate 条目）。
**实测**：
- Rust `stats::pnl_fifo::get_trades` 通过 `TradesRepository::select_page(..., order_created_at_asc=true, order_id_asc=true)` 要求确定序 `(created_at ASC, id ASC)`；fixture `bt.stats.get_trades_paging` 只断言 flags，JS 现行查询无 id 次级键（`ExperimentStatsService.js:82-87` 源码仅 `.order('created_at')`）。
- spec 多处明确要求「JS 现行缺 id tie 登记 divergence」（§4.0 #4 L828；§4.1.1 L860；§4.1.4 L943；§7 测试 36 L1505；ST-OQ-4 L1123）。
- ST-OQ-9 L1128：`tmp-round-pnl` CLI signals 查询未选 `id` 会在 ≥1000 条买信号时死循环；Rust CLI 必须补选 `id` 并「作为行为修订登记 divergence 并备案 Lead」。当前纯函数 `attribute_experiment` 不负责查询，CLI 尚未实现（见 §3），但 divergence 登记亦为空。
- ST-OQ-10 L1129/L1533：ST1/ST2 验收前须 Lead/QA 确认 `richer-core::jsnum` 修复 PASS 或豁免。现有 `gates/qa-m1-core-leaves-verification.md` / `qa-m1-T4b-verification.md` 结论为 PASS（jsnum），但仓库内未见针对 ST-OQ-10 的 Lead 书面确认/豁免。

**期望**：Lead 在 `divergence.json`（及台账）登记至少：
1) `get_trades` 确定序 `(created_at,id)` vs JS 现行无 id tie（含 182 >1000 行同刻跨页残余风险口径）；
2) ST-OQ-9 `signals` 补选 `id`（实现 CLI 时落地并测试，当前 batch 可先登记）；
3) B2 的 lone surrogate U+FFFD（或实现层修复）；
4) 若 B4 不改共享引用，则登记 B4 divergence；
并给出 ST-OQ-10 的明确确认记录（引 M1 QA PASS 报告即可）。
**spec 依据**：§4.0 #4、§4.2.4、§4.8 ST-OQ-4/9/10、§7 验收门槛；`divergence.json` 顶部规则「任一 Gate 必须清零相关 divergence」。

### B6. Rust `gunzip` 放过畸形尾字节（与 Node 相反，违反坏流报错）

**位置**：`rust/crates/richer-backtest/src/gzip.rs:362-374`：
```rust
let trailing_bits = br.bits;
let trailing_bytes = br.data.len().saturating_sub(br.pos);
if trailing_bits >= 8 || trailing_bytes > 0 {
    if trailing_bytes > 0 {
        return Err(GzipError("deflate: trailing data after final block".into()));
    }
}
```
`trailing_bits >= 8` 分支为空（dead condition）；当 decoder 预读将多余字节吞进 bit buffer（`pos==len`，`bits>=8`）时不报错。

**最小反例（独立实测）**：900 组「Node `zlib.gzipSync` 后在 trailer 前插入 1–3 个零字节」的畸形 gzip：**48 组被 `gzip::gunzip` 返回 `Ok`**；例 `p21_L1_j1`（41 字节）Rust `Ok(32 bytes)`，Node `zlib.gunzipSync` 抛 `incorrect data check`。
**期望**：`trailing_bytes > 0 || trailing_bits >= 8`（并校验剩余 padding 位）一律报错，与 spec「截断/坏流当错误」及 Node 拒绝一致；补负向单测。
**spec 依据**：§2.2.1 L179 兼容性定义与「截断/坏流当错误，不得静默当 EOF」；§2.3 损坏语义总表。

### B7. Hourly 编排缺 spec 规定的 WARN/ERROR 日志与 meta 错误 404 状态（HR2）

**位置**：`rust/crates/richer-backtest/src/stats/hourly_service.rs`（`HourlyStatsService` 无 logger 字段；`:316-621` build）。
缺失（JS `ExperimentHourlyStatsService.js` 均有）：
1. dirty-window WARN `时间窗不可用（start=... end=...），返回空序列`（JS L325-327）——Rust `:479-491` 直接返回早退，无日志；
2. 30 满页截断 WARN `experiment_tokens 超过 30000 行保护上限，截断统计`（JS L418-420）——Rust `:535` 仅置 `truncated=true`，无日志；
3. 单平台毕业拉取失败 ERROR `毕业事件拉取失败（platform=...）: ...`（JS L362-364）——Rust `:577-590` catch 后只写 warnings，无 ERROR 日志；
4. `_loadExperimentMeta` 失败 `err.status=404`（JS L392）——Rust 返回 `Err(String)`，无状态码承载；后续 richer-web 路由无法按 `error.status||500` 输出 404。
**fixture 覆盖**：`bt.hourly_stats.orchestration` 结果只有 `out/calls/timerDelays`，**不捕获 logs**、不检查 status，所以 14 case 全过未发现。
**期望**：注入 logger 并逐字输出三段日志；错误类型携带 status（或路由层映射）；fixture 补 logs 断言（至少 dirty/truncated/platform-error 三 case）。
**spec 依据**：§4.3 L1059-1069（dirty WARN、截断 WARN、platform ERROR、route status 404）。
**范围注**：spec §0.1 将 HR1/HR2 标为非 M2 切片（`richer-web` M6，不阻塞 M2 回放核心）；若本批仅按 M2-T2/T7 验收，可将本条记为「HR2/M6 阻断、M2 gate 遗留」，但既然代码已在 `richer-backtest::stats::hourly_service` 交付并被测试宣称通过，应作为交付缺陷修复。

### B8. `engine_load` 缺 `frozenTickCache` + `forceRefreshCache` 构造期互斥与文案

**位置**：`rust/crates/richer-backtest/src/engine_load.rs:244-249` 只检查 `!cache_enabled && frozen`；未检查 `frozen && force_refresh_cache`。`TickCache::validate_args`（`state.rs:219-223`）仅在进入 `get_or_fetch` 时抛 `BacktestTickCache.getOrFetch: frozen 与 forceRefresh 互斥（只读冻结模式不能重建缓存）`。
**实测**：构造 `EngineLoadConfig { frozen_tick_cache: true, force_refresh_cache: true, cache_enabled: true, ... }` 调用 `load_wss_ticks` → 返回上述 getOrFetch 文案；JS `BacktestEngine` 构造函数 L488-495 会先抛 `backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）`（fail-fast，早于任何装载）。
**期望**：在加载/配置 seam 入口按 spec §2.6 检查两处互斥并返回构造期文案（`config_frozen_tick_cache`/`frozen_tick_cache` × `force_refresh_cache`）；fixture `engine_load` 补该 case。
**spec 依据**：§2.6 启动期互斥 fail-fast（构造 L488-495）；§2.3 入参第 4 条。

### B9. 大窗口流式/内存红线未满足（纯 Rust gzip 写侧放大 + 全量驻留 + O(N log N) 重解析）

**位置**：
- `tick_cache/store.rs:91-149`：`write_sorted` 先 `build_jsonl_payload`（全量 payload Vec），再 `gzip::gzip`（全量输出 Vec），再写 tmp；无流式/背压（`DRAIN_THRESHOLD_BYTES` 仅定义未用）。
- `gzip.rs:572-584`：`deflate_fixed` 分配 `prev: Vec<i32>` = **4 字节/每输入字节**（16MB 样本 → 64MB；1M 行 ~650MB payload → ~2.6GB 额外），加 payload/output 副本。
- `tick_cache/store.rs:153-190`：`stream_read` `fs::read` 全文件 + gunzip 全量 Vec + `String::from_utf8` 再复制 + 每行 `parse_json` 全树只为取 id（`body=None` 丢弃解析树）。
- `engine_load.rs:194-209`：`compare_chain_order` 每次比较调用 `row_json`（对 cache 行 `body=None` → 每次 `parse_json` 全行）；`load_wss_ticks:365` `raw.sort_by(compare_chain_order)` = O(N log N) 次 JSON 解析。实测 release 27k 行 engine_load 2.0s（debug 8.85s）；1M 行预计分钟级 + 多 GB 峰值。
- `tick_source.rs`：`LOAD_POOL_CONCURRENCY` 仅定义未用，所有 chunks/probe/path 均串行；sidecar 平台/左右二分/graduation 批次同样顺序执行（见 N1）。

**期望**：按 spec §2.12「Rust 应流式 gzip 读/写、避免二次全量拷贝；背压阈值 4MB 语义保留」实现增量/流式写与流式读（或明确 Lead 豁免并登记风险），`load_wss_ticks` 排序前预解码所需字段（block_number/log_index/id）或一次解析后复用。
**spec 依据**：§2.12 性能注意；§2.2.1 L179 兼容性定义（大文件）；§2.3 流式读语义。
**注**：已实测的真实样本/小 fixture payload 行为正确（逐字节一致），本条为投产大窗口红线；若 Lead 裁定本批仅验收小样本语义，可书面豁免并另立任务卡跟踪。

---

## 3. 非阻塞遗留 / divergence 建议

| 编号 | 事项 | 证据 / 影响 | 建议 |
|---|---|---|---|
| N1 | 并发模型缺失（与 spec 的 `Promise.all`/`runLimited`/`_mapPool` 不一致） | `sidecar.rs:299-325` 平台串行、`:255-258` 左右二分串行、`:657-715` graduation 批串行；`tick_source.rs:245-259/297-300` probe/chunk 串行；`engine_load.rs:308-310` 平台倒序串行（query 顺序与 JS 并发时不同，fixture 排序/已避跨分支重复故结果一致；失败传播时调用次数不同）。 | 记录为已知实现限制/性能项，随 B9 或 M2-T3 改并行（保持结果序与上限 2/4/5）；补多分支失败注入 case。 |
| N2 | `write_disabled.rs` 仅模型、未接引擎，且若干行映射与 JS 实体有边差 | `trade_db_row`: `success:null`（L256-258）Rust→null vs JS `??false`→false；`isVirtualTrade:null`（L259-266）Rust→true vs JS `!==undefined`→null；`save_token`（L321-392）：`created_at` 缺失/非法 JS 构造 `new Date(NaN*1000).toISOString()` 抛错被 catch（返回 false+日志）而 Rust 写 `"Invalid Date"` 并成功 insert；且未实现 `narrative_material_id` 提取（JS `ExperimentDataService.saveToken` L659-668）；`or_zero_str` NaN→"NaN" vs JS `String(NaN||0)`→"0"；`update_signal_metadata` 非对象数组 additionalMetadata 被 Rust 拒绝 vs JS 接受数组。 | 待 W3/引擎接线前补齐并加单测；`saveToken` 行映射与 `narrative_material_id` 需对齐 JS 或登记差异；fixture 仅覆盖 happy/error 布尔与日志。 |
| N3 | WriteBuffer 并发/重试边界 | `write_buffer.rs:492-497` 重试 sleep 用 `jsnum::round(delay) as u64`：`dbWriteRetryBaseMs=1.5/3.5` 时 JS `setTimeout(1.5)`、Rust sleep 2/4ms（fixture 只测字段不强转后 sleep）；phase2 `:780-819` 串行 round-robin（JS `Promise.all` 并发，仅 mock 顺序一致）；`:729-750` 3 路以上并发 `flush` 无 FIFO 保证（condvar notify_all）；`WriteSink` 无 thrown 转换，需适配层按 JS catch 规则生成 `DbError`。 | 非阻断（结果值/日志模板一致）；建议记录/补测或改为明确契约。 |
| N4 | `time_iso` 非 ISO 边角与 JS `Date.parse` 差异 | 43 串对照：非法日历日（`2026-02-30`→Node 顺延 3/2、Rust NaN；`2025-02-29`→Node 3/1、Rust NaN）、首尾空白串（Node NaN、Rust trim 后解析）；JS 接受 `"0"`/`"2026-1-04"` 等非标准格式而 Rust 拒绝；`to_iso_string` 无 ±8.64e15 RangeError 范围截断。 | 真实 DB/fixture 均合法带偏移 ISO，非阻断；建议 spec 注明仅承诺 ISO 形式或登记差异；`to_iso_string` 补 RangeError 对齐。 |
| N5 | Hourly 纯函数边角 | `hourly_pure.rs:270-271` 给定 `platformList` 含重复项时 Rust 不去重（JS `new Set` 去重）会重复平台/双计 total；`:33-46` `compute_heat_label` 对 NaN `newTokens` 未按 JS `||0`；`:343-351` `merge_hour_buckets` 对 `Infinity` granularity JS→Infinity 桶 0 而 Rust→1h；`hourly_service.rs:537-545` 仅接受字符串 `discovered_at`/`platform`（JS 接受 number/null 等）；grad row 的 `token_address/block_time` 非字符串被丢成 None（JS 保留原值）。 | 非阻断（生产输入形状正常）；建议去重/边界修一下并补 case。 |
| N6 | Stats/Round attribution 边角 | `attribute_rounds` 的 `byType` 类型值用 `js_to_string`（非字符串 pointType.type 会合并键；JS Map 保留原值）；`attribute_experiment` `rows` 过滤用 SameValueZero（token_address NaN 会匹配；JS `===` 否）；对象地址 JS 按引用匹配而 Rust `js_strict_equal` 恒 false；`token_address` 为 number 时 JS `sigByTok.get(a)` 因 Map 键是字符串取不到信号，Rust 按字符串取到；`perToken` 缺失地址 Rust 输出 null vs JS undefined；`slice_utf16` 切分代理对 in-memory 差异（输出文件字节相同）。 | 非阻断（真实地址为小写 hex 字符串）；若允许非字符串地址需录 oracle；已在 §2.2/§4.0 标固定输入。 |
| N7 | `engine_load` tick 字段缺失边角 | `build_tick`：`price_bnb` 缺失时 Rust 因 sentinel Null→`Number(null)=0`，JS `Number(undefined)=NaN`；`timestamp` 缺失 Rust 0 vs JS NaN；`sender_address`/`quote_token` truthy 非字符串 Rust 转字符串、JS 保留原值；`block_number` 缺失 Rust null vs JS undefined；`filter_tick_rows_by_token_set` 对 null/0 token_address 转 `"null"/"0"` vs JS `''`。 | 非阻断（DB 行字段完整且为规定类型）；建议补 malformed row defense 或文档限定。 |
| N8 | `task_result` 剩余边角 | `signal` 为空串时 Rust 输出 `signal:`，JS `signal || '?'` 输出 `signal:?`（`:94-97`）；`logs_dir` 尾部斜杠拼出双斜杠（`:108`）；`slice_utf16` 在代理对中间切分返回 U+FFFD（Node slice 为 lone surrogate，但写 UTF-8 文件字节同为 EF BF BD，输出文件字节等价；fixture 未覆盖分裂切口）。 | 非阻断；建议统一 `?` 文案并补 split-surrogate fixture（明确输出字节/内存语义）。 |
| N9 | `tick_source` 边角/日志 | `resolve_max_tick_rows` 对 truthy 非数值字符串（如 `"abc"`）回落默认 1e6，而 JS 返回原串导致比较恒 false（实际不拦）；对 boolean/非数值配置错误文案不同；`probe_max_id` 跳过非有限 id 而 JS 首个 `Number(id)=NaN` 会污染 maxId；未输出 JS 每 200 chunk 的进度 INFO 日志；keyset cursor 用数值 `id_number` 而 JS 用原始 `last.id`；`error` 文案内部细节（Node 错误）以类别匹配。 | 非阻断（配置/数据形状正常）；建议补文档/测试或对齐。 |
| N10 | `engine_load` 投机读未重叠、平台处理倒序 | `tick_cache/state.rs:380` 先同步完整 `read_base_and_delta` 再 `probe`（JS 先发起 read 再 await probe，重叠 I/O；Rust 串行更慢，且 bypass 时已读完整文件）；`engine_load.rs:308-310` 平台处理顺序 reverse（JS Promise.all 完成序/启动序不同）。 | 非阻断性能/时序差异；随 B9 流式改造时评估。 |
| N11 | 真实样本测试静默跳过 | `m2_tick_cache.rs:722-725` 与 `m2_fixtures_parity.rs:2535` 在 `data/tick-cache/...` 缺失时 `eprintln` 后 return（仍 PASS），CI 无法保证真实样本校验。 | 建议标 `#[ignore]`/显式失败或从 182/artifact 注入样本；本报告已在本机补齐样本实跑通过。 |
| N12 | 错误内部文案差异 | Rust parse/gzip/fs 错误内层消息与 Node 不同；fixture 匹配器对 `装载元数据缓存损坏（`/`frozen tick cache 读取失败（`/`ENOENT:`/`Unexpected token` 等放宽为前缀/非空内层。 | 可接受（外层类别与 spec 文案一致）；建议在 spec/夹具说明「error.message 内层细节非契约」。 |
| N13 | 内部 sidecar/error 时点/数量边角 | `absorb_rows` 对缺 `block_time` 用 Null→Date(0) 而非 JS undefined→NaN（重复行去重可能不同）；token-meta platform 非字符串被 `js_to_string` 转换 vs JS 原值；`validate_token_meta_frozen` 对 platformCounts NaN 额外拒绝（JSON 不可表示，不可达）；graduation 非字符串 token/block_time 丢值。 | 非阻断（正常数据字符串/合法时间）。 |

---

## 4. 研发已登记未覆盖项与验收范围判断

### 4.1 本次提交实际覆盖

- `tick_cache`：S1 codec（meta/行校验/排序/JS 序列化/sidecar 命名与 schema）、S2 store（tmp+rename/delta/流式语义）、S3 state（MISS/FRESH/STALE/bypass/回缩/frozen/forceRefresh/并发去重/compaction）、S4 `tick_source` 查询形状与 `engine_load` 加载接缝。
- `write_buffer`：W1 纯逻辑（opts 强转/分类器/metadata 合并/队列/批次）、W2 执行器与 Sink trait（四阶段/重试/并发池/日志）；`write_disabled` 为 W3 关闭缓冲语义的**对照模型**（含实体/DataService/snapshot 映射模型），尚未接入真实引擎。
- `stats`：ST1 官方 FIFO/from_returns/log 模板、ST2 `attributeRounds` + `attributeExperiment` 纯核 + `printTypeTable`、ST3 `getTrades` 分页/错误码/`calculateExperimentStats`（trait 注入）；**未迁移 `tmp-round-pnl` CLI 的 fetchAll/CLI 退出码/输出**。
- `hourly`：HR1 纯函数 + HR2 编排（放在 `richer-backtest::stats::hourly_service`，spec 映射归 `richer-web` M6）。无 HTTP 路由/refresh 解析。
- `runner`：R1 `parallel_plan`（scope/planner）、R2 `task_result` 纯解析（放在 `richer-backtest`，spec §5.5/§6 映射 `richer-cli::runner::result`）。
- `richer-cli` 目前仅有 M1 `condition` 对拍子命令，二进制名 `richer`（非 spec §5.4.1 的 `RICHER_BIN=rust/target/release/richer-cli`），且尚未依赖 `richer-backtest`；`scripts/run-backtests-parallel.cjs` / serial 仍固定 `main.js start-experiment`，无 `ENGINE` 分发。
- 大规模实验/回测未跑（遵守本地不跑重查询/重实验）；仅做零 DB 单测/fixture/样本级探针。

### 4.2 明确尚未实现（与任务给出的研发已登记缺口一致）

1. **R3 闸门**（git ancestor/tracked dirty、版本子进程、运行中 backtest 查询 fail-loud）、**R4 进程编排**（spawn/env frozen、超时 SIGTERM→10s SIGKILL、finishTask/pump、SIGINT/SIGTERM）、**R5 `ENGINE=rust` 单任务入口**（锁跨引擎互操作、Logger、状态机、`richer-cli backtest -e/--experiment-id --force`、退出码三态、`RICHER_BIN` 命名）。
2. **BacktestEngine M2-T1–T9**（配置/构造互斥、装载管线编排、token meta/graduation/sidecar 写入接线、回放主循环、买卖/硬出口路径、交易账本、写缓冲区三挂点、`writeNormalSignals`/`signalGateReal`、stats 写入时机/日志、退出码）。
3. **JS 侧改动未做**（spec 声明不改 JS，但需单独立项）：parallel/serial ENGINE 分发、serial 陈旧 `rhythm.active` 闸门、`EXPECT_FP` 默认值、`tmp-check-running-backtest` 失败语义、serial 超时/重复 ID/目标行校验、`tmp-round-pnl` signals 缺 id 死循环、`seed-tick-cache` 缺 `quote_token`、跨 UTC 日日志聚合、`EXPECT_PACK/PT` 全日志 includes 过宽、serial `cut -c` 编码边界。
4. **fixture 接入/大样本**：真实样本仅本机存在时被测试发现，未随仓库提供；`bt.tick_cache.sample_js_base` 的完整 2.99MB 样本登记 182 路径；fixture 未覆盖 B1/B2/B3/B4/B8 的新负向/边界用例。
5. **`tmp-round-pnl` CLI / `ENGINE=rust` / `richer-web` 路由** 未落地；ST-OQ-7/9/10 与 RN 系列 OQ 待 Lead 落定。

### 4.3 验收范围判断

- **本提交可作为「M2 第一批纯模块 + oracle fixtures 对拍」的阶段性成果，但不能按「M2 第一批验收 PASS / 可切换 ENGINE=rust」放行**：
  - 必过项已过：34 fixtures 字节可重录、60 Rust 测试全绿（含真实样本本机实跑）、核心语义/公式/错误文案/字节格式对拍通过。
  - 必须先闭合上述 **B1–B9**（至少 B1/B2/B3/B4/B5/B6；B7/B8/B9 需修复或 Lead 书面豁免/调整范围）后才能宣告本批通过。
  - 即使闭合，本提交也只是 M2-T2/T7 的纯逻辑/接缝 + HR/R1/R2 的提前实现；**M2-T3/T4/T5/T6/T8/T9 与 `BacktestEngine` 未完成，不能宣称端到端回测可切换 Rust**。
- **建议复审范围**：修复后重跑 `cargo test -p richer-backtest --offline`（含真实样本）、重录/校对 34 fixtures、独立 Node 重放上述抽检，并重点复核 B1 的最小反例、B3 的真实 outPath note、B4 的引用语义/或 divergence、B5 的 divergence 登记、B6 的畸形尾字节、B8 的互斥文案、B9 的流式/内存方案或豁免签字。

---

## 5. 本次未做/限制

- 未跑任何真实回测/虚拟实验/DB 查询；全部零 DB 零网络。
- 未使用并行会话未提交的 `richer-fa`/`richer-strategy` 改动；仅核对 `b8410a78` 内容。
- 真实样本测试依赖本机 `data/tick-cache/...`（已存在并实际运行）；干净仓库无样本时会静默跳过（N11）。
- `cargo test --workspace --offline` 在隔离快照运行（当时未放样本；随后在补齐样本的快照上重跑 `-p richer-backtest` 全量 60 通过）。

---

## 6. v2 修复复验与最终结论（commit `b9c53255`）

- 复验人：rm-qa（独立复验）
- 复验日期：2026-12-24
- 复验对象：`b9c53255`（研发修复 `46cae129` + fixtures 更新 `b9c53255`；含 B1–B9 修复、34 fixtures `--self-check` 一致）
- 规格：同一 v2.1 `tick-cache-writebuffer-stats.md`，sha256 `663febc26694811986d71ff23180308183c043e73ea72188c98c44534b98b0ad`（未变更）
- 隔离方式：`git archive b9c53255 rust src config scripts test package.json docs` 解压至 `/tmp/qa-m2-fix`；补齐本机真实缓存样本 `data/tick-cache/backtest/case-b052ea7e-.../flap.{jsonl.gz,meta.json}` 与 `node_modules` 软链；未取用并行会话未提交的 `richer-fa`/`richer-analysis` 中间态。
- 纪律：仅追加本报告；未修改代码 / spec / fixtures；未 commit。独立探针/临时脚本均在 `/tmp`。

### 6.1 最终结论

**结论：PASS（M2 第一批 B1–B9 修复复验通过，可关闭本批 QA blocking；无新增 blocking）**。前文 §0–§5 为 `b8410a78` 初验记录，保留作历史；本节的复验证据与结论为最终结论。

- **B1–B9 全部闭合**：原 9 个 blocking 反例均已按 spec/JS 语义修复并有独立证据（见 6.2/6.3）。
- **fixtures 与测试**：`richer-backtest` 71 passed / 0 failed / 2 ignored（仅 `m2_perf` 手工基准）/ 0 warning；workspace 476 passed / 0 failed（仅其它 crate 4 处历史 `unused dependency richer-core` manifest warning，共 8 行；`richer-backtest` 0 warning）；独立复录 34/34 一致、6 个 fixture 文件与仓内逐字节相同。
- **独立 Node/Rust 对拍**：不依赖研发 parity 测试的独立 Node 重放全部 0 diff；独立新增 Rust 探针 `tests/qa_v2.rs`（仅存在于 `/tmp` 快照）8/8 PASS；大窗口/流式内存与性能满足目标（27k 行冻结装载约 0.18–0.25s、孤立 RSS 约 38–44MB；270k 行约 2.58s、RSS 219MB）。
- **残余非阻塞项**见 6.4（均在单成员/真实 runner/正常数据形状之外，不影响本批验收；建议后续清理/登记）。
- **验收范围不变**：本批仍是 M2-T2/T7 纯逻辑 + 接缝 + HR/R1/R2 提前实现；R3–R5 runner 进程编排、BacktestEngine T1–T9、`ENGINE=rust` 入口、`tmp-round-pnl` CLI、`richer-web` 路由仍未完成，**不能据此宣称端到端回测可切换 Rust**。

### 6.2 Blocking 闭合逐项证据（B1–B9）

| 项 | 复验结论 | 独立证据（`b9c53255`） |
|---|---|---|
| **B1** JSON 健壮性 | **闭合** | 独立 Rust 探针原反例：`"\u你你"`/`"\ud800\u你你"`/`"\u+123"`/`"\u12"`/原始控制字符均 `Err`；100k `[` 与 20k 嵌套对象返回 depth 错误不栈溢出；20,000 随机畸形串 fuzz 0 panic；512/513 层深度边界正确；合法 `\u4e2d`、重复键、数字序列化保持。实现为 `hex4` 原始字节严格 4 hex + `MAX_JSON_DEPTH=512` + 字节扫描避免非 char-boundary 切片。 |
| **B2** lone surrogate | **闭合（登记）** | `divergence.json` 已登记 `DIV-M2-001`（accepted-lead，2026-12-24 M2 first-batch QA B2）；`js_json.rs` 显式常量 `DIV_M2_001_LONE_SURROGATE_REPLACEMENT='\u{FFFD}'` 与注释；独立探针验证 lone high/low→U+FFFD、合法代理对 `\ud83d\ude00`→😀、`slice_utf16` 半截代理→U+FFFD，未改写 fixture oracle。 |
| **B3** task_result 真实 outPath | **闭合** | `TaskResultInput` 增 `tag`/`out_path`（默认 `logs/run-parallel-<tag>-<id>.out`），退出码 note 按 `WT`（logsDir 父目录）`path.relative` 语义；fixture `bt.runner.task_result_parse` 重录两条真实路径 note（`logs/run-parallel-tag-exp5.out`、`__TMP__/wt/logs/run-parallel-tag-exp6.out`），实际 JS runner 抽取重放 8/8 case 一致（0 diff）；独立 JS runner oracle 6 个新 case：5 个逐字段一致（含 TAG、非零退出码、超时+空 signal→`signal:?`、最新日志选择），另 1 个显式 outPath 在 WT 外为已知残余（6.4）。 |
| **B4** TC-OQ-3 真实引用共享 | **闭合** | `state.rs` pending 结果改 `Result<Arc<FetchOutcome>, TickCacheError>`，owner/waiter 返回同一 `Arc`；独立探针双线程（owner 阻塞在 fetch、waiter 进 pending）断言 `fetch` 仅 1 次、`Arc::ptr_eq(&r1,&r2)=true`、`std::ptr::eq(&r1.rows,&r2.rows)=true`、`strong_count>=2`；研发 parity 测试也已改为真实 `Arc::ptr_eq` + `rows` 指针比较。 |
| **B5** divergence / ST-OQ 治理 | **闭合** | `divergence.json` 已登记 `DIV-M2-002`（get_trades 确定序 `(created_at,id)` vs JS 缺 id tie，accepted-lead）、`DIV-M2-003`（round-pnl signals 补 id，accepted-lead，对应 ST-OQ-9）；ST-OQ-9 需求已落入修复/登记。ST-OQ-10：M1 jsnum 已有 QA PASS 报告（`qa-m1-core-leaves-verification.md`、`qa-m1-T4b-verification.md`），本批 34 fixtures、独立 Node 重放与 Rust 数值/分页探针均以 `richer-core::jsnum` 语义 0 diff；仓库内尚无单独 M2 Lead 签字行，建议 Gate 台账补一行确认（非代码 blocking）。 |
| **B6** gzip 尾字节/坏流 | **闭合** | 新 `GzipReader` 流式 inflate + 严格 8 字节 trailer CRC32/ISIZE 校验：原 900 组「trailer 前插零」逐组对真实 Node 结果：Node 接受 30 / 拒绝 870，Rust 接受 30 / 拒绝 870，结果与 payload **diff=0**（30 组为 Node 也接受的空 payload 零填充退化形状，非旧版 48）。另 45 组 saved Node 样本按真实 Node 结果 0 diff；50 组新 Node gzip（level 0/1/6/9、stored/fixed/dynamic、0B~1MB、随机/重复/混合）Rust 全部解压字节一致；Rust 写出的 52 组（含 300KB/1MB 流式、非均匀写入、drain 阈值）经 Node `gunzipSync` 全部字节一致；截断前缀全拒、2000 次 bitflip fuzz 0 panic；真实样本 16,264,477B / sha256 `63ce94…caef` 一致。残余 post-trailer/多成员见 6.4。 |
| **B7** Hourly 日志与 404 | **闭合** | `HourlyStatsService` 注入 `&dyn Logger`：dirty 窗口 WARN `时间窗不可用（start=... end=...），返回空序列`、源实验 30 页截断 WARN（tag 为 `tokenUniverseId`）`experiment_tokens 超过 30000 行保护上限，截断统计`、单平台毕业失败 ERROR `毕业事件拉取失败（platform=...）: ...`、meta 失败 `HourlyServiceError{status:404}`。独立 Rust 探针逐项断言日志级别/实验 id/tag/全文与 404；独立 Node 加载真实 `ExperimentHourlyStatsService` 重放 14/14 case，`out/calls/timerDelays/logs/status` 与更新后 fixture **0 diff**；fixture 已为全部 case 补 `logs`、metadata error 补 `status:404`（原 14 case 结果值不变）。 |
| **B8** 构造期 frozen+forceRefresh 互斥 | **闭合** | `load_wss_ticks` 入口按 JS 构造器顺序先 `frozen && !cache_enabled` 再 `frozen && force_refresh_cache`，返回构造期文案；独立 Rust 探针覆盖 config/env frozen 组合 4 例（含 cacheEnabled 优先、未命中构造互斥时走 frozen 不可用且不触 DB），全部通过；fixture `bt.tick_cache.engine_load` 新增 `constructor_mutex_frozen_and_forceRefresh` case（实际 JS 构造器守卫源码抽取生成，期望文案 `backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）`），Rust parity 通过。 |
| **B9** 大窗口流式/内存 | **闭合** | `GzipWriter` 256KB 输入分块 + `DRAIN_THRESHOLD_BYTES=4MB` 暂存刷写 + 固定 32K LZ ring；`GzipReader` 32K history ring + 增量 CRC/ISIZE；`store::write_sorted` 流式写、`stream_read` 64KB chunk 流式读；`engine_load` 预解码 `ChainSortKey` 一次排序并改 typed `ReplayTick`（消除 O(N log N) 重解析）。release 实测：27k 行 write/streamRead/frozenLoad ≈ 109–146ms / 86–114ms / 178–248ms（多次波动；原为 ~2.0s），孤立 RSS 37.6–44.1MB；270k 行 3.14s / 1.78s / 2.58s，最大 RSS 218.9MB；16MB gzip 编/解 ≈ 62–94ms / 51–97ms，孤立 RSS 49.6MB；真实样本 26,992 行 `stream_read` 重建 payload 逐字节一致，`write_sorted` 产物 4,524,773B 被 Node `gunzipSync` 解出同一 payload 且 meta `gzipBytes`=实际文件大小。 |

### 6.3 独立验证证据表（v2）

| 项目 | 命令/方法 | 结果 |
|---|---|---|
| 隔离快照与 spec | `git archive b9c53255 ...` 到 `/tmp/qa-m2-fix`；sha256 spec | 快照只含目标提交；spec sha `663febc2…b0ad` 未变 |
| `cargo test -p richer-backtest --offline` | 隔离快照 | **71 passed / 0 failed / 2 ignored（perf）/ 0 warning**（14 parity + 4 hourly + 4 parallel + 11 qa_fixes + 9 stats + 13 tick_cache + 5 units + 11 write_buffer） |
| `cargo test --workspace --offline` | 隔离快照 | **476 passed / 0 failed**；仅其它 crate 8 行 manifest warning（4 处 `unused dependency richer-core`）；`richer-backtest` 0 warning |
| JS oracle 重录 | `node scripts/rust-parity/record-m2-cache-stats-fixtures.cjs --out /tmp/qa-m2-fix-fixtures --self-check` 及 `cmp` | **34/34 一致**；`index.json`、`tick_cache.json`、`write_buffer.json`、`stats.json`、`hourly_stats.json`、`scope_planner.json` 与仓内 **逐字节相同** |
| fixtures 变更审计 | 解码对比 `b8410a78` vs `b9c53255` | 仅 3 个 fixture 变更 + index：`engine_load` 新增 B8 case（旧 case 不变）；`hourly_stats.orchestration` 仅新增 `logs`/error `status`；`task_result_parse` 仅两条 note 改真实 run-parallel TAG 路径；`stats`/`write_buffer` 未改 |
| fixtures 完整性（独立 Node） | `/tmp/qa-verify-fixtures-v2.cjs` | **277 项 ok / 0 fail**；index sha/bytes、fixtureCount、34 unique、specSha、`validateEncoded`、artifact sha/bytes/payload sha、sidecar hash 文件名/紧凑文本/键序/frozen 零查询全部通过（故意 corrupt 的 sidecar 负例按预期跳过内容解析） |
| 独立 Node fixture 重放 | `/tmp/qa-replay*-v2.cjs`、`/tmp/qa-hourly-independent-v2.cjs` | stats/FIFO/round/from_returns/log 模板/get_trades paging、hourly pure、scope_planner、write_buffer 全场景、tick_cache synthetic MISS/STALE/FROZEN、concurrent dedup、task_result/sidecar：**全部 exit 0 / 0 diff**；hourly 实际 JS service 14/14（含 logs/status）0 diff |
| 独立 Rust 探针 | `/tmp/qa-m2-fix/rust/crates/richer-backtest/tests/qa_v2.rs`（仅快照内） | **8/8 passed**：B1 原反例+20k fuzz、B2 DIV、B3 JS runner oracle、B4 真实 Arc/rows、B6 900 组+45/50 组+52 输出+截断/fuzz+真实样本写、B7 日志/status、B8 互斥 4 变体、B9 真实样本读写/阈值刷写 |
| 真实样本互操作（Node） | `/tmp/qa-verify-rust-outputs-v2.cjs` | Rust 写出的 52 个 gzip（含 300KB/1MB 流式、非均匀写）Node 解压 payload 全部逐字节一致；真实样本重写文件 4,524,773B，Node 解压 16,264,477B / sha `63ce94…caef` / 26,992 行 / 首尾 id 正确 / meta `gzipBytes` 一致 |
| release 性能/内存 | 直接运行 `m2_perf` release 二进制 + `/usr/bin/time -l` | 27k 行：≈0.18–0.25s frozenLoad、孤立 RSS 37.6–44.1MB；270k 行：frozenLoad 2.58s、写 3.14s、读 1.78s、最大 RSS 218.9MB；16MB gzip：编 62–94ms / 解 51–97ms、孤立 RSS 49.6MB |

### 6.4 非阻塞残余（建议后续处理，不阻断本批）

1. **gzip post-trailer / 多成员边角（B6 残余）**：新 `GzipReader` 在读完首个成员 trailer 后忽略其后所有字节。实测末尾追加非零 `junk` 时 Rust 返回 Ok，而 Node `gunzipSync` 抛 `incorrect header check`（追加全零 Node 接受，与 Rust 同）；拼接两个 gzip 成员时 Rust 只回第一成员（示例 11B），Node 返回拼接 payload（15B）。spec 容器定义为单 RFC1952 member，生产缓存由本实现/Node 单成员写出，且 `meta.gzipBytes` 在解压前校验文件大小，故不影响生产；但代码注释「bytes after trailer are ignored like Node zlib.gunzipSync」不准确，建议要么严格做到 trailer 后仅允许零填充/报错，要么在 divergence/spec 明确「单 member，忽略尾随字节」。另 `GzipReader::read_chunk(&mut [])` 返回 0（文档称 0=EOF 且已校验 trailer），空切片调用并未推进校验；`store` 始终传 64KB 非空缓冲，无实际影响，建议空切片改为 Err 或文档说明。
2. **B3 显式 `out_path` 在 WT 外的 note 相对路径**：JS `path.relative(WT, outPath)` 给 `../other/custom.out`，Rust 当 `out_path` 不以 logsDir 父目录前缀开头时回落绝对路径。真实 runner 的 outPath 恒为 `LOG_DIR/run-parallel-<TAG>-<id>.out`，不会走到；仅测试/外部注入显式路径时可见。
3. **TaskResult 日志目录无斜杠/尾斜杠规范化**：实现会 `trim_end_matches('/')`；真实 runner `LOG_DIR` 无尾斜杠，属 safe normalization。
4. **`engine_load` 内存/并发残余**：`outcome.rows.clone()` 在 token 过滤前无条件克隆一份 rows（即使 `tokenAddressFilter=None`），大窗口增加峰值内存；平台装载仍倒序串行且 sidecar 二分/平台串行（原 N1/N10），`LOAD_POOL_CONCURRENCY` 常量仍未使用；建议后续用 `Arc<[TickRow]>` 切片过滤并补并发。`engine_load` 字段缺失边角（原 N7：price_bnb 缺失 0 vs NaN、truthy 非字符串强转、platform 倒序）仍保留，正常 DB 行不受影响。
5. **`MAX_JSON_DEPTH=512` 与 Node 的深嵌套接受上限不同**：512 层以上合法 JSON 会被拒（避免栈溢出）；正常缓存/sidecar 结构远低于该深度。建议记 spec 实现限制。
6. **parity 测试残留旧 oracle 修补分支**：`m2_fixtures_parity.rs` 仍保留 QA-B3 旧 fixture 的 `legacy_outpath_patches` 分支；新 fixture 实测 `legacy_outpath_patches=0`，不会改写，但建议删除死分支避免以后旧 fixture 静默放行。
7. **原 N 系列其余项未变**：N2 `write_disabled` 边角、N3 WriteBuffer 重试毫秒取整/phase2 串行/3 路并发 FIFO、N4 `time_iso` 非 ISO 边角、N5 Hourly 纯函数边角、N6 Stats 非字符串地址、N8 已修 `signal:?` 与 logs_dir 尾斜杠（split surrogate 归 DIV-M2-001）、N9 tick_source 边角、N11 真实样本缺失时测试仍静默跳过（建议改 ignore/显式注入）、N12 错误内层消息、N13 sidecar 边角。均非本批 blocking。
8. **ST-OQ-10 记录形式**：M1 jsnum QA PASS 已满足语义前置，本次复验已据此确认；建议 Lead 在 Gate 台账补一行书面确认引用。
9. **Hourly 路由/服务范围**：仍无 HTTP 路由与 refresh 解析（spec 映射 `richer-web` M6），`HourlyServiceError.status` 已可供后续路由 404/500 映射；本批仅验收服务层。

### 6.5 复验限制

- 仍全部零 DB/零网络、未跑真实回测/虚拟实验；性能数据为本机 release 合成基准与真实样本重写，非 182 大窗口全链路。
- 复验未修改仓库任何代码/spec/fixture；新增的 `qa_v2.rs`、Node 脚本和产物均在 `/tmp`，不进入提交。
- 并行会话的 `richer-fa`/`richer-analysis` 工作区改动未纳入；隔离快照严格取自 `b9c53255`（含其 `richer-backtest` 与 fixtures）。
