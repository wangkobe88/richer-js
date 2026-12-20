# pointType 分析：market_maker_late_pit（loop-20261220-1355Z）

> 口径：PT284 / FP142 / 主包 trading-standard-v1 v175 / SPT6，commit `e1b9d2bc`；五窗基线 `w0=b79cff33` / `w1=f7760dd4` / `w2=a0e94096` / `w3=158bebaf` / `w4=434f6cae`（48h × 5，2026-12-10 01:30Z ~ 2026-12-20 01:30Z）。
> 182 只读补充审计在 182 工作树 `/home/ubuntu/richer-js-loop-1355` 执行（trades / strategy_signals / wss_price_ticks），26 回合合计 +2.013228B / 成本 5.20B / 50% 胜率与 `analysis.json` 逐位一致；静态证据仅作线索，所有改动须经 skeptic + 五窗引擎 A/B。

## 一、类型交易理念与健康度

**交易理念（后段做市·回踩次低价坑）**：标的已启动并经过一段时间（`tokenAgeSec ∈ [120,450)`），盘面呈「每块有交易、同块钱包成对买入、台阶式拉盘」的做市形态；买点试图抓台阶中途回踩形成的次低价坑（且 T421 已收紧 `actTotalBnb>=2.5` / `actTradesPerSec>=2.5` / `chg30Pct>=10` / `athVsLaunchPct<=300`）。
**谁在买 / 对手盘**：做市者（同块成对钱包）制造台阶与回踩坑，散户/跟随盘在坑位承接；类型盈利依赖做市延续并最终毕业或二次拉升的右尾（5 个 bigWinner 占净额 82.1%，含 3 个毕业）；一旦后段做市台阶被派发/退潮打断，坑位买点会被惯性下跌打穿。

| 口径 | 回合 | 胜 | 胜率 | 净额(B) | 成本(B) | ROI | 中位 ROI | 均赢/均亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 全窗 | 26 | 13 | 50.00% | +2.0132 | 5.20 | 38.72% | +6.66% | +95.69% / −18.26% |
| w0 (12-18~12-20) | 4 | 0 | 0.00% | −0.1880 | 0.80 | −23.51% | −26.72% | — / −23.51% |
| w1 (12-16~12-18) | 3 | 1 | 33.33% | +0.1180 | 0.60 | +19.66% | −7.57% | +89.45% / −15.23% |
| w2 (12-14~12-16) | 11 | 6 | 54.55% | +1.0144 | 2.20 | +46.11% | +41.13% | +101.66% / −20.55% |
| w3 (12-12~12-14) | 6 | 4 | 66.67% | +0.9816 | 1.20 | +81.80% | +66.37% | +125.24% / −5.08% |
| w4 (12-10~12-12) | 2 | 2 | 100% | +0.0873 | 0.40 | +21.83% | +21.83% | +21.83% / — |
| **recent (w0+w1)** | **7** | **1** | **14.29%** | **−0.0701** | **1.40** | **−5.00%** | **−21.02%** | **+89.45% / −20.75%** |

- 薄样本：总 n=26（<30）、近期 n=7（<10）；w0 仅 4 回合全亏，单票可翻转结论（thin_sample / recent_thin_sample）。
- 买信号漏斗（182 只读）：5 窗 late_pit BUY 信号 73 条 → 成交 26（35.6%）；失败 47 条（w0 6 / w1 11 / w2 8 / w3 7 / w4 15）。
- 离场腿（按最终卖腿）：`sell_17_0` 高点回撤锁利 15 回合 53.3% 胜 / ROI +22.8% / +0.6830B；`sell_1_1` 做市形态破位 4 回合 0% 胜 / −18.5% / −0.1477B；`graduationSell` 3 回合 100% / +193.9% / +1.1637B；`sell_2_1` 下跌止损 A 2 回合 +0.0659B；`sell_7_7` 收益 100% 止盈 1 回合 +0.2541B；`noBuyExit` 1 回合 −0.0057B。
- 触发序（按该票全部 BUY 信号 rankAll）：T1 13 回合 69.23% / ROI 74.42% / +1.9350B；T2 3 / −3.58%；T3 1 / +53.64%；T4 7 / 14.29% / −9.47%；T5 1 / −2.84%；T6 1 / +65.36%。T2+ 合计 13 回合 4 胜 / +0.0782B / ROI ≈ +3.0%（按 red line `repeated-trigger-not-rollback` 不做配额回退）。

## 二、近期（w0+w1）亏损逐票解剖

| 窗 | 票 | 地址 | PnL(B) | ROI | 持仓 | 离场腿 | 触发序 | 买点因子/标签 | 卖侧延迟与归因 |
|---|---|---|---:|---:|---:|---|---|---|---|
| w0 | 橘宝 | `0x92135af55eab002ea6c1542c6b9215659c637777` | −0.0057 | −2.8% | 5.3s | noBuyExit | T5 | reb5=1.65，launchPB=33 | 无买卖拦截；noBuyExit 5.3s 早卖，post-exit 254s 最高 **+142.6%**（卖侧单票案例） |
| w0 | 财神YE | `0x2bfbd3b1fb00c707e1a7baee422085986a217777` | −0.0420 | −21.0% | 36.2s | sell_1_1 做市形态破位 | T4 | reb5=13.9，launchPB=41 | strong_downtrend_hold 拦 sell_2_1@−8.1% / sell_8_1@−14.8%（强度不够） |
| w0 | 太空水豚 | `0x0f9821d81bfa642f660e41743e8bb02d801c7777` | −0.0755 | −37.7% | 27.4s | sell_17_0 高点回撤 | T4 | reb5=9.52，launchPB=28 | strong_downtrend_hold 拦 sell_8_1@−20.9% / sell_2_1@−24.1%；买后 3.4s 即跌破 −10% |
| w0 | MEMECOIN | `0x348921a42a5fdf458656d36a3e3424843c217777` | −0.0648 | −32.4% | 35.2s | sell_2_1 下跌止损 A | T1 | reb5=14.58，launchPB=6 | strong_downtrend_hold 拦 sell_8_1@−15.7% / sell_3_1@−23.8%；买后 5.2s 跌破 −10% |
| w1 | GalaxyCoin | `0x5b1f505967c47b0c282d3006bbec7269731d7777` | +0.1789 | +89.5% | 522s | sell_17_0 高点回撤 | T4 | reb5=36.4，launchPB=13 | 近期唯一赢家：MFE +141.6%@335s，profitLock +89.5% 落袋（多腿被 famous/smart 拦后继续涨） |
| w1 | ONE | `0x79659c9b9983cf087685eef424c9bc620f627777` | −0.0458 | −22.9% | 90.6s | sell_17_0 高点回撤 | T4 | reb5=12.38，launchPB=49 | MFE +50.2%@54.6s；profitLockExit 在 +4.9% 被 famous_hold/smart_hold 拦，最终 −22.9% |
| w1 | CZ | `0x154045f22dbec269fd195fa381989393247c7777` | −0.0151 | −7.6% | 145.9s | sell_17_0 高点回撤 | T2（rankLate=2，2 条 late 信号） | reb5=34.17，launchPB=19 | MFE +70.3%@39.9s；profitLockExit 在 +27.0% 被 famous_hold 拦，最终 −7.6% |

**主因判断**：近期亏损是**买点层为主 + 卖侧门层放大**，不是卖腿阈值失职：
1. 6 个亏损票中 5 个买点前 5 秒自低点反弹幅度弱（`reboundFromLow5sPct<=14.58`：橘宝/财神YE/太空水豚/MEMECOIN/ONE），5 个反复回调（`launchPullbackN>=18`：橘宝/财神YE/太空水豚/ONE/CZ）；买后 27~146s 内快速下跌 −21%~−37%（除橘宝）。
2. 卖侧：近 6/7 回合有停损腿被 `strong_downtrend_hold` 以「强度不够 / 短线未涨」拦过；ONE/CZ 的 `profitLockExit` 在 +4.9%/+27.0% 被 `famous_hold/smart_hold` 拦（T363 续五仅对 late_pit 恢复两在场门）。但这两道门在全窗同样拦住赢家： GalaxyCoin、CZ(w2) +117.6%、K线人生 +56.8%、菜猫猫 +241% 等。
3. 全窗卖侧静态反证（182 全量 sell 信号）：假设放行首个被 `strong_downtrend_hold` 拦的卖信号 → 全窗 PnL **−0.400B**（recent +0.168B）；即使只对 `profit<=−5%` 放行仍全窗 −0.323B（菜猫猫 −17.5% 被放行后错过 +241% 毕业）。无条件恢复 `profitLockExit` 的 profit_lock 豁免 → 全窗 **−0.0706B**（recent +0.0721B）。故不建议单类型放宽卖门。
4. 固定的类型专属快止损（逐 tick 路径回放 26 票）：

| 止损线 | 全窗 PnL(B) / ROI | 近期 PnL(B) / ROI | 误伤赢家 |
|---:|---:|---:|---|
| 基线 | 2.0132 / 38.72% | −0.0701 / −5.00% | — |
| −8% | 1.0909 / 20.98% | +0.0868 / +6.20% | 7（羊高、菜猫猫、羊羔子等） |
| −10% | 1.2060 / 23.19% | +0.0673 / +4.81% | 4（羊高 +163→−11、羊羔子 +41→−10、菜猫猫 +241→−10、量子佩佩 +37→−11） |
| −15% | 1.1928 / 22.94% | +0.0315 / +2.25% | 3 |
| −20% | 1.5714 / 30.22% | −0.0107 / −0.77% | 1 |

固定快止损能救近期 4 个亏损票、不伤 GalaxyCoin，但砍全窗 2 个毕业赢家与 2 个普通赢家（PnL −0.81B），**否决**。

## 三、全因子覆盖审计

- `totalFactorKeys=362`；`scannedKeyCount=320`；`excludedKeyCount=42`（constant_value 24 / excluded_key 4 / observation_only 14，逐条写在 `excludedFactors`）。
- `factorSummaries` 320 键全量逐键进 `factorReview`（无静默跳过）；`thresholdMode=full`，`masksTested=11184`，`candidatesTotalBeforeLimit=215`，`candidatesTruncated=true`。
- `directionEligible` 侧 153 条（143 键）全部有对应 `improvementIdeas`（`PF-late-001~153`）；另有 10 条 `LA-late-*`（policy/卖侧/结构/新因子）。
- improvementIdeas verdict 分布：candidate 4（2 gate_arm + 2 policy_change）、backlog 28、rejected 130、needs_evidence 1。
- 说明：`analysis.json` 的 `t1Drop/t2Drop` 在本轮单回合 token 上恒为 T1（ordinal 恒 1），已用 182 全量 BUY 信号触发序重算：`reboundFromLow5sPct` DROP T1 5 回合 2 胜 ROI +10.83% / T2+ 7 回合 0 胜 −20.34%；`launchPullbackN` DROP T1 3 回合 1 胜 +6.39% / T2+ 12 回合 3 胜 −4.20%。

### 3.1 正式候选（2 个 gate_arm 的因子过滤备选）

| 因子 / 方向阈值 | 含义 | DROP | KEEP | ΔROI | 近期 ΔROI | 逐窗 DROP 负 | top5 / big 误伤 | 裁决 |
|---|---|---|---|---:|---:|---|---|---|
| `reboundFromLow5sPct <= 14.58` | 买点前 5s 自低点反弹幅度；低=仍贴坑底无承接（接刀） | 12 / 16.67% / −7.35% / −0.1765B | 14 / 78.57% / +78.20% / +2.1897B | +39.48pt | +45.94pt（DROP 5 全亏 −23.38% / KEEP 2 40.94%） | 3/4 | 0 / 0 | **候选 PTL-1355-1** |
| `launchPullbackN >= 18` | 发行以来自高点回撤≥5% 次数；高=反复回调、台阶被多次打断衰竭 | 15 / 26.67% / −2.08% / −0.0624B | 11 / 81.82% / +94.35% / +2.0756B | +55.63pt | +33.51pt（DROP 5 全亏 −18.41% / KEEP 2 28.51%） | 3/5 | 0 / 0 | **候选 PTL-1355-2** |

### 3.2 主要 backlog（同向但未进本轮 A/B，节选）

| 因子 / 方向 | DROP → KEEP ROI | ΔROI | 近期 Δ | 备注 |
|---|---|---:|---:|---|
| `buyVolumeBnbSinceFirstBigBuy08 >= 18.12` | −2.23% → 66.19% | 27.47 | 45.94 | 覆盖 96.2%，drop n=9 |
| `priceMa60SlopePct <= 12.77` | −21.22% → 56.72% | 18.00 | 45.94 | 覆盖 92.3%、drop n=5 薄；买前 1 分钟走平/转跌 |
| `buyAmountCoreCount >= 80` | −8.46% → 73.31% | 34.59 | 33.51 | 大买单笔数多/拥挤 |
| `buyCount60s >= 56` | −3.65% → 69.79% | 31.07 | 23.06 | 近 60s 买盘过热 |
| `actTotalBnb60Ex15Buy >= 4.47` | −2.76% → 69.14% | 30.42 | 23.06 | 前段买盘已释放 |
| `buyVolumeBnbExSybil >= 18.45` | −22.23% → 53.23% | 14.51 | 21.49 | 剔 sybil 后买盘仍拥挤 |
| `bigBuyersCount >= 39` / `washWalletCount >= 45` / `actTotalBnb90s >= 18.01` / `swingDirSwitchN >= 19` / `sellCount >= 98` / `buyCount >= 115` / `buyWallets >= 105` / `holders >= 64` / `holdersExSybil >= 58` 等 | 见 JSON | 24~33 | 11~23 | 共 24 条 backlog（完整见 `improvementIdeas`） |

**红线/已否证排除（节选）**：`tradedBlkWin60s`、`actTotalBnb30s`、`actTradesPerSec30s`（T421 明确不改）；`maxBlockBuyBnb`（T317 续四否证）；famous 行为分组键（v18 样本内纯观察）；价格尺度键（firstPrice/launchPrice/collectionPrice/currentPriceBnb/highestPrice）；重触发配额回退（red line `repeated-trigger-not-rollback`）；低覆盖/薄 DROP/top5 或 bigWinner 误伤项在 `factorReview` 中逐键写明原因。

## 四、激进候选（按推荐排序）

### PTL-1355-1（rank 1）｜gate_arm：`mm_late_weak_rebound_pit`（`reboundFromLow5sPct <= 14.58` 拒）

- **因子含义**：买点前 5 秒价格自局部最低点的反弹幅度（%）。低值=现价仍贴坑底/刚创新低、无承接确认（接刀）；高值=已自低点明显反弹（坑底右侧确认）。
- **改法含义**：仅 `market_maker_late_pit.policy.factorCheckArmActivate` 末位追加显式激活臂（条件 `reboundFromLow5sPct <= 14.58`，键缺失/非有限数 fail-open 不拦）→ 拒；拦「坑底未确认承接的追跌买点」，放过「已反弹≥15% 的坑右侧买点」。不改触发判据/主包 P31，零新 FA 键（`reboundFromLow5sPct` 已在 FA `_buildFactorMap` + `FactorBuilder` 投影）。
- **数据**：DROP 12 回合 16.67% 胜 / ROI −7.35% / −0.1765B vs KEEP 14 回合 78.57% 胜 / ROI +78.20% / +2.1897B，ΔROI +39.48pt；近期 w0+w1 DROP 5 回合全亏（−23.38%）/ KEEP 2 回合 1 胜 50% / +40.94%，recent Δ +45.94pt；top5Drop=0、bigWinnerDrop=0；permP 0.0033（未做全族 max-stat 校准）；阈值位于天然空档 14.58 ↔ 17.03。
- **风险披露**：总 n=26/recent 7 薄样本；会带掉 2 个 T1 赢家（羊羔子 +41%、草泥马 +67%，T1 DROP 5 回合 2 胜 ROI +10.83%），但 T2+ DROP 7 回合全亏 −20.34%；近期 DROP 5 票全为亏损票，KEEP 保留 GalaxyCoin（+89.5%）。
- **改动位置**：`src/market-analysis/factor-pre-buy-check.js`（新臂 + FP142→FP143）+ `src/market-analysis/point-type-router.js`（policy 追加 + PT284→PT285）+ 相关单测/门行/版本锁；主包/判据零改动。

### PTL-1355-2（rank 2）｜gate_arm：`mm_late_choppy_pullback_pit`（`launchPullbackN >= 18` 拒）

- **因子含义**：发行以来价格自高点回撤 ≥5% 的次数（全生命计数）。高值=反复冲高回落、抛压/杂讯多、做市台阶被多次打断（衰竭盘）；低值=回调少/单边干净的形态。
- **改法含义**：仅 `market_maker_late_pit.policy.factorCheckArmActivate` 末位追加显式激活臂（`launchPullbackN >= 18`，键缺失 fail-open）→ 拒；拦「反复回调的衰竭后段做市盘」，放过「干净台阶回调坑」。不改触发判据/主包 P31，零新 FA 键（`launchPullbackN` 已在 FA/FactorBuilder 投影）。
- **数据**：DROP 15 回合 26.67% 胜 / ROI −2.08% / −0.0624B vs KEEP 11 回合 81.82% 胜 / ROI +94.35% / +2.0756B，ΔROI +55.63pt；近期 DROP 5 回合全亏（−18.41%）/ KEEP 2 回合 1 胜 28.51%，recent Δ +33.51pt；top5Drop=0、bigWinnerDrop=0（全窗 5 个 bigWinner 全保留，含羊高×2/菜猫猫/CZ/BNCT）；permP 0.0033；阈值 18 邻近 19/22 可作稳健性观察。
- **风险披露**：薄样本；DROP 含 4 个赢家（羊羔子 +41%、中国羊能飞 +65%、BI +54%、大A +7%）；与 PTL-1355-1 高度同向但互补（本臂漏 MEMECOIN、捕 CZ；rebound 臂漏 CZ、捕 MEMECOIN），本轮不串联叠加。

### PTL-1355-3（rank 3）｜policy_change：`cardQuota` 0.5 半额降暴露

- **改法含义**：实验级 `config.pointTypes.cardQuota = { "market_maker_late_pit": 0.5 }`；引擎 `_buyAmountFor` 只把该类型买入金额缩放到半额（0.20→0.10 BNB/回合），不缩放卡账本张数、不改判据/门链/卖腿语义、不砍右尾。
- **数据（基线投影）**：全窗 PnL 22.7632→21.7566B、总 ROI 24.27→23.86%（−0.41pt）；recent(w0+w1) PnL 3.8256→3.8606B、ROI 12.26→12.66%（+0.40pt）；w0 ROI 4.15→4.86%（+0.71pt）；w3 19.75→17.96%（−1.79pt，w3 类型 ROI 81.8% 高）。类型自身胜率/ROI 不变，绝对盈亏减半。
- **风险披露**：近期亏损绝对额减半但不改变亏损概率；全窗/ w3 因高 ROI 类型被减额而 ROI 略降。零代码改动，适合作为「不停用但怕近期连续亏」的中间档。

### PTL-1355-4（rank 4）｜policy_change：`active:false` 暂不激活（停用评估）

- **改法含义**：实验级/注册表 `active:false`（不删代码/判据/policy/P31/历史实验行，可随时复启）；该类型不再产生信号。
- **数据（基线投影移除 26 回合 / +2.0132B / 成本 5.2B）**：全窗 469→443 回合、胜率 43.50→43.12%、PnL 22.7632→20.7500B、ROI 24.27→23.42%（−0.85pt）；recent 156→149 回合、胜率 39.74→40.94%、PnL 3.8256→3.8956B、ROI 12.26→13.07%（+0.81pt）；w0 ROI 4.15→5.61%（+1.46pt）；w1 20.80→20.84%（+0.04pt）；w2 29.40→27.72%（−1.68pt）；w3 19.75→16.07%（−3.68pt）。
- **风险披露**：最激进止血，但会放弃一个全窗 50% 胜 / ROI 38.72% 的高质量类型及其毕业右尾（5 个 bigWinner 占 82.1%）；仅在近期持续恶化/风险偏好极度保守时作为应急开关。排序置末位。

## 五、其他改进思路（完整见 improvementIdeas）

- **LA-late-1 固定快止损（rejected）**：−10% 救近期 4 亏但不伤 GalaxyCoin，全窗 PnL 2.0132→1.2060B / ROI 38.72→23.19%，砍 4 赢家（含羊高、菜猫猫两个毕业），否决。
- **LA-late-2 profitLockExit famous/smart 条件豁免（backlog）**：profit≤5% 仅救 ONE（all +0.0523B / recent +0.0557B，n=2）；profit≤30% 救 ONE/CZ/大A 但伤 K线人生 −0.099B（all +0.0521B / recent +0.1249B）；无条件豁免全窗 −0.0706B。交 loop-sell-analyst 留档，薄样本不直接落。
- **LA-late-3 放宽 strong_downtrend_hold（rejected）**：全量全窗 −0.3999B（菜猫猫 +241→−17.5 等），亏损条件放行仍 −0.32~−0.37B；不成立。
- **LA-late-6 判据进一步收紧（rejected）**：T421 已收口多条，本轮直接判据键无 directionEligible 方向，且改判据=两层同文改触发动力学。
- **LA-late-7 仅买 T1/限重触发（rejected）**：red line `repeated-trigger-not-rollback`；T3/T6 各 1 回合正收益。
- **LA-late-8 noBuyExit 观察（backlog）**：橘宝 5.3s 早卖后 post-exit +142.6%，单票（n=1）且属全局硬出口，交 loop-sell-analyst。
- **LA-late-9 新因子「坑底承接/主动买盘确认」（needs_evidence）**：先等 PTL-1355-1 A/B，再决定是否需要新 FA 键。
- **LA-late-10 两臂串联（backlog）**：不叠多变量；先分别单臂 A/B，若均过再议择优/串联。

## 六、结论与下一步

1. 全窗类型健康（26 回合 50% 胜 / ROI 38.72% / +2.0132B），但近期 7 回合仅 1 胜 / −5.00%，薄样本风险已披露。
2. 亏损主因=买点层的「坑底未确认承接 + 反复回调衰竭」子结构；卖侧门层拖延放大了亏损，但放宽卖门/固定快止损会伤害全窗右尾（尤其毕业赢家），因此**优先买侧单因子显式激活臂**。
3. 建议 Lead 合并 4 个候选（排序 1→4）送 skeptic pre_ab：PTL-1355-1（rebound 臂）→ PTL-1355-2（launchPullbackN 臂）→ PTL-1355-3（cardQuota 0.5）→ PTL-1355-4（active:false 应急档）；前两个可并行做独立五窗 A/B（不要同时叠加）。
4. 产物：`strategy-loop-runs/loop-20261220-1355Z/findings/pointtype-market_maker_late_pit.json`（完整 factorReview 320 键 + excludedFactors 42 + improvementIdeas 163 + candidates 4）与本文件。
