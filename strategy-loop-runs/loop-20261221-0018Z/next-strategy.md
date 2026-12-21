# 下一阶段交易策略 · loop-20261221-0018Z

> **KPI（2026-12-21 用户裁定）**：pointType 改进任务 KPI = 近窗尤其 **w0 ROI ≥10% 达标、≥20% 理想**。本轮 G1 combo w0 ROI 2.46%→5.31%（+2.85pt），**未达 10% 目标（差 4.69pt）**；下一轮继续以 w0 为主目标迭代，远窗（w2~w4）只作背景可一定程度折损但不掩盖近窗退化。

依据：新五窗 anchor `2026-12-21T00:00:00Z`（PT286/FP144 基线；后续 T435 已使现行默认 PT287/FP145 并激活 8 类）+ 本轮 Track A A/B（20 条，完整性全 0）。
当前实盘 `3600998a-1675-44cb-a5e1-91df39d80698`（PT287/FP145/SPT6/v175）：8 类激活——`normal` / `high_hold_retail` / `mm_early_confirm` / `market_maker_late_pit` / `market_maker_rhythm_pit` / `market_maker_regular_pit` / `mm_early_organic_momentum` / `high_momentum_cool_turnover`；无 cardQuota（全部 1），0.001×4，GMGN 买前 off。

## 1. 逐 pointType 现状与建议（近期 w0+w1 优先）

| pointType | 本轮基线 全窗 n/胜率/ROI | 基线 recent n/胜率/ROI | 建议 | 依据 |
|---|---|---|---|---|
| mm_early_confirm | 104 / 42.31% / 24.56% | 27 / 25.93% / -0.12% | 维持激活；建议落定 G1 的 `mm_early_post_peak_liq_high`（A/B 目标 ROI 24.56→30.85%、净 +0.444B） | G1 combo +4.02pt/5-5 窗 |
| high_hold_retail | 82 / 56.10% / 24.81% | 26 / 53.85% / 6.10% | 维持激活；建议落定 G1 的 `high_hold_net_buy_negative`（目标 ROI 24.81→31.16%、净 +0.294B） | G1 combo 5-5 窗 |
| market_maker_regular_pit | 30 / 40.00% / 27.16% | 12 / 41.67% / 8.45% | 维持激活；建议落定 G1 的 `mm_reg_effective_buyers_thin`（目标 ROI 27.16→52.83%、净 +0.272B） | G1 combo；缩量 40% 风险披露 |
| mm_early_organic_momentum | 120 / 44.17% / 18.65% | 46 / 50.00% / 33.49% | 维持激活（T435 已默认激活并上线实盘） | recent ROI 33.49% |
| high_momentum_cool_turnover | 30 / 53.33% / 21.17% | 4 / 75.00% / 24.84% | 维持激活（T435 已默认激活并上线实盘） | recent ROI 24.84% |
| market_maker_late_pit | 12 / 75.00% / 87.60% | 2 / 50.00% / 40.94% | 维持激活；样本薄观察 | 全窗强正、近期 n=2 |
| market_maker_rhythm_pit | 7 / 42.86% / 33.46% | 2 / 0% / -19.52% | 维持激活；样本极薄观察 | 全窗正/近期薄负 |
| normal | 0 回合 | — | 兜底 active | writeNormalSignals 缺省关 |

## 2. 待 Boss 决策

1. **G1 combo（P-20261221-early-1 + P-20261221-hhr-1 + P-20261221-reg-4）**：post_ab 全部 `approve_land`；A/B 348 回合/49.43%/ROI 28.86%（+4.02pt，5/5 窗，recent +3.61pt，top5/big 0）。建议合并 base-arms `e31807e0` + G1 `1ba5eb4f` 到现行 main（需处理 T435 后版本整合、重跑单测），是否再切实盘由 Boss 决定。
2. **G2 P-20261221-early-2（early `microBundleBlockStreak>=1`）**：ΔROI +0.99pt（<1 自动门槛）、3/5 窗、recent 1/2；post_ab `approve_land` 但标记 `requires_user_tradeoff_decision`，建议先留 backlog/下轮复核，不自动落定。
3. **G3 P-20261221-hhr-relax-1（HHR peak_dry ATH 100→300）**：ΔROI −1.70pt、1/5 窗、recent −0.46pt，已 `land_rejected`，不再重提。

## 3. 下轮 backlog 候选

- pre_ab 已批准但本轮未跑：`P-20261221-reg-1`（regular `launchBundleClusterSharePct>=25.2`）、`P-20261221-hhr-3`（HHR `riseConcentrationPct<=34.5`）、`P-20261221-early-relax-2`（early `mm_early_holders_crowded` 24→31）。
- `P-20261221-reg-relax-2`（regular `mm_reg_act15s_overheated` 豁免）需按 pre_ab `revise` 修正 null 语义后再议。
- 其余候选见 `improvement-points.md/json` 与 findings。
