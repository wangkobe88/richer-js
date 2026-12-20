# Strategy Loop 迭代报告 — loop-20261220-1355Z

> 模式：**interactive**（A/B 执行完毕，post_ab 终审完成；落定建议交 Boss/main 执行合并与实盘切换）。本轮按 Boss 裁定采用 **combo-cross-type 跨类型合并处理臂**（ab-plan v0.2.14：5 提案 4 批 20 条实验，较每提案独立对照+处理 30 条节省 10 条）。

## 0. 元信息

| 项目 | 值 |
|---|---|
| runId / 模式 / 入口 | `loop-20261220-1355Z` / interactive / both |
| anchor / 五窗 | `2026-12-20T01:30:00Z`；每窗 48h UTC 固定五窗（w0 最新） |
| 五窗起止 | w0 2026-12-18T01:30Z~12-20T01:30Z；w1 12-16~12-18；w2 12-14~12-16；w3 12-12~12-14；w4 12-10~12-12 |
| 基线代码 / 工作树 | commit `e1b9d2bc` / 182 `/home/ubuntu/richer-js-loop-1355` |
| 基线版本 | **PT284 / FP142 / SPT6 / trading-standard-v1 v175** |
| 基线实验 ids | w0 `b79cff33-fd14-493b-8830-4cfac5e6bb58`；w1 `f7760dd4-c5ea-4683-ae83-566bafd6dcb2`；w2 `a0e94096-ef56-490d-a174-0ff9ed880a52`；w3 `158bebaf-cb1b-48e7-8696-4d9622dd52a7`；w4 `434f6cae-b323-46cf-80cb-0aeafd2f0f33` |
| A/B 公共对照提交 | `base-arms` = `793a4542`（main 8066f6ea + 3 条新臂未激活定义，FP143/PT284/SPT6/v175；与旧基线 PT284/FP142 五窗逐位一致） |
| A/B 处理提交 | combo-cross-type `7c03fc60`（7c03fc60fff9b9e5cb1af0130a840595daa078c6，PT285/FP143/v175）；G-P-20261220-4 `be64c458`（58 files/PT284/FP144/v175）；P-20261220-11 `5aae38a7`（PT284/FP143，独立 A/B 包 trading-hhrstop12-ab v1 id=862410fd-56f1-452f-99b4-a947d720c8f6） |
| 完整性/对账 | 全部 20/20 使用窗 done `RC=0 / ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0`；summary funnel `unmatchedBuyTrades=0 / unmatchedRounds=0 / reconcile.mismatchTokens=0 / officialErrors=0 / maxOfficialDiff=0`；弃用旧行 2 条保留不删（见 §9） |
| 有效激活类型（基线 8 类） | normal、high_hold_retail、mm_early_confirm、market_maker_late_pit、market_maker_rhythm_pit、market_maker_regular_pit、mm_early_organic_momentum、high_momentum_cool_turnover |
| 实盘现状（只读核对） | 25f48868-4d97-4275-8b93-d81ce7c4c352 running（6 类激活：normal/high_hold_retail/mm_early_confirm/market_maker_late_pit/market_maker_rhythm_pit/market_maker_regular_pit；perCardBNB=0.001×4；platform both；gmgnPreBuy off；executor 98ed90fd… / 0xc3c9a4f7…2cf20；未操作实盘） |

### 0.1 A/B 计划与分组（ab-plan v0.2.14）

- 计划文件：`ab/plan.json` / `ab/plan.md`；**总实验 20 条 = 共享对照 5 + 处理 15**（每提案独立对照需 30 条，**节省 10 条**）。
- 分组：**G1 single** = G-P-20261220-4（high_hold_retail / criterion_change）；**G2 combo** = P-20261220-10 + P-20261220-8 + P-20261220-7（gate_arm，targetTypes high_hold_retail / market_maker_late_pit / mm_early_confirm；perPointType 拆解 + 非目标类型对拍）；**G3 single** = P-20261220-11（high_hold_retail / sell_leg_config）。
- 批次：batch1 ctl(base-arms) → batch2 G1 → batch3 G2 combo → batch4 G3（严格串行，无并发冲突）。

## 1. 五窗基线（ROI/胜率优先，BNB 括注；w0 最前）

| 窗口 | 起止（UTC） | 回合 | 胜率 | ROI | 净额 BNB（成本） | 均胜 ROI | 均亏 ROI |
|---|---|---:|---:|---:|---:|---:|---:|
| **w0** | 12-18T01:30~12-20T01:30 | 80 | 35% | **4.15%** | +0.6642（16） | 53.92% | -22.64% |
| **w1** | 12-16T01:30~12-18T01:30 | 76 | 44.74% | **20.8%** | +3.1613（15.2） | 70.86% | -19.73% |
| **w2** | 12-14T01:30~12-16T01:30 | 121 | 46.28% | **29.4%** | +7.1137（24.2） | 89.22% | -22.14% |
| **w3** | 12-12T01:30~12-14T01:30 | 107 | 42.99% | **19.75%** | +4.2270（21.4） | 72.13% | -19.75% |
| **w4** | 12-10T01:30~12-12T01:30 | 85 | 47.06% | **44.69%** | +7.5969（17） | 113.37% | -16.36% |
| **五窗合计** | — | **469** | **43.5%** | **24.27%** | **+22.7632（93.8）** | 82.2% | -20.33% |
| **recent(w0+w1)** | — | 156 | 39.74% | **12.26%** | +3.8256（31.2） | — | — |

- 漏斗（BUY 信号 → 成交）：w0 839 → 80（unmatched=0）；w1 1071 → 76（unmatched=0）；w2 1615 → 121（unmatched=0）；w3 1173 → 107（unmatched=0）；w4 1122 → 85（unmatched=0）。
- 右尾集中度：top5 盈利 +3.758145B，占总体 16.51%；bigWinnerCount=62。

## 2. 分 pointType 基线（含 recent=w0+w1）

| pointType | 全窗 n / 胜率 / ROI / 净额 | recent n / 胜率 / ROI / 净额 | 各窗 ROI w0/w1/w2/w3/w4 | 健康 |
|---|---|---|---|---|
| mm_early_organic_momentum | 117 / 45.3% / 23.6% / +5.5227 | 53 / 49.06% / 32.77% / 3.4734 | 27.68% / 36.67% / 14.51% / -3.58% / 33.92% | — |
| mm_early_confirm | 157 / 32.48% / 16.78% / +5.2701 | 51 / 23.53% / -4.96% / -0.5056 | -9.34% / 0.83% / 40.2% / 14.29% / 35.69% | ⚠ weak |
| high_hold_retail | 102 / 52.94% / 24.72% / +5.0421 | 28 / 50% / 4.74% / 0.2652 | -0.56% / 9.33% / 13.45% / 23.74% / 49.12% | ⚠ weak |
| market_maker_regular_pit | 26 / 46.15% / 46.48% / +2.4170 | 7 / 57.14% / 24.47% / 0.3425 | 1.5% / 81.87% / 42.94% / 45.18% / 144.65% | — |
| high_momentum_cool_turnover | 34 / 52.94% / 29.85% / +2.0297 | 7 / 57.14% / 21.6% / 0.3024 | 24.84% / 17.29% / 22.31% / 22.92% / 59.03% | — |
| market_maker_late_pit | 26 / 50% / 38.72% / +2.0132 | 7 / 14.29% / -5% / -0.0701 | -23.51% / 19.66% / 46.11% / 81.8% / 21.83% | ⚠ weak |
| market_maker_rhythm_pit | 7 / 42.86% / 33.46% / +0.4684 | 3 / 33.33% / 2.94% / 0.0177 | -19.52% / 47.87% / 136.7% / -24.01% / — | — |

## 3. 健康检查

### 3.1 weakPointTypes

- **market_maker_late_pit**（recent n=7 胜 14.29% ROI -5% -0.070069B）：全窗 26/50%/38.72%，近期 7/14.29%/−5.00%（−0.0701B）——样本薄、近期 w0 4 回合全亏（−23.51%）。；触发原因：recent(w0/w1) roiPct -5 < 15；recent(w0/w1) winRatePct 14.29 < 30
- **mm_early_confirm**（recent n=51 胜 23.53% ROI -4.96% -0.505588B）：全窗 157/32.48%/16.78%，近期 51/23.53%/−4.96%（−0.5056B）——最大量弱类型，右尾依赖重（16 大赢家 +6.8164B；非 big 141 回合 ROI −5.48%）；近期 main weak。；触发原因：recent(w0/w1) roiPct -4.96 < 15；recent(w0/w1) winRatePct 23.53 < 30
- **high_hold_retail**（recent n=28 胜 50% ROI 4.74% 0.265211B）：全窗 102/52.94%/24.72%，近期 28/50%/+4.74%（+0.2652B）——近期偏弱/ROI 低于目标，主负卖腿 downtrendStopA，慢跌卖晚。；触发原因：recent(w0/w1) roiPct 4.74 < 15
- 其它类型健康度：mm_early_organic_momentum 117/45.30%/23.60%（recent 53/49.06%/32.77%）；market_maker_regular_pit 26/46.15%/46.48%（recent 7/57.14%/24.47%）；high_momentum_cool_turnover 34/52.94%/29.85%（recent 7/57.14%/21.60%）；market_maker_rhythm_pit 7/42.86%/33.46%（recent 3/33.33%/2.94%，薄样本）。

### 3.2 金狗漏买摘要（w0/w1，PT284/FP142，--exp --deep）

- 五窗基线在 182 只读扫描 w0/w1 金狗：**w0 58 只（A 11 / B 32 / C 0 / D3 15 / D4 0）、w1 81 只（A 18 / B 39 / C 0 / D3 24 / D4 0），合计 139 只（A 29 / B 71 / C 0 / D3 39 / D4 0）**；与上一轮 1130Z（PT282/FP141）金狗宇宙一致，PT284/FP142 五臂使 2 只 A→B（w0 WAJ、w1 NPC，fast_ladder），0 新增/丢失。
- B 71 只全部 primaryGate=fp；主拒臂 TOP：high_hold_60s_band 100 信号/48 票（primary 40/sole 6）、high_hold_peak_dry 53/28（sole 6）、mm_reg_act15s_overheated 63/27（0/0）、high_hold_sell_tick_heavy 62/25（sole 0）、high_hold_act90_heavy 42/24（0/0）、high_hold_ma60_deep_fall 39/24、high_hold_holder_shrink 42/22、mm_reg_blk_net_buy_weak 38/22、high_hold_mean180_premium 32/21、high_hold_thin_turnover 20/15（sole 2）。
- **A 桶放行金狗**：29 只实际成交 ROI **+70.04%**、胜率 65.52%、ex-top2 ROI **+58.93%**；classification：real_capture 15 / sell_leg_truncated 7 / failed_stop_loss_reversal 7；entryVsAth 中位约 **−80%**（金狗=事后 ATH 正样本，买入时多已从 ATH 大幅回撤）。w0 band n=11 胜率 63.64%/ROI 72.49%（ex-top2 64.29%）；w1 n=18 66.67%/68.55%（ex-top2 63.19%）。
- 新形态六形全部不立项（逐形态证据见 §3.3 末表与 findings/golden-dog.json → newShapes）；candidateShapes 10 条留观察（含本轮 G-P-4/G-P-3/G-P-5 等候选）。

### 3.3 金狗误伤分析专节（逐臂 + 误伤修改提案与数据验证）

- 评估拦截臂共 **45** 条：**keep 42 / needs_evidence 2 / exempt_candidate 1**（无 remove_candidate）。

| 拦截臂 | 金狗被拦 token/信号 | 金狗 sole token/信号 | 普通票被拦 token | 裁决 |
|---|---:|---:|---:|---|
| high_hold_60s_band | 96 / 200 | 12 / 12 | 380 | keep |
| high_hold_peak_dry | 56 / 106 | 12 / 12 | 150 | exempt_candidate |
| mm_reg_act15s_overheated | 54 / 126 | 0 / 0 | 452 | keep |
| high_hold_sell_tick_heavy | 50 / 124 | 0 / 0 | 192 | keep |
| high_hold_act90_heavy | 48 / 84 | 0 / 0 | 154 | keep |
| high_hold_ma60_deep_fall | 48 / 78 | 0 / 0 | 154 | keep |
| high_hold_holder_shrink | 44 / 84 | 0 / 0 | 206 | keep |
| mm_reg_blk_net_buy_weak | 44 / 76 | 0 / 0 | 430 | keep |
| high_hold_mean180_premium | 42 / 64 | 0 / 0 | 172 | keep |
| mm_holder_recent4_weak | 36 / 48 | 0 / 0 | 352 | keep |
| mm_big_block_buy | 34 / 80 | 0 / 0 | 188 | keep |
| high_hold_thin_turnover | 30 / 40 | 4 / 6 | 72 | needs_evidence |
| mm_fast_block_pull | 30 / 34 | 0 / 0 | 198 | keep |
| mm_pulse_leg | 30 / 42 | 0 / 0 | 252 | keep |
| mm_double_giant_block | 28 / 74 | 0 / 0 | 180 | keep |
| high_hold_gap90 | 26 / 70 | 2 / 2 | 102 | needs_evidence |
| high_hold_near_peak_high_cap | 26 / 38 | 2 / 2 | 86 | keep |
| mm_machine_net_buy_heavy | 24 / 52 | 0 / 0 | 160 | keep |

（完整 45 条逐臂表见 `findings/golden-dog.json → blockingArmAssessments`；其余 27 条 keep 臂金狗被拦 token <20，均维持现行门控。）

**误伤修改提案与数据验证结果（5 条 modificationProposals）**：

| 提案 | 改动 | 静态/全信号池验证 | 本轮验证结果 | 结论 |
|---|---|---|---|---|
| G-P-20261220-4 | high_hold_peak_dry 阈值 8→5（豁免 (5,8]） | 全信号池 sole 26 信号/21 票：胜率 61.54%、ROI 26.61%、hyp +1.3835B、ex-top1 +9.27%、ex-top2 +6.11%；释放金狗 Fsoul/串子 | **五窗引擎 A/B（be64c458 PT284/FP144）**：overall 469→489 回合、ROI 24.27→23.27%（**−1.00pt**）、recent −0.46pt（1/2，w0 +0.15 / w1 −0.83）、仅 1/5 窗改善；HHR 102→122 回合 ROI 24.72→20.66%（−4.06pt）；新增 20 笔成本 4.0B 净额 −0.0013B（静态 hyp300 +26.61% 被引擎推翻）；top5/big 0；完整性全 0 | **不落-已否决**（post_ab reject，recent_window_regression；不再重提 8→4/8→5） |
| G-P-20261220-3 | high_hold_gap90 90→180s | 静态 thin（sole 17 ex-top2 −2.64%）；金狗 未央央 | 未做本轮 A/B（金狗 sole ex-top2 负/样本薄） | 观察/backlog（不建议直接 A/B） |
| G-P-20261220-5 | high_hold_thin_turnover 12→20 BNB | 静态 thin（sole 17 ex-top2 −3.53%）；金狗 2 只 | 未做本轮 A/B（优先 G-P-4，thin 证据不足） | 观察/退回补证据 |
| G-P-20261220-1 | mm_giant_buy_block 3→5（上一轮） | sole 7 hyp +0.533B 但 ex-top2 −40.8% | 静态 ex-top2 负 | 不落-已否决（已降级） |
| G-P-20261220-2 | high_hold_peak_dry 8→6（上一轮） | sole ex-top2 −6.4% | 被 8→5 取代 | 不落-已否决（被取代） |

**金狗新形态逐形态不立项证据（w0+w1）**：

| 形态 | n（A/B/D3） | 首60s/1m/5m 关键特征 | 结论/理由 |
|---|---|---|---|
| 回调后再启动（多段拉升） (`pullback_relaunch`) | 76 | A14/B43/D3 19；首60s 中位 58 笔/4.79B/31 钱包；见顶中位 4865s，峰前回撤 45.86%，末价相对峰 0%（B -71.64%） | 不立项（五门槛仅金狗漏放严重度成立，缺独立事前可算盈利判据/覆盖不足/重叠） |
| 首2分钟急拉见顶 (`instant_spike`) | 24 | 峰值 ≤120s，与 HHR age≥180 不兼容；追高缺事前正收益证据 | 不立项（五门槛仅金狗漏放严重度成立，缺独立事前可算盈利判据/覆盖不足/重叠） |
| 快速阶梯拉升 (`fast_ladder`) | 20 | 已有类型覆盖；B 票见顶后回吐中位 ~83%；需新 FA 键 | 不立项（五门槛仅金狗漏放严重度成立，缺独立事前可算盈利判据/覆盖不足/重叠） |
| 稳步爬升 (`steady_climb`) | 10 | 样本仅 10（w0 6/w1 4）窗口集中；与 HHR 机制重叠；末价回撤中位 ~75% | 不立项（五门槛仅金狗漏放严重度成立，缺独立事前可算盈利判据/覆盖不足/重叠） |
| 慢热低早期活跃（长时爬升） (`slow_heat`) | 8 | 样本 8（w0 1/w1 7，D3 6）且主题层（羊系/仿盘）；既有 late-entry 候选 w0/w1 前向负 | 不立项（五门槛仅金狗漏放严重度成立，缺独立事前可算盈利判据/覆盖不足/重叠） |
| 震荡上行（回撤大/方向反复） (`choppy_wave`) | 1 | n=1（仅 w1 ONE），无独立机制/样本证据；末价回撤 85% | 不立项（五门槛仅金狗漏放严重度成立，缺独立事前可算盈利判据/覆盖不足/重叠） |

**金狗放行低 ROI 根因（GD-IP，沿用 0709Z 定因）**：放行金狗平均 ROI 低并非全部误伤——Devbuy 峰在买入前 45.7min、串子止损后 40min 反转、CHEPE/Fsoul 被 profitLock −30% 回撤截断；放行须同时看 entryVsAthPct / peakRelEntrySec / mfePct / exitLeg / postExitToPeakSec 与放行带整体 ROI。本基线 A 桶 29 只 ROI +70.04%/ex-top2 +58.93% 已明显好于上轮，但仍是事后 ATH 正样本。

### 3.4 宏观归因（只归因，0 候选）

| 窗口 | 新币/小时 | cohort_n | 青年币30m收益中位 | p90 | 死亡率 | 流买 BNB/min | 流卖 BNB/min | 买/卖比 | 策略 回合/胜率/ROI/净额 | big100 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| **w0** | 225 | 110 | 1.234% | 9.749% | 0.8493 | 64.041 | 59.234 | 1.098 | 80 / 35% / 4.15% / +0.6642B | 4 |
| **w1** | 288 | 140 | 0.202% | 9.703% | 0.8476 | 71.371 | 67.182 | 1.076 | 76 / 44.74% / 20.8% / +3.1613B | 9 |
| **w2** | 305 | 155 | 1.652% | 11.949% | 0.8516 | 100.816 | 95.583 | 1.069 | 121 / 46.28% / 29.4% / +7.1137B | 19 |
| **w3** | 234 | 117 | 1.651% | 13.137% | 0.8387 | 86.805 | 78.999 | 1.178 | 107 / 42.99% / 19.75% / +4.227B | 13 |
| **w4** | 224 | 114 | 2.402% | 16.688% | 0.841 | 92.825 | 93.153 | 1.044 | 85 / 47.06% / 44.69% / +7.5969B | 17 |

- 归因要点：w0 是五窗最低供给/流量谷底（newborn 225、cohort 110、流买 64.04、流卖 59.23 BNB/min），但青年币收益中位 1.23% 与 p90 9.75% 并不比 w1 差、死亡率 0.849 稳定 → 不是死亡潮/收益崩塌，更像低供给低流量浅盘+薄右尾（big100 仅 4）+类型结构弱（early_confirm −0.542B）；同窗 organic momentum 仍 +27.68% ROI。
- 可比性提醒：CW-1 本轮 PT284/FP142 与上轮 PT282/FP141 同 anchor/同窗口，宏观数据完全相同，+0.9237B 净额增量全归因代码/门控（HHR +0.6057 / regular +0.3101 / cool +0.0079）；CW-2 五窗非同一 regime（w2/w4 更活跃右尾厚，w0/w1 低流量薄右尾），不得用旧窗数字否定近期。market* 观察键严禁进入策略条件。

- w0 分类型盈亏拆解：mm_early_organic_momentum 23/43.48%/27.68%/1.2731B；mm_early_confirm 29/20.69%/-9.34%/-0.5419B；high_hold_retail 13/46.15%/-0.56%/-0.0146B；market_maker_regular_pit 5/60%/1.5%/0.015B；high_momentum_cool_turnover 4/75%/24.84%/0.1987B；market_maker_late_pit 4/0%/-23.51%/-0.188B；market_maker_rhythm_pit 2/0%/-19.52%/-0.0781B。

## 4. 候选与提案（逐提案：交易理念 + 因子含义 + 改法含义 + 机制 + 静态证据 + skeptic 完整理由）

### 4.0 被提案 pointType 的交易理念与数据情况

- **mm_early_confirm（做市币-早买待确认）**：在普通做市币严格形态证据未齐时提前 4~39 秒入场，赌 3 秒内补足“同块钱包成对买入+每块有交易”的做市形态并按做市节奏拉到毕业/大右尾；3 秒前提不成立走 premiseFailExit，确认后交给做市卖腿。对手盘=尚未认定做市币的短线卖盘与早期获利盘。数据：全窗 157/32.48%/16.78%/+5.2701B；recent 51/23.53%/−4.96%（w0 29/20.69%/−9.34%；w1 22/27.27%/+0.83%）；右尾依赖重（big 16 回合 +6.8164B、非 big −5.48%）。
- **market_maker_late_pit（做市币-后段回踩坑）**：后段做市回踩次低价坑形态，买点依赖坑位右侧承接确认；对手盘=坑位恐慌卖盘与早期获利盘，赌做市方继续台阶拉升。数据：全窗 26/50%/38.72%/+2.0132B；recent 7/14.29%/−5.00%（w0 4/0%/−23.51%；w1 3/33.33%/+19.66%），样本薄。
- **high_hold_retail（高点站住）**：拉升后长时间站住高位不跌穿市值底板、有 famous/聪明钱参与、缩量横盘回踩买点，赌筹码稳定后的下一波抬升。数据：全窗 102/52.94%/24.72%/+5.0421B；recent 28/50%/+4.74%（w0 13/46.15%/−0.56%；w1 15/53.33%/+9.33%）；慢跌卖晚是主负（首触 −10% 后中位再拖 79.5s）。

### 4.1 逐提案说明与 pre_ab 裁决

#### P-20261220-7 — mm_early_confirm 组合强门控 mm_early_bad_entry_quality（6 条早买结构劣化子条件 OR）

- **类型**：gate_arm / 目标 mm_early_confirm / 状态 ab_done；前置：factor_filter
- **因子含义（skeptic 核对）**：六个 FA 既有键（fire 帧 asOf 因子表现算、无前视、无观察键）：①launchFirstWaveWallets（出生后首块+首块后≤2s 全部块的首买钱包数，钱包出生窗累计买入≥0.015BNB 才计，高≥14=首波抢筹钱包拥挤、浮筹多）；②firstBlockRiseFromLaunchPct（首块末可靠价相对发行地板 min(平台常量,首买价) 的涨幅%，高≥71.84=首块已把价格拉高、追高）；③earlyReturn（现价相对首笔成交价的涨幅%，低≤32.45=出生后几乎无跟涨、动能弱）；④launchMinVsFloorPct（历史最低可靠价相对发行地板的溢价%，高≥59.83=全史从未回踩地板、全程溢价未换手）；⑤blkNetBuyRatioPct（最近20个块号内 (Σ买BNB−Σ卖BNB)/(Σ买+Σ卖)×100，低≤15.56=近20块净买吸收薄或净卖压；无块证据 null fail-open）；⑥holdersExDust（净持仓按首可靠价折合≥0.015BNB 的钱包数，高≥24=早期筹码分散/持币拥挤）。全部键在买点前已写入 FA，缺失/非有限数比较恒 false。
- **改法含义**：在 src/market-analysis/factor-pre-buy-check.js 新增显式激活臂 mm_early_bad_entry_quality（6 条件 OR：launchFirstWaveWallets>=14 OR firstBlockRiseFromLaunchPct>=71.84 OR earlyReturn<=32.45 OR launchMinVsFloorPct>=59.83 OR blkNetBuyRatioPct<=15.56 OR holdersExDust>=24），仅在 point-type-router.js 的 mm_early_confirm.policy.factorCheckArmActivate 追加该臂；触发帧当场拒命中任一劣化条件的早买信号，放过六项结构均未劣化的早买票；不改触发判据/主包 P29/卖侧/其它类型，零新 FA 键，bump FP/PT 并配单测。
- **机制**：早买点位 6 个事前可算的做市启动质量劣化形态（首波钱包拥挤 / 首块脉冲拉高追高 / 出生后无跟涨 / 全程高溢价未回踩地板 / 近期块净买比薄 / 诚实持币钱包拥挤）任一命中即拒，只保留做市结构相对健康的高胜率子集。
- **静态证据**：DROP n=50 胜率 8% ROI -12.96% (-1.296178B) vs KEEP n=107 胜率 43.93% ROI 30.68% (6.566258B); ΔROI 13.9pt; 近期Δ 7.58pt; top5Drop 0; bigWinnerDrop 0 (in-sample 静态线索)
- **风险/观察项**：6 条件组合为 in-sample 叠门（多个阈值在临界点附近：max 10/14/15.87/32.73/59.42 等）；可能过度拟合本 157 回合；w0 仍为负（KEEP 13 回合 ROI -3.63%）；丢 4 个小赢家（笑笑牛/PISS/하양이/咪咪大王）；需五窗 A/B 验证。
- **skeptic pre_ab 裁决**：**approve_for_ab**；flags: ["multiple_testing","collinearity","other:composite_6_or_in_sample","other:threshold_cliff_risk","other:overlap_with_existing_mm_heavy_sell_pressure_and_P12"]；requiredChanges: []
  - 摘要：mm_early_confirm 是近期最大量弱类型（w0/w1 51 回合 12 胜 23.53% / -0.5056B / ROI -4.96%），组合臂 6 条 OR 子条件全部对应事前可算的早买结构劣化形态、各分项单独方向一致（DROP ROI 均负、recent Δ 均正、top5/bigWinner 0），机制可解释、非前视/观察键；6 阈值 in-sample 叠门与多重检验属风险披露而非自动否决，允许作为单臂 A/B 验证，若通过须补分项归因/消融，若失败可按 PF-early-4~8 拆单复查。
  - 完整理由：支持证据：近期弱类型（w0/w1 51 回合胜率 23.53%、ROI -4.96%、净 -0.5056B），静态组合 DROP 50 回合 8% 胜 / ROI -12.96%（-1.296B）vs KEEP 107 回合 43.93% / +30.68%（+6.566B），整体 ΔROI +13.9pt；近期 DROP 25 回合 12% / -12.83% vs KEEP 26 回合 34.62% / +2.62%（+0.136B），ΔROI +7.58pt；5/5 窗 drop 净额负、top5Drop=0、bigWinnerDrop=0；分项各自独立成立：launchFirstWaveWallets Δ3.62pt/recent Δ1.15、firstBlockRiseFromLaunchPct Δ2.91/recent 0.86、earlyReturn Δ1.70/recent 0.59、launchMinVsFloorPct Δ1.90/recent 0.90、blkNetBuyRatioPct Δ1.92/recent 0.96、holdersExDust Δ2.07/recent 1.11，各分项 DROP 回合净额均为负、KEEP ROIs 均高于基线且 top5/big 0。机制统一：早买点位靠做市启动结构成立，首波拥挤/首块脉冲追高/无跟涨/全程溢价未回踩/近期净买薄/持币过度拥挤分别对应六种事前可见的启动质量劣化，与既有 mm_early_confirm 类型理念（证据未齐先买、3 秒不确认即走）互补而非矛盾。风险披露：①6 阈值来自同一 157 回合 in-sample 扫描（permP=0.002 为候选级未做全族 max-stat 校准），阈值贴近邻域临界（max 10/14/15.87/32.73/59.42 等），存在过拟合与阈值悬崖风险；②w0 KEEP 13 回合 ROI 仍为 -3.63%（近期仍弱，只是相对改善）；③丢 4 个小赢家（笑笑牛/PISS/하양이/咪咪大王），bigWinner=0；④部分共线：blkNetBuyRatioPct<=15.56 与既有 mm_heavy_sell_pressure（blkNetBuyRatioPct<0 ∧ currentVsLaunchPct>110）在两者同时满足时由旧臂先拦，P-12 microBundleBlockStreak>=1 与 launchFirstWaveWallets>=14 也可能重叠（均小钱包首波/捆绑形状）；⑤两阶段喂食下 holdersExDust 等钱包段键可能滞后最新一笔 tick，与既有 early 判据同源。为何仍允许 A/B：机制可解释、无前视/观察键、各分项与整体在近期与全窗方向一致且无大赢家误伤，按用户 2026-12-20 裁定可解释弱腿门控先上 A/B、发现误伤再撤；作为单臂 A/B 可接受（一次实现、一次验证、易回滚），不必先拆单，但 A/B 后若为正须在 post_ab 补逐子条件归因（命中分布/移除单子条件敏感度），若为负则按 PF-early-4~8 拆单定位，避免把 6 阈值叠门直接落定。

#### P-20261220-10 — 高点站住新增显式激活臂 high_hold_anchor_whale_buy（anchor15sMaxBuyBnb >= 0.2943 拒）

- **类型**：gate_arm / 目标 high_hold_retail / 状态 ab_done；前置：factor_filter
- **因子含义（skeptic 核对）**：anchor15sMaxBuyBnb = 买点前 15 秒窗内最大单笔买入额（BNB）：FA 活动事件环 _activityEvents 在 asOf=fire 时刻单趟扫描，对 buy 事件且 ts>=now−15000 取 max(bnb)，窗内无买=0（有证据零值）；金额口径不依赖 sender 分组，但事件环写点在钱包聚合段（两阶段喂食下最新 tick 钱包段回推前可能尚未入环，与同环的 anchorTickIsBuy/actTotalBnb30s 既有 HHR 判据同源）；无前视/非观察键。高≥0.2943=临近买点有单笔大额买单（大户/机器人脉冲进货或对倒拉抬），低=买盘由小额分散散户构成。
- **改法含义**：在 src/market-analysis/factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_anchor_whale_buy（anchor15sMaxBuyBnb 为有限数且 >=0.2943118412427969 → hit 拒；键缺席/null/非有限数 fail-open），仅在 point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加、experiment_signals.js 类别镜像；仅 HHR 触发帧当场拒「大单脉冲拉高、无散户接力」的买点，放过小额分散承接的高点站住票；不改主包 P27/类型判据，零新 FA 键。
- **机制**：高点站住（high_hold_retail）是「拉升后长时间站住高位、散户共识承接」的慢热型买点。买点前 15 秒窗内若出现单笔 >=0.294 BNB 的大额买单（anchor15sMaxBuyBnb 高），说明这段高位拉升由单笔大单/大户脉冲推动，而不是散户小额分散承接；大单打完后没有接力买盘，价格回落，随后多被下跌止损A/断流止损截断（17 个 DROP 回合 10 个 downtrendStopA、5 个 stallStop、2 个 profitLock，0 个毕业右尾）。谁在卖=借大单拉高后派发的早盘获利盘/做市方；谁在买=跟随大单冲进来的散户；为什么可事前识别=FA 活动环同一笔 tick 即可算出 15s 最大单笔买额。与现有 HHR 13 条激活臂无同键重叠（anchor15sMaxBuyBnb 现仅用于 P16/P18 冷寂坑 OR 臂及若干类型判据，阈值语义完全不同）；不改主包 P27 与类型判据。
- **静态证据**：DROP n=17 胜率 17.65% ROI -10.31% (-0.350545B) vs KEEP n=85 胜率 60% ROI 31.72% (5.392641B); ΔROI 7pt; 近期Δ 2.66pt; top5Drop 0; bigWinnerDrop 0 (in-sample 静态线索)
- **风险/观察项**：近期 DROP 仅 3 回合；0.2943 阈值邻近 0.29~0.30 DROP 稳定为负、最大大赢家 0.2712 距 +8.5%；须五窗 A/B 验证。
- **skeptic pre_ab 裁决**：**approve_for_ab**；flags: ["thin_sample","recent_thin_sample","multiple_testing","other:wallet_segment_ring_timing"]；requiredChanges: []
  - 摘要：高点站住（high_hold_retail）近期 28 回合 50% / 4.74% 偏弱，anchor15sMaxBuyBnb>=0.2943（买前 15s 单笔大额买单脉冲）机制清晰、fire 帧可得、无前视/观察键；全窗 5/5 窗 DROP 净额负、T1/T2+ 双层均负、覆盖 100%、bigWinner/top5 0，允许 A/B；近期 DROP 仅 3 回合、permP 未全族校准为风险披露。
  - 完整理由：支持证据：HHR 全窗 102 回合 52.94%/+5.042B/ROI 24.72%，近期 w0/w1 28 回合 50%/+0.265B/ROI 4.74% 被判 weak；静态 DROP 17 回合 17.65% 胜 / -10.31% / -0.3505B vs KEEP 85 回合 60.0% / +31.72% / +5.393B（Δ+7.0pt），5/5 窗 DROP 净额负（w0 -0.0655/w1 -0.0394/w2 -0.0649/w3 -0.0473/w4 -0.1334B），recent DROP 3 回合 0 胜 ROI -17.49% / KEEP 25 回合 56%/+7.40%（Δ+2.66pt）；T1 DROP 9 回合 33.3%/-6.17% 与 T2+ DROP 8 回合 0%/-14.97% 双层均负；nullCoverage 100%；top5Drop=0、bigWinnerDrop=0；阈值 0.2943 附近 0.29~0.30 DROP ROI 稳定为负（-6.5%~-10.1%），最大大赢家 0.2712（BCASH）距线 +8.5%；与 HHR 现有 13 条激活臂无同键重叠（anchor15sMaxBuyBnb 仅用于其它类型的低阈值买盘存在臂）。机制：高点站住是慢热散户共识形态，若临近买点的最大买盘是单笔大户脉冲而非分散小额承接，大单打完缺接力，价格回落被下跌止损A/断流止损截断（DROP 回合 10 个 downtrendStopA、5 个 stallStop）。风险披露：①近期 DROP 仅 3 回合（样本薄）、permP=0.003 为候选级未做全族 max-stat 校准；②因子含义中「纯价格段金额」表述需理解为金额口径不依赖 sender 分组，事件环实际写点在钱包聚合段，与既有 HHR 判据同源；③阈值取自扫描最优单点，邻域有 0.2907（麦穗与羊 +58.9%）在 KEEP，非贴近大赢家但存在阈值敏感性。为何允许 A/B：机制清晰、事前可算、全窗 5/5 窗 direction 一致且无右尾误伤，按裁定薄样本只写 flags；HHR 是弱类型，本轮优先作为激进买侧门控进入单变量五窗 A/B。

#### P-20261220-8 — market_maker_late_pit 新增显式激活臂 mm_late_weak_rebound_pit（reboundFromLow5sPct <= 14.58 拒）

- **类型**：gate_arm / 目标 market_maker_late_pit / 状态 ab_done；前置：factor_filter
- **因子含义（skeptic 核对）**：reboundFromLow5sPct = 最近 5 秒窗内当前可靠价相对窗口最低价的反弹百分比：原料=FA 可靠价序列 _relPriceTrend（chainLate/outlier/尘 tick 不进，链序升序），以序列末点 ts 为窗末取 ts∈[末ts−5000ms, 末ts] 内最低价 minPrice，值=(last.price/minPrice−1)×100，≥0；末价即最低=0（仍在坑底），无可靠价=null。fire 时 asOf 计算、价格段写入即得（与 chg5Pct 同源），无前视/非观察键；低=现价贴近局部低点/刚创新低（接刀），高=已自低点明显反弹（坑右侧确认）。
- **改法含义**：仅 market_maker_late_pit.policy.factorCheckArmActivate 末位追加显式激活臂 mm_late_weak_rebound_pit（reboundFromLow5sPct 为有限数且 <=14.58 → hit 拒；键缺席/null/非有限数 fail-open 不命中）；只拦买点前 5 秒反弹极弱的后段做市回踩坑买点，放过已反弹 >14.58% 的坑右侧确认买点；不改触发判据/主包 P31/其它类型，零新 FA 键，bump FP/PT 并同步门行/版本单测。
- **机制**：买点前 5 秒自低点反弹幅度 ≤14.58% = 现价仍贴在回踩坑底/仍在创新低、没有承接确认（接刀）；late_pit 是后段做市回踩坑形态，坑底右侧确认前买入最容易被做市形态破位/下跌止损/无新买盘快速打穿。近期(w0+w1) 5 个 DROP 回合全亏（含 4 个近期亏损票：橘宝/财神YE/太空水豚/MEMECOIN/ONE），全窗 DROP 12 回合仅 2 胜。
- **静态证据**：DROP n=12 胜率 16.67% ROI -7.35% (-0.176463B) vs KEEP n=14 胜率 78.57% ROI 78.2% (2.18969B); ΔROI 39.48pt; 近期Δ 45.94pt; top5Drop 0; bigWinnerDrop 0 (in-sample 静态线索)
- **风险/观察项**：thin_sample；recent_thin_sample；tail_risk(砍羊羔子/草泥马两个T1赢家，但全窗 KEEP 仍 +2.19B/78.6%胜)；multiple_testing(permP 0.0033 未做全族校准)
- **skeptic pre_ab 裁决**：**approve_for_ab**；flags: ["thin_sample","recent_thin_sample","multiple_testing","trigger_dynamics","other:t1_drop_positive"]；requiredChanges: []
  - 摘要：market_maker_late_pit 近期 7 回合仅 14.29% 胜/-5.00%，reboundFromLow5sPct<=14.58（坑底未确认承接就买）机制清晰且买点前可得、非前视；近期 DROP 5/5 全亏、全窗 KEEP 78.57%/+78.2% 且 top5/big 0，薄样本与阈值 in-sample 已披露，允许单变量 A/B；T1 DROP 静态为正、效果集中在 T2+ 触发，属触发动力学风险须在 A/B 观察。
  - 完整理由：支持证据：late_pit 全窗 26 回合 50%/+2.013B/ROI 38.72%，但近期 w0/w1 7 回合仅 1 胜 14.29%、-0.070B、ROI -5%；182 逐票解剖 6 个近期亏损中 5 个满足 reboundFromLow5sPct<=14.58（橘宝/财神YE/太空水豚/MEMECOIN/ONE），买后 27~146s 快速下跌 -21%~-37%。静态全窗 DROP 12 回合 16.67%/-7.35%/-0.176B vs KEEP 14 回合 78.57%/+78.2%/+2.19B（Δ+39.48pt）；近期 DROP 5 回合 0 胜 -23.38%/-0.234B vs KEEP 2 回合 50%/+40.94%/+0.164B（Δ+45.94pt）；3/4 有 DROP 窗净额负（w3 DROP +19.08% 为正）、top5/big 0。机制：late_pit 是后段做市回踩坑形态，坑底右侧承接确认（自局部低点反弹）前买入容易在形态破位/下跌止损/买盘枯竭处被打穿，反弹幅度低说明尚无买盘把价抬离坑底。风险披露：①样本极薄（总 n=26、recent n=7、DROP 5/KEEP 2），permutationP=0.0033 为候选级未做全族校准；②T1/T2+ 触发序拆分显示效果并非均匀：DROP 中 T1 5 回合 2 胜 ROI +10.83%（为正）、T2+ 7 回合 0 胜 ROI -20.34%——门在触发帧一律拒，A/B 中可能损失 T1 正收益回合并改变后续触发/预算，存在第一帧筛子与触发动力学风险；③N=2 的近期 KEEP 才 2 回合，近期结论主要由 5 个亏损 DROP 支撑；④砍羊羔子/草泥马两个 T1 赢家（非 bigWinner）。为何允许 A/B：机制清晰、事前可算、价格段即可得、数据方向全窗与近期一致且无大右尾误伤，按裁定薄样本只作 flags；与 P-9 互补（P-8 捕 MEMECOIN 漏 CZ，P-9 捕 CZ 漏 MEMECOIN）但绝不可串联叠加，应各自独立单变量对基线做 A/B；建议优先于 P-9 排入本轮。

#### P-20261220-11 — high_hold_retail 新增 -12% 首次触达硬止损腿（慢跌亏损票提前离场）

- **类型**：sell_leg_config / 目标 high_hold_retail / 状态 ab_done；前置：sell_side
- **因子含义（skeptic 核对）**：profitPercent = 当前可靠价相对该仓位买入成本（FA 买锚 fire 价 buyPriceBnb，缺失时回落执行价）的浮动盈亏百分比 = (current−buyPrice)/buyPrice×100；卖出评估时刻由持仓+当前可靠价现算，实时/虚拟/回测同口径；缺值 null 比较恒 false（fail-closed）。boughtByPointType = 买成交点锁存的买入点位类型（字符串，首买写一次）。high_hold_retail = 高点站住散户慢热类型（tokenAgeSec>=180 ∧ 180s 最低市值>=10BNB ∧ relTrades180s>=6 ∧ marketCap<=25 ∧ 有 famous/smart 累计买入 ∧ anchorTickIsBuy==1 ∧ chg5Pct>=0 等）。首次触达 profitPercent<=-12 即触发全清。
- **改法含义**：在 strategy_library 主包 trading-standard-v1 的 sellLegs 数组末位追加卖腿 hhr_hard_stop_12（priority 0、cards all、bypassDebounce:true、cooldownSec null、maxExecutions null；插入后位置 id sell_22_0），条件 boughtByPointType == 'high_hold_retail' AND profitPercent <= -12；仅对 HHR 买入仓位生效，浮亏首次到 -12% 发全清卖信号截断慢跌左尾；不改触发/买侧/其它类型，零新 FA 键、PT/FP/SPT 不变，仅主包 v175→v176 经 deploy-trading-strategy.cjs 部署并同步卖腿清单单测。
- **机制**：high_hold_retail 近期亏损是典型「慢跌」而非闪崩：近期 14 个亏损回合中位持有 178.7s，首次跌破 -10% 发生在入场后中位 86.6s，而实际离场在首次 -10% 之后再拖 79.5s；曾跌破 -10% 的 10 个回合（10/14=71.4%）全部卖在 -10% 以下（中位最终 ROI -14.7%）。现有止损腿要等 fallLegDepthAfterEntry≥15%/25%（下跌止损A/B）并叠加确认窗（mid_cap 8000ms·5tick）与强下跌趋势门（high_cap 30s·20% 等），慢跌票在等「足够强的下跌腿」时一路阴跌到 -25%~-35% 才由 sell_2_1/sell_3_1 卖出；断流止损 sell_0_0 只管无成交静默票。新增一条只对 high_hold_retail 生效的硬止损，在浮亏首次 <= -12% 时立即全清，截断慢跌左尾。high_hold_retail 不在 market-maker-types.js 做市类型清单内，不触碰 T313 续二十三「做市币仓位卖出体系不动」的范围。
- **静态证据**：静态首次触达代理: overall {"n":102,"triggeredRounds":38,"savedRounds":33,"hurtRounds":5,"hurtWinningRounds":4,"deltaPnlBnb":0.20116,"savedDeltaBnb":0.6819,"hurtDeltaBnb":-0.48074,"deltaR; recent {"n":28,"triggeredRounds":10,"savedRounds":10,"hurtRounds":0,"hurtWinningRounds":0,"deltaPnlBnb":0.20338,"savedDeltaBnb":0.20338,"hurtDeltaBnb":0,"deltaRoiPt":3
- **风险/观察项**：w4 反证：同一规则会误伤 2 个先跌 -12% 后大涨的 winner——暴力雪球（w4，graduationSell，ROI +135.9%，首次 -12% 在 70.2s、之前最高仅 +4.6%）delta −0.2958B、ISO13133（w4，profitLock，ROI +16.5%，首次 -12% 在 179.9s、之前最高 +14.4%）delta −0.0571B；w4 净 −0.2456B。w3 另有 Desk +10.3%、雪球屎壳郎 +24.1% 两例小痛（净 −0.0012B）。；样本薄：近期仅 10 个触发回合（28 个 high_hold_retail 回合）；全窗 38 回合，+0.20B 幅度小（类型 ROI 仅 +0.99pt），是否稳健需引擎 A/B。；静态按首次触达 tick 价立即全清；引擎中同 priority 0 数组序在 profitLockExit 之后，极急跌时可能先被 profitLockExit（1500ms 确认窗）截获，实际省损可能小于静态。；未动做市清单类型（mm_early_confirm / market_maker_late_pit / regular / rhythm 等）——遵守 T313 续二十三否证「做市币 60s 快止损」与「现行卖出体系在做市币仓位上不动」；HHR 不在 market-maker-types.js。
- **skeptic pre_ab 裁决**：**approve_for_ab**；flags: ["thin_sample","recent_thin_sample","other:w4_counterevidence","other:priority_array_order","sell_gate_interaction","other:static_first_touch_proxy","other:category_append_position_id"]；requiredChanges: []
  - 摘要：HHR 慢跌是 sell 分析中唯一有明确卖侧‘卖晚’共性的结构（近期 14 亏损中位持有 178.7s、首触 -10% 在 86.6s、再拖 79.5s 离场）；-12% 首次触达硬止损静态近期 10 触发 10 saved 0 hurt（+0.2034B / +3.63pt），全窗 +0.2012B 但 w4 反证 -0.2456B 误伤 2 赢家已披露；HHR 不在 market-maker-types.js，不违反 T313 续二十三；允许单变量 A/B，但须在 A/B 观察引擎数组序 profitLockExit 先评与卖出门层拦截导致的静态-引擎偏差。
  - 完整理由：支持证据：sell 分析显示 HHR 近期亏损是慢跌而非闪崩——近期 14 个亏损回合中位持有 178.7s、首次跌破 -10% 发生在入场后中位 86.6s、实际离场再拖 79.5s，曾跌破 -10% 的 10/14 回合全部卖在 -10% 以下（中位最终 ROI -14.7%）；现有下跌止损 A/B 要等 fallLegDepthAfterEntry>=15%/25% 并叠加 mid_cap 8000ms·5tick 确认窗与强下跌趋势门（high_cap 30s·20%），断流止损只管无成交静默票，慢跌票常阴跌至 -25%~-35%。静态阶梯（逐轮首次触达 tick 价全清、遵守 T313 续二十三‘必须按首次触发起算’方法留档）：-12% 全窗 102 回合中 38 触发、33 saved/5 hurt（4 赢家）、Δ+0.2012B/+0.99pt；近期 28 回合中 10 触发、10 saved/0 hurt、Δ+0.2034B/+3.63pt（w0 +0.1211B、w1 +0.0823B、w2 +0.2446B、w3 -0.0012B、w4 -0.2456B）。T313 续二十三核验：该否证针对 market-maker-types.js 做市清单仓位（节奏/早买确认/普通/强势/后段/late_pit_shakeout_reclaim），high_hold_retail 不在 MARKET_MAKER_BUY_TYPES，且该案三否证为做市币 60s -15% 快止损/捆绑腿排除/门豁免，与本提案的 HHR 慢跌 -12% 独立；提案采用逐轮首起算而非第 N 秒快照，方法合规。风险披露（须写入 A/B 观察）：①w4 反证真实：同一规则在 w4 误伤暴力雪球（+135.9%，首次 -12% 在 70.2s，之前最高仅 +4.6%）delta -0.2958B 与 ISO13133（+16.5%）delta -0.0571B，w4 净 -0.2456B；w3 两例小痛净 ≈0；按近期优先原则 w0/w1 全正且无伤，允许 A/B 用真实五窗裁定；②引擎排序：新腿按约定追加数组末位，同 priority 0 的 stallStop(idx0)/profitLockExit(idx17)/premiseFailExit(idx18)/dipBounceExit(idx19) 数组序都在它之前，profitLockExit 还有 1500ms·3tick 确认窗，极急跌或自高点回撤够线时可能先被 profitLockExit 截获，实际行为可能小于静态‘首次触达立即全清’；③卖出门层：这是策略包普通卖腿（非引擎硬出口），触发后仍过 sell-point-type 分类与 sell-gate-layer——HHR 市值<=25 对应 high_cap(≥13.4，famous+smart+机器门)/mid_cap(8.1~13.4，famous 门)/low·normal(无在场门)，high_cap 慢跌信号可能被 famous_hold/smart_hold/machine_hold 拦、recovery_hold 亦可能命中（peak>=80∧curVs<=40∧chg5>0），静反事实未模拟；本腿 condition 不含 fallLegSec 故 strong_downtrend_hold 不适用，不含 idleSec 故 stall_quiet_hold 不适用；④近期触发仅 10 回合、全窗 38 回合，样本薄、绝对收益 +0.20B 幅度小；⑤若同包并行追加其它腿，新位置 id 会顺延，应在实现时以实际数组索引为准并同步文档/单测。为何允许 A/B：机制清晰、逐轮首触发起算方法正确、近期 10/10 saved 0 hurt、不触碰做市清单否证范围、单变量仅为策略包卖腿改动易回滚，按 2026-12-20 裁定薄样本/w4 反证披露后进入五窗引擎 A/B（post_ab 再按五窗与引擎真实离场裁定）。

#### G-P-20261220-4 — high_hold_peak_dry 峰后流动性比阈值 8→5（豁免 (5,8]，保留 0~5 干涸带）

- **类型**：criterion_change / 目标 high_hold_retail / 状态 land_rejected；前置：golden_dog_miss
- **因子含义（skeptic 核对）**：postPeakLiqPct = 峰后流动性比（%）：自首笔 tick 起逐秒统计成交额（买+卖，仅累计首 600 秒），找成交额峰值秒，取峰值秒之后有成交的各秒成交额中位数 ÷ 峰值秒成交额 ×100；≤8 原判「冲高后流动性枯竭」，越低越干涸；峰值秒之后无成交=null（fail-open 不命中）。athVsLaunchPct = 历史最高可靠价相对发行地板/首价的涨幅%（≥100=曾经冲高）；relTrades60s = 最近 60s 可靠成交笔数（≤25=现在也稀）。三键均为 FA 买点前 as-of 因子、无前视。
- **改法含义**：把 src/market-analysis/factor-pre-buy-check.js 的 high_hold_peak_dry 臂常量 HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT 从 8 改为 5（athVsLaunchPct>=100 ∧ relTrades60s<=25 两子句不变），同步单测并 bump FP/PT：只放行 postPeakLiqPct∈(5,8] 的高点站住信号（含金狗 Fsoul/串子 sole 信号），仍拦截 0~5 极端干涸带与其它门命中票；仅 HHR 已有臂阈值收紧，不改触发判据/主包/其它类型。
- **机制**：high_hold_peak_dry 拦截 postPeakLiqPct<=8%∧athVsLaunchPct>=100%∧relTrades60s<=25 的「峰后流动性枯竭」买点。全信号静态分桶显示 0~4 带确为拦对（≤4 负），4~5 混合/偏负，5~6 显著转正；将阈值从 8 收到 5 只放行峰后流动性尚有 5~8% 的票，保留 0~5 真正干涸带，区别于 0709Z 已 A/B 否决的 GD-P-1（8→4 会同时放行 4~5 干涸带）。
- **静态证据**：全信号静态放行 sole: n=26 胜率 61.54% ROI 26.61% hyp 1.3835B (ex-top2 6.11%); 金狗正样本偏差须 A/B 实盘结算
- **风险/观察项**：同臂 GD-P-1（8→4）已 A/B 否决（overall −1.12pt）；本提案为更窄切点 (5,8]；w2 主导（+1.286B），w1/w4 负（−0.050/−0.164B）；放行金狗 Fsoul/串子仅静态，实际退出须 A/B 结算。
- **skeptic pre_ab 裁决**：**approve_for_ab**；flags: ["rejected_before","multiple_testing","thin_sample","recent_thin_sample","other:w2_dominated","other:w1_w4_negative","other:golden_dog_exit_dependency","tail_risk"]；requiredChanges: []
  - 摘要：high_hold_peak_dry 阈值 8→5 只豁免 postPeakLiqPct∈(5,8] 带、保留 0~5 干涸带，与已 A/B 否决的 GD-P-1(8→4) 切点不同（不重放 4~5 干涸带）；全信号静态 sole 26 信号/21 票 61.54% 胜/ROI 26.61%/hyp +1.3835B、ex-top2 仍 +6.11%，机制可解释（5~8% 仍有承接≠枯竭）；但 w2 主导（+1.286B/占 93%）、w1/w4 负、w0/w1 合计≈0，放行金狗 Fsoul/串子实际退出受卖腿截断，且同臂曾 A/B 否决——允许 A/B 用引擎真实验证，须以近期 w0/w1 与真实离场为主判据。
  - 完整理由：支持证据：全信号五窗静态审计（audit-1355-w*.jsonl.gz，5,820 BUY signals）显示原臂 sole 拦截该带改为放行后 26 sole 信号/21 票/22 token，胜率 61.54%、hyp300 +1.3835B（ROI 26.61%）、中位 ret300 +11.93%，ex-top1 +9.27%、ex-top2 仍 +6.11%（非单票依赖），且放行金狗 2 只（Fsoul w0、串子 w1）；T403 分桶复核 ppl 0–2/-0.25、2–4/-0.11（拦对）vs 4–6/+0.19、6–8/+0.43（偏过宽复核点）。机制：峰后流动性比 5~8% 仍是有成交承接的稀疏带，不等于 0~5% 的枯竭真无人接盘，原 8% 线可能过宽一刀切。与已否证关系：GD-P-1（8→4，(4,8] 宽豁免）五窗 A/B 已否决（overall Δ-1.12pt、recent -0.17pt、HHR overall -3.51pt、ADDED 34 只 ROI -1.95%/ex-top2 -5.01%、放行金狗 4 只 +4.85% ex-top1 -1.62%）；本提案 8→5 只放行 (5,8] 更窄带，明确保留 4~5 负桶，属新切点+新分桶证据（1130Z 曾提 8→6 未 A/B），非逐字重提，但同臂同方向历史失败是重大风险。风险披露：①窗口结构差：sole byWindow w2 +1.2856B（占总 hyp 93%）、w3 +0.2612、w0 +0.051、w1 -0.0504、w4 -0.164；recent w0+w1 合计≈+0.0006B 基本持平，且 w1 放行唯一票为串子（ret300 -5.0%）；②金狗依赖静态代理：releasedSole 的 hyp300/ROI 不等于引擎真实卖腿收益；既有分析（lead 经验 0709Z）显示串子曾在买入后 73s 内 -20.1% 触发止损A、40min 后才反转 +1110%，Fsoul 买入后 2.75min 冲 +73.5%~+148% 后回撤 -32% 触发 profitLockExit 卖在约 +13.7%~+24%；A/B 中放行金狗的实际离场由现有卖腿决定，可能显著低于静态 hyp300；③w1/w4 负、w2 主导，若只看全窗会被旧窗掩盖——按近期窗口优先规则，A/B 必须以 recent(w0/w1) 与逐窗为主判据，不得用 overall 正掩盖 w1/w4；④样本薄（21 票/26 信号）、multiple_testing。为何允许 A/B：机制可解释（5~8 与 0~5 干涸可区分）、非前视/观察键、ex-top2 仍正、误伤分析专节要求金狗豁免提案给数据验证，前一否决针对更宽切点，按用户 2026-12-20 裁定‘可解释思路先上 A/B、反证由 A/B 与 post_ab 裁定’允许本轮五窗单变量 A/B；若 A/B 显示 recent 改善不达标或 w0/w1 任一退化/放行金狗实际 ROI 为负，post_ab 应 reject 并按 backlog 关闭不再重提。

#### P-20261220-9 — market_maker_late_pit 新增显式激活臂 mm_late_choppy_pullback_pit（launchPullbackN >= 18 拒）

- **类型**：gate_arm / 目标 market_maker_late_pit / 状态 skeptic_passed；前置：factor_filter
- **因子含义（skeptic 核对）**：launchPullbackN = 发行以来价格自高点回撤 ≥5% 的次数：FA 可靠价写点（_relPriceTrend 同源，chainLate/outlier/尘不进）逐笔单调累计——当前价低于本轮峰值且 (峰−价)/峰×100 ≥ TREND_SWING_PCT(5) 时计数 +1 并把峰值重置为当前价，待创新高再开新峰；全生命周期计数、单调不减、不随滑动窗丢历史；0=从未回调（有证据零值）；无可靠价时累计恒 0/键缺席 fail-open。fire 帧 asOf 可得、无前视；低=单边干净回调少，高≥18=反复冲高回落、抛压/杂讯多、后段做市台阶形态被多次打断（偏衰竭/派发）。
- **改法含义**：仅 market_maker_late_pit.policy.factorCheckArmActivate 末位追加显式激活臂 mm_late_choppy_pullback_pit（launchPullbackN 为有限数且 >=18 → hit 拒；键缺席/非有限数 fail-open 不命中）；拦「反复回调的衰竭后段做市盘」，放过回调次数少/台阶干净的强势后段做市票；不改触发判据/主包 P31/卖侧，零新 FA 键，bump FP/PT 并同步门行/版本单测。
- **机制**：发行以来价格自高点回撤 ≥5% 的次数 ≥18 = 票已反复冲高回落、抛压/杂讯多，后段做市的台阶形态已被多次打断，更可能是派发/衰竭盘而非干净台阶后的回调坑；本类型在买点位于衰竭阶段时后续缺少承接，容易被止损/形态破位。近期(w0+w1) 5 个 DROP 回合全亏（含财神YE/太空水豚/ONE/CZ/橘宝；漏 MEMECOIN 因 launchPullbackN=6）。
- **静态证据**：DROP n=15 胜率 26.67% ROI -2.08% (-0.062365B) vs KEEP n=11 胜率 81.82% ROI 94.35% (2.075592B); ΔROI 55.63pt; 近期Δ 33.51pt; top5Drop 0; bigWinnerDrop 0 (in-sample 静态线索)
- **风险/观察项**：thin_sample；recent_thin_sample；tail_risk(砍羊羔子/中国羊能飞/BI/大A四个赢家，bigWinnerDrop=0)；multiple_testing
- **skeptic pre_ab 裁决**：**approve_for_ab**；flags: ["thin_sample","recent_thin_sample","multiple_testing","trigger_dynamics","volume_drop","collinearity","other:drop_edge_small","other:t1_drop_positive"]；requiredChanges: []
  - 摘要：launchPullbackN>=18（发行以来≥5%回调次数过多=反复冲高回落、后段做市台阶已被打断）机制可解释、fire 时可得且全史单调计数非前视；近期 DROP 5/5 全亏，但全窗 DROP 15 回合 ROI 仅 -2.08%、净省 -0.062B 而砍掉 58% 回合与 4 个赢家，绝对增益弱于 P-8；允许单变量 A/B（不与 P-8 串联），建议排 P-8 之后/本轮 backlog。
  - 完整理由：支持证据：late_pit 近期 w0/w1 7 回合仅 1 胜 ROI -5.00%；近期 6 个亏损中 5 个满足 launchPullbackN>=18（橘宝/财神YE/太空水豚/ONE/CZ；漏 MEMECOIN 因 pullback=6）。静态全窗 DROP 15 回合 26.67%/-2.08%/-0.0624B vs KEEP 11 回合 81.82%/+94.35%/+2.0756B（Δ+55.63pt）；近期 DROP 5 回合 0 胜 -18.41%/-0.184B vs KEEP 2 回合 50%/+28.51%/+0.114B（Δ+33.51pt）；top5/bigWinner 0（砍羊羔子/中国羊能飞/BI/大A 四个非 big 赢家）。机制：后段做市币的台阶形态需要干净的单边节奏，反复 ≥5% 回调意味着抛压/杂讯持续打断台阶，更可能是衰竭派发盘，后续缺乏承接。风险披露：①极薄样本（总 n=26、recent n=7、近期 KEEP 仅 2 回合），permutationP 未做全族校准；②全窗 DROP ROI 仅 -2.08%、净省 -0.062B（w3 +18.4%、w4 +6.66% 为正，3/5 窗为负），其 ΔROI +55.63pt 很大程度来自 KEEP 留存的高 ROI 子集而非 DROP 本身够坏；阈值 18 位于 15→18→19 连续分布带；③volume_drop 严重：DROP 15/26=57.7% 成交会被拦，与 P-8 互补但高度重叠（P-8 12 回合、P-9 15 回合，近期 DROP 5 几乎重合换掉 MEMECOIN/CZ），同时命中概率高；④T1/T2+ 拆分：DROP 中 T1 3 回合 1 胜 ROI +6.39%、T2+ 12 回合 3 胜 -4.20%，正收益主要在 T2+，触发帧一律拒有 T1 误伤/触发动力学风险；⑤与 P-8 不可串联（用户明确互补不要同时串联），须各自单变量对基线做 A/B。为何仍允许 A/B：机制可解释、非前视/观察键、近期 5/5 亏损、无 big 误伤；按 2026-12-20 裁定薄样本/缩量只作 flags 不自动否决。但优先度低于 P-8（P-8 DROP 更坏 -7.35% 且只砍 12 回合、保留 14 回合 +2.19B），建议 P-9 留本轮 backlog 或排在 P-8 结果之后复核，避免同一类型同轮双改。

#### P-20261220-12 — mm_early_confirm 新增显式激活臂 mm_early_micro_bundle_single：microBundleBlockStreak >= 1 拒

- **类型**：gate_arm / 目标 mm_early_confirm / 状态 skeptic_passed；前置：factor_filter
- **因子含义（skeptic 核对）**：microBundleBlockStreak = FA 全史块表（state._blockBuyWalletBnbAll）上「小额多钱包块」的最长连续块数：小额多钱包块 = 同一区块内买入钱包数(wallet=sender||trader) ≥6 ∧ 该块每钱包买入额中位 ≤0.08 BNB（FA 常量 MICRO_BUNDLE_LINES）；streak 要求块号严格相邻(bn+1)，非相邻不累加；0=未见（有证据零值），≥1=出现过脚本化小额捆绑扫单；全史累计写点（复用 T366 同源块表，钱包段写钱包与金额），fire 时 asOf 可得、无前视；高=多钱包小额脚本化买盘指纹越强。
- **改法含义**：在 src/market-analysis/factor-pre-buy-check.js 新增仅 mm_early_confirm 激活的显式激活臂 mm_early_micro_bundle_single（microBundleBlockStreak >= 1 → hit 拒；键缺席/非有限数 fail-open），在 point-type-router.js 的 mm_early_confirm.policy.factorCheckArmActivate 追加，保持共享臂 mm_micro_bundle_streak (>=3) 对其它做市类型不变；拦早买前已出现任一小额多钱包捆绑块的票，放过零命中（无小额捆绑块）的早买票；零新 FA 键，不改触发判据/主包 P29。
- **机制**：早买前已出现 ≥1 个「同块 ≥6 个买入钱包且每钱包买入额中位 ≤0.08 BNB」的小额多钱包捆绑块（原共享臂要求连续 ≥3 块）：这是批量钱包脚本小额扫单/虚假买盘的指纹，买入额离散度极低且钱包数异常多，不是真实散户/做市主力；早买窗口容忍度过高，应直接拦截。
- **静态证据**：DROP n=25 胜率 24% ROI -11.22% (-0.560985B) vs KEEP n=132 胜率 34.09% ROI 22.09% (5.831065B); ΔROI 5.31pt; 近期Δ 1.59pt; top5Drop 0; bigWinnerDrop 0 (in-sample 静态线索)
- **风险/观察项**：DROP 25 回合里含 3 个近期赢家（笑笑牛 +50.7% / PQB +27.5% / PISS +56.2%）；原始共享臂阈值 3 为 T383 用户裁定后的较保守线，1 属激进收紧，需防误伤近期小赢家；w4 无命中。
- **skeptic pre_ab 裁决**：**approve_for_ab**；flags: ["thin_sample","recent_thin_sample","collinearity","multiple_testing","tail_risk","other:shadow_subsumes_existing_streak3_arm"]；requiredChanges: []
  - 摘要：microBundleBlockStreak>=1（早买前出现任何一个小额多钱包捆绑块=批量脚本小额扫单指纹）机制可解释、fire 帧可得、无前视；但 mm_early_confirm 已激活共享臂 mm_micro_bundle_streak(>=3)，本臂是同一键阈值 3→1 的激进收紧（仅 early_confirm），近期 DROP 含笑笑牛/PQB/PISS 三个赢家、recent Δ 仅 +1.59pt 且 KEEP 仍为负，与 P-7 也可能重叠；允许留作 A/B 候选，建议本轮 backlog（不与 P-7 同轮叠加）。
  - 完整理由：支持证据：mm_early_confirm 近期 51 回合 23.53% / -0.5056B / ROI -4.96%，是最大量弱类型；早买时若已出现批量钱包同块小额扫单，说明买盘是脚本/虚假买盘而非真实散户或做市主力。静态 DROP 25 回合 24% 胜 / -11.22% / -0.561B vs KEEP 132 回合 34.09% / +22.09% / +5.831B（Δ+5.31pt）；4/4 有 DROP 窗净额负（w0 -0.215/w1 -0.028/w2 -0.118/w3 -0.200B，w4 无命中）；top5Drop=0、bigWinnerDrop=0。共线/差集核查：mm_early_confirm 现行 policy 已含共享臂 mm_micro_bundle_streak（阈值 >=3，T383 用户裁定为保守线），基线已成交 early 回合的 streak 必在 {0,1,2}，因此本臂的增量命中=streak∈{1,2} 的 25 回合，等于仅对 early_confirm 把阈值 3 激进收紧到 1（旧臂在 early 上被完全遮蔽，门行会有两条同键臂，实现时需保留旧共享臂不动）；与 P-7 的 launchFirstWaveWallets>=14（首波钱包拥挤）可能高度重叠——同为多钱包首波/小额捆绑形状，二者不可同轮叠加，若先跑 P-7 须看其拦截是否已覆盖本臂。风险披露：①DROP 25 回合含 3 个近期赢家（笑笑牛 +50.7% / PQB +27.5% / PISS +56.2%），虽 bigWinner=0（<100%）但近期 KEEP 39 回合 23.08% / -3.37% 仍为负、近期 Δ 仅 +1.59pt，改善幅度有限；②T383 的 >=3 线是用户在看到‘连续 2 块 42 票 +0.294 含 10 张赢家’后特意调保守的线，1 属激进收紧，误伤风险由用户裁定背景放大；③permP=0.011 未做全族校准；④样本/近期（recent drop 12 / keep 39）并非极薄但 w4 零命中、分布集中。为何仍允许 A/B：机制可解释、事前可得、非前视/观察键、近期 DROP 净额负且无 bigWinner 误伤，按 2026-12-20 裁定允许进入 A/B；但因与既有共享臂同键共线且与 P-7 可能重叠，建议本轮先看 P-7，本臂留 backlog/下一轮单独 A/B，避免同一类型同时改两条高度相关的门臂导致归因不清。

#### P-20261220-13 — 高点站住新增显式激活臂 high_hold_top2_holder_thin（top2HolderCircPct <= 14.10 拒）

- **类型**：gate_arm / 目标 high_hold_retail / 状态 skeptic_passed；前置：factor_filter
- **因子含义（skeptic 核对）**：top2HolderCircPct = 池内净持仓排名前两大钱包的正净持仓合计 ÷ 流通分母 ×100：wallet=sender||trader，只统计池内买卖 tick 形成的净持仓（不并入 creator 预留、不跟踪普通转账），流通分母=max(_circTokens, Σ所有钱包正净持仓)（恒≤100）；不足 2 个正持仓者退化为 top1；FA 钱包聚合段更新（两阶段喂食下最新 tick 钱包段滞回，与 HHR 既有 holdersExDust 等同源），fire 时 asOf 可得、覆盖 100%；低≤14.10=前两大持有人合计只占流通约七分之一以下、筹码极度分散无核心主力/托底，高=有主力控盘或核心持有人托底。
- **改法含义**：在 src/market-analysis/factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_top2_holder_thin（top2HolderCircPct 为有限数且 <=14.102868412574171 → hit 拒；键缺席/null/非有限数 fail-open），仅在 point-type-router.js 的 high_hold_retail.policy.factorCheckArmActivate 末位追加、experiment_signals.js 类别镜像；仅 HHR 触发帧当场拒「无核心持有人托底、筹码极分散」的高点站住买点，放过 top2 持仓较充足（>14.1%）的票；不改主包 P27/类型判据，零新 FA 键。
- **机制**：高点站住成立需要高位横盘期间有持续持有者/大额共识托底。top2HolderCircPct <=14.10% 表示池内前两大净持仓钱包合计只占流通约七分之一以下——筹码极度分散、无明确主力或核心持有者；这类票在高位回落时缺少承接与护盘，容易一路滑落并被下跌止损A/B截断（18 个 DROP 回合 33.3% 胜、ROI -8.33%、-0.300B；含 BTW -32.8% 硬止损、FREEZE -31.3%、嗅嗅 -30.8%、币安金羊 -27.1% 等）。谁在卖=无核心持有人时的分散散户卖出；谁在买=零星追涨的小钱包；为什么可事前识别=FA 由池内买卖净持仓实时计算 top1/top2 排名，fire 帧资金/钱包聚合即可得（覆盖率 100%）。本臂是低侧拦截，与历史 T106 因过拦而退役的高侧集中度门方向不同（T106 拦 top2 过高；本臂拦 top2 过低=无托底）。
- **静态证据**：DROP n=18 胜率 33.33% ROI -8.33% (-0.299833B) vs KEEP n=84 胜率 57.14% ROI 31.8% (5.341929B); ΔROI 7.08pt; 近期Δ 2.1pt; top5Drop 0; bigWinnerDrop 0 (in-sample 静态线索)
- **风险/观察项**：w1/w3 DROP 净额小幅为正；阈值 14.10 距大赢家 夯(14.72,+287%) 约 4.4%；历史 T106 曾退役高侧集中度门（方向不同）。
- **skeptic pre_ab 裁决**：**approve_for_ab**；flags: ["thin_sample","recent_thin_sample","multiple_testing","other:windows_drop_mixed","other:threshold_near_big_winner","other:t106_history_different_direction"]；requiredChanges: []
  - 摘要：high_hold_retail 新增 high_hold_top2_holder_thin（top2HolderCircPct<=14.10，前两大持有人合计不足流通 1/7=无核心托底筹码极散）机制可解释、fire 帧可得、非前视；全窗 Δ+7.08pt、近期 Δ+2.10pt、top5/big 0，允许 A/B；但 w1/w3 DROP 净额为正、阈值距大赢家夯(14.72,+287%) 仅 4.4%、历史 T106 曾退役同键高侧集中度门（方向不同）为风险披露，建议本轮 backlog（与 P-10 同类型不叠加）。
  - 完整理由：支持证据：HHR 全窗 102 回合 52.94%/ROI 24.72%，近期 28 回合 50%/ROI 4.74% 弱；静态 DROP 18 回合 33.33% / -8.33% / -0.2998B vs KEEP 84 回合 57.14% / +31.8% / +5.342B（Δ+7.08pt），recent DROP 6 回合 50% / -2.98% / -0.0358B vs KEEP 22 回合 50% / +6.84% / +0.30098B（Δ+2.10pt）；T1 DROP 6 回合 33.3%/-9.43% 与 T2+ DROP 12 回合 33.3%/-7.78% 均负；top5Drop=0、bigWinnerDrop=0、nullCoverage 100%。机制：高点站住要求高位横盘期间有持续持有/承托，前两大净持仓合计过低说明无明确主力/核心持有人护盘，高位回落时缺承接，易被下跌止损A/B 截断（DROP 含 BTW -32.8%、FREEZE -31.3%、嗅嗅 -30.8%、币安金羊 -27.1%）。T106 核验：T106 退役的是 `top2HolderCircPct < 55` 高侧集中度门（拦控盘过高、过拦），本臂是低侧<=14.10 且仅 HHR 类型，方向相反、机制不同，不属已否证方向重提，但历史说明该键有‘线位过拦’前科须谨慎。风险披露：①w1/w3 DROP 净额小幅为正（+3.19%/+0.53%），5 个有 DROP 窗中 3 个为负，recent w0 DROP ROI -15.32% 但 w1 DROP +3.19%，direction 混合；②阈值 14.10 距大赢家夯(14.72,+287%) 仅约 4.4%，邻近有 14.23/14.31/14.53 正收益小票，存在阈值崖/误伤大赢家风险；③近期 DROP 仅 6 回合、permP=0.003 未做全族校准；④与 P-10 同类型 HHR，两门臂不能同轮叠加。为何仍允许 A/B：机制可解释、事前可算、全窗与近期 Δ 均为正且大赢家/前五零误伤，按 2026-12-20 裁定允许 A/B；但相对 P-10（5/5 窗 DROP 净额负、T1/T2+ 双层均负、阈值距大赢家更远）本臂方向混合且更贴大赢家，建议本轮先跑 P-10，本臂留 backlog/下一轮独立验证。

### 4.2 各弱类型「因子过滤策略备选表」（来自全因子扫描 findings，静态线索）

#### mm_early_confirm（全因子覆盖：295/348 扫描 + 53 排除；candidatesTotalBeforeLimit=785；improvementIdeas=293）

| 因子/思路 | 方向/条件 | DROP（n/胜率/ROI） | KEEP（n/胜率/ROI） | ΔROI | 近期Δ | 逐窗负 | top5/big 误伤 | 裁决与理由 |
|---|---|---|---|---:|---:|---|---|---|
| LA-early-1 【激进优先候选 #1】mm_early_confirm 组合强门控 mm_early_bad_entry_quality（6 条早买结构劣化 | launchFirstWaveWallets,firstBlockRiseFro composite | 50/8%/-12.96% | 107/43.93%/30.68% | 13.9 | 7.58 | 5/5 | 0/0 | candidate：激进优先候选 #1：KDROP 50 回合仅 8% 胜 ROI -12.96%（-1.296B），KEEP 107 回合 43.93% 胜 ROI 30.68%（+6.566B）；近期 KEEP 26 回合 34.62% 胜 ROI +2.62%（+0.136 |
| LA-early-5 【激进候选·高胜率子集】mm_early_confirm 只保留 blkNetBuyRatioPct > 99.17 的纯吸筹帧（拒所有 < | low 99.17 | 129/27.13%/13.85% | 28/57.14%/30.31% | 13.53 | 23.93 | 2/5 | 4/13 | candidate：高胜率子集识别（激进、观察）：近期 KEEP 58.33% 胜 ROI 18.97% vs 基线 23.53%/-4.96%，全窗 57.14%/30.31%；但缩量 82%、丢 13 大赢家/4 top5、整体净额 -3.57B，且阈值 99.17 紧贴大赢 |
| PF-early-032 mm_early_confirm 新增显式激活臂 mm_early_micro_bundle_single：microBundleBlock | high 1 | 25/24%/-11.22% | 132/34.09%/22.09% | 5.31 | 1.59 | 4/4 | 0/0 | candidate：进入本轮激进候选（rank 3，arm mm_early_micro_bundle_single，threshold 1）：DROP n=25 胜率 24% ROI -11.22% vs KEEP n=132 ROI 22.09%，ΔROI 5.31pt，近期 |
| PF-early-036 mm_early_confirm 新增显式激活臂 mm_early_wave_crowd：launchFirstWaveWallets >= | high 14 | 18/11.11%/-11.17% | 139/35.25%/20.4% | 3.62 | 1.15 | 5/5 | 0/0 | candidate：进入本轮激进候选（rank 4，arm mm_early_wave_crowd，threshold 14）：DROP n=18 胜率 11.11% ROI -11.17% vs KEEP n=139 ROI 20.4%，ΔROI 3.62pt，近期 ΔROI  |
| PF-early-060 mm_early_confirm 新增显式激活臂 mm_early_first_block_pump：firstBlockRiseFromL | high 71.84 | 14/7.14%/-12.86% | 143/34.97%/19.69% | 2.91 | 0.86 | 5/5 | 0/0 | candidate：进入本轮激进候选（rank 5，arm mm_early_first_block_pump，threshold 71.84）：DROP n=14 胜率 7.14% ROI -12.86% vs KEEP n=143 ROI 19.69%，ΔROI 2.91pt |
| PF-early-102 mm_early_confirm 新增显式激活臂 mm_early_low_block_net_buy：blkNetBuyRatioPct  | low 15.56 | 8/0%/-18.97% | 149/34.23%/18.7% | 1.92 | 0.96 | 4/4 | 0/0 | candidate：进入本轮激进候选（rank 7，arm mm_early_low_block_net_buy，threshold 15.56）：DROP n=8 胜率 0% ROI -18.97% vs KEEP n=149 ROI 18.7%，ΔROI 1.92pt，近期  |
| PF-early-109 mm_early_confirm 新增显式激活臂 mm_early_never_dipped_floor：launchMinVsFloorP | high 59.83 | 9/0%/-14.41% | 148/34.46%/18.68% | 1.9 | 0.9 | 4/4 | 0/0 | candidate：进入本轮激进候选（rank 6，arm mm_early_never_dipped_floor，threshold 59.83）：DROP n=9 胜率 0% ROI -14.41% vs KEEP n=148 ROI 18.68%，ΔROI 1.9pt，近期 |
| PF-early-101 mm_early_confirm 新增显式激活臂 mm_early_weak_momentum：earlyReturn <= 32.45 拒 | low 32.45065472381323 | 10/0%/-11.02% | 147/34.69%/18.67% | 1.89 | 0.73 | 5/5 | 0/0 | candidate：进入本轮激进候选（rank 8，arm mm_early_weak_momentum，threshold 32.45）：DROP n=10 胜率 0% ROI -11.02% vs KEEP n=147 ROI 18.67%，ΔROI 1.89pt，近期 ΔR |
| LA-early-3 【激进优先候选 #2】mm_early_confirm 仓位半额（config.pointTypes.cardQuota.mm_early_ | config.pointTypes.cardQuota  | — | — | — | — | —/— | —/— | candidate：激进优先候选 #2（组合风控、零代码）：全窗 ROI、recent、w0/w1 ROI 全升，保留 157 回合交易与 16 个大赢家；代价是绝对 PnL 减少 2.64B（该类型正期望的一半）。与任何买门 A/B 正交，可作 next-strategy 立即 |
| LA-early-4 【激进候选】mm_early_confirm 停用评估（config.pointTypes.active.mm_early_confirm  | config.pointTypes.active.mm_early_confir  | — | — | — | — | —/— | —/— | candidate：量化的停用依据与影响面：近期与 w0 显著改善（recent ROI +8.36pt，w0 +7.67pt），但整体净额损失 +5.27B 且放弃 16 大赢家/5 毕业；不推荐在未先试「半额/combo6 强门控」前直接全停。作激进备选留档待 Boss 裁定 |
| LA-early-6 【激进候选·卖侧时间退出】mm_early_confirm 持仓满 60 秒无条件离场（时间退出） | timeExit60s  | — | — | — | — | —/— | —/— | candidate：激进卖侧候选：近期/w0 大幅改善，但全窗 ROI 下降 2.99pt、误伤 14 大赢家/5 top5，且同族卖侧改动已在 T313 续二十三 被引擎 A/B 否证；仅作「只求 w0 止血」的激进选项，需 Boss 明确接受右尾代价并通过引擎 A/B。 |
| LA-early-2 【激进备选】mm_early_confirm 组合强门控 7 子条件（combo6 OR microBundleBlockStreak>=1 | launchFirstWaveWallets,firstBlockRiseFro composite | 60/13.33%/-12.08% | 97/44.33%/34.64% | 17.86 | 7.39 | 5/5 | 0/0 | backlog：备选；combo6 已覆盖主要收益并保留更多近期回合（26 vs 24）与更高近期 PnL（+0.136 vs +0.117）；7 子条件进一步增加叠门过拟合风险。 |
| PF-early-064 mm_early_confirm ≤ 4.25 过滤（tokenAgeSecSinceFirstBigBuy05，低侧） | low 4.25 | 23/21.74%/-8.06% | 130/33.85%/21.55% | 4.77 | 0.12 | 4/5 | 0/0 | backlog：backlog（阈值悬崖高风险）：<=4.25 剔除 23 回合 21.7% 胜 ROI -8.06%，近期 6 回合 0 胜，top5/big 0；但阈值紧贴大赢家咪咪仙人/GEORGE（4.30/4.35，+104%/+117%），T427 已记录 4.4 |
| PF-early-026 mm_early_confirm ≤ 0.061 过滤（postSweepMedBlockBuyBnb，低侧） | low 0.061 | 14/14.29%/-3.29% | 114/35.96%/20.93% | 4.15 | 1.69 | 3/4 | 0/1 | backlog：backlog（样本薄/机制张力）：高侧 0.6544 剔除 11 回合 ROI -8.49%，但近期仅 3 回合（-44.4%）且 29/157 null；低侧 0.061 剔除 14 回合 ROI -3.29% 但含 bigWinner 1、近期仅 5 回 |

（仅列前 14 条候选/backlog；完整非 rejected 清单共 27 条已写入 improvement-points.json / backlog，rejected 266 条见 findings）

#### high_hold_retail（全因子覆盖：317/360 扫描 + 43 排除；candidatesTotalBeforeLimit=343；improvementIdeas=undefined）

| 因子/思路 | 方向/条件 | DROP（n/胜率/ROI） | KEEP（n/胜率/ROI） | ΔROI | 近期Δ | 逐窗负 | top5/big 误伤 | 裁决与理由 |
|---|---|---|---|---:|---:|---|---|---|
| PF-hhr-020 high_hold_retail <=14.102868412574171 过滤（top2HolderCircPct，低侧） | low 14.102868412574171 | 18/33.33%/-8.33% | 84/57.14%/31.8% | 7.08 | 2.1 | 3/5 | 0/0 | candidate：正式候选 P-20261220-TBD-hhr-3（high_hold_top2_holder_thin）：top2HolderCircPct <= 14.102868412574171（键缺席/null/非有限数 fail-open 不命中） |
| PF-hhr-016 high_hold_retail >=0.2943118412427969 过滤（anchor15sMaxBuyBnb，高侧） | high 0.2943118412427969 | 17/17.65%/-10.31% | 85/60%/31.72% | 7 | 2.66 | 5/5 | 0/0 | candidate：正式候选 P-20261220-TBD-hhr-1（high_hold_anchor_whale_buy）：anchor15sMaxBuyBnb >= 0.2943118412427969（键缺席/null/非有限数 fail-open 不命中） |
| PF-hhr-026 high_hold_retail <=0.02679466765343393 过滤（firstBlockBuyShare，低侧） | low 0.02679466765343393 | 11/9.09%/-18.44% | 91/58.24%/29.93% | 5.21 | 1.88 | 4/4 | 0/0 | candidate：正式候选 P-20261220-TBD-hhr-2（high_hold_first_window_thin）：firstBlockBuyShare <= 0.02679466765343393（键缺席/null/非有限数 fail-open 不命中） |
| PF-hhr-066 high_hold_retail >=6.042743229303775 过滤（burstWaveBuyBnb，高侧） | high 6.042743229303775 | 7/14.29%/-17.16% | 95/55.79%/27.8% | 3.08 | 1.11 | 4/4 | 0/0 | candidate：正式候选 P-20261220-TBD-hhr-4（high_hold_burst_buy_heavy）：burstWaveBuyBnb >= 6.042743229303775（键缺席/null/非有限数 fail-open 不命中） |
| LA-hhr-4 【额度激进选项】high_hold_retail cardQuota 1 → 0.5（半额）供 A/B/实盘配置决策 | cardQuota  | — | — | — | — | —/— | —/— | candidate：额度激进选项（非门控代码提案）：近期 ROI 4.74%<15%、w0 负、右尾缺席；全窗正且毕业右尾可观→不轻率停用，半额 0.5 是最直接的降敞口选项；与四条门控候选可并行由 Boss 决策。 |
| PF-hhr-007 high_hold_retail <=41 过滤（tradedBlkCountSinceFirstBigBuy08，低侧） | low 41 | 19/36.84%/-2.71% | 54/57.41%/36.02% | 11.3 | 7.45 | 4/5 | 0/0 | backlog：扫描首选（thr=41，DROP n=19 ROI -2.71%，Δ引擎 +6.3pt，recent +3.4pt）但未入正式候选：①覆盖仅 71.6%（29/102 为 null，实盘 fail-open 全部保留，null 组 55.2% 胜/ROI +2 |
| PF-hhr-010 high_hold_retail <=4.6588 过滤（buyVolumeBnbSinceFirstBigBuy08，低侧） | low 4.6588 | 13/38.46%/-4.15% | 60/55%/32.45% | 7.73 | 4.19 | 4/4 | 0/0 | backlog：覆盖 71.6%（null 组 ROI +21.65% 保留）；DROP n=13 -4.15%，recent Δ 引擎 +4.19pt，big 0/top5 0；效应弱于 tradedBlk 且同源；列 backlog。 |
| PF-hhr-009 high_hold_retail <=0.181 过滤（tradesPerSecSinceFirstBigBuy08，低侧） | low 0.181 | 12/41.67%/-0.16% | 61/54.1%/31.07% | 6.35 | 6 | 2/5 | 0/0 | backlog：覆盖 71.6% + DROP ROI 仅 -0.16%（-0.0038B）效应近零；列 backlog/留档（与上轮同键 backlog 一致）。 |
| PF-hhr-022 high_hold_retail <=146.35 过滤（tokenAgeSecSinceFirstBigBuy08，低侧） | low 146.35 | 8/25%/-5.69% | 65/55.38%/29.83% | 5.11 | 2.8 | 3/3 | 0/0 | backlog：覆盖 71.6% + 样本薄（n=8，25% 胜 / ROI -5.69%），recent Δ 引擎 +2.8；同族先用 tradedBlk/主臂；列 backlog。 |
| PF-hhr-064 high_hold_retail >=0.3061 过滤（machineNetBuy180，高侧） | high 0.3061 | 13/30.77%/-7.29% | 89/56.18%/29.39% | 4.67 | 0.35 | 4/4 | 0/0 | backlog：DROP n=13 / 30.8% 胜 / ROI -7.29% / -0.190B，wNeg 4/4，recent Δ 引擎 +0.35pt；但 T1 DROP 为正 +1.84%、仅 T2+ -17.95%；且同键臂 high_hold_machine_n |
| PF-hhr-049 high_hold_retail >=43 过滤（burstWaveBuyN，高侧） | high 43 | 11/45.45%/-7.18% | 91/53.85%/28.57% | 3.85 | 1.32 | 3/5 | 0/0 | backlog：与 burstWaveBuyBnb 同族（当前 burst 波买入笔数≥43）：DROP n=11 / 45.5% 胜 / ROI -7.2% / -0.158B，big 0/top5 0，w1/w3 DROP 为正；区分度弱于 burstWaveBuyBnb |
| PF-hhr-044 high_hold_retail >=3 过滤（trendRecentDownCount，高侧） | high 3 | 7/14.29%/-12.52% | 95/55.79%/27.46% | 2.74 | 2.01 | 4/4 | 0/0 | backlog：low_variance + 极端尾（值=3 为最大档，n=7，14.3% 胜 / ROI -12.52% / -0.175B，wNeg 4/4，recent Δ +2.01pt，big 0/top5 0，T1/T2+ 均负）——机制可解释（近端趋势连续3步下 |
| PF-hhr-045 high_hold_retail >=0.75 过滤（trendRecentDownRatio，高侧） | high 0.75 | 7/14.29%/-12.52% | 95/55.79%/27.46% | 2.74 | 2.01 | 4/4 | 0/0 | backlog：与 trendRecentDownCount 同源（0.75=3/4 步下跌），数值重复（n=7 -12.52%）；列 backlog 留档，不另立候选。 |
| PF-hhr-037 high_hold_retail >=3 过滤（splitBuyWallets90，高侧） | high 3 | 6/16.67%/-15.23% | 96/55.21%/27.21% | 2.49 | 2.66 | 4/5 | 0/0 | backlog：thin_sample(n=6) 但数据干净：DROP 6 回合 16.7% 胜 / ROI -15.23% / -0.183B，recent Δ +2.66pt（近2回合 -29.9%），wNeg 4/5，bigWinnerDrop=0/top5Drop=0 |

（仅列前 14 条候选/backlog；完整非 rejected 清单共 19 条已写入 improvement-points.json / backlog，rejected 188 条见 findings）

#### market_maker_late_pit（全因子覆盖：320/362 扫描 + 42 排除；candidatesTotalBeforeLimit=215；improvementIdeas=undefined）

| 因子/思路 | 方向/条件 | DROP（n/胜率/ROI） | KEEP（n/胜率/ROI） | ΔROI | 近期Δ | 逐窗负 | top5/big 误伤 | 裁决与理由 |
|---|---|---|---|---:|---:|---|---|---|
| PF-late-008 market_maker_late_pit ≥18 过滤（launchPullbackN，高侧） | high 18 | 15/26.67%/-2.08% | 11/81.82%/94.35% | 55.63 | 33.51 | 3/5 | 0/0 | candidate：正式候选（PTL-1355-2）：高侧 ≥ 18: DROP n=15 胜率 26.67% ROI -2.08% (-0.062365B) vs KEEP n=11 胜率 81.82% ROI 94.35% (2.075592B); ΔROI 55.63pt; |
| PF-late-007 market_maker_late_pit ≤14.58 过滤（reboundFromLow5sPct，低侧） | low 14.58 | 12/16.67%/-7.35% | 14/78.57%/78.2% | 39.48 | 45.94 | 3/4 | 0/0 | candidate：正式候选（PTL-1355-1）：低侧 ≤ 14.58: DROP n=12 胜率 16.67% ROI -7.35% (-0.176463B) vs KEEP n=14 胜率 78.57% ROI 78.2% (2.18969B); ΔROI 39.48pt |
| LA-late-4 market_maker_late_pit 卡牌额度减半（cardQuota 0.5）降近期亏损暴露 | pointTypes.cardQuota 0.5 | — | — | — | — | —/— | —/— | candidate：激进降暴露方案之一：不砍右尾/不改逻辑，只把近期亏损绝对额减半；w0/recent ROI 小幅改善，代价是全窗 ROI −0.41pt。适合作为「不想停用又怕近期继续亏」的中间档，送引擎 A/B（cardQuota 是引擎已支持配置项）。 |
| LA-late-5 market_maker_late_pit 暂不激活（active:false 停用评估） | pointTypes.active  | — | — | — | — | —/— | —/— | candidate：最激进止血选项：近期/ w0 胜率与 ROI 均改善，代价是全窗少赚 +2.0132B、ROI −0.85pt、w2/w3 明显回落；薄样本（n=26/recent 7）下停用可能错过下一轮右尾。排序置末位，仅作近窗持续恶化时的应急开关或 Boss 风险偏好选 |
| PF-late-011 market_maker_late_pit ≥80 过滤（buyAmountCoreCount，高侧） | high 80 | 11/18.18%/-8.46% | 15/73.33%/73.31% | 34.59 | 33.51 | 3/3 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-016 market_maker_late_pit ≥56 过滤（buyCount60s，高侧） | high 56 | 11/27.27%/-3.65% | 15/66.67%/69.79% | 31.07 | 23.06 | 3/5 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-021 market_maker_late_pit ≥39 过滤（bigBuyersCount，高侧） | high 39 | 11/27.27%/-3.4% | 15/66.67%/69.6% | 30.88 | 21.49 | 3/5 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-017 market_maker_late_pit ≥4.472267328814643 过滤（actTotalBnb60Ex15Buy，高侧） | high 4.472267328814643 | 11/18.18%/-2.76% | 15/73.33%/69.14% | 30.42 | 23.06 | 2/4 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-024 market_maker_late_pit ≥45 过滤（washWalletCount，高侧） | high 45 | 10/20%/-6.12% | 16/68.75%/66.74% | 28.02 | 21.49 | 3/4 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-009 market_maker_late_pit ≥18.12 过滤（buyVolumeBnbSinceFirstBigBuy08，高侧） | high 18.12 | 9/33.33%/-2.23% | 16/62.5%/66.19% | 27.47 | 45.94 | 2/4 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-031 market_maker_late_pit ≥18.037476880844867 过滤（buyVolumeBnb，高侧） | high 18.037476880844867 | 10/30%/-4.15% | 16/62.5%/65.51% | 26.79 | 21.49 | 2/4 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-032 market_maker_late_pit ≥18.0375 过滤（buyVolumeBnbSinceFirstBigBuy05，高侧） | high 18.0375 | 10/30%/-4.15% | 16/62.5%/65.51% | 26.79 | 21.49 | 2/4 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-033 market_maker_late_pit ≥18.037476880844867 过滤（lifetimeBuyVolumeBnb，高侧） | high 18.037476880844867 | 10/30%/-4.15% | 16/62.5%/65.51% | 26.79 | 21.49 | 2/4 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |
| PF-late-028 market_maker_late_pit ≥98 过滤（sellCount，高侧） | high 98 | 10/20%/-4.02% | 16/68.75%/65.42% | 26.7 | 21.49 | 3/4 | 0/0 | backlog：统计方向为正，列 backlog（未进本轮 A/B） |

（仅列前 14 条候选/backlog；完整非 rejected 清单共 33 条已写入 improvement-points.json / backlog，rejected 130 条见 findings）

## 5. 五窗 A/B 结果（recent=w0+w1 优先，完整性四条全 0）

### 5.1 A/B 总览（recent 在前）

| 组/提案 | recent ctl → trt（n/胜率/ROI） | recent ΔROI / ΔWR / 改善窗 | overall ctl → trt（回合/胜率/ROI/净额） | overall ΔROI / ΔPnl | 缩量 | 改善窗 | top5/big/毕业 miss | 完整性 |
|---|---|---|---|---|---:|---:|---|---|
| G-P-20261220-4 | 156/39.74%/12.26% → 163/39.26%/11.8% | **-0.46pt** / -0.48pt / 1/2（maxDrop 0.83） | 469/43.5%/24.27%/+22.76319B → 489/43.56%/23.27%/+22.761861B | **-1pt** / -0.001329B | -4.26% | 1/5 | 0/0/0 | 0/0/0/0 |
| combo-cross-type（P-7+P-8+P-10） | 156/39.74%/12.26% → 125/47.2%/18.65% | **6.39pt** / 7.46pt / 2/2（maxDrop 0） | 469/43.5%/24.27%/+22.76319B → 396/49.49%/30.67%/+24.288693B | **6.4pt** / 1.525503B | 15.57% | 5/5 | 0/0/0 | 0/0/0/0 |
| P-20261220-11 | 156/39.74%/12.26% → 156/39.74%/12.79% | **0.53pt** / 0pt / 2/2（maxDrop 0） | 469/43.5%/24.27%/+22.76319B → 469/42.86%/24.42%/+22.905855B | **0.15pt** / 0.142665B | 0% | 4/5 | 0/0/0 | 0/0/0/0 |

### 5.2 逐窗结果（先 w0/w1，再 w2~w4）

**combo-cross-type**

| 窗口 | ctl 回合/胜率/ROI/净额 | trt 回合/胜率/ROI/净额 | ΔROI | Δ胜率 |
|---|---|---|---:|---:|
| w0 | 80/35%/4.15%/+0.664224B | 60/43.33%/10.86%/+1.303653B | 6.71pt | 8.33pt |
| w1 | 76/44.74%/20.8%/+3.16134B | 65/50.77%/25.84%/+3.358889B | 5.04pt | 6.03pt |
| w2 | 121/46.28%/29.4%/+7.113714B | 110/50%/33.23%/+7.310035B | 3.83pt | 3.72pt |
| w3 | 107/42.99%/19.75%/+4.227046B | 91/48.35%/24.51%/+4.461012B | 4.76pt | 5.36pt |
| w4 | 85/47.06%/44.69%/+7.596866B | 70/54.29%/56.11%/+7.855105B | 11.42pt | 7.23pt |

**P-20261220-11**

| 窗口 | ctl 回合/胜率/ROI/净额 | trt 回合/胜率/ROI/净额 | ΔROI | Δ胜率 |
|---|---|---|---:|---:|
| w0 | 80/35%/4.15%/+0.664224B | 80/35%/4.74%/+0.757763B | 0.59pt | 0pt |
| w1 | 76/44.74%/20.8%/+3.16134B | 76/44.74%/21.27%/+3.232594B | 0.47pt | 0pt |
| w2 | 121/46.28%/29.4%/+7.113714B | 121/46.28%/30.23%/+7.316038B | 0.83pt | 0pt |
| w3 | 107/42.99%/19.75%/+4.227046B | 107/42.06%/19.97%/+4.274503B | 0.22pt | -0.93pt |
| w4 | 85/47.06%/44.69%/+7.596866B | 85/44.71%/43.09%/+7.324957B | -1.6pt | -2.35pt |

**G-P-20261220-4**

| 窗口 | ctl 回合/胜率/ROI/净额 | trt 回合/胜率/ROI/净额 | ΔROI | Δ胜率 |
|---|---|---|---:|---:|
| w0 | 80/35%/4.15%/+0.664224B | 85/35.29%/4.3%/+0.730655B | 0.15pt | 0.29pt |
| w1 | 76/44.74%/20.8%/+3.16134B | 78/43.59%/19.97%/+3.115722B | -0.83pt | -1.15pt |
| w2 | 121/46.28%/29.4%/+7.113714B | 127/47.24%/28.17%/+7.154021B | -1.23pt | 0.96pt |
| w3 | 107/42.99%/19.75%/+4.227046B | 112/43.75%/19.04%/+4.26493B | -0.71pt | 0.76pt |
| w4 | 85/47.06%/44.69%/+7.596866B | 87/45.98%/43.08%/+7.496532B | -1.61pt | -1.08pt |

### 5.3 combo-cross-type 按 pointType 拆解与非目标类型对拍

| pointType | ctl n/胜率/ROI/净额 | trt n/胜率/ROI/净额 | ΔROI/ΔPnL/Δn | recent ctl → trt（n/ROI） | 逐窗 ROI（ctl→trt） |
|---|---|---|---|---|---|
| **mm_early_confirm**（目标） | 157/32.48%/16.78%/+5.270082B | 107/43.93%/30.68%/+6.566261B | **+13.9pt** / 1.296179B / -50 | 51/-4.96% → 26/2.62%（+7.58pt） | w0: -9.34→-3.63；w1: 0.83→8.86；w2: 40.2→51.37；w3: 14.29→23.66；w4: 35.69→56.32 |
| **market_maker_late_pit**（目标） | 26/50%/38.72%/+2.013228B | 14/78.57%/78.2%/+2.18969B | **+39.48pt** / 0.176462B / -12 | 7/-5% → 2/40.94%（+45.94pt） | w0: -23.51→0；w1: 19.66→40.94；w2: 46.11→76.53；w3: 81.8→144.52；w4: 21.83→21.83 |
| **high_hold_retail**（目标） | 102/52.94%/24.72%/+5.042095B | 88/59.09%/30.16%/+5.307446B | **+5.44pt** / 0.265351B / -14 | 28/4.74% → 25/7.4%（+2.66pt） | w0: -0.56→2.12；w1: 9.33→12.28；w2: 13.45→16.74；w3: 23.74→24.88；w4: 49.12→66.79 |

非目标类型对拍结果：

| 类型 | identical | ctl n/胜率/ROI | trt n/胜率/ROI | Δ | 说明 |
|---|---|---|---|---|---|
| mm_early_organic_momentum | false | 117/45.3%/23.6% | 118/44.92%/23.06% | Δn 1，ΔPnl -0.081669B（窗 ["w1"]） | 由 P-7 拦截后同票 0.45~1.8s 跨类型再成交（spillover） |
| market_maker_regular_pit | false | 26/46.15%/46.48% | 28/42.86%/40.82% | Δn 2，ΔPnl -0.13082B（窗 ["w0","w2"]） | 由 P-7 拦截后同票 0.45~1.8s 跨类型再成交（spillover） |
| high_momentum_cool_turnover | true | 34/52.94%/29.85% | 34/52.94%/29.85% | Δn 0，ΔPnl 0B（窗 []） | 五窗逐位一致 |
| market_maker_rhythm_pit | true | 7/42.86%/33.46% | 7/42.86%/33.46% | Δn 0，ΔPnl 0B（窗 []） | 五窗逐位一致 |

- 核验结论：非目标类型非逐位一致：mm_early_organic_momentum(w1 +1 笔)/market_maker_regular_pit(w0 +1 笔、w2 +1 笔) 各多 1 笔 0.2 BNB 亏损，合计 -0.212489 BNB；high_momentum_cool_turnover 与 market_maker_rhythm_pit 两类型五窗逐位一致。成因非同资金池/持仓耦合，而是同票跨类型衔接：3 笔均为 ctl 以 mm_early_confirm 成交、被 combo 新臂 mm_early_bad_entry_quality 拦截后，同票 0.45~1.8s 内以另一类型/腿成交（见 spilloverTrades）。
- 3 笔 spillover 明细：w0 MarsCapy(0x6269516d…) ctl mm_early_confirm → trt market_maker_regular_pit（-0.061792B，ctl 以 mm_early_confirm 成交；combo 该笔被新臂 mm_early_bad_entry_quality 拦截（gatePass=false），同票 0.45s 后以 market_maker_regular_pit 成交，新增 1 笔 0.2 BNB 亏损）；w1 能源币(0xdbee62e4…) ctl mm_early_confirm → trt mm_early_organic_momentum（-0.081669B，ctl 以 mm_early_confirm 成交；combo 该笔被拦，同票 1.8s 后以 mm_early_organic_momentum 成交，新增 1 笔 0.2 BNB 亏损）；w2 汤圆(0xd1b2ee67…) ctl mm_early_confirm → trt market_maker_regular_pit（-0.069028B，ctl 于 06:00:17.6 以 mm_early_confirm 成交；combo 该笔及 06:00:28.4 复评均被拦，同票 06:00:31.1 以 market_maker_regular_pit 成交，新增 1 笔 0.2 BNB 亏损）。
- 归因：目标三类型增量合计 +1.737992B，非目标溢出 −0.212489B → overall ΔPnl +1.525503B（与 compare-ab 一致）。

### 5.4 实验清单与完整性

- **ctl (shared)**：control {"w0":"9559ad41-3413-4288-b799-3b3fb6442a80","w1":"bde2c00a-01a9-491a-b974-ad5e41700646","w2":"2ed07dd9-47ab-4233-ba5d-2ace3ab877d7","w3":"dab7f660-5006-495e-9b9c-8c2838f80224","w4":"c759b5de-71fe-47d3-98c0-a5a21f6a0a5d"}；treatment {}
- **combo-cross-type**：control {"w0":"9559ad41-3413-4288-b799-3b3fb6442a80","w1":"bde2c00a-01a9-491a-b974-ad5e41700646","w2":"2ed07dd9-47ab-4233-ba5d-2ace3ab877d7","w3":"dab7f660-5006-495e-9b9c-8c2838f80224","w4":"c759b5de-71fe-47d3-98c0-a5a21f6a0a5d"}；treatment {"w0":"f8f09375-0efb-4acf-b2db-4fde0dbac48e","w1":"c04eb2c7-3c4f-4d78-84e9-1decf8bc4f38","w2":"72bde98c-e83f-4e06-a786-59bc81bb33c2","w3":"3c47922c-43f9-4155-81f7-f5c37d256d5f","w4":"cb26e720-5a98-4a83-ba41-141d681dcc6d"}；discarded []
- **G-P-20261220-4 (w1 用 w1b 替代)**：control {"w0":"9559ad41-3413-4288-b799-3b3fb6442a80","w1":"bde2c00a-01a9-491a-b974-ad5e41700646","w2":"2ed07dd9-47ab-4233-ba5d-2ace3ab877d7","w3":"dab7f660-5006-495e-9b9c-8c2838f80224","w4":"c759b5de-71fe-47d3-98c0-a5a21f6a0a5d"}；treatment {"w0":"d0ffe3a4-687f-4ec1-bfb9-bb1dde7cf608","w1":"0afa1548-5f57-4446-8688-c738b09bd8f0","w2":"2a391551-af09-4658-a7ea-4879edb42898","w3":"748968e8-73a5-4957-ac2e-99282dfcbda0","w4":"b9f107a2-09cd-46fe-adb5-3426b8a4d675"}；discarded [{"windowKey":"w1","id":"50d9d7e9-8528-4b8e-8c10-d3210f4dc071","name":"loop-1355-gp4-w1","tag":"r1355gp4","reason":"WRITE_FAIL=1（因子卖出过滤拦截行落库失败（已吞）| AGI 保存信号失败: TypeError: fetch failed，瞬断重试耗尽）","done":{"RC":0,"ERROR":0,"WRITE_FAIL":1,"GATE_EXC":0},"stats":"收益统计已写入: 78 票 | 胜率 43.6% | 净额 +3.1157 BNB | 收益率 +19.97%","retained":true,"note":"保留不删；不入 summary/ab；由 loop-1355-gp4-w1b 0afa1548-5f57-4446-8688-c738b09bd8f0 同窗口替代"}]
- **P-20261220-11 (w2 用 w2b 替代)**：control {"w0":"9559ad41-3413-4288-b799-3b3fb6442a80","w1":"bde2c00a-01a9-491a-b974-ad5e41700646","w2":"2ed07dd9-47ab-4233-ba5d-2ace3ab877d7","w3":"dab7f660-5006-495e-9b9c-8c2838f80224","w4":"c759b5de-71fe-47d3-98c0-a5a21f6a0a5d"}；treatment {"w0":"40df88c2-cc4d-472b-b8ef-f93db927a3e7","w1":"a5fb2163-9a51-4dae-8380-98b85ada7383","w2":"2f9a2650-9c12-4da1-93eb-53fd77a8cfbe","w3":"c498327c-3345-4f7f-a6bf-380fa4e90440","w4":"4452ecda-1682-4655-9e0c-cb8239dd582b"}；discarded [{"windowKey":"w2","id":"8efa7fa5-23ab-43fb-bebd-49b237379c82","name":"loop-1355-p11-w2","tag":"r1355p11","reason":"WRITE_FAIL=1（瞬断重试耗尽）","done":{"RC":0,"ERROR":0,"WRITE_FAIL":1,"GATE_EXC":0},"stats":"收益统计已写入: 121 票 | 胜率 46.3% | 净额 +7.3160 BNB | 收益率 +30.23%","retained":true,"note":"保留不删；不入 summary/ab；由 loop-1355-p11-w2b 2f9a2650-9c12-4da1-93eb-53fd77a8cfbe 同窗口替换"}]

- 完整性：所有采用实验 20/20 窗 done 均 RC=0 / ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0；日志三条（[ERROR]/落库失败/因子门异常）全 0；summary funnel unmatchedBuyTrades=0 / unmatchedRounds=0 / reconcile mismatchTokens=0 / officialErrors=0 / maxOfficialDiff=0；版本横幅与激活表断言通过。
- 版本断言：ctl PT284/FP143/v175；combo PT285/FP143/v175；gp4 PT284/FP144/v175；p11 PT284/FP143/trading-hhrstop12-ab v1（主包 trading-standard-v1 v175 未动）。
- 弃用旧行（保留不删，不入 summary）：gp4 旧 w1 `50d9d7e9-8528-4b8e-8c10-d3210f4dc071`（WRITE_FAIL=1）→ 替代 `0afa1548-5f57-4446-8688-c738b09bd8f0`；p11 旧 w2 `8efa7fa5-23ab-43fb-bebd-49b237379c82`（WRITE_FAIL=1）→ 替代 `2f9a2650-9c12-4da1-93eb-53fd77a8cfbe`（均为瞬断 fetch failed 重试耗尽）。

### 5.5 post_ab 终审（skeptic）

| 提案 | verdict | flags | 摘要 |
|---|---|---|---|
| P-20261220-7 | **approve_land** | ["multiple_testing","collinearity","other:composite_6_or_in_sample","other:threshold_cliff_risk","other:volume_drop_31_8pct","other:cross_type_spillover_opportunity_cost","other:post_land_subcondition_attribution_pending","other:w0_target_roi_still_negative"] | combo-cross-type（PT285/FP143，7c03fc60）五窗 A/B 完整干净：overall 469→396 回合、43.50%→49.49%、ROI 24.27%→30.67%（+6.40pt）、净额 +1.5255B、5/5 窗改善，recent(w0/w1) 12.26%→18.65%（+6.39pt，2/2，maxDrop 0），top5/bigWinner/毕业代理误伤均 0；本提案目标 mm_early_confirm 157→107 回合（缩量 31.8%）、32.48%→43.93%、ROI 16.78%→30.68%（+13.90pt，+1.2962B）、recent 51→26 回合 -4. |
| P-20261220-10 | **approve_land** | ["thin_sample","recent_thin_sample","multiple_testing","other:wallet_segment_ring_timing","other:static_drop_17_vs_engine_14","other:combo_attribution_shared_treatment","other:interaction_with_P11_untested"] | combo-cross-type 五窗 A/B 完整干净：overall 396 回合 49.49%/ROI 30.67%（ΔROI +6.40pt、+1.5255B、5/5 窗、recent +6.39pt 2/2）。本提案目标 high_hold_retail：102→88 回合（-13.7%）、胜率 52.94%→59.09%、ROI 24.72%→30.16%（+5.44pt，+0.2654B）、recent 28→25 回合 ROI 4.74%→7.40%（+2.66pt）、w0/w1 分别 +2.68/+2.95pt、5/5 窗 ROI 均改善、top5/bigWinner/毕业代理 0；风险为静态 recent DRO |
| P-20261220-8 | **approve_land** | ["thin_sample","recent_thin_sample","multiple_testing","trigger_dynamics","other:volume_drop_46pct_type","other:t1_drop_positive","other:recent_treatment_n2","other:combo_attribution_shared_treatment"] | combo-cross-type 五窗 A/B 完整干净：overall 396 回合 49.49%/ROI 30.67%（ΔROI +6.40pt、+1.5255B、5/5 窗、recent +6.39pt 2/2）。本提案目标 market_maker_late_pit：26→14 回合（缩量 46.2%）、胜率 50%→78.57%、ROI 38.72%→78.20%（+39.48pt，+0.1765B）、recent 7→2 回合 ROI -5.00%→+40.94%（+45.94pt）、w0 4→0 消除全部 4 笔亏损、5 窗 ROI 均改善、top5/bigWinner/毕业代理 0；风险是目标类型样本薄（treatm |
| P-20261220-11 | **approve_land** | ["thin_sample","recent_thin_sample","multiple_testing","sell_gate_interaction","other:priority_array_order","other:below_autoDecision_minDeltaRoiPt","other:single_window_counterevidence_w4","other:win_rate_decrease","other:interaction_with_P10_combo_untested","other:profit_percent_fire_anchor_live","other:requires_user_tradeoff_decision"] | P-20261220-11 独立单变量 A/B（base-arms 793a4542 PT284/FP143 + 独立包 trading-hhrstop12-ab v1 862410fd）完整干净：469 回合不变、胜率 43.50%→42.86%（-0.64pt）、ROI 24.27%→24.42%（+0.15pt）、净额 +0.1427B、缩量 0%；4/5 窗正（w0 +0.59/w1 +0.47/w2 +0.83/w3 +0.22，w4 -1.60pt），recent(w0/w1) +0.53pt 2/2、maxRecentDrop 0，top5/big/毕业代理 0；HHR n=102 不变、胜率 52.94%→50.00 |
| G-P-20261220-4 | **reject** | ["recent_window_regression","rejected_before","multiple_testing","other:overall_roi_regression","other:target_type_roi_regression","other:added_trades_low_quality","other:static_hypothesis_not_confirmed","other:single_window_improved"] | G-P-20261220-4（high_hold_peak_dry 阈值 postPeakLiqPct 8→5，FP144，be64c458）五窗 A/B 反向：overall 489 回合（+20）、胜率 43.50%→43.56%（+0.06pt）、ROI 24.27%→23.27%（ΔROI -1.00pt）、净额 -0.0013B、缩量 -4.26%（增 20 笔）；recent(w0/w1) ΔROI -0.46pt（w0 +0.15、w1 -0.83，improvedWindows 1/2）；逐窗仅 w0 +0.15pt，w1 -0.83/w2 -1.23/w3 -0.71/w4 -1.61（1/5 窗改善）；目标 HH |

逐提案完整 reasoning（全文见 skeptic/<id>-post.json）：

#### P-20261220-7 — post_ab approve_land

- reasoning：1) 完整性与单变量：ctl（base-arms 793a4542 PT284/FP143）五窗 469/43.50%/ROI 24.27%/+22.7632B 与旧基线（PT284/FP142，commit e1b9d2bc）逐位一致，验证 base-arms 三条未激活臂零行为影响；combo 7c03fc60 相对 base-arms 仅改 point-type-router.js（PT284→PT285 + 三个目标类型 policy 末位各追加 1 臂）+ 脚本镜像 + 单测版本/清单更新（55 files），无夹带逻辑改动；三臂函数实现逐条核对阈值/严格度（>=14、>=71.84、<=32.45、>=59.83、<=15.56、>=24；有限数检查 null fail-open）与提案逐字一致。combo 5 窗（f8f09375/c04eb2c7/72bde98c/3c47922c/cb26e720）errorCount/writeFailCount/gateExceptionCount/buySignalUnmatched/unmatchedRounds/reconcileMismatchTokens/officialErrors 全 0，maxOfficialDiff=0，bannerOk=true，statsWritten=true；funnel 五窗 unmatchedBuyTrades=0、unmatchedRounds=0、reconcile 全 0；无 discarded 行。版本横幅 PT285/FP143/SPT6/trading-standard-v1 v175 符合预期。2) 近期窗口优先：combo recent(w0+w1) 156→125 回合、39.74%→47.20%、ROI 12.26%→18.65%（deltaRoiPt +6.39）、improvedWindows 2/2、maxWindowRoiDropPt 0；逐窗 5/5 改善（w0 +6.71 / w1 +5.04 / w2 +3.83 / w3 +4.76 / w4 +11.42pt）。overall 469→396（volDrop 15.57%）、胜率 +5.99pt、ROI +6.40pt、净额 +1.5255B。满足 autoDecision 全部门槛（ΔROI 6.40≥1、treatment ROI 30.67≥15、improvedWindows 5≥4、maxWindowRoiDropPt 0≤3、recent 2/2、maxRecentWindowRoiDropPt 0≤1.5、top5/big/毕业代理 0、integrity 0、volDrop 15.57≤50）。3) 本提案目标 mm_early_confirm：157→107 回合（-50，-31.8%），胜率 32.48%→43.93%（+11.45pt），ROI 16.78%→30.68%（+13.90pt），净额 5.2701→6.5663B（+1.2962B）；逐窗 ROI 均改善（w0 -9.34→-3.63 +5.71、w1 0.83→8.86 +8.03、w2 40.20→51.37 +11.17、w3 14.29→23.66 +9.37、w4 35.69→56.32 +20.63）；recent 51→26 回合、胜率 23.53%→34.62%、ROI -4.96%→+2.62%（+7.58pt）、净额 -0.5056→+0.1361B（+0.6416B）。top5Miss/bigWinnerMiss=0。4) 溢出与归因：非目标类型核验 high_momentum_cool_turnover、market_maker_rhythm_pit 五窗逐位一致；normal 两臂 0 成交；mm_early_organic_momentum（w1 +1 笔）与 market_maker_regular_pit（w0/w2 各 +1 笔）共多 3 笔 0.2 BNB 亏损 -0.212489B（MarsCapy -0.0618B / 能源币 -0.0817B / 汤圆 -0.0690B），均为 ctl 以 mm_early_confirm 成交、被新臂拦截后同票 0.45~1.8s 以另一类型/腿再成交（spilloverTrades 已披露），属 P-7 拦截的机会成本而非资金池/持仓耦合。计入后 P-7 真实净收益约 +1.2962-0.2125=+1.0837B，方向与幅度仍强正；差异来自跨类型转由其它 leg 买入，总组合层面已由 overall ΔPnlBnb +1.5255B 覆盖。5) 机制与风险/反证：六子条件静态分项各自独立方向一致（DROP ROI -11.17/-12.86/-11.06/-14.41/-18.97/-13.66%，DROP 净额均负，recent ΔROI +1.15/+0.86/+0.59/+0.90/+0.96/+1.11，逐项 windowsDropNegative 4~5/5，top5/big 0），机制统一为早买启动质量六种事前劣化形态。风险仍在：6 阈值来自同一 157 回合 in-sample 扫描（permP=0.002 未做全族 max-stat 校准）、阈值邻近临界存在悬崖风险；与既有 mm_heavy_sell_pressure（blkNetBuyRatioPct<0 ∧ currentVsLaunchPct>110）在部分票上共线但后者先拦；缩量 31.8% 较大（w0 29→13、w1 22→13）；w0 目标类型 KEEP 后 ROI 仍为 -3.63%（只是相对改善，仍亏）；pre_ab 要求的『A/B 后若为正须补逐子条件命中分布/移除单子条件敏感度』在现有 ab 产物中尚未提供（仅静态分项证据），作为落地后必补归因项（见 notes），不以此阻断——因为整体 5/5 窗强正、三目标类型均正向、六分项静态全部同向、无右尾误伤，按用户 2026-12-20 裁定『不在证据上卡死可解释改进』。6) 结论：实现正确、单变量、完整性全 0、近期与全窗一致强正、无 top5/big 误伤；跨类型溢出已定量披露且计入后仍 +1.0837B，可接受。approve_land，三提案（P-7/P-8/P-10）随 combo 合并落定；合并落 main 时必须带上 base-arms 793a4542（三臂实现）与 7c03fc60（激活+PT285），仅 cherry-pick 激活提交会缺臂代码。

- notes：["落地后必补：从 combo 信号 metadata 统计 mm_early_bad_entry_quality 六子条件各自命中分布（互斥/重叠计数）与移除单子条件敏感度（离线重放或冻结快照消融），回报 Lead/next round；若发现某单子条件主导或过宽，再单独 A/B 收窄，不影响本次 combo 落定。","落地合并注意：combo 分支包含 base-arms 793a4542（三臂实现，FP143）与 7c03fc60（三臂 policy 激活，PT285），main 合并须带完整分支或依次 cherry-pick 两提交并跑单测（_test_loop1355_base_arms 等版本断言须更新到 PT285）。","w0 目标类型 ROI 仍 -3.63%，后续轮次继续优先优化近期早买确认；缩量 31.8% 需在实盘/虚拟前向观察早买确认触发量与新增被拒票后续表现。"]

#### P-20261220-10 — post_ab approve_land

- reasoning：1) 完整性与单变量：combo 7c03fc60 相对 base-arms 793a4542 仅在目标类型 policy 末位追加显式激活臂；armHighHoldAnchorWhaleBuy 实现为 typeof number && Number.isFinite(v) && v >= 0.2943118412427969（严格等于线命中、null fail-open）与提案逐字一致；ctl 与旧基线逐位一致；combo 五窗完整性全 0（ERROR/WRITE_FAIL/GATE_EXC/unmatchedRounds/reconcileMismatchTokens/officialErrors/maxOfficialDiff 全 0、bannerOk、statsWritten），funnel unmatchedBuyTrades=0、reconcile 全 0，无 discarded；版本 PT285/FP143/SPT6/v175。2) 近期窗口优先：combo recent 12.26%→18.65%（+6.39pt，2/2，maxWindowRoiDropPt 0）；目标 HHR recent 28→25 回合、胜率 50%→56%、ROI 4.74%→7.40%（+2.66pt）、净额 0.2652→0.3702B（+0.1050B）；w0 13→12 回合 ROI -0.56%→2.12%（+2.68pt）、w1 15→13 回合 ROI 9.33%→12.28%（+2.95pt）；近期方向明确正向。3) 总体目标：HHR 102→88（-14、-13.7%），胜率 52.94%→59.09%（+6.15pt），ROI 24.72%→30.16%（+5.44pt），净额 5.0421→5.3074B（+0.2654B），成本降 2.8B；5/5 窗 ROI 全部改善（w0 +2.68、w1 +2.95、w2 +3.29、w3 +1.14、w4 +17.67pt；w4 33→25 回合 ROI 49.12%→66.79%）；top5Miss=0、bigWinnerMiss=0、毕业代理=0。被移除 14 回合 = 2 胜 12 负、净 -0.2654B，与静态 DROP 5/5 窗净额为负一致。4) 机制：高点站住是拉升后长时间站住高位、依靠散户分散共识承接的慢热形态；若买前 15 秒内最大单笔买入达到 0.294 BNB，说明这一段由单笔大单/大户脉冲拉起/对倒而非分散散户接力，大单打完缺后续买盘，价格回落多被下跌止损A/断流止损截断。与本类型其它 13 条激活臂无同键重叠（anchor15sMaxBuyBnb 在其它类型仅用于低阈值买盘存在臂，语义/方向不同）；非前视、fire 帧可得（两阶段喂食时序与既有 HHR 判据同源，风险已披露）。5) 风险/反证与注意：① 静态 recent DROP 仅 3 回合（0 胜 ROI -17.49%），但引擎 recent 恰好减少 w0 1 笔 + w1 2 笔（HHR recent 28→25），与静态对齐；全窗静态 DROP 17 回合（w0 1/w1 2/w2 2/w3 3/w4 9）而引擎 HHR n 仅减 14（w0 -1/w1 -2/w2 -2/w3 -1/w4 -8）：w3/w4 共 3 回合未从 HHR 成交中消失（可能为拦后同票其它时刻/其它腿再入或触发重评，ab 未提供逐笔清单），使静态归因略高于引擎实际；但引擎真实结算 HHR ROI +5.44pt/净额 +0.2654B、5/5 窗正向，归因方向与量级仍支持本臂有效。② 阈值 0.2943 来自 in-sample 扫描（相邻 0.29~0.30 稳定为负、最大大赢家 0.2712 距 +8.5%，permP 未全族校准），存在过拟合/阈值敏感性；③ 钱包段事件环时序：两阶段喂食下最新 tick 的 wallet 段回推前 anchor15sMaxBuyBnb 可能少计最新一笔，与同环既有判据一致，回测/实盘同口径但可能轻微漏拦；④ combo 非目标类型 3 笔差异已定位为 P-7（mm_early_confirm）拦截后同票跨类型再成交（-0.2125B），不涉及 HHR；high_momentum_cool_turnover 与 market_maker_rhythm_pit 逐位一致，normal 0 成交；但组合臂内 P-10 与本提案未另设独立单臂对照，归因依赖互斥 pointType 与 perPointType 拆解，HHR n 严格减少且静态/引擎逐窗方向一致，可接受。⑤ 若 P-11（HHR -12% 硬止损卖腿）同时落定：P-11 的 A/B 是在未启用 P-10 的 HHR 102 回合上测的，P-10 会先移除 14 个 HHR 买入（2 胜 12 负，多为亏损票），其中可能与 P-11 所节省的慢跌亏损回合重叠，两者 HHR 增量不可简单相加——建议落定顺序为先合入 combo，再基于新基线复核 P-11（或同包联合观察），避免把未验证叠加当默认。6) autoDecision：combo 层面全部门槛通过（ΔROI 6.40≥1、treatment ROI 30.67≥15、5/5 窗、recent 2/2、maxRecentDrop 0、top5/big/grad 0、integrity 0、volDrop 15.57≤50）；HHR 类型自身 ROI 30.16%≥15。7) 结论：机制清晰、实现正确、单变量、近期与全窗一致改善且无右尾误伤，approve_land；落地后观察 HHR 信号量/被拦票后续与 anchor15sMaxBuyBnb 阈值稳定性，并与 P-11 做联合/顺序复核。

- notes：["静态 DROP 17 vs 引擎 HHR n -14 的 3 回合差异（w3 2 / w4 1）建议后续在 182 用信号级 metadata 核对：是否同票被其它买腿/后续帧买回归类 HHR，或触发预算/门行交互；不影响方向但应留档。","若 P-11 也批准落定：必须先合入 combo 或至少以新基线（PT285 + P-10 激活）复跑 P-11 组合臂，因为 P-11 的 +0.1427B 是在含被 P-10 移除的 14 笔 HHR 上测得，二者重叠未量化。","三臂 combo 合并落定须带 base-arms 793a4542（三臂实现）+ 7c03fc60（激活/PT285）。"]

#### P-20261220-8 — post_ab approve_land

- reasoning：1) 完整性与单变量：combo 7c03fc60 相对 base-arms 793a4542 只在目标类型 policy 追加显式激活臂（另含 P-7/P-10 各自类型，互斥 pointType），无夹带；armMmLateWeakReboundPit 实现为有限数 has && v <= 14.58 与提案逐字一致；ctl 与旧基线逐位一致。combo 五窗 perWindowIntegrity 全 0（error/build/gate/unmatched/reconcile/official diff 全 0、bannerOk、statsWritten），funnel unmatchedBuyTrades=0、unmatchedRounds=0、reconcile 全 0，无 discarded；版本 PT285/FP143/SPT6/v175 符合预期。2) 近期窗口优先：combo overall recent 156→125、39.74%→47.20%、ROI 12.26%→18.65%（+6.39pt）、2/2 窗改善、maxWindowRoiDropPt 0；目标类型 recent 7→2 回合、胜率 14.29%→50%、ROI -5.00%→+40.94%（+45.94pt）、净额 -0.0701→+0.1638B（+0.2338B）——w0 4→0（4 笔全亏 -0.1880B 全部避开）、w1 3→2 ROI 19.66%→40.94%（-0.0458B 亏损被拦）。近期方向明确正向，无 recent_window_regression。3) 总体目标类型：market_maker_late_pit 26→14（-12、-46.2%），胜率 50%→78.57%（+28.57pt），ROI 38.72%→78.20%（+39.48pt），净额 2.0132→2.1897B（+0.1765B）；被拦 12 回合 = 2 胜 10 负、净 -0.1765B，与静态 DROP 的 12 回合（2 胜 10 负 -0.176463B）逐笔吻合。逐窗：w0 4→0（ROI -23.51→0）、w1 3→2（19.66→40.94）、w2 11→7（46.11→76.53，+0.0571B，去 1 胜 3 负）、w3 6→3（81.80→144.52，净额 -0.1145B，去 1 胜 2 负，但 ROI 升）、w4 2→2 不变（均胜 21.83%）；5/5 窗 ROI 改善。top5Miss=0、bigWinnerMiss=0、graduationMissProxy=true。4) 机制：late_pit 是后段做市回踩坑形态，买点依赖『坑位右侧有人承接』；若买前 5 秒仍贴在坑底/刚创新低（rebound<=14.58%）而无任何抬离动作，说明做市托盘松动或正被砸穿，买后易被做市形态破位/下跌止损/买盘枯竭打穿。引擎结果与机制一致：被拦的 10 个亏损回合被消除，留下 78.57% 胜/78.2% ROI 的右侧确认子集。无前视（纯价格段 _relPriceTrend，fire 帧可算），非观察键，实盘同口径。5) 风险/反证：① 目标类型样本薄——treatment 仅 14 回合、recent 仅 2 回合（1 胜 1 负），且 w0 0 笔；薄样本结论不稳，已披露为 thin_sample/recent_thin_sample，按 2026-12-20 裁定不作自动否决但须上线持续观察。② 缩量 46.2%（目标类型）较大，虽然总组合 volDrop 15.57% 仍低于 autoDecision 50% 上限，但需观察 late_pit 是否被过度修剪/后续窗口机会。③ 静态 T1/T2+ 拆分显示 T1 正收益（+10.83%）被误伤：引擎确实去掉 2 个赢家（w2、w3 各 1 个，均非 top5/big）；w3 净额 -0.1145B 反证存在，但 ROI 仍显著改善（+62.72pt），组合总体净额 +0.1765B。④ 阈值 14.58 来自 in-sample 扫描（permP=0.0033 未做全族 max-stat 校准），存在过拟合/阈值敏感性风险；未来若反弹确认线失效应按新数据单臂再验，不自行改线。⑤ 组合归因：combo 三目标类型均有正向贡献，非目标类型中 3 笔差异已定位为 P-7 拦截后同票跨类型再成交（-0.2125B），不来自 P-8；但 perPointType 未对 P-8 另做独立单臂隔离，归因依赖组合中互斥 pointType+无溢出至 late_pit（late_pit treatment n 严格减少 12、与静态 DROP 一致，支持 P-8 独立生效）。6) autoDecision：combo 级别 ΔROI 6.40≥1、treatment ROI 30.67≥15、improvedWindows 5≥4、maxWindowRoiDropPt 0、recent 2/2、maxRecentDrop 0、top5/big/graduation 0、integrity 0、volDrop 15.57≤50 全过。7) 结论：机制可解释、实现正确、近期与全窗方向一致且无右尾误伤，按审查哲学批准 approve_land；建议上线后重点观察 late_pit 交易数（n=14、w0=0）与反弹阈值敏感性，下一轮把样本回升后再复核一次。

- notes：["薄样本/缩量观察项：late_pit treatment n=14、recent n=2、w0 0 笔——上线后需在虚拟/实盘信号中观察 late_pit 信号与成交是否过稀（是否出现全窗零成交或漏掉反弹确认票），下一轮五窗若仍有 ≥ 10 笔再复核稳定性；若持续过稀，另案评估是否放回部分子带（须新 A/B）。","三臂 combo 合并落定须带 base-arms 793a4542（臂实现）+ 7c03fc60（激活/PT285）；本臂不涉及主包变更。","P-8 静态 T1 正收益/2 个赢家损失已由引擎真实结算为 w3 净额 -0.1145B，但整体 ROI 与组合净额仍正向；报告须如实披露该反证。"]

#### P-20261220-11 — post_ab approve_land

- reasoning：1) 完整性与单变量：5aae38a7 相对 base-arms 793a4542 的 diff 仅 scripts/deploy-trading-strategy.cjs（新增 HHR_HARD_STOP_12_SELL_LEG、push 到 sellLegs 末位、ENTRY_DESC 追加说明）与 8 个单测文件（含新增 _test_hhr_hard_stop_12_leg 4/4，断言 23 腿/末位/sell_22_0/validatePack 通过/normalizeSellLegDebounce=bypass/条件真值表仅 HHR ∧ profitPercent<=-12、null fail-closed、其它类型不触发；既有 22 腿位置与回压断言更新）；PT284/FP143/SPT6 与主包 v175 不变；A/B 使用独立包 trading-hhrstop12-ab v1（id 862410fd）与共享对照 ctl（trading-standard-v1 v175，五窗与基线逐位一致），唯一变量=新增 1 条 HHR -12% 全清卖腿。p11 自身 5 窗（40df88c2/a5fb2163/2f9a2650/c498327c/4452ecda）perWindowIntegrity 全 0（ERROR/WRITE_FAIL/GATE_EXC/buySignalUnmatched/unmatchedRounds/reconcileMismatchTokens/officialErrors/maxOfficialDiff 全 0、bannerOk、statsWritten）；funnel unmatchedBuyTrades=0/unmatchedRounds=0/reconcile 全 0；w2 旧行 8efa7fa5（WRITE_FAIL=1）按红线保留未删、不入 summary/ab，由同窗干净克隆 2f9a2650（w2b）替代（0/0/0）。非目标 6 类型（organic/early_confirm/late_pit/regular/high_momentum_cool_turnover/rhythm_pit）五窗逐位一致，隔离完美。2) 近期窗口优先：recent(w0+w1) 156 回合不变、胜率 39.74% 不变、ROI 12.26%→12.79%（+0.53pt）、净额 3.8256→3.9904B（+0.1648B），improvedWindows 2/2、maxRecentWindowRoiDropPt 0；目标 HHR recent n=28 不变、胜率 50% 不变、ROI 4.74%→7.68%（+2.94pt）、净额 0.2652→0.4300B（+0.1648B，总增量 +0.1427B 基本全来自近期+中段）。近期方向正向，无 recent_window_regression。3) 总体与分窗：469 回合不变，胜率 43.50%→42.86%（-0.64pt），ROI 24.27%→24.42%（+0.15pt），净额 22.7632→22.9059B（+0.1427B），缩量 0%；逐窗 w0 +0.59pt（4.15→4.74，pnl +0.0935B）、w1 +0.47pt（20.80→21.27，+0.0713B）、w2 +0.83pt（29.40→30.23，+0.2023B）、w3 +0.22pt（19.75→19.97，+0.0475B，胜率 -0.93pt）、w4 -1.60pt（44.69→43.09，-0.2719B，胜率 -2.35pt）；improvedWindows 4/5，maxWindowRoiDropPt 1.60。目标 HHR：n 102 不变，胜率 52.94%→50.00%（-2.94pt，3 个最终赢家被提前截断转亏），ROI 24.72%→25.42%（+0.70pt），净额 +0.1427B；逐窗 HHR ROI +3.60/+2.37/+5.05/+1.13/-4.12pt（w0/w1/w2/w3 正、w4 负）。top5Miss=0、bigWinnerMiss=0、graduationMissProxy=true（被误伤的 3 个赢家均非 top5/大赢家）。4) 引擎与静态度量对齐：静态近期 10 触发 10 saved 0 hurt（+0.2034B/+3.63pt），引擎 HHR 近期 +0.1648B/+2.94pt；静态全窗 +0.2012B/+0.99pt，引擎 +0.1427B/+0.70pt；静态 w4 -0.2456B，引擎 HHR w4 -0.2719B——引擎真实行为与『逐轮首次触达 tick 价』静态阶梯接近（未出现 profitLockExit 数组序或卖出门层大幅吞掉止损的现象，腿确实在生效），且损失集中在 w4 同一反例票（暴力雪球 +135.9% ROI、ISO13133 +16.5%，均先跌 ≤-12% 后大涨）。机制（HHR 慢跌亏损票首次跌破 -10% 后仍拖 ~80s 才离场；-12% 首次触达全清截断慢跌左尾）成立。5) autoDecision 门槛：overall ΔROI +0.15pt < minDeltaRoiPt=1 —— 不满足自动落定幅度门槛；其余门槛通过（treatment ROI 24.42≥15、improvedWindows 4≥4、maxWindowRoiDropPt 1.60≤3、recent 2/2、maxRecentDrop 0、top5/big/graduation 0、integrity 0、volumeDrop 0≤50）。因此按 auto 模式不能自动 land，须走 interactive/Boss 裁定。6) 风险与反证：① 幅度很小（+0.15pt/+0.1427B）、类型 ROI 仅 +0.70pt、样本薄（静态全窗 38 触发/近期 10 触发；评估集 HHR recent 28）；② 单窗反证真实：w4 HHR -4.12pt/-0.2719B，w4 是反弹/长尾行情窗，硬止损会砍掉先深蹲再大涨的赢家；w3 也损失 1 个赢家（胜率 -4.76pt）但净额仍微正；③ 胜率下降（overall -0.64pt、HHR -2.94pt），属于『以胜率换左尾/均亏改善』的取舍（avgLossRoiPct 改善）而非纯增益，取舍类问题按方法论 §6.2 须用户裁定；④ 实现细节：追加末位使同 priority 0 的 stallStop(idx0)/profitLockExit(idx17)/premiseFailExit(idx18)/dipBounceExit(idx19)/mmStrongShapeLostExit(idx20) 等数组序在前，若同帧同时命中可能先被其截获；实际引擎结果与静态接近说明慢跌场景多数未被截获，但仍列观察项。⑤ 卖出门层：HHR marketCap≤25，可能落 high_cap(≥13.4 有 famous/smart/machine 在场门)/mid_cap(8.1~13.4 有 famous 门)/low/normal；因 HHR 买入条件要求 famous/smart 累计买入，部分 -12% 信号可能被 famous_hold/smart_hold 暂拦或 recovery_hold 命中，引擎实际效能略低于静态（+0.70 vs +0.99pt）与此一致；上线后应观察被门拦的 hhrHardStop12 信号占比。⑥ 组合交互：本 A/B 在未启用 combo（P-10 HHR 买门 +5.44pt/砍 14 笔 HHR，其中 2 胜 12 负）的基线上测得；若 combo 先落定，HHR 剩余 88 笔上 P-11 的增量会与其被砍的 12 个亏损回合重叠，+0.2654B（P-10）与 +0.1427B（P-11）不可简单相加；若两者同落需联合/顺序复验，或用新基线复跑 P-11 组合臂。⑦ 实盘 profitPercent 以 fire 价锚计算，滑点/税使实际成交成本略有差异；上线前向观察。7) 为何 approve_land 而非 reject/revise：实现与提案逐字一致、无口径错误、非前视/观察键、近期 2/2 与 4/5 窗正向、无 top5/大赢家/毕业误伤、缩量 0、机制可解释；按 2026-12-20 审查哲学（不以样本薄/幅度小自动否决可解释改进），且 revise 只用于可修口径/实现错误，本提案无此类错误；结论是满足 skeptic 落定门槛但未达 autoDecision 幅度线，交 Boss 做取舍裁定（若 Boss 不接受 w4 反例可暂缓/留 backlog，不应标为『逻辑否决』）。

- notes：["未达 autoDecision：ΔROI +0.15pt < minDeltaRoiPt=1，属交互模式/需 Boss 裁定的取舍项（截断慢跌亏损 vs 放过 w4 类反弹赢家）；主会话不得按 auto-land 直接部署。","与 combo 的交互：建议先落定 combo（PT285 + P-10 HHR 买门）并重跑/复核 P-11 组合臂，再决定主包是否并入 hhrHardStop12；若同时落定须在报告中明确声明组合增量未联合验证、不可将 P-10 +0.2654B 与 P-11 +0.1427B 直接相加。","上线观察项：① w4 类反弹/长尾窗的 winner 误止损（暴力雪球/ISO13133 型先深跌后大涨）；② 被 sell-gate（尤其 high_cap famous_hold/smart_hold/recovery_hold）拦截的 hhrHardStop12 信号占比；③ profitLockExit 数组序在前对极急跌的截获率；④ 实盘 profitPercent 以 fire 价锚 vs 实际成交均价的偏移。","落定实现路径：主包需经 scripts/deploy-trading-strategy.cjs 部署 v175→v176（hhrHardStop12 加入 sellLegs 末位 sell_22_0，既有位置 id 不漂移），同步 _test_sell_debounce_leg_config 等卖腿清单单测与文档台账。"]

#### G-P-20261220-4 — post_ab reject

- reasoning：1) 完整性与单变量：be64c458 相对 base-arms 793a4542 的 src diff 仅 factor-pre-buy-check.js 阈值常量 8→5 + 版本注释 FP143→FP144 + 类别注释，及 experiment_signals.js 注释镜像；其它 56 文件均为测试版本断言/新单测 _test_gp4_peak_dry_threshold（3/3）；PT284/SPT6/主包 v175 不变；ctl 与旧基线逐位一致；gp4 五窗（d0ffe3a4/0afa1548/2a391551/748968e8/b9f107a2）完整性全 0（ERROR/WRITE_FAIL/GATE_EXC/buySignalUnmatched/unmatchedRounds/reconcileMismatchTokens/officialErrors/maxOfficialDiff 全 0、bannerOk、statsWritten），funnel unmatched 0/reconcile 0；旧 w1 行 50d9d7e9（WRITE_FAIL=1）按红线保留未删、不入 summary/ab，由同窗干净克隆 0afa1548（w1b）替代 0/0/0；非目标 6 类型五窗逐位一致（nonTargetIsolation rows 全 identical=true）。2) 近期窗口优先：recent(w0+w1) 156→163 回合（+7）、胜率 39.74%→39.26%（-0.48pt）、ROI 12.26%→11.80%（deltaRoiPt -0.46pt）、improvedWindows 1/2（w0 +0.15pt、w1 -0.83pt），maxWindowRoiDropPt 1.61；recent 明确退化，直接触发 recent_window_regression。目标 HHR recent n 28→35（+7，cost +1.4B）、ROI 4.74%→4.09%（-0.65pt）、胜率 50%→45.71%（-4.29pt），仅净额 +0.0208B（新增 7 笔净额微正但摊薄 ROI）。3) overall/逐窗：overall 469→489（+20，volDrop -4.26% 增投 4.0B 成本），胜率 43.50%→43.56%（+0.06pt），ROI 24.27%→23.27%（ΔROI -1.00pt），净额 22.7632→22.7619B（-0.0013B）；逐窗仅 w0 +0.15pt，w1 -0.83、w2 -1.23、w3 -0.71、w4 -1.61pt（improvedWindows 1/5，maxWindowRoiDropPt 1.61）；不满足 autoDecision（ΔROI -1.00<1、improvedWindows 1<4、recent 1<2），且方向为负。4) 目标类型：HHR 102→122（+20 笔），胜率 52.94%→51.64%（-1.30pt），ROI 24.72%→20.66%（-4.06pt），净额 5.0421→5.0408B（-0.0013B），成本 20.4→24.4B（+4.0B）；新增 20 笔合计净额约 -0.0013B、对应成本 4.0B 的 ROI ≈ -0.03%，几乎无 alpha 且严重摊薄原类型 ROI。HHR 逐窗 ROI：w0 +2.00pt（-0.56→1.44）、w1 -2.44、w2 -2.33、w3 -3.83、w4 -4.24（1/5 窗正）；净额仅 w0/w2/w3 微增、w1/w4 减（w1 -0.0456B、w4 -0.1003B，w4 最差）。5) 机制与静态预期反证：提案假设 postPeakLiqPct 5~8% 仍有成交承接、不等于 0~5% 枯竭，静态 hyp300 显示放行 (5,8] 带 26 sole 信号/21 票 ROI +26.61%/+1.3835B；但引擎真实卖腿结算表明这 20 笔新增入场整体净额近零（-0.0013B）且 ROI 被稀释（HHR -4.06pt、整体 -1.00pt），静态 hyp300 乐观被引擎推翻（与金狗台账经验『放行金狗静态 hyp300 ≠ 引擎真实卖腿收益』一致；且静态本已披露 w2 主导 93%、w1/w4 负、recent 合计≈0）。同臂前案 GD-P-1（8→4）已 A/B 否决，本提案 8→5 虽切点更窄但仍站在同一『放宽 high_hold_peak_dry』方向，本次引擎结果再次在方向与近期上失败，无新机制证据支持重提。6) 为什么不是 revise 而是 reject：实现与提案逐字一致（单变量、阈值正确、单测通过、完整性全 0、无非目标污染、无 top5/bigWinner/毕业代理误伤），不存在可修的实现/口径错误；失败在机制/数据方向本身（recent 与 overall 双负、目标类型 ROI -4.06pt、新增交易无收益、1/5 窗改善），故 reject。建议 backlog 标记『G-P-20261220-4 否决落定：high_hold_peak_dry 8→5 不落；GD-P-1(8→4) 与本次 8→5 均否决，除非未来有新机制证据（如新的盘后流动性锚口径）否则不再重提放宽/改线』。

- notes：["否决关闭：请在 docs/strategy-loop-backlog.md 将 G-P-20261220-4 标为『不落-已否决（五窗负向）』，并与 GD-P-1(8→4) 合并记录『high_hold_peak_dry 阈值放宽 8→4/8→5 均已引擎 A/B 否决，无新机制证据不再重提』。","本臂不落定：G-P-4 分支 be64c458（FP144）不得合入 main；HHR 保持 high_hold_peak_dry 原 8% 阈值。"]

## 6. 决策与落定建议（interactive，实盘/合并由 main/Boss 执行）

| 提案 | 数据支持 | 建议 | 依据/细节 |
|---|---|---|---|
| P-20261220-7 / P-20261220-10 / P-20261220-8 | 是 | **建议落定（合并 combo-cross-type 7c03fc60，必须带 base-arms 793a4542；PT285/FP143/v175）** | 五窗 A/B 5/5 窗 +6.40pt / recent +6.39pt 2/2 / top5-big-毕业误伤 0 / 完整性全 0；三目标类型均正（early +13.90pt、late +39.48pt、HHR +5.44pt）；3 笔跨类型溢出 −0.2125B 已披露并计入 early 机会成本；post_ab 三提案 approve_land |
| P-20261220-11 | 是（小增量，须 Boss 取舍） | **建议落定（须 Boss 裁定；不可自动落定）** | 独立 A/B overall ROI +0.15pt/+0.1427B、4/5 窗、recent +0.53pt 2/2、缩量 0、top5/big/毕业代理 0 误伤；但 ΔROI +0.15pt < autoDecision minDeltaRoiPt=1、w4 −1.60pt（HHR −4.12pt）反证、HHR 胜率 −2.94pt、与 P-10 组合增量未联合验证；post_ab approve_land 但 flags 列 requires_user_tradeoff_decision。若落定：分支 5aae38a7 + 部署主包 v176（deploy-trading-strategy.cjs --commit，先 dry-run）+ 重启实盘；否则先落 combo 后新基线复核 |
| G-P-20261220-4 | 否 | **不落-已否决（已转 land_rejected）** | overall −1.00pt、recent −0.46pt、1/5 窗、HHR 类型 −4.06pt；post_ab reject；分支 be64c458 留档不合并不部署；不再重提 8→4/8→5 |
| P-20261220-9 / P-20261220-12 / P-20261220-13 | 未验证 | 观察（backlog，下一轮 A/B 候选） | skeptic pre_ab approve_for_ab；本轮留 backlog 避免同类型叠加/共线（详见 §4.2 与 backlog） |

### 6.1 落定与实盘切换清单（供 main 执行；Lead 未操作实盘/未改 main）

**A. 代码合并（推荐先落 combo 三提案）**
- 合并对象：分支 `loop/loop-20261220-1355Z/combo-cross-type`（含两提交：`793a4542` base-arms 三臂实现 FP143 + `7c03fc60` 三臂 policy 激活 PT285）。**不可只 cherry-pick 7c03fc60**（会缺臂实现）。合并后运行相关单测（`_test_loop1355_base_arms`、`_test_factor_prebuy_check`、`_test_high_hold_gate_arms`、`_test_mm_late_type`、`_test_gate_layer`、`_test_factor_gate_categories`、`_test_fp_arm_add_mix`、`_test_t432_pointtype_gates`、`_test_sell_debounce_leg_config`、`_test_strategy_pack` 等 76 项相关单测全绿）。
- 版本预期：**PT285 / FP143 / SPT6 / 主包 trading-standard-v1 v175（无需部署策略包）**；主包 v175 未变（combo 仅代码臂）。
- 策略包部署：combo **无** ——不运行 deploy-trading-strategy.cjs --commit。
- 台账/文档（落定时由 main/落定提交执行）：`docs/交易策略改进与Case台账.md` 追加 T 编号（建议 T433，以操作时最大号为准）；`docs/当前最优买卖策略.md` 同步 combo 三臂；`docs/strategy-loop-backlog.md` 本轮已追加。
- P-11 若获批准：合并 `loop/loop-20261220-1355Z/P-20261220-11`（`5aae38a7`）；该分支与 combo 同基于 base-arms，合并需同时保留 point-type-router PT285 与 deploy 变更并更新版本钉（PT/FP/腿数 22→23）全绿；在 182 主树确认 HEAD 含提交且树内版本断言通过；**先 dry-run** `node scripts/deploy-trading-strategy.cjs` 核对 23 卖腿/末位 hhrHardStop12，再 `--commit` 部署同名主包 v175→**v176**（主包行 id 仍 479f3109，新进程启动时取最新 v176）。
- **P-11 与 combo 同时落定注意**：两者组合增量未联合 A/B（P-10 先移除 14 笔 HHR，P-11 在该批外测得），须向 Boss 披露；可先落 combo，再用新基线复核 P-11。

**B. 实盘切换清单（沿用现 25f48868，实盘操作仅 main 在 Boss 批准后执行）**
- 当前实盘：`25f48868-4d97-4275-8b93-d81ce7c4c352` running（PID 3869811 @182，PT284/FP142，pack v175，platform=both，6 类激活：normal/high_hold_retail/mm_early_confirm/market_maker_late_pit/market_maker_rhythm_pit/market_maker_regular_pit；perCardBNB=0.001×cards4；gmgnPreBuy off；factorParams.netBuyWinTrades=12；wallet executor `98ed90fd-2f61-45ab-a4dd-a3793d3d694f` / `0xc3c9a4f7fe43115d282d086610e9f21f2ed2cf20`）。
- 切换前持仓核对 checklist：1) 读取旧实盘 DB 持仓 / `token_monitoring_pool` 与链上 `balanceOf` 逐票核对（含 flap/fourmeme 与毕业外盘）；2) 记录未平仓位与挂单；3) 优雅停止旧进程并确认 DB 置 stopped、锁文件 `/tmp/richer-js-exp-*.lock` 释放，绝不自动 kill 未确认进程；4) 确认 182 主树已 fast-forward 到含落定提交的 main、已跟踪文件干净、版本打印断言 PT285/FP143/SPT6/v175（若联落 P-11 则 v176/23 腿）；5) 启动新实盘（同一时间只允许 1 个 live）。
- 新实盘参数建议（**沿用 25f48868 6 类激活/0.001x4/同钱包/同平台**）：见 `next-strategy.md §3A` 的 clone 命令（或直接在原实验行重启 `node main.js start-experiment -e 25f48868-4d97-4275-8b93-d81ce7c4c352 --force`，其 config 已含 6 类/0.001/gmgn off/同钱包；推荐 clone 新行留旧行对照，由 main 决定）；启动后核对日志「📦 策略包解析」横幅 PT285/FP143/SPT6/trading-standard-v1 v175（或 v176×23 腿）、6 类激活、0 ERROR、买卖链路就绪；6) 若采纳 next-strategy 的 cardQuota（late_pit/rhythm 0.5）用 `--point-type-quota`（next-strategy §3B），否则保持现盘全 1；7) 不删除旧实验/旧进程日志，旧 live 行保留 stopped；8) 是否启用 `mm_early_organic_momentum` / `high_momentum_cool_turnover`（现盘 false）由 Boss 决定。
- 实盘上线观察项：combo 三臂上线后观察 w0 早买确认（类型 ROI 仍 −3.63%）、late_pit 极薄样本（recent n=2）/缩量 46%、HHR anchor_whale 邻域阈值；P-11 若上线观察 w4 类反弹窗误止损与 profitLockExit 数组序/卖出门层拦截；上线后补 6 子条件命中分布/消融归因。

## 7. 迭代目标达成度与瓶颈

- 基线：w0 80 回合 / 35.00% / **ROI 4.15%**（距 10% 目标 −5.85pt，距 20% 理想 −15.85pt）；recent(w0+w1) 12.26%；overall 24.27%。
- 本轮 combo 落定后（若合并）：**w0 60 回合 / 43.33% / ROI 10.86%（+6.71pt，首次越过 10% 目标；距 20% 理想 −9.14pt）**；w1 25.84%；recent 18.65%（+6.39pt）；overall 30.67%（+6.40pt）；成本 93.8→79.2（缩量 15.57%）。
- 分类型健康：combo 后目标三类型 ROI 30.68%/78.20%/30.16%、recent 均正（early +2.62% 仍薄、late n=2 极薄、HHR +7.40%）；mm_early_confirm w0 类型仍 −3.63% 是下一阶段首要观察。
- 瓶颈判定：**未达瓶颈/未结束**——w0 已过 10% 但未达 20% 理想，且 P-9/P-12/P-13/SELL-1/SELL-3/G-P-3/G-P-5 等 backlog 候选仍待下一轮 A/B；本轮无无依据收尾。
- 已排除/否决方向：G-P-20261220-4（peak_dry 8→5）五窗 A/B 负向已否决；GD-P-1 8→4 前案否决；金狗 6 新形态不立项；high_hold_peak_dry 不再重提 8→4/8→5。

## 8. 下一阶段交易策略摘要（全文 next-strategy.md）

- 落定 combo 后逐 pointType 卡牌额度：`high_hold_retail` 1、`mm_early_confirm` 1、`market_maker_regular_pit` 1、`high_momentum_cool_turnover` 1（若启用）、`mm_early_organic_momentum` 1（若启用）、`market_maker_late_pit` **0.5（保守半额：treatment n=14/recent n=2/缩量 46%）**、`market_maker_rhythm_pit` **0.5（保守半额：w0 2 回合 −19.52% 且样本薄）**；其余注册表类型不激活。
- 线性投影（按 combo 逐类型结果）：quota 全 1 → w0 10.86% / recent 18.65% / overall 30.67%；叠加建议半额 → **w0 11.38% / recent 18.66% / overall 29.78%（成本 79.2→77.1）**。
- 现 25f48868 6 类实盘口径与参数沿用：normal/high_hold_retail/mm_early_confirm/market_maker_late_pit/market_maker_rhythm_pit/market_maker_regular_pit；perCardBNB 0.001×4；both；gmgnPreBuy off；同钱包。clone 参数见 next-strategy.md §3。

## 9. 失败、异常与中止记录

- 模板实验 `d1c64cab-3139-465f-9b65-6a97204369ee` 已不在库：所有 A/B 克隆源统一用基线 w0 `b79cff33-fd14-493b-8830-4cfac5e6bb58`（同配置，tmp-mm-set-window 回读 SET_WINDOW_OK）；ctl 与旧基线逐位一致验证成功。
- 瞬断写失败 2 例（日志 `因子卖出过滤拦截行落库失败（已吞）| AGI 保存信号失败: TypeError: fetch failed`，重试耗尽）：gp4 旧 w1 `50d9d7e9...`、p11 旧 w2 `8efa7fa5...`。按红线保留旧实验行不删（标记 discarded，不入 summary/ab）；各以全新克隆同窗口/同 commit/同包重跑（`0afa1548...`、`2f9a2650...`），RC=0/E/W/G=0。
- 无其它中止；未删任何有数据实验；未改 main/未合并/未部署主包/未操作实盘。

## 10. 产物清单

- 计划：`ab/plan.json`、`ab/plan.md`；A/B：`ab/{ctl,gp4,combo,p11}-summary.json`、`ab/combo-cross-type.json`、`ab/{P-20261220-7,P-20261220-8,P-20261220-10,P-20261220-11,G-P-20261220-4}.json`；
- 提案状态：`proposals/*.json`（P-7/P-10/P-8/P-11 = ab_done + post_ab approve_land 待 Boss 落定；G-P-4 = land_rejected；P-9/P-12/P-13 = skeptic_passed/backlog）；
- post_ab 裁决：`skeptic/*-post.json`、`skeptic/post-ab-summary.md`；
- 报告/台账：`report.md`、`improvement-points.json/.md`、`next-strategy.md`、`lead/status.json`、`lead/brief.md`、`team/loop.json`；
- 分析 findings：`findings/*`（pointtype×3、sell、golden-dog、market-regime）、`golden-block-w0/w1.json`、`golden-shapes-w0/w1.json`、`audit/`；
- 提案分支（已推送 origin，待 Boss/main 批准后合并）：`loop/loop-20261220-1355Z/base-arms` 793a4542、`combo-cross-type` 7c03fc60、`G-P-20261220-4` be64c458（不落）、`P-20261220-11` 5aae38a7；182 独立 A/B 包 `trading-hhrstop12-ab` v1 id=862410fd-56f1-452f-99b4-a947d720c8f6（主包 v175 未动）。

## 6D. Main 落定与实盘切换（2026-12-21，Boss 授权「有意义的改进上线到实盘实验」）

- **落定**：main `234c3a0a`（base-arms FP143/PT284）+ `ab8eb5ec`（combo P-7/P-8/P-10 激活 PT285/FP143）；主包 trading-standard-v1 保持 v175 零部署；P-7/P-8/P-10 → landed；P-11 留 ab_done + hold_for_user（+0.15pt<1pt、w4 −1.60pt、与 P-10 交互未验证）；G-P-4 land_rejected；P-9/P-12/P-13/SELL-1/3/G-P-3/5 留 backlog。文档提交 `d6dce11a`。
- **实盘切换**：旧 `25f48868-4d97-4275-8b93-d81ce7c4c352` 4 笔成交完整平仓（IFYOU/NISEMONO 各 1 买 1 卖，链上仅尘）→ SIGTERM 优雅停止（2s，DB stopped，锁删）→ 182 主树 ff-only 到 `d6dce11a`（FP143/PT285/SPT6）→ clone 新实盘 `b549193f-85fc-4b69-94aa-9d57c3b437a0`（同钱包 `0xc3c9a4f7...2cf20` / 6类激活 / perCardBNB 0.001×4 / GMGN 买前 off / 主包 v175）→ `--force` 启动（PID 4044100，running，锁在位；启动日志 pointType:PT285、策略包 trading-standard-v1 v175、cheat=on(CF1) AF1=on(AF3) FP=on(FP143) BP=on(BPF3)、持仓恢复 0、ERROR=0）。
