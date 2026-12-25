# richer-js 后端 Rust 迁移（M0 基座 → M1–M6 推进中）

> 完整方案：用户已批计划存档于对话计划文件；本目录是迁移过程资产与台账单一入口。
> 最后同步：2026-12-25（UTC 2026-12-25T01:34Z；PM sync r5，事实基线 main HEAD `bd3c852eb`，含 M5 engine<->collector bridge merge `9958be24e` 与 M3 write transport merge `bd3c852eb`/commit `701086041`；事实源：`git log`、`gates/qa-*.md` 最新结论、`rust/fixtures/**` 实际文件、`divergence.json`、`active-surface.md`）。

## 现状一览

| 里程碑 | 状态 | 关键证据 / 说明 |
|---|---|---|
| M0 基座/现役面盘点/团队/对拍框架/工具链 | **已完成 · Gate 0 已审批（2026-12-24）** | baseline `093732b3`；11 crates 骨架；compare 工具；pointType 29 / sellPointType 7 / 门臂 119 / FA 键 490 / 路由 204 / JS 测试 491 |
| M1 纯计算内核（strategy/core/fa） | **进行中 · 全部切片 QA PASS，待用户 Gate 1 审批** | T1/T2 PASS（`d05bf52a`，1578+564 cases）；T3 PASS（`04c6d535`，331 cases/6 jsOnly）；core leaves PASS（`33221b3f`：jsnum 6008 / launch-price 228 / shared 19 / monitors 37）；FA T4a–T4i **全部 QA PASS**（490 键，182 fixtures/34082 ops/5974 expects；T4i 复验 2 PASS `3356c2b4`/报告 `1f315a97`；Q5 full 2.24×/fast 3.68×/cheap 2.88×）。T4d 已按 2026-12-25 daily sybil roster 更新重录（**823 主名单 + 6 manual = 829**，`2dc88c559`；替代先前 831 录制）；全 workspace 测试 1676 passed / 0 failed / 3 ignored（cargo test --workspace --offline）；仅 M0 经用户 Gate 审批，M1 待 Gate 1 |
| M2 回测引擎闭环 + 跑批切换 | **进行中 · T2/T3/T4、T5/T6/T7（交付切片）、T5/T6/T7 行级场景 fixtures、M2-T9 独立覆盖（范围限定）、M2 production CLI（复验）、compare.cjs backtest（复验）均 QA PASS（范围限定）；完整 M2-T9/M2 Gate 仍 INCOMPLETE；182 对拍与 IdKind/idScript 重放在途；待 Gate 2** | specs QA PASS（backtest-engine 当前 sha `bfcba535…`；tick-cache-writebuffer-stats sha `c2d59be4…`）；batch1 `b9c53255`；batch2 `570672b8`；T2/T3/T4 复验 2 PASS `01da182ca`（553 passed/0 failed/2 ignored；31/31 probes）。**T5/T6/T7 复验 3 PASS（交付切片）**（`ec043f56a`/`qa-m2-t5-t7-reverify3.md`；F8 `cde1ed161` 已合并；44 probes 落地 `5cf8296eb`；CLI 复验 44/44 绿）。**T5/T6/T7 行级场景 fixtures `01679c505`**（9 fixtures = bt-t5-row 3 / bt-t6-row 4 / bt-t7-row 2 + `M2-T5T7-rows/index.json` + `record-backtest-rows.cjs` + 两处 parity 修复；`m2_t5_t7_row_fixtures` 3 tests）：核心 **QA PASS**（671 passed/0 failed/2 ignored；14/14 磁盘 tamper 拒；`qa-m2-t5t7-row-fixtures-verification.md`），录制器 `--only`/`--check --only` **QA FAIL B1/B2** → 修复 `890afd82a` → 复验 **PASS（范围限定）**（`qa-m2-t5t7-row-recorder-reverify.md`；B1/B2 闭合；N-新1..6 非阻断 → 由 `12e070583` + `qa-m6-web-curl-safety-verification.md` 闭合）。**M2-T9 独立覆盖 fixtures PASS（范围限定）**（`095fe9a95`/`5f1b7b868`；QA `5938d0ac2→0c2839db1`；165 fixtures = 29 bt-pt / 8 bt-spt / 119 bt-arm / 2 bt-key / 7 bt-t9；29/7/119/490 diff=0；N1–N8 非阻断；**完整 M2-T9 Gate 仍 INCOMPLETE**：`complete=false`/`fullGateComplete=false`/`fullGateStatus=INCOMPLETE`）。**M2 production CLI/BacktestEngine assembly**（`1c86c8288`/合并 `92cfb1422`）独立 QA **FAIL B1（FA rosters/fresh profiles 未加载）+ B2（config writeback 缺 updated_at/exists）**（`qa-m2-cli-prod-verification.md`）→ 修复 `eb3e27a23`（`3e618aa53`）→ **复验 PASS（范围限定）**（`qa-m2-cli-prod-reverify.md`；B1/B2 闭合；112 binaries 1030 passed/0 failed/2 ignored；`m2_cli_prod` 22；残余 N-B2-1/N-R2/N-LOG/N-TPA/N6-8/N-LOG-ATTR/N-SPEC/N-CLAIM）。**compare.cjs backtest 扩展**（`e8d46e182`/合并 `3ff06700e`）独立 QA **PASS（范围限定）**（`qa-m2-compare-backtest-verification.md`；N1–N8）→ 加固 `f17bf21b3`（`d0e72e97e`）→ **复验 PASS**（`qa-m2-compare-backtest-reverify.md`；N1–N8 闭合；26 checks；31/31 probe；8/8 tamper；残余 R1–R5）。**`m2-coverage-report.json` 仍 `m2Fixtures.count=172`/`m2T9Count=165`，当前 parent `backtest/fixture-index.json` 已 181（+9 M2-T5T7-rows，重跑 `check-m2-coverage` 得 181）—— stale，本轮未改且保持 INCOMPLETE**。**在途**：`feat/m2-182-parity-run`（182 真实窗口 warm/frozen 对拍，未完成）、`feat/m2-t9-idscript-replay`（IdKind/idScript + 按类型/臂完整 ReplayEngine，未交付）。**待**：3 knownDifferences 裁决、m2-coverage 报告同步、CLI/compare 残余、F8 独立复验、specSha 漂移、完整 M2-T9/M2 Gate；Gate 2 待用户审批 |
| M3 市场分析 + 策略迭代工具链 | **进行中 · 核心分析 + 全部工具批 + T13 + 只读真实 PostgREST 传输（QA 范围限定 PASS）；写库/剩余真实传输 `bd3c852eb` 独立 QA PASS（范围限定，`qa-m3-real-transport-write-verification.md`）；GMGN HTTP `66952938e` 已合并待 QA；待 Gate 3** | 7 份规格 QA PASS（point-type-routing `431b5064` / tpa-sell `ce54a2c8` / buy-point `ce7ca95f` / cheat `3e9ff271` / factor-checks `91727f08` / wallet-profile-scoring `4565dcfa` / analysis-tools `7e5dfa14`）。PASS 实现：point-type-routing（`269b3b42→6c6d6700`/`019681a7`）；TPA/sell-gate 复验 2（`d2ac71ec`/`b53b1594`）；buy-point 复验 3（`544d99eb`/`f51047fa`）；cheat 复验 4（`544d99eb→b02e7bd0→6d2a5129`/`1f89ae8a`；9 文件/29 fixtures/595 ops/16 jsOnly）；factor-checks 复验 2（`27ceeeec→0ae868f2`/`2c0c1f4e`；11 文件/47 fixtures/1947 ops/1 jsOnly）；wallet-profile-scoring 复验 2（`f06d7c9b→e644b953`/`1014fdf2`；14 fixtures/21 cli/20 tickCache；462 ops/454 runnable+8 jsOnly；DIV-M3-WALLET-004..011 `24585387`）。**tools 全部批 QA PASS**：delivered subset 复验 4（`20189ac7→0f214162→56678e1a→f01cb335`/`8d11096b`；7 文件/234 ops/6 CLI cases）；batch2 复验 2（`2bf797e9`）；batch3 复验 3（`8b4cbf746`/`90f263c07`；B1/N2 闭合）；T9 case-sync（`7d91508d0`/`0eeb609dd`；`fe80f43d4`；18 cases；DIV-M3-CASE-001）；T7 GMGN（`82987ec7e`/`15a708527`；`23906a68b`；31+25 cases）；T13 daily/scan-copy（初验 FAIL B1 `4135c0c92` → 复验 PASS `59f56c837`/`0223777f0`/`qa-m3-t13-daily-reverify.md`；新 4 fixtures + roster_pure 40 + daily_parse 35）。**tools 现 24 文件/535 ops/535 expectIds/180 CLI cases**（spec 当前 v8 `b26edd42…`；fixture specSha 仍锁 v6 `6e7931f6…` 待重录）。**只读真实 PostgREST/DB 传输切片 `4f65b1e96`**（合并 `03cf4dfb4`；13 `prod_gateways` 模块 + 15 命令；共享 `ProdStore` service-key safe curl）→ **独立 QA PASS（范围限定）**（`qa-m3-real-transport-readonly-verification.md`；`m3_prod_gateways` 25/25；74 binaries 683 passed/0 failed/0 ignored；独立 probe 138/138；N1–N11 非阻断；写库/GMGN HTTP/真实 182 冒烟不在范围）。**写库/剩余工具真实 PostgREST 传输 `701086041` / 合并 `bd3c852eb` 已交付**（clone-experiment / exp-cleanup+legacy 四步 / strategy library deploy·derive-pack·migrate-debounce / case-sync / backtest-token-case create --commit；新增 `prod_gateways/{clone,exp_cleanup,strategy_library,case_sync}.rs` 与测试 `m3_prod_write_gateways` 15 + `m3_prod_case_sync_e2e` 4 + `m3_prod_exp_cleanup_e2e` 5，`m3_prod_gateways` 25 更新；N1–N11 处置/留档）——**独立 QA 尚未开始/未 PASS（in_QA）**，交付自测 106 binaries 899 passed/0 failed/0 ignored 仅为交付方数据。**v9 GMGN 外部 HTTP 传输 `feat/m3-gmgn-http` 已交付待 QA**（`CurlGmgnTransport` safe `curl -K` 0600 + `X-APIKEY` Normal Auth `/v1/user/wallet_stats` + 429/超时/脱敏 + loopback E2E `m3_gmgn_http` 14 tests；见 spec §9B；未合并未 QA）。**仍未接**：cheat/buy-point Jev 入口 exit 3、真实 182 冒烟、specSha 重录、W4 web 切共享 `case_collection`；Gate 3 待用户审批 |
| M4 采集与实时数据链路 | **进行中 · collector-core + external-market PASS；M4 生产网络 adapter `cac308afb` 独立 QA FAIL B1–B5 → 修复 `3cdf98c5e` → 独立 QA 复验 PASS（范围限定）；M5 engine<->collector bridge + 外盘事件泵 `9958be24e` 独立 QA FAIL B1 → 修复 `772055e78` 已合入待复验；Gate 4 待用户审批** | collector-core 规格 PASS（`70e75bed`）、实现复验 2 PASS（`51c1c5e4`/`5c6a3724`，167 fixtures/1998 ops/479 expectIds/1 jsOnly）；external-market 规格 r4 PASS（sha `c8e653cd…`）、实现复验 2 PASS（`fa2fad3e`/`60c5d221`；B1–B4 closed；fixtures 8 文件/453 cases；core Decimal 1614 fuzz vectors + 13,753 oracle 0 mismatches）；large replay 1500 manifest 已登记（合成确定性，N14 非阻塞）。**M4 生产网络 adapter `cac308afb`**（`feat/m4-prod-adapters`/`ac60d4128`；safe curl RPC/getLogs、纯 Rust WSS protocol + openssl transport、`CollectorRuntime` host、外盘 watcher client）→ 独立 QA **FAIL B1–B5**（`qa-m4-prod-adapters-verification.md`：slot0.tick 错位、uint[] 长度 panic、显式 wsUrl 泄露、curl stderr 泄露、Flap 双 RPC 合并；N1–N14）→ 修复 `3cdf98c5e`（`db78850f6`；19 文件）→ **独立 QA 复验 PASS（范围限定）**（`qa-m4-prod-adapters-reverify.md`；B1–B5 闭合；93 suites/837 passed/0 failed/0 ignored；`prod_adapters` 35、`collector_units` 29、`m5_prod_adapters` 30、`m5_engine_cli` 20；13/13 tamper；残余 N15 `parse_curl_stdout` 1xx/302、O1/O2 malformed ABI 严格度、R2 legacy `mask_url`、R3 其他留档；R1 web `db_http.rs` 同类 stderr 已由 `12e070583` 修复）。**M5 引擎↔collector host bridge + 外盘 watcher 事件泵 `56d2cd3fd` / 合并 `9958be24e` 已交付**（`abstract/collector_bridge.rs`、`prod/external_market.rs`；`ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 不再由生产路径返回；loopback FM/Flap E2E + 外盘 25% 追踪卖；交付自测 93 suites/839 passed/0 failed/0 ignored）——**独立 QA 尚未开始/未 PASS（in_QA）**；残余缺口：`TickHooks` Noop、`wait_token_idle` 即时检查未消费、TokenPool 镜像未与恢复/淘汰同步、同进程 restart 未重开 writer、preflight 未接 CLI、外盘结构化错误回调缺、无真实 ANKR/182 影子。**待**：bridge 独立 QA、真实 ANKR/外盘与 182 影子、N15/O1/O2/R2/R3、`$jsDecimal` N2、N14 边界；Gate 4 待用户审批 |
| M5 交易引擎 / 实盘执行 | **进行中 · specs + core/traders/orchestration/live slice + M5-T9 harness/coverage + 生产 adapter/CLI 均 QA PASS；signer/dotenv/residuals 均 QA PASS（范围限定）；M5 engine<->collector bridge `9958be24e` 已合并且 **in_QA 未 PASS**；SIGINT 与真实外网/集成未做；Gate 5 待用户审批** | 规格 QA PASS：abstract-engine-mechanisms r5（当前 `ec0bb51e…`）/ traders-live 当前 `6c1749ba…`（M5 bridge §14 后）/ external r4，`a3342139`（O-15 CLOSED）。**engine core slice PASS**（`63d6098d→86701f3b`/`eb2577d6`；131 tests）；**traders-live slice PASS**（`b4187795→e263a6a8→73e8b984`/`7d9b194d`）；**orchestration slice PASS**（`03703df2→7fd76a85`/`a6073115`）；**live/manual/recovery slice PASS 复验 2**（`a0e2144d`；engine 409 passed）。**M5-T9 harness/coverage 复验 PASS**（`6a92c8b88→71b8ed571/cea21e63a`；`qa-m5-t9-harness-reverify.md`；207 fixtures = 188 JS-oracle + 19 rust-spec；diff=0 29/7/119/490；N1–N6 非阻塞 + §7 gaps）。**M5 生产 adapter/CLI PASS**（`87a1319d0` FAIL B1/B2 → `24bc63ecd`/`855933b96`；`qa-m5-prod-adapters-reverify.md`；B1/B2/N1/N2/N3/N5 closed；N4 SIGINT 非阻塞）。**prod follow-up `db2d5acc0` FAIL B1/B2**（`qa-m5-prod-followup-verification.md`）→ **dotenv parity 修复 `dea8fc6f2`** → **复验 PASS**（`qa-m5-prod-followup-reverify.md`；B1/B2/N1–N3 闭合；真实 `config/.env` 30 键 0 diff；17,683 parse + 11 populate 0 diff；193 flags 0 diff；125 suites/1085 passed/0 failed/1 ignored）→ **residuals `1e0b40c08`** → **复验 PASS**（`qa-m5-residuals-reverify.md`；dotenv N-a..N-d + signer N1-R/N2-a 闭合；5,029-byte fuzz 0 diff；127 targets/1145 passed/0 failed/1 ignored）。**纯 Rust secp256k1/RLP/EIP-155 legacy 签名器 `29355b54f`（`be471c925`）** → **QA PASS（范围限定）**（`qa-m5-signer-verification.md`；85 tx / 115 digest / 93 RLP / 15 keys / 32 field-scalar-point vs ethers 6.16.0；605 passed/0 failed/1 ignored）→ 加固 `34f6e8e73`（`4a5dc40fc`）→ **复验 PASS**（`qa-m5-signer-reverify.md`；N1–N8 闭合；618 passed/0 failed/1 ignored；`m5_signer` 10、`m5_prod_signer` 4、新向量 696 断言）。**M5 engine<->collector host bridge + 外盘 watcher 事件泵 `56d2cd3fd` / 合并 `9958be24e` 已交付**（`m5_collector_bridge` 5、`m5_external_watcher_pump` 2、`m5_engine_cli` 21；交付自测 93 suites/839 passed/0 failed/0 ignored）——**独立 QA 未开始/未 PASS（in_QA）**。**待**：SIGINT/SIGTERM（N4）未实现、真实 ANKR/外盘/链上广播/真实 live 进程/182 影子未做、bridge 残余、`eng-*` 未录族、OQ-M5-16 OPEN、182 大 fixture、M5-T9 N1–N6 与既有非阻塞；Gate 5 待用户审批 |
| M6 Web 后端 | **进行中 · W1–W8 全部 QA PASS；web curl 安全加固 + 录制器边缘 `12e070583` 独立 QA PASS（范围限定）；W8 N3/N4/R1/N6 与 N-1..N-8 非阻塞残余；待 Gate 6 审批** | 规格 QA PASS 复验 3（sha `50aab9aa…`，报告 `8361b4b5`；当前 spec sha `b856f46d…`）；ave-api-client rv1 QA（sha `de8942c1…`）；**DIV-M6-001..012 已登记**；route-matrix 204（W 163/U 7/D 1/X 33）。**PASS**：W1 复验 4（`4407ac70`/`f5e85280`；8 文件/324 cases）；W2 复验 4（`4e65d1732`/`1d3fa9d45`；6 文件/282 cases）；W3 复验 3（`73d30e5bf`/`a78cfda93`；3 文件/505 cases）；W4 复验 2（`1b9450227`/`416f2ca93`；3 文件/264 cases）；W5 复验（`7e07418c7`/`8b4cbf746`；7 文件/223 cases）；W6（`3dac398a2`/`b0115ebed` 含 §9；9 文件/78 cases）；W7（`2ace187c2`/`f6a38b66d`；6 文件/171 cases）；**W8 复验 PASS**（`c69126b28`/`24c0753e6`；`96860206b`；W8-N1/N2/N5–N7 闭合；9 文件/447 cases；30 路由）。**W1–W8 合计 51 文件/2294 cases**。**web curl 失败脱敏（`PostgrestCurlDb`/`CurlHttpFetch`/`CurlAveHttp`）+ 录制器 `--only` 边缘 N-新1..6 `12e070583`（`80892cf44`）** → **独立 QA PASS（范围限定）**（`qa-m6-web-curl-safety-verification.md`；3 适配器无 secret 泄漏；0600/create_new/Drop/argv/stdin；录制器 N-新1..6 闭合且 B1/B2 不回归；`cargo test -p richer-web` 181 passed/0 failed/0 ignored；32/32 probe；N-1..N-8 残余；**不构成 Gate 6**）。W8 N3/N4/R1/N6、W1/W2/W4/W5/W6/W7 其余非阻塞与 spec/README 文本同步待 Gate 6 前收口 |
| M7 收尾与 JS 冻结 | **未开始** | — |

- **已登记 fixtures**：`rust/fixtures/` 小 fixtures **759 文件**（15 个 meta 文件不入表：12 个 `index.json`〔含 `backtest/M2-T9/index.json`、`backtest/M2-T5T7-rows/index.json`〕 + `backtest/fixture-index.json` + `collector/external-market/large-manifest.json` + `engine/coverage.json`）；统计 **12,746 fixtureCount / 42,212 ops / 112,228,864 bytes**；FA 182 / web w1–w8 51 文件 2294 cases / tools 24 文件 535 ops 535 expectIds 180 CLI cases / engine **207**（188 JS-oracle + 19 rust-spec；17 gate0）/ M2 backtest **187 文件 216**（旧 6 文件 35 + M2-T2/T3/T4 7 文件 + **M2-T9 165 文件** = 29 bt-pt / 8 bt-spt / 119 bt-arm / 2 bt-key / 7 bt-t9 + **M2-T5T7-rows 9 文件** = bt-t5-row 3 / bt-t6-row 4 / bt-t7-row 2）/ 其余见 `fixture-index.json`。`pendingWipFixtures` 为空；large fixtures 仍 2 条（external-market-large-replay-1500、bt.tick_cache.sample_js_base）。
- 语义基线：`093732b3`（tag `rust-migration-base-20261224`，见 `ledger.json`）。
- 当前注册表版本快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
- 注意：仅 M0 经用户 Gate 审批（2026-12-24）；M1–M6 均**不是 approved**（M7 未开始）。T5/T6/T7 交付切片 PASS 与 T5/T6/T7 行级 fixtures（`01679c505`，核心 PASS + 录制器 B1/B2 修复 `890afd82a` 复验 PASS 范围限定）均不构成完整 M2 Gate；M2-T9 独立覆盖范围限定 PASS（`m2-coverage-report.json` 仍 `complete=false`/`fullGateComplete=false`/`fullGateStatus=INCOMPLETE`，且计数 172/165 落后于当前 parent index 181（+9 M2-T5T7-rows）——报告未改，待同步）。M2 CLI（B1/B2 FAIL → `eb3e27a23` → 复验 PASS 范围限定；1030 passed；`m2_cli_prod` 22；残余 N 项）与 compare.cjs backtest（PASS 范围限定 → `f17bf21b3` → 复验 PASS；N1–N8 闭合；26 checks；残余 R1–R5）均已合入且 PASS 范围限定，但 182 大窗/整引擎 Gate 未完成。M3 只读真实传输 `4f65b1e96` PASS 范围限定；写库/剩余传输 `bd3c852eb`（`701086041`）**已合并但 in_QA 未 PASS**（交付自测 899 passed 非独立 QA）。M4 生产 adapter FAIL B1–B5 → `3cdf98c5e` → 复验 PASS 范围限定（B1–B5 闭合；837 passed；残余 N15/O1/O2/R）；不构成 Gate 4。M5 signer/dotenv/residuals 均 PASS 范围限定；M5 bridge `9958be24e` **已合并但 in_QA 未 PASS**；SIGINT 未实现。M6 web curl safety `12e070583` PASS 范围限定；不构成 Gate 6。`divergence.json` 保留既有 45 条 accepted-lead，新增 6 条 **pending-lead candidate**（M4 TLS openssl 子进程 / `add_subscription` 同步语义 / `tm2_token_infos` 固定默认地址；M2-T9 KD-STATUS/BLOCKCLOCK-RAW/IDSCRIPT），未获 Lead 裁定、未标 accepted。F8 小修 `cde1ed161` 未独立再 QA（44 probes 在 CLI 复验 44/44 绿）。
- 并行分支/在途（截至 `bd3c852eb`）：**已合并且 QA PASS（范围限定）**：M2-T9 独立覆盖 `095fe9a95`/`5f1b7b868`；M2 CLI `eb3e27a23`（reverify PASS）；compare `f17bf21b3`（reverify PASS）；T5T7 rows `01679c505` + `890afd82a`；M3 只读传输 `4f65b1e96`（PASS 范围限定）；M4 adapters `cac308afb` → `3cdf98c5e`（FAIL → fix → reverify PASS 范围限定）；M5 signer `29355b54f`/`34f6e8e73`、dotenv `dea8fc6f2`/`1e0b40c08`（PASS 范围限定）；M6 web curl `12e070583`（PASS 范围限定）；44 probes `5cf8296eb`。**已合并但 in_QA（未 PASS）**：M5 engine<->collector bridge + 外盘事件泵 `56d2cd3fd`/`9958be24e`；M3 写库/剩余传输 `701086041`/`bd3c852eb`。**在途未提交 WIP（未交付）**：`feat/m2-t9-idscript-replay`（`/private/tmp/rm-m2-idscript`，HEAD `01648909b`，dirty：`backtest_io.rs`/`determinism.rs`/`fixture-index.json` + 未跟踪 `M2-T9-idscript/`/recorder/tests）；`feat/m2-182-parity-run`（`/private/tmp/rm-m2-182-parity`，HEAD `b0da6d05c`，未跟踪报告/导出脚本，未完成）。此前 `feat/m2-cli-prod`、`feat/parity-compare-backtest`、`feat/m2-t5t7-row-fixtures`、`feat/m3-real-transport-readonly`、`feat/m4-prod-adapters`、`fix/m4-prod-adapters-b1b5`、`feat/m5-secp256k1-signer`、`fix/dotenv-parity`、`fix/qa-residuals-dotenv-signer`、`fix/web-db-http-curl-safety`、`feat/m5-t9-harness`、`feat/m3-t13-daily`、`feat/m6-w8` 等均已合入 main。

### 当前阻塞与下一步

1. **M2 Gate 2**：等待用户审批；完成完整 M2-T9/M2 Gate：182 大窗 warm/frozen 全输出对拍（`feat/m2-182-parity-run` 在途）、每 pointType/arm 完整 ReplayEngine tick→snapshot 重放 + 完整 IdKind/idScript（`feat/m2-t9-idscript-replay` 在途）、真实 M1-T4+M3+M5 端到端；**同步 `m2-coverage-report.json` 172→181**（保持 `INCOMPLETE`/`complete=false`/`fullGateComplete=false`）或明确留档；收口 M2 CLI reverify 残余（N-B2-1/N-R2/N-LOG/N-TPA/N6-8/N-LOG-ATTR/N-SPEC/N-CLAIM）、compare 残余 R1–R5、TPA active、F8 复验、specSha 漂移；裁决 3 条 M2-T9 knownDifferences。
2. **M1 Gate 1**：等待用户审批；清理 `core/t3-extra.json` 未接线与 spec/index `specSha` 漂移（point-type `ba4dd47b` vs `daa2b6f4`；backtest index `663febc2` vs current `bfcba535`）。
3. **M3 Gate 3**：等待用户审批；为 M3 写库/剩余真实传输交付（`bd3c852eb`；clone/exp-cleanup+legacy/strategy/case-sync/btc create）启动**独立 QA**（当前 in_QA，非 PASS）；接 GMGN 外部 HTTP 与 Jev 入口；跑真实 182 冒烟；重录 tools specSha（v6→v8）；W4 web 切共享 `case_collection` 核心；收口 T13 等非阻塞残余。
4. **M4 Gate 4**：等待用户审批；M5 bridge 修复 `fix/m5-bridge-b1n` 待**独立 QA 复验**；收口 M4 adapter 残余 N15/O1/O2/R2/R3 与 `$jsDecimal` N2/N14；推进真实 ANKR WSS/外盘与 182 影子对拍；补 bridge 残余（preflight CLI、TickHooks/live TPA、N11 轮询时序）。
5. **M5 Gate 5**：等待用户审批；完成 M5 bridge 独立 QA 复验（`fix/m5-bridge-b1n`）与残余（preflight CLI、TickHooks/live TPA、`wait_token_idle`、N11 轮询时序）；实现 SIGINT/SIGTERM；推进真实 ANKR WSS/外盘/链上广播/真实 live 进程/182 影子与大 fixture；补录剩余 `eng-*` 族；关闭 OQ-M5-16；清理 M5-T9 N1–N6 与既有非阻塞。
6. **M6 Gate 6**：等待用户审批；处理/留档 web curl safety N-1..N-8 与 W8-N3/N4/R1/N6 残余；清理 W1/W2/W4/W5/W6/W7 非阻塞项与 spec/README 文本同步（web-server-core current spec `b856f46d…` vs fixture 记录 `825636e7…`）。

## 目录

```
rust/                         Cargo workspace（11 crates）
rust/crates/richer-core/      比较器 / Decimal 方案A / 纯模块 / jsnum / launch-price / 共享叶子
rust/crates/richer-strategy/  ConditionEvaluator / StrategyEngine / point-type routing / gate0 / constants / strategy tools pure
rust/crates/richer-fa/        FourMemeFactorAggregator 490 键（T4a–T4i）
rust/crates/richer-analysis/  buy-point / TPA / sell-gate / cheat / factor-checks / wallet / tools libs（含 copy_scan/roster）
rust/crates/richer-backtest/  TickCache / WriteBuffer / Stats / Hourly / 跑批器 / BacktestEngine（T2–T4 PASS；T5/T6/T7 PASS 已交付切片；T5T7-rows 9 fixtures 01679c505；M2-T9 独立覆盖 165 范围限定 PASS，完整 T9 Gate INCOMPLETE；prod.rs 生产装配 CLI 复验 PASS 范围限定；IdKind/idScript 重放在途）
rust/crates/richer-collector/ collector-core / external-market / M4 生产 adapter（cac308afb→3cdf98c5e；QA 复验 PASS 范围限定）/ M5 bridge 9958be24e（in_QA）
rust/crates/richer-engine/    AbstractTradingEngine core/traders/orchestration/live slices + M5 prod adapters/CLI PASS + M5-T9 harness（207 fixtures）+ 纯 Rust secp256k1 signer（QA PASS 范围限定）+ dotenv parity（QA PASS）+ M5 bridge（9958be24e，in_QA 未 PASS）
rust/crates/richer-web/       Web 后端（M6：W1–W8 全部 PASS；W8 447 cases）
rust/crates/richer-cli/       CLI / 跑批器 / M3 analysis-tools（24 files/535 ops/180 CLI cases PASS）/ M3 只读真实传输（4f65b1e96，QA PASS 范围限定）/ M3 写库/剩余真实传输（bd3c852eb，in_QA）/ M5 engine CLI（in_QA）/ M2 production CLI（复验 PASS 范围限定，m2_cli_prod 22）
rust/crates/richer-{config,supabase}/ 配置与 PostgREST 纯逻辑
rust/fixtures/                已登记小 fixtures 759 个文件（进 git；严格核对见 fixture-index.json；15 个 meta 文件不计；pendingWipFixtures 空；M2-T9 165 个 + M2-T5T7-rows 9 个新登记）
docs/rust-migration/
  README.md                   本文件
  active-surface.md           现役功能面 + 停用模块剔除清单（Gate 0 审批）
  pointtype-arm-matrix.json   全量 pointType / 判据 / 门臂 / 因子键 覆盖单一真相源
  route-matrix.json           全量 Web 路由清单（M6 对照，204 条）
  test-matrix.json            491 个 JS 测试的 M0 初分类 + rustTestFiles（新测试文件/QA 计数）+ 当前 migrationProgress / blockers / nextSteps
  ledger.json                 模块↔crate↔状态↔QA 报告↔commit 台账（19 modules）
  divergence.json             迁移期间 JS 语义/安全偏离登记（既有 45 条 accepted-lead 保留：DIV-M1/M2/M3/M4/M5/M6-*；r5 新增 6 条 pending-lead candidate：M2-T9 KD-STATUS/BLOCKCLOCK-RAW/IDSCRIPT + DIV-M4-004/005/006）
  fixture-index.json          小 fixtures 全量登记（759 文件 path/sha256/bytes/keyCount/…）+ 大 fixture 路径/sha + pendingWipFixtures（空）
  specs/                      JS 语义规格（rm-js-archaeologist 产出）
  gates/                      各阶段 QA 报告与 Gate 审批留档（md 116 份，其中 qa-*.md 108 份；含 pm-sync-20261225.md、-r2.md、-r3.md、-r4、-r5 报告与 M0/M1 报告；另 2 份 coverage json）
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
cargo test --manifest-path rust/Cargo.toml -p richer-backtest --test m2_t5_t7_row_fixtures --offline  # 3 tests (01679c505; QA PASS)
cargo test --manifest-path rust/Cargo.toml -p richer-backtest --test m2_qa_probes --offline  # 44 probes (44/44 green in qa-m2-cli-prod-reverify.md)
cargo test --manifest-path rust/Cargo.toml -p richer-cli --test m2_cli_prod --offline  # 22 tests (qa-m2-cli-prod-reverify.md PASS scope-limited)
cargo test --manifest-path rust/Cargo.toml -p richer-analysis -p richer-cli --offline
cargo test --manifest-path rust/Cargo.toml -p richer-collector --offline
cargo test --manifest-path rust/Cargo.toml -p richer-engine --offline
cargo test --manifest-path rust/Cargo.toml -p richer-web --offline

# M3 real transports
cargo test --manifest-path rust/Cargo.toml -p richer-cli --test m3_prod_gateways --offline  # 25 tests (read-only QA PASS scope-limited; updated bd3c852eb)
cargo test --manifest-path rust/Cargo.toml -p richer-cli --test m3_prod_write_gateways --test m3_prod_case_sync_e2e --test m3_prod_exp_cleanup_e2e --offline  # 15+4+5 tests (bd3c852eb in_QA not PASS)

# M5 signer / dotenv / production adapters
cargo test --manifest-path rust/Cargo.toml -p richer-engine --test m5_signer --test m5_prod_signer --offline  # 10+5 tests (QA PASS scope-limited/reverify)
cargo test --manifest-path rust/Cargo.toml -p richer-core --test dotenv_parity --offline  # 12 tests (dotenv B1/B2/reverify PASS)
cargo test --manifest-path rust/Cargo.toml -p richer-collector --test prod_adapters --offline  # 35 tests (M4 reverify PASS scope-limited)
cargo test --manifest-path rust/Cargo.toml -p richer-engine --test m5_collector_bridge --test m5_external_watcher_pump --offline  # 14+4 tests (fix/m5-bridge-b1n; QA B1/N1-N10 fixes)

# M5-T9 coverage 门（29/7/119/490 差集 = 0）
node scripts/rust-parity/record-m5-engine-fixtures.cjs --check
node scripts/rust-parity/check-m5-coverage.cjs --report <tmp>

# M2-T9 独立覆盖 fixtures 录制器 / coverage 门（范围限定 PASS：diff=0 29/7/119/490；complete=false/fullGateComplete=false/fullGateStatus=INCOMPLETE；报告 count 172 stale vs 当前 181）
node scripts/rust-parity/record-backtest.cjs --check
node scripts/rust-parity/check-m2-coverage.cjs --report <tmp>  # COVERAGE_PASS_FULL_T9_INCOMPLETE; 181 current (report file 172); N1–N8 non-blocking

# M2-T5T7 行级场景 fixtures 录制器 / 测试（01679c505 + 890afd82a）
node scripts/rust-parity/record-backtest-rows.cjs --check  # 9 fixtures + index byte-identical
node test/_test_rust_parity_record_backtest_rows.cjs  # recorder B1/B2 + N-新1..6 PASS

# JS↔Rust 严格对拍比较器 + 单测
node scripts/rust-parity/compare.cjs --js js.json --rust rust.json [--abs-tol 1e-9] [--rel-tol 1e-9] [--json]
node test/_test_rust_parity_compare.cjs

# M2 backtest 输出对拍扩展（signals/trades/perToken/stats/门层五段；行匹配键+引用对账）
node scripts/rust-parity/compare.cjs --module backtest \
  --js js-output.json --rust rust-output.json [--ignore-volatile] [--ignore-row-order] [--json]
node test/_test_rust_parity_compare_backtest.cjs  # 26 checks (qa-m2-compare-backtest-reverify.md PASS)
# 样例：scripts/rust-parity/samples/backtest-compare/；详见 scripts/rust-parity/README.md

# 重新提取 pointType/判据/臂/因子键/路由/测试映射
node scripts/rust-parity/extract-matrix.cjs

# Rust CLI 骨架
cargo run --manifest-path rust/Cargo.toml -p richer-cli -- status
```

## 严格对拍契约（不可放宽）

- 非浮点字段（bool/string/null/对象结构/数组顺序/门层三元组/拒绝码）：**逐位一致**。
- 浮点字段：abs/rel ≤ 1e-9（两侧实现：`rust/crates/richer-core/src/compare.rs` ↔ `scripts/rust-parity/compare.cjs`，各自单测锁定）。
- 数值边界：安全整数精确；**>2^53 整数走 abs/rel 容差**（~9e15 量级相对容差约 9e6，不保证精确，且 `JSON.parse` 即舍入）；**非有限值 fail-closed**（手写 `1e999` 解析为 ±Infinity：仅同号相等；NaN 与任何值含 NaN 不等；非有限≠有限）。合法 JSON 导出不含非有限数，详见 `scripts/rust-parity/README.md`。
- 参数校验：容差须有限非负数、`maxDiffs` 正整数；非法（Infinity/NaN/负数等）CLI exit 2 / API throw，不静默放行。
- **缺失字段 ≠ null**；对象键序无关、数组顺序敏感。
- 停用服务字段：按 JS 停用态默认值/空值迁移并纳入对拍。
- **pointType / 判据 / 臂全量迁移**：`active:false` 不是删代码的理由；M1/M3 必须逐类型/逐臂临时开启对拍（`pointtype-arm-matrix.json` 100% 覆盖：29 pointType / 7 sellPointType / 119 门臂 / 490 键）。
- 安全偏离：`divergence.json` 中 accepted-lead 条目（DIV-M1-CORE-001、DIV-M2-001..003、DIV-M3-002/WALLET-004..011/TOOLS-001..004/CASE-001、DIV-M4-001..003、DIV-M5-LIVE-001..003/CORPUS、DIV-M6-001..012 等）为唯一例外，须随台账留痕。 r5 新增 6 条 pending-lead candidate（DIV-M2-T9-KD-STATUS/BLOCKCLOCK-RAW/IDSCRIPT、DIV-M4-004/005/006）未获 Lead 裁定，不作为 accepted 例外。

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

> 状态：`compare-backtest.cjs` / `--module backtest` / 26-check 测试 / 6 样例与 README 已随 `3ff06700e`（`e8d46e182`）合入 main；初验独立 QA PASS（范围限定，`qa-m2-compare-backtest-verification.md`，N1–N8 非阻断）→ 加固 `f17bf21b3`（`d0e72e97e`）→ 复验 PASS（`qa-m2-compare-backtest-reverify.md`；N1–N8 闭合；26 checks；31/31 probe；8/8 tamper；残余 R1–R5）。**该 PASS 仅限 compare.cjs backtest 输出对拍扩展本身：182 真实大窗/每臂完整 ReplayEngine/整引擎 Gate 仍未完成（`m2-coverage-report.json` `fullGateComplete=false`/`fullGateStatus=INCOMPLETE`，且计数 172 落后当前 181），不构成 M2 Gate 完成**。

## Agent 团队与审批

团队定义：`plugins/rust-migration/agents/`，手册：`plugins/rust-migration/playbooks/`。
流程：PM 任务卡 → JS 语义 spec → Rust 开发（独立 worktree）→ QA 独立验证 → Lead 签名 → **用户 Gate 审批** 后才进入下一里程碑。
红线：不自行改策略语义；不得以 `active:false` 裁剪判据/臂；实盘只 shadow 不写单；不把停用服务顺手重写；语义歧义升级用户。

## 已知遗留 / 待补项（非阻塞或待 Gate 确认）

1. **policy 8 个非门臂名**：`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster` —— 已在 point-type-routing spec §2.6.1 全部溯源，不再悬空。
2. **fixtures / spec sha 漂移**：point-type index `specSha256=ba4dd47b…` 为录制时值 vs 当前 spec `daa2b6f4…`；backtest index `specSha256=663febc2…`(v2.1) vs 当前 backtest-engine `bfcba535…`；M2-T9 `index.json` 只记 versions/baselineCommit 无 specSha；M2-T5T7-rows `index.json` 同为 versions/baselineCommit；engine fixtures 记录 spec `ec0bb51e…`（current）；external-market spec current `08309bbe…`（fixture 记录 r4 `c8e653cd…`）；tools fixtures 仍锁 v6 `6e7931f6…` vs 当前 spec v8 `b26edd42…`（写切片未重录）；web fixtures 记录 spec `825636e7…` vs 当前 web-server-core `b856f46d…`。`rust/fixtures/backtest/fixture-index.json` 的 `pendingPm`/`status` 文本仍为录制时值（rust/fixtures 只读边界；PM 已登记 M2-T2/T3/T4 7 + M2-T9 165 + M2-T5T7-rows 9 = 181）。
3. **core/t3-extra.json（87 fixtures）** 已录制但当前 Rust parity 测试未引用（待接线）。
4. **大 fixtures**：仅 `external-market-large-replay-1500`（182 远端 + `large-manifest.json`，合成确定性序列，非真实抓包，QA N14 非阻塞）与 `bt.tick_cache.sample_js_base`（182 模板路径）已登记；FA `fa-large-*`、collector-core `large/`、M2 182 窗口包与 M5-T9 182 大 fixture 包尚未在 182 录制，不列入 `fixture-index.json`。M2-T5T7-rows 9 个为小 fixture（已进 fixture-index），不在此列。
5. **各片非阻塞 QA 遗留**：M1 t3-extra 未接线；M2 T2–T4 旧残余（B2 调度模型/B3 raw Null/N3–N12/13 项 coverage 缺口、backtest specSha 漂移）；M2 T5/T6/T7 残余（F8 `cde1ed161` 未独立复验〔44 probes 44/44 绿〕、TPA active、T7 stats/N9/日志 N2 以 CLI reverify 为准）；M2-T9 残余 N1–N8 + 3 knownDifferences 待 Lead；M2 CLI reverify 残余 N-B2-1/N-R2/N-LOG/N-TPA/N6-8/N-LOG-ATTR/N-SPEC/N-CLAIM；compare reverify 残余 R1–R5；T5T7 rows 残余 N4–N10（非阻断；N1–N3 已修/留档）、m2-coverage-report.json 172 vs 181 待同步；M3 只读 N1–N11（写切片已处置/留档；GMGN HTTP v9 分支待 QA/合并，未接 Jev/182 冒烟/specSha 重录/W4 case_collection）；M4 N2 `$jsDecimal`、N14、adapter 残余 N15/O1/O2/R2/R3；M5 bridge 残余（TickHooks Noop/wait_token_idle 即时/TokenPool 镜像/同进程重启 writer/preflight 未接 CLI/外盘结构化回调）、SIGINT、真实外网/集成、eng-* 未录族、OQ-M5-16；M6 web curl safety N-1..N-8 与 W8-N3/N4/R1/N6、W1/W2/W4/W5/W6/W7 旧非阻塞与 spec/README 同步；待在对应 Gate 前收口或留档。
6. **当前 WIP 边界**：主树 `HEAD bd3c852eb` 迁移代码/测试/fixtures 无未提交 WIP（主树另有既有未跟踪文件 `.claude/`、`config/strategy-packs/`、`src/market-analysis/cheat-result-mapper 2.js`、`src/market-analysis/entry-small-sell-bundle-exit 2.js`、`src/strategies/ConditionEvaluator 2.js`，未纳入本次同步）；本轮已合入并 QA PASS（范围限定）：M2 CLI `eb3e27a23`、compare `f17bf21b3`、T5T7 rows `01679c505`/`890afd82a`、M3 只读 `4f65b1e96`、M4 adapters `cac308afb`/`3cdf98c5e`、M5 signer `29355b54f`/`34f6e8e73` + dotenv `dea8fc6f2`/`1e0b40c08`、M6 web curl `12e070583`；**已合并但 in_QA（未 PASS）**：M5 bridge `56d2cd3fd`/`9958be24e`、M3 写库/剩余传输 `701086041`/`bd3c852eb`；**在途 WIP 未交付**：`feat/m2-t9-idscript-replay`（`/private/tmp/rm-m2-idscript`，dirty）、`feat/m2-182-parity-run`（`/private/tmp/rm-m2-182-parity`，untracked report/export）；在途/in_QA 均不构成 PASS（详见 `ledger.json.workingTreeWip`）。
7. **Gate 状态**：仅 M0 approved（2026-12-24）；M1–M6 均未获用户审批（M1 Gate 1 / M2 Gate 2 / M3 Gate 3 / M4 Gate 4 / M5 Gate 5 / M6 Gate 6 全部待批）；M7 未开始。

## M4 生产 adapter 交付附录（2026-12-25，`feat/m4-prod-adapters` 已合入 `cac308afb`；QA FAIL B1–B5 修复 `3cdf98c5e`/`db78850f6`；独立 QA 复验 PASS（范围限定）`qa-m4-prod-adapters-reverify.md`；不构成 Gate 4）

- 已实现（`richer-collector`/`richer-supabase`/`richer-engine` prod re-export）：安全 `curl -K` 共享 HTTP 传输（`richer_supabase::curl_transport`）、JSON-RPC HTTP `RpcClient`/`HttpRpcProvider`/`CurlRpc`（完整 `ChainRpc` + `EvmRpc`，ANKR HTTP 路由；**TokenCreate 回填与 Flap QuoteSet 回放使用两套独立 provider/URL**，分别按 `tokenCreateBackfill.rpcUrl` / `quoteRate.backfillRpcUrl` 解析、互不覆盖）、纯 Rust RFC6455 `ws_protocol`、生产 WSS `ThreadedWsTransport`（`ws://` TCP / `wss://` openssl s_client，key 不进 argv/日志、严格证书校验、超时 watchdog/子进程清理）、`collector_host::CollectorRuntime` 生产 host 装配、外盘 `external_market::prod`（`AnkrWatcherClient`/`WatcherClientHandle` 复用同一传输，watcher tunables 透传）。
- **QA M4 阻断修复（`db78850f6`，不改 QA 报告原文 / `divergence.json`）**：B1 `slot0.tick` 改正确 word（`bytes[60..64]` int24 符号扩展）+ ethers 全字段向量；B2 全 ABI 解码路径 checked 长度/偏移/对齐/溢出且畸形返回 Err（无 panic/OOM）+ 全覆盖 malformed 向量；B3 外盘 URL 解析错误不再回显 URL，`host_of_url`/连接日志脱敏；B4 curl 失败仅按退出码映射固定文案（绝不回显 stderr）+ 畸形 URL/超时/连接拒绝/模拟 stderr 测试；B5 独立 quote/token-create backfill provider 路由（endpoint 矩阵 + 双 loopback 实测 + collector core 角色断言）。N 项：N1/N2/N3/N6/N7/N9(tunables)/N13/N14 已修，N4/N5/N8/N9(SubAck ClientEvent)/N11 留档；测试盲区 T1/T2/T3a/T8/T9 已由 committed 测试覆盖（含 wrapper 实测 argv + 子进程 reap、hostname mismatch 拒连、非法 UTF-8/掩码帧拒绝、runtime stop 顺序断言）。生产源码禁用模式 0 命中、无新 crate、`RUSTFLAGS="-D warnings" cargo check --tests` 0 warning。
- 测试：`rust/crates/richer-collector/tests/prod_adapters.rs` **35 passed**（新增 20 例）；`collector_units` 29 passed；独立 QA 复验（`qa-m4-prod-adapters-reverify.md`，`3cdf98c5e`）：`cargo test -p richer-supabase -p richer-collector -p richer-engine -p richer-cli --offline` **93 suites / 837 passed / 0 failed / 0 ignored**（`prod_adapters` 35、`collector_units` 29、`m5_prod_adapters` 30、`m5_engine_cli` 20）；`RUSTFLAGS="-D warnings" cargo check --tests` 0 warning；13/13 tamper 被 committed 测试捕获。初验（`qa-m4-prod-adapters-verification.md`，`cac308afb`）FAIL B1–B5 与 N1–N14 详见报告；复验残余 N15（parse_curl_stdout 1xx/302）、O1/O2、R2/R3 留档。初验时交付说明 92 suites/806 passed 为修复分支口径；main 合并后实测 837。
- 当时（M4 fix 提交）仍显式 fail-loud 的缺口：`ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 与 `WSS_TRANSPORT_UNAVAILABLE`。**后续 M5 bridge `56d2cd3fd` / 合并 `9958be24e` 已接线**（见下方 M5 bridge 附录）：`ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 不再由生产路径返回，外盘 `ProdExternalMarketFactory` 替代占位；但该 bridge 交付独立 QA 未开始/未 PASS（in_QA），且仍有 §15.5 残余缺口；M4 Gate 仍未完成/待用户审批。

## M6 安全修复 / 录制器边缘收口附录（2026-12-25，分支 `fix/web-db-http-curl-safety` @ `80892cf44`，合并 `12e070583`；独立 QA PASS（范围限定）`qa-m6-web-curl-safety-verification.md`；不构成 Gate 6）

- **A. `richer-web` 生产 curl 适配器失败路径脱敏**（与 M4 B4 `richer_supabase::curl_transport::curl_failure_message` 同口径；新增 `rust/crates/richer-web/src/curl_safety.rs`，失败只按 curl 退出码映射固定文案，绝不回显 stderr/URL/headers/key）：
  - `db_http.rs`（`PostgrestCurlDb`）：修复旧实现把 curl stderr 原样作为 `DbError.message` 返回（畸形 URL/TLS/代理错误时 stderr 可含完整 URL path key/Authorization）；保留 `0600` `curl -K` 临时配置（`create_new` + Drop 清理 + 冲突重试）、URL/key 不进 argv、body 走 stdin、`-L`/`--noproxy *`/`-m`、exit 28 → `请求超时（超过 N 秒）`。
  - `w7/api_status.rs`（`CurlHttpFetch`，apidance URL 内含 key）：同步脱敏（exit 28 → `FetchError::Timeout`，其余固定文案）；`services/ave_client/base.rs`（`CurlAveHttp`）：同步脱敏（保留 ENOTFOUND/ECONNREFUSED/ERR_CURL/ECONNABORTED 分类与 exit 28 文案，message 不回显 stderr）；AVE 临时配置已具 `create_new`/0600/Drop。
  - 测试：`db_http` 新增 0600/create_new/Drop/argv 断言 + 畸形 URL 含 secret/超时/连接拒绝/模拟 stderr 集成测试；W7 `CurlHttpFetch` loopback 正常/畸形/超时/拒绝 + 0600/Drop；AVE 模拟 stderr 脱敏；`cargo test -p richer-web --offline` **181 passed / 0 failed / 0 ignored**（含 w1/w2–w8）；`RUSTFLAGS="-D warnings" cargo check --tests -p richer-web --offline` 0 warning；tamper（恢复 stderr 透传 / 去掉 0600）均使对应测试失败。
  - 行为差异：仅错误文案固定化（不再透传 stderr）；正常请求/响应解析/wire/错误映射语义不变。
- **B. `scripts/rust-parity/record-backtest-rows.cjs` 收口 QA 复验 N-新1..6**：
  - N-新1 歧义前缀 fail-loud（`--only bt-t7`/`bt-t5`/`b` exit 非零并列出候选；精确 id 优先）；
  - N-新2 子 `index.json` 缺失且目录有其他 fixture 时 fail-loud，不再写局部索引；N-新3 子/父索引损坏/缺失格式化错误（不再裸 SyntaxError），且 `--only` 在任何写入前完成子/父校验（父索引缺失/损坏/重复条目 fail-loud，无部分写入）；
  - N-新4 父/子索引选中条目重复 fail-loud；N-新5 父索引缺失非末位 M2 条目按 id 规范位插入（全量 `--check` 保持通过）；
  - `test/_test_rust_parity_record_backtest_rows.cjs` 补上述自动化覆盖；`node test/_test_rust_parity_record_backtest_rows.cjs` PASS；`node scripts/rust-parity/record-backtest-rows.cjs --check` exit 0；`rust/fixtures/**` 字节未变；零外网/DB。


- **独立 QA 复验结论（`qa-m6-web-curl-safety-verification.md`，对象 `12e070583`）**：PASS（范围限定）——3 个 web 生产 curl 适配器失败路径脱敏（fake curl 注入含 secret stderr 无泄漏；真实畸形 URL/超时/拒绝/正常 loopback 通过；0600/create_new/Drop/argv/stdin 安全）；录制器 N-新1..6 全部闭合且 B1/B2 不回归（32/32 独立 probe）；`cargo test -p richer-web --offline` 181 passed/0 failed/0 ignored；-D warnings 0；tamper（恢复 stderr 透传 / 去 0600）均被测试/探针捕获；残余 N-1..N-8 非阻断（重复实现漂移、NoNetworkHttp stub URL、AVE 控制字符口径、错误文案固定化、SIGKILL 临时 -K 残留、非选中重复索引、父条目序、测试 node_modules 前提）；不构成 Gate 6。

## M3 真实 PostgREST 传输附录（2026-12-25；只读切片 `4f65b1e96` QA PASS（范围限定）；写库/剩余切片 `701086041`/合并 `bd3c852eb` delivered — in_QA 未 PASS；不构成 Gate 3）

- **只读切片 `4f65b1e96`**（合并 `03cf4dfb4`；13 `prod_gateways` 模块 + 15 命令）：共享 `ProdStore`（仅 service-key env，safe `curl -K` 0600）替换只读工具占位；独立 QA PASS（范围限定，`qa-m3-real-transport-readonly-verification.md`）：`m3_prod_gateways` 25/25、74 test binaries 683 passed/0 failed/0 ignored、独立 loopback probe 138/138、9/9 tamper、N1–N11 非阻断；写库工具（当时）与 GMGN 外部 HTTP、真实 182 冒烟不在范围。
- **写库/剩余真实传输 `701086041` / 合并 `bd3c852eb`**（19 文件 +4724/-48）：新增 `prod_gateways/{clone,exp_cleanup,strategy_library,case_sync}.rs` 与 `backtest_token_case::create_experiment`，接线 `clone-experiment`、`exp-cleanup`/legacy 四步、`strategy deploy|derive-pack|migrate-debounce`、`case-sync`、`backtest-token-case create --commit`；N1–N11 处置/留档（新写网关 `.single()` Accept object、`exp-window` 缺 Content-Range fail-closed、supabase-js wire/columns/Prefer、`RJ_ROOT` dotenv、migrationStage 更新等）；新增测试 `m3_prod_write_gateways` 15 + `m3_prod_case_sync_e2e` 4 + `m3_prod_exp_cleanup_e2e` 5，`m3_prod_gateways` 仍 25；交付自测 `cargo test -p richer-cli -p richer-analysis -p richer-engine --offline` 106 binaries 899 passed/0 failed/0 ignored、10/10 tamper——**以上 899 为交付方数据，独立 QA 尚未开始/未 PASS（in_QA）**。
- **仍未接/未做（诚实）**：~~GMGN 外部 HTTP~~（v9 分支 `feat/m3-gmgn-http` 已接 `CurlGmgnTransport`，spec §9B，待 QA/合并）；`cheat-regression`/`buy-point run` 真调 Jev 入口 exit 3；真实 182 冒烟未跑；tools specSha 未重录（仍 v6 `6e7931f6…` vs 当前 spec）；W4 web 未切共享 `case_collection`；`backtest-token-case create` 忠实复刻 JS `save()` 吞错；`exp-cleanup` 顺序执行；未真实 PostgREST/GMGN 实测；不构成 Gate 3。

## M5 引擎 collector 宿主桥 / 外盘 watcher 事件泵交付附录（2026-12-25，`feat/m5-engine-collector-bridge` → `56d2cd3fd`，合并 `9958be24e`；独立 QA FAIL B1 + N1–N11〔`qa-m5-engine-collector-bridge-verification.md`〕→ 修复分支 `fix/m5-bridge-b1n`〔基线 `b1dd6ab15`，待独立 QA 复验〕；不构成 Gate 4/5）

- **已合成并合入 main（交付说明中“未合并”为分支当时状态，PM 按 main 状态校正）**：`richer-engine::abstract::collector_bridge`（共享 FA `SharedFa` 两阶段 defer wallet；有序 `CollectorHostOp` 队列应用 TokenPool + token_create/backfill/graduation/quote_set 回调；共享 `WssEventWriter`/`SenderResolver`；`CollectorRuntime` stop 拆分保持 `eventWriter → senderResolver → collectors` 红线且幂等；bridge collector 实现 engine `Collector` trait）；`abstract/live/adapters/prod/external_market.rs`（`EngineProdExternalMarketWatcher` + `ProdExternalMarketFactory`，pump 驱动 `WatcherClientHandle::pump` → 通知/订阅 ack → 价格事件队列 → 25% 追踪卖；`ExternalMarketWatcher` trait 增 `pump()`/`drain_price_events()`）；`richer-cli::ProductionPortsFactory` 非 dry-run 真实装配 CollectorRuntime（fourmeme/flap/both）与 ProdExternalMarketFactory；`RealRunLoop` 每轮 `pump_host`。
- **消除的 fail-loud**：`ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 不再由生产路径返回（常量保留）；`WSS_TRANSPORT_UNAVAILABLE` 仅 dry-run/显式占位保留。新增显式 fail-loud：`COLLECTOR_HOST_DB_CONFIG_ERROR`、`COLLECTOR_HOST_PLATFORM_ERROR`。
- **测试与范围（交付自测数据，非独立 QA）**：新增 `m5_collector_bridge` 5（FourMeme/Flap loopback WS E2E、两阶段 defer wallet + resolver bridge、backfill 仅 `wss_events`、stop 顺序/幂等、force_reconnect/stats）与 `m5_external_watcher_pump` 2（loopback 池级订阅/不订全局池、ack 重锚、恰 25% 回撤 mock 卖单），`m5_engine_cli` 21；三 crate 全量 93 suites/839 passed/0 failed/0 ignored；`-D warnings` 0；6/6 tamper；零真实外网/DB/key/发单/182 影子。
- **残留缺口（诚实）**：`check_production_network_prereqs` 未接 CLI；collector `TickHooks` 仍 Noop（无 live TPA `_onTickBuffered`/TxSeenSignal）；`SenderResolverHandle::wait_token_idle` 为即时检查且引擎未消费；TokenPool 桥镜像未与引擎存量恢复/淘汰同步；host ops 在 pump 末尾应用（同 pump 内跨表写序可能与 JS 略异）；外盘 watcher 未接 `on_client_close`/`on_client_error` 结构化回调；同进程 stop 后重启未重开已 stopped writer；`UnavailableExternalMarketFactory` dry-run live 初始化仍进入既有 degraded 日志。**独立 QA 尚未开始/未 PASS（in_QA）**；不构成 Gate 4/5。


## M4 残余收口 / Web N-2 交付记录（2026-12-25，分支 `fix/m4-residuals-tm2-stdout` @ 基线 `b6ce31771`；未合 main / 未 push；不构成 Gate）

- **DIV-M4-006（已实现 adapter 配置，`divergence.json` 状态未改，待 Lead/PM 裁定）**：`CurlRpc` 增 `token_manager_v2`（默认 `FM_DEFAULT_TOKEN_MANAGER_V2`）+ `with_token_manager_v2` seam；`collector_rpc_for_platform` 读平台 section `contracts.tokenManagerV2`（JS default+实验浅合并后 `lowerAddr`；缺失/空白回默认）并传给 `tm2_token_infos` `eth_call` target。无 config 的 `CurlRpc::new`/`with_transport`/`collector_rpc_from_env` 提供 seam；生产 CLI 已经 `production_rpc_factory` 注入合并 config；外盘 `prod_evm_rpc` 与 `backfill-token-creates` 不调用 `tm2_token_infos`。详见 collector-core §15.6。
- **M4 N15（已修）**：`richer-supabase::curl_transport::parse_curl_stdout` 改 `Result`，跳过全部 1xx（101 不支持明确报错），3xx 有非空 `Location` 才跳过、无 Location/空 Location 作为最终响应返回，截断/非法输出 fail-loud；`richer-supabase/tests/curl_transport.rs` 9 用例含原始 TCP loopback + 真实 curl 8.9.1（100/102/103→200、101、302 无/带 Location）。
- **Web N-2（已修）**：`richer-web` `NoNetworkHttp::get` 改固定脱敏文案（不含 URL/header/key）；新增 `w7_no_network_http_error_never_echoes_url_or_headers` 与生产 binary 接线锁 `w7_production_binary_still_wires_curl_http_fetch`（`CurlHttpFetch` 保持生产接线）。
- **M4 O1/O2 评估**：ethers 6.16.0 实测确认 String 尾随/offset0 宽松为 parity（Rust 更严格的 malformed 尾随拒绝留档）；`slot0`/`observations` bool 任意非零为 true 为 parity 并修全 word 非零；按 ABI 宽度掩码修 uint160/uint112/uint128/uint8 与地址高 12 字节非零拒绝；`abi_decode` Bool 0/1 严格与静态尾随拒绝留档（malformed-only fail-closed）。详见 collector-core §15.6。
- **验证**：`cargo test -p richer-supabase -p richer-collector -p richer-web --offline` **50 suites / 350 passed / 0 failed / 0 ignored**；`RUSTFLAGS="-D warnings" cargo check --tests ... --offline` 0 警告；tamper 3 项均捕获并恢复；无新 crate。

## M6 W4 共享核心切换 + W8/W6/W7 残余处置交付附录（2026-12-25，分支 `feat/m6-w4-shared-case-collection`，基线 `add39bc13`；未合 main / 未 push；待独立 QA，不构成 Gate 6）

### A. W4 web 切共享 `richer-analysis::case_collection` 核心
- **依赖图**：`richer-web/Cargo.toml` 早已依赖 `richer-analysis`（workspace path dep；`richer-analysis` 只依赖 `richer-core`/`richer-strategy`，无 web/engine 反向依赖，无爬虫/网络 crate；本次无 Cargo.toml/lock 变更、无新外部 crate）。
- **切换**：`richer-web::w4::service` 从 1492 行第二套实现收敛为 435 行薄适配层（`Value`/`JsVal` ↔ 共享 `JsVal`，`ServiceError` alias 共享 `CaseCollectionError`）；CRUD/标签/列表聚合/同步状态机/双水位/租约/幂等/对账/护栏/串行队列全部走 `richer-analysis::case_collection::CaseCollectionService`。`richer-web::w4::sync` 仅保留 web 侧适配：`WebDbRepo`（`CaseCollectionRepo` over `WebDb`，保留 db_calls 调用序）、`WebLogger`（组件 `CaseCollectionService` 日志保持旧文案）、`CoreClock`、单后台 worker 线程与 `Arc<WebDb>/Log/WebClock` 注入；`CaseSyncRunner` 委托共享 `sync_token`。
- **共享核心扩展（不改语义）**：
  - `SelectSpec.order_before_filters`：共享 `list()` 第二页 `order('id').gt('id', cursor)` 调用序与 W4 db_calls 逐位一致（`list` 外的查询仍 filters→order）。
  - `find_tokens_by_tag` 保留 memberships 插入序（JS `Map`/`Set` 序）构造 `.in('id', colIds)`，修复原 HashMap 迭代序不确定。
  - `get_detail`/`update`/`add_token` 的 `集合不存在: ${id}` 模板改 checked ToString（JS ToPrimitive TypeError → 500 plain error；W2 `caseCollectionId` 语义保持）。
  - `running_snapshot` 按 UTF-16 码元序；`CaseCollectionCore` 抽出，`CaseCollectionService`（借用 clock，CLI/单测不变）与 `OwnedCaseCollectionService`（`Arc<dyn Clock + Send + Sync>`，web 长生命周期）共用实现；新增 `dequeue_job`/`complete_job` 供宿主 worker 驱动串行队列（DB 执行不持服务锁，`syncStatus` 在任务阻塞时可读）。
- **JS/共享语义对照**：查询表/列/过滤/排序/limit/count/single/body、upsert conflict/ignoreDuplicates、事件/ticks 批、双水位回写、租约 10min/负值接管、200k 护栏、count 对账失配、失败置 failed + 500 UTF-16 截断、checked ToPrimitive 次序、syncStatus 数字键/缺字段省略与旧 W4 逐位一致；W4 fixtures 264（HTTP 114 + service 144 + sync 6）与 `case_collection_w4_parity`（150）全绿。
- **内部并发差异（残余风险）**：W4 服务状态挂单 mutex，W4 API 间的 DB 调用串行化（旧实现无锁并发；低频页面路径，无契约/测试暴露）；同步 worker 仍单线程串行、job 执行期间不持状态锁；`CaseCollectionRuntime` 对外 API（`running_snapshot`/`is_running`/`wait_idle`/`EnqueueResult.to_json`）保持。
- **测试**：`cargo test --manifest-path rust/Cargo.toml -p richer-web -p richer-analysis --offline` → **383 passed / 0 failed / 0 ignored**（richer-web 29 结果行/187 passed，含 lib 16；richer-analysis 30 结果行/196 passed；W4：w4_parity 3、w4_server 2、w4_unit 21、case_collection_units 14（+3）、case_collection_w4_parity 2）；`RUSTFLAGS="-D warnings" cargo check -p richer-web -p richer-analysis --tests --offline` 0 warning；`cargo check -p richer-cli --tests --offline` 通过（共享核心 API 兼容）。
- **tamper 反证**：① `WebDbRepo::upsert` 强制 `ignoreDuplicates=false` → `w4_parity::w4_service_fixtures_parity` FAILED；② 共享 `enqueue_sync` 去重检查禁用 → `case_collection_units` `h_sweep_and_serial_chain`/`k_owned_service_dequeue_complete` FAILED；③ 共享 ticks 水位回写改恒 0 → `case_collection_units` `e_ticks_keyset...`/`f_failure_keeps_watermark...`/`f_guardrail_200000...` FAILED；均恢复后全绿。
- **静态纪律**：修改的生产文件无 `unwrap/expect/panic/unsafe/SystemTime/.round()/Date::now/dbg!`；无新增外部 crate。

### B. M6 W8/W6/W7 残余逐项处置
- **已修（低风险，补单测、官方 fixtures 全绿）**：
  - **W8-R1**（嵌套对象参数父键空白 trim）：`ave_client::base` 的 `visitParamEntry` 按 axios `toFormData` 语义——visitor 当前键 trim，但递归 `path` 追加原始键（根键/叶键 trim）；补 4 例单测（`{" a ":{" b ":1}}`→`+a+%5Bb%5D=1` 等）。
  - **W8-N6（部分：experiment id 过滤/响应类型）**：`wallet_analysis` 的 `_getExperimentTokens` 按 JS 原值 `.eq('experiment_id', exp.id)`（缺失→null 过滤值、数字保持数字），annotated token 的 `experimentId` 透传原始 `exp.id`（缺失省略）；补 w8_unit 断言。
  - **W6-N4**：`js::js_number` 补 `0o`/`0O` 八进制前缀（`Number("0o17")=15`；`parseInt` 无 radix 仍不识别）；补 w6_unit。
  - **W6-N8**：buy-point-set `points` 非数组错误文案对齐 JS `(doc.points || []).filter is not a function`；补 w6_unit。
  - **W7-N3**：api-status apidance 余额解析改 `parseInt(trim, 10)`（`"0x10"`→0 而非 16）；`format_locale_number_en_us` 整数大数按 JS 最短十进制展开（`1e30`→`1,000,…(30 个 0)`）再分组；补 w7_unit（含端到端探针）。
- **留档不修（非阻断/上游违约或大改）**：
  - **W8-N3 / W6-N2（`1e400` 畸形上游数字）**：JS `JSON.parse` 得 Infinity（响应序列化 null/字符串化 "Infinity"，且经真值分支会参与映射），Rust `serde_json` 拒绝解析；需把整条 AVE 客户端/roster 链路改为 JsVal/Infinity 模型，属大改且上游违约数据，留档（建议并入 DIV-M6-005 注记口径，不改既有登记）。
  - **W8-N4（`/api/wallet/query` 串行）**：JS `Promise.all` 并发、Rust 顺序；请求发起顺序（info→tokens）与成功响应一致，两请求均发出、错误优先级测试保持；改并发会与 FakeAveHttp 固定 stub 录制顺序冲突并引入错误先后不确定性，留档。
  - **W8-N6 其余**：`stats` 原型键（`__proto__`/`constructor`/`toString`）JS 普通对象原型链 quirk、primitive token 元素整数索引键 JSON 字节序（canonical 已相等）；均在合成域，留档。
  - **W7-N1**（毕业查询重试间 sleep(1000)）：需注入 Sleeper/调整时序，留档；**W7-N2** api-status 两 provider 串行同 N4 留档；**W7-N4..N12 / W6-N1/N2/N3/N5/N6/N7/N9/N10 / W1–W5 其余 N 项**：非阻断规范/合成/文案/并发边缘，留档待 Gate 6 前统一裁定；`divergence.json` 既有 accepted 项未改。
