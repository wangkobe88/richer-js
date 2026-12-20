# strategy-loop 迭代归档（每次迭代的中间数据与最终报告）

本目录是 `plugins/strategy-loop` 每日策略研究闭环的**迭代资产库**（随项目进 git）。
每一次迭代一个子目录 `strategy-loop-runs/<runId>/`（runId 默认 `loop-<UTC YYYYMMDD-HHMMZ>`），保存该轮全部中间数据与最终报告，便于跨轮审计、复核与经验沉淀。

## 单轮目录应包含

| 文件/目录 | 内容 |
|---|---|
| `plan.json` / `state.json` | 五窗计划与运行状态（可续跑） |
| `analysis.json` | 五窗基线分析（总/逐窗/分 pointType/漏斗/全因子扫描） |
| `baseline-run.json` / `ab-run.json` / `trt-*-summary.json` / `ctl-*-summary.json` / `ab*.json` / `integrity*.json` | 回测与 A/B 对拍数据、完整性 |
| `golden-dog-w*/`（report.md / golden-dogs.csv / golden-dogs.json.gz）、`golden-block-*.json`、`golden-shapes-*.json`、`golden-dog-deep-dive.md` | 金狗漏买分桶、逐只拦截原因、形态扫描（大体积原始 tick 可 gzip） |
| `findings/*.json` | 各分析 agent 产出（金狗/pointType/卖侧/新类型/宏观） |
| `review/*` | 上游改进点审核、形态可行性证据、深度 A/B 对账、专题根因（如 `golden-dog-low-roi-rootcause.md`） |
| `proposals/*` | 提案 JSON + 提案卡（状态机记录） |
| `skeptic/*` | 链上怀疑者 pre_ab / post_ab 裁决 |
| `improvement-points.json` / `improvement-points.md` | 改进点最终结论台账（业务/数据/验证/根本判据/下一步） |
| `lead/status.json` / `lead/brief.md` | 团队 Lead 进展监控、唤醒派发、目标指标、瓶颈证据、待 Boss 裁定项 |
| `report.md` | 最终报告（w0 最前、近期窗口优先、A/B、形态证据、目标达成/瓶颈） |
| `tools/` | 本轮临时分析脚本（可复现用；或注明来源） |

> 大体积原始工具输出（如 `golden-dogs.raw.json`）可不入库；保留压缩版 `.gz` 或 CSV+report 摘要即可。
> 远程 182 的 `logs/` 只放临时输出，最终都同步回本目录。

## 首轮

- `loop-20261220-0709Z/`：propose 试跑（金狗详细分析 + 改进点审核闭环 + GD-P-1/GD-P-2 五窗 A/B + 根因定因）。
