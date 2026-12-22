# 常规分析 · Track B：金狗召回改进流程（v0.2.15，独立流程）

## 目标

金狗 = 事后 ATH ≥500% 的正样本。本 track 只服务两个目的：
1. **建立新 pointType**：从金狗前 60s/1m/5m 形态提炼可立项的新买点类型（D3/D4 零信号或 A/B 桶中的新形状）；
2. **拆掉/放宽已有 pointType 的门**：从 B 桶「有信号被门链拒」中量化现有门臂的误伤，形成拆门/放宽/豁免候选（与 Track A2 的全信号误伤审计互补：金狗是正样本入口，最终仍须全池验证）。

**核心纪律**：金狗只是发现入口，最终策略必须跑到全局数据上——任何 Track B 候选都必须进入以**全局数据胜率/收益率**为目标的改进环节（全信号池静态 + 证据/机制 → skeptic pre_ab → 全局五窗 A/B → post_ab → 落定）。不得只凭金狗子集放行、不得停在金狗报告。

## 负责角色与输入

- **Owner**：`loop-golden-dog-analyst`（金狗正样本视角；产出 findings/golden-dog.json + golden-dog-recall-proposals.json + review/golden-dog-recall-shapes.md）。
- 输入：最近窗口（缺省 w0/w1）金狗扫描产物（`golden-dog-miss --deep`）、全信号 audit（`audit/audit-*.jsonl(.gz)`）、`golden-block-scan.cjs`、`golden-shape-scan.cjs`、`analysis.json`、台账已否证清单。

## 流程步骤

1. **金狗扫描与分桶**：生产 `golden-dog.json`（A 已买 / B 门链拒 / C 过门未成交 / D3 零信号 / D4 重放未成交）；D4 只在当前有效激活类型内算漏买；排除 wash/high_mcap_wash/pump_dump。
2. **两类召回提案**（写入 `recallProposals[]`，并同步 `candidates[]` 供 Lead 统一建提案）：
   - **`category: 'new_point_type'`**：来自 D3/D4/新形态；必含 `designCard` 种子（买点前可算特征、前 60s 结构 + 1m/5m 趋势、参与者/对手盘、盈利来源、失效边界、代表票）；不满足五门槛的逐形态写清不立项证据（`review/shape-viability-evidence.md`）。
   - **`category: 'existing_gate_remove_or_relax'`**：来自 B 桶被拦金狗/误伤臂；逐臂给 `blockingArmAssessments[]`（keep/exempt_candidate/remove_candidate/needs_evidence）+ sole/primary/多臂拆分 + 全信号池静态（不只金狗：放行带整体/ex-top1/ex-top2、逐窗、top5/bigWinner、loser 反证）+ 具体放宽阈值/拆门/豁免分支建议（`direction: 'relax'|'remove_gate'|'exempt'`）。
3. **全局数据静态审查**：候选必须附全局全信号池证据（全部 pointType 的放行带期望，而非只看金狗）；金狗放行须报 `entryVsAthPct` / `mfePct` / `exitLeg` / `postExitToPeakSec` 与放行带整体 ROI。Lead 可派 `loop-pointtype-injury-analyst` 复核 gates 的全池误伤（复用 Track A2）。
4. **进入全局 A/B 改进环节**：Lead 合并 Track A/B 候选 → skeptic pre_ab → `ab-plan.cjs` 规划（跨互斥 pointType 同改法可合并 combo；同类型独立；共享对照 1 套）→ `loop-ab-executor` 实现单变量 + 单测 + 分支 → `loop-backtest-runner` 全局五窗 A/B → post_ab → 数据支持则落定（上线实盘由 Boss 决策）。
5. **新 pointType**：按 `loop-pointtype-designer` 产出设计卡与实现规格；注意新类型激活与否由注册表/实验配置控制，A/B 对照与处理同窗同配置；新类型默认 `active:false` 除非数据支持落定。
6. **收尾**：报告必须含①金狗分桶与逐只不能买原因；②误伤分析专节+修改提案+全信号池数据验证；③能召回 vs 不能召回金狗形态结论；④新形态不立项逐形态证据；⑤每个候选的全局 A/B 最终结论（未验证不得称有效）。

## 红线

- 只读分析；不改代码/包/注册表/台账/库；不执行 git 写（实现由 `loop-ab-executor` 在隔离提案分支完成）。
- 不因金狗正样本占比高就放宽门；放行带整体 ROAS/ex-top 检验、近期窗口、坏票反证必须齐全。
- 不把事后 ATH 当买入后可达收益；不用买后/卖后信息、市场截面观察键造条件；不重复已否证方向（若重提须新窗口/新机制证据）。
- 不得停在金狗报告/backlog：数据与机制可解释的候选必须进入 skeptic + 全局五窗 A/B 至最终结论。

## 6. 新 pointType 自立方法论（2026-12-22 用户交办）

- 完整方法论见 `docs/agent-playbooks/pointtype-landing-methodology.md`（`early_pullback_hold_refined` 从 VOYAGE 形态 → 建类型 → 多轮因子优化 → 五窗 A/B → 落定的完整样板）。
- 金狗分析 Agent 对 `new_point_type` 候选必须给足：机制与对手盘逻辑 → `designCard`（买点前可算判据、policy 原子臂、两层同文、配套卖腿、版本/测试清单）→ 全局全信号池静态（只定方向、含右尾/逐窗/近期）→ 预注册 hard（确定性 behaviorChange、sample、ROI/median/winRate/净额、ex-top5/top5share、止损占比、完整性/隔离）→ 风险披露 → 推动 pre_ab/实现/五窗 A/B/post_ab/落定全链路；数据不支持或 reject 则如实归档，不调线重跑。不得停在金狗报告或 backlog。
