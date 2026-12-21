# post_ab 终审汇总（loop-20261221-0237Z）

- 审查者：loop-onchain-skeptic
- 时间：2026-12-21T04:52:46Z
- 范围：5 个提案（G1 combo：`P-20261221-0237-hhr-1` + `P-20261221-0237-early-1`；G2 combo：`P-20261221-0237-hhr-2` + `P-20261221-0237-early-4`；G3 单臂：`P-20261221-0237-giant-relax`）
- 共享对照：ctl @ `d81836af`（base-arms，PT288/FP147，4 条新臂未激活；与基线 PT288/FP146 行为逐位一致）：**349 回合 / 49.57% / ROI 28.80% / +20.103469B / cost 69.8**；w0 44/43.18%/6.66%，w1 61/44.26%/23.76%，w2 80/47.50%/19.45%，w3 95/58.95%/51.16%，w4 69/47.83%/27.43%；recent 105/43.81%/16.60%/+3.485128B。
- 完整性独立复核：ctl/g1/g2/g3 全部 20 实验日志 `ERROR=0 / 落库失败=0 / 因子门异常=0`、RC=0，版本横幅 ctl=PT288/FP147、G1/G2=PT289/FP147、G3=PT288/FP148；funnel 全窗 `unmatchedBuyTrades=0 / unmatchedRounds=0 / officialErrors=0 / mismatchTokens=0`；top5Miss/bigWinnerMiss/graduationMiss(代理)=0。G1 原 w0 `7f973bc4` / w3 `f4115212` 各 1 条瞬断`因子卖出过滤拦截行落库失败（已吞）`（用户已接受），替换行 g1b w0 `c81864f7` / w3 `03671355` 同窗同提交；独立查库逐票逐额比对（w0 82 笔/spent 7.8/recv 8.634577；w3 204 笔/spent 18.4/recv 28.091599）与 done STATS/REPLAY 全一致，原行保留。

## 裁决表

| 提案 | 分组/提交 | 版本 | 近期 recent（w0+w1，主判据） | overall | 目标类型归因（查库逐票复核） | 非目标 / spillover / 缩量 | 裁决 | 关键 flags |
|---|---|---|---|---|---|---|---|---|
| `P-20261221-0237-early-1` | G1 combo / `be268a45` | PT289/FP147 | combo +3.09pt（2/2）；w0 6.66→10.70%（达 KPI）、w1 23.76→25.73%；目标 early recent 23→19 回、胜率 26.09→31.58%、ROI 3.54→8.39%（+4.85pt）、净 +0.1561B | 332/50.30%/ROI 30.46%（+1.66pt）/+0.1214B，5/5 窗；w0/1/2/3/4 ΔROI +4.04/+1.97/+0.16/+1.51/+0.68 | mm_early_confirm 89→82 回、胜率 46.07→47.56%、ROI 31.33→34.63%（+3.30pt）、净 +0.1017B；被拦 7 票与静态 DROP 完全一致（5 亏 + PQB/奇思 2 小赢）；目标四窗 ROI 改善，w2 −1.76pt | 5 个非目标类型逐位一致（**零 spillover**）；combo w0 44→39(−11.4%)/recent 105→97(−7.6%)；目标 early recent −17.4%，非 collapse | **approve_land** | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff(PQS 0.439), near_big_winner, volume_drop, T427 旧池低CV曾正, 与均匀释放理念张力, w2 目标小单窗 −1.76pt, 置换 p=0.0625 |
| `P-20261221-0237-hhr-1` | G1 combo / `be268a45` | PT289/FP147 | combo 同上；目标 HHR recent 24→20 回、胜率 54.17→65.00%（+10.83pt）、ROI 8.21→14.30%（+6.09pt）、净 +0.1780B | 同上 | high_hold_retail 72→62 回、胜率 59.72→62.90%、ROI 30.29→35.33%（+5.04pt）、**目标 5/5 窗 ROI 改善**；被拦 10 票净 −0.0081B + 心心家族同类型重入改善 +0.0116B = 目标整体净 **+0.0197B**；w4 删 3 只正收益(大羊线/🧲/Barking )+0.1526B 但 w4 ROI 61.45→68.66% | 零 spillover；combo w0 44→39/recent 105→97；目标 HHR recent 24→20(−16.7%)、w0 14→12，非 collapse | **approve_land** | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff(18.8 距 CHAINWORKS 17.7 仅 5.85%), near_big_winner, volume_drop, **缩量提ROI**（目标整体净额仅+0.0197B）, w4 正收益删 +0.1526B, 心心重入, sybil 静态名单+钱包段滞后, 置换 p=0.027, 目标近期 ROI 14.30<15 |
| `P-20261221-0237-early-4` | G2 combo / `ed508aba` | PT289/FP147 | combo +2.68pt（2/2）；w0 6.66→8.97%（**仍<10% KPI**）、w1 23.76→26.34%；目标 early recent 23→19 回、胜率 26.09→31.58%、ROI 3.54→8.40%（+4.86pt）、净 +0.1564B | 333/50.15%/ROI 30.14%（+1.34pt）/**净 −0.0302B**，5/5 窗；w0/1/2/3/4 ΔROI +2.31/+2.58/+0.29/+1.20/+0.23 | mm_early_confirm 89→78 回、胜率 46.07→46.15%、ROI 31.33→35.51%（+4.18pt，**五窗 ROI 全改善**）、**整体净 −0.0378B**（删 11 票含 5 赢：¥ +0.1717B/牛回/奇思/BLOCK/Chainwheel，6 亏）；近期净 +0.1564B | **G2 两笔 spillover 逐票查明全部归因本臂**：NPC(w0 被拦→market_maker_regular_pit −0.0144B)、BLOCK(w2 被拦→high_momentum −0.0675B) = −0.0819B；**early-4 合计绝对净额 −0.1197B**；combo −0.0302B = hhr-2 +0.0895 −0.1197；combo w0 44→39/recent 105→96；目标 recent −17.4%，非 collapse | **approve_land（须 Boss 取舍，不可 auto-land）** | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff(距GEORGE 37.58 仅0.04), near_big_winner, collinearity, volume_drop, **requires_user_tradeoff_decision**, spillover −0.0819B 全归因, 目标整体净 −0.0378B, early4 合计 −0.1197B, combo w0 8.97<10 KPI, 远窗 w3/w4 净额牺牲, T393 粗口径曾正, 置换 p=0.0805 |
| `P-20261221-0237-hhr-2` | G2 combo / `ed508aba` | PT289/FP147 | combo 同上；目标 HHR recent 24→18 回、胜率 54.17→66.67%（+12.50pt）、ROI 8.21→13.02%（+4.81pt）、净 +0.0748B | 同上（combo 负净额由 early-4 造成，非本臂） | high_hold_retail 72→65 回、胜率 59.72→64.62%（+4.90pt）、ROI 30.29→34.24%（+3.95pt）、**净 +0.0895B**；受影响 w0/w1/w2 ROI 全正、w3/w4 零命中逐位一致；被拦 7 票与静态 DROP 一致 | **本臂零 spillover**（两笔 non-target 变化均属 early-4）；即使极端把全部 −0.0819B 计入本臂仍净 +0.0076B；combo w0 44→39/recent 105→96；目标 HHR recent −25%，非 collapse | **approve_land** | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff(0.1988 密集簇/距モエ 0.1982 仅 0.0006), near_big_winner, collinearity, volume_drop, w3/w4 零命中无样本外, combo 净额受 early-4 拖累, combo w0 8.97<10 KPI, 目标近期 ROI 13.02<15, 置换 p=0.037 |
| `P-20261221-0237-giant-relax` | G3 单臂 / `7af730f4` | PT288/FP148 | +2.24pt（2/2）；**w0 6.66→10.19%（达 KPI）**、w1 23.76→25.03%；recent 105→108 回、胜率 43.81→44.44%、ROI 16.60→18.84%、净 +0.5850B | 352/49.72%/ROI 29.39%（**ΔROI +0.59pt**、胜率 +0.15pt）/+0.5850B、放量 +0.86%；**w2/w3/w4 逐位一致 Δ0** | 仅释出 3 票（查库逐票确认）：活出个羊 w0 HMC +0.3306B、美祥善 w1 HMC +0.3251B、Pampuh w1 organic −0.0706B，净 +0.5851B；HMC 31→33 ROI 19.74→28.48%（+8.74pt）/净 +0.6556B；organic 120→121 ROI 18.62→18.17%（−0.45pt）/净 −0.0706B；**目标弱类型 early_confirm 直接释出 0**、其它类型逐位一致 | 无误删票；shared arm 全局但受益只在 HMC/organic；无 spillover 式机会成本 | **approve_land** | thin_sample, recent_thin_sample, multiple_testing, threshold_cliff(3.2 仅高于美祥善 3.1882 0.0118/0.37%), near_big_winner, shared arm 跨类型(non-target 受益), 目标弱类型释出 0, n=3 依赖 2 赢家, overall ΔROI 0.59<1（recent 分支适用、无单窗反证）, 历史 3→5 否决有旧五窗反证, 与 G1 联合未测 |

## 一、逐窗与近期数据（独立复核）

| 组 | 回合 | 胜率 | ROI | 净额 (BNB) | cost | w0 | w1 | w2 | w3 | w4 | recent ΔROI |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ctl | 349 | 49.57% | 28.80% | +20.103469 | 69.8 | 44/6.66% | 61/23.76% | 80/19.45% | 95/51.16% | 69/27.43% | 16.60% |
| G1 | 332 | 50.30% | 30.46% | +20.224851 | 66.4 | 39/10.70% | 58/25.73% | 78/19.61% | 92/52.67% | 65/28.11% | 19.69% (+3.09pt) |
| G2 | 333 | 50.15% | 30.14% | +20.073265 | 66.6 | 39/8.97% | 57/26.34% | 78/19.74% | 91/52.36% | 68/27.66% | 19.28% (+2.68pt) |
| G3 | 352 | 49.72% | 29.39% | +20.688507 | 70.4 | 45/10.19% | 63/25.03% | 80/19.45% | 95/51.16% | 69/27.43% | 18.84% (+2.24pt) |

- 逐窗 ΔROI：G1 **+4.04 / +1.97 / +0.16 / +1.51 / +0.68**（5/5）；G2 **+2.31 / +2.58 / +0.29 / +1.20 / +0.23**（5/5）；G3 **+3.53 / +1.27 / 0 / 0 / 0**（远窗逐位一致）。
- 近窗 KPI：w0 ROI 6.66% → **G1 10.70%（达标）/ G2 8.97%（改善但仍 <10%）/ G3 10.19%（达标）**；recent 三组均 2/2 改善、maxWindowRoiDropPt=0。
- autoDecision：本地对五提案复跑 `decide.cjs` 均返回 `land`（integrity 0 / recent ΔROI≥1 / 2/2 / recent maxDrop 0 / 胜率非负 / 远窗 no-collapse / top5 0 / graduation 0 / volume drop<50）；`config.default.json` 的 `minDeltaRoiPt=1` 仅在无近期窗口的旧口径分支，近期分支存在时 G3 的 overall +0.59pt 不构成硬门槛失败。

## 二、perPointType 归因与 spillover 量化（remote 182 查库逐票复核）

### G1（零 spillover，可干净按 pointType 归因）
- `mm_early_confirm`：89→82 回、46.07→47.56%、ROI 31.33→34.63%（+3.30pt）、净 **+0.101708B**；近期 23→19 回 / 26.09→31.58% / 3.54→8.39%（+4.85pt）/ 净 +0.156111B；逐窗 ROI w0 +7.48、w1 +1.30、w2 −1.76、w3 +1.55、w4 +1.95。被拦 7 票与静态 DROP 逐票一致；净额对账 +0.1017B。
- `high_hold_retail`：72→62 回、59.72→62.90%、ROI 30.29→35.33%（+5.04pt）、净 **+0.019727B**；近期 24→20 回 / 54.17→65.00% / 8.21→14.30%（+6.09pt）/ 净 +0.177976B；逐窗 ROI 5/5 改善（+4.87/+8.28/+0.74/+6.46/+7.21）。被拦 10 票净 −0.0081B + 心心家族同类型重入（−0.0503→−0.0387，+0.0116B）= +0.0197B 逐位吻合。
- 其余 5 类型全部逐位一致。整体净额 +0.121382 ≈ early +0.101708 + HHR +0.019674。

### G2（spillover −0.0819B 逐票定位，100% 归因 early-4）
- `high_hold_retail`：72→65 回、59.72→64.62%、ROI 30.29→34.24%（+3.95pt）、净 **+0.089539B**；近期 24→18 回 / 54.17→66.67% / 8.21→13.02%（+4.81pt）/ 净 +0.074775B；w0/w1/w2 ROI +2.71/+8.73/+1.25，w3/w4 逐位一致；被拦 7 票与静态 DROP 一致，**本臂零 spillover**。
- `mm_early_confirm`：89→78 回、46.07→46.15%、ROI 31.33→35.51%（+4.18pt，五窗 ROI 全改善）、**整体净 −0.037804B**（删 11 票含 5 赢：¥ w3 +0.1717B、牛回 +0.0245B、奇思 +0.0219B、BLOCK +0.0233B、Chainwheel +0.0231B，及 6 亏）；近期 23→19 回 / 26.09→31.58% / 3.54→8.40%（+4.86pt）/ 净 +0.156442B；w3/w4 净额被牺牲 −0.1911/−0.0231B。
- **非目标 spillover（逐票）**：
  - `market_maker_regular_pit` w0 18→19 回、ROI 52.83→49.67%（−3.16pt）、净 **−0.014394B**：token = **NPC**，其 w0 `mm_early_confirm` 买入被 early-4 拦截后，稍后以 `market_maker_regular_pit` 成交（ctl 原 early pnl −0.0108B → 再成交 pnl −0.0144B）。
  - `high_momentum_cool_turnover` w2 31→32 回、ROI 19.74→18.07%（−1.67pt）、净 **−0.067544B**：token = **BLOCK**，其 w2 `mm_early_confirm` 买入（ctl +0.0233B 小赢）被 early-4 拦截后，稍后以 `high_momentum_cool_turnover` 成交（pnl −0.0675B）。
  - 合计 type 级 −0.0819B，**全部由 early-4 拦截信号引发的同票跨类型重入**；hhr-2 无任何非目标重入。
- 逐提案绝对净额：hhr-2 +0.089539B；early-4 = 目标 −0.037804 + spillover −0.0819 = **−0.1197B**；combo −0.030204B ≈ +0.089539 − 0.119743，逐位对账吻合。
- 其它非目标 `mm_early_organic_momentum / market_maker_late_pit / market_maker_rhythm_pit` 逐位一致。

### G3（仅 3 票新增，无删除/无误伤）
- `high_momentum_cool_turnover`：31→33 回、胜率 51.61→54.55%、ROI 19.74→28.48%（+8.74pt）、净 **+0.655616B**；新增 活出个羊 w0 +0.3306B、美祥善 w1 +0.3251B（静态 hyp 均为次新门槛 3.174/3.1882 的强趋势票）。
- `mm_early_organic_momentum`：120→121 回、胜率 44.17→43.80%、ROI 18.62→18.17%（−0.45pt）、净 **−0.070578B**；新增 Pampuh w1 −0.0706B（线值 3.093）。
- `mm_early_confirm`、`market_maker_regular_pit`、`high_hold_retail`、`late`、`rhythm` 逐位一致；净 +0.655616 − 0.070578 = **+0.585038B = overall Δ**。**目标弱类型 early_confirm 直接释出 0**；shared arm 实际受益仅在 HMC(2)+organic(1)。

## 三、近窗交易次数 / 交易量判断（用户 2026-12-21 补充原则）

| 组 | w0 | w1 | recent | overall | 目标类型 recent |
|---|---|---|---|---|---|
| ctl | 44 | 61 | 105 | 349 | early 23 / HHR 24 |
| G1 | 39（−11.4%） | 58（−4.9%） | 97（−7.6%） | 332（−4.87%） | early 19（−17.4%）/ HHR 20（−16.7%） |
| G2 | 39（−11.4%） | 57（−6.6%） | 96（−8.6%） | 333（−4.58%） | early 19（−17.4%）/ HHR 18（−25.0%） |
| G3 | 45（+2.3%） | 63（+3.3%） | 108（+2.9%） | 352（+0.86%） | — |

- **结论：G1/G2 属 volume_drop / recent trade contraction，不是 `recent_trade_count_collapse`**。收缩全部来自定向门拦截的坏票（G1 17 笔减量 = early 7 + HHR 10 消失/重入；G2 16 笔 = early 11 消失 + HHR 7 消失 − 2 early-spillover 重入），拦截比例 single-arm 7.9%~12.4%，未使用过窄门/极端阈值；绝对笔数 w0 39 笔 / recent 96~97 笔仍健康且近期净额均上升（G1 +0.334B、G2 +0.217B）、w0 净额均上升（G1 0.586→0.835B、G2 0.586→0.700B），未出现「靠压近窗交易数换 ROI」的盈利塌缩；仅作为风险披露，不阻断落定。
- G3 放量 +3 笔、recent +2.9%，无收缩问题；目标类型释放量 = 3 条（w0 1 / w1 2），均为近窗。

## 四、关键发现与落定建议

1. **G1 combo（`P-20261221-0237-early-1` + `P-20261221-0237-hhr-1`，commit `be268a45`，PT289/FP147）**：五窗全门槛通过、整体净额 +0.1214B、w0 ROI 6.66→10.70% 达 KPI、w1 +1.97pt、recent +3.09pt 2/2、5/5 窗改善、top5/big/毕业 0、完整性全 0；目标两类型归因干净且零 spillover；回放级验证 g1b 替换行与原行逐票逐额一致。**建议落定（approve_land）**。保留披露：目标整体净额幅度小（early +0.1017B / HHR 仅 +0.0197B，HHR ROI 提升部分来自缩量去掉 w4 正收益 +0.1526B）；G1 w0 交易次数 −11.4%（不属 collapse）；early 目标 w2 −1.76pt 小单窗；薄样本与阈值悬崖。
2. **G2 combo（`P-20261221-0237-hhr-2` + `P-20261221-0237-early-4`，commit `ed508aba`，PT289/FP147）**：
   - **`hhr-2` 单独归因干净正向**：目标 +0.0895B、ROI +3.95pt、recent +4.81pt/净 +0.0748B、touch 3 窗 ROI 全正、零 spillover；即使极端承担全部 spillover 仍净 +0.0076B；**approve_land**（保留阈值 0.1988 密集簇距モエ 0.0006、w3/w4 无样本外、目标 recent 24→18 收缩披露）。
   - **`early-4`**：近窗正向（recent 目标 ROI +4.86pt / 胜率 +5.49pt / 净 +0.1564B；五窗目标 ROI 全改善）、机制/实现/完整性均正确、过 autoDecision；但**目标整体净额 −0.0378B（删 5 赢含 ¥ +0.1717B）且承担全部 spillover −0.0819B → 合计 −0.1197B**，拖累 G2 combo 整体净额 −0.0302B、w0 ROI 8.97% 仍 <10% KPI；属「近窗核心换远窗净额」+ 新增 spillover 成本超出预注册静态估计的显式取舍。**判 approve_land + `requires_user_tradeoff_decision`（不可自动落定，须 Boss 取舍）**；若只能落一个 combo，G1 严格更优；若取 G2 的 hhr-2 须先拆出 early-4 激活后单臂复验（当前同分支同提交）。
3. **G3 single（`P-20261221-0237-giant-relax`，commit `7af730f4`，PT288/FP148）**：仅常量 3→3.2 + FP148（测试同步/新增 6 项，无夹带）；近窗 w0 6.66→10.19% 达 KPI、w1 +1.27pt、recent +2.24pt 2/2、净 +0.5850B、放量 +0.86%；远窗 w2/w3/w4 逐位一致零退化；top5/big/毕业 0、完整性全 0；查库逐票确认仅 3 票释出（HMC 2 赢 +0.6556B / organic 1 亏 −0.0706B），目标弱类型 early_confirm 释出 0。overall ΔROI +0.59pt < `minDeltaRoiPt=1`，但按 `decide.cjs` 近期分支（存在 w0/w1 时）与用户近窗核心优先原则，recent ≥1、2/2、无单窗反证、远窗无退化，且放宽题接受近窗交易量更大，**approve_land**。保留披露：n=3 依赖 2 大赢家、阈值 3.2 仅高于释出最大美祥善 3.1882 0.37%、全局 blocked 分布 3.004~3.873 密集、受益仅非目标类型 HMC/organic、历史 3→5 旧窗被否（本轮窄化+新五窗证据）、与 G1 合并为 PT289/FP148 的联合增量未单独 A/B（若同时落定须补一次联合对拍）。
4. **落定汇总**：
   - 建议落定：G1 combo（`P-early-1` + `P-hhr-1`，`be268a45`，PT289/FP147）；`P-giant-relax`（`7af730f4`，FP148/PT288，可与 G1 合并为 PT289/FP148 后复验联合）。
   - 交 Boss 取舍（不可 auto-land）：G2 的 `P-early-4`（`requires_user_tradeoff_decision`）；`P-hhr-2` 本身可 approve_land，但所在 G2 分支含 early-4，整体净额 −0.0302B、w0 8.97%<10%，若整体落定需 Boss 取舍。
5. **阻塞**：无。只读审查，未改代码/注册表/包/台账/DB；仅写 `skeptic/` 目录。

## 五、输出文件

- `skeptic/P-20261221-0237-early-1-post.json`
- `skeptic/P-20261221-0237-hhr-1-post.json`
- `skeptic/P-20261221-0237-early-4-post.json`
- `skeptic/P-20261221-0237-hhr-2-post.json`
- `skeptic/P-20261221-0237-giant-relax-post.json`
- `skeptic/post-ab-summary.json`
- `skeptic/post-ab-summary.md`
