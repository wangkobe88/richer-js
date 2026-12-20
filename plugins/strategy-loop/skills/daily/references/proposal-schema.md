# 提案 / A-B 结果 JSON 形状

`scripts/decide.cjs` 的输入 proposal JSON（auto 模式由 `compare-ab.cjs` 产出 `ab` 段后组装）。

```json
{
  "id": "P-20261220-1",
  "source": "factor_filter | golden_dog_miss | sell_side | defect",
  "type": "gate_arm | policy_change | criterion_change | sell_leg_config | new_point_type | new_factor_code | other",
  "title": "普通做市币新增显式激活臂 mm_xxx",
  "targetType": "market_maker_regular_pit",
  "mechanism": "一句话到几句话：谁在买 / 谁在卖 / 为什么这里会亏 / 为什么可事前识别",
  "change": {
    "files": ["src/market-analysis/factor-pre-buy-check.js", "src/market-analysis/point-type-router.js"],
    "armName": "mm_xxx",
    "condition": "factorKey <= 12.3 AND otherKey >= 0.5",
    "threshold": "12.3",
    "notes": "两层同文 / 仅新增显式激活臂，不改主包触发腿"
  },
  "staticEvidence": {
    "analysisFile": "logs/strategy-loop/<runId>/analysis.json",
    "drop": {"n": 13, "winRatePct": 0, "roiPct": -26.6, "pnlBnb": -0.6923},
    "keep": {"n": 95, "winRatePct": 37.9, "roiPct": 20.25, "pnlBnb": 3.8466},
    "windowsDropNegative": 5,
    "top5Drop": 0,
    "bigWinnerDrop": 0,
    "permutationP": 0.12,
    "note": "in-sample 线索，只用于候选筛选"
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

自动决策（`config.autoDecision`）读取字段与默认门槛：

- `type` ∈ `allowedTypes`（默认 gate_arm / policy_change / criterion_change / sell_leg_config）；`new_point_type` / `new_factor_code` 默认不自动落。
- `mechanism` 非空（≥ 8 字符）。
- `ab.integrity` 四项均为 0。
- `ab.overall.deltaRoiPt >= minDeltaRoiPt`（默认 1.0）。
- `ab.overall.treatmentRoiPct >= minTreatmentRoiPct`（默认 15.0；null 时跳过检查）。
- `ab.overall.deltaWinRatePt >= 0`。
- `ab.windows` 中 ROI 改善窗数 ≥ `minWindowsImproved`（默认 4）。
- 单窗最大 ROI 回落 ≤ `maxWindowRoiDropPt`（默认 3.0pt）。
- `top5Miss <= maxTop5Miss`（默认 0）；`graduationMiss <= maxGraduationMiss`（默认 0）。
- `volumeDropPct <= maxVolumeDropPct`（默认 50）。
- 结果：
  - `reject`：完整性失败 / 未做 A/B / ΔROI 不达标 / 改善窗数不足；
  - `hold_for_user`：A/B 未做、类型不允许自动落、缩量 / top5 / 门槛等取舍类未过；
  - `land`：全部通过。

退出码：`0 = land`，`10 = reject`，`11 = hold_for_user`。
