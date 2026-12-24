# QA 独立复验报告（第 2 轮）：M3 analysis-tools 第三批 B1 字符类 `/i` 与 N2 元数据

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main commit `3868e5cc5`（修复 commit `f627798c9`；前轮报告 `832b38f38` / `docs/rust-migration/gates/qa-m3-tools-batch3-reverify.md`）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md` v4（sha256 `3ff85ca42ea35bc19d52a0bf2b6c0b908e2ec5c943093ea61b38cbfd7df58b47`）
- 隔离快照：`git archive 3868e5cc5 | tar -x -C /private/tmp/qa-m3-b3-r3`；编译/测试/探针全部在快照、`/private/tmp/qa-m3-b3-r3-target`、`/private/tmp/qa-m3-b3-r3-probe` 完成（`CARGO_TARGET_DIR=/private/tmp/qa-m3-b3-r3-target CARGO_BUILD_JOBS=2`）；未改 main 代码/fixtures/spec；未连真实 DB/网络；未 commit/push。
- 环境：Node v23.4.0（V8 12.9，Unicode 16.0）/ rustc 1.100.1。快照内只读复制了未跟踪的 `config/strategy-packs/trading-standard-v1.json`（`tools_cli7` 需要）。
- 注：验证期间 main HEAD 前进至 `a78cfda93`（docs-only），相对 `3868e5cc5` 本批相关路径无变化。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| B1 QA 5 个反例（`^[σ]$`/`^[ς]$`/`^[σ-ω]$`/`^[ß]$`/`^[ǅ]$`） | PASS（已闭合） | 候选集与 Node 完全一致：`^[σ]$`/`^[ς]$` 选 σ/ς/Σ；`^[σ-ω]$` 含 ς/Σ/Ψ；`^[ß]$` 只选 ß 不选 ẞ；`^[ǅ]$` 选 ǅ/ǆ/Ǆ |
| B1 支持子集全量候选集一致性 | **FAIL（阻断，窄残余）** | 非 ASCII 大写表受 rustc 1.100.1 Unicode 版本影响，与 Node v23.4.0/V8 在 **14 个码点** 上不一致，且全部为 **false positive**（Rust 多选）；字符类/literal/range 均复现（详见 §1.2） |
| B1 不支持/非法构造 fail-fast | PASS | 38/38 不支持构造明确报错；324/324 非法 JS 模式拒绝；旧 618 用例 24/24、29/29；无静默字面量解释 |
| B1 共用编译路径与中止顺序 | PASS（附注） | unified `select_candidates`、legacy `list_inner`/`readback_inner` 共用 `exp_cleanup_pure::compile_regex`；legacy 在首次 DB 调用前编译；unified 在只读 `experiments_page`/`experiment_by_id` 后编译，任何写/归档/删除前中止（无写入） |
| B2 / B3 | PASS | 本 commit 未触及；对应测试全绿（前轮已独立闭合） |
| N2 元数据 / fixtures index | PASS（已闭合） | master `--check` + 4 个 batch3 recorder `--check` 全 rc=0；独立重算 index：17 files / 445 ops / 445 expectIds / 74 CLI cases，sha256/bytes/specSha256/sourceSha256 全一致；4 个 batch3 fixture 已登记 |
| 回归测试 | PASS | `cargo test -p richer-cli -p richer-analysis --offline`：47 二进制、302 passed / 0 failed / 0 ignored / 0 warning、exit 0 |
| 静态纪律 / 零 DB 网络 | PASS | 生产改动无 `unwrap()`/`expect(`/`panic!`/`unsafe`；无 Cargo 依赖变更；探针/测试零真实 DB/网络 |
| **总体** | **B1 未完全闭合；本批交付子集 FAIL（仅余 B1 窄残余；N2 已闭合）** | 最小闭合=把非 ASCII Canonicalize 表钉死到 Node v23.4.0 语义并补对拍用例 |

## 1. B1 字符类 `/i` Canonicalize 复验

### 1.1 独立方法

- 自写独立 Rust 探针（快照内 example，仅调用公开 `compile_regex`/`select_candidates`）+ 独立 Node JS oracle（`new RegExp(pat,'i')` 与快照 `scripts/exp-cleanup.cjs` 的 `selectCandidates`）；不依赖研发单测。
- 覆盖：定向 QA 反例与扩展类（否定类、ASCII/希腊/拉丁范围、混合 `\d\w\s`、非 `/i` 精确路径、literal、UTF-16 码元/emoji/中文、Kelvin/ſ/µ/Å/Å/é/ǅ 族）；1600 组随机受支持模式 + 38 不支持构造 + 324 非法语法；旧 QA 618 用例重放；BMP 全量大小写码点 2442 个的穷举字符类/literal 矩阵；350 组随机范围（含否定）；49 组 UTF-16/词边界/谓词定向。

### 1.2 阻断残余：14 个 Unicode 码点大小写表漂移（false positive）

- 实现 `canonicalize()` 直接调用 rustc `char::to_uppercase()`；其 Unicode 大小写表随工具链版本（rustc 1.100.1 新于 Node v23.4.0/V8 12.9 的 Unicode 16.0）漂移。Node v23.4.0 下这 14 个码点不互等，而 Rust 将其并入同一 canonical 类。
- 最小反例（真实 `selectCandidates`，行 `a: ɷ`、`b: ꟝`，`--match '^[ɷ]$'`）：JS 候选 `[a]`；Rust 候选 `[a, b]`（**多选 `꟝`**）。`^[꟝]$` 对称多选 `ɷ`。
- 全部 14 个码点（7 对，所有方向均为 `JS false / Rust true`）：
  `U+0277 ↔ U+A7DD`、`U+027C ↔ U+A7E2`、`U+A7CE ↔ U+A7CF`、`U+A7D2 ↔ U+A7D3`、`U+A7D4 ↔ U+A7D5`、`U+AB4B ↔ U+AB6C`、`U+AB4C ↔ U+AB6D`。
- 范围同样受影响：如 `^[ß-ẞ]$` 在 Rust 下多选 `꟝`/`꟢`（Node false）；350 组随机范围的 304 处差异全部涉及这 14 个码点；literal `/i` 2442² 矩阵的 14 处差异同源；其余 0 差异。
- 穷举矩阵结果：字符类 `/i` 2442² 对拍 14 差异（其余全一致）；literal `/i` 2442² 对拍 14 差异（同源）；字符类非 `/i` 2442² 0 差异。
- spec 明文「与 JS `new RegExp(pattern,'i')` 非 `u` 语义逐位等价」且探针环境 Node v23.4.0；该差异破坏破坏性清理工具的候选集精确性（多选方向），且 spec 未钉死 Unicode 表版本，rustc 升级还会继续漂移。
- 修复建议：在 `canonicalize` 内嵌 Node v23.4.0 口径的 BMP Canonicalize 映射表（非 ASCII→ASCII 拦截、无小写折叠；至少对 14 个漂移码点做显式覆盖并注明生成版本），不再依赖 `char::to_uppercase` 的版本；补 `[ɷ]` vs `꟝` 等 7 对 fixture op + 单测（literal/range/selectCandidates），spec 注明表版本锁定。

### 1.3 其余 B1 验证结果

- 旧 QA 618 用例重放：supported 561/561 一致（唯一 `rs_err` 是前轮已标注误标 supported 的 lookahead）；unsupported 24/24 明确拒绝；invalid 29/29 拒绝；3 个双方拒绝。
- 新随机+定向 1909 用例：supported 1424 通过；108 差异全部含上述 14 码点；3 个双方拒绝；38/38 不支持构造拒绝；324/324 非法拒绝；79 处错误文案差异属既有 N1（Node 带 `/pat/` 前缀/措辞差异）。
- 常见多形态字符：`σ/ς/Σ` 互等、`ǅ/ǆ/Ǆ` 互等、`ß`≠`ẞ`、`é↔É`、`Å↔å`≠`Å`、`K`/`ſ` 不折进 `[a-z]`、`µ→Μ`、`[σ-ω]` 含 `ς/Σ/Ψ`；非 `/i` 保持精确码元；UTF-16/emoji/中文/词边界/`\d\w\s` 定向 49/49 JS=Rust。
- 既有（非本 commit 引入）过拒绝：量化仅含零宽断言的组（`(?:$){2}`、`($){1,3}?`、`((?:\b))*`）JS 合法，Rust 报 `Nothing to repeat`（`parse_term` 在组拍平后拒绝 `Start/End/WordBoundary`）；随机 1547 个受支持中命中 12 个。方向安全（少选），非阻塞，建议修或 spec 注明。
- 共用路径/中止：`exp_cleanup.rs` re-export 与 `exp_cleanup_legacy.rs` 均 import 同一 `compile_regex`；legacy `list_inner` 编译先于 `experiments_page`，`readback_inner` 编译先于 `readback_experiments_page`（测试断言错误时 calls 为空）。unified `run_inner` 先只读 `fetch_all_experiments`（及 `--before` 的 `experiment_by_id`）再在 `select_candidates` 内编译，随后才做安全核对/归档/派生/删除；任何错误在写入/删除前 exit 1（无归档目录/无写）。若「DB 前」严格要求零只读查询，unified 可把 `compile_regex` 提前到 fetch 之前（非阻塞，前轮已记录仅只读 `experiments_page`）。
- 性能：字符类在编译期展开为 canonical HashSet（逐 range 成员插入，O(span)）。极端 23 个模式（含 20 个 `[\u0000-\uffff]`、100 段范围类、`{100}`）debug 编译+匹配 625 ms（Node 1 ms）；典型模式开销可忽略，单次 CLI 编译；非阻塞，若需可预计算 canonical 反向表/缓存。

## 2. N2 fixtures / index 元数据复验

- `node scripts/rust-parity/record-m3-tools-fixtures.cjs --check`：rc=0（`6 op fixtures + 6 CLI cases + index 字节一致（445 ops / 445 expectIds / 17 files）`）。
- 4 个 batch3 recorder `--check`：`exp_cleanup_pure.json` 80 ops、`backtest_token_case.json` 15 cases、`participant_profile.json` 17 ops、`roster_pure.json` 35 ops，全部 rc=0 字节一致。
- 独立脚本重算 `rust/fixtures/analysis/tools/index.json`：17 files / totalOps 445 / totalExpectIds 445 / totalCases 74（6+6+10+33+4+15）/ totalFixtureFiles 17；每条 sha256、bytes、specSha256 与磁盘一致；`sourceSha256` 23 项与仓库文件全部一致；4 个 batch3 fixture 均已登记；全部 baselineCommit `093732b3`；无本机绝对路径。
- 残余（非阻塞）：`docs/rust-migration/fixture-index.json`（generatedAt `2026-12-24T18:54:53Z`，pendingWipFixtures 仍写 6 个 batch2 tools fixtures 未入 index）、`docs/rust-migration/ledger.json`（updatedAt/headAtSync `924ee4cb`，未反映本批）、`lib.rs status.migrationStage` 仍 `M2-batch2` 未同步；spec §7 仍写 `DIV-M3-TOOLS-003/004`「待 Lead 写入」（`divergence.json` 已 `accepted-lead`），纯文档同步。

## 3. 回归测试与纪律

- 快照补齐未跟踪 `config/strategy-packs/trading-standard-v1.json`（只读复制 main）后：`cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-analysis --offline` → 47 个测试二进制、**302 passed / 0 failed / 0 ignored、0 warning、exit 0**（`tools_cli9` 的 22 测试含 fixture 80 ops 与新增字符类断言全过）。
- 静态：`exp_cleanup_pure.rs` 改动无 `unwrap()`/`expect(`/`panic!`/`todo!`/`unimplemented!`/`unsafe`（仅 `unwrap_or*` 原有）；`Cargo.toml`/`Cargo.lock` 零变更；新增测试/探针仅本地临时目录与 fake gateway，零真实 DB/网络；main 工作树未改（仅新增本报告）。
- B2/B3 未改动，相关测试（sybil note、进程探针 fail-closed、legacy fail-fast）保持全绿。

## 4. 验收结论与残余清单

- **B1：未完全闭合（窄残余，阻断）** —— 前轮全部反例与常见 Unicode 字符类已闭合，但非 ASCII 大小写表依赖 rustc Unicode 版本，与 Node v23.4.0 在 14 个码点上产生 false positive（14 个方向全为多选），违反「支持项候选集必须与 Node JS 完全一致」与 spec 逐位等价承诺。最小闭合：钉死 Node v23.4.0 Canonicalize 表（至少覆盖 14 码点并锁定版本），补 7 对 literal/range/selectCandidates fixture 与单测，spec 注明表版本。
- **N2：闭合**（index 17/445/445/74 与 4 batch3 登记、recorder `--check` 全 rc=0）；残余文档同步（fixture-index/ledger/status/spec §7）非阻塞。
- **本批交付子集：FAIL**（仅余 B1 窄残余；B2/B3、N2、回归、纪律均通过）。
- 非阻塞残余：沿用前轮 N1（错误前缀/措辞）、N3（readback 中文排序）、N4（串行）、N5（派生超时）、N6（run-engine 进程组）、N7（checkSanityGate limits 边界）、N8（Value 合成类型）、N9（路径/建目录契约）、N10（backtest-token-case 边缘参数）、N11（测试盲区：新增「Unicode 版本漂移 7 对」「量化零宽组」覆盖缺口）、N12（未交付切片清单不变）；新增：N13（上节 B1 阻断残余）、N14（量化零宽组过拒绝，既有非本 commit 引入）、N15（unified 正则编译晚于只读查询，零写入）、N16（spec Canonicalize 文案未钉 Unicode 版本、ASCII 实际 JS 映射为小写但等价，及 §7 DIV 文案过时）、N17（大范围类编译期展开性能，非阻塞）。
