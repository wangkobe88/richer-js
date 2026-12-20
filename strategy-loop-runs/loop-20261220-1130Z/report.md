# Strategy Loop 迭代报告 — loop-20261220-1130Z

> 模式：**propose**（只分析+提案+修改方案，未实现、未部署、未重启实盘）。本报告按 2026-12-20 用户修改要求：②提案逐项解释因子含义与「改法」含义、skeptic 裁决给完整理由；②每个 pointType 给因子过滤策略备选表；③宏观归因多用表格。

## 0. 元信息

| 项目 | 值 |
|---|---|
| runId / 模式 / 入口 | `loop-20261220-1130Z` / propose / both |
| anchor / 五窗 | `2026-12-20T01:30:00Z`；w0 12-18→12-20，w1 12-16→12-18，w2 12-14→12-16，w3 12-12→12-14，w4 12-10→12-12（每个 48h UTC，固定五窗） |
| 代码提交 / 工作树 | `dd5c0f2f` / 182 `/home/ubuntu/richer-js-loop-1130`（PT282 / FP141 / SPT6 / 主包 trading-standard-v1 v175） |
| 基线实验 | w0 `a388c325-65c5-4768-9681-169f922089a7` / w1 `fdf6fa82-4bea-4faf-9bb4-c4ccea6e7b58` / w2 `f6ad75fd-14d5-4886-ae20-e8025c27b3e0` / w3 `59e4b2fa-f240-4dde-8664-1ffcdb7ad999` / w4 `c691b8bf-e58c-4111-8a8a-f5e9f4eff6bd` |
| 完整性/对账 | 五窗全部：errorCount / writeFailCount / gateExceptionCount / buySignalUnmatched 全 0；reconcile mismatchTokens / officialErrors / maxOfficialDiff / unmatchedRounds 全 0 |
| 有效激活类型 | normal、high_hold_retail、mm_early_confirm、market_maker_late_pit、market_maker_rhythm_pit、market_maker_regular_pit、mm_early_organic_momentum、high_momentum_cool_turnover（8 类） |
| 本轮口径更新 | skeptic 按 2026-12-20 用户新哲学重审：只挡完全无法解释的数据趋势/前视/口径错误；薄样本、未做置换、缩量只作风险披露不自动否决；可解释弱腿门控默认放 A/B，误伤再撤。 |

## 1. 五窗基线（ROI/胜率优先，BNB 括注）

| 窗口 | 起止（UTC） | 回合 | 胜率 | ROI | 净额 BNB（成本） | 均胜 ROI | big100 | big200 | top3 占净额 | 成交率 | flap/fourmeme | 入场年龄中位 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| **w0** | 12-18 01:30~12-20 01:30 | 98 | 30.61% | **+2.00%** | +0.3919（19.6） | 53.26% | 4 | 2 | 314.1% | 12.11% | 92/6 | 0.16 min |
| **w1** | 12-16 01:30~12-18 01:30 | 101 | 38.61% | **+14.00%** | +2.8287（20.2） | 67.09% | 9 | 2 | 43.4% | 9.71% | 93/8 | 0.2 min |
| **w2** | 12-14 01:30~12-16 01:30 | 155 | 46.45% | **+23.44%** | +7.2675（31） | 75.10% | 19 | 8 | 26.7% | 9.98% | 154/1 | 0.15 min |
| **w3** | 12-12 01:30~12-14 01:30 | 125 | 40.00% | **+16.63%** | +4.1586（25） | 71.85% | 14 | 5 | 44.6% | 10.90% | 124/1 | 0.14 min |
| **w4** | 12-10 01:30~12-12 01:30 | 109 | 41.28% | **+32.99%** | +7.1928（21.8） | 106.03% | 18 | 9 | 31.2% | 10.11% | 104/5 | 0.26 min |
| **五窗合计** | — | **588** | **40.14%** | **+18.57%** | **+21.8395（117.6）** | — | 64 | — | top5 占 17.21% | — | — | — |

漏斗：w0 809 信号→98 成交；w1 1040→101；w2 1553→155；w3 1147→125；w4 1078→109。right-tail 集中度：top5 盈利 +3.7581 BNB，占总体 17.21%，bigWinnerCount=64。

## 2. 宏观归因（详细表格；只归因，0 候选）

### 2.1 五窗市场截面（分钟中位数；剔除暖机与流量离群分钟）

| 窗口 | 新币/小时 | cohort_n | 30m 火箭率 | 青年币 30m 收益中位 | p90 | 30m 死亡率 | 流买 BNB/min | 流卖 BNB/min | 买/卖比 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **w0** | **225** | **110** | 3.5% | 1.23% | 9.74% | 0.849 | 64.04 | 59.14 | 1.098 |
| **w1** | **288** | **140** | 3.3% | 0.21% | 9.70% | 0.848 | 71.42 | 67.17 | 1.076 |
| **w2** | **305** | **155** | 3.8% | 1.65% | 11.93% | 0.852 | 101.17 | 95.16 | 1.070 |
| **w3** | **234** | **117** | 3.4% | 1.65% | 13.13% | 0.839 | 87.05 | 78.62 | 1.179 |
| **w4** | **224** | **114** | 4.1% | 2.40% | 16.69% | 0.841 | 93.89 | 91.33 | 1.048 |

解读：
- w0 新币/小时 225、cohort 110、流买 64.04、流卖 59.14 均为五窗最低；p90 右尾 9.74% 最低，但死亡率 0.849 与各窗 0.839~0.852 几乎一致 → 不是死亡潮，是「低新币 + 低流量 + 薄右尾」。
- 10 天逐日台阶：流买中位 12-10 108.6 → 12-17 74.4 → 12-18 74.6 → 12-19 67.2（12-20 仅 88 分钟 34.7）；新币 12-13~17 的 268~344/h → 12-18/19 的 219~227/h。
- 日内节律强：01:30Z 半日通常为 13:30Z 半日的 1.5~2.5 倍；五窗均为完整 48h 同相位，禁止切半窗比较。
- 局限（CW-2/CW-3）：market_regime_snapshots host 实验 10 天切换 10 次且是 collector 截面，不是全市场普查；流量列大量离群分钟已剔除，全表只用中位数。market* 观察键严禁进入任何策略条件。

### 2.2 w0 分类型盈亏拆解

| 类型 | n | 胜率 | ROI | 净额 BNB | 均胜 ROI | 均亏 ROI |
|---|---:|---:|---:|---:|---:|---:|
| mm_early_organic_momentum | 23 | 43.48% | +27.68% | +1.2731 | 100.26% | -28.16% |
| high_momentum_cool_turnover | 4 | 75.00% | +24.84% | +0.1987 | 45.51% | — |
| mm_early_confirm | 29 | 20.69% | -9.34% | -0.5419 | 30.73% | -19.8% |
| market_maker_late_pit | 4 | 0.00% | -23.51% | -0.1880 | — | -23.51% |
| market_maker_regular_pit | 19 | 26.32% | -3.76% | -0.1430 | 27.41% | -14.9% |
| high_hold_retail | 17 | 35.29% | -3.79% | -0.1289 | 22.87% | -18.34% |
| market_maker_rhythm_pit | 2 | 0.00% | -19.52% | -0.0781 | — | -19.52% |

结论：w0 净额 +0.3919 BNB 几乎全靠 organic（+1.2731）与 cool turnover（+0.1987），其余 5 类合计约 −1.08 BNB；同窗 organic 仍拿 43.48%/27.68%/均胜 100.26%，证明不是市场完全无机会，而是弱类型赢单高度被压缩。w0 top3 净额 1.231 BNB = 全窗 314%，单窗方差极大。

## 3. 分 pointType 全窗基线（recent = w0+w1）

| 类型 | 全窗 n / 胜率 / ROI / 净额 | recent n / 胜率 / ROI / 净额 | 各窗 ROI w0/w1/w2/w3/w4 | 健康 |
|---|---|---|---|---|
| mm_early_organic_momentum | 117 / 45.30% / 23.60% / +5.5227 | 53 / 49.06% / 32.77% / +3.4734 | +27.68% / +36.67% / +14.51% / -3.58% / +33.92% | 健康 |
| high_momentum_cool_turnover | 33 / 51.52% / 30.63% / +2.0219 | 7 / 57.14% / 21.60% / +0.3024 | +24.84% / +17.29% / +22.31% / +26.09% / +59.03% | 健康 |
| mm_early_confirm | 157 / 32.48% / 16.78% / +5.2701 | 51 / 23.53% / -4.96% / -0.5056 | -9.34% / +0.83% / +40.20% / +14.29% / +35.69% | ⚠ weak |
| high_hold_retail | 141 / 46.10% / 15.73% / +4.4364 | 39 / 38.46% / -1.40% / -0.1092 | -3.79% / +0.45% / +7.57% / +19.99% / +35.69% | ⚠ weak |
| market_maker_regular_pit | 107 / 31.78% / 9.85% / +2.1068 | 39 / 25.64% / 1.44% / +0.1119 | -3.76% / +6.37% / +16.08% / +13.51% / +13.60% | ⚠ weak |
| market_maker_late_pit | 26 / 50.00% / 38.72% / +2.0132 | 7 / 14.29% / -5.00% / -0.0701 | -23.51% / +19.66% / +46.11% / +81.80% / +21.83% | ⚠ weak |
| market_maker_rhythm_pit | 7 / 42.86% / 33.46% / +0.4684 | 3 / 33.33% / 2.94% / +0.0177 | -19.52% / +47.87% / +136.70% / -24.01% / — | 样本薄，不列 weak |

## 4. 2E/2F 候选合并与 skeptic 预审（逐提案：因子解释 + 改法解释 + 完整理由）

> 按 2026-12-20 用户新哲学：skeptic 只挡「完全无法解释的数据趋势」、前视/观察键、口径/实现错误；不因数据稀疏/薄样本/未做置换/缩量而自动否决可解释策略。可解释的弱腿门控先进入五窗 A/B，发现误伤再撤。

## 4.0 被提案 pointType 的交易理念与数据情况（用户 2026-12-20 要求）

###> 按用户 2026-12-20 要求：pointType 提案不仅要给因子/阈值，须先陈述该 pointType 的**交易理念**（它交易的是什么市场行为、对手盘是谁、为什么能赚钱）及当前全窗/近期数据。

##### 1. high_hold_retail（P-20261220-1 / P-20261220-2 的目标类型）

###### 交易理念
**「高点站住的散户票：拉升后长时间不跌穿市值底线、非快拉接盘」**。类型判据（现行注册表）要求：票龄 ≥180 秒；近 180 秒最低市值仍 ≥10 BNB（拉升后没有跌穿底板）；近 180 秒相对成交 ≥6 笔；当前市值 ≤25 BNB；剔尘后持币钱包 ≥15；有 famous 或聪明钱历史买入；首块买入占供应 <29%；最近 30 秒成交额 `actTotalBnb30s <= 4.5`（买点当下不热）；最新 tick 是买入；5 秒涨幅 ≥0；无活跃下跌腿（或极短）；上涨腿振幅 ≥7%。

**为什么能赚钱 / 对手盘**：早期拉升后能横住、没有砸穿市值底线的票，说明筹码没有恐慌出逃、有 famous/聪明钱参与；在它「缩量站住」的横盘平台买回踩（不是追急拉），赌的是筹码稳定后的下一波抬升。**亏钱来源**：高位横盘其实是派发/放量换手后的接力枯竭（成交已在高位派发、买盘透支），或卖单笔数已经多于买盘、承接变弱——买在派发平台会先被下跌止损 A 截断。P1/P2 的门控正是针对这两种「高位站住变成高位派发」的误判，而不是改变 HHR 本身的交易理念。

###### 数据情况（PT282/FP141 五窗基线）
- 全窗：141 回合 / 46.10% 胜 / ROI +15.73% / 净 +4.4364 BNB。
- recent（w0+w1）：39 回合 / 38.46% / ROI −1.40% / 净 −0.1092 BNB。
- 逐窗：w0 17/35.29%/−3.79%；w1 22/40.91%/+0.45%；w2 33/48.48%/+7.57%；w3 28/50.00%/+19.99%；w4 41/48.78%/+35.69%。
- 结论：理念成立且旧窗强，近期弱（w0 负、recent 负）→ 需要在不破坏核心理念前提下过滤高位派发型买点；P1/P2 是这一方向的显式激活门臂，均只改 policy、零新键、可随时移除。

##### 2. market_maker_regular_pit（P-20261220-3 / P-20261220-4 / P-20261220-5 的目标类型）

###### 交易理念
**「普通做市币：每块有交易、同块钱包成对买入、台阶式拉盘、中途回调次低价坑」**。类型判据要求：票龄 ≥3 秒；最近 10 秒成交额 `actTotalBnb >= 2.5`；上市后每秒交易数 ≥1.5；有交易的块时间间隔 ≤1 的占比 ≥80%（每块有交易）；同块 ≥2 钱包买入块的 BNB 占比 ≥60%（成对钱包）；首块买入占供应 <25%；开盘捆绑簇占比 ≤40%；相对发行价涨幅 `currentVsLaunchPct` ∈ [80,600]；有交易块数 8~70 且首末块跨度 ≥8。

**为什么能赚钱 / 对手盘**：做市方/庄家在低位收集筹码后用「同块钱包成对买入」的方式一级一级把价格台阶推上去，中间常会有一次回调到次低价的坑；类型识别这种有节奏、有配对钱包、不是一波流（有块数跨度/每块有交易）的台阶盘，在回调坑位买下一级台阶的起点，赚庄家继续拉台阶的波段。**亏钱来源**：台阶已经走到末端/成交过热时追高（P4 过热）、最近 ~9 秒净买不占优/卖压压过买盘（P3 缺接力）、上涨腿出现实空档后买盘没接上（P5 空心台阶）——三者分别对应「追高」「内部人先出」「断档后没接力」三种做市失败方式。门控只过滤这些不合格买点，不改变普通做市币识别理念。

###### 数据情况（PT282/FP141 五窗基线）
- 全窗：107 回合 / 31.78% 胜 / ROI +9.85% / 净 +2.1068 BNB；均胜 ROI 51.60% / 均亏 −15.86%。
- recent（w0+w1）：39 回合 / 25.64% / ROI +1.44% / 净 +0.1119 BNB。
- 逐窗：w0 19/26.32%/−3.76%；w1 20/25.00%/+6.37%；w2 30/43.33%/+16.08%；w3 20/30.00%/+13.51%；w4 18/27.78%/+13.60%。
- 结论：交易理念有效（w1~w4 四窗均正、全窗 ROI 正），但整体 ROI <15%、w0 弱 → 适合用可解释门控逐项过滤失败形态；P3~P5 均在 policy 末位加显式臂，零新键、不改触发判据。

### P-20261220-1 — 高点站住新增显式激活臂 high_hold_sell_tick_heavy（buyCountRatioPct <= 56.71 拒）

- **目标 / 类型 / 状态**：high_hold_retail / gate_arm / `skeptic_passed`；skeptic：**✅ approve_for_ab**（flags: thin_sample, recent_thin_sample, multiple_testing, mechanism_text_corrected, other:threshold_plateau_narrow, other:t1_drop_positive）
- **因子含义**：buyCountRatioPct = 自上线至买点 fire 帧的累计买入 tick 笔数 ÷（买入 tick + 卖出 tick 总笔数）× 100（FA state.buyCount / state.tradeCount，toFixed(2)，无成交 null）。是全生命周期笔数比，不是横盘阶段/近窗比例；<=56.71 表示买单笔数仍占 56.71% 多数，但卖单笔数占比至少 43.29%，属于卖单笔数偏多、承接偏弱的一侧。
- **改法含义**：在 high_hold_retail.policy.factorCheckArmActivate 末尾追加显式激活臂 high_hold_sell_tick_heavy：fire 帧若 buyCountRatioPct <= 56.71（键缺失/null/非有限数 fail-open 不命中）则因子过滤门拒绝该买信号；>56.71 放行。只在统一门层加一条门臂，不改类型判据、不碰主包买腿、零新 FA 键，门行可归因。
- **静态证据**：DROP 28 回合 35.71% / ROI -6.8%（-0.380527 BNB）vs KEEP 113 回合 48.67% / ROI 21.31%；ΔROI +5.58pt；recent DROP 7 回合 14.29% / ROI -15.81%，recent Δ 3.15pt；逐窗负 4/5；top5Drop 0 / bigWinnerDrop 0。
- **skeptic 结论**：机制可解释（全生命周期买笔占比偏低=卖单笔数偏多、高位承接弱），零新键、仅 HHR policy 显式激活、不碰触发腿，top5/bigWinner 误伤 0，近期方向为正（+3.15pt）；recent DROP 仅 7 回合、阈值平台窄、T1 正收益已列风险。按 2026-12-20 新哲学薄样本不自动否决，批准进入单变量五窗 A/B 验证，A/B 以 w0/w1 为主判据并重点看右尾与误伤。
- **逐条理由**：①因子含义与机制：buyCountRatioPct 是全生命周期买笔数占比；<=56.71% 时卖笔数至少 43.29%，对「高点站住」票代表高位卖单笔数偏密集、承接偏弱，机制可以解释；原提案把 56.71% 写成「卖单笔数占优」不准确（买笔数仍过半），已更正，但这是文案口径错误而非机制不成立。②数据：DROP 28 回合 35.71%/-6.80%，KEEP 113 回合 48.67%/+21.31%，ΔROI +5.58pt；近期 DROP 7 回合 14.29%/-15.81% vs KEEP 32 回合 43.75%/+1.75%，Δ +3.15pt；top5Drop=0、bigWinnerDrop=0；缩量 28/141=19.9% 温和。③风险：recent n=7 薄、w0 仅 1 回合、T1 DROP ROI +10.94% 为正（改善主要 T2+）、ΔROI +5.58pt 低于全空间扫描随机最大典型水平、阈值 56.4~56.7 平台窄。按 2026-12-20 用户裁定，这些是 flags/风险与 A/B 观察项，不是自动否决理由；可解释的门控先上 A/B，误伤再撤。④实现形式正确：零新键、仅 HHR policy 末位追加显式激活臂、不碰主包/触发腿、无前视。结论：approve_for_ab（带风险披露）。

### P-20261220-2 — 高点站住新增显式激活臂 high_hold_act90_heavy（actTotalBnb90s >= 6.7491 拒）

- **目标 / 类型 / 状态**：high_hold_retail / gate_arm / `skeptic_passed`；skeptic：**✅ approve_for_ab**（flags: thin_sample, recent_thin_sample, multiple_testing, tail_risk, other:big_winner_drop_1_unquantified, other:window_w3_reverse）
- **因子含义**：actTotalBnb90s = 买点 fire 帧前 90 秒滑窗内买入+卖出总成交额（BNB），由 FA _activityEvents 计算，写点在 _applyWalletAggregation 钱包段（与 act 族同写点，实盘两阶段喂食下存在已知 wallet 段残余滞后）。HHR 类型判据本身要求最近 30 秒 actTotalBnb30s <= 4.5；因此 actTotalBnb90s >= 6.7491 表示成交主要堆积在 30~90 秒前的高位换手，而最近 30 秒已经降温——高位放量换手后买盘接力枯竭。
- **改法含义**：在 high_hold_retail.policy.factorCheckArmActivate 末尾追加显式激活臂 high_hold_act90_heavy：fire 帧若 actTotalBnb90s >= 6.7491 拒，否则放行。零新 FA 键、仅 policy 显式激活、不改类型判据与主包 P27 买腿。
- **静态证据**：DROP 21 回合 14.29% / ROI -13.13%（-0.551658 BNB）vs KEEP 120 回合 51.67% / ROI 20.78%；ΔROI +5.05pt；recent DROP 8 回合 12.5% / ROI -19.13%，recent Δ 4.58pt；逐窗负 4/5；top5Drop 0 / bigWinnerDrop 1。
- **skeptic 结论**：机制可解释（HHR 要求 act30<=4.5，高 act90s 表示放量发生在前段 30~90s、最近 30s 已降温的高位派发/接力枯竭形态）；零新键、实现形式正确、近期 w0/w1 方向均正（recent Δ +4.58pt）、缩量仅 14.9%；bigWinnerDrop=1、w3 反例、近期薄列为 A/B 重点风险。按 2026-12-20 新哲学批准进入单变量五窗 A/B。
- **逐条理由**：①机制：HHR 判据 actTotalBnb30s<=4.5 保证买点当下不热；actTotalBnb90s>=6.75 说明热度集中在 30~90 秒前，属于「高位放量换手后冷却」而非「安静站住」，机制直观可解释，且提案已按真实口径说明 act 族写入时点。②数据：DROP 21 回合 14.29%/-13.13% vs KEEP 120 回合 51.67%/+20.78%，ΔROI +5.05pt；recent DROP 8 回合 12.5%/-19.13% vs KEEP 31 回合 45.16%/+3.18%，recent Δ +4.58pt，w0/w1 均正；top5Drop=0，缩量 21/141=14.9%。③风险：bigWinnerDrop=1 未量化（HHR 净额高度依赖毕业回合）、w3 DROP ROI +42.87%（n=3）反向、recent DROP 仅 8 回合、多重检验/显著性不足。按新哲学，薄样本/未做置换/单窗反例不等于否决；这些列为 A/B 必报项（top5/bigWinner/毕业误伤、w0/w1 与逐窗）。④实现正确：零新键、policy 显式激活、不碰触发腿。结论：approve_for_ab。

### P-20261220-3 — 普通做市币新增显式激活臂 mm_reg_blk_net_buy_weak（blkNetBuyRatioPct <= 50.59 拒）

- **目标 / 类型 / 状态**：market_maker_regular_pit / gate_arm / `skeptic_passed`；skeptic：**✅ approve_for_ab**（flags: thin_sample, recent_thin_sample, multiple_testing, collinearity, volume_drop, other:threshold_near_50, other:live_caliber_corrected）
- **因子含义**：blkNetBuyRatioPct = 最近 20 个块号（BSC ~0.45s/块 ≈9s）内（Σ买入 BNB − Σ卖出 BNB）÷（Σ买入 BNB + Σ卖出 BNB）× 100，∈[-100,100]；0=买卖额均衡，<0=净卖压，>0=净买主导；窗内无成交 → null fail-open。原料 state._blkFlow 写点在 _applyWalletAggregation 钱包段（与 act 族同写点），实盘两阶段喂食下有 wallet 段残余滞后，不是价格段即算。
- **改法含义**：在 market_maker_regular_pit.policy.factorCheckArmActivate 末尾追加显式激活臂 mm_reg_blk_net_buy_weak：fire 帧若 blkNetBuyRatioPct <= 50.59 拒（最近 ~9 秒净买没有明显压过卖盘，处于均衡或弱净卖），>50.59 放行。与现役 mm_heavy_sell_pressure（同键且 <0 ∧ curVs>110）同键但覆盖 0~50.59 弱净买与较低涨幅区间，增量需 A/B 的 sole/primary 验证。零新 FA 键、仅 policy 显式激活、不改主包与触发腿。
- **静态证据**：DROP 48 回合 27.08% / ROI -3.06%（-0.293538 BNB）vs KEEP 59 回合 35.59% / ROI 20.34%；ΔROI +10.49pt；recent DROP 21 回合 19.05% / ROI -4.25%，recent Δ 6.63pt；逐窗负 3/5；top5Drop 0 / bigWinnerDrop 0。
- **skeptic 结论**：机制可解释（最近 ~9 秒净买额未占优=做市台阶缺净买接力），零新键、实现形式正确、top5/bigWinner 误伤 0、近期方向正（+6.63pt）；已更正「价格段即算」口径（实际钱包段，与 act 族同滞后），与 mm_heavy_sell_pressure 共线、缩量 45%/54%、阈值贴近 50 列为 A/B 重点观察项。按 2026-12-20 新哲学批准进入单变量五窗 A/B。
- **逐条理由**：①机制：净买占比 <=50.59% 即最近 9 秒买卖额没有净买主导，对做市台阶拉升意味着缺买盘接力，机制合理。②数据：DROP 48 回合 27.08%/-3.06% vs KEEP 59 回合 35.59%/+20.34%，ΔROI +10.49pt；recent DROP 21 回合 19.05%/-4.25% vs KEEP 18 回合 33.33%/+8.07%，recent Δ +6.63pt；top5/bigWinner=0。③风险：与现役 mm_heavy_sell_pressure 同键（后者只覆盖 <0 且 curVs>110），0~50.59 区间是否独立增量需 A/B sole/primary 验证；缩量 44.9%（近期 53.8%）较大、阈值 50.59 贴 50% 均衡线、T1 DROP 正收益、w1/w2 DROP 为正。按新哲学共线/缩量/薄样本是风险披露，不因数据稀疏否决可解释策略；A/B 若显示只是重复已有臂或召回损失过大再去掉。④实现形式正确；原机制文案「价格段即算」已更正为钱包段写点。结论：approve_for_ab。

### P-20261220-4 — 普通做市币新增显式激活臂 mm_reg_act15s_overheated（actTotalBnb15s >= 3.9669 拒）

- **目标 / 类型 / 状态**：market_maker_regular_pit / gate_arm / `skeptic_passed`；skeptic：**✅ approve_for_ab**（flags: thin_sample, recent_thin_sample, multiple_testing, tail_risk, volume_drop, other:big_winner_drop_1, other:threshold_near_4, other:t1_drop_positive, other:bome_single_ticket_dependence, other:rejected_before_under_old_policy）
- **因子含义**：actTotalBnb15s = 买点 fire 帧前 15 秒滑窗内买入+卖出总成交额（BNB）。它包含最近 10 秒（不是只算 5~15 秒前）；由 FA _activityEvents 计算、写点在 _applyWalletAggregation 钱包段（与 act 族同写点，实盘两阶段有已知 wallet 段残余滞后）。普通做市币类型判据已要求最近 10 秒 actTotalBnb >= 2.5；再叠加 15s 总成交额 >=3.9669 表示买点前 15 秒内成交更密集，是「临近买入点过热」的代理。
- **改法含义**：在 market_maker_regular_pit.policy.factorCheckArmActivate 末尾追加显式激活臂 mm_reg_act15s_overheated：fire 帧若 actTotalBnb15s >= 3.9669 拒（买点附近成交过热/追高段），否则放行。零新 FA 键、仅 policy 显式激活臂、不改主包买腿与类型判据；实际 A/B 会测「加这道过热门槛」是否改善收益及误伤多少。
- **静态证据**：DROP 68 回合 26.47% / ROI -2.22%（-0.301552 BNB）vs KEEP 39 回合 41.03% / ROI 30.88%；ΔROI +21.03pt；recent DROP 29 回合 20.69% / ROI -2.63%，recent Δ 11.78pt；逐窗负 4/5；top5Drop 0 / bigWinnerDrop 1。
- **skeptic 结论**：机制可解释：actTotalBnb15s>=3.9669 是对「临近买入点成交过热/追高」的门控，与 regular 判据 10s 成交额>=2.5 同向加强；零新键、实现正确。此前因重复提交、样本薄、缩量 64%/74%、BOME 单票依赖、误伤 1 个 bigWinner 被拒，按 2026-12-20 新哲学这些改为风险披露/A/B 观察项，批准进入单变量五窗 A/B 验证（若右尾误伤或召回损失不可接受则撤）。
- **逐条理由**：①机制与因子含义：actTotalBnb15s 是 15 秒总成交额（含最近 10 秒），本次按用户理解明确为「临近买入点过热」门槛，不再使用旧提案「放量主要在 5~15 秒前」的错误说法；热度过高追高亏损的对手盘逻辑可理解。②数据：全窗 DROP 68 回合 26.47%/-2.22% vs KEEP 39 回合 41.03%/+30.88%，ΔROI +21.03pt；近期 DROP 29 回合 20.69%/-2.63% vs KEEP 10 回合，recent Δ +11.78pt；top5Drop=0、bigWinnerDrop=1（筷子 +0.238B/ROI 119%）。③风险：缩量 64%（近期 74%）是本轮最大召回代价，阈值 3.9669 贴近 4.0 且距 top 赢家不远，近期 KEEP 仅 10 回合且靠 BOME 单票，T1 DROP 为正（改善主要 T2+），前轮曾 reject。按 2026-12-20 用户新哲学：链上数据稀疏，skeptic 不能因样本薄/缩量/多重检验挡住能解释的策略；对效果较差的腿可以加门控，发现误伤再去掉——否则很多改进无法上线。故批准 A/B，但要求 A/B 必报缩量、top5/bigWinner/毕业误伤、w0/w1 与逐窗，并由 A/B 结果决定去留。④实现正确：零新键、policy 显式激活、不碰触发腿。结论：approve_for_ab。

### P-20261220-5 — 普通做市币新增显式激活臂 mm_reg_post_gap_buy_thin（legPostGapBuyBnb <= 0.594 且空档证据在场 拒）

- **目标 / 类型 / 状态**：market_maker_regular_pit / gate_arm / `skeptic_passed`；skeptic：**✅ approve_for_ab**（证据门已按 requiredChanges 修正为 `legMaxGapSec > 0`；flags: thin_sample, recent_thin_sample, multiple_testing, collinearity, other:big_winner_drop_1, other:windows_w2_w4_positive, other:t1_drop_positive, other:evidence_gate_fixed_legMaxGapSec_gt_0）
- **因子含义**：legPostGapBuyBnb = 当前上涨腿内「最大块间时间空档」之后累计买入额（BNB）；它是断档后买盘接力强弱的代理。注意 FA _legBlockFactors 仅在腿内块数 >=2 时进入计算：若最大空档为 0（相邻块同时间戳、无分界），legMaxGapSec/legGapRatioPct 会写 0（非 null）而 legPostGapBuyBnb 保持缺省 0；腿内块 <2 时三键分别为 null/null/0。因此证据在场必须用 legMaxGapSec > 0 判断，不能用 IS NOT NULL。
- **改法含义**：在 market_maker_regular_pit.policy.factorCheckArmActivate 末尾追加显式激活臂 mm_reg_post_gap_buy_thin：fire 帧若上涨腿存在真实空档（legMaxGapSec > 0）且断档后累计买入 legPostGapBuyBnb <= 0.594 BNB 则拒；无真实空档证据 fail-open 放行。零新键、仅 policy 显式激活、不改主包与触发腿。
- **静态证据**：DROP 28 回合 21.43% / ROI -2.78%（-0.155403 BNB）vs KEEP 79 回合 35.44% / ROI 14.32%；ΔROI +4.47pt；recent DROP 9 回合 0% / ROI -15.81%，recent Δ 5.17pt；逐窗负 2/5；top5Drop 0 / bigWinnerDrop 1。
- **skeptic 结论**：机制可解释（断档后买盘薄=空心台阶），不因样本薄/recent n=9 否决；但当前证据门 legGapRatioPct/legMaxGapSec IS NOT NULL 有实现口径漏洞：FA 在无真实空档（maxGap=0）时也写 0 而非 null，会把 0 缺省/无分界票误当证据在场。已按 requiredChanges 把证据门修正为 `legMaxGapSec > 0` 并补单测（maxGap=0 fail-open / 真实空档后 post=0 命中），按用户裁定送单变量五窗 A/B。
- **逐条理由**：①因子含义：legPostGapBuyBnb 是上涨腿最大时间空档之后的累计买入额；空档后买盘薄意味着台阶没有接力，机制可以理解。②提案当前条件用 legGapRatioPct IS NOT NULL AND legMaxGapSec IS NOT NULL 作证据门，但 FA _legBlockFactors 在 blkArr.length>=2 且 maxGap=0（相邻块同时间戳、无分界）时仍会写 legMaxGapSec=0 / legGapRatioPct=0，legPostGapBuyBnb 保持默认 0；该条件会把「无真实空档」的票误纳入证据在场，属于实现/定义错误（不是稀疏数据问题），必须修成 legMaxGapSec > 0 并重算受影响样本。③数据风险：带当前门重算 DROP 28 回合 21.43%/-2.78% vs KEEP 79 35.44%/+14.32%，ΔROI +4.47pt；近期 DROP 9 回合 0%/-15.81%，recent Δ +5.17pt；但 w2/w3/w4 DROP 为正、T1 DROP +11.45% 正、bigWinnerDrop=1、与 mm_tail_quiet 等买盘薄臂可能共线；按新哲学这些列为风险披露而非自动拒绝。④结论：revise（仅因证据门技术漏洞；修正并重算后即送 A/B，不以薄样本拒绝）。
- **requiredChanges**：
  1. 把证据门条件改为 legMaxGapSec > 0（并核 legGapRatioPct > 0 等真实分界判据，不得用 IS NOT NULL）；重算证据在场回合数、零空档误纳数，以及 gated DROP/KEEP/逐窗/recent/T1-T2+/缩量与误伤，确认无「缺省 0」污染后再送 A/B。
  2. 在 A/B 前补充与现行 mm_tail_quiet 等买盘薄臂的 signal 级 sole/primary 重叠与独立增量说明；A/B 必报 recent w0/w1、w2/w3/w4 反伤、bigWinnerDrop=1 与 T1 DROP 正收益。
  3. 实现门臂时同步 add 单测：maxGap=0/无空档必须 fail-open 不命中，真实断档后 post=0 必须命中；版本钉与信号页镜像按常规更新。

### P-20261220-6 — bundlePumpExit 对 famous_hold 单独豁免（捆绑拉盘作弊离场腿不被 famous 在场门拦）

- **目标 / 类型 / 状态**：all / policy_change / `skeptic_passed`；skeptic：**✅ approve_for_ab**（flags: thin_sample, recent_thin_sample, multiple_testing, tail_risk, other:analysis_script_patch_uncommitted, other:counterfactual_price_proxy, other:historical_contra_T315x3）
- **因子含义**：bundlePumpExit 是主包卖腿（sell_16_2）：入场后出现 ≥2 个相邻时间近的捆绑拉盘簇（同块 ≥5 钱包买入、簇合计 ≥0.2 BNB）、最新一笔 tick 为卖出（anchorTickIsBuy==0）且近 15s 成交额 <1.9 BNB 的冷票时，立即全清（bypassDebounce）。famous_hold 是卖出过滤门中的在场门：famous 名单钱包近 180s 大买或仍持仓且 180s 内有新入场时，拦截普通卖信号。
- **改法含义**：在卖出过滤门层对 bundlePumpExit 腿单独豁免 famous_hold（仅此一臂）：当卖信号由 bundlePumpExit 触发时，famous_hold 行记 exempt（如 bundle_pump）不拦截；smart_hold/machine_hold/recovery_hold/strong_downtrend_hold/stall_quiet_hold/activity_hold 全不动，famous+smart 双拦仍保持拦截。零策略包/零新 FA 键/PT/FP/SPT 不变，仅改 sell-gate-layer 与标签/单测。
- **静态证据**：bundlePumpExit 是作弊离场腿：入场后出现两个近邻捆绑拉盘簇（同块≥5钱包买入且合计≥0.2B、间距≤30s）且最新一笔 tick 是卖出、冷票（act15s<1.9B）、市值<27B 时全清。当前它仍走卖出过滤门层，会被 famous_hold 拦：famous_hold 的时间窗臂（180s 内 fam。
- **skeptic 结论**：批准进入单变量五窗 A/B：bundlePumpExit 是作弊离场全清腿，被 famous_hold 在场门拖到更低离场价；机制真实、改动范围仅 famous_hold 单项豁免、与 T390 做市破位 famous 豁免先例一致；样本薄（9 回合，recent 5）、反事实用最终卖价近似、历史 T315 续三有相反证据，均列为 A/B 必报风险，由引擎结果裁决。
- **逐条理由**：①机制：bundlePumpExit 是识别到入场后两次近邻捆绑拉盘+转卖出的作弊离场腿，应快速离场；famous_hold 是「famous 仍持有/刚买则等一等」的在场保护，不应拦作弊硬离场腿。前者是离场信号、后者保护在场，逻辑冲突可解释。②数据：famous_hold 单独拦截的 bundlePumpExit 9 个唯一回合（w0 2/w1 3/w2 3/w4 1），9/9 后续离场价低于被拦价，反事实增厚 overall +0.8115B、recent +0.2678B；famous+smart 双拦 12 回合保持拦截，smart_only 7 回合不动。③风险：样本薄（9/5 回合）、反事实未重放后续卖腿路径、analyze-sell.cjs 4 处缺陷用只读补丁副本重算、T315 续三历史曾有 famous 冻结对 bundlePumpExit 好票正作用。④实现范围精确，只改 famous_hold 对 bundlePumpExit 的豁免，post_ab 必须核 top5/bigWinner/毕业误伤与 smart 行为逐位不变。结论：approve_for_ab。

## 5. 各 pointType 因子过滤策略备选表（全因子审计）

覆盖：late_pit 扫描 320 / 排除 42（思路 157：候选 0 / backlog 27 / needs_evidence 1 / rejected 129）；early_confirm 295 / 53（286：0/1/1/284）；HHR 317 / 43（305：2/5/0/298）；regular 296 / 53（282：3/69/1/209）。以下表列候选、主要 backlog 与关键拒绝；完整 157/286/305/282 条见 `findings/pointtype-*.json`。

### 5.5.1 market_maker_late_pit

全窗 26 回合 / 50% / ROI 38.72%；recent 7 / 14.29% / -5%。

| 策略备选（因子与方向阈值） | 因子通俗含义 / 改法 | DROP n / 胜率 / ROI | KEEP n / ROI | ΔROI | 近期 Δ | 逐窗负 | top5/big 误伤 | 裁决与理由 |
|---|---|---|---:|---:|---:|---:|---:|---|
| market_maker_late_pit ≥18 过滤（launchPullbackN，高侧） | 发行以来 ≥5% 回调次数（波动/杂讯代理）；本思路=在 launchPullbackN 高值侧（≥18）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 15 / 26.67% / -2.08% | 11 / 94.35% | +55.63 | +33.51 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 55.63pt，近期 Δ 33.51pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_late_pit ≤14.58 过滤（reboundFromLow5sPct，低侧） | 买点前 5 秒自低点反弹幅度（%），衡量回踩坑是否已有承接反弹；本思路=在 reboundFromLow5sPct 低值侧（≤14.58）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 12 / 16.67% / -7.35% | 14 / 78.2% | +39.48 | +45.94 | 3/4 | 0 / 0 | backlog：统计方向为正（ΔROI 39.48pt，近期 Δ 45.94pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_late_pit ≥80 过滤（buyAmountCoreCount，高侧） | 核心买单（大额买单）笔数；本思路=在 buyAmountCoreCount 高值侧（≥80）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 11 / 18.18% / -8.46% | 15 / 73.31% | +34.59 | +33.51 | 3/3 | 0 / 0 | backlog：统计方向为正（ΔROI 34.59pt，近期 Δ 33.51pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_late_pit ≥56 过滤（buyCount60s，高侧） | 买前最后 60 秒买入笔数（原始笔数，尘线内滤）；本思路=在 buyCount60s 高值侧（≥56）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 11 / 27.27% / -3.65% | 15 / 69.79% | +31.07 | +23.06 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 31.07pt，近期 Δ 23.06pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_late_pit ≥39 过滤（bigBuyersCount，高侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 bigBuyersCount 高值侧（≥39）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 11 / 27.27% / -3.4% | 15 / 69.6% | +30.88 | +21.49 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 30.88pt，近期 Δ 21.49pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_late_pit ≥4.472267328814643 过滤（actTotalBnb60Ex15Buy，高侧） | 活跃度滑窗因子；本思路=在 actTotalBnb60Ex15Buy 高值侧（≥4.472267328814643）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 11 / 18.18% / -2.76% | 15 / 69.14% | +30.42 | +23.06 | 2/4 | 0 / 0 | backlog：方向与近期一致但逐窗仅 2/4 负（稳健性不足），列 backlog 留档 |
| market_maker_late_pit ≥45 过滤（washWalletCount，高侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 washWalletCount 高值侧（≥45）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 10 / 20% / -6.12% | 16 / 66.74% | +28.02 | +21.49 | 3/4 | 0 / 0 | backlog：统计方向为正（ΔROI 28.02pt，近期 Δ 21.49pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_late_pit ≥18.12 过滤（buyVolumeBnbSinceFirstBigBuy08，高侧） | 首个 ≥0.8 BNB 大买入块以来累计买入额（买盘是否已过度释放/拥挤）；本思路=在 buyVolumeBnbSinceFirstBigBuy08 高值侧（≥18.12）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 9 / 33.33% / -2.23% | 16 / 66.19% | +27.47 | +45.94 | 2/4 | 0 / 0 | backlog：方向与近期一致但逐窗仅 2/4 负（稳健性不足），列 backlog 留档 |
| market_maker_late_pit ≥18.037476880844867 过滤（buyVolumeBnb，高侧） | 累计买入额；本思路=在 buyVolumeBnb 高值侧（≥18.037476880844867）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 10 / 30% / -4.15% | 16 / 65.51% | +26.79 | +21.49 | 2/4 | 0 / 0 | backlog：方向与近期一致但逐窗仅 2/4 负（稳健性不足），列 backlog 留档 |
| market_maker_late_pit ≥18.0375 过滤（buyVolumeBnbSinceFirstBigBuy05，高侧） | 首个 ≥0.5 BNB 大买入块以来累计买入额；本思路=在 buyVolumeBnbSinceFirstBigBuy05 高值侧（≥18.0375）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 10 / 30% / -4.15% | 16 / 65.51% | +26.79 | +21.49 | 2/4 | 0 / 0 | backlog：方向与近期一致但逐窗仅 2/4 负（稳健性不足），列 backlog 留档 |
| market_maker_late_pit ≥18.037476880844867 过滤（lifetimeBuyVolumeBnb，高侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 lifetimeBuyVolumeBnb 高值侧（≥18.037476880844867）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 10 / 30% / -4.15% | 16 / 65.51% | +26.79 | +21.49 | 2/4 | 0 / 0 | backlog：方向与近期一致但逐窗仅 2/4 负（稳健性不足），列 backlog 留档 |
| market_maker_late_pit ≥98 过滤（sellCount，高侧） | 卖出成交因子；本思路=在 sellCount 高值侧（≥98）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 10 / 20% / -4.02% | 16 / 65.42% | +26.7 | +21.49 | 3/4 | 0 / 0 | backlog：统计方向为正（ΔROI 26.7pt，近期 Δ 21.49pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |

关键 rejected（按 |ΔROI| 前 6 条，完整见 JSON）：

| 因子与条件 | DROP/KEEP | ΔROI | 近期 Δ | 拒绝理由 |
|---|---|---:|---:|---|
| market_maker_late_pit ≥2 过滤（quietExitBigBuyers，高侧） | 2/4 | +95.05 | — | 未达可候选样本质量门槛：覆盖低(23.1%)/唯一值少(3)；方向为 in-sample 噪声 |
| market_maker_late_pit ≥8.836663745042799 过滤（minMcap300s，高侧） | 3/2 | +83.6 | — | 未达可候选样本质量门槛：覆盖低(19.2%)/唯一值少(5)；方向为 in-sample 噪声 |
| market_maker_late_pit ≥20.0546 过滤（dipPreHighMcap，高侧） | 3/1 | +78.93 | — | 未达可候选样本质量门槛：覆盖低(15.4%)/唯一值少(4)；方向为 in-sample 噪声 |
| market_maker_late_pit ≥50.37 过滤（legPrePostBuyRatioPct，高侧） | 4/7 | +65.6 | +94.45 | 未达可候选样本质量门槛：覆盖低(42.3%)；方向为 in-sample 噪声 |
| market_maker_late_pit ≤0.5107 过滤（quietExitOthersBuyBnb，低侧） | 1/5 | +63.08 | — | 未达可候选样本质量门槛：覆盖低(23.1%)；方向为 in-sample 噪声 |
| market_maker_late_pit ≥9.5423 过滤（quietExitTailBuyBnbEx，高侧） | 1/5 | +61.81 | -27.42 | 未达可候选样本质量门槛：覆盖低(23.1%)/唯一值少(5)；方向为 in-sample 噪声 |

### 5.5.2 mm_early_confirm

全窗 157 回合 / 32.48% / ROI 16.78%；recent 51 / 23.53% / -4.96%。

| 策略备选（因子与方向阈值） | 因子通俗含义 / 改法 | DROP n / 胜率 / ROI | KEEP n / ROI | ΔROI | 近期 Δ | 逐窗负 | top5/big 误伤 | 裁决与理由 |
|---|---|---|---:|---:|---:|---:|---:|---|
| 做市币破位/无新买盘离场回吐分析——卖侧确认窗/延迟离场调参 | 近期与总体主负贡献为 sell_16_1 做市币破位 28 回合 0% 胜 -0.850B 与 noBuyExit 26 回合 3.8% 胜 -0.554B；若离场过早可能卖在反抽前、过晚则扩大亏损；但 T313 续二十三 已否证做市币买入后 60s 快止损等方向，任何调参须卖侧逐秒路径分析+五窗 A/B。; 改法:交 | 做市币破位/无新买盘离场回吐分析——卖侧确认窗/延迟离场调参 | — | — | — | — | — | backlog：卖侧专项（归 loop-sell-analyst）；本轮买侧静态无法判断；已有快止损否证先例。 |
| 新增「买后无新买盘/做市承接衰减」事前可算因子 | noBuyExit 与 sell_16_1 是主负离场，但现行 noBuyExit 是买后观察（后验）；若能事前用块级外部买盘/买盘衰减/首波后买力预测，可能拦截坏票。但现有臂已有 mm_no_buyer_after_first_wave / mm_first_big_buy_* 等覆盖，需先证旧门未覆盖且可事前计算。 | 新增「买后无新买盘/做市承接衰减」事前可算因子 | — | — | — | — | — | needs_evidence：无新事前因子证据；旧门已有覆盖；新 FA 键需单测+五窗验证。 |

关键 rejected（按 |ΔROI| 前 6 条，完整见 JSON）：

| 因子与条件 | DROP/KEEP | ΔROI | 近期 Δ | 拒绝理由 |
|---|---|---:|---:|---|
| mm_early_confirm ≤9.4 过滤（famousSellPendingSec，低侧） | 5/1 | +386.18 | — | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用），存在样本内/前视污染风险 |
| mm_early_confirm ≥77.96284809480365 过滤（rsi14Sec，高侧） | 2/1 | +337.94 | — | 未达可候选样本质量门槛：覆盖低(1.9%)/唯一值少(3)；方向为 in-sample 噪声 |
| mm_early_confirm ≥0.19263864552240315 过滤（trendSlope，高侧） | 3/1 | +337.94 | — | 未达可候选样本质量门槛：覆盖低(2.5%)/唯一值少(4)；方向为 in-sample 噪声 |
| mm_early_confirm ≥73.33333333333333 过滤（trendStrengthScore，高侧） | 3/1 | +337.94 | — | 未达可候选样本质量门槛：覆盖低(2.5%)/唯一值少(3)；方向为 in-sample 噪声 |
| mm_early_confirm ≤9.4 过滤（famousPartialSinceBuySec，低侧） | 7/3 | +235.72 | — | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用），存在样本内/前视污染风险 |
| mm_early_confirm ≤9.4 过滤（sinceLastFamousAnyBuySec，低侧） | 38/4 | +167.43 | -15.7 | 未达可候选样本质量门槛：覆盖低(26.8%)；方向为 in-sample 噪声 |

### 5.5.3 high_hold_retail

全窗 141 回合 / 46.1% / ROI 15.73%；recent 39 / 38.46% / -1.4%。

| 策略备选（因子与方向阈值） | 因子通俗含义 / 改法 | DROP n / 胜率 / ROI | KEEP n / ROI | ΔROI | 近期 Δ | 逐窗负 | top5/big 误伤 | 裁决与理由 |
|---|---|---|---:|---:|---:|---:|---:|---|
| high_hold_retail ≤56.71 过滤（buyCountRatioPct，低侧） | 买笔数占总交易笔数比例（卖压/派发代理；低=卖单笔数占优）；本思路=在 buyCountRatioPct 低值侧（≤56.71）过滤 DROP。 buyCountRatioPct = 买笔数 ÷（买+卖总笔数）×100。高点站住型票在拉升后横盘阶段若买笔占比 <=56.71%（卖单笔数占优），说明高位派发/卖方在主动出 | 28 / 35.71% / -6.8% | 113 / 21.31% | +5.58 | +3.15 | 4/5 | 0 / 0 | candidate（approve_for_ab）：机制可解释（全生命周期买笔占比偏低=卖单笔数偏多、高位承接弱），零新键、仅 HHR policy 显式激活、不碰触发腿，top5/bigWinner 误伤 0，近期方向为正（+3.15pt）；recent DROP 仅 7 回合、阈值平台窄、T1 正收益已列风险。按 2026-12-20 新哲学薄样本不自动否决，批准进入单变量五窗 A/B 验证，A/B 以  |
| high_hold_retail ≥6.7491026058394485 过滤（actTotalBnb90s，高侧） | 近 90 秒总成交额（高位持续放量/派发代理）；本思路=在 actTotalBnb90s 高值侧（≥6.7491026058394485）过滤 DROP。 actTotalBnb90s = 买点前 90 秒总成交额。高点站住型票已经高位横盘；若近 90 秒成交额 >=6.75 BNB，说明刚经历放量换手/派发高峰，买点 | 21 / 14.29% / -13.13% | 120 / 20.78% | +5.05 | +4.58 | 4/5 | 0 / 1 | candidate（approve_for_ab）：机制可解释（HHR 要求 act30<=4.5，高 act90s 表示放量发生在前段 30~90s、最近 30s 已降温的高位派发/接力枯竭形态）；零新键、实现形式正确、近期 w0/w1 方向均正（recent Δ +4.58pt）、缩量仅 14.9%；bigWinnerDrop=1、w3 反例、近期薄列为 A/B 重点风险。按 2026-12-20 新哲学 |
| high_hold_retail ≤40.71 过滤（exactRoundTripSellSharePct，低侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 exactRoundTripSellSharePct 低值侧（≤40.71）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 21 / 38.1% / -5.49% | 120 / 19.44% | +3.71 | +1.42 | 4/5 | 0 / 0 | backlog：统计方向为正（ΔROI 3.71pt，近期 Δ 1.42pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| high_hold_retail ≥0.0828 过滤（recentFamousSellBnb，高侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 recentFamousSellBnb 高值侧（≥0.0828）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 9 / 33.33% / -11.01% | 132 / 17.56% | +1.83 | +1.41 | 5/5 | 0 / 0 | backlog：统计方向为正（ΔROI 1.83pt，近期 Δ 1.41pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| high_hold_retail ≤0.181 过滤（tradesPerSecSinceFirstBigBuy08，低侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 tradesPerSecSinceFirstBigBuy08 低值侧（≤0.181）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 13 / 38.46% / -1.12% | 94 / 17.37% | +1.64 | +1.85 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 1.64pt，近期 Δ 1.85pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| high_hold_retail 主负下跌止损 A（62 回合 -1.285B）——卖侧确认窗/强度线调参 | HHR 持有中位 198.65s，亏损主要被下跌止损 A 截断；但已通过 T419 判据、T403/T411 因子门过滤；卖侧确认窗调整须逐秒路径与五窗 A/B，且可能伤害毕业右尾。; 改法:交 loop-sell-analyst 评估，不本类型直接提案。 | high_hold_retail 主负下跌止损 A（62 回合 -1.285B）——卖侧确认窗/强度线调参 | — | — | — | — | — | backlog：卖侧专项交 loop-sell-analyst；本类型样本 141 足够但卖腿与毕业右尾耦合强。 |
| HHR 新因子：高位派发/卖压速度事前指标 | 两正式候选（买笔占比、90s 成交额）都指向「高位换手过热/卖单主导」；若已有键 A/B 有效，无需新增键；若无效再考虑更直接的卖压笔数/单块卖额时序。; 改法:先跑两候选 A/B；不通过再评估新键。 | HHR 新因子：高位派发/卖压速度事前指标 | — | — | — | — | — | backlog：先用既有键零新 FA 键 A/B；新键需更多证据。 |

关键 rejected（按 |ΔROI| 前 6 条，完整见 JSON）：

| 因子与条件 | DROP/KEEP | ΔROI | 近期 Δ | 拒绝理由 |
|---|---|---:|---:|---|
| high_hold_retail ≥19.0292 过滤（dipPreHighMcap，高侧） | 5/7 | +82.29 | +24.79 | 未达可候选样本质量门槛：覆盖低(8.5%)；方向为 in-sample 噪声 |
| high_hold_retail ≤13.4647 过滤（dipPreHighMcap，低侧） | 1/11 | +36.47 | +13.46 | 未达可候选样本质量门槛：覆盖低(8.5%)；方向为 in-sample 噪声 |
| high_hold_retail ≥1155.35 过滤（secSinceLastLongTickGap，高侧） | 2/1 | +33.31 | — | 未达可候选样本质量门槛：覆盖低(2.1%)/唯一值少(3)；方向为 in-sample 噪声 |
| high_hold_retail ≥150.7 过滤（famousSwingSinceBuySec，高侧） | 39/15 | +28.04 | -18.8 | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用），存在样本内/前视污染风险 |
| high_hold_retail ≥90 过滤（quietExitLatchHoldPct，高侧） | 8/16 | +13.6 | +17.2 | 未达可候选样本质量门槛：覆盖低(17%)；方向为 in-sample 噪声 |
| high_hold_retail ≥12.7507 过滤（buyVolumeBnbSinceFirstBigBuy05，高侧） | 54/81 | +12.89 | +6.13 | 右尾误伤：拦掉 4 个 ≥100% 大赢家（bigWinnerDrop>0） |

### 5.5.4 market_maker_regular_pit

全窗 107 回合 / 31.78% / ROI 9.85%；recent 39 / 25.64% / 1.44%。

| 策略备选（因子与方向阈值） | 因子通俗含义 / 改法 | DROP n / 胜率 / ROI | KEEP n / ROI | ΔROI | 近期 Δ | 逐窗负 | top5/big 误伤 | 裁决与理由 |
|---|---|---|---:|---:|---:|---:|---:|---|
| market_maker_regular_pit ≥3.9668898916079063 过滤（actTotalBnb15s，高侧） | 近 15 秒总成交额（短时放量/过热代理）；普通做市币类型判据只要求近 10 秒成交额 actTotalBnb >= 2.5；若近 15 秒成交额已 >=3.97 BNB，说明放量主要发生在买点前 5~15 秒（而不是最近 10 秒刚启动），买点接在一波短时放量急拉后的高位，做市台阶加速段常见获利盘砸出/后续买盘不继。 | 68 / 26.47% / -2.22% | 39 / 30.88% | +21.03 | +11.78 | 4/5 | 0 / 1 | candidate（approve_for_ab）：机制可解释：actTotalBnb15s>=3.9669 是对「临近买入点成交过热/追高」的门控，与 regular 判据 10s 成交额>=2.5 同向加强；零新键、实现正确。此前因重复提交、样本薄、缩量 64%/74%、BOME 单票依赖、误伤 1 个 bigWinner 被拒，按 2026-12-20 新哲学这些改为风险披露/A/B 观察项，批准进入单 |
| market_maker_regular_pit ≤0.594 过滤（legPostGapBuyBnb，低侧） | 上涨腿结构因子；本思路=在 legPostGapBuyBnb 低值侧（≤0.594）过滤 DROP。 legPostGapBuyBnb = 当前上涨腿内最大块间空档之后累计买入额 BNB。买点前上涨腿出现最大断档，而断档后累计买入 <=0.594 BNB，说明该级台阶断档后没有像样买盘接力（空心拉升/后继乏力），此时买 | 57 / 24.56% / -2.56% | 50 / 23.98% | +14.13 | +8.33 | 4/5 | 0 / 1 | candidate（revise）：机制可解释（断档后买盘薄=空心台阶），不因样本薄/recent n=9 否决；但当前证据门 legGapRatioPct/legMaxGapSec IS NOT NULL 有实现口径漏洞：FA 在无真实空档（maxGap=0）时也写 0 而非 null，会把 0 缺省/无分界票误当证据在场。须改为 legMaxGapSec > 0 并重算静态后再送 A/B（ |
| market_maker_regular_pit ≤50.59 过滤（blkNetBuyRatioPct，低侧） | 最近 20 个块窗净买额占比 (Σ买−Σ卖)/(Σ买+Σ卖)×100；本思路=在 blkNetBuyRatioPct 低值侧（≤50.59）过滤 DROP。 blkNetBuyRatioPct = 最近 20 个块号（≈9s）净买额占比 (Σ买−Σ卖)/(Σ买+Σ卖)×100。买点前净买额占比 <=50.59% 说明最 | 48 / 27.08% / -3.06% | 59 / 20.34% | +10.49 | +6.63 | 3/5 | 0 / 0 | candidate（approve_for_ab）：机制可解释（最近 ~9 秒净买额未占优=做市台阶缺净买接力），零新键、实现形式正确、top5/bigWinner 误伤 0、近期方向正（+6.63pt）；已更正「价格段即算」口径（实际钱包段，与 act 族同滞后），与 mm_heavy_sell_pressure 共线、缩量 45%/54%、阈值贴近 50 列为 A/B 重点观察项。按 2026-12-20 |
| market_maker_regular_pit ≥1.2 过滤（mcapFromPeakPct，高侧） | 当前市值相对峰值市值的回撤（%）；本思路=在 mcapFromPeakPct 高值侧（≥1.2）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 42 / 23.81% / -3.86% | 65 / 18.7% | +8.85 | +3.08 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 8.85pt，近期 Δ 3.08pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≤-0.20160119198489568 过滤（crashSpeedPctPerSec，低侧） | 暴跌速度（%/秒）；本思路=在 crashSpeedPctPerSec 低值侧（≤-0.20160119198489568）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 43 / 25.58% / -3.08% | 64 / 18.53% | +8.68 | +3.08 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 8.68pt，近期 Δ 3.08pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≤20.62 过滤（legGapRatioPct，低侧） | 上涨腿结构因子；本思路=在 legGapRatioPct 低值侧（≤20.62）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 9 / 22.22% / -11.99% | 69 / 17.82% | +7.97 | +1.41 | 3/4 | 0 / 0 | backlog：统计方向为正（ΔROI 7.97pt，近期 Δ 1.41pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≥2.7 过滤（actTradesPerSec，高侧） | 活跃度滑窗因子；本思路=在 actTradesPerSec 高值侧（≥2.7）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 35 / 25.71% / -6.01% | 72 / 17.55% | +7.7 | +0.95 | 4/5 | 0 / 0 | backlog：统计方向为正（ΔROI 7.7pt，近期 Δ 0.95pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≥0.7508 过滤（firstBlockBuyTotalBnb，高侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 firstBlockBuyTotalBnb 高值侧（≥0.7508）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 36 / 27.78% / -4.3% | 71 / 17.02% | +7.17 | +7.22 | 4/5 | 0 / 0 | backlog：统计方向为正（ΔROI 7.17pt，近期 Δ 7.22pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≤1.1641 过滤（tradesNetBuyShortWinBnb，低侧） | 短窗净买额；本思路=在 tradesNetBuyShortWinBnb 低值侧（≤1.1641）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 35 / 28.57% / -3.75% | 72 / 16.46% | +6.61 | +8.02 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 6.61pt，近期 Δ 8.02pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≥30.3 过滤（sybilClusterHolderCircPct，高侧） | sybil 大簇合计净持仓÷流通（%）；本思路=在 sybilClusterHolderCircPct 高值侧（≥30.3）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 21 / 19.05% / -14.67% | 86 / 15.83% | +5.98 | +4.25 | 5/5 | 0 / 0 | backlog：统计方向为正（ΔROI 5.98pt，近期 Δ 4.25pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≥82.49 过滤（gmgnUserPct，高侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 gmgnUserPct 高值侧（≥82.49）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 27 / 29.63% / -7.27% | 80 / 15.62% | +5.77 | +0.37 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 5.77pt，近期 Δ 0.37pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≥45.11 过滤（tradedBlkChg5Pct，高侧） | 最近块成交额变化率（约 5 块窗）；本思路=在 tradedBlkChg5Pct 高值侧（≥45.11）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 17 / 5.88% / -20.7% | 90 / 15.61% | +5.76 | +3.16 | 4/4 | 0 / 0 | backlog：统计方向为正（ΔROI 5.76pt，近期 Δ 3.16pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≤14.48 过滤（tradedBlkChg5Pct，低侧） | 最近块成交额变化率（约 5 块窗）；本思路=在 tradedBlkChg5Pct 低值侧（≤14.48）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 34 / 26.47% / -1.94% | 73 / 15.33% | +5.48 | +6.83 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 5.48pt，近期 Δ 6.83pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≤6.11 过滤（chg3Pct，低侧） | 3 秒价格变化率；本思路=在 chg3Pct 低值侧（≤6.11）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 25 / 20% / -6.46% | 82 / 14.82% | +4.97 | +6.13 | 3/5 | 0 / 0 | backlog：统计方向为正（ΔROI 4.97pt，近期 Δ 6.13pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≤0.5 过滤（trendRiseRatio，低侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 trendRiseRatio 低值侧（≤0.5）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 8 / 25% / -8.03% | 82 / 14.79% | +4.94 | +3.76 | 5/5 | 0 / 0 | backlog：统计方向为正（ΔROI 4.94pt，近期 Δ 3.76pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≥4.099018601276343 过滤（notoriousWalletCircPct，高侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 notoriousWalletCircPct 高值侧（≥4.099018601276343）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 12 / 0% / -27.98% | 95 / 14.62% | +4.77 | +3.52 | 5/5 | 0 / 0 | backlog：统计方向为正（ΔROI 4.77pt，近期 Δ 3.52pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≥1.8983189778189853 过滤（notoriousWalletSupplyPct，高侧） | FA 既有 fire 帧因子（全因子静态扫描命中）；本思路=在 notoriousWalletSupplyPct 高值侧（≥1.8983189778189853）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 12 / 0% / -27.98% | 95 / 14.62% | +4.77 | +3.52 | 5/5 | 0 / 0 | backlog：统计方向为正（ΔROI 4.77pt，近期 Δ 3.52pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |
| market_maker_regular_pit ≥17.65 过滤（tinyBuySharePct60s，高侧） | 60 秒内小额买单笔数占比；本思路=在 tinyBuySharePct60s 高值侧（≥17.65）过滤 DROP。; 改法:留档 backlog；补 T1/T2+ 与机制/共线/阈值空档审计后再评估，不进本轮 A/B | 23 / 17.39% / -7.06% | 84 / 14.47% | +4.62 | +4.35 | 4/5 | 0 / 0 | backlog：统计方向为正（ΔROI 4.62pt，近期 Δ 4.35pt，big 0/top5 0）但未通过本轮优先/机制/阈值稳健性审查，列 backlog 留档 |

关键 rejected（按 |ΔROI| 前 6 条，完整见 JSON）：

| 因子与条件 | DROP/KEEP | ΔROI | 近期 Δ | 拒绝理由 |
|---|---|---:|---:|---|
| market_maker_regular_pit ≥9.6236 过滤（dipPreHighMcap，高侧） | 40/3 | +88.49 | -3.39 | 未达可候选样本质量门槛：覆盖低(40.2%)；方向为 in-sample 噪声 |
| market_maker_regular_pit ≥1.9 过滤（famousSwingSinceBuySec，高侧） | 17/2 | +82.16 | -21.81 | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用），存在样本内/前视污染风险 |
| market_maker_regular_pit ≥0.3 过滤（famousSellPendingSec，高侧） | 19/1 | +41.99 | — | famous 行为分组/观测键（v18 为四窗样本内统计产物、FA 标注纯观测零引用），存在样本内/前视污染风险 |
| market_maker_regular_pit ≥66.74 过滤（max5sRisePct，高侧） | 41/66 | +13.95 | +7 | 台账 T317 续四已明确否证「按 5 秒涨幅拦」在 849 票池净伤害（别再提） |
| market_maker_regular_pit ≤55.55 过滤（riseConcentrationEndPct，低侧） | 17/56 | +13.88 | +6.45 | 未达可候选样本质量门槛：覆盖低(68.2%)；方向为 in-sample 噪声 |
| market_maker_regular_pit ≤55.55 过滤（riseConcentrationPct，低侧） | 18/55 | +13.68 | +4.95 | 未达可候选样本质量门槛：覆盖低(68.2%)；方向为 in-sample 噪声 |

## 6. 金狗漏买与金狗误伤分析

### 6.1 漏买总览

- 合计：A 已买入 31 / B 有信号被拒 69 / C 0 / D3 零信号 39 / D4 0。
- PT282 相对上轮 PT281 精确把 6 只金狗 B→A（w0 SPACE SHEEP/Djungelskog/APARTMENT；w1 量子/吉祥羊/招财猫），0 新增 0 丢失；A 桶 31 只 21 胜（67.74%）/ 均 ROI +66.76%，新放行 6 只 5 胜 / +102.17%。
- B 桶 69 只 primary 全在统一因子门层（无 AF/cheat/BP 主拒）；33 臂全 keep，6 个形态均不立项。w1 两票（美祥善、最牛逼的不打羊）首次失败单票重试成功。详见 `findings/golden-dog.json`、`golden-dog-deep-dive.md`。


#### 6.2 金狗误伤分析与修改提案（数据验证）


> 定义：金狗误伤 = B 桶金狗（maxChangePct≥500% 被拦）被因子门/保护臂拦截；同时列普通票被拦数量与中位最高涨幅作为误伤成本。金狗集合 = findings/golden-dog.json B 桶 69 只（w0/w1）；当前五窗审计 = 5,627 条 BUY 信号（182 audit.cjs PT282 基线）。

#### 1. 逐臂误伤表（w0/w1 B 桶 69 只 + 五窗审计补充）

| 臂 | 家族 | 金狗被拦(信号/票) | 金狗 sole 票 | 普通票被拦 | 普通中位最高涨幅 | 全信号 sole | 五窗审计 any/sole 信号 | 五窗审计 golden any/sole 信号 | 既往结论 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| high_hold_60s_band | HHR 显式激活保护臂（门控挡住） | 99/48 | 13 | 182 | 240.46% | 79 | 1416/255 | 95/17 | keep |
| high_hold_peak_dry | HHR 显式激活保护臂（门控挡住） | 53/28 | 8 | 72 | 243.13% | 30 | 542/91 | 52/10 | exempt_candidate |
| high_hold_ma60_deep_fall | HHR 显式激活保护臂（门控挡住） | 37/23 | 2 | 70 | 319.52% | 4 | 465/17 | 36/2 | exempt_candidate |
| high_hold_mean180_premium | HHR 显式激活保护臂（门控挡住） | 33/22 | 0 | 85 | 218.03% | 8 | 494/42 | 32/0 | keep |
| high_hold_holder_shrink | HHR 显式激活保护臂（门控挡住） | 40/21 | 3 | 96 | 214.75% | 13 | 693/56 | 40/3 | needs_evidence |
| mm_pulse_leg | 做市系显式激活保护臂（门控挡住） | 24/18 | 1 | 120 | 147.8% | 25 | 604/67 | 20/2 | keep |
| mm_holder_recent4_weak | 做市系显式激活保护臂（门控挡住） | 24/18 | 0 | 166 | 161.02% | 30 | 904/79 | 23/0 | keep |
| mm_big_block_buy | 做市系显式激活保护臂（门控挡住） | 40/17 | 0 | 94 | 208.41% | 6 | 952/17 | 40/0 | keep |
| mm_fast_block_pull | 做市系显式激活保护臂（门控挡住） | 19/17 | 0 | 93 | 195.74% | 9 | 375/26 | 16/0 | keep |
| high_hold_thin_turnover | HHR 显式激活保护臂（门控挡住） | 20/15 | 2 | 36 | 233.74% | 11 | 161/19 | 20/3 | keep |
| mm_double_giant_block | 做市系显式激活保护臂（门控挡住） | 37/14 | 0 | 90 | 193.27% | 2 | 901/16 | 37/0 | keep |
| high_hold_gap90 | HHR 显式激活保护臂（门控挡住） | 35/13 | 2 | 51 | 196.15% | 12 | 483/51 | 35/3 | keep |
| high_hold_near_peak_high_cap | HHR 显式激活保护臂（门控挡住） | 20/13 | 2 | 43 | 272.94% | 2 | 253/13 | 18/1 | keep |
| mm_machine_net_buy_heavy | 做市系显式激活保护臂（门控挡住） | 27/13 | 1 | 79 | 213.82% | 16 | 702/66 | 26/1 | keep |
| mm_multi_wallet_bundle | 做市系显式激活保护臂（门控挡住） | 21/12 | 1 | 60 | 372.46% | 10 | 346/22 | 21/1 | keep |
| mm_burst_then_dry | 做市系显式激活保护臂（门控挡住） | 17/10 | 0 | 51 | 242.05% | 0 | 297/0 | 17/0 | keep |
| mm_notorious_holder | 做市系显式激活保护臂（门控挡住） | 18/9 | 0 | 36 | 213.61% | 4 | 332/21 | 16/0 | keep |
| mm_early_high_ath | 早买系共享保护臂（门控挡住） | 10/8 | 0 | 77 | 167.36% | 13 | 357/53 | 8/0 | keep |
| mm_early_low_exact_sell | 早买系共享保护臂（门控挡住） | 8/7 | 3 | 48 | 126.4% | 19 | 194/46 | 6/1 | keep |
| high_hold_thin_roundtrip | HHR 显式激活保护臂（门控挡住） | 12/7 | 0 | 27 | 140.3% | 9 | 113/20 | 12/0 | keep |
| mm_first_big_buy_blocks | 做市系显式激活保护臂（门控挡住） | 6/6 | 1 | 49 | 183.53% | 21 | 139/46 | 5/1 | keep |
| mm_heavy_sell_pressure | 做市系显式激活保护臂（门控挡住） | 9/6 | 0 | 45 | 395.18% | 0 | 164/1 | 9/0 | keep |
| mm_exact_roundtrip | 做市系显式激活保护臂（门控挡住） | 9/6 | 0 | 39 | 185.29% | 8 | 219/28 | 6/0 | keep |
| mm_holder_stall | 做市系显式激活保护臂（门控挡住） | 7/6 | 0 | 72 | 173.08% | 2 | 296/10 | 7/0 | keep |
| mm_dev_partial_sell | 做市系显式激活保护臂（门控挡住） | 8/5 | 1 | 28 | 174.89% | 5 | 157/8 | 8/1 | needs_evidence |

（其余臂见 findings/golden-dog-mis-injury.json）

#### 2. 误伤修改提案与数据验证（182 当前五窗全信号审计）

| 提案 | 臂与修改 | 机制 | 放行 sole 信号 | sole hyp300 | 胜/大涨幅 | 放行金狗 | 逐窗 hyp300 | 数据结论 |
|---|---|---|---:|---:|---:|---|---|---|
| G1-giant-buy-block-3to5 | mm_giant_buy_block: >=3→>=5 | 单块买入额 >=3→5 BNB：保留极端巨块 >=5 拦截，释放 3~5 BNB 的「大人但非极端」金狗（Pampuh 3.09B、我在北京 4.99B），避免把高涨幅票的一笔大单当拉盘顶部 | 7 | 0.777 | 3/3 | Pampuh、我在北京 | w0:0.451 w1:0.688 w2:-0.271 w4:-0.09 | 静态正 |
| G2-peak-dry-8to6 | high_hold_peak_dry: <=8→<=6 | 峰后流动性比 <=8→6：只豁免 6~8% 的「量能尚未枯竭」区间（T403 桶 6–8 +0.43）；与已否决 GD-P-1（4–8 宽豁免 overall −1.12pt）不同，属更窄新切点；释放 w1 金狗 串子、 | 10 | 1.037 | 5/1 | 串子、福咩咩 | w1:-0.013 w2:0.988 w3:0.169 w4:-0.108 | 静态正 |
| G3-gap90-90to180 | high_hold_gap90: >90→>180 | 交易途中 90 秒空窗阈值 90→180 秒：只拦超长空窗/尚未恢复的票，释放 90~180 秒空窗（w1 金狗 未央央 132s） | 26 | 0.363 | 14/2 | 未央央 | w0:-0.075 w1:0.106 w2:0.326 w3:-0.016 w4:0.022 | 静态正 |
| G4-thin-turnover-minMcap-12to20 | high_hold_thin_turnover: mcap>=12→20 | 高市值低换手门的最低市值 12→20 BNB：高处空心风险主要在高市值；释放 12~20 BNB 的金狗（燃烧羊2027 14.85B、美善祥 12.3B） | 19 | 0.122 | 9/1 | 燃烧羊2027、美善祥 | w0:0.212 w1:0.081 w2:-0.034 w3:-0.046 w4:-0.091 | 静态正 |
| G5-near-peak-drawdown-20to10 | high_hold_near_peak_high_cap: drawdown<=20→10 | 高市值贴近峰顶的回撤带 <=20→<=10：只拦真正贴顶，释放距峰 10~20% 的回踩票（w1 笨笨 18.95%） | 9 | -0.224 | 3/1 | 笨笨 | w0:-0.006 w1:-0.068 w2:-0.121 w3:-0.02 w4:-0.009 | 静态负/观察 |
| G6-mean180-premium-12to15 | high_hold_mean180_premium: >12→>15 | 近180秒均价升水阈值 >12→>15：释放 12~15% 升水桶（T403 +0.40） | 15 | -0.012 | 4/1 | — | w0:-0.014 w1:-0.026 w2:-0.147 w3:0.012 w4:0.162 | 静态负/观察 |
| G7-long-gap-recovery-600to900 | high_hold_long_gap: recovery600→900 | 长断档恢复期豁免 600→900 秒：恢复交易 10~15 分钟也豁免 | 2 | -0.062 | 0/0 | — | w2:-0.062 | 静态负/观察 |
| G8-thin-turnover-ratio-3to2 | high_hold_thin_turnover: >3%→2% | 高市值低换手比例阈值 3%→2%：只拦换手 <2% 的极端空心 | 9 | -0.094 | 3/0 | — | w0:0.021 w1:0.009 w2:-0.001 w3:-0.056 w4:-0.067 | 静态负/观察 |

#### 3. 误伤修改提案（下一轮 A/B 优先）

- **G-P-20261220-1** mm_giant_buy_block 单块买入额阈值 3→5 BNB（释放金狗 Pampuh/我在北京）
  - 机制：单块买入额 >=3 BNB=单块大买单拉盘顶部；但 3~5 BNB 的大单在强金狗早期换手中常见（金狗 Pampuh 3.09B、我在北京 4.99B 被拦），把阈值抬到 5 BNB 只拦真正极端巨块。
  - 数据验证：放行 sole 7 信号 / hyp300 0.777 B / 胜 3 / max600≥100% 3 / 放行金狗 Pampuh、我在北京 / 逐窗 {"w0":{"n":2,"hyp":0.451,"golden":1},"w1":{"n":2,"hyp":0.688,"golden":1},"w2":{"n":2,"hyp":-0.271,"golden":0},"w4":{"n":1,"hyp":-0.09,"golden":0}}
  - 状态：backlog_next_round_ab；理由：静态验证正（sole +0.777B，释放 2 只金狗），本轮 5 个 A/B 名额用于 pointType P1~P5；下一轮优先 A/B
- **G-P-20261220-2** high_hold_peak_dry 峰后流动性比阈值 8→6（只豁免 6~8 桶）
  - 机制：原 <=8 把 6~8% 的峰后流动性尚未完全枯竭也拦掉；收窄到 <=6 仅拦更枯竭的 0~6%，释放 6~8 桶（T403 +0.43；金狗 串子 7.38% / 福咩咩）。
  - 数据验证：放行 sole undefined 信号 / hyp300 undefined B / 胜 5 / max600≥100% undefined / 放行金狗 串子、福咩咩 / 逐窗 {"w1":{"n":2,"hyp":-0.013,"golden":2},"w2":{"n":3,"hyp":0.988,"golden":0},"w3":{"n":4,"hyp":0.169,"golden":0},"w4":{"n":1,"hyp":-0.108,"golden":0}}
  - 状态：backlog_next_round_ab；理由：静态正但样本小、w4 为负；与已否决 GD-P-1(4,8] 宽豁免不同，需下轮 A/B 验证
- **G-P-20261220-3** high_hold_gap90 空窗阈值 90→180 秒
  - 机制：90 秒空窗后仍有大量 90~180s 空窗被拦；把阈值提高到 180s 减少对恢复较快票的误伤（金狗 未央央 132s）。
  - 数据验证：放行 sole undefined 信号 / hyp300 undefined B / 胜 14 / max600≥100% undefined / 放行金狗 未央央 / 逐窗 {"w0":{"n":2,"hyp":-0.075,"golden":0},"w1":{"n":4,"hyp":0.106,"golden":1},"w2":{"n":13,"hyp":0.326,"golden":0},"w3":{"n":2,"hyp":-0.016,"golden":0},"w4":{"n":5,"hyp":0.022,"golden":0}}
  - 状态：backlog_next_round_ab；理由：静态正（+0.363B）但 w0/w3 为负、only 1 金狗；次优候选

#### 4. 数据验证为负的修改（不推荐/关闭）

- G5-near-peak-drawdown-20to10（high_hold_near_peak_high_cap）：放行 sole 9 条，hyp300 -0.224B，金狗 笨笨 → 静态负/接近零，不推荐
- G6-mean180-premium-12to15（high_hold_mean180_premium）：放行 sole 15 条，hyp300 -0.012B，金狗 — → 静态负/接近零，不推荐
- G7-long-gap-recovery-600to900（high_hold_long_gap）：放行 sole 2 条，hyp300 -0.062B，金狗 — → 静态负/接近零，不推荐
- G8-thin-turnover-ratio-3to2（high_hold_thin_turnover）：放行 sole 9 条，hyp300 -0.094B，金狗 — → 静态负/接近零，不推荐

#### 5. 历史已关闭的误伤方向（不再重提，除非新机制证据）
- high_hold_peak_dry (4,8] 宽豁免（GD-P-1 五窗 A/B 否决 overall −1.12pt/ADDED 34 只 −1.95%）；本轮 G2 是新的 (6,8] 窄切点，不同。
- high_hold_ma60_deep_fall (-20,-15] 豁免（GD-P-2 五窗 A/B 否决，w0 严格持平/ADDED ex-top2 −15.97%）。
- high_hold_60s_band 上沿 15→25（GD-IP-5 补证否决）；mm_early_low_exact_sell 整臂放宽（GD-IP-6 维持 keep）；high_hold_holder_shrink / mm_dev_partial_sell（GD-IP-3/4 keep）。

## 6B. 五窗 A/B 实验与落定（T432；2026-12-20）

> 按用户 2026-12-20 裁定：每轮选 3–5 个最合理/潜在收益最大的提案做单变量五窗 A/B（本轮 5 个：P1–P5）；A/B 是验证必经之路；代码/注册表落定由闭环执行，最终是否上线实盘、上线哪些由 Boss 决策。

- 对照臂：C0 基础提交 `8b3e1573`（FP142/PT282，新增 5 臂代码但均未激活；五窗 588 回合 / 236 胜 / 40.14% / ROI 18.57% / +21.8395B，精确复现原基线）；实验 id `09794eaa` / `b617ec7c` / `fb847081` / `861a252e` / `5a1b0657`（w0..w4）。
- 处理臂：每提案独立分支，仅预注册 1 个臂加入对应 pointType policy，PT282→PT283、FP142；五窗串行、FROZEN_MODE=all、MAX_CONCURRENT=1；10 条实验全 `RC=0 / ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0 / 买信号未匹配 0`，完整性四条全 0。

### 6B.1 A/B 结果总表（recent=w0+w1 优先）

| 提案 / 解释 | 对照 → 处理（总体回合/胜率/ROI/净额） | ΔROI / Δ净额 | recent 对照→处理（ΔROI，改善窗） | 逐窗 ΔROI w0/w1/w2/w3/w4 | 缩量 | top5Miss | bigWinnerMiss | 毕业误伤 | autoDecision | 落定结论 |
|---|---|---|---|---|---:|---:|---:|---:|---|---|
| P-20261220-1 high_hold_sell_tick_heavy | 588/40.14%/18.57% / 21.839482B → 560/40.36%/19.84% / 22.22001B | Δ+1.27pt / Δ+0.380528B | 199/8.09% → 192/8.96%（Δ+0.87pt，2/2） | +0.14/+1.93/+1.39/+1.31/+2.15 | 4.76% | 0 | 0 | 0 | land → **已落定** |  |
| P-20261220-2 high_hold_act90_heavy | 588/40.14%/18.57% / 21.839482B → 568/41.02%/19.68% / 22.356812B | Δ+1.11pt / Δ+0.51733B | 199/8.09% → 191/9.23%（Δ+1.14pt，2/2） | +0.55/+1.85/+0.81/-0.64/+3.69 | 3.4% | 0 | 1（0x1786cf…） | 1（QI：已毕业） | hold_for_user | hold_for_user |
| P-20261220-3 mm_reg_blk_net_buy_weak | 588/40.14%/18.57% / 21.839482B → 541/41.4%/20.5% / 22.177891B | Δ+1.93pt / Δ+0.338409B | 199/8.09% → 179/9.62%（Δ+1.53pt，2/2） | +1.23/+2.08/+0.97/+1.33/+4.53 | 7.99% | 0 | 0 | 0 | land → **已落定** |  |
| P-20261220-4 mm_reg_act15s_overheated | 588/40.14%/18.57% / 21.839482B → 524/41.98%/21.04% / 22.045374B | Δ+2.47pt / Δ+0.205892B | 199/8.09% → 171/9.68%（Δ+1.59pt，2/2） | +0.65/+2.81/+2.56/+1.81/+4.07 | 10.88% | 0 | 1（0x2de973…） | 0（筷子：非毕业） | land → **已落定** |  |
| P-20261220-5 mm_reg_post_gap_buy_thin | 588/40.14%/18.57% / 21.839482B → 569/40.95%/19.18% / 21.821705B | Δ+0.61pt / Δ-0.017777B | 199/8.09% → 194/8.75%（Δ+0.66pt，2/2） | +0.41/+0.96/+0.58/+0.53/+1 | 3.23% | 0 | 1（0x2de973…） | 0（筷子：非毕业） | reject → 不落定 | reject |

### 6B.2 逐提案 A/B 解释与决策

- **P-20261220-1**（HHR `high_hold_sell_tick_heavy`，`buyCountRatioPct<=56.71` 拒）A/B：overall **18.57%→19.84%（+1.27pt / 净 +0.3805B）**，5/5 窗改善（w0 +0.14 / w1 +1.93 / w2 +1.39 / w3 +1.31 / w4 +2.15pt），recent **+0.87pt**，缩量 4.76%，top5/big/毕业误伤 0 → **已落定**（合并 main 代码/注册表；实盘是否重启由 Boss 决策）。
- **P-20261220-2**（HHR `high_hold_act90_heavy`，`actTotalBnb90s>=6.7491` 拒）A/B：overall **+1.11pt / +0.5173B**，recent +1.14pt，4/5 窗（w3 −0.64pt），缩量 3.4%，top5 0；bigWinnerMiss=1 为 **QI（w3，ROI 116%，wss_events 有 graduation 2026-12-13T04:50:56Z）→ 毕业误伤 1** → autoDecision **hold_for_user**；代码分支留档不落定，待 Boss 裁定是否加毕业豁免/重设阈值。
- **P-20261220-3**（regular `mm_reg_blk_net_buy_weak`，`blkNetBuyRatioPct<=50.59` 拒）A/B：overall **18.57%→20.50%（+1.93pt / +0.3384B）**，5/5 窗改善（+1.23/+2.08/+0.97/+1.33/+4.53pt），recent **+1.53pt**，缩量 7.99%，top5/big/毕业误伤 0 → **已落定**。
- **P-20261220-4**（regular `mm_reg_act15s_overheated`，`actTotalBnb15s>=3.9669` 拒）A/B：overall **18.57%→21.04%（+2.47pt / +0.2059B）**，5/5 窗改善（+0.65/+2.81/+2.56/+1.81/+4.07pt），recent **+1.59pt**，缩量 10.88%，top5Miss 0；bigWinnerMiss=1 为 **筷子（w4，ROI 119%，wss_events 仅 token_create、无 graduation → 非毕业，graduationMiss=0）** → autoDecision **land** → **已落定**（风险：误伤一只大赢家，Boss 可在上线时选择不上该臂）。
- **P-20261220-5**（regular `mm_reg_post_gap_buy_thin`，`legPostGapBuyBnb<=0.594 ∧ legMaxGapSec>0`）A/B：overall **+0.61pt（<1pt 门槛）/ 净额 −0.0178B**，recent +0.66pt，5/5 窗升但幅度小，缩量 3.23%，bigWinnerMiss=1（筷子，非毕业）→ autoDecision **reject**，不落定；分支留档。

### 6B.3 落定与实盘边界

- 集成代码：C0（`8b3e1573`，FP142 五个臂实现、均未激活）上仅激活 **P1/P3/P4** 三臂（`high_hold_retail` 追加 `high_hold_sell_tick_heavy`；`market_maker_regular_pit` 追加 `mm_reg_blk_net_buy_weak` + `mm_reg_act15s_overheated`），PT282→PT283；P2/P5 臂保持未激活（分支留档）。
- 已更新 T432 交易台账、`docs/当前最优买卖策略.md`、backlog 与本轮 run 归档；主包 `trading-standard-v1 v175` 零部署；**未重启实盘进程**（当前实盘仍载 PT282/FP141；是否重启及上线哪些臂由 Boss 决策）。
- 下一轮 A/B 候选：金狗误伤修改 G-P-20261220-1（mm_giant_buy_block 3→5，静态验证放行 2 金狗 / sole hyp +0.777B）、G-P-2（peak_dry 8→6）、G-P-3（gap90 90→180）；P2（需毕业豁免/调线）与 P6（卖侧 bundlePumpExit famous exempt）同列。

## 7. 卖侧诊断

- 总体：卖飞 126 / 卖错 35 / 回吐 55；recent w0+w1：卖飞 50 / 卖错 12 / 回吐 20；holdToEnd Δ600 = −4.44B（recent −4.914B），不支持放宽 profitLock。
- 唯一近全窗同向候选 SELL-1（P-20261220-6）：bundlePumpExit 被 famous_hold 单独拦截 9 回合 9/9 后续卖价更低，反事实 +0.8115B（recent +0.2678B）；skeptic 已 approve_for_ab（薄样本/反事实价格近似/历史反证列为 A/B 必报项）。
- `scripts/analyze-sell.cjs` 发现 4 处缺陷（未改 main，本轮用 182 只读补丁副本产出）：allRounds 漏 `hasSells:true`；tradeTs 应优先 created_at；虚拟 four.meme unit_price 为 USD/token 且需转 BNB；50-token `.in()+block_time` 超时需逐 token 查询；另 classifyRound 未回传 avgSellPrice/entryPrice。列 defect 待用户裁定是否修。

## 8. 改进点最终结论表（摘要；完整见 improvement-points.md）

| ID | 改进点 | 业务可理解 | 数据支持 | 验证方式与结果 | 最终结论 |
|---|---|---|---|---|---|
| PT-1 | HHR high_hold_sell_tick_heavy（buyCountRatioPct<=56.71） | ✅ 卖笔数占比高→高位承接弱 | Δ+5.58pt，recent +3.15pt，top5/big 0 | 静态全因子审计；skeptic 重审 approve_for_ab | 可进入五窗 A/B（待 Boss 批准实现） |
| PT-2 | HHR high_hold_act90_heavy（actTotalBnb90s>=6.7491） | ✅ prof 放量在30~90s前、最近30s降温 | Δ+5.05pt，recent +4.58pt，big 1 | 静态；skeptic 重审 approve_for_ab | 可进入 A/B（重点核右尾） |
| PT-3 | regular mm_reg_blk_net_buy_weak（blkNetBuyRatioPct<=50.59） | ✅ 最近9s净买不占优=台阶缺接力 | Δ+10.49pt，recent +6.63pt | 静态；skeptic 重审 approve_for_ab | 可进入 A/B（重点核共线/缩量） |
| PT-4 | regular mm_reg_act15s_overheated（actTotalBnb15s>=3.9669） | ✅ 临近买点成交过热=追高 | Δ+21.03pt，recent +11.78pt，缩量64% | 静态；skeptic 重审 approve_for_ab | 可进入 A/B（若误伤/缩量过大则撤） |
| PT-5 | regular mm_reg_post_gap_buy_thin（legPostGapBuyBnb<=0.594 且真空档） | ✅ 断档后买盘薄=空心台阶 | Δ+4.47pt，recent +5.17pt，但证据门口径漏洞 | 静态；skeptic revise | 修 legMaxGapSec>0 重算后进 A/B |
| PT-6 | SELL-1 bundlePumpExit 豁免 famous_hold | ✅ 作弊离场腿不应被在场门拖延 | 9/9 后续卖价更低，Δ+0.8115B（recent +0.2678B） | 卖侧反事实+卖出门层代码审计；skeptic approve_for_ab | 可进入单变量五窗 A/B |
| GD-1..33 | 金狗 33 臂复核 / 6 形态 | — | B 桶 69 全部 fp primary；33 臂全 keep | 静态+金狗 deep | 全部维持，不立项 |
| SELL-def | analyze-sell.cjs 4 缺陷 | ✅ 工具口径 bug | 已确认，本轮只读补丁 | — | 待用户裁定修复 |

## 9. 迭代目标达成度与瓶颈

- w0 ROI 2.00%（基线 PT282），距 10% 目标差 8.0pt、距理想 20% 差 18.0pt；recent 8.09%；总体 18.57%。目标未达（本轮 P1/P3/P4 单变量 A/B 均正向：P1 overall +1.27pt/ P3 +1.93pt/ P4 +2.47pt，但未做组合 A/B）。
- 瓶颈判断：**尚未到瓶颈**——本轮首次完整跑通全因子审计，识别出 4 个可解释的 pointType 门控候选（HHR 2 + regular 3）与 1 个卖侧候选，均待 A/B；w0 弱主要来自弱类型赢单压缩（同窗 organic +27.68% 证明仍可获利），下一抓手是买侧门控 A/B 与卖侧 profitLock 右尾截断专项。

## 10. 下一阶段交易策略摘要（next-strategy.md）

- 沿用 PT282/cardQuota 方案：`mm_early_organic_momentum` 1.0、`high_momentum_cool_turnover` 1.0；`mm_early_confirm`/`high_hold_retail`/`market_maker_regular_pit`/`market_maker_late_pit` 0.5；`market_maker_rhythm_pit` 不激活；normal 兜底。线性投影 w0 2.00%→7.89%，recent 8.09%→13.63%，overall 18.57%→19.78%（仅方向，需引擎 A/B 验证）。
- 本轮 6 提案待用户批准进入 A/B；propose 模式未实现代码 / 未部署 / 未重启实盘。

## 6C. 用户最终裁定与实盘切换（2026-12-20）

- 用户裁定「**凡是数据支持的都可以落**」：追加落定 **P2**（HHR `high_hold_act90_heavy`；A/B +1.11pt/4.5窗/recent+1.14，已披露毕业票 QI 误伤风险）与 **P5**（regular `mm_reg_post_gap_buy_thin`；A/B +0.61pt/5/5窗/recent+0.66，净额 −0.0178B、ΔROI<1pt 门槛风险已披露）→ main **PT284/FP142** 五臂全部激活（commit `13bee8ac`；`high_hold_retail` 追加 `high_hold_sell_tick_heavy`, `high_hold_act90_heavy`；`market_maker_regular_pit` 追加 `mm_reg_blk_net_buy_weak`, `mm_reg_act15s_overheated`, `mm_reg_post_gap_buy_thin`）。
- **实盘切换**：旧实盘 `fd24a205-e3ed-45ea-be47-c8c6a9c0a113`（PT281/FP141）优雅停止（SIGTERM，2s 退出，PID 3683233，DB status=stopped，锁已释放）；停止前核对 8 个历史成交 token 净持仓均为 0，链上仅 4 个 token 残余微量尘（约 1e-12 token/个，可忽略）。
- 新建并启动实盘 `25f48868-4d97-4275-8b93-d81ce7c4c352`（`实盘-both-主包v175-PT284-FP142-T432五门-0.001x4-新建`；PID 3869811，状态 running，锁在位）：同钱包 `0xc3c9a4f7fe43115d282d086610e9f21f2ed2cf20`、6 类激活、perCardBNB=0.001×4、reserveNative=0.01、slippage=20、GMGN 买前 off、主包 v175 未部署（模块版本代码生效）；启动日志确认 **PT284/FP142**、策略包 `trading-standard-v1 v175`、`cheat=on(CF1) AF1=on(AF3) FP=on(FP142) BP=on(BPF3)`、collector 已订阅并启动回填；日志 ERROR=0。
- 说明：P5 净额略负、P2 误伤毕业票 QI 已保留在风险披露；后续如实盘观察到对应问题可按用户此前原则撤臂（改 policy 去掉对应臂）。金狗 G-P-1/2/3 与卖侧 P6 列为下一轮 A/B 候选。

## 11. 失败与中止 / 待裁事项

- 无阶段失败；P1~P5 五轮单变量五窗 A/B 全部完成且完整性四条全 0；P1/P3/P4 已落定代码/台账（实盘未重启）；P2 hold_for_user（毕业票 QI 误伤）；P5 reject（ΔROI 0.61<1pt）。
- 已按用户裁定完成：P1~P5 五臂全落定（PT284/FP142）并切换实盘（新 `25f48868...`，旧 `fd24a205...` 已停）。待下轮：金狗 G-P-1/2/3 与卖侧 P6 A/B、analyze-sell.cjs 4 缺陷修复。
