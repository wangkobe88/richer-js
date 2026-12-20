# strategy-loop（Claude Code 插件 v0.2.9 · Agent Team）

每日链上策略研究闭环：基于最近 **10 天（5 个连续 48h 窗口）** 跑五窗基线 → 按 pointType 做胜率 / ROI 健康检查（不佳类型自动进入因子过滤分析）→ 结合近期金狗漏买扫描 → 产出策略修改方案 → 交互确认或自动决策 → 五窗 A/B → 落定（代码 / 注册表 / 策略包 / 台账 / 基线）。

## Agent Team

插件 `agents/` 目录分发 9 个 subagent，由主会话编排、`<RUN_DIR>` 文件交接：

| agent | 角色 | 触发 |
|---|---|---|
| `loop-backtest-runner` | 182 隔离工作树跑五窗基线 / A/B + 完整性闸门 | 每轮 |
| `loop-golden-dog-analyst` | 金狗漏买分桶（B/C/D4）、误伤、候选形态 | 每轮（both/golden-dog） |
| `loop-pointtype-analyst` | 已有 pointType 全因子过滤扫描（factorCoverage/factorSummaries 逐键覆盖）+ 完整改进思路枚举（improvementIdeas）+ 机制卡候选 | 每轮 / 弱类型 / Boss 需求 |
| `loop-sell-analyst` | 卖飞 / 卖错 / 回吐 / 终末尖刺 / 回补诊断与卖侧候选 | 按需 |
| `loop-pointtype-designer` | 新 pointType 设计卡 + 验证计划 | 条件触发 |
| `loop-market-regime-analyst` | regime 归因与可比性提醒（不产策略条件） | 条件触发 |
| `loop-onchain-skeptic` | 链上交易者 / 反伪规律审查（**强制闸门** pre_ab + post_ab；只挡无法解释的伪规律/前视/口径错误，薄样本只披露不自动否决） | 必经 |
| `loop-lead` | **团队 Lead**：全程监控进展 / 唤起与协调 Agent / **承接 Boss 需求（理解→拆解→分工→协调→验收）** / 报告、提案卡、backlog、playbook 经验沉淀 | 全程监控 + 每阶段扫描 + Boss 需求 + 收尾 |
| `loop-live-ops` | 实盘健康只读监控 + 批准后执行 | 按需 |

- **团队 Lead（`loop-lead`，2026-12-20 用户裁定）**：**总目标：优化交易策略直到达成目标，或者至少达到瓶颈，并制订下一个阶段的交易策略。** 向 Boss 汇报只是职责之一；核心是监控整个迭代进展、发现缺口/阻塞、按依赖唤起所需 Agent、协调协作，并持续对齐迭代目标——① 每个 pointType 达到较高胜率/收益率并兼顾交易次数；② 近期窗口优先（w0 第一优先，兼顾其它窗），**w0 ROI 目标 >10%、理想 20%，未达成时迭代必须到达瓶颈并给出明确瓶颈证据**。Lead 输出 `lead/status.json`（含 `nextDispatches[]` / `goalMetrics` / `bottleneck` / `nextStrategy` / `decisionsNeeded`）与 `next-strategy.md`。
- **pointType 卡牌额度（引擎级，2026-12-20）**：实验配置 `config.pointTypes.cardQuota = {类型 id: 比例(0,1]}`（1=全额、0.5=半额；不激活用 `active:false`）——实盘/虚拟/回测买入金额=perCardBNB×cards×ratio（旧模式 tradeAmount×ratio）；卡账本仍按腿 cards 记，卖腿 cards 比例语义不变；trade metadata 落 `pointTypeCardQuota` 审计；`clone-experiment.cjs --point-type-quota '<json>'` 可写。下一阶段策略按「全窗糟糕→不激活 / 前期好近窗差→半额 / 近窗好→全额」产出 `next-strategy.md`。
- **Boss 需求承接（2026-12-20 用户要求）**：Agent Team 除常规改进外可接手 Boss 任意需求；`loop-lead` 为唯一需求 owner——先复述/抽取目标、边界、约束、假设与可检验验收标准（`lead/boss-request.json/md`）→ 拆分 `plan.tasks[]`（owner agent、依赖、输入输出、验收标准）→ 用 `Agent` 或 `nextDispatches` 分工协调、跟踪返工 → 写 `lead/boss-acceptance.md` 逐条验收交付；代码/部署/实盘动作仍由主会话或用户明确批准后执行。
- **pointType 全因子审计（2026-12-20 用户要求）**：`loop-pointtype-analyst` 必须对目标类型覆盖**全部因子**做详细过滤扫描（`analyze-windows.cjs` 输出 `factorCoverage` 全量 scannedKeys + excludedFactors 原因、`factorSummaries` 每键 bestLow/bestHigh 双向最优阈值/逐窗/recent/误伤/directionEligible），逐键写 `factorReview[]`，并在 `improvementIdeas[]` 完整枚举所有改进思路（candidate/backlog/rejected/needs_evidence 全留痕）；不得只看 top candidates。
- **迭代数据归档**：每一次迭代的中间数据与最终报告统一落在项目目录 `strategy-loop-runs/<runId>/`（进 git；`run.stateDir` 缺省 `strategy-loop-runs`；`logs/` 仅作远程临时输出）。
- 交接契约与提案状态机：`skills/daily/references/agent-contracts.md`、`scripts/proposal-store.cjs`
- 共享经验库：`docs/agent-playbooks/`（每角色手册 + 经验记录）；跨轮 backlog：`docs/strategy-loop-backlog.md`
- 新增脚本：`scripts/proposal-store.cjs`（提案状态机）、`scripts/analyze-sell.cjs`（卖侧诊断，182 只读）、`scripts/live-status.cjs`（实盘只读健康快照，182）
- 代码修改包：每提案在独立分支 `loop/<runId>/<proposalId>` 提交（不 push），用户审批后才合并 / 部署
- 实盘运维：默认只读监控与建议；部署 / 重启 / 切换须用户在 main 会话明确批准后由 `loop-live-ops` 执行

## 安装（本地插件市场）

```bash
claude plugin validate plugins/strategy-loop
claude plugin marketplace add /Users/nobody1/Desktop/Codes/richer-js/plugins
claude plugin install strategy-loop@richer-plugins
claude plugin list
```

或在仓库根目录单次会话加载：

```bash
claude --plugin-dir ./plugins/strategy-loop
```

（`--plugin-dir` 必须指向插件根目录，不是 marketplace 根目录。）

## 启动

会话里输入：

```
/strategy-loop:daily --mode interactive
```

常用参数：

- `--mode propose`：只分析并出修改方案，不改代码 / 不部署 / 不合并 / 不 push（可产出等待审批的分支代码包）。
- `--mode interactive`（缺省）：分析后与用户逐项确认是否实现 / A/B / 落定。
- `--mode auto`：把决策权交给流程；按 `scripts/decide.cjs` 的自动决策规则直接落定或否决，`hold_for_user` 不落定。默认不自动重启实盘进程。
- `--entry both|backtest|golden-dog`（缺省 `both`）：`both` = 全窗回测 + pointType 健康检查 + 近期金狗漏买；`backtest` = 只从全窗回测出发；`golden-dog` = 基于已有五窗基线（`--baseline-ids` 或配置 `baseline.existingIds`）从全窗尤其近期金狗漏买出发。
- `--anchor 2026-12-20T12:00:00Z`：自定义窗口结束锚点；缺省用配置 `windows.anchor`（当前固定 `2026-12-20T01:30:00Z`，五窗不漂移，便于跨轮对比）；传 `now` 才滚动到当前整点。
- `--run-id <id>` / `--resume`：指定或续跑某次 run（状态在 `strategy-loop-runs/<runId>/state.json`；每次迭代的全部中间数据与最终报告都在 `strategy-loop-runs/<runId>/`，随项目进 git）。
- `--template <expId>`：覆盖基线模板实验 id。
- `--baseline-ids w0,w1,w2,w3,w4`：复用已有五窗基线实验 id（任意 entry；跳过新建/跑批，仍做健康检查/因子扫描与金狗扫描）。
- `--dry-run`：只生成窗口计划与状态文件，不跑远程。
- `--request "<Boss 需求文本>"` / `--request-file <path>`：把 Boss 提出的任意需求交给 Agent Team；`loop-lead` 先做需求理解/拆解/分工/协调/验收，可与常规五窗闭环叠加或单独执行（需求不需要全量五窗时不强跑）。

## 每日流程

1. **五窗基线**：182 隔离工作树 checkout 当前 `origin/main` → 从基线模板克隆 5 条回测实验 → 写入最近 5×48h 窗口 → 回测 → 完整性三条检查 → `analyze-windows.cjs` 输出总体 / 逐窗 / 分 pointType / 漏斗 / 全因子扫描。
2. **双入口**：
   - **pointType 健康检查**：任何样本足够的类型出现 ROI / 胜率不佳或净额为负 → 自动进入该类型的因子过滤分析（扫描候选 + 机制审查）。
   - **金狗漏买扫描**：默认扫描最近两窗（可配为全部窗）的 `golden-dog-miss --deep`，优先看 B（门链拒）/ C（过门未成交）/ D4（重放命中未成交）。
3. **候选 → 提案**：先写机制再写数据；排除前视键 / 纯扫线 / 误伤大赢家 / 已否证方向；每天最多选 `run.maxCandidatesToTestPerRun` 个候选做单变量 A/B。
4. **A/B**：同提交、同窗口、同模板激活表；对照 vs 实验各五窗；`compare-ab.cjs` 生成逐窗对比、缩量、top5/大赢家误伤与完整性对象。
5. **决策与落定**：`propose` 只报告；`interactive` 由用户确认；`auto` 由 `decide.cjs` 判定（`land` / `reject` / `hold_for_user`）。落定包含版本、台账、当前最优策略快照、策略包部署、提交推送；实盘进程默认不自动重启。

## 配置

默认配置：`plugins/strategy-loop/config.default.json`。
项目覆盖（可选）：`.claude/strategy-loop.json`（同结构覆盖；ssh 主机 / 密钥 / 模板实验 id / 窗口数 / 扫描参数 / 自动决策门槛等）。

重点字段：

- `baseline.templateExperimentId`：用来克隆配置的基线回测模板（须存在且为 `backtest`；定时检查，失效则改配置）。
- `windows.anchor`：固定五窗结束锚（缺省 `2026-12-20T01:30:00Z`；改它会改变全部对比窗口，须经确认）。
- `remote.tickCachePath`：可选共享 tick 缓存目录，工作树启动时软链到 `data/tick-cache`（避免重复预热与缓存堆积）。
- `run.analysis.thresholdMode`：`full`（缺省，全唯一阈值/上限 120/键）或 `quantile`（旧 11 分位扫描）。`scanType` 恒定输出 `factorCoverage`（全键/排除原因）与 `factorSummaries`（每键双向最优阈值）供 pointType agent 做全因子审计。
- `run.weakPointType`：`{minRounds, roiPctBelow, winRateBelow}`，触发不佳类型因子过滤分析的阈值。
- `run.goldenDog`：`{enabled, scanWindows, minGain, excludeCat, deep}`。
- `autoDecision`：自动落定门槛与开关（`autoPush` / `autoDeployStrategyPack` / `autoRestartLive`）。
- `team.bossRequests`：Boss 需求承接开关 / owner / 交付物（缺省 `enabled:true, intakeOwner:"loop-lead"`；需求建模文件 `lead/boss-request.json`、`lead/boss-request.md`、`lead/boss-acceptance.md`）。
- **Lead 目标 / 近期窗口优先**（2026-12-20 用户裁定）：`team.recentWindows`（缺省 `["w0","w1"]`）与 `autoDecision.recentWindowKeys` 一致——`analyze-windows.cjs` 候选 `recent` 段加权排序 ×2、近期弱类型优先纳入；`compare-ab.cjs` 输出 `recent` 聚合段；`decide.cjs` 要求近期改善窗数 ≥ `minRecentWindowsImproved`（缺省 2）且近期单窗回落 ≤ `maxRecentWindowRoiDropPt`（缺省 1.5pt）；各 agent 与 reporter 均以近期窗口为主表头。

## 脚本

- `scripts/plan-windows.cjs`：纯本地窗口计算。
- `scripts/run-state.cjs`：run 状态管理（可续跑 / 审计）。
- `scripts/inspect-baseline.cjs`：182 只读预检（版本、模板、策略包、在跑回测）。
- `scripts/analyze-windows.cjs`：182 只读分析（基线摘要 + 分类型 + 全因子扫描 + 弱类型标记）。
- `scripts/compare-ab.cjs`：对照 / 实验五窗对比（产出 proposal.ab）。
- `scripts/decide.cjs`：auto 模式自动决策策略（纯函数）。
- `scripts/proposal-store.cjs`：提案状态机与形状校验（本地纯函数 + CLI）。
- `scripts/analyze-sell.cjs`：卖侧诊断（182 只读；卖飞/卖错/回吐/终末尖刺/回补）。
- `scripts/live-status.cjs`：实盘只读健康快照（182；进程锁 / DB live 行 / 日志尾部 / alerts）。

## 纪律

完整方法论与红线见 `docs/链上量化交易方法论.md` 与插件内 `skills/daily/SKILL.md` / `references/runbook.md`。要点：

- 所有重查询 / 回测只在远程 182 跑；本地只做轻量脚本与文件编辑。
- 静态扫描只是候选线索；决策依据必须来自引擎级五窗同窗单变量 A/B + 完整性三条全 0。
- 绝不删除有数据的实验；绝不改策略定义绕过实现困难；绝不加兜底掩盖问题。
- 未授权不操作实盘 / 不自动重启实盘。
