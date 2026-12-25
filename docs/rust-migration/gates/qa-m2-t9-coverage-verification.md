# M2-T9 独立覆盖 fixtures 独立 QA 验证报告

- 验证对象：main `5f1b7b868`（`merge: M2-T9 independent coverage fixtures (165 total; 29/7/119/490 diff=0 honest full-gate incomplete)`），被测提交 `095fe9a95488aecf3c216cc001cf3bc859f4b7e4`（`feat(rust-migration): M2-T9 independent coverage fixtures (29 pt / 7 spt / 119 arms / 490 keys)`）。
- 隔离工作树：`/private/tmp/qa-m2-t9-cov`（`git worktree add --detach ... 5f1b7b868`；main 工作树未改动；未触碰 `/Users/nobody1/Desktop/Codes/richer-js`；所有测试零 DB/零网络）。
- 运行环境：macOS Darwin 24.1.0，Node v23.4.0，Python 3.12（仅用于独立结构审计），Rust 工具链来自 `$HOME/.cargo/env`。工作树原本没有 `node_modules`（主仓库也没有），在隔离工作树内执行 `npm ci --offline --ignore-scripts`（cache 命中 127 包，0.7s）后运行 JS 脚本；未改任何 tracked 文件。
- 合并关系复核：`095fe9a95` 是 `5f1b7b868` 的第二父提交；`git diff --stat 095fe9a95 5f1b7b868 -- scripts/rust-parity rust/fixtures/backtest rust/crates/richer-backtest docs/rust-migration/gates/m2-coverage-report.json docs/rust-migration/specs/richer-backtest/backtest-engine.md` 只显示另一分支并入的 `m2_qa_probes.rs` 新增，M2-T9 交付物内容未被 merge 改动。

## 1. 结论

**本次 M2-T9 独立覆盖 fixtures 交付独立 QA：PASS。**

关键项（a–g）全部通过：fixtures 数量/命名/内容可复现，覆盖报告字段与数字由脚本独立重算逐字节一致，JS oracle 确实调用 JS 生产代码（4 类 JS 生产代码篡改均导致录制器报错或 drift），Rust 16 项测试全绿并真实读取/比对 fixtures，磁盘级篡改反证全部被对应测试/脚本拒绝，报告如实声明 full Gate 仍为 INCOMPLETE 且未宣称 M2 Gate2 完成，无 B 级阻断缺陷。

**不属于本次 PASS 的完成面**：完整 M2-T9 Gate 仍为 `INCOMPLETE`（182 代表窗口 warm/frozen 大窗、每臂完整 ReplayEngine tick 重放、真实 M1-T4+M3+M5 端到端 Gate、完整 IdKind/idScript 录制、compare.cjs backtest 扩展、T5/T6/T7 行级完整场景 fixtures 均未做），报告本身已如实列明，本报告不将其计为完成。

## 2. 检查项与证据

### a. fixtures 实际文件数、命名与结构

| 类型前缀 | 文件数 | 说明 |
|---|---:|---|
| `bt-pt-*` | 29 | 29 个 pointType 各 1 个；共 171 个 hit/miss case；每个 fixture 均同时含命中与非命中（`saw_hit`/`saw_miss` 成立） |
| `bt-spt-*` | **8** | 7 个 sellPointType（`market_maker_loss`/`mega_cap`/`ultra_cap`/`high_cap`/`mid_cap`/`low_cap`/`normal`）+ `bt-spt-active-fallback-001`（active 表回落 + dirty policy/override throw 文案） |
| `bt-arm-*` | 119 | 与 `pointtype-arm-matrix.json` 的 119 个 `gateArms.codes` 一一对应；每个 fixture 含 hit（activated∧hit∧blocked∧pass=false）与 inactive（FP 裁剪、无门行、pass=true）两 case |
| `bt-key-*` | 2 | `bt-key-full-490-001`（数值型 490 键 + 2 shadow = 492 有序项）、`bt-key-types-001`（string/bool 类型映射） |
| `bt-t9-*` | 7 | 既有基础设施 fixtures（pure/block-clock/tick-object/mainloop-stages/graduation/failed/stop），无覆盖声明 |
| **合计** | **165 fixtures** | M2-T9 目录共 166 文件（+`index.json`），3.2 MB；最大单文件 `bt-key-types-001.json` 144,047 bytes；无临时/二进制/宿主路径文件 |

- 独立 Python 审计：165 个 fixture 的 `fixtureId` 唯一且与文件名一致；`slice` 全为 `M2-T9`；`expectMode` 全为 `exact`；`clockScript`/`idScript` 全为对象且 `idScript={}`；无 M2-T9 `schemaGaps`（7 个 schemaGaps 全为既有 M2-T2/T3/T4 fixtures）。
- 覆盖声明独立汇总（从 165 个 JSON 的 `coverage` 段统计）：`pointTypes` 29 项、`sellPointTypes` 7 项、`gateArms` 119 项、`factorKeys` 490 项，无多余声明；引用计数 29/9/119/980（sell fallback 额外引用 low_cap/normal；两个 key fixture 各引用 490 键），无“缺失 case 误报覆盖”：每类实际命中/非命中均在 Rust 回放测试中再次断言。
- 索引：`rust/fixtures/backtest/M2-T9/index.json` 165 条，按 id 字节序升序，每条 sha256 与磁盘文件独立 sha256 全部一致；父 `rust/fixtures/backtest/fixture-index.json` 共 172 条（165 M2-T9 + 7 既有 M2-T2/T3/T4），其中 M2-T9 165 条的 `sha256`/`slice`/`expectMode`/`coverage` 与子索引完全一致，`file` 为 `M2-T9/<id>.json`。
- **N1（文档/提交信息措辞）**：提交主题写“29 pt / 7 spt / 119 arms / 490 keys”，未提 7 个 base `bt-t9-*`，且实际 `bt-spt-*` 文件为 8 个（7 类型 + active-fallback）；覆盖口径 7 个 sellPointType 本身正确，报告 `kindBreakdown` 也如实写 `sellPointTypeFixtures: 8`。仅为提交文案省略，不影响覆盖数字。

### b. `docs/rust-migration/gates/m2-coverage-report.json` 字段与数字复现

已提交报告字段实测：

| 字段 | 实测值 |
|---|---|
| `status` | `COVERAGE_PASS_FULL_T9_INCOMPLETE` |
| `pass` | `true` |
| `coverageComplete` | `true` |
| `complete` | `false` |
| `fullGateComplete` | `false` |
| `fullGateStatus` | `INCOMPLETE` |
| `expectedCounts` | `{pointTypes:29, sellPointTypes:7, gateArms:119, factorKeys:490}` |
| `backtestCoverage.m2T9Independent.coveredCounts` | `29/7/119/490`, `missingTotal=0` |
| `diffCounts`（M2-T9 独立 / all-M2 / union） | 全 0/0/0/0 |
| `registryCrossCheck.pass` | `true`（PT333/SPT8/FP183/CF1/AF3/BPF3 全对齐） |
| `m2Fixtures.count` / `m2T9Count` | `172` / `165` |

复现证据：

- `node scripts/rust-parity/check-m2-coverage.cjs --report /private/tmp/qa-m2-t9-cov-report-rerun.json`：退出 0，耗时 0.28s；输出 `[check-m2-coverage] registry cross-check: OK`、matrix/registry 均 29/7/119/490、`M2 fixtures: 172 (M2-T9 165), consistency=OK, schemaGaps=7`、`m2T9Independent coverage: 29/7/119/490 (missing 0)`、`COVERAGE PASS ... FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)`；重跑报告与仓库提交版 JSON 逐字段 `JSON.stringify` 相等（172,748 字节）。
- 独立直接查询 live JS 注册表：`PTR.POINT_TYPES.length=29`、`SPTR.SELL_POINT_TYPES.length=7`、`Object.keys(FP.GATE_ARM_CODES).length=119`、`new FA({}).getFactorKeys()` 490；版本 `PT333/SPT8/FP183/CF1/AF3/BPF3`；live 490 键排序后 sha256 = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`，与 `bt-key-*` fixture `keySetSha256` 及录制器常量一致。
- 跨环境确定性：`TZ=America/New_York LANG=C`（cwd `/private/tmp`）重跑上述命令，`--report` 输出与仓库报告 `cmp` 逐字节相同，退出 0。

### c. JS oracle 真实性与脚本检查（`record-backtest.cjs` / `record-backtest-coverage.cjs` / `check-m2-coverage.cjs`）

**oracle 调用链（源码独立阅读确认，非仅信注释）**：

| 类别 | 实际使用的 JS 生产模块/函数 | 篡改 JS 生产代码后的独立反证 |
|---|---|---|
| `bt-pt` | `src/market-analysis/point-type-router.js#classifyPointType`（内部 `ConditionEvaluator`）+ `src/trading-engine/core/gate-layer.js#resolveGateActivation/gateUsage`；输入重跑 M3 `classify_point_truth` 并逐值反查 truth | 将 `POINT_TYPE_VERSION` `PT333→PT334`：`record-backtest.cjs --check` 退出 1，报 `Error: pointType truth drift pt_truth_downtrend_recovery_reentry_hit ... PT334 != PT333`（已恢复） |
| `bt-spt` | `sell-point-type-router.js#classifySellPointType/resolveSellPointTypeOverride/effectiveSellPointTypeActive/resolveSellPointTypePolicyOverride` + `sell-gate-layer.js#judgeSellGateLayer` + `factor-sell-filter.js#normalizeFactorSellFilterConfig` | 将 `SELL_CAP_LINES.ultraCapBnb` `27→28`：`--check` 退出 1，报 `fixture drift: bt-spt-ultra_cap-001.json`、`bt-spt-high_cap-001.json`、`index.json drift`（已恢复） |
| `bt-arm` | `factor-pre-buy-check.js#evaluateFactorPreBuy`（按 `BuyPointCheckService.evaluateFactorPreBuy` 同款 `{status:'assessed',...}` 包装）+ `gate-layer.js#decideGateLayer/buildGateLayerSection`；输入来自 M3 `factor-checks/**` 的 plain JSON snapshot/opts | 将 `CONFIRM_AGE_STALE_MIN_SEC` `8→999`：`--check` 退出 1，报 `Error: no gate-layer hit op for arm confirm_age_stale`（已恢复） |
| `bt-key` | `src/trading-engine/core/FactorBuilder.js#buildFactorValuesForTimeSeries`；键全集来自矩阵并交叉校验 live FA | 将 `age: factorResults.age` 改为 `age: 999`：`--check` 退出 1，报 `fixture drift: bt-key-full-490-001.json`、`bt-key-types-001.json`、`index.json drift`（已恢复） |
| 注册/版本/键集 | `check-m2-coverage.cjs` require `point-type-router`、`sell-point-type-router`、`factor-pre-buy-check`、`FourMemeFactorAggregator`、`factor-responders`；`factor-responders` 用于 CF/AF/BPF 版本对账，不参与覆盖判据 | 独立执行 live JS 校验（见 b）；`compare.cjs` 无 backtest 逻辑，与报告 `knownGaps` 一致 |

- **不是硬编码 Rust 期望 / 自证循环**：expected 均由上述 JS 函数实际调用产生；`record-backtest.cjs --check` 在隔离工作树全量重算 165 fixtures 并与磁盘逐字节比对通过。注意 `bt-arm` 的 `snapshot/opts` 来自 M3 JS-oracle fixture 集，报告已明确 scope 为“gate-layer prebuilt-snapshot seam”，未冒充完整 ReplayEngine tick→snapshot。
- **`--check` 模式验证**：`node scripts/rust-parity/record-backtest.cjs --check` → `[record-backtest] --check OK: 165 generated fixtures, index byte-identical (index 165)`，耗时 0.27s，退出 0，不写盘（运行前后 `git status` 干净）。在 `TZ=Asia/Shanghai LANG=zh_CN.UTF-8 LC_ALL=zh_CN.UTF-8`（cwd `/private/tmp`）下同样 OK，证明跨 TZ/LANG/cwd 字节确定。注：`check-m2-coverage.cjs` 本身没有 `--check` 参数（仅 `--report/--quiet`）；默认会覆盖写报告，QA 用 `--report /tmp/...` 复跑并 `cmp` 确认字节一致（见 b）。
- **零 DB / 零网络**：三个脚本静态检查未发现 `fetch`/`createClient`/`.from(`/HTTP 客户端/DB 查询（仅注释与 `Buffer.from`/`Array.from` 命中字符串检索）；使用 `/private/tmp/qa-no-net-guard.cjs` 预加载阻断 `net.connect`/`tls.connect`/`dns.lookup`/`http(s).request`/`fetch` 后，`record-backtest.cjs --check` 仍 OK、`check-m2-coverage.cjs --report` 仍退出 0 且报告逐字节一致；`cargo test --offline ... --test m2_t9_fixtures` 16 passed。运行耗时 0.27s/0.28s，可接受。
- **覆盖声明可信度**：`check-m2-coverage.cjs` 的“covered”由 fixture 的 `coverage` 声明汇总（这是覆盖清单语义）；实际“每条映射 fixtureId 文件真实存在并运行通过”由 Rust `m2_t9_fixtures.rs` 各 family 测试执行 case 级断言（hit/miss、gate 行三元组、490 键逐键值等）补足，非仅靠声明。

### d. Rust 测试

命令：`source "$HOME/.cargo/env" && cargo test --manifest-path /private/tmp/qa-m2-t9-cov/rust/Cargo.toml -p richer-backtest --test m2_t9_fixtures`（首次编译 13.41s；测试执行 0.21s）。

结果：**16 passed / 0 failed / 0 ignored**（`cargo test --offline ...` 复跑同样 16 passed，0.19s）：

- 既有 7 基类：`m2_t9_pure_chain_order_scope_replay`、`m2_t9_block_clock_replay`、`m2_t9_tick_object_axes_replay`、`m2_t9_mainloop_stages_replay`、`m2_t9_mainloop_graduation_replay`、`m2_t9_mainloop_failed_replay`、`m2_t9_stop_semantics_replay`。
- 新增/覆盖：`m2_t9_index_schema_and_parent_registration`、`m2_t9_coverage_report_is_consistent_and_honest`、`m2_t9_independent_point_types_replay`、`m2_t9_independent_gate_arms_replay`、`m2_t9_independent_factor_keys_replay`、`m2_t9_independent_sell_point_types_classify_and_policy_replay`、`m2_t9_independent_sell_point_types_runtime_replay`、`m2_t9_independent_coverage_tamper_negative_controls`、`m2_t9_strict_numeric_comparator_rejects_1000ms_drift`。

逐条读取/比对确认（源码阅读）：`m2_t9_independent_point_types_replay` 遍历 `bt-pt-*` 29 文件并 `value_eq` 每个 case 的 classification/activation/usage；`m2_t9_independent_gate_arms_replay` 遍历 119 个 `bt-arm-*`、经真实 `evaluate_gate_layer_pure` + `BuyPointCheckService` + `FactorChecksPreBuyJudge` 比对五段/`gateLayer`/`metaUpdate`/activation/usage 并断言 AF/cheat/TPA/BP 零调用；`m2_t9_independent_factor_keys_replay` 读 2 个 `bt-key-*` 断言 492 条有序项逐键值/类型与 490 键 sha；`sell_point_types_*` 读 8 个 `bt-spt-*` 做纯分类/policy/dirty throw 对拍并用真实 `ReplayEngine`+`BacktestRuntime` 买卖路径断言卖信号 `sellPointType`/`sellGateLayer`。

### e. tamper 反证（隔离工作树内真实篡改文件，全部恢复并核 `git status` 干净）

| 篡改对象 | 篡改内容 | 观察结果 |
|---|---|---|
| fixture `bt-pt-normal-001.json` | `expected.cases[0].result.type`: `normal → tampered` | `cargo test ... m2_t9_independent_point_types_replay` **退出 101，FAILED**（value_eq panic，line 111） |
| fixture `bt-spt-mega_cap-001.json` | `expected.runtime.pointType.policy.famousHold`: `skip → active` | `cargo test ... m2_t9_independent_sell_point_types_runtime_replay` **退出 101，FAILED** |
| fixture `bt-arm-confirm_age_stale-001.json` | `expected.cases[0].sections.factorCheck.gates[0].blocked`: `true → false` | `cargo test ... m2_t9_independent_gate_arms_replay` **退出 101，FAILED** |
| fixture `bt-key-full-490-001.json` | `expected.cases[0].trendFactors.age`: `2 → 999` | `cargo test ... m2_t9_independent_factor_keys_replay` **退出 101，FAILED** |
| fixture `bt-t9-block-clock-001.json` | `expected.sequences[0].expected.vts[3]`: `+1000ms` | `cargo test ... m2_t9_block_clock_replay` **退出 101，FAILED** |
| 报告 `m2-coverage-report.json` | `complete=true, fullGateComplete=true, fullGateStatus=PASS` | `cargo test ... m2_t9_coverage_report_is_consistent_and_honest` **退出 101，FAILED**，`full M2-T9 Gate must not be claimed complete left: true right: false` |
| 删除 fixture `bt-arm-confirm_age_stale-001.json` | 移到 `/private/tmp` 后重跑 `check-m2-coverage.cjs --report /tmp/...` | **退出 1**；`consistency=FAIL`、`missing M2 fixture file: M2-T9/bt-arm-confirm_age_stale-001.json`；覆盖降至 `29/7/118/490`（missing 1，`confirm_age_stale`）；`m2T9Count=164`、`pass=false`、`status=INCOMPLETE_DIFF` |
| 删 fixture 覆盖声明 `coverage.pointTypes.normal` | 修改 `bt-pt-normal-001.json` 为 `{}` | **退出 1**；`sha256 mismatch`；覆盖降至 `28/7/119/490`（missing `normal`）；`pass=false` |
| fixture 篡改后跑录制器检查 | `bt-pt-normal-001.json` 改 expected | `record-backtest.cjs --check` **退出 1**，`fixture drift: bt-pt-normal-001.json` |
| 子索引 `M2-T9/index.json` sha 篡改 | 首条 `sha256=000...` | Rust `m2_t9_index_schema_and_parent_registration` **退出 101**（`sha256 mismatch`）；`record-backtest --check` **退出 1**（`index.json drift`）；`check-m2-coverage.cjs` **退出 0**（见 N2） |
| JS 生产代码篡改 4 组 | 见 c 表 | 录制器均退出 1（drift 或 fail-fast error），证明 expected 非硬编码 |

所有恢复后 `git status --short` 为空；报告文件均由原字节恢复，fixture sha 与索引恢复一致。

### f. 诚实性检查（fullGate 缺口与未宣称 complete）

- 报告顶层 `status=COVERAGE_PASS_FULL_T9_INCOMPLETE`、`pass=true`、`coverageComplete=true`、`complete=false`、`fullGateComplete=false`、`fullGateStatus=INCOMPLETE`，`honestDiffNote` 明确说明 `pass/coverageComplete` 仅指 fixture 覆盖差集门，不代表 full Gate。
- `remainingFullGateGaps` 明确列出 5 项：① 182 代表窗口 warm+frozen 大窗与完整输出 diff 未做；② 每 pointType/arm 完整 ReplayEngine tick→snapshot 重放未做（bt-pt 为分类器阶段、bt-arm 为 prebuilt-snapshot 接缝）；③ 真实 M1-T4 FA + M3 analysis/gate + M5 shared-module 端到端 Gate 未跑；④ IdKind/idScript 全站点录制未实现 + compare.cjs backtest 支持未落地；⑤ T5/T6/T7 行级完整场景 fixtures 未录制（除 bt-spt 运行时元数据场景）。
- `knownGaps` 7 条、`knownDifferences` 3 条（engine internal status / BlockClock raw 类型 / idScript={}）均在报告与 spec 留痕；spec `backtest-engine.md` 追加 M2-T9 独立覆盖现状并明确“本项验收仍 INCOMPLETE”；`knownGaps` 明确承认 `compare.cjs` 无 backtest 支持（实测 `grep backtest scripts/rust-parity/compare.cjs` 无命中）。
- Rust 测试 `m2_t9_coverage_report_is_consistent_and_honest` 断言 `complete=false`、`fullGateStatus=INCOMPLETE`、`knownGaps` 非空；篡改报告为 complete=true 会被拒绝（见 e）。
- 未发现任何文档宣称 M2 Gate2 complete：`docs/rust-migration/README.md` 仍写“待 Gate 2”“M2 Gate 2 等待用户审批”，方向保守（虽然内容陈旧，见 N5）。
- **N5（陈旧文档）**：`docs/rust-migration/README.md` 仍保留旧状态（如“M2 backtest 20 文件 49”“M2-T9 7 文件”“完整 29/7/119/490 独立 fixtures 待”“诚实 INCOMPLETE_DIFF”等），未随本次提交更新；属陈旧但非虚假 complete 宣称，不影响本次 honesty 结论，建议后续文档同步。

### g. 额外检查（索引、可疑内容、提交面）

- `git show --stat 095fe9a95`：166 文件，+111,412 / -2,818；变更面仅 `docs/rust-migration/gates/m2-coverage-report.json`、`docs/rust-migration/specs/richer-backtest/backtest-engine.md`、`rust/crates/richer-backtest/tests/m2_t9_fixtures.rs`、`scripts/rust-parity/{check-m2-coverage,record-backtest,record-backtest-coverage}.cjs`、`rust/fixtures/backtest/M2-T9/*`（165 fixtures + index）、`rust/fixtures/backtest/fixture-index.json`。**无生产 JS/Rust 源码、无 Cargo 配置/lock 变更**。
- 大文件/临时文件：最大 `bt-key-types-001.json` 144 KB；`du -sh rust/fixtures/backtest/M2-T9` 3.2 MB；无 `.tmp/.bak/~/.DS_Store`；无二进制；grep 未发现 `/Users/`、`/home/`、`private/tmp`、`Desktop/Codes` 宿主路径；fixtures 内 `idScript` 全 `{}`。
- 父索引：`fixture-index.json` 172 条与 165+7 对账通过；M2-T9 条目 `sha256/file/slice/expectMode/coverage` 与子索引一致（`file` 前缀 `M2-T9/` 符合约定）。
- `check-m2-coverage.cjs` 对既有 7 个 M2-T2/T3/T4 `schemaGaps` 仍如实列出，不掩盖。

## 3. 发现的问题

### 阻断级（B）

无。

### 非阻断观察项（N）

1. **N1 提交信息计数措辞**：提交主题“29 pt / 7 spt / 119 arms / 490 keys”省略了 7 个 base `bt-t9-*` fixtures，且实际 `bt-spt-*` 文件为 8 个（7 个类型 fixture + `bt-spt-active-fallback-001`）；报告与 spec 的 `kindBreakdown` 实际为 29/8/119/2/7（合计 165）是准确的。无功能影响，仅提交文案与“fixture 文件数”表述可能引起误解。
2. **N2 `check-m2-coverage.cjs` 不校验子索引 `M2-T9/index.json`**：该脚本只读父 `fixture-index.json` 并扫描磁盘文件，未读 `rust/fixtures/backtest/M2-T9/index.json`。实测篡改子索引首条 `sha256` 后 `check-m2-coverage.cjs` 仍退出 0（`consistency=OK`）；但 `record-backtest.cjs --check`（`index.json drift`）与 Rust `m2_t9_index_schema_and_parent_registration`（sha mismatch，退出 101）均可检出。建议（非阻断）后续让覆盖脚本也核对子索引，或说明子索引由录制器/Rust 测试守卫。
3. **N3 gateArms 覆盖粒度/术语**：`pointtype-arm-matrix.json` 的 119 个 `gateArms.codes` 实际是 `GATE_ARM_CODES` 的 119 个门行 id（键），不是全部字面臂码；4 个门行 id 与臂码不同名（`wash_wallet→wash_wallet_cluster`、`split_buy→split_buy_mid`、`gap_split→gap_split_shape`），`fam_holding` 对应两个臂码（`fam_holding_thin`/`fam_holding_dumping`），fixture 命中 case 只覆盖到 `fam_holding_thin`；矩阵自身还列出 8 个 `policyMissingFromGateArms` 名称未作为独立覆盖项。该 119 全集是既有矩阵/覆盖门定义（M2/M3 共用，非本次提交引入），报告 scope 文案写“arm codes”略不精确；若后续要求按字面臂码逐臂覆盖，需要扩 universe 与 fixtures（非本提交阻断项）。
4. **N4 测试内 tamper negative control 仅内存克隆**：`m2_t9_independent_coverage_tamper_negative_controls` 对 fixture 做内存克隆篡改并验证比较器 panic，不触碰磁盘/覆盖声明；本次 QA 已在外部完成磁盘级 tamper（见 e）。另外 `check-m2-coverage` 的 coverage 门基于 fixture 声明，真实命中/非命中由 Rust 测试作第二道防线；当前数据经独立汇总无虚报。
5. **N5 `docs/rust-migration/README.md` 状态陈旧**：仍写 M2-T9 7 文件/独立覆盖待做/`INCOMPLETE_DIFF` 等旧状态，未反映本次 165 fixtures 与 `COVERAGE_PASS_FULL_T9_INCOMPLETE`；方向保守，未宣称完整，建议同步。
6. **N6 `check-m2-coverage.cjs` 无 `--check` 参数**：默认即写报告到仓库 `docs/...`；QA 通过 `--report /tmp/...` + `cmp` 验证可复现。若需 CI 只检不写，可后续增加 `--check` 或文档说明（非阻断）。
7. **N7 报告一致性测试硬编码计数**：`m2_t9_coverage_report_is_consistent_and_honest` 写死 `count=172`、`m2T9Count=165` 及 `kindBreakdown` 29/8/119/2/7；未来新增 fixture 需同步更新测试（属有意护栏，不是缺陷）。
8. **N8 环境前提**：隔离工作树无 `node_modules`，`record-backtest.cjs` 经 `BacktestEngine → dbManager` require `dotenv`，需先 `npm ci --offline`（或已有依赖）才能跑；不是交付物缺陷，已记录于环境说明。

## 4. 最终判定

**PASS**（本次 M2-T9 独立覆盖 fixtures 交付范围：165 fixtures + JS oracle 录制器 + 覆盖差集门 + 16 项 Rust 回放测试 + 诚实缺口声明）。

- 覆盖数字实测复现：M2-T9 独立覆盖 **29 pointTypes / 7 sellPointTypes / 119 gateArms / 490 factorKeys，diff=0**；all-M2、union 均 diff=0；报告与脚本重跑逐字节一致。
- 完成面严格限定：报告 `complete=false`、`fullGateComplete=false`、`fullGateStatus=INCOMPLETE`；完整 M2-T9 Gate（182 大窗、每臂完整 ReplayEngine tick 重放、真实 M1-T4+M3+M5 端到端、完整 IdKind/idScript、compare.cjs backtest 扩展、T5/T6/T7 行级 fixtures）**仍未完成**，不得将本 PASS 解读为 M2 Gate2 PASS。
