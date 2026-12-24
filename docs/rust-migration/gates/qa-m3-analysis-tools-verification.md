# QA 独立验收报告：M3 analysis-tools（离线 / 策略迭代 CLI + 纯模块）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：commit `20189ac7`（首轮；`feat(rust-analysis,rust-cli): M3 analysis-tools (token classifier/cheat/golden-dog/buy-point/profile CLIs + 196 ops fixtures)`）
- 复验 2 对象：commit `0f214162`（`fix(rust-analysis,rust-cli): analysis-tools QA B1-B2 (golden-dog output; non-ASCII panic) + tools fixtures 231 ops`；该提交本身 27 files / +5613 −382）
- 复验 3 对象：commit `56678e1a`（`fix(rust-cli,rust-analysis): analysis-tools B3 root demask + cross-path check + fast_null`；9 files / +268 −66）
- 复验 4 对象：commit `f01cb335`（`fix(rust-parity): analysis-tools B4 isolated check NODE_PATH + path guard self-test`；仅 `scripts/rust-parity/record-m3-tools-cli-fixtures.cjs` 1 file / +74 −9）
- 验证快照：首轮 `git archive 4f136c3b | tar -x -C /private/tmp/rm-qa-m3-tools`（`20189ac7..4f136c3b` 对本次交付的 27 个文件 diff = 0 字节；验证期工作树 HEAD `1014fdf2` 仅多一份 wallet QA 文档）；复验 2 `git archive 0f214162 | tar -x -C /private/tmp/rm-qa-m3-tools-r2`（`4f136c3b..0f214162` 含中间 9 个其它提交〔M5/M6/traders〕共 101 files；目标 JS 文件 `4f136c3b..0f214162` diff = 0；中间提交不计入本片评判）；复验 3 `git archive 56678e1a | tar -x -C /private/tmp/rm-qa-m3-tools-r3`（工作树并行 analysis-tools 剩余批次 WIP 未提交、不在快照内；目标 JS 文件 `0f214162..56678e1a` diff = 0）；复验 4 `git archive f01cb335 | tar -x -C /private/tmp/rm-qa-m3-tools-r4`（纯 archive 无 `node_modules`；父 `e9845062`；`56678e1a..f01cb335` 另含 M5 engine 提交 `7fd76a85` 与 docs，非本片但与回归有关；工作树并行 WIP 未触碰）
- **当前结论：PASS（复验 4，commit `f01cb335`；本片交付子集）** —— B1、B2、B3 本体、fast_null、B4 均已闭合：干净 `git archive` 快照（无 `node_modules`）+ 仅 `NODE_PATH` 下 `record-m3-tools-cli-fixtures.cjs --check` cross-path/direct 均 rc=0；fixture 无宿主绝对路径；主 recorder `--check` rc=0；守卫自测通过；Rust 回归通过。残留非阻断：守卫边界仍非严格（N15：URL 等 `[A-Za-z]:/` 误命中、无 NODE_PATH 失败路径下 JSON 内 `Require stack:\n` 误报）、PM 台账 N11 未同步、M3 剩余工具/DB 占位网关未完成（详见 §8）。
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md`（956+ 行；实测 sha256 `128a8a040c166e21883f5b7675b444b47d7ad88f010b229ddc3c02abcde5a741`，与 fixture `index.json` / ledger 一致；规格预审 r3 QA PASS）
- Fixtures：`rust/fixtures/analysis/tools/{token_classifier,cheat_regression_lib,buy_point_lib,golden_dog_lib,mine_ladder}.json` + `index.json`（5 fixtures / 196 ops / 196 expectIds / 0 jsOnly；247,093 bytes）
- Recorder：`scripts/rust-parity/record-m3-tools-fixtures.cjs`（复验 2 新增 `scripts/rust-parity/record-m3-tools-cli-fixtures.cjs` + `m3-tools-golden-dog-sandbox.cjs`）
- 复验 2 fixtures：`rust/fixtures/analysis/tools/{token_classifier,cheat_regression_lib,buy_point_lib,golden_dog_lib,mine_ladder,daily_parse}.json` + `index.json`（**6 fixtures / 231 ops / 231 expectIds**）+ `golden_dog_cli.json`（6 cases，未列入 index，见 §6.4）
- 复验 3 fixtures：`index.json` 登记 **7 文件 / 234 ops / 234 expectIds / 6 CLI cases**（`golden_dog_lib` 49→52 +`fast_null_input`/`fast_undefined_input`/`fast_primitive_input`；`golden_dog_cli` 6 cases 入 index，kind=`cli-oracle`）；`golden_dog_cli.json` 以 `__ROOT__` 占位（`rootPlaceholder`）
- 复验 4 fixtures：与复验 3 相同（`rust/fixtures` 在 `56678e1a..f01cb335` 间 0 改动；7 文件/234 ops/6 cases，8 个 JSON blob 与 `f01cb335` 一致）
- 方法：`/tmp` 隔离快照编译/全量测试；Recorder `--check`；独立 Node oracle 探针（直接 `require`/`import` 真实 JS 模块，不依赖研发测试 harness）与独立 Rust 探针（临时 probe 测试直接调用公开 API，仅置于 `/tmp` 快照）；1,879 例随机 JS↔Rust 对拍；CLI 二进制冒烟与真实 366 案 `--list` 字节对拍；golden-dog CLI 输出/批处理探针；逐文件源码审查与静态禁用项扫描。未连接任何 DB/网络，未改仓库代码/spec/fixtures，未 commit；本报告为唯一新增仓库文件。

## 0. 首轮结论摘要（commit `20189ac7`；现行判定见 §6 复验 2）

**结论：FAIL（本片 commit `20189ac7`）** —— 纯函数库、196 ops fixture、Recorder、现有单测与正常域随机对拍整体扎实；但独立探针发现 **2 项 blocking**（1 项 normal-data CLI 输出与 JS 不一致且测试锁死错误行为；1 项校验器对非 ASCII 输入运行期 panic），另有若干 Value 域边界差异、未交付 M3 工具/DB 网关占位与 PM 台账待同步。

| 项目 | 结论 | 证据 |
|---|---|---|
| 编译 / 单测 / 告警 | PASS | `cargo test -p richer-cli -p richer-analysis --offline`：**249 passed / 0 failed / 0 ignored / 0 warning**（richer-analysis 173 + richer-cli 76）；`tools_cli` 13 + `tools_cli2` 8 + `tools_cli3` 4 = 25，`tools_parity` 3；workspace `cargo test --workspace --offline`：**1113 passed / 0 failed / 3 ignored / exit 0**（52 条 warning 全在 `richer-engine/tests/m5_traders_*` 与 `richer-config/Cargo.toml`，非本次 crate） |
| 生产 src 禁用项 / 依赖 | PASS（静态）/ 运行期见 B2 | 新增生产文件无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`unsafe`/`SystemTime`/`Date.now`/`.round()`；`richer-cli` 仅加 workspace 内 `richer-fa` path 依赖，`Cargo.lock` 未变，无新外部 crate |
| JS 基线 / Recorder / Fixture 元数据 | PASS | 目标 JS 文件相对 baseline `093732b3` 与 `4f136c3b` diff=0；`--check` 字节一致（`OK --check：5 fixtures + index 字节一致（196 ops / 196 expectIds）`）；`specSha256` + 7 个 `sourceSha256` 全匹配；196 expectId 唯一、无孤儿、无绝对路径；快照 fixture 与 git blob sha256 逐文件一致 |
| 纯函数独立对照（定向 + 随机） | PASS（正常域；Value 域边界见 N1/N2） | 定向 129 探针中除 B2 与下面 N 项外均一致；随机 **1,879 例（key 顺序/数值位精确/NaN/-0/undefined 标记）0 mismatch**，覆盖 token_classifier/cheat_regression_lib/buy_point_lib/golden_dog_lib |
| `cheat-regression --list` | PASS | 真实仓库 366 案输出与 JS `run.mjs --list` **367 行字节完全相同**（`cmp` 通过） |
| golden-dog-miss CLI / `report.md` | **FAIL（B1）** | 金狗横幅重复打印一次（JS 只打一次）；`report.md` null 值渲染 `null` 而非 `-`；D4 摘要 null pointType 渲染 `null` 而非空串；单测 `tools_cli2` 反把重复横幅断言成“JS parity” |
| cheat 校验器 `loadAndValidateFixtures` | **FAIL（B2）** | 非 ASCII `caseId`/`addr` 触发 Rust 字符串字节切片 panic（`&s[..2]`）；JS 正常返回 `errors` 并在 CLI exit 2 |
| daily-parse | PASS（主协议）/ 畸形输入差异 N3 | step3/step4/step5 实测协议样本与 JS `parse.js` 输出一致；CRLF/缺空格/缺单位/跨行等非协议输入 Rust 更宽松或不同 |
| M3 工具完整度 / 验收边界 | 未完成 | 仅交付纯库 + 6 个 CLI（+ 前序 wallet CLI）；spec T2 build-set/run --dry、T7 GMGN、T8 noconv、T9 case-sync、T10 deploy/migrate/clone、T11 backtest-token-case、T12 exp-cleanup、T13 daily sybil/roster 等**未实现**；全部 DB 网关在二进制中为 fail-loud 占位（无 PostgREST 传输）；详见 §4 |

## 1. 验证证据明细

### 1.1 编译与测试（全部在 `/private/tmp/rm-qa-m3-tools/rust`，`CARGO_BUILD_JOBS=2 --offline`）

| 命令 | 结果 | 明细 |
|---|---|---|
| `cargo test -p richer-cli -p richer-analysis --offline` | exit 0，**249 passed / 0 failed / 0 ignored / 0 warning** | richer-analysis 173（26 个测试二进制，含既有 BP/cheat/factor/sell-gate/TPA/wallet 回归）；`tests/tools_parity.rs` **3**（`tools_fixtures_parity` 190 ops + `class_info_key_order_locked` + `cheat_obs_anchors_key_count_and_rename`）；richer-cli 76（`tools_cli` **13** + `tools_cli2` **8** + `tools_cli3` **4** + m2_t8 16/17 + wallet_profile 12 + lib 6） |
| `cargo test --workspace --offline` | exit 0，**1113 passed / 0 failed / 3 ignored** | 140 个 result 块；52 条 warning 全部来自 `richer-engine/tests/m5_traders_*.rs`（44）与 `richer-config/Cargo.toml`（1 处 manifest warning，合计 52 行 warning），`richer-analysis`/`richer-cli` 0 warning |
| 生产 src 静态禁用项 | 0 命中 | 扫描 `richer-analysis/src/{token_classifier,cheat_regression_lib,buy_point_lib,golden_dog_lib,jstime,jsutil,v8_sort}.rs`、`richer-cli/src/{scan_unknown_factors,cheat_regression,golden_dog_miss,build_token_profiles,exp_tools,buy_point,mine_ladder,daily_parse,tools_json}.rs`；仅注释出现 `Math.round` 字样 |
| 依赖 | PASS | `git show 20189ac7 -- rust/crates/richer-cli/Cargo.toml`：仅新增 `richer-fa = { path = "../richer-fa" }`；`Cargo.lock` 0 变更；`richer-analysis/Cargo.toml` 未变（core/strategy/serde/indexmap 为既有） |
| JS 基线 | PASS | `git diff 093732b3..4f136c3b --` 目标 17 个 JS/脚本文件 = 0 字节；`20189ac7..4f136c3b` 对本片 27 文件 = 0 字节 |

### 1.2 Recorder / Fixture 元数据独立核对

- `TZ=UTC NODE_PATH=/private/tmp/qa-rec-deps/node_modules node scripts/rust-parity/record-m3-tools-fixtures.cjs --check` → `OK --check：5 fixtures + index 字节一致（196 ops / 196 expectIds）`，rc=0；`--check` 后快照 fixture sha256 与 git blob 逐文件一致（未改写）。
- 元数据：`schemaVersion=1`、`baselineCommit=093732b3`（仓库存在 `093732b360a3…`）、`specSha256=128a8a04…`（实测规格一致）、`sourceSha256` 7 项（token-classifier/classifier-constants/cheat lib/cheat run/buy-point lib/mine-ladder/golden-dog lib）逐项实测一致、`nodeVersion=v23.4.0`。
- 结构：`token_classifier` 87、`cheat_regression_lib` 31、`buy_point_lib` 27、`golden_dog_lib` 45、`mine_ladder` 6，合计 196；每文件 op 与 index expectIds 集合相等且无重复；每 op 均有 expect；全文件无 `jsOnly`、无绝对路径泄漏；`tools_parity` 硬断言 `js_only == 0`、`total_ops >= 190`。
- Recorder 零 DB/零网络：仅本地 `fs` + `require/import` 真实 JS 模块（需 node_modules 仅因 `ethers` 等传递依赖；本次用 `/private/tmp/qa-rec-deps/node_modules` 离线跑通）。

### 1.3 独立 JS oracle 定向探针（不依赖研发 harness）

`/private/tmp/qa-probe-tools/node_probe.mjs`：直接加载 JS 模块（token-classifier、cheat lib、buy-point lib、golden-dog lib、parse.js、run.mjs 源码抽取 `obsAnchors`）共 129 个探针；Rust 侧临时测试 `qa_tools_probe.rs` 调公开 API 生成同结构结果，逐 key 顺序比对。**104 项完全一致**（含 4 项为探针命名差异、非行为差异），其余 22 项归类：

- **blocking 1 项**：`cheat.val_non_ascii_caseid`（+ `addr`）→ Rust panic（B2）。
- **golden-dog 边界 4 项**：`fast_below_null`、`fast_null_input`、`legs_edge`、`select_exclude_string`（N2）。
- **token_classifier Value/类型边界 7 项**：`metrics_empty`、`metrics_traders_1_vs_str`、`blockdrops_nan_bn`、`cfm_ratio_string`、`cfm_mc_string`、`ct_lowact_missing_ts`、`fc_ts_missing`（N1）。
- **buy_point 2 项**：`filter_grade_false`、`fwd_horizon_str`（N2）。
- **daily_parse 畸形/CRLF 8 项**：`token_crlf`、`wallet_no_ws`、`wallet_newline_ws`、`scan_spaces`、`scan_nodump`、`build_bad_days`、`build_bad_wallets`、`build_no_unit`（N3）。

重点确认一致项（正常域）：`classInfo` 13 键及顺序、`classifyToken` 顶层键序、`reason` 缺省 undefined 键保留、9000/6000 硬编码与 config 覆盖、`pumpDumpPeakSeconds` 覆盖、闪崩闭窗 `[tj-W,tj]`、blockDump 连续块/排序/不回弹、`computeFirstIdleVisibleAt` 双触发取早/大额断流打破/缺 ts 跳过、`anchorCountAt` 边界/倒退/坏日期、`buildCase`/`updateExpect` 默认值、`toCsv` BOM/转义、`fmtGateRow`、`episodePnlBnb` 6 位/负仓/卖先于买、`computeForwardReturns` 半开窗/outlier、`legsForReplay` 兜底 id/重复 id、`pickEarliestShouldBuy`、`computeLegsAgeUnion` 单边/OR 无界（`-Infinity/Infinity`）等。

### 1.4 独立随机 JS↔Rust 对拍（正常输入域）

- 生成：`fuzz_gen.mjs` 固定种子产 **1,879 例**（JS 真实模块计算并用 `core-fixture-codec.cjs` encode）；
- 跑：`qa_fuzz_probe.rs` 调 Rust 公开 API 输出 encode 结果；
- 比较：键顺序敏感 + 数值精确（非浮点差 0；NaN/-0/$jsUndefined 标记精确）→ **1,879 / 1,879 一致，0 mismatch**。
- 覆盖：`tc.findFlashCrashPeriod`/`findBlockDump`/`computeTickMetrics`/`computeViolentCrashBlocks`/`computeMaxBlockDropPct`/`classifyToken`/`computeFirstIdleVisibleAt`/`mapDbTickRow`/`classifyFromMetrics`；`cheat.anchorCountAt`/`loadAndValidateFixtures`/`updateExpect`/`buildCase`/`interpret`；`bp.dedupeBuySignals`/`computeForwardReturns`/`buildEpisodes`/`episodePnlBnb`/`quoteTokenOf`/`buildTradePoints`/`filterByCheatGrades`；`gd.selectGoldenDogs`/`isFastGraduation`/`classifyMissBySignals`/`classifyZeroSignalSubBucket`/`normalizeSignal`/`legsForReplay`/`pickEarliestShouldBuy`/`toCsv`/`fmtGateRow`/`computeLegsAgeUnion`。
- 说明：随机生成器刻意只采样正常类型域（数值/字符串/null/undefined 键）；B2 非 ASCII 输入与 N1/N2 的类型/畸形边界不在随机域内，由定向探针捕获。

### 1.5 CLI 二进制冒烟与逐字对拍

- `richer-cli cheat-regression --list`（`RJ_ROOT`=快照，真实 366 案 `scripts/cheat-detection/fixtures.json`）与 `node scripts/cheat-detection/run.mjs --list`：均 exit 0、367 行、**`cmp` 字节相同**。
- Jev/LLM 守卫：`cheat-regression --add 0xabc --case CD999 --note x` → stderr `UNSUPPORTED_LIVE_LLM: cheat-regression --add …` exit 3；`--add` 空值 → exit 2；`buy-point run`（无 --dry）→ `UNSUPPORTED_LIVE_LLM` exit 3；`buy-point run --dry` → `buy-point run --dry: 未完成（依赖 buy-point-state-builder 纯模块，见 M3 tools 实现报告）` exit 1（**spec §1.2 表格要求支持 --dry，见 §4**）。
- 其他退出码冒烟：`scan-unknown-factors` 占位网关 → `FATAL experiments 查询失败: …真实 DB 网关未接线…` exit 1；`golden-dog-miss` 无参 → usage exit 1；`exp-types` 无参 → usage exit 2；`exp-window` 无参 → `ABORT 用法：…` exit 9；`build-token-profiles` 无参 → 提示 exit 1；`daily-parse token` 读 stdin → JSON exit 0。
- `tests/tools_cli*.rs` 24+1 个 fake-gateway 测试覆盖 scan（分集/互斥/重复 finding/>1000 分页/错误 exit1）、cheat（list/dry 成功不写存档+error 行写 dry 存档/update-expect 命中与 baseline-only 不可命中/experiment dry 建档/replay 分布与 show/live guard）、build-token-profiles（协议行/行 schema/days keyset/续跑与指纹拒跑）、golden-dog（参数/interactive bucket/快出内盘/window list dry/deep D4）、exp-types/exp-window（成功+全部断言与 exit 9 路径）、build-set-signals（标记/limit/计数错误/缺参）、mine-ladder 6 ops fixture。

### 1.6 golden-dog 输出/批处理独立探针（临时 Gateway，仅 `/tmp` 快照）

- 批/分页：250 候选 → `token_profiles_batch` 批大小 `[100,100,50]`（DIV-M3-TOOLS-002）；`token_creates_batch` 对 100 token 批按 `offset=0/1000` 翻页（页0 1000 行 + 页1 1 行），首页首行 kept、分页继续；`SIZES` 断言通过。深挖全部失败（坏腿条件）→ 250 条 `⚠ 深挖失败`、`D·D3_OR_D4: 250`、进程 **exit 0**（JS async main 返回值被丢弃的 quirk 已按 OQ-5 复刻）。
- 输出探针（`qa_gd_probe.rs`）：`--exp … --deep --dry` 与同非 dry 输出见 §2 B1；CSV/JSON 结构正常（BOM、12 列、null 保留）。

## 2. Blocking 项（最小反例 / 期望 / 依据）

### B1. `golden-dog-miss` CLI 正常数据输出与 JS 不一致（3 处），且单测锁死错误行为

**位置**：
- `rust/crates/richer-cli/src/golden_dog_miss.rs:975-977`（横幅 `env.logs.push(gold_line.clone()); env.logs.push(gold_line);`）
- `rust/crates/richer-cli/src/golden_dog_miss.rs:700-705`（`build_report_markdown` 用 `opt_or_null(...).js_to_string()` 代替 JS 的 `?? '-'`）
- `rust/crates/richer-cli/src/golden_dog_miss.rs:626-634`（`print_summary` D4 行用 `opt_or_null(should_buy_type).js_to_string()` 代替 JS 的 `?? ''`）
- 错误断言：`rust/crates/richer-cli/tests/tools_cli2.rs:530-532`（`assert_eq!(env.logs[2], gold_line, "banner printed twice (JS parity)");`）

**JS 事实（`scripts/golden-dog-miss/run.mjs`）**：
1. 横幅只在 L300 打印**一次**（全文件唯一 `== 金狗 ==` 输出点；不存在第二次）。
2. `buildReportMarkdown` L475：`- 最高涨幅 ${r.max_change_percent}% / 最终 ${r.final_change_percent ?? '-'}% / 分类 ${r.category ?? '-'} / 峰值市值 $${r.peak_mcap_usd ?? '-'}`。
3. `printSummary` L458：`   ${r.address} ${String(r.symbol).padEnd(10)} ${r.max_change_percent}% → ${r.should_buy_leg} ${r.should_buy_type ?? ''} @ ${r.should_buy_ts}`。

**最小反例与实测（`qa_gd_probe.rs`，合法数据）**：

| 场景 | JS 期望 | Rust 实测 |
|---|---|---|
| 任意金狗（`--exp … --deep --dry` 或非 dry） | 日志中 `== 金狗 == …` 恰 1 行 | 连续输出 2 行完全相同的 `== 金狗 == 涨幅 ≥ 500% …：1 只（快出内盘剔除 0 只）`（logs[1]、logs[2]） |
| profile 行 `final_change_percent: null, peak_mcap_usd: null`（max_change_percent=900、category=quality） | `report.md`：`- 最高涨幅 900% / 最终 -% / 分类 quality / 峰值市值 $-` | `report.md`：`- 最高涨幅 900% / 最终 null% / 分类 quality / 峰值市值 $null` |
| D4 命中腿无 `pointType`（自定义/新包；`should_buy_type: null`） | 摘要：`  0x… AAA        900% → P1  @ 2026-01-01T00:00:00.000Z`（`P1` 后空串 + 空格） | `  0x… AAA        900% → P1 null @ 2026-01-01T00:00:00.000Z` |

（`final_change_percent`/`peak_mcap_usd` 在 `golden_dog_miss` profile 组装中明确写 `p.final_change_percent ?? null` / `p.peak_mcap_usd ?? null`；`pointType` 缺省在 `legsForReplay` 中为 `null`。CSV/JSON 输出本身正确——CSV 空串、JSON null——仅 stdout 关键行与 `report.md` 文本偏离。）

**spec / JS 依据**：spec §2.3.2「输出」规定 `printSummary` 分桶与 D4 列表、`buildReportMarkdown` 逐项文案；§4「每片验收门槛」要求「CLI 协议测试：stdout 关键行逐字比对；文件产物字节/归一化比对」。现状测试反将重复横幅当作 JS parity，属弱/错误断言。

**修复要求**：
1. 删除重复 `env.logs.push(gold_line)`（仅保留一次）；同步修正 `tools_cli2` L530-532 断言为「恰一次」。
2. `build_report_markdown` 的 `最终/分类/峰值市值` 使用与 JS `?? '-'` 一致的 null/undefined 默认（非 null 原值原样输出）。
3. `print_summary` D4 行的 `should_buy_type` 用 `?? ''` 语义（nullish → 空串；`should_buy_leg`/`ts` 保持原样）。
4. 补 `report.md` 内容断言与 D4 摘要行断言（含 null 字段、无 pointType 腿），避免再次锁错。

### B2. `cheat_regression_lib::load_and_validate_fixtures` 对非 ASCII `caseId`/`addr` 运行期 panic

**位置**：`rust/crates/richer-analysis/src/cheat_regression_lib.rs:55-61`（`is_valid_cd`：`if bytes.len() < 3 || &s[..2] != "CD"`）、`:63-68`（`is_addr`：`bytes.len() == 42 && &s[..2] == "0x"`）。

**JS 事实（`scripts/cheat-detection/lib.mjs:33-38`）**：`/^CD\d+$/.test(c.caseId || '')` / `/^0x[0-9a-fA-F]{40}$/.test(c.addr || '')` 对任意字符串安全返回 false，收集 `errors`；`run.mjs` 校验失败打印 `fixtures 校验失败:` 并 exit 2。

**最小反例（实测 `catch_unwind` 捕获 PANIC）**：
- `loadAndValidateFixtures({cases:[{caseId:'C€', addr:'0x'+'a'.repeat(40), anchor:{tickCount:1}, expect:{verdict:'cheat'}, expectSince:'s', expectBecause:'b'}]})`
  - JS：`{cases:[…], errors:['C€: caseId 须为 CD<n>']}`（run.mjs → exit 2）
  - Rust：**panic**（`&s[..2]` 字节 2 落在 `'€'` 内部，非 char boundary；`'€'` 3 字节，`s="€"` 同样触发）——CLI 以 Rust panic（101）退出而非校验错误 exit 2。
- `addr: 'é' + 'a'.repeat(40)`（字节长 42）：JS `errors:['CD1: addr 须为 0x+40hex']`；Rust 同样在 `&s[..2]` panic。

**spec / 红线依据**：spec §2.1.2「校验失败 `run.mjs` exit 2」、§6.2 cheat runner 退出码 2；生产代码不应存在可由输入触发的 panic（本片静态扫描虽无字面 `panic!`，但字节切片是隐式 panic）。

**修复要求**：
- `is_valid_cd` 改为 `s.as_bytes().starts_with(b"CD")`（或 `s.get(..2) == Some("CD")`）并保留 `bytes[2..]` 全 ASCII 数字；`is_addr` 改为 `s.as_bytes().starts_with(b"0x")` + 长度/16 进制字节检查。
- 补 fixture op（`cheat_regression_lib.json`）与 CLI 测试：非 ASCII caseId/addr 应产出 errors（非 throw/panic），`--list`/run 以 exit 2 报 `fixtures 校验失败`。

## 3. 非阻塞遗留与建议（N1–N13）

| # | 项 | 事实 / 最小反例 | 建议 |
|---|---|---|---|
| N1 | token_classifier Value/类型边界差异（正常协议域外） | ① `computeTickMetrics([])`：JS 抛 TypeError（`ticks[peakIdx].ts`），Rust 返回 `null`（`token_classifier.rs:540-544`，spec 已写「空 ticks 不调用」）；② `uniqueTraders` 用 `Vec<String>`：`traderAddress:1` 与 `'1'` JS Set=2、Rust=1（`:566-569`）；③ `_compute_block_drops` 用 `f64` 相等而非 SameValueZero：`blockNumber:NaN` 两个 tick JS 归为 1 block（返回 `[NaN]`）、Rust 计 2 块返回 `[]`（`:393-399`）；④ metric 字段为字符串时 JS diagnostic `toFixed` 抛 TypeError，Rust `to_num` 正常返回（如 `maxMarketCap:"15000"` / `beforePeakMaxMinRatio:"2.5"`）；⑤ low_activity 缺 `ts`：JS `firstTickTime/lastTickTime` 为 `undefined`，Rust 归一为 `null`；⑥ `findFlashCrashPeriod` 缺 `ts`：JS 输出 `undefined` 时刻，Rust 输出 `NaN`；字符串 `ts`/`priceBnb` 输出类型同理（返回原始值 vs 数值化）。 | 生产 slim tick 域均为数值/字符串，不影响当前 fixture 域；建议按项目 `DIV-M3-*` 惯例：要么按 JS 类型动态复刻（Map 用 SameValueZero、Set 保原值、`ts` 保留原值、缺字段按原文），要么在 divergence.json 登记为 accepted-lead 并补/jsOnly 反例。移除 `computeTickMetrics([])` 的静默 null 兜底（或明示契约并登记）。 |
| N2 | golden_dog_lib / buy_point_lib 畸形输入边界 | ① `isFastGraduation({...,belowBlocks:null})`：JS 默认参数只对 undefined 生效 → `span < null` 恒 false；Rust `is_nullish` 回落 4 → true。`isFastGraduation(null)` JS TypeError、Rust false。② `legsForReplay([null])` JS TypeError，Rust 合成 `P?` 条目。③ `selectGoldenDogs(profiles,{excludeCategories:'wash'})`：JS `new Set('wash')` 逐字符，Rust 非数组当空。④ `filterByCheatGrades` 当 `token_address:''` 且 gradeMap 含 `''`：JS excluded.token `""`、Rust `"undefined"`（`:516-524`）。⑤ `computeForwardReturns(...,{horizonsSec:['60']})`：JS 保留字符串数组，测试 harness 数值化后为 `[60]`。 | 均为非协议输入；建议与 N1 一并登记/收紧到 typed 入口或补 jsOnly 例；`excludeCategories` 可显式断言数组。 |
| N3 | daily_parse 畸形/CRLF 输入差异（主协议一致） | 实测协议样本（step3/step4/step5 scan/build）与 JS 完全一致；差异全在畸形输入：① CRLF 输出：JS `/m` 的 `$` 可匹配 `\r` 前（`token 全集 12\r\n`、`  wash 4\r\n` 均能解析），Rust 按 `\n` 切行后残留 `\r` 匹配失败（`tokens=null`、category 空）；② Rust 多处 `skip_ws0` 允许零空白，JS `\s+` 要求空白（如 `[阶段1]stale 10 行`、`[拉取]完成：DB4494487行` JS 不匹配、Rust 匹配；`wallet_newline_ws` 跨行 `\s` JS 能匹配、Rust 行内失败）；③ Rust 多处理尾单位缺失（`一档强边(x): 12 只`、`已写入 p（1 簇 + 2 分发号 / 3 只）` JS 不匹配、Rust 匹配）；④ `[缓存] pair 统计 dump →（9 对，1.5 MB）` 空路径 JS 不匹配、Rust 解析 `cache_mb=1.5`；⑤ `pair 缓存: 10 条（days=abc，wallets 统计 5 个）` JS 不匹配、Rust 得 `cache_pairs=10`。 | 真实 182/Linux 协议输出不含这些形态；但 daily parse 的职责是协议漂移防线，Rust 过宽会让「删空格/改单位」类漂移不被发现。建议对齐 JS 正则精确语义（至少要求 `\s+` 与单位字面量；CRLF 可按 JS /m 兼容）；把 `_test_daily_parse_summary` 全部用例（含反例）进 fixture `tools.daily_parse`。 |
| N4 | `buy-point build-set-signals` 损坏 ticks 文件静默跳过 | 文件存在但 JSON 非法时：JS `JSON.parse` throw → 外层 catch `console.error(e.message); exit 1`；Rust `parse_ordered` Err → 打印 `warn: ticks 文件缺 … 跳过` 并继续 exit 0（`buy_point.rs:288-297`）。与「fail-loud 绝不静默截断/缺数据」纪律不符（仅畸形产物触发）。 | 解析失败与文件不存在区分：解析失败 fail-loud exit 1；补测试。 |
| N5 | cheat-regression CLI 边界/文案差异 | ① `loadTokenMeta` 查询错误：JS `wss_events 查询失败: <msg>`，Rust 直接透传 gateway `msg`（`cheat_regression.rs:325-326`）；② 模式优先级：`--list --experiment X`（非 dry）JS 先走 list 无 Jev exit 0，Rust 先命中 experiment live guard → exit 3（同理 `--list --add …`）；③ dry 头行 `c.symbol === null`：JS 模板 `${null}` → `"null"`，Rust 归一为 `"undefined"`（`:633`）；④ `--update-expect` 时旧 `expect.verdict` 缺失：JS `JSON.stringify(undefined)` 模板 → `"undefined"`，Rust `compact_stringify(Undefined)` → `"null"`（`:1080`）；⑤ `replay` data/ 目录不存在：JS replay.mjs uncaught ENOENT exit 1，Rust 报 `data/ 无 cd-run 存档` exit 2（目录存在无文件两者均 2）；⑥ `--show` anchor 若为非数值（字符串/对象）JS 原样模板输出，Rust `compact_stringify` 加引号；⑦ 原 `replay.mjs` 奇数非 `--` 参数 TypeError exit 1 的 quirk 未复刻（Rust 统一严格 parser → exit 2）。 | 正常协议路径大多不触发；建议统一错误前缀、把 list 优先于 live guards（与 JS main 顺序一致）、修正文案；在 spec/divergence 记录奇数参数与 stack 差异。 |
| N6 | `exp-types` 缺实验文案 | JS `'EXP_MISSING ' + (e.error && e.error.message)`，`.limit(1)` 查无行时 `e.error=null` → 输出 `EXP_MISSING null`；Rust 输出 `EXP_MISSING undefined`（`exp_tools.rs:65`，测试 `tools_cli3` 断言锁定了 `undefined`）。exit 4 一致。 | 改为 `null` 并同步测试；或按真实 supabase 错误对象约定统一文案。 |
| N7 | `build-token-profiles` 错误文案/路径差异 | ① 实验查询错误：JS `.single()` 报错 → `实验不存在: <error.message>`（无 FATAL，exit1）；Rust 网关 `Err` 走 `?` → `FATAL <msg>`；无行 `None` → `实验不存在: undefined`（JS 若空结果则为 PGRST116 message，纯空对象语义为 `null`）；② `latest_tick` 无行：JS `wss_price_ticks 最新行查询失败: null`，Rust `: undefined`（`:440`）；③ `main().catch` JS 打 `FATAL message stack`，Rust 无 stack；④ resume 文件含额外块号 > chunkCount 时 JS 分母 `chunkCount - done.size` 可为负，Rust `saturating_sub` 为 0；⑤ 追加 resume 文件失败 JS throw，Rust 静默；⑥ `opt_iso` 对 `firstTickTime=0` 输出 1970 而非 JS falsy→null（`build_profile_row` 用 is_nullish）；⑦ `latestMs` 用 `date_parse_value`（Date.parse 语义）而非 `new Date(ms/getTime)`——DB 列恒为 timestamptz ISO 串故等价，数值输入会不同。 | ①–③ 属错误路径协议，建议对齐 spec B10-5 分流并补 fake-gateway 断言；⑥ 按 JS `r.firstTickTime ? …` 用 truthy；⑦ 可用 shared `date_ms_of`。 |
| N8 | golden-dog 参数空串/畸形细节 | ① `--exp ""`/`--window ""`：JS `argVal` 空串 falsy → usage；Rust `Some("")` 视为已给（`golden_dog_miss.rs:154-183`）；② `--exclude-cat ""`：JS `'' || default` → 默认三项；Rust 拆成空数组（不剔除任何分类）；③ `--pack ""`：JS 回落 `trading-standard-v1`，Rust 空 key；④ `--min-gain` 在处理上两侧一致；⑤ `fetchSignalsByToken` 只 order created_at 无 id 次级键（spec OQ-5 已列，Rust 沿袭，跨页同时间戳风险仍在）。 | 把空串按 JS `||` 语义归一；若后续维护 fetchSignalsByToken 建议补 id tie-break 并登记。 |
| N9 | fixture/测试覆盖缺口与弱断言 | ① spec §6.1 建议的 CLI/DB fixture（`tools.cheat_run_dry`、`tools.cheat_live_llm_guard`、`tools.build_set_db_queries`、`tools.build_set_signals`、`tools.golden_dog_run`、`tools.scan_unknown_factors`、`tools.build_token_profiles`、`tools.daily_parse`、…）本次未录制；现有 5 fixture 仅纯函数库 196 ops，CLI 行为靠 Rust fake-gateway 单测（无 JS oracle 逐字对照）。② `tools_cli2::FakeGdGateway.batch_sizes` 采集后**从未断言**（弱断言）；golden-dog >100 批/翻页本报告用临时探针验证通过（[100,100,50]、offset 0/1000），建议落入正式测试。③ golden-dog 测试不断言 `report.md`/CSV/JSON 内容；cheat `--experiment --dry` 不断言 archive 内 digest 键值。④ 0 个 `jsOnly`/divergence 登记，但 N1/N2 存在实际 Value 层差异（弱比较面）。⑤ `mine_ladder` 未覆盖 `factorParams` 传入路径；非字符串 condition 的抛错文案未核对。 | 按 spec §6.1 补 JS oracle CLI 夹具（可先做纯组装函数抽取）；补弱断言；为 N1/N2 登记或修复后加反例。 |
| N10 | 真实 DB 网关全部未接线（集成边界） | 二进制中 `scan-unknown-factors`/`cheat-regression`/`golden-dog-miss`/`build-token-profiles`/`exp-types`/`exp-window`/`buy-point build-set-signals` 均使用 `Unavailable*Gateway`，首个查询即 fail-loud 报「真实 DB 网关未接线」；`richer-supabase` 尚无 PostgREST 执行器接线。与 M2/M4/wallet N5 先例一致（QA 不单独判阻断），但**当前不是可部署态**：182 工具切换/日更 step3 前必须补真实 Supabase 网关实现与集成测试。 | Lead/PM 在 Gate 3 明确后置切片与截止点；在 ledger/spec 标注「真实 DB 传输待接线」。 |
| N11 | PM 台账 / 登记不同步 | ① `ledger.json`：`tools.cli.status` 仍「analysis-tools implementation pending」，pending 列仍列本片工具；`migrationProgress`/README/test-matrix 仍写「analysis-tools 待」/「implementation pending」；`fixture-index.json` 仅 `qaStatusByGroup.tools.analysis-tools = "…implementation pending"`，无 `rust/fixtures/analysis/tools` 条目（sha/bytes/ops）。② `golden_dog_miss.rs:6` 注释声明「DIV-M3-TOOLS-004 quirk」，但 `divergence.json` 仅有 `DIV-M3-TOOLS-001/002`（golden-dog exit0 仅列在 spec OQ-5；`DIV-M3-TOOLS-001` 因 build-set 未实现尚无落点）。③ `status_json().migrationStage` 仍 `"M2-batch2"`；usage 对 scan/golden/cheat 未标占位网关。 | 修复 B1/B2 后由 PM 同步 ledger/fixture-index/test-matrix/README；登记 `DIV-M3-TOOLS-004`（或删注释）并固定 golden-dog exit0 条目；更新 migrationStage。 |
| N12 | 跨 crate 重复实现（owner 边界） | ① `richer-analysis::jstime`（Date.parse/toISOString）与 `richer-backtest::time_iso`、`richer-web::js::date_parse_ms`/`time_fmt`、`richer-analysis::tpa_service` 内 `date_parse_value_coerced` 各有一份；② `richer-analysis::v8_sort` 为 `richer-strategy::strategy::priority` V8 TimSort 的第二份手工拷贝（注释自述 adapted）；③ `richer-analysis::jsutil` 对 `JsVal`/`jsnum` 的 prop/to_num/obj_set/to_fixed 做薄封装，与 `richer-strategy::JsValue` 助手部分重叠。 | 本次未发现功能偏差；建议 Lead 定一个共享 owner（如 `richer-core::jstime` / 通用 `v8_sort` / jsutil），后续按 owner 合并，避免多份日期/排序语义漂移。 |
| N13 | 小项 | ① `exp-window` 读回 `config.backtest` 缺失：JS `got.config.backtest` 取属性 TypeError → FATAL exit 1，Rust 回退 `{}` → `ABORT 回读不符` exit 9（畸形网关返回才触发）；② `exp-window` `row.experiment_description` 为非字符串真值时 JS 原样传值、Rust 转字符串；③ `golden_dog_miss` 非 dry 写文件/`golden-dog` `--list` 写文件 Rust 忽略 IO 错误（JS throw FATAL）；④ `cheat-regression` `write_fixtures_safely` / `cmd_run` 写存档错误 Rust 忽略（JS FATAL）；⑤ `build-set-signals` 无 `--set` 时 JS 取 `args[0]` 当 set 名 quirk 未复刻（Rust usage exit1）；⑥ `daily_parse` CLI 不在 spec 强要求（可选），未知 kind exit2。 | 低优先级；建议写文件失败至少 stderr 告警（失败即 FATAL 更贴近 JS）。 |

## 4. 本片范围与 M3 工具剩余清单（验收边界）

**本片（`20189ac7`）实际交付**：`richer-analysis` 4 个纯库模块（`token_classifier` / `cheat_regression_lib` / `buy_point_lib` / `golden_dog_lib`）+ `richer-cli` 的 `mine_ladder` 库、`daily_parse`、`tools_json`，以及子命令：`scan-unknown-factors`、`cheat-regression`（list / run --dry / replay / update-expect / experiment --dry / live-LLM exit3 守卫）、`golden-dog-miss`（exp/window/list/deep/dry）、`build-token-profiles`、`exp-types`、`exp-window`、`buy-point build-set-signals`（+ `buy-point run` 非 dry exit3 守卫）与 5 fixtures/196 ops。`build-wallet-profiles` 来自前序 `f06d7c9b`（已另有 QA 报告）。

**相对 spec 的未交付/缺口**（不属本片已改文件，但阻止「整体 M3 analysis-tools / Gate 3」结项）：

| spec 项 | 状态 | 缺口 |
|---|---|---|
| T1 `cheat-regression` | 大部分已实现 | 非 dry/`--add` 按裁定 exit3（设计内）；`--replay` 为 unified 参数而非独立 `replay.mjs` 子命令；奇数参数 quirk 未复刻；无 JS-oracle CLI fixture |
| T2 `buy-point` | 部分 | `build-set` CLI 未实现（DIV-M3-TOOLS-001 ladder 契约待落）；`run --dry` 未实现（二进制 exit1「未完成」，spec §1.2 要求支持）；`mine-ladder` 仅库（无独立 CLI）；`build-set-signals` 已实现（N4） |
| T3 `golden-dog-miss` | 已实现（B1 待修） | 输出/测试 bug（B1）；无 `tools.golden_dog_run` fixture |
| T4 `scan-unknown-factors` | 已实现 | 真实 DB 网关占位；无 JS-oracle CLI fixture |
| T5 `build-token-profiles` + classifier | 已实现 | 错误路径文案（N7）；真实 DB 网关占位；无 `tools.build_token_profiles` fixture |
| T6 `build-wallet-profiles` | 前序已交付 | 其自身 QA 已记录 N 项与 DB 占位 |
| T7 GMGN 两工具 + `richer-cli::gmgn_client` | **未实现** | 含 `tools.gmgn_*` fixture |
| T8 `tmp-noconv-tokens`（+ `tmp-round-pnl` M2） | **未实现** | — |
| T9 `case-sync` + `richer-analysis::case_collection` | **未实现** | 共享核心与 CLI 均缺 |
| T10 `strategy deploy/derive/migrate`、`clone-experiment`、`strategy_library` 仓库 | **未实现** | 仅 `exp-types`/`exp-window` 已实现；OQ-4 外置版本化策略包 JSON 尚无 |
| T11 `backtest-token-case` | **未实现** | create/run/report |
| T12 `exp-cleanup` + 旧四步 | **未实现** | 含纯函数 fixture |
| T13 daily sybil/机器名单/run-daily | 仅 `daily_parse` | `scan-copy-trade-clusters`/`build-sybil-clusters`/`build-machine-wallets-roster`/`run-daily` 未迁 |
| T14/T15 | 归 M6/M4 | 不在本片 |
| spec §6.1 fixture 全表 | 仅 5 个纯库文件 | CLI/DB 行为 fixture（cheat_run_dry、live_llm_guard、build_set_db_queries、build_set_signals、golden_dog_run、scan_unknown_factors、build_token_profiles、daily_parse、…）未交付 |

**验收边界结论**：
- 以 commit 实际交付范围评判：**本片 FAIL**（B1、B2 须修；N1/N2 建议同批登记/收紧；N4/N5/N6/N7 文案与 fail-loud 建议顺手修）。
- 以 spec / ledger `tools.cli` 全量评判：**M3 analysis-tools 未完成**，不可宣称 M3 工具链结项或 Gate 3 通过；且所有 DB 工具二进制为占位网关（不可运行），必须另立/完成 PostgREST 网关接线与剩余工具切片。
- 修复 B1/B2 后，本片已交付子集可改判 PASS（前提：测试补强、PM 台账同步）。

## 5. 红线与复现命令

- 全部编译/测试/探针仅在 `/private/tmp/rm-qa-m3-tools`（git archive 快照）与 `/private/tmp/qa-probe-tools`（探针输入/输出、临时 Rust probe 测试文件）执行；未写入仓库代码/spec/fixture，未 commit；本报告为唯一新增仓库文件。
- 零 DB/网络：未调用 Supabase/ANKR/GMGN/Jev；Node 侧仅加载本地 JS 模块与 `/private/tmp/qa-rec-deps/node_modules` 离线依赖。
- 关键复现：
  - `CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/rm-qa-m3-tools-target cargo test -p richer-cli -p richer-analysis --offline`（249/0/0，0 warning）
  - `CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR=/private/tmp/rm-qa-m3-tools-target cargo test --workspace --offline`（1113/0/3，exit 0）
  - `TZ=UTC NODE_PATH=/private/tmp/qa-rec-deps/node_modules node scripts/rust-parity/record-m3-tools-fixtures.cjs --check`
  - `RJ_ROOT=<snapshot> richer-cli cheat-regression --list | cmp - <(node scripts/cheat-detection/run.mjs --list)`（字节一致）
  - `qa_tools_probe.rs`（129 定向探针）、`qa_fuzz_probe.rs`（1,879 随机对拍）、`qa_gd_probe.rs`（golden-dog 输出/报告）、`qa_gd_batch_probe.rs`（250 候选批/翻页/partialFail exit0）
- 放行条件：修复 B1（横幅恰一次、report.md null→`-`、D4 type null→空串、修正锁定错误行为的测试并补内容断言）与 B2（字节安全校验 + 非 ASCII 反例）；建议同批处理 N4/N5/N6/N7 的 fail-loud/文案对齐、N1/N2 登记或修复、补 golden-dog 批/翻页与 CLI 协议测试；Lead/PM 明确本片与剩余 M3 工具切片边界并同步 ledger/fixture-index/test-matrix/README 与 `DIV-M3-TOOLS-004`。

---

## 6. 复验 2（2026-12-25，commit `0f214162`）

- 复验对象：`0f214162 fix(rust-analysis,rust-cli): analysis-tools QA B1-B2 (golden-dog output; non-ASCII panic) + tools fixtures 231 ops`
- 快照：`git archive 0f214162 | tar -x -C /private/tmp/rm-qa-m3-tools-r2`（commit 本身 27 files / +5613 −382；`4f136c3b..0f214162` 含中间 9 个其它提交共 101 files，非本片改动不计入评判；目标 JS 文件在 `4f136c3b..0f214162` 间 diff = 0）
- 环境：`CARGO_BUILD_JOBS=2`、`cargo --offline`、`TZ=UTC`、`NODE_PATH=/private/tmp/qa-rec-deps/node_modules`；零 DB/网络；临时探针测试 `qa_tools_probe.rs`/`qa_fuzz_probe.rs`/`qa_gd_probe.rs` 仅写入 `/tmp` 快照（快照内 fixture 已回读校验与 commit blob 逐字节一致）；未改仓库代码/spec/fixtures，未 commit；除本报告外无仓库文件改动。

### 6.1 复验 2 结论摘要

**结论：FAIL（复验 2，commit `0f214162`）** —— 首轮 **B1、B2 均已闭合**；但新增 **1 项阻断 B3**：新录制的 `golden_dog_cli.json` 内嵌作者本机绝对路径，隔离快照/非作者路径执行 CLI recorder `--check` 直接 `MISMATCH`（仅在原仓库路径下通过），且该 fixture 未纳入 `index.json`。其余：目标 crate 257 tests / 0 warning、主 fixture `--check` 231 ops、独立随机对拍 1,879/1,879、独立 golden-dog 探针均通过；N1–N8/N13 大部分闭合，少量残留与 PM 台账/剩余 M3 边界见下。

| 项目 | 复验结果 | 证据 |
|---|---|---|
| 编译 / 目标 crate 单测 / 告警 | PASS | `cargo test -p richer-cli -p richer-analysis --offline`：**257 passed / 0 failed / 0 ignored / 0 warning**（38 result 块；richer-analysis 173 + richer-cli 84：lib 6、m2_t8_cli 16、m2_t8_runner 17、tools_cli 15、tools_cli2 8、tools_cli3 7、**tools_cli4 3**、wallet_profile 12；`tools_parity` 3） |
| 全 workspace 回归 | **PASS**（exit 0） | `cargo test --workspace --offline`：**1,255 passed / 0 failed / 3 ignored**（154 result 块；含本 QA `/tmp` 临时探针 3 个测试，原生 1,252；较首轮 1,113 的增量为快照间 M5/M6/traders 中间提交）；告警仅 `richer-config` manifest 预存 1 条 + QA 临时探针 2 条，目标改动相关 0 新告警 |
| 生产 src 禁用项 | PASS | 扫描 `richer-analysis/src` 与 `richer-cli/src` 全部生产文件中的 `.unwrap(`/`.expect(`/`panic!(`/`unreachable!(`/`unsafe {`/`SystemTime`/`Date.now`/`.round(`（过滤行注释） = **0 命中**；新增代码无隐式 panic 字节切片（B2 修复） |
| JS 基线 | PASS | `git diff 4f136c3b 0f214162 -- scripts/golden-dog-miss scripts/cheat-detection scripts/buy-point scripts/daily scripts/rust-parity/core-fixture-codec.cjs` = 0 字节；`0f214162` 仅 Rust 代码/fixture/new recorder/sandbox |
| **B1** golden-dog CLI 输出 | **已闭合 PASS** | 真实 JS oracle `golden_dog_cli.json` 6 cases + `tools_cli4` exit/stdout/stderr/文件字节对拍通过；独立 `qa_gd_probe.rs` 输出横幅恰 1 次、`report.md` null→`-`、D4 type null→空串、快出内盘 report 补 `%`；证据见 §6.2 |
| **B2** 非 ASCII 校验 panic | **已闭合 PASS** | `cheat_regression_lib.rs` 改 `as_bytes().starts_with`；4 个非 ASCII fixture op；CLI 实测 `Cé/C€/CD€/é+40a` 均 `fixtures 校验失败` exit 2 无 panic；证据见 §6.3 |
| 主 fixtures `--check` / 元数据 | PASS | `record-m3-tools-fixtures.cjs --check` → `OK --check：6 fixtures + index 字节一致（231 ops / 231 expectIds）` rc 0；规格 sha256 与 index/6 文件 `specSha256` 全匹配；`golden_dog_cli.json` 的 `specSha256` 与 3 项 `sourceSha256` 亦匹配；快照 8 个 fixture JSON 与 `git show 0f214162:` blob 逐文件一致 |
| **CLI fixture `--check`** | **FAIL（B3）** | 隔离快照 `record-m3-tools-cli-fixtures.cjs --check` → `MISMATCH golden_dog_cli.json` rc 1；committed fixture 5 行 stdout 含 `/Users/nobody1/Desktop/Codes/richer-js/...`；根因/修复见 §6.4 |
| 独立 JS 探针 / 随机对拍 | PASS（余 1 边界） | 125 个可比探针 key 中 124 完全一致，唯一差异 `gd.fast_null_input`（JS TypeError vs Rust `false`，N2 残留）；1,879 例随机对拍 **0 mismatch**（`fuzz_rust_out.json` 逐 id 与 JS `expect` 比对） |
| N1–N13 | 多数闭合 / 部分残留 | 见 §6.5 |
| 剩余 M3 工具 / 验收边界 | 未完成（同 §4） | 未实现清单与 DB 占位网关复验无变化；见 §6.6 |

### 6.2 B1 复验（已闭合）

**代码核对**：`golden_dog_miss.rs` 金狗横幅只 push 一次（`:982` 单处日志）；`build_report_markdown` 对 final/peak/category null 渲染 `-`（`:714`，`should_buy_type` null→空串）；快出内盘 `report.md` 行含 `%`（`(2块, 700%)`）；`arg_val_truthy` 复刻 JS 空串 falsy（`--exp ""` → usage exit 1）；`legs_for_replay` 改 `Result` 并 FATAL 处理；写文件失败 fail-loud 返回 1；`tools_cli2` 已把「横幅恰一次」改为正确断言（原错误断言已删）。

**新增 JS oracle**：`scripts/rust-parity/m3-tools-golden-dog-sandbox.cjs`（stub `dotenv`/`dbManager` 内存 PostgREST 查询/fake Date，捕获 stdout/stderr/文件）；`record-m3-tools-cli-fixtures.cjs` 直接跑真实 `scripts/golden-dog-miss/run.mjs` 产出 `golden_dog_cli.json`（6 cases：`gd_exp_deep_dry`、`gd_exp_deep_write_files`、`gd_window_list`、`gd_window_deep_partial_fail`、`gd_exp_signals_bucket_b_dry`、`gd_empty_exp_usage`）；`tools_cli4::golden_dog_cli_js_oracle_parity` 逐 case 断言 exit、stdout（双方仅归一化绝对数据目录前缀）、stderr、4 个落盘文件字节，并断言 `partialFail` 仍 exit 0。

**独立内容断言（不依赖研发 harness）**：
- 解码 committed `golden_dog_cli.json`：5 个正常 case 的 stdout 中 `== 金狗 ==` 均**恰 1 次**；`gd_empty_exp_usage` exit 1、banner 0；`gd_window_deep_partial_fail` exit 0 且 stderr 含 `⚠ 深挖失败`。
- `report.md`：`- 最高涨幅 900% / 最终 800% / 分类 quality / 峰值市值 $9000` 与 `- 最高涨幅 900% / 最终 -% / 分类 quality / 峰值市值 $-`；`- 快出内盘剔除：0xdddd…(2块, 700%)`；D4 摘要 `→ P1  @ 2026-01-01T00:00:00.000Z`（type 为空串，两空格）。
- 独立探针 `qa_gd_probe.rs`（自建 fake gateway，非 tools_cli4 harness）在 `/private/tmp/rm-qa-m3-tools-r2` 输出同样满足：横幅单次、null final/peak→`-`、D4 摘要空类型、CSV BOM+空值列、4 文件写出；`--dry` 零写文件。

### 6.3 B2 复验（已闭合）

- `cheat_regression_lib.rs`：`is_valid_cd` = `bytes.len()>=3 && bytes.starts_with(b"CD") && bytes[2..].all(is_ascii_digit)`；`is_addr` = `bytes.len()==42 && bytes.starts_with(b"0x") && bytes[2..].all(is_ascii_hexdigit)`——不再对非 char-boundary 做 `&s[..2]`。
- Fixtures：`cheat_regression_lib.json` 31→**35 ops**，新增 `val_non_ascii_caseid` / `val_non_ascii_addr` / `val_non_ascii_addr2` / `val_non_ascii_both`（JS 输出 errors 非 throw）；`tools_cli.rs` 新增非 ASCII CLI exit 2 断言。
- 独立 CLI 实测（r2 二进制，fixture 置于 `/tmp/nonascii_rj/scripts/cheat-detection/fixtures.json`）：
  - `caseId='Cé'`/`'C€'`/`'CD€'`：均 `RC=2`，stderr `fixtures 校验失败:` + `caseId 须为 CD<n>`，无 panic；
  - `addr='é'+'a'*40`：`RC=2`，stderr `addr 须为 0x+40hex`。
- 独立探针原 `cheat.val_non_ascii_*` 与 Rust 一致（返回 `{cases, errors}`）。

### 6.4 新增阻断 B3：`golden_dog_cli.json` 绝对路径污染导致 `--check` 不可复现

**最小复现**：
```bash
cd /private/tmp/rm-qa-m3-tools-r2          # 任意非作者路径的 git archive 快照
TZ=UTC NODE_PATH=/private/tmp/qa-rec-deps/node_modules \
  node scripts/rust-parity/record-m3-tools-cli-fixtures.cjs --check
# 实际：MISMATCH golden_dog_cli.json   rc=1
```
对照：在 `/Users/nobody1/Desktop/Codes/richer-js` 执行同命令 → `OK --check：golden_dog_cli.json 字节一致（6 cases）` rc 0。

**证据/根因**：
- committed `rust/fixtures/analysis/tools/golden_dog_cli.json` 有 **5 行**预期 stdout 内嵌绝对路径（行 432/857/1275/1660/2122），如 `[dry-run] 未写文件；输出目录 = /Users/nobody1/Desktop/Codes/richer-js/scripts/golden-dog-miss/data/…`（泄漏作者本机路径与用户名）。
- `scripts/golden-dog-miss/run.mjs:423` 用 `path.join(__dirname,'data',ts)`，路径必然随仓库检出位置变化；recorder 直接录制 raw stdout，未归一化 ROOT；`tools_cli4.rs:204 normalize_stdout_lines` 仅在 Rust 测试比对时把 `…/scripts/golden-dog-miss/data/` 前缀替换为 `DATA/`，因此测试全绿却掩盖了 fixture 本身不可移植。sandbox capture 的 `files` 键为相对路径、文件内容无路径，仅 stdout 5 行受影响。
- 该 fixture 未列入 `rust/fixtures/analysis/tools/index.json`（index 仍 6 fixtures / 231 ops / 231 expectIds；`golden_dog_cli.json` 6 cases 不在其中），`ledger.json`/`fixture-index.json`/test-matrix 亦无登记。

**影响**：任何 `git archive` 快照、182 工作树（`/home/ubuntu/richer-js`）、CI 都无法用 `--check` 复验该 fixture；换路径重录产生不同字节；fixture 失去确定性/可移植性，且违反首轮「fixture 无绝对路径泄漏」基线。主 fixture `--check`（6 文件）不受影响。

**修复要求**：
1. recorder 写入前把 ROOT 归一化为稳定占位（如 `<ROOT>` 或 `DATA/`），Rust 测试 `normalize_stdout_lines` 同步识别；重录 `golden_dog_cli.json`；recorder `--check` 在隔离快照/不同路径下必须 rc 0；
2. fixture 生成/校验加「无 `/Users/`、无绝对路径」断言；
3. 将 `golden_dog_cli`（6 cases）纳入 `index.json` 或明确独立索引并在 `fixture-index.json`/`test-matrix.json`/README 登记 7 文件 / 231 ops + 6 cases；PM 同步 `ledger.json`（`tools.cli` 状态/pending/migrationStage）。

### 6.5 N 项复验状态（N1–N13）

| # | 状态 | 复验证据 / 残留 |
|---|---|---|
| N1 | **已闭合** | 7 项探针（`tc.metrics_empty`、`metrics_traders_1_vs_str`、`blockdrops_nan_bn`、`cfm_ratio_string`、`cfm_mc_string`、`ct_lowact_missing_ts`、`fc_ts_missing`）全部与 JS 一致；`compute_*` 返回 `Result`，空 metrics 抛 TypeError；SameValueZero Set/块号；`metric_to_fixed` 非数抛 TypeError；raw ts 保留 |
| N2 | 基本闭合（余 1） | `fast_below_null`、`legs_edge`、`select_exclude_string`、`filter_grade_false`、`fwd_horizon_str` 均一致；**残留** `gd.fast_null_input`：`isFastGraduation(null)` JS 抛 TypeError，Rust 返回 `false`（新增 `is_fast_graduation` 仅 `Undefined` 默认，但 null 仍先被解构/未 throw）；`tc.maxblockdrop_nan_bn` 附加探针经 JS 复算 = -50 与 Rust 一致 |
| N3 | **已闭合** | daily_parse 8 项 CRLF/缺空格/缺单位/跨行/空路径探针全部一致；`daily_parse.json` 16 ops fixture + `tools_cli4` 逐 op JS oracle 对拍通过 |
| N4 | **已闭合** | `buy_point.rs` 存在但解析失败的 ticks 文件 `parse_ordered` Err → stderr + exit 1（不再 warn 跳过）；`tools_cli3` 断言 |
| N5 | **已闭合（余奇数参数 quirk）** | `load_token_meta` 前缀 `wss_events 查询失败:`；main 顺序已改为 JS 同序（先读/校验 fixtures → `--list` → `--add` → ...，缺 fixtures 时 exit1 与 JS 一致；`--list --experiment` 不再误触 exit3）；dry 头行 null→`"null"`；`--update-expect` undefined→`"undefined"`；replay 缺 data 目录 exit1；`--show` 非数 anchor 原样输出；仍余奇数非 `--` 参数 quirk 未复刻（spec/divergence 未登记） |
| N6 | **已闭合** | `EXP_MISSING null`（`exp_tools.rs`），`tools_cli3` 断言已同步 |
| N7 | **已闭合** | 实验查询错误/无行分流（`实验不存在: null` / `FATAL`）、`latest_tick` 无行 `…失败: null`、resume 追加 fail-loud、`done_total = chunk_count - done.size()`（可负）、`opt_iso_truthy`、`latest_ms` 改 `date_ms_of` |
| N8 | **已闭合** | 空串 `--exp ""`/`--window ""`/`--exclude-cat ""`/`--pack ""` 按 JS falsy 回落；`golden_dog_cli` 的 `gd_empty_exp_usage` case 锁定 |
| N9 | 部分闭合 | 新增 `golden_dog_cli`（6 cases）+ `daily_parse`（16 ops）+ 批/分页断言（250 候选 → batch `[100,100,50]`、offset `[0,1000]×3`）+ 弱断言清理；但仍缺 spec §6.1 多数 CLI/DB fixture（cheat_run_dry、live_llm_guard、build_set_db_queries、build_set_signals、scan_unknown_factors、build_token_profiles 等）；`mine_ladder` factorParams 路径与非字符串 condition 文案仍未覆盖 |
| N10 | **未变（未接线）** | 全部 DB 网关仍为 `Unavailable*` 占位（scan/cheat/golden-dog/build-token-profiles/exp-types/exp-window/buy-point build-set-signals）；二进制不可部署切日更 |
| N11 | 部分闭合 | `golden_dog_miss.rs:6` 注释已改为 `OQ-5 / spec §2.3.2 B4 quirk`（删除不存在的 `DIV-M3-TOOLS-004` 引用）；但 `0f214162` 未改任何 docs：`ledger.json` 仍「analysis-tools implementation pending」/pending 列仍含本片、`migrationStage` 仍 `"M2-batch2"`、`fixture-index.json`/test-matrix/README 未更新、`golden_dog_cli` 未登记 |
| N12 | **未变** | 跨 crate jstime/v8_sort/jsutil 重复实现仍存在（owner 未合并） |
| N13 | 部分闭合 | ① `exp-window` 读回缺 backtest → FATAL exit1（已修）；③ golden-dog 写文件失败 exit1；④ cheat 存档/update-expect 写失败 FATAL exit1（`write_fixtures_safely` Err→FATAL）；**残留**② `exp-window` 非字符串 `experiment_description` 真值被转字符串（JS 原样传值）；⑤ `build-set-signals` 无 `--set` 仍 usage exit1（JS `args[0]` quirk 未复刻） |

### 6.6 未实现工具清单 / 验收边界（复验 2）

复验确认与 §4 一致，无新增工具落地（仅补 golden-dog CLI oracle fixture 与 daily_parse fixture）：
- 已实现子集：token_classifier、cheat_regression_lib、buy_point_lib、golden_dog_lib、mine_ladder、daily_parse（16 ops）、tools_json + CLI `scan-unknown-factors`、`cheat-regression`（list/dry/replay/update-expect/experiment --dry + live-LLM exit3 守卫）、`golden-dog-miss`、`build-token-profiles`、`exp-types`、`exp-window`、`buy-point build-set-signals`（+ run 非 dry exit3 守卫）。
- **仍未实现**：spec T2 `build-set`（DIV-M3-TOOLS-001 ladder v2 契约待落）与 `buy-point run --dry`、`mine-ladder` 独立 CLI；T7 GMGN 两工具 + `richer-cli::gmgn_client`；T8 `tmp-noconv-tokens`；T9 `case-sync` + `richer-analysis::case_collection`；T10 `deploy`/`derive`/`migrate`/`clone-experiment`/`strategy_library`；T11 `backtest-token-case`；T12 `exp-cleanup`；T13 daily sybil/机器名单/`run-daily`；T14/T15 归 M6/M4。
- 全部 DB 网关为 `Unavailable*` fail-loud 占位（无 PostgREST 执行器接线）——**本片仍不是可部署态**，不能宣称 M3 工具链结项或 Gate 3 通过。
- 本片实际交付子集在修复 B3 并同步登记后，可判定该子集 PASS；整体 M3 analysis-tools 仍为未完成（剩余清单 + DB 网关 + PM 台账）。

### 6.7 放行条件（复验 2）

1. 修复 **B3**：CLI recorder 归一化 ROOT（+ Rust normalize 同步）、重录 `golden_dog_cli.json`、隔离快照/异路径 `--check` rc 0，并加无绝对路径断言；将 `golden_dog_cli`（6 cases）纳入索引/登记。
2. PM 同步：`ledger.json`（`tools.cli` 状态/pending/migrationStage）、`fixture-index.json`（tools 条目 7 文件/231 ops+6 cases）、`test-matrix.json`、README。
3. 建议同批清理残留：N2 `gd.fast_null_input`（null 输入 throw 或显式登记 divergence）、N13②/⑤、N5 奇数参数登记、N9 其余 spec §6.1 CLI fixture；N10/N12 按既定切片与 owner 计划推进。
4. 完成 1–2（及选择性 3）后，本片交付子集可改判 **PASS**；全 M3 analysis-tools / Gate 3 仍需完成 §6.6 剩余工具与真实 DB 网关接线。

---

## 7. 复验 3（2026-12-25，commit `56678e1a`）

- 复验对象：commit `56678e1a`（`fix(rust-cli,rust-analysis): analysis-tools B3 root demask + cross-path check + fast_null`；9 files / +268 −66）
- 快照：`git archive 56678e1a | tar -x -C /private/tmp/rm-qa-m3-tools-r3`（父提交 `c4f7574e`；工作树存在并行 analysis-tools 剩余批次 WIP〔`buy_point_*` 等未提交〕，本次未触碰工作树；验证后快照 8 个 fixture JSON 与 `git show 56678e1a:` blob 逐文件一致）
- 环境：`CARGO_BUILD_JOBS=2 --offline`、`TZ=UTC`、`NODE_PATH=/private/tmp/qa-rec-deps/node_modules`；零 DB/网络；未改代码/spec/fixtures，未 commit。
- 说明：快照为纯 `git archive`，**不含 `node_modules`**（QA 既有离线依赖经 `NODE_PATH` 注入）；快照内 `golden_dog_cli.json` 与 56678e1a 字节一致。

### 7.1 复验 3 结论摘要

**结论：FAIL（复验 3，commit `56678e1a`）** —— B3 的 fixture/数据本体已修复：`golden_dog_cli.json` 不再含宿主绝对路径（`__ROOT__` 占位）、index 登记 7 文件/234 ops/6 cases、`tools_cli4` 删除 normalize 掩盖、N2 `fast_null` 闭合；但 **B3 放行校验「异路径/隔离 `--check` rc=0」在干净 `git archive` 快照未通过（新增阻断 B4）**：`record-m3-tools-cli-fixtures.cjs --check` rc=1——隔离子进程删除 `NODE_PATH` 且无 `<ROOT>/node_modules`，深挖阶段报 `Cannot find module 'ws'`；同时 `assertNoAbsolutePaths` 对 `JSON.stringify` 后的文本误把 `Require stack:\n` 的 `k:\` 判为绝对路径泄漏。临时给快照加 `node_modules` symlink 后 cross-path/direct 均 rc=0，证明 root demask 逻辑本身正确。

| 项目 | 复验结果 | 证据 |
|---|---|---|
| B3 fixture 去绝对路径 | **PASS** | `golden_dog_cli.json` 扫描 `/Users/`、`/private/`、`/home/`、`/tmp/`、`/var/` 与 `[A-Za-z]:\` 均 0 命中；`__ROOT__` 6 处（`rootPlaceholder` 1 + stdout 5）；与 0f214162 旧 fixture 按同占位归一化后内容逐字节相同（只改路径 + header） |
| 主 recorder `--check` | **PASS** | 干净快照（无 `NODE_PATH`/无 `node_modules`）：`OK --check：6 op fixtures + 6 CLI cases + index 字节一致（234 ops / 234 expectIds / 7 files）` rc=0 |
| CLI recorder `--check`（异路径/隔离） | **FAIL（B4）** | 干净快照 + `NODE_PATH`：rc=1（isolated child `absolute path leak in gd_exp_deep_dry: "k:\\"`；实因缺 `ws`）；干净快照无 `NODE_PATH`：rc=1（外层同样误报 `k:\`）；临时 symlink `node_modules` 后 `OK cross-path --check（isolated copy）` + `OK --check` 均 rc=0，随后移除 symlink |
| index 元数据 | **PASS** | 7 entries / `totalOps=234` / `totalExpectIds=234` / `totalCases=6` / `totalFixtureFiles=7`；7 文件实际 bytes+sha256 与 index 全匹配；`golden_dog_lib` opCount 52（+3）、`golden_dog_cli` kind=`cli-oracle`、opCount 0、cases 6、caseIds 6、bytes 100186 + sha 匹配；各 ops 文件 expectIds 与 ops 唯一一致 |
| `tools_cli4` 无掩盖 | **PASS** | `normalize_stdout_lines` 已删；测试显式断言 fixture 无 `["/Users/","/private/","/home/","/tmp/","/var/"]` 且含 `__ROOT__/scripts/golden-dog-miss/data/`；仅把本次临时 root 运行时替换为 `__ROOT__` 后逐字比 stdout/stderr；files 字节比对保留；`tools_cli4` 3 passed |
| N2 `fast_null` | **PASS（已闭合）** | `golden_dog_lib.json` 49→52 ops，`fast_null_input` 期望 `$jsThrow TypeError`（完整 V8 文案）；独立 Node v23.4.0 实测抛同名同文案；`fast_undefined_input`/`fast_primitive_input` 均 `false`；`is_fast_graduation` 改 `Result`，CLI Err → `FATAL` exit1；`tools_parity` 通过 |
| 编译 / 目标 crate 单测 / 告警 | **PASS** | `cargo test -p richer-cli -p richer-analysis --offline`：**257 passed / 0 failed / 0 ignored / 0 warning**（38 result 块；richer-analysis 173 + richer-cli 84；tools_cli 15 / tools_cli2 8 / tools_cli3 7 / tools_cli4 3 / tools_parity 3）。注：协调消息称 261，实测 257（本提交未新增测试函数；新增 3 个 fixture op + 2 个 fixture 文件校验），差异待 PM 核对 |
| 全 workspace 回归 | **PASS**（exit 0） | `cargo test --workspace --offline`：**1,253 passed / 0 failed / 3 ignored**（151 result 块）；告警仅 `richer-config` manifest 预存 1 条，目标改动相关 0 新告警 |
| 生产 src 禁用项 / JS 基线 | PASS | `richer-analysis/src` 与 `richer-cli/src` 禁用项扫描（过滤行注释）= 0 命中；目标 JS 文件 `0f214162..56678e1a` diff=0；commit 仅 9 文件（2 Rust 源码 + 2 tests + 3 fixtures + 2 recorders，无 docs） |
| `/home/` 标记说明 | 非阻塞注记 | 全 fixtures 扫描 `/home/` 命中 `daily_parse.json` 3 处（`/home/ubuntu/richer-js/...`），自 0f214162 即存在，属 `parse.js` 协议样本字面输出（recorder 显式豁免，非宿主路径泄漏）；其余 6 fixture（含 `golden_dog_cli.json`）及 `/Users/`、`/private/`、`/tmp/`、`/var/` 均 0。若门禁要求全部 fixture 字面零 `/home`，需另行脱敏或裁定放行 |

### 7.2 B3 本体复验（根因已修）

- **fixture demask**：`record-m3-tools-cli-fixtures.cjs` 新增 `ROOT_PLACEHOLDER='__ROOT__'`、`rootVariants()`（含 realpath）、`demaskText()` 对 stdout/stderr/files 统一替换；`recorded` 头部写 `rootPlaceholder`；`assertNoAbsolutePaths` 录制前检查；`golden_dog_cli.json` 5 行 stdout 由 `/Users/nobody1/Desktop/Codes/richer-js/...` 变为 `__ROOT__/scripts/golden-dog-miss/data/...`，其余内容未改。
- **内容回归**：解码新 fixture 6 cases：5 个正常 case banner 均恰 1 次、`gd_empty_exp_usage` exit1 banner 0；`gd_window_deep_partial_fail` exit0 stderr 含 `⚠ 深挖失败`；`report.md` 仍为 `最终 -%`/`峰值市值 $-`、快出 `(2块, 700%)`；D4 摘要 `→ P1  @` 空类型；4 个落盘文件键为 `scripts/golden-dog-miss/data/...` 相对路径；解码后全量无宿主路径。
- **index 登记**：7 文件 / 234 ops / 234 expectIds / 6 cases；`golden_dog_lib` 49→52（`fast_null_input`、`fast_undefined_input`、`fast_primitive_input`）；`golden_dog_cli` 纳入 index（kind `cli-oracle`、cases 6、bytes 100186、sha256 `6b289c44…`、`caseIds` 全列）；所有文件 bytes/sha 实测与 index 一致；`tools_parity.rs` 断言 7 fixtures 并跳过 `mine_ladder`/`daily_parse`/`golden_dog_cli`（后两者由 CLI 测试覆盖）。
- **tools_cli4 无掩盖**：删 `normalize_stdout_lines`；改为 fixture 无绝对路径断言 + 运行时把本次 temp root 替换为 `__ROOT__` 后**逐字**比对；stderr/files 比对保留；`golden_dog_cli_js_oracle_parity` 通过。

### 7.3 新增阻断 B4：干净快照/隔离路径 `--check` 失败 + 绝对路径守卫误报

**最小复现（干净 `git archive 56678e1a` 快照，无 `node_modules`）**：
```bash
cd /private/tmp/rm-qa-m3-tools-r3
# QA 既有离线依赖方式（与主 recorder 相同）：
TZ=UTC NODE_PATH=/private/tmp/qa-rec-deps/node_modules \
  node scripts/rust-parity/record-m3-tools-cli-fixtures.cjs --check
# → Error: cross-path --check failed (rc=1): ... absolute path leak in gd_exp_deep_dry: "k:\\"   rc=1
# 不带 NODE_PATH 时外层同样 rc=1：absolute path leak in gd_exp_deep_dry: "k:\\"
```
**实际隔离失败原因**（在 `/private/tmp` 复刻隔离拷贝并打印捕获内容验证）：
```
⚠ 深挖失败 0xcccccccc: Cannot find module 'ws'
Require stack:
- __ROOT__/src/collectors/flap-ankr-ws-collector.js
- __ROOT__/src/trading-engine/core/token-create-meta.js
- __ROOT__/scripts/golden-dog-miss/run.mjs
```
- `runIsolatedCheck()` 的 child env 执行 `delete env.NODE_PATH`（`record-m3-tools-cli-fixtures.cjs:268` 附近），且只在 `<ROOT>/node_modules` 存在时建 symlink；纯 `git archive` 快照两者皆无，`run.mjs` 深挖重放缺 `ws` 失败，stderr 与录制 fixture 不符。
- 随之 `assertNoAbsolutePaths(JSON.stringify({stdout,stderr,files}))` 的正则 `/(?:\/(?:Users|private|home|tmp|var|root)\/|[A-Za-z]:\\)/` 匹配到 JSON 转义文本 `"Require stack:\\n"` 里的 `k:\`，抛出误导的 `absolute path leak ... "k:\\"`（真正宿主路径已被 demask 成 `__ROOT__`）。
- **对照**：临时执行 `ln -s /private/tmp/qa-rec-deps/node_modules /private/tmp/rm-qa-m3-tools-r3/node_modules`（仅 `/tmp` 快照、随后删除）后，同命令输出 `OK cross-path --check（isolated copy）：golden_dog_cli.json 字节一致（6 cases）` + `OK --check：golden_dog_cli.json 字节一致（6 cases）` rc=0；主 recorder `--check` 在无 symlink/无 NODE_PATH 下亦 rc=0。

**影响**：B3 放行条件「异路径/隔离 `--check` rc=0」在要求的 `git archive` 隔离快照（QA 用 `NODE_PATH` 离线依赖）不成立；任何未先 `npm install` 的干净 checkout/CI 也会失败；守卫误报在任意深挖错误栈（含 `:\n` 文本）触发。这不是 fixture 路径污染回归（root demask 正确），而是新 `--check` 的依赖传递/守卫实现缺陷。

**修复要求**：
1. 隔离 child 保留 `NODE_PATH`（或解析 NODE_PATH 目录在 temp 中 symlink 为 `node_modules`），使纯 `git archive` + 离线依赖环境下可跑；并在缺失依赖时给明确错误（不要级联到守卫误报）。
2. `assertNoAbsolutePaths` 改在原始字符串（不 `JSON.stringify`）上检查，避免 `\n` 转义误报；Windows 路径匹配需与 JSON 转义感知一致（或只匹配原始文本 `^[A-Za-z]:[\\/]`）。
3. 修复后在**无 `node_modules` 的 `git archive` 快照**（仅 `NODE_PATH`）跑 `record-m3-tools-cli-fixtures.cjs --check` 必须 rc=0（cross-path + direct）。

### 7.4 N 项 / M3 边界复验 3

- N2 已闭合（`gd.fast_null_input`：JS TypeError 与 Rust `Result` 完全对齐；fixture 3 新 ops + tools_parity 覆盖）。
- N1、N3、N4、N5、N6、N7、N8 保持闭合（§6.5 证据仍成立，本提交未触及这些路径）。
- N9 部分（新增 CLI oracle/index 登记；仍缺 §6.1 其余 CLI/DB fixture）；N10 DB 网关仍 `Unavailable*`；N11 **仍未同步**（`56678e1a` 未改 docs：`ledger.json`/`fixture-index.json`/`test-matrix`/README/`migrationStage` 仍 pending/缺条目；index 现已含 `golden_dog_cli` 但 PM 文档未登记）；N12 未变；N13 残留同 §6.5。
- M3 未实现工具清单/验收边界与 §6.6 一致：T2 `build-set`/`run --dry`、T7 GMGN、T8 noconv、T9 case-sync、T10 deploy/migrate/clone、T11 backtest-token-case、T12 exp-cleanup、T13 sybil/机器名单/run-daily 仍未交付；全 DB 网关仍占位——整体 M3 仍未完成。
- 红线：全部验证仅在 `/private/tmp/rm-qa-m3-tools-r3` 快照与 `/private/tmp/qa-probe-tools-r3` 探针目录；未触碰工作树并行 WIP；未连接 DB/网络；未 commit。

### 7.5 放行条件（复验 3）

1. 修复 **B4**：隔离 child 保留/提供 `NODE_PATH` 依赖 + 绝对路径守卫改原始字符串匹配；在无 `node_modules` 的 `git archive` 快照（仅 `NODE_PATH`）下 `record-m3-tools-cli-fixtures.cjs --check`（cross-path + direct）rc=0。
2. PM 同步 `ledger.json`/`fixture-index.json`/`test-matrix.json`/README（tools 7 文件/234 ops/6 cases；`tools.cli` 状态与 `migrationStage`）。
3. 明确 `/home/` 门禁口径：`daily_parse.json` 3 处协议样本 `/home/ubuntu/...` 是否需脱敏或书面放行。
4. 完成 1–2 后，本片已交付子集可改判 **PASS**（B1/B2/B3 本体已闭合）；整体 M3 analysis-tools / Gate 3 仍需完成剩余工具与真实 DB 网关接线（同 §6.6）。

---

## 8. 复验 4（2026-12-25，commit `f01cb335`）

- 复验对象：commit `f01cb335`（`fix(rust-parity): analysis-tools B4 isolated check NODE_PATH + path guard self-test`；仅 `scripts/rust-parity/record-m3-tools-cli-fixtures.cjs` 1 file / +74 −9）
- 快照：`git archive f01cb335 | tar -x -C /private/tmp/rm-qa-m3-tools-r4`（父 `e9845062`；纯 archive **无 `node_modules`**；`56678e1a..f01cb335` 另含 M5 engine 提交 `7fd76a85` 与 docs，非本片但与回归有关；工作树并行 WIP 未触碰）
- 环境：`TZ=UTC`、`NODE_PATH=/private/tmp/qa-rec-deps/node_modules`、`CARGO_BUILD_JOBS=2 --offline`；零 DB/网络；未改代码/spec/fixtures，未 commit。

### 8.1 复验 4 结论摘要

**结论：PASS（复验 4，commit `f01cb335`；本片交付子集）** —— B4 已闭合：干净 `git archive` 快照（无 `node_modules`）+ 仅 `NODE_PATH` 下 CLI recorder `--check` cross-path/direct 均 rc=0；fixture 无宿主路径；主 recorder `--check` rc=0；守卫自测通过；Rust/workspace 回归通过。残留非阻断：N15 守卫边界仍非严格（URL `https://` 命中盘符臂；无 NODE_PATH 失败路径下 JSON 文件内容内 `Require stack:\n` 仍误报）、N11 PM 台账未同步、M3 剩余工具/DB 占位网关未完成（同 §6.6）。

| 项目 | 复验结果 | 证据 |
|---|---|---|
| 干净快照 CLI `--check`（仅 `NODE_PATH`） | **PASS（B4 闭合）** | 无 `node_modules` 快照：`OK cross-path --check（isolated copy）：golden_dog_cli.json 字节一致（6 cases）` + `OK --check：golden_dog_cli.json 字节一致（6 cases）`，rc=0 |
| fixture 无路径泄漏 | PASS | `golden_dog_cli.json` 对 `/Users/`、`/private/`、`/home/`、`/tmp/`、`/var/` 0 命中、`__ROOT__` 6 处；全 fixture 扫描仅既有 `daily_parse.json` 3 处协议样本 `/home/ubuntu/...`（非宿主泄漏）；index 7 文件/234 ops/6 cases、7 文件 bytes+sha 全匹配；8 个 fixture blob 与 `f01cb335` 一致（`56678e1a..f01cb335` 间 fixtures 0 改动） |
| 守卫正反例 | PASS（边界残留 N15） | `selfTestAbsolutePathGuard()` 每次运行：9 个正例（含嵌套对象）全部拦截、4 个负例（原始 `Require stack:\n`/`__ROOT__` 等）不误报；独立边界反例见 §8.3 |
| 主 recorder `--check` | PASS | 干净快照无 `NODE_PATH`/无 `node_modules`：`OK --check：6 op fixtures + 6 CLI cases + index 字节一致（234 ops / 234 expectIds / 7 files）` rc=0 |
| 回归 / 告警 | PASS | `cargo test --workspace --offline`：**1,268 passed / 0 failed / 3 ignored**（151 result 块，exit 0；含 `tools_cli4` 3 passed、`tools_parity` 3 passed）；生产 src 禁用项 0 命中；告警仅 `richer-config` manifest 预存 1 条（目标相关 0） |
| 红线 | PASS | 仅 `/tmp` 快照/探针目录；工作树并行 WIP 未触碰；未改代码/spec/fixtures；未 commit |

### 8.2 B4 闭合核对

- recorder 改动（`f01cb335` 仅此文件）：`env.NODE_PATH` 不再删除，按 `path.delimiter` 拆分并 `path.resolve(ROOT, p)` 转绝对后传入 isolated child（`:326-331`）；`<ROOT>/node_modules` 存在时仍 symlink；`assertNoAbsolutePaths` 改 `collectStrings` 递归收集原始字符串/对象键值后逐串匹配（`:50-82`），`runCase` 不再 `JSON.stringify` 整体（`:286`）；`main` 开头运行 `selfTestAbsolutePathGuard()`（`:352`）；fixture 校验对 `doc` 与 `encoded` 双调用（`:388-389`）。
- 复验命令与结果：
  - `cd /private/tmp/rm-qa-m3-tools-r4 && TZ=UTC NODE_PATH=/private/tmp/qa-rec-deps/node_modules node scripts/rust-parity/record-m3-tools-cli-fixtures.cjs --check` → rc=0（cross-path + direct 双 OK，纯 archive 无 `node_modules`）。
  - `TZ=UTC node scripts/rust-parity/record-m3-tools-fixtures.cjs --check` → rc=0（234 ops / 234 expectIds / 7 files）。
  - 附测相对 `NODE_PATH=../qa-rec-deps/node_modules`（按 ROOT 转绝对）→ 同命令 cross-path + direct rc=0。
  - 快照内无残留 symlink/调试副本（调试用临时副本已删除）；fixture blob 与 commit 一致。
- 自测正例：`/Users/…`、`/private/…`、`/home/…`、`/var/folders/…`、`/tmp/…`、`/root/…`、`C:\…`、`D:/…`、嵌套 `{files:{'report.md':'saved to /Users/…'}}` 全部拦截；负例原始 `Require stack:\n- node:internal/...`、`__ROOT__/scripts/...`、`tradeCount >= 1` 不误报。

### 8.3 守卫边界残留（N15，非阻塞）

独立反例（基于同一 `ABS_PATH_RE` 源码与无 `NODE_PATH` 失败路径调试）：
1. **URL 误命中盘符臂**：`ABS_PATH_RE` 的 `[A-Za-z]:[\\/]` 对 `http://x` 匹配 `p:/`、`https://x` 匹配 `s:/`、`file:///x` 匹配 `e:/`（`node -e` 直接实测）；若捕获 stdout/stderr/files 出现 URL 会误报 `absolute path leak`。当前 6 case 与 fixture 均无 URL，干净快照 + `NODE_PATH` 流程不受影响。
2. **JSON 文件内容内 `Require stack:\n` 仍误报**：在无 `NODE_PATH`（缺 `ws`）调试运行中，`golden-dogs.json` 的 `replayError` 字段值是内层 JSON 字符串，含字面 `\\n`：`Cannot find module 'ws'\\nRequire stack:\\n- __ROOT__/src/collectors/flap-ankr-ws-collector.js...`；原始字符串匹配仍命中 `k:\` → `absolute path leak in gd_exp_deep_write_files: "k:\\"`（本应报深挖失败/字节不一致）。成因：文件内容本身是 JSON 文本，内层换行被序列化为两字符 `\n`，与旧 `JSON.stringify` 误报同源。

- 影响：仅在失败路径或含 URL 文本时产生误导错误，或未来 partial-fail 写文件场景下合法 `replayError` 被误拒；当前要求的干净快照 + `NODE_PATH` 流程 rc=0，不构成阻断。建议：盘符臂加边界（拒绝 `://`，如 `(?:^|[\s"'=(])[A-Za-z]:[\\/](?!/)`），并对 JSON 文件内容先解析再扫描或排除 `[A-Za-z]:\\n` 转义序列。

### 8.4 N 项 / M3 边界复验 4

- B1/B2（首轮）、B3 本体（fixture/index/tools_cli4）、N2 `fast_null`、B4 均已闭合（§6–§8）；N1/N3–N8 保持闭合。
- N11 **仍未同步**：`f01cb335` 只改 recorder；`ledger.json`（`analysis-tools implementation pending`/`migrationStage` 仍 `"M2-batch2"`）、`fixture-index.json`（`tools/analysis-tools: implementation pending`）、`test-matrix.json`/README 仍缺 tools 7 文件/234 ops/6 cases 登记。
- N9 部分（仍缺 §6.1 其余 CLI/DB fixture）；N10 全部 DB 网关仍 `Unavailable*` 占位；N12 重复实现未变；N13 残留同 §6.5；N15 见 §8.3。
- M3 未实现清单/验收边界与 §6.6 一致：T2 `build-set`/`run --dry`、T7 GMGN、T8 noconv、T9 case-sync、T10 deploy/migrate/clone、T11 backtest-token-case、T12 exp-cleanup、T13 sybil/机器名单/run-daily 未交付；全 DB 网关占位——整体 M3 analysis-tools / Gate 3 仍未完成。

### 8.5 结论与后续

- 本片已交付子集（commit `f01cb335`）：**PASS**；B1–B4 阻断全部闭合，无新阻断。
- 非阻断待办：PM 同步 N11（`ledger.json`/`fixture-index.json`/`test-matrix.json`/README、`migrationStage` 与 tools 7 文件/234 ops/6 cases 登记）；明确 `/home/` 扫描口径（`daily_parse.json` 3 处既有协议样本）；清理 N15 守卫边界；按计划推进剩余 M3 工具与真实 PostgREST 网关接线（§6.6）。
