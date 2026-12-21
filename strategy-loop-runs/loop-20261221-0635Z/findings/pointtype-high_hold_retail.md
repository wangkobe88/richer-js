# 已有 pointType 收紧分析：`high_hold_retail`（Track A1 / tighten）

- runId: `loop-20261221-0635Z` · agent: `loop-pointtype-analyst` · subflow: `tighten` · status: `done`
- 基线：88d1673beeae · pointType=PT289 / factorPrebuy=FP148 / sellPointType=SPT7 / pack=trading-standard-v1 v176 · anchor 2026-12-21T06:00:00Z
- 样本：62 回合 / 38 胜 / 胜率 61.29% / ROI 36.85% / 净额 4.569482B / 成本 12.4B
- 近期 w0+w1：19 回合 / 胜率 57.89% / ROI 11.38% / 净额 0.432523B（weak 原因：recent(w0+w1) ROI 11.38% < 15%（weakPointTypes 阈值））

## 0. 核心结论（先看这里）

- **健康**：全窗 62/61.29%/36.85%/+4.569482B；w0 10 回合 50%/10.23%（n=10，5W5L）；w1 9 回合 66.67%/12.66%（6W3L）；w2 15.17%、w3 53.15%、w4 69.43%。右尾依赖：top5 +2.798893B（61.25%）、bigWinner(ROI≥100) 8 回合 +3.553206B（77.76%）；非 big 54 回合 ROI 9.41%，ex-top5 ROI 15.53%。近期无 bigWinner、8 亏损合计 -0.1708B。
- **全因子覆盖**：360 键 = 316 扫描 + 44 排除；directionEligible 方向 128 个（121 键）；factorReview 逐键 316 条（candidate 4 / backlog 19 / rejected 119 / no_signal 174）；improvementIdeas 全量 163 条（candidate 4 / backlog 26 / rejected 133）。
- **正式候选 4 条**（均原子单条件/仅 HHR policy 显式激活臂，除 P4 为判据前移）：

| 候选 | 类型 | 臂/改动 | 条件 | DROP n / 胜率 / ROI | 整体 KEEP ROI | w0：n/胜率/ROI | w1：n/胜率/ROI | recent：n/胜率/ROI | top5/big 误伤 | 关键 flags |
|---|---|---|---|---|---|---|---|---|---|---|
| **P-20261221-0635-hhr-1** | gate_arm | `high_hold_buy_block_solo`（参与结构·同块多钱包买入占比过低） | `bundle2WalletBnbSharePct <= 23.8` | 4 / 25% / -10.25% | 40.1%（+3.25pt） | 8/62.5%/16.59%（drop 10.23→） | 8/75%/15.8% | 16/68.75%/16.19%（缩量 15.79%） | 0/0 | thin_sample, recent_sample_small, recent_volume_targeted, threshold_from_4_to_5_points |
| **P-20261221-0635-hhr-2** | gate_arm | `high_hold_burst_wave_sell_heavy`（卖压出货·断流重启波内累计卖出过高） | `burstWaveSellBnb >= 3.02` | 4 / 0% / -16.36% | 40.52%（+3.67pt） | 8/62.5%/16%（drop 10.23→） | 9/66.67%/12.66% | 17/64.71%/14.23%（缩量 10.53%） | 0/0 | thin_sample, recent_sample_small, recent_volume_targeted, threshold_from_4_to_5_points |
| **P-20261221-0635-hhr-3** | gate_arm | `high_hold_20blk_bleed`（点位形态·近20有交易块持续阴跌） | `tradedBlkChg20Pct <= -8` | 5 / 0% / -16.93% | 41.57%（+4.72pt） | 9/55.56%/13.04%（drop 10.23→） | 9/66.67%/12.66% | 18/61.11%/12.85%（缩量 5.26%） | 0/0 | thin_sample, recent_sample_small, recent_volume_targeted, threshold_from_4_to_5_points, t2_only, repeat_prior_round_candidate_P-20261221-0237-hhr-3 |
| **P-20261221-0635-hhr-4** | criterion_change（用户提案） | 判据+触发腿前移 | `chg60Pct >= 0 AND chg60Pct <= 15` | 臂命中 1480 信号/755 票 meanRet300 -4.23% | 不适用（触发挂点变更） | — | — | — | 0（静态不删执行回合） | user_proposed, trigger_dynamics_change, needs_engine_ab, recall_gain_unquantified, null_semantics_fail_closed, signal_row_volume_drop, gate_chain_primary_shift |

- **一句话机制**：P1=高位横盘的买盘几乎全来自单钱包块（`bundle2WalletBnbSharePct ≤23.8`），缺同块多钱包接力；P2=断流重启后的活跃波里累计卖出 ≥3.02 BNB，抛压未消化；P3=最近 20 个有交易块仍阴跌 >8%，站住形态已破；P4=把 60s 涨幅带 `[0,15]` 从门臂前移到 pointType 判据+触发腿，保留 band 过滤同时释放被带外信号浪费的 P27 触发预算/冷却与全局 buy throttle，试图增加带内召回与交易次数。
- **全因子扫描主要否决项**（详见 §3）：trendSlope / actAvgTradeBnb / actTradersPerBnb / maxBlockBuyCircPct / tradesNetBuyRatioShortWin / maxCopyWalletHolderCircPct 阈值均贴着 big/top5 大赢家（CHAINWORKS/黑羊/滚雪球/BCASH/ISO13133）；famous 行为分组 16 键为样本内/前视；maxBlockBuyBnb/max5sRisePct 台账 T317 续四已否证；minMcap180s/holderRecent4BlockNetChange/firstBlockBuyShare 为近期窗口回归（拦近窗赢家）。
- **A2 / 台账**：本文件为 A1 只做收紧；放宽/拆门由 A2（`findings/gate-injury-high_hold_retail.json`）负责；上一轮 5 候选已复核（见 §4）。

## 1. 健康与损失票解剖

### 1.1 逐窗指标（回合口径）

| 窗口 | n | 胜 | 胜率 | 净额 BNB | 成本 BNB | ROI | 中位 ROI | 均赢 | 均亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| overall | 62 | 38 | 61.29% | 4.569482 | 12.4 | 36.85% | 6.04% | 70.56% | -16.52% |
| w0 | 10 | 5 | 50% | 0.204696 | 2 | 10.23% | 4.9% | 32.26% | -11.79% |
| w1 | 9 | 6 | 66.67% | 0.227827 | 1.8 | 12.66% | 0.3% | 23.39% | -8.81% |
| w2 | 13 | 8 | 61.54% | 0.39449 | 2.6 | 15.17% | 4.08% | 39.6% | -23.92% |
| w3 | 13 | 6 | 46.15% | 1.381944 | 2.6 | 53.15% | -7.16% | 136.44% | -18.24% |
| w4 | 17 | 13 | 76.47% | 2.360525 | 3.4 | 69.43% | 24.11% | 95.7% | -15.97% |
| recent(w0+w1) | 19 | 11 | 57.89% | 0.432523 | 3.8 | 11.38% | 0.3% | 27.42% | -10.67% |

### 1.2 触发序号 / 右尾 / 集中度

| 分层 | n | 胜 | 胜率 | 净额 BNB | ROI | 备注 |
|---|---:|---:|---:|---:|---:|---|
| T1(triggerNo=1) | 32 | 21 | 65.63% | 3.235881 | 50.56% | 首触 |
| T2+(triggerNo≥2) | 30 | 17 | 56.67% | 1.333601 | 22.23% | 重触发 |
| w0 T1 | 3 | 2 | 66.67% | 0.186688 | 31.11% |  |
| w0 T2+ | 7 | 3 | 42.86% | 0.018008 | 1.29% | w0 重触发占 7/10 回合 |

- top5：ISO13133(w4,371.45%,+0.74289B) / 黑羊(w3,331.03%,+0.662064B) / 夯(w3,286.99%,+0.573978B) / CHAINWORKS(w4,276.12%,+0.552246B) / QARC(w4,133.86%,+0.267715B) → 合计 +2.798893B（61.25%）
- bigWinner(ROI≥100)：8 回合（BCASH w2 +125.55%、黑羊 w3 +331.03%、蝴蝶羊你啊 w3 +121.11%、夯 w3 +286.99%、CHAINWORKS w4 +276.12%、滚雪球 w4 +130.49%、ISO13133 w4 +371.45%、QARC w4 +133.86%），合计 +3.553206B（77.76%）；非 big 54 回合 ROI 9.41%
- 近期（w0+w1）19 回合：无 top5 / 无 bigWinner；最高 Skill Pad(w0,+83.32%)、麦穗与羊(w1,+51.29%)、AGI(w1,+43.99%)、病毒2027(w1,+40.35%)、百天讲坛(w0,+35.35%)。

### 1.3 逐窗 × 触发序号（T1 / T2+）

| 窗口 | T1 n / 胜率 / ROI | T2+ n / 胜率 / ROI |
|---|---|---|
| w0 | 3 / 66.67% / 31.11% | 7 / 42.86% / 1.29% |
| w1 | 7 / 57.14% / 10.49% | 2 / 100% / 20.25% |
| w2 | 5 / 60% / 16.12% | 8 / 62.5% / 14.58% |
| w3 | 7 / 57.14% / 67.44% | 6 / 33.33% / 36.48% |
| w4 | 10 / 80% / 89.85% | 7 / 71.43% / 40.25% |

### 1.4 近期（w0+w1）8 个亏损回合与反事实

| 窗口 | 票 | 回合 ROI | pnl BNB | trig | tokenAge | mcap | chg5 | chg60 | riseLegAmp | oc.ret30 | oc.ret120 | oc.max600 | oc.ret600 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | INUTILITY | -25.32% | -0.05064 | 1 | 596 | 13.5 | 9.24 | 3.11 | 9.24 | -2.289% | -10.146% | 1.805% | -38.035% |
| w0 | 羊羊得亿 | -15.34% | -0.030681 | 3 | 450 | 16.5 | 0.54 | 6.29 | 13.65 | 1.336% | -11.197% | 1.336% | -25.843% |
| w0 | 羊光大道 | -15.03% | -0.030066 | 2 | 274 | 12.7 | 0.96 | 4.17 | 12.27 | -0.064% | -12.772% | 1.721% | -30.522% |
| w1 | 发财羊 | -12.48% | -0.02497 | 1 | 410 | 14.1 | 2.22 | 14.89 | 14.89 | 10.368% | -5.406% | 12.43% | -8.754% |
| w1 | Hooke | -9.96% | -0.01992 | 1 | 442 | 14.0 | 2.09 | 8.12 | 7.56 | 10.391% | 22.248% | 32.611% | -40.87% |
| w1 | CLAUDE | -3.99% | -0.00798 | 1 | 381 | 12.0 | 8.58 | 0.34 | 8.58 | 7.24% | 14.09% | 15.584% | -14.577% |
| w0 | TSLA1000 | -2.91% | -0.005821 | 2 | 251 | 16.3 | 0.12 | 8.87 | 13.87 | 5.416% | 14.337% | 32.61% | -8.107% |
| w0 | 羊 | -0.34% | -0.000681 | 2 | 488 | 13.1 | 2.83 | 8.47 | 12.76 | -6.076% | 19.005% | 37.053% | 15.824% |

> 注：audit 行无 fire 帧因子明细表在本表展开；fire 关键读数见 JSON `lossAnatomy.whyLoss` 与 `factorReview`。TSLA1000/羊/Hooke/CLAUDE/发财羊的 oc.max600 曾达 +12~+37% 但最终负/微亏，可能含卖侧回吐；audit 无卖腿成交明细（xr=null），已列 `sell_side` backlog（§6）。

### 1.5 近期赢家 / 最差亏损（前 10 与全量见 JSON）

| 类型 | 票 | 窗口 | ROI | pnl BNB | trig |
|---|---|---|---:|---:|---:|
| 赢家 | ISO13133 | w4 | 371.45% | +0.74289 | 1 |
| 赢家 | 黑羊 | w3 | 331.03% | +0.662064 | 1 |
| 赢家 | 夯 | w3 | 286.99% | +0.573978 | 2 |
| 赢家 | CHAINWORKS | w4 | 276.12% | +0.552246 | 1 |
| 赢家 | QARC | w4 | 133.86% | +0.267715 | 3 |
| 赢家 | 滚雪球 | w4 | 130.49% | +0.260989 | 1 |
| 赢家 | BCASH | w2 | 125.55% | +0.251105 | 1 |
| 赢家 | 蝴蝶羊你啊 | w3 | 121.11% | +0.242219 | 1 |
| 赢家 | 雪球王 | w4 | 95.57% | +0.191141 | 1 |
| 赢家 | Skill Pad | w0 | 83.32% | +0.166632 | 1 |
| 亏损 | BTW | w3 | -34.21% | -0.068412 | 3 |
| 亏损 | ゆるナキン | w2 | -30.74% | -0.061479 | 3 |
| 亏损 | 币圈不打羊 | w2 | -29.78% | -0.059561 | 1 |
| 亏损 | GDOG.BOT | w3 | -29.14% | -0.058283 | 1 |
| 亏损 | who | w4 | -29.08% | -0.058162 | 3 |
| 亏损 | 币安金羊 | w2 | -27.09% | -0.054171 | 1 |
| 亏损 | INUTILITY | w0 | -25.32% | -0.05064 | 1 |
| 亏损 | DARKBNB | w2 | -24.6% | -0.049195 | 2 |
| 亏损 | 取款鸡 | w3 | -20.53% | -0.041053 | 2 |
| 亏损 | ISO13133 | w4 | -16.39% | -0.032785 | 1 |

### 1.6 机制 / 交易论点

- 谁在买：拉升后高位横住（age≥180s、minMcap180s≥10、holdersExDust≥15、marketCap≤25）的散户/名单参与票；近期多为票龄 250~600s、市值 12~17B、交易所已安静下来的高位盘面。
- 谁在卖：早期买盘/抄底获利盘/断流前持仓者在高位横盘期派发；近期亏损集中在「买盘集中在单钱包块、缺乏同块多钱包接力」（P1 案源）或「断流重启波内卖盘累计 ≥3 BNB」（P2 案源）的盘面。
- 为什么近期亏：近期 8 个亏损（合计 −0.1708B）没有单票巨亏，而是 -15%~-25% 中度回撤 + 若干小亏：买点后无承接（INUTILITY/羊羊得亿/羊光大道 ret120 −10~−13%）或被卖压/卖侧回吐（Hooke/TSLA1000/羊/CLAUDE 曾 max600 +15~37% 但最终小亏）。w0 大头由 Skill Pad +83.32%、百天讲坛 +35.35% 支撑，5 个亏损摊薄 ROI 到 10.23%。
- 为什么可事前识别：候选均只用 fire 帧 FA 现成键（bundle2WalletBnbSharePct / burstWaveSellBnb / tradedBlkChg20Pct / chg60Pct），零买后信息；FA 读点无 Date.now、两阶段喂食下写点确定（bundle2 块表 T313 续十九已改订单无关 Map、burst 状态机价格段/全 tick 写点）。
- 取舍：HHR 右尾依赖（bigWinner 占 77.76% 净额）：收紧门必须零误伤 top5/bigWinner；正式候选 P1/P2/P3 均 0 top5/big 误伤，但均以牺牲少量近窗交易（P1/P2 recent −15.8% / −10.5%，P3 −5.3%）换 ROI 提升；P4 前移判据则可能增交易数但需 A/B 实测。

## 2. 全因子覆盖审计

- 扫描口径：`analysis.json` thresholdMode=`full` / maxThresholdsPerKey=120 / keysScanned=316 / eligibleKeys=247 / masksTested=22904；candidates 截断 top25（before 74, truncated=true）。
- 覆盖：total 360 = scanned 316 + excluded 44；directionEligible 方向 128（121 键），全部在 `improvementIdeas[]` 有对应条目（candidate/backlog/rejected）。
- factorReview verdict 分布：{"no_signal":174,"rejected":119,"backlog":19,"candidate":4}
- improvementIdeas verdict 分布：{"rejected":133,"backlog":26,"candidate":4}

### 2.1 排除键（excludedFactors[]，逐条原因）

| key | reason | 中文说明 | coverage | nonNullN | unique |
|---|---|---|---:|---:|---:|
| anchorTickIsBuy | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| buyPrice | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| buyPriceBnb | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| cheatBlocked | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| cheatStrongbackerLike | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| cheatUnhealthyGrades | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| currentPrice | excluded_key | 扫描排除键（前视/价格原值/未来时间/禁止直接入条件口径） | 100% | 62 | — |
| dataCollectionRound | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| entryBundleBuyClusters | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| entryPremiseFailed | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| factorPreBuyBlocked | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 56.5% | 35 | 1 |
| fallLegSec | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| firstPriceBnb | excluded_key | 扫描排除键（前视/价格原值/未来时间/禁止直接入条件口径） | 100% | 62 | — |
| gmgnEntryChecked | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| gmgnProfiledBuyerPct | excluded_key | 扫描排除键（前视/价格原值/未来时间/禁止直接入条件口径） | 100% | 62 | — |
| highestPriceTimestamp | excluded_key | 扫描排除键（前视/价格原值/未来时间/禁止直接入条件口径） | 100% | 62 | — |
| holdDuration | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| holderFastDrawdownHit | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| holderTrendConsecutiveDecreases | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| holderTrendDataPoints | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| holderTrendDataPointsExSniper | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| marketActiveBuyers10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketActiveSellers10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketActiveWallets10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketAvgTradeBnb10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketBnbPerWallet10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketBuyBnb10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketDeathRate30m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 90.3% | 56 | — |
| marketFlowBsRatio10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketNewbornCount1h | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketRocketRate30m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 90.3% | 56 | — |
| marketSellBnb10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketTotalBnb10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketTradeCount10m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 100% | 62 | — |
| marketYoungMeanRet30m | observation_only | 市场截面观察键（红线：不得进 condition/门臂，OBSERVATION_ONLY_KEYS） | 90.3% | 56 | — |
| narrativeRetryDue | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| narrativeRounds | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| profitPercent | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| realHoldDuration | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| smartBotCount | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| sniperHolderShare | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| trendDataPoints | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| tvl | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |
| tweetAuthorType | constant_value | 常量键（本池 uniqueValues=1，无区分度） | 100% | 62 | 1 |

### 2.2 directionEligible 方向全审计表（128 方向）

| key | side | thr | cov | DROP n | 胜率 | DROP ROI | DROP pnl | KEEP ROI | Δpt(keep-base) | 窗负 | recent n/胜率/ROI | recent Δ | top5/big | cliff big(rel%) | permP | verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|---:|---|---:|---|
| dipPreHighMcap | low | 11.8712 | 9.7% | 1 | 0% | -10.64% | -0.0213 | 134.17% | 97.32 | 1/1 | 0 | -21.34 | 0/0 | ISO13133(26.794%) | 0 | **rejected** |
| sinceLastFamousBigBuySec | high | 396.9 | 27.4% | 2 | 50% | -9.50% | -0.0380 | 51.68% | 14.83 | 1/2 | 1/100%/10.14% | 18.63 | 0/0 | QARC(0.579%) | 0.024 | **rejected** |
| tradedBlkCountSinceFirstBigBuy08 | low | 41 | 66.1% | 11 | 36.36% | -1.83% | -0.0403 | 53.10% | 16.25 | 3/5 | 4/0%/-8.68% | 6.96 | 0/0 | ISO13133(2.439%) | 0.004 | **backlog** |
| fallLegDepthPctFlex | high | 13.18 | 14.5% | 2 | 50% | -4.04% | -0.0162 | 67.29% | 30.44 | 1/2 | 1/0%/-9.96% | — | 0/0 | ISO13133(3.338%) | 0 | **rejected** |
| tradedBlkCountSinceFirstBigBuy05 | low | 41 | 90.3% | 12 | 41.67% | -3.22% | -0.0773 | 50.30% | 13.45 | 4/5 | 5/40%/-3.54% | 5.70 | 0/0 | ISO13133(2.439%) | 0.0033 | **backlog** |
| maxBlockBuyCircPct | high | 25.2 | 100% | 12 | 41.67% | -0.98% | -0.0235 | 45.93% | 9.08 | 2/5 | 3/33.33%/-6.04% | 3.27 | 0/0 | CHAINWORKS(2.381%) | 0.0066 | **rejected** |
| trendSlope | high | 0.02132613275613404 | 100% | 7 | 28.57% | -9.07% | -0.1270 | 42.70% | 5.85 | 4/5 | 3/33.33%/-7.01% | 3.45 | 0/0 | 黑羊(1.258%) | 0.0133 | **rejected** |
| minMcap180s | low | 10.504710903 | 100% | 16 | 37.5% | -1.73% | -0.0554 | 50.27% | 13.42 | 3/5 | 6/66.67%/11.66% | -0.13 | 0/0 | ISO13133(2.552%) | — | **rejected** |
| actAvgTradeBnb | high | 0.2001 | 93.5% | 5 | 20% | -12.57% | -0.1257 | 44.01% | 7.16 | 4/4 | 1/0%/-9.96% | 2.73 | 0/0 | CHAINWORKS(1.049%) | 0.008 | **rejected** |
| actTradersPerBnb | low | 5 | 85.5% | 5 | 20% | -12.57% | -0.1257 | 45.06% | 8.21 | 4/4 | 1/0%/-9.96% | 2.18 | 0/0 | CHAINWORKS(1%) | 0.006 | **rejected** |
| bundle2WalletBnbSharePct | low | 22.26 | 100% | 4 | 25% | -10.25% | -0.0820 | 40.10% | 3.25 | 2/3 | 3/0%/-14.29% | 4.81 | 0/0 | 蝴蝶羊你啊(15.094%) | 0.0507 | **candidate** |
| burstWaveSellBnb | high | 2.775831331383102 | 100% | 6 | 16.67% | -8.54% | -0.1025 | 41.71% | 4.86 | 2/3 | 3/0%/-9.52% | 3.92 | 0/0 | CHAINWORKS(8.583%) | 0.0399 | **candidate** |
| burstWaveBuyN | high | 44 | 100% | 7 | 42.86% | -3.97% | -0.0556 | 42.05% | 5.20 | 2/5 | 3/33.33%/-8.45% | 3.72 | 0/0 | CHAINWORKS(34.091%) | — | **backlog** |
| famousSwingBuyBnb | high | 0.0469 | 100% | 10 | 40% | -5.31% | -0.1062 | 44.96% | 8.11 | 2/4 | 4/50%/3.45% | 2.12 | 0/0 | 黑羊(6.397%) | — | **rejected** |
| launchToFirstBigBuy08Sec | high | 144 | 66.1% | 7 | 28.57% | -3.72% | -0.0520 | 47.03% | 10.18 | 4/5 | 2/0%/-2.17% | 0.25 | 0/0 | ISO13133(13.889%) | 0.0207 | **rejected** |
| maxBlockBuyBnb | high | 1.9132 | 100% | 10 | 40% | -2.77% | -0.0555 | 44.47% | 7.62 | 3/5 | 4/50%/5.90% | 1.46 | 0/0 | QARC(21.022%) | — | **rejected** |
| actTotalBnb15s | low | 0.05686795954225212 | 100% | 7 | 71.43% | -0.04% | -0.0005 | 41.55% | 4.70 | 2/4 | 3/66.67%/-4.86% | 3.05 | 0/0 | QARC(6.545%) | — | **rejected** |
| actTotalBnb30s | low | 0.14804287903562438 | 100% | 7 | 42.86% | -8.75% | -0.1225 | 42.65% | 5.80 | 3/5 | 2/50%/-7.52% | 2.23 | 0/0 | QARC(25.371%) | — | **rejected** |
| tradesNetBuyRatioShortWin | high | 97.91 | 100% | 5 | 20% | -6.24% | -0.0624 | 40.63% | 3.78 | 3/4 | 3/33.33%/-5.03% | 3.08 | 0/0 | 滚雪球(0.48%) | 0.0633 | **rejected** |
| tradedBlkChg20Pct | low | -6.98 | 100% | 6 | 0% | -18.97% | -0.2276 | 42.83% | 5.98 | 4/4 | 1/0%/-15.03% | 1.47 | 0/0 | BCASH(3.152%) | 0.002 | **candidate** |
| maxBlockRisePct | high | 60.04 | 100% | 6 | 33.33% | -10.32% | -0.1238 | 41.90% | 5.05 | 3/4 | 2/50%/-6.17% | 2.07 | 0/0 | QARC(14.224%) | 0.0153 | **backlog** |
| maxCopyWalletHolderCircPct | high | 5.206184601079898 | 100% | 6 | 16.67% | -9.64% | -0.1157 | 41.83% | 4.98 | 4/4 | 2/0%/-2.17% | 1.60 | 0/0 | CHAINWORKS(2.615%) | 0.0207 | **backlog** |
| maxBlockDropPct | high | 21.63088576109338 | 100% | 5 | 20% | -4.61% | -0.0461 | 40.49% | 3.64 | 2/3 | 2/0%/-11.22% | 2.66 | 0/0 | QARC(10.618%) | 0.0727 | **rejected** |
| gmgnUserPct | low | 14.87 | 100% | 4 | 25% | -1.89% | -0.0151 | 39.52% | 2.67 | 2/3 | 2/0%/-13.76% | 2.96 | 0/0 | ISO13133(33.356%) | 0.1427 | **rejected** |
| swingDirSwitchN | low | 2 | 100% | 6 | 50% | -0.96% | -0.0115 | 40.90% | 4.05 | 2/4 | 2/50%/-7.52% | 2.23 | 0/0 | 蝴蝶羊你啊(50%) | 0.0947 | **rejected** |
| recentMaxBlockRisePct | high | 8.32 | 93.5% | 4 | 50% | -0.90% | -0.0072 | 40.22% | 3.37 | 2/3 | 3/66.67%/2.35% | 2.55 | 0/0 | 蝴蝶羊你啊(4.087%) | 0.1307 | **rejected** |
| legPrePostBuyRatioPct | high | 1303.26 | 88.7% | 5 | 40% | -8.39% | -0.0839 | 38.23% | 1.38 | 3/4 | 2/50%/-1.38% | 3.21 | 0/0 | 黑羊(33.218%) | 0.0633 | **rejected** |
| famousSwingHoldSharePct | high | 1.18 | 100% | 4 | 25% | -13.84% | -0.1107 | 40.35% | 3.50 | 2/3 | 1/0%/-25.32% | 2.04 | 0/0 | 黑羊(49.153%) | 0.032 | **rejected** |
| burstWaveBuyBnb | high | 4.383379648912248 | 100% | 5 | 40% | -2.19% | -0.0219 | 40.27% | 3.42 | 2/3 | 1/0%/-25.32% | 2.04 | 0/0 | CHAINWORKS(2.883%) | 0.102 | **rejected** |
| holderRecent4BlockNetChange | high | 4 | 100% | 10 | 20% | -1.05% | -0.0210 | 44.14% | 7.29 | 3/5 | 5/40%/12.15% | -0.27 | 0/0 | BCASH(25%) | 0.032 | **rejected** |
| bigHolderShare | high | 0.12340513188092035 | 100% | 5 | 40% | -1.55% | -0.0155 | 40.22% | 3.37 | 3/4 | 1/0%/-15.34% | 1.49 | 0/0 | BCASH(34.578%) | 0.1087 | **rejected** |
| holderTrendRiseRatio | high | 0.8571428571428571 | 100% | 3 | 33.33% | -9.16% | -0.0550 | 39.19% | 2.34 | 2/3 | 2/50%/-7.52% | 2.23 | 0/0 | BCASH(33.333%) | 0.0853 | **rejected** |
| famousHoldSharePct | high | 5.28 | 100% | 7 | 42.86% | -5.09% | -0.0713 | 42.19% | 5.34 | 2/3 | 3/66.67%/7.59% | 0.71 | 0/0 | 黑羊(27.083%) | 0.0287 | **rejected** |
| max5sRisePct | high | 85.59 | 100% | 4 | 50% | -3.87% | -0.0310 | 39.66% | 2.81 | 2/3 | 2/50%/-4.91% | 1.92 | 0/0 | CHAINWORKS(8.809%) | 0.1027 | **rejected** |
| riseLegSec | low | 4.05 | 100% | 6 | 33.33% | -1.49% | -0.0179 | 40.96% | 4.11 | 2/4 | 2/50%/1.38% | 1.18 | 0/0 | 夯(9.877%) | 0.0753 | **rejected** |
| riseConcentrationPct | low | 33.52 | 100% | 5 | 0% | -13.67% | -0.1367 | 41.28% | 4.43 | 3/3 | 1/0%/-0.34% | 0.65 | 0/0 | CHAINWORKS(17.303%) | 0.008 | **rejected** |
| counterpartyOverlapRate | high | 0.6771653543307087 | 100% | 2 | 0% | -27.23% | -0.1089 | 38.99% | 2.14 | 2/2 | 1/0%/-25.32% | 2.04 | 0/0 | ISO13133(10.427%) | 0.0107 | **rejected** |
| top2BlockBuyBnb | high | 3.0147 | 100% | 5 | 40% | -7.67% | -0.0767 | 40.76% | 3.91 | 2/4 | 1/100%/0.14% | 0.63 | 0/0 | QARC(0.62%) | 0.05 | **rejected** |
| dipTriggerDropPct | low | -15.25 | 100% | 3 | 0% | -16.58% | -0.0995 | 39.57% | 2.72 | 2/2 | 1/0%/-9.96% | 1.19 | 0/0 | 夯(11.738%) | 0.0313 | **rejected** |
| crashSpeedPctPerSec | low | -0.15529754271372595 | 100% | 4 | 25% | -2.40% | -0.0192 | 39.56% | 2.71 | 3/4 | 1/0%/-2.91% | 0.80 | 0/0 | BCASH(100%) | 0.1307 | **rejected** |
| dumpingBuyerMaxBuyBnb | high | 1.988 | 100% | 3 | 33.33% | -4.75% | -0.0285 | 38.97% | 2.12 | 2/2 | 1/0%/-12.49% | 1.33 | 0/0 | ISO13133(59.819%) | 0.16 | **rejected** |
| famousSwingBuyN | high | 2 | 100% | 1 | 0% | -25.32% | -0.0506 | 37.87% | 1.02 | 1/1 | 1/0%/-25.32% | 2.04 | 0/0 | 黑羊(50%) | 0.108 | **rejected** |
| tokenAgeSecSinceFirstBigBuy05 | low | 180.35 | 90.3% | 3 | 66.67% | -4.08% | -0.0245 | 41.26% | 4.41 | 1/3 | 1/100%/0.30% | 0.31 | 0/0 | 黑羊(32.381%) | 0.1407 | **rejected** |
| famousBuySharePct | high | 5.7 | 100% | 5 | 40% | -3.03% | -0.0303 | 40.35% | 3.50 | 3/4 | 2/50%/9.34% | 0.24 | 0/0 | 黑羊(3.333%) | 0.0787 | **rejected** |
| actTotalBnb60Ex15Buy | high | 1.782436495051444 | 100% | 3 | 33.33% | -2.15% | -0.0129 | 38.83% | 1.98 | 2/3 | 1/0%/-9.96% | 1.19 | 0/0 | ISO13133(19.067%) | 0.182 | **rejected** |
| actTotalBnb60s | high | 3.8396833028957045 | 100% | 3 | 33.33% | -2.15% | -0.0129 | 38.83% | 1.98 | 2/3 | 1/0%/-9.96% | 1.19 | 0/0 | ISO13133(8.034%) | 0.182 | **rejected** |
| actSellers | high | 4 | 100% | 6 | 33.33% | -2.89% | -0.0347 | 41.11% | 4.26 | 2/4 | 1/100%/12.73% | -0.07 | 0/0 | 夯(25%) | 0.0647 | **rejected** |
| trendRecentDownCount | high | 3 | 100% | 3 | 33.33% | -6.80% | -0.0408 | 39.07% | 2.22 | 2/3 | 2/50%/4.37% | 0.83 | 0/0 | BCASH(33.333%) | 0.118 | **rejected** |
| trendRecentDownRatio | high | 0.75 | 100% | 3 | 33.33% | -6.80% | -0.0408 | 39.07% | 2.22 | 2/3 | 2/50%/4.37% | 0.83 | 0/0 | BCASH(33.333%) | 0.118 | **rejected** |
| maxBlockRisePct | low | 8.33 | 100% | 2 | 50% | -2.09% | -0.0084 | 38.15% | 1.30 | 1/2 | 1/0%/-15.03% | 1.47 | 0/0 | BCASH(33.253%) | 0.292 | **rejected** |
| famousPartialHoldSharePct | high | 3.38 | 100% | 4 | 25% | -9.17% | -0.0733 | 40.02% | 3.17 | 2/3 | 2/50%/9.34% | 0.24 | 0/0 | 夯(9.467%) | 0.0587 | **rejected** |
| legPreGapBuyBnb | high | 1.2922 | 100% | 4 | 25% | -15.30% | -0.1224 | 40.45% | 3.60 | 2/2 | 0 | 0.00 | 0/0 | 蝴蝶羊你啊(42.176%) | 0.018 | **rejected** |
| tradesPerSecSinceLaunch | high | 1.3058 | 100% | 3 | 0% | -30.36% | -0.1821 | 40.27% | 3.42 | 2/2 | 0 | 0.00 | 0/0 | 滚雪球(4.511%) | 0 | **backlog** |
| priceMa60SlopePct | high | 13.32 | 100% | 4 | 25% | -11.94% | -0.0955 | 40.22% | 3.37 | 2/3 | 0 | 0.00 | 0/0 | ISO13133(0.225%) | 0.0367 | **rejected** |
| tradesPerSecSinceFirstBigBuy05 | high | 1.393 | 90.3% | 2 | 0% | -28.43% | -0.1137 | 41.32% | 4.47 | 1/1 | 0 | -0.36 | 0/0 | 滚雪球(10.481%) | 0.002 | **rejected** |
| fallLegSecFlex | high | 72.4 | 100% | 4 | 50% | -8.97% | -0.0718 | 40.01% | 3.16 | 2/2 | 0 | 0.00 | 0/0 | QARC(21.892%) | 0.0573 | **rejected** |
| minCurVs180sPct | high | 191.53 | 100% | 3 | 33.33% | -19.91% | -0.1194 | 39.74% | 2.89 | 2/2 | 0 | 0.00 | 0/0 | QARC(1.718%) | 0.0087 | **rejected** |
| maxBlockBuyWallets | high | 11 | 100% | 4 | 25% | -11.35% | -0.0908 | 40.17% | 3.32 | 1/2 | 0 | 0.00 | 0/0 | 黑羊(9.091%) | 0.0453 | **rejected** |
| exactRoundTripSellSharePct | low | 41.18 | 100% | 7 | 42.86% | -0.52% | -0.0073 | 41.61% | 4.76 | 1/3 | 2/50%/17.50% | -0.72 | 0/0 | QARC(14.424%) | 0.0707 | **rejected** |
| launchFirstSecondBuyBnb | high | 3.2395 | 100% | 3 | 66.67% | -1.84% | -0.0111 | 38.82% | 1.97 | 1/3 | 1/100%/0.14% | 0.63 | 0/0 | QARC(48.727%) | 0.1887 | **rejected** |
| tradedBlkWin30s | low | 1 | 100% | 3 | 66.67% | -1.75% | -0.0105 | 38.81% | 1.96 | 1/3 | 1/100%/0.30% | 0.62 | 0/0 | CHAINWORKS(100%) | 0.194 | **rejected** |
| trendDrawdownFromWindowHigh | low | -13.473766129109768 | 100% | 1 | 0% | -9.96% | -0.0199 | 37.62% | 0.77 | 1/1 | 1/0%/-9.96% | 1.19 | 0/0 | ISO13133(5.412%) | 0.264 | **rejected** |
| actTotalBnb30s | high | 2.524206629716241 | 100% | 1 | 0% | -9.96% | -0.0199 | 37.62% | 0.77 | 1/1 | 1/0%/-9.96% | 1.19 | 0/0 | BCASH(11.869%) | 0.264 | **rejected** |
| riseConcentrationEndPct | low | 32.17 | 100% | 3 | 33.33% | -13.93% | -0.0836 | 39.43% | 2.58 | 2/3 | 0 | 0.00 | 0/0 | CHAINWORKS(22.226%) | 0.0433 | **rejected** |
| recentMaxBlockRisePct | low | 0.07 | 93.5% | 1 | 0% | -30.74% | -0.0615 | 38.58% | 1.73 | 1/1 | 0 | 0.62 | 0/0 | 夯(242.857%) | 0.0133 | **rejected** |
| microBundleBlockCount | high | 2 | 100% | 3 | 0% | -20.63% | -0.1238 | 39.77% | 2.92 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(50%) | 0.0153 | **rejected** |
| trendCV | low | 0.01923594755001942 | 100% | 3 | 33.33% | -10.33% | -0.0620 | 39.25% | 2.40 | 2/3 | 0 | 0.00 | 0/0 | 蝴蝶羊你啊(16.851%) | 0.094 | **rejected** |
| famousPartialBuyN | high | 2 | 100% | 2 | 0% | -32.47% | -0.1299 | 39.16% | 2.31 | 2/2 | 0 | 0.00 | 0/0 | 夯(50%) | 0.0027 | **rejected** |
| bigHolderPresent | high | 2 | 100% | 2 | 0% | -29.43% | -0.1177 | 39.06% | 2.21 | 2/2 | 0 | 0.00 | 0/0 | BCASH(50%) | 0.0033 | **rejected** |
| trendTotalReturn | low | -4.5800447991872835 | 100% | 4 | 75% | -1.10% | -0.0088 | 39.47% | 2.62 | 1/3 | 0 | 0.00 | 0/0 | 夯(42.801%) | 0.1607 | **rejected** |
| top1HolderSupplyPct | low | 2.3821973221058577 | 100% | 2 | 50% | -1.68% | -0.0067 | 38.13% | 1.28 | 1/2 | 1/100%/0.30% | 0.62 | 0/0 | 夯(83.526%) | 0.2627 | **rejected** |
| riseConcentrationPct | high | 124.37 | 100% | 1 | 0% | -2.91% | -0.0058 | 37.50% | 0.65 | 1/1 | 1/0%/-2.91% | 0.80 | 0/0 | BCASH(19.595%) | 0.38 | **rejected** |
| riseConcentrationEndPct | high | 124.37 | 100% | 1 | 0% | -2.91% | -0.0058 | 37.50% | 0.65 | 1/1 | 1/0%/-2.91% | 0.80 | 0/0 | BCASH(19.595%) | 0.38 | **rejected** |
| minMaxBlockSpanSinceFirstBigBuy05 | low | 3 | 90.3% | 1 | 0% | -14.76% | -0.0295 | 39.80% | 2.95 | 1/1 | 0 | -0.36 | 0/0 | QARC(133.333%) | 0.1447 | **rejected** |
| famousCopyWalletSupplyPct | high | 3.856214643421483 | 100% | 2 | 0% | -27.67% | -0.1107 | 39.00% | 2.15 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(56.839%) | 0.01 | **rejected** |
| blockGapLe1Pct64 | high | 60.61 | 100% | 3 | 33.33% | -4.38% | -0.0263 | 38.95% | 2.10 | 1/2 | 0 | 0.00 | 0/0 | 黑羊(4.62%) | 0.1413 | **rejected** |
| launchBundleWaveMinWallets | high | 10 | 100% | 2 | 0% | -20.68% | -0.0827 | 38.77% | 1.92 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(30%) | 0.046 | **rejected** |
| launchBundleClusterSharePct | low | 2.6 | 100% | 3 | 66.67% | -1.97% | -0.0118 | 38.82% | 1.97 | 1/3 | 1/100%/12.73% | -0.07 | 0/0 | 夯(203.846%) | 0.2033 | **rejected** |
| currentVsFloorPct | high | 255.32 | 100% | 2 | 50% | -14.97% | -0.0599 | 38.58% | 1.73 | 1/1 | 0 | 0.00 | 0/0 | QARC(0.944%) | 0.0873 | **rejected** |
| currentVsLaunchPct | high | 255.32 | 100% | 2 | 50% | -14.97% | -0.0599 | 38.58% | 1.73 | 1/1 | 0 | 0.00 | 0/0 | QARC(0.944%) | 0.0873 | **rejected** |
| minMcap180s | high | 16.166604576 | 100% | 2 | 50% | -12.76% | -0.0510 | 38.50% | 1.65 | 1/2 | 0 | 0.00 | 0/0 | QARC(1.109%) | 0.106 | **rejected** |
| riseSpeed | high | 47.50776993529277 | 100% | 2 | 50% | -11.41% | -0.0456 | 38.46% | 1.61 | 1/2 | 0 | 0.00 | 0/0 | 黑羊(7.724%) | 0.134 | **rejected** |
| chg300Pct | high | 220.12 | 100% | 2 | 50% | -11.41% | -0.0456 | 38.46% | 1.61 | 1/2 | 0 | 0.00 | 0/0 | 黑羊(20.752%) | 0.134 | **rejected** |
| recentSmartSellBnb | high | 0.2982 | 100% | 2 | 50% | -6.02% | -0.0241 | 38.28% | 1.43 | 1/2 | 0 | 0.00 | 0/0 | ISO13133(4.46%) | 0.2033 | **rejected** |
| tradesRouterPct | high | 78.28 | 100% | 2 | 50% | -3.05% | -0.0122 | 38.18% | 1.33 | 1/2 | 0 | 0.00 | 0/0 | 黑羊(2.619%) | 0.2547 | **rejected** |
| firstBigBuyerHoldPct | high | 104.53 | 98.4% | 1 | 0% | -16.39% | -0.0328 | 38.11% | 1.26 | 1/1 | 0 | 0.00 | 0/0 | 蝴蝶羊你啊(4.334%) | 0.1373 | **rejected** |
| collectionPrice | low | 0.000001968066763856662 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | CHAINWORKS(25.319%) | 0 | **rejected** |
| firstPrice | low | 0.000001968066763856662 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | CHAINWORKS(25.319%) | 0 | **rejected** |
| launchPrice | low | 0.000001968066763856662 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | CHAINWORKS(25.319%) | 0 | **rejected** |
| earlyReturn | high | 271.27817472414944 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | QARC(12.661%) | 0 | **rejected** |
| top2HolderCircPct | low | 9.294178710874194 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | 夯(58.395%) | 0 | **rejected** |
| bundledEffBuyers300 | high | 148 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | QARC(14.865%) | 0 | **rejected** |
| famousFollowSlotMaxWallets | high | 14 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | QARC(35.714%) | 0 | **rejected** |
| famousLifetimeBuyN | high | 4 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(25%) | 0 | **rejected** |
| famousParticipantWallets | high | 4 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(25%) | 0 | **rejected** |
| tradedBlkConcPct | low | 22.09 | 100% | 1 | 0% | -34.21% | -0.0684 | 38.02% | 1.17 | 1/1 | 0 | 0.00 | 0/0 | QARC(25.26%) | 0 | **rejected** |
| famousLifetimeBuyBnb | high | 1.3565680138336464 | 100% | 1 | 0% | -30.74% | -0.0615 | 37.96% | 1.11 | 1/1 | 0 | 0.00 | 0/0 | QARC(22.207%) | 0.0147 | **rejected** |
| famousPartialBuyBnb | high | 1.3096 | 100% | 1 | 0% | -30.74% | -0.0615 | 37.96% | 1.11 | 1/1 | 0 | 0.00 | 0/0 | QARC(19.418%) | 0.0147 | **rejected** |
| legPostGapBuyBnb | high | 1.6158 | 100% | 1 | 0% | -30.74% | -0.0615 | 37.96% | 1.11 | 1/1 | 0 | 0.00 | 0/0 | BCASH(9.655%) | 0.0147 | **rejected** |
| maxTickGapSec | low | 3 | 100% | 1 | 0% | -29.78% | -0.0596 | 37.94% | 1.09 | 1/1 | 0 | 0.00 | 0/0 | QARC(166.667%) | 0.06 | **rejected** |
| launchBundleWaveMaxBnb | high | 2.4081 | 100% | 1 | 0% | -29.78% | -0.0596 | 37.94% | 1.09 | 1/1 | 0 | 0.00 | 0/0 | QARC(37.253%) | 0.06 | **rejected** |
| maxTickGapAfter20TradesSec | low | 3 | 100% | 1 | 0% | -29.78% | -0.0596 | 37.94% | 1.09 | 1/1 | 0 | 0.00 | 0/0 | QARC(166.667%) | 0.06 | **rejected** |
| launchBigBuyBnb | high | 9.0153 | 100% | 1 | 0% | -29.14% | -0.0583 | 37.93% | 1.08 | 1/1 | 0 | 0.00 | 0/0 | QARC(4.432%) | 0.0687 | **rejected** |
| relTrades180s | high | 206 | 100% | 1 | 0% | -27.09% | -0.0542 | 37.90% | 1.05 | 1/1 | 0 | 0.00 | 0/0 | 滚雪球(3.398%) | 0.0753 | **rejected** |
| evenClusterHoldCircPct | high | 59.8 | 100% | 1 | 0% | -24.60% | -0.0492 | 37.86% | 1.01 | 1/1 | 0 | 0.00 | 0/0 | CHAINWORKS(21.739%) | 0.1207 | **rejected** |
| notoriousWalletCircPct | high | 7.4169032989431605 | 100% | 1 | 0% | -24.60% | -0.0492 | 37.86% | 1.01 | 1/1 | 0 | 0.00 | 0/0 | BCASH(100%) | 0.1207 | **rejected** |
| notoriousWalletSupplyPct | high | 3.856214643421483 | 100% | 1 | 0% | -24.60% | -0.0492 | 37.86% | 1.01 | 1/1 | 0 | 0.00 | 0/0 | BCASH(100%) | 0.1207 | **rejected** |
| surgeStartSec | low | 4.05 | 100% | 1 | 0% | -20.53% | -0.0411 | 37.79% | 0.94 | 1/1 | 0 | 0.00 | 0/0 | 夯(9.877%) | 0.1287 | **rejected** |
| max10sDropPct | high | 45.2 | 100% | 1 | 0% | -20.53% | -0.0411 | 37.79% | 0.94 | 1/1 | 0 | 0.00 | 0/0 | QARC(19.668%) | 0.1287 | **rejected** |
| actTotalBnb90Ex60Buy | high | 1.9884623083030442 | 100% | 1 | 0% | -20.53% | -0.0411 | 37.79% | 0.94 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(3.225%) | 0.1287 | **rejected** |
| actTotalBnb90Ex60 | high | 3.773634829247741 | 100% | 1 | 0% | -20.53% | -0.0411 | 37.79% | 0.94 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(18.027%) | 0.1287 | **rejected** |
| launchBuyBundleWaves | high | 4 | 100% | 1 | 0% | -20.53% | -0.0411 | 37.79% | 0.94 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(50%) | 0.1287 | **rejected** |
| smartCopyWalletCircPct | high | 9.064844946175656 | 100% | 1 | 0% | -16.39% | -0.0328 | 37.72% | 0.87 | 1/1 | 0 | 0.00 | 0/0 | 蝴蝶羊你啊(7.304%) | 0.176 | **rejected** |
| minMaxBlockSpan | low | 3 | 100% | 1 | 0% | -14.76% | -0.0295 | 37.70% | 0.85 | 1/1 | 0 | 0.00 | 0/0 | QARC(133.333%) | 0.18 | **rejected** |
| splitBuySharePct90 | high | 34.62 | 100% | 1 | 0% | -14.76% | -0.0295 | 37.70% | 0.85 | 1/1 | 0 | 0.00 | 0/0 | ISO13133(0.087%) | 0.18 | **rejected** |
| splitBuyWallets90 | high | 6 | 100% | 1 | 0% | -14.76% | -0.0295 | 37.70% | 0.85 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(66.667%) | 0.18 | **rejected** |
| burstStallMs | high | 130000 | 100% | 1 | 0% | -10.64% | -0.0213 | 37.63% | 0.78 | 1/1 | 0 | 0.00 | 0/0 | CHAINWORKS(37.692%) | 0.2633 | **rejected** |
| dipReboundPct | high | 13.12 | 100% | 1 | 0% | -10.64% | -0.0213 | 37.63% | 0.78 | 1/1 | 0 | 0.00 | 0/0 | 夯(9.451%) | 0.2633 | **rejected** |
| sybilClusterHolderCircPct | high | 18.1 | 100% | 1 | 0% | -7.16% | -0.0143 | 37.57% | 0.72 | 1/1 | 0 | 0.00 | 0/0 | CHAINWORKS(2.21%) | 0.3173 | **rejected** |
| machineNetBuy180 | high | 0.4999 | 100% | 1 | 0% | -7.16% | -0.0143 | 37.57% | 0.72 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(39.208%) | 0.3173 | **rejected** |
| bundle4WalletBuyerSharePct | high | 48.98 | 100% | 1 | 0% | -7.16% | -0.0143 | 37.57% | 0.72 | 1/1 | 0 | 0.00 | 0/0 | ISO13133(47.203%) | 0.3173 | **rejected** |
| famousScalperHoldSharePct | high | 8.38 | 100% | 1 | 0% | -7.16% | -0.0143 | 37.57% | 0.72 | 1/1 | 0 | 0.00 | 0/0 | 黑羊(61.217%) | 0.3173 | **rejected** |
| tradesPerSecSinceFirstBigBuy08 | high | 1.393 | 66.1% | 2 | 50% | -0.84% | -0.0034 | 40.37% | 3.52 | 1/1 | 0 | -2.05 | 0/0 | 滚雪球(10.481%) | 0.2373 | **rejected** |
| minMaxBlockSpanSinceFirstBigBuy08 | low | 3 | 64.5% | 1 | 0% | -14.76% | -0.0295 | 39.99% | 3.14 | 1/1 | 0 | -2.05 | 0/0 | QARC(133.333%) | 0.1553 | **rejected** |
| sinceLastSmartAnyBuySec | low | 0.7 | 93.5% | 3 | 33.33% | -0.31% | -0.0019 | 39.98% | 3.13 | 2/3 | 1/0%/-3.99% | -2.57 | 0/0 | BCASH(14.286%) | 0.1967 | **rejected** |
| sinceLastSmartBigBuySec | low | 0.7 | 93.5% | 3 | 33.33% | -0.31% | -0.0019 | 39.98% | 3.13 | 2/3 | 1/0%/-3.99% | -2.57 | 0/0 | BCASH(14.286%) | 0.1967 | **rejected** |
| firstBlockBuyShare | low | 0.02679466765343393 | 100% | 7 | 28.57% | -3.29% | -0.0460 | 41.96% | 5.11 | 3/4 | 2/100%/48.02% | -4.31 | 0/0 | 夯(18.163%) | 0.0433 | **rejected** |
| fallLegDepthPctFlex | low | 3.62 | 14.5% | 1 | 0% | -14.76% | -0.0295 | 59.72% | 22.87 | 1/1 | 0 | -21.34 | 0/0 | QARC(46.685%) | 0 | **rejected** |

> 注：表中 cliff/permP 来自 JSON `factorReview` / `improvementIdeas[].staticEvidence`（cliff 为最近未入选 big/top5 赢家相对阈值距离；permP 为候选级固定掩码置换 p，未做全族 max-stat 多重检验校准）。所有 `rejected`/`backlog` 的完整中文理由见 JSON `factorReview[].reason` / `improvementIdeas[].reason`（每条均含 exact DROP/KEEP/recent/top5/big/null 数字）。

### 2.3 backlog 与主要否决理由摘要

| verdict | key / factor | side | threshold | 摘要 |
|---|---|---|---:|---|
| backlog | tradedBlkCountSinceFirstBigBuy08 | low | 41 | 可解释弱腿（与 05 同族，0.8BNB 大买块锚）：DROP n=11（36.36% / ROI -1.83%），recent DROP 4 全亏（0% / -8.68%）；top5/big 0。但覆盖仅 66.1%（21/62 null fail-open，含黑羊 +331%、蝴蝶羊你啊 +121%、BCASH +125.6%、哭哭羊、Skill Pad 等赢家），w2 DROP 含 有些动物+28.1% / 羊年红包+0.3% 使 w2 DROP ROI +14.19%；实际实盘 fail-open 会保留 … |
| backlog | maxCopyWalletHolderCircPct | high | 5.206184601079898 | 可解释弱腿：单个跟单簇名单钱包净持仓占流通 ≥5.21%＝单钱包过重控盘。DROP n=6（16.67% / ROI -9.64% / -0.1157B，4/4 有命中窗全负），recent DROP 2（羊 -0.34%、CLAUDE -3.99%）全亏，recent Δ+1.60pt，KEEP 56/66.07%/ROI 41.83%；top5/big 0。风险：① 阈值 5.206 距 big/top5 赢家 CHAINWORKS（5.070，+276.12%）仅 2.69%——线取 ≥5.25/5.3 可留… |
| backlog | tradedBlkCountSinceFirstBigBuy05 | low | 41 | 可解释弱腿：首个≥0.5BNB大买块起有交易块数过少（≤41）——大买单进场后跨块承接不足/站住时间不够。DROP n=12（41.67% / ROI -3.22% / -0.0773B），KEEP 44（68.18% / ROI 50.30%）；recent DROP 5（40% / -3.54%）vs KEEP 12（66.67% / 17.08%，Δ+5.70pt）；top5/big 0；perm p≈0.0066。但：① 阈值 41 紧贴 top1 大赢家 ISO13133（w4，+371.45%）的读数 … |
| backlog | burstWaveBuyN | high | 44 | 可解释但被同波更直接指标覆盖：burst 波内累计买入笔数高（≥44）代表断流重启后追买笔数拥挤。DROP n=7（42.86% / ROI -3.97%，含 推金球 +37.07%、羊年红包 +0.29%、领头羊 +0.3% 三个赢家），recent DROP 3（33.33% / -8.45%），KEEP 55/42.05%。与 P2 burstWaveSellBnb 同源（重叠 INUTILITY/羊/心心/GDOG），且高阈值 52 也仍含 推金球 +37%；不如直接看同波卖出额 P2。留 backlog。 |
| backlog | maxBlockRisePct | high | 60.04 | 可解释弱腿：全史单块最大涨幅 ≥60%＝曾经单块暴拉（不是慢速站住）。DROP n=6（33.33% / ROI -10.32% / -0.1238B，含 雪球屎壳郎 +24.11% 赢家），recent DROP 2（发财羊 -12.48% + 羊羴羴 +0.14% / ROI -6.17%），w0 无命中，KEEP 56/41.90%；top5/big 0。机制成立但只改善 w1（且含 1 个小赢家），recent 改善弱于 P1/P2；留 backlog 待更大样本。 |
| backlog | tradesPerSecSinceLaunch | high | 1.3058 | 可解释但缺近期证据：自发行每秒笔数高（≥1.31）=快盘/高频追高。DROP n=3（0% 胜 / ROI -30.36% / -0.1821B），KEEP 59/40.27%，top5/big 0；但 3 个命中全在旧窗（w2/w3/w4），recent 零命中（无法改善 w0/w1），且 T317 续二「慢盘轴」悬而未决。留 backlog。 |
| backlog | sell_side | inspect | null | 审计缺少卖腿成交明细，无法区分真回吐 vs 正常止盈/锁利/硬出口；且不能用静态 max600 直接改卖腿（方法论：卖侧需卖后路径诊断 + 首次触发回放 + 引擎 A/B）。列 backlog，建议下一轮在 182 做 sell-arrival-timeline 复核。 |
| backlog | tradesPerSecSinceFirstBigBuy08 | low | 0.162 | 近期弱但全窗DROP正/低覆盖；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 4.39%（n=8）/ 近期 DROP ROI -10.61%（n=3） / top5Drop 0 / bigDrop 0 |
| backlog | tradesRouterPct | low | 33.67 | 近期弱但全窗DROP正/误伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 13.16%（n=8）/ 近期 DROP ROI -7.75%（n=3） / top5Drop 0 / bigDrop 1 |
| backlog | bundle2WalletBnbShareWin32Pct | low | 15.52 | 与P1同族但全窗正收益；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 17.97%（n=10）/ 近期 DROP ROI -13.91%（n=2） / top5Drop 0 / bigDrop 1 |
| backlog | rsi14Sec | high | 65.87870752782669 | 近期弱但全窗DROP正/误伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 17.68%（n=8）/ 近期 DROP ROI -7.85%（n=3） / top5Drop 0 / bigDrop 1 |
| backlog | gmgnRouterBuySharePct | high | 87.12 | 近期弱但全窗DROP正；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 7.01%（n=6）/ 近期 DROP ROI -5.62%（n=3） / top5Drop 0 / bigDrop 0 |
| backlog | dumpingBuyerMaxBuyBnb | low | 0.2877 | 近期弱但全窗DROP正/误伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 12.26%（n=26）/ 近期 DROP ROI -5.53%（n=7） / top5Drop 0 / bigDrop 1 |
| backlog | tradesNetBuyRatioLongWin | high | 51.58 | 近期弱但全窗DROP正/误伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 16.22%（n=14）/ 近期 DROP ROI -2.1%（n=5） / top5Drop 0 / bigDrop 2 |
| backlog | machineNetBuy180 | low | -0.4198 | 近期弱但全窗DROP正/误伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 17.88%（n=5）/ 近期 DROP ROI -13.4%（n=3） / top5Drop 0 / bigDrop 1 |
| backlog | microBundleBlockStreak | high | 1 | 近期弱但全窗强正/右尾伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 56.49%（n=15）/ 近期 DROP ROI -20.33%（n=2） / top5Drop 2 / bigDrop 3 |
| backlog | holderTrendMedianUp | low | 0 | 近期弱但全窗强正/右尾伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 47.36%（n=19）/ 近期 DROP ROI -1.61%（n=4） / top5Drop 2 / bigDrop 2 |
| backlog | max10sDropPct | low | 11.04 | 全窗DROP正/弱；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 5.34%（n=13）/ 近期 DROP ROI -0.19%（n=5） / top5Drop 0 / bigDrop 0 |
| backlog | tradesPerSecSinceFirstBigBuy05 | low | 0.162 | 全窗DROP正/弱；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 12.92%（n=9）/ 近期 DROP ROI -5.03%（n=3） / top5Drop 0 / bigDrop 0 |
| backlog | singleSellerBlockSellBnb | low | 2.042 | 全窗DROP正/误伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 12.68%（n=15）/ 近期 DROP ROI -2.1%（n=5） / top5Drop 0 / bigDrop 1 |
| backlog | tailBuyBnb4s | low | 0.008 | 全窗DROP正/弱；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 7.31%（n=8）/ 近期 DROP ROI -4.38%（n=4） / top5Drop 0 / bigDrop 0 |
| backlog | legMaxGapSec | low | 3 | 全窗DROP正/误伤；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 5.59%（n=14）/ 近期 DROP ROI -1.61%（n=4） / top5Drop 0 / bigDrop 1 |
| backlog | anchor15sMaxBuyBnb | low | 0.0198 | 全窗DROP正/双尾风险；directionEligible=false 或近期负但全窗 DROP 净额为正/右尾伤害，不满足收紧条件。DROP ROI 6.08%（n=6）/ 近期 DROP ROI -0.82%（n=3） / top5Drop 0 / bigDrop 0 |
| backlog | blockLiquidityMedBnb | high | 0.1988 | 上轮 approve_land 候选本轮静态退化：0.1988 近窗 DROP 含赢家且 ROI 正；0.1933 全窗 DROP 转正。列 backlog 待新窗口复核，不重提。 |
| backlog | max10sDropPct | low | 9.15 | 全窗 DROP 净额几乎为 0、T2+ 为正且含赢家；仅 recent 2 票为负，不满足收紧门条件。留 backlog。 |
| backlog | bundle4WalletPerWalletMedianBnb | high | 0.1238 | 本轮近窗 DROP 为正、全窗分离弱；不满足收紧条件。留 backlog。 |

被否决的高分/险些候选（完整列表见 JSON `rejected[]`）：

| factor | side | threshold | 理由摘要 |
|---|---|---:|---|
| max5sRisePct | high | 85.59 | 台账已否证：T317 续四明确「max5sRisePct >= 80 ... 净伤害——别再提」；本轮 DROP n=4 含 羊羴羴 +0.14%，ROI -3.87%，近期 2（50% / -4.91%）。排除。 |
| maxBlockDropPct | high | 21.63088576109338 | 右尾误伤 + 仅近期 w1：DROP n=5 含 4（w4，+49.04%）赢家；最近命中 w1 2 回合（发财羊 -12.48%、Hooke -9.96%），w0 零命中；阈值 21.63 距 病毒2027（21.12，+40.35%）2.36% 悬崖。排除。 |
| maxBlockBuyCircPct | high | 25.2 | 阈值悬崖 + 弱分离：阈值 25.2 距 big/top5 赢家 CHAINWORKS（24.6，+276.12%）仅 2.44%（T403 已记录 23.8~24.9 悬崖）；DROP n=12 含 5 个赢家（モエ +17.1%、未央央 +48.8%、BabyTeslaSI +14.5% 等），ROI 仅 -0.98% / pnl −0.023B；仅 2/5 窗 DROP 负。排除。 |
| actTradersPerBnb | low | 5 | 与 actAvgTradeBnb 高侧同一批 5 回合（数学反向：每BNB交易者数≤5 ⇔ 笔均≥0.20B），最近命中仅 w1 Hooke 1 回合；阈值 5.0 距 CHAINWORKS（5.05，+276.12%）仅 1.0%——悬崖与近期失效同 actAvgTradeBnb high。排除。 |
| trendSlope | high | 0.02132613275613404 | 阈值悬崖 + 赢家误伤：最优线 0.021326 距 big/top5 黑羊（w3，trendSlope 0.021058，+331.03%）仅 1.27%，略放宽即误删大赢家；DROP n=7（28.57% / ROI -9.07%）中含 PNUT +51.52% 赢家与 不打羊矿机 +4.28%；近期 DROP 3（含 w1 不打羊矿机 +4.28%）。机制（短窗斜率陡=追高）可解释但线不可稳健落。排除。 |
| minMcap180s | low | 10.504710903 | 近期窗口回归（recent_window_regression）：全窗 DROP 16 回合 37.5% / ROI -1.73% 看似为负，但近期 DROP 6 回合 66.67% / ROI +11.66%（含 w0 百天讲坛 +35.35%、w1 AGI +43.99%），近期 KEEP 13 回合 53.85% / 11.25%——收紧反而拦住近窗赢家；且 minMcap180s>=10 是触发层判据，抬线会直接改变触发时机/缩量。排除。 |
| minMcap180s | high | 16.166604576 | 薄样本：DROP 仅 2 回合（含百天讲坛+35% 等）且全窗 −12.76% 由 2 票驱动；近期零命中；同时抬高市值上界涉及触发层判据（HHR 用户定位是上限最后再砍）。排除。 |
| actAvgTradeBnb | high | 0.2001 | 阈值悬崖 + 近期样本单一：最优线 0.2001 距 big/top5 赢家 CHAINWORKS（0.198，+276.12%）仅 1.06%；DROP n=5（1 胜 Cabal +7.81%，ROI -12.57%）最近命中仅 w1 Hooke 1 回合（w0 无命中）；线抬到 ≥0.205 则近期零命中、失去近窗价值。排除。 |
| maxBlockBuyBnb | high | 1.9132 | 台账已否证：T317 续四明确「maxBlockBuyBnb >= 2 拦 116 票净 +3.44B——均净伤害；别再提按涨幅占比/5秒涨幅拦」；本轮阈值 1.9132（贴 2）DROP 10 回合 4 胜 ROI -2.77%，且近期 DROP 含 麦穗与羊 +51.29%（recent DROP ROI +5.9% 正）。排除。 |
| actTotalBnb15s | low | 0.05686795954225212 | 弱且与既有臂重叠：阈值 0.0569 的 DROP n=7 中 5 胜（ROI 仅 -0.04% / −0.0005B，几乎无负期望），recent DROP 3 含 领头羊 +0.3%；本质是近15秒近乎无成交的薄盘，已被 high_hold_thin_turnover / long_gap / gap90 覆盖。排除。 |
| actTotalBnb30s | low | 0.14804287903562438 | 台账已否证方向：T317 续五/续九与四窗扫描明确「低活跃桶不是亏桶反而是本臂更好的那一半」（V4 池 actTotalBnb30s<0.2 市场窗 87 票 +0.99B），别再提活跃度下限；本轮 DROP n=6/7 混合（含 屎壳郎矿机 +10.85%、领头羊 +0.3%），ROI −5~−8% 薄且与既有 high_hold_thin_turnover/gap90 流动性门重叠。排除。 |
| actTotalBnb30s | high | 2.524206629716241 | DROP n=1 胜率 0% / ROI -9.96% / -0.01992B；KEEP ROI 37.62%（Δ相对基线 0.77pt）；逐窗 DROP 负 1/1；recent DROP 1 回合 0% / ROI -9.96%（Δ 1.19pt）；top5Drop=0 bigWinnerDrop=0；coverage 100%（null 0）；permP(fixed-mask)=0.264。判定：单票/极小样本（DROP n≤2），不具统计意义。 |
| tradesNetBuyRatioShortWin | high | 97.91 | 阈值悬崖 + 机制含混：阈值 97.91 距 bigWinner 滚雪球（97.44，+130.49%）仅 0.48%、BCASH 96.19（+125.55%）也不远；DROP n=5 含 领头羊2027 +0.3%（w1 赢家），ROI -6.24%；高净买比既可能买盘枯竭也可能强势，方向不稳。排除。 |
| gmgnUserPct | low | 14.87 | 右尾误伤 + 机制弱 + 薄样本：DROP n=4 含 big 4（w4，+49.04%，gmgnUserPct=0 无路由买入）赢家；ROI -1.89%（−0.015B）；近期 DROP 2（羊光大道、发财羊）为负但包含赢家抵销；gmgnUserPct 低=无聚合路由持仓，机制解释牵强。排除。 |
| holderRecent4BlockNetChange | high | 4 | 近期回归（见 backlog 说明）：recent DROP 5 ROI +12.15%（含百天讲坛 +35.35%、AGI +43.99%），recent Δ −0.27pt；排除。 |
| firstBlockBuyShare | low | 0.02679466765343393 | 近期回归（见 backlog 说明）：recent DROP 2 全为 w0 赢家 Skill Pad +83.32%、Declaude +12.73%，recent Δ −4.31pt；排除。 |

## 3. 正式候选详细卡片（静态证据仅线索，需引擎五窗 A/B）

### P-20261221-0635-hhr-1 · 高点站住新增显式激活臂 high_hold_buy_block_solo（同块≥2钱包买入块买额占比 ≤ 23.8% 拒）

- 类型：`gate_arm` · direction：`add_gate_arm` · target：`high_hold_retail` · factor：`bundle2WalletBnbSharePct` · side：`low` · status：`proposed`
- 机制：高点站住（high_hold_retail）买的是「拉升后长时间站住、由分散散户承接」的票。bundle2WalletBnbSharePct = 同块 ≥2 钱包买入块的合计买额 ÷ 全部已闭合买入块买额 ×100；≤23.8% 意味着 ≥76% 的买入 BNB 发生在单钱包块里——买盘由孤立单钱包/单笔大单驱动，几乎没有同块多钱包协同接力。高位横盘时这种「单点支撑」一旦停买，薄盘（市值 10–25 BNB）无人承接，买点后 2 分钟内即回落到下跌止损（w0 羊光大道 买后 ret120 −12.8%、羊羊得亿 ret120 −11.2%、w1 发财羊 ret120 −5.4%）。谁在买=少数单钱包/大单；谁在卖=早期买盘/获利盘；为什么可事前识别=fire 帧 FA 已按已闭合买入块实时聚合该占比（零新 FA 键，块表 T313 续十九已修乱序收敛）；失效边界=名单仅按已闭合块计（当前最大未闭合块不计），且 w2/w3 无命中（机制主要近窗）。
- 因子含义：同块≥2钱包买入块的合计买额 ÷ 全部已闭合买入块买额 ×100；低=买单几乎全来自单钱包块（无同块多钱包接力），高=同块钱包对/协同买入占比高
- 改法：新增原子显式激活臂 high_hold_buy_block_solo：`bundle2WalletBnbSharePct <= 23.8` 命中即触发帧拒买（键缺席/null/非有限数 fail-open）。拦「单钱包块主导买入、缺乏同块多钱包承接」的高位横盘票；放过同块≥2钱包承接占比正常/较高的票。仅 high_hold_retail.policy.factorCheckArmActivate 末位追加；零新 FA 键、不改触发腿/主包。

#### 静态证据（选定阈值）

- 选定阈值 `23.8`（扫描最优 `22.26`）；扫描最优 22.26；样本读数：14.66(发财羊 -12.48%)、15.52(羊羊得亿 -15.34%)、22.21(屎壳郎病毒 +1.88%)、22.26(羊光大道 -15.03%)、下一值 25.62(蝴蝶羊你啊 +121.11%，bigWinner)。天然空档 (22.26, 25.62) 宽约 15%；推荐线 23.8（距两侧均约 6.5%），该区间内任意阈值静态掩码相同：DROP 4 / KEEP 58。不得抬到 ≥25.62（会误删 bigWinner 蝴蝶羊你啊）。
- DROP：n=4 / 胜 1(25%) / ROI -10.25% / pnl -0.081961B / 成本 0.8B；KEEP：n=58 / 胜 37(63.79%) / ROI 40.1% / pnl 4.651443B；baseline ROI 36.85%；ΔKeepVsBase **+3.25pt**；ΔKeepVsDrop 50.35pt；逐窗 DROP 负 2/3。
- DROP tokens：w0/羊光大道(-15.03%)、w0/羊羊得亿(-15.34%)、w1/发财羊(-12.48%)、w4/屎壳郎病毒(1.88%)
- top5Drop=0 ；bigWinnerDrop=0 
- T1 DROP：2 回合 50% / ROI -5.3% / -0.021214B；T2+ DROP：2 回合 0% / ROI -15.19% / -0.060747B
- 覆盖 100%（nonNull 62 / null 0）；置换 p（fixed-mask, 本地固定掩码置换 4000 次（按 DROP 回合数随机抽等量回合，统计 KEEP−DROP ROI 差值；候选级、未做全族 max-stat 多重检验校准））= **0.0522**
- 阈值邻域：below [15.52,22.21,22.26] / above [25.62,27.72,28.33]；最近未入选 big/top5 cliff：蝴蝶羊你啊(w3, ROI 121.11%, value 25.62, relDist 7.647%)

| 窗口 | 基线 n/胜率/ROI | DROP n/胜率/ROI/pnl | KEEP n/胜率/ROI | 预计 KEEP（fail-open）n/ROI |
|---|---|---|---|---|
| w0 | 10/50%/10.23% | 2/0%/-15.19% / -0.060747 | 8/62.5%/16.59% | 8/62.5%/16.59% |
| w1 | 9/66.67%/12.66% | 1/0%/-12.48% / -0.02497 | 8/75%/15.8% | 8/75%/15.8% |
| w2 | 13/61.54%/15.17% | 0/—%/—% / 0 | 13/61.54%/15.17% | 13/61.54%/15.17% |
| w3 | 13/46.15%/53.15% | 0/—%/—% / 0 | 13/46.15%/53.15% | 13/46.15%/53.15% |
| w4 | 17/76.47%/69.43% | 1/100%/1.88% / 0.003756 | 16/75%/73.65% | 16/75%/73.65% |

- **近期（w0+w1）**：基线 19 回合 57.89% / ROI 11.38% / 0.432523B；DROP 3 回合 0% / ROI -14.29% / -0.085717B；KEEP（fail-open）16 回合 68.75% / ROI 16.19% / 0.51824B（近期 Δ **+4.81pt**）；
  - w0：基线 10回合/50%/10.23% → KEEP 8回合/62.5%/16.59%（+6.36pt；DROP 2 回合：羊光大道(-15.03%)、羊羊得亿(-15.34%)）
  - w1：基线 9回合/66.67%/12.66% → KEEP 8回合/75%/15.8%（+3.14pt；DROP 1 回合：发财羊(-12.48%)）
- **交易次数影响**：整体 62→58（−6.45%）；近期 19→16（−15.79%）；w0 10→8（−2）；w1 9→8（−1）。
- 扫描阈值对照（22.26）：DROP n=4 25%/-10.25%；recent DROP 3/0%/-14.29%；top5/big 0/0

#### 改动与测试（草稿）

- 文件：src/market-analysis/factor-pre-buy-check.js、src/market-analysis/point-type-router.js、src/web/static/js/experiment_signals.js、test/_test_high_hold_gate_arms.cjs、test/_test_high_hold_retail.cjs、test/_test_fp_arm_add_mix.cjs、test/_test_gate_layer.cjs
- 臂：`high_hold_buy_block_solo` · label「参与结构·同块多钱包买入占比过低」 · category `participation` · condition：`bundle2WalletBnbSharePct <= 23.8（键缺席/null/非有限数 fail-open 不命中）`（atomic，1 条件，零新 FA 键）
- policy：high_hold_retail.policy.factorCheckArmActivate 末位追加（其余类型/判据/主包零改动）；主包改动=false；两层同文=false
- 版本：pointType PT289→PT290（激活/新增政策臂；若与其它新臂同批走 base-arms，则 base 提交 FP148→FP149 加休眠臂 + 激活提交 bump PT）；factorPrebuy FP148→FP149（新臂代码新增 GATE_ARM_CODES/ACTIVATION_ONLY/category 映射/门行）；mainPack 不变（v176，非触发腿改动）
- 单测：test/_test_high_hold_gate_arms.cjs：常量/真值表/恰线/缺键 fail-open/真 policy 门层链序/门行文案/镜像/触发层零改动；同步版本锁、GATE_ARM_CODES/门行数量与 _test_fp_arm_add_mix / _test_gate_layer

#### 风险与 A/B 设计

- 薄样本：全窗仅 4 个 DROP 回合（近期 3 个）——方向来自少量回合，统计功效有限；需引擎 A/B 验证。
- 近窗交易数影响：整体 62→58（-6.45%），近期 19→16（-15.79%；w0 10→8，w1 9→8）——属定向拦坏票，但需在 A/B 复核是否触发缩量护栏。
- 阈值来自当前 62 回合池的观测空档（扫描最优 22.26；样本读数：14.66(发财羊 -12.48%)、15.52(羊羊得亿 -15.34%)、22.21(屎壳郎病毒 +1.88%)、22.26(羊光大道 -15.03%)、下一值 25.62(蝴蝶羊你啊 +121.11%，bigWinner)。天然空档 (22.26, 25.62) 宽约 15%；推荐线 23.8（距两侧均约 6.5%），该区间内任意阈值静态掩码相同：DROP 4 / KEEP 58。不得抬到 ≥25.62（会误删 bigWinner 蝴蝶羊你啊）。），跨越该空档的微小漂移可能吞掉边界赢家；必须固定在空档内并按版本锁回归。
- 静态 only：本臂为触发帧当场拒，若同票后续重触发仍可能成交（非单调/动态池），实盘/回测实际拦截与静态 DROP 不必逐回合相等；以引擎 A/B 为准。
- 机制边界：低同块多钱包占比也可能出现在正常冷清盘；w2/w3 无命中，机制主要来自近窗结构。
- flags：thin_sample, recent_sample_small, recent_volume_targeted, threshold_from_4_to_5_points
- A/B 设计：单变量——对照=当前基线 PT289/FP148/v176；实验=在对照提交上加 `high_hold_buy_block_solo`（新增臂 FP148→FP149，HHR policy 激活 PT289→PT290；其余配置/激活表/窗口逐键一致）；五窗全量，frozen 只读缓存；主表按 w0→w1→w2~w4 排序，必报 w0/w1 n/胜率/ROI、整体/逐窗 ROI、交易次数变化、top5/big/毕业误伤、非目标类型 spillover、完整性三条全 0、README/skeptic 风险披露。

---

### P-20261221-0635-hhr-2 · 高点站住新增显式激活臂 high_hold_burst_wave_sell_heavy（断流重启 burst 波内累计卖出 BNB ≥ 3.02 拒）

- 类型：`gate_arm` · direction：`add_gate_arm` · target：`high_hold_retail` · factor：`burstWaveSellBnb` · side：`high` · status：`proposed`
- 机制：burstWaveSellBnb = 当前 burst 波（上一次 ≥30 秒静默之后重新开始的那一段活跃波）内累计卖出 BNB；从未出现 ≥30s 断流的票该键=0。HHR 的「站住票」常经历短暂静默后再点火，≥3.02 BNB 表示重启后的这段波已被卖方累计砸出 3+ BNB（买笔虽还在、anchorTickIsBuy 也刚翻红，但同波卖压远大于健康横盘），买在卖盘仍未消化的复苏波里，价格很快回落（案源 w0 INUTILITY burst 内卖 4.24B → −25.32%、w0 羊 3.32B → 虽仅 −0.34% 但 max600 37% 后回吐、w3 心心家族 4.54B → −10.64%、w3 GDOG.BOT 3.15B → −29.14%）。谁在卖=断流前持仓者/早期买盘在重启波派发；谁在买=被翻红吸引的追高单；可事前识别=fire 帧 FA 的 burst 状态机现成键；失效边界=只覆盖经历过 ≥30s 静默的票（未断流票该键=0 不拦，故只是子结构收紧不是全量门），且 w4 モエ(+17.1%) 在较低阈值 2.90 附近被隔开。
- 因子含义：当前 burst 波（上次≥30秒静默重启后）累计卖出 BNB；0=未开波或波内无卖单；高=断流重启后的活跃波里卖盘累计很重
- 改法：新增原子显式激活臂 high_hold_burst_wave_sell_heavy：`burstWaveSellBnb >= 3.02` 命中即触发帧拒买（键缺席/null/非有限数 fail-open）。拦「断流重启波内累计卖出过高、抛压未消化」的严格买入点；放过未断流（键=0）或重启波卖压温和的站住票。仅 high_hold_retail.policy.factorCheckArmActivate 末位追加；零新 FA 键、不改触发腿/主包。

#### 静态证据（选定阈值）

- 选定阈值 `3.02`（扫描最优 `2.775831331383102`）；扫描最优 2.7758（=TSLA1000 -2.91%）；邻近读数：2.5376(CHAINWORKS +276.12%，big/top5)、2.7758(TSLA1000 -2.91%)、2.9034(モエ +17.10%)、3.1495(GDOG.BOT -29.14%)、3.3191(羊 -0.34%)、4.2422(INUTILITY -25.32%)、4.5413(心心家族 -10.64%)。线取 3.02 落 (2.9034,3.1495) 空档（距モエ 4.0%、距 GDOG 4.1%）：DROP 恰 4 回合全亏 / 0 胜；2.95~3.1 同掩码。若取 2.7758 或更低会把 モエ(+17.1%) 与 TSLA1000 一并纳入、近期缩量增大；若取 3.02 保住 w0/w1 更多交易且不误删赢家。
- DROP：n=4 / 胜 0(0%) / ROI -16.36% / pnl -0.130875B / 成本 0.8B；KEEP：n=58 / 胜 38(65.52%) / ROI 40.52% / pnl 4.700357B；baseline ROI 36.85%；ΔKeepVsBase **+3.67pt**；ΔKeepVsDrop 56.88pt；逐窗 DROP 负 2/2。
- DROP tokens：w0/INUTILITY(-25.32%)、w0/羊(-0.34%)、w3/心心家族(-10.64%)、w3/GDOG.BOT(-29.14%)
- top5Drop=0 ；bigWinnerDrop=0 
- T1 DROP：2 回合 0% / ROI -27.23% / -0.108923B；T2+ DROP：2 回合 0% / ROI -5.49% / -0.021952B
- 覆盖 100%（nonNull 62 / null 0）；置换 p（fixed-mask, 本地固定掩码置换 4000 次（按 DROP 回合数随机抽等量回合，统计 KEEP−DROP ROI 差值；候选级、未做全族 max-stat 多重检验校准））= **0.0132**
- 阈值邻域：below [2.5375706311923647,2.775831331383102,2.9033930179889724] / above [3.1494555196428116,3.3191465364699217,4.242209936463953]；最近未入选 big/top5 cliff：CHAINWORKS(w4, ROI 276.12%, value 2.5375706311923647, relDist 15.974%)

| 窗口 | 基线 n/胜率/ROI | DROP n/胜率/ROI/pnl | KEEP n/胜率/ROI | 预计 KEEP（fail-open）n/ROI |
|---|---|---|---|---|
| w0 | 10/50%/10.23% | 2/0%/-12.83% / -0.051321 | 8/62.5%/16% | 8/62.5%/16% |
| w1 | 9/66.67%/12.66% | 0/—%/—% / 0 | 9/66.67%/12.66% | 9/66.67%/12.66% |
| w2 | 13/61.54%/15.17% | 0/—%/—% / 0 | 13/61.54%/15.17% | 13/61.54%/15.17% |
| w3 | 13/46.15%/53.15% | 2/0%/-19.89% / -0.079554 | 11/54.55%/66.43% | 11/54.55%/66.43% |
| w4 | 17/76.47%/69.43% | 0/—%/—% / 0 | 17/76.47%/69.43% | 17/76.47%/69.43% |

- **近期（w0+w1）**：基线 19 回合 57.89% / ROI 11.38% / 0.432523B；DROP 2 回合 0% / ROI -12.83% / -0.051321B；KEEP（fail-open）17 回合 64.71% / ROI 14.23% / 0.483844B（近期 Δ **+2.85pt**）；
  - w0：基线 10回合/50%/10.23% → KEEP 8回合/62.5%/16%（+5.77pt；DROP 2 回合：INUTILITY(-25.32%)、羊(-0.34%)）
  - w1：基线 9回合/66.67%/12.66% → KEEP 9回合/66.67%/12.66%（+0.00pt；DROP 0 回合：无）
- **交易次数影响**：整体 62→58（−6.45%）；近期 19→17（−10.53%）；w0 10→8（−2）；w1 9→9（−0）。
- 扫描阈值对照（2.775831331383102）：DROP n=6 16.67%/-8.54%；recent DROP 3/0%/-9.52%；top5/big 0/0

#### 改动与测试（草稿）

- 文件：src/market-analysis/factor-pre-buy-check.js、src/market-analysis/point-type-router.js、src/web/static/js/experiment_signals.js、test/_test_high_hold_gate_arms.cjs、test/_test_high_hold_retail.cjs、test/_test_fp_arm_add_mix.cjs、test/_test_gate_layer.cjs
- 臂：`high_hold_burst_wave_sell_heavy` · label「卖压出货·断流重启波内累计卖出过高」 · category `dumping` · condition：`burstWaveSellBnb >= 3.02（键缺席/null/非有限数 fail-open 不命中）`（atomic，1 条件，零新 FA 键）
- policy：high_hold_retail.policy.factorCheckArmActivate 末位追加（其余类型/判据/主包零改动）；主包改动=false；两层同文=false
- 版本：pointType PT289→PT290（激活/新增政策臂；若与其它新臂同批走 base-arms，则 base 提交 FP148→FP149 加休眠臂 + 激活提交 bump PT）；factorPrebuy FP148→FP149（新臂代码新增 GATE_ARM_CODES/ACTIVATION_ONLY/category 映射/门行）；mainPack 不变（v176，非触发腿改动）
- 单测：test/_test_high_hold_gate_arms.cjs：常量/真值表/恰线/缺键 fail-open/真 policy 门层链序/门行文案/镜像/触发层零改动；同步版本锁、GATE_ARM_CODES/门行数量与 _test_fp_arm_add_mix / _test_gate_layer

#### 风险与 A/B 设计

- 薄样本：全窗仅 4 个 DROP 回合（近期 2 个）——方向来自少量回合，统计功效有限；需引擎 A/B 验证。
- 近窗交易数影响：整体 62→58（-6.45%），近期 19→17（-10.53%；w0 10→8，w1 9→9）——属定向拦坏票，但需在 A/B 复核是否触发缩量护栏。
- 阈值来自当前 62 回合池的观测空档（扫描最优 2.7758（=TSLA1000 -2.91%）；邻近读数：2.5376(CHAINWORKS +276.12%，big/top5)、2.7758(TSLA1000 -2.91%)、2.9034(モエ +17.10%)、3.1495(GDOG.BOT -29.14%)、3.3191(羊 -0.34%)、4.2422(INUTILITY -25.32%)、4.5413(心心家族 -10.64%)。线取 3.02 落 (2.9034,3.1495) 空档（距モエ 4.0%、距 GDOG 4.1%）：DROP 恰 4 回合全亏 / 0 胜；2.95~3.1 同掩码。若取 2.7758 或更低会把 モエ(+17.1%) 与 TSLA1000 一并纳入、近期缩量增大；若取 3.02 保住 w0/w1 更多交易且不误删赢家。），跨越该空档的微小漂移可能吞掉边界赢家；必须固定在空档内并按版本锁回归。
- 静态 only：本臂为触发帧当场拒，若同票后续重触发仍可能成交（非单调/动态池），实盘/回测实际拦截与静态 DROP 不必逐回合相等；以引擎 A/B 为准。
- 机制边界：仅覆盖经历 ≥30s 静默重启的票（未断流票键=0 不拦）；对未断流高卖压无约束。
- flags：thin_sample, recent_sample_small, recent_volume_targeted, threshold_from_4_to_5_points
- A/B 设计：单变量——对照=当前基线 PT289/FP148/v176；实验=在对照提交上加 `high_hold_burst_wave_sell_heavy`（新增臂 FP148→FP149，HHR policy 激活 PT289→PT290；其余配置/激活表/窗口逐键一致）；五窗全量，frozen 只读缓存；主表按 w0→w1→w2~w4 排序，必报 w0/w1 n/胜率/ROI、整体/逐窗 ROI、交易次数变化、top5/big/毕业误伤、非目标类型 spillover、完整性三条全 0、README/skeptic 风险披露。

---

### P-20261221-0635-hhr-3 · 高点站住新增显式激活臂 high_hold_20blk_bleed（最近20个有交易块区间涨幅 ≤ -8% 拒）

- 类型：`gate_arm` · direction：`add_gate_arm` · target：`high_hold_retail` · factor：`tradedBlkChg20Pct` · side：`low` · status：`proposed`
- 机制：tradedBlkChg20Pct = 最近 20 个有交易块的价格涨跌幅%（块窗，不是 5 秒级）。HHR 要求「拉升后长时间站住」，但若买点前跨 20 个有交易块仍录得 ≤ -8% 跌幅，说明站住形态的重心仍在多块阴跌/失血（不是 5s 急跌回稳）。这类票买点后继续走低（案源 w0 羊光大道 20 块 -15.06% → −15.03%；w2 DARKBNB -9.8% → −24.6%；w2 ゆるナキン -9.43% → −30.74%；w3 心心家族 -14.56% → −10.64%；w4 羊富贵 -15.14% → −3.66%）；谁在卖=持续的早期/获利卖方把价格重心压低；谁在买=被 anchor 买单吸引的抄底盘；可事前识别=FA `_tradedBlockChgFactors` 现成键（全史块链）；失效边界=命中全部是重触发帧（T1 DROP=0），仅约束重触发质量。
- 因子含义：最近20个有交易块区间的价格涨跌%（块窗趋势）；负=跨多块持续阴跌，正=多块抬升
- 改法：新增原子显式激活臂 high_hold_20blk_bleed：`tradedBlkChg20Pct <= -8.0` 命中即触发帧拒买（键缺席/null/非有限数 fail-open）。拦「跨 20 个有交易块仍阴跌 >8%、站住形态已破/重心下移」的买点；放过块窗价格企稳或抬升的站住票。仅 high_hold_retail.policy.factorCheckArmActivate 末位追加；零新 FA 键、不改触发腿/主包。

#### 静态证据（选定阈值）

- 选定阈值 `-8`（扫描最优 `-6.98`）；扫描最优 -6.98（=GDOG.BOT -29.14%，仅在 -6.76 的 BCASH bigWinner +125.55% 下方 3.1%——不可采用）；样本：-15.14 羊富贵、-15.06 羊光大道、-14.56 心心家族、-9.8 DARKBNB、-9.43 ゆるナキン、-6.98 GDOG.BOT、-6.76 BCASH(+125.55%)。线取 -8.0（=-7.5 同掩码，须 ≤-7.0）落在 (-9.43,-6.98) 空档：DROP 5 回合 0 胜 / ROI −16.93%；距 BCASH 18.3%，距 GDOG 14.6%；保 big/top5 全部。若取 -7.0 可多拦 GDOG（T1 亏 −29.14%）但距 BCASH 仅 3.5%，风险陡增。
- DROP：n=5 / 胜 0(0%) / ROI -16.93% / pnl -0.169322B / 成本 1B；KEEP：n=57 / 胜 38(66.67%) / ROI 41.57% / pnl 4.738804B；baseline ROI 36.85%；ΔKeepVsBase **+4.72pt**；ΔKeepVsDrop 58.5pt；逐窗 DROP 负 4/4。
- DROP tokens：w0/羊光大道(-15.03%)、w2/DARKBNB(-24.6%)、w2/ゆるナキン(-30.74%)、w3/心心家族(-10.64%)、w4/羊富贵(-3.66%)
- top5Drop=0 ；bigWinnerDrop=0 
- T1 DROP：无；T2+ DROP：5 回合 0% / ROI -16.93% / -0.169322B
- 覆盖 100%（nonNull 62 / null 0）；置换 p（fixed-mask, 本地固定掩码置换 4000 次（按 DROP 回合数随机抽等量回合，统计 KEEP−DROP ROI 差值；候选级、未做全族 max-stat 多重检验校准））= **0.0045**
- 阈值邻域：below [-14.56,-9.8,-9.43] / above [-6.98,-6.76,-5.31]；最近未入选 big/top5 cliff：BCASH(w2, ROI 125.55%, value -6.76, relDist 15.5%)

| 窗口 | 基线 n/胜率/ROI | DROP n/胜率/ROI/pnl | KEEP n/胜率/ROI | 预计 KEEP（fail-open）n/ROI |
|---|---|---|---|---|
| w0 | 10/50%/10.23% | 1/0%/-15.03% / -0.030066 | 9/55.56%/13.04% | 9/55.56%/13.04% |
| w1 | 9/66.67%/12.66% | 0/—%/—% / 0 | 9/66.67%/12.66% | 9/66.67%/12.66% |
| w2 | 13/61.54%/15.17% | 2/0%/-27.67% / -0.110674 | 11/72.73%/22.96% | 11/72.73%/22.96% |
| w3 | 13/46.15%/53.15% | 1/0%/-10.64% / -0.021271 | 12/50%/58.47% | 12/50%/58.47% |
| w4 | 17/76.47%/69.43% | 1/0%/-3.66% / -0.007311 | 16/81.25%/73.99% | 16/81.25%/73.99% |

- **近期（w0+w1）**：基线 19 回合 57.89% / ROI 11.38% / 0.432523B；DROP 1 回合 0% / ROI -15.03% / -0.030066B；KEEP（fail-open）18 回合 61.11% / ROI 12.85% / 0.462589B（近期 Δ **+1.47pt**）；
  - w0：基线 10回合/50%/10.23% → KEEP 9回合/55.56%/13.04%（+2.81pt；DROP 1 回合：羊光大道(-15.03%)）
  - w1：基线 9回合/66.67%/12.66% → KEEP 9回合/66.67%/12.66%（+0.00pt；DROP 0 回合：无）
- **交易次数影响**：整体 62→57（−8.06%）；近期 19→18（−5.26%）；w0 10→9（−1）；w1 9→9（−0）。
- 扫描阈值对照（-6.98）：DROP n=6 0%/-18.97%；recent DROP 1/0%/-15.03%；top5/big 0/0

#### 改动与测试（草稿）

- 文件：src/market-analysis/factor-pre-buy-check.js、src/market-analysis/point-type-router.js、src/web/static/js/experiment_signals.js、test/_test_high_hold_gate_arms.cjs、test/_test_high_hold_retail.cjs、test/_test_fp_arm_add_mix.cjs、test/_test_gate_layer.cjs
- 臂：`high_hold_20blk_bleed` · label「点位形态·近20有交易块持续阴跌」 · category `entry` · condition：`tradedBlkChg20Pct <= -8（键缺席/null/非有限数 fail-open 不命中）`（atomic，1 条件，零新 FA 键）
- policy：high_hold_retail.policy.factorCheckArmActivate 末位追加（其余类型/判据/主包零改动）；主包改动=false；两层同文=false
- 版本：pointType PT289→PT290（激活/新增政策臂；若与其它新臂同批走 base-arms，则 base 提交 FP148→FP149 加休眠臂 + 激活提交 bump PT）；factorPrebuy FP148→FP149（新臂代码新增 GATE_ARM_CODES/ACTIVATION_ONLY/category 映射/门行）；mainPack 不变（v176，非触发腿改动）
- 单测：test/_test_high_hold_gate_arms.cjs：常量/真值表/恰线/缺键 fail-open/真 policy 门层链序/门行文案/镜像/触发层零改动；同步版本锁、GATE_ARM_CODES/门行数量与 _test_fp_arm_add_mix / _test_gate_layer

#### 风险与 A/B 设计

- 薄样本：全窗仅 5 个 DROP 回合（近期 1 个）——方向来自少量回合，统计功效有限；需引擎 A/B 验证。
- 近窗交易数影响：整体 62→57（-8.06%），近期 19→18（-5.26%；w0 10→9，w1 9→9）——属定向拦坏票，但需在 A/B 复核是否触发缩量护栏。
- 阈值来自当前 62 回合池的观测空档（扫描最优 -6.98（=GDOG.BOT -29.14%，仅在 -6.76 的 BCASH bigWinner +125.55% 下方 3.1%——不可采用）；样本：-15.14 羊富贵、-15.06 羊光大道、-14.56 心心家族、-9.8 DARKBNB、-9.43 ゆるナキン、-6.98 GDOG.BOT、-6.76 BCASH(+125.55%)。线取 -8.0（=-7.5 同掩码，须 ≤-7.0）落在 (-9.43,-6.98) 空档：DROP 5 回合 0 胜 / ROI −16.93%；距 BCASH 18.3%，距 GDOG 14.6%；保 big/top5 全部。若取 -7.0 可多拦 GDOG（T1 亏 −29.14%）但距 BCASH 仅 3.5%，风险陡增。），跨越该空档的微小漂移可能吞掉边界赢家；必须固定在空档内并按版本锁回归。
- 静态 only：本臂为触发帧当场拒，若同票后续重触发仍可能成交（非单调/动态池），实盘/回测实际拦截与静态 DROP 不必逐回合相等；以引擎 A/B 为准。
- 机制边界：命中全部是重触发帧（T1=0），只约束重触发质量；与 P1 在羊光大道上重叠。
- flags：thin_sample, recent_sample_small, recent_volume_targeted, threshold_from_4_to_5_points, t2_only, repeat_prior_round_candidate_P-20261221-0237-hhr-3
- A/B 设计：单变量——对照=当前基线 PT289/FP148/v176；实验=在对照提交上加 `high_hold_20blk_bleed`（新增臂 FP148→FP149，HHR policy 激活 PT289→PT290；其余配置/激活表/窗口逐键一致）；五窗全量，frozen 只读缓存；主表按 w0→w1→w2~w4 排序，必报 w0/w1 n/胜率/ROI、整体/逐窗 ROI、交易次数变化、top5/big/毕业误伤、非目标类型 spillover、完整性三条全 0、README/skeptic 风险披露。

---

### P-20261221-0635-hhr-4 · high_hold_retail：将 high_hold_60s_band（chg60Pct∈[0,15]）从显式激活门臂前移到 pointType 判据 + P27 触发腿 condition（用户本轮提案）

- 类型：`criterion_change` · direction：`criterion_tighten` · target：`high_hold_retail` · factor：`chg60Pct` · side：`band` · status：`proposed_needs_ab`
- 机制：把「60 秒涨幅 ∈ [0,15]（缓慢抬升/横住）」从门层过滤前移为点位判据与买腿触发条件：不是直接放开（仍拒绝带外买点），而是让带外时刻根本不产生触发——省下 P27 signalGate 的 maxTriggers=3 触发预算与 triggerCooldownSec=30s 冷却，同时省下全局 BuySignalThrottle 的 per-token 冷却（3s）与发射次数帽（admit 无论门拒是否通过都记账）。同票后续回到带内时仍可触发（原方案可能已被带外信号耗尽 3 次预算/处于冷却而无法上车），理论上弱支配原方案的同票在带召回。带外时刻不再落 HHR 信号行，也不消耗其它腿共享的 token 级发射帽。谁在买/谁在卖与带内不变（仍由既有 16→15 个显式臂与全部判据过滤）；为什么可事前识别=chg60Pct 是 FA 已有键、fire 帧可得、全部 2413 条 HHR 信号无 null；失效边界/风险=条件写进触发层会改变买点时机与触发动力学（非单调带等待回带），不能按静态过滤等价看待，必须引擎 A/B；chg60Pct null 语义由门臂 fail-open 变为条件 fail-closed（当前池 0 null、执行回合 chg60 0.34~14.89）。
- 因子含义：chg60Pct = 近 60 秒可靠成交价相对 60 秒前价格的涨跌%；high_hold_60s_band 现行臂在 chg60Pct<0 或 >15 时拒（只放行 [0,15] 的缓慢抬升/横住带）
- 改法：① point-type-router.js 的 high_hold_retail.condition 末尾追加 `AND chg60Pct >= 0 AND chg60Pct <= 15`；② scripts/deploy-trading-strategy.cjs 主包 P27 买腿 condition 同步同文追加（两层同文），bump 主包 v176→v177；③ high_hold_retail.policy.factorCheckArmActivate 移除 high_hold_60s_band（16→15 臂）；④ 臂代码可留档休眠（沿用 T345 high_hold_machine_net_buy 退役做法，不删 GATE_ARM_CODES/类别镜像 → FP 可不变），若删除臂代码则 FP148→FP149；⑤ bump POINT_TYPE_VERSION PT289→PT290；⑥ 更新 _test_high_hold_retail / _test_high_hold_gate_arms / _test_point_type_router 等版本/判据/激活面单测。拦哪类票/放过哪类票：带外（60s 急涨或下跌）不触发（原门也拒，不新增带外买入）；带内（0~15% 缓慢抬升）照常触发并按剩余 15 臂过滤；变化在于带外信号不再消耗 P27 触发预算/冷却与 token 级发射帽，允许同票更晚回到带内时触发。

#### 静态/审计证据（按审计口径复核，与协调者粗算一致）

**high_hold_60s_band 信号池（非执行 HHR 信号，ret300=oc.ret300 静态反事实）**

| 窗口 | allHHR 信号 / exec | ANY 命中 信号/票 | ANY mean / median / pos% / max600≥100 | PRIMARY 信号/票 mean/median | SOLE 信号/票 mean/median/pos% |
|---|---|---|---|---|---|
| 全五窗 | 2413 / 62 | 1480/755 | -4.23% / -12.24% / 34.46% / 147 | 1147/624 -4.9%/-13.43% | 45/42 -4.84%/-7.32%/42.22% |
| w0 | 308 / 10 | 181/94 | 3.18% / -0.8% / 48.62% / 26 | 134/72 2.44%/-1.79% | 5/5 19.18%/29.15%/80% |
| w1 | 452 / 9 | 301/145 | -4.93% / -13.96% / 34.88% / 33 | 230/118 -6.05%/-14.75% | 17/15 -7.32%/-9.75%/35.29% |
| w2 | 475 / 13 | 283/148 | -8.92% / -15.52% / 28.62% / 18 | 217/126 -10.73%/-17.11% | 3/3 -3.01%/-7.32%/33.33% |
| w3 | 674 / 13 | 431/220 | -5.78% / -13.62% / 31.79% / 42 | 340/186 -5.55%/-14% | 12/11 -12.87%/-22.73%/33.33% |
| w4 | 504 / 17 | 284/148 | -1.17% / -10.66% / 34.86% / 28 | 226/122 -1.52%/-12.72% | 8/8 -3.19%/3.77%/50% |

- ANY 1480 信号/755 票，meanRet300 -4.23%、median -12.24%、正收益占比 34.46%、mean max600 39.26%、max600≥100 147；PRIMARY 1147/624；SOLE 45/42 mean -4.84% / median -7.32% / pos 42.22%。
- 逐窗 ANY：w0 3.18%（中位 -0.8%，pos 48.62%，n=181，94 票）；w1 -4.93%（n=301）；w2 -8.92%；w3 -5.78%；w4 -1.17%。
- SOLE：w0 5 条 mean 19.18% / median 29.15% / pos 80%；w1 17 条 mean -7.32% / median -9.75%；w2 3 / -3.01%；w3 12 / -12.87%；w4 8 / -3.19%。

**信号池与触发预算（能否增加召回）**

- 全五窗 HHR 信号 2413 条 / 944 票；exec 62 回合；带外（chg60 ∉ [0,15]）1480 条、带内 933 条（exec 62 + 被其它臂拦 871）；chg60 null 0；exec chg60 范围 0.34~14.89（全部在带内）。
- 被 60s_band 拦的票 755 / 944；未成交且 3 次触发耗尽（triggerNo 1..3）668 票，其中 3 次信号全部命中 60s_band 216 票、全部由 60s_band 主拒 **143 票**（w0 21 / w1 34 / w2 19 / w3 39 / w4 30；429 条信号，ret300 mean -4.9%，pos 33.8%）。
- 已执行回合 62 票中：有前置任意被拦信号 30 票；有前置 60s_band 被拦 22 票；有前置 60s_band 主拒 22 票；triggerNo 分布 {"1":32,"2":17,"3":13}。

解读：① 带外被拦信号整体 / w1~w4 为负期望，不能直接删门臂（见 §2.3 否决项），但 w0 ANY ret300 mean +3.18%（median −0.80%，pos 48.6%）与 w0 SOLE 5 条 +19.18%（4/5 正）提示 w0 被门拦池并非全负；② 143 票 3 次触发全部被 60s_band 主拒、耗尽 P27 maxTriggers=3 预算且未成交——前移到触发层后这 3 次带外帧不再触发，预算/30s 冷却保留给后续带内时刻；③ 22 票已执行票此前有 60s_band 主拒历史，说明带内重触发路径本就存在（非单调带=等待回带而非永久拒绝）。实际召回增量在 audit 中不可见（预算耗尽后无信号行），必须引擎 A/B 实测。

#### 机制 / 可行性 / 两层同文 / 版本 / preFilter

- ① point-type-router.js 的 high_hold_retail.condition 末尾追加 `AND chg60Pct >= 0 AND chg60Pct <= 15`；② scripts/deploy-trading-strategy.cjs 主包 P27 买腿 condition 同步同文追加（两层同文），bump 主包 v176→v177；③ high_hold_retail.policy.factorCheckArmActivate 移除 high_hold_60s_band（16→15 臂）；④ 臂代码可留档休眠（沿用 T345 high_hold_machine_net_buy 退役做法，不删 GATE_ARM_CODES/类别镜像 → FP 可不变），若删除臂代码则 FP148→FP149；⑤ bump POINT_TYPE_VERSION PT289→PT290；⑥ 更新 _test_high_hold_retail / _test_high_hold_gate_arms / _test_point_type_router 等版本/判据/激活面单测。拦哪类票/放过哪类票：带外（60s 急涨或下跌）不触发（原门也拒，不新增带外买入）；带内（0~15% 缓慢抬升）照常触发并按剩余 15 臂过滤；变化在于带外信号不再消耗 P27 触发预算/冷却与 token 级发射帽，允许同票更晚回到带内时触发。
- 文件：src/market-analysis/point-type-router.js、scripts/deploy-trading-strategy.cjs、test/_test_high_hold_retail.cjs、test/_test_high_hold_gate_arms.cjs、test/_test_point_type_router.cjs、test/_test_reentry_leg.cjs、test/_test_backtest_trigger_factor_subset.cjs
- 两层同文：注册表 criterion ∧ 主包 P27 腿 condition 均追加 `AND chg60Pct >= 0 AND chg60Pct <= 15`；主包 `trading-standard-v1` v176→v177（deploy-trading-strategy.cjs --commit）；
- policy：high_hold_retail.policy.factorCheckArmActivate 移除 'high_hold_60s_band'（16→15 臂）；建议臂代码留档休眠（不改 arms 代码 → FP148 不变）；若物理删除臂代码则 FP148→FP149。
- 版本：pointType PT289→PT290；mainPack trading-standard-v1 v176→v177（P27 condition 同文后 deploy-trading-strategy.cjs --commit）；factorPrebuy FP148 不变（若臂代码留档休眠、仅 policy 列表+判据改动）；若物理删除臂代码则 FP148→FP149
- preFilter / age 并集：不变：现有唯一 age 子句为 tokenAgeSec >= 180；新增 chg60Pct 非 age 子句，红线 14 的 preFilter 区间并集不变。A/B 须核对两臂 preFilterSkipped 同值。
- 触发动力学：P27 signalGate: maxTriggers=3、triggerCooldownSec=30s；门拒/超时触发即消耗不返还。带外信号不再触发 → 不再消耗 P27 预算/冷却；全局 BuySignalThrottle（buySignalCooldownMs 3000、buySignalMaxPerToken 默认5/实验配置）在 admit 检查点记账，无论后续门拒是否通过都不退还；带外信号消失也释放 token 级冷却与发射帽。带内信号行为不变（仍可能被其它 15 臂拒）。
- 分类影响：high_hold_retail 是现行激活类型中排位最靠后（normal 之前）：带外帧不匹配 HHR 后落 normal（丢弃）；不会改投前面的 active 类型（若同帧匹配前面类型，之前也已按前面类型分类）——分类层对其他类型零 spillover。唯一跨类型通道=全局 BuySignalThrottle 是 token 级跨腿共享（admit 即记账，门拒不退）：带外 HHR 信号不再消耗该票的冷却（3000ms）与发射帽（buySignalMaxPerToken，实验配置为准；HHR 引用实验要求≥15），可能释放同票其它腿/后续带内 HHR 的发射机会——A/B 须逐票检查 spillover。
- 单测：_test_high_hold_retail.cjs：判据全文/边界 chg60=0/15 放行、-0.01/15.01 拒、null fail-closed、与 P27 同文断言；_test_high_hold_gate_arms.cjs：policy 激活清单移除 60s_band、其余 15 臂不变、门链顺序；_test_point_type_router / _test_gate_layer / _test_fp_arm_add_mix 版本与激活面；_test_reentry_leg D：preFilter age 并集不变；deploy-trading-strategy.cjs dry-run 校验 P27 同文

#### 风险 / flags / A/B 设计

- 触发动力学变化（非单调带写进触发层）：带外不再触发、等待回到带内，买点时机可能推迟或错过；必须引擎 A/B，不能按静态过滤等价看待。
- 召回增益大小未知：审计只能确认 668 个未成交票耗尽了 3 次触发（其中 143 个票 3 次信号全部被 60s_band 主拒），但预算耗尽后是否存在后续带内机会在 audit 中不可见；需 tick 回放/引擎 A/B。
- 整体带外信号池 ret300 均值 −4.23%、中位 −12.24%（w1 −4.93 / w2 −8.92 / w3 −5.78 / w4 −1.17），w0 为正（+3.18%，中位 −0.80%，胜率 48.62%）；若 A/B 出现净额/胜率下降（尤其远窗护栏），应回退到门臂方案。
- chg60Pct null 语义变化：当前门臂 fail-open（null 放过），写入判据/触发后比较为 false → fail-closed（不归 HHR）；本轮 2413 条 HHR 信号 0 个 null、62 执行回合 chg60∈[0.34,14.89]，静态无影响，但实盘数据缺失边缘会少信号。
- 信号行数量与漏斗可观测性变化：带外 1480 条信号不再落 HHR 信号行（也不再进入 gate-injury / 主拒因统计），HHR 信号量大减；跟踪指标改为成交回合与带内信号。
- 若与 P1~P3 新臂同批部署：注意版本协调（base-arms FP148→FP149 + PT bump + 主包 v177）与单变量 A/B 组设计。
- 全局 BuySignalThrottle 为 token 级跨腿共享：带外 HHR 信号不再占用 per-token 冷却/发射帽，可能顺带释放同票其它腿信号（跨类型 spillover）——A/B 须按非目标类型/逐票 spillover 归因检查。
- flags：user_proposed, trigger_dynamics_change, needs_engine_ab, recall_gain_unquantified, null_semantics_fail_closed, signal_row_volume_drop, gate_chain_primary_shift
- A/B 设计（单变量）：对照=当前基线 PT289/FP148/SPT7/v176；实验=在同一提交上：①注册表 HHR condition 追加 band；②主包 P27 condition 同文（v177）；③HHR policy 移除 60s_band（PT290）；④臂代码留档（FP148 不变）。五窗全量、同集合/同配置；必报：w0/w1 HHR 成交 n/胜率/ROI/交易数、逐窗、净额、top5/big/毕业误伤、非目标类型 spillover、preFilterSkipped 两臂同值、信号行数量与门拒漏斗变化（60s_band prim 应归零）、完整性三条全 0；若 w0/w1 交易数增加但 ROI/胜率/远窗护栏不达标 → 回退门臂方案。

---

## 4. 完整 improvementIdeas 概况与 upstream / 结构项

- 共 163 条：candidate 4 / backlog 26 / rejected 133；其中 source=factor_filter 155 条（覆盖全部 128 个 directionEligible 方向 + 27 个非 directionEligible 近期线索），其余为 upstream（用户 60s_band 提案/上轮候选复核）/ loss_anatomy（卖侧回吐复核）/ other（A2 跨流程提示）。

非因子/结构类 improvementIdeas：

| id | source | kind | 标题 | verdict | 理由摘要 |
|---|---|---|---|---|---|
| PF-hhr-129 | upstream | criterion_change | 【正式候选 P-20261221-0635-hhr-4（用户提案）】high_hold_60s_band 从门臂前移到 pointType 判据 + P27 触发腿（chg60Pct∈[0,15]） | **candidate** | 把「60 秒涨幅 ∈ [0,15]（缓慢抬升/横住）」从门层过滤前移为点位判据与买腿触发条件：不是直接放开（仍拒绝带外买点），而是让带外时刻根本不产生触发——省下 P27 signalGate 的 maxTriggers=3 触发预算与 triggerCooldownSec=30s 冷却，同时省下全局 BuySignalThrottle 的 per-token 冷却（3s）与发射次数帽（admit 无论门拒是否通过都记账）。同票后续回到带内时仍可触发（原方案可能已被带外信号耗尽 3 次预算/处于冷却而无法上车），理… |
| PF-hhr-130 | upstream | gate_arm | 【否决】直接删除 high_hold_60s_band 门臂（不写回判据/触发腿） | **rejected** | 整体/远窗被拦池负期望，且 sole 也负；直接删门不是用户提案的「前移判据」；w0 局部正均值由少数信号驱动（中位 −0.80%）。应保留 band 限制（前移到判据/触发腿，见 P-20261221-0635-hhr-4）。 |
| PF-hhr-131 | loss_anatomy | criterion_change | 【否决/勿重提】回退/放宽 P27 trigger 预算（maxTriggers 3→更高、triggerCooldownSec 30→更短）以提交易次数 | **rejected** | 违反 [[repeated-trigger-not-rollback]] 红线且 T2+ 质量明显低于 T1；不应回退触发配额。召回改善应优先走 P4 前移判据（只在带内消耗预算）。 |
| PF-hhr-132 | loss_anatomy | sell_leg_config | ⭐卖侧复核（backlog）：近期 8 个亏损回合中 5 个 oc.max600≥12% 却仍以负收益收盘（TSLA1000 +32.6%、羊 +37.1%、Hooke +32.6%、CLAUDE +15.6%、发财羊 +12.4%） | **backlog** | 审计缺少卖腿成交明细，无法区分真回吐 vs 正常止盈/锁利/硬出口；且不能用静态 max600 直接改卖腿（方法论：卖侧需卖后路径诊断 + 首次触发回放 + 引擎 A/B）。列 backlog，建议下一轮在 182 做 sell-arrival-timeline 复核。 |
| PF-hhr-133 | other | policy_change | 【跨流程提示，不在 A1 实施】high_hold_60s_band 被拦池 A2 误伤审计（long_gap/gap90/thin_turnover）由 A2 负责 | **rejected** | 跨 Track：A2 负责误伤/放宽；A1 不提出、不评估放宽候选，避免与 A2 候选撞车。 |
| PF-hhr-161 | upstream | gate_arm | 【上游复核】上一轮 P-20261221-0237-hhr-2（high_hold_block_liquidity_heavy ≥0.1988）本轮静态复核 | **backlog** | 上轮 approve_land 候选本轮静态退化：0.1988 近窗 DROP 含赢家且 ROI 正；0.1933 全窗 DROP 转正。列 backlog 待新窗口复核，不重提。 |
| PF-hhr-162 | upstream | gate_arm | 【上游复核】上一轮 P-20261221-0237-hhr-4（high_hold_never_shaken_out max10sDropPct<=9.15）本轮静态复核 | **backlog** | 全窗 DROP 净额几乎为 0、T2+ 为正且含赢家；仅 recent 2 票为负，不满足收紧门条件。留 backlog。 |
| PF-hhr-163 | upstream | gate_arm | 【上游复核】上一轮 P-20261221-0237-hhr-5（high_hold_bundle4_large_per_wallet ≥0.1238）本轮静态复核 | **backlog** | 本轮近窗 DROP 为正、全窗分离弱；不满足收紧条件。留 backlog。 |

## 5. notes / lessons

- 本轮为 Track A1（收紧）只读分析：未改任何代码/注册表/策略包/台账/DB，未做 git 写操作；所有重分析仅在本地 audit 小文件上完成（未触发 182 重查询）。
- 样本口径：audit-0635-w0..w4.jsonl.gz 中 type=high_hold_retail 行 2413 条（BUY 信号），exec=true 62 回合（每回合 cost=0.2B，1 票 1 回合，无重复 token 跨窗）；与 analysis.json baseline 62 回合 / 38 胜 / ROI 36.85% 逐位一致。
- 全阈值扫描来自 analysis.json（thresholdMode=full，316 扫描键 / 22904 masks / candidates 截断 top25 且需 drop≥6）；本文件的 factorReview/improvementIdeas 对全部 316 键 + 全部 128 个 directionEligible 方向逐条复算（含 nullStats/cliff/cliff 距赢家距离/recent w0-w1 拆分/top5/big 误伤/固定掩码置换）。
- 薄样本风险：HHR 仅 62 回合（recent 19），本轮候选 DROP 多为 4~8 回合；任何静态数字都是 in-sample 线索，不能当预期收益。
- 台账已否证项已逐条避开：max5sRisePct/maxBlockBuyBnb（T317 续四「别再提」）、actTotalBnb30s 低活跃（T317 续五）、famous 行为分组（样本内/前视，v18 纯观测）；上一轮已落定臂 sybilClusterHolderCircPct>=18.8 已在基线 FP148 中，前移/调线不重提。
- 非方向：A2（loop-pointtype-injury-analyst）负责误伤/放宽/拆门，本文件不重复其候选；如需放宽 high_hold_long_gap / thin_turnover / gap90 等，见 findings/gate-injury-high_hold_retail.json。
- 用户提案 high_hold_60s_band 前移已作为 P-20261221-0635-hhr-4（criterion_change）正式列候选，并在 improvementIdeas 同时保留「直接删门（否决）」对照，供 Lead/skeptic/用户裁定。
- 静态证据一律注明「仅线索，需引擎五窗 A/B」；候选 A/B 必须报告 w0/w1 n/交易次数/胜率/ROI、预计缩量/放量、远窗护栏、top5/big 误伤与完整性三条全 0。

- [lesson] 本轮 HHR 全部近期亏损（8 回合）集中在 fire 帧可事前计算的两类结构：同块多钱包买入占比极低（bundle2WalletBnbSharePct ≤23.8 命中 羊光大道/羊羊得亿/发财羊）与断流重启波累计卖出高（burstWaveSellBnb ≥3.02 命中 INUTILITY/羊），两臂 DROP 互斥、零近期赢家误伤，合计覆盖 5/8 近期亏损；但因 DROP n=4 属薄样本，须引擎 A/B 定论。
- [lesson] 阈值悬崖在这类 62 回合小样本里是首要陷阱：排序 top 的 trendSlope(距黑羊+331% 1.27%)、actAvgTradeBnb/actTradersPerBnb(距 CHAINWORKS+276% 1.0%)、tradesNetBuyRatioShortWin(距滚雪球+130% 0.48%)、maxBlockBuyCircPct(距 CHAINWORKS 2.4%)、tradedBlkChg20Pct 扫描最优 −6.98(距 BCASH+125.55% 3.1%)、tradedBlkCountSinceFirstBigBuy05≤41(距 ISO13133+371% 2.4%) 都贴着大赢家；落线必须退回天然空档并查两侧相邻值。
- [lesson] 非单调门臂前移进判据/触发腿的收益不在「过滤集合」而在「预算/节流」：high_hold_60s_band 带外被拦信号整体 ret300 −4.23% 说明不能删门；前移后带内买点集合不变但省下被带外信号消耗的 P27 maxTriggers=3/30s 冷却与 BuySignalThrottle 计数，是否真增召回必须看 A/B 中 w0/w1 成交数而不看静态 DROP。

## 6. 文件与复现

- JSON（完整 316 键 factorReview、44 排除键、163 improvementIdeas、4 candidates、unionProjection）：`strategy-loop-runs/loop-20261221-0635Z/findings/pointtype-high_hold_retail.json`
- MD（本文件）：`strategy-loop-runs/loop-20261221-0635Z/findings/pointtype-high_hold_retail.md`
- 静态证据仅线索；所有候选须 skeptic pre_ab + 全局五窗引擎 A/B；完整性三条全 0（[ERROR] / 落库失败 / 因子门异常）；回测结果主列近窗 w0/w1 胜率与 ROI、交易次数变化与 top5/big 误伤。