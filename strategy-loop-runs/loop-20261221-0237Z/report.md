# strategy-loop 本轮报告 · loop-20261221-0237Z

## 0. 摘要

- **模式**：interactive；范围=**Track A 已有 pointType 优化**（A1 收紧 + A2 误伤/放宽/拆门；连续多轮第 2 轮）。
- **时间**：2026-12-21（UTC）；anchor=`2026-12-21T02:00:00Z`。
- **基线版本**：commit `891b7a51`，PT288 / FP146 / SPT6 / 主包 trading-standard-v1 v175（含 T435 默认激活 + T436 G1 三臂）。
- **基线**：349 回合 / 胜率 49.57% / ROI 28.80% / 净 +20.1035B / 成本 69.8B；**w0 ROI 6.66%**（KPI 目标 ≥10% 达标、≥20% 理想）。
- **弱类型**：`mm_early_confirm`（recent ROI 3.54% / 胜率 26.09%）、`high_hold_retail`（recent ROI 8.21%）。
- **A/B 结论**（共享对照 base-arms `d81836af` 与基线逐位一致；20 条实验：ctl 5 + G1 替换批次 2 + G2 5 + G3 5 + 原 G1 5 参照）：
  - **G1 combo（early-1 + hhr-1 @be268a45）**：332 回合 / 50.30% / ROI **30.46%**（ΔROI **+1.66pt**，5/5 窗改善，recent +3.09pt 2/2，top5/big 0）；**w0 ROI 6.66% → 10.70%（+4.04pt，达 10% KPI）**，w1 23.76% → 25.73%。
  - **G2 combo（hhr-2 + early-4 @ed508aba）**：333 回合 / 50.15% / ROI 30.14%（ΔROI +1.34pt，5/5 窗，recent +2.68pt 2/2）；w0 6.66→8.97%（仍 <10%）；early-4 目标净 −0.0378B + spillover −0.0819B，未落定。
  - **G3 single（giant-relax @7af730f4）**：352 回合 / 49.72% / ROI **29.39%**（ΔROI +0.59pt，Δ净 +0.5850B，放量 +0.86%）；**w0 6.66% → 10.19%（+3.53pt，达 10% KPI）**，w1 25.03%；w2~w4 逐位一致。
- **Boss 裁定**：通过 AskUserQuestion 选择「**落定 G1+G3 并切实盘（推荐）**」。
- **落定**：G1 + G3 合并 main `393c9bff`（PT289 / FP148），实盘切换 `4017ffae`（优雅停止，持仓 0）→ `76853db3-6310-4a4c-bc8f-f33297fa1519`（running，PID 628671）。
- **方法论补充**：plugin v0.2.22（`41682bb8`）明确误伤/放宽分析同样侧重近窗与近窗交易次数/交易量，接受「近窗交易量更大、远窗略折损」，禁止压近窗交易数换 ROI。

## 1. 五窗基线

| window | n | 胜率% | ROI% | 净额B |
|---|---:|---:|---:|---:|
| w0 | 44 | 43.18 | 6.66 | +0.5862 |
| w1 | 61 | 44.26 | 23.76 | +2.8990 |
| w2 | 80 | 47.50 | 19.45 | +3.1128 |
| w3 | 95 | 58.95 | 51.16 | +9.7209 |
| w4 | 69 | 47.83 | 27.43 | +3.7847 |
| **合计** | **349** | **49.57** | **28.80** | **+20.1035** |

分 pointType：

| pointType | n | 胜率% | ROI% | 净额B | recent n | recent 胜率% | recent ROI% |
|---|---:|---:|---:|---:|---:|---:|---:|
| mm_early_confirm | 89 | 46.07 | 31.33 | +5.5772 | 23 | 26.09 | 3.54 |
| mm_early_organic_momentum | 120 | 44.17 | 18.62 | +4.4683 | 44 | 47.73 | 27.03 |
| high_hold_retail | 72 | 59.72 | 30.29 | +4.3612 | 24 | 54.17 | 8.21 |
| market_maker_late_pit | 12 | 75.00 | 87.60 | +2.1024 | 2 | 50.00 | 40.94 |
| market_maker_regular_pit | 18 | 44.44 | 52.83 | +1.9020 | 6 | 33.33 | 22.14 |
| high_momentum_cool_turnover | 31 | 51.61 | 19.74 | +1.2240 | 4 | 75.00 | 24.84 |
| market_maker_rhythm_pit | 7 | 42.86 | 33.46 | +0.4684 | 2 | 0.00 | -19.52 |

完整性：五窗 RC=0、ERROR/WRITE_FAIL/GATE_EXC 全 0、`收益统计已写入`、PT288/v175 横幅匹配；funnel unmatchedBuyTrades/unmatchedRounds/officialErrors/mismatchTokens 全 0。审计：`audit/audit-0237-w0..w4.jsonl.gz` 共 5718 BUY 信号 / 5369 被拦 / 349 成交 / 62 门臂。

## 2. 健康检查与 Track A 分析

弱类型（`recentWeak`）：`mm_early_confirm`、`high_hold_retail`。每类型同时派发 A1（收紧）+ A2（误伤/放宽/拆门）：

| 类型 | A1 候选 | A2 候选 | 全因子/全门覆盖 |
|---|---:|---:|---|
| mm_early_confirm | 5（A1-early-1..5） | 3（A2-0237-1..3） | A1 348 键（292 扫描 + 56 排除）；A2 30/30 门臂 + 60 因子项 |
| high_hold_retail | 5（hhr-1..5） | 2（A2-HHR-0237-1..2） | A1 316 键（44 排除）；A2 15 门臂+BP 隐式门 + 42 因子键 |

产物：`findings/pointtype-*.json/.md`、`findings/pointtype-injury-*.json/.md`、`findings/gate-injury*.json/.md`。全 15 条候选与未入选理由见 `improvement-points.md`。

## 3. 提案与 A/B

### 3.1 分组与实现（`ab/plan.json`，5 提案 → 3 处理组 + 共享对照 = 20 条）

- 共享对照 ctl：base-arms commit `d81836af`（FP147/PT288；4 条新臂未激活，行为与基线逐位一致）。
- **G1 combo `be268a45`（PT289/FP147）**：`P-20261221-0237-hhr-1`（`high_hold_sybil_cluster_overhang`: `sybilClusterHolderCircPct >= 18.8`）+ `P-20261221-0237-early-1`（`mm_early_block_liq_uniform`: `blockLiquidityCv <= 0.423`）。
- **G2 combo `ed508aba`（PT289/FP147）**：`P-20261221-0237-hhr-2`（`high_hold_block_liquidity_heavy`: `blockLiquidityMedBnb >= 0.1988`）+ `P-20261221-0237-early-4`（`mm_early_first_block_share_high`: `firstBlockBuyAmountSharePct >= 37.62`）。
- **G3 single `7af730f4`（FP148/PT288）**：`P-20261221-0237-giant-relax`（共享臂 `mm_giant_buy_block` `MM_GIANT_BUY_BLOCK_MIN_BNB` 3→3.2）。

### 3.2 五窗结果总表

| 臂 | 回合 | 胜率% | ROI% | 净额B | ΔROI pt | 5窗改善 | recent ΔROI pt | recent改善 | top5/big |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| ctl | 349 | 49.57 | 28.80 | +20.1035 | — | — | — | — | — |
| G1 | 332 | 50.30 | 30.46 | +20.2249 | +1.66 | 5/5 | +3.09 | 2/2 | 0/0 |
| G2 | 333 | 50.15 | 30.14 | +20.0733 | +1.34 | 5/5 | +2.68 | 2/2 | 0/0 |
| G3 | 352 | 49.72 | 29.39 | +20.6885 | +0.59 | 2/5 | +2.24 | 2/2 | 0/0 |

逐窗 ROI%：

| 臂 | w0 | w1 | w2 | w3 | w4 |
|---|---:|---:|---:|---:|---:|
| ctl | 6.66 (44) | 23.76 (61) | 19.45 (80) | 51.16 (95) | 27.43 (69) |
| G1 | **10.70 (39)** | 25.73 (58) | 19.61 (78) | 52.67 (92) | 28.11 (65) |
| G2 | 8.97 (39) | 26.34 (57) | 19.74 (78) | 52.36 (91) | 27.66 (68) |
| G3 | **10.19 (45)** | 25.03 (63) | 19.45 (80) | 51.16 (95) | 27.43 (69) |

### 3.3 分类型归因

- **G1**：`mm_early_confirm` 89→82 回合 / ROI 31.33→34.63%（+3.30pt，recent 3.54→8.39%）/ 净 +0.1017B；`high_hold_retail` 72→62 / ROI 30.29→35.33%（+5.04pt，recent 8.21→14.30%）/ 净 +0.0197B；非目标类型全部逐位一致（零 spillover）。`mm_early_confirm` 近期交易数 23→19（−17.4%），HHR 近期 24→20（−16.7%），但均为定向拦掉亏损票、净额/ROI 上升，post_ab 判不属 `recent_trade_count_collapse`。
- **G2**：`mm_early_confirm` 89→78 / ROI 31.33→35.51%（+4.18pt，recent 3.54→8.40%）/ 净 **−0.0378B**；`high_hold_retail` 72→65 / ROI 30.29→34.24%（+3.95pt，recent 8.21→13.02%）/ 净 **+0.0895B**。非目标 spillover：`market_maker_regular_pit` +1 笔 −0.0144B、`high_momentum_cool_turnover` +1 笔 −0.0675B（逐票定位为 early-4 拦截后同票跨类型再成交，合计 −0.0819B，全部归因 early-4）；G2 整体净额 −0.0302B。
- **G3**：仅影响 `high_momentum_cool_turnover`（+2 笔，ROI 19.74→28.48%，+0.6556B，活出个羊/美祥善）与 `mm_early_organic_momentum`（+1 笔，−0.0706B，Pampuh）；`mm_early_confirm` 直接释出 0；其余类型逐位一致。

### 3.4 完整性与瞬断

- ctl/g1b/g2/g3 全部 done：`RC=0 / ERROR=0 WRITE_FAIL=0 GATE_EXC=0`；`收益统计已写入`；版本横幅匹配（G1/G2 PT289/FP147，G3 PT288/FP148，ctl PT288/FP147）；funnel 全 0。
- **G1 瞬断替换**：原 G1 w0 `7f973bc4`、w3 `f4115212` 各有一条 `落库失败`（`因子卖出过滤拦截行落库失败（已吞）` + `fetch failed`），用户裁定该瞬断不影响结果可接受；为同时过零闸门，用同窗同提交替换行 `g1b-w0 c81864f7`、`g1b-w3 03671355`（统计与原行逐位一致：w0 39 票/+0.8346B/+10.70%，w3 92 票/+9.6916B/+52.67%），原行保留不删。

## 4. 决策与落定

- 自动决策 `decide.cjs`：五提案均 `land`；post_ab skeptic 独立终审五提案均 **approve_land**（early-4 标 `requires_user_tradeoff_decision`，不可自动落定）。
- Boss 经 AskUserQuestion 选「**落定 G1+G3 并切实盘（推荐）**」。
- **落定代码**：main `393c9bff`（合并 G1 `be268a45` + G3 `7af730f4` + base-arms `d81836af`）：PT289 / FP148 / SPT6 / 主包 v175 零改动；`mm_early_confirm.policy` 末位 + `mm_early_block_liq_uniform`；`high_hold_retail.policy` 末位 + `high_hold_sybil_cluster_overhang`；共享 `mm_giant_buy_block` 3→3.2。相关单测通过（`_test_loop0237_base_arms` 10/0、`_test_loop0237_giant_relax` 6/0、`_test_mm_giant_buy_block_arm` 17/0、`_test_point_type_router`、`_test_gate_layer` 121/0、`_test_factor_gate_categories` 130/0 等；`_test_high_hold_gate_arms` 的 4 项与 main 基线一致既有失败）。
- **实盘切换**：旧 `4017ffae-edcc-47e3-9135-03d36b4865ed` 核对 SyncHoldings 持仓 0（最后 04:30 sell success）→ 优雅 SIGTERM（PID 464165，DB stopped，留行不删）；182 主树 `git pull --ff-only` 至 `393c9bff`（版本 PT289/FP148/giant 3.2）；新 `76853db3-6310-4a4c-bc8f-f33297fa1519`（`实盘-both-主包v175-PT289-FP148-T437-G1G3-8类-0.001x4-新建`；同钱包 `0xc3c9a4f7...2cf20` / 同 executor `98ed90fd-2f61-45ab-a4dd-a3793d3d694f`；8 类激活；0.001×4；GMGN 买前 off；GMGN/TPA/观测关闭）启动：PID 628671 running，日志 PT289/FP148/SPT6/v175、8 类激活、live 持仓恢复 0、ERROR=0、trades=0。
- **提案状态**：early-1 / hhr-1 / giant-relax → **landed**（landedCommit `393c9bff`，liveExperimentId `76853db3...`）；hhr-2 / early-4 留 **ab_done**（下轮 hhr-2 独立复验；early-4 交 Boss 取舍）。

## 5. 方法论与插件更新

- plugin v0.2.22 / main `41682bb8`：误伤/放宽分析同样侧重近窗与近窗交易次数/交易量；候选报告近窗释放信号数/预计成交增量；接受「近窗交易量更大、远窗略折损」（近窗 ROI/胜率不恶化 + 远窗过“不要太差”护栏）；禁止压近窗交易数换 ROI（`recent_trade_count_collapse`）。同步更新方法论、A2/skeptic playbook 与 agent、flow、SKILL、config、插件单测（7 套全绿）。

## 6. 未落定/backlog 与下一步

- hhr-2：本臂干净（HHR ROI +3.95pt、recent +4.81pt、净 +0.0895B、零 spillover），但所在 G2 combo 被 early-4 拖累；下一步拆出单独臂复验后落定或并入下一轮。
- early-4：近窗正向（early recent ROI 3.54→8.40%、w0 6.66→8.97%），但净额取舍 −0.1197B（含 spillover）/ w0<10%；留 Boss 裁定。
- 其它 10 条候选（A1-early-2/3/5、A2-0237-1/3、hhr-3/4/5、A2-HHR-0237-1/2）与上一轮 backlog 保留在 `improvement-points.json/.md` 与 `docs/strategy-loop-backlog.md`。
- **下一轮**：w0 ROI 基线已提升到 G1 10.70% / G3 10.19%（单独落定口径；若 G1+G3 合并后联合效果需以新基线复核）；KPI 达标但未到理想 20%，继续围绕近窗 w0/w1 迭代；优先 hhr-2 独立复验、G1+G3 合并后新五窗基线，再决定是否开始下一轮 pointType 优化。

## 7. 产物索引

- `plan.json` / `baseline-run.json` / `analysis.json` / `state.json`
- `audit/audit-0237-w0..w4.jsonl.gz`（已回填 blockedGates/armHits/w/sigGate）
- `findings/pointtype-*.json/.md`、`findings/pointtype-injury-*.json/.md`、`findings/gate-injury*.json/.md`
- `proposals/P-20261221-0237-*.json`（5 条，含 pre/post skeptic 裁决与 AB）
- `ab/{ctl,g1,g2,g3}-summary.json`、`g{1,2,3}-ab.json`、`ab/P-20261221-0237-*.json`、`exp-mapping.json`
- `skeptic/P-20261221-0237-*-post.json`、`skeptic/post-ab-summary.json/.md`
- `improvement-points.json/.md`、`next-strategy.md`、`lead/brief.md`、`lead/status.json`、`team/`
