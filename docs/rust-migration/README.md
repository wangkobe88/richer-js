# richer-js 后端 Rust 迁移（M0 基座 → M1–M6 推进中）

> 完整方案：用户已批计划存档于对话计划文件；本目录是迁移过程资产与台账单一入口。
> 最后同步：2026-12-25（UTC 2026-12-24T22:20Z；HEAD `23906a68b`）；事实源：`git log`、`gates/qa-*.md` 最新结论、`rust/fixtures/**` 实际文件、`divergence.json`、`active-surface.md`。

## 现状一览

| 里程碑 | 状态 | 关键证据 / 说明 |
|---|---|---|
| M0 基座/现役面盘点/团队/对拍框架/工具链 | **已完成 · Gate 0 已审批（2026-12-24）** | baseline `093732b3`；11 crates 骨架；compare 工具；pointType 29 / sellPointType 7 / 门臂 119 / FA 键 490 / 路由 204 / JS 测试 491 |
| M1 纯计算内核（strategy/core/fa） | **进行中 · 全部切片 QA PASS，待用户 Gate 1 审批** | T1/T2 PASS（`d05bf52a`，1578+564 cases）；T3 PASS（`04c6d535`，331 cases/6 jsOnly）；core leaves PASS（`33221b3f`：jsnum 6008 / launch-price 228 / shared 19 / monitors 37）；FA T4a–T4i **全部 QA PASS**（490 键，182 fixtures/34082 ops/5974 expects；T4i 复验 2 PASS `3356c2b4`/报告 `1f315a97`；Q5 full 2.24×/fast 3.68×/cheap 2.88×）。T4d 已按 2026-12-25 daily sybil roster 更新（825→831，`0a6d8fc15`）重录 fixtures（`422e87a2`），全 workspace 测试复跑全绿 175 blocks |
| M2 回测引擎闭环 + 跑批切换 | **进行中 · specs/batch1/batch2 QA PASS；T2–T7/T9 并行 WIP（未合并，不算 PASS）** | specs QA PASS（backtest-engine sha `65195d61…`；tick-cache-writebuffer-stats sha `c2d59be4…`）；第一批 PASS（`b9c53255`/报告 `195b815a`，34 fixtures/60 tests）；第二批复验 3 PASS（`570672b8`/报告 `b851982a`，131 targeted tests；workspace 1299 passed）。**T2–T7/T9 在并行分支 `feat/m2-t2-t4`（worktree `/private/tmp/rm-m2-loop`）未提交/未合并/未 QA**；待：DB/TickQueryClient adapter、runner 生产入口/ENGINE 分发、factorSellFilter T6、E1 平台并集、T1/T3/T9 fixtures/recorder |
| M3 市场分析 + 策略迭代工具链 | **进行中 · 核心分析 + tools 全批 QA PASS；T13 并行 WIP；Gate 3 未完成** | 7 份规格 QA PASS（point-type-routing `431b5064` / tpa-sell `ce54a2c8` / buy-point `ce7ca95f` / cheat `3e9ff271` / factor-checks `91727f08` / wallet-profile-scoring `4565dcfa` / analysis-tools `7e5dfa14`）。PASS 实现：point-type-routing（`269b3b42→6c6d6700`/`019681a7`）；TPA/sell-gate 复验 2（`d2ac71ec`/`b53b1594`）；buy-point 复验 3（`544d99eb`/`f51047fa`）；cheat 复验 4（`544d99eb→b02e7bd0→6d2a5129`/`1f89ae8a`；9 文件/29 fixtures/595 ops/16 jsOnly）；factor-checks 复验 2（`27ceeeec→0ae868f2`/`2c0c1f4e`；11 文件/47 fixtures/1947 ops/1 jsOnly）；wallet-profile-scoring 复验 2（`f06d7c9b→e644b953`/`1014fdf2`；14 fixtures/21 cli/20 tickCache；462 ops/454 runnable+8 jsOnly；DIV-M3-WALLET-004..011 `24585387`）。**tools 全批 PASS**：delivered subset 复验 4（`20189ac7→0f214162→56678e1a→f01cb335`/`8d11096b`；7 文件/234 ops/6 CLI cases）；batch2 复验 2（`2bf797e9`；6 文件/79 ops/53 cases）；batch3 复验 3（`8b4cbf746`/`90f263c07`；B1 Unicode 16.0 表闭合、N2 闭合）；T9 case-sync（`7d91508d0`；实现 `bef0f9180`/合并 `0eeb609dd`；报告 `fe80f43d4`；18 cases，case_collection core+CLI，DIV-M3-CASE-001）；T7 GMGN（`82987ec7e`；实现 `2f731f6af`/合并 `15a708527`；报告 `23906a68b`；31+25 cases，gmgn_client）。**tools 现 20 文件/495 ops/148 CLI cases**（index 与磁盘一致）。**T13 daily/scan-copy 在并行分支 `feat/m3-t13-daily`（worktree `/private/tmp/rm-m3-t13`）未合并、未 PASS**；真实 PostgREST/DB 工具网关仍占位；W4 web 共享核心尚未切到 `richer-analysis::case_collection` |
| M4 采集与实时数据链路 | **进行中 · collector-core + external-market 均 QA PASS，真实 adapter 待后续 slice** | collector-core 规格 PASS（`70e75bed`）、实现复验 2 PASS（`51c1c5e4`/`5c6a3724`，167 fixtures/1998 ops/479 expectIds/1 jsOnly）；external-market 规格 r4 PASS（sha `c8e653cd…`）、实现复验 2 PASS（`fa2fad3e`/`60c5d221`；B1–B4 closed；fixtures 8 文件/453 cases；core Decimal 1614 fuzz vectors + 13,753 oracle 0 mismatches；workspace 789 passed）；large replay 1500 manifest 已登记（合成确定性，N14 非阻塞）。**待**：真实 ANKR WSS/HTTP/ethers 生产 adapter（spec 允许后续 slice；M5/live 接入前必须完成）；`$jsDecimal` 未合入 core codec（N2） |
| M5 交易引擎 / 实盘执行 | **进行中 · specs + core/traders/orchestration/live 切片 PASS；生产接线与 M5-T9 全量待** | 规格 QA PASS：abstract-engine-mechanisms r5（`fd138dc2…`）/ traders-live r3（`c3caf31b…`）/ external r4（`c8e653cd…`），`a3342139`（O-15 CLOSED）。**engine core slice PASS**（`63d6098d→86701f3b`/`eb2577d6`；131 tests）；**traders-live slice PASS**（`b4187795→e263a6a8→73e8b984`/`7d9b194d`；B1–B7 closed；engine 309 tests/workspace 1241）；**orchestration slice PASS**（`03703df2→7fd76a85`/`a6073115`；B1–B5 closed；engine 324 tests/workspace 1268）；**live/manual/recovery slice PASS 复验 2**（`a0e2144d`；报告 `qa-m5-live-slice-verification.md` §7；B1–B4 全部 CLOSED；engine 409 passed/0 failed/0 ignored；M5-T9 harness 骨架 2 个 `eng-gate0-*` fixtures + `coverage.json` 全空）。**待**：production bridge/adapters/CLI、M5-T9 全量 oracle/coverage（29/7/119/490 差集门）、OQ-M5-16 OPEN；traders R8/R10/R12/R13、orchestration N1–N3 与 live 剩余非阻塞待收口 |
| M6 Web 后端 | **进行中 · W1–W8 全部 QA PASS，待用户 Gate 6 审批；W8 N1/N2 非阻断待裁** | 规格 QA PASS 复验 3（sha `50aab9aa…`，报告 `8361b4b5`；当前 spec sha `825636e7…`）；ave-api-client rv1 QA（sha `de8942c1…`）；**DIV-M6-001..012 已登记**；route-matrix 204（W 163/U 7/D 1/X 33）。**PASS**：W1 复验 4（`4407ac70`/`f5e85280`；8 文件/324 cases）；W2 复验 4（`4e65d1732`/`1d3fa9d45`；6 文件/282 cases；checked ToPrimitive 残留闭合）；W3 复验 3（`73d30e5bf`/`a78cfda93`；3 文件/505 cases：registries 28 + endpoints 171 + validate 306）；W4 复验 2（`1b9450227`/`416f2ca93`；3 文件/264 cases；B1/B4/B5 closed）；W5 复验（`7e07418c7`/`8b4cbf746`；7 文件/223 cases；B1/B2/page-param decode closed）；W6（`3dac398a2`/`b0115ebed` 含 §9；9 文件/78 cases；W6-B1 闭合）；W7（`2ace187c2`/`f6a38b66d`；6 文件/171 cases；12 路由）；W8（`23c097628`/`68098b4f4`；9 文件/433 cases；30 路由；**W8-N1/N2 非阻断待 Lead 裁定**，fix WIP 在未合并分支 `feat/m6-w8`）。**W1–W8 合计 51 文件/2280 cases**；W1/W2/W4/W5/W6/W7/W8 非阻塞项与 spec 文本同步待 Gate 6 前收口 |
| M7 收尾与 JS 冻结 | **未开始** | — |

- **已登记 fixtures**：`rust/fixtures/` 小 fixtures **369 文件**（10 个 `index.json` + `large-manifest.json` + `engine/coverage.json` 不入表）；统计 12,342 fixtureCount / 42,172 ops / 107,115,500 bytes；FA 182 / web w1–w8 51 文件 2280 cases / tools 20 文件 495 ops 148 CLI cases / M5-T9 2 个 `eng-gate0-*` 骨架 / 其余见 `fixture-index.json`。`pendingWipFixtures` 已清零；large fixtures 仍 2 条（external-market-large-replay-1500、bt.tick_cache.sample_js_base）。
- 语义基线：`093732b3`（tag `rust-migration-base-20261224`，见 `ledger.json`）。
- 当前注册表版本快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
- 注意：仅 M0 经用户 Gate 审批；M1–M6 均**不是 approved**，未 QA 实现不标 PASS；并行分支 WIP 不构成 PASS（见 `ledger.json` 的 `gatesDetail` / `blockers` / `workingTreeWip`）。
- 并行分支 WIP（未合并/未 QA）：`feat/m2-t2-t4`（M2 T2–T4，`/private/tmp/rm-m2-loop`）、`feat/m3-t13-daily`（M3 T13，`/private/tmp/rm-m3-t13`）、`feat/m6-w8`（W8-N1/N2 fix，`/private/tmp/rm-w8`）。

### 当前阻塞与下一步

1. **M6 Gate 6**：等待用户审批；W8-N1（`generate-labels` falsy 覆盖）/W8-N2（`CurlAveHttp` 临时配置 `create_new`/Drop/权限安全硬化）非阻断待 Lead 裁定，fix WIP 在未合并分支 `feat/m6-w8`（未 QA）；清理 W1/W2/W4/W5/W6/W7/W8 非阻塞项与 spec/README 文本同步。
2. **M3**：合并/验收 T13 daily/scan-copy（`feat/m3-t13-daily`）；补真实 PostgREST/DB 工具网关；W4 web 切共享 `case_collection` 核心；准备 Gate 3。
3. **M5**：完成 production bridge/adapters/CLI 与 M5-T9 全量 oracle/coverage（29/7/119/490 差集门）；关闭 OQ-M5-16；清理非阻塞遗留；准备 Gate 5。
4. **M2**：推进 `feat/m2-t2-t4`（T2–T7/T9）并 QA；接 DB/TickQueryClient adapter、runner 生产入口/ENGINE 分发、factorSellFilter T6、E1 平台并集；Gate 2 前补 E2E/全量覆盖。
5. **M4**：完成真实 ANKR WSS/HTTP/ethers adapter、`$jsDecimal` 入 core codec（N2）、N14 边界确认；准备 Gate 4。
6. **M1**：等待用户 Gate 1 审批；清理 `core/t3-extra.json` 未接线与 spec/index `specSha` 漂移；各 Gate 前统一台账同步。

## 目录

```
rust/                         Cargo workspace（11 crates）
rust/crates/richer-core/      比较器 / Decimal 方案A / 纯模块 / jsnum / launch-price / 共享叶子
rust/crates/richer-strategy/  ConditionEvaluator / StrategyEngine / point-type routing / gate0 / constants / strategy tools pure
rust/crates/richer-fa/        FourMemeFactorAggregator 490 键（T4a–T4i）
rust/crates/richer-analysis/  buy-point / TPA / sell-gate / cheat / factor-checks / wallet / tools libs
rust/crates/richer-backtest/  TickCache / WriteBuffer / Stats / Hourly / runner / BacktestEngine（T2–T4 WIP 未合并）
rust/crates/richer-collector/ collector-core / external-market（WSS / resolver / writer / backfill / 外盘）
rust/crates/richer-engine/    AbstractTradingEngine core/traders/orchestration/live slices
rust/crates/richer-web/       Web 后端（M6：W1–W8 全部 PASS；W8 fix WIP 在 feat/m6-w8）
rust/crates/richer-cli/       CLI / 跑批器 / M3 analysis-tools（delivered+batch2+batch3+T9+T7 PASS） / wallet CLI
rust/crates/richer-{config,supabase}/ 配置与 PostgREST 纯逻辑
rust/fixtures/                已登记小 fixtures 369 个文件（进 git；严格核对见 fixture-index.json；12 个 meta 文件不计；pendingWipFixtures 已清零）
docs/rust-migration/
  README.md                   本文件
  active-surface.md           现役功能面 + 停用模块剔除清单（Gate 0 审批）
  pointtype-arm-matrix.json   全量 pointType / 判据 / 门臂 / 因子键 覆盖单一真相源
  route-matrix.json           全量 Web 路由清单（M6 对照，204 条）
  test-matrix.json            491 个测试的 M0 初分类 + 当前 migrationProgress / blockers / nextSteps
  ledger.json                 模块↔crate↔状态↔QA 报告↔commit 台账（19 modules）
  divergence.json             迁移期间 JS 语义/安全偏离登记（DIV-M1/M2/M3/M4/M5/M6-*；含 DIV-M3-WALLET-004..011、DIV-M3-TOOLS-003/004、DIV-M3-CASE-001、DIV-M6-001..012）
  fixture-index.json          小 fixtures 全量登记（path/sha256/bytes/keyCount/requires/…）+ 大 fixture 路径/sha + pendingWipFixtures（空）
  specs/                      JS 语义规格（rm-js-archaeologist 产出）
  gates/                      各阶段 QA 报告与 Gate 审批留档（md 79 份，其中 qa-*.md 76 份；含 pm-sync-20261225.md）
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
2. **fixtures / spec sha 漂移**：point-type index `specSha256=ba4dd47b…` 为录制时 r2/r3 版本，当前 spec r4 为 `daa2b6f4…`；backtest index `specSha256=663febc2…`(v2.1) vs 当前 spec `65195d61…`(r5/v2.2)。external-market r4 `c8e653cd…` 同步；tools index 当前 spec `93805e45…` 同步；web fixtures 记录当前 spec `825636e7…`（QA 报告引用 rv2 `50aab9aa…` + W2/W3/W4 注记修订；W2 复验 4 已确认 spec 注记落地）。
3. **core/t3-extra.json（87 fixtures）** 已录制但当前 Rust parity 测试未引用（待接线）。
4. **大 fixtures**：仅 `external-market-large-replay-1500`（182 远端 + `large-manifest.json`，合成确定性序列，非真实抓包，QA N14 非阻塞）与 `bt.tick_cache.sample_js_base`（182 模板路径）已登记；FA `fa-large-*` 与 collector-core `large/` 尚未在 182 录制，不列入 `fixture-index.json`。
5. **各片非阻塞 QA 遗留**：M1 t3-extra 未接线；M2 T1/T3/T9 fixture/recorder 边界；M3 cheat N 项、factor-checks N1–N3、wallet N1/N4–N6/N8–N10（N7 台账已同步）、tools batch2 §6.5 / batch3（B1 Unicode16 已闭合、安全正则子集/进程探针 fail-closed 按 DIV-M3-TOOLS-003/004 accepted-lead）、T9（W4 web 尚未切共享 `case_collection`、真实 PostgREST 传输占位）、T7 N1–N4；M4 N2（`$jsDecimal` 未入 core codec）/N14（真实 adapter 未实现、large 合成序列）；M5 traders R8/R10/R12/R13、orchestration N1–N3、live slice 剩余非阻塞（并发定时事件时序、`failed_inserts` 常驻内存、`latencyTrace` 可选未埋点、metadata 极端类型边界）、OQ-M5-16 OPEN；M6 W1/W2 非阻塞（corrupt Huffman 文案、br DIV-M6-007、spec 文本、N28–N32）、W4 N1–N14（含 W4-B1 缺省注记）、W5 §5、W6-N1..N10、W7-N1..N12、W8-N1..N7（**W8-N1/N2 非阻断待 Lead 裁定，fix WIP 在未合并分支 `feat/m6-w8`**）；待在对应 Gate 前收口。
6. **当前 WIP 边界**：主树 `HEAD 23906a68b` 迁移代码/测试/fixtures 无未提交 WIP；并行分支 worktree 有未合并 WIP（`feat/m2-t2-t4` M2 T2–T4、`feat/m3-t13-daily` M3 T13、`feat/m6-w8` W8-N1/N2 fix，详见 `ledger.json.workingTreeWip`），均不构成 PASS。
7. **Gate 状态**：仅 M0 approved（2026-12-24）；M1–M6 均未获用户审批；M7 未开始。
