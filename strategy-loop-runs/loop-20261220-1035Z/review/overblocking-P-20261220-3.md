# 松绑候选静态证据：mm_early_organic_momentum 移除 mm_early_low_exact_sell（P-20261220-3）

- 触发：用户 2026-12-20「如果确认有一些环节拦截过度，可以基于数据进行松绑，优化 w0 是根本目标，而其中关键是买入金狗」。
- 基线：T430 五窗（PT281/FP141/v175；w0=8869112d/w1=8c2119e7/w2=a53a4a19/w3=54746e4d/w4=e223c95f）；信号数据由 182 只读导出（`t430-signals/t430-sig-w*.jsonl.gz`，rows 839/1061/1569/1148/1087）；前向收益 ret300 来自 wss_price_ticks 窗口缓存（同 T424b 口径，hyp300=0.2×ret300/100）。

## 发现

`mm_early_low_exact_sell`（T337，`exactRoundTripSellSharePct < 20` 拒）原本只为 `mm_early_confirm` 校准（T337 注释明确「现行激活方=mm_early_confirm 一个类型」；T336 在 early 111 回合命中 23 回合胜率30%/ROI −6.4%，留集50%/+15.6%）。T429 新增的 `mm_early_organic_momentum`（多渠道强动能早买）在复制保护臂清单时误继承了本臂。

**T430 五窗该臂 sole 拦截（`factorCheck.gates` 仅本臂 blocked）按 pointType：**

| pointType | 信号数 | 唯一 token | 静态 hyp300/信号 | ex-top1 | ex-top2 | 胜率 | 中位 ret300 |
|---|---:|---:|---:|---:|---:|---:|---:|
| **mm_early_organic_momentum** | **34** | **25** | **+0.20** | **+0.18** | **+0.16** | **65%** | **+68.6%** |
| mm_early_confirm（同臂原本目标） | 34 | — | −0.03 | −0.06 | −0.07 | 12% | −39.6% |
| high_momentum_cool_turnover | 12 | 11 | +0.08 | +0.02 | −0.03 | 33% | −23.8% |

**organic 逐窗：**

| 窗口 | sole 信号 | 唯一 token | 金狗（新可召回） | hyp300 | ex-top1 | ex-top2 | 胜率 |
|---|---:|---:|---|---:|---:|---:|---:|
| **w0** | 12 | 9 | 5 只（SPACE SHEEP / APARTMENT / Djungelskog 新；大孜然 / E/Skill 已买额外信号） | **+0.20** | +0.13 | +0.06 | 50% (6/12) |
| **w1** | 8 | 6 | 4 只（招财猫 / 吉祥羊 / 量子 新；psyopcat 已买额外信号） | **+0.18** | +0.14 | +0.10 | 88% (7/8) |
| w2 | 8 | 5 | 0 | **+0.32** | +0.28 | +0.23 | 75% (6/8) |
| w3 | 2 | 2 | 0 | −0.11 | −0.12 | — | 0% (0/2) |
| w4 | 4 | 3 | 0 | **+0.16** | +0.10 | +0.03 | 75% (3/4) |
| 五窗合计 | 34 | 25 | — | +0.20 | +0.18 | +0.16 | 65% (22/34) |

- **token 级（5窗）**：25 只唯一 token 平均 ret300 **+82.5%**，15/25 胜，ex-top1 **+67.9%**，ex-top2 **+52.6%** —— 不是单票驱动。
- **金狗召回**：w0 9 只中 5 只金狗（其中 3 只新可召回：SPACE SHEEP / APARTMENT / Djungelskog），w1 6 只中 4 只金狗（其中 3 只新可召回：招财猫 / 吉祥羊 / 量子），合计 **6 只新金狗**；另 3 只（大孜然 / E/Skill / psyopcat）已在 A 桶被其他信号买到，释放其被拦早期信号可能增加成交（受 T110 冷却/重复买限制）。
- **为何不是普遍松绑**：同臂在 `mm_early_confirm` 上仍为强保护（34 sole 信号 hyp −0.03 / 胜率12% / 中位 −39.6%）；在 `high_momentum_cool_turnover` 上不稳健（12 sole，ex-top2 −0.03），故**只从 organic policy 移除，early/cool 不动**。零新 FA 键、零主包改动、单变量 policy_change。
- **下游门**：organic policy=`factorCheckArms:skip / actFront:pass / cheatCheck:skip / buyPoint:stuffingOnly`；被本臂拦截信号 metadata 的 af/cheat/bp 均 not_reached，移除本臂后仅剩 BP 塞单门与执行层；真实效果以五窗引擎 A/B 为准。

## 预注册标准

1. **w0（根本目标）**：w0 ROI 提升；预期新增金狗及 SPACE SHEEP/APARTMENT/Djungelskog 等。
2. **近期**：recent w0+w1 ΔROI > 0 且无单窗回落 >1.5pt。
3. **总体**：overall ROI 不下降；top5/top10/大赢家/毕业误伤 0；DROPPED 0。
4. **完整性**：五窗 done RC=0、ERROR/WRITE_FAIL/GATE_EXC 全 0、买信号未匹配 0、FIFO 对账一致；版本 PT282/FP141/v175、激活 8 类一致。
5. **机制**：新增成交/收益应集中在 `mm_early_organic_momentum` 及其被放行信号（预期释放 9+6 只 w0/w1 唯一 token 中的一部分）；若新增交易不是这些 token/类型，需解释。
