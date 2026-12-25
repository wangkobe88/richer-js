# M7 活跃面冻结前验证清单（草案）

> **2026-12-25 冻结前验证实跑注记**：本轮实跑记录见 [`gates/m7-freeze-verification-run-20261225.md`](m7-freeze-verification-run-20261225.md)（`main = 2c07483c1`；cargo/checks/frontend smoke 与实际环境前提）。本文件 §1/§1.1 为 prep@`648e7c56b` / refresh@`c523dc32f` 历史实录，原文保持不变。
> **状态：草案（Prep only，2026-12-25；文档刷新至 `main` = `c523dc32f`）**。用于 M7 “JS 冻结 / Rust 接管”前的验证执行与留档；**本文件不改变任何 Gate 状态**（Gate 0 已审批 2026-12-24；M1–M6 待用户审批；M7 未开始）。
> 事实基线：`main` = `c523dc32f`（`docs(rust-migration): M4 182 external watcher real read-only smoke success ...`；此前含 `ae06a290d` TPA QA N-1..N-3、`74695aead` M2 perf round3 合并、`419b12722` M4 外盘 watcher QA）。prep 原基线 `648e7c56b`/`82bee2260` 保留为历史记录；**§1 是 prep 时（648e7c56b）实跑实录，后续 QA 事实以 §1.1 与各 QA 报告为准**。配套：`gates/m7-final-runbook.md`。
> 生成环境：macOS Darwin 24.1.0 arm64；Node `v23.4.0`；`rustc/cargo 1.100.1`；prep 隔离 worktree `/private/tmp/rm-m7-prep`（`docs/m7-final-prep` 分支，基于 `648e7c56b`）；`CARGO_TARGET_DIR=/private/tmp/rm-m7-target`；文档刷新 worktree `/private/tmp/rm-m7-refresh`（`docs/m7-refresh-docfix` 分支，基于 `c523dc32f`）；**零 DB / 零真实外网 / 零真实 key / 零实验 / 未访问 182**。

状态标签：

| 标签 | 含义 |
|---|---|
| **本轮·通过** | 在本任务中实际执行且通过（命令见 §1/§8） |
| **本轮·失败（环境前提）** | 本轮执行但因缺 `node_modules` 等前提失败，非逻辑失败；记录原因 |
| **历史 QA·通过（范围限定）** | 引用 `gates/qa-*.md` 已执行结论，本任务**未重跑**；冻结前仍建议在发布树重跑 |
| **待跑** | 本轮未执行；冻结前必须跑（或按 Gate 裁定留档） |
| **不适用 / 留档** | 明确不在本次验证范围或仅记录 |

---

## 1. prep 阶段本地只读验证实录（实际执行 @ 648e7c56b，2026-12-25）

> 下列状态为 prep 时点记录（保留历史）；其中 #9 coverage 仍 stale、#10 specSha 已被 `d5ee16c9d` 再次同步（见 §1.1），#6 debug 二进制仍过期。

| # | 命令（worktree 根执行） | 状态 | 结果摘要 |
|---|---|---|---|
| 1 | `CARGO_TARGET_DIR=/private/tmp/rm-m7-target cargo build --manifest-path rust/Cargo.toml --offline -p richer-cli --bin richer-cli -p richer-web --bin richer-web`；另 `-p richer-collector --bin backfill-token-creates` | **本轮·通过** | exit 0；`richer-cli`（42,613,432 B）与 `richer-web`（11,064,344 B）16.62s；`backfill-token-creates`（3,089,608 B，0.05s 增量/已由 workspace 构建产出） |
| 2 | `/private/tmp/rm-m7-target/debug/richer-cli status` | **本轮·通过** | JSON `migrationStage="M3-real-transport-write"`（注意：该字段落后于 M5/M6 切片，见 runbook §6） |
| 3 | `/private/tmp/rm-m7-target/debug/richer-cli --help` / `engine --help` / `start-experiment --help` | **本轮·通过** | 列全部子命令；usage 含 `collector`/`web`（但未分派）；`start-experiment` 为 engine 别名 |
| 4 | `richer-cli collector` / `richer-cli web` | **本轮·通过（确认缺口）** | 均输出 `未知子命令`，exit 2（usage 列出但 `run_cli` 未分派） |
| 5 | `/private/tmp/rm-m7-target/debug/richer-web --help` | **本轮·通过** | 用法 `--env-file/--repo-root/--host`；默认 `127.0.0.1`、`WEB_PORT` 缺省 3000 |
| 6 | 主树旧二进 `/Users/nobody1/Codes/richer-js/rust/target/debug/richer-cli`（07:53） | **本轮·发现过期** | `status` 为 `M2-batch2`、usage 旧；**不可作门槛判定**，必须重建 |
| 7 | `node -e "...point-type-router/factor-pre-buy-check/sell-point-type-router..."` | **本轮·通过** | `PT=PT333 FP=FP183 SPT=SPT8`（当前 main 注册表版本） |
| 8 | `node scripts/rust-parity/check-m5-coverage.cjs --report /tmp/m7-m5-cov.json` | **本轮·通过** | registry 29/7/119/490 OK；engine fixtures 207 consistency=OK；union diff=0 → `PASS` |
| 9 | `node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/m7-m2-cov.json` | **本轮·通过（含未完成项）** | M2 fixtures **187**（M2-T9 165），consistency=OK；覆盖差集 0；`COVERAGE PASS ... FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)`（`complete=false`/`fullGateComplete=false`，与报告文件 172 不一致） |
| 10 | `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` | **本轮·通过（prep 时点）** | 24 tools fixtures + index + fixture-index 全量 765 条 sha256/bytes 与磁盘一致（spec sha `d38aaa86…`）；**当前已刷新：`d5ee16c9d` 同步为 `9cbed7d5…`、766 条，`--check` OK（见 §1.1 #R2）** |
| 11 | `node test/_test_rust_parity_compare.cjs` | **本轮·通过** | `PASS _test_rust_parity_compare` |
| 12 | `node test/_test_rust_parity_compare_backtest.cjs` | **本轮·通过** | `PASS _test_rust_parity_compare_backtest (26 checks)` |
| 13 | `NODE_PATH=<外部 nodemodules> node scripts/rust-parity/record-backtest.cjs --check` | **本轮·通过（附 NODE_PATH）** | `165 generated fixtures, index byte-identical (index 165)`；需 `dotenv`（本 worktree 无 `node_modules`；使用 `/private/tmp/qa-m2-t9-cov/node_modules` 临时 NODE_PATH） |
| 14 | `NODE_PATH=... node scripts/rust-parity/record-backtest-rows.cjs --check` | **本轮·通过（附 NODE_PATH）** | `--check OK: 9 fixtures, index byte-identical` |
| 15 | `NODE_PATH=... node scripts/rust-parity/record-backtest-idscript.cjs --check` | **本轮·通过（附 NODE_PATH）** | `--check OK: 4 fixtures, index byte-identical` |
| 16 | `NODE_PATH=... node scripts/rust-parity/record-backtest-gate-replay.cjs --check` | **本轮·通过（附 NODE_PATH）** | `--check OK: 2 fixtures, index byte-identical` |
| 17 | `NODE_PATH=... node test/_test_rust_parity_record_backtest_rows.cjs` | **本轮·通过（附 NODE_PATH）** | `PASS`；裸跑失败因缺 `dotenv`（不是测试逻辑失败） |
| 18 | `node scripts/rust-parity/record-m5-engine-fixtures.cjs --check` | **本轮·失败（环境前提）** | 缺项目 `node_modules/decimal.js`（`MODULE_NOT_FOUND`）；**须在完整依赖环境重跑** |
| 19 | `cargo test --manifest-path rust/Cargo.toml --workspace --offline`（`CARGO_TARGET_DIR=/private/tmp/rm-m7-target`；临时提供未跟踪 `config/strategy-packs/trading-standard-v1.json` 后执行，测后已删除） | **本轮·通过** | exit 0；**224 个 test result 行 / 1956 passed / 0 failed / 3 ignored**（ignored 为设计性忽略，如 `m2_perf` bench）。首次无该 pack 快照时 `tools_cli7::strategy_cli_js_oracle_parity` 1 失败（环境前提，见 §2 注） |
| 20 | `CARGO_TARGET_DIR=/private/tmp/rm-m7-target RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --workspace --tests --offline` | **本轮·通过** | exit 0；17.52s；0 warning / 0 error（全 11 crates 含 tests） |

> 说明：`NODE_PATH` 仅为本轮本地验证借用，不作为冻结执行方式；冻结执行环境需有完整 `node_modules`（录制器/JS 测试前提）。

### 1.1 文档刷新时点事实增量（@ `c523dc32f`；零网络只读复核）

> 本节只记录后续已合并/已 QA 的事实与刷新时本地复跑的零网络命令；**未重跑 cargo/182**。

| # | 项 | 事实（@ `c523dc32f`） |
|---|---|---|
| R1 | 本地复跑（本轮刷新，2026-12-25，零 DB/零网络） | `sync-m3-tools-specsha.cjs --check` → **OK**（24 tools fixtures + index + fixture-index 全量 **766** 条一致，spec sha **`9cbed7d5e45f…`**）；`check-m5-coverage.cjs` → PASS（29/7/119/490 diff=0，registry OK）；`check-m2-coverage.cjs` → `COVERAGE PASS ... FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)`（fixtures **187**，consistency OK；报告文件仍 172/165）；`_test_rust_parity_compare` PASS；`_test_rust_parity_compare_backtest` PASS（26 checks）；`_test_rust_parity_multiwindow_plan` PASS；注册表 `PT333/FP183/SPT8`；divergence 56 条无 pending |
| R2 | fixtures / specSha | `fixture-index.json`：smallFixtureFiles **766** / bytes 116,897,123 / cases 12,801 / ops 42,261（`tpa-active-oracle.json` 已登记：`tpa-sell` 5 files / 83 fixtures / 860 ops）；tools specSha 同步 `d5ee16c9d`（QA N1 闭合）；其余 spec 漂移见 runbook X-04 |
| R3 | M2 | perf2 QA PASS（warm 68.9s≈1.27× / 回放 205.2s≈3.1× JS；frozen 14.0s/206.6s；986 passed；诊断 diff=0）；**perf3 已合 main `74695aead`**（182 final 回放 126.884s≈1.91× JS；frozen 装载 10.7s；诊断 diff=0；7 crates 1629 passed；**无独立 QA 报告**）；M2 多窗工具 `a9ebc2460` QA PASS（`qa-m2-multiwindow-prep-m7-runbook-verification.md`；N1–N15；未实跑多窗）；TPA active 参数化 E2E QA PASS（1478/0/2；N-1..N-7）+ N-1..N-3 收口 `ae06a290d`（生产注册表仍 0 active；按用户 2026-12-25 口径不再扩大战线/不阻塞 Gate） |
| R4 | M3 | 182 readonly/dry-run/GMGN 冒烟交付（`0ba2bd742`/`75de9e10c`/`b5d1110f6`/`128802318`）→ QA PASS（`qa-m3-182-smokes-verification.md`；`bd6a6142`；B=0 N=12；范围限定）；报告小错 N1/N2/N3/N5/N6/N7 本轮已修（spec §9B.1 未改）；真实 `--commit` 写库/`--fetch-miss`/真实错误路径未做；**`case-sync --list` 非零写（sweep PATCH）** |
| R5 | M4 | 182 ANKR WSS 只读烟测 QA PASS（`192fe1aa8`；164 passed）+ N3/N4/N8 fix `845ee3ac8` QA PASS（`qa-m4-ankr-n3n4-verification.md`；168 passed；`ankr_readonly_smoke` 13）；外盘 watcher 只读烟测工具本地 loopback QA PASS（`qa-m4-external-watcher-smoke-verification.md`；`419b12722`；B=0 N=10；collector 173 passed）；**182 真实外网只读实测已执行成功**（`c523dc32f`：毕业票 `factory.getPair` 发现 + 2 价格事件 / 控制池 20s 9 价格事件；零 DB/写/发单/无 key 泄漏；发现 N1 重复 `eth_subscribe`/通知诊断；**该 182 报告尚无独立 QA**）；真实引擎+DB+外网 shadow 仍缺 |
| R6 | M5 | SIGINT/SIGTERM 优雅退出 QA PASS（`qa-m5-sigint-graceful-verification.md`；N1–N6；Unix only；第二信号强退 130/143；`DIV-M5-SIGNAL-001/002` accepted-lead）；bridge 文档复验 PASS（`199a52b50`）；`a0e2144d` 仍非 main 祖先；真实 live canary 未做 |
| R7 | M6 | W4 shared QA PASS（`c2c20e91a`；642 passed）；real-binary loopback E2E QA PASS（`74abebee9`；196 passed）；real Chrome DOM smoke QA PASS（`951aca0e5`/`0c2c85fa7`；famous 14/14、signals fake 8/8、leg-lookup fixture 6/6、Node stub 62/62、cargo 196/0/0；N-1..N-9）；真实 Supabase/AVE/GMGN/apidance 与真实数据集三支脚本未做 |
| R8 | 计数 | `gates/` 磁盘实扫：md **154**（其中 `qa-*.md` **129**，含 16 份 0 字节 recovery snapshot 残留 → 非空 113；另 `M0-report.md` 0 字节）、json **9**；workspace 最新已知全量：`3241ed735` 实测 **2028 passed / 0 failed / 3 ignored**（QA external watcher；prep 基线 648e7c56b 为 1956/0/3）；perf3 合入后未重测全 workspace |

---

## 2. Cargo 测试矩阵（零 DB 零网络；冻结前在发布树重跑）

| 命令 | 当前状态 | 历史证据 / 期望（范围限定） |
|---|---|---|
| `cargo test --manifest-path rust/Cargo.toml --workspace --offline` | **prep·通过（附 pack 快照前提）** / 发布树待重跑 | prep 基线 `648e7c56b` 实测 **224 result lines / 1956 passed / 0 failed / 3 ignored**；后续 QA 在 `3241ed735`（`qa-m4-external-watcher-smoke-verification.md`）实测 **234 result lines（223 Running + 11 Doc-tests）/ 2028 passed / 0 failed / 3 ignored**；perf3 `74695aead` 合入新增测试后未重测全 workspace（perf3 报告 7 crates 1629 passed/0 failed/3 ignored） |
| `RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --workspace --tests --offline` | **prep·通过** / 发布树待重跑 | prep 基线 `648e7c56b`：exit 0，0 warning / 0 error（17.52s；全 11 crates 含 tests）；各后续切片 QA 均 `-D warnings` 0 |
| `cargo test ... -p richer-core -p richer-strategy -p richer-fa --offline` | **历史 QA·通过** / 待发布树重跑 | M1 全部切片 PASS（QA `d05bf52a`/`04c6d535`/`33221b3f`；T4a–T4i） |
| `T4G_INTEGRATION=1 T4H_INTEGRATION=1 T4I_INTEGRATION=1 cargo test ... -p richer-fa --offline` | **待跑** | 集成夹具（若启用） |
| `cargo test ... -p richer-backtest -p richer-cli --offline` | **历史 QA·通过（范围限定）** / 待重跑 | 见 `qa-m2-182-rerun-perf-verification.md`（backtest+engine 700 passed/2 ignored）、`qa-m2-perf-round2-verification.md`（986 passed/2 ignored）、`qa-m2-cli-prod-reverify.md`、`qa-m2-tpa-active-e2e-verification.md`（6 crate 1478/0/2）；perf3 报告 7 crates 1629/0/3（未独立 QA） |
| `cargo test ... -p richer-analysis -p richer-cli --offline` | **历史 QA·通过（范围限定）** / 待重跑 | 写库/剩余传输 907 passed（`qa-m3-real-transport-write-verification.md`）、GMGN 743 passed、specSha 452 passed、TPA active N-1..N-3 4 crate 1203/0/2（addendum） |
| `cargo test ... -p richer-collector --offline` | **历史 QA·通过（范围限定）** / 待重跑 | 复验 894 passed（`qa-m5-engine-collector-bridge-reverify.md`，含 engine/cli）；M4 residuals 350 passed；ANKR N3/N4 168 passed；external watcher smoke 173 passed（`qa-m4-external-watcher-smoke-verification.md`） |
| `cargo test ... -p richer-engine --offline` | **历史 QA·通过（范围限定）** / 待重跑 | M5 bridge 复验 894 passed；signer/dotenv/residuals 复验 PASS；SIGINT QA（richer-cli+engine+collector 三 crate 同跑）clean 916/1 预存 fixture → 补文件 917/0/0 |
| `cargo test ... -p richer-web --offline` | **历史 QA·通过（范围限定）** / 待重跑 | 181 passed（`qa-m6-web-curl-safety-verification.md` 对象 `12e070583`）；**W4 shared QA PASS 642 passed（`c2c20e91a`；richer-web 187 + richer-analysis 196 + richer-cli 259）**；real-binary loopback E2E 196 passed（`qa-m6-real-binary-smoke-verification.md`）；DOM smoke 196 passed（`qa-m6-real-dom-smoke-verification.md`） |
| `cargo test ... -p richer-backtest --test m2_t9_fixtures --offline`（16 tests） | **历史 QA·通过** / 待重跑 | `095fe9a95` QA PASS |
| `cargo test ... -p richer-backtest --test m2_t5_t7_row_fixtures --offline` | **历史 QA·通过** / 待重跑 | `01679c505` |
| `cargo test ... -p richer-backtest --test m2_qa_probes --offline`（44 probes） | **历史 QA·通过** / 待重跑 | `qa-m2-cli-prod-reverify.md` 44/44 |
| `cargo test ... -p richer-cli --test m2_cli_prod --offline`（22 → 29） | **历史 QA·通过** / 待重跑 | `qa-m2-cli-prod-reverify.md`；TPA active QA 后 29/29（含 7 TPA E2E + 多 chunk 累计 cache E2E） |
| `cargo test ... -p richer-cli --test m5_engine_cli --offline`（22 → 26） | **历史 QA·通过** / 待重跑 | bridge 复验 22 tests；SIGINT 后 26；`m5_signal_graceful` 4；`signal.rs` 5 |
| `cargo test ... -p richer-collector --test prod_adapters --offline` | **历史 QA·通过** / 待重跑 | M4 residuals 复验 38 tests（+ curl_transport 9 / w7_unit 11）；`--test external_watcher_smoke` 5 |
| `cargo test ... -p richer-engine --test m5_collector_bridge --test m5_external_watcher_pump --offline` | **历史 QA·通过** / 待重跑 | 14+4 tests；bridge 复验 894 passed |
| `cargo test ... -p richer-engine --test m5_signer --test m5_prod_signer --offline` | **历史 QA·通过** / 待重跑 | 10+5 tests（`qa-m5-signer-reverify.md`） |
| `cargo test ... -p richer-cli --test m3_prod_gateways --offline`（25） | **历史 QA·通过** / 待重跑 | 只读 + 写库 QA PASS |
| `cargo test ... -p richer-cli --test m3_prod_write_gateways --test m3_prod_case_sync_e2e --test m3_prod_exp_cleanup_e2e --offline`（15+4+5） | **历史 QA·通过** / 待重跑 | `bd3c852eb` 907 passed |
| `cargo test ... -p richer-cli --test m3_gmgn_http --test tools_cli13_gmgn --offline`（14+7） | **历史 QA·通过** / 待重跑 | 743 passed |
| `cargo test ... -p richer-analysis -p richer-backtest --test tpa_active_oracle --test m2_t5_buy_path --offline`（TPA active） | **历史 QA·通过（范围限定）** | oracle 49 cases；N-1..N-3 收口 addendum（`ae06a290d`）；m2_t5_buy_path 新增多 chunk 累计 cache 测试 |
| `cargo test ... -p richer-engine --test m5_live_* --offline`（live/manual/recovery） | **历史 QA·通过（对象 `a0e2144d` 非 main 祖先，待重验）** | `qa-m5-live-slice-verification.md` 复验 2（409 passed）；**须在 main 重跑** |
| `cargo test ... -p richer-web -p richer-analysis --offline`（W4 共享） | **历史 QA·通过（范围限定）** | `qa-m6-w4-shared-case-collection-verification.md`（`c2c20e91a`；642/0/0；N1–N6；9/9 tamper） |

> 注：以上历史 QA 计数为各报告口径（不同提交/不同范围）；**本清单不把它们冒充为当前 main 全量结果**。冻结前以发布树实跑结果为准。
>
> 环境前提实录：本轮首次直接跑全 workspace 测试时，`richer-cli` 的 `tools_cli7::strategy_cli_js_oracle_parity` 因隔离 worktree 缺**未跟踪**的 `config/strategy-packs/trading-standard-v1.json` 失败（与 `qa-m5-prod-adapters-reverify.md` 记载的 QA 前提一致：该 pack 快照不在 git，需从主树只读复制）；随后临时提供该快照（并在测后删除）重跑，结果见 §1 #19。

---

## 3. JS↔Rust 对拍 / fixture 校验命令

| 命令 | 用途 | 当前状态 |
|---|---|---|
| `node scripts/rust-parity/check-m5-coverage.cjs --report /tmp/m5cov.json` | M5 engine fixtures 覆盖门（29/7/119/490 差集=0） | **本轮·通过** |
| `node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/m2cov.json` | M2-T9 独立/全部/联合覆盖门；保持 `INCOMPLETE/complete=false` | **本轮·通过（full gate INCOMPLETE）** |
| `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` | 24 tools fixtures specSha + 全量 small fixtures sha/bytes | **prep·通过；当前 main 已再同步（`d5ee16c9d`，spec sha `9cbed7d5…`，766 条）；本轮刷新复跑 OK** |
| `node test/_test_rust_parity_compare.cjs` | 通用严格比较器单测 | **本轮·通过** |
| `node test/_test_rust_parity_compare_backtest.cjs` | backtest 行匹配/引用对账扩展 26 checks | **本轮刷新复跑·通过**；`_test_rust_parity_multiwindow_plan` 亦 PASS |
| `node scripts/rust-parity/record-m5-engine-fixtures.cjs --check` | M5 engine fixtures 207 + index/coverage 字节一致 | **本轮·失败（环境前提：缺 decimal.js）→ 待跑** |
| `node scripts/rust-parity/record-backtest.cjs --check` | M2-T9 覆盖 165 fixtures + index | **本轮·通过（附 NODE_PATH）→ 完整依赖环境重跑** |
| `node scripts/rust-parity/record-backtest-rows.cjs --check` | T5/T6/T7 行级 9 fixtures | **本轮·通过（附 NODE_PATH）** |
| `node scripts/rust-parity/record-backtest-idscript.cjs --check` | IdKind/idScript 4 fixtures | **本轮·通过（附 NODE_PATH）** |
| `node scripts/rust-parity/record-backtest-gate-replay.cjs --check` | 29 PT / 119 arm gate replay 2 fixtures | **本轮·通过（附 NODE_PATH）** |
| `node test/_test_rust_parity_record_backtest_rows.cjs` | rows 录制器边缘单测 | **本轮·通过（附 NODE_PATH）** |
| `node scripts/rust-parity/record-web-fixtures.cjs --check --slice all` | W1–W8 51 文件/2294 cases 字节一致 | **待跑**（需完整 node_modules：express/ws/dotenv/axios/supabase-js 等） |
| `node scripts/rust-parity/record-m3-tools-*.cjs --check`（tools 批、case-sync、daily、wallet、gmgn 等） | M3 tools 录制器对拍 | **待跑**（需完整 node_modules；README 已注明部分 recorder 需 `ws/dotenv/axios`） |
| `node scripts/rust-parity/record-m4-collector-fixtures.cjs --check` / `record-m4-external-fixtures.cjs --check` | M4 collector/external fixtures 字节一致 | **待跑** |
| `node scripts/rust-parity/record-core-*.cjs --check` / `record-fa-t4*.cjs --check` / `record-strategy-*.cjs --check` | M1 fixtures 字节一致 | **待跑**（M1 QA 已 `--check` 过，冻结前重跑） |
| `node scripts/rust-parity/extract-matrix.cjs` | 重提取 pointType/arm/route/test 矩阵（应产生 0 diff 或按预期更新） | **待跑（只读对比）** |
| `node test/_test_rust_parity_compare.cjs` 之外的 JS 回归单测（如 `test/_test_live_prefilter_parity.cjs`） | JS 侧 parity 相关单测 | **待跑** |

完整依赖环境建议执行（182 隔离树或本地有 `node_modules` 的副本）：
```bash
node scripts/rust-parity/record-web-fixtures.cjs --check --slice all
node scripts/rust-parity/record-m5-engine-fixtures.cjs --check
node scripts/rust-parity/record-backtest.cjs --check
node scripts/rust-parity/record-backtest-rows.cjs --check
node scripts/rust-parity/record-backtest-idscript.cjs --check
node scripts/rust-parity/record-backtest-gate-replay.cjs --check
node scripts/rust-parity/record-m3-tools-fixtures.cjs --check
node scripts/rust-parity/record-m4-collector-fixtures.cjs --check
node scripts/rust-parity/record-m4-external-fixtures.cjs --check
node scripts/rust-parity/sync-m3-tools-specsha.cjs --check
node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/m2cov.json
node scripts/rust-parity/check-m5-coverage.cjs --report /tmp/m5cov.json
node test/_test_rust_parity_compare.cjs
node test/_test_rust_parity_compare_backtest.cjs
node test/_test_rust_parity_record_backtest_rows.cjs
```

---

## 4. QA 回归工具（182 执行；Jev / 重查询工具按需）

| 工具 / 命令 | 说明 | 当前状态 |
|---|---|---|
| `node scripts/cheat-detection/run.mjs --list` / `--dry` / `--replay [archive]` | 作弊盘回归（anchor 必填；as-of 截窗） | **待跑**（需 182 DB；Jev 真调入口 Rust `cheat-regression` 为 exit 3，按 M3-01 留档） |
| `node scripts/buy-point/run.mjs --set <set> --dry` | 买点重析确定性路径 | **待跑**（182；Rust CLI `buy-point run --dry` 对应） |
| `node scripts/golden-dog-miss/run.mjs --list` / `--dry` / `--exp <id>` | 金狗漏买定位 | **待跑**（182；含重查询） |
| `npm run case-regression`（`scripts/narrative/case-regression/run.mjs`） | 叙事回归集 | **不适用**（叙事不迁；保留 JS 留档） |
| `node scripts/scan-unknown-factor-conditions.cjs` | 未知因子扫描（退出码 1=命中） | **182 已由 Rust `scan-unknown-factors` 只读冒烟覆盖（QA PASS 范围限定；`qa-m3-182-smokes-verification.md`）**；本地 JS 直跑待跑（依赖 node_modules；发布前必跑） |
| `node scripts/build-token-profiles.cjs --help` 等工具参数核对 | 工具入口对齐 | **待跑**（用 Rust 对应命令帮助/单测核对） |
| M3 182 冒烟已交付 / QA（`m3-182-{readonly,dryrun,gmgn-readonly}-smoke` + QA `qa-m3-182-smokes-verification.md`） | 只读 4 工具 / 写库 dry-run 6 路径 / GMGN `wallet_stats` 只读 | **已交付并 QA PASS（范围限定；B=0 N=12）**；真实 `--commit` 写库、`--fetch-miss`、真实错误路径**未做**；**⚠ `case-sync --list` 非零写**（JS/Rust `list()` 先 sweep PATCH `case_collection_tokens`，S1 实证；按安全规则排除） |

---

## 5. 182 多窗对拍 / 影子 / canary 计划（待跑；Gate 审批后执行）

> 全部在 182 隔离 worktree 执行；主树只读；本地不跑重查询；实验行保留不删。

### 5.1 M2 多窗对拍（补齐 M2-01/M2-03/M2-04）

> **工具已就绪并 QA PASS（范围限定；未实跑）**：`plan-m2-multiwindow-parity.cjs` / `summarize-m2-multiwindow-parity.cjs` / `m2-multiwindow-manifest.json`（13 targets）/ `m2-multiwindow-parity-runbook.md` / `_test_rust_parity_multiwindow_plan.cjs`（合并 `a9ebc2460`）→ QA `qa-m2-multiwindow-prep-m7-runbook-verification.md`（`bd6a6142`；B=0 N=15）；`gate2Complete=false` 全路径；`--commit` 只建 stopped 行不启动、case 目标拒绝、`--dry --commit` 互斥。
> **QA 残余需注意**：planner 对全局 running/initializing backtest 仅 warning（N5；`--commit` 仍克隆，执行前人工复核）；config 只在 existing 间比对（N6）；summarizer 在 FAIL/INCOMPLETE 时默认 exit 0（N10：**命令务必带 `--require-pass`**）；manifest latest-w0..w4 清单需先 `--check-db`/182 复核（N12）；existing 行未绑定 target commit（N13）。
> **TPA active（M2-03）**：参数化 E2E + 3 生产修复已 QA PASS（`ae06a290d` 收口 N-1..N-3），生产注册表仍 0 个 active 类型、未跑 182 大窗；按用户 2026-12-25 口径不再扩大战线、不阻塞 Gate；多窗对拍按默认注册表执行即可，若实验级启用 `tpaCheck:'active'` 需单独记录。

- [ ] **窗口集**（按 `CLAUDE.md` 主测窗口口径，用户确认后锁定）：
  - w1 `2026-12-05T03:19:14Z ~ 2026-12-07T00:00:00Z`
  - w2 `2026-12-07T00:00:00Z ~ 2026-12-08T16:00:00Z`
  - w3 `2026-12-10T00:25:55Z ~ 2026-12-12T04:30:00Z`
  - w4 建行方式（克隆旧窗口基底 + `--point-types default` + `scripts/tmp-mm-set-window.cjs` 改窗口；按现行基线定义）
  - 金狗集合（按 `docs/金狗Case集合台账.md` 现行集合；用户确认）
- [ ] 每个窗口：JS 基线 warm、Rust warm、Rust frozen（`BACKTEST_TICK_CACHE_FROZEN=1`）各一实验行；同一窗口同配置（剔除 name/description/strategyResolved 后逐键相等断言）。
- [ ] 导出与比较：`scripts/rust-parity/export-backtest-parity.cjs` + `compare.cjs --module backtest`：
  - exact 差异逐项归因（仅 allowed volatile UUID/墙钟）；
  - 诊断模式 `--ignore-volatile` + 已登记 row/snapshot volatile 字段 → `diffCount=0`；
  - 行匹配 signals/trades/snapshots/tokenRows/perToken/experimentsWrites 全 matched，missing=0/extra=0；`tradeSignalRef diffs=0`。
- [ ] 完整性三条 `[ERROR] / 落库失败 / 因子门异常` 全 0；终态 completed；stats 9 键与 metrics 一致（除 calculatedAt/observation）。
- [ ] TPA active 臂（按用户口径配置 `tpaCheck:'active'` 的类型启用与否）单独记录；若未激活须用户裁定（M2-03）。
- [ ] 确定性 Clock/IdGenerator 注入验证（exact=0）或用户裁定接受诊断口径（M2-04）。
- [ ] 性能记录：每窗口装载/回放耗时与 JS 对比；重复测量（≥2 次）与方差（M2-05）。
- [ ] 产物归档：报告放 `docs/rust-migration/gates/`（新增，不改旧 QA 原文）；大输出/缓存不进 git（按大 fixture 规则）；**实验行保留，不删**。

### 5.2 M4/M5 真实外网影子（补齐 M4-01/02、M5-02/03）

> **已完成（范围限定只读，非引擎 shadow）**：182 真实 ANKR WSS 只读烟测 QA PASS（30s TLS+WS+订阅 ack；FM 1 / FL 201 logs；decode_failed 0；零 DB/RPC/写；N3/N4/N8 fix QA PASS；168 passed）；外盘 watcher 只读烟测工具本地 loopback QA PASS（B=0 N=10；173 passed；该 QA 报告时点 182 未跑）；**随后 182 真实外网只读实测已执行成功**（`c523dc32f`：毕业票池发现 + 单池 Swap/Sync 30s 2 价格事件；控制池 20s 9 价格事件；真实 `wss://rpc.ankr.com` + 严格 TLS；零 DB/写/发单/无 key 泄漏；发现 N1 启动未 pump 即 watch 致重复订阅/通知诊断；**182 报告待独立 QA**）。
> **仍待做**：真实 collector/engine + DB + ANKR WSS + 外网 shadow 对拍；外盘 watcher 接入引擎桥真实宿主 pump / DB 落库/对照 / 实时 JS↔Rust shadow；真实 live canary（需用户批准）。

- [ ] 182 隔离树短窗启动 Rust collector/engine（**先虚拟实验行**）连接真实 ANKR WSS（fourmeme/flap/both）+ 真实 Supabase（service key）。
- [ ] 核对：`wss_price_ticks`/`wss_events` 写入、TokenCreate 回填、SenderResolver（EOA 快路/路由事件/单笔 tx）、两阶段 defer wallet（`FA.applyWalletTick`）、WSS down guard、事件 writer 重试不丢行；stop 顺序 `eventWriter → senderResolver → collectors`。
- [ ] 与 JS 同窗采数对比（行数/字段/事件）；无丢行/重复；N11 50ms 轮询批次量化；外盘 watcher 真实池级订阅（仅持仓毕业票，不订全局 factory/router；基础池订阅已由 182 烟测验证 `c523dc32f`）接入引擎桥真实宿主 pump（N1 重复订阅待确证）与 25% 回撤接管验证（在 canary 毕业票或受控环境）。
- [ ] 影子报告归档（实验行保留）。

### 5.3 M3 工具真实 PostgREST/GMGN 冒烟（补齐 M3-02）

> **已完成（范围限定；QA PASS `qa-m3-182-smokes-verification.md`）**：只读 4 工具（`exp-types`/`scan-unknown-factors`/`noconv-tokens`/`strategy migrate-debounce` dry-run）、写库工具 dry-run 6 路径、GMGN `wallet_stats` 单次只读；**未做**：真实 `--commit`/POST/PATCH/upsert/DELETE、`.single()` Accept、`--fetch-miss`、真实 GMGN 错误路径、`golden-dog-miss --list`/`build-wallet-profiles --dry-run`/`build-token-profiles --dry` 的 182 实跑（本轮未选）；**⚠ `case-sync --list` 非零写（sweep PATCH）须显式绕过或不要当作只读命令**。

- [ ] 只读工具（`golden-dog-miss --list`、`build-wallet-profiles --dry-run`、`build-token-profiles --dry`、`build-gmgn-wallet-profiles` 无 `--commit`）在 182 隔离树真实 DB 冒烟；输出与 JS 同命令对照（`scan-unknown-factors` 已做）。
- [ ] 写工具先 `--dry`；`--commit`（clone/strategy/deploy/case-sync/exp-cleanup/btc create 等）仅在用户批准的测试/目标上执行；`exp-cleanup --commit` 遵循“用户裁定才删实验行”红线。
- [ ] GMGN HTTP 真实调用（小样本，注意配额/封禁）：`gmgn-token-forensics` 单票 + `gmgn-wallet-profiles --limit` 小样本；核对 key 不进 argv/日志、429 退避/脱敏（`gmgn_readonly_smoke` 单次已做）。
- [ ] 记录与 JS 差异（若仅顺序/性能，已登记 DIV 则留档）。

### 5.4 M6 本地 Web 真实 E2E（补齐 M6-02/03）

> **已完成（范围限定；local loopback / fixture）**：真实二进制 loopback E2E QA PASS（`74abebee9`；196 passed；`w_e2e_binary` 9；N-1..N-6）；真实 Chrome DOM 冒烟 QA PASS（`951aca0e5`/`0c2c85fa7`；famous 14/14、default 13/13、signals fake 8/8、leg-lookup fixture 6/6、Node stub 62/62、sell-gate 54/4 既有过期断言、cargo 196/0/0；N-1..N-9）；W4 shared QA PASS（`c2c20e91a`；642 passed）。
> **仍待做**：真实 Supabase/AVE/GMGN/apidance 只读 E2E；真实数据集三支 signals 脚本（window-ticks / trade-focus / 真实策略包 leg-lookup）；写操作真实 DB 验证；干净 CI CDN 缓存前提。

- [ ] 本地（非 182）`richer-web --repo-root <树> --host 127.0.0.1` 指向真实 Supabase（只读账户或先只读请求）：
  - `/health`、`/`、`/experiments`、实验详情、signals/trades/ticks/profiles、`/api/hermes`? → 按 Gate 0 route-matrix 现役路由；
  - 验证 header/HTML/静态资源与 JS web 差异（静态/模板原样）；
  - 写操作依次单独验证（建虚拟实验、策略库校验、case collection 等）并留档；
  - X33/U 路由 404；DELETE 有数据实验 409 零删；`platform=gang` 400；`/api/api-status` 4 provider；
  - AVE/GMGN/apidance 真实只读探测（小样本）。
- [ ] 浏览器真实 DOM 冒烟（真实数据集三支 signals 脚本或用户指定验收）：核心页面可用、signals 页关键渲染/轮播/图；不把 web 起在 182。
- [ ] 不打印/不落盘 secret；日志 `logs/experiment-web-server-<date>.log` 检查无泄漏。

### 5.5 Live canary 与回滚演练（补齐 M5-01/02、M7-04）

> **SIGINT/SIGTERM 已实现并 QA PASS**（`a2aa0152a`；`qa-m5-sigint-graceful-verification.md`；Unix only；单信号优雅停、第二信号强退 130/143；残余 N1–N6：非 LIFO API 边界 / 稳态 ≤50ms 而启动同步 RPC ~0.5s / Drop 恢复 committed 测试盲区 / `--force` initializing / 非 Unix 未交叉编译 / `tools_cli7` fixture 未跟踪）。**仍待做**：真实 live canary（用户批准）与回滚演练。

- [ ] 按 `docs/live-acceptance-runbook.md` §2/§3/§4b 的 0.001 BNB 最小闭环，在**独立 canary 实验 + 独立执行器钱包**验证 Rust live（买/卖/实收/对账/链上核对/重启恢复/失败路径/手工交易队列/毕业处理）。
- [ ] SIGINT/SIGTERM：在 canary/非 live 实验中实测**单次** `SIGINT`/`SIGTERM` 优雅停（日志两行、`stoppedBySignal`、PATCH `stopped`、锁释放、exit 0）；另记录第二信号强退（130/143，跳过清理/锁 stale 自愈）与 SIGKILL 风险；`--dry-run`/`--status`/`backtest` 不安装 handler。
- [ ] 回滚演练：按 runbook §2.7 清单在非 live/独立 canary 上从 Rust 停→切回 JS，记录每一项结果；确认无删行、无重复/丢交易、无锁冲突。
- [ ] 演练产物归档（报告 + 实验 id 清单；实验行保留）。

---

## 6. 活跃面 / 未迁移模块冻结核对

- [ ] 运行 `runbook §4.2` 的零依赖 grep 命令，逐条分类命中（Gate0 fail-fast 文案 / 默认投影 / 测试 / 实际生产实现）；**确认生产路径无叙事/Jev v1/gang/legacy preBuy/GMGN 默认关服务/OPB/新闻监控实现依赖**。
- [ ] 确认 Gate0 E1/E5/E6/E7/E8/E3/E4/E2b 判定与 fixtures（`eng-gate0-*` 17 个 + `eng-live-observation-001` + `eng-gate0-e8-observation-exception-ok` + `eng-gate0-positive-u3-observation-signals` + `eng-live-default-projection-zero-call-002`）全部通过。
- [ ] 确认 FA 默认字段持续保留：`narrativeRating/narrativeRounds/narrativeRetryDue/narrativeCategory`（null 默认）、`cheatFamousDominance*` 等模板键（B1 修复回归）；metadata `gmgnCheck:null`/`preBuyCheckFactors` 空投影。
- [ ] 确认 `active-surface.md` 与 Lead B3 的 ObservationSignalService 口径冲突已同步（当前文档不一致：`active-surface.md` §2 行 45 仍写“叙事观察信号不迁”；见 runbook §6 #8）。
- [ ] 确认 `portfolio` 主路径在范围内（非剔除）且 M6 消费/账本残余已列档（ledger `engine.portfolio partial`）。
- [ ] 确认 `TPA active` 边界：生产注册表 0 个 `tpaCheck:'active'` 类型（默认不预载/不注钱包索引）；参数化 E2E 仅在测试注册表；按用户 2026-12-25 口径不再扩大战线/不阻塞 Gate。
- [ ] 确认 web 停用路由 X33/U 404、gang 400、DELETE fail-closed、api-status 4 provider、`/api/events` 去叙事 enrich 等 DIV-M6 项保持。
- [ ] 冻结资产：JS 冻结 tag（建议 `js-freeze-oracle-<日期>`，用户定名）、`package-lock.json` sha、`config/rosters/*` sha、策略包版本摘要、JS 全量测试基线记录；文档归档清单；不删 JS 源码。
- [ ] 入口退役/重定向方案已写并获批（当前只列计划，本任务不改 JS/Rust 代码）。

---

## 7. 182 只读预检脚本

见 `gates/m7-final-runbook.md` **附录 A**（草案；只读：git HEAD/祖先/干净、进程与 cwd（Node/Rust 双查）、锁文件/pid、回测 DB 状态（复用 `scripts/tmp-check-running-backtest.cjs`）、部署树文件存在性/权限；**不打印 secret、不写 DB、不杀进程**）。**本轮未在 182 执行**。

---

## 8. 执行汇总（诚实记录）

**prep 阶段（@ `648e7c56b`，2026-12-25）**
- 已实际跑通（本地零网络/零 DB）：离线构建 `richer-cli`/`richer-web`、当前二进制 usage/status/未分派子命令实测、注册表版本 `PT333/FP183/SPT8`、`check-m5-coverage`、`check-m2-coverage`、`sync-m3-tools-specsha --check`、`_test_rust_parity_compare`、`_test_rust_parity_compare_backtest`、`record-backtest --check`（165）、`record-backtest-rows --check`（9）、`record-backtest-idscript --check`（4）、`record-backtest-gate-replay --check`（2）、`_test_rust_parity_record_backtest_rows`（后 5 项借用外部 `NODE_PATH` 提供 dotenv）、`cargo test --workspace --offline`（**1956 passed / 0 failed / 3 ignored**，224 result lines；测前临时提供未跟踪 `config/strategy-packs/trading-standard-v1.json`，测后已删）、`RUSTFLAGS="-D warnings" cargo check --workspace --tests --offline`（exit 0，0 warning）。
- 因环境前提未完成：`record-m5-engine-fixtures --check`（缺 `decimal.js`）；其余依赖完整 `node_modules` 的 web/M3/M4/M1 录制器与 JS 测试；`cargo test --workspace` 结果见 §1 #19 / §2。
- 未执行：任何 182 操作、真实外网/DB/key、回测/实验、Jev 调用、npm 安装。

**文档刷新阶段（@ `c523dc32f`，2026-12-25；零 DB/零网络，不重跑 cargo/182）**
- 本地复跑通过：`sync-m3-tools-specsha.cjs --check`（OK，766 条，spec sha `9cbed7d5…`）、`check-m5-coverage.cjs`（PASS 29/7/119/490）、`check-m2-coverage.cjs`（fixtures 187、consistency OK、full gate INCOMPLETE gaps 5）、`_test_rust_parity_compare`、`_test_rust_parity_compare_backtest`（26 checks）、`_test_rust_parity_multiwindow_plan`；注册表 `PT333/FP183/SPT8`；divergence 56 条无 pending；`fixture-index` 766 条。
- 已据此刷新 runbook/checklist 事实与 §6 不一致清单；另修正 4 份非 QA 交付报告/evidence 小错（见 `m7-final-runbook.md` §5）；**未改 spec**（保持 specSha 不漂移）。
- 结论：**本清单不得被解读为 Gate 7 通过或 Gate 1–6 已批准**；冻结前须按 §2–§6 逐项完成/留档，并按 runbook §3 由用户裁定“可接受遗留”。
