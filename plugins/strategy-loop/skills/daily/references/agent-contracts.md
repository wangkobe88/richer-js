# Agent Team 交接契约（strategy-loop 2.0）

主会话 = 编排者 + 唯一用户闸门。各 subagent 上下文互相隔离、不能直接对话，全部通过 `RUN_DIR`
（`logs/strategy-loop/<runId>/`，logs 不进 git）的结构化文件交接。主会话在 brief 里传：
`RUN_DIR`（绝对路径）、`runId`、角色任务、输入文件路径；agent 只写自己契约规定的输出文件，
不得超出写范围（`live-ops` 获批执行例外见下）。**所有 agent 不得执行 git 写操作**
（add/commit/checkout/branch/merge/push）——实现、分支、合并、推送只由主会话执行。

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
  "lessons": ["<0~3 条可复用经验，供汇报员追加到 docs/agent-playbooks/>"]
}
```

`candidates[]` 每项形状与 `proposal-schema.md` 的提案 JSON 对齐：至少含
`id / source / type / title / targetType / mechanism / change / staticEvidence`（尚未确定 `id`
可用 `proposalId` 占位，主会话统一分配 `P-<YYYYMMDD>-<n>`）。

## 各 agent 输出文件

| agent | 输出文件 | 顶层关键字段 |
|---|---|---|
| `loop-backtest-runner` | `baseline-run.json`（阶段 A）/ `ab-run.json`（阶段 C） | `mode:'baseline'\|'ab'`、`commit`、`versions:{pointType,factorPrebuy,sellPointType,packName,packVersion}`、`experiments:{w0..w4}`、`control`/`treatment`（ab）、`integrity:[{windowKey,expId,errorCount,writeFailCount,gateExceptionCount,buySignalUnmatched,bannerOk,statsWritten}]`、`status`、`failure` |
| `loop-golden-dog-analyst` | `findings/golden-dog.json` + `golden-dog-deep-dive.md` + `golden-block-<wkey>.json` / `golden-shapes-<wkey>.json` | `bCases[]`、`cCases[]`、`d4Cases[]`、`misInjuries[]`、**`goldenDogBlockDetails[]`**（逐只金狗逐信号：primaryGate/primaryArm/blockedGates{arm,label,value,sole}/因子条件与阈值）、**`blockingArmAssessments[]`**（逐臂 verdict keep\|exempt_candidate\|remove_candidate\|needs_evidence + 依据 + 豁免条件 + 是否需 A/B）、**`shapeProfiles[]`**（前 60s + 1m/5m K 线 + 形态）、**`newShapes[]`**（形态描述/代表票/买点前特征/立项判断）、`candidateShapes[]`、`windows` |
| `loop-pointtype-analyst` | `findings/pointtype-<type>.json` | `type`、`health`、`lossAnatomy`、`candidates[]` |
| `loop-sell-analyst` | `findings/sell.json` | `overall`、`byType[]`、`byLeg[]`、`topSellFly[]`、`topSellMistake[]`、`candidates[]` |
| `loop-pointtype-designer` | `findings/new-pointtype-<name>.json` | `designCard`（方法论 3.2.1 十项）、`candidates[]`、`validationPlan` |
| `loop-market-regime-analyst` | `findings/market-regime.json` | `windowAttribution[]`、`comparabilityWarnings[]`、`advisorNotes[]`（**不产 candidates**） |
| `loop-onchain-skeptic` | `skeptic/<proposalId>.json` | 见下「skeptic 裁决」 |
| `loop-reporter` | `report.md` | 按主 `SKILL.md` 第 8 节；另产出 `proposals/<proposalId>.md` 提案卡与 `docs/strategy-loop-backlog.md` 增量 |
| `loop-live-ops` | `live-ops/<ts>.json` | `snapshotFile`、`health:'ok'\|'warn'\|'critical'`、`findings[]`、`recommendations[]`、`executed:false` |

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
  "requiredChanges": ["<verdict=revise 时必填，逐条列出必须修改项>"],
  "evidenceChecked": ["<实际核对的文件/命令/台账条目>"],
  "reviewedAt": "<ISO>"
}
```

- `pre_ab` 阶段：`approve_for_ab` → `skeptic_passed`；`reject` / `revise` → `skeptic_rejected`。
- `post_ab` 阶段：`approve_land` 才允许落定；`revise` / `reject` 阻断落定（用户显式
  `overrideSkeptic:true` + `overrideReason` 时例外——用户裁定优先，但反例须写入档案）。
- `revise` 必须给 `requiredChanges`（`proposal-store.cjs` 校验）。

## 近期窗口优先（recent，2026-12-20 用户裁定）

- 近期窗口键 = 配置 `team.recentWindows`（缺省 `["w0","w1"]`，与分析/决策配置 `autoDecision.recentWindowKeys` 对齐）；w0 最新、w1 次新。
- 策略改进以近期窗口为主判据，w2~w4 只作稳健性背景；**近期窗口退化即使五窗合计为正也应否决或降级**。
- `analysis.json`：`weakPointTypes` 含 `recent`（n/winRatePct/roiPct/pnlBnb）与 `recentWeak`，近期样本 ≥ `weakPointType.minRecentRounds`（缺省 6）不佳即触发分析；候选 `factorScan.perType[*].candidates[*].recent` 含 `{windowKeys, nRounds, baseline, drop, keep, deltaRoiPt, dropN, keepN, windowsDropNegative}`，且 `score` 对 `recent.deltaRoiPt` 加权 ×2。
- 候选 `staticEvidence` 必须附 `recent` 段（近期 DROP/KEEP/baseline/deltaRoiPt；缺近期样本须注明）。
- `ab.json` 增加 `recent` 段：`{windowKeys, control:{n,wins,winRatePct,roiPct,pnlBnb,costBnb}, treatment:{...}, deltaRoiPt, deltaWinRatePt, improvedWindows, windowsTotal, maxWindowRoiDropPt, windows}`。
- `autoDecision` 新增：`recentWindowKeys`（缺省 w0/w1）、`minRecentWindowsImproved`（缺省 2）、`maxRecentWindowRoiDropPt`（缺省 1.5）；近期改善不达标或近期单窗回落超线 → 自动 `reject`。
- skeptic 额外 flag：`recent_window_regression`（近期窗口退化）、`recent_thin_sample`（近期样本不足以下结论）。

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

- 每提案从 `main` 拉独立分支 `loop/<runId>/<proposalId>`（在独立 worktree 实现，主工作区保持干净）。
- 提交代码 + 零 DB 零网络单测，**不 push、不部署**；`package.commit` 记录提交 sha。
- 用户审批（`interactive` / 用户指令）后才由主会话合并回 `main`、push、按 runbook 阶段 D 部署。
- 多提案并存时分支互不干扰；被否决的提案分支保留或由用户决定是否删除（不由 agent 删除）。

## live-ops 审批边界

- 监控快照由脚本 `scripts/live-status.cjs` 只读产出；`loop-live-ops` 只解读并给建议
  （`recommendations[].requiresUserApproval = true`、`executed:false`）。
- 部署策略包 / 重启实盘 / 停止进程 / 切换实盘实验：**必须用户在 main 会话明确批准**，主会话在
  brief 中写明批准内容与范围后，`loop-live-ops` 才可执行；执行结果写入
  `live-ops/executions.jsonl`（每行 `{ts, action, experimentId, result, approvedByUser:true}`）。
- 红线：同一时间只允许一个实盘实验；实盘只能 `node main.js start-experiment -e <id>` 启动；
  绝不删除有数据的实验行；不自动 kill 旧进程（优雅停止须确认）；重启前核对持仓与版本。
