---
name: daily
description: 每日链上策略研究闭环（Agent Team 2.0）。默认基于最近 10 天（5 个连续 48h 窗口）：由回测执行 / 金狗分析 / 已有 pointType 全因子分析 / 误伤放宽 / 卖侧 / 新类型设计 / 宏观归因 / 实验 Case 分析 / 链上怀疑者 / 团队 Lead 等 subagent 协同完成五窗基线 → 健康检查与金狗漏买 → 链上怀疑者审查 → 提案 + 分支代码包（待审批不 push）→ 五窗 A/B → 落定或否决；同时承接 Boss 提出的任意需求与「实验 Case 分析与解决」任务（对实验 Case 深挖问题 → 区分必须支付的成本 → 因子体系能力评估/必要时发起新因子创建 → 提案 → 实验验证 → 落地）；支持 propose / interactive / auto 模式。当用户要求“每日策略闭环 / daily strategy loop / 每天启动一次策略流程 / strategy-loop daily / 承接 Boss 需求 / 分析实验 Case / 实验 Case 分析与解决 / 发起新因子创建 / 实盘监督 / 监督实盘损失票”时使用。
argument-hint: "[--mode propose|interactive|auto] [--entry both|backtest|golden-dog] [--anchor ISO|now] [--run-id ID] [--resume] [--template <expId>] [--baseline-ids <w0,w1,w2,w3,w4>] [--dry-run] [--with-sell] [--with-regime] [--request <Boss需求文本>] [--request-file <path>] [--task regular|experiment_case_analysis|live_supervision|both] [--case-url <signals页URL>] [--case <expId>:<token>] [--live-exp <expId>]"
---

# 每日链上策略研究闭环（daily · Agent Team 2.0）

你是本闭环的**启动者 + 唯一用户/Boss 闸门 + 最终合并/部署/实盘审批执行者（v0.2.13）**。分析与重活派发给插件 subagent（Agent 工具，名称见可用列表 `loop-*`，插件命名空间下可能显示为 `strategy-loop:loop-*`），通过 `<RUN_DIR>` 结构化文件 + **Agent 直接交互（原生 `SendMessage`/`ListAgents` + 文件消息总线 `team-bus.cjs`）**交接（`strategy-loop-runs/<runId>/`，项目目录下进 git 保存每次迭代的中间数据与最终报告）。

**`loop-lead` = 团队 Lead / 主动编排者（v0.2.13 升级）**：报给 Boss 只是其职责之一；它监控整轮进展、识别缺口与阻塞、**直接与各 Agent 交互**、用 `team-loop.cjs` 驱动自治循环，**自己开启 A/B（派 `loop-ab-executor` → `loop-backtest-runner`）并把结果汇总、持续迭代到最终结论**，只在需要 Boss 裁定/最终 main 合并部署时向你发 `escalation`（见 §0.1b / §0.2）。主会话启动 Lead 后即可进入等待/响应模式，不必逐条转发。

先读：

- `docs/链上量化交易方法论.md`（方法论总纲）
- `plugins/strategy-loop/skills/daily/references/runbook.md`（精确命令与闸门）
- `plugins/strategy-loop/skills/daily/references/agent-contracts.md`（Agent 交接文件与提案状态机）
- `plugins/strategy-loop/skills/daily/references/proposal-schema.md`
- 插件配置 `plugins/strategy-loop/config.default.json` 与项目覆盖 `.claude/strategy-loop.json`（如存在；看 `team` 段）
- 各 agent playbook `docs/agent-playbooks/loop-*.md`（把路径传给对应 agent）
- 最近交易台账条目、`docs/当前最优买卖策略.md`、`docs/strategy-loop-backlog.md`

## 0. 解析参数与模式

参数：`--mode propose|interactive|auto`（缺省 `interactive`）、`--entry both|backtest|golden-dog`（缺省 `both`）、`--anchor <ISO|now>`、`--run-id <id>`、`--resume`、`--template <expId>`、`--baseline-ids <w0,w1,w2,w3,w4>`、`--dry-run`、`--with-sell`（强制派发卖侧分析）、`--with-regime`（强制派发宏观归因）、`--request "<Boss 需求文本>"` / `--request-file <path>`（承接 Boss 提出的任意需求，由 `loop-lead` 理解/拆解/分工/协调/验收；可与常规闭环叠加或单独运行，见 §0.3）、`--task regular|experiment_case_analysis|live_supervision|both`（任务类型；缺省 `regular`，给 `--case-url`/`--case` 时自动进入 `experiment_case_analysis` 或 `both`；`live_supervision`=实盘监督与损失票闭环，见 §0.1g，可配 `--live-exp <expId>` 显式指定监督对象）、`--case-url <URL>`（可重复；signals 页 URL 如 `http://localhost:3010/experiment/<expId>/signals#token=<addr>`）、`--case <expId>:<token>`（可重复）。**「实验 Case 分析与解决」任务**见 §0.1f；**「实盘监督与损失票闭环」**见 §0.1g。

- `--entry both`（缺省）：五窗基线 + pointType 健康检查（弱类型进入因子过滤分析）+ 近期金狗漏买扫描。
- `--entry backtest`：只做基线 + pointType 健康检查 / 因子过滤分析。
- `--entry golden-dog`：复用已有基线（`--baseline-ids` / 配置 `baseline.existingIds` / 上次完成 run 的基线），重点跑金狗漏买扫描；缺基线 id 停下让用户提供，不擅自新建。

- `propose`：只做分析 + 提案 + 代码修改方案（分支代码包可选，但不部署/不合并/不 push/不动实盘；阶段 A 仍会克隆并运行五窗基线回测，除非复用 `--baseline-ids`）。
- `interactive`：提案经 skeptic 预审后与用户确认（`AskUserQuestion`）；用户选定后实现分支代码包 + A/B；A/B 后再确认是否落定部署。
- `auto`：不向用户提问；按 `scripts/decide.cjs` 自动决策规则处理（`land` 才落定，`reject` 记录否决，`hold_for_user` 只报告不落定）；不自动重启实盘。

## 0.1 Agent Team 分工（`plugins/strategy-loop/agents/`）

| 角色 | 触发 | 产物（`<RUN_DIR>/` 下） |
|---|---|---|
| `loop-backtest-runner` | 每轮阶段 A / 阶段 C | `baseline-run.json` / `ab-run.json`（+ `analysis.json`、`ctl/trt-summary.json`、`ab.json`） |
| `loop-ab-executor` | **Agent 自治 A/B**：接收 Lead/消息总线 `implement_request` / `ab_request` / `rework_request` → 隔离分支实现 + 单测 + 推送提案分支 + 派发 runner 跑五窗 A/B + 汇总 `ab_result` 给 Lead/skeptic | `proposals/<id>.json.package`、`ab/<proposalId>.json`、`team/messages` 的 `implement_result` / `ab_result` / `rework_result` |
| `loop-golden-dog-analyst` | 每轮（both/golden-dog） | `findings/golden-dog.json` |
| `loop-pointtype-analyst` | 每轮 / 弱类型 / 扫描候选 / Boss 需求 | `findings/pointtype-<type>.json`（全因子审计 `factorCoverage`/`factorReview`/`improvementIdeas`） |
| `loop-sell-analyst` | 按需（`--with-sell` / 配置 / 用户点名） | `findings/sell.json` |
| `loop-pointtype-designer` | 条件触发（有可立项形态） | `findings/new-pointtype-<name>.json` |
| `loop-market-regime-analyst` | 条件触发（异常窗/多窗负/`--with-regime`） | `findings/market-regime.json` |
| `loop-onchain-skeptic` | **强制闸门**：候选进实现前（pre_ab）、A/B 后落定前（post_ab） | `skeptic/<proposalId>.json` |
| `loop-lead` | **团队 Lead**：全程监控进展 / 唤起与协调 Agent / 每阶段扫描 + 收尾汇报归档 | `lead/status.json`、`lead/brief.md`、`report.md`、`improvement-points.md`、`proposals/<id>.md`、backlog 与 playbook 经验增量 |
| `loop-case-analyst` | **实验 Case 分析与解决任务**：`--case-url`/`--case` 指定、实盘监督损失票（`loss_case_alert`）或 Lead 指派的可疑 Case（按需）；收到实盘损失票须完成端到端闭环 | `cases/case-<token>.inspect.json`、`findings/case-<token>.json`、`findings/case-analysis.json`、`findings/case-analysis.md` |
| `loop-live-supervisor` | **实盘监督与损失票闭环（持续运行）**：周期性只读拉取当前 live 实验 trades → FIFO 回合归因检出已平仓损失票 → 立即发 `loss_case_alert` 通知 `loop-case-analyst` + `loop-lead` → 跟踪 Case 闭环至 Boss 决策 | `supervisor/state.json`、`supervisor/latest.json`、`supervisor/cases/<caseKey>.json`、`supervisor/events.jsonl` |
| `loop-live-ops` | 按需（实盘监控/经批准处置） | `live-ops/<ts>.json` |

**近窗核心优先（2026-12-21 用户强调，全程生效）**：近期窗口 `w0/w1`（w0 最高优先，配置 `team.recentWindows`）的胜率、收益率（ROI）与交易次数是迭代任务的核心主目标；全窗合计与 `w2~w4` 远窗只作稳健性背景。**允许为了近窗效果提升而一定程度折损远窗**（远窗回落作风险披露，不单独一票否决），但不得用远窗/全窗收益掩盖近窗退化或交易次数萎缩：
- 分析：`weakPointTypes` 近期样本 ≥ `weakPointType.minRecentRounds` 不佳即纳入；候选排序以 `recent.deltaRoiPt` 加权（×2）；所有候选 `staticEvidence` 必须列 `recent` 段（w0/w1 的 DROP/KEEP/baseline/ΔROI）。
- 审查：skeptic 发现 w0/w1 退化标 `recent_window_regression` → 不得 `approve_for_ab` / `approve_land`（除非用户裁定并留痕）。
- A/B 与决策：`ab.json` 的 `recent` 段为主表头；`autoDecision` 近窗主护栏 `minRecentDeltaRoiPt=1` / `minRecentWindowsImproved=2` / `maxRecentWindowRoiDropPt=1.5`；近窗强可远窗弱，远窗“不要太差”护栏 `maxFarWindowRoiDropPt=6`（单远窗最大回落）/ `minFarWindowAvgDeltaRoiPt=-4`（远窗平均 ΔROI），超线才 reject。
- 汇报：先列 w0/w1 再列总体与旧窗；近期整体负/异常时先做 market-regime 归因再下策略结论。
- **不做 OOS（2026-12-22 用户裁定，最高优先级）**：不做 OOS / 样本外 / 非重叠外窗验证——近窗（w0/w1）是迭代的最好素材，远窗本来就不是优化目标。skeptic、Lead、executor/runner 与报告不得要求、等待或把 OOS 作为审核/落定/验收门槛；防过拟合靠机制先行、预注册判据与停止规则、近窗主判据、稳健性披露（ex-tail/胜率/touch/止损/top5/阈值空档/广池方向）与如实披露 in-sample 选择偏倚及多重检验风险。

### 0.1b Agent 间交互与自治 A/B 循环（v0.2.13，2026-12-20 用户要求：Agent 自己开启 A/B → 汇总给 Lead → 持续迭代到最终结论）

**架构升级**：从「主会话逐条转发/手动跑 A/B」升级为「Lead 持续驱动 + Agent 直接交互」：
- **通信双通道**（`team.communication`）：
  1. **原生 Agent Team 消息**：同一 Claude Code 会话内优先 `ListAgents` 发现、`SendMessage` 互发（发给 `main` / 队友名 / teammate agentId）；消息自动进入对方上下文；
  2. **文件消息总线**（跨会话/持久/可审计）：`node plugins/strategy-loop/scripts/team-bus.cjs <init|send|inbox|ack|ack-all|wait|thread|status> --run-dir <RUN_DIR> ...`；消息原子落 `team/messages/<msgId>.json`，已读回执落 `team/acks/<agent>.json`；关键交接**同时落消息总线**留痕。
  - 消息类型：`task_assign | status | proposal_ready | proposal_update | review_request | review_result | ab_request | ab_result | implement_request | implement_result | rework_request | question | answer | blocker | escalation | decision | final_conclusion | converge | note`；字段 `{id, from, to, type, subject, body, payload, threadId, replyTo, priority}`。
  - **必须交互的交接点**：分析 agent 完成 → `proposal_ready`/`review_result`/`findings_ready` 发给 `loop-lead`；Lead → 分析/skeptic/executor 发 `task_assign`/`review_request`/`implement_request`/`ab_request`/`rework_request`；executor → Lead `implement_result`/`ab_result`、→ skeptic `review_request`；skeptic → Lead/executor `review_result`；Lead 最终 → `main`/Boss `final_conclusion`。
- **Rust 工具默认（2026-12-25）**：回测跑批器（`run-backtests-parallel.cjs` / `tmp-run-backtests-serial.sh`）与只读/确定性分析入口默认调用 `richer-cli`；回退 JS 显式 `--engine=js`（runner 也可 `ENGINE=js`）或 `RICHER_TOOL_ENGINE=js`。二进制 `RICHER_CLI_BIN` → `<WT>/rust/target/release/richer-cli`（缺失/源码更新自动离线构建，失败 fail-loud）；182 预构建命令见 runbook A2。映射/未切清单见插件 README 与 `docs/rust-migration/gates/agent-team-rust-tools-switch-report.md`。
- **Lead 自治循环**（`team.autonomousLoop` + `scripts/team-loop.cjs`）：
  - Lead 不再只写 `nextDispatches` 等主会话执行：**Lead 是主动编排者**，可直接用 `Agent` 工具派发 `general-purpose`/对应 playbook 子 agent，用 `SendMessage`/`team-bus` 与其交互并等待结果；主会话只负责启动 Lead、处理 `escalation`/Boss 裁定、最终 main 合并/部署/实盘审批。
  - 循环状态账本 `team/loop.json`（`team-loop.cjs init/tick/new-round/set-bottleneck/set-final/converged`）：每次醒来 `team-loop tick` 计算 `nextActions[]`（skeptic_pre_ab / approve_for_ab / implement_and_ab / run_ab / skeptic_post_ab / apply_post_ab / decide_landing / rework_and_resubmit / rework_and_reab / record_ab_done），Lead 按 nextActions 发消息/派发并等待，再 tick，直到 `converged=true`（全部提案终态 / 记录瓶颈 / 达 maxIterations / `set-final` 最终结论）。
  - **Agent 自己开启 A/B**：`skeptic_passed` 且配置 `autoApproveForAb=true`（依据用户裁定：提案=待验证设想、A/B 为验证必经之路、可改代码）→ Lead 自动推进 `user_approved` 并派 `loop-ab-executor`；executor 在隔离分支 `loop/<runId>/<proposalId>` 实现+单测+推候选分支，派发 `loop-backtest-runner` 跑五窗 A/B，写 `ab/<proposalId>.json`，通知 Lead/skeptic；Lead 收集结果 → post_ab → 下一步/下一轮。**最终上线实盘与否仍由 Boss 决策；合并 main/部署主包/重启实盘不由 agent 执行。**
  - 每轮 A/B 选择 3–5 个最合理提案（`run.abRoundsPerRun`）；**连续多轮**：一轮改进结束后若 KPI（w0 ROI）未达标且未达瓶颈/无阻塞且未达 `maxIterationsPerRun`，Lead 再次启动下一轮改进（`team-loop new-round` 清空上一轮 finalConclusion + 重新分析/提案/ab-plan/A/B；或按最新代码/基线开新 run），不需要 Boss 再次催促；直到目标达成/瓶颈/需 Boss 裁定/达迭代上限才 `set-final`。
  - 启动方式：主会话先初始化 `team-loop.cjs init` 与 `team-bus.cjs init`，派发 `loop-lead`（prompt 写明 `RUN_DIR`、runId、`--mode`、`--anchor` 等）后进入等待；Lead 用 `team-bus wait --agent loop-lead --timeout-sec 300` 阻塞等待消息，用 `SendMessage` 向 main 汇报阶段；需要用户决策时发 `escalation` 给 main 并置 `loop.json` 相应状态。

### 0.1c 每轮 A/B 回测方案规划（v0.2.14，Lead 能力）

- **每轮 A/B 前由 Lead 用 `scripts/ab-plan.cjs plan --run-dir "$RUN_DIR" [--proposals ...] [--base-commit <sha>] [--reuse-baseline --baseline-ids ...]` 生成 `ab/plan.json` + `ab/plan.md`**，再按计划派发 `loop-ab-executor`/`loop-backtest-runner`：
  - **跨互斥 pointType（且同改法类型）**的提案合并为一个组合处理臂（combo），结果必须按 pointType 拆解（n/胜率/ROI/净额 vs 共享对照）并核验非目标类型与对照一致；
  - **同一 pointType 上的多个提案绝不合并**（如 HHR 的 P-10/G-P-4/P-11 必须分开，同一 pointType 的收紧与放宽/拆门也绝不同臂），各自独立处理臂；
  - 共享对照只跑 1 套 5 条（base-arms 未激活提交），不按提案重复跑；复用已有基线须证明行为等价并记录版本/口径；
  - 输出批次/总实验数/相对“每提案各开对照+处理”的节省条数/归因红线；提案变化时重新规划；
  - 示例：5 提案（P-7+P-8+P-10 跨类型 gate_arm 合并 combo；G-P-4 独立；P-11 独立）= 共享对照 5 + 处理 15 = 20 条，而不是 30 条。
- Lead 把 `ab/plan.json` 路径写入 `implement_request`/`ab_request` payload；executor/runner 必须遵守计划分组与共享对照；`team.abPlanning` 配置开关/规则。

### 0.1d 常规分析双轨（v0.2.15，2026-12-21 用户裁定：Track A 已有 pointType 改进 / Track B 金狗召回改进）

常规分析任务固定拆为两条清晰流程（配置 `team.tracks`），两轨并行、候选统一汇入**全局数据改进环节**（全信号静态 → skeptic pre_ab → `ab-plan` → 全局五窗 A/B → post_ab → 落定）：

1. **Track A · 已有 pointType 改进**（`docs/agent-playbooks/flow-pointtype-improvement.md`）
   - **A1 收紧**（`loop-pointtype-analyst`）：全因子过滤扫描 → 回答「收紧哪些因子/新增哪些门/收紧哪些阈值或判据能提升效果」→ `findings/pointtype-<type>.json`（方向 `tighten/add_gate_arm/criterion_tighten`）。
   - **A2 误伤 / 放宽 / 拆门**（`loop-pointtype-injury-analyst`，v0.2.15 新增，`findings/gate-injury.json/.md` + `findings/pointtype-injury-<type>.json`）：用 `gate-injury-scan.cjs` 逐门、逐因子审误伤——被拦信号数/sole-multi/唯一票/逐窗/recent 优先/反事实 ret300/max600/高误伤样例；回答「**放宽哪些因子阈值 / 拆掉哪些门 / 豁免哪些分支**能提升全局胜率与收益率」；方向 `relax/remove_gate/exempt`。
   - **误伤分析近窗与交易量原则（2026-12-21 用户补充）**：A2 误伤/放宽/拆门同样以近窗（w0 最高优先、w1 次之）为主判据，并关注近窗交易次数/释放交易量（近窗交易数太少会拖低实盘盈利）；候选必须报告近窗释放信号数/预计成交增量、近窗 ROI/胜率与逐窗释放分布；**接受“近窗交易量更大、远窗略折损”的放宽**（近窗不恶化且远窗过“不要太差”护栏），不得只凭全窗合计/远窗略弱否决；不得用压近窗交易数换 ROI（`recent_trade_count_collapse`）。
   - **强制**：weakPointTypes/被点名类型必须**同时派发 A1 + A2**，缺一不可；A2 基于全信号审计池（不是只看金狗）；同一 pointType 的收紧与放宽/拆门候选不得合并同一处理臂，分别独立 A/B。
2. **Track B · 金狗召回改进**（独立流程 `docs/agent-playbooks/flow-golden-dog-recall.md`，owner `loop-golden-dog-analyst`）
   - 目的：**建立新 pointType**（`new_point_type`）+ **拆掉/放宽已有 pointType 的门**（`existing_gate_remove_or_relax`）；通过当前金狗情况（w0/w1 deep）产出 `findings/golden-dog-recall-proposals.json` + `review/golden-dog-recall-shapes.md` + `review/shape-viability-evidence.md`，逐形态不立项给证据。
   - **金狗只是发现入口**：所有 Track B 候选仍须进入以**全局数据胜率/收益率**为目标的改进环节（全信号池放行带整体/ex-top/逐窗/top5-big/loser 反证 → skeptic → `ab-plan` → 全局五窗 A/B → post_ab → 落定）；不得只凭金狗子集放行、不得停在金狗报告/backlog。
- **Lead 合并与汇报**：两轨候选统一登记提案（`proposal-schema.md` 新增 `track/subflow/direction` 字段）→ 去重/查台账 → skeptic pre_ab → `ab-plan.cjs`（跨互斥 pointType 同改法可合并 combo；同类型独立；共享对照）→ `loop-ab-executor`/`loop-backtest-runner` 全局五窗 A/B → post_ab → 数据支持落定（实盘上线由 Boss 决策）。报告分 Track A（收紧策略备选表 + 误伤/放宽/拆门审计表）与 Track B（召回提案 + 不立项证据 + 全局 A/B 结果）两节；缺 A2 审计或 Track B 全池验证的候选退回补全。

### 0.1e 门控简单原则（v0.2.16，2026-12-21 用户裁定：门容易建、拆门麻烦；市场剧烈变化，门控条件必须保持简单）

- **新建门臂/放宽门/判据调整必须原子化、可单独拆除**：
  - 首选**单因子单阈值原子门**（1 条独立条件，一条臂只说一件事、拦一类票、一句话讲得清机制）；
  - 必要复合最多「主条件 + 证据门」2 条（同一机制不可拆分，如 `legPostGapBuyBnb <= 0.594 AND legMaxGapSec > 0`）；键缺席/非有限数 fail-open；
  - **禁止多条件 OR 组合臂**（如 6 条 OR 塞进一个臂）、禁止一条臂里放多个独立理由/多个独立因子家族。多个独立有效条件须拆成**多条独立显式激活臂**（每条可单独开关/拆除/调阈值），而不是一个大臂；
  - 阈值/豁免分支也尽量单一可删；不得用多条件合取掩盖机制不清。
- **skeptic pre_ab 强制检查**：用 `proposal-store.cjs` 导出的 `assessGateSimplicity(proposal, cfg)` 或人工核对 `change.condition`；多 OR / >2 条件 / 多独立理由 → flag `gate_too_complex` / `multi_or_composite`，`revise` 要求拆成原子臂（或说明为何同机制证据门例外）。不得批准新增大 OR 复合臂。
- **既有 legacy 复合臂已清零**：P-7 `mm_early_bad_entry_quality`（六条 OR）已于 2026-12-21 行为等价拆为 6 条独立原子臂（`mm_early_wave_crowd` / `mm_early_first_block_pump` / `mm_early_weak_momentum` / `mm_early_never_dipped_floor` / `mm_early_low_block_net_buy` / `mm_early_holders_crowded`），`team.gateSimplicity.legacyCompositeArms: []`；各臂可独立开关/拆除，不得再新增同类复合门。
- **落地检查**：配置 `team.gateSimplicity`（`maxConditionsPerArm:2`、`maxIndependentClauses:1`、`allowOrComposite:false`、`legacyCompositeArms:[]`）；报告/提案卡必须标 `conditionShape`（`atomic|evidence_gated|composite_legacy`）与每臂条件数；拆门/放宽时一次只动一个原子臂/阈值。

### 0.1f 实验 Case 分析与解决（`taskType=experiment_case_analysis`，v0.2.20，2026-12-21 用户要求）

**任务定义**：通过分析实验中的具体 Case 得到深入的问题，区分「必须支付的成本」与「普遍且显著的问题」，构建解决方案并经 skeptic + 全局五窗 A/B 验证后落地。完整流程 `docs/agent-playbooks/flow-experiment-case-analysis.md`。

- **触发**：`--task experiment_case_analysis|both`、`--case-url <signals页URL>` / `--case <expId>:<token>`（可多个）、`--request` 中的 Case 问题，或 Lead 在常规闭环中发现可疑 Case。可与常规 Track A/B 并行，候选统一汇入全局改进环节。
- **Owner**：`loop-case-analyst`（实验 Case 分析者，`agents/loop-case-analyst.md` + `docs/agent-playbooks/loop-case-analyst.md`）；`loop-lead` 负责协调并发起迭代（派发、建提案、skeptic、ab-plan、executor/runner、post_ab、落定建议）。
- **能力基准（用户示例，Agent 必须能回答这类问题）**：
  1. 流动性逐渐流失形态非常不健康 → 看看能不能控；
  2. 买入点位是高点了/币龄偏大，币跌下去向上涨时应该有很多更年轻也更便宜的点位 → 为什么没买入；
  3. 流动性前大后小 + 后段买入者小额捆绑多（庄无钱）→ 有没有控的思路。
- **数据需求**：购买记录（`trades` + `signals` 含被拒信号的门链/因子实际值）、前期 ticks（`earlyTicks` + 首 60s 形态）、票生命周期长时看 **1m/5m K 线**、流动性阶段（`volumePhases`）、参与结构（钱包/金额分档/等额簇/区块捆绑）、信号前后价格与 MFE/MAE。统一走 182 只读脚本 `plugins/strategy-loop/scripts/case-inspect.cjs`（`--url`/`--case`/`--exp --token`，`--ticks-out` 导出逐 tick 深挖），本地只读拉回 JSON。
- **必须支付的成本 vs 系统性问题（关键裁定）**：单票随机噪声/黑天鹅、正常止损、合理滑点/税、大盘同跌、已正确拦截/止盈止损的正常样本等属于「必须支付的成本」——**不改**，写 `noChangeReasons[]` 与理由；**只有普遍/显著**（同类问题在近窗 w0/w1 优先及全池重复出现，给样本量/占比/影响面）+ 机制可解释 + 火帧可得 + 修补不误伤（top5/bigWinner/毕业票/坏票反证）**才立项**。只有单个 Case → `needs_more_evidence`/observation，禁止个案加门改判据。
- **因子体系能力评估与新因子创建发起（v0.2.21 特殊能力）**：分析 Case 时必须先搞明白**当前因子体系是否有能力描述该现象**——穷尽现有 FA 因子全集（`FourMemeFactorAggregator.getFactorKeys()` + 源码语义）、火帧实值（`signals[].trendFactors`/`relevantGates`）、现有臂/判据，产出 `factorCapabilityAssessments[]`（`covered:'yes'|'partial'|'no'`、`matchedKeys[]`、`combinationsTried[]`、`decision:'reuse_existing'|'atomic_gate_with_existing'|'new_factor_code'`、`missingSemantics`、`rationale`）：能则复用或现有键原子组合；确实无法表达才发起新因子创建——候选 `type:'new_factor_code'`、`direction:'new_factor'` + 完整 `newFactorSpec`（key/type/meaning/formula/writePoint/dataSource/stateRequirements/liveTwoStageFeeding/fireFrameAvailable/backtestParity/nullSemantics/existingFactorCoverage/performance/tests/whitelist/versionBumps/implementationFiles），登记 `newFactorRequests[]` 随 `proposal_ready` 交 Lead；hard rules：新买腿因子先进 FA、禁 `Date.now`（用 asOf）、`_buildFactorMap` 普通键禁对象展开、`getFactorKeys()` 自动收键、`FactorBuilder` 快照透传/null 语义、`_test_fourmeme_fa_factors.cjs` 白名单登记、零 DB 零网络单测、两阶段喂食 fire 帧可得、回测同源；**case-analyst 只发起不写代码**，Lead 建提案 → skeptic pre_ab 审因子规格 → `loop-ab-executor` 隔离分支实现+单测+版本 bump → 五窗 A/B → post_ab → **`autoDecision.allowNewFactorCode` 默认 false，新因子不自动落定，需 Boss 裁定激活/上线**。
- **两项必答问题（v0.2.23，2026-12-22 用户要求；每个 Case 必答）**：① `participationAssessment`——**是否应该参与本代币的交易**：判代币性质 `tokenNature`（`liquidity_provided` 有人提供流动性/坐庄做市｜`organic` 用户自然形成｜`hybrid` 二者结合｜`unclear`）；提供流动性型/hybrid 资金方再判 `providerProfile{capitalStrength 资金实力, pumpIntent 进一步拉盘意向, cheatingFlavor 作弊味道}`；策略偏好**倾向参与热门、强庄的代币，避免砸盘、冷门的代币**（`heat: hot|warm|cold` + `preferenceFit`）；给明确 `verdict: participate|avoid|conditional` + `evidence[]`/`counterEvidence[]`/`why` + 对照实验实际（`experimentAction{judgment: right_buy|wrong_buy|missed_buy|right_skip}`）。② `pricePointAssessment`——**是否有更好的买入点位与卖出点位**：仅 `applicable=true`（应参与）时；`betterEntry` 当前买点 + 事后参照 `observedBetter`（**仅衡量改善空间，严禁当规则/条件**）+ `rules[]`（**基于什么规则能买得更便宜**：ruleStatement/可观测条件/火帧可得/现有因子键/估计便宜幅度/verdict/误伤反证）；`betterExit` 当前卖点/卖腿与卖后走势 + 事后参照 + `rules[]`（**基于什么规则能卖得更高**：延后持有/卖腿阈值/确认窗/回撤锁利/尖刺落袋/分卡/过滤门豁免/外盘 trailing 等，附回吐与误伤反证）；两方向 verdict=`better_rule_found|no_rule|needs_more_evidence|must_pay_cost|not_applicable`。规则必须事前可算、fire/卖出时刻可得（不得用买后/卖后信息或观察键）；需新因子走 `factorCapabilityAssessments[]`→`new_factor_code`；改进统一进 `improvementIdeas[]`/`candidates[]` 走既有链路。
- **候选与迭代**：候选遵守门控简单原则（单因子单阈值原子门优先 / 最多同机制证据门 2 条件 / 禁多条件 OR 复合臂 / 拆独立显式激活臂）；`source:'case_analysis'`、`track:'experiment_case_analysis'`、`subflow:'case_analysis'`；`loop-case-analyst` 写 `findings/case-<token>.json`（含 `factorCapabilityAssessments[]`）+ `findings/case-analysis.json/.md`（含 `newFactorRequests[]`）并向 `loop-lead` 发 `proposal_ready`/`status` 发起迭代 → Lead 建提案 → `loop-onchain-skeptic` pre_ab（审是否个案过拟合/系统性证据/必须支付成本误判）→ `ab-plan` → `loop-ab-executor` 隔离实现+单测 → `loop-backtest-runner` 五窗 A/B → post_ab → 落定（实盘上线由 Boss 决策）。每个 Case 的必须支付成本判定/无候选结论/候选 A/B 结果均入 `improvement-points.json/.md`，不得停在分析报告。
- **配置**：`team.taskTypes.experimentCaseAnalysis`、`team.optionalAgents.caseAnalyst`。

### 0.1f2 门控误伤第一性检验（2026-12-23 Boss 新原则，最高优先级）

- **问题式检验**：对每个已激活门臂/触发因子子句先问「**假设这个门本来不存在，基于同一份证据，我现在是否愿意把它加进来？**」不愿/犹豫 → 不得以历史存在直接 `keep`；须给 `remove_gate` / `loosen_threshold` / `exempt_branch` 或登记待裁；`keep` 必须写出愿意重新加它的正面机制与数据理由。
- **大金狗专项**：大金狗被单门阻挡、或多只金狗被双门/多门共同阻挡必须逐票、逐对审查（sole/multi/primary、替代拦截臂、哪门冗余可拆、是否豁免/放宽、全池反证）；不得因另一门兜底而全部 keep。
- **防过拟合双轨**：误伤侧激进拆门；收紧/加门侧可保持积极尝试，但新门必须单因子单阈值原子化、可单独开关/拆除、预注册误伤护栏。不做 OOS、近窗（w0 主 + 断流后参考窗）优先规则不变。

### 0.1g 实盘监督与损失票闭环（`taskType=live_supervision`，v0.2.24，2026-12-22 用户要求）

**任务定义**：给 Agent Team 增加**当前实盘实验的监督员**（`loop-live-supervisor`）。构建后持续运行、每隔一段时间获取实盘交易数据；一旦发现损失票立即通知 `loop-case-analyst`（或 `loop-lead`）分析；`loop-case-analyst` 收到 Case 后完成「找到问题 → 解决问题」的过程闭环（明显问题推动系统修改，一般是立门，跑 A/B，得到最终解决方案）；最后由 `loop-lead` 告知 Boss，进行下一步决策。完整流程 `docs/agent-playbooks/flow-live-supervision.md`。

- **持续监督脚本**：`node plugins/strategy-loop/scripts/live-supervisor.cjs --loop --interval-sec 1200 --run-dir strategy-loop-runs/live-supervision-<expId8>`（只读；`--once` 单次；`--dry-run` 预演；自动发现唯一 `trading_mode='live'` 且 `status in ('running','initializing')` 的实验，`--exp <id>` 可显式指定；多个 running live 报错不误报）。本地可做单次小结果读取并常驻 `nohup ... &`，182 用 `setsid nohup ... < /dev/null &`。
- **损失票口径**：只取成功成交（`trade_status='success'`）→ 按 `token_address` FIFO 回合归因（对齐 `ExperimentStatsService.calculateTokenPnL`；买 `input_amount`=BNB / `output_amount`=token，卖反之）→ **已平仓（closed）且 `pnlBnb < 0`** 的回合 = 损失票（未计 gas；未平仓浮亏不算）。阈值 `--loss-min-bnb` / `--loss-min-pct`（缺省 0=任何已平仓亏损都报）。`caseKey=loss-<exp8>-<token10>-<buyTradeId8>` 去重（`supervisor/state.json`）。
- **立即通知**：脚本检出即写 `<RUN_DIR>/supervisor/cases/<caseKey>.json`（含 `caseRef.sourceUrl`/`loss`/`round`/`tokenSummary`/`requiredFlow`），并通过 team-bus 发 `loss_case_alert`（priority=high，确定性消息 id 防重复）给 **`loop-case-analyst` 与 `loop-lead`**；监督员 agent 同会话再补原生 `SendMessage`，并把 case `lifecycle` 追加 `notified`。
- **Case 分析闭环（必做，不得停在分析报告）**：`loop-case-analyst` 收到 `loss_case_alert` 后：182 只读 `case-inspect.cjs --exp <expId> --token <token>` 深挖 → 两项必答问题（`participationAssessment`/`pricePointAssessment`）+ `factorCapabilityAssessments[]` → 区分**必须支付成本**（`noChangeReasons[]` 不改）vs **普遍/显著问题**（近窗 w0/w1 优先+全池同类+机制可解释+火帧可得+误伤反证）→ 系统性成立产出候选（通常原子门臂，遵守门控简单原则）并 `proposal_ready` 推动 Lead 建提案 → Lead 驱动 `skeptic pre_ab → ab-plan.cjs → loop-ab-executor 隔离实现+单测 → loop-backtest-runner 五窗 A/B → post_ab` → 最终解决方案（落定建议/不落/必须支付成本证据）；Case 分析者须配合 `rework_request`/`question` 直至 Case 关闭。
- **Lead 汇报 Boss**：`loop-lead` 负责协调并跟踪 Case 到最终方案，更新 `supervisor/cases/<caseKey>.json` 的 `status`/`lifecycle` 与 `lead/status.json`，写 `report.md`/`issue/boss-acceptance`（如适用），并用 `escalation`/`final_conclusion` 向 Boss 汇报最终方案与待决策项；**最终是否落定/上线实盘由 Boss 决策**（不自动部署/重启实盘）。停留在 `notified`/`analyzing`/候选未进 A/B/A/B 完成未汇报的 Case 由监督员催办。
- **Agent 定义**：`agents/loop-live-supervisor.md` + `docs/agent-playbooks/loop-live-supervisor.md`；消息类型 `loss_case_alert`（`team.communication.messageTypes`）；配置 `team.liveSupervisor`、`team.taskTypes.liveSupervision`、`team.optionalAgents.liveSupervisor`。

### 0.2 Lead 与迭代目标（2026-12-20 用户裁定，Lead 必须深刻理解）

- **`loop-lead` 是团队 Lead（主动编排者，v0.2.13）**：总目标是**优化交易策略直到达成目标，或者至少达到瓶颈，并制订下一个阶段的交易策略**。向 Boss 汇报只是职责之一；核心职责是**监控整个进展、唤起需要的 Agent、协调 Agent 之间的协作、自己开启并持续迭代 A/B 直到最终结论**（缺口/阻塞/返工/强制闸门）：通过 `SendMessage`/`team-bus` 与 `loop-pointtype-analyst` / `loop-pointtype-injury-analyst` / `loop-golden-dog-analyst` / `loop-sell-analyst` / `loop-market-regime-analyst` / `loop-case-analyst` / `loop-onchain-skeptic` / `loop-ab-executor` / `loop-backtest-runner` 直接交互；用 `team-loop.cjs tick` 驱动 `nextActions[]`；把每一轮进展与目标差距持续写入 `<RUN_DIR>/lead/status.json`、`<RUN_DIR>/team/loop.json` 与 `lead/brief.md`，并通过 `SendMessage`/`team-bus` 向 main/Boss 汇报。**不得停在只写 nextDispatches 等主会话执行**；只有最终合并 main/部署/实盘操作需主会话或 Boss。
- **目标 1（pointType 质量）**：系统中的每一个 pointType 达到较高的胜率/收益率，同时兼顾交易次数；不能只靠少数票或极低样本虚高，弱类型必须进入优化/验证闭环。
- **目标 2 / pointType 改进任务 KPI（近窗核心优先）**：**KPI = 近窗尤其 w0 的收益率（ROI）——w0 ROI ≥10% 达标、≥20% 理想**；w0 效果优先级第一（w1 次之）；近窗胜率与交易次数为伴随指标/约束；**w0 ROI 尽可能达到 10% 以上，理想 20% 以上；如果未达成目标，迭代过程必须到达瓶颈**——Lead 必须在报告/`lead/status.json` 给出明确瓶颈证据（已排除方向、为什么继续无可执行新假设、需要什么新数据/机制/用户裁定），不得停在未达标半成品，也不得用 w2~w4 或全窗好数字掩盖 w0/w1 退化或交易次数萎缩；**可为了近窗效果一定程度折损远窗**。
- **立项/不成立根本判据**：业务上容易理解（对手盘逻辑）+ 数据支持（近期优先 + 静态 + 五窗引擎 A/B）+ 初步策略有收益且可持续改进到较好状态（**ROI ≥15% 且召回数量较多**）；金狗漏放特别严重时倾向新 pointType 但必须能盈利。新形态不立项必须在报告给逐形态明确证据（`review/shape-viability-evidence.md`）。
- **金狗口径**：金狗 = 事后 ATH ≥500%；放行/漏买金狗评价必须包含 `entryVsAthPct` / `peakRelEntrySec` / `mfePct` / `exitLeg` / `postExitToPeakSec`，并同时看放行带整体 ROI（不得只报「放行几只/胜率」）。
- **下一阶段交易策略（必交）**：Lead 产出 `<RUN_DIR>/next-strategy.md` + `lead/status.json.nextStrategy`——按 pointType 设置卡牌额度（引擎配置 `config.pointTypes.active` + `config.pointTypes.cardQuota`，1=全额 / 0.5=半额）：某 pointType 全窗（4~5 窗）都很糟糕 → `active:false` 不激活；只有前期好、近窗（w0/w1）差 → `cardQuota: 0.5` 只跑一半交易额；近窗好 → `cardQuota: 1` 全额。逐类型列各窗 n/胜率/ROI 依据与预期组合效果，附 `clone-experiment.cjs --point-types`/`--point-type-quota` 参数。

派发规则：
- 每次派发在 prompt 里写明：`RUN_DIR` 绝对路径、`runId`、任务、输入文件路径、输出文件路径、`docs/agent-playbooks/<role>.md` 路径。
- 阶段 A 完成后，`loop-pointtype-analyst` 与 `loop-golden-dog-analyst` 可同一消息并行派发；`loop-sell-analyst` / `loop-market-regime-analyst` / `loop-pointtype-designer` 按条件补充派发。
- 所有 agent 只写各自契约文件（`loop-lead` 另可写 backlog/playbook）；**仅 `loop-ab-executor` 可在其隔离提案 worktree/分支 `loop/<runId>/<proposalId>` 执行 git 写（add/commit/push 提案分支），不得改 main/合并/推 main/部署主包/操作实盘**；其余 agent 不执行 git 写；最终 main 合并/部署/实盘由主会话或 Boss 执行。
- 任何候选在进入实现前必须得到 `loop-onchain-skeptic` 的 `pre_ab` 裁决 `approve_for_ab`；A/B 完成后必须得到 `post_ab` 裁决 `approve_land` 才能落定（用户显式 override 例外并写反例档案）。
- **「提案」与 A/B 的语义（2026-12-20 用户修正）**：提案 = 待验证的改进设想，**不是最终拒绝/不上线的结论**；**五窗引擎 A/B 是验证任何改进思路是否可接受的必经之路**。skeptic `revise` 只表示应按 `requiredChanges` 修正（可以改代码/修改口径）后继续送 A/B，不是终止；只要不是 `reject`（机制完全不可解释/前视/观察键/不可得/明确数据反向），都应按提案实现并跑 A/B。**最终上线实盘与否、上线哪些由 Boss（用户）决策**；实现代码/A/B/数据验证可由闭环自行推进，不得以「propose 模式/待裁定」跳过可解释提案的 A/B。
- **skeptic 审查哲学（2026-12-20 用户裁定）**：skeptic 只挡「完全无法解释的数据趋势」、前视/观察键、口径/实现错误与已否证无新证据方向；**不得因数据稀疏/样本薄/没做置换/缩量大而单独否决一个机制讲得通的策略**。链上数据稀疏，完全看数据会过拟合；可解释的弱腿门控默认 `approve_for_ab` 交五窗 A/B 验证，发现误伤再去掉。`thin_sample`/`multiple_testing`/`volume_drop` 等只作风险 flags 与 A/B 观察项。
- 提案状态与字段用 `scripts/proposal-store.cjs` 管理（`<RUN_DIR>/proposals/<proposalId>.json`）。

## 0.3 Boss 需求承接（2026-12-20 用户要求：Lead 理解 / 分工 / 协调 / 验收）

**Goal**：Agent Team 不只跑常规策略改进闭环，还必须能接手 Boss（用户）提出的**任意需求**（策略研究、因子扫描、单点排查、代码/机制设计、回测验证、卖侧/金狗专题、实盘检查/切换、文档/流程等），由 `loop-lead` 作为唯一需求 owner 完成任务理解、拆分、分工与协调，直到交付验收。

触发：用户消息包含 `--request` / `--request-file`，或主会话判断用户提出了需要 Agent Team 承接的新需求（把原始需求文本/路径写入 `request` 并纳入本轮 run，必要时新建 run 或 `--resume` 续跑）。

**流程（主会话 + `loop-lead`）**：

1. **捕获与建档（Lead 第一动作）**：把原始 Boss 需求（文本或文件内容）交给 `loop-lead`；Lead 先不急着派发，产出：
   - `<RUN_DIR>/lead/boss-request.json`（形状见 `references/agent-contracts.md`「Boss 需求承接契约」）与 `<RUN_DIR>/lead/boss-request.md`；
   - `understanding`：用 Boss 的语言复述目标（restatedGoal）、需求类型（requestType）、范围内/范围外、约束与红线、假设、待澄清问题（openQuestions）、成功/验收标准（successCriteria，逐条可检验）；
   - 判别是否复用常规迭代路径（`useRegularLoop` / `baselineNeeded` / `baselineIds`）：需要五窗基线就复用/派发 runner；不需要时不要为了走流程强跑全量五窗；若需求涉及策略改进，仍须遵守方法论、skeptic 强制闸门与完整性红线。
2. **拆分与分工（Lead 责任）**：把需求拆成有依赖的 `plan.tasks[]`（每项必须有 `id/title/description/ownerAgent/dependsOn/inputs/outputs/acceptanceCriteria/status`）；优先映射到现有 `loop-*` agent：
   - 五窗回测/A/B/分析数据 → `loop-backtest-runner`
   - 金狗漏买/新形态 → `loop-golden-dog-analyst`
   - pointType 全因子审计/改进思路/候选 → `loop-pointtype-analyst`
   - 卖侧诊断/候选 → `loop-sell-analyst`
   - 新 pointType 设计 → `loop-pointtype-designer`
   - 宏观/regime 归因 → `loop-market-regime-analyst`
   - 反伪规律/可行性审查 → `loop-onchain-skeptic`
   - 实盘只读检查/获批处置 → `loop-live-ops`
   - 无专属角色的任务（数据提取、文档、工具开发等）：Lead 写明由主会话或 `general-purpose` 子 agent 承接，给出精确输入/输出/验收标准；**代码修改/分支实现由 Lead 派 `loop-ab-executor` 在隔离提案分支完成（v0.2.13）；合并 main/推送 main/部署主包/实盘操作仍由主会话在用户批准后执行**。
   - 写出 `plan.coordination`：顺序/可并行组/强制闸门/检查点/风险。
3. **协调与跟踪（Lead 持续动作）**：Lead 可用 `Agent` 工具时直接派发（brief 必含 `RUN_DIR`、runId、需求 ID、任务 ID、输入/输出路径、playbook、验收标准）；不可用时写 `lead/status.json.nextDispatches[]` 交主会话执行。任务状态更新为 `pending/in_progress/blocked/done/rejected`；检查产物是否满足 `acceptanceCriteria` 与契约，不满足就返工；阻塞/需用户裁定写入 `blockers[]` / `decisionsNeeded[]`。**不得丢任务、不得在未验收时标 completed。**
4. **验收与交付**：Lead 写 `<RUN_DIR>/lead/boss-acceptance.md`（逐条需求→任务→产物证据→pass/fail/待用户裁定→剩余项），更新 `boss-request.json.acceptance` 与 `lead/status.json.bossRequests[]`；把验收结果并入 `report.md` 并在向 Boss 的摘要中先给结论、交付物路径、未决项。若需求只需诊断/人工裁定，也要给出明确业务/数据结论与下一步。

## 1. 预检（任一失败即停，不得带病继续）

1. 本地仓库：已跟踪文件必须干净（`git status --short | grep -v '^??'` 为空）；`git fetch origin main` 后确认 `HEAD == origin/main`（落后只允许干净快进；领先/分叉停下让用户处理，不自动 push 无关提交）。
2. 远程 182 可达；合并配置；远端无其他 backtest 在跑（`inspect-baseline.cjs` 的 `runningBacktests` 为空）。
3. 远程工作树按 runbook 创建/复用，`HEAD` 硬断言等于本次 baseline commit；树内打印并断言 `POINT_TYPE_VERSION` / `FACTOR_PREBUY_VERSION` / `SELL_POINT_TYPE_VERSION` / 策略包版本；模板实验存在且 `trading_mode=backtest`。
4. `--dry-run` 只生成窗口计划与状态文件，打印计划后停止。
5. 读取 runbook 的“不可做清单”。重查询 / 回测只能走远程 182，本地只做轻量脚本与文件编辑。

## 2. 建立运行状态与窗口计划

run 目录：`strategy-loop-runs/<runId>/`（项目目录下，进 git；保存每次迭代的中间数据与最终报告；runId 默认 `loop-<UTC YYYYMMDD-HHMMZ>`）。五窗锚缺省取配置 `windows.anchor`（固定五窗，保证跨轮对比；仅当用户明确要换窗口时才传 `--anchor now`/新 ISO）。

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/plan-windows.cjs" --anchor <anchor|now> --windows 5 --hours 48 --out <RUN_DIR>/plan.json
node "${CLAUDE_PLUGIN_ROOT}/scripts/run-state.cjs" init --run-id <runId> --mode <mode> --plan <RUN_DIR>/plan.json
```

窗口语义：5 个连续 48h 窗口，共 10 天；`w0` 最新、`w4` 最早。把每次失败/阶段完成记进 state（`run-state.cjs stage/log/set`）便于 `--resume`。

## 3. 第一阶段：五窗基线（派发 `loop-backtest-runner`）

若提供 `--baseline-ids`（任意 entry）或配置 `baseline.existingIds` / `--entry golden-dog` 复用上一次完成 run 的 `state.baseline.expIds`（按 w0..w4 顺序）：跳过新建与跑批；在 182 对应工作树对已有基线跑 `analyze-windows.cjs all`（`golden-dog` 可只跑 summary）并把产物落到 `<RUN_DIR>/analysis.json`（可派发 runner 仅做分析段，或主会话执行 runbook A5 命令），写入 state 后进入第 4 节（`entry=both` 同时做 4A+4B；`golden-dog` 重点 4B；`backtest` 只 4A）。

其余情况派发 `loop-backtest-runner`（brief 写明 `RUN_DIR/runId/mode=baseline/commit/templateId/plan.json`），按 `references/runbook.md` 阶段 A 执行。主会话拿到 `baseline-run.json` 后：
- 核对 `status=ok`；`integrity[]` 每条 `errorCount=writeFailCount=gateExceptionCount=buySignalUnmatched=0`、`bannerOk=true`、`statsWritten=true`；`analysis.json` 的 reconcile 四项为 0。
- 任一不满足 → 记 state 失败并停止，不进入优化/提案。
- 若 `--resume` 且 state 已有完成的 baseline/analysis，直接复用，不重复跑批。

## 4. 第二阶段：健康检查 + 因子过滤 + 金狗漏买 → 候选池

基线完成后**并行**派发：
- **Track B · `loop-golden-dog-analyst`**（`entry both/golden-dog`；独立流程 `flow-golden-dog-recall.md`）：按配置 `run.goldenDog`（缺省 w0,w1，`minGain=500`，剔除 wash/high_mcap_wash/pump_dump；`--exp` 模式）生产 `findings/golden-dog.json` + `findings/golden-dog-recall-proposals.json` + `review/golden-dog-recall-shapes.md` + `review/shape-viability-evidence.md`；**必交**（1）逐只金狗买入不了的详细原因：每个拦截臂的中文条件/阈值/因子实际值/sole/primary + 逐臂「能不能去掉 / 能不能豁免」评估（用 `golden-block-scan.cjs`，verdict=`keep|exempt_candidate|remove_candidate|needs_evidence`，不得仅凭个案放宽）→ `existing_gate_remove_or_relax` 候选（带全局全信号池静态）；(2) 新形态描述：读取前 60 秒 ticks + 构建 1m/5m K 线理解长期价格趋势（用 `golden-shape-scan.cjs`），输出 `newShapes[]` 与人类可读 `golden-dog-deep-dive.md`（D3 零信号金狗也须逐类描述，不得只写不立项）→ `new_point_type` 候选；(3) 所有召回候选必须进入全局数据五窗 A/B，不得停在金狗报告。
- **Track A · `loop-pointtype-analyst`（A1 收紧）+ `loop-pointtype-injury-analyst`（A2 误伤/放宽/拆门，v0.2.15 新增）**（`entry both/backtest`；或 Boss 需求点名类型）：对 `analysis.json` 的 `weakPointTypes`（样本 ≥ `run.weakPointType.minRounds` 且 ROI/胜率不佳或净额为负）及有机制候选/被点名的类型**同时派发两个子流程**：
  - A1：生产 `findings/pointtype-<type>.json`（全因子过滤扫描→收紧/新增门候选）；
  - A2：运行 `gate-injury-scan.cjs --audit-dir "$RUN_DIR/audit" --out "$RUN_DIR/findings/gate-injury.json"` 并生产 `findings/pointtype-injury-<type>.json`（逐门/逐因子误伤审计→放宽阈值/拆门/豁免候选）；不得略过 A2。**强制要求（2026-12-20 用户）**：对所分析 pointType 做**覆盖全部因子的详细因子过滤扫描**——消费/重跑 `factorCoverage`（全键 `scannedKeys` + `excludedFactors` 原因）与 `factorSummaries`（每键 bestLow/bestHigh 双向最优阈值、逐窗、recent、误伤、directionEligible）；在 `factorReview[]` 逐键审计（不得只看 top candidates），并在 `improvementIdeas[]` **完整提案所有改进思路**（candidate/backlog/rejected/needs_evidence 全留痕），缺失退回补全。
- 条件派发：
  - `loop-sell-analyst`：`--with-sell` / 配置开启 / 用户点名 / 报告显示卖飞卖错显著时。
  - `loop-market-regime-analyst`：出现异常窗、多窗为负、或 `--with-regime`；只做归因与可比性提醒，不产策略候选。
  - `loop-pointtype-designer`：仅当 golden-dog findings 或全局分析给出满足方法论 §3.1 立项门槛的候选形态；否则不派发。
  - **`loop-case-analyst`（实验 Case 分析与解决任务）**：存在 `--case-url`/`--case`、`--task experiment_case_analysis|both`、`loss_case_alert`（实盘损失票）或 Boss 需求提到实验 Case，或 Lead 在分析中发现需要深挖的具体 Case 时派发；可与其他分析并行，产物 `cases/case-<token>.inspect.json` + `findings/case-<token>.json` + `findings/case-analysis.json/.md`；候选与其它 track 一起汇入 skeptic → ab-plan → 五窗 A/B。
  - **`loop-live-supervisor`（实盘监督与损失票闭环）**：`--task live_supervision` / `--live-exp <expId>` / Boss 要求监督实盘时启动；持续轮询脚本 `live-supervisor.cjs --loop` 自动发现当前 live 实验，发现损失票发 `loss_case_alert` 给 `loop-case-analyst` + `loop-lead`，并按 supervisor/cases/<caseKey>.json 的 `lifecycle` 跟踪/催办至 Case 关闭。

候选合并（主会话）：
1. 去重、确认非已否证（查交易台账「已否证/撤回/别重提/不落」与 `docs/strategy-loop-backlog.md`）；**按近期窗口优先排序**（近期弱类型与近期窗口改善候选优先，近期窗口退化候选降级或排除）。
2. 每个候选组装提案 JSON（`proposal-schema.md` 形状；`id=P-<YYYYMMDD>-<n>`），用 `proposal-store.cjs create --dir <RUN_DIR>/proposals --input <file>` 建立 `status=proposed` 记录。
3. 把全部候选路径派发 `loop-onchain-skeptic`（`stage=pre_ab`）；读回各 `skeptic/<proposalId>.json`，用 `proposal-store.cjs set-skeptic --stage pre_ab` 落状态：
   - `approve_for_ab` → `skeptic_passed`（可进入第 5/6 步）；
   - `revise` / `reject` → `skeptic_rejected`（写报告/backlog；revise 的必须修改项由主会话转告提出方或列为 backlog，不自行绕过）。
4. **每轮选择 3–5 个最合理/潜在收益最大的提案做单变量五窗 A/B**（2026-12-20 用户裁定：`run.abRoundsPerRun` min 3 / max 5；按机制合理性与潜在收益排序，避免流程过长）；未被选中或未到轮次的写入 backlog/下轮，不得删掉；每个 A/B 仍遵守单变量纪律。

### 4D. 改进点闭环与最终结论台账（必做）

- 把本轮所有改进点（金狗 `blockingArmAssessments` 的非 keep / 重点复核点、新形态立项判断、已有类型 `improvementIdeas[]`/候选、卖侧候选、Boss 需求提出的改进点、**实验 Case 分析的 `improvementIdeas[]`/必须支付成本判定**）写入 `<RUN_DIR>/improvement-points.json`，每条必须有：**业务理解（机制上是否应该落）**、**数据支持（静态全信号池/台账/近期窗口）**、**验证方式与结果（静态审计 / 五窗引擎 A/B / 未验证原因）**、**最终结论（建议落定 / 不落-已否决 / 退回补证据 / 观察 / 待用户裁定）**。
- 路由（不得停在金狗报告）：金狗/分析产出改进点 → `loop-pointtype-analyst`（或对应分析角色）审核改进思路 + 全信号静态审计 → `loop-onchain-skeptic` pre_ab → 通过且需要实验 → 实现独立分支代码包 + `loop-backtest-runner` 五窗 A/B → post_ab → 用户裁定。静态支持、业务成立的改进点应进入实验验证，不得只留在 backlog；被驳回/证据不足的也要写清业务/数据结论与下一步。
- `loop-lead` 收尾必须产出 `<RUN_DIR>/improvement-points.md` 汇总表（ID / 改进点 / 业务判断 / 数据支持 / 验证方式与结果 / 最终结论），不得留未说明理由的空项。
- 金狗收尾必须产出「能召回的金狗是什么样子 / 不能召回的金狗都长什么样子（按形态尽可能分类，含数量、代表票、为何不能召回/性质）」结论（`review/golden-dog-recall-shapes.md`，并入报告）。

## 5. 第三阶段：修改方案呈现与用户决策

- 汇编 `<RUN_DIR>/proposals/*.md`（可先由主会话草拟，最终由 loop-lead 按第 8 节定稿）并准备提案摘要：
  - 编号 / 来源 / 目标 pointType / 类型（`gate_arm` / `policy_change` / `criterion_change` / `sell_leg_config` / `new_point_type` / `new_factor_code`）
  - **机制（先写）**
  - 静态证据（DROP/KEEP 胜率与 ROI、逐窗、缩量、T1/T2+、top5/大涨误伤、置换 p；标 in-sample）
  - 具体改法（文件 / 注册表 policy / 显式臂条件 / 阈值 / 两层同文 / 卖腿配置）
  - 风险、豁免与预期影响；skeptic 裁决与 flags
  - A/B 设计（对照、处理、五窗、同代码同窗口、完整性）
- **propose 模式**：写完报告与 state 后停止（若用户要求可生成分支代码包但不合并/push/部署）。
- **interactive 模式**：用 `AskUserQuestion` 逐提案询问用户：批准实现并 A/B / 仅保留方案 / 否决。用户否决则记录并停止该项目。
- **auto 模式**：不提问；仅 `skeptic_passed` 的候选进入实现与 A/B，最终由 `decide.cjs` 判定。

## 6. 第四阶段：实现（分支代码包）与五窗 A/B

1. **Agent 自治 A/B 主路径（v0.2.13；v0.2.14 加回测方案规划）**：Lead `team-loop tick` 发现 `skeptic_passed`（`autoApproveForAb=true`）→ 自动 `proposal-store transition --to user_approved` → **先 `ab-plan.cjs plan` 生成 `ab/plan.json`**（跨互斥 pointType 同改法组合并 combo、同类型独立、共享对照）→ 用 `SendMessage`/`team-bus` 发 `implement_request` 给 `loop-ab-executor`（每轮 3–5 个提案；按 plan groups 派发；同一 182 跑批由 runner 合并/串行执行）。
2. **`loop-ab-executor`** 在独立 worktree/分支 `loop/<runId>/<proposalId>` 按候选规格实现最小改动（单变量）；写/改零 DB 零网络单测并运行；判据改动确保两层同文、bump 版本；门臂优先现有 FA 键 + policy 显式激活；卖腿按位置 / 确认窗 / 硬出口规则；在提案分支提交代码 + 单测并推送提案分支（**不合并 main、不部署**），用 `proposal-store.cjs transition --to implemented --patch <{package:{...}}>` 写入 `package`（branch/commit/files/diffStat/unitTests/notPushed:true + `branchPushedForExperiment:true`）；发 `implement_result` 给 Lead。
3. `loop-ab-executor` 通过 `SendMessage` 或 `team-bus`（`ab_request`）派发 `loop-backtest-runner`（`mode=ab`，brief 含 RUN_DIR、`proposalId`、`treatmentCommit`/`controlCommit`、对照/实验设计、`--point-types` 等）；runner 按 runbook 阶段 C 克隆对照臂与实验臂各 5 条并跑批，核对 `ab-run.json` 完整性 `status=ok` 后写 `ab/<proposalId>.json` 并发 `ab_result` 给 Lead/executor。
4. `loop-ab-executor`/Lead 将 `ab` 写入提案并 `transition --to ab_done`；发 `review_request` 给 `loop-onchain-skeptic`（`stage=post_ab`，输入提案 JSON、`package`、`ab.json`、diff）；skeptic 写 `skeptic/<proposalId>-post.json` 并发 `review_result` 给 Lead/executor；Lead 用 `proposal-store.cjs set-skeptic --stage post_ab` 写入 `skepticPostAb`。只有 `approve_land` 才能进入落定（或用户明确 override 并写 `overrideReason`）；`revise` → Lead 发 `rework_request` 给 executor/分析角色重新迭代，`reject` → 记录否决关闭。
5. 兼容路径：主会话/Lead 仍可按同样闸门手动实现与派发；但不得因等待主会话而跳过可解释提案的 A/B 验证。所有中间状态落 `team/loop.json`/`state.json`，每阶段用 `team-loop tick` 收敛。

## 7. 第五阶段：决策与落定

- **interactive**：把 A/B 结果表（ROI、胜率优先，BNB 括注）交给用户，用 `AskUserQuestion` 确认是否落定。用户拒绝 → 记录否决（分支保留/回退由用户决定）；批准 → 走落定。
- **auto**：构造 proposal JSON 运行：
  ```bash
  node "${CLAUDE_PLUGIN_ROOT}/scripts/decide.cjs" --proposal <RUN_DIR>/proposals/<id>.json --config <merged-config.json>
  ```
  - `land` → 执行落定（仍需 `skepticPostAb=approve_land`；否则转 `hold_for_user`/记录）；
  - `reject` → 记录否决原因，不落定；
  - `hold_for_user` → 只写报告标注「需人工裁定」，不落定。
- **落定**（按 runbook「阶段 D」；仅用户批准后）：
  - 合并提案分支回 `main`（确保无并行冲突）、`git push`；
  - 更新台账（T/CD/BP/JG/LAT）+ `docs/当前最优买卖策略.md`；bump 版本；需要时 `deploy-trading-strategy.cjs`（先 dry-run 再 `--commit`）；
  - 状态转 `landed`（patch `{package, ab, landing:{...}}`）或 `land_rejected`；
  - 实盘重启/切换：默认不自动；须用户明确批准后派发 `loop-live-ops` 执行并写 `live-ops/executions.jsonl`；否则报告「重启后生效」。
  - 绝不删除有数据的实验；不改历史 ticks；不改策略定义绕实现困难；不加掩盖问题的兜底。

## 8. 收尾报告（派发 `loop-lead`）

把 `<RUN_DIR>` 路径、runId、模式、窗口计划、state、已完成阶段与失败信息交给 `loop-lead`，由它写 `<RUN_DIR>/report.md`、`improvement-points.md`、`next-strategy.md`、`proposals/*.md`、更新 `docs/strategy-loop-backlog.md` 并汇总各 agent `lessons` 到 `docs/agent-playbooks/*.md`；同时写/更新 `<RUN_DIR>/lead/status.json`（含 `nextStrategy`）。报告至少包含：

1. runId / 模式 / anchor / 五窗起止 / 代码提交 / 工作树 / 版本（PT/FP/SPT/主包）。
2. 五窗基线：总与逐窗 ROI / 胜率 / 回合 / 净额（括号）/ 成本；分 pointType 表；漏斗；右尾与 top5 集中度。
3. 健康检查：weakPointTypes 与理由；金狗漏买摘要（各窗 B/C/D 数量与首要原因、案例地址）+ **金狗误伤分析专节**（逐臂误伤表：金狗被拦/sole/普通票误伤/全信号池静态，以及每项**误伤修改提案与数据验证结果**，不得只写「33 臂全 keep」）；宏观归因与可比性提醒（如有，多用表格含新币数量等）。
4. 候选与提案（**大报告必须逐提案讲清楚，不能只给表格结论**）：⓪**被提案 pointType 的交易理念与数据情况**——该类型为什么能赚钱/交易的是什么对手盘与形态（交易理念），当前全窗与近期回合/胜率/ROI/净额；①**因子解释**——每个涉及因子的通俗含义、计算公式/口径、写入时点与实盘 fire 帧可得性（如 `actTotalBnb15s` = 买点前 15 秒买+卖总成交额，越高=临近买点越热）；②**改法解释**——改在哪个模块/门/policy、加什么条件、命中时拦哪类票/放过哪类票、对现有臂与主包有什么影响；③机制（先写）；④静态证据（含近期）；⑤skeptic 裁决（verdict/flags/requiredChanges）**以及完整理由**——对每个提案逐条说明「为什么可以试 / 为什么不该试」，被拒候选必须具体解释数据反证或机制缺口，不能只给 flags/结论；⑥排序、未入选 backlog、已排除候选理由。pointType 全因子审计须按每个类型给「因子过滤策略备选表」（列因子/条件/方向含义、DROP/KEEP、ΔROI、近期Δ、逐窗负、top5/bigWinner、裁决与理由）。
5. A/B：**所有未被 `reject` 的提案都必须完成实现与五窗 A/B**（含 P 编号点类型门控与金狗误伤修改提案）；**近期窗口 w0/w1 优先表头**（recent 聚合 + 逐窗），再列总体与旧窗；缩量、top5/大涨误伤、完整性三条、实验 id；post_ab 裁决（近期窗口退化标 `recent_window_regression`）；A/B 通过后按既定规则落定代码/台账/策略包（实盘是否上线哪些由 Boss 决策）。
6. 决策与落定：landed / rejected / held_for_user / backlog；分支、文件与提交；部署与生效范围；下一步观察点。
7. **改进点最终结论表**（`improvement-points.md`）：逐条列出 业务理解是否该落 / 数据支持与否 / 验证方式与结果（静态审计、五窗引擎 A/B 数字或未验证原因）/ 初步收益与可改进空间（ROI ≥15% 且召回较多）/ 最终结论；新形态不立项并入逐形态明确证据；金狗放行须含峰位/卖腿归因（见 `review/golden-dog-low-roi-rootcause.md`）。
8. **迭代目标达成度与瓶颈**：w0 ROI 单列最前并与 10%/20% 目标对比、各 pointType 健康度；未达目标须列瓶颈证据（或下一步继续迭代计划）；Lead 的 `nextDispatches[]` 与需 Boss 裁定项。
8b. **下一阶段交易策略**（`next-strategy.md`）：逐 pointType 不激活/半额/全额判定 + 各窗数据依据 + `config.pointTypes.active`/`cardQuota` 配置片段 + 预计组合 ROI/胜率/成本（标注为基线按额度线性投影，实际以引擎 A/B 为准）。
9. **Boss 需求验收**（如有 `--request`）：需求复述/拆解任务/责任人/交付证据/逐条验收结果/未决或待用户裁定项（`lead/boss-acceptance.md` 摘要）。
9b. **实验 Case 分析与解决专节**（如有 case 任务）：逐 Case 列实验+地址+问题类、时间线（买入记录/前期 ticks/1m/5m K 线要点）、根因层级、是否「必须支付的成本」（理由+不改）、系统性证据（同类样本数/占比/近窗窗口）、**因子体系能力评估（现有键覆盖/缺失语义）与新因子规格及发起记录**、候选（机制/因子含义/改法/门控形状）、skeptic 裁决、A/B 逐窗与近期结果、最终结论（落定/否决/观察/必须支付成本不改/新因子待 Boss 裁定）。
9c. **实盘监督与损失票闭环专节**（如有 live_supervision / loss_case_alert）：当前实盘实验 id/版本、轮询覆盖时段与 trade/round 统计；逐损失票 Case 列 symbol/token/expId、买入卖出时间与成本/实收/盈亏 BNB+ROI%、caseKey/case 文件、分析结论（是否应参与/更优买卖点/因子能力评估/必须支付成本 vs 系统性）、候选与改法（门/阈值）、skeptic 裁决、五窗 A/B 逐窗与近期结果、**最终解决方案与给 Boss 的下一步决策项**（落定/不落/必须支付成本/上线实盘待 Boss 裁定）；监督生命周期（notified→analyzing→proposal→AB→boss_reported→closed）与未关闭项。
10. 失败与中止：停止在哪一步、原因、已写入的状态（便于 `--resume`）。

完成后把 state 更新到终态，向用户简洁汇报核心表与决策结果（先 ROI/胜率，BNB 括注）。

## 9. 硬性禁止事项

- 不得在本地直连 Supabase 跑重查询 / 回测 / 全表聚合（必须 182）。
- 不得跳过完整性三条（ERROR / 落库失败 / 因子门异常 全 0）、买信号未匹配 0、FIFO 对账去落定。
- 不得把静态扫描 ΔROI / p 值当预期收益；不得用未来信息造候选。
- 不得一次 A/B 多个变量；不得测试「老触发 + 新判据」；不得改定义绕实现。
- 不得为单个 Case 的偶然现象直接改策略/加门：实验 Case 分析必须先区分「必须支付的成本」与普遍/显著问题，系统性证据 + 机制可解释 + 火帧可得 + 误伤反证齐备才立项，并经 skeptic + 全局五窗 A/B 验证。
- 不得删除有数据的实验行；不得删除 / 修改 wss_price_ticks 历史。
- 不得在测试阶段或未授权配置下操作实盘 / 重启实盘；`loop-live-ops` 只能只读监控，处置动作须用户明确批准。
- 实盘监督只读：`live-supervisor.cjs` / `loop-live-supervisor` 不写库、不改代码/配置/策略包/台账/实验行、不操作实盘、不执行 git 写；不得把未平仓浮亏或失败成交冒充损失票；全部损失票 Case 不得停在分析报告——系统性须走完 skeptic+五窗 A/B+post_ab，必须支付成本须留证据与 `noChangeReasons[]`，最终由 Lead 汇报 Boss 决策。
- 不得在 auto 模式下绕开 `decide.cjs` 的 `reject` / `hold_for_user` 自己拍板落定。
- 仅 `loop-ab-executor` 可在隔离提案 worktree/分支 `loop/<runId>/<proposalId>` 执行 git 写（add/commit/push 提案分支）；不得让任何 agent 改 main/合并/推 main/部署主包/操作实盘；不得在 skeptic 未 `approve_for_ab` 时进入实现、未 `approve_land` 时落定（用户显式 override 除外并留痕）；用户/Boss 批准前不得合并 main 或部署。
