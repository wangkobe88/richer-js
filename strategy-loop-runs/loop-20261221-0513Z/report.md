# strategy-loop 本轮报告 · loop-20261221-0513Z（Track B 金狗召回优化）

## 0. 摘要

- **模式**：interactive；范围=**Track B 金狗召回优化**（独立流程）；按用户要求分析近窗 **w0 + w1**。
- **时间/版本**：2026-12-21；anchor=`2026-12-21T05:00:00Z`；main `2f7890f5` / PT289 / FP148 / SPT6 / 主包 v175（w1 深挖时并行会话已部署 T438 卖侧 v176，买侧/FA/激活类型完全一致，见 §1.3）。
- **用户补充要求已落地**：
  1. 近窗代币最高收益率/分类缺失 → 已重跑 w0（16,546 token）与 w1（19,491 token）的 `token_profiles`（bsc-v3，含 `max_change_percent`/category）；之后两窗所有金狗分类均为 `high_mcap`。
  2. **金狗定义收紧**（main `d1a685a4`）：金狗 = 最高涨幅 ≥500% ∧ category 在场且 ∉ `{wash,high_mcap_wash,pump_dump}` ∧ **非快出内盘**（`wss_events(kind=graduation).payload.blockNumber − wss_events(kind=token_create).payload.blockNumber <= 100` 块）。w0 剔除 2 只快出内盘（表弟 49 块 1013.3%、活出个羊 51 块 1083.9%），w1 剔除 10 只（电子羊 50 块、美祥善 22/34 块、量子 20 块、埃隆皇帝 37 块等）；写入 `excluded-fast-graduation.json`。分类缺失（profile 未补全）不列入金狗。
- **基线（当前策略 PT289/FP148）**：335 回合 / 50.75% / ROI **31.16%** / +20.8740B / 成本 67B；w0 37 回合 / 45.95% / ROI 14.11%；w1 57 回合 / 49.12% / ROI 27.48%。完整性：ERROR/因子门异常 0；w2/w3 `WRITE_FAIL=1` 为已知 DB 瞬断（`因子卖出过滤拦截行落库失败（已吞）：fetch failed`，用户已确认不影响结果可接受）；funnel 买信号未匹配/回合未匹配/对账差异全 0。
- **金狗结果（w0+w1）**：
  - w0 54 只：**A 6 / B 26 / C 0 / D3 22 / D4 0**；w1 68 只：**A 13 / B 40 / C 0 / D3 15 / D4 0**；合并 **122 只：A 19 / B 66 / C 0 / D3 37 / D4 0**（地址零重叠；剔除快出内盘 12 只）。
  - **召回候选 = 0**：`recallProposals=[]`、`candidates=[]`；56 个门臂评估 **keep 53 / needs_evidence 3 / exempt_candidate 0 / remove_candidate 0**；6 种形态全部不立项；3 条 `deferredNeedsEvidence` 仅留观察不进 A/B；17 条 `screenedRejectedNearMisses` 留在 `golden-dog-recall-proposals.json`。
  - **A 桶 19 只**：14 胜 5 负（73.68%），ROI **74.02%** / +2.8129B / 成本 3.8B（ex-top1 65.55% / ex-top2 56.97%）；分类 real_capture 1 / sell_leg_truncated 13 / failed_stop_loss_reversal 5。金狗 ATH 不是可达收益：多数被卖腿在最终峰值前截断。
  - **B 桶 66 只**：全部 `primaryGate=fp`；按首信号 primaryArm 主拒族 HHR 48 / 做市 16 / 早买 2；主拒臂 top：`high_hold_60s_band`、`high_hold_peak_dry`、`high_hold_net_buy_negative`、`high_hold_anchor_whale_buy`、`high_hold_ma60_deep_fall`、`mm_double_giant_block`、`mm_notorious_holder`、`mm_fast_block_pull` 等。多数为多臂共拦（仅少数 sole），逐臂全池静态不支持放宽/豁免（包含已三度 A/B reject 的 peak_dry 方向与刚由 T436/T437 落定/否决的臂）。
  - **D3 37 只**：全部 `replayHits=[]`（7 条有效买腿零命中）；活动度类合并 low_activity_longtail 16 / high_activity_spike_ladder 9 / mid_high_pullback 5 / mid_high_steady 3 / low_activity_slow_heat 4；首 60s 明显更冷（w0 D3 首 60s 中位 19.5 笔/2.59 BNB/17.5 钱包/+18.66%，见顶中位 4150.5s）。
- **低 ROI 根因**：两窗合并普通成交（剔除 A 金狗与快出内盘）72 笔仅 +0.4776B / ROI **3.32%**（28/72 胜）；A 金狗占利润 67.3%（成本 20.2%），快出内盘成交 3 只占 21.2%。w0 更极端：A 6 只占 48.0% 利润，剔除快出内盘 活出个羊 +0.3306B（31.7%），剔 A6+Top1 后剩余 30 笔 ROI 仅 3.55%。→ 下一阶段重点不应只盯金狗召回，而是买点质量（尤其 `mm_early_confirm` 近期弱）与卖侧持有/截断。
- **归档约束**：全程无新门控提案、无 A/B 实验、无策略/实盘变更；仅新增金狗定义代码改动（`d1a685a4`）与文档/配置/单测更新（主分支）。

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
- 新金狗定义（main `d1a685a4`）：涨幅 ≥500% ∧ category 在场 ∉ {wash, high_mcap_wash, pump_dump} ∧ 非快出内盘（create→graduation 块跨度 >100）。w0 自然空档：非排除分类毕业票跨度 49/51 块（表弟/活出个羊）→ 下一档 227 块；阈值 100 落在空档。

### 1.3 版本注意事项

- w0 深挖解析策略包 v175；w1 深挖时并行会话已部署 T438（主包 v176：删除 `strong_downtrend_hold` 卖出过滤门、SPT6→SPT7，commit `4fba7ee0`）。`factor-pre-buy-check.js` 零改动、主包买腿仍 7/11、age 并集与 8 个激活类型完全一致，故两窗买信号审计与拦截臂口径可比；w1 买入信号来自基线实验 v175 行，w1 D3 重放使用 v176 买腿（无变化）。

## 2. 金狗分桶与形态结论（w0+w1）

| 桶 | w0 | w1 | 合并 | 说明 |
|---|---:|---:|---:|---|
| A 已买入 | 6 | 13 | **19** | 实际 ROI 74.02%，14 胜 5 负；分类 real_capture 1 / truncated 13 / failed 5 |
| B 门链拒 | 26 | 40 | **66** | 全部 primaryGate=fp；HHR 主拒 48 / 做市 16 / 早买 2（首信号主拒族）；多数多臂共拦 |
| C 过门未成交 | 0 | 0 | 0 | — |
| D3 零信号 | 22 | 15 | **37** | 全部 replayHits=[]；活跃度长尾/高活跃急拉/中高活跃回调等 |
| D4 重放命中未买 | 0 | 0 | 0 | — |
| 总计 | 54 | 68 | **122** | 剔除快出内盘 12 只（w0 2 / w1 10） |

- 两窗地址零重叠；w0 全 high_mcap / flap 52/54 / 16/54 名称含羊/Sheep / 3 只同 max_change 927.0118%；w1 全 high_mcap / flap 59/68 / 13/68 含羊/Sheep；模板/波次集中警告。
- 形态合并：pullback_relaunch 74（A10/B43/D3 21）、steady_climb 15（1/7/7）、fast_ladder 14（4/8/2）、instant_spike 12（4/6/2）、slow_heat 5（0/1/4）、choppy_wave 2（0/1/1）；六形态全部不立项（前轮 GD-SHAPE-1..6 已否证 + 本轮无新机制证据）。
- 逐臂全池静态（audit-0513-w0/w1）: 56 臂评估 keep 53 / needs_evidence 3 / exempt 0 / remove 0；`high_hold_gap90`、`high_hold_thin_turnover`、`mm_recent_block_rise` 仅列 deferredNeedsEvidence；`screenedRejectedNearMisses` 17 条含 `high_hold_60s_band`/`high_hold_peak_dry`/`high_hold_net_buy_negative`/`mm_early_low_exact_sell` 等反证（详细数据见 `findings/golden-dog-recall-proposals.json`）。

## 3. 决策与下一步

- **本轮结论**：金狗召回无满足「原子简单门控 + 全池静态 ex-top1/ex-top2 正 + 跨窗稳健 + 非已否证 + 买点前可得」的候选；**不进入 skeptic A/B、不落定、不改实盘**。
- **低 ROI 主线线索**：
  1. 普通成交（非 A 金狗、非快出内盘）ROI 仅 3.32%，是均值拖累主力；重点回到 Track A 买点质量（`mm_early_confirm` w0 low ROI 等）；
  2. A 金狗 19 只中 13 只被卖腿提前截断 + 5 只止损后反转；卖侧持有/落袋节奏是金狗收益兑现瓶颈（后续可走卖侧分析/loop-sell-analyst）；
  3. D3 37 只触发层盲区（低早期活跃/长时爬升、高活跃急拉、中高活跃回调），与既有类型失配且单窗模板集中，暂不立项，留待更长窗口/更多样本。
- **后续可选**：补 w2~w4 profile 后对 D3 形态做五窗复核；或回到 Track A 针对 `mm_early_confirm`/`high_hold_retail` 继续下轮 pointType 优化；卖侧持有/截断专项可另开 Track。

## 4. 产物索引

- `plan.json`、`analysis.json`、`state.json`、`lead/brief.md`、`lead/status.json`
- `build-profiles-w0.log`、`build-profiles-w1.log`
- `golden-dog-w0/`、`golden-dog-w1/`（golden-dogs.json/csv/report.md/excluded-fast-graduation.json/run.log）
- `golden-block-w0.json`、`golden-block-w1.json`、`golden-shapes-w0.json`、`golden-shapes-w1.json`
- `audit/audit-0513-w0.jsonl.gz`、`audit/audit-0513-w1.jsonl.gz`（已回填 blockedGates/armHits/w/sigGate）
- `findings/golden-dog.json`、`findings/golden-dog-recall-proposals.json`
- `review/golden-dog-deep-dive.md`、`review/golden-dog-recall-shapes.md`、`review/shape-viability-evidence.md`
- `improvement-points.json/.md`、`next-strategy.md`、`team/`
