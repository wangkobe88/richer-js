# richer-js 后端 Rust 迁移（M0 基座）

> 完整方案：用户已批计划存档于对话计划文件；本目录是迁移过程资产与台账单一入口。

## 现状（M0 完成 → M1 进行中）

| 里程碑 | 状态 |
|---|---|
| M0 基座/现役面盘点/团队/对拍框架/工具链 | **已完成 · Gate 0 已审批（2026-12-24）** |
| M1 纯计算内核（strategy/core/fa） | **进行中（用户已批准进入）**：T3 核心纯模块 QA PASS；T1 ConditionEvaluator / T2 StrategyEngine QA PASS；core 叶子 jsnum/launch-price/shared/monitors 实现完成（QA 复验中）；T4a FA 首批实现（QA 回修中）；T4b–T4i spec 编写/预审中 |
| M2 回测引擎闭环 + 跑批切换 | 未开始 |
| M3 市场分析 + 策略迭代工具链 | 未开始 |
| M4 采集与实时数据链路 | 未开始 |
| M5 交易引擎 / 实盘执行 | 未开始 |
| M6 Web 后端 | 未开始 |
| M7 收尾与 JS 冻结 | 未开始 |

- 语义基线：`093732b3`（JS 语义冻结 tag 见 `ledger.json`）。
- 当前注册表版本快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3。

## 目录

```
rust/                         Cargo workspace（11 crates，M0 骨架）
rust/crates/richer-core/      JSON 严格对拍比较器 / Decimal / Clock / 错误 / 基础类型
rust/crates/richer-supabase/  PostgREST 配置/分页/请求头纯逻辑（M0）
docs/rust-migration/
  README.md                   本文件
  active-surface.md           现役功能面 + 停用模块剔除清单（Gate 0 审批）
  pointtype-arm-matrix.json   全量 pointType / 判据 / 门臂 / 因子键 覆盖单一真相源
  route-matrix.json           全量 Web 路由清单（M6 对照）
  test-matrix.json            491 个测试的迁移映射（初分类）
  ledger.json                 模块↔crate↔状态↔负责人 台账
  divergence.json             迁移期间 JS 变更待回填登记
  fixture-index.json          大 fixture 182 路径 + sha256 索引
  specs/                      JS 语义规格（rm-js-archaeologist 产出）
  gates/                      各阶段 Gate 报告与用户审批留档
plugins/rust-migration/       Agent 团队定义（rm-lead/pm/js-archaeologist/rust-dev/integration-dev/qa/live-ops）
scripts/rust-parity/          JS↔Rust 对拍工具（compare 已就绪；record/replay/fuzz/benchmark 随阶段接入）
```

## M0 常用命令

```bash
# 本机/182 安装 rustup（minimal stable；已装）
source "$HOME/.cargo/env"

# Rust 工作区测试（零 DB 零网络）
cargo test --manifest-path rust/Cargo.toml --workspace

# JS↔Rust 严格对拍比较器 + 单测
node scripts/rust-parity/compare.cjs --js js.json --rust rust.json [--abs-tol 1e-9] [--rel-tol 1e-9] [--json]
node test/_test_rust_parity_compare.cjs

# 重新提取 pointType/判据/臂/因子键/路由/测试映射
node scripts/rust-parity/extract-matrix.cjs

# Rust CLI 骨架
cargo run --manifest-path rust/Cargo.toml -p richer-cli -- status
```

## 严格对拍契约（不可放宽）

- 非浮点字段（bool/string/null/对象结构/数组顺序/门层三元组/拒绝码）：**逐位一致**。
- 浮点字段：abs/rel ≤ 1e-9（两侧实现：`rust/crates/richer-core/src/compare.rs` ↔ `scripts/rust-parity/compare.cjs`，各自单测锁定）。
- **缺失字段 ≠ null**；对象键序无关。
- 停用服务字段：按 JS 停用态默认值/空值迁移并纳入对拍。
- **pointType / 判据 / 臂全量迁移**：`active:false` 不是删代码的理由；M1/M3 必须逐类型/逐臂临时开启对拍（`pointtype-arm-matrix.json` 100% 覆盖）。

## Agent 团队与审批

团队定义：`plugins/rust-migration/agents/`，手册：`plugins/rust-migration/playbooks/`。
流程：PM 任务卡 → JS 语义 spec → Rust 开发（独立 worktree）→ QA 独立验证 → Lead 签名 → **用户 Gate 审批** 后才进入下一里程碑。
红线：不自行改策略语义；不得以 `active:false` 裁剪判据/臂；实盘只 shadow 不写单；不把停用服务顺手重写；语义歧义升级用户。

## 已知 M0 发现（Gate 0 待确认）

1. **停用模块剔除清单**：`active-surface.md` 列出叙事/Jev v1/gang/GMGN 关服务/历史脚本；`news-monitor`、`portfolio` 是否保留待用户裁定。
2. **策略 policy 引用但不在 `GATE_ARM_CODES` 的名字（8 个）**：`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster`——M1 spec 时逐个核对来源（旧臂/豁免名/其它映射），不得擅自丢弃。
3. 当前 `active:true` 11 类 / `active:false` 18 类（含留档/试验类型），全部纳入迁移覆盖矩阵。
