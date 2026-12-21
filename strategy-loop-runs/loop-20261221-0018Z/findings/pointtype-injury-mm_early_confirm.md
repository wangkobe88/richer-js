# 已有 pointType 误伤 / 放宽 / 拆门审计 — mm_early_confirm（Track A2）

- runId：`loop-20261221-0018Z`
- 生成时间：2026-12-21T00:44:07.013Z
- 版本口径：`PT286` / `FP144` / SPT6 / v175（baseline commit `151f4740`）
- pointType：`mm_early_confirm`（28 条已激活门臂 + stuffing 隐式门 + 12 条触发子句；已逐项 verdict，覆盖 100%）
- 输入：`analysis.json`、`baseline-run.json`、`gate-injury-mm_early_confirm.json`、五窗 `audit-0018-w0..w4.jsonl.gz`（5,666 条信号）、`point-type-router.js`、`factor-pre-buy-check.js`、四类台账与 backlog

## 摘要

mm_early_confirm（PT286/FP144 五窗审计，commit 151f4740）：新五窗 875 条信号（104 已成交 / 771 被拦；正式口径 104 回合胜率 42.31% / ROI 24.56% / 近窗 w0/w1 27 回合 25.93% / ROI -0.12%）。28 条已激活显式臂 + stuffing 隐式门 + 12 条触发子句已全部逐项 verdict（无静默跳过）。核心结论：① 单臂 sole 释放（拆门/放宽单臂）多数为负或由单票驱动；多数高误伤嫌疑分臂（mm_double_giant_block / mm_notorious_holder / mm_early_high_ath 等）sole 极小、几乎全是多臂共拦，单臂放宽不放行。② 全池最强近窗误伤在共享臂 mm_giant_buy_block 阈值 3→3.2：全局 sole 释出 3 条 w0/w1 强赢家（活出个羊 +325%、美祥善 +321%、Pampuh +290%），hyp +1.874B、ex-top2 +290%、100% 胜；但 mm_early_confirm 本类型释出 0（收益来自 high_momentum_cool_turnover / mm_early_organic_momentum），需 Lead 决定是否接受跨类型候选。③ mm_early_confirm 本类型可审边际：mm_early_holders_crowded 24→31 释出 5 条（mean +71.6%、hyp +0.716B、ex-top2 +34.9%；w2/w3 强正、w0 -1.33%、w1 无），w1 34-42 的 7 条负票仍拦；mm_early_high_ath 豁免分支 tokenAgeSec>=6 释出 4 条全胜（mean +201%、hyp +1.608B、ex-top2 +45%、近窗 1/+24%），n=4 极薄/事后扫描风险高。④ 其余（含 mm_early_low_exact_sell / mm_first_big_buy_blocks / mm_post_peak_dry / mm_early_real_holders_thin 等 15 条 sole≥3 臂）sole 均值负或 ex-top2 负，维持 keep；已否证方向（GD-IP-6、T427、T336、T433 等）已核对，重复放宽方向均标 backlog 或带新五窗证据。⑤ 触发条件 12 条子句全部评估：11 条 keep、launchBundleClusterSharePct<=40 needs_evidence（缺 normal 全 universe 审计），无触发腿改动候选。

> 口径：hyp 收益 = 0.2 BNB × `oc.ret300`%/100（fire tick 价起 5 分钟静态前瞻，不是实际卖腿成交）；`max600`/`min600` = fire 后 10 分钟最大有利/不利偏移；静态仅方向，最终必须 skeptic pre_ab + 全局五窗引擎 A/B。

## 基线背景

- 正式五窗基线（PT286/FP144/v175）：全策略 385 回合 / 胜率 47.53% / ROI 24.84% / 净额 +19.12324 B
- `mm_early_confirm`（正式口径）：104 回合 / 胜率 42.31% / ROI 24.56% / 净额 +5.108083 B；近窗 w0/w1：27 回合 / 胜率 25.93% / ROI -0.12%
- audit 信号池：全类型 5666 条（已执行 385 / 被拦 5281）；`mm_early_confirm` 875 条（已执行 104 / 被拦 771）
- audit hyp 基线：early 已执行 104 条 mean 39.04%（近窗 27/-9.03%）；全类型已执行 385 条 mean 36.8%（近窗 119/23.99%）

## 审计覆盖（auditCoverage）

- 已激活 policy 门臂：28，已审：28
- 隐式门：buyPoint: stuffingOnly (stuffing_gate)（被拦 15，verdict=keep）；actFront: pass（被拦 0，verdict=not_blocking）；cheatCheck: skip（被拦 0，verdict=not_blocking）
- 触发条件子句：12，已审：12
- 缺口：
  - golden-dog B 桶逐票对照：本轮 findings/golden-dog.json 尚未生成（由 golden-dog 流程产出），无法逐票对撞；已用 top5Tokens / bigWinnerTokens / max600≥100 作替代指标。
  - normal（未落库）信号：writeNormalSignals=false，放宽触发条件后可能新纳入的 normal 候选不可见；trigger 子句放宽仅能基于已触发信号近边界与跨类型 near-miss 评估。
  - stuffing_gate 的 exactEqualBlockMaxWallets 不在 audit tf，无法阈值扫描；仅 1 条 sole 信号。
  - 静态 hyp300 不含实际卖腿/确认窗；入选候选仍须引擎五窗 A/B 定生死。

## 正式候选（3 条，均遵守门控简单原则：一次一个原子臂 / 一个阈值 / 一个豁免分支）

| id | 优先级 | 方向 | 目标臂 / 动作 | 作用域 | 放行 n | 胜率 | mean ret300 | hyp | ex-top2 | 近窗 n/mean | top5/bigWinner |
|---|---:|---|---|---|---:|---:|---:|---:|---:|---|---|
| A2-20261221-1 | 1 | relax | mm_giant_buy_block: maxBlockBuyBnb >= 3.2 | global | 3 | 100% | 312.28% | +1.8737 B | 290.33% | 3/312.28% | 0/0 |
| A2-20261221-2 | 2 | relax | mm_early_holders_crowded: holdersExDust >= 31 | targetType | 5 | 80% | 71.62% | +0.7162 B | 34.87% | 2/-1.33% | 0/0 |
| A2-20261221-3 | 3 | exempt | mm_early_high_ath: exempt branch: tokenAgeSec >= 6 | targetType | 4 | 100% | 201.05% | +1.6084 B | 45.04% | 1/23.96% | 0/0 |

### A2-20261221-1｜共享臂 mm_giant_buy_block 阈值 3 → 3.2 B（仅放行 3.0~3.2 B 边界巨块；全局跨类型）

- **track / direction**：`existing_pointtype_injury_relax` / `relax`；type=`criterion_change`；status=`proposed`
- **目标**：`mm_giant_buy_block`；现阈值：`maxBlockBuyBnb >= 3` → 拟：`maxBlockBuyBnb >= 3.2`
- **计数**：sole=7 · multi=108 · 实际放行=3（global (shared arm threshold applies to all activating types)）
- **机制**：巨大购买块臂拦「单个区块内买入总额 ≥3 BNB」——原意是拦大资金单块拉盘/组织性巨块。但 3.0~3.2 B 边界处刚过线的单块并非 4~5 B 级巨鲸墙；新五窗全局 sole 放行带 3 条（high_momentum_cool_turnover 活出个羊/美祥善、mm_early_organic_momentum Pampuh）全部为 5 分钟 +290% 以上、回撤浅（min600 最差 -35.4%）的强趋势金狗，而 4.9 B 级真巨块（EMPEROR 4.97 B / BNBMAS 4.98 B 等）在同一类型仍全部亏损。抬高到 3.2 只放过刚过线的边界块，保留 ≥3.2 B 真巨块拦截。
- **因子含义**：maxBlockBuyBnb = 全史单个区块买入总额最大值（BNB；FA 既有键，fire 帧可得，无新键）；越高=单块资金越集中/越大。3.0~3.2 B 属「刚过线」，4.9 B 级才算典型巨鲸单块。
- **改法含义**：src/market-analysis/factor-pre-buy-check.js 常量 MM_GIANT_BUY_BLOCK_MIN_BNB 3 → 3.2。该臂为 shared arm（mm_early_organic_momentum / high_momentum_cool_turnover / market_maker_regular_pit / mm_early_confirm 均激活），阈值变更全局生效；对 mm_early_confirm 本类型：sole=0 → 直接释出 0 条（命中该臂的 27 条均被其它臂共拦），收益全部来自另外两类。若 Lead 只允许目标类型直接收益，可置 backlog/转交；若接受全池口径，这是本审计全池最强近窗误伤带。
- **拟落形式**：maxBlockBuyBnb >= 3.2（conditionShape=atomic，conditionCount=1）；仅改共享臂阈值常量；不改 policy/主包/触发腿/其它臂；零新 FA 键；影响全部激活该臂的类型（mm_early_confirm 直接释出 0）
- **阈值空档**：sole 子集值 3.093/3.174/3.188 → 下一档 3.834（空档 3.188~3.834）；全体 blocked 分布 3.0~3.87 连续（3.0~3.2 间另有 16 条多臂共拦仅本臂 hit 翻转、仍被剩余臂拦住）。阈值 3.2/3.5 同释出 3 条；4/4.5 纳入 w2 galaxy -70.3%；5 纳入 3 条 older mixed。
- **静态证据（target / blocked 反事实）**：n=3，3 胜（100%），mean=312.28%，median=321.15%，hyp=+1.8737 B，ex-top1=305.74%，ex-top2=290.33%，ex-top3=—，ret600 均值=312.28%，max600 均值=312.28%，min600 均值=-12.29%（最差 -35.376%），max600≥100=3，ret300≤-20%=0，top5/bigWinner=0/0
- **逐窗**：w0:1/325.36% · w1:2/305.74% · w2:— · w3:— · w4:—
- **近窗 w0/w1**：n=3，胜率=100%，mean=312.28%，hyp=1.8737 B
- **放行 tokens**：w0:high_momentum_cool_turnover:活出个羊（ret300 325.357% / max600 325.357% / min600 -1.486%）；w1:high_momentum_cool_turnover:美祥善（ret300 321.151% / max600 321.151% / min600 0%）；w1:mm_early_organic_momentum:Pampuh（ret300 290.329% / max600 290.329% / min600 -35.376%）
- **全池反事实**：池=5666 信号（执行 385 / 被拦 5281），放行 3 条：按类型 {"high_momentum_cool_turnover":2,"mm_early_organic_momentum":1}；按窗 {"w0":1,"w1":2}；hyp=+1.8737 B、mean=312.28%、ex-top2=290.33%、ex-top3=—、top5Miss=0、bigWinnerMiss=0；坏票反证 ret300≤-20% 0 条、min600≤-50% 0 条、最差 min600 -35.376%
- **hit 翻转 / 残余拦截**：{"scope":"global(all types)","totalFlipped":19,"soleReleased":3,"multiStillBlocked":16,"byType":{"high_momentum_cool_turnover":4,"market_maker_regular_pit":13,"mm_early_organic_momentum":1,"mm_early_confirm":1}}
- **台账核对**：G-P-20261220-1（mm_giant_buy_block 3→5）旧五窗 sole ex-top2 -40.79% 否决；本例改为 3.2 窄档且基于新五窗（w0/w1 全为释放），需 skeptic 评估新证据是否充分。
- **风险 flags**：thin_n_3、cross_type_spillover、shared_arm、recent_positive、repeat_direction_new_5w_evidence、threshold_boundary_dense_all_blocked、requires_full_pool_ab
- **风险披露**：
  - n=3（全部为 w0/w1 近窗，但样本薄；单条即约 +0.58B hyp）
  - 本候选不改 mm_early_confirm 直接释出（0），收益仅来自 high_momentum_cool_turnover / mm_early_organic_momentum；请在 A/B 中按类型拆解并核验其它类型
  - shared arm 全局阈值变更影响 4 类型（含 market_maker_regular_pit 13 条 multi hit 翻转）
  - 3→5 旧轮 G-P-20261220-1 已因旧五窗 ex-top2 -40.79% 被否；本轮 3.2 窄档依赖新五窗且 3.093~3.188 紧贴 3.0 基线，有事后边界风险
  - 阈值放宽会使未来 maxBlockBuyBnb∈[3.0,3.2) 的票失去本臂保护；A/B 须观察缩量/坏票
  - 静态 hyp 非实际卖腿收益；须完整五窗 A/B

### A2-20261221-2｜mm_early_confirm 原子臂 mm_early_holders_crowded 阈值 24 → 31（诚实持币钱包拥挤线抬到 31）

- **track / direction**：`existing_pointtype_injury_relax` / `relax`；type=`criterion_change`；status=`proposed`
- **目标**：`mm_early_holders_crowded`；现阈值：`holdersExDust >= 24` → 拟：`holdersExDust >= 31`
- **计数**：sole=12 · multi=134 · 实际放行=5（targetType (arm early-only)）
- **机制**：该臂认为「非尘持币钱包（净持仓 ≥0.015 BNB）≥24 = 早期筹码分散拥挤，后续抛压供给多」。新五窗 sole 分层显示 24-30 钱包段并非拥挤恶化，而是健康的早期分散扩散（3 条 max600≥100：我们 ×2、温暖小羊；w2/w3 强正），真正的拥挤恶化集中在 34-44 钱包（w1 7 条全负 ret300，虽然盘中 max600 巨大但 5 分钟收盘回撤 -50%+）。将线抬到 31（只拦 ≥31 钱包的拥挤盘）在保留高位拥挤拦截的同时放回 24-30 的健康分布。
- **因子含义**：holdersExDust = 净持仓按首可靠价折算 ≥ holderDustBnb（默认 0.015 BNB）的钱包数（FA 既有键，fire 帧可得）；逐枚钱包独立计数，不受 sybil 簇合并影响。24-30=早期几十个散户小仓分散，31+=更厚的筹码分散/拥挤层。
- **改法含义**：src/market-analysis/factor-pre-buy-check.js 常量 MM_EARLY_HOLDERS_CROWDED_MIN 24 → 31。该臂仅 mm_early_confirm policy 激活（early-only），直接释放本类型信号；不改触发条件/主包/其它类型；零新 FA 键。
- **拟落形式**：holdersExDust >= 31（conditionShape=atomic，conditionCount=1）；仅改 early-only 原子臂阈值常量（P-7 拆分后的子臂之一）；不改 policy 激活表/主包/触发腿/卖侧；零新 FA 键
- **阈值空档**：sole 子集值 24/26/27/27/30 → 下一档 34（空档 30~34；31/32/33/34 同释出 5 条）；全体 blocked 分布 24~44 连续（31-33 共 20 条均多臂共拦，本臂 hit 翻转但仍被其它臂拦住）；≥35 纳入 w1 34-42 的 7 条负票。
- **静态证据（target / blocked 反事实）**：n=5，4 胜（80%），mean=71.62%，median=107.26%，hyp=+0.7162 B，ex-top1=57%，ex-top2=34.87%，ex-top3=-1.33%，ret600 均值=240.44%，max600 均值=274.3%，min600 均值=-23.45%（最差 -45.248%），max600≥100=3，ret300≤-20%=1，top5/bigWinner=0/0
- **逐窗**：w0:2/-1.33% · w1:— · w2:1/123.42% · w3:2/118.66% · w4:—
- **近窗 w0/w1**：n=2，胜率=50%，mean=-1.33%，hyp=-0.0053 B
- **放行 tokens**：w0:mm_early_confirm:村长（ret300 -36.631% / max600 6.296% / min600 -45.248%）；w0:mm_early_confirm:ATC（ret300 33.964% / max600 63.601% / min600 -39.192%）；w2:mm_early_confirm:温暖小羊（ret300 123.421% / max600 128.652% / min600 -6.602%）；w3:mm_early_confirm:我们（ret300 107.262% / max600 591.737% / min600 -12.438%）；w3:mm_early_confirm:我们（ret300 130.065% / max600 581.234% / min600 -13.768%）
- **全池反事实**：池=5666 信号（执行 385 / 被拦 5281），放行 5 条：按类型 {"mm_early_confirm":5}；按窗 {"w0":2,"w2":1,"w3":2}；hyp=+0.7162 B、mean=71.62%、ex-top2=34.87%、ex-top3=-1.33%、top5Miss=0、bigWinnerMiss=0；坏票反证 ret300≤-20% 1 条、min600≤-50% 0 条、最差 min600 -45.248%
- **hit 翻转 / 残余拦截**：{"scope":"mm_early_confirm","totalFlipped":72,"soleReleased":5,"multiStillBlocked":67,"remainingArmsOnFlipped":{"mm_post_peak_dry":29,"mm_first_big_buy_stale":14,"mm_double_giant_block":36,"mm_big_buyer_dumping":5,"mm_burst_then_dry":17,"mm_early_high_ath":46,"mm_launch_break_big_age":3,"mm_holder_recent4_no_growth":12,"mm_early_weak_momentum":4,"mm_early_low_block_net_buy":17,"mm_fast_block_pull":8,"mm_early_wave_crowd":24,"mm_holder_fast_drawdown_rebound":3,"stuffing_gate":8,"mm_early_low_exact_sell":16,"mm_micro_bundle_streak":2,"mm_no_buyer_after_first_wave":1,"mm_early_first_block_pump":4,"mm_early_never_dipped_floor":6,"mm_giant_buy_block":6,"mm_holder_stall":9,"mm_heavy_sell_pressure":5,"mm_first_big_buy_blocks":5,"mm_dev_partial_sell":3,"mm_notorious_holder":4}}
- **台账核对**：P-7 原子化（PT286/FP144）刚落地；旧五窗 P-20261220-7 仅在 executed 回合以 24 校准，本候选基于新五窗新数据，无已否证记录。
- **风险 flags**：thin_n_5、recent_w0_slightly_negative、ex_top2_positive_ex_top3_flat、single_arm_early_only、threshold_gap_only_in_sole、requires_full_pool_ab
- **风险披露**：
  - n=5 薄样本；hyp +0.716B 绝对值不大
  - w0 2 条净 -1.33%（村长 -36.6% 一条拖累；ATC +34.0%）；w1 释放 0 条，近窗验证稀疏（但 w0 2 条均值 -1.33% 优于 early 执行基线近窗 -9.03%）
  - 收益集中于 w3 我们 ×2（+107/+130%，max600≈581-592）与 w2 温暖小羊（+123%），ex-top2 仍 +34.9% 但 ex-top3 为 -1.33%
  - 阈值空档只在 sole 子集（30→34）；全体信号 31-33 连续（20 条多臂共拦）
  - 被继续拦住的 w1 34-42 7 条有巨大盘中最优 max600（249-349%）：静态 ret300 为负，但若卖腿动态止盈可能本可捕获；A/B 须重点看这 7 条是否应为误伤（不能因 max600 高就放行）
  - 只拆/放宽本臂；其它 67 条 multi-blocked 的 hit 翻转在其它臂仍在时无行为变化

### A2-20261221-3｜mm_early_confirm 原子臂 mm_early_high_ath 增加豁免分支 tokenAgeSec >= 6（早买点已有 ≥6s 成熟度时不再按历史高 ATH 拒）

- **track / direction**：`existing_pointtype_injury_relax` / `exempt`；type=`criterion_change`；status=`proposed`
- **目标**：`mm_early_high_ath`；现阈值：`athVsFloorPct >= 150` → 拟：`exempt branch: tokenAgeSec >= 6（即命中条件收紧为 athVsFloorPct >= 150 AND tokenAgeSec < 6）`
- **计数**：sole=15 · multi=326 · 实际放行=4（targetType (arm early-only)）
- **机制**：该臂原意是拦「早买点历史最高已较发行地板涨 ≥150%」的拉升追高；但「高 ATH」在极早秒级（4~5.15s）多为单一首块拉盘尖峰（追高接盘），而 tokenAgeSec ≥6s（约 13 个 BSC 块之后）仍维持高 ATH 的票已跨越早期尖峰、承受过一轮抛压，属于持续成交的强势票。新五窗 sole 分层中 age≥6 的 4 条全部为赢家（w1 ZecPad、w3 YANG、w4 SHEEP/天堂的），age ≤5.15 则盈亏混杂/多数亏损。因此给该臂加一条豁免分支：tokenAgeSec ≥6 时不再因 ATH 高而拒。
- **因子含义**：tokenAgeSec = 代币创建至今秒数（FA 既有键，fire 帧可得；与触发条件 tokenAgeSec 同源）；athVsFloorPct = 全史最高可靠价相对发行地板的涨幅 %（FA 既有键）。两者都是 fire 帧 as-of 可得，无前视、无新键。
- **改法含义**：src/market-analysis/factor-pre-buy-check.js 的 armMmEarlyHighAth 增加 tokenAgeSec 判断：hit 从 athVsFloorPct>=150 改为 athVsFloorPct>=150 AND tokenAgeSec<6（tokenAgeSec 缺失/非有限数按原行为 fail-open 即不豁免，保守）。该臂 early-only；不改触发条件/主包/其它类型；零新 FA 键。
- **拟落形式**：athVsFloorPct >= 150 AND tokenAgeSec < 6（conditionShape=evidence_gated，conditionCount=2）；2 条件 AND：主条件（athVsFloorPct>=150）+ 同机制证据门（tokenAgeSec<6=仍处于极早期尖峰窗）；实现为豁免分支，非新增 OR 臂；仅 early policy 激活
- **阈值空档**：sole 子集 tokenAgeSec 值：负票全部 ≤5.15（4/4.1/4.25/4.35/4.55/4.6/4.85/5.15），正票 age≥6 四连（6/6.55/11.35/13.45）+ 善 4.35 / 羴 5.1 仍被拦；全体 blocked 分布 4~14s 连续（age≥6 共 221 条命中翻转、其中 217 条多臂共拦仍被拦）。
- **静态证据（target / blocked 反事实）**：n=4，4 胜（100%），mean=201.05%，median=67.11%，hyp=+1.6084 B，ex-top1=52.72%，ex-top2=45.04%，ex-top3=23.96%，ret600 均值=211.33%，max600 均值=330.39%，min600 均值=-18.97%（最差 -35.076%），max600≥100=4，ret300≤-20%=0，top5/bigWinner=0/0
- **逐窗**：w0:— · w1:1/23.96% · w2:— · w3:1/68.09% · w4:2/356.09%
- **近窗 w0/w1**：n=1，胜率=100%，mean=23.96%，hyp=0.0479 B
- **放行 tokens**：w1:mm_early_confirm:ZecPad（ret300 23.958% / max600 215.656% / min600 -3.117%）；w3:mm_early_confirm:YANG（ret300 68.086% / max600 230.06% / min600 -23.011%）；w4:mm_early_confirm:SHEEP（ret300 646.045% / max600 646.045% / min600 -14.689%）；w4:mm_early_confirm:天堂的（ret300 66.129% / max600 229.801% / min600 -35.076%）
- **全池反事实**：池=5666 信号（执行 385 / 被拦 5281），放行 4 条：按类型 {"mm_early_confirm":4}；按窗 {"w1":1,"w3":1,"w4":2}；hyp=+1.6084 B、mean=201.05%、ex-top2=45.04%、ex-top3=23.96%、top5Miss=0、bigWinnerMiss=0；坏票反证 ret300≤-20% 0 条、min600≤-50% 0 条、最差 min600 -35.076%
- **hit 翻转 / 残余拦截**：{"scope":"mm_early_confirm","totalFlipped":221,"soleReleased":4,"multiStillBlocked":217,"remainingArmsOnFlipped":{"mm_heavy_sell_pressure":18,"mm_giant_buy_block":22,"mm_double_giant_block":102,"mm_big_buyer_dumping":14,"mm_burst_then_dry":45,"mm_holder_stall":41,"mm_post_peak_dry":70,"mm_first_big_buy_stale":34,"mm_holder_recent4_no_growth":60,"mm_early_wave_crowd":60,"mm_early_low_block_net_buy":53,"mm_early_holders_crowded":75,"mm_notorious_holder":22,"mm_fast_block_pull":25,"mm_launch_break_big_age":5,"mm_early_weak_momentum":18,"mm_early_first_block_pump":60,"mm_early_never_dipped_floor":56,"mm_early_low_exact_sell":48,"mm_first_big_buy_blocks":18,"mm_thin_main_blocks":5,"mm_early_real_holders_thin":17,"mm_micro_bundle_streak":1,"mm_no_buyer_after_first_wave":1,"mm_dev_partial_sell":20,"stuffing_gate":7,"mm_holder_fast_drawdown_rebound":1}}
- **台账核对**：T336 三窗引擎 A/B +0.3358B 使该臂落地，非放宽；T427 旧五窗审视「整体/阈值放宽」结论 keep/不放宽；本豁免分支为新机制分支 + 新五窗证据，需 skeptic 裁定是否允许进 A/B，重复放宽方向须带新证据。
- **风险 flags**：very_thin_n_4、post_hoc_exempt_branch、multiple_testing_risk、recent_positive_n1、solo_driver_ex_top1_52.7、evidence_gated_2cond、requires_full_pool_ab
- **风险披露**：
  - n=4 极薄：全胜但 2 条来自 w4（SHEEP +646%、天堂的 +66%），w3 YANG +68%，w1 ZecPad +24%；SHEEP 单票贡献 646/804 = 80% 的 totalHyp（ex-top1 仍 +52.7%）
  - 本豁免分支来自对 15 条 sole 信号 × 37 因子 × 阈值的单因子事后扫描（高 ex2 命中数十个）→ 多重检验/过拟合风险高，必须 skeptic 严格审查
  - 阈值 6s 位于 sole 子集空档 5.15→6.0；全体信号 age 连续，age≥6 时命中翻转 221 条（217 仍被其它臂拦）
  - 机制解释「≥6s 已跨早期尖峰」为后验故事：善（4.35s,+98%）与 羴（5.1s,+202%）仍在被拦区，说明 6s 并非纯结构断层
  - 若该项被否，可考虑 backlog A2-B1（阈值 150→178，n=12 但近窗负 + T427 已判不放宽）
  - 静态 hyp 非卖腿实际收益；须完整五窗 A/B

## Backlog（不占正式候选名额；含理由）

| id | 方向 | 臂 / 动作 | 放行 n | 胜率 | mean | ex-top2 | 近窗 | hyp | 理由 |
|---|---|---|---:|---:|---:|---:|---|---:|---|
| A2-B1 | relax | mm_early_high_ath: athVsFloorPct 150 → 178 | 12 | 50% | 75.57% | 5.91% | 4/-25.77% | 1.8136 B | n=12、mean +75.6%、hyp +1.814B、ex-top2 +5.9%、6 条 max600≥100；但近窗 4 条 -25.8%（劣于 early 基线近窗 -9.0%）、由旧窗 w4/w3 驱动、T427 旧五窗已判不放宽不改线；按「近期窗口优先」降级 backlog，不占正式候选名额。 |
| A2-B5 | exempt | mm_early_wave_crowd: exempt branch: launchBigBuyBnb < 1.9183 | 4 | 75% | 26.75% | 2.72% | 3/32.11% | 0.214 B | n=4、mean +26.8%、近窗 3/+32.1%、ex-top2 +2.7%、hyp 仅 +0.214B、max600≥100=0；量级弱且机制不清（首波钱包≥14 但无大单首买），backlog。 |
| A2-B2 | exempt | mm_early_high_ath: exempt branch: earlyReturn < 90 | 9 | 66.67% | 114.16% | 25.68% | 2/1.45% | 2.0549 B | n=9、mean +114.2%、ex-top2 +25.6%、近窗 2/+1.4%（ZecPad +24/何以绵绵 -21）；但同臂已有 A2-3，且为多因子事后扫描命中、边界 85.2~91.5 仅 sole 空档；避免同臂堆叠候选，留 backlog 供 skeptic 指定替代分支。 |
| A2-B3 | exempt | mm_early_holders_crowded: exempt branch: maxBlockBuyBnb > 0.8 | 4 | 100% | 98.68% | 70.61% | 1/33.96% | 0.7894 B | n=4 全胜（0.79 空档以上：0.984/0.991/1.503×2），mean +98.7%、ex-top2 +70.6%、近窗 1/+34.0%、hyp +0.789B、max600≥100 3/4；但阈值 0.8 恰贴 w1 负票最大值 0.7856 与 w0 村长 0.792（事后调边界风险高），且与 A2-2（阈值 31）重叠 4/4；列为 A2-2 的备选/exempt 分支，不作正式候选。 |
| A2-B4 | exempt | mm_early_holders_crowded: exempt branch: devSelfBuySupplyPct < 1.0 | 3 | 100% | 120.25% | 107.26% | 0/null% | 0.7215 B | n=3 全胜（我们 ×2 + 温暖小羊），mean +120.3%、ex-top2 +107.3%、hyp +0.722B、无近窗；边界 0.592→1.72（紧贴 w1 7 条 1.7217 负票群），事后边界嫌疑且无近窗证据 → backlog。 |
| A2-B6 | remove_gate | mm_holder_stall: remove from mm_early_confirm policy（本类型） | 3 | 33.33% | 60.51% | -47.01% | 0/null% | 0.363 B | sole=3（w2 1、w3 2；无近窗）mean +60.5% 但 ex-top2 -47.0%，由 翔 +262% 单票驱动；拆门不稳健、无近窗证据 → backlog。 |
| A2-B7 | remove_gate | mm_uniform_buy_amount: remove from mm_early_confirm policy（本类型） | 5 | 40% | 18.38% | -30.52% | 2/-28.2% | 0.1838 B | sole=5 mean +18.4% 但中位 -12.5%、ex-top2 -30.5%、近窗 2/-28.2%（BTC/666 均负）→ 不稳健，backlog。 |
| A2-B8 | exempt | mm_early_low_exact_sell: cross-type only: high_momentum_cool_turnover 单独去激活（非本类型候选） | 11 | 45.45% | 50.42% | -7.62% | 4/63.71% | 1.1093 B | 该臂对 mm_early_confirm sole=25 mean -30.3% 稳拦对（GD-IP-6 否决）；仅 high_momentum_cool_turnover sole 11 条 mean +50.4%（ex-top2 -7.6%）。跨类型 policy 改动非本流程目标且该类型未具名，仅留观察，不在 mm_early_confirm 提案。 |
| A2-B9 | relax | mm_giant_buy_block: 阈值 3 → 4 / 5（或整臂移除） | 7 | 57.14% | 108.43% | 22.5% | 5/178.89% | 1.518 B | 3→4/4.5 释出 4 条（纳入 w2 galaxy -70.3%，ex-top2 +110 仍正但不如 3.2 的 +290）；3→5/移除释出 7 条（含 3 条 older 混合票，ex-top2 +22.5%，hyp +1.518B）；均弱于 3→3.2，留 backlog 备查。 |

## 逐臂误伤审计（gateInjuryReview — 28 条激活臂 + stuffing 隐式门）

| 臂 | 条件 | 作用域 | any/primary/sole/multi | 逐窗 sole (w0..w4) | sole mean/win | ex-top2 | 近窗 sole | verdict | 理由 |
|---|---|---|---|---|---:|---:|---|---|---|
| `mm_heavy_sell_pressure` | blkNetBuyRatioPct < 0 AND currentVsLaunchPct > 110 | shared: mm_early_organic_momentum,high_momentum_cool_turnover,market_maker_regular_pit,mm_early_confirm | 20/20/0/20 | 0/0/0/0/0 | — | — | — | **keep** | sole=0（20 条全部多臂共拦；去本臂后仍有其它臂拦截），放宽/拆门可释出 0 条；全局 sole=0；阈值扫描（blkNetMax 0→-1/-5/-10/-20、cvMin 110→120/150/200/300）全程 0 释出。 |
| `mm_notorious_holder` | notoriousWalletCircPct >= 10 AND notoriousWalletSupplyPct >= 5 | shared: market_maker_regular_pit,mm_early_confirm | 64/64/4/60 | 1/0/0/1/2 | -3.78% / 25% | -49.55% | 1/128.15% | **keep** | sole=4（w0 Mask +128.1%、w3 金羊 -44.2%、w4 PQSH 两条 -47.7/-51.4），全窗均值 -3.78%、胜率 25%、ex-top2 -49.55%，正贡献由 w0 单票 Mask 驱动；阈值放宽（circ≥20/26/31/36、sup≥6/8/10）只释出负票或全 4 条（ex-top2 -49.6）；4/4 近窗仅 1 条。维持 keep。 |
| `mm_giant_buy_block` | maxBlockBuyBnb >= 3 | shared: mm_early_organic_momentum,high_momentum_cool_turnover,market_maker_regular_pit,mm_early_confirm | 27/11/0/27 | 0/0/0/0/0 | — | — | — | **loosen_threshold** | 本类型 sole=0（27 条全部多臂共拦 → 本类型单改释放 0 条）；但 shared arm 全局 sole=7：阈值 3→3.2 释出 3 条（w0 high_momentum 活出个羊 +325.4%、w1 high_momentum 美祥善 +321.2%、w1 mm_early_organic Pampuh +290.3%），100% 胜、mean +312.3%、hyp +1.874B、ex-top2 +290.3%、max600≥100 3/3、近窗 3/3 全为释放；最差 min600 -35.4%。3→5 才纳入 4 条混合票（ex-top2 +22.5%，旧轮 G-P-20261220-1 3→5 旧窗 ex-top2 -40.8% 否决，本例改窄到 3.2 并基于新五窗近窗证据）。 |
| `mm_double_giant_block` | top2BlockBuyBnb >= 2.6 | shared: market_maker_regular_pit,mm_early_confirm | 193/133/3/190 | 0/1/2/0/0 | -44.51% / 0% | -51.56% | 1/-45.36% | **keep** | sole=3 全负（w1 羊福 -45.4%、w2 FOS -51.6%、w2 모두아이 -36.6%），mean -44.5%、ex-top2 -51.6%；any 193 中 190 多臂共拦；阈值 2.6→3/3.5/4 释出 2 条全负、→5+ 释出 3 条全负。keep。 |
| `mm_big_buyer_dumping` | dumpingBuyerMaxBuyBnb >= 1.5 AND dumpingBuyerLastSellSec <= 10 | shared: mm_early_organic_momentum,high_momentum_cool_turnover,market_maker_regular_pit,mm_early_confirm | 21/0/0/21 | 0/0/0/0/0 | — | — | — | **keep** | sole=0（21 条全部多臂共拦）；阈值放宽 maxBuy 1.5→2/2.5/3/4、lastSell 10→5/3 均 0 释出。keep。 |
| `mm_fast_block_pull` | tradedBlkChg10Pct >= 50 | shared: market_maker_regular_pit,mm_early_confirm | 45/35/3/42 | 0/1/2/0/0 | -24.61% / 0% | -50.85% | 1/-20.67% | **keep** | sole=3 全负（w1 苹果 -20.7%、w2 LIAR -2.3%、w2 KICK -50.9%），mean -24.6%；阈值 50→60/80/100/130 全负；全局 sole=9 中 regular 6 条 mean -22.2%，无正放宽空间。keep。 |
| `mm_burst_then_dry` | maxBlockBuyBnb >= 1.41 AND postPeakLiqPct < 15 | shared: market_maker_regular_pit,mm_early_confirm | 69/8/0/69 | 0/0/0/0/0 | — | — | — | **keep** | sole=0（69 条全部多臂共拦）；阈值放宽 maxBlock 1.41→1.8/2.5/3/4、postPeak 15→12/10/8/5 均 0 释出。keep。 |
| `mm_holder_stall` | holderTrendMedianUp === 0 | shared: suspected_weak_zhuang,smart_money_trend_climb,steady_trend_climb,mm_early_organic_momentum,high_momentum_cool_turnover,market_maker_regular_pit,mm_early_confirm | 72/38/3/69 | 0/0/1/2/0 | 60.51% / 33.33% | -47.01% | 0/—% | **keep** | sole=3（w2 GOAT -47.0%、w3 鬼脸小猫 -33.9%、w3 翔 +262.5%），无近窗；mean +60.5% 但 ex-top2 -47.0% = 单人 翔 驱动；阈值不可调（===0），拆门由单票驱动且无近窗证据 → keep。 |
| `mm_early_high_ath` | athVsFloorPct >= 150 | early-only | 341/137/15/326 | 1/3/0/4/7 | 50.66% / 40% | -6.75% | 4/-25.77% | **exempt_branch** | sole=15 mean +50.7% 但 ex-top2 -6.8%；近窗 4 条（w0 BTC -45.6%、w1 YANGYANG -60.4%、w1 何以绵绵 -21.1%、w1 ZecPad +24.0%）mean -25.8% 劣于 early 执行基线近窗 -9.0%。整体拆门/阈值 150→178（释 12 条 hyp +1.814B、ex-top2 +5.9%、6 大赢，但近窗 4/-25.8%、旧窗 w4/w3 驱动，且 T427 旧五窗已判不放宽）仅列 backlog。改评豁免分支 tokenAgeSec>=6：释出 4 条全胜（w1 ZecPad +24.0%、w3 YANG +68.1%、w4 SHEEP +646.0%、w4 天堂的 +66.1%），mean +201.0%、hyp +1.608B、ex-top2 +45.0%、近窗 1/+24.0%；n=4 薄且为事后因子扫描，见候选 A2-20261221-3。 |
| `mm_early_low_exact_sell` | exactRoundTripSellSharePct < 20 | shared: high_momentum_cool_turnover,mm_early_confirm | 163/76/25/138 | 2/3/9/7/4 | -30.3% / 8% | -36.27% | 5/-43.61% | **keep** | sole=25 mean -30.3%、胜率 8%、中位 -36.5%、近窗 5/-43.6%、max600≥100=0；阈值放宽 20→10/5/1 释出 5 条全负（mean -31.8%）；全局 sole 36（high_momentum 11 条 +50.4%）但阈值无法把 0 分位好票与 early 0 负票分开；GD-IP-6/T336/T337 已定不豁免、维持。keep。 |
| `mm_thin_main_blocks` | launchBuyBundleWaves >= 2 AND launchBundleWaveMinWallets >= 8 AND launchBundleWaveMaxWalletBnb <= 0.17 | shared: market_maker_rhythm_pit,market_maker_low_pit,mm_early_organic_momentum,high_momentum_cool_turnover,market_maker_regular_pit,mm_early_confirm | 19/8/1/18 | 0/0/0/1/0 | -42.28% / 0% | null% | 0/—% | **keep** | sole=1（w3 PORSCHE -42.3%）；any 19 中 18 多臂共拦；阈值放宽各子句最多释 1 条且为负。keep。 |
| `mm_micro_bundle_streak` | microBundleBlockStreak >= 3 | shared: market_maker_rhythm_pit,market_maker_low_pit,market_maker_regular_pit,mm_early_confirm,late_pit_shakeout_reclaim,market_maker_late_pit | 4/2/0/4 | 0/0/0/0/0 | — | — | — | **keep** | sole=0（4 条全部多臂共拦）；阈值 3→2/1 均 0 释出。收紧方向 P-20261220-12 属 A1/backlog，不属本流程。keep。 |
| `mm_uniform_buy_amount` | buyAmountCoreRatio <= 2.2 AND buyAmountCoreCount >= 10 | shared: market_maker_rhythm_pit,market_maker_low_pit,market_maker_regular_pit,mm_early_confirm,late_pit_shakeout_reclaim,market_maker_late_pit | 12/8/5/7 | 1/1/2/0/1 | 18.38% / 40% | -30.52% | 2/-28.2% | **keep** | sole=5（w2 淘淘 +132.6%、w4 我羊你啊 +50.9%、w1 666 -12.5%、w2 M69Q -35.1%、w0 BTC -43.9%），mean +18.4% 但中位 -12.5%、ex-top2 -30.5%、近窗 2/-28.2%；ratio 放宽会全释出/更差，count 放宽释 4 条 ex-top2 -28.2%。keep。 |
| `mm_dev_partial_sell` | devSelfBuySupplyPct >= 7.5 AND devHoldSupplyPct >= 6 AND devHold/devSelfBuy in (50%,75%] | shared: market_maker_rhythm_pit,market_maker_low_pit,mm_early_organic_momentum,high_momentum_cool_turnover,market_maker_regular_pit,mm_early_confirm,late_pit_shakeout_reclaim,market_maker_late_pit | 34/2/0/34 | 0/0/0/0/0 | — | — | — | **keep** | sole=0（34 条全部多臂共拦 → 本类型 0 释出）；全局 sole 仅 organic 4 条混合（mean +30.5% 但 ex-top2 -53.1%），不构成稳健放宽。keep。 |
| `mm_no_buyer_after_first_wave` | launchFirstSecondBuyBnb >= 1.47 AND launchPostFirstSecondMaxWalletBuyBnb < 0.21 | early-only | 20/12/5/15 | 0/1/2/2/0 | -34.32% / 0% | -47.21% | 1/-41.22% | **keep** | sole=5 全负（w3 黄羊 -11.1%、w3 小梅 -18.9%、w1 借来的牛 -41.2%、w2 Catfooding 两条 -54.2/-46.2），mean -34.3%；阈值放宽释 3/5 条全负。keep。 |
| `mm_post_peak_dry` | postPeakLiqPct < 16 | early-only | 182/56/13/169 | 1/5/1/5/1 | -10.88% / 23.08% | -30.56% | 6/-21.95% | **keep** | sole=13 mean -10.9%、近窗 6/-21.9；仅 w4 UNLOST +182.1% 一票大赢，其余 12 条负或微正；阈值放宽 16→14/12/8/5/2 全程负。keep。 |
| `mm_first_big_buy_blocks` | tradedBlkCountSinceFirstBigBuy05 < 5 OR tradedBlkCountSinceFirstBigBuy08 < 5 | early-only | 130/54/35/95 | 3/7/10/8/7 | -17.8% / 20% | -25.43% | 10/-31.22% | **keep** | sole=35 mean -17.8%、胜率 20%、近窗 10/-31.2%；阈值 5→4/3/2/1 均负（T=3 释 23 条 mean -12.9%）；05/08 子分支（05<5∧08<5、05>=5∧08<5、08 null）全部负。keep。 |
| `mm_first_big_buy_stale` | tokenAgeSecSinceFirstBigBuy08 > 20 | early-only | 58/4/0/58 | 0/0/0/0/0 | — | — | — | **keep** | sole=0（58 条全部多臂共拦）；阈值 20→25/30/40/60/120 均 0 释出。keep。 |
| `mm_launch_break_big_age` | minVsFirstPricePct < 0 AND tokenAgeSecSinceFirstBigBuy08 > 11 | early-only | 11/0/0/11 | 0/0/0/0/0 | — | — | — | **keep** | sole=0（11 条全部多臂共拦）；年龄放宽 11→15/20/30/60 均 0 释出。keep。 |
| `mm_holder_recent4_no_growth` | holderRecent4BlockNetChange <= 0 | shared: mm_early_organic_momentum,high_momentum_cool_turnover,mm_early_confirm | 96/9/3/93 | 0/2/1/0/0 | -25.12% / 33.33% | -45.22% | 2/-15.07% | **keep** | sole=3（w1 蔡徐 -38.2%、w1 Chapel +8.0%、w2 SNOWGUY -45.2%），mean -25.1%、近窗 2/-15.1%；阈值放宽（<=-1/-2/-5/-10）释出同 3 条不稳健。keep。 |
| `mm_holder_fast_drawdown_rebound` | holderFastDrawdownHit===1 AND abs>=3 AND dropBlocks<=3 AND recBlocks<=4 AND recMs<=2000 AND jump>=5 | early-only | 8/2/2/6 | 0/0/0/2/0 | -35.16% / 0% | null% | 0/—% | **keep** | sole=2 全负（w3 两条，mean -35.2%）；各子阈值放宽最多释 2 条负。keep。 |
| `mm_early_real_holders_thin` | holdersExSybil <= 9 | early-only | 134/33/22/112 | 1/6/1/10/4 | -22.55% / 9.09% | -32.79% | 7/-30.06% | **keep** | sole=22 mean -22.6%、胜率 9.1%、近窗 7/-30.1%、max600≥100 仅 2 条；阈值放宽 9→8 释 6 条 mean +0.26% 但 ex-top1 -25.6%、近窗 2/-18.1%；该臂 T430 刚于 2026-12-20 落地（+0.0855B），无放宽证据。keep。 |
| `mm_early_wave_crowd` | launchFirstWaveWallets >= 14 | early-only | 172/20/15/157 | 4/3/4/1/3 | -19.92% / 20% | -30.8% | 7/-8.68% | **keep** | sole=15 mean -19.9%、近窗 7/-8.7%；阈值放宽 14→15..23 全负（mean -13.8..-23.7%）；豁免分支 launchBigBuyBnb<1.9183 释 4 条 mean +26.8%、近窗 3/+32.1% 但 hyp 仅 +0.214B、max600≥100=0、机制弱，列 backlog。keep。 |
| `mm_early_first_block_pump` | firstBlockRiseFromLaunchPct >= 71.84 | early-only | 142/13/4/138 | 0/1/1/0/2 | -27.94% / 25% | -41.61% | 1/-46.75% | **keep** | sole=4（w1 无用 -46.8%、w4 柴犬 -31.7%、w4 Kekoa +3.2%、w2 137 -36.5%），mean -27.9%、近窗 1/-46.8%；阈值 71.84→80+ 均负。keep。 |
| `mm_early_weak_momentum` | earlyReturn <= 32.45 | early-only | 72/4/3/69 | 0/0/1/1/1 | -20.56% / 0% | -27.44% | 0/—% | **keep** | sole=3 全负（w4 GOAT -27.4%、w3 BTC -7.1%、w2 问号猫 -27.1%），mean -20.6%；阈值 32.45→25/20/10/0/-20 释出同 3 条全负。keep。 |
| `mm_early_never_dipped_floor` | launchMinVsFloorPct >= 59.83 | early-only | 118/3/2/116 | 0/1/0/0/1 | -21.58% / 50% | null% | 1/3.2% | **keep** | sole=2（w1 海鈴 +3.2%、w4 加速主义 -46.4%），mean -21.6%；阈值放宽释 2 条不稳健。keep。 |
| `mm_early_low_block_net_buy` | blkNetBuyRatioPct <= 15.56 | early-only | 89/5/4/85 | 1/0/1/2/0 | -42.71% / 0% | -45.8% | 1/-40.92% | **keep** | sole=4 全负（w3 金羊 -38.3%、w3 比羊德 -44.8%、w2 GOAT -46.8%、w0 Chill Yang -40.9%），mean -42.7%；阈值放宽仅释负/全集合。keep。 |
| `mm_early_holders_crowded` | holdersExDust >= 24 | early-only | 146/13/12/134 | 2/7/1/2/0 | -1.81% / 33.33% | -27.52% | 9/-42.49% | **loosen_threshold** | sole=12 mean -1.81% 但近窗 9/-42.5%（整体拆门负）；阈值 24→31 只释出 holdersExDust 24-30 的 5 条（w0 ATC +34.0%、w0 村长 -36.6%、w2 温暖小羊 +123.4%、w3 我们 ×2 +107.3/+130.1%），mean +71.6%、胜率 80%、hyp +0.716B、ex-top2 +34.9%、max600≥100 3/5；w1 的 7 条（holders 34-42）全负仍拦；阈值 31-34 同释出、≥35 纳入 w1 负票（近窗 6/-35.5%），31 为近阈最优平台；见候选 A2-20261221-2。 |
| `stuffing_gate` | exactEqualBlockMaxWallets >= 8（BP 门链最前；policy buyPoint=stuffingOnly） | implicit: policy.buyPoint=stuffingOnly（BP 塞单门，非 factorCheckArmActivate） | 15/1/1/14 | 0/1/0/0/0 | 14.11% / 100% | null% | 1/14.11% | **keep** | 本类型 sole=1（w1 孤独小人 +14.1%、max600 53.4%）；1 条多臂共拦中 stuffing_gate 出现多次；BP77 为用户明裁代码门例外，audit tf 未含 exactEqualBlockMaxWallets，无法做阈值放宽评估，维持 keep。 |

## 触发条件因子子句放宽评估（12 条）

| 子句 | 放宽方向 | 分布（median / p10–p90） | 近边界样本 | 近边界 mean/胜率/大赢 | 跨类型 near-miss | verdict | 理由 |
|---|---|---|---:|---|---:|---|---|
| `tokenAgeSec >= 4` | lower_threshold | 7.45 / 4.3–21.02 | n=62（±0.2） | -9.87% / 20.97% / 14 | n=71（mm_early_organic_momentum:37,market_maker_rhythm_pit:1,high_momentum_cool_turnover:10,market_maker_regular_pit:23） | **keep** | 抬高 age 历史 T402 已砍 <4s；近边界 4~4.2s 62 条 mean -9.87%、胜率 21.0%、max600≥100 14 条（多数负）；放宽下界会把低质量秒级追高放进来 → keep。 |
| `actTotalBnb >= 2.1` | lower_threshold | 3.61 / 2.24–7.21 | n=125（±0.2） | 5.84% / 27.2% / 28 | n=0（—） | **keep** | T424b 五窗已从 2.5 下调至 2.1（移除组净 -0.110B）；近边界 2.1~2.3 125 条 mean +5.84%、胜率 27.2%，但仅本类型已触发信号可见，含 normal 的全 universe 审计缺失；继续下探会放进更低成交额坏票 → keep（如要评估需全 P29 未分类信号审计）。 |
| `tradesPerSecSinceLaunch >= 1.5` | lower_threshold | 2.94 / 1.76–5.47 | n=67（±0.2） | 5.36% / 31.34% / 15 | n=18（market_maker_late_pit:15,high_hold_retail:3） | **keep** | 前提确认线已放宽至 1.3（confirmCondition），分类判据仍 1.5；近边界 1.5~1.8 67 条 mean +5.36%；跨类型 near-miss 18 条（late_pit 15/HHR 3，mean +6.88%，exec 仅 2）；放宽主要影响 normal/later 类型，需全信号审计 → keep。 |
| `blockGapLe1Pct16 >= 80` | lower_threshold | 87.5 / 81.25–100 | n=300（±4） | 1.89% / 22% / 61 | n=0（—） | **keep** | 块间隔 ≤1 块占比 ≥80% 是每块有交易节奏核心；近边界 80~84 共 300 条 mean +1.89%、胜率 22%；前提确认已放宽到 75 而分类判据维持 80；未放宽 → keep。 |
| `bundle2WalletBnbSharePct >= 60` | lower_threshold | 87.34 / 66.24–100 | n=50（±3） | -7.71% / 22% / 9 | n=0（—） | **keep** | 近边界 60~63 共 50 条 mean -7.71%、胜率 22%；放宽下界会放进明显亏损票；keep。 |
| `firstBlockBuySupplyPct < 25` | raise_upper_bound | 9.64 / 3.22–17.94 | n=46（±5） | 12.02% / 28.26% / 14 | n=0（—） | **keep** | T376 已从 20 放宽至 25；近边界 20~25 共 46 条 mean +12.02% 但仅 1 条成交、样本薄；再抬上界无全 universe 证据 → keep。 |
| `launchBundleClusterSharePct <= 40` | raise_upper_bound | 25.8 / 13.4–37.5 | n=234（±8） | 11.83% / 29.06% / 60 | n=0（—） | **needs_evidence** | 近边界 32~40 共 234 条 mean +11.83%、胜率 29.1%、max600≥100 60 条，是全部子句中近边界最厚且偏正的一段；但 audit 仅含已分类/已触发信号，抬上界会主要影响 normal（未记录）与 posterior 类型；缺全信号池审计 → needs_evidence，不产正式候选。 |
| `currentVsLaunchPct >= 80` | lower_threshold | 119.57 / 87.07–188.68 | n=59（±4） | -9.54% / 16.95% / 7 | n=0（—） | **keep** | 近边界 80~84 共 59 条 mean -9.54%、胜率 16.9%；放宽下界放进低位坏票；keep。 |
| `currentVsLaunchPct <= 300` | raise_upper_bound | 119.57 / 87.07–188.68 | n=21（±60） | 49.8% / 38.1% / 7 | n=5（market_maker_rhythm_pit:5） | **keep** | T385 已从 600 收到 300（>200 稀疏噪声，late_pit >500 净负）；近边界 240~300 共 21 条 mean +49.8% 但成交 0 条、另 5 条 rhythm_pit 在更前位不受影响；抬上界需全 universe 证据 → keep。 |
| `tradedBlkCount >= 5` | lower_threshold | 8 / 5–20 | n=100（±0.25） | -0.81% / 24% / 27 | n=0（—） | **keep** | 近边界 5~6（<7）100 条 mean -0.81%、胜率 24%；降低到 4 放进近零收益坏票；keep。 |
| `tradedBlkCount <= 70` | raise_upper_bound | 8 / 5–20 | n=7（±14） | -21.33% / 28.57% / 2 | n=17（market_maker_late_pit:12,high_hold_retail:5） | **keep** | 近边界 56~70 共 7 条 mean -21.33%；near-miss 其它类型 17 条（late_pit 12/HHR 5，mean -10.9%）；放宽无正收益证据 → keep。 |
| `minMaxBlockSpan >= 5` | lower_threshold | 6 / 5–9 | n=260（±0.25） | -8.37% / 19.62% / 47 | n=0（—） | **keep** | 近边界 5~6（<7）260 条 mean -8.37%、胜率 19.6%；降低下界放进负收益票；keep。 |

## 跨类型观察（不属于 mm_early_confirm 正式候选，供 Lead 转交 / 参考）

- `mm_giant_buy_block`：阈值 3→3.2 全局释出 3 条近窗强赢家（high_momentum_cool_turnover 2 + mm_early_organic_momentum 1）；mm_early_confirm 本类型 sole=0，但该臂在 early policy 激活面被审计，按全池口径列正式候选 A2-20261221-1。
- `mm_early_low_exact_sell`：high_momentum_cool_turnover sole 11 条 mean +50.4%（early 25 条 -30.3%）；阈值无法分离（双方 exactRoundTripSellSharePct 均集中 0），仅留 A2-B8 backlog。
- `mm_dev_partial_sell`：全局 sole 仅 mm_early_organic_momentum 4 条（mean +30.5%、ex-top2 -53.1%），不稳健；early 无 direct 释出。
- `mm_reg_act15s_overheated / high_hold_* / mm_exact_roundtrip / high_hold_gap90 等`：全局 sole 存在若干正向单因子口袋，但属于其它 pointType 的激活臂（非 mm_early_confirm policy），且由对应类型分析流程负责；本审计不越权提案。

## 台账核对

- **GD-IP-6 / T336 / T337** — mm_early_low_exact_sell 不豁免/维持：已按 keep；本轮 sole 25 全负 corroborates，无重复提案
- **T427（旧五窗 early 因子过滤分析）** — mm_early_high_ath 不放宽/不改线；其余 21 臂无稳健误拦：本轮整体阈值 150→178 仍近窗负 → 降级 backlog A2-B1；新增 tokenAgeSec>=6 豁免分支作为新机制证据需 skeptic 裁定（重复方向新分支）
- **G-P-20261220-1（旧五窗 mm_giant_buy_block 3→5 否决）** — sole ex-top2 -40.79% 否决：本轮改窄为 3→3.2 + 新五窗近窗 3/3 全胜证据，列 A2-20261221-1，需重新 skeptic/A/B
- **T430（mm_early_real_holders_thin 新落 +0.0855B）** — 新臂不放宽：keep；放宽 9→8 ex-top1 -25.6% 不稳健
- **T313 续二十三（做市卖出侧否证）** — 卖出侧快止损/止盈/门豁免不落：本审计不涉及卖侧，未重提
- **T106 / T315 / T368 / T384 / T432** — 旧门/否证/组合臂：已核对，无重复方向；P-7 6 原子臂逐条 verdict 覆盖
- **结论**：无需要复活或重复的已否证方向；两个高优先候选（A2-20261221-1/2）为新五窗新证据/新臂阈值审计产出；A2-20261221-3 为同臂新豁免分支，已标重复放宽方向需 skeptic 审查。

## 备注与经验

- 审计期间工作树曾出现并行会话 FP145 老门清理改动（后由并行会话提交 020ee69a）；本审计输入严格以 baseline-run.json 锁定的 commit 151f4740 / PT286 / FP144 / SPT6 / v175 与五窗 audit 为准，未依赖 FP145 行为，全部结论版本口径=FP144。
- 审计只读，未改代码/库/git；本地分析脚本在 logs/_*.cjs / logs/_injury*.json 用完已清理。
- formal candidates = 3（A2-20261221-1/2/3），均一次只动一个原子臂/一个阈值或一个豁免分支，遵守门控简单原则（v0.2.16）；其余全部 keep/backlog。
- A2-20261221-1 为共享臂跨类型候选（对 mm_early_confirm 直接释出 0）；如 Lead 要求严格 targetType 直接效应，可将其降级/转交并保留 A2-20261221-2/3（2 条仍满足正式候选 2-5）。
- 候选统计均为 in-sample 静态 hyp，未做置换 p（样本 n<=5 时置换无意义）；披露了多重检验/单票驱动/近窗稀疏/空档仅存在于 sole 子集等风险；最终以 skeptic pre_ab + 全局五窗 A/B 为准。

- gate-injury 的 sole 子集阈值空档 ≠ 全体阻塞分布空档：mm_early_holders_crowded 24→31 在 sole 集 30→34 有空档，但全体 blocked 在 31-33 仍有 20 条（均多臂共拦）；报告阈值空档必须同时给全体分布与 multi hit 翻转计数。
- 共享臂阈值放宽的收益可能完全落在其它 pointType（如 mm_giant_buy_block 3→3.2 对 early 释出 0，对 high_momentum/organic 释出 3 条 +300% 近窗赢家）；必须同时算 target-type 释出与全池释出并按类型拆解，且不能把 target-type 零效应隐藏为「无候选」。
- 对单臂 sole 极小的臂（多数高嫌疑分臂 sole 1~4、multi 90%+），拆/放宽单臂几乎不释放信号；应先看 residualAfterRemove 与全池 sole 再评估，避免被 any 口径 ret300 正误导。
- 近期窗口优先下，旧窗驱动的宽平台（如 early_high_ath 150→178：n=12 hyp+1.81B 但近窗 4/-25.8%）只能进 backlog；改找「近窗正 + 机制可解释」的窄分支（如 tokenAgeSec>=6）并明确披露事后扫描与 n=4 风险交 skeptic 判。

## 交接

- 产物：`strategy-loop-runs/loop-20261221-0018Z/findings/pointtype-injury-mm_early_confirm.json` / `.md`
- 候选：A2-20261221-1（relax，共享臂 mm_giant_buy_block 3→3.2，全池近窗 3 胜）、A2-20261221-2（relax，mm_early_holders_crowded 24→31，本类型 5 条）、A2-20261221-3（exempt，mm_early_high_ath 豁免 tokenAgeSec≥6，本类型 4 条全胜）
- 下一步：Lead 合并/skeptic pre_ab → 全局五窗 A/B → post_ab；所有候选均需完整性三条全 0；A2-20261221-1 需按类型拆解。
