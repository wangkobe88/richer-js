# richer-js 后端 Rust 迁移（M0 基座 → M1–M6 推进中）

> 完整方案：用户已批计划存档于对话计划文件；本目录是迁移过程资产与台账单一入口。
> 最后同步：2026-12-25（UTC 2026-12-24T18:54:53Z 快照；HEAD 924ee4cb）；事实源：`git log`、`gates/qa-*.md` 最新结论、`rust/fixtures/**` 实际文件、`divergence.json`、`active-surface.md`。

## 现状一览

| 里程碑 | 状态 | 关键证据 / 说明 |
|---|---|---|
| M0 基座/现役面盘点/团队/对拍框架/工具链 | **已完成 · Gate 0 已审批（2026-12-24）** | baseline `093732b3`；11 crates 骨架；compare 工具；pointType 29 / sellPointType 7 / 门臂 119 / FA 键 490 / 路由 204 / JS 测试 491 |
| M1 纯计算内核（strategy/core/fa） | **进行中 · 全部切片实现 + QA PASS，待用户 Gate 1 审批** | T1/T2 PASS（`d05bf52a`，1578+564 cases）；T3 PASS（`04c6d535`，331 cases/6 jsOnly）；core leaves PASS（`33221b3f`：jsnum 6008 / launch-price 228 / shared 19 / monitors 37）；FA T4a–T4i **全部 QA PASS**（490 键，182 fixtures/34082 ops；T4i 复验 2 PASS `3356c2b4`/报告 `1f315a97`；Q5 full 2.24×/fast 3.68×/cheap 2.88×） |
| M2 回测引擎闭环 + 跑批切换 | **进行中 · 两批 QA PASS，剩余 T2–T7/T9/DB adapter 待做** | specs QA PASS（backtest-engine sha `65195d61…`；tick-cache-writebuffer-stats sha `c2d59be4…`）；第一批 PASS（`b9c53255`/报告 `195b815a`，34 fixtures/60 tests）；第二批复验 3 PASS（`570672b8`/报告 `b851982a`，含 B7 真实 PackRow/experiment_id；131 targeted tests）。待：T2–T7/T9、DB/TickQueryClient adapter、runner 生产入口/ENGINE 分发、factorSellFilter T6、E1 平台并集、bt-t1-*/eng-gate0-* fixtures/T9 recorder |
| M3 市场分析 + 策略迭代工具链 | **进行中 · 核心分析全部 PASS；tools 交付子集 PASS、batch2 已提交未 QA；整体 Gate 3 未完成** | 7 份规格 QA PASS（point-type-routing `431b5064` / tpa-sell `ce54a2c8` / buy-point `ce7ca95f` / cheat `3e9ff271` / factor-checks `91727f08` / wallet-profile-scoring `4565dcfa` / analysis-tools `7e5dfa14`）。PASS 实现：point-type-routing（`269b3b42→6c6d6700`/`019681a7`）；TPA/sell-gate 复验 2（`d2ac71ec`/`b53b1594`）；buy-point 复验 3（`544d99eb`/`f51047fa`）；cheat 复验 4（`544d99eb→b02e7bd0→6d2a5129`/`1f89ae8a`；9 文件/29 fixtures/595 ops/16 jsOnly）；factor-checks 复验 2（`27ceeeec→0ae868f2`/`2c0c1f4e`；11 文件/47 fixtures/1947 ops/1 jsOnly）；wallet-profile-scoring 复验 2（`f06d7c9b→e644b953`/`1014fdf2`；14 fixtures/21 cli/20 tickCache；462 ops/454 runnable+8 jsOnly；DIV-M3-WALLET-004..011 `24585387`）；**analysis-tools 交付子集复验 4 PASS**（`20189ac7→0f214162→56678e1a→f01cb335`/`8d11096b`；7 文件/234 ops/6 CLI cases，`golden_dog_cli` `__ROOT__`；token_classifier/cheat-regression/buy-point lib+mine_ladder/build-set-signals/golden-dog-miss/build-token-profiles/exp-types/exp-window/scan-unknown-factors/daily-parse）。**batch2 已提交 `924ee4cb` 未 QA**（buy-point state/run/build-set、strategy deploy/derive/migrate/clone、noconv、clone；6 fixtures 未入 tools/index）。**未实现**：GMGN 两工具+gmgn_client、case-sync、strategy_library 仓库、backtest-token-case、exp-cleanup、daily sybil/机器名单/run-daily；全部 DB 工具网关仍占位 |
| M4 采集与实时数据链路 | **进行中 · collector-core + external-market 均 QA PASS，真实 adapter 待后续 slice** | collector-core 规格 PASS（`70e75bed`）、实现复验 2 PASS（`51c1c5e4`/`5c6a3724`，167 fixtures/1998 ops/479 expectIds/1 jsOnly）；external-market 规格 r4 PASS（sha `c8e653cd…`）、实现复验 2 PASS（`fa2fad3e`/`60c5d221`；B1–B4 closed；fixtures 8 文件/453 cases；core Decimal 1614 fuzz vectors + 13,753 oracle 0 mismatches；workspace 789 passed）；large replay 1500 manifest 已登记（合成确定性，N14 非阻塞）。真实 ANKR WSS/HTTP/ethers 生产 adapter 未实现（spec 允许后续 slice；M5/live 接入前必须完成）；`$jsDecimal` 未合入 core codec（N2） |
| M5 交易引擎 / 实盘执行 | **进行中 · specs + core/traders/orchestration 切片 PASS；live/手工/恢复 WIP** | 规格 QA PASS：abstract-engine-mechanisms r5（`fd138dc2…`）/ traders-live r3（`c3caf31b…`）/ external r4（`c8e653cd…`），`a3342139`（O-15 CLOSED）。**engine core slice PASS**（`63d6098d→86701f3b`/`eb2577d6`；131 tests）；**traders-live slice PASS**（`b4187795→e263a6a8→73e8b984`/`7d9b194d`；B1–B7 closed；engine 309 tests/workspace 1241；4 traders/adapters/crypto/executors/telegram/event）；**orchestration slice PASS**（`03703df2→7fd76a85`/`a6073115`；B1–B5 closed；engine 324 tests/workspace 1268；编排127+traders66+既有131；lifecycle/buy/sell/fp_retry/scans/intervals/virtual/recover/external + FourMeme/Flap）。**未完成**：live 完整执行（`execute_buy_live/execute_sell_live` stub）、live 初始化/恢复/对账/PCS、手工队列（`abstract/manual.rs`，WIP）、真实 adapter（DB/Collector/SenderResolver/EventWriter stats/GateServices/TraderFactory/Telegram）、M5-T9 fixtures（`rust/fixtures/engine/**` 0 文件）；OQ-M5-16 OPEN；live/manual/recovery 为当前工作树 WIP |
| M6 Web 后端 | **进行中 · W1/W2 PASS；W3 实现已提交、QA 进行中；W4–W8 待** | web-server-core 规格 QA PASS 复验 3（sha `50aab9aa…`，报告 `8361b4b5`）；ave-api-client rv1 QA 同报告（sha `de8942c1…`）；**DIV-M6-001..009 已登记**（007 扩展 W1+W2 br 边界 `6acd3f0f`/`514a96dc`；008 curl adapter、009 OQ-16 `514a96dc`）；route-matrix 204（W 163/U 7/D 1/X 33）。**W1 PASS 复验 4**（`64ebb057→d1be4c06→52a1b1f5→4407ac70`/`f5e85280`；8 文件/324 cases；R3 closed）；**W2 PASS 复验 3**（`4f136c3b→0694c331→fea21ad5`/`c4f7574e`；6 文件/263 cases；B5-R closed）；**W3 实现 `a090de8f`**（3 文件/333 cases：HTTP 118 [registries 28 + endpoints 90] + validate 215）**QA 进行中，不标 PASS**；W4–W8 待 |
| M7 收尾与 JS 冻结 | **未开始** | — |

- 语义基线：`093732b3`（tag `rust-migration-base-20261224`，见 `ledger.json`）。
- 当前注册表版本快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
- 注意：仅 M0 经用户 Gate 审批；M1–M6 均**不是 approved**，未 QA 实现不标 PASS（见 `ledger.json` 的 `gatesDetail` / `blockers` / `workingTreeWip`）。

### 当前阻塞与下一步

1. **M6 W3**：实现 `a090de8f` + fixtures 3 文件/333 cases 已提交，QA 进行中（未出报告，不标 PASS）；W4–W8 实现待；W1/W2 非阻塞项（corrupt Huffman 文案、br DIV-M6-007、spec 文本、N28–N32）待收口。
2. **M3 analysis-tools**：batch2 `924ee4cb` 已提交但未 QA（6 fixtures 未入 tools/index，列 fixture-index pendingWipFixtures）；剩余工具（GMGN/case-sync/backtest-token-case/exp-cleanup/daily sybil 等）与真实 PostgREST 网关未完成；整体 M3 tools / Gate 3 未完成。
3. **M5 live/手工/恢复**：`live/manual/recovery` 切片为工作树未提交 WIP（abstract/{buy_path,intervals,lifecycle,live,mod,recover,signals,virtual}.rs、engine/fourmeme.rs、lib.rs、support/crypto.rs、abstract/manual.rs）；真实 adapter 与 M5-T9 fixtures 仍缺；OQ-M5-16 OPEN；traders QA R8/R10/R12、orchestration N1–N3 非阻塞待收口。
4. **M2** 剩余 T2–T7/T9/DB adapter/runner 生产接线；**M4** 真实 ANKR adapter + `$jsDecimal` core codec（N2）+ N14 合成大样本边界；**M6** W4–W8 实现。
5. M1 等待用户 Gate 1 审批；各 Gate 前清理非阻塞文档项（spec/index `specSha256` 漂移、`core/t3-extra.json` 未接线等）。

## 目录

```
rust/                         Cargo workspace（11 crates）
rust/crates/richer-core/      比较器 / Decimal 方案A / 纯模块 / jsnum / launch-price / 共享叶子
rust/crates/richer-strategy/  ConditionEvaluator / StrategyEngine / point-type routing / gate0 / constants / strategy tools pure
rust/crates/richer-fa/        FourMemeFactorAggregator 490 键（T4a–T4i）
rust/crates/richer-analysis/  buy-point / TPA / sell-gate / cheat / factor-checks / wallet / tools libs
rust/crates/richer-backtest/  TickCache / WriteBuffer / Stats / Hourly / runner / BacktestEngine
rust/crates/richer-collector/ collector-core / external-market（WSS / resolver / writer / backfill / 外盘）
rust/crates/richer-engine/    AbstractTradingEngine core/traders/orchestration slices / live & manual WIP
rust/crates/richer-web/       Web 后端（M6：W1/W2 PASS + W3 实现）
rust/crates/richer-cli/       CLI / 跑批器 / M3 analysis-tools + wallet CLI
rust/crates/richer-{config,supabase}/ 配置与 PostgREST 纯逻辑
rust/fixtures/                已登记小 fixtures 320 个文件（进 git；按 crate/目录统计见 fixture-index.json；另有 6 个 batch2 tools fixtures 列 pendingWipFixtures 未计入）
docs/rust-migration/
  README.md                   本文件
  active-surface.md           现役功能面 + 停用模块剔除清单（Gate 0 审批）
  pointtype-arm-matrix.json   全量 pointType / 判据 / 门臂 / 因子键 覆盖单一真相源
  route-matrix.json           全量 Web 路由清单（M6 对照，204 条）
  test-matrix.json            491 个测试的 M0 初分类 + 当前 migrationProgress / blockers / nextSteps
  ledger.json                 模块↔crate↔状态↔QA 报告↔commit 台账（19 modules）
  divergence.json             迁移期间 JS 语义/安全偏离登记（DIV-M1/M2/M3/M4/M5/M6-*，含 DIV-M3-WALLET-004..011 / DIV-M6-007..009）
  fixture-index.json          小 fixtures 全量登记（path/sha256/bytes/keyCount/requires/…) + 大 fixture 182 路径/sha + pendingWipFixtures
  specs/                      JS 语义规格（rm-js-archaeologist 产出）
  gates/                      各阶段 QA 报告与 Gate 审批留档（qa-*.md 57 份）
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
- 安全偏离：`divergence.json` 中 accepted-lead 条目（DIV-M4-001/002/003、DIV-M5-LIVE-001/002/003、DIV-M6-001..009、DIV-M3-WALLET-004..011 等）为唯一例外，须随台账留痕。

## Agent 团队与审批

团队定义：`plugins/rust-migration/agents/`，手册：`plugins/rust-migration/playbooks/`。
流程：PM 任务卡 → JS 语义 spec → Rust 开发（独立 worktree）→ QA 独立验证 → Lead 签名 → **用户 Gate 审批** 后才进入下一里程碑。
红线：不自行改策略语义；不得以 `active:false` 裁剪判据/臂；实盘只 shadow 不写单；不把停用服务顺手重写；语义歧义升级用户。

## 已知遗留 / 待补项（非阻塞或待 Gate 确认）

1. **policy 8 个非门臂名**：`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster` —— 已在 point-type-routing spec §2.6.1 全部溯源，不再悬空。
2. **fixtures / spec sha 漂移**：point-type index `specSha256=ba4dd47b…` 为录制时版本，当前 spec r4 为 `daa2b6f4…`；backtest index `specSha256=663febc2…`(v2.1) vs 当前 `65195d61…`(r5/v2.2)。external-market 已同步 r4 `c8e653cd…`；wallet/tools/web fixtures 记录当前 spec sha。
3. **core/t3-extra.json（87 fixtures）** 已录制但当前 Rust parity 测试未引用（待接线）。
4. **大 fixtures**：仅 `external-market-large-replay-1500`（182 远端 + `large-manifest.json`，合成确定性序列，非真实抓包，QA N14 非阻塞）与 `bt.tick_cache.sample_js_base`（182 模板路径）已登记；FA `fa-large-*` 与 collector-core `large/` 尚未在 182 录制，不列入 `fixture-index.json`。
5. **各片非阻塞 QA 遗留**：M3 cheat N 项、factor-checks N1–N3、wallet N1/N4–N6/N8–N10（N7 台账已同步）、tools N10 全部 DB 网关占位/N15 守卫边界；M4 external N2（`$jsDecimal` 未入 core codec）/N14（真实 adapter 未实现、large 合成序列）；M5 traders R8/R10/R12/R13、orchestration N1–N3、OQ-M5-16；M6 W1/W2 非阻塞（corrupt Huffman 文案、br DIV-M6-007、spec 文本、N28–N32）；M2 T1/T3/T9 fixture/recorder 边界；待在对应 Gate 前收口。
6. 当前工作树仅含 **M5 live/manual/recovery 切片** 未提交 WIP（详见 `ledger.json.workingTreeWip`）；M3 tools batch2 `924ee4cb` 与 M6 W3 `a090de8f` 已提交但分别未 QA / QA 进行中，均不构成 PASS。
