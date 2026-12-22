# 提案 / A-B 结果 JSON 形状

## 门控简单原则字段（v0.2.16，2026-12-21 用户裁定）

- 新门/放宽/判据候选必须遵守**原子门控**：`change.condition` 优选 1 条独立条件（单因子单阈值）；必要复合最多 2 条（主条件 + 同机制证据门）；**禁止多条件 OR 组合臂/一条臂多个独立理由**。多个独立条件拆成多条独立显式激活臂（每条可单独开关/拆门）。
- 必填/建议字段：`change.conditionShape: 'atomic'|'evidence_gated'|'composite_legacy'`、`change.conditionCount: number`、`change.independentClauseCount: number`；新提案不得 `composite_legacy`（P-7 已于 2026-12-21 行为等价拆为 6 条独立原子臂，现行 `team.gateSimplicity.legacyCompositeArms` 为空）。
- 可用 `require('plugins/strategy-loop/scripts/proposal-store.cjs').assessGateSimplicity(proposal)` 自检；skeptic 违规应 `revise` 要求拆分，Lead 不送 A/B。

## 常规分析双轨字段（v0.2.15，2026-12-21 用户裁定）

- `track`：候选所属流程——
  - `existing_pointtype_improvement` + `subflow:'tighten'`：Track A1 收紧（`loop-pointtype-analyst`）；`direction` ∈ `tighten | add_gate_arm | criterion_tighten`。
  - `existing_pointtype_injury_relax` + `subflow:'injury_relax'`：Track A2 误伤审计后的放宽/拆门（`loop-pointtype-injury-analyst`）；`direction` ∈ `relax | remove_gate | exempt`。
  - `golden_dog_recall` + `subflow:'new_point_type'|'gate_remove_or_relax'`：Track B 金狗召回（`loop-golden-dog-analyst`）；`direction` ∈ `new_point_type | relax | remove_gate | exempt`；必附全局全信号池静态证据（不只金狗）与 `review/shape-viability-evidence` 引用。
  - `experiment_case_analysis` + `subflow:'case_analysis'`：实验 Case 分析与解决（`loop-case-analyst`，v0.2.20/v0.2.21）；`source:'case_analysis'`；`direction` 视改法而定（`tighten | add_gate_arm | criterion_tighten | relax | remove_gate | exempt | new_point_type | new_factor`）；额外必填 `problemClass`、`caseRefs[]`（expId/token/sourceUrl；实盘监督损失票另带 `origin:'live_supervision'`、`caseKey` 与 `loss{pnlBnb,roiPct}` 摘要）、`prevalenceEvidence`（同类问题在近窗 w0/w1 优先与全池重复出现的样本量/占比/影响面）、`mustPayCostAssessment`（为何不是必须支付成本）、`factorCapabilityAssessments[]`（现有因子体系能否描述现象）；`staticEvidence` 必附 `recent` 与逐窗/全池证据。
  - `type:'new_factor_code'`（新因子创建发起，v0.2.21）：候选必填 `direction:'new_factor'`、`newFactorSpec`（必填字段 `key/type/meaning/formula/writePoint/dataSource/stateRequirements/liveTwoStageFeeding/fireFrameAvailable/backtestParity/nullSemantics/existingFactorCoverage/performance/tests/whitelist/versionBumps/implementationFiles`）与 `factorCapabilityAssessments[]` 中对应条目（`decision:'new_factor_code'` + 已查现有键与不足理由）；`change` 含 files/armName/condition（引用新键，遵守门控简单原则：原子门优先，≤2 条件同机制证据门）/conditionShape/conditionCount；新因子默认不自动落定（`autoDecision.allowNewFactorCode=false`，需 Boss 裁定）。
- 两类候选最终都进入同一全局数据改进环节（skeptic pre_ab → `ab-plan.cjs` → 全局五窗 A/B → post_ab → 决策/落定）；同一 pointType 的收紧与放宽/拆门不得合并同一处理臂。
- 误伤/拆门候选额外建议字段：`targetGateArm`、`currentThreshold`、`proposedThresholdOrAction`、`soleBlockedSignals`、`multiBlockedSignals`、`blockedCounterfactual`（ret300/max600 等）、`globalPoolCounterfactual`（放行带整体/ex-top/逐窗/top5-big/loser 反证）、`auditSource`。

`scripts/decide.cjs` 的输入 proposal JSON（auto 模式由 `compare-ab.cjs` 产出 `ab` 段后组装）。

```json
{
  "id": "P-20261220-1",
  "source": "factor_filter | golden_dog_miss | sell_side | defect | market_regime | case_analysis",
  "type": "gate_arm | policy_change | criterion_change | sell_leg_config | new_point_type | new_factor_code | other",
  "track": "existing_pointtype_improvement | existing_pointtype_injury_relax | golden_dog_recall | experiment_case_analysis | sell_side | defect | other",
  "subflow": "tighten | injury_relax | new_point_type | gate_remove_or_relax | case_analysis | null",
  "direction": "tighten | add_gate_arm | criterion_tighten | relax | remove_gate | exempt | new_point_type | null",
  "title": "普通做市币新增显式激活臂 mm_xxx",
  "targetType": "market_maker_regular_pit",
  "mechanism": "一句话到几句话：谁在买 / 谁在卖 / 为什么这里会亏 / 为什么可事前识别",
  "factorMeaning": "涉及因子的通俗解释：怎么计算/口径/写入时点/实盘可得性/高低值含义",
  "changeExplanation": "改法含义：改在哪个门/policy/条件，拦掉哪类票、放过哪类票",
  "change": {
    "files": ["src/market-analysis/factor-pre-buy-check.js", "src/market-analysis/point-type-router.js"],
    "armName": "mm_xxx",
    "condition": "factorKey <= 12.3 AND otherKey >= 0.5",
    "threshold": "12.3",
    "notes": "两层同文 / 仅新增显式激活臂，不改主包触发腿"
  },
  "staticEvidence": {
    "analysisFile": "strategy-loop-runs/<runId>/analysis.json",
    "drop": {"n": 13, "winRatePct": 0, "roiPct": -26.6, "pnlBnb": -0.6923},
    "keep": {"n": 95, "winRatePct": 37.9, "roiPct": 20.25, "pnlBnb": 3.8466},
    "recent": {
      "windowKeys": ["w0", "w1"],
      "drop": {"n": 6, "winRatePct": 0, "roiPct": -30.1, "pnlBnb": -0.3612},
      "keep": {"n": 38, "winRatePct": 39.5, "roiPct": 19.4, "pnlBnb": 1.4752},
      "baseline": {"n": 44, "winRatePct": 34.1, "roiPct": 12.2, "pnlBnb": 1.114},
      "deltaRoiPt": 7.2,
      "windowsDropNegative": 2
    },
    "windowsDropNegative": 5,
    "top5Drop": 0,
    "bigWinnerDrop": 0,
    "permutationP": 0.12,
    "note": "in-sample 线索；近期窗口 w0/w1 为主判据（旧窗仅稳健性背景）"
  },
  "status": "proposed",
  "skepticVerdict": {
    "stage": "pre_ab",
    "verdict": "approve_for_ab",
    "flags": [],
    "summary": "机制清楚、事前可算、无前视；样本可薄但方向可解释，进入五窗 A/B 验证，薄样本/缩量/右尾误伤列为 A/B 观察项。",
    "factorMeaning": "因子的通俗口径与高低值含义",
    "changeExplanation": "改法落在哪层、条件、拦哪类票",
    "reasoning": "支持证据 + 风险披露 + 为什么允许先试 A/B（或为什么不该试）",
    "requiredChanges": [],
    "reviewedAt": "2026-12-20T00:00:00Z"
  },
  "skepticPostAb": {
    "stage": "post_ab",
    "verdict": "approve_land",
    "flags": [],
    "summary": "A/B 单变量同码同窗，完整性全 0，逐窗与右尾误伤通过，无伪规律迹象。",
    "requiredChanges": [],
    "reviewedAt": "2026-12-20T00:00:00Z"
  },
  "package": {
    "baseBranch": "main",
    "branch": "loop/<runId>/<proposalId>",
    "commit": "0123456789abcdef0123456789abcdef01234567",
    "files": ["src/market-analysis/factor-pre-buy-check.js", "src/market-analysis/point-type-router.js"],
    "diffStat": { "files": 2, "insertions": 12, "deletions": 1 },
    "unitTests": { "cmd": "node test/_test_xxx.cjs", "passed": 12, "failed": 0 },
    "notPushed": true,
    "summary": "新增显式激活臂 + policy 末位追加；单测通过；未 push 未部署"
  },
  "ab": {
    "performed": true,
    "control": {"n": 497, "wins": 192, "winRatePct": 38.63, "roiPct": 16.54, "pnlBnb": 16.4397, "costBnb": 99.4},
    "treatment": {"n": 484, "wins": 192, "winRatePct": 39.67, "roiPct": 17.8, "pnlBnb": 17.2, "costBnb": 96.8},
    "overall": {
      "deltaRoiPt": 1.26,
      "deltaWinRatePt": 1.04,
      "deltaPnlBnb": 0.76,
      "controlRoiPct": 16.54,
      "treatmentRoiPct": 17.8,
      "volumeDropPct": 2.62
    },
    "windows": [
      {"key": "w0", "control": {"n": 78, "winRatePct": 23.08, "roiPct": -7.58}, "treatment": {"n": 76, "winRatePct": 25.0, "roiPct": -5.0}, "deltaRoiPt": 2.58}
    ],
    "improvedWindows": 5,
    "maxWindowRoiDropPt": 0,
    "recent": {
      "windowKeys": ["w0", "w1"],
      "control": {"n": 151, "wins": 36, "winRatePct": 23.84, "roiPct": -1.2, "pnlBnb": -0.36, "costBnb": 30.2},
      "treatment": {"n": 148, "wins": 39, "winRatePct": 26.35, "roiPct": 1.8, "pnlBnb": 0.55, "costBnb": 29.7},
      "deltaRoiPt": 3.0,
      "deltaWinRatePt": 2.51,
      "improvedWindows": 2,
      "windowsTotal": 2,
      "maxWindowRoiDropPt": 0
    },
    "top5Miss": 0,
    "bigWinnerMiss": 0,
    "graduationMiss": 0,
    "graduationMissProxy": true,
    "integrity": {
      "errorCount": 0,
      "writeFailCount": 0,
      "gateExceptionCount": 0,
      "buySignalUnmatched": 0
    }
  }
}
```

提案生命周期与字段由 `scripts/proposal-store.cjs` 校验（状态机与必填字段见 `agent-contracts.md`）：
`proposed → skeptic_passed | skeptic_rejected → user_approved | user_rejected → implemented → ab_done → landed | land_rejected`。
- `implemented` 必须带 `package`（分支 `loop/<runId>/<proposalId>`、commit、files、`notPushed:true`）。
- `landed` 必须带 `ab.performed=true` 且 `skepticPostAb.verdict=approve_land`（用户显式覆盖时
  `overrideSkeptic:true` + `overrideReason`，反例写入档案）。
- `revise` 裁决必须给 `requiredChanges`；`flags` 为字符串数组（见 `agent-contracts.md` 建议标签）。

自动决策（`config.autoDecision`）读取字段与默认门槛：

- `type` ∈ `allowedTypes`（默认 gate_arm / policy_change / criterion_change / sell_leg_config）；`new_point_type` / `new_factor_code` 默认不自动落。
- `mechanism` 非空（≥ 8 字符）。
- `ab.integrity` 四项均为 0。
- `ab.overall.deltaRoiPt >= minDeltaRoiPt`（默认 1.0）。
- `ab.overall.treatmentRoiPct >= minTreatmentRoiPct`（默认 15.0；null 时跳过检查）。
- `ab.overall.deltaWinRatePt >= 0`。
- `ab.windows` 中 ROI 改善窗数 ≥ `minWindowsImproved`（默认 4）。
- 单窗最大 ROI 回落 ≤ `maxWindowRoiDropPt`（默认 3.0pt）。
- **近窗核心优先（2026-12-21 用户强调）**：`ab.recent` 的**交易次数/n、胜率、ROI** 是主表头与主判据（w0 最高优先/w1）；`autoDecision` 近窗主护栏：`recent.deltaRoiPt ≥ minRecentDeltaRoiPt`（默认 1pt）、`recentWindowKeys`（w0/w1）改善窗数 ≥ `minRecentWindowsImproved`（默认 2）、近期单窗最大 ROI 回落 ≤ `maxRecentWindowRoiDropPt`（默认 1.5pt）；任一不达标 → `reject`。**允许近窗强、远窗明显弱但远窗“不要太差”**：单远窗 ROI 回落 ≤ `maxFarWindowRoiDropPt`（默认 6pt）且远窗平均 ΔROI ≥ `minFarWindowAvgDeltaRoiPt`（默认 −4pt），超线 → `reject`；远窗回落须披露为风险，不得用远窗/全窗合计掩盖近窗退化。
- `top5Miss <= maxTop5Miss`（默认 0）；`graduationMiss <= maxGraduationMiss`（默认 0）。
- `volumeDropPct <= maxVolumeDropPct`（默认 50）。
- 结果：
  - `reject`：完整性失败 / 未做 A/B / ΔROI 不达标 / 改善窗数不足；
  - `hold_for_user`：A/B 未做、类型不允许自动落、缩量 / top5 / 门槛等取舍类未过；
  - `land`：全部通过。

退出码：`0 = land`，`10 = reject`，`11 = hold_for_user`。
