# 下一阶段策略 · loop-20261221-0513Z（金狗召回优化）

## 本轮结论

- 金狗定义已按用户裁定收紧并修正（main `c76a1271`/`0c865b46`）：`wash` / `high_mcap_wash` / `pump_dump` / 分类缺失 / `<4 块`极速出内盘不算金狗；4~100 块算金狗。
- w0+w1 共 134 只金狗（A 22 / B 69 / D3 43；`<4 块`剔除 0 只）；57 个门臂评估：keep 54 / needs_evidence 3 / exempt 0 / remove 0；6 种形态全部不立项；**召回候选 0**，不进入 A/B/落定。
- 低 ROI 根因：合并 94 回合 ROI 22.22%；A 金狗 22 只占利润 88.6%（truncated 16 + failed 5）；普通池 72 笔仅 ROI 3.32%。

## 下一步建议

1. **优先回到买点质量（Track A）**：聚焦 `mm_early_confirm` / `high_hold_retail` 近期弱类型，继续优化。
2. **卖侧持有/落袋专项**：A 金狗 16/22 被卖腿截断、5/22 止损后反转，是金狗收益兑现主要瓶颈；建议另开 `loop-sell-analyst` 专项。
3. **D3 复核留待更多样本**：43 只 D3 全 replayHits=[]，活跃度长尾/急拉/回调分散；如继续可补 w2~w4 profile 后做跨窗形态复核。
4. 3 条 deferredNeedsEvidence（`high_hold_gap90` / `high_hold_thin_turnover` / `mm_recent_block_rise`）仅留观察；18 条 near-miss 反证已留档。
5. 实盘维持 `76853db3-6310-4a4c-bc8f-f33297fa1519`（PT289/FP148，T437 G1+G3），本轮不动实盘。
