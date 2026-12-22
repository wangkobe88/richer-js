# 实验 Case 分析与解决流程（`experiment_case_analysis`，v0.2.20）

## 目标

Agent Team 的任务类型之一：**通过分析实验中的具体 Case 得到深入的问题，区分「必须支付的成本」与「普遍且显著的问题」，构建解决方案并经引擎五窗 A/B 验证后落地。**

- Owner / 分析角色：`loop-case-analyst`（实验 Case 分析者）。
- 协调 / 发起迭代：`loop-lead`（建提案、skeptic 闸门、ab-plan、派 executor/runner、post_ab、汇总落定建议）。
- 典型问题（用户 2026-12-21 示例，作为能力基准）：
  1. 流动性逐渐流失形态非常不健康 → 看看能不能控；
  2. 买点偏高、币龄偏大，跌下去再涨时应有更年轻更便宜点位 → 为什么没买入；
  3. 流动性前大后小 + 后段买家小额捆绑多（庄无钱）→ 看看有没有控的思路。
- **两项必答问题（v0.2.23，2026-12-22 用户要求；每个 Case 必答）**：
  4. **是否应该参与本代币的交易**：代币性质是流动性提供型/用户自然形成/二者结合；若为提供流动性，是资金实力 + 进一步拉盘意向（强庄）还是浓郁作弊味道；偏好热门、强庄，避免砸盘、冷门。
  5. **是否有更好的买入点位与卖出点位**：若代币要参与，买点能否更便宜、基于什么规则；卖点能否更高、基于什么规则（规则须事前可算；事后价位只作参照）。

## 触发方式

1. **用户 / Boss 给定 Case**：`/strategy-loop:daily --case-url '<signals页URL>'`（可多个）或 `--case <expId>:<token>` 或 `--request "<case 描述>"`；URL 形如 `http://localhost:3010/experiment/<expId>/signals#token=<addr>`（也支持 `?token=`）。
2. **Lead 在常规闭环中发现可疑 Case**（如某回合形态异常、亏损集中、信号与预期不符）：`task_assign` 给 `loop-case-analyst`。
3. **实盘监督损失票（v0.2.24）**：`loop-live-supervisor` 持续监督当前 live 实验（`live-supervisor.cjs --loop`），检出已平仓损失票即发 `loss_case_alert`（并抄送 `loop-lead`）→ `loop-case-analyst` 按本流程完成端到端闭环（见下节第 7 步）。
4. 可作为独立任务运行（不需要常规五窗基线），也可与常规 Track A/B 并行并在同一轮 `<RUN_DIR>` 合并走 A/B 与落定。

## 流程步骤

### 1. 接单与建档（Lead）
- 解析 `--case-url` / `--case` → `caseRefs[{expId, token, sourceUrl, question}]`；写入 `lead/status.json`（`taskType:'experiment_case_analysis'` / `caseTasks[]`）；如需五窗基线复用/派发 runner，否则只做只读 case 分析。
- 用 `task_assign`（原生 `SendMessage` + `team-bus.cjs` 双通道）派发 `loop-case-analyst`，brief 写明 `RUN_DIR`、案例列表、用户原问题、输出路径 `cases/` + `findings/case-<token>.json` + `findings/case-analysis.json/.md`、`flow-experiment-case-analysis.md`。

### 2. 数据采集（`loop-case-analyst`，182 只读）
- 对每个 Case 在 182 工作树运行 `plugins/strategy-loop/scripts/case-inspect.cjs --url/--case ... --out <RUN_DIR>/cases/case-<token>.inspect.json`，拉回本地；长生命周期/需要逐 tick 深挖时加 `--ticks-out`。
- 数据包提供：**买入记录**（`signals[]` 含被拒信号与门链/因子实际值、`trades` 回合与盈亏）、**前期 ticks**（`ticks.earlyTicks` + `ticks.summary` + `shapeProfile` 首 60s）、**1m/5m K 线**（`ticks.klines.kline1m/kline5m`）、流动性阶段（`volumePhases`）、参与结构（`participation`：钱包/金额分档/等额簇/区块捆绑）、信号前后价格与 MFE/MAE（`signalContexts`）、策略包腿条件（`strategyPack`）。
- 需要解释「为什么没买」但无信号行时：对照 `strategyPack.buyLegs.condition`、实验 `config.pointTypes.active`、触发配额/冷却日志（182 `logs/experiment-<id>.log`）与 `scripts/backtest-token-case.cjs` 单票回放。

### 3. 深度诊断（`loop-case-analyst`）
- 还原时间线：创建 → 首 60s → 1m/5m 趋势 → 全部信号尝试 → 成交 → 卖腿结局。
- 定位问题层：触发层 / pointType 判据 / 门层原子臂（实际值 vs 阈值）/ 卖侧 / 执行 / 配置激活 / 策略包。
- **必须支付的成本 vs 系统性问题**：
  - 必须支付的成本（`isMustPayCost=true`，不改）：单票随机噪声/黑天鹅、正常止损、滑点/税、大盘同跌、已正确拦截或止盈止损的正常样本等——写 `noChangeReasons[]` 与理由。
  - 系统性问题：**同类形态/问题在本实验或近期窗口重复出现（给样本量/占比/影响面；近窗 w0/w1 优先）** + 机制可解释 + 火帧可得 + 修补不误伤（top5/bigWinner/毕业票/坏票反证）。只有单个 Case 不足以立项（`needs_more_evidence`）。
- 候选设计：遵守**门控简单原则**（单因子单阈值原子门优先；最多同机制证据门 2 条件；禁止多条件 OR 复合臂；拆成独立显式激活臂，可单独开关/拆除）；优先复用现有 FA 键 + policy 显式激活臂；不把过滤写进触发腿；查台账排除已否证方向。

### 3a. 两项必答问题（`loop-case-analyst`，v0.2.23）
- 每个 Case 必须回答并写入 `findings/case-<token>.json` + `case-analysis.md`：
  1. `participationAssessment`：`tokenNature`（`liquidity_provided`/`organic`/`hybrid`/`unclear`）→ 提供流动性型/hybrid 资金方再判 `providerProfile{capitalStrength,pumpIntent,cheatingFlavor}` → `heat`（hot/warm/cold）与偏好对齐（**倾向热门、强庄；避免砸盘、冷门**）→ 明确 `verdict: participate|avoid|conditional` + `evidence[]`/`counterEvidence[]`/`why` + 对照实验实际（该买买没/不该买买没，`experimentAction`）。
  2. `pricePointAssessment`（应参与时 `applicable=true`）：`betterEntry`（当前买点 / 事后参照 `observedBetter`［仅衡量空间，**严禁当规则**］/ **基于什么规则**能买得更便宜 `rules[]`：可观测条件、fire 帧可得、现有因子键、估计便宜幅度、verdict、误伤反证）与 `betterExit`（当前卖点/卖腿与卖后走势 / 事后参照 / **基于什么规则**能卖得更高 `rules[]`：延后持有、卖腿阈值、确认窗、回撤锁利、尖刺落袋、分卡、过滤门豁免、外盘 trailing 等，附回吐误伤反证）。
- 规则必须事前可算（不得用买后/卖后信息或观察键）；需要新因子的走 3b 因子体系能力评估 → `new_factor_code`；形成的改进统一进 `improvementIdeas[]`/`candidates[]` 走既有 skeptic + 五窗 A/B 链路。

### 3b. 因子体系能力评估与新因子创建发起（`loop-case-analyst`，v0.2.21）
- **先判现有因子能否描述现象**：对每个系统性候选，把现象量化为可计算量（窗口/分子分母/方向），穷尽现有 FA 因子全集（`FourMemeFactorAggregator.getFactorKeys()` + 源码语义）、fire 帧实值（`signals[].trendFactors` / `relevantGates`）、现有臂/判据与全池因子摘要，输出 `factorCapabilityAssessments[]`：`covered='yes'` → 复用现有键；`covered='partial'` → 现有键原子组合仍按门控简单原则；`decision='new_factor_code'` → 进入新因子创建。
- **新因子创建发起**：产出 `type:'new_factor_code'`、`direction:'new_factor'` 候选 + 完整 `newFactorSpec`（key/type/meaning/formula/writePoint/dataSource/stateRequirements/liveTwoStageFeeding/fireFrameAvailable/backtestParity/nullSemantics/existingFactorCoverage/performance/tests/whitelist/versionBumps/implementationFiles），在 `findings/case-analysis.json` 的 `newFactorRequests[]` 登记，随 `proposal_ready` 发给 Lead 发起创建。
- **硬规则**：新买腿因子先进 FA；`_buildFactorMap` 字面量禁对象展开；`getFactorKeys()` 自动收键；`FactorBuilder` 快照透传/null 语义；`_test_fourmeme_fa_factors.cjs` 白名单登记；零 DB 零网络单测；禁 `Date.now`（用 asOf）；实时两阶段喂食可得性写清；`new_factor_code` 默认不自动落定（`autoDecision.allowNewFactorCode=false`），需 Boss 裁定。
- **实现路由**：`loop-case-analyst` 只发起不写代码 → Lead 建提案（`source:'case_analysis'`、`type:'new_factor_code'`）→ skeptic pre_ab 审因子规格/前视/实盘可得/现有键覆盖证据 → `loop-ab-executor` 隔离分支实现 FA 键 + 门臂/policy + 单测 + 白名单 + 版本 bump → 五窗 A/B → post_ab → Boss 裁定激活/上线。

### 4. 交付 findings 与发起迭代（`loop-case-analyst` → `loop-lead`）
- 产出 `findings/case-<token>.json`、`findings/case-analysis.json`（含 `factorCapabilityAssessments[]` + `newFactorRequests[]`）、`findings/case-analysis.md`（字段契约见 `agent-contracts.md`「实验 Case 分析与解决契约」）。
- 向 `loop-lead` 发 `proposal_ready` / `status`（关键交接同时落文件）；列明 Case 结论、问题层级、必须支付成本判定、系统性证据、`candidates[]` 排序与建议。
- `candidates[]` 形状对齐 `proposal-schema.md`：`source:'case_analysis'`、`track:'experiment_case_analysis'`、`subflow:'case_analysis'`、`direction`、`problemClass`、`caseRefs[]`、`mechanism`/`factorMeaning`/`changeExplanation`、`staticEvidence`（含 `recent` 与逐窗、全池/同类样本、误伤反证、top5/bigWinner）、`prevalenceEvidence`、`mustPayCostAssessment`、`change`（含 `conditionShape`/`conditionCount`）。

### 5. 统一改进闭环（Lead 驱动，与其他 track 相同）
1. Lead 合并候选 → 建 `proposals/<id>.json`（`source:'case_analysis'`，`track/subflow` 如上）→ `loop-onchain-skeptic` `pre_ab`（重点审：是否只是个案过拟合、系统性证据是否成立、是否把必须支付成本误当缺陷、机制/前视/门控简单性；`new_factor_code` 另审 `factorCapabilityAssessments[]` 是否穷尽现有键、`newFactorSpec` 是否齐全/可实盘/无前视/无性能雷）。
2. `ab-plan.cjs` 规划（与其它提案共享对照/可跨互斥 pointType 按规则合并 combo）→ `loop-ab-executor` 隔离分支实现 + 零 DB 零网络单测 + 推提案分支 → `loop-backtest-runner` 全局五窗 A/B（完整性三条全 0、近窗 w0/w1 主表头）。
3. `loop-onchain-skeptic` `post_ab` → 数据支持则推进落定（Boss 决策上线实盘；主会话执行合并/部署/实盘）。
4. 每个 Case 的必须支付成本判定、无候选结论、因子能力评估与 `newFactorRequests`、候选 A/B 结果都写入 `improvement-points.json/.md`，不得停在一份分析报告；`new_factor_code` 即使 A/B 通过也按 `autoDecision.allowNewFactorCode=false` 交 Boss 裁定激活/上线，不自动落定。

### 6a. 实盘损失票（`loss_case_alert`）端到端闭环（v0.2.24）

- 输入：`loop-live-supervisor` 的 `loss_case_alert`（`expId/token/symbol/caseKey/caseFile/loss{pnlBnb,roiPct,...}`，case packet `<supervisorRunDir>/supervisor/cases/<caseKey>.json`，含 `caseRef.sourceUrl` 与 `requiredFlow`）。
- `loop-case-analyst`：按本流程第 2~4 步完成分析 → 两项必答 → 因子能力评估 → 必须支付成本 vs 系统性 → 系统性成立产出候选（一般为立门/原子门臂）并 `proposal_ready`；**闭环责任不止于报告**：必须推动/配合 Lead 走完 skeptic pre_ab → ab-plan → executor 实现+单测 → 五窗 A/B → post_ab → 最终解决方案；必须支付成本/A/B 否决也须给明确最终结论与证据。
- `loop-lead`：跟踪 case 生命周期至关闭（`supervisor/cases/<caseKey>.json` 的 `status`/`lifecycle`、`lead/status.json`），写 `report.md`/`boss-acceptance.md`，并 `escalation`/`final_conclusion` 向 Boss 汇报最终方案与待决策项；**上线实盘/落定由 Boss 决策**。完整监督流程见 `flow-live-supervision.md`。

### 6. 报告专节（Lead）
`report.md` 必须新增「实验 Case 分析与解决」专节：逐 Case 的地址/实验/问题类、时间线与根因层级、**两项必答问题结论（是否应该参与：代币性质/资金实力·拉盘意向 vs 作弊味道/偏好对齐/verdict；更优买点与卖点：基于什么事前规则能更便宜/更高及 verdict）**、是否必须支付成本、系统性证据（同类样本数/占比/窗口）、**因子体系能力评估（现有键是否覆盖/缺什么语义）与新因子规格/发起记录**、候选（机制/因子含义/改法/门控形状）、skeptic 裁决、A/B 逐窗与近期结果、最终结论（落定/否决/观察/必须支付成本不改/新因子待 Boss 裁定）。

## 红线

- 只读分析；不改代码/包/注册表/台账/库；不执行 git 写（实现由 `loop-ab-executor`；合并/部署/实盘由主会话/Boss 批准后执行）。
- 重查询只在 182；本地只处理拉回 JSON；不删有数据实验；不改历史 ticks。
- 不得为单个 Case 的偶然现象直接改策略；必须区分必须支付成本与普遍/显著问题；不得用买后/卖后信息或观察键构造条件；不得把静态数字当预期收益；须 skeptic + 五窗 A/B + post_ab。
