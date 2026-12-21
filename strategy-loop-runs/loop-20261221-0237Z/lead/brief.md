# loop-20261221-0237Z · Lead 阶段简报

- 模式：interactive；范围：**Track A 已有 pointType 优化**（A1 收紧 + A2 误伤/放宽/拆门）。
- 五窗 anchor：`2026-12-21T02:00:00Z`（w0 12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13）。
- 基线版本：commit `891b7a51`，PT288 / FP146 / SPT6 / 主包 trading-standard-v1 v175（已含 T435 两类型默认激活 + T436 G1 三臂）。
- 五窗基线：**349 回合 / 49.57% / ROI 28.80% / +20.1035 BNB / 成本 69.8 BNB**。
  - w0 44 / 43.18% / ROI **6.66%**（KPI ≥10% 达标、≥20% 理想，差 3.34pt）；w1 61 / 44.26% / 23.76%；w2 80 / 47.50% / 19.45%；w3 95 / 58.95% / 51.16%；w4 69 / 47.83% / 27.43%。
- 弱类型（weakPointTypes）：
  - `mm_early_confirm`：89 / 46.07% / ROI 31.33%；recent(w0+w1) 23 / 26.09% / ROI 3.54%（w0 12/16.67%/−2.65%，w1 11/36.36%/10.30%）。
  - `high_hold_retail`：72 / 59.72% / ROI 30.29%；recent 24 / 54.17% / ROI 8.21%（w0 14/57.14%/4.70%，w1 10/50%/13.11%）。
- 其余类型（背景）：mm_early_organic_momentum 120/44.17%/18.62%（recent 27.03%）、market_maker_late_pit 12/75%/87.60%、market_maker_regular_pit 18/44.44%/52.83%、high_momentum_cool_turnover 31/51.61%/19.74%、market_maker_rhythm_pit 7/42.86%/33.46%。
- 审计产物：audit 五窗 5718 BUY signals / 5369 blocked / 349 executed / 62 arms；findings/gate-injury.json + 两弱类型分文件。
- 完整性：五窗 RC=0、ERROR/WRITE_FAIL/GATE_EXC 全 0、`收益统计已写入`、PT288/v175 横幅匹配；funnel 全部 unmatchedBuyTrades=0 / unmatchedRounds=0 / officialErrors=0 / mismatchTokens=0。
- 下一步：两弱类型并行 A1（loop-pointtype-analyst）+ A2（loop-pointtype-injury-analyst）分析 → Lead 合并候选 → skeptic → A/B。
