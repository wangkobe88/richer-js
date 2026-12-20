# 卖侧分析 — loop-20261220-1355Z

生成时间：2026-12-20T14:20:13.564252Z　|　基线：PT284 / FP142 / SPT6 / 主包 v175（HEAD e1b9d2bc）　|　工作树：`/home/ubuntu/richer-js-loop-1355`（只读）

## 1. 摘要

五窗基线 PT284/FP142（w0 b79cff33 / w1 f7760dd4 / w2 a0e94096 / w3 158bebaf / w4 434f6cae；469 回合 204 胜 43.50% / +22.763184B / ROI 24.27%，与 baseline-run.json 逐项对账一致）。卖侧：卖飞 103（强卖飞 46，终末尖刺 23 单列，sustained 84；近期 40/36/6）、卖错 29（近期 11）、回吐 46（近期 16）、无卖后 tick 34（近期 7）、回补 0（469 token 无一多回合）。反证：整体 exit+600s 末价 holdEnd = +1.363B 但近期 −2.259B（w0 −1.629 / w1 −0.630），且 profitLockExit 剔除终末尖刺后 holdEnd −6.532B（近期 −1.885B）——近期卖出方向整体正确，卖飞尾部主要是不可卖的终末尖刺与单块崩盘。弱类型：mm_early_confirm 近期 51 回合 23.53% / ROI −4.96% / holdEnd −2.371B，亏损中位持有 18.65s、首触 −10% 后中位 4s 离场（卖得不晚，noBuyExit 13/51 在 5–8s 全亏但 holdEnd −0.604B 证卖对）；market_maker_late_pit 近期仅 7 回合（−0.070B，holdEnd −0.273B，样本薄，卖出方向对）；high_hold_retail 近期 28 回合 50% / ROI +4.74% / holdEnd −0.755B，但亏损中位持有 178.7s、首触 −10% 在 86.6s、再拖 79.5s 离场、曾破 −10% 的 10/10 全部卖在 −10% 以下——唯一有明确卖侧「卖晚」共性的是 HHR 慢跌。卖出门层：blocked 1565/2125；clean single-gate famous_hold 近期 +0.605B 但全窗 −5.671B（老窗右尾由尖刺/止盈承担，T269 已否证），仅 bundlePumpExit single-gate famous-only 6/6 后续卖价更低（全窗 +0.4996B，近期 3 回合 +0.1569B）→ SELL-1；smart_hold clean 近期 +0.388B 全窗 −1.088B 不普放宽；strong_downtrend_hold clean 626 事件/333 回合中位 −7.80% 但加权 Δ 全窗 −11.97B（保护右尾）且 T313 续二十三已否证止损腿免强下跌门，不重提。候选：SELL-1 bundlePumpExit famous_hold 单门豁免（同上一轮 P-20261220-6，复核方向一致）；SELL-2 high_hold_retail 新增 −12% 首次触达硬止损（近期 10 触发 10 saved 0 hurt +0.2034B，全窗 +0.2012B（w0/w1/w2 正、w3 −0.001 持平、w4 −0.246B 误伤 2 赢家反证已披露））；SELL-3 mm_early_organic_momentum 新增 −10% 硬止损（激进备选，全窗 +1.196B/5/5 窗，近期 +0.506B，右尾误伤 11 赢家 −0.946B，非弱类型/非做市清单，建议低优先级）。全部必须引擎五窗 A/B。另记录 analyze-sell.cjs 4 处缺陷已用 182 只读补丁副本修正，且重建结果与基线逐项对账一致（469/204/43.50%/+22.763184B/ROI 24.27%，trades 1029 行，ticks 237,218 行 price_usd 零缺失）。

### 数据质量与 4 处缺陷复核对账

- 重建 469 回合 / 204 胜 / 43.50% / +22.763184B / 成本 93.8B / ROI 24.27% —— 与 `baseline-run.json`（469 / 204 / 43.50% / +22.76319B / 93.8B / 24.27%）逐项一致；trades 1029 行（成功 1029，success/trade_status 不一致 0），BUY executed 469（未匹配 0），SELL 2125，ticks 237,218 行（469 tokens，price_usd 缺失 0，无遗漏 token）。
- 4 处 main 脚本缺陷（本机 `plugins/strategy-loop/scripts/analyze-sell.cjs`）均已用 182 只读补丁副本修正，未改仓库：① allRounds 漏 hasSells（原版会全跳过，空输出）；② tradeTs 原优先 executed_at（跑批墙钟）导致回测时间序错，改优先 created_at；③ 虚拟 trade.unit_price / signal.price 是 USD/token 而 tick.price_bnb 是 BNB/token（~446×），改统一用 `wss_price_ticks.price_usd`（237,218/237,218 非空）；④ 50-token `.in()` 超时 + classifyRound 未回传价格，改逐 token 并发=6 keyset 分页（~11s 全成功）并保留 entryPrice/avgSellPrice。
- **未受缺陷影响的结论**：回合重建、盈亏/胜率/ROI、逐窗/分类型/分腿汇总、弱类型判定、holdEnd 方向、被拦事件计数（与基线精确对账 + 零缺失）。**置信度须标注的结论**：卖飞/峰值族（中，依赖 price_usd 路径，但 0 缺失且终末尖刺单列）、卖门反事实（中，代理按全仓被拦价成交，未模拟部分卖/门顺序）、首次触达静态反事实（中低，未模拟确认窗/优先级/同块多 tick 时序，且薄样本）。

## 2. 五窗卖侧总览

| 窗口 | 回合 | 胜率 | PnL | ROI | 卖飞(强/持续) | 终末尖刺 | 卖错 | 回吐 | 无卖后tick | holdEnd600 |
|---|---|---|---|---|---|---|---|---|---|---|
| w0 | 80 | 35.00% | +0.664B | 4.15% | 21（7/20） | 2 | 7 | 8 | 3 | -1.629B |
| w1 | 76 | 44.74% | +3.161B | 20.80% | 19（7/16） | 4 | 4 | 8 | 4 | -0.630B |
| w2 | 121 | 46.28% | +7.114B | 29.40% | 20（9/14） | 8 | 4 | 9 | 11 | -1.316B |
| w3 | 107 | 42.99% | +4.227B | 19.75% | 24（14/19） | 5 | 8 | 12 | 6 | +2.563B |
| w4 | 85 | 47.06% | +7.597B | 44.69% | 19（9/15） | 4 | 6 | 9 | 10 | +2.375B |
| **合计** | 469 | 43.50% | +22.763B | 24.27% | 103（46/84） | 23 | 29 | 46 | 34 | +1.363B |
| **近期 w0+w1** | 156 | 39.74% | +3.826B | 12.26% | 40（14/36） | 6 | 11 | 16 | 7 | -2.259B |

> 反证：近期 holdEnd −2.259B（w0 −1.629 / w1 −0.630）= 持有到 exit+600s 末价整体更差，**近期卖出方向总体正确**；全窗 +1.363B 由旧窗右尾（w3 +2.563 / w4 +2.375）拉动。无卖后 tick 34 回合不参与卖飞；回补 0（469 回合=469 distinct token）。

### 分 pointType（全部 / 近期）

| 类型 | 全部 n/WR/ROI/PnL | 近期 n/WR/ROI/PnL | 近期 sellFly/终末/卖错/回吐 | 近期 holdEnd600 | 全部 holdEnd600 |
|---|---|---|---|---|---|
| mm_early_confirm | 157 / 32.48% / 16.78% / +5.270B | 51 / 23.53% / -4.96% / -0.506B | 10/1/6/6 | -2.371B | +0.809B |
| mm_early_organic_momentum | 117 / 45.30% / 23.60% / +5.523B | 53 / 49.06% / 32.77% / +3.473B | 17/3/4/6 | +0.952B | +2.319B |
| high_hold_retail | 102 / 52.94% / 24.72% / +5.042B | 28 / 50.00% / 4.74% / +0.265B | 4/0/0/0 | -0.755B | -1.553B |
| high_momentum_cool_turnover | 34 / 52.94% / 29.85% / +2.030B | 7 / 57.14% / 21.60% / +0.302B | 3/2/0/2 | +0.498B | +1.168B |
| market_maker_late_pit | 26 / 50.00% / 38.72% / +2.013B | 7 / 14.29% / -5.00% / -0.070B | 3/0/1/2 | -0.273B | -1.358B |
| market_maker_regular_pit | 26 / 46.15% / 46.48% / +2.417B | 7 / 57.14% / 24.47% / +0.343B | 2/0/0/0 | -0.409B | -0.550B |
| market_maker_rhythm_pit | 7 / 42.86% / 33.46% / +0.468B | 3 / 33.33% / 2.94% / +0.018B | 1/0/0/0 | +0.100B | +0.528B |

### 按卖腿（归一化 strategyId，近期 / 全部）

| 卖腿 | 全部 n | 全部 WR/ROI/PnL | 全部 holdEnd | 近期 n | 近期 WR/ROI/PnL | 近期 sellFly/终末/卖错/回吐 | 近期 holdEnd |
|---|---|---|---|---|---|---|---|
| `sell_17_0` | 154 | 53.25%/24.81%/+7.641B | +3.600B | 49 | 46.94%/12.93%/+1.268B | 19/4/5/14 | +0.454B |
| `sell_2_1` | 85 | 27.06%/-7.86%/-1.336B | -0.375B | 27 | 18.52%/-10.82%/-0.584B | 8/0/1/1 | -0.016B |
| `sell_0_0` | 50 | 52.00%/12.04%/+1.204B | -0.668B | 24 | 58.33%/7.97%/+0.383B | 2/1/0/0 | -0.635B |
| `noBuyExit` | 30 | 6.67%/-9.82%/-0.589B | -0.847B | 14 | 0.00%/-9.89%/-0.277B | 4/0/3/0 | -0.504B |
| `sell_15_2` | 16 | 93.75%/39.27%/+1.257B | -1.646B | 7 | 100.00%/48.10%/+0.673B | 0/0/0/0 | -0.856B |
| `graduationSell` | 33 | 100.00%/233.28%/+15.397B | +0.000B | 7 | 100.00%/165.04%/+2.311B | 0/0/0/0 | +0.000B |
| `sell_1_1` | 25 | 32.00%/-6.22%/-0.311B | +0.515B | 7 | 28.57%/-9.41%/-0.132B | 4/0/1/1 | -0.307B |
| `sell_16_1` | 32 | 0.00%/-15.01%/-0.960B | -0.027B | 5 | 0.00%/-12.25%/-0.122B | 0/0/0/0 | -0.244B |
| `sell_3_1` | 12 | 8.33%/-26.81%/-0.643B | +0.173B | 4 | 0.00%/-26.46%/-0.212B | 1/0/0/0 | +0.063B |
| `sell_8_1` | 10 | 50.00%/-3.21%/-0.064B | +0.297B | 3 | 66.67%/13.88%/+0.083B | 0/0/0/0 | -0.190B |
| `sell_4_2` | 5 | 0.00%/-34.17%/-0.342B | +0.064B | 3 | 0.00%/-35.18%/-0.211B | 2/0/1/0 | +0.124B |
| `slamNoCoverExit` | 9 | 44.44%/-4.68%/-0.084B | -0.700B | 3 | 0.00%/-17.19%/-0.103B | 0/0/0/0 | -0.081B |
| `sell_7_7` | 3 | 100.00%/175.89%/+1.055B | -0.011B | 2 | 100.00%/200.31%/+0.801B | 0/1/0/0 | -0.032B |
| `firstBlockExit` | 3 | 0.00%/-18.41%/-0.110B | -0.108B | 1 | 0.00%/-25.83%/-0.052B | 0/0/0/0 | -0.034B |

## 3. 弱类型卖侧拆解（近期优先）

### mm_early_confirm

- 全部：157 回合 胜率 32.48% / ROI 16.78% / PnL +5.270B；sellFly 35（终末尖刺 8）/ 卖错 13 / 回吐 16；holdEnd(剔终末尖刺) -6.570B
- 近期 w0+w1：51 回合 胜率 23.53% / ROI -4.96% / PnL -0.506B；sellFly 10（终末尖刺 1，sustained 10）/ 卖错 6 / 回吐 6；holdEnd(剔终末尖刺) -2.338B，中位持有 28.1s
- 近期亏损回合 39 个：PnL -1.417B；中位持有 18.6s，中位最终 ROI -13.47%，中位持有期最低 ROI -17.09%；首次跌破 −10% 中位 14.9s，首触 −10% 到离场中位延迟 4.0s；亏损中 66.67% 曾破 −10%，其中 24/39 最终卖在 −10% 以下
- 近期离场卖腿：
  - `sell_17_0` n=16 胜率 43.75% ROI 0.07% PnL +0.002B holdEnd -0.553B 中位持有 53.8s
  - `noBuyExit` n=13 胜率 0.00% ROI -10.44% PnL -0.271B holdEnd -0.604B 中位持有 5.7s
  - `sell_1_1` n=5 胜率 20.00% ROI -9.60% PnL -0.096B holdEnd -0.188B 中位持有 82.9s
  - `sell_2_1` n=4 胜率 0.00% ROI -24.05% PnL -0.192B holdEnd -0.135B 中位持有 34.4s
  - `sell_16_1` n=4 胜率 0.00% ROI -12.11% PnL -0.097B holdEnd -0.192B 中位持有 22.1s
  - `sell_15_2` n=4 胜率 100.00% ROI 34.55% PnL +0.276B holdEnd -0.575B 中位持有 55.5s
  - `sell_0_0` n=3 胜率 0.00% ROI -5.38% PnL -0.032B holdEnd -0.044B 中位持有 85.5s
  - `slamNoCoverExit` n=2 胜率 0.00% ROI -23.82% PnL -0.095B holdEnd -0.079B 中位持有 7.6s

### market_maker_late_pit

- 全部：26 回合 胜率 50.00% / ROI 38.72% / PnL +2.013B；sellFly 5（终末尖刺 0）/ 卖错 2 / 回吐 3；holdEnd(剔终末尖刺) -1.358B
- 近期 w0+w1：7 回合 胜率 14.29% / ROI -5.00% / PnL -0.070B；sellFly 3（终末尖刺 0，sustained 3）/ 卖错 1 / 回吐 2；holdEnd(剔终末尖刺) -0.273B，中位持有 36.2s
- 近期亏损回合 6 个：PnL -0.249B；中位持有 35.7s，中位最终 ROI -21.96%，中位持有期最低 ROI -22.97%；首次跌破 −10% 中位 11.7s，首触 −10% 到离场中位延迟 21.0s；亏损中 66.67% 曾破 −10%，其中 4/6 最终卖在 −10% 以下
- 近期离场卖腿：
  - `sell_17_0` n=4 胜率 25.00% ROI 5.31% PnL +0.042B holdEnd -0.301B 中位持有 118.2s
  - `noBuyExit` n=1 胜率 0.00% ROI -2.84% PnL -0.006B holdEnd +0.100B 中位持有 5.3s
  - `sell_2_1` n=1 胜率 0.00% ROI -32.42% PnL -0.065B holdEnd -0.062B 中位持有 35.2s
  - `sell_1_1` n=1 胜率 0.00% ROI -21.02% PnL -0.042B holdEnd -0.010B 中位持有 36.2s

### high_hold_retail

- 全部：102 回合 胜率 52.94% / ROI 24.72% / PnL +5.042B；sellFly 14（终末尖刺 0）/ 卖错 4 / 回吐 6；holdEnd(剔终末尖刺) -1.553B
- 近期 w0+w1：28 回合 胜率 50.00% / ROI 4.74% / PnL +0.265B；sellFly 4（终末尖刺 0，sustained 4）/ 卖错 0 / 回吐 0；holdEnd(剔终末尖刺) -0.755B，中位持有 178.7s
- 近期亏损回合 14 个：PnL -0.473B；中位持有 178.7s，中位最终 ROI -14.73%，中位持有期最低 ROI -15.76%；首次跌破 −10% 中位 86.5s，首触 −10% 到离场中位延迟 79.5s；亏损中 71.43% 曾破 −10%，其中 10/14 最终卖在 −10% 以下
- 近期离场卖腿：
  - `sell_0_0` n=15 胜率 66.67% ROI 7.16% PnL +0.215B holdEnd -0.490B 中位持有 226.7s
  - `sell_2_1` n=9 胜率 22.22% ROI -5.94% PnL -0.107B holdEnd +0.094B 中位持有 178.2s
  - `sell_3_1` n=2 胜率 0.00% ROI -15.89% PnL -0.064B holdEnd -0.011B 中位持有 133.2s
  - `sell_15_2` n=1 胜率 100.00% ROI 51.52% PnL +0.103B holdEnd -0.159B 中位持有 89.0s
  - `sell_8_1` n=1 胜率 100.00% ROI 58.92% PnL +0.118B holdEnd -0.189B 中位持有 159.3s

**弱类型结论（是否卖晚 / 是否卖飞）：**
- **mm_early_confirm**：近期亏损并非「卖晚」——亏损回合中位持有 18.65s、首触 −10% 后中位 4s 就离场，且 holdEnd −2.371B（剔终末尖刺后更差）证明继续持有更糟；近期亏损主要在 5–8s 的 `noBuyExit`（13 回合全亏，−0.271B，holdEnd −0.604B 证早走对）、`sell_16_1`/`sell_1_1`/`sell_2_1` 等保护腿。卖飞 10 例、卖错 6 例、回吐 6 例（近期）；profitLock 近期 16 回合 ROI 合计 +0.1%，holdEnd −0.553B。结论：**卖侧不是早期 weak 的主因（买层问题）；不改做市清单类型卖出体系。**
- **market_maker_late_pit**：近期仅 7 回合（1 胜 6 负，−0.070B），4 个由 profitLock 微正（+0.042B），3 个亏损 −2.8%/−21.0%/−32.4%；holdEnd −0.273B（卖出方向对）。全窗 26 回合 50% / ROI 38.72% 仍强，近期弱更像选票样本问题（n=7 薄）。**无卖侧候选。**
- **high_hold_retail**：唯一有明确「慢跌卖晚」共性的弱类型——近期 14 个亏损回合中位持有 178.7s，首触 −10% 在 86.6s，之后再拖 79.5s 离场，10/10 都卖在 −10% 以下（中位最终 ROI −14.7%）；近期离场 15 次断流止损(sell_0_0) ROI +7.16%，9 次下跌止损A(sell_2_1) ROI −5.94%，2 次 B −15.9%。整体 holdEnd −1.553B / 近期 −0.755B 说明卖比持有好，但入场后阴跌段的止损确认太慢；→ **SELL-2 候选**。

## 4. 卖出门层拦截（blocked SELL 信号）

- SELL 信号 2125 条：executed 560、blocked 1565；reason 前缀：🛡 因子卖出过滤拦截（strong_downtrend_hol 626；🛡 因子卖出过滤拦截（weak_zhuang） 613；🛡 因子卖出过滤拦截（smart_hold） 96；🛡 因子卖出过滤拦截（famous_hold） 230

| 门（clean single filter gate，无 pass 门） | 事件(近期) | 回合(近期) | 平均 exitVsBlock 全/近 | 中位 exitVsBlock 全/近 | 全窗首回合Δ | 近期首回合Δ | 逐窗Δ (w0/w1/w2/w3/w4) |
|---|---|---|---|---|---|---|---|
| famous_hold | 114(40) | 80(28) | 16.41% / -4.84% | -5.42% / -14.37% | -5.671B | +0.605B | +0.456B / +0.149B / -1.798B / -0.548B / -3.930B |
| smart_hold | 96(19) | 62(15) | 5.03% / -0.59% | -6.75% / -16.22% | -1.088B | +0.388B | +0.130B / +0.258B / -1.323B / -0.293B / +0.140B |
| strong_downtrend_hold | 626(184) | 333(98) | 8.83% / 1.29% | -7.80% / -8.75% | -11.971B | +0.128B | +1.004B / -0.876B / -3.755B / -4.500B / -3.843B |
| weak_zhuang（pass-only） | 305(109) | 175(61) | 14.00% / 6.65% | 0.00% / 0.00% | -10.128B | -0.722B | +0.876B / -1.598B / -2.626B / -2.300B / -4.479B |

- **bundlePumpExit（sell_15_2）famous-only clean**：6 事件/6 回合（w0 2、w1 1、w2 2、w4 1），6/6 后续卖价更低，反事实全窗 +0.4996B / 近期 +0.1569B → SELL-1（见候选）。
- **strong_downtrend_hold clean**：626 事件 / 333 回合（亏损仓 profitPercent<0 子集 303 事件/176 回合，平均 exitVsBlock +6.08%、中位 −7.61%）。全窗首回合 Δ −11.97B（保护右尾），近期 w0 +1.00B / w1 −0.876B；亏损仓子集全窗 −3.31B（w0 +0.10 / w1 +0.11 / w2 +0.33 / w3 −2.02 / w4 −1.82B）。T313 续二十三已否证「止损腿不受强下跌趋势门拦」，不重提。
- **famous_hold clean 分腿**：只有 bundlePumpExit 跨窗同向（6/6 正）；尖刺上涨 54 回合全窗 −4.857B（T269 已否证）、收益100%止盈 18 回合全窗 −1.137B（T269 已否证）、profitLock 19 事件全窗 −0.181B、状态检测腿多数同时被 weak_zhuang pass 门拦截。近期 clean famous Δ +0.605B 但全窗 −5.671B（w4 −3.930B），不可普放宽。
- **smart_hold clean**：近期 +0.388B 但全窗 −1.088B（w2 −1.323B），bundlePumpExit smart-only 10 回合 +0.395B 但 w1 −0.034/w2 −0.094；不提案。

## 5. 已评估但不提案的方向（反证）

| 方向 | 结论 | 关键数据/理由 |
|---|---|---|
| profitLockExit 放宽/确认窗延长/低档回撤线收紧 | 不提案 | 全窗 154 回合 PnL 7.641B、sellFly 47（其中 terminalSpike 16 单列）、holdEnd 表面 +3.600B；但剔除终末尖刺/无卖后 tick 后 holdEnd = −6.532B（全窗 138 回合）/ −1.885B（近期 45 回合），说明 profitLock 卖对了、卖飞尾部绝大多数是不可卖的终末尖刺。近期 w0 3 例 peak→exit 仅 3–6s 的单块崩盘（中国羊/小吴/我们都是好羊的）与确认窗无关；T360 刚按用户裁定调过分档/确认窗；不提案。 |
| famous_hold / smart_hold 普放宽或整门豁免 | 不提案（保留 SELL-1 单腿 famous-only） | clean single-gate famous_hold：114 事件/80 回合，近期 Δ +0.6047B（w0 +0.4555 / w1 +0.1492）但全窗 −5.6710B（w2 −1.7978 / w3 −0.5480 / w4 −3.9299）；按腿拆：尖刺上涨（T269 已否证）、收益100%止盈（T269 已否证）承担老窗右尾，状态检测腿通常同时被 weak_zhuang pass 门拦截。只有 bundlePumpExit 单腿 6/6 全正、全窗/近期同向（SELL-1）。clean smart_hold：近期 +0.3877B 但全窗 −1.0881B（w2 −1.3226）；不普放宽。 |
| strong_downtrend_hold 豁免/软化（止损腿不受强下跌门拦） | 不提案（台账已否证） | clean single-gate 626 事件/333 回合：中位 exitVsBlock −7.80%（67.1% 事件后续离场价低于被拦价），但均值 +8.83%、加权首回合反事实 Δ 全窗 −11.97B（w2 −3.76 / w3 −4.50 / w4 −3.84B 保护右尾），近期 w0 +1.00B / w1 −0.876B 互相抵销；亏损仓（profitPercent<0）子集 303 事件/176 回合 Δ 全窗 −3.31B（w0 +0.10 / w1 +0.11 / w2 +0.33 / w3 −2.02 / w4 −1.82B）。T313 续二十三已引擎/静态否证「止损腿不受强下跌趋势门拦」（卖飞毕业级赢家），不重提。 |
| 时间退出 / 持仓检查点（T 秒仍亏则离场） | 不提案 | 无条件时间退出全窗 T=20..300s Δ 全部为负（−10.69B ~ −1.28B），近期仅 T=45–120 局部为正但 w2–w4 深度为负；条件检查点（T 秒 ROI≤thr 才离场）各组合大多为负或近零，HHR T=120·−10 近期 +0.0827B 但全窗 −0.2309B。无跨窗稳定性。 |
| 全类型统一首次触达硬止损（−10%/−12%/−15%） | 不提案（缩窄为 SELL-2/SELL-3） | 全类型 −10% 首触达：近期 +1.2895B 但全窗仅 +0.2095B（w3 −0.9314 / w4 −0.5103B）；−12% 全窗 +0.4642B（w3 −0.7508 / w4 −0.1050）；−15% 全窗 −0.1938B。且做市清单类型（mm_early_confirm / late_pit / regular / rhythm 等）属 T313 续二十三已否证「做市币 60s 快止损/做市仓位卖出体系不动」范围。只对非做市弱类型 HHR 产出 SELL-2，对最强类型 organic 产出高风险备选 SELL-3，均需 A/B。 |
| weak_zhuang 检测通过门放宽/去掉 | 不提案 | pass-only clean：305 事件/175 回合，avg exitVsBlock +14.00%、全窗首回合 Δ −10.13B（仅 w0 +0.876B，w1 −1.598 / w2 −2.626 / w3 −2.300 / w4 −4.479B），阻挡检测腿（检测=卖出，未检出/变热=持有）整体正确；近期 w0/w1 混合且全窗保护右尾明显，不动。 |
| 做市清单类型（mm_early_confirm / market_maker_late_pit 等）快止损 / 更早离场 | 不提案（台账已否证三项约束） | mm_early_confirm 近期 51 回合 23.53%/ROI −4.96%/pnl −0.506B，但 holdEnd(exit+600s 末价) −2.371B（卖对了），亏损回合中位持有 18.65s、首次 −10% 后中位 4s 即离场——不是卖晚；近期亏损集中在 5–8s noBuyExit(13 回合全亏, −0.271B)/sell_16_1/sell_1_1，早离场均已成立。late_pit 近期仅 7 回合 −0.070B，holdEnd −0.273B，6 亏 1 盈（sell_17_0 4 回合微正）；样本薄且卖出方向正确。二者均为 market-maker-types.js 做市清单类型，T313 续二十三已否证做市币 60s·−15% 快止损与做市仓位卖侧改动；弱类型问题主要在买入层/选票，不在卖侧。 |
| 捆绑拉盘腿不做做市币仓位 / 落袋腿不受在场门拦 | 不提案（台账已否证，不重提） | T313 续二十三引擎对拍否证 nomm（14 张中 12 张变差）；T269 用户裁定 spikeExempt「都不开」，T313 续二十三静态再次证落袋腿被在场门拦是保护毕业级赢家。本轮数据同样不支持：尖刺上涨/收益100 的 famous/smart clean 单门虽近期为正但全窗巨负（w4 famous −3.93B 等）。 |
| profitLock 低市值档收紧（当前 marketCap<10 回撤 −45% 等） | 不提案 | T360 落定续四/六刚由用户裁定并落定五档（含当前市值基准与确认窗）；本轮数据无跨窗支持（profitLock 剔除终末尖刺后 holdEnd 负=卖出正确；慢回吐例如 nobodyinc 系被 famous/smart 门拦 + 档位切换的复合结果，单改 profitLock 不解决且与 T360 裁定冲突）。 |

## 6. 候选（全部必须引擎五窗 A/B）

### SELL-1 — bundlePumpExit 捆绑拉盘作弊离场腿对 famous_hold 单独豁免

- **目标类型**：all　**类型**：policy_change　**延续**：同 loop-20261220-1130Z P-20261220-6（当时 9 回合 +0.8115B / recent 5 +0.2678B）；本轮 PT284/FP142 基线复核 6 回合 +0.4996B / recent 3 +0.1569B，方向一致
- **机制**：bundlePumpExit（sell_15_2，优先级 2，bypassDebounce，全清）是作弊离场腿：入场后出现两簇近邻捆绑拉盘（同块≥5钱包买入、簇合计≥0.2B、间距≤30s）且最新 tick 是卖出、冷票（actTotalBnb15s<1.9B）、市值<27 时立即全清。它当前仍走卖出门层，会被 famous_hold 的在场臂拦住（180s 内 famous 大买且 60s 卖出<0.4B，或 famous 仍持仓且 180s 内有新入场）：即便 famous 近 60s 已大额卖出，也把已见出货的捆绑离场信号压到后面更低的 profitLockExit / 下跌止损A / 做市形态破位离场。机制上作弊离场属于「盘面已证伪该仓位」的硬离场，不应被在场保护门拖延（先例：T390 对做市形态破位/破位下跌腿的 famous_hold-only 豁免；T360 对 profitLockExit 的分档豁免）。
- **改法**：`bundle_pump_famous_exempt`；`src/trading-engine/core/sell-gate-layer.js`；`test/_test_sell_gate_layer.cjs`
  - 说明：sell-gate-layer 对 bundlePumpExit 签名并入 famousExempt（豁免码 bundle_pump）；只豁免 famous_hold 一门，smart_hold / machine_hold / recovery_hold / weak_zhuang / strong_downtrend_hold / stall_quiet_hold / activity_hold 一行不改；零策略包改动、零新 FA 键、PT/FP/SPT 不变。补单测：bundlePumpExit 签名 ∧ famous 证据 → famous_hold hit=false/blocked=false；∧ smart 证据 → smart_hold 仍 blocked=true；非 bundlePump 腿逐位不变；签名缺一子句不匹配。
  - 备注：单变量=只 famous_hold 豁免；不做 famous+smart 双门豁免（smart-only 10 回合 +0.3948B 但 2 负 w1 -0.0343/w2 -0.0942；both 未在本次单列但上轮含毕业大赢家反例）。若 A/B 过宽，可收窄到「famous 近60s 卖出≥0.4B 的释放子形态」。
- **静态证据**（仅线索；五窗基线 PT284/FP142/SPT6/主包 v175（w0 b79cff33 / w1 f7760dd4 / w2 a0e94096 / w3 158bebaf / w4 434f6cae）。trades FIFO 重建；被拦信号=executed=false ∧ blockedFilterGates==["famous_hold"] ∧ blockedPassGates 空（clean single gate）；被拦价=信号 metadata.price（USD/token，与 trade unit_price 同域）；实际离场价=回合成交加权均价；反事实 delta = 实际 received × (被拦价/离场均价 − 1)（按被拦信号价即时全清）。）
  - 改变范围：{"overallRounds": 6, "recentRounds": 3, "positiveRounds": 6, "negativeRounds": 0, "byWindowRounds": {"w0": 2, "w1": 1, "w2": 2, "w3": 0, "w4": 1}}
  - 全窗：Δ +0.500B；近期：Δ +0.157B
  - 逐窗：
    - w0: Δ +0.104B（rounds 2 / positive 2 / negative 0）
    - w1: Δ +0.053B（rounds 1 / positive 1 / negative 0）
    - w2: Δ +0.236B（rounds 2 / positive 2 / negative 0）
    - w3: Δ +0.000B（rounds 0 / positive 0 / negative 0）
    - w4: Δ +0.107B（rounds 1 / positive 1 / negative 0）
  - 受影响回合：
    - w0 树懒 `0x004646adf281376c3eede8558fc68cea16747777` type=mm_early_confirm 被拦时 -4.39% → 实际离场 ROI -35.42%（后续价 -32.46%），Δ +0.062B，gates=['famous_hold']
    - w0 富贵 `0x4886d3e1c1b4eda87272bcbfa9cbee683c327777` type=mm_early_confirm 被拦时 12.21% → 实际离场 ROI -8.69%（后续价 -18.63%），Δ +0.042B，gates=['famous_hold']
    - w1 GALAXYCOIN `0x819f50dc3e43b305b50d1efd778b6886836c7777` type=mm_early_confirm 被拦时 17.35% → 实际离场 ROI -9.15%（后续价 -22.60%），Δ +0.053B，gates=['famous_hold']
    - w2 HOPE `0x1e4121f01d15389209cf33cdd34772dd3ade7777` type=mm_early_confirm 被拦时 86.32% → 实际离场 ROI 63.56%（后续价 -12.30%），Δ +0.046B，gates=['famous_hold']
    - w2 Packz `0xaea2551bd3cee8c17be36e8e7acb76872ab57777` type=market_maker_regular_pit 被拦时 89.53% → 实际离场 ROI -5.38%（后续价 -50.06%），Δ +0.190B，gates=['famous_hold']
    - w4 喵勒个咪 `0x80beb8a71ebb5af4f3aa3ea12fb03359e1967777` type=mm_early_confirm 被拦时 53.08% → 实际离场 ROI -0.16%（后续价 -34.91%），Δ +0.107B，gates=['famous_hold']
  - 口径/注释：薄样本（6 回合，recent 3 回合 / w0 2 / w1 1）；反事实为静态代理（全仓按被拦价成交，忽略部分卖与门层组合效应）；必须引擎五窗 A/B。
- **风险与反证**：
  - 样本薄：全窗 6 回合（上轮 9 回合）；w0/w1 仅 3 回合，单票即可翻转。
  - 历史反证：T315 续三曾证 famous/smart 冻结对 bundlePumpExit 有保护右尾作用；但那是双门/全门豁免，本轮仍严格只豁免 famous_hold 单门，smart_hold 保留。
  - 反事实价用信号 metadata.price 与回合成交加权均价，忽略部分卖与卖后确认窗；A/B 需看逐票 diff 与完整性三条全 0。
- **A/B 要求**：是 — 引擎五窗 A/B（完整性三条全 0），静态仅线索

### SELL-2 — high_hold_retail 新增 -12% 首次触达硬止损腿（慢跌亏损票提前离场）

- **目标类型**：high_hold_retail　**类型**：sell_leg
- **机制**：high_hold_retail 近期亏损是典型「慢跌」而非闪崩：近期 14 个亏损回合中位持有 178.7s，首次跌破 -10% 发生在入场后中位 86.6s，而实际离场在首次 -10% 之后再拖 79.5s；曾跌破 -10% 的 10 个回合（10/14=71.4%）全部卖在 -10% 以下（中位最终 ROI -14.7%）。现有止损腿要等 fallLegDepthAfterEntry≥15%/25%（下跌止损A/B）并叠加确认窗（mid_cap 8000ms·5tick）与强下跌趋势门（high_cap 30s·20% 等），慢跌票在等「足够强的下跌腿」时一路阴跌到 -25%~-35% 才由 sell_2_1/sell_3_1 卖出；断流止损 sell_0_0 只管无成交静默票。新增一条只对 high_hold_retail 生效的硬止损，在浮亏首次 <= -12% 时立即全清，截断慢跌左尾。high_hold_retail 不在 market-maker-types.js 做市类型清单内，不触碰 T313 续二十三「做市币仓位卖出体系不动」的范围。
- **改法**：`hhr_hard_stop_12`；`strategy_library 策略包 sellLegs（主包 v175+1，经 scripts/deploy-trading-strategy.cjs）`；`test/_test_sell_debounce_leg_config.cjs（或对应卖腿清单单测）`
  - 条件：`boughtByPointType == 'high_hold_retail' AND profitPercent <= -12`
  - 配置：priority=0，cards=all，bypassDebounce=True，cooldownSec=None，maxExecutions=None；位置 id：追加 sellLegs 数组末位（当前 22 条 → 新 index 22，priority 0 → 位置 id sell_22_0；若同包先追加其他腿按实际索引顺延）
  - 说明：新腿 priority 0、cards all、bypassDebounce:true、cooldown null、maxExecutions null；条件只认 high_hold_retail 买入类型 ∧ profitPercent <= -12（profitPercent 为现价相对买入成本；缺值 null 比较恒 false=fail-closed）。数组中追加末位不改既有腿位置 id。零代码机制改动、零新 FA 键、PT/FP/SPT 不变。若想让硬止损先于 profitLockExit 生效，需注意同 priority 0 时引擎按数组序先返回 profitLockExit；多数慢跌场景 profitLock 条件不成立故新腿会先命中（wind 况见风险）。
- **静态证据**（仅线索；五窗 PT284/FP142 基线 469 回合；high_hold_retail 102 回合（recent 28）。触发=持有期可靠 tick（price_outlier!=true、price_usd）首次 price_usd <= entryPrice×0.88；反事实按该首次触达 tick 价全清，deltaPnl = cost×((−12) − roi_actual)/100，正=比实际更好；逐轮首触发起算（非第 N 秒快照），终末尖刺/无卖后 tick 与卖飞口径独立。）
  - 全窗：Δ +0.201B；近期：Δ +0.203B
  - 逐窗：
    - w0: Δ +0.121B（trig 7 / saved 7 / hurt 0）
    - w1: Δ +0.082B（trig 3 / saved 3 / hurt 0）
    - w2: Δ +0.245B（trig 9 / saved 9 / hurt 0）
    - w3: Δ -0.001B（trig 8 / saved 6 / hurt 2）
    - w4: Δ -0.246B（trig 11 / saved 8 / hurt 3）
  - 近期触发回合：
    - w1 币圈不打羊 type=high_hold_retail `sell_2_1` 实际 ROI -35.45% 持有 141.4s 首触 92.4s 后拖 49.0s 离场 → Δ +0.047B
    - w1 三羊开泰花开暖春 type=high_hold_retail `sell_0_0` 实际 ROI -14.67% 持有 181.9s 首触 61.9s 后拖 120.0s 离场 → Δ +0.005B
    - w1 孤独小人 type=high_hold_retail `sell_3_1` 实际 ROI -27.04% 持有 110.3s 首触 109.3s 后拖 1.0s 离场 → Δ +0.030B
    - w0 牛哞王 type=high_hold_retail `sell_2_1` 实际 ROI -32.77% 持有 115.5s 首触 46.5s 后拖 69.0s 离场 → Δ +0.042B
    - w0 嗅嗅 type=high_hold_retail `sell_2_1` 实际 ROI -30.79% 持有 71.2s 首触 26.1s 后拖 45.0s 离场 → Δ +0.038B
    - w0 QFLAP type=high_hold_retail `sell_0_0` 实际 ROI -13.03% 持有 226.7s 首触 35.6s 后拖 191.0s 离场 → Δ +0.002B
    - w0 发财羊 type=high_hold_retail `sell_0_0` 实际 ROI -12.49% 持有 259.9s 首触 129.9s 后拖 130.0s 离场 → Δ +0.001B
    - w0 羊光大道 type=high_hold_retail `sell_2_1` 实际 ROI -14.79% 持有 178.2s 首触 92.2s 后拖 86.0s 离场 → Δ +0.006B
    - w0 羊羊得亿 type=high_hold_retail `sell_0_0` 实际 ROI -15.34% 持有 336.8s 首触 150.8s 后拖 186.0s 离场 → Δ +0.007B
    - w0 INUTILITY type=high_hold_retail `sell_2_1` 实际 ROI -25.32% 持有 149.1s 首触 124.1s 后拖 25.0s 离场 → Δ +0.027B
  - 阈值全阶梯（ΔB 全窗 / 近期，触发/救/伤）：
    - X=8%: 全窗 -0.656B（34/11）｜近期 +0.148B（10/3）
    - X=10%: 全窗 +0.253B（34/6）｜近期 +0.143B（10/1）
    - X=12%: 全窗 +0.201B（33/5）｜近期 +0.203B（10/0）
    - X=15%: 全窗 +0.152B（24/5）｜近期 +0.153B（6/1）
    - X=20%: 全窗 +0.221B（20/2）｜近期 +0.092B（5/1）
  - 选定阈值 -12%：全窗 Δ +0.201B（ROI 0.99% 类型成本口径，trig 38 saved 33 hurt 5 hurtWin 4）；近期 Δ +0.203B（ROI 3.63%，trig 10 saved 10 hurt 0 hurtWin 0）
  - 口径/注释：recent 10 触发 10 saved 0 hurt（+0.2034B，按类型成本 5.6B 折 +3.63pt / 总组合 +0.65pt）；全窗 38 触发 33 saved 5 hurt（+0.2012B，+0.99pt 类型 / +0.21pt 总组合）。静态首触达代理未模拟确认窗/优先级/部分卖；必须引擎五窗 A/B。
- **风险与反证**：
  - w4 反证：同一规则会误伤 2 个先跌 -12% 后大涨的 winner——暴力雪球（w4，graduationSell，ROI +135.9%，首次 -12% 在 70.2s、之前最高仅 +4.6%）delta −0.2958B、ISO13133（w4，profitLock，ROI +16.5%，首次 -12% 在 179.9s、之前最高 +14.4%）delta −0.0571B；w4 净 −0.2456B。w3 另有 Desk +10.3%、雪球屎壳郎 +24.1% 两例小痛（净 −0.0012B）。
  - 样本薄：近期仅 10 个触发回合（28 个 high_hold_retail 回合）；全窗 38 回合，+0.20B 幅度小（类型 ROI 仅 +0.99pt），是否稳健需引擎 A/B。
  - 静态按首次触达 tick 价立即全清；引擎中同 priority 0 数组序在 profitLockExit 之后，极急跌时可能先被 profitLockExit（1500ms 确认窗）截获，实际省损可能小于静态。
  - 未动做市清单类型（mm_early_confirm / market_maker_late_pit / regular / rhythm 等）——遵守 T313 续二十三否证「做市币 60s 快止损」与「现行卖出体系在做市币仓位上不动」；HHR 不在 market-maker-types.js。
- **A/B 要求**：是 — 引擎五窗 A/B（完整性三条全 0），静态仅线索

### SELL-3 — mm_early_organic_momentum 新增 -10% 首次触达硬止损腿（激进左尾截断，非做市清单类型）

- **目标类型**：mm_early_organic_momentum　**类型**：sell_leg
- **机制**：mm_early_organic_momentum 是本轮最强类型（全窗 117 回合 ROI 23.6%，近期 53 回合 ROI 32.77%），但左尾厚：近期 27 个亏损回合中位 ROI −27.26%，首次跌破 -10% 中位仅 7.65s，大量回合最终由 profitLockExit（-50%~-63%）或硬止损 -35% 收尾；原因是高动能早买追涨后一旦失败会快速回撤，而现有下跌止损/debounce 与利润锁 tiers 让亏损滚到 -25%~-60%。新增 -10% 首次触达硬止损可在左尾早期截断；静态五窗均正（+0.94B~+1.20B），但会误伤部分先跌后拉的右尾（见反证）。该类型不在 market-maker-types.js 清单内，不触碰 T313 续二十三做市币仓位止损失效裁定；但它是名称含「做市币-早买」的强势类型，属高风险激进卖侧提案，建议优先级低于 SELL-1/SELL-2 或仅作备选 A/B。
- **改法**：`organic_hard_stop_10`；`strategy_library 策略包 sellLegs（主包 v175+1）`；`卖腿清单单测同步`
  - 条件：`boughtByPointType == 'mm_early_organic_momentum' AND profitPercent <= -10`
  - 配置：priority=0，cards=all，bypassDebounce=True，cooldownSec=None，maxExecutions=None；位置 id：追加 sellLegs 数组末位（单独落时 index 22 priority 0 → sell_22_0；若与 SELL-2 同包则顺延 sell_23_0）
  - 说明：新腿 priority 0、cards all、bypassDebounce:true、cooldown null、maxExecutions null；条件只认 mm_early_organic_momentum ∧ profitPercent <= -10；零新 FA 键/PT/FP 不变。备选收窄：可加 `AND peakRoiDuringHoldPct < 15` 或用阈值 -12% 降低右尾误伤（静态仍 5/5 窗正：X=10 P15 +0.9385B 全窗 / +0.4007B recent；X=12 +1.0381B / +0.3859B）。
- **静态证据**（仅线索；五窗 PT284/FP142 基线；mm_early_organic_momentum 117 回合（recent 53）。触发=持有期可靠 tick price_usd 首次 <= entryPrice×0.90；反事实按首次触达价全清（逐轮首触发起算）；delta= cost×((−10) − roi_actual)/100。）
  - 全窗：Δ +1.196B；近期：Δ +0.506B
  - 逐窗：
    - w0: Δ +0.196B（trig 14 / saved 11 / hurt 3）
    - w1: Δ +0.310B（trig 16 / saved 13 / hurt 3）
    - w2: Δ +0.443B（trig 22 / saved 15 / hurt 7）
    - w3: Δ +0.035B（trig 11 / saved 8 / hurt 3）
    - w4: Δ +0.212B（trig 10 / saved 7 / hurt 3）
  - 近期触发回合：
    - w1 羊年不打羊 type=mm_early_organic_momentum `sell_2_1` 实际 ROI 29.25% 持有 129.2s 首触 1.1s 后拖 128.0s 离场 → Δ -0.079B
    - w1 羊年不打羊 type=mm_early_organic_momentum `sell_2_1` 实际 ROI -16.76% 持有 218.1s 首触 6.0s 后拖 212.0s 离场 → Δ +0.014B
    - w1 除夕夜不打羊 type=mm_early_organic_momentum `sell_8_1` 实际 ROI -28.20% 持有 1065.2s 首触 3.1s 后拖 1062.0s 离场 → Δ +0.036B
    - w1 BBS type=mm_early_organic_momentum `sell_17_0` 实际 ROI -14.55% 持有 120.6s 首触 8.6s 后拖 112.0s 离场 → Δ +0.009B
    - w1 区块链不打羊 type=mm_early_organic_momentum `sell_3_1` 实际 ROI -38.96% 持有 12.7s 首触 7.7s 后拖 5.0s 离场 → Δ +0.058B
    - w1 羊你一生 type=mm_early_organic_momentum `sell_0_0` 实际 ROI -5.19% 持有 439.4s 首触 149.3s 后拖 290.0s 离场 → Δ -0.010B
    - w1 QRT type=mm_early_organic_momentum `sell_17_0` 实际 ROI -24.63% 持有 13.7s 首触 11.7s 后拖 2.0s 离场 → Δ +0.029B
    - w1 宝贝我羊你啊 type=mm_early_organic_momentum `sell_2_1` 实际 ROI -26.29% 持有 222.3s 首触 61.4s 后拖 161.0s 离场 → Δ +0.033B
    - w1 FLAPKI type=mm_early_organic_momentum `sell_4_2` 实际 ROI -38.05% 持有 12.9s 首触 4.0s 后拖 9.0s 离场 → Δ +0.056B
    - w1 宝贝我养你 type=mm_early_organic_momentum `sell_2_1` 实际 ROI -18.00% 持有 44.4s 首触 42.4s 后拖 2.0s 离场 → Δ +0.016B
    - w1 吉羊如意 type=mm_early_organic_momentum `sell_2_1` 实际 ROI -13.93% 持有 144.9s 首触 6.0s 后拖 139.0s 离场 → Δ +0.008B
    - w1 吉祥羊 type=mm_early_organic_momentum `sell_0_0` 实际 ROI 35.79% 持有 794.5s 首触 7.5s 后拖 787.0s 离场 → Δ -0.092B
    - w1 MEME type=mm_early_organic_momentum `sell_17_0` 实际 ROI -50.16% 持有 21.5s 首触 6.5s 后拖 15.0s 离场 → Δ +0.080B
    - w1 AURO type=mm_early_organic_momentum `sell_17_0` 实际 ROI -60.72% 持有 5.8s 首触 1.8s 后拖 4.0s 离场 → Δ +0.101B
    - w1 宝贝领头羊 type=mm_early_organic_momentum `sell_2_1` 实际 ROI -11.39% 持有 249.4s 首触 10.4s 后拖 239.0s 离场 → Δ +0.003B
    - w1 psyopcat type=mm_early_organic_momentum `sell_17_0` 实际 ROI -32.99% 持有 9.4s 首触 2.5s 后拖 7.0s 离场 → Δ +0.046B
    - w0 羊年不打烊 type=mm_early_organic_momentum `sell_4_2` 实际 ROI -32.25% 持有 21.6s 首触 0.7s 后拖 21.0s 离场 → Δ +0.044B
    - w0 羊年五福 type=mm_early_organic_momentum `sell_2_1` 实际 ROI -28.83% 持有 54.6s 首触 22.6s 后拖 32.0s 离场 → Δ +0.038B
    - w0 以下犯上 type=mm_early_organic_momentum `sell_17_0` 实际 ROI -43.37% 持有 9.8s 首触 5.8s 后拖 4.0s 离场 → Δ +0.067B
    - w0 牛马不打羊 type=mm_early_organic_momentum `sell_2_1` 实际 ROI -21.87% 持有 64.6s 首触 54.6s 后拖 10.0s 离场 → Δ +0.024B
    - w0 羴 type=mm_early_organic_momentum `sell_2_1` 实际 ROI -27.26% 持有 28.9s 首触 20.9s 后拖 8.0s 离场 → Δ +0.035B
    - w0 MIANMIAN type=mm_early_organic_momentum `sell_17_0` 实际 ROI -34.47% 持有 11.2s 首触 6.2s 后拖 5.0s 离场 → Δ +0.049B
    - w0 埃隆皇帝 type=mm_early_organic_momentum `sell_17_0` 实际 ROI -15.33% 持有 13.4s 首触 12.4s 后拖 1.0s 离场 → Δ +0.011B
    - w0 Shao type=mm_early_organic_momentum `sell_17_0` 实际 ROI -6.26% 持有 27.9s 首触 0.9s 后拖 27.0s 离场 → Δ -0.007B
    - w0 黄绍令 type=mm_early_organic_momentum `sell_15_2` 实际 ROI 55.27% 持有 251.8s 首触 6.8s 后拖 245.0s 离场 → Δ -0.131B
    - w0 羊群 type=mm_early_organic_momentum `sell_4_2` 实际 ROI -35.24% 持有 15.7s 首触 7.7s 后拖 8.0s 离场 → Δ +0.050B
    - w0 APARTMENT type=mm_early_organic_momentum `sell_17_0` 实际 ROI -30.97% 持有 8.0s 首触 2.0s 后拖 6.0s 离场 → Δ +0.042B
    - w0 VIRUS2027 type=mm_early_organic_momentum `sell_0_0` 实际 ROI -10.90% 持有 562.5s 首触 5.5s 后拖 557.0s 离场 → Δ +0.002B
    - w0 喜羊羊 type=mm_early_organic_momentum `sell_0_0` 实际 ROI 9.11% 持有 1118.7s 首触 1.7s 后拖 1117.0s 离场 → Δ -0.038B
    - w0 E/Skill type=mm_early_organic_momentum `sell_2_1` 实际 ROI -15.81% 持有 52.8s 首触 45.8s 后拖 7.0s 离场 → Δ +0.012B
  - 阈值全阶梯（ΔB 全窗 / 近期，触发/救/伤）：
    - X=8%: 全窗 +0.856B（56/23）｜近期 +0.084B（24/9）
    - X=10%: 全窗 +1.196B（54/19）｜近期 +0.506B（24/6）
    - X=12%: 全窗 +1.038B（51/19）｜近期 +0.386B（22/8）
    - X=15%: 全窗 +0.625B（49/20）｜近期 +0.206B（20/10）
    - X=20%: 全窗 +0.284B（40/15）｜近期 +0.084B（16/7）
  - 选定阈值 -10%：全窗 Δ +1.196B（ROI 5.11% 类型成本口径，trig 73 saved 54 hurt 19 hurtWin 11）；近期 Δ +0.506B（ROI 4.77%，trig 30 saved 24 hurt 6 hurtWin 4）
  - 口径/注释：全窗 73 触发 54 saved 19 hurt（其中 11 个正 ROI 被误伤）Δ +1.1961B（类型成本 23.4B → +5.11pt / 总组合 +1.28pt）；recent 30 触发 24 saved 6 hurt Δ +0.5059B（类型成本 10.6B → +4.77pt / 总组合 +1.62pt）。五窗均正：w0 +0.1964 / w1 +0.3096 / w2 +0.4433 / w3 +0.0346 / w4 +0.2123B。
- **风险与反证**：
  - 右尾误伤：被 -10% 止损切掉的赢家含 w3 羊贵妃（+99.2%，首次 -10% 在 17.8s，当时 peakBefore +11.1%）delta −0.2185B、w0 黄绍令（+55.3%，−0.1305B）、w1 吉祥羊（+35.8%，−0.0916B）、w2 病毒自拉（+34.1%，−0.0881B）、w4 CHAINWORKS（+27.5%，−0.075B）等，共 11 个正 ROI 回合被误伤 −0.946B；只靠其余 54 个 saved 回合 +2.249B 净正。A/B 若引擎优先级使部分 saved 被其他腿抢占，净效可能翻转。
  - 类型是当前最强类型（recent ROI 32.77%），改动 profitable 类型的右尾风险高；用户/lead 可优先只做弱类型（SELL-2）而将本项留 backlog。
  - 与 T313 续二十三的做市币快止损性质不同（类型不在 market-maker-types.js、非 60s 窗口、阈值 -10% 即触达），但方法论上同属激进止损，必须 A/B 校验引擎优先级/确认窗交互。
  - 静态首触达代理未模拟部分卖/卡片，且 w3 羊贵妃这类长期持有赢家在 17.8s 被切，需确认是否真实可接受。
- **A/B 要求**：是 — 引擎五窗 A/B（完整性三条全 0），静态仅线索

## 7. 红线/说明与经验

- 只读诊断；未改代码/策略包/台账/库，未执行 git 写操作；182 临时脚本副本用完已删除。
- 近期优先：recent=w0+w1；所有候选均附逐窗与近期表现。
- 卖飞/卖错/回吐定义为线索；任何卖腿/卖门改动必须走引擎五窗 A/B（候选注明）。
- 卖后路径只取可靠价（price_outlier!=true）；无卖后 tick 的回合（34，含毕业）不计卖飞。
- 终末尖刺=卖后峰值恰为该 token 最后一笔 tick（随后无成交，现实不可卖）；本轮 23 例卖飞中单列，sustainedSellFly=卖飞且非终末尖刺。
- 同票配对：本轮 469 回合对应 469 个 distinct token、无同 token 多回合/回补（rebought=0），不存在同票跨回合配对；候选为回合级全阶梯反事实，已按类型/窗口拆开。
- blockedSellSignals 的 clean single gate = 仅该 filter 门阻挡且无 pass 门（weak_zhuang）阻挡；每回合取该腿首个被拦信号（防重复计数），反事实 delta=received×(blockPrice/exitAvgPrice−1)。

- 卖侧脚本必须先做与 baseline-run.json 的逐项对账（回合数/胜数/盈亏/成本/ROI）；本轮修复 4 缺陷后精确对账，才能确认时间/价格口径没漂。
- 卖飞必须同时报终末尖刺剔除与 exit+600s 末价 holdEnd：profitLockExit 表面 holdEnd +3.60B 全部来自 16 个终末尖刺与少量 spike，剔除后 −6.53B（近期 −1.885B）。
- 卖门反事实要拆「干净单门（无 pass 门、无其他 filter 门）」并用首回合口径；famous/smart clean 近期为正但全窗巨负，只有 bundlePumpExit 单腿同向。
- 弱类型卖侧要分「卖晚」与「买差」：mm_early_confirm 近期亏损中位 18.65s 即离场且 holdEnd −2.37B（卖对了），HHR 才是有明确慢跌卖晚（首触 −10% 后拖 79.5s）。
- T313 续二十三方法留档复用：静态止损/止盈类必须用逐秒/逐 tick 首次触达路径，不能按第 N 秒快照；且做市清单类型已有引擎否证，不重提。

