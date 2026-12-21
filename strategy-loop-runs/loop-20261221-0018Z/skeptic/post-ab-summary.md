# post_ab 终审汇总（loop-20261221-0018Z）

- 审查者：loop-onchain-skeptic
- 时间：2026-12-21T01:56:11Z
- 范围：5 个提案（G1 combo：P-20261221-early-1 / P-20261221-hhr-1 / P-20261221-reg-4；G2 单臂 P-20261221-early-2；G3 单臂 P-20261221-hhr-relax-1）
- 对照：共享 ctl @ `e31807e0`（base-arms，PT286/FP146，4 条新臂均未激活；与旧基线 PT286/FP144 逐位一致）：385 回合 / 47.53% / ROI 24.84% / +19.12324B / cost 77；w0 53/41.51%/2.46%，w1 66/46.97%/27.41%，w2 82/45.12%/17.51%，w3 112/55.36%/40.11%，w4 72/43.06%/23.53%；recent 119/44.54%/16.30%。
- 完整性：G1/G2/G3 `integrity` 四项全 0（errorCount/writeFailCount/gateExceptionCount/buySignalUnmatched=0）；top5Miss/bigWinnerMiss/graduationMiss=0（graduationMiss 为代理，各 post json 已标 flag）。

## 裁决表

| 提案 | 分组/提交 | 版本 | 近期 recent | overall | 目标类型归因 | 误伤/缩量/非目标 | 裁决 | 关键 flags |
|---|---|---|---|---|---|---|---|---|
| P-20261221-early-1 | G1 combo / `1ba5eb4f` | PT287/FP146 | combo +3.61pt（2/2，maxDrop 0）；目标 early ROI -0.12→3.54%（+3.66pt），w0/w1 双正 | 385→348 回，49.43%，ROI 28.86%（+4.02pt），+0.9642B，5/5 窗 | mm_early_confirm 104→90 回，42.31→45.56%，ROI 24.56→30.85%（+6.29pt，+0.4442B） | top5/big/毕业 0；缩量 9.61%；非目标仅 high_momentum +1 笔 -0.0459B | **approve_land** | thin_sample、recent_thin_sample、multiple_testing、threshold_cliff（56.8 vs 汤圆 56.59）、near_big_winner、null_failopen_recent_weak、spillover 未定位 |
| P-20261221-hhr-1 | G1 combo / `1ba5eb4f` | PT287/FP146 | combo +3.61pt（2/2）；目标 HHR ROI 6.10→9.28%（+3.18pt），胜率 53.85→56.52% | 同上 | high_hold_retail 82→70 回，56.10→60.00%，ROI 24.81→31.16%（+6.35pt，+0.2936B），目标 5/5 窗正 | top5/big/毕业 0；4 小赢家误伤 +0.054B；缩量 14.6% | **approve_land** | thin_sample、recent_thin_sample、multiple_testing、4 小赢家 +0.054B、轻度共线、活动环钱包段残差、spillover 未定位 |
| P-20261221-reg-4 | G1 combo / `1ba5eb4f` | PT287/FP146 | combo +3.61pt（2/2）；目标 reg ROI 8.45→22.14%（+13.69pt），净 +0.0628B（n 12→6） | 同上 | market_maker_regular_pit 30→18 回，40.00→44.44%，ROI 27.16→52.83%（+25.67pt，+0.2724B） | top5/big 0，我羊你啊等大赢家保留；目标缩量 40%/近期 50%；w0 -0.68pt(n=1)、w4 无命中 | **approve_land** | thin_sample、recent_thin_sample、volume_drop、threshold_cliff（<=14 vs <=15 我羊你啊）、near_big_winner、collinearity、w0 保留子集 -0.68pt、证据门文案口径、2 条件警示 |
| P-20261221-early-2 | G2 单臂 / `6674cb49` | PT287/FP146 | overall recent +0.61pt（1/2；w0 +0.86、w1 0）；目标 early ROI -0.12→1.42%（+1.54pt） | 385→374 回，47.86%，ROI 25.83%（ΔROI +0.99pt），+0.195B，3/5 窗改善（w1 0/w2 -0.12） | mm_early_confirm 104→93 回，42.31→43.01%，ROI 24.56→28.51%（+3.95pt，+0.195B） | top5/big/毕业 0；缩量 2.86%；其他 6 类型逐位一致；4 小赢家误伤 +0.157B | **approve_land（须 Boss 取舍，不可 auto-land）** | thin_sample、recent_thin_sample、multiple_testing、collinearity、tail_risk、below_autoDecision minDeltaRoiPt 0.99<1 / windowsImproved 3of5 / recentWindowsImproved 1of2、requires_user_tradeoff_decision |
| P-20261221-hhr-relax-1 | G3 单臂 / `d8c8e8fe` | FP147/PT286 | overall recent -0.46pt（1/2；w0 +2.24、w1 -2.53；maxDrop 2.53>1.5）；目标 HHR 近期 ROI 6.10→8.34%（+2.24pt）但放量稀释 | 385→427 回，47.78%，ROI 24.84→23.14%（ΔROI -1.70pt），+0.6379B，1/5 窗改善（w1 -2.53/w2 -0.02/w3 -2.90/w4 -3.27，maxDrop 3.27>3） | high_hold_retail 82→124 回，56.10→54.03%，ROI 24.81→18.98%（-5.83pt，+0.6379B）；新增 42 笔增量 ROI≈7.59% | top5/big/毕业 0；放量 +10.91%；非目标 6 类型逐位一致 | **reject** | recent_window_regression、multiple_testing、overall ROI -1.70pt、target ROI -5.83pt/胜率 -2.07pt、1/5 窗、近期 1/2/maxDrop 2.53、增量交易质量差、SOMA 单票依赖未验证、同臂前案 reject |

## 关键发现与提醒

1. **G1 combo（early-1 + hhr-1 + reg-4）**：三臂跨互斥 pointType，整体 5/5 窗 +4.02pt、recent 2/2 +3.61pt、top5/big/毕业 0、完整性全 0，**全部 autoDecision 门槛通过**。逐类型归因对账：`+0.444181 + 0.293592 + 0.272395 - 0.045921 = +0.964247B`，回合增量 `-14 -12 -12 +1 = -37`。非目标类型仅 `high_momentum_cool_turnover` 多 1 笔（w2，-0.045921B，单笔增量约 -22.96% ROI），属被拦同票跨类型再成交 spillover，文件级无法定位具体归属哪条臂；即便把全部机会成本计入任一目标臂，其净额仍为正（early +0.398B / hhr +0.248B / reg +0.226B），combo w2 仍 +0.65pt、5/5 窗不变——逐类型归因足以支持，**无需拆分复验**；建议台账注明并后续用信号 metadata 定位。
2. **P-20261221-early-2**：实现单变量干净、完整性全 0、整体与目标 ROI/净额/近期均正向且无右尾误伤，但 **ΔROI +0.99pt < minDeltaRoiPt=1、改善窗 3/5 <4（w1 持平 0、w2 -0.12）、近期改善 1/2 <2（w1 0）** 三项 autoDecision 硬门槛不达标，`decide.cjs` 应 reject。依 2026-12-20 审查哲学及 P-20261220-11 先例判 **approve_land + `requires_user_tradeoff_decision`**：仅表示数据可解释且方向正向，**不可自动落定**，须 Boss 显式取舍；若严格按门槛执行则作 `hold_for_user` / `land_rejected`。薄样本（DROP 11 / 近期 2 全在 w0）、4 张小赢家误伤 +0.157B、与共享臂 `mm_micro_bundle_streak>=3` 同键均作反证披露。
3. **P-20261221-hhr-relax-1**：实现虽干净单变量，但 A/B 在整体 ROI（-1.70pt）、近期（-0.46pt，1/2，w1 -2.53）、逐窗（1/5 改善，后段 w3/w4 深负）、目标类型 ROI（-5.83pt）/胜率（-2.07pt）全面反向；新增 42 笔增量 ROI 仅约 7.59%，净额 +0.6379B 纯靠放量稀释。同臂 `high_hold_peak_dry` 放宽前案（GD-P-1 8→4、G-P-20261220-4 8→5，不同子句）亦被引擎 A/B 否决；判 **reject** 关闭，建议 backlog 记录「high_hold_peak_dry 放宽方向已否决，无新机制证据不再重提」。
4. **落定/否决汇总**：
   - 建议落定：`P-20261221-early-1`、`P-20261221-hhr-1`、`P-20261221-reg-4`（G1 combo，`1ba5eb4f`，PT287/FP146；合并需带 base-arms `e31807e0` + G1 激活提交，或按主会话流程）。
   - 交 Boss 取舍（不可 auto-land）：`P-20261221-early-2`（G2，`6674cb49`，PT287/FP146）。
   - 否决：`P-20261221-hhr-relax-1`（G3，`d8c8e8fe`，FP147/PT286，不落定/不合 main）。
5. **阻塞**：无。

## 输出文件

- `skeptic/P-20261221-early-1-post.json`
- `skeptic/P-20261221-hhr-1-post.json`
- `skeptic/P-20261221-reg-4-post.json`
- `skeptic/P-20261221-early-2-post.json`
- `skeptic/P-20261221-hhr-relax-1-post.json`
- `skeptic/post-ab-summary.json`
- `skeptic/post-ab-summary.md`
