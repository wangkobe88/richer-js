# post_ab 终审汇总（loop-20261220-1355Z）

- 审查者：loop-onchain-skeptic
- 时间：2026-12-20T16:12:38Z
- 范围：5 个提案（P-20261220-7 / P-20261220-10 / P-20261220-8 / P-20261220-11 / G-P-20261220-4）
- 对照：共享 ctl @ base-arms 793a4542（PT284/FP143/SPT6/trading-standard-v1 v175），与旧基线（PT284/FP142，e1b9d2bc）五窗逐位一致：469 回合 / 43.50% / ROI 24.27% / +22.7632 BNB，w0 80/35.00%/4.15%，w1 76/44.74%/20.80%，recent 156/39.74%/12.26%。
- 完整性：20/20 使用窗 RC=0 / ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0；全部 perWindowIntegrity 的 errorCount/writeFailCount/gateExceptionCount/buySignalUnmatched/unmatchedRounds/reconcileMismatchTokens/officialErrors/maxOfficialDiff 全 0，bannerOk=true、statsWritten=true；四套 summary funnel unmatchedBuyTrades/unmatchedRounds/reconcile 全 0。弃用 2 行按红线保留未删（gp4 w1 `50d9d7e9`、p11 w2 `8efa7fa5`，均 WRITE_FAIL=1），已用同窗干净克隆替换（`0afa1548`、`2f9a2650`）。

## 裁决表

| 提案 | 分组/提交 | 版本 | 近期 recent | overall | 目标类型 | 误伤/缩量 | 裁决 | 关键 flags |
|---|---|---|---|---|---|---|---|---|
| P-20261220-7 | combo-cross-type G2 / `7c03fc60` | PT285/FP143/SPT6/v175 | combo +6.39pt（2/2，maxDrop 0）；目标 early_confirm 51→26 回合 -4.96%→+2.62%（+7.58pt） | combo 469→396，49.49%，ROI 30.67%（+6.40pt），+1.5255B，5/5 窗 | mm_early_confirm 157→107（-31.8%），32.48→43.93%，ROI 16.78→30.68%（+13.90pt，+1.2962B），5/5 窗改善 | top5/big/毕业 0；3 笔跨类型溢出 -0.2125B（真实净 +1.0837B）；w0 目标仍 -3.63% | **approve_land** | multiple_testing、collinearity、composite_6_or_in_sample、threshold_cliff_risk、volume_drop_31_8pct、cross_type_spillover_opportunity_cost、post_land_subcondition_attribution_pending、w0_target_roi_still_negative |
| P-20261220-10 | combo-cross-type G2 / `7c03fc60` | PT285/FP143/SPT6/v175 | combo +6.39pt（2/2）；HHR recent 28→25 回合 ROI 4.74→7.40%（+2.66pt），w0 +2.68 / w1 +2.95 | 同上 | high_hold_retail 102→88（-13.7%），52.94→59.09%，ROI 24.72→30.16%（+5.44pt，+0.2654B），5/5 窗改善 | top5/big/毕业 0；静态 DROP 17 vs 引擎 HHR -14（3 回合未移除）；与 P-11 组合未联合验证 | **approve_land** | thin_sample、recent_thin_sample、multiple_testing、wallet_segment_ring_timing、static_drop_17_vs_engine_14、combo_attribution_shared_treatment、interaction_with_P11_untested |
| P-20261220-8 | combo-cross-type G2 / `7c03fc60` | PT285/FP143/SPT6/v175 | combo +6.39pt（2/2）；late_pit recent 7→2 回合 ROI -5.00→+40.94%（+45.94pt） | 同上 | market_maker_late_pit 26→14（-46.2%），50→78.57%，ROI 38.72→78.20%（+39.48pt，+0.1765B）；w0 4→0；5/5 窗 ROI 改善 | top5/big/毕业 0；treatment n=14 / recent n=2 薄样本；w3 净额 -0.1145B（去 1 赢家 2 输家）；T1 正收益被误伤 | **approve_land** | thin_sample、recent_thin_sample、multiple_testing、trigger_dynamics、volume_drop_46pct_type、t1_drop_positive、recent_treatment_n2、combo_attribution_shared_treatment |
| P-20261220-11 | G3 独立 / `5aae38a7`，包 `trading-hhrstop12-ab` v1 (`862410fd`) | PT284/FP143/SPT6 | recent +0.53pt（2/2，maxDrop 0；w0 +0.59/w1 +0.47）；HHR recent ROI 4.74→7.68%（+2.94pt） | 469 回合不变，42.86%，ROI 24.42%（+0.15pt，+0.1427B），4/5 窗正，w4 -1.60pt | high_hold_retail n=102 不变，52.94→50.00%，ROI 24.72→25.42%（+0.70pt，+0.1427B）；w4 类型 -4.12pt/-0.2719B | top5/big/毕业 0；缩量 0；胜率 -0.64pt；共误伤 3 赢家（w3 1、w4 2）；非目标 6 类型逐位一致 | **approve_land（须 Boss 取舍裁定，不可 auto-land）** | thin_sample、recent_thin_sample、multiple_testing、sell_gate_interaction、priority_array_order、below_autoDecision_minDeltaRoiPt、single_window_counterevidence_w4、win_rate_decrease、interaction_with_P10_combo_untested、profit_percent_fire_anchor_live、requires_user_tradeoff_decision |
| G-P-20261220-4 | G1 独立 / `be64c458` | PT284/FP144/SPT6/v175 | recent -0.46pt（1/2；w0 +0.15/w1 -0.83）；HHR recent ROI 4.74→4.09%（-0.65pt） | 469→489（+20，volDrop -4.26%），43.56%，ROI 23.27%（Δ -1.00pt，-0.0013B），1/5 窗改善 | high_hold_retail 102→122（+20），ROI 24.72→20.66%（-4.06pt），新增 20 笔成本 4.0B 净额 -0.0013B | top5/big/毕业 0；非目标 6 类型逐位一致 | **reject** | recent_window_regression、rejected_before、multiple_testing、overall_roi_regression、target_type_roi_regression、added_trades_low_quality、static_hypothesis_not_confirmed、single_window_improved |

## 关键发现与提醒

1. **combo-cross-type（P-7 + P-8 + P-10）**：三臂互斥 pointType，整体 5/5 窗 +6.40pt、recent 2/2 +6.39pt、top5/big/毕业 0、满足 autoDecision 全部门槛。三目标类型均正向（early +13.90pt/+1.2962B；late +39.48pt/+0.1765B；HHR +5.44pt/+0.2654B）。
   - 非目标类型并非全部逐位一致：`mm_early_organic_momentum`（w1 +1 笔）与 `market_maker_regular_pit`（w0/w2 各 +1 笔）各多 1 笔 0.2 BNB 亏损，合计 -0.212489B；经 `spilloverTrades` 核对为 ctl 以 `mm_early_confirm` 成交、被 P-7 新臂拦截后 0.45~1.8s 同票以其它类型/腿再成交（MarsCapy / 能源币 / 汤圆），非资金池耦合；归因 P-7 机会成本后真实净收益约 +1.0837B。`high_momentum_cool_turnover`、`market_maker_rhythm_pit` 五窗逐位一致；normal 两臂 0 成交。
   - P-7 pre_ab 要求的「A/B 后逐子条件命中分布/移除单子条件敏感度」在现有 ab 产物中尚未提供（仅有静态分项各自同向证据）；已写入 P-7 notes/flags 作为落地后必补归因，不阻断落定。
   - P-10 静态 DROP 17 回合 vs 引擎 HHR n -14（w3 少 2、w4 少 1）：3 回合仍留在 HHR 成交中（可能拦后同票其它腿/帧再入），建议后续用信号级 metadata 核对留档。
   - **合入注意**：combo 分支包含 base-arms `793a4542`（三臂实现 FP143）与 `7c03fc60`（三臂 policy 激活 PT285）；合并落 main 必须带完整分支（或依次 cherry-pick 两提交），仅合激活提交会缺臂代码。
2. **P-20261220-11**：实现与提案逐字一致（独立包 v1 仅多 1 卖腿 hhrHardStop12 末位 `sell_22_0`，前 22 腿/主包 v175 不变；非目标 6 类型逐位一致），引擎真实结算与静态首触台阶梯接近（HHR +0.70pt vs 静态 +0.99pt；w4 -0.2719B vs 静态 -0.2456B），机制成立、近期 2/2 正向、缩量 0、top5/big/毕业 0。但 ΔROI +0.15pt < autoDecision.minDeltaRoiPt=1，且 w4 单窗/类型反证（-1.60pt/-4.12pt，砍掉 2 个反弹大赢家）、胜率下降、HHR 慢跌截断 vs 放过反弹赢家的取舍需 Boss 裁定，属交互模式/不可 auto-land。
   - **与 combo 的顺序交互**：P-11 的 A/B 在未启用 P-10 的 HHR 102 回合上测得；若组合先落定，P-10 先移除 14 笔 HHR（2 胜 12 负），P-11 省下的慢跌亏损可能与之重叠，+0.2654B 与 +0.1427B 不可直接相加。建议先落 combo，再用新基线复核 P-11（或联合复验后再决定主包是否并入）。
   - 上线观察：w4 类反弹/长尾窗误止损；sell-gate（high_cap famous_hold/smart_hold/recovery_hold）对 hhrHardStop12 的拦截率；同 priority 0 数组序（profitLockExit 等在前）；实盘 profitPercent 以 fire 价锚 vs 实际成交均价。
3. **G-P-20261220-4**：reject 关闭。overall ROI -1.00pt、recent -0.46pt（1/2）、仅 1/5 窗改善、目标 HHR ROI -4.06pt（新增 20 笔成本 4.0B 净额约 -0.0013B，静态 hyp300 +26.61% 被引擎彻底推翻）；与已否决 GD-P-1(8→4) 同臂同方向且无新机制证据。建议 backlog 标「不落-已否决，不再重提 high_hold_peak_dry 放宽 8→4/8→5」。分支 `be64c458`（FP144）不落定、不合 main。

## 输出文件

- `skeptic/P-20261220-7-post.json`
- `skeptic/P-20261220-10-post.json`
- `skeptic/P-20261220-8-post.json`
- `skeptic/P-20261220-11-post.json`
- `skeptic/G-P-20261220-4-post.json`
