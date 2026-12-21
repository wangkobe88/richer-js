# 五窗基线回测（loop-20261221-1050Z）

## 运行信息

- 代码：`main` `9f180e38`（PT292 / FP150 / SPT8）
- 主包：`trading-standard-v1` v177（买 7/38 腿启用，专属腿停用 P22/P23/P32/P21）
- 配置：platform=both，8 类激活（`normal` / `high_hold_retail` / `mm_early_confirm` / `market_maker_late_pit` / `market_maker_rhythm_pit` / `market_maker_regular_pit` / `mm_early_organic_momentum` / `high_momentum_cool_turnover`），`perCardBNB=0.05`
- 运行环境：182 `/home/ubuntu/richer-js-loop-20261221-1050`；`MAX_CONCURRENT=2` 首轮，`MAX_CONCURRENT=1` 补跑
- 含新门 `mm_early_same_wallet_roundtrip`（早买 policy 显式激活）与 T440 卖侧重构（SPT8 / 主包 v177 拆腿）

## 窗口与实验

| 键 | 起止（UTC） | 实验 ID | 状态 |
|---|---|---|---|
| w0-ext | 2026-12-19T10:00:00Z ~ 2026-12-21T11:00:00Z | `ea58ab10-a463-415a-8a96-36417e6d49ce` | completed |
| w1 | 2026-12-17T10:00:00Z ~ 2026-12-19T10:00:00Z | `e911e2fd-767d-4788-83a0-d08d013a901b` | completed |
| w2 | 2026-12-15T10:00:00Z ~ 2026-12-17T10:00:00Z | `5b6ebc06-8776-4caa-82df-84b2aef24cae` | completed（首次 statement timeout，串行重跑成功） |
| w3 | 2026-12-13T10:00:00Z ~ 2026-12-15T10:00:00Z | `570d4173-72c9-45ed-81c7-16c56f1f8882` | completed |
| w4 | 2026-12-11T10:00:00Z ~ 2026-12-13T10:00:00Z | `c8f575af-e58c-406d-b06d-4b7d2ae39875` | completed |

原 w0 `695ed6ee-eb04-4a35-b82b-721fd1cbd501`（终点 10:00Z，36 回合 / 44.4% / +1.2895 BNB / ROI 17.91%）保留不删。按 Boss 要求新建 w0-ext 将终点延至 `2026-12-21T11:00:00Z`（49h），新增 PQC 与 HUNLI 两个代币的回合。

## 完整性

五窗均：RC=0、`ERROR=0 WRITE_FAIL=0 GATE_EXC=0`、含「收益统计已写入」、引擎横幅含 `PT292` / `v177` / `SPT8`；funnel `unmatchedBuyTrades=0`、`unmatchedRounds=0`、`mismatchTokens=0`、`officialErrors=0`。

## 五窗汇总（w0-ext + w1~w4）

总体：**319 回合 / 161 胜 / 胜率 50.47% / 净额 +21.5079 BNB / 成本 63.8 BNB / ROI 33.71%**

| 窗口 | 回合 | 胜率 | 净额 BNB | 成本 BNB | ROI |
|---|---:|---:|---:|---:|---:|
| w0-ext | 38 | 42.11% | +1.2179 | 7.6 | 16.02% |
| w1 | 56 | 44.64% | +2.7199 | 11.2 | 24.28% |
| w2 | 71 | 49.30% | +3.2250 | 14.2 | 22.71% |
| w3 | 81 | 58.02% | +8.6958 | 16.2 | 53.68% |
| w4 | 73 | 52.05% | +5.6494 | 14.6 | 38.69% |

分类型（全窗）：`mm_early_confirm` 66 回合 / ROI 50.45%；`mm_early_organic_momentum` 120 / 18.24%；`high_hold_retail` 58 / 36.93%；`market_maker_late_pit` 13 / 80.16%；`market_maker_regular_pit` 20 / 47.68%；`high_momentum_cool_turnover` 35 / 24.77%；`market_maker_rhythm_pit` 7 / 33.00%。

## 实盘 PQC 成交复现核对

实盘 `f40f5608` 的 2 笔 PQC 成交已在 w0-ext 复现：

- 买入：实盘 `10:24:47.033Z`（执行 `10:24:47.958Z`）0.2 BNB；回测信号 `10:24:46.750Z`，pointType `high_momentum_cool_turnover`；两者同样先有一条 `market_maker_regular_pit` 失败买入信号。
- 卖出：实盘 `10:27:29.663Z`（执行 `10:27:30.816Z`）到账 0.144760 BNB；回测信号 `10:27:29.000Z`，回测卖出 0.155136 BNB；两者此前同样各有一条被拦截卖信号。
- 差异：回测按 tick 价计算（PQC 为 flap，回测 token 数量与实盘不同源量纲，但 BNB 投入/收益方向一致），实盘实际成交存在滑点/费用差异（实盘约 −27.6%，回测约 −22.4%）。
- w0-ext 额外出现的 HUNLI 回合（10:50Z 买入）实盘 `f40f5608` 当时暂无对应信号/成交。

## 产物

- `plan.json`、`state.json`、`analysis.json`（13MB，含全因子扫描线索）
