# QA 独立验收报告：M3 analysis-tools 第三批（exp-cleanup + 旧四步、backtest-token-case、sybil/machine roster、participant-profile）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：commit `f37568ad`（`feat(rust-cli,rust-analysis): M3 tools batch3 (exp-cleanup + legacy, backtest-token-case, roster/sybil, participant-profile)`；父提交 `35a5c229`）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md`（sha256 `128a8a040c166e21883f5b7675b444b47d7ad88f010b229ddc3c02abcde5a741`，与 4 个新 fixture `specSha256` 一致）；语义基线 `093732b3`
- 验证快照：`git archive f37568ad | tar -x -C /tmp/qa-m3-b3-snap`（编译/测试/探针全部在 `/tmp` 隔离快照与 `/tmp` 临时目录完成；工作树并行 WIP 未触碰；未改代码/spec/fixtures；未 commit；仅新增本报告）
- **当前结论：FAIL（commit `f37568ad`，本批交付子集）** —— 编译/回归/fixture/主流程实现整体扎实：新 4 fixtures 与 recorder 字节一致、298 项目标 crate 测试与 1418 项 workspace 测试全绿 0 warning；独立 JS↔Rust 探针显示 exp-cleanup 主流程/旧四步/sybil CLI/machine roster CLI 正常路径逐字节一致。但存在 **3 项阻断（B1–B3）**：exp-cleanup `--match` 所用自研正则引擎在有效 JS 正则上产生**错误候选（可选中错误实验）**；sybil roster 生成的 note 少一字导致落盘文件与 JS 非逐字节；引擎进程探针失败时 fail-open（不满足安全红线）。B1/B2 为明确功能/产物对拍阻断，B3 为安全红线项（JS 基线同为 fail-open，需 Lead 裁定双端改或书面豁免）。整体 M3 tools / Gate 3 仍未完成（§4）。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 编译 / 目标 crate 单测 / 告警 | PASS | `CARGO_BUILD_JOBS=2 cargo test -p richer-cli -p richer-analysis --offline`：**298 passed / 0 failed / 0 ignored / 0 warning**（47 个 result 块，exit 0）；新增 27 个测试函数（tools_cli9 18 / tools_cli10 3 / tools_cli11 5 / tools_cli12 1） |
| workspace 回归 | PASS（附注） | `cargo check --workspace --offline` exit 0（仅既有 `richer-config` unused-dependency manifest 警告）；`cargo test --workspace --offline` exit 0：**1418 passed / 0 failed / 3 ignored**（3 ignored 为既有 bench/fuzz 环境门控：`bench_engine_load_rows` / `bench_gzip_stream_memory_shape` / `dump_fuzz_samples`） |
| 生产 src 禁用项 / 依赖 | PASS | 7 个新生产 `.rs` 无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`Date.now`/`.round()`/`unsafe`/`dbg!`；commit 未改任何 `Cargo.toml`/`Cargo.lock`，无新外部依赖（MD5 自实现 RFC1321；gzip 复用 `richer_backtest::gzip::gunzip`）；DB 一律 trait 注入 + `Unavailable*` fail-loud 占位 |
| Fixtures / recorder / 元数据 | PASS（index 未登记见 N2） | 4 个新 recorder `--check` 全 rc=0 字节一致（61 ops / 15 cases / 35 ops / 17 ops）；`specSha256`/`sourceSha256` 全匹配；无宿主绝对路径泄漏；btc `__ROOT__` 脱敏正确；旧 master recorder `--check` 仍 rc=0（旧 13 文件/313 ops） |
| 零 DB / 网络 / 子进程副作用 | PASS | 新测试全部 fake gateway / 临时目录 / 注入 spawner/sleep；未见真实 Supabase/Jev/网络调用；`RealProcProbe`/`RealDerivedRunner`/`RealEngineSpawner` 不在测试路径内触发；sybil CLI 测试仅读写临时文件系统 |
| 独立 probe：pure（144 例） | **FAIL（B1）** | 109/144 原始 JSON（含键序）一致；35 处差异中 **正则引擎（B1）**、`checkSanityGate(limits/build)`（N7）、`participant_profile` 合成输入（N8）、roster 合成类型（N8）、`selectCandidates` 非字符串 id（N8）——详见 §1.4.1 |
| 独立 probe：exp-cleanup 主流程/旧四步（17 场景） | PASS（附注 N3/N5/N6） | 16/17 场景 stdout（归一化路径）/落盘文件字节/退出码全一致（含 dry-run、ticks/运行中/进程命中中止、commit 归档 md5/派生 tar/删除/回读/退出码 3/4、legacy 四步 exit 0/2/3/9、`--list` 复用、派生续跑、中文）；唯一差异=中文 `all` 排序（N3） |
| 独立 probe：sybil CLI（端到端，Node zlib gzip） | **FAIL（B2）** | dry/OR/老缓存/非法参数/稳定性复用/错误路径 stdout+退出码一致；commit 产物唯一差异=note 少“性”字（§2 B2）；JS `parse.js` 能正确解析 Rust 协议行 |
| 独立 probe：machine roster CLI（9 场景） | PASS（附注 N1/N9） | 8/9 stdout（路径归一化）/写盘字节/退出码/错误首行一致（dry/write/prev version+date/显式 version/pagination 1001/非法地址/参数缺值）；唯一差异=prev 非法 JSON 文案与 FATAL stack（N1） |
| 独立 probe：backtest-token-case | PASS | 15 fixture cases 由 recorder `--check`（真实 JS 脚本+沙箱）↔ fixture ↔ Rust `tools_cli10` 字节三方闭合；create dry/commit（cfg 紧凑 JSON 逐字节）/override UUID pack/4 个防呆/run 终态拒/run 轮询/超时/report 全字段+去重+baseline+token 均一致；无额外交付门槛问题（边缘输入见 N10） |
| 安全红线 | **FAIL（B3）** | dry-run 零写零 mutating DB、非回测/运行中/keep/边界/归属断言、归档 md5、删除前重查、独立回读、失败不虚增/不继续删均核实通过；**进程探针失败 fail-open（B3）**；真实 DB transport 仍占位（边界） |
| 验收边界 | 未完成 | 本批交付 T12（一体+旧四步）、T11、T13 的 sybil+机器名单、T7 的 participant_profile 纯模块；T7 GMGN 两 CLI+client、T13 scan-copy-trade-clusters/run-daily、T9 case-sync、T10 strategy_library repo、真实 PostgREST 网关、OQ-6 `--run` 切 Rust 未完成（§4） |

## 1. 验证证据明细

### 1.1 编译、单测、workspace、静态纪律

- 目标 crate：`CARGO_BUILD_JOBS=2 cargo test -p richer-cli -p richer-analysis --offline` → exit 0，**298 passed / 0 failed / 0 ignored / 0 warning**（另含既有回归全过）。
  - 新测试：`richer-cli/tests/tools_cli9_exp_cleanup.rs` 18（纯 fixture 1、unified 14、legacy 3）；`tools_cli10_btc.rs` 3；`tools_cli11_roster.rs` 5；`tools_cli12_pp.rs` 1。
  - 既有回归：`tools_cli*`、`wallet_profile`、`m2_t8_*`、`richer-analysis` 各 parity/units 全过。
- workspace：`cargo check --workspace --offline` exit 0（唯一警告 `richer-config/Cargo.toml:8` unused `richer-core`，本 commit 前既存）；`cargo test --workspace --offline` exit 0，**1418 passed / 0 failed / 3 ignored**（174 个 result 块；3 ignored 既有 bench/fuzz；warning 2 行均来自同一既有 manifest 警告）。
- 静态纪律（7 个新生产文件：`exp_cleanup.rs` / `exp_cleanup_pure.rs` / `exp_cleanup_legacy.rs` / `backtest_token_case.rs` / `daily_tools.rs` / `roster.rs` / `participant_profile.rs`）：禁用项 0 命中；时间全部经 `Clock` 注入（CLI 壳 `SystemClock`，测试 `FixedClock`）；无 async/网络/EVM/新增加密依赖。
- 依赖：`git show --name-only f37568ad | grep Cargo` 为空；MD5 为手写 RFC1321（独立对拍见 §1.4）；gzip 使用既有 `richer_backtest::gzip::gunzip`，独立用 Node `zlib.gzipSync` 生成的 gz 实测可解。
- JS 基线未漂移：`git diff --stat 093732b3 f37568ad -- scripts/exp-cleanup*.cjs scripts/backtest-token-case.cjs scripts/build-sybil-clusters.cjs scripts/build-machine-wallets-roster.cjs scripts/shared/sybil-roster-utils.cjs scripts/shared/copy-roster-build.js src/market-analysis/participant-profile.js` 为空（diff=0）。

### 1.2 Fixtures / Recorder / 元数据

在 `/tmp/qa-m3-b3-snap` 以 `TZ=UTC` 运行（新 4 recorder 无需 `node_modules` 即可 `--check`）：

| fixture | 形态 | 数量 | bytes | sha256（前 16） | `specSha256` / `sourceSha256` | recorder `--check` |
|---|---|---:|---:|---|---|---|
| `exp_cleanup_pure.json` | ops | 61 | 37,080 | `60b210cda210573c` | 匹配 / `exp-cleanup.cjs` 匹配 | rc=0 字节一致 |
| `backtest_token_case.json` | cases | 15 | 65,810 | `f93e0eeba6589903` | 匹配 / `backtest-token-case.cjs` 匹配 | rc=0 字节一致 |
| `roster_pure.json` | ops | 35 | 93,595 | `9b6ee8c77d94aea1` | 匹配 / 3 个共享源匹配 | rc=0 字节一致 |
| `participant_profile.json` | ops | 17 | 35,465 | `657271deac7a4e3f` | 匹配 / `participant-profile.js` 匹配 | rc=0 字节一致 |

- 4 文件合计 231,950 bytes；`baselineCommit=093732b3`、`nodeVersion=v23.4.0`、结尾 `}\n`；宿主路径扫描（`/Users/`、`/home/`、`/private/`、`/tmp/qa`、`qa-m3-b3`）0 命中；btc `__ROOT__` 仅日志存根路径。
- `record-m3-tools-fixtures.cjs --check`（旧 master）rc=0：`313 ops / 313 expectIds / 13 files` 字节一致（证明旧登记集未被破坏）。
- **index 未登记新 4 fixtures**：`rust/fixtures/analysis/tools/index.json` 仍为 13 文件/313 ops/59 cases；`docs/rust-migration/fixture-index.json`（generatedAt 2026-12-24T18:54:53Z）仍 320 files，仅列 batch2 6 个 pendingWip；`tools_cli9..12` 直接按路径读文件，无功能影响；按 batch2 先例列为非阻塞 N2（PM/Gate 3 前须补登记与文档同步）。
- 注：同一快照裸跑 batch2 两个 recorder（`m3-tools-strategy-cli-fixtures.cjs`、`m3-tools-noconv-fixtures.cjs`）报 MISMATCH，系裸快照缺 `node_modules` 依赖的既有环境问题（非本 commit 文件、本 commit 未改其源码/产物）；本批 4 个新 recorder 不受影响。

### 1.3 零 DB / 网络 / 子进程副作用

- 新测试 DB 访问全部经 `ExpCleanupGateway` / `BtcGateway` / `MachineRosterGateway` 的 fake；无真实 Supabase/Jev/HTTP；archive/roster 文件写系统临时目录并在测试内构造；`tools_cli9` 使用 `FakeProcProbe`/`FakeDerivedRunner`/`TestTar`/`SeededDerived`；`tools_cli10` 使用 `FakeSpawner` + 假 `sleep_ms`；`tools_cli11` sybil 测试仅写临时 root 的 gz/roster，machine roster 用 fake gateway；`tools_cli12` 纯函数。
- `RealProcProbe`/`RealDerivedRunner`/`RealTarRunner`/`RealEngineSpawner` 仅定义在二进制壳，测试不触发；`richer-cli` 二进制在当前快照的 `exp-cleanup`/`backtest-token-case`/`build-machine-wallets-roster` 首个 DB 调用即 `Unavailable*` fail-loud（exit 1），不静默；`build-sybil-clusters` 是纯文件 CLI，可端到端工作。
- 验证快照无 `config/.env`、无 Supabase/Jev 凭据；未连真实 DB/网络；未删/改任何实验。

### 1.4 独立 JS↔Rust 探针（不依赖研发 harness）

方法：JS 侧直接加载快照真实 JS 模块/脚本（`exp-cleanup*.cjs`、`backtest-token-case.cjs`、`build-sybil-clusters.cjs`、`build-machine-wallets-roster.cjs`、`shared/*`、`participant-profile.js`、`daily-model-update/lib/parse.js`），用自写零 DB sandbox（stub `dotenv`/`dbManager`/`child_process`/固定时钟）运行；Rust 侧在 `/tmp` 快照内临时添加 example probe（`qa_probe.rs`/`qa_ec_probe.rs`/`qa_mr_probe.rs`，验证后未入仓库）调用公开 API/注入 fake gateway。比较采用原始 JSON 文本（含键序）或 stdout/文件字节。

#### 1.4.1 pure probe：144 例（md5 19 / chunk 6 / transient 12 / regex 38 / select 8 / parse 12 / pp.select 6 / pp.agg 6 / sybil clusters 11 / roster key+stable+diff 15 / sanity 8 / buildRoster 8）

- **109/144 原始 JSON 完全一致**（含键序）：MD5 全长度（0/1/3/54/55/56/57/63/64/65/119/120/127/128/129/255/256/1000）、chunk（Inf/NaN/负/小数）、transient 22+12、parseArgs 12+16、`selectCandidates` 正常边界、`selectTopBuyers` 全边界（NaN/Infinity/字符串/负/空/大小写/尘埃线/聚合排序/截断）、`aggregateParticipantProfile` 正常/边界（miss 分母、下中位、小亏带 `(-2000,0]`、young、bot、亿级伪值、winrate）、sybil clusters 11 例（重复 pair/Inf 字符串/负 co/额外 `|`/空/非法 k/分发号/wallets 变体/小数 minSize/edgeMode 大小写）、semanticRosterKey/withStableGeneratedAt/diffRosters 正常、checkSanityGate 默认 limits 全 8 例、buildRoster 正常/边界（重复 pair 覆盖、extreme 恰线、hops 0.5、无 leader、排序）。
- 差异分类（35 例，除 B1 外均为合成/类型域/未使用 API 边界）：
  - **B1 正则引擎**（见 §2）：`\b`/lookahead/backref/`\x`/`\u`/非法 `{m,n}`/`.` 对 U+2028。
  - `checkSanityGate` limitations（N7）：custom `limits` 多键/字符串/null/undefined 行为不一致；`build` 字符串字段 JS 严格 `!==` 报错、Rust 数值比较通过（8 例中 5 例差异）。
  - `participant_profile`：`profiles` map 值为 `null` 时 JS 视为 miss、Rust 视为 hit（`profiled` 3 vs 4、`botTagPct` 33.3 vs 25）；`nowSec=Infinity/NaN/'str'` JS 按缺省忽略、Rust 直接使用（N8；CLI 未建，正常调用传有限数）。
  - roster 合成类型：`semanticRosterKey([])` JS 返回 JSON 串/Rust `""`；`withStableGeneratedAt` next 为数组；`buildRoster` 缺 `co`/非 '|' key/字符串字段（JS 保留字符串拼接与 undefined 地址，Rust 归一为 0/数值/""）（N8）。
  - `selectCandidates`：`keep` 含数字 id 时 Rust 额外生成 ghost keep `'2'`（present 只收字符串 id）；DB id 恒 UUID 字符串，CLI 入口 keep 恒字符串（N8）。

#### 1.4.2 exp-cleanup 一体 + 旧四步 CLI oracle（17 场景）

sandbox stub 掉了 `dotenv`/`dbManager`（内存 PostgREST 语义）/`child_process.execFile`/`execFileSync`（md5sum/tar/ps）/固定 Date 与 `Math.random=0`；Rust 侧注入同语义 fake gateway/derived/tar/proc。

- **逐字节/逐行一致（16/17，含退出码与落盘文件）**：
  - unified dry-run：带 `--before/--match/--keep`（边界日志/候选表/pnlApprox/DRY_RUN_OK/无 archive 目录无写入）；运行中候选中止（exit 1 + 文案）；ticks 归属 >0 中止（先打清单再 FATAL）；`--help`（二进制直接对拍 stdout 字节一致，exit 0）。
  - unified commit：`--skip-derived`（archive json 字节+md5、cleanup-list-step1.json、cleanup.log、delete-log 文件名/内容、readback.json 全部字节一致，含 byMode 多 key 顺序）；带派生导出（round 成功/失败、noconv 成功/失败、6 文件内容、tar 恰 5 文件且不含 `.err`、tar md5）；进程命中中止（archive 已写、未删、exit 1）；`--list` 复用成功（archive 已在位、待删 0、READBACK_OK）；派生续跑（roundDone/tokDone/失败清单解析、todo 计数、已存在文件续写）；`--list` 归档行数不符错误路径。
  - legacy 四步：list（`--out` 文件与 stdout）；archive（archive json 字节+md5）；delete（子表 400/400/300、ASSERT_OK、READBACK 行、delete-log、退出码 0）；readback（`--out` 文件与 stdout，exit 0 / 残留 exit 3）；delete 缺参 exit 9 `ABORT 用法…`；readback 缺清单 exit 2。
  - 额外定向：legacy delete 末尾 `experiments_count` 失败时 JS/Rust 均 exit 4（两边均把 `count=null`→0 / `unwrap_or(0)`，输出一致，**非**差异；仅 `total_after` 丢失错误信息但无功能性分叉）。
- **唯一差异（N3）**：`readback all` 排序，JS `localeCompare(...,'zh')` vs Rust UTF-16 码元：例 `['测试','阿','abc','zzz','123']` → JS `[123,阿,测试,abc,zzz]` vs Rust `[123,abc,zzz,测试,阿]`（仅展示字段 `all`；不影响安全判定）。
- 注：JS 原脚本 stderr 为 `FATAL Error: msg\n at…`，Rust 为 `FATAL msg`（首行消息主体一致；N1）。

#### 1.4.3 sybil CLI 端到端（真实 binary vs 真实 JS 脚本，Node zlib gzip）

- 用 Node `zlib.gzipSync` 生成真实 gz（独立性：非 Rust 自产自解），同 payload/参数对比 stdout（路径归一化）/退出码/写盘文件：
  - dry（meta days=14+wallets，重复 pair+分发号）、OR 模式+自定义阈值、老缓存（无 meta.wallets + 非数值阈值回退默认）、`--commit`、语义不变保留旧 generatedAt：stdout 与落盘文件（除 note，见 B2）逐字节一致；稳定复用行 `（语义内容未变，保留原 generatedAt=...）` 一致。
  - 错误路径：非法 edgeMode、`--edge-mode` 无值（默认 and）、缓存缺失、空/非数组 pairs：stdout/stderr/exit 一致；坏 gzip JS 为 Node 未捕获 zlib stack、Rust 为 `gzip: stream too short`（均 exit 1，N1）。
  - JS `parse.js parseSybilBuildRun` 可正确解析 Rust 输出（cache_pairs/source_days/edge_mode/tier1/tier2/clusters/wallets）。
- **产物唯一差异（B2）**：`config/rosters/sybil-clusters.json` 的 `note` Rust 少“性”一字（见 §2）；将这一字补回后 JS/Rust 文件（generatedAt 掩码）逐字节相等。

#### 1.4.4 machine roster CLI 端到端（JS sandbox vs Rust fake gateway）

- 9 场景：dry、`--write`、带 prev（version+1、added/removed、`--date`）、`--version 9`、非法地址、`--write` 无值（true 语义）、`--version` 无值、1001 行分页（2 页）、prev 非法 JSON。
- 8/9 stdout（路径归一化）/写盘文件（含完整 note 字节）/exit/错误首行一致；唯一差异=prev 非法 JSON 文案（V8 `Expected property name or '}'...` vs Rust `Unexpected token in JSON at position 1: bad`）与 FATAL stack（N1）。note 与 JS 逐字一致。

#### 1.4.5 backtest-token-case

- 15 fixture cases 由真实 JS 脚本 + `m3-tools-btc-sandbox.cjs` 录制（recorder `--check` rc=0 字节一致），Rust `tools_cli10` 对 stdout（含空行）/stderr/exit/落盘文件逐字断言并全绿；`commit-cfg.json` 由测试单独用 `compact_stringify` 与 fixture 预期逐字节对比（含 key 顺序、策略包整体替换、`strategiesConfig` 剥键、`fourmemeWs.buySignalMaxPerToken` 抬升、descriptions）。
- 覆盖：create dry/commit/UUID pack+显式 start/end/pre/post/name、防呆 signalGateReal/strategyId/包腿空/modules 缺/包缺失/token_create 缺失、usage exit1、run 终态拒绝、run 轮询到终态（PID 存根文件 `__ROOT__` 脱敏）、report 全量（去重 2 行、cheat exempt/denied/marketReset/三臂含字符串 '3'、bp assessment 缺字段、exec 空 reason 尾空格、trades 旧口径 success 列与 BNB 侧取值）、report baseline+token（大写归一）、report 空。
- 代码审阅未发现额外阻断；边缘输入差异见 N10（数值 flag 末尾无值、base config 非法形状）。

#### 1.4.6 独立核对名单与 MD5

- MD5：0–1000 字节跨 55/56/63/64/119/120/127/128 边界 19 例全部与 Node `crypto.md5` 一致（fixture 只含 5 个短例，未覆盖 padding 边界，已独立补齐）。
- 备注：`exp_cleanup_pure.rs:99` 注释写 mini regex engine “(test only)”，实际用于生产破坏性路径（`selectCandidates` 与 legacy list/readback），误导读代码。

### 1.5 源码审查与安全红线逐条

| 红线/契约 | 核实结果 | 依据 |
|---|---|---|
| dry-run 零 mutating DB / 零文件写 | PASS | unified 在任何 mkdir/write/delete 前判断 `!commit`；`tools_cli9::dry_run_default...` 断言无 `exp-bt-cleanup` 目录；独立 probe dry-run stdout/无文件与 JS 一致。注：测试未显式断言 FakeGw 无 mutating 调用（N11） |
| 仅删 backtest、非 running/initializing | PASS | `selectCandidates` 严格 `trading_mode==='backtest'`；安全核对在 commit 前 + 删除前重查 leftRows；list/provider 路径均查；独立场景运行中候选中止与 JS 一致 |
| `--before` 严格小于；非法 created_at 不入选；目标不存在报错 | PASS | 源码 + 独立 probe（fixture 含 invalid before/缺 created_at）；`--before` 查询列含 `experiment_name`（列名正确，但测试 FakeGw 忽略 cols 未锁，N11） |
| `--keep` 移出候选、不在库保留显示、与删除集相交中止 | PASS | unified 与 legacy delete/readback 均拦；独立 probe 与审计一致 |
| `wss_price_ticks` 归属必须 0（提交前 + 删除前复核；50 批） | PASS | 源码两处检查 + legacy delete；测试覆盖非 0 中止 |
| 归档整行（含 config）+ md5 + 复用行集校验 | PASS | 写 `experiments-archive.json` 逐字节（独立 probe 与 JS 一致）；新写/复用均计算并打印 md5；行数/行集校验；重复/归档不符中止 |
| 派生导出（子进程调用 JS tmp-*、5 文件 tar、续跑） | PASS（附注 N5） | 文件集合/内容/tar 成员/md5 与 JS 逐字节一致（含续跑）；`RealDerivedRunner` 缺 JS `timeout:300000/maxBuffer 64MB`（N5） |
| 删除前进程检查 | **FAIL（B3）** | `RealProcProbe` 在 spawn 失败/`ps` 失败时返回空串（`bash … || true` 且忽略 stderr），被当作“无候选引擎进程”；legacy 同。JS 基线亦 catch→''，但安全红线要求 fail-closed |
| 删除前重查实验行仍全 backtest 且非运行、ticks 仍 0、count exact | PASS | unified 顺序与 JS 一致；失败即 FATAL 不删 |
| 子表级联删（3 表并行语义、批 400/400/400；legacy 400/400/300；guard） | PASS | 源码逐项核对；统一 sequential 代替 JS pool，语义等价（N4）；测试未验证大行数分块（N11） |
| 实验行删除返回 0 时再查仍在则报错；>1 报错；失败记 failed 不中断/不虚增 | PASS | unified 与 JS 一致；独立/单测覆盖 delete failure exit 3、remain exit 4 |
| 独立回读 11 张子表（10 chunk）、deletedSetRemaining、keep/keepMissing、danglingRefs、删实验后 byMode/all | PASS（附注 N3） | 文件字节与 JS 一致（ASCII 名）；`all` 中文排序近似（N3）；legacy readback 单查询+11 表+--out+exit3 与 JS 一致 |
| 退出码（unified 0/1/3/4；legacy delete 0/1/4/9；readback 0/1/2/3；list 0/1/2） | PASS | 单测 + 独立 probe 场景全核 |
| 进程/文件/时间注入（无 SystemTime/Date.now） | PASS | 静态扫描 0 命中；时钟经 `Clock`；sleep/spawn/derived/tar/proc 均 trait |
| 外部依赖/不安全/panic | PASS | 无新 crate；无 unwrap/expect/panic/unsafe |
| DB 网关 fail-loud | PASS | 全部 `Unavailable*` 返回中文错误；二进制 DB 路径 exit1 不静默（真实 transport 另列 §4） |

### 1.6 测试质量评估

- **强**：`tools_cli9` 18 项覆盖 pure fixture、dry/commit/archive/derived/readback/退出码 3/4、legacy exit 2/3/9、安全红线；`tools_cli10` 逐字节 stdout/stderr/exit/files + cfg 紧凑 JSON + 推进时钟超时；`tools_cli11` pure 35 ops + sybil 文件/协议解析/稳定 generatedAt + machine 分页/写回校验；`tools_cli12` 17 ops；新 recorder 真实 JS 脚本 oracle。
- **弱/盲区（非阻塞，N11）**：① 无 `tools.exp_cleanup_cli` fixture（spec §6.1 建议项），主流程仅 Rust fake gateway 单测，无 JS 逐字 oracle；同缺 sybil/machine CLI oracle → B2 漏检；② `exp_cleanup_pure.json` 缺 MD5 padding 边界、正则特性（`\b`/lookahead/非法 `{m,n}`）、`before` 查询列锁（FakeGw 忽略 cols）；③ 未测：child 行数 >400/300 的分块批大小、legacy delete exit4/中途失败、归档复用行集不符、进程探针异常、派生超时、dry-run 零 mutating 调用断言、legacy readback 10-chunk；④ `tools_cli11`/`tools_cli12`/`exp_cleanup_pure` 用 `compare_json`（键序无关+1e-9 容差），键序由独立 raw 探针补强；⑤ `checkSanityGate` fixture 固定 `limits: None`，未覆盖 custom limits；⑥ sybil/machine 测试断言多为 `contains`/字段子集，未锁完整 note/文件字节。

## 2. Blocking（最小反例 / 期望 / 实测 / spec·JS 依据）

### B1. exp-cleanup `--match` / readback 自研正则引擎在有效 JS 正则上产生错误候选（破坏性选错实验）

- **位置**：`rust/crates/richer-cli/src/exp_cleanup_pure.rs:99-513`（`escape_node` `336-349` 把 `\b`/`\x`/`\u`/`\1` 一律当普通字符；`parse_atom` `239-267` 不支持 lookahead/backref；`try_parse_brace_quantifier` `190-238` 对 `{2,1}` 静默回落字面量；`Node::Any` `404-407` 只排除 `\n\r`）；消费方 `select_candidates`（`586-591`）、`exp_cleanup_legacy.rs:210,817`。JS 侧：`scripts/exp-cleanup.cjs:56`、`exp-cleanup-list.cjs:19`、`exp-cleanup-readback.cjs:27` 均为 `new RegExp(..., 'i')`。
- **最小反例（真实破坏性影响）**：实验行 `a: t31b-backup`、`b: t31`（均 backtest），`--match '^t31\b'`：

| 侧 | `selectCandidates` 候选 |
|---|---|
| JS（RegExp） | `[b]`（`t31`；`t31b-backup` 无词边界不匹配） |
| Rust 实测 | `[a]`（把 `\b` 当字面 `b` → 匹配 `^t31b`，选中 `t31b-backup`） |

  - 同族实测：`t(3)\1` JS 无命中、Rust 命中两个 `t31*`（反向误选）；`(?=t31)t31` JS 命中、Rust `SyntaxError: Nothing to repeat`（有效正则在 Rust 被拒）；`\x74`/`\u0074`/`\bt1` JS 匹配、Rust 不匹配；`a{2,1}` JS `SyntaxError: numbers out of order in {} quantifier`、Rust 静默接受；`.↵` U+2028 JS 不匹配、Rust 匹配。
  - `exp-cleanup --commit` 会按该候选集归档并**级联删除**，误选/漏选风险直接落在红线 1。
- **spec/JS 依据**：spec §2.12.1「`--match <正则>`（忽略大小写，作用于 `experiment_name.trim()`；非法正则 throw）」、§6.1 `tools.exp_cleanup_pure`（selectCandidates 正则）；JS `new RegExp(opts.match,'i')`。
- **修复建议**：补齐 JS 常用构造（`\b`/`\B`、`\xHH`/`\uHHHH`、`\1` 反向引用、lookaround、字符类范围顺序校验、`{m,n}` 逆序报错、`.` 排除 U+2028/2029），或对不支持语法 **fail-fast 拒绝**（不得当字面量静默解释）；若决定限定语法子集，须 Lead 签字登记 `divergence.json` 并在 CLI 文档明示+拒绝而不误解释。补 fixture/探针：`^t31\b`、`(?=t31)t31`、`t(3)\1`、`\x74`、`a{2,1}`；修正 `exp_cleanup_pure.rs:99` “(test only)” 误导注释。

### B2. sybil roster 生成的 note 少一字，`sybil-clusters.json` 与 JS 非逐字节一致

- **位置**：`rust/crates/richer-cli/src/daily_tools.rs:310` `pair 域结构隐身`；JS `scripts/build-sybil-clusters.cjs:246` `pair 域结构性隐身`。
- **最小反例**：同一 pair 缓存（Node `zlib.gzipSync`）+ 任意参数执行 `--commit`（或任意 commit 触发写盘）：

| 侧 | `config/rosters/sybil-clusters.json` 第 3 行（掩码 generatedAt） |
|---|---|
| JS | `…分发号通道(零买入纯卖 tokens>=50，pair 域结构性隐身) 连通分量 size>=3——…`（1232 字符） |
| Rust 实测 | `…分发号通道(零买入纯卖 tokens>=50，pair 域结构隐身) 连通分量 size>=3——…`（1231 字符） |

  - 除该字外 stdout/文件其余字节完全相同（程序化替换该字后 JS/Rust 文件相等）。daily step5 会 `git commit` 该文件，每次重建产生无意义字节差，且违反 spec「产物 JSON 1 空格+换行、输出逐字」。
- **spec/JS 依据**：spec §2.13.2 写 roster 产物/协议行；JS 行 246；`tools_cli11` 只断言子串未锁 note 导致漏检。
- **修复**：补“性”字；在 `tools_cli11` 断言完整 note（或增加 sybil CLI oracle fixture/recorder，覆盖提交产物字节）。

### B3. 引擎进程探针失败时 fail-open（安全红线未满足）

- **位置**：`rust/crates/richer-cli/src/exp_cleanup.rs:194-211` `RealProcProbe::list_engine_processes`：`Command::output()` 失败 `Err(_) => String::new()`；命令本身是 `bash -c "ps -eo pid,args | grep -E … | grep -v grep || true"`，即使 `ps`/`bash` 不存在或报错，stdout 仍可能为空且 stderr 被忽略；`exp_cleanup.rs:949-960` 与 `exp_cleanup_legacy.rs:176-183` 把空输出/无命中视为“无候选引擎进程”，继续 `--commit` 删除。
- **最小反例**：在无 `ps`（或 `bash` 不可用）环境执行 `--commit`：探针返回 `""` → `proc_hits` 为空 → 删除流程继续；若实际有 `node src/run-engine.js <candidate>` 在跑，将被漏检。
- **spec/JS 依据**：spec §2.12.1 红线「无候选的引擎进程（`ps ...` 且行含候选 id）」；JS `exp-cleanup.cjs:315` / `exp-cleanup-delete.cjs:33` 亦 `catch { procs = '' }`（基线同样的 fail-open 弱点）。任务红线检查项明确要求「进程探针 fail-closed」。
- **修复建议**：`ProcProbe` 返回 `Result<String, String>`（或至少区分“探针失败”与“空输出”），`RealProcProbe` 去掉 `|| true` 并检查退出码/stderr，失败时输出明确错误并中止（exit 1，不进入读取 leftRows/删除）；补“探针错误”单测。若为严格复刻 JS 基线而保留 fail-open，须 Lead/用户书面裁定并登记 `divergence.json`（建议同步修 JS 双端）。

## 3. 非阻塞遗留（建议随 B1–B3 或台账登记）

| 编号 | 遗留 | 最小反例 / 证据 | 建议 |
|---|---|---|---|
| N1 | 错误路径缺 JS `Error: ` 前缀/stack，部分错误文案不同：exp-cleanup/backtest-token-case/legacy/machine/sybil 均 `FATAL msg` vs JS `FATAL Error: msg\n at…`；JSON 解析/缺失文件（JS `ENOENT: no such file or directory, open '...'` vs Rust `No such file or directory (os error 2)`）、坏 gzip（Node zlib stack vs `gzip: stream too short`）、legacy list/readback 正则错误缺 `/i` 后缀（unified 有 `/i`） | 独立探针与 `tools_cli9`；batch2 N1/N2 同类 | 至少对齐首行 `Error: ` 前缀与常见错误文案；stack 差异登记 |
| N2 | fixtures/索引/台账未同步：`rust/fixtures/analysis/tools/index.json` 仍 13 文件/313 ops（新 4 文件未登记，total 应为 +61 ops+35 ops+17 ops+15 cases）；`docs/rust-migration/fixture-index.json` 仍 320 files 且 pending 仅 batch2；`ledger.json tools.cli` 仍写 batch2 unverified/T11/T12/T13 unsupported、commits 止于 924ee4cb；`README.md`、`test-matrix.json`、`active-surface.md` 未更新；`status.migrationStage` 仍 `M2-batch2`；`divergence.json` 未登记本批已知偏差（N3/N4、regex 若裁定限定、B3 若豁免） | 实读上述文件；master recorder `--check` 通过但只覆盖旧集 | PM 同步 index/fixture-index/ledger/README/test-matrix；提交 DIV 条目；`record-m3-tools-fixtures.cjs` 纳入新 4 fixtures 或明确独立 recorder 清单 |
| N3 | readback `all` 排序：unified/legacy Rust UTF-16 码元 vs JS `localeCompare(...,'zh')`；中文实验名顺序不同（`['测试','阿','abc','zzz','123']` → JS `[123,阿,测试,abc,zzz]` vs Rust `[123,abc,zzz,测试,阿]`） | 独立场景 `zh_readback` 仅 `all` 数组不同；模块头已注记为近似 | 引 ICU/本地化排序或登记 accepted divergence（仅展示字段，不影响安全/删除判定） |
| N4 | 并发语义：unified 串行执行（`--concurrency`/`--http-concurrency`/`--derived-concurrency` 仅校验与日志显示），JS 用 `runPool`/`Promise.all`；输出进度/派生完成顺序在 JS 非确定、Rust 固定；大清理耗时更长；legacy delete 三子表 JS 并行、Rust 逐表 | 源码 `exp_cleanup.rs:996-1137,1282-1415` vs JS `231/326/342/374/433`；模块头已注记串行 | 登记 divergence；大库/后续演练前可补并发或确认串行可接受 |
| N5 | `RealDerivedRunner` 缺 JS `execFile` 的 `timeout:300000` 与 `maxBuffer:64MB`；spawn 失败统一 code1/空 stderr；使用 `"node"` 非 `process.execPath` | 源码 `exp_cleanup.rs:230-259` vs JS `411` | 加超时（防子进程挂死拖住清理）；登记 |
| N6 | `RealEngineSpawner` 未做 detached/新进程组（JS `detached:true`，Node POSIX 实际 setsid）；子进程与 CLI 同进程组，终端/信号场景可能被连带 | 源码 `backtest_token_case.rs:118-146` vs JS `168`；spec 误述“JS 未显式 setsid” | 用 `setsid`/process_group(0) 或登记；修正 spec 表述 |
| N7 | `checkSanityGate` 的 `limits`/类型边界不符 JS：Rust 返回 `limits` 只含 5 个规范化数值字段（丢自定义键/字符串/null/undefined 原值）；`{minClusters:undefined}` JS 覆盖为 undefined（不拦）vs Rust 回落默认 20；`{minClusters:null}` JS null vs Rust 0；`build.written_wallets:"200"` JS `!==` 报不符、Rust 数值相等通过；`source_days:"14"` 同 | 独立 probe `csg_custom_limits_extra/string/null/undef/build_strings`；`tools_cli11` 固定 `limits: None` | 按 JS spread 语义实现并返回原对象（缺失键用默认）；build 字段按 JS 严格 `!==`（或统一 Number 前校验）；补 fixture ops。当前唯一调用方 step5 不传 limits、build 来自 `parse.js` 数值 → 生产暂不触发 |
| N8 | Value 域合成类型偏差：`buildRoster` 缺 `co`（JS coTokens NaN vs Rust 0）、字符串字段（JS 字符串拼接 vs Rust 数值）、无 `|` 的恶意 key（JS undefined 地址 vs Rust ""）、NaN followers 排序 tie-break；`semanticRosterKey` 传数组（JS 返回 key 串 vs Rust ""）；`withStableGeneratedAt` next 为数组；`selectCandidates` 数字 id keep 产生 ghost keep；`participant_profile` map 值为 null 视为 hit、`nowSec` 非有限未归 null | 独立 pure probe 差异列表 | 非真实 DB/cache 产物；建议入口校验或登记 Value 域差异；participant CLI 实现时确保 `nowSec` 有限、miss 不入 map |
| N9 | 目录创建/路径契约：sybil/machine `--commit`/`--write` Rust `create_dir_all` 而 JS 直接写（目录缺失 JS 报错）；JS 三脚本以 `__dirname` 锚 repo 根，Rust 统一 `RJ_ROOT`/cwd（spec §1.1 全局契约，须 cwd=repo 或设 RJ_ROOT）；relative RJ_ROOT 下 derived 脚本路径二次拼接风险 | 源码 `daily_tools.rs:348-352,602-606` vs JS `build-sybil:266`、`machine:77` | 文档注明运行需 cwd=repo 或 RJ_ROOT；如需严格 JS 目录缺失报错可对齐；亦登记 |
| N10 | backtest-token-case 边缘：`--pre-min`/`--post-min`/`--timeout-min` 末尾无值时 JS `Number(undefined)=NaN`（create 抛 RangeError / run 永不超时），Rust 回落默认 15/30/40；base config 缺 `config` 时 JS `JSON.parse(JSON.stringify(undefined))` 抛错 vs Rust 自定义防呆错；base block_time 非法错误文案不同 | 源码 `backtest_token_case.rs:492-512,540-550,667` vs JS `53-60,104-108` | 恶意/手误参数；补失败文案或登记 |
| N11 | 测试盲区（详见 §1.6）：无 `exp_cleanup_cli`/sybil CLI/machine CLI JS oracle fixture；MD5 padding 边界未入 fixture；正则特性未测；`--before` 列锁未断言；大行数批分块、legacy exit4/中途失败、归档不符、probe 异常、derived 超时、dry-run 零 mutating 调用、legacy readback 10-chunk 未测；`compare_json` 键序无关 | 见 §1.6 | 补上述回归/fixture，避免 B1/B2 类漏检 |
| N12 | 本批未交付/边界（非缺陷）：T7 `build-gmgn-wallet-profiles`/`gmgn-token-forensics`/`gmgn_client`（仅 `participant_profile` PP1 纯模块）；T13 `scan-copy-trade-clusters` CLI（仅 `copy-roster-build.js`→`build_roster` 纯模块）、`daily-model-update/run-daily.js`（OQ-7 边界；`lib/parse.js` 已迁）；T9 case-sync/`case_collection`；T10 `strategy_library` repo；全部 DB 工具二进制仍 `Unavailable*` 占位无 PostgREST transport；T11 `--run` 仍 spawn `node src/run-engine.js`（OQ-6 OPEN）；T12 派生导出仍以 `RealDerivedRunner` spawn JS `scripts/tmp-round-pnl.cjs`/`tmp-noconv-tokens.cjs`（符合基线 CLI 契约，后续去 JS 化需改接 Rust 工具） | 源码/ledger/spec §2.13.4/§5/§7 | 按剩余切片推进；真实网关接线时复核 trait 查询形状/列名/批大小 |

## 4. 验收边界与整体 M3 状态

- **本批已交付**：T12 `exp-cleanup` 一体 + `exp-cleanup-{list,archive,delete,readback}`（旧四步 exit 2/3/4/9、batch 300 差异保留）；T11 `backtest-token-case`（create/run/report + 15-case JS oracle）；T13 `build-sybil-clusters`（纯函数+CLI+协议行）、`build-machine-wallets-roster`（CLI+分页/写回校验）、`sybil-roster-utils` 与 `copy-roster-build` 纯函数；T7 `participant-profile` 纯模块（PP1）。
- **整体 M3 tools 未完成清单**：T7 GMGN 两 CLI + `richer-cli::gmgn_client` + `tools.gmgn_profiles_row/rate_limit/forensics_aggregate` fixtures；T9 `sync-case-collection` + `richer-analysis::case_collection`；T10 `strategy_library` 共享 repo；T13 `scan-copy-trade-clusters` 本体与 `run-daily/step5`（OQ-7 可保留 JS 调 Rust CLI）；全部 DB 工具真实 PostgREST transport（当前 trait+`Unavailable*`）；T11 `--run` Rust 引擎入口（OQ-6）；T12 派生导出切 Rust 工具；T14（M6）/T15（M4）不在本批。
- **OQ 状态**：OQ-5 的 `backtest-token-case --run` 不校验实验存在 quirk 已按默认复刻；OQ-6 OPEN 默认保留 JS run-engine spawn（本批沿用）；OQ-7 OPEN 接受默认（run-daily 不迁）；其余 OQ 与 spec 无冲突。
- **workspace 回归**：`cargo check --workspace --offline` PASS；`cargo test --workspace --offline` **1418 passed / 0 failed / 3 ignored** exit 0（仅既有 `richer-config` manifest warning 1 条）。
- **红线复核**：全程 `/tmp` 快照与临时目录；未连真实 DB/网络（无 `.env`/凭据）；未删/改实验；未改 JS/Rust 源码/spec/fixtures；未 commit；工作树仅新增本报告与既有并行 WIP。

## 5. 结论与最小闭合清单

- **本批已交付子集（commit `f37568ad`）：FAIL** —— B1（exp-cleanup 正则误选候选，破坏性风险）、B2（sybil roster note 少字，产物非逐字节）为明确阻断；B3（进程探针 fail-open）不满足安全红线（JS 基线同弱点，需 Lead 裁定双端 fail-closed 或书面豁免+登记）。其余主流程经独立 probe 证明与 JS 高度一致：exp-cleanup 16/17 场景 stdio+文件+退出码逐字节一致、旧四步全面一致、sybil/machine CLI 除上述单点外一致、backtest-token-case 15 cases 三方闭合、MD5 跨 padding 边界全过。
- **最小闭合清单（建议一次提交）**：
  1. B1：修复/拒绝不支持的 JS 正则构造（至少 `\b`/`\B`、lookahead、backref、`\x`/`\u`、`{m,n}` 逆序、字符类范围逆序、U+2028/2029）并在 `selectCandidates`/legacy list/readback 统一；新增 `^t31\b` 等 fixture/测试，锁“有效正则语义 + 非法正则 fail-fast”。
  2. B2：`daily_tools.rs:310` 补“性”字；加完整 note（及文件字节）断言或 sybil CLI oracle。
  3. B3：`ProcProbe` 改为可失败返回，探针异常/`ps` 不可用即中止；若坚持与 JS 基线一致，需 Lead 签字登记 divergence 并记录风险。
  4. 建议顺手：N7（checkSanityGate limits 语义+fixture）、N9 文档固定运行根、N10 参数边缘、N2（index/fixture-index/ledger/README/test-matrix/divergence PM 同步）、N11 补测试盲区（exp_cleanup_cli oracle、MD5 padding、before 列锁、批分块、legacy exit4、probe 异常、derived 超时）。
  5. 上述闭合且全量回归/recorder `--check` 复跑通过后可转 **PASS（交付子集）**；整体 M3/Gate 3 仍按 §4 剩余清单推进。
