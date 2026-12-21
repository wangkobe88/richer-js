# 下一阶段策略 · loop-20261221-0237Z

## 当前状态（2026-12-21 05:03Z）

- 落定代码：main `393c9bff`，PT289 / FP148 / SPT6 / 主包 trading-standard-v1 v175（主包零改动）。
- 已经落定臂：
  - `mm_early_confirm.policy` 末位 + `mm_early_block_liq_uniform`（`blockLiquidityCv <= 0.423`）
  - `high_hold_retail.policy` 末位 + `high_hold_sybil_cluster_overhang`（`sybilClusterHolderCircPct >= 18.8`）
  - 共享臂 `mm_giant_buy_block` 阈值 3→3.2（仅放行 3.0~3.2B 边界巨块）
- 实盘：`76853db3-6310-4a4c-bc8f-f33297fa1519` running（同钱包 `0xc3c9a4f7...2cf20` / executor `98ed90fd-2f61-45ab-a4dd-a3793d3d694f`，8 类激活，0.001×4，GMGN 买前 off，live 持仓恢复 0，ERROR=0）；旧 `4017ffae` 已优雅停止（stopped 留行不删）。

## 五窗 A/B 结果（近窗主判据）

- 基线与共享对照 ctl：349 回合 / 49.57% / ROI 28.80% / +20.1035B；w0 ROI 6.66%，w1 23.76%。
- **G1 combo（已落定）**：332 回合 / 50.30% / ROI 30.46%（+1.66pt，5/5 窗，recent +3.09pt 2/2）；**w0 10.70%**（+4.04pt，达 10% KPI），w1 25.73%；early ROI 31.33→34.63%，HHR 30.29→35.33%，零 spillover；top5/big 0。
- **G3 single（已落定）**：352 回合 / 49.72% / ROI 29.39%（+0.59pt，+0.5850B，放量 +0.86%）；**w0 10.19%**（+3.53pt，达 10% KPI），w1 25.03%；w2~w4 逐位一致；释出 HMC +2/+0.6556B、organic +1/−0.0706B；top5/big 0。
- **G2 combo（未落定）**：333 回合 / 50.15% / ROI 30.14%（+1.34pt，5/5 窗，recent +2.68pt 2/2），w0 8.97%；其中 hhr-2 本臂干净（HHR ROI +3.95pt / 净 +0.0895B / 零 spillover），early-4 目标净 −0.0378B + spillover −0.0819B（合计 −0.1197B），post_ab 标 `requires_user_tradeoff_decision`。

## 下一步（按优先级）

1. **新基线复核**：以 main `393c9bff`（PT289/FP148）重跑五窗基线，验证 G1+G3 合并后的联合增量（两个臂作用面近似不相交，但未联合 A/B）。
2. **hhr-2 独立单臂复验**：把 `high_hold_block_liquidity_heavy` 从 G2 拆出，只激活该臂与共享 ctl 跑五窗 A/B；若独立增量达标则落定（预计 HHR 收益再提升近窗）。
3. **early-4 交 Boss 取舍**：近窗 ROI 正向（early recent 3.54→8.40%）但净额绝对 −0.1197B（含 spillover）且 w0 8.97%<10%；若追求近窗交易机会与 ROI，可取舍；若严格净额优先则不落。
4. **下一轮 Track A（可选，若继续追 w0 理想 20%）**：重点类型 `mm_early_confirm`（G1 后 recent ROI 8.39%，仍 <15）、`high_hold_retail`（G1 后 recent 14.30%，接近 15），并回看上一轮 backlog 与本轮 backlog（A1-early-2/3/5、A2-0237-1/3、hhr-3/4/5、A2-HHR-0237-1/2）；按新方法论同时做 A1 收紧与 A2 误伤放宽（关注近窗交易次数/释放量）。
5. **KPI**：w0 ROI 已达 ≥10% 达标（G1 10.70% / G3 10.19%），距理想 20% 仍有空间；下一步以新基线 w0 为准继续观察。
