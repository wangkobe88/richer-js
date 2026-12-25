# QA 独立复验报告：compare.cjs backtest N1–N8 收口硬化（复验）

- 审阅人：rm-qa（独立复验）
- 日期：2026-12-25
- 复验对象：main HEAD `f17bf21b3e92459715faae0c7729d4594988e771`（`fix(rust-parity): harden compare.cjs backtest (N1-N8 Infinity/ghost-refs/diffCount/tolerance/flag validation)`；合并提交，第二父 `d0e72e97e115833dd384b466a867b4cad53dea07`，第一父 `7e58cfe2e`）
- 被复验的原始 QA 报告：`docs/rust-migration/gates/qa-m2-compare-backtest-verification.md`（2026-12-25，范围限定 PASS，列 N1–N8 非阻断）
- 仓库 / 隔离快照：`/Users/nobody1/Codes/richer-js` → `git worktree add --detach /private/tmp/qa-compare-harden f17bf21b3`；报告提交到新分支 `qa/m2-compare-backtest-reverify`（基于 `f17bf21b3`，仅提交本报告）。未改 main、未 push、未触碰 `/Users/nobody1/Desktop/Codes/richer-js`；全程零 DB、零外部网络；未安装/复制 `node_modules`。
- 运行环境：macOS Darwin 24.1.0 arm64（macOS 15.1.1 Build 24B91），Node v23.4.0。被测脚本仅依赖 Node 内建模块（`fs`/`os`/`path`/`child_process`/`assert`/`crypto`）。
- 独立探针目录：`/private/tmp/qa-compare-probe-reverify/`（自写 `probe.cjs`、`tamper.cjs` 与 tamper 日志；临时目录，不入库）。

## 1. 结论

**本次复验结论：PASS（范围严格限定）。**

范围限定为 **`scripts/rust-parity/compare.cjs` / `compare-backtest.cjs` backtest 输出对拍工具对原 QA N1–N8 的收口**。N1–N8 八项均已按要求修复并由独立 probe（31/31 通过）与 tamper 反证（8/8 被单测捕获）独立确认；原有核心对拍行为（相等/键序/数组顺序/浮点边界/缺失≠null/行匹配/引用对账/volatile 普通忽略/别名/退出码）无回归；单测 `_test_rust_parity_compare.cjs` 与 `_test_rust_parity_compare_backtest.cjs`（26 checks）均 PASS。

**未发现阻断级 B 缺陷。** 发现若干 N 级（非阻断）边缘观察/残留，见 §8：其中 1 项为原 N5 残留（覆盖报告 JSON 与生成器仍留旧措辞 `compare.cjs backtest-fixture support not landed`，方向保守不构成虚假完成）；其余为显示/措辞/极端输入边缘。

**边界声明（不得误读）**：本 PASS **不构成 M2 Gate 2 / 完整 M2-T9 Gate 完成**。182 真实大窗（w1~w4/金狗）warm+frozen 全输出对拍、每 pointType/arm 完整 ReplayEngine tick 重放、真实 M1-T4+M3+M5 端到端 Gate、完整 `IdKind/idScript` 录制、T5/T6/T7 行级场景 fixtures 仍未完成；`m2-coverage-report.json` 仍 `fullGateComplete=false` / `fullGateStatus=INCOMPLETE`；`richer-core::compare.rs` 未同步 backtest 扩展（且 `serde_json` 不接受超范围数）。

## 2. 提交范围核对

```text
$ git -C /Users/nobody1/Codes/richer-js log --oneline -3
f17bf21b3 fix(rust-parity): harden compare.cjs backtest (N1-N8 Infinity/ghost-refs/diffCount/tolerance/flag validation)
d0e72e97e fix(rust-parity): harden compare backtest N1-N8 (non-finite, dangling refs, diffCount/shown, fail-loud flags)
7e58cfe2e docs(rust-migration): QA compare.cjs backtest extension PASS (scope-limited; N1-N8)

$ git merge-base --is-ancestor d0e72e97e f17bf21b3  → yes
$ git diff --name-only 7e58cfe2e f17bf21b3
docs/rust-migration/README.md
docs/rust-migration/specs/richer-backtest/backtest-engine.md
scripts/rust-parity/README.md
scripts/rust-parity/compare-backtest.cjs
scripts/rust-parity/compare.cjs
test/_test_rust_parity_compare.cjs
test/_test_rust_parity_compare_backtest.cjs
$ git diff 7e58cfe2e f17bf21b3 -- rust/ | wc -c   → 0
```

- 变更仅 7 文件（+507/−43）：2 个被测脚本、2 个单测、3 个文档；**无任何 `rust/` 生产代码改动**，无样例/DDL/配置改动。
- 工作树 HEAD 硬断言：`f17bf21b3e92459715faae0c7729d4594988e771`；tamper 前后 `git status --short` 为空。

## 3. 单测结果

| 命令（cwd=/private/tmp/qa-compare-harden） | 结果 |
|---|---|
| `node test/_test_rust_parity_compare.cjs` | **PASS**，exit 0，输出 `PASS _test_rust_parity_compare` |
| `node test/_test_rust_parity_compare_backtest.cjs` | **PASS**，exit 0，输出 `PASS _test_rust_parity_compare_backtest (26 checks)`（与预期 26 checks 一致） |
| 源码 tamper 恢复后重跑 | `POST_RESTORE compare exit=0 backtest exit=0`，`RESTORED byte-identical=true` |

## 4. N1–N8 收口结论总表

| 项 | 要求 | 复验结论 | 关键证据（独立 probe / tamper） |
|---|---|---|---|
| N1 | 非有限值 fail-closed；`1e999` vs 有限/`-1e999` FAIL；`short()` 不丢 Infinity/NaN | **闭合** | N1.1–N1.5 PASS；tamper T4 捕获（两套单测均红） |
| N2 | 不同 ghost id 报 relation-diff；相同 ghost id 通过；exact 报字段差异 | **闭合** | N2.1–N2.5 PASS；CLI 验证；tamper T3 捕获 |
| N3 | `created_at` 不在 VOLATILE 且功能上差异 FAIL；未知 section 暴露；双侧悬空语义锁定；tamper 反证 | **闭合** | N3.1–N3.2 / N2.1–N2.5 PASS；tamper T1、T2、T3 均捕获 |
| N4 | >2^53 整数容差限制如实说明 | **闭合**（措辞小瑕见 R4） | N4 PASS；实际行为与文档一致 |
| N5 | spec §7.3 与 README 陈旧括注更新，保留 Gate 未完成边界 | **闭合**（覆盖报告残留见 R1） | N5 PASS；边界句多处保留；覆盖报告仍 INCOMPLETE |
| N6 | 实际总数与显示数分离；`--max-diffs 2` → diffCount=7/shown=2；文本兼容与文档同步 | **闭合** | N6.1–N6.4 PASS（API/CLI backtest/json/文本/样例） |
| N7 | CLI/config/API 非有限、负数、NaN、maxDiffs 非正整数 fail-loud（exit 2） | **闭合** | N7.1–N7.3 PASS（15 组 CLI 参数 × 3 模块形态 + 11 组 config + API） |
| N8 | json 模式携带 backtest 专属 flag/config fail-loud；`[*]` 匹配 `["key"]` 与文档；不破坏 json 正常用法 | **闭合** | N8.1–N8.3 PASS |

## 5. 逐项复验证据

### N1 非有限值 fail-closed

实现（`scripts/rust-parity/compare.cjs:38-72`）：
- `numbersEqual` 对任一非有限输入：NaN → `false`（含 NaN vs NaN）；否则 `a === b`（±Infinity 仅同号相等，非有限与有限永不相等）；不再落入容差分支。
- `short` 对非有限 `number` 取 `String(v)`（`Infinity`/`-Infinity`/`NaN`），不再被 `JSON.stringify` 变成 `null`。

独立 probe：
- **N1.1** `numbersEqual`：`Inf(Inf)=true`、`-Inf(-Inf)=true`、`Inf(-Inf)=false`、`Inf(100000)=false`、`100000(Inf)=false`、`-Inf(0)=false`、`NaN(NaN)=false`、`NaN(0)=false`、`1e308(-1e308)=false`；普通浮点边界保持（`0` vs `1e-9` 过、`0` vs `1.0000001e-9` 拒、`1e9` vs `1e9+0.9` 过、`+1.1` 拒、`-0` vs `0` 过）。
- **N1.2** `short()`：`Infinity`→`"Infinity"`、`-Infinity`→`"-Infinity"`、`NaN`→`"NaN"`、`undefined`→`"<missing>"`、`null`→`"null"`。
- **N1.3** `compareBacktest` 内存直调：同号 Inf 相等；Inf vs -Inf / 有限 / NaN vs NaN / NaN vs 0 均 `equal:false`；diff 的 `js`/`rust` 显示 `Infinity`/`-Infinity`/`NaN`（含 `perToken[js#0/rust#0].returnRate`）。
- **N1.4** CLI json 模式手写 `1e999`：`{"x":1e999,"y":1e999,"z":1e999,"w":-1e999,"q":1e999}` vs `{"x":100000,"y":-1e999,"z":1e999,"w":-1e999,"q":5}` → exit 1，`diffCount=3`，`$.x.js="Infinity"`、`$.y.rust="-Infinity"`、`$.q.js="Infinity"`；同号 `1e999` 双双通过 exit 0；`-1e999` vs `1e999` exit 1。
- **N1.5** CLI backtest 模式 `{"perToken":[{"tokenAddress":"0xaaa","remainingCost":1e999}]}`：vs 有限 `100` → exit 1，`$.perToken[js#0/rust#0].remainingCost` `number-diff`，`js="Infinity"`、`rust="100"`；vs `-1e999` → exit 1；vs `1e999` → exit 0。

tamper **T4**（删除 `numbersEqual` 非有限守卫）：`_test_rust_parity_compare.cjs` exit 1（`test/_test_rust_parity_compare.cjs:38` 断言失败），`_test_rust_parity_compare_backtest.cjs` 亦 exit 1。

### N2 悬空引用语义

实现（`scripts/rust-parity/compare-backtest.cjs:485-560`）：`same` 判断对 `signal` 比较已匹配 pairIdx；`none` 视为一致；`unresolved` / `unmatched-signal` 按**具体 id 逐字比较**（`jt.id === rt.id`），跨 kind 一律不等；`relation-diff` 的 `js`/`rust` 字段携带悬空 id 原文。

独立 probe：
- **N2.1** 不同 ghost id（`ghost-js` vs `ghost-rs`，signals 双方为空）：exact 模式 `equal:false` 且同字段同时报 `value-diff` + `relation-diff`（`signal_id` 与 `metadata.signalId` 各两条）；`--ignore-volatile`（隐藏原 id 字段）仍 `equal:false`、`diffCount=2`、无 `value-diff`、两条 `relation-diff`（`jsTarget/rustTarget="unresolved"`，`js='"ghost-js"'`、`rust='"ghost-rs"'`）；`checked=2, diffs=2`。
- **N2.2** 相同 ghost id（`ghost-same` 双侧）：exact `equal:true`、`checked=2, diffs=0`；volatile 同样 `equal:true`、0 relation diff。
- **N2.3** CLI：不同 ghost id + `--ignore-volatile` → exit 1（`diffCount=2` 均 relation-diff）；exact → exit 1（同时含 value-diff）；相同 ghost id + `--ignore-volatile` → exit 0。
- **N2.4** `unmatched-signal`：signals 行 key 不配对、trade 配对，双侧悬空 id `sig-js` vs `sig-rs` → 2 条 `relation-diff`（target 均 `unmatched-signal`，显示具体 id）；同 id `sig-same` 双侧 → 0 条 relation-diff。
- **N2.5** 跨 kind（一侧已匹配 signal 另一侧悬空）：双向均报 2 条 `relation-diff`（`signalPair#0` ↔ `unresolved`）。

tamper **T3**（回退为旧 `kind` 比较）：`_test_rust_parity_compare_backtest.cjs` exit 1（`test/_test_rust_parity_compare_backtest.cjs:596`，N2 步骤失败）。

### N3 测试锁与核心语义

实现/测试（`test/_test_rust_parity_compare_backtest.cjs:584-693`）：新增 3 个锁步骤——`dangling_relation_semantics_N2_N3`、`created_at_not_volatile_and_unknown_sections_exposed_N3`，并把 N1/N6/N7/N8 单测与 CLI 断言纳入（19 → 26 checks）。

独立 probe：
- **N3.1** `VOLATILE_IGNORE_PATTERNS` 无任何含 `created_at` 条目；编译后的 volatile 正则不匹配 `$.signals[0].created_at` / `$.trades[0].created_at`。功能上：`signals[0].created_at`/`trades[0].created_at` 差异在 `--ignore-volatile` 下（默认 match key）失败；用自定义 match key 去掉 created_at 后仍报字段 `value-diff`；CLI `--ignore-volatile --config`（含 match override）exit 1 且 diff 指向 `.created_at`。
- **N3.2** 未知顶层 section：仅 rust 多 `futureSection` → `extra-in-rust`；双侧同有但内部数值不同 → `$.futureSection.alpha number-diff`；未知数组换序 → 顺序敏感差异；未知嵌套对象缺键 → `missing-in-rust`；CLI 同样暴露 `$.futureSection`。
- 双侧悬空语义锁定：见 N2.1–N2.5 与 tamper T3。

tamper 反证（均在隔离工作树改源码→跑单测→逐字节恢复，恢复 md5 一致）：
- **T1** 把 `$.signals[*].created_at` / `$.trades[*].created_at` 加回 `VOLATILE_IGNORE_PATTERNS` → **CAUGHT**：`AssertionError: created_at must never be part of VOLATILE_IGNORE_PATTERNS`（`_test_rust_parity_compare_backtest.cjs:648`）。
- **T2** 仅在 `compareBacktest` 顶层循环静默跳过未知 section（保留已知非行 section，如 experimentStats/metrics/counters/tokenMeta 等）→ **CAUGHT**：`_test_rust_parity_compare_backtest.cjs:562`（`compareBacktest({x:Infinity},...)` 顶层未知键被跳过导致断言失败；N3 未知 section 步骤同样直接覆盖 `futureSection`/`futureRows`）。单测不再可被 T6b 绕过。
- **T3** 回退悬空引用比较到旧 kind-only 逻辑 → **CAUGHT**（`_test_rust_parity_compare_backtest.cjs:596`）。

### N4 >2^53 整数限制说明

独立 probe（**N4** + OBS-doc-precision）：
- `scripts/rust-parity/README.md` 已明确：安全整数（`Number.isInteger ∧ |v| ≤ 2^53−1`）精确；>2^53 不保证精确、走 abs/rel 容差（~9e15 量级约 9e6）；`JSON.parse` 解析阶段即把 >2^53 字面量舍入到最近 double；本工具不用于大整数 ID/累计值。
- `docs/rust-migration/README.md` 同步声明">2^53 整数走容差"与限制。
- 行为与文档一致：`numbersEqual(9007199254740991, 9007199254740992) === true`；`JSON.parse('9007199254740993') === 9007199254740992`。
- 措辞小瑕见 §8-R4（"两侧都超出安全整数范围时"应为"未同时为安全整数时"；同段前句"其余数走 abs/rel 容差"正确，结论不受影响）。

### N5 文档更新与 Gate 边界

独立 probe（**N5**）：
- `docs/rust-migration/specs/richer-backtest/backtest-engine.md` §7.3（第 1480 行）已改为："`scripts/rust-parity/compare.cjs --module backtest` 扩展已落地（`scripts/rust-parity/compare-backtest.cjs`；输出对拍 + `--js-path expected` fixture 抽取……独立 QA 范围限定 PASS 见 ……，N1–N8 非阻断已修；**182 真实大窗/每臂完整 ReplayEngine/整引擎 Gate 对拍仍未完成，本扩展落地不构成 M2 Gate 完成**；`richer-core::compare.rs` 未同步 backtest 扩展）"。旧句 "`compare.cjs` 尚未接入 backtest fixture 支持" 已删除；T9 表格与 §10 的"仍缺"清单也补注"`compare.cjs --module backtest` 输出对拍扩展已落地，见 §7.3；仍缺 182 大窗/整引擎 Gate 对拍"。
- `scripts/rust-parity/README.md` 已更新：数值细则（非有限 fail-closed / 容差校验 / diffCount-shown）、未知顶层 section 不静默忽略、悬空引用按具体 id、json 模式拒绝 backtest 专属参数、`[*]` 通配语义、覆盖边界（未跑 182 大窗、`compare.rs` 未同步、不构成 Gate 完成）。
- `docs/rust-migration/README.md` 多处陈旧括注已更新（"compare.cjs backtest 扩展已交付（QA 范围限定 PASS；N1–N8 非阻断已修；182 大窗/整引擎 Gate 仍未完成，不构成 M2 Gate 完成）"），并保留边界句。
- `m2-coverage-report.json` 未改动仍 `fullGateComplete=false` / `fullGateStatus=INCOMPLETE`。
- 残留：该报告及生成器 `scripts/rust-parity/check-m2-coverage.cjs` 仍含 "compare.cjs backtest-fixture support not landed" 旧措辞（见 §8-R1，N 级）。

### N6 diffCount / shown

实现：
- `compare.cjs:74-121` `compareJsonDetailed` 移除 `maxDiffs` 早退，`totalDiffs` 独立计数；`compareJson` 仍返回截断后的 diffs 数组（兼容）；CLI json 结果新增 `shown`/`maxDiffs`，文本改 `PARITY_FAIL diffs=<total>（显示 <shown>/<total> 条，上限 <maxDiffs>）`。
- `compare-backtest.cjs:314-391,601-649` `ctx.totalDiffs` 统计所有差异（含行级与 relation）；结果 `{equal: totalDiffs===0, diffCount: totalDiffs, shown: diffs.length, maxDiffs}`；文本 `PARITY_FAIL module=backtest diffs=7（显示 2/7 条，上限 2）`。

独立 probe：
- **N6.1** API：构造 5 处实际差异，`maxDiffs=2` → `diffCount=5, shown=2, diffs.length=2, maxDiffs=2`；文本 `diffs=5` / `显示 2/5` / `上限 2`；默认 `diffCount=5, shown=5`，文本 `显示 5/5 条，上限 20`。
- **N6.2** CLI 样例（`fail-js.json` vs `fail-rust.json`）`--max-diffs 2` → exit 1，JSON `diffCount=7, shown=2, diffs.length=2, maxDiffs=2`；文本 `PARITY_FAIL module=backtest diffs=7` + `显示 2/7`，不再出现旧 `最多显示`；默认显示 7/7。
- **N6.3** CLI json 模式：4 处差异 + `--max-diffs 2` → `diffCount=4, shown=2`；文本 `PARITY_FAIL diffs=4` / `显示 2/4` / `上限 2`；旧 API `compareJson(...,{maxDiffs:1}).length===1`，`compareJsonDetailed(...).totalDiffs===3`。
- **N6.4** 文档同步：`scripts/rust-parity/README.md` 明确 `diffCount=实际总数`、`shown=输出条数`、新文本格式与 backtest 输出说明；仓内（scripts/test/docs）已无依赖旧文案的断言/解析器（唯一旧文案在历史 QA 报告原文中）。

### N7 容差与 maxDiffs 校验

实现：`compare.cjs:48-58` `validateNumericOptions`（`absTol`/`relTol` 须有限非负，`maxDiffs` 须正整数），`compareJsonDetailed` 调用；`compare.cjs:192-196` CLI 校验；`compare-backtest.cjs:265-267` `normalizeOptions` 同口径；CLI/config/API 错误均抛/`FATAL ... exit 2`。

独立 probe：
- **N7.1** CLI：`--abs-tol 1e999|-1|NaN|Infinity|-1e999`、`--rel-tol 1e999|-1|NaN|Infinity`、`--max-diffs 0|-3|1.5|NaN|Infinity|1e999`，分别对默认/json/backtest 三种模块形态共 45 组 → 全部 exit 2 且 stderr 含 `FATAL`；此前可假通过的 `--abs-tol 1e999` + 真实浮点差（1.5 vs 99.5）现 exit 2；合法 `--abs-tol 0 --rel-tol 0` 正常执行并因差异 exit 1。
- **N7.2** config（backtest）：`{"absTol":1e999}`、`{"relTol":-1e999}`、`{"absTol":-1}`、`{"relTol":-1}`、`{"relTol":NaN}`（坏 JSON）、`{"maxDiffs":0|-2|1.5|1e999}`、`{"absTol":"1"}`、`{"maxDiffs":"2"}` → 全部 exit 2；合法 `0/0` 严格拒浮点差 exit 1；合法 `absTol:1e-3` 对近值（1.5 vs 1.5001）通过 exit 0，同对在 `0/0` 下 exit 1。
- **N7.3** API：`compareBacktest` / `compareJson` 对 `absTol/relTol ∈ {Infinity, NaN, -1, "1e-9"}`、`maxDiffs ∈ {0, -1, 1.5, Infinity, NaN}` 全部 throw；`validateNumericOptions` 直接调用同口径；合法 `0/0/1` 通过。

tamper：**T6**（`validateNumericOptions` 放行 Infinity）→ `_test_rust_parity_compare.cjs` exit 1（`:53` `Missing expected exception`）。tamper **T5**（`diffCount` 回退为 `diffs.length`）→ `_test_rust_parity_compare_backtest.cjs` exit 1（`:718`）。

### N8 json 模式参数 fail-loud、`[*]` 对象 map 键

实现：`compare.cjs:197-208` 对 `--module json` 检查 `--config/--ignore/--ignore-volatile/--ignore-row-order/--no-relations` → `FATAL ... 仅 --module backtest 可用 ...` exit 2；`--js-path/--rust-path` 共享。`compare-backtest.cjs:213-224` `[*]` 正则改为 `\[(?:\d+|"(?:[^"\\]|\\.)*")\]`。

独立 probe：
- **N8.1** `--module json` 与省略 `--module` 两种形态携带 5 类 backtest 专属参数（含坏 config 路径）→ 全部 exit 2 且提示 `仅 --module backtest 可用`；参数顺序（flag 在 `--module` 前）同样 exit 2。
- **N8.2** 正常 json 用法未破坏：pass 样本 exit 0 `PARITY_PASS`；diff exit 1，`--json` 输出 `equal/diffCount/shown/diffs` 正常；`--js-path`/`--rust-path` 在 json 模式正常提取；backtest 模式仍接受共享提取参数。
- **N8.3** `[*]`：`$.perToken[*].returnRate` 匹配 `$.perToken[0].returnRate` 与 `$.perToken["0xbbb"].returnRate`，不匹配 `$.perToken.returnRate` / `$.perToken.alpha.returnRate`；`$.perToken.*.returnRate` 匹配标识符键 `.alpha`、不匹配 `["0xbbb"]` 与 `[0]`。功能上 `byToken`（归一 perToken）对象 map：`$.perToken[*].returnRate` 忽略 `["0xbbb"]` 差异（hits>0、matchedPatterns 留痕）；精确键 `$.perToken["0xbbb"].returnRate` 不遮蔽 `["0xaaa"]` 差异；CLI `--ignore` 同样生效；README 已说明 `[*]` 匹配数字下标与 JSON 引号 map 键、标识符 key 用单段 `*`。

tamper：**T7**（json 模式静默放行 backtest 参数）→ `_test_rust_parity_compare.cjs` exit 1（`:163`，`--config ... => PARITY_PASS`）；**T8**（`[*]` 回退为仅 `\[\d+\]`）→ `_test_rust_parity_compare_backtest.cjs` exit 1（`:736`）。

## 6. 独立 probe 清单与结果

脚本：`/private/tmp/qa-compare-probe-reverify/probe.cjs`（自写，经真实 API 与真实进程 `node scripts/rust-parity/compare.cjs` 执行；不复制提交自带测试）。运行：

```text
$ node /private/tmp/qa-compare-probe-reverify/probe.cjs /private/tmp/qa-compare-harden
ROOT=/private/tmp/qa-compare-harden
NODE=v23.4.0
PASS N1.1 numbersEqual API matrix
PASS N1.2 short() shows Infinity / -Infinity / NaN, not null
PASS N1.3 compareBacktest fail-closed on in-memory non-finite + display
PASS N1.4 CLI handwritten 1e999: json mode FAIL and Infinity display
PASS N1.5 CLI handwritten 1e999: backtest mode FAIL vs finite and vs -1e999
PASS N2.1 different ghost ids: exact reports value-diff, volatile reports relation-diff
PASS N2.2 same ghost id passes (exact and volatile)
PASS N2.3 CLI different ghost ids fail under --ignore-volatile; same ghost ids pass
PASS N2.4 unmatched-signal dangling ids compared concretely
PASS N2.5 cross-kind (matched signal vs dangling) reports relation-diff
PASS N3.1 created_at absent from VOLATILE and functional diff fails under volatile
PASS N3.2 unknown top-level sections are exposed, not silently ignored
PASS N4 >2^53 tolerance limitation documented honestly in READMEs
PASS N5 spec 7.3 + README updated and Gate-incomplete boundary preserved
PASS N6.1 API diffCount=total / shown=emitted (backtest), maxDiffs cap
PASS N6.2 CLI --max-diffs 2: fail sample diffCount=7 shown=2, text + json
PASS N6.3 CLI generic json mode diffCount/shown + API compareJson compat
PASS N6.4 docs updated for diffCount/shown; no stale old-format parser in repo
PASS N7.1 CLI rejects bad tolerance/maxDiffs for both modules (exit 2)
PASS N7.2 config rejects non-finite/negative/NaN/bad maxDiffs (exit 2) in backtest mode
PASS N7.3 API validation in compareBacktest / compareJson / validateNumericOptions
PASS N8.1 --module json (or default) rejects backtest-only flags/config exit 2
PASS N8.2 normal json module still works (no backtest flags; js-path shared)
PASS N8.3 [*] matches numeric index and quoted object-map key; not dot key
PASS REG.1 identical/key-order/array-order/missing-vs-null
PASS REG.2 row matching, row order, duplicate ordinal, missing/extra rows
PASS REG.3 reference reconciliation with random UUIDs, wrong/null/missing, --no-relations
PASS REG.4 volatile preset normal ignores ids/executed_at/calculatedAt/observation, not created_at
PASS REG.5 aliases single/ambiguous; namespaced ignore paths; hit tracking
PASS REG.6 stats/PnL numeric contract + CLI exit codes
PASS REG.7 CLI double-flag not given for tolerance -> defaults intact
TOTAL passed=31 failed=0 observations=5
exit=0
```

（5 条 observations 见 §8。）

## 7. tamper 反证（隔离工作树，修改→跑单测→逐字节恢复）

脚本：`/private/tmp/qa-compare-probe-reverify/tamper.cjs`；全量日志同目录 `tamper-T*.log`。

```text
CAUGHT T1_N3_created_at_added_to_volatile exit=1 :: AssertionError [ERR_ASSERTION]: created_at must never be part of VOLATILE_IGNORE_PATTERNS
CAUGHT T2_N3_silently_skip_unknown_section exit=1 ::   throw new AssertionError(obj);
CAUGHT T3_N2_revert_dangling_relation_kind_only exit=1 :: AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:
CAUGHT T4_N1_remove_non_finite_guard exit=1 alsoExit=1 ::   throw new AssertionError(obj);
CAUGHT T5_N6_diffCount_truncated_to_diffs_length exit=1 ::   throw new AssertionError(obj);
CAUGHT T6_N7_allow_infinite_tolerance_in_api exit=1 ::   throw new AssertionError(obj);
CAUGHT T7_N8_json_mode_silently_accepts_backtest_flags exit=1 ::   throw new AssertionError(obj);
CAUGHT T8_N8_star_ignore_no_quoted_map_key exit=1 :: AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:
RESTORED byte-identical=true cmp=637088e1f4898040ff858aa6ed331cd7 bt=f3085d59086fb1e829ad0b9e6d5172f4
POST_RESTORE compare exit=0 backtest exit=0 (PASS _test_rust_parity_compare_backtest (26 checks))
TAMPER_SUMMARY total=8 caught=8 restored=true
```

| # | 篡改 | 单测捕获证据 |
|---|---|---|
| T1 | `created_at` 加入 `VOLATILE_IGNORE_PATTERNS` | backtest 单测失败，`:648` 列表/正则锁 |
| T2 | 仅静默跳过未知顶层 section（保留已知非行 section） | backtest 单测失败，`:562`（未知顶层键被跳过）；N3 `futureSection/futureRows` 步骤同样锁定 |
| T3 | 悬空引用回退 kind-only 比较 | backtest 单测失败，`:596`（N2 步骤） |
| T4 | 删除 `numbersEqual` 非有限守卫 | compare 单测 `:38` 失败 + backtest 单测失败 |
| T5 | `diffCount` 回退 `diffs.length` | backtest 单测失败，`:718`（N6 步骤） |
| T6 | `validateNumericOptions` 放行 Infinity | compare 单测失败，`:53`（Missing expected exception） |
| T7 | json 模式静默接受 backtest 专属参数 | compare 单测失败，`:163`（`PARITY_PASS`） |
| T8 | `[*]` 回退为仅数字下标 | backtest 单测失败，`:736`（N8 步骤） |

单测质量复评：26 checks 全部实际执行（`step()` 抛错即中断、开头 `process.exitCode=1`、末尾才置 0）；FAIL 路径断言充分（含 CLI 真实 spawn 退出码 0/1/2）；新增 N1–N8 正向 + 负向锁。原报告 T4/T6b 两个"单测未捕获"缺口已由 T1/T2 证明闭合。

## 8. 残留 N 级观察（不阻断 PASS）

- **R1（N5 残留，文档/报告不一致）**：`docs/rust-migration/gates/m2-coverage-report.json`（3 处）及生成器 `scripts/rust-parity/check-m2-coverage.cjs:467,533` 仍写 "compare.cjs backtest-fixture support not landed" / "not landed"。本提交未改覆盖报告或生成器；该措辞在功能已落地后过时，但方向保守（报告仍 `fullGateComplete=false`/`INCOMPLETE`、未虚假宣称完成），且任务 N5 明确要求的 spec §7.3 与 README 均已更新。建议后续重生成覆盖报告时同步。
- **R2（N1 显示边缘）**：`short()` 对**非有限叶子 number** 正确输出 `Infinity`/`-Infinity`/`NaN`；但对**复合值**（如 `short([Infinity])`、行级 missing/extra 的 `short(row)`）仍走 `JSON.stringify` → 显示 `[null]`/`{"x":null}`。仅影响已判失败差异的展示文本，不影响相等判定（叶子差异已 fail-closed）。
- **R3（N2 悬空 id 类型归一）**：悬空引用比较使用 `String(entry.value)`；`signal_id: 1`（number）vs `"1"`（string）在 `--ignore-volatile` 下视为同一悬空 id（`equal:true`）；exact 模式仍报 `type-mismatch`。回测输出 id 为字符串/UUID，实际风险极低；如需严格逐类型比较可改为 `jt.value === rt.value`（含类型）。
- **R4（N4 文档措辞精度）**：`scripts/rust-parity/README.md` 写"两侧都超出安全整数范围时走 abs/rel 容差"；实际分支条件是"**未同时**为安全整数"（如 `2^53-1`（安全）vs `2^53`（不安全）仍走容差，实测相等）。同段前句"其余数走 `|a-b| ≤ absTol` 或 `≤ relTol·max(...)`"与">2^53 不保证精确/约 9e6/不用于大整数 ID"均正确，限制本身如实说明。
- **R5（N7 CLI 空串边缘）**：`--abs-tol ''` 因 `Number('')=0` 被接受为 `absTol=0`（`relTol` 仍为默认 1e-9；实测对 pass 样本 exit 0，不构成放行或假 PASS）；仅提示如要拒绝空串可在 `parseArgs` 加非空校验。

> 分级说明：上述 5 项均不能构造真实 Gate exact 对拍假 PASS（R1 为保守过时文档；R2 仅展示；R3 仅 opt-in volatile + 非字符串伪造 id；R4 措辞；R5 零容差），故列 N 级，不阻断本次范围限定 PASS。

## 9. 范围边界（不构成完成面）

本 PASS **仅限** `scripts/rust-parity/compare.cjs --module backtest` 工具对 N1–N8 的收口与其单测/文档。以下均**未完成/未验证**，不得由本报告解读为完成：

- 182 代表窗口（w1~w4/金狗/大窗口）warm+frozen 全输出对拍；
- 每 pointType/arm 完整 `ReplayEngine` tick→snapshot 重放；
- 真实 M1-T4 + M3 + M5 共享模块端到端（非 oracle stub）Gate；
- 完整 `IdKind/idScript` 站点录制、T5/T6/T7 行级场景 fixtures；
- `richer-core::compare.rs` 同步 backtest 扩展（且 `serde_json` 不接受超范围数，非有限规则仅 JS 侧可达）；
- `m2-coverage-report.json` 仍 `fullGateComplete=false` / `fullGateStatus=INCOMPLETE`。

## 10. 复现命令

```bash
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-compare-harden f17bf21b3
cd /private/tmp/qa-compare-harden
node test/_test_rust_parity_compare.cjs                  # PASS _test_rust_parity_compare
node test/_test_rust_parity_compare_backtest.cjs         # PASS ... (26 checks)
node /private/tmp/qa-compare-probe-reverify/probe.cjs /private/tmp/qa-compare-harden   # 31/31 PASS
node /private/tmp/qa-compare-probe-reverify/tamper.cjs /private/tmp/qa-compare-harden  # 8/8 CAUGHT, restored
```

> 探针与 tamper 脚本位于临时目录 `/private/tmp/qa-compare-probe-reverify/`（按 QA 惯例不入库）；本报告仅提交本文件到 `qa/m2-compare-backtest-reverify` 分支。
