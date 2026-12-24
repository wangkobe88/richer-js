# M1-T4：richer-fa 全量因子聚合器（按因子族切片）

- 里程碑：M1 纯计算内核（最大工程量）
- Crate：`richer-fa`
- 状态：切片盘点进行中（rm-js-archaeologist → `specs/richer-fa/factor-aggregator-plan.md`）
- 负责人：rm-js-archaeologist / rm-rust-dev / rm-qa

## Scope
- JS：`src/services/FourMemeFactorAggregator.js`（12349 行；`getFactorKeys()` 当前 490 键）。
- 必须覆盖 `pointtype-arm-matrix.json` 中全部因子键（含 inactive pointType/臂引用的键）；保留两阶段喂食、defer/乱序收敛、行环/holderTrend、launch floor、preFilter、trigger 子集构建（`buildTriggerFactorMap` neededKeys）与 `pruneInactiveArms` 运行时语义。
- 按 agent 切片计划拆成子任务卡（M1-T4a/T4b/...），每片 spec 含因子族键清单/方法范围/测试引用/对拍 fixture/风险。

## 切片备注（2026-12-24，QA T4b 预审 B2 同步；待 Lead 签字）
- `specs/richer-fa/M1-T4b-spec.md` 修订 r2 已按 `gates/qa-m1-spec-review-T4b.md` 闭合 6 blocking（B1–B6）；82 键清单/sha 不变。
- **写点归属统一**：`_relPriceTrend` push/prune、`_max5sRisePct`/`_max10sDropPct`、动量纯函数（`_chgOfWindow`/`_reboundFromWindowLow`/`_priceMaSlopeOf`/`_max5sRiseOfLast`/`_max10sDropOf`）、块收盘/涨跌链（`_curBlock*/_prevBlockClose/_maxBlock*/_blockRiseRing/_blockCloseRing`，L3029–3087）与 block gap 归 **T4b**；T4a 保留 `_tradedBlockPrices` 链（processTick 34.2 不动）与 `_pruneRecentTicks/_pruneActivityEvents` 本体；T4c 只读复用并只写回调族 34.2e；T4e 用独立 `_blkCur*` 不读不写 T4b 块链（**T4e spec 落盘时必须签收**）。
- 精确交错序（JS 实测 L2861–2902）：`_relPriceTrend.push` → `_updateDipState`(T4g) → `_tradedBlockPrices`(T4a) → `_max5sRisePct` → `_max10sDropPct` → `_pruneRelPriceTrend` → trend 回调(T4c)；块链在 L3029–3087。
- T4b 验收改动：`risePct5m/riseVel5m` 由最小 `_positions` 种子在 T4b 内闭环；`priceBackToAlmostLaunch` 分片（T4b 锚 API+helper 真值表 / T4h 集成 0/1）；harness 需 slice/expectIds 参数化 + `pruneRelPriceTrend` op + Rust `encode.rs` 新字段；默认空态 41 null+41 zero；6 个基线红测试只重放标注段（见 T4b spec §8.3）。

## 验收
- 每片：Rust 单测 + 与 JS 逐 tick 因子表对拍（非浮点逐位、浮点 ≤1e-9、null/缺失区分）；`pointtype-arm-matrix` 因子键 100% 覆盖矩阵打勾。
- 全片合并后：历史窗口逐 tick 因子快照对拍、性能 ≥2× 基准。
- QA PASS + Lead 签名（含 T4b B2 跨切片归属签字）。
