# 下一阶段策略 · loop-20261221-0513Z（金狗召回优化）

## 本轮结论

- 金狗定义已按用户裁定收紧（main `d1a685a4`）：`wash` / `high_mcap_wash` / `pump_dump` / 分类缺失 / 快出内盘（create→graduation ≤100 块）都不算金狗。
- w0+w1 共 122 只金狗（A 19 / B 66 / D3 37；剔除快出内盘 12 只）；56 个门臂评估：keep 53 / needs_evidence 3 / exempt 0 / remove 0；6 种形态全部不立项；**召回候选 0**，不进入 A/B/落定。
- 低 ROI 根因：合并普通成交 72 笔 ROI 仅 3.32%；A 金狗 19 只占利润 67.3% 且多数被卖腿提前截断（13/19 truncated、5/19 止损后反转）；快出内盘 3 只占 21.2%。

## 下一步建议

1. **优先回到买点质量（Track A）**：聚焦 `mm_early_confirm` / `high_hold_retail` 近期弱类型，结合新五窗基线继续优化；金狗召回没有可做的门放宽/新形态。
2. **卖侧持有/落袋专项**：A 金狗 13/19 被 `sell_leg_truncated`、5/19 `failed_stop_loss_reversal`，是金狗收益兑现主要瓶颈；建议另开卖侧分析任务（`loop-sell-analyst`），不要把它混入买门放宽。
3. **D3 复核留待更多样本**：37 只 D3 全 replayHits=[]，形态分散且两窗模板集中；如需继续，先补 w2~w4 profile + 金狗扫描，再做跨窗形态/触发层复核。
4. 3 条 `deferredNeedsEvidence`（`high_hold_gap90` / `high_hold_thin_turnover` / `mm_recent_block_rise`）仅留观察，不进入 A/B；已否决方向不重提。
5. 实盘维持当前 `76853db3-6310-4a4c-bc8f-f33297fa1519`（PT289/FP148，T437 G1+G3），本轮不动实盘。
