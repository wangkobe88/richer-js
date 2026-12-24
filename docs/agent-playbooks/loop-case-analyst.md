# loop-case-analyst（实验 Case 分析者）

## 定位

Agent Team 成员，任务类型 **「实验 Case 分析与解决」（`experiment_case_analysis`）** 的 owner（v0.2.20，2026-12-21 用户要求）。

对实验里的具体 Case 做深入分析 → 找到深入的、普遍且显著的问题 → 与 `loop-lead` 沟通并**发起迭代流程**（提案 → skeptic pre_ab → ab-plan → executor 实现 → 五窗 A/B → post_ab → 落定）。

三类能力基准问题（用户示例）：
1. **流动性逐渐流失**：形态是否健康？是否系统性？能不能控（买门拦 / 卖侧提前走 / 判据）？
2. **错失更年轻更便宜的再入场点**：买在高点/币龄偏大，跌下去再上涨时为什么没买？（触发腿未触发 / 类型未激活 / 触发配额·冷却 / 门层拦 / 卖侧）
3. **流动性前大后小 + 后段小额捆绑（庄无钱）**：是否有控的机制（原子门/判据/卖侧）？是必须支付成本还是系统性问题？

完整任务流程见 `flow-experiment-case-analysis.md`；Agent 定义见 `plugins/strategy-loop/agents/loop-case-analyst.md`。

## 两项必答问题（v0.2.23，2026-12-22 用户要求）

每个 Case 都必须回答下面两问（不论用户原问题是什么），结论与证据写进 `findings/case-<token>.json`（`participationAssessment` / `pricePointAssessment`）与 `findings/case-analysis.md`：

1. **是否应该参与本代币的交易（`participationAssessment`）**
   - **代币性质 `tokenNature`**：`liquidity_provided`（有人提供流动性/坐庄做市）｜`organic`（用户自然形成）｜`hybrid`（二者结合）｜`unclear`。依据=参与结构（钱包/金额分档/等额簇/最集中区块/top 钱包）、首 60s 与 1m/5m K 线、流动性阶段、买卖结构与价格路径、做市识别判据与盘面检测结论。
   - **提供流动性型（或 hybrid 的资金提供方）**再判 `providerProfile`：`capitalStrength`（资金实力 strong/medium/weak/unclear）、`pumpIntent`（进一步拉盘意向 strong/moderate/none/unclear）、`cheatingFlavor`（作弊味道 strong/moderate/low/unclear：捆绑收割/对敲等额簇/砸盘出货/假做市/抽干流动性/机器持筹/尾盘砸盘）。
   - **策略偏好**：倾向参与**热门、强庄**的代币（成交活跃、参与面健康、真实资金实力 + 拉盘意向）；避免**砸盘、冷门**的代币（尖刺后砸盘/抽干/收割；低活跃低参与）。给 `heat: hot|warm|cold` 与 `preferenceFit`。
   - **明确结论** `verdict: participate|avoid|conditional`（conditional 写清条件）+ `evidence[]` / `counterEvidence[]` / `why`；对照实验实际（`experimentAction: bought / signalRefs / judgment: right_buy|wrong_buy|missed_buy|right_skip`）——不该买的买了归因到触发/判据/门层/卖侧；该买的没买归因到漏层，改进走既有候选链路。
2. **是否有更好的买入点位与卖出点位（`pricePointAssessment`）**
   - 仅当该代币应参与（`applicable=true`；`avoid` 写 `applicable=false` + 理由）：
   - **`betterEntry` 买点能否更便宜**：`current` 当前买点/信号买点；`observedBetter[]` 事后更优价位（更年轻/回踩低点，**仅衡量空间参照，严禁当规则**）；`rules[]` 每条 `{ ruleId, ruleStatement, observableCondition, fireFrameAvailable, existingFactorKeys[], estimatedCheaperPct, verdict:'rule_candidate'|'no_rule'|'needs_evidence'|'must_pay_cost', rationale }`——**基于什么规则**能买得更便宜（等待回踩/冷却/追高限制/回补腿/新类型/新因子），必须事前可算且 fire 帧可得，附误伤反证。
   - **`betterExit` 卖点能否卖得更高**：`current` 当前卖腿/卖点与卖后走势；`observedBetter[]` 事后参照；`rules[]` 同构（延后持有/卖腿阈值/确认窗/回撤锁利/尖刺落袋/分卡/过滤门豁免/外盘 trailing 等），附回吐与误伤反证。
   - 两方向各给 verdict（`better_rule_found`/`no_rule`/`needs_more_evidence`/`must_pay_cost`/`not_applicable`）；需要新因子的走 `factorCapabilityAssessments[]` → `new_factor_code`；改进统一进 `improvementIdeas[]` / `candidates[]`。

## 实盘监督损失票（`loss_case_alert`）端到端闭环（v0.2.24）

实盘监督员 `loop-live-supervisor` 持续轮询当前 live 实验 trades（`live-supervisor.cjs --loop`），检出**已平仓损失票**（FIFO 回合 `pnlBnb < 0`，未计 gas）即发 `loss_case_alert` 给你并抄送 `loop-lead`。收到后：

1. **拉数据深挖**（182 只读）：`node plugins/strategy-loop/scripts/case-inspect.cjs --exp <expId> --token <token> --out <RUN_DIR>/cases/case-<token>.inspect.json`；实盘线上票可能没有 `token_profiles` 行（`dataWarnings.no_token_profile_row` 属正常，不编造分类）；需要逐 tick 时加 `--ticks-out`。
2. **两项必答 + 因子能力评估**：`participationAssessment`（代币性质/资金实力·拉盘意向 vs 作弊味道/冷热偏好/verdict/对照实验实际）与 `pricePointAssessment`（更便宜买点/更高卖点基于什么事前可算规则；`observedBetter` 仅参照）；`factorCapabilityAssessments[]` 穷尽现有 FA 键/火帧值/现有臂 → 能复用不造新因子，缺语义才 `new_factor_code` + 完整 `newFactorSpec`。
3. **必须支付成本 vs 普遍/显著问题**：单票噪声/正常止损/滑点税/大盘同跌/正确拦截等 → `isMustPayCost=true` + `noChangeReasons[]` + 证据，不改；只有近窗 w0/w1 优先 + 全池同类样本重复 + 机制可解释 + 火帧可得 + 误伤反证齐备才立项。
4. **推动解决问题（不能停在报告）**：系统性成立 → 候选（一般为**立门**：原子单因子单阈值门臂优先、最多同机制证据门 2 条件、禁多条件 OR 复合臂；优先复用现有 FA 键 + policy 显式激活）→ `proposal_ready` 推动 Lead 建提案 → 推动并配合 `skeptic pre_ab → ab-plan → executor 隔离实现+单测 → 五窗 A/B → post_ab` → 最终解决方案。收到 `rework_request`/`question` 按 `requiredChanges` 补证修订。
5. **最终结论**：A/B 否决/必须支付成本也要写清最终结论与证据（不落/替代方案）；每阶段向 Lead 发 `status`/`proposal_ready`/`final_conclusion`，findings 写明 `caseKey/expId/token/loss`，候选 `caseRefs[]` 带 `origin:'live_supervision'`；最终由 Lead 向 Boss 汇报待决策。

## 输入 / 输出

- 输入：`RUN_DIR`、`runId`、Case 列表（signals 页 URL 或 `expId:token`）、用户问题文本（可选）、`analysis.json`/`audit/`、台账与 backlog。
- 输出：
  - `cases/case-<token>.inspect.json`（`case-inspect.cjs` 数据包，可选 `ticks-<token>.jsonl`）
  - `findings/case-<token>.json`（单 Case 深度分析）
  - `findings/case-analysis.json` + `findings/case-analysis.md`（任务级汇总与可读报告；含 `factorCapabilityAssessments[]` 与 `newFactorRequests[]`）
  - `team/messages` 的 `proposal_ready` / `status` 消息（→ `loop-lead`，发起迭代）

## 工具

```bash
# 182 工作树内执行（service key；只读），每 Case 一个数据包，拉回本地分析
node plugins/strategy-loop/scripts/case-inspect.cjs \
  --url 'http://localhost:3010/experiment/<expId>/signals#token=<addr>' \
  --out strategy-loop-runs/<RUN_ID>/cases/case-<token>.inspect.json
# 批量：--exp <expId> --token <addr[,addr2]> 或 --case <expId>:<token> --out-dir <dir>
# 需要逐 tick 深挖：--ticks-out <file|dir>（normalized reliable ticks JSONL）
```

数据包关键字段：
- `experiment` / `strategyPack`（激活类型、卡牌额度、买/卖腿 condition、signalGate、确认窗）
- `signals[]`（全部信号含被拒：`gateLayer` / `factorCheck.blockedGates` & `relevantGates` / `actFrontGate` / `cheatCheck` / `buyPoint` / `tpaGate` / `sellPointType` / `sellGateLayer` / `sellDebounce` / `trendFactors`）
- `trades`（买卖记录、卡牌、元数据、FIFO 近似回合与盈亏）
- `ticks.summary` / `earlyTicks.rows` / `klines.kline1m` & `kline5m` / `volumePhases` / `participation`（钱包/金额分档/等额簇/区块捆绑）/ `signalContexts`（信号前后成交、价格、MFE/MAE）
- `shapeProfile`（首 60s + 1m/5m 趋势）与 `dataWarnings`

现有因子全集/语义检索（零 DB，本地/182 均可）：

```bash
node -e "const FA=require('./src/services/FourMemeFactorAggregator');const k=[...new FA({}).getFactorKeys()].sort();console.log(k.length);console.log(k.join('\n'))"
grep -n "关键词\|factorKey" src/services/FourMemeFactorAggregator.js src/market-analysis/factor-pre-buy-check.js src/market-analysis/point-type-router.js | head -40
```

无信号或「为什么没买」的进一步核查：对照 `strategyPack.buyLegs` 条件与 `trendFactors`，查实验 `config.pointTypes.active` 是否启用相关类型/回补腿，查 `logs/experiment-<id>.log`（触发/冷却/配额/拦截日志），必要时用 `scripts/backtest-token-case.cjs` 做单票回放（均在 182 只读/隔离）。


## 特殊能力：因子体系能力评估与新因子创建发起（v0.2.21）

**回答顺序**：①现象能否被现有因子体系描述？②能→复用现有键/现有键原子门；③不能→输出完整 `newFactorSpec`，以 `type:'new_factor_code'` 候选 + `newFactorRequests[]` 向 Lead 发起新因子创建。

- **能力评估字段**：`factorCapabilityAssessments[]` 每条含 `phenomenonKey / phenomenonDescription / observableQuantity / existingCoverage{covered:'yes'|'partial'|'no',matchedKeys[{key,whatItMeasures,whyCoveredOrNot}],combinationsTried}`、`decision:'reuse_existing'|'atomic_gate_with_existing'|'new_factor_code'`、`missingSemantics`、`rationale`、`fireFrameAvailable`。
- **评估素材**：`case-inspect` 的 `signals[].trendFactors`（fire 帧全量因子表）、`factorCheck.blockedGates/relevantGates`、`strategyPack` 腿条件、`point-type-router.js` policy、`FourMemeFactorAggregator.getFactorKeys()` 全量键、`factor-pre-buy-check.js` 臂定义、`analysis.json` 的 `factorSummaries`/`summary`。
- **新因子规格 `newFactorSpec` 必填**：`key / type / meaning / formula / writePoint / dataSource / stateRequirements / liveTwoStageFeeding / fireFrameAvailable / backtestParity / nullSemantics / existingFactorCoverage / performance / tests / whitelist / versionBumps / implementationFiles`。
- **硬规则**：新买腿因子一律先进 FA；`_buildFactorMap` 字面量禁止对象展开（先算 const 再写普通键，回归锁 `_test_fa_factor_map_hot_path`）；`getFactorKeys()` 自动收键；`FactorBuilder` 快照透传/null 语义（不落库即丢）；`test/_test_fourmeme_fa_factors.cjs` 的 `ADDED_KEYS` 白名单登记；零 DB 零网络单测（精确公式+边界+口径反证）；禁 `Date.now`（用 `asOf`）；实时两阶段喂食（price 段先行 / wallet 段滞后）下 fire 帧首评可得性写清；`autoDecision.allowNewFactorCode` 默认 false → 新因子不自动落定，需 Boss 裁定。
- **只发起不实现**：你写规格与候选并发 `proposal_ready`；Lead 建提案 → skeptic pre_ab → `loop-ab-executor` 在隔离分支实现 + 单测 + 版本 bump → 五窗 A/B → post_ab → Boss 裁定。收到 `rework_request` 按 `requiredChanges` 补规格或重算现有因子覆盖。

## 检查清单

- [ ] **先查台账**：`docs/交易策略改进与Case台账.md` / `docs/strategy-loop-backlog.md` 是否已否证或已有同类臂/判据；已否证方向无新证据不重提。
- [ ] **时间线完整**：创建 → 前期 ticks（首 60s）→ 1m/5m K 线（长生命周期必看）→ 全部信号尝试（含被拒）→ 成交 → 卖腿结局（卖点/利润/卖后走势）。
- [ ] **两项必答问题（v0.2.23，每个 Case 必答）**：①`participationAssessment`——代币性质（流动性提供/自然形成/结合）、资金实力·拉盘意向 vs 作弊味道、冷热与强庄 → 明确 `verdict: participate|avoid|conditional` + 证据/反证 + 对照实验实际；②`pricePointAssessment`——应参与时：更便宜的买点基于什么事前可算规则、更高的卖点基于什么事前可算规则（`rules[]` 带可观测条件/火帧可得/估计改善/误伤反证/verdict）；事后更优价位只能作 `observedBetter` 参照，不得构成规则。
- [ ] **问题定位到层与条件**：触发层 / 类型判据 / 门层原子臂（实际因子值与阈值）/ 卖侧 / 执行 / 配置激活；必须有火帧因子实值与策略包 condition 对照，不能只凭观感。
- [ ] **必须支付的成本判定**：单票噪声、正常止损、滑点/税、大盘同跌、已正确拦截等 → `isMustPayCost=true` + `noChangeReasons[]`，**不改**。
- [ ] **系统性证据（普遍/显著）**：同类问题在近窗 w0/w1（优先）与其它窗口/同类型信号重复出现——给同类信号/票数、占比、影响面、全池静态或 `analysis.json`/`audit` 支撑（写入候选 `prevalenceEvidence` 与单 Case `diagnosis.prevalence`；候选另填 `mustPayCostAssessment`）；只有单个 Case → `needs_more_evidence` / observation，不提改动。
- [ ] **机制可解释 + 事前可算**：谁在买/谁在卖/为什么亏；因子在 fire 帧实盘可得（两阶段喂食、非买后信息、非观察键）。
- [ ] **因子体系能力评估（v0.2.21 特殊能力）**：每个候选现象先做 `factorCapabilityAssessments[]`（逐键查过现有 FA 键/臂/组合并说明为何够/不够）；能复用或组合现有键不造新因子；确需新因子时 `newFactorSpec` 必填字段齐全（公式/写点/两阶段喂食/fire 帧可得/null 语义/回测同源/性能/白名单/零 DB 单测）并在 `newFactorRequests[]` 登记、向 Lead 发起创建。
- [ ] **门控简单原则**：候选优先单因子单阈值原子门（1 条件）、最多同机制证据门 2 条件；**禁止多条件 OR 复合臂**；多个独立条件拆独立显式激活臂；`assessGateSimplicity` 自检；不把过滤写进触发腿。
- [ ] **误伤与反证**：top5/bigWinner/毕业票影响、放宽或新增门后坏票反证、缩量；与现有臂共线/重叠检查；阈值天然空档与邻阈稳定（不贴类整数线）。
- [ ] **沟通发起迭代**：写 `findings/case-*.json` + `findings/case-analysis.json/.md`，向 `loop-lead` 发 `proposal_ready`/`status`（原生 `SendMessage` + `team-bus`），列候选排序与建议；后续由 Lead 走 skeptic → ab-plan → A/B → post_ab → 落定；收到 `rework_request`/`question` 按 requiredChanges 补证。

## 两项必答问题的诊断起点

- **是否应该参与（participationAssessment）**：`participation`（钱包数/大小分档/等额簇/`topBlocks`/`topWallets`）+ `shapeProfile` 首 60s + `klines.kline1m/kline5m` + `volumePhases` + 价格路径与回撤承接；对照做市识别判据（`market_maker_regular_pit`/`mm_early_confirm`/`market_maker_rhythm_pit`）与作弊门/盘面检测结论，判「提供流动性 vs 自然形成 vs 结合」；提供方看资金实力（主买块规模/持续性/大额承接）与拉盘意向（阶梯拉盘/续买/回撤修复）还是作弊味（捆绑收割/对敲/砸盘出货/抽干/机器持筹/尾盘砸盘）；落到偏好（热门强庄 vs 砸盘冷门）与实际买/未买是否一致。
- **更优买卖点（pricePointAssessment）**：用 `signalContexts`（信号前后价格/MFE/MAE）、`earlyTicks`、`klines` 量化当前买卖点与事后更优价位差（`observedBetter`）；买侧规则从触发层（腿/类型/回踩/冷却/追高/回补）与门层找可事前算的收紧或等待条件，卖侧规则从卖腿阈值/确认窗/回撤锁利/尖刺落袋/分卡/过滤门豁免/外盘 trailing 找；每条规则必须过因子体系能力评估、误伤反证与既有候选链路。

## 三类问题的诊断起点

- **流动性逐渐流失**：`volumePhases`（前 60s vs 之后阶段成交额/钱包衰减）+ `klines.kline1m` 成交量/价格趋势 + `participation`；再看是①买入侧没拦住不健康形态（已有/缺失门臂）②持仓中流动性流失卖腿确认窗/过滤门拦住卖信号③属于市场自然衰减（必须支付成本）。
- **错失更年轻更便宜再入场点**：`signals[]` 看后续是否有被拒信号（哪一臂/哪个因子值）与 pointType 归类；无信号则查相关买腿/回补腿是否激活、触发条件（`strategyPack.buyLegs.condition`）与 fire 帧因子；核对 `buySignalCooldownMs`/`buySignalMaxPerToken`/`signalGate.maxTriggers` 配额与冷却；再看 `signalContexts` 的价格路径确认「更年轻更便宜点位」是否真的落在可交易窗口内。
- **前大后小 + 小额捆绑（庄无钱）**：`participation.first60s/first180s/all` 的 `sizeBuckets`、`sameAmountGroups`、`topBlocks`、`topWallets`；`klines.kline1m` 成交额衰减；对照现有做市臂（如 `mm_thin_main_blocks`/`mm_micro_bundle_streak`/`mm_low_block_liquidity`/`mm_burst_then_dry` 等）在 `relevantGates` 里的实际值与拦截情况，判断是没臂还是臂阈值/激活缺口；给全池同类样本计数。

## 红线

- 只读；只写自己的 findings / case 数据包与消息；不改代码/包/注册表/台账/库；不执行 git 写；不操作实盘。
- 重查询只在 182；不删有数据实验；不用买后/卖后信息、市场截面观察键、事后信息造事前条件；不为单个 Case 加门/改判据。
- 不提出多条件 OR 复合臂；不把过滤写进触发腿；不把静态数字当预期收益；改进必须经 skeptic + 全球五窗 A/B + post_ab；最终上线实盘由 Boss 决定。
- 必须支付的成本明确写「不改」并留理由，不得为了“有产出”硬造改动。
- 每个 Case 必须答完两项必答问题（`participationAssessment` / `pricePointAssessment`），不得只答用户原问题；`observedBetter` 事后更优价位只作参照不得写成规则。

## 经验记录

- [2026-12-21] [工具初建] 实盘线上票（live 实验）可能没有 `token_profiles` 行，`case-inspect` 的 `dataWarnings` 会带 `no_token_profile_row`——属正常，不要据此编造分类；`priceBnb` 为 BNB 计价（1e-9 量级正常），与 `trades.unit_price` / `signal.metadata.price` 口径可能不同，勿直接混比。
- [2026-12-22] [case-20261222-1101Z-0865365e] **instant_spike 捆绑泵盘在 fire 帧（尚无卖单）可识别的证据有限**：同额簇块与砸盘都可能落在 tick 锚之后（本例块 081 四钱包等额 0.1485×4 与随后 creator/簇卖出均在 fire 后出现）；早买类型在「首 5 秒全买入」帧无法用卖侧协同（`exactRoundTripSellSharePct` 必 null）做前置门——别把买后结构写成 fire 帧条件。
- [2026-12-22] [case-20261222-1101Z-0865365e] **单 Case 找阈值几乎必然过拟合**：本案火帧「近极端」特征（top1HolderCircPct 43.1、devSelfBuySupplyPct 15.37、postPeakLiqPct 54.96、buyAmountCoreRatio 17.14）在五窗静态池方向相反或命中桶全胜；看似有分离度的追高类键（riseSpeed/max5s/chg30/earlyReturn）跨窗不稳且砍 top5 大赢家（Nihao/喜羊羊/汤圆/DOGE）。先看近窗+top5+命中桶是否仍正 EV 再决定是否有候选。
- [2026-12-22] [case-20261222-1101Z-0865365e] **SellConfirmDebouncer 是 token 级 pending + 首真固化三键**：先真的 P1 腿（如 downtrendStopB/2500ms）会冻结 P0 profitLockExitMid 的 1500ms 窗口，fire 重评返回 P0（strategyId=sell_32_0 但 trace debounceMs=2500）；分析卖点时把「首真腿」与「fire 腿」分开看，本例无 tick 区间实测价差 ≤2%。
- [2026-12-22] [case-20261222-1101Z-0865365e] **Boss 追加假设（ADD-1 临近 fire 全小额/超弱庄）**：① fire 锚必须用 tick 链上 `(blockNumber,logIndex)` 截断并以 trendFactors `buyCount/buyVolumeBnb/buyTickBnb` 对齐校验（信号 `created_at` 在同秒场景会把 fire 后块 081 0.1485×4 混进来）；age 5s 级票的 1~30s 秒窗因 block_time 秒级精度完全退化，须用链上买单序最近 N 笔/最近 K 块；② 24 个现有 FA 键核对（`launchBundleWaveMaxWalletBnb=0.1068` 最接近但 minWallets≥8 漏 case；`maxSingleBuyTickBnb=1.0` 被 creator 主导 88.7 分位；`anchor15sMaxBuyBnb` 退化含 creator；`launchPostFirstSecondMaxWalletBuyBnb`/`bundle4PerWalletMedianBnb` 低桶反而是正 EV）；真正缺语义的 `recentNBuyMaxBnb` 写完整 `newFactorSpecDesignNote` 留档，但全池 905 信号/65 exec 全量重算后静态不成立（last5≤0.1068 命中 5 exec 3 胜 +22.5% 含 ¥；last10≤0.1068 3 exec −9.7% n=3 临界翻正）→ **不发起**；③ 全池重算用 182 五窗 tick-cache 按 audit `ft` 火帧锚全量算（6012 信号，与 tf 对拍）比逐信号 DB 查询高效且可审计。
- [2026-12-22] [case-20261222-1101Z-0865365e] **ADD-2「连续 <0.15 BNB 买单笔数」streak**：① 变体定义固定为 A（只数买单忽略卖出，遇≥0.15 买单清零/停，主口径）/ B（遇卖单也停），锚含锚行 `(bn,li)≤`；本案 A=B=13（块076 log351 0.289335 STOP；0 卖单故 A=B；含锚13/不含锚12）；② 现有 480 FA 键无该语义（microBundleBlockStreak 是块级≥6钱包相邻块 case=0；其余全史 max/时间窗合计·占比/均匀度）；newFactorSpec 写完整（key=`consecutiveSmallBuyCount`，price 段 O(1)/tick、0 零值语义、fire 帧含锚可得、回测同源）；③ 全池 905/65：凡拦得到本案的 k≤13 命中桶全正 EV 且误伤大赢家/毕业票（A k=13 Nihao/¥/Festive +173.85%；B k=13 ¥/Festive +59.29%），近窗 0~1，漏放 28/29 亏损，邻阈 0.13~0.20 全正，非执行 100% 已被现有臂拦 → 不能拦住；一个可复用心得：先查该量在类型内是否就是触发形态本身（mm_early_confirm 的多钱包成对小额买入 → 高 streak=赢家常态）。
- [2026-12-22] [case-20261222-1101Z-0865365e] **ADD-3「连续 <0.15 BNB 买单钱包集合 S 合计净持仓占流通 %」**：① token 量必须用 tick 原生字段（flap 事件 d[3] 18-dec 精确值，182 DB wss_price_ticks），不能 bnb/price 折算；流通分母按 FA `_circDen=max(_circTokens, Σ正净持仓)`（与 top1HolderCircPct 同式，fire 帧对齐验证 top1/top2 逐位一致）；② 依赖钱包身份/持仓的指标**写点必须在 FA 钱包段** `_applyWalletAggregation`（不落 price 段）：本例 84/99 行 trader=GMGN 路由、sender 价格段为 null；fire 帧可得性用「重算 top1/top2 与 trendFactors 逐位一致 + 不含锚反事实」实测证明；③ 本案 S=8 钱包 31.3247% 流通处于池内 p91 高位（赢家常态高持仓：Nihao 52.12%/¥41.68%/马上有¥38.60%），双向阈值全档正 EV（low≤31.32 59/65 exec +5.6047 ROI47.50% 近窗全拦；high≥31.32 6 exec +1.2447 ROI103.72% 含大赢家、漏放 26/29 亏损）→ 不能拦住；④ 复用教训：现有 480 键按「全量 top-N / 块级并集 / 名单类 / 金额占比类」四族逐族核对，证明无「尾段连续小额买单钱包集合持仓」语义后再写 newFactorSpec，但静态不成立即留档不发起。
- [2026-12-22] [case-20261222-1101Z-0865365e] **ADD-4（取消连续约束，所有 <0.15 BNB 买入钱包持仓占流通 %）**：① 本案 fire 帧 S=8 钱包 31.3247%，anySmallBuy=maxSmallBuy 同集（无混合钱包；0.23383 大额不入 S）；块81末 39.1624%（4 新小额买）/块82末 46.5215%（4 新小额买 + 3 大额卖 0.3033/0.2797/0.2649）仅 post-fire 对照；② 全池双向阈值全档正 EV（low≤32 49/65 exec +5.2445 ROI53.51%；high≥31.32 16/65 exec +1.6049 ROI50.15% 含 Nihao/¥/马上有¥）；③ **机制事件研究方法**：strict as-of fire 帧 r0 分档，用 tick-cache 算后续 30/60/120/300/600s ret/MAE/maxDD/MFE——fire 帧高占比 exec 全是赢家、全池高占比 MAE 更浅、r0 相关≈0 → 不能做买侧门；真正危险的是 post-fire denominator-driven 上升（H120 −38.59%/MAE −40.41% vs numerator-driven +43.76%/MAE −19.21%），用精确分解 Δr=numEffect+denEffect 归因；④ 结论：den 线索转卖侧专题（ADD-5），不立 fire 帧门/不发起新因子。
- [2026-12-22] [case-20261222-1101Z-0865365e] **ADD-5（卖侧 smallBuyerHolderCircPct ≥45% 直接卖出）**：① 本案逐 tick 时序：fire 31.3247% → 买入 tick 46.2551% → 买入后首个≥45% 在块82 log436（46.5215% @1.23602e-8，比实际 SELL 信号早 13.03s、比成交高 53.89%，理想省 34.85pt/计 1.97% 实测摩擦省 32.90pt；无显著卖飞；确认窗 1500ms/3tick 几乎零节省因为比率反复跌破 45%）；② **全池逐 tick 卖侧模拟必须做**：65 exec 从买入 tick 到原退出逐 tick 算占比，首次≥T（T=45 + 邻阈 35/40/42.5/47.5/50）模拟全清 vs 原退出——T45 A 触发 27/65 → Δ净 −2.9761B（ROI 52.69→29.79）、砍 top5 4/5/毕业 3/3/bigWinners 12/20、19/27 触发后 600s 反弹≥20%、全五窗 20~65 全负、跨类型 305 exec Δ −9.4225B；买点已≥45% 的 56/305 exec 平均 +0.0744B（拦买/立即卖丢赢家）；③ 成因分解：fire→trigger num 21/27、den 2/27；步进 den 主导 10/27 但 den-only 仍 −1.84B → 单纯占比/分母分解无法与赢家出货区分，仅留 backlog 另立 sell_side 专题；④ 结论：不成立、不落卖侧规则；单票收益再大也必须以全池逐窗+近窗+砍赢家+卖飞反证为准。
- [2026-12-24] [case-20261224-1510Z-cd1c1a77] **live 卖端「同块多卖级联」型执行差拆桥**：卖信号在块 141229228 首 tick（14:02:44.757 = 块时 44.0 + WSS 757ms）触发，同块其余 10 卖已在该块链上完成（末价 8.546e-9），tx 141ms 后广播只能落块 230、按块后价成交；fire→有效 −17.37% 中 −16.62pt 是「块已成形价差」，仅 −0.9pt 是税/冲击。分析 live 卖点必须区分「块内首 tick fire 价」与「块完成后价」，并用预成交报价拆桥；本案 gap 为 live 25 卖最差（中位 −3.88%）。
- [2026-12-24] [case-20261224-1510Z-cd1c1a77] **flap 逐票 P0 惰性拟合（前 35 个可靠 tick）是早买类型 fire 帧的隐性口径**：41/41 EC exec 的 fire 帧 `currentVsLaunchPct == launchConstVsPct`（P0 未拟合，用平台常量 5.546e-9）；本案 P0=6.8172e-9=1.229×const → fire 真 cvs 72.93（const 112.56）、confirm 真 73.06（const 112.72），同一 P0 落定又把 sell 帧 cvs 从 81.12 拉到 47.35 才让 mmBreakdownExit 触发。报 cvs 值时必须同时看 `launchConstVsPct` 是否相等；用真 P0 cvs 做门在 EC 池会拦 6 exec 含 3 赢家（方方羊/猫/何以绵绵，+0.3005 BNB）。
- [2026-12-24] [case-20261224-1510Z-cd1c1a77] **「同钱包原数卖回」在多钱包清仓场景 == 「清仓」，不是对倒指纹**：本案块 141229228 的 11 笔卖全部 own-exact，恰因 10 个块 141229196 买家 + 1 个块 219 买家各自清仓；判形状要看跨钱包配对、同块与买卖时序。另「10 钱包同块小买（0.0735~0.1269，合计 0.9877 BNB）」未必强庄——该组 14s 后集体清仓自亏 −29%，真正的赢家是更早的 creator/sniper。

- [2026-12-24] [case-20261224-1510Z-68e64134] **live 损失票先拆「spot 方向 vs 执行/税摩擦」两段再定性**：quiet_hold_low_turnover 币圈首富 fire 2.18455e-8 → 卖锚 2.26781e-8 = **+3.81% 本为正**，买有效 +4.20%、卖有效 −4.03%（flap getTokenV8Safe 300/300bps + ~1%/边费用 = 往返 8.06%，预成交 ratio 0.959698/0.959692）→ 净 −4.39%；引擎 `profitPercent` 是 fire 基不含税口径，live 回合 ROI 含税，两者差 8pt 不是卖腿错误。flap 后缀 7777 只是标记，税率必须逐票查链上 `getTokenV8Safe`（同日 25 回合含 0/100、100/100、200/200、300/300 四桶）。
- [2026-12-24] [case-20261224-1510Z-68e64134] **quiet_hold 连续同型 loss 可快速收口 + 多卖回合聚合坑**：v185 五窗 quiet_hold 184 exec/57.07%/ROI 9.07%（w0 0.85%）下，492 键贴近本案值切分 drop 全正 EV/含大赢家或 n≤9，税基门不可五窗 A/B（T442 SF-3）→ must_pay_cost；复盘工具对「1 买多卖」回合必须对全部 sell 求和（本 run 初版 evidence-summary 误取末笔 sell，导致 100/100、200/200 税桶与合计不自洽，Lead 用 live-trades 全卖求和 × live-tax 独立重算捕获并修正）；税桶结论需同时核对 rounds/byPointType/byTaxBps 三处合计与 live 总盈亏一致。

- [2026-12-24] [case-20261224-1510Z-aa8c550c] **实盘税币 HHR 的亏损先拆「决策价差 + 买税滑点 + 信号→成交延迟 + 卖税滑点」再定性**：本案 −19.52% = 决策 −12.98% × 延迟 −2.41% × 卖端 −2.20% ÷ 买端 1.0320（摩擦 ~7.6pt）；不做分解容易把税/延迟误判为「卖点太差」。gas 未计监督口径（买卖 0.000121 BNB ≈ 3.0% 成本）。
- [2026-12-24] [case-20261224-1510Z-aa8c550c] **评估卖侧改法先看同帧哪些腿同时成立（首真腿 vs fire 腿）**：profitLockExitHigh（mcapPeak 15~27 档 −30% 回撤，HHR 上 10/10 亏）在本案 14:35:10.6 就被 P1 downtrendStopAHigh(2500ms 首真) 冻结窗，14:35:10.8 才 P0 真 → 只改/豁免 P0 对本案零改善；先逐 tick 算各腿真值时刻再谈放宽/删除。
- [2026-12-24] [case-20261224-1510Z-aa8c550c] **V 型闪崩里 −30% 回撤止损常卖在低点附近，但要以后续路径+扣税价定性**：本案实收 1.3737e-8（低点 1.3405e-8 之上 21s），71s 反弹顶 1.7086e-8 仅比有效买价 +0.1%、扣 ~2.2% 卖端税滑仍约 −2.1%，22min 后 −42.6% → 亏损在「买入价+税+回撤」那一刻已基本锁定，不是卖点时机问题。
- [2026-12-24] [case-20261224-1510Z-10a74e68] **live fire 帧价必须与「信号时刻最后 tick」对拍（同秒后块漏帧）**：quiet_hold 币安首富 FA fire 帧 1.602017e-8（blk 141235651 li36）vs 信号锚 1.751862e-8（同秒 blk 141235652 li177 0.497 BNB 买未入 ring）→ +9.354%，再叠 fire→fill 1.2s 漂移 +1.14% 与买税/费 4.13% → 买有效 +15.17% vs fire 帧；引擎 profitPercent +2.91%（fire 基）与实盘 spot −5.89% 严重背离。核对方法：用 actTotalBnb15s 等窗内合计与逐笔金额对账、看 BuyEval 日志 price 与 signals[0].price 是否同一 tick；对 quiet_hold 这类小赢家类型，卖帧 profitPercent 不能直接当真实盈亏。
- [2026-12-24] [case-20261224-1510Z-10a74e68] **「填单保本线 vs 持有期最高」是税币损失票最快的第一性判据**：往返税/费 7.77pt → 保本需 +8.43%，而买后最高仅 +3.02%（1.825291e-8 vs 成交 tick 1.771803e-8）→ 填单即决定必亏、任何卖点都负（最优峰顶约 −5.0%），可立即把「卖侧时机/止损收紧」类候选全部排除，避免在卖腿上空转。
- [2026-12-24] [case-20261224-1510Z-10a74e68] **入场资格与卖侧 HOLD 窗同源耦合**：P27 的 `(famousLifetimeBuyN>=1 OR smartLifetimeBuyN>=1)` 与 smart_hold 的 180s 窗读同一事件（本案 smart 大买在 fire 前 1.7s）→ 触发资格成立的同时把卖侧 stallStop 最早 55s 必然冻结在内；做卖侧专题时应把「入场资格事件与 HOLD 窗时间耦合」独立口径评估（池内 sinceLastSmartBigBuySec<=180 n=48 ROI +6.58% 正 EV，不能由单案改门）。
- [2026-12-24] [case-20261224-1550Z-861f7f61] **HMCT 实盘损失票重复验证同一结论（Bunz/PQC/安娜/QRNG/PQA 五连）**：v185 五窗 HMCT 72 信号/10 成交/7 胜/ROI 53.46%（recent w0+w1 36.74%、ex-top1 −27.53%；旧池 15 成交 13 胜 71.80%；合并 17 唯一成交 58.81%），PQA fire 与羴/活出个羊/QRM 同分布；364 键扫描 39 clean 全边界拟合/旧池误伤；新线索 sybilClusterHolderCircPct≥34.9（仅 COKRI 1 池样本、羴 31.7 距 3.2pt、名单日更、COKRI 被拦后 rhythm_pit 3.15s 接走 −0.0679B）与 legPostGapBuyBnb≥4.1（COKRI 4.1253/奶龙 4.139/PQA 4.1718，13 赢家 ≤1.2058；带宽 (1.206,4.125]；但 2 池成交 + 级联 recent −5.3pt + full-book +0.049B）均 needs_evidence。下次 HMCT 损失票先复用本池与结论，勿重扫 364 键；两臂攒到 ≥3-4 池样本且名单稳定再评估。
- [2026-12-24] [case-20261224-1550Z-861f7f61] **live 损失票统计与时间戳的 Lead 复核要点**：live 当日净额用 Decimal 逐回合全卖求和（26 回合 2 胜 = −0.023194 / −22.30%；flap 25 回合 = −0.022091 / −22.09%，与上一票 68e64134「25 回合 −0.022091」衔接 = +PQA −0.001104）；不要手填或四舍五入漂移。卖后低点/峰价时间以 `ticks.jsonl` 的 block_time 为准（PQA 低点 8.61403e-9 实际 15:47:59 block 141243250 li565，不是 15:48:03；15:47:41–44 价在 1.41–1.55e-8）。fourmeme 费口径区分「gross/net 2.00%」与「按 tick 价差 1.97%」，统一写「约 2%/边（往返 3.92%）」。
- [2026-12-24] [case-20261224-1550Z-861f7f61] **fourmeme 盘 HMCT 与 flap 的样本分布差异**：v185 HMCT 10 成交全为 flap（地址后缀 7777），fourmeme（ffff）0 例；PQA 为首个 live fourmeme HMCT 成交（OOS）；fourmeme 实测往返费约 3.92%（约 2%/边，minOut 余量充足）；HMCT 池内不含 fourmeme 样本，后续样本累积前不做平台专属阈值。
- [2026-12-24] [case-20261224-1344Z-1091e747] **做市系「同块多钱包拉盘块」会同时满足 blockGapLe1Pct16>=80**：P26 触发时点天然在拉盘块末；分析买点偏高类 case 先回放该键，看触发是否被拉盘块自己补齐（本案 56–69→81.25/87.5）；真正区分本案与赢家的是买点前这一刻的 5s 涨幅 chg5Pct（赢家最大 43.92 vs 被拒最小 49.91），同块涨幅/峰位/位置带均与赢家重叠。
- [2026-12-24] [case-20261224-1344Z-1091e747] **命中 exec 的「每 token 仅 1 条 MR 信号」可能是 ctl 伪证**：ctl 首信号即成交开仓；池内 336 条非成交命中信号中 284 条有后续 MR 信号、7 token 后续成交 +0.5747B；静态阶段就要查同窗重触发与其它类型接走（本案 A/B 实锤 0x015fba2b 重触发 −0.051462 吞掉 0.0515B）。
- [2026-12-24] [case-20261224-1344Z-1091e747] **SellConfirmDebouncer 首真腿固化**：本案卖腿 sell_31_0=profitLockExitHigh（1500ms）却记录 waitMs 5430/2500ms/3tick，因 B 豁免档（2500ms/3tick）先于 F（1000ms/1tick）为真；卖侧分析先分「首真腿 vs fire 腿 vs 配置窗」，勿按 fire 腿的 debounce 误判。
- [2026-12-24] [case-20261224-1510Z-0adec217] **「既有臂未落定」也可成为 Case 候选，但要按新 head 重新走 A/B**：JACKY 买侧门层漏拦=`mm_early_sellpoint` policy 仅 2 臂，缺 Round0h 已 ab_done 但 Boss 未选落的 `mm_early_launch_bundle_cluster_dom`（`launchBundleClusterSharePct >= 27.6`）；Round0h 旧 A/B 在 `mm_early_confirm` 停用/FP172/PT318/v182 下测得、当前 head（T465 双早买臂、P29 先于 P40、FP183/PT333/v185）不可复用 → 必须 fresh 五窗 A/B。另：同一因子「金额最大」vs 源码真实口径「尘线合格首买钱包数最多（并列→BNB→块号）」的误写会引发阈值边界依赖（JACKY 737/738 尘线剔除后 10:10 并列才得 39.1；若 738 第 11 笔达尘线则 18.4% 不命中）——机制卡必须逐字对照源码排序键。
- [2026-12-24] [case-20261224-1510Z-0adec217] **静态池的增量可能集中在错误的触发腿**：v185 池 mm_early_sellpoint drop 2 exec 全为 P40（`buy_9_40`）亏损、keep 3 exec 全为 P29（`buy_3_29`）毕业大赢家，而 live 案票 JACKY 是 P29（`buy_3_29`，fallLegSec=0、LB 39.1 新形状，五窗 P29 arm-hit 4 条已被既有臂拦）→ 五窗 A/B 的 target 改善 100% 来自 P40、JACKY-like P29 增量未被捕获（live-only 证据）。给候选的静态证据必须按 `leg` 拆解，并在风险里写明「A/B 可能验证的不是案票所在腿」。
- [2026-12-24] [case-20261224-1510Z-0adec217] **wallet 段因子没有「单向 fail-open」**：`_launch*` 全在 FA wallet 段写，两阶段喂食部分回推时 share 可高（仅 creator+block737 已应用=70.5%≥27.6）可低；冻结锁存按到达序触发有乱序残留——披露必须双向，fire audit 需做 live/backtest parity，上线前保留 liveParityGate；另静态 keep 全为毕业/右尾大赢家时 ex-tail 会 n=0 不可定义（须按 ex-tail v2 记录右尾质量与豁免理由，不能只报 ROI 增幅）。
- [2026-12-24] [case-20261224-1510Z-e4c91686] **两阶段喂食写点必须逐键对源码核实，不能按「同一臂的键都同段」写口径**：`maxBlockBuyBnb` 写点在 `_applyWalletAggregation`（wallet 段 L4146-4207；`processTick({deferWallet:true})` 价格段后仍为旧值/0、`applyWalletTick` 回推），只有 `blockLiquidityMedBnb/Cv`（`_blockLiqMap` L2645-2646）和 `curBlockBuyBnb`（`_updateCurBlockTick` L2651/L8872）才是价格段。live 下 wallet 段键的 fire 帧可得性须给实证（如 live 379/379 BUY fire 帧非零、58 条≥2.42；本票 2.4892 在锚 tick 2.4151→2.4892 的 217ms 内回推可得），并把「巨块末行回推晚于去抖窗 → fire 帧滞后 fail-open」列为 `live_two_stage_lag_risk`（五窗 direct-feed 回测无法覆盖 → 上线后 parity 必查）。
- [2026-12-24] [case-20261224-1510Z-e4c91686] **「既有臂零误伤 + 未在目标类型 policy 激活」是低成本高确定性候选形态**：fire 帧命中 25 个未激活臂时，用已 BUILD 的 `factor-pre-buy-check` 臂函数 + 五窗 audit `tf` 逐臂算「目标类型命中/赢家误伤」，24/25 都会打掉 ≥1 个 rhythm_pit 赢家，唯一零误伤的既存臂 `mm_early_huge_block_buy` 恰好命中本票 → 只需 policy 追加（零新代码/零新键），并用同臂跨类型（late_pit 3/3 全亏）+ organic T445 A/B 承载系统性；诚实披露目标类型五窗 0 命中（不得宣称统计验证）。
- [2026-12-24] [case-20261224-1510Z-e4c91686] **窗口命名与口径固定**：本批五窗为 w0/w1/w2/w3/**wp**（wp=12-23T00:00Z~12-24T04:40Z 最新部分窗，非 w4）；全池 ΔROI 按 ab-cycle 口径 `treat.roiPct−ctl.roiPct`（本案 +0.27pt；+0.12pt 是 Δpnl/ctl cost 易写错）；live 命中分布不能贴五窗统计（本票 live 58 条命中分布 regular 22/high_hold 20/early_confirm 6/…/late 1/rhythm 1；执行命中 3）。另：旧负面结论须带语境（T317 续四 `maxBlockBuyBnb>=2` 是 HHR 触发判据、阈 2、无豁免，不等于既存臂 2.42+med/cv 豁免被否证）。
- [2026-12-24] [case-20261224-1510Z-48545a78] **实盘卖单 revert 定性必须走链上 trace+calldata 解码**：`eth_call` 在 block-1/blockTag 回放会被 RPC 回落 latest（残余余额）误导成 ERC20 余额不足；本案真因=同块 10 卖把 20% 滑点容差吃到只剩 0.11%（Portal `0x76baadda(quoteOut,minOut)`）。同时要算「若未 revert」反事实：本例 revert+60s 冷却反而比立即成交好 +17.8pt（重试落在簇回补拉升），不能想当然把执行层当亏因。
- [2026-12-24] [case-20261224-1510Z-48545a78] **首真腿≠fire 腿**：本案卖去抖三键 2500ms/3tick 来自 P1 downtrendStopBMm（先跌穿 −25%），fire 重评返回 P0 profitLockExitHigh（−34.21%）；分开看才能正确评估确认窗成本（快卖落块价仍差于实际）。
- [2026-12-24] [case-20261224-1510Z-48545a78] **同一 famousFollowSlotMaxWallets 键阈值要按类型重看**：T221/T251 黄金坑线是 ≤8，但 late_pit 赢家可到 12（GalaxyCoin +89.45%）→ 必须用池内自然断崖（12→13）而非照搬旧线；385 键里仅 6 键有 ≥8 连续 0 赢断崖，其中仅 famousFollow 有可解释机制（其余休眠臂/behavior 观测键/0 语义键）。
- [2026-12-24] [case-20261224-1610Z-e53c675f] **带确认窗的卖腿候选，静态首触帧反事实只是上限**：`profitLockExit*` 腿 sellDebounce=1500ms/3tick/60s，门层先于 debouncer，且 fire 时 `_reconfirmAndSell` 重新判门（确认窗内 pp 回正 >0 会再次被 famous/smart 拦并清 pending）。本案静态首触帧算 +0.1034B/+2.59pt，引擎 A/B 实测只兑现 +0.04203B/+1.05pt（40.6%），3 笔中 1 笔（牛逼人生 w3）由 +0.009282B 翻为 −0.011655B（确认窗 2s 内价 9.4951→8.4159e-6）。卖侧候选必须写清确认窗+复评双效应、预注册过程性判据（提前离场+切片不降+0 负窗+无赢家误伤），不要把静态上限当硬门槛；live 反事实同样要按确认窗 ticks 重算（星星羊 16:08:44-46 pp +0.15/+0.86/+1.18% 回正 → 再次被拦 → 16:08:47 再放行）。
- [2026-12-24] [case-20261224-1610Z-e53c675f] **audit `oc` 是买入后 600s 路径，不是卖后**：ret30..600/max600/min600 从买入 fire tick 起算；判断卖后右尾/毕业必须用 `graduationSell` / trades 行。VOYAGE w0 token 08:11:30（买后 309s）确实毕业且有一个独立后续 `epr_absorption` 回合（+0.507735B / +253.87%）；受影响 late_pit 回合 08:06:59 已离场（回合级 graduationMiss=0）。同 token 后续回合是卖侧改动的主级联通道：treatment 提前 ~20s 平仓会打开空仓窗，必须逐票 parity；本案 parity=true、spillover 0/0。
- [2026-12-24] [case-20261224-1610Z-e53c675f] **门豁免类候选优先沿既有常量表作作用域并写清边界**：late_pit-only 用 `PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES`（T363 续五 强拦表）是防误伤好做法（全类型会砍 epr 建 +70.29% / −0.1563B，且 epr 净负 −0.0464）；但必须同时披露「同形未覆盖类型（regular/hhr/epr age>90 高三档 pp≤0）」「machine_hold 不豁免」「旧池不可复核」「T363 续四 旧池 profit≤0 24 笔净 −0.5887B 含 8 毕业票」等反向张力；预注册判据要在 pre_ab 前按确认窗/复评感知写定。

- [2026-12-24] [case-20261224-1730Z-b8887974] **「同块等额簇 + 同路由 + 原数往返」是协调 pump-dump 的强指纹但非可切分坏桶**：乙寶 3 钱包三连块 0x968999 路由；Gyun 3 钱包同块 0x1de460f363 路由等额 0.16459×3（bundleClusterSharePct 98.2/AmountRatio 1.000046/SameTrader 100）→ 54s 后原数卖回；但该形态在 v185 HHR 池内正 EV/两池反号 → 只能观察，不能仅凭形态直觉立门。
- [2026-12-24] [case-20261224-1730Z-b8887974] **多钱包分散协同（13 钱包 4 波吸筹→同块 15 钱包齐抛 2.428 BNB/−36.1%/23ms）是所有单钱包集中度键的盲区**（top1 6.16%/top2 12.24%/sybil 10.4%/maxBlockBuyWallets 5 均不越线）；evenCluster*/bundleCluster* 覆盖吸筹侧但池内正 EV，齐抛侧仅 ex-post → 不能立门/不发起新因子，记 backlog。
- [2026-12-24] [case-20261224-1730Z-b8887974] **诊断卖确认窗 waitMs 必须拆「窗口参数 × 首真腿 × 是否 timer 失败」三件套**：乙寶 19.8s/美麗 6.9s 来自 minTicks 稀疏；Gyun 17.493s 是 mid_cap byType 8000ms/5tick 经 P1 downtrendStopAMid 首真固化（P0 profitLockExitHigh 自身 1500ms/3tick 被取代）+ 29.799s timer 到点 `_tryFire` timeOk 早 ~1ms 未过且单发不重排 → 等到下一 tick 12.99s 后；ticks=30 可由 seenKeys 上限=minTicks+1 后双段喂食重复计数反推。卖侧确认窗（+7.94pt）+ timer 重排（+1.39pt）转卖侧专题 needs_evidence。
