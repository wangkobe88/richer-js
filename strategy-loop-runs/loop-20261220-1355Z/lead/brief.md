# loop-20261220-1355Z · Lead 阶段简报

- 更新时间：2026-12-20T14:59:11.664Z
- 当前阶段：**A/B 执行（5 个单变量五窗 A/B 已派发）**
- 基线（PT284/FP142/SPT6/v175，commit e1b9d2bc）：五窗 469 回合 / 43.50% / ROI 24.27%（+22.7632 BNB）；**w0 80 回合 35.00% / ROI 4.15%**（距 10% 目标 −5.85pt）；w1 76 / 44.74% / 20.80%；recent(w0+w1) 156 / 39.74% / 12.26%。
- 弱类型：mm_early_confirm（recent 51 回合 23.53% / −4.96%）、market_maker_late_pit（recent 7 / 14.29% / −5.00%）、high_hold_retail（recent 28 / 50% / +4.74%）。

## 本轮 A/B（5 个单变量，全部五窗）

| 提案 | 类型 | 目标类型 | 改动 | 状态 |
|---|---|---|---|---|
| P-20261220-7 | gate_arm | mm_early_confirm | 新增显式臂 mm_early_bad_entry_quality（6 条 OR） | user_approved → A/B |
| P-20261220-10 | gate_arm | high_hold_retail | 新增显式臂 high_hold_anchor_whale_buy（anchor15sMaxBuyBnb >= 0.2943 拒） | user_approved → A/B |
| P-20261220-8 | gate_arm | market_maker_late_pit | 新增显式臂 mm_late_weak_rebound_pit（reboundFromLow5sPct <= 14.58 拒） | user_approved → A/B |
| P-20261220-11 | sell_leg_config | high_hold_retail | 新增 -12% 首次触达硬止损卖腿（追加末位 sell_22_0） | user_approved → A/B |
| G-P-20261220-4 | criterion_change | high_hold_retail | high_hold_peak_dry 阈值 8→5 | user_approved → A/B |

- 留 backlog（下轮）：P-20261220-9（late_pit launchPullbackN>=18）、P-20261220-12（early microBundleBlockStreak>=1）、P-20261220-13（HHR top2HolderCircPct<=14.10）。
- 设计：base-arms commit（main 8066f6ea + 3 条新臂未激活定义，FP143/PT284）→ 共享对照 5 窗；P-7/P-10/P-8 各分支仅激活 1 臂（PT285）；G-P-4 分支仅改阈值（FP144）；P-11 分支改策略包定义并在 182 建独立 A/B 包（不动主包）。全部 A/B 同窗同配置、只差唯一变量。

## 下一步

1. loop-ab-executor 实现 5 分支/包 + 单测 + 推提案分支，跑 6 批五窗回测（共享对照、P-11、P-7、P-10、P-8、G-P-4）。
2. 收 ab_result → ab_done → loop-onchain-skeptic post_ab → 汇总落定建议交 Boss 裁定。

## A/B 计划（ab-plan v0.2.14 生成，2026-12-20T15:15:23.982Z）

- 计划文件：`ab/plan.json` / `ab/plan.md`；**总 20 条实验**（共享对照 1×5 @ base-arms + 处理 15），每提案各自对照+处理需 30 条 → **节省 10 条**。
- 组：G1 single = G-P-20261220-4（HHR criterion_change）；G2 combo = P-20261220-10 + P-20261220-8 + P-20261220-7（gate_arm，按 pointType 拆解 + 非目标类型对拍）；G3 single = P-20261220-11（HHR sell_leg_config）。
- 批次顺序：batch1 ctl(base-arms) → batch2 G1 → batch3 G2 combo → batch4 G3；批间严格串行。
- 说明：Boss 2026-12-20 裁定合并跨类型提案；同类型（HHR）的 G-P-4 / P-11 保持独立。

---

# 最终简报（2026-12-21T00:40:00Z）

- **A/B 全部完成（4 批/20 条，完整性四条全 0，ctl 与旧基线逐位一致）**。
- **combo-cross-type（P-7+P-8+P-10 @7c03fc60，PT285/FP143/v175）**：overall 396/49.49%/**ROI 30.67%**（+6.40pt，+1.5255B），**5/5 窗改善**，recent 125/47.20%/**18.65%**（+6.39pt 2/2），w0 **10.86%**（+6.71pt）；perPointType：mm_early_confirm 157→107/32.48→43.93%/ROI 16.78→30.68%（+13.90pt）、market_maker_late_pit 26→14/50→78.57%/38.72→78.20%（+39.48pt）、high_hold_retail 102→88/52.94→59.09%/24.72→30.16%（+5.44pt）；非目标类型：2 类逐位一致，2 类共 +3 笔 spillover -0.2125B（同票跨类型再成交）；top5/big/毕业 0 误伤。post_ab：P-7/P-10/P-8 **approve_land**。
- **P-20261220-11（HHR -12% 硬止损 @5aae38a7，独立包 trading-hhrstop12-ab v1）**：overall ROI 24.27→24.42%（+0.15pt，+0.1427B），4/5 窗（w4 -1.60），recent +0.53pt 2/2，缩量 0，top5/big 0；post_ab **approve_land 但须 Boss 取舍裁定**（ΔROI<minDeltaRoiPt=1、w4 反证、与 P-10 未联合验证）。
- **G-P-20261220-4（peak_dry 8→5 @be64c458）**：overall ROI 24.27→23.27%（-1.00pt），recent -0.46pt，1/5 窗，HHR -4.06pt；post_ab **reject → land_rejected**（分支留档不合并，不再重提）。
- **落定建议**：先合并 combo-cross-type（必须带 base-arms 793a4542 + 7c03fc60；PT285/FP143/SPT6/主包 v175 不变）；P-11 待 Boss 裁定（若落：合并 5aae38a7 + dry-run/部署主包 v176）；实盘切换沿用 25f48868 6 类激活/0.001×4/同钱包（详见 report.md §6.1 与 next-strategy.md §3）。
- **目标达成度**：w0 4.15%→10.86%（越过 10% 目标，距 20% 理想 -9.14pt）；recent 12.26→18.65%；overall 24.27→30.67%。未达瓶颈，下一轮 backlog 候选见 improvement-points/backlog。
- 交付：report.md / improvement-points.json/.md(132条) / next-strategy.md / team/loop.json（set-final needs_boss）/ 提案卡追加 / backlog 与 playbooks 更新。
