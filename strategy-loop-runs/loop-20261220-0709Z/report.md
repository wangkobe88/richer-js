# strategy-loop 每日策略研究闭环报告 — loop-20261220-0709Z

## 0. 本轮元信息

- **runId**：`loop-20261220-0709Z`
- **模式**：`propose` 试跑（初版只分析和出方案；后按用户指示对 GD-IP-1/GD-IP-2 立项 GD-P-1/GD-P-2，在独立分支实现并完成五窗引擎 A/B，均被 post_ab skeptic `reject` → **不落**；未合并 main、未 push main、未部署、未动实盘）
- **入口**：`golden-dog`（复用既有五窗基线 T430，主会话另补充派发 4 个弱类型分析）
- **anchor**：`2026-12-20T01:30:00Z`（固定五窗）
- **五窗**：
  - `w0` 2026-12-18T01:30:00Z ~ 2026-12-20T01:30:00Z（最新，近期主判据）
  - `w1` 2026-12-16T01:30:00Z ~ 2026-12-18T01:30:00Z（次新，近期主判据）
  - `w2` 2026-12-14T01:30:00Z ~ 2026-12-16T01:30:00Z
  - `w3` 2026-12-12T01:30:00Z ~ 2026-12-14T01:30:00Z
  - `w4` 2026-12-10T01:30:00Z ~ 2026-12-12T01:30:00Z
- **代码提交**：`d7196cebc3f4f5a34882d573b283c0b8443c8ba8`（插件 0.2.1 + 近期窗口优先；引擎与 T430 提交 `10a0ea60` 相同，仅插件/文档差异）
- **182 工作树**：`/home/ubuntu/richer-js-loop`
- **版本**：`PT281` / `FP141` / `SPT6` / 主包 `trading-standard-v1 v175`
- **实验激活类型（8 类）**：`normal`、`high_hold_retail`、`mm_early_confirm`、`market_maker_late_pit`、`market_maker_rhythm_pit`、`market_maker_regular_pit`、`mm_early_organic_momentum`、`high_momentum_cool_turnover`
- **基线实验 id（t430-w0..w4，复用既有回测）**：
  - w0 `8869112d-0319-40f3-b706-725b6d20efc8`
  - w1 `8c2119e7-83e9-45f2-ba67-17f4c8059fb9`
  - w2 `a53a4a19-6342-46c2-8963-378b6ca59720`
  - w3 `54746e4d-de26-417d-ad90-e57344d77dfe`
  - w4 `e223c95f-72ba-479e-a38d-22e04827d497`
- **候选分支（未合并/未部署）**：`loop/loop-20261220-0709Z/GD-P-1`（commit `c46172e3046fae7b9b6cc60d4d39c118290ccada`，FP142/PT282）、`loop/loop-20261220-0709Z/GD-P-2`（commit `e45a878108036b44cc47ed54f60f837e1fa6970d`，FP142/PT282）
- **迭代归档目录**：`strategy-loop-runs/loop-20261220-0709Z/`（项目目录下进 git，保存本轮全部中间数据与最终报告；本轮临时工作目录原 `strategy-loop-runs/loop-20261220-0709Z/` 已同步归档）
- **运行备注**：本轮插件 agents 在当前会话未重载（会话启动早于插件更新），分析/审查均由 general-purpose worker 按插件 `agents/` 定义执行；产物契约与阶段流程不变。本轮末已按用户 2026-12-20 指示将监督员升级为 **团队 Lead (`loop-lead`)**（监控进展/唤起协调 Agent/Boss 汇报）并新建迭代归档目录 `strategy-loop-runs/`（插件 v0.2.6）。

---

## 1. 五窗基线（近期窗口优先）

### 1.1 近期窗口（w0 / w1，主判据）

**recent 聚合（w0 + w1 合计）**：188 回合 / 62 胜 / **胜率 32.98%** / **ROI 4.79%**（净额 +1.8025 B，成本 37.6 B）。

| 窗口 | 回合 | 胜 | 胜率 | ROI | 净额（成本） | 中位 ROI | 均值赢 / 均值亏 |
|---|---|---|---|---|---|---|---|
| w0（12-18~12-20） | 92 | 28 | 30.43% | 0.28% | +0.0513 B（18.4 B） | −10.93% | +45.97% / −19.71% |
| w1（12-16~12-18） | 96 | 34 | 35.42% | 9.12% | +1.7512 B（19.2 B） | −7.58% | +60.55% / −19.08% |
| **recent 聚合** | **188** | **62** | **32.98%** | **4.79%** | **+1.8025 B（37.6 B）** | —（逐窗中位见上） | 逐窗均值赢 45.97% / 60.55% |

**近期解读（先机制后数据）**：w0/w1 处于退潮期——胜率与 ROI 均明显低于 w2~w4，且盈利票均值被压缩到 +45.97% / +60.55%（总体 +73.88%），即**缺少毕业右尾**；各弱类型分析（HHR / early / regular）均把「退潮期无毕业大右尾」列作近期弱化主因，属于市场 regime 与买点结构叠加，而非单一代码缺陷。上述为 `analysis.json` 事实，本轮未派发宏观归因 agent（见 §2.3 可比性提醒）。

### 1.2 总体与旧窗（稳健性背景）

| 窗口 | 回合 | 胜 | 胜率 | ROI | 净额（成本） | 中位 ROI | 均值赢 / 均值亏 |
|---|---|---|---|---|---|---|---|
| w2（12-14~12-16） | 152 | 70 | 46.05% | 22.27% | +6.7709 B（30.4 B） | −4.84% | +73.28% / −21.27% |
| w3（12-12~12-14） | 123 | 50 | 40.65% | 17.44% | +4.2901 B（24.6 B） | −5.21% | +71.85% / −19.83% |
| w4（12-10~12-12） | 107 | 44 | 41.12% | 32.61% | +6.9784 B（21.4 B） | −5.52% | +105.22% / −18.10% |
| **总体** | **570** | **226** | **39.65%** | **17.41%** | **+19.8420 B（114.0 B）** | **−6.71%** | **+73.88% / −19.70%** |

> 提醒：总体 ROI 17.41% 由旧窗 w2~w4 抬升；**近期主判据为 4.79%**，不得用旧窗好数字掩盖 w0/w1 退化。

### 1.3 分 pointType（含 recent，按近期 ROI 升序 / 弱类型在前）

| 类型 | recent n | recent 胜率 | recent ROI（净额） | 总体 n | 总体胜率 | 总体 ROI（净额） | w0 ROI | w1 ROI | w2 ROI | w3 ROI | w4 ROI |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `market_maker_late_pit` | 7（薄） | 14.29% | −5.00%（−0.0701 B） | 26 | 50.00% | 38.72%（+2.0132 B） | −23.51% | +19.66% | +46.11% | +81.80% | +21.83% |
| `mm_early_confirm` | 51 | 23.53% | −4.96%（−0.5056 B） | 157 | 32.48% | 16.78%（+5.2701 B） | −9.34% | +0.83% | +40.20% | +14.29% | +35.69% |
| `high_hold_retail` | 39 | 38.46% | −1.40%（−0.1092 B） | 141 | 46.10% | 15.73%（+4.4364 B） | −3.79% | +0.45% | +7.57% | +19.99% | +35.69% |
| `market_maker_regular_pit` | 39 | 25.64% | +1.44%（+0.1119 B） | 107 | 31.78% | 9.85%（+2.1068 B） | −3.76% | +6.37% | +16.08% | +13.51% | +13.60% |
| `market_maker_rhythm_pit` | 3（薄） | 33.33% | +2.94%（+0.0177 B） | 7 | 42.86% | 33.46%（+0.4684 B） | −19.52% | +47.87% | +136.70% | −24.01% | —（无回合） |
| `high_momentum_cool_turnover` | 7（薄） | 57.14% | +21.60%（+0.3024 B） | 33 | 51.52% | 30.63%（+2.0219 B） | +24.84% | +17.29% | +22.31% | +26.09% | +59.03% |
| `mm_early_organic_momentum` | 42 | 45.24% | +24.47%（+2.0553 B） | 99 | 43.43% | 17.80%（+3.5252 B） | +27.43% | +22.46% | +7.45% | +1.31% | +31.46% |

> `normal` 无成交回合（未列）。`market_maker_late_pit`（n=26 / recent 7）、`market_maker_rhythm_pit`（n=7 / recent 3）、`high_momentum_cool_turnover`（n=33 / recent 7）标薄样本，任何静态 ΔROI 不能单独支撑 A/B。

### 1.4 漏斗与对账（五窗全 0）

| 窗口 | 总 BUY 信号 | 已成交 BUY 信号 | executedRows | 未匹配 BUY 成交 | 未匹配回合 | reconcile（maxOfficialDiff / mismatchTokens / officialErrors） |
|---|---|---|---|---|---|---|
| w0 | 839 | 92 | 92 | 0 | 0 | 0 / 0 / 0 |
| w1 | 1061 | 96 | 96 | 0 | 0 | 0 / 0 / 0 |
| w2 | 1569 | 152 | 152 | 0 | 0 | 0 / 0 / 0 |
| w3 | 1148 | 123 | 123 | 0 | 0 | 0 / 0 / 0 |
| w4 | 1087 | 107 | 107 | 0 | 0 | 0 / 0 / 0 |

### 1.5 右尾与 top5 集中度（总体口径）

- top5 合计净额 **3.7581 B**，占总体净额 **18.94%**；bigWinner（≥100% 回合）数量 **57**。
- `graduatedProxyNetBnb = null`（本版 analysis 未计算毕业回合代理净额；毕业误伤须在 A/B / 卖侧脚本补核）。

| # | token | 类型 | 窗口 | 净额 | ROI |
|---|---|---|---|---|---|
| 1 | `0x33d268b028b450d9570ec7c073216f0befac7777` | `mm_early_confirm` | w2 | +0.8059 B | +402.96% |
| 2 | `0x79404b07254bebcdd4a2a67ab7b3a959d12f7777` | `mm_early_confirm` | w4 | +0.7998 B | +399.90% |
| 3 | `0x1dcf03f4faa52a3a2e602fdbb9d21c2d0cd37777` | `high_hold_retail` | w4 | +0.7429 B | +371.44% |
| 4 | `0x72427f7d4e3a284859df6f3f0c4209a393eb7777` | `mm_early_confirm` | w3 | +0.7094 B | +354.72% |
| 5 | `0xf1968bea106e7f7411994fe00e37de08af747777` | `high_hold_retail` | w4 | +0.7001 B | +350.05% |

> top5 全部落在 w2~w4；w0/w1 无 top5 贡献，与「近期缺毕业右尾」一致。

---

## 2. 健康检查

### 2.1 weakPointTypes（近期窗口优先触发）

本轮 4 个弱类型（`weakPointTypes` 按近期 ROI 排序）：

| 类型 | 总体 n / 胜率 / ROI | recent n / 胜率 / ROI | 理由 | 分析结论 |
|---|---|---|---|---|
| `market_maker_late_pit` | 26 / 50.00% / 38.72% | 7 / 14.29% / −5.00% | recent ROI −5 < 15；recent 胜率 14.29% < 30 | 薄样本观察；候选 `reboundFromLow5sPct<=14.58` 仅观察不立项 |
| `mm_early_confirm` | 157 / 32.48% / 16.78% | 51 / 23.53% / −4.96% | recent ROI −4.96 < 15；recent 胜率 23.53% < 30 | **0 候选**（25 条扫描候选全部排除，与 T427 一致） |
| `high_hold_retail` | 141 / 46.10% / 15.73% | 39 / 38.46% / −1.40% | recent ROI −1.4 < 15 | 2 候选：P-20261220-1（skeptic revise）、`high_hold_act90_heavy`（未提案入 backlog） |
| `market_maker_regular_pit` | 107 / 31.78% / 9.85% | 39 / 25.64% / +1.44% | 总体 ROI 9.85 < 15；recent ROI 1.44 < 15；recent 胜率 25.64% < 30 | 3 候选：P-20261220-2（skeptic reject）、`mm_reg_blk_net_buy_weak` / `mm_reg_post_gap_buy_thin`（未提案入 backlog） |

### 2.2 金狗漏买摘要（w0 / w1，只读 182 重跑，`--deep`）

| 窗口 | 实验 id | 总 token | 金狗 | A 已买 | B 门拒 | C 过门未成交 | D3 零信号 | D4 重放命中未成交 | deepFailures / partial |
|---|---|---|---|---|---|---|---|---|---|
| w0 | `8869112d-0319-40f3-b706-725b6d20efc8` | 17199 | 58 | 9 | 34 | 0 | 15 | 0 | 0 / false |
| w1 | `8c2119e7-83e9-45f2-ba67-17f4c8059fb9` | 20674 | 81 | 16 | 41 | 0 | 24 | 0 | 0 / false |

- **B 桶（75 只 = w0 34 + w1 41）**：全部为触发后 **FP 因子门层显式激活臂**拦截（`primaryGate=fp`）；无 AF / cheat / BP 拒；**C=0、D4=0**；无未决 `D3_OR_D4`。
- **B 信号级 primary 集中臂**：`high_hold_60s_band` 81 条（w0 42 / w1 39）、`high_hold_peak_dry` 53（25 / 28）、`mm_double_giant_block` 24（14 / 10）、`mm_early_low_exact_sell` 15（7 / 8）、`mm_notorious_holder` 13（6 / 7）、`mm_pulse_leg` 11（5 / 6）、`mm_fast_block_pull` 11（5 / 6）、`mm_heavy_sell_pressure` 10（6 / 4）。
- **B sole（单臂独占）token 面**：`high_hold_60s_band` 13 票（w0 9 / w1 4）、`high_hold_peak_dry` 8 票（4 / 4）、`mm_early_low_exact_sell` 7 票（w0 3：SPACE SHEEP / Djungelskog / APARTMENT；w1 4：BRRRRR / 量子 / 吉祥羊 / 招财猫）、`high_hold_holder_shrink` 3 票；其余单窗 ≤2。18 / 22 只 B 金狗为多臂共拦（无 sole 信号）。
- **案例地址（B）**：w0 `ANON` `0xa1496185ccd9618b35531f48a205488a5683ffff`（最高 +1390.57%，`high_hold_60s_band` 在 trigger 3 为 sole，chg60 −14.44%）；w0 `WAJ` `0xd4ff7c3292af3868c9c12077481fbb9f20acffff`（+1364.52%，`high_hold_peak_dry` 峰后流动性比 6.44%）；w1 `祥祥美美善善` `0x49966c09341957669dcd21532a3f891f3c6fffff`（+1325.37%，`high_hold_near_peak_high_cap` 等）。
- **证据等级判断**：金狗中这些门臂占比高 ≠ 应放宽整臂——skeptic / analyst 引用 T317 续八 / T403 / T424b 全信号静态与引擎证据均指向这些臂整体保护净值（如 `mm_early_low_exact_sell` 金狗 sole 7 票，但全信号池 w0+w1 sole 39 信号 / 31 票、T424b 全信号静态 hyp −1.09；`high_hold_60s_band` <0 带 hyp −0.29、`peak_dry` 0–4 区间 −0.25 / −0.11）。故本轮 `candidates=[]`。
- **D3（39 票 = w0 15 + w1 24）**：慢热低活跃 + 羊系/春晚仿盘主题（w1 17/24 羊系、g30 中位 24%、60s 钱包中位 9、71% 毕业），w0 混杂个别快拉脉冲（如 电子羊 `0x8538cdd6fd820cee7d89a39673c34f6fda007777` g30 即 +1177% 仍零信号）；既有 late-entry 候选扫描（S1–S6 / H1–H5）在 w0/w1 前向收益为负，不立项；主题/叙事层不可作链上截面因子。`马始皇 0x02eac8bca758e3f1176c7892ec5fb658ce9a7777` 按有效激活类型过滤后归 D3（未激活 P32 命中不计 D4）。
- **D4 核对**：w0 / w1 均 0；T429/T430 新类型与新臂已体现在基线，分桶与 0552Z 逐票一致（仅美祥善由待定→D3）。
- **6 条候选形态（全部不立项，入 backlog 观察）**：① `mm_early_low_exact_sell` 单臂拦早买系金狗（w0 3 票 / w1 4 票 sole）；② HHR `high_hold_60s_band` chg60<0 下跌段单臂拦（w0 7 票 / w1 有；T403 全信号负）；③ HHR 60s 带 15~25 上沿外（w0 2 票 ZGOAT / 恶魔小猫、w1 1 票 美善祥，横跨两窗仅 3 票且多臂共拦；改线须全信号静态 + 五窗 A/B）；④ `high_hold_peak_dry` sole（各 4 票，6/8 落在 0–4% 拦对区间）；⑤ D3 慢热羊系（无统一买点前判据）；⑥ 做市系保护臂共拦（sole 极少/为 0，单臂放宽基本不释放）。

### 2.2.1 金狗详细拦截原因与新形态（2026-12-20 补充，用户要求）

> 详细版（757 行）：`strategy-loop-runs/loop-20261220-0709Z/golden-dog-deep-dive.md`；结构化数据：`findings/golden-dog.json`（`goldenDogBlockDetails` 114 条、`blockingArmAssessments` 33 条、`shapeProfiles` 139 条、`newShapes` 6 条）；扫描底稿：`golden-block-w0/w1.json`、`golden-shapes-w0/w1.json`。

- **逐只金狗拦截原因**：B 桶 75 只逐只逐信号列出 pointType / legId / primaryGate / 全部拦截臂 / 条件表达式 / fire 帧因子实际值 / sole-primary；D3 39 只逐票给出零信号原因（7 条有效腿重放零命中；慢热低活跃与现有腿结构性失配）。B 桶点类型分布：high_hold_retail 165 信号、market_maker_regular_pit 80、mm_early_confirm 16、mm_early_organic_momentum 14、high_momentum_cool_turnover 4、market_maker_late_pit 3。
- **逐臂「能不能去掉 / 能不能豁免」**（33 臂：keep 29 / exempt_candidate 2 / needs_evidence 2 / remove_candidate 0；全部改动均须全信号静态复核 + 五窗引擎 A/B）：
  - `high_hold_60s_band`（`chg60Pct < 0 OR chg60Pct > 15` 拒）：keep；金狗 widest（w0 22 / w1 29 只被拦，sole 13 票），但 T317 续八五窗 A/B 正向（ROI 5.07%→9.83%）；T403 仅 15–25 上沿留复核点（金狗 3 票），不放宽。
  - `high_hold_peak_dry`（`postPeakLiqPct<=8 ∧ athVsLaunchPct>=100 ∧ relTrades60s<=25` 拒）：**exempt_candidate**；可豁免 `postPeakLiqPct ∈ (4,8]` 带（金狗 sole 4/8 落该带：CHEPE 4.14 / Devbuy 4.34 / Fsoul 5.31 / 串子 7.38），仅拦 `<=4`；须全信号静态复核 + 五窗 A/B。
  - `high_hold_ma60_deep_fall`：**exempt_candidate**；可豁免 `priceMa60SlopePct ∈ (-20,-15]`（金狗 KATAKANA −18.7 落带），仅拦 `< -20`；须 A/B。
  - `mm_early_low_exact_sell`（`exactRoundTripSellSharePct < 20` 拒）：keep；金狗 sole 7 票但全信号池 sole 39 信号/31 票、T424b 静态 hyp −1.09（w0 由 SPACE SHEEP 单票驱动），保护净值。
  - `high_hold_holder_shrink`、`mm_dev_partial_sell`：**needs_evidence**（台账静态正 negative 冲突 / 缺全信号分桶，须补审计后再判）。
  - `mm_double_giant_block`、`mm_notorious_holder`、`mm_pulse_leg`、`mm_fast_block_pull`、`mm_heavy_sell_pressure`、`mm_machine_net_buy_heavy` 等：keep（多数为多臂共拦、金狗 sole 0–1 票，单臂放宽无法释放；T424/T366/T407 等有静态/引擎依据）。
- **新形态（6 种，139 只；均不满足新 pointType 立项门槛）**：
  - `pullback_relaunch` 回调后再启动 76 只（54.7%，B46/D19/A11）：首 60s 中位约 58 笔 / 买 36 卖 14.5 / 4.79 BNB / 31 钱包；峰前最大回撤中位 ~46%、多段拉升、见顶中位 ~81min；买点前已有成熟类型覆盖，B 票属门臂误伤取舍。
  - `instant_spike` 首 2 分钟急拉见顶 24 只（峰中位 47s，5m K 线中位 1 根，时长 ~64s；首 60s 中位 141 笔 / 93.5 钱包 / +666%）。
  - `fast_ladder` 快速阶梯拉升 20 只（见顶中位 287s、峰前回撤 ~5.8%；B 桶末价较峰值中位 −83%，追高风险高）。
  - `steady_climb` 稳步爬升 10 只（见顶中位 ~28min、末价中位 −75%）；`slow_heat` 慢热低早期活跃 8 只（首 60s 中位 2.5 笔 / 2.5 钱包 / 价格几乎不动，见顶中位 ~1064s、可长尾至 18h，D3 零信号主类 6 只：火羊 `0xa453df7cb863a9422746f63c2b6fda89967a7777`、春晚不打羊 `0x25c7b164fb515490ce7fb5647b5406386cc27777` 等）；`choppy_wave` 1 只（ONE）。
  - D3 零信号 39 只（w0 15/w1 24）形态：pullback_relaunch 19 / slow_heat 6 / instant_spike 6 / steady_climb 4 / fast_ladder 4；`replayHits=[]`（有效 7 腿零命中），非未激活类型伪 D4；羊系/春晚仿盘属叙事主题层，不作链上截面因子。

### 2.3 宏观归因与可比性提醒

- 本轮 `entry=golden-dog`，**未派发** `loop-market-regime-analyst`、`loop-sell-analyst`、`loop-pointtype-designer`；`findings/market-regime.json`、`findings/sell.json`、`findings/new-pointtype-*.json` 均不存在（不编造）。
- 可比性：w0/w1 的弱化同时出现在 early / HHR / regular（三者合计占基线 405/570 回合），共同特征是「退潮期缺毕业右尾、均值赢压缩」。w0/w1 与 w2~w4 的 regime 差异未做定量归因；候选的近期 ΔROI 必须配合回合数、单票剔除与绝对 ROI 门槛看（本轮两个提案均因近期薄样本/单票依赖等问题被 skeptic 拦截）。
- 旧窗基线不可直接与新窗口 Δ 对比；本轮复用同一套 T430 五窗实验（同提交、同激活表）。

---

## 3. 候选与提案

### 3.1 本轮提案名单与裁决总览

主会话从 6 个 analyst 候选中选 2 个送 pre_ab（`P-20261220-1`、`P-20261220-2`），均被 skeptic 判 `skeptic_rejected`：

| 提案 | 目标类型 | 显式臂（条件） | 来源分析师优先级 | skeptic verdict | 状态 |
|---|---|---|---|---|---|
| `P-20261220-1` | `high_hold_retail` | `high_hold_sell_tick_heavy`（`buyCountRatioPct <= 56.71` 拒） | secondary_candidate | **revise**（5 项必改） | `skeptic_rejected`（待修改后可复核） |
| `P-20261220-2` | `market_maker_regular_pit` | `mm_reg_act15s_overheated`（`actTotalBnb15s >= 3.9669` 拒） | primary_candidate_recent | **reject** | `skeptic_rejected`（否决） |

> 备注：HHR 分析师排序第一的候选为 `high_hold_act90_heavy`（未提案）；主会话选择了零右尾误伤的 `high_hold_sell_tick_heavy` 送审。两提案卡见 `proposals/P-20261220-1.md`、`proposals/P-20261220-2.md`。

### 3.2 P-20261220-1（HHR `high_hold_sell_tick_heavy`）— skeptic revise

- **机制（原提案，已被 skeptic 指出口径错误）**：原提案称 `buyCountRatioPct`（全量 tick 买笔数占比）≤56.71% 代表「卖单笔数多于买单笔数、高位盘口卖压主导」。
- **skeptic 更正口径**：`buyCountRatioPct = state.buyCount / state.tradeCount × 100`（`processTick` 顶部无条件累计，全生命周期 tick 计数比，toFixed(2)）；≤56.71% 时买单笔数仍占约 56.7%、卖单约 43.3%，**并非卖单多于买单**，也**不是近窗/横盘比**；提案机制须按真实口径重写并补分布分位与命中票形态。
- **静态证据（in-sample，`analysis.json`；HHR n=141 / 270 键 / 44,722 掩码）**：

| 口径 | n | 胜率 | ROI（净额） | 成本 |
|---|---|---|---|---|
| 总体 DROP（≤56.71） | 28 | 35.71% | −6.80%（−0.3805 B） | 5.6 B |
| 总体 KEEP（>56.71） | 113 | 48.67% | +21.31%（+4.8169 B） | 22.6 B |
| recent 基线（w0+w1） | 39 | 38.46% | −1.40%（−0.1092 B） | 7.8 B |
| recent DROP | 7 | 14.29% | −15.81%（−0.2214 B） | 1.4 B |
| recent KEEP | 32 | 43.75% | +1.75%（+0.1122 B） | 6.4 B |

- 总体 ΔROI（KEEP−baseline）5.58pt；4/5 窗 DROP 为负；top5Drop=0、bigWinnerDrop=0；`permutationP=0.0033`（候选级 300 次置换地板值，未做全族 max-stat 校准）。

| 窗口 | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | 当窗基线 ROI |
|---|---|---|---|---|---|
| w0 | 1 | 0% | −11.26% | −0.0225 B | −3.79% |
| w1 | 6 | 16.67% | −16.57% | −0.1989 B | +0.45% |
| w2 | 10 | 70.00% | +3.38% | +0.0676 B | +7.57% |
| w3 | 6 | 16.67% | −9.22% | −0.1106 B | +19.99% |
| w4 | 5 | 20.00% | −11.61% | −0.1161 B | +35.69% |

- **recent 细项（skeptic 复算）**：w0 17 回合：DROP 1 / −11.26%，KEEP 16 回合 ROI −3.33%；w1 22 回合：DROP 6 / −16.57%，KEEP 16 回合 ROI +6.83%；即近期改善仅来自 w1 的 6 回合，w0 KEEP 仍为负，近期 KEEP +1.75% 低于约 7% 链上磨损。
- **skeptic flags**：`mechanism_weak`、`multiple_testing`、`recent_thin_sample`、`thin_sample`、`other:mechanism_text_mismatch`、`other:threshold_plateau_narrow`、`other:recent_improvement_only_w1`、`other:wrong_mirror_path`。
- **requiredChanges（5 项）**：
  1. 按真实口径重写机制卡（全生命周期计数比；≤56.71% 仍是买方多数；补 HHR 141 回合池内该键分布分位/是否低尾、命中票样本形态）。
  2. 补齐统计校准：明确本候选属 HHR 同池第 3 轮全空间扫描（T403 37,135 切分、T411 34,556 掩码无显著；T411 null max ΔROI 中位 +19.07pt / p95 +23.10pt，本候选 +5.58pt 低于随机最大值中位）；`permutationP=0.0033` 为 300 次地板值、非全族 max-stat，不得作显著性证据；补全族 max-stat 置换 p 或降级表述；补阈值敏感性曲线（当前平台 56.4~56.7=0.3pt；相邻 56.43 时 ΔROI 降至 5.08 / recent 2.02）。
  3. 近期窗口表述与 A/B 预注册：标注 `recent_thin_sample`（DROP 仅 7 回合，w0=1/w1=6），不得宣称近期改善成立；写明 A/B 以 w0/w1 为主判据（近期改善窗数、单窗 ROI 回落上限，近期不改善即否决），并核对 HHR 注册表 `active:false` 与基线实验显式激活的激活表一致性（仅差该臂）。
  4. 修正 `change.files`：`src/web/services/experiment_signals.js` 不存在，信号页镜像实际为 `src/web/static/js/experiment_signals.js`（并同步模板 `?v=` bump）。
  5. 补门臂归因与重叠说明：新臂追加在 `high_hold_retail.policy.factorCheckArmActivate` 末位，说明门行/metadata 可识别（primary/sole）及与既有 11 条 HHR 臂的 signal 级重叠（已核对无同键引用，`wash_wallet_cluster` 为 >80 高尾且 HHR 不激活，不共线）。
- **结论**：`skeptic_rejected`（revise）；待按 5 项 requiredChanges 修订后可重新送 pre_ab，当前不进入 A/B。

### 3.3 P-20261220-2（regular `mm_reg_act15s_overheated`）— skeptic reject

- **机制（原提案）**：普通做市币类型判据只要求 10s 成交额 `actTotalBnb >= 2.5`；若 15s 成交额已 ≥3.97 BNB，说明放量主要发生在买点前 5~15s 而非最近 10s 刚启动，买点接在短时放量急拉后的高位，此后获利盘砸出/买盘不继。
- **静态证据（in-sample，`analysis.json`；regular n=107 / 226 键 / 29,970 掩码）**：

| 口径 | n | 胜率 | ROI（净额） | 成本 |
|---|---|---|---|---|
| 总体 DROP（≥3.9669） | 68 | 26.47% | −2.22%（−0.3016 B） | 13.6 B |
| 总体 KEEP（<3.9669） | 39 | 41.03% | +30.88%（+2.4084 B） | 7.8 B |
| recent 基线（w0+w1） | 39 | 25.64% | +1.44%（+0.1119 B） | 7.8 B |
| recent DROP | 29 | 20.69% | −2.63%（−0.1525 B） | 5.8 B |
| recent KEEP | 10 | 40.00% | +13.22%（+0.2645 B） | 2.0 B |

- 总体 ΔROI 21.03pt；缩量 64%（68/107）、近期缩量 74%（29/39）；top5Drop=0、**bigWinnerDrop=1**；`permutationP=0.0066`（候选级 300 次，未做全族 max-stat）。阈值 3.9669 邻近 3.9532 / 3.9669 / 3.9885 / 3.9928 / 4.0105，无天然空档，贴近 4.0 类整数线。

| 窗口 | DROP n | DROP 胜率 | DROP ROI | DROP 净额 | 当窗基线 ROI |
|---|---|---|---|---|---|
| w0 | 13 | 15.38% | −4.77% | −0.1240 B | −3.76% |
| w1 | 16 | 25.00% | −0.89% | −0.0286 B | +6.37% |
| w2 | 16 | 37.50% | +1.24% | +0.0397 B | +16.08% |
| w3 | 9 | 22.22% | −8.29% | −0.1493 B | +13.51% |
| w4 | 14 | 28.57% | −1.41% | −0.0395 B | +13.60% |

- **skeptic 182 只读复核要点**：
  - 与 T428 重复：同五窗同键 `actTotalBnb15s` 已被判「T1 DROP≈0、只在 T2+ −5.7%、砍重触发/尾部裁剪、不建议本轮落」；本轮仅因 recent 加权×2 重新排前。
  - T1/T2+：DROP 68 回合中 **T1 DROP 38 回合 / 11 胜 / ROI +0.35%（+0.0262 B，基本无效）**，**T2+ DROP 30 回合 / 7 胜 / ROI −5.46%（−0.3278 B）**；五窗净改善 +0.3016 B 全部来自砍重触发；T1 DROP 在 w4 为 +22.63%（+0.2263 B 盈利段）、w2 仅 −0.38%。
  - 近期单票依赖：recent KEEP 仅 10 回合，+0.2645 B 全靠 BOME 一票（+0.3791 B）；剔除 BOME 后近期 KEEP 9 回合 ROI −6.37%（近期基线剔 BOME −3.52%），w0 KEEP −1.58%、w1 KEEP 剔 BOME −15.9%。
  - 右尾与阈值：阈值 3.9669 距 top1 赢家 羊来（3.9532，+0.598 B / ROI 299%）仅 0.0137 B（再降一步即砍 top1）；误伤 bigWinner 筷子（5.0817，+0.238 B / ROI 119%）；毕业回合误伤未报告（`graduationProxyNetBnb=null`）。
  - 机制口径错配：`actTotalBnb15s` 本身分辨不了「5~15s vs 最近 10s」（与 `actTotalBnb` 相关 0.82、`actTotalBnb30s` 0.84、`actTotalBnb60s` 0.76；与 `mm_heavy_sell_pressure` 同键 `blkNetBuyRatioPct` 相关 −0.64）；要测该机制需 `act15s−act10s` 或比值；且机制解释不了只在 T2+ 有效（T1 flat）。
  - 触发动力学：拦 T1 信号后同票后续信号仍可能作为 T2 成交（T2+ 更差），静态 DROP 口径可能高估收益。
  - 多重检验：29,970 掩码 / 226 键；候选级 300 次置换未做全族 max-stat；T428 同五窗 2,000 次置换 p=0.68（w0–w1 定向族 0.83）。
  - 实盘可得性：`actTotalBnb15s` 在 FA / trendFactors 快照内，但活动环写点在 wallet 段 `_applyWalletAggregation`，两阶段喂食下 fire 帧可能滞后于 sender 回查（与现有 `actTotalBnb` / `tailBuyBnb6s` 同族残余差异）。
- **skeptic flags**：`rejected_before`、`multiple_testing`、`collinearity`、`tail_dependent`、`recent_thin_sample`、`mechanism_weak`、`trigger_dynamics`、`other:volume_drop_64pct_recent_74pct`、`other:near_integer_threshold_3.9669`、`other:threshold_hugs_top_winner`、`other:t1_flat_only_t2_negative`、`other:mechanism_measure_mismatch`、`other:big_winner_mishit_1`、`other:graduation_misjury_unreported`。
- **requiredChanges**：无（verdict=reject）。
- **结论**：`skeptic_rejected`（reject）；同键若再提，须有新机制证据（如 `act15s−act10s` 或比值）、解决 T1 无效只砍重触发、单票依赖、缩量与右尾误伤。

### 3.4 未入选 / 观察 / 被排除候选（backlog，详见 `docs/strategy-loop-backlog.md`）

| 目标类型 | 候选 / 条件 | 关键静态（in-sample） | recent（w0/w1） | 未提案/排除理由 |
|---|---|---|---|---|
| `high_hold_retail` | `high_hold_act90_heavy`：`actTotalBnb90s >= 6.7491` 拒 | DROP 21 / 14.29% / −13.13%（−0.5517 B）vs KEEP 120 / 51.67% / +20.78%（+4.9880 B），ΔROI 5.05pt，4/5 窗负 | DROP 8 / 12.5% / −19.13%（−0.3062 B）vs KEEP 31 / 45.16% / +3.18%，ΔROI 4.58pt | 未送 skeptic：bigWinnerDrop=1、无置换 p（未进 topN）、w3 反号（+42.87%，仅 3 回合）、样本中等偏薄；列 backlog 观察/待复核 |
| `market_maker_regular_pit` | `mm_reg_blk_net_buy_weak`：`blkNetBuyRatioPct <= 50.59` 拒 | DROP 48 / 27.08% / −3.06%（−0.2935 B）vs KEEP 59 / 35.59% / +20.34%（+2.4004 B），ΔROI 10.49pt | DROP 21 / 19.05% / −4.25%（−0.1787 B）vs KEEP 18 / 33.33% / +8.07%，ΔROI 6.63pt | 未送 skeptic：T428 前轮已列不建议本轮落、w1/w2 DROP 净额为正值但低于基线、与 `mm_heavy_sell_pressure` 部分重叠、无置换 p、阈值 50.59 贴近 50% 均衡线；列 backlog 观察/待测 |
| `market_maker_regular_pit` | `mm_reg_post_gap_buy_thin`：`legPostGapBuyBnb <= 0.594` 且有空档证据 拒 | DROP 57 / 24.56% / −2.56%（−0.2914 B）vs KEEP 50 / 40.00% / +23.98%（+2.3983 B），ΔROI 14.13pt | DROP 20 / 15.00% / −6.48%（−0.2593 B）vs KEEP 19 / 36.84% / +9.77%，ΔROI 8.33pt | 未送 skeptic：`legPostGapBuyBnb` 默认 0 与「无空档证据」同值（须加 `legGapRatioPct` 证据门重算后再评估）、bigWinnerDrop=1、可能与 `mm_tail_quiet` 共线、无置换 p、ledger 提及上下文；列 backlog 观察（需证据门重算） |
| `market_maker_late_pit` | `mm_late_pit_no_rebound`：`reboundFromLow5sPct <= 14.58` 拒 | DROP 12 / 16.67% / −7.35%（−0.1765 B）vs KEEP 14 / 78.57% / +78.20%（+2.1897 B），ΔROI 39.48pt | DROP 5 / 0% / −23.38%（−0.2338 B）vs KEEP 2 / 50% / +40.94%，ΔROI 45.94pt | 未送 skeptic：薄样本（总 n=26、近期 7、KEEP 仅 2）、`thin_sample` / `recent_thin_sample`；仅观察线索 |
| `mm_early_confirm` | 无候选（25 条扫描全排除） | 近期榜首 `gmgnRouterBuySharePct <= 90.66`：DROP 38 / 26.32% / −4.63% vs KEEP 108 / 34.26% / +26.49%，ΔROI 9.71pt | recent DROP 13 / 15.38% / −13.25% vs KEEP 31 / 22.58% / **−1.53%**（仍为负） | bigWinnerDrop=1 + recent KEEP 仍负 + T251b/T429 方向冲突 + 11/157 null + 平台非天然空档；`bundleClusterAmountRatio>=10.04`（观察键）；`bundleClusterSharePct<=27.1`（已被用户裁定替换门位旧键）；`postSweepMedBlockBuyBnb>=0.6544`（近期 3 回合、29 null）；`smartCopyWalletCircPct>=6.45`（名单前视风险） |
| `high_hold_retail` | 其余排除：`relTrades60s>=33`（bigWinnerDrop=2 + 与 `high_hold_peak_dry` 同键反尾双尾截断）、`buyVolumeBnbExSybil>=12.51`（bigWinnerDrop=3）、`singleSellerBlockSellBnb>=5.06`（bigWinnerDrop=3 + ledger caution）、`famousSwingBuyBnb>=0.48`（behavior 分组样本内/纯观测键）、`maxBlockRisePct>=52.27`（T395/T317 警示）、`maxBlockBuyBnb>=2.1999`（T317 续四已否证方向）、`launchBundleClusterSharePct<=7.2`（机制弱/极端尾/近期 4 回合）、`tradedBlkCountSinceFirstBigBuy08<=41`（34/141 null 覆盖不足） | — | — | 见 `findings/pointtype-high_hold_retail.json` notes[1]–[8] |
| `market_maker_regular_pit` | 其余排除：`priceVsMean180Pct<=23.66`（T428 caveat：T1 DROP +1.4%、w2 反伤、紧贴 w2 大赢家 FLAPPY）、`max5sRisePct>=66.74`、`maxBlockBuyBnb>=1.163`（T317 续四明确否证「别再提」） | — | — | 见 `findings/pointtype-market_maker_regular_pit.json` notes[1]–[3] |
| `market_maker_late_pit` | 其余排除：`buyVolumeBnbSinceFirstBigBuy08>=18.12`、`launchPullbackN>=18`、`evenClusterWallets>=19` / `evenClusterGroups>=5` / `buyAmountCoreCount>=80`、`tradedBlkWin60s>=36`（T421 不动）、`tradeCount>=213` / `sinceLaunchTrades>=213` | — | — | 见 `findings/pointtype-market_maker_late_pit.json` notes[2]–[6] |
| `mm_early_organic_momentum`、`high_momentum_cool_turnover` | `analysis.json` 的 `factorScan.perType` 亦扫描了这两个非弱类型（分别 99 / 33 回合，25,574 / 10,680 掩码）。如 organic momentum 榜首 `bundle2WalletBnbShareWinPct>=84.21`（DROP 55 / 32.73% / −4.54% vs KEEP 44 / 56.82% / +45.73%，ΔROI 27.93pt，recent Δ 31.49pt，bigWinnerDrop 0，permP 0.0033 地板）；`high_momentum_cool_turnover` 榜首 `tradesRouterPct>=62.84`（DROP 18 / 27.78% / −9.06% vs KEEP 15 / 80% / +78.27%，recent n 4/3） | — | — | **本轮未派发对应 pointtype-analyst findings、未做机制审查、未提案**；仅作 backlog 观察线索，后续须按 §4 反过拟合纪律复核（未标台账已否证核对） |


### 3.5 GD-P-1 / GD-P-2（GD-IP-1/2 实验提案，独立分支 + 五窗 A/B；post_ab 均 reject）

用户 2026-12-20 指示：「如果近窗的效果很差，倾向于接受改进而不是拒绝。首先基于金狗样本就是很薄，那么就需要真实的分析 case 以及实验，给出非常明确的数据」。据此把金狗改进点 GD-IP-1/GD-IP-2 立项为实验提案，补全静态后送 skeptic pre_ab（初判 revise → 修订后 approve_for_ab），在独立分支实现 FP142/PT282 并跑五窗 A/B → post_ab 终审 reject（不落）：

| 提案 | 机制 / 改动 | 分支与版本 | pre_ab | A/B 结果（详见 §4） | post_ab 终审 |
|---|---|---|---|---|---|
| **GD-P-1**（GD-IP-1） | HHR `high_hold_peak_dry`：`HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT` 8→4（只豁免 `postPeakLiqPct ∈ (4,8]`，其余子句不变） | `loop/loop-20261220-0709Z/GD-P-1` @ `c46172e3`；FP142 / PT282 | revise（版本双 bump、金狗陈述误列共拦票、静态分母修正）→ approve_for_ab | overall ROI 17.41%→16.29%（Δ −1.12pt，净 −0.1593B）；recent 4.79%→4.62%（Δ −0.17pt，改善 1/2）；HHR overall 15.73%→12.22%（−3.51pt）；ADDED 34 只 ROI −1.95%；放行金狗 4 只 ROI 4.85%（ex-top1 −1.62%） | **reject（不落）**：预注册未过、近期退化、overall/HHR 退化、ADDED 广谱负、放行金狗无实质改善、阈值 4 无空档 |
| **GD-P-2**（GD-IP-2） | HHR `high_hold_ma60_deep_fall`：`HIGH_HOLD_MA60_DEEP_FALL_PCT` −15→−20（豁免 `(-20,-15]`，其余子句不变；gate row 散文同步） | `loop/loop-20261220-0709Z/GD-P-2` @ `e45a8781`；FP142 / PT282 | revise（边界须 `[-20,-15)`、门行散文硬编码、静态分母修正）→ approve_for_ab | overall ROI 17.41%→17.48%（Δ +0.07pt，净 +0.3957B）；recent 4.79%→5.43%（Δ +0.64pt；w0 带内 0 信号持平 / w1 +1.16pt，严格改善 1/2）；HHR overall +0.38pt、recent −1.40%→+1.87%；ADDED 9 只 ex-top2 ROI −15.97%（两票驱动）；放行金狗 1 只 KATAKANA +153.62% | **reject（不落）**：严格预注册未过（w0 持平）、overall ΔROI 仅 +0.07pt、ex-top2 负、w3/w4 负、阈值无空档、15% 目标/广度不足 |
---

## 4. A/B（GD-P-1 / GD-P-2，五窗同代码同窗单变量）

> 数据文件：`ab-gd1.json` / `ab-gd2.json`、`integrity-gd1.json` / `integrity-gd2.json`、`trt-gd1-summary.json` / `trt-gd2-summary.json`、`review/ab-deep-gd1.json` / `review/ab-deep-gd2.json` / `review/ab-deep-review.md`；post_ab 裁决：`skeptic/GD-P-1-post.json` / `GD-P-2-post.json`（均 `reject`）。
> 对照均为 T430 五窗基线（`8869112d…` / `8c2119e7…` / `a53a4a19…` / `54746e4d…` / `e223c95f…`，PT281/FP141/v175，570 回合 / 39.65% / ROI 17.41% / +19.8420B）。处理臂在候选分支独立工作树跑五窗（GD-P-1: `/home/ubuntu/richer-js-loop` HEAD c46172e3；GD-P-2: `/home/ubuntu/richer-js-loop-gd2` HEAD e45a8781），版本 PT282/FP142/v175。
> 口径：FIFO 回合（与 `tmp-round-pnl.cjs` 同算法）；`recent = w0+w1`；`ADDED`=处理臂成交而对照同窗未成交的 token；`DROPPED`=对照成交而处理同窗未成交；金狗集合 = `golden-dog-w0(58)+w1(81)` 共 139 地址按创建窗口分别扫描。

### 4.1 GD-P-1（peak_dry 8→4，豁免 (4,8]）— **post_ab reject / 不落**

| 窗口 | 对照 n | 对照胜率 | 对照 ROI（净额） | 处理 n | 处理胜率 | 处理 ROI（净额） | ΔROI(pt) |
|---|---:|---:|---:|---:|---:|---:|---:|
| w0 | 92 | 30.43% | 0.28%（+0.0513B） | 99 | 31.31% | 0.61%（+0.1215B） | +0.33 |
| w1 | 96 | 35.42% | 9.12%（+1.7512B） | 100 | 36% | 8.58%（+1.7156B） | -0.54 |
| w2 | 152 | 46.05% | 22.27%（+6.7709B） | 162 | 46.3% | 20.6%（+6.6750B） | -1.67 |
| w3 | 123 | 40.65% | 17.44%（+4.2901B） | 132 | 40.91% | 16.18%（+4.2727B） | -1.26 |
| w4 | 107 | 41.12% | 32.61%（+6.9784B） | 111 | 40.54% | 31.07%（+6.8980B） | -1.54 |

- **overall**：ctl 570 回合 / 39.65% / ROI 17.41% / +19.8420B → trt 604 / 39.90% / ROI **16.29%** / +19.6827B（**ΔROI −1.12pt、Δ胜率 +0.25pt、Δ净 −0.1593B、量 +5.96%**；五窗仅 w0 改善，w1 −0.54 / w2 −1.67 / w3 −1.26 / w4 −1.54pt，最大回落 1.67pt）。
- **recent（w0+w1，主判据）**：ctl 188 / 32.98% / ROI 4.79% / +1.8025B → trt 199 / 33.67% / ROI **4.62%** / +1.8371B（**ΔROI −0.17pt、Δ胜率 +0.69pt、Δ净 +0.0346B；近期改善 1/2：w0 +0.33pt、w1 −0.54pt**）。预注册「近期改善 ≥2 窗 / ΔROI 正」未过。
- **HHR 分型**：overall ctl 141 / 46.10% / ROI 15.73% / +4.4364B → trt 175 / 45.71% / ROI **12.22%** / +4.2771B（**ΔROI −3.51pt、净 −0.1593B**）；recent ctl 39 / 38.46% / −1.40% / −0.1092B → trt 50 / 40.00% / −0.75% / −0.0746B（绝对仍负）。
- **ADDED / DROPPED**：ADDED 34 只（全 HHR，P27）：胜率 44.12% / ROI **−1.95%** / 净 −0.1325B（**ex-top1 −3.45% / −0.2279B；ex-top2 −5.01% / −0.3205B**）；DROPPED 0；top5/top10/大赢家误伤 0；毕业误伤 0。其中非金狗 30 只 ROI −2.85%（净 −0.1712B，12 胜），金狗 4 只 ROI 4.85%（净 +0.0388B，3 胜 1 负，中位 +7.46%）。
- **实际放行金狗 4 只（逐只 FIFO）**：CHEPE +0.0485B / +24.23%（profitLockExit）、Fsoul +0.0274B / +13.68%（profitLockExit）、串子 −0.0395B / −19.77%（下跌止损A）、Devbuy +0.0025B / +1.25%（断流止损）；合计 **+0.0388B / ROI 4.85%**，剔除 CHEPE 后 **−0.0097B / −1.62%**；对照这些票在对照臂均被 `factor_gate_high_hold_peak_dry` 拦（sole 变更臂唯一）。
- **实验质量/完整性**：5 条处理 done 全部 RC=0 / ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0；版本横幅 PT282/FP142/v175；激活 8 类逐字一致；`preFilterSkipped` 三组逐窗一致（28283 / 33784 / 43441 / 36382 / 31891）；独立 FIFO 重建与 summary/analysis 零差异、买信号未匹配 0；`faPruned` 仅 GD-P-2 w0 20641→20626（GD-P-1 全等）。
- **深度对账**：见 `review/ab-deep-review.md` / `ab-deep-gd1.json`；差异全部集中在 HHR 类型；ADDED 票 34/34 在对照侧唯一被拦臂均为本次改动臂，单变量闭合。
- **post_ab 终审（skeptic）**：`reject` — flags：`recent_window_regression`、`prereg_recent_delta_roi_negative`、`prereg_recent_improved_windows_1of2`、`overall_roi_decline_-1.12pt`、`added_broad_negative_ex_top1_-3.45pct`、`hhr_overall_roi_decline_-3.51pt`、`below_15pct_roi_target`、`golden_release_ex_top1_negative`、`threshold_4_no_natural_gap`。
- **金狗低 ROI 定因**：见 §11 / `review/golden-dog-low-roi-rootcause.md`（CHEPE/Fsoul 被 profitLock −30% 回撤在起涨前截断，卖出后 225s/257s 才首次 ≥500%；串子失败止损后 40min 反转；Devbuy 金狗峰在买入前 45.7min）。

### 4.2 GD-P-2（ma60 −15→−20，豁免 (-20,-15]）— **post_ab reject / 不落**

| 窗口 | 对照 n | 对照胜率 | 对照 ROI（净额） | 处理 n | 处理胜率 | 处理 ROI（净额） | ΔROI(pt) |
|---|---:|---:|---:|---:|---:|---:|---:|
| w0 | 92 | 30.43% | 0.28%（+0.0513B） | 92 | 30.43% | 0.28%（+0.0513B） | +0.00 |
| w1 | 96 | 35.42% | 9.12%（+1.7512B） | 98 | 35.71% | 10.28%（+2.0140B） | +1.16 |
| w2 | 152 | 46.05% | 22.27%（+6.7709B） | 155 | 45.81% | 22.64%（+7.0173B） | +0.37 |
| w3 | 123 | 40.65% | 17.44%（+4.2901B） | 125 | 40% | 16.83%（+4.2075B） | -0.61 |
| w4 | 107 | 41.12% | 32.61%（+6.9784B） | 109 | 41.28% | 31.87%（+6.9477B） | -0.74 |

- **overall**：ctl 570 / 39.65% / ROI 17.41% / +19.8420B → trt 579 / 39.55% / ROI **17.48%** / +20.2377B（**ΔROI +0.07pt、Δ胜率 −0.10pt、Δ净 +0.3957B、量 +1.58%**；五窗仅 w1 +1.16 / w2 +0.37 改善，w0 持平 0.00（带内无信号），w3 −0.61 / w4 −0.74pt）。
- **recent（w0+w1，主判据）**：ctl 188 / 32.98% / ROI 4.79% / +1.8025B → trt 190 / 33.16% / ROI **5.43%** / +2.0653B（**ΔROI +0.64pt、Δ胜率 +0.18pt、Δ净 +0.2628B；w0 0.00pt（带内 0 信号）/ w1 +1.16pt，按严格 2/2 计改善 1/2、最大回落 0**）。**预注册「近期 2/2 窗改善」未过（w0 持平）**。
- **HHR 分型**：overall ctl 141 / 46.10% / 15.73% / +4.4364B → trt 150 / 45.33% / **16.11%** / +4.8321B（ΔROI +0.38pt、净 +0.3957B）；recent ctl 39 / 38.46% / −1.40% / −0.1092B → trt 41 / 39.02% / **+1.87%** / +0.1536B（改善 +3.27pt，但绝对仍远低于 15%）。
- **ADDED / DROPPED**：ADDED 9 只（全 HHR，P27）：胜率 33.33% / ROI **+22.16%** / 净 **+0.3988B**；但由**早安暴富 +0.3152B 与 KATAKANA +0.3072B 两票驱动**（ex-top1 ROI +5.23% / +0.0837B；**ex-top2 ROI −15.97% / −0.2236B**，其余 7 票净负）；DROPPED 0；top5/top10/大赢家误伤 0；毕业误伤 0（新增 2 个毕业回合：KATAKANA、早安暴富）。
- **实际放行金狗 1 只**：KATAKANA +0.3072B / ROI **153.62%**（毕业止盈① +171.2% / 收益100%止盈 +155.3% / profitLockExit +116.9%；较早入场 + famous_hold 保护 −33% 回撤）；OI（−31.49%）仍在拦对区。
- **静态分带对照**：`[-20,-15)` n10 ROI 18.27% / +0.3655B（近期 n2 ROI 65.69%）vs `[-15,-10)` n12 ROI −2.58%；全 blocked 带为负（T403 101 −1.04 / T424b 123 −1.40）。
- **实验质量/完整性**：5 条处理 done 全部 RC=0 / ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0；版本横幅 PT282/FP142/v175；激活 8 类逐字一致；`preFilterSkipped` 三组逐窗一致；独立 FIFO 重建零差异；买信号未匹配 0；`faPruned` 仅 GD-P-2 w0 20641→20626。
- **post_ab 终审（skeptic）**：`reject` — flags：`recent_thin_sample`、`tail_dependent`、`prereg_recent_improved_windows_1of2_w0_tie`、`overall_delta_roi_only_+0.07pt`、`ex_top2_-15.97pct_-0.2236B`、`w3_w4_negative`、`no_threshold_gap_-20`、`below_15pct_roi_target`。
- **结论含义**：近期确有正改善且无误伤，但幅度/广谱性不足、尾部两票依赖、严格预注册未达、无机制边界；按根本判据「业务／数据／ROI≥15%+召回较多」不足以落定。仅当新独立窗口显示 ex-top2 为正且 w0/w1 均实质改善时按新提案复审。

### 4.3 预注册标准与决策对照

| 标准（实验前登记） | GD-P-1 | GD-P-2 |
|---|---|---|
| 完整性四条全 0 / 版本对拍 / preFilterSkipped 一致 | 通过 | 通过 |
| recent ΔROI 正 | −0.17pt（fail） | +0.64pt（pass） |
| recent 改善窗数 ≥2/2 | 1/2（fail） | 1/2（w0 带内 0 信号持平 → fail） |
| overall ΔROI ≥ 1pt（原决策线） | −1.12pt（fail） | +0.07pt（fail） |
| 无近窗退化（单窗回落 ≤1.5pt） | w1 −0.54（pass，但 w2~w4 亦负） | 0（pass；w3/w4 −0.61/−0.74） |
| ex-top1/ex-top2 正、ADDED 不广谱负 | ex-top2 −5.01%（fail） | ex-top2 −15.97%（fail） |
| top5/top10/大赢家/毕业误伤 0 | 0（pass） | 0（pass） |
| post_ab skeptic | reject | reject |

---

## 5. 决策与落定

- **landed**：无。`GD-P-1` / `GD-P-2` 均 `ab_done → land_rejected`（post_ab skeptic `reject`）；分支保留未合并、未部署策略包、未 push main、未改缺省/策略库。
- **pre_ab 淘汰（原提案历史）**：
  - `P-20261220-2`（regular `mm_reg_act15s_overheated`）：skeptic `reject`（机制口径错配 + 重复提案无新机制证据 + 只砍重触发 + 阈值贴 top 赢家/误伤大赢家 + 近期靠单票薄样本 + 缩量过大 + 前轮已否）。
  - `P-20261220-1`（HHR `high_hold_sell_tick_heavy`）：skeptic `revise`（5 项 requiredChanges 未改），不进入实现/A/B。
- **backlog / 观察**：见 §3.4、§8 与 `docs/strategy-loop-backlog.md`（PT-1..6、金狗 6 形态、GD-IP-3..6 等）。
- **代码 / 部署 / 实盘**：无合并、无部署、无实盘变更。候选分支 `loop/loop-20261220-0709Z/GD-P-1`（c46172e3）与 `.../GD-P-2`（e45a8781）留档待用户决定（按 skeptic 建议不合并）。
- **需用户裁定项**：
  1. GD-P-1 / GD-P-2 接受 post_ab reject（不落）还是用户以裁量权强制落定（若强制须按方法论留反例档案并明示预注册未达/尾部依赖/ADDED 负等反证；Lead 建议接受不落）。
  2. 下一轮优先级：w0 ROI 0.28% 远低于 10%/20% 目标，Lead 建议并行派发卖侧右尾截断诊断 + w0 regime 归因 + 弱类型买侧分析（见 §9）；用户是否同意。
  3. 迭代归档目录 `strategy-loop-runs/` 已建并归档首轮，是否随 git 提交（Lead 建议纳入）。

---

## 6. 失败与中止

- **阶段失败**：无硬失败；分析、skeptic pre_ab/post_ab、GD-P-1/GD-P-2 分支实现与五窗 A/B 均完成；A/B 完整性四条全 0。
- **运行备注（不改变结论）**：
  - 插件 agents 在当前会话未重载，分析/审查由 general-purpose worker 按插件 `agents/` 定义执行；本轮末已升级插件为 v0.2.6（`loop-lead` 团队 Lead + `strategy-loop-runs/` 归档）。
  - 金狗 w1：`美祥善` 首次 ticks 分页 fetch failed → 单票 `--only` 重试成功（tickCount=139，重放零命中 → D3）；无 partial 残留。
  - GD-P-1/GD-P-2 远程跑批：GD-P-2 首次启动因 `logs/` 目录不存在报错，`mkdir -p logs` 后重启成功；两臂所有 15 条 done 均 RC=0。
- **未产出文件（如实记录）**：`findings/market-regime.json`、`findings/sell.json`、`findings/new-pointtype-*.json`（未派发：金狗 6 形态均未达立项门槛）；`analysis.json` 中 `graduationProxyNetBnb=null`（未计算）。

---

## 7. 经验沉淀与建议同步

- **本轮新增/已有 playbook 经验（只追加不改写）**：
  - `loop-golden-dog-analyst`：金狗 = 事后 ATH≥500% 正样本，非买入后可达收益；放行评价必须补 `entryVsAthPct` / `peakRelEntrySec` / `mfePct` / `exitLeg` / `postExitToPeakSec` 与放行带整体 ROI；跨轮金狗逐票 diff；误伤须同时报金狗 sole 与全信号池 sole 分母；长 tick 单票重试与清理旧 replayError。
  - `loop-pointtype-analyst`：唯一 token 回合口径缺 T1/T2+ 与薄样本处置；FA 默认 0 与无证据同值 + 扫描跳过 null；候选硬否决清单（观察键/被替换旧键/前视名单键/右尾误伤/同键反尾/近期 KEEP 仍负）；卖腿截断与买门豁免必须拆成独立变量。
  - `loop-onchain-skeptic`：机制卡与因子真实口径核对 + T1/T2+ 有效性与砍重触发；全族 max-stat 校准与重复提案；近期 KEEP 单票剔除/绝对 ROI 阈值 + 阈值贴赢家/误伤/类整数线/缩量；A/B 后按预注册标准（ex-top2 / 近窗 2/2 / 放行带期望）独立否决，不因「近窗差倾向接受改进」放松反证。
  - `loop-lead`（新增）：金狗低 ROI 三层根因（定义错位/卖腿截断/失败止损/HHR 后段）+ 卖侧与买门分拆 + Lead 持续监控/瓶颈规则（w0 0.28% vs 10%/20% 目标，瓶颈未到达须继续派发）。
- **建议同步方法论 / 台账**：
  1. 金狗评价口径补 entry-relative 字段（已写入方法论 §3.8.1 与本轮报告 §11）——建议同步对应台账条目。
  2. `analysis.json` 的唯一 token 回合口径（ordinal 恒 1）缺 T1/T2+ 与重触发分层，需回 182 补审计——建议在方法论 §3.4/工具说明显式注明。
  3. 近期 KEEP 薄样本须做单票剔除 + 对照链上磨损的绝对 ROI 检查（P-2 BOME 案例）——建议写入方法论 §4.1/§4.6 或 skeptic 清单。
  4. 同池多轮全空间扫描的候选级置换地板 p 值不可作显著性证据——建议要求全族 max-stat 校准或降级为 in-sample 线索。
  5. GD-P-1 / GD-P-2 已否证方向入台账/backlog（不得重提 (4,8] 豁免；GD-P-2 仅新独立窗 ex-top2 正且 w0/w1 均改善时按新提案复审）。

---

## 8. 改进点闭环与最终结论

### 8.1 链路概述

1. **产出来源**：金狗详细分析（`findings/golden-dog.json`、`golden-dog-deep-dive.md`、`golden-block-w0/w1.json`、`golden-shapes-w0/w1.json`）产出 GD-IP-1..6 与 GD-SHAPE-1..6；`analysis.json` 扫出 PT-1..6；新增 GD-IP-7（用户质询金狗低 ROI 根因）。共 **19 条**全部入账 `improvement-points.json/.md`。
2. **审核 agent**：`loop-pointtype-analyst` 逐条做业务审核 + 全信号池静态分带审计（T403/T400 与 T424b 两套五窗交叉；w0/w1 主判据），写入 `review/gd-improvements-review.json`。
3. **实验验证**：用户指示「近窗差倾向接受改进 + 金狗薄样本需真实实验」，GD-IP-1→GD-P-1、GD-IP-2→GD-P-2：补全静态 → skeptic pre_ab（revise→approve_for_ab）→ 独立分支（FP142/PT282）→ 五窗 A/B → 深度对账 → skeptic post_ab（均 reject → 不落）。其余 17 条按静态/机制结论关闭或留观察，不投入 A/B。
4. **最终结论落盘**：`improvement-points.md`（人读表）+ `improvement-points.json`（结构化）+ 本报告 §8 + §10 形态证据全文 + §11 金狗低 ROI 根因全文；同步 `docs/strategy-loop-backlog.md`。

### 8.2 汇总统计

| 结论分类 | 条数 | 明细 |
|---|---|---|
| 已落定 | 0 | — |
| 建议落定 / 待用户裁定 | 0 | — |
| **不落-已否决** | **15** | GD-IP-1、GD-IP-2（五窗 A/B 后 post_ab reject）；GD-IP-3..6（静态补证维持）；GD-SHAPE-1..6（不立项）；PT-2 |
| **已定因-不落（观察/口径）** | **1** | GD-IP-7（金狗放行低 ROI 根因） |
| **退回补证据** | **2** | PT-1（revise 未改）、PT-5（需证据门重算） |
| **观察** | **3** | PT-3、PT-4、PT-6 |
| **五窗引擎 A/B** | **2** | GD-P-1（REJECT 不落）、GD-P-2（REJECT 不落） |

### 8.3 逐条最终结论（每个改进点：业务可理解 / 数据支持 / 验证结果 / 根本判据 / 结论）

| ID | 改进点 / 问题 | 业务可理解（是否该落） | 数据支持 / 验证结果 | 初步收益与可改进空间（ROI≥15% 且召回较多） | 最终结论 |
|---|---|---|---|---|---|
| **GD-IP-1** | `high_hold_peak_dry` 豁免 `(4,8]` | **否**：4~8% 峰后流动性仍只剩峰值 4~8%，与 0~4% 无质变；阈值 4 无空档；现行 ≤8 为 T317 续七引擎 A/B 正保护 | 静态混合→引擎 A/B 不支持：overall ΔROI −1.12pt、recent −0.17pt（改善 1/2）、HHR −3.51pt、ADDED 34 只 −1.95%（ex-top2 −5.01%）、放行金狗 4 只 +4.85%（ex-top1 −1.62%） | 策略 overall 16.29%（<17.41% 对照）、recent 4.62% 远低于 15%、HHR overall 12.22%；召回 +34 质量负；不达标 | **不落-已否决（A/B 后 post_ab reject）** |
| **GD-IP-2** | `high_hold_ma60_deep_fall` 豁免 `(-20,-15]` | **弱/否**：−15~−20% 仍属买前 1min 深跌反抽，无质变边界；−20 无空档；原 −15 为 T348 引擎 A/B 整臂线 | 静态混合（两票驱动 ex-top2 −0.22）；A/B：recent ΔROI +0.64pt 但 w0 持平（严格 1/2）、overall ΔROI +0.07pt、ADDED 9 只 ex-top2 −15.97%、w3/w4 负 | 策略 overall 17.48%（≥15% 但仅 +0.07pt）、recent 5.43%（绝对远低于 15%）、HHR recent +1.87%；召回 +9 尾部依赖；不可持续 | **不落-已否决（A/B 后 post_ab reject）** |
| **GD-IP-3** | `high_hold_holder_shrink` 补证 | 机制成立（峰后持币净减少=派发），无豁免理由 | T424b blocked 745 条 −4.82；sole 57 条 −0.03（近期 w0 −0.21 / w1 −0.03）；T403 sole +0.60 由 ALM/雪碧驱动 ex-top1 +0.07 | 保护净值；不涉及召回正收益 | **不落-已否决（补证后维持）** |
| **GD-IP-4** | `mm_dev_partial_sell` 补证 | 机制成立（dev 边拉边出）；无豁免理由 | T403/T424b sole −0.66/−0.18；blocked −2.93/−3.86；T394 五窗 22 票 ROI −13.81%；T427 any 为多臂共拦假象 | 保护净值 | **不落-已否决（补证后维持）** |
| **GD-IP-5** | `high_hold_60s_band` 上沿 15→25 | 否：15~25 属急拉追高；[0,15] 倒 U 带由 T317 续八引擎 A/B 支持 | T424b (15,25] +0.72 但 ex-ALM −0.25、近期 w0 −0.08/w1 −0.42、多臂共拦 −0.91；T411 重触发链 | 保护净值；不达标 | **不落-已否决（补证后维持）** |
| **GD-IP-6** | `mm_early_low_exact_sell` 复核 | 否：缺乏原数接盘/纯散出货；用户裁定作弊概率高；T337/T336 支持 | T424b sole 50 条 −1.09（48/50 min600<=−20）；w0 正由 SPACE SHEEP 单票驱动（剔后 −0.35）；w1/w2/w3 全负 | 保护净值 | **不落-已否决（补证后维持）** |
| **GD-IP-7** | 金狗放行低 ROI 根因（CHEPE/Fsoul/串子/Devbuy 平均 +4.85%） | **已定因（不改策略；固化口径）**：Devbuy 金狗峰在买入前 45.7min；串子失败止损后 40min 反转；CHEPE/Fsoul 被 profitLock −30% 回撤截断（卖后 ~4min 才达 ≥500%）；4 只全 HHR 后段买点 | 182 逐 tick 路径 + 信号 metadata + A/B 交叉：25 只 bought_both 金狗平均 +57.12%（中位 +41.34%，16/25 胜）；KATAKANA +153.62% 对照；GD-P-1 ADDED 34 只整体 −1.95% | 不直接产生收益；指明明细——金狗捕获需独立研究买点时机与卖侧，不靠放宽被证伪买门 | **已定因-不落（口径/观察）** |
| **GD-SHAPE-1** | `pullback_relaunch`（n=76） | 不立项：事后分型非新对象；现有 HHR/做市/早买覆盖；B 桶属既有门臂取舍 | 样本/分桶/首60s/1m/5m/五门槛与代表票见 §10；D3 19 只 replayHits=[] | 无正向前向收益/引擎 A/B | **不落-已否决（不立项）** |
| **GD-SHAPE-2** | `instant_spike`（n=24） | 不立项：峰 ≤120s 与 HHR age≥180 冲突；追高无事前正证据 | 见 §10（24/24 ≤120s，峰中位 47s；B 12 被既有保护臂拦；D3 6） | 无正收益证据 | **不落-已否决（不立项）** |
| **GD-SHAPE-3** | `fast_ladder`（n=20） | 不立项：已有类型覆盖；见顶后回吐中位 −83.2%（B 桶）；保护臂在拦 | 见 §10（峰中位 287s、峰前回撤 5.8%；B 10 票；D3 4） | 无正收益证据 | **不落-已否决（不立项）** |
| **GD-SHAPE-4** | `steady_climb`（n=10） | 不立项：样本过薄（w0 6/w1 4）；与 HHR 重叠；末价回撤中位 −75.4% | 见 §10（B 4、D3 4） | 无正收益证据 | **不落-已否决（不立项）** |
| **GD-SHAPE-5** | `slow_heat`（n=8，D3 6） | 不立项：首 60s 极低活跃（中位 2.5 笔/2 钱包）与做市/早买/HHR 失配；窗口集中（w0 1/w1 7）；羊系/春晚主题不可作截面因子 | 见 §10；既有 11 条 late-entry 候选在 w0/w1 前向收益中位全部为负（−16.9%~−51.7%） | 无正收益证据 | **不落-已否决（不立项）** |
| **GD-SHAPE-6** | `choppy_wave`（n=1） | 不立项：n=1 无独立机制/样本 | 见 §10（仅 w1 ONE，末价回撤 −84.8%，多臂共拦 0 sole） | 无正收益证据 | **不落-已否决（不立项）** |
| **PT-1** | HHR `buyCountRatioPct <= 56.71` | 否：机制口径错（全生命周期计数比，非卖单占优） | skeptic revise 5 项必改未改；近期仅 w1 6 回合、w0 KEEP −3.33%、近期 KEEP +1.75% 低于磨损 | 不达标 | **退回补证据** |
| **PT-2** | regular `actTotalBnb15s >= 3.9669` | 否：T1 DROP +0.35% 无效、只 T2+ −5.46% | skeptic reject：单票 BOME、贴 top 赢家、误伤筷子、缩量 64%、前轮同键已否 | 不达标 | **不落-已否决** |
| **PT-3** | HHR `actTotalBnb90s >= 6.7491` | 方向可成立但数据线索 | DROP 21/14.29%/−13.13% vs KEEP 120/51.67%/+20.78%；recent DROP 8/12.5%/−19.13%；4/5 窗负、bigWinnerDrop=1、w3 反向、无置换 p | 待补全信号静态 + 解决误伤 | **观察** |
| **PT-4** | regular `blkNetBuyRatioPct <= 50.59` | 方向可成立但与 `mm_heavy_sell_pressure` 同键重叠 | 部分支持 ΔROI 10.49pt/recent 6.63pt、bigWinner 0；w1/w2 DROP 净额仍正、无置换 p | 待共线增量评估 | **观察** |
| **PT-5** | regular `legPostGapBuyBnb <= 0.594` + 证据门 | 方向可成立但 FA 默认 0 与无证据同值 | 看似强 ΔROI 14.13pt/recent 8.33pt；须带 `legGapRatioPct` 证据门重算 + 共线/大赢家审计 | 待补证据 | **退回补证据** |
| **PT-6** | late_pit `reboundFromLow5sPct <= 14.58` | 方向可成立但样本薄 | 总 n=26、recent 7、KEEP 2；单窗 1 票可翻转 | 不投入 A/B | **观察（薄样本）** |

### 8.4 关键要点（供 Boss 速览）

- 本轮所有「可实验」的 2 条都做了真实五窗 A/B（GD-P-1 / GD-P-2），均被 skeptic post_ab reject；不存在「只静态否决、未经实验」的可实验方向（用户指示已执行）。
- 6 个新形态均不立项，详细逐形态证据必须看 §10（完整 744 行证据：样本/窗口/分桶/覆盖/首 60s+1m/5m/五门槛矩阵/代表票/未来条件），不能只记一句结论。
- 金狗放行低 ROI 已拿到明确结论（§11）：不是「金狗不行」也不是单一 bug，而是定义错位 + HHR 后段买点 + profitLock −30% 回撤截断右尾 + 失败止损的组合；下一轮需独立研究卖侧右尾，不得与买门豁免混为单变量。
- w0 ROI 0.28% 远未达 10%（理想 20%）目标，Lead 判定瓶颈未到达，已安排下一轮派发（§9）。

---

## 9. 迭代目标达成度、Lead 进展与瓶颈

> 本节为 `loop-lead`（团队 Lead）按用户 2026-12-20 指示产出；机器可读版：`lead/status.json`，简报：`lead/brief.md`。
> **Lead 总目标**：优化交易策略直到达成目标，或者至少达到瓶颈，并制订下一个阶段的交易策略。**质量目标**：① 每个 pointType 高胜率/收益率兼顾交易次数；② 近期窗口优先（w0 第一、兼顾 w1 与其它窗），**w0 ROI >10%，理想 20%**，未达目标时迭代必须到达瓶颈并给明确瓶颈证据；③ 根本判据业务可理解/数据支持/ROI ≥15% 且召回较多；金狗漏放严重倾向新 pointType 但须盈利。下一阶段策略见 §13。

### 9.1 w0 目标差距（最优先）

| 口径 | n | 胜率 | ROI | 净额 | 距 w0 目标 10% | 距理想 20% |
|---|---:|---:|---:|---:|---:|---:|
| **w0（基线对照，主判据）** | **92** | **30.43%** | **0.28%** | **+0.0513B** | **−9.72pt** | **−19.72pt** |
| w0（GD-P-1 处理，未落） | 99 | 31.31% | 0.61% | +0.1215B | −9.39pt | −19.39pt |
| w1（基线） | 96 | 35.42% | 9.12% | +1.7512B | — | — |
| recent w0+w1（基线） | 188 | 32.98% | 4.79% | +1.8025B | — | — |
| overall（基线，w2~w4 支撑） | 570 | 39.65% | 17.41% | +19.8420B | — | — |

**w0 是当前最关键瓶颈**：overall 17.41% 完全由 w2~w4（16.18%~31.07%）支撑，w0 仅 0.28%；w0 与 w1 同属近期却差 8.84pt，需先做 regime 归因区分市场退潮与策略缺陷。

### 9.2 各 pointType w0 / recent 健康度（基线 T430，PT281/FP141/v175）

| 类型 | 总体 n | 总体胜率 | 总体 ROI | recent n | recent ROI | w0 n | w0 胜率 | w0 ROI | 判定 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `mm_early_organic_momentum` | 99 | 43.43% | 17.80% | 42 | **24.47%** | 17 | 47.06% | **+27.43%** | 健康（w0/recent 正） |
| `high_momentum_cool_turnover` | 33 | 51.52% | 30.63% | 7 | 21.60% | 4 | 75.00% | **+24.84%** | 健康但薄样本 |
| `market_maker_late_pit` | 26 | 50.00% | 38.72% | 7 | −5.00% | 4 | 0% | **−23.51%** | **近期弱**（w0 4 回合 0 胜） |
| `mm_early_confirm` | 157 | 32.48% | 16.78% | 51 | **−4.96%** | 29 | 20.69% | **−9.34%** | **近期弱**（最大 w0 亏损 −0.5419B） |
| `high_hold_retail` | 141 | 46.10% | 15.73% | 39 | **−1.40%** | 17 | 35.29% | **−3.79%** | **近期弱** |
| `market_maker_regular_pit` | 107 | 31.78% | 9.85% | 39 | **+1.44%** | 19 | 26.32% | **−3.76%** | **近期弱/总体 <15%** |
| `market_maker_rhythm_pit` | 7 | 42.86% | 33.46% | 3 | +2.94% | 2 | 0% | −19.52% | 样本极少 |

> 说明：表中按「w0 正/负」排序；`mm_early_organic_momentum` 是 w0 唯一规模正贡献，`mm_early_confirm` 的 w0 亏损 −0.5419B 是最大拖累；5/7 类型 w0 为负。整体健康对近期与 w0 均不达标。

### 9.3 Lead 进展扫描与瓶颈判定

- **bottleneck.reached = false（尚未到达瓶颈）**：w0 0.28% 远低于 10% 目标，且仍有未排除的可执行方向；不得现在宣称瓶颈。
- **本轮已排除方向（证据）**：GD-P-1/GD-P-2 五窗 A/B 双否；6 新形态无可立项正证据；已有类型 6 候选均未过静态/机制门槛（1 revise、1 reject、2 退回补证据、2 观察）。
- **剩余可执行假设（Lead `nextDispatches[]`，下一轮优先）**：
  1. `loop-market-regime-analyst`（high）：w0 0.28% vs w1 9.12% 差 8.84pt，先做 regime 归因/可比性提醒（不产策略条件），区分市场退潮与策略缺陷。
  2. `loop-sell-analyst`（high）：卖侧右尾截断诊断——`profitLockExit` 在当前市值 15~27 BNB 档 −30% 回撤是否过紧（CHEPE/Fsoul 案例 MFE +81.5%/+73.5% → 卖 +24.2%/+13.7%，卖后 4min 才达 ≥500%）；近期弱类型的卖飞/卖错/回吐/终末尖刺；独立于买门单变量。
  3. `loop-pointtype-analyst`（high）：弱类型（`mm_early_confirm` w0 −9.34%、`high_hold_retail` −3.79%、`market_maker_regular_pit` −3.76%、`market_maker_late_pit` −23.51%）w0/recent 因子扫描、损失解剖与机制审查；优先具备 w0 改善空间的候选。
  4. `loop-golden-dog-analyst`（normal）：下一轮金狗分析补 `entryVsAthPct`/`peakRelEntrySec`/`mfePct`/`exitLeg`/`postExitToPeakSec`，区分峰在买入前/卖腿截断/失败止损。
  5. `loop-pointtype-designer`：仅在上述分析给出满足 §3.1 门槛的新形态时按条件触发。
- **瓶颈判定标准（后续 Lead 沿用）**：只有上述机制/数据/实验方向逐一给出否证或正结果，且 w0 仍未达 10% 且无新的可执行假设（或受限于数据/机制/需用户裁定）时，才可写 `bottleneck.reached=true` 并附清单；不得跳过。
- **待 Boss 裁定项**：见 §5（GD-P-1/GD-P-2 接受不落或强制落定；下一轮优先级；归档目录进 git）。

---

## 10. 六种金狗新形态「不立项」详细证据（全文）

> 以下为 `review/shape-viability-evidence.md` 全文（744 行），按用户 2026-12-20 要求「6 个新形态全部为不立项也需要给出非常明确的证据，为什么不立，基于什么考虑的；呈现给我的报告中必须要有这些内容」并入报告；结构化版：`review/shape-viability-evidence.json`。

### 六种金狗新形态「不立项」详细证据（run `loop-20261220-0709Z`）

> 用途：可直接贴入每日策略闭环报告。
> 范围：T430 五窗基线的近期两窗 **w0**（2026-12-18T01:30Z ~ 2026-12-20T01:30Z，实验 `8869112d-0319-40f3-b706-725b6d20efc8`）与 **w1**（2026-12-16T01:30Z ~ 2026-12-18T01:30Z，实验 `8c2119e7-83e9-45f2-ba67-17f4c8059fb9`）；基线版本 **PT281 / FP141 / SPT6 / 主包 v175**。
> 金狗：139 只（w0 58 + w1 81）= A 已买 25 / B 门链拒 75 / C 过门未成交 0 / D3 零信号 39 / D4 0。
> 数据文件：`findings/golden-dog.json`（`shapeProfiles` 139、`newShapes` 6、`goldenDogBlockDetails` 114）、`golden-shapes-w0/w1.json`、`golden-dog-w0/w1/golden-dogs.json`、`golden-block-w0/w1.json`、`logs/gd-miss-20261220-t424b/scan-r1-w0/w1.json`。机读版：`review/shape-viability-evidence.json`。

#### 0. 结论速览

**6 种新形态全部不立项。** 核心共性：①形态是全历史 1m/5m K 线**事后分型**（「回调后再新高 / 峰值≤120s / 见顶后回吐 / 低回撤爬升 / 慢热斜率」都依赖事后峰值或完整路径），不是 fire 帧可算的 as-of 判据；②D3 39 只全部 `replayHits=[]`（7 条有效激活买腿零命中），B 75 只的信号全部由**既有类型**触发、后被既有统一门层 fp 显式保护臂拦截，A 25 只已由既有类型买入；③B 桶被拦未成交、D3 零信号，无正向前向收益/退出设计/五窗引擎 A/B 证据；④既有门臂保护净值有全信号静态与引擎 A/B 支持，金狗事后正样本不能直接推翻。

##### 0.1 汇总对比表（6 形态 × 关键证据列）

| 形态 | n（占比） | w0 / w1 | A/B/D3（C=0） | D3占全D3(39) | 首60s中位（笔/买-卖/买BNB/钱包/60s涨跌） | A桶已买类型 | B桶主拒臂（信号数） | 与现有类型关系 | 致命不立项原因 | 未来立项条件摘要 |
|---|---:|---|---|---|---|---|---|---|---|---|
| **回调后再启动（多段拉升）** (`pullback_relaunch`) | 76（54.7%） | 35 / 41 | 11/46/19 | 48.7% | 58 / 36-14.5 / 4.79 / 31 / 51.41% | mm_early_confirm(2)、mm_early_organic_momentum(5)、market_maker_late_pit(1)、high_hold_retail(3) | high_hold_60s_band(54)、high_hold_peak_dry(39)、mm_double_giant_block(10)、mm_early_low_exact_sell(8) | 不是新对象 | n=76（54.7%）虽为第一大形态，但它是事后分型而非新对象：A 桶 11 只已由现有 4 类买腿买到，B 桶 46 只 169 条信号全部由现有 6 类触发后被既有 HHR/做市系保护臂拦截，D3 19 只对 7 条有效买腿重放零命中；B 桶末价较峰值回撤中位 −35.6%（20/46 回吐≥80%），无任何正向盈利/引擎 A/B 证据。 | 先在 182 对 D3 19 只与 B 桶被拦票做 fire 帧因子重放，逐条定位 7 条有效买腿失配的子句；若失配只属「已覆盖类型门臂取舍」，按 §3.7 走既有臂阈值/豁免审计，不新建类型。 |
| **首2分钟急拉见顶（单段垂直脉冲）** (`instant_spike`) | 24（17.3%） | 10 / 14 | 6/12/6 | 15.4% | 141 / 115.5-22.5 / 22.07 / 93.5 / 666.1% | mm_early_organic_momentum(4)、market_maker_rhythm_pit(1)、high_momentum_cool_turnover(1) | mm_notorious_holder(7)、mm_early_low_exact_sell(6)、mm_fast_block_pull(4)、mm_heavy_sell_pressure(4) | 不是新对象 | n=24 但峰值中位仅 47s、全部 24/24 在 ≤120s 见顶，与 HHR 的 age≥180 结构性冲突；B 12 只被现有做市/早买/HHR 保护臂拦截（主拒 mm_notorious_holder 7 条、mm_early_low_exact_sell 6 条），D3 6 只 replayHits=[]；19/24 在末 tick 即峰值附近无法证明可持续，已观测的 5/24 均回吐≥80%，无任何追高正向证据/引擎 A/B。 | 先对 D3 6 只与 B 12 只做 fire 帧因子重放，定位 7 条有效买腿失配子句；明确是否有任何 as-of 因子能在峰值前（≤120s 内）发出可交易信号。 |
| **快速阶梯拉升（5–10 分钟见顶）** (`fast_ladder`) | 20（14.4%） | 6 / 14 | 6/10/4 | 10.3% | 98.5 / 65.5-36.5 / 11.21 / 59 / 187.4% | high_momentum_cool_turnover(2)、market_maker_regular_pit(2)、mm_early_organic_momentum(1)、high_hold_retail(1) | high_hold_60s_band(11)、high_hold_peak_dry(8)、mm_heavy_sell_pressure(4)、mm_giant_buy_block(4) | 不是新对象 | n=20（w0 6/w1 14 偏 w1），全样本 20/20 在 122–599s 见顶（中位 287s）、峰前回撤中位仅 5.8%；B 桶 10 只见顶后末价较峰值回撤中位 −83.2%（7/10 回吐≥80%），A 6 只与 B 44 条信号都被现有 types 覆盖（主拒 high_hold_60s_band 11 条、peak_dry 8 条），D3 4 只 replayHits=[]；追高亏损风险高且无正收益/引擎 A/B。 | 在 182 对 D3 4 只与 B 10 只做 fire 帧因子重放，确认失配子句并检查是否能在第一/第二台阶（峰值前）以 as-of 因子触发。 |
| **稳步爬升（低回撤长时上行）** (`steady_climb`) | 10（7.2%） | 6 / 4 | 2/4/4 | 10.3% | 60.5 / 41.5-20 / 5.73 / 37 / 88.55% | mm_early_organic_momentum(1)、mm_early_confirm(1) | mm_double_giant_block(4)、high_hold_60s_band(4)、high_hold_peak_dry(3)、mm_notorious_holder(3) | 与 high_hold_retail 机制重叠 | n=10（w0 6/w1 4）样本过薄；B 4 只 16 条信号有 9 条来自 high_hold_retail（主拒 mm_double_giant_block/high_hold_60s_band/peak_dry 等），D3 4 只 replayHits=[]；全样本末价较峰值回撤中位 −75.4%（7/10 ≥50%、4/10 ≥80%），与 HHR 机制重叠且无独立正收益/引擎 A/B。 | 在 182 对 D3 4 只做 fire 帧因子重放，确认 HHR/做市腿失配子句；若只是 HHR 子句未满足，按 §3.7 走既有类型/臂复核而非新类型。 |
| **慢热低早期活跃（长时爬升）** (`slow_heat`) | 8（5.8%） | 1 / 7 | 0/2/6 | 15.4% | 2.5 / 2-0 / 0.94 / 2 / 0.01% | 无 | high_hold_60s_band(6) | 不与现有类型重叠但也不构成可编码新对象 | n=8（w0 仅 1、w1 7，D3 6/39），首 60s 中位仅 2.5 笔/2 钱包/0.94 BNB（4/8 ≤2 笔、金额最低 0.0005 BNB），与做市/早买「每块交易/成对捆绑/高 tps」及 HHR 门槛结构性失配（D3 6 只 replayHits=[]）；共同点是羊系/春晚仿盘主题层，不能用链上截面因子编码；既有 11 条 late-entry 候选（S1–S6/H1–H5）在 w0/w1 的 3600s 前向收益中位全部为负（−16.9%~−51.7%），无任何买点前正证据。 | 在 182 对 D3 6 只与 B 2 只做 fire 帧因子重放，逐条定位 7 条有效买腿失配子句；不得把主题/叙事标签当链上因子。 |
| **震荡上行（回撤大/方向反复）** (`choppy_wave`) | 1（0.7%） | 0 / 1 | 0/1/0 | 0% | 84 / 55-29 / 8.33 / 58 / 139.3% | 无 | mm_double_giant_block(4)、high_hold_60s_band(2)、high_hold_peak_dry(1) | 不是新对象 | n=1（仅 w1 ONE，B 桶 +523.18%），7 条信号分属 3 个现有类型、被 15 条既有臂共拦且 0 sole；末价较峰值回撤 −84.8%、finalGain −5.5%，无独立机制/样本/正收益证据，不能立项。 | 需至少跨 w0/w1 合计 ≥10–20 只独立票（且每窗有样本）才可重新评估该形态；当前 n=1 仅留档 backlog。 |

##### 0.2 五条立项门槛对照矩阵（方法论 §3.1）

方法论 §3.1 判定标准：①买点前有可计算可编码因子（链上真实数据、非事后标签）；②样本不止一两张且跨若干窗口同向、能说清与现有 pointType 的差异；③有对应盈利来源（右尾/毕业/做市拉盘/供需错配）且退出侧可设计；④若只能靠个别事后赢家解释或依赖买点后信息 → 不立项。为便于逐项核对，本表拆为 C1–C5 五条：

| 形态 | C1 买点前可算可编码 | C2 样本足够 | C3 跨窗同向（含收益方向） | C4 与现有类型差异清楚 | C5 盈利来源/退出可设计 | 立项结论 |
|---|---|---|---|---|---|---|
| **回调后再启动（多段拉升）** (`pullback_relaunch`) | **部分满足** | **满足** | **部分满足** | **不满足** | **不满足** | 不立项 |
| **首2分钟急拉见顶（单段垂直脉冲）** (`instant_spike`) | **部分满足** | **部分满足** | **部分满足** | **不满足** | **不满足** | 不立项 |
| **快速阶梯拉升（5–10 分钟见顶）** (`fast_ladder`) | **部分满足** | **部分满足** | **部分满足** | **不满足** | **不满足** | 不立项 |
| **稳步爬升（低回撤长时上行）** (`steady_climb`) | **部分满足** | **不满足** | **部分满足** | **不满足** | **不满足** | 不立项 |
| **慢热低早期活跃（长时爬升）** (`slow_heat`) | **部分满足** | **不满足** | **不满足** | **部分满足** | **不满足** | 不立项 |
| **震荡上行（回撤大/方向反复）** (`choppy_wave`) | **部分满足** | **不满足** | **不满足** | **不满足** | **不满足** | 不立项 |

> 注：「部分满足」只表示有部分原料/分布，仍不满足立项；「不满足」的具体数据依据见逐形态小节。

##### 0.3 数字现算核实（对任务简报中关键数字的修正/确认）

- pullback_relaunch 占比 76/139=54.7%、w0 35/w1 41、A11/B46/D3 19 已从 shapeProfiles 现算核实；峰前最大回撤中位 45.9%（四舍五入为 ~46%），见顶中位 4865s（首末 175–334097s），二段拉升 76/76。
- instant_spike 峰时中位 47s、范围 9–120s、24/24 ≤120s 与 HHR tokenAgeSec≥180 冲突已核实；5m K线中位 1 根（19/24 恰为 1 根）、时长中位 64s。
- fast_ladder 见顶后回吐中位需分桶看：B 桶 10 只末价较峰值回撤中位 −83.2%（7/10 ≤−80%）；全 20 只中位 0% 是因为 A/D3 有 10 只末 tick 即峰值（11/20 drawdown=0），整体仍有 9/20 ≤−80%。
- steady_climb 全样本末价较峰值回撤中位 −75.4%（7/10 ≤−50%、4/10 ≤−80%），B 桶 −70%、D3 −78.8%；样本 n=10（w0 6/w1 4），均与 shapeProfiles 现算一致。
- slow_heat 首 60s 中位经现算为：2.5 笔（范围 1–6）、2 钱包（范围 1–4）、2.5 区块（范围 1–5）、0.94 BNB（范围 0.0005–1.95）；任务简报中的「2.5 钱包」经核实应为 2 钱包（2.5 为笔数/区块数中位）。另「8 只中 6 只首60s ≤2 笔」经现算为 4/8（火羊 1、春晚不打羊 1、RSG 2、善绵绵 2），7/8 ≤5 笔（另 Djungelskog 3、恩皮西 5、羊羊得亿 5、NARRATIVE 6）。
- D3 39 只的 replayHits 全部为 []（39/39），即 7 条有效激活买腿 condition 在窗内零命中；各形态 D3 计数：pullback_relaunch 19 / instant_spike 6 / fast_ladder 4 / steady_climb 4 / slow_heat 6 / choppy_wave 0，合计 39。
- B 桶 75 只全部 primaryGate=fp；本轮 C=0、D4=0；late-entry S1–S6/H1–H5 前向收益来自 182 只读扫描 scan-r1-w0/w1.json（tokensWithTicks 17194/20686），11 条条件在 w0/w1 的 ret3600 中位全部为负。

> 口径提醒：所有最高涨幅、回撤、末价均为 in-sample 事后结果，仅作方向/风险线索，不能当作可成交收益。B 桶「金狗」是被门链拦掉的正样本，D3 是无信号正样本，均不是已实现盈利。

#### 1. `pullback_relaunch` — 回调后再启动（多段拉升）

**决策：不立项（不落-已否决）**。

**一句话最强证据**：n=76（54.7%）虽为第一大形态，但它是事后分型而非新对象：A 桶 11 只已由现有 4 类买腿买到，B 桶 46 只 169 条信号全部由现有 6 类触发后被既有 HHR/做市系保护臂拦截，D3 19 只对 7 条有效买腿重放零命中；B 桶末价较峰值回撤中位 −35.6%（20/46 回吐≥80%），无任何正向盈利/引擎 A/B 证据。

**形态定义（原文）**：多段拉升（先冲高 → ≥20% 回调 → 再创新高）：首 60s 活跃度中等，1m 级别呈深回撤后再创新高，5m 级别常见多根 K 线长期抬升；近两窗金狗中第一大形态（76/139，占 54.7%）。 开盘活跃（首60s 中位 ~58 笔、买 36/卖 14.5、买额 4.79 BNB、31 钱包、36.5 块、60s 涨 ~51%），第一波冲高后出现 ≥20% 回调（峰前最大回撤中位 ~46%，中位回调 2 次），随后二次/多段拉升再创新高。

##### 1.1 样本与分布

- 样本：**n=76**（占 139 只金狗 **54.7%**）；w0 **35** / w1 **41**。
- 分桶：**A 11 / B 46 / C 0 / D3 19**（C=0、D4=0）；D3 占全 39 只零信号金狗的 **48.7%**，B 占全 75 只 B 的 **61.3%**，A 占全 25 只 A 的 **44%**。
- 分窗分桶：w0 = A3/B22/D3 10；w1 = A8/B24/D3 9。平台：fourmeme 10、flap 66。
- A 桶已买类型：mm_early_confirm(2)、mm_early_organic_momentum(5)、market_maker_late_pit(1)、high_hold_retail(3)。
- B 桶（46 只 / 169 条信号）：信号点类型 high_hold_retail(119)、market_maker_regular_pit(32)、mm_early_confirm(9)、mm_early_organic_momentum(6)、market_maker_late_pit(3)。
  - 主拒臂（信号数）：high_hold_60s_band(54)、high_hold_peak_dry(39)、mm_double_giant_block(10)、mm_early_low_exact_sell(8)、high_hold_thin_turnover(8)、mm_pulse_leg(6)、high_hold_long_gap(6)、mm_burst_then_dry(6)、mm_fast_block_pull(5)、high_hold_holder_shrink(4)、high_hold_gap90(3)、mm_heavy_sell_pressure(2)。
  - sole 臂（信号数）：high_hold_60s_band(13)、high_hold_peak_dry(9)、mm_early_low_exact_sell(5)、high_hold_gap90(3)、high_hold_thin_turnover(3)、mm_pulse_leg(2)、high_hold_holder_shrink(2)、mm_tail_quiet(1)、mm_dev_partial_sell(1)、mm_machine_net_buy_heavy(1)、mm_top2_bundle_hold_low(1)、high_hold_ma60_deep_fall(1)；B 中拥有 ≥1 条 sole 信号的票数 26/46。
  - 全部拦截臂（信号数，前 12）：high_hold_60s_band(70)、high_hold_peak_dry(39)、high_hold_gap90(28)、high_hold_holder_shrink(26)、high_hold_ma60_deep_fall(23)、high_hold_mean180_premium(22)、high_hold_thin_turnover(18)、mm_big_block_buy(17)、stuffing_gate(16)、mm_machine_net_buy_heavy(12)、mm_burst_then_dry(12)、high_hold_near_peak_high_cap(11)。
  - 说明：B 桶全部 primaryGate=fp（统一因子门层显式激活臂）；sole=该信号 blockedGates 仅 1 臂（单臂放宽可放行该条信号，不等于整票放行）。
- D3（19 只）：replayHits=[] 的票数 **19/19**；tickCount 中位 1093（范围 418–30337）；在实验有效激活的 7 条买腿 condition 上重放零命中（replayHits=[]）；主包 11 条买腿中 P21/P22/P23/P32 4 条未激活不参与重放。

**代表票**：

| 窗口 | 桶 | 代号 | 地址 | 最高涨幅% | 桶内关键证据（A=买入类型/腿；B=主拒/sole/全部拦截臂；D3=零腿命中） |
|---|---|---|---|---:|---|
| w0 | B | ANON | `0xa1496185ccd9618b35531f48a205488a5683ffff` | 1390.57 | 主拒：high_hold_60s_band；sole：high_hold_60s_band；全部臂(4)：high_hold_60s_band、high_hold_mean180_premium、high_hold_near_peak_high_cap、high_hold_ma60_deep_fall；存在 sole 信号臂：high_hold_60s_band；全部被拦信号同为单臂 sole=false |
| w0 | B | WAJ | `0xd4ff7c3292af3868c9c12077481fbb9f20acffff` | 1364.52 | 主拒：high_hold_60s_band、high_hold_peak_dry；sole：无；全部臂(4)：high_hold_60s_band、high_hold_ma60_deep_fall、high_hold_peak_dry、high_hold_mean180_premium；无 sole 信号（全部为多臂共拦；单臂放宽不放行） |
| w1 | A | 羊你一生 | `0x7533293b6f8ab7e38b017742e20c4e03911d7777` | 872.22 | 已买：mm_early_organic_momentum/buy_5_24 |
| w1 | D/D3 | TWO | `0x14eb8864d4a84a9bdf41e0fd05fd35a693f3ffff` | 1349.49 | replayHits=[]（零腿命中），tickCount=1866，sub=D3 |
| w0 | A | BIBI | `0xa7759cb35cdc7c021b4788da2576b819cea67777` | 1195.86 | 已买：mm_early_confirm/buy_3_29 |

**代表票的形态指标（现算）**：

| 窗口 | 桶 | 代号 | 首60s 笔/钱包/块/买BNB/涨跌% | 见顶s/1m根/峰前回撤% | 5m根@峰根/末价DD% |
|---|---|---|---|---|---|
| w0 | B | ANON | 83/52/51/5.87/170.3% | 1697/29/50.39% | 6@5/0% |
| w0 | B | WAJ | 3/3/1/0.4674/10.61% | 1392/23/26.9% | 5@4/0% |
| w1 | A | 羊你一生 | 75/24/65/3.0571/56.17% | 103317/705/63.18% | 227@344/0% |
| w1 | D/D3 | TWO | 38/35/22/9.2841/469.8% | 2924/49/49.27% | 10@9/0% |
| w0 | A | BIBI | 93/55/55/8.4909/262.4% | 3500/59/51.69% | 12@11/0% |

##### 1.2 前 60 秒 + 1m/5m K 线数据

**前 60 秒（中位 [范围]；分桶中位）**：

| 指标 | 全体（中位 [范围]） | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 笔数 | 58 [1–585] (p25 18.75, p75 100.5) | 93 | 69.5 | 10 |
| 买笔 | 36 [1–285] (p25 13, p75 75.25) | 73 | 47.5 | 7 |
| 卖笔 | 14.5 [0–300] (p25 3, p75 31.5) | 20 | 19.5 | 0 |
| 买额 BNB | 4.79 [0.001–35.9] (p25 1.41, p75 10.49) | 8.49 | 5.36 | 1 |
| 卖额 BNB | 2.19 [0–25.61] (p25 0.2, p75 4.16) | 3.07 | 2.58 | 0 |
| 钱包数 | 31 [1–235] (p25 13, p75 59.25) | 55 | 40 | 7 |
| 区块数 | 36.5 [1–123] (p25 12.5, p75 57.5) | 55 | 43 | 5 |
| 每块笔数 | 1.71 [1–4.76] (p25 1.33, p75 2.14) | 1.69 | 1.84 | 1.33 |
| 首块买钱包 | 1 [1–8] (p25 1, p75 2.25) | 1 | 1 | 1 |
| 首块买 BNB | 0.52 [0.001–8.48] (p25 0.29, p75 1) | 1 | 0.5 | 0.49 |
| 60s 涨跌% | 51.41 [-18.34–469.8] (p25 11.48, p75 171.3) | 128.7 | 50.78 | 8.98 |
| 60s 最大涨% | 82.94 [0–611.3] (p25 25.05, p75 228.5) | 210.5 | 82.94 | 11.63 |

**1m K 线 / 长时趋势（中位 [范围] 或计数）**：

| 指标 | 全体 | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 峰前 1m K 线根数 | 149.5 [9–1026] | 205 | 137 | 276 |
| 峰前涨根数 | 31.5 [2–644] | 32 | 25.5 | 48 |
| 峰前跌根数 | 22 [1–228] | 25 | 14.5 | 28 |
| 最大连涨根数 | 6 [1–28] | 5 | 5 | 8 |
| 峰前最大回撤% | 45.86 [20.47–81.71] | 51.69 | 46.27 | 44.69 |
| 峰前 ≥20% 回调次数 | 2 [1–6] | 2 | 2 | 2 |
| 见顶秒 | 4865 [175–334097] | 3500 | 3235 | 20233 |
| 见顶 1m 根序 | 80.5 [2–5568] | 58 | 53.5 | 337 |
| 5m K 线根数 | 59.5 [2–389] | 61 | 59 | 67 |
| 见顶 5m 根序 | 15.5 [0–1113] | 11 | 10.5 | 67 |
| tick 总时长 s | 61397 [491–346300] | 18247 | 101813 | 61141 |
| 峰值涨幅% | 891 [532.1–1391] | 872.2 | 828 | 1011 |
| 末价较首笔% | 856.6 [-14.47–1391] | 872.2 | 453.9 | 1010 |
| 末价较峰值回撤% | 0 [-90.95–0] | 0 | -35.63 | 0 |
| 首60s末至峰值涨幅% | 515.5 [66.05–1317] | 257.6 | 476.2 | 690.5 |
| 多段（secondLeg=true） | 76/76 | 11/11 | 46/46 | 19/19 |

**末价较峰值回撤风险（分桶）**：

| 桶 | n | 回撤中位% | ≤−50% 只数 | ≤−80% 只数 | drawdown=0 只数 | finalGain 中位% | maxGain 中位% |
|---|---:|---:|---:|---:|---:|---:|---:|
| A | 11 | 0 | 3 | 3 | 8 | 872.2 | 872.2 |
| B | 46 | -35.63 | 23 | 20 | 22 | 453.9 | 828 |
| D3 | 19 | 0 | 4 | 2 | 13 | 1010 | 1011 |

> 注：末端回撤 drawdownFromPeakPct = 末 tick 价 ÷ 峰值价 −1×100；B 多只能看到完整冲高后回吐；D3 中不少票末 tick 即峰值（drawdown=0），不能当作「未回吐」证据

##### 1.3 为什么不能立项（逐条对照方法论 §3.1）

| 门槛 | 结论 | 数据依据 |
|---|---|---|
| **C1 买点前可计算且可编码的链上特征（链上真实数据，非事后标签）** | **部分满足** | 形态描述可由现有 FA 键（mcapFromPeakPct、chg5/30/60Pct、priceMa60SlopePct、priceVsMean180Pct、relTrades60s/180s、actTotalBnb30s、tokenAgeSec、minMcap180s、holdersExDust、famous/smartLifetimeBuyN、fallLegSec、riseLegAmplPct、anchorTickIsBuy 等）部分表达；但「回调后再启动（多段拉升）」的定义性特征 pullbackCount20 / secondLeg 是离线全历史 1m K 线事后标签（newShapes.preBuyObservableFeatures 明确标 to_build，截至 A/B/D3 分桶时未建成 as-of fire 帧 FA 键），且 B 桶信号已经在现有类型上触发、D3 19 只 replayHits=[]（7 条有效激活买腿零命中），说明形态没有给出新的买点前可编码判据。 |
| **C2 样本足够（不止一两张，分桶后仍能支撑）** | **满足** | n=76（占 139 只金狗的 54.7%）；w0 35 / w1 41；A 11 / B 46 / D3 19；样本量本身足够，不是一两张票。 |
| **C3 跨窗同向（近期 w0/w1 可复现，且收益方向一致）** | **部分满足** | 形态分布两窗均有（w0 35：A3/B22/D3 10；w1 41：A8/B24/D3 9），但「同向」只体现在形态标签分布；B 46 只被拦未成交、D3 19 只无信号，没有任何可交易前向收益或引擎 A/B 的跨窗同向证据。B 桶回撤中位 −35.6%，23/46 回撤≥50%，20/46 回撤≥80%。 |
| **C4 与现有 pointType 差异清楚（新对象或同一对象的新点位，不冲突/不重复）** | **不满足** | 与现有类型高度重叠且不是新对象：A 桶 11 只由现有 4 类买腿买入（mm_early_organic_momentum 5 / high_hold_retail 3 / mm_early_confirm 2 / market_maker_late_pit 1）；B 桶 169 条信号全部来自现有类型（high_hold_retail 119 条、market_maker_regular_pit 32、mm_early_confirm 9、mm_early_organic_momentum 6、market_maker_late_pit 3）；B 主拒臂 high_hold_60s_band(54)/peak_dry(39)/mm_double_giant_block(10)/mm_early_low_exact_sell(8) 都是既有保护臂。台账/全信号静态显示这些臂多数为保护净值（如 high_hold_60s_band 的 [0,15] 带由 T317 续八三窗引擎 A/B 正向支持；GD-IP-1..6 复核维持 keep 29 条、豁免候选 2 条均需全信号静态+五窗 A/B），B 桶漏买属于既有门臂取舍而非类型缺失。 |
| **C5 有盈利来源与可设计的退出（非个别事后赢家，不依赖买点后信息）** | **不满足** | 盈利来源与退出无证据：B 46 只仅被拦、未成交，无法算出已实现收益；B 桶末价较峰值回撤中位 −35.6%（p25 −87%，20/46 ≥80% 回撤、23/46 ≥50%）；A 桶 11 只已由现有类型买入并由现有卖腿体系管理退出；D3 19 只零信号（replayHits=[]），无追入前向收益证据；全样本金狗最高涨幅 532%–1391% 是买点后的事后峰值（in-sample），不能直接作为买侧收益；本轮未跑五窗引擎 A/B（无合格候选）。 |

**盈利来源与退出评估**：B 桶 46 只被拦未成交、A 桶 11 只已买、D3 19 只零信号；B 桶回撤中位 -35.63%（≤−50% 23 只、≤−80% 20 只）；D3 回撤中位 0%。五窗引擎 A/B：未执行（无合格候选）。D3 零信号，无前向追入收益证据。

##### 1.4 如果未来要立项，需要补什么

- 先在 182 对 D3 19 只与 B 桶被拦票做 fire 帧因子重放，逐条定位 7 条有效买腿失配的子句；若失配只属「已覆盖类型门臂取舍」，按 §3.7 走既有臂阈值/豁免审计，不新建类型。
- 若坚持新对象：最小样本需在 w0/w1 各自 ≥10 只（合计 ≥20–30 只）独立票、跨 ≥2 个窗口同向，且须与 high_hold_retail / market_maker_* / mm_early_* 现有命中零重叠（同票不同点位也要说清触发次序与预算竞争）。
- 必须有买点前 as-of 可计算的链上因子（如 fire 帧可得的回调深度/回调次数/二次启动确认），不得用事后 pullbackCount20/secondLeg 标签；新增 FA 键须按全流程单测/白名单/热路径验证。
- 必须给出可设计的退出（首真触发、硬止损/确认窗）与正向前向/引擎五窗 A/B 证据（要求逐窗不为负、近期 w0/w1 不回归、右尾保护通过），当前为 0 证据。

#### 2. `instant_spike` — 首2分钟急拉见顶（单段垂直脉冲）

**决策：不立项（不落-已否决）**。

**一句话最强证据**：n=24 但峰值中位仅 47s、全部 24/24 在 ≤120s 见顶，与 HHR 的 age≥180 结构性冲突；B 12 只被现有做市/早买/HHR 保护臂拦截（主拒 mm_notorious_holder 7 条、mm_early_low_exact_sell 6 条），D3 6 只 replayHits=[]；19/24 在末 tick 即峰值附近无法证明可持续，已观测的 5/24 均回吐≥80%，无任何追高正向证据/引擎 A/B。

**形态定义（原文）**：极短命脉冲：首分钟买卖笔数与成交额瞬间放大、价格直线上冲后见顶，几乎没有 5m 级别延续（多数代币 tick 历史仅 1 分钟左右）。 开盘即爆发：首60s 中位 ~141 笔（买 115.5/卖 22.5）、买额 ~22.1 BNB/卖 5.46 BNB、93.5 钱包、45.5 块（每块 3.8 笔）、首块买 2 钱包/1.21 BNB，60s 价格已 +666%（首60s 内最大涨 703%）。

##### 2.1 样本与分布

- 样本：**n=24**（占 139 只金狗 **17.3%**）；w0 **10** / w1 **14**。
- 分桶：**A 6 / B 12 / C 0 / D3 6**（C=0、D4=0）；D3 占全 39 只零信号金狗的 **15.4%**，B 占全 75 只 B 的 **16%**，A 占全 25 只 A 的 **24%**。
- 分窗分桶：w0 = A2/B7/D3 1；w1 = A4/B5/D3 5。平台：flap 24。
- A 桶已买类型：mm_early_organic_momentum(4)、market_maker_rhythm_pit(1)、high_momentum_cool_turnover(1)。
- B 桶（12 只 / 40 条信号）：信号点类型 market_maker_regular_pit(22)、high_hold_retail(7)、mm_early_organic_momentum(5)、mm_early_confirm(3)、high_momentum_cool_turnover(3)。
  - 主拒臂（信号数）：mm_notorious_holder(7)、mm_early_low_exact_sell(6)、mm_fast_block_pull(4)、mm_heavy_sell_pressure(4)、high_hold_60s_band(4)、mm_double_giant_block(3)、mm_pulse_leg(3)、mm_giant_buy_block(2)、high_hold_peak_dry(2)、mm_dev_partial_sell(2)、dev_unwound(1)、mm_holder_recent4_weak(1)。
  - sole 臂（信号数）：mm_early_low_exact_sell(5)、high_hold_ma60_deep_fall(1)、high_hold_60s_band(1)；B 中拥有 ≥1 条 sole 信号的票数 4/12。
  - 全部拦截臂（信号数，前 12）：mm_big_block_buy(14)、mm_double_giant_block(11)、mm_notorious_holder(10)、mm_early_low_exact_sell(9)、mm_machine_net_buy_heavy(9)、mm_holder_recent4_weak(8)、mm_giant_buy_block(7)、mm_fast_block_pull(6)、mm_pulse_leg(6)、mm_multi_wallet_bundle(5)、mm_heavy_sell_pressure(4)、mm_dev_partial_sell(4)。
  - 说明：B 桶全部 primaryGate=fp（统一因子门层显式激活臂）；sole=该信号 blockedGates 仅 1 臂（单臂放宽可放行该条信号，不等于整票放行）。
- D3（6 只）：replayHits=[] 的票数 **6/6**；tickCount 中位 89（范围 58–145）；在实验有效激活的 7 条买腿 condition 上重放零命中（replayHits=[]）；主包 11 条买腿中 P21/P22/P23/P32 4 条未激活不参与重放。

**代表票**：

| 窗口 | 桶 | 代号 | 地址 | 最高涨幅% | 桶内关键证据（A=买入类型/腿；B=主拒/sole/全部拦截臂；D3=零腿命中） |
|---|---|---|---|---:|---|
| w0 | D/D3 | 电子羊 | `0x8538cdd6fd820cee7d89a39673c34f6fda007777` | 1176.62 | replayHits=[]（零腿命中），tickCount=73，sub=D3 |
| w0 | A | 大孜然 | `0x806c8c6027205654392eae85f99aea3843887777` | 1159.07 | 已买：mm_early_organic_momentum/buy_5_24 |
| w0 | B | 嗅嗅 | `0x7221bc8bd0230c1c021e372320bc98f62ab57777` | 999.11 | 主拒：mm_notorious_holder；sole：无；全部臂(11)：mm_notorious_holder、mm_double_giant_block、mm_big_block_buy、mm_pulse_leg、mm_holder_recent4_weak、mm_early_high_ath、mm_early_low_exact_sell、mm_dev_partial_sell、mm_first_big_buy_blocks、mm_fast_block_pull、mm_multi_wallet_bundle；无 sole 信号（全部为多臂共拦；单臂放宽不放行） |
| w0 | B | SPACE SHEEP | `0x4f1e81a9d5b9212ebb8542657bff153592f77777` | 1159.07 | 主拒：mm_early_low_exact_sell、mm_fast_block_pull；sole：mm_early_low_exact_sell；全部臂(3)：mm_early_low_exact_sell、mm_fast_block_pull、mm_multi_wallet_bundle；存在 sole 信号臂：mm_early_low_exact_sell；全部被拦信号同为单臂 sole=false |

**代表票的形态指标（现算）**：

| 窗口 | 桶 | 代号 | 首60s 笔/钱包/块/买BNB/涨跌% | 见顶s/1m根/峰前回撤% | 5m根@峰根/末价DD% |
|---|---|---|---|---|---|
| w0 | D/D3 | 电子羊 | 73/58/37/20.8095/1177% | 22/1/0% | 1@0/0% |
| w0 | A | 大孜然 | 135/126/46/12.6162/771.2% | 63/2/0% | 1@0/0% |
| w0 | B | 嗅嗅 | 562/213/118/38.3293/464.9% | 65/2/0% | 1@0/0% |
| w0 | B | SPACE SHEEP | 125/109/45/9.5688/498.3% | 120/3/0% | 1@0/0% |

##### 2.2 前 60 秒 + 1m/5m K 线数据

**前 60 秒（中位 [范围]；分桶中位）**：

| 指标 | 全体（中位 [范围]） | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 笔数 | 141 [9–562] (p25 110.3, p75 191.5) | 139 | 193 | 89 |
| 买笔 | 115.5 [3–302] (p25 96.5, p75 135.3) | 114 | 138.5 | 83.5 |
| 卖笔 | 22.5 [0–260] (p25 11.75, p75 62.75) | 21.5 | 61 | 8.5 |
| 买额 BNB | 22.07 [1.3–38.33] (p25 15.13, p75 27.52) | 14.81 | 24.8 | 18.98 |
| 卖额 BNB | 5.46 [0–23.56] (p25 2.87, p75 10.42) | 4.65 | 10.62 | 2.54 |
| 钱包数 | 93.5 [7–213] (p25 70.75, p75 110.8) | 86 | 109.5 | 67 |
| 区块数 | 45.5 [3–118] (p25 22.75, p75 74.25) | 48 | 71 | 22.5 |
| 每块笔数 | 3.8 [1.91–6.59] (p25 2.58, p75 4.78) | 2.9 | 3.8 | 4.7 |
| 首块买钱包 | 2 [1–59] (p25 1, p75 5) | 2.5 | 1 | 7 |
| 首块买 BNB | 1.21 [0.05–9.33] (p25 0.45, p75 1.61) | 0.48 | 0.99 | 3.91 |
| 60s 涨跌% | 666.1 [-21.35–1177] (p25 389.4, p75 983.1) | 582.3 | 532 | 901.4 |
| 60s 最大涨% | 703 [7.1–1177] (p25 482, p75 983.1) | 599.3 | 560.3 | 901.4 |

**1m K 线 / 长时趋势（中位 [范围] 或计数）**：

| 指标 | 全体 | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 峰前 1m K 线根数 | 2 [1–282] | 2 | 2 | 1 |
| 峰前涨根数 | 1 [1–3] | 2 | 1.5 | 1 |
| 峰前跌根数 | 0 [0–1] | 0 | 0 | 0 |
| 最大连涨根数 | 1 [1–3] | 2 | 1.5 | 1 |
| 峰前最大回撤% | 0 [0–31.27] | 0 | 0 | 0 |
| 峰前 ≥20% 回调次数 | 0 [0–1] | 0 | 0 | 0 |
| 见顶秒 | 47 [9–120] | 74.5 | 65 | 18.5 |
| 见顶 1m 根序 | 0.5 [0–2] | 1 | 1 | 0 |
| 5m K 线根数 | 1 [1–121] | 1 | 1 | 1 |
| 见顶 5m 根序 | 0 [0–0] | 0 | 0 | 0 |
| tick 总时长 s | 64 [9–78319] | 77 | 87.5 | 18.5 |
| 峰值涨幅% | 988.2 [544.7–1200] | 1054 | 951.7 | 986 |
| 末价较首笔% | 988.2 [-16.84–1200] | 1054 | 951.7 | 986 |
| 末价较峰值回撤% | 0 [-88.08–0] | 0 | 0 | 0 |
| 首60s末至峰值涨幅% | 28.57 [0–1200] | 37.61 | 43.55 | 0 |
| 多段（secondLeg=true） | 0/24 | 0/6 | 0/12 | 0/6 |

**末价较峰值回撤风险（分桶）**：

| 桶 | n | 回撤中位% | ≤−50% 只数 | ≤−80% 只数 | drawdown=0 只数 | finalGain 中位% | maxGain 中位% |
|---|---:|---:|---:|---:|---:|---:|---:|
| A | 6 | 0 | 2 | 2 | 4 | 1054 | 1054 |
| B | 12 | 0 | 3 | 3 | 9 | 951.7 | 951.7 |
| D3 | 6 | 0 | 0 | 0 | 6 | 986 | 986 |

> 注：末端回撤 drawdownFromPeakPct = 末 tick 价 ÷ 峰值价 −1×100；B 多只能看到完整冲高后回吐；D3 中不少票末 tick 即峰值（drawdown=0），不能当作「未回吐」证据

##### 2.3 为什么不能立项（逐条对照方法论 §3.1）

| 门槛 | 结论 | 数据依据 |
|---|---|---|
| **C1 买点前可计算且可编码的链上特征（链上真实数据，非事后标签）** | **部分满足** | 可用的买点前链上键存在（tokenAgeSec、chg5/30/60Pct、actTotalBnb、actTrades、tradesPerSecSinceLaunch、maxBlockBuyBnb、riseConcentrationPct、tradedBlkChg10Pct、firstBlockRiseFromLaunchPct、firstBlockBuyAmountSharePct、firstBlockBuySupplyPct、bundle2WalletBnbSharePct、gmgnRouterBuySharePct、riseSpeed、buyCount），但「首 2 分钟垂直脉冲见顶」是事后形状：峰值全部落在 9–120s（中位 47s），买点必须在峰值前识别；D3 6 只 replayHits=[]（7 条有效买腿零命中），没有给出可将此形态与现有类型区分开的 as-of 触发判据。 |
| **C2 样本足够（不止一两张，分桶后仍能支撑）** | **部分满足** | 总 n=24（占 17.3%，w0 10 / w1 14）跨两窗；但分桶后 A 6 / B 12 / D3 6，D3 w0 仅 1 只、w1 5 只；B 12 只 40 条信号又分散在十余条主拒臂（最高 mm_notorious_holder 7 条），单臂样本更薄；B 主拒臂 sole 信号仅 mm_early_low_exact_sell 5 条、high_hold_ma60_deep_fall 1 条、high_hold_60s_band 1 条。 |
| **C3 跨窗同向（近期 w0/w1 可复现，且收益方向一致）** | **部分满足** | 形态两窗均出现（w0 10 / w1 14），B 桶 w0 7 / w1 5，D3 w0 1 / w1 5；但无任何前向收益或引擎 A/B 的「同向为正」证据；D3 样本 w0 仅 1 只，跨窗均向不足。 |
| **C4 与现有 pointType 差异清楚（新对象或同一对象的新点位，不冲突/不重复）** | **不满足** | 与现有类型结构冲突/被覆盖：A 6 只已由现有 3 类买入；B 40 条信号来自现有 5 类；主拒臂全部是既有做市/早买/HHR 保护臂（mm_notorious_holder 7、mm_early_low_exact_sell 6、mm_fast_block_pull 4、mm_heavy_sell_pressure 4、high_hold_60s_band 4、mm_double_giant_block 3、mm_pulse_leg 3 等）。峰值全部 ≤120s 早于 HHR 的 tokenAgeSec≥180，不能作为 HHR 变体；单段垂直脉冲已被做市系/路由/捆绑/原数卖回等保护臂覆盖。 |
| **C5 有盈利来源与可设计的退出（非个别事后赢家，不依赖买点后信息）** | **不满足** | B 12 只被拦未成交；D3 6 只零信号；19/24 只末 tick 与峰值同点（drawdown 0），5/24 已观测回撤 ≥50% 且全部 ≥80%，峰值后持续性与退出设计无证据；A 6 只由既有卖腿体系管理；未跑五窗引擎 A/B（无合格候选）。追高「≤120s 垂直脉冲」缺少事前正收益证据，且与 HHR age 门槛互斥。 |

**盈利来源与退出评估**：B 桶 12 只被拦未成交、A 桶 6 只已买、D3 6 只零信号；B 桶回撤中位 0%（≤−50% 3 只、≤−80% 3 只）；D3 回撤中位 0%。五窗引擎 A/B：未执行（无合格候选）。D3 零信号，无前向追入收益证据。

##### 2.4 如果未来要立项，需要补什么

- 先对 D3 6 只与 B 12 只做 fire 帧因子重放，定位 7 条有效买腿失配子句；明确是否有任何 as-of 因子能在峰值前（≤120s 内）发出可交易信号。
- 若做新类型：最小样本需 w0/w1 各 ≥10 只（合计 ≥20–30 只独立票）且跨两窗同向；须与 HHR（age≥180）明确分开，与现有 mm_early_* / regular / cool_turnover 零重叠或说明增量。
- 必须给出峰值前可计算的 as-of 链上特征（不是「峰值时长」事后标签），并设计针对快速见顶的硬退出（如 T+秒级硬出口），证明计入滑点/卖出确认窗后正向前向收益。
- 需全信号静态审计 + 五窗引擎 A/B（近期 w0/w1 不得回归、右尾保护通过）；当前无任何引擎 A/B 或正收益证据。

#### 3. `fast_ladder` — 快速阶梯拉升（5–10 分钟见顶）

**决策：不立项（不落-已否决）**。

**一句话最强证据**：n=20（w0 6/w1 14 偏 w1），全样本 20/20 在 122–599s 见顶（中位 287s）、峰前回撤中位仅 5.8%；B 桶 10 只见顶后末价较峰值回撤中位 −83.2%（7/10 回吐≥80%），A 6 只与 B 44 条信号都被现有 types 覆盖（主拒 high_hold_60s_band 11 条、peak_dry 8 条），D3 4 只 replayHits=[]；追高亏损风险高且无正收益/引擎 A/B。

**形态定义（原文）**：快速阶梯：几分钟内多级台阶平滑拉升至顶部（峰前回撤很小），多数 B 金狗见顶后回吐八成以上。 首60s 较活跃（中位 ~98.5 笔、买 65.5/卖 36.5、买额 11.2 BNB/卖 5.0 BNB、59 钱包、56 块、每块 2.37 笔、首块 1 钱包/0.41 BNB，60s 已 +187%）；随后呈台阶式上行。

##### 3.1 样本与分布

- 样本：**n=20**（占 139 只金狗 **14.4%**）；w0 **6** / w1 **14**。
- 分桶：**A 6 / B 10 / C 0 / D3 4**（C=0、D4=0）；D3 占全 39 只零信号金狗的 **10.3%**，B 占全 75 只 B 的 **13.3%**，A 占全 25 只 A 的 **24%**。
- 分窗分桶：w0 = A2/B3/D3 1；w1 = A4/B7/D3 3。平台：flap 18、fourmeme 2。
- A 桶已买类型：high_momentum_cool_turnover(2)、market_maker_regular_pit(2)、mm_early_organic_momentum(1)、high_hold_retail(1)。
- B 桶（10 只 / 44 条信号）：信号点类型 high_hold_retail(21)、market_maker_regular_pit(17)、mm_early_organic_momentum(3)、mm_early_confirm(2)、high_momentum_cool_turnover(1)。
  - 主拒臂（信号数）：high_hold_60s_band(11)、high_hold_peak_dry(8)、mm_heavy_sell_pressure(4)、mm_giant_buy_block(4)、mm_double_giant_block(3)、mm_pulse_leg(2)、mm_fast_block_pull(2)、mm_low_block_liquidity(2)、mm_notorious_holder(2)、mm_early_low_exact_sell(1)、mm_first_big_buy_blocks(1)、mm_multi_wallet_bundle(1)。
  - sole 臂（信号数）：mm_early_low_exact_sell(1)、mm_first_big_buy_blocks(1)、mm_machine_net_buy_heavy(1)、mm_multi_wallet_bundle(1)、high_hold_holder_shrink(1)；B 中拥有 ≥1 条 sole 信号的票数 4/10。
  - 全部拦截臂（信号数，前 12）：high_hold_60s_band(14)、high_hold_holder_shrink(13)、mm_double_giant_block(10)、mm_multi_wallet_bundle(10)、mm_machine_net_buy_heavy(10)、mm_big_block_buy(9)、high_hold_ma60_deep_fall(8)、high_hold_peak_dry(8)、mm_holder_recent4_weak(7)、mm_giant_buy_block(6)、mm_big_buyer_dumping(5)、mm_heavy_sell_pressure(4)。
  - 说明：B 桶全部 primaryGate=fp（统一因子门层显式激活臂）；sole=该信号 blockedGates 仅 1 臂（单臂放宽可放行该条信号，不等于整票放行）。
- D3（4 只）：replayHits=[] 的票数 **4/4**；tickCount 中位 315.5（范围 273–662）；在实验有效激活的 7 条买腿 condition 上重放零命中（replayHits=[]）；主包 11 条买腿中 P21/P22/P23/P32 4 条未激活不参与重放。

**代表票**：

| 窗口 | 桶 | 代号 | 地址 | 最高涨幅% | 桶内关键证据（A=买入类型/腿；B=主拒/sole/全部拦截臂；D3=零腿命中） |
|---|---|---|---|---:|---|
| w1 | B | PEPEOW | `0x8c378067c90994b731929f8dd76dce4abd8f7777` | 1191.35 | 主拒：mm_first_big_buy_blocks、mm_pulse_leg、mm_fast_block_pull；sole：mm_first_big_buy_blocks；全部臂(6)：mm_first_big_buy_blocks、mm_pulse_leg、mm_multi_wallet_bundle、mm_machine_net_buy_heavy、mm_fast_block_pull、mm_tail_quiet；存在 sole 信号臂：mm_first_big_buy_blocks；全部被拦信号同为单臂 sole=false |
| w1 | D/D3 | 你放羊过来 | `0xce257a2d3af5b854c918781309bb57e1bff47777` | 1169.11 | replayHits=[]（零腿命中），tickCount=662，sub=D3 |
| w1 | D/D3 | PI | `0x343bf4189679f77a0a507e3a76f7a4b5ecef7777` | 746.27 | replayHits=[]（零腿命中），tickCount=285，sub=D3 |
| w1 | A | QRM | `0x1e290c1e746ce85098c47f4de49bee78dd327777` | 1151.84 | 已买：high_momentum_cool_turnover/buy_6_25 |

**代表票的形态指标（现算）**：

| 窗口 | 桶 | 代号 | 首60s 笔/钱包/块/买BNB/涨跌% | 见顶s/1m根/峰前回撤% | 5m根@峰根/末价DD% |
|---|---|---|---|---|---|
| w1 | B | PEPEOW | 73/45/29/4.775/98.75% | 599/9/16.81% | 2@1/0% |
| w1 | D/D3 | 你放羊过来 | 103/62/57/11.726/287.7% | 211/4/0% | 1@0/0% |
| w1 | D/D3 | PI | 75/40/38/10.6855/156.3% | 134/3/0% | 1@0/0% |
| w1 | A | QRM | 44/36/26/5.2802/163.9% | 315/6/16.39% | 2@1/0% |

##### 3.2 前 60 秒 + 1m/5m K 线数据

**前 60 秒（中位 [范围]；分桶中位）**：

| 指标 | 全体（中位 [范围]） | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 笔数 | 98.5 [23–913] (p25 67.5, p75 220.3) | 172 | 87 | 89 |
| 买笔 | 65.5 [19–428] (p25 37.75, p75 131.3) | 115 | 62.5 | 58 |
| 卖笔 | 36.5 [1–485] (p25 16.5, p75 82) | 60 | 31 | 36 |
| 买额 BNB | 11.21 [2.06–58.04] (p25 6.45, p75 16.93) | 15.19 | 8.87 | 11.21 |
| 卖额 BNB | 5.02 [0.14–48.11] (p25 1.91, p75 9.65) | 7.42 | 5.18 | 4.03 |
| 钱包数 | 59 [19–330] (p25 37.5, p75 121) | 109.5 | 56 | 51 |
| 区块数 | 56 [18–131] (p25 27.5, p75 83.25) | 72.5 | 49 | 46.5 |
| 每块笔数 | 2.37 [1.28–6.97] (p25 1.82, p75 2.54) | 2.5 | 2.19 | 2.03 |
| 首块买钱包 | 1 [1–5] (p25 1, p75 4) | 4 | 1 | 2.5 |
| 首块买 BNB | 0.41 [0.03–1.83] (p25 0.22, p75 1.26) | 1 | 0.23 | 0.95 |
| 60s 涨跌% | 187.4 [45.03–426.3] (p25 116.5, p75 280.4) | 256.6 | 140.6 | 275.3 |
| 60s 最大涨% | 232.4 [45.03–576.5] (p25 147.7, p75 308.4) | 312.4 | 185.1 | 280 |

**1m K 线 / 长时趋势（中位 [范围] 或计数）**：

| 指标 | 全体 | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 峰前 1m K 线根数 | 7.5 [3–375] | 5.5 | 102.5 | 4 |
| 峰前涨根数 | 4 [3–6] | 4 | 5 | 3.5 |
| 峰前跌根数 | 1 [0–3] | 0.5 | 1.5 | 0 |
| 最大连涨根数 | 3 [1–5] | 3.5 | 3 | 3.5 |
| 峰前最大回撤% | 5.79 [0–19] | 2.06 | 14.88 | 0 |
| 峰前 ≥20% 回调次数 | 0 [0–0] | 0 | 0 | 0 |
| 见顶秒 | 287 [122–599] | 242.5 | 317 | 212 |
| 见顶 1m 根序 | 4 [2–9] | 3.5 | 5 | 3 |
| 5m K 线根数 | 2 [1–184] | 1.5 | 51 | 1 |
| 见顶 5m 根序 | 0 [0–1] | 0 | 1 | 0 |
| tick 总时长 s | 457 [122–324221] | 297.5 | 109861 | 212 |
| 峰值涨幅% | 907.9 [501.4–1191] | 1088 | 618.3 | 1140 |
| 末价较首笔% | 907.9 [-8.45–1191] | 1088 | 13.11 | 1140 |
| 末价较峰值回撤% | 0 [-86.22–0] | 0 | -83.21 | 0 |
| 首60s末至峰值涨幅% | 233.3 [59.62–549.7] | 204.4 | 254.2 | 228.8 |
| 多段（secondLeg=true） | 0/20 | 0/6 | 0/10 | 0/4 |

**末价较峰值回撤风险（分桶）**：

| 桶 | n | 回撤中位% | ≤−50% 只数 | ≤−80% 只数 | drawdown=0 只数 | finalGain 中位% | maxGain 中位% |
|---|---:|---:|---:|---:|---:|---:|---:|
| A | 6 | 0 | 2 | 2 | 4 | 1088 | 1088 |
| B | 10 | -83.21 | 7 | 7 | 3 | 13.11 | 618.3 |
| D3 | 4 | 0 | 0 | 0 | 4 | 1140 | 1140 |

> 注：末端回撤 drawdownFromPeakPct = 末 tick 价 ÷ 峰值价 −1×100；B 多只能看到完整冲高后回吐；D3 中不少票末 tick 即峰值（drawdown=0），不能当作「未回吐」证据

##### 3.3 为什么不能立项（逐条对照方法论 §3.1）

| 门槛 | 结论 | 数据依据 |
|---|---|---|
| **C1 买点前可计算且可编码的链上特征（链上真实数据，非事后标签）** | **部分满足** | 现有 FA 键（tradedBlkChg10Pct/maxBlockBuyBnb/riseConcentrationPct/riseSpeed/tradesPerSecSinceLaunch/blockGapLe1Pct16/bundle2WalletBnbSharePct/chg30Pct/chg60Pct 等）可描述阶梯与早期动能，但「5–10 分钟见顶的阶梯拉升」本身依赖事后全史峰值（timeToPeakSec 122–599s、峰前最大回撤中位 5.8%）；D3 4 只 replayHits=[]（7 条有效买腿零命中），没有买点前 as-of 判据证明可在此形态上独立触发。 |
| **C2 样本足够（不止一两张，分桶后仍能支撑）** | **部分满足** | 总 n=20（14.4%），但 w0 仅 6、w1 14（窗口集中 w1）；A 6 / B 10 / D3 4；D3 w0 1 / w1 3；B 10 只 44 条信号分散在多条主拒臂，分桶后单格样本薄。 |
| **C3 跨窗同向（近期 w0/w1 可复现，且收益方向一致）** | **部分满足** | 形态两窗均出现（w0 6 / w1 14），但 w0 仅 6 只、w1 集中 14 只；无前向收益/引擎证据支持跨窗同向为正。 |
| **C4 与现有 pointType 差异清楚（新对象或同一对象的新点位，不冲突/不重复）** | **不满足** | A 6 只与 B 44 条信号均由现有 4–5 类触发/买入；B 主拒 high_hold_60s_band(11)/high_hold_peak_dry(8) 等既有 HHR 臂与 mm_heavy_sell_pressure(4)/mm_giant_buy_block(4) 等做市保护臂。它与 high_momentum_cool_turnover / regular / 早买系高度重叠，不是新对象；B 漏买属既有门臂保护取舍。 |
| **C5 有盈利来源与可设计的退出（非个别事后赢家，不依赖买点后信息）** | **不满足** | B 10 只见顶后末价较峰值回撤中位 −83.2%（7/10 回吐≥80%，finalGainPct 中位仅 +13.1% vs maxGainPct 中位 +618.3%）；追买风险极高；A 6 只由现有卖腿管理；D3 4 只无信号；未跑五窗引擎 A/B，无正向前向/退出证据。 |

**盈利来源与退出评估**：B 桶 10 只被拦未成交、A 桶 6 只已买、D3 4 只零信号；B 桶回撤中位 -83.21%（≤−50% 7 只、≤−80% 7 只）；D3 回撤中位 0%。五窗引擎 A/B：未执行（无合格候选）。D3 零信号，无前向追入收益证据。

##### 3.4 如果未来要立项，需要补什么

- 在 182 对 D3 4 只与 B 10 只做 fire 帧因子重放，确认失配子句并检查是否能在第一/第二台阶（峰值前）以 as-of 因子触发。
- 若提案：需 w0/w1 各 ≥10 只（合计 ≥20–30 只）独立票、跨 ≥2 窗同向，且与 high_momentum_cool_turnover / market_maker_regular_pit / mm_early_* 不重叠或明确增量。
- 必须提供买点前 as-of 特征与专门退出设计（针对见顶后 -83% 回吐的硬止损/确认窗），并证明正向前向收益；不得用事后峰值时长作判据。
- 须全信号静态复核 + 五窗引擎 A/B（红线 15/16），当前为未验证/不能直接立项。

#### 4. `steady_climb` — 稳步爬升（低回撤长时上行）

**决策：不立项（不落-已否决）**。

**一句话最强证据**：n=10（w0 6/w1 4）样本过薄；B 4 只 16 条信号有 9 条来自 high_hold_retail（主拒 mm_double_giant_block/high_hold_60s_band/peak_dry 等），D3 4 只 replayHits=[]；全样本末价较峰值回撤中位 −75.4%（7/10 ≥50%、4/10 ≥80%），与 HHR 机制重叠且无独立正收益/引擎 A/B。

**形态定义（原文）**：平稳慢牛：开盘不极端、随后多分钟/多小时低回撤持续爬升；本组末价多回吐。 首60s 活跃度中等（中位 ~60.5 笔、买 41.5/卖 20、买额 5.73 BNB/卖 0.81 BNB、37 钱包、47 块、每块 2.25 笔、首块 1 钱包/0.115 BNB，60s +88.6%）；随后低回撤慢涨。

##### 4.1 样本与分布

- 样本：**n=10**（占 139 只金狗 **7.2%**）；w0 **6** / w1 **4**。
- 分桶：**A 2 / B 4 / C 0 / D3 4**（C=0、D4=0）；D3 占全 39 只零信号金狗的 **10.3%**，B 占全 75 只 B 的 **5.3%**，A 占全 25 只 A 的 **8%**。
- 分窗分桶：w0 = A2/B2/D3 2；w1 = A0/B2/D3 2。平台：flap 10。
- A 桶已买类型：mm_early_organic_momentum(1)、mm_early_confirm(1)。
- B 桶（4 只 / 16 条信号）：信号点类型 high_hold_retail(9)、market_maker_regular_pit(6)、mm_early_confirm(1)。
  - 主拒臂（信号数）：mm_double_giant_block(4)、high_hold_60s_band(4)、high_hold_peak_dry(3)、mm_notorious_holder(3)、high_hold_ma60_deep_fall(1)、high_hold_thin_roundtrip(1)。
  - sole 臂（信号数）：high_hold_60s_band(2)；B 中拥有 ≥1 条 sole 信号的票数 1/4。
  - 全部拦截臂（信号数，前 12）：high_hold_60s_band(5)、mm_double_giant_block(4)、high_hold_near_peak_high_cap(4)、mm_pulse_leg(3)、mm_big_block_buy(3)、high_hold_peak_dry(3)、high_hold_mean180_premium(3)、high_hold_thin_roundtrip(3)、mm_notorious_holder(3)、high_hold_gap90(3)、mm_big_buyer_dumping(2)、mm_early_low_exact_sell(1)。
  - 说明：B 桶全部 primaryGate=fp（统一因子门层显式激活臂）；sole=该信号 blockedGates 仅 1 臂（单臂放宽可放行该条信号，不等于整票放行）。
- D3（4 只）：replayHits=[] 的票数 **4/4**；tickCount 中位 5807（范围 661–9171）；在实验有效激活的 7 条买腿 condition 上重放零命中（replayHits=[]）；主包 11 条买腿中 P21/P22/P23/P32 4 条未激活不参与重放。

**代表票**：

| 窗口 | 桶 | 代号 | 地址 | 最高涨幅% | 桶内关键证据（A=买入类型/腿；B=主拒/sole/全部拦截臂；D3=零腿命中） |
|---|---|---|---|---:|---|
| w0 | D/D3 | 币安人不打羊 | `0x32e51de0ff6c307371ceac7383aec04ee0d87777` | 1179.91 | replayHits=[]（零腿命中），tickCount=3481，sub=D3 |
| w0 | A | FLOOR | `0x3ee70b611952c6fcf1dcc8511263395f90897777` | 1152.36 | 已买：mm_early_organic_momentum/buy_5_24 |
| w1 | D/D3 | 祥绵绵 | `0xd257a47be9b7c7534573b5191863364e18487777` | 737.9 | replayHits=[]（零腿命中），tickCount=9171，sub=D3 |
| w1 | B | 建 | `0x937f51b3761b85176f4317157d7b5111a3207777` | 1083.91 | 主拒：mm_notorious_holder；sole：无；全部臂(3)：mm_notorious_holder、mm_pulse_leg、mm_holder_recent4_weak；无 sole 信号（全部为多臂共拦；单臂放宽不放行） |

**代表票的形态指标（现算）**：

| 窗口 | 桶 | 代号 | 首60s 笔/钱包/块/买BNB/涨跌% | 见顶s/1m根/峰前回撤% | 5m根@峰根/末价DD% |
|---|---|---|---|---|---|
| w0 | D/D3 | 币安人不打羊 | 61/47/37/3.4764/108.3% | 4473/72/19.52% | 15@14/0% |
| w0 | A | FLOOR | 161/106/72/18.0545/443.1% | 828/14/11.51% | 3@2/0% |
| w1 | D/D3 | 祥绵绵 | 19/16/18/0.2458/6.06% | 11648/848/18.9% | 332@38/-77% |
| w1 | B | 建 | 355/175/94/26.2994/432% | 150/3/14.94% | 1@0/0% |

##### 4.2 前 60 秒 + 1m/5m K 线数据

**前 60 秒（中位 [范围]；分桶中位）**：

| 指标 | 全体（中位 [范围]） | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 笔数 | 60.5 [18–355] (p25 31.5, p75 174.5) | 170 | 166.5 | 36 |
| 买笔 | 41.5 [16–198] (p25 27.75, p75 113.3) | 106.5 | 95 | 28.5 |
| 卖笔 | 20 [0–157] (p25 4.75, p75 74.75) | 63.5 | 71.5 | 7 |
| 买额 BNB | 5.73 [0.25–26.3] (p25 1.43, p75 16.39) | 14.72 | 10.81 | 2.77 |
| 卖额 BNB | 0.81 [0–16.73] (p25 0.2, p75 8.15) | 7.7 | 7.22 | 0.26 |
| 钱包数 | 37 [15–175] (p25 17.75, p75 97.25) | 88.5 | 80.5 | 25 |
| 区块数 | 47 [7–94] (p25 22.75, p75 70.5) | 69 | 74 | 27.5 |
| 每块笔数 | 2.25 [1.06–3.86] (p25 1.27, p75 2.88) | 2.48 | 2.59 | 1.4 |
| 首块买钱包 | 1 [1–4] (p25 1, p75 1) | 2.5 | 1 | 1 |
| 首块买 BNB | 0.12 [0.02–0.78] (p25 0.05, p75 0.48) | 0.46 | 0.26 | 0.05 |
| 60s 涨跌% | 88.55 [6.06–443.1] (p25 16.28, p75 374.9) | 255.9 | 145.6 | 59.93 |
| 60s 最大涨% | 138.5 [6.06–519.7] (p25 31.85, p75 384.5) | 305.9 | 173.1 | 69.52 |

**1m K 线 / 长时趋势（中位 [范围] 或计数）**：

| 指标 | 全体 | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 峰前 1m K 线根数 | 204.5 [3–848] | 149 | 140 | 290 |
| 峰前涨根数 | 18 [2–114] | 11 | 10 | 55 |
| 峰前跌根数 | 6 [1–38] | 4 | 5.5 | 20.5 |
| 最大连涨根数 | 6 [1–12] | 4.5 | 4.5 | 9.5 |
| 峰前最大回撤% | 15.3 [11.51–19.89] | 15.7 | 14.5 | 17.28 |
| 峰前 ≥20% 回调次数 | 0 [0–0] | 0 | 0 | 0 |
| 见顶秒 | 1680 [150–86286] | 880 | 877 | 8061 |
| 见顶 1m 根序 | 27.5 [2–1438] | 14 | 14.5 | 134 |
| 5m K 线根数 | 82.5 [1–332] | 68.5 | 62.5 | 151 |
| 见顶 5m 根序 | 5 [0–287] | 2.5 | 2.5 | 26 |
| tick 总时长 s | 84601 [150–322487] | 39736 | 107622 | 145873 |
| 峰值涨幅% | 678.7 [532.4–1180] | 864.7 | 603 | 798 |
| 末价较首笔% | 85.02 [1.91–1180] | 614.9 | 112.4 | 57.9 |
| 末价较峰值回撤% | -75.41 [-89.36–0] | -36.91 | -69.99 | -78.77 |
| 首60s末至峰值涨幅% | 384 [84.38–690.1] | 215.9 | 303.8 | 490.7 |
| 多段（secondLeg=true） | 0/10 | 0/2 | 0/4 | 0/4 |

**末价较峰值回撤风险（分桶）**：

| 桶 | n | 回撤中位% | ≤−50% 只数 | ≤−80% 只数 | drawdown=0 只数 | finalGain 中位% | maxGain 中位% |
|---|---:|---:|---:|---:|---:|---:|---:|
| A | 2 | -36.91 | 1 | 0 | 1 | 614.9 | 864.7 |
| B | 4 | -69.99 | 3 | 2 | 1 | 112.4 | 603 |
| D3 | 4 | -78.77 | 3 | 2 | 1 | 57.9 | 798 |

> 注：末端回撤 drawdownFromPeakPct = 末 tick 价 ÷ 峰值价 −1×100；B 多只能看到完整冲高后回吐；D3 中不少票末 tick 即峰值（drawdown=0），不能当作「未回吐」证据

##### 4.3 为什么不能立项（逐条对照方法论 §3.1）

| 门槛 | 结论 | 数据依据 |
|---|---|---|
| **C1 买点前可计算且可编码的链上特征（链上真实数据，非事后标签）** | **部分满足** | HHR 相关买点前键已存在（tokenAgeSec、minMcap180s、relTrades180s、holdersExDust、famousLifetimeBuyN、smartLifetimeBuyN、chg60Pct、priceVsMean180Pct、priceMa60SlopePct 等），但「低回撤长时平稳爬升」分型依赖事后全历史（maxDrawdownBeforePeakPct 11.5–19.9%、pullbackCount20 全为 0、timeToPeakSec 150–86286），D3 4 只 replayHits=[]（7 条有效买腿零命中），没有独立于现有 HHR 的 as-of 判据。 |
| **C2 样本足够（不止一两张，分桶后仍能支撑）** | **不满足** | n=10（占 7.2%），w0 6 / w1 4；A 2 / B 4 / D3 4；每桶仅 2–4 只，统计量不足以支撑立项。 |
| **C3 跨窗同向（近期 w0/w1 可复现，且收益方向一致）** | **部分满足** | 两窗均有分布（w0 A2/B2/D3 2；w1 B2/D3 2），但单格仅 2 只且无正向前向/引擎证据；全样本末价回撤中位 −75.4%，7/10 回吐≥50%，4/10 ≥80%。 |
| **C4 与现有 pointType 差异清楚（新对象或同一对象的新点位，不冲突/不重复）** | **不满足** | 与 high_hold_retail 高度重叠：B 信号 9/16 为 high_hold_retail，主拒亦为 high_hold_60s_band(4)/high_hold_peak_dry(3) 等 HHR 臂与 mm_double_giant_block(4)/mm_notorious_holder(3)；A 已由现有 mm_early_* 买入；不是新对象（同一「高点站住/稳步趋势」机制的不同描述）。 |
| **C5 有盈利来源与可设计的退出（非个别事后赢家，不依赖买点后信息）** | **不满足** | B 4 只被拦未成交，D3 4 只无信号；全样本 finalGainPct 中位 +85% 但 maxGainPct 中位 +679%，末价回撤中位 −75.4%（B 桶 −70%、D3 −78.8%）；无退出设计/引擎 A/B 证据。 |

**盈利来源与退出评估**：B 桶 4 只被拦未成交、A 桶 2 只已买、D3 4 只零信号；B 桶回撤中位 -69.99%（≤−50% 3 只、≤−80% 2 只）；D3 回撤中位 -78.77%。五窗引擎 A/B：未执行（无合格候选）。D3 零信号，无前向追入收益证据。

##### 4.4 如果未来要立项，需要补什么

- 在 182 对 D3 4 只做 fire 帧因子重放，确认 HHR/做市腿失配子句；若只是 HHR 子句未满足，按 §3.7 走既有类型/臂复核而非新类型。
- 若立项：最小样本需跨 w0/w1 合计 ≥20–30 只（每窗 ≥10 只）独立票，且与 HHR 的触发票零重叠或明确为替代关系；须给出买点前 as-of 低回撤爬升因子（不得用全史回撤事后标签）。
- 须证明正向前向收益并设计退出（含回撤 -75% 的止损/确认窗），全信号静态复核 + 五窗引擎 A/B 通过后才可立项。

#### 5. `slow_heat` — 慢热低早期活跃（长时爬升）

**决策：不立项（不落-已否决）**。

**一句话最强证据**：n=8（w0 仅 1、w1 7，D3 6/39），首 60s 中位仅 2.5 笔/2 钱包/0.94 BNB（4/8 ≤2 笔、金额最低 0.0005 BNB），与做市/早买「每块交易/成对捆绑/高 tps」及 HHR 门槛结构性失配（D3 6 只 replayHits=[]）；共同点是羊系/春晚仿盘主题层，不能用链上截面因子编码；既有 11 条 late-entry 候选（S1–S6/H1–H5）在 w0/w1 的 3600s 前向收益中位全部为负（−16.9%~−51.7%），无任何买点前正证据。

**形态定义（原文）**：极慢热长爬升：开盘 1–5 笔小额成交，之后数十分钟到十几小时缓慢拉升；D3 零信号主类之一（6/39），也是首60s 极低活跃需单独点出的代表形态。 首60s 极低活跃：中位仅 ~2.5 笔（买 2/卖 0）、买额 ~0.94 BNB/卖 0、2.5 钱包、2.5 块（首块多为 1 钱包，单笔 0.0005–1.17 BNB），60s 价格几乎不动（中位 +0.005%，最大涨 1.67%）；8 只中 6 只首60s ≤2 笔（火羊 1 笔 0.0015B、春晚不打羊 1 笔 0.0005B、RSG/善绵绵 2 笔、Djungelskog 3 笔、恩皮西 5 笔）。（现算核实：首60s 钱包中位为 2、≤2 笔为 4/8，与原文个别数字不符，详见 §0.3）

##### 5.1 样本与分布

- 样本：**n=8**（占 139 只金狗 **5.8%**）；w0 **1** / w1 **7**。
- 分桶：**A 0 / B 2 / C 0 / D3 6**（C=0、D4=0）；D3 占全 39 只零信号金狗的 **15.4%**，B 占全 75 只 B 的 **2.7%**，A 占全 25 只 A 的 **0%**。
- 分窗分桶：w0 = A0/B0/D3 1；w1 = A0/B2/D3 5。平台：flap 7、fourmeme 1。
- A 桶已买类型：无。
- B 桶（2 只 / 6 条信号）：信号点类型 high_hold_retail(6)。
  - 主拒臂（信号数）：high_hold_60s_band(6)。
  - sole 臂（信号数）：无；B 中拥有 ≥1 条 sole 信号的票数 0/2。
  - 全部拦截臂（信号数，前 12）：high_hold_60s_band(6)、high_hold_ma60_deep_fall(3)、high_hold_gap90(2)、high_hold_mean180_premium(2)、high_hold_holder_shrink(2)、high_hold_near_peak_high_cap(1)。
  - 说明：B 桶全部 primaryGate=fp（统一因子门层显式激活臂）；sole=该信号 blockedGates 仅 1 臂（单臂放宽可放行该条信号，不等于整票放行）。
- D3（6 只）：replayHits=[] 的票数 **6/6**；tickCount 中位 305（范围 121–787）；在实验有效激活的 7 条买腿 condition 上重放零命中（replayHits=[]）；主包 11 条买腿中 P21/P22/P23/P32 4 条未激活不参与重放。

**代表票**：

| 窗口 | 桶 | 代号 | 地址 | 最高涨幅% | 桶内关键证据（A=买入类型/腿；B=主拒/sole/全部拦截臂；D3=零腿命中） |
|---|---|---|---|---:|---|
| w1 | D/D3 | 恩皮西 | `0xb4230d77bc9b3c520e7fe7dbf6144832c19a7777` | 1163.44 | replayHits=[]（零腿命中），tickCount=420，sub=D3 |
| w1 | D/D3 | 火羊 | `0xa453df7cb863a9422746f63c2b6fda89967a7777` | 1109.18 | replayHits=[]（零腿命中），tickCount=175，sub=D3 |
| w1 | D/D3 | RSG | `0x79ac9945818c63654fa860f199ff0814de167777` | 850.03 | replayHits=[]（零腿命中），tickCount=190，sub=D3 |
| w1 | B | 羊羊得亿 | `0x6f9dbe90d3e02c06aa7db89b4d0dbe7b35184444` | 633.14 | 主拒：high_hold_60s_band；sole：无；全部臂(4)：high_hold_60s_band、high_hold_ma60_deep_fall、high_hold_gap90、high_hold_mean180_premium；无 sole 信号（全部为多臂共拦；单臂放宽不放行） |

**代表票的形态指标（现算）**：

| 窗口 | 桶 | 代号 | 首60s 笔/钱包/块/买BNB/涨跌% | 见顶s/1m根/峰前回撤% | 5m根@峰根/末价DD% |
|---|---|---|---|---|---|
| w1 | D/D3 | 恩皮西 | 5/3/5/0.1516/0% | 833/9/18.95% | 3@2/0% |
| w1 | D/D3 | 火羊 | 1/1/1/0.0015/0% | 982/14/3.44% | 4@3/0% |
| w1 | D/D3 | RSG | 2/2/2/1.2008/0.74% | 55284/96/11.22% | 60@184/0% |
| w1 | B | 羊羊得亿 | 5/2/5/1.9507/-20.32% | 2906/391/12.59% | 208@9/-86.37% |

##### 5.2 前 60 秒 + 1m/5m K 线数据

**前 60 秒（中位 [范围]；分桶中位）**：

| 指标 | 全体（中位 [范围]） | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 笔数 | 2.5 [1–6] (p25 1.75, p75 5) | - | 5.5 | 2 |
| 买笔 | 2 [1–4] (p25 1.75, p75 3) | - | 3 | 2 |
| 卖笔 | 0 [0–3] (p25 0, p75 2) | - | 2.5 | 0 |
| 买额 BNB | 0.94 [0.001–1.95] (p25 0.11, p75 1.17) | - | 1.56 | 0.5 |
| 卖额 BNB | 0 [0–1.76] (p25 0, p75 0.2) | - | 1.19 | 0 |
| 钱包数 | 2 [1–4] (p25 1.75, p75 3) | - | 3 | 2 |
| 区块数 | 2.5 [1–5] (p25 1.75, p75 4.25) | - | 4.5 | 2 |
| 每块笔数 | 1 [1–1.5] (p25 1, p75 1) | - | 1.25 | 1 |
| 首块买钱包 | 1 [1–3] (p25 1, p75 1) | - | 2 | 1 |
| 首块买 BNB | 0.53 [0.001–1.17] (p25 0.07, p75 1.03) | - | 1.08 | 0.18 |
| 60s 涨跌% | 0.01 [-20.32–15.42] (p25 0, p75 0.91) | - | -10.15 | 0.37 |
| 60s 最大涨% | 1.68 [0–27.6] (p25 0.56, p75 16.61) | - | 23.88 | 1.07 |

**1m K 线 / 长时趋势（中位 [范围] 或计数）**：

| 指标 | 全体 | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 峰前 1m K 线根数 | 79.5 [8–391] | - | 232.5 | 49.5 |
| 峰前涨根数 | 10 [1–28] | - | 11 | 9 |
| 峰前跌根数 | 1.5 [1–8] | - | 3.5 | 1 |
| 最大连涨根数 | 4.5 [1–8] | - | 6.5 | 3.5 |
| 峰前最大回撤% | 13.32 [2.69–49.55] | - | 31.07 | 12.64 |
| 峰前 ≥20% 回调次数 | 0 [0–1] | - | 0.5 | 0 |
| 见顶秒 | 1065 [612–65046] | - | 1759 | 1065 |
| 见顶 1m 根序 | 17.5 [10–1084] | - | 29 | 17.5 |
| 5m K 线根数 | 28.5 [3–208] | - | 117 | 17.5 |
| 见顶 5m 根序 | 3 [2–216] | - | 5.5 | 3 |
| tick 总时长 s | 111882 [768–276866] | - | 226788 | 28133 |
| 峰值涨幅% | 741.6 [502–1199] | - | 567.6 | 888.6 |
| 末价较首笔% | 426.9 [-11–1199] | - | -5.55 | 888.6 |
| 末价较峰值回撤% | -42.08 [-86.37–0] | - | -85.79 | 0 |
| 首60s末至峰值涨幅% | 831.6 [452.7–1199] | - | 661 | 878 |
| 多段（secondLeg=true） | 0/8 | -/0 | 0/2 | 0/6 |

**末价较峰值回撤风险（分桶）**：

| 桶 | n | 回撤中位% | ≤−50% 只数 | ≤−80% 只数 | drawdown=0 只数 | finalGain 中位% | maxGain 中位% |
|---|---:|---:|---:|---:|---:|---:|---:|
| B | 2 | -85.79 | 2 | 2 | 0 | -5.55 | 567.6 |
| D3 | 6 | 0 | 2 | 2 | 4 | 888.6 | 888.6 |

> 注：末端回撤 drawdownFromPeakPct = 末 tick 价 ÷ 峰值价 −1×100；B 多只能看到完整冲高后回吐；D3 中不少票末 tick 即峰值（drawdown=0），不能当作「未回吐」证据

##### 5.3 为什么不能立项（逐条对照方法论 §3.1）

| 门槛 | 结论 | 数据依据 |
|---|---|---|
| **C1 买点前可计算且可编码的链上特征（链上真实数据，非事后标签）** | **部分满足** | 现有 low-activity 诊断键存在（tokenAgeSec/actTotalBnb30s/relTrades180s/tradesPerSecSinceLaunch），且首 60s 指标能观测到极低活跃（中位 2.5 笔、2 钱包、2.5 块、0.94 BNB，6 只 D3 首 60s 笔数 1–5），但「慢热长时爬升」本身需要新建 as-of 斜率/阶梯因子（newShapes 标 to_build）；8 只中 6 只 D3 replayHits=[]（7 条有效买腿零命中），不能由现有腿触发；羊系/春晚仿盘是叙事/主题层，市场截面键属观察红线，不能作为链上截面因子编码，故尚无满足立项的买点前可算判据。 |
| **C2 样本足够（不止一两张，分桶后仍能支撑）** | **不满足** | n=8（占 5.8%）：w0 1 / w1 7（窗口强烈集中 w1）；A 0 / B 2 / D3 6；D3 占全 39 只零信号金狗的 6/39（15.4%）；首 60s 笔数分布 [1,1,2,2,3,5,5,6]，4/8 ≤2 笔、7/8 ≤5 笔，样本量不足以训练/验证新类型。 |
| **C3 跨窗同向（近期 w0/w1 可复现，且收益方向一致）** | **不满足** | w0 仅 1 只（Djungelskog，D3）对 w1 7 只（B2/D3 5），无法验证跨窗同向；主题集中在 w1。昨窗/旧窗亦无独立验证（本轮仅 w0/w1）。 |
| **C4 与现有 pointType 差异清楚（新对象或同一对象的新点位，不冲突/不重复）** | **部分满足** | 与现有类型无直接覆盖：6 只 D3 零腿命中，2 只 B 由 high_hold_retail 触发后被 high_hold_60s_band 拦截（6 条、无 sole），A 桶 0 只；但多只为羊系/春晚仿盘主题命名（火羊、春晚不打羊、羊羊得亿、善绵绵），其余为异质慢热票（Djungelskog、恩皮西、RSG、NARRATIVE）；其共同点仅是首 60s 极低活跃，而非可编码的链上结构对象，因而无法说清与现有类型的可交易边界/差异。 |
| **C5 有盈利来源与可设计的退出（非个别事后赢家，不依赖买点后信息）** | **不满足** | A 桶 0 只，无已实现盈利样本；B 2 只被拦未成交且末价较峰值回撤中位 −85.8%（两只分别 −86.37%/−85.21%）；D3 6 只无信号（4/6 末 tick 即峰值无法证明后续承接，2/6 回撤 −84%/−85%）；既有 late-entry 候选 S1–S6/H1–H5 在 w0/w1 的 ret3600 中位全部为负（w0 −49.4%~−19.4%，w1 −51.7%~−16.9%，正收益占比仅 18.8%–40%），无任何正向前向或引擎 A/B 证据。 |

**盈利来源与退出评估**：B 桶 2 只被拦未成交、A 桶 0 只已买、D3 6 只零信号；B 桶回撤中位 -85.79%（≤−50% 2 只、≤−80% 2 只）；D3 回撤中位 0%。五窗引擎 A/B：未执行（无合格候选）。既有 late-entry S1–S6/H1–H5 在 w0/w1 的 ret3600 中位全部为负（见 §7.3）。

##### 5.4 如果未来要立项，需要补什么

- 在 182 对 D3 6 只与 B 2 只做 fire 帧因子重放，逐条定位 7 条有效买腿失配子句；不得把主题/叙事标签当链上因子。
- 若修 late-entry：用 w0/w1 已否证的 S1–S6/H1–H5 作为反面基线，必须找到新的买点前 as-of 链上特征，使 w0/w1 3600s 前向收益中位转正、正收益占比显著提升，并在独立窗口/留出样本验证。
- 若新类型：最小样本需跨 w0/w1 合计 ≥20–30 只独立票（每窗 ≥10 只，当前 w0=1）、且与现有类型零命中不矛盾；须有可编码的链上慢热因子（如早期活跃度斜率/持币增长/价格阶梯 as-of），禁止主题层键。
- 须完成全信号静态审计 + 五窗引擎 A/B（近期 w0/w1 不回归、右尾保护通过）及退出设计；当前状态：未验证/不能立项，留 backlog 观察。

#### 6. `choppy_wave` — 震荡上行（回撤大/方向反复）

**决策：不立项（不落-已否决）**。

**一句话最强证据**：n=1（仅 w1 ONE，B 桶 +523.18%），7 条信号分属 3 个现有类型、被 15 条既有臂共拦且 0 sole；末价较峰值回撤 −84.8%、finalGain −5.5%，无独立机制/样本/正收益证据，不能立项。

**形态定义（原文）**：震荡剧烈上行样本（n=1）：冲高 53% 回撤后再冲高，最后基本回吐。 首60s 中位 ~84 笔（买 55/卖 29、买额 8.33 BNB/卖 4.41 BNB、58 钱包、42 块，60s +139.3%）；样本仅 1 只（ONE，w1 B，+523%）。

##### 6.1 样本与分布

- 样本：**n=1**（占 139 只金狗 **0.7%**）；w0 **0** / w1 **1**。
- 分桶：**A 0 / B 1 / C 0 / D3 0**（C=0、D4=0）；D3 占全 39 只零信号金狗的 **0%**，B 占全 75 只 B 的 **1.3%**，A 占全 25 只 A 的 **0%**。
- 分窗分桶：w0 = A0/B0/D3 0；w1 = A0/B1/D3 0。平台：flap 1。
- A 桶已买类型：无。
- B 桶（1 只 / 7 条信号）：信号点类型 market_maker_regular_pit(3)、high_hold_retail(3)、mm_early_confirm(1)。
  - 主拒臂（信号数）：mm_double_giant_block(4)、high_hold_60s_band(2)、high_hold_peak_dry(1)。
  - sole 臂（信号数）：无；B 中拥有 ≥1 条 sole 信号的票数 0/1。
  - 全部拦截臂（信号数，前 12）：mm_double_giant_block(4)、mm_burst_then_dry(4)、high_hold_60s_band(3)、high_hold_holder_shrink(3)、mm_exact_roundtrip(3)、mm_big_block_buy(3)、mm_low_block_liquidity(3)、high_hold_ma60_deep_fall(2)、mm_holder_recent4_weak(2)、mm_post_peak_dry(1)、mm_holder_fast_drawdown_rebound(1)、mm_pulse_leg(1)。
  - 说明：B 桶全部 primaryGate=fp（统一因子门层显式激活臂）；sole=该信号 blockedGates 仅 1 臂（单臂放宽可放行该条信号，不等于整票放行）。
- D3（0 只）：replayHits=[] 的票数 **0/0**；tickCount 中位 null（范围 null–null）；在实验有效激活的 7 条买腿 condition 上重放零命中（replayHits=[]）；主包 11 条买腿中 P21/P22/P23/P32 4 条未激活不参与重放。

**代表票**：

| 窗口 | 桶 | 代号 | 地址 | 最高涨幅% | 桶内关键证据（A=买入类型/腿；B=主拒/sole/全部拦截臂；D3=零腿命中） |
|---|---|---|---|---:|---|
| w1 | B | ONE | `0x3160de2203470e41e10e4df84272d75c4e6a7777` | 523.18 | 主拒：high_hold_60s_band、mm_double_giant_block、high_hold_peak_dry；sole：无；全部臂(15)：high_hold_60s_band、high_hold_ma60_deep_fall、high_hold_holder_shrink、mm_double_giant_block、mm_burst_then_dry、mm_post_peak_dry、mm_holder_fast_drawdown_rebound、mm_pulse_leg、mm_exact_roundtrip、mm_big_block_buy、mm_low_block_liquidity、mm_holder_stall、mm_holder_recent4_weak、high_hold_peak_dry、high_hold_mean180_premium；无 sole 信号（全部为多臂共拦；单臂放宽不放行） |

**代表票的形态指标（现算）**：

| 窗口 | 桶 | 代号 | 首60s 笔/钱包/块/买BNB/涨跌% | 见顶s/1m根/峰前回撤% | 5m根@峰根/末价DD% |
|---|---|---|---|---|---|
| w1 | B | ONE | 84/58/42/8.3261/139.3% | 151/60/53.56% | 27@0/-84.84% |

##### 6.2 前 60 秒 + 1m/5m K 线数据

**前 60 秒（中位 [范围]；分桶中位）**：

| 指标 | 全体（中位 [范围]） | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 笔数 | 84 [84–84] (p25 84, p75 84) | - | 84 | - |
| 买笔 | 55 [55–55] (p25 55, p75 55) | - | 55 | - |
| 卖笔 | 29 [29–29] (p25 29, p75 29) | - | 29 | - |
| 买额 BNB | 8.33 [8.33–8.33] (p25 8.33, p75 8.33) | - | 8.33 | - |
| 卖额 BNB | 4.41 [4.41–4.41] (p25 4.41, p75 4.41) | - | 4.41 | - |
| 钱包数 | 58 [58–58] (p25 58, p75 58) | - | 58 | - |
| 区块数 | 42 [42–42] (p25 42, p75 42) | - | 42 | - |
| 每块笔数 | 2 [2–2] (p25 2, p75 2) | - | 2 | - |
| 首块买钱包 | 1 [1–1] (p25 1, p75 1) | - | 1 | - |
| 首块买 BNB | 0.2 [0.2–0.2] (p25 0.2, p75 0.2) | - | 0.2 | - |
| 60s 涨跌% | 139.3 [139.3–139.3] (p25 139.3, p75 139.3) | - | 139.3 | - |
| 60s 最大涨% | 161.6 [161.6–161.6] (p25 161.6, p75 161.6) | - | 161.6 | - |

**1m K 线 / 长时趋势（中位 [范围] 或计数）**：

| 指标 | 全体 | A 桶中位 | B 桶中位 | D3 中位 |
|---|---:|---:|---:|---:|
| 峰前 1m K 线根数 | 60 [60–60] | - | 60 | - |
| 峰前涨根数 | 2 [2–2] | - | 2 | - |
| 峰前跌根数 | 1 [1–1] | - | 1 | - |
| 最大连涨根数 | 2 [2–2] | - | 2 | - |
| 峰前最大回撤% | 53.56 [53.56–53.56] | - | 53.56 | - |
| 峰前 ≥20% 回调次数 | 1 [1–1] | - | 1 | - |
| 见顶秒 | 151 [151–151] | - | 151 | - |
| 见顶 1m 根序 | 2 [2–2] | - | 2 | - |
| 5m K 线根数 | 27 [27–27] | - | 27 | - |
| 见顶 5m 根序 | 0 [0–0] | - | 0 | - |
| tick 总时长 s | 253485 [253485–253485] | - | 253485 | - |
| 峰值涨幅% | 523.2 [523.2–523.2] | - | 523.2 | - |
| 末价较首笔% | -5.51 [-5.51–-5.51] | - | -5.51 | - |
| 末价较峰值回撤% | -84.84 [-84.84–-84.84] | - | -84.84 | - |
| 首60s末至峰值涨幅% | 160.4 [160.4–160.4] | - | 160.4 | - |
| 多段（secondLeg=true） | 0/1 | -/0 | 0/1 | -/0 |

**末价较峰值回撤风险（分桶）**：

| 桶 | n | 回撤中位% | ≤−50% 只数 | ≤−80% 只数 | drawdown=0 只数 | finalGain 中位% | maxGain 中位% |
|---|---:|---:|---:|---:|---:|---:|---:|
| B | 1 | -84.84 | 1 | 1 | 0 | -5.51 | 523.2 |

> 注：末端回撤 drawdownFromPeakPct = 末 tick 价 ÷ 峰值价 −1×100；B 多只能看到完整冲高后回吐；D3 中不少票末 tick 即峰值（drawdown=0），不能当作「未回吐」证据

##### 6.3 为什么不能立项（逐条对照方法论 §3.1）

| 门槛 | 结论 | 数据依据 |
|---|---|---|
| **C1 买点前可计算且可编码的链上特征（链上真实数据，非事后标签）** | **部分满足** | 现有回撤/动量键（mcapFromPeakPct、chg5/30/60Pct、priceMa60SlopePct 等）部分可用，但「峰前最大回撤 53.6% + 方向反复」需新建 as-of 因子（newShapes 标 to_build）；n=1 无法验证。 |
| **C2 样本足够（不止一两张，分桶后仍能支撑）** | **不满足** | n=1（仅 w1 ONE，占 0.7%），A 0 / B 1 / D3 0；无统计意义。 |
| **C3 跨窗同向（近期 w0/w1 可复现，且收益方向一致）** | **不满足** | 仅 w1 单票，w0 无样本，无法跨窗同向验证。 |
| **C4 与现有 pointType 差异清楚（新对象或同一对象的新点位，不冲突/不重复）** | **不满足** | 已被现有类型覆盖：ONE 有 mm_early_confirm/market_maker_regular_pit/high_hold_retail 三类共 7 条信号；被既有 15 条保护臂共拦、无 sole；不存在独立对象差异。 |
| **C5 有盈利来源与可设计的退出（非个别事后赢家，不依赖买点后信息）** | **不满足** | 末价较峰值回撤 −84.8%、finalGainPct −5.5%；B 被拦未成交；无引擎 A/B、无正向前向或退出设计证据。 |

**盈利来源与退出评估**：B 桶 1 只被拦未成交、A 桶 0 只已买、D3 0 只零信号；B 桶回撤中位 -84.84%（≤−50% 1 只、≤−80% 1 只）；D3 数量为 0（无 D3 零信号票）。五窗引擎 A/B：未执行（无合格候选）。

##### 6.4 如果未来要立项，需要补什么

- 需至少跨 w0/w1 合计 ≥10–20 只独立票（且每窗有样本）才可重新评估该形态；当前 n=1 仅留档 backlog。
- 若升级：需建立买点前 as-of「振荡/回撤/方向切换」因子，并与现有 3 类型/15 臂保护边界区分清楚。
- 须给出正向前向收益、退出设计与全信号静态 + 五窗引擎 A/B 证据；当前均无。

#### 7. 跨形态共性证据与 late-entry 前向收益

##### 7.1 D3 39 只零信号金狗的形态分布
| 形态 | D3 只数 | 占 D3(39) | replayHits | 说明 |
|---|---:|---:|---|---|
| 回调后再启动（多段拉升） (`pullback_relaunch`) | 19 | 48.7% | 19/19 为 [] | 7 条有效激活买腿零命中；主包 11 条买腿中 P21/P22/P23/P32 未激活不参与重放 |
| 首2分钟急拉见顶（单段垂直脉冲） (`instant_spike`) | 6 | 15.4% | 6/6 为 [] | 7 条有效激活买腿零命中；主包 11 条买腿中 P21/P22/P23/P32 未激活不参与重放 |
| 快速阶梯拉升（5–10 分钟见顶） (`fast_ladder`) | 4 | 10.3% | 4/4 为 [] | 7 条有效激活买腿零命中；主包 11 条买腿中 P21/P22/P23/P32 未激活不参与重放 |
| 稳步爬升（低回撤长时上行） (`steady_climb`) | 4 | 10.3% | 4/4 为 [] | 7 条有效激活买腿零命中；主包 11 条买腿中 P21/P22/P23/P32 未激活不参与重放 |
| 慢热低早期活跃（长时爬升） (`slow_heat`) | 6 | 15.4% | 6/6 为 [] | 7 条有效激活买腿零命中；主包 11 条买腿中 P21/P22/P23/P32 未激活不参与重放 |
| 震荡上行（回撤大/方向反复） (`choppy_wave`) | 0 | 0% | 0/0 为 [] | 7 条有效激活买腿零命中；主包 11 条买腿中 P21/P22/P23/P32 未激活不参与重放 |

##### 7.2 B 桶 75 只信号与 A 桶 25 只已买的类型覆盖
- A 桶 25 只：全部由基线已激活的 7 个有买腿类型买入（分布在 mm_early_organic_momentum / high_momentum_cool_turnover / high_hold_retail / mm_early_confirm / market_maker_regular_pit / market_maker_late_pit / market_maker_rhythm_pit）。
- B 桶 75 只：282 条被拦信号全部 `primaryGate=fp`，信号点类型 high_hold_retail 165 / market_maker_regular_pit 80 / mm_early_confirm 16 / mm_early_organic_momentum 14 / high_momentum_cool_turnover 4 / market_maker_late_pit 3；主拒臂 high_hold_60s_band 81、high_hold_peak_dry 53、mm_double_giant_block 24、mm_early_low_exact_sell 15、mm_notorious_holder 13、mm_pulse_leg 11、mm_fast_block_pull 11、mm_heavy_sell_pressure 10。
- 仅有 1 只 B（w1 量子，+1121.6%，mm_early_organic_momentum）的全部被拦信号同为单臂 sole（mm_early_low_exact_sell）；其余 74 只 B 均为多臂共拦或部分 sole，单臂放宽不放行。

##### 7.3 既有 late-entry 候选 S1–S6/H1–H5 在 w0/w1 的前向收益（182 只读扫描）
来源：`logs/gd-miss-20261220-t424b/spec-round1.json`（条件定义）与 `scan-r1-w0.json` / `scan-r1-w1.json`（全 token×块评估）。这些条件对应「慢热/低活跃后追入」，是此前慢热/追高方向最系统的候选集合；结果：**11 条条件在 w0 与 w1 的 3600s 前向收益中位全部为负**，0/11 为正；正收益占比仅 18.8%–40%。这是 `slow_heat`（以及 D3 慢热类）无盈利来源的直接前向证据。

| 条件 | w0 n | w0 ret60 中位% | w0 ret300 中位% | w0 ret3600 中位% | w0 ret3600 正收益占比% | w1 n | w1 ret60 中位% | w1 ret300 中位% | w1 ret3600 中位% | w1 ret3600 正收益占比% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| S1 | 134 | 1.7 | 0.3 | -28.6 | 29.1 | 143 | 0.7 | -2.4 | -30.8 | 31.5 |
| S2 | 226 | 1.2 | -0.6 | -31.1 | 24.3 | 259 | 1.2 | -1 | -29.9 | 23.9 |
| S3 | 166 | 0.5 | 0.5 | -27.9 | 24.1 | 178 | 1.1 | 0 | -24.9 | 29.8 |
| S4 | 107 | 1.1 | 1.5 | -23.1 | 30.8 | 113 | 1.3 | 1.5 | -16.9 | 37.2 |
| S5 | 144 | 1.1 | 0.9 | -30.9 | 29.9 | 150 | 1 | -2.8 | -31.6 | 28.7 |
| S6 | 160 | 2.3 | 0.6 | -28.6 | 25 | 163 | 1 | -0.1 | -27.8 | 29.4 |
| H1 | 103 | 0.4 | -4.4 | -47.4 | 23.3 | 103 | 1.3 | -10.5 | -50.7 | 24.3 |
| H2 | 186 | 1.5 | -2.4 | -40.4 | 24.7 | 195 | 1.6 | -5.4 | -43.6 | 22.1 |
| H3 | 69 | -3.2 | -1.7 | -49.4 | 18.8 | 76 | 2.5 | -15.6 | -51.7 | 23.7 |
| H4 | 98 | 0.3 | -3 | -45.4 | 20.4 | 113 | -1.8 | -12.7 | -51.3 | 23 |
| H5 | 50 | 1.6 | 3.2 | -19.4 | 40 | 57 | 1.3 | -8.3 | -51.5 | 29.8 |

> 汇总：w0 ret3600 中位范围 -49.4% ~ -19.4%，w1 -51.7% ~ -16.9%；11 条候选条件在 w0 与 w1 的 ret3600 中位全部为负；ret300 多数为负，仅 H5 w0 +3.2% 等个别正值；说明「慢热后追入」在近两窗无前向正收益证据。

##### 7.4 为什么本轮没有引擎 A/B
- `improvement-points.json` 六条 GD-SHAPE 的 `validation.engineAB.performed=false`，原因一致：「未形成可事前计算且跨窗有正证据的新 pointType 提案 → 不触发引擎 A/B」。
- 按红线 15/16 与 §3.5：任何新的 pointType/门/阈值改动必须走五窗引擎 A/B；本轮无形态通过前置静态门槛，故「未验证/不能直接立项」而非「A/B 已否定」——但现有正样本数据与既有臂的全信号静态/引擎结论均不支持放宽。

##### 7.5 既有门臂的全信号/引擎结论（与 B 桶误伤的关系）
- `GD-IP-1`（high_hold_peak_dry 8→4/4.5/6 豁免）：not_recommended；T424b (4,6] n40 hyp −0.27（4/5 窗为负），正向集中于单票；维持 keep。
- `GD-IP-2`（high_hold_ma60_deep_fall −15→−20）：not_recommended；T424b ex-top1 −0.00、ex-top2 −0.22，近期 w0/w3/w4 负；维持 keep。
- `GD-IP-3`（high_hold_holder_shrink）/ `GD-IP-4`（mm_dev_partial_sell）：全信号静态支持保留（T424b blocked −4.82 / −3.86；sole 均被单票/翻负驱动）；维持。
- `GD-IP-5`（high_hold_60s_band 上沿 15→25）：keep；T424b (15,25] n38 +0.72 但 ex-ALM 37 条 −0.25、近期 w0 −0.08/w1 −0.42；T317 续八三窗引擎 A/B 支持 [0,15]。
- `GD-IP-6`（mm_early_low_exact_sell）：keep；T424b sole 50 条 hyp −1.09，w0 由 SPACE SHEEP 单票驱动，T337 引擎 A/B 正向、T336 小额豁免更差。
- 综上：B 桶金狗主拒臂不能凭「拦了金狗」直接豁免/删除；须全信号静态复核 + 五窗引擎 A/B（本轮不产 proposal）。

#### 8. 数据来源与统计口径
- 分桶/深挖：`golden-dog-w0/golden-dogs.json`、`golden-dog-w1/golden-dogs.json`（182 只读 `scripts/golden-dog-miss/run.mjs --exp ... --pack trading-standard-v1 --min-gain 500 --exclude-cat wash,high_mcap_wash,pump_dump --deep`）。
- 逐信号拦截臂：`golden-block-w0.json` / `golden-block-w1.json`（`plugins/strategy-loop/scripts/golden-block-scan.cjs`）；`blockedGates` 来自 signal metadata，`sole` = `blockedGates.length===1`。
- 前60s/1m/5m K线：`golden-shapes-w0.json` / `golden-shapes-w1.json`（`plugins/strategy-loop/scripts/golden-shape-scan.cjs`；非 outlier 可靠价；1m/5m OHLCV 只含有成交桶；峰=首个最大可靠价；首60s 自首笔 tick 起算）。
- 形态分型/描述：`findings/golden-dog.json#shapeProfiles`（139 条逐票）与 `#newShapes`（6 形态）；统计中位/范围均由 `shapeProfiles` 现算复核。
- late-entry 前向收益：`logs/gd-miss-20261220-t424b/spec-round1.json` + `scan-r1-w0/w1.json`；另各窗 `w0-report.md`/`w1-report.md` 只读扫描结果留档。
- 版本：PT281 / FP141 / SPT6 / trading-standard-v1 v175；基线有效激活 8 类，7 条有效买腿参与重放。
- 红线：所有静态/事后数字（maxChangePct、drawdownFromPeakPct、finalGainPct 等）为 in-sample；不得用于构造买点前判据或宣称已实现收益。


---

## 11. 金狗放行 ROI 偏低根因（全文）

> 以下为 `review/golden-dog-low-roi-rootcause.md` 全文（用户 2026-12-20 质询「金狗为何收益率如此之低，需要探究并拿到结论」）；数据底稿：`gd-path-analysis.json`、`gd-sell-meta.out`、`gd-signal-detail.out`。

### 金狗放行 ROI 偏低根因分析（GD-P-1 放行 4 只金狗平均 ROI 4.85%）

- runId：`loop-20261220-0709Z`
- 问题来源：用户 2026-12-20 质询——「金狗的话为何收益率如此之低，这个需要探究，碰到这种问题需要拿到结论」。
- 数据源（182 只读）：
  - `wss_price_ticks` 全可靠 tick 路径（`gd-path-analysis.json`，原始输出 `gd-path-analysis.out`，脚本 `tools/gd-path-analysis.cjs`）
  - `strategy_signals` / `trades` 逐笔信号与因子快照（`gd-signal-detail.out`、`gd-sell-meta.out`，脚本 `tools/gd-signal-detail.cjs` / `tools/gd-sell-meta.cjs`）
  - 对照：GD-P-1 五窗 A/B `review/ab-deep-gd1.json`、GD-P-2 `review/ab-deep-gd2.json`
- 结论状态：**已定因**；不改策略、不新开 proposal，作为下一轮分析与评价口径的硬约束（见 §5）。

---

#### 1. 先对齐口径：什么是「金狗」

`golden-dog-miss` 选金狗的口径是 **`token_profiles.max_change_percent ≥ 500%`**（相对发行/首笔价的历史最高涨幅，剔除 wash/high_mcap_wash/pump_dump）——它是**事后全生命周期 ATH**，不是「在我们买入后还能赚 500%」。

本轮 GD-P-1 放行的 4 只金狗全部来自 **HHR（`high_hold_retail`）买腿 P27（`buy_2_27`）**，在对照臂均被 `factor_gate_high_hold_peak_dry`（GD-IP-1 豁免目标臂）拦截；GD-P-1 把该臂 `postPeakLiqPct` 阈值 8→4 后，这 4 只进入成交池。

| 票 | 窗口 | 金狗 ATH（vs 首笔） | 买入时相对首笔 | 买入时相对 ATH | 买入后最高（相对买价） | 实际卖出腿 → 已实现 ROI | 金狗 ≥500% 首次达成 / ATH 相对买入/卖出时点 | 利润去哪了 |
|---|---|---|---|---|---|---|---|---|
| **CHEPE** `0x89a2…7777` | w0 | **+1031.61%** | +177.64%（买价 7.76e-6 USD） | 买在 ATH 下方（ATH 在买入后 487s 才出现） | **+81.54%**（买入后 153s，16:29:14，峰市值 32.11 BNB） | `profitLockExit` 高点回撤锁利 → **+24.23%**（持有 242s） | ≥500% 在**买入后 467s / 卖出后 225s**；ATH 在**买入后 487s / 卖出后 245s** | 买入后 2.5 分钟冲 +81.5%，随后自峰回撤 **−32.01%**（当前市值 15~27 BNB 档 → −30% 线）触发锁利；卖出后 4 分钟拉升至 +1031.6%（相对买入 tick **+307.6%**） |
| **Fsoul** `0x410c…7777` | w0 | **+576.53%** | +187.29%（买价 7.72e-6 USD） | 买在 ATH 下方（ATH 在买入后 801s 才出现） | **+73.49%**（买入后 167s，14:59:29，峰市值 29.44 BNB） | `profitLockExit` → **+13.68%**（持有 212s） | ≥500% 在**买入后 469s / 卖出后 257s**；ATH 在**买入后 801s / 卖出后 589s** | 买入后 2.75 分钟冲 +73.5%，随后自峰回撤 **−34.54%**（当前市值 19.3 BNB，15~27 档 −30% 线）触发锁利；15:00:11 第一次触发被 `famous_hold` 拦（大买距今=180s 恰好边界），3 秒后 183s 过期放行卖出；卖出后 4 分钟起拉至 +576.5%（相对买入 tick **+135.5%**） |
| **串子** `0x6a84…7777` | w1 | **+1110.30%** | +142.50%（买价 7.95e-6 USD） | 买在 ATH 下方（ATH 在买入后 2827s 才出现） | **+0.46%**（几乎没涨） | `下跌止损A` → **−19.77%**（持有 73s） | ≥500% 在**买入后 2398s（40.0 min）/ 卖出后 2325s**；ATH 在**买入后 2827s（47.1 min）/ 卖出后 2754s** | 买入后 54s 内跌 **−20.12%** 触发下跌止损 A（leg 54s≥30 / 深度 20.12%≥20 强度够），卖出时 02:53:11；随后继续跌至 **−47.8%** 低点（02:57），02:58 一笔 14.43 BNB 大买启动反转，03:39 达 +1110.3%（相对买入 tick **+398.3%**）——金狗是卖出 39 分钟后的事 |
| **Devbuy** `0x8707…7777` | w1 | **+833.89%** | **+293.62%**（买价 9.70e-6 USD） | **买在 ATH 下方 −57.9%**（ATH 已在买入前 **2742s（45.7 min）** 出现，≥500% 首次在买入前 3521s / 58.7 min） | **+1.90%**（37s），后 12:18 曾 +16.2% | `断流止损（55s 全清）` → **+1.25%**（持有 93s） | 金狗峰值与 ≥500% **全部发生在买入前** | 买入时 tokenAge 4072s（68 min），已从 ATH 回撤 58% 的退潮横盘期；买入后 55s 无足额成交触发断流止损，+1.25% 离场；之后最高只 +16.2%，随后 2h 跌 −44%~−52%，从未回前高 |

> 价格口径：`strategy_signals.metadata.price` 为 USD/token；表中相对买价/相对买入 tick 均用同一价格基准；`wss_price_ticks.price_bnb × bnbUsd` 与 signal price 一致。

---

#### 2. 四只金狗的统一时间线（相对买入 = 0s）

| 票 | 入场 | 持仓内峰（相对买价/时刻） | 持仓内最大回撤 | 卖出 | 卖出后到 ≥500% | 卖出后到 ATH | 买入→持仓峰（可为正收益上限） | 实际落袋 |
|---|---|---|---|---|---|---|---|---|
| CHEPE | 16:26:41 | +81.5% @ +153s | −32.0% | +24.2% @ +242s | +225s | +245s | +307.6%（ATH） | +24.23% |
| Fsoul | 14:56:42 | +73.5% @ +167s | −34.5% | +13.7% @ +212s | +257s | +589s | +135.5%（ATH） | +13.68% |
| 串子 | 02:51:58 | +0.5% @ +19s | −47.8%（卖出后低点） | −19.8% @ +73s | +2325s | +2754s | +398.3%（ATH） | −19.77% |
| Devbuy | 12:10:19 | 金狗峰在买入前 2742s | 买入后最大回撤 −5.9%（5min 内） | +1.3% @ +93s | 买入前已达成 | 买入前 | 买入后最高 +16.2% | +1.25% |

**结论先行**：4 只里只有 2 只（CHEPE、Fsoul）属于「买点不晚、方向对，但被 −30% 高点回撤锁利在起涨前甩下车」；1 只（串子）是「买点后先创新低、按规则止损，金狗反转发生在 40 分钟后」；1 只（Devbuy）是「金狗峰值早已在买入前走完，买点本身是退潮期高位接盘」。

---

#### 3. 为什么收益率如此之低（四层原因，按影响排序）

##### 3.1 金狗定义错位：ATH 口径 ≠ 可捕获收益（Devbuy 决定性反例）
- 金狗门槛 `max_change_percent ≥ 500%` 衡量的是**首笔→历史最高价**，包含买入前已经发生的涨幅。
- Devbuy：买入前 45.7 min 已达 +833.9% ATH，买入价只有 ATH 的 42%（−57.9%）；买入后 37s 最大只 +1.9%，93s 断流止损 +1.25%。**这类票被标成「金狗漏买」本质是假目标**——即使 0 秒门豁免，买在退潮期也拿不到金狗收益。
- 若把「金狗放行」当成买点质量的评价指标，会把这类票正确排除的拦截（`peak_dry` 等）误当成「误伤」。

##### 3.2 右尾被 `profitLockExit`（高点回撤锁利）在暴涨前截断（CHEPE / Fsoul 的决定性机制）
- 两只票买入后 2.5~2.75 分钟就冲出 +81.5% / +73.5% 的持仓峰，随后遇到 **−32.0% / −34.5%** 的剧烈洗盘。
- 现行 `profitLockExit`（T360 落定续六）：当前市值 15~27 BNB 档 → 自持仓最高回撤 **−30%** 即触发；CHEPE 当时市值 ~21.8 BNB、Fsoul ~19.3 BNB，均在 15~27 档 → **−30% 线被击穿即全清**。
- 卖出后 **225s / 257s** 两票先后首次达到 ≥500%，**245s / 589s** 达到 ATH（相对买入 tick +307.6% / +135.5%）。即：**不是金狗没涨，是卖腿在起涨前把仓位卖了**。
- 期间其它卖腿为什么没卖在更高点/更早：
  - 状态检测类腿（持仓1分钟 / 上涨50% / 持仓3分钟）属弱庄检测腿，`weak_zhuang` 通过门因「未检出弱庄 / 变热」把它们全部拦成持有（`blocked=true` 留痕）——设计如此，不是止损线。
  - 下跌止损 A/F 在 CHEPE 16:29:32 触发（+49.9%）但被 `strong_downtrend_hold` 拦：买入后腿龄 18s、新增跌幅 17.45%，未达 high_cap 类型强度线 30s·20% → 放行继续持有；随后回落扩大，最终由 profitLock 在 +24.2% 卖掉。
  - Fsoul 15:00:11 profitLock 第一次触发被 `famous_hold` 拦（大买距今恰好 180s）；15:00:14 大买距今 183s 超过 180s 保护窗，放行卖出（+13.68%）。
- 对照组 KATAKANA（GD-P-2 放行唯一金狗，+153.62%）说明金狗不一定低收益：它在 +171.7% vs launch 较早入场，21:41 回撤 −33% 时同样触发 profitLock，但被 `famous_hold` 拦住保护住仓位；随后 21:44 毕业止盈①（+171.2%）与收益100%止盈（+155.3%）分卡落袋，剩余 profitLock 在 21:45 卖出（+116.9%），合计 +153.62%。

##### 3.3 买点类型决定入场位置：4 只全是 HHR 后段追高票
- GD-P-1 只改 HHR 的 `peak_dry` 臂，所以 4 只放行金狗全部经 **HHR P27 买腿**成交；HHR 的买点定义是「拉升后高位站住」（tokenAge 340~4072s、相对发行价 +163%~+310%），本身就是后段买点。
- 同批金狗中被其它早期类型（`mm_early_organic_momentum` 等）买到的 25 只 `bought_both`：平均 ROI **+57.12%**、中位 **+41.34%**、16/25 胜（多只 +100%~+211%）。**不是金狗天生低收益，而是 HHR 买点晚 + 卖腿截断**。
- GD-P-1 放行的全部 34 只 ADDED：整体胜率 44.12% / ROI **−1.95%** / 净 −0.1325B；其中 4 只金狗合计 +0.0388B（ROI 4.85%），其余 30 只非金狗合计 −0.1712B（ROI −2.85%）。4 只金狗只是这个整体为负的放行带里的小子集（且金狗合计剔除 CHEPE 后为 −0.0097B / ROI −1.62% 转负）——放行带本身的期望为负才是主因，金狗样本（n=4，3 胜 1 负，中位 +7.46%）过薄。

##### 3.4 失败止损路径（串子）
- 串子买入 73s 内跌 −20.12%，按 `下跌止损A` 规则（回撤 ≥15% ∧ 腿龄 ≥15s）且 strong_downtrend 强度够（leg 54s / 深度 20.12%）止损 −19.77%。
- 之后先继续跌到 −47.8% 才反转，金狗 ≥500% 在卖出后 38.8 分钟、ATH +1110% 在 45.9 分钟后。事前看，这是一次标准的失败止损；事后看是卖在坑底，但代价是**必须能承受 −48% 浮亏并持有 40+ 分钟**——与现行风控相悖，不能以单票反推止损错误。

---

#### 4. 对「金狗分析 / 改进点评价」的方法学结论（需固化）

1. **金狗只是候选池，不是收益承诺**：任何「金狗漏买 → 放行」的评价必须至少给出**买入时点相对金狗 ATH 的位置**（`entryVsAthPct` / ATH 是否在买入前）与**买入后到 ATH 的剩余涨幅**；ATH 已在买入前走完的票（如 Devbuy）不得计入「门臂误伤」。
2. **必须区分「卖腿截断」与「买点失败」**：放行后即使买点正确，也要看 `MFE（持仓期最大浮盈）`、`MAE`、卖出腿、卖出后 5~10 分钟走势——CHEPE/Fsoul 的 MFE +81.5%/+73.5% 被 −30% 回撤线在 +24.2%/+13.7% 截断，属于**卖侧问题**，不应归因于门臂放行本身（用门臂豁免去追金狗右尾，同时背了放行带 −1.95% 的广谱负）。
3. **金狗放行评估看「已实现 ROI 与放行带整体期望」双指标**：只报「放行了几只金狗、胜率 75%」会掩盖 4 只合计 ROI 仅 4.85%、ex-top1 转负、34 只 ADDED 整体 −1.95% 的事实。
4. **若要提升金狗捕获，需拆成两个独立变量分别验证**：
   - 买点侧：更早识别（HHR 本身是后段类型，无法靠 gate 豁免变成早买）；
   - 卖侧：HHR/金狗形态的 profitLock −30% 回撤线/保护窗是否过紧——这是独立于买门的机制课题，必须单变量五窗 A/B，禁止与买门豁免混在一起（本轮已否决 GD-P-1/GD-P-2，分支未合并）。
5. **下一轮 agent 必须产出本分析的三项字段**：每只放行金狗 `peakRelEntrySec`、`entryVsAthPct`、`mfePct`、`exitLeg`、`postExitToPeakSec`；否则「金狗放行」结论无效。已写入 `golden-dog-analyst` / `pointtype-analyst` / `lead` playbook 教训，并纳入 `improvement-points` GD-IP-7。

---

#### 5. 附：GD-P-1 / GD-P-2 post_ab 终审与定因一致性

- 链上怀疑者 post_ab 终审：**GD-P-1 reject（不落）**、**GD-P-2 reject（不落）**；
  - GD-P-1：recent ΔROI −0.17pt、近期改善 1/2、overall −1.12pt、HHR overall −3.51pt、ADDED 34 只 ROI −1.95%（ex-top2 −5.01%）、实际放行 4 只金狗 +4.85%（ex-top1 转负）。
  - GD-P-2：recent ΔROI +0.64pt 但 w0 带内 0 信号持平（严格 2/2 未达）、overall ΔROI 仅 +0.07pt、ADDED 9 只 ex-top2 ROI −15.97%（早安暴富 +0.3152B 与 KATAKANA +0.3072B 两票驱动）、w3/w4 为负、金狗仅放行 KATAKANA 1 只。
- 两臂累计/完整校验均通过（15 条 done RC=0、ERROR/WRITE_FAIL/GATE_EXC 全 0、版本 PT282/FP142/v175、preFilterSkipped 三组逐窗一致、独立 FIFO 对账零差异）；**不合并分支、不部署、不改缺省/策略库**。GD-P-1/GD-P-2 分支（`loop/loop-20261220-0709Z/GD-P-1` c46172e3 / `GD-P-2` e45a8781）留档未合并。


---

## 12. 本轮迭代归档

- 目录：`strategy-loop-runs/loop-20261220-0709Z/`（项目目录下，进 git）。
- 内容：`plan.json`、`state.json`、`analysis.json`、`ab-gd1/2.json`、`integrity-gd1/2.json`、`trt-gd1/2-summary.json`、`findings/`、`review/`（含 `shape-viability-evidence.md`、`golden-dog-low-roi-rootcause.md`、`ab-deep-review.md`）、`proposals/`、`skeptic/`（含 post_ab）、`improvement-points.json/.md`、`lead/status.json`、`lead/brief.md`、`report.md`、`golden-dog-w0/w1/`（report/csv/压缩 json）、`golden-block-*`、`golden-shapes-*`、`golden-dog-deep-dive.md`、`tools/`。
- 超大原始输出（`golden-dogs.raw.json`、未压缩 `golden-dogs.json`）保留在工作目录 `logs/` 未入库；归档内提供 `.json.gz` 与 CSV+report。

---

## 13. 下一阶段交易策略提议（Lead，待 Boss 批准）

> 引擎已新增 `config.pointTypes.cardQuota`（1=全额/0.5=半额；不激活用 `active:false`），实盘/虚拟/回测同一口径。以下全文来自 `next-strategy.md`（机读 `next-strategy.json`）。

### 下一阶段交易策略提议 — loop-20261220-0709Z（Lead）

> 依据：T430 五窗基线（PT281/FP141/v175；overall 570 回合 / 39.65% / ROI 17.41% / +19.8420B；w0 0.28%；recent 4.79%）+ 本轮 GD-P-1/GD-P-2 A/B 否决 + 金狗低 ROI 定因。
> 引擎已支持：`config.pointTypes.cardQuota = {类型 id: 比例}`（1=全额、0.5=半额；不激活用 `active:false`）；卡账本张数不随额度缩放，卖腿 cards 比例语义不变。以实盘/虚拟/回测同一口径生效。
> **以下为提议策略（待 Boss 批准；未部署/未重启实盘）**。投影=按各类型基线回合 PnL/成本×额度线性缩放（实际以五窗引擎 A/B 为准）。

#### 规则（用户 2026-12-20 裁定）

- 某 pointType **全窗（4~5 窗）都很糟糕** → **不激活**（`active:false`）。
- **只有前期好、近窗（w0/w1）差** → **只跑一半交易额**（`cardQuota:0.5`）。
- **近窗好** → **跑全额**（`cardQuota:1`）。
- 说明：本轮 7 个活跃类型中没有严格「4~5 窗全负」的类型；`market_maker_rhythm_pit`（n=7，w0 −19.52%/w3 −24.01%、w1 +47.87% n1、w2 +136.70% n2、w4 无交易；recent 仅 +2.94% n3）按「样本过薄 + 窗间方向反复 + 强势做市币缺省停用」归为**不激活**。其余 6 类按规则分档。

#### 逐 pointType 额度表

| pointType | 分配 | cardQuota | 总体 n / 胜率 / ROI / 净额 | recent (w0+w1) n / ROI | w0 n / 胜率 / ROI | 判定依据 |
|---|---|---:|---|---|---|---|
| `mm_early_organic_momentum` | **全额** | 1 | 99 / 43.43% / 17.80% / +3.5252B | 42 / **+24.47%** | 17 / 47.06% / **+27.43%** | 近窗与 w0 均正，五窗全正（w2 +7.45 / w3 +1.31 / w4 +31.46） |
| `high_momentum_cool_turnover` | **全额** | 1 | 33 / 51.52% / 30.63% / +2.0219B | 7 / **+21.60%** | 4 / 75.00% / **+24.84%** | 近窗与 w0 均正、五窗全正（w2 +22.31 / w3 +26.09 / w4 +59.03）；样本偏薄（n33/recent7），持续监测 |
| `mm_early_confirm` | **半额** | 0.5 | 157 / 32.48% / 16.78% / +5.2701B | 51 / **−4.96%** | 29 / 20.69% / **−9.34%** | 前期好（w2 +40.20 / w3 +14.29 / w4 +35.69）但近窗差且 w0 最大亏损 −0.5419B |
| `high_hold_retail` | **半额** | 0.5 | 141 / 46.10% / 15.73% / +4.4364B | 39 / **−1.40%** | 17 / 35.29% / **−3.79%** | 前期好（w2 +7.57 / w3 +19.99 / w4 +35.69）但近窗差 |
| `market_maker_regular_pit` | **半额** | 0.5 | 107 / 31.78% / 9.85% / +2.1068B | 39 / **+1.44%** | 19 / 26.32% / **−3.76%** | 前期好（w2 +16.08 / w3 +13.51 / w4 +13.60）但近窗弱（w0 负、recent 1.44%、overall <15%） |
| `market_maker_late_pit` | **半额** | 0.5 | 26 / 50.00% / 38.72% / +2.0132B | 7 / **−5.00%** | 4 / 0% / **−23.51%** | 前期强（w1 +19.66 / w2 +46.11 / w3 +81.80 / w4 +21.83）但 w0/recent 差 |
| `market_maker_rhythm_pit` | **不激活** | —（`active:false`） | 7 / 42.86% / 33.46% / +0.4684B | 3 / +2.94% | 2 / 0% / −19.52% | 样本过薄、窗间方向反复（w0 −19.52 / w1 +47.87 n1 / w2 +136.70 n2 / w3 −24.01 / w4 无）；强势做市币缺省停用 |
| `normal` | 兜底激活（不交易） | — | 0 / — / — / — | — | — | 分类兜底恒保留；normal 信号引擎丢弃不交易 |

其余注册表类型（如 `late_pit_shakeout_reclaim` 等）本轮无数据/非活跃：保持 `active:false`。

#### 配置片段（实验层 `config.pointTypes`）

```json
{
  "active": {
    "downtrend_recovery_reentry": false,
    "stall_recovery_reentry": false,
    "famous_holder_cold_pit": false,
    "strongbacker_solo_dance": false,
    "suspected_weak_zhuang": false,
    "smart_money_trend_climb": false,
    "steady_trend_climb": false,
    "market_maker_rhythm_pit": false,
    "market_maker_low_pit": false,
    "mm_early_organic_momentum": true,
    "high_momentum_cool_turnover": true,
    "market_maker_regular_pit": true,
    "mm_early_confirm": true,
    "late_pit_shakeout_reclaim": false,
    "market_maker_late_pit": true,
    "unfired_low_activity": false,
    "high_hold_retail": true,
    "normal": true
  },
  "cardQuota": {
    "mm_early_organic_momentum": 1,
    "high_momentum_cool_turnover": 1,
    "mm_early_confirm": 0.5,
    "high_hold_retail": 0.5,
    "market_maker_regular_pit": 0.5,
    "market_maker_late_pit": 0.5
  }
}
```

克隆命令（示例，先 `--dry`；不自动启动/部署）：
```bash
node scripts/clone-experiment.cjs --src <基底expId> --name <新实验名> \
  --point-types 'normal,mm_early_organic_momentum,high_momentum_cool_turnover,mm_early_confirm,high_hold_retail,market_maker_regular_pit,market_maker_late_pit' \
  --point-type-quota '{"mm_early_organic_momentum":1,"high_momentum_cool_turnover":1,"mm_early_confirm":0.5,"high_hold_retail":0.5,"market_maker_regular_pit":0.5,"market_maker_late_pit":0.5}' --dry
```

#### 按 T430 五窗基线线性投影（仅方向，未跑新 A/B）

| 口径 | 现状基线 | 下一阶段策略（投影） | 变化 |
|---|---|---|---|
| **w0**（最优先） | 92 回合 / 30.43% / ROI **0.28%** / +0.0513B / 成本 18.4 | 92 回合 / 30.43% / ROI **5.68%** / +0.6303B / 成本 11.1 | **ROI +5.40pt**（仍低于 10% 目标；需继续迭代） |
| **w1** | 96 / 35.42% / 9.12% / +1.7512B | 96 / 35.42% / **11.72%** / +1.4410B / 成本 12.3 | ROI +2.60pt |
| **recent w0+w1** | 188 / 32.98% / **4.79%** / +1.8025B | 188 / 32.98% / **8.85%** / +2.0713B / 成本 23.4 | **ROI +4.06pt** |
| **overall** | 570 / 39.65% / **17.41%** / +19.8420B / 成本 114.0 | 570 / 39.65% / **17.93%** / +12.4604B / 成本 69.5 | ROI +0.52pt；成本 −39%（风险敞口下降） |
| w2 / w3 / w4 | 22.27% / 17.44% / 32.61% | 18.84% / 17.02% / 33.89% | 旧窗作稳健性背景 |

**阅读**：
- 该额度策略的核心效果是**收缩近期负贡献类型的仓位、把资金权重集中到近窗正收益的 `mm_early_organic_momentum` / `high_momentum_cool_turnover`**：w0 从 0.28% 提升到 ~5.68%，recent 从 4.79% 提升到 ~8.85%，overall 17.41%→17.93%，总投入成本 114→69.5（仓位敞口 −39%）。
- **仍未达到 w0 >10% 目标**：下一步仍需 Lead 驱动卖侧（profitLock 右尾截断/弱类型）与弱类型买侧优化，不能把额度分配当作达标的终点。
- 投影为线性近似（同一批回合只缩放 PnL/成本，未考虑资金竞争/路径变化）；正式生效前应按红线在 182 同代码五窗引擎 A/B 验证（引擎已支持该配置）。

---

## 14. 金狗召回形态结论：能召回 vs 不能召回（分类）

> 以下全文来自 `review/golden-dog-recall-shapes.md`；机读聚合 `review/golden-recall-analysis.json`；生成脚本 `tools/golden-recall-analysis.cjs`。

### 金狗召回形态结论：能召回的金狗 vs 不能召回的金狗（分类）

- runId：`loop-20261220-0709Z`
- 样本范围：T430 五窗基线近期两窗 **w0（2026-12-18~12-20）+ w1（2026-12-16~12-18）** 共 **139 只金狗**（`golden-dog-miss --deep`，剔除 wash/high_mcap_wash/pump_dump，最高涨幅 ≥500%），基线版本 PT281/FP141/v175。
- 口径：**能召回 = 基线策略实际已买入（A 桶，25 只）**；**不能召回 = 未买入（B 门链拒 75 只 + D3 零信号 39 只 = 114 只）**；C 过门未成交 0、D4 0。GD-P-1/GD-P-2 试验性放行 4 只（CHEPE/Fsoul/串子/Devbuy）已被五窗 A/B + post_ab 否决，不计入当前能召回集合（其低 ROI 根因见 `golden-dog-low-roi-rootcause.md`）。
- 数据源：`findings/golden-dog.json`（shapeProfiles 139 / bCases 75 / d3 列表）、`golden-shapes-w0/w1.json`、`golden-dog-w0/w1/golden-dogs.json`、`golden-block-w0/w1.json`；机读聚合：`review/golden-recall-analysis.json`；生成脚本：`tools/golden-recall-analysis.cjs`。

---

#### 0. 一句话结论

- **能召回的金狗：早期“热 + 快 + 买额厚 + 买在加速段”的金狗。** 首 60 秒高活跃（中位 135 笔、买 104 笔、买额 14.09 BNB、71 钱包、60 块、60s 涨幅 +258%）；峰值来得快（见顶中位 491s ≈ 8 分钟、峰在 1m 第 8 根）；峰前回撤浅（中位 16.4%）；主要由早买/动量系买腿接住（`mm_early_organic_momentum` 11、`mm_early_confirm` 3、`high_momentum_cool_turnover` 3，合计 17/25），HHR 接住 4 只；平台几乎全是 flap（24/25）；形态集中于 `fast_ladder` / `instant_spike` / `pullback_relaunch` / `steady_climb`，`slow_heat` 与 `choppy_wave` 零召回。
- **不能召回的金狗：两大类、六种画像。**
  - **B 类（有信号被门链拒，75 只，65.8%）＝“看到了但主动不追/风控拦”**：买点偏后段（峰值中位 1086s ≈ 18 分钟、峰前回撤 30.2%、61% 多段拉升）；被 **HHR 门臂 39 只**（52%）+ **做市保护臂 28 只**（37%）+ **早买保护臂 8 只**（11%）拦下。代表形态：`pullback_relaunch` 46 只（追高带/峰后枯竭）、`instant_spike` 12 只（原数卖回/臭名钱包等）、`fast_ladder` 10 只。
  - **D3 类（零信号，39 只，34.2%）＝“现有 7 条有效买腿一条都没命中”**：首 60 秒整体偏冷（中位 27 笔、1.47 BNB、16 钱包、60s +15%），峰值很慢（见顶中位 3828s ≈ 64 分钟、峰在 1m 第 63 根）；内部再分 3 类：**低活跃长尾慢热 15 只**（慢热 6 + 低活回调 9，首 60s 1~2 笔/0.5~0.7 BNB）、**高活跃急拉/阶梯零命中 10 只**（instant 6 + fast_ladder 4，首 60s 巨量急拉 89 笔/14.7 BNB/60s +470%，但峰在 ≤1~3 根 1m 内，腿条件全失配）、**中高活跃回调/稳步零命中 14 只**（pullback 10 + steady 4，首 60s 41.5 笔/3.84 BNB/60s +60%，回调/慢爬结构但 7 腿零命中）。
  - **核心差异**：不是单一形态决定，而是 **首 60 秒活跃度 / 买额 / 钱包广度 / 买点相对峰值的时机** 决定能否被早买动量系接住；若没被早买系接住，HHR/做市/早买保护臂会在后段（追高、峰后枯竭、捆绑/脉冲/原数卖回）主动拦截；再往下就是现有腿条件完全覆盖不到的稀疏慢热与极端急拉结构。

---

#### 1. 三类金狗核心特征对比（中位数）

| 特征（中位） | **能召回 A（25）** | **B 门链拒（75）** | **D3 零信号（39）** | 读法 |
|---|---:|---:|---:|---|
| 首 60s 成交笔数 | **135** | 83 | 27 | A 最热；D3 明显偏冷 |
| 首 60s 买/卖笔数 | **104 / 34** | 59 / 25 | 26 / 1 | D3 几乎只有买单（买笔数占比 94.7%） |
| 首 60s 买额 BNB | **14.09** | 8.33 | 1.47 | A 买盘最厚；D3 仅零头 |
| 首 60s 钱包数 | **71** | 52 | 16 | A 参与最广；D3 少数钱包 |
| 首 60s 区块数 | **60** | 48 | 11 | D3 成交集中/稀疏 |
| 首 60s 价格涨幅 | **+258.0%** | +112.7% | +15.4% | A 买在明显加速段 |
| 首 60s 内最大涨幅 | **+288.2%** | +161.6% | +25.3% | 同上 |
| 首块买钱包数 / 首块买额 | 2 / 0.77B | 1 / 0.50B | 1 / 0.52B | A 首块不过度集中、后续扩散更好 |
| 见顶时间（相对首笔） | **491s（≈8.2min）** | 1086s（≈18min） | 3828s（≈64min） | A 最快，D3 最慢 |
| 峰值所在 1m K 线 | 第 8 根 | 第 18 根 | 第 63 根 | 同上 |
| 峰前最大回撤 | **16.4%** | 30.2% | 21.5% | A 走势更干净，B 回调更深/多段 |
| 多段拉升（二次创新高）占比 | 44% | **61%** | 49% | B 以回调后再启动为主 |
| 全生命周期最高涨幅 | +1000.4% | +812.7% | +991.3% | 都是 ≥5x 金狗 |
| 平台（flap 占比） | **24/25（96%）** | 65/75（87%） | 37/39（95%） | 主战场在 flap |

> 风险提示：以上是 T430 基线的事后画像；买点后能否兑现取决于卖腿（见 `golden-dog-low-roi-rootcause.md`：放行的 CHEPE/Fsoul 均出现买后 MFE +80%/+73% 但被 profitLock −30% 回撤截断）。

---

#### 2. 六种形态的召回率

| 形态 | 总数 | 能召回 A | 不能召回 B（门链拒） | 不能召回 D3（零信号） | 召回率 | 一句话 |
|---|---:|---:|---:|---:|---:|---|
| **快速阶梯拉升** `fast_ladder` | 20 | 6 | 10 | 4 | **30.0%** | 最容易召回：首 60s 最热、3~5 根 1m 见顶，早买动量系能接住 |
| **首 2 分钟急拉见顶** `instant_spike` | 24 | 6 | 12 | 6 | **25.0%** | 次易：能接住的买在急拉前半段；接不住的被原数卖回/臭名钱包等保护臂拦，或零信号 |
| **稳步爬升** `steady_climb` | 10 | 2 | 4 | 4 | **20.0%** | 样本薄；A 首 60s 很热（170 笔/14.7B），D3 只有 36 笔/2.8B 偏冷 |
| **回调后再启动** `pullback_relaunch` | 76 | 11 | 46 | 19 | **14.5%** | 数量最大但最难召回：多数在第二波/回调后已过最佳买点，被 HHR 追高/峰后枯竭臂拦或零信号 |
| **慢热低早期活跃** `slow_heat` | 8 | 0 | 2 | 6 | **0%** | 首 60s 仅 ~2 笔/0.5B，与现有做市/早买/HHR 门槛结构性失配 |
| **震荡上行** `choppy_wave` | 1 | 0 | 1 | 0 | **0%** | 仅 1 只样本，做市保护臂拦 |

**能召回的形态集合 = {fast_ladder, instant_spike, pullback_relaunch, steady_climb}；召不回的极端 = slow_heat / choppy_wave。**

---

#### 3. 能召回的金狗是什么样子（A 桶 25 只）

##### 3.1 由谁买到的（买腿 × 类型）

| 买腿 / pointType | 数量 | 占 A | 触发腿 id | 典型票 |
|---|---:|---:|---|---|
| `mm_early_organic_momentum` | **11** | 44% | `buy_5_24` | 大孜然、埃隆皇帝、ARTEX、CARDS、羊你一生、psyopcat、FLOOR、BC、NIUNIU |
| `high_hold_retail` | 4 | 16% | `buy_2_27` | Hooke、币圈不打羊、BSC不打烊、NPC |
| `mm_early_confirm` | 3 | 12% | `buy_3_29` | BIBI、温暖小羊、树懒 |
| `high_momentum_cool_turnover` | 3 | 12% | `buy_6_25` | alife、QRM、nobodyinc |
| `market_maker_regular_pit` | 2 | 8% | `buy_1_26` | WAJ、BOME |
| `market_maker_late_pit` | 1 | 4% | `buy_4_31` | 橘宝 |
| `market_maker_rhythm_pit` | 1 | 4% | `buy_0_20` | C20BNB |

- **早买/动量系是召回主力**：`mm_early_organic_momentum + mm_early_confirm + high_momentum_cool_turnover` 合计 17/25（68%）；HHR 4 只（16%）；其余做市系 4 只（16%）。
- 25 只平均 ROI **+57.12%**、中位 **+41.34%**、16/25 胜（`bought_both`，control=处理同笔），说明 A 桶不仅“买到了”，平均收益也为正。

##### 3.2 按形态看能召回的代表票与特征

| 形态 | A 数 | 代表票（窗口 / 类型） | A 组特征（中位） |
|---|---:|---|---|
| `pullback_relaunch` | 11 | BIBI(w0/early_confirm)、E/Skill(w0/organic)、橘宝(w0/late_pit)、ARTEX(w1/organic)、Hooke(w1/HHR)、CARDS(w1/organic)、羊你一生(w1/organic)、币圈不打羊(w1/HHR)、psyopcat(w1/organic)、温暖小羊(w1/early_confirm)、BSC不打烊(w1/HHR) | 首60s 93 笔/8.49B/55 钱包/+129%；峰 3500s；这类能召回多靠早买系在第一次启动时介入，或 HHR 在站住后接住；仍是最难召回形态（14.5%） |
| `instant_spike` | 6 | 大孜然、埃隆皇帝、C20BNB、美绵绵祥绵绵善绵绵、nobodyinc、BC | 首60s **139 笔/14.81B/86 钱包/+582%**；峰 74.5s（1m 第 1 根）——极热极快，早买系在急拉前段接住 |
| `fast_ladder` | 6 | alife、WAJ、QRM、BOME、NIUNIU、NPC | 首60s **172 笔/15.19B/109.5 钱包/+257%**；峰 242.5s（1m 第 3.5 根）；峰前回撤仅 2.1%——最干净的加速阶梯 |
| `steady_climb` | 2 | FLOOR、树懒 | 首60s **170 笔/14.72B/88.5 钱包/+256%**；峰 880s（1m 第 14 根）——样本少但早期同样很热 |

**能召回的共性画像**：
1. **首 60 秒就很热**：大量真实买卖（中位 135 笔）、买额厚（14 BNB）、钱包广（71 个）、金额分散在多个块（60s 前块均 2.4 笔/块，首块单钱包集中度低）；
2. **买在加速段、见顶快**：60s 已经 +258%，但 60s 后到峰值还有 +226% 空间；峰在 1m 第 8 根左右（中位 8.2 分钟）；
3. **走势干净**：峰前最大回撤 16.4%，非深回撤/多段反复（多段拉升仅 44%）；平台几乎全 flap；
4. **被早买/动量系类型或站住后的 HHR 接住**；6 种形态中只有 4 种能召回，`slow_heat` / `choppy_wave` 完全接不到。

---

#### 4. 不能召回的金狗分类（114 只，完整划分）

##### 4.1 分类树（数量闭合）

```
不能召回金狗 114
├── B 有信号被门链拒 75（65.8%）
│   ├── B-HHR 点位形态/派发臂 39（主拒：high_hold_60s_band 20、high_hold_peak_dry 10、long_gap 3、thin_turnover 2、thin_roundtrip 1、near_peak_high_cap 1、ma60_deep_fall 1、holder_shrink 1）
│   ├── B-做市系保护臂 28（主拒：double_giant_block 6、pulse_leg 6、notorious_holder 5、giant_buy_block 2、fast_block_pull 2、heavy_sell_pressure 1、micro_bundle_streak 1、burst_then_dry 1、first_big_buy_blocks 1、multi_wallet_bundle 1、exact_roundtrip 1、holder_recent4_weak 1）
│   └── B-早买系保护臂 8（主拒：mm_early_low_exact_sell 7、mm_early_high_ath 1）
└── D3 零信号 39（34.2%）
    ├── D3-低活跃长尾慢热 15（slow_heat 6 + 低活跃回调后再启动 9）
    ├── D3-高活跃急拉/阶梯零命中 10（instant_spike 6 + fast_ladder 4）
    └── D3-中高活跃回调/稳步零命中 14（pullback_relaunch 活跃 10 + steady_climb 4）
```

> 按形态 × 原因细分（每行合计=该形态不能召回数）：

| 形态 | B-HHR臂 | B-做市保护臂 | B-早买保护臂 | D3-低活跃长尾 | D3-高活跃急拉阶梯 | D3-中高活跃回调稳步 | 不能召回合计 | 能召回 A | 召回率 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `pullback_relaunch` | 30 | 13 | 3 | 9 | 0 | 10 | 65 | 11 | 14.5% |
| `instant_spike` | 1 | 7 | 4 | 0 | 6 | 0 | 18 | 6 | 25.0% |
| `fast_ladder` | 4 | 5 | 1 | 0 | 4 | 0 | 14 | 6 | 30.0% |
| `steady_climb` | 2 | 2 | 0 | 0 | 0 | 4 | 8 | 2 | 20.0% |
| `slow_heat` | 2 | 0 | 0 | 6 | 0 | 0 | 8 | 0 | 0% |
| `choppy_wave` | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0% |
| **合计** | **39** | **28** | **8** | **15** | **10** | **14** | **114** | **25** | **18.0%** |

##### 4.2 六种不能召回画像（逐类说明）

###### ① B-HHR-追高带/回踩带拒（`high_hold_60s_band` 20 只等 HHR 臂 39 只中的主体）
- **样子**：首 60s 有真实热度（中位 69~166 笔、买 5~11 BNB），随后走成 **回调后再启动/多段拉升** 或高位急拉；买点出现时 60s 涨幅已 >15%（追高）或 <0（下跌反抽），或买入时已贴近峰顶。
- **为什么不能召回**：HHR 显式激活臂 `high_hold_60s_band: chg60Pct < 0 OR > 15` 直接拒绝——系统看到了，但按“缓慢抬升带”的 HHR 买点定义不追；同族 `high_hold_peak_dry`（峰后流动性枯竭）、`high_hold_long_gap`（长断档）、`high_hold_thin_turnover`（高市值空心换手）等进一步拦。
- **代表票**：ANON（w0，60s 涨幅 +98.85% 被 `high_hold_60s_band` 拒；后续 +1390%）、WAJ（peak_dry + 峰后枯竭）、Bridge（peak_dry）、CHEPE（60s_band；GD-P-1 曾放行，+24.23% 被卖腿截断）、燃烧羊2027、恶魔小猫、KATAKANA（60s_band；GD-P-2 放行唯一正例 +153.62%）、LOCKIN/一只羊/烤了熊（fast_ladder）。
- **性质**：**主动风控拒**，不是没信号；GD-P-1/GD-P-2 已实测放宽 `peak_dry`/`ma60` 阈值均不成立（近期/放行带负），不应把这 39 只简单归为误伤。

###### ② B-HHR-峰后枯竭/贴顶/派发类（`high_hold_peak_dry` 10、`long_gap` 3、`thin_turnover` 2、`thin_roundtrip` 1、`near_peak_high_cap` 1、`ma60_deep_fall` 1、`holder_shrink` 1）
- **样子**：早期拉过一波（首 60s 常见 100~200 笔），但买点出现时已在高位横盘/回落：峰后成交额只剩峰值 4~8%、长断档、高市值低换手、贴近峰顶市值、买前 1 分钟均价深跌或峰后持币地址净减少。
- **为什么不能召回**：HHR 的保护逻辑是“冲高后无承接 / 高位派发不接”，`high_hold_peak_dry` 等臂命中；这些是高位接盘风险；B 桶 `pullback_relaunch` 46 只末价较峰值回撤中位 −35.6%，其中 20/46（43.5%）回吐 ≥80%，多数是回吐票而非可持有票。
- **代表票**：WAJ、Bridge、旺柴、BurnKing、串子、1比特宇宙、GalaxyCoin、美羊羊、祥绵绵、祥祥美美善善。
- **注意**：`串子` 被 `high_hold_peak_dry` 拦（GD-P-1 放行后 −19.77%）；`WAJ` 在 GD-P-1 里被放行部分表现亦弱。

###### ③ B-做市保护臂拦截（28 只：`mm_double_giant_block` 6、`mm_pulse_leg` 6、`mm_notorious_holder` 5、`mm_giant_buy_block` 2、`mm_fast_block_pull` 2、`mm_heavy_sell_pressure` 1、`mm_micro_bundle_streak` 1、`mm_burst_then_dry` 1、`mm_first_big_buy_blocks` 1、`mm_multi_wallet_bundle` 1、`mm_exact_roundtrip` 1、`mm_holder_recent4_weak` 1）
- **样子**：以 `instant_spike`（7）、`pullback_relaunch`（13）、`fast_ladder`（5）为主，首 60s 很热（instant 组中位 193 笔/24.8B/109 钱包/+532%）——出现单块巨买/双巨块/脉冲拉盘/臭名钱包参与/多钱包捆绑/原数往返/卖压沉重/前期主块过小等做市或作弊特征。
- **为什么不能召回**：做市系/通用保护臂命中，属于“看见但判定为拉盘/操纵形态，不追”；`mm_pulse_leg`（腿内涨幅过度集中）尤其针对急拉末端；`mm_exact_roundtrip` 抓原数往返。
- **代表票**：嗅嗅（instant/mm_notorious_holder）、豆豆（double_giant_block）、Pampuh（giant_buy_block）、回首羊（pulse_leg）、理财羊（double_giant_block）、PIGGYBANK（micro_bundle_streak）、QUTA（burst_then_dry）、PEPEOW（first_big_buy_blocks）、ZERODAY（multi_wallet_bundle）、Fsoul/Devbuy（pulse_leg/exact_roundtrip，GD-P-1 放行均低收益）、ONE（choppy_wave/double_giant_block）。
- **性质**：**高风险保护臂**；B 中 35/75 有 sole 臂、40/75 多臂共拦（无 sole）；无 sole 的多臂共拦票单改一臂也放行不了。

###### ④ B-早买保护臂拦截（8 只：`mm_early_low_exact_sell` 7 + `mm_early_high_ath` 1）
- **样子**：早买系触发（instant_spike 4、pullback 3、fast_ladder 1），但存在「有卖单但原数卖回笔数占比 <20%」（缺乏原数接盘/纯散卖出货）或早期涨幅已过高（ath 过高）。
- **为什么不能召回**：早买系共享保护臂；用户已看过命中票页并裁定作弊概率高；T337 引擎 A/B 支撑、T336 小额豁免测试全部更差。代表：SPACE SHEEP、埃隆·、APARTMENT、BRRRRR、量子、吉祥羊、招财猫、ZGOAT。
- **性质**：**保护臂主动拦**；`mm_early_low_exact_sell` 7/8 是 B 中 sole 比例最高的家族（7/8 sole），即单改这一臂理论上可放行最多 7 只——但 T424b 全信号静态/引擎证据均为负，不能为了金狗个别票放宽。

###### ⑤ D3-低活跃长尾慢热（15 只：`slow_heat` 6 + 低活跃 `pullback_relaunch` 9）
- **样子**：首 60s **极冷**——slow_heat 中位仅 2 笔/0.5 BNB/2 钱包/60s +0.37%；低活回调中位 1 笔/0.72 BNB/1 钱包/60s 几乎 0%；随后用几十分钟到十几小时慢拉（峰在 1m 第 18~1157 根，峰中位 1064s / 69473s）。
- **代表票**：`slow_heat`：Djungelskog、恩皮西、火羊、RSG、春晚不打羊、善绵绵；`低活回调`：币安不打烊、不打羊就不打烊、WAJ(w0)、羊光大道、Santa、喜气洋洋、春晚不打羊(w1)、像素谷、领头羊。
- **为什么不能召回**：现有 7 条有效买腿都要求「早期活跃/每块有交易/成对/高 tps/HHR age≥180 且持续站住」；这类票首 60s 交易稀疏、金额极小，`replayHits=[]`（7 腿全零命中）。且窗口集中 w1（羊系/春晚仿盘主题），叙事主题不可作链上截面因子；既有 late-entry 候选在 w0/w1 前向收益全负。
- **性质**：**结构性盲区（新类型候选观察区）**——若未来做低活跃慢热新 pointType，需要能事前算的“低沉闷后启动”因子，并先证明 ROI≥15% 且召回够多；目前不立项。

###### ⑥ D3-高活跃急拉/阶梯零命中（10 只：`instant_spike` 6 + `fast_ladder` 4）
- **样子**：与 A 桶最像甚至更猛——首 60s 中位 **89 笔/14.74 BNB/60 钱包/60s +470%**，峰在 1m 第 0~3 根（中位 67.5s，instant 9~30s）；例：电子羊（73 笔/20.8B/60s +1176%）、美祥善（145 笔/30B/+1122%）、Plink（115 笔/12.8B/+279%）、你放羊过来、SFM、YZ、K线上羊、PI、美绵绵祥绵绵善绵绵。
- **为什么不能召回**：7 条有效买腿条件全部零命中（`replayHits=[]`）——它们太早/太快/年龄太小或结构不符现有腿阈值；等符合条件的帧出现时往往已过峰（多数末价回吐大）。不是被门拒（没有信号），而是**触发层完全没覆盖**。
- **性质**：**触发层盲区**；潜在新 pointType 方向，但之前 instant_spike 形态立项评估结论为不立项（追高无正收益/与 HHR age≥180 冲突、D3 6 只需 fire 帧因子重放），当前只作观察。

###### ⑦ D3-中高活跃回调/稳步零命中（14 只：活跃 `pullback_relaunch` 10 + `steady_climb` 4）
- **样子**：首 60s 有中高活跃度（中位 41.5 笔/3.84 BNB/27.5 钱包/60s +60%），后走多段回调或稳步长爬（峰在 1m 第 105 根左右，峰中位 6351s ≈ 106 分钟）；例：马始皇（69 笔/6.7B/+23%）、ZGOAT（29 笔/4.2B/+73%）、SPACESHEEP（65 笔/12B/+380%）、TWO（38 笔/9.3B/+470%）、币安人不打羊/币安不打羊/祥绵绵/薅羊毛（steady）。
- **为什么不能召回**：7 腿重放零命中；买点触发需要特定子句组合（早买系的年龄/成交额/捆绑/HHR 的 age+站住+名单参与等），这批票在“有活跃度但结构不匹配”的缝隙里。
- **性质**：**触发层/判据缝隙**；需要 fire 帧因子重放逐条定位 7 腿失配子句，暂不立项。

---

#### 5. 方法论结论与后续含义（Lead 视角）

1. **能召回的核心不是“金狗”标签，而是早期热度+买额+钱包广度+买在加速段**；A 25 只的 60s 买额/钱包/先峰时间/浅回撤显著优于 B/D3。现有早买动量系（`mm_early_organic_momentum` / `mm_early_confirm` / `high_momentum_cool_turnover`）是最有效的召回腿；HHR 只补到 4 只。
2. **不能召回的 114 只中：75 只（65.8%）是“有信号但被保护臂/门臂拦”**，主要是 HHR 追高/峰后枯竭（39）+ 做市/早买保护臂（36）；这些多为主动风控，不是简单误伤（GD-P-1/GD-P-2 五窗 A/B 已否决放宽，T317/T337/T336 等保护臂有正 A/B 支撑）。**不要把这 75 只当“漏买损失”直接放宽。**
3. **D3 39 只是“触发层没覆盖”**：低活跃慢热 15、高活跃急拉/阶梯 10、中高活跃回调/稳步 14。若下一阶段要扩召回，优先研究方向不是继续放宽被证伪的 HHR 门臂，而是：
   - 对 **D3 高活跃急拉/阶梯 10 只**做 fire 帧因子重放，定位 7 条腿失配子句（是否存在可事前编码的早买新形态，须过 §3.1 业务/数据/ROI≥15%+召回门槛）；
   - 对 **D3 中高活跃回调/稳步 14 只**做同样失配子句审计；
   - **D3 低活跃慢热 15 只**属主题/极稀疏盘，暂不立项。
4. **能召回并不等于赚钱**：A 25 只平均 +57.12%，但单看放行的 4 只 HHR 金狗平均 +4.85%（且被 profitLock −30% 截断）；下一阶段策略已把召回能力更强的 `mm_early_organic_momentum` / `high_momentum_cool_turnover` 设全额，其余近窗弱类型半额，`market_maker_rhythm_pit` 不激活（见 `next-strategy.md`）。

