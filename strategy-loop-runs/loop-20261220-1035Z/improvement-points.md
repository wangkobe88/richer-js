# 改进点闭环台账 — loop-20261220-1035Z

## P-20261220-3 · mm_early_organic_momentum 移除误继承的 mm_early_low_exact_sell

| 维度 | 结论 |
|---|---|
| **业务理解：是否应该落** | **应该。** `mm_early_low_exact_sell`（`exactRoundTripSellSharePct < 20`）是 T337 仅针对 `mm_early_confirm` 早买确认帧校准的保护臂；T429 新增 `mm_early_organic_momentum`（多渠道强动能早买）时整组复制早买保护臂造成误继承。organic 的早期回本卖单占比语义未校准，机械继承导致 w0/w1 系统性过拦（含多只金狗）。只移除 organic，`mm_early_confirm` / `high_momentum_cool_turnover` 保留，符合按类型校准。 |
| **数据是否支持** | **支持（静态为线索）。** T430 五窗 sole 拦截 on organic：34 信号/25 唯一 token，hyp300 +0.20、ex-top1 +0.18、ex-top2 +0.16、胜率 65%、中位 +68.6%、4/5 窗正；token 级 25 票均值 +82.5%、15/25 胜、ex-top2 +52.6%；同臂在 early_confirm 仍强保护（hyp −0.03、胜率 12%、中位 −39.6%）。 |
| **验证后结果** | **A/B 通过。** 同树新对照 5cf44538（PT281）vs 处理 5ff977ba（PT282）五窗：整体 570→588 回合、39.65%→40.14%、ROI 17.41→18.57（+1.16pt）、净额 +19.8420→+21.8395B（+1.9975B）；recent w0+w1 4.79%→8.09%（+3.30pt）、胜率 32.98→34.67%；w0 0.28%→2.00%（+1.72pt，+0.3406B）；w1 9.12%→14.00%（+4.88pt，+1.0775B）；w2 +1.17pt；w3 **−0.81pt**（−0.1316B，2 票 PQC/FA）；w4 +0.38pt。实际释放 18 新票（10 胜，均值 +52.15%，+1.8773B，ex-top2 仍 +31.16%/+0.9970B）+ 7 既有票提前入场（+0.1203B），0 lost tokens，其他类型逐位相同，top5/bigWinner miss 0。6/6 新金狗实际买入（5/6 胜，+1.2261B；APARTMENT −30.97% 快速止损）。 |
| **w0 集中度诚实披露** | w0 新增 6 票仅 2 胜；新增票 ex-top1 **−0.1755B**、ex-top2 **−0.2482B**；w0 净增 +0.3406B 主要来自 SPACE SHEEP(+0.4531B) 与 Djungelskog(+0.0727B) 两只金狗（另 7 只既有票中 w0 三只净 +0.0631B）。整体剔新增 top2 后 ROI 17.88% 仍高于对照 17.41%（+0.47pt）、剔 top3 17.69%（+0.28pt）；近期新票 ex-top2 9 票 +0.5128B/5 胜。不得仅引用五窗 ex-top2 +31.16% 掩盖 w0 单票依赖。 |
| **post_ab skeptic** | **approve_land**（附 6 条落定后条件：仅合代码/文档不自动部署实盘；披露 w0 集中度；APARTMENT 8s 止损 −30.97% 属卖侧另案；登记 w3 −0.81pt 残差；无效对照行 id 留档；另立提案补扫其余 8 条复制臂）。flags 含 thin_sample/tail_dependent/multiple_testing。 |
| **最终结论/状态** | 业务/数据/A/B 均支持落定，skeptic approve_land；用户 2026-12-20 批准落定：main merge `1250ae73`（分支 `5ff977ba`，PT282/FP141/v175）；主包 v175 无需部署；交易台账 T431 / 当前最优策略 / backlog 已更新；实盘更新见 T431。 |

## 本轮未立项/不松绑候选

| 候选 | 结论 |
|---|---|
| `high_hold_thin_roundtrip` / `thin_turnover` | 仅 w0 小正、样本薄、跨窗不稳，不立项 |
| `high_hold_peak_dry` 豁免 | GD-P-1 五窗 A/B 已否决（静态薄样本驱动） |
| `high_hold_60s_band` 松绑 | w0 全体 sole 指标约 0，无依据 |
| `mm_multi_wallet_bundle` w0 | T430 w0 sole 为负，不支持放宽 |
| `mm_early_low_exact_sell` on `high_momentum_cool_turnover` | ex-top2 −0.03、中位 −23.8%、胜率 33%，不稳健，保留 |
| `mm_early_low_exact_sell` on `mm_early_confirm` | T337 校准目标类型，sole 34 信号 hyp −0.03 / 胜率 12%，仍强保护，保留 |
