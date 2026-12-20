# 下一阶段交易策略（loop-20261220-1130Z · Lead，propose 待 Boss 批准）

> 基线 PT282/FP141/SPT6/v175：588 回合 / 40.14% / ROI 18.57% / +21.8395B；w0 98 / 30.61% / ROI 2.00%；recent 199 / 34.67% / ROI 8.09%。本文件仅为提议，未部署、未重启实盘。

## 逐 pointType 卡牌额度（沿用用户规则）

| pointType | 分配 | cardQuota | 总体 n / 胜率 / ROI / 净额 | recent n / 胜率 / ROI | w0 | 依据 |
|---|---|---:|---|---|---|---|
| mm_early_organic_momentum | 全额 | 1 | 117 / 45.30% / 23.60% / +5.5227B | 53 / 49.06% / +32.77% | 23 / 43.48% / +27.68% | 近窗/w0/总体均正，主力 |
| high_momentum_cool_turnover | 全额 | 1 | 33 / 51.52% / 30.63% / +2.0219B | 7 / 57.14% / +21.60% | 4 / 75.00% / +24.84% | 各窗均正；样本薄持续监测 |
| mm_early_confirm | 半额 | 0.5 | 157 / 32.48% / 16.78% / +5.2701B | 51 / 23.53% / -4.96% | 29 / 20.69% / -9.34% | 前期好、近窗差；保护臂保留 |
| high_hold_retail | 半额 | 0.5 | 141 / 46.10% / 15.73% / +4.4364B | 39 / 38.46% / -1.40% | 17 / 35.29% / -3.79% | 前期好、近窗差；本轮 P1/P2 A/B 后重评 |
| market_maker_regular_pit | 半额 | 0.5 | 107 / 31.78% / 9.85% / +2.1068B | 39 / 25.64% / +1.44% | 19 / 26.32% / -3.76% | 前期正、近窗弱/总体<15%；P3~P5 A/B |
| market_maker_late_pit | 半额 | 0.5 | 26 / 50.00% / 38.72% / +2.0132B | 7 / 14.29% / -5.00% | 4 / 0% / -23.51% | 前期强、近期薄且差 |
| market_maker_rhythm_pit | 不激活 | — | 7 / 42.86% / 33.46% / +0.4684B | 3 / 33.33% / +2.94% | 2 / 0% / -19.52% | 样本薄、方向反复 |
| normal | 兜底 | — | — | — | — | 分类兜底 |

```json
{"active":{"normal":true,"high_hold_retail":true,"mm_early_confirm":true,"market_maker_late_pit":true,"market_maker_rhythm_pit":false,"market_maker_regular_pit":true,"mm_early_organic_momentum":true,"high_momentum_cool_turnover":true},"cardQuota":{"mm_early_organic_momentum":1,"high_momentum_cool_turnover":1,"mm_early_confirm":0.5,"high_hold_retail":0.5,"market_maker_regular_pit":0.5,"market_maker_late_pit":0.5}}
```

## 线性投影（仅方向；引擎 A/B 前不可视为预期收益）

| 口径 | 基线 PT282 | +cardQuota 投影 | 变化 |
|---|---|---|---|
| w0 | 98 / 30.61% / ROI 2.00% / +0.3919B | 96 / 31.25% / 7.89% / +0.9709B | +5.89pt（仍 <10% 目标） |
| recent w0+w1 | 199 / 34.67% / 8.09% / +3.2206B | 196 / 34.69% / 13.63% / +3.4894B | +5.54pt |
| overall | 588 / 40.14% / 18.57% / +21.8395B | 581 / 40.10% / 19.78% / +14.4578B | ROI +1.21pt，成本 −38% |

## 下一步
1. 若 Boss 批准：对 P-20261220-1/2/3/4/6 依次实现并做单变量五窗 A/B（每次只测一个变量；P5 先修证据门）。
2. w0 继续攻坚：买侧弱类型门控 A/B + 卖侧 profitLock/右尾截断专项（本轮卖侧证据显示 holdToEnd 为负，不盲目放宽 profitLock）。
3. 同步修复 analyze-sell.cjs 4 处缺陷需 Boss 裁定。

## 本轮 A/B 落地状态（2026-12-20 T432，覆盖基线 PT282 → 代码 PT283）
- 已落定（代码/注册表合并 main，实盘未重启）：P1 `high_hold_sell_tick_heavy`（HHR，A/B +1.27pt/5/5窗）、P3 `mm_reg_blk_net_buy_weak`（regular，+1.93pt/5/5窗）、P4 `mm_reg_act15s_overheated`（regular，+2.47pt/5/5窗；误伤 筷子 ROI119% 非毕业）。
- 待 Boss 裁定：P2 `high_hold_act90_heavy`（+1.11pt，但误伤毕业 QI）；实盘重启与上线哪些臂；金狗 G-P-1/2/3 下一轮 A/B；P5 reject。
- 组合 P1+P3+P4 未做叠加 A/B；上述 cardQuota 投影仍以 PT282 基线为参照，实盘上线前建议由 Boss 决定是否按 PT283 做一次组合验证。
