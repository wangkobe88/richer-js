# loop-pointtype-analyst | high_hold_retail | loop-20261220-1355Z

- generatedAt: 2026-12-20T14:17:09Z  
- status: ok  
- 输入：`strategy-loop-runs/loop-20261220-1355Z/analysis.json`、`baseline-run.json`、`plan.json`；182 只读抽取 `/tmp/hhr_audit_1355.json`（五窗基线 trades + strategy_signals metadata；与 analysis.json 逐窗对账一致）  
- 只读声明：本轮未改代码/策略包/注册表/库/台账；未执行 git 写；静态证据仅线索，所有门/阈值必须引擎五窗 A/B + 完整性三条全 0。

## 1. 核心结论

high_hold_retail 本轮 PT284/FP142 五窗基线：102 回合 / 54 胜 / 胜率 52.94% / ROI 24.72% / +5.0421B / 成本 20.4B；近期 w0/w1：28 回合 / 50.00% / ROI +4.74% / +0.2652B（w0 13/-0.56%，w1 15/+9.33%），仍被列 weak 因 recent ROI 4.74% < 15%；盈利高度依赖毕业右尾：graduationSell 6 回合 +3.5031B（占 69.5%）、bigWinner 11 回合 +4.7446B、非 big 91 回合 ROI 仅 +1.63%；近期 w0/w1 无毕业、均值赢 26.35% vs 总体 61.65%，主负离场 downtrendStopA 42 回合 -0.568B（近期 9 回合 -5.94%）、downtrendStopB 3 回合 -0.114B。全因子覆盖：360 键 = 317 扫描键 + 43 排除键（constant 25 / observation 14 / excluded 4）；317 键双向 full 阈值扫描（36,504 掩码），198 个 directionEligible 方向（L 67 / H 131，166 键）；317 键 factorReview 逐键留痕、0 静默跳过。对明显亏损子结构给出 4 条激进优先门控候选（均零新 FA 键、仅 HHR policy 激活、键缺失 fail-open、bigWinnerDrop=0/top5Drop=0、100% 覆盖）：① high_hold_anchor_whale_buy（anchor15sMaxBuyBnb >= 0.2943）：DROP 17 回合 17.65%/-10.31%/-0.3505B，KEEP +31.72%，Δ+7.0pt，5/5 窗负，recent Δ+2.66pt，T1 -6.17%/T2+ -14.97%；② high_hold_first_window_thin（firstBlockBuyShare <= 0.02679）：DROP 11 回合 9.09%/-18.44%/-0.4058B，Δ+5.21pt，4/4 有 drop 窗负，recent Δ+1.88pt；③ high_hold_top2_holder_thin（top2HolderCircPct <= 14.10）：DROP 18 回合 33.33%/-8.33%/-0.2998B，Δ+7.08pt，recent Δ+2.10pt，3/5 窗负（w1/w3 小正）；④ high_hold_burst_buy_heavy（burstWaveBuyBnb >= 6.043）：DROP 7 回合 14.29%/-17.16%/-0.2402B，Δ+3.08pt，4/4 有 drop 窗负，recent Δ+1.11pt；thin_sample(n=7) 已披露。另：梯队 backlog 11 项（splitBuyWallets90 / trendRecentDownCount / burstWaveBuyN / tradedBlkCountSinceFirstBigBuy08 / 等，含 cliff/覆盖/薄样本理由）；高 ΔROI 但阈值贴近大赢家的 cliff 候选（maxBlockRisePct / priceMa60SlopePct / actAvgTradeBnb / maxBlockBuyCircPct / actTotalBnb60s / burstWaveSellBnb）全部降级/排除；improvementIdeas 共 207 条（candidate 5 / backlog 14 / rejected 188），含额度激进选项 LA-hhr-4（cardQuota 1→0.5 半额，交 Lead next-strategy/Boss；不轻率停用）与四条臂联合静态投影（仅预测不叠加）。静态证据仅线索，须引擎五窗 A/B + 完整性三条全 0 验证。

## 2. 交易理念与数据基线

- **为什么能赚钱**：高点站住（high_hold_retail）筛选 tokenAgeSec>=180、近180s 市值站住≥10BNB 底线、有成交/真实持币且 famous 或聪明钱曾参与的慢热票；理念是「拉升后长时间站住高位，说明用户认可度高；此时买点性价比好」。收益主要来自慢热票延续/毕业右尾：graduationSell 6 回合 100% 胜 ROI +291.9% +3.503B（占净额 69.5%），bigWinner 11 回合 +4.745B；即使当前基线 91 个非 big 回合近乎打平（ROI +1.63%），右尾使类型全窗 ROI 24.72%。
- **对手盘/谁在卖**：卖方=拉升后高位派发的早盘获利盘/做市方；买方=认可高位站住、慢速承接的散户与名单钱包。类型刻意排除快拉接盘（riseLegAmplPct>=7、chg5Pct>=0、fallLegSec<15、firstBlockBuySupplyPct<29、非首块 15+ 钱包扫筹等），避免给快拉接盘分子提供退出流动性。
- **为什么亏**：当前三处亏损源：①近期退潮期无毕业右尾（w0/w1 0 毕业，均值赢仅 26.35%），91 非 big 回合全窗 ROI 仅 +1.63%，w0 13 回合 -0.56%；②主负离场 downtrendStopA 42 回合 -0.568B（29 负 -1.139B / 13 胜 +0.571B）+ downtrendStopB 3 全负；③可事前识别的弱子结构：买点前 15s 单笔大单脉冲（anchor15sMaxBuyBnb≥0.2943，D17 -10.31%）、首3s买盘占比极低（firstBlockBuyShare≤0.02679，D11 -18.44%）、前两大持仓占流通过低无托底（top2HolderCircPct≤14.10，D18 -8.33%）、单波爆量脉冲（burstWaveBuyBnb≥6.043，D7 -17.16%）；这些子结构 0 大赢家/0 top5 误伤。
- **近期数据**：w0 13 回合 46.15% / ROI -0.56% / -0.0146B；w1 15 回合 53.33% / +9.33% / +0.2798B；合并 28 回合 50% / +4.74% / +0.2652B；w0/w1 无 graduationSell；近期主卖腿 stallStop 15 回合 66.7% +7.16% +0.2148B、downtrendStopA 9 回合 22.2% -5.94% -0.1069B、downtrendStopB 2 回合 -15.89% -0.0635B。
- **全窗数据**：全 5 窗（w0..w4）102 回合 52.94% / ROI 24.72% / +5.0421B / 成本 20.4B；w0 13/-0.56%、w1 15/+9.33%、w2 20/+13.45%、w3 21/+23.74%、w4 33/+49.12%；中位持有 218.4s；非 big 91 回合 ROI +1.63%；毕业 6 回合 +3.503B。
- **风险**：右尾依赖 + 近期无右尾；门控可能缩量/误伤散户共识票（尤其 top2HolderCircPct 历史 T106 高侧过拦史；firstBlockBuyShare 阈值附近有大赢家 夯 0.03166；top2 阈值距大赢家 夯 14.72 4.4%；burstWaveBuyBnb n=7 薄样本）；须五窗 A/B 与完整性三条全 0。

### 2.1 五窗基线（PT284/FP142）

| 窗口 | n | 胜 | 胜率 | ROI | 净额(B) | 成本(B) | 均值赢 | 均值亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 全 5 窗 | 102 | 54 | 52.94% | +24.72% | +5.0421 | 20.40 | 61.65% | -16.84% |
| w0 | 13 | 6 | 46.15% | -0.56% | -0.0146 | 2.60 | 22.87% | -20.65% |
| w1 | 15 | 8 | 53.33% | +9.33% | +0.2798 | 3.00 | 28.96% | -13.11% |
| w2 | 20 | 9 | 45% | +13.45% | +0.5379 | 4.00 | 57.44% | -22.55% |
| w3 | 21 | 12 | 57.14% | +23.74% | +0.9973 | 4.20 | 53.01% | -15.28% |
| w4 | 33 | 19 | 57.58% | +49.12% | +3.2417 | 6.60 | 95.12% | -13.32% |
| recent(w0+w1) | 28 | 14 | 50% | +4.74% | +0.2652 | 5.60 | 26.35% | -16.88% |

- weak 原因：`recent(w0/w1) roiPct 4.74 < 15`；recentWeak=True；thinSample=False；中位持有 218.4s（均值 332.5s）。
- 集中度：top5 净额 +3.2313B（占 64.09%）；bigWinner(ROI≥100) 11 回合 +4.7446B；非 big 91 回合 胜率 47.25% ROI 1.63% 净额 +0.2975B。

### 2.2 逐卖腿（primary exit leg）

| 主卖腿 | n | 胜率 | ROI | 净额(B) | w0 | w1 | w2 | w3 | w4 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| graduationSell (毕业事件全清) | 6 | 100% | +291.92% | +3.5031 | 0/+0.000 | 0/+0.000 | 1/+0.574 | 1/+0.662 | 4/+2.267 |
| profitLockExit (高点回撤锁利-即刻全清) | 10 | 80% | +35.86% | +0.7173 | 0/+0.000 | 0/+0.000 | 2/-0.034 | 0/+0.000 | 8/+0.752 |
| stallStop (断流止损-无成交超时55s全清（稀疏盘豁免：没热∧没人卖∧人少 → 120s）) | 32 | 59.38% | +9.88% | +0.6326 | 7/-0.013 | 8/+0.228 | 3/+0.008 | 6/+0.156 | 8/+0.255 |
| profitTakeProfit100 (收益100%止盈-回踩落袋1卡) | 2 | 100% | +128.02% | +0.5121 | 0/+0.000 | 0/+0.000 | 1/+0.251 | 1/+0.261 | 0/+0.000 |
| bundlePumpExit (捆绑拉盘-作弊离场全清) | 3 | 100% | +46.53% | +0.2792 | 0/+0.000 | 1/+0.103 | 0/+0.000 | 0/+0.000 | 2/+0.176 |
| downtrendStopF (下跌止损F-短腿快确认全清) | 3 | 100% | +24.19% | +0.1451 | 1/+0.118 | 0/+0.000 | 1/+0.008 | 0/+0.000 | 1/+0.020 |
| hardStopLoss (硬止损-浮亏30%全清(兜底)) | 1 | 0% | -32.81% | -0.0656 | 0/+0.000 | 0/+0.000 | 0/+0.000 | 1/-0.066 | 0/+0.000 |
| downtrendStopB (下跌止损B-短腿深跌全清) | 3 | 0% | -18.97% | -0.1138 | 0/+0.000 | 2/-0.064 | 1/-0.050 | 0/+0.000 | 0/+0.000 |
| downtrendStopA (下跌止损A-趋势确认全清) | 42 | 30.95% | -6.76% | -0.5678 | 5/-0.119 | 4/+0.012 | 11/-0.218 | 12/-0.016 | 10/-0.227 |

近期（w0+w1）主卖腿：
- stallStop: n=15 胜率 66.67% ROI +7.16% 净额 +0.2148B
- downtrendStopF: n=1 胜率 100% ROI +58.92% 净额 +0.1178B
- bundlePumpExit: n=1 胜率 100% ROI +51.52% 净额 +0.1030B
- downtrendStopB: n=2 胜率 0% ROI -15.89% 净额 -0.0635B
- downtrendStopA: n=9 胜率 22.22% ROI -5.94% 净额 -0.1069B

- 回吐检查：逐回合 maxSellProfitPct vs 终值：仅 5 回合曾出现 >10pt 回吐且最终均为正收益（DJUNGELSKOG +61.2% vs 峰值 +123.2%；BCASH +125.6% vs +155.4%；滚雪球 +130.5% vs +160.1%；分U分麻 +129.5% vs +144.6%；麦穗与羊 +58.9% vs +73.3%）；0 回合「卖出时曾为正收益但最终亏损」。回吐不是当前主要亏损来源。
- 近期亏损覆盖：近期(w0+w1) 14 个亏损回合 -0.4726B：四门臂覆盖 7 个（牛哞王/嗅嗅/孤独小人/INUTILITY/三羊开泰/e/opt/GALAXYCOIN）；另 币圈不打羊→maxBlockRisePct 75.72(cliff backlog)、羊羊得亿→tradedBlk 38(覆盖/cliff backlog)、发财羊→maxBlockRisePct69.34/tradedBlk34、Hooke→legMaxGap3/top2 22.66、CLAUDE→tradedBlk17/legMaxGap2；羊光大道/QFLAP 当前无候选覆盖。
- 触发序：按全量 BUY 信号触发序（该票第 N 条 BUY 信号，含被门拒信号；与上轮同口径）：T1 49/57.14%/+30.76%/+3.0147B；T2 17/47.06%/+4.32%/+0.1468B；T3 22/50%/+19.63%/+0.8638B；T4 8/37.5%/+4.23%/+0.0676B；T5 3/100%/+125.84%/+0.7551B；T6 1/0%/-5.52%/-0.0110B；T7 2/50%/+51.30%/+0.2052B。非单调，按 repeated-trigger-not-rollback 不做配额回退。

## 3. 全因子覆盖审计（317 扫描键 + 43 排除键）

- 总因子键 360 = 扫描键 317 + 排除键 43；full 阈值扫描（36504 掩码）；eligibleKeysCount=258；directionEligible 方向 198 侧（低 67 / 高 131，166 键）；candidatesTotalBeforeLimit=343，candidatesTruncated=True。
- `factorReview[]` 317 条逐键留档（bestLow/bestHigh 双向最优阈值、DROP/KEEP、逐窗、recent、top5/bigWinner、ledger、verdict/reason）；`excludedFactors[]` 43 条逐条原因：constant_value 25 / observation_only 14 / excluded_key 4。
- verdict 分布：candidate 4 / no_signal 151 / rejected 162；所有 198 个 directionEligible 方向均在 `improvementIdeas[]` 有对应条目（无遗漏）。

### 3.1 正式激进候选（4 条，按优先级排序）

#### 1. P-20261220-TBD-hhr-1 — high_hold_anchor_whale_buy

- **条件**：`anchor15sMaxBuyBnb >= 0.2943118412427969（键缺席/null/非有限数 fail-open 不命中）`（targetType=`high_hold_retail`，type=`gate_arm`，status=proposed）
- **因子含义**：anchor15sMaxBuyBnb = 买点前 15 秒窗（[now-15000ms, now)）内最大单笔买入 BNB；0=窗内无买（有证据零值）；FA 活动环同趟扫描、纯价格段金额、不依赖 sender 解析，回测与虚拟/实盘同口径。高=临近买点有单笔大额买单（大户/机器人脉冲式进货或对倒拉抬）；低=买盘由小额分散散户构成。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_anchor_whale_buy（趋势因子 anchor15sMaxBuyBnb 为有限数且 >= 0.2943118412427969 时 hit）；point-type-router.js high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别；仅 high_hold_retail 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、主包 P27/类型判据零改动。拦掉「大单脉冲拉高、无散户接力」的高点买点，放过小额分散承接的高点站住票。
- **机制**：高点站住（high_hold_retail）是「拉升后长时间站住高位、散户共识承接」的慢热型买点。买点前 15 秒窗内若出现单笔 >=0.294 BNB 的大额买单（anchor15sMaxBuyBnb 高），说明这段高位拉升由单笔大单/大户脉冲推动，而不是散户小额分散承接；大单打完后没有接力买盘，价格回落，随后多被下跌止损A/断流止损截断（17 个 DROP 回合 10 个 downtrendStopA、5 个 stallStop、2 个 profitLock，0 个毕业右尾）。谁在卖=借大单拉高后派发的早盘获利盘/做市方；谁在买=跟随大单冲进来的散户；为什么可事前识别=FA 活动环同一笔 tick 即可算出 15s 最大单笔买额。与现有 HHR 13 条激活臂无同键重叠（anchor15sMaxBuyBnb 现仅用于 P16/P18 冷寂坑 OR 臂及若干类型判据，阈值语义完全不同）；不改主包 P27 与类型判据。
- **数据**：DROP n=17 / 17.65% 胜 / ROI -10.31% / -0.3505B；KEEP n=85 / 60.0% / ROI +31.72% / +5.3926B；ΔROI +7.00pt；逐窗 DROP 负 5/5。
- **逐窗 DROP**：w0 n=1 0.0% ROI -32.77% (基线 -0.56%)；w1 n=2 0.0% ROI -9.85% (基线 +9.33%)；w2 n=2 0.0% ROI -16.24% (基线 +13.45%)；w3 n=3 33.33% ROI -7.88% (基线 +23.74%)；w4 n=9 22.22% ROI -7.41% (基线 +49.12%)
- **近期（w0+w1）**：基线 ROI +4.74%；DROP n=3 ROI -17.49%；KEEP n=25 ROI +7.40%；recent ΔROI +2.66pt。
- **T1/T2+**：T1 DROP n=9 ROI -6.17% vs T1 KEEP +39.07%；T2+ DROP n=8 ROI -14.97% vs T2+ KEEP +25.19%。
- **右尾/覆盖**：top5Drop=0，bigWinnerDrop=0；null=0（覆盖 100.0%）；permutationP=0.003（候选级标签置换 1000 次（全族 max-stat 未校准））。
- **风险/备注**：激进优先 #1：拦截面最大（17/102=16.7%）、全 5 窗 DROP 净额为负（5/5）、T1 与 T2+ 双层 DROP 均负（-6.17% / -14.97%）、近期 Δ +2.66pt、bigWinnerDrop=0/top5Drop=0、100% 覆盖；阈值 0.2943 邻近区间 0.29~0.30 DROP ROI -6.5%~-10.1% 稳定，非贴近大赢家（大赢家最大 0.2712 BCASH，距 +8.5%）。唯一需观察：0.2943 上方最近正收益票是 麦穗与羊(0.2907,+58.9%) 被保留在 KEEP，但阈值再降到 0.29 仍为负 DROP。

#### 2. P-20261220-TBD-hhr-2 — high_hold_first_window_thin

- **条件**：`firstBlockBuyShare <= 0.02679466765343393（键缺席/null/非有限数 fail-open 不命中）`（targetType=`high_hold_retail`，type=`gate_arm`，status=proposed）
- **因子含义**：firstBlockBuyShare = 首买锚起 firstBlockWindowMs=3000ms 窗内累计买入 BNB ÷ 截至 fire 时点全史累计买入 BNB（0~1；首买后满 3s 才出值，HHR 要求 tokenAgeSec>=180 故必非 null；纯价格段买入额、与 sender 解析无关，实时/回测同源）。高=开盘首 3 秒买盘占全史比重大、早期承接强；低=首 3 秒几乎无买盘、价格靠后续少量买盘推高（冷启动/后段拉抬）。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_first_window_thin（firstBlockBuyShare 为有限数且 <= 0.02679466765343393 时 hit）；point-type-router.js high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别；仅 HHR 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、主包 P27/类型判据零改动。拦掉开盘首 3 秒几乎无买盘承接的冷启动后拉票；放过首段有真实买盘的散户共识票。
- **机制**：HHR 要的是「开盘后有人认可、拉升后能长时间站住高位」的散户共识票。firstBlockBuyShare 是首买起 3 秒首块脉冲窗内的买入额占截至买点全史累计买入额的比例：<=0.0268 意味着开盘最初 3 秒几乎没有买盘承接（首窗买盘占全史买盘不到 2.7%），价格主要是后来由少量买盘慢慢推上去的，缺少早期用户共识托底；这类票到达 HHR 高点后一旦回落无人接，多被下跌止损A/B/硬止损截断（11 个 DROP 回合 10 负 1 胜，含 BTW -32.8% 硬止损、孤独小人 -27.0% downtrendStopB、who -29.1%、取款鸡 -17.2% 等，0 毕业右尾）。谁在卖=后段拉升的获利盘；谁在买=缺少早期承接的高位追涨者；为什么可事前识别=首买后满 3s 即冻结并由 FA 价格段 BNB 累计给出，HHR tokenAgeSec>=180 必有值。HHR判据用 firstBlockBuySupplyPct<29 防「首块巨量扫筹」，本臂补「首窗几乎无买盘」的另一端，形成完整首段区间。
- **数据**：DROP n=11 / 9.09% 胜 / ROI -18.44% / -0.4058B；KEEP n=91 / 58.24% / ROI +29.93% / +5.4479B；ΔROI +5.21pt；逐窗 DROP 负 4/4。
- **逐窗 DROP**：w1 n=3 0.0% ROI -10.97% (基线 +9.33%)；w2 n=4 0.0% ROI -22.48% (基线 +13.45%)；w3 n=3 33.33% ROI -19.46% (基线 +23.74%)；w4 n=1 0.0% ROI -21.67% (基线 +49.12%)
- **近期（w0+w1）**：基线 ROI +4.74%；DROP n=3 ROI -10.97%；KEEP n=25 ROI +6.62%；recent ΔROI +1.88pt。
- **T1/T2+**：T1 DROP n=4 ROI -13.43% vs T1 KEEP +34.69%；T2+ DROP n=7 ROI -21.31% vs T2+ KEEP +25.28%。
- **右尾/覆盖**：top5Drop=0，bigWinnerDrop=0；null=0（覆盖 100.0%）；permutationP=0.001（候选级标签置换 1000 次（全族 max-stat 未校准））。
- **风险/备注**：激进优先 #2：DROP ROI 最负（-18.44%，11 回合 -0.406B，10/11 亏损），有 DROP 的 4/4 窗全负（w1 -10.97%/w2 -22.48%/w3 -19.46%/w4 -21.67%，w0 无 DROP），近期 Δ +1.88pt（w1 DROP 3 回合 -10.97%），T1 DROP -13.43% / T2+ DROP -21.31% 双层为负，bigWinnerDrop=0/top5Drop=0，覆盖 100%。阈值 0.02679 与下一大赢家 夯(0.03166, ROI +287%) 有 +18% 空档；邻近正收益/负收益混合（0.03 阈值 D11 ROI -18.4% 同向稳定），A/B 观察 0.03 上方是否误伤 HOLD/AGI。

#### 3. P-20261220-TBD-hhr-3 — high_hold_top2_holder_thin

- **条件**：`top2HolderCircPct <= 14.102868412574171（键缺席/null/非有限数 fail-open 不命中）`（targetType=`high_hold_retail`，type=`gate_arm`，status=proposed）
- **因子含义**：top2HolderCircPct = 池内净持仓排名前两大钱包的正净持仓合计 ÷ 流通分母（max(circTokens, Σ所有钱包正净持仓)）×100；wallet=sender||trader；只计池内买卖 tick 的净持仓，不并入 creator 预留、不跟踪普通转账；<2 个正持仓者时退化为 top1；FA 在 fire 帧可得（coverage 100%）。高=前两大持有人占流通比例高、有主力控盘/托底；低=筹码过度分散、缺少核心持有人。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_top2_holder_thin（top2HolderCircPct 为有限数且 <= 14.102868412574171 时 hit）；point-type-router.js high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别；仅 HHR 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、主包 P27/类型判据零改动。拦掉无核心持有人托底、筹码极分散的高点站住买点；放过前两大持有人有足够持仓（>14.1%）的票。
- **机制**：高点站住成立需要高位横盘期间有持续持有者/大额共识托底。top2HolderCircPct <=14.10% 表示池内前两大净持仓钱包合计只占流通约七分之一以下——筹码极度分散、无明确主力或核心持有者；这类票在高位回落时缺少承接与护盘，容易一路滑落并被下跌止损A/B截断（18 个 DROP 回合 33.3% 胜、ROI -8.33%、-0.300B；含 BTW -32.8% 硬止损、FREEZE -31.3%、嗅嗅 -30.8%、币安金羊 -27.1% 等）。谁在卖=无核心持有人时的分散散户卖出；谁在买=零星追涨的小钱包；为什么可事前识别=FA 由池内买卖净持仓实时计算 top1/top2 排名，fire 帧资金/钱包聚合即可得（覆盖率 100%）。本臂是低侧拦截，与历史 T106 因过拦而退役的高侧集中度门方向不同（T106 拦 top2 过高；本臂拦 top2 过低=无托底）。
- **数据**：DROP n=18 / 33.33% 胜 / ROI -8.33% / -0.2998B；KEEP n=84 / 57.14% / ROI +31.80% / +5.3419B；ΔROI +7.08pt；逐窗 DROP 负 3/5。
- **逐窗 DROP**：w0 n=2 50.0% ROI -15.32% (基线 -0.56%)；w1 n=4 50.0% ROI +3.19% (基线 +9.33%)；w2 n=4 0.0% ROI -26.50% (基线 +13.45%)；w3 n=5 60.0% ROI +0.53% (基线 +23.74%)；w4 n=3 0.0% ROI -9.56% (基线 +49.12%)
- **近期（w0+w1）**：基线 ROI +4.74%；DROP n=6 ROI -2.98%；KEEP n=22 ROI +6.84%；recent ΔROI +2.10pt。
- **T1/T2+**：T1 DROP n=6 ROI -9.43% vs T1 KEEP +36.37%；T2+ DROP n=12 ROI -7.78% vs T2+ KEEP +27.00%。
- **右尾/覆盖**：top5Drop=0，bigWinnerDrop=0；null=0（覆盖 100.0%）；permutationP=0.003（候选级标签置换 1000 次（全族 max-stat 未校准））。
- **风险/备注**：激进优先 #3：全窗 Δ ROI +7.08pt（KEEP +31.80% / DROP -8.33%），近期 Δ +2.10pt（recent DROP 6 回合 -2.98% / KEEP +6.84%），T1 DROP -9.43% / T2+ DROP -7.78%，bigWinnerDrop=0/top5Drop=0，覆盖 100%。风险披露：①w1/w3 DROP 净额小幅为正（+3.19%/+0.53%），有 DROP 的 5 窗中 3 窗为负；②阈值 14.10 距大赢家 夯(14.72, +287%) 约 4.4%，邻近有若干正收益小票(14.23/14.31/14.53)，12~14.65 区间 DROP 净额均为负、16 以上转正——A/B 需观察误伤；③历史 T106 曾退役 top2HolderCircPct 高侧集中度门（过拦），本臂是低侧+仅 HHR，机制不同但须 A/B 验证。

#### 4. P-20261220-TBD-hhr-4 — high_hold_burst_buy_heavy

- **条件**：`burstWaveBuyBnb >= 6.042743229303775（键缺席/null/非有限数 fail-open 不命中）`（targetType=`high_hold_retail`，type=`gate_arm`，status=proposed）
- **因子含义**：burstWaveBuyBnb = 当前 burst 波累计买入 BNB（T244：任意两笔 tick 间隔 >=30s 视为静默，静默后第一笔 tick 重置波起点并把波内累计清零，之后波内买入 tick 累加 BNB、卖单不计；ts guard 防迟到旧 tick 污染；纯价格段，100% 覆盖）。高=单波买入额巨大（爆量脉冲/情绪高点）；低=波内买盘温和分散、慢热承接。
- **改法解释**：在 factor-pre-buy-check.js 新增 ACTIVATION_ONLY 显式激活臂 high_hold_burst_buy_heavy（burstWaveBuyBnb 为有限数且 >= 6.042743229303775 时 hit）；point-type-router.js high_hold_retail.policy.factorCheckArmActivate 末位追加该码；experiment_signals.js 镜像类别；仅 HHR 激活、触发帧当场拒；键缺失/null/非有限数 fail-open；零新 FA 键、主包 P27/类型判据零改动。拦掉单波大额爆量脉冲后的高位站住买点；放过温和分散买盘形成的高点。
- **机制**：burstWaveBuyBnb 是最近一次 >=30s 静默后开启的 burst 波内累计买入 BNB。高点站住型买点应是慢热、分散的散户买盘把价格站住；若买点所处 burst 波累计买单 >=6.04 BNB，说明这是单波爆量脉冲把价格抬起的高点——一次性大额买盘/情绪脉冲结束后缺少接力买盘，后续回落容易被下跌止损A/B/断流截断（7 个 DROP 回合仅 1 胜，ROI -17.16%，-0.240B；4/4 有 DROP 窗口为负；含 GDOG.BOT -29.1%、心心家族 -25.1%、INUTILITY -25.3%、GWA -26.2%、FOOL -21.7%）。谁在卖=脉冲后获利盘；谁在买=追脉冲的散户；为什么可事前识别=FA burst 波状态机同趟累计、价格段金额，fire 帧可得。
- **数据**：DROP n=7 / 14.29% 胜 / ROI -17.16% / -0.2402B；KEEP n=95 / 55.79% / ROI +27.80% / +5.2823B；ΔROI +3.08pt；逐窗 DROP 负 4/4。
- **逐窗 DROP**：w0 n=1 0.0% ROI -25.32% (基线 -0.56%)；w2 n=2 0.0% ROI -27.14% (基线 +13.45%)；w3 n=1 0.0% ROI -2.47% (基线 +23.74%)；w4 n=3 33.33% ROI -12.68% (基线 +49.12%)
- **近期（w0+w1）**：基线 ROI +4.74%；DROP n=1 ROI -25.32%；KEEP n=27 ROI +5.85%；recent ΔROI +1.11pt。
- **T1/T2+**：T1 DROP n=5 ROI -13.86% vs T1 KEEP +35.83%；T2+ DROP n=2 ROI -25.41% vs T2+ KEEP +20.87%。
- **右尾/覆盖**：top5Drop=0，bigWinnerDrop=0；null=0（覆盖 100.0%）；permutationP=0.002（候选级标签置换 1000 次（全族 max-stat 未校准））。
- **风险/备注**：激进优先 #4：DROP ROI -17.16%（7 回合 -0.240B，14.3% 胜），有 DROP 的 4/4 窗全负（w0 -25.32%/w2 -27.14%/w3 -2.47%/w4 -12.68%，w1 无 DROP），近期 Δ +1.11pt（w0 DROP 1 回合 -25.32%），T1 DROP -13.86% / T2+ DROP -25.41%，bigWinnerDrop=0/top5Drop=0，覆盖 100%。风险：样本薄（n=7，w1 无 DROP，近期仅 1 回合），阈值 5~7 区间 DROP 一致为负、最大 big winner 为 CHAINWORKS 4.257（距阈值 30%）；按 thin_sample 披露交 A/B，若 A/B 缩量/误伤则降级。

### 3.2 Backlog（下一轮/补证据）

| ID | 因子 | 方向/阈值 | DROP(n/胜率/ROI/净额) | recent Δ | 理由 |
|---|---|---|---|---:|---|
| PF-hhr-007 | tradedBlkCountSinceFirstBigBuy08 | low 41 | 19/36.84%/-2.71%/-0.1031B | 7.45 | 扫描首选（thr=41，DROP n=19 ROI -2.71%，Δ引擎 +6.3pt，recent +3.4pt）但未入正式候选：①覆盖仅 71.6%（29/102 为 null，实盘 fail-open 全部保留，null 组 55.2% 胜/ROI +21.65%/+1.255B）；②阈值贴近大赢家 ISO13133(42,+371.4%)、水姆币(41,+39%)（cliff）；③thr=41 的 T2+ DROP 为正 +3.22%，thr=40 才 T1/T2+ 双负（-6.91%/-3.35%）；列  |
| PF-hhr-009 | tradesPerSecSinceFirstBigBuy08 | low 0.181 | 12/41.67%/-0.16%/-0.0038B | 6 | 覆盖 71.6% + DROP ROI 仅 -0.16%（-0.0038B）效应近零；列 backlog/留档（与上轮同键 backlog 一致）。 |
| PF-hhr-010 | buyVolumeBnbSinceFirstBigBuy08 | low 4.6588 | 13/38.46%/-4.15%/-0.1078B | 4.19 | 覆盖 71.6%（null 组 ROI +21.65% 保留）；DROP n=13 -4.15%，recent Δ 引擎 +4.19pt，big 0/top5 0；效应弱于 tradedBlk 且同源；列 backlog。 |
| PF-hhr-022 | tokenAgeSecSinceFirstBigBuy08 | low 146.35 | 8/25%/-5.69%/-0.0910B | 2.8 | 覆盖 71.6% + 样本薄（n=8，25% 胜 / ROI -5.69%），recent Δ 引擎 +2.8；同族先用 tradedBlk/主臂；列 backlog。 |
| PF-hhr-033 | top3BundleClusterHoldCircPct | high 59.9 | 9/33.33%/-1.00%/-0.0180B | 2.74 | DROP n=9 / 33.3% 胜 / ROI -1.0%（-0.018B）效应弱，recent Δ +2.74pt，big0/top5 0；列 backlog 低优先。 |
| PF-hhr-037 | splitBuyWallets90 | high 3 | 6/16.67%/-15.23%/-0.1828B | 2.66 | thin_sample(n=6) 但数据干净：DROP 6 回合 16.7% 胜 / ROI -15.23% / -0.183B，recent Δ +2.66pt（近2回合 -29.9%），wNeg 4/5，bigWinnerDrop=0/top5Drop=0，阈值≥3 语义自然（≥3 个单钱包拆单≥3笔的拆单钱包），相邻阈值≥4 仍负；列 backlog 备选激进臂（本轮取 4 条正式候选）。机制=多钱包机器式拆单买盘（非散户自然承接），与 HHR 散户共识理念相悖。 |
| PF-hhr-044 | trendRecentDownCount | high 3 | 7/14.29%/-12.52%/-0.1752B | 2.01 | low_variance + 极端尾（值=3 为最大档，n=7，14.3% 胜 / ROI -12.52% / -0.175B，wNeg 4/4，recent Δ +2.01pt，big 0/top5 0，T1/T2+ 均负）——机制可解释（近端趋势连续3步下跌=高点站住形态已破），但样本薄+低方差标 ineligible；列 backlog 交下一轮 A/B。 |
| PF-hhr-045 | trendRecentDownRatio | high 0.75 | 7/14.29%/-12.52%/-0.1752B | 2.01 | 与 trendRecentDownCount 同源（0.75=3/4 步下跌），数值重复（n=7 -12.52%）；列 backlog 留档，不另立候选。 |
| PF-hhr-049 | burstWaveBuyN | high 43 | 11/45.45%/-7.18%/-0.1579B | 1.32 | 与 burstWaveBuyBnb 同族（当前 burst 波买入笔数≥43）：DROP n=11 / 45.5% 胜 / ROI -7.2% / -0.158B，big 0/top5 0，w1/w3 DROP 为正；区分度弱于 burstWaveBuyBnb（n=7 ROI -17.2%），列 backlog（若 buyBnb 臂 A/B 通过则无需重复）。 |
| PF-hhr-062 | tradesNetBuyRatioLongWin | high 65.05 | 7/42.86%/-5.68%/-0.0795B | 1.59 | DROP n=7 / 42.9% 胜 / ROI -5.68% / -0.080B，wNeg 4/5，recent Δ +1.59pt，big0/top5 0；样本小、机制存疑（净买比高反而差），列 backlog 低优先。 |
| PF-hhr-064 | machineNetBuy180 | high 0.3061 | 13/30.77%/-7.29%/-0.1896B | 0.35 | DROP n=13 / 30.8% 胜 / ROI -7.29% / -0.190B，wNeg 4/4，recent Δ 引擎 +0.35pt；但 T1 DROP 为正 +1.84%、仅 T2+ -17.95%；且同键臂 high_hold_machine_net_buy 已于 T345 因 machine roster v2 高端转正而退役；需新证据，列 backlog。 |

### 3.3 重点降级/排除（cliff、右尾误伤、近期退化、覆盖不足）

| 因子 | 方向/阈值 | DROP ROI/净额 | 降级/排除理由 |
|---|---|---:|---|
| exactRoundTripWalletSharePct | high 50.53 | -2.18% / -0.0697B | 近期窗口退化：recent ΔROI -0.84（近期 DROP +8.6%）；rejected（recent_window_regression）。 |
| launchToFirstBigBuy08Sec | high 132 | -7.96% / -0.2546B | 近期窗口退化：recent ΔROI 引擎 -0.20（w1 DROP +6.35% 为正 / w0 无 DROP）+ 覆盖 71.6%；rejected（recent_window_regression）。 |
| legMaxGapSec | low 3 | -2.45% / -0.1078B | 右尾误伤：bigWinnerDrop=1（滚雪球 ROI +130.5% 落入 DROP/仅 2s gap）；且与现役 high_hold_long_gap（maxTickGapSec 断档族）语义需查重；rejected。 |
| maxBlockRisePct | high 53.52 | -12.99% / -0.2078B | 阈值 cliff：thr 53.52 紧贴大赢家 QARC(51.50, ROI +133.9%)，另有 ALM 47.62(+101.4%)、暴力雪球 44.25(+135.9%) 在近邻；thr 50→53.52 DROP ROI 由 +3.3% 翻 -13.0%、bigWinnerDrop 1→0；机制成立但阈值不可靠，列 backlog（非正式候选）。 |
| maxBlockBuyCircPct | high 25.2 | -3.26% / -0.1240B | 阈值 cliff：thr 25.2 紧贴大赢家 CHAINWORKS(24.6,+276.1%)、分U分麻(24.2,+129.5%)、暴力雪球(22.9,+135.9%)；thr22→25.2 DROP ROI +18.1%→-3.3%；w1/w4 DROP 为正(+9.7%/+8.1%)；列 backlog/rejected。 |
| actAvgTradeBnb | high 0.2463 | -9.62% / -0.1539B | 阈值 cliff：thr 0.2463 紧贴大赢家 AYKANYSH(0.2452, ROI +350.1%)（差 0.0011）；0.24→0.2463 bigWinnerDrop 1→0、DROP ROI +30.3%→-9.6%；虽机制（平均单笔大=非散户）可解释且 wNeg 5/5，但阈值 cliff 过高不改正式候选，列 backlog 需更宽阈值/证据门。 |
| buyCount60s | low 3 | -3.84% / -0.0922B | 统计方向为正（ΔROI 3.8pt / recent 1.82pt / DROP n=12 ROI -3.84%）但未达本轮优先/机制/阈值稳健性审查；rejected 留档 |
| machineNetBuy180 | low -0.9908 | -25.32% / -0.0506B | 覆盖低(100%) / DROP 样本不足(n=1)，in-sample 噪声；不立项 |
| buyVolumeBnbExSybil | low 3.8117864244475594 | -8.40% / -0.0840B | 统计方向为正（ΔROI 1.7pt / recent 1.43pt / DROP n=5 ROI -8.4%）但未达本轮优先/机制/阈值稳健性审查；rejected 留档 |
| burstWaveSellBnb | high 2.9033930179889724 | -11.06% / -0.1990B | 阈值 cliff：thr 2.903 距大赢家 CHAINWORKS(2.538,+276.1%) 仅 14%，thr2→2.903 DROP ROI +15.4%→-11.1%；与 burstWaveBuyBnb 同族，优先买侧臂；列 backlog。 |
| actTotalBnb60s | high 3.7931021601244894 | -9.40% / -0.1316B | 阈值 cliff：thr 3.793 紧贴大赢家 ISO13133(3.531,+371.4%)、黑羊(3.514,+331.0%)；thr3.5→3.793 DROP ROI +70.7%→-9.4%；与已落 P2（actTotalBnb90s>=6.7491）同族，列 backlog/rejected。 |
| priceMa60SlopePct | high 13.32 | -11.53% / -0.1845B | 阈值 cliff：thr 13.32 距大赢家 ISO13133(13.29, ROI +371.4%) 仅 0.03，下调即误伤 top1 大赢家；且现役 high_hold_ma60_deep_fall 已拦低侧 < -15（双尾截断需审中间段）；风险过高，列 backlog/rejected。 |
| lifetimeBuyVolumeBnb | high 14.3451641377674 | -0.90% / -0.0414B | 右尾误伤：bigWinnerDrop=2；rejected。 |
| riseLegTailJumpSharePct | high 83.39 | -8.98% / -0.2695B | 近期窗口退化：recent ΔROI -0.46（近期 DROP +7.5%）；rejected（recent_window_regression）。 |
| buyVolumeBnb | low 4.156237604357574 | -14.50% / -0.0870B | 统计方向为正（ΔROI 1.18pt / recent 0.71pt / DROP n=3 ROI -14.5%）但未达本轮优先/机制/阈值稳健性审查；rejected 留档 |

### 3.4 非因子门臂思路（卖侧/额度/结构/新键）

- **LA-hhr-1**（sell_leg_config / backlog）：卖侧：HHR 主负离场下跌止损A/B（42+3 回合）调参/提前离场评估。卖侧专项交 loop-sell-analyst；downtrendStopA 内赢家与输家混合（13 胜 +0.571B vs 29 负 -1.139B），静态不能证明调参会净增，需逐秒路径重放；买侧门控（本文件 4 候选）先行。 → 交 loop-sell-analyst 评估；本类型不直接提卖腿 A/B 提案。
- **LA-hhr-2**（sell_leg_config / rejected）：卖侧：HHR 利润回吐/锁利离场观察（无证据支持改卖腿）。静态证据不支持卖侧改动：回吐小且不影响亏损主导结构（downtrendStopA/入场结构）；改动有伤毕业右尾风险。 → 不立项。
- **LA-hhr-3**（criterion_change / rejected）：HHR 重触发（T2+）限买/降额。repeated-trigger-not-rollback 红线 + 数据非单调（砍 T2+ 会丢 T3 19.63% / T5 3 回合 +0.755B / T7 +0.205B）。 → 不立项；如需降敞口用卡牌额度 cardQuota 而非触发配额回退。
- **LA-hhr-4**（policy_change / candidate）：【额度激进选项】high_hold_retail cardQuota 1 → 0.5（半额）供 A/B/实盘配置决策。额度激进选项（非门控代码提案）：近期 ROI 4.74%<15%、w0 负、右尾缺席；全窗正且毕业右尾可观→不轻率停用，半额 0.5 是最直接的降敞口选项；与四条门控候选可并行由 Boss 决策。 → 交 loop-lead next-strategy / Boss 裁定是否配置 cardQuota=0.5；不作为代码单变量 A/B 提案（缩放不改变 ROI%）。
- **LA-hhr-5**（policy_change / backlog）：四条激进门臂单独通过 A/B 后的联合拦截投影（仅预测，不可叠加为单个提案）。仅静态联合投影，含 4 条独立假设；须各自 A/B 通过后再组合验证，不得跳步/叠加。 → 留作组合预期；Lead 按单臂 A/B 结果决定组合或 next-strategy。
- **LA-hhr-6**（gate_arm / rejected）：强化已落 P1/P2 闸门阈值（收紧）——数据反向，不落。数据反向：已落 P1/P2 之外的剩余票收紧区间为正收益；不强化。 → 不立项；保留现行 P1/P2 线。
- **LA-hhr-7**（new_factor_code / backlog）：若既有键门臂 A/B 全部失败后的新因子备选（新 FA 键）。零新 FA 键优先；新键需额外机制证据、计算口径与单测白名单，本轮不立项。 → 先跑 4 条候选 A/B；全部否后再评估新键。
- **LA-hhr-8**（gate_arm / rejected）：「高 ΔROI 但 DROP 组本身正收益」的非弱腿过滤——剔除只会降总收益。DROP 组净额非负（不是弱腿），directionEligible=false。 → 不立项。
- **LA-hhr-9**（policy_change / rejected）：HHR 停用/暂停（active:false）——不建议轻率停用，仅作极端备选。全窗正且右尾重要；用户明确不轻率停用；先用门控与半额额度。 → 不立项停用；观察下轮五窗与门控 A/B 结果。

### 3.5 improvementIdeas 统计
- 总数 207：candidate 5 / backlog 14 / rejected 188；kind 分布：{'gate_arm': 200, 'sell_leg_config': 2, 'criterion_change': 1, 'policy_change': 3, 'new_factor_code': 1}。
- 所有 198 个 directionEligible 因子方向 + 9 条非因子/结构思路（卖侧 2 / 触发序 1 / 额度 1 / 联合投影 1 / 强化既有臂 1 / 新键 1 / 非弱腿 1 / 停用备选 1）全留痕。

## 4. 额度激进选项与联合投影

- **额度选项 LA-hhr-4**：`config.pointTypes.cardQuota.high_hold_retail = 0.5`（半额）。依据：全窗正（102 回合 52.94%/ROI 24.72%/+5.042B）但近期 ROI 4.74%<15%、w0 -0.56%、右尾依赖旧窗毕业；非 big 91 回合 ROI +1.63%。按 Lead「前期好近窗差→半额」规则；不轻率停用 active，交 Lead next-strategy / Boss 裁定。
- **四条候选联合静态投影（仅预测，禁止叠加为单一提案）**：DROP 41 回合 22.0% 胜 / ROI -11.5% / -0.942B；KEEP 61 回合 73.8% 胜 / ROI 49.0% / +5.984B；近期 KEEP 18 回合 61.1% 胜 / ROI 12.7% / +0.457B；大赢家/前 5 误伤 0。单变量逐个 A/B 通过后再由 Lead 决定组合。

## 5. Notes & Lessons

- 【类型状态】PT284/FP142 五窗基线：102 回合 / 54 胜 / 52.94% / ROI 24.72% / +5.0421B（成本 20.4B）；近期 w0/w1 28 回合 / 50.00% / ROI 4.74% / +0.2652B（w0 13/-0.56%，w1 15/+9.33%）；weak 原因=recent(w0/w1) roiPct 4.74 < 15；recentWeak=true，thinSample=false。
- 【交易理念】高点站住散户票：tokenAgeSec>=180 且 180s 最低市值≥10BNB、成交/持有人站住，famous/smart 至少一方曾买，排除快拉/首块扫筹/下跌中接刀；核心是“拉升后长时间站住高位、散户高认可度”，赚慢热票的毕业/延续右尾（graduation 6 回合 +3.503B）。对手方=借高位派发的早盘获利盘/做市方；买点若由大单脉冲/爆量波拉起、或开盘无承接/无核心持有人托底，高位站不住，易被下跌止损A/B截断。
- 【全因子审计】totalFactorKeys=360；scannedKeyCount=317；excludedKeyCount=43（constant_value 25 / observation_only 14 / excluded_key 4）；directionEligible 198 侧（低 67 / 高 131，166 键）；factorSummaries=317；candidatesTotalBeforeLimit=343；candidatesTruncated=true 已用 factorSummaries 全量覆盖；factorReview 317 键逐键 verdict（candidate 4 / no_signal 151 / rejected 162，精确计数见文件）与 excludedFactors 43 条。
- 【未入选/降级说明】①cliff（阈值贴近大赢家/正收益邻居）降级：maxBlockRisePct 53.52(QARC 51.5)、priceMa60SlopePct 13.32(ISO13133 13.29)、actAvgTradeBnb 0.2463(AYKANYSH 0.2452)、maxBlockBuyCircPct 25.2(CHAINWORKS 24.6)、actTotalBnb60s 3.793(ISO 3.53/黑羊 3.51)、burstWaveSellBnb 2.903(CHAINWORKS 2.538)；②覆盖不足 71.6%+cliff：tradedBlkCountSinceFirstBigBuy08（29/102 null fail-open 正收益 +21.65%）等 4 个 SinceFirstBigBuy08 键；③右尾误伤：legMaxGapSec(big1 滚雪球)、buyCount60s(big1)、buyVolumeBnbExSybil/buyVolumeBnb/lifetimeBuyVolumeBnb(big2)、buyAmountCoreCount(QARC)、等；④近期窗口退化：launchToFirstBigBuy08Sec/riseLegTailJumpSharePct/exactRoundTripWalletSharePct/dumpingBuyerLastSellSec/launchBuyBundleDominancePct/actSellers/trendSlope；⑤台账已否证/退役：maxBlockBuyBnb(T317续四)、machineNetBuy180(T345 退役臂，且 T1 DROP 正)、top2HolderCircPct 历史 T106 caution 已在候选 risk 披露；⑥DROP 组本身正收益非弱腿：trendDrawdownFromWindowHigh/buyCountRatioPct 高侧/surgeStartSec 等（见 LA-hhr-8）。
- 【近期亏损归因】w0 13 回合 -0.56%（6 胜均值赢 +22.87%/亏 -20.65%）；w1 15 回合 +9.33%；近期 14 个亏损回合 -0.4726B；四门臂覆盖 7/14（牛哞王/嗅嗅/孤独小人/INUTILITY/三羊开泰/e/opt/GALAXYCOIN）；未覆盖 7 个中 5 个落在 backlog/ cliff 键（币圈不打羊 maxBlockRisePct75.72、羊羊得亿 tradedBlk38、发财羊 maxBlockRisePct69.34/tradedBlk34、Hooke、CLAUDE），2 个（羊光大道/QFLAP）当前无候选。
- 【卖侧观察】主负 downtrendStopA 42 回合 -0.568B 但内含 13 胜 +0.571B（净 -0.568B）；downtrendStopB 3 回合 0 胜 -0.114B；回吐仅 5 回合且全部盈利，0 回合曾正终亏；卖侧调参交 loop-sell-analyst（LA-hhr-1），本类型不直接提卖侧 A/B；首选买点门控替代。
- 【额度激进选项】high_hold_retail 全窗正但近期 ROI 4.74%<15%、w0 负、右尾依赖旧窗毕业；按 Lead next-strategy 规则「前期好近窗差→半额」，建议由 Lead/Boss 评估 cardQuota.high_hold_retail=0.5（LA-hhr-4；不改代码/包/库，不轻率停用 active）；额度缩放不改变 ROI%，不能替代门控 A/B。
- 【联合投影】四候选单独通过 A/B 后的静态并集：DROP 41 回合 22.0%/-11.5%/-0.942B，KEEP 61 回合 73.8%/+49.0%/+5.984B；近期 KEEP 18 回合 61.1%/+12.7%/+0.457B；大赢家/前5误伤 0；仅预测，不得合并为多变量单一提案（不叠多变量红线）。
- 【证据口径】本 findings 基线回合来自 182 只读抽取 /tmp/hhr_audit_1355.cjs（脚本用完已删/副本不残留），五窗实验 id：w0 b79cff33… / w1 f7760dd4… / w2 a0e94096… / w3 158bebaf… / w4 434f6cae…；逐窗与 analysis.json 逐位对账一致；静态证据仅线索，所有门/阈值必须引擎五窗 A/B + 完整性三条全 0。

### Lessons

- HHR 这类右尾依赖型（毕业 6 回合占净额 69.5%，非 big 91 回合 ROI +1.63%）在近期无毕业窗里，强力门控应优先选「全窗/近期/逐窗/T1/T2+ 全负 + bigWinnerDrop=0/top5Drop=0 + 覆盖率 100%」的因子：本轮 anchor15sMaxBuyBnb / firstBlockBuyShare / top2HolderCircPct / burstWaveBuyBnb 四条；同等 ΔROI 但阈值贴近大赢家的键（maxBlockRisePct 53.52 vs QARC 51.5、priceMa60SlopePct 13.32 vs ISO 13.29、actAvgTradeBnb 0.2463 vs AYKANYSH 0.2452）必须按 cliff 降级，不能仅看 bigWinnerDrop=0 就被扫描阈值骗进正式候选。
- 扫描 top 候选里的 SinceFirstBigBuy08 家族（tradedBlkCount/tradesPerSec/buyVolume/launchTo/tokenAge）本轮覆盖 71.6%（29/102 null 且 null 组 ROI +21.65% 正收益）：实盘 fail-open 会保留这 29 个正收益回合，静态 KEEP 的非 null 口径会高估效果，且 tradedBlkCount<=41 阈值紧贴大赢家 ISO13133(42,+371%)；此类键须单列 null 组统计并降 backlog/证据门后再评。
- HHR 近期亏损拆解：downtrendStopA 42 回合内 13 胜 +0.571B 与 29 负 -1.139B 混合，简单收紧卖腿无静态净增证据；优先用买点门控剔除「大单脉冲(anchor15sMaxBuyBnb 高)/首窗冷启动(firstBlockBuyShare 低)/单波爆量(burstWaveBuyBnb 高)/无核心持有人(top2HolderCircPct 低)」等可事前识别结构；卖侧/回吐观察交卖侧专项，不混变量。

完整结构化产物：`strategy-loop-runs/loop-20261220-1355Z/findings/pointtype-high_hold_retail.json`（含 factorReview 317 / excludedFactors 43 / improvementIdeas 207 / candidates 4）。
