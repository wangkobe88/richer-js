# pre_ab 预审汇总（loop-20261220-1355Z）

基线：`PT284 / FP142 / SPT6 / trading-standard-v1 v175`（commit `e1b9d2bc`），五窗 469 回合 / 43.50% / +22.7632B / ROI 24.27%；
弱类型：`mm_early_confirm`（recent 51 回合 23.53% / ROI -4.96% / -0.5056B）、`market_maker_late_pit`（recent 7 回合 14.29% / -5.00%）、`high_hold_retail`（recent 28 回合 50.00% / ROI +4.74%）。

审查原则（2026-12-20 用户裁定）：只挡完全无法解释的数据趋势 / 前视 / 观察键 / 口径错误 / 已否证方向；`thin_sample`、`recent_thin_sample`、`multiple_testing`、`volume_drop`、`collinearity` 等只作风险 flags，不自动否决；可解释弱腿门控默认 `approve_for_ab`。

## 一、逐提案裁决表

| 提案 | 目标类型 / 类型 | verdict | 关键 flags | 核心原因 |
|---|---|---|---|---|
| P-20261220-7 `mm_early_bad_entry_quality`（6 条 OR） | mm_early_confirm / gate_arm | **approve_for_ab** | multiple_testing, collinearity, composite_6_or_in_sample, threshold_cliff_risk | 最大量弱类型；6 个键均事前可算、各分项独立方向一致（DROP ROI 均负、recent Δ 均正、top5/big 0），全窗 Δ+13.9pt / recent Δ+7.58pt、5/5 窗 DROP 净额负；6 阈值 in-sample 叠门与部分与既有臂/P-12 重叠为风险披露，可先作为单臂 A/B，通过后须补分项归因/消融 |
| P-20261220-8 `mm_late_weak_rebound_pit`（reboundFromLow5sPct <= 14.58） | market_maker_late_pit / gate_arm | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, trigger_dynamics, t1_drop_positive | 机制清晰（坑底未确认承接=接刀）；近期 DROP 5/5 全亏 -23.38%、全窗 KEEP 78.57%/+78.2%、top5/big 0；T1 DROP 静态为正 +10.83% 而效果集中在 T2+（触发动力学风险）；与 P-9 互补不串联；优先于 P-9 |
| P-20261220-9 `mm_late_choppy_pullback_pit`（launchPullbackN >= 18） | market_maker_late_pit / gate_arm | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, trigger_dynamics, volume_drop, collinearity, drop_edge_small, t1_drop_positive | 机制可解释（反复回调=衰竭派发），近期 DROP 5/5 亏损；但全窗 DROP ROI 仅 -2.08%、净省仅 -0.062B 却砍 15/26=57.7% 回合与 4 个赢家，w3/w4 DROP 为正，T1 DROP +6.39%；允许 A/B 但建议 backlog（排在 P-8 之后） |
| P-20261220-10 `high_hold_anchor_whale_buy`（anchor15sMaxBuyBnb >= 0.2943） | high_hold_retail / gate_arm | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, wallet_segment_ring_timing | 机制清晰（单笔大额脉冲拉高、无散户接力）；5/5 窗 DROP 净额负、T1/T2+ 双层均负（-6.17%/-14.97%）、coverage 100%、top5/big 0，近期 Δ+2.66pt，最大大赢家距阈值 +8.5%；近期 DROP 仅 3 回合、事件环写点在钱包段（与既有 HHR 判据同源） |
| P-20261220-11 HHR -12% 首次触达硬止损腿（SELL-2） | high_hold_retail / sell_leg_config | **approve_for_ab** | thin_sample, recent_thin_sample, w4_counterevidence, priority_array_order, sell_gate_interaction, static_first_touch_proxy | 慢跌是 HHR 唯一明确卖侧共性；近期 10 触发 10 saved 0 hurt（+0.2034B/+3.63pt），全窗 +0.2012B；**不违反 T313 续二十三**（HHR 不在 `market-maker-types.js` 做市清单，且遵守逐轮首触发起算）；w4 反证 -0.2456B 误伤 2 赢家、引擎数组序在 profitLockExit 之后、且作为普通卖腿仍过卖出门层（high_cap/mid_cap 在场门可能拦截）须在 A/B 观察 |
| G-P-20261220-4 `high_hold_peak_dry` 8→5（豁免 (5,8]） | high_hold_retail / criterion_change | **approve_for_ab** | rejected_before, multiple_testing, thin_sample, recent_thin_sample, w2_dominated, w1_w4_negative, golden_dog_exit_dependency, tail_risk | 与已否决 GD-P-1(8→4) 切点不同（保留 4~5 干涸带）；机制可解释（5~8% 仍有承接），全信号静态 sole 26 信号/21 票 61.54% 胜/ROI 26.61%/ex-top2 +6.11%，放行金狗 Fsoul/串子；但 w2 占 +1.286B（93%）、w1/w4 负、w0/w1 合计≈0，金狗实际退出可能被卖腿截断（串子/ Fsoul 历史定因），A/B 须以 recent 与真实离场为主判据 |
| P-20261220-12 `mm_early_micro_bundle_single`（microBundleBlockStreak >= 1） | mm_early_confirm / gate_arm | **approve_for_ab** | thin_sample, recent_thin_sample, collinearity, multiple_testing, tail_risk, shadow_subsumes_existing_streak3 | 机制可解释（小额多钱包脚本扫单指纹）；但 early_confirm 已激活共享臂 `mm_micro_bundle_streak`(>=3)，本臂是仅对 early 把阈值 3→1 的激进收紧（旧臂被遮蔽）；近期 DROP 含笑笑牛/PQB/PISS 三个赢家、recent Δ 仅 +1.59pt、KEEP 仍负，与 P-7 可能重叠 → backlog |
| P-20261220-13 `high_hold_top2_holder_thin`（top2HolderCircPct <= 14.10） | high_hold_retail / gate_arm | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, windows_drop_mixed, threshold_near_big_winner, t106_history_different_direction | 机制可解释（无核心持有人托底）；全窗 Δ+7.08pt、近期 Δ+2.10pt、top5/big 0；但 w1/w3 DROP 净额为正、阈值距大赢家夯(14.72,+287%) 仅 4.4%，T106 同键高侧门曾退役（方向相反）→ backlog（先跑 P-10） |

无 `revise` / `reject`。

## 二、推荐本轮 3–5 个 A/B 优先级排序

按「优先用户要求的明显亏损买腿激进修改，兼顾弱类型 HHR / 卖侧 / 金狗误伤」与「单变量纪律」排序：

1. **P-20261220-7 — `mm_early_bad_entry_quality`（mm_early_confirm，买侧组合门控）**
   最大量弱类型（recent n=51、-0.5056B、23.53% 胜率），静态全窗 Δ+13.9pt、近期 Δ+7.58pt、5/5 窗 KEEP 优于基线、top5/big 0；六个子条件每个单独方向一致，是「明显亏损买腿」最直接的激进修改。虽然 6 阈值 in-sample 叠门，机制统一且可解释，先做单臂 A/B 性价比最高。
   A/B 观察项：逐子条件命中分布（哪条实际贡献）；拆单敏感度（若整体通过，post_ab 需评估 6 条件是否可精简/是否存在阈值悬崖）；与既有 `mm_heavy_sell_pressure`/`mm_micro_bundle_streak` 的 sole/联合拦截归因。

2. **P-20261220-10 — `high_hold_anchor_whale_buy`（high_hold_retail，买侧门控）**
   弱类型 HHR 的 aggressive 优先 #1；机制（单笔大额脉冲≠散户分散承接）直观、5/5 窗 DROP 净额负、近期 Δ+2.66pt、T1/T2+ 双层负、100% 覆盖、最大大赢家距线 +8.5%、与 HHR 现有 13 臂无同键重叠；比 P-13 方向更干净（P-13 w1/w3 DROP 为正且距大赢家 4.4%）。只改 HHR policy 一臂，风险可控。
   A/B 观察项：近期 DROP 仅 3 回合，重点关注真实 A/B 的 w0/w1 改善与新增误伤（尤其邻域 0.2907 票）；确认钱包段事件环时序未引起与静态的系统性偏差。

3. **P-20261220-8 — `mm_late_weak_rebound_pit`（market_maker_late_pit，买侧门控）**
   另一弱类型（recent 14.29%/-5.00%）；机制（坑底右侧承接确认前买入=接刀）在三个候选中最聚焦买点质量，近期 DROP 5/5 全亏 -23.38%、全窗 KEEP 仍 +78.2%/78.57% 胜、top5/big 0；仅 12 回合 DROP、保留 14 回合，优于 P-9（砍 57.7% 量、静省仅 0.062B）。
   A/B 观察项：T1 DROP 静态 +10.83%（触发动力学/第一帧风险），看引擎真实触发序与买腿预算变化；绝不与 P-9 串联叠加。

4. **P-20261220-11 — HHR -12% 首次触达硬止损腿（卖侧）**
   本轮唯一卖侧候选且 sell 分析确认 HHR 近期慢跌‘卖晚’（首触 -10% 后中位再拖 79.5s 离场），近期静态 10/10 saved 0 hurt；不改代码机制、仅主包追加一条卖腿，单变量且易回滚；HHR 不在做市清单，不违反 T313 续二十三。w4 反证已知（-0.2456B）但符合近期窗口优先，应由引擎 A/B 裁定。
   A/B 观察项：统计新腿实际发出/成交/被门拦信号数——确认 `profitLockExit`（数组序在前）+卖出门层（high_cap/mid_cap famous/smart/machine 门、recovery_hold）拦截比例；若新腿实际几乎轮不到评估（如 T313x23 faststop 经验），需在报告中做归因，不把‘零效应’误判为规则无效；关注 w4 式先跌后涨赢家误伤。

5. **G-P-20261220-4 — `high_hold_peak_dry` 阈值 8→5（金狗误伤豁免）**
   用户明确要求的金狗误伤分析与修改提案；本轮静态最新证据显示 (5,8] 带 sole 26 信号/21 票 61.54% 胜、ex-top2 +6.11%、释放金狗 Fsoul/串子，且与已否决 GD-P-1(8→4) 切点不同（保留 4~5 干涸带）；机制可解释。因 w2 主导、w1/w4 负、GD-P-1 前科，风险最高，排第 5 且仅给 1 个 A/B 名额。
   A/B 观察项：必须分窗报 w0/w1 与真实引擎离场；核查放行金狗 Fsoul/串子实际 ROI/MFE/exitLeg（串子历史曾止损 A -20% 后反转、Fsoul 可能被 profitLock 截断）；若 recent 改善不达线（w0/w1 任一退化或 ΔROI 不足）即 post_ab reject 关闭。

## 三、留 backlog / 下一轮（不删除）

- **P-20261220-13 `high_hold_top2_holder_thin`**：机制可解释、全窗/近期 Δ 正，但 w1/w3 DROP 净额正、阈值距大赢家夯(14.72,+287%) 仅 4.4%、T106 同键高侧门曾退役；与 P-10 同类型不得叠加，待 P-10 结果后下一轮单独 A/B。
- **P-20261220-9 `mm_late_choppy_pullback_pit`**：近期 5/5 DROP 亏损、机制成立，但全窗 DROP 仅 -2.08%/净省 0.062B 而成交缩量 57.7% 且砍 4 赢家、T1 DROP 为正、与 P-8 高度重叠；待 P-8 结果后下一轮单独评估（绝不与 P-8 串联）。
- **P-20261220-12 `mm_early_micro_bundle_single`**：与既有共享臂 `mm_micro_bundle_streak`(>=3) 同键共线（仅 early 阈值 3→1），近期 DROP 含笑笑牛/PQB/PISS 三赢家、recent Δ 仅 +1.59pt、与 P-7 首波钱包条件可能重叠；待 P-7 结果后下一轮单独 A/B，避免同类型同轮双改、归因不清。

## 四、纪律说明

- 全部提案彼此独立对同一基线（PT284/FP142/SPT6/v175）做单变量五窗 A/B；P-7/P-12 不同轮、P-10/P-13 不同轮、P-8/P-9 不串联。
- 所有 A/B 需完整三条 + 买信号未匹配全 0，并优先报 recent（w0/w1）与逐窗；`thin_sample`/`multiple_testing`/`volume_drop` 等 flags 已写入各裁决 JSON，post_ab 按预注册标准与反证独立裁定。
- 本轮 skeptic 只写 `skeptic/*.json` 与本文件，未改任何代码/包/注册表/台账/库，未执行 git 写操作。
