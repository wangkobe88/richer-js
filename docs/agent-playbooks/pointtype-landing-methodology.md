# 从金狗形态到新 pointType 落定：方法论（2026-12-22 交办 loop-golden-dog-analyst）

> 本文把 `early_pullback_hold_refined` 从 VOYAGE 形态 → 建类型 → 多轮因子优化 → 五窗 A/B → Boss 落定的完整方法固化，供 **金狗分析 Agent（loop-golden-dog-analyst）** 之后独立立起新 pointType 使用。
> 核心原则：**金狗只是正样本发现入口，不是放行依据**；新 pointType 必须最终在全局全信号池的五窗引擎 A/B 上证明胜率/收益率/净额，并经 skeptic 预审、post_ab 终审与 Boss 落定。不得停在金狗报告、backlog 或静态 in-sample 结论。

## 0. 参与角色与职责边界

| 角色 | 职责 |
|---|---|
| `loop-golden-dog-analyst`（你） | 金狗扫描/分桶/逐只拦截原因/形态提炼；把新形态写成 **designCard + 立项提案**；按本方法论把候选推进到全局静态与 A/B；跟踪到落定/否决并归档。可只读跑分析/工具，不直接改代码/库/台账。 |
| `loop-pointtype-designer` | 新 pointType 设计卡/实现规格；两层同文、policy 臂、卖腿配套。 |
| `loop-lead` | 编排、合并候选、驱动 proposal 状态机、发消息。 |
| `loop-ab-executor` | 隔离分支最小实现、零 DB 零网络单测、commit/push 提案分支（不 push main）。 |
| `loop-backtest-runner` | 182 五窗 A/B（10 条全新实验）、完整性/隔离/对账/版本断言。 |
| `loop-onchain-skeptic` | pre_ab 预审（approve_for_ab/revise/reject）；post_ab 终审（approve_land/revise/reject）。 |
| Boss/main | 用户批准/落定/override/实盘切换。 |

## 1. 阶段 0：从金狗形态立项（金狗分析 Agent 的核心产出）

1. **正样本扫描**：182 只读 `golden-dog-miss --exp <基线实验> --deep`（不得用 `--window` 代替）；按 A/B/C/D4 分桶；排除 wash/high_mcap_wash/pump_dump/分类缺失/少于 4 块的秒毕业盘（金狗定义以台账 JG 为准）。
2. **先写机制，再看数据**（缺一不立项）：
   - 对象：哪类票、什么阶段（买点前可观察特征）；
   - 参与者/对手盘：谁在买、谁在卖、为什么能赚、为什么可持续；
   - 买点：买点前 60 秒结构 + 1m/5m K 线（启动方式、拉升段、回调、再启动、峰值/毕业）；
   - 失效边界：什么盘面/活跃度/市值/时间下不该买；
   - 正样本：代表票地址/代号、样本量、各窗分布；近似负样本/坏票反证。
3. **新形态必须用真实 ticks 与 K 线**：`golden-shape-scan.cjs` 输出 `newShapes[]`、`shapeProfiles[]`、`golden-dog-deep-dive.md`；D3 零信号金狗逐类描述，不得只写「不立项」。
4. **立项门槛（用户 2026-12-20 裁定）**：① 业务可理解性（对手盘逻辑讲得通）；② 数据支持（近期 w0/w1 优先、样本够、跨窗/分桶一致、全信号池/引擎证据、无前视、右尾保护）；③ 初步策略有正收益且可持续改进（目标 ROI ≥15% 且召回数量较多；只靠极少数票/无正收益不立项）；④ 金狗漏放严重时倾向新 pointType，但同样须能盈利。
5. **必须落到设计卡**（交给 designer/executor 可直接实现）：
   - `designCard`：名称/一句话形态、`tokenAgeSec` 等前置区间、触发判据表达式草案（现有 FA 键优先）、policy（点类型门激活集/全豁策略）、配套卖腿/风控、代表票与反例；
   - **买点前可算**：所有条件只能用 fire 帧可得因子；严禁未来函数/市场截面观察键/绝对时间；`Date.now` 不进周期判定；
   - **两层同文**：`src/market-analysis/point-type-router.js` 注册表判据文本与 `scripts/deploy-trading-strategy.cjs` 主包买腿 condition 文本必须完全一致（改一处必须同步另一处与单测）；
   - **门控简单原则**：新过滤优先单因子单阈值原子臂，禁止多条件 OR 复合臂；显式激活臂走 `factorCheckArmActivate`，policy 缺省 `factorCheck:'skip'` / `actFrontGate:'pass'` / `cheatCheck:'skip'` / `buyPointCheck:'stuffingOnly'` 全豁+显式臂（按机制需要调整）。

## 2. 阶段 1：静态探针（只定方向，不是落定证据）

在全局全信号池（不是只看金狗）做 as-of 静态回放/审计：
- **买侧只统计已执行交易回合**；审计买点必须对到 fire tick（不得用买后/卖后信息）；
- 报表：n、胜率、中位 ROI、ROI、净额、成本、逐窗 w0~w4、**近期 w0+w1**、止损占比、top5 贡献/去掉 top5 的 ex-top5 ROI；
- 阈值敏感性/空档检查：阈值贴边票单列，不能只看最优 ROI 选点；
- 静态结论一律标 `in-sample 线索`；样本薄/右尾集中/只靠极少数票必须写明，不得宣称「已验证」。

## 3. 阶段 2：提案（proposal）与预审闸门

按 `plugins/strategy-loop/scripts/proposal-store.cjs` 状态机：`proposed → skeptic_passed → user_approved → implemented → ab_done → landed | land_rejected`。

提案必填（JSON 形状见 `references/proposal-schema.md`）：
1. `mechanism` / `factorMeaning` / `changeExplanation`：机制先于数据；说明为什么可事前识别、失效边界；
2. `change`：精确文件/函数/条件/阈值/版本号，零新 FA 键优先；若新增 FA 键：`FA._buildFactorMap` 普通键（**不得对象展开**）→ `getFactorKeys()` 自动识别 → `_SUBSET_FAST_KEY_LIST` 补齐 → `_test_fourmeme_fa_factors` 白名单 → 真值表单测；
3. `gateSimplicityCheck`：原子臂/单因子单阈值；新类型若带 policy 臂，逐个列出 arm 条件与 label；
4. `staticEvidence`：全局全信号池数字 + 金狗覆盖 + 右尾/逐窗/敏感性 + 静态与既有台账对拍；明确 in-sample；
5. `abDesign.guardrails.hard`（**唯一权威预注册 hard，启动后不得改线/加臂/调阈值**）：
   - **确定性 behaviorChange**：treatment 执行集合必须逐票等于 control 中符合新规则的子集；不得新增/替换/漂移；kept rounds 的 token/leg/buyAt/pnl 不变；token 子集；既有里程碑票（如 VOYAGE）逐票一致；
   - **sample**：treatment all5 n 与 recent n 下限（如 n≥15 / recent≥8，或方案自身预注册门槛）；
   - **target/overall 收益**：target ROI/median/winRate ≥ control 且达绝对下限（如 ≥30%）；recent target ROI ≥ control+5pt 且 ≥35%；target 净额 ≥ control−容差；overall 净额 ≥ control−容差；
   - **右尾保护**：all5 target ex-top5 ≥ control；all5 top5share ≤95%；recent ex-top5 ≥0%；recent top5share ≤95%（不允许只靠 top5 撑 ROI）；
   - **止损占比**：target stoploss share ≤ control+20pt；
   - **整体**：overall ROI ≥ control；recent overall ROI ≥ control−2pt；
   - **完整性/隔离**：10 条实验 RC=0、ERROR/落库失败/因子门异常/buySignalUnmatched=0、FIFO/reconcile=0、preFilterSkipped 逐窗相等、非目标类型执行/cost/PnL 逐位一致、配置 diff 仅允许字段、版本/banner 断言；
   - **门行**：新臂 activated/hit/blocked 有留痕、0 blocked-but-executed、fireFactors 新因子非空且值域正确、control 无该臂门行；
   - 预注册 hard 静态预期可能失败时**如实写入、不预设通过**；任何一条 fail 不得落定（除非 Boss 知情后显式 override，并写 `overrideSkeptic:true` / `overrideReason`）。
6. `risks`：薄样本、in-sample 叠加/多重检验、K3/旧门槛是否通过、阈值事后选择、右尾集中、净额下降、live 帧/去抖差异、包/部署/实盘影响；
7. `testsRequired` + 实现清单 + 版本 bump 清单（FP/PT/SPT、模板 `?v=`、页面类别镜像、主包 P 腿）；
8. 送 `loop-onchain-skeptic` **pre_ab**：`approve_for_ab` 才能实现；`revise` 逐条补齐 requiredChanges（本任务历史上 pre_ab 曾多轮退回，必须认真补齐，不得跳过）。

## 4. 阶段 3：实现与五窗 A/B

1. **实现**（executor）：在隔离 worktree/分支 `loop/<runId>/<proposalId>` 最小改动；只改单变量；提交并 push 提案分支（**不 push main**）；零 DB 零网络单测 + 全量测试对照 main 基线零新增红灯。
2. **A/B 设计**：
   - control = 当前 main / 已落定基线提交；treatment = treatment 分支 commit；两臂**同一测试基座**（若 main 同时有并行提交，记录并在提案说明影响域）；
   - 同主包（若主包零改动则两臂共用当前 v 版本；包有新腿须先在 dry-run/部署流程确认）、同 9 类/实际激活表、同卖侧 SPT、同窗口、同配置（perCardBNB/P33/P34 cards/signalGateReal/buySignalMaxPerToken/sellPointTypes）；
   - **10 条全新实验**（control 5 + treatment 5）；不得复用旧实验，不得删除任何旧实验行；
   - 182 隔离稀疏 worktree；起跑前断言 HEAD/PT/FP/SPT/主包版本；无其他 backtest 在跑；`FROZEN_MODE`/`MAX_CONCURRENT` 按现场安全；
   - 完整性四条必须全 0；FIFO/reconcile 全 0；preFilterSkipped 逐窗两臂相等（红线 14：新腿 age 下界不得低于同包首回合最小下界）；
   - 核对门行、behaviorChange 逐票、静态对账、关键票（如 VOYAGE）帧与成交。
3. **启动后纪律**：不调线、不重跑调参、不换窗口；若发现产物错误只修产物，不能改预注册 hard；数据不支持就如实 `reject` / `land_rejected`。

## 5. 阶段 4：post_ab 与落定

1. runner 产出 `ab/`、完整性/隔离/readback、报告输入；Lead/executor 把 ab 写入提案 `ab_done`；
2. `loop-onchain-skeptic` **post_ab** 独立重算并裁决；`approve_land` 才可落定；`reject` → 提案 `land_rejected`，不落定、不调线重跑；`revise` → 仅当确为产物/口径错误返工；
3. **Boss 预授权边界**：用户明确「A/B 后数据若支持就直接落」时，仅当**预注册 hard 全过 + post_ab + 报告 + 完整性**全过才落定；任一 hard fail 必须回报用户，不得自行落定；若用户知情后仍明确要求落定，记录 `overrideSkeptic:true` / `overrideReason` 并披露失败项（本任务 ub240 即此路径，见 `strategy-loop-runs/loop-20261222-0230Z-early-pullback-ub240/`）；
4. **落定动作**（Lead/main）：
   - code 分支线性合入 main → push origin main；docs commit（`docs/交易策略改进与Case台账.md` 追加 T 编号 + `docs/当前最优买卖策略.md` 更新）；
   - 若主包腿有改动：`node scripts/deploy-trading-strategy.cjs` 本地 dry-run → 182 `--commit`，readback hash/版本；
   - 提案写入 `landed`、`landedCommit`/`landedDocsCommit`/`mainMerged`/`mainPushed`；
   - **新 pointType 注册表 active:true** 只在落定提交改；A/B 阶段默认 `active:false/enum`，实验层用 `--point-types` 激活并核对产物有效激活表；
   - 实盘上线是独立步骤（见下），不自动重启 live；未获明确指令不得触碰 live；
   - 绝不删除有数据的实验行；清理须 Boss 裁定并使用归档工具。
5. **新类型上线实盘套路**（Boss 确认后）：
   - 停前核对旧 live 持仓=0（trades 买入/卖出配对、已平仓；链上余额/钱包余额）；SIGINT 优雅停（DB stopped 留行）；
   - 182 主树 tracked 干净 + `git pull --ff-only origin main` → 树内断言 PT/FP/SPT/主包版本；
   - `scripts/clone-experiment.cjs --src <旧live> --mode live --pack trading-standard-v1 --reuse-wallet <旧live> --point-types <已有激活类型 + 新类型> --per-card-bnb 0.001 --gmgn-prebuy off`（**必须显式 `--per-card-bnb 0.001` 并读回断言**；显式回读 wallet/executor、platform both、激活表、策略包 id/版本）；
   - `setsid -f nohup node main.js start-experiment -e <新id> --force >> logs/<...>.out 2>&1`；核对日志 PT/FP/SPT、主包版本、激活类型含新类型、perCardBNB=0.001、钱包/执行器、live 持仓恢复 0、ERROR=0，DB 唯一 running live=新实验；更新 live memory。

## 6. 阶段 5：迭代优化已有 pointType 的方法（多轮收窄/放宽）

- 每轮只动**一个原子阈值/一条臂/一个 new pointType**；不得同时改两个变量；
- 先做分桶分析（价格位置 `currentVsLaunchPct`、`lifetimeTradeVolumeBnb`、回撤/峰值/币龄等）找机制方向；再单阈值静态验证（含 ex-top5/top5share/逐窗/recent/坏票反证）；
- 每一轮都重新走完整 proposal → pre_ab → implement → 五窗 A/B → post_ab；已落定前的同五窗反复使用仍是 **in-sample**，不是 OOS；多轮叠加（C1→band→vol→band140→P34→ub240）必须披露选择偏倚，K3/旧门槛未过不得宣称通过；**2026-12-22 Boss 裁定不做 OOS/样本外/非重叠外窗验证**——近窗是迭代最好素材、远窗不是优化目标；不要等待或要求 OOS，只需如实披露 in-sample 选择偏倚并用稳健性护栏把关；
- **ex-tail 判据（2026-12-23 用户裁定）**：ex-tail（剔除 `graduation ∪ ROI≥150%` 并集回合）从旧「ROI>0/pnl>0 硬门槛」改为强制披露 + 默认参考指标 `ROI ≥ −5% 且 median ≥ −15%`；右尾特别好（不靠单票/单窗、毕业/大赢家数量多且跨窗分散、top5/bigWinner/graduation miss=0）时**指标再差点儿也不是不行**（无硬底线），可豁免，须记录 ex-tail 数值、右尾质量证据与理由；其它独立否决理由照常；不做 OOS。
- **标准分层（2026-12-23 用户裁定）**：构建中（未上线）按相对 base/control 改善 + 本臂召回判定，绝对胜率/median/top5 share 作风险披露不机械硬门；待上线（部署前）加现役基线对比/目标绝对质量（ROI≥15% 且召回较多、近窗 KPI）/风险与完整性硬门/live parity，且须 Boss 批准；线上以实盘前向监督与事故 Case 为准，新改动重走构建中→待上线。ex-tail v2 与不做 OOS 适用所有层。
- 阈值选择避开贴边与最大亏损票（例：240 避开 GPT6.3 247.85，240–247 同集）；边界语义写清单测真值表（例：`>240` 拒，240 边界 pass；null/非有限 fail-open）；
- 注意行为副作用：新臂拒后同票/同腿后续 tick 可能重触发（ub240 的 TOKENKEYS/喜气羊羊 2 条重试回合），预注册 behaviorChange 必须按 executed set 逐票定义，发现漂移如实判 fail；
- 近期窗口优先（w0/w1），但右尾保护 hard 不可省；净额下降/样本薄/单票依赖即使 ROI 上升也应披露，由 Boss 决策。

## 7. 以 `early_pullback_hold_refined` 为完整样例（可复用检查表）

- 形态：首波后回落站住再启（`early_pullback_hold_refined`）12 子句；P33 first + P34 repeat（`buyPhase:'repeat'`、priority 末位、`maxExecutions:1`、`cards:4`、`rebought IS NULL AND boughtByPointType != 'early_pullback_hold_refined'`）；
- policy 四臂：`epr_gmgn_crowd_high`（gmgnUserPct≥75 拒）、`epr_launch_below_140`（currentVsLaunchPct<140 拒）、`epr_launch_above_240`（>240 拒，由 450 收紧）、`epr_lifetime_volume_high`（lifetimeTradeVolumeBnb≥30 拒）；其余全豁+stuffingOnly；
- 代码位置：`src/market-analysis/point-type-router.js`（注册表/条件/policy/PT）、`src/market-analysis/factor-pre-buy-check.js`（臂实现/FP）、`src/web/static/js/experiment_signals.js` + `templates/experiment_signals.html`（页面镜像/?v=）、`scripts/deploy-trading-strategy.cjs`（主包腿 P33/P34）、对应测试；
- 轮次证据与报告在 `strategy-loop-runs/loop-20261222-*/`（`loop-20261222-0230Z-early-pullback-ub240/report.md` 为最新落定样例；含 hard 逐项、skeptic post_ab reject + Boss override 记录、披露清单）；
- 关键经验：
  - 新类型先以 `active:false` 提案和 A/B，落定提交才改 `active:true`；
  - `preFilter` age 区间并集不可改变首回合下界（红线 14；对拍 preFilterSkipped 必相等）；
  - 主包两层同文与版本（PT/FP/SPT/模板 ?v=）每个提交同步；模板清理/实验行保留必须披露；
  - live 克隆必须显式 `--per-card-bnb 0.001` 并回读，不靠实验名；
  - `--point-types` 必须含 `normal`，并核对产物有效激活表；
  - 数据不足/静态可能 fail 的 hard 预先披露，不预设通过；post_ab 拒绝后不调线重跑。

## 8. 金狗分析 Agent 之后自立 pointType 的最小交付清单

每次发现值得立项的新形态，至少产出并推进：
1. `findings/golden-dog.json` 的 `newShapes[]` + `shapeProfiles[]` + `goldenDogBlockDetails[]`；
2. `review/golden-dog-recall-shapes.md` + `review/shape-viability-evidence.md`（逐形态五门槛/不立项证据）；
3. `findings/golden-dog-recall-proposals.json` 中 `category:'new_point_type'` 候选（`track:'golden_dog_recall'`, `direction:'new_point_type'`），内嵌完整 `designCard` + 全局全信号池静态证据 + 预注册 hard 草案 + 风险；
4. 主动走完：designer/Lead 合并 → proposal-store 建提案 → skeptic pre_ab → executor 实现+分支 → runner 五窗 A/B → post_ab → Boss 落定/否决；在报告中给每个候选最终结论（不得止于「值得立项」）。
5. 若被否证/否决：写清证据并归档到 backlog/台账（不删历史实验，不改已落定配置）。
