# richer-js 后端 Rust 迁移（M0 基座 → M1–M6 推进中）

> 完整方案：用户已批计划存档于对话计划文件；本目录是迁移过程资产与台账单一入口。
> 最后同步：2026-12-25（UTC；M4 QA 阻断修复分支 `fix/m4-prod-adapters-b1b5` @ `db78850f6`，基线 main `b7fe91317`；事实源：`git log`、`gates/qa-*.md` 最新结论、`rust/fixtures/**` 实际文件、`divergence.json`、`active-surface.md`）。

## 现状一览

| 里程碑 | 状态 | 关键证据 / 说明 |
|---|---|---|
| M0 基座/现役面盘点/团队/对拍框架/工具链 | **已完成 · Gate 0 已审批（2026-12-24）** | baseline `093732b3`；11 crates 骨架；compare 工具；pointType 29 / sellPointType 7 / 门臂 119 / FA 键 490 / 路由 204 / JS 测试 491 |
| M1 纯计算内核（strategy/core/fa） | **进行中 · 全部切片 QA PASS，待用户 Gate 1 审批** | T1/T2 PASS（`d05bf52a`，1578+564 cases）；T3 PASS（`04c6d535`，331 cases/6 jsOnly）；core leaves PASS（`33221b3f`：jsnum 6008 / launch-price 228 / shared 19 / monitors 37）；FA T4a–T4i **全部 QA PASS**（490 键，182 fixtures/34082 ops/5974 expects；T4i 复验 2 PASS `3356c2b4`/报告 `1f315a97`；Q5 full 2.24×/fast 3.68×/cheap 2.88×）。T4d 已按 2026-12-25 daily sybil roster 更新重录（**823 主名单 + 6 manual = 829**，`2dc88c559`；替代先前 831 录制）；全 workspace 测试 1676 passed / 0 failed / 3 ignored（cargo test --workspace --offline）；仅 M0 经用户 Gate 审批，M1 待 Gate 1 |
| M2 回测引擎闭环 + 跑批切换 | **进行中 · T2/T3/T4 复验 2 PASS；T5/T6/T7 复验 3 PASS（已交付切片）；M2-T9 独立覆盖 fixtures QA PASS（范围限定，165 fixtures；完整 M2-T9 Gate 仍 INCOMPLETE）；M2 production CLI/BacktestEngine 装配已交付（IN_QA 未 PASS）；compare.cjs backtest 扩展已交付（QA 范围限定 PASS；N1–N8 非阻断已修；182 大窗/整引擎 Gate 仍未完成，不构成 M2 Gate 完成）；待 Gate 2** | specs QA PASS（backtest-engine 当前 sha `fb8e4d8e…`〔92cfb1422 prod CLI anchor docs〕；tick-cache-writebuffer-stats sha `c2d59be4…`）；第一批 PASS（`b9c53255`/报告 `195b815a`，34 fixtures/60 tests）；第二批复验 3 PASS（`570672b8`/报告 `b851982a`，131 targeted tests；workspace 1299 passed）。**T2/T3/T4 复验 2 PASS**（`01da182ca`/报告 `qa-m2-t2-t4-reverify2.md`；B1–B5 保持闭合，B2 累计 `maxTickRows` 回归 + N1 `build_load_config` raw `maxTickRows` 闭合；独立 31/31 probes；产品回归 62 suites 553 passed/0 failed/2 ignored；`m2_t8_cli` 16 passed；T4 骨架 PASS）。**T5/T6/T7 复验 3 PASS（已交付切片）**（`ec043f56a`/报告 `qa-m2-t5-t7-reverify3.md`：F1–F7 闭合、T6/T7 PASS、FP retry 状态机全链 + 真实 U1 门层 fixture 通过；**F8 后续修复 `cde1ed161` 已合并**〔未独立再 QA，非阻断边缘 parity〕；**44 QA reverify probes 已落地测试** `5cf8296eb`（`m2_qa_probes.rs`；无独立 QA 报告复验）；非阻断残余：TPA active 未可端到端验证〔注册表无 active tpaCheck 类型、runtime 未注入 `token_profiles`、无 e2e fixture〕、交付专项测试残余 R2/R3/R4 + U1 端到端、T7 stats/CLI/DB sink 残余、T5/T6/T7 专项 fixtures/coverage 缺）。**M2-T9 小切片 PASS（诚实 INCOMPLETE_DIFF）**（`qa-m2-t9-oracle-verification.md` + 复验 `qa-m2-t9-oracle-reverify.md`〔对象 `83daede28`，报告 `9a3f2cb89`〕：N1–N7 闭合；7 base fixtures）。**M2-T9 独立覆盖 fixtures PASS（范围限定）**（`095fe9a95`/合并 `5f1b7b868`；QA `5938d0ac2→0c2839db1` 报告 `qa-m2-t9-coverage-verification.md`；**165 fixtures = 29 bt-pt / 8 bt-spt〔7 sellPointType + active-fallback〕/ 119 bt-arm / 2 bt-key / 7 bt-t9**；`m2_t9_fixtures` 16 passed/0 failed/0 ignored；`m2-coverage-report.json` `status=COVERAGE_PASS_FULL_T9_INCOMPLETE`、`pass=true`、`coverageComplete=true`、**`complete=false`/`fullGateComplete=false`/`fullGateStatus=INCOMPLETE`**；独立/all-M2/union **29/7/119/490 diff=0**；registry PT333/SPT8/FP183/CF1/AF3/BPF3 OK；N1–N8 非阻断）。**完整 M2-T9 Gate 仍 INCOMPLETE**：182 大窗 warm+frozen、每 pointType/arm 完整 ReplayEngine tick→snapshot 重放、真实 M1-T4+M3+M5 端到端 Gate、完整 IdKind/idScript 录制、T5/T6/T7 行级完整场景 fixtures 未做；3 条 knownDifferences（M2-T9-KD-STATUS/BLOCKCLOCK-RAW/IDSCRIPT）待 Lead 裁定。**M2 production CLI/BacktestEngine assembly 已交付**（`1c86c8288`→合并 `92cfb1422`；替换 `SkeletonEngine`；真实 PostgREST/tick cache/三通道/graduation/TPA/ReplayEngine/WriteBuffer/stats；`rust/crates/richer-backtest/src/prod.rs` + `rust/crates/richer-cli/src/backtest_prod.rs` + `m2_cli_prod.rs` 14 tests）——**独立 QA 进行中（IN_QA，未 PASS/无 QA 报告）**。**compare.cjs backtest 对拍扩展已交付**（`e8d46e182`→合并 `3ff06700e`；`compare-backtest.cjs` + `compare.cjs --module backtest` + `_test_rust_parity_compare_backtest.cjs` 19→26 checks + samples 6 文件 + README）——**独立 QA 范围限定 PASS**（报告 `docs/rust-migration/gates/qa-m2-compare-backtest-verification.md`；N1–N8 非阻断已修于 `fix/compare-backtest-hardening`；**182 真实大窗/整引擎 Gate 对拍仍未完成，不构成 M2 Gate 完成**）。T8 跑批器已有（`m2_t8_cli` 16 passed）。**待**：M2 production CLI/BacktestEngine assembly 独立 QA、完整 T9 Gate、TPA active、交付/专项 fixtures/coverage、T7 残余、F8 复验、knownDifferences 裁定、specSha 漂移清理；Gate 2 待用户审批 |
| M3 市场分析 + 策略迭代工具链 | **进行中 · 核心分析 + 全部工具批 + T13 均 QA PASS；待用户 Gate 3 审批** | 7 份规格 QA PASS（point-type-routing `431b5064` / tpa-sell `ce54a2c8` / buy-point `ce7ca95f` / cheat `3e9ff271` / factor-checks `91727f08` / wallet-profile-scoring `4565dcfa` / analysis-tools `7e5dfa14`）。PASS 实现：point-type-routing（`269b3b42→6c6d6700`/`019681a7`）；TPA/sell-gate 复验 2（`d2ac71ec`/`b53b1594`）；buy-point 复验 3（`544d99eb`/`f51047fa`）；cheat 复验 4（`544d99eb→b02e7bd0→6d2a5129`/`1f89ae8a`；9 文件/29 fixtures/595 ops/16 jsOnly）；factor-checks 复验 2（`27ceeeec→0ae868f2`/`2c0c1f4e`；11 文件/47 fixtures/1947 ops/1 jsOnly）；wallet-profile-scoring 复验 2（`f06d7c9b→e644b953`/`1014fdf2`；14 fixtures/21 cli/20 tickCache；462 ops/454 runnable+8 jsOnly；DIV-M3-WALLET-004..011 `24585387`）。**tools 全部批 QA PASS**：delivered subset 复验 4（`20189ac7→0f214162→56678e1a→f01cb335`/`8d11096b`；7 文件/234 ops/6 CLI cases）；batch2 复验 2（`2bf797e9`；6 文件/79 ops/53 cases）；batch3 复验 3（`8b4cbf746`/`90f263c07`；B1 Unicode 16.0 表闭合、N2 闭合）；T9 case-sync（`7d91508d0`；实现 `bef0f9180`/合并 `0eeb609dd`；报告 `fe80f43d4`；18 cases，case_collection core+CLI，DIV-M3-CASE-001）；T7 GMGN（`82987ec7e`；实现 `2f731f6af`/合并 `15a708527`；报告 `23906a68b`；31+25 cases，gmgn_client）。**T13 daily/scan-copy QA PASS**（B1 修复 `87cef3022`/合并 `0223777f0`；初验 `4135c0c92` FAIL B1 → 复验 `59f56c837`/报告 `qa-m3-t13-daily-reverify.md` PASS；scan-copy/sybil/machine roster/daily_parse；新 4 fixtures + roster_pure 40 + daily_parse 35）。**tools 现 24 文件/535 ops/535 expectIds/180 CLI cases**（全部工具已迁，index 与磁盘一致；specSha `6e7931f6…`〔v7 追加 §9 真实传输交付索引后当前 spec 文本 sha 变化，fixture specSha 仍锁 v6 语义基线，待 Gate 3 前统一重录〕）。**真实 PostgREST/DB 传输切片已合入 main `4f65b1e96`（原 `feat/m3-real-transport-readonly`）**：`richer-cli::prod_gateways` 共享 `ProdStore`（仅 service-key env `SUPABASE_URL`/`SUPABASE_SERVICE_KEY`，safe `curl -K` 0600）+ 15 个命令/13 模块真实 gateway（scan-unknown / build-token-profiles / noconv / cheat-regression / buy-point signals+build-set / exp-types+window / backtest-token-case 读路径 / golden-dog-miss / scan-copy / build-wallet-profiles / machine-roster / gmgn 两工具 DB 半边）；`m3_prod_gateways.rs` 25 loopback tests；**剩**：clone-experiment/exp-cleanup/exp-cleanup-legacy/strategy repo/case-sync 写库、backtest-token-case `create_experiment`、GMGN 外部 HTTP 传输（详见 spec §9）。**待**：W4 web 尚未切共享 `richer-analysis::case_collection`；T13 非阻塞残余（gzip 字节差/错误文案/OQ-7 run-daily 不迁）；独立 QA 报告 `qa-m3-real-transport-readonly-verification.md`（PASS 范围限定）；写库工具真实传输；Gate 3 待用户审批 |
| M4 采集与实时数据链路 | **进行中 · collector-core + external-market 均 QA PASS；M4 生产 adapter 已合入 `cac308afb`（QA FAIL B1–B5），B1–B5 修复已合入 main（`db78850f6`），待独立 QA 复验；Gate 4 待用户审批** | collector-core 规格 PASS（`70e75bed`）、实现复验 2 PASS（`51c1c5e4`/`5c6a3724`，167 fixtures/1998 ops/479 expectIds/1 jsOnly）；external-market 规格 r4 PASS（sha `c8e653cd…`）、实现复验 2 PASS（`fa2fad3e`/`60c5d221`；B1–B4 closed；fixtures 8 文件/453 cases；core Decimal 1614 fuzz vectors + 13,753 oracle 0 mismatches；workspace 789 passed）；large replay 1500 manifest 已登记（合成确定性，N14 非阻塞）。**M4 生产 adapter 已合入 `cac308afb`**（`feat/m4-prod-adapters` 原 `ac60d4128`）；独立 QA 报告 `qa-m4-prod-adapters-verification.md` 判 **FAIL（scope-limited）B1–B5**；B1–B5 + 低风险 N/测试盲区修复在 `db78850f6` 已合入 main（详见 README 交付附录与 collector-core §15.4），**待独立 QA 复验**（不标 PASS/不构成 Gate 完成）。**待**：真实 ANKR WSS/HTTP/ethers 独立复验、引擎桥接/外盘事件泵接线、182 影子对拍；`$jsDecimal` 未合入 core codec（N2）；N14 边界确认；Gate 4 待用户审批 |
| M5 交易引擎 / 实盘执行 | **进行中 · specs + core/traders/orchestration/live slice + M5-T9 harness/coverage（207）+ M5 生产 adapter/CLI 均 QA PASS；M5 prod follow-up `db2d5acc0` QA FAIL（B1/B2 dotenv parser parity）；纯 Rust secp256k1 签名 WIP 未提交；Gate 5 待用户审批** | 规格 QA PASS：abstract-engine-mechanisms r5（当前 spec sha `ec0bb51e…`）/ traders-live r3（`c3caf31b…`）/ external r4（`c8e653cd…`），`a3342139`（O-15 CLOSED）。**engine core slice PASS**（`63d6098d→86701f3b`/`eb2577d6`；131 tests）；**traders-live slice PASS**（`b4187795→e263a6a8→73e8b984`/`7d9b194d`；B1–B7 closed；engine 309 tests/workspace 1241）；**orchestration slice PASS**（`03703df2→7fd76a85`/`a6073115`；B1–B5 closed；engine 324 tests/workspace 1268）；**live/manual/recovery slice PASS 复验 2**（`a0e2144d`；报告 `qa-m5-live-slice-verification.md` §7；B1–B4 closed；engine 409 passed/0 failed/0 ignored）。**M5-T9 harness/coverage 复验 PASS**（`6a92c8b88→71b8ed571/cea21e63a`；报告 `qa-m5-t9-harness-reverify.md`〔基线 `855933b96`〕；**207 engine fixtures = 188 JS-oracle 生成 + 19 rust-spec**〔17 gate0 + e9 + default-projection-002〕；coverage diff=0 **29/7/119/490**；`richer-engine` 442/442；3 JS 测试债修复；N1–N6 非阻塞 + 报告 §7 未录族/覆盖边界）。**M5 生产 adapter/CLI PASS**（`87a1319d0` 初验 FAIL B1/B2 → 修复 `24bc63ecd`/合并 `855933b96`；复验报告 `qa-m5-prod-adapters-reverify.md`：B1/B2/N1/N2/N3/N5 闭合；N1 取舍=动态 GateServices flags；N4 SIGINT/SIGTERM 非阻塞；真实 ANKR WSS/外盘 watcher、secp256k1 签名、真实端到端集成仍显式 fail-loud 缺口）。**M5 prod follow-up `db2d5acc0` QA FAIL**（`qa-m5-prod-followup-verification.md`，合并 `16eefe20e`/`014e7b80f`：动态 `GateServicesFactory` 部分 PASS〔164/164 组合 + 服务字段 + 配置透传 + 零 I/O〕；**B1** dotenv 未引号值 `#` 未截断 → 真实 `config/.env` `ENCRYPTION_KEY` Rust 27 vs Node dotenv 16.6.1 26 字符；**B2** dotenv 解析器 11 项边界 parity 差异；N1–N4 非阻塞；须修复 + QA 回归后再判 PASS；修复分支 `fix/dotenv-parity` 同步时无提交改动）。**在途（未交付）**：M5 纯 Rust secp256k1 签名 WIP 未提交——`feat/m5-secp256k1-signer`（worktree `/private/tmp/rm-m5-signer`，HEAD `d0d7b8bd7`，dirty worktree 无 commit；`signer.rs`/`crypto.rs`/`trader_factory.rs`/tests 等）。SIGINT/SIGTERM（N4）仍未实现。**待**：修复 follow-up B1/B2、完成真实 WSS collector/外盘 watcher、纯 Rust secp256k1 签名、真实端到端集成、SIGINT；`eng-*` 未录族（legacy-signing/balance-settle/quirk-base-trader/tx-seen-receipt/div-safety/recover-live-restore，仅 Rust 单测）；OQ-M5-16 OPEN；182 大 fixture；M5-T9 N1–N6 与既有非阻塞；Gate 5 待用户审批 |
| M6 Web 后端 | **进行中 · W1–W8 全部 QA PASS（W8 447），待用户 Gate 6 审批；W8 N3/N4/R1/N6 非阻塞残余** | 规格 QA PASS 复验 3（sha `50aab9aa…`，报告 `8361b4b5`；当前 spec sha `825636e7…`）；ave-api-client rv1 QA（sha `de8942c1…`）；**DIV-M6-001..012 已登记**；route-matrix 204（W 163/U 7/D 1/X 33）。**PASS**：W1 复验 4（`4407ac70`/`f5e85280`；8 文件/324 cases）；W2 复验 4（`4e65d1732`/`1d3fa9d45`；6 文件/282 cases）；W3 复验 3（`73d30e5bf`/`a78cfda93`；3 文件/505 cases）；W4 复验 2（`1b9450227`/`416f2ca93`；3 文件/264 cases；B1/B4/B5 closed）；W5 复验（`7e07418c7`/`8b4cbf746`；7 文件/223 cases）；W6（`3dac398a2`/`b0115ebed` 含 §9；9 文件/78 cases）；W7（`2ace187c2`/`f6a38b66d`；6 文件/171 cases；12 路由）；**W8 复验 PASS**（N1/N2/N5–N7 修复 `c69126b28`/合并 `24c0753e6`；报告 `96860206b` `qa-m6-w8-reverify.md`；W8-N1 10 HTTP+4 service 反例、W8-N2 `CurlAveHttp` 安全硬化、N5/N6/N7 闭合；9 文件/**447** cases；30 路由；回归 173 tests；recorder 全切片逐字节一致）。**W1–W8 合计 51 文件/2294 cases**；残余 W8-N3（`1e400` 4 例）/W8-N4（`/api/wallet/query` 串行）/W8-R1（嵌套对象参数父键空白 trim）/W8-N6 合成域残留非阻塞；W1/W2/W4/W5/W6/W7 其余非阻塞与 spec 文本同步待 Gate 6 前收口 |
| M7 收尾与 JS 冻结 | **未开始** | — |

- **已登记 fixtures**：`rust/fixtures/` 小 fixtures **750 文件**（14 个 meta 文件不入表：11 个 `index.json`〔含 `backtest/M2-T9/index.json`〕 + `backtest/fixture-index.json` + `collector/external-market/large-manifest.json` + `engine/coverage.json`）；统计 **12,737 fixtureCount / 42,212 ops / 111,242,824 bytes**；FA 182 / web w1–w8 51 文件 2294 cases / tools 24 文件 535 ops 535 expectIds 180 CLI cases / engine **207**（188 JS-oracle + 19 rust-spec；17 gate0）/ M2 backtest **178 文件 207**（旧 6 文件 35 + M2-T2/T3/T4 7 文件 + **M2-T9 165 文件** = 29 bt-pt / 8 bt-spt / 119 bt-arm / 2 bt-key / 7 bt-t9）/ 其余见 `fixture-index.json`。`pendingWipFixtures` 为空；large fixtures 仍 2 条（external-market-large-replay-1500、bt.tick_cache.sample_js_base）。
- 语义基线：`093732b3`（tag `rust-migration-base-20261224`，见 `ledger.json`）。
- 当前注册表版本快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
- 注意：仅 M0 经用户 Gate 审批；M1–M6 均**不是 approved**；T5/T6/T7 PASS 为**已交付切片**（残余缺口见台账）；M2-T9 独立覆盖 fixtures 为**范围限定 PASS**（`m2-coverage-report.json` `complete=false`/`fullGateComplete=false`/`fullGateStatus=INCOMPLETE`），不构成 M2 Gate 2 或完整 M2-T9 Gate 验收；M2 production CLI/BacktestEngine 装配（`92cfb1422`）**IN_QA 未 PASS**、compare.cjs backtest 扩展（`3ff06700e`）**QA 范围限定 PASS**（非阻断 N1–N8 已修；`m2-coverage-report.json` 仍 `fullGateComplete=false`/`INCOMPLETE`）；M5 prod follow-up `db2d5acc0` **QA FAIL B1/B2**（dotenv parity，须修复+QA 回归）；F8 小修 `cde1ed161` 未独立再 QA（见 `ledger.json` 的 `gatesDetail` / `blockers` / `workingTreeWip`）。
- 并行分支/在途：`feat/m2-t9-coverage-fixtures`（`095fe9a95` / 合并 `5f1b7b868`）已合入并 QA PASS（范围限定）；`feat/m2-cli-prod`（`1c86c8288`→合并 `92cfb1422`）已交付、**独立 QA 进行中（IN_QA，未 PASS）**；`feat/parity-compare-backtest`（`e8d46e182`→合并 `3ff06700e`）已交付、**独立 QA 范围限定 PASS**（`qa-m2-compare-backtest-verification.md`；N1–N8 非阻断已修于 `fix/compare-backtest-hardening`；不构成 M2 Gate 完成）；`feat/m2-t2-t4` 的 44 probes 已落地 `5cf8296eb`；`feat/m4-prod-adapters` 已合入 `cac308afb`（独立 QA FAIL B1–B5；修复分支 `fix/m4-prod-adapters-b1b5` @ `db78850f6` 待复验）；`feat/m5-secp256k1-signer`（worktree `/private/tmp/rm-m5-signer`）为**未提交 WIP（HEAD `d0d7b8bd7`，无 commit/合并/QA，未交付）**；`fix/dotenv-parity`（`/private/tmp/rm-dotenv-parity`）同步时无提交改动。此前 `feat/m2-t9-oracle`、`feat/m5-prod-adapters`（`24bc63ecd`→`855933b96` + `db2d5acc0`→`4f6f93e5f`，后者 QA FAIL B1/B2）、`feat/m5-t9-harness`、`feat/m3-t13-daily`、`feat/m6-w8` 均已合入 main。

### 当前阻塞与下一步

1. **M2 Gate 2**：等待用户审批；完成 M2 production CLI/BacktestEngine assembly 独立 QA（IN_QA）；compare.cjs backtest 扩展独立 QA 已范围限定 PASS（N1–N8 非阻断已修；182 真实大窗/整引擎 Gate 仍未完成，不构成 M2 Gate 完成）；推进完整 M2-T9 Gate（182 大窗 warm/frozen、每 pointType/arm 完整 ReplayEngine tick→snapshot、真实 M1-T4+M3+M5 端到端、完整 IdKind/idScript、T5/T6/T7 行级完整场景 fixtures）并裁决 3 条 knownDifferences；收口 TPA active、交付测试残余（R2/R3/R4/U1 e2e）、T7/N9/日志 N2；复验 F8 `cde1ed161`；清理 specSha 漂移与非阻塞残余。
2. **M1 Gate 1**：等待用户审批；清理 `core/t3-extra.json` 未接线与 spec/index `specSha` 漂移（point-type `ba4dd47b` vs `daa2b6f4`；backtest index `663febc2` vs current `fb8e4d8e`）。
3. **M3 Gate 3**：等待用户审批；真实 PostgREST/DB 只读传输切片已交付（`feat/m3-real-transport-readonly`，未合并/待 QA，见 `specs/tools/analysis-tools.md` §9）；剩余写库工具（clone-experiment/exp-cleanup/strategy repo/case-sync/btc create）/GMGN HTTP 待接；W4 web 切共享 `case_collection` 核心；收口 T13 非阻塞残余。
4. **M4 Gate 4**：等待用户审批；落地 `feat/m4-prod-adapters` 未提交 WIP 并 QA 真实 ANKR WSS/HTTP/ethers adapter；`$jsDecimal` 入 core codec（N2）；N14 边界确认。
5. **M5 Gate 5**：等待用户审批；修复 M5 prod follow-up QA FAIL B1/B2（dotenv 解析器对齐 Node dotenv 16.6.1 + 真实 `config/.env` 全键与 11 项边界回归；`fix/dotenv-parity`）；完成纯 Rust secp256k1 签名（`feat/m5-secp256k1-signer`）、真实 ANKR WSS/外盘 watcher 传输、真实端到端集成、SIGINT/SIGTERM；补录剩余 `eng-*` 族与 182 大 fixture；关闭 OQ-M5-16；清理 M5-T9 N1–N6 与既有非阻塞。
6. **M6 Gate 6**：等待用户审批；处理/留档 W8-N3/N4/R1/N6 残余；清理 W1/W2/W4/W5/W6/W7 非阻塞项与 spec/README 文本同步。

## 目录

```
rust/                         Cargo workspace（11 crates）
rust/crates/richer-core/      比较器 / Decimal 方案A / 纯模块 / jsnum / launch-price / 共享叶子
rust/crates/richer-strategy/  ConditionEvaluator / StrategyEngine / point-type routing / gate0 / constants / strategy tools pure
rust/crates/richer-fa/        FourMemeFactorAggregator 490 键（T4a–T4i）
rust/crates/richer-analysis/  buy-point / TPA / sell-gate / cheat / factor-checks / wallet / tools libs（含 copy_scan/roster）
rust/crates/richer-backtest/  TickCache / WriteBuffer / Stats / Hourly / 跑批器 / BacktestEngine（T2–T4 PASS；T5/T6/T7 PASS 已交付切片；M2-T9 独立覆盖 165 fixtures 范围限定 PASS，完整 T9 Gate INCOMPLETE；prod.rs 生产装配已交付 IN_QA）
rust/crates/richer-collector/ collector-core / external-market（WSS / resolver / writer / backfill / 外盘）
rust/crates/richer-engine/    AbstractTradingEngine core/traders/orchestration/live slices + M5 prod adapters/CLI PASS + M5-T9 harness（207 fixtures）；prod follow-up db2d5acc0 QA FAIL B1/B2；纯 Rust secp256k1 signer WIP 未提交
rust/crates/richer-web/       Web 后端（M6：W1–W8 全部 PASS；W8 447 cases）
rust/crates/richer-cli/       CLI / 跑批器 / M3 analysis-tools（24 files/535 ops/180 CLI cases 全部 PASS）/ M5 engine CLI PASS / M2 production CLI/BacktestEngine 装配（92cfb1422；14 tests；IN_QA 未 PASS）
rust/crates/richer-{config,supabase}/ 配置与 PostgREST 纯逻辑
rust/fixtures/                已登记小 fixtures 750 个文件（进 git；严格核对见 fixture-index.json；14 个 meta 文件不计；pendingWipFixtures 空；M2-T9 165 个新登记）
docs/rust-migration/
  README.md                   本文件
  active-surface.md           现役功能面 + 停用模块剔除清单（Gate 0 审批）
  pointtype-arm-matrix.json   全量 pointType / 判据 / 门臂 / 因子键 覆盖单一真相源
  route-matrix.json           全量 Web 路由清单（M6 对照，204 条）
  test-matrix.json            491 个 JS 测试的 M0 初分类 + rustTestFiles（新测试文件/QA 计数）+ 当前 migrationProgress / blockers / nextSteps
  ledger.json                 模块↔crate↔状态↔QA 报告↔commit 台账（19 modules）
  divergence.json             迁移期间 JS 语义/安全偏离登记（DIV-M1/M2/M3/M4/M5/M6-*；含 DIV-M3-WALLET-004..011、DIV-M3-TOOLS-003/004、DIV-M3-CASE-001、DIV-M6-001..012）
  fixture-index.json          小 fixtures 全量登记（750 文件 path/sha256/bytes/keyCount/…）+ 大 fixture 路径/sha + pendingWipFixtures（空）
  specs/                      JS 语义规格（rm-js-archaeologist 产出）
  gates/                      各阶段 QA 报告与 Gate 审批留档（md 101 份，其中 qa-*.md 94 份；含 pm-sync-20261225.md、-r2.md、-r3.md、-r4 报告与 M0/M1 报告；另 2 份 coverage json）
  design/                     crate 依赖归属裁定（O-15 CLOSED）
  tasks/                      M1 任务卡
plugins/rust-migration/       Agent 团队定义（rm-lead/pm/js-archaeologist/rust-dev/integration-dev/qa/live-ops）
scripts/rust-parity/          JS↔Rust 对拍工具与各切片 fixture recorder/harness
```

## 常用命令

```bash
# 本机/182 工具链（已装 rustup minimal stable）
source "$HOME/.cargo/env"

# Rust 工作区测试（零 DB 零网络）
cargo test --manifest-path rust/Cargo.toml --workspace --offline
cargo test --manifest-path rust/Cargo.toml -p richer-core -p richer-strategy -p richer-fa --offline
T4G_INTEGRATION=1 T4H_INTEGRATION=1 T4I_INTEGRATION=1 \
  cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline
cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-cli --offline
cargo test --manifest-path rust/Cargo.toml -p richer-backtest --test m2_t9_fixtures --offline  # 16 tests (QA PASS 095fe9a95)
cargo test --manifest-path rust/Cargo.toml -p richer-backtest --test m2_qa_probes --offline  # 44 probes landed 5cf8296eb
cargo test --manifest-path rust/Cargo.toml -p richer-cli --test m2_cli_prod --offline  # 14 tests delivered 92cfb1422 (IN_QA; not verified at r4 sync)
cargo test --manifest-path rust/Cargo.toml -p richer-analysis -p richer-cli --offline
cargo test --manifest-path rust/Cargo.toml -p richer-collector --offline
cargo test --manifest-path rust/Cargo.toml -p richer-engine --offline
cargo test --manifest-path rust/Cargo.toml -p richer-web --offline

# M5-T9 coverage 门（29/7/119/490 差集 = 0）
node scripts/rust-parity/record-m5-engine-fixtures.cjs --check
node scripts/rust-parity/check-m5-coverage.cjs --report <tmp>

# M2-T9 独立覆盖 fixtures 录制器 / coverage 门（范围限定 PASS：diff=0 29/7/119/490；complete=false/fullGateComplete=false/fullGateStatus=INCOMPLETE）
node scripts/rust-parity/record-backtest.cjs --check
node scripts/rust-parity/check-m2-coverage.cjs --report <tmp>  # COVERAGE_PASS_FULL_T9_INCOMPLETE; 165 fixtures; N1–N8 non-blocking

# JS↔Rust 严格对拍比较器 + 单测
node scripts/rust-parity/compare.cjs --js js.json --rust rust.json [--abs-tol 1e-9] [--rel-tol 1e-9] [--json]
node test/_test_rust_parity_compare.cjs

# M2 backtest 输出对拍扩展（signals/trades/perToken/stats/门层五段；行匹配键+引用对账）—— 已交付 3ff06700e，QA 范围限定 PASS（N1–N8 非阻断已修；182 真实大窗/整引擎 Gate 仍未完成，不构成 M2 Gate 完成）
node scripts/rust-parity/compare.cjs --module backtest \
  --js js-output.json --rust rust-output.json [--ignore-volatile] [--ignore-row-order] [--json]
node test/_test_rust_parity_compare_backtest.cjs
# 样例：scripts/rust-parity/samples/backtest-compare/；详见 scripts/rust-parity/README.md

# 重新提取 pointType/判据/臂/因子键/路由/测试映射
node scripts/rust-parity/extract-matrix.cjs

# Rust CLI 骨架
cargo run --manifest-path rust/Cargo.toml -p richer-cli -- status
```

> 182 跑批/部署仍须遵守红线 15/16（checkout 硬断言 + 树内版本打印 + 完整性三条）；本地只读盘点，不跑重查询/不重编译。

## 严格对拍契约（不可放宽）

- 非浮点字段（bool/string/null/对象结构/数组顺序/门层三元组/拒绝码）：**逐位一致**。
- 浮点字段：abs/rel ≤ 1e-9（两侧实现：`rust/crates/richer-core/src/compare.rs` ↔ `scripts/rust-parity/compare.cjs`，各自单测锁定）。
- 数值边界：安全整数精确；**>2^53 整数走 abs/rel 容差**（~9e15 量级相对容差约 9e6，不保证精确，且 `JSON.parse` 即舍入）；**非有限值 fail-closed**（手写 `1e999` 解析为 ±Infinity：仅同号相等；NaN 与任何值含 NaN 不等；非有限≠有限）。合法 JSON 导出不含非有限数，详见 `scripts/rust-parity/README.md`。
- 参数校验：容差须有限非负数、`maxDiffs` 正整数；非法（Infinity/NaN/负数等）CLI exit 2 / API throw，不静默放行。
- **缺失字段 ≠ null**；对象键序无关、数组顺序敏感。
- 停用服务字段：按 JS 停用态默认值/空值迁移并纳入对拍。
- **pointType / 判据 / 臂全量迁移**：`active:false` 不是删代码的理由；M1/M3 必须逐类型/逐臂临时开启对拍（`pointtype-arm-matrix.json` 100% 覆盖：29 pointType / 7 sellPointType / 119 门臂 / 490 键）。
- 安全偏离：`divergence.json` 中 accepted-lead 条目（DIV-M1-CORE-001、DIV-M2-001..003、DIV-M3-002/WALLET-004..011/TOOLS-001..004/CASE-001、DIV-M4-001..003、DIV-M5-LIVE-001..003/CORPUS、DIV-M6-001..012 等）为唯一例外，须随台账留痕。

### Backtest 输出对拍扩展（compare.cjs `--module backtest`）

`scripts/rust-parity/compare-backtest.cjs` 在通用严格契约上增加 backtest 输出对拍：`signals`
（含 metadata 五段 `factorCheck`/`actFrontGate`/`cheatCheck`/`buyPoint`/`gateLayer`、`pointType`、
`sellPointType`/`sellGateLayer`/`sellDebounce`）、`trades`、`perToken` 逐票对账、`experimentStats`/stats、
`metrics`/`counters`。行级按稳定键匹配（signals=`token_address+created_at+signal_type+action+metadata.strategyId`，
trades=`token_address+trade_direction+created_at`，perToken 自动探测 token 键），默认仍校验行序；
`trades.signal_id`/`metadata.signalId` 经匹配信号对做引用对账。`--ignore-volatile` 为 opt-in 预设
（随机 id、`executed_at`、`calculatedAt`、`observation`、fixture 指令键等，**不含**虚拟 `created_at`），
exact 模式不得使用。用法/忽略清单/已知覆盖边界见 `scripts/rust-parity/README.md`。

**已知未覆盖/边界**：未在 182 真实大窗（w1~w4/金狗/大窗口）跑过全量输出对拍；不自动运行/录制回测，
仅比较已导出 JSON；自定义 section 需 `--config match`（未配数组严格按序）；`compare.rs` 通用契约未同步
backtest 扩展（本扩展为 JS 侧工具，未改 Rust 生产代码）。`m2-coverage-report.json` 的 fullGate 缺口状态
仍以 QA/PM 更新为准（本工具落地本身不宣称 182 大窗/整引擎 Gate 完成）。非有限数（`1e999`→Infinity）
fail-closed、>2^53 整数走容差、容差/参数校验拒绝非有限/负数/NaN、`diffCount`(实际总数)/`shown`(显示数)、
双侧悬空引用按 id 比较、json 模式拒绝 backtest 专属 flag 等细则见 `scripts/rust-parity/README.md`。

> 状态：`compare-backtest.cjs` / `--module backtest` / 19→26-check 测试 / 6 样例与 README 已随 `3ff06700e`（`e8d46e182`）合入 main；独立 QA 范围限定 PASS（报告 `docs/rust-migration/gates/qa-m2-compare-backtest-verification.md`；N1–N8 非阻断已修于 `fix/compare-backtest-hardening`）。**该 PASS 仅限 compare.cjs backtest 输出对拍扩展本身：182 真实大窗/每臂完整 ReplayEngine/整引擎 Gate 仍未完成（`m2-coverage-report.json` `fullGateComplete=false`/`fullGateStatus=INCOMPLETE`），不构成 M2 Gate 完成**。

## Agent 团队与审批

团队定义：`plugins/rust-migration/agents/`，手册：`plugins/rust-migration/playbooks/`。
流程：PM 任务卡 → JS 语义 spec → Rust 开发（独立 worktree）→ QA 独立验证 → Lead 签名 → **用户 Gate 审批** 后才进入下一里程碑。
红线：不自行改策略语义；不得以 `active:false` 裁剪判据/臂；实盘只 shadow 不写单；不把停用服务顺手重写；语义歧义升级用户。

## 已知遗留 / 待补项（非阻塞或待 Gate 确认）

1. **policy 8 个非门臂名**：`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster` —— 已在 point-type-routing spec §2.6.1 全部溯源，不再悬空。
2. **fixtures / spec sha 漂移**：point-type index `specSha256=ba4dd47b…` 为录制时 r2/r3 版本，当前 spec r4 为 `daa2b6f4…`；backtest index `specSha256=663febc2…`(v2.1) vs 当前 backtest-engine `fb8e4d8e…`（`92cfb1422` prod CLI anchor docs 更新后）；M2-T9 `index.json` 仅记 `versions`（PT333/SPT8/FP183/CF1/AF3/BPF3）与 `baselineCommit=093732b3`，无 specSha；engine fixtures 对应当前 spec `ec0bb51e…`（QA r5 基线 `fd138dc2…`）；external-market r4 `c8e653cd…` 同步；tools index 当前 spec v6 `6e7931f6…` 同步（T13 更新全部 24 fixtures sha/specSha）；web fixtures 记录当前 spec `825636e7…`（ave-api-client rv1 已随 W8 修复同步；W2 复验 4 已确认 spec 注记落地）。`rust/fixtures/backtest/fixture-index.json` 的 `pendingPm`/`status` 文本仍是录制时值（rust/fixtures 只读边界，PM 已在 `fixture-index.json` 登记其中 M2-T2/T3/T4 7 个 + M2-T9 165 个 fixtures）。
3. **core/t3-extra.json（87 fixtures）** 已录制但当前 Rust parity 测试未引用（待接线）。
4. **大 fixtures**：仅 `external-market-large-replay-1500`（182 远端 + `large-manifest.json`，合成确定性序列，非真实抓包，QA N14 非阻塞）与 `bt.tick_cache.sample_js_base`（182 模板路径）已登记；FA `fa-large-*`、collector-core `large/` 与 M5-T9 182 大 fixture 包尚未在 182 录制，不列入 `fixture-index.json`。
5. **各片非阻塞 QA 遗留**：M1 t3-extra 未接线；M2 T2–T4 残余（B2 调度模型残余、B3 缺 `block_number`/`log_index` raw Null、前序 N3–N12、13 项 fixtures 覆盖缺口、backtest index specSha 漂移）；M2 T5/T6/T7 残余（F8 小修 `cde1ed161` 已合并未独立再 QA、44 probes 已落地 `5cf8296eb`、retry 分类转 normal 边缘 parity、pointType raw update 顺序、markRebought/burst armed=true 未构 fixture、TPA active 三缺口、交付测试残余 R2/R3/R4 + U1 e2e、日志 N2、首 tick stall 直调 hooks、强平失败 ERROR 日志、T7 N9 时钟/ID 耗尽吞错、stats 内存账本、DB sink 未接、T5/T6/T7 专项 fixtures/coverage 缺）；M2 T9 独立覆盖残余（N1–N8 非阻断：commit 文案、check-m2-coverage 不校验子索引、gateArms 粒度、测试内 tamper 仅内存、check-m2-coverage 无 --check、硬编码计数、npm ci 环境前提；3 条 knownDifferences 待 Lead 裁定；完整 M2-T9 Gate：182 大窗 warm/frozen、每臂完整 ReplayEngine、真实端到端、IdKind/idScript、T5-T7 行级 fixtures 未做）；M2 production CLI/BacktestEngine 装配（`92cfb1422`；`m2_cli_prod.rs` 14 tests）**IN_QA 未 PASS**（未覆盖 182 大窗 warm/frozen smoke、TPA active 基线类型；旧 T7/N9/N2 残余以 QA 结论为准）；compare.cjs backtest 扩展（`3ff06700e`；19→26 checks）**QA 范围限定 PASS**（N1–N8 非阻断已修；未在 182 真实大窗/整引擎 Gate 跑全量输出对拍，不构成 M2 Gate 完成）；M3 cheat N 项、factor-checks N1–N3、wallet N1/N4–N6/N8–N10、tools batch2 §6.5 / batch3（spec 措辞残余，B1/N2 已闭合、安全正则子集/进程探针 fail-closed 按 DIV-M3-TOOLS-003/004 accepted-lead）、T9（W4 web 尚未切共享 `case_collection`、真实 PostgREST 传输占位）、T7 N1–N4、T13（gzip 压缩字节差、Node 栈/错误文案、已登记 `walletsStat` 数组边角、OQ-7 run-daily 不迁；CopyScanGateway/MachineRosterGateway 真实 transport 已交付于 `feat/m3-real-transport-readonly`（未合并/待 QA））；M3 真实传输切片（分支 `feat/m3-real-transport-readonly`，`prod_gateways` + 25 loopback tests；剩余写库/gmgn HTTP 缺口见 spec §9，待独立 QA）；M4 N2（`$jsDecimal` 未入 core codec）/N14（真实 adapter 未实现、large 合成序列）；M5 traders R8/R10/R12/R13、orchestration N1–N3、live slice 剩余非阻塞、M5-T9 N1–N6（`--case` 文档、`strict-key-order` 未实现、JS 门禁 `check-m5-coverage.cjs` 加固、浮点 spec 口径、harness 严格度、recorder `--out`、catch 静默）+ §7 未录族/覆盖边界、OQ-M5-16 OPEN、M5 prod follow-up QA FAIL B1/B2（dotenv 解析器 parity：B1 真实 ENCRYPTION_KEY 27 vs 26、B2 11 项边界；N1–N4 非阻塞；fix/dotenv-parity 无提交）、M5 prod N4（SIGINT/SIGTERM）+ 真实 WSS/签名/集成 fail-loud；M6 W1/W2 非阻塞（corrupt Huffman 文案、br DIV-M6-007、spec 文本、N28–N32）、W4 N1–N14（含 W4-B1 缺省注记）、W5 §5、W6-N1..N10、W7-N1..N12、W8 残余（W8-N3 `1e400` 4 例、W8-N4 `/api/wallet/query` 串行、W8-R1 嵌套对象父键空白 trim、W8-N6 合成域残留）；待在对应 Gate 前收口或留档。
6. **当前 WIP 边界**：主树 `HEAD 16eefe20e` 迁移代码/测试/fixtures 无未提交 WIP（主树另有既有未跟踪文件 `.claude/`、`config/strategy-packs/`、`src/market-analysis/cheat-result-mapper 2.js`、`src/market-analysis/entry-small-sell-bundle-exit 2.js`、`src/strategies/ConditionEvaluator 2.js`，未纳入本次同步）；已合入：M2-T9 独立覆盖（`095fe9a95`/`5f1b7b868`）、M2 production CLI/BacktestEngine 装配（`1c86c8288`/`92cfb1422`，IN_QA）、compare.cjs backtest 扩展（`e8d46e182`/`3ff06700e`，QA 范围限定 PASS）、44 probes（`5cf8296eb`）、M5 prod follow-up QA 报告（`014e7b80f`/`16eefe20e`，FAIL B1/B2）；未提交 WIP：`feat/m4-prod-adapters`（`/private/tmp/rm-m4-prod`，HEAD `d0d7b8bd7`，dirty）与 `feat/m5-secp256k1-signer`（`/private/tmp/rm-m5-signer`，HEAD `d0d7b8bd7`，dirty），均无 commit/合并/QA；`fix/dotenv-parity`（`/private/tmp/rm-dotenv-parity`）同步时 clean 无提交；在途/WIP 均不构成 PASS（详见 `ledger.json.workingTreeWip`）。
7. **Gate 状态**：仅 M0 approved（2026-12-24）；M1–M6 均未获用户审批（M1 Gate 1 / M2 Gate 2 / M3 Gate 3 / M4 Gate 4 / M5 Gate 5 / M6 Gate 6 全部待批）；M7 未开始。

## M4 生产 adapter 交付附录（2026-12-25，`feat/m4-prod-adapters` 已合入 `cac308afb`；QA M4 FAIL B1–B5 修复分支 `fix/m4-prod-adapters-b1b5` @ `db78850f6`，待独立 QA 复验）

- 已实现（`richer-collector`/`richer-supabase`/`richer-engine` prod re-export）：安全 `curl -K` 共享 HTTP 传输（`richer_supabase::curl_transport`）、JSON-RPC HTTP `RpcClient`/`HttpRpcProvider`/`CurlRpc`（完整 `ChainRpc` + `EvmRpc`，ANKR HTTP 路由；**TokenCreate 回填与 Flap QuoteSet 回放使用两套独立 provider/URL**，分别按 `tokenCreateBackfill.rpcUrl` / `quoteRate.backfillRpcUrl` 解析、互不覆盖）、纯 Rust RFC6455 `ws_protocol`、生产 WSS `ThreadedWsTransport`（`ws://` TCP / `wss://` openssl s_client，key 不进 argv/日志、严格证书校验、超时 watchdog/子进程清理）、`collector_host::CollectorRuntime` 生产 host 装配、外盘 `external_market::prod`（`AnkrWatcherClient`/`WatcherClientHandle` 复用同一传输，watcher tunables 透传）。
- **QA M4 阻断修复（`db78850f6`，不改 QA 报告原文 / `divergence.json`）**：B1 `slot0.tick` 改正确 word（`bytes[60..64]` int24 符号扩展）+ ethers 全字段向量；B2 全 ABI 解码路径 checked 长度/偏移/对齐/溢出且畸形返回 Err（无 panic/OOM）+ 全覆盖 malformed 向量；B3 外盘 URL 解析错误不再回显 URL，`host_of_url`/连接日志脱敏；B4 curl 失败仅按退出码映射固定文案（绝不回显 stderr）+ 畸形 URL/超时/连接拒绝/模拟 stderr 测试；B5 独立 quote/token-create backfill provider 路由（endpoint 矩阵 + 双 loopback 实测 + collector core 角色断言）。N 项：N1/N2/N3/N6/N7/N9(tunables)/N13/N14 已修，N4/N5/N8/N9(SubAck ClientEvent)/N11 留档；测试盲区 T1/T2/T3a/T8/T9 已由 committed 测试覆盖（含 wrapper 实测 argv + 子进程 reap、hostname mismatch 拒连、非法 UTF-8/掩码帧拒绝、runtime stop 顺序断言）。生产源码禁用模式 0 命中、无新 crate、`RUSTFLAGS="-D warnings" cargo check --tests` 0 warning。
- 测试：`rust/crates/richer-collector/tests/prod_adapters.rs` **35 passed**（新增 20 例，loopback/TLS/HTTP/录制帧）；`collector_units` 29 passed（新增 2 例）；`cargo test -p richer-supabase -p richer-collector -p richer-engine -p richer-cli --offline` **92 suites / 806 passed / 0 failed / 0 ignored**（含 `m5_prod_adapters` 29、`m5_engine_cli` 19）；`RUSTFLAGS="-D warnings" cargo check --tests` 0 warning。详细现状/安全审计/残余 N 见两份 M4 spec 的 §15 附录（collector-core §15.4、external-market r6）。
- 仍显式 fail-loud 的缺口：`richer-cli` `ProductionPortsFactory` 非 dry-run → `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`（引擎侧 FA/TokenPool/Callbacks 共享 + 主循环 pump 未接线）；`UnavailableExternalMarketFactory` → `WSS_TRANSPORT_UNAVAILABLE`（引擎 `ExternalMarketWatcher` trait 无事件泵出口）；secp256k1 签名不变；M4 Gate 仍未完成/待用户审批。

## M5 引擎 collector 宿主桥 / 外盘 watcher 事件泵交付附录（2026-12-25，分支 `feat/m5-engine-collector-bridge`，未合并/未独立 QA；不标 M4/M5 Gate 完成）

- **已接**：`richer-engine::abstract::collector_bridge`（共享 FA `SharedFa` + collector `FactorSink`/`EngineFa` 双向适配；有序 `CollectorHostOp` 队列把 TokenPool add/updatePrice 与 token_create/backfill/graduation/quote_set 回调在 `AbstractEngine::pump_host_cycle` 应用到引擎；共享 `WssEventWriter`/`SenderResolver` 端口；`CollectorRuntime` stop 拆分保持 `eventWriter → senderResolver → collectors` 红线且幂等；per-platform bridge collector 实现 engine `Collector` trait 含 pump/drain_host_ops/force_reconnect/stats/startTime/bnbUsd/lastMessageAt）；`richer-engine::abstract::live::adapters::prod::external_market`（`EngineProdExternalMarketWatcher` + `ProdExternalMarketFactory`，`pump()` 驱动 `WatcherClientHandle::pump`→`on_client_notification`/`handle_subscribed`→价格事件队列→引擎 `on_external_market_price`；`ExternalMarketWatcher` trait 增 `pump()`/`drain_price_events()` 默认空实现）；`richer-collector` `WatcherClientHandle::drain_subscribed` 修正订阅 ack 未喂 `handle_subscribed` 的接线缺口；`richer-cli::ProductionPortsFactory` 非 dry-run 真实装配 CollectorRuntime（fourmeme/flap/both，生产 WS/RPC/DB 工厂 + base `senderResolve`）与 `ProdExternalMarketFactory`；`RealRunLoop` 每轮 `EngineHandle::pump_host`。
- **消除的 fail-loud**：`ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 不再由生产路径返回（常量保留为历史占位）；`WSS_TRANSPORT_UNAVAILABLE` 仅 dry-run/显式 `UnavailableExternalMarketFactory` 占位保留。新增显式 fail-loud：`COLLECTOR_HOST_DB_CONFIG_ERROR`（缺/非法 Supabase 配置，不再静默 `UnavailableDb`）与 `COLLECTOR_HOST_PLATFORM_ERROR`（gang 等）。
- **测试与范围**：零真实外网/DB/真实 key/真实发单/182 影子；新增 `m5_collector_bridge`（5，FourMeme/Flap loopback WS 端到端 + 两阶段 defer wallet/SenderResolver WSS bridge + backfill 仅 wss_events + stop 顺序/幂等 + force_reconnect）与 `m5_external_watcher_pump`（2，loopback HTTP RPC + loopback WS 池级订阅/不订全局池/订阅 ack 重锚/恰 25% 回撤 mock 卖单）；`m5_engine_cli` 21（生产工厂零 I/O dry-run + 真实 host 装配/fourmeme-flap-both/缺 DB fail-loud/gang 拒 + RealRunLoop 每轮 pump_host）；三 crate 全量 **93 suites / 839 passed / 0 failed / 0 ignored**（临时复制未跟踪 `config/strategy-packs` 后清理）；`RUSTFLAGS="-D warnings" cargo check --tests --offline` 0 warning；新/改生产代码无 `unwrap/expect/panic/unsafe/SystemTime/.round()`；无新外部 crate（`richer-cli` 增加 workspace 内部 path 依赖 `richer-collector`）。6 项 tamper（stop 顺序/回调丢弃/pump 未调用/TokenPool op 未应用/外盘通知未喂/订阅 ack 未喂）均被 committed 测试捕获。
- **仍显式缺口（诚实留档，不伪装完整）**：`check_production_network_prereqs`（curl/openssl 预检）未接 CLI；collector `TickHooks` 仍 Noop（Rust 引擎无 live TPA `_onTickBuffered`/TxSeenSignal WSS 快速回执注入）；`SenderResolverHandle::wait_token_idle` 为即时检查且引擎未消费；TokenPool 桥镜像未与引擎存量恢复/淘汰同步；host ops 在 pump 末尾应用（同 pump 内跨表写序可能与 JS 同步回调略异；停机红线顺序已锁）；外盘 watcher 未接 `on_client_close/on_client_error` 结构化回调（仅错误日志）；同进程 stop 后重启未重开已 stopped 的 writer；`UnavailableExternalMarketFactory` dry-run live 初始化仍进入既有 degraded 日志。详档：collector-core §15.5、external-market §15 r7、traders-live §14；`divergence.json` 未改，M4/M5 Gate 仍未完成/待用户审批。
