# 实验 9dab9702 实验 Case 深度分析（loop-case-analyst）

- **runId**：`case-20261221-9dab9702`
- **实验**：`9dab9702-4708-46ed-aeaa-7278d4a89369`（已停止实盘，PT290 / FP149 / SPT7 / 主包 v176；8 类激活，perCard 0.05 × 4 卡 = 0.2 BNB/笔）
- **5 个已成交回合**：萤火虫、LoopFloor、Universal、2027、ViceCity（全部 flap；实盘合计 1.0 BNB 成本 → 回收 0.7256 BNB，净 **−0.2744 BNB / ROI −27.44%**）
- **生成时间**：2026-12-21T11:45:00Z

## 0. 结论摘要（先机制、后数据）

1. **5 笔全亏不是策略/门/因子的系统性缺陷，而是「坏 regime 的 fire 价路径亏损」+「系统性执行层失血」叠加**：
   - **fire 价口径（按引擎 fire 价成交）5 笔合计 −0.1263 BNB（ROI −12.63%）**：5 笔 fire 口径收益 −0.75% / −4.42% / −3.62% / −26.28% / −28.08%。这不是孤立异常——同一天上午 w0-ext 回测同时段（12-21 06:00–10:50Z）12 个回合只有 2 个正收益、平均 ROI −15.4%，而 12-19/12-20 是连续大赢段；3 个类型（early_confirm / organic / HHR）长期五窗基线均为正（50.45% / 18.24% / 36.93%）。
   - **执行层拖累 −0.1481 BNB（占实际亏损 54%）**：
     - **4/5 快买**复现同一条链上指纹：我方 tx 恒 **0.05 gwei**（链面底价）→ 同块紧邻前一笔（idx=N−1）是 0.4~1.36 BNB 前置买单 @ **0.154321 gwei**（3.09×）推价 → 下一块**同一钱包 0x188eaf2c94…** 卖出几乎等额 BNB 砸回（三明治/back-run）。报价→实得 token 少 8.25%~19.96%，成交价高于 fire **+12.47%~+29.21%**（按报价成交可挽回 **0.0871 BNB**）。
     - **LoopFloor** 是链上 **10% 买入税 + 10% 卖出税**（Portal getTokenV8Safe buyTaxRate=1000/sellTaxRate=1000）：往返税负 ~19%，贡献 **−16.8pt（−0.0337 BNB）**；FA 465 键无 tax/fee 键、collector 只有 7777 后缀布尔、回测按 tick 价成交不含税 → 回测只显示 −4.56%，实盘 −28.24%。
2. **跨实验系统性证据（12-21 全部 5 个 live 实验，16 笔买入）**：
   - 我方 gasPrice **16/16 = 0.05 gwei**；成交价高于 fire **15/16**（均值 +12.25%，中位 +14.66%）；
   - 实得少于预成交报价 **11/16**，少 >10% **8/16**；报价→成交滑点合计 **0.1491 BNB**（平均吃掉卖得 6.9%）；
   - 完整「0.154321 gwei 前置买单 idx=N−1 + 下一块 0x188eaf2c94 等额卖出」指纹 **6/16**；
   - 16 笔 round 仅 **1 胜 15 负（均值 ROI −24.01%）**；执行拖累（returnRate − fire profitPercent）均值 **−11.32pt/回合**（中位 −8.03pt，最差 −29.10pt）。
3. **卖侧无新缺陷**：11 条 SELL 信号 5 executed / 6 blocked——4 条 weak_zhuang 是检测腿通过门（非弱庄→持有，设计）；2 条 famous_hold：2027 延迟 0.44s 后 mm_loss_broken 放行（≈1% 价格），ViceCity spikeUpTrim 被拦属 **T269 已否证方向**（台账 line 7383 全窗复核放行净 −1.01 BNB、伤毕业赢家），不重提。Universal slamNoCoverExit、LoopFloor stallStop、ViceCity profitLockExit 均按设计正确执行。
4. **买门/判据无候选**：ViceCity 两次更低价 regular_pit 信号（1.16e-8/1.25e-8）被 mm_pulse_leg / mm_big_block_buy / mm_first_block_pump_fade 等 6~7 个保护臂正确拦下（首块 1.41 BNB 买 + 首块涨幅 50.75%）。对 5 例共同形态（instant_spike 早买/高位延伸）做全池因子审查：现有键都有，但没有「无大赢家误伤 + 跨窗一致 + 样本足够」的原子阈值（详见各 Case factorCapabilityAssessments）。
5. **正式候选 1 个（执行层，不可回测 A/B）**：`CASE-20261221-exec-gas-bid` —— `BaseTrader._resolveGasPrice` 增加可选 live gas 竞价抬升（`max(chainGasPrice×4, 0.2 gwei)`，上限 10 gwei）。实测 gasUsed 248k–698k → 额外 gas 仅 **0.00005~0.00014 BNB/笔**（<0.1% 仓位），而一次夹击损失 0.016~0.035 BNB（贵 100~300 倍）。必须走 **LAT / Boss 批准 + live 小样本验证**（BacktestEngine 无块内排序/gas 竞价模型）。**另**：`slippageTolerance 20%→10%` 作为兜底列为 needs_evidence（会 revert 8/16，含唯一赢家中国量化交易员 +40.86%）；newFactor `tokenRoundTripTaxPct` 完整规格已写但列 backlog（不建议现在创建）。

**是否值得发起迭代**：**值得——但只针对执行层（gas 竞价/夹击）**，不是策略门/因子/卖腿改动；建议 Lead 将 `CASE-20261221-exec-gas-bid` 转给 LAT/实盘运维轨道并报 Boss；策略侧按「不改」收口并写入 improvement-points。

## 1. 跨 Case 对照总表

| Case | 地址 | 类型/腿 | fire 价 ROI | 实际 ROI | 执行拖累 | 买成交 vs fire | 卖成交 vs fire | 报价→实得 | 税 (bps) | 主因 |
|---|---|---|---|---|---|---|---|---|---|---|
| 2027 | `0x202787dd…7777` | mm_early_confirm / P29 | −0.75% | −29.93% | −29.18pt（−0.0584 B） | **+29.21%** | −8.78% | −19.96% | 0/100 | 同块 0.997B 前置买单夹击；下一块 1.007B 砸盘 |
| 萤火虫 | `0x3bf73456…7777` | mm_early_organic_momentum / P24 | −26.28% | −33.21% | −6.93pt（−0.0139 B） | +16.67% | +5.70% | −11.32% | 0/100（非BNB quote） | 同块 0.400B 前置买单夹击 + 8s 见顶左尾 |
| Universal | `0xb8b177d9…7777` | mm_early_confirm / P29 | −3.62% | −11.08% | −7.46pt（−0.0149 B） | +12.47% | +3.76% | −8.25% | 0/100 | 同块 1.357B 前置买单夹击 + 1.355B 砸盘（硬出口正确） |
| LoopFloor | `0xb3099bd3…7777` | high_hold_retail / P27 | −4.42% | −28.24% | −23.82pt（−0.0476 B） | +14.08%（税 11.1%） | −14.35%（税 10%） | 0.00% | **1000/1000 (10%/10%)** | 税 −16.8pt + 自身冲击/延迟 −7.0pt |
| ViceCity | `0x3c209418…7777` | mm_early_organic_momentum / P24 | −28.08% | −34.72% | −6.64pt（−0.0133 B） | +17.81% | +6.93% | −12.77% | 0/100 | 同块 0.528B 前置买单夹击 + 21s 见顶高位早买 |
| **合计** | | | **−0.1263 B** | **−0.2744 B** | **−0.1481 B** | | | | | 执行 54% / 策略路径 46% |

> 回测对照：w0-ext 回测 `ea58ab10-a463-415a-8a96-36417e6d49ce`（PT292/FP150/SPT8/v177）同 5 票买卖方向一致，合计 **−0.1435 BNB / ROI −14.35%**（其中 2027 因 v177 卖腿 profitLockExitHigh 晚 ~1.1s 记为 −9.22%，比 v176 实盘 fire 口径 −0.75% 差 8.5pt；其余 4 票 fire 价与实盘 fire 口径一致）。**实盘比回测多亏的 −0.1309 BNB 几乎全部是执行层摩擦（税 + 夹击 + 延迟）**。

## 2. 逐 Case 深度分析

### 2.1 2027 `0x202787dd04169cec22c4ee7e961f62130e5d7777`（mm_early_confirm）
- **时间线**：09:20:58 创建（首块 4 钱包 1.001B）→ 09:21:05.181 P29 首买 fire（1.0106e-8，age 7.2s，+82% launch，instant_spike）→ 09:21:06.22 成交（有效 1.3058e-8，**+29.21%**）→ 09:22:11 弱庄检测腿被 weak_zhuang 拦（非弱庄→持有）→ 09:22:13 峰值 1.5145e-8（fire +49.9%，对实际买价仅 +16.0%）→ 09:22:26.448 famous_hold 拦 P1 0.44s → 09:22:26.889 mm_loss_broken 豁免成交 P1（卖 fire 1.0030e-8，成交 9.150e-9，−8.78%）→ ROI **−29.93%**。
- **执行层根因**：fire 后我方以 0.05 gwei 广播，block 140615953 idx=1 落地；同块 idx=0 是 0x645f7be1… 0.997465 BNB 买单（gas **0.154321 gwei**），将价从 fire 1.0106e-8 推到 1.2658e-8；我方成交有效 1.3058e-8。预付报价 19.135M token → 实得 15.316M（**−19.96%**，仅比 minOut 高 0.05%）。下一块 140615954 idx=1 同一砸盘钱包 **0x188eaf2c94…** 卖 1.007208 BNB（0.15 gwei）。
- **判定**：**非必须支付成本**（执行层可改进）；fire 价路径 −0.75% 属正常噪声；门链/卖腿按设计（famous_hold 仅 0.44s）。候选：gas 竞价抬升。

### 2.2 萤火虫 `0x3bf73456007cff3223554c53303332f68fc37777`（mm_early_organic_momentum）
- **时间线**：08:14:22 创建（非 BNB quote 0x9b8e…，Portal nativeToQuoteSwap=true；首块 4 钱包 0.9897B）→ 08:14:29.545 P24 fire（1.2882e-8，age 7.5s，+132% launch）→ 08:14:30.483 成交（有效 1.5030e-8，+16.67%）→ 08:14:30 峰值 1.5061e-8（8s 见顶）→ 08:14:58.955 下跌止损A（sell_2_1）fire 9.497e-9（fire 口径 −26.28%）→ 08:14:59.714 成交 1.0038e-8（卖侧因延迟回弹 +5.70%）→ ROI **−33.21%**。
- **执行层**：block 140607079 0.262385 BNB 买 @0.50 gwei；block 140607080 idx=1 0x645f7be1… 0.400091 BNB 买 @0.154321 gwei（li18，推价 1.4543e-8）→ 我方 idx=2 @0.05 gwei（li40，1.5061e-8）；下一块 140607081 idx=1 **0x188eaf2c94…** 卖 0.401747 BNB（0.154321 gwei）。报价 15.005M→实得 13.307M（−11.32%）。
- **判定**：fire 价口径 −26.28% 占 79%，属 instant_spike 顶部早买左尾 + 12-21 退潮 regime（**必须支付/不改**）；执行层 −6.93pt 为系统性夹击（可改进）。无门/判据候选。

### 2.3 Universal `0xb8b177d9f281dfb9a99a42a3ede0787136267777`（mm_early_confirm）
- **时间线**：09:06:34 创建（首块 4 钱包 1.1415B）→ 09:06:47.895 P29 fire（1.2351e-8，age 13.9s，+123% launch）→ 09:06:47 同秒前块 140614049 连卖砸到 9.85e-9 → 09:06:48 1.357B 前置买单（idx1）→ 09:06:48.581 我方成交（idx2，有效 1.3891e-8，+12.47%）→ 09:06:48.960 早买前提 0.2s 确认；峰值 1.4068e-8 → 09:06:51.287 slamNoCoverExit 硬出口（砸 1.36B/跌 26.4%/承接 49%，fire 口径 −3.62%）→ 09:06:52.55 成交 0.177831 BNB（卖侧 +3.76%）→ ROI **−11.08%**，hold 3.39s。
- **执行层**：block 140614050 idx=1 0x0006187a… 1.357013 BNB 买 @0.154321 gwei（li7，推价 1.3473e-8）→ 我方 idx=2 @0.05 gwei（li17，1.4036e-8）；下一块 140614051 idx=1 **0x188eaf2c94…** 卖 1.35535 BNB。报价 15.692M→实得 14.398M（−8.25%）。
- **判定**：fire 价口径小亏（−3.62%）是单块 1.355B 砸盘黑天鹅 + 硬出口正确止损（**必须支付/正确拦截**）；执行层 −7.46pt 系统性（可改进）。无策略候选。

### 2.4 ViceCity `0x3c209418c55f457d2ad4543915b3653f8ba17777`（mm_early_organic_momentum）
- **时间线**：09:23:32 创建（首块 3 钱包 1.4128B）→ 09:23:42.252 / 09:23:45.841 两次 P26 regular_pit 信号（1.16e-8 / 1.25e-8）被 GL2 拦（7/6 臂：mm_pulse_leg、mm_big_block_buy（1.41B）、mm_first_block_pump_fade、mm_low_block_liquidity、mm_holder_recent4_weak、mm_reg_blk_net_buy_weak、mm_reg_act15s_overheated）→ 09:23:50.795 organic P24 放行 fire（1.8917e-8，age 18.8s，**+241% launch**，chg5 51.8%）→ 09:23:51.62 成交（有效 2.2286e-8，+17.81%）→ 09:23:52.852 spikeUpTrim 被 famous_hold 拦（pp +20.39%）→ 09:23:53 峰值 2.5909e-8 → 09:24:04.967 profitLockExit fire 1.3605e-8（fire 口径 −28.08%）→ 09:24:06.128 成交 0.13055 BNB（+6.93%）→ ROI **−34.72%**。
- **执行层**：block 140616320 idx=1 0x79c9554a… 0.283483 BNB 买 @0.67 gwei；block 140616321 idx=15 0x0006187a… 0.528059 BNB 买 @0.154321 gwei（li316，2.1710e-8）→ 我方 idx=16 @0.05 gwei（li326，2.2423e-8）；下一块 140616322 idx=1 **0x188eaf2c94…** 卖 0.54353 BNB。报价 10.287M→实得 8.974M（−12.77%）。卖侧 profitLockExit 以 profit_lock 高门豁免（mcapPeak 25.91≥15 ∧ age 32.97≤90）正常放行。
- **判定**：fire 口径 −28.08% 属 instant_spike 高位早买左尾 + 退潮 regime + spikeUpTrim 被 famous_hold 拦（**T269 已否证方向，不改**）；前两次低价信号被保护臂正确拦（不是漏买）；执行层 −6.64pt 系统性夹击。无策略候选。

### 2.5 LoopFloor `0xb3099bd37f37c1e413f93fe610ad50ee98d87777`（high_hold_retail）
- **时间线**：08:22:07 创建（首块 1 钱包 0.1B；链上 getTokenV8Safe **buyTax=1000/sellTax=1000 = 10%/10%**）→ 08:26:23.108 P27 fire（1.9829e-8，age 256s，+257% launch，steady_climb）→ 08:26:24.255 成交 8,841,297 tokens = 报价（0.00% 滑点；有效 2.2621e-8，较 fire +14.08% = 10% 买税 + 2.7% 冲击）→ 08:27:30 / 08:29:32 / 08:31:26 三次弱庄检测腿被 weak_zhuang 拦（弱庄标记=否→按设计持有；第 1 次另有 smart_hold）→ 08:31:36.494 stallStop 断流止损 fire 1.8953e-8（fire 口径 −4.42%）→ 08:31:37.376 成交 0.143524 BNB（有效 1.6233e-8，较卖 fire −14.35% = 10% 卖税 + 4.8% 延迟）→ ROI **−28.24%**，hold 313s。
- **执行层/税**：无同块前置买单（唯一报价=实得的一笔）；税贡献约 **−16.8pt（−0.0337 BNB）**，非税冲击+卖延迟 −7.0pt。回测按 tick 价不含税 → −4.56%。
- **判定**：fire 价路径 −4.42% 属正常波动（**不改**；stallStop/弱庄持有按设计）；税是标的固有但链上可事前识别（Portal getTokenV8Safe）。**本轮不建议高税过滤候选**：五窗 319 成交回合中 high-tax(buyTax≥5%) 仅 6 例（1.9%），含 2 大赢家（FLOOR fire +187%、SAFELIFE +78%；扣 19% 税后仍正），全剔使 overall ROI 33.71%→33.42%、recent 20.95%→19.15%；完整 `tokenRoundTripTaxPct` newFactorSpec 已写（见 case-analysis.json factorCapabilityAssessments[0].newFactorSpecForFuture）但列 backlog。另指出**回测成交模型不含税/自身冲击/夹击**的工程缺口（本次实盘 vs 回测差 −0.1309 BNB 的主要来源）。

## 3. 跨 Case 共性与必须支付成本判定

| 现象 | 是否系统性 | 是否必须支付成本 | 结论 |
|---|---|---|---|
| gas 竞价排序夹击（0.05 vs 0.154321 gwei；idx N−1→N；下一块 0x188eaf2c94 等额砸） | **是**（本实验 4/5，12-21 16 笔 live 6/16 + 15/16 fill>fire） | **否**（抬 gas 竞价/私有发送可避免；成本 0.00005~0.00014 BNB/笔 vs 损失 0.016~0.035 BNB/笔） | **正式执行层候选** |
| 只按 tick 价成交的回测模型（税/冲击/夹击盲区） | **是**（全 flap 实盘） | 不是策略候选 | backlog（回测建模缺口，见系统发现 SF-3） |
| 高税票（10%/10%）未识别 | 创建池 70% 高税，但成交池仅 1.9%；含 2 大赢家 | 税本身固有，但事前可识别 | newFactorSpec 登记 backlog，不产候选 |
| 5 笔 fire 价亏损（坏 regime + 类型左尾） | 同段 12 轮 2 胜 avg −15.4% | **是（不改）** | noChangeReasons / mustPayCosts |
| 卖侧拦截（weak_zhuang ×4、famous_hold ×2、spikeExempt 已否证） | 设计行为 | 是/已否证 | 不改 |
| 止损/硬出口（下跌止损A、slamNoCoverExit、stallStop、profitLockExit） | — | 是（正确截断） | 不改 |
| ViceCity 更低价 P26 被保护臂拦 | — | 正确拦截（保护臂设计） | 不改 |
| v176/SPT7 vs v177/SPT8 卖出腿漂移（2027 −8.5pt） | 对比口径问题 | — | 对拍注意版本 |
| 0.2 BNB 自身曲线冲击 + fire→quote 2.8~3.5% | 交易固有 | 部分必须支付（0.004 BNB 小单也 +23% 说明主因是市场移动而非自身冲击） | 不改 |

## 4. 因子体系能力评估与候选

### 4.1 执行层候选（唯一正式候选，非策略门）
**CASE-20261221-exec-gas-bid**：`BaseTrader._resolveGasPrice` 增加可选 live 竞价抬升（默认 0 保持现行）：`gasPrice = min(max(chainGasPrice × 4, 0.2 gwei), maxGasPrice=10 gwei)`，买卖共用。
- **机制**：我方 0.05 gwei 恒排 0.154321 gwei 前置买单之后（同块 idx=N−1→N），买入成交价 +12~29%；下一块同一钱包 0x188eaf2c94 砸回。12-21 16 笔 live 15/16 成交价高于 fire，6/16 完全复现该指纹。
- **成本/收益**：gasUsed 248k–698k → 抬价额外 gas 0.00005~0.00014 BNB/笔（<0.1% 仓位）；4 例快买按报价成交可挽回 0.035/0.017/0.016/0.019 BNB（合计 0.0871 BNB，ROI +8.0~17.5pt）。
- **不能回测 A/B**：BacktestEngine 无块内排序/gas 竞价模型；须转 LAT/Boss 批准后 live 小样本验证（10~20 笔对比 gotVsQuote/execVsFire/ROI/gas/夹击率）。
- **配套注意**：`slippageTolerance 20%→10%` 会 revert 8/16（含唯一赢家中国量化交易员 +40.86%），列 needs_evidence，不建议同时改。

### 4.2 因子能力评估（完整字段见 case-analysis.json）
- **high_tax_token（LoopFloor）**：现有覆盖 `no`（FA 465 键无 tax/fee；collector taxToken=地址 7777 后缀布尔不可区分 1% 与 10%）；需要 `new_factor_code` 才能表达：`tokenRoundTripTaxPct = 100×(1−(1−buyTax/10000)×(1−sellTax/10000))`，数据源 Portal getTokenV8Safe（token_create 时采集+落 wss_events payload+FA meta；历史需回填）；完整 newFactorSpec 已登记；本轮**不建议创建**（成交池仅 1.9% 高税且含 2 大赢家；回测无税模型会误判）。
- **early_vertical_spike_entry（2027/萤火虫/Universal/ViceCity）**：现有覆盖 `yes`（currentVsLaunchPct/chg5Pct/chg30Pct/maxBlockRisePct/tokenAgeSec/marketCap 等均在 FA）；组合阈值扫描均伴 bigWinnerDrop≥1/2 或跨窗反向/薄样本（详见各 Case 文件）；`decision:'reuse_existing'`，**不产门候选**。

### 4.3 newFactorRequests
`[]`（本轮无 `new_factor_code` 正式候选；high_tax 完整规格保存在 case-analysis.json `factorCapabilityAssessments[0].newFactorSpecForFuture`，供未来或回测税模型落地后取用）。

## 5. 与 Lead 初步事实的核对/纠正
- Lead 事实 1（回测复现、−14.35% vs −27.44%）✅ 复核一致；补充：**v177 回测 2027 卖腿/时机与实盘 v176 不同**（回测 profitLockExitHigh 09:22:28 @9.171e-9 → −9.22%；实盘 mmShapeBreak 09:22:26.889 fire 1.0030e-8 → fire 口径 −0.75%），差 −8.5pt 属版本漂移不是执行摩擦；其余 4 票价与实盘 fire 口径一致。
- Lead 事实 2（成交价差/成本锚）✅ 复核一致：买 +12.47%/14.08%/16.67%/17.81%/29.21%；卖 vs 卖 fire −8.78%/−14.35%/+3.76%/+5.70%/+6.93%；fire 口径合计 −0.1263 BNB vs 实际 −0.2744 BNB（差 −0.1481）。
- Lead 事实 3（执行层 quote 差异、LatencyTrace）✅ 复核一致并补充：**根因是 gas 竞价排序三明治**（我方 0.05 gwei vs 前置 0.154321 gwei；同块 idx=N−1→N；下一块同一钱包 0x188eaf2c94 等额砸 6/6），并非单纯「0.2 BNB 冲击」；**LoopFloor 无夹击，+14.08% 主要是 10% 买入税**（getTokenV8Safe buyTaxRate=1000）而非冲击/滑点。
- Lead 事实 4（卖侧 gates）✅ 复核一致：11 SELL 中 5 executed/6 blocked；weak_zhuang ×4 按设计；famous_hold ×2 中 2027 仅 0.44s、ViceCity spikeUpTrim 属 T269 已否证（台账 line 7383），不重提。
- Lead 事实 5（线索）✅ 复核一致并补充：ViceCity 两次 P26 更低价信号被 6~7 个保护臂拦属正确保护（首块 1.41B 买），不是漏买；LoopFloor 后续 08:45 峰值 2.7448e-8 相对实际买价仅 +21%、扣税后有限。

## 6. 产物与后续
- 单 Case findings：`findings/case-<token>.json` ×5
- 任务级汇总：`findings/case-analysis.json`、`findings/case-analysis.md`（本文件）
- 消息：`team/messages` → loop-lead `proposal_ready`（候选 CASE-20261221-exec-gas-bid）
- 建议 Lead：(1) 建提案/转 LAT/Boss 走执行层 live 验证；(2) 把执行拖累、tax 建模缺口、mustPayCost 项写入 improvement-points；(3) 如需 strategy-loop 下一轮提案，收益最高的是执行层 gas 竞价而非买/卖门改动。
