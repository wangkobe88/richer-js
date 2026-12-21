# loop-20261221-0635Z · Lead 阶段简报

- 模式：interactive；范围：**Track A 已有 pointType 优化**（A1 收紧 + A2 误伤/放宽/拆门）；用户本轮重点：**优先改进 w0 收益率 与 交易总次数/交易量**。
- 五窗 anchor：`2026-12-21T06:00:00Z`（w0 12-19 06:00~12-21 06:00 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13）。
- 基线版本：commit `88d1673b`，PT289 / FP148 / SPT7 / 主包 trading-standard-v1 v176（含并行 T438 卖侧改动；工作树 `/home/ubuntu/richer-js-loop-0635`）。
- 五窗基线：**336 回合 / 50.30% / ROI 32.23% / +21.6593 BNB / 成本 67.2 BNB**。
  - w0 37 / 43.24% / ROI **18.48%**（KPI ≥10% 达标、≥20% 理想差 1.52pt）；w1 57 / 49.12% / 28.68%；w2 82 / 47.56% / 18.03%；w3 89 / 58.43% / 55.93%；w4 71 / 47.89% / 28.94%。
  - 交易总次数 336（五窗基线对比上一轮 0513Z 335、0237Z 349）。
- 弱类型（weakPointTypes，按 recent 口径）：
  - `mm_early_confirm`：84 / 47.62% / ROI 35.05%；recent(w0+w1) 18 / 33.33% / ROI **11.15%**（w0 11/27.27%/7.53%，w1 7/42.86%/16.83%）。
  - `high_hold_retail`：62 / 61.29% / ROI 36.85%；recent(w0+w1) 19 / 57.89% / ROI **11.38%**（w0 10/50%/10.23%，w1 9/66.67%/12.66%）。
- 其余类型（背景）：mm_early_organic_momentum 120/44.17%/19.98%（recent 41/46.34%/31.19%）、market_maker_late_pit 12/75%/87.60%、high_momentum_cool_turnover 33/54.55%/29.20%、market_maker_regular_pit 18/44.44%/53.02%、market_maker_rhythm_pit 7/42.86%/33.46%。
- 完整性：五窗 RC=0、ERROR=0 WRITE_FAIL=0 GATE_EXC=0、横幅 PT289/v176 匹配、`收益统计已写入`；funnel 全部 unmatchedBuyTrades=0 / unmatchedRounds=0 / officialErrors=0 / mismatchTokens=0。
- 审计产物：RUN_DIR/audit/audit-0635-w0..w4.jsonl.gz（5694 BUY 信号 / 5358 blocked / 336 executed / 64 arms），findings/gate-injury*.json 已由 gate-injury-scan 生成。
- 已派发：A1 收紧（loop-pointtype-analyst）× 2 弱类型；A2 误伤/放宽（loop-pointtype-injury-analyst）× 2 弱类型。任务文件 RUN_DIR/team/task-*.json。
