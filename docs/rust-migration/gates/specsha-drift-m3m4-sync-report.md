# specSha 漂移元数据同步报告（M3 point-type / M4 external-market / M4 collector-core）

> **性质：仅录制元数据与索引同步（非语义重录）**。不改变任何 fixture 的 `cases`/`ops`/`expect`/`sourceSha256` 等语义字段；不改生产 Rust 代码、不新增 crate/Cargo 变更；不修改 QA 报告原文；不标 Gate。
> 日期：2026-12-25；分支：`chore/specsha-drift-m3m4`；基座：`main` = `dbab78d105eea75575b13abd1546df408ae0cab7`；隔离工作树：`/private/tmp/rm-specsha-drift`。
> 环境：macOS Darwin 24.1.0 arm64；Node `v23.4.0`；rustc/cargo `1.100.1`；零 DB / 零真实外网；`cargo --offline`。
> 背景：`docs/rust-migration/gates/m7-freeze-verification-run-20261225.md` §0/§2/§6 X-04 的 specSha 漂移残余。

## 1. 当前 spec sha 与漂移来源

| 模块 | spec 文件 | 当前 sha256 | fixture 旧 specSha256 | 录制版本 → 当前版本差异（仅文档/元数据核对） |
|---|---|---|---|---|
| M3 point-type | `docs/rust-migration/specs/richer-analysis/point-type-routing.md` | `daa2b6f4b44cef92a3833cd18f762b312bdf72a71505e681f97dfad5ea540a36` | `ba4dd47b37b176281249abfc6ba3f530750fc1ff731a821af961c66ce1f46dd9` | `b8a4fe436..HEAD` 27+/16−：状态行收编 r4、Gate0 入口名对齐、§2.4 B7 措辞、§6.3 `DIV-M3-002` 登记；无 fixture 契约改动 |
| M4 external-market | `docs/rust-migration/specs/richer-collector/external-market.md` | `5abddf55ca87f360230bccde55b81b80a830da2005480fd917af0ae9c9937ca6` | `c8e653cd2e4c95f5abb99dafa3a21577f9a525c0973811c547fbe29a3e225ecc` | `c9cda368b..HEAD` 29+/0−：仅文末 `§15` 的 r5–r10 落地现状/修复注记追加（正文与 fixture 契约为零改动） |
| M4 collector-core | `docs/rust-migration/specs/richer-collector/collector-core.md` | `33e6d442f5af187b3fe27e1728256c72701b978c26bef5cbb6b5ca3232dd1105` | `3a16e2b37444834d554c107ac964ec94ea0792c5126d73703f07559b753b4f6d` | `717d31a00..HEAD` 128+/0−：仅文末 `§15` 附录追加（正文与 fixture 契约为零改动） |

## 2. 同步方式与变更文件

- **M3 point-type**（recorder 自身重录）：`node scripts/rust-parity/record-m3-point-type-fixtures.cjs`
  - 16 个 fixture：仅 `specSha256`、`fixtureSha256` 变更；`index.json`：仅 `specSha256`、各 fixture `fixtureSha256` 变更。
  - `1116 ops / 1116 expectIds / 16 files` 不变；文件 bytes 不变（64 位 hex 长度相同）。
- **M4 external-market**（recorder 自身重录）：先更新 `scripts/rust-parity/record-m4-external-fixtures.cjs` 的 `SPEC_SHA_ASSERT`（`c8e653cd…` → `5abddf55…`）与 `specNote`（r4 → r10 附录说明，两处），再 `TZ=UTC node scripts/rust-parity/record-m4-external-fixtures.cjs`
  - 8 个 fixture：`specSha256`、`specNote`、`fixtureSha256`；`index.json`：`specSha256`、`specNote`、`files[].sha256/bytes/fixtureSha256`、`stats.totalBytes`；`large-manifest.json`：两处 `specSha256`；`samples/` 不变。
  - `453 cases` 不变；因 `specNote` 说明变长，fixtures 合计 bytes `942070 → 942854`（每文件 +98）。
- **M4 collector-core**（recorder 自身重生成 self-check）：`node scripts/rust-parity/record-m4-collector-fixtures.cjs --self-check`
  - 15 个 fixture：仅 `specSha256`；`index.json`：`specSha256`、`files[].sha256/bytes`，并随 recorder 当前 `OP_CATALOG` 移除陈旧文档行 `rustHarness.opCatalog.stub_sleep_noop`（该行早已不在 harness；既有 QA `qa-m4-collector-core-verification.md` §10.8/§557 已记为文档漂移，无 fixture/测试引用）。
  - `167 fixtures / 1998 ops / 479 expectIds / 1 jsOnly` 不变；bytes 不变（`3767061`）。
- **`docs/rust-migration/fixture-index.json`**：
  - 更新对应 39 条 `smallFixtures`：point-type 16 条（`sha256`/`fixtureSha256`）；collector-core 15 条（`sha256`/`indexRecordedSha256`）；external-market 8 条（`sha256`/`bytes`/`indexRecordedSha256`/`fixtureSha256`）；`sha256MatchesIndex` 保持 `true`。
  - 更新派生统计：`stats.smallFixtureBytes` `116897123 → 116897907`（+784）；`byDirectory["rust/fixtures/collector/external-market"].bytes` `942070 → 942854`；`byCrate["richer-collector"].bytes` `4589686 → 4590372`（+686）、`byCrate["richer-engine"].bytes` `1041824 → 1041922`（+98，`external-market-wiring.json` 归属 richer-engine）；`smallFixtureFiles/Cases/Ops` 与各 `fixtureCount/opCount` 不变；追加一条同步说明 note。
- **未变更**：生产 Rust 代码、`rust/Cargo.toml`/`Cargo.lock`、其它 spec/fixtures/QA 报告；未新增/删除 fixture 文件（磁盘仍 783 JSON = 17 meta + 766 small）。
- **本分支改动文件**：45 个（不含本报告）+ 本报告 1 个；其中 `record-m4-external-fixtures.cjs` 1 个。

## 3. 验证结果

| 检查 | 结果 |
|---|---|
| `node scripts/rust-parity/record-m3-point-type-fixtures.cjs --check` | **exit 0**：`OK --check：16 fixtures + index 字节一致（1116 ops / 1116 expectIds）` |
| `TZ=UTC node scripts/rust-parity/record-m4-external-fixtures.cjs --check` | **exit 0**：8 files + index + sample + large-manifest 字节一致 |
| `node scripts/rust-parity/record-m4-collector-fixtures.cjs --self-check` | **exit 0**：自检通过；167 fixtures 重放一致、15 文件字节不变、元数据/无路径泄漏；工作树 16 文件与同次 recorder 生成逐字节一致 |
| `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` | **exit 0**：24 tools fixtures + index + fixture-index 全量 766 条目 sha256/bytes 与磁盘一致（tools spec sha `9cbed7d5…`） |
| `record-m3-tools-{fixtures,cli-fixtures,daily-fixtures,case-sync-fixtures}.cjs --check` | 全部 **exit 0**（535 ops/535 expectIds/24 files；6 CLI cases；daily 4 文件；case-sync 18 cases） |
| 独立全量 `fixture-index` 校验 | 766 条：missing 0 / sha 或 bytes 错配 0 / `indexRecordedSha256` 错配 0 / `fixtureSha256` 错配 0；`sum(bytes)=stats.smallFixtureBytes=116897907`；parent `rust/fixtures/backtest/fixture-index.json` 187 条 sha 错配 0；783 个 fixture JSON 全部可解析 |
| 语义不变断言（对照 `HEAD`） | 16 point-type + 15 collector-core + 8 external-market fixtures、3 个 `index.json`、`large-manifest.json`：剔除允许的元数据字段后均 0 语义差异；`cases/ops/expect/sourceSha256` 逐键一致 |
| `node test/_test_rust_parity_compare.cjs` | **PASS** |
| `cargo test --manifest-path rust/Cargo.toml -p richer-analysis -p richer-collector -p richer-cli --offline` | **exit 0**：86 result lines / **670 passed / 0 failed / 0 ignored**（含 point-type / collector-core replay / external-market 全部 fixture parity 与 CLI 工具链测试） |
| `RUSTFLAGS="-D warnings" cargo check --tests -p richer-analysis -p richer-collector -p richer-cli --offline` | **exit 0**（18.14s）；**0 warning / 0 error** |

## 4. 诚实边界与残余

- **仅元数据同步，非语义重录**：三个 spec 的版本差异已逐行核对（point-type 状态/措辞/divergence 登记；external/collector 均为文末附录追加），recorder 重生成与旧 fixtures 语义逐键一致；未重跑 JS oracle 语义变更。
- **external-market `specNote` 文本更新**（r4 → r10 附录说明）属于元数据修正（旧文本写「r4 当前 spec sha=c8e653cd…」已失真），因此 fixture bytes 增加 784；cases/ops/expect 未变。
- **collector-core `index.json` 额外移除陈旧 `opCatalog.stub_sleep_noop` 行**：来自 recorder 重生成（当前 `H.OP_CATALOG` 无此项），属既记 QA 文档漂移，无 fixture/测试引用；fixtures 本身仅 `specSha256` 变化。
- **point-type 既有观察（本次未改）**：spec r4 `DIV-M3-002` 文字称 `epo_emoji_utf16` 标 `jsOnly`，但当前 recorder 与 `classify_sell_override.json` 未给该 op 标 `jsOnly`（也不在 `jsOnlyExpectIds`）。属既有题集/测试语义差异，不在 specSha 元数据同步范围，留待裁定。
- **残余其它 specSha（不在本次范围）**：`docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md` 当前 sha `ec133572…`，6 个 backtest fixture（`hourly/hourly_stats.json`、`index.json`、`runner/scope_planner.json`、`stats/stats.json`、`tick-cache/tick_cache.json`、`write-buffer/write_buffer.json`）仍记录 `663febc2…`（`record-m2-cache-stats-fixtures.cjs` 的已知基线白名单不含当前值）；未在本任务 M7 三项范围内，本次未改。其余 fixtures 与 `fixture-index` `specSha256` 条目扫描 0 错配。
- **文档注记范围**：`docs/rust-migration/ledger.json` / `test-matrix.json` 中既有历史文字（如 ledger `analysis_point_type.note` 的「index specSha ba4dd47b… 待同步」、test-matrix 的旧 specSha 漂移说明）沿前次 tools specSha 同步范围（fixtures + index + fixture-index）未改。
- 未修改 QA 报告原文（含 `m7-freeze-verification-run-20261225.md`）；未标记任何 Gate；未 push。

## 5. 环境与清理

- 临时 `node_modules` 符号链接（→ `/private/tmp/qa-m2-t9-cov/node_modules`）用于 Node recorder 重录/校验，测后删除。
- `config/strategy-packs/trading-standard-v1.json` 从主树只读复制供 cargo 测试使用，测后删除。
- `CARGO_TARGET_DIR=/private/tmp/rm-specsha-drift-target` 与各临时目录/日志已删除（见收尾）。
