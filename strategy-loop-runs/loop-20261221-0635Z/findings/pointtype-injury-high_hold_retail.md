# high_hold_retail · A2 误伤/放宽/拆门分析（loop-20261221-0635Z）

- 生成：2026-12-21T06:57:14.366Z；角色 `loop-pointtype-injury-analyst`；目标类型 `high_hold_retail`；track `existing_pointtype_injury_relax`；subflow `injury_relax`
- 基线：commit `88d1673b` / PT289 / FP148 / SPT7 / 主包 `trading-standard-v1` v176；anchor `2026-12-21T06:00:00Z`（w0 12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13）
- 输入：RUN_DIR/analysis.json、findings/gate-injury(-high_hold_retail).json、audit/audit-0635-w0..w4.jsonl.gz、src/market-analysis/point-type-router.js、src/market-analysis/factor-pre-buy-check.js；只读分析（未改代码/包/库/台账，未 git 写）

## 1. 结论摘要

- **审计池**：HHR 信号 **2413** 条 / **944** 票；被拦 **2351** / 成交 **62**。全池静态 ret300 mean -0.7% / win 38.79% / hyp -3.3841B；被拦集 mean -1.46% / win 38.37% / hyp -6.8821B；成交静态 mean 28.21% / win 54.84% / hyp 3.498B；成交实际 **62 回合 / 61.29% / ROI 36.85% / +4.5695B**（recent 19 / 57.89% / 11.38%；w0 10/50%/10.23%，w1 9/66.67%/12.66%）。
- **门臂 verdict**：16 条 policy 显式激活臂 + 1 条 BP 隐式 `stuffing_gate` 全审。**keep 15**（含 stuffing_gate）；**loosen_threshold 1**（`high_hold_thin_roundtrip` → 两条互斥放宽候选）；**remove_gate 1（仅迁移方案，migration_only）**（`high_hold_60s_band` 用户提案：门臂迁入 pointType 判据 + 主包 P27 触发条件；纯拆门/纯放宽为 keep/rejected）；**exempt_branch 0**。
- **候选排序**：① `A2-HHR-0635-band-migrate`（用户提案 migration，direction=remove_gate，migration_only；潜在近窗交易数/召回增量且保留带过滤）；② `A2-HHR-0635-thin-rt-cross-7`（thin_roundtrip crossWalletExactSellCount 2→7，relax）；③ `A2-HHR-0635-thin-rt-ratio-0.2`（thin_roundtrip avgTradeRatio 0.30→0.20，relax；与②互斥）。
- **最硬的事实**：
  - 纯拆 high_hold_60s_band 明确下跌：sole 45 信号 mean −4.84%/win42.2%/ret600 −10.54%/hyp −0.435B，w1 17 条 −7.32% win35.3%，ex-top2 token −0.614B，15/45 ret300≤−20 → 不立纯拆门；用户判断正确。
  - 用户 migration 提案（band 写进 pointType criterion + P27 trigger 两层同文、policy 移除臂）与纯拆门不等价：全部 62 成交信号 chg60Pct 均在 [0.34,14.89] 带内（0 丢失），出带 1480 条零成交；出带帧不再消耗 P27 maxTriggers=3 与 triggerCooldownSec=30（相邻信号间隔最小 30.15s），为 335 个仅出带票（216 已耗尽 3 触发；w0+w1 107 window-token）提供潜在召回，且 22/62 成交前有被 60s_band 拦的帧（中位间隔 54.9s）→ 立独立候选 #1，须 A/B 验证时机/交易数/ROI 与非目标类型 spillover。
  - 唯一有正向静态放宽证据的门臂是 high_hold_thin_roundtrip：cross 2→7（空档 5–9）释放 11 信号/9 票/增量 6 票 mean +14.51%/win72.7%/hyp +0.3192B、5/5 窗正、ex-top2 token +0.092；ratio 0.3→0.2 释放 5 信号/4 票/增量 3 票 mean +24.89%/win100%/hyp +0.2489B、0 loser；两者互斥，均须 skeptic+五窗 A/B（上轮 A2-HHR-0237-1/2 同方向未进 A/B）。
  - 其余 14 条门臂 + stuffing_gate 全部 keep：近窗窗口优先下，sole 负或近窗负/无释放或仅由单票/已成交票驱动；peak_dry(ath 100→300 / ppl 8→5)、gap90、ma60 等放宽方向已由历轮引擎 A/B 否决，不重提。
  - 触发条件 13 子句/16 键全部 keep（触发是触发；零信号票不在审计宇宙，无法做全池反事实）；全因子覆盖 43 唯一键（16 触发键 + 28 门臂键 − 共享 marketCap），无静默跳过。
- **红线**：静态 ret300/ret600 为 5/10 分钟 mark-to-market 代理，非引擎卖腿实际盈亏（本轮成交静态 mean 28.21%/win54.8% vs 实际 ROI 36.85%/win61.29%）；全部候选仅线索，须 `loop-onchain-skeptic` pre_ab + 全局五窗 A/B。

## 2. 门臂审计总表（16 policy 臂 + BP 隐式 stuffing_gate）

| 门臂 | verdict | 被拦 | sole | multi | primary | 唯一票 | 逐窗被拦 | sole 释放(信号/增量票) | sole mean/win/hyp | sole ret600 | recent sole (w0/w1) | ex-top2 token hyp | 关键理由 |
|---|---|---:|---:|---:|---:|---:|---|---|---|---|---|---:|---|
| `high_hold_peak_dry` | **keep** | 572 | 40 | 532 | 572 | 313 | {"w0":88,"w1":114,"w2":113,"w3":152,"w4":105} | 40/33 | 21.25% / 57.5% / 1.7B | 23.31% / 57.5% | 40 (w0 6/w1 7) | 0.2941B | sole 40 信号(34 票)静态 mean +21.25%/win 57.5%/hyp +1.702B 表面正，但已被引擎 A/B 连续否决同簇放宽：T436 G3 P-20261221-hhr-relax-1 athVsLaunchP… |
| `high_hold_long_gap` | **keep** | 175 | 0 | 175 | 146 | 82 | {"w0":21,"w1":25,"w2":41,"w3":56,"w4":32} | 0/0 | —% / —% / —B | —% / —% | 0 (w0 0/w1 0) | — | sole=0（175 条命中全部与其它臂共拦），任何单臂拆除/阈值放宽释放集为空；T392 恢复期豁免 600s 已落定。keep。 |
| `high_hold_60s_band` | **remove_gate** | 1480 | 45 | 1435 | 1147 | 755 | {"w0":181,"w1":301,"w2":283,"w3":431,"w4":284} | 45/36 | -4.84% / 42.22% / -0.4352B | -10.54% / 33.33% | 45 (w0 5/w1 17) | -0.6144B | 纯拆门/放宽均差：any 1480 信号/755 票 mean −4.23%/win 34.46%/hyp −12.52B；sole 45 信号/42 票 mean −4.84%/median −7.32%/win 42.2%/hyp −0… |
| `high_hold_mean180_premium` | **keep** | 525 | 21 | 504 | 89 | 354 | {"w0":63,"w1":97,"w2":87,"w3":161,"w4":117} | 21/19 | -5.02% / 23.81% / -0.2108B | -12.08% / 23.81% | 21 (w0 3/w1 4) | -0.6131B | sole 21 信号/21 票 mean −5.02%/median −15.13%/win 23.8%/hyp −0.211B，ret600 −12.08%/win 23.8%；近窗 w0 3 条 −13.65% win0、w1 4 条 … |
| `high_hold_thin_roundtrip` | **loosen_threshold** | 129 | 14 | 115 | 58 | 92 | {"w0":23,"w1":26,"w2":34,"w3":22,"w4":24} | 14/8 | 8.26% / 64.29% / 0.2314B | 37.24% / 64.29% | 14 (w0 1/w1 5) | 0.0045B | sole 14 信号/12 票 mean +8.26%/median +13.98%/win 64.3%/hyp +0.2314B、ret600 +37.24%/hyp 0.815B；但 4 票(3 信号? 富贵羊/羊羴羴/未央央/4) 在… |
| `high_hold_thin_turnover` | **keep** | 180 | 13 | 167 | 54 | 137 | {"w0":27,"w1":39,"w2":41,"w3":27,"w4":46} | 13/9 | 10.12% / 53.85% / 0.2631B | -9.82% / 30.77% | 13 (w0 2/w1 4) | -0.129B | sole 13 信号/10 票 mean +10.12%/win53.8%/hyp +0.263B、但 ret600 mean −9.82%/win30.8%、近窗 w0 2 条 +68.56%/w1 4 条 +18.80% 全靠 有羊运动… |
| `high_hold_ma60_deep_fall` | **keep** | 471 | 0 | 471 | 36 | 327 | {"w0":40,"w1":88,"w2":107,"w3":144,"w4":92} | 0/0 | —% / —% / —B | —% / —% | 0 (w0 0/w1 0) | — | sole=0（471 条命中全被其它臂共拦），任何放宽释放 0；GD-P-2 (-20,-15] 豁免已引擎 A/B reject（上轮 findings 留痕）；blocked mean −5.61%/win30.2%。keep。 |
| `high_hold_near_peak_high_cap` | **keep** | 270 | 5 | 265 | 16 | 179 | {"w0":45,"w1":46,"w2":51,"w3":66,"w4":62} | 5/4 | -28.56% / 0% / -0.2856B | -31.03% / 20% | 5 (w0 1/w1 1) | -0.1862B | sole 5 信号/4 票 mean −28.56%/win 0%/hyp −0.286B，ret600 −31.03%；放宽 marketCap 20→21/22/24 或 mcapFromPeakPct 20→18/15/10/5 释放… |
| `high_hold_holder_shrink` | **keep** | 714 | 7 | 707 | 79 | 403 | {"w0":58,"w1":141,"w2":162,"w3":219,"w4":134} | 7/7 | -6.64% / 57.14% / -0.0929B | -10.57% / 42.86% | 7 (w0 0/w1 0) | -0.1433B | sole 7 信号/7 票全部在 w2/w3（w0=w1=0），mean −6.64%/win57.1%/hyp −0.093B、ret600 −10.57%；放宽 delta/growth 阈值仅能释放这 7 条子集且全部为负/近窗无释放… |
| `high_hold_gap90` | **keep** | 481 | 25 | 456 | 56 | 199 | {"w0":67,"w1":81,"w2":94,"w3":117,"w4":122} | 25/18 | 5.82% / 56% / 0.291B | 4.45% / 36% | 25 (w0 9/w1 0) | -0.0685B | sole 25 信号/18 票 mean +5.82%/win56%/hyp +0.291B，但 ex-top2 token(榨季/未央央) 后 21 条 mean −1.63%/hyp −0.068B；近窗 w0 9 条 mean −2.… |
| `high_hold_launch_mcap_dump` | **keep** | 5 | 0 | 5 | 2 | 2 | {"w0":0,"w1":0,"w2":5,"w3":0,"w4":0} | 0/0 | —% / —% / —B | —% / —% | 0 (w0 0/w1 0) | — | sole=0（5 条命中全在 w2 且被其它臂共拦，mean −8.67%/win20%），放宽阈值释放 0；keep。 |
| `high_hold_sell_tick_heavy` | **keep** | 860 | 13 | 847 | 40 | 378 | {"w0":91,"w1":164,"w2":184,"w3":238,"w4":183} | 13/12 | -4.66% / 38.46% / -0.1212B | -23.98% / 0% | 13 (w0 3/w1 0) | -0.1707B | sole 13 信号/12 票 mean −4.66%/win38.5%/hyp −0.121B、ret600 −23.98%/win 0%；近窗 w0 3 条 −19.07% win0、w1 0；放宽阈值 56.71→55/54/53/5… |
| `high_hold_act90_heavy` | **keep** | 570 | 4 | 566 | 10 | 330 | {"w0":71,"w1":103,"w2":110,"w3":171,"w4":115} | 4/4 | 88.63% / 50% / 0.709B | 83.14% / 50% | 4 (w0 0/w1 1) | -0.1066B | sole 4 信号/4 票 hyp +0.709B 但由 我们 0x2a80053e 单条 +404.62% 驱动，ex-top2 token 后 2 条 mean −26.65%/hyp −0.107B；近窗 w1 1 条 +3.18%、… |
| `high_hold_anchor_whale_buy` | **keep** | 754 | 10 | 744 | 15 | 521 | {"w0":82,"w1":130,"w2":136,"w3":224,"w4":182} | 10/9 | -11.05% / 30% / -0.2209B | -9.42% / 40% | 10 (w0 1/w1 3) | -0.3726B | sole 10 信号/10 票 mean −11.05%/win30%/hyp −0.221B、ret600 −9.42%/win40%；近窗 w1 3 条 −20.22% win33%、w0 1 条（Declaude 已成交）；放宽阈值 … |
| `high_hold_net_buy_negative` | **keep** | 900 | 13 | 887 | 15 | 478 | {"w0":101,"w1":164,"w2":204,"w3":260,"w4":171} | 13/10 | -13.18% / 30.77% / -0.3426B | -17.79% / 23.08% | 13 (w0 3/w1 1) | -0.4871B | sole 13 信号/10 票 mean −13.18%/win30.8%/hyp −0.343B、ret600 −17.79%/win23.1%；近窗 w0 3 条 +4.47% win66.7%、w1 1 条 −44.19%；放宽 0→… |
| `high_hold_sybil_cluster_overhang` | **keep** | 229 | 15 | 214 | 15 | 124 | {"w0":24,"w1":18,"w2":39,"w3":89,"w4":59} | 15/10 | 10.05% / 40% / 0.3016B | -2.69% / 33.33% | 15 (w0 3/w1 2) | -0.2643B | sole 15 信号/11 票 mean +10.05%/win40%/hyp +0.302B 但集中于 far w4（w4 7 条 +34.74%：🧲+108.8、大羊线×3 +46.8/+58.5/+68.9），近窗 w0 3 条 −… |
| `stuffing_gate` | **keep** | 163 | 1 | 162 | 1 | 59 | {"w0":32,"w1":16,"w2":36,"w3":34,"w4":45} | 1/1 | 53.04% / 100% / 0.1061B | 180.21% / 100% | 1 (w0 0/w1 0) | — | BP 隐式门（buyPoint=stuffingOnly，exactEqualBlockMaxWallets>=8，非 policy factorCheckArmActivate；tf 无该键无反事实阈值扫）：命中 163 信号/59 票 … |

> sole=blockedGates 仅本臂（拆臂/单阈值放宽释放上界）；multi=与其它臂共拦（去本臂仍被拦，不可单独归因）；primary=prim.code 主拦臂。完整的逐臂 afterRemoveArm/remainingBlockerCountDistribution/soleSignalsDetail/thresholdOptions 见 JSON `gateInjuryReview[]`。

### 2.1 逐臂结论与放宽阈值扫读（摘要）

- **high_hold_peak_dry**（点位形态·冲高后流动性缩水｜postPeakLiqPct <= 8 AND athVsLaunchPct >= 100 AND relTrades60s <= 25）verdict=`keep`：被拦 572 / sole 40 / multi 532 / primary 572 / 313 票；sole 静态 mean 21.25% / win 57.5% / hyp 1.7B；ret600 23.31% / win 57.5%；近窗 w0/w1 sole 6/7 条。
  - 理由：sole 40 信号(34 票)静态 mean +21.25%/win 57.5%/hyp +1.702B 表面正，但已被引擎 A/B 连续否决同簇放宽：T436 G3 P-20261221-hhr-relax-1 athVsLaunchPct 100→300 overall ΔROI −1.70pt / recent −0.46pt / HHR ROI 24.81→18.98% reject；G-P-20261220-4 postPeakLiqPct 8→5 overall −1.00pt / recent −0.46pt / HHR −4.06pt reject；GD-P-1 (4,8] 豁免已否决。本轮复核：ppl 8→5 释放 20 信号 recent(w0+w1) 5 条 mean −10.34%（w1 4 条 −18.68% win0）且 14 个增量票 mean −0.33%/hyp −0.009B；ppl 8→6 近期 0 释放且 ex-top2 token 仅 −0.002B；ath 放宽释放 夯(已成交 top5)/SOMA 簇且 w1 负；relTrades60s 放宽仅 SOMA/夯且 w1 0 释放；sole hyp 高度集中在 夯/SOMA（ex-top2 token rest 37 条 hyp +0.294 表面仍正但引擎 A/B 已否证阈值域）。keep。
  - 阈值扫描（前10项，全部见 JSON）：ppl=7: 释放4信号/4票/增量3（w0 0 -%, w1 0 -%）；ppl=6: 释放7信号/6票/增量5（w0 0 -%, w1 0 -%）；ppl=5: 释放20信号/15票/增量14（w0 1 23.05%, w1 4 -18.68%）；ppl=4: 释放25信号/20票/增量19（w0 2 22.59%, w1 5 -12.21%）；ppl=3: 释放29信号/24票/增量23（w0 4 14.96%, w1 5 -12.21%）；ppl=2: 释放35信号/29票/增量28（w0 6 50.45%, w1 7 -6.01%）；ppl=1: 释放38信号/32票/增量31（w0 6 50.45%, w1 7 -6.01%）；ath=110: 释放5信号/3票/增量3（w0 0 -%, w1 1 -3.59%）；ath=120: 释放11信号/9票/增量9（w0 1 11.82%, w1 1 -3.59%）；ath=150: 释放24信号/20票/增量20（w0 3 12.27%, w1 2 -6.61%）
  - 主要共拦臂：high_hold_60s_band:257、high_hold_net_buy_negative:228、high_hold_sell_tick_heavy:189、high_hold_holder_shrink:178、high_hold_anchor_whale_buy:125、high_hold_mean180_premium:110、high_hold_gap90:100、high_hold_thin_turnover:70
  - 台账：T317续七；T344/T346/T348/T349/T350；T403；T411；T432 G-P-20261220-4（ppl 8→5 引擎 A/B reject）；T436 G3 P-20261221-hhr-relax-1（ath 100→300 引擎 A/B reject）；GD-P-1 已否决
- **high_hold_long_gap**（流动性·买前长断档｜maxTickGapSec >= 300 AND secSinceLastLongTickGap < 600）verdict=`keep`：被拦 175 / sole 0 / multi 175 / primary 146 / 82 票；sole 静态 mean —% / win —% / hyp —B；ret600 —% / win —%；近窗 w0/w1 sole 0/0 条。
  - 理由：sole=0（175 条命中全部与其它臂共拦），任何单臂拆除/阈值放宽释放集为空；T392 恢复期豁免 600s 已落定。keep。
  - 阈值扫描（前10项，全部见 JSON）：gap=400: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；gap=600: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；gap=900: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；sec=500: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；sec=300: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；sec=100: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）
  - 主要共拦臂：high_hold_gap90:116、high_hold_60s_band:87、high_hold_anchor_whale_buy:55、high_hold_mean180_premium:51、high_hold_sell_tick_heavy:44、high_hold_holder_shrink:43、high_hold_net_buy_negative:42、high_hold_peak_dry:29
  - 台账：T317续七；T392 恢复期豁免 600s 已落定
- **high_hold_60s_band**（点位形态·60秒涨幅不在缓慢抬升带｜chg60Pct < 0 OR chg60Pct > 15）verdict=`remove_gate`（migration_only（仅「迁入 pointType criterion + 主包 P27 触发条件」替代方案；纯拆门/纯放宽=keep/rejected，见 pureRemoveAssessment））：被拦 1480 / sole 45 / multi 1435 / primary 1147 / 755 票；sole 静态 mean -4.84% / win 42.22% / hyp -0.4352B；ret600 -10.54% / win 33.33%；近窗 w0/w1 sole 5/17 条。
  - 理由：纯拆门/放宽均差：any 1480 信号/755 票 mean −4.23%/win 34.46%/hyp −12.52B；sole 45 信号/42 票 mean −4.84%/median −7.32%/win 42.2%/hyp −0.435B、ret600 −10.54%/win 33.3%、ex-top2 token rest 43 条 hyp −0.614B（剔除 狂徒末路/屎壳郎自拉 后仍负）；近窗 w1 17 条 −7.32% win35.3%，w0 5 条 +19.18% 但其中 羊/病毒2027 已成交；下沿 lo=-2 仅释放 5 条（w0 2 +24.9% inc、w1 1 已成交、w3 −31.6、w4 +7.96；ret600 整体 −17.03% win20%）上沿 hi=16/20 近窗 w1 负（−18.14%）。故纯拆门/纯阈值放宽 verdict=keep（rejected）。但用户新提案「迁入 pointType criterion + 主包 P27 触发条件、从 policy 激活集移除」与纯拆门不等价且保留带过滤：全部 62 笔成交信号 chg60Pct 均 ∈[0,15]（0 丢失），出带 1480 条现无一成交；迁入触发层可避免出带帧消耗 P27 maxTriggers=3 与 triggerCooldownSec=30（审计相邻信号间隔最小 30.15s，22/62 成交前有被 60s_band 拦的帧、中位间隔 54.9s），潜在释放 335 个仅出带票/216 个已耗尽 3 次触发（w0+w1 107 个 window-token）——列独立候选 A2-HHR-0635-band-migrate（direction remove_gate，migration_only）。
  - 阈值扫描（前10项，全部见 JSON）：lo=-2: 释放5信号/5票/增量4（w0 2 24.92%, w1 1 25.83%）；lo=-5: 释放16信号/16票/增量12（w0 4 16.69%, w1 6 4.55%）；lo=-10: 释放27信号/25票/增量21（w0 4 16.69%, w1 11 -5.03%）；lo=-15: 释放31信号/28票/增量24（w0 4 16.69%, w1 12 -4.17%）；lo=-20: 释放37信号/34票/增量29（w0 4 16.69%, w1 13 -6.49%）；hi=16: 释放2信号/2票/增量2（w0 0 -%, w1 2 -18.14%）；hi=18: 释放3信号/3票/增量2（w0 1 29.15%, w1 2 -18.14%）；hi=20: 释放3信号/3票/增量2（w0 1 29.15%, w1 2 -18.14%）；hi=25: 释放5信号/5票/增量4（w0 1 29.15%, w1 2 -18.14%）；hi=30: 释放7信号/7票/增量6（w0 1 29.15%, w1 4 -10.02%）
  - 主要共拦臂：high_hold_net_buy_negative:641、high_hold_sell_tick_heavy:559、high_hold_anchor_whale_buy:551、high_hold_act90_heavy:492、high_hold_holder_shrink:489、high_hold_ma60_deep_fall:424、high_hold_mean180_premium:382、high_hold_peak_dry:257
  - 台账：T317续八；T403；T411（54/55 重触发成交前序被 60s_band 拒）；GD-IP-5 已否决；用户 2026-12-21 migration 提案
- **high_hold_mean180_premium**（点位形态·近180秒均价升水过高｜priceVsMean180Pct > 12）verdict=`keep`：被拦 525 / sole 21 / multi 504 / primary 89 / 354 票；sole 静态 mean -5.02% / win 23.81% / hyp -0.2108B；ret600 -12.08% / win 23.81%；近窗 w0/w1 sole 3/4 条。
  - 理由：sole 21 信号/21 票 mean −5.02%/median −15.13%/win 23.8%/hyp −0.211B，ret600 −12.08%/win 23.8%；近窗 w0 3 条 −13.65% win0、w1 4 条 −3.57% win25；阈值放宽 12→18 释放 14 条（w0 1 −6.17%、w1 3 0.37% win33%、w3 5 −21.1%）/→25 释放 21 条近窗 −13.65/−3.57 全负。keep。
  - 阈值扫描（前10项，全部见 JSON）：t=15: 释放8信号/8票/增量7（w0 1 -6.17%, w1 1 -6.83%）；t=18: 释放14信号/14票/增量13（w0 1 -6.17%, w1 3 0.37%）；t=20: 释放15信号/15票/增量13（w0 1 -6.17%, w1 3 0.37%）；t=25: 释放21信号/21票/增量19（w0 3 -13.65%, w1 4 -3.57%）；t=30: 释放21信号/21票/增量19（w0 3 -13.65%, w1 4 -3.57%）
  - 主要共拦臂：high_hold_60s_band:382、high_hold_anchor_whale_buy:229、high_hold_near_peak_high_cap:185、high_hold_peak_dry:110、high_hold_act90_heavy:96、high_hold_sell_tick_heavy:93、high_hold_gap90:91、high_hold_sybil_cluster_overhang:71
  - 台账：T317续九
- **high_hold_thin_roundtrip**（反作弊识别·原数往返微单撑线｜exactRoundTripSellSharePct >= 60 AND crossWalletExactSellCount >= 2 AND actAvgTradeBnb / marketAvgTradeBnb10m <= 0.3）verdict=`loosen_threshold`：被拦 129 / sole 14 / multi 115 / primary 58 / 92 票；sole 静态 mean 8.26% / win 64.29% / hyp 0.2314B；ret600 37.24% / win 64.29%；近窗 w0/w1 sole 1/5 条。
  - 理由：sole 14 信号/12 票 mean +8.26%/median +13.98%/win 64.3%/hyp +0.2314B、ret600 +37.24%/hyp 0.815B；但 4 票(3 信号? 富贵羊/羊羴羴/未央央/4) 在基线同窗已有成交 → 增量 token 8 个 mean +3.51%/win50/hyp +0.056B、增量 ret600 +39.98%。放宽候选：crossWalletExactSellCount 2→7（空档 5–9）释放 11 信号/9 票/增量 6 票 mean +14.51%/win72.7%/hyp +0.3192B、ex-top2 token +0.0924、5/5 窗正、recent 5 条 +7.43%/win60，但近窗增量仅 2 票（羊皇帝 −6.6 / Cheegyu +15.35）；avgTradeRatio 0.3→0.2（空档 0.196–0.214）释放 5 信号/4 票/增量 3 票 mean +24.89%/win100%/hyp +0.2489B、0 loser、recent 仅 w1 2 条（增量 1 票 Cheegyu +15.35）。两阈值互斥；verdict=loosen_threshold（两候选入 loosenCandidates，须 skeptic+五窗 A/B）。
  - 阈值扫描（前10项，全部见 JSON）：ratio=0.2: 释放undefined信号/undefined票/增量-（w0 0 -%, w1 0 -%）；cross=7: 释放undefined信号/undefined票/增量-（w0 0 -%, w1 0 -%）；share=65: 释放1信号/1票/增量0（w0 0 -%, w1 0 -%）；share=70: 释放2信号/2票/增量0（w0 0 -%, w1 1 12.61%）；share=75: 释放4信号/4票/增量2（w0 0 -%, w1 3 1.1%）；share=80: 释放6信号/6票/增量4（w0 0 -%, w1 3 1.1%）；share=85: 释放11信号/10票/增量6（w0 1 22.4%, w1 5 -1.98%）；cross=3: 释放3信号/3票/增量2（w0 1 22.4%, w1 0 -%）；cross=4: 释放8信号/7票/增量5（w0 1 22.4%, w1 2 13.98%）；cross=5: 释放10信号/8票/增量6（w0 1 22.4%, w1 4 3.69%）
  - 主要共拦臂：high_hold_gap90:54、high_hold_sell_tick_heavy:51、high_hold_thin_turnover:37、high_hold_peak_dry:34、high_hold_60s_band:30、high_hold_net_buy_negative:22、high_hold_mean180_premium:18、high_hold_holder_shrink:13
  - 台账：T344；T411；上轮 A2-HHR-0237-1/2（未进 A/B 留档）
- **high_hold_thin_turnover**（活跃度流动性·高市值低换手空心｜marketCap >= 12 AND actTotalBnb60s / marketCap < 0.03）verdict=`keep`：被拦 180 / sole 13 / multi 167 / primary 54 / 137 票；sole 静态 mean 10.12% / win 53.85% / hyp 0.2631B；ret600 -9.82% / win 30.77%；近窗 w0/w1 sole 2/4 条。
  - 理由：sole 13 信号/10 票 mean +10.12%/win53.8%/hyp +0.263B、但 ret600 mean −9.82%/win30.8%、近窗 w0 2 条 +68.56%/w1 4 条 +18.80% 全靠 有羊运动+币安电影 两票（ex-top2 token rest 9 条 mean −7.17%/win33.3%/hyp −0.129B、ret600 −17.56%），远窗 w2 −11.66%、w3 −19.74%；阈值放宽 mc→18 释放 12 条 same ex-top2 负、volmc→0.02 释放 4 条仅 w0 1 条正且 far 负。keep（近期强但集中 2 票且远窗/去 top2 负，不立候选）。
  - 阈值扫描（前10项，全部见 JSON）：mc=13: 释放4信号/3票/增量3（w0 0 -%, w1 2 29.46%）；mc=14: 释放5信号/4票/增量3（w0 0 -%, w1 2 29.46%）；mc=15: 释放8信号/6票/增量5（w0 0 -%, w1 4 18.8%）；mc=16: 释放8信号/6票/增量5（w0 0 -%, w1 4 18.8%）；mc=18: 释放12信号/10票/增量9（w0 1 79.62%, w1 4 18.8%）；volmc=0.025: 释放2信号/2票/增量2（w0 0 -%, w1 0 -%）；volmc=0.02: 释放4信号/4票/增量4（w0 1 57.49%, w1 0 -%）；volmc=0.015: 释放5信号/5票/增量5（w0 1 57.49%, w1 1 27.91%）；volmc=0.01: 释放8信号/6票/增量6（w0 1 57.49%, w1 4 18.8%）
  - 主要共拦臂：high_hold_gap90:76、high_hold_peak_dry:70、high_hold_sell_tick_heavy:58、high_hold_net_buy_negative:45、high_hold_holder_shrink:38、high_hold_thin_roundtrip:37、high_hold_long_gap:27、high_hold_60s_band:14
  - 台账：T344；T411
- **high_hold_ma60_deep_fall**（点位形态·买前1分钟均价深跌反抽｜priceMa60SlopePct < -15）verdict=`keep`：被拦 471 / sole 0 / multi 471 / primary 36 / 327 票；sole 静态 mean —% / win —% / hyp —B；ret600 —% / win —%；近窗 w0/w1 sole 0/0 条。
  - 理由：sole=0（471 条命中全被其它臂共拦），任何放宽释放 0；GD-P-2 (-20,-15] 豁免已引擎 A/B reject（上轮 findings 留痕）；blocked mean −5.61%/win30.2%。keep。
  - 阈值扫描（前10项，全部见 JSON）：t=-16: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；t=-18: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；t=-20: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；t=-25: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；t=-30: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）
  - 主要共拦臂：high_hold_60s_band:424、high_hold_net_buy_negative:384、high_hold_holder_shrink:291、high_hold_sell_tick_heavy:275、high_hold_act90_heavy:261、high_hold_anchor_whale_buy:175、stuffing_gate:56、high_hold_peak_dry:53
  - 台账：T348；GD-P-2 已引擎 A/B reject
- **high_hold_near_peak_high_cap**（点位形态·高市值贴近峰顶｜marketCap >= 20 AND mcapFromPeakPct <= 20）verdict=`keep`：被拦 270 / sole 5 / multi 265 / primary 16 / 179 票；sole 静态 mean -28.56% / win 0% / hyp -0.2856B；ret600 -31.03% / win 20%；近窗 w0/w1 sole 1/1 条。
  - 理由：sole 5 信号/4 票 mean −28.56%/win 0%/hyp −0.286B，ret600 −31.03%；放宽 marketCap 20→21/22/24 或 mcapFromPeakPct 20→18/15/10/5 释放集全部负（w0/w1 0-1 条 −31~−34%）。keep。
  - 阈值扫描（前10项，全部见 JSON）：mc=21: 释放2信号/2票/增量2（w0 0 -%, w1 1 -34.23%）；mc=22: 释放4信号/3票/增量3（w0 1 -31.15%, w1 1 -34.23%）；mc=24: 释放5信号/4票/增量4（w0 1 -31.15%, w1 1 -34.23%）；mc=25: 释放5信号/4票/增量4（w0 1 -31.15%, w1 1 -34.23%）；po=18: 释放1信号/1票/增量1（w0 0 -%, w1 1 -34.23%）；po=15: 释放1信号/1票/增量1（w0 0 -%, w1 1 -34.23%）；po=10: 释放1信号/1票/增量1（w0 0 -%, w1 1 -34.23%）；po=5: 释放2信号/2票/增量2（w0 1 -31.15%, w1 1 -34.23%）
  - 主要共拦臂：high_hold_60s_band:189、high_hold_mean180_premium:185、high_hold_anchor_whale_buy:129、high_hold_act90_heavy:96、high_hold_peak_dry:52、high_hold_sell_tick_heavy:42、high_hold_gap90:40、high_hold_sybil_cluster_overhang:36
  - 台账：T349
- **high_hold_holder_shrink**（参与结构·峰后持币人数净减少｜holdersNow - holdersAtHigh <= -5 OR growthPct <= -10）verdict=`keep`：被拦 714 / sole 7 / multi 707 / primary 79 / 403 票；sole 静态 mean -6.64% / win 57.14% / hyp -0.0929B；ret600 -10.57% / win 42.86%；近窗 w0/w1 sole 0/0 条。
  - 理由：sole 7 信号/7 票全部在 w2/w3（w0=w1=0），mean −6.64%/win57.1%/hyp −0.093B、ret600 −10.57%；放宽 delta/growth 阈值仅能释放这 7 条子集且全部为负/近窗无释放；GD-IP-3 已否决。keep。
  - 阈值扫描（前10项，全部见 JSON）：delta_max=-8: 释放1信号/1票/增量1（w0 0 -%, w1 0 -%）；delta_max=-10: 释放1信号/1票/增量1（w0 0 -%, w1 0 -%）；growth_max=-15: 释放4信号/4票/增量4（w0 0 -%, w1 0 -%）
  - 主要共拦臂：high_hold_60s_band:489、high_hold_net_buy_negative:477、high_hold_sell_tick_heavy:396、high_hold_ma60_deep_fall:291、high_hold_anchor_whale_buy:242、high_hold_act90_heavy:222、high_hold_peak_dry:178、high_hold_gap90:123
  - 台账：T350；GD-IP-3 已否决
- **high_hold_gap90**（流动性·交易途中90秒空窗｜maxTickGapAfter20TradesSec > 90 AND famousLifetimeBuyBnb < 1.0）verdict=`keep`：被拦 481 / sole 25 / multi 456 / primary 56 / 199 票；sole 静态 mean 5.82% / win 56% / hyp 0.291B；ret600 4.45% / win 36%；近窗 w0/w1 sole 9/0 条。
  - 理由：sole 25 信号/18 票 mean +5.82%/win56%/hyp +0.291B，但 ex-top2 token(榨季/未央央) 后 21 条 mean −1.63%/hyp −0.068B；近窗 w0 9 条 mean −2.21%/win44.4%（增量 6 票 mean −4.83% win33%）、w1 0 条；far w2 +14.9%、w4 +22.9%。放宽 gap 90→110/120/150/180/240/300 近窗 w0 全负（−2.2~−8.5%）、w1 恒 0，famous<1.0→0.5/0.3 近窗 w0 1 条 −9.48%、w1 0；G-P-20261220-3 旧方向已被上轮新窗否定。keep。
  - 阈值扫描（前10项，全部见 JSON）：gap=100: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；gap=110: 释放3信号/2票/增量2（w0 3 -4.83%, w1 0 -%）；gap=120: 释放6信号/5票/增量5（w0 4 -8.49%, w1 0 -%）；gap=150: 释放11信号/8票/增量8（w0 5 -6.79%, w1 0 -%）；gap=180: 释放13信号/10票/增量10（w0 5 -6.79%, w1 0 -%）；gap=240: 释放20信号/15票/增量15（w0 9 -2.21%, w1 0 -%）；gap=300: 释放21信号/16票/增量16（w0 9 -2.21%, w1 0 -%）；gap=600: 释放21信号/16票/增量16（w0 9 -2.21%, w1 0 -%）；fam=0.8: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；fam=0.6: 释放1信号/1票/增量1（w0 0 -%, w1 0 -%）
  - 主要共拦臂：high_hold_60s_band:220、high_hold_sell_tick_heavy:148、high_hold_anchor_whale_buy:129、high_hold_holder_shrink:123、high_hold_net_buy_negative:117、high_hold_long_gap:116、high_hold_peak_dry:100、high_hold_mean180_premium:91
  - 台账：T406；T411；G-P-20261220-3 已被新窗否定
- **high_hold_launch_mcap_dump**（点位形态·首笔高市值回落｜marketCap * firstPrice / currentPrice > 25 AND earlyReturn < 0）verdict=`keep`：被拦 5 / sole 0 / multi 5 / primary 2 / 2 票；sole 静态 mean —% / win —% / hyp —B；ret600 —% / win —%；近窗 w0/w1 sole 0/0 条。
  - 理由：sole=0（5 条命中全在 w2 且被其它臂共拦，mean −8.67%/win20%），放宽阈值释放 0；keep。
  - 阈值扫描（前10项，全部见 JSON）：mc=30: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；mc=40: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；er=-5: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）；er=-10: 释放0信号/0票/增量0（w0 0 -%, w1 0 -%）
  - 主要共拦臂：high_hold_sell_tick_heavy:5、high_hold_net_buy_negative:4、high_hold_60s_band:3、high_hold_act90_heavy:3、stuffing_gate:3、high_hold_ma60_deep_fall:2、high_hold_sybil_cluster_overhang:2、high_hold_anchor_whale_buy:1
  - 台账：T415
- **high_hold_sell_tick_heavy**（参与结构·卖笔数占比偏高｜buyCountRatioPct <= 56.71）verdict=`keep`：被拦 860 / sole 13 / multi 847 / primary 40 / 378 票；sole 静态 mean -4.66% / win 38.46% / hyp -0.1212B；ret600 -23.98% / win 0%；近窗 w0/w1 sole 3/0 条。
  - 理由：sole 13 信号/12 票 mean −4.66%/win38.5%/hyp −0.121B、ret600 −23.98%/win 0%；近窗 w0 3 条 −19.07% win0、w1 0；放宽阈值 56.71→55/54/53/52/50 近窗 w0 全负或 −1.3%、w1 恒 0；T432 P1 已五窗 A/B 正向落定。keep。
  - 阈值扫描（前10项，全部见 JSON）：t=56: 释放1信号/1票/增量1（w0 0 -%, w1 0 -%）；t=55: 释放4信号/4票/增量4（w0 1 -1.3%, w1 0 -%）；t=54: 释放7信号/7票/增量7（w0 1 -1.3%, w1 0 -%）；t=53: 释放9信号/9票/增量9（w0 1 -1.3%, w1 0 -%）；t=52: 释放12信号/11票/增量11（w0 2 -11.31%, w1 0 -%）；t=50: 释放13信号/12票/增量12（w0 3 -19.07%, w1 0 -%）
  - 主要共拦臂：high_hold_60s_band:559、high_hold_net_buy_negative:495、high_hold_holder_shrink:396、high_hold_act90_heavy:310、high_hold_anchor_whale_buy:292、high_hold_ma60_deep_fall:275、high_hold_peak_dry:189、high_hold_gap90:148
  - 台账：T432 P1 五窗 A/B 正向落定（PT283/PT284）
- **high_hold_act90_heavy**（点位形态·90秒成交额高位放量后降温｜actTotalBnb90s >= 6.7491026058394485）verdict=`keep`：被拦 570 / sole 4 / multi 566 / primary 10 / 330 票；sole 静态 mean 88.63% / win 50% / hyp 0.709B；ret600 83.14% / win 50%；近窗 w0/w1 sole 0/1 条。
  - 理由：sole 4 信号/4 票 hyp +0.709B 但由 我们 0x2a80053e 单条 +404.62% 驱动，ex-top2 token 后 2 条 mean −26.65%/hyp −0.107B；近窗 w1 1 条 +3.18%、w0 0；放宽阈值 6.749→7.5/8/9/10/12 近窗仅 w1 1 条 +3.18%、其余负；T432 P2 已五窗 A/B 正向落定。keep。
  - 阈值扫描（前10项，全部见 JSON）：t=7.5: 释放2信号/2票/增量2（w0 0 -%, w1 1 3.18%）；t=8: 释放2信号/2票/增量2（w0 0 -%, w1 1 3.18%）；t=9: 释放3信号/3票/增量3（w0 0 -%, w1 1 3.18%）；t=10: 释放3信号/3票/增量3（w0 0 -%, w1 1 3.18%）；t=12: 释放4信号/4票/增量4（w0 0 -%, w1 1 3.18%）
  - 主要共拦臂：high_hold_60s_band:492、high_hold_net_buy_negative:337、high_hold_sell_tick_heavy:310、high_hold_anchor_whale_buy:270、high_hold_ma60_deep_fall:261、high_hold_holder_shrink:222、high_hold_near_peak_high_cap:96、high_hold_mean180_premium:96
  - 台账：T432 P2 五窗 A/B 正向落定（披露 QI 毕业误伤）
- **high_hold_anchor_whale_buy**（参与结构·买点前15秒单笔大额买单｜anchor15sMaxBuyBnb >= 0.2943118412427969）verdict=`keep`：被拦 754 / sole 10 / multi 744 / primary 15 / 521 票；sole 静态 mean -11.05% / win 30% / hyp -0.2209B；ret600 -9.42% / win 40%；近窗 w0/w1 sole 1/3 条。
  - 理由：sole 10 信号/10 票 mean −11.05%/win30%/hyp −0.221B、ret600 −9.42%/win40%；近窗 w1 3 条 −20.22% win33%、w0 1 条（Declaude 已成交）；放宽阈值 0.294→0.32/0.35/0.4/0.45/0.5 近窗 w1 恒 −20.22%、w0 至多已成交 1 条；T433 P-10 已五窗 A/B 正向。keep。
  - 阈值扫描（前10项，全部见 JSON）：t=0.32: 释放4信号/4票/增量4（w0 0 -%, w1 3 -20.22%）；t=0.35: 释放5信号/5票/增量4（w0 1 11.32%, w1 3 -20.22%）；t=0.4: 释放5信号/5票/增量4（w0 1 11.32%, w1 3 -20.22%）；t=0.45: 释放7信号/7票/增量6（w0 1 11.32%, w1 3 -20.22%）；t=0.5: 释放9信号/9票/增量8（w0 1 11.32%, w1 3 -20.22%）
  - 主要共拦臂：high_hold_60s_band:551、high_hold_sell_tick_heavy:292、high_hold_net_buy_negative:271、high_hold_act90_heavy:270、high_hold_holder_shrink:242、high_hold_mean180_premium:229、high_hold_ma60_deep_fall:175、high_hold_near_peak_high_cap:129
  - 台账：T433 P-10 五窗 A/B 正向落定
- **high_hold_net_buy_negative**（卖压出货·高点净买比转负｜tradesNetBuyRatioLongWin <= 0）verdict=`keep`：被拦 900 / sole 13 / multi 887 / primary 15 / 478 票；sole 静态 mean -13.18% / win 30.77% / hyp -0.3426B；ret600 -17.79% / win 23.08%；近窗 w0/w1 sole 3/1 条。
  - 理由：sole 13 信号/10 票 mean −13.18%/win30.8%/hyp −0.343B、ret600 −17.79%/win23.1%；近窗 w0 3 条 +4.47% win66.7%、w1 1 条 −44.19%；放宽 0→−5/−10/−20 仅 w0 1-2 条正、w1 0、far negative；T436 G1 已五窗 A/B 正向落定。keep。
  - 阈值扫描（前10项，全部见 JSON）：t=-5: 释放3信号/3票/增量3（w0 1 28.71%, w1 0 -%）；t=-10: 释放4信号/3票/增量3（w0 2 31.29%, w1 0 -%）；t=-20: 释放7信号/5票/增量5（w0 2 31.29%, w1 0 -%）；t=-30: 释放8信号/6票/增量6（w0 3 4.47%, w1 0 -%）；t=-40: 释放12信号/9票/增量9（w0 3 4.47%, w1 1 -44.19%）
  - 主要共拦臂：high_hold_60s_band:641、high_hold_sell_tick_heavy:495、high_hold_holder_shrink:477、high_hold_ma60_deep_fall:384、high_hold_act90_heavy:337、high_hold_anchor_whale_buy:271、high_hold_peak_dry:228、high_hold_gap90:117
  - 台账：T436 G1 五窗 A/B 正向落定（PT288）
- **high_hold_sybil_cluster_overhang**（参与结构·Sybil 大簇持仓过重｜sybilClusterHolderCircPct >= 18.8）verdict=`keep`：被拦 229 / sole 15 / multi 214 / primary 15 / 124 票；sole 静态 mean 10.05% / win 40% / hyp 0.3016B；ret600 -2.69% / win 33.33%；近窗 w0/w1 sole 3/2 条。
  - 理由：sole 15 信号/11 票 mean +10.05%/win40%/hyp +0.302B 但集中于 far w4（w4 7 条 +34.74%：🧲+108.8、大羊线×3 +46.8/+58.5/+68.9），近窗 w0 3 条 −27.87% win0、w1 2 条 −17.93% win0、w2 1 条 −21.25%，ex-top2 token 后 11 条 mean −12.02%/win18.2%/hyp −0.264B；放宽阈值 18.8→20/22/24/26/30 近窗 w0/w1 仍全负或 0；本轮 PT289 刚 A/B 正向落定。keep。
  - 阈值扫描（前10项，全部见 JSON）：t=20: 释放3信号/3票/增量2（w0 0 -%, w1 1 -22.81%）；t=22: 释放8信号/6票/增量5（w0 2 -27.86%, w1 1 -22.81%）；t=24: 释放11信号/8票/增量7（w0 2 -27.86%, w1 2 -17.93%）；t=26: 释放13信号/9票/增量8（w0 2 -27.86%, w1 2 -17.93%）；t=30: 释放14信号/10票/增量9（w0 3 -27.87%, w1 2 -17.93%）
  - 主要共拦臂：high_hold_60s_band:145、high_hold_anchor_whale_buy:76、high_hold_mean180_premium:71、high_hold_sell_tick_heavy:60、high_hold_net_buy_negative:58、high_hold_holder_shrink:48、high_hold_act90_heavy:40、high_hold_peak_dry:39
  - 台账：T437 G1 五窗 A/B 正向落定（PT289/FP148）
- **stuffing_gate**（BP77·同块等额塞单｜exactEqualBlockMaxWallets >= 8（BP code gate；policy buyPoint=stuffingOnly））verdict=`keep`：被拦 163 / sole 1 / multi 162 / primary 1 / 59 票；sole 静态 mean 53.04% / win 100% / hyp 0.1061B；ret600 180.21% / win 100%；近窗 w0/w1 sole 0/0 条。
  - 理由：BP 隐式门（buyPoint=stuffingOnly，exactEqualBlockMaxWallets>=8，非 policy factorCheckArmActivate；tf 无该键无反事实阈值扫）：命中 163 信号/59 票 mean +1.40%/win36.8%；sole 仅 1 条（w4 老吴 ret300 +53.04%/max600 +314.73，近窗 0 条），其余 162 条均与 FP 臂共拦；按契约不改 BP 隐式门，keep。
  - 主要共拦臂：high_hold_60s_band:114、high_hold_net_buy_negative:94、high_hold_sell_tick_heavy:92、high_hold_holder_shrink:76、high_hold_act90_heavy:68、high_hold_anchor_whale_buy:66、high_hold_ma60_deep_fall:56、high_hold_peak_dry:37
  - 台账：T403 静态复核 stuffing_gate 13 条

## 3. 用户新提案专项评估：high_hold_60s_band 迁入 pointType criterion + P27 触发条件

**用户原话**：「我提案一个修改，如果 high_hold_60s_band 去掉会导致效果下跌，我建议把条件直接放到 point Type 因子以及信号触发因子中，这样可能能增加一些召回」

### 3.1 先核「去掉该门臂」会怎样（纯拆门反事实）

- 被拦全集：**1480 信号 / 755 票**（w0 181 / w1 301 / w2 283 / w3 431 / w4 284），ret300 mean -4.23% / median -12.24% / win 34.46% / hyp -12.5163B；其中 sole **45 信号 / 42 票**、multi 1435、primary 1147。
- sole 释放集（去本臂唯一释放）：mean −4.84% / median −7.32% / win 42.2% / hyp −0.435B；ret600 mean −10.54% / win 33.3%；逐窗：w0 5 条 +19.18%（80% 胜，但 2 票已在基线成交）、w1 17 条 −7.32%（35.3% 胜）、w2 3 条 −3.01%、w3 12 条 −12.87%、w4 8 条 −3.19%；recent(w0+w1) 22 条合并 mean −1.30% / hyp −0.057B。
- 坏票反证：15/45 sole ret300≤−20%（最差 NOM −52.71、躺羊 −51.79、doom −55.94）；ex-top2 token（狂徒末路/屎壳郎自拉）后 43 条 mean −7.14% / win 39.5% / hyp −0.614B。出带信号中 max600≥100 共 147 条但仅 1 条 sole（QLYPHS max600 105.18 / ret300 43.36），其余均与其它臂共拦。
- 子阈值放宽同样不成立：下沿 0→-2 仅释放 5 条（w0 Doom/QLYPHS 增量 +24.9%、w1 病毒2027 已成交、w3 淘淘 −31.6%、w4 who +7.96；ret600 整体 −17.03%/win20%）；上沿 15→25 释放 5 条 w1 2 条 −18.14%/win0%。
- **结论**：纯拆门 / 纯阈值放宽 = **keep（rejected）**；用户「去掉会跌」判断被当前五窗数据支持。

### 3.2 迁移替代方案（与纯拆门不等价）

- **拟改法**：`high_hold_retail.condition` 追加 `AND chg60Pct >= 0 AND chg60Pct <= 15`；主包 P27 专属买腿 condition 两层同文追加；policy.factorCheckArmActivate 移除 `high_hold_60s_band`；PT289→PT290、主包 v176→v177（需部署）；臂代码留档休眠；零新 FA 键。
- **机制（为什么可能增加召回/交易量）**：当前 P27 触发条件不含 chg60Pct → 出带帧先触发、被门臂拒，但仍消耗 P27 `maxTriggers=3` 与 `triggerCooldownSec=30`（审计同票相邻信号最小间隔 30.15s 印证 30s 冷却）。出带帧不产生有效交易（1480 条出带信号 0 成交）；迁入触发条件后出带帧不再触发、不耗预算/冷却，进带且其余条件成立的首帧直接触发 → 可提前买点/增加触发机会。判据与触发腿两层同文还与分类层对齐（信号归类 high_hold_retail 即必在带内）。
- **静态事实（可核验）**：
  - 全部 **62/62** 成交信号 `chg60Pct` ∈ [0.34, 14.89]（全在带内）→ 迁移不会直接丢失现有成交；
  - 带内 933 条（62 成交 + 871 被其它臂拦）迁移后仍走原 15 条臂，行为不变；
  - 出带 1480 条/755 票 当前 0 成交；迁移后仅不再触发（交易结果同为 0，但不再消耗 P27 触发次数/冷却/信号行）；
  - 仅出带票（同 token 所有触发信号均出带）**335 个**（w0 35 / w1 72 / w2 67 / w3 98 / w4 63 window-token；w0+w1 去重 107 个），其中 **216 个已耗尽 3 次触发**、当前 0 成交 → 潜在召回池（上限，需后续进带且过其它门）；
  - 出带信号中有同 token 稍后带内信号的 **413 条**（其中 later exec 27）；
  - 62 个成交 token 中 **22 个**成交前有被 60s_band 拒的帧（与最后被拒帧间隔 min 31.05s / med 54.90s / max 481.05s）；
  - chg60Pct 缺失 0/2413（但旧门臂缺失 fail-open；新触发/判据条件比较恒 false=fail-closed，属行为差异）。
- **风险 / 待验证**：
  - 非单调带条件写入触发层（代码注释原本警示「>15 回落到波段内会推迟买点」）→ 买点时机/入场价可能改变，卖腿按旧入场节奏校准，须引擎 A/B 看实际 ROI/胜率与逐窗；
  - 分类域收缩：out-of-band 帧若由其它腿触发将不再归类 HHR（本轮审计 2413 条 HHR 信号全部来自 buy_2_27，但须 A/B 验证非目标类型 spillover=0）；
  - 无静态盈亏/成交增量估计（需 tick 重放或引擎 A/B）；近窗交易次数可能增加或仅提前（未知）；
  - 需两层同文 + PT/主包版本 bump + 主包部署 + 单测同步；
  - 不降低现有带过滤（出带坏票不会释放）。
- **建议**：值得作为**独立候选** `A2-HHR-0635-band-migrate`（direction `remove_gate`、migrationOnly=true）进入 skeptic pre_ab + 五窗 A/B；A/B 主看 w0/w1 交易次数与 ROI/胜率、逐窗（远窗不要差护栏）、非目标类型 spillover、以及买点提前的卖腿表现。

## 4. 放宽候选（loosen / remove_gate）

### A2-HHR-0635-band-migrate：用户提案：high_hold_60s_band 从因子门臂迁入 high_hold_retail pointType 判据 + 主包 P27 触发条件（两层同文；policy 移除该臂）

- 方向：`remove_gate`（migration_only）；门臂：`high_hold_60s_band`；track `existing_pointtype_injury_relax` / subflow `injury_relax`；status `proposed`
- 机制：high_hold_retail 要买的是「拉升后长时间站住、缓慢抬升/微跌的散户票」，现由门臂 high_hold_60s_band 在触发后当场拒 chg60Pct<0 或 >15 的信号。纯拆门会让大量出带信号成交（本轮 any 1480 条 mean −4.23%、sole 45 条 mean −4.84%、ret600 −10.54%、w1 17 条 −7.32%，明确下跌），必须保留带过滤。但放在门臂里有一个结构性浪费：P27 腿触发条件不含 chg60Pct，出带帧会先触发信号→被门臂拒→消耗 P27 maxTriggers=3 与 triggerCooldownSec=30（审计相邻同票信号最小间隔 30.15s），把真正进入 [0,15] 带的时刻挤到 30s 冷却之后甚至耗尽触发配额。若把 chg60Pct>=0 AND chg60Pct<=15 写进 pointType 判据与 P27 触发条件（两层同文）并从 policy.factorCheckArmActivate 移除该臂：出带帧不再产生 P27 信号（不耗触发次数/冷却/信号行），进带且其余条件成立时首帧即触发，可能提升召回/提前买点/增加交易次数，同时带过滤 100% 保留（所有 62 笔成交信号 chg60Pct 都在 [0.34,14.89] 内，零丢失）。
- 因子含义：chg60Pct = 近 60 秒价格涨跌 %（既有 FA 键，长窗动量，fire 因子表透传；HHR 2413 条信号全部有有限值，缺失 0 条）。带 [0,15] 含义=近 60 秒缓慢抬升 0~15%（<0 还没站稳、>15 已急拉追高）。旧门臂 hit = chg60Pct<0 OR chg60Pct>15（出带拒；键缺失 fail-open 不命中）。迁入判据/触发后写 `chg60Pct >= 0 AND chg60Pct <= 15`：键缺失/null 比较恒 false→不触发/不归类（由旧门臂 fail-open 变 fail-closed；本轮 0/2413 缺失，但属行为差异需披露）。
- 改法含义：① src/market-analysis/point-type-router.js：high_hold_retail.condition 末尾追加 `AND chg60Pct >= 0 AND chg60Pct <= 15`；policy.factorCheckArmActivate 移除 high_hold_60s_band；POINT_TYPE_VERSION PT289→PT290。② 主包 trading-standard-v1 P27 专属买腿 condition 同文追加（两层同文）→ 需要 scripts/deploy-trading-strategy.cjs 部署主包 v176→v177。③ factor-pre-buy-check.js 的 high_hold_60s_band 臂代码保留休眠（不删除），不再被任何 pointType policy 激活。④ 单测同步（_test_high_hold_retail / _test_point_type_router / _test_high_hold_gate_arms 等）。不改其它 15 臂、不改其它类型、零新 FA 键、无 DDL。
- 反事实声明：migration 不释放出带票；soleReleasedSignals=0（纯拆门会释放 45 条但已否证，见 pureRemoveContrast）；迁移的增量来自触发预算/冷却释放后的未观测 in-band 重触发，静态无法直接估计
- 迁移专项：{"definition":"migration 不释放出带票；soleReleasedSignals=0（纯拆门会释放 45 条但已否证，见 pureRemoveContrast）；迁移的增量来自触发预算/冷却释放后的未观测 in-band 重触发，静态无法直接估计","pureRemoveContrastRelease":45,"migrationReleaseOutOfBand":0,"potentialRecallPoolTokens":335,"potentialRecallPoolExhausted3Triggers":216,"recentWindowTokensOnlyOutOfBand":107}
- 风险 flags：non_monotonic_trigger_condition、entry_timing_shift、trigger_cooldown_budget_interaction、no_static_pnl_estimate、classification_domain_shrink_other_legs_check_required、missing_chg60_fail_closed_vs_arm_fail_open、requires_main_pack_version_bump_and_deploy、recent_trade_count_impact_unknown、static_only_requires_skeptic_and_ab
- 拟落形式：{"files":["src/market-analysis/point-type-router.js","src/market-analysis/factor-pre-buy-check.js（仅 policy 激活引用移除，臂代码留档）","scripts/deploy-trading-strategy.cjs / strategy_library 主包 P27（条件两层同文，v176→v177）","src/web/static/js/experiment_signals.js（信号页说明/版本如需同步）"],"armName":"high_hold_60s_band","condition":"pointType.criterion + P27 trigger condition 追加: chg60Pct >= 0 AND chg60Pct <= 15；policy.factorCheckArmActivate 移除 high_hold_60s_band","threshold":"[0,15]","conditionShape":"atomic","conditionCount":2,"independentClauseCount":1,"notes":"两层同文 + 移除 policy 激活 + 版本 bump；非纯拆门，禁止只做「从 policy 删臂」一半"}
- 备注：用户 2026-12-21 提案；与纯拆门不等价；静态无直接在带外成交增量估计，须 skeptic pre_ab + 全局五窗 A/B 实测 w0/w1 交易次数/ROI/胜率与远窗折损。

### A2-HHR-0635-thin-rt-cross-7：high_hold_thin_roundtrip 放宽 crossWalletExactSellCount 阈值 2→7（自然空档 5–9；仅拦 ≥7 笔跨地址原数同额配对极重往返票）

- 方向：`relax`；门臂：`high_hold_thin_roundtrip`；track `existing_pointtype_injury_relax` / subflow `injury_relax`；status `proposed`
- 机制：T344 反作弊臂「原数往返微单撑线」三件套同时成立才拒：原数卖回占比≥60%、跨地址同额配对卖单≥2 笔、笔均成交额≤全市场10分钟笔均 30%。crossWalletExactSellCount≥2 门槛极低——散户盘同额换手/跟单也会出现 2~5 笔跨地址同额配对，与「成规模原数对倒撑线」不是同一量级；放宽到 ≥7 才是真正的重度跨地址原数往返，同时保留 share≥60% 与微单比≤0.30 两件套。
- 因子含义：crossWalletExactSellCount = 卖出 token 量精确等于另一钱包此前某笔买入 tick token 量的跨地址同额配对卖单累计笔数（FA 既有键，全史计数，fire 帧透传）；exactRoundTripSellSharePct=卖单中原数卖回占比%；actAvgTradeBnb=活动窗笔均成交额 BNB，marketAvgTradeBnb10m=全市场10分钟笔均成交额；ratio 阈值 ≤0.3。
- 改法含义：仅改 factor-pre-buy-check.js 常量 HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS 2→7（手写 condition 文本/单测镜像同步；FP148→FP149）；不改 policy 激活清单、主包触发腿 P27、其它两条件、其它臂；零新 FA 键；无 DDL。释放 sole 中 cross<7 的 11 信号/9 票/增量 6 票；cross≥9 的 3 个 sole（大豪9/未央央23/羊气98）仍拦；115 个 multi 仍被其它臂拦。
- 静态反事实（sole 释放）：n=11 / tokens=9 / 增量票 6（已成交票 3） / mean 14.51% / median 21.77% / win 72.7% / hyp 0.3192B / ret600 mean 48.35% win 72.7% / max600≥100 2 / min600 mean -14.75%
- 逐窗（n : hypB / mean%）：w0 1:0.0448/22.4｜w1 4:0.0295/3.69｜w2 2:0.1398/34.96｜w3 2:0.0084/2.11｜w4 2:0.0966/24.16
- recent(w0+w1)：n=5 / hyp 0.0743B / mean 7.43% / win 60%；近窗增量票 2 票 mean 4.41% hyp 0.0177B
- ex-top2 token：{"tokens":12,"top2Tokens":[{"token":"0x2d452ea3","symbol":"羊毛","hyp300Bnb":0.14},{"token":"0xfeefea93","symbol":"屎壳郎自拉","hyp300Bnb":0.087}],"restSignals":8,"restStats":{"n":8,"meanPct":5.77,"winRatePct":62.5,"hyp300Bnb":0.0924}}
- top5/bigWinner：{"releasedHitBaselineTop5":0,"releasedHitBigWinnerTokens":0}
- loser 反证：{"lossSignalsRet300Neg":3,"deepLossLeNeg20":1,"worstExamples":[{"symbol":"PUNCH","token":"0xe3374e74","window":"w3","ret300":-39.29},{"symbol":"羊皇帝","token":"0x16dcf045","window":"w1","ret300":-6.68}],"alreadyExecutedTokenList":["富贵羊(w0)","羊羴羴(w1)","4(w4)"]}
- 风险 flags：anti_cheat_arm_relax、overlap_executed_tokens_3、recent_incremental_only_2_tokens、thin_sample_11_signals、static_ret300_proxy_not_engine_roi、threshold_gap_5_to_9_stable、prior_round_backlog_A2-HHR-0237-1_not_AB_tested、mutually_exclusive_with_ratio_candidate
- 拟落形式：{"files":["src/market-analysis/factor-pre-buy-check.js","test/_test_high_hold_gate_arms.cjs 等单测镜像"],"armName":"high_hold_thin_roundtrip","condition":"exactRoundTripSellSharePct >= 60 AND crossWalletExactSellCount >= 7 AND actAvgTradeBnb / marketAvgTradeBnb10m <= 0.3","threshold":"7","conditionShape":"atomic","conditionCount":1,"independentClauseCount":1,"notes":"单阈值放宽；与 ratio 候选互斥（同臂不同阈值，不应同时 A/B）"}
- 备注：上轮 loop-20261221-0237Z A2-HHR-0237-1 同方向未进 A/B；本轮 PT289/FP148 新锚复核仍正（数值略有变化：11 信号/9 票/增量 6）。静态仅线索，须 skeptic pre_ab + 全局五窗 A/B；与 ratio 候选互斥，只能择一。

### A2-HHR-0635-thin-rt-ratio-0.2：high_hold_thin_roundtrip 放宽 avgTradeRatio 阈值 0.30→0.20（仅拦笔均 ≤ 全市场10分钟笔均20% 的极微单；与 cross 候选互斥）

- 方向：`relax`；门臂：`high_hold_thin_roundtrip`；track `existing_pointtype_injury_relax` / subflow `injury_relax`；status `proposed`
- 机制：该臂第三条件识别「微单撑笔数」：笔均成交额 ≤ 全市场10分钟笔均 30%。阈值 0.30 把笔均接近市场 20~30% 的正常散户/中等单票也归为微单；收紧到 ≤0.20 只拦极微单（低于市场笔均 20%），与 share≥60% ∧ cross≥2 的往返配对结构共同指向真正撑线盘。
- 因子含义：avgTradeRatio = actAvgTradeBnb（活动窗笔均成交额 BNB） / marketAvgTradeBnb10m（全市场10分钟笔均成交额 BNB）；ratio≤0.3 表示本票笔均 ≤ 全市场同窗笔均 30%。
- 改法含义：仅改 factor-pre-buy-check.js 常量 HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO 0.3→0.2（FP148→FP149；手写 condition 文本/单测镜像同步）；不改 policy 激活清单/主包触发腿/其它两条件；零新 FA 键；无 DDL。释放 sole 中 ratio∈(0.20,0.30] 的 5 信号/4 票/增量 3 票；ratio≤0.20 的 9 个 sole 仍拦；115 个 multi 仍被其它臂拦。
- 静态反事实（sole 释放）：n=5 / tokens=4 / 增量票 3（已成交票 1） / mean 24.89% / median 26.56% / win 100% / hyp 0.2489B / ret600 mean 93.2% win 100% / max600≥100 1 / min600 mean -11.24%
- 逐窗（n : hypB / mean%）：w0 0:0/-｜w1 2:0.0559/13.98｜w2 2:0.1398/34.96｜w3 0:0/-｜w4 1:0.0531/26.56
- recent(w0+w1)：n=2 / hyp 0.0559B / mean 13.98% / win 100%；近窗增量票 1 票 mean 15.35% hyp 0.0307B
- ex-top2 token：{"tokens":4,"top2Tokens":[{"token":"0x2d452ea3","symbol":"羊毛","hyp300Bnb":0.14},{"token":"0x20b384f9","symbol":"ISO13133","hyp300Bnb":0.053}],"restSignals":2,"restStats":{"n":2,"meanPct":13.98,"winRatePct":100,"hyp300Bnb":0.0559}}
- top5/bigWinner：{"releasedHitBaselineTop5":0,"releasedHitBigWinnerTokens":0}
- loser 反证：{"lossSignalsRet300Neg":0,"deepLossLeNeg20":0,"alreadyExecutedTokenList":["羊羴羴(w1)"]}
- 风险 flags：thin_sample_5_signals_4_tokens、w0_zero_release、recent_incremental_1_token、narrow_gap_0.1964_0.2145、anti_cheat_arm_relax、static_ret300_proxy_not_engine_roi、prior_round_backlog_A2-HHR-0237-2_not_AB_tested、mutually_exclusive_with_cross_candidate
- 拟落形式：{"files":["src/market-analysis/factor-pre-buy-check.js","test/_test_high_hold_gate_arms.cjs 等单测镜像"],"armName":"high_hold_thin_roundtrip","condition":"exactRoundTripSellSharePct >= 60 AND crossWalletExactSellCount >= 2 AND actAvgTradeBnb / marketAvgTradeBnb10m <= 0.2","threshold":"0.2","conditionShape":"atomic","conditionCount":1,"independentClauseCount":1,"notes":"单阈值放宽；与 cross 候选互斥"}
- 备注：上轮 A2-HHR-0237-2 同方向未进 A/B；本轮 PT289/FP148 新锚复核 5 信号/4 票（含 羊羴羴已成交）/3 增量票、0 loser、全胜。静态仅线索，须 skeptic pre_ab + 全局五窗 A/B；与 cross 候选互斥。

## 5. 触发条件 13 子句 + 用户提案 band 子句（16 触发键全审）

| 子句 | HHR 分布（min / med / max） | 近阈计数 | verdict | 评估 |
|---|---|---:|---|---|
| `tokenAgeSec >= 180` | 180.25 / 444.65 / 162929.45（n=2413） | 664 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `minMcap180s >= 10` | 10.0001 / 12.0986 / 23.3423（n=2413） | 757 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `relTrades180s >= 6` | 6 / 77 / 928（n=2413） | 173 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `marketCap <= 25` | 10.1724 / 16.391 / 24.9979（n=2413） | 257 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `holdersExDust >= 15` | 15 / 37 / 109（n=2413） | 203 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `(famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)` | 0 / 1 / 12（n=2413） | 0 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `firstBlockBuySupplyPct < 29` | 0 / 7.632 / 28.596（n=2413） | 33 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `(maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL)` | 2 / 7 / 29（n=2413） | 0 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `actTotalBnb30s <= 4.5` | 0 / 1.0706 / 4.4986（n=2413） | 89 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `anchorTickIsBuy == 1` | 1 / 1 / 1（n=2413） | 0 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `chg5Pct >= 0` | 0 / 5.2 / 76.56（n=2413） | 459 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `(fallLegSec < 15 OR fallLegSec IS NULL)` | 0 / 0 / 0（n=2386） | 0 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `riseLegAmplPct >= 7` | 7 / 11.49 / 242.53（n=2413） | 413 | keep | 审计宇宙=已触发 HHR BUY 信号（2413 条），零信号/未触发票不在审计内 → 触发层阈值放宽无法做全池反事实；按「触发是触发、过滤是过滤」与不改触发腿原则 keep（若放宽需零信号/golden-dog 回放 + 两层同文 + 引擎 A/B）。 |
| `proposed pointType.criterion + P27 trigger condition: chg60Pct >= 0 AND chg60Pct <= 15（两层同文，policy 移除 high_hold_60s_band）` | -61.61 / -4.01 / 108.19（n=2413） | — | candidate | 用户 2026-12-21 提案；全部 62 成交信号在带内（0 丢失），出带 1480 条零成交；出带帧不再消耗 P27 maxTriggers=3 与 30s 触发冷却，潜在召回 335 仅出带票（216 耗尽 3 触发；w0+w1 107 window-token）；非单调条件写进触发层会改变买点时机与分类域，须两层同文+版本 bump+主包部署+五窗 A/B；结论见 candidates[0] A2-HHR-0635-band-migrate。 |

> 触发层全部 keep（触发是触发、过滤是过滤；零信号/未触发票不在审计宇宙，不做全池放宽反事实）；唯一触发/判据改动是按用户提案评估的 `chg60Pct ∈ [0,15]` 迁入（候选 `A2-HHR-0635-band-migrate`）。

## 6. 全因子覆盖（43 唯一键 = 16 触发键 + 门臂 28 键 − 共享 marketCap）

| 因子键 | 使用方 | 阈值 | verdict | 证据 |
|---|---|---|---|---|
| `tokenAgeSec` | trigger:tokenAgeSec>=180 | >=180 | **keep** | HHR min 180.25 / p05 202.45 / med 444.65 / max 162929；近阈(<300) 664 条 |
| `minMcap180s` | trigger:minMcap180s>=10 | >=10 | **keep** | min 10 / med 12.10 / max 23.34；近阈(<11) 757 条 |
| `relTrades180s` | trigger:relTrades180s>=6 | >=6 | **keep** | min 6 / med 77 / max 928；近阈(<10) 173 条 |
| `marketCap` | trigger:marketCap<=25；arm:high_hold_thin_turnover>=12；arm:high_hold_near_peak_high_cap>=20；arm:high_hold_launch_mcap_dump launchMcap | trigger<=25｜thin_turnover>=12｜near_peak>=20 | **keep** | trigger 分布 min 10.17/med 16.39/max 25.0；thin_turnover mc 放宽 12→18 释放 9 增量票 hyp +0.112 但 far w2/w3 负且 ex-top2 −0.129；near_peak mc 放宽全负 |
| `holdersExDust` | trigger:holdersExDust>=15 | >=15 | **keep** | min 15 / med 37 / max 109；近阈(<20) 203 条 |
| `famousLifetimeBuyN` | trigger:famous>=1 OR smart>=1 | >=1 OR smart>=1 | **keep** | famous>=1 1607 / smart>=1 2020 / both 1214；famousOnly 393 / smartOnly 806 |
| `smartLifetimeBuyN` | trigger:famous>=1 OR smart>=1 | >=1 OR famous>=1 | **keep** | 同上 |
| `firstBlockBuySupplyPct` | trigger:firstBlockBuySupplyPct<29 | <29 | **keep** | min 0 / med 7.63 / max 28.60；近阈(>=25) 33 条 |
| `maxBlockBuyWallets` | trigger:sweepExempt OR 4 分支 | <15 豁免分支 | **keep** | 近阈分支计数：maxBlockBuyWallets<15 命中 2358/2413 |
| `maxBlockBuyCircPct` | trigger:sweepExempt OR 4 分支 | <50 豁免分支 | **keep** | 命中 2398/2413 |
| `postSweepMedBlockBuyBnb` | trigger:sweepExempt OR 4 分支 | >0.027 OR IS NULL | **keep** | >0.027 命中 2094 / IS NULL 43 |
| `actTotalBnb30s` | trigger:actTotalBnb30s<=4.5 | <=4.5 | **keep** | min 0 / med 1.07 / max 4.499；近阈(>4) 89 条 |
| `anchorTickIsBuy` | trigger:anchorTickIsBuy==1 | ==1 | **keep** | 2413/2413 为 1 |
| `chg5Pct` | trigger:chg5Pct>=0 | >=0 | **keep** | min 0 / med 5.2 / max 76.56；近阈(<1) 459 条 |
| `fallLegSec` | trigger:fallLegSec<15 OR IS NULL | <15 OR NULL | **keep** | null 27 / =0 2386 / 无 ≥15 |
| `riseLegAmplPct` | trigger:riseLegAmplPct>=7 | >=7 | **keep** | min 7 / med 11.49 / max 242.53；近阈(<8) 413 条 |
| `postPeakLiqPct` | arm:high_hold_peak_dry<=8 | <=8 | **keep** | blocked ppl max 7.94；sole 40；放宽 8→5 A/B 已 reject；8→6 无近窗释放（w0/w1 0） |
| `athVsLaunchPct` | arm:high_hold_peak_dry>=100 | >=100 | **keep** | blocked med 182 / max 923；放宽 100→300 A/B reject（T436 G3）；150 释放 24 条但 w1 2 条 −6.61% win0 |
| `relTrades60s` | arm:high_hold_peak_dry<=25 | <=25 | **keep** | sole 放宽 n60→20 仅释放 4 条（SOMA×2 w0 +64% / 夯 w3 +460 / 大橘 w4）其中 夯已成交；近窗 w1=0 |
| `maxTickGapSec` | arm:high_hold_long_gap>=300 | >=300 | **keep** | arm blocked 175 sole 0；放宽 gap 阈值/恢复窗释放 0 条 |
| `secSinceLastLongTickGap` | arm:high_hold_long_gap<600 | <600 | **keep** | tf 仅 311/2413 有该键；T392 用户选定 600s；sole 0 |
| `chg60Pct` | arm:high_hold_60s_band band[0,15] | [0,15] 外拒 | **remove_gate** | any 1480/755票 mean −4.23 win34.46；sole 45 mean −4.84 win42.2、ret600 −10.54、w1 17条 −7.32；纯拆门/放宽 reject；用户 migration 候选 A2-HHR-0635-band-migrate（全部 62 成交在带内；出带 335 仅出带票/216 耗尽3触发；22/62 成交前有被拦帧） |
| `priceVsMean180Pct` | arm:high_hold_mean180_premium>12 | >12 | **keep** | sole 21 mean −5.02 win23.8；放宽 12→15/18/20/25 近窗 w0/w1 全负或 0.37% win33 |
| `exactRoundTripSellSharePct` | arm:high_hold_thin_roundtrip>=60 | >=60 | **keep** | sole 14；放宽 share 60→80 释放 6 条（w1 3 条 mean +1.1 win66.7 含 大豪 −24.7；inc tokens 4 mean +15.19；w0 0）；→85 释放 11 条 w1 5 −1.98 win40 |
| `crossWalletExactSellCount` | arm:high_hold_thin_roundtrip>=2 | >=2 | **loosen_threshold** | sole 值 [2,2,2,3,3,3,3,3,4,4,5,9,23,98] 空档 5–9；2→7 释放 11 信号/9 票/增量 6 票 mean +14.51 win72.7 hyp +0.3192 ex-top2token +0.0924 5/5窗正；recent 5 条 +7.43 win60 |
| `actAvgTradeBnb` | arm:high_hold_thin_roundtrip ratio<=0.3（分子） | ratio=actAvgTradeBnb/marketAvgTradeBnb10m<=0.3 | **loosen_threshold** | sole ratio 空档 0.1964–0.2145；ratio 阈值 0.3→0.2 释放 5 信号/4 票/增量 3 票 mean +24.89 win100 hyp +0.2489 0 loser；recent w1 2 条（增量 1 票 Cheegyu +15.35） |
| `marketAvgTradeBnb10m` | arm:high_hold_thin_roundtrip ratio<=0.3（分母） | ratio<=0.3 | **loosen_threshold** | 同 ratio 候选（与 actAvgTradeBnb 同一比例键，合并评估） |
| `actTotalBnb60s` | arm:high_hold_thin_turnover ratio<0.03（分子） | actTotalBnb60s/marketCap<0.03 | **keep** | sole 13 mean +10.12 但 ex-top2 token −0.129、far w2 −11.66 / w3 −19.74；放宽 volmc 0.03→0.02 释放 4 条（w0 1 +57.5、w3 2 −21.4、w4 +14.2） |
| `priceMa60SlopePct` | arm:high_hold_ma60_deep_fall<-15 | <-15 | **keep** | sole 0；放宽阈值释放 0；GD-P-2 A/B reject |
| `mcapFromPeakPct` | arm:high_hold_near_peak_high_cap<=20 | <=20 | **keep** | sole 5 全负；放宽阈值 po→18/15/10/5 仅释放 1-2 条且全负（w1 −34.23%） |
| `holdersNow` | arm:high_hold_holder_shrink（派生 delta/growth） | delta<=-5 OR growth<=-10 | **keep** | sole 7（w2 4/w3 3）mean −6.64、ret600 −10.57；放宽阈值只释放这 7 条子集且全负/近窗0 |
| `holdersAtHigh` | arm:high_hold_holder_shrink（派生 delta/growth） | 同上 | **keep** | 同上 |
| `maxTickGapAfter20TradesSec` | arm:high_hold_gap90>90 | >90 | **keep** | sole 25 近窗 w0 9 条 −2.21 win44.4、w1 0；放宽 gap→110..300 近窗 w0 全负、w1 0 |
| `famousLifetimeBuyBnb` | arm:high_hold_gap90<1.0 | <1.0 | **keep** | sole 放宽 famous→0.5 仅释放 w0 1 条 −9.48 / w3 1 条；→0.3 释放 w0 1 −9.48 等；w1 0 |
| `firstPrice` | arm:high_hold_launch_mcap_dump launchMarketCap | launchMcap>25 | **keep** | arm blocked 5 sole 0（全 w2 mean −8.67 win20）；放宽 mc→40 释放 0 sole |
| `currentPrice` | arm:high_hold_launch_mcap_dump launchMarketCap | 同上 | **keep** | 同上 |
| `earlyReturn` | arm:high_hold_launch_mcap_dump<0 | <0 | **keep** | arm blocked 5 sole 0；放宽 er -5/-10 释放 0 |
| `buyCountRatioPct` | arm:high_hold_sell_tick_heavy<=56.71 | <=56.71 | **keep** | sole 13 mean −4.66 win38.5 ret600 −23.98 win0；放宽 t=55/54/... 近窗 w0 负/0、w1 0；T432 P1 正向落定 |
| `actTotalBnb90s` | arm:high_hold_act90_heavy>=6.7491 | >=6.7491026058394485 | **keep** | sole 4 中 我们 +404.62 单条驱动 ex-top2 后 2 条 mean −26.65；放宽 t=7.5..12 近窗 w1 1 条 +3.18、w0 0；T432 P2 正向落定 |
| `anchor15sMaxBuyBnb` | arm:high_hold_anchor_whale_buy>=0.29431 | >=0.2943118412427969 | **keep** | sole 10 mean −11.05 win30；放宽 t=0.32..0.5 近窗 w1 3 条 −20.22、w0 1（已成交）；T433 P-10 正向落定 |
| `tradesNetBuyRatioLongWin` | arm:high_hold_net_buy_negative<=0 | <=0 | **keep** | sole 13 mean −13.18 win30.8 ret600 −17.79；放宽 t=-5/-10 仅 w0 1-2 条正、w1 0；T436 G1 正向落定 |
| `sybilClusterHolderCircPct` | arm:high_hold_sybil_cluster_overhang>=18.8 | >=18.8 | **keep** | sole 15 mean +10.05 但集中 w4 大羊线/🧲，近窗 w0 3 条 −27.87、w1 2 条 −17.93 全负；放宽 t=20..30 近窗全负或 0 |
| `exactEqualBlockMaxWallets` | implicit:stuffing_gate>=8 | >=8 | **keep** | arm blocked 163 sole 1（w4 老吴 +53.04），tf 无键不可做阈值扫 |

## 7. 台账交叉核对（已否证/已落定方向）

- **T106**：主腿删集中度门/短窗净买放宽 → 不涉及 HHR 现行门臂
- **T313 续二十三**：做市卖出侧三项否证 → 卖侧；与 HHR 买侧门臂无关
- **T315**：early_liquidity_entry 等类型停用 → 不涉及 HHR 现行门臂
- **T368**：做市形态豁免已回滚 → 与 HHR 无关
- **T384**：停用 mm_pure_pair_share/mm_famous_heavy → 做市臂；与 HHR 无关
- **T392**：high_hold_long_gap 恢复期豁免 600s 已落定 → 缺口恢复豁免已落地，本轮 gap 放宽释放 0，不重提
- **T403/T411**：HHR 全因子扫描（收紧方向） → 提供历史阈值线索；本轮为误伤/放宽，已按当前五窗复核
- **T419**：riseLegAmplPct>=7 写进 HHR 判据与 P27 → 触发层用户裁定，keep
- **T432**：HHR sell_tick_heavy(P1)/act90_heavy(P2) 已五窗 A/B 正向；G-P-20261220-1/2/3 金狗提案 → sell_tick_heavy/act90_heavy 本轮 sole 负 → keep；G-P-20261220-2 peak_dry 8→6 本轮无近窗释放；G-P-20261220-3 gap90 扩大本轮近窗负 → 不重提
- **T433**：HHR anchor_whale_buy 已五窗 A/B 正向落定 → 本轮 sole 10 mean −11.05% → keep
- **T436**：G1 net_buy_negative 落定；G3 peak_dry ath 100→300 land_rejected；GD-P-1/G-P-20261220-4 已 reject → ath 100→300 与 ppl 8→5 本轮复核仍 reject → 不重提；net_buy_negative keep
- **T437**：PT289/FP148 落定 high_hold_sybil_cluster_overhang + hhr-2 留待复验 → sybil 本轮 sole 近窗全负 → keep；本轮基线 PT289
- **loop-20261221-0237Z A2 findings**：上轮 HHR A2 候选 A2-HHR-0237-1(cross 2→7)/-2(ratio 0.30→0.20) 未进 A/B → 本轮新锚复核同方向仍正 → 继续作为候选（互斥），带新窗口数据

## 8. 覆盖缺口与限制

- audit 宇宙=5 窗已触发 HHR BUY 信号 2413 条（全部 leg=buy_2_27）；零信号票不在审计内 → 触发判据放宽无法做全池反事实，需 golden-dog/独立 tick 回放或引擎 A/B。
- HHR 注册表缺省 active:false；本轮基线实验级启用 HHR（五窗 62 成交），审计覆盖完整。
- high_hold_holder_shrink 的 delta/growth 由门层快照 ticks 计算，不在 tf 中：已从 blockedGates value 解析 sole 7 条值做反事实；thresholdOptions 仅覆盖可解析的 7 条 sole。
- stuffing_gate 的 exactEqualBlockMaxWallets 不在 tf 快照；按契约仅统计不提议改 BP 隐式门。
- audit 的 oc.ret300/ret600 为静态 5/10 分钟 mark-to-market，非引擎卖腿实际盈亏；本轮 exec 静态 mean 28.21%/win54.8% vs 实际 ROI 36.85%/win61.29%，静态 hyp 仅作方向线索。

## 9. lessons

- 「去掉门会跌」先量化：本轮 high_hold_60s_band 纯拆门 sole 45 mean −4.84%/ret600 −10.54%/w1 17 条 −7.32% 确认下跌；用户提出的「把条件搬到判据+触发」是结构不同的替代方案（保留过滤、省触发额度/冷却），必须单独立候选并 A/B，不能当纯放宽评估。
- P27 是后期腿 triggerCooldownSec=30 / maxTriggers=3：审计相邻同票信号最小间隔 30.15s、22/62 成交前有被 60s_band 拒的帧（中位 54.9s）。把门条件迁入触发条件可避免出带帧消耗触发预算/冷却，但非单调带区间会改变买点时机与分类域；全部 62 成交信号在带内是零直接损失的必要非充分证据，必须 A/B 看 w0/w1 交易数/ROI 与远窗。
- 同簇已否决方向不要因新窗静态 hyp 升高重提：peak_dry ath 100→300、ppl 8→5、GD-P-1 均已被引擎 A/B 否决；本轮静态复核 ppl 8→5 recent 5 条 mean −10.34%（w1 −18.68%）与 A/B 一致。
- 去重增量必须按 token 扣已成交票：thin_roundtrip sole 14 中 3 票已有同窗成交（富贵羊/羊羴羴/4/未央央），cross 2→7 释放的 11 信号只有 6 个增量 token；近窗增量仅 2 票（羊皇帝 −6.6/Cheegyu +15.35），静态 hyp +0.319 中水分须披露。
- 近期强势但集中于 1-2 票且远方/去 top2 负的臂（thin_turnover、gap90、sybil、act90）不立放宽候选；本轮 user 近窗优先下仍要求外推稳健性披露。
- 静态 ret300 代理与引擎实际卖腿盈亏差异大（本轮 exec 静态 28.21%/54.8% vs 实际 36.85%/61.29%）；所有候选只定方向，须 skeptic + 五窗 A/B。

## 10. improvementIdeas 留痕（38 条）

| ID | target | direction | verdict | 摘要 |
|---|---|---|---|---|
| IDEA-HHR-1 | high_hold_60s_band → high_hold_retail criterion + P27 trigger condition（两层同文） | remove_gate | **candidate** | 纯拆门/放宽已否证（sole 45 mean −4.84%、ret600 −10.54%、w1 17 条 −7.32%、ex-top2 token −0.614B）；迁移保留带过滤且避免出带帧消耗 P27 maxTriggers=3/30s 触发冷却：62/62 成交信号均在带内，0 直接损失；出带 335 仅出带票（216 耗尽 3 次触发；w0+w1 1 |
| IDEA-HHR-2 | high_hold_thin_roundtrip:crossWalletExactSellCount | relax | **candidate** | 释放 11 信号/9 票/增量 6 票 mean +14.51 win72.7 hyp +0.3192B；ex-top2 token +0.0924；5/5 窗正；recent 5 条 +7.43 win60 但增量仅 2 票；overlapExec 3 票；PUNCH −39.29。 |
| IDEA-HHR-3 | high_hold_thin_roundtrip:avgTradeRatio | relax | **candidate** | 释放 5 信号/4 票/增量 3 票 mean +24.89 win100 hyp +0.2489B；0 loser；w0 0 释放、recent w1 2 条（增量 1 票 Cheegyu +15.35）；空档窄/薄样本。 |
| IDEA-HHR-4 | high_hold_60s_band | remove_gate | **rejected** | sole 45 条 mean −4.84%/win42.2%/ret600 −10.54%；15/45 ret300≤−20；ex-top2 token −0.614B；w1 17 条 −7.32%；15/45 坏票释放 → keep/rejected。 |
| IDEA-HHR-5 | high_hold_60s_band:chg60Pct lower bound 0→-2 | relax | **backlog** | 释放 5 信号（w0 Doom/QLYPHS inc +24.9%、w1 病毒2027 已成交、w3 淘淘 −31.6、w4 who +7.96）；整体 ret600 −17.03% win20、ex-top2 token rest 3 条 hyp −0.034 → 不立候选 |
| IDEA-HHR-6 | high_hold_60s_band:chg60Pct upper bound 15→25 | relax | **rejected** | 释放 5 条 w1 2 条 −18.14 win0、inc tokens 4 mean −15.24；w0 Declaude 已成交；ex-top2 token −0.143 → reject |
| IDEA-HHR-7 | high_hold_thin_roundtrip:exactRoundTripSellSharePct 60→80/85 | relax | **keep** | share 80 释放 6 条（w1 3 条含 大豪 −24.7；inc 4 票 +15.19），recent inc 2 票 −4.66；85 释放 11 条 near w1 5 条 −1.98 win40 → 不优于 cross/ratio 候选 |
| IDEA-HHR-8 | high_hold_thin_turnover:marketCap/volRatio | relax | **keep** | sole 13 集中在 有羊运动+币安电影（ex-top2 token −0.129B），far w2/w3 负；mc→18 释放 12 条但 ex-top2 仍负、volmc→0.02 仅 w0 1 条正 far 负；近期强但 2 票驱动且远窗折损超护栏 → 不立候选（若改按 exempt near-only 会违反机制一致性） |
| IDEA-HHR-9 | high_hold_peak_dry:postPeakLiqPct 8→5 | relax | **rejected** | 引擎 A/B 已 reject（G-P-20261220-4：overall −1.00pt / recent −0.46pt / HHR −4.06pt）；本轮静态复核 recent 5 条 mean −10.34%（w1 4 条 −18.68 win0）、增量 14 票 mean −0.33% → 不重提 |
| IDEA-HHR-10 | high_hold_peak_dry:postPeakLiqPct 8→6 | relax | **rejected** | recent w0/w1 0 释放；释放 7 条集中于 w3 夯 +460（已成交 token）与 w4；ex-top2 token hyp −0.002 → 不重提（同簇已否证） |
| IDEA-HHR-11 | high_hold_peak_dry:athVsLaunchPct 100→300/150 | relax | **rejected** | 引擎 A/B 已 reject（T436 G3：overall −1.70pt / recent −0.46pt / HHR ROI 24.81→18.98）；150 释放 24 条 w1 2 条 −6.61 win0；SOMA/夯 驱动 → 不重提 |
| IDEA-HHR-12 | high_hold_peak_dry:relTrades60s 25→20/15 | relax | **keep** | n60→20 释放 4 条 = SOMA×2(w0 +64%) + 夯(w3 +460, 已成交) + 大橘(w4)；w1 0；n60→15 释放 13 条但 w1 2 条 −20.64 win50 → 不立候选 |
| IDEA-HHR-13 | high_hold_mean180_premium:priceVsMean180Pct 12→18/25 | relax | **keep** | sole 21 mean −5.02 win23.8；放宽 12→18 释放 14 条近窗 w0 1 −6.17 / w1 3 0.37 win33、w3 5 −21.1；→25 21 条近窗全负 → keep |
| IDEA-HHR-14 | high_hold_gap90:maxTickGapAfter20TradesSec 90→180 / famous 1.0→0.5 | relax | **keep** | sole 25 但 ex-top2 token 后 21 条 hyp −0.068；w0 9 条 −2.21 win44.4、w1 0；放宽 gap 110-300 近窗 w0 全负 w1 0；famous 放宽近窗 w0 1 条 −9.48；G-P-20261220-3 旧方向已被新窗否定 → keep |
| IDEA-HHR-15 | high_hold_sybil_cluster_overhang:18.8→20..30 | relax | **keep** | sole 15 近窗 w0 3 条 −27.87 / w1 2 条 −17.93 全负、ex-top2 token −0.264B；放宽近窗仍全负或 0；PT289 刚 A/B 正向落定 → keep |
| IDEA-HHR-16 | high_hold_act90_heavy:6.749→7.5..12 | relax | **keep** | sole 4 中 我们 +404.62 单条驱动（ex-top2 2 条 mean −26.65）；近窗仅 w1 1 条 +3.18、w0 0；T432 P2 正向落定 → keep |
| IDEA-HHR-17 | high_hold_anchor_whale_buy:0.294→0.32..0.5 | relax | **keep** | sole 10 mean −11.05 win30；近窗 w1 3 条 −20.22 win33、w0 1 已成交；T433 P-10 正向落定 → keep |
| IDEA-HHR-18 | high_hold_net_buy_negative:0→-5/-10 | relax | **keep** | sole 13 mean −13.18 win30.8 ret600 −17.79；放宽 -5/-10 仅 w0 1-2 条正、w1 0、far negative；T436 G1 正向落定 → keep |
| IDEA-HHR-19 | high_hold_sell_tick_heavy:56.71→55..50 | relax | **keep** | sole 13 mean −4.66 win38.5 ret600 −24 win0；近窗 w0 3 条 −19.07 w1 0；放宽近窗负/0；T432 P1 正向落定 → keep |
| IDEA-HHR-20 | high_hold_near_peak_high_cap:20→21..25 / peakOff 20→5..18 | relax | **keep** | sole 5 全负 mean −28.56 win0；放宽全负 → keep |
| IDEA-HHR-21 | high_hold_holder_shrink:delta/growth | relax | **keep** | sole 7 仅 w2/w3 mean −6.64、ret600 −10.57；近窗 0；放宽仅释放 7 子集且负 → keep |
| IDEA-HHR-22 | high_hold_ma60_deep_fall:-15→-20 | relax | **keep** | sole 0；放宽释放 0；GD-P-2 A/B reject → keep |
| IDEA-HHR-23 | high_hold_long_gap:gap/恢复窗 | relax | **keep** | sole 0；任何放宽释放 0；T392 恢复 600s 已落定 → keep |
| IDEA-HHR-24 | high_hold_launch_mcap_dump:25→30/40 | relax | **keep** | sole 0；blocked 5 条 w2 mean −8.67 win20；放宽释放 0 → keep |
| IDEA-HHR-25 | stuffing_gate | remove_gate | **keep** | BP 隐式门（buyPoint=stuffingOnly）；sole 1 条（w4 老吴），162 条与 FP 共拦；无反事实阈值扫；按契约不改 → keep |
| IDEA-HHR-26 | trigger:tokenAgeSec >= 180 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_lower 180→150/120（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-27 | trigger:minMcap180s >= 10 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_lower 10→9/8（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-28 | trigger:relTrades180s >= 6 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_lower 6→4/3（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-29 | trigger:marketCap <= 25 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_upper 25→28/30（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-30 | trigger:holdersExDust >= 15 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_lower 15→12/10（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-31 | trigger:(famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1) | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；已是最弱 OR；famousOnly 393 / smartOnly 806 / both 1214（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-32 | trigger:firstBlockBuySupplyPct < 29 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_upper 29→32/35（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-33 | trigger:(maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL) | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；豁免臂已 4-OR；分支命中 2358/2398/2094/43（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-34 | trigger:actTotalBnb30s <= 4.5 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_upper 4.5→5/6（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-35 | trigger:anchorTickIsBuy == 1 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；离散 1/0 要求（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-36 | trigger:chg5Pct >= 0 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_lower 0→-2（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-37 | trigger:(fallLegSec < 15 OR fallLegSec IS NULL) | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；全部命中为 0/null（不改）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |
| IDEA-HHR-38 | trigger:riseLegAmplPct >= 7 | criterion_tighten | **keep** | 已触发信号审计宇宙无法评估零信号反事实；relax_lower 7→5（不改；T419 用户裁定直接写判据）；按触发是触发不改触发腿（用户 migration 提案除外：仅 chg60Pct 带条件经 IDEA-HHR-1 评估） |

---
本报告为只读分析产物；所有静态数字仅为线索，最终须 skeptic pre_ab + 全局五窗引擎 A/B + post_ab 裁决。
