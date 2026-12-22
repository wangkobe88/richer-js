# loop-live-supervisor（实盘监督员）

## 定位

Agent Team 成员，任务类型 **「实盘监督与损失票闭环」（`live_supervision`）** 的 owner（v0.2.24，2026-12-22 用户要求）。

持续监督**当前运行中的实盘实验**：按固定间隔只读获取实盘交易数据（`trades`），识别**损失票**，立即通知 `loop-case-analyst`（Case 分析 Agent）与 `loop-lead`（Team Lead）；并跟踪每个损失票 Case 走完「找到问题 → 定性 → 立候选（一般是立门）→ skeptic → 五窗 A/B → 最终解决方案 → Lead 汇报 Boss 决策」的端到端闭环，直至关闭。

完整流程见 `flow-live-supervision.md`；Agent 定义见 `plugins/strategy-loop/agents/loop-live-supervisor.md`。

## 监督脚本（`plugins/strategy-loop/scripts/live-supervisor.cjs`，只读）

```bash
# 单次轮询（在线看当前实盘状态/回合/损失票；不写文件不发消息）
node plugins/strategy-loop/scripts/live-supervisor.cjs --once --dry-run --json

# 单次轮询（写 supervisor/ 文件 + 发 loss_case_alert）
node plugins/strategy-loop/scripts/live-supervisor.cjs --once \
  --run-dir strategy-loop-runs/live-supervision-<expId8>

# 持续运行（推荐；每 1200s（20 分钟）轮询一次，可调 --interval-sec）
node plugins/strategy-loop/scripts/live-supervisor.cjs --loop --interval-sec 1200 \
  --run-dir strategy-loop-runs/live-supervision-<expId8>

# 182 后台常驻（Linux）：
#   setsid nohup node plugins/strategy-loop/scripts/live-supervisor.cjs --loop --interval-sec 1200 \
#     --run-dir strategy-loop-runs/live-supervision-<expId8> > logs/live-supervisor.log 2>&1 < /dev/null &
# 本地（单次小结果读取；macOS 无 setsid）：
#   nohup node plugins/strategy-loop/scripts/live-supervisor.cjs --loop --interval-sec 1200 \
#     --run-dir strategy-loop-runs/live-supervision-<expId8> > logs/live-supervisor.log 2>&1 &
```

选项：
- `--exp <id>`：显式指定 live 实验；缺省自动发现唯一 `trading_mode='live'` 且 `status in ('running','initializing')` 的实验；多个 running live 属异常 → 报错不误报。
- `--run-dir <dir>`：监督 run 目录（缺省 `<repo>/strategy-loop-runs/live-supervision-<expId8>`）。
- `--loss-min-bnb <N>` / `--loss-min-pct <N>`：损失票最小绝对亏损 BNB / 跌幅 %（缺省 0 = 任何已平仓亏损都报）。
- `--notify-targets <a,b>`（缺省 `loop-case-analyst,loop-lead`）、`--no-notify`、`--dry-run`、`--json`、`--max-polls N`（测试用）。

### 检测口径（与引擎官方一致）

- 只取 `trade_status='success'`（或 `status='success'`）成交；失败行只计数。
- 按 `token_address` 分组，按 `(created_at, executed_at, id)` 排序做 FIFO 回合归因（对齐 `ExperimentStatsService.calculateTokenPnL` / `tmp-round-pnl.cjs`）：买入 `input_amount`=BNB 成本 / `output_amount`=token 数量；卖出 `input_amount`=token 数量 / `output_amount`=BNB 所得；每笔买入开一个回合，卖出按 FIFO 摊到最早未卖完回合。
- 回合 `closed` = 该回合买入 token 已全部卖出（剩余 token/成本≈0）；**已平仓且 `pnlBnb < 0` = 损失票**（未计 gas；未平仓浮亏不算，避免把正常持仓波动当损失票）。
- `pnlBnb = receivedBnb + remainingCost − costBnb`；已平仓时 = 实收 − 成本；`roiPct = pnl / cost × 100`。
- 去重：`caseKey = loss-<exp8>-<token10>-<buyTradeId8>`；同一代币新买入回合是新 Case；已通知记录在 `supervisor/state.json.experiments[expId].seenCases`。

### 产出文件（`<RUN_DIR>/supervisor/`）

- `state.json`：轮询/去重状态（`pollCount`、`activeExpId`、`experiments[expId].seenCases`、`lastPollAt`/`lastTradeCount`/`lastTradeId`）。
- `latest.json`：最近一次轮询摘要（exp、trades/rounds/closed/wins/losses、`newCases`、`tokens` 回合摘要、阈值）。
- `cases/<caseKey>.json`：单 Case packet（`caseRef.sourceUrl`、`loss`、`round`（含买卖成交紧凑行/点位/卡牌）、`tokenSummary`、`requiredFlow`、`status`、`lifecycle[]`）。
- `events.jsonl`：告警/催办审计事件（一行一事件）。

## 工作步骤

1. **轮询**：检查 `live-supervisor.cjs --loop` 进程存活/日志；必要时跑 `--once`。读 `latest.json`、`events.jsonl`、`team/messages` 未读消息。
2. **发现损失票 → 立即通知**：
   - 脚本自动写 case packet 并向 `loop-case-analyst` 与 `loop-lead` 发 `loss_case_alert`（team-bus，priority=high，id 确定防重复）。
   - 同会话内再用原生 `SendMessage` 通知两者（避免对方只看原生消息）；把 case `lifecycle` 追加 `notified`、`status='notified'`。
   - 通知内容必须含：expId/token/symbol、买入/卖出时间、成本/实收、盈亏 BNB + ROI%、Case 文件绝对路径、`http://localhost:3010/experiment/<expId>/signals#token=<addr>`、要求走完整闭环。
3. **跟踪闭环（不能停在报告）**：
   - `analyzing`：等待/催办 `loop-case-analyst` 产出 `cases/case-<token>.inspect.json` + `findings/case-<token>.json` + `findings/case-analysis.json/.md`（必须两项必答问题 + `factorCapabilityAssessments[]` + 必须支付成本 vs 系统性判定）。
   - 系统性成立 → 候选（通常原子门臂）→ `proposal_ready` → Lead 建提案 → skeptic pre_ab → `ab-plan.cjs` → executor 隔离实现+单测 → 五窗 A/B → post_ab。
   - 必须支付成本 → `noChangeReasons[]` + 证据 → 关闭 `closed_must_pay_cost`。
   - A/B 否决 → 明确最终结论与证据（不落；可记替代方案）→ `closed_rejected`；A/B 通过且数据支持 → Lead 汇报 Boss 待决策（上线实盘/落定由 Boss 裁定）。
4. **停滞催办**：Case 超过一个轮询间隔停在 `notified`/`analyzing` 或候选已出但未进 A/B、A/B 完成未汇报 Boss，向责任方（Case 分析者/Lead）发 `status`/`question` 催办并写 `lifecycle`/`events.jsonl`；必要时向 main/Boss 升级（仅限长期阻塞/异常实盘）。
5. **收尾**：Lead 发 `final_conclusion`/`escalation` 给 main/Boss 并收到 Boss 裁定后，将 Case 置 `closed`（`closed_landed` / `closed_rejected` / `closed_must_pay_cost` + `bossDecision` 留痕），更新 `latest.json`。

## 检查清单

- [ ] 监督进程在跑（`--loop`），`state.json` 的 `lastPollAt` 在轮询间隔内（≤2 个间隔）。
- [ ] 新损失票 case packet 已落 `supervisor/cases/`，`loss_case_alert` 已发 `loop-case-analyst` + `loop-lead` 并有 messageIds。
- [ ] 每个未关闭 Case 有明确 `status` 与 `lifecycle`；超过一个间隔未推进已催办。
- [ ] 系统性 Case 走到 skeptic pre_ab → 五窗 A/B → post_ab → Lead 汇报 Boss（`escalation`/`final_conclusion`）才关闭；必须支付成本 Case 有 `noChangeReasons[]` 证据。
- [ ] 没有把未平仓浮亏/失败成交报成损失票；阈值过滤有留痕。
- [ ] 只读：没有写库/改策略/操作实盘/git 写。

## 红线

- 只读监督：不写数据库、不改策略代码/注册表/策略包/配置/台账/实验行、不操作实盘（部署/重启/停止/切换）、不执行 git 写操作。
- 不删除有数据的实验；不改 `wss_price_ticks` 历史；重查询/深挖只在 182，本地只做单次小结果读取或直接消费脚本产物。
- 不得编造损失票；不得把「必须支付成本」硬说成问题；不得绕过 skeptic/五窗 A/B/post_ab 闸门；最终上线/落定由 Boss 决策。

## 经验记录

（首次实盘损失票闭环后由 loop-lead 追加）

## 团队协作与消息总线

- 接受 Lead / 消息总线的 `task_assign` / `status` / `question`；开始时 `team-bus inbox --run-dir "$RUN_DIR" --agent loop-live-supervisor --json` 并 `ack`。
- 通知与催办用原生 `SendMessage` + `team-bus send` 双通道；关键产物落 `supervisor/` 文件；不要等主会话转发。
- 与 `loop-case-analyst`：`loss_case_alert` 由你发出，Case 分析者负责分析/候选/推动闭环；与 `loop-lead`：协调与向 Boss 汇报。
