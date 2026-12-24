# M3-T13 B1 修复复验报告：daily_parse whitespace classifier_version 回溯

- **日期**：2026-12-25
- **复验对象**：main commit `0223777f0`（B1 修复提交 `87cef3022`；相对 `49fc08460` 源码仅改 `rust/crates/richer-cli/src/daily_parse.rs`，另改 tests / fixtures / spec / master recorder）
- **隔离快照**：`/private/tmp/qa-m3-t13`（`git archive 0223777f0` 导出；未改 main 代码/fixtures/spec；`tools_cli7` 所需 pack snapshot 临时只读复制后已删除；`node_modules` 软链已删除）
- **工具链**：Node `v23.4.0` / cargo `1.100.1` / rustc `1.100.1`；`CARGO_TARGET_DIR=/private/tmp/qa-m3-t13-target`、`CARGO_BUILD_JOBS=2`、`CARGO_INCREMENTAL=0`；独立探针在 `/private/tmp/qa-m3-t13-probe`（JS oracle 直调新快照真实 `parse.js`/其余脚本；Rust 经临时 example 调库/注入网关，example 已清理）。
- **结论**：**T13 PASS**——上次唯一阻断 B1 已闭合；回归、fixtures/recorder、既有 scan/roster/sybil/machine 结论均保持，无新增阻断。

---

## 1. B1 闭合验证（核心）

### 1.1 实现与规格

`match_write_line_at` 已改为：`行（source=offline,` 之后直接取到首个 `）` 的 **raw 原文**；raw 长度 0 → 不匹配；raw 非空 → `trim_js(raw)`。与 JS `/^写入 token_profiles\s+(\d+)\s*行（source=offline,\s*([^）]+)）/m` 的回溯语义一致（`\s*` 在仅空白时回溯让 `[^）]+` 消费空白，trim 后 `""`）。

- `daily_parse.rs` 源码 grep 无 panic/unwrap/expect/真实网络/host path；`daily_tools.rs` 无 `create_dir_all` 回归；静态纪律其余项与上轮一致。
- spec v6 已改写 §2.13.5 / §6.1 措辞（零字符不匹配；仅空白匹配并 trim 得 `""`），`specSha256 = 6e7931f62a65ac4e…` 与快照 spec 实算一致。

### 1.2 定向复现（批量函数 + 真实 CLI）

定向 50 例覆盖 ` ` / `\t` / `\n` / `\r` / `\r\n` / `\v` / `\f` / NBSP / U+1680 / U+2000 / U+2003 / U+2028 / U+2029 / U+202F / U+205F / U+3000 / BOM / 组合空白 / 非 JS 空白 U+200B、U+0085 / 文本前后空白 trim / 零字符 / 缺右括号 / `（` 嵌套 / 多 `）` / 行内多写入行首行命中 / 组合协议：

- Rust `parse_token_profile_run` ↔ JS：**50/50 一致，0 fail**。
- 真实 `richer daily-parse token` CLI ↔ JS：**50/50 一致，0 fail**。

代表样例（实际 CLI 输出与 JS 逐字段一致）：

| 输入 version 段 | JS | Rust | 一致 |
|---|---|---|---|
| `（source=offline, ）` | written 7, `""` | written 7, `""` | ✅ |
| `（source=offline, \n）` | written 7, `""` | written 7, `""` | ✅ |
| `（source=offline,\ufeff\u2028\u2029\r）` | written 7, `""` | written 7, `""` | ✅ |
| `（source=offline, \u00a0）` | written 7, `""` | written 7, `""` | ✅ |
| `（source=offline,）`（零字符） | written null, null | written null, null | ✅ |
| `（source=offline, \n\ufeff bsc-v3\u3000）` | written 7, `"bsc-v3"` | written 7, `"bsc-v3"` | ✅ |

### 1.3 全量重放上一轮报告的 18,928 例 + 新 fuzz

保存的上一轮同一批输入全部用新快照 JS oracle 重算期望后对拍 Rust：

| 语料 | token | wallet | sybil-scan | sybil-build | fail |
|---|---:|---:|---:|---:|---:|
| fuzz（seed 20261225，716/类） | 716 | 716 | 716 | 716 | **0** |
| fuzz2（seed 424242，2516/类） | 2516 | 2516 | 2516 | 2516 | **0** |
| 变异 fuzz（seed 777777，1500/类） | 1500 | 1500 | 1500 | 1500 | **0** |
| 小计（= 上轮报告 18,928 例） | 4732 | 4732 | 4732 | 4732 | **0** |

新增独立 fuzz（不同 seed，不只看旧语料）：

| 语料 | 4 kind 总例数 | fail |
|---|---:|---:|
| 生成式 seed 20261226（1000 + 16 固定 / 类） | 4,064 | **0** |
| 变异 seed 888888（500 / 类） | 2,000 | **0** |

合计本轮 **24,992 例 parse 对拍 0 fail**（上轮 586 个 token fail 全部消失；其余 3 kind 保持 0 fail）。

### 1.4 fixture 回放

`daily_parse.json` 35 ops 用新快照 `parse.js` 逐个回放并与 fixture expect 做 JSON 归一化比较：**35/35 一致（0 diff）**；新增 5 ops（`dp_token_write_ws_only_version` / `_ws_newline_version` / `_ws_bom_ls_cr_version` / `_ws_prefix_version` / `dp_token_ws_bom_ls_protocol`）期望均为 `written:7`、全空白 `classifier_version:""` 或空白包围文本 `"bsc-v3"`。

---

## 2. Fixtures / Index / Recorder 复核

- `index.json` 独立重算：**24 files / 535 ops / 535 expectIds / 180 CLI cases / 24 totalFixtureFiles**，逐项自洽，全文件 0 mismatch；`specSha256 = 6e7931f62a65ac4e9aa66c244b58c4d440cc9e2e9d6345946c00561344b73f95` 与 spec 实算一致；全 fixture 的 `sha256/bytes/sourceSha256` 与快照文件实算一致；无 `divergence` 字段；无新增宿主路径。
- `daily_parse.json`：**35 ops / 21,749 B / sha256 `848b84a2a99f10fa…`**；后 5 项即 QA B1 新 ops，新增部分无宿主绝对路径（`/home/` 仅存在 3 个 pre-existing 旧 ops，非本次新增）。index 字段为既有 schema（无 `pagev` 字段；已核对 `expectIds` 顺序与 opCount 35/35）。
- 其余 23 个 fixtures 仅 `specSha256` 同步（哈希/字节联动更新，内容结构未变）；`roster_pure.json` 仍 40 ops；新 4 fixtures 计数不变（16 ops / 15 / 10 / 7 cases）。
- Recorder `--check`（无 `node_modules` 软链下实测）：
  - **rc=0 且不需 NODE_PATH**：`record-m3-tools-daily-fixtures.cjs`（4 fixtures 字节一致）、`record-m3-tools-fixtures.cjs`（master：`6 op fixtures + 6 CLI cases + index 字节一致（535 ops / 535 expectIds / 24 files）`）、`record-m3-tools-case-sync-fixtures.cjs` 及其余 m3-tools helpers。
  - **需 `NODE_PATH` 的 3 项**（裸跑 rc=1，`NODE_PATH=/private/tmp/qa-w5-deps/node_modules` 后 rc=0）：`record-m3-tools-cli-fixtures.cjs`（cross-path + golden_dog_cli）、`m3-tools-noconv-fixtures.cjs`（4 cases）、`m3-tools-strategy-cli-fixtures.cjs`（33 cases）。
  - 全部 tools recorder（batch2 / btc / exp-cleanup / gmgn / noconv / pp / roster / strategy-cli / strategy / case-sync / cli / daily / pack-snapshot）带 `NODE_PATH` **全部 rc=0**。
  - 注：仓库中不存在 `record-m3-t13-daily-fixtures.cjs`，实际文件名为 `record-m3-tools-daily-fixtures.cjs`（已跑）。

---

## 3. 回归 / 静态 / 既有结论保持

- `cargo test -p richer-cli -p richer-analysis --offline`：**341 passed / 0 failed / 0 ignored（53 suites）**；新增 `tools_cli::daily_parse_write_version_whitespace_backtrack_b1` 通过；`tools_cli7` 复制 pack snapshot 后通过并已清理。
- `RUSTFLAGS="-D warnings" cargo check -p richer-cli -p richer-analysis --offline`：**exit 0，0 warning**。
- 代码变更面核对：`49fc08460..0223777f0` 在 `rust/crates/richer-analysis/src` 与 `rust/crates/richer-cli/src` 中仅 `daily_parse.rs` 变更；scan/roster/sybil/machine 实现未动。
- 既有独立探针全部重跑保持：
  - scan 纯函数 60 ops + roster 纯函数 116 ops：**0 diff**（含上一轮全部边界/JS quirk）。
  - 独立 CLI 端到端 89 cases：**89 passed / 0 failed**（scan fresh/from-cache/commit/锚门/矩阵 v3/救援/Top20/fullReport/1001 分页/恰好 1000 空页/500 页进度/空数据/错误；machine 版本 `+`/日期旗标/父目录缺失/分页/落盘字节；sybil note/稳定 generatedAt/错误；查询序列与落盘文件字节保持）。
  - 上一轮非阻塞项与缺口保持（未新增）：gzip 压缩字节差（解压 payload 一致）、Node 栈/错误文案差、已登记 `walletsStat` 数组非真实输入边角、OQ-7 `run-daily` 不迁、scan fresh `CopyScanGateway` 与 machine `MachineRosterGateway` 真实 transport 占位 fail-loud。

---

## 4. 结论

**T13 PASS**：QA B1 已按独立复验闭合（定向 + 上轮 18,928 例 + 新 6,064 例 fuzz 全 0 diff，真实 CLI 一致），fixtures/index/recorder 全同步且 rc=0，回归 341/0 与 0 warning，scan/roster/sybil/machine 既有结论保持；无新增阻断，剩余仅既有非阻塞项与 OQ-7/transport 占位缺口。

### 复验入口（快照/探针位于 `/private/tmp`）

```bash
# B1 定向 + 旧 18,928 例重放 + 新 fuzz + 实际 CLI
node /private/tmp/qa-m3-t13-probe/b1_reverify.cjs
# 既有 scan/roster/CLI 独立探针
node /private/tmp/qa-m3-t13-probe/scan_pure_oracle.cjs /private/tmp/qa-m3-t13-probe/scan_pure_ops.json
node /private/tmp/qa-m3-t13-probe/roster_pure_oracle.cjs /private/tmp/qa-m3-t13-probe/roster_pure_ops.json
node /private/tmp/qa-m3-t13-probe/cli_oracle_runner.cjs
# 回归 / warning / recorder
cd /private/tmp/qa-m3-t13/rust && CARGO_TARGET_DIR=/private/tmp/qa-m3-t13-target CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0 \
  cargo test -p richer-cli -p richer-analysis --offline
NODE_PATH=/private/tmp/qa-w5-deps/node_modules node scripts/rust-parity/record-m3-tools-fixtures.cjs --check
```
