# QA 独立验证报告：M3 tools fixtures specSha 同步 + DIV-M3-TOOLS-005 + 文档残余（`f38944729` / 分支 `chore/m3-specsha-sync` @ `80ad5f2b0`）

- 验证人：rm-qa（独立验证；独立 probe + 独立 tamper，不只看提交说明）
- 日期：2026-12-25
- 被测提交：main `f389447296693c99bde7a5767bd38ef5e9a8257a`（双父合并：第一父 `04971dfca74432525375c485541c4fad5ed71a3e`，第二父 `80ad5f2b0755d45d7f09e3d28a9c07f289d49940`；分支底座 `de55a62ab18228d92e2e2fb8d1f784056f5817bc`）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m3-specsha f38944729`；报告分支 `qa/m3-specsha-sync`（基于 `f38944729`，只提交本报告，不 push）
- 环境：macOS Darwin 24.1.0（arm64）；`Node v23.4.0`；`rustc`/`cargo` 1.100.1；`cargo --offline`；零 DB/零外部网络/零真实 key/零实验；临时复制主仓未跟踪 `config/strategy-packs/trading-standard-v1.json`（180K，跑完已删除），`CARGO_TARGET_DIR=/private/tmp/qa-m3-target`（测完已删除）；未改 main、未 push、未碰 Desktop 仓库。
- **结论：PASS（范围限定：M3 tools fixtures specSha 元数据同步、DIV-M3-TOOLS-005 登记、§2.7.3/§9A/§9B 与 README/ledger/scripts README 文档修订、同步脚本行为；不构成 Gate 3 完成或审批结论）**。阻断项 B=0；非阻断发现见 §8（N1/N2/N3/N4）。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 合并拓扑/范围 | PASS | 32 文件变更全部位于 `docs/rust-migration/`、`rust/fixtures/analysis/tools/`、`scripts/rust-parity/`；无生产 Rust/Cargo 文件；`80ad5f2b0` 与合并 `f38944729` 在全部 M3 目标文件上逐字节相同（差异仅 README 合并 main 侧 M5 更新等 4 文件） |
| 24 tools fixture 语义零改动 | PASS | 逐文件 `git diff --numstat` 均 `1/1`；独立 JSON 结构 diff 仅 top-level `specSha256` 变化；`cases`/`ops`/`expect`/`sourceSha256`/其余键不变；24 文件字节数与父提交完全一致；无 `bytes` 字段（`bytes` 只在 index/fixture-index） |
| `tools/index.json` | PASS | 仅 `specSha256` + 24 条目 `sha256`/`bytes` 变化（25/25 行）；计数 535 ops / 535 expectIds / 180 cases / 24 files 不变且与条目求和一致；24 条 `sha256`/`bytes` 与磁盘逐一相符 |
| `fixture-index.json` | PASS | 759 条中仅 24 条 tools 条目变化（`specSha256`/`sha256`/`indexRecordedSha256`，`sha256MatchesIndex=true`）；其余 735 条逐键不变；顶层仅 `notes[3]` 与 `qaStatusByGroup['tools/analysis-tools']` 表述更新，`stats` 不变；全量 759 条 sha256/bytes 与磁盘 0 错配 |
| spec sha256 独立复核 | PASS | `shasum -a 256 docs/rust-migration/specs/tools/analysis-tools.md` = `d38aaa86f67ce1f05809400c91721049d62faf63a30da78bbb920a574a770663`；24 fixtures + index + fixture-index 24 条全部等于该值 |
| 同步脚本 `sync-m3-tools-specsha.cjs` | PASS | 仅 `fs/os/path/crypto` 导入，零网络/零子进程；`--check` exit0 OK、`--self-test` exit0 PASS；隔离副本 S0–S6 tamper 检出/修复符合预期；两次 apply 确定性逐字节一致；不改非 tools 条目/cases |
| DIV-M3-TOOLS-005 | PASS | `divergence.json` 51→52 条，既有 51 条逐键未变；新增条目键形（id/module/commit/summary/status）与既有 52 条一致；status=`accepted-lead` 且引用 `qa-m3-real-transport-write-verification.md`；commit `bd3c852eb (701086041)` 为 `f38944729` 祖先；spec §9A 风险项指向该 DIV |
| 文档 | PASS（附 N1/N2） | spec §2.7.3 dotenv 描述与 `richer_core::dotenv` 源码/测试及 M5 follow-up QA B1/B2 一致；§9A/§9B 的「specSha 待重录」等表述已更新；README/ledger/scripts README 写库+GMGN QA PASS 且注明范围限定/不构成 Gate 3/PM r6 统一；`test-matrix.json` 未改（PM r6 待办，N2）；少量旧章节标题/遗留句仍写「待 QA」（N1） |
| 测试 | PASS | `cargo test --manifest-path … -p richer-cli -p richer-analysis --offline`：**61 个 result 行（59 test binaries + 2 Doc-tests harness），452 passed / 0 failed / 0 ignored，exit 0**；16 个 tools 相关二进制 100 tests 全绿；`m3_prod_write_gateways` 15、`m3_prod_case_sync_e2e` 4、`m3_prod_exp_cleanup_e2e` 5、`m3_prod_gateways` 25 全绿；`RUSTFLAGS="-D warnings" cargo check --tests --offline` exit 0、0 warning |
| JSON / 磁盘一致性 | PASS | 全仓 1554 个已跟踪 JSON `JSON.parse` 全成功（0 bad）；本次 28 个变更 JSON 全成功；fixture-index 759 条全量 sha256/bytes 核对 0 错配 |
| 残余诚实核对 | PASS | 3 个 recorder `--check` 在本环境确实 exit1，根因分别为缺 `ws`/`dotenv`/`axios`（独立探针确认）；真实 182 冒烟/Jev 入口/W4/Gate 3 未做且文档如实声明、未宣称 Gate 3 完成 |
| **Gate 3** | **未完成/未宣称** | 文档明确「不构成 Gate 3」「待用户审批」；仅 M0 approved |

## 1. 环境、提交与合并拓扑

```text
被测合并：f389447296693c99bde7a5767bd38ef5e9a8257a
父提交：  04971dfca74432525375c485541c4fad5ed71a3e (main) + 80ad5f2b0755d45d7f09e3d28a9c07f289d49940 (chore/m3-specsha-sync)
merge base：de55a62ab18228d92e2e2fb8d1f784056f5817bc
合并相对第一父(04971dfca)：32 文件（31 M + 1 A `scripts/rust-parity/sync-m3-tools-specsha.cjs`），全部在 docs/rust-migration/、rust/fixtures/analysis/tools/、scripts/rust-parity/
80ad5f2b0 相对其父(de55a62ab)：同为 32 文件，范围外 0 文件
80ad5f2b0 与合并 f38944729 在 M3 目标文件（divergence/fixture-index/ledger/spec/tools fixtures/scripts/rust-parity）上逐字节相同；两者差异仅 README（合并保留 main 侧 M5 QA 更新）、M5 QA 报告、external-market/traders-live spec 4 文件（来自 main 侧，非本分支改动）
worktree：/private/tmp/qa-m3-specsha（detached f38944729 → 报告分支 qa/m3-specsha-sync）
```

- 本报告未触碰 main；全部编译/测试/probe 在隔离 worktree 或 `/private/tmp` 临时副本运行。
- 临时复制主仓未跟踪 `config/strategy-packs/trading-standard-v1.json` 供既有 CLI oracle 测试使用（任务允许），测试结束后 `rm -rf config/strategy-packs`；`CARGO_TARGET_DIR` 在 `/private/tmp/qa-m3-target`，测后删除；worktree 内无残留构建产物。

## 2. 语义零改动核对（独立 probe，不依赖提交说明）

独立 Python probe（`/private/tmp/qa-probes/probe.py`，基于 `git show 04971dfca:<path>` 与磁盘/HEAD 逐键比较）：

### 2.1 24 个 tools fixture
- `git diff --name-only 04971dfca f38944729 -- rust/fixtures/analysis/tools` 共 25 文件（24 fixture + `index.json`）；24 个 fixture 的 `git diff --numstat` 全部为 `1 1`（仅一行替换）。
- JSON 结构比较：24/24 fixture 顶层键集相同，唯一变化键为 `specSha256`，且全部等于当前 spec 实际 sha256 `d38aaa86f67ce1f05809400c91721049d62faf63a30da78bbb920a574a770663`（`shasum -a 256` 独立复核）。
- `cases`/`ops`/`expect`/`sourceSha256`/`encoding`/`fixtureId`/`clock` 等所有非 `specSha256` 字段逐键相等（`probe.py` `changed == ['specSha256']` 断言全部通过）。
- **bytes 核对**：24 个 fixture 本身**没有 `bytes` 字段**（`has_bytes_field=False`；`bytes` 只存在于 `tools/index.json` 与 `fixture-index.json`）。由于旧/新 `specSha256` 均为 64 hex，24 个 fixture 文件字节数逐文件与父提交完全相同（全 25 文件含 index 合计 4,559,655 bytes old==new，`size-changed files: []`）。

### 2.2 `rust/fixtures/analysis/tools/index.json`
- `git diff --numstat` = `25/25`（1 行 top-level `specSha256` + 24 个 fixture 的 `sha256` 与 `bytes` 行）。
- 独立结构 diff：顶层仅 `specSha256` 变化（`6e7931f6…` → `d38aaa86…`）；`fixtures[]` 24 条中仅 `sha256`/`bytes` 变化，其余键（`id`/`file`/`description`/`kind`/`opCount`/`expectIds`）逐键不变。
- 计数未变：`totalOps=535`、`totalExpectIds=535`、`totalCases=180`、`totalFixtureFiles=24`；条目求和 `ΣopCount=535`、`Σlen(expectIds)=535` 与顶层一致。
- 24 条 `sha256`/`bytes` 与磁盘实际 `sha256`/`wc -c` 全部相符（独立 Python 复算）。

### 2.3 `docs/rust-migration/fixture-index.json`
- 759 条 `smallFixtures` 中仅 24 条 tools 条目变化；变化键集合恰为 `{specSha256, sha256, indexRecordedSha256}`（全部 24 条）；`bytes` 未变（因为 fixture 字节数未变）且与磁盘一致；`sha256MatchesIndex` 保持 `true`。
- 其余 735 条非 tools 条目逐键完全相同（含顺序/字段/值）；`stats`、`largeFixtures`（2）、`pendingWipFixtures`（0）、`schemaVersion`/`generatedAt`/`baselineCommit`/`rule` 未变。
- 顶层文本仅 `notes[3]`（M3 tools 说明：specSha 由 `6e7931f6…` 改 `d38aaa86…`、写库/GMGN QA PASS scope-limited）与 `qaStatusByGroup["tools/analysis-tools"]`（同步 QA PASS/scope-limited/PM r6 表述）更新。
- 独立全量磁盘校验：759/759 条 `sha256`/`bytes`/`indexRecordedSha256`/`sha256MatchesIndex` 全部一致，0 mismatch。

### 2.4 全部 JSON
- 工作树全部已跟踪 `*.json` 1554 个文件 `JSON.parse` 全部成功（0 bad）；本次变更涉及的 28 个 JSON 全部成功。

## 3. 同步脚本 `scripts/rust-parity/sync-m3-tools-specsha.cjs`

### 3.1 静态审查
- 仅 `require('fs' | 'os' | 'path' | 'crypto')`（无 `http`/`https`/`fetch`/`child_process`/`net`/`tls`），零网络、零 DB、零 node_modules。
- 行为：计算当前 spec sha256 → 24 fixture 仅覆写 top-level `specSha256`（并断言其余内容不变、原文件必须是 `JSON.stringify(indent=2)+NL`，否则 fail-loud）→ `tools/index.json` 重算 24 条 `sha256`/`bytes` 并断言除允许键外语义不变 → `fixture-index.json` 仅改 tools 24 条并断言非 tools 条目/顶层其他键不变 → apply 后全量 `verifyFullFixtureIndex`（759 条 `sha256`/`bytes`/`specSha256`/`sha256MatchesIndex`）→ 再 re-plan 断言幂等。
- `--root` 可定向副本；未知参数/`--apply`+`--check` 互斥 exit 2；结构异常或格式非规范 exit 1 fail-loud。

### 3.2 工作树独立运行
```text
$ node scripts/rust-parity/sync-m3-tools-specsha.cjs --check
OK --check：24 tools fixtures + index + fixture-index 全量 759 条目 sha256/bytes 与磁盘一致（spec sha256=d38aaa86f67ce1f05809400c91721049d62faf63a30da78bbb920a574a770663）
EXIT=0

$ node scripts/rust-parity/sync-m3-tools-specsha.cjs --self-test
OK self-test：24 fixtures 漂移检出 → apply → 校验干净 → tamper 修复（6bb10c66b89f…）
EXIT=0
```

### 3.3 独立 tamper（隔离副本 `/private/tmp/qa-m3-tamper`，独立 `--root`，不改工作树）

| 场景 | 注入 | `--check` | apply 修复 | 修复后 `--check` |
|---|---|---|---|---|
| S0 干净 | 无 | exit0 OK | exit0，写入 0 文件（幂等） | exit0 OK |
| S1 fixture specSha 回退旧值 | `buy_point_lib.json` `specSha256`→`6e7931f6…` | exit1，3 项（fixture specSha + fixture-index sha/indexRecordedSha） | exit0，1 fixture 更新（写入 1 文件） | exit0 OK |
| S2 篡改 fixture 语义内容 | `buy_point_lib.json` `ops[0].Tampered=true` | exit1，5 项（index 元数据 + fixture-index bytes/sha/indexRecordedSha） | exit0，重算 index/fixture-index 的 sha/bytes（写入 2 文件；**不改 fixture 内容**） | exit0 OK；fixture 自身 sha 前后不变、篡改标志仍在 |
| S3 篡改 `tools/index.json` 条目 sha | `fixtures[0].sha256`→`0×64` | exit1，1 项 | exit0，仅重写 index（1 文件） | exit0 OK |
| S4 篡改 `fixture-index.json` tools 条目 | `smallFixtures[0].sha256`/`specSha256` 改脏值 | exit1，3 项 | exit0，仅重写 fixture-index（1 文件） | exit0 OK |
| S5 篡改**非 tools** 条目 | 第一个非 tools 条目 `sha256`→`a×64` | exit1，1 项（全量校验捕获） | **exit1 拒绝**（`FATAL apply 后全量 fixture-index 校验失败`），非 tools 条目保持脏值（未被脚本修改） | — |
| S6 specSha 单字段 tamper | `buy_point_lib.json` `specSha256`→`1×64` | — | exit0，1 fixture 更新 | 去除 `specSha256` 后的语义哈希前后相同（`6e1c96b3…`） |

- **确定性/幂等**：在副本中给 spec 追加一行后连续两次独立执行 apply，均输出「24 fixtures 更新 + index 更新 + fixture-index 更新，写入 26 文件」，两次运行全部 27 个受影响文件 `shasum -a 256` 逐字节一致（`diff -q` 无差异）；第三次 `--check` exit0。
- 不修改非 tools 条目/不改变 cases：S5 + S6 + 结构 diff 三重确认。
- **口径提醒（N3）**：该脚本是元数据一致性同步器，不是 fixture 语义内容校验器；S2 表明 fixture 内容被改后 `--check` 会检出，但 `apply` 会把新内容哈希写进索引而非恢复旧内容。属脚本声明职责范围内行为，不阻断。

## 4. Divergence：`DIV-M3-TOOLS-005`

- `git diff 04971dfca f38944729 -- docs/rust-migration/divergence.json` 仅 +7 行（新增 1 条目，无既有行改动）。
- 独立结构 diff：`entries` 51→52；`entries[:-1]` 与父提交 51 条逐键完全相同（无任何意外 divergence 改动）；顶层 `schemaVersion`/`baselineCommit`/`baselineTag`/`rule` 未变。
- 新增条目（52 条中的键形全部为 `commit/id/module/status/summary`，与本条一致）：
```json
{
  "id": "DIV-M3-TOOLS-005",
  "module": "richer-cli/exp-cleanup execution concurrency",
  "commit": "bd3c852eb (701086041)",
  "summary": "exp-cleanup unified + legacy four-step execute candidate pre-stats, fetchAllExperiments, child delete loops, trades/stats and derived export sequentially (deterministic order); JS uses bounded concurrency pools (http-concurrency/derived-concurrency). Deletion set, subtable-before-experiment ordering, assertions, batch sizes and exit codes verified equal in qa-m3-real-transport-write-verification.md; performance-only difference on large candidate sets.",
  "status": "accepted-lead (Lead ruling 2026-12-25: exp-cleanup deterministic sequential execution vs JS concurrency; deletion set/ordering/exit codes verified equal in qa-m3-real-transport-write-verification.md; performance-only difference)"
}
```
- 引用链核对：`bd3c852eb`/`701086041` 均存在且是 `f38944729` 祖先；`docs/rust-migration/gates/qa-m3-real-transport-write-verification.md` 存在，其 §7-N1 明确记录「spec 称已登记但 divergence.json 无条目 → 建议新增 DIV-M3-TOOLS-005」，并确认删除集/顺序/退出码等价、仅性能差异；`qa-m3-real-transport-write-verification.md` 结论为 PASS（范围限定）。
- spec 指向：`analysis-tools.md` §9A 风险项由「既有已登记偏离」改为「已登记 `DIV-M3-TOOLS-005`（Lead 2026-12-25：删除集/顺序/退出码对拍等价，仅性能差异）」；§9B「`divergence.json` 未改」补注「后由 `DIV-M3-TOOLS-005` 补登记 exp-cleanup 顺序执行」。准确。

## 5. 文档核对

### 5.1 spec §2.7.3 dotenv 描述
- diff（`analysis-tools.md:491`）改为：`.env` 读取统一走共享 `richer_core::dotenv` 解析器，实现 Node `dotenv@16.6.1` 语义（引号/转义/行内注释/`export` 前缀/冒号分隔/重复键后写覆盖/UTF-8 BOM，含 M5 follow-up QA B1/B2 修复；仍不做变量展开，与 dotenv 默认一致）。
- 独立源码核对 `rust/crates/richer-core/src/dotenv.rs`：头注与实现明确镜像 `dotenv@16.6.1/lib/main.js`；支持 `\r\n`/`\r` 归一化、`export ` 前缀、`=`/`: ` 分隔、单/双/反引号、转义、行内 `#` 注释、多行引号值、重复键后写覆盖且保首次位置、`__proto__` 忽略、UTF-8 lossy/BOM 处理、仅双引号值展开字面 `\n`/`\r`；无变量展开逻辑（grep `expand|substitut|\${` 无实现命中）。`richer-core/src/lib.rs` `pub mod dotenv` 共享导出；`richer-core/tests/dotenv_parity.rs` 有 B1 行内 `#` 截断、B2 边界向量、引号内 `#`、`\r` 归一化、重复键、populate fill-missing 等测试；`docs/rust-migration/gates/qa-m5-prod-followup-verification.md`（B1/B2 FAIL）→ `qa-m5-prod-followup-reverify.md`（B1/B2 闭合 PASS；17,683 parse + 11 populate 0 diff）存在，表述与代码现状相符。本次提交未改任何 Rust 生产代码/dotenv 代码。

### 5.2 §9A/§9B「specSha 待重录」等陈旧表述
- §9A **N9**：改为「当时仍锁 v6 基线…（2026-12-25 元数据同步任务已将 tools fixtures/index + fixture-index + ledger 的 `specSha256` 更新至当前 spec；PM r6 统一全量同步）」——已更新。
- §9A 风险项：`exp-cleanup` 改指 `DIV-M3-TOOLS-005`；「真实 182 冒烟、Jev 入口、W4…仍未完成；~~GMGN HTTP~~（§9B 已 QA PASS scope-limited，2026-12-25）、~~specSha 重录~~（2026-12-25 已同步当前 spec）已闭合；**Gate 3 未完成、未宣称完成**」——已更新。
- §9B「未接/未做（诚实）」：`divergence.json` 补注 DIV、`fixture-index/ledger tools specSha 已同步当前 spec（2026-12-25 元数据同步；PM r6 统一全量同步）`；**Gate 3 未完成、未宣称完成**——已更新。
- 附带 N1：§9 标题（line 1011）仍写「未合并/未 QA」；§9A/§9B 标题（line 1058/1107）仍写「待 QA」；正文已更新为 scope-limited PASS，属标题层旧措辞未同步（非阻断，见 §8-N1）。

### 5.3 README / ledger / scripts README
- `docs/rust-migration/README.md`：line 4 注明本轮小更新与 PM r6；line 13 M3 行写库/剩余传输 `bd3c852eb` 与 GMGN HTTP `66952938e` 均独立 QA PASS（范围限定，附两份 QA 报告路径）、tools specSha 已同步 `d38aaa86…`、待 Gate 3 / 不构成 Gate 3；line 22/23/29/196–200 同步「不构成 Gate 3」「PM r6 统一全量同步」「DIV-M3-TOOLS-005 已登记」「specSha 已同步」；仍待 Jev/真实 182 冒烟/W4。未夸大 Gate 3（`Gate 3` 全部标注待审批/不构成/未宣称完成；`ledger.json.gates.M3` 仍 `in-progress`、`gatesDetail.M3.userApproved=false`）。
- `docs/rust-migration/ledger.json`：结构 diff 仅以下位置更新：`gates.M3`、`crates.richer-cli.note/qaReports(+2)/status`、`modules[13]`（analysis-tools：`fixtures`/`note`/`qaReports(+2)`/`specSha256.analysis-tools.md` 更新为 `d38aaa86…`/`status`/`unsupported`）、`qaReports(+2)`、`fixtures.tools_analysis_delivered`（note/unsupported）、`gatesDetail.M3`（progress/qaReports(+2)/blockers/next）、`blockers[2]`、`nextSteps[1]`、`workingTreeWip[0]`（status/note）。QA PASS 写法均为「独立 QA PASS scope-limited / 不构成 Gate 3 / PM r6 统一全量同步」；`907 passed/0 failed/0 ignored` 与 `qa-m3-real-transport-write-verification.md` 独立实测一致；新增两条 qaReports 路径存在。
- `scripts/rust-parity/README.md`：新增 M3 tools specSha 同步小节，说明范围/脚本三模式/零 node_modules/recorders 残留；与实测一致（见 §7）。
- N1（README 旧残留）：line 169「已知遗留」item 5 仍写「GMGN HTTP v9 分支待 QA/合并…未接 Jev/182 冒烟/specSha 重录/W4」，line 170 item 6 仍把「M3 写库/剩余传输 `701086041`/`bd3c852eb`」列在「已合并但 in_QA（未 PASS）」。与 line 13/22/23/29 及 ledger 的新状态矛盾（旧文未同步，非事实性 Gate 3 夸大）。
- N2：`docs/rust-migration/test-matrix.json` 未改，仍为 r5 状态（`migrationProgress.M3.status=tools-...-write-real-transport-in_qa`、`pending` 含 GMGN HTTP/Unavailable、`tools specSha still v6 6e7931f6 vs current v7/v8 b26edd42`、`keyCommands` 标 `in_QA not PASS`）。任务已接受记为 PM r6 统一同步待办；本次提交 README/ledger 已多处注明「PM r6 统一全量同步」，不构成阻断。

## 6. 测试、构建与静态核对

### 6.1 `cargo test`（隔离 worktree，临时复制 strategy pack 后执行）
```text
$ source "$HOME/.cargo/env" && CARGO_TARGET_DIR=/private/tmp/qa-m3-target cargo test \
    --manifest-path /private/tmp/qa-m3-specsha/rust/Cargo.toml -p richer-cli -p richer-analysis --offline
# exit 0
# 61 个 test result 行 = 59 test binaries + 2 Doc-tests harness
# 合计：452 passed / 0 failed / 0 ignored
```
- 与 agent 声称一致（452 passed / 0 failed / 0 ignored）。
- 16 个 tools 相关测试二进制共 **100 tests 全部通过**：`tools_parity` 3、`tools_cli` 16、`tools_cli2` 8、`tools_cli3` 7、`tools_cli4` 3、`tools_cli5` 2、`tools_cli6` 5、`tools_cli7` 2、`tools_cli8` 3、`tools_cli9_exp_cleanup` 22、`tools_cli10_btc` 3、`tools_cli11_roster` 5、`tools_cli12_pp` 1、`tools_cli13_case_sync` 4、`tools_cli13_gmgn` 7、`tools_cli14_daily` 9——0 failed/0 ignored。
- 写库相关关键二进制：`m3_prod_write_gateways` 15、`m3_prod_case_sync_e2e` 4、`m3_prod_exp_cleanup_e2e` 5、`m3_prod_gateways` 25——全部 0 failed。

### 6.2 警告/依赖/变更范围
```text
$ RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-m3-target cargo check \
    --manifest-path /private/tmp/qa-m3-specsha/rust/Cargo.toml -p richer-cli -p richer-analysis --tests --offline
Finished `dev` profile … ; EXIT=0 ; 日志内 warning/error 命中 0
```
- 合并变更集内无 `rust/crates/` 生产代码、无 `Cargo.toml`/`Cargo.lock` 改动、无新增 crate；无 JS 生产代码改动；无 DB/网络调用。
- 全部 1554 个已跟踪 JSON 可 `JSON.parse`；`git diff --check` 干净。

### 6.3 fixture-index 全量 759 条独立复核
- 独立 probe 遍历 `smallFixtures` 759 条，按磁盘文件实算 `sha256`/长度并比对 `sha256`/`bytes`/`indexRecordedSha256`/`sha256MatchesIndex`：**mismatch=0**；脚本 `--check` 同样报告「全量 759 条目 sha256/bytes 与磁盘一致」。
- `tools/index.json` 24 条与磁盘逐一相符；spec 文件 sha 独立 `shasum -a 256` 复核一致。

## 7. 残余与诚实声明核对

| 声明 | 独立核对 | 结论 |
|---|---|---|
| 3 个 recorder `--check` 因缺 node_modules 未跑通（ws/dotenv/axios） | 主仓与 worktree 均无 `node_modules`；独立运行三个脚本全部 exit 1：① `record-m3-tools-cli-fixtures.cjs --check` 在 `gd_exp_deep_write_files` 触发 absolute-path guard（匹配序列化文件内容中的 `k:\`）；调试定位 `replayError: "Cannot find module 'ws'\nRequire stack:\n- __ROOT__/src/collectors/flap-ankr-ws-collector.js-…"`，即**缺 ws**；② `m3-tools-noconv-fixtures.cjs --check` MISMATCH，子进程直接报 **`Cannot find module 'dotenv'`**；③ `m3-tools-strategy-cli-fixtures.cjs --check` MISMATCH，调试子进程报 **`Cannot find module 'axios'`**（`src/core/ave-api/token-api.js` 链） | **属实**（三者分别缺 ws / dotenv / axios；本环境无法完成字节级 recorder `--check`，留作环境前提残余） |
| 真实 182 冒烟未做 | 文档多处写明未跑、无真实外网/DB/key 结论 | 属实 |
| Jev 入口未接（exit 3） | 文档写明 `cheat-regression`/`buy-point run` Jev 入口 exit 3；本次未声称已接 | 属实 |
| W4 web 切共享 `case_collection` 未做 | 文档写明未做；本次变更无 web Rust 代码 | 属实 |
| Gate 3 未完成/未宣称 | 搜索 README/ledger/spec 全部 Gate 3 表述：均为「待用户审批」「不构成 Gate 3」「Gate 3 未完成、未宣称完成」；ledger `gates.M3=in-progress`、`userApproved=false` | 属实，未夸大 |

## 8. 发现列表

### 阻断（B）
- **无（B=0）**。

### 非阻断（N）
- **N1（文档旧措辞残留，低）**：
  - `docs/rust-migration/specs/tools/analysis-tools.md` 标题层未同步：line 1011 `## 9. 真实 PostgREST/DB 传输交付索引（… 未合并/未 QA）`；line 1058 `## 9A. … 待 QA；不标 Gate 3 完成`；line 1107 `## 9B. … 待 QA；不标 Gate 3 完成`。正文与 N9/风险项已改为 scope-limited PASS，标题仍写「待 QA/未 QA」。
  - `docs/rust-migration/README.md` line 169（已知遗留 item 5）仍写「GMGN HTTP v9 分支待 QA/合并，未接 Jev/182 冒烟/specSha 重录/W4」；line 170（item 6）仍写「已合并但 in_QA（未 PASS）：… M3 写库/剩余传输 `701086041`/`bd3c852eb`」。与 line 13/22/23/29、ledger、spec 正文新状态不一致，属历史遗留句未清理，不影响任何测试/语义，也不构成 Gate 3 夸大。
- **N2（`test-matrix.json` 未同步，低/已接受）**：`docs/rust-migration/test-matrix.json` 未改，`migrationProgress.M3` 仍为 `write-real-transport-in_qa`、pending 仍列 GMGN `UnavailableGmgnTransport`/tools specSha v6 `6e7931f6`/keyCommands `in_QA not PASS`。任务口径记为 PM r6 统一同步待办（README/ledger 已多处注明 PM r6）；无测试读取该文件，不阻断。
- **N3（同步脚本职责边界，观察）**：脚本是确定性元数据同步器而非内容完整性校验器；S2 证明 fixture 语义内容被篡改时 `--check` 会报错，但 `apply` 会将篡改后内容的 `sha256`/`bytes` 写入 index/fixture-index（不会还原 fixture）。使用时应把 `--check` 作为漂移/篡改检出，内容变更需 code review/git diff 保障；脚本对非规范 JSON 格式 fail-loud、不碰非 tools 条目（S5），边界符合其声明。
- **N4（验证范围残余，低）**：3 个 recorder `--check` 在本环境因缺 `node_modules`（ws/dotenv/axios）无法完成字节对拍（原因已独立定位，非本次改动）；真实 182 冒烟/Jev 入口/W4 web 切共享 `case_collection`/Gate 3 未做。本次验证仅覆盖元数据/文档/既有 Rust 测试，不构成 Gate 3。

## 9. 最终结论

**PASS（范围限定）**：在隔离快照 `f38944729` 上，M3 analysis-tools fixtures 的 `specSha256` 同步保持语义零改动（24 fixtures/index/fixture-index 仅元数据字段变化，字节数不变；spec sha 独立复核 `d38aaa86…`；fixture-index 全量 759 条磁盘一致）；同步脚本确定性、幂等、零网络，独立 tamper 检出/修复/非 tools 保护符合预期；`DIV-M3-TOOLS-005` 格式/引用/状态正确且既有 51 条不变；§2.7.3 dotenv 描述与实现一致，§9A/§9B specSha 陈旧表述与 README/ledger/scripts README 状态更新准确且未夸大 Gate 3；`cargo test -p richer-cli -p richer-analysis --offline` 452 passed / 0 failed / 0 ignored，`-D warnings` 0 warning，无生产 Rust/Cargo 变更。残余 N1（旧标题/遗留句）、N2（test-matrix PM r6）、N3（脚本职责边界）、N4（recorder/182/Jev/W4/Gate 3 未做）均非阻断，已在报告留档。

**明确不构成 Gate 3 完成或审批结论**；M3 Gate 3 仍待用户审批。
