# loop-20261221-0018Z · Lead 阶段简报

- 更新时间：2026-12-21T00:33:08.509933Z
- 当前阶段：**Track A 已有 pointType 优化分析（A1 收紧 + A2 误伤/放宽/拆门）**
- 本轮范围：仅 Track A 已有 pointType 优化（用户指定），不启用 Track B 金狗召回。
- 五窗（按当前时间重建，anchor `2026-12-21T00:00:00Z`）：w0 12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13。
- 基线（PT286/FP144/SPT6/v175，commit 151f4740）：385 回合 / 47.53% / ROI 24.84% / +19.1232 BNB；w0 53 回合 41.51% / ROI 2.46%（距 10% 目标 −7.54pt）；w1 66/46.97%/27.41%；recent(w0+w1) 119 回合 44.5% / 15.01%。
- 弱类型：mm_early_confirm（recent 27 回合 25.93% / −0.12%）、high_hold_retail（recent 26 回合 53.85% / 6.10%）、market_maker_regular_pit（recent 12 回合 41.67% / 8.45%）。
- 已生成审计：audit 五窗 5666 BUY signals / 5281 blocked / 385 executed / 59 arms；`findings/gate-injury.json` + 三弱类型分文件。
- 进行中：A1 收紧（loop-pointtype-analyst）+ A2 误伤/放宽/拆门（loop-pointtype-injury-analyst）各 3 个并行分析。
