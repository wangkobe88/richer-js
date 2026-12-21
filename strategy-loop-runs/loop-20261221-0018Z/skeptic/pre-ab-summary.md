# pre_ab 预审汇总（loop-20261221-0018Z）

审查：loop-onchain-skeptic（pre_ab）；基线 PT286 / FP145 / SPT6 / 主包 v175；五窗 385 回合 / 47.53% / ROI 24.84%（w0 53 回合 41.51%/+2.46%，w1 66 回合 46.97%/+27.41%）；弱类型：mm_early_confirm（104 回合 42.31%/ROI 24.56%，recent 27 回合 25.93%/-0.12%）、high_hold_retail（82 回合 56.10%/24.81%，recent 26 回合 53.85%/6.10%）、market_maker_regular_pit（30 回合 40.00%/27.16%，recent 12 回合 41.67%/8.45%）。

审查哲学（2026-12-20 用户裁定）：只挡无法解释的数据趋势/前视/观察键/已否证方向/明确口径与实现错误；薄样本、未置换、缩量、共线、阈值悬崖、右尾依赖等作 flags 与风险披露；机制可解释、事前可得、方向不反的收紧/放宽先进入全局五窗 A/B，误伤再撤。

门控简单性：9 提案全部通过 `assessGateSimplicity`（无 violation；reg-4 与 reg-relax-2 为 2 条件 AND，severity=warn，属允许的同机制证据/判别门；无多条件 OR 复合臂）。

## 一、逐提案裁决

| 提案 | 目标类型 / 改法 | verdict | 关键 flags | 一句理由 |
|---|---|---|---|---|
| `P-20261221-early-1` | mm_early_confirm / A1 tighten | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff, near_big_winner, tail_risk, other:null_failopen_group_recent_weak | 机制可解释（启动无主导峰=均匀派发假活跃），DROP 14/ROI -15.86%/近期 4 回合 -21.19%、top5/big 0；阈值 56.8 距汤圆 56.59 仅 0.21 与近期薄为观察项，允许 A/B。 |
| `P-20261221-early-2` | mm_early_confirm / A1 tighten | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, collinearity, tail_risk, other:same_key_shared_arm_threshold_3_to_1_early_only, other:prior_round_pre_ab_approved_backlogged, other:risk_text_winner_sum_discrepancy_0.060_vs_0.157B, other:wallet_segment_live_lag_residual | 脚本小额多钱包扫单机制清楚（T383）、二值无悬崖、近期 2 回合全亏、top5/big 0；薄样本/4 小赢家 +0.157B/同键共线为观察项，允许 A/B。 |
| `P-20261221-hhr-1` | high_hold_retail / A1 tighten | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, other:4_small_positive_misses_+0.054B, other:mild_collinearity_with_lifetime_count_ratio_arms, other:wallet_segment_activity_ring_live_residual | 高位净卖压派发机制清楚，5/5 窗 DROP 全负、自然阈值 0、邻域 3.83pt 空档、缩量 14.6%、top5/big 0；允许 A/B，本轮首选。 |
| `P-20261221-hhr-3` | high_hold_retail / A1 tighten | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, other:riseConcentrationPct_short_leg_bucket_artifact_caveat, other:only_4_windows_with_drop, other:wallet_segment_activity_ring_live_residual | 慢磨上涨腿缺集中买盘可解释，4/4 命中窗 DROP 负、阈值落空档、大赢家 >=39.32 安全；n=7/近期 2 极薄 + 短腿口径伪影，允许 A/B（留后续）。 |
| `P-20261221-reg-1` | market_maker_regular_pit / A1 tighten | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff, near_big_winner, right_tail_dependence, volume_drop, collinearity, other:cross_type_opposite_T405_rhythm_keep_ge_24.7, other:recent_keep_only_2_rounds | 开盘首买簇主导可解释，DROP 18/30 ROI -9.61%、无大赢家误伤；但缩量 60%/近期 83.3%、近期 keep 仅 2 回合靠右尾、阈值距币安火种 0.5（24.7→24.8 翻正）、跨类型反向证据，允许 A/B 但列备选。 |
| `P-20261221-reg-4` | market_maker_regular_pit / A1 tighten | **approve_for_ab** | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff, near_big_winner, collinearity, other:w0_keep_worse_than_baseline, other:evidence_gate_rationale_inaccurate_full_factors_at_gate, other:gate_simplicity_two_condition_warn, other:recent_drop_winrate_50_weak | 独立买家实体≤14=无散户广度可解释，4/4 命中窗 DROP 负、近期 keep 6 回合 +22.14% vs 8.45%、缩量 40%；阈值距我羊你啊 1 买家/w0 keep 更差/证据门 rationale 不准确/高共线为观察项，允许 A/B。 |
| `P-20261221-hhr-relax-1` | high_hold_retail / A2 relax | **approve_for_ab** | multiple_testing, other:recent_w1_negative, other:single_token_dependency_SOMA_w0, other:mean_dilution_19.49_to_15.14, other:existing_3_condition_arm_threshold_only, other:ex_top2_token_margin_thin_+0.1419B, other:anti_cheat_check_in_ab, other:no_permutation | 冲高枯竭需 ath≥300% 可解释，单阈值落自然空档 259.29–334.8，释放 51 条 sole/42 票（ret300 +8.15%/hyp +0.83B），仍拦 5 条 extreme 全亏；全池均值稀释/w1 负/SOMA 单票为观察项，允许 A/B。 |
| `P-20261221-early-relax-2` | mm_early_confirm / A2 relax | **approve_for_ab** | thin_sample, recent_thin_sample, right_tail_dependence, multiple_testing, other:ex_top3_negative, other:stay_group_all_w1_window_confounded, other:threshold_gap_only_in_sole_30_to_34, other:w1_wide_mfe_monitor_dynamic_exit, other:anti_cheat_check_in_ab, other:no_permutation | 24–30 钱包属健康分散可解释，阈值 24→31 落 sole 空档 30–34，释放 5 条/4 票（hyp +0.716B）仍拦 >=31 的 7 条全 w1 负票；n=5/ex-top3 负/w1 单窗混杂，允许 A/B（留后续）。 |
| `P-20261221-reg-relax-2` | market_maker_regular_pit / A2 exempt | **revise** | thin_sample, recent_thin_sample, multiple_testing, threshold_dense_no_natural_gap, right_tail_dependence, bad_tickets_counterexample, other:ret600_mean_negative, other:prior_backlog_PT2_reject_same_arm, other:null_semantics_condition_mismatch, other:gate_simplicity_two_condition_warn, other:anti_cheat_check_in_ab | 条件文本与 notes 的 null 语义自相矛盾（裸 maxBlockBuyBnb>0.96 会使缺失键 fail-open 豁免），须 revise 统一口径+补单测；数据判别方向成立但坏票/ret600/单票依赖/密集阈值/PT-2 历史须 post_ab 严核。 |

## 二、建议本轮进 A/B 的优先 5 条（按机制+潜在收益+近期窗口排序）

1. **P-20261221-hhr-1**（high_hold_retail 收紧 `tradesNetBuyRatioLongWin <= 0`）：5/5 窗 DROP 全负、近期 3 回合全负、自然符号线 0（距大赢家 QARC +2.86 有 3.83pt 空档）、缩量 14.6%、top5/big 0；HHR 核心前提「高位站住需净买承接」的派发反证，机制最扎实。
2. **P-20261221-hhr-relax-1**（high_hold_retail 放宽 `high_hold_peak_dry` 的 `athVsLaunchPct` 100→300）：最强 A2，自然空档 259.29–334.8、释放 51 条 sole/42 票（ret300 均值 +8.15%、胜率 52.94%、hyp +0.8317B、ex-top2 token +0.1419B、4/5 窗正），仍拦 5 条 ath≥334.8 全亏；全池反事实 combined hyp 3.196→4.028B、胜率 48.78→50.38%（均值稀释 19.49→15.14、w1 −0.095、w0 靠 SOMA 单票已披露）。**与 hhr-1 同 pointType 收紧+放宽不得合并同一处理臂，须两个独立 A/B。**
3. **P-20261221-early-1**（mm_early_confirm 收紧 `postPeakLiqPct >= 56.8`）：弱类型 early 最大损失裁剪——DROP 14 回合 21.43%/-15.86%/-0.444B、近期 4 回合 -21.19%、中间带 [16,56.8) 与 null 全窗均正、top5/big 0；机制（启动无主导峰=均匀派发假活跃）可解释。阈值距汤圆 56.59 仅 0.21（56.59 即 DROP ROI 翻正）为观察项，必要时 post_ab 评估上移至 57.7/60。
4. **P-20261221-reg-4**（market_maker_regular_pit 收紧 `bundledEffBuyers300 <= 14 AND buyCount60s >= 1`）：独立买家广度机制清楚，4/4 有命中窗 DROP 负、缩量 40%/近期 50%（优于 reg-1 的 60%/83.3%）、近期 keep 6 回合 +22.14% vs 基线 8.45%；2 条件 AND 证据门过门控简单性（warn）。观察项：阈值 <=14 距大赢家我羊你啊(15) 仅 1 买家、w0 keep 1 回合 -6.29%、证据门 rationale 对门层全量因子路径不准确（实现说明需更正）。
5. **P-20261221-early-2**（mm_early_confirm 收紧 `microBundleBlockStreak >= 1`）：脚本小额多钱包扫单机制清楚（T383 同源、上一轮 pre_ab 已 approve）、二值切分无阈值悬崖、近期 2 回合全亏、top5/big 0；观察项：薄样本（DROP 11/近期 2）、4 小赢家误伤 +0.157B、与共享臂 mm_micro_bundle_streak(>=3) 同键仅阈值 3→1 共线。与 early-1 仅重叠 3/14，可分别独立 A/B（不得合并同臂）。

**可选 combo**：跨互斥 pointType 同改法可合并——若为节省槽位，可将收紧臂 {hhr-1, reg-4, early-1}（或 early-2 替换 early-1）合并为 tighten combo（必须 perPointType 拆解 + 非目标类型对拍）；同一 pointType 内收紧与放宽（hhr-1 / hhr-relax-1；early-1·early-2 / early-relax-2）绝不合并。

## 三、备选 / 留后续（verdict=approve_for_ab 但不进本轮前 5，或 revise）

- **P-20261221-reg-1**（approve_for_ab，备选）：高潜（DROP 18/30 -9.61%、近期 Δ+103.74pt）但缩量 60%/近期 83.3%、近期 keep 仅 2 回合（BOME/Repeat 右尾）、阈值 25.2 距大赢家 币安火种 24.7 仅 0.5（24.7→24.8 DROP ROI 由 +0.20% 翻 -9.61%）、w0 无 keep、T405 强势做市同类键 keep≥24.7 正向（跨类型反向）、与 reg-4 重叠 10/12；**不得与 reg-4 同轮并上**，若 reg-4 A/B 弱可作下一轮备选。
- **P-20261221-early-relax-2**（approve_for_ab，留后续）：P-7 原子臂 mm_early_holders_crowded 24→31 落 sole 空档 30–34，释放 5 条/4 票（hyp +0.716B，ex-top2 +0.209B）；但 n=5、ex-top3 -1.33%、仍拦 >=31 的 7 条全在 w1 单窗且 ret300 全负（max600 249–349% 需动态卖腿观察）、近期 w0 2 条均值 -1.33%；机制可解释故放行 A/B，证据弱故不进前 5。
- **P-20261221-hhr-3**（approve_for_ab，留后续）：慢磨上涨腿 rc<=34.5 机制可解释、4/4 命中窗 DROP 负、阈值 34.5 落空档 33.52–36.19、大赢家 ≥39.32 安全；但 n=7/近期 2 极薄、riseConcentrationPct 对 <10s 短腿有桶基价伪影（6/7 命中腿长 33–130s、1 例 4.05s）；HHR 本轮已有 hhr-1+hhr-relax-1，留后续单臂。
- **P-20261221-reg-relax-2**（**revise**）：机制可解释（15s 过热中单块大单脉冲 vs 多块分散换手；audit 复核释放 8 条 ret300 +24.27%/胜率 62.5%，仍拦 13 条 mean -37.22%），但提案 `change.condition`（裸 `maxBlockBuyBnb > 0.96`）与 notes（缺失/非有限数不豁免、保持现行拦截）自相矛盾，会诱导实现让缺失键 fail-open 豁免；须按 requiredChanges 统一口径 + 补单测（恰线 0.96/0.961、缺失/null/NaN/Inf→hit=true 仍拦）+ 预注册 A/B 反证（3 条 ret300 ≤−20%：ONE -53.03/bLIGHTNING -64.14/脏大橘 -20.04、mean ret600 -16.04%、recent 仅 w1 无用 +150.05 单票、阈值密集带 0.9529/0.9714、与 T432 P4 同臂、backlog PT-2 同臂否决历史）后再送 A/B。

## 四、纪律与核对说明

- 只读审查：未改 proposals/代码/注册表/台账/库，未执行 git 写，未删实验行；本地复核只读 `audit/audit-0018-w0..w4.jsonl.gz` 与仓库源码，无远程重查询。
- 全部 9 提案的 staticEvidence DROP/KEEP/逐窗/近期/top5/bigWinner/阈值邻域均经 audit 本地逐条复算，除 early-2 risks 文案「4 小赢家合计 +0.060B」（实为 +0.157B，已在裁决披露）外全部吻合。
- 提案里「FP144→FP145 / PT286→PT287」版本写法：当前 main 已是 FP145（020ee69a 老门清理）/PT286，实现时按仓库现行版本递增（如 FP145→FP146）并硬断言。
- 同一 pointType 收紧与放宽绝不合并处理臂；跨类型同改法 combo 须 perPointType 拆解 + 非目标类型对拍；A/B 完整性三条 + 买信号未匹配全 0 照旧。
- 无阻塞（blockers=[]）。
