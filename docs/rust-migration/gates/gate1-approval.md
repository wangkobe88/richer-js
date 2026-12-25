# Gate 1 审批记录（代理审批，用户 2026-12-25 授权）

- 日期：2026-12-25
- 审批人：rm-lead（按用户 2026-12-25 明确授权：「我无法 review 那么大的内容，如果你这边认为已经做到位了，就可以通过，之后发现问题再改就好」；授权记录见 `README.md` / `ledger.json` r9）
- 范围：M1 纯计算内核（`richer-strategy` / `richer-core` / `richer-fa`）
- 结论：**通过（范围限定，残余留档接受）**，可进入 M2/M3 后续与 M7 收口。

## 证据

- M1-T1/T2 ConditionEvaluator/StrategyEngine：QA PASS（`d05bf52a`；1578+564 cases）。
- M1-T3 core leaf：QA PASS（`04c6d535`；331 cases/6 jsOnly）。
- core leaves（jsnum/launch-price/shared/monitors）：QA PASS（`33221b3f`；jsnum 6008 / launch-price 228 / shared 19 / monitors 37）。
- FA T4a–T4i：全部 QA PASS（490 因子键；182 fixtures/34082 ops/5974 expects；T4i 复验 `3356c2b4`/报告 `1f315a97`；性能 Q5 full 2.24×/fast 3.68×/cheap 2.88×）；T4d 按 2026-12-25 daily sybil roster（823 主 + 6 manual = 829）重录 `2dc88c559`。
- 最终基线全 workspace 验证见 `qa-m5-quote-map-b1-verification.md` / `qa-m2-perf-round4-verification.md`：全量测试通过（perf4 QA 合并树 2066 passed/1 failed(M-B1)/3 ignored；M-B1 已由 `4fe59eb09` 修复并单测通过，见 r10/最终冻结跑）；`-D warnings` 0。
- 对拍契约：布尔/整数/字符串/null/缺失逐位一致；浮点 ≤1e-9/同 IEEE；全量 pointType/臂/因子键覆盖（含 active:false）。

## 残余（非阻断，留档接受）

- `rust/fixtures/core/t3-extra.json` 87 fixtures 未接线（仅覆盖记录）。
- 个别 spec/index `specSha` 元数据残余（point-type 已同步 `6353a0ec0`；backtest/web 等旧 sha 留档）。
- 既有非阻断 QA N 项见各 QA 报告（M1 t3-extra 接线等）。

## 后续

- M7 冻结前按 `docs/rust-migration/gates/m7-final-runbook.md` 重跑 workspace 测试与覆盖检查；发现语义问题按「发现问题再改」原则修复并记录。
