# 下一阶段策略 · loop-20261221-0635Z

## 当前状态（2026-12-21 08:20Z）

- 落定代码：main `9fd64f5e`（G1 combo 合并；含 base-arms `d80138de`），PT290 / FP149 / SPT7 / 主包 `trading-standard-v1` v176（主包零改动、未部署）。
- 新落定门臂：
  - `high_hold_retail.policy.factorCheckArmActivate` 末位 + `high_hold_burst_wave_sell_heavy`（`burstWaveSellBnb >= 3.02` 拒）
  - `mm_early_confirm.policy.factorCheckArmActivate` 末位 + `mm_early_age_since_first_big_buy_recent`（`tokenAgeSecSinceFirstBigBuy05 <= 3.8` 拒）
- A/B 结果（对照 base-arms = 新基线 88d1673b 逐位一致 336/50.3%/32.23%）：G1 327 回合 / 51.68% / ROI 33.59% / +21.9675B（ΔROI +1.36pt、Δ净 +0.3082B、量 −2.68%）；w0 34 回合 / 47.06% / **ROI 21.48%**（+3.00pt，达 20% 理想）；w1 持平 28.68%；4/5 窗 ROI 改善；零 spillover、top5/big/graduation 0。
- band 迁移：A/B 358 回合 / 48.88% / 29.76%（ROI −2.47pt、净 −0.3528B、0/5 窗改善；w0 37→41 但 ROI 18.48→15.66%）；post_ab reject → Boss 裁定不落定；G2 `9852aaad` + 独立包 `trading-bandmigrate-ab` v1 留档。
- 实盘：已于 2026-12-21 08:12Z 切换（Boss「切到实盘吧」）——旧 `76853db3` 优雅停止（stopped 留行，停前持仓 0）；新实盘 `9dab9702-4708-46ed-aeaa-7278d4a89369` 运行中（PID 834019；PT290/FP149/SPT7/v176；同钱包/executor 98ed90fd；8 类激活；perCardBNB=0.05；GMGN 买前 off；live 持仓恢复 0；ERROR=0）。

## 下一步（按优先级）

1. **实盘观察**：新实盘 `9dab9702-4708-46ed-aeaa-7278d4a89369` 已运行（PT290/FP149/SPT7/v176）；跟踪首个信号与交易日，核对 G1 两新臂真实拦截与运行 ERROR=0。
2. **修订 `P-20261221-0635-hhr-thin-rt-cross7`**：按 skeptic pre_ab requiredChanges 修正门控简单性字段、披露 PUNCH/羊皇帝负票、w0 增量 0、top2 稀释；或改提互斥 `avgTradeRatio 0.30→0.20` 候选，再走 pre_ab/A/B。
3. **下一轮 Track A**：继续压 w0/w1 弱类型（early recent 13.04%、HHR recent 14.23%），并响应 Boss「交易总次数」诉求：
   - A2 放宽 backlog：`early-postpeak-liq-58`（w0 +1 交易、类型 w0 ROI +1.95pt）、`early-holders_crowded 24→31`（近窗 +2 交易但 w0 ROI 风险）、`mm_early_high_ath` age≥6 豁免（w1 +1；薄）；
   - A1 收紧 backlog：`mm_early_low_router_flow`、`mm_early_real_buy_volume_thin`、`mm_early_slow_after_first_big_buy`、`high_hold_buy_block_solo`、`high_hold_20blk_bleed`（注意多为缩量方向，需与交易数目标权衡）；
   - 探索增加交易量的新候选（A2 全门放宽/拆门或新触发点），必须关注近窗释放量且避免 band 迁移式「增票负期望」。
4. **KPI**：w0 ROI 21.48%（≥20% 理想，新臂生效后），但 w1 零命中、总体交易 −2.68% 需持续观察；下一轮以近窗 ROI + 交易次数双目标做候选排序。
