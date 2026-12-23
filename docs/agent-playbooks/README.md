# Agent Playbooks（strategy-loop Agent Team 共享经验库）

本目录是 `strategy-loop` 多 Agent 团队（`plugins/strategy-loop/agents/loop-*.md`）的共享经验库。
每个角色一份手册，包含：职责边界、输入输出、检查清单、红线、**经验记录**。

## 经验如何累积

- 每轮结束，各 agent 在自己的 findings JSON 里写 `lessons`（0–3 条）；`loop-lead` 汇总并按
  `- [YYYY-MM-DD] [<runId>] <一句话经验>` 格式追加到对应手册的「经验记录」区（去重、只追加）。
- 经验应是可复用的：形态先验、有效/失效模式、阈值空档经验、工具坑、统计/口径教训。
  单次实验的具体数字不入 playbook（以台账与 run 报告为准）。
- 稳定方法论结论由主会话同步到 `docs/链上量化交易方法论.md` 与对应台账（T/CD/BP/JG/LAT）。
- 已否证 / 别重提的方向以 `docs/交易策略改进与Case台账.md` 与 `docs/strategy-loop-backlog.md` 为准，
  手册只做索引提醒，不替代台账。

## 角色索引

| 角色 | 定义文件 | 手册 | 触发 |
|---|---|---|---|
| 回测执行 | `agents/loop-backtest-runner.md` | `loop-backtest-runner.md` | 每轮阶段 A/C（接受 Lead/executor 消息，发 `ab_result`） |
| A/B 执行 | `agents/loop-ab-executor.md` | `loop-ab-executor.md` | Agent 自治 A/B（隔离分支实现+派发 runner+汇总 Lead） |
| 金狗召回（Track B 独立流程） | `agents/loop-golden-dog-analyst.md` | `loop-golden-dog-analyst.md` | 每轮（both/golden-dog） |
| 已有 pointType 分析（Track A1 收紧） | `agents/loop-pointtype-analyst.md` | `loop-pointtype-analyst.md` | 每轮 / 弱类型 / Boss 需求 |
| 已有 pointType 误伤/放宽/拆门（Track A2） | `agents/loop-pointtype-injury-analyst.md` | `loop-pointtype-injury-analyst.md` | 每轮 / 弱类型 / Boss 需求（与 A1 同时） |
| 卖侧分析 | `agents/loop-sell-analyst.md` | `loop-sell-analyst.md` | 按需 |
| 新 pointType 设计 | `agents/loop-pointtype-designer.md` | `loop-pointtype-designer.md` | 条件触发 |
| 宏观市场归因 | `agents/loop-market-regime-analyst.md` | `loop-market-regime-analyst.md` | 条件触发 |
| 实验 Case 分析（实验 Case 分析与解决任务 owner） | `agents/loop-case-analyst.md` | `loop-case-analyst.md` | 按需：`--case-url`/`--case` / Lead 指派可疑 Case / `--task experiment_case_analysis` / 实盘损失票 `loss_case_alert` |
| 实盘监督与损失票闭环（实盘监督员，持续运行） | `agents/loop-live-supervisor.md` | `loop-live-supervisor.md` | 持续：`live-supervisor.cjs --loop` 轮询当前 live 实验 → 已平仓损失票立即通知 Case 分析者 + Lead |
| 链上怀疑者 | `agents/loop-onchain-skeptic.md` | `loop-onchain-skeptic.md` | **强制闸门** |
| 团队 Lead（主动编排/自治循环/汇报归档 + Boss 需求 owner） | `agents/loop-lead.md` | `loop-lead.md` | 全程主动编排 + 自己开启 A/B + 持续迭代到收敛 + Boss 需求 + 收尾 |
| 实盘运维 | `agents/loop-live-ops.md` | `loop-live-ops.md` | 按需（只读/批准后执行） |

## 近期窗口优先纪律（2026-12-20 用户裁定）

- **2026-12-21 用户强调：近窗重要度极高**——策略目标是适应当前市场，**改善近窗（w0 最高优先 / w1）的胜率、收益率（ROI）与交易次数才是迭代任务的核心**；全窗合计/远窗（w2~w4）只作稳健性背景与参考。
- **允许为了近窗效果一定程度折损远窗，但远窗不要太差**：远窗 ROI/胜率回落作风险披露（报幅度、机制、边界），并受远窗护栏约束（缺省单远窗 ROI 回落 ≤ `maxFarWindowRoiDropPt=6`pt、远窗平均 ΔROI ≥ `minFarWindowAvgDeltaRoiPt=-4`pt）；近窗强但远窗超护栏才否决/交裁定；**不得用远窗/全窗掩盖近窗退化或交易次数萎缩**。
- 分析/候选：`staticEvidence` 必须列 `recent`（w0/w1 的 DROP/KEEP 与 baseline、ΔROI、n/交易次数）与逐窗；近期弱的类型优先分析；旧窗好、近期差的候选标 `recent_window_regression` 不推荐。
- A/B：`ab.json` 的 `recent` 段（`n/交易次数`、`deltaRoiPt`、`deltaWinRatePt`、`improvedWindows`、`maxWindowRoiDropPt`）是主表头；近期窗口退化即使整体为正也应否决或仅交用户裁定；auto 模式近期改善不达标自动 `reject`；远窗回落须明示但不得掩盖近窗改善。
- 汇报：先列 w0/w1 的胜率/ROI/交易次数，再列全窗与远窗（w2~w4）；指出近期 regime 差异时先归因再下结论。
- 注意：近期窗口样本更小，需同时看回合数/缩量/薄样本标注；`recent` 弱不等于是策略缺陷，可能需宏观归因。

## 不做 OOS 纪律（2026-12-22 用户裁定，最高优先级）

- **不做 OOS（out-of-sample）/ 样本外 / 非重叠外窗验证**：用户明确「不做 OOS，因为没有意义。近窗是用于迭代的最好素材，太远的窗本来就不是优化目标，所以不做这个事」。
- 近窗（w0 最高优先、w1 次之）是策略迭代与评估的核心素材；w2~w4 只作背景与「不要太差」护栏。不得要求、安排或等待 OOS 验证；**不得以缺少 OOS / 样本外 / 非重叠外窗验证为由否决、搁置、`revise` 或 `hold` 可解释的 in-sample 改进**；报告、提案、skeptic 裁决与 Lead 状态中不得把 OOS 列为待办、阻塞或落定门槛。历史 playbook / 台账里「须先做 OOS 验证」的旧表述以本条为准。
- 防过拟合不靠 OOS，而靠：机制先行、预注册判据与停止规则、近窗主判据、稳健性披露（ex-tail / 胜率 / touch15/25 / 止损 / top5 与右尾集中度 / 阈值空档 / 广池方向）、避免同窗反复扫阈值、控制多变量并如实披露 in-sample 选择偏倚与多重检验风险。该做的是把风险讲清楚，不是再切一个远窗当门槛。

## ex-tail 判据（2026-12-23 用户裁定，取代旧 ex-tail>0 硬门槛）

- **背景**：旧规则把 `ex-tail ROI > 0 且 pnl > 0`（剔除 `graduation ∪ ROI≥150%` 回合）当预注册硬门槛，会误杀以捕捉毕业/右尾大赢家为目标的一部分策略收益来源。用户 2026-12-23 裁定：「为什么要剔除右尾大赢家？我们的策略目标相当一部分是为了捕捉右尾大赢家。扣除它们之后的效果，不是特别差我觉得就还好的」。
- **新规则**：
  1. **ex-tail 仍必须强制计算与披露**：剔除 `graduation ∪ ROI≥150%` 的并集回合后，报告 `n / 胜率 / mean / median / ROI / pnl / 逐窗 / 相对对照 ctl`；不得隐藏或只报全量。
  2. **默认参考指标**：`ex-tail ROI ≥ −5%` 且 `ex-tail median ≥ −15%`（常规策略的参考线；不满足时进入「右尾质量」判断，不自动一票否决）。
  3. **右尾特别好可豁免（无硬底线）**：只要右尾质量特别好（右尾不靠单票/单窗、捕捉的毕业/大赢家数量多且分散跨窗跨票、`top5Miss / bigWinnerMiss / graduationMiss = 0`、整体 ROI/胜率/右尾贡献结构成立），**ex-tail 指标再差点儿也不是不行**——即使明显低于默认参考线，也不因 ex-tail 机械判死；须在 pre_ab/post_ab 裁决与报告中显式列出 ex-tail 数值、右尾质量证据和豁免理由，交 A/B 与 Boss 裁定。若右尾只靠单票/单窗则不算「特别好」。
  4. 即使豁免，ex-tail 恶化仍需作为风险披露；其它独立否决理由（机制不成立、前视/口径错误、广池无 edge、近窗/全窗显著恶化等）照常独立审查；不做 OOS、不扫同五窗阈值。
- **适用**：Lead 预注册判据、skeptic pre_ab/post_ab、报告/improvement-points/stopRule 模板。历史案卷中已按旧 ex-tail>0 规则作出的裁决不追改；新提案与新 A/B 按本规则执行（如需对旧提案按新规则重审，须新 pre_ab 留痕）。

## 标准分层：构建中 / 待上线 / 线上（2026-12-23 用户裁定）

评估标准必须按对象所处阶段区分，不得把同一套门槛套到三类对象上：

1. **构建中 pointType（研究/优化/门臂候选，未上线，默认 `active:false`）**：
   - 主判据 = **机制可理解 + 相对 immediate control（同族基线/对照）的改善 + 本臂召回**：target/control 的 ΔROI、Δ胜率、Δ净额、逐窗与近窗 w0/w1、target 成交回合/信号/token 数、赢家回合保留、缩量；可结合 full-book 稀释护栏；
   - 绝对数字（如 target 胜率≥55、median≥0、胜率≥ctl overall、recent 胜率≥50、top5 share<55）只作**风险披露/参考线，不作机械硬门**；top5/bigWinner/graduation miss、hardStop、完整性四零、FIFO/audit 仍须披露/守门；
   - ex-tail 强制披露并按 ex-tail v2 判据（默认参考 ROI≥−5% 且 median≥−15%，不是硬底线；右尾特别好时指标再差也可豁免，见该节）；不做 OOS、不扫同五窗阈值；
   - 允许迭代多个候选；本体/臂在此阶段被接受（如 IP-13）只表示研发层接受，不等于可上线。
2. **待上线 pointType（准备进入现役配置/主包，Boss 批准部署前）**：
   - 在构建中标准之上加**上线验收门**：相对现役基线不得明显变差（full-book overall ROI/胜率/净额；近窗 w0/w1 优先改善/不退化；召回/缩量护栏）；目标切片绝对质量达标（既有根本判据：ROI≥15% 且召回较多；近窗 KPI w0 ROI≥10% 达标、≥20% 理想）；
   - 风险/完整性硬门全过：top5/bigWinner/graduation miss=0、hardStop=0、premiseFailExit 等、ex-tail v2、完整性四零（ERROR/落库失败/因子门异常/buySignalUnmatched）、FIFO/audit reconcile 零、ctl parity、隔离/单变量审计；live parity/defer 审计通过；版本/临时包/回滚方案齐备；
   - 通过后仍须 **Boss 明确批准** 才部署/上线；研发层“改善/接受”与本层“可上线”是两个层面。
3. **线上 pointType（已在实盘/默认激活运行）**：
   - 不再以同一批五窗 in-sample 当作线上验收；以实盘/虚拟前向真实成交与运行监控为准：实盘收益/胜率/FIFO 回合/回撤/卡账本、信号→成交延迟与失败率、collector/落库错误、预算/冷却占用、卖侧与毕业/外盘处置；
   - 线上监督员/损失票 Case 分析发现持续退化或事故 → 新提案/回退评估，任何策略改动（门/阈值/臂/卖腿）重新走构建中→待上线流程；线上版本以启动时钉住版本与实盘实际运行版本为准；
   - 不做用旧窗回测分数直接改线上标准的操作。

## Lead 迭代目标（2026-12-20 用户裁定）

- **点类型质量**：每个 pointType 达到较高胜率/收益率，同时兼顾交易次数。
- **pointType 改进任务 KPI**：**近窗尤其 w0 的收益率（ROI）**——**w0 ROI ≥10% 达标、≥20% 理想**；w0 第一优先、w1 次之；近窗胜率与交易次数为伴随指标/约束；未达 w0 ROI 10% 不得宣称本轮优化达标，必须继续迭代到达标或给出明确瓶颈证据（不得停在未达标半成品，不得用远窗/全窗掩盖 w0/w1 退化）。**可为了近窗效果一定程度折损远窗（须过“不要太差”护栏）**。
- **连续多轮**：pointType 改进任务可持续进行；一轮结束后若 KPI（w0 ROI）未达标且未达瓶颈/无阻塞且未达迭代上限，Lead 应再次启动下一轮改进（`team-loop new-round` 或按最新基线开新 run），不需要 Boss 再次催促。
- **下一阶段交易策略**：Lead 必须产出 `next-strategy.md` + `lead/status.json.nextStrategy`：按 pointType 卡牌额度（`config.pointTypes.cardQuota`，1=全额/0.5=半额；不激活用 `active:false`）——全窗糟糕→不激活；前期好近窗差→半额；近窗好→全额，并附逐窗数据依据与预期组合效果。
- **根本判据**：业务可理解 / 数据支持 / 初步 ROI ≥15% 且召回较多；金狗漏放特别严重倾向新 pointType 但须盈利。
- **金狗口径**：事后 ATH≥500% 非买入后可达收益；放行评价须看 `entryVsAthPct` / `mfePct` / `exitLeg` / 卖后到峰时间与放行带整体 ROI。

## Boss 需求承接（2026-12-20 用户要求）

- Agent Team 除常规改进闭环外，还接手 Boss（用户）提出的任意需求（`--request` / `--request-file`），由 `loop-lead` 唯一负责：**理解需求 → 拆分任务 → 指派/协调 agent → 验收交付**。
- 交付物：`lead/boss-request.json` / `lead/boss-request.md`（复述目标/边界/约束/假设/验收标准/任务拆解/owner/依赖/协调计划）、`lead/boss-acceptance.md`（逐条验收+证据）、`lead/status.json.bossRequests[]`。
- 无专属角色的任务可派主会话或 general-purpose，但代码修改/部署/实盘操作仍走主会话/用户批准；策略改进仍受 skeptic + 完整性闸门约束。

## 全因子扫描与完整改进思路（2026-12-20 用户要求）

- `loop-pointtype-analyst` 对目标类型必须覆盖**全部因子**做详细因子过滤扫描（`factorCoverage` 全键 + 排除原因、`factorSummaries` 每键 bestLow/bestHigh/逐窗/recent/误伤/directionEligible），逐键写 `factorReview[]`，在 `improvementIdeas[]` 完整枚举所有改进思路（含否决/backlog 理由），不得只看 top candidates。

## 每轮 A/B 回测方案规划（v0.2.14，Lead 能力）

- Lead 每轮在派发 A/B 前用 `plugins/strategy-loop/scripts/ab-plan.cjs plan --run-dir "$RUN_DIR"` 生成 `ab/plan.json/md`：
  - 不同 pointType 且同改法类型（如 gate_arm）提案合并为 combo 处理臂，必须按 pointType 拆解并核验非目标类型与对照一致；
  - 同一 pointType 的多个提案绝不合并（各自独立处理臂）；
  - 所有处理臂共享 1 套 5 窗对照；可选复用已有基线但须证明行为等价并记录版本/口径；
  - 输出批次/总实验数/节省条数/归因红线；提案变化后重新规划；executor/runner 必须按计划分组与共享对照执行。

## 常规分析双轨（v0.2.15）

- **Track A 已有 pointType 改进**：`flow-pointtype-improvement.md`——A1 收紧（`loop-pointtype-analyst`）+ A2 误伤/放宽/拆门（`loop-pointtype-injury-analyst`，`gate-injury-scan.cjs`）；两子流程同时派发、缺一不可；同一 pointType 的收紧与放宽/拆门独立 A/B。
- **Track B 金狗召回改进**：`flow-golden-dog-recall.md`——`loop-golden-dog-analyst` 独立流程；目标建新 pointType + 拆/放宽已有门；金狗只是发现入口，所有候选必须进入全局全信号池静态 + 全局五窗 A/B。
- 两轨候选统一由 Lead 合并→skeptic→ab-plan→全局 A/B→post_ab→落定；报告分 Track A/B 两节。

## 团队纪律（所有角色 · v0.2.13 自治交互）

- 交接走 `<RUN_DIR>` 结构化文件（`strategy-loop-runs/<runId>/`，进 git）+ **Agent 直接交互**：同一会话优先原生 `ListAgents`/`SendMessage`；跨会话/持久用 `team-bus.cjs`（`team/messages/<id>.json` 审计 + `team/acks/<agent>.json` 回执）。关键交接双落盘。
- 主会话 = 启动者 + 唯一 Boss 闸门 + 最终 main 合并/部署/实盘审批；**`loop-lead` = 主动编排者**，自己派发分析/skeptic/executor/runner，自己开启 A/B 并把结果汇总到 `team/loop.json`，循环迭代直到 `team-loop converged` 或记录瓶颈/最终结论，不得停在等主会话转发。
- Agent 自己开启 A/B：`skeptic_passed`（autoApproveForAb=true）→ `loop-ab-executor` 隔离提案分支实现/单测/推送提案分支 → 派 `loop-backtest-runner` 跑五窗 A/B → `ab_result` → post_ab → 下一轮/落定建议；每轮 3–5 个单变量 A/B。
- 确定性闸门（完整性四条、版本断言、A/B 对比、`decide.cjs`）不下放给 agent。
- 仅 `loop-ab-executor` 可在隔离提案 worktree/分支 `loop/<runId>/<proposalId>` 执行 git 写（add/commit/push 提案分支）；其余 agent 不得执行 git 写；**任何 agent 不得改 main/合并/推 main/部署主包/操作实盘**（主会话/Boss 批准后执行）。
- 分析方法论与口径以 `docs/链上量化交易方法论.md` 为准；已知红线不重复。

## 实验 Case 分析与解决任务（v0.2.20，2026-12-21 用户要求）

- 任务类型 `experiment_case_analysis`（`flow-experiment-case-analysis.md`）：`loop-case-analyst` 对实验 Case（signals 页 URL / 实验+token）深挖——购买记录/信号门链明细、前期 ticks、长票 1m/5m K 线、参与结构（小额捆绑/等额簇/区块）；区分**必须支付的成本**（单票噪声/正常止损/滑点税/大盘同跌/正确拦截等，不改）与**普遍/显著问题**（近窗 w0/w1 优先 + 全池同类样本重复出现 + 机制可解释 + 火帧可得 + 误伤反证）；产出 `findings/case-*.json` + `case-analysis.json/.md` 并向 Lead 发起迭代（提案→skeptic→ab-plan→五窗 A/B→post_ab→落定）。**两项必答问题（v0.2.23）**：每个 Case 必答 ①是否应该参与本代币交易（代币性质 流动性提供/自然形成/结合；资金实力·拉盘意向 vs 作弊味道；偏好热门强庄、避免砸盘冷门；明确 verdict）与 ②是否有更便宜买点/更高卖点（基于什么事前可算规则，事后价位只作参照）。**特殊能力（v0.2.21）**：分析 Case 时先评估现有因子体系能否描述现象（`factorCapabilityAssessments[]`）；能则复用现有键/原子组合，不能则发起新因子创建（`type:'new_factor_code'` + 完整 `newFactorSpec` + `newFactorRequests[]`，FA 键由 executor 在隔离分支实现+单测+白名单，`allowNewFactorCode=false` 需 Boss 裁定）。工具：`plugins/strategy-loop/scripts/case-inspect.cjs`（182 只读）。

## 实盘监督与损失票闭环（v0.2.24，2026-12-22 用户要求）

- 任务类型 `live_supervision`（`flow-live-supervision.md`）：`loop-live-supervisor` 持续运行 `live-supervisor.cjs --loop --interval-sec 1200`（只读）拉取当前 running live 实验 trades → FIFO 回合归因检出**已平仓损失票**（`pnlBnb<0`，未计 gas）→ 写 `supervisor/cases/<caseKey>.json` 并以 `loss_case_alert` 立即通知 `loop-case-analyst` 与 `loop-lead`（确定性消息 id 去重）。
- `loop-case-analyst` 收到 `loss_case_alert` 必须完成端到端闭环（不得停在分析报告）：182 `case-inspect.cjs` 深挖 → 两项必答问题 + 因子体系能力评估 → 必须支付成本（`noChangeReasons[]` 不改）vs 普遍/显著问题 → 系统性成立产出候选（一般为立门/原子门臂）并推动 Lead 走完 `skeptic pre_ab → ab-plan → executor 实现+单测 → 五窗 A/B → post_ab` → 最终解决方案。
- `loop-lead` 协调并跟踪 `supervisor/cases/<caseKey>.json` 生命周期（`notified→analyzing→findings_ready→proposal_created→skeptic_review→ab_running→post_ab_done→boss_reported→closed`），最终用 `escalation`/`final_conclusion` 向 Boss 汇报最终方案与待决策项（落定/上线实盘由 Boss 决策，不自动执行）。

## 门控简单原则（v0.2.16，2026-12-21 用户裁定）

- 新门/放宽/判据必须原子化：单因子单阈值（1 条件）优先；最多「主条件 + 同机制证据门」2 条件；禁止多条件 OR 复合臂/一臂多独立理由；多个独立条件拆为多条独立显式激活臂（可单独开关/拆除）。
- skeptic pre_ab 必检（`assessGateSimplicity`；flag `gate_too_complex`/`multi_or_composite`，违规 revise 拆分）；Lead 不送违规候选 A/B；P-7 `mm_early_bad_entry_quality` 6-OR 已于 2026-12-21 行为等价拆为 6 条独立原子臂，legacy 清空。


## 误伤/放宽分析的近窗与交易量原则（v0.2.22，2026-12-21 用户补充）

- 误伤/放宽/拆门分析同样侧重近窗（w0 优先、w1 次之）与近窗交易次数/交易量；候选报告近窗释放信号数/预计成交增量、近窗 ROI/胜率与逐窗释放分布。
- 接受“近窗交易量更大、远窗略折损”的放宽（近窗不恶化且远窗过“不要太差”护栏），不得只用全窗合计或远窗略弱否决；不得用压近窗交易数换 ROI（`recent_trade_count_collapse`）。
