# Agent Playbooks（strategy-loop Agent Team 共享经验库）

本目录是 `strategy-loop` 多 Agent 团队（`plugins/strategy-loop/agents/loop-*.md`）的共享经验库。
每个角色一份手册，包含：职责边界、输入输出、检查清单、红线、**经验记录**。

## 经验如何累积

- 每轮结束，各 agent 在自己的 findings JSON 里写 `lessons`（0–3 条）；`loop-reporter` 汇总并按
  `- [YYYY-MM-DD] [<runId>] <一句话经验>` 格式追加到对应手册的「经验记录」区（去重、只追加）。
- 经验应是可复用的：形态先验、有效/失效模式、阈值空档经验、工具坑、统计/口径教训。
  单次实验的具体数字不入 playbook（以台账与 run 报告为准）。
- 稳定方法论结论由主会话同步到 `docs/链上量化交易方法论.md` 与对应台账（T/CD/BP/JG/LAT）。
- 已否证 / 别重提的方向以 `docs/交易策略改进与Case台账.md` 与 `docs/strategy-loop-backlog.md` 为准，
  手册只做索引提醒，不替代台账。

## 角色索引

| 角色 | 定义文件 | 手册 | 触发 |
|---|---|---|---|
| 回测执行 | `agents/loop-backtest-runner.md` | `loop-backtest-runner.md` | 每轮阶段 A/C |
| 金狗分析 | `agents/loop-golden-dog-analyst.md` | `loop-golden-dog-analyst.md` | 每轮（both/golden-dog） |
| 已有 pointType 分析 | `agents/loop-pointtype-analyst.md` | `loop-pointtype-analyst.md` | 每轮 / 弱类型 |
| 卖侧分析 | `agents/loop-sell-analyst.md` | `loop-sell-analyst.md` | 按需 |
| 新 pointType 设计 | `agents/loop-pointtype-designer.md` | `loop-pointtype-designer.md` | 条件触发 |
| 宏观市场归因 | `agents/loop-market-regime-analyst.md` | `loop-market-regime-analyst.md` | 条件触发 |
| 链上怀疑者 | `agents/loop-onchain-skeptic.md` | `loop-onchain-skeptic.md` | **强制闸门** |
| 汇报归档 | `agents/loop-reporter.md` | `loop-reporter.md` | 每轮收尾 |
| 实盘运维 | `agents/loop-live-ops.md` | `loop-live-ops.md` | 按需（只读/批准后执行） |

## 近期窗口优先纪律（2026-12-20 用户裁定）

- 策略目标是适应当前市场：**近期窗口 w0/w1 是主判据**，w2~w4 只作稳健性背景。
- 分析/候选：`staticEvidence` 必须列 `recent`（w0/w1 的 DROP/KEEP 与 baseline、ΔROI）与逐窗；近期弱的类型优先分析；旧窗好、近期差的候选标 `recent_window_regression` 不推荐。
- A/B：`ab.json` 的 `recent` 段（`recent.deltaRoiPt` / `improvedWindows` / `maxWindowRoiDropPt`）是主表头；近期窗口退化即使整体为正也应否决或仅交用户裁定；auto 模式近期改善不达标自动 `reject`。
- 汇报：先列 w0/w1，再列总体与旧窗；指出近期 regime 差异时先归因再下结论。
- 注意：近期窗口样本更小，需同时看回合数/缩量/薄样本标注；`recent` 弱不等于是策略缺陷，可能需宏观归因。

## 团队纪律（所有角色）

- 交接只走 `<RUN_DIR>` 文件（`logs/strategy-loop/<runId>/`），主会话是唯一用户闸门。
- 确定性闸门（完整性三条、版本断言、A/B 对比、`decide.cjs`）不下放给 agent。
- 任何 agent 都不得执行 git 写操作；实现/分支/合并/推送只由主会话执行。
- 分析方法论与口径以 `docs/链上量化交易方法论.md` 为准；已知红线不重复。
