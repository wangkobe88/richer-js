# 本轮五窗基线 · loop-20261221-0237Z

- commit `891b7a51` / PT288 / FP146 / SPT6 / trading-standard-v1 v175
- anchor `2026-12-21T02:00:00Z`
- 总体：**349 回合 / 49.57% / ROI 28.80% / +20.1035 BNB / 成本 69.8 BNB**

## 逐窗

| window | n | 胜率% | ROI% | 净额B |
|---|---:|---:|---:|---:|
| w0 | 44 | 43.18 | 6.66 | +0.5862 |
| w1 | 61 | 44.26 | 23.76 | +2.8990 |
| w2 | 80 | 47.50 | 19.45 | +3.1128 |
| w3 | 95 | 58.95 | 51.16 | +9.7209 |
| w4 | 69 | 47.83 | 27.43 | +3.7847 |

## 分 pointType

| pointType | n | 胜率% | ROI% | 净额B | recent n | recent 胜率% | recent ROI% |
|---|---:|---:|---:|---:|---:|---:|---:|
| mm_early_confirm | 89 | 46.07 | 31.33 | +5.5771 | 23 | 26.09 | 3.54 |
| mm_early_organic_momentum | 120 | 44.17 | 18.62 | +4.4683 | 44 | 47.73 | 27.03 |
| high_hold_retail | 72 | 59.72 | 30.29 | +4.3612 | 24 | 54.17 | 8.21 |
| market_maker_late_pit | 12 | 75.00 | 87.60 | +2.1024 | 2 | 50.00 | 40.94 |
| market_maker_regular_pit | 18 | 44.44 | 52.83 | +1.9020 | 6 | 33.33 | 22.14 |
| high_momentum_cool_turnover | 31 | 51.61 | 19.74 | +1.2240 | 4 | 75.00 | 24.84 |
| market_maker_rhythm_pit | 7 | 42.86 | 33.46 | +0.4684 | 2 | 0.00 | -19.52 |

## 弱类型

- **mm_early_confirm**：全窗 89 / 46.07% / ROI 31.33%；recent 23 / 26.09% / ROI 3.54%（recent(w0/w1) roiPct 3.54 < 15；recent(w0/w1) winRatePct 26.09 < 30）
- **high_hold_retail**：全窗 72 / 59.72% / ROI 30.29%；recent 24 / 54.17% / ROI 8.21%（recent(w0/w1) roiPct 8.21 < 15）

## 完整性

- 五窗 RC=0、ERROR/WRITE_FAIL/GATE_EXC 全 0、`收益统计已写入`、PT288/v175 横幅匹配
- funnel：全部 unmatchedBuyTrades=0 / unmatchedRounds=0 / officialErrors=0 / mismatchTokens=0
