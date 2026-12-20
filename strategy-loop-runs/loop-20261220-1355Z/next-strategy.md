# 下一阶段交易策略（loop-20261220-1355Z）

> 生成时间：2026-12-21T00:25:00Z；依据：本轮 PT284/FP142 五窗基线 + 5 个单变量 A/B（combo-cross-type 7c03fc60 / P-11 5aae38a7 / G-P-4 be64c458）。
> **前提假设**：Boss/main 采纳本轮落定建议，合并 combo-cross-type（**必须带 base-arms 793a4542 + combo 7c03fc60**，PT285/FP143/SPT6/主包 trading-standard-v1 v175）后进入下一阶段；若未落定则回到基线 PT284/FP142 数据（附对照列）。
> 卡牌额度机制：`config.pointTypes.cardQuota`（1=全额、0.5=半额；未列出的类型按 1；不激活用 `active:false` 且不要把 cardQuota 写 0）。

## 1. 逐 pointType 归类与依据（近期 w0/w1 优先）

| pointType | 策略判定 | cardQuota | 落定后（combo，PT285/FP143）全窗 n / 胜率 / ROI / 净额 | 落定后 recent(w0+w1) n / 胜率 / ROI | 基线（PT284/FP142）对照 | 依据 |
|---|---|---:|---|---|---|---|
| `normal` | 激活（兜底桶，无专属触发） | 1 | 0 回合（writeNormalSignals 缺省关） | — | 0 回合 | 系统口径须保持 active:true；无成交 |
| `high_hold_retail` | **全额** | **1** | 88 / 59.09% / 30.16% / +5.3074B | 25 / 56.00% / 7.40% | 102 / 52.94% / 24.72% / +5.0421B；recent 28/50%/4.74% | 近窗正（P-10 臂 +5.44pt，w0 +2.68 / w1 +2.95，5/5 窗正）；若 P-11 获 Boss 批准另 +0.70pt（recent +2.94pt，但 w4 −4.12pt 反证） |
| `mm_early_confirm` | **全额** | **1** | 107 / 43.93% / 30.68% / +6.5663B | 26 / 34.62% / 2.62% | 157 / 32.48% / 16.78% / +5.2701B；recent 51/23.53%/-4.96% | 近期由负转正（+7.58pt）、5/5 窗 ROI 改善（+13.90pt）；缩量 31.8% 已披露；**w0 类型 ROI 仍 −3.63% 须持续观察**；不计 3 笔跨类型溢出机会成本 −0.2125B（计入后净 +1.0837B） |
| `market_maker_late_pit` | **半额（保守）** | **0.5** | 14 / 78.57% / 78.20% / +2.1897B | 2 / 50.00% / 40.94% | 26 / 50.00% / 38.72% / +2.0132B；recent 7/14.29%/-5.00% | 方向明确正（+39.48pt，w0 4→0 笔），但 treatment recent 仅 2 回合（1 胜 1 负）/ 全窗 n=14 / 缩量 46.2% / T1 正收益被误伤（w2/w3 各 1 赢家）→ 按「样本薄保守原则」半额；样本累积且持续正后可升至 1 |
| `market_maker_regular_pit` | **全额** | **1** | 28 / 42.86% / 40.82% / +2.2861B（含 combo 非目标溢出 +2 笔） | 8 / 17.55% ROI | 26 / 46.15% / 46.48% / +2.4170B；recent 7/57.14%/24.47% | 近窗强正（w0 +1.50%、w1 +81.87%）；组合内 2 笔差异为 P-7 拦截后同票跨类型再成交（−0.1308B），非机制退化 |
| `high_momentum_cool_turnover` | **全额**（若启用） | **1** | 34 / 52.94% / 29.85% / +2.0297B（与对照逐位一致） | 7 / 57.14% / 21.60% | 同左（未受本轮改动影响） | 近窗正（w0 24.84%、w1 17.29%）；注意现 25f48868 实盘配置 6 类激活中此项为 false，是否启用由 Boss/main 决定 |
| `mm_early_organic_momentum` | **全额**（若启用） | **1** | 118 / 44.92% / 23.06% / +5.4410B（含 1 笔溢出 −0.0817B） | 54 / 31.41% | 117 / 45.30% / 23.60% / +5.5227B；recent 53/49.06%/32.77% | 近窗强正（w0 27.68%、w1 36.67%）；组合内 −0.54pt 全来自 P-7 拦截后同票 w1 改走 organic 的 1 笔亏损，底层机制未变；现 25f48868 此类型 false，是否启用由 Boss/main 决定 |
| `market_maker_rhythm_pit` | **半额（保守）** | **0.5** | 7 / 42.86% / 33.46% / +0.4684B（与对照逐位一致） | 3 / 33.33% / 2.94% | 同左（未受本轮改动影响） | w0 2 回合 ROI −19.52%、w1 1 回合 +47.87%：近窗方向混合且样本极薄 → 半额保守 |
| 其它注册表类型（`steady_trend_climb` / `market_maker_low_pit` / `unfired_low_activity` / `suspected_weak_zhuang` / `famous_holder_cold_pit` / `stall_recovery_reentry` / `strongbacker_solo_dance` / `downtrend_recovery_reentry` / `late_pit_shakeout_reclaim`） | **不激活** | — | 无成交 | — | 无成交 | 本轮及既有基线均无数据/已排除，保持 `active:false`（不要写 cardQuota=0） |

## 2. 配置片段（引擎已支持）

```json
{
  "pointTypes": {
    "active": {
      "normal": true,
      "high_hold_retail": true,
      "mm_early_confirm": true,
      "market_maker_late_pit": true,
      "market_maker_regular_pit": true,
      "market_maker_rhythm_pit": true,
      "high_momentum_cool_turnover": true,
      "mm_early_organic_momentum": true,
      "steady_trend_climb": false,
      "market_maker_low_pit": false,
      "unfired_low_activity": false,
      "suspected_weak_zhuang": false,
      "famous_holder_cold_pit": false,
      "stall_recovery_reentry": false,
      "strongbacker_solo_dance": false,
      "downtrend_recovery_reentry": false,
      "late_pit_shakeout_reclaim": false
    },
    "cardQuota": {
      "market_maker_late_pit": 0.5,
      "market_maker_rhythm_pit": 0.5,
      "high_hold_retail": 1,
      "mm_early_confirm": 1,
      "market_maker_regular_pit": 1,
      "high_momentum_cool_turnover": 1,
      "mm_early_organic_momentum": 1
    }
  }
}
```

> 现 25f48868 实盘 6 类激活口径（normal / high_hold_retail / mm_early_confirm / market_maker_late_pit / market_maker_rhythm_pit / market_maker_regular_pit）下，只需把 `mm_early_organic_momentum` 与 `high_momentum_cool_turnover` 保持 `false`（沿用现状）；两个被排除类型不含本轮新臂，不影响 combo 效果。

## 3. clone-experiment 参数（可直接用）

**A. 落定 combo 后、沿用现 25f48868 实盘 6 类激活+参数（无 quota；与现盘一致）**
```bash
node scripts/clone-experiment.cjs --src 25f48868-4d97-4275-8b93-d81ce7c4c352 \
  --name live-loop1355-combo --mode live --reuse-wallet 25f48868-4d97-4275-8b93-d81ce7c4c352 \
  --point-types normal,high_hold_retail,mm_early_confirm,market_maker_late_pit,market_maker_rhythm_pit,market_maker_regular_pit \
  --per-card-bnb 0.001 --gmgn-prebuy off --dry
```
（`--reuse-wallet` 复用现盘 executor 98ed90fd-2f61-45ab-a4dd-a3793d3d694f / 0xc3c9a4f7fe43115d282d086610e9f21f2ed2cf20；`perCardBNB=0.001` × `cards=4` = 0.004 BNB/买；platform=both；策略包 strategyId=479f3109… trading-standard-v1，PT285 代码下自动生效三 combo 新臂。）

**B. 叠加本策略建议的 cardQuota（可选，待 Boss 裁定）**
```bash
node scripts/clone-experiment.cjs --src 25f48868-4d97-4275-8b93-d81ce7c4c352 \
  --name live-loop1355-combo-q --mode live --reuse-wallet 25f48868-4d97-4275-8b93-d81ce7c4c352 \
  --point-types normal,high_hold_retail,mm_early_confirm,market_maker_late_pit,market_maker_rhythm_pit,market_maker_regular_pit \
  --point-type-quota '{"market_maker_late_pit":0.5,"market_maker_rhythm_pit":0.5}' \
  --per-card-bnb 0.001 --gmgn-prebuy off --dry
```

## 4. 预期组合效果（按本轮 combo A/B 逐类型数据做额度线性投影；实际以引擎/前向为准）

| 口径 | 落定 combo（quota 全 1，396 回合） | 叠加建议 cardQuota（late_pit/rhythm 半额） |
|---|---|---|
| **w0** | 60 回合 / 43.33% / **ROI 10.86%** / +1.3037B | 60 回合 / 43.33% / **ROI 11.38%** / +1.3427B（rhythm w0 亏损减半） |
| w1 | 65 / 50.77% / 25.84% / +3.3589B | 65 / 50.77% / 25.43% / +3.2291B |
| **recent(w0+w1)** | 125 / 47.20% / **18.65%** / +4.6625B | 125 / 47.20% / **18.66%** / +4.5718B |
| **overall** | 396 / 49.49% / **30.67%** / +24.2887B（成本 79.2） | 396 / 49.49% / **29.78%** / +22.9596B（成本 77.1） |
| 目标达成度 | **w0 10.86% ≥ 10% 目标**（理想 20% 尚差 9.14pt）；recent 18.65% > 15% | w0 11.38% ≥10%；recent 18.66% |

- P-11（HHR −12% 硬止损）若获 Boss 批准落定：在其独立 A/B 上 overall +0.15pt/+0.1427B、recent +0.53pt（HHR recent +2.94pt），**但 w4 −1.60pt（HHR −4.12pt）反证、幅度 < autoDecision minDeltaRoiPt=1**；与 P-10 组合增量未联合验证，建议先落 combo 后新基线复核或按 Boss 取舍决定。
- 已否证不可回退项：G-P-20261220-4（peak_dry 8→5）不落；high_hold_peak_dry 不再重提 8→4/8→5。
