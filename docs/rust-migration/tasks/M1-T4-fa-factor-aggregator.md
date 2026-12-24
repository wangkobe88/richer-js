# M1-T4：richer-fa 全量因子聚合器（按因子族切片）

- 里程碑：M1 纯计算内核（最大工程量）
- Crate：`richer-fa`
- 状态：切片盘点进行中（rm-js-archaeologist → `specs/richer-fa/factor-aggregator-plan.md`）
- 负责人：rm-js-archaeologist / rm-rust-dev / rm-qa

## Scope
- JS：`src/services/FourMemeFactorAggregator.js`（12349 行；`getFactorKeys()` 当前 490 键）。
- 必须覆盖 `pointtype-arm-matrix.json` 中全部因子键（含 inactive pointType/臂引用的键）；保留两阶段喂食、defer/乱序收敛、行环/holderTrend、launch floor、preFilter、trigger 子集构建（`buildTriggerFactorMap` neededKeys）与 `pruneInactiveArms` 运行时语义。
- 按 agent 切片计划拆成子任务卡（M1-T4a/T4b/...），每片 spec 含因子族键清单/方法范围/测试引用/对拍 fixture/风险。

## 验收
- 每片：Rust 单测 + 与 JS 逐 tick 因子表对拍（非浮点逐位、浮点 ≤1e-9、null/缺失区分）；`pointtype-arm-matrix` 因子键 100% 覆盖矩阵打勾。
- 全片合并后：历史窗口逐 tick 因子快照对拍、性能 ≥2× 基准。
- QA PASS + Lead 签名。
