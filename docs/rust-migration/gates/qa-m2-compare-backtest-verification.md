# QA 独立验证报告：`compare.cjs --module backtest` 回测输出对拍扩展（M2）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit `e8d46e182453488f353da126c52a0656e7671510`（`feat(rust-parity): compare.cjs backtest output parity module + tests/docs`；已由合并提交 `3ff06700ef314890bdba13e53cac9b7a25ffa9e6` 合入 main；当前 main HEAD `16eefe20e1706268fa41528e1274f692d25bbba6`）
- 仓库 / 隔离快照：`/Users/nobody1/Codes/richer-js` → `git worktree add --detach /private/tmp/qa-m2-compare-bt 16eefe20e`（branch `qa/m2-compare-backtest` 仅用于提交本报告；未改 main、未 push、未触碰 `/Users/nobody1/Desktop/Codes/richer-js`、零 DB、零外部网络）
- 运行环境：macOS Darwin 24.1.0 arm64（macOS 15.1.1），Node v23.4.0。被测脚本仅依赖 Node 内建模块（`fs`/`os`/`path`/`child_process`/`assert`），未安装/复制 `node_modules`。
- 提交范围核对：
  - `git merge-base --is-ancestor e8d46e182 16eefe20e` → true；`git merge-base --is-ancestor 3ff06700e 16eefe20e` → true。
  - `git show --stat e8d46e182` 仅 11 文件（+2943/−8）：`scripts/rust-parity/compare-backtest.cjs`（新）、`scripts/rust-parity/compare.cjs`、`test/_test_rust_parity_compare_backtest.cjs`（新）、`scripts/rust-parity/README.md`、`docs/rust-migration/README.md`、`scripts/rust-parity/samples/backtest-compare/*.json`（6 个）。**无任何 `rust/` 生产代码改动**。
  - `git diff e8d46e182 3ff06700e -- <上述 10 个路径>` 为空；`git log --oneline e8d46e182..16eefe20e -- <上述路径>` 为空（后续 M2 CLI 装配与 M5 QA 提交未再改本批文件）。

## 1. 结论

**本次范围独立 QA：PASS。**

范围严格限定为 **`scripts/rust-parity/compare.cjs --module backtest` 输出对拍扩展及其单测/样例/文档**：19-check 单测与原有 `compare.cjs` 单测均 PASS；独立编写的 16 组 CLI 边界探针全部符合预期；14 项源码 tamper 反证中 12 项被单测捕获失败（另 2 项单测未覆盖，已由独立探针补验并记 N 级）；严格比较语义（非浮点逐位、浮点 abs/rel 1e-9、缺失≠null、键序无关、数组顺序敏感、行匹配/重复 ordinal、门层三元组/拒绝码、trade→signal 引用对账、perToken/byToken、stats/PnL、volatile 不含虚拟 `created_at`）经源码审查与独立探针确认；文档对覆盖边界与未完成项诚实，未宣称 182 大窗/整引擎 Gate 完成，未改 Rust 生产代码。

**未发现阻断 exact 模式真实回测 JSON 导出对拍的 B 级缺陷。** 发现 8 项 N 级（非阻断）问题，其中 N1/N2 是极端输入下的边缘漏报（手写非有限 JSON 字面量 `1e999`；`--ignore-volatile` observation 模式下双侧悬空引用），在默认 exact 模式 + 合法 JSON 导出（JS `JSON.stringify` 与 Rust `serde_json` 均不会输出 Infinity）下不可达，故不阻断本次判定，建议后续补防线与断言（详见 §6）。

**不属于本次 PASS 的完成面**：`docs/rust-migration/gates/m2-coverage-report.json` 仍为 `fullGateComplete=false` / `fullGateStatus=INCOMPLETE`；182 代表窗口（w1~w4/金狗）warm+frozen 大窗全输出对拍、每 pointType/arm 完整 ReplayEngine tick 重放、真实 M1-T4+M3+M5 端到端 Gate、完整 `IdKind/idScript` 录制、T5/T6/T7 行级场景 fixtures、`richer-core::compare.rs` 同步 backtest 扩展均未完成，本报告不将其计为完成。

## 2. 检查项与证据

### a. 现有单测与兼容回归

| 命令 | 结果 | 证据 |
|---|---|---|
| `node test/_test_rust_parity_compare.cjs` | **PASS**（exit 0） | 输出 `PASS _test_rust_parity_compare`；24 处 assert，覆盖结构/类型、浮点、缺失 vs null、数组顺序、键序、canonicalize、参数解析、CLI 退出码 0/1/2 |
| `node test/_test_rust_parity_compare_backtest.cjs` | **PASS**（exit 0） | 输出 `PASS _test_rust_parity_compare_backtest (19 checks)`；19 个 `step()` 全执行，178 处 assert；含 PASS/FAIL 双向与 CLI 真实 spawn |
| `ls test/_test_rust_parity*` | 仅上述 2 文件 | 无其他需回归的 parity compare 单测 |

`compare.cjs` 兼容性：`git show e8d46e182 -- scripts/rust-parity/compare.cjs` 显示 `compareJson` 本体逐字未改，仅新增 `--module`/backtest 参数解析、`loadConfigFile`/`extractPath` 与 backtest 分派；默认（无 `--module`）仍为 json 契约。独立探针 C15 验证 json 模式 `PARITY_PASS absTol=1e-9 relTol=1e-9` 与 diffs 输出未回归。

### b. 对拍口径实现审查

| 检查面 | 实现位置与判据 | 结论 / 证据 |
|---|---|---|
| 非浮点类型 | `compare-backtest.cjs:329-378` `walk`：null/类型/bool/string 精确；对象 key 排序后递归；数组按索引递归 | 严格逐位；探针 C02/C04/C09 定位 `value-diff`/`type-mismatch`/`number-diff` |
| 浮点容差 | 复用 `compare.cjs:31-49` `numbersEqual`：两侧均为安全整数（`Number.isInteger ∧ |v|≤9007199254740991`）→ `===`；否则 `|a−b| ≤ absTol || ≤ relTol·max(|a|,|b|,1)`，缺省 1e-9 | 边界含等号：0 vs 1e-9 PASS、0 vs 1.0000001e-9 FAIL；1e9 vs 1e9+0.9（float）PASS、vs 1e9+1.1 FAIL；`--abs-tol 0 --rel-tol 0` 拒 1e-300 vs 2e-300；NaN vs NaN 判不等；-0 vs 0 判等；±1e308 判不等（C03/C16） |
| 缺失 vs null | `walk` `hasA=a!==undefined`；`keySegment` 缺失 `'M'` vs 显式 null `'Vnull'` | 字段缺失/显式 null/顶层 section 缺失 vs null 均区分（C04；单测段 3） |
| 对象键序 / 数组顺序 | 对象合并 key 排序；数组按索引；`--ignore-row-order` 只关闭行序检查（`:403`），不影响普通数组 | C01 键序反转 PASS；C05 普通数组换序 FAIL 且 `--ignore-row-order` 仍 FAIL；C02/C07 gate 数组与 `bpPassLevels` 换序 FAIL |
| 行匹配键/重复 ordinal | `DEFAULT_MATCH_KEYS`（`:77-85`）：signals=`token_address+created_at+signal_type+action+metadata.strategyId`；trades=`token_address+trade_direction+created_at`；snapshots=`snapshot_time`；tokenStatuses=`token_address+status`；tokenRows=`token_address`；perToken 候选 5 键；experimentsWrites 按位。`buildRowIndex`（`:161`）同 key 按出现序给 ordinal | 缺行/多行/重复 ordinal 配对/行换序（默认 `row-order-diff`，`--ignore-row-order` 按 key 对齐）均符合（C06/C07；单测段 4） |
| perToken / byToken | `SECTION_ALIASES` 归一 + `chooseKeyPaths` 自动探测；对象 map 走键序无关深比较 | C08：`tokenAddress` 换序默认 FAIL/`--ignore-row-order` PASS；值差异定位；`byToken` 缺失键 FAIL；map 内浮点容差通过 |
| stats / PnL 数值 | `experimentStats`（含 `stats`/`experiment_stats` 别名）、`metrics`、`counters`、`perToken` 全量深比较 | C02/C08/C13；计数整数精确、浮点容差；calculatedAt 默认严格（volatile 才忽略） |
| 门层三元组与拒绝码 | metadata 不做裁剪，五段 `factorCheck/actFrontGate/cheatCheck/buyPoint/gateLayer`、`pointType`/`sellGateLayer`/`sellDebounce` 等递归逐键/逐数组比较 | C02 与样例 fail 集：`gateLayer.gates[].blocked`、`factorCheck.reason`（null vs 字符串 type-mismatch）、拒绝码字符串逐位 |
| trade→signal 引用对账 | `checkTradeSignalRelations`（`:482`）：以已匹配 signals 对的 `id` 建 pairMap；校验 trades 的 `signal_id` 与 `metadata.signalId` 目标 pairIdx 一致；一边有引用一边无/指向不同匹配信号/空值均报 `relation-diff`；`--no-relations` 或 `config.checkRelations:false` 关闭 | C09：随机 UUID 一致重映射 + volatile → PASS（checked=4/diffs=0）；错目标、null、字段缺失 → FAIL `relation-diff` 并带 jsTarget/rustTarget；双边悬空不同 ID 在 volatile 下漏报（N2，exact 模式报 value-diff） |
| `--ignore-volatile` 清单与 `created_at` | 清单 `:26-51`：signals/strategySignals/strategy_signals、trades、snapshots 系 `id`；trades `signal_id`/`metadata.signalId`/`executed_at`；`experimentStats.calculatedAt`（含别名）及顶层 `calculatedAt`；experimentsWrites `updated_at`/`stopped_at`/`stats.calculatedAt`；`observation`/`notes`/`logsMustContain`/`logsMustNotContain`。**不含** `signals[*].created_at` / `trades[*].created_at` | C10/C12：volatile 样本严格 FAIL、`--ignore-volatile` PASS；id 与 executed_at 差异被忽略；**created_at 差异在 `--ignore-volatile` 下仍 FAIL**；单测/文档口径一致 |
| `created_at` 确定性核对（报告诚实性） | JS：`BacktestEngine.js:2127` `tickNow=tick.vt??tickTs`、`:2999` `nowTs=fireTs`（虚拟块时钟）、`:3114`/`:4204` 信号 `timestamp=new Date(nowTs)`、`:3153`/`:4240` TradeSignal `createdAt=signal.timestamp`、`:4254`/`:4344`/`:4405` trade metadata.timestamp=虚拟时刻；`Trade.js:68-72` createdAt 优先 metadata.timestamp，`:257-263` `markAsSuccess` 仅在缺 executedAt 时填 `new Date()`（墙钟）→ `executed_at` 易变。Rust：`backtest_runtime.rs:953/2507` `build_signal_row(..., now_ts/tick_now)`、`write_disabled.rs:200` `created_at` 取 createdAt、`:213-221` trade `created_at` 取 createdAt/metadata.timestamp、`executed_at` 取 executedAt 否则 null；`backtest_exec.rs:283` metadata timestamp 优先、`:352` `mark_as_success` 用注入 Clock | 虚拟回放 `created_at` 是虚拟时刻（可对拍，故不列入 volatile），`executed_at` 在 JS 为墙钟（故列入 volatile）；README 声明诚实。快照 `snapshot_time` 亦为虚拟时刻（`BacktestEngine.js:4616`），未列入 volatile |
| 别名 / 歧义 | 仅当 canonical 不在场且恰有一个别名在场时改名；canonical+别名同场/双别名保留原键暴露差异 | C11：单别名 `strategy_signals`/`stats` 归一 PASS；双别名歧义与 canonical+别名均 FAIL |
| CLI / 配置 | flag 与 README 对齐：`--module json|backtest`、`--config`、`--js-path`/`--rust-path`、`--ignore`（可重复）、`--ignore-volatile`、`--ignore-row-order`、`--no-relations`、`--abs-tol`/`--rel-tol`/`--max-diffs`/`--json`；退出码 0/1/2；CLI 覆盖 config，未知 config 键/非法 match/非整数 maxDiffs → 2 | C13/C15：分界、覆盖与错误码全部符合；`--js-path nested.expected` 提取 PASS；未知 module/缺文件/缺路径 exit 2 |
| 已知边界诚实性 | README 明示未跑 182 大窗、不自动录制、仅比较已导出 JSON、不流式、行匹配依赖稳定键、别名仅单别名、volatile 仅 observation、compare.rs 未同步 | 与实现一致；未虚假宣称完成 |

### c. 独立 CLI 探针（自写，未复制单测）

脚本：`/private/tmp/qa-m2-compare-probe/final.cjs`（临时目录，不入仓库），全部经真实进程 `node scripts/rust-parity/compare.cjs --module backtest ...` 执行。**16 组断言全部 PASS + 1 组边缘观察（OBS17）**，覆盖 ≥10 个边界案例：

```text
PASS C01 identical PASS exit0 + text format + key-order ignored
PASS C02 non-float exact + triplet/rejection code + nested array order
PASS C03 float abs/rel boundary inclusive
PASS C04 missing != null (field + section)
PASS C05 generic arrays order-sensitive even with --ignore-row-order
PASS C06 row reorder: default row-order-diff; --ignore-row-order align by key
PASS C07 missing/extra/duplicate ordinal row pairing
PASS C08 perToken auto key, byToken alias map, PnL numeric diff
PASS C09 trade->signal relation: random UUID remap passes, wrong/null/missing target fails
PASS C10 --ignore-volatile ignores id/executed_at but NOT created_at
PASS C11 single-alias rename; ambiguous/canonical+alias exposed as diffs
PASS C12 unknown section, absent vs empty, both empty
PASS C13 max-diffs cap, config override, exit code 2 errors
PASS C14 --ignore glob precise + hits/matchedPatterns
PASS C15 --js-path extraction + generic json mode regression
PASS C16 NaN differs; -0==0; ±1e308 differs
PASS OBS17 OBSERVED edges: both-dangling volatile / Infinity / >2^53 / Inf tol / json-mode flags
TOTAL 17/17 checks passed (excluding OBSERVED edges)
```

补充实际输出（样例与边缘观察）：

```text
pass 样本：strict exit 0；fail 样本：exit 1，diffs=7 含
  $.signals[js#0/rust#0].metadata.cheatCheck.pass | value-diff
  $.signals[js#0/rust#0].metadata.gateLayer.gates[1].blocked | value-diff
  $.signals[js#0/rust#0].metadata.gateLayer.gates[1].reason | type-mismatch
  $.trades[js#0/rust#0].input_amount | value-diff
  $.experimentStats.winRate | number-diff | 100 => 100.5
volatile 样本：strict exit 1（13 diffs）；--ignore-volatile exit 0（hits=12，relations checked=4 diffs=0）
边缘观察：
  INF        exit 0 equal true      （1e999 vs 100000 / -1e999 → []；N1）
  INFTOL     exit 0 equal true      （--abs-tol 1e999，输出 absTol:null；N7）
  SAFEINT    exit 0 equal true      （9007199254740991 vs 9007199254740992；N4）
  DANGLING   --ignore-volatile exit 0（双侧悬空不同 ID checked=2 diffs=0）；exact exit 1（N2）
  JSONMODE   --module json --config /nope exit 0 PARITY_PASS（N8）
  MAXDIFFS   --max-diffs 2 → diffCount=2 diffsLen=2（实际 4 处差异；N6）
```

样例与文档核对：`pass-*` 为同构输出+容差内浮点（25 vs 25+1e-10 等）；`fail-*` 定位门层三元组/rejection reason/金额/统计/perToken；`volatile-*` 为随机 UUID+executed_at/calculatedAt/observation 差异，测试运行时动态篡改引用作反证。`scripts/rust-parity/README.md` 与 `docs/rust-migration/README.md` 的 flag 名、匹配键、忽略列表、别名、限制声明逐项与代码一致（见上表）。

### d. tamper 反证

在隔离工作树直接改 `scripts/rust-parity/compare-backtest.cjs` 后跑 `node test/_test_rust_parity_compare_backtest.cjs`，完成即恢复（`restored exact: true`，恢复后 19 checks PASS，`git status` 干净）。脚本：`/private/tmp/qa-m2-compare-probe/tamper.cjs`。

| # | 篡改 | 单测结果 |
|---|---|---|
| T1 | `walk` 把 null 视同缺失（`hasA/hasB` 排除 null） | FAIL（exit 1，捕获） |
| T2 | 放宽容差（`absTol` 硬编码 1e-3） | FAIL |
| T3 | 默认关闭引用对账（`checkRelations:false`） | FAIL |
| **T4** | **把 `$.signals[*].created_at` / `$.trades[*].created_at` 加入 `VOLATILE_IGNORE_PATTERNS`** | **PASS（单测未捕获！）→ N3** |
| T5 | 行匹配退化为按位置（忽略 key 候选） | FAIL |
| T6 | 忽略非 matchCfg 顶层 section（粗粒度删除） | FAIL（因顺带删掉 metrics 等被单测捕获） |
| **T6b** | **仅静默跳过未知顶层 section（保留已知非行 section）** | **PASS（单测未捕获！）→ N3** |
| T7 | 跳过 boolean 比较 | FAIL（门层三元组/executed） |
| T8 | 跳过数组长度检查 | FAIL |
| T9 | 重复 key ordinal 恒 0 | FAIL |
| T10 | 跳过行序检查 | FAIL |
| T11 | 引用对账恒 same=true | FAIL |
| T12 | 忽略 `gateLayer.gates[*]` 子树 | FAIL |
| T13 | 缺行分支不产出 missing-row（`if(false && !rItem)`） | FAIL（断言失败） |

单测质量评估：
- **非自证循环 / 非空跑**：单测直接 `require` 被测模块并调用 `compareBacktest`；19 个 `step()` 均执行并计数；`process.exitCode=1` 开头，末尾成功才置 0；包含大量 FAIL 路径断言（非只测样本 PASS）；CLI 用真实 spawn 验退出码 0/1/2；数据不依赖外部/DB/网络。
- **局限（N3）**：未断言 `VOLATILE_IGNORE_PATTERNS` 不含 `created_at`（T4 可静默通过），未断言未知 section 不被静默忽略（T6b 可静默通过），也未锁定双侧悬空引用的期望语义。独立探针 C10/C12 能捕获前两项，但单测自身应补负向断言。

### e. 诚实性与范围审计

- **未宣称完成 182 真实大窗/整引擎对拍**：`scripts/rust-parity/README.md` 明确“未在 182 真实大窗（w1~w4/金狗/大窗口）上实跑验证”“仅比较已导出 JSON，不负责自动运行/录制”“compare.rs 未同步 backtest 扩展”；`docs/rust-migration/README.md` 明确“不自动运行/录制回测，仅比较已导出 JSON……本工具落地本身不宣称 182 大窗/整引擎 Gate 完成”。
- **未改 Rust 生产代码**：提交 11 文件全为 JS 工具/测试/样例/文档；`rust/` 0 改动。`richer-core::compare.rs` 仍仅镜像通用 JSON 契约，README 如实声明未同步。
- **未错误改完成项**：本提交未改 `docs/rust-migration/gates/m2-coverage-report.json` 与 `docs/rust-migration/specs/richer-backtest/backtest-engine.md`；报告仍 `pass=true`（仅覆盖差集门）/`coverageComplete=true`/`complete=false`/`fullGateComplete=false`/`fullGateStatus=INCOMPLETE`，`remainingFullGateGaps` 5 项保持。注意其中“compare.cjs backtest-fixture support not landed”与 spec §7.3“compare.cjs 尚未接入 backtest fixture 支持”已因本提交而过时（N5，非虚假宣称完成，方向保守）。
- **样例无 secret/大文件**：6 个样例共 39,314 bytes（单个 6,067~7,066 bytes）；地址均为 `0xaaa`/`0xbbb` 占位，实验 id `exp-bt-demo`/`exp-bt-test`，UUID 全 0/全 1 占位；正则扫描无 32+ hex 串、无 JWT/API key、无 supabase/api 域名。
- **单测/脚本零 DB 零网络**：静态阅读仅 Node 内建；探针运行环境无网络请求。

### f. 误用导致“假 PASS”排查

| 用法/场景 | 行为 | 结论 |
|---|---|---|
| 未知顶层 section 只在一侧 | `walk` 报 `extra-in-rust`/`missing-in-rust` | 不静默（C12） |
| section 缺失 vs 空数组 / 一侧空一侧非空 | 缺失 vs [] 报 missing/extra；空 vs 非空 `compareRows` 报 missing/extra；双侧空 PASS | 正确（C12） |
| 重复键/重复 ordinal | 同 key 按出现序 ordinal 配对；多出/缺失报行级 diff；换序同 key 内容错位时字段 diff 暴露 | 不静默（C06/C07） |
| 行匹配为空（双侧非空但 key 字段全缺） | 仍按 ordinal 配对做字段深比较，内容差异报 `value-diff` | 不静默（探针 P20） |
| 别名歧义（双别名 / canonical+别名） | 原键保留，暴露 extra/missing | 不静默（C11） |
| 字段数不一致 / 键集不一致 | 对象 key 并集排序逐键，缺键/多键逐条报 | 不静默 |
| `--ignore-volatile` 掩盖非易变字段 | 清单不含 created_at；C10 验证 created_at 仍 FAIL；C12 样本严格 FAIL/volatile PASS | 正确（created_at 不可被预设忽略） |
| `--ignore` 误用 | 只忽略匹配路径；未命中 diff 仍报；hits/matchedPatterns 留痕 | 正确（C14） |
| 关系对账 | 错目标/null/缺字段均 relation-diff；**唯双侧悬空且 ID 不同在 volatile 下漏报（N2）**；`--no-relations` 显式关闭 | 边缘 N2 |
| 非有限数 / 超大数 | NaN 判不等；-0==0；**Infinity vs 任意有限数/负 Infinity 判等（N1）**；>2^53 整数走相对容差（N4，文档已声明安全整数 exact 否则容差） | 边缘 N1/N4 |
| 容差配置 | `--abs-tol 1e999`/config `1e999` → Infinity 被接受，浮点差异全放行且 JSON 输出 `absTol:null`（N7） | 边缘 N7 |
| 输出计数 | `diffCount`/文本 `diffs=N` 为 maxDiffs 截断后的条数而非实际总数（N6） | 轻微误导 |
| `--module json` 误带 backtest flag/config | 静默忽略（坏 config 路径仍 exit 0），不会假 PASS（字段不会被忽略），但可能误导 | N8 |

## 3. 独立探针覆盖清单（摘要）

C01 相同/键序；C02 非浮点/门层三元组/拒绝码/嵌套数组；C03 浮点边界；C04 缺失≠null；C05 普通数组顺序；C06 行序与 `--ignore-row-order`；C07 缺行/多行/重复 ordinal；C08 perToken/key 探测/byToken 对象 map/PnL；C09 引用对账（随机 UUID/错目标/null/缺字段）；C10 volatile 开关与 created_at；C11 别名歧义；C12 未知 section/空 vs 缺失/双空；C13 `--max-diffs`/config 覆盖/错误退出码；C14 `--ignore` glob；C15 `--js-path`/json 模式回归；C16 NaN/-0/±1e308；OBS17 Infinity/悬空引用/2^53/Infinity 容差/json 模式 flag。另有 P01–P24 首轮探针与 followup 探针（同目录）交叉验证，结论一致。

## 4. 发现

### N 级（非阻断）

- **N1（边缘潜在假 PASS；共享 compare.cjs 既有数值契约）**：`numbersEqual(Infinity, finite)` 返回 true——`diff=Infinity`、`scale=Infinity`、`Math.abs(a-b) <= relTol*scale` 即 `Infinity <= Infinity`；`Infinity` 与 `-Infinity` 亦视为相等。复现：原始 JSON `{"x":1e999,"y":1e999}` vs `{"x":100000,"y":-1e999}`（`JSON.parse` 接受 `1e999` 为 Infinity）→ CLI `--module backtest` exit 0，`equal:true, diffs:[]`；直接 API `compareBacktest({x:Infinity},{x:5}).equal === true`。影响：正常 JS/Rust 回测 JSON 导出不会出现 Infinity（JS `JSON.stringify` 与 Rust `serde_json` 对非有限 f64 输出 null），故精确 Gate 管线不可达；但手写 JSON 或内存直调 API 可构造假 PASS。建议 `numbersEqual` 先判 `Number.isFinite(a)&&Number.isFinite(b)`（非有限仅 `Object.is` 同号相等，否则不等）并在 README 声明非有限数不支持/编码约定。
- **N2（边缘观察 preset 漏报）**：`checkTradeSignalRelations.targetOf` 对双侧未解析引用只比较 `kind`（`unresolved`），不比较实际 id；`--ignore-volatile` 下 JS trade 引 `ghost-js`、Rust trade 引 `ghost-rs`（signals 均空或均无该 id）→ exit 0、`relations {checked:2,diffs:0}`。影响：仅 opt-in 的 observation preset 且双侧输入引用已失效时漏报；默认 exact 模式会报 `signal_id`/`metadata.signalId` `value-diff`（实测 exit 1），Gate exact 证据不受影响。建议 `unresolved`（及 `unmatched-signal`）比较时纳入 id 或至少在两侧悬空形式不同时报 `relation-diff`；或 README 明示该边界。
- **N3（单测防线缺口）**：14 项 tamper 中 T4（把 `created_at` 加入 volatile 默认）与 T6b（静默忽略未知 section）不会令 19-check 单测失败（其余 12 项均被捕获）。当前实现正确（C10/C12 独立探针 PASS），但文档明确声明“created_at 不在 volatile”“未知 section 暴露”，单测应补负向断言（如 `!VOLATILE_IGNORE_PATTERNS.some(p=>p.includes('created_at'))`、未知 section 差异断言、双侧悬空引用语义断言），避免后续回归静默通过。
- **N4（安全整数/>2^53 边界，文档已声明但可补充）**：`numbersEqual(9007199254740991, 9007199254740992)` 返回 true——后者超出 `Number.MAX_SAFE_INTEGER`，两侧均不走安全整数精确分支，落入相对容差（diff 1 ≤ 1e-9×9e15≈9e6）。原始 JSON `9007199254740993` 在 `JSON.parse` 阶段即舍入为 `9007199254740992`，解析前无法区分。行为与 compare.cjs/README“安全整数精确、否则 abs/rel 容差”一致（诚实），但建议 README 明确“超过 2^53 的整数不保证精确、相对容差可达 ~9e6”，避免用于大整数 ID/累计值（回测输出计数/时间戳均远小于 2^53、金额用字符串，当前无实际风险）。
- **N5（陈旧文档，非虚假完成）**：`docs/rust-migration/specs/richer-backtest/backtest-engine.md` §7.3 仍写“compare.cjs 扩展支持 backtest fixture ……待后续 / 尚未接入 backtest fixture 支持”，`docs/rust-migration/gates/m2-coverage-report.json` 的 `remainingFullGateGaps` / `knownGaps` 仍写“compare.cjs backtest-fixture support not landed”，与本提交已落地 `--module backtest`（含 `--js-path` fixture 抽取）不一致；本提交未把它们改成完成（方向保守、诚实）。建议后续提交区分“输出对拍扩展已落地”与仍未落地的“录制器/idScript 全站点/182 大窗”，同步更新 spec/报告，或由 Lead/PM 更新。
- **N6（diffCount 截断语义）**：`diffCount = diffs.length` 受 `maxDiffs` 截断；文本 `PARITY_FAIL module=backtest diffs=2（最多显示 2 条）` 在 4 处实际差异时仍显示 `diffs=2`（JSON 同样 `diffCount:2`）。可能误读为总差异数。建议记录 `totalDiffs` 或文案明确“shown N / capped”。（原 compare.cjs json 模式同此行为。）
- **N7（容差校验未拒非有限数）**：`normalizeOptions` 只校验 `typeof number && >=0`，`--abs-tol 1e999` / config `{"absTol":1e999}` 解析为 `Infinity` 被接受，任何浮点差异均判等；且 `JSON.stringify(Infinity)` 输出 `absTol:null`，结果文件看不出实际容差。复现：`perToken[0].v` 1.5 vs 99.5 + `--abs-tol 1e999` → exit 0，`absTol:null`。建议 `Number.isFinite` 强校验并在 CLI/配置报错。
- **N8（json 模式静默忽略 backtest 专属 flag）**：`--module json --config /nonexistent.json`（及 `--ignore`/`--ignore-volatile` 等）exit 0 `PARITY_PASS`，不读取/校验 config。不会导致假 PASS（字段不会被忽略），但用户若忘记 `--module backtest` 会误以为启用忽略/配置。建议 json 模式对 backtest-only flag 报错或告警，或在 help/README 明确仅 backtest 生效。（另：`--ignore` 的通配 `[*]` 仅匹配数字数组下标 `\[\d+\]`，不匹配对象 map 的 `["key"]` 路径；忽略行匹配键字段（如 `created_at`）不会重新对齐行，仍报 missing/extra 行——属可接受的限制，建议 README 一句话说明。）

> 关于分级口径：若按“任何可构造假 PASS 即 B”的绝对标准，N1/N2（及 N7 用户显式超大容差）可升级为 B；本报告判定依据为实际 Gate 使用面——默认 exact 模式、合法 JSON 导出（无 Infinity、引用自洽或行级差异已被捕获）下不可达，且 N1 为 M0 共享契约既有行为，故列 N、不阻断本次 scoped PASS。

## 5. 复现命令

```bash
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-compare-bt 16eefe20e
cd /private/tmp/qa-m2-compare-bt
node test/_test_rust_parity_compare.cjs                  # PASS _test_rust_parity_compare
node test/_test_rust_parity_compare_backtest.cjs         # PASS ... (19 checks)
node /private/tmp/qa-m2-compare-probe/final.cjs          # 17/17 checks (C01-C16 + OBS17)
node /private/tmp/qa-m2-compare-probe/tamper.cjs         # tamper 反证（自动恢复）
```

## 6. 范围结论

**PASS** —— 仅限 `scripts/rust-parity/compare.cjs --module backtest`（`compare-backtest.cjs`）回测输出对拍扩展及其单测/样例/文档。该扩展在默认 exact 模式下满足严格逐位/容差/结构/行匹配/引用对账口径，文档边界声明诚实，未改 Rust 生产代码；8 项 N 级建议（尤其补单测对 `created_at` volatile/未知 section/悬空引用的锁定与 N1/N2 边缘修复）可在后续对拍工作前顺手处理。

**不得**将本 PASS 解读为 M2 Gate 2 / M2-T9 完成：182 代表窗口 warm/frozen 大窗全输出对拍、每臂完整 ReplayEngine tick 重放、真实 M1-T4+M3+M5 端到端 Gate、完整 `IdKind/idScript` 录制与 T5/T6/T7 行级场景 fixtures 仍未完成（`m2-coverage-report.json` `fullGateStatus=INCOMPLETE`）；`richer-core::compare.rs` 未同步 backtest 语义。
