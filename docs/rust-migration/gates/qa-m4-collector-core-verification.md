# M4 collector-core 实现 QA 验证报告

- 验证对象：`1fd8dc67`（`feat(rust-collector): M4 collector-core implementation (165/165 fixtures)`）
- 对照规格：`docs/rust-migration/specs/richer-collector/collector-core.md` r2（specSha256 `3a16e2b37444834d554c107ac964ec94ea0792c5126d73703f07559b753b4f6d`）
- fixtures：`03190d09`（15 文件 / 165 fixtures / 1960 ops / 479 唯一 expectId / 1 jsOnly）
- 验证方式：纯隔离快照 + 独立 JS/Rust 探针 + 源码审查；未改代码 / spec / fixtures，未 commit
- **初验结论（`1fd8dc67`）：FAIL**（主链 fixture 回放 165/165 全绿、workspace 全绿、recorder 自检字节一致；但存在 8 项 blocking（B1–B8，B8 与 B2 同根），涵盖生产 panic、毕业换算语义、WSS 通道挂载、双 collector 共享 resolver 路由、重试时钟缺失、CLI 生产路径不可用、M4-T2S 未交付、异步 deferred 状态机不完整）
- **复验 2 结论（`51c1c5e4`）：PASS**（B1–B8 全部闭合；独立 JS/Rust 探针、CLI 二进制真实输出、supabase API、fixtures 167/167 与 workspace 均通过；非阻塞遗留见 §10.8。§1–§9 为初验留档）

---

## 1. 结论摘要

| 验收项 | 结论 | 摘要 |
|---|---|---|
| `cargo test -p richer-collector --offline` | PASS（测试面） | 72 个测试函数 + 165/165 fixture scenarios 全绿；warnings 未清零（lib 6 + tests 12） |
| `cargo test --workspace --offline` | PASS | 其余 crate 全绿，未发现回归 |
| recorder `--self-check` 字节一致 | PASS | 165/165 replay 一致，15 文件 + index 字节不变，无路径泄漏 |
| 生产源码禁用项扫描 | PASS | 生产 src 内 `unwrap/expect/panic!/unreachable!/todo!/unimplemented!/SystemTime/Date.now/.round()/unsafe` 均 0 命中 |
| 生产依赖与隔离 | PASS（附注） | 生产仅 `richer-core/serde/serde_json/indexmap`，无 async/网络；dev-dep `richer-fa` 无环但偏离 spec §13.1 建议 |
| 直连 7 红线 / gang fail-fast / 范围边界 | PASS | 红线接口与 fake-host 契约在位；gang 显式 fail-fast；engine 接线属 M5；external watcher 另档未越界 |
| 核心语义与生产可用性 | **FAIL** | 见 §5 blocking B1–B8；165 fixture 全绿主要由 harness 补偿、桩和重实现支撑，不能证明生产路径等价 |
| 验收清单 §13.5 完整交付 | **FAIL** | M4-T2S 未交付；大 fixtures 未录制登记；fixture schema/op 集偏离 §13.3；ledger 仍 pending |

> 判定说明：这不是“fixture 回放失败”型 FAIL，而是“测试面全绿但实现仍有规格级缺陷与交付缺口”型 FAIL。下列 blocking 均给出最小反例、JS 期望、Rust 实际和 spec 依据。

---

## 2. 基线与验证环境

| 项 | 值 / 证据 |
|---|---|
| 提交 | `1fd8dc67`（HEAD 时点） |
| 基线 tag | `rust-migration-base-20261224^{}` = `093732b360a3301b47c136114567afcf3b8284df` |
| 目标文件相对基线差异 | `git diff 093732b3 1fd8dc67 --` 目标 JS / config / CLI / launch-price 为空 |
| specSha | 实际 `3a16e2b3…b4f6d`，与 fixture index / 报告声明一致 |
| sourceSha256 | 9 个目标源文件 hash 全部匹配 index |
| fixture 15 文件 hash | 逐文件 bytes/sha256 全部匹配 index |
| fixture 统计 | 15 文件 / 165 fixtures / 1960 ops / 479 唯一 expectId / 1 jsOnly / 3,700,690 bytes；实际断言 ops（带 expectId）592（expectId 跨场景复用），setup ops 1368 |
| 路径泄漏扫描 | fixture 与 index 无 `/Users`、`/private/tmp`、`/tmp/`、`file://`；index 仅说明文字含 “Desktop” |
| 隔离快照 | `/tmp/qa-m4-collector-snap`（`git archive 1fd8dc67`，pristine） |
| 独立 JS 探针 | `/tmp/qa-m4-js-probes/probes.cjs`、`probes2.cjs`（Node v23.4.0，`NODE_PATH=/private/tmp/rec-work/node_modules`） |
| 独立 Rust 探针 | `/tmp/qa-m4-instrumented/rust/crates/richer-collector/tests/qa_probes.rs`（拷贝快照内插桩，未改原快照） |
| 构建 target / 日志 | `/tmp/qa-m4-target`；`/tmp/qa-m4-build.log`、`/tmp/qa-m4-test.log`、`/tmp/qa-m4-ws-test2.log`、`/tmp/qa-m4-recorder.log`、`/tmp/qa-m4-probes.log` |
| 构建限制 | `CARGO_BUILD_JOBS=2`；所有编译/测试只在 `/tmp` 快照，不读 Desktop dataless、不触碰工作树代码 |
| 工作树说明 | 工作树存在并行会话改动（`richer-collector/src/lib.rs` 修改、`external_market/` 等未跟踪文件）；不属于 `1fd8dc67`，本次未触碰；本次唯一新增文件为本报告，无 commit |

---

## 3. 测试执行结果

### 3.1 `cargo test -p richer-collector --offline`

全绿，0 failed：

| binary | 数量 | 结果 |
|---|---|---|
| lib / bin unit | 0 | ok |
| `cli_units` | 2 | ok |
| `collector_fixture_replay`（legacy 自测） | 4 | ok（注意：该 binary 实际跳过所有 `fixtures[]`，见 §6） |
| `collector_units` | 19 | ok |
| `core_units` | 9 | ok |
| `m4_collector_fixture_replay` | 2 | ok（内含 165 scenarios） |
| `sender_resolver_units` | 9 | ok |
| `spec_gaps_units` | 18 | ok |
| `writer_backfill_units` | 9 | ok |
| doctests | 0 | ok |

warnings 统计：lib 6（`collector.rs:2320` unused_mut；`collector.rs:274/298/303` dead enum/variant；`sender_resolver.rs:1635/1640` dead enum），测试 12（`m4_collector_fixture_replay` 9：unused import/unreachable pattern/unused var；`collector_units` 2；`sender_resolver_units` 1）。未达到“0 warning”。

### 3.2 `cargo test --workspace --offline`

全绿：`richer-core`、`richer-fa`、`richer-analysis`、`richer-backtest`、`richer-strategy`、`richer-engine`、`richer-web`、`richer-cli`、`richer-supabase`、`richer-collector` 均无失败；`richer-supabase` 仅运行 4 个 M0 skeleton 单测。

### 3.3 Recorder `--self-check`

命令（快照内，依赖来自 `/private/tmp/rec-work/node_modules`）：

```bash
node scripts/rust-parity/record-m4-collector-fixtures.cjs --self-check --out /tmp/qa-m4-regen
```

结果：

- 165/165 fixtures replay 与已录 oracle 一致；
- 15 文件 + `index.json` 与 committed 版本逐字节 `cmp` 一致；
- 日志终态：“自检通过：全部 replay 一致 + 字节不变 + 元数据/无路径泄漏”；
- 自检中 recorder 做两遍重放并比对字节，元数据 baseline/specSha/Node 版本齐全。

### 3.4 生产依赖 / 禁用项 / 隔离

| 检查 | 结果 |
|---|---|
| `richer-collector/Cargo.toml` 生产依赖 | 仅 `richer-core`、`serde`、`serde_json`（`preserve_order`）、`indexmap`；无 async/网络/EVM 依赖，符合 O-15 纯逻辑零新依赖 |
| dev-dependency | `richer-fa = { path = "../richer-fa" }`；`richer-fa` 仅依赖 core 三件，无环、生产隔离未被污染；但 spec §13.1 写“测试 dev-deps 仅 `serde_json`/`richer-core`；集成测试如需真 FA 放 `richer-cli/tests` 或独立测试 crate”，属流程/边界偏离（非核心语义 blocking） |
| 生产禁用 token | `unwrap(`/`expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`Date.now`/`.round()`/`unsafe` 扫描均 0 命中 |
| 生产 TODO/FIXME stub | 未发现 TODO/FIXME 占位；但 CLI bin 为显式 exit 1 占位（见 B6） |
| gang fail-fast | `resolve_collector_platforms` / `reject_gang_platform` / `from_platform_name` 对 gang 显式 `Err`，不回落 FM/FL；`collector_units` 有断言覆盖 |
| 越界实现 | 未实现 engine 真实接线（属 M5）、未实现 external watcher（另档 spec）、未接 GMGN 服务；范围正确 |

---

## 4. 逐域证据表

### 4.1 解码 / stats / router-events

| 检查 | 结果 | 证据 |
|---|---|---|
| FM 5 事件 + FL 5 事件 topic0 与 `ethers.id` 等值 | PASS | `topic0.rs` 常量与独立 JS 探针输出一致（如 TokenCreate `0x396d5e90…cad20`、TokenCreated `0x504e7f36…99603`）；fixture 锁定 |
| ABI 解码 address lower / formatEther / uint256 字段 | PASS | `event_decode.rs` / fixture e2e FM/FL 逐字段对齐 |
| 畸形 data 的 stats 计数顺序（TokenCreate 先计、Purchase/Sale decode 后计、LiquidityAdded decode 后计、TradeStop 先计） | PASS | fixture `e2e_*` 与 `collector_units` 覆盖 B3 顺序 |
| router 6 源 / 7 topic0 / 槽位表 / 5994 哨兵 / 大小写 | PASS | `router_events.rs` 与 fixture `collector-router-events.json` 对齐；独立 JS 探针验证 topic 常量 |
| 畸形 `topics:[null]/[123]` throw、`[valid,null]` / 未知地址 null | PASS | `RouterDecodeError::TypeError` 文案与 JS 对照；fixture `re_extract_throw_topics_*` |
| **非 ASCII 畸形 data（UTF-8 字节切片）** | **FAIL（B1）** | Rust `router_events.rs:128-137`、`is_address_shaped_word` 字节切片可 panic；JS 返回 null |
| collector 对 router throw 的 catch：`stats.decodeFailed++`、不增 `routerEventUsers`、不破坏订阅、日志无 `TypeError` 前缀 | PASS | fixture `re_collector_router_malformed_catch`；与 JS 源码逐字一致 |
| 行环乱序 push `(5,2,'z'),(5,1,'a'),(4,9,'b')` → `['b','a','z']`、3500 满帽 3300、partial、清扫 59/61min | PASS（功能） | fixture + 独立 JS 探针 `ring_order=["b","a","z"]`；注意 Rust 行环按值语义，harness 用 tx_hash 集合伪造“同引用”，见 §6 |

### 4.2 汇率 / 缓存 / TTL

| 检查 | 结果 | 证据 |
|---|---|---|
| V2 正常/无池/零储备/dust ±1 wei/token0 双向/decimals 6/18 | PASS | `quote_rate.rs` + `collector-quote-math.json`；dust 边界与 JS 一致 |
| V3 四 fee 档、liq=0 过滤、最深池、token0 双向、sqrtP 边界 | PASS | 纯数学对齐；独立探针 `p0BnbFromMaxRaising` 数值与 spec §11.1 一致 |
| FM 多跳；FL 无多跳且 `bnbUsd<=0` 直接 null；FM `bnbUsd<=0` 继续源④ | PASS | 逐源顺序与 JS 对照 |
| WBNB 大小写敏感 quirk（混合大小写常量为死分支） | PASS | 按 Q3 `accepted-replicate` 逐字复刻；fixture 锁定 |
| Q21 全零结构 `_tokenQuote` 缓存 `0x0` 且 `_getTokenQuote` 命中不建合约 | PASS | fixture `collector-quote-math` 锁定 |
| TTL / SWR / staleMax / 负缓存 / inflight 保序 | PASS（同步路径） | `quote_rate.rs` 决策表与 JS 一致；但 pending 期间的 `get_quote_conversion` 语义错误见 B2 |
| **待决 quote 期间毕业事件** | **FAIL（B2）** | FM LiquidityAdded / FL LaunchedToDEX 在 pending 时立即得到 `None`，回调 `fundsBnb=null` + `quoteRateUnavailable++`；JS await 后换算成功 |
| FM `_getTokenQuote` 4 次尝试 / 3×1000ms 退避 | 部分 FAIL（B5） | 重试次数与统计一致；但无 sleep/clock 推进，生产不等待 1000ms |
| FL QuoteSet 分块 500ms 退避 / 失败重试 30s→…→300s | 部分 FAIL（B5） | 定时器链有；分块间 500ms `sleep` 被跳过（注释明示 sync core skips real sleep） |

### 4.3 WS 协议 / 仲裁 / 心跳 / 重连 / LAT-4

| 检查 | 结果 | 证据 |
|---|---|---|
| open 订阅 id=1/2/3，FM/FL 地址与 topic0 白名单，router 订阅条件 | PASS | `collector.rs:791-833` 与 §3.1 一致；fixture `collector-ws-transport.json` |
| **open 挂载 `resolver.attachWss(this._rpcRequest)`** | **FAIL（B3）** | `on_ws_open` 仅 `reset_wss_channel()`；探针 `resolver_wss_fn_attached=false` |
| subscription ack id≥100 仲裁、unknownTopic0 计数/映射 | PASS | fixture 覆盖；源码对齐 |
| ping 30s / heartbeat / reconnect 退避 2→60 / subId 清空 / backfill 只跑一次 / stop 清定时器 | PASS | fixture `ws_*` 与 `collector_units` 覆盖 |
| LAT-4 300ms pending fallback、缺 timestamp/NaN、非 OPEN 丢弃、cap 2000 丢最老、head 回填 | PASS | `spec_gaps_units` + fixture；源码按 §3.5 |
| `_rpcRequest` 8000ms timeout / error / not_open / stop reject | PASS（基础） | fixture 覆盖；`timer_trace` 未记录 RPC timeout 计时（非阻塞观测缺口） |

### 4.4 行环 / 水位 / tickBuffer

| 检查 | 结果 | 证据 |
|---|---|---|
| 行环 head300/tail3000/重叠/partial/TokenCreate 播种/重复 create 不重置/stop 清环 | PASS | fixture `collector-ring.json`；乱序排序由 JS 探针复核 |
| 水位 threshold=5 / reAlert=150、恢复恰一次、缺省 100000/600000、配置两层 500/2000、`??`/`||` 边界 | PASS（数值） | fixture `collector-watermark.json`；独立校验告警计数 |
| **watermark 回调抛错被吞** | **测试弱断言** | `FixtureHooksHandle.watermark_throws` 字段未被读取；生产 `hook` 调用无 catch；fixture 名为 `wm_callback_throw_swallowed` 但未实际驱动异常（见 §6） |
| 零 splice/shift/drop、upsert 23505/duplicate/数据错误二分/网络错 unshift 重试 | PASS | `collector.rs` 与 `writer_backfill_units`/fixture 覆盖；`pushFailures` 永不计数为观测缺口 |

### 4.5 FM / FL 事件与 FA 两阶段 / QuoteSet 盲期

| 检查 | 结果 | 证据 |
|---|---|---|
| FM 5 事件合法流程、BNB 盘 vs quote 盘、去重 `txHash-logIndex`、裁剪 200000 | PASS（同步） | fixture `collector-e2e-fourmeme.json`；注意 quote pending 毕业例外见 B2 |
| FL 5 事件合法流程、非 BNB 换算、毕业 `fundsBnb`/`fundsQuote`、`_feedWallet` 13 键无 quote_token | PASS（同步） | fixture `collector-e2e-flap.json`；pending 毕业见 B2 |
| FM `_feedWallet` 14 键含 quote_token；FA 两阶段 defer / wallet 段；`_feedFa` 不带 offers/funds 注入 | PASS | `collector.rs` + fixture + `core_units` |
| `price_outlier` 定值在入 buffer 前；`price_outlier` 回写；upsert ignoreDuplicates | PASS | 源码与 fixture 断言 |
| chainLate 水位、lastTickAt Math.max、holderTrend 事件环重建接口 | PASS（接口） | `collector.rs` 提供；完整 FA 语义由 richer-fa M1 验证 |
| FL QuoteSet 实时 apply、单调去重、零地址删除、预热+info 两层、回放 DB 加载、window 增量、失败退避、stop 丢弃 | PASS（同步） | fixture `collector-e2e-flap.json`；分块 500ms sleep 见 B5 |
| 盲期暂存白名单 T1–T9、pending cap 50000、flushed 计数、`stop` 未 settled 丢弃 | PASS（同步） | fixture `e2e_fl_blind_stash_whitelist*`；注意 fixture setup 中 `quote_rate_stub` 抛错被忽略（§6） |
| TokenCreate 回填：config normalize throw 全分支、plan、watermark、getLogs 3 次、getBlock 3 次、批内/DB 去重不按 platform、只 enqueue、不注册/不播种环 | PASS（逻辑）+ FAIL（时序 B5） | fixture `collector-backfill-core.json`、`writer_backfill_units`；无 sleep、block 查询串行（无 8 并发）、仅调用内部回调 |
| `new_backfill` / `new_backfill_plan` op 契约 | **缺失** | fixture harness 未提供这两个 §13.3 列出的 op（见 §6） |

### 4.6 SenderResolver

| 检查 | 结果 | 证据 |
|---|---|---|
| 六层链（EOA 快路 → router map → txFrom cache → WSS → block prefetch → single-row fallback → NULL 保行） | PASS（同步/显式推进） | `sender_resolver.rs` + fixture A1–A27 对应场景 |
| 路径计数不变量 A20、缓存 50000/100000 裁剪、负缓存、形状退化 failover、熔断、block cache trim | PASS | fixture `sr_*`、`sender_resolver_units` |
| WSS 单笔 join、overflow、error breaker、reconnect reset、late router hit then block join | PASS（fixture 驱动） | fixture `sr_wss_*`；生产 open 未 attach 见 B3；WSS deferred 由 harness bridge 驱动 |
| `waitTokenIdle` deadline/waiter/Snapshot 语义、`pendingFor`、Q12 seq 独立裁剪不对称 | PASS | fixture `sr_wait_idle_*`、`sr_seq_trim_q12_asymmetry`；源码对齐 |
| mixed-case router map miss quirk、logger `this` 绑定 | PASS | fixture 与源码锁 |
| `stop()` 幂等、清 waiter/timer/backlog、`_wssFn=null`、3s drain | 部分 FAIL（非阻塞/行为边界） | `SenderResolver::stop()` 不内建 3s 等待，由 harness 在 stop 前手动 `advance(3000)`；`pending_blocks` 未在 stop 清空；`pushFailures` 不计数 |
| **双 collector 共享 resolver 的 entry_id / 路由** | **FAIL（B4）** | 默认 `next_entry_id=1`；harness 调 `set_entry_id_namespace` 规避、再手工 `route_resolved`；生产 API 无默认命名空间与路由约定 |

### 4.7 WssEventWriter

| 检查 | 结果 | 证据 |
|---|---|---|
| 队头坏行不堵、flush 中 enqueue 不丢、失败入队、恢复、水位节流/回落/再告 | PASS | `wss_event_writer.rs` + `collector-wss-event-writer.json` + `writer_backfill_units` |
| start 前 enqueue 入队待 start flush；stop 后 enqueue 仍写/入队；stop 残余 kind 日志；幂等 | PASS | fixture `collector-wss-event-writer.json`；水位严格 `>` 与 JS 一致 |
| `getStats` 字段 | PASS | fixture 锁定 |
| 错误分支 / 23505 / duplicate / 网络错误 | PASS | `writer_backfill_units` 覆盖；retry 定时器可注入 Clock |

### 4.8 回填 CLI / 定时器 / 引擎契约 / 跨路径

| 检查 | 结果 | 证据 |
|---|---|---|
| CLI 参数解析：缺参/非整数/负/from>to/未知平台 → 中文错误 exit 1；`--platforms` 默认与排序 | PASS | `cli.rs:parse_args` + `cli_units` + fixture `cli_*` |
| **`backfill-token-creates` 二进制真实可用** | **FAIL（B6）** | `bin/backfill_token_creates.rs` 合法参数也打印“缺少传输适配器”并 exit 1 |
| `run_backfill_cli` 行为 | 部分 FAIL（B6） | 有注入式流程（backfill、100 批 insert、50 地址回读、dry outcome）；但不打印每行、`--dry` 将补录数、`WROTE … 回读 …`，错误格式与 JS 栈不符；fixture 的 `op_cli_run` 在 harness 内重新实现，不调用 production `run_backfill_cli` |
| timer_trace | PASS（基础） | 记录调度/触发；缺 RPC timeout 等部分 trace 点（非阻塞） |
| engine hooks / callbacks 双投 / `onBackfillTokenCreate` 只 enqueue / stop 顺序 fake host / `experiment_id` 恒 null / 无 `set_experiment_id` 调用 | PASS | fixture `collector-engine-hooks-fake.json`；符合 M4/M5 边界（真实 engine 接线 M5） |
| 两阶段四臂（FM/FL 14/13 键、outlier、pathDependent） | PASS（按 M1-T4b 三类） | fixture `fa-two-phase-reorder.json` + `m4_collector_fixture_replay` 用 richer-fa 跑四臂；`pathDependent` 键按同臂实录 |
| FA 契约 `_eprTickKey` / `noteGraduation` / `registerToken` / `setLaunchPriceBnb` / `state.quoteToken` | PASS（接口） | collector adapter 与 fake sink；FA 本体已在 M1 QA |
| 配置两层（default.json 500 / 空对象 2000、`??`/`||`、senderResolve 全键、BF 全键、minTickBnb 浅覆盖） | PASS | fixture `collector-config.json` + `core_units` |

### 4.9 独立探针结果（不依赖研发 harness）

| 探针 | 输入 | JS 结果 | Rust 结果 | 判定 |
|---|---|---|---|---|
| router 非 ASCII data | 已知 d36b 地址，topics 命中匿名 20ef，data=`0x` + 63×`a` + `é` + 10×`b` | 返回 `null`，不抛 | **panic** | FAIL B1 |
| `is_address_shaped_word` 非 ASCII | 64 字节含多字节字符的 word | 按字符处理返回 false | **panic** | FAIL B1 |
| FM pending quote 毕业 | 首笔 `getPair` 挂起期间发 LiquidityAdded，随后 release 汇率 0.5 | release 前 callback=0；release 后 callback=1、`fundsBnb=0.5`、`quoteRateUnavailable=0`、`quoteConverted=1` | callback 立即发生、`fundsBnb=null`、`quoteRateUnavailable=1`；release 后缓存 `0.5` 但 `first_fundsBnb=null` | FAIL B2 |
| FL pending quote 毕业 | LaunchedToDEX + 待决汇率 | release 前 callback=0；release 后 callback=1、`fundsBnb=4`、`fundsQuote=2` | 同 FM 路径立即 null | FAIL B2 |
| ws_open resolver attach | 新建 resolver 后调用 `on_ws_open(Some(&mut resolver))` | JS 调用 `attachWss(this._rpcRequest.bind(this))` | `wss_fn_attached=false`，冷却未重置 | FAIL B3 |
| FM `_getTokenQuote` 重试 | helper 永远返回 tokenManager=0x0 | helperCalls=4，sleeps `[1000,1000,1000]`，`quoteTokenNotVisible=4` | 4 次调用，但 0 sleep/无 clock 推进 | 部分 FAIL B5 |
| router topics 畸形 | `[null]` / `[123]` / `[]` | TypeError（前两者）/ null（空数组） | 依次 Err（TypeError 文案）/ Err / null | PASS |
| 行环乱序 | `(5,2,'z'),(5,1,'a'),(4,9,'b')` | `["b","a","z"]` | fixture/单测一致 | PASS |
| launched price | maxRaising=14.1e18, rate 1 / 0.01 | `4.496208e-9` / `4.4962080000000004e-11` | 与 richer-core launch_price 对齐 | PASS |

---

## 5. Blocking 清单

### B1. `router_events` 非 ASCII 畸形 data 触发 Rust panic（生产崩溃）

- **位置**：`rust/crates/richer-collector/src/router_events.rs:128-137`（`data_word_at`：`s.len() >= start + 64` 后直接 `&s[start..start + 64]`）；`is_address_shaped_word` 同类 `body[..24]` 字节切片。
- **最小反例**：已知源地址 `0xd36b6d646ac6e23672e9eedec558164c7f2d6deb`、topic0 `0x20ef…`（data kind，words `[0,3]`），`data = "0x" + "a".repeat(63) + "é" + "b".repeat(10)`。
- **JS 期望**（独立探针）：`extractRouterEventUsers(log) → null`（`_dataWordAt` 按 JS 字符长度 slice 出 64 字符，前 24 非零 → 形状门拒绝，不抛、不崩）。
- **Rust 实际**（独立探针 `probe_router_unicode_panics`）：`panicked=true`（`&s[2..66]` 切在 `é` UTF-8 中间）；`is_address_shaped_word("aa…é…")` 同样 panic。
- **spec 依据**：§8.2（data 形状门/畸形 data 返回 null；明确要求畸形 topics 不 panic，`RouterDecodeError` 映射；畸形 data 只应走形状门/null）；§13.5（事件解码与畸形 data 逐项对齐 JS）；生产 core 不允许 panic 崩溃。
- **修复方向**：所有 hex/word 切分按 ASCII hex 语义先校验或按 `char`/字节索引安全切片；非 hex 字符按 JS 字符串语义返回 null/形状门 false；补非 ASCII/截断 UTF-8 fixture + Rust 单测。

### B2. 待决 quote 汇率期间毕业事件被当作“不可得”，丢换算并错误计数

- **位置**：`collector.rs:2188-2214` `get_quote_conversion`——当 `pending_quote_rates` 已有同 quote 项时只 push `RefreshOnly` 并立即 `return None`；调用点 FM `LiquidityAdded`（约 `collector.rs:1556`）与 FL `LaunchedToDEX`（约 `collector.rs:1753`）直接使用该返回值决定 `fundsBnb` / `quoteRateUnavailable`。
- **JS 源码契约**：FM §4.5（`conv = await _getQuoteConversion(quote)`；成功 `fundsBnb *= rate`、`quoteConverted++`，失败才 `fundsBnb=null`、`quoteRateUnavailable++`）；FL §5.5 同构；§4.3/§5.7 说明 `_getQuoteConversion` 走 `_refreshQuoteRate` 的 inflight join，应等待同一 promise 完成后返回 rate。
- **最小反例**：首笔 quote 查询（getPair/helper）挂起时到达毕业 log，随后 release 汇率 0.5。
- **JS 结果**（独立探针 `probes.cjs`）：release 前 callback=0（await 挂起）；release 后 callback=1、`fundsBnb=0.5`、`quoteRateUnavailable=0`、`quoteConverted=1`；FL 同理 `fundsBnb=4`、`fundsQuote=2`。
- **Rust 实际**（独立探针 `probe_pending_quote_rate_blocks_graduation`）：回调立即产生且 `fundsBnb=null`、`quoteRateUnavailable=1`；release 后只把 `0.5` 写入缓存，不重新换算该毕业事件（`first_fundsBnb=None/Null`）。
- **附加 deferred 缺口**：`complete_quote_deferred`（`collector.rs:2454+`）在 token quote 分支只处理单级结果（V2 getPair / helper 单次），不处理 V3/multihop 后续挂起、helper 零结构重试/错误重试的续尝试；层 5 `_lookupTxFrom` 不支持 deferred；WSS deferred 仅由 harness bridge 驱动。当前 fixture 只覆盖单级 V2/helper 延迟，掩盖真实 async 状态机缺口。
- **spec 依据**：§4.3/§4.5/§5.5/§5.7；§13.1 Q18（per-log 异步 join 与输出序须同构 JS）；§13.5 两阶段/Quote/毕业事件验收。
- **修复方向**：为 `get_quote_conversion` 增加“可等待”语义（waiter 类别包含 Graduation，pending release 后调用毕业回调补发正确 `fundsBnb`/计数），或将毕业处理统一挂入 `pending_quote_rates` waiter 状态机；补齐 V3/multihop/重试 deferred 续跑；增加 pending 毕业回归 fixture 与独立探针断言。

### B3. `on_ws_open` 未把 collector `_rpcRequest` 绑定到 SenderResolver，生产 CD378 主路径失效

- **位置**：`collector.rs:791-833` `on_ws_open`；接收 `resolver: Option<&mut SenderResolver>`，但仅在 `attach_resolver` 时调用 `r.reset_wss_channel()`（816-826），未调用等价 `attach_wss`。
- **JS 契约**：§3.1 步骤 4：`if (_senderResolver && typeof attachWss==='function') _senderResolver.attachWss(this._rpcRequest.bind(this))`；§7.6：每次 open 重挂并清零冷却；both 双 collector last-writer-wins。
- **最小反例**：构造同 resolver 与 FM collector，调用 `on_ws_open(Some(&mut resolver))` 后检查 resolver 的 WSS 回调绑定。
- **JS 期望**：`wss_fn_attached=true`、`wssCooldownUntil=0`、Layer 3 可发单笔 `eth_getTransactionByHash`。
- **Rust 实际**（独立探针 `probe_ws_open_does_not_attach_wss_fn`）：`resolver_wss_fn_attached=false`，`cooldown_state=(0, 0.0)`（未 attach，Layer 3 天然跳过）。fixture 之所以通过，是 `m4_collector_fixture_replay.rs` 的 `op_ws_open` 手工安装 `BridgeWssFn`（约 4719-4749），不是生产 `on_ws_open` 行为。
- **spec 依据**：§3.1、§7.6、§13.3 `attachWss` 必测项、§13.5 SenderResolver 验收。
- **修复方向**：`Collector::on_ws_open` 将 collector 的 RPC 请求能力（或 `WsRpcFn` 适配器）传给 resolver 并调用 `attach_wss`；补单测直接走 production `on_ws_open` 断言绑定与冷却重置。

### B4. 双 collector 共享 SenderResolver 时 `entry_id` 默认冲突，路由逻辑只在测试 harness 中存在

- **位置**：`collector.rs:500` `next_entry_id: 1`；`collector.rs:2676-2681` 每 collector 各自从 1 递增并写 `pending_meta`；`collector.rs:2708-2723` `apply_resolved_rows` 只认本 collector 的 `pending_meta`，否则落入 `unmatched_resolved`；`set_entry_id_namespace`（`collector.rs:3760`）与 `PendingMeta` 路由均为测试/harness 辅助。
- **JS / spec 契约**：§1.4 步骤 6：both 双 collector 共享同一 resolver/writer 实例；§6.1/SR submit 按行推进；resolver 的 `resolved_out` 只有 `entry_id` 作为回填 key，必须能唯一映射回发起的 collector。
- **最小反例**：按 spec 构造 FM + FL 两个 collector 共享一个 resolver，各自先发一笔 tick（entry_id 都为 1）。resolver 产出两条 `entry_id=1` 的 resolved rows；FM/FL 的 `pending_meta` 都有 key=1，谁先 apply 都会消费错误行（或先消费全部同 id 导致另一行 unmatched）。
- **harness 规避**：`m4_collector_fixture_replay.rs:4655` 构造时对第 idx 个 collector 调 `collector.set_entry_id_namespace(idx+1)`；并在多处手工 `route_resolved()`（约 2647、2569…）把 `take_unmatched_resolved` 分发给其他 collector。
- **Rust 实际**：生产默认 namespace 无唯一性（两个 collector 都从 1 起），`set_entry_id_namespace` 虽为 `pub` 但不在 spec §1.4/§13.1 接口契约内且不是自动行为；collector 没有内建多 collector 路由约定。
- **spec 依据**：§1.4（both 共享 resolver/writer）、§6.1、§7.2、§13.5（双平台/fake host 组装）。
- **修复方向**：为共享 resolver 的 entry_id 设计确定性唯一命名空间（如 collector 构造/注册时分配 id 前缀或 resolver 返回 (collector_id, entry_id)），或在 M4/M5 接口中固定提供路由 host helper 并纳入 spec/fixture；补双 collector 同 id 冲突回归测试。

### B5. 重试退避与分块 sleep 在核心逻辑中缺失，fixture 由 harness/RPC 桩自行推进时钟掩盖

- **位置 / 证据**：
  - FM `token_quote_fetch_start`（`collector.rs:2027-2085`）：`retry_delay` 只用于日志字符串，重试循环无 sleep/clock 调度，4 次尝试同刻完成；
  - FL QuoteSet 分块：`collector.rs:3161` 注释“JS awaits 500ms between chunks; sync core skips real sleep”；
  - BF getLogs：`token_create_backfill.rs:351` 注释“JS sleeps 250 * attempt ms; sync core does not block (clock injected)”；getBlock `token_create_backfill.rs:429` 同类；且 blockNumbers 查询串行（JS 8 并发）；
  - harness 补偿：`m4_collector_fixture_replay.rs:4425` `stub_sleep_noop`；`ScriptedBackfillRpc`（约 7789/7846）在 mock RPC 内 `clock.advance(250/200 * attempt)` 自行推进时钟。
- **JS / spec 契约**：§4.3（`_getTokenQuote` 每次重试 `sleep(retryDelayMs=1000)`；独立探针确认 helperCalls=4、sleeps `[1000,1000,1000]`）；§5.6（QuoteSet 分块间 `setTimeout(500ms)`）；§10.4（getLogs 250/500ms、getBlock 200/400ms、blockNumbers concurrency 8）；§13.1 明确以 `Clock`/`Scheduler` trait 注入，纯逻辑也应由调度器表达延后。
- **实际影响**：不仅是观测时间——FM 创建块归档/quote 可见性重试、BF 同块 TokenCreate/首笔 trade 防竞态、QuoteSet 分块限流均依赖真实退避；同步同刻重试等于把生产防御退化为瞬间重试；fixture 期望时钟值由 mock 推进，不是 production core 产生。
- **spec 依据**：§4.3、§5.6、§10.4、§13.1、§13.5。
- **修复方向**：将重试/分块间等待表达为 Clock/Scheduler 可注入的 `sleep` 或 timer 状态机（同步纯逻辑下可用 scheduler 到期续跑），block 查询按 8 并发批次；移除 harness 的时钟补偿，使 fixture 的时间推进来自 production core。

### B6. `backfill-token-creates` CLI 生产路径不可用，production `run_backfill_cli` 未被 fixture 覆盖

- **位置**：`rust/crates/richer-collector/src/bin/backfill_token_creates.rs`（24 行）；`cli.rs:139-285` `run_backfill_cli`；`tests/m4_collector_fixture_replay.rs:8716+` `op_cli_run`。
- **实测**：
  - 任何合法参数运行 binary 都走 `Ok(parsed)` 分支打印“离线构建缺少 HTTP/DB 传输适配器…请使用 richer_collector::cli::run_backfill_cli 注入传输”并 `exit(1)`；用户无法按 spec §10.6 使用替代脚本。
  - `run_backfill_cli` 虽实现参数解析后的 backfill / 100 批 insert / 50 批回读，但没有打印 JS 契约要求的每行、`--dry` 将补录数、`WROTE N 条；回读 token_address 命中 M 行`，错误格式也不是 JS CLI 输出；`_env` 未使用。
  - fixture 的 `cli_run` 没有调用 production `run_backfill_cli`，而是在 `op_cli_run` 内重新实现了一套 CLI 编排/日志（直接使用 backfill、stdout 拼行、insert/readback）。因此 CLI fixture 通过不能证明 production CLI 行为。
- **O-15 边界说明**：O-15 允许“真实 adapter 实现前纯逻辑/fixture/规格零新依赖推进”，但 §13.1 S6 明确 M4-T6 包含 `backfill_token_creates` CLI 薄壳复用 BF，且 §10.6 要求 `--dry`/写/回读/输出契约；当前不仅是“缺网络 adapter”，注入式 production CLI 的输出与 fixture 覆盖也不完整。若 Lead 决定把真实 adapter/CLI 二进制整体推迟到后续切片，应显式登记范围豁免；否则按 §13.5 属 blocking。
- **修复方向**：`run_backfill_cli` 补齐 JS 输出与选项语义；`bin` 通过 O-15 允许的 adapter 层（精确锁版本 + QA 审阅）接真实 RPC/DB，或至少在 gate 明确二进制暂缓；fixture `cli_run` 改为调用 production `run_backfill_cli`。

### B7. `richer-supabase` M4-T2S 原语未交付

- **位置 / 现状**：`rust/crates/richer-supabase/src/lib.rs` 仅 133 行 M0 skeleton（`SupabaseConfig`、`Filter::{Eq,In}`、`page_ranges`、`range_header`、`headers`），无 `PostgrestClient`/`insert`/`upsert`/`select` 链/`DbClient` adapter/`DbError{code,message}` 四分支测试；`git log 093732b3..1fd8dc67 -- rust/crates/richer-supabase` 无提交。
- **spec 依据**：§13.1 切片表 `S2S`（M4-T2S 并行子任务，依赖 richer-core）、§13.2 六项原语与验收点（service key 优先、72s timeout、table endpoint、Prefer/on_conflict、select 链、`DbError` 逐字保留、`WriteRecorder`、23505/duplicate/数据错误/网络错误四分支）、§13.5 验收清单明确“`richer-supabase` 子任务单测全绿”。O-15 未豁免该纯逻辑原语。
- **说明**：M4-T2S 可能是独立并行交付而非 `1fd8dc67` 内容；但当前 gate 验收对象中它尚未合入，若 Lead 将其拆为单独验收项，应在门记录明确豁免并列出后续提交；否则本项 blocking。
- **修复方向**：合入 M4-T2S 原语与纯逻辑单测；`richer-collector` 的 `DbClient` trait/测试 fake 与 production adapter 对接。

### B8. 异步 deferred 状态机覆盖不足（与 B2 同根，建议合并修复）

- 已在 B2 中列证：`complete_quote_deferred` 只续跑单级 V2/helper 查询，不支持 V3/multihop/helper 零结构重试/错误重试的挂起；`_lookupTxFrom` 不支持 deferred；WSS deferred 由 harness 注入 `BridgeWssFn` 而非 core 状态机。
- **spec 依据**：§13.1 Q18（per-log 异步任务 + inflight join + 输出完成序同构 JS）、§13.3 `collector-quote-slow-then-next-log.json`、§13.5 异步/Quote/Backfill 验收。
- **修复方向 / 验收**：建立统一 deferred/续跑机制并至少覆盖 helper 重试、V2/V3/multihop 各挂起点、resolver WSS 与 block 预取；增加对应 fixture。若 Lead 明确 M4 只要求同步抽象 + 少量 deferred 演示，应将此条降级为待后续切片，但需先修 B2 的毕业语义。

---

## 6. 非阻塞遗留与测试质量风险

### 6.1 测试断言强度 / 空转

1. **setup op 抛错被静默忽略**：`run_m4_scenario` 对无 `expectId` 的 op 的 `Throw` 忽略（与 JS replay 同样忽略）。插桩发现 `e2e_fl_blind_stash_whitelist` op#3 `quote_rate_stub` 在 `new_collector` 前抛出 `Error: 当前场景没有 collector` 被吞掉。应让 setup 失败 fail，否则后续断言可能建立在未生效的桩上。
2. **`wm_callback_throw_swallowed` 空转**：`FixtureHooksHandle.watermark_throws` 字段从未读取；Rust 生产 hook 调用无 catch 语义（Rust 用 `Result` 或 panic 边界不同），fixture 实际未注入回调异常。要么补 Rust 可注入异常 hook，要么明确 JS 行为在 Rust 改为非异常契约并更新 fixture 名/断言。
3. **数值容差过宽**：`compare_encoded` 对所有 `Number` 用 rel/abs 1e-9，时间戳 1.76e12 容许 ±~1760ms；未区分整数。插桩严格整数比较后 165 仍全过（说明当前未掩盖实际差异），但后续防线弱；建议整数/时间戳精确比较，浮点单独容差。
4. **`extra_ok` 忽略 actual extra `wsInstances`/`opts`**：可能掩盖额外字段差异；建议列明允许 extra 的原因或在期望中显式保留。
5. **harness 重实现与生产脱节**：
   - `normalize_backfill_js`、resolver config raw helpers、`resolver_resolve_urls_value` 在 harness 重实现而没走 production 函数；
   - `op_cli_run` 自编排（见 B6）；
   - `ring refEqual` 用 `tx_hash` 集合伪造“同引用”（Rust 行环按值语义，本身可接受但应注明语义转换）；
   - `op_ws_open` 手工 bridge（见 B3）、`route_resolved`/namespace（见 B4）、`ScriptedBackfillRpc` 时钟补偿（见 B5）、`stub_sleep_noop`。
   - 这些使 fixture 全绿偏向“harness 契约”而非“production API 契约”。
6. **legacy `collector_fixture_replay.rs` 假通过**：遇到 `fixtures[]` 直接 `continue`，只跑 4 个 self-test；与 `m4_collector_fixture_replay.rs` 并存易让 CI 误以为同一套 fixture 被跑了两遍。建议删除/重定向或输出明确 skip 计数。

### 6.2 规格 / schema / 登记偏差（§13.3）

- 实际 fixture schema 为 `{fixtures:[{id,ops:[{op,expectId}],expect:{expectId:encoded}}],expectIds,jsOnlyExpectIds}`，使用 `$jsThrow`/`$jsNumber/$jsUndefined/$jsSet/$jsMap/$jsBigInt`；spec 写的是 `expect.projections/pathDependent/errors` 与“错误期望用 `expect.errors`（不依赖 `$jsThrow`）”。index 的 `encodingNote/gaps/rustHarness` 已文档化偏离，但 spec 未同步。
- 脚本文件名：实现为 `record-m4-collector-fixtures.cjs` / `m4-collector-harness.cjs`，spec §13.3 写 `record-collector-fixtures.cjs` / `collector-fixture-harness.cjs`。
- 缺失 op：`new_backfill`、`new_backfill_plan`（§13.3 列出的生命周期 op）；当前用直接 call/backfill 流程代替。
- `index.json totalExpectIds=479` 是唯一 expectId 数，实际带 expectId 的 op 为 592（跨场景复用 ID）；若作为验收统计应在 index/spec 说明口径。
- `largeFixtures: []`：§13.3 要求真实 FM/FL 大文件存 182 并登记 `{id,path182,sha256,bytes,baseline,recorder,note}`；当前未录未登记（受本地环境限制可后补，但 M4-T5 验收未闭合）。
- `docs/rust-migration/ledger.json` 中 `collector.wss` 仍为 `status: pending` / spec 未更新；`fixture-index.json` 未登记 collector 条目（只有独立 index）；交付台账状态与代码不一致。

### 6.3 语义边角（非阻塞但建议收敛）

- `types.rs::iso_from_ms` 非有限输入返回 `"Invalid Date"`，JS `new Date(NaN).toISOString()` 会 throw；若契约要求严格 throw 需对齐或登记 quirk。
- FM `handle_token_create` 当 blockNumber NaN 跳过 `token_create_block` 记录，JS 会存 NaN；影响后续归档查询语义（当前 fixture 未覆盖）。
- 同步 resolver 路径相对 JS microtask 的 `onTick`/回调顺序差异（fixture 逐臂实录覆盖当前场景；真实异步 adapter 需以 Q18 为准校准）。
- `pushFailures` 计数器未使用（恒 0）；`SenderResolver::stop()` 未内建 3s drain（测试 harness 代做）；`pending_blocks` 未在 stop 清理/超时有重入风险；`timer_trace` 未记录 RPC timeout。
- `richer-fa` 作为 dev-dep：无环且生产隔离正常，但违反 §13.1 dev-deps 建议；建议迁移到 `richer-cli/tests` 或独立测试 crate，避免后续依赖方向争议。
- warnings 18 条（lib 6 + tests 12）未清零；含 dead code/unused imports/unreachable pattern；虽不影响功能，建议 Gate 前清理。

### 6.4 验收边界判定

| 边界项 | 判定 |
|---|---|
| engine 真实接线（`_createCollectors`/stop 顺序/`_checkWssDownGuard`/`_wsPlatforms`/hooks/TxSeenSignal/TPA） | 属 M5，M4 仅接口 + fake host 测试；本提交未越界，合规 |
| external-market watcher | 另档 spec/r3；本提交未实现，合规（工作树有并行会话未跟踪文件，非本提交） |
| gang fail-fast | 已实现并有单测；gang 段 jsOnly 保留，合规 |
| O-15 依赖约束 | 纯逻辑生产零新依赖合规；真实网络 adapter 可后续引入，但 CLI 二进制不可用与 T2S 缺口须按 B6/B7 处理 |
| 182 大 fixtures 未录 | spec 允许存 182，但必须在 `fixture-index.json` 登记后才算 M4-T5 完成；当前未闭合 |
| fixture 独立性 | 15 文件独立、无外部绝对路径、无 key/私有 RPC URL；recorder 重放字节稳定；独立探针可复现关键数值；但见 §6.1 harness 重实现问题 |
| 旧断言改动（`fm_token_create_launch_price` 4 次重试、router malformed 日志无 TypeError 前缀） | 4 次重试由 JS 源码与独立探针 `helperCalls=4` 证明，符合 §4.3；router 日志无 TypeError 前缀与 JS catch 日志一致，符合 §8.2；两者改动有依据，非任意放宽 |

---

## 7. 复核建议（从 FAIL 到 PASS 的最小路径）

1. 修 B1（router 非 ASCII/字节安全切片）并补非 ASCII/截断 UTF-8 回归。
2. 修 B2/B8（毕业等待 pending quote 并补发换算；统一 deferred 续跑：helper 重试、V2/V3/multihop、resolver WSS/block），补 pending 毕业与多级 deferred fixture。
3. 修 B3（`on_ws_open` 真正 attach WSS）并让 fixture 走 production `on_ws_open`，去掉 harness 手工 `BridgeWssFn` 兜底。
4. 修 B4（双 collector entry_id 唯一命名空间/路由纳入生产接口与 spec），补 both 共享 resolver 冲突回归。
5. 修 B5（所有 retry/chunk sleep 走 Clock/Scheduler，block 查询 8 并发），移除 `stub_sleep_noop` 与 `ScriptedBackfillRpc` 时钟补偿后重录 fixture。
6. 修 B6（CLI production 输出与 harness 调 production；按 O-15 接真实 adapter 或取得 Lead 显式范围豁免）。
7. 交付 M4-T2S 或由 Lead 正式拆分/豁免；补录 182 大 fixtures 登记；同步 fixture schema/op/脚本名与 spec §13.3；更新 ledger/fixture-index。
8. 清理 §6 测试空转/弱断言与 warnings；重跑：
   - `cargo test --manifest-path rust/Cargo.toml -p richer-collector --offline --workspace`
   - recorder `--self-check` 字节一致
   - 独立 JS/Rust 探针 B1–B5 全转绿。

---

## 8. 复现命令（隔离快照内）

```bash
# 快照
mkdir -p /tmp/qa-m4-collector-snap
git archive 1fd8dc67 rust scripts src config package.json docs/rust-migration | tar -x -C /tmp/qa-m4-collector-snap

# collector 测试（CARGO_BUILD_JOBS=2；target 在 /tmp）
CARGO_TARGET_DIR=/tmp/qa-m4-target CARGO_BUILD_JOBS=2 \
  cargo test --manifest-path /tmp/qa-m4-collector-snap/rust/Cargo.toml -p richer-collector --offline

# workspace 测试
CARGO_TARGET_DIR=/tmp/qa-m4-target CARGO_BUILD_JOBS=2 \
  cargo test --manifest-path /tmp/qa-m4-collector-snap/rust/Cargo.toml --workspace --offline

# recorder 自检（node_modules 来自 /private/tmp/rec-work/node_modules）
cd /tmp/qa-m4-collector-snap
NODE_PATH=/private/tmp/rec-work/node_modules \
  node scripts/rust-parity/record-m4-collector-fixtures.cjs --self-check --out /tmp/qa-m4-regen

# 独立 JS 探针
NODE_PATH=/private/tmp/rec-work/node_modules node /tmp/qa-m4-js-probes/probes.cjs
NODE_PATH=/private/tmp/rec-work/node_modules node /tmp/qa-m4-js-probes/probes2.cjs

# 独立 Rust 探针（插桩快照，不在 pristine 快照上）
CARGO_TARGET_DIR=/tmp/qa-m4-target CARGO_BUILD_JOBS=2 \
  cargo test --manifest-path /tmp/qa-m4-instrumented/rust/Cargo.toml -p richer-collector \
  --test qa_probes --offline -- --nocapture
```

---

## 9. 工作树与范围声明

- 本报告为本次验证唯一创建文件；未改任何代码、spec、fixtures、index、harness，未 commit。
- 验证在 `/tmp/qa-m4-collector-snap`（`1fd8dc67`）与 `/tmp/qa-m4-instrumented`（探针插桩副本）完成；工作树代码未参与编译测试。
- 工作树当前可见的 `rust/crates/richer-collector/src/lib.rs` 修改与 `external_market/` 等未跟踪文件来自并行会话，不属于 `1fd8dc67` 验收对象。

---

# 复验 2（基于 `51c1c5e4`，2026-12-25）

## 10.1 复验结论

**PASS**。初验 `1fd8dc67` 的 blocking B1–B8 在 `51c1c5e4` 全部闭合；未发现新的 blocking、隐藏 stub、吞错或红线违规。残留问题均为非阻塞（§10.8）。

| 项 | 结果 |
|---|---|
| 复验对象 | `51c1c5e4`（`51c1c5e4720090f124f08ce22e0c6d1a24d12caf`，`feat(rust-collector): M4 collector-core QA fixes B1-B8 + external-market implementation (450 cases) + Decimal 方案A/supabase`） |
| B1–B8 闭合 | **全部闭合**（逐项证据见 §10.4） |
| `cargo test -p richer-collector --offline` | **全绿**：collector-core 相关 86 个测试函数 + 167/167 scenarios；collector 构建/测试 **0 warning** |
| `cargo test --workspace --offline` | **全绿**：94 个 `test result: ok`，0 failed；`richer-analysis`（含已提交 BP 修复）全绿；6 条 warning 为 `richer-config`/`richer-engine`/`richer-web` 的既有 unused dependency，不属 collector |
| fixtures | 15 文件 / 167 fixtures / 1998 ops / 479 expectIds（index 求和）/ 1 jsOnly / 3,767,061 bytes；15 文件 sha256/bytes 全匹配 index；9 个 sourceSha256 全匹配；JS 目标源相对基线 `093732b3` 零差异；specSha 未变 `3a16e2b3…b4f6d` |
| recorder 自检 | **167/167 replay 一致**；15 个 fixture 文件与 committed 字节一致；index 存在 1 行陈旧文档差异（非阻塞，见 §10.8） |
| 生产禁用 token 扫描 | 0 命中（`richer-collector/src` 全部含 external_market、`richer-supabase/src` 生产路径；`richer-supabase` 的 `unwrap` 仅位于 `#[cfg(test)]` 单测） |
| 生产依赖 / O-15 | 合规：`richer-collector` 依赖 `richer-core`、`richer-supabase`（纯逻辑）、`serde`、`serde_json`、`indexmap`；`richer-supabase` 仍仅 core+serde+serde_json；无 tokio/reqwest/hyper/tungstenite/alloy/async-trait 等新增依赖；网络 adapter 用系统 `curl`（`std::process::Command`，不新增 crate） |
| 工作树 / 范围 | 只修改本报告；未改代码/spec/fixtures，未 commit；snapshot 在 `/tmp/qa-m4-collector-snap2`、探针插桩副本在 `/tmp/qa-m4-instrumented2`，不触碰工作树代码 |

## 10.2 复验环境与产物

| 项 | 值 |
|---|---|
| 隔离快照 | `/tmp/qa-m4-collector-snap2`（`git archive 51c1c5e4 rust scripts src config package.json docs/rust-migration`） |
| 插桩探针副本 | `/tmp/qa-m4-instrumented2`（拷贝快照 + `tests/qa_probes2.rs`；不改 pristine 快照） |
| 构建 target | `/tmp/qa-m4-target2`（`CARGO_BUILD_JOBS=2`） |
| 测试日志 | `/tmp/qa-m4-test2.log`（collector）、`/tmp/qa-m4-ws-test2.log`（workspace）、`/tmp/qa-m4-binbuild.log` |
| recorder 日志/产物 | `/tmp/qa-m4-recorder2.log`、`/tmp/qa-m4-regen2` |
| 独立 JS 探针 | `/tmp/qa-m4-js-probes2/probes.cjs`、`probes2.cjs`（Node v23.4.0） |
| Node 依赖 | `/tmp/qa-rec-deps/node_modules`（`npm install --offline ethers@6.16.0`，原 `/private/tmp/rec-work/node_modules` 本轮不存在） |
| 独立 Rust 探针 | `/tmp/qa-m4-instrumented2/rust/crates/richer-collector/tests/qa_probes2.rs`（8 tests 全绿，日志 `/tmp/qa-m4-probes2.log`） |
| CLI 二进制探针 | `/tmp/qa-m4-target2/debug/backfill-token-creates` + `/tmp/qa-m4-fakebin/curl`（PATH 注入假 curl，零真实网络） |

## 10.3 复验执行记录

### 10.3.1 collector 测试（`/tmp/qa-m4-test2.log`）

全绿、0 failed、collector 0 warning：

| binary | 数量 | 结果 |
|---|---|---|
| lib / bin unit | 0 | ok |
| `cli_units` | 3 | ok（+1：生产 `run_backfill_cli_capture` 契约） |
| `collector_fixture_replay`（legacy） | 4 | ok（仍跳过 M4 fixtures，现打印显式提示） |
| `collector_units` | 27 | ok（+8：B2/B3/B4/B5/B8 回归） |
| `core_units` | 10 | ok（+1） |
| `m4_collector_fixture_replay` | 2 | ok（内含 167 scenarios） |
| `sender_resolver_units` | 10 | ok（+1：层 5 deferred） |
| `spec_gaps_units` | 20 | ok（+2：V2/V3/multihop deferred 状态机等） |
| `writer_backfill_units` | 10 | ok（+1：BF 退避时钟 + 8 worker） |
| external-market 6 个 test binary | 15 | ok（同提交包含，另行 QA；本轮仅确认不破坏 collector/workspace） |

> collector-core 统计：86 个测试函数（含 2 个 fixture replay 承载 167 scenarios）；`external_*` 不计入 collector-core 语义判定。

### 10.3.2 workspace（`/tmp/qa-m4-ws-test2.log`）

- `EXIT:0`，94 个 `test result: ok`，0 failed，0 编译错误。
- `richer-analysis` 在本快照包含已提交 BP 修复，全部测试通过（无未提交 cheat 干扰）。
- 6 条 warning 均来自 `richer-config`/`richer-engine`/`richer-web` 的 `unused dependency richer-core`，非本次 collector 改动。

### 10.3.3 recorder 重录/自检（`/tmp/qa-m4-recorder2.log`、`/tmp/qa-m4-regen2`）

命令：

```bash
cd /tmp/qa-m4-collector-snap2
NODE_PATH=/tmp/qa-rec-deps/node_modules \
  node scripts/rust-parity/record-m4-collector-fixtures.cjs --self-check --out /tmp/qa-m4-regen2
```

结果：

- `167` 条 `重放一致`；终态“自检通过：全部 replay 一致 + 字节不变 + 元数据/无路径泄漏”。
- 15 个 fixture 文件与 `/tmp/qa-m4-regen2` 逐字节一致（`cmp` 全 OK）。
- index.json：15 fixture 文件一致；**index.json 与 fresh regen 有 1 行差异**——committed index 文档表仍含 `stub_sleep_noop` 条目，而 recorder 已删除该 op 文档；属文档漂移（非阻塞，§10.8）。
- fixture 统计复核：15 文件 / 167 fixtures / 1998 ops / 479 expectIds（index 各文件求和）/ 1 jsOnly / 3,767,061 bytes；实际带 expectId 的 op 为 596。
- index 中 9 个 `sourceSha256` 与快照 JS 文件全部匹配；`git diff 093732b3 51c1c5e4 -- <7 个目标 JS/CLI>` 为空。

## 10.4 B1–B8 闭合证据表

| 原 blocker | 复验结论 | 实现/fixture 证据 | 独立探针证据 |
|---|---|---|---|
| **B1** router 非 ASCII panic | **闭合** | `router_events.rs` `data_word_at` 改为 UTF-16 code units；`abi.rs` 新增 `is_address_shaped_word_utf16`（按 UTF-16 检查长度/前 24）/ topics slice 用 UTF-16；`abi.rs` 的 `is_address_shaped_word` 安全包装 | Rust `qa_b1_router_unicode_safe_and_matches_js`：畸形 data → `Ok(None)` 无 panic；word `24×'0'+é+39×'0'` → `users=["0xé000…"]`；topic `'0x'+24×'a'+'é'` → `users=["0xé"]`；与 JS 探针输出逐字一致（JS malformed data → `null`） |
| **B2** pending quote 毕业 | **闭合** | `collector.rs` 新增 `PendingFmGraduation`/`PendingFlGraduation` 与 `QuoteRateWaiter::{FmGraduation,FlGraduation}`；FM `LiquidityAdded`、FL `LaunchedToDEX` 在 `Refresh` 且 pending 时挂 waiter，`complete_quote_deferred` 完成态回调并计 `quoteConverted`/`fundsBnb`；fixture 新增 `quote_slow_fm_pending_graduation` / `quote_slow_fl_pending_graduation`（多级 deferred：gpair→gres） | Rust `qa_b2_pending_graduation_fm_and_fl`：FM before `cb=0 unavail=0 conv=0` → release gpair/gres 后 `cb=1 fundsBnb=0.5 unavail=0 conv=1`；FL before `cb=0 unavail=0` → release 后 `cb=1 fundsBnb=2 fundsQuote=4 conv=1`；与 JS 探针（FM 0.5/1，FL 4/2）一致 |
| **B3** `on_ws_open` 未 attachWss | **闭合** | `collector.rs` 新增 `CollectorWssBridge`（`WssRpcFn`）与 `flush_wss_bridge`；`on_ws_open` 调 `r.attach_wss(Box::new(CollectorWssBridge{queue}))`；fixture harness 删除手工 `BridgeWssFn`，改走 production `flush_wss_bridge` | Rust `qa_b3_ws_open_attaches_bridge_and_resets_cooldown`：`attached=true`、`wss_state=(0,0.0)`（先设 breaker 3/9999999 再 open 被重置）；collector_units 新增 `on_ws_open_attaches_wss_bridge_and_resets_resolver_cooldown` 亦过 |
| **B4** 双 collector entry_id/路由 | **闭合** | `collector.rs` 全局 `NEXT_COLLECTOR_NAMESPACE` 为每个 collector 分配唯一 namespace（entry_id = ns << 32）；新增生产 host helper `Collector::route_resolved_rows_to_collectors` 按 namespace + `pending_meta` 分发；fixture harness 删除手工 namespace 覆盖并改用 production 路由 | Rust `qa_b4_two_collectors_namespace_and_route`：ns 3 vs 5；entry_id 唯一；乱序 rows 路由后两 collector `pending_entry_ids` 均清空、bogus id 归入 unmatched（len=1）；collector_units 双 collector 测试过 |
| **B5** 退避/时钟缺失 | **闭合** | 新增 `Sleeper` trait（`NoopSleeper`/`ThreadSleeper`/`ClockAdvancingSleeper`）注入 `CollectorDeps`；FM quote 重试、FL QuoteSet 分块 500ms 调 sleeper；BF `getLogs` 250/500、`getBlock` 200/400 走 sleeper/clock，block 查询 8 workers 并发；harness 删除 `stub_sleep_noop` 与 `ScriptedBackfillRpc` 时钟补偿，改走 production `backfill_missed_token_creates_with` + `ClockAdvancingSleeper` | Rust `qa_b5_quote_retry_sleeps_clock`：4 calls / clock +3000 / notVisible=4；`qa_b5_backfill_retry_clock_and_8_workers`：getLogs 2 败 `clock=1750 sleeps=[250,500]`；9 块 8 worker `calls=[1,2,3,4,5,6,7,8,9,1,1] clock=600 err="getBlock 1 失败: down"`；collector_units 新增 FM error retry / QuoteSet chunk sleep 测试过 |
| **B6** CLI 生产路径 | **闭合** | `cli.rs` 新增 `run_backfill_cli_capture`（parse/输出契约/`[dry]`/`WROTE … 回读…`/FATAL stack）；`adapters.rs` 新增 `CurlRpc` + `SupabaseDbClient`（经 `richer_supabase::PostgrestClient`）+ `RealClock`/`BlockingSleeper`；`bin/backfill_token_creates.rs` 走 production capture；fixture `op_cli_run` 删自实现、改调 production `run_backfill_cli_capture`；collector-cli-backfill 9 fixtures 过 | 二进制实测（假 curl，零真实网络）：非法 args 三例均 exit 1 + 中文错误；合法 `--dry` 空日志 exit 0 打印块区间/`fourmeme: {…}`/`[dry] 将补录 0 条`；合法 `--dry` 1 行 exit 0 打印 `+ fourmeme … QA` + `[dry] 将补录 1 条`；合法写 exit 0 打印行 + `WROTE 1 条；回读 token_address 命中 1 行`，请求序 = eth_blockNumber → eth_getLogs → eth_getBlockByNumber → DEDUPE GET → POST → 回读 GET |
| **B7** M4-T2S richer-supabase | **闭合** | `richer-supabase/src/lib.rs` 从 133 行扩至 ~620 行：`HttpRequest/HttpResponse/HttpTransport`、`PostgrestClient`（72s、service key、insert/upsert/select 链）、`PostgrestError{code,message}`、`WriteRecorder`、`Filter::Gt`；6 单测全绿 | Rust `qa_b7_supabase_error_shape_and_requests`：insert → POST `…/rest/v1/wss_events`、timeout 72000、`apikey: svc`、`Prefer: return=minimal`；select URL `select=token_address&kind=eq.token_create&token_address=in.(a,b)&id=gt.5&order=id.desc&limit=50`；409 body → `code=Some("23505")`、`message` 逐字；网络错 → `code=None message="connection reset"` |
| **B8** deferred 全级 | **闭合** | `quote_rate.rs` 新增可恢复状态机 `QuoteFetchProgress/QuoteFetchState/quote_fetch_begin/quote_fetch_resume`（覆盖 V2 getPair→reserves→token0→decimals、V3 getPool→liquidity→slot0→decimals、FM multihop decimals→amountsOut、拒绝路径）；collector 对 helper 多级 deferred、`complete_quote_deferred` 续跑；resolver 新增 `complete_deferred` 支持层 5；WSS bridge 走 deferred | Rust `qa_b8_deferred_v3_multihop_and_reject`：V3 全级 deferred 完成 `Done(Ok(Some(1e-12)))`，调用序 `getPair, getPool×4, liquidity, slot0, decimals`；multihop 全级 → `Done(Ok(Some(0.5)))`；reject → `Done(Err("boom"))`；spec_gaps_units `deferred_quote_fetch_state_machine_v2_v3_multihop_and_reject` 过；sender_resolver_units `layer5_single_row_lookup_deferred_complete_and_timeout` 过 |

### 10.4.1 原非阻塞项修复复核

| 原问题 | 复核 |
|---|---|
| setup op 抛错被静默忽略 | 已修：`m4_collector_fixture_replay.rs` 对无 expectId 的 op 若 `OpOutcome::Throw` 计 bad 并报 `setup threw`；fixture 全过说明无 setup 抛错 |
| `wm_callback_throw_swallowed` 空转 | 已修：`TickHooks::on_tick_buffer_high_watermark` 返回 `Result`，生产 collector `let _ =` 吞错；harness `hookWatermarkThrows` 注入 Err；fixture 现真实驱动 |
| 数值容差过宽 / extra_ok | 已修：整数（≤2^53-1 且 `fract()==0`）精确相等；删除 `extra_ok`（`wsInstances`/`opts` 不再忽略）；165→167 仍全过 |
| warnings | collector 构建/测试 0 warning |
| CLI fixture 自编排 | 已修：`op_cli_run` 调 production `run_backfill_cli_capture` |
| B3/B4/B5 harness 补偿 | 已修：手工 BridgeWssFn、namespace 覆盖、`stub_sleep_noop`、`ScriptedBackfillRpc` 时钟推进均删除 |

## 10.5 独立 JS 探针（`/tmp/qa-m4-js-probes2`）

```
JS_PROBE router_unicode_data result= null
JS_PROBE pending_quote_graduation_before_release callback_count= 0
JS_PROBE pending_quote_graduation_after_release callback_count= 1 fundsBnb= 0.5 quoteRateUnavailable= 0 quoteConverted= 1
JS_PROBE fl_pending_quote_before_release callback_count= 0
JS_PROBE fl_pending_quote_after_release callback_count= 1 fundsBnb= 4 fundsQuote= 2
JS_PROBE getTokenQuote helperCalls= 4 sleeps= [1000,1000,1000] result= null notVisible= 4
JS_PROBE router topics= [null] => THROW TypeError: Cannot read properties of null (reading 'toLowerCase')
JS_PROBE router topics= [123] => THROW TypeError: topics[0].toLowerCase is not a function
JS_PROBE router topics= [] => null
```
另独立 JS 参照（unicode word/topic）：`users=["0xé000000000000000000000000000000000000000"]`、`users=["0xé"]`，与 Rust 探针一致。

## 10.6 独立 Rust 探针输出（`/tmp/qa-m4-probes2.log`，8/8 通过）

```
PROBE2 B1 unicode_malformed=Ok(None)
PROBE2 B1 unicode_word_users=["0xé000000000000000000000000000000000000000"]
PROBE2 B1 unicode_topic_users=["0xé"]
PROBE2 B2 fm_before release cb=0 unavail=0 conv=0
PROBE2 B2 fm_after cb=1 fundsBnb=0.5 unavail=0 conv=1
PROBE2 B2 fl_before cb=0 unavail=0
PROBE2 B2 fl_after cb=1 fundsBnb=2 fundsQuote=4 conv=1
PROBE2 B3 attached=true state=(0, 0.0)
PROBE2 B4 ns 3 vs 5
PROBE2 B4 ids [12884901888] [21474836480] ns 3 5
PROBE2 B4 unmatched_len=1 pending_after=[] []
PROBE2 B5 quote_retry q_none=true calls=4 elapsed=3000 not_visible=4
PROBE2 B5 bf_getlogs logs=0 clock=1750 sleeps=[250.0, 500.0]
PROBE2 B5 bf_workers err=getBlock 1 失败: down clock=600 calls=[1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 1]
PROBE2 B7 pg_error code=Some("23505") msg="duplicate key value violates unique constraint"
PROBE2 B7 net_error code=None msg="connection reset"
PROBE2 B8 v3_done=Done(Ok(Some(1e-12))) calls=["getPair", "getPool", "getPool", "getPool", "getPool", "liquidity", "slot0", "decimals"]
PROBE2 B8 multihop_done=Done(Ok(Some(0.5)))
PROBE2 B8 reject_done=Done(Err("boom"))
```

## 10.7 CLI 二进制实测（假 curl，零真实网络）

| 场景 | 命令要点 | 结果 |
|---|---|---|
| 缺参数 | 无参数 | exit 1；stderr 用法行 |
| 非法区间 | `--from-block 5 --to-block 1` | exit 1；`FATAL --from-block/--to-block 非法: 5 ~ 1` |
| 未知平台 | `--platforms gang` | exit 1；`FATAL 未知平台: gang（仅支持 fourmeme/flap）` |
| 合法 dry 空 | `--from-block 100 --to-block 100 --platforms fourmeme --dry`，假 getLogs `[]` | exit 0；stdout：块区间、`[INFO] … 链上事件=0 回填补写=0`、`fourmeme: {…}`、`[dry] 将补录 0 条，未写库` |
| 合法 dry 1 行 | 同上但假 getLogs 1 条 FM TokenCreate（token `0x…d1aa`，symbol `QA`） | exit 0；stdout 打印 `  + fourmeme 2023-11-14T22:13:20.000Z 0x…d1aa QA` + `[dry] 将补录 1 条，未写库` |
| 合法写 1 行 | 去掉 `--dry`；假 PostgREST 首查 `[]`、POST 201、回读 1 行 | exit 0；stdout 打印行 + `WROTE 1 条；回读 token_address 命中 1 行`；请求依次 `eth_blockNumber` → `eth_getLogs` → `eth_getBlockByNumber` → dedupe GET → POST → 回读 GET |

> 运行于空 cwd（`/tmp/qa-m4-fakebin`）并显式提供 `SUPABASE_URL/SUPABASE_SERVICE_KEY/ANKR_API_KEY`，`curl` 由 PATH 假脚本替代；未发生真实网络请求。

## 10.8 非阻塞遗留（复验新发现/仍未闭合的文档项）

1. **CLI `.env` 加载语义与 JS dotenv 不一致**（新发现，非阻塞）：`adapters.rs::env_with_dotenv()` 从**当前工作目录**读取 `config/.env`，且 `load_dotenv_file` 无条件覆盖进程环境变量；JS CLI `require('dotenv').config({path: path.join(__dirname,'../config/.env')})` 按脚本目录定位且默认**不覆盖**已有 env。从非仓库根目录运行二进制不会读取 `config/.env`；显式 `SUPABASE_URL=…` 覆盖在仓库根运行时会被文件值盖掉。建议对齐 JS 的路径解析与“环境优先”语义，或在 spec §10.6 明确此差异。
2. **FL pending quote await 统计毫秒记 0**（新发现，非阻塞，仅观测）：`collector.rs` 对 `FlTrade`/`FlGraduation` waiter 完成时调 `increment_quote_conversion_await(0.0)`，`PendingFlTrade`/`PendingFlGraduation` 未记录 `started_at`；JS `_awaitQuoteWithStats` 会累计真实等待时长。`quoteConversionAwaitCount` 正确，`MsSum/MsMax` 在非零等待下会少计；当前 fixture 时钟不推进故未暴露。不影响交易语义。
3. **默认 `ThreadSleeper` 同步阻塞**（M5 集成注意）：`CollectorDeps::minimal` 默认 `ThreadSleeper`（`std::thread::sleep`），FM quote 重试 3×1000ms、QuoteSet 分块每 2000 块 500ms 会在调用线程同步阻塞（全量 3.4M 块可阻塞十余分钟）。M4 同步抽象允许，但 M5 接线必须注入非阻塞/异步 Sleeper 或把 collector 放独立线程；建议在 M5 契约写明。
4. **index.json 陈旧文档行**：committed `index.json` 的 OP 文档表仍含已删除的 `stub_sleep_noop`，fresh regen 不含；15 个 fixture 文件字节一致、自检 167/167 通过；recorder 自检未比对 index 字节。建议重录 index 或删除该行。
5. **fixture/spec 文档残留**（与初验相同，非阻塞）：`spec §13.3` 列的 `new_backfill`/`new_backfill_plan` op 仍未实现；脚本名仍为 `record-m4-collector-fixtures.cjs`/`m4-collector-harness.cjs`（spec 写 `record-collector-fixtures.cjs`/`collector-fixture-harness.cjs`）；schema 仍用 expectId map + `$jsThrow`（spec 写 `expect.projections/expect.errors`）。fixture index 已文档化，但 spec 未同步。
6. **大 fixtures / 台账**：`largeFixtures: []` 未录；`docs/rust-migration/ledger.json` 的 `collector.wss` 仍 `status: pending` / `spec: null`；`fixture-index.json` 未登记 collector（独立 `collector-core/index.json` 已在）。M4-T5/流程归档未闭合。
7. **dev-dep `richer-fa`** 仍在 `richer-collector/Cargo.toml`（无环、生产隔离；偏离 §13.1“dev-deps 仅 serde_json/richer-core；真 FA 集成测试放 richer-cli/tests 或独立 crate”建议）。
8. **legacy `collector_fixture_replay.rs`** 仍跳过 15 个 M4 fixture 文档，现打印明确 warning；建议后续移除/重定向，避免误读。
9. **B1 无 fixture 回归**：非 ASCII router 用例仅由本次独立探针覆盖，未加入 `collector-router-events.json`；建议补 fixture 锁（含 unicode word/topic 与 malformed data）。
10. **UTF-16 极端边界**：`String::from_utf16_lossy` 对未配对 surrogate 会替换为 U+FFFD，JS slice 保留孤立 surrogate；生产十六进制正常路径不触发，非阻塞。

## 10.9 复验命令（摘要）

```bash
# 快照
git archive 51c1c5e4 rust scripts src config package.json docs/rust-migration | tar -x -C /tmp/qa-m4-collector-snap2

# collector / workspace
CARGO_TARGET_DIR=/tmp/qa-m4-target2 CARGO_BUILD_JOBS=2 \
  cargo test --manifest-path /tmp/qa-m4-collector-snap2/rust/Cargo.toml -p richer-collector --offline
CARGO_TARGET_DIR=/tmp/qa-m4-target2 CARGO_BUILD_JOBS=2 \
  cargo test --manifest-path /tmp/qa-m4-collector-snap2/rust/Cargo.toml --workspace --offline

# recorder 自检（临时离线 ethers@6.16.0）
cd /tmp/qa-rec-deps && npm install --offline ethers@6.16.0
cd /tmp/qa-m4-collector-snap2
NODE_PATH=/tmp/qa-rec-deps/node_modules \
  node scripts/rust-parity/record-m4-collector-fixtures.cjs --self-check --out /tmp/qa-m4-regen2

# 独立 JS / Rust 探针
NODE_PATH=/tmp/qa-rec-deps/node_modules node /tmp/qa-m4-js-probes2/probes.cjs
NODE_PATH=/tmp/qa-rec-deps/node_modules node /tmp/qa-m4-js-probes2/probes2.cjs
CARGO_TARGET_DIR=/tmp/qa-m4-target2 CARGO_BUILD_JOBS=2 \
  cargo test --manifest-path /tmp/qa-m4-instrumented2/rust/Cargo.toml -p richer-collector \
  --test qa_probes2 --offline -- --nocapture

# CLI 二进制（假 curl）
CARGO_TARGET_DIR=/tmp/qa-m4-target2 CARGO_BUILD_JOBS=2 \
  cargo build --manifest-path /tmp/qa-m4-collector-snap2/rust/Cargo.toml -p richer-collector \
  --bin backfill-token-creates --offline
```

## 10.10 复验工作树声明

- 本次复验仅修改本报告（追加 §10 并更新顶部结论）；未改任何代码、spec、fixtures、index、harness，未 commit。
- 编译/测试/探针全部在 `/tmp/qa-m4-collector-snap2`、`/tmp/qa-m4-instrumented2`、`/tmp/qa-m4-target2` 完成；未触碰 Desktop 工作树代码。
- 同提交 `51c1c5e4` 包含 external-market 实现与 Decimal/supabase 变更；本轮只判定 collector-core B1–B8，external-market 语义由另一 QA 报告负责。
