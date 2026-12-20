# 策略闭环五窗 A/B 深度分析（GD-P-1 / GD-P-2）

- runId: `loop-20261220-0709Z`；生成时间: 2026-12-20T09:51:35.647Z
- 对照臂：T430 五窗基线 `8869112d`(w0) / `8c2119e7`(w1) / `a53a4a19`(w2) / `54746e4d`(w3) / `e223c95f`(w4)，PT281/FP141/v175，HEAD `10a0ea60`
- 处理臂：GD-P-1（peak_dry 8→4，FP142/PT282/v175，HEAD `c46172e3`，5 窗 `fdb6000c`/`d079d883`/`5dc11b94`/`0b733ef8`/`26b3d386`）；GD-P-2（ma60 -15→-20，FP142/PT282/v175，HEAD `e45a8781`，5 窗 `264ffcf2`/`356cf6cc`/`fd97af8f`/`7afb4316`/`db5d19fd`）
- 口径：回合=FIFO（与 `scripts/tmp-round-pnl.cjs` 同算法，逐 token 分队列，独立重建与 `analyze-windows.cjs` 的 n/wins/pnl/cost/roi 逐窗逐类型零差异）；近期=w0+w1；所有数字来自 182 只读 DB 查询 + done 文件 + 既有 summary JSON。

## 1. 校验（完整性 / 版本 / preFilter / FIFO 对账）

### 1.1 完整性三条 + done 文件
| 臂 | 对照窗数 | 处理窗数 | RC=0 | ERROR=0 | WRITE_FAIL=0 | GATE_EXC=0 | 「收益统计已写入」 | 买信号未匹配 | FIFO 对账 mismatchTokens / maxDiff | unmatchedBuyTrades / unmatchedRounds | 与 summary 对账 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| GD1 | 5 | 5 | 5/5 | 5/5 | 5/5 | 5/5 | 5/5 | 全部 0 | 0 / max 0（summary 也 0 / 0，mismatchTokens 0，officialErrors 0） | 0 / 0 | 逐窗 summary 字段一致=true；逐类型/整体重建差异={"control":{"overallDiffs":{},"typeDiffs":[]},"treatment":{"overallDiffs":{},"typeDiffs":[]}} |
| GD2 | 5 | 5 | 5/5 | 5/5 | 5/5 | 5/5 | 5/5 | 全部 0 | 0 / max 0（summary 也 0 / 0，mismatchTokens 0，officialErrors 0） | 0 / 0 | 逐窗 summary 字段一致=true；逐类型/整体重建差异={"control":{"overallDiffs":{},"typeDiffs":[]},"treatment":{"overallDiffs":{},"typeDiffs":[]}} |

- `integrity-gd1.json` / `integrity-gd2.json`：`{"errorCount":0,"writeFailCount":0,"gateExceptionCount":0,"buySignalUnmatched":0}` 两组全 0。
- 独立 FIFO 重建对照：两臂 10 条处理窗与 5 条对照窗的重建整体数值与既有 `analysis.json` / `trt-*-summary.json` 的 overall 与全部 byType 逐项差值均为空（`overallDiffs:{}` / `typeDiffs:[]`）；`ab-*.json` 的 recent/overall Δ 与重建一致。

### 1.2 版本横幅 / 激活类型 / preFilterSkipped（逐窗）
| 窗口 | 对照 PACK PT/FP/v/HEAD | GD1 PACK PT/FP/v/HEAD | GD2 PACK PT/FP/v/HEAD | preFilterSkipped 对照 / GD1 / GD2 | faPruned 对照 / GD1 / GD2 | 激活类型一致 |
|---|---|---|---|---|---|---|
| w0 | PT281/FP141/v175/10a0ea60 | PT282/FP142/v175/c46172e3 | PT282/FP142/v175/e45a8781 | 28283 / 28283 / 28283（全等=true） | 20641 / 20641 / 20626 | true |
| w1 | PT281/FP141/v175/10a0ea60 | PT282/FP142/v175/c46172e3 | PT282/FP142/v175/e45a8781 | 33784 / 33784 / 33784（全等=true） | 24066 / 24066 / 24066 | true |
| w2 | PT281/FP141/v175/10a0ea60 | PT282/FP142/v175/c46172e3 | PT282/FP142/v175/e45a8781 | 43441 / 43441 / 43441（全等=true） | 28011 / 28011 / 28011 | true |
| w3 | PT281/FP141/v175/10a0ea60 | PT282/FP142/v175/c46172e3 | PT282/FP142/v175/e45a8781 | 36382 / 36382 / 36382（全等=true） | 26060 / 26060 / 26060 | true |
| w4 | PT281/FP141/v175/10a0ea60 | PT282/FP142/v175/c46172e3 | PT282/FP142/v175/e45a8781 | 31891 / 31891 / 31891（全等=true） | 23217 / 23217 / 23217 | true |

- 版本差异：对照 PT281/FP141/v175（HEAD 10a0ea60）→ 两处理臂 PT282/FP142/v175（HEAD c46172e3 / e45a8781）；仅版本号随阈值常量同步 bump，主包 v175、SPT6、CF1、AF3、BPF3 不变。
- 激活 8 类型（对照与两处理臂 done 文件 TYPES 行逐字一致）：`激活 market_maker_rhythm_pit/mm_early_organic_momentum/high_momentum_cool_turnover/market_maker_regular_pit/mm_early_confirm/market_maker_late_pit/high_hold_retail/normal | 未激活 downtrend_recovery_reentry/stall_recovery_reentry/famous_holder_cold_pit/strongbacker_solo_dance/susp`
- preFilterSkipped：对照 vs GD1 vs GD2 逐窗 **全部完全一致**（28283 / 33784 / 43441 / 36382 / 31891）。原因：改动只在 FP 门臂阈值常量，买腿触发条件 AST 未变 → FA preFilter age 区间并集不变 → 触发层 preFilter 跳过数不变（逐位相等同时佐证两处理臂的触发层与对照完全同源）。
- faPruned：GD1 五窗与对照全等；GD2 仅 w0 由 20641→20626（−15），其余 4 窗全等。w0 交易/收益与对照完全相同（n=92/ROI 0.28%/净额 0.051304B），未影响成交与收益（具体计数来源未进一步归因）。
- MODE/SCOPE：15 条全部 MODE=frozen、SCOPE 与窗口一致（w0 12-18~12-20 … w4 12-10~12-12，UTC）。

## 2. 核心 A/B 表

### 2.1 GD1（HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT 8->4）

**整体与逐窗（对照 → 处理）**
| 范围 | 对照 n | 处理 n | 对照胜率 | 处理胜率 | Δ胜率(pt) | 对照 ROI | 处理 ROI | ΔROI(pt) | 对照净额(B) | 处理净额(B) | Δ净额(B) | 对照成本(B) | 处理成本(B) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| overall | 570 | 604 | 39.65% | 39.90% | +0.25% | 17.41% | 16.29% | -1.12% | +19.8420 | +19.6827 | -0.1593 | 114.00 | 120.80 |
| w0 | 92 | 99 | 30.43% | 31.31% | +0.88% | 0.28% | 0.61% | +0.33% | +0.0513 | +0.1215 | +0.0702 | 18.40 | 19.80 |
| w1 | 96 | 100 | 35.42% | 36.00% | +0.58% | 9.12% | 8.58% | -0.54% | +1.7512 | +1.7156 | -0.0356 | 19.20 | 20.00 |
| w2 | 152 | 162 | 46.05% | 46.30% | +0.25% | 22.27% | 20.60% | -1.67% | +6.7709 | +6.6750 | -0.0959 | 30.40 | 32.40 |
| w3 | 123 | 132 | 40.65% | 40.91% | +0.26% | 17.44% | 16.18% | -1.26% | +4.2901 | +4.2727 | -0.0175 | 24.60 | 26.40 |
| w4 | 107 | 111 | 41.12% | 40.54% | -0.58% | 32.61% | 31.07% | -1.54% | +6.9784 | +6.8980 | -0.0804 | 21.40 | 22.20 |

- 缩量/放量：n 570→604（量变化 +5.96%，即 volumeDropPct=-5.96%）
- **recent（w0+w1 聚合）**：对照 n=188 胜率 32.98% ROI 4.79% 净额 +1.8025B；处理 n=199 胜率 33.67% ROI 4.62% 净额 +1.8371B；**ΔROI -0.17pt，Δ胜率 +0.69pt，Δ净额 +0.0346B（deltaWin=+0.69pt）**
- 近期窗口改善数（严格 ΔROI>0）：**1/2**（w0 +0.33pt / w1 -0.54pt）；近期单窗最大回落：**0.54pt**；全五窗改善数 1/5，全五窗最大回落 1.67pt。

**按 pointType（重点 HHR；其余类型逐项与对照完全相同）**
| 类型 | 对照 n | 处理 n | 对照胜率 | 处理胜率 | 对照 ROI | 处理 ROI | ΔROI(pt) | 对照净额(B) | 处理净额(B) | Δ净额(B) | 处理 recent n/胜率/ROI |
|---|---|---|---|---|---|---|---|---|---|---|---|
| mm_early_confirm | 157 | 157 | 32.48% | 32.48% | 16.78% | 16.78% | +0.00% | +5.2701 | +5.2701 | +0.0000 | 51 / 23.53% / -4.96% |
| high_hold_retail | 141 | 175 | 46.10% | 45.71% | 15.73% | 12.22% | -3.51% | +4.4364 | +4.2771 | -0.1593 | 50 / 40.00% / -0.75% |
| mm_early_organic_momentum | 99 | 99 | 43.43% | 43.43% | 17.80% | 17.80% | +0.00% | +3.5252 | +3.5252 | +0.0000 | 42 / 45.24% / 24.47% |
| market_maker_regular_pit | 107 | 107 | 31.78% | 31.78% | 9.85% | 9.85% | +0.00% | +2.1068 | +2.1068 | +0.0000 | 39 / 25.64% / 1.44% |
| high_momentum_cool_turnover | 33 | 33 | 51.52% | 51.52% | 30.63% | 30.63% | +0.00% | +2.0219 | +2.0219 | +0.0000 | 7 / 57.14% / 21.60% |
| market_maker_late_pit | 26 | 26 | 50.00% | 50.00% | 38.72% | 38.72% | +0.00% | +2.0132 | +2.0132 | +0.0000 | 7 / 14.29% / -5.00% |
| market_maker_rhythm_pit | 7 | 7 | 42.86% | 42.86% | 33.46% | 33.46% | +0.00% | +0.4684 | +0.4684 | +0.0000 | 3 / 33.33% / 2.94% |

- **high_hold_retail 明细**：对照 overall 141 回合/胜率 46.10%/ROI 15.73%/净额 +4.4364B；处理 overall 175 回合/胜率 45.71%/ROI 12.22%/净额 +4.2771B（Δ净额 -0.1593B）。
- **HHR recent**：对照 39 回合/胜率 38.46%/ROI -1.40%/净额 -0.1092B；处理 50 回合/胜率 40.00%/ROI -0.75%/净额 -0.0746B（ΔROI +0.65pt，Δ净额 +0.0346B）。

### 2.2 GD2（HIGH_HOLD_MA60_DEEP_FALL_PCT -15->-20）

**整体与逐窗（对照 → 处理）**
| 范围 | 对照 n | 处理 n | 对照胜率 | 处理胜率 | Δ胜率(pt) | 对照 ROI | 处理 ROI | ΔROI(pt) | 对照净额(B) | 处理净额(B) | Δ净额(B) | 对照成本(B) | 处理成本(B) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| overall | 570 | 579 | 39.65% | 39.55% | -0.10% | 17.41% | 17.48% | +0.07% | +19.8420 | +20.2377 | +0.3957 | 114.00 | 115.80 |
| w0 | 92 | 92 | 30.43% | 30.43% | +0.00% | 0.28% | 0.28% | +0.00% | +0.0513 | +0.0513 | +0.0000 | 18.40 | 18.40 |
| w1 | 96 | 98 | 35.42% | 35.71% | +0.29% | 9.12% | 10.28% | +1.16% | +1.7512 | +2.0140 | +0.2628 | 19.20 | 19.60 |
| w2 | 152 | 155 | 46.05% | 45.81% | -0.24% | 22.27% | 22.64% | +0.37% | +6.7709 | +7.0173 | +0.2463 | 30.40 | 31.00 |
| w3 | 123 | 125 | 40.65% | 40.00% | -0.65% | 17.44% | 16.83% | -0.61% | +4.2901 | +4.2075 | -0.0826 | 24.60 | 25.00 |
| w4 | 107 | 109 | 41.12% | 41.28% | +0.16% | 32.61% | 31.87% | -0.74% | +6.9784 | +6.9477 | -0.0308 | 21.40 | 21.80 |

- 缩量/放量：n 570→579（量变化 +1.58%，即 volumeDropPct=-1.58%）
- **recent（w0+w1 聚合）**：对照 n=188 胜率 32.98% ROI 4.79% 净额 +1.8025B；处理 n=190 胜率 33.16% ROI 5.43% 净额 +2.0653B；**ΔROI +0.64pt，Δ胜率 +0.18pt，Δ净额 +0.2628B（deltaWin=+0.18pt）**
- 近期窗口改善数（严格 ΔROI>0）：**1/2**（w0 +0.00pt / w1 +1.16pt）；近期单窗最大回落：**0pt**；全五窗改善数 2/5，全五窗最大回落 0.74pt。

**按 pointType（重点 HHR；其余类型逐项与对照完全相同）**
| 类型 | 对照 n | 处理 n | 对照胜率 | 处理胜率 | 对照 ROI | 处理 ROI | ΔROI(pt) | 对照净额(B) | 处理净额(B) | Δ净额(B) | 处理 recent n/胜率/ROI |
|---|---|---|---|---|---|---|---|---|---|---|---|
| mm_early_confirm | 157 | 157 | 32.48% | 32.48% | 16.78% | 16.78% | +0.00% | +5.2701 | +5.2701 | +0.0000 | 51 / 23.53% / -4.96% |
| high_hold_retail | 141 | 150 | 46.10% | 45.33% | 15.73% | 16.11% | +0.38% | +4.4364 | +4.8321 | +0.3957 | 41 / 39.02% / 1.87% |
| mm_early_organic_momentum | 99 | 99 | 43.43% | 43.43% | 17.80% | 17.80% | +0.00% | +3.5252 | +3.5252 | +0.0000 | 42 / 45.24% / 24.47% |
| market_maker_regular_pit | 107 | 107 | 31.78% | 31.78% | 9.85% | 9.85% | +0.00% | +2.1068 | +2.1068 | +0.0000 | 39 / 25.64% / 1.44% |
| high_momentum_cool_turnover | 33 | 33 | 51.52% | 51.52% | 30.63% | 30.63% | +0.00% | +2.0219 | +2.0219 | +0.0000 | 7 / 57.14% / 21.60% |
| market_maker_late_pit | 26 | 26 | 50.00% | 50.00% | 38.72% | 38.72% | +0.00% | +2.0132 | +2.0132 | +0.0000 | 7 / 14.29% / -5.00% |
| market_maker_rhythm_pit | 7 | 7 | 42.86% | 42.86% | 33.46% | 33.46% | +0.00% | +0.4684 | +0.4684 | +0.0000 | 3 / 33.33% / 2.94% |

- **high_hold_retail 明细**：对照 overall 141 回合/胜率 46.10%/ROI 15.73%/净额 +4.4364B；处理 overall 150 回合/胜率 45.33%/ROI 16.11%/净额 +4.8321B（Δ净额 +0.3957B）。
- **HHR recent**：对照 39 回合/胜率 38.46%/ROI -1.40%/净额 -0.1092B；处理 41 回合/胜率 39.02%/ROI 1.87%/净额 +0.1536B（ΔROI +3.27pt，Δ净额 +0.2628B）。

## 3. DROP/KEEP + ex-top1/2 + band 分布

### 3.1 GD1

| 集合 | token/回合数 | 胜率 | ROI | 净额(B) | 成本(B) |
|---|---|---|---|---|---|
| ADDED（处理有、对照无） | 34 | 44.12% | -1.95% | -0.1325 | 6.80 |
| DROPPED（对照有、处理无） | 0 | — | — | 0 | 0 |
| SHARED（两臂共有，处理口径） | 570 | 39.65% | 17.38% | +19.8152 | 114.00 |
| SHARED（两臂共有，对照口径） | 570 | 39.65% | 17.41% | +19.8420 | 114.00 |

- 逐窗新增/缺失 token：w0: +7/-0（新增回合 ROI 5.01%，净额 +0.0702B）；w1: +4/-0（新增回合 ROI -4.45%，净额 -0.0356B）；w2: +10/-0（新增回合 ROI -3.46%，净额 -0.0691B）；w3: +9/-0（新增回合 ROI -0.97%，净额 -0.0175B）；w4: +4/-0（新增回合 ROI -10.05%，净额 -0.0804B）
- **ADDED 剔除 top1**：n=33 ROI -3.45% 净额 -0.2279B；**剔除 top2**：n=32 ROI -5.01% 净额 -0.3205B。
  - ADDED 前 5 贡献：BurnBall(w2) +0.0955B/47.73%；Rattle(w0) +0.0925B/46.26%；力工(w3) +0.0572B/28.61%；CHEPE(w0) +0.0485B/24.23%；一挖一麻袋(w4) +0.0430B/21.49%
- SHARED 中有 1 只 token 两臂 PnL 不同（非新增，但结果受阈值影响的入场时点/价格变化）：夯(w2) 对照 +0.5740B → 处理 +0.5472B（买入时刻 2026-12-15T01:23:08.45+00:00 → 2026-12-15T01:22:18.05+00:00，卖出腿 毕业事件全清）。
- **机制验证（对照侧被谁拦）**：ADDED 34 只 token 在对照臂全部存在“**唯一被拦 FP 臂=本次改动臂**”的信号（sole changed-arm = 34/34），零只因其它臂/无信号差异；即新增成交可由单一变量完全解释（改动臂代码 `factor_gate_high_hold_peak_dry` / reason `high_hold_peak_dry`）。
- ADDED 最差 5 只：벨라(w2) -0.0714B/-35.72% 退sell_4_2；羊飞(w3) -0.0567B/-28.34% 退sell_2_1；丁未(w4) -0.0520B/-25.99% 退sell_2_1；孤独的狼(w4) -0.0484B/-24.18% 退sell_2_1；羊具(w2) -0.0456B/-22.80% 退sell_2_1

**Band 分布（postPeakLiqPct；处理臂 HHR 回合）**
| band | n | 胜率 | ROI | 净额(B) | 近期 n / ROI |
|---|---|---|---|---|---|
| <=4 | 32 | 46.88% | 7.32% | +0.4684 | 10 / 4.98% |
| (4,8] | 65 | 43.08% | 6.18% | +0.8031 | 17 / -2.78% |
| (8,15] | 51 | 47.06% | 10.64% | +1.0853 | 16 / -5.46% |
| >15 | 23 | 47.83% | 42.54% | +1.9570 | 6 / 7.85% |
| null | 4 | 50.00% | -4.59% | -0.0367 | 1 / 0.30% |

- 放行区间 HHR 侧（(4,8]）：n=65，胜率 43.08%，ROI 6.18%，净额 +0.8031B；ADDED 集是该区间与本轮真正从对照被拦转成交的交集（34 只），并非区间内所有回合都归因本轮（部分区间内 token 对照经其它信号已成交=SHARED）。

### 3.2 GD2

| 集合 | token/回合数 | 胜率 | ROI | 净额(B) | 成本(B) |
|---|---|---|---|---|---|
| ADDED（处理有、对照无） | 9 | 33.33% | 22.16% | +0.3988 | 1.80 |
| DROPPED（对照有、处理无） | 0 | — | — | 0 | 0 |
| SHARED（两臂共有，处理口径） | 570 | 39.65% | 17.40% | +19.8389 | 114.00 |
| SHARED（两臂共有，对照口径） | 570 | 39.65% | 17.41% | +19.8420 | 114.00 |

- 逐窗新增/缺失 token：w0: +0/-0（新增回合 ROI 0.00%，净额 +0.0000B）；w1: +2/-0（新增回合 ROI 65.69%，净额 +0.2628B）；w2: +3/-0（新增回合 ROI 41.06%，净额 +0.2463B）；w3: +2/-0（新增回合 ROI -19.88%，净额 -0.0795B）；w4: +2/-0（新增回合 ROI -7.69%，净额 -0.0308B）
- **ADDED 剔除 top1**：n=8 ROI 5.23% 净额 +0.0837B；**剔除 top2**：n=7 ROI -15.97% 净额 -0.2236B。
  - ADDED 前 5 贡献：早安暴富(w2) +0.3152B/157.59%；KATAKANA(w1) +0.3072B/153.62%；Ginbato(w4) +0.0112B/5.58%；羊来(w2) -0.0185B/-9.25%；miehao(w3) -0.0377B/-18.86%
- SHARED 中有 1 只 token 两臂 PnL 不同（非新增，但结果受阈值影响的入场时点/价格变化）：¥(w3) 对照 -0.0303B → 处理 -0.0334B（买入时刻 2026-12-12T03:32:52.45+00:00 → 2026-12-12T03:32:22.3+00:00，卖出腿 下跌止损A-趋势确认全清）。
- **机制验证（对照侧被谁拦）**：ADDED 9 只 token 在对照臂全部存在“**唯一被拦 FP 臂=本次改动臂**”的信号（sole changed-arm = 9/9），零只因其它臂/无信号差异；即新增成交可由单一变量完全解释（改动臂代码 `factor_gate_high_hold_ma60_deep_fall` / reason `high_hold_ma60_deep_fall`）。
- ADDED 最差 5 只：TESLA(w2) -0.0503B/-25.17% 退sell_2_1；POICHONK(w1) -0.0445B/-22.24% 退sell_8_1；白色雄鹰(w4) -0.0419B/-20.96% 退sell_8_1；上岸(w3) -0.0418B/-20.89% 退sell_17_0；miehao(w3) -0.0377B/-18.86% 退sell_2_1

**Band 分布（priceMa60SlopePct；处理臂 HHR 回合）**
| band | n | 胜率 | ROI | 净额(B) | 近期 n / ROI |
|---|---|---|---|---|---|
| <-20 | 0 | 0.00% | 0.00% | +0.0000 | 0 / 0.00% |
| [-20,-15) | 10 | 30.00% | 18.27% | +0.3655 | 2 / 65.69% |
| [-15,-10) | 12 | 25.00% | -2.58% | -0.0620 | 2 / -5.93% |
| [-10,0) | 53 | 49.06% | 18.31% | +1.9404 | 12 / -7.92% |
| >=0 | 73 | 47.95% | 17.40% | +2.5400 | 25 / 2.09% |
| null | 2 | 50.00% | 12.06% | +0.0483 | 0 / 0.00% |

- 放行区间 HHR 侧（[-20,-15)）：n=10，胜率 30.00%，ROI 18.27%，净额 +0.3655B；ADDED 集是该区间与本轮真正从对照被拦转成交的交集（9 只），并非区间内所有回合都归因本轮（部分区间内 token 对照经其它信号已成交=SHARED）。

## 4. 金狗实际放行对账

### 4.1 GD1 金狗（golden-dog-w0 58 + w1 81 = 139 地址全扫描）

- 状态分布：新增放行并买入 **4**；两臂均买入 25；对照买而处理未买（lost）0；处理有信号但全部被拦 71；处理无买信号 39；处理执行信号未成交 0。
- 未买入金狗原因分类（处理臂）：被后续门拦 1 只（福咩咩(w1) @ bp:bp_gate_assessment）；全部被 FP 拦 70 只；无信号 39 只。
- 新增放行金狗合计：n=4，胜率 75.00%，ROI 4.85%，净额 +0.0388B；剔除 top1 后 n=3 ROI -1.62% 净额 -0.0097B；剔除 top2 后 n=2 ROI -9.26% 净额 -0.0371B。

**新增放行金狗逐只明细**
| 代号 | 窗口 | 地址 | 处理后 FIFO 净额(B) | ROI | 入场 signal(postPeakLiqPct/priceMa60SlopePct) | 对照是否买 / 对照拦门 codes | 退出卖腿（FIFO 分摊净额 B） |
|---|---|---|---|---|---|---|---|
| CHEPE | w0 | `0x89a2b755de7dd7a4623e7da16d412bab83e17777` | +0.0485 | 24.23% | 4.14 / 7.71 | 未买（factor_gate_high_hold_60s_band, factor_gate_high_hold_peak_dry） | sell_17_0 高点回撤锁利-即刻全清(0.24846332) |
| Fsoul | w0 | `0x410c436566de602735fce487de9cb5840ee07777` | +0.0274 | 13.68% | 5.31 / -5.68 | 未买（factor_gate_mm_notorious_holder, factor_gate_high_hold_peak_dry, factor_gate_mm_multi_wallet_bundle, factor_gate_mm_pulse_leg, factor_gate_high_hold_60s_band） | sell_17_0 高点回撤锁利-即刻全清(0.22735243) |
| 串子 | w1 | `0x6a84438a4b7551529669564022dff424ccd17777` | -0.0395 | -19.77% | 7.38 / -1.12 | 未买（factor_gate_high_hold_peak_dry） | sell_2_1 下跌止损A-趋势确认全清(0.16045632) |
| Devbuy | w1 | `0x870724bf35cd8c773b619e29d95b9b1566327777` | +0.0025 | 1.25% | 4.34 / -6.82 | 未买（factor_gate_high_hold_peak_dry, factor_gate_mm_exact_roundtrip, factor_gate_high_hold_60s_band） | sell_0_0 断流止损-无成交超时55s全清（稀疏盘豁免：没热∧没人卖∧人少 → 120s）(0.20249083) |

**预注册 sole 票逐只对账（含 skeptic 备注票）**
| 代号 | 窗口 | 地址 | 处理结果 | 对照状态/拦门 | 处理 BUY 信号 trace |
|---|---|---|---|---|---|
| CHEPE | w0 | `0x89a2b755de7dd7a4623e7da16d412bab83e17777` | 买入 FIFO +0.0485B / ROI 24.23%；卖腿 sell_17_0(0.24846332) | 对照未买：factor_gate_high_hold_60s_band, factor_gate_high_hold_peak_dry | BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_60s_band fc=high_hold_60s_band arms=high_hold_60s_band+high_hold_mean180_premium af=not_reached/near_alive cheat=not_reached bp=not_reached pp=null ma=17.94]<br>EXEC[high_hold_retail/buy_2_27 gatePass=true primary=null fc=pass af=policy_pass/near_dead cheat=healthy/policy_pass bp=pass pp=4.14 ma=7.71] |
| Fsoul | w0 | `0x410c436566de602735fce487de9cb5840ee07777` | 买入 FIFO +0.0274B / ROI 13.68%；卖腿 sell_17_0(0.22735243) | 对照未买：factor_gate_mm_notorious_holder, factor_gate_high_hold_peak_dry, factor_gate_mm_multi_wallet_bundle, factor_gate_mm_pulse_leg, factor_gate_high_hold_60s_band | BLOCK[market_maker_regular_pit/buy_1_26 gatePass=false primary=fp:factor_gate_mm_notorious_holder fc=mm_notorious_holder arms=mm_notorious_holder+mm_big_block_buy+mm_holder_recent4_weak af=not_reached/near_alive cheat=not_reached bp=not_reached pp=27.91 ma=null]<br>EXEC[high_hold_retail/buy_2_27 gatePass=true primary=null fc=pass af=policy_pass/near_alive cheat=healthy/policy_pass bp=pass pp=5.31 ma=-5.68]<br>BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_60s_band fc=high_hold_60s_band arms=high_hold_60s_band af=not_reached/near_alive cheat=not_reached bp=not_reached pp=5.38 ma=8.41]<br>BLOCK[market_maker_regular_pit/buy_1_26 gatePass=false primary=fp:factor_gate_mm_multi_wallet_bundle fc=mm_multi_wallet_bundle arms=mm_multi_wallet_bundle+mm_big_block_buy af=not_reached/near_alive cheat=not_reached bp=not_reached pp=29.21 ma=null]<br>BLOCK[market_maker_regular_pit/buy_1_26 gatePass=false primary=fp:factor_gate_mm_pulse_leg fc=mm_pulse_leg arms=mm_pulse_leg+mm_burst_then_dry+mm_multi_wallet_bundle+mm_big_block_buy+mm_uniform_buy_amount af=not_reached/near_alive cheat=not_reached bp=not_reached pp=10.74 ma=null]<br>BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_60s_band fc=high_hold_60s_band arms=high_hold_60s_band+high_hold_mean180_premium af=not_reached/near_alive cheat=not_reached bp=not_reached pp=5.37 ma=41.85] |
| 串子 | w1 | `0x6a84438a4b7551529669564022dff424ccd17777` | 买入 FIFO -0.0395B / ROI -19.77%；卖腿 sell_2_1(0.16045632) | 对照未买：factor_gate_high_hold_peak_dry | BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_60s_band fc=high_hold_60s_band arms=high_hold_60s_band+high_hold_holder_shrink af=not_reached/near_alive cheat=not_reached bp=not_reached pp=7.38 ma=-0.73]<br>BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_mean180_premium fc=high_hold_mean180_premium arms=high_hold_mean180_premium af=not_reached/near_decay cheat=not_reached bp=not_reached pp=7.38 ma=8.54]<br>EXEC[high_hold_retail/buy_2_27 gatePass=true primary=null fc=pass af=policy_pass/near_dead cheat=healthy/policy_pass bp=pass pp=7.38 ma=-1.12] |
| Devbuy | w1 | `0x870724bf35cd8c773b619e29d95b9b1566327777` | 买入 FIFO +0.0025B / ROI 1.25%；卖腿 sell_0_0(0.20249083) | 对照未买：factor_gate_high_hold_peak_dry, factor_gate_mm_exact_roundtrip, factor_gate_high_hold_60s_band | BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_60s_band fc=high_hold_60s_band arms=high_hold_60s_band+high_hold_mean180_premium+high_hold_near_peak_high_cap af=not_reached/near_alive cheat=not_reached bp=not_reached pp=6.05 ma=-13.48]<br>EXEC[high_hold_retail/buy_2_27 gatePass=true primary=null fc=pass af=policy_pass/near_dead cheat=healthy/policy_pass bp=pass pp=4.34 ma=-6.82]<br>BLOCK[market_maker_late_pit/buy_4_31 gatePass=false primary=fp:factor_gate_mm_exact_roundtrip fc=mm_exact_roundtrip arms=mm_exact_roundtrip+mm_top2_bundle_hold_low af=not_reached/time_structure cheat=not_reached bp=not_reached pp=6.58 ma=101.88] |
| 몰티즈 | w1 | `0x72765abf9d8e333ad22bf6d220664b6799087777` | 未买入（treatment_signals_all_blocked） | 对照未买：factor_gate_high_hold_holder_shrink, factor_gate_high_hold_60s_band | BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_holder_shrink fc=high_hold_holder_shrink arms=high_hold_holder_shrink af=not_reached/time_structure cheat=not_reached bp=not_reached pp=11.39 ma=1.45]<br>BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_60s_band fc=high_hold_60s_band arms=high_hold_60s_band+high_hold_ma60_deep_fall+high_hold_holder_shrink af=not_reached/near_alive cheat=not_reached bp=not_reached pp=11.39 ma=-17.66] |

### 4.2 GD2 金狗（golden-dog-w0 58 + w1 81 = 139 地址全扫描）

- 状态分布：新增放行并买入 **1**；两臂均买入 25；对照买而处理未买（lost）0；处理有信号但全部被拦 74；处理无买信号 39；处理执行信号未成交 0。
- 未买入金狗原因分类（处理臂）：被后续门拦 0 只（无）；全部被 FP 拦 74 只；无信号 39 只。
- 新增放行金狗合计：n=1，胜率 100.00%，ROI 153.62%，净额 +0.3072B；剔除 top1 后 n=0 ROI 0.00% 净额 +0.0000B；剔除 top2 后 n=0 ROI 0.00% 净额 +0.0000B。

**新增放行金狗逐只明细**
| 代号 | 窗口 | 地址 | 处理后 FIFO 净额(B) | ROI | 入场 signal(postPeakLiqPct/priceMa60SlopePct) | 对照是否买 / 对照拦门 codes | 退出卖腿（FIFO 分摊净额 B） |
|---|---|---|---|---|---|---|---|
| KATAKANA | w1 | `0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777` | +0.3072 | 153.62% | 5.89 / -18.7 | 未买（factor_gate_high_hold_peak_dry, factor_gate_high_hold_60s_band, factor_gate_high_hold_ma60_deep_fall） | sell_5_3 毕业止盈①-进度90%卖半(0.27113147)；sell_7_7 收益100%止盈-回踩落袋1卡(0.12759714)；sell_17_0 高点回撤锁利-即刻全清(0.10851426) |

**预注册 sole 票逐只对账（含 skeptic 备注票）**
| 代号 | 窗口 | 地址 | 处理结果 | 对照状态/拦门 | 处理 BUY 信号 trace |
|---|---|---|---|---|---|
| KATAKANA | w1 | `0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777` | 买入 FIFO +0.3072B / ROI 153.62%；卖腿 sell_5_3(0.27113147)；sell_7_7(0.12759714)；sell_17_0(0.10851426) | 对照未买：factor_gate_high_hold_peak_dry, factor_gate_high_hold_60s_band, factor_gate_high_hold_ma60_deep_fall | EXEC[high_hold_retail/buy_2_27 gatePass=true primary=null fc=pass af=policy_pass/near_alive cheat=healthy/policy_pass bp=pass pp=5.89 ma=-18.7]<br>BLOCK[high_hold_retail/buy_2_27 gatePass=false primary=fp:factor_gate_high_hold_60s_band fc=high_hold_60s_band arms=high_hold_60s_band+high_hold_ma60_deep_fall af=not_reached/near_alive cheat=not_reached bp=not_reached pp=6.56 ma=-34.19] |

- **skeptic 备注 GD-P-1 w1 몰티즈**：golden 名单地址 `0x72765abf9d8e333ad22bf6d220664b6799087777` 处理臂仍**未买入**（2 条 BUY 信号主拒分别为 `high_hold_holder_shrink` 与 `high_hold_60s_band`，fire 帧 postPeakLiqPct=11.39，非 (4,8] 区间；T424b 静态审计中 pp=4.5/4.85 的 sole 信号在引擎实际 fire 帧不存在）。另有同名不同址 w1 몰티즈 `0x739f8febef14d25d389c322f749044c2e5f97777` 在 GD-P-1 被新增放行买入 +0.0075B（+3.75%），属普通新增票（见 4.3 新增名单），不是 golden 名单那只。
- **普通票新增放行（ADDED 全量，非仅金狗）**：
  - GD1：34 只全是 high_hold_retail，合计 -0.1325B / ROI -1.95% / 胜率 44.12%；前 8 正贡献：BurnBall(w2) +0.0955B/47.73%；Rattle(w0) +0.0925B/46.26%；力工(w3) +0.0572B/28.61%；CHEPE(w0) +0.0485B/24.23%；一挖一麻袋(w4) +0.0430B/21.49%；BC(w2) +0.0371B/18.57%；GOT(w3) +0.0309B/15.45%；Fsoul(w0) +0.0274B/13.68%；最差 5：벨라(w2) -0.0714B/-35.72%；羊飞(w3) -0.0567B/-28.34%；丁未(w4) -0.0520B/-25.99%；孤独的狼(w4) -0.0484B/-24.18%；羊具(w2) -0.0456B/-22.80%。
    - 明显坏票/大亏：最差单票 벨라 -0.0714B（-35.72%）；成本固定 0.2B/回合，最差为区间内常规止损类离场，未见异常大额亏损。
  - GD2：9 只全是 high_hold_retail，合计 +0.3988B / ROI 22.16% / 胜率 33.33%；前 8 正贡献：早安暴富(w2) +0.3152B/157.59%；KATAKANA(w1) +0.3072B/153.62%；Ginbato(w4) +0.0112B/5.58%；羊来(w2) -0.0185B/-9.25%；miehao(w3) -0.0377B/-18.86%；上岸(w3) -0.0418B/-20.89%；白色雄鹰(w4) -0.0419B/-20.96%；POICHONK(w1) -0.0445B/-22.24%；最差 5：TESLA(w2) -0.0503B/-25.17%；POICHONK(w1) -0.0445B/-22.24%；白色雄鹰(w4) -0.0419B/-20.96%；上岸(w3) -0.0418B/-20.89%；miehao(w3) -0.0377B/-18.86%。
    - 明显坏票/大亏：最差单票 TESLA -0.0503B（-25.17%）；成本固定 0.2B/回合，最差为区间内常规止损类离场，未见异常大额亏损。

## 5. 右尾保护（对照臂 top5/top10、ROI≥100%、毕业回合）

### 5.1 GD1
- 对照 top5（按净额）缺失数：**0**；top10 缺失：**0**；按 ROI top5 缺失：**0**；按 ROI top10 缺失：**0**。

| 对照 top5（按净额） | 窗口 | 类型 | 对照净额(B) | 对照 ROI | 处理是否在场 | 处理净额(B) | 处理 ROI |
|---|---|---|---|---|---|---|---|
| Nihao `0x33d268b028b450d9570ec7c073216f0befac7777` | w2 | mm_early_confirm | +0.8059 | 402.96% | 是 | +0.8059 | 402.96% |
| 周继平 `0x79404b07254bebcdd4a2a67ab7b3a959d12f7777` | w4 | mm_early_confirm | +0.7998 | 399.90% | 是 | +0.7998 | 399.90% |
| ISO13133 `0x1dcf03f4faa52a3a2e602fdbb9d21c2d0cd37777` | w4 | high_hold_retail | +0.7429 | 371.44% | 是 | +0.7429 | 371.44% |
| 喜羊羊 `0x72427f7d4e3a284859df6f3f0c4209a393eb7777` | w3 | mm_early_confirm | +0.7094 | 354.72% | 是 | +0.7094 | 354.72% |
| AYKANYSH `0xf1968bea106e7f7411994fe00e37de08af747777` | w4 | high_hold_retail | +0.7001 | 350.05% | 是 | +0.7001 | 350.05% |

- 对照 top10（按净额）全部在场=true；明细：Nihao(w2) +0.8059B/402.96%；周继平(w4) +0.7998B/399.90%；ISO13133(w4) +0.7429B/371.44%；喜羊羊(w3) +0.7094B/354.72%；AYKANYSH(w4) +0.7001B/350.05%；黑羊(w3) +0.6621B/331.03%；FIST(w4) +0.6132B/306.58%；羊来(w4) +0.5978B/298.92%；夯(w2) +0.5740B/286.99%；汤圆(w2) +0.5612B/280.61%
- 对照 top5/top10（按 ROI）：top5=Nihao 402.96%；周继平 399.90%；ISO13133 371.44%；喜羊羊 354.72%；AYKANYSH 350.05%；top10 缺失=0。
- **ROI≥100% 大赢家**：对照 57 只，处理臂 57 只；**误伤（对照大赢家处理缺失）= 0**；缺失名单：无。
- **毕业回合**（口径：FIFO 卖出分配到的卖信号 strategyName 含「毕业」或 strategyId ∈ {graduationSell, sell_5_3}）：对照 35 个 token（事件全清 + 毕业止盈①），处理 35 个；两臂共有 35 个；**误伤=0**；处理独有新增=0 个。
- 对照 35 个毕业回合 token 清单（token/窗口/净额/ROI/处理在场）：FLOOR(w0) +0.3741B/187.05%→在场；大孜然(w0) +0.3082B/154.09%→在场；埃隆皇帝(w0) +0.2929B/146.46%→在场；美绵绵祥绵绵善绵绵(w1) +0.4228B/211.38%→在场；BOME(w1) +0.3791B/189.57%→在场；C20BNB(w1) +0.0957B/47.87%→在场；BURN(w2) +0.3644B/182.20%→在场；Hooke(w2) +0.2777B/138.84%→在场；K线人生(w2) +0.1137B/56.85%→在场；FLAPPY(w2) +0.5192B/259.59%→在场；汤圆(w2) +0.5612B/280.61%→在场；Nihao(w2) +0.8059B/402.96%→在场；羊高(w2) +0.3269B/163.43%→在场；羴(w2) +0.3755B/187.75%→在场；galaxycoin(w2) +0.4582B/229.08%→在场；羊高(w2) +0.3545B/177.24%→在场；夯(w2) +0.5740B/286.99%→在场；QI(w3) +0.2326B/116.31%→在场；中式英语(w3) +0.4088B/204.40%→在场；黑羊(w3) +0.6621B/331.03%→在场；喜羊羊(w3) +0.7094B/354.72%→在场；我羊你啊(w3) +0.4472B/223.59%→在场；Unknown(w3) +0.2835B/141.74%→在场；菜猫猫(w3) +0.4823B/241.17%→在场；BNCT(w3) +0.2541B/127.04%→在场；FIST(w4) +0.6132B/306.58%→在场；肥强(w4) +0.5430B/271.48%→在场；周继平(w4) +0.7998B/399.90%→在场；CHAINWORKS(w4) +0.5522B/276.12%→在场；暴力雪球(w4) +0.2718B/135.90%→在场；BRUNES(w4) +0.3279B/163.95%→在场；1(w4) +0.4699B/234.97%→在场；AYKANYSH(w4) +0.7001B/350.05%→在场；ISO13133(w4) +0.7429B/371.44%→在场；BWBF(w4) +0.5283B/264.17%→在场。
- 大赢家明细（对照 ROI≥100% 全部 57 只均在 JSON rightTail.bigWinnersControl，处理缺失 0）：前 5：Nihao(w2) 402.96%/+0.8059B；周继平(w4) 399.90%/+0.7998B；ISO13133(w4) 371.44%/+0.7429B；喜羊羊(w3) 354.72%/+0.7094B；AYKANYSH(w4) 350.05%/+0.7001B。

### 5.2 GD2
- 对照 top5（按净额）缺失数：**0**；top10 缺失：**0**；按 ROI top5 缺失：**0**；按 ROI top10 缺失：**0**。

| 对照 top5（按净额） | 窗口 | 类型 | 对照净额(B) | 对照 ROI | 处理是否在场 | 处理净额(B) | 处理 ROI |
|---|---|---|---|---|---|---|---|
| Nihao `0x33d268b028b450d9570ec7c073216f0befac7777` | w2 | mm_early_confirm | +0.8059 | 402.96% | 是 | +0.8059 | 402.96% |
| 周继平 `0x79404b07254bebcdd4a2a67ab7b3a959d12f7777` | w4 | mm_early_confirm | +0.7998 | 399.90% | 是 | +0.7998 | 399.90% |
| ISO13133 `0x1dcf03f4faa52a3a2e602fdbb9d21c2d0cd37777` | w4 | high_hold_retail | +0.7429 | 371.44% | 是 | +0.7429 | 371.44% |
| 喜羊羊 `0x72427f7d4e3a284859df6f3f0c4209a393eb7777` | w3 | mm_early_confirm | +0.7094 | 354.72% | 是 | +0.7094 | 354.72% |
| AYKANYSH `0xf1968bea106e7f7411994fe00e37de08af747777` | w4 | high_hold_retail | +0.7001 | 350.05% | 是 | +0.7001 | 350.05% |

- 对照 top10（按净额）全部在场=true；明细：Nihao(w2) +0.8059B/402.96%；周继平(w4) +0.7998B/399.90%；ISO13133(w4) +0.7429B/371.44%；喜羊羊(w3) +0.7094B/354.72%；AYKANYSH(w4) +0.7001B/350.05%；黑羊(w3) +0.6621B/331.03%；FIST(w4) +0.6132B/306.58%；羊来(w4) +0.5978B/298.92%；夯(w2) +0.5740B/286.99%；汤圆(w2) +0.5612B/280.61%
- 对照 top5/top10（按 ROI）：top5=Nihao 402.96%；周继平 399.90%；ISO13133 371.44%；喜羊羊 354.72%；AYKANYSH 350.05%；top10 缺失=0。
- **ROI≥100% 大赢家**：对照 57 只，处理臂 59 只；**误伤（对照大赢家处理缺失）= 0**；缺失名单：无。
- **毕业回合**（口径：FIFO 卖出分配到的卖信号 strategyName 含「毕业」或 strategyId ∈ {graduationSell, sell_5_3}）：对照 35 个 token（事件全清 + 毕业止盈①），处理 37 个；两臂共有 35 个；**误伤=0**；处理独有新增=2 个：KATAKANA(w1) +0.3072B/153.62%（毕业事件=false, 毕业止盈①=true）；早安暴富(w2) +0.3152B/157.59%（毕业事件=true, 毕业止盈①=false）。
- 对照 35 个毕业回合 token 清单（token/窗口/净额/ROI/处理在场）：FLOOR(w0) +0.3741B/187.05%→在场；大孜然(w0) +0.3082B/154.09%→在场；埃隆皇帝(w0) +0.2929B/146.46%→在场；美绵绵祥绵绵善绵绵(w1) +0.4228B/211.38%→在场；BOME(w1) +0.3791B/189.57%→在场；C20BNB(w1) +0.0957B/47.87%→在场；BURN(w2) +0.3644B/182.20%→在场；Hooke(w2) +0.2777B/138.84%→在场；K线人生(w2) +0.1137B/56.85%→在场；FLAPPY(w2) +0.5192B/259.59%→在场；汤圆(w2) +0.5612B/280.61%→在场；Nihao(w2) +0.8059B/402.96%→在场；羊高(w2) +0.3269B/163.43%→在场；羴(w2) +0.3755B/187.75%→在场；galaxycoin(w2) +0.4582B/229.08%→在场；羊高(w2) +0.3545B/177.24%→在场；夯(w2) +0.5740B/286.99%→在场；QI(w3) +0.2326B/116.31%→在场；中式英语(w3) +0.4088B/204.40%→在场；黑羊(w3) +0.6621B/331.03%→在场；喜羊羊(w3) +0.7094B/354.72%→在场；我羊你啊(w3) +0.4472B/223.59%→在场；Unknown(w3) +0.2835B/141.74%→在场；菜猫猫(w3) +0.4823B/241.17%→在场；BNCT(w3) +0.2541B/127.04%→在场；FIST(w4) +0.6132B/306.58%→在场；肥强(w4) +0.5430B/271.48%→在场；周继平(w4) +0.7998B/399.90%→在场；CHAINWORKS(w4) +0.5522B/276.12%→在场；暴力雪球(w4) +0.2718B/135.90%→在场；BRUNES(w4) +0.3279B/163.95%→在场；1(w4) +0.4699B/234.97%→在场；AYKANYSH(w4) +0.7001B/350.05%→在场；ISO13133(w4) +0.7429B/371.44%→在场；BWBF(w4) +0.5283B/264.17%→在场。
- 大赢家明细（对照 ROI≥100% 全部 57 只均在 JSON rightTail.bigWinnersControl，处理缺失 0）：前 5：Nihao(w2) 402.96%/+0.8059B；周继平(w4) 399.90%/+0.7998B；ISO13133(w4) 371.44%/+0.7429B；喜羊羊(w3) 354.72%/+0.7094B；AYKANYSH(w4) 350.05%/+0.7001B。

## 6. 结论要点（仅数据事实）

| 预注册标准 | GD-P-1 | GD-P-2 |
|---|---|---|
| 近期（w0/w1）ΔROI > 0 | ❌ 未通过（-0.17pt） | ✅ 通过（+0.64pt） |
| 近期 2/2 窗改善（严格 ΔROI>0） | ❌ 未通过（1/2：w0 +0.33%，w1 -0.54%） | ❌ 未通过（1/2：w0 +0.00% 持平，w1 +1.16%） |
| 任一近期窗回落 ≤ 1.5pt | ✅ 通过（最大回落 0.54pt） | ✅ 通过（最大回落 0pt） |
| top5 / top10 误伤 = 0 | ✅ 通过（top5=0，top10=0，ROI top5/10=0/0） | ✅ 通过（top5=0，top10=0，ROI top5/10=0/0） |
| 大赢家/毕业回合误伤 = 0 | ✅ 通过（大赢家缺失 0，毕业回合缺失 0） | ✅ 通过（大赢家缺失 0，毕业回合缺失 0） |
| 完整性三条/对账/未匹配全 0 | ✅ 通过 | ✅ 通过 |
| **预注册标准合计** | **未全部通过**（未达：recentDeltaRoiPositive、recentImprovedWindows2of2） | **未全部通过**（未达：recentImprovedWindows2of2） |

**近期收益绝对水平 vs 15% 收益率目标**

| 指标 | 对照 | GD-P-1 | GD-P-2 |
|---|---|---|---|
| 策略整体 recent(w0/w1) ROI | 4.79% | 4.62% | 5.43% |
| 策略整体 overall 五窗 ROI | 17.41% | 16.29% | 17.48% |
| HHR recent ROI（n=对照 39 / GD1 50 / GD2 41） | -1.40% | -0.75% | 1.87% |
| HHR overall 五窗 ROI | 15.73% | 12.22% | 16.11% |
| 是否达到 15%（策略 recent / HHR recent） | — | 否 / 否 | 否 / 否 |
| 是否达到 15%（策略 overall / HHR overall） | — | 是 / 否 | 是 / 是 |

**数据事实清单（GD-P-1 / GD-P-2）**

- **GD-P-1（peak_dry 8→4）**：整体 ΔROI -1.12pt（17.41%→16.29%），净额 -0.1593B；近期 ΔROI -0.17pt，近期仅 1/2 窗改善（w0 +0.33 / w1 −0.54），无窗回落 >1.5pt；新增 34 只 HHR 票（对照侧全部为本次改动臂 sole 拦截），合计 **-0.1325B / ROI -1.95%**（15 正 / 18 负 / 1 平；ex-top1 -0.2279B，ex-top2 -0.3205B，非单票驱动，呈广谱负贡献）；HHR overall ROI 15.73%→12.22%；金狗放行 4 只（CHEPE/Fsoul/串子/Devbuy，合计 +0.0388B / ROI 4.85%，3 胜 1 负，ex-top1 -0.0097B / ex-top2 -0.0371B）；一只有信号金狗在 FP 后被 BP 门拦（福咩咩 bp_gate_assessment）；右尾/大赢家/毕业误伤 0；完整性 0。
- **GD-P-2（ma60 -15→-20）**：整体 ΔROI +0.07pt（17.41%→17.48%），净额 +0.3957B；近期 ΔROI +0.64pt（4.79%→5.43%），近期改善数 1/2（w0 0.00 持平，w1 +1.16），近期最大回落 0pt（无回落）；新增 9 只 HHR 票（对照侧全部 sole 拦截），合计 **+0.3988B / ROI 22.16%**，但由 **早安暴富(+0.3152B) + KATAKANA(+0.3072B)** 两只大赢家驱动：ex-top1 +0.0837B / ROI 5.23%，ex-top2 **-0.2236B / ROI -15.97%**；HHR overall ROI 15.73%→16.11%、HHR recent ROI -1.40%→1.87%（仍 <15%）；金狗放行 1 只 KATAKANA +0.3072B / ROI 153.62%（恰好是新增 top2 之一；其卖腿含毕业止盈①+收益100%止盈+高点回撤锁利，属毕业回合）；右尾/大赢家/毕业误伤 0（处理臂毕业回合 35→37，新增 2 只即 KATAKANA 与早安暴富）；完整性 0。

**15% 收益率目标**：两处理臂策略整体 recent ROI 仅 4.62% / 5.43%（HHR recent −0.75% / 1.87%），**均未达到 15% 近期收益率目标**；全五窗 overall HHR ROI GD1 12.22%（未达） / GD2 16.11%（达 15%，但 recent 仅 1.87% 且由 2 票大赢家支撑）。

---
产物：`review/ab-deep-gd1.json`、`review/ab-deep-gd2.json`（含全部逐窗/逐类型/逐票/逐信号明细）、`review/ab-deep-review.md`。
