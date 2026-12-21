# high_hold_retail · A2 误伤/放宽/拆门分析（loop-20261221-0237Z）

- 生成：2026-12-21T03:02:29.480Z；角色 `loop-pointtype-injury-analyst`；目标类型 `high_hold_retail`；track `existing_pointtype_injury_relax`
- 基线：PT288 / FP146 / SPT6 / 主包 `trading-standard-v1` v175（commit `891b7a51`）；五窗 anchor `2026-12-21T02:00:00Z`（w0 12-19~12-21 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13）
- 审计：HHR 全信号 **2411**（被拦 **2339** / 成交 **72**）；全池静态 mean ret300 −0.69% / win 39.15% / hyp −3.325B；被拦池 hyp −7.046B；成交静态 72 / mean 25.84% / win 52.78% / hyp 3.7211B；成交实际 72 / 59.72% / ROI 30.29% / +4.3612B（recent 24 / 54.17% / ROI 8.21%；w0 14/57.14%/4.70%，w1 10/50%/13.11%）

## 1. 结论摘要

- high_hold_retail（PT288/FP146/SPT6/主包v175；五窗 anchor 2026-12-21T02:00Z；HHR 全信号 2411 / 被拦 2339 / 成交 72）逐 15 条 policy 激活门臂（含 new high_hold_net_buy_negative）+ BP 隐式 stuffing_gate 全审，并逐因子覆盖触发 13 子句/16 键 + 门臂条件 27 键：
- ① 成交实况：72 回合 / 59.72% / ROI 30.29% / +4.3612B；recent(w0+w1) 24 / 54.17% / ROI 8.21%（w0 14/57.14%/4.70%，w1 10/50%/13.11%）；静态执行对照 72 / mean ret300 25.84% / win 52.78% / hyp 3.7211B；全池 2411 信号 mean −0.69% / win 39.15% / hyp −3.325B。
- ② 门臂结论：1 条 loosen_threshold（high_hold_thin_roundtrip），15 条 keep（含 stuffing_gate 隐式 keep）；0 remove_gate / 0 exempt。sole 正收益臂仅 peak_dry（+1.796B/42 条）与 thin_roundtrip（+0.231B/14 条）等少数；peak_dry 全部放宽方向已被引擎 A/B（G3 ath100→300 reject、G-P-4 8→5 reject、GD-P-1 (4,8] reject）或同簇稳健性否定（ppl<=2 35/36 与已否证 ath>=300 重合、重叠已成交 top5 夯、w1 +0.0105）；其余臂 sole 样本 ex-top2 token ≤0 或已被 T432/T433/T436 A/B 正向落定。
- ③ 候选：A2-HHR-0237-1 thin_roundtrip crossWalletExactSellCount 2→7（自然空档 5–9；释放 11 信号/9 票 hyp +0.3192B 胜率 72.73% ex-top2 token +0.0924 recent 5 条 +0.0743B win60% 5/5 窗正；combined static mean 25.84→24.34（稀释 −1.50pt）/win 52.78→55.42（+2.64pt）/hyp +0.3192；风险：overlapExec 3 票（富贵羊/羊羴羴/4 同 token 已成交）、PUNCH −39.29、剔除已成交 token 后新 token ex-top2 −0.0212 recent +0.0043 弱）；A2-HHR-0237-2 thin_roundtrip avgTradeRatio 0.30→0.20（与前者互斥备选；释放 4 信号/3 票 hyp +0.2236B win 100% ex-top2 +0.0307 recent 1 条 +0.0307；无 loser/无 overlapExec，但薄样本+空档窄 0.1998–0.2145）。
- ④ 全因子覆盖 42 键 / 41 条条目（含 trigger 16 键 + 门臂条件 27 键，marketCap 共享、holdersAtHigh/holdersNow 合并 1 条）全部有放宽/误伤评估：仅 crossWalletExactSellCount=loosen_threshold，actAvgTradeBnb ratio=needs_evidence（备选候选），其余 keep/rejected（含全部触发子句按触发是触发 keep）。improvementIdeas 全量 46 条（candidate/backlog/rejected/keep 留痕）。
- ⑤ 红线：静态 hyp300（0.2×ret300/100）非引擎实际盈亏；本轮无 permutation p；候选须经 skeptic pre_ab + 全局五窗 A/B 裁决；本分析仅读 audit/analysis/注册表/台账，未改代码/注册表/策略包/台账/DB，未 git 写。

## 2. 逐门臂审计（15 policy 激活臂 + BP 隐式 stuffing_gate）

| 门臂 | verdict | 被拦 | sole | primary | multi | 唯一票 | 逐窗被拦 | sole 释放均值/胜率/hyp | sole ex-top2 token | recent hit(n/hyp/win) | recent sole(n/hyp/win) | 去本臂后仍拦(multi) |
|---|---|---:|---:|---:|---:|---:|---|---:|---:|---|---|---:|
| `high_hold_peak_dry` | **keep** | 582 | 42 | 582 | 540 | 318 | {"w0":99,"w1":105,"w2":115,"w3":161,"w4":102} | 21.3804% / 57.14% / 1.796B | 0.3901B | 204/1.5183/49.51 | 13/0.5212/69.23 | 540 |
| `high_hold_long_gap` | **keep** | 169 | 0 | 143 | 169 | 80 | {"w0":21,"w1":31,"w2":35,"w3":53,"w4":29} | —% / —% / 0B | 0B | 52/-0.047/38.46 | 0/0/— | 169 |
| `high_hold_60s_band` | **keep** | 1482 | 52 | 1151 | 1430 | 756 | {"w0":191,"w1":302,"w2":281,"w3":435,"w4":273} | 1.1951% / 44.23% / 0.1243B | -0.5098B | 493/-2.187/39.15 | 23/0.1349/47.83 | 1430 |
| `high_hold_mean180_premium` | **keep** | 525 | 23 | 88 | 502 | 351 | {"w0":72,"w1":88,"w2":92,"w3":164,"w4":109} | -4.0555% / 26.09% / -0.1866B | -0.5889B | 160/0.1073/38.75 | 7/-0.061/14.29 | 502 |
| `high_hold_thin_roundtrip` | **loosen_threshold** | 132 | 14 | 58 | 118 | 93 | {"w0":26,"w1":30,"w2":33,"w3":22,"w4":21} | 8.263% / 64.29% / 0.2314B | 0.0045B | 56/0.0554/39.29 | 7/0.0259/57.14 | 118 |
| `high_hold_thin_turnover` | **keep** | 184 | 13 | 55 | 171 | 139 | {"w0":26,"w1":45,"w2":39,"w3":30,"w4":44} | 10.1192% / 53.85% / 0.2631B | -0.129B | 71/1.366/54.93 | 6/0.4246/100 | 171 |
| `high_hold_ma60_deep_fall` | **keep** | 480 | 0 | 38 | 480 | 333 | {"w0":47,"w1":88,"w2":111,"w3":138,"w4":96} | —% / —% / 0B | 0B | 135/-0.3759/40 | 0/0/— | 480 |
| `high_hold_near_peak_high_cap` | **keep** | 273 | 6 | 16 | 267 | 180 | {"w0":40,"w1":50,"w2":47,"w3":78,"w4":58} | -18.863% / 16.67% / -0.2264B | -0.2484B | 90/-1.14/35.56 | 2/-0.1308/0 | 267 |
| `high_hold_holder_shrink` | **keep** | 722 | 9 | 77 | 713 | 406 | {"w0":65,"w1":142,"w2":173,"w3":199,"w4":143} | -6.0998% / 55.56% / -0.1098B | -0.1602B | 207/-2.0929/35.75 | 0/0/— | 713 |
| `high_hold_gap90` | **keep** | 479 | 21 | 50 | 458 | 200 | {"w0":63,"w1":99,"w2":79,"w3":118,"w4":120} | 8.5445% / 66.67% / 0.3589B | -0.0006B | 162/1.0708/43.83 | 5/-0.0107/60 | 458 |
| `high_hold_launch_mcap_dump` | **keep** | 5 | 0 | 2 | 5 | 2 | {"w0":0,"w1":0,"w2":5,"w3":0,"w4":0} | —% / —% / 0B | 0B | 0/0/— | 0/0/— | 5 |
| `high_hold_sell_tick_heavy` | **keep** | 871 | 13 | 37 | 858 | 382 | {"w0":100,"w1":157,"w2":195,"w3":238,"w4":181} | -4.2979% / 38.46% / -0.1117B | -0.1612B | 257/-0.7097/41.63 | 2/-0.0452/0 | 858 |
| `high_hold_act90_heavy` | **keep** | 578 | 4 | 11 | 574 | 330 | {"w0":71,"w1":101,"w2":114,"w3":169,"w4":123} | 88.628% / 50% / 0.709B | -0.1066B | 172/-2.3803/38.37 | 1/0.0064/100 | 574 |
| `high_hold_anchor_whale_buy` | **keep** | 758 | 14 | 15 | 744 | 522 | {"w0":83,"w1":137,"w2":136,"w3":229,"w4":173} | -9.0095% / 42.86% / -0.2523B | -0.4039B | 220/-0.5076/40.91 | 4/-0.0987/50 | 744 |
| `high_hold_net_buy_negative` | **keep** | 913 | 14 | 15 | 899 | 485 | {"w0":104,"w1":167,"w2":205,"w3":248,"w4":189} | -13.027% / 28.57% / -0.3648B | -0.5093B | 271/-0.8063/40.22 | 4/-0.0616/50 | 899 |
| `stuffing_gate` | **keep** | 157 | 1 | 0 | 156 | 57 | {"w0":24,"w1":21,"w2":33,"w3":36,"w4":43} | 53.04% / 100% / 0.1061B | 0B | 45/0.3316/40 | 0/0/— | 156 |

**sole/primary/multi 说明**：sole=blockedGates 仅本臂（单阈值放宽可释放上界）；primary=prim.code===factor_gate_&lt;arm&gt;（决策主拦臂，含部分 multi）；multi=blockedGates 含其他臂（去本臂仍被剩余臂拦截，不可单独归因）。详见 JSON `gateInjuryReview[].afterRemoveArm` 与 `topCoBlockers`。

### 2.1 逐臂 verdict 与理由

- **high_hold_peak_dry**（点位形态·冲高后流动性缩水）verdict=`keep`：sole 42 hyp +1.796 表面正，但（1）ath 100→300（上轮 A2-HHR-1 / P-20261221-hhr-relax-1）五窗引擎 A/B 已 reject（HHR ROI −5.83pt、recent −0.46pt）；（2）ppl 8→5（G-P-20261220-4）与豁免 (4,8]（GD-P-1）已 A/B reject；（3）本轮 ppl<=2 释放 36 条中 35 条与已否证 ath>=300 释放集完全重合（hyp 1.950/1.948），且 夯 0xecc4 为已成交 top5 token（与 exec 重叠）、recent w0 由 SOMA 两信号驱动、w1 hyp 仅 +0.0105；（4）relTrades 放宽 ex-top2 token 仅 +0.029~+0.083。全部放宽方向已被引擎 A/B 或数据稳健性否定，keep。
  - topCoBlockers: high_hold_60s_band 256、high_hold_net_buy_negative 234、high_hold_sell_tick_heavy 199、high_hold_holder_shrink 183、high_hold_anchor_whale_buy 128、high_hold_mean180_premium 110、high_hold_gap90 106、high_hold_thin_turnover 76
- **high_hold_long_gap**（流动性·买前长断档）verdict=`keep`：sole=0（169 条命中全被其他臂共拦），任何单阈值放宽/拆臂释放集为空；recent 命中 52 条 hyp −0.047、win 38.46%，保护方向一致，keep。
  - topCoBlockers: high_hold_gap90 110、high_hold_60s_band 85、high_hold_anchor_whale_buy 53、high_hold_mean180_premium 50、high_hold_sell_tick_heavy 44、high_hold_holder_shrink 39、high_hold_net_buy_negative 39、high_hold_peak_dry 26
- **high_hold_60s_band**（点位形态·60秒涨幅不在缓慢抬升带）verdict=`keep`：sole 52 但 ex-top2 token −0.510、broader 放宽全负；下沿分支 sole 43 hyp +0.204 也 ex-top2 负；上沿 9 条 hyp −0.080；GD-IP-5 已否决上沿；keep。
  - topCoBlockers: high_hold_net_buy_negative 645、high_hold_sell_tick_heavy 564、high_hold_anchor_whale_buy 557、high_hold_act90_heavy 496、high_hold_holder_shrink 494、high_hold_ma60_deep_fall 430、high_hold_mean180_premium 383、high_hold_peak_dry 256
- **high_hold_mean180_premium**（点位形态·近180秒均价升水过高）verdict=`keep`：sole 23 hyp −0.187 / mean −4.06% / ex-top2 token −0.589；recent sole 7 hyp −0.061 win 14.29%；所有放宽选项负，keep。
  - topCoBlockers: high_hold_60s_band 383、high_hold_anchor_whale_buy 230、high_hold_near_peak_high_cap 190、high_hold_peak_dry 110、high_hold_act90_heavy 98、high_hold_gap90 92、high_hold_sell_tick_heavy 92、high_hold_long_gap 50
- **high_hold_thin_roundtrip**（反作弊识别·原数往返微单撑线）verdict=`loosen_threshold`：sole 14 hyp +0.231、ex-top2 token +0.0045、recent 7 信号 +0.026；其中 crossWalletExactSellCount 2→7（自然空档 5–9）与 avgTradeRatio 0.30→0.20 两条单阈值放宽具备正向 all-window 与 ex-top2 token 证据 → loosen_threshold 候选（互斥，见 candidates）。
  - topCoBlockers: high_hold_gap90 55、high_hold_sell_tick_heavy 51、high_hold_thin_turnover 36、high_hold_peak_dry 36、high_hold_60s_band 31、high_hold_net_buy_negative 23、high_hold_mean180_premium 19、high_hold_holder_shrink 13
- **high_hold_thin_turnover**（活跃度流动性·高市值低换手空心）verdict=`keep`：sole 13 hyp +0.263 但 ex-top2 token −0.129（集中 有羊运动+币安电影 两票，recent sole 6 全胜 +0.425 由这两票驱动）；mc/ratio 所有放宽选项 ex-top2 token 全负；keep。
  - topCoBlockers: high_hold_peak_dry 76、high_hold_gap90 75、high_hold_sell_tick_heavy 64、high_hold_net_buy_negative 49、high_hold_holder_shrink 41、high_hold_thin_roundtrip 36、high_hold_long_gap 26、high_hold_near_peak_high_cap 14
- **high_hold_ma60_deep_fall**（点位形态·买前1分钟均价深跌反抽）verdict=`keep`：sole=0（480 条命中全被其他臂共拦），任何放宽释放 0；GD-P-2 (-20,-15] 豁免五窗 A/B 已 reject，keep。
  - topCoBlockers: high_hold_60s_band 430、high_hold_net_buy_negative 389、high_hold_holder_shrink 297、high_hold_sell_tick_heavy 279、high_hold_act90_heavy 264、high_hold_anchor_whale_buy 177、stuffing_gate 56、high_hold_peak_dry 56
- **high_hold_near_peak_high_cap**（点位形态·高市值贴近峰顶）verdict=`keep`：sole 6 hyp −0.226 / mean −18.86% / win 16.67%；mc 或 peakOff 放宽释放集全负；keep。
  - topCoBlockers: high_hold_60s_band 191、high_hold_mean180_premium 190、high_hold_anchor_whale_buy 132、high_hold_act90_heavy 96、high_hold_peak_dry 51、high_hold_sell_tick_heavy 42、high_hold_gap90 40、high_hold_long_gap 22
- **high_hold_holder_shrink**（参与结构·峰后持币人数净减少）verdict=`keep`：sole 9 hyp −0.110 / ex-top2 token −0.160、recent sole=0；delta/growth 放宽与拆分支均仅 w2 薄正（growth<=-15 5 条 +0.042）或负；GD-IP-3 已否决；keep。
  - topCoBlockers: high_hold_60s_band 494、high_hold_net_buy_negative 481、high_hold_sell_tick_heavy 402、high_hold_ma60_deep_fall 297、high_hold_anchor_whale_buy 241、high_hold_act90_heavy 226、high_hold_peak_dry 183、high_hold_gap90 125
- **high_hold_gap90**（流动性·交易途中90秒空窗）verdict=`keep`：sole 21 hyp +0.359 但 ex-top2 token −0.0006、recent sole 5 hyp −0.011；gap 120–300 放宽全部 ex-top2 token 负（−0.138~−0.146）、famous 放宽负；G-P-20261220-3 旧方向被新窗否定；keep。
  - topCoBlockers: high_hold_60s_band 222、high_hold_sell_tick_heavy 154、high_hold_anchor_whale_buy 127、high_hold_holder_shrink 125、high_hold_net_buy_negative 121、high_hold_long_gap 110、high_hold_peak_dry 106、high_hold_mean180_premium 92
- **high_hold_launch_mcap_dump**（点位形态·首笔高市值回落）verdict=`keep`：sole=0（5 条命中全被其他臂共拦），任何放宽释放 0；keep。
  - topCoBlockers: high_hold_sell_tick_heavy 5、high_hold_net_buy_negative 4、high_hold_60s_band 3、high_hold_act90_heavy 3、stuffing_gate 3、high_hold_ma60_deep_fall 2、high_hold_anchor_whale_buy 1
- **high_hold_sell_tick_heavy**（参与结构·卖笔数占比偏高）verdict=`keep`：sole 13 hyp −0.112 / ex-top2 token −0.161 / recent sole 2 win 0；T432 P1 已五窗 A/B 正；keep。
  - topCoBlockers: high_hold_60s_band 564、high_hold_net_buy_negative 508、high_hold_holder_shrink 402、high_hold_act90_heavy 315、high_hold_anchor_whale_buy 292、high_hold_ma60_deep_fall 279、high_hold_peak_dry 199、high_hold_gap90 154
- **high_hold_act90_heavy**（点位形态·90秒成交额高位放量后降温）verdict=`keep`：sole 4 hyp +0.709 但 ex-top2 token −0.107（我们 0x2a80 单信号 +404.62% 驱动）；放宽阈值 8–20 仍 ex-top2 负；T432 P2 已五窗 A/B 正（含 QI 误伤披露）；keep。
  - topCoBlockers: high_hold_60s_band 496、high_hold_net_buy_negative 343、high_hold_sell_tick_heavy 315、high_hold_anchor_whale_buy 275、high_hold_ma60_deep_fall 264、high_hold_holder_shrink 226、high_hold_mean180_premium 98、high_hold_near_peak_high_cap 96
- **high_hold_anchor_whale_buy**（参与结构·买点前15秒单笔大额买单）verdict=`keep`：sole 14 hyp −0.252 / ex-top2 token −0.404 / recent sole 4 win 50%；所有放宽阈值 ex-top2 负；T433 P-10 已五窗 A/B 正；keep。
  - topCoBlockers: high_hold_60s_band 557、high_hold_sell_tick_heavy 292、high_hold_act90_heavy 275、high_hold_net_buy_negative 275、high_hold_holder_shrink 241、high_hold_mean180_premium 230、high_hold_ma60_deep_fall 177、high_hold_near_peak_high_cap 132
- **high_hold_net_buy_negative**（卖压出货·高点净买比转负）verdict=`keep`：sole 14 hyp −0.365 / mean −13.03% / win 28.57% / ex-top2 token −0.509 / recent sole 4 hyp −0.062；放宽 <=-5/-10/-20/-30/-50 全 ex-top2 负；T436 G1 刚五窗 A/B 正向落定；keep。
  - topCoBlockers: high_hold_60s_band 645、high_hold_sell_tick_heavy 508、high_hold_holder_shrink 481、high_hold_ma60_deep_fall 389、high_hold_act90_heavy 343、high_hold_anchor_whale_buy 275、high_hold_peak_dry 234、high_hold_gap90 121
- **stuffing_gate**（BP77·同块等额塞单）verdict=`keep`：BP 隐式代码门 stuffing_gate（exactEqualBlockMaxWallets>=8）：命中 157 条（57 票）静态均值 −0.86% / win 35.67% / hyp −0.271；sole 仅 1 条（w3 老吴 ret300 +53.04%，同块等额买入最大簇 10 钱包）。无 tf 值可做阈值扫；按契约不改 BP 隐式门，keep。

## 3. 候选（2 条，同臂互斥，只应择一进 skeptic/AB）

### A2-HHR-0237-1：high_hold_thin_roundtrip 放宽 crossWalletExactSellCount 阈值 2→7（自然空档 5–9；仅拦 ≥7 笔跨地址同额配对的极重往返票）

- 方向：`relax`；门臂：`high_hold_thin_roundtrip`；拟落形式：HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS: 2 → 7（单阈值常量修改；其余两条件不动；阈值 6–9 在空档 5–9 内等价，7 居中；零新 FA 键、不改主包/触发腿/其他臂）
- 机制：high_hold_retail 定位=拉升后长时间站住市值底线的散户票。high_hold_thin_roundtrip 是 T344 反作弊门臂「原数往返微单撑线」：三件套同时成立才拒——原数卖回占比≥60%、跨地址同额配对卖单数≥2、近窗笔均成交额≤全市场10分钟笔均的30%。其中 crossWalletExactSellCount≥2 的门槛极低，2~5 笔跨地址同额配对在正常散户盘也可能出现（同额换手/跟单），与「门臂要抓的成规模原数对倒」不是同一量级；放宽到 ≥7 才是真正的重度跨地址原数往返，同时保留 share≥60% 与微单比≥0.30 两件套。
- 因子含义：crossWalletExactSellCount（FA 既有键，fire 因子表透传）：卖出 token 量精确等于另一钱包此前某笔买入 tick token 量的跨地址同额配对卖单累计笔数（全史计数，T326 口径）；不是按钱包的往返，而是跨地址同额匹配。exactRoundTripSellSharePct=卖单中「原数卖回」占比%（同钱包往返∨跨地址同额配对）；actAvgTradeBnb=活动窗内笔均成交额 BNB，marketAvgTradeBnb10m=全市场10分钟笔均成交额；ratio=actAvgTradeBnb/marketAvgTradeBnb10m。
- 改法含义：只改 factor-pre-buy-check.js 的阈值常量 HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS 2→7（手写 condition 文本/单测镜像同步；FP146→FP147）；不改 high_hold_retail.policy 激活清单（该臂已在 factorCheckArmActivate）、不改主包触发腿 P27、不改其他两条件、不改其他臂、零新 FA 键、无 DDL。净效果：释放 11 个 sole 被拦信号（9 票）中 cross=2/3/4/5 的信号；仍拦 cross≥9 的 3 个 sole 信号（大豪 cross9 / 未央央 cross23 / 羊气 cross98）；118 个 multi 信号仍被其他臂拦截。
- 静态反事实（sole 释放）：n=11 / tokens=9 / mean 14.5103% / median 21.765% / win 72.73% / hyp 0.3192B；ex-top1 0.2322B / ex-top2sig 0.1581B / ex-top2token 0.0924B；big(max600≥100)=2；top5/bigWinner 释放命中 0/0
- 逐窗（released n:hyp）：{"w0":"2:0.07","w1":"3:0.0043","w2":"2:0.1398","w3":"2:0.0084","w4":"2:0.0966"}；recent(w0+w1) 5 条 / hyp 0.0743B / mean 7.4334% / win 60%
- 全池反事实：combined static n=83 / mean 24.3396% / win 55.42% / hyp 4.0404B；Δ vs exec static：mean -1.5pt / win +2.64pt / hyp +0.3193B；recent combined n=29 hyp 0.1303B
- loser 反证：ret300<0 3 条 / ≤−20% 1 条 / min600≤−30% 1 条；worst: PUNCH -39.29%、羊皇帝 -6.68%、羊皇帝 -6.52%
- 风险 flags：
  - anti_cheat 臂放宽：cross≥7 仍要求原数卖回占比≥60% 且笔均≤市场30%，但被释放的 2–5 笔跨地址同额配对票中仍有 3 条负信号（PUNCH ret300 −39.29%、羊皇帝×2 −6.52/−6.68）（原案源 PUNCH 在释放集内）
  - overlap_executed_tokens：3 条释放信号（富贵羊 w0/羊羴羴 w0/4 w4）所在 token 在基线已有 HHR 成交（各 1 轮，pnl +0.0395/+0.0003/+0.0981），且被拦信号均在成交信号前 30s~2.7min；引擎 A/B 可能出现同 token 更早额外买入/改时点，静态增量需打折
  - 剔除已成交 token 后新 token 释放 8 信号 hyp +0.2057、ex-top2 token −0.0212、recent(3信号) hyp +0.0043 win 33% → 近期增量弱且集中于 w2 羊毛 2 票与 w4 ISO
  - 样本薄：11 信号/9 票（跨 5/5 窗每窗 2~3 条）；无 permutation p；recent w1 仅 3 信号 hyp +0.0043 win 33%；w0 仅 2 信号且均在已成交 token 上
  - 静态 ret300 代理 vs 引擎实际卖腿 ROI 差异大（本轮 exec 静态 mean 25.84%/win 52.78% vs 实际 ROI 30.29%/win 59.72%；recent 静态 hyp 0.056 但实际 ROI 8.21%），不得凭静态正直接落定；须 skeptic pre_ab + 全局五窗 A/B
  - 阈值悬崖：阈值 4 时释放 8 条（ex-top2 +0.0753/recent n3 +0.1007 win100%）、5 释放 10、6–9 释放 11、10 释放 12（全部正）；但 3 释放 3 条 ex-top2 −0.0786，说明更低端不稳；7 位于空档内相对稳
- 剔除已成交 token 后新 token 释放：n=8 / tokens=6 / hyp 0.2057B / mean 12.85% / win 62.5% / recent 3 条 0.0043B / ex-top2 token -0.0212B

### A2-HHR-0237-2：high_hold_thin_roundtrip 放宽 avgTradeRatio 阈值 0.30→0.20（仅拦笔均 ≤ 全市场10分钟笔均20% 的极微单；与 A2-HHR-0237-1 互斥备选）

- 方向：`relax`；门臂：`high_hold_thin_roundtrip`；拟落形式：HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO: 0.3 → 0.2（单阈值常量修改；其余两条件不动；任何阈值 ∈(0.19984,0.21449] 等价；零新 FA 键、不改主包/触发腿/其他臂）
- 机制：high_hold_thin_roundtrip 三件套的反作弊微单条件：actAvgTradeBnb/marketAvgTradeBnb10m≤0.3 用来识别「0.002~0.03 BNB 级微单撑笔数」。阈值 0.30 可能把笔均已接近市场 20~30% 的正常散户/中等单票误归微单刷量；收紧该条件到 ≤0.20 只拦极微单（低于市场笔均 20%），与 share≥60% ∧ cross≥2 的往返配对结构共同指向真正撑线盘。
- 因子含义：avgTradeRatio = actAvgTradeBnb（活动窗内笔均成交额 BNB，缺交易/缺快照=null fail-open）/ marketAvgTradeBnb10m（全市场 10 分钟笔均成交额 BNB）；ratio≤0.3 表示本票笔均 ≤ 全市场同窗笔均 30%。
- 改法含义：只改 factor-pre-buy-check.js 常量 HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO 0.3→0.2（FP146→FP147；手写 condition 文本/单测镜像同步）；不改 policy 激活清单/主包触发腿/其他两条件；零新 FA 键；无 DDL。净效果：释放 4 个 sole 被拦信号（3 票）中 ratio ∈(0.20,0.30] 的票；仍拦 ratio≤0.20 的 10 个 sole 信号；118 个 multi 不变。
- 静态反事实（sole 释放）：n=4 / tokens=3 / mean 27.9552% / median 29.702% / win 100% / hyp 0.2236B；ex-top1 0.1495B / ex-top2sig 0.0838B / ex-top2token 0.0307B；big(max600≥100)=1；top5/bigWinner 释放命中 0/0
- 逐窗（released n:hyp）：{"w0":"0:0","w1":"1:0.0307","w2":"2:0.1398","w3":"0:0","w4":"1:0.0531"}；recent(w0+w1) 1 条 / hyp 0.0307B / mean 15.352% / win 100%
- 全池反事实：combined static n=76 / mean 25.9526% / win 55.26% / hyp 3.9448B；Δ vs exec static：mean 0.11pt / win +2.48pt / hyp +0.2237B；recent combined n=25 hyp 0.0867B
- loser 反证：ret300<0 0 条 / ≤−20% 0 条 / min600≤−30% 0 条；worst: Cheegyu 15.35%、ISO13133 26.56%、羊毛 32.85%
- 风险 flags：
  - 样本极薄：仅 4 信号/3 票（羊毛 w2 2 信号、ISO13133 w4、Cheegyu w1），recent(w0+w1) 仅 1 信号 +0.0307；无 permutation p
  - 阈值空档窄（0.19984–0.21449 宽 0.01465）：邻阈 0.19 即纳入 羊皇帝 w1 −6.68，阈值稳定性一般
  - anti_cheat 放宽：被释放票仍满足 share≥60% ∧ cross≥2（原数卖回高、跨地址配对≥2），只是笔均从 ≤30% 放宽到 ≤20% 市场笔均；需 A/B 核对是否误放刷单票
  - 静态 ret300 代理非引擎实际 ROI；w0/w3 无释放样本，证据集中在 w1/w2/w4；须 skeptic pre_ab + 全局五窗 A/B；与 A2-HHR-0237-1 互斥

## 4. 触发判据 13 子句（全部 keep，不改触发腿）

| 子句 | HHR 量化 | 近阈 | 其他类型 near-miss | verdict |
|---|---|---:|---:|---|
| `tokenAgeSec >= 180` | tokenAgeSec(min 180.25 med 441.85 max 123641.75) | 94 | 0 | keep |
| `minMcap180s >= 10` | minMcap180s(min 10.000125321591405 med 12.083 max 23.342312920999998) | 753 | 0 | keep |
| `relTrades180s >= 6` | relTrades180s(min 6 med 77 max 928) | 69 | 0 | keep |
| `marketCap <= 25` | marketCap(min 10.17243589390747 med 16.403 max 24.997876238376403) | 249 | 0 | keep |
| `holdersExDust >= 15` | holdersExDust(min 15 med 37 max 109) | 78 | 0 | keep |
| `(famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)` | famousLifetimeBuyN(min 0 med 1 max 12) smartLifetimeBuyN(min 0 med 1 max 13) | — | 0 | keep |
| `firstBlockBuySupplyPct < 29` | firstBlockBuySupplyPct(min 0 med 7.632 max 28.596) | 26 | 0 | keep |
| `(maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR postSweepMedBlockBuyBnb IS NULL)` | maxBlockBuyWallets(min 2 med 7 max 29) maxBlockBuyCircPct(min 0 med 10.2 max 62.6) postSweepMedBlockBuyBnb(min 0.001 med 0.0795 max 1.3851) | — | 0 | keep |
| `actTotalBnb30s <= 4.5` | actTotalBnb30s(min 0 med 1.0832 max 4.498632658934949) | 80 | 2 | keep |
| `anchorTickIsBuy == 1` | anchorTickIsBuy(min 1 med 1 max 1) | — | 0 | keep |
| `chg5Pct >= 0` | chg5Pct(min 0 med 5.21 max 76.56) | 310 | 0 | keep |
| `(fallLegSec < 15 OR fallLegSec IS NULL)` | fallLegSec(min 0 med 0 max 0) | — | 0 | keep |
| `riseLegAmplPct >= 7` | riseLegAmplPct(min 7 med 11.43 max 242.53) | 300 | 0 | keep |

## 5. 全因子放宽/误伤评估（41 条，覆盖触发 16 键 + 门臂条件 27 键，marketCap 共享）

| 因子 | 角色 | verdict | 关键证据/理由 |
|---|---|---|---|
| `postPeakLiqPct` | high_hold_peak_dry <= 8 | **keep** | 放宽（降 ppl 上限）方向：8→5（G-P-20261220-4）与豁免 (4,8]（GD-P-1）五窗 A/B 已 reject；8→6 无 recent 释放（w0/w1 n=0）；ppl<=2 释放 36 条中 35 条与已否证 ath>=300 释放集重合且重叠 夯（已成交 top5 token），recent w1 hyp +0.0105。无新机制/新窗证据 → keep。 |
| `athVsLaunchPct` | high_hold_peak_dry >= 100 | **keep** | ath>=200/300/400/500 均释放 夯 0xecc4（已成交 top5）+ SOMA 簇；ath>=300 即 T436 G3 P-20261221-hhr-relax-1 五窗 A/B reject（HHR ROI −5.83pt / recent −0.46pt）；ath>=150 释放 25 条 hyp +0.410 但 ex-top2 token 仅 +0.046、w1 −0.026 且上轮 0018Z 同阈值为负（符号翻转）。keep。 |
| `relTrades60s` | high_hold_peak_dry <= 25 | **keep** | 放宽降上限释放集 ex-top2 token 仅 +0.029~+0.083（夯/SOMA 主导）；recent w1 除 <=20 外弱；与已否证的 peak_dry 同簇，不稳健 → keep。 |
| `maxTickGapSec` | high_hold_long_gap >= 300 | **keep** | long_gap sole=0（169 命中全 multi）→ 任何阈值放宽释放 0；keep。 |
| `secSinceLastLongTickGap` | high_hold_long_gap < 600 | **keep** | sole=0 → 释放 0；keep。 |
| `chg60Pct` | high_hold_60s_band <0 OR >15 | **keep** | 上沿 15→18..40 全负（ex-top2 token −0.15~−0.24，GD-IP-5 已否决）；下沿 -2 仅 7 条 ex-top2 −0.065；拆分支/整臂放宽 ex-top2 −0.43~−0.51；keep。 |
| `priceVsMean180Pct` | high_hold_mean180_premium > 12 | **keep** | 全部放宽选项 ex-top2 token 负（−0.267~−0.589），recent 负/薄；keep。 |
| `exactRoundTripSellSharePct` | high_hold_thin_roundtrip >= 60 | **keep** | share>=80 释放 6 条 hyp +0.190 ex-top2 token +0.050 但 recent 3 条 hyp 仅 +0.0066（w1 −0.019）、样本薄且与已提 cross 候选同臂；其余阈值 ex-top2 负/近零；不主推，keep（backlog 备选）。 |
| `crossWalletExactSellCount` | high_hold_thin_roundtrip >= 2 | **loosen_threshold** | cross>=7（自然空档 5–9）释放 11 信号/9 票 hyp +0.3192、all-window 5/5 正、ex-top2 token +0.0924、recent 5 条 +0.0743 win 60%、邻阈 5/10 均正；top5/big 0；→ A2-HHR-0237-1 候选（披露 overlapExec 3 票与 PUNCH 亏损）。 |
| `actAvgTradeBnb` | high_hold_thin_roundtrip ratio=actAvgTradeBnb/marketAvgTradeBnb10m <= 0.3 | **needs_evidence** | ratio<=0.20 释放 4 信号/3 票 hyp +0.2236、win 100%、recent 1 条 +0.0307、ex-top2 token +0.0307、无 overlapExec/无亏损，但样本极薄且阈值空档仅 0.0147（0.1998→0.2145）→ 作为 A2-HHR-0237-2 备选候选 disclose 薄样本（不主推）。 |
| `marketAvgTradeBnb10m` | high_hold_thin_roundtrip ratio 分母 | **keep** | 仅作分母参与 ratio；阈值已合并于 actAvgTradeBnb 条目评估；不改分母口径（全市场 10 分钟笔均稳定基线）。 |
| `marketCap` | trigger <=25；high_hold_thin_turnover >=12；high_hold_near_peak_high_cap >=20；high_hold_launch_mcap_dump 派生 launchMarketCapBnb>25（分子） | **keep** | trigger 端 keep（触发是触发）；thin_turnover mc 放宽全部 ex-top2 token 负（−0.033~−0.129）；near_peak mc 放宽 mcap≥21/22 释放均值 −30.7%/−18.9%；launch_mcap 派生放宽 sole=0；keep。 |
| `actTotalBnb60s` | high_hold_thin_turnover ratio=actTotalBnb60s/marketCap <0.03 | **keep** | 各放宽阈值 ex-top2 token 全负（−0.0246~−0.0856），仅 ratio<0.01 recent 薄正；整体 sole 13 ex-top2 −0.129；keep。 |
| `priceMa60SlopePct` | high_hold_ma60_deep_fall < -15 | **keep** | sole=0 → 任何放宽释放 0；GD-P-2 (-20,-15] 已五窗 A/B reject；keep。 |
| `mcapFromPeakPct` | high_hold_near_peak_high_cap <=20 | **keep** | 放宽（降上限）释放 1~6 条全部负（hyp −0.009~−0.226）；keep。 |
| `holdersAtHigh / holdersNow / delta / growthPct` | high_hold_holder_shrink 门层快照推导 (now-high<=-5) OR (growth<=-10%) | **keep** | GD-IP-3 已否决维持；本轮 sole 9 hyp −0.110、ex-top2 −0.160、recent sole=0；放宽仅 growth<=-15 释放 5 条（全 w2 hyp +0.042）或负，不稳健 → keep。 |
| `maxTickGapAfter20TradesSec` | high_hold_gap90 >90 | **keep** | gap>120 负；150/180 ex-top2 −0.144；240/300 ex-top2 −0.146/−0.138、recent 负；G-P-20261220-3（90→180）旧候选本轮被否定；keep。 |
| `famousLifetimeBuyBnb` | high_hold_gap90 <1.0（trigger 的 famousLifetimeBuyN 为独立键，见 trigger 条目） | **keep** | famous 放宽释放 1–8 条 hyp 近零/负（ex-top2 −0.130~−0.139）；drop prominent clause 释放 0（所有 gap90 命中均 famous<1）；keep。 |
| `firstPrice / currentPrice` | high_hold_launch_mcap_dump 派生 launchMarketCapBnb = marketCap*firstPrice/currentPrice | **keep** | sole=0 → 释放 0；阈值放宽无反事实样本；keep。 |
| `earlyReturn` | high_hold_launch_mcap_dump <0 | **keep** | sole=0 → 释放 0；keep。 |
| `buyCountRatioPct` | high_hold_sell_tick_heavy <=56.71 | **keep** | sole 13 hyp −0.112、ex-top2 −0.161、recent sole 2 win 0；T432 P1 已五窗 A/B 正向落定；keep。 |
| `actTotalBnb90s` | high_hold_act90_heavy >=6.7491 | **keep** | sole 4 条由我们 0x2a80 +404.62% 单信号驱动，ex-top2 −0.107；放宽释放 2–4 条 ex-top2 全负；T432 P2 已五窗 A/B 正向落定；keep。 |
| `anchor15sMaxBuyBnb` | high_hold_anchor_whale_buy >=0.2943 | **keep** | sole 14 hyp −0.252、ex-top2 −0.404、recent sole 4 hyp −0.099；全部放宽 ex-top2 负（−0.238~−0.404）；T433 P-10 已五窗 A/B 正向落定；keep。 |
| `tradesNetBuyRatioLongWin` | high_hold_net_buy_negative <=0 | **keep** | sole 14 hyp −0.365、mean −13.03%、win 28.57%、ex-top2 −0.509、recent sole 4 hyp −0.062；所有放宽阈值 ex-top2 负（−0.014~−0.509）；T436 G1 刚正向落定；keep。 |
| `exactEqualBlockMaxWallets` | BP 隐式 stuffing_gate >=8 | **keep** | BP 隐式门（非 factorCheckArmActivate）；audit 无 tf 值无法做阈值扫；命中 157 条静态负（hyp −0.271/win 35.67%），sole 仅 1 条（老吴 w3 +53.04% max600?）；按契约不改 BP 隐式门 → keep。 |
| `tokenAgeSec` | trigger tokenAgeSec >= 180 | **keep** | HHR 全部信号 tokenAgeSec>=180.25（min=180.25，p10=225.3，median=441.85，max=123641.75），近阈（180~198）94 条；审计宇宙无零信号反事实；放宽会改变分类/preFilter 区间并集（红线 14）→ keep。 |
| `minMcap180s` | trigger minMcap180s >= 10 | **keep** | HHR min=10.0001，p10=10.2356，median=12.083，max=23.34；近阈（10~11）753 条；放宽纳入更低市值票但无零信号/引擎证据 → keep。 |
| `relTrades180s` | trigger relTrades180s >= 6 | **keep** | HHR min=6，p10=13，median=77，p90=237；近阈（6~6.6）69 条；放宽为 4 会纳入 180s 内成交过少的票（与高活跃核心背离）→ keep。 |
| `marketCap (trigger)` | trigger marketCap <= 25 | **keep** | HHR 值域 10.17–24.9979（p10=12.07 median=16.40 p90=22.55）；上沿放宽 25→30 纳入首段涨幅>150% 票，无零信号证据；keep。 |
| `holdersExDust` | trigger holdersExDust >= 15 | **keep** | HHR min=15，p10=21，median=37，p90=58，max=109；近阈（15~16）78 条；放宽至 12/10 无零信号回放 → keep。 |
| `famousLifetimeBuyN` | trigger famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1 | **keep** | HHR 值域 0–12（p50=1）；该 OR 臂=类型核心过滤（拉盘后有 famous 或聪明钱参与）；放宽为 0 容忍会纳入无知名钱包承接票且无零信号证据 → keep。 |
| `smartLifetimeBuyN` | trigger smartLifetimeBuyN >= 1 OR famousLifetimeBuyN >= 1 | **keep** | 同 famous OR 臂；HHR 值域 0–13；无零信号检测 → keep。 |
| `firstBlockBuySupplyPct` | trigger firstBlockBuySupplyPct < 29 | **keep** | HHR max=28.596（<29），p90=16.70，median=7.63；近阈（26.1~29）26 条；放宽至 35/40 与 T317 续三首块扫筹拦截理念冲突 → keep。 |
| `maxBlockBuyWallets` | trigger maxBlockBuyWallets < 15 OR maxBlockBuyCircPct < 50 OR postSweepMedBlockBuyBnb > 0.027 OR IS NULL | **keep** | HHR max=29、p90=11；四臂 OR 放宽任一都会纳入扫筹块形态；无零信号证据；keep。 |
| `maxBlockBuyCircPct` | trigger 扫筹 OR 四臂之一 < 50 | **keep** | HHR max=62.6、p90=27.8；同上 OR 复合子句；keep。 |
| `postSweepMedBlockBuyBnb` | trigger 扫筹 OR 四臂之一 >0.027 OR NULL | **keep** | HHR n=2371（40 条 null 走 IS NULL 放行）、min=0.001、median=0.0795、p90=0.188；放宽阈值 >0.027→更高会纳入小单托价票；无零信号证据；keep。 |
| `actTotalBnb30s` | trigger actTotalBnb30s <= 4.5 | **keep** | HHR min=0，p10=0.1536，median=1.083，p90=3.169，max=4.4986；上沿放宽 30s 成交额（<4.5→5.5/6）其他类型 near-miss 2 条（审计唯二 12/13 子句满足者）；无零信号全池证据 → keep。 |
| `anchorTickIsBuy` | trigger anchorTickIsBuy == 1 | **keep** | HHR 全部 2411 条 anchorTickIsBuy=1（0 条违反）；放宽无实际含义且会纳入买点最新笔为卖出的票（T291 已定义）→ keep。 |
| `chg5Pct` | trigger chg5Pct >= 0 | **keep** | HHR min=0，p10=0.33，median=5.21，p90=13；近阈（0~0.5）310 条；放宽至 -2/-5 纳入 5 秒仍下跌票（与「买点不能是暴跌中」冲突）→ keep。 |
| `fallLegSec` | trigger fallLegSec < 15 OR fallLegSec IS NULL | **keep** | HHR 内 2387 条非 null 全为 0（max=0），27 条 null 走 IS NULL 放行；该子句实际恒满足，放宽无意义 → keep。 |
| `riseLegAmplPct` | trigger riseLegAmplPct >= 7 | **keep** | HHR min=7，p10=7.54，median=11.43，p90=31.4，max=242.53；近阈（7~7.7）300 条；T419 刚落的下界，放宽 7→5/4 会纳入弱上涨腿且改变触发/分类 → keep。 |

## 6. 已否证方向/台账交叉核查

- **T106**（主腿删 top2/top1 集中度两门 + 短窗净买 40→20）：与本轮 HHR 无直接重复；HHR 门臂不涉及集中度键（holdersExDust 仅在触发层且不改）
- **T313 续二十三**（做市币卖出侧三项否证（快止损/捆绑离场不适用/落袋与止损豁免））：卖侧结论，与 HHR 买侧门臂无关
- **T315**（early_liquidity_entry 等类型停用）：类型删除；不涉及 HHR 现行门臂（本轮不改类型/触发）
- **T368**（mm shape-lost exempt 已回滚）：做市臂豁免回滚；与 HHR 无关
- **T384**（停用 mm_pure_pair_share / mm_famous_heavy）：做市臂停用；与 HHR 无关
- **T432**（HHR 落定 sell_tick_heavy(P1)/act90_heavy(P2) 与 regular 两臂；G-P-20261220-1/2/3 金狗提案）：sell_tick_heavy/act90_heavy 已 A/B 正向，本轮 sole 负 → keep；G-P-20261220-2 peak_dry 8→6 本轮无 recent 释放、G-P-20261220-3 gap90 90→180 本轮 ex-top2 token −0.144 recent 负 → 不重提
- **T433**（combo-cross-type P-7/P-8/P-10（HHR anchor_whale_buy））：anchor_whale_buy 已五窗 A/B 正向（HHR +5.44pt）→ 本轮 keep
- **T436**（loop-20261221-0018Z：G1 net_buy_negative landed；G3 peak_dry ath 100→300 land_rejected；G2 early-2 待裁定；P-20261221-hhr-3 tightening backlog）：G1 = 当前新臂（本轮首审 keep）；G3 引擎 A/B reject → 本轮 peak_dry 一切放宽（尤其 ath>=200/300/400 与 ppl<=2 同簇）不重提
- **G-P-20261220-4**（high_hold_peak_dry ppl 8→5 五窗 A/B reject）：本轮 ppl<=5/4/2 同方向且 ppl<=2 与已否证 ath>=300 集 35/36 重合 → reject
- **GD-P-1 / GD-P-2 / GD-IP-3 / GD-IP-5**（peak_dry (4,8] 豁免 reject / ma60 (-20,-15] 豁免 reject / holder_shrink 维持 / 60s_band 上沿维持）：本轮逐一同向复核（peak_dry ppl / ma60 sole0 / holder_shrink 负 / 60s_band ex-top2 负）→ 不重提
- **P-20261221-hhr-3 / P-20261220-13**（HHR 收紧方向 backlog（slow_rise_leg / top2_holder_thin））：属 A1 收紧子流程，不在 A2 范围内；本轮不重复
- **P-20261221-hhr-relax-1 上轮 A2-HHR-2/3**（上轮 0018Z findings 的 thin_roundtrip A2-HHR-2(cross 2→7)/A2-HHR-3(share 60→80) 未立 proposal、未进 A/B、台账无拒绝记录）：本轮以新基线 PT288/FP146 + 新臂 net_buy_negative + 新锚 02:00Z 复核：cross 2→7 仍正（sole 14→释放 11，hyp +0.3192/ex-top2 +0.0924/recent +0.0743）→ 立 A2-HHR-0237-1；share 60→80 recent 弱→backlog；新增 ratio 0.30→0.20 备选 A2-HHR-0237-2

## 7. 风险与口径披露

- 正式候选 2 条均在同臂 high_hold_thin_roundtrip，且互斥（只应择一进入 skeptic/AB）：A2-HHR-0237-1 cross 2→7 为主推（自然空档 5–9、11 信号），A2-HHR-0237-2 avgTradeRatio 0.30→0.20 为备选（4 信号、无 overlapExec/无亏损但样本薄）。
- 全池反事实基线：HHR 2411 信号（2339 被拦 hyp −7.0462 mean −1.51% win 38.73%；72 成交实际 ROI 30.29%/+4.3612B/win 59.72%，静态 exec hyp 3.7211B mean 25.84% win 52.78%）；A2-HHR-0237-1 combined static n 83 mean 24.34% win 55.42% hyp 4.0404B（exec static 稀释 mean −1.50pt、win +2.64pt、hyp +0.3192B）；recent combined n 29 hyp 0.1303B（exec static recent 0.056B）。
- A2-HHR-0237-1 的 releasedHyp 中 3 信号/3 票（富贵羊/羊羴羴/4）与已成交 HHR 同 token（被拦信号早于成交信号 30s~2.7min）；剔除后新 token 8 信号 hyp +0.2057B ex-top2 token −0.0212、recent 3 信号 +0.0043 win33%；A/B 须重点核对同 token 提前额外买入与 top2 依赖。
- A2-HHR-0237-2 全 4 信号均为正（无 loser/无 overlapExec），但仅 3 token、recent 仅 1 信号，阈值空档窄 0.0147；如 Lead 只能推一条 thin_roundtrip 放宽，优先 cross 2→7（自然空档更宽、样本 11 信号、邻阈稳定）。
- peak_dry 虽 sole 表观正（42 条 hyp +1.796B/recent 13 条 +0.521B），但引擎 A/B 已否决 ath 100→300（本轮 ppl<=2 与它 35/36 重合、w0 由 SOMA 驱动、w1 仅 +0.0105、重叠已成交 top5 夯）→ 不产新提案；静态 hyp 正不代表引擎正，本轮再次印证（G3 静态 hyp +0.8317B 但引擎 HHR ROI −5.83pt）。
- 本分析本地只读读取 audit/analysis/注册表/台账；未改代码/策略包/注册表/台账/DB，未执行 git 写。

## 8. 经验记录（供下一轮参考）

- sole 释放集去重必须叠加「与已成交 token 重叠」检查：本轮 thin_roundtrip cross>=7 的 3 条释放信号在同一 token 的已成交信号前 30s~2.7min，剔除后 ex-top2 token 转负（−0.0212）→ 静态 hyp 正里面有同 token 增量水分；A/B 前必须披露。
- 引擎 A/B 已否决方向的同簇放宽（peak_dry ath>=300 被 G3 否证，ppl<=2 与它 35/36 重合且都释放已成交 top5 夯）不应因新窗口静态 hyp 升高就重提；静态 hyp 高（1.95B）在引擎只体现 HHR ROI −5.83pt。
- 自然空档 + 邻阈稳定仍是最可辩护的放宽依据：thin_roundtrip cross 值 [2,2,2,3,3,3,3,3,4,4,5,9,23,98]，空档 5–9 使阈值 6–9 等价，邻阈 5/10 均正；ratio 0.20 虽全胜但空档仅 0.0147 且 4 信号，只能作备选。
- 全因子覆盖要把触发因子与门臂因子分开评：触发因子在「已触发信号」审计宇宙无零信号反事实，按触发是触发 keep；门臂因子须逐阈值扫 sole 释放集 + ex-top2 token + 逐窗 recent + loser/右尾。

---
- 数据：`strategy-loop-runs/loop-20261221-0237Z/findings/pointtype-injury-high_hold_retail.json`（gateInjuryReview 16 / triggerConditionReview 13 / factorRelaxReview 41 / candidates 2 / improvementIdeas 46）
