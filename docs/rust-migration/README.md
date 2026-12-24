# richer-js 后端 Rust 迁移（M0 基座 → M1–M6 推进中）

> 完整方案：用户已批计划存档于对话计划文件；本目录是迁移过程资产与台账单一入口。
> 最后同步：2026-12-25（UTC 2026-12-24T23:05Z；HEAD `59f56c837`）；事实源：`git log`、`gates/qa-*.md` 最新结论、`rust/fixtures/**` 实际文件、`divergence.json`、`active-surface.md`。

## 现状一览

| 里程碑 | 状态 | 关键证据 / 说明 |
|---|---|---|
| M0 基座/现役面盘点/团队/对拍框架/工具链 | **已完成 · Gate 0 已审批（2026-12-24）** | baseline `093732b3`；11 crates 骨架；compare 工具；pointType 29 / sellPointType 7 / 门臂 119 / FA 键 490 / 路由 204 / JS 测试 491 |
| M1 纯计算内核（strategy/core/fa） | **进行中 · 全部切片 QA PASS，待用户 Gate 1 审批** | T1/T2 PASS（`d05bf52a`，1578+564 cases）；T3 PASS（`04c6d535`，331 cases/6 jsOnly）；core leaves PASS（`33221b3f`：jsnum 6008 / launch-price 228 / shared 19 / monitors 37）；FA T4a–T4i **全部 QA PASS**（490 键，182 fixtures/34082 ops/5974 expects；T4i 复验 2 PASS `3356c2b4`/报告 `1f315a97`；Q5 full 2.24×/fast 3.68×/cheap 2.88×）。T4d 已按 2026-12-25 daily sybil roster 更新（825→831，`0a6d8fc15`）重录 fixtures（`422e87a2`）；全 workspace 测试绿（baseline 175 blocks）；仅 M0 经用户 Gate 审批，M1 待 Gate 1 |
| M2 回测引擎闭环 + 跑批切换 | **进行中 · T2/T3/T4 复验 2 PASS；T5/T7 QA 在途；T6 并行 WIP；待 Gate 2** | specs QA PASS（backtest-engine sha `65195d61…`；tick-cache-writebuffer-stats sha `c2d59be4…`）；第一批 PASS（`b9c53255`/报告 `195b815a`，34 fixtures/60 tests）；第二批复验 3 PASS（`570672b8`/报告 `b851982a`，131 targeted tests；workspace 1299 passed）。**T2/T3/T4 复验 2 PASS**（`01da182ca`/报告 `qa-m2-t2-t4-reverify2.md`；B1–B5 保持闭合，B2 累计 `maxTickRows` 回归 + N1 `build_load_config` raw `maxTickRows` 闭合；独立 31/31 probes；产品回归 62 suites 553 passed/0 failed/2 ignored，backtest 137/engine 416；`m2_t8_cli` 16 passed；T4 骨架 PASS）。**T5 买路径 / T7 执行账本/写库/统计已提交**（`24613ad67`/`51c975fff`，合并 `b0e5378b5`）——**QA 进行中**（`qa-m2-t5-t7-verification.md` 待出，未 PASS）。**T6 卖路径完整实现 WIP** 在分支 `feat/m2-t2-t4`（worktree `/private/tmp/rm-m2-loop`，未提交/未合并/未 PASS）。T8 跑批器已有（`m2_t8_cli` 16 passed）；T9 端到端/真实 Gate 待。**待**：T5/T7 QA、T6、T9、DB/TickQueryClient adapter、runner 生产入口/ENGINE 分发、E1 平台并集、T2–T4 非阻塞残余与 fixtures 缺口 |
| M3 市场分析 + 策略迭代工具链 | **进行中 · 核心分析 + 全部工具批 + T13 均 QA PASS；待用户 Gate 3 审批** | 7 份规格 QA PASS（point-type-routing `431b5064` / tpa-sell `ce54a2c8` / buy-point `ce7ca95f` / cheat `3e9ff271` / factor-checks `91727f08` / wallet-profile-scoring `4565dcfa` / analysis-tools `7e5dfa14`）。PASS 实现：point-type-routing（`269b3b42→6c6d6700`/`019681a7`）；TPA/sell-gate 复验 2（`d2ac71ec`/`b53b1594`）；buy-point 复验 3（`544d99eb`/`f51047fa`）；cheat 复验 4（`544d99eb→b02e7bd0→6d2a5129`/`1f89ae8a`；9 文件/29 fixtures/595 ops/16 jsOnly）；factor-checks 复验 2（`27ceeeec→0ae868f2`/`2c0c1f4e`；11 文件/47 fixtures/1947 ops/1 jsOnly）；wallet-profile-scoring 复验 2（`f06d7c9b→e644b953`/`1014fdf2`；14 fixtures/21 cli/20 tickCache；462 ops/454 runnable+8 jsOnly；DIV-M3-WALLET-004..011 `24585387`）。**tools 全部批 QA PASS**：delivered subset 复验 4（`20189ac7→0f214162→56678e1a→f01cb335`/`8d11096b`；7 文件/234 ops/6 CLI cases）；batch2 复验 2（`2bf797e9`；6 文件/79 ops/53 cases）；batch3 复验 3（`8b4cbf746`/`90f263c07`；B1 Unicode 16.0 表闭合、N2 闭合）；T9 case-sync（`7d91508d0`；实现 `bef0f9180`/合并 `0eeb609dd`；报告 `fe80f43d4`；18 cases，case_collection core+CLI，DIV-M3-CASE-001）；T7 GMGN（`82987ec7e`；实现 `2f731f6af`/合并 `15a708527`；报告 `23906a68b`；31+25 cases，gmgn_client）。**T13 daily/scan-copy QA PASS**（B1 修复 `87cef3022`/合并 `0223777f0`；初验 `4135c0c92` FAIL B1 → 复验 `59f56c837`/报告 `qa-m3-t13-daily-reverify.md` PASS；scan-copy/sybil/machine roster/daily_parse；新 4 fixtures + roster_pure 40 + daily_parse 35）。**tools 现 24 文件/535 ops/535 expectIds/180 CLI cases**（全部工具已迁，index 与磁盘一致；specSha `6e7931f6…`）。**待**：真实 PostgREST/DB 工具传输仍占位 fail-loud（`Unavailable*`）；W4 web 尚未切共享 `richer-analysis::case_collection`；T13 非阻塞残余（gzip 字节差/错误文案/OQ-7 run-daily 不迁）；Gate 3 待用户审批 |
| M4 采集与实时数据链路 | **进行中 · collector-core + external-market 均 QA PASS；真实 adapter/codec 待；Gate 4 待用户审批** | collector-core 规格 PASS（`70e75bed`）、实现复验 2 PASS（`51c1c5e4`/`5c6a3724`，167 fixtures/1998 ops/479 expectIds/1 jsOnly）；external-market 规格 r4 PASS（sha `c8e653cd…`）、实现复验 2 PASS（`fa2fad3e`/`60c5d221`；B1–B4 closed；fixtures 8 文件/453 cases；core Decimal 1614 fuzz vectors + 13,753 oracle 0 mismatches；workspace 789 passed）；large replay 1500 manifest 已登记（合成确定性，N14 非阻塞）。**待**：真实 ANKR WSS/HTTP/ethers 生产 adapter（spec 允许后续 slice；M5/live 接入前必须完成）；`$jsDecimal` 未合入 core codec（N2）；N14 边界确认；Gate 4 待用户审批 |
| M5 交易引擎 / 实盘执行 | **进行中 · specs + core/traders/orchestration/live slice + M5-T9 harness/coverage 均 PASS；生产接线与部分 eng-* 待；Gate 5 待用户审批** | 规格 QA PASS：abstract-engine-mechanisms r5（`fd138dc2…`）/ traders-live r3（`c3caf31b…`）/ external r4（`c8e653cd…`），`a3342139`（O-15 CLOSED）。**engine core slice PASS**（`63d6098d→86701f3b`/`eb2577d6`；131 tests）；**traders-live slice PASS**（`b4187795→e263a6a8→73e8b984`/`7d9b194d`；B1–B7 closed；engine 309 tests/workspace 1241）；**orchestration slice PASS**（`03703df2→7fd76a85`/`a6073115`；B1–B5 closed；engine 324 tests/workspace 1268）；**live/manual/recovery slice PASS 复验 2**（`a0e2144d`；报告 `qa-m5-live-slice-verification.md` §7；B1–B4 closed；engine 409 passed/0 failed/0 ignored）；**M5-T9 harness/coverage PASS**（`6a92c8b88→e063f2620`/报告 `ccfafaa8e` `qa-m5-t9-harness-verification.md`；**184 engine fixtures = 177 JS-oracle 生成 + 7 gate0**；coverage diff=0 **29/7/119/490**；`richer-engine` 416/416；3 JS 测试债修复；N1–N7 非阻塞）。**待**：完整生产 adapter/CLI（DB/collector/ChainRpc/PriceOracle/Trader bridge/ExecutorRepo/EnginePorts 装配与 CLI 入口）、部分 `eng-*` 录制（gate0 仅 7/11）、OQ-M5-16 OPEN、182 大 fixture 包；Gate 5 待用户审批 |
| M6 Web 后端 | **进行中 · W1–W8 全部 QA PASS（W8 447），待用户 Gate 6 审批；W8 N3/N4/R1/N6 非阻塞残余** | 规格 QA PASS 复验 3（sha `50aab9aa…`，报告 `8361b4b5`；当前 spec sha `825636e7…`）；ave-api-client rv1 QA（sha `de8942c1…`）；**DIV-M6-001..012 已登记**；route-matrix 204（W 163/U 7/D 1/X 33）。**PASS**：W1 复验 4（`4407ac70`/`f5e85280`；8 文件/324 cases）；W2 复验 4（`4e65d1732`/`1d3fa9d45`；6 文件/282 cases）；W3 复验 3（`73d30e5bf`/`a78cfda93`；3 文件/505 cases）；W4 复验 2（`1b9450227`/`416f2ca93`；3 文件/264 cases；B1/B4/B5 closed）；W5 复验（`7e07418c7`/`8b4cbf746`；7 文件/223 cases）；W6（`3dac398a2`/`b0115ebed` 含 §9；9 文件/78 cases）；W7（`2ace187c2`/`f6a38b66d`；6 文件/171 cases；12 路由）；**W8 复验 PASS**（N1/N2/N5–N7 修复 `c69126b28`/合并 `24c0753e6`；报告 `96860206b` `qa-m6-w8-reverify.md`；W8-N1 10 HTTP+4 service 反例、W8-N2 `CurlAveHttp` 安全硬化、N5/N6/N7 闭合；9 文件/**447** cases；30 路由；回归 173 tests；recorder 全切片逐字节一致）。**W1–W8 合计 51 文件/2294 cases**；残余 W8-N3（`1e400` 4 例）/W8-N4（`/api/wallet/query` 串行）/W8-R1（嵌套对象参数父键空白 trim）/W8-N6 合成域残留非阻塞；W1/W2/W4/W5/W6/W7 其余非阻塞与 spec 文本同步待 Gate 6 前收口 |
| M7 收尾与 JS 冻结 | **未开始** | — |

- **已登记 fixtures**：`rust/fixtures/` 小 fixtures **562 文件**（13 个 meta 文件不入表：10 个 `index.json` + `backtest/fixture-index.json` + `large-manifest.json` + `engine/coverage.json`）；统计 12,549 fixtureCount / 42,212 ops / 108,348,382 bytes；FA 182 / web w1–w8 51 文件 2294 cases / tools 24 文件 535 ops 535 expectIds 180 CLI cases / engine 184（177 JS-oracle + 7 gate0）/ M2 backtest 13 文件 42（旧 6 文件 35 + 新 M2-T2/T3/T4 7 文件）/ 其余见 `fixture-index.json`。`pendingWipFixtures` 为空；large fixtures 仍 2 条（external-market-large-replay-1500、bt.tick_cache.sample_js_base）。
- 语义基线：`093732b3`（tag `rust-migration-base-20261224`，见 `ledger.json`）。
- 当前注册表版本快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
- 注意：仅 M0 经用户 Gate 审批；M1–M6 均**不是 approved**，未 QA 实现不标 PASS；T5/T7 QA 在途、T6 WIP 不构成 PASS（见 `ledger.json` 的 `gatesDetail` / `blockers` / `workingTreeWip`）。
- 并行分支/在途：`feat/m2-t2-t4`（worktree `/private/tmp/rm-m2-loop`）有未提交 T6 卖路径 WIP；QA worktree `/private/tmp/qa-m2-t5-t7`（detached `b0e5378b5`）T5/T7 QA in-flight；先前 `feat/m3-t13-daily`（合并 `0223777f0`）与 `feat/m6-w8`（合并 `24c0753e6`）已合入 main 并 QA PASS。

### 当前阻塞与下一步

1. **M6 Gate 6**：等待用户审批；处理/留档 W8-N3/N4/R1/N6 残余；清理 W1/W2/W4/W5/W6/W7 非阻塞项与 spec/README 文本同步。
2. **M3 Gate 3**：等待用户审批；补真实 PostgREST/DB 传输（替换 `Unavailable*` 占位）；W4 web 切共享 `case_collection` 核心；收口 T13 非阻塞残余。
3. **M5 Gate 5**：等待用户审批；完成 production adapter/CLI、剩余 `eng-*` 录制、182 大 fixture；关闭 OQ-M5-16；清理 M5-T9 N1–N7 与既有非阻塞遗留。
4. **M2**：完成 T5/T7 QA（`qa-m2-t5-t7-verification.md`）；完成并合并/复验 T6 卖路径；补 T9 E2E/真实 Gate、DB/TickQueryClient adapter、runner 生产入口/ENGINE 分发、E1 平台并集；清理 T2–T4 非阻塞残余与 fixtures 缺口；准备 Gate 2。
5. **M4 Gate 4**：等待用户审批；完成真实 ANKR WSS/HTTP/ethers adapter、`$jsDecimal` 入 core codec（N2）、N14 边界确认。
6. **M1 Gate 1**：等待用户审批；清理 `core/t3-extra.json` 未接线与 spec/index `specSha` 漂移。

## 目录

```
rust/                         Cargo workspace（11 crates）
rust/crates/richer-core/      比较器 / Decimal 方案A / 纯模块 / jsnum / launch-price / 共享叶子
rust/crates/richer-strategy/  ConditionEvaluator / StrategyEngine / point-type routing / gate0 / constants / strategy tools pure
rust/crates/richer-fa/        FourMemeFactorAggregator 490 键（T4a–T4i）
rust/crates/richer-analysis/  buy-point / TPA / sell-gate / cheat / factor-checks / wallet / tools libs（含 copy_scan/roster）
rust/crates/richer-backtest/  TickCache / WriteBuffer / Stats / Hourly / 跑批器 / BacktestEngine（T2–T4 PASS；T5/T7 QA 在途；T6 WIP）
rust/crates/richer-collector/ collector-core / external-market（WSS / resolver / writer / backfill / 外盘）
rust/crates/richer-engine/    AbstractTradingEngine core/traders/orchestration/live slices + M5-T9 harness（184 fixtures）
rust/crates/richer-web/       Web 后端（M6：W1–W8 全部 PASS；W8 447 cases）
rust/crates/richer-cli/       CLI / 跑批器 / M3 analysis-tools（24 files/535 ops/180 CLI cases 全部 PASS）
rust/crates/richer-{config,supabase}/ 配置与 PostgREST 纯逻辑
rust/fixtures/                已登记小 fixtures 562 个文件（进 git；严格核对见 fixture-index.json；13 个 meta 文件不计；pendingWipFixtures 空）
docs/rust-migration/
  README.md                   本文件
  active-surface.md           现役功能面 + 停用模块剔除清单（Gate 0 审批）
  pointtype-arm-matrix.json   全量 pointType / 判据 / 门臂 / 因子键 覆盖单一真相源
  route-matrix.json           全量 Web 路由清单（M6 对照，204 条）
  test-matrix.json            491 个测试的 M0 初分类 + 当前 migrationProgress / blockers / nextSteps
  ledger.json                 模块↔crate↔状态↔QA 报告↔commit 台账（19 modules）
  divergence.json             迁移期间 JS 语义/安全偏离登记（DIV-M1/M2/M3/M4/M5/M6-*；含 DIV-M3-WALLET-004..011、DIV-M3-TOOLS-003/004、DIV-M3-CASE-001、DIV-M6-001..012）
  fixture-index.json          小 fixtures 全量登记（562 文件 path/sha256/bytes/keyCount/requires/…）+ 大 fixture 路径/sha + pendingWipFixtures（空）
  specs/                      JS 语义规格（rm-js-archaeologist 产出）
  gates/                      各阶段 QA 报告与 Gate 审批留档（md 88 份，其中 qa-*.md 83 份；含 pm-sync-20261225.md、pm-sync-20261225-r2.md）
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
cargo test --manifest-path rust/Cargo.toml -p richer-analysis -p richer-cli --offline
cargo test --manifest-path rust/Cargo.toml -p richer-collector --offline
cargo test --manifest-path rust/Cargo.toml -p richer-engine --offline
cargo test --manifest-path rust/Cargo.toml -p richer-web --offline

# M5-T9 coverage 门（29/7/119/490 差集 = 0）
node scripts/rust-parity/check-m5-coverage.cjs --report <tmp>

# JS↔Rust 严格对拍比较器 + 单测
node scripts/rust-parity/compare.cjs --js js.json --rust rust.json [--abs-tol 1e-9] [--rel-tol 1e-9] [--json]
node test/_test_rust_parity_compare.cjs

# 重新提取 pointType/判据/臂/因子键/路由/测试映射
node scripts/rust-parity/extract-matrix.cjs

# Rust CLI 骨架
cargo run --manifest-path rust/Cargo.toml -p richer-cli -- status
```

> 182 跑批/部署仍须遵守红线 15/16（checkout 硬断言 + 树内版本打印 + 完整性三条）；本地只读盘点，不跑重查询/不重编译。

## 严格对拍契约（不可放宽）

- 非浮点字段（bool/string/null/对象结构/数组顺序/门层三元组/拒绝码）：**逐位一致**。
- 浮点字段：abs/rel ≤ 1e-9（两侧实现：`rust/crates/richer-core/src/compare.rs` ↔ `scripts/rust-parity/compare.cjs`，各自单测锁定）。
- **缺失字段 ≠ null**；对象键序无关、数组顺序敏感。
- 停用服务字段：按 JS 停用态默认值/空值迁移并纳入对拍。
- **pointType / 判据 / 臂全量迁移**：`active:false` 不是删代码的理由；M1/M3 必须逐类型/逐臂临时开启对拍（`pointtype-arm-matrix.json` 100% 覆盖：29 pointType / 7 sellPointType / 119 门臂 / 490 键）。
- 安全偏离：`divergence.json` 中 accepted-lead 条目（DIV-M1-CORE-001、DIV-M2-001..003、DIV-M3-002/WALLET-004..011/TOOLS-001..004/CASE-001、DIV-M4-001..003、DIV-M5-LIVE-001..003/CORPUS、DIV-M6-001..012 等）为唯一例外，须随台账留痕。

## Agent 团队与审批

团队定义：`plugins/rust-migration/agents/`，手册：`plugins/rust-migration/playbooks/`。
流程：PM 任务卡 → JS 语义 spec → Rust 开发（独立 worktree）→ QA 独立验证 → Lead 签名 → **用户 Gate 审批** 后才进入下一里程碑。
红线：不自行改策略语义；不得以 `active:false` 裁剪判据/臂；实盘只 shadow 不写单；不把停用服务顺手重写；语义歧义升级用户。

## 已知遗留 / 待补项（非阻塞或待 Gate 确认）

1. **policy 8 个非门臂名**：`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster` —— 已在 point-type-routing spec §2.6.1 全部溯源，不再悬空。
2. **fixtures / spec sha 漂移**：point-type index `specSha256=ba4dd47b…` 为录制时 r2/r3 版本，当前 spec r4 为 `daa2b6f4…`；backtest index `specSha256=663febc2…`(v2.1) vs 当前 spec `65195d61…`(r5/v2.2)。external-market r4 `c8e653cd…` 同步；tools index 当前 spec v6 `6e7931f6…` 同步（T13 更新全部 24 fixtures sha/specSha）；web fixtures 记录当前 spec `825636e7…`（ave-api-client rv1 已随 W8 修复同步；W2 复验 4 已确认 spec 注记落地）。`rust/fixtures/backtest/fixture-index.json` 的 `pendingPm`/`status` 文本仍是录制时值（rust/fixtures 只读边界，PM 已在 `fixture-index.json` 登记其中 7 个 M2-T2/T3/T4 fixtures）。
3. **core/t3-extra.json（87 fixtures）** 已录制但当前 Rust parity 测试未引用（待接线）。
4. **大 fixtures**：仅 `external-market-large-replay-1500`（182 远端 + `large-manifest.json`，合成确定性序列，非真实抓包，QA N14 非阻塞）与 `bt.tick_cache.sample_js_base`（182 模板路径）已登记；FA `fa-large-*`、collector-core `large/` 与 M5-T9 182 大 fixture 包尚未在 182 录制，不列入 `fixture-index.json`。
5. **各片非阻塞 QA 遗留**：M1 t3-extra 未接线；M2 T2–T4 残余（B2 调度模型残余、B3 缺 `block_number`/`log_index` raw Null、前序 N3–N12、13 项 fixtures 覆盖缺口、backtest index specSha 漂移）；M2 T5/T7 QA 在途（不标 PASS）；T6 WIP；M3 cheat N 项、factor-checks N1–N3、wallet N1/N4–N6/N8–N10、tools batch2 §6.5 / batch3（spec 措辞残余，B1/N2 已闭合、安全正则子集/进程探针 fail-closed 按 DIV-M3-TOOLS-003/004 accepted-lead）、T9（W4 web 尚未切共享 `case_collection`、真实 PostgREST 传输占位）、T7 N1–N4、T13（gzip 压缩字节差、Node 栈/错误文案、已登记 `walletsStat` 数组边角、OQ-7 run-daily 不迁、CopyScanGateway/MachineRosterGateway 真实 transport 占位 fail-loud）；M4 N2（`$jsDecimal` 未入 core codec）/N14（真实 adapter 未实现、large 合成序列）；M5 traders R8/R10/R12/R13、orchestration N1–N3、live slice 剩余非阻塞、M5-T9 N1–N7（`--case` 文档、`strict-key-order` 未实现、JS 门禁 `check-m5-coverage.cjs` 加固、浮点 spec 口径、harness 严格度、recorder `--out` gate0、catch 静默）、OQ-M5-16 OPEN；M6 W1/W2 非阻塞（corrupt Huffman 文案、br DIV-M6-007、spec 文本、N28–N32）、W4 N1–N14（含 W4-B1 缺省注记）、W5 §5、W6-N1..N10、W7-N1..N12、W8 残余（W8-N3 `1e400` 4 例、W8-N4 `/api/wallet/query` 串行、W8-R1 嵌套对象父键空白 trim、W8-N6 合成域残留）；待在对应 Gate 前收口或留档。
6. **当前 WIP 边界**：主树 `HEAD 59f56c837` 迁移代码/测试/fixtures 无未提交 WIP（主树另有既有未跟踪文件 `.claude/`、`config/strategy-packs/` 及两个 `2.js` 副本，未纳入本次同步）；`feat/m2-t2-t4` worktree（`/private/tmp/rm-m2-loop`）有未提交 T6 卖路径 WIP；QA worktree `/private/tmp/qa-m2-t5-t7`（detached `b0e5378b5`）T5/T7 QA in-flight；先前 `feat/m3-t13-daily`、`feat/m6-w8` 已合入 main 并 QA PASS（详见 `ledger.json.workingTreeWip`），在途/WIP 均不构成 PASS。
7. **Gate 状态**：仅 M0 approved（2026-12-24）；M1–M6 均未获用户审批（M1 Gate 1 / M2 Gate 2 / M3 Gate 3 / M4 Gate 4 / M5 Gate 5 / M6 Gate 6 全部待批）；M7 未开始。
