# 已有 pointType 误伤 / 放宽 / 拆门审计 — mm_early_confirm（Track A2）

- runId：`loop-20261221-0635Z`
- 生成时间：2026-12-21T07:00:20Z
- 版本口径：`PT289` / `FP148` / `SPT7` / 主包 trading-standard-v1 v176（baseline commit `88d1673b`）
- pointType：`mm_early_confirm`（30 条已激活门臂 + stuffing 隐式门 + 12 条触发子句 + 48 条门臂因子子句；100% 逐项 verdict）
- 输入：`analysis.json`、五窗 `audit-0635-w0..w4.jsonl.gz`（5,694 条信号 / mm_early_confirm 869 条）、`gate-injury-mm_early_confirm.json`、`point-type-router.js`、`factor-pre-buy-check.js`、交易策略改进与 Case 台账

## 摘要

mm_early_confirm（PT289/FP148/SPT7/主包 v176，commit 88d1673b，五窗 anchor 2026-12-21T06:00:00Z）：基线 84 回合 47.62% / ROI 35.05%，近窗(w0+w1) 18 回合 33.33% / ROI 11.15%（w0 11/27.27%/7.53%，w1 7/42.86%/16.83%）。审计池 869 条 BUY 信号（84 已成交 / 785 被拦；被拦中 630 多臂共拦=80.3%、sole 155=19.7%）。30 条策略包已激活臂 + stuffing 隐式门 + 12 条触发判据子句 + 48 条臂因子子句全部逐项 verdict（100% 覆盖，从 tf 复现臂命中 869/869 精确校准）。核心结论：① 本轮近窗释放确定性最高的是 mm_early_post_peak_liq_high 56.8→58.2（释出 3，w0 ZSHEEP +30.94 → 近窗 +1 交易、类型 recent ROI +1.04pt、w0 类型 ROI +1.95pt、远窗 −3.39/−4.21pt 过护栏；但 n=3/单条近窗、臂 12-21 刚落地）列候选 A2-0635-1；② mm_early_holders_crowded 24→31（释出 5：w0 村长 −36.63、w1 ATC +33.96、w2 温暖小羊 +123.42、w3 我们 +130.07/+107.26；近窗 +2 交易/胜率 +1.67pt，但近窗 ROI −1.25pt、w0 类型 ROI −3.68pt 因单条 村长；全命中 [24,31) 带近窗 +3.04% vs ≥31 近窗 −23.96% 机制最强；与上轮 backlog P-20261221-early-relax-2/A2-0237-1 同动作）列候选 A2-0635-2 并标 recent_window_regression；③ mm_early_high_ath 豁免分支 tokenAgeSec>=6（释出 4 全胜：w1 ZecPad +23.96、w3 YANG +68.09、w4 SHEEP +646.05、天堂的 +66.13；近窗 +1；ex-SHEEP 3 条全胜 +52.7%；但 n=4、SHEEP 占 hyp 80%、全命中 age>=6 n=219 近年均 −1.27% 不支持普遍有效、边界恰切 SHEEP age=6.0）列候选 A2-0635-3（高过拟合风险）；④ 其余 27 臂 + stuffing 门 keep：sole 释放均为负或近窗为负或 sole=0（8 臂 sole=0：heavy_sell_pressure/giant_buy_block/big_buyer_dumping/burst_then_dry/micro_bundle_streak/dev_partial_sell/first_big_buy_stale/launch_break_big_age）；mm_notorious_holder 拆臂虽近窗 +1（w0 Mask +128.15，类型 recent ROI +6.16pt/w0 +10.05pt）但 w4 类型 −11.06pt 超护栏、全命中中位 −39.64%/胜率 23.44%、违背 T407 用户双条件裁定 → keep（列入 rejected/backlog 留档）；⑤ 触发判据 12 子句全部 keep（其中 tradesPerSecSinceLaunch>=1.5 标 needs_evidence：later-priority 单子句 near-miss 20 条（late_pit 17+HHR 3）全是 age≥120s 老票，放宽=类型劫持+改触发腿，且 normal 未落库宇宙不可见）→ 无触发腿改动候选。所有候选均为 in-sample 静态 hyp300 口径（0.2 BNB × oc.ret300%，未建模 premiseExit/卖腿），须经 skeptic pre_ab + 全局五窗引擎 A/B 定夺。

## 基线口径（anchor 2026-12-21T06:00:00Z）

- 时间窗：w0 12-19 06:00~12-21 06:00Z｜w1 12-17~12-19｜w2 12-15~12-17｜w3 12-13~12-15｜w4 12-11~12-13（recent=w0+w1）
- 全局基线：336 回合 / 胜率 50.3% / ROI 32.23% / +21.659326 BNB / 成本 67.2 BNB
- 全局逐窗：w0 37/43.24%/18.48%；w1 57/49.12%/28.68%；w2 82/47.56%/18.03%；w3 89/58.43%/55.93%；w4 71/47.89%/28.94%
- mm_early_confirm 类型基线：84 回合 / 47.62% / ROI 35.05% / +5.887837 BNB / 成本 16.8
- mm_early_confirm 逐窗：w0 11/27.27%/7.53%；w1 7/42.86%/16.83%；w2 16/31.25%/3.68%；w3 33/72.73%/67.97%；w4 17/29.41%/25.95%
- mm_early_confirm recent(w0+w1)：18 回合 / 33.33% / ROI 11.15% / +0.401359 BNB
- 审计池：mm_early_confirm 869 条（84 已成交 / 785 被拦；被拦中 sole 155 = 19.75%、multi 630 = 80.25%）；被拦逐窗 {'w0': 84, 'w1': 184, 'w2': 166, 'w3': 208, 'w4': 143}
- hyp 口径：hyp BNB = 0.2 BNB × ret300%/100；cost 恒 0.2 BNB/信号（mm_early_confirm cards=4×0.05）；全局基线 336 回合 / 成本 67.2 BNB / pnl 21.659326 B / ROI 32.23%；近窗 94 回合 / 成本 18.8 / pnl 4.637702 B / ROI 24.67% / 胜率 46.81%。

## 审计覆盖

- 已激活门臂 30 / 已审 30；触发子句 12 / 已审 12；臂因子子句 48 / 已审 48；审查项合计 91
- 校准：从 audit tf 按现行 30 臂判据复现 blockedGates：869/869 精确一致（0 mismatch）；与 gate-injury-mm_early_confirm.json 的 blocked/sole 交叉校验 0 不一致。
- 隐式门：buyPoint: stuffingOnly (stuffing_gate)（blocked 15 / sole 1 → keep）；actFront: pass（blocked 0 / sole — → not_blocking）；cheatCheck: skip（blocked 0 / sole — → not_blocking）；统一门层上涨趋势 11 值门（blocked 0 / sole — → not_blocking）
- 缺口：
  - golden-dog B 桶逐票对照：本轮未生成 findings/golden-dog.json（由 golden-dog 分析 agent 产出），无法逐票对撞；已用 top5TokenHits / bigWinnerTokenHits / max600≥100 替代。
  - normal（未落库）信号：backtest.writeNormalSignals=false，normal 候选 BUY 信号不可见；触发子句放宽仅能基于已落库信号 near-miss 评估。
  - stuffing_gate 的 exactEqualBlockMaxWallets 不在 audit tf，无法阈值扫描；early 侧仅 1 条 sole（w1 孤独小人 +14.11%）。
  - 静态 hyp300 不含 premise confirm(3s)/premiseExit 与卖腿动力学；所有候选为 in-sample 静态口径，须引擎五窗 A/B 定生死。

## 逐门臂裁决一览（30 policy 臂 + stuffing）

| 门臂 | 标签 | 范围 | blocked | primary | sole | recent sole | ret300均/中位/胜率 | max600≥100 | 移除本臂→近窗类型ΔROI | 裁决 | 候选 |
|---|---|---|---:|---:|---:|---:|---|---:|---|---|---|
| mm_heavy_sell_pressure | 砸盘出货·买前卖压偏重 | shared | 20 | 20 | 0 | 0 | 7.44/-31.41/40.0% | 6 | +0.0pt | **keep** | — |
| mm_notorious_holder | famous 行为·臭名昭著钱包重仓 | shared | 64 | 64 | 4 | 1 | 19.72/-39.64/23.44% | 22 | +6.16pt | **keep** | — |
| mm_giant_buy_block | 组织性·巨大购买块 | shared | 26 | 11 | 0 | 0 | 9.23/-30.54/42.31% | 4 | +0.0pt | **keep** | — |
| mm_double_giant_block | 组织性·双大捆绑块 | shared | 194 | 133 | 3 | 1 | 15.8/-35.13/30.93% | 49 | -2.97pt | **keep** | — |
| mm_big_buyer_dumping | 出货·大单钱包已开始出货 | shared | 21 | 0 | 0 | 0 | 19.05/2.65/52.38% | 6 | +0.0pt | **keep** | — |
| mm_fast_block_pull | 点位形态·区块角度拉盘过快 | shared | 45 | 35 | 3 | 1 | -14.68/-41.27/15.56% | 13 | -1.67pt | **keep** | — |
| mm_burst_then_dry | 点位形态·短时突拉后流动性消减 | shared | 70 | 8 | 0 | 0 | -1.1/-37.91/30.0% | 12 | +0.0pt | **keep** | — |
| mm_holder_stall | 参与结构·持有人增长停滞 | shared | 72 | 38 | 3 | 0 | -9.2/-28.06/19.44% | 14 | +0.0pt | **keep** | — |
| mm_early_high_ath | 点位形态·早买点历史最高已涨过高 | early | 339 | 134 | 12 | 3 | 5.23/-35.97/26.84% | 91 | -4.33pt | **exempt_branch** | A2-0635-3 |
| mm_early_low_exact_sell | 参与结构·早买前原数卖回占比过低 | shared | 161 | 74 | 17 | 3 | -9.17/-36.53/21.74% | 34 | -7.9pt | **keep** | — |
| mm_thin_main_blocks | 组织性·前期主买波次超小额多钱包捆绑 | shared | 21 | 10 | 2 | 1 | -42.42/-49.53/9.52% | 7 | -3.2pt | **keep** | — |
| mm_micro_bundle_streak | 组织性协同·连续小额多钱包捆绑块 | shared | 4 | 2 | 0 | 0 | -17.44/-42.89/25.0% | 2 | +0.0pt | **keep** | — |
| mm_uniform_buy_amount | 组织性协同·买单额度同区间（单庄分仓） | shared | 12 | 8 | 3 | 0 | -9.06/-30.06/16.67% | 2 | +0.0pt | **keep** | — |
| mm_dev_partial_sell | 参与结构·dev 自买仓已部分减持（留存 50%~75%） | shared | 34 | 2 | 0 | 0 | 7.39/-37.83/23.53% | 7 | +0.0pt | **keep** | — |
| mm_no_buyer_after_first_wave | 参与结构·首时点大买入后无像样买家 | early | 20 | 12 | 5 | 1 | -11.04/-28.13/15.0% | 3 | -2.76pt | **keep** | — |
| mm_post_peak_dry | 点位形态·峰后流动性枯竭 | early | 182 | 56 | 13 | 5 | -12.16/-34.72/24.73% | 29 | -6.35pt | **keep** | — |
| mm_first_big_buy_blocks | 活跃度·首个大买入块后有交易块数不足 | early | 126 | 53 | 24 | 6 | -6.66/-34.09/20.63% | 34 | -10.77pt | **keep** | — |
| mm_first_big_buy_stale | 点位形态·首个大买入块距今过久 | early | 59 | 4 | 0 | 0 | -7.27/-37.87/23.73% | 9 | +0.0pt | **keep** | — |
| mm_launch_break_big_age | 点位形态·破发且首个大买入块距今过久 | early | 11 | 0 | 0 | 0 | -12.43/-48.38/27.27% | 3 | +0.0pt | **keep** | — |
| mm_holder_recent4_no_growth | 参与结构·最近4个有成交块持有者净不增长 | shared | 96 | 9 | 3 | 2 | -6.4/-27.59/22.92% | 19 | -2.62pt | **keep** | — |
| mm_holder_fast_drawdown_rebound | 参与结构·持有者快速深回撤又拉回 | early | 8 | 2 | 2 | 0 | -23.35/-34.69/12.5% | 1 | +0.0pt | **keep** | — |
| mm_early_real_holders_thin | 参与结构·早买真实持币者过少 | early | 133 | 33 | 9 | 2 | -19.13/-32.42/12.03% | 21 | -5.22pt | **keep** | — |
| mm_early_wave_crowd | 参与结构·早买首波钱包拥挤 | early | 169 | 20 | 12 | 5 | 10.16/-29.42/31.36% | 31 | -3.49pt | **keep** | — |
| mm_early_first_block_pump | 点位形态·早买首块脉冲追高 | early | 139 | 10 | 2 | 1 | -7.88/-31.42/20.86% | 25 | -3.05pt | **keep** | — |
| mm_early_weak_momentum | 点位形态·早买出生后无跟涨 | early | 71 | 4 | 3 | 0 | -16.65/-25.24/12.68% | 7 | +0.0pt | **keep** | — |
| mm_early_never_dipped_floor | 点位形态·早买全程高溢价未回踩 | early | 117 | 3 | 1 | 1 | 1.08/-30.45/19.66% | 21 | -0.42pt | **keep** | — |
| mm_early_low_block_net_buy | 卖压出货·早买块净买薄 | early | 88 | 5 | 4 | 1 | -5.67/-33.31/23.86% | 17 | -2.74pt | **keep** | — |
| mm_early_holders_crowded | 参与结构·早买诚实持币钱包拥挤 | early | 147 | 13 | 12 | 9 | 4.01/-38.72/29.25% | 53 | -17.88pt | **loosen_threshold** | A2-0635-2 |
| mm_early_post_peak_liq_high | 点位形态·早买无主导启动峰 | early | 96 | 14 | 10 | 2 | -12.71/-38.56/17.71% | 21 | -1.9pt | **loosen_threshold** | A2-0635-1 |
| mm_early_block_liq_uniform | 流动性·早买各块成交额过于均匀 | early | 51 | 7 | 7 | 4 | 6.08/-26.87/19.61% | 11 | -3.13pt | **keep** | — |
| stuffing_gate | BP77·同块等额塞单 | shared | 15 | 1 | 1 | 1 | -2.49/-40.04/33.33% | 5 | +0.16pt | **keep** | — |

## 三个候选（按本轮近窗优先排序）

### A2-0635-1 · mm_early_confirm 原子臂 mm_early_post_peak_liq_high 阈值 56.8 → 58.2（早买无主导启动峰边界带 56.8~57.9 放行）

- 方向：`relax`｜track `existing_pointtype_injury_relax` / subflow `injury_relax`｜优先级 1｜范围：targetType mm_early_confirm（arm activationScope=early-only）
- 改法：`postPeakLiqPct >= 56.8` → `postPeakLiqPct >= 58.2`｜plannedForm：`postPeakLiqPct >= 58.2`（atomic，conditionCount=1）
- 计数：sole 10 / multi 86 / **released 3**；逐窗释放 {'w0': 1, 'w1': 0, 'w2': 0, 'w3': 1, 'w4': 1}；近窗释放 1
- 释放信号明细（oc.ret300 / ret600 / max600 / min600）：w0 ZSHEEP(30.941/-52.661/52.894/-52.661)；w3 BI(-47.134/-47.134/26.649/-47.134)；w4 Parity(-49.848/-49.848/0/-49.848)
- 释放统计：n=3 胜 1（33.33%）均值 -22.01% 中位 -47.13% hyp -0.1321B；exTop1 {'n': 2, 'meanRetPct': -48.49, 'totalHypBnb': -0.194, 'winRatePct': 0}；exTop2 {'n': 1, 'meanRetPct': -49.85, 'totalHypBnb': -0.0997, 'winRatePct': 0}
- 近窗（w0+w1）：释放 1｜类型 ROI 11.15→12.19%（+1.04pt）/ 胜率 33.33→36.84%（+3.51pt）/ n 18→19；全局近窗 ROI 24.67→24.73%（+0.07pt）/ 胜率 46.81→47.37%（+0.56pt）/ n 94→95
- 逐窗类型 ROI Δ(pt)：w0 +1.95（n→12）｜w1 +0（n→7）｜w2 +0｜w3 -3.39｜w4 -4.21；全窗类型 ROI 35.05→33.08%（-1.97pt），全局 32.23→31.75%（-0.48pt）
- 远窗护栏（单窗回落≤6pt ∧ 远窗平均 ΔROI≥−4pt）：类型 {'windows': [{'window': 'w2', 'releasedN': 0, 'deltaRoiPt': 0, 'deltaWinPt': 0}, {'window': 'w3', 'releasedN': 1, 'deltaRoiPt': -3.39, 'deltaWinPt': -2.14}, {'window': 'w4', 'releasedN': 1, 'deltaRoiPt': -4.21, 'deltaWinPt': -1.63}], 'worstDropPt': 4.21, 'avgDeltaRoiPt': -2.53, 'pass': True} → PASS；全局 {'windows': [{'window': 'w2', 'releasedN': 0, 'deltaRoiPt': 0, 'deltaWinPt': 0}, {'window': 'w3', 'releasedN': 1, 'deltaRoiPt': -1.15, 'deltaWinPt': -0.65}, {'window': 'w4', 'releasedN': 1, 'deltaRoiPt': -1.09, 'deltaWinPt': -0.67}], 'worstDropPt': 1.15, 'avgDeltaRoiPt': -0.75, 'pass': True} → PASS
- 误伤/坏票反证：释放 losers=2（BI -47.134%; Parity -49.848%）；bigWinners(max600≥100)=0；top5TokenHits=[]；bigWinnerTokenHits=[]
- 机制：本臂拦「无主导启动峰/逐秒均匀成交」（postPeakLiqPct>=56.8=峰值秒之后中位秒成交额仍≥峰值的 56.8%，说明拉升没有集中在一个启动峰）。全命中人群（96 条）在阈值近旁 [56.8,58.5) 的 9 条均值 +20.48%、近窗 2 条均值 +90.45%，而 >=58.5 的 87 条均值 −16.14%、近窗 −41.89% —— 56.8~57.9 这段边界票并非「均匀无峰」，是被阈值误伤的边际带。把线抬到 58.2（全命中分布 57.92→58.65 天然空档）只放回这段边界、仍拦 >=58.65 的 87 条。
- 因子口径：postPeakLiqPct = 峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒成交额 ×100（FA 既有键，fire 帧可得；null=峰值就在当下 fail-open）。值越高=越没有主导峰，本臂认为无峰=无主动做市拉升；实测 56.8~57.9 边界带并非劣化桶。
- 改法含义：src/market-analysis/factor-pre-buy-check.js 常量 MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT 56.8 → 58.2（仅 early-only 原子臂单阈值；policy 激活表/主包/触发腿/卖侧零改动；零新 FA 键）。
- 阈值空档：阈值天然空档：全命中 postPeakLiqPct 分布 57.92 → 58.65；sole 值 [56.8, 57.05, 57.72, 60.95, 61.04, 61.38, 65.51, 66.61, 67.4, 77.21]。阈值取 58.2（落在全命中 57.92→58.65 空档内；57.8~58.6 同释出 3 条 sole；超过 58.65 会开始纳入 58.65 BPrice 等；〈80 下一位 60.95 会多释出 w4 妈耶精华 −33.07 变差）。
- 风险 flags：['thin_sample_n3', 'single_recent_signal', 'recently_landed_arm_conflict', 'band_support_partly_coblocked', 'static_hyp300_no_sell_legs', 'needs_skeptic_and_5win_ab']；gateSimplicity={'ok': True, 'severity': 'ok', 'conditionCount': 1, 'orCount': 1, 'andCount': 0, 'composite': False, 'legacyComposite': False, 'violations': [], 'warnings': []}

### A2-0635-2 · mm_early_confirm 原子臂 mm_early_holders_crowded 阈值 24 → 31（诚实持币钱包拥挤线抬到 31；重复 backlog 动作）

- 方向：`relax`｜track `existing_pointtype_injury_relax` / subflow `injury_relax`｜优先级 2｜范围：targetType mm_early_confirm（arm activationScope=early-only）
- 改法：`holdersExDust >= 24` → `holdersExDust >= 31`｜plannedForm：`holdersExDust >= 31`（atomic，conditionCount=1）
- 计数：sole 12 / multi 135 / **released 5**；逐窗释放 {'w0': 1, 'w1': 1, 'w2': 1, 'w3': 2, 'w4': 0}；近窗释放 2
- 释放信号明细（oc.ret300 / ret600 / max600 / min600）：w3 我们(130.065/581.234/581.234/-13.768)；w2 温暖小羊(123.421/80.437/128.652/-6.602)；w3 我们(107.262/591.737/591.737/-12.438)；w1 ATC(33.964/-8.649/63.601/-39.192)；w0 村长(-36.631/-42.553/6.296/-45.248)
- 释放统计：n=5 胜 4（80%）均值 71.62% 中位 107.26% hyp 0.7162B；exTop1 {'n': 4, 'meanRetPct': 57, 'totalHypBnb': 0.456, 'winRatePct': 75}；exTop2 {'n': 3, 'meanRetPct': 34.87, 'totalHypBnb': 0.2092, 'winRatePct': 66.67}
- 近窗（w0+w1）：释放 2｜类型 ROI 11.15→9.9%（-1.25pt）/ 胜率 33.33→35%（+1.67pt）/ n 18→20；全局近窗 ROI 24.67→24.13%（-0.54pt）/ 胜率 46.81→46.88%（+0.07pt）/ n 94→96
- 逐窗类型 ROI Δ(pt)：w0 -3.68（n→12）｜w1 +2.14（n→8）｜w2 +7.04｜w3 +2.9｜w4 +0；全窗类型 ROI 35.05→37.1%（+2.05pt），全局 32.23→32.81%（+0.58pt）
- 远窗护栏（单窗回落≤6pt ∧ 远窗平均 ΔROI≥−4pt）：类型 {'windows': [{'window': 'w2', 'releasedN': 1, 'deltaRoiPt': 7.04, 'deltaWinPt': 4.04}, {'window': 'w3', 'releasedN': 2, 'deltaRoiPt': 2.9, 'deltaWinPt': 1.56}, {'window': 'w4', 'releasedN': 0, 'deltaRoiPt': 0, 'deltaWinPt': 0}], 'worstDropPt': 0, 'avgDeltaRoiPt': 3.31, 'pass': True} → PASS；全局 {'windows': [{'window': 'w2', 'releasedN': 1, 'deltaRoiPt': 1.27, 'deltaWinPt': 0.63}, {'window': 'w3', 'releasedN': 2, 'deltaRoiPt': 1.38, 'deltaWinPt': 0.91}, {'window': 'w4', 'releasedN': 0, 'deltaRoiPt': 0, 'deltaWinPt': 0}], 'worstDropPt': 0, 'avgDeltaRoiPt': 0.88, 'pass': True} → PASS
- 误伤/坏票反证：释放 losers=1（村长 -36.631%）；bigWinners(max600≥100)=3；top5TokenHits=[]；bigWinnerTokenHits=[]
- 机制：本臂拦「非尘持币钱包 ≥24 = 早期筹码分散拥挤」。全命中 147 条里 [24,31) 带 n=73 均值 +9.34% / 近窗 n=28 均 +3.04%，而 >=31 带 n=74 均值 −1.24% / 近窗 n=53 均 −23.96% —— 24~30 钱包属于健康早期扩散而非拥挤恶化，真正的拥挤派发出现在 31+（尤其 34~42）。把线抬到 31（sole 空档 30→34；31/32/33 同释出 5 条）保留高位拥挤拦截，放回 24~30 的健康分布。
- 因子口径：holdersExDust = 净持仓按首可靠价折算 ≥ holderDustBnb（默认 0.015 BNB）的钱包数（FA 既有键，fire 帧可得）；逐钱包独立计数。
- 改法含义：src/market-analysis/factor-pre-buy-check.js 常量 MM_EARLY_HOLDERS_CROWDED_MIN 24 → 31（仅 early-only 原子臂单阈值；不改 policy/主包/触发腿/卖侧；零新 FA 键）。
- 阈值空档：sole 值 [24, 26, 27, 27, 30, 34, 34, 34, 34, 39, 41, 42] → 空档 30→34；阈值 31/32/33 同释出 5 条（24~30）。全命中分布 24~42 连续（31~33 共 20 条均多臂共拦，本臂 hit 翻转但仍被其它臂拦）；>=35 会纳入 w1 34~42 的 7 条全负票（9 条 near 均值 +16.4%/近窗 −35.53%）。
- 风险 flags：['recent_window_regression_w0', 'single_signal_drag', 'repeat_action_backlog', 'static_hyp300_no_sell_legs', 'needs_skeptic_and_5win_ab']；gateSimplicity={'ok': True, 'severity': 'ok', 'conditionCount': 1, 'orCount': 1, 'andCount': 0, 'composite': False, 'legacyComposite': False, 'violations': [], 'warnings': []}

### A2-0635-3 · mm_early_confirm 原子臂 mm_early_high_ath 增加豁免分支 tokenAgeSec >= 6（早买点已有 ≥6s 成熟度时不再按历史高 ATH 拒）

- 方向：`exempt`｜track `existing_pointtype_injury_relax` / subflow `injury_relax`｜优先级 3｜范围：targetType mm_early_confirm（arm activationScope=early-only）
- 改法：`athVsFloorPct >= 150` → `增加豁免分支 tokenAgeSec >= 6（早买点已有 ≥6s 成熟度时不再按历史高位 ATH 拒）`｜plannedForm：`athVsFloorPct >= 150 AND tokenAgeSec < 6`（evidence_gated，conditionCount=2）
- 计数：sole 12 / multi 327 / **released 4**；逐窗释放 {'w0': 0, 'w1': 1, 'w2': 0, 'w3': 1, 'w4': 2}；近窗释放 1
- 释放信号明细（oc.ret300 / ret600 / max600 / min600）：w4 SHEEP(646.045/646.045/646.045/-14.689)；w3 YANG(68.086/-19.757/230.06/-23.011)；w4 天堂的(66.129/3.385/229.801/-35.076)；w1 ZecPad(23.958/215.656/215.656/-3.117)
- 释放统计：n=4 胜 4（100%）均值 201.05% 中位 67.11% hyp 1.6084B；exTop1 {'n': 3, 'meanRetPct': 52.72, 'totalHypBnb': 0.3163, 'winRatePct': 100}；exTop2 {'n': 2, 'meanRetPct': 45.04, 'totalHypBnb': 0.1802, 'winRatePct': 100}
- 近窗（w0+w1）：释放 1｜类型 ROI 11.15→11.82%（+0.67pt）/ 胜率 33.33→36.84%（+3.51pt）/ n 18→19；全局近窗 ROI 24.67→24.66%（-0.01pt）/ 胜率 46.81→47.37%（+0.56pt）/ n 94→95
- 逐窗类型 ROI Δ(pt)：w0 +0（n→11）｜w1 +0.89（n→8）｜w2 +0｜w3 +0｜w4 +34.75；全窗类型 ROI 35.05→42.59%（+7.55pt），全局 32.23→34.22%（+1.99pt）
- 远窗护栏（单窗回落≤6pt ∧ 远窗平均 ΔROI≥−4pt）：类型 {'windows': [{'window': 'w2', 'releasedN': 0, 'deltaRoiPt': 0, 'deltaWinPt': 0}, {'window': 'w3', 'releasedN': 1, 'deltaRoiPt': 0, 'deltaWinPt': 0.8}, {'window': 'w4', 'releasedN': 2, 'deltaRoiPt': 34.75, 'deltaWinPt': 7.43}], 'worstDropPt': 0, 'avgDeltaRoiPt': 11.58, 'pass': True} → PASS；全局 {'windows': [{'window': 'w2', 'releasedN': 0, 'deltaRoiPt': 0, 'deltaWinPt': 0}, {'window': 'w3', 'releasedN': 1, 'deltaRoiPt': 0.14, 'deltaWinPt': 0.46}, {'window': 'w4', 'releasedN': 2, 'deltaRoiPt': 8.96, 'deltaWinPt': 1.43}], 'worstDropPt': 0, 'avgDeltaRoiPt': 3.03, 'pass': True} → PASS
- 误伤/坏票反证：释放 losers=0（无）；bigWinners(max600≥100)=4；top5TokenHits=[]；bigWinnerTokenHits=[]
- 机制：本臂拦「早买点位历史最高较地板已涨 ≥150% = 已在历史高位/曾冲高回落」。sole 12 条中 age<6s 的 8 条（4.1~5.15s，首秒/头几秒脉冲追高）均值 −19.23% 胜率 12.5%，而 age>=6s 的 4 条（6.0~13.45s，已脱离首秒脉冲、经历过至少 6 秒接盘）全部为正（均值 +201%、ex-SHEEP 3 条全胜均值 +52.7%）→ 假设：6s 后仍成立的 150%+ ATH 是持续上台而非首秒脉冲，不应按「早买高位」拒。豁免分支以单一原子条件 tokenAgeSec>=6 实现（早买 pointType 本身是 age>=4 起动的早期类型；此分支不适用于其它类型，且本臂为 early-only）。
- 因子口径：tokenAgeSec = 代币创建至 fire 帧的秒龄（FA 既有键，fire 帧可得）；athVsFloorPct = 历史最高可靠价较发行地板涨幅 %。
- 改法含义：src/market-analysis/factor-pre-buy-check.js 臂 mm_early_high_ath 门行/判定加豁免：athVsFloorPct >= 150 且 tokenAgeSec < 6 才拦；不改其它臂/触发腿/主包/卖侧；零新 FA 键。
- 阈值空档：阈值天然空档：sole 年龄值 [4.1, 4.25, 4.35×3, 4.55, 4.6, 5.15, 6.0, 6.55, 11.35, 13.45]，5.15→6.0 之间空档；边界 6 恰为 SHEEP age=6.0。全命中 339 条中 age>=6 有 219 条（若豁免将翻转 215 条多臂共拦行的本臂 hit，但仍被其它臂拦；只放行 4 条 sole）。注意 善（w4 +98.4，age 4.35）为赢家但 age<6 不在豁免内。
- 风险 flags：['thin_sample_n4', 'tail_dependent_sheep_80pct', 'overfit_boundary', 'full_hit_age_ge6_recent_negative', 'repeat_action_backlog', 'static_hyp300_no_sell_legs', 'needs_skeptic_5win_ab']；gateSimplicity={'ok': True, 'severity': 'warn', 'conditionCount': 2, 'orCount': 1, 'andCount': 1, 'composite': False, 'legacyComposite': False, 'violations': [], 'warnings': ['two_condition_and_verify_same_mechanism_or_evidence_gate']}

## 重点 keep 臂逐门说明（含 recent sole / 反证）

- **mm_heavy_sell_pressure**（any 20 / prim 20 / sole 0 / 近窗 sole 0；any mean 7.44% 中位 -31.41% 胜率 40.0%；sole mean None% 胜率 None%）：sole=0（any 20 全为多臂共拦；primary 20 只是链序首拒），去本臂仍被其它臂拦、单臂放宽无法放行；阈值放宽 blkNet<0→更负 / cv>110→更高 均 0 释出；any mean +7.44% 胜率 40% 但 sole 空 → 非单臂瓶颈，keep。
- **mm_notorious_holder**（any 64 / prim 64 / sole 4 / 近窗 sole 1；any mean 19.72% 中位 -39.64% 胜率 23.44%；sole mean -3.78% 胜率 25.0%）：sole=4（w0 Mask +128.15 一条近窗、w4 金羊 −44.15 / PQSH −47.71 / −51.40 三条远窗负）；any 64 条 mean +19.72% 但中位 −39.64% / 胜率 23.44%（均值被 嗅嗅 +555.6、美绵绵 +408.4 等被多臂共拦的尾部拉正）。拆臂反事实：近窗 +1（Mask +128.15 → 类型 recent ROI +6.16pt）但 w4 类型 ROI −11.06pt 超单远窗 6pt 护栏、全窗 −1.76pt；且 T407 用户裁定「circ≥10 ∧ supply≥5」本臂就是按早买 SHEEP 校准的双条件，n=1 近窗+单票驱动 → keep（拆门/放宽不作为本轮候选）。
- **mm_giant_buy_block**（any 26 / prim 11 / sole 0 / 近窗 sole 0；any mean 9.23% 中位 -30.54% 胜率 42.31%；sole mean None% 胜率 None%）：FP148 G3 已把阈值 3→3.2；本轮 blocked 26 / sole 0 / primary 11，任何单臂放宽都 0 释出（4 条全局 sole 全在 mm_early_organic_momentum）；any mean +9.23% 胜率 42.31% 全为共拦，keep。
- **mm_double_giant_block**（any 194 / prim 133 / sole 3 / 近窗 sole 1；any mean 15.8% 中位 -35.13% 胜率 30.93%；sole mean -44.51% 胜率 0.0%）：blocked 194 / primary 133 / sole 3；any mean +15.80% 但中位 −35.13% / 胜率 30.93%（均值由 羴/Пампух/狮子 等被共拦大赢家拉高）；sole 3 条全部负（w1 羊福 −45.36、w2 FOS −51.56、w3 모두아이 −36.62），阈值 top2 2.6→2.62 即释出 w1 负票；共拦度极高（sole 率 1.5%）→ keep。
- **mm_big_buyer_dumping**（any 21 / prim 0 / sole 0 / 近窗 sole 0；any mean 19.05% 中位 2.65% 胜率 52.38%；sole mean None% 胜率 None%）：blocked 21 / primary 0 / sole 0 —— 21 条全部与其它臂共拦，去本臂不放行任何信号；any mean +19.05% 胜率 52.38% 纯共拦 → keep。
- **mm_fast_block_pull**（any 45 / prim 35 / sole 3 / 近窗 sole 1；any mean -14.68% 中位 -41.27% 胜率 15.56%；sole mean -24.61% 胜率 0.0%）：blocked 45 / primary 35 / sole 3（w1 苹果 −20.67、w2 LIAR −2.32、w2 KICK −50.85，均值 −24.61% 0 胜）；放宽 50→59+ 释出的全是近期负票；全局 sole 另有 regular 7 条，非 early 侧误伤 → keep。
- **mm_burst_then_dry**（any 70 / prim 8 / sole 0 / 近窗 sole 0；any mean -1.1% 中位 -37.91% 胜率 30.0%；sole mean None% 胜率 None%）：blocked 70 / primary 8 / sole 0；any mean −1.10% 胜率 30% —— 全部共拦、本臂无边际释放 → keep。
- **mm_holder_stall**（any 72 / prim 38 / sole 3 / 近窗 sole 0；any mean -9.2% 中位 -28.06% 胜率 19.44%；sole mean 60.51% 胜率 33.33%）：blocked 72 / primary 38 / sole 3（w4 翔 +262.48、w3 鬼脸小猫 −33.95、w2 GOAT −47.01）；近窗 sole=0（拆臂不增加 w0/w1 交易），全窗类型 ROI +0.88pt 主要由 w4 单票 翔 +262.48 驱动、w2 −2.98pt/w3 −3.00pt 负 → keep（远窗单票驱动不构成近窗候选）。
- **mm_early_low_exact_sell**（any 161 / prim 74 / sole 17 / 近窗 sole 3；any mean -9.17% 中位 -36.53% 胜率 21.74%；sole mean -34.38% 胜率 5.88%）：blocked 161 / primary 74 / sole 17（近窗 3 条全负：w0 NPC −38.48、w0 羊来 −48.89、w1 阿赞猫 −45.19；全窗 sole mean −34.38% 胜率 5.88%）；放宽 <20→<10 只释出 2 条 w2/w4 负票；T337 三窗 A/B +0.1336B、T424b/T427/GD-IP-6 已否证豁免 → keep。
- **mm_thin_main_blocks**（any 21 / prim 10 / sole 2 / 近窗 sole 1；any mean -42.42% 中位 -49.53% 胜率 9.52%；sole mean -45.97% 胜率 0.0%）：blocked 21 / primary 10 / sole 2（w0 表弟 −49.65、w3 PORSCHE −42.28；近窗 1 条 −49.65 负）→ 不放宽/不拆，keep。
- **mm_micro_bundle_streak**（any 4 / prim 2 / sole 0 / 近窗 sole 0；any mean -17.44% 中位 -42.89% 胜率 25.0%；sole mean None% 胜率 None%）：blocked 4 / primary 2 / sole 0；any mean −17.44% 胜率 25% → keep。
- **mm_uniform_buy_amount**（any 12 / prim 8 / sole 3 / 近窗 sole 0；any mean -9.06% 中位 -30.06% 胜率 16.67%；sole mean 49.43% 胜率 66.67%）：blocked 12 / primary 8 / sole 3（w2 淘淘 +132.56、w4 我羊你啊 +50.88、w2 M69Q −35.15）；近窗 sole=0（拆臂不增加 w0/w1 交易），远窗 w2 类型 ROI +5.00pt/w4 +1.38pt 但 n=3、且共享臂在多类型激活 → 列 backlog 观察，不作为本轮近窗候选，keep。
- **mm_dev_partial_sell**（any 34 / prim 2 / sole 0 / 近窗 sole 0；any mean 7.39% 中位 -37.83% 胜率 23.53%；sole mean None% 胜率 None%）：blocked 34 / primary 2 / sole 0（early 侧）；全局 sole 4 全在 mm_early_organic_momentum → early 侧无边际释放，keep。
- **mm_no_buyer_after_first_wave**（any 20 / prim 12 / sole 5 / 近窗 sole 1；any mean -11.04% 中位 -28.13% 胜率 15.0%；sole mean -34.32% 胜率 0.0%）：blocked 20 / primary 12 / sole 5（全负：w1 借来的牛 −41.22、w2 Catfooding ×2 −46.24/−54.19、w3 黄羊 −11.10、w3 小梅 −18.85，near 0 胜）→ keep。
- **mm_post_peak_dry**（any 182 / prim 56 / sole 13 / 近窗 sole 5；any mean -12.16% 中位 -34.72% 胜率 24.73%；sole mean -10.88% 胜率 23.08%）：blocked 182 / primary 56 / sole 13（近窗 5：w0 火球 +12.51、w1 奶绵绵 +8.82、w1 QF −15.05、w1 何以绵绵 −39.13、w1 JINWA −57.46，近窗均值 −18.06%）；放宽 <16→<15/<14/<12 释出的近期组均值 −15.1%~−15.9%（负）；T402 续三落地时静态/用户已裁定此门砍掉拉高后流动性骤失 → keep。
- **mm_first_big_buy_blocks**（any 126 / prim 53 / sole 24 / 近窗 sole 6；any mean -6.66% 中位 -34.09% 胜率 20.63%；sole mean -19.85% 胜率 20.83%）：blocked 126 / primary 53 / sole 24（最大 sole 臂）；近窗 sole 6：w0 星星人 +4.41、w0 UP −46.22、w1 绵了个绵 −30.49、w1 鸡耄 −36.54、w1 嘛事咩有 −37.83、w1 咩有熊 −44.86，近窗均值 −31.76%；放宽 minCount 5→4 释出 8 条近窗 1 条 −30.49 / 全窗 −31.01%、类型 recent ROI −2.19pt、远窗 −7.4/−8.0pt → 不放宽，keep。
- **mm_first_big_buy_stale**（any 59 / prim 4 / sole 0 / 近窗 sole 0；any mean -7.27% 中位 -37.87% 胜率 23.73%；sole mean None% 胜率 None%）：blocked 59 / primary 4 / sole 0；any mean −7.27% 胜率 23.73% → keep。
- **mm_launch_break_big_age**（any 11 / prim 0 / sole 0 / 近窗 sole 0；any mean -12.43% 中位 -48.38% 胜率 27.27%；sole mean None% 胜率 None%）：blocked 11 / primary 0 / sole 0；any mean −12.43% → keep。
- **mm_holder_recent4_no_growth**（any 96 / prim 9 / sole 3 / 近窗 sole 2；any mean -6.4% 中位 -27.59% 胜率 22.92%；sole mean -25.12% 胜率 33.33%）：blocked 96 / primary 9 / sole 3（w1 Chapel +8.04、w1 蔡徐 −38.19、w2 SNOWGUY −45.22；近窗 2 条均值 −15.07%）；放宽 <=0→<=−1 释出全部 3 条近窗 2 条 −15.07%、类型 recent ROI −2.62pt → keep。
- **mm_holder_fast_drawdown_rebound**（any 8 / prim 2 / sole 2 / 近窗 sole 0；any mean -23.35% 中位 -34.69% 胜率 12.5%；sole mean -35.16% 胜率 0.0%）：blocked 8 / primary 2 / sole 2（w3 肌肉羊 −28.26、w3 神采飞羊 −42.07，均负且无近窗）→ keep。
- **mm_early_real_holders_thin**（any 133 / prim 33 / sole 9 / 近窗 sole 2；any mean -19.13% 中位 -32.42% 胜率 12.03%；sole mean -28.69% 胜率 11.11%）：blocked 133 / primary 33 / sole 9（近窗 2 条全负：w1 抱钱鼠 −35.68、w1 土狗 −46.40）；放宽 holdersExSybil<=9→<=8/<=6/<=4 释出面全负（近期 −35.7%/−41.0%）；T430 已 A/B 落地 → keep。
- **mm_early_wave_crowd**（any 169 / prim 20 / sole 12 / 近窗 sole 5；any mean 10.16% 中位 -29.42% 胜率 31.36%；sole mean -17.06% 胜率 25.0%）：blocked 169 / primary 20 / sole 12（近窗 5：w0 OG +49.88、w0 2dialog −24.22、w0 ViceCity −47.35、w1 KITTY +51.69、w1 FLOORCAT −54.54，近窗均值 −4.91%）；放宽 14→15/17/18/21 各档近窗均值 −9.6%~−19.1%（全负）→ keep。
- **mm_early_first_block_pump**（any 139 / prim 10 / sole 2 / 近窗 sole 1；any mean -7.88% 中位 -31.42% 胜率 20.86%；sole mean -41.61% 胜率 0.0%）：blocked 139 / primary 10 / sole 2（w1 无用 −46.75、w2 137 −36.46，全负）→ keep。
- **mm_early_weak_momentum**（any 71 / prim 4 / sole 3 / 近窗 sole 0；any mean -16.65% 中位 -25.24% 胜率 12.68%；sole mean -20.56% 胜率 0.0%）：blocked 71 / primary 4 / sole 3（w2 问号猫 −27.14、w3 BTC −7.10、w4 GOAT −27.44，全负、无近窗）→ keep。
- **mm_early_never_dipped_floor**（any 117 / prim 3 / sole 1 / 近窗 sole 1；any mean 1.08% 中位 -30.45% 胜率 19.66%；sole mean 3.2% 胜率 100.0%）：blocked 117 / primary 3 / sole 1（w1 海鈴 +3.20，age19.15）；阈值 59.83→65 释出该 1 条（类型 recent ROI −0.42pt、win +3.51pt，幅度极小 n=1）→ 不构成候选，keep。
- **mm_early_low_block_net_buy**（any 88 / prim 5 / sole 4 / 近窗 sole 1；any mean -5.67% 中位 -33.31% 胜率 23.86%；sole mean -42.71% 胜率 0.0%）：blocked 88 / primary 5 / sole 4（近窗 1 条 w0 Chill Yang −40.92；全窗全负：−40.92/−46.80/−44.80/−38.33）→ keep。
- **mm_early_block_liq_uniform**（any 51 / prim 7 / sole 7 / 近窗 sole 4；any mean 6.08% 中位 -26.87% 胜率 19.61%；sole mean -4.22% 胜率 28.57%）：blocked 51 / primary 7 / sole 7（近窗 4：w0 树懒 +73.87、w0 丸子 −29.61、w0 羊年style −33.93、w1 吉吉羊 −34.55，近窗均值 −6.05%）；阈值 0.423→0.30/0.31/0.36/0.40 各档释出近期 3~4 条均值 −32.7%~−6.05% 且全胜率低；T437/PT289 G1 刚 A/B 落地并 5/5 窗改善 → keep。
- **stuffing_gate**（any 15 / prim 1 / sole 1 / 近窗 sole 1；any mean -2.49% 中位 -40.04% 胜率 33.33%；sole mean 14.11% 胜率 100.0%）：BP 代码门（「不搞代码门」唯一例外·纯机械塞单形状）；early 侧 15 条被拦里 14 条与 FP 臂共拦、仅 1 条 sole（w1 孤独小人 +14.11%，evenClusterWallets=11）→ 放宽/拆除对近窗交易量几无影响；但 exactEqualBlockMaxWallets 不在 audit tf，阈值扫描不可做；且该门全局共享（250 拦/6 sole），改动超出本类型范围 → keep（越权不改）。

- **stuffing_gate**（隐式 BP 门）：BP 代码门（「不搞代码门」唯一例外·纯机械塞单形状）；early 侧 15 条被拦里 14 条与 FP 臂共拦、仅 1 条 sole（w1 孤独小人 +14.11%，evenClusterWallets=11）→ 放宽/拆除对近窗交易量几无影响；但 exactEqualBlockMaxWallets 不在 audit tf，阈值扫描不可做；且该门全局共享（250 拦/6 sole），改动超出本类型范围 → keep（越权不改）。

## 触发判据 12 子句审查

| 子句 | early 分布(min/med/max) | 非 early 未通过数 | later-priority 单子句 near-miss | 裁决 |
|---|---|---:|---|---|
| tokenAgeSec >= 4 | 4/7.5/90.65 | 70 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| actTotalBnb >= 2.1 | 2.1007/3.6/42.4707 | 2326 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| tradesPerSecSinceLaunch >= 1.5 | 1.5012/2.94/14.7126 | 2184 | n=20（{'market_maker_late_pit': 17, 'high_hold_retail': 3}，近窗 6，被拦均 37.21%） | **needs_evidence** |
| blockGapLe1Pct16 >= 80 | 80/87.5/100 | 2322 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| bundle2WalletBnbSharePct >= 60 | 60.12/87.34/100 | 1327 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| firstBlockBuySupplyPct < 25 | 0.0969/9.64/24.9974 | 33 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| launchBundleClusterSharePct <= 40 | 1.9/25.7/40 | 351 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| currentVsLaunchPct >= 80 | 80.12/119.39/298 | 366 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| currentVsLaunchPct <= 300 | 80.12/119.39/298 | 169 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| tradedBlkCount >= 5 | 5/8/70 | 0 | n=0（{}，近窗 0，被拦均 None%） | **keep** |
| tradedBlkCount <= 70 | 5/8/70 | 2125 | n=15（{'market_maker_late_pit': 10, 'high_hold_retail': 5}，近窗 4，被拦均 -2.28%） | **keep** |
| minMaxBlockSpan >= 5 | 5/6/56 | 15 | n=0（{}，近窗 0，被拦均 None%） | **keep** |

说明：
- `tokenAgeSec >= 4`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `actTotalBnb >= 2.1`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `tradesPerSecSinceLaunch >= 1.5`：唯一有正向倾向的单子句 near-miss 群：later-priority 类型 late_pit 17 条 + HHR 3 条（共 20 条，近窗 6 条；被拦 mean ret300 +11.94% / 近窗含 小表弟 +58.19、MOONCAT +144.13、CZ +28.43 与负票混合），但全部为 tokenAgeSec>=120s 的老票（late_pit 域）——tradesPerSecSinceLaunch 按自发行累计时长稀释，放宽 1.5→<1 等于把「晚段慢速票」改判进早期早买类型（类型归属劫持 + 需改触发腿 P29 condition/两层同文 → 触发动力学改变），机制不成立且 normal 未落库宇宙不可见 → 不提案，keep/needs_evidence 留档。
- `blockGapLe1Pct16 >= 80`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `bundle2WalletBnbSharePct >= 60`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `firstBlockBuySupplyPct < 25`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `launchBundleClusterSharePct <= 40`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `currentVsLaunchPct >= 80`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `currentVsLaunchPct <= 300`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `tradedBlkCount >= 5`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。
- `tradedBlkCount <= 70`：later-priority 单子句 near-miss 15 条（late_pit 10 + HHR 5，全部 age≥120s、tbc 90~326），被拦 mean −10.07% / −13.84%（负）；放宽会改判入 early 并改触发腿 → keep。
- `minMaxBlockSpan >= 5`：早买触发判据子句（主包 P29 两层同文）；早买 869 条全部满足；later-priority 单子句 near-miss 0 条（放宽无已落库重分类对象）；触发层改动违反「触发是触发、过滤是过滤」且 T402 系列已定线 → keep。

## 臂因子子句放宽扫描（48 子句）

| 臂 | 子句 | arm 命中分布(n/min/med/max) | sole 值(前 20) | 放宽选项数 | 放宽选项摘要 | 裁决 |
|---|---|---|---|---:|---|---|
| mm_heavy_sell_pressure | blkNetBuyRatioPct < 0 | 20/-100/-23.85/-3.11 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_heavy_sell_pressure | currentVsLaunchPct > 110 | 20/110.94/158.73/285.77 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_notorious_holder | notoriousWalletCircPct >= 10 | 64/11.0626/20.23/47.5491 | [16.516667638272672, 25.3542811531279, 30.816117866627778, 35.40362621739702] | 4 | th→20.9355: rel1/近0/近均None；th→28.0852: rel2/近0/近均None；th→33.1099: rel3/近0/近均None | keep |
| mm_notorious_holder | notoriousWalletSupplyPct >= 5 | 64/5.0586/8.25/25.7279 | [5.939354537413575, 8.291504835902431, 10.364381044878039, 10.804380148946544] | 4 | th→7.1154: rel1/近0/近均None；th→9.3279: rel2/近0/近均None；th→10.5844: rel3/近0/近均None | keep |
| mm_giant_buy_block | maxBlockBuyBnb >= 3.2 | 26/3.2056/3.87/7.8159 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_double_giant_block | top2BlockBuyBnb >= 2.6 | 194/2.6061/3.11/11.9969 | [2.6115, 2.8256, 4.0121] | 3 | th→2.7186: rel1/近1/近均-45.36；th→3.4188: rel2/近1/近均-45.36；th→4.5121: rel3/近1/近均-45.36 | keep |
| mm_big_buyer_dumping | dumpingBuyerMaxBuyBnb >= 1.5 | 21/1.5/1.92/3 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_big_buyer_dumping | dumpingBuyerLastSellSec <= 10 | 21/0.8/2/8.3 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_fast_block_pull | tradedBlkChg10Pct >= 50 | 45/52.29/75.07/176.94 | [58.34, 59.17, 71.77] | 3 | th→58.755: rel1/近1/近均-20.67；th→65.47: rel2/近1/近均-20.67；th→75.3585: rel3/近1/近均-20.67 | keep |
| mm_burst_then_dry | maxBlockBuyBnb >= 1.41 | 70/1.4337/2.08/7.8159 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_burst_then_dry | postPeakLiqPct < 15 | 70/1.3/10.59/14.58 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_holder_stall | holderTrendMedianUp == 0 | 72/0/0/0 | [0, 0, 0] | 0 | 相等/枚举型判据，无单阈值放宽方向；只有豁免分支可解除（不适用） | keep |
| mm_early_high_ath | athVsFloorPct >= 150 | 339/150.19/184.59/1692.31 | [150.36, 153.04, 153.35, 154.29, 155.67, 156.83, 158.75, 160.76, 162.93, 177.04, 220.83, 232.5] | 12 | th→151.7: rel1/近0/近均None；th→153.195: rel2/近1/近均-60.37；th→153.82: rel3/近1/近均-60.37 | exempt_branch |
| mm_early_low_exact_sell | exactRoundTripSellSharePct < 20 | 161/0/0/18.75 | [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 14.29] | 3 | th→12.145: rel1/近0/近均None；th→5.0: rel2/近0/近均None；th→-0.5: rel17/近3/近均-44.18 | keep |
| mm_thin_main_blocks | launchBuyBundleWaves >= 2 | 21/2/4/8 | [2, 3] | 2 | th→2.5: rel1/近1/近均-49.65；th→3.5: rel2/近1/近均-49.65 | keep |
| mm_thin_main_blocks | launchBundleWaveMinWallets >= 8 | 21/8/8/10 | [8, 10] | 2 | th→9.0: rel1/近1/近均-49.65；th→10.5: rel2/近1/近均-49.65 | keep |
| mm_thin_main_blocks | launchBundleWaveMaxWalletBnb <= 0.17 | 21/0.036/0.1/0.1491 | [0.036, 0.1491] | 2 | th→0.0926: rel1/近0/近均None；th→-0.464: rel2/近1/近均-49.65 | keep |
| mm_micro_bundle_streak | microBundleBlockStreak >= 3 | 4/3/3/4 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_uniform_buy_amount | buyAmountCoreRatio <= 2.2 | 12/1.47/1.87/2.17 | [1.57, 2.02, 2.11] | 3 | th→2.065: rel1/近0/近均None；th→1.795: rel2/近0/近均None；th→1.07: rel3/近0/近均None | keep |
| mm_uniform_buy_amount | buyAmountCoreCount >= 10 | 12/10/11/13 | [10, 11, 13] | 3 | th→10.5: rel1/近0/近均None；th→12.0: rel2/近0/近均None；th→13.65: rel3/近0/近均None | keep |
| mm_dev_partial_sell | devSelfBuySupplyPct >= 7.5 | 34/8.2473/11.55/20.8419 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_dev_partial_sell | devHoldSupplyPct >= 6 | 34/6.076/8.49/14.4025 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_dev_partial_sell | devRetainPct > 50 | 34/50.0/73.89/75.0 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_dev_partial_sell | devRetainPct <= 75 | 34/50.0/73.89/75.0 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_no_buyer_after_first_wave | launchFirstSecondBuyBnb >= 1.47 | 20/1.5183/1.89/2.9258 | [1.5183, 1.7633, 1.7706, 2.4942, 2.4942] | 4 | th→1.6408: rel1/近0/近均None；th→1.767: rel2/近0/近均None；th→2.1324: rel3/近1/近均-41.22 | keep |
| mm_no_buyer_after_first_wave | launchPostFirstSecondMaxWalletBuyBnb < 0.21 | 20/0.112/0.16/0.2079 | [0.112, 0.1571, 0.1571, 0.1882, 0.1979] | 4 | th→0.193: rel1/近0/近均None；th→0.1726: rel2/近1/近均-41.22；th→0.1346: rel4/近1/近均-41.22 | keep |
| mm_post_peak_dry | postPeakLiqPct < 16 | 182/0.97/11.22/15.85 | [3.24, 3.51, 5.11, 6.46, 9.48, 9.82, 12.13, 12.76, 13.74, 14.06, 14.21, 15.63, 15.67] | 13 | th→15.65: rel1/近0/近均None；th→14.92: rel2/近1/近均8.82；th→14.135: rel3/近1/近均8.82 | keep |
| mm_first_big_buy_blocks | tradedBlkCountSinceFirstBigBuy05 < 5 | 126/1/5/36 | [1, 2, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6] | 3 | th→3.5: rel4/近1/近均-30.49；th→2.5: rel5/近1/近均-30.49；th→0.5: rel6/近1/近均-30.49 | keep |
| mm_first_big_buy_blocks | tradedBlkCountSinceFirstBigBuy08 < 5 | 100/1/3/4 | [1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4] | 4 | th→3.5: rel2/近0/近均None；th→2.5: rel3/近0/近均None；th→1.5: rel8/近2/近均-41.34 | keep |
| mm_first_big_buy_stale | tokenAgeSecSinceFirstBigBuy08 > 20 | 59/20.1/32.9/90.65 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_launch_break_big_age | minVsFirstPricePct < 0 | 11/-35.15/-10.24/-2.73 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_launch_break_big_age | tokenAgeSecSinceFirstBigBuy08 > 11 | 11/11.55/21.85/37.75 | [] | 0 | 无放宽选项（无条件命中/等值型） | keep |
| mm_holder_recent4_no_growth | holderRecent4BlockNetChange <= 0 | 96/-12/-1/0 | [0, 0, 0] | 1 | th→-0.5: rel3/近2/近均-15.07 | keep |
| mm_holder_fast_drawdown_rebound | holderFastDrawdownHit == 1 | 8/1/1/1 | [1, 1] | 0 | 相等/枚举型判据，无单阈值放宽方向；只有豁免分支可解除（不适用） | keep |
| mm_holder_fast_drawdown_rebound | holderFastDrawdownAbs >= 3 | 8/3/3/7 | [3, 3] | 1 | th→3.5: rel2/近0/近均None | keep |
| mm_holder_fast_drawdown_rebound | holderFastDrawdownDropBlocks <= 3 | 8/2/3/3 | [2, 3] | 2 | th→2.5: rel1/近0/近均None；th→1.5: rel2/近0/近均None | keep |
| mm_holder_fast_drawdown_rebound | holderFastDrawdownRecoveryBlocks <= 4 | 8/1/3/4 | [2, 4] | 2 | th→3.0: rel1/近0/近均None；th→1.5: rel2/近0/近均None | keep |
| mm_holder_fast_drawdown_rebound | holderFastDrawdownRecoveryMs <= 2000 | 8/1000/1000/2000 | [1000, 2000] | 2 | th→1500.0: rel1/近0/近均None；th→950.0: rel2/近0/近均None | keep |
| mm_holder_fast_drawdown_rebound | holderFastDrawdownReboundJump >= 5 | 8/5/7/11 | [7, 10] | 2 | th→8.5: rel1/近0/近均None；th→10.5: rel2/近0/近均None | keep |
| mm_early_real_holders_thin | holdersExSybil <= 9 | 133/2/7/9 | [3, 4, 5, 6, 7, 7, 8, 9, 9] | 7 | th→8.5: rel2/近0/近均None；th→7.5: rel3/近0/近均None；th→6.5: rel5/近1/近均-35.68 | keep |
| mm_early_wave_crowd | launchFirstWaveWallets >= 14 | 169/14/17/45 | [14, 14, 14, 14, 15, 15, 16, 16, 16, 17, 20, 22] | 6 | th→14.5: rel4/近3/近均-9.63；th→15.5: rel6/近3/近均-9.63；th→16.5: rel9/近4/近均-19.06 | keep |
| mm_early_first_block_pump | firstBlockRiseFromLaunchPct >= 71.84 | 139/71.84/85.27/154.3 | [73.96, 96.48] | 2 | th→85.22: rel1/近1/近均-46.75；th→101.304: rel2/近1/近均-46.75 | keep |
| mm_early_weak_momentum | earlyReturn <= 32.45 | 71/-8.7374/24.89/32.4146 | [26.547204373203392, 26.83476409011995, 29.204706804723944] | 3 | th→28.0197: rel1/近0/近均None；th→26.691: rel2/近0/近均None；th→25.2198: rel3/近0/近均None | keep |
| mm_early_never_dipped_floor | launchMinVsFloorPct >= 59.83 | 117/59.83/73.69/143.17 | [64.7] | 1 | th→67.935: rel1/近1/近均3.2 | keep |
| mm_early_low_block_net_buy | blkNetBuyRatioPct <= 15.56 | 88/-100/-5.9/15.56 | [-9.44, -4.67, -0.74, 5.33] | 4 | th→2.295: rel1/近1/近均-40.92；th→-2.705: rel2/近1/近均-40.92；th→-7.055: rel3/近1/近均-40.92 | keep |
| mm_early_holders_crowded | holdersExDust >= 24 | 147/24/31/73 | [24, 26, 27, 27, 30, 34, 34, 34, 34, 39, 41, 42] | 8 | th→25.0: rel1/近1/近均-36.63；th→26.5: rel2/近2/近均-1.33；th→28.5: rel4/近2/近均-1.33 | loosen_threshold |
| mm_early_post_peak_liq_high | postPeakLiqPct >= 56.8 | 96/56.8/67.37/99.41 | [56.8, 57.05, 57.72, 60.95, 61.04, 61.38, 65.51, 66.61, 67.4, 77.21] | 10 | th→56.925: rel1/近0/近均None；th→57.385: rel2/近1/近均30.94；th→59.335: rel3/近1/近均30.94 | loosen_threshold |
| mm_early_block_liq_uniform | blockLiquidityCv <= 0.423 | 51/0.09/0.35/0.423 | [0.254, 0.269, 0.321, 0.362, 0.404, 0.411, 0.423] | 7 | th→0.417: rel1/近1/近均-33.93；th→0.4075: rel2/近2/近均-31.77；th→0.383: rel3/近3/近均-32.7 | keep |

## 否决 / backlog 留档

- **B-0635-1** [backlog] `remove_gate` mm_uniform_buy_amount：拆臂仅释出 3 条远窗（w2 淘淘 +132.56 / w4 我羊你啊 +50.88 / w2 M69Q −35.15；近窗 0）；类型全窗 ROI +0.50pt、远窗 w2 +5.00pt / w4 +1.38pt；共享臂（regular/late/rhythm） —— 近窗无释放、n=3、非 w0/w1 杠杆 → backlog
- **B-0635-2** [backlog] `remove_gate` mm_holder_stall：拆臂仅释出 3 条（w4 翔 +262.48 / w3 鬼脸小猫 −33.95 / w2 GOAT −47.01；近窗 0）；全窗类型 ROI +0.88pt 由 w4 单票驱动 —— 近窗无释放 + 远窗单票尾部 → backlog
- **B-0635-3** [backlog] `relax` mm_early_never_dipped_floor：阈值 59.83→65 释出 1 条 w1 海鈴 +3.20（类型 recent ROI −0.42pt / win +3.51pt） —— n=1 极小幅度 → backlog
- **B-0635-4** [rejected] `remove_gate` mm_notorious_holder：拆臂释出 4（w0 Mask +128.15；w4 金羊 −44.15 / PQSH −47.71 / −51.40）；近窗类型 ROI +6.16pt / w0 +10.05pt 但 w4 类型 −11.06pt 超护栏、全命中中位 −39.64%/胜率 23.44%、T407 用户裁定双条件 —— 单票近窗 + 远窗护栏失败 + 用户裁定 → rejected 留档
- **B-0635-5** [rejected] `relax` mm_early_high_ath：整体阈值 150→159 释出 7（近窗 3 条均值 −19.16%；类型 recent ROI −4.33pt；总体 +4.08pt 全来自 w4 SHEEP） —— 近窗退化 → rejected（豁免分支另见候选 A2-0635-3）
- **B-0635-6** [rejected] `relax` mm_first_big_buy_blocks：minCount 5→4 释出 8（近窗 1 −30.49；类型 recent ROI −2.19pt；远窗 −7.43/−7.99pt） —— 近期与远窗均负 → rejected
- **B-0635-7** [needs_evidence] `criterion_change` tradesPerSecSinceLaunch >= 1.5：later-priority 单子句 near-miss 20（late_pit 17 + HHR 3；近窗 6；被拦均 +11.94%） —— 全为 age≥120s 老票（since-launch 稀释）+ 需改触发腿 + 类型劫持 + normal 盲区 → 留档
- **B-0635-8** [backlog] `implicit_gate` stuffing_gate：early 15 拦 / 1 sole（w1 孤独小人 +14.11%）；全局 250 拦 / 6 sole；exactEqualBlockMaxWallets 不在 audit tf —— 共享 BP 代码门、字段缺失 → backlog
- **B-0635-9** [needs_evidence] `audit_gap` ：normal 未落库（writeNormalSignals=false）→ 触发判据放宽无法评估未分类宇宙 —— 须补全宇宙审计后再议

## 跨类型观察

- `mm_giant_buy_block`：FP148 G3 3→3.2 落地后：early 侧 blocked 26 / sole 0；全局 sole 4 全部在 mm_early_organic_momentum。early 侧无边际释放。
- `mm_early_low_exact_sell`：全局 sole 28 = mm_early_confirm 17 + high_momentum_cool_turnover 11；early 侧 17 条 mean −34.38%/胜率 5.88%（T337/T427 已判拦对）。
- `mm_fast_block_pull`：全局 sole 10 = market_maker_regular_pit 7 + mm_early_confirm 3（3 条全负）；regular 侧未在本轮审计范围。
- `mm_thin_main_blocks`：全局 sole 5 = early 2 + organic 2 + rhythm 1。
- `mm_holder_stall / mm_uniform_buy_amount / mm_dev_partial_sell`：全局 sole 全在其他类型（holder_stall early 3；uniform early 3；dev_partial_sell organic 4）。
- `mm_early_high_ath`：T336 三窗 A/B +0.3358B 落定的共享点：w4 SHEEP（0x668feba1…7777）为 T407 用户点名票，在 T400 期被 mm_notorious_holder 拦（circ 11.37/supply 3.81）；T407 双条件后本轮被 early_high_ath sole 拦（athVsFloorPct 156.83，age 6.0，ret300 +646）——即 A2-0635-3 豁免分支的主要受益票。
- `trigger_clauses`：later-priority 类型（mm_early_confirm 排位之后的 late_pit / high_hold_retail）单子句 near-miss 35 条：tradesPerSecSinceLaunch>=1.5 20 条、tradedBlkCount<=70 15 条；前者正倾向但属 late-pit 老票域，后者负 → 均不改触发腿。

## 台账否证核对

- T336（mm_early_high_ath 三窗 A/B +0.3358B 落定）+ T427（T424b 五窗不放宽不改线）+ A2-0237-3（age>=6 豁免 backlog） → mm_early_high_ath 整体阈值放宽否决 / 豁免分支重复：本轮新 anchor：整体 sole 12 mean +54.20% 几乎全来自 w4 SHEEP +646（剔除后 11 条 +0.4%，w1 sole 3 条均负 −19.16%）；阈值放宽 150→159 近窗 −4.33pt 否决；豁免 tokenAgeSec>=6 列候选 A2-0635-3（重复方向新 anchor 证据，n=4 tail-dependent）。
- T337（mm_early_low_exact_sell 三窗 A/B +0.1336B）+ T424b / T427 / GD-IP-6 已否证豁免 → mm_early_low_exact_sell 不放宽/不拆：本轮 sole 17 mean −34.38% 胜率 5.88%（近窗 3 全负）确认拦对；阈值 <20→<10 只释出 2 条远窗负 → keep。
- T407（mm_notorious_holder 用户裁定 circ≥10 ∧ supply≥5 双条件，按早买 SHEEP 校准） → mm_notorious_holder 不拆臂：拆臂近窗 +1 Mask +128.15 但 w4 类型 −11.06pt 超护栏、n=1、全命中中位 −39.64%/胜率 23.44% → keep（rejected 留档）。
- T402 续一/续二/续三/续四/续五/续六 + T427（early 判据与 post_peak_dry / first_big_buy_blocks / stale / launch_break） → early 触发判据与多臂不放松：12 触发子句全部 keep（tps 子句 needs_evidence）；post_peak_dry 放宽各档近期负；first_big_buy_blocks minCount 5→4 近期/远窗均负 → keep。
- T436（loop-20261221-0018Z G1：mm_early_post_peak_liq_high postPeakLiqPct>=56.8 落地，combo +4.02pt）+ T427 → mm_early_post_peak_liq_high 刚落地即提放宽：本轮全命中 band [56.8,58.5) n=9 mean +20.48%/近窗 +90.45% vs >=58.5 n=87 mean −16.14%/近窗 −41.89%；但 sole 仅 3（1 胜 2 负）、band 正向含 6 条共拦赢家（羴/GalaxyCoin）→ 列候选 A2-0635-1 并标 recently_landed_arm_conflict / thin_sample 交 skeptic 严审。
- T430（mm_early_real_holders_thin holdersExSybil<=9 落地）/ T437+PT289 G1（mm_early_block_liq_uniform 落地） → 新落地两臂不放宽：real_holders_thin sole 9 mean −28.69%（近窗 2 负）；block_liq_uniform sole 7 mean −4.22%（近窗 4 −6.05%）→ keep。
- P-20261221-early-relax-2（loop-20261221-0018Z pre_ab approve_for_ab 留 backlog 未 A/B）与 A2-0237-1（loop-20261221-0237Z 同动作） → mm_early_holders_crowded 24→31 重复提案：新 anchor 0635Z 释放集合与统计一致（5 条；w0 村长 −36.63 归入 w0、w1 ATC +33.96；mean +71.62%、hyp +0.7162B；近窗 +2 交易但 recent ROI −1.25pt/w0 类型 −3.68pt）→ 仍列候选 A2-0635-2 并标 recent_window_regression；价值=新 anchor 复核 + 提醒 backlog 待跑。
- T313 续二十三 / T368 / T384 / T438（卖侧与做市卖侧已否证方向） → 卖侧不改：本轮只审买侧门/判据，卖侧零提案。
- 结论：已否证方向（high_ath 整体阈值放宽 / low_exact_sell 放宽或拆 / notorious 拆臂 / post_peak_dry 放宽 / first_big_buy_blocks 放宽 / 触发判据放宽）均维持；3 个候选（2 relax + 1 exempt）均标注与历史条目关系与过拟合/薄样本风险，交由 skeptic pre_ab 与全局五窗 A/B 裁定。

## 备注
- 审计只读，未改代码/包/注册表/台账/DB，未做 git 写；本地分析脚本在 /tmp/pt_injury/（不入仓）。
- 口径版本：PT289 / FP148 / SPT7 / 主包 trading-standard-v1 v176 / commit 88d1673b（含 T437 G1 mm_early_block_liq_uniform + T438 卖侧）；audit 五窗 5694 条 BUY 信号（336 执行 / 5358 被拦），mm_early_confirm 869 条（84 执行 / 785 被拦）。
- 臂命中校准：从 audit tf 用现行注册表 30 臂判据复现，869/869 记录与 blockedGates 精确一致；与 findings/gate-injury-mm_early_confirm.json（31 臂：30 policy + stuffing）blocked/sole 交叉校验 0 不一致。
- verdict 枚举：keep / loosen_threshold / remove_gate / exempt_branch / needs_evidence；本轮 30 policy 臂中 26 keep、2 loosen_threshold（post_peak_liq_high / holders_crowded）、1 exempt_branch（high_ath）、另 mm_uniform_buy_amount 等 keep 附 backlog；stuffing_gate keep；触发 12 子句 11 keep + 1 needs_evidence。
- 候选均遵守门控简单原则（一次只针对一个原子臂/一个阈值/一个豁免分支）：A2-0635-1 / A2-0635-2 为单因子单阈值（atomic，1 条件）；A2-0635-3 为主条件 + 1 条豁免边界（evidence_gated，2 条件，assessGateSimplicity=ok/warn）；proposal-store assessGateSimplicity 与 validateProposalShape 自检全过。
- 静态 hyp300 口径：0.2 BNB × oc.ret300% = 信号反事实（fire→+300s 价格收益），不含 early_confirm 的 premise confirm(3s)/premiseExit 与卖腿动力学；仅作方向线索，最终须全局五窗引擎 A/B。
- 窗口/口径变化提醒：本 anchor w0=12-19 06:00~12-21 06:00Z（比 0237Z 锚点晚 4h）→ 个别信号换窗（如 ATC 由 w0→w1、SHEEP 在 w4）；所有数字均为本轮 0635Z 口径，不与上轮直接相加。
- 臂近窗释放数小、多候选集中且常由单条信号驱动：A2-0635-1 近窗 +1（ZSHEEP +30.94）、A2-0635-2 近窗 +2（村长 −36.63 + ATC +33.96）、A2-0635-3 近窗 +1（ZecPad +23.96）；w0 交易增量最大 +1（A2-0635-1 为 +30.94 正、A2-0635-2 为 −36.63 负）。
- 臂近窗释放数小、多候选集中 be single signal：A2-0635-1 近窗 +1、A2-0635-2 近窗 +2、A2-0635-3 近窗 +1；w0 交易增量最大 +1（A2-0635-1/A2-0635-2 各 +1 条，一正一负）。

## 经验记录（lessons）
- 新 anchor（0635Z vs 0237Z）下 sole 集合与逐窗归属显著重切：mm_early_high_ath sole 12 里 w4 SHEEP +646 成为唯一重尾、w1 3 条全负（近期均值 −19.16%）；mm_early_holders_crowded 近窗 sole 9 条中 w1 占 8 条且 7 条大负（−49.7~−58.6）。任何旧轮 sole 数字与逐窗结论必须在新 anchor 重跑，不能沿用。
- 「全命中带 vs sole 释放」必须同时报告：mm_early_post_peak_liq_high [56.8,58.5) 全命中 9 条 mean +20.48%/近窗 +90.45%，但其中 6 条被其它臂共拦（含 羴 w4 +201.6、GalaxyCoin w1 +150）；真正 sole 释放仅 3 条（1 胜 2 负）。只看 band 全命中会高估放宽收益；只看 sole 又会低估 band 机制证据。
- 均值被尾部驱动要同时报中位/胜率/剔尾：mm_notorious_holder 全命中 64 条 mean +19.72%/近窗 +50.37% 看似强误伤，但中位 −39.64%、胜率 23.44%、sole 仅 4（近窗 1 条 Mask +128.15 + w4 3 条全负）；拆臂反事实类型 w4 ROI −11.06pt 超护栏 → keep。
- mm_early_high_ath sole 均值 +54.20% 几乎全来自 SHEEP 单票（剔除后 +0.4%）→ 整臂不放宽；age>=6 豁免在全命中人群 n=219（近窗 83）近年均 −1.27%/整体 +1.79% 无普遍正支持，只在 sole 12 条恰好切开（边界 6 = SHEEP age 6.0，且漏掉赢家 善 age4.35）→ 只能作高过拟合风险候选/backlog 交 skeptic。
- 近窗优先原则的判定要逐窗披露：holders_crowded 24→31 近窗释放 +2 交易/胜率 +1.67pt 但 w0 类型 ROI −3.68pt（单条 村长 −36.63）/ recent ROI −1.25pt（远窗 w2 +7.04/w3 +2.90 全正）；按「近窗 ROI 不恶化」硬护栏它应标 recent_window_regression 并降级，不得用全窗 +2.05pt 或远窗强正掩盖 w0 拖累。
- 单臂拆/放宽的释放上限 = 该臂 sole（785 被拦里 630 多臂共拦）；「误伤嫌疑分」榜首（mm_double_giant_block 194 拦 mean +15.80%、mm_notorious_holder 64 拦 mean +19.72%）均几乎全共拦且中位深负 → 排序分只能作线索，不能直接当拆门候选。
- 触发判据 near-miss 只在 later-priority 类型出现（late_pit 27 + HHR 8），且以 tradesPerSecSinceLaunch>=1.5 的 20 条（全 age≥120s，since-launch 笔速被长龄稀释）为代表——放宽会把晚段慢速票劫持进 early_confirm 且须改触发腿 P29（两层同文），机制不成立；normal 未落库仍是触发层评估盲区。
- 刚落地臂要避免紧跟着提放宽：mm_early_post_peak_liq_high 12-21 才由 T436 G1 落地（校准称 56.8~67.4 为负平台），本轮 band [56.8,58.5) 全命中虽为正但 sole 仅 3 条/近窗 1 条 → 只能作为「薄样本 + 近期落地冲突」候选交 skeptic，不能自带权重。

