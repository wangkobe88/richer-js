# strategy-loop 本轮报告 · loop-20261221-0513Z（Track B 金狗召回优化）

## 0. 摘要

- **模式**：interactive；范围=**Track B 金狗召回优化**（独立流程）；分析近窗 **w0 + w1**。
- **时间/版本**：2026-12-21；anchor=`2026-12-21T05:00:00Z`；main `2f7890f5` / PT289 / FP148 / SPT6 / 主包 v175（w0/w1 深挖重跑时并行会话已部署 T438 卖侧 v176；`factor-pre-buy-check.js` 零改动、主包买腿仍 7/11、age 并集与 8 个激活类型一致，两窗口径可比）。
- **用户补充要求已落地**：
  1. 近窗代币最高收益率/分类缺失 → 重跑 w0（16,546 token）与 w1（19,491 token）`token_profiles`（bsc-v3）；补齐后两窗金狗分类均为 `high_mcap`。
  2. **金狗定义收紧 + 修正**（`c76a1271` / `0c865b46`）：金狗 = 最高涨幅 ≥500% ∧ category 在场且 ∉ `{wash,high_mcap_wash,pump_dump}` ∧ **非「<4 块极速出内盘」**。**仅** `token_create` 块 → `graduation` 块跨度 **`< 4` 块** 不算金狗；**4~100 块当然算金狗**（用户 2026-12-21 修正）。w0 剔除 0 只、w1 剔除 0 只（表弟 49 块、活出个羊 51 块等 12 只 4~100 块毕业票均计入）。
- **基线（PT289/FP148）**：335 回合 / 50.75% / ROI **31.16%** / +20.8740B / 成本 67B；w0 37 回合 / 45.95% / ROI 14.11%；w1 57 回合 / 49.12% / ROI 27.48%。完整性：ERROR/因子门异常 0；w2/w3 `WRITE_FAIL=1` 为已知 DB 瞬断（`因子卖出过滤拦截行落库失败（已吞）：fetch failed`，用户已确认不影响结果可接受）；funnel 四项全 0。
- **金狗结果（修正后）**：
  - w0 **56 只**：A 7 / B 26 / C 0 / D3 23 / D4 0；w1 **78 只**：A 15 / B 43 / C 0 / D3 20 / D4 0；合并 **134 只：A 22 / B 69 / C 0 / D3 43 / D4 0**（地址零重叠；`<4 块`剔除 0 只）。
  - **召回候选仍为 0**：`recallProposals=[]`、`candidates=[]`；57 条拦金狗臂评估 **keep 54 / needs_evidence 3 / exempt_candidate 0 / remove_candidate 0**；6 形态全部不立项；3 条 deferredNeedsEvidence 仅观察不进 A/B；18 条 screenedRejectedNearMisses。
  - **A 桶 22 只**：17 胜 5 负，ROI **84.08%** / +3.6997B / 成本 4.4B（ex-top1 77.30% / ex-top2 70.60%）；分类 sell_leg_truncated 16 / failed_stop_loss_reversal 5 / real_capture 1。分窗：w0 A7 ROI 59.38%（6/7，+0.8313B）；w1 A15 ROI 95.61%（11/15，+2.8684B）。
  - **B 桶 69 只**：全部 `primaryGate=fp`；按首信号 primaryArm 主拒族 HHR 48 / 做市 19 / 早买 2；多数多臂共拦；逐臂全池静态不支持放宽/豁免。
  - **D3 43 只**：全部 `replayHits=[]`（7 条有效买腿零命中）；活跃度类 low_activity_longtail 16 / high_activity_spike_ladder 15 / mid_high_pullback 5 / low_activity_slow_heat 4 / mid_high_steady 3。
- **新增回 12 只（4~100 块毕业票）**：A 3（活出个羊 w0 +165.28%、量子 w1 +131.68%、埃隆皇帝 w1 +146.46%，均 instant_spike）/ B 3（埃隆· w1 sole `mm_dev_partial_sell`；美绵绵祥绵绵善绵绵 w1 primary `mm_notorious_holder` 多臂共拦；Capybara w1 primary `mm_fast_block_pull`/`dev_unwound`/`mm_double_giant_block` 多臂共拦）/ D3 6（表弟、电子羊、美祥善×2、YZ、K线上羊）。新增票未产生跨窗一致候选：`mm_dev_partial_sell` 全池 sole n=4 ROI +30.47%/ex-top2 −53.09%（旧样本集中）；`dev_unwound` 全池 sole n=2 全负（w0 −62.65%、w1 −65.09%）。
- **低 ROI 根因**：合并 94 回合 ROI 22.22%；A 金狗 22 只占利润 **88.6%**；普通池 72 笔仅 +0.4776B / ROI **3.32%**（28/72 胜）。→ 下一阶段重点不在继续放宽金狗相关门，而在买点质量（尤其 `mm_early_confirm` 近期弱）与卖侧持有/截断（A 桶 16/22 truncated + 5/22 failed）。
- **归档约束**：无新门控提案、无 A/B 实验、无策略/实盘变更；仅金狗定义代码改动（`c76a1271` / `0c865b46`）与文档/配置/单测更新。

## 1. 基线、定义与数据口径

### 1.1 五窗基线（PT289/FP148）

| window | n | 胜率% | ROI% | 净额B |
|---|---:|---:|---:|---:|
| w0 | 37 | 45.95 | 14.11 | +1.0442 |
| w1 | 57 | 49.12 | 27.48 | +3.1331 |
| w2 | 83 | 46.99 | 19.37 | +3.2162 |
| w3 | 88 | 59.09 | 53.62 | +9.4368 |
| w4 | 70 | 48.57 | 28.88 | +4.0437 |
| **合计** | **335** | **50.75** | **31.16** | **+20.8740** |

### 1.2 profile 补齐与金狗定义

- w0 profile：16,546 token（low_activity 14592 / low_quality 1385 / wash 236 / normal 130 / quality 106 / high_mcap 92 / pump_dump 3 / high_mcap_wash 2）。
- w1 profile：19,491 token（low_activity 16476 / low_quality 2240 / wash 355 / normal 181 / quality 122 / high_mcap 108 / pump_dump 9）。
- 金狗定义：涨幅 ≥500% ∧ category 在场 ∉ `{wash, high_mcap_wash, pump_dump}` ∧ 非 `<4 块`极速出内盘（`token_create` 块 → `graduation` 块跨度 `< 4` 块；4~100 块算金狗）。分类缺失不算；w0/w1 深挖均使用 v176 买腿口径（T438 仅卖侧变更，买腿/FA/激活类型一致）。

## 2. 金狗分桶与形态结论（w0+w1，修正口径）

| 桶 | w0 | w1 | 合并 | 说明 |
|---|---:|---:|---:|---|
| A 已买入 | 7 | 15 | **22** | 实际 ROI 84.08%，17/22 胜；truncated 16 / failed 5 / real_capture 1 |
| B 门链拒 | 26 | 43 | **69** | 全部 primaryGate=fp；HHR 48 / 做市 19 / 早买 2 |
| C 过门未成交 | 0 | 0 | 0 | — |
| D3 零信号 | 23 | 20 | **43** | 全部 replayHits=[]；活跃度长尾/高活跃急拉/中高活跃回调等 |
| D4 重放命中未买 | 0 | 0 | 0 | — |
| 总计 | 56 | 78 | **134** | `<4 块`剔除 0 只；两窗地址零重叠 |

- 形态合并：pullback_relaunch 74（A10/B43/D3 21）、steady_climb 15（1/7/7）、fast_ladder 14（4/8/2）、instant_spike 24（7/9/8）、slow_heat 5（0/1/4）、choppy_wave 2（0/1/1）；六形态全部不立项（前轮 GD-SHAPE-1..6 已否证 + 本轮无新机制证据）。
- 逐臂全池静态（audit-0513-w0/w1）：57 臂评估 keep 54 / needs_evidence 3 / exempt 0 / remove 0；deferredNeedsEvidence 3 条（`high_hold_gap90`、`high_hold_thin_turnover`、`mm_recent_block_rise`）；18 条 near-misses 反证见 `findings/golden-dog-recall-proposals.json`。
- 模板/波次集中警告：w0 56 只全 high_mcap、flap 53/56?（详见 findings）；w1 78 只全 high_mcap、flap 多数；名称含羊/Sheep 及同模板曲线集中，泛化须保守。

## 3. 决策与下一步

- **本轮结论**：金狗召回无满足「原子简单门控 + 全池静态 ex-top1/ex-top2 正 + 跨窗稳健 + 非已否证 + 买点前可得」的候选；**不进入 skeptic A/B、不落定、不改实盘**。
- **低 ROI 主线线索**：
  1. 普通成交 72 笔 ROI 仅 3.32%，是均值拖累主力；重点回到 Track A 买点质量（`mm_early_confirm` 近期弱等）；
  2. A 金狗 22 只中 16 只被卖腿提前截断 + 5 只止损后反转；卖侧持有/落袋专项是金狗收益兑现瓶颈；
  3. D3 43 只触发层盲区，与既有类型失配且模板集中，暂不立项，留待更多窗口/样本。

## 4. 产物索引

- `plan.json`、`analysis.json`、`state.json`、`lead/brief.md`、`lead/status.json`
- `build-profiles-w0.log`、`build-profiles-w1.log`
- `golden-dog-w0/`、`golden-dog-w1/`（修正口径 golden-dogs.json/csv/report.md/excluded-fast-graduation.json/run.log）
- `golden-block-w0.json`、`golden-block-w1.json`、`golden-shapes-w0.json`、`golden-shapes-w1.json`
- `audit/audit-0513-w0.jsonl.gz`、`audit/audit-0513-w1.jsonl.gz`
- `findings/golden-dog.json`、`findings/golden-dog-recall-proposals.json`
- `review/golden-dog-deep-dive.md`、`review/golden-dog-recall-shapes.md`、`review/shape-viability-evidence.md`
- `improvement-points.json/.md`、`next-strategy.md`、`team/`
