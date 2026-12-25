# QA 独立复验报告：M2 T5/T6/T7 录制器 B1/B2 修复 + 文档/测试修正

- **验证人**：rm-qa（独立复验）
- **日期**：2026-12-25
- **验证对象**：main 合并提交 `890afd82a68855ade0f2383b2115a41c93610461`（`fix(rust-parity): record-backtest-rows --only/--check --only (B1/B2) + tests/docs`；父提交 `181bc4e03` + `0d27f90e7`；交付分支 `fix/m2-row-recorder-only`）
- **前置报告**：`docs/rust-migration/gates/qa-m2-t5t7-row-fixtures-verification.md`（原验证对象 `01679c505`；原结论 FAIL：B1 `--only` no-op/不更新父索引、B2 `--check --only` 假阴性）
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-row-recorder-reverify 890afd82a`；全部检查/测试在 `/private/tmp/qa-row-recorder-reverify` 执行；未改 main、未 push、未修改 Desktop 仓库（仅只读临时符号链接其 `node_modules` 供 Node 解析依赖，提交前已删除）。零真实 DB / 零外部网络；cargo 全部 `--offline`。
- **环境**：macOS Darwin 24.1.0；Node `v23.4.0`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；`rustc 1.100.1 (20ddd0171 2026-11-25)`；验证目标 HEAD `890afd82a68855ade0f2383b2115a41c93610461`（验证期间 main 于 09:07-09:08 被并行会话推进至 `3bbb630e1`；本复验 snapshot 与报告分支均固定基于 `890afd82a`，未改 main；核对 5 个目标文件及 `rust/fixtures` 在当前 main 与 `890afd82a` 间无 diff）。
- **范围约束**：仅复验 **录制器 `record-backtest-rows.cjs` 的 B1/B2 修复、对应自动化测试、以及随附文档/Rust 测试注释修正**；核心 9 个 fixtures 与两处 Rust parity 生产修复沿用原报告（`01679c505` 已验证 PASS），本次确认其字节未变。**不构成完整 M2 Gate，也不代表 full M2-T9 完成。**

---

## 0. 结论摘要

**结论：PASS（范围限定：录制器 B1/B2 修复与文档/测试修正；非完整 M2 Gate）**

B1 与 B2 均已闭合，独立复现原失败场景通过；跨模块边界修复行为正确；文档 N1/N2/N4 修正与源码/fixture 实际一致；JS/Rust 自动化测试全绿，且 tamper 反证可使测试失败。发现 6 项**非阻塞**边缘/加固项（N-新1~N-新6，见 §5），不影响 B1/B2 闭合结论。

| 维度 | 结论 | 一句话证据 |
|---|---|---|
| B1 `--only` 重录/索引/父索引同步 | **PASS** | snapshot 默认目录篡改 fixture → `--only` exit 0 `wrote 1 fixture + index (9 indexed) (+ parent)`；恢复后 rust/fixtures/backtest 191 文件 SHA 与起点逐字节一致；`git diff` 干净 |
| B2 `--check --only` 漂移检测 | **PASS** | 篡改 fixture → exit 1 报 `drift <file>` + `index entry sha256 mismatch disk`；篡改子/父索引 sha、缺失 fixture/索引条目/父条目均 exit 1，不打印 OK |
| `--check --only` 正常输出准确性 | **PASS** | `--check OK: selected 1/9 fixtures (<id>), index entries byte-identical, parent fixture-index.json entries consistent`；9 个 id 逐项抽检全 exit 0 |
| CLI 参数/多 id/前缀/错误面 | **PASS（附 N）** | 重复/逗号/唯一前缀/去重/临时 `--out`/全新 `--out`/未知 id/空 id/缺参数均符合预期；歧义前缀不 fail-loud 见 N-新1 |
| 子/父索引缺失、损坏、缺条目、重复 | **PASS（附 N）** | 缺失/损坏/缺条目均 exit 非零；`--only` 可修复缺条目与 sha 漂移；部分边缘行为见 N-新2~N-新5 |
| JS 自动化测试 + tamper 反证 | **PASS** | `node test/_test_rust_parity_record_backtest_rows.cjs` PASS exit 0；三组 tamper（`--only` no-op / `--check --only` 忽略 drift / 跳过父索引同步）均使测试 exit 1；`os.tmpdir()` 无残留 |
| Rust 测试 + tamper replay 断言 | **PASS** | 指定命令 `3 passed; 0 failed`；新增 4 条 `rejects_via_replay` 均调用真实 `run_fixture` 后 `value_eq` 比较篡改 expected |
| 文档/注释/一致性 | **PASS** | T7-1 措辞与 fixture 实际一致；JS 413 raw/410 unique（47/356/6/1）与 Rust 模板 0 diff；`lifecycle.rs` 仅注释；fixtures/index 字节未变；coverage report 未改（仍 172，重跑 181，诚实留 PM） |
| 全量 `--check` / 全量写入 / TZ / 依赖 | **PASS** | 全量 `--check` exit 0；TZ=America/New_York / Asia/Shanghai 均 exit 0；snapshot 全量写入后 fixture/index/parent 字节不变；无新增依赖/crate |

---

## 1. B1/B2 独立复现证据

### 1.1 原 B2 场景（snapshot 默认输出目录，篡改 fixture）

```bash
cd /private/tmp/qa-row-recorder-reverify
# 1) 篡改 bt-t5-row-buy-force-sell-001.json: expected.trades[0].input_amount "0.1" -> "9.99"
$ node scripts/rust-parity/record-backtest-rows.cjs --check --only bt-t5-row-buy-force-sell-001
[record-backtest-rows] --check FAILED:
  - drift bt-t5-row-buy-force-sell-001.json
  - index entry sha256 mismatch disk bt-t5-row-buy-force-sell-001: index d2c38095... disk 9362a79e...
# exit=1（不再假阴性 OK）

$ node scripts/rust-parity/record-backtest-rows.cjs --check
[record-backtest-rows] --check FAILED:
  - drift bt-t5-row-buy-force-sell-001.json
# exit=1
```

### 1.2 原 B1 场景（同目录 `--only` 真实修复 + 父子索引同步）

```bash
$ node scripts/rust-parity/record-backtest-rows.cjs --only bt-t5-row-buy-force-sell-001
[record-backtest-rows] wrote 1 fixture + index (9 indexed) → rust/fixtures/backtest/M2-T5T7-rows/ (+ parent fixture-index.json)
# exit=0
# 恢复校验：rust/fixtures/backtest 下 191 个文件（9 fixture + index + 父索引及其他 slice）SHA-256 与起点逐字节一致
# git status --porcelain -- rust/fixtures → 空；git diff --stat -- rust/fixtures → 空

$ node scripts/rust-parity/record-backtest-rows.cjs --check --only bt-t5-row-buy-force-sell-001
[record-backtest-rows] --check OK: selected 1/9 fixtures (bt-t5-row-buy-force-sell-001), index entries byte-identical, parent fixture-index.json entries consistent
# exit=0（输出 selected 1/9 + 选中 id，不再笼统 9 fixtures）
```

### 1.3 子/父索引条目漂移、缺失（snapshot 默认目录，测后恢复）

| 探测 | 结果 |
|---|---|
| 篡改子 `index.json` 中 `bt-t6-row-sell-bypass-001` 的 sha256（fixture 未动） | `--check --only` exit 1：`index entry drift ...: sha256 expected ... actual 000...` + `index entry sha256 mismatch disk`；`--only` exit 0 后子索引+父索引恢复基线字节 |
| 篡改父 `fixture-index.json` 中 `bt-t5-row-buy-fail-insufficient-balance-001` 的 sha256 | `--check --only` exit 1：`parent entry drift ...: sha256 expected ... actual fff...`；`--only` exit 0 后父索引恢复基线字节，子索引未变 |
| 删除子 `index.json` 中选中条目 `bt-t5-row-buy-fail-insufficient-balance-001` | `--check --only` exit 1：`index.json missing entry ...`；`--only` exit 0 后条目按 id 排序补回，子索引/父索引恢复基线字节；随后全量 `--check` exit 0 |
| 删除父索引条目 `bt-t5-row-buy-debounce-fire-001`（181→180） | `--check --only` exit 1：`parent fixture-index.json missing entry ...`；`--only` exit 0 追加到父索引末尾，`status: "pending-pm-registration"`；其余 180 条（含所有非 `M2-T5T7-rows` slice）逐条 deepEqual 且顺序不变（`JSON.stringify` 相等）；非 M2 条目最后索引 171、总 181；随后已 `git checkout -- fixture-index.json` 恢复基线（全量 check 影响见 N-新5） |
| 删除 fixture 文件 `bt-t5-row-buy-debounce-fire-001.json`（自动化测试亦覆盖） | `--check --only` exit 1：`missing ...json`；`--only` exit 0 重录恢复字节一致 |
| 全量 `--check` 最终状态 | `[record-backtest-rows] --check OK: 9 fixtures, index byte-identical`，exit 0 |

### 1.4 `--out`、多 id、重复、前缀、参数错误（独立 probe）

在 `/tmp` 副本或全新目录执行（不触碰仓库父索引）：

| 探测 | 命令（节选） | 结果 |
|---|---|---|
| `--out` 副本篡改修复 | `--check --only <id> --out <copy>` → `--only <id> --out <copy>` | check exit 1 报 `drift`；only exit 0 `wrote 1 fixture + index (9 indexed)`，副本与仓库逐字节一致；仓库父索引 SHA 未变；check-only 再 exit 0 `selected 1/9` |
| 全新 `--out` | `--only bt-t6-row-sell-bypass-001 --out <fresh>` | exit 0 `wrote 1 fixture + index (1 indexed)`；仅 1 fixture + index；`--check --only` exit 0 `selected 1/1` |
| 重复/逗号/前缀/去重 | `--only 'bt-t5-row-buy-force-sell-001,bt-t5-row-buy-force-sell-001,bt-t7-row-stats' --only bt-t5-row-buy-force-sell-001` | exit 0 `wrote 2 fixtures + index (9 indexed)`；修复后副本 byte-identical；`--check --only` exit 0 `selected 2/9 fixtures (bt-t5-row-buy-force-sell-001, bt-t7-row-stats-multi-token-001)` |
| 前后空白 trim | `--only ' bt-t7-row-stats , bt-t5-row-buy-force-sell-001 '` | exit 0 `selected 2/9` |
| 未知 id | `--only does-not-exist`；`--check --only does-not-exist` | 均 exit 1 `--only no match: does-not-exist` |
| 已知+未知混合 | `--only bt-t5-row-buy-force-sell-001,does-not-exist` | exit 1 `--only no match: does-not-exist`；且先前的篡改 fixture **未被写入/修复**（unmatched 校验先于录制/写入） |
| 缺参数/空 id | `--only`（缺值/后接 `--out`）、`--check --only`、`--only ''`、`--only ','`、`--only 'a,'`、`--only 'a,,b'`、`--only ' , '`、`--out` | 全部 exit 2，明确报 `--only requires <id\|prefix>` / `--only: empty id in "..."` / `--out requires a directory` |
| 歧义前缀 | `--only bt-t7`；`--only bt-t5`；`--only b` | **不 fail-loud**：分别静默选中 2/3/9 个（exit 0，`wrote 2/3/9 fixtures`）；见 N-新1 |

### 1.5 `--check --only` 对全部 9 个 id 抽检

对 `rust/fixtures/backtest/M2-T5T7-rows/bt-*-001.json` 9 个 id 逐个执行 `--check --only <id>`：**9/9 exit 0**，输出均为 `--check OK: selected 1/9 fixtures (<id>), index entries byte-identical, parent fixture-index.json entries consistent`。

### 1.6 全量 `--check`、TZ 与全量写入

- `node scripts/rust-parity/record-backtest-rows.cjs --check` → exit 0，`--check OK: 9 fixtures, index byte-identical`。
- `TZ=America/New_York` 与 `TZ=Asia/Shanghai` 下 `--check` 均 exit 0（输出一致）。
- snapshot 默认目录全量写入（无参数）：`wrote 9 fixtures + index (9 indexed) → ... (+ parent fixture-index.json)`；写入后 191 个文件 SHA 与起点完全一致；`git status --porcelain -- rust/fixtures` 为空。

### 1.7 子/父索引异常边界（独立 probe）

| 场景 | 行为 |
|---|---|
| 子 `index.json` 缺失但目录内仍有 9 个 fixture（`--out` 副本） | `--check --only` exit 1 `missing index.json`；`--only <id>` exit 0 但生成**局部**索引 `(1 indexed)`（磁盘仍 10 个 json 文件：9 fixture + index）；随后该 `--check --only` exit 0 `selected 1/1`，全量 `--check` exit 1 `index.json drift`。见 N-新2 |
| 子 `index.json` 损坏 JSON（`{ bad`） | `--check --only` 与 `--only` 均 exit 1（fail-loud），但输出为裸 `SyntaxError`（抛在 `record-backtest-rows.cjs:866`，早于 check 分支的 `invalid index.json` 处理）；`--only` 在写入前失败，fixture 未被修改，`index.json` 原样保留。见 N-新3 |
| 父索引缺失（sandbox 默认输出根） | `--check --only` exit 1 `missing parent fixture-index.json`；`--only` 先写入子 fixture/index（篡改 fixture 已被修复），随后读父索引抛 ENOENT，exit 1 裸栈，父索引仍不存在。见 N-新3 |
| 父索引损坏 JSON（sandbox） | `--check --only` exit 1 `invalid parent fixture-index.json: ...`；`--only` 同样在子文件已写后抛 `JSON.parse`，exit 1 裸栈。见 N-新3 |
| 父索引重复选中条目（sandbox，追加第二条同 id） | `--check --only` exit 1 `parent fixture-index.json duplicate entry <id>`；`--only` exit 0 仍保留重复条目，随后 `--check --only` 仍 exit 1；全量写入后去重并恢复与仓库逐字节一致，全量 `--check` exit 0。见 N-新4 |
| 父索引缺失选中条目且非末位（`T5_3`） | `--only` 追加到末尾 exit 0，`--check --only` exit 0；但全量 `--check` exit 1 `parent fixture-index.json drift`（父索引 M2 条目顺序与规范排序不符）；缺失末位条目（`T7_2`）时追加后全量 `--check` exit 0。见 N-新5 |

---

## 2. 自动化测试

### 2.1 `test/_test_rust_parity_record_backtest_rows.cjs`

- 命令：`node test/_test_rust_parity_record_backtest_rows.cjs`（在 snapshot 内，临时链接 `node_modules`）。
- 结果：`_test_rust_parity_record_backtest_rows PASS`，**exit 0**（约 3.8s；重复运行两次均 PASS）。
- 覆盖内容（逐条核对源码与步骤）：
  1. 仓库默认目录全量 `--check` 正常（只读，parent/index 字节未变）；
  2. 沙箱默认输出全量 `--check` 正常；
  3. **B2 篡改**：篡改 fixture `input_amount` → `--check --only` exit 非零且报 `drift <file>`、不打印 OK；全量 `--check` 同样失败；
  4. **B1 修复**：`--only` 在已有 `index.json` 的默认输出目录 exit 0 `wrote 1 fixture + index (9 indexed)`，fixture/child index/parent 均恢复仓库基线字节；
  5. `--check --only` 正常输出精确 `selected 1/9 fixtures (<id>)` + parent consistent，且不再出现 `--check OK: 9 fixtures`；
  6. 子索引 sha 漂移 → `--check --only` 拒绝、`--only` 修复且父子索引恢复基线；
  7. 父索引条目 sha 漂移 → `--check --only` 拒绝、`--only` 仅修复父索引条目；
  8. fixture 缺失 → check 报 `missing`、`--only` 重录恢复；
  9. 未知 id / 缺参数 / 空 id（尾逗号）→ exit 1 / exit 2；
  10. 逗号多 id + 重复 + 前缀去重重录 2 项、保留其余索引条目；
  11. 沙箱全量 `--check` 及全量录制产物与仓库逐字节一致（9 fixture + index + parent）；
  12. `--out` 临时副本修复，不触碰仓库父索引（检查输出无 parent 文案且父索引 SHA 不变）；全量 check 副本通过；
  13. `--out` 全新空目录 `--only` 写 1 fixture + 1 条 index，`--check --only` 通过 `selected 1/1`；
  14. 结束断言仓库 parent/index 字节未被触碰。
- **未覆盖的边界**（见 N-新6）：歧义前缀、子索引缺失/损坏、父索引缺失/损坏/重复条目、父索引缺条目追加顺序、corrupt parent 部分写入。
- **临时文件清理**：测试 `finally` 删除 `os.tmpdir()` 下所有 `rm-row-rec-*` 沙箱目录；实测 `os.tmpdir()`=`/var/folders/dn/.../T` 中 `rm-row-rec*` 残留数为 **0**；仓库内无新增未跟踪文件；`finally` 在断言失败时同样执行。

### 2.2 tamper 反证（在独立副本中改动被测录制器，确认测试变红）

在 `/tmp/qa-rr-tamper.*` 复制录制器 + 测试 + fixtures 构造独立根（与测试 `makeSandbox` 同构），基线运行测试 PASS；随后分别 patch 副本录制器并运行测试：

| tamper | 改动 | 测试结果 |
|---|---|---|
| A: `--only` 退回 no-op | `HAS_ONLY && existingIndex && !ARGS.check` 时直接打印 `wrote 0 fixtures + index (9 indexed)` 并 return | **exit 1**，步骤 3 断言失败：`expected: /wrote 1 fixture \+ index \(9 indexed\)/`，实际 `wrote 0 fixtures + index (9 indexed)` |
| B: `--check --only` 忽略 drift | 禁用 `--check --only` 中 fixture 字节 drift 比较与 `index entry sha256 mismatch disk` 比较 | **exit 1**，步骤 2 `assert.notStrictEqual(status, 0)` 失败（`actual: 0, expected: 0`，即假 OK 被测试捕获） |
| C: `--only` 跳过父索引同步 | 默认输出写入改为 `if (isDefaultOut && !HAS_ONLY) write parent` | **exit 1**，父索引断言 `deepStrictEqual` 失败（字节数组不等） |
| 还原后复跑 | 恢复原录制器 | **PASS exit 0** |

---

## 3. Rust 测试、文档与一致性

### 3.1 Rust `m2_t5_t7_row_fixtures`

- 命令（按要求）：`source "$HOME/.cargo/env" && cargo test --manifest-path /private/tmp/qa-row-recorder-reverify/rust/Cargo.toml -p richer-backtest --test m2_t5_t7_row_fixtures --offline`
- 结果：**3 passed; 0 failed; 0 ignored**（`m2_t5_t7_row_index_and_parent_registration` / `m2_t5_t7_row_tamper_negative_controls` / `m2_t5_t7_row_fixtures_replay`，finished 0.17s；首次 offline 编译 17.97s）。
- 新增 4 条 `rejects_via_replay` 有效性与真实性：
  - 位置：`rust/crates/richer-backtest/tests/m2_t5_t7_row_fixtures.rs:788` 辅助函数，调用点 L800（T5 trades input_amount `"0.1"→"0.11"`）、L810（T6 sellPointType.type `"normal"→"mid_cap"`）、L820（T7 stats calculatedAt `+1000ms`）、L829（T7 stats bnbChange `0.04999999999999999→0.05000001`，差值 `1.000000000861423e-8` > `1e-9` 容差）。
  - 辅助函数闭包内真实调用 `run_fixture(fx)`（`ReplayEngine + BacktestRuntime` 真实 replay 路径）→ `value_eq(&actual[section], &fx["expected"][section], label)` → `catch_unwind` 断言 panic。
  - `run_fixture` 对 `expected` 的唯一引用是末尾 `assert!(expected["outcomeCompleted"]...)`（L~639 区间，仅 outcomeCompleted 且未被篡改），因此回放不会因 expected 被改而提前 panic，panic 必然来自篡改字段比较；若任一 `rejects_via_replay` 未真正比较，`res.is_err()` 断言会失败。基线 replay 测试 PASS 证明未篡改时 `actual == expected`。

### 3.2 文档修正核对（N1/N2/N4）

- **T7-1 措辞（N1）**：`docs/rust-migration/specs/richer-backtest/backtest-engine.md` 已将 T7-1 说明改为「cardTrade/sellPercentage/冷却/多腿部分卖；唯一快照在 T0 交易前 `total_value=100`，本身不体现手续费——手续费经 T7-2 第二快照 `100.04775 = 100 + 0.05 − 0.00225` 覆盖；round/completedPairs 仅内存态无落库行」。
  - fixture 实测：`bt-t7-row-fee-cards-partial-sell-001` snapshots 仅 1 条（`2023-11-14T22:13:20.000Z`，`total_value=100`，`token_positions=[]`）；trades 3 条（买 0.2→0.4，两张卖 0.2→0.1，`cardTrade`/`sellPercentage` 在场）；信号时间 T0+200ms 买、T0+500ms 卖半、T0+2500ms 冷却抑制无信号、T0+12000ms 全清。
  - `bt-t7-row-stats-multi-token-001` snapshots 2 条：`100` → `100.04775`（T0+31000ms）；手续费 `(0.1+0.1+0.2+0.05)×0.005=0.00225`，`100+0.05−0.00225=100.04775` 算术一致。
  - 9 个 fixture 的 `expected` 均无 `round`/`completedPairs`/`roundLedger` 字段（grep 无命中）。**一致**。
- **模板计数（N2）**：独立解析 JS `src/trading-engine/core/FactorBuilder.js` `buildFactorValuesForTimeSeries` 的 `explicit` 字面量，与 Rust `lifecycle.rs` `TEMPLATE_FACTOR_KEYS` 逐项对比：
  - JS：413 条字面量赋值；3 个重复 target（`famousCopyWalletCircPct`、`preCheatResult`、`priceBackToAlmostLaunch`，重复项表达式完全相同）→ **410 unique**；缺省分类 `Direct 47 / Null 356 / Zero 6 / One 1`。
  - Rust：410 条，`Direct 47 / Null 356 / Zero 6 / One 1`；逐项 `(key, source, fallback)` 与顺序对比 **0 mismatch**。
  - 文档改动后的数字与代码完全一致；`lifecycle.rs` 的 `diff` 仅 1 行注释替换为 2 行注释（L1854-1857），**无生产逻辑改动**。
- **N4（Rust tamper replay 路径）**：见 §3.1，已补齐并通过。
- **N3（coverage report）**：`docs/rust-migration/gates/m2-coverage-report.json` 与 `181bc4e03` 对比无 diff（未改）；文件字段 `m2Fixtures.count=172 / m2T9Count=165 / schemaGaps=7 / status=COVERAGE_PASS_FULL_T9_INCOMPLETE / fullGateStatus=INCOMPLETE`。独立重跑 `node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/...` → exit 0，`M2 fixtures: 181 (M2-T9 165), consistency=OK, schemaGaps=7`，M2-T9 独立覆盖 `29/7/119/490 (missing 0)`，仍 `INCOMPLETE`；已提交报告 172 为陈旧计数，按作者声明诚实留 PM 同步（无假 full PASS）。
- 原报告 N5~N10（计数下限、对象键序、硬编码时间、稀疏 primitive、行号脆弱点、oracle 接缝说明）不在本次提交改动范围，状态不变。

### 3.3 fixtures / index / 依赖 / 工作树

- `git diff --stat 181bc4e03 890afd82a -- rust/fixtures docs/rust-migration/gates/m2-coverage-report.json` → 空；`git diff --name-status 01679c505 890afd82a -- rust/fixtures` → 空（9 fixture 与子/父索引自原验证目标以来字节未变）。
- 本次提交 5 个文件：`docs/.../backtest-engine.md`（M）、`rust/.../m2_t5_t7_row_fixtures.rs`（M）、`rust/.../lifecycle.rs`（M，注释仅）、`scripts/rust-parity/record-backtest-rows.cjs`（M）、`test/_test_rust_parity_record_backtest_rows.cjs`（A）。
- 无新增依赖/crate：`git diff --name-status 181bc4e03 890afd82a -- '*Cargo.toml' '*Cargo.lock' package.json package-lock.json` → 空。
- 测试期间对 snapshot fixtures 的篡改/修复/全量写入结束后：191 个文件 SHA 与初始基线逐字节一致；`git status --porcelain` 为空（报告提交前已删除临时 `node_modules` 链接与未跟踪 `rust/target` 构建产物）。
- 零 DB / 零外部网络：录制器使用内存 DB 桩 + 注入 FA；cargo 全程 `--offline`；测试与 probe 全在本地临时副本/snapshot 完成。

---

## 4. 发现列表（均为非阻塞 N）

- **N-新1（歧义前缀不 fail-loud）**：用法文档声明 `unique prefixes`，但实现仅 `fixtureId.startsWith(token)` 且不校验匹配数：`--only bt-t7` 静默选中 2 个（exit 0，`wrote 2 fixtures`）、`--only bt-t5` 选中 3 个、`--only b` 选中全部 9 个；`--check --only bt-t7` 输出 `selected 2/9 ...` exit 0。建议匹配数 >1 时 exit 非零并提示候选 id（或明确文档为「前缀可匹配多个」）。当前不造成错误判定或数据损坏（重录字节由 oracle 决定，输出会列出 selected id/数量），故非阻塞。
- **N-新2（子 `index.json` 缺失且有其他 fixture 时 `--only` 生成局部索引）**：目录内有 9 个 fixture 但 `index.json` 被删时，`--only <id>` exit 0 并写只含选中 1 条的 `index.json`（其余 8 个文件变为未索引）；随后 `--check --only` 通过 `selected 1/1`，全量 `--check` 报 `index.json drift`。建议在其他 `bt-*.json` 存在时 fail-loud 或从磁盘重建全部条目。
- **N-新3（损坏索引报错面 + 父索引失败部分写入）**：`HAS_ONLY` 在 check 分支之前无条件 `JSON.parse(existingIndex)`（L865-867），导致子 `index.json` 损坏时 `--only` 与 `--check --only` 均以裸 `SyntaxError` 栈 exit 1（check 分支的 `invalid index.json:` 格式化错误不可达）；父索引缺失/损坏时 `--only` 先写子 fixture/索引再在 `buildOnlyParentText` 读取父索引时抛错 exit 1（部分更新：fixture 已修复、父索引未动）。建议 index/parent 读取均包 try/catch 且在任何写入前先校验父索引。均为 fail-loud（exit 非零），全量写入可修复。
- **N-新4（父索引重复选中条目 `--only` 不修复）**：父索引中选中 id 出现重复条目时，`--check --only` 正确报 `duplicate entry` exit 1；`--only` 仅 `find` 更新第一条，exit 0 后重复仍在，再次 `--check --only` 仍 exit 1。全量写入会去重并恢复规范字节。建议 `--only` 对重复选中条目 fail-loud 或去重（同时可考虑子索引重复条目校验，当前子索引未查重）。
- **N-新5（父索引缺失非末位条目追加尾部后全量 `--check` 失败）**：删除父索引中 `bt-t5-row-buy-debounce-fire-001` 后 `--only` 追加到末尾（exit 0），`--check --only` 通过，但全量 `--check` 因 M2 条目顺序不再按 id 排序而报 `parent fixture-index.json drift`；删除末位条目（`bt-t7-row-stats-multi-token-001`）时追加后全量 `--check` 通过。若约定「缺失即追加」，建议按 id 插入正确位置或在 `--check --only` 指出顺序；当前全量 check 会兜底报错，非静默。
- **N-新6（自动化测试覆盖缺口）**：`test/_test_rust_parity_record_backtest_rows.cjs` 已覆盖 B1/B2、篡改修复、子/父 sha 漂移、缺失 fixture、未知/空参数、多 id/重复/前缀、`--out`、全新目录与全量写入；未覆盖 N-新1~N-新5 所列边缘（歧义前缀、缺失/损坏子索引、缺失/损坏/重复父条目、父缺条目顺序、父失败部分写入）。另测试沙箱依赖仓库根存在 `node_modules`（存在时符号链接），在无依赖安装的裸检出上需先装依赖才能跑（环境前提，非本次提交引入）。建议后续补测。

---

## 5. 复现清单（关键命令）

```bash
# 隔离
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-row-recorder-reverify 890afd82a
cd /private/tmp/qa-row-recorder-reverify
ln -s /Users/nobody1/Desktop/Codes/richer-js/node_modules node_modules   # 测后删除

# 基线 --check / TZ
node scripts/rust-parity/record-backtest-rows.cjs --check
TZ=America/New_York node scripts/rust-parity/record-backtest-rows.cjs --check
TZ=Asia/Shanghai   node scripts/rust-parity/record-backtest-rows.cjs --check

# 原 B1/B2 复现（snapshot 默认目录；测后字节校验/恢复）
node -e 'const fs=require("fs");const p="rust/fixtures/backtest/M2-T5T7-rows/bt-t5-row-buy-force-sell-001.json";const d=JSON.parse(fs.readFileSync(p));d.expected.trades[0].input_amount="9.99";fs.writeFileSync(p,JSON.stringify(d,null,2)+"\n")'
node scripts/rust-parity/record-backtest-rows.cjs --check --only bt-t5-row-buy-force-sell-001   # exit 1 drift
node scripts/rust-parity/record-backtest-rows.cjs --only bt-t5-row-buy-force-sell-001        # exit 0 wrote 1, restored bytes
node scripts/rust-parity/record-backtest-rows.cjs --check --only bt-t5-row-buy-force-sell-001   # exit 0 selected 1/9

# 自动化测试（PASS；副本 tamper A/B/C 均 FAIL）
node test/_test_rust_parity_record_backtest_rows.cjs

# Rust 测试
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-row-recorder-reverify/rust/Cargo.toml -p richer-backtest --test m2_t5_t7_row_fixtures --offline

# 全量检查与 coverage 机检
node scripts/rust-parity/record-backtest-rows.cjs --check
node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/qa-m2-coverage-rerun.json  # 181 (M2-T9 165), INCOMPLETE
```

## 6. 最终裁定

- **B1**（`--only` no-op / 不更新父索引）：**已闭合**。
- **B2**（`--check --only` 假阴性 OK）：**已闭合**。
- **文档 N1/N2/N4 修正**：**与源码/fixture 实际一致**；N3 报告计数仍 172（重跑 181，诚实留 PM，无假 PASS）。
- **核心 fixtures/两处 parity 修复**：本次确认字节/代码未变，沿用原报告 PASS；不在本次重验范围内重复裁定。
- **总体结论**：**PASS（范围限定：录制器 B1/B2 修复、对应测试与文档/注释修正）**；附 6 项非阻塞 N 发现。**不构成完整 M2 Gate，也不代表 full M2-T9 完成。**
