# strategy-loop（Claude Code 插件 v0.2.24 · Agent Team 自治交互版）

每日链上策略研究闭环：基于最近 **10 天（5 个连续 48h 窗口）** 跑五窗基线 → 按 pointType 做胜率 / ROI 健康检查（不佳类型自动进入因子过滤分析）→ 结合近期金狗漏买扫描 → 产出策略修改方案 → **Agent 自己开启 A/B、互相交互并把结果汇总给 Lead，持续迭代到最终结论** → 落定（代码 / 注册表 / 策略包 / 台账 / 基线）。

## Agent Team

插件 `agents/` 目录分发 13 个 subagent，由 **Team Lead 主动编排**，支持 **原生 `SendMessage`/`ListAgents` 与文件消息总线 `team-bus.cjs`** 双通道交互、`team-loop.cjs` 自治迭代收敛；`<RUN_DIR>` 结构化文件同样落盘：

| agent | 角色 | 触发 |
|---|---|---|
| `loop-backtest-runner` | 182 隔离工作树跑五窗基线 / A/B + 完整性闸门；接受 Lead/executor 的 `ab_request`，完成后发 `ab_result` | 每轮 |
| `loop-ab-executor` | **Agent 自主 A/B 执行**：隔离分支实现单变量+单测+推提案分支 → 派发 runner 跑五窗 A/B → 写 `ab/<id>.json` → 发 `ab_result` 给 Lead/skeptic；可响应 `rework_request` 迭代 | skeptic pre_ab 通过后自动派发 |
| `loop-golden-dog-analyst` | **Track B 金狗召回**：漏买分桶（B/C/D4）、误伤/拆门候选、新 pointType 形态；产出 recall proposals 后进入全局 A/B | 每轮（both/golden-dog） |
| `loop-pointtype-analyst` | 已有 pointType 全因子过滤扫描（factorCoverage/factorSummaries 逐键覆盖）+ 完整改进思路枚举（improvementIdeas）+ 机制卡候选 | 每轮 / 弱类型 / Boss 需求 |
| `loop-pointtype-injury-analyst` | **Track A2 误伤/放宽/拆门**：逐门/逐因子审计被拦信号反事实收益（gate-injury-scan.cjs）+ 放宽阈值/拆门/豁免候选；与 A1 收紧并行必交 | 每轮 / 弱类型 / Boss 需求 |
| `loop-sell-analyst` | 卖飞 / 卖错 / 回吐 / 终末尖刺 / 回补诊断与卖侧候选 | 按需 |
| `loop-pointtype-designer` | 新 pointType 设计卡 + 验证计划 | 条件触发 |
| `loop-market-regime-analyst` | regime 归因与可比性提醒（不产策略条件） | 条件触发 |
| `loop-onchain-skeptic` | 链上交易者 / 反伪规律审查（**强制闸门** pre_ab + post_ab；只挡无法解释的伪规律/前视/口径错误，薄样本只披露不自动否决） | 必经 |
| `loop-lead` | **团队 Lead（主动编排者）**：全程监控进展 / 与 Agent 直接交互 / **自己派发 A/B 并把结果汇总、循环迭代到最终结论** / **承接 Boss 需求（理解→拆解→分工→协调→验收）** / 报告、提案卡、backlog、playbook 经验沉淀 | 全程监控 + 自治循环 + Boss 需求 + 收尾 |
| `loop-case-analyst` | **实验 Case 分析者（任务类型「实验 Case 分析与解决」）**：对实验 Case（signals 页 URL / 实验+token）深挖——买入记录/信号门链、前期 ticks、长票 1m/5m K 线、流动性阶段与参与结构（小额捆绑/等额簇/区块）；区分必须支付的成本与普遍/显著问题，**评估现有因子体系能否描述现象，不能则发起新因子创建**（`new_factor_code` + `newFactorSpec`），产出 `findings/case-*.json`+`case-analysis.json/.md` 并向 Lead 发起迭代；工具 `case-inspect.cjs`（182 只读） | 按需：`--case-url`/`--case`/`--task experiment_case_analysis`/Lead 指派 |
| `loop-live-supervisor` | **实盘监督员**：持续只读轮询当前 live 实验 trades → FIFO 回合归因检出已平仓损失票 → `loss_case_alert` 立即通知 Case 分析者与 Lead → 跟踪 Case 端到端闭环至 Boss 决策 | 持续（`live-supervisor.cjs --loop`） |
| `loop-live-ops` | 实盘健康只读监控 + 批准后执行 | 按需 |

- **团队 Lead（`loop-lead`，2026-12-20 用户裁定；v0.2.13 升为主动编排者）**：**总目标：优化交易策略直到达成目标，或者至少达到瓶颈，并制订下一个阶段的交易策略。** 向 Boss 汇报只是职责之一；核心是监控整个迭代进展、发现缺口/阻塞、按依赖唤起所需 Agent、通过消息总线/原生消息与 Agent 直接交互，**自己开启 A/B（派 `loop-ab-executor`）并汇总结果、持续迭代直到 `team-loop.cjs converged` 或记录瓶颈/最终结论**。Lead 输出 `lead/status.json`、`team/loop.json`（含 `nextActions[]` / `goalMetrics` / `bottleneck` / `nextStrategy` / `decisionsNeeded`）、`lead/brief.md` 与 `next-strategy.md`。
- **Agent 间交互（v0.2.13，2026-12-20 用户要求）**：
  - 原生通道：同会话内 `ListAgents` + `SendMessage` 直接互发（Lead ↔ analyst ↔ skeptic ↔ executor ↔ runner ↔ main）；
  - 文件总线：`node plugins/strategy-loop/scripts/team-bus.cjs <init|send|inbox|ack|ack-all|wait|thread|status> --run-dir <RUN_DIR>`（零 DB 零网络；消息原子落 `team/messages/<id>.json`，已读回执 `team/acks/<agent>.json`；`wait` 阻塞等待消息）；
  - 自治循环：`node plugins/strategy-loop/scripts/team-loop.cjs <init|tick|new-round|set-bottleneck|set-final|converged|status> --run-dir <RUN_DIR>` 读提案/裁决/A-B 产物，产出 `nextActions[]` 与 `convergence`；Lead 每阶段 `tick`、按 `nextActions` 发消息/派发，一轮结束 `new-round`，直到 `converged`；
  - **Agent 自己开启 A/B**：`skeptic_passed`（`autoApproveForAb=true`，依据用户裁定 A/B 是验证必经之路）→ Lead 发 `implement_request` 给 `loop-ab-executor` → executor 隔离分支实现/单测/推提案分支 → 发 `ab_request` 给 `loop-backtest-runner` → 五窗 A/B → 写 `ab/<id>.json` + `ab_result` 给 Lead/skeptic → post_ab → `approve_land` 决策/ `escalation` 给 Boss / `revise` 发 `rework_request` 继续迭代。每轮 3–5 个单变量 A/B。仅 `loop-ab-executor` 可写提案分支；改 main/合并/部署主包/实盘仍由主会话在 Boss 批准后执行。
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
- `--task regular|experiment_case_analysis|live_supervision|both`：任务类型；缺省 `regular`。
- `--task live_supervision` / 实盘监督：启动/承接实盘监督员闭环（`live-supervisor.cjs --loop` 持续轮询当前 live 实验 → 损失票 `loss_case_alert` → `loop-case-analyst` 端到端闭环 → Lead 汇报 Boss 决策）；见 `flow-live-supervision.md`。
- `--case-url <URL>` / `--case <expId>:<token>`（可重复）：触发任务类型 **「实验 Case 分析与解决」**——`loop-case-analyst` 分析实验 Case 的深入问题（区分必须支付的成本与普遍/显著问题），构建方案并经 skeptic + 五窗 A/B 落地；examples 见 `flow-experiment-case-analysis.md`。

## 每日流程

1. **五窗基线**：182 隔离工作树 checkout 当前 `origin/main` → 从基线模板克隆 5 条回测实验 → 写入最近 5×48h 窗口 → 回测 → 完整性三条检查 → `analyze-windows.cjs` 输出总体 / 逐窗 / 分 pointType / 漏斗 / 全因子扫描。
2. **双入口**：
   - **pointType 健康检查**：任何样本足够的类型出现 ROI / 胜率不佳或净额为负 → 自动进入该类型的因子过滤分析（扫描候选 + 机制审查）。
   - **金狗漏买扫描**：默认扫描最近两窗（可配为全部窗）的 `golden-dog-miss --deep`，优先看 B（门链拒）/ C（过门未成交）/ D4（重放命中未成交）。
3. **候选 → 提案**：先写机制再写数据；排除前视键 / 纯扫线 / 误伤大赢家 / 已否证方向；每轮选择 3–5 个最合理/潜在收益最大的提案做单变量五窗 A/B（`run.abRoundsPerRun`，避免流程过长）。
4. **A/B**：同提交、同窗口、同模板激活表；对照 vs 实验各五窗；`compare-ab.cjs` 生成逐窗对比、缩量、top5/大赢家误伤与完整性对象。
5. **决策与落定**：提案=待验证改进设想；**所有未 reject 的提案必须实现并跑五窗 A/B**（revise 修正后继续），A/B 通过后落定代码/台账/策略包，**最终上线实盘与否/上线哪些由 Boss 决策**；实盘进程默认不自动重启。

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
- **连续多轮（2026-12-21 用户裁定）**：pointType 改进任务可持续进行；一轮结束后若 KPI（w0 ROI）未达标且未达瓶颈/无阻塞/未达 maxIterationsPerRun，Lead 再次启动下一轮改进（`team-loop new-round` 清空上一轮 finalConclusion + 重新分析/提案/ab-plan/A/B；或开新 run），不需要 Boss 再次催促。`config.team.lead.continuousImprovement` 记录规则。
- **Lead 目标 / 近窗核心优先**（2026-12-20/21 用户裁定：pointType 改进任务 KPI=近窗尤其 w0 ROI（≥10% 达标、≥20% 理想；近窗胜率/交易次数为伴随指标/约束），可一定程度折损远窗；不得用远窗/全窗掩盖近窗退化）：`team.recentWindows`（缺省 `["w0","w1"]`）与 `autoDecision.recentWindowKeys` 一致——`analyze-windows.cjs` 候选 `recent` 段加权排序 ×2、近期弱类型优先纳入；`compare-ab.cjs` 输出 `recent` 聚合段；`decide.cjs` 近窗主护栏：`recent.deltaRoiPt ≥ minRecentDeltaRoiPt`（缺省 1pt）、近期改善窗数 ≥ `minRecentWindowsImproved`（缺省 2）、近期单窗回落 ≤ `maxRecentWindowRoiDropPt`（缺省 1.5pt）；允许近窗强、远窗弱但受远窗护栏约束（单远窗回落 ≤ `maxFarWindowRoiDropPt` 缺省 6pt、远窗平均 ΔROI ≥ `minFarWindowAvgDeltaRoiPt` 缺省 −4pt）；各 agent 与 reporter 均以近期窗口为主表头。

## 常规分析双轨（v0.2.15，2026-12-21 用户裁定）

- **Track A · 已有 pointType 改进**（`docs/agent-playbooks/flow-pointtype-improvement.md`）：每个 weak pointType / 被点名类型**同时派发**
  - A1 收紧（`loop-pointtype-analyst`）：全因子过滤扫描 → 新增门臂/收紧阈值/收紧判据；产出 `findings/pointtype-<type>.json`；
  - A2 误伤/放宽/拆门（`loop-pointtype-injury-analyst`）：`scripts/gate-injury-scan.cjs` 逐门/逐因子审计被拦信号反事实收益与近窗分布 → 放宽阈值/拆门/豁免候选；产出 `findings/gate-injury.json/.md` + `findings/pointtype-injury-<type>.json`。
  - 两子流程缺一不可；同一 pointType 的收紧与放宽/拆门不合并同一处理臂，独立 A/B 并列。
- **Track B · 金狗召回改进**（独立流程 `docs/agent-playbooks/flow-golden-dog-recall.md`，`loop-golden-dog-analyst`）：产出 `findings/golden-dog-recall-proposals.json` 两类：`new_point_type`（新 pointType 设计）与 `existing_gate_remove_or_relax`（拆/放宽已有门）；金狗只是发现入口，所有候选必须进入全局全信号池静态 + 全局五窗 A/B + 落定。
- 两轨候选统一由 Lead 合并 → skeptic pre_ab → `ab-plan.cjs` → `loop-ab-executor`/`loop-backtest-runner` 全局五窗 A/B → post_ab → 落定；报告分 Track A / Track B 两节。
- 配置：`team.tracks`；新增脚本 `scripts/gate-injury-scan.cjs`。

## 实验 Case 分析与解决任务（v0.2.20，2026-12-21 用户要求）

- **任务类型**：`experiment_case_analysis`（配置 `team.taskTypes.experimentCaseAnalysis`，owner `loop-case-analyst`，流程 `docs/agent-playbooks/flow-experiment-case-analysis.md`）。通过分析实验中的具体 Case 得到深入问题 → 区分**必须支付的成本**（单票噪声/正常止损/滑点税/大盘同跌/正确拦截等，不改并写 `noChangeReasons[]`）与**普遍/显著问题**（近窗 w0/w1 优先 + 全池同类样本重复出现 + 机制可解释 + 火帧可得 + 误伤反证）→ 候选（原子门控）→ Lead 走 skeptic pre_ab → ab-plan → 五窗 A/B → post_ab → 落定。
- **触发**：`--task experiment_case_analysis|both`、`--case-url <signals页URL>`（`/experiment/<expId>/signals#token=<addr>`）、`--case <expId>:<token>`，或 Lead 在常规分析中指派的 Case。
- **数据工具**：`scripts/case-inspect.cjs`（182 只读，service key）——给定 `--url`/`--case`/`--exp --token` 输出数据包：实验配置与策略包腿条件、全部 signals（含被拒信号的门链/因子实际值）、trades（买入记录+近似回合）、前期 ticks（`earlyTicks`）、1m/5m K 线、流动性阶段、参与结构（钱包/金额分档/等额簇/区块捆绑）、信号前后价格与 MFE/MAE；`--ticks-out` 可导出逐 tick JSONL。
- **两项必答问题（v0.2.23，2026-12-22 用户要求）**：每个 Case 必须回答——①`participationAssessment` **是否应该参与本代币的交易**：代币性质 `tokenNature`（流动性提供型/用户自然形成/二者结合/证据不足）+ 提供方 `providerProfile{capitalStrength 资金实力, pumpIntent 进一步拉盘意向, cheatingFlavor 作弊味道}` + 冷热与偏好（**倾向热门、强庄；避免砸盘、冷门**）+ 明确 `verdict: participate|avoid|conditional` + 对照实验实际（该买/错买/漏买/正确跳过）；②`pricePointAssessment` **是否有更好的买入点位与卖出点位**（应参与时）：`betterEntry` 更便宜买点基于什么规则、`betterExit` 更高卖点基于什么规则（`rules[]` 事前可算、fire/卖出时刻可得、带可观测条件/现有因子键/估计改善/误伤反证/verdict；`observedBetter` 事后更优价位只作衡量空间参照、严禁当规则）；规则需新因子走因子体系能力评估→`new_factor_code`，改进统一进 `improvementIdeas[]`/`candidates[]`。
- **因子体系能力评估与新因子创建发起（v0.2.21）**：分析 Case 时必须先判断现有因子体系是否有能力描述现象（`factorCapabilityAssessments[]`：穷尽 `getFactorKeys()` 全量键 + 火帧因子值 + 现有臂/判据，逐键说明 `covered` 与 `decision`）；能则复用现有键/现有键原子组合，不能则发起新因子创建——候选 `type:'new_factor_code'`、`direction:'new_factor'` + 完整 `newFactorSpec`（key/type/meaning/formula/writePoint/dataSource/stateRequirements/liveTwoStageFeeding/fireFrameAvailable/backtestParity/nullSemantics/existingFactorCoverage/performance/tests/whitelist/versionBumps/implementationFiles），登记 `newFactorRequests[]` 向 Lead 发起；skeptic pre_ab 审规格 → executor 隔离分支实现 FA 键+单测+白名单+版本 bump → 五窗 A/B → post_ab；`autoDecision.allowNewFactorCode` 默认 false，新因子不自动落定，需 Boss 裁定。
- **产出**：`cases/case-<token>.inspect.json`、`findings/case-<token>.json`、`findings/case-analysis.json/.md`（含 `factorCapabilityAssessments[]`/`newFactorRequests[]`）；候选 `source:'case_analysis'`、`track:'experiment_case_analysis'`、`subflow:'case_analysis'`（必填 `problemClass`/`caseRefs[]`/`prevalenceEvidence`/`mustPayCostAssessment`/`factorCapabilityAssessments[]`；新因子另填 `newFactorSpec`）。

## 实盘监督与损失票闭环（v0.2.24，2026-12-22 用户要求）

- **任务类型**：`live_supervision`（配置 `team.taskTypes.liveSupervision` / `team.liveSupervisor` / `team.optionalAgents.liveSupervisor`），owner `loop-live-supervisor`，coordinator `loop-lead`，analysisAgent `loop-case-analyst`，流程 `docs/agent-playbooks/flow-live-supervision.md`。
- **持续监督脚本**：`scripts/live-supervisor.cjs`（只读；`--once` / `--loop --interval-sec 1200`，默认 1200s（20 分钟）；自动发现唯一 running/initializing live 实验，`--exp <id>` 可显式指定）。拉取 `trades`（成功成交）→ 按代币 FIFO 回合归因（对齐 `ExperimentStatsService.calculateTokenPnL`）→ **已平仓且 pnlBnb<0 的回合 = 损失票**（未计 gas；`--loss-min-bnb`/`--loss-min-pct` 可过滤）→ `caseKey = loss-<exp8>-<token10>-<buyTradeId8>` 去重（`supervisor/state.json`）。
- **立即通知**：新损失票写 `supervisor/cases/<caseKey>.json`（caseRef/signalUrl/loss/round/tokenSummary/requiredFlow/lifecycle），并通过 team-bus 向 **`loop-case-analyst` 与 `loop-lead`** 发 `loss_case_alert`（priority=high；确定性消息 id 防重复）+ 追加 `supervisor/events.jsonl` / 更新 `supervisor/latest.json`。
- **Case 分析闭环（不停止在报告）**：`loop-case-analyst` 收到 `loss_case_alert` 后 182 只读跑 `case-inspect.cjs` 深挖 → 两项必答问题 + `factorCapabilityAssessments[]` → 区分必须支付成本（`noChangeReasons[]` 不改）vs 普遍/显著问题 → 系统性成立产出候选（一般是原子门臂）并 `proposal_ready` 推动 Lead 建提案 → `skeptic pre_ab` → `ab-plan.cjs` → `loop-ab-executor` 隔离实现+单测 → `loop-backtest-runner` 五窗 A/B → `post_ab` → 最终解决方案。
- **Lead 汇报 Boss**：Lead 跟踪并推动 Case 闭环直至最终方案（落定建议/不落/必须支付成本证据），写 `report.md`/`boss-acceptance.md` 并向 Boss 发 `escalation`/`final_conclusion`；**最终是否上线实盘/落定由 Boss 决策**（不自动部署/重启实盘）。监督员跟踪 `supervisor/cases/<caseKey>.json` 的 `lifecycle`，停滞时催办。

## 门控简单原则（v0.2.16，2026-12-21 用户裁定）

- 市场剧烈变化，门容易建但拆门麻烦：新门/放宽/判据必须保持简单——优先**单因子单阈值原子门（1 条件）**；必要复合最多「主条件 + 同一机制证据门」2 条件；**禁止多条件 OR 组合臂 / 一条臂多个独立理由**。多个独立有效条件拆成多条独立显式激活臂（可单独开关/拆除）。
- 配置 `team.gateSimplicity`（`maxConditionsPerArm:2`、`allowOrComposite:false`、`legacyCompositeArms:[]`）；`proposal-store.cjs` 导出 `assessGateSimplicity(proposal,cfg)`；skeptic pre_ab 对违规 `gate_too_complex`/`multi_or_composite` 须 `revise` 拆原子臂；Lead 不把违规候选送 A/B。P-7 6-OR `mm_early_bad_entry_quality` 已于 2026-12-21 行为等价拆为 6 条独立原子臂 `mm_early_wave_crowd` / `mm_early_first_block_pump` / `mm_early_weak_momentum` / `mm_early_never_dipped_floor` / `mm_early_low_block_net_buy` / `mm_early_holders_crowded`（legacy 清空，零复合门）；不再新增同类复合门。

## 每轮 A/B 回测方案规划（v0.2.14）

- Lead 每轮 A/B 前调用 `ab-plan.cjs` 生成 `ab/plan.json` / `ab/plan.md`：
  - 不同 pointType（且同改法类型）的提案合并为一个组合处理臂，按 pointType 拆解归因；**同 pointType 的提案绝不合并**；
  - 所有处理臂共享 1 套 5 窗对照（base-arms 未激活），不按提案重复跑对照；可选 `--reuse-baseline`（须证明行为等价并留版本/口径）；
  - 输出批次、总实验数、相对“每提案各开对照+处理”的节省条数与归因红线；5 提案示例从 30 条降为 20 条（combo 1 组 + 单提案 2 组 + 共享对照）。
- 配置：`team.abPlanning`（enabled/script/merge 规则/requirePerPointTypeAttribution）与 `team.lead.plansBacktestDesign=true`。

## 脚本

- `scripts/plan-windows.cjs`：纯本地窗口计算。
- `scripts/run-state.cjs`：run 状态管理（可续跑 / 审计）。
- `scripts/inspect-baseline.cjs`：182 只读预检（版本、模板、策略包、在跑回测）。
- `scripts/analyze-windows.cjs`：182 只读分析（基线摘要 + 分类型 + 全因子扫描 + 弱类型标记）。
- `scripts/compare-ab.cjs`：对照 / 实验五窗对比（产出 proposal.ab）。
- `scripts/decide.cjs`：auto 模式自动决策策略（纯函数）。
- `scripts/proposal-store.cjs`：提案状态机与形状校验（本地纯函数 + CLI）。
- `scripts/team-bus.cjs`：Agent 间文件消息总线（发送/收件/已读/等待/线程/状态；零 DB 零网络）。
- `scripts/team-loop.cjs`：自治迭代循环状态机（tick/nextActions/convergence/bottleneck/finalConclusion）。
- `scripts/ab-plan.cjs`：每轮 A/B 回测方案规划（跨互斥 pointType 合并 combo、同类型独立、共享对照、批次数/归因红线）。
- `scripts/gate-injury-scan.cjs`：Track A2 逐门/逐因子误伤审计（读 audit jsonl(.gz)，输出被拦信号/sole-multi/逐窗/反事实收益/误伤嫌疑分；纯文件零 DB）。
- `scripts/analyze-sell.cjs`：卖侧诊断（182 只读；卖飞/卖错/回吐/终末尖刺/回补）。
- `scripts/live-status.cjs`：实盘只读健康快照（182；进程锁 / DB live 行 / 日志尾部 / alerts）。
- `scripts/case-inspect.cjs`：实验 Case 数据包检查器（182 只读；买入记录/全部信号与门链/前期 ticks/1m/5m K 线/流动性阶段/参与结构/信号前后价格与 MFE/MAE）。
- `scripts/live-supervisor.cjs`：实盘监督员核心（只读；持续/单次轮询当前 live 实验 trades，FIFO 回合归因检出已平仓损失票，落 case packet 并通过 team-bus 发 `loss_case_alert` 通知 `loop-case-analyst` 与 `loop-lead`；纯函数可零 DB 单测）。

## 工具入口：Rust 默认（2026-12-25）

- **回测跑批器** `scripts/run-backtests-parallel.cjs` / `scripts/tmp-run-backtests-serial.sh` 默认 `ENGINE=rust`（`richer-cli backtest -e <id> --force`）；显式 `--engine=js` 或 `ENGINE=js` 回退原 JS 引擎。二进制 `RICHER_CLI_BIN`（次选 `RICHER_BIN`）→ `<WT>/rust/target/release/richer-cli`；缺失或源码比二进制新时自动在 WT 内离线构建（`cargo build --release --offline --locked --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli`，尊重 `CARGO`/`CARGO_TARGET_DIR`），失败 fail-loud 不静默回退。runner 打印 `git rev-parse HEAD` + 二进制 sha256 审计，done/summary 追加 `ENGINE=...`。
- **只读/确定性分析工具**默认转调 `richer-cli`（`--engine=js` 或 `RICHER_TOOL_ENGINE=js` 回退 JS；二进制/自动构建规则同上，共享 helper `scripts/lib/richer-tool-dispatch.cjs`）：`golden-dog-miss/run.mjs`（`golden-dog-miss`）、`cheat-detection/run.mjs`（`cheat-regression`：仅 `--list`/`--dry`/`--experiment --dry`；实时 Jev 的裸 run/`--add`/`--update-expect` 留 JS）、`scan-unknown-factor-conditions.cjs`（`scan-unknown-factors`）、`gmgn-token-forensics.cjs`（`gmgn-token-forensics`；`--fetch-miss` 留 JS）、`build-token-profiles.cjs`（`build-token-profiles`）、`build-wallet-profiles.cjs`（`build-wallet-profiles`）、`build-gmgn-wallet-profiles.cjs`（`build-gmgn-wallet-profiles`；`--commit` 留 JS）、`tmp-noconv-tokens.cjs`（`noconv-tokens`）、`tmp-noconv-exptypes.cjs`（`exp-types`）、`buy-point/build-set.mjs`（`buy-point build-set`）、`buy-point/build-set-signals.cjs`（`buy-point build-set-signals`）、`buy-point/run.mjs`（`buy-point run --dry`；非 dry 留 JS）。Rust 未覆盖的模式默认回落 JS 并在 stderr 明示 reason；显式指定 Rust 时 fail-loud exit 2。
- **写库/建行/改行/删行/部署工具（cleanup phase 2 起默认 Rust）**：`clone-experiment.cjs`→`clone-experiment`、`backtest-token-case.cjs`→`backtest-token-case`、`sync-case-collection.cjs`→`case-sync`、`deploy-trading-strategy.cjs`→`strategy deploy`（读 `config/strategy-packs/trading-standard-v1.json`）、`deploy-factor-generation-pack.cjs`→`strategy derive-pack`、`migrate-sell-debounce-legs.cjs`→`strategy migrate-debounce`、`exp-cleanup*.cjs`→`exp-cleanup{,-list,-archive,-delete,-readback}`、`tmp-mm-set-window.cjs`→`exp-window`、`build-sybil-clusters.cjs`/`build-machine-wallets-roster.cjs`/`scan-copy-trade-clusters.cjs`→同名子命令；`--engine=js` / `RICHER_TOOL_ENGINE=js` 回退 JS。完整映射/残余见 `docs/rust-migration/gates/rust-cleanup-phase2-report.md`。
- **未切工具（仍 JS）**：`tmp-round-pnl.cjs`、`tmp-sell-arrival-timeline.cjs`、`plugins/strategy-loop/scripts/analyze-windows.cjs` / `analyze-sell.cjs` / `case-inspect.cjs` / `golden-block-scan.cjs` / `golden-shape-scan.cjs` / `live-status.cjs` / `live-supervisor.cjs` / `inspect-baseline.cjs`（直接 JS DB 查询，无等价 Rust CLI）。完整映射、182 预构建与残余见 `docs/rust-migration/gates/agent-team-rust-tools-switch-report.md`。
- **旧 JS 单测归档（cleanup phase 2）**：473 个旧 `test/_test_*.cjs` 已移入 `legacy/js/test/`（冻结 oracle；`test/` 仅留 Rust parity/切换 + Agent Team 核心测试，见 `test/README.md`）；`test-runner.cjs` 默认扫 `test/`，`--legacy` 扫 `legacy/js/test/`（相对路径需 tag/路径恢复）；`npm test` 已改为 Rust cargo 测试。

## 纪律

完整方法论与红线见 `docs/链上量化交易方法论.md` 与插件内 `skills/daily/SKILL.md` / `references/runbook.md`。要点：

- 所有重查询 / 回测只在远程 182 跑；本地只做轻量脚本与文件编辑。
- 静态扫描只是候选线索；决策依据必须来自引擎级五窗同窗单变量 A/B + 完整性三条全 0。
- 绝不删除有数据的实验；绝不改策略定义绕过实现困难；绝不加兜底掩盖问题。
- 未授权不操作实盘 / 不自动重启实盘。


## 误伤/放宽分析的近窗与交易量原则（v0.2.22，2026-12-21 用户补充）

- **误伤/放宽/拆门分析（Track A2）同样以近窗（w0 最高优先、w1 次之）为主判据，并同时关注近窗交易次数/释放交易量**——近窗交易数太少意味着跑起来的策略盈利很低。
- 放宽候选必须报告：近窗（w0/w1）被释放信号数、预计成交数增量、近窗 ROI/胜率变化、逐窗释放分布。
- **接受“近窗交易量更大、远窗略折损”的放宽**：只要近窗 ROI/胜率不恶化且远窗满足“不要太差”护栏（`maxFarWindowRoiDropPt=6` / `minFarWindowAvgDeltaRoiPt=-4`），不得仅因远窗略弱否决；禁止靠过窄门把近窗交易次数压得过低来换 ROI（`recent_trade_count_collapse`）。
