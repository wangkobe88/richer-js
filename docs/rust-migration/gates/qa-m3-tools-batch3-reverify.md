# QA 独立复验报告：M3 analysis-tools 第三批 B1–B3 修复后

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main commit `3623c246c`（合并修复 commit `52db25dcd`；父提交 `a9d52c035`）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md` v4（sha256 `00560f865043517abfb6b58c8eac8c12357a4a3d332b45d8a8664d01aa66eb80`）
- 隔离快照：`git archive 3623c246c | tar -x -C /private/tmp/qa-m3-b3-r2`；编译/探针/测试全部在隔离快照与 `/private/tmp/qa-m3-b3-r2-{target,probe}` 完成（`CARGO_TARGET_DIR=/private/tmp/qa-m3-b3-r2-target`、`CARGO_BUILD_JOBS=2`）；未改 main 代码/fixtures/spec；未连真实 DB/网络；未 commit。
- 注：当前 main HEAD 已前进至 `75a992254`（M6 无关提交）；本批相关路径相对 `3623c246c` 无变化。
- **当前结论：B1 未完全闭合（残余字符类忽略大小写缺陷）；B2 闭合；B3 闭合；本批交付子集 FAIL（仅余 B1 一键修复 + 元数据 N2）。**

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| B1 正则（原反例） | 原反例全部闭合 | `^t31\b`/`\bt1`/`\B`/`\x74`/`\u0074`/`\cA`/`{m,n}`/惰性/`.` 排除 U+2028/2029/中文/emoji/ASCII `/i` 与 JS 逐例一致；`(?=)`/`(?<=)`/`(?<n>)`/`\1`/`\p`/`\01` 等明确报错中止；unified/legacy 共用 `exp_cleanup_pure::compile_regex` 同一路径 |
| B1 正则（复验残余） | **FAIL（阻断）** | 字符类忽略大小写多形态字符与 JS 不一致：`--match '^[σ]$'` 漏选 `ς`；`--match '^[ß]$'` **多选 `ẞ`**（false positive，破坏性候选集方向）；`^[ς]$`/`^[σ-ω]$`/`^[ǅ]$` 同类。spec 明文声明支持 `σ↔ς` 与字符类范围大小写，属支持子集内缺陷（详见 §1） |
| B2 sybil note | PASS（闭合） | 独立 JS vs Rust 端到端 6 场景：stdout 全一致；fresh 产物仅 `generatedAt` 毫秒差（掩码后逐字节相等）；稳定复用场景产物逐字节相等且 `generatedAt` 均保留；note 含「pair 域结构性隐身」（466 字符，与 JS/测试字面量全等）；`tools_cli11` 完整 note/文件字节断言与 JS 输出独立核对一致 |
| B3 进程探针 fail-closed | PASS（闭合） | spawn 失败（不存在命令 / PATH 空）、退出码 2、stderr 非空、stdout 非 UTF-8、信号终止均返回明确 `Err`；unified/legacy 探针失败均 FATAL exit 1、不读 leftRows、不删除/不回读（unified 归档按 JS 顺序在探针前已在位）；正常过滤与 JS `grep -E 'node .*(run-engine|main\.js)' \| grep -v grep` 输出逐行一致 |
| 回归测试 | PASS（附环境项） | 目标 crate：`cargo test -p richer-cli -p richer-analysis --offline` **302 passed / 0 failed / 0 warning**（47 测试二进制；不含本机额外独立探针）；新增 `tools_cli9` 4 测试全过；独立探针 3 测试全过；`tools_cli7` 初始失败仅因快照缺未跟踪文件 `config/strategy-packs/trading-standard-v1.json`，只读复制 main 同文件后全绿 |
| Fixtures / recorder | 部分 FAIL（非阻塞元数据） | 4 个 batch3 recorder `--check` 均 rc=0（`exp_cleanup_pure` 74 ops / btc 15 / pp 17 / roster 35）；17 个 fixtures `specSha256` 与 spec 全一致；但 `index.json` 13 条 registered fixture 的 `sha256` **全部过期**，`record-m3-tools-fixtures.cjs --check` rc=1 `MISMATCH index.json`；4 个 batch3 fixture 仍未登记（N2） |
| 静态纪律 / 零 DB 网络 | PASS | 改动生产文件无 `unwrap()`/`expect`/`panic!`（仅 `unwrap_or*`），无新增依赖；探针/测试全本地临时目录与 fake gateway；零真实 DB/网络 |

## 1. B1 复验：原反例闭合，但字符类忽略大小写仍有阻断残余

### 1.1 独立对拍方法与结果

- 独立 JS oracle（Node v23.4.0，`new RegExp(pat, flags)` 与 `scripts/exp-cleanup.cjs` 导出的 `selectCandidates`）↔ 独立 Rust 探针（快照内 example 直接调用 `compile_regex`/`select_candidates`，不依赖研发测试）。
- 随机+定向 618 个 regex 用例（565 supported / 24 unsupported / 29 invalid），外加 21 个 `selectCandidates` 用例、17 个多形态字符类定向用例、8 个字面量对照、emoji/中文 UTF-16 边界用例。
- 结果：
  - supported 有效用例（扣除 3 个误标非法 + 1 个误标 lookahead）**560/561 一致**，**1 处不一致** = 随机用例 `[σ]+\-*\d??`（候选 `ς` 上 JS=true、Rust=false）。
  - unsupported **24/24** 明确 `Unsupported regex construct (JS-safe subset)` 失败；invalid **29/29** 均报错（`a{2,1}`、`[z-a]`、`(`、`a)`、`[`、`\`、`*`、`a**`、`{2}`、`(?i)` 等错误文案与 Node 一致；`(?<=a`/`(?<n` 因先按 lookbehind/named group 拒绝，仍 fail-fast）。
  - `selectCandidates` 支持项 12/12 与 JS 完全一致（含 `^t31\b`、before/keep/空 match；trim/大小写/中文/emoji 正常）；unsupported 5 项按 DIV-M3-TOOLS-003 正确报错不选候选；invalid 4 项一致报错。
  - 定向字符类多形态字符（17 模式）**5 个不一致**（见 §1.2）；8 个字面量 `^ß$`/`^ẞ$`/`^ǅ$`/`^σ$`/`^ς$` 等全部一致（说明 `char_eq` 字面量 canonicalize 正确，缺陷在字符类匹配路径）。

### 1.2 最小反例（真实 `selectCandidates` 候选集差异）

| 实验名行（backtest） | `--match`（`/i`） | JS 候选 | Rust 候选 | 差异 |
|---|---|---|---|---|
| `s1: σ`, `s2: ς` | `^[σ]$` | `[s1, s2]` | `[s1]` | 漏选 `ς`（false negative） |
| `s1: σ`, `s2: ς` | `^[ς]$` | `[s1, s2]` | `[s2]` | 漏选 `σ`（且 `Σ` 同漏） |
| `s1: σ`, `s2: ς` | `^[σ-ω]$` | `[s1, s2]` | `[s1]` | 漏选 `ς` |
| `s3: ß`, `s4: ẞ` | `^[ß]$` | `[s3]` | `[s3, s4]` | **多选 `ẞ`（false positive，会误选并级联删除）** |
| `s5: ǅ`, `s6: ǆ`, `s7: Ǆ` | `^[ǅ]$` | `[s5,s6,s7]` | `[s5]` | 漏选 `ǆ`/`Ǆ` |

### 1.3 根因与 spec 冲突

- 位置：`rust/crates/richer-cli/src/exp_cleanup_pure.rs` `class_matches`（约 734 行）+ `case_variants`（约 226 行）。
- 现状实现：对 `ClassItem::Range(lo, hi)` 在 `ci` 下取输入码元的 `case_variants(c)`（原始 + `to_uppercase` 单字符 + `to_lowercase` 单字符，过滤非 ASCII→ASCII）并判断是否有变体落在**原始** `[lo,hi]`。这与 JS 非 `u` `/i` 字符类语义不等价：
  - JS 语义是 `∃ a ∈ 类集合: Canonicalize(a) == Canonicalize(c)`（非 ASCII 只做单字符大写折叠，不做非 ASCII 小写折叠）。`Canonicalize(σ)=Canonicalize(ς)=Σ`，但 raw range `[σ]` 不含 `Σ` → Rust 漏 `ς`；`Canonicalize(ẞ)=ẞ ≠ Canonicalize(ß)=ß`，但 Rust 用 `to_lowercase(ẞ)=ß` 命中 raw `[ß]` → 多选 `ẞ`；titlecase `ǅ/ǆ/Ǆ` 同理 canonicalize 同为 `Ǆ` 而 raw `[ǅ]` 漏匹配。
  - 字面量路径 `char_eq` 已用 `canonicalize` 双边比较，故 `^σ$`/`^ς$`/`^ß$` 字面量均正确；缺陷仅限字符类。
- spec v4 §2.12.1 支持项明文写「忽略大小写按 JS 非 u Canonicalize（… `σ`↔`ς` …）；字符类范围按码元及其大小写变体判」，当前实现违反 spec 支持子集承诺（候选集必须与 JS 完全一致）。
- 修复建议：`class_matches` 在 `ci` 下按 JS Canonicalize 集合成员判定：
  - 输入取 `canonicalize(c)`；`Range(lo,hi)` 判断是否存在 `a ∈ [lo,hi]` 使 `canonicalize(a)==canonicalize(c)`（编译期缓存各类 canonical 集合/位图，避免逐次扫描）；移除 `case_variants` 中对非 ASCII 的 `to_lowercase` 折叠（`ẞ→ß` 属 JS 非 u 未采用的映射）。
  - 补 fixture/测试：`[σ]` vs `σ/ς/Σ`、`[ς]` vs `σ/ς/Σ`、`[σ-ω]` vs `ς/Ψ`、`[ß]` vs `ß/ẞ`、`[ǅ]` vs `ǅ/ǆ/Ǆ`（含 `selectCandidates` 候选集断言）。
- 共用路径核对：unified `select_candidates` 顶部 `compile_regex`；legacy `list_inner` 查库前 `compile_regex`；legacy `readback_inner` 读库前 `compile_regex`——均 import 同一 `exp_cleanup_pure::compile_regex`（`exp_cleanup.rs` re-export）。真实二进制验证：legacy list/readback 对 `(?=t31)t31`、`a{2,1}` 均先报 `FATAL Invalid regular expression: /…/i: …` exit 1，不触达 DB（仅 supported 正则在查询阶段才遇 Unavailable gateway）；unified 独立 fake-gateway 测试确认非法/不支持正则在候选选择前 Err exit 1、不建归档、不删除、仅只读 `experiments_page`；`^t31\b` 正则在 unified dry-run 中只对 `t31` 取统计、不选 `t31b-backup`。

## 2. B2 复验（闭合）

- `daily_tools.rs` note 已是「pair 域结构性隐身」；与 `scripts/build-sybil-clusters.cjs:246` 逐字一致。
- 独立端到端（JS 脚本复制到各自临时根 vs 真实 `richer-cli build-sybil-clusters`，相同 gzip pair 缓存）：
  - 场景 `fresh_and` / `fresh_or` / `custom_thr` / `old_cache` / `dry`：stdout 逐字一致（仅根路径归一化）、退出码一致；`dry` 均不写文件；commit 产物 JSON 仅 `generatedAt` 毫秒差，其余逐字节一致，note 全等（含「结构性隐身」）。
  - 场景 `stable`：两产物预置同一旧 roster 后重跑 `--commit`，JS/Rust 均打印「保留原 generatedAt=…」且产物**逐字节全等**（含 generatedAt）。
- `tools_cli11_roster.rs`：已断言完整 `EXPECTED_SYBIL_NOTE`（466 字符）与整份 `EXPECTED_SYBIL_ROSTER` 字节；独立用 JS 跑其 `pairs_payload(14,true)` 同数据，note 全等、固定时钟掩码后整份 JSON 逐字节等于该字面量。测试全绿。

## 3. B3 复验（闭合）

- `ProcProbe::list_engine_processes() -> Result<String,String>`；`FakeProcProbe` 新增 `err: Option<String>`；`RealProcProbe` 去掉 `bash || true`，直接 `ps -eo pid,args`，`validate_ps_output` 检查退出码/信号/stderr 非空/stdout UTF-8，`filter_engine_process_lines` 等价 JS 两段 grep。
- 独立真实探针场景（隔离快照测试 + example）：
  - 不存在命令 `/nonexistent/qa-ps-xyz` → `Err 进程探针失败：无法执行 …`；
  - **PATH 空** 运行默认 `ps` → `Err 进程探针失败：无法执行 ps：No such file or directory (os error 2)`（非空输出，exit 非 0）；
  - 脚本 exit 2 → `Err … 退出码 2（stderr: ps: bad）`；
  - exit 0 但 stderr 非空 → `Err … stderr 非空`；
  - exit 0 但 stdout 非法 UTF-8 → `Err … 输出非 UTF-8`；
  - `kill -9 $$` → `Err … 退出码 signal`。
- 正常过滤：样例输入 Rust `filter_engine_process_lines` 输出与真实 `grep -E 'node .*(run-engine|main\.js)' | grep -v grep` 逐行一致（含 `grep` 行排除、`python`/`xnode`/`/usr/bin/node foo.js` 排除、`node --inspect main.js` 命中）；真实系统 `ps` 输出与 JS 管线均为空。
- 中止顺序（独立 fake gateway / 真实失败探针注入）：
  - unified `--list --commit --skip-derived`：归档 `experiments-archive.json` 已按 JS 顺序写入后探针失败 → `FATAL 进程探针失败…` exit 1；`experiments_by_ids_left` 未调用、无 `ASSERT_OK`、无 child_select/delete/experiment_delete/readback 调用、无 `readback.json`；
  - legacy delete：探针失败 → FATAL exit 1，**零 DB 调用**、无 `ASSERT_OK`、归档在位；
  - 正常进程命中仍按原逻辑报「有引擎进程在跑候选实验」。
- 研发新增 4 测试（`regex_safe_subset…`、`legacy_list_and_readback…`、`proc_probe_failure_aborts…`、`real_proc_probe_filter…`）均通过；`ProcProbe` 全仓仅 unified/legacy 两调用点与测试实现，无遗漏实现。

## 4. Fixtures / index / spec-DIV 一致性

- `exp_cleanup_pure.json`：74 ops（+13；selectCandidates 24），`m3-tools-exp-cleanup-fixtures.cjs --check` rc=0 字节一致；其余 batch3 recorder：`m3-tools-btc-fixtures.cjs`（15 cases）、`m3-tools-pp-fixtures.cjs`（17 ops）、`m3-tools-roster-fixtures.cjs`（35 ops）`--check` 全 rc=0。
- 17 个 tools fixtures 的 `specSha256` 均等于当前 spec sha256 `00560f86…`。
- **index.json 不一致（非阻塞元数据，N2 未闭合）**：
  - `rust/fixtures/analysis/tools/index.json` 已更新 header `specSha256`，但 13 条已登记 fixture 的 `sha256` **全部仍为旧值**（各 fixture 因 specSha 更新字节已变）；`node scripts/rust-parity/record-m3-tools-fixtures.cjs --check` → **rc=1 `MISMATCH index.json`**（其余 13 fixture 内容重算一致）。
  - 4 个 batch3 fixture（`backtest_token_case.json`、`exp_cleanup_pure.json`、`participant_profile.json`、`roster_pure.json`）仍未进入 index（`EXTRA_FIXTURES`）；`docs/rust-migration/fixture-index.json`（2026-12-24T18:54:53Z）与 `ledger.json tools.cli` 仍为 batch2 状态，`lib.rs status.migrationStage` 仍 `M2-batch2`。
- DIV 编号：`divergence.json` `DIV-M3-TOOLS-003`（exp-cleanup --match 正则安全子集）/ `DIV-M3-TOOLS-004`（进程探针 fail-closed），均 `accepted-lead (Lead 2026-12-25)`；代码注释与 commit message 均用 003/004；spec 正文/§7 编号一致（仅 §7 仍写「待 Lead 写入」/「建议编号…由 Lead 分配」，与 divergence 已登记状态措辞略旧，纯文案）。

## 5. 回归与纪律

- 首次运行目标 crate 测试：仅 `tools_cli7::strategy_cli_js_oracle_parity` 失败，原因=快照经 `git archive` 不含未跟踪 `config/strategy-packs/trading-standard-v1.json`（main 存在）；只读复制该文件入快照后重跑：
  - **`cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-analysis --offline`：47 测试二进制、302 passed / 0 failed / 0 ignored、0 warning、exit 0**（较前次 298 +4，来自 `tools_cli9` 新增 4 测试；不含本机额外 `qa_b3_probe`）。
  - 独立探针 `qa_b3_probe`（B1 CLI + B3）：3 passed。
  - 未跑 workspace 全量（本次任务范围为目标 crate；主树另有 M6 并行提交）。
- 静态：改动生产文件无 `.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`（仅 `unwrap_or*`）；无 Cargo 依赖变更（`Cargo.toml`/`Cargo.lock` 无 diff）。
- 零 DB/零网络：所有测试/探针仅本地临时目录、fake gateway、本地 gzip 输入；未接触真实 Supabase/网络/实验数据；未改 main 工作树代码/fixtures/spec（仅新增本报告）。

## 6. 验收结论与最小闭合清单

- **B1：未完全闭合（阻断）** —— 原报告最小反例与常见 ASCII/转义/量词/UTF-16 已闭合，但字符类忽略大小写对多形态字符（`σ/ς/Σ`、`ǅ/ǆ/Ǆ`、`ß/ẞ`）与 JS 候选集不一致，含 false positive（`^[ß]$` 多选 `ẞ`）。破坏性工具选错实验风险虽限于非 ASCII 特殊字符，但属 spec 明文支持子集，必须修。
- **B2：闭合**；**B3：闭合**。
- **本批交付子集：FAIL（仅余 B1 字符类多形态大小写 + N2 元数据）**。最小闭合：
  1. 修 `exp_cleanup_pure.rs::class_matches` 在 `ci` 下按 JS 非 `u` Canonicalize 集合成员判定（含 range 展开；剔除 `case_variants` 的非 ASCII 小写折叠），补 `[σ]`/`[ς]`/`[σ-ω]`/`[ß]`/`[ǅ]` fixture 与 selectCandidates 候选集测试；重录 `exp_cleanup_pure.json`。
  2. 重跑 `record-m3-tools-fixtures.cjs` 并登记 4 个 batch3 fixtures（修 `index.json` 13 条过期 sha + `--check` rc=0）；同步 fixture-index/ledger/status（N2）。
- 其余非阻塞项沿用前次报告：N1（错误 `Error:` 前缀/stack/文案）、N3（readback `all` 中文排序）、N4（串行代替并发）、N5（派生超时）、N6（run-engine spawn 未独立进程组）、N7（checkSanityGate limits 边界）、N8（Value 域合成类型）、N9（路径/建目录契约）、N10（backtest-token-case 边缘参数）、N11（仍缺 exp-cleanup/sybil/machine CLI JS oracle 等测试盲区；本次新增测试未覆盖多形态字符类）、N12（未交付切片清单不变）；新增小项：spec §7 DIV 文案「待 Lead 写入」已过时；`\k` 纯量未带 `<name>` 也被拒绝（JS 非 u 为恒等 'k'，属安全方向过度拒绝，可在文档说明或收窄为仅 `\k<...>`）。
