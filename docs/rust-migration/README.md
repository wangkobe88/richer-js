# richer-js 后端 Rust 迁移（M0 基座 → M1–M6 推进中）

> 完整方案：用户已批计划存档于对话计划文件；本目录是迁移过程资产与台账单一入口。
> 最后同步：2026-12-25（UTC 2026-12-24T17:27:51Z 快照；HEAD 1ee36a81）；事实源：`git log`、`gates/qa-*.md` 最新结论、`rust/fixtures/**` 实际文件、`divergence.json`、`active-surface.md`。

## 现状一览

| 里程碑 | 状态 | 关键证据 / 说明 |
|---|---|---|
| M0 基座/现役面盘点/团队/对拍框架/工具链 | **已完成 · Gate 0 已审批（2026-12-24）** | baseline `093732b3`；11 crates 骨架；compare 工具；pointType 29 / sellPointType 7 / 门臂 119 / FA 键 490 / 路由 204 / JS 测试 491 |
| M1 纯计算内核（strategy/core/fa） | **进行中 · 全部切片实现 + QA PASS，待用户 Gate 1 审批** | T1/T2 PASS（`d05bf52a`，1578+564 cases）；T3 PASS（`04c6d535`，331 cases/6 jsOnly）；core leaves PASS（`33221b3f`：jsnum 6008 / launch-price 228 / shared 19 / monitors 37）；FA T4a–T4i **全部 QA PASS**（490 键，182 fixtures/34082 ops；T4i 复验 2 PASS `3356c2b4`/报告 `1f315a97`；Q5 full 2.24×/fast 3.68×/cheap 2.88×） |
| M2 回测引擎闭环 + 跑批切换 | **进行中 · 两批 QA PASS，剩余 T2–T7/T9/DB adapter 待做** | specs QA PASS（backtest-engine sha `65195d61…`；tick-cache-writebuffer-stats sha `c2d59be4…`）；第一批 PASS（`b9c53255`/报告 `195b815a`，34 fixtures/60 tests）；第二批复验 3 PASS（`570672b8`/报告 `b851982a`，含 B7 真实 PackRow/experiment_id；131 targeted tests）。待：T2–T7/T9、DB/TickQueryClient adapter、runner 生产入口/ENGINE 分发、factorSellFilter T6、E1 平台并集、bt-t1-*/eng-gate0-* fixtures/T9 recorder |
| M3 市场分析 + 策略迭代工具链 | **进行中 · 核心实现全部 PASS（cheat/factor-checks 已复验），wallet WIP，analysis-tools 待** | 7 份规格 QA PASS（point-type-routing `431b5064` / tpa-sell `ce54a2c8` / buy-point `ce7ca95f` / cheat `3e9ff271` / factor-checks `91727f08` / wallet-profile-scoring `4565dcfa` / analysis-tools `7e5dfa14`）；point-type-routing PASS（`269b3b42→6c6d6700`/报告 `019681a7`）；TPA/sell-gate 复验 2 PASS（`d2ac71ec`/报告 `b53b1594`）；buy-point 复验 3 PASS（`544d99eb`/报告 `f51047fa`）；**cheat-analysis 复验 4 PASS**（`544d99eb→b02e7bd0→6d2a5129`/报告 `1f89ae8a`；B1–B5 闭合；9 文件/29 fixtures/595 ops/16 jsOnly）；**factor-checks 复验 2 PASS**（`27ceeeec→0ae868f2`/报告 `2c0c1f4e`；B1–B3 闭合；11 文件/47 fixtures/1947 ops/1 jsOnly）。**wallet-profile-scoring 实现进行中**（工作树未提交/未 QA；untracked `wallet-profile-scoring.json` 14 fixtures/409 expects）；analysis-tools 实现待 |
| M4 采集与实时数据链路 | **进行中 · collector-core + external-market 均 QA PASS，真实 adapter 待后续 slice** | collector-core 规格 PASS（`70e75bed`）、实现复验 2 PASS（`51c1c5e4`/报告 `5c6a3724`，167 fixtures/1998 ops/479 expectIds/1 jsOnly）；external-market 规格 r4 PASS（sha `c8e653cd…`）、**实现复验 2 PASS**（`fa2fad3e`/报告 `60c5d221`；B1–B4 闭合；fixtures **8 文件/453 cases**（原 450+3）；core Decimal 1614 fuzz vectors + 13,753 oracle 0 mismatches；workspace 789 passed）；large replay 清单已登记（`external-market-large-replay-1500`，合成确定性 1500 行，N14 非阻塞）。真实 ANKR WSS/HTTP/ethers 生产 adapter 未实现（spec 允许后续 slice；M5/live 接入前必须完成）；`$jsDecimal` 未合入 core codec（N2） |
| M5 交易引擎 / 实盘执行 | **进行中 · 规格 PASS，abstract core slice QA PASS，traders WIP** | 规格 QA PASS：abstract-engine-mechanisms r5（sha `fd138dc2…`）/ traders-live r3（sha `c3caf31b…`）/ external r4（sha `c8e653cd…`），`a3342139` / 报告 `qa-m5-traders-live-spec-review.md`（K1–K8/R1 闭合；O-15 依赖裁定 CLOSED）。**engine core slice 复验 2 PASS**（`63d6098d→86701f3b`/报告 `eb2577d6`；B1–B7 闭合；131 tests；workspace 970 passed；范围=traits/factor_adapter/gate0/status/hard-exit/premise/observation/ledger/token_pool/lock/entities/config/material_id/latency/sell_gate_wrapper/strategy_pack/tx_seen）。完整 M5（T2–T9/lifecycle/buy/sell/manual/external/live/scripts/engine::{fourmeme,flap}/support/M5-T9 fixtures）未完成；**traders/live 实现进行中**（工作树未提交/未 QA） |
| M6 Web 后端 | **进行中 · 规格 PASS，W1 已实现但 QA 复验 2 FAIL，修复中；W2–W8 待** | web-server-core 规格 QA PASS 复验 3（sha `50aab9aa…`，报告 `8361b4b5`；B9–B11/N6/N11 闭合）；ave-api-client rv1 QA 同报告（sha `de8942c1…`）；DIV-M6-001..006 已登记（`a66ffb89`）；route-matrix 204 条（W 163 / U 7 / D 1 / X 33）。**W1 核心服务器实现 `64ebb057`+`d1be4c06`**（fixtures `web/w1` 8 文件/237 cases；cargo test -p richer-web 237 cases PASS）；**W1 QA 复验 2 FAIL**（报告 `1ee36a81`：残留页面 sendFile Range/条件请求、静态空 If-Range/PNG unsat charset、gzip/deflate 坏头校验/截断文案/trailing-zero padding/空 Content-Encoding；br 非阻塞待 Lead 裁定）——修复+复验 3 进行中，不标 PASS。W2–W8 待 |
| M7 收尾与 JS 冻结 | **未开始** | — |

- 语义基线：`093732b3`（tag `rust-migration-base-20261224`，见 `ledger.json`）。
- 当前注册表版本快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。
- 注意：仅 M0 经用户 Gate 审批；M1–M6 均**不是 approved**，未 QA 实现不标 PASS（见 `ledger.json` 的 `gatesDetail` / `blockers` / `workingTreeWip`）。

### 当前阻塞与下一步

1. **M6 W1**（`1ee36a81` / `d1be4c06`）：QA 复验 2 FAIL，残留 Range/条件请求、gzip/deflate 坏头与 padding、空 Content-Encoding、静态 charset 等 status 级差异；修复并补 fixtures 后复验 3；`br` 非阻塞待 Lead 书面裁定。
2. **M3 wallet-profile-scoring**：实现进行中（工作树未提交；含 wallet/tpa/cli 修改 + untracked `wallet-profile-scoring.json`），提交并 QA 后登记 fixture-index；**analysis-tools** 实现待。
3. **M5 完整 M5**：traders/live 实现进行中（untracked `src/traders/`、`src/abstract/live.rs`、`src/abstract/live/`）；engine lifecycle/buy_path/sell_path/signals/fp_retry/scans/recover/manual/external/live/virtual/intervals/engine::{fourmeme,flap}/support 其它文件/M5-T9 fixtures 未落盘；QA R1–R10 owner 协调项待收口。
4. **M2** 剩余 T2–T7/T9/DB adapter/runner 生产接线；**M4** 真实 ANKR adapter + `$jsDecimal` core codec（N2）+ N14 合成大样本边界；**M6** W2–W8 实现。
5. M1 等待用户 Gate 1 审批；各 Gate 前清理非阻塞文档项（spec/index `specSha256` 漂移、`core/t3-extra.json` 未接线等）。

## 目录

```
rust/                         Cargo workspace（11 crates）
rust/crates/richer-core/      比较器 / Decimal 方案A / 纯模块 / jsnum / launch-price / 共享叶子
rust/crates/richer-strategy/  ConditionEvaluator / StrategyEngine / point-type routing / gate0 / constants owner
rust/crates/richer-fa/        FourMemeFactorAggregator 490 键（T4a–T4i）
rust/crates/richer-analysis/  buy-point / TPA / sell-gate / cheat / factor-checks / wallet
rust/crates/richer-backtest/  TickCache / WriteBuffer / Stats / Hourly / runner / BacktestEngine
rust/crates/richer-collector/ collector-core / external-market（WSS / resolver / writer / backfill / 外盘）
rust/crates/richer-engine/    AbstractTradingEngine core slice / traders / entities / ledger / token_pool（M5）
rust/crates/richer-web/       Web 后端（M6：规格 PASS + W1 实现）
rust/crates/richer-cli/       CLI / 跑批器 / 分析工具（M2/M3）
rust/crates/richer-{config,supabase}/ 配置与 PostgREST 纯逻辑
rust/fixtures/                已登记小 fixtures 303 个文件（进 git；按 crate/目录统计见 fixture-index.json；另有 untracked wallet WIP fixture 未纳入）
docs/rust-migration/
  README.md                   本文件
  active-surface.md           现役功能面 + 停用模块剔除清单（Gate 0 审批）
  pointtype-arm-matrix.json   全量 pointType / 判据 / 门臂 / 因子键 覆盖单一真相源
  route-matrix.json           全量 Web 路由清单（M6 对照，204 条）
  test-matrix.json            491 个测试的 M0 初分类 + 当前 migrationProgress / blockers / nextSteps
  ledger.json                 模块↔crate↔状态↔QA 报告↔commit 台账（19 modules）
  divergence.json             迁移期间 JS 语义/安全偏离登记（DIV-M1/M2/M3/M4/M5/M6-*）
  fixture-index.json          小 fixtures 全量登记（path/sha256/bytes/keyCount/requires/…) + 大 fixture 182 路径/sha
  specs/                      JS 语义规格（rm-js-archaeologist 产出）
  gates/                      各阶段 QA 报告与 Gate 审批留档（qa-*.md 52 份）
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
cargo test --manifest-path rust/Cargo.toml -p richer-analysis --offline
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
- 安全偏离：`divergence.json` 中 accepted-lead 条目（DIV-M4-001/002/003、DIV-M5-LIVE-001/002/003、DIV-M6-001..006 等）为唯一例外，须随台账留痕。

## Agent 团队与审批

团队定义：`plugins/rust-migration/agents/`，手册：`plugins/rust-migration/playbooks/`。
流程：PM 任务卡 → JS 语义 spec → Rust 开发（独立 worktree）→ QA 独立验证 → Lead 签名 → **用户 Gate 审批** 后才进入下一里程碑。
红线：不自行改策略语义；不得以 `active:false` 裁剪判据/臂；实盘只 shadow 不写单；不把停用服务顺手重写；语义歧义升级用户。

## 已知遗留 / 待补项（非阻塞或待 Gate 确认）

1. **policy 8 个非门臂名**：`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster` —— 已在 point-type-routing spec §2.6.1 全部溯源（3 惰性名 + 常规/显式臂等），不再悬空。
2. **fixtures / spec sha 漂移**：point-type index `specSha256=ba4dd47b…` 为录制时版本，当前 spec r4 为 `daa2b6f4…`；backtest index `specSha256=663febc2…`(v2.1) vs 当前 `65195d61…`(r5/v2.2)。external-market 已同步 r4 `c8e653cd…`（复验 2 确认）。
3. **core/t3-extra.json（87 fixtures）** 已录制但当前 Rust parity 测试未引用（待接线）。
4. **大 fixtures**：仅 `external-market-large-replay-1500`（182 远端 + `large-manifest.json`，合成确定性序列，非真实抓包，QA N14 非阻塞）与 `bt.tick_cache.sample_js_base`（182 模板路径）已登记；FA `fa-large-*` 与 collector-core `large/` 尚未在 182 录制，不列入 `fixture-index.json`。
5. **各片非阻塞 QA 遗留**：M3 cheat（famous roster `include_str!`、`compute_derived` 吞错/options=null、Gate0 合成返回、manual malformed 3 quirk 等）、factor-checks N1–N3（畸形边界）、M4 external N2（`$jsDecimal` 未入 core codec）/N14（真实 adapter 未实现、large 合成序列）、M5 core slice QA R1–R10（M2 重复实现回收、premise owner 出口、FA 常量导出、material_id 路径、T3 TPA 接线等）、M6 W1 复验 2 残留与 `br` 裁定、M6 N28–N32、M2 T1/T3/T9 fixture/recorder 边界；待在对应 Gate 前收口。
6. 当前工作树含并行未提交 WIP（**M3 wallet-profile-scoring 实现**、**M5 traders/live 实现**），详见 `ledger.json.workingTreeWip`；均未 QA/未提交，不构成 PASS。此前已提交的 cheat/factor-checks/external/M5 core slice 不再列为 WIP。
