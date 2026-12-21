# high_hold_retail 误伤 / 放宽 / 拆门审计（Track A2，loop-20261221-0018Z）

- 生成时间：2026-12-21T00:41:34Z
- pointType：`high_hold_retail`（基线 PT286 / FP144 / SPT6 / v175；五窗 anchor 2026-12-21T00:00Z）
- 审计输入：`analysis.json`、`findings/gate-injury-high_hold_retail.json`、`audit/audit-0018-w0..w4.jsonl.gz`（5 窗 5666 BUY 信号，其中 HHR 2389）、`point-type-router.js`、`factor-pre-buy-check.js`、交易台账/backlog/playbook

## 1. 结论摘要

high_hold_retail（PT286/FP144/v175 五窗基线：2389 信号 / 2307 被拦 / 82 成交，成交 56.10% 胜率 ROI 24.81%，recent w0/w1 6.10% 弱）逐 14 条已激活臂 + BP stuffing_gate + 13 条触发子句审计：多数臂 keep（仅 1-6 sole 或收益为负/已被否证），整臂命中的正收益多为 multi 共拦假象（如 thin_turnover hit +1.885B 但 sole ex-top2 −0.180B；long_gap sole=0）。两条臂存在自然空档型单阈值放宽候选：①peak_dry athVsLaunchPct 100→300（空档 259.29–334.8；释放 51 sole/42 票 hyp +0.8317B 胜率 52.94% ex-top2 token +0.1419B，recent +0.394B 但 w1 −0.095 且 SOMA 单票贡献）；②thin_roundtrip 两个互斥备选——crossWalletExactSellCount 2→7（空档 5–9；11 信号 hyp +0.3192B 胜率 72.73% ex-top2 +0.0924B recent +0.0743B）或 exactRoundTripSellSharePct 60→80（空档 78.95–81.25；6 信号 hyp +0.1903B 胜率 83.33%）。已否证方向（peak_dry ppl 8→5 /(4,8]、ma60 (-20,-15]、holder_shrink、60s_band 上沿、gap90 90→180）均未重复提案；触发判据 13 子句因零信号宇宙缺失且「触发是触发」全部 keep。正式候选 3 个（A2-HHR-1/2/3）全部需 skeptic pre_ab + 全局五窗 A/B。

## 2. 全池与基线口径

| 项 | n | 胜率 | 均值 ret300 | hyp300 | max600≥100 | 说明 |
|---|---:|---:|---:|---:|---:|---|
| HHR 全部信号（5 窗） | 2389 | — | — | — | — | 触发但被拦 2307 / 实际成交 82 |
| HHR 已成交（实际交易） | 82 | 56.10% | — | — | — | 实际 ROI 24.81% / +4.0685B / 成本 16.4B；recent w0/w1 ROI 6.10% |
| HHR 已成交（静态 oc.ret300 同口径） | 82 | 48.78% | +19.49% | +3.1961B | 12 | 静态信号级代理 |
| HHR 被拦（静态） | 2307 | 38.84% | -1.71% | -7.9082B | 204 | 被拦全集 |

- hyp300 口径：`Σ 0.2 × oc.ret300 / 100`（0.2 BNB/信号；静态信号级反事实，非引擎卖腿真实 ROI）。
- 逐窗（HHR 信号 / 被拦 / 成交）：w0: 319/304/15；w1: 438/427/11；w2: 491/476/15；w3: 657/636/21；w4: 484/464/20
- HHR 成交逐窗：w0 n=15 ROI 1.18% +0.0353B；w1 n=11 ROI 12.81% +0.2818B；w2 n=15 ROI 23.15% +0.6945B；w3 n=21 ROI 26.80% +1.1258B；w4 n=20 ROI 48.28% +1.9311B
- baseline bigWinnerTokens=50；baseline top5HHR tokens=3（均与候选放行集合交集 0）。

## 3. 逐门臂 verdict 表（14 条已激活臂 + BP stuffing_gate）

| 门臂 | hit | sole | primary | multi | hit 均值/胜率/hyp | sole 均值/胜率/hyp | sole ex-top2 tok | 逐窗 sole | verdict |
|---|---:|---:|---:|---:|---|---|---:|---|---|
| `high_hold_peak_dry` | 580 | 56 | 580 | 524 | -0.67% / 45.34% / -0.775B | 5.53% / 48.21% / 0.619B | -0.071B | w0:8 w1:9 w2:10 w3:15 w4:14 | **loosen_threshold** |
| `high_hold_long_gap` | 165 | 0 | 135 | 165 | 5.95% / 49.70% / 1.963B | —% / —% / 0.000B | —B | — | **keep** |
| `high_hold_60s_band` | 1482 | 73 | 1153 | 1409 | -4.30% / 34.75% / -12.738B | -1.49% / 41.10% / -0.217B | -0.851B | w0:9 w1:20 w2:15 w3:17 w4:12 | **keep** |
| `high_hold_mean180_premium` | 519 | 23 | 87 | 496 | -1.86% / 37.19% / -1.931B | -0.77% / 30.43% / -0.035B | -0.438B | w0:4 w1:3 w2:4 w3:6 w4:6 | **keep** |
| `high_hold_thin_roundtrip` | 125 | 15 | 55 | 110 | 2.09% / 45.60% / 0.522B | 5.75% / 60.00% / 0.172B | -0.054B | w0:2 w1:5 w2:4 w3:2 w4:2 | **loosen_threshold** |
| `high_hold_thin_turnover` | 178 | 14 | 54 | 164 | 5.29% / 53.93% / 1.885B | 7.56% / 50.00% / 0.212B | -0.180B | w0:2 w1:4 w2:2 w3:3 w4:3 | **keep** |
| `high_hold_ma60_deep_fall` | 482 | 1 | 38 | 481 | -5.47% / 30.29% / -5.270B | -38.69% / 0.00% / -0.077B | -0.077B | w3:1 | **keep** |
| `high_hold_near_peak_high_cap` | 272 | 6 | 16 | 266 | -3.46% / 37.50% / -1.883B | -18.86% / 16.67% / -0.226B | -0.248B | w0:1 w1:1 w2:1 w3:2 w4:1 | **keep** |
| `high_hold_holder_shrink` | 719 | 18 | 76 | 701 | -5.76% / 33.80% / -8.283B | -10.84% / 44.44% / -0.390B | -0.444B | w0:2 w2:9 w3:5 w4:2 | **keep** |
| `high_hold_gap90` | 471 | 20 | 48 | 451 | 3.03% / 44.37% / 2.853B | 4.76% / 65.00% / 0.190B | -0.165B | w0:5 w2:3 w3:7 w4:5 | **keep** |
| `high_hold_launch_mcap_dump` | 5 | 0 | 2 | 5 | -8.67% / 20.00% / -0.087B | —% / —% / 0.000B | —B | — | **keep** |
| `high_hold_sell_tick_heavy` | 861 | 17 | 36 | 844 | -4.33% / 34.84% / -7.460B | -7.42% / 35.29% / -0.252B | -0.302B | w0:2 w2:5 w3:4 w4:6 | **keep** |
| `high_hold_act90_heavy` | 586 | 6 | 12 | 580 | -5.31% / 30.55% / -6.224B | 43.32% / 33.33% / 0.520B | -0.296B | w1:2 w2:1 w3:2 w4:1 | **keep** |
| `high_hold_anchor_whale_buy` | 754 | 12 | 13 | 742 | -1.41% / 37.53% / -2.125B | -7.06% / 50.00% / -0.169B | -0.321B | w0:1 w1:3 w2:1 w3:3 w4:4 | **keep** |
| `stuffing_gate` | 154 | 2 | 2 | 152 | -0.03% / 36.36% / -0.009B | 71.75% / 100.00% / 0.287B | 0.287B | w3:2 | **keep** |

### 3.1 逐臂理由（摘录；完整见 JSON gateInjuryReview[].reason）

- **`high_hold_peak_dry`** — `loosen_threshold`：hit 580/sole 56/multi 524：全臂命中均值 −0.67%/胜率 45.34%（整臂有保护性），但 sole 均值 +5.53%/hyp +0.619B/ex-top2 sig +0.133B。逐因子拆分发现：(a) athVsLaunchPct 阈值 100（仅 2×）把 100–300% 的 HHR 核心站住票也拦了；300 落在 sole 自然空档 259.29–334.8，放行 51 信号/42 票 hyp +0.8317B、胜率 52.94%、ex-top2 token +0.1419B、4/5 窗正、recent +0.394B → 给 A2-HHR-1 放宽阈值候选；(b) postPeakLiqPct 放宽方向（8→6/5/4/2）与已在五窗 A/B 被否的 G-P-20261220-4（8→5）及 GD-P-1（(4,8] 豁免）重复/包含，新五窗 w1 为负且 ppl≤2 的 ex-top2 token 仅 +0.008B、w0 由 SOMA 两信号驱动 → 不再提案；(c) relTrades60s 放宽 ex-top2 token 为负 → keep。
- **`high_hold_long_gap`** — `keep`：hit 165/sole 0/primary 135/multi 165：全部被拦信号均同时被其他臂拦（sole=0），单独拆门/放宽/豁免本臂释放 0 个信号（所有阈值变体 released n=0）；hit 均值虽 +5.95% 但 recent(w0/w1) hyp −0.350B/均值 −3.8%/胜率 36.96%，且为多臂共拦假象（如与 60s_band 共拦）。只有等其它共拦臂改变后才可能有独立效应；本轮 keep。
- **`high_hold_60s_band`** — `keep`：hit 1482/sole 73/multi 1409：整臂命中均值 −4.30%/胜率 34.75%/hyp −12.74B，防御性强；sole 均值 −1.49%/胜率 41.1%/hyp −0.217B/ex-top2 token −0.851B；拆整臂 73 信号 hyp −0.217B。下沿放宽（chg60<0 允许到 −2/−5/−10）best（−2）仅 9 信号 hyp +0.025B 且 ex-top2 −0.114B；上沿放宽 15→20/25/30 全部负 hyp、ex-top2 −0.17~−0.26B；分支豁免（只拦上沿/只拦下沿）均负。T317 续八三窗 A/B 正向，GD-IP-5 上沿已否决，OBS-6/7 已观察不立项 → keep。
- **`high_hold_mean180_premium`** — `keep`：hit 519/sole 23/multi 496：hit 均值 −1.86%/胜率 37.19%；sole 均值 −0.77%/胜率 30.43%/hyp −0.035B/ex-top2 token −0.438B；阈值放宽 12→15/18/20/25 各档 hyp 虽转正（t>18 15 信号 +0.175B）但胜率仅 33.3%、ex-top2 token −0.227B（受 MARIN/GALAXY 等个别票驱动）→ 不稳健，keep。
- **`high_hold_thin_roundtrip`** — `loosen_threshold`：hit 125/sole 15/multi 110：hit 均值 +2.09%/胜率 45.6%/hyp +0.522B；sole 均值 +5.75%/胜率 60%/hyp +0.172B 但 ex-top2 token −0.055B。逐阈值发现两个自然空档：(a) crossWalletExactSellCount 空档 5–9（阈值 2→7 释放 11 信号/9 票 hyp +0.319B、胜率 72.73%、ex-top2 token +0.092B、recent +0.074B、2 只大赢家）→ 候选 A2-HHR-2；(b) exactRoundTripSellSharePct 空档 78.95–81.25（阈值 60→80 释放 6 信号/6 票 hyp +0.190B、胜率 83.33%、无 min600≤−30）→ 候选 A2-HHR-3；二者同臂互斥备选，只应择一 A/B；ratio≤0.15 仅 8 信号且无自然空档 → backlog。
- **`high_hold_thin_turnover`** — `keep`：hit 178/sole 14/multi 164：hit 均值 +5.29%/胜率 53.93%/hyp +1.885B/recent +1.178B 看似高误伤，但 164/178 是多臂共拦，本臂独立 sole 仅 14 信号且 ex-top2 token −0.180B（有羊运动 w0 两信号 +0.274B、币安电影 w1 两信号 +0.118B 两票贡献全部正 hyp；剔除后为负；w2/w3/w4 sole 全负）。阈值放宽（marketCap 12→15/20、turnover<0.02/0.01）均 ex-top2 负或样本极小；G-P-5/GD-P-5（12→20）旧窗 static ex-top2 −3.53% 观察 → keep；hit 正收益属共拦假象（不是独立瓶颈），若未来其它共拦臂放松再复核。
- **`high_hold_ma60_deep_fall`** — `keep`：hit 482/sole 1/multi 481：hit 均值 −5.47%/胜率 30.29%/hyp −5.27B；sole 仅 1 信号（w3 −38.69%）→ 任何单臂放宽最多释放 1 个负收益信号；GD-P-20261220-2/GD-IP-2（豁免 (-20,-15]）已五窗 A/B reject → keep。
- **`high_hold_near_peak_high_cap`** — `keep`：hit 272/sole 6/multi 266：hit 均值 −3.46%/胜率 37.5%/hyp −1.883B；sole 6 信号均值 −18.86%/胜率 16.67%/hyp −0.226B；放宽 mc≥22/24、peakOff≤10/5 全部负 → keep。
- **`high_hold_holder_shrink`** — `keep`：hit 719/sole 18/multi 701：hit 均值 −5.76%/胜率 33.8%/hyp −8.283B；sole 18 均值 −10.84%/胜率 44.44%/hyp −0.390B/ex-top2 −0.444B；delta/growth 两条 OR 分支分别放宽（仅拦 growth / 仅拦 delta / 提高阈值）全部负 → keep；GD-IP-3 已补证维持现行门臂（不豁免/不移除）。
- **`high_hold_gap90`** — `keep`：hit 471/sole 20/multi 451：hit 均值 +3.03%/中位 −2.11%/胜率 44.37%/hyp +2.853B，但 sole 20 的 hyp +0.190B 由 w4 两票（哭哭羊、榨季，合计 hyp +0.356B）驱动，ex-top2 token −0.165B、recent(w0/w1) hyp −0.011B；阈值放宽 gap>120/150/180/240 全部负 hyp（90→180 本轮新五窗 −0.160B，反转上轮旧窗静态 +0.363B），famous<0.5 仅 1 信号 → keep；G-P-20261220-3 旧静态正不再成立（新五窗否定），GD-P-3 亦负。
- **`high_hold_launch_mcap_dump`** — `keep`：hit 5/sole 0/multi 5（全在 w2）：均值 −8.67%/胜率 20%/hyp −0.087B；sole=0 单臂改动零释放；keep。
- **`high_hold_sell_tick_heavy`** — `keep`：hit 861/sole 17/multi 844：hit 均值 −4.33%/胜率 34.84%/hyp −7.46B；sole 17 均值 −7.42%/胜率 35.29%/hyp −0.252B；阈值放宽 ≤55/≤53/≤50 全部负 hyp（−0.078~−0.252B）、ex-top2 全负 → keep；T432/P1 五窗 A/B +1.27pt 5/5 窗 land 的强保护臂。
- **`high_hold_act90_heavy`** — `keep`：hit 586/sole 6/multi 580：hit 均值 −5.31%/胜率 30.55%/hyp −6.224B；sole 6 的 hyp +0.520B 由单一信号「我们」（w3 ret300 404.6, max600 404.6）驱动，ex-top1 −0.290B、ex-top2 token −0.296B、recent(w0/w1) −0.100B；阈值放宽 act90≥8 释放 4 信号 hyp −0.266B、≥9 虽 +0.544B 但 ex-top1 −0.272B 且 recent −0.100B → keep（T432/P2 落定臂，已披露 QI 毕业票风险）。
- **`high_hold_anchor_whale_buy`** — `keep`：hit 754/sole 12/multi 742：hit 均值 −1.41%/中位 −10.78%/胜率 37.53%/hyp −2.125B；sole 12 均值 −7.06%/胜率 50%/hyp −0.169B/ex-top2 −0.321B；阈值放宽 anchor≥0.4/0.5/0.7 全部负 hyp（−0.074~−0.169B）与负 ex-top2 → keep（PT285 新落定臂，非误伤）。
- **`stuffing_gate`** — `keep`：BP 隐式代码门（policy.buyPoint=stuffingOnly；非 factorCheckArmActivate）：hit 154/sole 2/multi 152（w3 两信号：薅羊毛 90.5/max600 112.7、老吴 53.0/max600 314.7，簇均 10 钱包）。sole 2 为正但 n=2 且仅 w3，属 BP 反作弊代码门（同块等额≥8 钱包塞单），超出本子流程可改范围（仅统计不越权改）；提高钱包线 10/12 会释放这 2 个信号但无 recent 证据 → keep（如需审计另走 BP 专题/用户裁定）。

## 4. 正式候选（3 条，2 条臂；A2-HHR-2/3 同臂互斥）

### A2-HHR-1 · `high_hold_peak_dry` · direction=`relax` · high_hold_peak_dry 放宽 athVsLaunchPct 阈值 100→300（仅拦 ATH≥300% 的冲高枯竭票；自然空档 259.3–334.8）

- 当前阈值：`postPeakLiqPct<=8 AND athVsLaunchPct>=100 AND relTrades60s<=25`
- 拟改：athVsLaunchPct 100→300（HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT：100→300；单阈值修改，其余两条件不动；任何 (259.29, 334.8) 内阈值等价；零新 FA 键、不改主包/触发腿）
- 机制：high_hold_retail 的定位=拉升后长时间站住市值底线、非快拉接盘的散户票。high_hold_peak_dry 的机制是「冲高后流动性缩水」（postPeakLiqPct≤8%）+ 近 60s 交易稀疏（relTrades60s≤25）。但第三子句 athVsLaunchPct≥100% 仅要求历史最高较发行价 ≥2 倍——这恰是该类型本该交易的「已拉升」状态；把 2–3 倍、流动性偏薄但仍在高位站住的票一律拒掉，误杀核心目标形态。真正「冲高后枯竭」需要显著冲高：ath≥300%（历史最高较发行价 +300%=4×）才配「冲高」；100–300% 的站住票是承接/整理。放宽到 300 后仍拦截 ath≥300% ∧ 流动性≤8% ∧ 60s≤25 笔的极端枯竭高位票。
- 因子含义：athVsLaunchPct：历史最高价相对发行价地板（floorLaunchPriceBnb）的涨幅百分比（FA 键；100=2×发行价，300=4×发行价；买点 fire 帧可得，as-of 严格≤fire；无前视、零新键）。postPeakLiqPct：峰后各秒成交额中位/峰值秒成交额×100（≤8=峰后流动性缩水到峰值 <8%）。relTrades60s：买点前 60s 可靠成交笔数（≤25=近期交易稀疏）。
- 改法含义：只改 factor-pre-buy-check.js 的阈值常量 HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT 100→300（手写 condition 文本/单测镜像同步）；不改 policy 激活清单、不改主包触发腿、不改其他两条件。净效果：放行 51 个 sole 被拦信号（42 票）中 ath 100–300% 的票；仍拦 5 个 sole 信号（ath≥334.8%：ZODIPAD 334.8 / united 442.7 / BNBHolder 652.2 / Devbuy 833.9 / JELLY 855.3）；524 个 multi 信号仍被其他臂拦截。
- soleBlockedSignals=56 / soleReleasedSignals=51 / multiBlockedSignals=524
- 放行带反事实（静态）：n=51（42 票），均值 ret300 8.15%、中位 2.84%、胜率 52.94%、hyp300 0.8317B、meanRet600 9.77%、big max600≥100=4、meanMin600 -16.49%
- ex-top1 sig hyp 0.5789B；ex-top2 sig hyp 0.3460B；ex-top2 token hyp 0.1419B（剔除 [["0xbea372d5baa3b5b35813e0a8a3dab7db51267777", 0.486], ["0x4c2537aa91b684a51f6c75c12b609d9661b27777", 0.204]]）
- 逐窗（放行带）：w0 n=8 hyp +0.4892B 均值 +30.58% 胜率 75.0%；w1 n=9 hyp -0.0952B 均值 -5.29% 胜率 33.3%；w2 n=9 hyp +0.1314B 均值 +7.30% 胜率 55.6%；w3 n=13 hyp +0.2413B 均值 +9.28% 胜率 53.9%；w4 n=12 hyp +0.0650B 均值 +2.71% 胜率 50.0%；recent(w0/w1): {"n": 17, "hyp300Bnb": 0.394, "meanRet300Pct": 11.59, "winRate300Pct": 52.94}
- 全池反事实：基线 exec 静态 n=82 均值 19.49% 胜率 48.78% hyp 3.1961B；合并后静态 n=133 均值 15.14% 胜率 50.38% hyp 4.0279B
- top5/bigWinner 误伤：top5Drop=0 / bigWinnerDrop=0；放行带命中 baseline bigWinnerTokens=0、baseline top5=0、HHR exec top5=0、与已成交 HHR 同 token 重叠=0、放行带 max600≥100 信号=4
- 坏票反证：ret300<0 24 / ≤−20% 6 / min600≤−30 10；最差样例：[{"sym": "JACKY", "a": "0x7a7c2422aa55e556b6c1ed733185c7ffd77effff", "w": "w0", "ret300": -47.3, "max600": 5.0, "min600": -52.5}, {"sym": "熊猫烧香", "a": "0xf11153c118699fd0b4a59bdf7e08dfa268bc7777", "w": "w3", "ret300": -45.1, "max600": 0, "min600": -50.7}, {"sym": "GOT", "a": "0x8282288328ba97d7118d19bfc60809397f1f7777", "w": "w4", "ret300": -40.4, "max600": 27.4, "min600": -44.7}, {"sym": "孤独的狼", "a": "0x70e1ce982a12c9d3e34810dd8a7d04de26fc7777", "w": "w4", "ret300": -31.2, "max600": 2.5, "min600": -31.4}, {"sym": "祈祷", "a": "0x73ef7017e114ed96edea0ec2acf07e46d0ab7777", "w": "w3", "ret300": -30.6, "max600": 1.8, "min600": -49.0}, {"sym": "鸡蛋", "a": "0x268e4488b6c82f18cfaad998e6e7d0a80e2c7777", "w": "w1", "ret300": -20.1, "max600": 55.5, "min600": -30.2}, {"sym": "叠甲狗", "a": "0x0a3f50caba9ed0f705e49d00708bf4e998b87777", "w": "w1", "ret300": -16.5, "max600": 0, "min600": -17.3}, {"sym": "叠甲狗", "a": "0x0a3f50caba9ed0f705e49d00708bf4e998b87777", "w": "w1", "ret300": -16.3, "max600": 0.2, "min600": -16.7}]
- 阈值空档/邻阈：sole 样本 athVsLaunchPct 排序在 259.29（量子基金 w2 +27.0）与 334.8（ZODIPAD w3 −1.0）之间无样本；任何阈值 ∈(259.29,334.8) 释放集合完全一致（51 信号/42 票）；300 距两端余量 40.7 / 34.8；全 hit 分布 min 100.36 / p10 113.33 / median 184.56 / p90 560.97；邻阈 200 释放 44（exTop2Tok −0.061，不稳健）、150 释放 34（exTop2Tok −0.244，负）→ 300（及 ≥400 邻阈）ex-top2 token 转正，300/400 均放行只差是否包含 334.8 边界样本，300 保留该负样本更稳
- 风险 flags：['recent_w1_negative', 'recent_w0_driven_by_single_token_SOMA', 'static_mean_dilution (19.49→15.14)', 'existing_3_condition_AND_arm (only one threshold changed)', 'no_permutation_test', 'thin_ex_top2_margin (+0.14B)', 'engine_A_B_required']
- 静态证据注记：静态方向正（sole 放行 51 信号 hyp +0.8317B / 胜率 52.94% / ex-top2 token +0.1419B / 4/5 窗正，recent w0+w1 +0.394B；但 w1 −0.095 且 w0 主要由 SOMA 两信号 +0.486 贡献）；combined static mean ret300 由 19.49% 稀释至 15.14%（放行带自身均值 8.15% < 基线静态），胜率 48.78→50.38%；须引擎五窗 A/B 定生死。

### A2-HHR-2 · `high_hold_thin_roundtrip` · direction=`relax` · high_hold_thin_roundtrip 放宽 crossWalletExactSellCount 阈值 2→7（自然空档 5–9；仅拦 ≥7 笔跨地址同额配对）

- 当前阈值：`exactRoundTripSellSharePct>=60 AND crossWalletExactSellCount>=2 AND actAvgTradeBnb/marketAvgTradeBnb10m<=0.3`
- 拟改：crossWalletExactSellCount >= 2 → >= 7（整数空档 (5,9) 内取中值 7；任何 6/7/8/9 释放集合等价；单阈值修改，其余两条件不动；零新 FA 键、不改主包/触发腿）
- 机制：high_hold_thin_roundtrip 是反作弊臂：原数卖回占比≥60% ∧ 跨地址同额配对卖单≥2 笔 ∧ 笔均成交额≤全市场 10 分钟笔均的 30%，识别「原数买回原数卖回的对倒刷量微单撑线」。但跨地址同额配对仅 2–5 笔时，整数/整额买卖（0.1/0.5/1 BNB 等）可偶然出现同额，不构成持续对倒证据；≥7 笔跨地址同额配对才更像系统性对倒。保留 share≥60% 与微单比值≤0.3 两个条件，只把证据门从 2 提高到自然空档 7，仍拦 4 个 sole 强对倒样本（大豪 9 笔/未央央 23/羊气 98/分红 149 笔）。
- 因子含义：crossWalletExactSellCount：卖单中与另一钱包历史买单金额「原数相等」的跨地址配对笔数（门层快照全史 ticks 纯函数；买点 fire 帧可得；越多=对倒越密集）。exactRoundTripSellSharePct：原数卖回占全部卖单比例%。actAvgTradeBnb / marketAvgTradeBnb10m：本票笔均 / 全市场 10 分钟笔均（微单度）。
- 改法含义：只改 factor-pre-buy-check.js 的 armHighHoldThinRoundtrip 阈值常量 HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS 2→7（文本/单测镜像同步）；不改 policy/主包/触发腿/另两条件。放行 11 个 sole 信号（9 票）：富贵羊、羊羴羴、Cheegyu、羊皇帝×2、羊毛×2、屎壳郎自拉、PUNCH、ISO13133、4；仍拦 4 个 sole（大豪/未央央/羊气/分红屎壳郎）。
- soleBlockedSignals=15 / soleReleasedSignals=11 / multiBlockedSignals=110
- 放行带反事实（静态）：n=11（9 票），均值 ret300 14.51%、中位 21.77%、胜率 72.73%、hyp300 0.3192B、meanRet600 48.35%、big max600≥100=2、meanMin600 -14.75%
- ex-top1 sig hyp 0.2322B；ex-top2 sig hyp 0.1581B；ex-top2 token hyp 0.0924B（剔除 [["0x2d452ea3c0036046abc7ebbd62ba9536879c7777", 0.14], ["0xfeefea93c5d9a3d74ee01c769d8b7116e6f47777", 0.087]]）
- 逐窗（放行带）：w0 n=2 hyp +0.0700B 均值 +17.51% 胜率 100.0%；w1 n=3 hyp +0.0043B 均值 +0.72% 胜率 33.3%；w2 n=2 hyp +0.1398B 均值 +34.96% 胜率 100.0%；w3 n=2 hyp +0.0084B 均值 +2.11% 胜率 50.0%；w4 n=2 hyp +0.0966B 均值 +24.16% 胜率 100.0%；recent(w0/w1): {"n": 5, "hyp300Bnb": 0.0743, "meanRet300Pct": 7.43, "winRate300Pct": 60.0}
- 全池反事实：基线 exec 静态 n=82 均值 19.49% 胜率 48.78% hyp 3.1961B；合并后静态 n=93 均值 18.90% 胜率 51.61% hyp 3.5154B
- top5/bigWinner 误伤：top5Drop=0 / bigWinnerDrop=0；放行带命中 baseline bigWinnerTokens=0、baseline top5=0、HHR exec top5=0、与已成交 HHR 同 token 重叠=3、放行带 max600≥100 信号=2
- 坏票反证：ret300<0 3 / ≤−20% 1 / min600≤−30 1；最差样例：[{"sym": "PUNCH", "a": "0xe3374e743b41d8ebab5f35fb798cf3f4dea27777", "w": "w3", "ret300": -39.3, "max600": 0, "min600": -44.4}, {"sym": "羊皇帝", "a": "0x16dcf0453c8f79554c5ee7676885cd9c55657777", "w": "w1", "ret300": -6.7, "max600": 0.1, "min600": -20.8}, {"sym": "羊皇帝", "a": "0x16dcf0453c8f79554c5ee7676885cd9c55657777", "w": "w1", "ret300": -6.5, "max600": 0.4, "min600": -17.9}]
- 阈值空档/邻阈：sole 样本 crossWalletExactSellCount 排序=[2,2,2,3,3,3,3,3,4,4,5, 9,23,98,149]；5→9 之间有完整空档，任何阈值 6/7/8/9 释放集合相同（11 信号/9 票）；7 距两端余量 2；全 hit 分布 min 2 / p10 2 / median 6 / p90 297；取 4 会切断 4 笔样本且释放 8 信号 exTop2Tok +0.075（与 7 同向但边界贴样本 4），取 7 落在空档更稳
- 风险 flags：['anti_cheat_bypass_risk', 'thin_sample_11_signals_9_tokens', 'recent_w1_near_zero (+0.0043B)', 'overlap_3_of_9_released_tokens_already_traded_by_another_HHR_signal (富贵羊/4/羊羴羴)', 'two_big_winners_drive_tail (ISO13133/4)', 'top_loser_PUNCH_-39.3pct', 'no_permutation_test', 'engine_A_B_required']
- 静态证据注记：放行 11 信号/9 票 hyp +0.3192B / 均值 +14.51% / 胜率 72.73% / ex-top2 token +0.0924B / recent 5 信号 +0.0743B / 2 只 max600≥100（ISO13133 351%、4 130.7%）；combined static mean 19.49→18.90、胜率 48.78→51.61；但 w1 仅 3 信号且 hyp 仅 +0.0043、样本薄、含 PUNCH −39.3%。

### A2-HHR-3 · `high_hold_thin_roundtrip` · direction=`relax` · high_hold_thin_roundtrip 放宽 exactRoundTripSellSharePct 阈值 60→80（自然空档 78.95–81.25；仅拦 ≥80% 近全原数卖回）

- 当前阈值：`exactRoundTripSellSharePct>=60 AND crossWalletExactSellCount>=2 AND actAvgTradeBnb/marketAvgTradeBnb10m<=0.3`
- 拟改：exactRoundTripSellSharePct >= 60 → >= 80（自然空档 (78.95,81.25) 内；任何阈值 ∈[79,81] 释放集合一致；单阈值修改，其余两条件不动；零新 FA 键、不改主包/触发腿）
- 机制：同一反作弊臂（原数往返微单撑线）。机制上「几乎每笔卖出都能找到原数买单」（原数卖回占比接近 100%）才是「原数买回原数卖回」的强对倒形状；60–80% 的占比可包含正常获利了结时恰好原数卖回（例如买了整数 0.1/0.5 BNB 后再同额卖），证据较弱。把 share 门槛提高到自然空档 80%：只拦≥80% 近全原数卖回的强形状；仍要求 cross≥2 与微单比值≤0.3。
- 因子含义：exactRoundTripSellSharePct：卖单中「数量/金额与某历史买单原数相等」的占比%；越高越像对倒。crossWalletExactSellCount：跨地址同额配对卖单笔数（≥2）。actAvgTradeBnb/marketAvgTradeBnb10m：微单度（≤0.3）。
- 改法含义：只改 factor-pre-buy-check.js 中 armHighHoldThinRoundtrip 的阈值常量 HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT 60→80（文本/单测同步）；不改 policy/主包/触发腿/另两条件。放行 6 个 sole 信号（6 票）：屎壳郎自拉、ISO13133、4、Cheegyu、羊羴羴、大豪；仍拦 9 个 sole（share≥81.25）。
- soleBlockedSignals=15 / soleReleasedSignals=6 / multiBlockedSignals=110
- 放行带反事实（静态）：n=6（6 票），均值 ret300 15.85%、中位 18.56%、胜率 83.33%、hyp300 0.1903B、meanRet600 80.71%、big max600≥100=2、meanMin600 -12.07%
- ex-top1 sig hyp 0.1032B；ex-top2 sig hyp 0.0501B；ex-top2 token hyp 0.0501B（剔除 [["0xfeefea93c5d9a3d74ee01c769d8b7116e6f47777", 0.087], ["0x20b384f989f2ca1be7bc0fd984d3d22a5f3d7777", 0.053]]）
- 逐窗（放行带）：w0 n=1 hyp +0.0252B 均值 +12.61% 胜率 100.0%；w1 n=2 hyp -0.0186B 均值 -4.66% 胜率 50.0%；w3 n=1 hyp +0.0870B 均值 +43.51% 胜率 100.0%；w4 n=2 hyp +0.0966B 均值 +24.16% 胜率 100.0%；recent(w0/w1): {"n": 3, "hyp300Bnb": 0.0066, "meanRet300Pct": 1.1, "winRate300Pct": 66.67}
- 全池反事实：基线 exec 静态 n=82 均值 19.49% 胜率 48.78% hyp 3.1961B；合并后静态 n=88 均值 19.24% 胜率 51.14% hyp 3.3864B
- top5/bigWinner 误伤：top5Drop=0 / bigWinnerDrop=0；放行带命中 baseline bigWinnerTokens=0、baseline top5=0、HHR exec top5=0、与已成交 HHR 同 token 重叠=2、放行带 max600≥100 信号=2
- 坏票反证：ret300<0 1 / ≤−20% 1 / min600≤−30 0；最差样例：[{"sym": "大豪", "a": "0x40a24880bcb4f3955c409c3d703eee8d410a7777", "w": "w1", "ret300": -24.7, "max600": 17.2, "min600": -24.9}]
- 阈值空档/邻阈：sole 样本 exactRoundTripSellSharePct 排序=[60.53,69.57,72.73,74.36,75,78.95, 81.25,83.33,83.53,83.87,83.87,88.24,91.1,93.9,94.05]；78.95→81.25 为自然空档，任何阈值 ∈(78.95,81.25) 等价（释放 6 信号/6 票）；80 距两端余量 1.05/1.25；全 hit 分布 min 60.31/median 84.62/p90 95.83
- 风险 flags：['anti_cheat_bypass_risk', 'very_thin_sample_6_signals', 'recent_w1_negative (-0.0186B)', 'overlap_2_of_6_released_tokens_already_traded_by_another_HHR_signal (4/羊羴羴)', 'overlap_with_A2-HHR-2_5_of_6', 'no_permutation_test', 'engine_A_B_required']
- 静态证据注记：放行 6 信号/6 票 hyp +0.1903B / 均值 +15.85% / 胜率 83.33% / ex-top2 token +0.0501B / 无 min600≤−30 / 2 只 max600≥100；但 w1 为负（2 信号 hyp −0.0186，大豪 −24.7）、recent 仅 +0.0066B、样本极薄（6）。

## 5. 触发条件 13 子句放宽评估（全部 keep）

| 子句 | verdict | 因子分位/近阈 | 其他类型近失 | 理由（摘） |
|---|---|---|---:|---|
| `tokenAgeSec >= 180` | **keep** | min 180.25, p10 225.25, med 443.2, p90 4388.7, max 123641.75; near=94 | 0 (—B) | HHR 全部 2389 信号 tokenAgeSec ≥180.25（min=180.25，近阈 94 条；无其他类型满足其余全部子句而仅此条不符的 near-miss）。放宽 age 下界 180→150/120 会改变分类/触发时机（P27 腿两层同文、preFilter 并集红线 14），本审计宇宙无零信号票，不能证明放宽后有效召回；按「触发是触发、过滤是过滤」与不改触发腿原则 keep。 |
| `minMcap180s >= 10` | **keep** | min 10.0, p10 10.236, med 12.075, p90 17.834, max 23.342; near=751 | 0 (—B) | HHR 全部 ≥10（min=10.0、p10=10.24、近阈 751 条高度密集，放宽 10→8/9 只是把更薄的低位票纳入）；无 near-miss。放宽会扩大核心判据「市值底线≥10 BNB」，缺少零信号反事实与坏票反证 → keep。 |
| `relTrades180s >= 6` | **keep** | min 6, p10 13, med 78, p90 238, max 928; near=67 | 0 (—B) | HHR min=6、p10=13、median=78，近阈 67 条；无 near-miss。放宽 6→4/3 改变活跃度下限；无零信号证据 → keep。 |
| `marketCap <= 25` | **keep** | min 10.172, p10 12.022, med 16.412, p90 22.615, max 24.998; near=253 | 0 (—B) | HHR max=24.998、p90=22.6，近阈 253 条；无 near-miss。放宽上限 25→30/35 会纳入更大市值票（与 near_peak_high_cap≥20 门互补），无零信号证据 → keep。 |
| `holdersExDust >= 15` | **keep** | min 15, p10 21, med 37, p90 58, max 109; near=73 | 0 (—B) | HHR min=15、p10=21，近阈 73 条；无 near-miss。放宽下限 15→10/12 纳入持币更少票；无零信号证据 → keep。 |
| `(famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)` | **keep** | famousLifetimeBuyN: min 0, p10 0, med 1, p90 4, max 12；smartLifetimeBuyN: min 0, p10 0, med 1, p90 5, max 13 | 0 (—B) | HHR 全部满足（neitherCount=0；famousN median 1/p90 4，smartN median 1/p90 5），无 near-miss。放宽（允许两者均 0）等于去掉名人/聪明钱参与要求，机制风险大且无零信号反事实 → keep。 |
| `firstBlockBuySupplyPct < 29` | **keep** | min 0, p10 1.893, med 7.682, p90 16.7, max 28.596; near=26 | 0 (—B) | HHR max=28.6、p90=16.7，近阈 26 条；无 near-miss。放宽 29→35/40 纳入首块买盘占比更高的筹码集中形状；无零信号证据 → keep。 |
| `(maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL)` | **keep** | maxBlockBuyWallets: min 2, p10 4, med 7, p90 11, max 29；maxBlockBuyCircPct: min 0, p10 0, med 10.1, p90 27.8, max 62.6；postSweepMedBlockBuyBnb: min 0.001, p10 0.022, med 0.079, p90 0.187, max 1.385 | 0 (—B) | HHR maxBlockBuyWallets p10=4/median=7/p90=11，maxBlockBuyCircPct p90=27.8，postSweepMedBlockBuyBnb 41 条 null（走 IS NULL 臂）；无 near-miss。放宽 OR 任一支（<15→<20 等）会纳入更重块捆绑；无零信号反事实 → keep。 |
| `actTotalBnb30s <= 4.5` | **keep** | min 0, p10 0.152, med 1.091, p90 3.188, max 4.499; near=79 | 2 (-0.209B) | HHR max=4.499、p90=3.19，近阈 79 条；唯一 near-miss=2 条 market_maker_late_pit（w2 牛逼人生 −44.7%、QRM −60.0%，hyp −0.209B，胜率 0%，ex-top2 负）→ 放宽 30s 成交额上限不产生有效召回证据 → keep。 |
| `anchorTickIsBuy == 1` | **keep** | min 1, p10 1, med 1, p90 1, max 1; near=2389 | 0 (—B) | HHR 全部 anchorTickIsBuy==1（条件本身定义域；放宽到允许 0=最新 tick 为卖单）会放进正在回落帧；无 near-miss；机制与「高点站住」冲突 → keep。 |
| `chg5Pct >= 0` | **keep** | min 0, p10 0.35, med 5.23, p90 13, max 76.56; near=59 | 0 (—B) | HHR min=0、p10=0.35、median=5.23，近阈 59 条；无 near-miss。放宽到 ≥−2/−5 纳入 5 秒仍下跌票；无零信号证据 → keep。 |
| `(fallLegSec < 15 OR fallLegSec IS NULL)` | **keep** | min 0, p10 0, med 0.0, p90 0, max 0; near=0 | 0 (—B) | HHR 内 fallLegSec 全为 0（2362 条非 null 全 0；27 条 null 走 IS NULL 臂），条件实际几乎不约束；near-miss=0。放宽无意义，keep。 |
| `riseLegAmplPct >= 7` | **keep** | min 7, p10 7.54, med 11.4, p90 31.58, max 242.53; near=293 | 0 (—B) | HHR min=7、p10=7.54、median=11.4，近阈 293 条（T419 刚落的下界）；无 near-miss。放宽 7→5/4 纳入弱上涨腿，与「高点站住」拉升幅度要求冲突；无零信号证据 → keep。 |

> 覆盖缺口：审计只含已触发 BUY 信号（5666），零信号票不在内；触发条件放宽无法做全池反事实。按「触发是触发、过滤是过滤」与不改触发腿原则，13 子句全部 keep。

## 6. 台账已否证方向核对（不重复提案）

| 引用 | 台账/前轮结论 | 本轮处理 |
|---|---|---|
| T106 | 主腿删 top2/top1 集中度两门 + 短窗净买 40→20 | 与本轮 HHR 无直接重复；但提示集中度门族已退役（T106），thin_roundtrip/peak_dry 不涉及集中度键 |
| T313 续二十三 | 做市币卖出侧三项否证（快止损/捆绑离场不适用于做市/落袋与止损豁免） | 卖侧结论，与本轮 HHR 买侧门臂无关 |
| T315 | early_liquidity_entry 等类型停用 | 类型删除；HHR 的 peak_dry 机制「前期流动性」与其否证无关（本轮不改类型/触发） |
| T368 | mm shape-lost exempt 已回滚 | 做市臂豁免回滚；与本轮 HHR 臂无关 |
| T384 | 停 mm_pure_pair_share/mm_famous_heavy | 做市臂停用；与本轮无关 |
| T432 | HHR 落定 sell_tick_heavy(P1)/act90_heavy(P2) 与 regular 两臂；P2 误伤毕业 QI 披露后落定 | 本轮审 sell_tick_heavy/act90_heavy 的放宽：sole 负/单信号驱动，均 keep 不重复 |
| G-P-20261220-4 | high_hold_peak_dry 阈值 8→5（豁免 (5,8]）五窗 A/B reject | 本轮不再提 ppl 8→5/8→4/8→2（同方向重复且新五窗 w1 负）；改提 ath 阈值 100→300（新因子机制+自然空档） |
| GD-P-1 / GD-P-20261220-2 / GD-P-20261220-3 / GD-P-20261220-5 | peak_dry (4,8] 豁免 reject / ma60 (-20,-15] reject / gap90 90→180 backlog(旧静态正) / thin_turnover 12→20 观察 | 本轮：peak_dry ppl 方向 keep/deny；ma60 sole=1 负 keep；gap90 90→180 新五窗 hyp −0.160B 否定旧观察；thin_turnover ex-top2 负 keep |
| GD-IP-3 | holder_shrink 补证维持现行门臂-已否决 | 本轮 sole 18 负 hyp −0.390B，一致 keep |
| GD-IP-5 | 60s_band 上沿 15→25 已否决 | 本轮 20/25/30 全负，一致 keep |

## 7. 完整改进思路（improvementIdeas 摘要）

- `IDEA-HHR-1` [candidate] `high_hold_peak_dry:athVsLaunchPct` (relax) — peak_dry ath 100→300（自然空档 259.29–334.8）→ A2-HHR-1：sole 释放 51 信号/42 票 hyp +0.8317B 胜率 52.94% ex-top2 token +0.1419B recent +0.394B（w1 −0.095）；4/5 窗正；combined mean 稀释 19.49→15.14。
- `IDEA-HHR-2` [candidate] `high_hold_thin_roundtrip:crossWalletExactSellCount` (relax) — thin_roundtrip cross 2→7（自然空档 5–9）→ A2-HHR-2：sole 释放 11 信号/9 票 hyp +0.3192B 胜率 72.73% ex-top2 token +0.0924B recent +0.0743B；2 大赢家；anti-cheat 风险。
- `IDEA-HHR-3` [candidate] `high_hold_thin_roundtrip:exactRoundTripSellSharePct` (relax) — thin_roundtrip share 60→80（自然空档 78.95–81.25）→ A2-HHR-3（与 A2-HHR-2 互斥备选）：sole 释放 6 信号/6 票 hyp +0.1903B 胜率 83.33% recent +0.0066B w1 负；极薄。
- `IDEA-HHR-4` [backlog] `high_hold_thin_roundtrip:ratio` (relax) — thin_roundtrip ratio≤0.15（微单线 0.3→0.15）：8 信号/6 票 hyp +0.2429B 胜率 75% ex-top2 +0.050B recent +0.050B，但比值 0.129→0.165 无自然空档且与 A2-HHR-2/3 同臂重叠；留 backlog 备选。
- `IDEA-HHR-5` [rejected] `high_hold_peak_dry:postPeakLiqPct` (relax) — peak_dry ppl 8→6/5/4/2（重复已否证方向）：G-P-20261220-4（8→5）与 GD-P-1（(4,8]）已五窗 A/B reject；新五窗 ppl≤5 recent hyp −0.103B、ppl≤2 w1 −0.095B 且 w0 由 SOMA 两信号驱动、ex-top2 token 仅 +0.008B；G-P-20261220-2（8→6）新五窗 6–8 桶无 recent 样本；不重提。
- `IDEA-HHR-6` [rejected] `high_hold_peak_dry:relTrades60s` (relax) — peak_dry relTrades60s 25→15/10：16/28 信号 hyp +0.228/+0.396B 但 ex-top2 tok −0.099/−0.184B；不稳健。
- `IDEA-HHR-7` [rejected] `high_hold_peak_dry:remove_arm` (remove_gate) — 整臂移除 peak_dry：sole 56 hyp +0.619B 但 ex-top2 token −0.071B（SOMA w0 两信号 +0.486B 驱动 recent），且与 G-P-4/GD-P-1 邻近方向已否；整臂命中均值 −0.67% 有保护性；不 proposal。
- `IDEA-HHR-8` [rejected] `high_hold_60s_band:lower_floor` (relax) — 60s_band 下沿 0→−2/−5/−10：best lower_floor −2 仅 9 信号 hyp +0.025B 且 ex-top2 −0.114B；更宽全负；OBS-6 不改线 + T403 负。
- `IDEA-HHR-9` [rejected] `high_hold_60s_band:upper_ceil` (relax) — 60s_band 上沿 15→20/25/30：GD-IP-5 已否证（15→25）；本轮 20/25/30 hyp −0.132/−0.181/−0.044B ex-top2 全负。
- `IDEA-HHR-10` [rejected] `high_hold_60s_band:branch` (exempt) — 60s_band 分支豁免（只拦上沿或只拦下沿）：只拦上沿放行 chg60<0 62 信号 hyp −0.173B ex-top2 −0.808B；只拦下沿放行上沿 11 信号 hyp −0.044B ex-top2 −0.194B；均负。
- `IDEA-HHR-11` [rejected] `high_hold_mean180_premium:threshold` (relax) — mean180 12→15/18/20：best t>18 15 信号 hyp +0.175B 但胜率 33.3% ex-top2 token −0.227B；不稳健。
- `IDEA-HHR-12` [rejected] `high_hold_thin_turnover` (relax) — thin_turnover mc 12→15/20 或换手<0.02/0.01：sole 14 正 hyp 由 有羊运动(w0)/币安电影(w1) 两票驱动，ex-top2 token −0.180B；hit 正收益为 164 multi 共拦假象；G-P-5/GD-P-5 旧窗 ex-top2 −3.53%；keep。
- `IDEA-HHR-13` [rejected] `high_hold_ma60_deep_fall` (relax) — ma60 阈值/−20 豁免：sole=1 负信号；GD-IP-2/GD-P-20261220-2 五窗 A/B reject。
- `IDEA-HHR-14` [rejected] `high_hold_holder_shrink` (relax) — holder_shrink delta/growth 分支放宽：sole 18 负 hyp −0.390B；放宽分支全部负；GD-IP-3 已否决。
- `IDEA-HHR-15` [rejected] `high_hold_gap90` (relax) — gap90 90→120/150/180/240 或 famous<0.5：新五窗全部负 hyp（180: −0.160B）；sole 正收益由 w4 两票驱动 ex-top2 −0.165B recent −0.011B；G-P-20261220-3 旧静态正不成立。
- `IDEA-HHR-16` [rejected] `high_hold_near_peak_high_cap` (relax) — near_peak mc≥22/24 或 peakOff≤10/5：sole 6 全负 hyp −0.226B；所有变体负。
- `IDEA-HHR-17` [rejected] `high_hold_act90_heavy` (relax) — act90 阈值提高（≥8/9/10/12）：sole 6 hyp +0.520B 由 我们(w3 404.6) 单信号驱动；ex-top1 −0.290B、recent −0.100B；≥8 释放 4 负信号 hyp −0.266B；keep。
- `IDEA-HHR-18` [rejected] `high_hold_anchor_whale_buy` (relax) — anchor 阈值提高 0.294→0.4/0.5/0.7：sole 12 hyp −0.169B ex-top2 −0.321B；所有变体负；keep。
- `IDEA-HHR-19` [rejected] `high_hold_sell_tick_heavy` (relax) — sell_tick_heavy 阈值降低 ≤55/53/50：sole 17 hyp −0.252B；所有变体负。
- `IDEA-HHR-20` [rejected] `high_hold_long_gap` (remove_gate) — long_gap 拆门/放宽：sole=0（165 全 multi 共拦），单臂任何改动释放 0 信号；hit 均值正为共拦假象且 recent −0.350B；keep。
- `IDEA-HHR-21` [rejected] `high_hold_launch_mcap_dump` (remove_gate) — launch_mcap_dump 拆门/放宽：hit 5 全在 w2 负均值 −8.67%，sole=0；keep。
- `IDEA-HHR-22` [backlog] `stuffing_gate` (exempt) — stuffing_gate 钱包线 8→10/12（BP 隐式门）：sole 2 w3（薅羊毛/老吴）正收益 big 2，但 BP 反作弊代码门不属 A2 可改范围，n=2 无 recent；记录供 Lead/BP 专题。

## 8. 风险与审计提示

- 正式候选仅 3 条（2 臂）：A2-HHR-2 与 A2-HHR-3 为同臂互斥阈值方案，只应择一进入 skeptic/AB。
- 全池反事实基线：HHR 82 成交实际 ROI 24.81%/+4.0685B/胜率 56.10%；静态信号级基线 exec meanRet300 19.49%/win 48.78%/hyp 3.196B。
- peak_dry ath300 与 thin_roundtrip 两候选 released 集合均与已执行 HHR token 交集：0 / 3 / 2；baseline bigWinnerTokens 与 top5 交集均为 0；bigWinnerDrop=top5Drop=0（放宽只加不减）。
- A2-HHR-1 combined static mean ret300 由 19.49% 稀释到 15.14%（放行带均值 8.15%）；胜率 +1.60pt、hyp +0.8317B；recent w0 由 SOMA 2 信号驱动、w1 为负，A/B 须重点看 w0/w1 与右尾。
- A2-HHR-2/3 属 anti_cheat 臂放宽，A/B 须核对误放刷单风险；A2-HHR-3 样本仅 6 信号且 w1 负，若只取一个优先 A2-HHR-2（空档 5–9 更宽、样本 11、ex-top2 更稳）。
- 本分析本地只读读取 audit/analysis/注册表；未改代码/策略包/注册表/台账/库，未执行 git 写。

## 9. 经验（lessons）

- 误伤审计必须用「精确 sole（blockedGates 恰为本臂）× 单阈值放宽」计算放行集合：hit 级正收益可能被 multi 共拦稀释成假象（HHR thin_turnover hit +1.885B vs sole ex-top2 −0.180B；long_gap sole=0）。
- 放宽候选优先看 sole 值分布的自然空档与 ex-top2 token 稳健性：peak_dry athVsLaunchPct 空档 259.29–334.8 → 300；thin_roundtrip cross 空档 5–9 与 share 空档 78.95–81.25；ex-top2 token 剔除后仍正才作为正式候选（并列组合池 mean 稀释/近期 w1 负等风险）。
- 触发判据子句放宽在「只含已触发 BUY 信号」的审计宇宙里无零信号反事实（otherTypeNearMiss≈0），按「触发是触发、过滤是过滤」应 keep；若要做需 golden-dog/零信号回放与两层同文改动。

