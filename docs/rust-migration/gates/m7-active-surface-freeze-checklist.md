# M7 活跃面冻结前验证清单（草案）

> **状态：草案（Prep only，2026-12-25）**。用于 M7 “JS 冻结 / Rust 接管”前的验证执行与留档；**本文件不改变任何 Gate 状态**（Gate 0 已审批 2026-12-24；M1–M6 待用户审批；M7 未开始）。
> 事实基线：`main` = `648e7c56b`。配套：`gates/m7-final-runbook.md`。
> 生成环境：macOS Darwin 24.1.0 arm64；Node `v23.4.0`；`rustc/cargo 1.100.1`；隔离 worktree `/private/tmp/rm-m7-prep`（`docs/m7-final-prep` 分支，基于 `648e7c56b`）；`CARGO_TARGET_DIR=/private/tmp/rm-m7-target`；**零 DB / 零真实外网 / 零真实 key / 零实验 / 未访问 182**。

状态标签：

| 标签 | 含义 |
|---|---|
| **本轮·通过** | 在本任务中实际执行且通过（命令见 §1/§8） |
| **本轮·失败（环境前提）** | 本轮执行但因缺 `node_modules` 等前提失败，非逻辑失败；记录原因 |
| **历史 QA·通过（范围限定）** | 引用 `gates/qa-*.md` 已执行结论，本任务**未重跑**；冻结前仍建议在发布树重跑 |
| **待跑** | 本轮未执行；冻结前必须跑（或按 Gate 裁定留档） |
| **不适用 / 留档** | 明确不在本次验证范围或仅记录 |

---

## 1. 本轮本地只读验证实录（实际执行 @ 2026-12-25）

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
| 10 | `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` | **本轮·通过** | 24 tools fixtures + index + fixture-index 全量 765 条 sha256/bytes 与磁盘一致（spec sha `d38aaa86…`） |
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

---

## 2. Cargo 测试矩阵（零 DB 零网络；冻结前在发布树重跑）

| 命令 | 当前状态 | 历史证据 / 期望（范围限定） |
|---|---|---|
| `cargo test --manifest-path rust/Cargo.toml --workspace --offline` | **本轮·通过（附 pack 快照前提）** | 2026-12-25 基线 `648e7c56b` 实测 **224 result lines / 1956 passed / 0 failed / 3 ignored**（exit 0；`CARGO_TARGET_DIR=/private/tmp/rm-m7-target`；测前临时复制未跟踪 `config/strategy-packs/trading-standard-v1.json`，测后删除）。历史 QA 各切片计数见下行 |
| `RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --workspace --tests --offline` | **本轮·通过** | 2026-12-25 基线 `648e7c56b`：exit 0，0 warning / 0 error（17.52s；全 11 crates 含 tests） |
| `cargo test ... -p richer-core -p richer-strategy -p richer-fa --offline` | **历史 QA·通过** / 待发布树重跑 | M1 全部切片 PASS（QA `d05bf52a`/`04c6d535`/`33221b3f`；T4a–T4i） |
| `T4G_INTEGRATION=1 T4H_INTEGRATION=1 T4I_INTEGRATION=1 cargo test ... -p richer-fa --offline` | **待跑** | 集成夹具（若启用） |
| `cargo test ... -p richer-backtest -p richer-cli --offline` | **历史 QA·通过（范围限定）** / 待重跑 | 见 `qa-m2-182-rerun-perf-verification.md`（backtest+engine 700 passed/2 ignored）、`qa-m2-cli-prod-reverify.md`、`qa-m2-t9-idscript...` 689 passed |
| `cargo test ... -p richer-analysis -p richer-cli --offline` | **历史 QA·通过（范围限定）** / 待重跑 | 写库/剩余传输 907 passed（`qa-m3-real-transport-write-verification.md`）、GMGN 743 passed、specSha 452 passed |
| `cargo test ... -p richer-collector --offline` | **历史 QA·通过（范围限定）** / 待重跑 | 复验 894 passed（`qa-m5-engine-collector-bridge-reverify.md`，含 engine/cli）；M4 residuals 350 passed |
| `cargo test ... -p richer-engine --offline` | **历史 QA·通过（范围限定）** / 待重跑 | M5 bridge 复验 894 passed；signer/dotenv/residuals 复验 PASS |
| `cargo test ... -p richer-web --offline` | **历史 QA·通过（范围限定）** / 待重跑 | 181 passed（`qa-m6-web-curl-safety-verification.md` 对象 `12e070583`）；**注意 main 已合并 W4 共享核心 `eab098c04`（缺 QA），需重跑覆盖** |
| `cargo test ... -p richer-backtest --test m2_t9_fixtures --offline`（16 tests） | **历史 QA·通过** / 待重跑 | `095fe9a95` QA PASS |
| `cargo test ... -p richer-backtest --test m2_t5_t7_row_fixtures --offline` | **历史 QA·通过** / 待重跑 | `01679c505` |
| `cargo test ... -p richer-backtest --test m2_qa_probes --offline`（44 probes） | **历史 QA·通过** / 待重跑 | `qa-m2-cli-prod-reverify.md` 44/44 |
| `cargo test ... -p richer-cli --test m2_cli_prod --offline`（22） | **历史 QA·通过** / 待重跑 | `qa-m2-cli-prod-reverify.md` |
| `cargo test ... -p richer-cli --test m5_engine_cli --offline` | **历史 QA·通过** / 待重跑 | bridge 复验 22 tests |
| `cargo test ... -p richer-collector --test prod_adapters --offline` | **历史 QA·通过** / 待重跑 | M4 residuals 复验 38 tests（+ curl_transport 9 / w7_unit 11） |
| `cargo test ... -p richer-engine --test m5_collector_bridge --test m5_external_watcher_pump --offline` | **历史 QA·通过** / 待重跑 | 14+4 tests；bridge 复验 894 passed |
| `cargo test ... -p richer-engine --test m5_signer --test m5_prod_signer --offline` | **历史 QA·通过** / 待重跑 | 10+5 tests（`qa-m5-signer-reverify.md`） |
| `cargo test ... -p richer-cli --test m3_prod_gateways --offline`（25） | **历史 QA·通过** / 待重跑 | 只读 + 写库 QA PASS |
| `cargo test ... -p richer-cli --test m3_prod_write_gateways --test m3_prod_case_sync_e2e --test m3_prod_exp_cleanup_e2e --offline`（15+4+5） | **历史 QA·通过** / 待重跑 | `bd3c852eb` 907 passed |
| `cargo test ... -p richer-cli --test m3_gmgn_http --test tools_cli13_gmgn --offline`（14+7） | **历史 QA·通过** / 待重跑 | 743 passed |
| `cargo test ... -p richer-engine --test m5_live_* --offline`（live/manual/recovery） | **历史 QA·通过（对象 `a0e2144d` 非 main 祖先，待重验）** | `qa-m5-live-slice-verification.md` 复验 2（409 passed）；**须在 main 重跑** |
| `cargo test ... -p richer-web -p richer-analysis --offline`（W4 共享） | **待跑（缺独立 QA）** | `eab098c04` README 自述 383 passed；需独立 QA 报告 |

> 注：以上历史 QA 计数为各报告口径（不同提交/不同范围）；**本清单不把它们冒充为当前 main 全量结果**。冻结前以发布树实跑结果为准。
>
> 环境前提实录：本轮首次直接跑全 workspace 测试时，`richer-cli` 的 `tools_cli7::strategy_cli_js_oracle_parity` 因隔离 worktree 缺**未跟踪**的 `config/strategy-packs/trading-standard-v1.json` 失败（与 `qa-m5-prod-adapters-reverify.md` 记载的 QA 前提一致：该 pack 快照不在 git，需从主树只读复制）；随后临时提供该快照（并在测后删除）重跑，结果见 §1 #19。

---

## 3. JS↔Rust 对拍 / fixture 校验命令

| 命令 | 用途 | 当前状态 |
|---|---|---|
| `node scripts/rust-parity/check-m5-coverage.cjs --report /tmp/m5cov.json` | M5 engine fixtures 覆盖门（29/7/119/490 差集=0） | **本轮·通过** |
| `node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/m2cov.json` | M2-T9 独立/全部/联合覆盖门；保持 `INCOMPLETE/complete=false` | **本轮·通过（full gate INCOMPLETE）** |
| `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` | 24 tools fixtures specSha + 全量 small fixtures sha/bytes | **本轮·通过** |
| `node test/_test_rust_parity_compare.cjs` | 通用严格比较器单测 | **本轮·通过** |
| `node test/_test_rust_parity_compare_backtest.cjs` | backtest 行匹配/引用对账扩展 26 checks | **本轮·通过** |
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
| `node scripts/scan-unknown-factor-conditions.cjs` | 未知因子扫描（退出码 1=命中） | **待跑**（本地可跑但依赖 node_modules；发布前必跑） |
| `node scripts/build-token-profiles.cjs --help` 等工具参数核对 | 工具入口对齐 | **待跑**（用 Rust 对应命令帮助/单测核对） |

---

## 5. 182 多窗对拍 / 影子 / canary 计划（待跑；Gate 审批后执行）

> 全部在 182 隔离 worktree 执行；主树只读；本地不跑重查询；实验行保留不删。

### 5.1 M2 多窗对拍（补齐 M2-01/M2-03/M2-04）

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

- [ ] 182 隔离树短窗启动 Rust collector/engine（**先虚拟实验行**）连接真实 ANKR WSS（fourmeme/flap/both）+ 真实 Supabase（service key）。
- [ ] 核对：`wss_price_ticks`/`wss_events` 写入、TokenCreate 回填、SenderResolver（EOA 快路/路由事件/单笔 tx）、两阶段 defer wallet（`FA.applyWalletTick`）、WSS down guard、事件 writer 重试不丢行；stop 顺序 `eventWriter → senderResolver → collectors`。
- [ ] 与 JS 同窗采数对比（行数/字段/事件）；无丢行/重复；N11 50ms 轮询批次量化；外盘 watcher 真实池级订阅（仅持仓毕业票，不订全局 factory/router）与 25% 回撤接管验证（在 canary 毕业票或受控环境）。
- [ ] 影子报告归档（实验行保留）。

### 5.3 M3 工具真实 PostgREST/GMGN 冒烟（补齐 M3-02）

- [ ] 只读工具（`golden-dog-miss --list`、`build-wallet-profiles --dry-run`、`scan-unknown-factors`、`build-token-profiles --dry`、`build-gmgn-wallet-profiles` 无 `--commit`）在 182 隔离树真实 DB 冒烟；输出与 JS 同命令对照。
- [ ] 写工具先 `--dry`；`--commit`（clone/strategy/deploy/case-sync/exp-cleanup/btc create 等）仅在用户批准的测试/目标上执行；`exp-cleanup --commit` 遵循“用户裁定才删实验行”红线。
- [ ] GMGN HTTP 真实调用（小样本，注意配额/封禁）：`gmgn-token-forensics` 单票 + `gmgn-wallet-profiles --limit` 小样本；核对 key 不进 argv/日志、429 退避/脱敏。
- [ ] 记录与 JS 差异（若仅顺序/性能，已登记 DIV 则留档）。

### 5.4 M6 本地 Web 真实 E2E（补齐 M6-02/03）

- [ ] 本地（非 182）`richer-web --repo-root <树> --host 127.0.0.1` 指向真实 Supabase（只读账户或先只读请求）：
  - `/health`、`/`、`/experiments`、实验详情、signals/trades/ticks/profiles、`/api/hermes`? → 按 Gate 0 route-matrix 现役路由；
  - 验证 header/HTML/静态资源与 JS web 差异（静态/模板原样）；
  - 写操作依次单独验证（建虚拟实验、策略库校验、case collection 等）并留档；
  - X33/U 路由 404；DELETE 有数据实验 409 零删；`platform=gang` 400；`/api/api-status` 4 provider；
  - AVE/GMGN/apidance 真实只读探测（小样本）。
- [ ] 浏览器真实 DOM 冒烟（或用户指定验收）：核心页面可用、signals 页关键渲染/轮播/图；不把 web 起在 182。
- [ ] 不打印/不落盘 secret；日志 `logs/experiment-web-server-<date>.log` 检查无泄漏。

### 5.5 Live canary 与回滚演练（补齐 M5-01/02、M7-04）

- [ ] 按 `docs/live-acceptance-runbook.md` §2/§3/§4b 的 0.001 BNB 最小闭环，在**独立 canary 实验 + 独立执行器钱包**验证 Rust live（买/卖/实收/对账/链上核对/重启恢复/失败路径/手工交易队列/毕业处理）。
- [ ] SIGINT/SIGTERM：若已实现，演练优雅 stop；否则按用户裁定用 `--max-runtime-ms` 演练并记录非优雅 kill 风险（runbook §2.7）。
- [ ] 回滚演练：按 runbook §2.7 清单在非 live/独立 canary 上从 Rust 停→切回 JS，记录每一项结果；确认无删行、无重复/丢交易、无锁冲突。
- [ ] 演练产物归档（报告 + 实验 id 清单；实验行保留）。

---

## 6. 活跃面 / 未迁移模块冻结核对

- [ ] 运行 `runbook §4.2` 的零依赖 grep 命令，逐条分类命中（Gate0 fail-fast 文案 / 默认投影 / 测试 / 实际生产实现）；**确认生产路径无叙事/Jev v1/gang/legacy preBuy/GMGN 默认关服务/OPB/新闻监控实现依赖**。
- [ ] 确认 Gate0 E1/E5/E6/E7/E8/E3/E4/E2b 判定与 fixtures（`eng-gate0-*` 17 个 + `eng-live-observation-001` + `eng-gate0-e8-observation-exception-ok` + `eng-gate0-positive-u3-observation-signals` + `eng-live-default-projection-zero-call-002`）全部通过。
- [ ] 确认 FA 默认字段持续保留：`narrativeRating/narrativeRounds/narrativeRetryDue/narrativeCategory`（null 默认）、`cheatFamousDominance*` 等模板键（B1 修复回归）；metadata `gmgnCheck:null`/`preBuyCheckFactors` 空投影。
- [ ] 确认 `active-surface.md` 与 Lead B3 的 ObservationSignalService 口径冲突已同步（当前文档不一致，见 runbook §6）。
- [ ] 确认 `portfolio` 主路径在范围内（非剔除）且 M6 消费/账本残余已列档（ledger `engine.portfolio partial`）。
- [ ] 确认 web 停用路由 X33/U 404、gang 400、DELETE fail-closed、api-status 4 provider、`/api/events` 去叙事 enrich 等 DIV-M6 项保持。
- [ ] 冻结资产：JS 冻结 tag（建议 `js-freeze-oracle-<日期>`，用户定名）、`package-lock.json` sha、`config/rosters/*` sha、策略包版本摘要、JS 全量测试基线记录；文档归档清单；不删 JS 源码。
- [ ] 入口退役/重定向方案已写并获批（当前只列计划，本任务不改 JS/Rust 代码）。

---

## 7. 182 只读预检脚本

见 `gates/m7-final-runbook.md` **附录 A**（草案；只读：git HEAD/祖先/干净、进程与 cwd（Node/Rust 双查）、锁文件/pid、回测 DB 状态（复用 `scripts/tmp-check-running-backtest.cjs`）、部署树文件存在性/权限；**不打印 secret、不写 DB、不杀进程**）。**本轮未在 182 执行**。

---

## 8. 本轮执行汇总（诚实记录）

- 已实际跑通（本地零网络/零 DB）：离线构建 `richer-cli`/`richer-web`、当前二进制 usage/status/未分派子命令实测、注册表版本 `PT333/FP183/SPT8`、`check-m5-coverage`、`check-m2-coverage`、`sync-m3-tools-specsha --check`、`_test_rust_parity_compare`、`_test_rust_parity_compare_backtest`、`record-backtest --check`（165）、`record-backtest-rows --check`（9）、`record-backtest-idscript --check`（4）、`record-backtest-gate-replay --check`（2）、`_test_rust_parity_record_backtest_rows`（后 5 项借用外部 `NODE_PATH` 提供 dotenv）、`cargo test --workspace --offline`（**1956 passed / 0 failed / 3 ignored**，224 result lines；测前临时提供未跟踪 `config/strategy-packs/trading-standard-v1.json`，测后已删）、`RUSTFLAGS="-D warnings" cargo check --workspace --tests --offline`（exit 0，0 warning）。
- 本轮因环境前提未完成：`record-m5-engine-fixtures --check`（缺 `decimal.js`）；其余依赖完整 `node_modules` 的 web/M3/M4/M1 录制器与 JS 测试；`cargo test --workspace` 结果见 §1 #19 / §2。
- 未执行：任何 182 操作、真实外网/DB/key、回测/实验、Jev 调用、npm 安装。
- 结论：**本清单不得被解读为 Gate 7 通过或 Gate 1–6 已批准**；冻结前须按 §2–§6 逐项完成/留档，并按 runbook §3 由用户裁定“可接受遗留”。
