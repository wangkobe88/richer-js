# strategy-loop 本轮报告 · loop-20261221-0018Z

## 0. 摘要

- **模式**：interactive；本轮范围=**Track A 已有 pointType 优化**（A1 收紧 + A2 误伤/放宽/拆门；用户要求本轮聚焦已有 pointType，不启用 Track B 金狗召回）。
- **时间**：2026-12-21（UTC）；anchor=`2026-12-21T00:00:00Z`（按用户裁定基于当前时间重建五窗）。
- **基线版本**：commit `151f4740`，PT286 / FP144 / SPT6 / 主包 trading-standard-v1 v175。
- **本轮后续期间并行落定 T435**（与 A/B 无交互）：T429 两类型默认激活 PT286→PT287（FP145 不变）+ 实盘切换 8 类 `3600998a`（见台账 T435）。
- **基线**：385 回合 / 胜率 47.53% / ROI 24.84% / 净 +19.1232B / 成本 77B。
- **KPI（2026-12-21 用户裁定）**：pointType 改进任务 KPI = 近窗尤其 **w0 ROI ≥10% 达标、≥20% 理想**；基线 w0 ROI 2.46%，G1 combo w0 ROI 5.31%（+2.85pt），**仍未达 10% 目标（差 4.69pt）**，下一轮继续聚焦 w0。
- **A/B 结论**：
  - **G1 combo（early-1 + hhr-1 + reg-4 @1ba5eb4f）**：348 回合 / 49.43% / ROI **28.86%**（ΔROI **+4.02pt**，+0.9642B，缩量 9.61%，**5/5 窗改善**，recent +3.61pt 2/2，top5/big/毕业 0）；三个目标类型全正。**post_ab 三提案全部 approve_land（待 Boss 落定）**。
  - **G2 single（early-2 @6674cb49）**：374 回合 / 47.86% / ROI 25.83%（**ΔROI +0.99pt < 1pt 自动门槛**，+0.195B，3/5 窗，recent +0.61pt 1/2）；目标 early +3.95pt；post_ab approve_land 但标记 **requires_user_tradeoff_decision / 不可自动落定**。
  - **G3 single（hhr-relax-1 @d8c8e8fe）**：427 回合 / 47.78% / ROI 23.14%（**ΔROI −1.70pt**，1/5 窗，recent −0.46pt，量增 10.91%）；post_ab **reject → land_rejected**。

## 1. 五窗基线

# 基线明细（PT286/FP144/SPT6/v175；anchor 2026-12-21T00:00Z）

| window | n | 胜率% | ROI% | 净额B |
|---|---:|---:|---:|---:|
| w0 | 53 | 41.51 | 2.46 | +0.2612 |
| w1 | 66 | 46.97 | 27.41 | +3.6177 |
| w2 | 82 | 45.12 | 17.51 | +2.8719 |
| w3 | 112 | 55.36 | 40.11 | +8.9841 |
| w4 | 72 | 43.06 | 23.53 | +3.3883 |

| pointType | n | 胜率% | ROI% | 净额B | recent n | recent 胜率% | recent ROI% | recent 净额B |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| mm_early_confirm | 104 | 42.31 | 24.56 | +5.1081 | 27 | 25.93 | -0.12 | -0.006725 |
| mm_early_organic_momentum | 120 | 44.17 | 18.65 | +4.4763 | 46 | 50 | 33.49 | 3.081322 |
| high_hold_retail | 82 | 56.1 | 24.81 | +4.0685 | 26 | 53.85 | 6.1 | 0.317098 |
| market_maker_late_pit | 12 | 75 | 87.6 | +2.1024 | 2 | 50 | 40.94 | 0.163772 |
| market_maker_regular_pit | 30 | 40 | 27.16 | +1.6296 | 12 | 41.67 | 8.45 | 0.202829 |
| high_momentum_cool_turnover | 30 | 53.33 | 21.17 | +1.2699 | 4 | 75 | 24.84 | 0.198692 |
| market_maker_rhythm_pit | 7 | 42.86 | 33.46 | +0.4684 | 2 | 0 | -19.52 | -0.078092 |

## 弱类型分窗

### mm_early_confirm（104 回合 / 42.31% / ROI 24.56% / +5.1081B）

| window | n | wins | 胜率% | ROI% | 净额B |
|---|---:|---:|---:|---:|---:|
| w0 | 15 | 3 | 20 | -5.94 | -0.1783 |
| w1 | 12 | 4 | 33.33 | 7.15 | +0.1716 |
| w2 | 16 | 6 | 37.5 | 4.86 | +0.1556 |
| w3 | 41 | 27 | 65.85 | 55.85 | +4.5796 |
| w4 | 20 | 4 | 20 | 9.49 | +0.3797 |

### high_hold_retail（82 回合 / 56.1% / ROI 24.81% / +4.0685B）

| window | n | wins | 胜率% | ROI% | 净额B |
|---|---:|---:|---:|---:|---:|
| w0 | 15 | 8 | 53.33 | 1.18 | +0.0353 |
| w1 | 11 | 6 | 54.55 | 12.81 | +0.2818 |
| w2 | 15 | 7 | 46.67 | 23.15 | +0.6945 |
| w3 | 21 | 12 | 57.14 | 26.8 | +1.1258 |
| w4 | 20 | 13 | 65 | 48.28 | +1.9311 |

### market_maker_regular_pit（30 回合 / 40% / ROI 27.16% / +1.6296B）

| window | n | wins | 胜率% | ROI% | 净额B |
|---|---:|---:|---:|---:|---:|
| w0 | 5 | 2 | 40 | -5.61 | -0.0561 |
| w1 | 7 | 3 | 42.86 | 18.49 | +0.2589 |
| w2 | 4 | 2 | 50 | 35.51 | +0.2841 |
| w3 | 10 | 2 | 20 | 11.6 | +0.2319 |
| w4 | 4 | 3 | 75 | 113.85 | +0.9108 |



### 漏斗与对账

五窗 BUY 信号/成交与对账：

| 窗口 | BUY 信号 | 成交信号 | unmatchedBuyTrades | unmatchedRounds | reconcile mismatchTokens | officialErrors |
|---|---:|---:|---:|---:|---:|---:|
| w0 | 677 | 53 | 0 | 0 | 0 | 0 |
| w1 | 1111 | 66 | 0 | 0 | 0 | 0 |
| w2 | 1229 | 82 | 0 | 0 | 0 | 0 |
| w3 | 1611 | 112 | 0 | 0 | 0 | 0 |
| w4 | 1038 | 72 | 0 | 0 | 0 | 0 |

五窗回测完整性：全部 `RC=0, ERROR=0, WRITE_FAIL=0, GATE_EXC=0`，引擎横幅 PT286/FP144/v175。

## 2. 健康检查与 Track A 双流程

弱类型（analysis.json `weakPointTypes`）：

| pointType | 全窗 n / 胜率 / ROI / 净额 | recent(w0+w1) n / 胜率 / ROI / 净额 | 原因 |
|---|---|---|---|
| mm_early_confirm | 104 / 42.31% / 24.56% / +5.1081B | 27 / 25.93% / -0.12% / -0.0067B | recent(w0/w1) roiPct -0.12 < 15; recent(w0/w1) winRatePct 25.93 < 30 |
| high_hold_retail | 82 / 56.1% / 24.81% / +4.0685B | 26 / 53.85% / 6.1% / +0.3171B | recent(w0/w1) roiPct 6.1 < 15 |
| market_maker_regular_pit | 30 / 40% / 27.16% / +1.6296B | 12 / 41.67% / 8.45% / +0.2028B | recent(w0/w1) roiPct 8.45 < 15 |

派发产物（A1/A2 双流程均必交且已完成）：

| 类型 | A1 收紧 findings | 关键覆盖 | A2 误伤/放宽 findings | 关键覆盖 |
|---|---|---|---|---|
| mm_early_confirm | `findings/pointtype-mm_early_confirm.json/.md` | 348 键=292 扫描+56 排除；factorReview 292；improvementIdeas 321；候选 4 | `findings/pointtype-injury-mm_early_confirm.json/.md` | 28 激活臂+BP隐门+12触发子句=41 项全 verdict；候选 3 |
| high_hold_retail | `findings/pointtype-high_hold_retail.json/.md` | 360 键=316 扫描+44 排除；factorReview 316；improvementIdeas 228；候选 5 | `findings/pointtype-injury-high_hold_retail.json/.md` | 14 激活臂+BP隐门+13触发子句=28 项；候选 3 |
| market_maker_regular_pit | `findings/pointtype-market_maker_regular_pit.json/.md` | 274/274 scanned 键覆盖；improvementIdeas 288；候选 5 | `findings/pointtype-injury-market_maker_regular_pit.json/.md` | 24 激活臂+12触发子句+BP隐门全覆盖；候选 2 |

- 全信号审计：五窗 5666 条 BUY 信号（被拦 5281 / 成交 385 / 59 门臂）；`findings/gate-injury.json/.md` 与三弱类型分文件已生成。
- Track B 金狗召回本轮未启用（按用户「已有 pointType 优化」范围）。

## 3. 候选与提案

### 3.1 送入 pre_ab 的 9 个提案（逐条：因子含义 / 改法含义 / skeptic 裁决理由）

**P-20261221-hhr-1 · 高点站住新增显式激活臂 high_hold_net_buy_negative（最近100笔主趋势净买比 <= 0 拒）**（gate_arm / track=existing_pointtype_improvement / direction=add_gate_arm / target=high_hold_retail）

- **因子含义**：tradesNetBuyRatioLongWin = 最近 100 笔主趋势成交里 (Σ买BNB − Σ卖BNB) ÷ Σ买BNB × 100（T88 尾窗，来自 FA 活动事件环；环空=null→fail-open；尾窗全卖=-100 有证据零值）。<=0 表示卖额已≥买额（净卖压压倒买盘），正值表示净买入仍占优；值只反映实时资金净流，不依赖未来信息。
- **改法含义**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_net_buy_negative（tradesNetBuyRatioLongWin 为有限数且 <= 0 时 hit）；point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别（dumping）。仅 high_hold_retail 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、不改主包触发腿与类型判据。拦掉「高位已被净卖出派发、靠短时反抽触发的买点」，放过净买入仍占优而站住的票。
- **机制**：高点站住（high_hold_retail）的核心前提是「拉升后长时间站住高位、散户/名单钱包持续承接」。买点前最近 100 笔主趋势成交里卖额已经 ≥ 买额（净买比 <= 0），说明这段高位横住其实是被派发：早盘低位获利盘/做市方在高位持续卖出，而买盘只是被近 5 秒翻正（chg5Pct>=0）或 anchorTickIsBuy==1 吸引来的零散接盘。买点后没有足够净买接力，12 个 DROP 回合里 8 个被 downtrendStopA、1 个 downtrendStopF、3 个 stallStop 截断，无毕业/大右尾（bigWinnerDrop=0/top5Drop=0）。谁在卖=低位筹码持有者/做市方；谁在买=被短时反抽吸引的追高散户；为什么可事前识别=fire 帧 FA 活动事件环即可算 100 笔尾窗净买比，零新 FA 键；与 HHR 现行 14 条激活臂无同键重叠（tradesNetBuyRatioLongWin 在其它类型/历史门臂中曾以 <=50 宽阈值使用〔mm_heavy_sell_pressure 旧口径〕；HHR 未引用，本臂 <=0 是「净卖压」独立窄档）。
- **skeptic pre_ab**：`approve_for_ab`；flags=['thin_sample', 'recent_thin_sample', 'multiple_testing', 'other:4_small_positive_misses_+0.054B', 'other:mild_collinearity_with_lifetime_count_ratio_arms', 'other:wallet_segment_activity_ring_live_residual']
- **skeptic 理由**：支持证据（audit 复核逐位吻合）：HHR 基线 82 回合 56.10%/ROI 24.81%，近期 26 回合 53.85%/6.10%；tradesNetBuyRatioLongWin<=0 DROP 12 回合 33.33%/-12.23%/-0.293591B（4 小赢：红太狼 +0.009、似狼不是羊 +0.007、熊走 +0.017、Desk +0.021，合计 +0.054B），KEEP 70 回合 60.00%/+31.16%/+4.36207B；逐窗 DROP ROI w0 -12.04%(2) / w1 -30.79%(1) / w2 -22.65%(1) / w3 -6.73%(5) / w4 -11.87%(3) → 5/5 窗负；近期 DROP 3 回合 33.33%/-18.29%/-0.109744B，近期 KEEP 23 回合 56.52%/+9.28%（vs 基线 6.10%，+3.18pt）；top5Drop=0、bigWinnerDrop=0；缩量 14.6%。阈值 0 为自然符号线，audit 邻域复核：-10..10 内仅 帅戈 -9.57/红太狼 -6.79/羊币 -1.17/Desk -0.97（+0.021）与 QARC +2.86（+0.268）等，QARC 大赢家与线间有 (−0.97, 2.86) 3.83pt 空档；82 回合无 null（HHR 龄≥180s 活动环非空），null/缺键 fail-open 方向安全。门控简单性：assessGateSimplicity 结果 ok（conditionCount=1，原子单因子单阈值；注意 condition 字段带中文 null 说明括号，实现按臂函数有限数守卫，不应直接作为字符串条件求值）。机制与因子口径逐字核对一致（最近 100 笔净卖压=派发），属于 HHR「站住高位需持续承接」核心前提，非前视、非观察键、非市场截面。风险披露：①DROP n=12/近期 n=3 偏薄，近期 Δ 由 3 回合构成；②4 张正收益小票被误伤合计 +0.054B（最大 +10.29%）；③与既有 HHR 臂不共用该键（high_hold_sell_tick_heavy 为全生命周期买笔数占比、act90_heavy 为 90s 成交额，属同主题轻度共线，不构成同键）；与其它类型 mm_heavy_sell_pressure（<=50 且 curVs>110）口径不同；④候选置换 p=0.001 为候选级未做全族 max-stat 校准（in-sample 线索），五窗引擎 A/B 定生死；⑤活动环写点在钱包段，实时两阶段喂食下有既有残差（与 mm_heavy_sell_pressure 同源），回测/实时差异以 A/B 与实盘前向为准。结论：5/5 窗 DROP 负、近期方向负、无右尾误伤、自然阈值、机制可解释且事前可得 → approve_for_ab，为本轮最优先 A/B 候选之一。

**P-20261221-hhr-relax-1 · high_hold_peak_dry 放宽 athVsLaunchPct 阈值 100→300（仅拦 ATH≥300% 的冲高枯竭票；自然空档 259.3–334.8）**（criterion_change / track=existing_pointtype_injury_relax / direction=relax / target=high_hold_retail）

- **因子含义**：athVsLaunchPct：历史最高价相对发行价地板（floorLaunchPriceBnb）的涨幅百分比（FA 键；100=2×发行价，300=4×发行价；买点 fire 帧可得，as-of 严格≤fire；无前视、零新键）。postPeakLiqPct：峰后各秒成交额中位/峰值秒成交额×100（≤8=峰后流动性缩水到峰值 <8%）。relTrades60s：买点前 60s 可靠成交笔数（≤25=近期交易稀疏）。
- **改法含义**：只改 factor-pre-buy-check.js 的阈值常量 HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT 100→300（手写 condition 文本/单测镜像同步）；不改 policy 激活清单、不改主包触发腿、不改其他两条件。净效果：放行 51 个 sole 被拦信号（42 票）中 ath 100–300% 的票；仍拦 5 个 sole 信号（ath≥334.8%：ZODIPAD 334.8 / united 442.7 / BNBHolder 652.2 / Devbuy 833.9 / JELLY 855.3）；524 个 multi 信号仍被其他臂拦截。
- **机制**：high_hold_retail 的定位=拉升后长时间站住市值底线、非快拉接盘的散户票。high_hold_peak_dry 的机制是「冲高后流动性缩水」（postPeakLiqPct≤8%）+ 近 60s 交易稀疏（relTrades60s≤25）。但第三子句 athVsLaunchPct≥100% 仅要求历史最高较发行价 ≥2 倍——这恰是该类型本该交易的「已拉升」状态；把 2–3 倍、流动性偏薄但仍在高位站住的票一律拒掉，误杀核心目标形态。真正「冲高后枯竭」需要显著冲高：ath≥300%（历史最高较发行价 +300%=4×）才配「冲高」；100–300% 的站住票是承接/整理。放宽到 300 后仍拦截 ath≥300% ∧ 流动性≤8% ∧ 60s≤25 笔的极端枯竭高位票。
- **skeptic pre_ab**：`approve_for_ab`；flags=['multiple_testing', 'other:recent_w1_negative', 'other:single_token_dependency_SOMA_w0', 'other:mean_dilution_19.49_to_15.14', 'other:existing_3_condition_arm_threshold_only', 'other:ex_top2_token_margin_thin_+0.1419B', 'other:anti_cheat_check_in_ab', 'other:no_permutation']
- **skeptic 理由**：支持证据（audit 复核逐位吻合）：HHR 全池 2389 信号/2307 被拦/82 成交（基线 56.10%/24.81%，近期 26 回合 53.85%/6.10%）；high_hold_peak_dry sole 56 条（满足 postPeakLiqPct<=8 ∧ relTrades60s<=25），ath 分布 [100,300) 51 条、【300,334.8) 1 条 334.8、【>334.8】4 条（442.7/652.18/833.89/855.29）；释放 51 条/42 票：mean ret300 +8.15%、median +2.84%、胜率 52.94%、hyp +0.8317B、mean max600 42.01%、max600>=100 4 条、worst min600 −52.53%、ex-top1 sig +0.5789B / ex-top2 sig +0.346B / ex-top2 token +0.1419B（SOMA 0.486、BurnBall 0.204 两票）；逐窗 hyp300 w0 +0.4892 / w1 −0.0952 / w2 +0.1314 / w3 +0.2413 / w4 +0.065 → 4/5 窗正；仍拦 5 条全亏（mean ret300 −21.29%、win 0/5，ath 均在 334.8~855.29）。全池反事实（2389 HHR 信号）：executed 82 静态均值 19.49%/win 48.78% + released 51 → combined 133 回合 均值 15.14%（稀释 −4.35pt）/ median 0.4% / win 50.38%（+1.60pt）/ hyp 4.0279B（vs 3.1961B，+0.8317B）；combined ex-top2 token hyp 1.9906B / mean 7.60% / win 49.62%；combined 逐窗 w1 mean −1.49%（w0 +9.82%、w2 +10.32%、w3 +8.54%、w4 +39.99%）；combinedRecent 43 信号 hyp 0.3919B / mean 4.56% / win 51.16%。阈值选在自然空档 259.29~334.8（取 300，距两端 40.7/34.8），全空档内等价。机制核对：peak_dry 定位=冲高后流动性缩水，原 ath>=100 仅要求 2× 发行价，与「冲高」定义不匹配且把 100–300% 高位站住承接票误杀；T317 续七立法时静态/四对象池命中 114 票 ROI +1.4%——但当前新五窗 sole 复核释放组 static 正。台账核对：G-P-20261220-4 / GD-P-1 否决的是 postPeakLiqPct 8→5 / 8→4（不同子句/不同机制，未重提）；T400 NEW4 HHR 分析记录 athVsLaunchPct>=200 为正向桶（24 票 54% +1.499B），与放宽方向一致；T432 P4 等其它 HHR 臂不受影响。门控简单性：提案 change.condition 为单阈值 atom（assessGateSimplicity ok conditionCount=1）；被改臂本身是既有 3 条件 AND 旧臂（非新增复合臂、仅改一阈值，不违反「不得新增 legacy 复合门」红线，但须坦诚这是既有 3 条件臂，非新原子臂）。风险披露：①w1 负 —— 释放 9 条 w1 信号 mean −5.29% / hyp −0.0952B；w0 正主要靠 SOMA 两信号（ret300 126.4/116.5，hyp 合计 +0.486B ≈ w0 +0.489 的 99%）；②稀释 —— combined 静态均值 19.49→15.14%，放行带自身均值 8.15% 低于基线；ex-top2 token 仅 +0.1419B，剔除 SOMA/BurnBall 后边际薄；③anti-cheat —— HHR policy cheatCheck=skip，被拦池未经过作弊门筛查，A/B 须检查释放票里是否有 wash/pump_dump 类坏票（audit 无 token_profiles 类别字段，需 post_ab/A-B 抽票复核）；④未做置换/多重检验（proposal 无 p 值），静态 hyp300 亦非引擎真实卖腿 ROI（HHR 靠卖腿组合，须引擎五窗验证真实退出与右尾）；⑤同 pointType 的 A2-HHR-2/3（thin_roundtrip 两互斥备选）不得与本提案合并同一处理臂，只应择一；与 hhr-1（收紧方向）同点类型也不得合并，须各自独立 A/B。结论：机制可解释、事前可得、非前视/非观察键、无大赢家误伤（释放组含小赢及 4 条 max600≥100% 但非 top5 基线大赢家）、全池反事实正且坏票/稀释已披露，按 2026-12-20 哲学 approve_for_ab，作本轮 A2 优先候选。

**P-20261221-early-1 · mm_early_confirm 新增显式激活臂 mm_early_post_peak_liq_high：postPeakLiqPct >= 56.8 拒**（gate_arm / track=existing_pointtype_improvement / direction=add_gate_arm / target=mm_early_confirm）

- **因子含义**：postPeakLiqPct（峰后流动性比 %，FA 既有键）：自首笔 tick 起逐秒统计成交额（买+卖 BNB，只累计首 600 秒），取峰值秒之后所有有成交秒的成交额中位数 ÷ 峰值秒成交额 ×100。高值=最大一波成交量并不突出、后续每秒都能维持峰值的相当比例（均匀持续成交，无主导启动波）；低值=峰值后迅速枯竭（已有激活臂 mm_post_peak_dry<16 拦）；null=峰值秒之后尚无任何成交秒（峰值就在当前买点秒，流动性正集中在此刻，属好形状）→ 键缺失/非有限数 fail-open 不拦。
- **改法含义**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_post_peak_liq_high（单条件 postPeakLiqPct >= 56.8；null/非有限数 fail-open 不命中），仅在 point-type-router.js 的 mm_early_confirm.policy.factorCheckArmActivate 末位追加；触发判据/主包/卖侧/其它类型零改动；零新 FA 键；bump FP/PT 版本并配单测。拦掉「启动峰不明显、逐秒均匀高成交」的早买票（近期占 4 回合全为负向/小正，整体 14 回合 21.4% 胜 -15.86%），放过有主导启动峰或峰值就在当下的票（含 18 个 null 好回合与 汤圆等大赢家）。
- **机制**：早买确认在票龄约 4~10s 时介入，买点前的逐秒成交量若没有一枝独秀的启动峰、峰后各活跃秒成交额中位数仍达峰值秒的 ≥56.8%（流量在开头几秒均匀摊开，中位 currentVsLaunchPct≈116%、首块买额占比≈13% 已偏高、同块成对钱包买额占比≈90.7%），更像是成对钱包/多地址在持续均匀派发，缺乏集中主买把价格推出下一台阶；其 3 秒内确认成普通做市币的概率低，买后 60s 中位已 -17.0%（KEEP +0.5%），300s 中位 -43.0%（KEEP -16.9%）。拒绝这类无主导启动峰的均匀流量票，只保留有明确峰值/回调节奏的票。
- **skeptic pre_ab**：`approve_for_ab`；flags=['thin_sample', 'recent_thin_sample', 'multiple_testing', 'threshold_cliff', 'near_big_winner', 'tail_risk', 'other:null_failopen_group_recent_weak']
- **skeptic 理由**：支持证据（audit 本地复核逐位吻合提案 staticEvidence）：mm_early_confirm 基线 104 回合 42.31%/ROI 24.56%，近期(w0+w1) 27 回合 25.93%/ROI -0.12%；postPeakLiqPct>=56.8 DROP 14 回合 21.43%/-15.86%/-0.444181B（t1Drop 13 回合 -15.71%；t2Drop 1 回合 -17.92%），5 个窗中 w0 -19.10% / w1 -27.48% / w3 -12.97% / w4 -28.61% 为负（w2 仅 2 回合 +6.69%）；近期 DROP 4 回合 25%/-21.19%/-0.169558B；KEEP_nonNull 72 回合 43.06%/+30.05%/+4.32791B，nullGroup 18 回合 55.56%/+34.01%/+1.224351B（中间带 [16,56.8) 与 null 均正，未压扁中间段）；top5Drop=0、bigWinnerDrop=0。机制与因子口径逐字一致：均匀流量/成对钱包派发母题与 matched-wallet 指标方向一致，且 null=峰值就在当下为正收益，fail-open 方向安全。门控简单性：assessGateSimplicity 结果 ok（conditionCount=1/orCount=1，原子单因子单阈值，无 OR 复合）。风险披露（不自动否决，按 2026-12-20 用户裁定进入 A/B 验证并作 post_ab 观察项）：①阈值悬崖——audit 排序显示 56.59（汤圆 pnl +0.469）就在线下 0.21；把线降到 56.59 时 DROP n=15/ROI 翻正 +0.83%，说明下沿极脆；提案备选 57.72 复核为 DROP 12/16.67%/-15.41%/-0.370B（仍非天然空档：56.8/57.05/57.72/58.65 连续）；60 线 DROP 10/-17.21%，50 线 DROP 22/ROI +0.07%；建议 A/B 重点看汤圆与 56~60 邻域，若通过可在 post_ab 评估上移门槛留余量；②近期 DROP 仅 4 回合（1 小赢 ZSHEEP +2.15%），近期结论受少数票影响；③null fail-open 组全窗 +34.01% 但近期 6 回合 0 胜 -11.31%，近期 keep 含 null 后 23 回合 +3.54%（仍优于基线 -0.12%）；④analysis candidate permutationP=0.01 为单候选 300 次未做全族 max-stat 校准（T427 教训），明确为 in-sample 线索，必须引擎五窗 A/B 定生死；⑤与既有 mm_post_peak_dry(<16) 同键两侧截断，激活后门行会出现两条同键臂，实现须保持旧臂不动、可分别开关。结论：机制可解释、事前可得、非前视/非观察键、近期方向负且无右尾误伤，依用户审查哲学 approve_for_ab，先 A/B 再按反证取舍。

**P-20261221-early-2 · mm_early_confirm 新增显式激活臂 mm_early_micro_bundle_single：microBundleBlockStreak >= 1 拒**（gate_arm / track=existing_pointtype_improvement / direction=add_gate_arm / target=mm_early_confirm）

- **因子含义**：microBundleBlockStreak（FA 既有键）：块号严格相邻（bn+1）的「小额多钱包块」最长连续数；小额多钱包块=同一区块内买入钱包数（wallet=sender||trader）≥6 ∧ 该块每钱包买入额中位 ≤0.08 BNB（FA 常量 MICRO_BUNDLE_LINES）。≥1=买点前出现过批量钱包脚本小额扫单块（哪怕只有 1 个块）；0=从未出现。键缺失/非有限数 fail-open。
- **改法含义**：在 factor-pre-buy-check.js 新增显式激活臂 mm_early_micro_bundle_single（单条件 microBundleBlockStreak >= 1；null/非有限数 fail-open），仅在 mm_early_confirm.policy.factorCheckArmActivate 末位追加；既有共享臂 mm_micro_bundle_streak>=3 原样不动（其它类型零影响）；不改触发判据/主包/卖侧；零新 FA 键；bump FP/PT 并配单测。
- **机制**：买点前已有至少 1 个「小额多钱包捆绑块」（同块 ≥6 个买入钱包 ∧ 每钱包买入额中位 ≤0.08 BNB）——即启动之初就出现批量钱包脚本按小额度同步扫单。被拦票中位 tradesPerSecSinceLaunch 3.82（KEEP 2.75）、actTotalBnb 3.82（KEEP 3.16）、earlyReturn 78.3%（KEEP 61.9%）、launchFirstWaveWallets 9（KEEP 7），呈现「多钱包齐买把量能撑高、价格快速拉起」的假活跃；买后 60s 中位 -25.4%（KEEP -0.2%）、300s 中位 -41.4%（KEEP -16.9%）。共享臂 mm_micro_bundle_streak 当前阈值 ≥3（连续 3 块）；本臂在早买类型把判定降到 ≥1（单块即拒），只影响 mm_early_confirm。
- **skeptic pre_ab**：`approve_for_ab`；flags=['thin_sample', 'recent_thin_sample', 'multiple_testing', 'collinearity', 'tail_risk', 'other:same_key_shared_arm_threshold_3_to_1_early_only', 'other:prior_round_pre_ab_approved_backlogged', 'other:risk_text_winner_sum_discrepancy_0.060_vs_0.157B', 'other:wallet_segment_live_lag_residual']
- **skeptic 理由**：支持证据（audit 复核逐位吻合）：mm_early_confirm 基线 104 回合 42.31%/ROI 24.56%；streak>=1 DROP 11 回合 36.36%/-8.86%/-0.195001B，KEEP 93 回合 43.01%/+28.51%/+5.303081B（ΔROI keep-drop 3.95pt / vs 基线 +3.95pt），有命中窗 w0 -19.42%(2)/w2 +27.51%(1)/w3 -9.45%(6)/w4 -14.72%(2)（3/4 窗负，w1 无命中），近期 w0 2 回合 0 胜 -19.42%/-0.077699B，top5Drop=0、bigWinnerDrop=0。streak 在现行早买池仅 {0:93,1:11} 两值（≥3 已被共享臂拦掉），阈值即二值切分、无阈值悬崖；机制承 T383 用户裁定案（能源币同批钱包后续同块 25 笔集体卖出），且上一轮 P-20261220-12 已获 pre_ab approve_for_ab（当时因与 P-7 同轮而 backlog；本轮 P-7 6 原子臂已落定 PT286，新基线复算 DROP 11/近期 2）。门控简单性：assessGateSimplicity 结果 ok（conditionCount=1，无 OR）。风险披露：①薄样本——DROP 11、近期 2（均 w0，w1 无命中）；②被拦 11 回合含 4 张正收益小票（PQB +0.055 / Qverix +0.071 / Moose +0.008 / Chainwheel +0.023，audit 复核合计 +0.157B、平均 +19.59% ROI；提案 risks 文案写 +0.060B 与 audit 不符，属文案小误差，真实误伤更大须披露）；③与共享臂 mm_micro_bundle_streak(>=3) 同键共线，本臂实质=早买专属把阈值 3→1（旧臂对早期被本臂遮蔽，门行两条同键臂，需分别可开关、共享臂不动）；与早期另一收紧候选 early-1 仅重叠 3/14（BTC/BI/Parity），可分别独立 A/B 但不要合并同臂；④候选级置换 p≈0.035（1000 次未全族校准），且低方差键在扫描中 eligibleForTopCandidates=false，属 in-sample 线索，须引擎五窗 A/B；⑤钱包段延迟残余——microBundleBlockStreak 原料在钱包段写点，实时两阶段喂食下首帧可能读到上一 tick 快照（既有共享臂同键同风险），A/B 以五窗引擎与实盘前向为准。结论：机制可解释、事前可得、非前视/非观察键、近期 DROP 均亏、无右尾误伤、阈值无悬崖，approve_for_ab。

**P-20261221-reg-4 · 普通做市币新增显式激活臂 mm_reg_effective_buyers_thin（bundledEffBuyers300 <= 14 且 buyCount60s >= 1 证据门 拒）**（gate_arm / track=existing_pointtype_improvement / direction=tighten / target=market_maker_regular_pit）

- **因子含义**：bundledEffBuyers300 = 买点前 300 秒（slowDevAvgWinMs）内「有效独立买家实体数」：先按钱包去重（每钱包取窗内最早一笔买入），再把同块等额簇（≥2 钱包、金额 0.0001 舍入后 ±2% 合并）折算成一个实体，effBuyers = max(nBuyers − bundleWallets.size + bundleEntities, 1)。低值(<=14)=捆绑簇折算后只剩 ≤14 个独立买方实体，买盘高度集中在少数做市/捆绑实体、真实散户广度不足；高值=独立买方基础厚、筹码有更多分散承接者。buyCount60s = 买前 60 秒内单笔 ≥尘线（0.0029B）的买入笔数（有证据零值）；用作证据门 buyCount60s>=1 确保 300s 买入窗非空、effBuyers 不是「未计算/空窗默认 1」的伪低值。
- **改法含义**：仅在 market_maker_regular_pit.policy.factorCheckArmActivate 末位追加 mm_reg_effective_buyers_thin；条件=主因子 bundledEffBuyers300 <= 14 叠加同机制证据门 buyCount60s >= 1（防键未计算/空窗默认 effBuyers=1 混入低值桶；30 个已成交回合 buyCount60s 最小 14，证据门不改变静态样本）。不改触发判据/主包/其它类型；零新 FA 键。
- **机制**：做市币拉高的后续承接依赖足够多的独立买家实体；300s 窗有效独立买家 <=14（剔除同块等额捆绑簇重复计数后仍只有 ≤14 个买方实体）意味着筹码集中在少数庄/捆绑团伙，拉高后缺少独立散户接力，买点之后一有卖压就无承接快速下跌。拦截「300s 有效买家过少（买盘集中在少数实体）」的普通做市币买点；放过独立买方基础 >=15 个实体的票。
- **skeptic pre_ab**：`approve_for_ab`；flags=['thin_sample', 'recent_thin_sample', 'multiple_testing', 'threshold_cliff', 'near_big_winner', 'collinearity', 'other:w0_keep_worse_than_baseline', 'other:evidence_gate_rationale_inaccurate_full_factors_at_gate', 'other:gate_simplicity_two_condition_warn', 'other:recent_drop_winrate_50_weak']
- **skeptic 理由**：支持证据（audit 复核逐位吻合）：market_maker_regular_pit 基线 30 回合 40.00%/ROI 27.16%，近期 12 回合 41.67%/8.45%；bundledEffBuyers300<=14（且 buyCount60s>=1）DROP 12 回合 33.33%/-11.35%/-0.272395B（含小赢 ENERGY +0.058、Labubu +0.022、ZecPad +0.006、AI +0.003），KEEP 18 回合 44.44%/+52.83%/+1.902026B；逐窗 DROP ROI w0 -5.43%(4) / w1 -4.83%(2) / w2 -12.37%(1) / w3 -18.49%(5)（w4 无命中）→ 4/4 有命中窗负；近期 w0+w1 DROP 6 回合 50%/-5.23%/-0.062796B、KEEP 6 回合 33.33%/+22.14%/+0.265625B（vs 基线 12 回合 41.67%/+8.45%，+13.69pt），但 w0 KEEP 仅 1 回合（布拉布拉仙人 -6.29%）低于 w0 基线 -5.61%（-0.68pt），w1 KEEP 5 回合 +27.82% vs 基线 18.49%（+9.33pt）；top5Drop=0、bigWinnerDrop=0（keep 含 FLAPPY 0.519、BOME 0.379、币安火种 0.354、我羊你啊 0.447、中式英语 0.409）；缩量 40.0% 全窗/50.0% 近期（较 reg-1 的 60%/83.3% 温和）。阈值敏感性（audit 复核 30 回合完整分布）：<=10 DROP 2/-9.89%、<=13 DROP 7/-15.20%、<=14 DROP 12/-11.35%、<=15 DROP 14/+4.02%（纳入 我羊你啊 effBuyers=15，+0.447）、<=16 +3.21%、<=18 +18.09% → 线贴大赢家 我羊你啊仅 1 个买家实体，须严格守住 <=14；buyCount60s 全 30 回合最小 14，证据门在静态样本上零差异。门控简单性：assessGateSimplicity 返回 ok=true、severity=warn（conditionCount=2/orCount=1/andCount=1，warning=two_condition_and_verify_same_mechanism_or_evidence_gate）——2 条件 AND ≤ maxConditionsPerArm=2、无 OR 复合、无 legacyComposite；属主条件+证据门允许范围，但须在实现与说明中明确两条件同机制（买家实体广度 + 300s 买入窗非空）不可拆原因。口径核对：①证据门 rationale 校正——提案称「FA buildFactorMap 在 _neededKeys 不含 _BUNDLED_AVG_FACTOR_KEYS 时回退 {effBuyers:1}，须 buyCount60s>=1 防误命中」；实查引擎两条路径（实时 _onFactorsUpdated 的 factorsUpdated 为全量 _buildFactorMap；回测确认触发后 _evaluateBuyPath triggerOnly 重建全量 buildFactorMap；FP 重评 buildFactorMap 全量；_gateLayerEvaluate 传 ctx.fireFactors），门层评估拿到的是全量因子表，full build 下 _needAny(_BUNDLED_AVG_FACTOR_KEYS)=true 会完整计算 _bundledAvgTradeFactors，回退 {effBuyers:1} 只发生在 buildTriggerFactorMap 子集预处理路径（不用于门层）；证据门实际作用仅是排除 300s 空窗时 effBuyers floor=1 的伪低值（buyCount60s>=1 仅保证近 60s 有非尘买，是 300s 窗非空的充分条件但偏保守：只 60–300s 有买而近 60s 无买时 fail-open）。这不影响静态样本也不造成误拦，但提案应更正说明避免执行方误解（可用 bundledAvgTradeBnb300 与 effBuyers 同键族证据门，或保留 buyCount60s 但写清口径）；②共线——与 bundledAvgTradeBnb300（重叠 10/12；该键高侧候选曾因贴大赢家我羊你啊 0.2071/中式英语 0.2104 列 backlog/rejected）及 lbc（10/12）、span 6/12、chg10 4/12；与现有 mm_multi_wallet_bundle/mm_micro_bundle_streak 语义相邻但不同键；③与 reg-1 重叠 10/12（reg-1 是更大的 18 回合集合，二者不可同轮并上）；④置换检验未做（permutationP=null），仅 in-sample 单阈值扫描线索；⑤wallet 段延迟（_slowDevBuyRing 钱包段写点）与既有活链同源，A/B 以引擎五窗为准。结论：机制可解释（独立买方广度衡量承接层）、事前可得、非前视/观察键、4/4 有命中窗 DROP 负且无右尾误伤、缩量相对温和、近期改善由 6 回合 keep 而非单票支撑，approve_for_ab；须在 A/B/ post_ab 重点核 w0 保留子集 -6.29%、我羊你啊邻域（effBuyers=15）与证据门实现单测。

**P-20261221-reg-1 · 普通做市币新增显式激活臂 mm_reg_launch_bundle_cluster_dom（launchBundleClusterSharePct >= 25.2 拒）**（gate_arm / track=existing_pointtype_improvement / direction=tighten / target=market_maker_regular_pit）

- **因子含义**：launchBundleClusterSharePct = 出生窗（首 tick 起 90s，launchBundleWinMs）内「同 block 首买簇」中金额最大簇的买入 BNB ÷ 出生窗总买入 BNB ×100（分母含非首买与 null wallet 行；无簇=0 有证据零值）。高值=开盘最初 90 秒的买盘由单一同块捆绑簇主导（一批同伙在同块集中首买、吃掉大部分早期买盘），散户/独立买盘承接薄；低值=早期买盘分散、非单一簇控盘。
- **改法含义**：仅在 market_maker_regular_pit.policy.factorCheckArmActivate 末位追加一条显式激活臂 mm_reg_launch_bundle_cluster_dom（比较器 >=，比较值 25.2）；只拦普通做市币类型、键缺失/非有限数 fail-open 不命中；不改触发判据（普通做市币 condition 仍保留 launchBundleClusterSharePct<=40）、不改主包腿、零新 FA 键。「触发是触发、过滤是过滤」——用门层收紧而非改识别判据，避免把 25.2~40 的帧改分类到其他点位类型。
- **机制**：做市闭环要能继续「台阶式」拉盘需要筹码在早期被多批真实买家分散接走；出生窗首买簇占比 >=25.2% 说明庄家/捆绑团伙在开盘 90 秒就拿下四分之一的早期买盘（单一同块首买簇），后续拉高找不到足够独立接盘方，容易在买点后集中砸回。拦截的是「开盘买盘已被单一捆绑簇主导」的普通做市币买点；放过首买簇占比 <25.2% 的分散票。
- **skeptic pre_ab**：`approve_for_ab`；flags=['thin_sample', 'recent_thin_sample', 'multiple_testing', 'threshold_cliff', 'near_big_winner', 'right_tail_dependence', 'volume_drop', 'collinearity', 'other:cross_type_opposite_T405_rhythm_keep_ge_24.7', 'other:recent_keep_only_2_rounds']
- **skeptic 理由**：支持证据（audit 复核逐位吻合）：market_maker_regular_pit 基线 30 回合 40.00%/ROI 27.16%，近期 12 回合 41.67%/8.45%；lbc>=25.2 DROP 18 回合 33.33%/-9.61%/-0.345842B，KEEP 12 回合 50.00%/+82.31%/+1.975473B（Δkeep-drop 55.15pt / vs 基线 +55.15pt）；逐窗 DROP ROI w0 -5.61%(5) / w1 -18.99%(5) / w2 +12.16%(1) / w3 -17.90%(5) / w4 +13.70%(2)（3/5 窗负，w2/w4 小样本翻正）；近期 w0+w1 DROP 10 回合 30%/-12.30%/-0.245922B、KEEP 2 回合 100%/+112.19%（BOME w1 +0.379、Repeat w1 +0.070）；top5Drop=0、bigWinnerDrop=0（keep 名单含 FLAPPY +0.519、我羊你啊 +0.447、中式英语 +0.409、BOME +0.379、币安火种 +0.354）；缩量 60.0% 全窗 / 83.3% 近期。口径核对：launchBundleClusterSharePct 为出生窗首买簇占比，属性为纯买前/出窗冻结结构，无前视/无市场截面观察键。门控简单性：assessGateSimplicity 结果 ok（conditionCount=1 单因子单阈值；proposal change.direction 写 tighten、type gate_arm，均为有效枚举）。风险披露（重）：①阈值悬崖/贴大赢家——audit 排序显示大赢家 币安火种 24.7(+0.354)、BOME 24.5(+0.379) 就在线下：阈值 24.7 时 DROP n=19/ROI +0.20%，24.8→25.2 时 DROP n=18/ROI -9.61%；当前 25.2 保护了大赢家但下沿仅 0.5 距离，且 25.2 恰为 DROP 最小值 万物上链(25.2,-0.046)（阈值应落 (24.7,25.2] 空档，提案取上沿 25.2）；25.2~33.9 区间 DROP ROI 均负（26 -10.40/27 -11.37/28 -10.20/30 -12.51），方向平台尚稳；②右尾依赖/缩量——近期 KEEP 仅 2 回合且均 w1 赢家、w0 5 回合全被拦（w0 基线 -5.61% 等于 DROP ROI -5.61%，无 keep），缩量 60%/近期 83.3% 属大幅裁剪，须在 A/B 评估召回损失与新增坏票；③跨类型反向证据——T405 续二强势做市 rhythm_pit 67 回合扫描显示 keep≥24.7 为正向桶（18 回合 50%/ROI 25.06%，Δ+17.25pt），虽类型不同不能外推，但提示该键高侧未必普适负；T427 early_confirm 亦记录 [23.8,27.3] 窄区间非单调（不同类型）；④共线——与 backlog launchEqualClusterBnb>=0.2296 重叠 8/11、与现有 mm_thin_main_blocks(最早两波≥8钱包且每钱包≤0.17B) 6/18、与 bundleClusterSharePct 属同族不同窗；⑤候选置换 p=0.01 为 analysis 候选级 300 次未做全族 max-stat 校准（in-sample 线索），必须五窗引擎 A/B 定生死；⑥固定小样本（总 30 回合）下 DROP 18 回合 6 胜, 误伤小赢 ENERGY +0.058/Labubu +0.022 等。结论：机制可解释、事前可得、非前视/观察键、无大赢家误伤、全窗方向为正，按 2026-12-20 审查哲学不因缩量/右尾/薄样本否决，approve_for_ab；但结合缩量与阈值贴线，本轮常规做市币收紧优先建议 reg-4（缩量 40%、近期 keep 6 回合更分散），reg-1 作为高收益备选（两者重叠 10/12，不可同轮同时上；若 reg-1 单独上需重点核 w0/w1 真实出场与 BOME/Repeat 存活）。

**P-20261221-hhr-3 · 高点站住新增显式激活臂 high_hold_slow_rise_leg（上涨腿最大10s桶涨幅占比 <= 34.5 拒）**（gate_arm / track=existing_pointtype_improvement / direction=add_gate_arm / target=high_hold_retail）

- **因子含义**：riseConcentrationPct = 当前上涨腿内最大 10 秒桶涨幅 ÷ 全腿涨幅 × 100（FA _trendCognitionFactors ③，腿无涨幅/无腿=null→fail-open）。高值=涨幅集中在单个 10s 桶（一波集中买盘把价格顶上去）；低值=涨幅分散在多个 10s 桶（慢慢磨上去，单波买盘力度弱）。
- **改法含义**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_slow_rise_leg（riseConcentrationPct 为有限数且 <= 34.5 时 hit）；point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别（entry，点位形态·上涨腿无单波集中买盘）。仅 high_hold_retail 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、不改主包触发腿与类型判据。拦掉「慢磨分散上涨后撑住高位」的票，放过有集中 10s 买盘拉起的站住票。
- **机制**：高点站住要求的是有真实集中买盘顶上去后、高位横住换手的票。riseConcentrationPct <= 34.5 表示整条上涨腿（≥7%）是在多个 10 秒桶里慢慢磨上去的，没有一波集中的增量买盘把价格顶穿筹码区；这类高位横住往往只是薄量挂单/零星买盘撑出来的，买点后缺乏承接，7 个 DROP 回合里 1 胜 6 负、ROI -12.59%（-0.176B），T1 -15.29% / T2+ -10.56%，bigWinnerDrop=0/top5Drop=0；大赢家全部 riseConcentrationPct>=39.32。谁在卖=在慢磨上涨中不断减持的早期筹码；谁在买=看到缓涨曲线的跟风散户；为什么可事前识别=FA 因子表已有 riseConcentrationPct（fire 帧上涨腿结构），零新 FA 键；HHR 未引用此键（普通做市币 mm_pulse_leg 用的是高侧 >=98，方向不同、不冲突）。
- **skeptic pre_ab**：`approve_for_ab`；flags=['thin_sample', 'recent_thin_sample', 'multiple_testing', 'other:riseConcentrationPct_short_leg_bucket_artifact_caveat', 'other:only_4_windows_with_drop', 'other:wallet_segment_activity_ring_live_residual']
- **skeptic 理由**：支持证据（audit 复核吻合）：riseConcentrationPct<=34.5 DROP 7 回合 14.29%/-12.59%/-0.17622B（屎壳郎银行 -0.057、羊 +0.015、取款鸡 -0.034、小强 -0.005、雪球羊 -0.030、羊富贵 -0.007、who -0.058），KEEP 75 回合 60.00%/+28.30%/+4.244699B；逐窗 DROP ROI w0 -10.49%(2)/w2 -17.16%(1)/w3 -8.61%(2)/w4 -16.37%(2)（w1 无命中，4/4 有命中窗负）；近期 2 回合 50%/-10.49%（w0：who/羊富贵）；top5Drop=0、bigWinnerDrop=0；缩量 8.5%（7/82）。阈值 34.5 落值空档 33.52（羊富贵 -0.007）~36.19（未央央 +0.098）中部，扫描最优 33.52 同集合；大赢家 CHAINWORKS(rc=39.32, pnl +0.552) 安全；audit 复核把线抬到 36.19/37 时 DROP n=8/ROI -4.91%，40 时纳入 CHAINWORKS 翻正 +26.31%——必须守住 ≤39。口径核对：7 条 DROP 中 6 条腿长 33.1~130s（符合多桶慢磨机制；who 33.1s/rc 2.91、羊 65.7s/22.18、小强 130s/26.04、雪球羊 97.25s/31.61、屎壳郎银行 42.35s/32.13、羊富贵 62.95s/33.52），1 条取款鸡 legSec=4.05/rc=32.17（短腿桶基价伪影，需注意机制解释边界）；rcEnd 镜像同向（羊 w0 39.18、雪球羊 59.67 略有差异但主体一致）。与普通做市 mm_pulse_leg（高侧>=98，方向相反、键同侧不同）不冲突；与 HHR 现有 14 臂无同键。门控简单性：assessGateSimplicity 结果 ok（conditionCount=1）。风险披露：①极薄样本——DROP 7（1 胜 6 负）、近期 2、w1 无命中；②机制略反直觉（低集中度=慢磨），且短腿口径伪影限制解释；③正收益未央央（36.19,+0.098B）贴在上方 1.69pt，若阈值上移会被误伤；④置换 p=0.001 未全族 max-stat 校准，in-sample 线索；⑤T313 续十八曾记录 riseConcentrationPct 在持续上涨家族高侧正相关（不同类型/不同侧，仅作方向参考）；⑥活动环/腿派生在实时两阶段喂食下有既有残差。结论：机制可解释（长腿多桶慢磨=缺乏单波集中买盘）、事前可得、非前视/观察键、4/4 窗 DROP 负且无右尾误伤、阈值落空档，按用户审查哲学 approve_for_ab；但因样本极薄，建议排在本轮 HHR 收紧候选 hhr-1 之后（不同轮或作为后续臂）。

**P-20261221-early-relax-2 · mm_early_confirm 原子臂 mm_early_holders_crowded 阈值 24 → 31（诚实持币钱包拥挤线抬到 31）**（criterion_change / track=existing_pointtype_injury_relax / direction=relax / target=mm_early_confirm）

- **因子含义**：holdersExDust = 净持仓按首可靠价折算 ≥ holderDustBnb（默认 0.015 BNB）的钱包数（FA 既有键，fire 帧可得）；逐枚钱包独立计数，不受 sybil 簇合并影响。24-30=早期几十个散户小仓分散，31+=更厚的筹码分散/拥挤层。
- **改法含义**：src/market-analysis/factor-pre-buy-check.js 常量 MM_EARLY_HOLDERS_CROWDED_MIN 24 → 31。该臂仅 mm_early_confirm policy 激活（early-only），直接释放本类型信号；不改触发条件/主包/其它类型；零新 FA 键。
- **机制**：该臂认为「非尘持币钱包（净持仓 ≥0.015 BNB）≥24 = 早期筹码分散拥挤，后续抛压供给多」。新五窗 sole 分层显示 24-30 钱包段并非拥挤恶化，而是健康的早期分散扩散（3 条 max600≥100：我们 ×2、温暖小羊；w2/w3 强正），真正的拥挤恶化集中在 34-44 钱包（w1 7 条全负 ret300，虽然盘中 max600 巨大但 5 分钟收盘回撤 -50%+）。将线抬到 31（只拦 ≥31 钱包的拥挤盘）在保留高位拥挤拦截的同时放回 24-30 的健康分布。
- **skeptic pre_ab**：`approve_for_ab`；flags=['thin_sample', 'recent_thin_sample', 'right_tail_dependence', 'multiple_testing', 'other:ex_top3_negative', 'other:stay_group_all_w1_window_confounded', 'other:threshold_gap_only_in_sole_30_to_34', 'other:w1_wide_mfe_monitor_dynamic_exit', 'other:anti_cheat_check_in_ab', 'other:no_permutation']
- **skeptic 理由**：支持证据（audit 复核逐位吻合）：mm_early_confirm 基线 104 回合 42.31%/ROI 24.56%，近期 27 回合 25.93%/-0.12%；本臂 sole 拦截 12 条，值 24/26/27/27/30/34/34/34/34/39/41/42；阈值 31 位于 sole 值空档 30→34（31/32/33/34 均等价释放 5 条）。释放 5 条/4 票：村长 w0 ret300 −36.631 / ATC w0 +33.964（w0 2 条均值 −1.33%、hyp −0.0053B）；温暖小羊 w2 +123.421；我们 w3 +107.262 / +130.065；合计 4 胜 1 负、mean ret300 +71.62%、median +107.26%、hyp +0.7162B、max600>=100 3 条、worst min600 −45.25%、ex-top1 +0.456B / ex-top2 +0.2092B(+34.87%) / ex-top3 −0.0053B(−1.33%)；token 级 4 票 3 胜；top5TokenHits=[]、bigWinnerTokenHits=[]（按执行池大赢家口径）。仍拦 >=31 的 7 条全在 w1：小吴 39/34、墨虾 34/42、笑笑牛 41、PISS 34、中国羊 34，ret300 全部 −49.7~−58.6%（均值 −54.25%、0 胜），但盘中 max600 高（249~349%）。全池反事实：全部 5666 BUY 信号（385 执行+5281 被拦）中本动作仅释放这 5 条（targetTypePool 875/104 执行/771 被拦）；本臂命中 146 条中 67 条 multi flip 但均仍被其它臂拦（命中数不变行为），无跨类型溢出。机制核对：P-7 6 原子臂于 2026-12-21 落定（PT286/FP144；旧五窗以 24 校准），新五窗显示 24–30 段为健康早期扩散而 34–44 段拥挤恶化——与「非尘持币钱包数=分散承接口径」一致；holdersExDust 口径与既有 triggering 条件同源（HHR 也用 holdersExDust>=15），无前视/观察键。门控简单性：assessGateSimplicity ok（conditionCount=1，原子单阈值，未新增复合臂）。风险披露：①极薄——释放 n=5/4 票，近期(w0+w1) 仅 2 条且均值 −1.33%（w0 村长 −36.63 拖累、ATC +33.96），w1 无释放样本早买基线本身弱；②右尾依赖——正收益由 我们×2（w3，ret300 +107/+130%、max600 581~592%）与温暖小羊（w2 +123.42%）支撑，剔除前两信号后 ex-top2 仍 +34.9%，但 ex-top3 = −1.33% 停滞/略负；③窗口混杂——仍拦 >=31 的 7 条全部落在 w1（2026-12-17~19），34–44 拥挤恶化仅由单一行情窗支撑，跨窗稳健性弱，「真正的拥挤恶化集中在 34–44」需 A/B 验证；④被继续拦的 w1 7 条盘中 max600 249–349% 虽 5 分钟收盘回撤 −50%+，但动态卖腿（profitLock 等）可能捕获部分 MFE，A/B 须跟踪这 7 条若未来放宽是否应释放，不能以静态 ret300 一锤定音；⑤阈值空档仅存在于 sole 子集（全体 blocked 24–44 连续），且未做置换检验（in-sample 线索）；⑥anti-cheat——HHR/early 侧 cheatCheck=skip，早买池未经作弊门，释放的 我们/温暖小羊须在 A/B/post_ab 核验是否 wash/对倒形态（audit 无 token_profiles 类别）；⑦wallet 段延迟：holderCountExDust 在钱包段维护，实时两阶段喂食下有既有残差，五窗回测/实时以 A/B 为准。结论：机制可解释、事前可得、非前视/非观察键，全池反事实与坏票（村长 −36.63、ATC ret600 −8.65）已披露，按 2026-12-20 审查哲学不因薄样本/单窗否决，approve_for_ab；但因证据弱且与 w1 单窗混杂，不建议列本轮前 5，留作后续单臂 A/B。

**P-20261221-reg-relax-2 · 普通做市币门臂 mm_reg_act15s_overheated 增加豁免分支：maxBlockBuyBnb <= 0.96 放行**（gate_arm / track=existing_pointtype_injury_relax / direction=exempt / target=market_maker_regular_pit）

- **因子含义**：actTotalBnb15s = 买点 fire 帧前 15 秒滑窗内买+卖总成交额（BNB，FA act 族 10s 滑窗的 15s 口径键，写点钱包段），越高=临近买点越热。maxBlockBuyBnb = 全史单个区块内买入总额最大值（BNB，既有 FA 键；与 mm_giant_buy_block / mm_big_block_buy / mm_burst_then_dry 共用），度量是否有单块大买单推价。两键均事前可得、零新 FA 键。
- **改法含义**：改在已激活显式门臂 mm_reg_act15s_overheated 的判定：命中条件由 actTotalBnb15s >= 3.9669 变为 actTotalBnb15s >= 3.9669 AND maxBlockBuyBnb > 0.96（即 maxBlockBuyBnb <= 0.96 时豁免不拦）。不改触发腿/主包 P26/其它类型 policy。净效果：保留「15s 过热且存在 >0.96B 单块大买单」的追高票拦截，放行 8 条「15s 过热但无单块大买单（分散成交）」的 sole 信号。
- **机制**：普通做市币买点前 15 秒买+卖总成交额 >=3.9669 B 时，原臂推断为临近买点成交过热/追高段。但「过热」有两种结构：① 单个区块内大买单把价格一下顶上去（maxBlockBuyBnb 高——买点接在拉盘块顶部，真危险）；② 多个区块/多钱包分散成交累积的高换手（maxBlockBuyBnb 低，≤0.96 B，没有单块巨鲸推价）。② 的过热来自参与广度而非单笔冲击，仍可能由散户/多钱包接力承接，不应与单块大单脉冲同罪。豁免 maxBlockBuyBnb <= 0.96 后，该臂只保留「大单块过热」拦截，放行分散成交型过热。
- **skeptic pre_ab**：`revise`；flags=['thin_sample', 'recent_thin_sample', 'multiple_testing', 'threshold_dense_no_natural_gap', 'right_tail_dependence', 'bad_tickets_counterexample', 'other:ret600_mean_negative', 'other:prior_backlog_PT2_reject_same_arm', 'other:null_semantics_condition_mismatch', 'other:gate_simplicity_two_condition_warn', 'other:anti_cheat_check_in_ab']
- **skeptic 理由**：机制与数据复核：audit 复核逐位吻合——regular blocked 2080 中本臂 sole 21 条（blocked 仅 mm_reg_act15s_overheated），maxBlockBuyBnb 分布 0.6406~1.3139 连续密集（邻值 0.9529 脏大橘 / 0.9714 波比）；豁免 <=0.96 释放 8 条/8 票：无用 0.8914(+150.05%)、ONE 0.6406(−53.03%)、咩咩 0.8383(+29.02%)、小北 0.8126(+21.58%)、bLIGHTNING 0.7722(−64.14%)、Lee 0.8752(+69.56%)、羴 0.9511(+61.17%)、脏大橘 0.9529(−20.04%)；ret300 mean +24.27%/median +25.30%/win 5/8=62.5%/hyp +0.3884B/max600>=100 3 条/worst min600 −64.14%/mean ret600 −16.04%；逐窗 w0 1条 −20.04% / w1 1条 +150.05% / w2 2条 +4.07% / w3 2条 +25.30% / w4 2条 +2.71%；ex-top1（剔 无用）+6.30% 日内，ex-top2 为负（−4.24%）；仍拦 >0.96 的 13 条 15.38% 胜/mean −37.22%/hyp −0.9677B（全部 5 窗负：w0 −45.65%、w1 −52.59%、w2 −38.02%、w3 −48.56%、w4 −7.88%）——判别力方向成立；池 30→38 静态均值 ret300 44.56→40.29（−4.27 稀释）、中位 −27.44→−18.26、胜率 43.33→47.37（+4.04pt）、sum +194.18pp；阈值敏感性：<=0.9 n=6 mean +25.51/hyp 0.3061、<=0.96 n=8 +24.27/0.3884、<=0.98 n=9 +17.64/0.3174、<=1.0 n=12 +10.08/0.2419（ex-top1 转负）、<=1.2 n=16 −6.66（与整臂移除同集合）——0.9~1.0 为正值平台但阈值处密集取值带无天然空档。为何 revise 而非直接 approve：提案自身存在明确口径矛盾——change.condition 写 "actTotalBnb15s >= 3.9668898916079063 AND maxBlockBuyBnb > 0.96"，而 change.notes / proposedThresholdOrAction 又要求「键缺失/非有限数不豁免（保持现行拦截）」。若执行方按字面条件写成「hasMb && mb > 0.96」则缺失 maxBlockBuyBnb 时 hit=false → 反而把缺失键当成豁免（fail-open），与现状（原臂 hasV && v>=X，缺失 maxBlockBuyBnb 也照拦）相反，构成口径/实现语义错误；且实现必须明确豁免只在 maxBlockBuyBnb 为有限数且 <=0.96 时生效，并用单测锁住缺失/null/NaN/Infinity → 仍拦。门控简单性：assessGateSimplicity 返回 ok=true/severity=warn（conditionCount=2 AND、orCount=1、无 OR 复合、无 legacyComposite，warning=two_condition_and_verify_same_mechanism_or_evidence_gate）；2 条件 ≤ maxConditionsPerArm=2，且两条件属同一过热机制（是否单块大单脉冲），非多理由堆叠，不判 gate_too_complex；但须在说明中写清豁免门而非空窗证据门。其它风险披露（不构成本次 revise 的全部理由，但 A/B 必须盯）：①n=8 极薄，recent(w0/w1) 仅 2 条且正收益全靠 w1 无用 +150.05%（剔除即 near-zero/负），w0 脏大橘 −20.04%；②坏票反证 3 条 ret300 ≤−20%（ONE −53.03、bLIGHTNING −64.14、脏大橘 −20.04），且 mean ret600 −16.04% 表示 300s 后继续恶化，引擎卖腿与持有期表现须重点核；③right_tail_dependence + pool dilution（均值 −4.27）；④阈值密集带 0.9529/0.9714，0.98 以后 ex-top1 转负；⑤与 T432 P4 已落定臂（旧五窗 +2.47pt/5/5 窗/实盘在跑）同臂改判，存在回退已验证正收益臂的风险；backlog PT-2（loop-20261220-0709Z P-20261220-2 reject）要求同键再提须有新机制证据（如 actTotalBnb15s−actTotalBnb10s 或比值）并解决 T1 无效/单票依赖/缩量/右尾误伤——本提案改用新机制因子 maxBlockBuyBnb 作豁免判别（stay>0.96 13 条 mean −37.22% vs 豁免组 +24.27%，可视为新机制证据），但单票依赖/右尾/ret600 负风险仍在，post_ab 须严格按近期与坏票反证裁定；⑥anti-cheat：regular 类型本臂为 factorCheck 门，但放行池未经 cheat 门复核，A/B 须查是否含 wash/pump_dump 坏票。结论：机制可解释、事前可得、非前视/观察键，数据方向支持判别（>0.96 全窗负），但条件文本与 null 语义必须先修正、补单测并预注册反证条件，故 verdict=revise（可快速修后继续送 A/B，不关闭）。

### 3.2 未入选 pre_ab 的候选与 backlog

- 全部候选与 improvementIdeas 明细见 `improvement-points.md/json` 与六份 findings JSON；本轮未送 pre_ab 的候选保留在 findings 供下轮筛选。
- pre_ab 已批准但因每轮 3–5 提案上限留在 backlog：`P-20261221-reg-1`（regular `launchBundleClusterSharePct>=25.2`）、`P-20261221-hhr-3`（HHR `riseConcentrationPct<=34.5`）、`P-20261221-early-relax-2`（early `mm_early_holders_crowded` 24→31）。
- `P-20261221-reg-relax-2`（regular `mm_reg_act15s_overheated` 加 `maxBlockBuyBnb<=0.96` 豁免）skeptic pre_ab `revise`：null 语义与条件写法矛盾、阈值无自然空档、坏票反例，未进 A/B。

## 4. A/B 设计与结果

方案由 `ab-plan.cjs` 生成（`ab/plan.json/.md`）：5 提案→3 处理组 + 1 共享对照 = 20 条五窗实验（较逐提案各自对照节省 10 条）。共享对照 `ctl`=`e31807e0`（base-arms：4 新臂未激活，FP146/PT286），行为与旧基线 PT286/FP144 逐位一致（385/47.53%/24.84%/+19.1232B）。

| 组 | 提案 | commit | 版本 | 实验 w0..w4 |
|---|---|---|---|---|
| ctl | 共享对照 base-arms | `e31807e0` | FP146/PT286 | 3d29ceae, f778819e, 6bf67ceb, 76135a90, 8a09085f |
| g1 | G1 combo: early-1 + hhr-1 + reg-4 | `1ba5eb4f` | FP146/PT287 | 4c841f54, 6e356783, 02639a93, f8b466d8, 224a4d8d |
| g2 | G2 single: early-2 | `6674cb49` | FP146/PT287 | 76d87bb9, 9c7be9e2, b3d17f99, 111e1e71, 3af3ba5d |
| g3 | G3 single: hhr-relax-1 | `d8c8e8fe` | FP147/PT286 | cc4d1227, 3b24496d, 2cc192f6, 59b00460, e1eccefe |

完整性：20 条实验全部 `RC=0`、`ERROR=0 WRITE_FAIL=0 GATE_EXC=0`、买信号未匹配/对账失配 0；引擎横幅版本断言通过。

### 4.1 五窗与近期结果

| 组 | overall n / 胜率 / ROI / 净额 | ΔROI / Δ净额 / 缩量 | 改善窗 | recent(w0+w1) ctl→trt ROI / ΔROI | 改善近期窗 | maxDrop | top5/big/毕业 |
|---|---|---|---|---|---|---|---|
| g1 | 348 / 49.43% / 28.86% / +20.0875B | +4.02pt / +0.9642B / 9.61% | 5/5 | 16.3%→19.91% / +3.61pt | 2/2 | 0pt | 0/0/0 |
| g2 | 374 / 47.86% / 25.83% / +19.3182B | +0.99pt / +0.1950B / 2.86% | 3/5 | 16.3%→16.91% / +0.61pt | 1/2 | 0.12pt | 0/0/0 |
| g3 | 427 / 47.78% / 23.14% / +19.7611B | -1.70pt / +0.6379B / -10.91% | 1/5 | 16.3%→15.84% / -0.46pt | 1/2 | 3.27pt | 0/0/0 |

逐窗 ROI（ctl → g1 / g2 / g3）：

| 窗口 | ctl | G1 | ΔG1 | G2 | ΔG2 | G3 | ΔG3 |
|---|---:|---:|---:|---:|---:|---:|---:|
| w0 | 2.46% | 5.31% | +2.85pt | 3.32% | +0.86pt | 4.7% | +2.24pt |
| w1 | 27.41% | 30.27% | +2.86pt | 27.41% | +0.00pt | 24.88% | -2.53pt |
| w2 | 17.51% | 18.16% | +0.65pt | 17.39% | -0.12pt | 17.49% | -0.02pt |
| w3 | 40.11% | 48.28% | +8.17pt | 42.91% | +2.80pt | 37.21% | -2.90pt |
| w4 | 23.53% | 27.51% | +3.98pt | 24.62% | +1.09pt | 20.26% | -3.27pt |

### 4.2 分 pointType 归因（G1/G2/G3 vs ctl）

| 组 | pointType | ctl n/胜率/ROI | trt n/胜率/ROI | ΔROI / Δ净额 | ctl recent ROI → trt | 说明 |
|---|---|---|---|---|---|---|
| g1 | mm_early_confirm | 104/42.31%/24.56% | 90/45.56%/30.85% | +6.29pt / +0.4442B | -0.12% → 3.54% | 目标类型 |
| g1 | high_hold_retail | 82/56.1%/24.81% | 70/60%/31.16% | +6.35pt / +0.2936B | 6.1% → 9.28% | 目标类型 |
| g1 | market_maker_regular_pit | 30/40%/27.16% | 18/44.44%/52.83% | +25.67pt / +0.2724B | 8.45% → 22.14% | 目标类型 |
| g1 | high_momentum_cool_turnover | 30/53.33%/21.17% | 31/51.61%/19.74% | -1.43pt / -0.0459B | 24.84% → 24.84% | 非目标 spillover |
| g2 | mm_early_confirm | 104/42.31%/24.56% | 93/43.01%/28.51% | +3.95pt / +0.1950B | -0.12% → 1.42% | 目标类型 |
| g3 | high_hold_retail | 82/56.1%/24.81% | 124/54.03%/18.98% | -5.83pt / +0.6379B | 6.1% → 8.34% | 目标类型 |

- G1 目标类型净额合计 +1.0102B（HHR +0.2936B、regular +0.2724B、early +0.4442B）；非目标 `high_momentum_cool_turnover` w2 多 1 笔 −0.0459B（跨类型再成交 spillover，单笔约 −22.96% ROI），其余非目标逐位一致；总计净额 +0.9642B，与整体对账一致。
- G2/G3 非目标类型全部逐位一致，无 spillover。

### 4.3 post_ab 终审

| 提案 | 组 | post_ab verdict | flags 摘要 | 结论 |
|---|---|---|---|---|
| P-20261221-early-1 | G1 | `approve_land` | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff, near_big_winner… | G1 combo 五窗 A/B 通过 autoDecision 全部门槛（整体 385→348 回、胜率 47.53→49.43%、ROI 24.84→28.86%/+4.02pt、净 +0.9642B、缩量 9.61%、5/5 窗改善、recent +3.61pt 2/2、top5/big/毕业 0、完整性四项全 0）；P-early-1 目标 mm_early_confirm 归因清晰：104→90 回、胜率 42.31→45.56 |
| P-20261221-hhr-1 | G1 | `approve_land` | thin_sample, recent_thin_sample, multiple_testing, other:4_small_positive_misses_+0.054B, other:mild_collinearity_with_lifetime_count_ratio_arms… | G1 combo 五窗 A/B 通过 autoDecision 全部门槛（整体 +4.02pt/5-5 窗/recent +3.61pt 2-2/top5-big-毕业 0/完整性全 0）；P-hhr-1 目标 high_hold_retail 归因强：82→70 回、胜率 56.10→60.00%（+3.90pt）、ROI 24.81→31.16%（+6.35pt）、净 +0.2936B，目标 5/5 窗正（+2.03/+4.36/+ |
| P-20261221-reg-4 | G1 | `approve_land` | thin_sample, recent_thin_sample, volume_drop, threshold_cliff, near_big_winner… | G1 combo 五窗 A/B 通过 autoDecision 全部门槛（整体 +4.02pt/5-5 窗/recent +3.61pt 2-2/top5-big-毕业 0/完整性全 0）；P-reg-4 目标 market_maker_regular_pit 归因清晰：30→18 回、胜率 40.00→44.44%（+4.44pt）、ROI 27.16→52.83%（+25.67pt）、净 +0.2724B，近期 12→6 回、ROI |
| P-20261221-early-2 | G2 | `approve_land` | thin_sample, recent_thin_sample, multiple_testing, collinearity, tail_risk… | 单变量 A/B 实现正确、完整性全 0：overall 385→374 回、胜率 47.53→47.86%、ROI 24.84→25.83%（ΔROI +0.99pt）、净 +0.195B、缩量 2.86%；目标 mm_early_confirm 104→93 回、胜率 42.31→43.01%、ROI 24.56→28.51%（+3.95pt）、近期 ROI -0.12→1.42%（+1.54pt），其他类型逐位一致、top5/big |
| P-20261221-hhr-relax-1 | G3 | `reject` | recent_window_regression, multiple_testing, other:overall_roi_regression_-1.70pt, other:target_type_roi_regression_-5.83pt, other:target_type_win_rate_regression_-2.07pt… | 单变量 A/B 实现干净无误（仅 HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT 100→300，FP147/PT286），但五窗结果明确反向：overall 385→427 回、胜率 47.53→47.78%、ROI 24.84→23.14%（ΔROI -1.70pt，净仅 +0.6379B）、仅 1/5 窗改善（w0 +2.24，w1 -2.53/w2 -0.02/w3 -2.90/w4 -3.27，maxDrop 3 |

各 post_ab 完整 reasoning 见 `skeptic/<id>-post.json` 与 `skeptic/post-ab-summary.json/.md`。

## 5. 决策与落定建议（待 Boss 裁定）

- **已落定 G1 combo**：`P-20261221-early-1`、`P-20261221-hhr-1`、`P-20261221-reg-4`（post_ab 三提案均 approve_land；Boss 裁定「落定并上实盘」）。已合并 base-arms `e31807e0` + G1 `1ba5eb4f` 与 T435 默认激活到 main `d8bee0a3`（PT288/FP146/SPT6/v175；测试通过）；主包 v175 无需部署。实盘已切换至 `4017ffae-edcc-47e3-9135-03d36b4865ed`（8 类激活；旧 `3600998a` 持仓 0 后停止；ERROR=0）。
- **G2 `P-20261221-early-2`**：post_ab `approve_land` 但标记 `requires_user_tradeoff_decision`；自动决策门槛三项未达（ΔROI 0.99<1、改善窗 3/5、近期改善 1/2），**不可自动落定**，请 Boss 裁定取舍（可留 backlog 或下轮复核）。
- **G3 `P-20261221-hhr-relax-1`**：post_ab `reject`，已转 `land_rejected`，分支 `d8c8e8fe` 留档不合 main；该方向记入 backlog 已否证。
- **Backlog**：pre_ab approve 未执行——`P-20261221-reg-1`、`P-20261221-hhr-3`、`P-20261221-early-relax-2`；pre_ab revise——`P-20261221-reg-relax-2`；其余候选见 `improvement-points.md`。
- **实盘现状**：`4017ffae-edcc-47e3-9135-03d36b4865ed`（PT288/FP146/SPT6/v175，8 类激活，G1 combo 已上线，PID 464165 running；旧 `3600998a` stopped）。

## 6. 失败与中止

- 无失败/中止。基线 5 条、A/B 20 条均完成且完整性全 0；所有实验行保留，未删除任何实验行。
- 说明：基线与 A/B 分支基于 151f4740/020ee69a（PT286/FP144-145）时并行发生 T435（PT287/FP145）落定；A/B 分支与 T435 行为改动方向独立，落定时需处理版本号整合。
