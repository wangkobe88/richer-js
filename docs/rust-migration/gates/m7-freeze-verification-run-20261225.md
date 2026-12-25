# M7 冻结前验证清单实跑记录（2026-12-25）

> **性质：本地零外网 / 零 DB / 零真实 key / 未访问 182 的实跑证据记录。不构成 Gate 7 或任何 Gate 的审批/完成，不改变任何 Gate 状态（当前仅 Gate 0 已审批 2026-12-24；M1–M6 待用户审批；M7 未开始）。**
> 事实基线：本地 `main` = `2c07483c122177951b7c79965030296cae5c70e1`（`docs(rust-migration): QA M2 multi-window runs PASS (scope-limited; 3 windows evidence audit; B=0 N1-N7)`，2026-12-25T13:41:54+08:00）。
> 对照文件：`gates/m7-active-surface-freeze-checklist.md`、`gates/m7-final-runbook.md`（两者基线 `c523dc32f`，本报告不改其历史实录；checklist 顶部仅加一行指向本报告）。
> 隔离工作树：`git -C /Users/nobody1/Codes/richer-js worktree add -b feat/m7-freeze-verification-run /private/tmp/rm-m7-verify main`（分支 `feat/m7-freeze-verification-run`；未改 main、未 push、未触碰 Desktop 仓库）。
> 环境：macOS Darwin 24.1.0 arm64（8 核 / 8 GB）；Node `v23.4.0`；`rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)`；`CARGO_TARGET_DIR=/private/tmp/rm-m7-verify-target`（测后已删）。
> 环境前提（仅本地验证借用，测后已清理；冻结执行环境需完整 `node_modules`）：
> - 仓库无 `node_modules`；本轮临时 `ln -s /private/tmp/qa-m2-t9-cov/node_modules node_modules`（含 `dotenv/decimal.js/express/ws/axios/@supabase/supabase-js/ethers` 等），测后删除符号链接。
> - `config/strategy-packs/trading-standard-v1.json` 为主树未跟踪文件（不在 git），本轮只读复制进 worktree 供 cargo 测试 `tools_cli7::strategy_cli_js_oracle_parity` 使用，测后删除。
> - 未执行任何 182 操作、任何真实外网/DB/key、任何 Jev 调用、任何回测/实验；未修改代码/测试/fixtures/spec/QA 报告原文/ledger/divergence；`git diff` 为空。

---

## 0. 结论摘要

- **Rust workspace 全量测试（--no-fail-fast 重跑）通过**：**236 result lines（225 Running targets + 11 Doc-tests）/ 2048 passed / 0 failed / 3 ignored**，exit 0。
- **首次 `cargo test --workspace --offline` 遇到 1 个可复现的环境 flake**（`richer-backtest` `m2_perf_round2_write_http.rs::prod_replay_sink_flush_issues_concurrent_post_and_patch_requests`，PATCH 请求计数 9≠10），非逻辑/P 生产缺陷；已定位根因（**macOS accepted socket 从 nonblocking listener 继承 O_NONBLOCK，测试本地 `MultiServer` 未 `set_nonblocking(false)`**；生产 `richer-web/src/server.rs` 已显式设置）；该文件单跑抽样 **110 次 10 失败（约 9%）**，全量重跑与 5/5 初检通过。如实记录，见 §1.2 / §4。
- **`RUSTFLAGS="-D warnings" cargo check --workspace --tests --offline`**：exit 0，**0 warning / 0 error**（11 crates，21.46s）。
- **覆盖/一致性脚本**：M2 coverage（187 fixtures，29/7/119/490 diff=0，`INCOMPLETE`，仓库 `m2-coverage-report.json` 仍 stale 172/165）、M5 coverage（207/diff=0，与仓库报告字节一致）、tools specSha（766 条，`9cbed7d5…`）、compare/compare_backtest(26)/multiwindow_plan、record-backtest*(165/9/4/2)、record-m5-engine-fixtures(207)、record-web-fixtures(w1–w8)、record-m3-tools-*(5 项) 等通过；独立全量 fixture-index 766 条 / parent 187 条 sha 校验 0 错配。**2 项 recorder `--check` 因已知 specSha 漂移失败**：`record-m3-point-type-fixtures --check`（17 文件 MISMATCH，内容仅 `specSha256`/`fixtureSha256` 差异：fixture `ba4dd47b…` vs 当前 spec `daa2b6f4…`）、`record-m4-external-fixtures --check`（import 期硬断言：fixture 期望 `c8e653cd…` vs 当前 spec `5abddf55…`）。`record-m4-collector-fixtures --self-check` 通过，但重新生成与仓库差异仅 `specSha256`（`3a16e2b3…` vs 当前 `33e6d442…`）。
- **前端纯 Node stub**：`node --check` 9/9 OK；five-layer **62/0**；sell-gate **54 通过 / 4 既有过期断言失败**（R1/R2/S10/S14d，与 `qa-m6-real-dom-smoke-verification.md` 一致，非本次引入）。
- **仍待项**：M2 剩余 10/13 多窗目标（金狗模板未建）、exact=0/性能 1.91× 用户裁定、M3 真实 `--commit` 写库/Jev 入口、M4/M5 生产影子与 live canary（按本轮任务说明已获用户批准、进行中/待结果；仓内文档截至 `2c07483c1` 尚无结果报告）、M6 真实 DB/AVE 与真实数据集 DOM、M7 部署/回滚演练、JS 冻结 tag/入口退役、Gate 1–6/7 用户审批等（见 §5/§6）。
- **新发现/文档漂移**：r8 台账（`f0a46d0c1`/`36b07f3be` 基线）早于 `2c07483c1` 的 `qa-m2-multiwindow-runs-verification.md`（QA PASS 范围限定审计），ledger/README/test-matrix 仍记多窗 3/13 为 unQA、QA 报告计数 131（磁盘现 132 份 `qa-*.md`）；checklist/runbook 基线仍写 `c523dc32f`。

---

## 1. Rust workspace（本地零外网/零 DB；带上述 pack 快照前提）

### 1.1 首次全量运行（无 `--no-fail-fast`）

```bash
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/rm-m7-verify-target \
  cargo test --manifest-path rust/Cargo.toml --workspace --offline
```

- 结果：**exit 101（中止于 `richer-backtest`）**。中止前已产出 **38 个 `test result` 行：229 passed / 1 failed / 2 ignored**（后续 crate 未执行）。
- 唯一失败：
  ```
  Running tests/m2_perf_round2_write_http.rs
  test prod_replay_sink_flush_issues_concurrent_post_and_patch_requests ... FAILED
  panicked at crates/richer-backtest/tests/m2_perf_round2_write_http.rs:254:5:
  assertion `left == right` failed
    left: 9
   right: 10
  ```
  （第 254 行：`count("PATCH", "/rest/v1/strategy_signals") == 10`）。当时机器 load average 约 3–5，另有会话/浏览器进程。
- 单独重跑（5 次）：`cargo test -p richer-backtest --test m2_perf_round2_write_http --offline` → **5/5 通过（每次 2 passed）**。

### 1.2 Flake 复核与根因定位（见 §4 详述）

- 该测试文件单跑抽样合计 **110 次：10 次失败（约 9%）、100 次通过**（含首次 5/5、20 次 4 败、15 次 0 败、30 次 `--nocapture` 5 败、40 次带临时调试输出 1 败）。失败全部落在该文件两个测试：`prod_replay_sink_flush_issues_concurrent_post_and_patch_requests`（多数）与 `prod_tpa_profile_chunks_fetch_concurrently_in_input_order`（1 次）。
- 临时调试输出（已恢复测试文件，`git diff` 为空）捕获到失败时的请求列表：期望的 `PATCH /rest/v1/strategy_signals?id=eq.s4` 被 `GET /` 取代，总请求数仍为 16；`GET /` 是 `handle_conn` 对「空读取」的默认值（`method="GET"`、`path="/"`）。
- 根因：`MultiServer::start` 把 listener 设为 `set_nonblocking(true)`（`m2_perf_round2_write_http.rs:50`），但 `handle_conn` 未对 accepted stream 调 `set_nonblocking(false)`；**macOS 上 accepted socket 继承 O_NONBLOCK**（本机 Python loopback 实测：nonblocking listener accept 后的 socket `recv` 立刻抛 `BlockingIOError`/errno 35）。因此 handler 的首个 `stream.read` 可能在客户端数据到达前返回 `WouldBlock` → `Err(_) => break` → 空请求 → 默认 `GET /` 并回 200；客户端 curl 收到 200 视为成功 → 仅请求计数少 1。与 `qa-m2-tpa-active-e2e-verification.md` N-7 记载的同文件 `curl 传输中断（exit 56）` 环境 flake 同源（handler 提前关闭导致另一个方向失败）。
- **非生产代码问题**：生产 `rust/crates/richer-web/src/server.rs:56` 在 accept 后显式 `let _ = stream.set_nonblocking(false);`（并设读写超时）；该缺陷只在测试本地 `MultiServer`。顺带观察：`rust/crates/richer-supabase/tests/curl_transport.rs` 与 `rust/crates/richer-web/tests/w_e2e_binary.rs` 的 loopback 测试 server 也未调 `set_nonblocking(false)`（本轮未观测到失败，建议一并加固）。
- 修复建议（留待后续任务，本轮不改测试）：`handle_conn` 开头加 `let _ = stream.set_nonblocking(false);`（或 accept 后立即设置）。

### 1.3 全量重跑（`--no-fail-fast`，同一构建缓存）

```bash
CARGO_TARGET_DIR=/private/tmp/rm-m7-verify-target \
  cargo test --manifest-path rust/Cargo.toml --workspace --offline --no-fail-fast
```

- **exit 0**；**236 result lines = 225 Running targets + 11 Doc-tests**；
- **2048 passed / 0 failed / 3 ignored**（ignored：`bench_engine_load_rows`、`bench_gzip_stream_memory_shape`、`dump_fuzz_samples`，为设计性 bench/采样忽略）。
- 对照：prep 基线（`648e7c56b`）1956/0/3；`3241ed735` QA 实测 2028/0/3；本轮 `2c07483c1` 2048/0/3（+20，含后合并新测试）。

### 1.4 警告检查

```bash
CARGO_TARGET_DIR=/private/tmp/rm-m7-verify-target \
RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --workspace --tests --offline
```

- **exit 0**；`Finished dev profile ... in 21.46s`；**0 warning / 0 error**；11 crates 全部检查（richer-core/fa/strategy/supabase/collector/config/analysis/engine/backtest/cli/web，含 tests）。

### 1.5 工作树卫生

- 测试后 `git status --short`：仅我们的临时 `?? config/strategy-packs/` 与 `?? node_modules`（均在收尾删除）；无任何已跟踪文件改动（`git diff --stat` 空）。
- 临时测试文件调试补丁已恢复（与备份逐字节一致）；未修改任何源码/测试/fixtures。

---

## 2. 覆盖/一致性脚本（零外部依赖，除注明 NODE_PATH/node_modules 借用）

| # | 命令 | 退出 | 关键输出/结果 |
|---|---|---:|---|
| 1 | `node scripts/rust-parity/check-m2-coverage.cjs --report /private/tmp/rm-m7-verify-m2cov.json` | 0 | registry cross-check OK（29/7/119/490）；fixtures **187**（M2-T9 165），consistency=OK，schemaGaps=7；M2-T9 / all-M2 / indirect / union 覆盖差集全为 0；**`COVERAGE PASS ... FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)`**；报告 `status=COVERAGE_PASS_FULL_T9_INCOMPLETE`, `pass=true`, `complete=false`, `fullGateComplete=false`。⚠ 仓库 `docs/rust-migration/gates/m2-coverage-report.json` **仍为 count=172（m2T9Count=165）**，与 parent index 187 不一致（X-03 仍 OPEN）。 |
| 2 | `node scripts/rust-parity/check-m5-coverage.cjs --report /private/tmp/rm-m7-verify-m5cov.json` | 0 | registry OK（29/7/119/490）；engine fixtures **207** indexed，consistency=OK；`PASS: coverage diff=0 (pointTypes 29/29, sellPointTypes 7/7, gateArms 119/119, factorKeys 490/490)`；生成报告与仓库 `m5-coverage-report.json` **字节一致**。 |
| 3 | `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` | 0 | `OK --check：24 tools fixtures + index + fixture-index 全量 766 条目 sha256/bytes 与磁盘一致（spec sha256=9cbed7d5e45fa577ad89d2c2b3ca7a3f791e76528f9a26e94261dfe5551da22e）`。 |
| 4 | `node test/_test_rust_parity_compare.cjs` | 0 | `PASS _test_rust_parity_compare`。 |
| 5 | `node test/_test_rust_parity_compare_backtest.cjs` | 0 | `PASS _test_rust_parity_compare_backtest (26 checks)`。 |
| 6 | `node test/_test_rust_parity_multiwindow_plan.cjs` | 0 | `PASS _test_rust_parity_multiwindow_plan`。 |
| 7 | `node scripts/rust-parity/record-backtest.cjs --check` | 0 | `OK: 165 generated fixtures, index byte-identical (index 165)`（附 node_modules 借用）。 |
| 8 | `node scripts/rust-parity/record-backtest-rows.cjs --check` | 0 | `OK: 9 fixtures, index byte-identical`。 |
| 9 | `node scripts/rust-parity/record-backtest-idscript.cjs --check` | 0 | `OK: 4 fixtures, index byte-identical`。 |
| 10 | `node scripts/rust-parity/record-backtest-gate-replay.cjs --check` | 0 | `OK: 2 fixtures, index byte-identical`。 |
| 11 | `node test/_test_rust_parity_record_backtest_rows.cjs` | 0 | `PASS _test_rust_parity_record_backtest_rows`。 |
| 12 | `node scripts/rust-parity/record-m5-engine-fixtures.cjs --check` | 0 | `OK: 200 generated + 7 gate0 fixtures, index/coverage byte-identical (index 207)`（本轮已具备 `decimal.js`，消除 prep 环境前提）。 |
| 13 | `node scripts/rust-parity/record-web-fixtures.cjs --check --slice all` | 0 | **w1–w8 全 OK**（8 个 JSON 行 `{"ok":true,"check":true}`；51 文件 / 2294 cases，含 w1 health/api/static、w2 CRUD、w3 strategy library、w4 case routes/service、w5-w8）。 |
| 14 | `node scripts/rust-parity/record-m3-tools-fixtures.cjs --check` | 0 | `OK --check：6 op fixtures + 6 CLI cases + index 字节一致（535 ops / 535 expectIds / 24 files）`。 |
| 15 | `node scripts/rust-parity/record-m3-tools-cli-fixtures.cjs --check` | 0 | `OK --check：golden_dog_cli.json 字节一致（6 cases）`（isolated copy cross-path 亦 OK）。 |
| 16 | `node scripts/rust-parity/record-m3-tools-daily-fixtures.cjs --check` | 0 | `OK --check：copy_scan_pure.json(16 ops) + scan_copy_trade_clusters_cli.json(15) + build_sybil_clusters_cli.json(10) + build_machine_wallets_roster_cli.json(7) 字节一致`。 |
| 17 | `node scripts/rust-parity/record-m3-tools-case-sync-fixtures.cjs --check` | 0 | `OK --check：case_collection_sync_cli.json 字节一致（18 cases）`。 |
| 18 | `node scripts/rust-parity/record-m3-buy-point-fixtures.cjs --check` | 0 | 自检通过：`666 expectIds 全部重放一致 + 字节不变 + 无路径泄漏`。 |
| 19 | `node scripts/rust-parity/record-m3-factor-checks-fixtures.cjs --check` | 0 | `OK --check：11 files + index 字节一致（1947 ops / 1947 expectIds / 22021476 bytes）`。 |
| 20 | `node scripts/rust-parity/record-m3-wallet-fixtures.cjs --check` | 0 | `OK: rust/fixtures/analysis/wallet-profile-scoring.json`。 |
| 21 | `node scripts/rust-parity/record-fa-t4h-fixtures.cjs --check` | 0 | 15 fixtures / 1025 ops / 739 expectIds（checksum 一致）。 |
| 22 | `node scripts/rust-parity/record-fa-t4i-fixtures.cjs --check` | 0 | 12 fixtures / 1641 ops / 425 expectIds（checksum 一致）。 |
| 23 | `node scripts/rust-parity/record-m3-point-type-fixtures.cjs --check` | **1** | **17 文件 MISMATCH**（16 fixtures + index）。内存重算对比：**仅 `specSha256`/`fixtureSha256` 不同**（fixtures 记录 spec `ba4dd47b…`，当前 `docs/rust-migration/specs/richer-analysis/point-type-routing.md` = `daa2b6f4…`）；语义内容一致。属已知 X-04 specSha 漂移；未写任何文件。 |
| 24 | `TZ=UTC node scripts/rust-parity/record-m4-external-fixtures.cjs --check` | **1** | import 期硬断言：`Error: spec sha256 不是已核对版本：5abddf55…（期望 c8e653cd…）`（fixture r4 记录 vs 当前 external-market spec r10 `5abddf55…`，X-04）。 |
| 25 | `TZ=UTC node scripts/rust-parity/record-m4-collector-fixtures.cjs --out /private/tmp/rm-m7-verify-m4col --self-check` | 0 | 输出 16 文件 + index；`自检通过：全部 replay 一致 + 字节不变 + 元数据/无路径泄漏`；与仓库 `collector-core/` 逐文件比较：**16 文件仅 `specSha256`（及 index 对应 file sha）不同**（fixture 记录 `3a16e2b3…` vs 当前 spec `33e6d442…`），语义与 sourceSha 相同。 |
| 26 | `node scripts/rust-parity/record-core-fixtures.cjs`（无 `--check` 选项；按确定性重录执行） | 0 | 输出 8 文件 331 cases；重录后 `git diff` 为空（字节与仓库一致）。 |
| 27 | `node scripts/rust-parity/record-m2-tpa-active-oracle.cjs`（无 `--check` 选项） | 0 | 重录后仓库文件 sha256 仍 `a47b00c2…`（`git status` 干净）。 |
| 28 | 独立 fixture-index 校验（inline Node，零写入） | 0 | `docs/rust-migration/fixture-index.json` smallFixtures **766** 条：missing 0 / extra 0 / badSha 0 / dup 0；parent `rust/fixtures/backtest/fixture-index.json` **187** 条：bad 0 / missing 0；磁盘 `rust/fixtures/**` 文件 **783**（14 个 `index.json` meta）。 |
| 29 | `node scripts/rust-parity/extract-matrix.cjs`（只读对比尝试） | 0 | 输出 `pointtype-arm-matrix`（29 PT / 7 SPT / 119 arms / 490 keys）与 `route-matrix`（204 routes）：与仓库差异仅 `generatedAt`/`baselineCommit`，语义一致；**但 `test-matrix.json` 为 M0 旧生成器，会覆盖 r8 的 `qaReportsIndex`/`progress` 等字段（-1041 行）** → 已 `git checkout --` 恢复；该脚本目前不是安全的只读对比工具。 |
| 30 | `node test/_test_live_prefilter_parity.cjs` | 0 | `结果: 24 通过, 0 失败`。 |
| 31 | 注册表版本探针 | 0 | `PT=PT333 FP=FP183 SPT=SPT8`。 |

---

## 3. 前端 / 真实 DOM 冒烟可跑项

| 项 | 命令 | 结果 |
|---|---|---|
| 语法检查 | `node --check` × 9（`scripts/lib/rust-web-dom-fixture.cjs`、`tmp-famous-group-tooltip-realdom.cjs`、`tmp-signals-leg-lookup-realdom.cjs`、`tmp-signals-rust-fake-smoke.cjs`、`tmp-signals-rust-leg-lookup-fixture.cjs`、`tmp-signals-five-layer-smoke.cjs`、`tmp-signals-sell-gate-smoke.cjs`、`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`） | **9/9 OK** |
| 纯 Node stub：门链五层 | `node scripts/tmp-signals-five-layer-smoke.cjs` | **62 通过 / 0 失败**（exit 0） |
| 纯 Node stub：卖信号链路三层 | `node scripts/tmp-signals-sell-gate-smoke.cjs` | **54 通过 / 4 失败**（exit 1）；失败项：`R1`（SPT7 七档/七门旧断言）、`R2`（loader 注册表）、`S10`（SPT1 旧类型行）、`S14d`（地板市值·下跌止损F 旧腿位 `sell_8_1`）。均为既有过期断言（SPT8/T440 后未更新脚本），与 `qa-m6-real-dom-smoke-verification.md` 记载一致，非本次改动引入。 |
| 真实 Chrome DOM 冒烟脚本（famous 14/14、signals fake 8/8、leg-lookup 6/6） | 未重跑 Chrome/CDP（按任务说明 costly/time，未必要） | 脚本在位、`node --check` 通过；历史 QA PASS（`qa-m6-real-dom-smoke-verification.md`：`951aca0e5`/`0c2c85fa7`，范围限定；真实数据集三支 signals 脚本仍未跑）。 |

---

## 4. 本轮新失败/环境问题汇总（如实）

1. **`m2_perf_round2_write_http.rs` 既有测试在 macOS 上不稳定（测试本地 server 缺陷，非生产代码）**
   - 现象：首次全量 1 次失败；单跑抽样 110 次中 10 次失败（~9%）：`prod_replay_sink_flush_issues_concurrent_post_and_patch_requests` 第 254 行 PATCH signals 计数 8/9≠10 或第 255 行 token PATCH 1≠2；`prod_tpa_profile_chunks_fetch_concurrently_in_input_order` 1 次失败。
   - 根因（已实证）：macOS accepted socket 继承非阻塞标志；`MultiServer`（`rust/crates/richer-backtest/tests/m2_perf_round2_write_http.rs:50/109`）未 `set_nonblocking(false)` → 空读取被记为 `GET /` 并返回 200，导致对应 PATCH 缺失。生产 `richer-web/src/server.rs:56` 已正确设置；同型测试 server 缺失还见于 `richer-supabase/tests/curl_transport.rs`、`richer-web/tests/w_e2e_binary.rs`（本轮未触发失败）。
   - 处置：本轮未改测试（任务约束）；后续应补 `stream.set_nonblocking(false)` 或于 Linux 182 复跑验证；在此之前全量统计以 `--no-fail-fast` 结果（2048/0/3）为准，并如实记录首次 flake。
2. **specSha 漂移使 2 个 recorder `--check` 不可作为通过项**：
   - point-type fixtures：17 文件 MISMATCH，仅 `specSha256`/`fixtureSha256` 差异（`ba4dd47b…` vs `daa2b6f4…`），语义一致（X-04）。
   - external-market fixtures：`--check` 在 import 即抛错（fixture 期望 `c8e653cd…` vs spec r10 `5abddf55…`，X-04）。
   - collector-core：重录与仓库仅 `specSha256` 差异（`3a16e2b3…` vs `33e6d442…`），自检通过但字节不一致（X-04）。
   - tools fixtures：已闭合（`9cbed7d5…`、766 条）。
3. **`m2-coverage-report.json` 仓库文件 stale**：172/165（旧 gaps 文本含已交付 idScript 项）vs fresh 187；fresh 仍 INCOMPLETE（gaps 5）。
4. **`extract-matrix.cjs` 非只读脚本**：会重写 `test-matrix.json`（M0 骨架）并丢失 r8 台账字段；本轮已恢复，不建议冻结前无准备地运行。
5. **r8 台账滞后于 main `2c07483c1`**：`ff691feb5`/`2c07483c1` 新增 `qa-m2-multiwindow-runs-verification.md`（多窗 3 窗 QA PASS 范围限定审计），但 README/ledger/test-matrix 仍停留在 r8（`36b07f3be`；多窗 3/13 记 unQA、QA 报告 131 份；磁盘现 132 份 `qa-*.md`）。下轮 PM sync 需纳入。
6. **环境前提**：仓库无 `node_modules`（借用 `/private/tmp/qa-m2-t9-cov/node_modules` 并在测后清理）；`config/strategy-packs/trading-standard-v1.json` 为 untracked，cargo 全量测试依赖该快照（本轮临时复制后删除）。
7. **主树 debug 二进制**：`/Users/nobody1/Codes/richer-js/rust/target/debug/richer-cli`（13:34 构建）`status` 仍 `migrationStage="M3-real-transport-write"`、usage 列 `collector`/`web`；仅作观察，本轮未用作证据；本轮自建 target 已删除。
8. **历史 open 项复核确认**（与 checklist/runbook 一致，未变）：
   - `a0e2144d` 仍非 main 祖先（`git merge-base --is-ancestor a0e2144d main` rc=1）；
   - `active-surface.md` §2 行 45 仍写「叙事观察信号 … 不迁」，与 `ObservationSignalService` 在范围内（默认关）冲突；
   - `richer-cli` usage/status 列 `collector`/`web` 但 `run_cli` 未分派（源码确认无匹配臂，`rust/crates/richer-cli/src/lib.rs`；`status` 仍 `M3-real-transport-write`）；
   - gates 目录：md **159**（含本报告）/ `qa-*.md` **132** / json **13**；0 字节 md **17**（其中 `qa-*.md` **16** 份 recovery snapshot 残留）；
   - `divergence.json` 56 条（54 accepted-lead + 2 closed-lead，无 pending）；
   - 无 JS 冻结 tag（仅有 `rust-migration-base-20261224`）；
   - `case-sync --list` 并非零写（sweep PATCH，历史 S1 结论保留）；
   - 生产/默认注册表 29 类型仍 0 个 `tpaCheck:'active'`。

---

## 5. 与 `m7-active-surface-freeze-checklist.md` 逐项对照（本轮实测 @ `2c07483c1`）

### 5.1 本轮已跑/通过

- **Cargo**：全量测试重跑 **236 result lines（225 Running + 11 Doc-tests）/ 2048 passed / 0 failed / 3 ignored**（`--no-fail-fast`）；`-D warnings` check **0 warning/0 error**；见 §1。
- **覆盖/一致性**：§2 表 #1–#22、#25–#28、#30–#31 全部通过（含原 checklist 标「待跑」的 `record-web-fixtures --check --slice all`、`record-m3-tools-*`、`record-m4-collector --self-check`、`record-m5-engine-fixtures --check`（补齐环境）、`record-fa-t4h/i`、`_test_live_prefilter_parity`）。
- **`record-backtest* --check`（165/9/4/2）与 `_test_rust_parity_record_backtest_rows`**：通过。
- **`sync-m3-tools-specsha --check`**：766 条 / spec `9cbed7d5…` 通过；独立全量 fixture-index sha 校验 0 错配。
- **前端纯 stub**：five-layer 62/0；sell-gate 54/4（4 项既有过期）；`node --check` 9/9。
- **§6 零依赖 grep（runbook §4.2）**：命令 1 命中逐条分类为「Gate0 注释/常量/模板、web 静态页 `/news-monitor` 路由文案、测试/注释、参数注释」，未发现叙事/Jev/OPB/legacy preBuy/GMGN 服务/新闻监控的生产实现；命令 2 Gate0 常量（`GATE0_JEV_MODULES`、`DEFAULT_OFF_SERVICES`、`collect_e5..e8_violations`、`GATE0_LEG_FIELDS`）在位；命令 3 FA 叙事四键默认投影（`narrativeRating/Rounds/RetryDue/Category`）在位。
- **§4.2 命令 4 对应 Gate0 fixtures**：由全量测试与 M5/M2 覆盖门（29/7/119/490）覆盖通过（`m5_t9_coverage` 等测试在 2048 passed 内）。

### 5.2 本轮实测失败/非通过（详见 §4）

- `record-m3-point-type-fixtures --check`（17 文件 specSha 漂移）；`record-m4-external-fixtures --check`（specSha 断言）；`record-m4-collector-fixtures` 仅 specSha 差异；`m2-coverage-report.json` stale 172；`extract-matrix.cjs` 会覆盖 test-matrix（已恢复）；`m2_perf_round2_write_http.rs` 测试 flake（9% 左右，根因见 §4）。

### 5.3 仍待跑 / 必须项（未在本轮执行，需 Gate 7 前完成或用户裁定）

1. **M2**：
   - 多窗 13 目标中**剩余 10 个未跑**：`w3`、`latest-w0..latest-w4`、`golden-dog-68`、`golden-dog-big`、`smoke-30m-b`（金狗需先建 case 模板基底）；`gate2Complete=false`；已交付 3 窗（smoke-30m-a/w1/w2）现有 `qa-m2-multiwindow-runs-verification.md`（`2c07483c1`，范围限定审计 PASS；9 实验行保留）。
   - **exact=0**（Clock/IdGenerator 注入）未达成（exact 差异全为 volatile UUID/墙钟/observation）→ 需实现或用户裁定接受诊断口径（M2-04）。
   - **性能**：perf3 单窗 126.884s≈1.91× JS（frozen 装载 10.7s），多窗 frozen 2.34–2.54×（flush 同步占 ~36%、FA process_tick、gate snapshot、LTO 等残余）→ 需用户裁定/收口（M2-05）。
   - 真实 M1-T4 FA + M3 门 + M5 共享模块的非 stub 端到端（M2-02）；多窗 prep/QA 残余 N（N5/N6/N10/N11 等）留档。
2. **M3**：真实 182 PostgREST `--commit` 写库（clone/strategy/exp-cleanup/btc create 等，受"用户裁定才删实验行"红线约束）、`.single()`、`case-sync` 同步路径（注意 `--list` 有 sweep PATCH）、GMGN `--commit`/`--fetch-miss`/真实错误路径（401/403/429/网络）；`cheat-regression`/`buy-point run` 真调 Jev 入口 exit 3 的设计留档/用户裁定（M3-01/02）；残余 N 列表。
3. **M4/M5**：真实引擎 + 真实 DB + 真实 ANKR WSS 的影子对拍（collector/sender resolver/两阶段 defer wallet/down guard/stop 顺序/事件 writer 不丢行；外盘 watcher 真实宿主 pump 与 25% 回撤接管）；真实 live canary（0.001 BNB 最小闭环、独立实验+独立钱包、买/卖/实收/对账/重启恢复/失败路径/毕业处理与 SIGINT/SIGTERM 演练）；**按本轮任务说明 shadow/canary 已获用户批准、进行中/待结果（不在本轮范围）；仓内文档截至 `2c07483c1` 尚无结果报告，待归档**。其余：`OQ-M5-16` OPEN、`eng-*` 未录族、typed tx 不在范围、M5 live TPA tick 缓冲按用户 2026-12-25 裁定不扩展、`a0e2144d` 锚（X-05/M5-04）需 Lead/QA 裁定或基于 main 重验。
4. **M6**：真实 Supabase/PostgREST、AVE/GMGN/apidance 只读 E2E（本地 loopback 起 `richer-web --host 127.0.0.1`，绝不 182）；真实数据集三支 signals DOM 脚本（window-ticks / trade-focus / 真实策略包 leg-lookup）；写操作（建虚拟实验、策略库校验、case collection）真实 DB 验证；干净 CI/CDN 缓存前提；DOM QA N-1..N-9 断言强度/盲区留档。
5. **M7 收尾**：
   - 182 部署/回滚演练（runbook §2.7 清单；非 live/独立 canary；含单次 SIGINT/SIGTERM、第二信号强退/SIGKILL、锁自愈、切回 JS）；
   - 182 只读预检脚本（runbook 附录 A 仍为草案，未在 182 执行）；
   - JS 冻结 tag/归档（建议 `js-freeze-oracle-<日期>`，用户定名；记录 package-lock/rosters/策略包版本/JS 测试基线）、入口退役/重定向方案获批（当前只列计划，不改 JS/Rust 代码）；
   - 最终性能报告（汇总 perf2/perf3/多窗 + 用户口径决策）；
   - **Gate 1–6 用户审批 + Gate 7 用户审批**（当前仅 Gate 0 approved；M1–M6 待批）。
6. **历史 non-blocking/留档**：各 QA 报告 N 项；16 份 0 字节 `qa-*.md` + `M0-report.md`（共 17 个 0 字节）；其余 specSha 漂移（point-type fixtures `ba4dd47b` vs `daa2b6f4`、collector-core `3a16e2b3` vs `33e6d442`、external-market `c8e653cd` vs `5abddf55`、backtest index `663febc2` vs 当前、web fixtures `825636e7` vs 当前、engine fixture `ec0bb51e` vs 当前等 — 部分仅文档记录，本轮未逐项重哈希）；`m2-coverage-report.json` stale；`active-surface.md` §2 冲突；`collector`/`web` 未分派；`status.migrationStage`/`engine.rs` 注释滞后；主树 debug 二进制；r8 文档未含 `2c07483c1` 新 QA 报告（132 QA 份）与多窗 9 实验行 QA 状态更新。

---

## 6. 结论

- **本地验证（零外网/零 DB/零 key）实质全绿**：Rust 全量测试 `--no-fail-fast` **2048 passed / 0 failed / 3 ignored**（236 result lines），`-D warnings` **0 warning/0 error**；覆盖/一致性/对拍/录制器检查（除已知 specSha 漂移 2 项与 stale 报告）全部通过；前端纯 Node stub five-layer 62/0、sell-gate 54/4（既有过期）；源码/fixtures/测试零改动。
- **需如实留档的非绿项**：① `m2_perf_round2_write_http.rs` 测试在 macOS 上有约 9% flake（测试本地 server 未 `set_nonblocking(false)` 的 macOS inherited-O_NONBLOCK 缺陷；生产 `richer-web` 已正确处理；建议后续补一行测试修复并复验）；② point-type / external-market / collector-core fixture 的 specSha 漂移（X-04）需重录或用户裁定；③ `m2-coverage-report.json` 172 vs 187 stale。
- **不构成 Gate 7 完成，不改变任何 Gate 状态**；§5.3 所列 M2/M3/M4/M5/M6/M7 待跑项与 Gate 1–6/7 审批均仍须按 `m7-final-runbook.md` §3 完成/裁定后方可推进。
- 本轮产物仅本报告 + checklist 顶部一行指向注记（提交在分支 `feat/m7-freeze-verification-run`；未 push、未改 main）。
