# M3-T13 QA 独立验证报告：scan-copy-trade-clusters / daily 名单工具 / daily-parse

- **日期**：2026-12-25
- **结论**：**不通过（FAIL，1 项阻断 B1）**——其余维度全过；B1 修复并补 fixture 后可转 PASS。
- **验证对象**：commit `49fc08460`（实现提交 `d3b42b147`，merge 树）
- **隔离快照**：`/private/tmp/qa-m3-t13`（`git archive 49fc08460` 导出；全程未改 main 工作树代码/fixtures/spec；验证期间 main HEAD 被其它会话推进至 `456fc2cd`，本报告只针对 `49fc08460` 快照）
- **工具链**：Node `v23.4.0` / cargo `1.100.1` / rustc `1.100.1`；`CARGO_TARGET_DIR=/private/tmp/qa-m3-t13-target`、`CARGO_BUILD_JOBS=2`、`CARGO_INCREMENTAL=0`（磁盘曾满，清理了若干旧 QA target 目录）；临时 `node_modules` 只读软链 `/private/tmp/qa-w5-deps/node_modules` 已删除；独立探针脚本在 `/private/tmp/qa-m3-t13-probe`（不依赖研发单测/fixtures；JS oracle 直接执行真实 `scripts/*.cjs` / `scripts/daily-model-update/lib/parse.js`，Rust 通过临时 example 调用库函数/注入网关，example 已从快照清理）。

---

## 1. 阻断项

### B1（阻断）：`daily_parse` 写入行 classifier_version 为“全空白”时 Rust 未复刻 JS 正则回溯语义

协议正则（`scripts/daily-model-update/lib/parse.js`）：

```js
/^写入 token_profiles\s+(\d+)\s*行（source=offline,\s*([^）]+)）/m
```

- JS：`\s*` 与 `[^）]+` 都能消费空白；当 `source=offline,` 与 `）` 之间**只有空白**（如 `（source=offline, ）` / `（source=offline,\n）` / 含 BOM/U+2028 等）时，`\s*` 回溯让 `[^）]+` 吃掉一个空白字符，匹配成功，随后 `trim()` 得到 `classifier_version: ""`，`written` 正常解析。只有逗号后紧邻 `）`（零字符、无可回溯字符）才不匹配。
- Rust（`rust/crates/richer-cli/src/daily_parse.rs::match_write_line_at`）：先 `skip_ws` 吃掉所有空白，再要求 `）` 前剩余非空；全空白输入被判为不匹配，返回 `written:null, classifier_version:null`。

真实 CLI 复现：

```bash
printf '写入 token_profiles 7 行（source=offline, ）\n' | richer daily-parse token
# JS  : {"tokens":null,...,"written":7,"classifier_version":"","category_counts":{}}
# Rust: {"tokens":null,...,"written":null,"classifier_version":null,"category_counts":{}}
```

量化（独立 fuzz，同一输入分别喂 JS oracle 与 Rust `parse_token_profile_run`）：

| 数据集 | token | wallet | sybil-scan | sybil-build |
|---|---:|---:|---:|---:|
| 生成式 fuzz（seed 20261225，716 例/类） | **70 fail** | 0 | 0 | 0 |
| 生成式 fuzz2（seed 424242，2516 例/类） | **217 fail** | 0 | 0 | 0 |
| 变异 fuzz（1500 例/类） | **299 fail** | 0 | 0 | 0 |

所有失败均恰为 `written,classifier_version` 两键，根因全部同一：`（source=offline,<仅空白>）`。其余字段（tokens/ticks/fetch_ms/category_counts）一致。三轮合计 18,928 例（4 kind），其中 token 586 fail、其余 3 kind 0 fail。

- **修复建议**（与 JS 逐位等价）：`strip_at("行（source=offline,")` 后取到首个 `）` 前的**原文** `raw`；`raw` 为空 → `None`；`raw` 非空 → `Some(trim_js(raw))`（全空白自然得到 `""`，混合空白/文本得到 trim 后版本）。
- **测试/合同同步**：新增 fixture op（如 `dp_token_write_ws_only_version`：`写入 token_profiles 7 行（source=offline, \n）` → `written:7, classifier_version:""`）；spec §2.13 / §6.1 的“空版本 `）` 不匹配”应明确为“逗号与 `）` 之间零字符不匹配；仅空白可匹配且 trim 后为空串”。
- **影响判断**：真实 `build-token-profiles` 输出恒为 `bsc-v3` 等非空版本，生产路径不受实际影响；但这是未登记的 JS oracle 语义偏差（fuzz 命中率约 10% 的 token 生成用例），M3 T13 的“按 JS 正则语义重写”契约未完全闭合，故列阻断。若 Lead 裁定接受该行为，须正式登记 divergence/OQ-5 并同步 spec 与 fixture。

---

## 2. 通过项（独立验证）

### 2.1 编译 / 回归 / 静态纪律

- `cargo test -p richer-cli -p richer-analysis --offline`：**340 passed / 0 failed / 0 ignored（53 suites）**。
  - 说明：首轮 `tools_cli7::strategy_cli_js_oracle_parity` 因快照缺未跟踪文件 `config/strategy-packs/trading-standard-v1.json` 失败（预期既有环境缺口）；按指示只读复制 main 该文件到快照后全绿；验证完已删除复制文件与目录。
  - 新增/相关测试全过：`copy_scan_units` 5、`tools_cli14_daily` 9、`tools_cli11_roster` 5、`tools_cli4` 3（含 daily_parse fixture）。
- `RUSTFLAGS="-D warnings" cargo check -p richer-cli -p richer-analysis --offline`：**exit 0，0 warning**。
- 静态纪律（5 个生产文件 `copy_scan.rs` / `roster.rs` / `scan_copy.rs` / `daily_tools.rs` / `daily_parse.rs`）：
  - 无 `unwrap()` / `expect()` / `panic!` / `unreachable!` / `todo!` / `unimplemented!`；
  - 无真实 DB/网络/reqwest/TcpStream/http；
  - 无宿主绝对路径；
  - `daily_tools.rs` 已移除 `create_dir_all`（父目录缺失对齐 JS exit 1 零写）；`scan_copy.rs` 保留 2 处 `create_dir_all` 对应 JS `dumpPairs` / `--commit` 的 `mkdirSync(...,{recursive:true})`；
  - 实现提交未新增 Cargo 依赖（`d3b42b147` 未改 Cargo.toml/Cargo.lock；merge 树上的 Cargo.lock 差异来自其它分支基线）。

### 2.2 纯函数独立对拍（JS 真实源码 oracle ↔ Rust 库函数）

自写探针：60 scan ops + 116 roster ops 全过（0 diff）；另 10 条补充边界 ops 9 过、1 条命中已登记的非真实输入域偏差（见下）：

- **scan-copy pure**（`scan_pure_oracle.cjs`，vm 抽取真实脚本函数 + fake fs/zlib）：`pass1` Map 插入序/minTokens 边界；`pass2` 首买最小块+同块保先遇 bnb、末卖最大块、块窗 5/6、等额 1.25 恰线、同步卖 8/9、同块无方向、laterB 语义原样、inactive 过滤、`toLocaleString` 日志；`report` 三锚全集 + FLY 命中顺序；`dumpPairs` payload/meta 扩散键序/flyBuyers/walletCount/walletsStats 过滤；`loadPairsCache` Map 去重保首位置取末值、meta 缺失 flyBuyers 的 `undefined 个 FLY 买家` 字符串拼接 quirk、meta=null TypeError。
- **roster pure**（直接 require 真实 `copy-roster-build.js` / `sybil-roster-utils.cjs` / `build-sybil-clusters.cjs`）：`buildClustersFromPairs` and/or 模式/阈值恰线/连通分量排序/分发号/old cache/重复 pair 键/空 k/非法 k；`semanticRosterKey` 数组/undefined/NaN/缺失键；`withStableGeneratedAt` 语义未变保留旧时间/prev 非对象/next 数组；`diffRosters` 大小写/重复/截断样本/churn 四舍五入；`checkSanityGate` limits 扩散原值与自定义键、字符串/null/bool 比较、严格 `!==`、关系比较、churn 50% 恰线（> 才拒）、prev 真值门（false/0/""/"x"/[]）；`buildRoster` 字符串统计 `+` 拼接、缺 co→NaN、Math.max NaN 传播、排序 tie、救援边/跳数/极强边 0.8 恰线、leader/member/rescued 标记与顺序。
- 已知非真实输入域偏差复现（spec §2.13.5 第 4 项）：`walletsStat` 为数组时 JS 把索引 `'0'` 当分发号输出，Rust 仅处理 Object 返回空；属已登记文档化边角，非阻断。

### 2.3 CLI 端到端独立对拍（真实 JS 脚本 ↔ Rust 注入网关/文件）

自写独立 runner（不复用研发 sandbox/fixtures）**89 cases 全部通过**：exit code、stdout 逐字节（根路径归一化）、落盘文件字节（`.gz` 比较解压 payload）、网关查询序列（afterId/sinceIso/limit 及 JS 侧 table/select/order 形状）全一致。

- **scan-copy-trade-clusters**（fresh dry/commit、矩阵 v3、终版、救援、Top20/fullReport、未知参数）：
  - 参数/范围：`--min-tokens/--block-win/--sell-win/--co-token-thr/--min-followers/--extreme-co/--extreme-ratio/--rescue-hops/--no-orphan-rescue/--member-needs-leader/--sell-sync-thr/--even-thr` 组合；`--days` 缺值回落 14、`--days 0`、`--days abc`/`--days --commit`（模块顶层 RangeError，stdout 空、exit 1）；NaN 阈值 commit 写入 params `null`（JSON.stringify 一致）；`--help` / `-h` exit 0 无网关无写。
  - 取数/分页：探针查询 + 主循环重复首查（代理验证 500 页进度行 `[拉取] 500000 行（内存 500000），0.0 min`，合成 500001 行）；1001 行两页；恰好 1000 行空页 `data[-1].id` TypeError quirk（3 次查询后 FATAL exit 1）；探测失败退全表 + 内存时间过滤；主查询错误/全错 FATAL；尘过滤后空数据 `空数据，中止` exit 1；`--from-cache` 不触 DB。
  - 锚门/落盘：dry-run 不检查锚 exit 0；`--commit` 锚未命中 exit 1 且只写 cache 不写 roster；三锚命中写 `copy-wallet-roster.json`（2 空格、**无末尾换行**、params 取 meta、generatedAt 固定时钟逐字节相同）；`--from-cache` 旧 meta（缺 flyBuyers/wallets）、缺 days/params 字段（undefined 键省略）、meta=null、pairs 空、重复 pair 键、`flyBuyers` 字符串按字符 Set 语义、坏 gzip/坏 JSON/ENOENT。
  - 缓存 payload：解压后与 JS 逐字节一致；meta 键序 `days,minTokens,blockWin,sellWin,flyBuyers,walletCount,pairCount,wallets`。
- **build-machine-wallets-roster**：
  - dry/write、prev.version 数字递增、字符串 `"12"+1=121`、prev.version 0→1、prev 无 wallets、prev 钱包大写 lower、prev 非法 JSON；新增/删除计数、note 文案、落盘 2 空格+换行逐字节；`--version 0/0x10/abc`/`--version` 无值（`true→1`）、`--date` 无值（`"true"`）、`--date --write`、`--write false/TRUE/true`、`--write --version 5`；`--version abc` 写完 null 后回读校验失败 exit 1（文件存在且字节一致）；父目录缺失 exit 1 零写；非法地址/DB 错误 exit 1；空表/仅 wash_trader；tags 大小写/非数组/null/重复地址；1001/2000 行 keyset 分页查询与计数。
- **build-sybil-clusters**：
  - and/or 与自定义阈值、一/二档边界、非法模式（先于读缓存校验）、缺缓存、空 pairs/非数组 pairs、老缓存警告、meta 缺 days（`days=?`/sourceDays null）、`wallets:{}`（`0 个`）、meta 整体缺失；`--edge-mode` 缺值回落 and、`--co-thr --commit` 缺值回落默认且 commit 生效；非数参数回落默认；父目录缺失 commit exit 1 零写（stdout 摘要仍打）；坏 gzip/坏 JSON；重复 pair 键 audit `maxCo/pairs` 取末值。
  - `note` 与 JS 逐字节（含动态 `edgeMode/coThr/tier2Co`、硬编码 `tokens>=50`）；落盘 1 空格+换行；语义未变保留 prev.generatedAt（prev 含额外键/不同 generatedAt）、语义变化/prev generatedAt 空串用当前时间；固定时钟下提交文件字节一致。
- **真实二进制冒烟**：`richer scan-copy-trade-clusters --help` / `--from-cache` / fresh 占位（先 `[形状] ... 退全表` 再 `FATAL: Error: ...` exit 1 零写）；`build-sybil-clusters` 实跑 rc0；`build-machine-wallets-roster` 未注入网关 fail-loud rc1；`daily-parse` 四 kind 正例与未知 kind exit 2；`status` 含新子命令、`--help` 含 scan-copy（注：`status.migrationStage` 仍 `M2-batch2`，非本卡引入）。

### 2.4 Fixtures / recorder / 元数据

- 新 4 fixtures + 修改 2 fixtures（`roster_pure.json` 35→40 ops，`daily_parse.json` 16→30 ops）+ 其余 18 个仅 `specSha256` 同步：
  - `copy_scan_pure.json` 16 ops（20653 B，sha `1f063d68bd6b4f33…`）
  - `scan_copy_trade_clusters_cli.json` 15 cases（266506 B，sha `0c95b4536794c883…`）
  - `build_sybil_clusters_cli.json` 10 cases（25332 B，sha `511c970930358c25…`）
  - `build_machine_wallets_roster_cli.json` 7 cases（170853 B，sha `6ccc9afe58f6f131…`）
  - `roster_pure.json` 40 ops（134231 B，sha `e1a3c8bcb768a6d8…`）
  - `daily_parse.json` 30 ops（19629 B，sha `f2255309caa1d4d1…`）
- 独立重算 `index.json`：24 files / 530 ops / 530 expectIds / 180 cases / totalFixtureFiles 24 全部自洽；每个 fixture 的 sha256/bytes/opCount/caseCount/expectIds/caseIds 与文件实算一致；specSha256 `d273584c1d4a1750…` 与 `analysis-tools.md` 实算一致；全 fixture 内 `sourceSha256` 路径与当前快照文件哈希 0 mismatch；无 `divergence` 字段；新 4 fixtures + 新增 ops 无宿主绝对路径（`daily_parse.json` 中 `/home/ubuntu/...` 仅存在于 3 个 pre-existing 旧 ops，非 T13 新增）。
- Recorder `--check`（全部 m3-tools 相关）rc=0：
  - 无需 `NODE_PATH`：`record-m3-tools-daily-fixtures.cjs`（4 fixtures 字节一致）、`record-m3-tools-case-sync-fixtures.cjs`（18 cases）、`record-m3-tools-fixtures.cjs`（master：`6 op fixtures + 6 CLI cases + index 字节一致（530 ops / 530 expectIds / 24 files）`）、`m3-tools-batch2-fixtures.cjs`、`m3-tools-btc-fixtures.cjs`、`m3-tools-exp-cleanup-fixtures.cjs`、`m3-tools-gmgn-fixtures.cjs`、`m3-tools-pp-fixtures.cjs`、`m3-tools-roster-fixtures.cjs`（40 ops）、`m3-tools-strategy-fixtures.cjs`、`m3-tools-pack-snapshot.cjs`。
  - **需 `NODE_PATH` 的 3 项**（无 symlink 直接运行会 MISMATCH/MODULE_NOT_FOUND，设 `NODE_PATH=/private/tmp/qa-w5-deps/node_modules` 后全 rc=0）：`m3-tools-noconv-fixtures.cjs`、`m3-tools-strategy-cli-fixtures.cjs`、`record-m3-tools-cli-fixtures.cjs`（含 cross-path isolated copy）。

### 2.5 规格 §2.13.5 一致性

- §2.13.5 所列 Rust 落点/trait/占位网关/参数/输出协议/退出码/已知偏差候选与实现及实测一致（除 B1 所揭示的“空版本”边界措辞需精确化：零字符不匹配、仅空白按 JS 匹配且 trim 为空）。
- OQ-7 默认保持：`run-daily.js` cron/git/model_iteration_metrics 未迁，仅锁 `lib/parse.js` 协议与子工具 stdout。

---

## 3. 非阻塞项 / 已知偏差（均已登记或属同类）

1. **gzip 压缩字节差**：同一 2888 B cache payload，Node gzip 397 B / Rust gzip 487 B；解压 payload 逐字节一致。小 payload 两边 `[缓存] ... MB` 均 `0.0`；大 payload 压缩体积差异可能使末位 MB 不同（spec §2.13.5 候选 1）。
2. **错误 stderr 文案/栈**（exit code、stdout、落盘文件均已对齐）：
   - `--days abc/--days --commit`：JS 顶层未捕获带栈首行与源码片段；Rust 仅 `RangeError: Invalid time value`（候选 2/3）。
   - scan 缓存缺失：首行逐字相同，JS 多 `errno/code/path` 行；Rust 无（候选 3）。
   - 坏 gzip / 坏 JSON / 机器 prev 坏 JSON：同为 exit 1 零写，JS 为 `incorrect header check` / V8 JSON SyntaxError 文案（含栈），Rust 为 `gzip: invalid magic` / 自研 JSON 错误文案（同类错误文本差）。
   - machine 非法地址/DB 错误/写回校验失败：JS `FATAL Error: ...`（带栈）vs Rust `FATAL ...`（候选 3/N1）。
   - machine/sybil 父目录缺失：JS `ENOENT: ...`（含栈）vs Rust OS error 文本（spec 明确登记为候选 3）。
   - sybil 坏 gzip/坏 JSON/父目录缺失：JS uncaught 原始 Error 栈 vs Rust 单行错误（无 `FATAL`，与 JS 一致无前缀；文案同类差）。
3. `walletsStat` 数组形态、`buildRoster` 非 `a|b` key 等非真实输入域：spec §2.13.5 候选 4 已登记；本次复现 `walletsStat` 数组差异（JS 输出索引分发号 vs Rust 空），非阻断。
4. `richer status` 的 `migrationStage` 仍为 `M2-batch2`（既有状态文案，非 T13 改动范围）；`status.subcommands`/`--help` 已含 `scan-copy-trade-clusters`。

## 4. 剩余缺口（接受默认/后续）

- **OQ-7**：`scripts/daily-model-update/run-daily.js` 编排/cron/git commit/push/`model_iteration_metrics` 不迁；后续可由 JS 编排调用 Rust CLI（stdout 协议已逐字节锁定）。
- **真实 transport 占位**：
  - `richer-cli scan-copy-trade-clusters` fresh 路径 `UnavailableCopyScanGateway` 占位 fail-loud（先按 JS 打印 `[形状] ... 退全表` 行再 `FATAL` exit 1）；`--from-cache` 可端到端。生产 14 天重扫需宿主注入 `CopyScanGateway`（或后续接 PostgREST）。
  - `build-machine-wallets-roster` `UnavailableMachineRosterGateway` 占位 fail-loud；需宿主注入 `MachineRosterGateway`。
  - 探针 30s `Promise.race` 超时由宿主网关负责，Rust 同步调用不内置计时器（spec 已注）。
- **B1 修正后待补**：daily_parse whitespace-only version 语义对齐 + fixture/回归用例 + spec 措辞同步；如不修须走 divergence/OQ-5 正式登记。

---

## 5. 最终裁定建议

- **T13 当前不 PASS**：唯一阻断 **B1**（daily_parse 写入行全空白 classifier_version 回溯语义与 JS 不一致，独立 fuzz 在 token kind 命中 70/716、217/2516、299/1500，均同一根因）。
- 修复 `match_write_line_at`（按 raw 非空→trim 语义）并补 1 条 fixture/fuzz 边界后，其余已验证面（回归 340/0、0 warning、scan/roster 纯函数 176 ops + 补充边界、CLI 89 cases 逐字节、fixtures/index/recorders 全绿、静态纪律与 OQ-7 边界）均满足 PASS 条件。

### 复现入口（快照与探针位于 `/private/tmp`，非仓库）

```bash
# 回归 / warning
cd /private/tmp/qa-m3-t13/rust && \
  CARGO_TARGET_DIR=/private/tmp/qa-m3-t13-target CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0 \
  cargo test -p richer-cli -p richer-analysis --offline
# 纯函数 / CLI 独立对拍（探针目录）
/private/tmp/qa-m3-t13-target/debug/examples/qa_pure_probe /private/tmp/qa-m3-t13-probe/scan_pure_ops.json
node /private/tmp/qa-m3-t13-probe/cli_oracle_runner.cjs
# daily parse fuzz（B1 复现）
/private/tmp/qa-m3-t13-target/debug/examples/qa_cli_probe parse-batch token \
  /private/tmp/qa-m3-t13-probe/fuzz/inputs_token.json
printf '写入 token_profiles 7 行（source=offline, ）\n' | \
  /private/tmp/qa-m3-t13-target/debug/richer daily-parse token
# fixtures/index 独立重算（脚本见探针说明，index 自洽 24/530/180；recorders --check 全 0）
```
