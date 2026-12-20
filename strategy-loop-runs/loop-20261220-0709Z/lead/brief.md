# Lead 阶段简报 — loop-20261220-0709Z

- 阶段：propose 试跑收尾完成；下一步进入下一轮迭代（w0 目标未达，瓶颈未到达）。
- w0：n=92 / 胜率 30.43% / ROI 0.28% / 净 +0.051304B → 距 >10% 目标 **9.72pt**，距理想 20% **19.72pt**。
- recent（w0+w1）：188 回合 / 32.98% / ROI 4.79% / +1.8025B；overall：570 / 39.65% / 17.41% / +19.8420B（w2~w4 16.18%~31.07% 支撑，不可掩盖 w0）。
- 类型健康（w0）：仅 mm_early_organic_momentum +27.43%(n17) 与 high_momentum_cool_turnover +24.84%(n4) 为正；mm_early_confirm -9.34%(n29)、high_hold_retail -3.79%(n17)、market_maker_regular_pit -3.76%(n19)、market_maker_late_pit -23.51%(n4)、market_maker_rhythm_pit -19.52%(n2) 为负。
- 本轮结论：GD-P-1/GD-P-2 双否（post_ab reject）；6 新形态不立项（逐形态证据见 review/shape-viability-evidence.md）；4 只放行金狗低 ROI 已定因（review/golden-dog-low-roi-rootcause.md）。
- 下一批派发（Lead nextDispatches）：high = loop-market-regime-analyst（w0 vs w1 regime 归因）、loop-sell-analyst（卖侧右尾/弱类型）、loop-pointtype-analyst（弱类型 w0 因子扫描/损失解剖）；normal = loop-golden-dog-analyst（补 entry-relative 字段）。
- 待 Boss 裁定：GD-P-1/GD-P-2 接受 reject 不落（推荐）/ 强制落定；下一轮优先级；strategy-loop-runs 是否进 git（已建首轮归档）。

## 下一阶段交易策略（待 Boss 批准，详见 next-strategy.md）
- 规则：全窗糟糕→不激活；前期好近窗差→半额(0.5)；近窗好→全额(1)。
- 全额：mm_early_organic_momentum（recent +24.47%/w0 +27.43%）、high_momentum_cool_turnover（+21.60%/+24.84%）。
- 半额：mm_early_confirm（recent −4.96%/w0 −9.34%）、high_hold_retail（−1.40%/−3.79%）、market_maker_regular_pit（+1.44%/−3.76%）、market_maker_late_pit（−5.00%/−23.51%）。
- 不激活：market_maker_rhythm_pit（n=7 薄样本+窗间反复+强势做市缺省停用）。
- 预期（T430 基线投影）：w0 ROI 0.28%→5.68%、recent 4.79%→8.85%、overall 17.41%→17.93%、成本 114→69.5（敞口 −39%）；w0 仍未达 10% 目标，需继续迭代。
