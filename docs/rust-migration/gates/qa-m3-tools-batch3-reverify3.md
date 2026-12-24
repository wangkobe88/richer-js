# QA 独立复验报告（第 3 轮）：M3 analysis-tools 第三批 B1 Unicode 残余修复与 N2 元数据

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main commit `8b4cbf746`（修复 commit `90f263c07`，合并于 `32109b4e7`）；前两轮报告 `qa-m3-tools-batch3-reverify.md` / `qa-m3-tools-batch3-reverify2.md`
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md` v4（sha256 `d088030d4a23b6e5a6a46b363ee984428aa91cc1a850764d9d912f5938c901e6`）
- 隔离快照：`git archive 8b4cbf746 | tar -x -C /private/tmp/qa-m3-b3-r4`；编译/测试/探针全部在快照、`/private/tmp/qa-m3-b3-r4-target`、`/private/tmp/qa-m3-b3-r4-probe` 完成（`CARGO_TARGET_DIR=/private/tmp/qa-m3-b3-r4-target CARGO_BUILD_JOBS=2`）；未改 main 代码/fixtures/spec；未连真实 DB/网络；未 commit/push。
- 环境：Node v23.4.0 / V8 12.9（Unicode 16.0）；rustc 1.100.1。快照内只读复制未跟踪 `config/strategy-packs/trading-standard-v1.json`（`tools_cli7` 需要）。
- 注：验证期间 main HEAD 前进至 `416f2ca93`（W4 docs-only），相对 `8b4cbf746` 本批相关路径无变化。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| B1 7 对 Unicode 残余（literal/class/range/否定类/`selectCandidates`） | PASS（已闭合） | 64 个定向模式 × 17 行候选集 0 diff；7 对 14 码点 Node 16.0 下恒等不折叠，Rust 不再多选 |
| B1 非 ASCII 显式表正确性 | PASS | 源码表 1140 项：有序/无重复/无自映射/无 ASCII 目标/无链式目标；与 Node `toUpperCase` 非 `u` 派生表逐项比对 missing/extra/wrong = 0/0/0 |
| B1 全量对拍 | PASS | 2442 个全部潜在折点码元（Node+rustc 映射并集）字符类 `/i`/literal `/i`/非 `/i` 类/非 `/i` literal 四矩阵 0 diff；400 组随机范围 `/i` 0 diff；扩展 300 随机非映射 BMP 码元 2742²=7.52M 对 0 diff；old 618 用例 supported 561/561、unsupported 24/24、invalid 29/29 |
| B1 不支持/非法 fail-fast | PASS | 新随机+定向 1909：38/38 unsupported 明确拒绝、324/324 invalid 拒绝；`selectCandidates` 对 `a{2,1}`/`[z-a]`/lookahead/lookbehind/named/backref/`\p`/legacy octal/`\c` 全部 Err |
| B1 共用路径 / 中止顺序 | PASS（附注同前轮） | unified `select_candidates`、legacy `list_inner`/`readback_inner` 共用 `exp_cleanup_pure::compile_regex`；legacy 首次 DB 前编译；unified 只读 `experiments_page`/`experiment_by_id` 后编译，任何写入/归档/删除前中止 |
| B2 / B3 | PASS | 未改动；相关测试全绿 |
| N2 fixtures / index | PASS（已闭合） | master `--check` + 4 batch3 recorder `--check` 全 rc=0；index 独立重算 17 files / 495 ops / 495 expectIds / 74 cases，sha/bytes/specSha/sourceSha 全一致；新增 50 ops JS oracle 独立重放 0 mismatch |
| 回归测试 | PASS | `cargo test -p richer-cli -p richer-analysis --offline`：47 二进制、302 passed / 0 failed / 0 ignored / 0 warning、exit 0 |
| 静态纪律 / 零 DB 网络 | PASS | 修复 commit 仅预期文件；生产新增无 `unwrap()`/`expect(`/`panic!`/`unsafe`；无 Cargo 依赖变更；测试/探针零真实 DB/网络 |
| **总体** | **B1 闭合；本批交付子集 PASS；N2 闭合** | 前轮唯一阻断残余（14 码点 Unicode 表漂移 false positive）已消除 |

## 1. B1 复验细节

### 1.1 显式表 `NODE_UNICODE16_CANON` 独立核验

- 从快照源码解析表：1140 项、严格升序、无重复键；全部 `u>=0x80`、无 `target==u`、无 target<128、无键/目标链式（目标不再映射）。
- 独立按 Node v23.4.0 `String.fromCharCode(c).toUpperCase()` + 非 `u` 守卫（非 ASCII→ASCII 拦截、单码元要求）生成全 BMP 0x80..0xFFFF 期望表：恰 1140 项；与源码表逐项比对 missing=0 / extra=0 / wrong=0。
- 7 对残余码点（U+0277↔U+A7DD、U+027C↔U+A7E2、U+A7CE↔U+A7CF、U+A7D2↔U+A7D3、U+A7D4↔U+A7D5、U+AB4B↔U+AB6C、U+AB4C↔U+AB6D）均不在表内（恒等）；前轮全部 14 方向 false positive 消失。
- ASCII 规则 `a-z→A-Z` 与非 `u` Canonicalize（ASCII 小写/大写同组）等价；四矩阵含 ASCII 穷举 0 diff。

### 1.2 独立探针对拍（自写 example，仅调公开 `compile_regex`/`select_candidates`）

- **7 对定向**：每对 literal `^a$`/`^b$`、class `^[a]$`/`^[b]$`、单点 range `^[a-a]$`/`^[b-b]$`、否定类 `^[^a]$`/`^[^b]$`，加 multi-range `^[\u0277-\u027c]$`/`^[\uA7CE-\uA7D5]$`/`^[\uAB4B-\uAB6D]$` 与 `^[a-z]$`/`^[σ]$`/`^[ß]$`：direct regex 对 25 个文本 0 diff；`selectCandidates` 64 模式 × 17 行 0 候选集差异。
- **穷举矩阵**（2442 个潜在折点码元 = Node 与 rustc 1.100 大小写映射并集 + 14 码点）：
  - 字符类 `/i`：2442² 对拍 Node `new RegExp(...)` **0 diff**；
  - literal `/i`：2442² **0 diff**；字符类非 `/i` 2442² **0 diff**；literal 非 `/i` 2442² **0 diff**；
  - 400 组随机范围 `/i`（含否定、任意 BMP 端点/折点端点）**0 diff**；
  - 扩展 300 个随机非映射 BMP 码元 → 2742² = 7,518,564 对，字符类 `/i` **0 diff**。
- **旧 618 用例重放**：supported 561/561 一致（唯一 `rs_err` 为前轮已标误标 supported 的 lookahead）；unsupported 24/24 明确拒绝；invalid 29/29 拒绝；3 个双方拒绝。
- **新随机+定向 1909**：supported 1532 匹配一致，0 match mismatch；12 个 JS 合法但 Rust 报 `Nothing to repeat`（见 N14，既有非本次引入）、3 个双方拒绝；unsupported 38/38 拒绝；invalid 324/324 拒绝；79 处错误文案差异属 N1。
- **UTF-16/emoji/中文/词边界/`\d\w\s`**：49 定向 JS=Rust 全一致（含 `^.$`/`^..$`/`^😀$`、代理对范围、`\b` ASCII word、`\s` 全集、`\d\w` 非 ASCII 不命中）。
- **常见项**：`σ/ς/Σ`、`ǅ/ǆ/Ǆ`、`ß`≠`ẞ`、`é↔É`、`Å↔å`≠`Å`、`K`/`ſ` 不折进 `[a-z]`、`µ→Μ`、非 `/i` 精确路径均一致。

### 1.3 共用编译路径 / 中止顺序

- `exp_cleanup.rs` re-export、`exp_cleanup_legacy.rs` import 同一 `compile_regex`；legacy `list_inner` 编译先于 `experiments_page`，`readback_inner` 编译先于 `readback_experiments_page`（`tools_cli9` 的 `legacy_list_and_readback_reuse_safe_regex_fail_fast` 通过，断言错误时网关 calls 为空）。
- unified `run_inner` 仍先只读 `fetch_all_experiments`（及 `--before` 的 `experiment_by_id`），再在 `select_candidates` 编译；随后才做安全核对/归档/派生/删除，错误在任何写入/删除前 exit 1（无归档/无写）。若要求"DB 前"=零只读查询，可提前编译（N15，非阻塞，前两轮已记录）。
- `select_candidates` 对 `a{2,1}`/`[z-a]`/`(`/`a)`/lookahead/lookbehind/named/backref/`\p`/`\01`/`[\c1]` 均返回 Err，不产候选。

### 1.4 spec v4 文字

- 已更新：显式表 `NODE_UNICODE16_CANON`（Node v23.4.0 / V8 12.9 / Unicode 16.0，1140 项；ASCII `a-z→A-Z`；不依赖 rustc 表；列出 7 对码点）、`tools.exp_cleanup_pure` 行新增 7 对 literal/class/range/否定类对拍与 `fixture 130 ops`；修订记录含 reverify2。规格与实现一致。
- 残余文档小项（非阻塞）：§7 `DIV-M3-TOOLS-003/004` 仍写「待 Lead 写入」（`divergence.json` 已 `accepted-lead`）；Canonicalize 文案称 ASCII 取大写（JS 原义 ASCII 取小写，但等价类逐位一致，实测 0 diff，纯措辞）。

## 2. N2 元数据与 fixtures

- `node scripts/rust-parity/record-m3-tools-fixtures.cjs --check`：rc=0（`6 op fixtures + 6 CLI cases + index 字节一致（495 ops / 495 expectIds / 17 files）`）。
- 4 个 batch3 recorder `--check`：`exp_cleanup_pure.json` 130 ops、`backtest_token_case.json` 15 cases、`participant_profile.json` 17 ops、`roster_pure.json` 35 ops，全部 rc=0 字节一致。
- 独立重算 `rust/fixtures/analysis/tools/index.json`：17 files / totalOps 495 / totalExpectIds 495 / totalCases 74（6+6+10+33+4+15）/ totalFixtureFiles 17；每条 sha256、bytes、specSha256 与磁盘一致；`sourceSha256` 全部与仓库文件一致；4 个 batch3 fixture 已登记；无本机绝对路径；全部 baselineCommit `093732b3`。
- 新增 50 个 pair/multi-range fixture ops（7 对 × 7 + 1）用当前 JS `scripts/exp-cleanup.cjs` 独立重放：0 mismatch；其 7 对码点在前轮修复前为 false positive，现均为 Node 期望结果。
- 残余（非阻塞）：`docs/rust-migration/fixture-index.json`（generatedAt `2026-12-24T18:54:53Z`，pendingWipFixtures 仍列 batch2 6 项未入 index）、`docs/rust-migration/ledger.json`（updatedAt/headAtSync `924ee4cb`）、`rust/crates/richer-cli/src/lib.rs` `status.migrationStage` 仍 `M2-batch2`；仅文档/状态同步滞后。

## 3. 回归、纪律与性能

- 快照补齐未跟踪 pack 后：`cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-analysis --offline` → 47 个测试二进制、**302 passed / 0 failed / 0 ignored / 0 warning、exit 0**（`tools_cli9` 22 测试含 130 ops fixture parity 与 7 对断言全过）。
- `90f263c07` 范围仅 `exp_cleanup_pure.rs`、`tools_cli9_exp_cleanup.rs`、spec、recorder、fixtures/index；`Cargo.toml`/`Cargo.lock` 零变更；生产新增无 `unwrap()`/`expect(`/`panic!`/`todo!`/`unimplemented!`/`unsafe`；测试/探针零真实 DB/网络；main 工作树仅新增本报告。
- 性能：极端 23 模式（20 × `[\u0000-\uffff]`、100 段范围类等）debug 编译+匹配 807 ms（前轮 625 ms，同量级；二分查表 log2 1140）；典型模式开销可忽略，单次 CLI 编译，非阻塞（N17）。

## 4. 结论与残余非阻塞项

- **B1：闭合**（前轮 14 码点 false positive 残留消除；显式表与 Node v23.4.0 逐项一致；穷举/随机/旧反例/定向 pair 0 diff；fail-fast 与共用路径不回归）。
- **本批交付子集：PASS**；**N2：闭合**。
- 残余非阻塞项：
  - 沿用：N1（错误 `Error:` 前缀/stack/文案差异）、N3（readback `all` 中文排序）、N4（串行代替并发）、N5（派生超时）、N6（run-engine 子进程组）、N7（checkSanityGate limits 边界）、N8（Value 合成类型）、N9（路径/建目录契约）、N10（backtest-token-case 边缘参数）、N11（测试盲区：仍缺零宽组、部分 CLI JS oracle）、N12（未交付切片清单不变）。
  - 新增/保留观察：N14（既有非本次引入：量化仅含零宽断言的组 `(?:$){2}`、`($){1,3}?`、`((?:\b))*` JS 合法但 Rust 报 `Nothing to repeat`；12/1547 随机受支持命中；方向安全少选，建议修或 spec 注明）、N15（unified 正则编译晚于只读查询，零写入）、N16（fixture-index/ledger/status 与 spec §7 DIV 文案同步）、N17（大范围类编译期展开性能）。
