# 金狗误伤与漏买深度分析（loop-20261220-1355Z）

- runId：`loop-20261220-1355Z`；agent：`loop-golden-dog-analyst`；生成时间：`2026-12-20T14:31:06.602515Z`；状态：`ok`
- 基线：**PT284 / FP142 / SPT6 / 主包 trading-standard-v1 v175**（commit `e1b9d2bc`，182 隔离工作树 `/home/ubuntu/richer-js-loop-1355`）；有效激活 8 类：`market_maker_rhythm_pit, mm_early_organic_momentum, high_momentum_cool_turnover, market_maker_regular_pit, mm_early_confirm, market_maker_late_pit, high_hold_retail, normal`。
- 基线实验：w0 `b79cff33-fd14-493b-8830-4cfac5e6bb58`（12-18~12-20）、w1 `f7760dd4-c5ea-4683-ae83-566bafd6dcb2`（12-16~12-18）；其余五窗基线 w2 `a0e94096-ef56-490d-a174-0ff9ed880a52`、w3 `158bebaf-cb1b-48e7-8696-4d9622dd52a7`、w4 `434f6cae-b323-46cf-80cb-0aeafd2f0f33`。
- 金狗配置：`minGain=500%`、`excludeCat=wash,high_mcap_wash,pump_dump`、`--deep`；182 只读命令：`node scripts/golden-dog-miss/run.mjs --exp <id> --min-gain 500 --exclude-cat wash,high_mcap_wash,pump_dump --deep`（未用 `--window`；买腿已按实验有效激活类型过滤=7/11 腿，未激活 P21/P22/P23/P32 专属腿不参与重放）。
- 数据结构：`findings/golden-dog.json`（全量机读）、`findings/golden-dog-mis-injury.json/md`（误伤专节同步版）、`golden-dog-w0/`、`golden-dog-w1/`、`golden-block-w0/w1.json`、`golden-shapes-w0/w1.json`、`audit/audit-1355-w*.jsonl.gz`（五窗全信号审计，5,820 BUY signals）、`audit/series-w0/w1.json.gz`（金狗全生命周期可靠 ticks）、`audit/trades-w0/w1.json`、`audit/sells-w0/w1.json`。

## 0. 结论速览

- **金狗总数与分桶**：w0 58 只 → **A 11 / B 32 / C 0 / D3 15 / D4 0**；w1 81 只 → **A 18 / B 39 / C 0 / D3 24 / D4 0**；合计 **139 只（A 29 / B 71 / C 0 / D3 39 / D4 0）**。C=0、D4=0，无未决桶；w1 单票深挖失败（美祥善 `0x045556c6...`）已 `--only` 重试成功（tickCount=139、replayHits=[] → D3），并把 `replayError` 清除后重跑 golden-block-w1 / golden-shapes-w1。
- **与上一轮（1130Z，PT282/FP141）diff**：金狗宇宙完全一致（w0 58 / w1 81 / 合计 139，无新增/丢失；六形态样本 76/24/20/10/8/1 不变）；PT284/FP142 新增 T432 的 5 条臂（HHR：`high_hold_sell_tick_heavy`、`high_hold_act90_heavy`；regular：`mm_reg_blk_net_buy_weak`、`mm_reg_act15s_overheated`、`mm_reg_post_gap_buy_thin`）精确使 **2 只 A→B**：w0 `WAJ` `0x94d4cc45…7777`（fast_ladder；新增做市系臂拦下原成交 regular_pit 信号）、w1 `NPC` `0x83c4686c…ffff`（fast_ladder；新增 HHR 两臂拦下原成交 HHR 信号）；**A 31→29、B 69→71、D3 39 不变**；形态桶变化集中在 fast_ladder（A 7→5 / B 9→11）。
- **B 桶主拒**：71 只全部经统一因子门层（`primaryGate=fp`），无 AF/cheat/BP 主拒；B 信号主拒臂 TOP：`high_hold_60s_band` 100 信号/48 票（primary 40 票/sole 6 票）、`high_hold_peak_dry` 53/28（primary 28/sole 6）、`mm_reg_act15s_overheated` 63/27（primary 0/sole 0）、`high_hold_sell_tick_heavy` 62/25（primary 1/sole 0）、`high_hold_act90_heavy` 42/24（primary 0/sole 0）、`high_hold_ma60_deep_fall` 39/24（primary 4/sole 0）、`high_hold_holder_shrink` 42/22、`mm_reg_blk_net_buy_weak` 38/22、`high_hold_mean180_premium` 32/21、`mm_holder_recent4_weak` 24/18、`mm_big_block_buy` 40/17、`high_hold_thin_turnover` 20/15（primary 7/sole 2）。B 桶全部 71 只均逐只列出（见 §1.2）。
- **逐臂评估**：45 条拦住金狗 B 桶的臂全部给出 verdict；**仅 `high_hold_peak_dry=exempt_candidate`（G-P-20261220-4：阈值 8→5）**、`high_hold_gap90`/`high_hold_thin_turnover=needs_evidence`（G-P-20261220-3/5 thin 复核）、其余 42 条 `keep`；无 `remove_candidate`。
- **误伤修改提案**：
  - **G-P-20261220-4（推荐 A/B）**：`high_hold_peak_dry` `postPeakLiqPct` 阈值 **8→5**（豁免 (5,8]，保留 0~5 干涸带）。182 五窗全信号静态：放行 sole **26 信号/21 票**，hyp300 **+1.3835 BNB**（ROI 26.61%），**ex-top1 ROI +9.27% / ex-top2 +6.11%**，胜率 61.54%，中位 ret300 +11.93%；金狗 sole 放行 **Fsoul（w0，ret300 +25.5%，MFE600 +148.2%，entryVsAth −61.1%）/ 串子（w1，ret300 −5.0%，MFE600 +51.1%，entryVsAth −80.2%）**；any 放行 240 信号/145 票（ex-top2 ROI +2.06%，金狗 12 票）。风险：w2 主导（+1.286B）、w1/w4 小负、同臂 8→4（GD-P-1）曾被 A/B 否决，须五窗引擎 A/B。
  - **G-P-20261220-3（续评，thin/backlog）**：`high_hold_gap90` 阈值 **90→180s**。any 放行 234 信号/99 票（hyp300 +1.845B，ex-top2 ROI +2.56%），金狗 未央央（w1，ret300 +63.6%，MFE600 +118.6%，entryVsAth −73.1%）放行；但 sole 仅 17 信号/16 票（hyp +0.336B，ex-top2 ROI −2.64%），w0/w3 负，且与 T405 实盘回合静态证据冲突 → 仅作 thin 复核。
  - **G-P-20261220-5（thin/backlog）**：`high_hold_thin_turnover` 最低市值 **12→20 BNB**。any 放行 132 信号/102 票（ex-top2 ROI +2.76%，金狗 8 票），sole 放行 17 信号/14 票但 ex-top2 ROI −3.53%；金狗 sole 燃烧羊2027（w0，ret300 +23.2%，MFE600 +23.2%，entryVsAth −80.2%）、美善祥（w1，ret300 −8.4%，MFE600 +20.8%，entryVsAth −86.4%，500% 在 95,699s 后）→ 低优先。
  - **上一轮 G-P-1/2/3 结论**：**G-P-20261220-1（giant 3→5）降级不推荐**（本轮 sole 7 hyp+0.533B 但 ex-top1 −4.0% / ex-top2 −40.8%，右尾 Pampuh 单票撑起，w4 −0.077B；any 放行 ex-top2 +2.0% 但 w4 −1.55B）；**G-P-20261220-2（peak_dry 8→6）被 8→5 取代**（sole 8 信号 ex-top2 −6.4%，仅 串子 1 只 sole，金狗 串子 ret300 −37.2%）；**G-P-20261220-3（gap90 90→180）仍 thin 成立**（见上）。
- **已否证方向不重提**：GD-P-1（peak_dry 8→4，(4,8] 宽豁免）五窗 A/B 否决（overall −1.12pt / recent −0.17pt / ADDED 34 只 ROI −1.95%）已写入台账；GD-P-2（ma60 −15→−20）曾试；GD-IP-1~6 既有结论维持。本轮 G-P-4 是更窄的 8→5，排除 4~5 干涸带；若 skeptic/A/B 认为不可分，应关闭。
- **新形态与不立项**：六形态（pullback_relaunch 76 / instant_spike 24 / fast_ladder 20 / steady_climb 10 / slow_heat 8 / choppy_wave 1）与上一轮分布一致；**六形态全部不立项**（五门槛矩阵均仅「金狗漏放严重度」为真，业务可理解性/数据支持/初步收益/盈利来源均不成立，详见 §5）。D3 39 只细分：低活跃长尾 17（慢热 6 + 低活回调 11）/ 高活跃急拉阶梯 10 / 中高活跃回调 8 / 中高活跃稳步 4；`replayHits=[]`。
- **A 桶（能召回）金狗 29 只**：实际成交等权 ROI **+70.04%**、胜率 **65.52%**（19/29）、ex-top1 ROI 64.45%、ex-top2 ROI 58.93%；按 pnl 分 real_capture 15 / sell_leg_truncated 7 / failed_stop_loss_reversal 7；entryVsAth 中位约 **−80%**、MFE 中位 ~200%、exitLeg 以 尖刺上涨/毕业/收益100%/高点回撤锁利 为主。**金狗是事后 ATH 正样本，不是买入后可达收益**：放行金狗仍必须逐只看 entryVsAthPct/MFE/exitLeg/postExitToPeakSec。

## 1. 金狗分桶与逐只不能买详细原因

### 1.0 分桶汇总

| 窗口 | 实验 ID | 金狗总数 | A 已买 | B 有信号被门链拒 | C 过门未成交 | D3 零信号无腿命中 | D4 重放命中未成交 | 深挖失败/未决 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| w0 | `b79cff33` | 58 | 11 | 32 | 0 | 15 | 0 | 0 |
| w1 | `f7760dd4` | 81 | 18 | 39 | 0 | 24 | 0 | 0 |
| **合计** | — | **139** | **29** | **71** | **0** | **39** | **0** | **0** |

> 口径：A=已买入（bought/exited/sold）；B=有 BUY 信号且全部被统一门链拦截；C=过门未成交（本轮 0）；D3=零 BUY 信号且 7 条有效激活买腿 condition 重放零命中；D4=重放命中但未触发（本轮 0，且 D4 仅按基线当前有效激活类型内买腿判定）。

### 1.1 拦截臂条件表达式 / 阈值速查（逐信号拦截值见 1.2/JSON）

| 臂 | 家族 | 类别 | 条件表达式/阈值 |
|---|---|---|---|
| `dev_unwound` | dev 弱庄显式激活臂（门控挡住） | participation | devSelfBuySupplyPct>=7.5% ∧（留存比 devHoldSupplyPct/自买 >=50%〔还没走，未来抛压〕∨ devHoldSupplyPct<=1%〔已全卖光，抛压已现〕）——只豁免「卖一部分仍留一部分」的中间区间（0<留存<50%）——激活=policy factorCheckArmActivate |
| `high_hold_60s_band` | HHR 显式激活保护臂（门控挡住） | entry | chg60Pct >= 0 AND chg60Pct <= 15（只放行 60 秒涨幅 ∈ [0,15] 的缓慢抬升；<0 仍在下跌 或 >15 已急拉追高都拒——激活=policy factorCheckArmActivate） |
| `high_hold_act90_heavy` | HHR 显式激活保护臂（门控挡住） | entry | actTotalBnb90s >= 6.7491B（买点前90s买+卖总成交额；HHR已要求30s<=4.5B，90s仍高=放量在30~90s前、最近30s已降温的高位换手；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦） |
| `high_hold_gap90` | HHR 显式激活保护臂（门控挡住） | liquidity | maxTickGapAfter20TradesSec>90s ∧ famousLifetimeBuyBnb<1（空窗开始前累计交易>20 笔后出现 >90s 无成交空窗 ∧ famous 累计买入不足 1.0＝既非前期薄盘、也非高热 famous 票；前期 20 笔内空窗不计 / 键缺席 fail-open——激活=policy factorCheckArmActivate，仅 high_hold_retail） |
| `high_hold_holder_shrink` | HHR 显式激活保护臂（门控挡住） | participation | holdersNow − holdersAtHigh <= -5 或 降幅 <= -10%（买点时刻持币地址数较历史最高价所在秒结束时净减少 ≥5 个钱包 或 降幅 ≥10%——峰后前期持币者派发、新进散户补不满，高位站不住/没有足够用户接；缺证据 fail-open——激活=policy factorCheckArmActivate） |
| `high_hold_long_gap` | HHR 显式激活保护臂（门控挡住） | liquidity | maxTickGapSec>=300s ∧ secSinceLastLongTickGap<600s（全史最长 tick 静默 ≥5 分钟且最近一次 ≥300s 断档结束距买点不足 10 分钟＝活跃度尚未恢复；买入前已恢复交易 ≥10 分钟不拦——激活=policy factorCheckArmActivate） |
| `high_hold_ma60_deep_fall` | HHR 显式激活保护臂（门控挡住） | entry | priceMa60SlopePct < -15%（近 60s 均笔价 vs 前 60s 均笔价涨跌 % < -15%——买点前 1 分钟整体均价仍在深跌，近 5 秒反弹只是下跌途中反抽；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate） |
| `high_hold_mean180_premium` | HHR 显式激活保护臂（门控挡住） | entry | priceVsMean180Pct > 12%（买点价较近 180 秒可靠成交均笔价的升水 >12% → 拒：高过横盘期均笔价 12% 以上=追在站住后再脉冲的顶端——激活=policy factorCheckArmActivate） |
| `high_hold_near_peak_high_cap` | HHR 显式激活保护臂（门控挡住） | entry | marketCap >= 20 ∧ mcapFromPeakPct <= 20%（当前市值 ≥20 BNB ∧ 现价距全史最高价回撤 ≤20%——高市值贴着历史峰顶买＝高点接盘、没有性价比；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate） |
| `high_hold_peak_dry` | HHR 显式激活保护臂（门控挡住） | entry | postPeakLiqPct<=8% ∧ athVsLaunchPct>=100% ∧ relTrades60s<=25（冲高后峰后流动性缩水 ∧ 近 60s 成交稀疏——激活=policy factorCheckArmActivate） |
| `high_hold_sell_tick_heavy` | HHR 显式激活保护臂（门控挡住） | participation | buyCountRatioPct <= 56.71%（全生命周期买笔数÷总成交笔数×100；卖单笔数占比 >=43.29%=卖单偏多/承接弱；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦） |
| `high_hold_thin_roundtrip` | HHR 显式激活保护臂（门控挡住） | anti_cheat | exactRoundTripSellSharePct>=60% ∧ crossWalletExactSellCount>=2 ∧ actAvgTradeBnb / marketAvgTradeBnb10m <= 0.3（卖单中「原数卖回」占比 ≥60% 且跨地址同额配对卖单 ≥2 笔〔原数买回原数卖回=对倒刷量〕∧ 笔均成交额 ≤ 全市场 10 分钟笔均的 30%〔微单撑笔数、金额撑不起线〕——激活=policy factorCheckArmActivate） |
| `high_hold_thin_turnover` | HHR 显式激活保护臂（门控挡住） | liquidity | marketCap >= 12 ∧ actTotalBnb60s / marketCap < 3%（高市值 ≥12 BNB ∧ 近 60 秒成交额不足市值 3%——换手撑不起市值、高价线靠少量成交撑着——激活=policy factorCheckArmActivate） |
| `mm_big_block_buy` | 做市系显式激活保护臂（门控挡住） | entry | maxBlockBuyBnb>=1.35B（单个区块内的买入总额，全史最大——一个块里的大买单把价格顶上去、买点接在拉盘块顶部）——激活=policy factorCheckArmActivate |
| `mm_big_buyer_dumping` | 做市系显式激活保护臂（门控挡住） | dumping | 单笔买入>=1.5B 的钱包在那笔之后又卖出>=2笔 且 最近一笔卖出距今<=10s——激活=policy factorCheckArmActivate |
| `mm_burst_then_dry` | 做市系显式激活保护臂（门控挡住） | entry | maxBlockBuyBnb>=1.41B ∧ postPeakLiqPct<15%（一个区块的买入总额把价格短时顶上去，峰值那一秒之后每一秒的成交额只剩峰值的不到 15%——突拉之后买盘没跟上）——激活=policy factorCheckArmActivate |
| `mm_dev_partial_sell` | 做市系显式激活保护臂（门控挡住） | participation | devSelfBuySupplyPct >= 7.5 ∧ devHoldSupplyPct >= 6 ∧ devHoldSupplyPct > devSelfBuySupplyPct × 50% ∧ devHoldSupplyPct <= devSelfBuySupplyPct × 75% + ε（dev 创建交易自买 ≥7.5% 总供应 ∧ 到买点 dev 当前持仓 ≥6% 总供应 ∧ 已卖出 25%~50% 自买仓、仍留存 50%~75%——庄已开始分批出货且仍握大额抛压=弱庄边拉边出；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，做市系四类型） |
| `mm_double_giant_block` | 做市系显式激活保护臂（门控挡住） | organized | top2BlockBuyBnb>=2.6B（两个最大单块买入额之和，全史）——激活=policy factorCheckArmActivate |
| `mm_early_high_ath` | 早买系共享保护臂（门控挡住） | entry | athVsFloorPct>=150%（历史最高可靠价较发行地板涨幅 >=150%——早买点位已在历史高位/曾冲高回落——激活=policy factorCheckArmActivate） |
| `mm_early_low_exact_sell` | 早买系共享保护臂（门控挡住） | participation | exactRoundTripSellSharePct<20%（卖单中原数卖回笔数占比 <20%——有卖单但极少/没有原数卖回，缺乏原数接盘/纯散卖出货；无卖单 null fail-open——激活=policy factorCheckArmActivate） |
| `mm_exact_roundtrip` | 做市系显式激活保护臂（门控挡住） | anti_cheat | exactRoundTripSellSharePct>=60% ∧ crossWalletExactSellCount>=2（卖单中「原数卖回」占比——卖出 token 量与此前某笔买入 tick 精确相等〔同钱包=原数往返平仓 / 跨地址=同额配对搬运〕——≥60% 且跨地址同额配对卖单 ≥2 笔：买入的筹码又被原数卖回=对倒刷量——激活=policy factorCheckArmActivate） |
| `mm_fast_block_pull` | 做市系显式激活保护臂（门控挡住） | entry | tradedBlkChg10Pct>=50%（最近 10 个有交易的块的区间涨幅——台阶没走几级、价格已经上去一大截，买点在急拉的顶上）——激活=policy factorCheckArmActivate |
| `mm_first_big_buy_blocks` | 做市系显式激活保护臂（门控挡住） | liquidity | tradedBlkCountSinceFirstBigBuy05 < 5 OR tradedBlkCountSinceFirstBigBuy08 < 5（首个大买入块=块买入额 ≥0.5 / 0.8 BNB 的首个块；自该块起有交易块数 <5 的一个成立即拒；两键各自键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm） |
| `mm_first_block_pump_fade` | 做市系显式激活保护臂（门控挡住） | entry | firstBlockRiseFromLaunchPct>=50% ∧ firstBlockBuyAmountSharePct>=25%（首块相对发布价锚已涨 >=50% 且首块买入额占截至买点总买入额 >=25%——首块把价格拉完、之后买盘/流动性衰减——激活=policy factorCheckArmActivate） |
| `mm_giant_buy_block` | 做市系显式激活保护臂（门控挡住） | organized | maxBlockBuyBnb>=3B（单个区块内的买入总额，全史最大）——激活=policy factorCheckArmActivate |
| `mm_heavy_sell_pressure` | 做市系显式激活保护臂（门控挡住） | dumping | blkNetBuyRatioPct<0%（最近 netBuyWinBlocks=20 个块号≈9s (Σ买−Σ卖)/(Σ买+Σ卖)×100，<0=卖额>买额）∧ currentVsLaunchPct>110%（低价≤+110%豁免）——激活=policy factorCheckArmActivate |
| `mm_holder_fast_drawdown_rebound` | 做市系显式激活保护臂（门控挡住） | participation | holderFastDrawdownHit == 1（running-peak 持有者回撤绝对 ≥3 ∧ 回撤跨真实区块 ≤3 ∧ 谷底→首次收回前高(>=peak) ≤4 真实区块且 ≤2000ms ∧ 谷底→收回窗口内最大单块回升 ≥5；块点不足 / 键缺席 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm） |
| `mm_holder_recent4_no_growth` | 做市系显式激活保护臂（门控挡住） | participation | holderRecent4BlockNetChange <= 0（最近 4 个有成交块：最新块持有者数 − 4 块前持有者数 ≤0=买点前 4 块持有者净不增长；不足 5 个块点 / 键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm） |
| `mm_holder_recent4_weak` | 做市系显式激活保护臂（门控挡住） | participation | holderTrendRecent4RiseCount < 3（最近 4 次块间变更中持币数严格上涨步数 ≤2=最近 4 块上涨不足 3 步；不足 5 个块点 / 键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅普通做市币） |
| `mm_holder_stall` | 做市系显式激活保护臂（门控挡住） | participation | holderTrendMedianUp == 0（最近 8 块 ≈4 秒内持有人数中位数没有上升——持有者已停涨/开始退出，庄家停手、接力断了；大涨票的持有人数在买点前必然上升）——激活=policy factorCheckArmActivate |
| `mm_low_block_liquidity` | 做市系显式激活保护臂（门控挡住） | liquidity | blockLiquidityMedBnb <= 0.22B（有交易块成交额中位 ≤0.22 BNB——块数多而单块额度小=零散小单慢磨弱庄）∧ 豁免：buyCountRatioPct>=73.9 ∧ bigBuyersCount>=8（买笔占比高、卖压轻 ∧ 0.19B 级大户 ≥8 在场）——激活=policy factorCheckArmActivate，仅普通做市币 |
| `mm_machine_net_buy_heavy` | 做市系显式激活保护臂（门控挡住） | organized | machineNetBuy180 >= 0.45B（买前 180 秒机器钱包（静态名单 arbitrager/sandwich_bot）净买入额，买 + 卖 −；机器净买过大=短期易被砸/做市方要先洗出去；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦） |
| `mm_micro_bundle_streak` | 做市系显式激活保护臂（门控挡住） | organized | microBundleBlockStreak >= 3（连续 ≥3 个相邻块（块号+1）每块同块 ≥6 个买入钱包 ∧ 该块每钱包买入额中位 ≤0.08 BNB——批量钱包脚本循环小额扫单、买盘非真实散户；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，做市系四类型） |
| `mm_multi_wallet_bundle` | 做市系显式激活保护臂（门控挡住） | participation | bundle4WalletBuyerSharePct>=60% ∧ bundle4WalletPerWalletMedianBnb<0.14（买入钱包中在「同块 >=4 个买入钱包」的块里买过的钱包占比 >=60% ∧ 这些块内每钱包买入额中位 <0.14 BNB——小额多钱包捆绑为主（庄无钱）、缺少独立散户参与；大额捆绑（每钱包买额中位 >=0.14 BNB）豁免；含 fire 所在当前块——激活=policy factorCheckArmActivate） |
| `mm_notorious_holder` | 做市系显式激活保护臂（门控挡住） | famous | notoriousWalletCircPct>=10% ∧ notoriousWalletSupplyPct>=5%（流通与总供应量口径同时过线）——激活=policy factorCheckArmActivate |
| `mm_post_peak_dry` | 做市系显式激活保护臂（门控挡住） | entry | postPeakLiqPct < 16%（峰后流动性比：峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒 ×100 <16%——最大一波流动性过去后买盘枯竭；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm） |
| `mm_pulse_leg` | 做市系显式激活保护臂（门控挡住） | entry | riseConcentrationPct>=98%——腿的涨幅全部落在一个 10 秒桶里；做市币的上涨腿几乎都短于 10 秒，实际判的是「腿起点那一笔是该秒最后一笔：同一秒没人接盘、下一秒才反弹」或一跳型腿——激活=policy factorCheckArmActivate |
| `mm_reg_act15s_overheated` | 做市系显式激活保护臂（门控挡住） | entry | actTotalBnb15s >= 3.9669B（买点前15s买+卖总成交额含最近10s；过高=临近买点成交过热/追高段；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦） |
| `mm_reg_blk_net_buy_weak` | 做市系显式激活保护臂（门控挡住） | dumping | blkNetBuyRatioPct <= 50.59%（最近20块≈9s (Σ买−Σ卖)/(Σ买+Σ卖)×100；净买未明显压过卖盘=做市台阶缺净买接力；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦） |
| `mm_reg_post_gap_buy_thin` | 做市系显式激活保护臂（门控挡住） | entry | legMaxGapSec > 0 AND legPostGapBuyBnb <= 0.594B（当前上涨腿有真实时间空档且断档后累计买入<=0.594B=断档后无买盘接力；无空档证据 fail-open——激活=policy factorCheckArmActivate 显式列出才拦） |
| `mm_tail_quiet` | 做市系显式激活保护臂（门控挡住） | liquidity | tailBuyBnb6s <= 0.99B ∧ prevTickGapBlocks >= 5（买点前最近 6 秒累计买单额 ≤0.99 BNB 连续买盘很薄 ∧ 紧邻买点有空块（上一笔 tick→当前块块差 ≥5＝中间至少空 4 块）——购买力空白 + 空窗断档同时成立（单看买盘额会误杀无空窗票，FP108 五窗 A/B Δ净 −1.3112B）；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate） |
| `mm_thin_main_blocks` | 做市系显式激活保护臂（门控挡住） | organized | launchBuyBundleWaves>=2 ∧ launchBundleWaveMinWallets>=8 ∧ launchBundleWaveMaxWalletBnb<=0.17B（≥2 个前期捆绑波次 ∧ 最早两波次块较小钱包数 ≥8 ∧ 最早两波次块单钱包买入额最大值 ≤0.17 BNB——两个最前期主买波次块都是超多钱包捆绑 × 每钱包超小额（最大值口径：一个大额混着若干超小额不误伤）=穷庄批量小额扫单、拉不起来倾向同块集中砸盘；T391 改每钱包最大值口径取代块总额≤0.79——14 钱包×0.07 块总额 0.99 会越过总额线；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate） |
| `mm_top2_bundle_hold_low` | 做市系显式激活保护臂（门控挡住） | participation | top2BundleClusterHoldCircPct <= 32.3 ∧ famousLifetimeBuyBnb < 1（前两大捆绑簇持仓占流通 ≤32.3% 且 famous 买入不足 1 BNB=涨幅靠少数大捆绑拉起、散户承接不够 → 拒；famous 高热 ≥1 BNB 豁免；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦） |
| `mm_uniform_buy_amount` | 做市系显式激活保护臂（门控挡住） | organized | buyAmountCoreRatio <= 2.2 ∧ buyAmountCoreCount >= 10（核心带=去尘 ≥0.01 且金额 ≥ 中位买额 0.5 倍的买单；核心带最大买额 ÷ 最小买额 ≤2.2 且笔数 ≥10——多钱包分仓统一额度买单全部挤在同一窄区间、没有大额也没有超小额离散=单庄批量分派；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，做市系四类型） |
| `stuffing_gate` | BP 塞单门（代码门）（门控挡住） | organized | 同一区块 ∧ 金额四位小数全等 ∧ ≥8 钱包（BP 门，纯代码） |

### 1.2 B 桶 71 只：逐只金狗不能买详细原因（逐信号 → primaryGate/primaryArm + 全部拦截臂 + 条件阈值/因子实际值 + sole/primary）

> 完整逐信号结构见 `findings/golden-dog.json#bCases` / `#goldenDogBlockDetails`（含 signalId、createdAt、pointType、legId、triggerNo、primaryGate、primaryArm、blockedCount、sole、每个 blockedGate 的 condition 全文+value）。以下按窗口列出每只 B 金狗的全部拦截信号与全部拦截臂/实际值。

#### w0 (2026-12-18T01:30Z~2026-12-20T01:30Z) — B 桶 32 只

##### w0 · ANON (`0xa1496185ccd9618b35531f48a205488a5683ffff`) — 最高涨幅 1,391% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy', 'high_hold_ma60_deep_fall']；sole 可单臂放行=True（sole 臂=['high_hold_60s_band']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band']；soleArms=['high_hold_60s_band']；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy', 'high_hold_ma60_deep_fall']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T14:14:40.05+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 98.85%; `high_hold_mean180_premium`: 较近180s均笔价升水 40.29%; `high_hold_near_peak_high_cap`: 市值 23.61050545197947B｜距峰回撤 2.31%; `high_hold_act90_heavy`: 90s总成交额 15.59540857321599B |
| 2 | 2026-12-18T14:17:30.25+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -20.63%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -22.07% |
| 3 | 2026-12-18T14:19:38.05+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 是 | `high_hold_60s_band`: 60秒涨幅 -14.44% |

##### w0 · WAJ (`0xd4ff7c3292af3868c9c12077481fbb9f20acffff`) — 最高涨幅 1,365% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'high_hold_peak_dry', 'high_hold_mean180_premium']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'high_hold_peak_dry', 'high_hold_mean180_premium']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T04:29:26.6+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -9.92%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -21.49%; `high_hold_act90_heavy`: 90s总成交额 9.737050793290495B |
| 2 | 2026-12-19T04:26:26.15+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.44%｜历史最高较首价 177.73%｜近60s笔数 12; `high_hold_60s_band`: 60秒涨幅 26.27%; `high_hold_mean180_premium`: 较近180s均笔价升水 28.55% |
| 3 | 2026-12-19T04:27:11.15+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 5.95%｜历史最高较首价 208.94%｜近60s笔数 19; `high_hold_60s_band`: 60秒涨幅 30.18%; `high_hold_mean180_premium`: 较近180s均笔价升水 23.3% |

##### w0 · 豆豆 (`0xa7fb28baeaf44d0dbd343a0668076add4a5c7777`) — 最高涨幅 1,182% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_double_giant_block；全部拦截臂=['mm_double_giant_block', 'mm_multi_wallet_bundle', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_fast_block_pull', 'mm_reg_post_gap_buy_thin']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit']；legs=['buy_1_26']；primaryArms=['mm_double_giant_block']；soleArms=[]；全部拦截臂=['mm_double_giant_block', 'mm_multi_wallet_bundle', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_fast_block_pull', 'mm_reg_post_gap_buy_thin']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T07:09:17.6+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.82B; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 87.1%｜每钱包买额中位 0.0685B; `mm_big_block_buy`: 最大单块买额 2.83B; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.6531B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 37.04%; `mm_reg_act15s_overheated`: 15s总成交额 13.072571359230045B |
| 2 | 2026-12-18T07:09:14.45+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.76B; `mm_fast_block_pull`: 近 10 个有交易块涨幅 55.45%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 85.45%｜每钱包买额中位 0.0694B; `mm_big_block_buy`: 最大单块买额 2.83B; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.6531B; `mm_reg_act15s_overheated`: 15s总成交额 10.26382611049643B; `mm_reg_post_gap_buy_thin`: 空档后买入 0.0496B（空档 2s） |
| 3 | 2026-12-18T07:09:10.4+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.76B; `mm_fast_block_pull`: 近 10 个有交易块涨幅 156.55%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 91.67%｜每钱包买额中位 0.0713B; `mm_big_block_buy`: 最大单块买额 2.83B; `mm_reg_act15s_overheated`: 15s总成交额 6.483402819538418B |

##### w0 · goat (`0x91acc7cf552ca9b435c166bda41d81a3a2e37777`) — 最高涨幅 1,155% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 1 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_heavy_sell_pressure；全部拦截臂=['mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_burst_then_dry', 'mm_multi_wallet_bundle', 'mm_big_block_buy', 'mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 1 / 被拦信号 1；pointTypes=['market_maker_regular_pit']；legs=['buy_1_26']；primaryArms=['mm_heavy_sell_pressure']；soleArms=[]；全部拦截臂=['mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_burst_then_dry', 'mm_multi_wallet_bundle', 'mm_big_block_buy', 'mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T00:02:40.5+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-25.41% 买点价较发行价284.32%; `mm_giant_buy_block`: 最大单块买额7.03B; `mm_double_giant_block`: 两最大块买额和9.08B; `mm_burst_then_dry`: 最大单块买额 7.03B｜峰后流动性比 1.63%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 70.94%｜每钱包买额中位 0.1287B; `mm_big_block_buy`: 最大单块买额 7.03B; `mm_low_block_liquidity`: 块成交额中位 0.1287B｜买笔占比 63.05%｜0.19B级买家 36; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -25.41%; `mm_reg_act15s_overheated`: 15s总成交额 5.2262938831992924B |

##### w0 · Pampuh (`0x6c06a8122ee5c637914028b349d60bea0dd87777`) — 最高涨幅 1,121% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 5 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_heavy_sell_pressure；全部拦截臂=['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_holder_recent4_no_growth', 'mm_multi_wallet_bundle']；sole 可单臂放行=True（sole 臂=['mm_giant_buy_block']）。
- 信号数 5 / 被拦信号 5；pointTypes=['market_maker_regular_pit', 'high_momentum_cool_turnover', 'mm_early_organic_momentum']；legs=['buy_1_26', 'buy_5_24', 'buy_6_25']；primaryArms=['mm_heavy_sell_pressure', 'mm_giant_buy_block']；soleArms=['mm_giant_buy_block']；全部拦截臂=['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_holder_recent4_no_growth', 'mm_multi_wallet_bundle']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T15:10:37.9+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-21.59% 买点价较发行价212.77%; `mm_notorious_holder`: 臭名钱包合计持仓占流通26.308700758595783% 占供应量15.318004791788756%; `mm_giant_buy_block`: 最大单块买额3.09B; `mm_double_giant_block`: 两最大块买额和4.08B; `mm_burst_then_dry`: 最大单块买额 3.09B｜峰后流动性比 14.74%; `mm_holder_stall`: 持有人数中位数 未上升; `mm_big_block_buy`: 最大单块买额 3.09B; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -21.59%; `mm_reg_act15s_overheated`: 15s总成交额 13.199606437529312B |
| 2 | 2026-12-18T15:10:34.3+00:00 | high_momentum_cool_turnover / buy_6_25 (T1) | fp / `mm_giant_buy_block` | 否 | `mm_giant_buy_block`: 最大单块买额3.09B; `mm_holder_recent4_no_growth`: 最近4块持有者净变化 0 |
| 3 | 2026-12-18T15:10:41.05+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-20.09% 买点价较发行价162.05%; `mm_notorious_holder`: 臭名钱包合计持仓占流通13.890337123809978% 占供应量7.917590769734227%; `mm_giant_buy_block`: 最大单块买额3.09B; `mm_double_giant_block`: 两最大块买额和4.08B; `mm_holder_stall`: 持有人数中位数 未上升; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 60.38%｜每钱包买额中位 0.1229B; `mm_big_block_buy`: 最大单块买额 3.09B; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -20.09%; `mm_reg_act15s_overheated`: 15s总成交额 11.546239817549859B |
| 4 | 2026-12-18T15:10:31.15+00:00 | mm_early_organic_momentum / buy_5_24 (T1) | fp / `mm_giant_buy_block` | 是 | `mm_giant_buy_block`: 最大单块买额3.09B |
| 5 | 2026-12-18T15:10:45.55+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-10.61% 买点价较发行价171.42%; `mm_notorious_holder`: 臭名钱包合计持仓占流通13.605871958840046% 占供应量7.917590769734227%; `mm_giant_buy_block`: 最大单块买额3.09B; `mm_double_giant_block`: 两最大块买额和4.08B; `mm_burst_then_dry`: 最大单块买额 3.09B｜峰后流动性比 13.3%; `mm_big_block_buy`: 最大单块买额 3.09B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -10.61%; `mm_reg_act15s_overheated`: 15s总成交额 9.281610215411746B |

##### w0 · 回首羊 (`0x2cb3259147c06e9a10d408e009875ad0cf5c7777`) — 最高涨幅 1,110% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_pulse_leg；全部拦截臂=['mm_pulse_leg', 'mm_reg_act15s_overheated', 'mm_tail_quiet', 'mm_reg_post_gap_buy_thin']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit']；legs=['buy_1_26']；primaryArms=['mm_pulse_leg', 'mm_tail_quiet']；soleArms=[]；全部拦截臂=['mm_pulse_leg', 'mm_reg_act15s_overheated', 'mm_tail_quiet', 'mm_reg_post_gap_buy_thin']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T04:40:47.75+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_reg_act15s_overheated`: 15s总成交额 5.171499824999758B |
| 2 | 2026-12-18T04:40:30.2+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_tail_quiet` | 否 | `mm_tail_quiet`: 近6s买盘 0.7599B｜近4s买盘 0.0494B｜末块间隔 7块/4s; `mm_reg_post_gap_buy_thin`: 空档后买入 0.0494B（空档 4s） |
| 3 | 2026-12-18T04:40:24.8+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_reg_act15s_overheated`: 15s总成交额 4.091987096297186B |

##### w0 · Bridge (`0x18796ebfd6598b1f04938a8c33706ca88cf07777`) — 最高涨幅 1,049% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_peak_dry']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_peak_dry']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T07:47:19.05+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 23.13%; `high_hold_mean180_premium`: 较近180s均笔价升水 30.12% |
| 2 | 2026-12-19T07:46:19.65+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 48.72%; `high_hold_mean180_premium`: 较近180s均笔价升水 15.63% |
| 3 | 2026-12-19T07:45:49.5+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.6%｜历史最高较首价 401.03%｜近60s笔数 22; `high_hold_60s_band`: 60秒涨幅 -3.04% |

##### w0 · CHEPE (`0x89a2b755de7dd7a4623e7da16d412bab83e17777`) — 最高涨幅 1,032% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_peak_dry', 'high_hold_near_peak_high_cap']；sole 可单臂放行=True（sole 臂=['high_hold_peak_dry']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_peak_dry']；soleArms=['high_hold_peak_dry']；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_peak_dry', 'high_hold_near_peak_high_cap']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T16:25:07.15+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 30.85%; `high_hold_mean180_premium`: 较近180s均笔价升水 15.94% |
| 2 | 2026-12-18T16:26:41.2+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 是 | `high_hold_peak_dry`: 峰后流动性比 4.14%｜历史最高较首价 177.64%｜近60s笔数 10 |
| 3 | 2026-12-18T16:27:12.7+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4.14%｜历史最高较首价 216.94%｜近60s笔数 12; `high_hold_60s_band`: 60秒涨幅 16.34%; `high_hold_mean180_premium`: 较近180s均笔价升水 24.17%; `high_hold_near_peak_high_cap`: 市值 20.073569347B｜距峰回撤 0.6% |

##### w0 · ZGOAT (`0x43235d66062a28f8ead3c9d04b81f7b9f9f94444`) — 最高涨幅 1,017% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 7 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_sell_tick_heavy', 'mm_multi_wallet_bundle', 'mm_thin_main_blocks', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'high_hold_mean180_premium', 'high_hold_holder_shrink', 'high_hold_ma60_deep_fall', 'mm_heavy_sell_pressure', 'mm_holder_stall', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_early_high_ath', 'mm_first_big_buy_blocks']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 7 / 被拦信号 7；pointTypes=['high_hold_retail', 'market_maker_regular_pit', 'mm_early_confirm']；legs=['buy_1_26', 'buy_2_27', 'buy_3_29']；primaryArms=['high_hold_60s_band', 'mm_multi_wallet_bundle', 'mm_fast_block_pull', 'mm_heavy_sell_pressure', 'mm_early_high_ath']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_sell_tick_heavy', 'mm_multi_wallet_bundle', 'mm_thin_main_blocks', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'high_hold_mean180_premium', 'high_hold_holder_shrink', 'high_hold_ma60_deep_fall', 'mm_heavy_sell_pressure', 'mm_holder_stall', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_early_high_ath', 'mm_first_big_buy_blocks']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T13:15:32.65+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 16.9%; `high_hold_sell_tick_heavy`: 买笔占比 55.29% |
| 2 | 2026-12-18T13:08:53.45+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_multi_wallet_bundle` | 否 | `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 79.31%｜每钱包买额中位 0.1146B; `mm_thin_main_blocks`: 前期捆绑波次 3 个｜最早两波次最小钱包 8 钱包｜最早两波次单钱包最大买额 0.12B |
| 3 | 2026-12-18T13:08:57.5+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 122.61%; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 65.71%｜每钱包买额中位 0.1146B; `mm_thin_main_blocks`: 前期捆绑波次 3 个｜最早两波次最小钱包 8 钱包｜最早两波次单钱包最大买额 0.12B; `mm_reg_act15s_overheated`: 15s总成交额 5.568177743780311B; `mm_reg_post_gap_buy_thin`: 空档后买入 0.1964B（空档 2s） |
| 4 | 2026-12-18T13:14:59.8+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 19.12%; `high_hold_mean180_premium`: 较近180s均笔价升水 12.03%; `high_hold_holder_shrink`: 峰值秒持币 102 → 现 93（Δ-9 / -8.82%）; `high_hold_sell_tick_heavy`: 买笔占比 55.69% |
| 5 | 2026-12-18T13:14:29.2+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -6.67%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -22.14%; `high_hold_holder_shrink`: 峰值秒持币 102 → 现 89（Δ-13 / -12.75%）; `high_hold_sell_tick_heavy`: 买笔占比 54.99% |
| 6 | 2026-12-18T13:09:18.2+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-46.4% 买点价较发行价270.11%; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_holder_stall`: 持有人数中位数 未上升; `mm_thin_main_blocks`: 前期捆绑波次 4 个｜最早两波次最小钱包 8 钱包｜最早两波次单钱包最大买额 0.12B; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -46.4%; `mm_reg_act15s_overheated`: 15s总成交额 7.0151817193188535B; `mm_reg_post_gap_buy_thin`: 空档后买入 0.3929B（空档 1s） |
| 7 | 2026-12-18T13:08:53+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_early_high_ath` | 否 | `mm_early_high_ath`: 历史最高较发行地板 202.77%; `mm_thin_main_blocks`: 前期捆绑波次 2 个｜最早两波次最小钱包 8 钱包｜最早两波次单钱包最大买额 0.12B; `mm_first_big_buy_blocks`: 0.5B块起块数 7｜0.8B块起块数 4 |

##### w0 · 嗅嗅 (`0x7221bc8bd0230c1c021e372320bc98f62ab57777`) — 最高涨幅 999.11% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 4 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_notorious_holder；全部拦截臂=['mm_notorious_holder', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_dev_partial_sell', 'mm_first_big_buy_blocks', 'mm_double_giant_block', 'mm_big_block_buy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_pulse_leg', 'mm_holder_recent4_weak', 'mm_fast_block_pull', 'mm_multi_wallet_bundle']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 4 / 被拦信号 4；pointTypes=['mm_early_confirm', 'market_maker_regular_pit']；legs=['buy_1_26', 'buy_3_29']；primaryArms=['mm_notorious_holder']；soleArms=[]；全部拦截臂=['mm_notorious_holder', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_dev_partial_sell', 'mm_first_big_buy_blocks', 'mm_double_giant_block', 'mm_big_block_buy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_pulse_leg', 'mm_holder_recent4_weak', 'mm_fast_block_pull', 'mm_multi_wallet_bundle']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T11:30:47.05+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通20.585156663868943% 占供应量6.638053992704491%; `mm_early_high_ath`: 历史最高较发行地板 183.87%; `mm_early_low_exact_sell`: 卖单原数卖回占比 0%; `mm_dev_partial_sell`: dev 自买 9.18%｜当前留存 6.89%｜留存比 75%; `mm_first_big_buy_blocks`: 0.5B块起块数 7｜0.8B块起块数 2 |
| 2 | 2026-12-18T11:30:54.7+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通20.517262857859777% 占供应量9.798213468498279%; `mm_double_giant_block`: 两最大块买额和4.27B; `mm_big_block_buy`: 最大单块买额 2.74B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 40.72%; `mm_reg_act15s_overheated`: 15s总成交额 12.049449349690008B |
| 3 | 2026-12-18T11:30:48.4+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通23.263767348300725% 占供应量9.798213468498279%; `mm_double_giant_block`: 两最大块买额和4.27B; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_big_block_buy`: 最大单块买额 2.74B; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_reg_act15s_overheated`: 15s总成交额 8.031239988223547B |
| 4 | 2026-12-18T11:30:51.55+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通20.159036436833222% 占供应量9.798213468498279%; `mm_double_giant_block`: 两最大块买额和4.27B; `mm_fast_block_pull`: 近 10 个有交易块涨幅 52.88%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 65.12%｜每钱包买额中位 0.1237B; `mm_big_block_buy`: 最大单块买额 2.74B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 50.39%; `mm_reg_act15s_overheated`: 15s总成交额 11.248554678283732B |

##### w0 · 币安链不打羊 (`0x8f0c2b67ace1bae745c2dc48200773bae44b7777`) — 最高涨幅 986.57% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_gap90；全部拦截臂=['high_hold_gap90', 'high_hold_sell_tick_heavy', 'high_hold_thin_roundtrip']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_gap90', 'high_hold_thin_roundtrip']；soleArms=[]；全部拦截臂=['high_hold_gap90', 'high_hold_sell_tick_heavy', 'high_hold_thin_roundtrip']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T01:51:29.4+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_gap90` | 否 | `high_hold_gap90`: 前期20笔后最长空窗 10931s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 52.18% |
| 2 | 2026-12-19T01:50:59.25+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_thin_roundtrip` | 否 | `high_hold_thin_roundtrip`: 原数卖回占比 94.88%｜跨地址同额配对 1087 笔｜笔均/全市场笔均 10.7%; `high_hold_gap90`: 前期20笔后最长空窗 10931s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 52.11% |
| 3 | 2026-12-19T01:52:00.45+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_gap90` | 否 | `high_hold_gap90`: 前期20笔后最长空窗 10931s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 52.25% |

##### w0 · 埃隆· (`0xf30d2a828bbd8e9bf46fbaf8a814c23dc6907777`) — 最高涨幅 977.33% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 1 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_dev_partial_sell；全部拦截臂=['mm_dev_partial_sell']；sole 可单臂放行=True（sole 臂=['mm_dev_partial_sell']）。
- 信号数 1 / 被拦信号 1；pointTypes=['mm_early_organic_momentum']；legs=['buy_5_24']；primaryArms=['mm_dev_partial_sell']；soleArms=['mm_dev_partial_sell']；全部拦截臂=['mm_dev_partial_sell']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T23:07:59.5+00:00 | mm_early_organic_momentum / buy_5_24 (T1) | fp / `mm_dev_partial_sell` | 是 | `mm_dev_partial_sell`: dev 自买 9.93%｜当前留存 6.95%｜留存比 70% |

##### w0 · 美羊羊 (`0x085e2ba99b3af1838c5ba7207f3d2f6b5a477777`) — 最高涨幅 922.27% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_gap90']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry', 'high_hold_thin_turnover']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_gap90']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T08:58:43.8+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4%｜历史最高较首价 107.13%｜近60s笔数 15; `high_hold_thin_roundtrip`: 原数卖回占比 95.83%｜跨地址同额配对 12 笔｜笔均/全市场笔均 20.2%; `high_hold_thin_turnover`: 市值 14.609448114B｜近60s成交额 0.38450455946478823B｜60s换手 2.63%; `high_hold_gap90`: 前期20笔后最长空窗 161s｜famous累计买入 0 |
| 2 | 2026-12-19T08:58:04.65+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4%｜历史最高较首价 103.12%｜近60s笔数 14; `high_hold_gap90`: 前期20笔后最长空窗 161s｜famous累计买入 0 |
| 3 | 2026-12-19T08:57:30.45+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_thin_turnover` | 否 | `high_hold_thin_turnover`: 市值 13.379941776999999B｜近60s成交额 0.3088637914107145B｜60s换手 2.31%; `high_hold_gap90`: 前期20笔后最长空窗 161s｜famous累计买入 0 |

##### w0 · Capybara (`0x77e59957efa4509639726bc7c4865994fbc57777`) — 最高涨幅 869.43% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_double_giant_block；全部拦截臂=['mm_double_giant_block', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_first_block_pump_fade', 'dev_unwound', 'mm_early_low_exact_sell']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit', 'high_momentum_cool_turnover']；legs=['buy_1_26', 'buy_6_25']；primaryArms=['mm_double_giant_block', 'mm_fast_block_pull', 'dev_unwound']；soleArms=[]；全部拦截臂=['mm_double_giant_block', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_first_block_pump_fade', 'dev_unwound', 'mm_early_low_exact_sell']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T15:01:31.6+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和4.42B; `mm_big_block_buy`: 最大单块买额 2.94B; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 21.63%; `mm_reg_act15s_overheated`: 15s总成交额 12.71370455420437B |
| 2 | 2026-12-18T15:01:22.1+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 91.66%; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_big_block_buy`: 最大单块买额 1.48B; `mm_first_block_pump_fade`: 首块较发行价涨幅 53.42%｜首块买额占全部买入 29.26%; `mm_reg_act15s_overheated`: 15s总成交额 6.100019206367328B |
| 3 | 2026-12-18T15:01:25.7+00:00 | high_momentum_cool_turnover / buy_6_25 (T1) | fp / `dev_unwound` | 否 | `dev_unwound`: 创建时自买15.105722156766339% 当前持仓13.595149941089705% 留存90%; `mm_early_low_exact_sell`: 卖单原数卖回占比 17.65% |

##### w0 · 理财羊 (`0x53b3929e93ff8a75a181a690f57ae132bd0f7777`) — 最高涨幅 821.69% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 4 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'mm_double_giant_block', 'mm_burst_then_dry', 'mm_big_block_buy', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_thin_turnover']；sole 可单臂放行=True（sole 臂=['high_hold_peak_dry']）。
- 信号数 4 / 被拦信号 4；pointTypes=['high_hold_retail', 'market_maker_regular_pit']；legs=['buy_1_26', 'buy_2_27']；primaryArms=['high_hold_peak_dry', 'mm_double_giant_block']；soleArms=['high_hold_peak_dry']；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'mm_double_giant_block', 'mm_burst_then_dry', 'mm_big_block_buy', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T09:08:58.3+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 3.51%｜历史最高较首价 118.49%｜近60s笔数 13; `high_hold_60s_band`: 60秒涨幅 -0.93% |
| 2 | 2026-12-19T09:08:22.3+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 是 | `high_hold_peak_dry`: 峰后流动性比 3.68%｜历史最高较首价 118.49%｜近60s笔数 22 |
| 3 | 2026-12-19T09:05:21.15+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.04B; `mm_burst_then_dry`: 最大单块买额 1.84B｜峰后流动性比 13.21%; `mm_big_block_buy`: 最大单块买额 1.84B; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.5053B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 38.12%; `mm_reg_act15s_overheated`: 15s总成交额 4.766347510530625B |
| 4 | 2026-12-19T09:10:40.9+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.97%｜历史最高较首价 118.49%｜近60s笔数 8; `high_hold_thin_turnover`: 市值 15.864554732999999B｜近60s成交额 0.45505928979043236B｜60s换手 2.87% |

##### w0 · 燃烧羊2027 (`0x25b33363a99b8a6663cc4b8d19be92710ac37777`) — 最高涨幅 797.9% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_thin_turnover']；sole 可单臂放行=True（sole 臂=['high_hold_60s_band', 'high_hold_thin_turnover']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_thin_turnover']；soleArms=['high_hold_60s_band', 'high_hold_thin_turnover']；全部拦截臂=['high_hold_60s_band', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T06:15:04.95+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 是 | `high_hold_60s_band`: 60秒涨幅 -4.27% |
| 2 | 2026-12-18T06:16:05.7+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_thin_turnover` | 是 | `high_hold_thin_turnover`: 市值 14.853858401B｜近60s成交额 0.199B｜60s换手 1.34% |
| 3 | 2026-12-18T06:18:24.75+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_thin_turnover` | 是 | `high_hold_thin_turnover`: 市值 14.981292018B｜近60s成交额 0.17395B｜60s换手 1.16% |

##### w0 · 祥绵绵 (`0x3f8285aac987c74295f6d97e799f8e6d556c7777`) — 最高涨幅 749.11% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_long_gap；全部拦截臂=['high_hold_long_gap', 'high_hold_thin_roundtrip', 'high_hold_gap90', 'high_hold_sell_tick_heavy', 'high_hold_thin_turnover']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_long_gap', 'high_hold_thin_roundtrip']；soleArms=[]；全部拦截臂=['high_hold_long_gap', 'high_hold_thin_roundtrip', 'high_hold_gap90', 'high_hold_sell_tick_heavy', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T07:25:41.7+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_long_gap` | 否 | `high_hold_long_gap`: 买前最长 tick 静默 534s｜上次长断档结束距今 546.7s; `high_hold_thin_roundtrip`: 原数卖回占比 91.7%｜跨地址同额配对 1016 笔｜笔均/全市场笔均 26.7%; `high_hold_gap90`: 前期20笔后最长空窗 534s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 53.11% |
| 2 | 2026-12-18T07:26:13.2+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_long_gap` | 否 | `high_hold_long_gap`: 买前最长 tick 静默 534s｜上次长断档结束距今 578.2s; `high_hold_thin_roundtrip`: 原数卖回占比 91.76%｜跨地址同额配对 1030 笔｜笔均/全市场笔均 2.4%; `high_hold_gap90`: 前期20笔后最长空窗 534s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 53.11% |
| 3 | 2026-12-18T07:26:43.35+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_thin_roundtrip` | 否 | `high_hold_thin_roundtrip`: 原数卖回占比 91.83%｜跨地址同额配对 1043 笔｜笔均/全市场笔均 2.2%; `high_hold_thin_turnover`: 市值 20.938728999000002B｜近60s成交额 0.15416693648449098B｜60s换手 0.74%; `high_hold_gap90`: 前期20笔后最长空窗 534s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 53.1% |

##### w0 · 旺柴 (`0x17d7c0e676019b1e511ba1ed13782861454d7777`) — 最高涨幅 742.21% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_thin_turnover', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_thin_turnover', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T07:47:16+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 3.48%｜历史最高较首价 742.21%｜近60s笔数 2; `high_hold_thin_turnover`: 市值 24.641954446759556B｜近60s成交额 0.2081132216506978B｜60s换手 0.84%; `high_hold_holder_shrink`: 峰值秒持币 226 → 现 203（Δ-23 / -10.18%）; `high_hold_sell_tick_heavy`: 买笔占比 52.93% |
| 2 | 2026-12-18T06:50:22.95+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 3.48%｜历史最高较首价 742.21%｜近60s笔数 7; `high_hold_thin_turnover`: 市值 24.829060063547555B｜近60s成交额 0.5733436550355855B｜60s换手 2.31%; `high_hold_sell_tick_heavy`: 买笔占比 53.11% |
| 3 | 2026-12-18T06:49:44.7+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 3.48%｜历史最高较首价 742.21%｜近60s笔数 17; `high_hold_sell_tick_heavy`: 买笔占比 53.11% |

##### w0 · ElonGoat (`0x9c654e07f0f657d202a57564c325976506007777`) — 最高涨幅 741.91% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 2 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_gap90', 'high_hold_sell_tick_heavy', 'high_hold_thin_turnover']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 2 / 被拦信号 2；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_gap90', 'high_hold_sell_tick_heavy', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-20T00:39:38.95+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.37%｜历史最高较首价 741.91%｜近60s笔数 7; `high_hold_long_gap`: 买前最长 tick 静默 803s｜上次长断档结束距今 8.95s; `high_hold_gap90`: 前期20笔后最长空窗 803s｜famous累计买入 0.9887157103162746; `high_hold_sell_tick_heavy`: 买笔占比 55.39% |
| 2 | 2026-12-20T00:09:42.9+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.37%｜历史最高较首价 741.91%｜近60s笔数 2; `high_hold_thin_turnover`: 市值 24.26999406963851B｜近60s成交额 0.06152462727645501B｜60s换手 0.25%; `high_hold_gap90`: 前期20笔后最长空窗 803s｜famous累计买入 0.9887157103162746; `high_hold_sell_tick_heavy`: 买笔占比 55.86% |

##### w0 · PIGGYBANK (`0x47cc2f989849987855c8eacbb9c134ba51977777`) — 最高涨幅 730.3% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 7 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_pulse_leg；全部拦截臂=['mm_pulse_leg', 'mm_multi_wallet_bundle', 'mm_micro_bundle_streak', 'mm_machine_net_buy_heavy', 'stuffing_gate', 'high_hold_60s_band', 'high_hold_act90_heavy', 'mm_fast_block_pull', 'mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_reg_act15s_overheated', 'mm_reg_blk_net_buy_weak', 'mm_first_big_buy_blocks', 'high_hold_ma60_deep_fall']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 7 / 被拦信号 7；pointTypes=['market_maker_regular_pit', 'high_hold_retail', 'mm_early_confirm']；legs=['buy_1_26', 'buy_2_27', 'buy_3_29']；primaryArms=['mm_pulse_leg', 'high_hold_60s_band', 'mm_fast_block_pull', 'mm_micro_bundle_streak']；soleArms=[]；全部拦截臂=['mm_pulse_leg', 'mm_multi_wallet_bundle', 'mm_micro_bundle_streak', 'mm_machine_net_buy_heavy', 'stuffing_gate', 'high_hold_60s_band', 'high_hold_act90_heavy', 'mm_fast_block_pull', 'mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_reg_act15s_overheated', 'mm_reg_blk_net_buy_weak', 'mm_first_big_buy_blocks', 'high_hold_ma60_deep_fall']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T05:38:26.7+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 69.23%｜每钱包买额中位 0.0639B; `mm_micro_bundle_streak`: 连续小额多钱包块 3 块; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.4578B; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 2 | 2026-12-18T05:41:52.35+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -4.67%; `high_hold_act90_heavy`: 90s总成交额 14.212315460407288B; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 3 | 2026-12-18T05:38:30.75+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 75.33%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 66.67%｜每钱包买额中位 0.0639B; `mm_low_block_liquidity`: 块成交额中位 0.2167B｜买笔占比 84.91%｜0.19B级买家 5; `mm_micro_bundle_streak`: 连续小额多钱包块 3 块; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_act15s_overheated`: 15s总成交额 4.375584166486817B; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 4 | 2026-12-18T05:43:25.05+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 28.84%; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 5 | 2026-12-18T05:38:56.4+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_micro_bundle_streak` | 否 | `mm_micro_bundle_streak`: 连续小额多钱包块 3 块; `mm_reg_blk_net_buy_weak`: 块窗净买占比 47.27%; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 6 | 2026-12-18T05:38:25.8+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_micro_bundle_streak` | 否 | `mm_micro_bundle_streak`: 连续小额多钱包块 3 块; `mm_first_big_buy_blocks`: 0.5B块起块数 3｜0.8B块起块数 2; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 7 | 2026-12-18T05:42:32.85+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -2.47%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -15.43%; `high_hold_act90_heavy`: 90s总成交额 11.231529580078352B; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |

##### w0 · BurnKing (`0x4d1fecbca6d74a967df57f75ddec19ebb04d7777`) — 最高涨幅 671.64% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_gap90']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_gap90']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T05:29:18.65+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.22%｜历史最高较首价 263.12%｜近60s笔数 15; `high_hold_60s_band`: 60秒涨幅 18.85%; `high_hold_mean180_premium`: 较近180s均笔价升水 14.97%; `high_hold_near_peak_high_cap`: 市值 22.073678010000002B｜距峰回撤 0%; `high_hold_gap90`: 前期20笔后最长空窗 263s｜famous累计买入 0 |
| 2 | 2026-12-18T05:53:24.45+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.22%｜历史最高较首价 475.23%｜近60s笔数 13; `high_hold_gap90`: 前期20笔后最长空窗 263s｜famous累计买入 0 |
| 3 | 2026-12-18T05:54:04.5+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.22%｜历史最高较首价 475.23%｜近60s笔数 8; `high_hold_gap90`: 前期20笔后最长空窗 263s｜famous累计买入 0 |

##### w0 · QUTA (`0x4a49f968ab650c87adda2001f3cbe4df236b7777`) — 最高涨幅 659.04% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 5 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_burst_then_dry', 'mm_big_block_buy', 'mm_low_block_liquidity', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_holder_recent4_weak']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 5 / 被拦信号 5；pointTypes=['high_hold_retail', 'market_maker_regular_pit']；legs=['buy_1_26', 'buy_2_27']；primaryArms=['high_hold_60s_band', 'mm_burst_then_dry']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_burst_then_dry', 'mm_big_block_buy', 'mm_low_block_liquidity', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_holder_recent4_weak']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T09:46:57.35+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -17.98%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -27.14%; `high_hold_holder_shrink`: 峰值秒持币 142 → 现 137（Δ-5 / -3.52%）; `high_hold_sell_tick_heavy`: 买笔占比 53.65%; `high_hold_act90_heavy`: 90s总成交额 14.035483506740265B |
| 2 | 2026-12-18T10:17:59.9+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -32.56%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -22.58%; `high_hold_holder_shrink`: 峰值秒持币 191 → 现 179（Δ-12 / -6.28%）; `high_hold_act90_heavy`: 90s总成交额 9.14571097503013B |
| 3 | 2026-12-18T09:40:23.15+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_burst_then_dry` | 否 | `mm_burst_then_dry`: 最大单块买额 1.61B｜峰后流动性比 14.74%; `mm_big_block_buy`: 最大单块买额 1.61B; `mm_low_block_liquidity`: 块成交额中位 0.1186B｜买笔占比 61.21%｜0.19B级买家 25; `mm_reg_blk_net_buy_weak`: 块窗净买占比 40.34%; `mm_reg_act15s_overheated`: 15s总成交额 4.201252196197369B |
| 4 | 2026-12-18T10:16:47.9+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -35.37%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -30.63% |
| 5 | 2026-12-18T09:40:26.75+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_burst_then_dry` | 否 | `mm_burst_then_dry`: 最大单块买额 1.61B｜峰后流动性比 14.91%; `mm_big_block_buy`: 最大单块买额 1.61B; `mm_low_block_liquidity`: 块成交额中位 0.1229B｜买笔占比 56.39%｜0.19B级买家 26; `mm_holder_recent4_weak`: 最近4块上涨步数 0/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 25.45%; `mm_reg_act15s_overheated`: 15s总成交额 5.120720955375873B |

##### w0 · 恶魔小猫 (`0xb47c50e7a2b125daa7d6a4c464fa306a75967777`) — 最高涨幅 636.73% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_act90_heavy', 'high_hold_peak_dry', 'high_hold_mean180_premium']；sole 可单臂放行=True（sole 臂=['high_hold_60s_band']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_peak_dry']；soleArms=['high_hold_60s_band']；全部拦截臂=['high_hold_60s_band', 'high_hold_act90_heavy', 'high_hold_peak_dry', 'high_hold_mean180_premium']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T01:02:12+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 是 | `high_hold_60s_band`: 60秒涨幅 -13.91% |
| 2 | 2026-12-19T01:01:29.7+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 23.44%; `high_hold_act90_heavy`: 90s总成交额 7.149862226357847B |
| 3 | 2026-12-19T01:03:09.15+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4.77%｜历史最高较首价 120.77%｜近60s笔数 25; `high_hold_60s_band`: 60秒涨幅 32.29%; `high_hold_mean180_premium`: 较近180s均笔价升水 19.44% |

##### w0 · 뚜비 (`0x8af0b04f4d6339cc7272a4db7f3395f7307a7777`) — 最高涨幅 626.89% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_act90_heavy', 'high_hold_near_peak_high_cap']；sole 可单臂放行=True（sole 臂=['high_hold_60s_band']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band']；soleArms=['high_hold_60s_band']；全部拦截臂=['high_hold_60s_band', 'high_hold_act90_heavy', 'high_hold_near_peak_high_cap']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T13:12:57.5+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 是 | `high_hold_60s_band`: 60秒涨幅 -3.06% |
| 2 | 2026-12-19T13:12:26.45+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -23.39%; `high_hold_act90_heavy`: 90s总成交额 9.175073797510365B |
| 3 | 2026-12-19T13:11:13.1+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -6.92%; `high_hold_near_peak_high_cap`: 市值 21.304602509134437B｜距峰回撤 8.14%; `high_hold_act90_heavy`: 90s总成交额 8.059147095346741B |

##### w0 · WAJ (`0x94d4cc4597c5074d7bee37a3ecdb034167587777`) — 最高涨幅 612.75% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 6 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_exact_roundtrip', 'mm_holder_recent4_weak', 'mm_fast_block_pull', 'mm_pulse_leg', 'high_hold_peak_dry']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 6 / 被拦信号 6；pointTypes=['high_hold_retail', 'market_maker_regular_pit']；legs=['buy_1_26', 'buy_2_27']；primaryArms=['high_hold_60s_band', 'mm_reg_blk_net_buy_weak', 'mm_exact_roundtrip', 'mm_fast_block_pull', 'high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_exact_roundtrip', 'mm_holder_recent4_weak', 'mm_fast_block_pull', 'mm_pulse_leg', 'high_hold_peak_dry']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T04:59:54+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -21.19%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -20.99%; `high_hold_holder_shrink`: 峰值秒持币 119 → 现 106（Δ-13 / -10.92%）; `high_hold_sell_tick_heavy`: 买笔占比 50.24% |
| 2 | 2026-12-19T04:58:35.25+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -19.33%; `high_hold_sell_tick_heavy`: 买笔占比 50.79% |
| 3 | 2026-12-19T04:52:41.55+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_reg_blk_net_buy_weak` | 否 | `mm_reg_blk_net_buy_weak`: 块窗净买占比 39.86%; `mm_reg_act15s_overheated`: 15s总成交额 6.7857347433009325B |
| 4 | 2026-12-19T04:52:34.8+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_exact_roundtrip` | 否 | `mm_exact_roundtrip`: 原数卖回卖单占比 88.89%｜跨地址同额配对 3 笔｜同钱包往返钱包占比 21.74%; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_reg_act15s_overheated`: 15s总成交额 5.277875133819206B |
| 5 | 2026-12-19T04:52:38.4+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 53.58%; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_exact_roundtrip`: 原数卖回卖单占比 81.82%｜跨地址同额配对 4 笔｜同钱包往返钱包占比 14.71%; `mm_reg_blk_net_buy_weak`: 块窗净买占比 49.92%; `mm_reg_act15s_overheated`: 15s总成交额 4.823472933621547B |
| 6 | 2026-12-19T05:01:39.75+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4.73%｜历史最高较首价 612.75%｜近60s笔数 21; `high_hold_60s_band`: 60秒涨幅 -17.83%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -26.54%; `high_hold_holder_shrink`: 峰值秒持币 119 → 现 82（Δ-37 / -31.09%）; `high_hold_sell_tick_heavy`: 买笔占比 48.19% |

##### w0 · SpaceCapy (`0x06357161db7707285b7d6f3202730ee3e0747777`) — 最高涨幅 597.86% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 5 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_act90_heavy', 'mm_dev_partial_sell', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_notorious_holder', 'mm_reg_post_gap_buy_thin']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 5 / 被拦信号 5；pointTypes=['high_hold_retail', 'market_maker_regular_pit']；legs=['buy_1_26', 'buy_2_27']；primaryArms=['high_hold_60s_band', 'mm_dev_partial_sell', 'mm_notorious_holder']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_act90_heavy', 'mm_dev_partial_sell', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_notorious_holder', 'mm_reg_post_gap_buy_thin']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T15:10:18.1+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -59.18%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -39.17%; `high_hold_holder_shrink`: 峰值秒持币 105 → 现 70（Δ-35 / -33.33%）; `high_hold_act90_heavy`: 90s总成交额 9.520813191399002B |
| 2 | 2026-12-18T15:04:24.4+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_dev_partial_sell` | 否 | `mm_dev_partial_sell`: dev 自买 10.16%｜当前留存 7.41%｜留存比 72.9%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 1.2359B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 28.6%; `mm_reg_act15s_overheated`: 15s总成交额 11.982430189115776B |
| 3 | 2026-12-18T15:04:17.65+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通18.363608820763% 占供应量7.394702233914756%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.5264B; `mm_reg_act15s_overheated`: 15s总成交额 6.080553960913106B |
| 4 | 2026-12-18T15:10:50.05+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -19.68%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -48.61%; `high_hold_holder_shrink`: 峰值秒持币 105 → 现 69（Δ-36 / -34.29%）; `high_hold_act90_heavy`: 90s总成交额 9.098557386011688B |
| 5 | 2026-12-18T15:04:20.8+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_dev_partial_sell` | 否 | `mm_dev_partial_sell`: dev 自买 10.16%｜当前留存 7.41%｜留存比 72.9%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 1.2359B; `mm_reg_act15s_overheated`: 15s总成交额 8.721837921561251B; `mm_reg_post_gap_buy_thin`: 空档后买入 0.5057B（空档 1s） |

##### w0 · One (`0x225a5091e05b48e4772bc04a223330af04697777`) — 最高涨幅 586.61% · high_mcap · 形态 稳步爬升
- 不能买总因：共 7 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_sell_tick_heavy', 'high_hold_near_peak_high_cap', 'mm_double_giant_block', 'mm_pulse_leg', 'mm_big_block_buy', 'mm_reg_act15s_overheated', 'mm_big_buyer_dumping', 'mm_reg_blk_net_buy_weak', 'mm_fast_block_pull', 'mm_multi_wallet_bundle', 'mm_early_low_exact_sell', 'high_hold_act90_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 7 / 被拦信号 7；pointTypes=['high_hold_retail', 'market_maker_regular_pit', 'mm_early_confirm']；legs=['buy_1_26', 'buy_2_27', 'buy_3_29']；primaryArms=['high_hold_60s_band', 'mm_double_giant_block']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_sell_tick_heavy', 'high_hold_near_peak_high_cap', 'mm_double_giant_block', 'mm_pulse_leg', 'mm_big_block_buy', 'mm_reg_act15s_overheated', 'mm_big_buyer_dumping', 'mm_reg_blk_net_buy_weak', 'mm_fast_block_pull', 'mm_multi_wallet_bundle', 'mm_early_low_exact_sell', 'high_hold_act90_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T10:18:14.2+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -5.97%; `high_hold_sell_tick_heavy`: 买笔占比 56.69% |
| 2 | 2026-12-19T10:16:00.1+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -5.88%; `high_hold_near_peak_high_cap`: 市值 22.742948301000002B｜距峰回撤 19.16% |
| 3 | 2026-12-19T10:12:32.65+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.37B; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_big_block_buy`: 最大单块买额 2.28B; `mm_reg_act15s_overheated`: 15s总成交额 5.292285762228614B |
| 4 | 2026-12-19T10:12:38.95+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.87B; `mm_big_buyer_dumping`: 最大单笔买入1.5B 最近一笔卖出距今6s; `mm_big_block_buy`: 最大单块买额 2.28B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 18.98%; `mm_reg_act15s_overheated`: 15s总成交额 12.956409071082335B |
| 5 | 2026-12-19T10:12:35.8+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.87B; `mm_big_buyer_dumping`: 最大单笔买入1.5B 最近一笔卖出距今2.8s; `mm_fast_block_pull`: 近 10 个有交易块涨幅 97.68%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 61.7%｜每钱包买额中位 0.1175B; `mm_big_block_buy`: 最大单块买额 2.28B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 47.04%; `mm_reg_act15s_overheated`: 15s总成交额 10.902145231625235B |
| 6 | 2026-12-19T10:12:32.2+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.37B; `mm_early_low_exact_sell`: 卖单原数卖回占比 0% |
| 7 | 2026-12-19T10:17:06.25+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -8.51%; `high_hold_sell_tick_heavy`: 买笔占比 56.39%; `high_hold_act90_heavy`: 90s总成交额 6.846108654555159B |

##### w0 · Fsoul (`0x410c436566de602735fce487de9cb5840ee07777`) — 最高涨幅 576.53% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 6 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_notorious_holder；全部拦截臂=['mm_notorious_holder', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_multi_wallet_bundle', 'high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_pulse_leg', 'mm_burst_then_dry', 'mm_uniform_buy_amount']；sole 可单臂放行=True（sole 臂=['high_hold_peak_dry']）。
- 信号数 6 / 被拦信号 6；pointTypes=['market_maker_regular_pit', 'high_hold_retail']；legs=['buy_1_26', 'buy_2_27']；primaryArms=['mm_notorious_holder', 'mm_multi_wallet_bundle', 'high_hold_peak_dry', 'high_hold_60s_band', 'mm_pulse_leg']；soleArms=['high_hold_peak_dry']；全部拦截臂=['mm_notorious_holder', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_multi_wallet_bundle', 'high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_pulse_leg', 'mm_burst_then_dry', 'mm_uniform_buy_amount']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-19T14:48:23.8+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通13.922111469681377% 占供应量5.348911167027431%; `mm_big_block_buy`: 最大单块买额 1.61B; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 45.81%; `mm_reg_act15s_overheated`: 15s总成交额 7.203674829542248B |
| 2 | 2026-12-19T14:48:26.95+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_multi_wallet_bundle` | 否 | `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 65.31%｜每钱包买额中位 0.095B; `mm_big_block_buy`: 最大单块买额 1.61B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 41.98%; `mm_reg_act15s_overheated`: 15s总成交额 10.879407411341328B |
| 3 | 2026-12-19T14:56:41.95+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 是 | `high_hold_peak_dry`: 峰后流动性比 5.31%｜历史最高较首价 253.65%｜近60s笔数 17 |
| 4 | 2026-12-19T14:54:45.85+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 46.41%; `high_hold_mean180_premium`: 较近180s均笔价升水 24.41%; `high_hold_sell_tick_heavy`: 买笔占比 56.67%; `high_hold_act90_heavy`: 90s总成交额 7.543922437943492B |
| 5 | 2026-12-19T14:55:32.65+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -10.71%; `high_hold_act90_heavy`: 90s总成交额 12.87645998260289B |
| 6 | 2026-12-19T14:48:19.3+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_burst_then_dry`: 最大单块买额 1.61B｜峰后流动性比 10.74%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 69.23%｜每钱包买额中位 0.055B; `mm_big_block_buy`: 最大单块买额 1.61B; `mm_uniform_buy_amount`: 核心带买额比 2.02×｜核心带笔数 14; `mm_reg_act15s_overheated`: 15s总成交额 4.271234718194526B |

##### w0 · BurnKing (`0xa9ee6eb01ecd8e797397bf761519329513507777`) — 最高涨幅 575.4% · high_mcap · 形态 稳步爬升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_mean180_premium', 'high_hold_thin_roundtrip', 'high_hold_near_peak_high_cap', 'high_hold_60s_band']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_mean180_premium', 'high_hold_thin_roundtrip', 'high_hold_near_peak_high_cap', 'high_hold_60s_band']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T03:43:30.65+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 7%｜历史最高较首价 282.12%｜近60s笔数 9; `high_hold_mean180_premium`: 较近180s均笔价升水 22.81%; `high_hold_thin_roundtrip`: 原数卖回占比 78.79%｜跨地址同额配对 3 笔｜笔均/全市场笔均 18.6%; `high_hold_near_peak_high_cap`: 市值 21.464226543B｜距峰回撤 1.82% |
| 2 | 2026-12-18T03:42:58.25+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 7.42%｜历史最高较首价 282.12%｜近60s笔数 8; `high_hold_60s_band`: 60秒涨幅 -2.06%; `high_hold_mean180_premium`: 较近180s均笔价升水 28.74%; `high_hold_near_peak_high_cap`: 市值 20.781851964999998B｜距峰回撤 4.94% |
| 3 | 2026-12-18T03:44:02.6+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 7%｜历史最高较首价 310.51%｜近60s笔数 8; `high_hold_mean180_premium`: 较近180s均笔价升水 20.56%; `high_hold_near_peak_high_cap`: 市值 23.485803371B｜距峰回撤 0% |

##### w0 · NPC (`0x246d1eca396273d691ad9827d582f7c8c3387777`) — 最高涨幅 566.92% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 7 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_double_giant_block；全部拦截臂=['mm_double_giant_block', 'mm_fast_block_pull', 'mm_burst_then_dry', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_dev_partial_sell', 'mm_post_peak_dry', 'high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'mm_first_big_buy_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth', 'mm_top2_bundle_hold_low']；sole 可单臂放行=True（sole 臂=['mm_top2_bundle_hold_low']）。
- 信号数 7 / 被拦信号 7；pointTypes=['mm_early_confirm', 'high_hold_retail', 'market_maker_late_pit']；legs=['buy_2_27', 'buy_3_29', 'buy_4_31']；primaryArms=['mm_double_giant_block', 'high_hold_60s_band', 'mm_top2_bundle_hold_low']；soleArms=['mm_top2_bundle_hold_low']；全部拦截臂=['mm_double_giant_block', 'mm_fast_block_pull', 'mm_burst_then_dry', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_dev_partial_sell', 'mm_post_peak_dry', 'high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'mm_first_big_buy_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth', 'mm_top2_bundle_hold_low']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T08:01:09.85+00:00 | mm_early_confirm / buy_3_29 (T2) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.83B; `mm_fast_block_pull`: 近 10 个有交易块涨幅 79.19%; `mm_burst_then_dry`: 最大单块买额 1.94B｜峰后流动性比 13.28%; `mm_early_high_ath`: 历史最高较发行地板 189.25%; `mm_early_low_exact_sell`: 卖单原数卖回占比 0%; `mm_dev_partial_sell`: dev 自买 11.23%｜当前留存 6.38%｜留存比 56.86%; `mm_post_peak_dry`: 峰后流动性比 13.28% |
| 2 | 2026-12-18T08:07:01.8+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -1.22%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -18.97%; `high_hold_act90_heavy`: 90s总成交额 9.466617570063818B |
| 3 | 2026-12-18T08:06:31.65+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -20.29%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -20.73%; `high_hold_act90_heavy`: 90s总成交额 11.559481673593556B |
| 4 | 2026-12-18T08:01:06.7+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.83B; `mm_early_high_ath`: 历史最高较发行地板 189.25%; `mm_early_low_exact_sell`: 卖单原数卖回占比 0%; `mm_first_big_buy_blocks`: 0.5B块起块数 9｜0.8B块起块数 4 |
| 5 | 2026-12-18T08:01:13+00:00 | mm_early_confirm / buy_3_29 (T3) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.83B; `mm_holder_stall`: 持有人数中位数 未上升; `mm_early_high_ath`: 历史最高较发行地板 189.25%; `mm_holder_recent4_no_growth`: 最近4块持有者净变化 -2 |
| 6 | 2026-12-18T08:03:13.15+00:00 | market_maker_late_pit / buy_4_31 (T1) | fp / `mm_top2_bundle_hold_low` | 是 | `mm_top2_bundle_hold_low`: 前两大捆绑簇持仓占流通 16.1%｜famous买入 0.43 BNB |
| 7 | 2026-12-18T08:05:59.2+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -10.98%; `high_hold_act90_heavy`: 90s总成交额 8.84952637293511B |

##### w0 · LOCKIN (`0xb4790f64afac17510a9617a2d86b31c399f97777`) — 最高涨幅 524.48% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'high_hold_sell_tick_heavy', 'high_hold_peak_dry', 'high_hold_holder_shrink']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'high_hold_sell_tick_heavy', 'high_hold_peak_dry', 'high_hold_holder_shrink']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-20T00:08:20.55+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -0.73%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -31.22%; `high_hold_act90_heavy`: 90s总成交额 9.811704416924721B |
| 2 | 2026-12-20T00:07:49.5+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -41.66%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -35.9%; `high_hold_sell_tick_heavy`: 买笔占比 56.16%; `high_hold_act90_heavy`: 90s总成交额 8.666436601481738B |
| 3 | 2026-12-20T00:09:52.35+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 1.93%｜历史最高较首价 524.48%｜近60s笔数 20; `high_hold_holder_shrink`: 峰值秒持币 79 → 现 74（Δ-5 / -6.33%） |

##### w0 · 一只羊 (`0x5f4678fa113498893ca115426903a2b3a5187777`) — 最高涨幅 501.41% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T03:30:44.5+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 25.43%; `high_hold_mean180_premium`: 较近180s均笔价升水 30.77%; `high_hold_near_peak_high_cap`: 市值 21.345789529027176B｜距峰回撤 0%; `high_hold_act90_heavy`: 90s总成交额 7.387520423056165B |
| 2 | 2026-12-18T03:31:14.65+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 16.06%; `high_hold_mean180_premium`: 较近180s均笔价升水 36.82%; `high_hold_near_peak_high_cap`: 市值 24.15293360541698B｜距峰回撤 0% |
| 3 | 2026-12-18T03:30:01.3+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 20.75%; `high_hold_mean180_premium`: 较近180s均笔价升水 18.74% |

#### w1 (2026-12-16T01:30Z~2026-12-18T01:30Z) — B 桶 39 只

##### w1 · 祥祥美美善善 (`0x49966c09341957669dcd21532a3f891f3c6fffff`) — 最高涨幅 1,325% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_near_peak_high_cap；全部拦截臂=['high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_60s_band', 'high_hold_thin_turnover']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_near_peak_high_cap', 'high_hold_60s_band', 'high_hold_thin_turnover']；soleArms=[]；全部拦截臂=['high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_60s_band', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T17:38:19+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_near_peak_high_cap` | 否 | `high_hold_near_peak_high_cap`: 市值 24.462208429772616B｜距峰回撤 15.17%; `high_hold_holder_shrink`: 峰值秒持币 60 → 现 51（Δ-9 / -15%） |
| 2 | 2026-12-16T17:40:43.9+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -1.68%; `high_hold_near_peak_high_cap`: 市值 23.198476375623834B｜距峰回撤 19.56%; `high_hold_holder_shrink`: 峰值秒持币 60 → 现 52（Δ-8 / -13.33%） |
| 3 | 2026-12-16T17:41:17.65+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_thin_turnover` | 否 | `high_hold_thin_turnover`: 市值 23.595326736767177B｜近60s成交额 0.5944840064011685B｜60s换手 2.52%; `high_hold_near_peak_high_cap`: 市值 23.595326736767177B｜距峰回撤 18.18%; `high_hold_holder_shrink`: 峰值秒持币 60 → 现 53（Δ-7 / -11.67%） |

##### w1 · PEPEOW (`0x8c378067c90994b731929f8dd76dce4abd8f7777`) — 最高涨幅 1,191% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_first_big_buy_blocks；全部拦截臂=['mm_first_big_buy_blocks', 'mm_fast_block_pull', 'mm_multi_wallet_bundle', 'mm_tail_quiet', 'mm_machine_net_buy_heavy', 'mm_pulse_leg']；sole 可单臂放行=True（sole 臂=['mm_first_big_buy_blocks']）。
- 信号数 3 / 被拦信号 3；pointTypes=['mm_early_confirm', 'market_maker_regular_pit']；legs=['buy_1_26', 'buy_3_29']；primaryArms=['mm_first_big_buy_blocks', 'mm_fast_block_pull', 'mm_pulse_leg']；soleArms=['mm_first_big_buy_blocks']；全部拦截臂=['mm_first_big_buy_blocks', 'mm_fast_block_pull', 'mm_multi_wallet_bundle', 'mm_tail_quiet', 'mm_machine_net_buy_heavy', 'mm_pulse_leg']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T02:09:51.15+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_first_big_buy_blocks` | 是 | `mm_first_big_buy_blocks`: 0.5B块起块数 3｜0.8B块起块数 3 |
| 2 | 2026-12-17T02:09:58.8+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 91.32%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 66.67%｜每钱包买额中位 0.0823B; `mm_tail_quiet`: 近6s买盘 0.023B｜近4s买盘 0B｜末块间隔 10块/4s; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.5903B |
| 3 | 2026-12-17T02:09:52.05+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 70.97%｜每钱包买额中位 0.0823B; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.5903B |

##### w1 · NONCY (`0xc4e354f3d57c3f5efad58698def21b58b9337777`) — 最高涨幅 1,165% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_fast_block_pull；全部拦截臂=['mm_fast_block_pull', 'mm_burst_then_dry', 'mm_big_block_buy', 'mm_machine_net_buy_heavy', 'mm_reg_act15s_overheated', 'high_hold_thin_turnover', 'high_hold_holder_shrink', 'high_hold_gap90']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit', 'high_hold_retail']；legs=['buy_1_26', 'buy_2_27']；primaryArms=['mm_fast_block_pull', 'high_hold_thin_turnover']；soleArms=[]；全部拦截臂=['mm_fast_block_pull', 'mm_burst_then_dry', 'mm_big_block_buy', 'mm_machine_net_buy_heavy', 'mm_reg_act15s_overheated', 'high_hold_thin_turnover', 'high_hold_holder_shrink', 'high_hold_gap90']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T08:13:05.7+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 81.8%; `mm_burst_then_dry`: 最大单块买额 1.48B｜峰后流动性比 13.42%; `mm_big_block_buy`: 最大单块买额 1.48B; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.6172B; `mm_reg_act15s_overheated`: 15s总成交额 4.753373361971241B |
| 2 | 2026-12-16T08:13:02.55+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 98.54%; `mm_big_block_buy`: 最大单块买额 1.48B; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.6172B; `mm_reg_act15s_overheated`: 15s总成交额 4.81584967729864B |
| 3 | 2026-12-16T09:02:44.95+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_thin_turnover` | 否 | `high_hold_thin_turnover`: 市值 24.854384146917845B｜近60s成交额 0.5492501530054759B｜60s换手 2.21%; `high_hold_holder_shrink`: 峰值秒持币 111 → 现 93（Δ-18 / -16.22%）; `high_hold_gap90`: 前期20笔后最长空窗 155s｜famous累计买入 0.16473453707127814 |

##### w1 · 宫百万 (`0x9d74ec030bd14e1de82e1564c8732328989d7777`) — 最高涨幅 1,142% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_low_block_liquidity；全部拦截臂=['mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_act15s_overheated', 'mm_pulse_leg', 'mm_reg_blk_net_buy_weak']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit']；legs=['buy_1_26']；primaryArms=['mm_low_block_liquidity', 'mm_pulse_leg']；soleArms=[]；全部拦截臂=['mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_act15s_overheated', 'mm_pulse_leg', 'mm_reg_blk_net_buy_weak']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T06:39:15.9+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_low_block_liquidity` | 否 | `mm_low_block_liquidity`: 块成交额中位 0.1974B｜买笔占比 72.73%｜0.19B级买家 25; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 1.4603B; `mm_reg_act15s_overheated`: 15s总成交额 5.325723699925909B |
| 2 | 2026-12-16T06:39:09.15+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.876B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 44.5%; `mm_reg_act15s_overheated`: 15s总成交额 6.325920117875091B |
| 3 | 2026-12-16T06:39:12.3+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_low_block_liquidity` | 否 | `mm_low_block_liquidity`: 块成交额中位 0.1974B｜买笔占比 73.45%｜0.19B级买家 24; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 1.4603B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 35.5%; `mm_reg_act15s_overheated`: 15s总成交额 6.417126480126972B |

##### w1 · 祥祥美美善善 (`0x7bb9ade749fa6de6adb6e9c6817d021c2cd67777`) — 最高涨幅 1,137% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_double_giant_block；全部拦截臂=['mm_double_giant_block', 'mm_fast_block_pull', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_reg_act15s_overheated', 'mm_burst_then_dry', 'mm_early_high_ath', 'mm_post_peak_dry']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit', 'mm_early_confirm']；legs=['buy_1_26', 'buy_3_29']；primaryArms=['mm_double_giant_block']；soleArms=[]；全部拦截臂=['mm_double_giant_block', 'mm_fast_block_pull', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_reg_act15s_overheated', 'mm_burst_then_dry', 'mm_early_high_ath', 'mm_post_peak_dry']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T12:08:46.95+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.74B; `mm_fast_block_pull`: 近 10 个有交易块涨幅 70.51%; `mm_exact_roundtrip`: 原数卖回卖单占比 66.67%｜跨地址同额配对 2 笔｜同钱包往返钱包占比 0%; `mm_big_block_buy`: 最大单块买额 1.74B; `mm_reg_act15s_overheated`: 15s总成交额 10.503753947057053B |
| 2 | 2026-12-16T12:08:42+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.74B; `mm_burst_then_dry`: 最大单块买额 1.74B｜峰后流动性比 6.73%; `mm_early_high_ath`: 历史最高较发行地板 214.23%; `mm_post_peak_dry`: 峰后流动性比 6.73% |
| 3 | 2026-12-16T12:08:42.9+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.74B; `mm_big_block_buy`: 最大单块买额 1.74B; `mm_reg_act15s_overheated`: 15s总成交额 7.556928888753239B |

##### w1 · 金符 (`0xa6be430441035aadb0d2e57c091a7d04b4eb7777`) — 最高涨幅 1,128% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 6 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_holder_stall；全部拦截臂=['mm_holder_stall', 'mm_exact_roundtrip', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_peak_dry', 'high_hold_mean180_premium', 'mm_pulse_leg', 'mm_machine_net_buy_heavy', 'high_hold_60s_band', 'high_hold_holder_shrink', 'mm_fast_block_pull']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 6 / 被拦信号 6；pointTypes=['market_maker_regular_pit', 'high_hold_retail']；legs=['buy_1_26', 'buy_2_27']；primaryArms=['mm_holder_stall', 'high_hold_peak_dry', 'mm_pulse_leg', 'high_hold_60s_band', 'mm_fast_block_pull']；soleArms=[]；全部拦截臂=['mm_holder_stall', 'mm_exact_roundtrip', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_peak_dry', 'high_hold_mean180_premium', 'mm_pulse_leg', 'mm_machine_net_buy_heavy', 'high_hold_60s_band', 'high_hold_holder_shrink', 'mm_fast_block_pull']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T05:22:48.65+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_holder_stall` | 否 | `mm_holder_stall`: 持有人数中位数 未上升; `mm_exact_roundtrip`: 原数卖回卖单占比 60%｜跨地址同额配对 3 笔｜同钱包往返钱包占比 7.14%; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 22.57%; `mm_reg_act15s_overheated`: 15s总成交额 5.361297812188073B |
| 2 | 2026-12-16T05:25:47.3+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.76%｜历史最高较首价 175.94%｜近60s笔数 20; `high_hold_mean180_premium`: 较近180s均笔价升水 24.02% |
| 3 | 2026-12-16T05:22:42.35+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.4781B |
| 4 | 2026-12-16T05:31:15.25+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -17.76%; `high_hold_holder_shrink`: 峰值秒持币 74 → 现 69（Δ-5 / -6.76%） |
| 5 | 2026-12-16T05:22:45.5+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 65.4%; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.4781B; `mm_reg_act15s_overheated`: 15s总成交额 4.194450096074778B |
| 6 | 2026-12-16T05:26:17.9+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.76%｜历史最高较首价 229.8%｜近60s笔数 23; `high_hold_60s_band`: 60秒涨幅 30.13%; `high_hold_mean180_premium`: 较近180s均笔价升水 32.21% |

##### w1 · BRRRRR (`0xf15e27d17351a1817fef895e6675b6bab1b07777`) — 最高涨幅 1,128% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_double_giant_block；全部拦截臂=['mm_double_giant_block', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_fast_block_pull', 'mm_first_block_pump_fade', 'mm_early_low_exact_sell']；sole 可单臂放行=True（sole 臂=['mm_early_low_exact_sell']）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit', 'high_momentum_cool_turnover']；legs=['buy_1_26', 'buy_6_25']；primaryArms=['mm_double_giant_block', 'mm_early_low_exact_sell']；soleArms=['mm_early_low_exact_sell']；全部拦截臂=['mm_double_giant_block', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_fast_block_pull', 'mm_first_block_pump_fade', 'mm_early_low_exact_sell']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T16:18:38.6+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.04B; `mm_big_block_buy`: 最大单块买额 1.8B; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 46.62%; `mm_reg_act15s_overheated`: 15s总成交额 9.536242043768898B |
| 2 | 2026-12-17T16:18:34.55+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和3.04B; `mm_fast_block_pull`: 近 10 个有交易块涨幅 103.73%; `mm_big_block_buy`: 最大单块买额 1.8B; `mm_first_block_pump_fade`: 首块较发行价涨幅 65.72%｜首块买额占全部买入 25.76%; `mm_reg_act15s_overheated`: 15s总成交额 7.9579238441420115B |
| 3 | 2026-12-17T16:18:31.4+00:00 | high_momentum_cool_turnover / buy_6_25 (T1) | fp / `mm_early_low_exact_sell` | 是 | `mm_early_low_exact_sell`: 卖单原数卖回占比 0% |

##### w1 · 串子 (`0x6a84438a4b7551529669564022dff424ccd17777`) — 最高涨幅 1,110% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_mean180_premium', 'high_hold_60s_band', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy']；sole 可单臂放行=True（sole 臂=['high_hold_peak_dry']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry']；soleArms=['high_hold_peak_dry']；全部拦截臂=['high_hold_peak_dry', 'high_hold_mean180_premium', 'high_hold_60s_band', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T02:50:17.6+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 7.38%｜历史最高较首价 125.77%｜近60s笔数 14; `high_hold_mean180_premium`: 较近180s均笔价升水 18.27% |
| 2 | 2026-12-16T02:51:26+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 7.38%｜历史最高较首价 136.82%｜近60s笔数 10; `high_hold_60s_band`: 60秒涨幅 -7.01%; `high_hold_holder_shrink`: 峰值秒持币 47 → 现 42（Δ-5 / -10.64%）; `high_hold_sell_tick_heavy`: 买笔占比 56.67% |
| 3 | 2026-12-16T02:51:58.4+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 是 | `high_hold_peak_dry`: 峰后流动性比 7.38%｜历史最高较首价 142.5%｜近60s笔数 13 |

##### w1 · 建 (`0x937f51b3761b85176f4317157d7b5111a3207777`) — 最高涨幅 1,084% · high_mcap · 形态 稳步爬升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_notorious_holder；全部拦截臂=['mm_notorious_holder', 'mm_pulse_leg', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_holder_recent4_weak']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit']；legs=['buy_1_26']；primaryArms=['mm_notorious_holder']；soleArms=[]；全部拦截臂=['mm_notorious_holder', 'mm_pulse_leg', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_holder_recent4_weak']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T14:36:12.95+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通19.97576435959273% 占供应量8.768482926746191%; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 99.01%; `mm_reg_blk_net_buy_weak`: 块窗净买占比 29.55%; `mm_reg_act15s_overheated`: 15s总成交额 6.047000105877316B; `mm_reg_post_gap_buy_thin`: 空档后买入 0.2266B（空档 3s） |
| 2 | 2026-12-17T14:36:17+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通22.564801858878518% 占供应量8.768482926746191%; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 28.16%; `mm_reg_act15s_overheated`: 15s总成交额 5.573911512330462B |
| 3 | 2026-12-17T14:36:09.8+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通20.565738918265616% 占供应量8.768482926746191%; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 98.88%; `mm_reg_act15s_overheated`: 15s总成交额 6.252122506206956B |

##### w1 · ZERODAY (`0xaf6c607cc11588837f56a43a39ffc7bdec9b7777`) — 最高涨幅 1,081% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_multi_wallet_bundle；全部拦截臂=['mm_multi_wallet_bundle', 'mm_reg_act15s_overheated', 'mm_machine_net_buy_heavy', 'mm_fast_block_pull', 'mm_reg_post_gap_buy_thin']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit']；legs=['buy_1_26']；primaryArms=['mm_multi_wallet_bundle', 'mm_machine_net_buy_heavy', 'mm_fast_block_pull']；soleArms=[]；全部拦截臂=['mm_multi_wallet_bundle', 'mm_reg_act15s_overheated', 'mm_machine_net_buy_heavy', 'mm_fast_block_pull', 'mm_reg_post_gap_buy_thin']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T09:08:47.8+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_multi_wallet_bundle` | 否 | `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 83.87%｜每钱包买额中位 0.1349B; `mm_reg_act15s_overheated`: 15s总成交额 4.923528671200828B |
| 2 | 2026-12-17T09:08:55.45+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_machine_net_buy_heavy` | 否 | `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.6926B; `mm_reg_act15s_overheated`: 15s总成交额 8.327637218209395B |
| 3 | 2026-12-17T09:08:51.4+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 81.61%; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 65%｜每钱包买额中位 0.1349B; `mm_reg_act15s_overheated`: 15s总成交额 6.045476203681327B; `mm_reg_post_gap_buy_thin`: 空档后买入 0.0198B（空档 2s） |

##### w1 · 美绵绵祥绵绵善绵绵 (`0xbd3ae345835ed2e668373bcddac595c9511b7777`) — 最高涨幅 926.04% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 2 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_notorious_holder；全部拦截臂=['mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_early_high_ath', 'mm_multi_wallet_bundle', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 2 / 被拦信号 2；pointTypes=['mm_early_confirm', 'market_maker_regular_pit']；legs=['buy_1_26', 'buy_3_29']；primaryArms=['mm_notorious_holder']；soleArms=[]；全部拦截臂=['mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_early_high_ath', 'mm_multi_wallet_bundle', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T10:18:37.15+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通34.50322938538377% 占供应量15.898962141433145%; `mm_giant_buy_block`: 最大单块买额4.17B; `mm_double_giant_block`: 两最大块买额和5.17B; `mm_early_high_ath`: 历史最高较发行地板 361.17% |
| 2 | 2026-12-17T10:18:38.95+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通31.550010663611605% 占供应量19.245784377398103%; `mm_giant_buy_block`: 最大单块买额4.17B; `mm_double_giant_block`: 两最大块买额和6B; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 91.89%｜每钱包买额中位 0.0688B; `mm_big_block_buy`: 最大单块买额 4.17B; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 48.7%; `mm_reg_act15s_overheated`: 15s总成交额 15.275268721895776B |

##### w1 · GalaxyCoin (`0x83677d2895c4d735eac5c4fbb62ed998b194ffff`) — 最高涨幅 923.53% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_sell_tick_heavy', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'high_hold_peak_dry']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_sell_tick_heavy', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'high_hold_peak_dry']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T12:12:37.9+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -10.04%; `high_hold_sell_tick_heavy`: 买笔占比 53.72% |
| 2 | 2026-12-17T12:20:44.8+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -46.53%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -24.87%; `high_hold_sell_tick_heavy`: 买笔占比 54.11%; `high_hold_act90_heavy`: 90s总成交额 7.28879114450675B |
| 3 | 2026-12-17T12:23:48.85+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.44%｜历史最高较首价 923.53%｜近60s笔数 25; `high_hold_60s_band`: 60秒涨幅 -1.79%; `high_hold_sell_tick_heavy`: 买笔占比 54.13% |

##### w1 · 美善祥 (`0x774e0a50c38cc7b405fd46012b651a219a617777`) — 最高涨幅 920.52% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 2 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_thin_turnover']；sole 可单臂放行=True（sole 臂=['high_hold_60s_band', 'high_hold_thin_turnover']）。
- 信号数 2 / 被拦信号 2；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_thin_turnover']；soleArms=['high_hold_60s_band', 'high_hold_thin_turnover']；全部拦截臂=['high_hold_60s_band', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T07:58:30.45+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 是 | `high_hold_60s_band`: 60秒涨幅 17.3% |
| 2 | 2026-12-16T07:57:40.5+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_thin_turnover` | 是 | `high_hold_thin_turnover`: 市值 12.304664020489696B｜近60s成交额 0.03156811339373756B｜60s换手 0.26% |

##### w1 · BOUNTYLAUNCH (`0x5f262deb44c4d8ae133281c6578296cc00fe7777`) — 最高涨幅 917.57% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_long_gap', 'high_hold_mean180_premium']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry', 'high_hold_long_gap']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_long_gap', 'high_hold_mean180_premium']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T09:15:35.5+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 5.71%｜历史最高较首价 571.13%｜近60s笔数 18; `high_hold_60s_band`: 60秒涨幅 -16.46%; `high_hold_holder_shrink`: 峰值秒持币 140 → 现 113（Δ-27 / -19.29%）; `high_hold_gap90`: 前期20笔后最长空窗 300s｜famous累计买入 0 |
| 2 | 2026-12-17T08:58:56.3+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_long_gap` | 否 | `high_hold_long_gap`: 买前最长 tick 静默 300s｜上次长断档结束距今 589.3s; `high_hold_60s_band`: 60秒涨幅 16.49%; `high_hold_mean180_premium`: 较近180s均笔价升水 14.95%; `high_hold_gap90`: 前期20笔后最长空窗 300s｜famous累计买入 0 |
| 3 | 2026-12-17T08:59:26.45+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 5.71%｜历史最高较首价 260.98%｜近60s笔数 18; `high_hold_mean180_premium`: 较近180s均笔价升水 13.39%; `high_hold_gap90`: 前期20笔后最长空窗 300s｜famous累计买入 0 |

##### w1 · 1比特宇宙 (`0xa01c170840022fcf789baddde13f30e9b4a57777`) — 最高涨幅 899.05% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_thin_turnover', 'high_hold_holder_shrink']；sole 可单臂放行=True（sole 臂=['high_hold_peak_dry']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry']；soleArms=['high_hold_peak_dry']；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_thin_turnover', 'high_hold_holder_shrink']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T11:35:22.45+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 是 | `high_hold_peak_dry`: 峰后流动性比 2.3%｜历史最高较首价 161.59%｜近60s笔数 14 |
| 2 | 2026-12-16T11:35:59.35+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.3%｜历史最高较首价 161.59%｜近60s笔数 5; `high_hold_60s_band`: 60秒涨幅 19.17%; `high_hold_thin_turnover`: 市值 17.947024900000002B｜近60s成交额 0.4345559501150569B｜60s换手 2.42% |
| 3 | 2026-12-16T11:34:49.15+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.31%｜历史最高较首价 161.59%｜近60s笔数 13; `high_hold_60s_band`: 60秒涨幅 -1.56%; `high_hold_holder_shrink`: 峰值秒持币 52 → 现 47（Δ-5 / -9.62%） |

##### w1 · 福咩咩 (`0x88d10602b22f49245f0147efd7bfd1dacce14444`) — 最高涨幅 845.49% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_sell_tick_heavy', 'stuffing_gate', 'high_hold_peak_dry']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_sell_tick_heavy', 'stuffing_gate', 'high_hold_peak_dry']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T09:02:47.15+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -18.66%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -19.77%; `high_hold_sell_tick_heavy`: 买笔占比 51.61%; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 2 | 2026-12-17T09:05:40.85+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 7.15%｜历史最高较首价 845.49%｜近60s笔数 14; `high_hold_sell_tick_heavy`: 买笔占比 51.47%; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 3 | 2026-12-17T08:40:38.3+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -28.97%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -21.81%; `high_hold_sell_tick_heavy`: 买笔占比 51.34%; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |

##### w1 · Devbuy (`0x870724bf35cd8c773b619e29d95b9b1566327777`) — 最高涨幅 833.89% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 4 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy', 'mm_exact_roundtrip', 'mm_top2_bundle_hold_low', 'high_hold_peak_dry', 'high_hold_thin_turnover']；sole 可单臂放行=True（sole 臂=['high_hold_peak_dry']）。
- 信号数 4 / 被拦信号 4；pointTypes=['high_hold_retail', 'market_maker_late_pit']；legs=['buy_2_27', 'buy_4_31']；primaryArms=['high_hold_60s_band', 'mm_exact_roundtrip', 'high_hold_peak_dry']；soleArms=['high_hold_peak_dry']；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy', 'mm_exact_roundtrip', 'mm_top2_bundle_hold_low', 'high_hold_peak_dry', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T11:08:29.65+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 27.9%; `high_hold_mean180_premium`: 较近180s均笔价升水 16.05%; `high_hold_near_peak_high_cap`: 市值 22.614824682000002B｜距峰回撤 13.06%; `high_hold_act90_heavy`: 90s总成交额 11.732913341068121B |
| 2 | 2026-12-16T11:06:02.5+00:00 | market_maker_late_pit / buy_4_31 (T1) | fp / `mm_exact_roundtrip` | 否 | `mm_exact_roundtrip`: 原数卖回卖单占比 66.67%｜跨地址同额配对 7 笔｜同钱包往返钱包占比 26.47%; `mm_top2_bundle_hold_low`: 前两大捆绑簇持仓占流通 28.2%｜famous买入 0.88 BNB |
| 3 | 2026-12-16T12:10:49.8+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4.34%｜历史最高较首价 833.89%｜近60s笔数 13; `high_hold_thin_turnover`: 市值 23.164421305999998B｜近60s成交额 0.6569353632653768B｜60s换手 2.84% |
| 4 | 2026-12-16T12:10:19.2+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 是 | `high_hold_peak_dry`: 峰后流动性比 4.34%｜历史最高较首价 833.89%｜近60s笔数 20 |

##### w1 · Privacymaxxing (`0xa54a73173d35986a8b77f3273c3fa28434e67777`) — 最高涨幅 817.61% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_sell_tick_heavy', 'high_hold_60s_band', 'high_hold_act90_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry', 'high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_sell_tick_heavy', 'high_hold_60s_band', 'high_hold_act90_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T08:15:52.2+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.24%｜历史最高较首价 217.77%｜近60s笔数 11; `high_hold_sell_tick_heavy`: 买笔占比 51.91% |
| 2 | 2026-12-16T08:14:15+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -29.75%; `high_hold_sell_tick_heavy`: 买笔占比 51.84%; `high_hold_act90_heavy`: 90s总成交额 8.202939063083292B |
| 3 | 2026-12-16T08:15:21.6+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.24%｜历史最高较首价 217.77%｜近60s笔数 22; `high_hold_sell_tick_heavy`: 买笔占比 52.01% |

##### w1 · ONE (`0x2d0d1a9374a3e46ca9ee53ab8c28ba5bdd1c7777`) — 最高涨幅 812.66% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_holder_recent4_weak；全部拦截臂=['mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_heavy_sell_pressure', 'mm_pulse_leg', 'mm_reg_post_gap_buy_thin']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['market_maker_regular_pit']；legs=['buy_1_26']；primaryArms=['mm_holder_recent4_weak', 'mm_heavy_sell_pressure', 'mm_pulse_leg']；soleArms=[]；全部拦截臂=['mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_heavy_sell_pressure', 'mm_pulse_leg', 'mm_reg_post_gap_buy_thin']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T13:58:43.3+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_holder_recent4_weak` | 否 | `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 1.4441B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 31.21%; `mm_reg_act15s_overheated`: 15s总成交额 5.824812920547258B |
| 2 | 2026-12-16T13:58:59.05+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-15.28% 买点价较发行价231.77%; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.746B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -15.28%; `mm_reg_act15s_overheated`: 15s总成交额 11.540537961399178B |
| 3 | 2026-12-16T13:58:46.45+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 1.4441B; `mm_reg_act15s_overheated`: 15s总成交额 4.5546884506223035B; `mm_reg_post_gap_buy_thin`: 空档后买入 0.3861B（空档 1s） |

##### w1 · KATAKANA (`0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777`) — 最高涨幅 805.92% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_ma60_deep_fall']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T22:46:39.45+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4.29%｜历史最高较首价 805.92%｜近60s笔数 18; `high_hold_60s_band`: 60秒涨幅 -4.46% |
| 2 | 2026-12-17T21:37:50.35+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -33.94%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -34.19%; `high_hold_act90_heavy`: 90s总成交额 19.09794935448879B |
| 3 | 2026-12-17T21:38:27.25+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_ma60_deep_fall` | 否 | `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -18.7%; `high_hold_act90_heavy`: 90s总成交额 15.560946081107321B |

##### w1 · 三阳开泰 (`0x2c1aab2c81b283c58d7c84def3fb9d7d1389ffff`) — 最高涨幅 715.89% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T22:57:19.05+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -39.83%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -29.66%; `high_hold_holder_shrink`: 峰值秒持币 107 → 现 96（Δ-11 / -10.28%）; `high_hold_sell_tick_heavy`: 买笔占比 49.31%; `high_hold_act90_heavy`: 90s总成交额 7.142285666796447B |
| 2 | 2026-12-16T22:59:27.75+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -35.49%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -22.57%; `high_hold_holder_shrink`: 峰值秒持币 107 → 现 87（Δ-20 / -18.69%）; `high_hold_sell_tick_heavy`: 买笔占比 49.32% |
| 3 | 2026-12-16T22:57:49.2+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -40.92%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -28.29%; `high_hold_holder_shrink`: 峰值秒持币 107 → 现 96（Δ-11 / -10.28%）; `high_hold_sell_tick_heavy`: 买笔占比 48.96%; `high_hold_act90_heavy`: 90s总成交额 10.416942971309036B |

##### w1 · SpaceChip (`0x06b2af596ffdefd98c4292990244f2907b4f7777`) — 最高涨幅 703.72% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T20:56:12.15+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 26.11%; `high_hold_mean180_premium`: 较近180s均笔价升水 26.62% |
| 2 | 2026-12-16T20:57:56.55+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 25.7%; `high_hold_mean180_premium`: 较近180s均笔价升水 31.05%; `high_hold_near_peak_high_cap`: 市值 21.706900635287532B｜距峰回撤 7.21%; `high_hold_act90_heavy`: 90s总成交额 7.779885816817447B |
| 3 | 2026-12-16T20:56:44.1+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 27.16%; `high_hold_mean180_premium`: 较近180s均笔价升水 16.85% |

##### w1 · 笨笨 (`0x2b457029a3e06fa619b84a5ef97a2e5128bf7777`) — 最高涨幅 695.57% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_mean180_premium']；sole 可单臂放行=True（sole 臂=['high_hold_near_peak_high_cap']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_near_peak_high_cap']；soleArms=['high_hold_near_peak_high_cap']；全部拦截臂=['high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_mean180_premium']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T23:32:38.05+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -20.25%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -17.63% |
| 2 | 2026-12-17T23:31:43.15+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_near_peak_high_cap` | 是 | `high_hold_near_peak_high_cap`: 市值 20.834312424536478B｜距峰回撤 18.95% |
| 3 | 2026-12-17T23:30:49.6+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 46.06%; `high_hold_mean180_premium`: 较近180s均笔价升水 34.34%; `high_hold_near_peak_high_cap`: 市值 23.490590733526762B｜距峰回撤 0% |

##### w1 · 烤了熊 (`0x4c8382a3b1caba4e072b2ae9aaa533be521b7777`) — 最高涨幅 685.69% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_ma60_deep_fall', 'high_hold_60s_band', 'high_hold_act90_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry', 'high_hold_ma60_deep_fall', 'high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_ma60_deep_fall', 'high_hold_60s_band', 'high_hold_act90_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T09:29:42.45+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 3.29%｜历史最高较首价 685.69%｜近60s笔数 17; `high_hold_holder_shrink`: 峰值秒持币 159 → 现 124（Δ-35 / -22.01%）; `high_hold_sell_tick_heavy`: 买笔占比 55.12% |
| 2 | 2026-12-16T09:29:06+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_ma60_deep_fall` | 否 | `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -25.88%; `high_hold_holder_shrink`: 峰值秒持币 159 → 现 121（Δ-38 / -23.9%）; `high_hold_sell_tick_heavy`: 买笔占比 55% |
| 3 | 2026-12-16T09:28:11.1+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -37.04%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -33.13%; `high_hold_holder_shrink`: 峰值秒持币 159 → 现 123（Δ-36 / -22.64%）; `high_hold_sell_tick_heavy`: 买笔占比 54.69%; `high_hold_act90_heavy`: 90s总成交额 9.012324385232548B |

##### w1 · 善绵绵 (`0x72cf4057aeebcf1af0d9dec0b44e5436864cffff`) — 最高涨幅 661.5% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_gap90', 'stuffing_gate', 'high_hold_holder_shrink', 'high_hold_thin_turnover']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_holder_shrink', 'high_hold_thin_turnover']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_gap90', 'stuffing_gate', 'high_hold_holder_shrink', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T10:49:41.5+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 28.7%; `high_hold_mean180_premium`: 较近180s均笔价升水 22.58%; `high_hold_gap90`: 前期20笔后最长空窗 147s｜famous累计买入 0.4640829970413253; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 2 | 2026-12-17T10:53:41.5+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_holder_shrink` | 否 | `high_hold_holder_shrink`: 峰值秒持币 68 → 现 60（Δ-8 / -11.76%）; `high_hold_gap90`: 前期20笔后最长空窗 147s｜famous累计买入 0.4640829970413253; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |
| 3 | 2026-12-17T10:52:34+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_thin_turnover` | 否 | `high_hold_thin_turnover`: 市值 13.584517971865367B｜近60s成交额 0.33905902428734935B｜60s换手 2.50%; `high_hold_holder_shrink`: 峰值秒持币 68 → 现 55（Δ-13 / -19.12%）; `high_hold_gap90`: 前期20笔后最长空窗 147s｜famous累计买入 0.4640829970413253; `stuffing_gate`: 同块等额买入最大簇 11 钱包 |

##### w1 · 我踏羊来了 (`0x34445d3e72b594bcbb9724cd9b8d5997fc227777`) — 最高涨幅 654.41% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_thin_roundtrip', 'high_hold_gap90', 'high_hold_thin_turnover']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_peak_dry']；soleArms=[]；全部拦截臂=['high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_thin_roundtrip', 'high_hold_gap90', 'high_hold_thin_turnover']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T07:59:02.4+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4.97%｜历史最高较首价 181.8%｜近60s笔数 11; `high_hold_long_gap`: 买前最长 tick 静默 486s｜上次长断档结束距今 401.4s; `high_hold_thin_roundtrip`: 原数卖回占比 61.63%｜跨地址同额配对 8 笔｜笔均/全市场笔均 5.2%; `high_hold_gap90`: 前期20笔后最长空窗 486s｜famous累计买入 0 |
| 2 | 2026-12-16T07:58:29.55+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4.97%｜历史最高较首价 181.8%｜近60s笔数 3; `high_hold_long_gap`: 买前最长 tick 静默 486s｜上次长断档结束距今 368.55s; `high_hold_thin_turnover`: 市值 17.999909144B｜近60s成交额 0.2564782420715054B｜60s换手 1.42%; `high_hold_gap90`: 前期20笔后最长空窗 486s｜famous累计买入 0 |
| 3 | 2026-12-16T07:59:34.35+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 4.97%｜历史最高较首价 181.8%｜近60s笔数 7; `high_hold_long_gap`: 买前最长 tick 静默 486s｜上次长断档结束距今 433.35s; `high_hold_thin_turnover`: 市值 18.635763759B｜近60s成交额 0.14861701500700933B｜60s换手 0.80%; `high_hold_gap90`: 前期20笔后最长空窗 486s｜famous累计买入 0 |

##### w1 · 羊羊得亿 (`0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444`) — 最高涨幅 633.14% · high_mcap · 形态 慢热低早期活跃（长时爬升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_gap90', 'high_hold_ma60_deep_fall']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_gap90', 'high_hold_ma60_deep_fall']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T14:45:38.3+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 27.75%; `high_hold_mean180_premium`: 较近180s均笔价升水 22.34%; `high_hold_gap90`: 前期20笔后最长空窗 118s｜famous累计买入 0 |
| 2 | 2026-12-16T14:46:09.8+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 17.85%; `high_hold_gap90`: 前期20笔后最长空窗 118s｜famous累计买入 0 |
| 3 | 2026-12-16T15:00:17.1+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -29.03%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -23.57% |

##### w1 · NPC (`0x83c4686c98ca07a0b1f7d6b31ae436488185ffff`) — 最高涨幅 619.5% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_near_peak_high_cap', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_ma60_deep_fall']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_sell_tick_heavy']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_near_peak_high_cap', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_ma60_deep_fall']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T07:05:50.75+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 26.16%; `high_hold_near_peak_high_cap`: 市值 23.002976061000002B｜距峰回撤 12.43%; `high_hold_sell_tick_heavy`: 买笔占比 51.28%; `high_hold_act90_heavy`: 90s总成交额 13.469177748820078B |
| 2 | 2026-12-17T07:10:15.8+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -34.98%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -23.8%; `high_hold_sell_tick_heavy`: 买笔占比 42.16%; `high_hold_act90_heavy`: 90s总成交额 10.592281758473215B |
| 3 | 2026-12-17T07:04:56.3+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_sell_tick_heavy` | 否 | `high_hold_sell_tick_heavy`: 买笔占比 51.34%; `high_hold_act90_heavy`: 90s总成交额 14.438200789363902B |

##### w1 · 人生不打羊 (`0xd31e43089f86bee42f3fbd9663dd8cefd9717777`) — 最高涨幅 619.32% · high_mcap · 形态 稳步爬升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_thin_roundtrip', 'high_hold_gap90', 'high_hold_sell_tick_heavy', 'high_hold_ma60_deep_fall']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_thin_roundtrip', 'high_hold_ma60_deep_fall']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_thin_roundtrip', 'high_hold_gap90', 'high_hold_sell_tick_heavy', 'high_hold_ma60_deep_fall']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T15:01:04.35+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 19.89%; `high_hold_thin_roundtrip`: 原数卖回占比 84.98%｜跨地址同额配对 750 笔｜笔均/全市场笔均 17.5%; `high_hold_gap90`: 前期20笔后最长空窗 245s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 54.46% |
| 2 | 2026-12-16T15:01:34.5+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_thin_roundtrip` | 否 | `high_hold_thin_roundtrip`: 原数卖回占比 85.14%｜跨地址同额配对 764 笔｜笔均/全市场笔均 3.7%; `high_hold_gap90`: 前期20笔后最长空窗 245s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 54.42% |
| 3 | 2026-12-16T15:00:29.7+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_ma60_deep_fall` | 否 | `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -16.54%; `high_hold_gap90`: 前期20笔后最长空窗 245s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 54.27% |

##### w1 · 我不打羊 (`0x589c2d7f4bfd928195b070b8d9b57a6167237777`) — 最高涨幅 612.28% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_long_gap；全部拦截臂=['high_hold_long_gap', 'high_hold_thin_roundtrip', 'high_hold_gap90', 'high_hold_sell_tick_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_long_gap']；soleArms=[]；全部拦截臂=['high_hold_long_gap', 'high_hold_thin_roundtrip', 'high_hold_gap90', 'high_hold_sell_tick_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T06:21:47.5+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_long_gap` | 否 | `high_hold_long_gap`: 买前最长 tick 静默 1994s｜上次长断档结束距今 246.5s; `high_hold_thin_roundtrip`: 原数卖回占比 94.14%｜跨地址同额配对 666 笔｜笔均/全市场笔均 13.4%; `high_hold_gap90`: 前期20笔后最长空窗 1994s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 51.99% |
| 2 | 2026-12-16T06:22:51.4+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_long_gap` | 否 | `high_hold_long_gap`: 买前最长 tick 静默 1994s｜上次长断档结束距今 310.4s; `high_hold_thin_roundtrip`: 原数卖回占比 94.21%｜跨地址同额配对 685 笔｜笔均/全市场笔均 11.2%; `high_hold_gap90`: 前期20笔后最长空窗 1994s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 51.96% |
| 3 | 2026-12-16T06:22:19.45+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_long_gap` | 否 | `high_hold_long_gap`: 买前最长 tick 静默 1994s｜上次长断档结束距今 278.45s; `high_hold_thin_roundtrip`: 原数卖回占比 94.17%｜跨地址同额配对 677 笔｜笔均/全市场笔均 11.2%; `high_hold_gap90`: 前期20笔后最长空窗 1994s｜famous累计买入 0; `high_hold_sell_tick_heavy`: 买笔占比 51.97% |

##### w1 · FOS (`0xbf72f2c35c4b11a7b591aa66d54cd4595c5a7777`) — 最高涨幅 597.4% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 7 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_notorious_holder；全部拦截臂=['mm_notorious_holder', 'mm_double_giant_block', 'mm_multi_wallet_bundle', 'mm_big_block_buy', 'mm_dev_partial_sell', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'mm_heavy_sell_pressure', 'high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_thin_turnover', 'mm_early_high_ath']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 7 / 被拦信号 7；pointTypes=['market_maker_regular_pit', 'high_hold_retail', 'mm_early_confirm']；legs=['buy_1_26', 'buy_2_27', 'buy_3_29']；primaryArms=['mm_notorious_holder', 'high_hold_holder_shrink', 'mm_heavy_sell_pressure', 'mm_double_giant_block', 'high_hold_peak_dry']；soleArms=[]；全部拦截臂=['mm_notorious_holder', 'mm_double_giant_block', 'mm_multi_wallet_bundle', 'mm_big_block_buy', 'mm_dev_partial_sell', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'mm_heavy_sell_pressure', 'high_hold_peak_dry', 'high_hold_60s_band', 'high_hold_thin_turnover', 'mm_early_high_ath']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T10:05:07.85+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通14.095980478302476% 占供应量8.283917002390705%; `mm_double_giant_block`: 两最大块买额和5.14B; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 78.95%｜每钱包买额中位 0.1202B; `mm_big_block_buy`: 最大单块买额 2.68B; `mm_dev_partial_sell`: dev 自买 9.48%｜当前留存 6.07%｜留存比 64%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 2.0399B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 45.16%; `mm_reg_act15s_overheated`: 15s总成交额 18.768755054617642B |
| 2 | 2026-12-16T10:15:20.5+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_holder_shrink` | 否 | `high_hold_holder_shrink`: 峰值秒持币 311 → 现 224（Δ-87 / -27.97%）; `high_hold_sell_tick_heavy`: 买笔占比 50.27% |
| 3 | 2026-12-16T10:05:21.8+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-14.27% 买点价较发行价285.71%; `mm_double_giant_block`: 两最大块买额和5.14B; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 81.51%｜每钱包买额中位 0.099B; `mm_big_block_buy`: 最大单块买额 2.68B; `mm_dev_partial_sell`: dev 自买 9.48%｜当前留存 6.07%｜留存比 64%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 1.069B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -14.27%; `mm_reg_act15s_overheated`: 15s总成交额 28.330192970150947B |
| 4 | 2026-12-16T10:05:11+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和5.14B; `mm_multi_wallet_bundle`: 多钱包捆绑块参与钱包占比 82.28%｜每钱包买额中位 0.1177B; `mm_big_block_buy`: 最大单块买额 2.68B; `mm_dev_partial_sell`: dev 自买 9.48%｜当前留存 6.07%｜留存比 64%; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 2.5175B; `mm_reg_blk_net_buy_weak`: 块窗净买占比 35.1%; `mm_reg_act15s_overheated`: 15s总成交额 23.590617368411614B |
| 5 | 2026-12-16T14:27:42.65+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 5.59%｜历史最高较首价 597.4%｜近60s笔数 10; `high_hold_60s_band`: 60秒涨幅 -1.6%; `high_hold_sell_tick_heavy`: 买笔占比 50.69% |
| 6 | 2026-12-16T14:11:58.55+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 5.59%｜历史最高较首价 597.4%｜近60s笔数 5; `high_hold_thin_turnover`: 市值 19.638064583100647B｜近60s成交额 0.5336481822664686B｜60s换手 2.72%; `high_hold_sell_tick_heavy`: 买笔占比 50.66% |
| 7 | 2026-12-16T10:05:05.15+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_notorious_holder` | 否 | `mm_notorious_holder`: 臭名钱包合计持仓占流通19.45712514668759% 占供应量10.187536987449883%; `mm_double_giant_block`: 两最大块买额和5.14B; `mm_early_high_ath`: 历史最高较发行地板 204.26% |

##### w1 · 몰티즈 (`0x72765abf9d8e333ad22bf6d220664b6799087777`) — 最高涨幅 591.78% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 2 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_holder_shrink；全部拦截臂=['high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_60s_band', 'high_hold_ma60_deep_fall']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 2 / 被拦信号 2；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_holder_shrink', 'high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_60s_band', 'high_hold_ma60_deep_fall']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T16:06:32.2+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_holder_shrink` | 否 | `high_hold_holder_shrink`: 峰值秒持币 160 → 现 85（Δ-75 / -46.88%）; `high_hold_sell_tick_heavy`: 买笔占比 50.88% |
| 2 | 2026-12-16T15:59:07.6+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -20.6%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -17.66%; `high_hold_holder_shrink`: 峰值秒持币 160 → 现 123（Δ-37 / -23.13%）; `high_hold_sell_tick_heavy`: 买笔占比 53.33% |

##### w1 · 未央央 (`0x421505b0319bd66750307a911bf506df4ead7777`) — 最高涨幅 552.53% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_gap90', 'high_hold_peak_dry']；sole 可单臂放行=True（sole 臂=['high_hold_gap90']）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_gap90', 'high_hold_peak_dry']；soleArms=['high_hold_gap90']；全部拦截臂=['high_hold_60s_band', 'high_hold_gap90', 'high_hold_peak_dry']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T00:22:28.5+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 17.61%; `high_hold_gap90`: 前期20笔后最长空窗 132s｜famous累计买入 0 |
| 2 | 2026-12-17T00:23:01.35+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_gap90` | 是 | `high_hold_gap90`: 前期20笔后最长空窗 132s｜famous累计买入 0 |
| 3 | 2026-12-17T00:21:51.6+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 0.51%｜历史最高较首价 112.22%｜近60s笔数 19; `high_hold_60s_band`: 60秒涨幅 -11.55%; `high_hold_gap90`: 前期20笔后最长空窗 132s｜famous累计买入 0 |

##### w1 · OI (`0xfa7fdffb86a2d22c135d69b568f0195154bc7777`) — 最高涨幅 546.07% · high_mcap · 形态 首2分钟急拉见顶
- 不能买总因：共 6 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_pulse_leg；全部拦截臂=['mm_pulse_leg', 'mm_big_block_buy', 'mm_machine_net_buy_heavy', 'mm_reg_act15s_overheated', 'mm_fast_block_pull', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'high_hold_60s_band']；sole 可单臂放行=True（sole 臂=['high_hold_60s_band']）。
- 信号数 6 / 被拦信号 6；pointTypes=['market_maker_regular_pit', 'high_hold_retail']；legs=['buy_1_26', 'buy_2_27']；primaryArms=['mm_pulse_leg', 'mm_fast_block_pull', 'high_hold_ma60_deep_fall', 'high_hold_60s_band']；soleArms=['high_hold_60s_band']；全部拦截臂=['mm_pulse_leg', 'mm_big_block_buy', 'mm_machine_net_buy_heavy', 'mm_reg_act15s_overheated', 'mm_fast_block_pull', 'high_hold_ma60_deep_fall', 'high_hold_act90_heavy', 'high_hold_60s_band']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T13:48:49.45+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_big_block_buy`: 最大单块买额 1.36B; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.6681B |
| 2 | 2026-12-17T13:49:01.15+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_pulse_leg` | 否 | `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_big_block_buy`: 最大单块买额 1.36B; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.6681B; `mm_reg_act15s_overheated`: 15s总成交额 4.65796490170207B |
| 3 | 2026-12-17T13:48:53.5+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_fast_block_pull` | 否 | `mm_fast_block_pull`: 近 10 个有交易块涨幅 140.54%; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_big_block_buy`: 最大单块买额 1.36B; `mm_machine_net_buy_heavy`: 买前180s机器钱包净买入 0.6681B |
| 4 | 2026-12-17T13:52:51.1+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_ma60_deep_fall` | 否 | `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -31.49%; `high_hold_act90_heavy`: 90s总成交额 10.584720708735713B |
| 5 | 2026-12-17T13:52:08.8+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -43.88%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -27.78%; `high_hold_act90_heavy`: 90s总成交额 12.129168612224262B |
| 6 | 2026-12-17T13:53:27.1+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 是 | `high_hold_60s_band`: 60秒涨幅 -9.46% |

##### w1 · Intismeran (`0x2d1421c73f164b6a402c24c645e55cb3ca497777`) — 最高涨幅 532.11% · high_mcap · 形态 回调后再启动（多段拉升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_thin_turnover', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band', 'high_hold_holder_shrink', 'high_hold_thin_turnover']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_thin_turnover', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T12:16:08.5+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -1.62%; `high_hold_thin_turnover`: 市值 24.76995250328733B｜近60s成交额 0.4988027468426062B｜60s换手 2.01%; `high_hold_holder_shrink`: 峰值秒持币 156 → 现 119（Δ-37 / -23.72%）; `high_hold_sell_tick_heavy`: 买笔占比 48.85% |
| 2 | 2026-12-17T12:14:26.8+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_holder_shrink` | 否 | `high_hold_holder_shrink`: 峰值秒持币 156 → 现 116（Δ-40 / -25.64%）; `high_hold_sell_tick_heavy`: 买笔占比 48.45% |
| 3 | 2026-12-17T12:15:35.2+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_thin_turnover` | 否 | `high_hold_thin_turnover`: 市值 24.681695667922497B｜近60s成交额 0.6349473437533734B｜60s换手 2.57%; `high_hold_holder_shrink`: 峰值秒持币 156 → 现 118（Δ-38 / -24.36%）; `high_hold_sell_tick_heavy`: 买笔占比 48.79% |

##### w1 · ONE (`0x3160de2203470e41e10e4df84272d75c4e6a7777`) — 最高涨幅 523.18% · high_mcap · 形态 震荡上行（回撤大/方向反复）
- 不能买总因：共 7 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=mm_double_giant_block；全部拦截臂=['mm_double_giant_block', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_peak_dry', 'high_hold_mean180_premium', 'mm_pulse_leg', 'mm_reg_post_gap_buy_thin', 'mm_post_peak_dry', 'mm_holder_fast_drawdown_rebound']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 7 / 被拦信号 7；pointTypes=['market_maker_regular_pit', 'high_hold_retail', 'mm_early_confirm']；legs=['buy_1_26', 'buy_2_27', 'buy_3_29']；primaryArms=['mm_double_giant_block', 'high_hold_60s_band', 'high_hold_peak_dry']；soleArms=[]；全部拦截臂=['mm_double_giant_block', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_60s_band', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_peak_dry', 'high_hold_mean180_premium', 'mm_pulse_leg', 'mm_reg_post_gap_buy_thin', 'mm_post_peak_dry', 'mm_holder_fast_drawdown_rebound']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-16T14:52:15.45+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.8B; `mm_burst_then_dry`: 最大单块买额 1.44B｜峰后流动性比 12.38%; `mm_holder_stall`: 持有人数中位数 未上升; `mm_exact_roundtrip`: 原数卖回卖单占比 65.96%｜跨地址同额配对 4 笔｜同钱包往返钱包占比 34.15%; `mm_big_block_buy`: 最大单块买额 1.44B; `mm_low_block_liquidity`: 块成交额中位 0.2079B｜买笔占比 64.12%｜0.19B级买家 24; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 23.02%; `mm_reg_act15s_overheated`: 15s总成交额 6.953256773898391B |
| 2 | 2026-12-16T14:57:58.5+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -20.61%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -26.26%; `high_hold_holder_shrink`: 峰值秒持币 111 → 现 98（Δ-13 / -11.71%）; `high_hold_sell_tick_heavy`: 买笔占比 53.77%; `high_hold_act90_heavy`: 90s总成交额 6.7865963927833635B |
| 3 | 2026-12-16T14:58:40.8+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 6.41%｜历史最高较首价 523.18%｜近60s笔数 19; `high_hold_60s_band`: 60秒涨幅 35.76%; `high_hold_mean180_premium`: 较近180s均笔价升水 14.48%; `high_hold_holder_shrink`: 峰值秒持币 111 → 现 102（Δ-9 / -8.11%）; `high_hold_sell_tick_heavy`: 买笔占比 54.23%; `high_hold_act90_heavy`: 90s总成交额 7.4147252760610876B |
| 4 | 2026-12-16T14:57:18.9+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -29.17%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -23.52%; `high_hold_holder_shrink`: 峰值秒持币 111 → 现 98（Δ-13 / -11.71%）; `high_hold_sell_tick_heavy`: 买笔占比 53.01% |
| 5 | 2026-12-16T14:52:12.3+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.8B; `mm_pulse_leg`: 腿内最大 10 秒桶涨幅占全腿 100%; `mm_burst_then_dry`: 最大单块买额 1.44B｜峰后流动性比 9.95%; `mm_exact_roundtrip`: 原数卖回卖单占比 70.27%｜跨地址同额配对 4 笔｜同钱包往返钱包占比 30%; `mm_big_block_buy`: 最大单块买额 1.44B; `mm_low_block_liquidity`: 块成交额中位 0.2B｜买笔占比 66.06%｜0.19B级买家 24; `mm_reg_blk_net_buy_weak`: 块窗净买占比 34.43%; `mm_reg_act15s_overheated`: 15s总成交额 6.046138217526441B; `mm_reg_post_gap_buy_thin`: 空档后买入 0.0198B（空档 2s） |
| 6 | 2026-12-16T14:52:09.15+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.8B; `mm_burst_then_dry`: 最大单块买额 1.44B｜峰后流动性比 10.18%; `mm_exact_roundtrip`: 原数卖回卖单占比 72.22%｜跨地址同额配对 4 笔｜同钱包往返钱包占比 34.43%; `mm_big_block_buy`: 最大单块买额 1.44B; `mm_low_block_liquidity`: 块成交额中位 0.2079B｜买笔占比 63.64%｜0.19B级买家 24; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 15.7%; `mm_reg_act15s_overheated`: 15s总成交额 5.719313754117118B |
| 7 | 2026-12-16T14:51:17.4+00:00 | mm_early_confirm / buy_3_29 (T1) | fp / `mm_double_giant_block` | 否 | `mm_double_giant_block`: 两最大块买额和2.8B; `mm_burst_then_dry`: 最大单块买额 1.44B｜峰后流动性比 11.27%; `mm_post_peak_dry`: 峰后流动性比 11.27%; `mm_holder_fast_drawdown_rebound`: 回撤 5(3块)｜单块回升 +11｜拉回 2块/1000ms |

##### w1 · 我在北京 (`0x3679d962fee8f06deeab175a0f760e522b3e7777`) — 最高涨幅 512.73% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 9 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_peak_dry；全部拦截臂=['high_hold_peak_dry', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'mm_giant_buy_block', 'high_hold_60s_band', 'mm_heavy_sell_pressure', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_ma60_deep_fall']；sole 可单臂放行=True（sole 臂=['mm_giant_buy_block']）。
- 信号数 9 / 被拦信号 9；pointTypes=['high_hold_retail', 'mm_early_organic_momentum', 'market_maker_regular_pit', 'high_momentum_cool_turnover']；legs=['buy_1_26', 'buy_2_27', 'buy_5_24', 'buy_6_25']；primaryArms=['high_hold_peak_dry', 'mm_giant_buy_block', 'mm_heavy_sell_pressure']；soleArms=['mm_giant_buy_block']；全部拦截臂=['high_hold_peak_dry', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy', 'mm_giant_buy_block', 'high_hold_60s_band', 'mm_heavy_sell_pressure', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'mm_burst_then_dry', 'mm_holder_stall', 'mm_big_block_buy', 'mm_holder_recent4_weak', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'high_hold_ma60_deep_fall']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T16:16:32.15+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.05%｜历史最高较首价 512.73%｜近60s笔数 12; `high_hold_holder_shrink`: 峰值秒持币 123 → 现 96（Δ-27 / -21.95%）; `high_hold_sell_tick_heavy`: 买笔占比 56.68% |
| 2 | 2026-12-17T15:58:02+00:00 | mm_early_organic_momentum / buy_5_24 (T1) | fp / `mm_giant_buy_block` | 是 | `mm_giant_buy_block`: 最大单块买额4.99B |
| 3 | 2026-12-17T16:15:55.7+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.05%｜历史最高较首价 512.73%｜近60s笔数 20; `high_hold_60s_band`: 60秒涨幅 -2.11%; `high_hold_holder_shrink`: 峰值秒持币 123 → 现 94（Δ-29 / -23.58%）; `high_hold_sell_tick_heavy`: 买笔占比 56.33% |
| 4 | 2026-12-17T15:58:32.15+00:00 | market_maker_regular_pit / buy_1_26 (T2) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-53.11% 买点价较发行价293.38%; `mm_giant_buy_block`: 最大单块买额4.99B; `mm_double_giant_block`: 两最大块买额和6.72B; `mm_big_buyer_dumping`: 最大单笔买入1.99B 最近一笔卖出距今2.1s; `mm_burst_then_dry`: 最大单块买额 4.99B｜峰后流动性比 5.82%; `mm_holder_stall`: 持有人数中位数 未上升; `mm_big_block_buy`: 最大单块买额 4.99B; `mm_holder_recent4_weak`: 最近4块上涨步数 0/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -53.11%; `mm_reg_act15s_overheated`: 15s总成交额 7.970791527790215B |
| 5 | 2026-12-17T15:58:39.35+00:00 | market_maker_regular_pit / buy_1_26 (T3) | fp / `mm_heavy_sell_pressure` | 否 | `mm_heavy_sell_pressure`: 块窗净额失衡度-28.1% 买点价较发行价286.75%; `mm_giant_buy_block`: 最大单块买额4.99B; `mm_double_giant_block`: 两最大块买额和6.72B; `mm_big_buyer_dumping`: 最大单笔买入1.99B 最近一笔卖出距今2.4s; `mm_burst_then_dry`: 最大单块买额 4.99B｜峰后流动性比 5.07%; `mm_big_block_buy`: 最大单块买额 4.99B; `mm_holder_recent4_weak`: 最近4块上涨步数 2/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 -28.1%; `mm_reg_act15s_overheated`: 15s总成交额 6.124127789385137B |
| 6 | 2026-12-17T15:58:13.7+00:00 | market_maker_regular_pit / buy_1_26 (T1) | fp / `mm_giant_buy_block` | 否 | `mm_giant_buy_block`: 最大单块买额4.99B; `mm_double_giant_block`: 两最大块买额和6.27B; `mm_big_buyer_dumping`: 最大单笔买入1.99B 最近一笔卖出距今1.7s; `mm_burst_then_dry`: 最大单块买额 4.99B｜峰后流动性比 5.72%; `mm_big_block_buy`: 最大单块买额 4.99B; `mm_holder_recent4_weak`: 最近4块上涨步数 1/4; `mm_reg_blk_net_buy_weak`: 块窗净买占比 14.66%; `mm_reg_act15s_overheated`: 15s总成交额 16.99078619457828B |
| 7 | 2026-12-17T15:58:07.4+00:00 | mm_early_organic_momentum / buy_5_24 (T2) | fp / `mm_giant_buy_block` | 否 | `mm_giant_buy_block`: 最大单块买额4.99B; `mm_big_buyer_dumping`: 最大单笔买入1.99B 最近一笔卖出距今2.4s |
| 8 | 2026-12-17T15:58:10.55+00:00 | high_momentum_cool_turnover / buy_6_25 (T1) | fp / `mm_giant_buy_block` | 否 | `mm_giant_buy_block`: 最大单块买额4.99B; `mm_big_buyer_dumping`: 最大单笔买入1.99B 最近一笔卖出距今2.5s |
| 9 | 2026-12-17T16:11:46.4+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_peak_dry` | 否 | `high_hold_peak_dry`: 峰后流动性比 2.05%｜历史最高较首价 512.73%｜近60s笔数 23; `high_hold_60s_band`: 60秒涨幅 -31.76%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -25.86%; `high_hold_holder_shrink`: 峰值秒持币 123 → 现 100（Δ-23 / -18.7%） |

##### w1 · 🛡️ (`0x356077f114cb353b75418a3ae5371be085fbffff`) — 最高涨幅 511.79% · high_mcap · 形态 快速阶梯拉升
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_act90_heavy', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_act90_heavy', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink', 'high_hold_sell_tick_heavy']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-17T07:02:35.9+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -13.74%; `high_hold_mean180_premium`: 较近180s均笔价升水 16.14%; `high_hold_act90_heavy`: 90s总成交额 9.10266494056242B |
| 2 | 2026-12-17T07:05:45.8+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 15.86%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -24.34%; `high_hold_holder_shrink`: 峰值秒持币 133 → 现 111（Δ-22 / -16.54%）; `high_hold_sell_tick_heavy`: 买笔占比 52.24%; `high_hold_act90_heavy`: 90s总成交额 9.7965874324106B |
| 3 | 2026-12-17T07:05:13.85+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -43.01%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -47.14%; `high_hold_holder_shrink`: 峰值秒持币 133 → 现 107（Δ-26 / -19.55%）; `high_hold_sell_tick_heavy`: 买笔占比 51.64%; `high_hold_act90_heavy`: 90s总成交额 11.457453712359477B |

##### w1 · NARRATIVE (`0xa0e5f543b06b3d6141046515f886dca95e6b7777`) — 最高涨幅 501.97% · high_mcap · 形态 慢热低早期活跃（长时爬升）
- 不能买总因：共 3 条 BUY 信号全部被门链拦截；primaryGate=fp，primaryArm=high_hold_60s_band；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink']；sole 可单臂放行=False（sole 臂=[]）。
- 信号数 3 / 被拦信号 3；pointTypes=['high_hold_retail']；legs=['buy_2_27']；primaryArms=['high_hold_60s_band']；soleArms=[]；全部拦截臂=['high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_near_peak_high_cap', 'high_hold_act90_heavy', 'high_hold_ma60_deep_fall', 'high_hold_holder_shrink']

| # | 时间 | 点型/腿 | primaryGate / primaryArm | sole? | 全部拦截臂（条件阈值 → 实际值） |
|---|---|---|---|---|---|
| 1 | 2026-12-18T01:01:35.1+00:00 | high_hold_retail / buy_2_27 (T1) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 66.6%; `high_hold_mean180_premium`: 较近180s均笔价升水 30.21%; `high_hold_near_peak_high_cap`: 市值 24.612909281B｜距峰回撤 13.63%; `high_hold_act90_heavy`: 90s总成交额 10.533344938499212B |
| 2 | 2026-12-18T01:07:09.15+00:00 | high_hold_retail / buy_2_27 (T3) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -18.35%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -16.61%; `high_hold_holder_shrink`: 峰值秒持币 90 → 现 74（Δ-16 / -17.78%）; `high_hold_act90_heavy`: 90s总成交额 13.887068634591147B |
| 3 | 2026-12-18T01:06:35.4+00:00 | high_hold_retail / buy_2_27 (T2) | fp / `high_hold_60s_band` | 否 | `high_hold_60s_band`: 60秒涨幅 -46.15%; `high_hold_ma60_deep_fall`: 近60s均笔价较前60s -50.75%; `high_hold_holder_shrink`: 峰值秒持币 90 → 现 72（Δ-18 / -20%）; `high_hold_act90_heavy`: 90s总成交额 15.384186397611474B |

### 1.3 C / D4 / D3 桶原因

- **C 桶 = 0**：无「过门未成交」金狗。
- **D4 桶 = 0**：无「重放命中未成交」；且 D4 只按基线有效激活类型（8 类/7 条买腿）内判定，不存在未激活类型伪 D4。
- **未决桶 = 0**：w1 唯一深挖失败 `美祥善 0x045556c6b2444e16387ea75065f4de24e0cc7777` 已单票重试成功（tickCount=139、replayHits=[] → D3），合并后清除 replayError；golden-shapes-w1（81/81 failed=0）与 golden-block-w1 已基于合并后文件重跑。

#### D3 零信号 39 只（全部 replayHits=[]，即 7 条激活买腿 condition 重放零命中）

| 窗口 | 代币 | 地址 | 最高涨幅% | 形态 | 活跃度细分 | 首60s 笔/买BNB/钱包 | 见顶s | tickCount |
|---|---|---|---:|---|---|---|---:|---:|
| w0 | 币安不打烊 | `0x3b2b0439b755faf88e10d8c96ecbbf2dfc147777` | 1,196 | 回调后再启动（多段拉升） | low_activity_pullback | 3/0.06/3 | 20,444 | 9721 |
| w0 | 马始皇 | `0x02eac8bca758e3f1176c7892ec5fb658ce9a7777` | 1,192 | 回调后再启动（多段拉升） | mid_high_pullback | 69/6.7/36 | 529 | 663 |
| w0 | 币安人不打羊 | `0x32e51de0ff6c307371ceac7383aec04ee0d87777` | 1,180 | 稳步爬升 | mid_high_steady | 61/3.48/47 | 4,473 | 3481 |
| w0 | 电子羊 | `0x8538cdd6fd820cee7d89a39673c34f6fda007777` | 1,177 | 首2分钟急拉见顶 | high_activity_spike_ladder | 73/20.81/58 | 22 | 73 |
| w0 | Plink | `0xc423edb39a6ca119d747b0ed5174e532dc2e7777` | 1,130 | 快速阶梯拉升 | high_activity_spike_ladder | 115/12.82/64 | 213 | 273 |
| w0 | ZGOAT | `0x0b00494577c64b852a3530bd2069ea88e1b67777` | 1,069 | 回调后再启动（多段拉升） | mid_high_pullback | 29/4.21/16 | 3,828 | 1093 |
| w0 | 善绵绵 | `0x59b97c48fb0bdf6bc43c4152ca3b0ca9f4b87777` | 1,050 | 回调后再启动（多段拉升） | mid_high_pullback | 38/7.13/28 | 998 | 583 |
| w0 | 不打羊就不打烊 | `0x35af26380c7261a77b27d7e56b57c88f1a587777` | 1,011 | 回调后再启动（多段拉升） | low_activity_pullback | 5/1.47/5 | 17,038 | 1197 |
| w0 | Djungelskog | `0x0d3a335ae5257b57511dc2f7a05712f6d75e7777` | 927.01 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 3/0.85/3 | 768 | 121 |
| w0 | SPACESHEEP | `0x1143b5f1519658091c77284bf22e32e2503d7777` | 882.85 | 回调后再启动（多段拉升） | mid_high_pullback | 65/12.03/51 | 3,763 | 703 |
| w0 | WAJ | `0xa411a9d93dc4b02ab695453729927fab61057777` | 866.76 | 回调后再启动（多段拉升） | low_activity_pullback | 1/1/1 | 4,752 | 434 |
| w0 | 币安不打羊 | `0x1ba6cf2480a1d5e6388844ed954b7f1468557777` | 758.79 | 稳步爬升 | mid_high_steady | 27/7.99/27 | 86,286 | 667 |
| w0 | 羊光大道 | `0x801f48c3ee85b65f2541faa9ed026d3e9d907777` | 634.57 | 回调后再启动（多段拉升） | low_activity_pullback | 5/0.8/5 | 69,473 | 5506 |
| w0 | Flap不打羊 | `0xbb5efca18c3c101a27f54acc6208d79921687777` | 586.91 | 回调后再启动（多段拉升） | mid_high_pullback | 67/0.64/28 | 8,230 | 16512 |
| w0 | Santa | `0xb497dd1b52eeec89c2b35270730487cb70607777` | 552.38 | 回调后再启动（多段拉升） | low_activity_pullback | 1/0.72/1 | 5,986 | 999 |
| w1 | TWO | `0x14eb8864d4a84a9bdf41e0fd05fd35a693f3ffff` | 1,349 | 回调后再启动（多段拉升） | mid_high_pullback | 38/9.28/35 | 2,924 | 1866 |
| w1 | 喜气洋洋 | `0x79da8e49da3c4068c633404947e56c7151ed4444` | 1,317 | 回调后再启动（多段拉升） | low_activity_pullback | 1/0.26/1 | 74,060 | 640 |
| w1 | 你放羊过来 | `0xce257a2d3af5b854c918781309bb57e1bff47777` | 1,169 | 快速阶梯拉升 | high_activity_spike_ladder | 103/11.73/62 | 211 | 662 |
| w1 | 恩皮西 | `0xb4230d77bc9b3c520e7fe7dbf6144832c19a7777` | 1,163 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 5/0.15/3 | 833 | 420 |
| w1 | SFM | `0xd7ab9513476ec7f2a27b1d5965ddcfe771637777` | 1,149 | 快速阶梯拉升 | high_activity_spike_ladder | 50/6.84/38 | 221 | 346 |
| w1 | 美祥善 | `0xf6e92c8e808979bbc470f3d0dd54f29b2e7a7777` | 1,122 | 首2分钟急拉见顶 | high_activity_spike_ladder | 145/30.05/92 | 10 | 145 |
| w1 | 咩咩羊 | `0xf131160fdce2b0e6a6c4196177fcad5f6a837777` | 1,109 | 回调后再启动（多段拉升） | low_activity_pullback | 10/0.95/7 | 26,611 | 568 |
| w1 | 火羊 | `0xa453df7cb863a9422746f63c2b6fda89967a7777` | 1,109 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 1/0/1 | 982 | 175 |
| w1 | 未央央 | `0x5e1885efd9bce971afee71c1300419abb2e57777` | 1,051 | 回调后再启动（多段拉升） | mid_high_pullback | 71/3.11/30 | 20,233 | 8929 |
| w1 | YZ | `0x8b03369ced70662b26b06cbf5f771e00b2e67777` | 1,050 | 首2分钟急拉见顶 | high_activity_spike_ladder | 105/16.66/103 | 30 | 105 |
| w1 | 绵绵吉祥喜气洋洋 | `0x1ecb62fa38df6f2d7fbf08d4b8c2bd8044ff7777` | 1,010 | 回调后再启动（多段拉升） | low_activity_pullback | 12/4.21/9 | 61,652 | 418 |
| w1 | 春晚不打羊 | `0xe413ef33afae62b434cdb5c1435ac69bc82c7777` | 991.34 | 回调后再启动（多段拉升） | low_activity_pullback | 1/0/1 | 159,623 | 4125 |
| w1 | 美绵绵祥绵绵善绵绵 | `0x0ca370ec2eb339e9e6b98be18f8b1382642c7777` | 922.31 | 首2分钟急拉见顶 | high_activity_spike_ladder | 9/1.3/7 | 105 | 63 |
| w1 | 像素谷 | `0xd03c0244975e27a9cdf1f58f11b8c9ac9f027777` | 910.67 | 回调后再启动（多段拉升） | low_activity_pullback | 1/1/1 | 143,409 | 613 |
| w1 | RSG | `0x79ac9945818c63654fa860f199ff0814de167777` | 850.03 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 2/1.2/2 | 55,284 | 190 |
| w1 | K线上羊 | `0xf36eaafe8d5150d2f3d3bdeb6a92ceebc1637777` | 752.99 | 首2分钟急拉见顶 | high_activity_spike_ladder | 58/17.14/56 | 15 | 58 |
| w1 | PI | `0x343bf4189679f77a0a507e3a76f7a4b5ecef7777` | 746.27 | 快速阶梯拉升 | high_activity_spike_ladder | 75/10.69/40 | 134 | 285 |
| w1 | 祥绵绵 | `0xd257a47be9b7c7534573b5191863364e18487777` | 737.9 | 稳步爬升 | mid_high_steady | 19/0.25/16 | 11,648 | 9183 |
| w1 | 最牛逼的不打羊 | `0x6d2d51e04fa66b92267273fb32ef8d5d29ea7777` | 726.23 | 回调后再启动（多段拉升） | mid_high_pullback | 56/0.78/25 | 48,393 | 30340 |
| w1 | 美祥善 | `0x045556c6b2444e16387ea75065f4de24e0cc7777` | 652.95 | 首2分钟急拉见顶 | high_activity_spike_ladder | 139/26.96/76 | 15 | 139 |
| w1 | 春晚不打羊 | `0x25c7b164fb515490ce7fb5647b5406386cc27777` | 551.83 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 1/0/1 | 65,046 | 594 |
| w1 | 领头羊 | `0xbf9efbf34f06b82bde896f59cdb29468a4e97777` | 542.41 | 回调后再启动（多段拉升） | low_activity_pullback | 4/0.18/4 | 186,761 | 1377 |
| w1 | 善绵绵 | `0x8c404241312bcb2bad68033f26403472d07d7777` | 537.93 | 慢热低早期活跃（长时爬升） | low_activity_slow_heat | 2/1.03/2 | 1,147 | 787 |
| w1 | 薅羊毛 | `0xc5dbaea572235704c91dc2dc008912c1a2417777` | 532.42 | 稳步爬升 | mid_high_steady | 45/2.06/23 | 3,616 | 8139 |

> 性质：D3 为触发层盲区（零信号、零重放命中），不是保护臂误拦；低活跃长尾 17（慢热 6 + 低活回调 11）与高活跃急拉阶梯 10 / 中高活跃回调 8 / 中高活跃稳步 4 均与现有 7 条买腿条件结构性失配。

## 2. 逐臂「能不能去掉/能不能豁免」评估（blockingArmAssessments，45 条拦住金狗 B 桶的臂）

| 臂 | 家族 | 金狗 B 被拦(票/信号) | 金狗 primary 票 | 金狗 sole 票 | 普通票被拦 | 普通中位最高涨幅 | 五窗 any/sole | sole 静态 hyp300(B) | sole ROI | sole ex-top2 ROI | verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `high_hold_60s_band` | HHR 显式激活保护臂（门控挡住） | 48/100 | 40 | 6 | 190 | 233.24% | 1491/109 | 1.985 | 9.11% | 1.61% | **keep** |
| `high_hold_peak_dry` | HHR 显式激活保护臂（门控挡住） | 28/53 | 28 | 6 | 75 | 216.88% | 563/69 | 1.3 | 9.42% | 1.57% | **exempt_candidate** |
| `mm_reg_act15s_overheated` | 做市系显式激活保护臂（门控挡住） | 27/63 | 0 | 0 | 226 | 166.59% | 1845/21 | -0.213 | -5.08% | -20.33% | **keep** |
| `high_hold_sell_tick_heavy` | HHR 显式激活保护臂（门控挡住） | 25/62 | 1 | 0 | 96 | 218.17% | 891/27 | 0.119 | 2.20% | -4.30% | **keep** |
| `high_hold_act90_heavy` | HHR 显式激活保护臂（门控挡住） | 24/42 | 0 | 0 | 77 | 303.78% | 620/12 | -0.087 | -3.61% | -29.38% | **keep** |
| `high_hold_ma60_deep_fall` | HHR 显式激活保护臂（门控挡住） | 24/39 | 4 | 0 | 77 | 301.36% | 495/1 | -0.079 | -39.25% | — | **keep** |
| `high_hold_holder_shrink` | HHR 显式激活保护臂（门控挡住） | 22/42 | 4 | 0 | 103 | 218.03% | 736/26 | -0.418 | -8.03% | -12.54% | **keep** |
| `mm_reg_blk_net_buy_weak` | 做市系显式激活保护臂（门控挡住） | 22/38 | 1 | 0 | 215 | 165.74% | 1390/7 | -0.278 | -19.85% | -49.19% | **keep** |
| `high_hold_mean180_premium` | HHR 显式激活保护臂（门控挡住） | 21/32 | 0 | 0 | 86 | 222.87% | 508/34 | 0.544 | 8.00% | -0.96% | **keep** |
| `mm_holder_recent4_weak` | 做市系显式激活保护臂（门控挡住） | 18/24 | 1 | 0 | 176 | 161.02% | 943/6 | -0.363 | -30.24% | -43.23% | **keep** |
| `mm_big_block_buy` | 做市系显式激活保护臂（门控挡住） | 17/40 | 0 | 0 | 94 | 178.96% | 953/0 | — | — | — | **keep** |
| `high_hold_thin_turnover` | HHR 显式激活保护臂（门控挡住） | 15/20 | 7 | 2 | 36 | 259.55% | 166/17 | 0.169 | 4.96% | -3.53% | **needs_evidence** |
| `mm_pulse_leg` | 做市系显式激活保护臂（门控挡住） | 15/21 | 8 | 0 | 126 | 146.88% | 621/10 | -0.636 | -31.80% | -38.82% | **keep** |
| `mm_fast_block_pull` | 做市系显式激活保护臂（门控挡住） | 15/17 | 9 | 0 | 99 | 206.01% | 384/10 | -0.409 | -20.43% | -30.10% | **keep** |
| `mm_double_giant_block` | 做市系显式激活保护臂（门控挡住） | 14/37 | 9 | 0 | 90 | 182.52% | 901/14 | 1.587 | 56.70% | -24.66% | **keep** |
| `high_hold_gap90` | HHR 显式激活保护臂（门控挡住） | 13/35 | 2 | 1 | 51 | 196.15% | 485/32 | 0.848 | 13.25% | 7.20% | **needs_evidence** |
| `high_hold_near_peak_high_cap` | HHR 显式激活保护臂（门控挡住） | 13/19 | 2 | 1 | 43 | 274.04% | 262/6 | -0.205 | -17.06% | -28.35% | **keep** |
| `mm_multi_wallet_bundle` | 做市系显式激活保护臂（门控挡住） | 12/21 | 3 | 0 | 60 | 241.12% | 347/6 | -0.571 | -47.61% | -50.33% | **keep** |
| `mm_machine_net_buy_heavy` | 做市系显式激活保护臂（门控挡住） | 12/26 | 1 | 0 | 80 | 169.48% | 721/7 | 1.75 | 124.97% | -3.27% | **keep** |
| `mm_burst_then_dry` | 做市系显式激活保护臂（门控挡住） | 10/17 | 1 | 0 | 51 | 183.53% | 297/0 | — | — | — | **keep** |
| `mm_reg_post_gap_buy_thin` | 做市系显式激活保护臂（门控挡住） | 8/9 | 0 | 0 | 91 | 148.32% | 388/6 | -0.341 | -28.38% | -35.35% | **keep** |
| `high_hold_thin_roundtrip` | HHR 显式激活保护臂（门控挡住） | 7/12 | 3 | 0 | 27 | 177.94% | 117/14 | 0.134 | 4.77% | -1.05% | **keep** |
| `mm_notorious_holder` | 做市系显式激活保护臂（门控挡住） | 7/16 | 6 | 0 | 36 | 193.31% | 332/6 | -0.229 | -19.07% | -38.28% | **keep** |
| `mm_early_high_ath` | 早买系共享保护臂（门控挡住） | 6/8 | 1 | 0 | 77 | 184.86% | 357/53 | 0.292 | 2.75% | -13.76% | **keep** |
| `mm_holder_stall` | 做市系显式激活保护臂（门控挡住） | 6/7 | 1 | 0 | 72 | 167.51% | 297/8 | 0.263 | 16.44% | -33.05% | **keep** |
| `mm_heavy_sell_pressure` | 做市系显式激活保护臂（门控挡住） | 6/9 | 6 | 0 | 46 | 308.38% | 167/0 | — | — | — | **keep** |
| `mm_first_big_buy_blocks` | 做市系显式激活保护臂（门控挡住） | 5/5 | 1 | 1 | 49 | 136.23% | 139/46 | 0.085 | 0.93% | -15.99% | **keep** |
| `mm_early_low_exact_sell` | 早买系共享保护臂（门控挡住） | 5/6 | 1 | 1 | 48 | 129.24% | 194/46 | 0.425 | 4.63% | -16.50% | **keep** |
| `mm_exact_roundtrip` | 做市系显式激活保护臂（门控挡住） | 5/8 | 2 | 0 | 42 | 169.88% | 226/18 | 1.663 | 46.19% | 3.88% | **keep** |
| `mm_dev_partial_sell` | 做市系显式激活保护臂（门控挡住） | 5/8 | 2 | 1 | 29 | 188.48% | 159/6 | 0.074 | 6.19% | -51.53% | **keep** |
| `mm_low_block_liquidity` | 做市系显式激活保护臂（门控挡住） | 5/9 | 1 | 0 | 57 | 164.74% | 291/3 | -0.063 | -10.46% | -28.36% | **keep** |
| `high_hold_long_gap` | HHR 显式激活保护臂（门控挡住） | 5/10 | 3 | 0 | 19 | 194.33% | 153/2 | -0.044 | -11.03% | — | **keep** |
| `mm_giant_buy_block` | 做市系显式激活保护臂（门控挡住） | 4/14 | 2 | 2 | 13 | 372.46% | 118/7 | 0.533 | 38.09% | -40.79% | **keep** |
| `mm_post_peak_dry` | 做市系显式激活保护臂（门控挡住） | 3/3 | 0 | 0 | 56 | 134.22% | 183/32 | -0.954 | -14.91% | -25.06% | **keep** |
| `stuffing_gate` | BP 塞单门（代码门）（门控挡住） | 3/13 | 0 | 0 | 20 | 223.67% | 248/10 | 0.137 | 6.84% | -10.80% | **keep** |
| `mm_top2_bundle_hold_low` | 做市系显式激活保护臂（门控挡住） | 2/2 | 1 | 1 | 10 | 299.72% | 36/27 | -0.249 | -4.61% | -22.61% | **keep** |
| `mm_holder_recent4_no_growth` | 做市系显式激活保护臂（门控挡住） | 2/2 | 0 | 0 | 40 | 124.33% | 104/3 | -0.146 | -24.30% | -50.73% | **keep** |
| `mm_first_block_pump_fade` | 做市系显式激活保护臂（门控挡住） | 2/2 | 0 | 0 | 18 | 113.69% | 150/5 | -0.078 | -7.77% | -35.66% | **keep** |
| `mm_big_buyer_dumping` | 做市系显式激活保护臂（门控挡住） | 2/7 | 0 | 0 | 10 | 243.84% | 58/0 | — | — | — | **keep** |
| `mm_tail_quiet` | 做市系显式激活保护臂（门控挡住） | 2/2 | 1 | 0 | 10 | 221.17% | 28/0 | — | — | — | **keep** |
| `mm_thin_main_blocks` | 做市系显式激活保护臂（门控挡住） | 1/4 | 0 | 0 | 18 | 202.60% | 69/8 | -0.668 | -41.77% | -47.60% | **keep** |
| `mm_uniform_buy_amount` | 做市系显式激活保护臂（门控挡住） | 1/1 | 0 | 0 | 8 | 77.92% | 37/9 | -0.013 | -0.74% | -32.83% | **keep** |
| `dev_unwound` | dev 弱庄显式激活臂（门控挡住） | 1/1 | 1 | 0 | 1 | 180.03% | 15/5 | -0.519 | -51.88% | -60.02% | **keep** |
| `mm_holder_fast_drawdown_rebound` | 做市系显式激活保护臂（门控挡住） | 1/1 | 0 | 0 | 2 | 92.26% | 10/2 | -0.104 | -26.07% | — | **keep** |
| `mm_micro_bundle_streak` | 做市系显式激活保护臂（门控挡住） | 1/4 | 1 | 0 | 3 | 113.46% | 28/1 | -0.07 | -34.77% | — | **keep** |

> 全量逐臂 reasoning / flags / exemptionProposal / exemptionFactorKeys / evidenceRefs / priorVerdict 见 `findings/golden-dog.json#blockingArmAssessments` 与 `findings/golden-dog-mis-injury.json#arms`。

### 2.1 关键臂逐条结论

- **`high_hold_peak_dry` → exempt_candidate**：HHR 显式激活保护臂（门控挡住）：点位形态·冲高后流动性缩水（判据：postPeakLiqPct<=8% ∧ athVsLaunchPct>=100% ∧ relTrades60s<=25（冲高后峰后流动性缩水 ∧ 近 60s 成交稀疏——激活=policy factorCheckArmActivate））。台账/先前结论：T317 续七显式激活臂；T403 复核 sole 80 条：ppl 0–2 −0.25 / 2–4 −0.11（拦对）vs 4–6 +0.19 / 6–8 +0.43（疑似过宽复核点，需引擎 A/B）；w0-w1 无稳健误拦结论。 本轮 PT284/FP142 复核：金狗 B 桶被拦 28 票（w0/w1 合计，信号 53）、primary 28 票、sole 6 票；全信号池 5 窗 any 563 / primary 563 / sole 69 信号；sole 静态 hyp300 1.301B（ROI 9.42%、exTop1 2.8%、exTop2 1.57%、胜率 50.72%）。结论：exempt_candidate（见误伤提案 G-P-20261220-4）。
  - 候选：G-P-20261220-4 postPeakLiqPct 阈值 8→5（豁免 (5,8]，保留 0~5 干涸带拦截）；可行性：可提 A/B（新窄阈值 8→5，非已否决 GD-P-1 8→4）：释放 5~8 带，sole 26 信号 hyp+1.383B / exTop2 +6.1%；须五窗引擎 A/B 验证；注意 GD-P-1 同臂宽阈值已否决。
- **`high_hold_gap90` → needs_evidence**：HHR 显式激活保护臂（门控挡住）：流动性·交易途中90秒空窗（判据：maxTickGapAfter20TradesSec>90s ∧ famousLifetimeBuyBnb<1（空窗开始前累计交易>20 笔后出现 >90s 无成交空窗 ∧ famous 累计买入不足 1.0＝既非前期薄盘、也非高热 famous 票；前期 20 笔内空窗不计 / 键缺席 fail-open——激活=policy factorCheckArmActivate，仅 high_hold_retail））。台账/先前结论：T392 显式臂（maxTickGapAfter20TradesSec>90 ∧ famousLifetimeBuyBnb<1）；T403 sole 45 条信号/38 票；本轮 w0-w1 金狗 sole 各 1 票。 本轮 PT284/FP142 复核：金狗 B 桶被拦 13 票（w0/w1 合计，信号 35）、primary 2 票、sole 1 票；全信号池 5 窗 any 485 / primary 51 / sole 32 信号；sole 静态 hyp300 0.848B（ROI 13.25%、exTop1 9.43%、exTop2 7.2%、胜率 68.75%）。结论：needs_evidence（见误伤提案 G-P-20261220-3）。
  - 候选：G-P-20261220-3 maxTickGapAfter20TradesSec 阈值 90→180s（上一轮提案续评）；可行性：weak/thin：any 放行 exTop2 +2.6%，但 sole exTop2 −2.6%；且与 T405 静态/实盘证据冲突；仅作 thin 复核，不建议优先 A/B。
- **`high_hold_thin_turnover` → needs_evidence**：HHR 显式激活保护臂（门控挡住）：活跃度流动性·高市值低换手空心（判据：marketCap >= 12 ∧ actTotalBnb60s / marketCap < 3%（高市值 ≥12 BNB ∧ 近 60 秒成交额不足市值 3%——换手撑不起市值、高价线靠少量成交撑着——激活=policy factorCheckArmActivate））。台账/先前结论：T344 高点站住显式臂；T403 sole 26 条：<0.01 −0.14 vs 0.02–0.03 +0.33（复核点）。 本轮 PT284/FP142 复核：金狗 B 桶被拦 15 票（w0/w1 合计，信号 20）、primary 7 票、sole 2 票；全信号池 5 窗 any 166 / primary 52 / sole 17 信号；sole 静态 hyp300 0.168B（ROI 4.96%、exTop1 0.29%、exTop2 -3.53%、胜率 41.18%）。结论：needs_evidence（见误伤提案 G-P-20261220-5）。
  - 候选：G-P-20261220-5 marketCap 下限 12→20 BNB（释放 12~20 BNB 低换手带）；可行性：thin/mixed：any 放行 exTop2 +2.8%，但 sole exTop2 −3.5%；金狗 2 只静态收益有限；低优先 backlog。
- **`high_hold_60s_band` → keep**：HHR 显式激活保护臂（门控挡住）：点位形态·60秒涨幅不在缓慢抬升带（判据：chg60Pct >= 0 AND chg60Pct <= 15（只放行 60 秒涨幅 ∈ [0,15] 的缓慢抬升；<0 仍在下跌 或 >15 已急拉追高都拒——激活=policy factorCheckArmActivate））。台账/先前结论：T317 续八三窗引擎 A/B 显著正向（739→433 票、ROI 5.07%→9.83%）；T403 五窗复核 sole <0 167 条 hyp −0.29（拦对）、15–25 +1.05（n34 复核点）、25–50 −0.37；60s_band 首拒后重触发 54/55 前序。改线须引擎 A/B，不因金狗个案豁免。 本轮 PT284/FP142 复核：金狗 B 桶被拦 48 票（w0/w1 合计，信号 100）、primary 40 票、sole 6 票；全信号池 5 窗 any 1491 / primary 1185 / sole 109 信号；sole 静态 hyp300 1.985B（ROI 9.11%、exTop1 4.72%、exTop2 1.61%、胜率 44.95%）。结论：keep（不因金狗个案放宽，维持现有保护/门控；改线须五窗引擎 A/B。）。
- **`mm_giant_buy_block` → keep**：做市系显式激活保护臂（门控挡住）：组织性·巨大购买块（判据：maxBlockBuyBnb>=3B（单个区块内的买入总额，全史最大）——激活=policy factorCheckArmActivate）。台账/先前结论：T424b/T428 五窗复核与既有台账未见 w0-w1 稳健误拦结论；如改线须先全信号静态复核 + 五窗引擎 A/B（红线 15/16）。 本轮 PT284/FP142 复核：金狗 B 桶被拦 4 票（w0/w1 合计，信号 14）、primary 2 票、sole 2 票；全信号池 5 窗 any 118 / primary 56 / sole 7 信号；sole 静态 hyp300 0.533B（ROI 38.09%、exTop1 -3.95%、exTop2 -40.79%、胜率 42.86%）。结论：keep（不因金狗个案放宽，维持现有保护/门控；改线须五窗引擎 A/B。）。
- **`high_hold_sell_tick_heavy` → keep**：HHR 显式激活保护臂（门控挡住）：参与结构·卖笔数占比偏高（判据：buyCountRatioPct <= 56.71%（全生命周期买笔数÷总成交笔数×100；卖单笔数占比 >=43.29%=卖单偏多/承接弱；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦））。台账/先前结论：T432 P-20261220-1 本轮落定（PT284/FP142）：A/B overall +1.27pt/+0.3805B，5/5 窗改善，recent +0.87pt，top5/big/毕业误伤 0，缩量 4.76%；本轮金狗被拦 25 票、primary 1 票、sole 0 票；sole 静态 hyp+0.119B / ex-top2 −4.3% → 维持保护。 本轮 PT284/FP142 复核：金狗 B 桶被拦 25 票（w0/w1 合计，信号 62）、primary 1 票、sole 0 票；全信号池 5 窗 any 891 / primary 40 / sole 27 信号；sole 静态 hyp300 0.119B（ROI 2.2%、exTop1 -1.73%、exTop2 -4.3%、胜率 51.85%）。结论：keep（T432 P-20261220-1 本轮落定（PT284/FP142）：A/B overall +1.27pt/+0.3805B，5/5 窗改善，recent +0.87pt，top5/big/毕业误伤 0，缩量 4.76%；本轮金狗被拦 25 票、primary 1 票、sole 0 票；sole 静态 hyp+0.119B / ex-top2 −4.3% → 维持保护。）。
- **`high_hold_act90_heavy` → keep**：HHR 显式激活保护臂（门控挡住）：点位形态·90秒成交额高位放量后降温（判据：actTotalBnb90s >= 6.7491B（买点前90s买+卖总成交额；HHR已要求30s<=4.5B，90s仍高=放量在30~90s前、最近30s已降温的高位换手；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦））。台账/先前结论：T432 P-20261220-2 本轮落定：A/B +1.11pt/+0.5173B，4/5 窗，recent +1.14pt，毕业误伤 QI 已披露；金狗被拦 24 票、primary 0、sole 0；sole 静态 hyp−0.087B / ex-top2 −29.4% → 维持保护。 本轮 PT284/FP142 复核：金狗 B 桶被拦 24 票（w0/w1 合计，信号 42）、primary 0 票、sole 0 票；全信号池 5 窗 any 620 / primary 12 / sole 12 信号；sole 静态 hyp300 -0.087B（ROI -3.61%、exTop1 -25.35%、exTop2 -29.38%、胜率 25.0%）。结论：keep（T432 P-20261220-2 本轮落定：A/B +1.11pt/+0.5173B，4/5 窗，recent +1.14pt，毕业误伤 QI 已披露；金狗被拦 24 票、primary 0、sole 0；sole 静态 hyp−0.087B / ex-top2 −29.4% → 维持保护。）。
- **`mm_reg_act15s_overheated` → keep**：做市系显式激活保护臂（门控挡住）：点位形态·临近买点成交过热（判据：actTotalBnb15s >= 3.9669B（买点前15s买+卖总成交额含最近10s；过高=临近买点成交过热/追高段；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦））。台账/先前结论：T432 P-20261220-4 本轮落定：A/B +2.47pt/+0.2059B，5/5 窗，recent +1.59pt，缩量 10.88%，bigWinnerMiss 筷子(非毕业)；金狗被拦 27 票、primary 0、sole 0；sole 静态 hyp−0.213B / ex-top2 −20.3% → 维持保护。 本轮 PT284/FP142 复核：金狗 B 桶被拦 27 票（w0/w1 合计，信号 63）、primary 0 票、sole 0 票；全信号池 5 窗 any 1845 / primary 28 / sole 21 信号；sole 静态 hyp300 -0.213B（ROI -5.08%、exTop1 -15.09%、exTop2 -20.33%、胜率 38.1%）。结论：keep（T432 P-20261220-4 本轮落定：A/B +2.47pt/+0.2059B，5/5 窗，recent +1.59pt，缩量 10.88%，bigWinnerMiss 筷子(非毕业)；金狗被拦 27 票、primary 0、sole 0；sole 静态 hyp−0.213B / ex-top2 −20.3% → 维持保护。）。
- **`mm_reg_blk_net_buy_weak` → keep**：做市系显式激活保护臂（门控挡住）：卖压出货·最近9秒净买不占优（判据：blkNetBuyRatioPct <= 50.59%（最近20块≈9s (Σ买−Σ卖)/(Σ买+Σ卖)×100；净买未明显压过卖盘=做市台阶缺净买接力；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦））。台账/先前结论：T432 P-20261220-3 本轮落定：A/B +1.93pt/+0.3384B，5/5 窗，recent +1.53pt，缩量 7.99%；金狗被拦 22 票、primary 1、sole 0；sole 静态 hyp−0.278B / ex-top2 −49.2% → 维持保护。 本轮 PT284/FP142 复核：金狗 B 桶被拦 22 票（w0/w1 合计，信号 38）、primary 1 票、sole 0 票；全信号池 5 窗 any 1390 / primary 66 / sole 7 信号；sole 静态 hyp300 -0.278B（ROI -19.85%、exTop1 -43.48%、exTop2 -49.19%、胜率 14.29%）。结论：keep（T432 P-20261220-3 本轮落定：A/B +1.93pt/+0.3384B，5/5 窗，recent +1.53pt，缩量 7.99%；金狗被拦 22 票、primary 1、sole 0；sole 静态 hyp−0.278B / ex-top2 −49.2% → 维持保护。）。
- **`mm_reg_post_gap_buy_thin` → keep**：做市系显式激活保护臂（门控挡住）：点位形态·上涨腿断档后买盘薄（判据：legMaxGapSec > 0 AND legPostGapBuyBnb <= 0.594B（当前上涨腿有真实时间空档且断档后累计买入<=0.594B=断档后无买盘接力；无空档证据 fail-open——激活=policy factorCheckArmActivate 显式列出才拦））。台账/先前结论：T432 P-20261220-5 本轮落定：A/B +0.61pt/−0.0178B，5/5 窗 ROI 升，recent +0.66pt，缩量 3.23%，毕业误伤 0；金狗被拦 8 票、primary 0、sole 0；sole 静态 hyp−0.341B / ex-top2 −35.4% → 维持保护。 本轮 PT284/FP142 复核：金狗 B 桶被拦 8 票（w0/w1 合计，信号 9）、primary 0 票、sole 0 票；全信号池 5 窗 any 388 / primary 6 / sole 6 信号；sole 静态 hyp300 -0.341B（ROI -28.38%、exTop1 -32.4%、exTop2 -35.35%、胜率 0.0%）。结论：keep（T432 P-20261220-5 本轮落定：A/B +0.61pt/−0.0178B，5/5 窗 ROI 升，recent +0.66pt，缩量 3.23%，毕业误伤 0；金狗被拦 8 票、primary 0、sole 0；sole 静态 hyp−0.341B / ex-top2 −35.4% → 维持保护。）。
- **`high_hold_ma60_deep_fall` → keep**：HHR 显式激活保护臂（门控挡住）：点位形态·买前1分钟均价深跌反抽（判据：priceMa60SlopePct < -15%（近 60s 均笔价 vs 前 60s 均笔价涨跌 % < -15%——买点前 1 分钟整体均价仍在深跌，近 5 秒反弹只是下跌途中反抽；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate））。台账/先前结论：T348 高点站住显式臂；T403 sole 12 条：−30~−20 −0.38 vs −20~−15 +0.45（复核点）。 本轮 PT284/FP142 复核：金狗 B 桶被拦 24 票（w0/w1 合计，信号 39）、primary 4 票、sole 0 票；全信号池 5 窗 any 495 / primary 44 / sole 1 信号；sole 静态 hyp300 -0.078B（ROI -39.25%、exTop1 0%、exTop2 0%、胜率 0.0%）。结论：keep（不因金狗个案放宽，维持现有保护/门控；改线须五窗引擎 A/B。）。
- **`high_hold_holder_shrink` → keep**：HHR 显式激活保护臂（门控挡住）：参与结构·峰后持币人数净减少（判据：holdersNow − holdersAtHigh <= -5 或 降幅 <= -10%（买点时刻持币地址数较历史最高价所在秒结束时净减少 ≥5 个钱包 或 降幅 ≥10%——峰后前期持币者派发、新进散户补不满，高位站不住/没有足够用户接；缺证据 fail-open——激活=policy factorCheckArmActivate））。台账/先前结论：T350 高点站住显式臂；T403 sole 47 条 hyp +0.60（8/4，正向偏误伤复核点，需引擎 A/B）。 本轮 PT284/FP142 复核：金狗 B 桶被拦 22 票（w0/w1 合计，信号 42）、primary 4 票、sole 0 票；全信号池 5 窗 any 736 / primary 86 / sole 26 信号；sole 静态 hyp300 -0.418B（ROI -8.03%、exTop1 -11.36%、exTop2 -12.54%、胜率 38.46%）。结论：keep（不因金狗个案放宽，维持现有保护/门控；改线须五窗引擎 A/B。）。

## 3. 金狗误伤分析专节（含误伤修改提案 + 182 全信号池静态验证）

### 3.0 定义与方法

- **金狗误伤**：B 桶金狗（maxChangePct≥500% 且被统一门链拦截）被某臂拦截；同时报告普通票被拦数量/中位最高涨幅作为误伤成本（in-sample 线索）。
- **全信号池审计**：182 只读导出当前基线五窗全部 BUY 信号 **5,820 条**（w0 839 / w1 1071 / w2 1615 / w3 1173 / w4 1122）；`sole` = `factorCheck.gates` 仅本臂 `blocked`；`primary` = 门链首个有效拒（`gateLayer.primary`）；`multi-arm` = 同信号被 2+ 臂同时拦。
- **前向收益口径**：入场锚 = 信号 `created_at` 秒级向下取整前最近可靠 tick 的 `price_bnb`；`ret30/60/120/300/600` = 锚后对应秒数末可靠价相对入场锚收益；`max600/min600` = 锚后 600s 内最高/最低价相对入场锚收益；`hyp300 = 0.2 BNB × ret300% / 100`（与 4 卡 × 0.05 BNB 口径一致）；`ROI` = Σhyp300 / (n×0.2)×100；`ex-top1/ex-top2` 按单信号 hyp300 剔除最大盈利后重算。全部为 **in-sample 静态线索，仅方向；任何门/阈值/判据改动必须走五窗引擎 A/B**。
- **金狗 B 桶**：71 只（w0 32 + w1 39）；`releasedAny` = 该臂拦截被解除的信号（可能仍被其它臂拦，不等于成交）；`releasedSole` = 仅被本臂拦截、改线后真正通过 FP 门链的信号（下游统一门层仍有 BP 塞单门 `stuffingOnly` 与执行层；`af/cheat` 在 active types 下均 skip/pass，受影响极小，实际放行以引擎 A/B 为准）。

### 3.1 逐臂误伤表（金狗 B + 全信号池五窗静态）

| 臂 | 家族 | 金狗 B 被拦(票/信号) | 金狗 sole 票 | 普通票被拦/中位最高涨幅 | 五窗 any/sole | 五窗 golden any/sole 信号 | hypAny | hypSole | sole ex-top1 / ex-top2 | 既有结论 |
|---|---|---:|---:|---|---:|---|---:|---:|---|---|
| `high_hold_60s_band` | HHR 显式激活保护臂（门控挡住） | 48/100 | 6 | 717 / 260.11% | 1491/109 | 100/6 | 1.201 | 1.985 | 4.72% / 1.61% | keep（prior keep） |
| `high_hold_peak_dry` | HHR 显式激活保护臂（门控挡住） | 28/53 | 6 | 280 / 248.52% | 563/69 | 53/6 | 0.98 | 1.301 | 2.80% / 1.57% | exempt_candidate（prior keep） |
| `mm_reg_act15s_overheated` | 做市系显式激活保护臂（门控挡住） | 27/63 | 0 | 782 / 187.28% | 1845/21 | 63/0 | -10.39 | -0.213 | -15.09% / -20.33% | keep（prior keep） |
| `high_hold_sell_tick_heavy` | HHR 显式激活保护臂（门控挡住） | 25/62 | 0 | 366 / 259.84% | 891/27 | 62/0 | -1.881 | 0.119 | -1.73% / -4.30% | keep（prior keep） |
| `high_hold_act90_heavy` | HHR 显式激活保护臂（门控挡住） | 24/42 | 0 | 316 / 329.02% | 620/12 | 42/0 | -2.268 | -0.087 | -25.35% / -29.38% | keep（prior keep） |
| `high_hold_ma60_deep_fall` | HHR 显式激活保护臂（门控挡住） | 24/39 | 0 | 322 / 324.33% | 495/1 | 39/0 | -1.631 | -0.078 | — / — | keep（prior keep） |
| `high_hold_holder_shrink` | HHR 显式激活保护臂（门控挡住） | 22/42 | 0 | 389 / 265.50% | 736/26 | 42/0 | -2.013 | -0.418 | -11.36% / -12.54% | keep（prior keep） |
| `mm_reg_blk_net_buy_weak` | 做市系显式激活保护臂（门控挡住） | 22/38 | 0 | 726 / 186.97% | 1390/7 | 38/0 | -23.945 | -0.278 | -43.48% / -49.19% | keep（prior keep） |
| `high_hold_mean180_premium` | HHR 显式激活保护臂（门控挡住） | 21/32 | 0 | 319 / 257.64% | 508/34 | 32/0 | 2.681 | 0.544 | 3.57% / -0.96% | keep（prior keep） |
| `mm_holder_recent4_weak` | 做市系显式激活保护臂（门控挡住） | 18/24 | 0 | 629 / 178.25% | 943/6 | 24/0 | -14.854 | -0.363 | -36.24% / -43.23% | keep（prior keep） |
| `mm_big_block_buy` | 做市系显式激活保护臂（门控挡住） | 17/40 | 0 | 369 / 223.01% | 953/0 | 40/0 | 11.282 | 0 | — / — | keep（prior keep） |
| `high_hold_thin_turnover` | HHR 显式激活保护臂（门控挡住） | 15/20 | 2 | 111 / 253.95% | 166/17 | 20/3 | 1.436 | 0.168 | 0.29% / -3.53% | needs_evidence（prior keep） |
| `mm_fast_block_pull` | 做市系显式激活保护臂（门控挡住） | 15/17 | 0 | 305 / 216.18% | 384/10 | 17/0 | 3.684 | -0.409 | -25.70% / -30.10% | keep（prior keep） |
| `mm_pulse_leg` | 做市系显式激活保护臂（门控挡住） | 15/21 | 0 | 457 / 168.52% | 621/10 | 21/0 | -1.344 | -0.636 | -35.62% / -38.82% | keep（prior keep） |
| `mm_double_giant_block` | 做市系显式激活保护臂（门控挡住） | 14/37 | 0 | 325 / 227.52% | 901/14 | 37/0 | 12.273 | 1.588 | 13.20% / -24.66% | keep（prior keep） |
| `high_hold_gap90` | HHR 显式激活保护臂（门控挡住） | 13/35 | 1 | 191 / 205.24% | 485/32 | 35/1 | 6.334 | 0.848 | 9.43% / 7.20% | needs_evidence（prior keep） |
| `high_hold_near_peak_high_cap` | HHR 显式激活保护臂（门控挡住） | 13/19 | 1 | 161 / 339.17% | 262/6 | 19/1 | 0.381 | -0.205 | -26.39% / -28.35% | keep（prior keep） |
| `mm_machine_net_buy_heavy` | 做市系显式激活保护臂（门控挡住） | 12/26 | 0 | 393 / 206.53% | 721/7 | 26/0 | 0.532 | 1.75 | 5.67% / -3.27% | keep（prior keep） |
| `mm_multi_wallet_bundle` | 做市系显式激活保护臂（门控挡住） | 12/21 | 0 | 185 / 227.11% | 347/6 | 21/0 | -2.01 | -0.571 | -49.44% / -50.33% | keep（prior keep） |
| `mm_burst_then_dry` | 做市系显式激活保护臂（门控挡住） | 10/17 | 0 | 156 / 218.36% | 297/0 | 17/0 | 5.365 | 0 | — / — | keep（prior keep） |
| `mm_reg_post_gap_buy_thin` | 做市系显式激活保护臂（门控挡住） | 8/9 | 0 | 328 / 173.57% | 388/6 | 9/0 | 0.933 | -0.341 | -32.40% / -35.35% | keep（prior keep） |
| `high_hold_thin_roundtrip` | HHR 显式激活保护臂（门控挡住） | 7/12 | 0 | 76 / 204.51% | 117/14 | 12/0 | 0.194 | 0.134 | 1.79% / -1.05% | keep（prior keep） |
| `mm_notorious_holder` | 做市系显式激活保护臂（门控挡住） | 7/16 | 0 | 144 / 219.81% | 332/6 | 16/0 | 7.157 | -0.229 | -29.94% / -38.28% | keep（prior keep） |
| `mm_early_high_ath` | 早买系共享保护臂（门控挡住） | 6/8 | 0 | 239 / 197.35% | 357/53 | 8/0 | 3.931 | 0.292 | -9.62% / -13.76% | keep（prior keep） |
| `mm_holder_stall` | 做市系显式激活保护臂（门控挡住） | 6/7 | 0 | 255 / 167.58% | 297/8 | 7/0 | -1.38 | 0.263 | -28.59% / -33.05% | keep（prior keep） |
| `mm_heavy_sell_pressure` | 做市系显式激活保护臂（门控挡住） | 6/9 | 0 | 126 / 291.61% | 167/0 | 9/0 | 2.225 | 0 | — / — | keep（prior keep） |
| `mm_early_low_exact_sell` | 早买系共享保护臂（门控挡住） | 5/6 | 1 | 153 / 138.17% | 194/46 | 6/1 | 0.833 | 0.426 | -8.28% / -16.50% | keep（prior keep） |
| `mm_first_big_buy_blocks` | 做市系显式激活保护臂（门控挡住） | 5/5 | 1 | 128 / 145.49% | 139/46 | 5/1 | -0.164 | 0.085 | -12.63% / -15.99% | keep（prior keep） |
| `mm_exact_roundtrip` | 做市系显式激活保护臂（门控挡住） | 5/8 | 0 | 125 / 192.46% | 226/18 | 8/0 | -3.365 | 1.663 | 21.57% / 3.88% | keep（prior keep） |
| `mm_dev_partial_sell` | 做市系显式激活保护臂（门控挡住） | 5/8 | 1 | 86 / 184.37% | 159/6 | 8/1 | -2.844 | 0.074 | -41.96% / -51.53% | keep（prior keep） |
| `mm_low_block_liquidity` | 做市系显式激活保护臂（门控挡住） | 5/9 | 0 | 172 / 177.49% | 291/3 | 9/0 | -3.227 | -0.063 | -22.89% / -28.36% | keep（prior keep） |
| `high_hold_long_gap` | HHR 显式激活保护臂（门控挡住） | 5/10 | 0 | 73 / 220.68% | 153/2 | 10/0 | 4.04 | -0.044 | -22.76% / — | keep（prior keep） |
| `mm_giant_buy_block` | 做市系显式激活保护臂（门控挡住） | 4/14 | 2 | 44 / 403.91% | 118/7 | 14/2 | 4.368 | 0.533 | -3.95% / -40.79% | keep（prior keep） |
| `mm_post_peak_dry` | 做市系显式激活保护臂（门控挡住） | 3/3 | 0 | 155 / 136.69% | 183/32 | 3/0 | -4.533 | -0.954 | -21.86% / -25.06% | keep（prior keep） |
| `stuffing_gate` | BP 塞单门（代码门）（门控挡住） | 3/13 | 0 | 80 / 302.48% | 248/10 | 13/0 | 2.074 | 0.137 | -2.69% / -10.80% | keep（prior keep） |
| `mm_top2_bundle_hold_low` | 做市系显式激活保护臂（门控挡住） | 2/2 | 1 | 32 / 273.17% | 36/27 | 2/1 | -0.734 | -0.249 | -18.38% / -22.61% | keep（prior keep） |
| `mm_first_block_pump_fade` | 做市系显式激活保护臂（门控挡住） | 2/2 | 0 | 102 / 113.09% | 150/5 | 2/0 | 1.145 | -0.078 | -29.92% / -35.66% | keep（prior keep） |
| `mm_holder_recent4_no_growth` | 做市系显式激活保护臂（门控挡住） | 2/2 | 0 | 91 / 138.81% | 104/3 | 2/0 | -1.717 | -0.146 | -40.48% / -50.73% | keep（prior keep） |
| `mm_big_buyer_dumping` | 做市系显式激活保护臂（门控挡住） | 2/7 | 0 | 26 / 236.17% | 58/0 | 7/0 | 0.118 | 0 | — / — | keep（prior keep） |
| `mm_tail_quiet` | 做市系显式激活保护臂（门控挡住） | 2/2 | 0 | 26 / 186.79% | 28/0 | 2/0 | -0.311 | 0 | — / — | keep（prior keep） |
| `mm_uniform_buy_amount` | 做市系显式激活保护臂（门控挡住） | 1/1 | 0 | 27 / 94.31% | 37/9 | 1/0 | -1.047 | -0.013 | -22.36% / -32.83% | keep（prior keep） |
| `mm_thin_main_blocks` | 做市系显式激活保护臂（门控挡住） | 1/4 | 0 | 29 / 165.71% | 69/8 | 4/0 | -3.415 | -0.668 | -45.12% / -47.60% | keep（prior keep） |
| `dev_unwound` | dev 弱庄显式激活臂（门控挡住） | 1/1 | 0 | 13 / 353.76% | 15/5 | 1/0 | 1.069 | -0.519 | -55.55% / -60.02% | keep（prior keep） |
| `mm_holder_fast_drawdown_rebound` | 做市系显式激活保护臂（门控挡住） | 1/1 | 0 | 6 / 92.26% | 10/2 | 1/0 | -0.131 | -0.104 | -42.07% / — | keep（prior keep） |
| `mm_micro_bundle_streak` | 做市系显式激活保护臂（门控挡住） | 1/4 | 0 | 11 / 282.35% | 28/1 | 4/0 | 0.545 | -0.07 | — / — | keep（prior keep） |

> 右侧「既有结论」中 prior=上一轮 1130Z；verdict 为本轮按当前基线复核结论。普通票被拦成本显示：手臂拦的是整体高波动/高风险票而非只拦金狗（如 `high_hold_60s_band` 普通 190 票 vs 金狗 B 48 票；`mm_reg_act15s_overheated` 普通 226 票 vs 金狗 27 票）。

### 3.2 上一轮 G-P-1 / G-P-2 / G-P-3 是否仍成立（当前 PT284/FP142 重算）

| 上一轮提案 | 臂与改法 | 当前 sole 放行（n / hyp300 / ROI / ex-top1 / ex-top2） | 金狗 sole 放行 | 当前 any 放行（n / hyp / ex-top2） | 当前逐窗 sole hyp | 结论 |
|---|---|---|---|---|---|---|
| G-P-20261220-1 | mm_giant_buy_block 3→5 | 7 / 0.533 / 38.09% / -3.95% / -40.79% | Pampuh, 我在北京 | 101 / 3.15 / 2.02% | w0:0.445 w1:0.406 w2:-0.24 w4:-0.077 | downgraded_not_recommended |
| G-P-20261220-2 | high_hold_peak_dry 8→6 | 8 / 1.013 / 63.30% / 6.62% / -6.43% | 串子 | 147 / 1.479 / 1.27% | w1:-0.01 w2:0.948 w3:0.182 w4:-0.108 | superseded |
| G-P-20261220-3 | high_hold_gap90 90→180 | 17 / 0.336 / 9.89% / 2.28% / -2.64% | 未央央 | 234 / 1.845 / 2.56% | w0:-0.06 w1:0.152 w2:0.131 w3:-0.001 w4:0.114 | backlog_thin_ab |

- **G-P-20261220-1 — （上一轮）mm_giant_buy_block 单块买入额 3→5 BNB**：当前 PT284/FP142 下 sole 7 信号 hyp+0.533B 但 ex-top1 −4.0% / ex-top2 −40.8%（Pampuh 单票撑起，其中 4~5 带 我在北京 等为负）；any 放行 ex-top2 +2.0% 但 w4 −1.55B；上一轮静态正结论不再成立，降级为 keep/observational。
- **G-P-20261220-2 — （上一轮）high_hold_peak_dry 阈值 8→6**：当前基线 sole 8 信号 ex-top2 −6.4%（含串子 -37% ret300），仅金狗 串子 1 只 sole；被更宽的 8→5（多覆盖 5~6 正桶）取代，不再单独推荐。
- **G-P-20261220-3 — high_hold_gap90 空窗阈值 90→180 秒（上一轮提案续评）**：上一轮 G-P-20261220-3 在当前基线仍可复核：any 放行 234 信号 hyp+1.845B / ex-top2 +2.56%，金狗 未央央 放行；但 sole 17 信号 hyp+0.336B / ex-top2 −2.64%、w0/w3 负，且与 T405 证据冲突；建议仅在剩余 A/B 名额时考虑，优先用 90→180 而非任意 240。

### 3.3 本轮误伤修改提案（G-P 编号，带 182 全信号池静态验证）

#### G-P-20261220-4 — high_hold_peak_dry 峰后流动性比阈值 8→5（豁免 (5,8]，保留 0~5 干涸带）

- **状态**：`recommended_next_round_ab`
- **机制 / 因子含义**：high_hold_peak_dry 拦截 postPeakLiqPct<=8%∧athVsLaunchPct>=100%∧relTrades60s<=25 的「峰后流动性枯竭」买点。全信号静态分桶显示 0~4 带确为拦对（≤4 负），4~5 混合/偏负，5~6 显著转正；将阈值从 8 收到 5 只放行峰后流动性尚有 5~8% 的票，保留 0~5 真正干涸带，区别于 0709Z 已 A/B 否决的 GD-P-1（8→4 会同时放行 4~5 干涸带）。
- **改法含义**：在 `src/market-analysis/factor-pre-buy-check.js` 修改 `high_hold_peak_dry` 的阈值常量并同步门行文案/单测/版本（仅 policy 已激活臂，不改触发腿/主包；具体代码改动由实现 agent 落）。
- **静态验证**（来源：182 五窗全信号审计 audit-1355-w*.jsonl.gz（5,820 BUY signals；PT284/FP142）；金狗 B 桶 71 地址（w0 32+w1 39））：
  - 当前拦截：any 563 信号 / primary 563 信号 / sole 69 信号；金狗 any/sole 票 28/6。
  - **放行 sole**：n=26，唯一 token 21，hyp300=1.3835 BNB，整体 ROI=26.61%，**ex-top1 ROI=9.27% / ex-top2 ROI=6.11%**，胜率 61.54%，中位 ret300=11.93%，max600≥100% 2 条；token 级 {'nTokens': 21, 'meanRet300Pct': 28.03, 'winTokens': 11, 'exTop1MeanPct': 32.12, 'exTop2MeanPct': 36.01}
  - **逐窗 sole**：{"w0": {"n": 5, "hyp": 0.051, "win": 2, "golden": 1}, "w1": {"n": 2, "hyp": -0.0504, "win": 0, "golden": 1}, "w2": {"n": 12, "hyp": 1.2856, "win": 10, "golden": 0}, "w3": {"n": 5, "hyp": 0.2612, "win": 4, "golden": 0}, "w4": {"n": 2, "hyp": -0.164, "win": 0, "golden": 0}}
  - **放行 any（含多臂共拦中解除本臂，信号本身可能仍被其它臂拦）**：n=240（其中多臂共拦解除本臂 214 条、sole 26 条），唯一 token 145，hyp300=2.0993 BNB，整体 ROI=4.37%，ex-top1=2.47% / ex-top2=2.06%，胜率 52.08%，逐窗 {"w0": {"n": 47, "hyp": 0.5935, "win": 28, "golden": 5}, "w1": {"n": 41, "hyp": -0.4632, "win": 18, "golden": 7}, "w2": {"n": 52, "hyp": 1.2262, "win": 28, "golden": 0}, "w3": {"n": 64, "hyp": 0.7722, "win": 37, "golden": 0}, "w4": {"n": 36, "hyp": -0.0294, "win": 14, "golden": 0}}
  - **金狗放行（sole 在前，any 共拦在后）**：
    | 类型 | 窗口 | 代币 | 信号类型/腿 | ret300 | MFE600 | MAE600 | entryVsAthPct | peakRelEntrySec | goldenHitRelEntrySec | exitLeg | 备注 |
    |---|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
    | sole | w0 | Fsoul `0x410c436566de602735fce487de9cb5840ee07777` | high_hold_retail/buy_2_27 | 25.55% | 148.22% | 4.58% | -61.14% | 808 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | sole | w1 | 串子 `0x6a84438a4b7551529669564022dff424ccd17777` | high_hold_retail/buy_2_27 | -5.04% | 51.05% | -47.13% | -80.18% | 2,838 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w0 | BurnKing `0xa9ee6eb01ecd8e797397bf761519329513507777` | high_hold_retail/buy_2_27 | 33.37% | 98.97% | 0.28% | -49.74% | 548 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w0 | BurnKing `0x4d1fecbca6d74a967df57f75ddec19ebb04d7777` | high_hold_retail/buy_2_27 | 37.10% | 71.51% | 8.27% | -56.54% | 26,230 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w0 | WAJ `0xd4ff7c3292af3868c9c12077481fbb9f20acffff` | high_hold_retail/buy_2_27 | 76.83% | 293.99% | -6.91% | -81.04% | 981 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w0 | Bridge `0x18796ebfd6598b1f04938a8c33706ca88cf07777` | high_hold_retail/buy_2_27 | 55.01% | 140.90% | 3.31% | -79.09% | 1,044 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | 金符 `0xa6be430441035aadb0d2e57c091a7d04b4eb7777` | high_hold_retail/buy_2_27 | 56.09% | 111.97% | 2.18% | -78.10% | 4,481 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | FOS `0xbf72f2c35c4b11a7b591aa66d54cd4595c5a7777` | high_hold_retail/buy_2_27 | 6.39% | 23.11% | 2.29% | -75.68% | -14,488 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | ONE `0x3160de2203470e41e10e4df84272d75c4e6a7777` | high_hold_retail/buy_2_27 | 3.91% | 29.44% | -31.35% | -53.33% | -301 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | BOUNTYLAUNCH `0x5f262deb44c4d8ae133281c6578296cc00fe7777` | high_hold_retail/buy_2_27 | 40.93% | 96.57% | 0.82% | -66.45% | 3,901 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | 福咩咩 `0x88d10602b22f49245f0147efd7bfd1dacce14444` | high_hold_retail/buy_2_27 | 3.87% | 17.34% | -20.64% | -76.47% | -2,629 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | GalaxyCoin `0x83677d2895c4d735eac5c4fbb62ed998b194ffff` | high_hold_retail/buy_2_27 | -12.94% | 3.18% | -28.86% | -63.21% | -572 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
- **数据结论/理由**：当前静态最正的 sole 放行带（n26 hyp+1.383B，ex-top1 +9.27% / ex-top2 +6.11%，胜率 61.5%，释放金狗 Fsoul/串子）；但 w2 主导（+1.286B）、w1/w4 小负、且同臂 8→4 已被 A/B 否决 → 高风险高价值候选，建议下一轮 A/B。
- **风险与下一关**：in-sample 线索，仅方向；须五窗引擎 A/B（近期 w0/w1 主判据、整体与 ex-top2、top5/bigWinner/毕业误伤、缩量、完整性三条全 0）。

#### G-P-20261220-5 — high_hold_thin_turnover 最低市值 12→20 BNB（释放 12~20 BNB 低换手带）

- **状态**：`backlog_thin_ab`
- **机制 / 因子含义**：「高市值低换手空心」主要风险在更高市值（>=20 BNB）；12~20 BNB 的票即使 60s 换手 <3% 仍可能是早期冷淡而非高位空心；上调最低市值到 20 释放 12~20 带（金狗 燃烧羊2027 14.85B、美善祥 12.30B）。
- **改法含义**：在 `src/market-analysis/factor-pre-buy-check.js` 修改 `high_hold_thin_turnover` 的阈值常量并同步门行文案/单测/版本（仅 policy 已激活臂，不改触发腿/主包；具体代码改动由实现 agent 落）。
- **静态验证**（来源：同上）：
  - 当前拦截：any 166 信号 / primary 52 信号 / sole 17 信号；金狗 any/sole 票 15/2。
  - **放行 sole**：n=17，唯一 token 14，hyp300=0.1685 BNB，整体 ROI=4.96%，**ex-top1 ROI=0.29% / ex-top2 ROI=-3.53%**，胜率 41.18%，中位 ret300=-7.01%，max600≥100% 0 条；token 级 {'nTokens': 14, 'meanRet300Pct': -0.46, 'winTokens': 4, 'exTop1MeanPct': 2.9, 'exTop2MeanPct': 6.03}
  - **逐窗 sole**：{"w0": {"n": 6, "hyp": 0.2281, "win": 4, "golden": 1}, "w1": {"n": 4, "hyp": 0.0681, "win": 2, "golden": 1}, "w2": {"n": 2, "hyp": -0.0192, "win": 0, "golden": 0}, "w3": {"n": 2, "hyp": -0.0263, "win": 1, "golden": 0}, "w4": {"n": 3, "hyp": -0.0822, "win": 0, "golden": 0}}
  - **放行 any（含多臂共拦中解除本臂，信号本身可能仍被其它臂拦）**：n=132（其中多臂共拦解除本臂 115 条、sole 17 条），唯一 token 102，hyp300=1.1143 BNB，整体 ROI=4.22%，ex-top1=3.48% / ex-top2=2.76%，胜率 51.52%，逐窗 {"w0": {"n": 19, "hyp": 0.4668, "win": 13, "golden": 3}, "w1": {"n": 31, "hyp": 0.273, "win": 15, "golden": 5}, "w2": {"n": 30, "hyp": 0.6283, "win": 20, "golden": 0}, "w3": {"n": 30, "hyp": -0.4061, "win": 10, "golden": 0}, "w4": {"n": 22, "hyp": 0.1522, "win": 10, "golden": 0}}
  - **金狗放行（sole 在前，any 共拦在后）**：
    | 类型 | 窗口 | 代币 | 信号类型/腿 | ret300 | MFE600 | MAE600 | entryVsAthPct | peakRelEntrySec | goldenHitRelEntrySec | exitLeg | 备注 |
    |---|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
    | sole | w0 | 燃烧羊2027 `0x25b33363a99b8a6663cc4b8d19be92710ac37777` | high_hold_retail/buy_2_27 | 23.25% | 23.25% | -2.50% | -80.17% | 12,002 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | sole | w1 | 美善祥 `0x774e0a50c38cc7b405fd46012b651a219a617777` | high_hold_retail/buy_2_27 | -8.38% | 20.77% | -41.81% | -86.37% | 95,699 | 95,699 | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w0 | 美羊羊 `0x085e2ba99b3af1838c5ba7207f3d2f6b5a477777` | high_hold_retail/buy_2_27 | 23.09% | 42.36% | 0.28% | -81.50% | 15,411 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w0 | 理财羊 `0x53b3929e93ff8a75a181a690f57ae132bd0f7777` | high_hold_retail/buy_2_27 | 21.79% | 51.00% | 5.74% | -79.19% | 9,797 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | 我踏羊来了 `0x34445d3e72b594bcbb9724cd9b8d5997fc227777` | high_hold_retail/buy_2_27 | 8.03% | 9.71% | 2.04% | -76.02% | 155,330 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | 1比特宇宙 `0xa01c170840022fcf789baddde13f30e9b4a57777` | high_hold_retail/buy_2_27 | 20.46% | 37.56% | -14.47% | -75.11% | 55,067 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | FOS `0xbf72f2c35c4b11a7b591aa66d54cd4595c5a7777` | high_hold_retail/buy_2_27 | 6.39% | 23.11% | 2.29% | -75.68% | -14,488 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | 善绵绵 `0x72cf4057aeebcf1af0d9dec0b44e5436864cffff` | high_hold_retail/buy_2_27 | 85.77% | 269.90% | 2.03% | -72.97% | 506 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
- **数据结论/理由**：any 放行 132 信号 exTop2 +2.8%，金狗 2 只；但 sole 17 信号 exTop2 −3.5%，w2/w3/w4 负；属低优先 backlog，不建议占本轮 A/B 名额。
- **风险与下一关**：in-sample 线索，仅方向；须五窗引擎 A/B（近期 w0/w1 主判据、整体与 ex-top2、top5/bigWinner/毕业误伤、缩量、完整性三条全 0）。

#### G-P-20261220-3 — high_hold_gap90 空窗阈值 90→180 秒（上一轮提案续评）

- **状态**：`backlog_thin_ab`
- **机制 / 因子含义**：前期 20 笔后出现 90~180 秒无成交空窗且 famous<1 的票，被现臂一律拦；空窗 90~180s 多数已恢复（金狗 未央央 132s 放行后 ret300 +63.6% / max600 +118.6%）；上调阈值为 180s 只拦超长空窗。
- **改法含义**：在 `src/market-analysis/factor-pre-buy-check.js` 修改 `high_hold_gap90` 的阈值常量并同步门行文案/单测/版本（仅 policy 已激活臂，不改触发腿/主包；具体代码改动由实现 agent 落）。
- **静态验证**（来源：同上）：
  - 当前拦截：any 485 信号 / primary 51 信号 / sole 32 信号；金狗 any/sole 票 13/1。
  - **放行 sole**：n=17，唯一 token 16，hyp300=0.3364 BNB，整体 ROI=9.89%，**ex-top1 ROI=2.28% / ex-top2 ROI=-2.64%**，胜率 52.94%，中位 ret300=0.22%，max600≥100% 1 条；token 级 {'nTokens': 16, 'meanRet300Pct': 11.43, 'winTokens': 9, 'exTop1MeanPct': 15.08, 'exTop2MeanPct': 18.45}
  - **逐窗 sole**：{"w0": {"n": 2, "hyp": -0.0601, "win": 0, "golden": 0}, "w1": {"n": 1, "hyp": 0.1523, "win": 1, "golden": 1}, "w2": {"n": 9, "hyp": 0.1313, "win": 4, "golden": 0}, "w3": {"n": 2, "hyp": -0.0009, "win": 1, "golden": 0}, "w4": {"n": 3, "hyp": 0.1138, "win": 3, "golden": 0}}
  - **放行 any（含多臂共拦中解除本臂，信号本身可能仍被其它臂拦）**：n=234（其中多臂共拦解除本臂 217 条、sole 17 条），唯一 token 99，hyp300=1.8453 BNB，整体 ROI=3.94%，ex-top1=3.12% / ex-top2=2.56%，胜率 45.73%，逐窗 {"w0": {"n": 36, "hyp": 0.417, "win": 18, "golden": 1}, "w1": {"n": 47, "hyp": 0.6812, "win": 22, "golden": 4}, "w2": {"n": 47, "hyp": 0.7159, "win": 24, "golden": 0}, "w3": {"n": 45, "hyp": -0.4204, "win": 15, "golden": 0}, "w4": {"n": 59, "hyp": 0.4517, "win": 28, "golden": 0}}
  - **金狗放行（sole 在前，any 共拦在后）**：
    | 类型 | 窗口 | 代币 | 信号类型/腿 | ret300 | MFE600 | MAE600 | entryVsAthPct | peakRelEntrySec | goldenHitRelEntrySec | exitLeg | 备注 |
    |---|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
    | sole | w1 | 未央央 `0x421505b0319bd66750307a911bf506df4ead7777` | high_hold_retail/buy_2_27 | 76.13% | 86.13% | -2.96% | -68.44% | 1,898 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w0 | 美羊羊 `0x085e2ba99b3af1838c5ba7207f3d2f6b5a477777` | high_hold_retail/buy_2_27 | 23.09% | 42.36% | 0.28% | -81.50% | 15,411 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | NONCY `0xc4e354f3d57c3f5efad58698def21b58b9337777` | high_hold_retail/buy_2_27 | 37.21% | 37.40% | 1.94% | -74.70% | 4,980 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | 羊羊得亿 `0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444` | high_hold_retail/buy_2_27 | 97.60% | 234.09% | -11.62% | -70.07% | 338 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
    | any_co_blocked | w1 | 善绵绵 `0x72cf4057aeebcf1af0d9dec0b44e5436864cffff` | high_hold_retail/buy_2_27 | -17.15% | 151.83% | -31.72% | -64.15% | 682 | — | `None` | 未实际成交（静态放行），无实际卖腿；实际退出由基线卖腿决定，须引擎 A/B 成交后结算 |
- **数据结论/理由**：上一轮 G-P-20261220-3 在当前基线仍可复核：any 放行 234 信号 hyp+1.845B / ex-top2 +2.56%，金狗 未央央 放行；但 sole 17 信号 hyp+0.336B / ex-top2 −2.64%、w0/w3 负，且与 T405 证据冲突；建议仅在剩余 A/B 名额时考虑，优先用 90→180 而非任意 240。
- **风险与下一关**：in-sample 线索，仅方向；须五窗引擎 A/B（近期 w0/w1 主判据、整体与 ex-top2、top5/bigWinner/毕业误伤、缩量、完整性三条全 0）。

### 3.4 不推荐 / 敏感性变体（静态复算）

| 变体 | 臂与改法 | sole 放行 n | sole hyp | sole ex-top1 / ex-top2 | 金狗 sole | any n | any ex-top2 | 结论 |
|---|---|---:|---:|---|---:|---:|---:|---|
| G-P-20261220-1 | 上一轮：单块买入额阈值 3→5 BNB | 7 | 0.533 | -3.95% / -40.79% | Pampuh, 我在北京 | 101 | 2.02% | 降级 |
| G-P-20261220-2 | 上一轮：峰后流动性比阈值 8→6（豁免 (6,8]） | 8 | 1.013 | 6.62% / -6.43% | 串子 | 147 | 1.27% | 被 8→5 取代 |
| ALT-gap90-240 | 阈值敏感性：空窗 90→240 秒 | 21 | 0.532 | 6.72% / 3.06% | 未央央 | 266 | 2.47% | 仅复核/thin |
| ALT-giant-4 | 阈值敏感性：单块买入额 3→4 BNB | 4 | 0.747 | 27.72% / -48.53% | Pampuh | 76 | -6.73% | 静态弱/负 |
| ALT-peak-dry-4-GD-P-1 | 已否决 GD-P-1：8→4（历史 A/B −1.12pt） | 38 | 1.451 | 7.18% / 5.02% | CHEPE, Devbuy, Fsoul, 串子 | 338 | 0.01% | 不推荐/已否证方向 |
| REJ-peak-dry-7 | 阈值敏感性：8→7 | 4 | 0.922 | 0.25% / -5.05% | 串子 | 69 | 3.42% | 静态弱/负 |

### 3.5 其它已考察但静态不支持的方向（不提议）

- `high_hold_60s_band`：本轮 sole 109 信号 hyp+1.985B / ex-top2 +1.6%、金狗 sole 6 只；但分桶看 chg60<0 各带 ex-top2 均为负（[-15,-10) −7.4% / [-10,-5) −5.7% / [-5,0) −5.9%），仅 [15,20) +金狗美善祥但 ex-top2 −5.7%；且 T317 续八引擎 A/B 正向、T403 静态 <0 拦对、GD-IP-5（15→25）已否决、T411 重触发链 54/55 被本臂拦；**不重提**。
- `high_hold_ma60_deep_fall`：GD-P-2 已试（A/B 边缘/否决）；当前 sole 仅 1 信号，金狗 sole 0，保持。
- `high_hold_holder_shrink`：sole 26 信号 hyp−0.418 / ex-top2 −12.5%，金狗 sole 0，保持。
- `high_hold_mean180_premium`：阈值 12→15 静态 ex-top2 −11.8%，保持。
- `high_hold_near_peak_high_cap`：金狗 sole 笨笨 1 只但静态负（sole ex-top2 −28.4%），保持。
- `mm_exact_roundtrip` / `mm_early_low_exact_sell` / `mm_first_big_buy_blocks` / `mm_top2_bundle_hold_low` / `mm_dev_partial_sell` 等：反作弊/做市/早买保护臂，各自 sole 静态多为负或对右尾依赖，且既有台账 T337/T424b/T336/T427 维持，保持。
- T432 新落定 5 臂（HHR/做市）本轮 A/B 刚正向落定，静态 sole 除 `high_hold_sell_tick_heavy` 微正外均为负，金狗 sole 0；保持，不因金狗个案复核。

## 4. 新形态描述（前 60s 结构 + 1m/5m K 线分型）

> 数据源：`golden-shapes-w0/w1.json`（真实可靠 ticks 前 60s + 1m/5m K 线，golden-shape-scan 只读）；全部 139 只金狗成功（w0 failed=0 / w1 failed=0）。

### 回调后再启动（多段拉升）（`pullback_relaunch`）

- **样本/分桶**：n=76（w0 35 / w1 41；A 14 / B 43 / D3 19）。
- **长期趋势**：长期趋势：回调后再启动（多段拉升）：n=76（w0 35/w1 41；A 14/B 43/D3 19）。首60s 中位 58 笔（买 36/卖 14.5）、买额 4.79 BNB、31 钱包、36.5 块、60s 涨跌 51.41%；1m/5m 见顶中位 4865s（约第 80.5 根 1m、第 15.5 根 5m），峰前最大回撤中位 45.86%，峰值涨幅中位 891%，末价相对峰值中位 0%（A 0% / B -71.64% / D3 0%）。 首波冲高后 ≥20% 回调、随后二波/多段拉升再创新高（多段拉升占多数）；买点若落在第二波后段即追高。
- **首 60s 结构**：首60s 中位：58 笔（买 36/卖 14.5）、买额 4.79 BNB / 卖额 2.2 BNB、31 钱包、36.5 区块（每块 1.71 笔）、首块买 1 钱包/0.52 BNB；60s 涨跌 51.41%（最大涨 82.94%）；区间：笔数 1–585、钱包 1–235、60s 涨跌 -18.34–470%。
- 1m K 线：峰前中位约 152 根（31.5 涨/22 跌、最大连涨 6 根），峰前最大回撤中位 45.86%，≥20% 回调次数中位 2，二段拉升占比 100%；见顶中位 4865s（范围 175–334097s），对应第 80.5 分钟；峰值涨幅中位 +891%（532–1391%）。
- 5m K 线：中位 60.5 根、见顶中位第 15.5 根；首60s末到峰值再涨中位 516%（历时 4805s）；tick 时长中位 71766s；末价较首笔中位 857%，末价相对峰值中位 0%（分桶：A 0% / B -71.64% / D3 0%）。
- **D3 零信号**：D3 19 只零信号：low_activity_pullback 11 / mid_high_pullback 8；首60s 中位 58 笔/4.79 BNB/31 钱包，见顶中位 4865s。（分类：low_activity_pullback×11, mid_high_pullback×8）
- **B 桶主拒臂**：{"high_hold_60s_band": 16, "high_hold_peak_dry": 14, "mm_double_giant_block": 3, "mm_heavy_sell_pressure": 1, "mm_pulse_leg": 1, "high_hold_gap90": 1, "high_hold_thin_turnover": 2, "high_hold_long_gap": 2, "high_hold_near_peak_high_cap": 1, "mm_fast_block_pull": 1, "high_hold_holder_shrink": 1}
- **代表票**：w0 ANON `0xa1496185ccd9618b35531f48a205488a5683ffff`（B，+1,391%）；w0 WAJ `0xd4ff7c3292af3868c9c12077481fbb9f20acffff`（B，+1,365%）；w1 TWO `0x14eb8864d4a84a9bdf41e0fd05fd35a693f3ffff`（D，+1,349%）；w1 祥祥美美善善 `0x49966c09341957669dcd21532a3f891f3c6fffff`（B，+1,325%）

### 首2分钟急拉见顶（`instant_spike`）

- **样本/分桶**：n=24（w0 10 / w1 14；A 8 / B 10 / D3 6）。
- **长期趋势**：长期趋势：首2分钟急拉见顶：n=24（w0 10/w1 14；A 8/B 10/D3 6）。首60s 中位 141 笔（买 116/卖 22.5）、买额 22.07 BNB、93.5 钱包、45.5 块、60s 涨跌 666%；1m/5m 见顶中位 47s（约第 0.5 根 1m、第 0 根 5m），峰前最大回撤中位 0%，峰值涨幅中位 988%，末价相对峰值中位 0%（A 0% / B 0% / D3 0%）。 开盘/出生后 ≤120s 单段垂直脉冲见顶，首分钟成交与涨幅极大，峰值靠前；之后高位承接无保证。
- **首 60s 结构**：首60s 中位：141 笔（买 116/卖 22.5）、买额 22.07 BNB / 卖额 5.46 BNB、93.5 钱包、45.5 区块（每块 3.8 笔）、首块买 2 钱包/1.21 BNB；60s 涨跌 666%（最大涨 703%）；区间：笔数 9–562、钱包 7–213、60s 涨跌 -21.35–1177%。
- 1m K 线：峰前中位约 2 根（1 涨/0 跌、最大连涨 1 根），峰前最大回撤中位 0%，≥20% 回调次数中位 0，二段拉升占比 0%；见顶中位 47s（范围 9–120s），对应第 0.5 分钟；峰值涨幅中位 +988%（545–1200%）。
- 5m K 线：中位 1 根、见顶中位第 0 根；首60s末到峰值再涨中位 28.58%（历时 -13s）；tick 时长中位 64s；末价较首笔中位 988%，末价相对峰值中位 0%（分桶：A 0% / B 0% / D3 0%）。
- **D3 零信号**：D3 6 只零信号：high_activity_spike_ladder 6；首60s 中位 141 笔/22.07 BNB/93.5 钱包，见顶中位 47s。（分类：high_activity_spike_ladder×6）
- **B 桶主拒臂**：{"mm_heavy_sell_pressure": 1, "mm_notorious_holder": 2, "mm_dev_partial_sell": 2, "mm_fast_block_pull": 1, "high_hold_peak_dry": 1, "mm_double_giant_block": 1, "mm_holder_recent4_weak": 1, "mm_pulse_leg": 1}
- **代表票**：w0 电子羊 `0x8538cdd6fd820cee7d89a39673c34f6fda007777`（D，+1,177%）；w0 大孜然 `0x806c8c6027205654392eae85f99aea3843887777`（A，+1,159%）；w0 SPACE SHEEP `0x4f1e81a9d5b9212ebb8542657bff153592f77777`（A，+1,159%）；w1 BRRRRR `0xf15e27d17351a1817fef895e6675b6bab1b07777`（B，+1,128%）

### 快速阶梯拉升（`fast_ladder`）

- **样本/分桶**：n=20（w0 6 / w1 14；A 5 / B 11 / D3 4）。
- **长期趋势**：长期趋势：快速阶梯拉升：n=20（w0 6/w1 14；A 5/B 11/D3 4）。首60s 中位 98.5 笔（买 65.5/卖 36.5）、买额 11.21 BNB、59 钱包、56 块、60s 涨跌 187%；1m/5m 见顶中位 287s（约第 4 根 1m、第 0 根 5m），峰前最大回撤中位 5.79%，峰值涨幅中位 908%，末价相对峰值中位 0%（A 0% / B -83.84% / D3 0%）。 开盘后短时间（约 3~5 根 1m K 线）逐级台阶拉升，量价同步放大，峰值较早。
- **首 60s 结构**：首60s 中位：98.5 笔（买 65.5/卖 36.5）、买额 11.21 BNB / 卖额 5.02 BNB、59 钱包、56 区块（每块 2.37 笔）、首块买 1 钱包/0.41 BNB；60s 涨跌 187%（最大涨 232%）；区间：笔数 23–913、钱包 19–330、60s 涨跌 45.03–426%。
- 1m K 线：峰前中位约 7.5 根（4 涨/1 跌、最大连涨 3 根），峰前最大回撤中位 5.79%，≥20% 回调次数中位 0，二段拉升占比 0%；见顶中位 287s（范围 122–599s），对应第 4 分钟；峰值涨幅中位 +908%（501–1191%）。
- 5m K 线：中位 2 根、见顶中位第 0 根；首60s末到峰值再涨中位 233%（历时 227s）；tick 时长中位 457s；末价较首笔中位 908%，末价相对峰值中位 0%（分桶：A 0% / B -83.84% / D3 0%）。
- **D3 零信号**：D3 4 只零信号：high_activity_spike_ladder 4；首60s 中位 98.5 笔/11.21 BNB/59 钱包，见顶中位 287s。（分类：high_activity_spike_ladder×4）
- **B 桶主拒臂**：{"high_hold_60s_band": 6, "mm_first_big_buy_blocks": 1, "mm_low_block_liquidity": 1, "mm_multi_wallet_bundle": 1, "mm_notorious_holder": 1, "mm_giant_buy_block": 1}
- **代表票**：w1 PEPEOW `0x8c378067c90994b731929f8dd76dce4abd8f7777`（B，+1,191%）；w1 你放羊过来 `0xce257a2d3af5b854c918781309bb57e1bff47777`（D，+1,169%）；w1 QRM `0x1e290c1e746ce85098c47f4de49bee78dd327777`（A，+1,152%）；w1 SFM `0xd7ab9513476ec7f2a27b1d5965ddcfe771637777`（D，+1,149%）

### 稳步爬升（`steady_climb`）

- **样本/分桶**：n=10（w0 6 / w1 4；A 2 / B 4 / D3 4）。
- **长期趋势**：长期趋势：稳步爬升：n=10（w0 6/w1 4；A 2/B 4/D3 4）。首60s 中位 60.5 笔（买 41.5/卖 20）、买额 5.73 BNB、37 钱包、47 块、60s 涨跌 88.55%；1m/5m 见顶中位 1680s（约第 27.5 根 1m、第 5 根 5m），峰前最大回撤中位 15.3%，峰值涨幅中位 679%，末价相对峰值中位 -79.33%（A -37.91% / B -83.81% / D3 -79.33%）。 无剧烈脉冲，1m K 线性稳步抬升，回撤较小、持续时间较长。
- **首 60s 结构**：首60s 中位：60.5 笔（买 41.5/卖 20）、买额 5.73 BNB / 卖额 0.81 BNB、37 钱包、47 区块（每块 2.25 笔）、首块买 1 钱包/0.12 BNB；60s 涨跌 88.55%（最大涨 139%）；区间：笔数 18–355、钱包 15–175、60s 涨跌 6.06–443%。
- 1m K 线：峰前中位约 205 根（18 涨/6 跌、最大连涨 6 根），峰前最大回撤中位 15.3%，≥20% 回调次数中位 0，二段拉升占比 0%；见顶中位 1680s（范围 150–86286s），对应第 27.5 分钟；峰值涨幅中位 +679%（532–1180%）。
- 5m K 线：中位 83 根、见顶中位第 5 根；首60s末到峰值再涨中位 384%（历时 1620s）；tick 时长中位 114434s；末价较首笔中位 42.81%，末价相对峰值中位 -79.33%（分桶：A -37.91% / B -83.81% / D3 -79.33%）。
- **D3 零信号**：D3 4 只零信号：mid_high_steady 4；首60s 中位 60.5 笔/5.73 BNB/37 钱包，见顶中位 1680s。（分类：mid_high_steady×4）
- **B 桶主拒臂**：{"mm_double_giant_block": 1, "high_hold_peak_dry": 1, "mm_notorious_holder": 1, "high_hold_ma60_deep_fall": 1}
- **代表票**：w0 币安人不打羊 `0x32e51de0ff6c307371ceac7383aec04ee0d87777`（D，+1,180%）；w0 FLOOR `0x3ee70b611952c6fcf1dcc8511263395f90897777`（A，+1,152%）；w1 建 `0x937f51b3761b85176f4317157d7b5111a3207777`（B，+1,084%）；w0 币安不打羊 `0x1ba6cf2480a1d5e6388844ed954b7f1468557777`（D，+758.79%）

### 慢热低早期活跃（长时爬升）（`slow_heat`）

- **样本/分桶**：n=8（w0 1 / w1 7；A 0 / B 2 / D3 6）。
- **长期趋势**：长期趋势：慢热低早期活跃（长时爬升）：n=8（w0 1/w1 7；A 0/B 2/D3 6）。首60s 中位 2.5 笔（买 2/卖 0）、买额 0.94 BNB、2 钱包、2.5 块、60s 涨跌 0.01%；1m/5m 见顶中位 1064s（约第 17.5 根 1m、第 3 根 5m），峰前最大回撤中位 13.32%，峰值涨幅中位 742%，末价相对峰值中位 -42.08%（A —% / B -85.79% / D3 0%）。 首 60s 几乎无成交（极低活跃），之后经长时间缓慢爬升/低位蓄势再爆发。
- **首 60s 结构**：首60s 中位：2.5 笔（买 2/卖 0）、买额 0.94 BNB / 卖额 0 BNB、2 钱包、2.5 区块（每块 1 笔）、首块买 1 钱包/0.53 BNB；60s 涨跌 0.01%（最大涨 1.67%）；区间：笔数 1–6、钱包 1–4、60s 涨跌 -20.32–15.42%。
- 1m K 线：峰前中位约 79.5 根（10 涨/1.5 跌、最大连涨 4.5 根），峰前最大回撤中位 13.32%，≥20% 回调次数中位 0，二段拉升占比 0%；见顶中位 1064s（范围 612–65046s），对应第 17.5 分钟；峰值涨幅中位 +742%（502–1199%）。
- 5m K 线：中位 28.5 根、见顶中位第 3 根；首60s末到峰值再涨中位 832%（历时 1004s）；tick 时长中位 111882s；末价较首笔中位 427%，末价相对峰值中位 -42.08%（分桶：A —% / B -85.79% / D3 0%）。
- **D3 零信号**：D3 6 只零信号：low_activity_slow_heat 6；首60s 中位 2.5 笔/0.94 BNB/2 钱包，见顶中位 1064s。（分类：low_activity_slow_heat×6）
- **B 桶主拒臂**：{"high_hold_60s_band": 2}
- **代表票**：w1 恩皮西 `0xb4230d77bc9b3c520e7fe7dbf6144832c19a7777`（D，+1,163%）；w1 火羊 `0xa453df7cb863a9422746f63c2b6fda89967a7777`（D，+1,109%）；w0 Djungelskog `0x0d3a335ae5257b57511dc2f7a05712f6d75e7777`（D，+927.01%）；w1 RSG `0x79ac9945818c63654fa860f199ff0814de167777`（D，+850.03%）

### 震荡上行（回撤大/方向反复）（`choppy_wave`）

- **样本/分桶**：n=1（w0 0 / w1 1；A 0 / B 1 / D3 0）。
- **长期趋势**：长期趋势：震荡上行（回撤大/方向反复）：n=1（w0 0/w1 1；A 0/B 1/D3 0）。首60s 中位 84 笔（买 55/卖 29）、买额 8.33 BNB、58 钱包、42 块、60s 涨跌 139%；1m/5m 见顶中位 151s（约第 2 根 1m、第 0 根 5m），峰前最大回撤中位 53.56%，峰值涨幅中位 523%，末价相对峰值中位 -84.84%（A —% / B -84.84% / D3 —%）。 价格反复大回撤、方向切换多，趋势不稳。
- **首 60s 结构**：首60s 中位：84 笔（买 55/卖 29）、买额 8.33 BNB / 卖额 4.41 BNB、58 钱包、42 区块（每块 2 笔）、首块买 1 钱包/0.2 BNB；60s 涨跌 139%（最大涨 162%）；区间：笔数 84–84、钱包 58–58、60s 涨跌 139–139%。
- 1m K 线：峰前中位约 60 根（2 涨/1 跌、最大连涨 2 根），峰前最大回撤中位 53.56%，≥20% 回调次数中位 1，二段拉升占比 0%；见顶中位 151s（范围 151–151s），对应第 2 分钟；峰值涨幅中位 +523%（523–523%）。
- 5m K 线：中位 27 根、见顶中位第 0 根；首60s末到峰值再涨中位 160%（历时 91s）；tick 时长中位 253485s；末价较首笔中位 -5.51%，末价相对峰值中位 -84.84%（分桶：A —% / B -84.84% / D3 —%）。
- **D3 零信号**：D3 0 只零信号：；首60s 中位 84 笔/8.33 BNB/58 钱包，见顶中位 151s。（分类：）
- **B 桶主拒臂**：{"mm_double_giant_block": 1}
- **代表票**：w1 ONE `0x3160de2203470e41e10e4df84272d75c4e6a7777`（B，+523.18%）

## 5. 不立项逐形态明确证据（用户 2026-12-20 要求五门槛矩阵）

> 目标：业务可理解性 / 数据支持 / 初步收益与可改进空间（目标 ROI≥15% 且召回较多）/ 金狗漏放严重时倾向新 pointType 但须盈利 / 盈利来源（对手盘逻辑）。以下每形态逐一给证据、代表票、前60s/1m/5m 数字、五门槛矩阵与未来立项条件。

### 回调后再启动（多段拉升）（`pullback_relaunch`）— 结论：**不立项**

- **代表票**：w0 ANON `0xa1496185ccd9618b35531f48a205488a5683ffff`（B，+1,391%）；w0 WAJ `0xd4ff7c3292af3868c9c12077481fbb9f20acffff`（B，+1,365%）；w1 TWO `0x14eb8864d4a84a9bdf41e0fd05fd35a693f3ffff`（D，+1,349%）；w1 祥祥美美善善 `0x49966c09341957669dcd21532a3f891f3c6fffff`（B，+1,325%）
- **前 60s / 1m / 5m 数字**：首60s 中位：58 笔（买 36/卖 14.5）、买额 4.79 BNB / 卖额 2.2 BNB、31 钱包、36.5 区块（每块 1.71 笔）、首块买 1 钱包/0.52 BNB；60s 涨跌 51.41%（最大涨 82.94%）；区间：笔数 1–585、钱包 1–235、60s 涨跌 -18.34–470%。 1m K 线：峰前中位约 152 根（31.5 涨/22 跌、最大连涨 6 根），峰前最大回撤中位 45.86%，≥20% 回调次数中位 2，二段拉升占比 100%；见顶中位 4865s（范围 175–334097s），对应第 80.5 分钟；峰值涨幅中位 +891%（532–1391%）。 5m K 线：中位 60.5 根、见顶中位第 15.5 根；首60s末到峰值再涨中位 516%（历时 4805s）；tick 时长中位 71766s；末价较首笔中位 857%，末价相对峰值中位 0%（分桶：A 0% / B -71.64% / D3 0%）。
- **五门槛矩阵**：

| 门槛 | 是否通过 | 证据 |
|---|---|---|
| ①业务可理解性 | 不通过 | A 桶 14 只已被现有类型实际买入；B 43 只均由现有类型触发后被既有保护臂拦截（主拒族 {'high_hold_60s_band': 16, 'high_hold_peak_dry': 14, 'mm_double_giant_block': 3, 'mm_heavy_sell_pressure': 1, 'mm_pulse_leg': 1, 'high_hold_gap90': 1, 'high_hold_thin_turnover': 2, 'high_hold_long_gap': 2, 'high_hold_near_peak_high_cap': 1, 'mm_fast_block_pull': 1, 'high_hold_holder_shrink': 1}）；D3 19 只现有 7 条有效买腿零命中。形态本身无独立对手盘故事可解释为「谁在买/为什么持续买」，与现有 HHR/早买/做市系机制重叠，不构成新类型业务闭环。 |
| ②数据支持 | 不通过 | n=76（w0 35/w1 41）；A 14/B 43/D3 19；首60s 中位 58 笔/4.79 BNB/31 钱包/+51.41%；见顶中位 4865s、峰前回撤 45.86%。样本跨窗同向仅在形态分型（事后 K 线分型，买点前不可完整观测），无独立触发腿的前向收益证据。 |
| ③初步收益与可改进空间 | 不通过 | 无该形态独立 pointType/买腿的引擎成交与 ROI；B 桶被拦后末价相对峰值中位 -71.64%（回吐显著），放行金狗静态样本稀薄且多为右尾；D3 零信号。未达到目标 ROI≥15% 且召回较多所需证据（仅 in-sample 形态统计，无引擎 A/B）。 |
| ④金狗漏放严重度 | 通过 | 金狗漏放 = B 43 + D3 19 = 62 只（占该形态 81.6%）；但其中 A 14 只已被现有覆盖、B 为既有保护臂主动拦截而非触发层缺失、D3 为高/低活跃结构性失配。按用户判据「金狗漏放特别严重倾向新 pointType 但须盈利」：有漏放但无盈利证据，不立项。 |
| ⑤盈利来源/对手方 | 不通过 | 未识别到可事前区分的新盈利来源（现有 HHR/做市/早买系统的触发与保护臂已覆盖其可买时点；其余为追高或低活跃不可事前区分）。不满足「买点前可算 + 跨窗同向 + 与现有类型差异清楚 + 有盈利来源」。 |

- **未来立项条件**：若未来出现可事前计算的独立触发因子且满足：w0/w1 近期样本 ≥20 只或占金狗漏放主因、在保持现有类型不变下五窗引擎 A/B ROI ≥15% 且召回增加、右尾风险可接受（ex-top2 仍正）、并通过 skeptic 预审，方可重新立项；否则保持 backlog 观察。

### 首2分钟急拉见顶（`instant_spike`）— 结论：**不立项**

- **代表票**：w0 电子羊 `0x8538cdd6fd820cee7d89a39673c34f6fda007777`（D，+1,177%）；w0 大孜然 `0x806c8c6027205654392eae85f99aea3843887777`（A，+1,159%）；w0 SPACE SHEEP `0x4f1e81a9d5b9212ebb8542657bff153592f77777`（A，+1,159%）；w1 BRRRRR `0xf15e27d17351a1817fef895e6675b6bab1b07777`（B，+1,128%）
- **前 60s / 1m / 5m 数字**：首60s 中位：141 笔（买 116/卖 22.5）、买额 22.07 BNB / 卖额 5.46 BNB、93.5 钱包、45.5 区块（每块 3.8 笔）、首块买 2 钱包/1.21 BNB；60s 涨跌 666%（最大涨 703%）；区间：笔数 9–562、钱包 7–213、60s 涨跌 -21.35–1177%。 1m K 线：峰前中位约 2 根（1 涨/0 跌、最大连涨 1 根），峰前最大回撤中位 0%，≥20% 回调次数中位 0，二段拉升占比 0%；见顶中位 47s（范围 9–120s），对应第 0.5 分钟；峰值涨幅中位 +988%（545–1200%）。 5m K 线：中位 1 根、见顶中位第 0 根；首60s末到峰值再涨中位 28.58%（历时 -13s）；tick 时长中位 64s；末价较首笔中位 988%，末价相对峰值中位 0%（分桶：A 0% / B 0% / D3 0%）。
- **五门槛矩阵**：

| 门槛 | 是否通过 | 证据 |
|---|---|---|
| ①业务可理解性 | 不通过 | A 桶 8 只已被现有类型实际买入；B 10 只均由现有类型触发后被既有保护臂拦截（主拒族 {'mm_heavy_sell_pressure': 1, 'mm_notorious_holder': 2, 'mm_dev_partial_sell': 2, 'mm_fast_block_pull': 1, 'high_hold_peak_dry': 1, 'mm_double_giant_block': 1, 'mm_holder_recent4_weak': 1, 'mm_pulse_leg': 1}）；D3 6 只现有 7 条有效买腿零命中。形态本身无独立对手盘故事可解释为「谁在买/为什么持续买」，与现有 HHR/早买/做市系机制重叠，不构成新类型业务闭环。 |
| ②数据支持 | 不通过 | n=24（w0 10/w1 14）；A 8/B 10/D3 6；首60s 中位 141 笔/22.07 BNB/93.5 钱包/+666%；见顶中位 47s、峰前回撤 0%。样本跨窗同向仅在形态分型（事后 K 线分型，买点前不可完整观测），无独立触发腿的前向收益证据。 |
| ③初步收益与可改进空间 | 不通过 | 无该形态独立 pointType/买腿的引擎成交与 ROI；B 桶被拦后末价相对峰值中位 0%（回吐显著），放行金狗静态样本稀薄且多为右尾；D3 零信号。未达到目标 ROI≥15% 且召回较多所需证据（仅 in-sample 形态统计，无引擎 A/B）。 |
| ④金狗漏放严重度 | 通过 | 金狗漏放 = B 10 + D3 6 = 16 只（占该形态 66.7%）；但其中 A 8 只已被现有覆盖、B 为既有保护臂主动拦截而非触发层缺失、D3 为高/低活跃结构性失配。按用户判据「金狗漏放特别严重倾向新 pointType 但须盈利」：有漏放但无盈利证据，不立项。 |
| ⑤盈利来源/对手方 | 不通过 | 未识别到可事前区分的新盈利来源（现有 HHR/做市/早买系统的触发与保护臂已覆盖其可买时点；其余为追高或低活跃不可事前区分）。不满足「买点前可算 + 跨窗同向 + 与现有类型差异清楚 + 有盈利来源」。 |

- **未来立项条件**：若未来出现可事前计算的独立触发因子且满足：w0/w1 近期样本 ≥20 只或占金狗漏放主因、在保持现有类型不变下五窗引擎 A/B ROI ≥15% 且召回增加、右尾风险可接受（ex-top2 仍正）、并通过 skeptic 预审，方可重新立项；否则保持 backlog 观察。

### 快速阶梯拉升（`fast_ladder`）— 结论：**不立项**

- **代表票**：w1 PEPEOW `0x8c378067c90994b731929f8dd76dce4abd8f7777`（B，+1,191%）；w1 你放羊过来 `0xce257a2d3af5b854c918781309bb57e1bff47777`（D，+1,169%）；w1 QRM `0x1e290c1e746ce85098c47f4de49bee78dd327777`（A，+1,152%）；w1 SFM `0xd7ab9513476ec7f2a27b1d5965ddcfe771637777`（D，+1,149%）
- **前 60s / 1m / 5m 数字**：首60s 中位：98.5 笔（买 65.5/卖 36.5）、买额 11.21 BNB / 卖额 5.02 BNB、59 钱包、56 区块（每块 2.37 笔）、首块买 1 钱包/0.41 BNB；60s 涨跌 187%（最大涨 232%）；区间：笔数 23–913、钱包 19–330、60s 涨跌 45.03–426%。 1m K 线：峰前中位约 7.5 根（4 涨/1 跌、最大连涨 3 根），峰前最大回撤中位 5.79%，≥20% 回调次数中位 0，二段拉升占比 0%；见顶中位 287s（范围 122–599s），对应第 4 分钟；峰值涨幅中位 +908%（501–1191%）。 5m K 线：中位 2 根、见顶中位第 0 根；首60s末到峰值再涨中位 233%（历时 227s）；tick 时长中位 457s；末价较首笔中位 908%，末价相对峰值中位 0%（分桶：A 0% / B -83.84% / D3 0%）。
- **五门槛矩阵**：

| 门槛 | 是否通过 | 证据 |
|---|---|---|
| ①业务可理解性 | 不通过 | A 桶 5 只已被现有类型实际买入；B 11 只均由现有类型触发后被既有保护臂拦截（主拒族 {'high_hold_60s_band': 6, 'mm_first_big_buy_blocks': 1, 'mm_low_block_liquidity': 1, 'mm_multi_wallet_bundle': 1, 'mm_notorious_holder': 1, 'mm_giant_buy_block': 1}）；D3 4 只现有 7 条有效买腿零命中。形态本身无独立对手盘故事可解释为「谁在买/为什么持续买」，与现有 HHR/早买/做市系机制重叠，不构成新类型业务闭环。 |
| ②数据支持 | 不通过 | n=20（w0 6/w1 14）；A 5/B 11/D3 4；首60s 中位 98.5 笔/11.21 BNB/59 钱包/+187%；见顶中位 287s、峰前回撤 5.79%。样本跨窗同向仅在形态分型（事后 K 线分型，买点前不可完整观测），无独立触发腿的前向收益证据。 |
| ③初步收益与可改进空间 | 不通过 | 无该形态独立 pointType/买腿的引擎成交与 ROI；B 桶被拦后末价相对峰值中位 -83.84%（回吐显著），放行金狗静态样本稀薄且多为右尾；D3 零信号。未达到目标 ROI≥15% 且召回较多所需证据（仅 in-sample 形态统计，无引擎 A/B）。 |
| ④金狗漏放严重度 | 通过 | 金狗漏放 = B 11 + D3 4 = 15 只（占该形态 75%）；但其中 A 5 只已被现有覆盖、B 为既有保护臂主动拦截而非触发层缺失、D3 为高/低活跃结构性失配。按用户判据「金狗漏放特别严重倾向新 pointType 但须盈利」：有漏放但无盈利证据，不立项。 |
| ⑤盈利来源/对手方 | 不通过 | 未识别到可事前区分的新盈利来源（现有 HHR/做市/早买系统的触发与保护臂已覆盖其可买时点；其余为追高或低活跃不可事前区分）。不满足「买点前可算 + 跨窗同向 + 与现有类型差异清楚 + 有盈利来源」。 |

- **未来立项条件**：若未来出现可事前计算的独立触发因子且满足：w0/w1 近期样本 ≥20 只或占金狗漏放主因、在保持现有类型不变下五窗引擎 A/B ROI ≥15% 且召回增加、右尾风险可接受（ex-top2 仍正）、并通过 skeptic 预审，方可重新立项；否则保持 backlog 观察。

### 稳步爬升（`steady_climb`）— 结论：**不立项**

- **代表票**：w0 币安人不打羊 `0x32e51de0ff6c307371ceac7383aec04ee0d87777`（D，+1,180%）；w0 FLOOR `0x3ee70b611952c6fcf1dcc8511263395f90897777`（A，+1,152%）；w1 建 `0x937f51b3761b85176f4317157d7b5111a3207777`（B，+1,084%）；w0 币安不打羊 `0x1ba6cf2480a1d5e6388844ed954b7f1468557777`（D，+758.79%）
- **前 60s / 1m / 5m 数字**：首60s 中位：60.5 笔（买 41.5/卖 20）、买额 5.73 BNB / 卖额 0.81 BNB、37 钱包、47 区块（每块 2.25 笔）、首块买 1 钱包/0.12 BNB；60s 涨跌 88.55%（最大涨 139%）；区间：笔数 18–355、钱包 15–175、60s 涨跌 6.06–443%。 1m K 线：峰前中位约 205 根（18 涨/6 跌、最大连涨 6 根），峰前最大回撤中位 15.3%，≥20% 回调次数中位 0，二段拉升占比 0%；见顶中位 1680s（范围 150–86286s），对应第 27.5 分钟；峰值涨幅中位 +679%（532–1180%）。 5m K 线：中位 83 根、见顶中位第 5 根；首60s末到峰值再涨中位 384%（历时 1620s）；tick 时长中位 114434s；末价较首笔中位 42.81%，末价相对峰值中位 -79.33%（分桶：A -37.91% / B -83.81% / D3 -79.33%）。
- **五门槛矩阵**：

| 门槛 | 是否通过 | 证据 |
|---|---|---|
| ①业务可理解性 | 不通过 | A 桶 2 只已被现有类型实际买入；B 4 只均由现有类型触发后被既有保护臂拦截（主拒族 {'mm_double_giant_block': 1, 'high_hold_peak_dry': 1, 'mm_notorious_holder': 1, 'high_hold_ma60_deep_fall': 1}）；D3 4 只现有 7 条有效买腿零命中。形态本身无独立对手盘故事可解释为「谁在买/为什么持续买」，与现有 HHR/早买/做市系机制重叠，不构成新类型业务闭环。 |
| ②数据支持 | 不通过 | n=10（w0 6/w1 4）；A 2/B 4/D3 4；首60s 中位 60.5 笔/5.73 BNB/37 钱包/+88.55%；见顶中位 1680s、峰前回撤 15.3%。样本跨窗同向仅在形态分型（事后 K 线分型，买点前不可完整观测），无独立触发腿的前向收益证据。 |
| ③初步收益与可改进空间 | 不通过 | 无该形态独立 pointType/买腿的引擎成交与 ROI；B 桶被拦后末价相对峰值中位 -83.81%（回吐显著），放行金狗静态样本稀薄且多为右尾；D3 零信号。未达到目标 ROI≥15% 且召回较多所需证据（仅 in-sample 形态统计，无引擎 A/B）。 |
| ④金狗漏放严重度 | 通过 | 金狗漏放 = B 4 + D3 4 = 8 只（占该形态 80%）；但其中 A 2 只已被现有覆盖、B 为既有保护臂主动拦截而非触发层缺失、D3 为高/低活跃结构性失配。按用户判据「金狗漏放特别严重倾向新 pointType 但须盈利」：有漏放但无盈利证据，不立项。 |
| ⑤盈利来源/对手方 | 不通过 | 未识别到可事前区分的新盈利来源（现有 HHR/做市/早买系统的触发与保护臂已覆盖其可买时点；其余为追高或低活跃不可事前区分）。不满足「买点前可算 + 跨窗同向 + 与现有类型差异清楚 + 有盈利来源」。 |

- **未来立项条件**：若未来出现可事前计算的独立触发因子且满足：w0/w1 近期样本 ≥20 只或占金狗漏放主因、在保持现有类型不变下五窗引擎 A/B ROI ≥15% 且召回增加、右尾风险可接受（ex-top2 仍正）、并通过 skeptic 预审，方可重新立项；否则保持 backlog 观察。

### 慢热低早期活跃（长时爬升）（`slow_heat`）— 结论：**不立项**

- **代表票**：w1 恩皮西 `0xb4230d77bc9b3c520e7fe7dbf6144832c19a7777`（D，+1,163%）；w1 火羊 `0xa453df7cb863a9422746f63c2b6fda89967a7777`（D，+1,109%）；w0 Djungelskog `0x0d3a335ae5257b57511dc2f7a05712f6d75e7777`（D，+927.01%）；w1 RSG `0x79ac9945818c63654fa860f199ff0814de167777`（D，+850.03%）
- **前 60s / 1m / 5m 数字**：首60s 中位：2.5 笔（买 2/卖 0）、买额 0.94 BNB / 卖额 0 BNB、2 钱包、2.5 区块（每块 1 笔）、首块买 1 钱包/0.53 BNB；60s 涨跌 0.01%（最大涨 1.67%）；区间：笔数 1–6、钱包 1–4、60s 涨跌 -20.32–15.42%。 1m K 线：峰前中位约 79.5 根（10 涨/1.5 跌、最大连涨 4.5 根），峰前最大回撤中位 13.32%，≥20% 回调次数中位 0，二段拉升占比 0%；见顶中位 1064s（范围 612–65046s），对应第 17.5 分钟；峰值涨幅中位 +742%（502–1199%）。 5m K 线：中位 28.5 根、见顶中位第 3 根；首60s末到峰值再涨中位 832%（历时 1004s）；tick 时长中位 111882s；末价较首笔中位 427%，末价相对峰值中位 -42.08%（分桶：A —% / B -85.79% / D3 0%）。
- **五门槛矩阵**：

| 门槛 | 是否通过 | 证据 |
|---|---|---|
| ①业务可理解性 | 不通过 | A 桶 0 只已被现有类型实际买入；B 2 只均由现有类型触发后被既有保护臂拦截（主拒族 {'high_hold_60s_band': 2}）；D3 6 只现有 7 条有效买腿零命中。形态本身无独立对手盘故事可解释为「谁在买/为什么持续买」，与现有 HHR/早买/做市系机制重叠，不构成新类型业务闭环。 |
| ②数据支持 | 不通过 | n=8（w0 1/w1 7）；A 0/B 2/D3 6；首60s 中位 2.5 笔/0.94 BNB/2 钱包/+0.01%；见顶中位 1064s、峰前回撤 13.32%。样本跨窗同向仅在形态分型（事后 K 线分型，买点前不可完整观测），无独立触发腿的前向收益证据。 |
| ③初步收益与可改进空间 | 不通过 | 无该形态独立 pointType/买腿的引擎成交与 ROI；B 桶被拦后末价相对峰值中位 -85.79%（回吐显著），放行金狗静态样本稀薄且多为右尾；D3 零信号。未达到目标 ROI≥15% 且召回较多所需证据（仅 in-sample 形态统计，无引擎 A/B）。 |
| ④金狗漏放严重度 | 通过 | 金狗漏放 = B 2 + D3 6 = 8 只（占该形态 100%）；但其中 A 0 只已被现有覆盖、B 为既有保护臂主动拦截而非触发层缺失、D3 为高/低活跃结构性失配。按用户判据「金狗漏放特别严重倾向新 pointType 但须盈利」：有漏放但无盈利证据，不立项。 |
| ⑤盈利来源/对手方 | 不通过 | 未识别到可事前区分的新盈利来源（现有 HHR/做市/早买系统的触发与保护臂已覆盖其可买时点；其余为追高或低活跃不可事前区分）。不满足「买点前可算 + 跨窗同向 + 与现有类型差异清楚 + 有盈利来源」。 |

- **未来立项条件**：若未来出现可事前计算的独立触发因子且满足：w0/w1 近期样本 ≥20 只或占金狗漏放主因、在保持现有类型不变下五窗引擎 A/B ROI ≥15% 且召回增加、右尾风险可接受（ex-top2 仍正）、并通过 skeptic 预审，方可重新立项；否则保持 backlog 观察。

### 震荡上行（回撤大/方向反复）（`choppy_wave`）— 结论：**不立项**

- **代表票**：w1 ONE `0x3160de2203470e41e10e4df84272d75c4e6a7777`（B，+523.18%）
- **前 60s / 1m / 5m 数字**：首60s 中位：84 笔（买 55/卖 29）、买额 8.33 BNB / 卖额 4.41 BNB、58 钱包、42 区块（每块 2 笔）、首块买 1 钱包/0.2 BNB；60s 涨跌 139%（最大涨 162%）；区间：笔数 84–84、钱包 58–58、60s 涨跌 139–139%。 1m K 线：峰前中位约 60 根（2 涨/1 跌、最大连涨 2 根），峰前最大回撤中位 53.56%，≥20% 回调次数中位 1，二段拉升占比 0%；见顶中位 151s（范围 151–151s），对应第 2 分钟；峰值涨幅中位 +523%（523–523%）。 5m K 线：中位 27 根、见顶中位第 0 根；首60s末到峰值再涨中位 160%（历时 91s）；tick 时长中位 253485s；末价较首笔中位 -5.51%，末价相对峰值中位 -84.84%（分桶：A —% / B -84.84% / D3 —%）。
- **五门槛矩阵**：

| 门槛 | 是否通过 | 证据 |
|---|---|---|
| ①业务可理解性 | 不通过 | A 桶 0 只已被现有类型实际买入；B 1 只均由现有类型触发后被既有保护臂拦截（主拒族 {'mm_double_giant_block': 1}）；D3 0 只现有 7 条有效买腿零命中。形态本身无独立对手盘故事可解释为「谁在买/为什么持续买」，与现有 HHR/早买/做市系机制重叠，不构成新类型业务闭环。 |
| ②数据支持 | 不通过 | n=1（w0 0/w1 1）；A 0/B 1/D3 0；首60s 中位 84 笔/8.33 BNB/58 钱包/+139%；见顶中位 151s、峰前回撤 53.56%。样本跨窗同向仅在形态分型（事后 K 线分型，买点前不可完整观测），无独立触发腿的前向收益证据。 |
| ③初步收益与可改进空间 | 不通过 | 无该形态独立 pointType/买腿的引擎成交与 ROI；B 桶被拦后末价相对峰值中位 -84.84%（回吐显著），放行金狗静态样本稀薄且多为右尾；D3 零信号。未达到目标 ROI≥15% 且召回较多所需证据（仅 in-sample 形态统计，无引擎 A/B）。 |
| ④金狗漏放严重度 | 通过 | 金狗漏放 = B 1 + D3 0 = 1 只（占该形态 100%）；但其中 A 0 只已被现有覆盖、B 为既有保护臂主动拦截而非触发层缺失、D3 为高/低活跃结构性失配。按用户判据「金狗漏放特别严重倾向新 pointType 但须盈利」：有漏放但无盈利证据，不立项。 |
| ⑤盈利来源/对手方 | 不通过 | 未识别到可事前区分的新盈利来源（现有 HHR/做市/早买系统的触发与保护臂已覆盖其可买时点；其余为追高或低活跃不可事前区分）。不满足「买点前可算 + 跨窗同向 + 与现有类型差异清楚 + 有盈利来源」。 |

- **未来立项条件**：若未来出现可事前计算的独立触发因子且满足：w0/w1 近期样本 ≥20 只或占金狗漏放主因、在保持现有类型不变下五窗引擎 A/B ROI ≥15% 且召回增加、右尾风险可接受（ex-top2 仍正）、并通过 skeptic 预审，方可重新立项；否则保持 backlog 观察。

## 6. 能召回 vs 不能召回金狗形态结论

### 6.1 能召回金狗（A 桶 29 只，基线策略实际买入）

| 指标 | 值 |
|---|---|
| 票数 / 胜率 | 29 / 65.52%（19 胜） |
| 等权平均 ROI / 中位 ROI | 70.04% / 47.87% |
| 总净额 / 总成本 / 组合 ROI | 4.0625 BNB / 5.8 BNB / 70.04% |
| ex-top1 ROI / ex-top2 ROI | 64.45% / 58.93% |
| 分类 | {"sell_leg_truncated": 7, "real_capture": 15, "failed_stop_loss_reversal": 7} |
| 形态分布 | pullback_relaunch×14, instant_spike×8, fast_ladder×5, steady_climb×2 |

| 窗口 | n | 胜率 | 均 ROI | 中位 ROI | ex-top1 | ex-top2 | 分类 |
|---|---:|---:|---:|---:|---:|---:|---|
| w0 | 11 | 63.64% | 72.49% | 36.36% | 78.04% | 64.29% | {"sell_leg_truncated": 3, "real_capture": 5, "failed_stop_loss_reversal": 3} |
| w1 | 18 | 66.67% | 68.55% | 49.28% | 66.75% | 63.19% | {"sell_leg_truncated": 4, "real_capture": 10, "failed_stop_loss_reversal": 4} |

**逐只 A 桶金狗归因（entryVsAthPct / MFE / exitLeg / postExitToPeakSec）**：

| 窗口 | 代币 | 地址 | 分类 | ROI | MFE | MAE | entryVsAth | peakRel(s) | hit500RelEntry(s) | exitLeg | postExitToPeak(s) | 买点类型 | 形态 |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---|---:|---|---|
| w0 | 橘宝 | `0x92135af55eab002ea6c1542c6b9215659c637777` | failed_stop_loss_reversal | -2.84% | 0.14% | -2.86% | -58.76% | 254 | 254 | 做市币无新买盘离场(成交后 5.3s 累计外部买 0.012B) | 249 | market_maker_regular_pit | pullback_relaunch |
| w0 | 大孜然 | `0x806c8c6027205654392eae85f99aea3843887777` | real_capture | 201.77% | 420.07% | 2.86% | -80.77% | 46 | 24 | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | 0 | mm_early_organic_momentum | instant_spike |
| w0 | FLOOR | `0x3ee70b611952c6fcf1dcc8511263395f90897777` | real_capture | 187.05% | 237.26% | 1.35% | -74.43% | 824 | 59 | 尖刺上涨-冲高落袋1卡 + 毕业止盈①-进度90%卖半 + 收益100%止盈-回踩落袋1卡 | 321 | mm_early_organic_momentum | steady_climb |
| w0 | alife | `0x203d214702980d2d759cddbdd051b6d7cb9e7777` | real_capture | 67.24% | 83.68% | 0.98% | -70.30% | 274 | 42 | 高点回撤锁利-即刻全清 | 198 | high_momentum_cool_turnover | fast_ladder |
| w0 | SPACE SHEEP | `0x4f1e81a9d5b9212ebb8542657bff153592f77777` | real_capture | 226.57% | 477.35% | -0.16% | -82.68% | 105 | 45 | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | 0 | mm_early_confirm | instant_spike |
| w0 | BIBI | `0xa7759cb35cdc7c021b4788da2576b819cea67777` | sell_leg_truncated | 16.98% | 115.92% | -12.27% | -83.06% | 3,472 | 1,129 | 高点回撤锁利-即刻全清 | 3,141 | mm_early_confirm | pullback_relaunch |
| w0 | 埃隆皇帝 | `0xa31cc8b2a910696f11ca2ebdeb059befeccf7777` | real_capture | 146.46% | 314.30% | 4.96% | -75.86% | 10 | 4 | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | 0 | mm_early_organic_momentum | instant_spike |
| w0 | APARTMENT | `0x983f44a976eb43ec1fc5e6ef7f54b0b263cc7777` | failed_stop_loss_reversal | -30.97% | 1.34% | -46.18% | -59.70% | 318 | 224 | 高点回撤锁利-即刻全清 | 310 | mm_early_organic_momentum | fast_ladder |
| w0 | 树懒 | `0x004646adf281376c3eede8558fc68cea16747777` | sell_leg_truncated | -35.42% | 45.45% | -35.45% | -72.71% | 927 | 551 | 高点回撤锁利-即刻全清 | 868 | mm_early_confirm | steady_climb |
| w0 | Djungelskog | `0x709473264a2d819c744c81985f73322a0d867777` | sell_leg_truncated | 36.36% | 91.34% | -5.52% | -81.97% | 2,339 | 2,197 | 高点回撤锁利-即刻全清 | 2,302 | market_maker_regular_pit | pullback_relaunch |
| w0 | E/Skill | `0x238a0b307d1beeb56b94eb9fea9f0d346c2c7777` | failed_stop_loss_reversal | -15.81% | 17.16% | -17.75% | -66.25% | 10,507 | 8,726 | 下跌止损A-趋势确认全清 | 10,454 | mm_early_organic_momentum | pullback_relaunch |
| w1 | QRM | `0x1e290c1e746ce85098c47f4de49bee78dd327777` | real_capture | 99.12% | 182.70% | -12.11% | -77.82% | 294 | 89 | 收益100%止盈-回踩落袋1卡 + 高点回撤锁利-即刻全清 | 57 | high_momentum_cool_turnover | fast_ladder |
| w1 | 币圈不打羊 | `0xd905eecd197349d92695504b7b70955b6e217777` | failed_stop_loss_reversal | -35.45% | -1.61% | -35.45% | -74.64% | 17,780 | 15,869 | 下跌止损A-趋势确认全清 | 17,639 | high_hold_retail | pullback_relaunch |
| w1 | BSC不打烊 | `0xdb8bbaa829c1bb72d66345946bb0f9d0a4327777` | sell_leg_truncated | 50.70% | 87.86% | 1.27% | -63.06% | 2,045 | 1,066 | 下跌止损A-趋势确认全清 | 1,240 | high_hold_retail | pullback_relaunch |
| w1 | 温暖小羊 | `0x2ff4aa9c15c80a16fcd01555892806f38eeb7777` | sell_leg_truncated | -6.31% | 78.81% | -15.31% | -81.76% | 334,075 | 173,094 | 高点回撤锁利-即刻全清 | 333,964 | mm_early_confirm | pullback_relaunch |
| w1 | C20BNB | `0xca5204f98bcd1c57e8b6a34fb2c634244dfc7777` | real_capture | 47.87% | 147.10% | 2.40% | -59.53% | 4 | 1 | 毕业事件全清 | 0 | market_maker_rhythm_pit | instant_spike |
| w1 | 羊你一生 | `0x7533293b6f8ab7e38b017742e20c4e03911d7777` | failed_stop_loss_reversal | -5.19% | 6.63% | -16.90% | -84.77% | 103,311 | 99,818 | 断流止损-无成交超时55s全清（稀疏盘豁免：没热∧没人卖∧人少 → 120s） | 102,872 | mm_early_organic_momentum | pullback_relaunch |
| w1 | nobodyinc | `0xad72518488bef11567e033c10ec529786fc87777` | sell_leg_truncated | -16.44% | 118.14% | -23.39% | -54.16% | 100 | 79 | 高点回撤锁利-即刻全清 | -196 | market_maker_regular_pit | instant_spike |
| w1 | NIUNIU | `0x295339d688c22ac33ccd34f36175c9c7bc4e7777` | real_capture | 41.34% | 110.12% | -4.48% | -75.30% | 111 | 8 | 高点回撤锁利-即刻全清 | 76 | market_maker_regular_pit | fast_ladder |
| w1 | CARDS | `0x03a5df0cec593787cbf55b7bb47b1603060d7777` | real_capture | 133.89% | 212.55% | 0.73% | -83.24% | 2,210 | 63 | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 高点回撤锁利-即刻全清 | 2,016 | mm_early_confirm | pullback_relaunch |
| w1 | 招财猫 | `0xae4040dc0fc1f5e199b2365b08635b8274c67777` | real_capture | 213.58% | 341.47% | -5.87% | -77.88% | 358 | 353 | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 | 1 | mm_early_organic_momentum | pullback_relaunch |
| w1 | BC | `0x20ea7020dc8ef4904134a293463ac6f71bed7777` | real_capture | 56.37% | 222.59% | 1.62% | -69.00% | 83 | 82 | 高点回撤锁利-即刻全清 | -158 | mm_early_organic_momentum | instant_spike |
| w1 | 吉祥羊 | `0x9f393c9f6906df84c3b3bae85333b32169727777` | sell_leg_truncated | 35.79% | 70.77% | -29.74% | -82.67% | 178,435 | 177,808 | 断流止损-无成交超时55s全清（稀疏盘豁免：没热∧没人卖∧人少 → 120s） | 177,641 | mm_early_organic_momentum | pullback_relaunch |
| w1 | 美绵绵祥绵绵善绵绵 | `0xb065ff9a1092773070edb295cb665ed596497777` | real_capture | 211.38% | 505.66% | 1.56% | -83.49% | 78 | 75 | 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | 0 | mm_early_organic_momentum | instant_spike |
| w1 | 量子 | `0x4fd661c094cee5fdbf461f814c2344ce17357777` | real_capture | 131.68% | 128.75% | -4.24% | -56.28% | 5 | 1 | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | 0 | mm_early_organic_momentum | instant_spike |
| w1 | BOME | `0x396f7fbe81815b88f9e469d011dfe5bfd7b47777` | real_capture | 189.57% | 471.68% | -3.63% | -82.51% | 179 | 141 | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | 0 | mm_early_confirm | fast_ladder |
| w1 | Hooke | `0xf3be3196a5cdedac9e11a5052e7e48a320ad7777` | failed_stop_loss_reversal | -4.74% | 32.18% | -5.07% | -80.49% | 14,937 | 14,411 | 下跌止损B-短腿深跌全清 | 14,781 | high_hold_retail | pullback_relaunch |
| w1 | ARTEX | `0xf82200fd4b9c5f24040ee8d42feec0a5d4e17777` | real_capture | 123.74% | 204.42% | -4.95% | -83.95% | 485 | 22 | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 高点回撤锁利-即刻全清 | 452 | mm_early_organic_momentum | pullback_relaunch |
| w1 | psyopcat | `0x3636b425cf1ae63b3460ded96566e5c65d2d7777` | failed_stop_loss_reversal | -32.99% | -1.09% | -50.05% | -76.01% | 780 | 733 | 高点回撤锁利-即刻全清 | 771 | mm_early_organic_momentum | pullback_relaunch |

**要点**：
- 能召回金狗特征：早期热+快+买额厚+买在加速段；A 桶 29 只中 `real_capture` 15 只（持仓内≥500% 且盈利退出），`sell_leg_truncated` 7 只，`failed_stop_loss_reversal` 7 只。
- **金狗是事后 ATH 正样本**：A 桶 entryVsAth 多在 −60%~−85%（ATH 发生在买入前或卖出后），MFE 中位约 200%；例如 BIBI entryVsAth −83.1%、MFE +115.9%、exitLeg 高点回撤锁利 +17.0%；APARTMENT entryVsAth −59.7%、MFE +1.3%、exitLeg 高点回撤锁利 −31.0%。放行金狗评价必须同时看 entryVsAth/MFE/exitLeg/postExitToPeak，不可只看金狗数量。

### 6.2 不能召回金狗（B 71 + D3 39 = 110 只）

- **B 桶（71 只，有信号被门链拒）＝看到了但既有门层主动保护**：全部 primaryGate=fp；主拒族：HHR 臂（60s_band / peak_dry / holder_shrink / ma60 / mean180 / thin_turnover / gap90 / near_peak 等）覆盖多数，做市系臂（double_giant / multi_wallet / fast_block_pull / pulse_leg / big_block 等）与早买系（early_low_exact / first_big_buy_blocks / early_high_ath）为次；B 桶 71 只有 ≥1 条 sole 信号的为 19 只（w0 11 / w1 8）；形态分布 pullback_relaunch 43 / fast_ladder 11 / instant_spike 10 / steady_climb 4 / slow_heat 2 / choppy_wave 1；末价相对峰值中位 −71.64%（回吐显著）。
- **D3 桶（39 只，零信号）＝触发层盲区**：全部 replayHits=[]；低活跃长尾 17（慢热 6 + 低活回调 11）、高活跃急拉阶梯 10、中高活跃回调 8、中高活跃稳步 4；首 60s 中位显著低于 A 桶；形态 pullback 19 / instant_spike 6 / slow_heat 6 / steady_climb 4 / fast_ladder 4。
- **核心差异**：是否在早买/动量窗口前 60s 足够热（笔数/买额/钱包广度）+ 买点相对峰值时机决定能否被现有类型接住；B 桶由既有 HHR/做市/早买保护臂主动拦截（多为共拦），D3 是现有 7 条有效买腿条件完全失配的慢热/极端急拉/中高活跃回调结构。不要把 B 普遍当误伤，也不要把 D3 混入门臂放宽。

## 7. 与上一轮（loop-20261220-1130Z，PT282/FP141）diff

| 维度 | 1130Z（PT282/FP141） | 1355Z（PT284/FP142） | 变化 |
|---|---|---|---|
| 金狗总数（w0/w1/合计） | 58 / 81 / 139 | 58 / 81 / 139 | 0（同一宇宙，无新增/丢失） |
| 分桶（A/B/C/D3/D4） | w0 12/31/0/15/0；w1 19/38/0/24/0；合计 31/69/0/39/0 | w0 11/32/0/15/0；w1 18/39/0/24/0；合计 **29/71/0/39/0** | A −2、B +2、D3 不变 |
| 形态样本 | 76/24/20/10/8/1 | 76/24/20/10/8/1 | 不变；fast_ladder A7/B9 → A5/B11 |
| 新增门控 | — | T432 五臂：HHR `high_hold_sell_tick_heavy` / `high_hold_act90_heavy`；regular `mm_reg_blk_net_buy_weak` / `mm_reg_act15s_overheated` / `mm_reg_post_gap_buy_thin` | 使 2 只 A→B |
| 新臂金狗拦截面 | — | mm_reg_act15s_overheated 拦金狗 27 票/63 信号（sole 0/primary 0）；high_hold_sell_tick_heavy 拦金狗 25 票/62 信号（sole 0/primary 1）；high_hold_act90_heavy 拦金狗 24 票/42 信号（sole 0/primary 0）；mm_reg_blk_net_buy_weak 拦金狗 22 票/38 信号（sole 0/primary 1）；mm_reg_post_gap_buy_thin 拦金狗 8 票/9 信号（sole 0/primary 0） | 新臂以共拦为主、直接 sole 为 0；但拦下原可成交信号致 2 只 A→B；HHR 旧臂 sole 分母随之下降（如 60s_band 五窗 sole 109 vs 上一轮 255 量级） |
| 翻转票 | — | w0 WAJ `0x94d4cc45…7777`（fast_ladder）；w1 NPC `0x83c4686c…ffff`（fast_ladder） | 原成交信号被新臂拦下 |
| A 桶实际成交 ROI | 31 只 21 胜 / 67.74% / 均 ROI 66.76%；ex-top2 56.19% | 29 只 19 胜 / 65.52% / 均 ROI 70.04%；ex-top2 58.93% | 去掉 WAJ/NPC 后胜率略降、均值略升 |
| G-P-1 giant 3→5 | backlog（静态正，sole+0.777B） | **不推荐**（sole 7 hyp+0.533B，ex-top2 −40.8%） | 降级 |
| G-P-2 peak_dry 8→6 | backlog（静态正，sole+1.037B） | **被 8→5 取代**（8→6 sole ex-top2 −6.4%；8→5 sole ex-top2 +6.1%） | 新提案 G-P-4 |
| G-P-3 gap90 90→180 | backlog（sole+0.363B，1 金狗） | **thin 续评**（any ex-top2 +2.6%；sole ex-top2 −2.6%；1 金狗 未央央） | 保持 backlog |
| 逐臂评估 | 33 条全 keep；6 条 do_not_repropose | 45 条：1 exempt_candidate（peak_dry）、2 needs_evidence（gap90/thin_turnover）、42 keep | 新增候选集中在 HHR peak_dry/gap90/thin_turnover |

> 失败/重试记录：w1 深挖 0x045556c6 首次 fetch failed → `--only` 重试成功；w1 shape scan 首次因工作目录未切到工作树 MODULE_NOT_FOUND 失败 → cd 工作树重跑 81/81 成功；golden-block-w1 在合并后重跑成功。

## 8. 数据文件与复现

- `findings/golden-dog.json`：全量机读（bCases/goldenDogBlockDetails/blockingArmAssessments/misInjuries/newShapes/candidateShapes/releasedGoldenAttribution/variants/modificationProposals/prevRoundDiff）。
- `findings/golden-dog-mis-injury.json` / `.md`：误伤专节（与 §3 同源）。
- `golden-dog-w0/`、`golden-dog-w1/`：工具原始 `golden-dogs.json/csv/report.md`（w1 已合并重试结果并清除 replayError）+ 本文增强 report.md。
- `golden-block-w0/w1.json`：逐臂金狗/普通票拦截明细；`golden-shapes-w0/w1.json`：前60s+1m/5m 形态扫描。
- `audit/audit-1355-w0..w4.jsonl.gz`：五窗全信号审计（5,820 BUY signals，含 blocked/primary/oc）；`audit/series-w0/w1.json.gz`：金狗全生命周期可靠 ticks；`audit/trades-w0/w1.json`、`audit/sells-w0/w1.json`、`audit/profiles-1355.json`。
- 复现入口（182 只读，工作树 `/home/ubuntu/richer-js-loop-1355`，HEAD `e1b9d2bc`）：`node scripts/golden-dog-miss/run.mjs --exp <w0 b79cff33 / w1 f7760dd4> --min-gain 500 --exclude-cat wash,high_mcap_wash,pump_dump --deep`；`node plugins/strategy-loop/scripts/golden-block-scan.cjs --golden <golden-dogs.json> --exp <exp> --window-key w0|w1 --out <out>`；`node plugins/strategy-loop/scripts/golden-shape-scan.cjs --golden <golden-dogs.json> --out <out>`。

## 9. 本轮经验（append-only）

- [2026-12-20] [loop-20261220-1355Z] 同基线跨轮金狗重跑先做逐票桶 diff：本轮 w0/w1 金狗总数与 1130Z 完全一致（139），PT284/FP142 只把 2 只 A→B（WAJ/NPC）→ 新臂拦截面与金狗召回变化精确可定位。
- [2026-12-20] [loop-20261220-1355Z] PT284 新增 HHR/做市 5 臂后，旧臂 sole 分母显著缩小（例如 60s_band 5w sole 由 255?→109 量级/单臂双窗共拦增多），上一轮基于旧基线得出的 sole 静态结论必须按当前基线重算。
- [2026-12-20] [loop-20261220-1355Z] 全信号池静态验证必须同时报 sole 与 any 放行、ex-top1/ex-top2/逐窗/右尾依赖：G-P-1（giant 3→5）在头部收益剔除后 ex-top2 −40.8%，提示此前仅看总 hyp 会高估；peak_dry 8→5 的 5~6 桶是主要正贡献来源（4~5 负，GD-P-1 8→4 已 A/B 否决）。
- [2026-12-20] [loop-20261220-1355Z] 放行金狗的 entryVsAthPct 普遍 -50%~-85%、goldenHitRelEntrySec 多为 null（买入后未再达 500%）；必须区分「事后 ATH 金狗」与「买入后可达收益」，不可把放行金狗数当收益证明。
- [2026-12-20] [loop-20261220-1355Z] 单票 30k+ ticks 深挖可达 10 分钟量级；失败单票 --only 重试并合并后须清理 replayError 与重跑 golden-block/shape-scan，避免残留 partial/标签错位。
