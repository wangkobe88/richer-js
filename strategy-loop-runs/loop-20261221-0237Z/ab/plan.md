# A/B 回测方案（loop-20261221-0237Z）

- 生成时间：2026-12-21T03:15:50.341Z
- 窗口：w0, w1, w2, w3, w4（每臂 5 条）
- 提案数：5；处理组：3；总实验数：**20**（对照 5 + 处理 15；若每提案各自对照+处理需 30，节省 10）

## 控制臂
- 共享对照（base-arms 未激活）；实验数：5
- 说明：共享对照 1 套（未激活 base-arms 提交），全部处理臂复用，不按提案重复跑对照

## 处理组（分组依据：同 pointType 冲突不可合并；不同 pointType 合并后按类型拆解）

| 组 | 类型 | 提案 | 目标 pointType | 改法类型 | 归因 | 冲突检查 |
|---|---|---|---|---|---|---|
| G1 | combo | P-20261221-0237-hhr-1 + P-20261221-0237-early-1 | high_hold_retail, mm_early_confirm | gate_arm | perPointType（含非目标类型对拍） | 跨不同 pointType 合并（gate_arm）：一笔成交只归属一个 pointType，可按 perPointType 拆解归因；无同类型冲突 |
| G2 | combo | P-20261221-0237-hhr-2 + P-20261221-0237-early-4 | high_hold_retail, mm_early_confirm | gate_arm | perPointType（含非目标类型对拍） | 跨不同 pointType 合并（gate_arm）：一笔成交只归属一个 pointType，可按 perPointType 拆解归因；无同类型冲突 |
| G3 | single | P-20261221-0237-giant-relax | — | criterion_change | overallAndTargetType | targetType 缺失/all/global，无法判断类型互斥，强制独立处理臂 |

## 执行批次

| 批次 | 用途 | 组 | 提案 | 目标类型 | 实验数 | 提交 | 说明 |
|---|---|---|---|---|---:|---|---|
| 1 | control | ctl | — | — | 5 | ea729bad | 共享对照（base-arms 未激活提交） |
| 2 | treatment-combo | G1 | P-20261221-0237-hhr-1, P-20261221-0237-early-1 | high_hold_retail, mm_early_confirm | 5 | — | 组合处理臂：P-20261221-0237-hhr-1 + P-20261221-0237-early-1（每 pointType 拆解） |
| 3 | treatment-combo | G2 | P-20261221-0237-hhr-2, P-20261221-0237-early-4 | high_hold_retail, mm_early_confirm | 5 | — | 组合处理臂：P-20261221-0237-hhr-2 + P-20261221-0237-early-4（每 pointType 拆解） |
| 4 | treatment-single | G3 | P-20261221-0237-giant-relax | — | 5 | — | 独立处理臂：P-20261221-0237-giant-relax |

## 归因与红线
- 同一 pointType 的多个提案绝不合并到同一处理臂（无法归因）；各自独立 A/B
- 组合臂只允许互斥 pointType 的提案合并；结果必须按 pointType 拆解（n/胜率/ROI/净额 vs 共享对照），并核验非目标类型与对照一致（防资金池/持仓耦合污染）
- 全部处理臂共享同一套对照（同提交未激活 base-arms；或复用基线时须证明行为等价并记录版本差异）
- 单处理臂内所有改动共享同一提交/分支；批间在 182 严格串行或按 runner 规则合并；完整性四条全 0、版本断言、买信号未匹配 0、FIFO 对账
- 组合臂若出现类型间反向效果，按 pointType 拆解保留正向臂、剥离负向臂并单独复验

## 说明
- 本计划为调度/归因结构规划；静态证据仍只是线索，最终以五窗引擎 A/B 为准
- 每个处理臂内具体激活哪些臂/阈值由 proposal.change 决定；组合臂必须同时激活组内全部提案的唯一变量
- 若某提案需要独立策略包（如 sell_leg_config），与该组是否合并需遵循同类型冲突规则并在批次中记录独立包 id
