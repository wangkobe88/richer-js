# 改进点清单 · loop-20261221-0018Z

范围：Track A 已有 pointType 优化（Track A1 收紧 + Track A2 误伤/放宽/拆门）；新五窗 anchor 2026-12-21T00:00Z。

## pointtype-mm_early_confirm.json（loop-pointtype-analyst · mm_early_confirm）
- improvementIdeas 留痕：321 条（完整见 findings JSON）

| 候选 | 类型 | 方向 | 条件/动作 | DROP/释放要点 | 状态 |
|---|---|---|---|---|---|
| A1-early-1 | gate_arm | add_gate_arm | postPeakLiqPct >= 56.8 | DROP 14 / -15.86% / -0.444181B | P-20261221-early-1 (ab_done) |
| A1-early-2 | gate_arm | add_gate_arm | microBundleBlockStreak >= 1 | DROP 11 / -8.86% / -0.195001B | P-20261221-early-2 (ab_done) |
| A1-early-3 | gate_arm | add_gate_arm | firstBlockBuyAmountSharePct >= 38.0 | DROP 12 / -3.75% / -0.090046B | backlog/未提案 |
| A1-early-4 | gate_arm | add_gate_arm | blockLiquidityCv <= 0.423 | DROP 11 / -7.53% / -0.165676B | backlog/未提案 |

## pointtype-high_hold_retail.json（loop-pointtype-analyst · high_hold_retail）
- improvementIdeas 留痕：228 条（完整见 findings JSON）

| 候选 | 类型 | 方向 | 条件/动作 | DROP/释放要点 | 状态 |
|---|---|---|---|---|---|
| P-20261221-hhr-1 | gate_arm | add_gate_arm | tradesNetBuyRatioLongWin <= 0（键缺席/null/非有限数 fail-open 不命中） | DROP 12 / -12.23% / -0.293591B | P-20261221-hhr-1 (ab_done) |
| P-20261221-hhr-2 | criterion_change | criterion_tighten | priceMa60SlopePct < -9.5（键缺席/null/非有限数 fail-open 不命中；收紧既有 high_hold_ma60_deep_fall 的 HIGH_HOLD_MA60_DEEP_FALL_PCT 常量 -15 → -9.5） | DROP 11 / -7.05% / -0.154991B | backlog/未提案 |
| P-20261221-hhr-3 | gate_arm | add_gate_arm | riseConcentrationPct <= 34.5（键缺席/null/非有限数 fail-open 不命中） | DROP 7 / -12.59% / -0.17622B | P-20261221-hhr-3 (skeptic_passed) |
| P-20261221-hhr-4 | gate_arm | add_gate_arm | maxBlockDropPct >= 21.5（键缺席/null/非有限数 fail-open 不命中） | DROP 7 / -6.52% / -0.091229B | backlog/未提案 |
| P-20261221-hhr-5 | gate_arm | add_gate_arm | holderRecent4BlockNetChange >= 4（键缺席/null/非有限数 fail-open 不命中） | DROP 16 / -3.37% / -0.107732B | backlog/未提案 |

## pointtype-market_maker_regular_pit.json（loop-pointtype-analyst · market_maker_regular_pit）
- improvementIdeas 留痕：288 条（完整见 findings JSON）

| 候选 | 类型 | 方向 | 条件/动作 | DROP/释放要点 | 状态 |
|---|---|---|---|---|---|
| mm_reg_launch_bundle_cluster_dom | gate_arm | tighten | launchBundleClusterSharePct >= 25.2（缺失/null/非有限数 fail-open） | DROP 18 / -9.61% / -0.345842B | P-20261221-reg-1 (skeptic_passed) |
| mm_reg_chg10_surge_overheated | gate_arm | tighten | chg10Pct >= 84.47（缺失/null/非有限数 fail-open） | DROP 9 / -18.11% / -0.326015B | backlog/未提案 |
| mm_reg_short_block_span_since_bigbuy | gate_arm | tighten | minMaxBlockSpanSinceFirstBigBuy05 <= 6（字段须为有限数字；缺失/null/非number fail-open） | DROP 12 / -16.63% / -0.399158B | backlog/未提案 |
| mm_reg_effective_buyers_thin | gate_arm | tighten | bundledEffBuyers300 <= 14 AND buyCount60s >= 1（两键任一缺失/null/非有限数 fail-open 不命中） | DROP 12 / -11.35% / -0.272395B | P-20261221-reg-4 (ab_done) |
| mm_reg_large_first_buy_cluster | gate_arm | tighten | bundleClusterSize >= 6（缺失/null/非有限数 fail-open） | DROP 8 / -12.53% / -0.200457B | backlog/未提案 |

## pointtype-injury-mm_early_confirm.json（loop-pointtype-injury-analyst · mm_early_confirm）
- improvementIdeas 留痕：50 条（完整见 findings JSON）

| 候选 | 类型 | 方向 | 条件/动作 | DROP/释放要点 | 状态 |
|---|---|---|---|---|---|
| A2-20261221-1 | criterion_change | relax | maxBlockBuyBnb >= 3.2 | 释放 3；hyp 1.8737 | backlog/未提案 |
| A2-20261221-2 | criterion_change | relax | holdersExDust >= 31 | 释放 5；hyp 0.7162 | P-20261221-early-relax-2 (skeptic_passed) |
| A2-20261221-3 | criterion_change | exempt | athVsFloorPct >= 150 AND tokenAgeSec < 6 | 释放 4；hyp 1.6084 | backlog/未提案 |

## pointtype-injury-high_hold_retail.json（loop-pointtype-injury-analyst · high_hold_retail）
- improvementIdeas 留痕：35 条（完整见 findings JSON）

| 候选 | 类型 | 方向 | 条件/动作 | DROP/释放要点 | 状态 |
|---|---|---|---|---|---|
| A2-HHR-1 | criterion_change | relax | athVsLaunchPct >= 300 | 释放 51；hyp 0.8317 | P-20261221-hhr-relax-1 (land_rejected) |
| A2-HHR-2 | criterion_change | relax | crossWalletExactSellCount >= 7 | 释放 11；hyp 0.3192 | backlog/未提案 |
| A2-HHR-3 | criterion_change | relax | exactRoundTripSellSharePct >= 80 | 释放 6；hyp 0.1903 | backlog/未提案 |

## pointtype-injury-market_maker_regular_pit.json（loop-pointtype-injury-analyst · market_maker_regular_pit）
- improvementIdeas 留痕：29 条（完整见 findings JSON）

| 候选 | 类型 | 方向 | 条件/动作 | DROP/释放要点 | 状态 |
|---|---|---|---|---|---|
| A2-0018-1 | gate_arm | exempt | machineNetBuy180 >= 0.45 AND bundleClusterSize > 4 | 释放 3；hyp  | backlog/未提案 |
| A2-0018-2 | gate_arm | exempt | actTotalBnb15s >= 3.9668898916079063 AND maxBlockBuyBnb > 0.96 | 释放 8；hyp  | P-20261221-reg-relax-2 (skeptic_rejected) |

## 本轮送入 pre_ab 的 9 个提案

| 提案 | 目标类型 | 类型 | 方向 | pre_ab | post_ab | 状态 |
|---|---|---|---|---|---|---|
| P-20261221-early-1 | mm_early_confirm | gate_arm | add_gate_arm | approve_for_ab | approve_land | ab_done |
| P-20261221-early-2 | mm_early_confirm | gate_arm | add_gate_arm | approve_for_ab | approve_land | ab_done |
| P-20261221-early-relax-2 | mm_early_confirm | criterion_change | relax | approve_for_ab |  | skeptic_passed |
| P-20261221-hhr-1 | high_hold_retail | gate_arm | add_gate_arm | approve_for_ab | approve_land | ab_done |
| P-20261221-hhr-3 | high_hold_retail | gate_arm | add_gate_arm | approve_for_ab |  | skeptic_passed |
| P-20261221-hhr-relax-1 | high_hold_retail | criterion_change | relax | approve_for_ab | reject | land_rejected |
| P-20261221-reg-1 | market_maker_regular_pit | gate_arm | tighten | approve_for_ab |  | skeptic_passed |
| P-20261221-reg-4 | market_maker_regular_pit | gate_arm | tighten | approve_for_ab | approve_land | ab_done |
| P-20261221-reg-relax-2 | market_maker_regular_pit | gate_arm | exempt | revise |  | skeptic_rejected |
