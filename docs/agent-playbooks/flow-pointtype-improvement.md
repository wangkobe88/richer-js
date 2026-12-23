# 常规分析 · Track A：已有 pointType 改进流程（v0.2.15）

## 目标

把「已有 pointType 变强」拆成两个并行互补的子流程，最终都落到**全局五窗引擎 A/B + 落定**：

1. **子流程 A1 · 收紧（`loop-pointtype-analyst`）**：全因子过滤扫描 → 回答「收紧哪些因子/新增哪些条件/收紧阈值/收紧判据可以提升效果」。产出 `findings/pointtype-<type>.json`（factorCoverage/factorReview/improvementIdeas/candidates，方向 `tighten` / `add_gate_arm` / `criterion_tighten`）。
2. **子流程 A2 · 误伤/放宽/拆门（`loop-pointtype-injury-analyst`，v0.2.15 新增）**：用 `gate-injury-scan.cjs` 审每个已激活门臂与触发因子子句的误伤（被拦信号的反事实收益、sole/multi、逐窗、近窗优先），回答「放宽哪些因子阈值/拆掉哪些门/豁免哪些分支可以提升全局胜率与收益率」。产出 `findings/gate-injury.json` + `findings/pointtype-injury-<type>.json`（`gateInjuryReview[]` 逐门逐因子 verdict、`loosenCandidates`/`removalCandidates`/`improvementIdeas`/`candidates`，方向 `relax` / `remove_gate` / `exempt`）。

> **误伤分析的近窗与交易量原则（2026-12-21 用户补充）**：A2 误伤/放宽/拆门分析同样以近窗（w0 最高优先、w1 次之）为主判据，并同时关注近窗交易次数/释放交易量（近窗交易数太少=实盘盈利低）。候选必须报告近窗释放信号数/预计成交数增量、近窗 ROI/胜率与逐窗释放分布；**接受“近窗交易量更大、远窗略折损”的放宽**（近窗 ROI/胜率不恶化且远窗过“不要太差”护栏），不得只用全窗合计或远窗略弱否决；也不得用压近窗交易数换 ROI（标 `recent_trade_count_collapse`）。

> **门控误伤第一性检验（2026-12-23 Boss 补充，最高优先级）**：A2 对每个已激活门臂先问「假设这个门本来不存在，基于同一份证据现在是否愿意加它？」不愿/犹豫 → 必须给 `remove_gate`/`loosen_threshold`/`exempt_branch` 或登记待裁，不得直接 keep；`keep` 须写愿意重新加它的正面机制与数据理由。**大金狗单门阻挡 / 多金狗双门或多门阻挡**必须逐票逐对拆解审查（哪门冗余可拆、是否豁免/放宽、替代拦截臂与全池反证）；不得因另一门兜底全部 keep。误伤侧激进拆门 ↔ 收紧侧可保持积极尝试（仍须单因子单阈值原子化、可单独开关/拆除、预注册误伤护栏）。

## 触发与派发（Lead）

- 每轮常规迭代 / `--entry both|backtest` / 用户点名已有 pointType：
  - 对 `weakPointTypes`（以及有正收益改进候选/被点名的类型）**同时派发** `loop-pointtype-analyst`（A1）与 `loop-pointtype-injury-analyst`（A2），互不替代；
  - A1 的输入=`analysis.json`/全因子扫描；A2 的输入=`audit/audit-*.jsonl(.gz)` + 注册表已激活门臂/condition + 脚本 `gate-injury-scan.cjs`；
  - 两者均可读彼此产物但不得互相照抄；A2 不得只分析金狗（金狗是 Track B 的入口，这里的误伤审计基于**全信号审计池**）。
- 若某类型只有 A1 产出、无 A2 产出（或缺逐门误伤覆盖），Lead 退回补全后才进入提案合并。

## 候选合并与验证（全局数据）

1. A1 收紧候选与 A2 放宽/拆门候选统一登记为提案（`proposal-schema.md`），必填 `track: 'existing_pointtype_improvement'`、`subflow: 'tighten'|'injury_relax'`、`direction`；
2. Lead 去重/查台账已否证 → `loop-onchain-skeptic` pre_ab（薄样本等只 flag，不自动否决可解释方向）；
3. `ab-plan.cjs` 规划：跨互斥 pointType 且同改法类型可合并 combo（必须 perPointType 拆解+非目标类型对拍）；**同 pointType 的收紧与放宽/拆门绝不合并到同一臂**（会相互抵消且无法归因），各自独立处理臂；共享对照 1 套；每轮 3–5 个 A/B；
4. `loop-ab-executor` 单变量实现/单测/隔离分支 → `loop-backtest-runner` 全局五窗 A/B → `ab_done` → `loop-onchain-skeptic` post_ab → 数据支持则落定（最终上线实盘由 Boss 决策）；
5. 同一轮里若 A1 与 A2 都有候选且相互冲突（如 A1 要收紧同一门而 A2 要放宽），必须分别独立 A/B，在报告中并列结果由 post_ab/Boss 裁决，不得混合一个处理臂。

## 产出与最终结论

- `improvement-points.json/.md` 每条记录 `track/subflow/direction`、业务理解、数据支持、验证结果与最终结论；
- 未入选/否决/backlog 均留痕（`docs/strategy-loop-backlog.md`）；
- 报告必须给该 pointType 的「因子过滤策略备选表」+「误伤/放宽/拆门审计表」（含逐门/逐因子的 sole/multi、被拦数、ret300、放宽后全池反事实、裁决与理由）。

## 工具链快路径（2026-12-24 效率体系）

Agent 处理已有 pointType 迭代时，把重复劳动交给正式脚本，自己聚焦机制/裁定：
1. **实现期**：`sync-test-locks.cjs`（版本/门数/模板锁）+ `test-runner.cjs --changed`（并行受影响单测 + 基线失败吸收）。
2. **回测期**：`ab-cycle.cjs`（单命令 clone 6 窗 + 跑批 + 完整性 + summary + compare-ab + 锁防重复）；`--dry-run` 可先审计划。
3. **分析期**：A1 `analyze-windows.cjs all --recent-keys w0,wp`（约 21s/6 窗，含全因子 factorScan）；A2 `audit-windows.cjs` 并发批量审计（6 窗 20~35s）→ `gate-review.cjs`（全量覆盖矩阵 + 金狗单/双门）+ `gate-injury-scan.cjs`。
4. 上述工具均零 DB 单测覆盖：`test/_test_strategy_loop_tooling.cjs`、`_test_strategy_loop_gate_review.cjs`、`_test_strategy_loop_ab_cycle.cjs`。
