# Gate 0 报告（M0 基座 + 现役面盘点 + Agent 团队 + 对拍框架）

- 日期：2026-12-24
- 语义基线：`093732b3`（tag `rust-migration-base-20261224`）
- 状态：**M0 工作完成，待用户 Gate 0 审批**（未审批前不进入 M1 生产实现）

## 已完成

### 1. Rust 工作区骨架（`rust/`）
- Cargo workspace，11 crates：`richer-{core,config,supabase,strategy,fa,analysis,backtest,engine,collector,web,cli}`（resolver=2，edition 2021，依赖 serde/serde_json/rust_decimal）。
- `richer-core`：严格 JSON 对拍比较器（`compare.rs`，与 JS `scripts/rust-parity/compare.cjs` 镜像）、Decimal 封装、Clock 注入、错误类型、Tick/RawEvent 基础类型。
- `richer-supabase`：Supabase env 读取（service key 优先）、PostgREST URL/headers/Range 分页/Filter 纯逻辑。
- `richer-cli`：统一二进制骨架 `richer`（`status`/`--help`；M1–M6 接入子命令）。
- 测试：`cargo test --manifest-path rust/Cargo.toml --workspace` → **16 passed, 0 failed**（core 11 / supabase 4 / cli 1）。
- 工具链：本地 macOS 与 182 x86_64 Linux 均安装 rustup minimal stable `1.100.1`（`~/.cargo/bin`，未改全局 PATH）。
- `.gitignore` 已加 `rust/target/`；`Cargo.lock` 入库锁定依赖。

### 2. 对拍框架（`scripts/rust-parity/`）
- `compare.cjs`：非浮点逐位一致、浮点 abs/rel ≤1e-9、缺失≠null、对象键序无关、数组顺序严格、首个差异路径定位、退出码 0/1/2、`--json`。
- 单测 `test/_test_rust_parity_compare.cjs` 全绿（含真实子进程 CLI 退出码）。
- `fuzz.cjs` / `benchmark.cjs` 占位（M1/M2 接入）；`record.cjs`/`replay.cjs` 接口与协议已文档化于 `scripts/rust-parity/README.md`。

### 3. 现役面与覆盖矩阵
- `docs/rust-migration/pointtype-arm-matrix.json`（由 `scripts/rust-parity/extract-matrix.cjs` 从 JS 注册表直接提取）：
  - 版本快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3；moduleVersions：factorCheck `[v1]`、cheatCheck/actFrontGate/buyPointCheck `[v1,v2]`、pointType `[v1]`。
  - **pointType 29 个**（active 11 / inactive 18，全部纳入全量迁移）；**sellPointType 7 个**；**GATE_ARM_CODES 119 个臂**；**FA 因子键 490 个**；做市买入类型 13 个；全量含 condition/policy 原文。
  - 发现：策略 policy 引用但不在 `GATE_ARM_CODES` 的 **8 个名字**（`act_low`、`arb_bot_holdings`、`fam_holding_dumping`、`fam_holding_thin`、`gap_split_shape`、`oversell_residual`、`split_buy_mid`、`wash_wallet_cluster`）——M1 spec 逐条溯源，不丢弃。
- `docs/rust-migration/test-matrix.json`：491 个测试（490 JS 原有 + 新增 `_test_rust_parity_compare`）；初分类 excluded-candidate 78（叙事/Jev v1/gang/关服务，待审批）、pending-triage 412、parity-tool 1。
- `docs/rust-migration/route-matrix.json`：204 条 Web 路由（含停用服务路由，M6 前按 Gate 0 现役子集筛选）。
- `docs/rust-migration/active-surface.md`：现役功能面 + 停用模块剔除清单草稿。
- `docs/rust-migration/ledger.json` / `divergence.json` / `fixture-index.json` / `specs/README.md`。

### 4. Agent 团队（`plugins/rust-migration/`）
- 7 个 Agent 定义：`rm-lead`、`rm-pm`、`rm-js-archaeologist`、`rm-rust-dev`、`rm-integration-dev`、`rm-qa`、`rm-live-ops`；已注册到 `plugins/.claude-plugin/marketplace.json`（`rust-migration`）。
- `playbooks/README.md`：角色规则 + M0 经验记录（含缺失臂溯源提醒、`experiment_tokens` in10 超时坑、对拍双实现契约）。
- 流程：PM 任务卡 → JS 语义 spec → Rust dev worktree 实现 → QA 独立验证 → Lead 审核签名 → **用户 Gate 审批**；红线已写入各 agent 定义。

## Gate 0 需要用户确认的事项

1. **批准进入 M1**（ConditionEvaluator / 核心纯模块 / 全量 FA 因子；首批任务卡由 PM 出）。
2. **确认停用模块剔除清单**（`active-surface.md` 第 2 节）：
   - 已按用户指示：叙事分析引擎、Jev v1 检测链、gang 平台、默认关服务、历史一次性 `scripts/tmp-*` **不迁**（仅保留其字段默认值对拍）。
   - **待用户裁定**：`src/news-monitor/**`、`src/portfolio/**` 是否仍需运维/保留？若不再使用则随停用清单不迁；若仍用则在后续补任务卡。
   - **待用户裁定**：停用服务对应的 Web 页面/API（如叙事/新闻路由）随服务不迁（M6 直接不提供或明确不可用）是否可接受。
3. **确认 pointType/判据/臂全量迁移范围**：29 类型（含 18 inactive）、7 卖点类型、119 门臂、490 因子键全部覆盖；M1/M3 做逐类型/逐臂临时开启对拍（已按用户裁定写入计划与矩阵）。
4. 语义基线 tag `rust-migration-base-20261224`（`093732b3`）冻结为 JS oracle；后续 JS 语义变更记入 `divergence.json` 由 PM 回填。

## 未决/风险

- 8 个 policy 引用名不在 `GATE_ARM_CODES`（见上）需 M1 溯源；若为旧臂/豁免名，spec 明确其语义与是否仍生效，交 Lead/用户确认。
- 262 个 JS 源文件中叙事/gang/关服务占比大；剔除后 M1–M6 范围集中于交易/回测/分析/采集/Web 现役链。
- 182 磁盘 87% 已用（23G 可用）：Rust `target/` 只放本地缓存，构建后及时 `cargo clean` 或分离 target 目录；大 fixture 需规划空间。
