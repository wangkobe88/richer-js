# 实盘监督与损失票闭环流程（`live_supervision`，v0.2.24）

## 目标

当前实盘实验一旦出现**损失票**，Agent Team 立即进入端到端闭环：

```
实盘监督员持续轮询 trades（live-supervisor.cjs --loop）
  → 检出已平仓损失票（FIFO 回合计 pnl<0）
  → supervisor/cases/<caseKey>.json + loss_case_alert 立即通知
       ├─ loop-case-analyst（Case 分析 Agent，主 owner）
       └─ loop-lead（Team Lead，协调 + 向 Boss 汇报）
  → Case 分析 Agent 完成「找到问题 → 解决问题」闭环：
       case-inspect 深挖 → 两项必答问题 → 因子体系能力评估
       → 区分必须支付成本 vs 普遍/显著问题
       → 系统性成立：产出候选（一般是原子门臂）→ proposal_ready 推动 Lead 建提案
       → Lead：skeptic pre_ab → ab-plan → executor 隔离实现+单测 → 五窗 A/B → post_ab
       → 最终解决方案（落定建议 / 不落 / A/B 否决证据 / 必须支付成本不改）
  → Lead 向 Boss 汇报最终方案与待决策项（escalation / final_conclusion）
  → Boss 裁定（落定/上线实盘由 Boss 决定）→ Case 关闭
```

## 1. 持续运行

- 核心 watcher：`plugins/strategy-loop/scripts/live-supervisor.cjs`。
  - `--once`：单次轮询；`--loop --interval-sec 1200`：持续轮询（默认 1200s=20 分钟，配置 `team.liveSupervisor.pollIntervalSec`）。
  - 自动发现当前唯一 `trading_mode='live'` 且 `status in ('running','initializing')` 的实验；实盘切换后自动跟随（`state.experiments[expId]` 分桶，各自去重）。
  - 只读：只查询 `experiments` / `trades`，只写 `<RUN_DIR>/supervisor/` 与 team-bus 消息。
  - 运行位置：本地可做单次小结果读取（推荐本地常驻 `nohup ... --loop ... &` 直接写本地 run dir + 消息总线）；182 工作树亦可（`setsid nohup ...`，输出用 git/ssh 拉回）。
- 周期性唤醒 Agent Teams 处理告警：主会话可配 CronCreate 定时提示（读取 `<RUN_DIR>/team/messages` 未读 `loss_case_alert` 并派发）；任何 `loss_case_alert` 消息持久保存在 `team/messages/<id>.json`，即使当时无会话运行，下次 `/strategy-loop:daily --task live_supervision` / Lead 醒来也能消费。

## 2. 检测口径

- 只取成功成交（`trade_status='success'`）；按代币 `(created_at, executed_at, id)` 排序 FIFO 回合归因（与引擎官方 `calculateTokenPnL` 同口径）。
- 已平仓（该回合买入 token 全部卖出）且 `pnlBnb < 0` → 损失票（未计 gas；未平仓浮亏不算）。
- 阈值：`--loss-min-bnb` / `--loss-min-pct`（缺省 0 = 任何已平仓亏损都报）。
- 去重：`caseKey = loss-<exp8>-<token10>-<buyTradeId8>`；同代币新回合是新 Case。

## 3. 通知（立即）

`live-supervisor.cjs` 检出即自动：
1. 写 `<RUN_DIR>/supervisor/cases/<caseKey>.json`（含 `caseRef.sourceUrl`、`loss`、`round`、`tokenSummary`、`requiredFlow`、`lifecycle`）。
2. team-bus `sendMessage` 发 `loss_case_alert`（priority=high，消息 id 确定 `msg-<caseKey>-<target>` 防重复）给：
   - **`loop-case-analyst`**：主 owner，附闭环要求（case-inspect → 两项必答 → 因子能力评估 → 必须支付成本 vs 系统性 → 候选 → 推动 A/B → 最终方案）；
   - **`loop-lead`**：协调者，跟踪 Case 直到最终方案并向 Boss 汇报。
3. 追加 `supervisor/events.jsonl`，更新 `supervisor/latest.json` 与 `state.json`。

监督员 agent 在同一会话内还须用原生 `SendMessage` 通知两者，并把 case `lifecycle` 追加 `notified`。

## 4. Case 分析 Agent 的端到端闭环（loss_case_alert 必做）

`loop-case-analyst` 收到 `loss_case_alert`（或 Lead `task_assign`）后：
1. 182 只读跑 `case-inspect.cjs --exp <expId> --token <token>`（signals 含被拒信号门链/因子值、trades、前期 ticks、1m/5m K 线、流动性阶段、参与结构、信号前后 MFE/MAE）。
2. 必答两项问题：`participationAssessment`（是否应参与：代币性质/资金实力·拉盘意向 vs 作弊味道/冷热偏好/verdict/对照实验实际）与 `pricePointAssessment`（更便宜买点/更高卖点基于什么事前可算规则；`observedBetter` 仅参照）。
3. `factorCapabilityAssessments[]`：穷尽现有 FA 因子键/火帧值/现有臂 → 能复用/原子组合则复用；缺语义才 `new_factor_code` + 完整 `newFactorSpec`。
4. 区分**必须支付成本**（单票噪声/正常止损/滑点税/大盘同跌/正确拦截等 → `noChangeReasons[]`，不改）与**普遍/显著问题**（近窗 w0/w1 优先 + 全池同类样本重复 + 机制可解释 + 火帧可得 + 误伤反证）。
5. 系统性成立 → 产出候选（门控简单原则：原子单因子单阈值优先；禁多条件 OR 复合臂；一般立门）→ 向 Lead 发 `proposal_ready` 并把 `findings/case-analysis.json/.md` 落盘。
6. **闭环责任不止于报告**：Case 分析者须推动/配合走完 `skeptic pre_ab → ab-plan.cjs → executor 隔离分支实现+单测 → 五窗 A/B → post_ab`；收到 `rework_request`/`question` 及时补证修订；若 A/B 否决或确属必须支付成本，给出明确最终结论与证据（不落/替代方案），并把结论写清给 Lead。
7. 每阶段向 Lead 发 `status`/`proposal_ready`/`final_conclusion`，并让 supervisor 能更新 case `lifecycle`。

## 5. Lead 的协调与 Boss 汇报

- 收到 `loss_case_alert` 或 Case 分析 `proposal_ready` 后：复核必须支付成本判定/系统性证据/门控简单性 → 建提案（`source:'case_analysis'`, `track:'experiment_case_analysis'`, `subflow:'case_analysis'`, `caseRefs[]` 带 `origin:'live_supervision'`）→ 走完 skeptic pre_ab → `ab-plan.cjs` → executor 实现 → 五窗 A/B（完整性全 0）→ post_ab。
- 更新 `supervisor/cases/<caseKey>.json` 的 `status`/`lifecycle`（`proposalId`/`ab`/`finalSolution`/`bossDecision`）与 `lead/status.json`。
- **最终必须向 Boss 汇报**（`escalation` / `final_conclusion` 给 main/Boss + `report.md` / `boss-acceptance.md`）：损失票摘要、根因层级、系统性证据、候选与改动（门/阈值/文件）、skeptic 裁决、五窗 A/B 逐窗与近期结果、最终建议（落定/不落/必须支付成本），并明确列出待 Boss 决策项（上线实盘/落定不自动执行）。Boss 裁定后回写 `bossDecision` 并关闭 Case。

## 6. 红线

- 监督只读：不写库、不改策略/包/配置/台账/实验行、不操作实盘、不执行 git 写；最终落定/实盘上线由 Boss 决定。
- 不为单票偶然现象加门；必须支付成本不改并写理由；所有改进走 skeptic pre_ab + 五窗 A/B + post_ab + 完整性闸门。
- 重查询/深挖只在 182；不删有数据实验；不改历史 ticks；不编造损失票/告警。
