# Agent Team 交接契约（strategy-loop 2.0 · v0.2.13 自治交互版）

主会话 = 启动者 + 用户/Boss 闸门 + 最终 main 合并/部署/实盘审批执行者；**`loop-lead` = 团队主动编排者**。各 subagent 通过 `RUN_DIR`（`strategy-loop-runs/<runId>/`，项目目录下进 git，保存每次迭代中间数据与最终报告）的结构化文件交接，并可**直接交互**（v0.2.13 新增，2026-12-20 用户要求）：
- **原生 Agent Team 消息**：同会话中优先用 `ListAgents` 发现队友、`SendMessage({to, message, summary})` 互发（可发给 `main`、队友名或 agentId）；消息直接进入对方上下文。
- **文件消息总线（持久/审计/跨会话）**：`node plugins/strategy-loop/scripts/team-bus.cjs ...`，消息原子落 `team/messages/<msgId>.json`，已读回执 `team/acks/<agent>.json`；详见下方「Agent 间交互协议」。关键交接**同时**写消息总线和输出文件，保证可追溯。
- 主会话/Lead 在 brief 里传：`RUN_DIR`（绝对路径）、`runId`、角色任务、输入文件路径；agent 只写自己契约规定的输出文件/消息，不得超出写范围（`live-ops` 获批执行例外见下）。
- **git 写权限（v0.2.13 调整）**：除 `loop-ab-executor` 外，所有 agent 不得执行 git 写操作（add/commit/checkout/branch/merge/push）。**`loop-ab-executor` 仅被允许在其隔离提案 worktree/分支 `loop/<runId>/<proposalId>` 执行 add/commit/push 提案分支（`branchPushedForExperiment:true`），严禁改 main、合并 main、推 main、部署主包、操作实盘**；最终合并/部署/实盘仍由主会话在 Boss 批准后执行。

## Agent 间交互协议（v0.2.13，2026-12-20 用户要求）

**消息类型**：`task_assign | status | proposal_ready | proposal_update | review_request | review_result | ab_request | ab_result | implement_request | implement_result | rework_request | question | answer | blocker | escalation | decision | final_conclusion | converge | note | loss_case_alert`（`loss_case_alert`=实盘监督员发出的损失票告警，v0.2.24）。
**消息信封**：`{schemaVersion:1, id, runId, createdAt, from, to, type, priority, subject, body, payload, threadId, replyTo}`；`to` 可为 agent 名或 `all`。
**目录**：`<RUN_DIR>/team/messages/<msgId>.json`（一条一文件原子写）、`<RUN_DIR>/team/acks/<agent>.json`（已读回执）、`<RUN_DIR>/team/loop.json`（Lead 迭代状态）、`<RUN_DIR>/team/ab-request-<proposalId>.json`。

```bash
BUS="node plugins/strategy-loop/scripts/team-bus.cjs"
$BUS init --run-dir "$RUN_DIR"
$BUS send --run-dir "$RUN_DIR" --from loop-lead --to loop-pointtype-analyst --type task_assign \
  --subject "分析 mm_early_confirm" --body "..." --payload-file /path/task.json
$BUS inbox --run-dir "$RUN_DIR" --agent loop-pointtype-analyst --json
$BUS ack --run-dir "$RUN_DIR" --agent loop-pointtype-analyst --msg-id <id>
$BUS wait --run-dir "$RUN_DIR" --agent loop-lead --timeout-sec 300 --json   # 0=有消息, 2=超时
$BUS thread --run-dir "$RUN_DIR" --thread <threadId>
$BUS status --run-dir "$RUN_DIR"
```

**交互约定**：
1. 每个 agent 开始时 `inbox` 取未读任务并 `ack`；完成时向 `loop-lead`（或请求方）发结果消息（分析→`proposal_ready`/`review_result`/`status`；skeptic→`review_result`；runner→`ab_result`；executor→`implement_result`/`ab_result`/`rework_result`；阻塞→`blocker`/`escalation`；Lead→`task_assign`/`review_request`/`implement_request`/`ab_request`/`rework_request`/`decision`/`final_conclusion`）。**同名关键交接必须同时落契约输出文件**（`findings/*.json` / `skeptic/*.json` / `ab/*.json` / `proposals/*.json` / `ab-run.json`）。
2. 需要回复时带 `--reply-to <msgId>`（自动继承 `threadId`）或 `--type answer/status`；等待方用原生 `SendMessage` 或 `wait` 阻塞，不要忙轮询。
3. `loop-lead` 每轮醒来执行 `node plugins/strategy-loop/scripts/team-loop.cjs tick --run-dir "$RUN_DIR"`，按 `nextActions[]` 发消息/派发；当 `converged=true` 或收到 Boss 决策后 `set-final` 并写最终报告；`new-round` 进入下一轮；`set-bottleneck` 记录瓶颈证据。
4. 同一个 182 上 A/B 跑批必须串行/合并（见 runbook 阶段 C）；Lead 负责排队，避免多个 executor 同时起跑冲突。

## 自治 A/B 循环契约（`team.autonomousLoop`，v0.2.13）

- **起点**：Lead 收到/生成 `proposals/<id>.json`（`proposed`）→ 发 `review_request` 给 `loop-onchain-skeptic` → 收 `review_result` 后用 `proposal-store.cjs set-skeptic --stage pre_ab` 落状态。
- **pre_ab `approve_for_ab`**（`skeptic_passed`）：配置 `autoApproveForAb=true`（用户裁定：A/B 是验证必经之路；最终上线由 Boss 决定）→ Lead 自动 `transition --to user_approved`，发 `implement_request` 给 `loop-ab-executor`。
- **实现与 A/B**：`loop-ab-executor` 建隔离 worktree/分支 `loop/<runId>/<proposalId>`，实现+单测+commit+推提案分支，`transition --to implemented`（带 package），发 `ab_request` 给 `loop-backtest-runner`（或 `Agent` 派发）；runner 按 runbook 阶段 C 跑五窗，写 `ab-run.json` / `ab/<proposalId>.json`，发 `ab_result` 给 Lead/executor。
- **汇总与终审**：executor/Lead `transition --to ab_done`（patch `{ab}`），发 `review_request` 给 skeptic（post_ab）→ `skeptic/<id>-post.json` → Lead `set-skeptic --stage post_ab`；`approve_land` → Lead 按模式落定或发 `escalation` 给 main/Boss（最终上线实盘由 Boss 决策）；`revise` → 发 `rework_request` 给 executor/分析角色，按 `requiredChanges` 修正后重跑 A/B（post_ab revise 时 Lead/executor 先用 `proposal-store transition --to user_approved --patch '{"package":<新package>,"ab":null,"skepticPostAb":null}'` 重开 A/B，再走 implement→ab_done→post_ab；`ab_done→user_approved` 为 v0.2.13 新增返工转移）；`reject` → 记录否决关闭。
- **连续迭代**：Lead 每完成一轮用 `team-loop.cjs new-round --note` + 根据 `analysis`/backlog/weak 类型开启下一轮分析→提案→A/B；每轮选 3–5 个最合理提案（`run.abRoundsPerRun`）；直到 `team-loop.cjs converged`（全提案终态 / `set-bottleneck` 记录瓶颈证据 / 达 `maxIterationsPerRun` / `set-final` 最终结论）或发 `escalation` 等 Boss 决策。Lead 必须把最终结论发 `final_conclusion` 给 main/Boss 并写 `<RUN_DIR>/report.md`。
- **状态与通知**：`team/loop.json` 为机器可读账本；`lead/status.json` / `lead/brief.md` 持续更新并向 main 汇报（每阶段）；`loop-lead` 不得以「等主会话」为由停在半截。

## 每轮 A/B 回测方案规划（`ab-plan.cjs`，v0.2.14）

- 责任：`loop-lead` 每轮在派发 `loop-ab-executor` 前运行 `node plugins/strategy-loop/scripts/ab-plan.cjs plan --run-dir "$RUN_DIR" [--proposals ...] [--base-commit <sha>]`，生成 `ab/plan.json` 与 `ab/plan.md`；`--reuse-baseline --baseline-ids ...` 可选（须证明行为等价并留痕）。
- 分组规则：① 不同 `targetType`（pointType 互斥）且默认同 `type`（gate_arm/criterion_change/sell_leg_config 等）的提案可合并为一个 `combo` 处理臂；② 同一 `targetType` 的提案绝不同组；③ `targetType` 缺失/all/global 强制独立；④ 所有处理臂共享同一控制臂 `ctl`（同提交 base-arms 未激活；复用旧基线时 `control.reuseBaseline=true`、实验数 0 并记录版本口径）；⑤ `--merge-mixed` 可放开不同改法类型跨类型合并（仍禁止同类型）。
- 输出字段：`{schemaVersion, kind:'strategy-loop-ab-plan', runId, anchor, windows:{count,keys}, control, groups:[{groupId,kind,proposalIds,targetTypes,changeTypes,attribution,conflictCheck,proposals}], batches:[{batch,purpose,groupId,proposalIds,targetTypes,experiments,treatmentCommit,description}], totals:{proposals,treatmentGroups,controlExperiments,treatmentExperiments,totalExperiments,perProposalBaselineExperiments,savedExperiments}, excludedProposals, redlines, notes}`。
- 组合臂归因：`attribution.mode='perPointType'`；A/B 结果必须给出拆分表（各类型 n/胜率/ROI/净额 vs 共享对照），并核验非目标类型与对照一致（防资金池/持仓耦合）；若某类型反向，按类型剥离并单独复验。
- `loop-lead` 把 `ab/plan.json` 路径写入 `implement_request`/`ab_request` payload；`loop-ab-executor` 按 `groups[]` 建处理分支（combo 组所有提案 package 指向同一 branch/commit）、按 `control` 建共享对照；`loop-backtest-runner` 按批次跑批并在 `ab/<groupId or proposalId>.json` 中保留 per-type 拆解。提案集合变化后重新 `ab-plan plan` 并留痕。

## 常规分析双轨契约（v0.2.15，2026-12-21 用户裁定）

常规分析拆为两条独立流程（配置 `team.tracks`），由 Lead 并行派发，候选统一汇入全局数据改进环节：

### Track A · 已有 pointType 改进（`flow-pointtype-improvement.md`）
- **A1 收紧**：`loop-pointtype-analyst` → `findings/pointtype-<type>.json`（原有全因子扫描/收紧候选；`track:'existing_pointtype_improvement'`、`subflow:'tighten'`、`direction:'tighten'|'add_gate_arm'|'criterion_tighten'`）。
- **A2 误伤/放宽/拆门**：`loop-pointtype-injury-analyst` →
  1. 跑 `node plugins/strategy-loop/scripts/gate-injury-scan.cjs --audit-dir "$RUN_DIR/audit" --out "$RUN_DIR/findings/gate-injury.json" --max-examples 50`（纯读 audit，输出 `findings/gate-injury.json` + `.md`：按 pointType×门臂的 blockedSignals/sole/multi/唯一票/逐窗/ret300/max600/误伤嫌疑分/高误伤样例；`injurySuspectScore` 仅排序线索）；
  2. 写 `findings/pointtype-injury-<type>.json`：`auditCoverage`（已激活门臂数/已审门臂数/触发因子数/已审因子数/缺口）、`gateInjuryReview[]`（**每个已激活门臂与触发因子子句都要有一条 verdict**：`keep|loosen_threshold|remove_gate|exempt_branch|needs_evidence` + sole/multi/逐窗/反事实/理由）、`loosenCandidates[]`、`removalCandidates[]`、`improvementIdeas[]`、`candidates[]`（`track:'existing_pointtype_injury_relax'`、`subflow:'injury_relax'`、`direction:'relax'|'remove_gate'|'exempt'`）。
- Lead 对 weakPointTypes/被点名类型**同时派发 A1+A2**；缺 A2 或门/因子未全覆盖视为产物不完整，退回补全。
- A1 收紧与 A2 放宽/拆门若指向同一 pointType，**不得合并到同一处理臂**，分别独立 A/B 并列报告。

### Track B · 金狗召回改进（独立流程 `flow-golden-dog-recall.md`）
- Owner `loop-golden-dog-analyst`；目标=**建立新 pointType** + **拆掉/放宽已有 pointType 的门**。
- 必交：`findings/golden-dog.json`（原分桶/逐只原因/blockingArmAssessments/newShapes） + `findings/golden-dog-recall-proposals.json`（`recallProposals[]`：`category:'new_point_type'`（含 designCard 种子/形态/代表票/五门槛逐项）与 `category:'existing_gate_remove_or_relax'`（arm、sole/primary/multi、全信号池放行带整体/ex-top/逐窗/top5-big/loser 反证、建议 `direction:'relax'|'remove_gate'|'exempt'`）；`track:'golden_dog_recall'`） + `review/golden-dog-recall-shapes.md`（能召回 vs 不能召回形态结论）+ `review/shape-viability-evidence.md`（逐形态不立项证据）。
- **全局数据收口红线**：金狗只是正样本发现入口；所有 Track B 候选必须以全局全信号池胜率/收益率为目标进入 skeptic pre_ab → `ab-plan` → 全局五窗 A/B → post_ab → 落定；不得只凭金狗子集放行、不得停在金狗报告/backlog。

#### 门控简单原则契约（v0.2.16，2026-12-21 用户裁定）
- 新门/放宽/判据候选必须为**原子单因子单阈值**（1 条件）或最多「主条件 + 同一机制证据门」2 条件；**禁止多条件 OR 复合臂**与一条臂塞多个独立理由。
- 多个独立有效条件 → 拆成多条独立显式激活臂（可单独开关/拆除）；每条臂必须能一句话说明机制；拆门/调阈值一次只动一个原子臂。
- `proposal.change.conditionShape`: `atomic | evidence_gated | composite_legacy`；`proposal.change.conditionCount`（1/2/…）。新提案不得为 `composite_legacy`（P-7 已拆为 6 条独立原子臂，现行 legacy 名单为空）。
- 评估函数：`proposal-store.cjs` 导出 `assessGateSimplicity(proposal, cfg)`（纯函数）；>2 条件或多 OR → violation；2 条件 AND → warning 需证同机制/证据门；legacy 名单豁免为 `legacy_composite` 提示。
- skeptic pre_ab 必检并 flag `gate_too_complex` / `multi_or_composite`；违规 `revise` 要求拆原子臂（不因样本薄/未置换否决）。Lead 不得把违规复合臂送入 `ab-plan`/A/B；pointType 两子流程与金狗召回候选均受此约束。

## 提案新增字段（`proposal-schema.md`）
- `track`: `existing_pointtype_improvement | existing_pointtype_injury_relax | golden_dog_recall | experiment_case_analysis | sell_side | defect | other`（或与 source 组合）
- `subflow`: `tighten | injury_relax | new_point_type | gate_remove_or_relax | case_analysis | null`
- `direction`: `tighten | add_gate_arm | criterion_tighten | relax | remove_gate | exempt | new_point_type | new_factor`
- 实验 Case 候选额外字段：`source:'case_analysis'`、`track:'experiment_case_analysis'`、`subflow:'case_analysis'`、`problemClass`、`caseRefs[]`（expId+token+sourceUrl）、`prevalenceEvidence`（同类样本/占比/近窗窗口）、`mustPayCostAssessment`、`factorCapabilityAssessments[]`；`type:'new_factor_code'` 时必填 `direction:'new_factor'` 与 `newFactorSpec`（全部必填字段见上「新因子创建发起契约」）。
- `proposalId` 等其余形状不变；Lead 合并时一并带入 `improvement-points`。

## 通用 finding 外壳

除 `skeptic/*.json` 与 `live-ops/*.json` 外，各分析/执行 agent 的输出均为：

```json
{
  "schemaVersion": 1,
  "agent": "loop-pointtype-analyst",
  "runId": "<runId>",
  "generatedAt": "<ISO>",
  "status": "ok | partial | failed",
  "inputs": ["<本次读取的文件/实验 id 列表>"],
  "summary": "<一段中文结论摘要（先机制后数据）>",
  "candidates": [],
  "notes": [],
  "lessons": ["<0~3 条可复用经验，供 loop-lead 追加到 docs/agent-playbooks/>"]
}
```

`candidates[]` 每项形状与 `proposal-schema.md` 的提案 JSON 对齐：至少含
`id / source / type / title / targetType / mechanism / change / staticEvidence`（尚未确定 `id`
可用 `proposalId` 占位，主会话统一分配 `P-<YYYYMMDD>-<n>`）。

## 各 agent 输出文件

| agent | 输出文件 | 顶层关键字段 |
|---|---|---|
| `loop-backtest-runner` | `baseline-run.json`（阶段 A）/ `ab-run.json`（阶段 C）/ `ab/<proposalId>.json` | `mode:'baseline'\|'ab'`、`proposalId`、`commit`、`versions:{pointType,factorPrebuy,sellPointType,packName,packVersion}`、`experiments:{w0..w4}`、`control`/`treatment`（ab）、`integrity:[{windowKey,expId,errorCount,writeFailCount,gateExceptionCount,buySignalUnmatched,bannerOk,statsWritten}]`、`status`、`failure`；完成后发 `ab_result` 消息 |
| `loop-ab-executor` | 提案分支 package + `ab/<proposalId>.json` + `team/messages` 消息 | `proposalId`、`package`（branch/commit/files/unitTests/notPushed:true + `branchPushedForExperiment:true`）、`ab`（overall/recent/windows/integrity）、`implement_result` / `ab_result` / `rework_result` / `blocker` 消息 |
| `loop-golden-dog-analyst` | `findings/golden-dog.json` + `findings/golden-dog-recall-proposals.json` + `golden-dog-deep-dive.md` + `review/golden-dog-recall-shapes.md` + `review/shape-viability-evidence.md` + `golden-block-<wkey>.json` / `golden-shapes-<wkey>.json` | `bCases[]`、`cCases[]`、`d4Cases[]`、`misInjuries[]`、**`goldenDogBlockDetails[]`**（逐只金狗逐信号：primaryGate/primaryArm/blockedGates{arm,label,value,sole}/因子条件与阈值）、**`blockingArmAssessments[]`**（逐臂 verdict keep\|exempt_candidate\|remove_candidate\|needs_evidence + 依据 + 豁免条件 + 是否需 A/B）、**`shapeProfiles[]`**（前 60s + 1m/5m K 线 + 形态）、**`newShapes[]`**（形态描述/代表票/买点前特征/立项判断）、`candidateShapes[]`、`windows` |
| `loop-pointtype-analyst` | `findings/pointtype-<type>.json` | `type`、`health`、`lossAnatomy`、**`factorScanCoverage`、`factorReview[]`（全扫描键逐键审计）、`excludedFactors[]`、`improvementIdeas[]`（完整改进思路）**、`candidates[]` |
| `loop-pointtype-injury-analyst` | `findings/gate-injury.json`+`.md`（脚本）+ `findings/pointtype-injury-<type>.json` | `auditCoverage`（已激活门臂/触发因子/已审/缺口）、`gateInjuryReview[]`（逐门逐因子：arm/factor、blockedSignals、sole/multi、windows、ret300/max600、verdict keep\|loosen_threshold\|remove_gate\|exempt_branch\|needs_evidence、reason、thresholdOptions）、`loosenCandidates[]`、`removalCandidates[]`、`improvementIdeas[]`、`candidates[]`（`track:'existing_pointtype_injury_relax'`、`direction`） |
| `loop-sell-analyst` | `findings/sell.json` | `overall`、`byType[]`、`byLeg[]`、`topSellFly[]`、`topSellMistake[]`、`candidates[]` |
| `loop-pointtype-designer` | `findings/new-pointtype-<name>.json` | `designCard`（方法论 3.2.1 十项）、`candidates[]`、`validationPlan` |
| `loop-market-regime-analyst` | `findings/market-regime.json` | `windowAttribution[]`、`comparabilityWarnings[]`、`advisorNotes[]`（**不产 candidates**） |
| `loop-onchain-skeptic` | `skeptic/<proposalId>.json` | 见下「skeptic 裁决」 |
| `loop-lead`（团队 Lead） | `lead/status.json`、`lead/brief.md`、**`lead/boss-request.json`、`lead/boss-request.md`、`lead/boss-acceptance.md`**、`report.md`、`improvement-points.md`、`next-strategy.md` | 进展监控/唤醒/协调（`currentStage`、`completed`、`missing`、`blockers`、`nextDispatches[{agent,priority,reason,inputs,outputs}]`、`goalMetrics{w0RoiPct,w0TargetPct:10,w0IdealPct:20,recent,byPointType,bottleneck{reached,evidence}}`、`nextStrategy{active,cardQuota,perType,projected}`、`decisionsNeeded`、`bossSummary`）；按主 `SKILL.md` 第 8 节产出报告与下一阶段策略；另产出 `proposals/<proposalId>.md` 提案卡与 `docs/strategy-loop-backlog.md` 增量 |
| `loop-case-analyst` | `cases/case-<token>.inspect.json`、`findings/case-<token>.json`、`findings/case-analysis.json`、`findings/case-analysis.md` | `taskType:'experiment_case_analysis'`、`cases[]`（`caseRef`、`timeline`、`signalsAnalysis[]`、`tradesAnalysis`、`ticksAnalysis`、**`participationAssessment`（必答问题一：是否应该参与本代币的交易）**、**`pricePointAssessment`（必答问题二：更便宜的买点/更高的卖点规则）**、`diagnosis{problemClass,rootCauseLayer,isMustPayCost,why,severity,prevalence}`、`factorCapabilityAssessments[]`、`improvementIdeas[]`、`noChangeReasons[]`、`candidates[]`）、`commonProblems[]`、`systemicFindings[]`、`mustPayCosts[]`、`factorCapabilityAssessments[]`、`newFactorRequests[]`、`candidates[]`、`lessons[]`（实盘损失票 `loss_case_alert` 进入时须完成端到端闭环，见「实盘监督与损失票闭环契约」） |
| `loop-live-supervisor` | `supervisor/state.json`、`supervisor/latest.json`、`supervisor/cases/<caseKey>.json`、`supervisor/events.jsonl` | `state`（`pollCount/activeExpId/experiments[expId].seenCases`）、`latest`（`exp`、`tradeCount/tokenCount/roundCount/closedRoundCount/openRoundCount/winRoundCount/lossRoundCount`、`newCases[]`、`tokens[]`、`thresholds`）、case packet（`caseKey/expId/expId8/token/symbol/caseRef{sourceUrl,origin}/loss{...}/round{...}/tokenSummary/requiredFlow/status/lifecycle[]`）、`loss_case_alert` 消息 |
| `loop-live-ops` | `live-ops/<ts>.json` | `snapshotFile`、`health:'ok'\|'warn'\|'critical'`、`findings[]`、`recommendations[]`、`executed:false` |

### loop-pointtype-analyst 全因子扫描与完整改进思路契约（2026-12-20 用户要求）

- 对主会话指定的每个 pointType，必须完成**覆盖全部因子的详细因子过滤扫描**：
  - `analysis.json.factorScan.perType[type]` 须含 `factorCoverage`（`scannedKeys` 全量 + `excludedFactors` 逐条原因）与 `factorSummaries`（每个可扫描因子键的 `bestLow`/`bestHigh` 双向最优阈值、DROP/KEEP、逐窗、recent、top5/bigWinner、score、`directionEligible`）；若产物为旧版或缺少字段，必须在 182 重跑 `analyze-windows.cjs scan`（`thresholdMode=full`）。
  - 不得只看 `candidates` top N；`candidatesTruncated=true` 时必须用 `factorSummaries` 覆盖其余因子/方向。
  - `findings/pointtype-<type>.json` 新增必填：
    - `factorScanCoverage`：`{ totalFactorKeys, scannedKeyCount, excludedKeyCount, candidatesTotalBeforeLimit, candidatesTruncated, analysisFile }`；
    - `factorReview[]`：每个 scanned key 一条 `{ key, coveragePct, uniqueValues, eligibleForTopCandidates, bestLow, bestHigh, verdict: 'candidate'|'no_signal'|'rejected', reason }`；
    - `excludedFactors[]`：红线/观察/模式/无值/常量键及原因；
    - `improvementIdeas[]`：**完整枚举所有改进思路**（因子门/判据/policy/卖侧/触发结构/new_factor_code/上游改进点；每条含 `id, source, kind, factor|keys, direction, threshold|range, title, mechanismBusiness, staticSummary/staticEvidence, verdict: 'candidate'|'backlog'|'rejected'|'needs_evidence', reason, nextAction`）。`directionEligible=true` 的键/方向必须有对应条目或明确 rejected 理由；所有 `candidates[]` 必须在 `improvementIdeas[]` 中有对应条目。
  - 完整性缺失（无 factorCoverage/factorReview/improvementIdeas 或静默跳过因子）时，skeptic/Lead 应退回补全，不进入候选合并。

### loop-lead 团队 Lead 契约（2026-12-20 用户裁定）

- 定位：**团队 Lead**（原监督员/汇报归档员）。**总目标：优化交易策略直到达成目标，或者至少达到瓶颈，并制订下一个阶段的交易策略。** 向 Boss 汇报只是职责之一；核心是监控整个进展、唤起所需 Agent、协调 Agent 间协作（缺口发现、返工、强制闸门、目标差距）。
- 迭代目标（写入 `lead/status.json.goalMetrics` 与报告）：
  1. 每个 pointType 达到较高胜率/收益率，同时兼顾交易次数（逐类型 n/胜率/ROI/recent，弱类型进入优化）；
  2. 连续多轮：pointType 改进任务可持续进行；一轮结束（报告/落定）后若 KPI（w0 ROI≥10%）未达且未达瓶颈、无阻塞且未达 maxIterationsPerRun，Lead 应再次启动下一轮改进（team-loop new-round 或新 run，重新分析→提案→skeptic→ab-plan→A/B→post_ab），无需等 Boss 再次催促；
3. 近期窗口优先 / pointType 改进任务 KPI：**近窗尤其 w0 收益率——w0 ROI ≥10% 达标、≥20% 理想**；w0 第一优先，兼顾 w1 与其它窗；近窗胜率与交易次数为伴随指标/约束；未达目标时迭代必须到达瓶颈——在 `bottleneck{reached:true,evidence:[...]}` 写清已排除方向、剩余可执行假设与需用户裁定项；未达目标且未到瓶颈时必须在 `nextDispatches[]` 安排下一批 Agent 继续迭代，不得收尾；
  3. 根本判据：业务可理解 / 数据支持 / 初步 ROI ≥15% 且召回较多；金狗漏放严重倾向新 pointType 但须盈利。
- 唤起与协调（v0.2.13 升级）：Lead 是**主动编排者**，必须直接用 `Agent` 工具派发 `general-purpose`/各 loop 角色、用原生 `SendMessage`/`ListAgents` + `team-bus.cjs` 与各 agent 交互；通过 `team-loop.cjs tick` 驱动 `nextActions`（未入选本轮 A/B 的提案用 `team-loop.cjs backlog --proposal-id ...` 标记留待下轮，不阻断本轮收敛） 并持续推进/返工/迭代到 `converged`（`team/loop.json`），不得仅写 `nextDispatches` 等主会话执行；主会话只处理 `escalation`/Boss 决策与最终 main 合并/部署/实盘。任何候选必须经 skeptic `pre_ab approve_for_ab` 才可实现、`post_ab approve_land` 才可落定；A/B 完整性四条全 0。A/B 由 Lead 派 `loop-ab-executor` 自主开启并汇总结果给 Lead（每轮 3–5 个，`run.abRoundsPerRun`）。
- 下一阶段策略（必交）：`<RUN_DIR>/next-strategy.md` 与 `lead/status.json.nextStrategy`：按 `config.pointTypes.cardQuota`（1=全额、0.5=半额；不激活用 `active:false`）给每个 pointType 归类——全窗糟糕→不激活；只有前期好近窗差→半额；近窗好→全额；附各窗 n/胜率/ROI 依据、预期组合效果与 clone 参数。
- 写范围：`<RUN_DIR>/lead/*`、`<RUN_DIR>/report.md`、`<RUN_DIR>/improvement-points.md`、`<RUN_DIR>/next-strategy.md`、`<RUN_DIR>/proposals/<id>.md`、`<RUN_DIR>/supervisor/cases/<caseKey>.json`（仅追加/更新 `status`/`lifecycle` 等追踪字段）、`docs/strategy-loop-backlog.md`、`docs/agent-playbooks/*.md`；不改策略代码/注册表/策略包/台账/库，不执行 git 写操作。

### skeptic 裁决 JSON（`skeptic/<proposalId>.json`，亦嵌入提案 `skepticVerdict` / `skepticPostAb`）

```json
{
  "schemaVersion": 1,
  "agent": "loop-onchain-skeptic",
  "runId": "<runId>",
  "stage": "pre_ab | post_ab",
  "proposalId": "<proposalId>",
  "verdict": "approve_for_ab | approve_land | revise | reject",
  "flags": ["lookahead_risk", "multiple_testing", "collinearity", "trigger_dynamics", "live_unavailable", "rejected_before", "thin_sample", "other:<说明>"],
  "summary": "<结论理由（≥8 字）>",
  "factorMeaning": "<涉及因子的通俗口径：怎么算/何时写入/买点前是否可得/高低值含义>",
  "changeExplanation": "<改法含义：落在哪个门或 policy、条件、拦哪类票、放过哪类票>",
  "reasoning": "<逐步理由：支持证据、风险/反证、为什么允许进 A/B 或为什么不该试（被拒必须逐条解释）>",
  "requiredChanges": ["<verdict=revise 时必填，逐条列出必须修改项>"],
  "evidenceChecked": ["<实际核对的文件/命令/台账条目>"],
  "reviewedAt": "<ISO>"
}
```

- `pre_ab` 阶段：`approve_for_ab` → `skeptic_passed`；`reject` / `revise` → `skeptic_rejected`。
- **提案语义（2026-12-20 用户修正）**：提案 = 待验证的改进设想；`revise` 表示按 `requiredChanges` 修正（可改代码/口径）后**继续送 A/B**，不是最终否决；`reject` 才关闭。**五窗引擎 A/B 是所有可解释改进思路的必经之路**；A/B 通过后落定代码/台账/策略包，**最终上线实盘与否/上线哪些由 Boss 决策**。不得停在「propose 待裁定」而不做 A/B。
- `post_ab` 阶段：`approve_land` 才允许落定；`revise` / `reject` 阻断落定（用户显式
  `overrideSkeptic:true` + `overrideReason` 时例外——用户裁定优先，但反例须写入档案）。
- `revise` 必须给 `requiredChanges`（`proposal-store.cjs` 校验）。
- **审查哲学（2026-12-20 用户裁定）**：skeptic 目标是挡住「完全无法解释的数据趋势」而非以稀疏/薄样本卡死可解释改进；`thin_sample`/`recent_thin_sample`/`multiple_testing`/`volume_drop`/`collinearity` 等只作风险披露 flags，不是自动否决。机制可理解、实现正确、非前视/观察键、数据方向不反 → `approve_for_ab`（弱腿门控先上 A/B，误伤后撤）；`revise` 只用于明确可修的口径/实现错误；`reject` 仅用于机制不成立/机制与因子口径矛盾/前视或不可得/已否证无新证据/数据方向明确反向。所有裁决须填 `factorMeaning` / `changeExplanation` / `reasoning`，`summary` 不得只有一个结论。
- **报告呈现要求（2026-12-20 用户裁定）**：2E/2F 与 `report.md` 必须逐提案解释**被提案 pointType 的交易理念与数据情况**（为什么能赚钱/对手盘/形态 + 全窗/近期 n/胜率/ROI/净额）、因子含义、「改法」含义与 skeptic 完整理由；对每个 pointType 给「因子过滤策略备选表」（含方向含义/条件/DROP-KEEP/ΔROI/近期Δ/风险/裁决理由）；金狗必须有误伤分析专节 + 误伤修改提案 + 数据验证结果。

## 近期窗口优先（recent，2026-12-20 用户裁定）

- 近期窗口键 = 配置 `team.recentWindows`（缺省 `["w0","w1"]`，与分析/决策配置 `autoDecision.recentWindowKeys` 对齐）；w0 最新、w1 次新。
- 策略改进以近期窗口为主判据；**改善近窗（w0 最高优先/w1）的胜率、收益率与交易次数是迭代任务核心**，w2~w4 远窗只作稳健性背景；**允许为了近窗效果一定程度折损远窗**（远窗回落作风险披露，不单独一票否决），但不得用远窗/全窗合计掩盖近窗退化；**近期窗口退化即使五窗合计为正也应否决或降级**。
- `analysis.json`：`weakPointTypes` 含 `recent`（n/winRatePct/roiPct/pnlBnb）与 `recentWeak`，近期样本 ≥ `weakPointType.minRecentRounds`（缺省 6）不佳即触发分析；候选 `factorScan.perType[*].candidates[*].recent` 含 `{windowKeys, nRounds, baseline, drop, keep, deltaRoiPt, dropN, keepN, windowsDropNegative}`，且 `score` 对 `recent.deltaRoiPt` 加权 ×2。
- 候选 `staticEvidence` 必须附 `recent` 段（近期 DROP/KEEP/baseline/deltaRoiPt；缺近期样本须注明）。
- `ab.json` 增加 `recent` 段：`{windowKeys, control:{n,wins,winRatePct,roiPct,pnlBnb,costBnb}, treatment:{...}, deltaRoiPt, deltaWinRatePt, improvedWindows, windowsTotal, maxWindowRoiDropPt, windows}`；**recent 主表头必须含 n/交易次数、胜率、ROI 与逐窗 w0/w1**；远窗（w2~w4）回落披露为风险，不单独否决。
- `autoDecision`：`recentWindowKeys`（缺省 w0/w1）、`minRecentDeltaRoiPt`（缺省 1）、`minRecentWindowsImproved`（缺省 2）、`maxRecentWindowRoiDropPt`（缺省 1.5）；近窗不达标或近期单窗回落超线 → 自动 `reject`。近窗强时允许远窗弱，但远窗受“不要太差”护栏：`maxFarWindowRoiDropPt`（缺省 6）单远窗最大 ROI 回落、`minFarWindowAvgDeltaRoiPt`（缺省 −4）远窗平均 ΔROI；超线才 `reject`；旧全窗 `minDeltaRoiPt/minWindowsImproved/maxWindowRoiDropPt` 仅无近期窗口键时兜底。
- skeptic 额外 flag：`recent_window_regression`（近期窗口退化）、`recent_thin_sample`（近期样本不足以下结论）。

## 改进点闭环与最终结论台账（improvement-points）

用户 2026-12-20 要求：金狗/分析 agent 产出改进点后，其它 agent 必须接续工作（审核改进思路、审核/补数据、需要实验的做实验验证），**每个改进点都要有最终结论**：业务理解上是否应该落、数据支持不支持落、验证后的结果如何。

- 文件：`<RUN_DIR>/improvement-points.json`（结构化）与 `<RUN_DIR>/improvement-points.md`（人读表，由 `loop-lead` 每轮汇总）；每条改进点（金狗 `blockingArmAssessments` 的 `exempt_candidate` / `needs_evidence` / 重点复核点、新形态立项判断、已有类型 factorScan 候选、卖侧候选等）必须入账。
- 字段（最小集）：
  `{ id, source, kind, targetType, arm|factor, proposedChange, mechanismBusiness, staticData, review:{ownerAgent, verdict, businessShouldLand, rationale}, validation:{static:{...}, engineAB:{performed, controlExpIds, treatmentExpIds, result, integrity, recent}}, finalConclusion:{shouldLandByBusiness, dataSupports, validationResult, decision, rationale, nextAction} }`
- `finalConclusion.decision` 取值：`建议落定` / `已落定`（仅用户批准后）/ `不落-已否决` / `退回补证据` / `观察` / `待用户裁定`。不得留空或只写「不立项」而无业务/数据理由。
- **根本判据（用户 2026-12-20 裁定）**：每条结论须逐项回答 ①业务上是否容易理解（对手盘逻辑/为什么能赚/为什么可事前识别）②数据能不能支持（近期优先 + 全信号/引擎证据）③初步策略能否有一定收益并可持续改进到较好状态（**目标 ROI ≥15% 且召回数量较多**；只靠少数票/召回极低/无正收益证据不立项）。金狗漏放特别严重时倾向构建新 pointType，但同样必须能盈利才有意义。新形态「不立项」必须在报告中给出逐形态明确证据（样本/窗口/分桶/覆盖/首60s+1m/5m 数字/五门槛矩阵/代表票/未来条件）。
- 路由与责任：
  1. `loop-golden-dog-analyst` / 分析角色产出改进点（机制 + 金狗/静态证据 + 初判）；
  2. `loop-pointtype-analyst`（或对应分析角色）审核改进思路并补全**全信号池静态审计**（业务理解是否成立、数据支持/不支持、需要什么证据/阈值）；
  3. `loop-onchain-skeptic` `pre_ab` 闸门（revise / reject 的 requiredChanges/flags 直接回填结论）；
  4. 通过且需要实验 → 独立分支代码包（待审批、不 push main）+ `loop-backtest-runner` 五窗 A/B（单变量；`ab.json` 含 `recent` 与完整性）→ `loop-onchain-skeptic` `post_ab`；
  5. 用户裁定 → 落定或否决；不需要/不适合实验的（静态不达标、样本不足、机制不成立、观察项）写明原因并关闭；
  6. `loop-lead`（团队 Lead）汇总 `improvement-points.md`（列：ID / 改进点 / 业务判断 / 数据支持 / 验证方式与结果 / 初步收益与可改进空间 / 最终结论）并同步 `docs/strategy-loop-backlog.md`，同时维护 `lead/status.json` 的迭代目标与瓶颈。

## Boss 需求承接契约（2026-12-20 用户要求）

- 目标扩展：Agent Team 除常规策略改进闭环外，还承接 **Boss（用户）提出的任意需求**；`loop-lead` 是唯一需求 owner：**理解需求 → 拆分任务 → 指派/协调各 agent → 验收交付**。主会话用 `--request <文本>` / `--request-file <path>` 把需求交给 Lead（详见 SKILL.md §0.3）。
- Lead 必交文件：
  - `<RUN_DIR>/lead/boss-request.json`：`{ schemaVersion, agent:'loop-lead', runId, requestId:'BR-<YYYYMMDD>-<n>', receivedAt, source:'boss', rawRequest, understanding:{ restatedGoal, requestType, inScope[], outOfScope[], constraints[], assumptions[], openQuestions[], successCriteria[] }, plan:{ useRegularLoop:boolean, baselineNeeded:boolean, baselineIds[], tasks:[{ id, title, description, ownerAgent, dependsOn[], inputs[], outputs[], acceptanceCriteria[], status:'pending'|'in_progress'|'blocked'|'done'|'rejected', resultSummary, evidence[] }], coordination:{ sequence[], parallelGroups[][], gates[], checkpoints[], risks[] } }, status:'received'|'analyzing'|'dispatching'|'in_progress'|'blocked'|'completed'|'closed_no_action', acceptance:{ allPassed:boolean, items:[{ criterion, pass, evidence }], remaining[] }, updatedAt }`。
  - `<RUN_DIR>/lead/boss-request.md`：给 Boss 的人读版（需求复述/边界/假设/任务清单+责任人/依赖/验收标准/进度）。
  - `<RUN_DIR>/lead/boss-acceptance.md`：逐条需求 → 任务 → 产物证据 → 验收结果（pass/fail/待用户裁定）→ 未决项。
  - `<RUN_DIR>/lead/status.json` 同步 `bossRequests[]`（requestId/status/progress/blockers/next）与 `nextDispatches[]`；`lead/brief.md` 可给 Boss 阶段简报。
- 任务路由：可派发给现有 `loop-*` agents；无专属 agent 的子任务由 Lead 指派最接近角色或写 `nextDispatches`（agent:`general-purpose` / 主会话）并明确输入输出与验收标准。代码修改/合并/部署/实盘操作仍由主会话或获用户明确批准的 `loop-live-ops` 执行；Lead 不改策略代码、不执行 git 写操作。策略改进类任务仍必须走 skeptic pre_ab/post_ab + 完整性闸门。
- 状态纪律：每个 task 必须有状态、产物/证据；阻塞写入 `blockers`/`decisionsNeeded`；需求完成前不得把 status 置 completed；全部验收通过后 Lead 向 Boss 交付验收报告。

## 实验 Case 分析与解决契约（`experiment_case_analysis`，v0.2.20，2026-12-21 用户要求）

任务类型之一，owner=`loop-case-analyst`，协调=`loop-lead`（见 SKILL.md §0.1f 与 `docs/agent-playbooks/flow-experiment-case-analysis.md`）。目标：对实验中的具体 Case 深度分析 → 找到深入的、普遍且显著的问题 → 构建解决方案并经 skeptic + 全局五窗 A/B 验证后落地。

### 输入
- `--case-url`（signals 页 URL）/ `--case <expId>:<token>` / 用户问题文本 / Lead 指派的可疑 Case；`RUN_DIR`、`runId`、`analysis.json`（如需要系统性问题静态计数）、台账与 backlog。
- 数据包由 182 只读 `plugins/strategy-loop/scripts/case-inspect.cjs` 生成（`--url` / `--case` / `--exp --token`，可 `--ticks-out` 导出逐 tick）；包含实验配置、策略包腿条件、全部 signals（含被拒信号的门链/因子值）、trades、前期 ticks、1m/5m K 线、流动性阶段、参与结构（钱包/金额分档/等额簇/区块捆绑）、信号前后价格与 MFE/MAE。

### 输出
- `<RUN_DIR>/cases/case-<token>.inspect.json`（数据包）与可选 `ticks-<token>.jsonl`。
- `<RUN_DIR>/findings/case-<token>.json`（单 Case，`agent:'loop-case-analyst'`）：
  `{ schemaVersion, agent, runId, generatedAt, status, inputs, caseRef:{expId,token,symbol,sourceUrl,question}, timeline, signalsAnalysis[], tradesAnalysis, ticksAnalysis, diagnosis:{ problemClass:'liquidity_drain'|'front_heavy_liquidity_small_bundle'|'missed_reentry_point'|'gate_miss'|'trigger_gap'|'sell_leg_issue'|'execution_issue'|'config_policy_issue'|'must_pay_cost'|'other', rootCauseLayer, isMustPayCost:boolean, why, severity:'low'|'medium'|'high', prevalence:{ evidence, relatedTokens, relatedSignals, windows, systemic:boolean } }, improvementIdeas:[{ id, source, kind, problemClass, title, mechanismBusiness, staticSummary, verdict:'candidate'|'backlog'|'rejected'|'needs_evidence'|'must_pay_cost', reason, nextAction }], candidates[], noChangeReasons:[{ whyMustPayCost, evidence }], summary, notes, lessons }`。
  - `factorCapabilityAssessments[]`（特殊能力，v0.2.21）：每个候选现象一条 `{ phenomenonKey, phenomenonDescription, observableQuantity, existingCoverage:{ covered:'yes'|'partial'|'no', matchedKeys:[{key,whatItMeasures,whyCoveredOrNot}], combinationsTried:[{keys,condition,whyNotSufficient}] }, decision:'reuse_existing'|'atomic_gate_with_existing'|'new_factor_code', missingSemantics[], rationale, fireFrameAvailable }`；能复用/组合现有键不造新因子。
  - `participationAssessment`（必答问题一，v0.2.23，每个 Case 必填）：`{ verdict:'participate'|'avoid'|'conditional', conditionalOn?, tokenNature:'liquidity_provided'|'organic'|'hybrid'|'unclear', providerProfile:{ capitalStrength:'strong'|'medium'|'weak'|'unclear', pumpIntent:'strong'|'moderate'|'none'|'unclear', cheatingFlavor:'strong'|'moderate'|'low'|'unclear' }, heat:'hot'|'warm'|'cold', preferenceFit:boolean, experimentAction:{ bought:boolean, signalRefs[], judgment:'right_buy'|'wrong_buy'|'missed_buy'|'right_skip' }, evidence:[{ dimension, observation, dataRef }], counterEvidence:[{ dimension, observation, dataRef }], why }`——回答「是否应该参与本代币交易」：代币性质（流动性与提供方 vs 自然形成 vs 结合）、提供方资金实力与拉盘意向还是作弊味道、偏好（热门强庄 vs 砸盘冷门）与明确 verdict。
  - `pricePointAssessment`（必答问题二，v0.2.23，每个 Case 必填）：`{ applicable:boolean, applicableReason, betterEntry:{ possible, current:{time,priceBnb,priceVsLaunchPct,note}, observedBetter:[{time,priceBnb,cheaperPct,isPostHocReferenceOnly:true}], rules:[{ ruleId, ruleStatement, observableCondition, fireFrameAvailable, existingFactorKeys[], estimatedCheaperPct, verdict:'rule_candidate'|'no_rule'|'needs_evidence'|'must_pay_cost', rationale }], verdict }, betterExit:{ possible, current:{time,sellLegId,priceBnb,pnlPct,note}, observedBetter:[{time,priceBnb,higherPct,isPostHocReferenceOnly:true}], rules:[{ ruleId, ruleStatement, observableCondition, fireFrameAvailable, existingFactorKeys[], estimatedHigherPct, verdict, rationale }], verdict } }`——应参与时回答「更便宜的买点基于什么规则、更高的卖点基于什么规则」；`observedBetter` 事后更优价位只作衡量空间参照、**严禁当规则/条件**；`rules[]` 必须事前可算且 fire/卖出时刻可得；需新因子走 `factorCapabilityAssessments[]`，改进统一进 `improvementIdeas[]`/`candidates[]`。
  - `isMustPayCost=true` 时（单票噪声/正常止损/滑点税/大盘同跌/正确拦截等）必须写 `noChangeReasons[]`，**不提候选**。
  - 只有系统性成立（同类问题在近窗 w0/w1 优先与全池重复出现 + 机制可解释 + 火帧可得 + 误伤反证）才进 `candidates[]`；单个 Case → `needs_more_evidence`/observation。
- `<RUN_DIR>/findings/case-analysis.json`：`{ schemaVersion, agent:'loop-case-analyst', runId, generatedAt, taskType:'experiment_case_analysis', status, inputs, cases:[{expId,token,symbol,caseFile,problemClass,isMustPayCost,rootCauseLayer,systemic,summary}], commonProblems[], systemicFindings[], mustPayCosts[], factorCapabilityAssessments[], newFactorRequests[], candidates[], summary, lessons }`；`candidates[]` 对齐 `proposal-schema.md`（`source:'case_analysis'`、`track:'experiment_case_analysis'`、`subflow:'case_analysis'`、`direction`、`problemClass`、`caseRefs[]`、`prevalenceEvidence`、`mustPayCostAssessment`、`mechanism`/`factorMeaning`/`changeExplanation`、`staticEvidence`（含 `recent`/逐窗/全池同类样本/误伤反证/top5/bigWinner）、`change`（含 `conditionShape`/`conditionCount`））。
- `<RUN_DIR>/findings/case-analysis.md`：人读深度分析报告（逐 Case 结论 + 跨 Case 共性 + 该不该改的论证 + 候选与 A/B 计划）。
- 消息：完成后向 `loop-lead` 发 `proposal_ready`（有候选/发起迭代）或 `status`（仅诊断/必须支付成本/无候选），关键交接同时落文件；阻塞 `blocker`、需澄清 `question`。


### 两项必答问题契约（v0.2.23，2026-12-22 用户要求）

- 每个 Case 都必须回答两项常见问题（不限于用户原问题），写入 `findings/case-<token>.json` 与 `findings/case-analysis.md`，缺失会在 Lead/skeptic 复核时被退回补答：
  1. **是否应该参与本代币的交易**（`participationAssessment`）：先判代币性质 `tokenNature`（有人提供流动性/坐庄做市 `liquidity_provided`｜用户自然形成 `organic`｜二者结合 `hybrid`｜证据不足 `unclear`）；提供流动性型（或 hybrid 资金方）再判 `providerProfile`：`capitalStrength`（资金实力）、`pumpIntent`（进一步拉盘意向）、`cheatingFlavor`（作弊味道：捆绑收割/对敲等额簇/砸盘出货/假做市/抽干流动性/机器持筹等）；给出 `heat`（热门/温/冷门）与 `preferenceFit`（偏好**参与热门、强庄**，避免**砸盘、冷门**）；明确 `verdict: participate|avoid|conditional` 与 `evidence[]`/`counterEvidence[]`/`why`，并对照 `experimentAction`（该买买没/不该买买没）。
  2. **是否有更好的买入点位与卖出点位**（`pricePointAssessment`）：仅 `applicable=true`（该代币要参与）时；`betterEntry` 回答买点能否更便宜、**基于什么规则**（`rules[]`：`ruleStatement`/可观测条件 `observableCondition`/`fireFrameAvailable`/`existingFactorKeys[]`/估计便宜幅度/verdict/误伤反证）；`betterExit` 回答能否卖到更高价格、**基于什么规则**（延后持有/卖腿阈值/确认窗/回撤锁利/尖刺落袋/分卡/过滤门豁免/外盘 trailing 等 + 回吐误伤反证）。`observedBetter`（事后回踩低点/后续高点）**只作衡量改善空间参照，严禁写成规则/条件**（不得用买后/卖后信息、不得用观察键）；规则需事前可算且 fire/卖出时刻可得；需新因子走 `factorCapabilityAssessments[]` → `new_factor_code`；形成的改进统一进 `improvementIdeas[]`/`candidates[]` 走既有 skeptic + 五窗 A/B 链路。

### 新因子创建发起契约（v0.2.21 特殊能力）

- **定位**：`loop-case-analyst` 在 Case 分析中必须判断当前因子体系是否有能力描述现象；**能→复用现有 FA 键/现有键原子组合**；**不能→发起新因子创建**（`type:'new_factor_code'`、`direction:'new_factor'`）。
- **能力评估必填**：`factorCapabilityAssessments[]` 必须逐条列出查过的现有键（`FourMemeFactorAggregator.getFactorKeys()` 全量 + 源码语义）、火帧实值（`signals[].trendFactors` / `relevantGates`）、现有臂/判据与尝试过的组合，给出 `covered` 与 `decision`；证明「缺的是语义而不是没翻到」。缺失评估 → Lead/skeptic 退回补全。
- **新因子规格 `newFactorSpec` 必填字段**：`key / type / meaning / formula / writePoint / dataSource / stateRequirements / liveTwoStageFeeding / fireFrameAvailable / backtestParity / nullSemantics / existingFactorCoverage / performance / tests / whitelist / versionBumps / implementationFiles`；并登记 `findings/case-analysis.json` 的 `newFactorRequests[]`，随 `proposal_ready` 发给 Lead 发起创建。
- **硬规则（CLAUDE.md 因子红线）**：新买腿因子一律先进 FA；`_buildFactorMap` 字面量禁对象展开（先算 const 再写普通键，回归锁 `_test_fa_factor_map_hot_path`）；`getFactorKeys()` 探针自动收键；`FactorBuilder` 快照透传/null 语义（不落库即丢）；`test/_test_fourmeme_fa_factors.cjs` 的 `ADDED_KEYS` 白名单登记；零 DB 零网络单测（精确公式值+口径反证）；禁 `Date.now`（用 `asOf`）；实时两阶段喂食（price 段先到 / wallet 段滞后）fire 帧首评可得性写清；回测与虚拟/实盘同源；不得用 `hasattr`、不得加掩盖兜底。
- **路由**：`loop-case-analyst` **只发起不写代码** → Lead 建提案（`source:'case_analysis'`、`type:'new_factor_code'`、`newFactorSpec`）→ `loop-onchain-skeptic` pre_ab（审现有键覆盖证据、因子规格/公式/前视/实盘可得/性能/null 语义）→ `loop-ab-executor` 在隔离提案分支实现 FA 键 + 门臂/policy（遵守门控简单原则）+ 单测 + 白名单 + 版本 bump（FP/PT）→ 五窗 A/B → post_ab → **`autoDecision.allowNewFactorCode` 默认 false：新因子不自动落定/不上线，需 Boss 裁定**。
- **报告**：必须列出新因子规格（含义/公式/写点/两阶段喂食/null 语义/单测/白名单）、现有因子覆盖证据、skeptic 裁决、A/B 结果与 Boss 裁定状态。

### Lead 路由与闭环（强制）
- Lead 收到 `proposal_ready` → 复核是否系统性/是否误判必须支付成本 → 建 `proposals/<id>.json`（`source:'case_analysis'`）→ `loop-onchain-skeptic` `pre_ab`（重点审：个案过拟合、系统性证据、必须支付成本误判、机制/前视、门控简单性 `assessGateSimplicity`）→ `ab-plan.cjs` → `loop-ab-executor` 隔离实现+单测 → `loop-backtest-runner` 全局五窗 A/B（完整性三条全 0、近窗 w0/w1 主表头）→ `skeptic post_ab` → 落定（实盘上线由 Boss 决策）。
- 必须支付成本 / 无候选 / 不成立的判定同样写入 `improvement-points.json/.md` 给最终结论，不得停在分析报告。
- 报告 `report.md` 必须有「实验 Case 分析与解决」专节（逐 Case 结论、必须支付成本判定、系统性证据、候选、skeptic 与 A/B 结果、最终结论）。

## 实盘监督与损失票闭环契约（`live_supervision`，v0.2.24，2026-12-22 用户要求）

任务类型之一，owner=`loop-live-supervisor`（实盘监督员），协调=`loop-lead`，分析=`loop-case-analyst`（见 SKILL.md §0.1g 与 `docs/agent-playbooks/flow-live-supervision.md`）。目标：当前实盘出现损失票 → 立即通知 → Case 分析者完成找到问题到解决问题的闭环（系统性→原子门→skeptic→五窗 A/B→post_ab→最终方案）→ Lead 告知 Boss 下一步决策。

### 持续监督与告警（`plugins/strategy-loop/scripts/live-supervisor.cjs`）
- 只读脚本：`--once` 单次 / `--loop --interval-sec 1200` 持续（配置 `team.liveSupervisor.pollIntervalSec`）；自动发现唯一 `trading_mode='live'` 且 `status in ('running','initializing')` 的实验（`--exp <id>` 显式指定；多个 running live 报错不误报）；输出/状态写 `<RUN_DIR>/supervisor/`，不写库、不改策略/配置/实验行、不操作实盘。
- 损失票口径：成功成交（`trade_status='success'`）按 `token_address` 做 FIFO 回合归因（对齐 `ExperimentStatsService.calculateTokenPnL`）→ 已平仓（closed）且 `pnlBnb < 0` 的回合（未计 gas；未平仓浮亏不算）；`--loss-min-bnb`/`--loss-min-pct` 可设最小阈值（缺省 0=任何已平仓亏损都报）。
- 去重：`caseKey = loss-<exp8>-<token10>-<buyTradeId8>`，已通知记录在 `state.json.experiments[expId].seenCases`；同代币新买入回合是新 Case。
- 检出后自动：① 写 `<RUN_DIR>/supervisor/cases/<caseKey>.json`（case packet：`caseKey/expId/token/symbol/caseRef{expId,token,symbol,origin:'live_supervision',sourceUrl}`、`loss{pnlBnb,roiPct,costBnb,receivedBnb,holdSec,buyAt,firstSellAt,lastSellAt,...}`、`round`（含买卖紧凑成交/点位/卡牌）、`tokenSummary`、`requiredFlow`、`status`、`lifecycle[]`）；② team-bus 发 `loss_case_alert`（priority=high，确定性消息 id `msg-<caseKey>-<target>` 防重复）给 `notifyTargets`（缺省 `loop-case-analyst`、`loop-lead`）；③ 追加 `supervisor/events.jsonl`，更新 `supervisor/latest.json` 与 `state.json`。
- `loss_case_alert` 信封：`{schemaVersion:1,id,runId,createdAt,from:'loop-live-supervisor',to,type:'loss_case_alert',priority:'high',subject:'[实盘损失票] <symbol> <pnl> BNB (<roi>%) · exp <exp8>',body,payload:{kind:'live_loss_case',caseKey,caseFile,expId,expId8,token,symbol,loss,tokenSummary,signalUrl,supervisorRunDir,requiredFlow},threadId,replyTo}`。

### Case 分析者端到端闭环（收到 `loss_case_alert` 必做）
- `loop-case-analyst` 收到后：182 只读 `case-inspect.cjs --exp <expId> --token <token>` 深挖 → 必答两项问题（`participationAssessment`/`pricePointAssessment`）+ `factorCapabilityAssessments[]` → 区分必须支付成本（`noChangeReasons[]` 不改）vs 普遍/显著问题 → 系统性成立产出候选（通常原子门臂，遵守门控简单原则）并 `proposal_ready` 推动 Lead 建提案（`source:'case_analysis'`、`track:'experiment_case_analysis'`、`subflow:'case_analysis'`、`caseRefs[]` 带 `origin:'live_supervision'` 与 loss info）→ 推动走完 `skeptic pre_ab → ab-plan.cjs → loop-ab-executor 隔离实现+单测 → loop-backtest-runner 五窗 A/B → post_ab` → 最终解决方案。**不得停在分析报告**；必须支付成本/A/B 否决也须给明确最终结论与证据。
- Lead 协调：更新 `supervisor/cases/<caseKey>.json` 的 `status`/`lifecycle`（`analysisRunDir/proposalId/ab/finalSolution/bossDecision`）与 `lead/status.json`；写 `report.md`/`boss-acceptance.md`；用 `escalation`/`final_conclusion` 向 main/Boss 汇报最终方案与待 Boss 决策项（落定/上线实盘不自动执行）。Boss 裁定后 case 置 `closed`（`closed_landed`/`closed_rejected`/`closed_must_pay_cost`）。
- 生命周期（`team.liveSupervisor.caseLifecycle`）：`detected → notified → analyzing → findings_ready → proposal_created → skeptic_review → ab_running → post_ab_done → boss_reported → closed`（`closed_must_pay_cost` 可从 `findings_ready` 直接进 `closed`）。监督员跟踪停滞并催办（`status`/`question`），不越权代写。

## 提案状态机（`scripts/proposal-store.cjs`）

```
proposed ── skeptic approve_for_ab ──▶ skeptic_passed ── user ──▶ user_approved ──▶ implemented ──▶ ab_done ── skeptic approve_land + user ──▶ landed
   │                                        │                         │                              │                                  └──▶ land_rejected
   ├── skeptic reject/revise ─▶ skeptic_rejected
   ├── user_rejected（skeptic_passed 后用户否决）
   └── abandoned（任意非终态可放弃）
```

状态对应必填：
- `proposed`：`id / source / type / title / mechanism`
- `skeptic_passed`：`skepticVerdict.verdict = approve_for_ab`
- `user_approved`：同上（skeptic 预审通过后用户批准）
- `implemented`：`package = { baseBranch:'main', branch:'loop/<runId>/<proposalId>', commit:'<sha>', files:[...], notPushed:true, diffStat?, unitTests?, summary? }`
- `ab_done`：`ab.performed = true`（形状见 `proposal-schema.md`）
- `landed`：`ab.performed = true` ∧ `package` ∧（`skepticPostAb.verdict = approve_land` 或 `overrideSkeptic + overrideReason`）

CLI：

```bash
node plugins/strategy-loop/scripts/proposal-store.cjs create --dir <RUN_DIR>/proposals --input <proposal.json>
node plugins/strategy-loop/scripts/proposal-store.cjs set-skeptic --file <p.json> --verdict-file <RUN_DIR>/skeptic/<id>.json --stage pre_ab
node plugins/strategy-loop/scripts/proposal-store.cjs transition --file <p.json> --to implemented --patch-file <patch.json>
node plugins/strategy-loop/scripts/proposal-store.cjs validate --file <p.json>
```

## 分支代码包规则

- 每提案从 `main`（或 Lead 指定的基准提交）拉独立分支 `loop/<runId>/<proposalId>`（在独立 worktree 实现，主工作区保持干净）。
- 提交代码 + 零 DB 零网络单测；**`loop-ab-executor` 可推送提案分支供 182 跑 A/B（`branchPushedForExperiment:true`），但不得合并 main/推 main/部署主包/操作实盘**；`package.commit` 记录提交 sha。
- 最终落定：Boss/主会话批准后由主会话合并回 `main`、push、按 runbook 阶段 D 部署；`loop-ab-executor` 不执行这一步。
- 多提案并存时分支互不干扰；被否决的提案分支保留或由用户决定是否删除（不由 agent 删除）。

## live-ops 审批边界

- 监控快照由脚本 `scripts/live-status.cjs` 只读产出；`loop-live-ops` 只解读并给建议
  （`recommendations[].requiresUserApproval = true`、`executed:false`）。
- 部署策略包 / 重启实盘 / 停止进程 / 切换实盘实验：**必须用户在 main 会话明确批准**，主会话在
  brief 中写明批准内容与范围后，`loop-live-ops` 才可执行；执行结果写入
  `live-ops/executions.jsonl`（每行 `{ts, action, experimentId, result, approvedByUser:true}`）。
- 红线：同一时间只允许一个实盘实验；实盘只能 `node main.js start-experiment -e <id>` 启动；
  绝不删除有数据的实验行；不自动 kill 旧进程（优雅停止须确认）；重启前核对持仓与版本。
