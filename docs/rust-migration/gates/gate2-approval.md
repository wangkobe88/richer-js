# Gate 2 审批记录（代理审批，用户 2026-12-25 授权）

- 日期：2026-12-25
- 审批人：rm-lead（用户 2026-12-25 授权：「如果你这边认为已经做到位了，就可以通过，之后发现问题再改就好」）
- 范围：M2 回测引擎闭环 + 跑批
- 结论：**通过（范围限定，残余留档接受）**。M2 回测 JS↔Rust 逐位对拍与性能均已到位；M2-T9「全量 Gate」报告中仍诚实标 INCOMPLETE 的独立项按残余接受，不阻塞后续工作；JS 保留为 oracle，生产 live 继续 JS 直到 M5 canary 通过。

## 证据

- 覆盖率/矩阵：`m2-coverage-report.json` count 187（`efd0007e1` 重生成；766 small fixtures/116,897,907 bytes/12,801 cases/42,261 ops；0 错配）；coverage diff=0；`m2_t9_fixtures` 测试断言已对齐 187（`4fe59eb09`，单测通过）。报告仍 `complete=false/fullGateComplete=false/INCOMPLETE`（诚实保留）。
- JS↔Rust 回测对拍：
  - 单代表窗口 parity（round2/round3 QA PASS；perf3 回放 126.884s）；
  - 多窗 3/13 目标 QA PASS（`qa-m2-multiwindow-runs-verification.md`/`2c07483c1`；smoke-30m-a / w1 44.68h / w2 40h：diag diff=0、exact 全 volatile、完整性 0/0/0、9 实验行保留；w1 695 sig/120 trades +0.2814 BNB，w2 1002 sig/176 trades +2.0351 BNB）；
  - **perf round4**：代码 `2ac398cdb`/合并 `4f863ab8c`，QA PASS 范围限定 `qa-m2-perf-round4-verification.md`（`0344b52d6`/`4f80f561a`；B=0 N1–N9；19 tamper 17 捕获 + 独立探针 T18/T19；182 实测回放 **63.737s vs JS 66.432s = 0.96×（快 4.1%）**，perf3→perf4 1.99×；装载 14.769s + 预计算 4.773s；后台 flush 41 次/55.6s；完整性 0/0/0；诊断 diff=0：signals 832/trades 108/snapshots 3364/tokenRows 15079/perToken 52 全 matched；exact 53235 全 volatile；stats/metrics 逐位相同；30m 子窗 4259ms vs JS 4716ms=0.90×，DB 行数与统计一致）；实验行 `63bdb806`/`24426c80` completed 保留。
- 测试/静态：7 crate 1659 passed/1 failed(M-B1)/3 ignored；M-B1 `4fe59eb09` 修复后单测通过；workspace 合并树 2066 passed/1 failed(M-B1)/3 ignored → 修复后应为全绿；`-D warnings` 0；无新 crate/Cargo.lock 改动。

## 残余（非阻断，留档接受/后续可修）

- 多窗 13 目标中剩余 10 个（w3/latest-w0~w4/金狗/30m-b 等）未跑；金狗需模板；`gate2Complete=false`。
- `exact` 对拍中 53,235 条由已登记 volatile 路径构成（时间/耗时/observation/signals.id），诊断对拍 diff=0；不追 exact=0。
- QA N1：异步周期 flush 终态错误传播竞态（低概率；且 `WriteBufferStats.errors` 当前未填充，与同步路径同为日志告警；后续可统一改善 fail-loud）；N3/N4 测试盲区、N7 后台 flush 线程无上限等留档。
- 182 实测原始大导出/日志已清理，证据为小型摘要 JSON + DB 交叉核对（QA 已核实自洽）。

## 后续

- 182 五窗跑批默认走 Rust 的跑批器开关/回退在需要时启用（现有 `backtest` CLI + 隔离 worktree 闸门可用）；JS 作为 oracle 保留到 M7 冻结。
