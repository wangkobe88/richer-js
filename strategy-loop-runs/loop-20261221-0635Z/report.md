# strategy-loop 报告 · loop-20261221-0635Z（Track A 已有 pointType 优化）

- **模式**：interactive；**范围**：Track A 已有 pointType 优化（A1 收紧 + A2 误伤/放宽/拆门）；**用户本轮重点**：改进 w0 收益率 与 交易总次数/交易量。
- **anchor**：`2026-12-21T06:00:00Z`；五窗 48h：w0 12-19 06:00~12-21 06:00 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13。
- **代码/版本**：基线 commit `88d1673b`，PT289 / FP148 / SPT7 / 主包 `trading-standard-v1` v176；182 工作树 `/home/ubuntu/richer-js-loop-0635`。
- **最终落定**：G1 combo（`high_hold_burst_wave_sell_heavy` + `mm_early_age_since_first_big_buy_recent`）→ main `9fd64f5e`，PT290 / FP149 / SPT7 / 主包 v176（零部署）；band 迁移提案 `land_rejected`（G2 分支 `9852aaad` + 独立包 `trading-bandmigrate-ab` v1 留档）。

## 1. 五窗基线（PT289/FP148/SPT7/v176）

| 窗口 | 回合 | 胜率 | ROI | 净额 BNB | 成本 BNB |
|---|---:|---:|---:|---:|---:|
| w0 | 37 | 43.24% | 18.48% | +1.3678 | 7.4 |
| w1 | 57 | 49.12% | 28.68% | +3.2699 | 11.4 |
| w2 | 82 | 47.56% | 18.03% | +2.9572 | 16.4 |
| w3 | 89 | 58.43% | 55.93% | +9.9547 | 17.8 |
| w4 | 71 | 47.89% | 28.94% | +4.1097 | 14.2 |
| **合计** | **336** | **50.30%** | **32.23%** | **+21.6593** | **67.2** |

- 完整性：五窗 RC=0、ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0；横幅 PT289/v176；funnel 全部 unmatchedBuyTrades=0 / unmatchedRounds=0 / officialErrors=0 / mismatchTokens=0。
- 弱类型（weakPointTypes，recent=w0+w1）：`mm_early_confirm` 18 回合 / 33.33% / ROI 11.15%（w0 11/27.27%/7.53%，w1 7/42.86%/16.83%）；`high_hold_retail` 19 回合 / 57.89% / ROI 11.38%（w0 10/50%/10.23%，w1 9/66.67%/12.66%）。
- 全信号审计：5694 BUY 信号（642/1129/1180/1662/1081），5358 被拦，336 成交，64 臂；`audit/audit-0635-w0..w4.jsonl.gz` 已回填 w/blockedGates/armHits/sigGate。

## 2. 健康检查与候选来源

- A1 `mm_early_confirm`：348 键全审（292 扫描 + 56 排除），improvementIdeas 320 条（candidate 4/backlog 17/rejected 297/needs_evidence 2），正式候选 4：`mm_early_age_since_first_big_buy_recent`、`mm_early_low_router_flow`、`mm_early_real_buy_volume_thin`、`mm_early_slow_after_first_big_buy`。
- A1 `high_hold_retail`：360 键全审（316 扫描 + 44 排除），improvementIdeas 163 条（candidate 4/backlog 26/rejected 133），正式候选 4：`high_hold_burst_wave_sell_heavy`、`high_hold_buy_block_solo`、`high_hold_20blk_bleed` 及用户 band 迁移提案。
- A2 `mm_early_confirm`：30 臂 + stuffing + 12 触发子句 + 48 因子子句全审，候选 3（`mm_early_post_peak_liq_high` 56.8→58.2、`mm_early_holders_crowded` 24→31、`mm_early_high_ath` 豁免 `tokenAgeSec>=6`）。
- A2 `high_hold_retail`：16 激活臂 + stuffing 全审，候选 3（band 迁移、`high_hold_thin_roundtrip` crossWalletExactSellCount 2→7、avgTradeRatio 0.30→0.20）。纯拆 `high_hold_60s_band` 被拒：出带 1480 信号/755 票；any ret300 均值 −4.23%，sole 45 信号/42 票 −4.84%/中位 −7.32%/hyp −0.435B。
- **用户提案**：`high_hold_60s_band` 从门臂迁入 HHR pointType criterion + 主包 P27 触发条件（两层同文；保留带过滤、带外帧不再消耗 P27 `maxTriggers=3`/30s 冷却）。Boss 先认可迁移动机，后基于 A/B 事实裁定不落定。

## 3. 提案与 pre_ab 裁决

| 提案 | 类型 | 目标 | 静态近窗要点 | pre_ab | 本轮处理 |
|---|---|---|---|---|---|
| P-20261221-0635-hhr-burst-wave-sell | gate_arm `high_hold_burst_wave_sell_heavy` (`burstWaveSellBnb>=3.02`) | high_hold_retail | DROP 4 全亏 −0.131B；w0 10→8 ROI 10.23→16.00%；recent 19→17 11.38→14.23% | approve_for_ab | **A/B 落定** |
| P-20261221-0635-early-first-big-buy-age | gate_arm `mm_early_age_since_first_big_buy_recent` (`tokenAgeSecSinceFirstBigBuy05<=3.8`) | mm_early_confirm | DROP 5 全亏 −0.177B；w0 11→10 ROI 7.53→10.38%；recent 18→17 11.15→13.04% | approve_for_ab | **A/B 落定** |
| P-20261221-0635-band-migrate | criterion_change band 迁移 | high_hold_retail | 出带 1480 零成交；带内 62 成交全在 [0.34,14.89]；潜在召回池 w0+w1 107 window-token | approve_for_ab | A/B → **land_rejected** |
| P-20261221-0635-hhr-thin-rt-cross7 | relax `crossWalletExactSellCount 2→7` | high_hold_retail | 释放 11 信号/9 票 mean +14.51%；但 w0 增量 token=0、含 T344 案源 PUNCH −39.29% | revise | 不进 A/B（backlog 修订后再提） |
| P-20261221-0635-early-postpeak-liq-58 | relax `postPeakLiqPct 56.8→58.2` | mm_early_confirm | w0 释放 1 条 +30.94%、类型 ROI +1.95pt；全窗 3 条 mean −22% | 未送审 | backlog |
| 其它 A1/A2 候选 | — | — | 见 findings | — | backlog / rejected |

## 4. 五窗 A/B 结果（完整性全 0；对照 ctl-arms 与基线逐位一致）

### 4.1 G1 combo（base-arms `d80138de` FP149/PT289 + 激活 `9fd64f5e` PT290/FP149/v176；对照 base-arms 五窗 = 336/50.3%/32.23%/+21.6593B）

| 口径 | 对照 | G1 | Δ |
|---|---:|---:|---:|
| 全窗 | 336 / 50.30% / 32.23% / +21.6593B | **327 / 51.68% / 33.59% / +21.9675B** | −9 回合 (−2.68%)；ΔROI **+1.36pt**；Δ净 **+0.3082B** |
| w0 | 37 / 43.24% / 18.48% / +1.3678B | **34 / 47.06% / 21.48% / +1.4610B** | ΔROI **+3.00pt**（达 20% 理想） |
| w1 | 57 / 49.12% / 28.68% / +3.2699B | 57 / 49.12% / 28.68% / +3.2699B | 0（两臂 w1 零命中） |
| w2 | 82 / 47.56% / 18.03% | 81 / 48.15% / 18.30% | +0.27pt |
| w3 | 89 / 58.43% / 55.93% | 85 / 61.18% / 59.64% | +3.71pt |
| w4 | 71 / 47.89% / 28.94% | 70 / 48.57% / 29.53% | +0.59pt |
| recent(w0+w1) | 94 / 46.81% / 24.67% / +4.6377B | 91 / 48.35% / 25.99% / +4.7309B | ΔROI **+1.32pt**；improved 1/2（w1 持平 0）；maxWindowDrop 0 |

- 分类型：`high_hold_retail` 62→58、ROI 36.85→**40.52%**（+3.67pt/+0.131B；w0 10→8 ROI 10.23→16.00%；recent 19→17 ROI 11.38→14.23%）；`mm_early_confirm` 84→79、ROI 35.05→**38.39%**（+3.34pt/+0.177B；w0 11→10 ROI 7.53→10.38%；recent 18→17 ROI 11.15→13.04%）。
- 其余 5 类型 token 集与数值逐位不变（零 spillover）；实际拦截恰为静态 9 回合（HHR 4：INUTILITY/羊/GDOG.BOT/心心家族；early 5：小胖/幸运小羊/零/ENERGY/フォクすけ），无同票回补；top5/big/graduation 误伤 0。
- `decide.cjs`：唯一失败项 `recent_windows_improved=1/2`（w1 零命中持平，非退化）；post_ab 两提案 `approve_land` + `requires_user_tradeoff_decision`。

### 4.2 band 迁移（G2 `9852aaad` PT290/FP148/SPT7/独立包 `trading-bandmigrate-ab` v1 对照本轮新基线 336/50.3%/32.23%）

| 口径 | 对照 | band 迁移 | Δ |
|---|---:|---:|---:|
| 全窗 | 336 / 50.30% / 32.23% / +21.6593B | 358 / 48.88% / 29.76% / +21.3066B | +22 回合 (+6.55%)；ΔROI **−2.47pt**；Δ净 **−0.3528B** |
| w0 | 37 / 43.24% / 18.48% | 41 / 39.02% / **15.66%** | ΔROI **−2.82pt**（交易 +4） |
| w1 | 57 / 49.12% / 28.68% | 61 / 47.54% / 26.50% | −2.18pt（交易 +4） |
| w2 | 82 / 47.56% / 18.03% | 84 / 47.62% / 17.39% | −0.64pt |
| w3 | 89 / 58.43% / 55.93% | 99 / 56.57% / 49.76% | −6.17pt（超远窗 6pt 护栏） |
| w4 | 71 / 47.89% / 28.94% | 73 / 46.58% / 27.51% | −1.43pt |
| recent(w0+w1) | 94 / 46.81% / 24.67% | 102 / 44.12% / 22.14% | −2.53pt；improved 0/2；maxWindowDrop 2.82pt |

- 仅 `high_hold_retail` 变化：62→84 回合（+22 全新 token，0 删除/0 同票多回合），ROI 36.85→25.10%（w0 10→14 回合 ROI 10.23→4.33%；recent 19→27 回合 ROI 11.38→5.77%）；22 新票净 −0.3378B（7 胜 15 亏）+ 7/62 原票时点偏移 −0.0150B；其余 6 类型逐位不变。
- `decide.cjs`：4 项以上硬规则 reject（recent ΔROI −2.53、recent improved 0/2、maxWindowDrop 2.82、recent ΔWinRate −2.69、far maxDrop 6.17）；post_ab `reject`（实现正确；附 Boss override 路径）。

## 5. 决策与落定

- **G1 combo 落定（Boss 2026-12-21）**：两个新门臂合并 main `9fd64f5e`；PT290 / FP149 / SPT7；主包 `trading-standard-v1` v176 不变、零部署；**实盘已切换**（2026-12-21 08:12Z，Boss「切到实盘吧」）：停前持仓 0 → 旧 `76853db3` 优雅停（stopped 留行）→ 182 主树 `d9309966` → 新实盘 `9dab9702-4708-46ed-aeaa-7278d4a89369`（PID 834019，PT290/FP149/SPT7/v176，8 类，perCardBNB=0.05，GMGN 买前 off，live 持仓恢复 0，ERROR=0；DB 唯一 running=新实盘）。
- **band 迁移不落定（Boss 2026-12-21 遵守 post_ab reject）**：提案 `land_rejected`；G2 分支 `9852aaad` 与独立处理包 `trading-bandmigrate-ab` v1 `c78cb62d-13df-48dc-ae05-8e9836ce2465` 留档；主树 main 不含 G2 改动、主包 v176 未动。
- 其它：`hhr-thin-rt-cross7` pre_ab revise（待修订：门控简单性字段、披露 PUNCH/羊皇帝负票与 w0 增量 0）；`early-postpeak-liq-58` 与 A1 其它候选留 backlog（见 `improvement-points.md`）。

## 6. 下一步

1. 安全重启/切换实盘以使 PT290/FP149 新臂生效（待 Boss 令；按 `docs/live-acceptance-runbook.md` 与 live-restore-alignment checklist，旧进程优雅停止、新进程启动核对版本与持仓）。
2. `hhr-thin-rt-cross7` 修订后再送 pre_ab；评估互斥 ratio 0.2 候选。
3. 下一轮 Track A：近期 KPI w0 已在新臂 A/B 达 21.48%（≥20% 理想），但 w1 两臂零命中、整体交易数 −2.68% 需跟踪；可继续围绕 `mm_early_confirm`（recent 13.04%）/`high_hold_retail`（recent 14.23%）与交易量提升方向探索（含 backlog 放宽/豁免与 A1-early-2/3/4、hhr-1/hhr-3）。
4. 若仍希望推进「减少门臂/提高真实召回」方向，band 迁移 A/B 已验证会引入负期望新票，不应直接落；可探索仅针对新票质量加条件或降低带外触发浪费的替代机制。
