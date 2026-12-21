# 实验 9dab9702 Case 分析 · 改进点台账

- 结论：实盘 5 笔全亏 −0.2744 BNB（ROI −27.44%）= fire 价策略路径 −0.1263 BNB（退潮 regime + 类型左尾，必须支付/不改门）+ 执行层拖累 −0.1481 BNB（54%，系统性可改进）。
- 唯一正式候选：**CASE-20261221-exec-gas-bid**（执行层 gas 竞价抬升，live-only，不可五窗回测 A/B；待 Boss/LAT 批准后小样本验证）。
- 不进策略门/因子/卖腿：weak_zhuang 4 次按设计、famous_hold 2 次（ViceCity spikeUpTrim 属 T269 已否证）、ViceCity 低价 P26 被保护臂正确拦、4 条止损/硬出口正常。
- backlog：回测税/滑点/夹击建模缺口；高税 newFactorSpec（`tokenRoundTripTaxPct`，成交池 1.9% 高税且含 2 大赢家，暂不创建）。

详见 `findings/case-analysis.md` 与 `findings/case-analysis.json`。
