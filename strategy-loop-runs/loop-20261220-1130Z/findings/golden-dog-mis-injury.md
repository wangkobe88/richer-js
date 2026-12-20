# 金狗误伤分析（写详细版）— loop-20261220-1130Z

> 定义：金狗误伤 = B 桶金狗（maxChangePct≥500% 被拦）被因子门/保护臂拦截；同时列普通票被拦数量与中位最高涨幅作为误伤成本。金狗集合 = findings/golden-dog.json B 桶 69 只（w0/w1）；当前五窗审计 = 5,627 条 BUY 信号（182 audit.cjs PT282 基线）。

## 1. 逐臂误伤表（w0/w1 B 桶 69 只 + 五窗审计补充）

| 臂 | 家族 | 金狗被拦(信号/票) | 金狗 sole 票 | 普通票被拦 | 普通中位最高涨幅 | 全信号 sole | 五窗审计 any/sole 信号 | 五窗审计 golden any/sole 信号 | 既往结论 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| high_hold_60s_band | HHR 显式激活保护臂（门控挡住） | 99/48 | 13 | 182 | 240.46% | 79 | 1416/255 | 95/17 | keep |
| high_hold_peak_dry | HHR 显式激活保护臂（门控挡住） | 53/28 | 8 | 72 | 243.13% | 30 | 542/91 | 52/10 | exempt_candidate |
| high_hold_ma60_deep_fall | HHR 显式激活保护臂（门控挡住） | 37/23 | 2 | 70 | 319.52% | 4 | 465/17 | 36/2 | exempt_candidate |
| high_hold_mean180_premium | HHR 显式激活保护臂（门控挡住） | 33/22 | 0 | 85 | 218.03% | 8 | 494/42 | 32/0 | keep |
| high_hold_holder_shrink | HHR 显式激活保护臂（门控挡住） | 40/21 | 3 | 96 | 214.75% | 13 | 693/56 | 40/3 | needs_evidence |
| mm_pulse_leg | 做市系显式激活保护臂（门控挡住） | 24/18 | 1 | 120 | 147.8% | 25 | 604/67 | 20/2 | keep |
| mm_holder_recent4_weak | 做市系显式激活保护臂（门控挡住） | 24/18 | 0 | 166 | 161.02% | 30 | 904/79 | 23/0 | keep |
| mm_big_block_buy | 做市系显式激活保护臂（门控挡住） | 40/17 | 0 | 94 | 208.41% | 6 | 952/17 | 40/0 | keep |
| mm_fast_block_pull | 做市系显式激活保护臂（门控挡住） | 19/17 | 0 | 93 | 195.74% | 9 | 375/26 | 16/0 | keep |
| high_hold_thin_turnover | HHR 显式激活保护臂（门控挡住） | 20/15 | 2 | 36 | 233.74% | 11 | 161/19 | 20/3 | keep |
| mm_double_giant_block | 做市系显式激活保护臂（门控挡住） | 37/14 | 0 | 90 | 193.27% | 2 | 901/16 | 37/0 | keep |
| high_hold_gap90 | HHR 显式激活保护臂（门控挡住） | 35/13 | 2 | 51 | 196.15% | 12 | 483/51 | 35/3 | keep |
| high_hold_near_peak_high_cap | HHR 显式激活保护臂（门控挡住） | 20/13 | 2 | 43 | 272.94% | 2 | 253/13 | 18/1 | keep |
| mm_machine_net_buy_heavy | 做市系显式激活保护臂（门控挡住） | 27/13 | 1 | 79 | 213.82% | 16 | 702/66 | 26/1 | keep |
| mm_multi_wallet_bundle | 做市系显式激活保护臂（门控挡住） | 21/12 | 1 | 60 | 372.46% | 10 | 346/22 | 21/1 | keep |
| mm_burst_then_dry | 做市系显式激活保护臂（门控挡住） | 17/10 | 0 | 51 | 242.05% | 0 | 297/0 | 17/0 | keep |
| mm_notorious_holder | 做市系显式激活保护臂（门控挡住） | 18/9 | 0 | 36 | 213.61% | 4 | 332/21 | 16/0 | keep |
| mm_early_high_ath | 早买系共享保护臂（门控挡住） | 10/8 | 0 | 77 | 167.36% | 13 | 357/53 | 8/0 | keep |
| mm_early_low_exact_sell | 早买系共享保护臂（门控挡住） | 8/7 | 3 | 48 | 126.4% | 19 | 194/46 | 6/1 | keep |
| high_hold_thin_roundtrip | HHR 显式激活保护臂（门控挡住） | 12/7 | 0 | 27 | 140.3% | 9 | 113/20 | 12/0 | keep |
| mm_first_big_buy_blocks | 做市系显式激活保护臂（门控挡住） | 6/6 | 1 | 49 | 183.53% | 21 | 139/46 | 5/1 | keep |
| mm_heavy_sell_pressure | 做市系显式激活保护臂（门控挡住） | 9/6 | 0 | 45 | 395.18% | 0 | 164/1 | 9/0 | keep |
| mm_exact_roundtrip | 做市系显式激活保护臂（门控挡住） | 9/6 | 0 | 39 | 185.29% | 8 | 219/28 | 6/0 | keep |
| mm_holder_stall | 做市系显式激活保护臂（门控挡住） | 7/6 | 0 | 72 | 173.08% | 2 | 296/10 | 7/0 | keep |
| mm_dev_partial_sell | 做市系显式激活保护臂（门控挡住） | 8/5 | 1 | 28 | 174.89% | 5 | 157/8 | 8/1 | needs_evidence |

（其余臂见 findings/golden-dog-mis-injury.json）

## 2. 误伤修改提案与数据验证（182 当前五窗全信号审计）

| 提案 | 臂与修改 | 机制 | 放行 sole 信号 | sole hyp300 | 胜/大涨幅 | 放行金狗 | 逐窗 hyp300 | 数据结论 |
|---|---|---|---:|---:|---:|---|---|---|
| G1-giant-buy-block-3to5 | mm_giant_buy_block: >=3→>=5 | 单块买入额 >=3→5 BNB：保留极端巨块 >=5 拦截，释放 3~5 BNB 的「大人但非极端」金狗（Pampuh 3.09B、我在北京 4.99B），避免把高涨幅票的一笔大单当拉盘顶部 | 7 | 0.777 | 3/3 | Pampuh、我在北京 | w0:0.451 w1:0.688 w2:-0.271 w4:-0.09 | 静态正 |
| G2-peak-dry-8to6 | high_hold_peak_dry: <=8→<=6 | 峰后流动性比 <=8→6：只豁免 6~8% 的「量能尚未枯竭」区间（T403 桶 6–8 +0.43）；与已否决 GD-P-1（4–8 宽豁免 overall −1.12pt）不同，属更窄新切点；释放 w1 金狗 串子、 | 10 | 1.037 | 5/1 | 串子、福咩咩 | w1:-0.013 w2:0.988 w3:0.169 w4:-0.108 | 静态正 |
| G3-gap90-90to180 | high_hold_gap90: >90→>180 | 交易途中 90 秒空窗阈值 90→180 秒：只拦超长空窗/尚未恢复的票，释放 90~180 秒空窗（w1 金狗 未央央 132s） | 26 | 0.363 | 14/2 | 未央央 | w0:-0.075 w1:0.106 w2:0.326 w3:-0.016 w4:0.022 | 静态正 |
| G4-thin-turnover-minMcap-12to20 | high_hold_thin_turnover: mcap>=12→20 | 高市值低换手门的最低市值 12→20 BNB：高处空心风险主要在高市值；释放 12~20 BNB 的金狗（燃烧羊2027 14.85B、美善祥 12.3B） | 19 | 0.122 | 9/1 | 燃烧羊2027、美善祥 | w0:0.212 w1:0.081 w2:-0.034 w3:-0.046 w4:-0.091 | 静态正 |
| G5-near-peak-drawdown-20to10 | high_hold_near_peak_high_cap: drawdown<=20→10 | 高市值贴近峰顶的回撤带 <=20→<=10：只拦真正贴顶，释放距峰 10~20% 的回踩票（w1 笨笨 18.95%） | 9 | -0.224 | 3/1 | 笨笨 | w0:-0.006 w1:-0.068 w2:-0.121 w3:-0.02 w4:-0.009 | 静态负/观察 |
| G6-mean180-premium-12to15 | high_hold_mean180_premium: >12→>15 | 近180秒均价升水阈值 >12→>15：释放 12~15% 升水桶（T403 +0.40） | 15 | -0.012 | 4/1 | — | w0:-0.014 w1:-0.026 w2:-0.147 w3:0.012 w4:0.162 | 静态负/观察 |
| G7-long-gap-recovery-600to900 | high_hold_long_gap: recovery600→900 | 长断档恢复期豁免 600→900 秒：恢复交易 10~15 分钟也豁免 | 2 | -0.062 | 0/0 | — | w2:-0.062 | 静态负/观察 |
| G8-thin-turnover-ratio-3to2 | high_hold_thin_turnover: >3%→2% | 高市值低换手比例阈值 3%→2%：只拦换手 <2% 的极端空心 | 9 | -0.094 | 3/0 | — | w0:0.021 w1:0.009 w2:-0.001 w3:-0.056 w4:-0.067 | 静态负/观察 |

## 3. 误伤修改提案（下一轮 A/B 优先）

- **G-P-20261220-1** mm_giant_buy_block 单块买入额阈值 3→5 BNB（释放金狗 Pampuh/我在北京）
  - 机制：单块买入额 >=3 BNB=单块大买单拉盘顶部；但 3~5 BNB 的大单在强金狗早期换手中常见（金狗 Pampuh 3.09B、我在北京 4.99B 被拦），把阈值抬到 5 BNB 只拦真正极端巨块。
  - 数据验证：放行 sole 7 信号 / hyp300 0.777 B / 胜 3 / max600≥100% 3 / 放行金狗 Pampuh、我在北京 / 逐窗 {"w0":{"n":2,"hyp":0.451,"golden":1},"w1":{"n":2,"hyp":0.688,"golden":1},"w2":{"n":2,"hyp":-0.271,"golden":0},"w4":{"n":1,"hyp":-0.09,"golden":0}}
  - 状态：backlog_next_round_ab；理由：静态验证正（sole +0.777B，释放 2 只金狗），本轮 5 个 A/B 名额用于 pointType P1~P5；下一轮优先 A/B
- **G-P-20261220-2** high_hold_peak_dry 峰后流动性比阈值 8→6（只豁免 6~8 桶）
  - 机制：原 <=8 把 6~8% 的峰后流动性尚未完全枯竭也拦掉；收窄到 <=6 仅拦更枯竭的 0~6%，释放 6~8 桶（T403 +0.43；金狗 串子 7.38% / 福咩咩）。
  - 数据验证：放行 sole undefined 信号 / hyp300 undefined B / 胜 5 / max600≥100% undefined / 放行金狗 串子、福咩咩 / 逐窗 {"w1":{"n":2,"hyp":-0.013,"golden":2},"w2":{"n":3,"hyp":0.988,"golden":0},"w3":{"n":4,"hyp":0.169,"golden":0},"w4":{"n":1,"hyp":-0.108,"golden":0}}
  - 状态：backlog_next_round_ab；理由：静态正但样本小、w4 为负；与已否决 GD-P-1(4,8] 宽豁免不同，需下轮 A/B 验证
- **G-P-20261220-3** high_hold_gap90 空窗阈值 90→180 秒
  - 机制：90 秒空窗后仍有大量 90~180s 空窗被拦；把阈值提高到 180s 减少对恢复较快票的误伤（金狗 未央央 132s）。
  - 数据验证：放行 sole undefined 信号 / hyp300 undefined B / 胜 14 / max600≥100% undefined / 放行金狗 未央央 / 逐窗 {"w0":{"n":2,"hyp":-0.075,"golden":0},"w1":{"n":4,"hyp":0.106,"golden":1},"w2":{"n":13,"hyp":0.326,"golden":0},"w3":{"n":2,"hyp":-0.016,"golden":0},"w4":{"n":5,"hyp":0.022,"golden":0}}
  - 状态：backlog_next_round_ab；理由：静态正（+0.363B）但 w0/w3 为负、only 1 金狗；次优候选

## 4. 数据验证为负的修改（不推荐/关闭）

- G5-near-peak-drawdown-20to10（high_hold_near_peak_high_cap）：放行 sole 9 条，hyp300 -0.224B，金狗 笨笨 → 静态负/接近零，不推荐
- G6-mean180-premium-12to15（high_hold_mean180_premium）：放行 sole 15 条，hyp300 -0.012B，金狗 — → 静态负/接近零，不推荐
- G7-long-gap-recovery-600to900（high_hold_long_gap）：放行 sole 2 条，hyp300 -0.062B，金狗 — → 静态负/接近零，不推荐
- G8-thin-turnover-ratio-3to2（high_hold_thin_turnover）：放行 sole 9 条，hyp300 -0.094B，金狗 — → 静态负/接近零，不推荐

## 5. 历史已关闭的误伤方向（不再重提，除非新机制证据）
- high_hold_peak_dry (4,8] 宽豁免（GD-P-1 五窗 A/B 否决 overall −1.12pt/ADDED 34 只 −1.95%）；本轮 G2 是新的 (6,8] 窄切点，不同。
- high_hold_ma60_deep_fall (-20,-15] 豁免（GD-P-2 五窗 A/B 否决，w0 严格持平/ADDED ex-top2 −15.97%）。
- high_hold_60s_band 上沿 15→25（GD-IP-5 补证否决）；mm_early_low_exact_sell 整臂放宽（GD-IP-6 维持 keep）；high_hold_holder_shrink / mm_dev_partial_sell（GD-IP-3/4 keep）。
