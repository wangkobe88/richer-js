# 下一阶段交易策略提议 — loop-20261220-0709Z（Lead）

> 依据：T430 五窗基线（PT281/FP141/v175；overall 570 回合 / 39.65% / ROI 17.41% / +19.8420B；w0 0.28%；recent 4.79%）+ 本轮 GD-P-1/GD-P-2 A/B 否决 + 金狗低 ROI 定因。
> 引擎已支持：`config.pointTypes.cardQuota = {类型 id: 比例}`（1=全额、0.5=半额；不激活用 `active:false`）；卡账本张数不随额度缩放，卖腿 cards 比例语义不变。以实盘/虚拟/回测同一口径生效。
> **以下为提议策略（待 Boss 批准；未部署/未重启实盘）**。投影=按各类型基线回合 PnL/成本×额度线性缩放（实际以五窗引擎 A/B 为准）。

## 规则（用户 2026-12-20 裁定）

- 某 pointType **全窗（4~5 窗）都很糟糕** → **不激活**（`active:false`）。
- **只有前期好、近窗（w0/w1）差** → **只跑一半交易额**（`cardQuota:0.5`）。
- **近窗好** → **跑全额**（`cardQuota:1`）。
- 说明：本轮 7 个活跃类型中没有严格「4~5 窗全负」的类型；`market_maker_rhythm_pit`（n=7，w0 −19.52%/w3 −24.01%、w1 +47.87% n1、w2 +136.70% n2、w4 无交易；recent 仅 +2.94% n3）按「样本过薄 + 窗间方向反复 + 强势做市币缺省停用」归为**不激活**。其余 6 类按规则分档。

## 逐 pointType 额度表

| pointType | 分配 | cardQuota | 总体 n / 胜率 / ROI / 净额 | recent (w0+w1) n / ROI | w0 n / 胜率 / ROI | 判定依据 |
|---|---|---:|---|---|---|---|
| `mm_early_organic_momentum` | **全额** | 1 | 99 / 43.43% / 17.80% / +3.5252B | 42 / **+24.47%** | 17 / 47.06% / **+27.43%** | 近窗与 w0 均正，五窗全正（w2 +7.45 / w3 +1.31 / w4 +31.46） |
| `high_momentum_cool_turnover` | **全额** | 1 | 33 / 51.52% / 30.63% / +2.0219B | 7 / **+21.60%** | 4 / 75.00% / **+24.84%** | 近窗与 w0 均正、五窗全正（w2 +22.31 / w3 +26.09 / w4 +59.03）；样本偏薄（n33/recent7），持续监测 |
| `mm_early_confirm` | **半额** | 0.5 | 157 / 32.48% / 16.78% / +5.2701B | 51 / **−4.96%** | 29 / 20.69% / **−9.34%** | 前期好（w2 +40.20 / w3 +14.29 / w4 +35.69）但近窗差且 w0 最大亏损 −0.5419B |
| `high_hold_retail` | **半额** | 0.5 | 141 / 46.10% / 15.73% / +4.4364B | 39 / **−1.40%** | 17 / 35.29% / **−3.79%** | 前期好（w2 +7.57 / w3 +19.99 / w4 +35.69）但近窗差 |
| `market_maker_regular_pit` | **半额** | 0.5 | 107 / 31.78% / 9.85% / +2.1068B | 39 / **+1.44%** | 19 / 26.32% / **−3.76%** | 前期好（w2 +16.08 / w3 +13.51 / w4 +13.60）但近窗弱（w0 负、recent 1.44%、overall <15%） |
| `market_maker_late_pit` | **半额** | 0.5 | 26 / 50.00% / 38.72% / +2.0132B | 7 / **−5.00%** | 4 / 0% / **−23.51%** | 前期强（w1 +19.66 / w2 +46.11 / w3 +81.80 / w4 +21.83）但 w0/recent 差 |
| `market_maker_rhythm_pit` | **不激活** | —（`active:false`） | 7 / 42.86% / 33.46% / +0.4684B | 3 / +2.94% | 2 / 0% / −19.52% | 样本过薄、窗间方向反复（w0 −19.52 / w1 +47.87 n1 / w2 +136.70 n2 / w3 −24.01 / w4 无）；强势做市币缺省停用 |
| `normal` | 兜底激活（不交易） | — | 0 / — / — / — | — | — | 分类兜底恒保留；normal 信号引擎丢弃不交易 |

其余注册表类型（如 `late_pit_shakeout_reclaim` 等）本轮无数据/非活跃：保持 `active:false`。

## 配置片段（实验层 `config.pointTypes`）

```json
{
  "active": {
    "downtrend_recovery_reentry": false,
    "stall_recovery_reentry": false,
    "famous_holder_cold_pit": false,
    "strongbacker_solo_dance": false,
    "suspected_weak_zhuang": false,
    "smart_money_trend_climb": false,
    "steady_trend_climb": false,
    "market_maker_rhythm_pit": false,
    "market_maker_low_pit": false,
    "mm_early_organic_momentum": true,
    "high_momentum_cool_turnover": true,
    "market_maker_regular_pit": true,
    "mm_early_confirm": true,
    "late_pit_shakeout_reclaim": false,
    "market_maker_late_pit": true,
    "unfired_low_activity": false,
    "high_hold_retail": true,
    "normal": true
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

克隆命令（示例，先 `--dry`；不自动启动/部署）：
```bash
node scripts/clone-experiment.cjs --src <基底expId> --name <新实验名> \
  --point-types 'normal,mm_early_organic_momentum,high_momentum_cool_turnover,mm_early_confirm,high_hold_retail,market_maker_regular_pit,market_maker_late_pit' \
  --point-type-quota '{"mm_early_organic_momentum":1,"high_momentum_cool_turnover":1,"mm_early_confirm":0.5,"high_hold_retail":0.5,"market_maker_regular_pit":0.5,"market_maker_late_pit":0.5}' --dry
```

## 按 T430 五窗基线线性投影（仅方向，未跑新 A/B）

| 口径 | 现状基线 | 下一阶段策略（投影） | 变化 |
|---|---|---|---|
| **w0**（最优先） | 92 回合 / 30.43% / ROI **0.28%** / +0.0513B / 成本 18.4 | 92 回合 / 30.43% / ROI **5.68%** / +0.6303B / 成本 11.1 | **ROI +5.40pt**（仍低于 10% 目标；需继续迭代） |
| **w1** | 96 / 35.42% / 9.12% / +1.7512B | 96 / 35.42% / **11.72%** / +1.4410B / 成本 12.3 | ROI +2.60pt |
| **recent w0+w1** | 188 / 32.98% / **4.79%** / +1.8025B | 188 / 32.98% / **8.85%** / +2.0713B / 成本 23.4 | **ROI +4.06pt** |
| **overall** | 570 / 39.65% / **17.41%** / +19.8420B / 成本 114.0 | 570 / 39.65% / **17.93%** / +12.4604B / 成本 69.5 | ROI +0.52pt；成本 −39%（风险敞口下降） |
| w2 / w3 / w4 | 22.27% / 17.44% / 32.61% | 18.84% / 17.02% / 33.89% | 旧窗作稳健性背景 |

**阅读**：
- 该额度策略的核心效果是**收缩近期负贡献类型的仓位、把资金权重集中到近窗正收益的 `mm_early_organic_momentum` / `high_momentum_cool_turnover`**：w0 从 0.28% 提升到 ~5.68%，recent 从 4.79% 提升到 ~8.85%，overall 17.41%→17.93%，总投入成本 114→69.5（仓位敞口 −39%）。
- **仍未达到 w0 >10% 目标**：下一步仍需 Lead 驱动卖侧（profitLock 右尾截断/弱类型）与弱类型买侧优化，不能把额度分配当作达标的终点。
- 投影为线性近似（同一批回合只缩放 PnL/成本，未考虑资金竞争/路径变化）；正式生效前应按红线在 182 同代码五窗引擎 A/B 验证（引擎已支持该配置）。
