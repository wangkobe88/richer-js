# 下一阶段交易策略（loop-20261220-1035Z · Lead 更新，待 Boss 批准）

> 基线：若 P-20261220-3 落定（PT282/FP141/v175），五窗实测 = 588 回合 / 40.14% / ROI 18.57% / +21.8395B；w0 98 / 30.61% / ROI 2.00%；w1 101 / 38.61% / ROI 14.00%；recent 199 / 34.67% / ROI 8.09%。
> 引擎已支持 `config.pointTypes.cardQuota = {类型id: 比例(0,1]}`（实盘/虚拟/回测同口径；卡账本张数不随额度缩放）；规则沿用用户裁定：全窗都差→不激活；只有前期好/近窗差→半额 0.5；近窗好→全额 1。**本文件是提议，未部署、未重启实盘。**

## 逐 pointType 额度（基于 PT282 实测）

| pointType | 分配 | cardQuota | 总体 n / 胜率 / ROI / 净额 | recent w0+w1 | w0 | 依据 |
|---|---|---:|---|---|---|---|
| `mm_early_organic_momentum` | 全额 | 1 | 117 / 45.30% / 23.60% / +5.5227B | 53 / 32.77% | 23 / 43.48% / 27.68% | 移除误继承臂后近窗/w0/总体均正且增强，主力 |
| `high_momentum_cool_turnover` | 全额 | 1 | 33 / 51.52% / 30.63% / +2.0219B | 7 / 21.60% | 4 / 75.00% / 24.84% | 近窗与 w0 均正；样本薄持续监测 |
| `mm_early_confirm` | 半额 | 0.5 | 157 / 32.48% / 16.78% / +5.2701B | 51 / −4.96% | 29 / −9.34% | 前期好、近窗差；保护臂保留 |
| `high_hold_retail` | 半额 | 0.5 | 141 / 46.10% / 15.73% / +4.4364B | 39 / −1.40% | 17 / −3.79% | 前期好、近窗差 |
| `market_maker_regular_pit` | 半额 | 0.5 | 107 / 31.78% / 9.85% / +2.1068B | 39 / +1.44% | 19 / −3.76% | 前期好、近窗弱/总体 <15% |
| `market_maker_late_pit` | 半额 | 0.5 | 26 / 50.00% / 38.72% / +2.0132B | 7 / −5.00% | 4 / 0.00% / −23.51% | 前期强、w0/recent 差 |
| `market_maker_rhythm_pit` | 不激活 | — | 7 / 42.86% / 33.46% / +0.4684B | 3 / +2.94% | 2 / 0.00% / −19.52% | 样本过薄、窗间方向反复；强势做市币缺省停用 |
| `normal` | 兜底激活（不交易） | — | — | — | — | 分类兜底恒保留 |

配置 JSON 与上一版相同（见 `strategy-loop-runs/loop-20261220-0709Z/next-strategy.md`）：

```json
{
  "active": {
    "downtrend_recovery_reentry": false, "stall_recovery_reentry": false, "famous_holder_cold_pit": false,
    "strongbacker_solo_dance": false, "suspected_weak_zhuang": false, "smart_money_trend_climb": false,
    "steady_trend_climb": false, "market_maker_rhythm_pit": false, "market_maker_low_pit": false,
    "mm_early_organic_momentum": true, "high_momentum_cool_turnover": true, "market_maker_regular_pit": true,
    "mm_early_confirm": true, "late_pit_shakeout_reclaim": false, "market_maker_late_pit": true,
    "unfired_low_activity": false, "high_hold_retail": true, "normal": true
  },
  "cardQuota": {
    "mm_early_organic_momentum": 1,
    "high_momentum_cool_turnover": 1,
    "mm_early_confirm": 0.5,
    "high_hold_retail": 0.5,
    "market_maker_regular_pit": 0.5,
    "market_maker_late_pit": 0.5
  }
}
```

## 线性投影（PT282 实测 × cardQuota；仅方向，正式生效前须五窗引擎 A/B）

| 口径 | PT282 现状 | +cardQuota 投影 | 变化 |
|---|---|---|---|
| **w0**（最优先） | 98 / 30.61% / ROI **2.00%** / +0.3919B / 成本 19.6 | 96 / 31.25% / **7.89%** / +0.9709B / 成本 12.3 | **+5.89pt**（仍未达 10% 目标，需继续迭代） |
| w1 | 101 / 38.61% / 14.00% / +2.8287B | 100 / 38.00% / **18.94%** / +2.5185B / 成本 13.3 | +4.94pt |
| **recent w0+w1** | 199 / 34.67% / **8.09%** / +3.2206B | 196 / 34.69% / **13.63%** / +3.4894B / 成本 25.6 | **+5.54pt** |
| **overall** | 588 / 40.14% / **18.57%** / +21.8395B / 成本 117.6 | 581 / 40.10% / **19.78%** / +14.4578B / 成本 73.1 | ROI +1.21pt；成本 −38% |

## 风险披露（P-20261220-3 落定后须记住）

- w0 新增 6 票仅 2 胜，新增票 ex-top1 −0.1755B、ex-top2 −0.2482B；w0 净增 +0.3406B 主要来自 SPACE SHEEP 与 Djungelskog 两只金狗。cardQuota 投影的 w0 7.89% 仍建立在该薄样本上，正式生效前必须五窗 A/B 验证并继续拓宽 w0 金狗召回。
- w3 微退 −0.81pt（−0.1316B）为已知残差；若 w0/w1 连续回落或 organic 新增票 ex-top2 转负，优先考虑给 organic 单独校准阈值而不是继续整臂移除。
- APARTMENT 买入正确但 8s 硬止损 −30.97%（静态 max600s +172.7%）：卖侧时机损失，另立提案走独立 A/B，不得据此再动买入门。

## 下阶段优先事项（Lead 建议）

1. **落定 P-20261220-3**（需 Boss 批准合并/部署；不自动重启实盘）。
2. **验证 cardQuota 策略**：用 `clone-experiment.cjs --point-types ... --point-type-quota ...` 在 182 新建五窗对照/处理跑批；投影达 w0 ~7.9%，仍低于 10% 目标。
3. **w0 再提升的主要抓手**：卖侧右尾截断（前轮定因：CHEPE/Fsoul 被 profitLockExit 在起涨前截断，卖后 225s/257s 才首达 +500%；金狗 25 只 bought_both 平均 ROI +57% vs 4 只低 ROI 金狗 +4.85%）→ 专项提案；以及继续按「实际释放/金狗形态」寻找其余保护臂过拦（本轮到 P-3 已把 6 只新可召回金狗转为可买，w0/w1 金狗 A 桶 25→31）。
4. **金狗形态结论沿用前轮**：能召回=首 60s 中位 135 笔/14.09B/71 钱包/+258%、见顶 ~491s、多段上涨 44%、flap 24/25；不能召回=HHR 保护臂 39、做市保护 28、早买保护 8（本 P-3 松绑其中的 organic 误继承臂）、形态 pullback_relaunch 46/instant_spike 12/fast_ladder 10/steady_climb 4/slow_heat 2/choppy_wave 1、D3 零信号 39。剩余不能召回者仍须按证据逐臂审查，不普遍松绑。
