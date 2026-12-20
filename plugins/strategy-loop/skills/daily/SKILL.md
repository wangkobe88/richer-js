---
name: daily
description: 每日链上策略研究闭环。默认基于最近 10 天（5 个连续 48h 窗口）：跑/复用五窗基线 → 检查各 pointType 胜率/ROI（不佳类型自动进入因子过滤分析）→ 结合近期金狗漏买扫描 → 产出策略修改方案；支持 propose（只出方案）/ interactive（与用户交互确认落定）/ auto（按自动决策规则直接落定或否决）。当用户要求“每日策略闭环 / daily strategy loop / 每天启动一次策略流程 / strategy-loop daily”时使用。
argument-hint: "[--mode propose|interactive|auto] [--entry both|backtest|golden-dog] [--anchor ISO|now] [--run-id ID] [--resume] [--template <expId>] [--baseline-ids <w0,w1,w2,w3,w4>] [--dry-run]"
---

# 每日链上策略研究闭环（daily）

你是本闭环的执行者。先读：

- `${CLAUDE_PROJECT_DIR}/docs/链上量化交易方法论.md`（方法论总纲）
- `${CLAUDE_SKILL_DIR}/references/runbook.md`（本插件的精确命令与闸门）
- `${CLAUDE_SKILL_DIR}/references/proposal-schema.md`
- 插件配置 `${CLAUDE_PLUGIN_ROOT}/config.default.json` 与项目覆盖 `.claude/strategy-loop.json`（如存在）
- 最近交易台账条目、`docs/当前最优买卖策略.md`

## 0. 解析参数与模式

参数：`--mode propose|interactive|auto`（缺省 `interactive`）、`--entry both|backtest|golden-dog`（缺省 `both`）、`--anchor <ISO|now>`、`--run-id <id>`、`--resume`、`--template <expId>`、`--baseline-ids <w0,w1,w2,w3,w4>`、`--dry-run`。

- `--entry both`（缺省）：先跑五窗基线并做 pointType 健康检查（弱类型进入因子过滤分析），同时做近期金狗漏买扫描。
- `--entry backtest`：从全部五窗回测开始，只做基线 + pointType 健康检查 / 因子过滤分析（不额外跑金狗漏买扫描，除非用户另行要求）。
- `--entry golden-dog`：从全窗尤其是近期金狗漏买开始——跳过新建基线回测，直接读取 `--baseline-ids`（或配置 `baseline.existingIds` / 最近一次 run 的完成基线）做五窗上下文分析，并重点跑金狗漏买扫描产出提案。缺少可用基线 id 时停下让用户提供，不擅自新建。

- `propose`：只做分析 + 产出修改方案报告，不改仓库代码 / 不部署 / 不改策略库与注册表 / 不动实盘（阶段 A 仍会克隆并运行五窗基线回测，产生实验行与回测数据；已有基线请用 `--entry golden-dog --baseline-ids`）。
- `interactive`：分析完用 `AskUserQuestion` 与用户确认；用户批准后再实现、跑五窗 A/B；A/B 后再确认是否落定部署。
- `auto`：不向用户提问。按 `scripts/decide.cjs` 的自动决策规则处理：`land` 才落定；`reject` 记录否决；`hold_for_user` 只报告待人工裁定、**不落定**。`auto` 下不自动重启实盘进程（除非配置 `autoDecision.autoRestartLive=true` 且用户明确开启）。

## 1. 预检（任一失败即停，不得带病继续）

1. 本地仓库：已跟踪文件必须干净（`git status --short | grep -v '^??'` 为空）；`git fetch origin main` 后确认 `HEAD == origin/main`（若本地落后按 runbook 只允许干净快进；若本地领先/分叉，停下让用户处理，不自动 push 无关提交）。
2. 远程 182 可达；配置从 `config.default.json` 叠加 `.claude/strategy-loop.json` 得到。远端必须无其他 backtest 在跑（`inspect-baseline.cjs` 的 `runningBacktests` 为空），否则停。
3. 远程工作树按 runbook 创建/复用，`HEAD` 硬断言等于本次 baseline commit；树内打印并断言 `POINT_TYPE_VERSION` / `FACTOR_PREBUY_VERSION` / `SELL_POINT_TYPE_VERSION` / 策略包版本；模板实验必须存在且 `trading_mode=backtest`。
4. `--dry-run` 只生成窗口计划与状态文件，打印计划后停止。
5. 读取 runbook 的“不可做清单”。重查询 / 回测只能走远程 182，本地只做轻量脚本与文件编辑。

## 2. 建立运行状态与窗口计划

run 目录：`logs/strategy-loop/<runId>/`（logs/ 不进 git；runId 默认 `loop-<UTC YYYYMMDD-HHMMZ>`）。五窗锚缺省取配置 `windows.anchor`（固定五窗，保证跨轮对比；仅当用户明确要换窗口时才传 `--anchor now`/新 ISO）。

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/plan-windows.cjs" --anchor <anchor|now> --windows 5 --hours 48 --out <RUN_DIR>/plan.json
node "${CLAUDE_PLUGIN_ROOT}/scripts/run-state.cjs" init --run-id <runId> --mode <mode> --plan <RUN_DIR>/plan.json
```

窗口语义：5 个连续 48h 窗口，共 10 天；`w0` 最新、`w4` 最早。anchor 缺省为当前 UTC 向下取整到小时；如用户给 `--anchor` 按给定时间。把每次失败/阶段完成记进 state（`run-state.cjs stage/log/set`）便于 `--resume`。

## 3. 第一阶段：五窗基线（全部窗口回测）

若提供 `--baseline-ids`（任意 entry）或配置 `baseline.existingIds` / `--entry golden-dog` 复用上一次完成 run 的 `state.baseline.expIds`（按 w0..w4 顺序）：跳过本节的新建与跑批；在 182 对应工作树对已有基线跑 `analyze-windows.cjs all`（`--entry golden-dog` 可只跑 summary）作为上下文并写入 state，然后进入第 4 节（`entry=both` 同时做 4A 健康检查/因子扫描与 4B 金狗；`golden-dog` 重点 4B；`backtest` 只 4A）。

其余情况严格按 `references/runbook.md` 的「阶段 A」执行：

1. 在 182 创建隔离工作树（按 baseline commit；node_modules 软链主树），clone 5 条回测实验 `<runId>-w0..w4` 自模板配置（保留当前策略包与有效类型激活表；若配置了 `baseline.pointTypes` 则显式传 `--point-types`），逐条用 `tmp-mm-set-window.cjs` 写入对应窗口并回读断言。
2. 用 `scripts/run-backtests-parallel.cjs`（在 182 工作树内，`EXPECT_FP` / `MAX_CONCURRENT` / `FROZEN_MODE` 按配置）跑完 5 条；等待终态 `PARALLEL_DONE`，核对每条：完整性三条全为 0、有「收益统计已写入」、引擎横幅含期望 PT 与主包版本、买信号未匹配 0。
3. 在 182 工作树运行：
   ```bash
   node plugins/strategy-loop/scripts/analyze-windows.cjs all --ids <w0Id>,<w1Id>,<w2Id>,<w3Id>,<w4Id> --keys w0,w1,w2,w3,w4 --out logs/strategy-loop/<runId>/analysis.json
   ```
   拉回本地 run 目录，写入 state.baseline / state.analysis。若任一完整性/对账异常 → 停止并要求排查，不进入优化。
4. 若 `--resume` 且 state 已有完成的 baseline/analysis，直接复用，不重复跑批。

## 4. 第二阶段：健康检查 + 因子过滤 + 金狗漏买（双入口）

基线完成后**同时**做两件事，产出候选池：

### 4A. 分 pointType 健康检查 → 不佳类型进入因子过滤分析

- 读 `analysis.json` 的 `baseline.byType`、`weakPointTypes`、`concentration`、`funnel`。
- `weakPointTypes` 判定：样本 ≥ `run.weakPointType.minRounds` 且（ROI < `roiPctBelow` 或 胜率 < `winRateBelow` 或净额为负）。凡列入 weak 的类型，**开启该类型的因子过滤分析子流程**：
  - 看该类型的 `factorScan.perType[type].candidates`（这是已经对已成交回合做的全因子阈值扫描：DROP/KEEP、逐窗、T1/T2+、top5/大涨误伤、候选级置换 p）；
  - 必要时补充损失票解剖（收尾卖腿、亏损口袋、大赢家保护）；可复用 `scripts/mm-gate-audit/` 工具（只读，182 跑）；
  - 对每个候选先做机制审查，再决定是否成为提案。
- 即使没有 weak 类型，若全因子扫描某类型出现机制硬、五窗一致的候选，也可列为候选，但优先级低于 weak 类型与金狗漏买。

### 4B. 近期金狗漏买扫描

（`--entry backtest` 可跳过本节；`--entry golden-dog` 重点做本节。）

按配置 `run.goldenDog`（缺省扫描 `w0,w1` 最近两窗，`minGain=500`，剔除 wash/high_mcap_wash/pump_dump；可配置为全部窗口）：

- 在 182 工作树对每个目标窗口用**该窗基线实验**运行 `node scripts/golden-dog-miss/run.mjs --exp <baseline.expIds[wkey]> --pack <当前策略包名> --min-gain <...> --exclude-cat <...> --deep`（不要用 `--window`：不读实验信号与实验级激活表，会把未激活类型腿误报成 D4 且分不出 A/B/C）；把产物 `golden-dogs.json` / `report.md` 拉回 `<RUN_DIR>/golden-dog-<wkey>/`。
- 重点看 **B（有信号被门链拒）**、**C（过门未成交）**、**D4（重放有首命中但实际无信号）**；区分 `primary` 与 `sole` 拒因，统计误伤的好票与窗口分布。D4 重放使用整包全部买腿，须核对 `should_buy_type` 在基线有效激活表内（未激活类型腿不算真漏买）。若出现「深挖失败」/`replayError`/残留 `D3_OR_D4`（如 fetch failed），结果不完整须单票重试或重跑，不得把未决桶当 D3/D4 统计。
- 产出候选：系统性误拦（某臂 / 某门 / 准入过严）→ 按「误伤优化支线」形成 `gate_arm` / `policy_change` / `criterion_change` 提案；同时核对 goldens 是否属于当前合理不买（如真正应剔除的作弊盘 / 事后不可买）。

### 4C. 机制审查与候选筛选

把两个入口的候选合并、去重、按方法论要求审查：

1. 每个候选写清机制：参与者是谁、为什么会亏 / 为什么被误拦、为什么可事前识别（fire 帧可得）、失效边界、与现有臂 / 判据是否共线、拟落形式。
2. 排除：前视键 / 绝对时间 / 占位键 / 实盘不可得、无机制纯扫线、只改善 T2+ 或仅单窗、紧贴 top 赢家、已否证（先在交易台账检索“已否证 / 撤回 / 别重提 / 不落”）。
3. 只有通过机制审查的候选才能进入实现与 A/B；每个候选记为 proposal（`source: factor_filter | golden_dog_miss | sell_side | defect`），保留未入选候选到报告 backlog。
4. 每日最多选 `run.maxCandidatesToTestPerRun`（缺省 1）个候选做实现与 A/B（单变量纪律）；其余列为待办，不并行改多个变量。

## 5. 第三阶段：修改方案呈现与用户决策

- 生成 `<RUN_DIR>/proposals.md/report.md`（中文），每个提案包含：
  - 编号 / 来源 / 目标 pointType / 类型（`gate_arm` / `policy_change` / `criterion_change` / `sell_leg_config` / `new_point_type` / `new_factor_code`）
  - **机制（先写）**
  - 静态证据（候选 DROP/KEEP 胜率与 ROI、逐窗、缩量、T1/T2+、top5/大涨误伤、置换 p；注意标注为 in-sample 线索）
  - 具体改法（文件 / 注册表 policy / 显式臂条件 / 阈值 / 两条腿同文要求 / 卖腿配置）
  - 风险、豁免与预期影响
  - A/B 设计（对照、处理、五窗、同代码同窗口、完整性）
- **propose 模式**：写完报告与 state 后停止。
- **interactive 模式**：用 `AskUserQuestion` 逐提案询问用户：批准实现并 A/B / 仅保留方案 / 否决。用户否决则记录并停止该项目。
- **auto 模式**：不提问，直接进入实现与 A/B；最终是否落定由 `decide.cjs` 按配置规则判定。

## 6. 第四阶段：实现与五窗 A/B

按 `references/runbook.md`「阶段 B / C」：

1. 在本地实现最小改动（单变量）；写/改零 DB 零网络单测并运行；修改判据时确保注册表判据与主包买腿两层同文、bump 版本；门臂优先用现有 FA 键 + policy 显式激活；卖腿按位置 / 确认窗 / 硬出口规则。
2. 提交并推送到 main（interactive 已获批准；auto 由模式授权；需在报告中注明提交 sha）。如用户侧有未提交改动或并行会话冲突则停。
3. 在 182 新隔离工作树 checkout 该提交（HEAD 断言 + 版本打印/断言）。按 runbook 克隆对照臂与实验臂各 5 条（若代码 / 注册表变化，对照臂也在新提交上跑，保证单变量；同窗口同 scope 缓存安全），跑完并逐条检查完整性。
4. 用 `analyze-windows.cjs summary` 导出对照 / 实验分析 JSON，拉回本地；把完整性结果写入 `integrity.json`；运行 `compare-ab.cjs` 产出 `ab.json`（包含 overall / windows / top5Miss / bigWinnerMiss / volumeDropPct / integrity）。如能从卖腿确认真实毕业误伤，覆盖 `graduationMiss`。
5. 更新 state：proposal.ab = ab.json；写 A/B 报告。

## 7. 第五阶段：决策与落定

- **interactive**：把 A/B 结果表（ROI、胜率优先，BNB 括注）交给用户，用 `AskUserQuestion` 确认是否落定。用户拒绝 → 记录否决（可回退实验性代码或保留未激活）；批准 → 走落定。
- **auto**：构造 proposal JSON（含 mechanism / type / ab / top5Miss 等）运行：
  ```bash
  node "${CLAUDE_PLUGIN_ROOT}/scripts/decide.cjs" --proposal <proposal.json> --config <merged-config.json>
  ```
  - `land` → 执行落定；
  - `reject` → 记录否决原因，不落定；若代码是候选臂则使实验性改动回退 / 保持未激活；
  - `hold_for_user` → 只写报告标注「需人工裁定」，不落定、不擅自放宽规则。
- **落定**（按 runbook「阶段 D」）：更新对应台账（T/CD/BP/JG/LAT 等）+ `docs/当前最优买卖策略.md`；bump 版本；需要时用 `scripts/deploy-trading-strategy.cjs --commit` 部署策略包（先 dry-run 断言）；提交并推送代码/文档（除非配置 `autoPush=false`）；记录 `autoRestartLive` 状态。
  - 默认 **不自动重启实盘进程**；在报告里明确「重启后生效」或「已由配置允许自动重启并完成」。
  - 绝不删除有数据的实验；不修改历史 ticks；不改策略定义绕过实现困难；不添加掩盖问题的兜底。

## 8. 收尾报告（必须输出并落文件）

`<RUN_DIR>/report.md` 至少包含：

1. runId / 模式 / anchor / 五窗起止 / 代码提交 / 工作树 / 版本（PT/FP/SPT/主包）。
2. 五窗基线：总与逐窗 ROI / 胜率 / 回合 / 净额（括号）/ 成本；分 pointType 表；漏斗；右尾与 top5 集中度。
3. 健康检查：weakPointTypes 与理由；金狗漏买摘要（各窗 B/C/D 数量与首要原因、案例地址）。
4. 候选与提案：机制、静态证据、排序、未入选 backlog、已排除候选理由。
5. A/B：对照 vs 实验逐窗与总体、缩量、top5/大涨误伤、完整性三条、实验 id。
6. 决策与落定：landed / rejected / held_for_user / backlog；文件与提交；部署与生效范围；下一步观察点。
7. 失败与中止：停止在哪一步、原因、已写入的状态（便于 `--resume`）。

完成后把 state 更新到终态，向用户简洁汇报核心表与决策结果。

## 9. 硬性禁止事项

- 不得在本地直连 Supabase 跑重查询 / 回测 / 全表聚合（必须 182）。
- 不得跳过完整性三条（ERROR / 落库失败 / 因子门异常 全 0）、买信号未匹配 0、FIFO 对账去落定。
- 不得把静态扫描 ΔROI / p 值当预期收益；不得用未来信息造候选。
- 不得一次 A/B 多个变量；不得测试「老触发 + 新判据」；不得改定义绕实现。
- 不得删除有数据的实验行；不得删除 / 修改 wss_price_ticks 历史。
- 不得在测试阶段或未授权配置下操作实盘 / 重启实盘。
- 不得在 auto 模式下绕开 `decide.cjs` 的 `reject` / `hold_for_user` 自己拍板落定。
