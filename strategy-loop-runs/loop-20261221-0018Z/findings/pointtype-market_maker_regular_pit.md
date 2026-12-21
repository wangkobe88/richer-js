# loop-pointtype-analyst — market_maker_regular_pit Track A1 收紧分析（loop-20261221-0018Z）

- 生成时间：2026-12-21T00:43:49.397Z
- agent：loop-pointtype-analyst（Track A1 / subflow=tighten / direction=tighten）
- 目标类型：`market_maker_regular_pit`
- 输入：analysis.json（PT286/FP144 新五窗基线）、audit-0018-w0..w4、gate-injury-market_maker_regular_pit.json、point-type-router.js、factor-pre-buy-check.js、backlog/台账
- 口径：只读分析，未改代码/注册表/策略包/库/git；重 DB 查询零发生（本地只用 analysis.json + audit gz + 源码）；静态仅线索，落地前须 skeptic pre_ab + 全局五窗 A/B。

## 1. 基线健康度与损失解剖

- **全窗**：30 回合 / 12 胜 / 胜率 40.00% / ROI 27.16% / 净 +1.6296B / 成本 6.0B / 中位 ROI -7.37% / 均赢 +98.94% vs 均亏 -20.69%。
- **近期（w0+w1）**：12 回合 / 5 胜 / 41.67% / ROI 8.45% / 净 +0.2028B / 中位 -9.55%；**剔除 BOME（+189.57%）后近期 11 回合净 -0.1763B / ROI -8.01%**。
- **右尾极度集中**：5 个 ≥100% 大赢家（FLAPPY 259.59%、我羊你啊 223.59%、中式英语 204.40%、BOME 189.57%、币安火种 176.78%）合计 +2.1078B（ROI 210.78%，占净额 129.3%）；非 big 25 回合净 -0.4782B / ROI -9.56%；top5 净额 +2.1078B 占 129.3%。
- **亏损结构**：18 回合亏损、平均 -20.69%；≤-30% 大亏 5 回合（QW -33.99% / 羊高 -31.08% / 汤圆 -34.51% / MarsCapy -30.9% / NISEMONO -41.62%）。近期 7 个亏损集中在 w0/w1（山山与 Punch -25.83% / 好羊的 -28.55% / 鸡耄 -12.8% / MarsCapy -30.9% / 布拉布拉仙人 -6.29% / 🧲 -20.16% / NISEMONO -41.62%）。
- **触发序**：sigGate.triggerNo 分布 {"1":30} —— 全为 T1、无 T2+ 重触发；因样本无 T2+，所有候选只能做 T1 内 DROP/KEEP，T2+ 留空（scan t2Drop=null 一致）。
- **卖侧**：audit 成交回合无卖腿归属（xr=null）；本轮不做卖侧归因/改动（T313 续二十三已否证快止损等，A1 走买点门控）。

### 逐窗基线

| 窗 | n | 胜 | 胜率 | ROI | 净额(B) | 成本(B) | 中位ROI | 均赢 | 均亏 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 5 | 2 | 40% | -5.61% | -0.056053 | 1 | -6.29% | 20.02% | -22.69% |
| w1 | 7 | 3 | 42.86% | 18.49% | 0.258882 | 1.4 | -12.8% | 75.84% | -24.52% |
| w2 | 4 | 2 | 50% | 35.51% | 0.284106 | 0.8 | -0.1% | 94.47% | -23.44% |
| w3 | 10 | 2 | 20% | 11.6% | 0.231925 | 2 | -12% | 130.54% | -18.14% |
| w4 | 4 | 3 | 75% | 113.85% | 0.910771 | 0.8 | 123.03% | 156.55% | -14.25% |
| **合计** | **30** | **12** | **40%** | **27.16%** | **1.629631** | **6** | **-7.37%** | **98.94%** | **-20.69%** |

## 2. 全因子扫描覆盖与现有臂核对

- factorScan: totalFactorKeys=346；scanned=274；excluded=72（constant_value 54 / excluded_key 4 / observation_only 14）；eligible=187；masksTested=9032；thresholdMode=full；candidatesTotalBeforeLimit=165（truncated=true，top25 外思路已从 factorSummaries 全量审计）。
- **factorReview**：274 个 scanned key 逐键有 bestLow/bestHigh + verdict/reason（candidate 5 / backlog 28 / rejected 131 / no_signal 110），见 JSON `factorReview[]`。
- **improvementIdeas**：288 条（no_signal 110 / rejected 140 / candidate 5 / backlog 33），含每条 factorMeaning/changeExplanation；非 top25 思路全部留痕。
- **现有 regular 激活臂 24 条**（policy factorCheckArms='skip' + factorCheckArmActivate）：`mm_heavy_sell_pressure`、`mm_notorious_holder`、`mm_giant_buy_block`、`mm_double_giant_block`、`mm_big_buyer_dumping`、`mm_fast_block_pull`、`mm_pulse_leg`、`mm_burst_then_dry`、`mm_holder_stall`、`mm_multi_wallet_bundle`、`mm_exact_roundtrip`、`mm_big_block_buy`、`mm_first_block_pump_fade`、`mm_thin_main_blocks`、`mm_tail_quiet`、`mm_low_block_liquidity`、`mm_micro_bundle_streak`、`mm_uniform_buy_amount`、`mm_dev_partial_sell`、`mm_holder_recent4_weak`、`mm_machine_net_buy_heavy`、`mm_reg_blk_net_buy_weak`、`mm_reg_act15s_overheated`、`mm_reg_post_gap_buy_thin`；另 12-20 落定三臂 mm_reg_blk_net_buy_weak / mm_reg_act15s_overheated / mm_reg_post_gap_buy_thin 已在 policy。5 个正式候选键与 24 臂键域**零交集**，未重复同键。

## 3. 台账 / backlog / 上一轮经验核对（避免重提已否证方向）

| 项 | 本轮情况 | 处理 |
|---|---|---|
| 台账 T317 续四（max5sRisePct>=80 / maxBlockBuyBnb>=2 宽口径按涨幅拦截净伤害） | 本轮 max5sRisePct>=61.59 与 maxBlockBuyBnb>=1.1722 再度命中高值侧 | rejected — 不重提已否证方向；且两阈值均紧贴大赢家（FLAPPY 61.16 / 与现有臂同键） |
| 台账 T395 + 上轮 1130Z 记录：maxBlockRisePct / recentMaxBlockRisePct 按单块涨幅拦截净伤害 | 本轮 >=25.46 Δ+9.02pt / 4/4 窗 | rejected — T317/T395 否证 + 阈值距 BOME 25.42 仅 0.04pt cliff |
| 上轮 loop-20261220-1130Z 已落定三臂（mm_reg_blk_net_buy_weak / mm_reg_act15s_overheated / mm_reg_post_gap_buy_thin） | 本轮扫描 actTotalBnb15s high 3.4602 / blkNetBuyRatioPct low 50.59 / legPostGapBuyBnb low | rejected as duplicate — 同键已在 policy；无新机制证据不重复立项 |
| 上轮 loop-20261220-1130Z PF-reg-145 launchEqualClusterBnb>=0.2296（旧 T424b 107 回合基线近期 ΔROI -0.17pt ≤0 被拒） | 新五窗 30 回合基线 recent Δ+7.36pt 但 only 2 recent DROP | backlog — 不列正式候选（近期薄 + 与 P1 重叠 8/11） |
| 上轮经验：SinceFirstBigBuy08 族覆盖率 43~53% 且 null 组 ROI +21.65%，fail-open 保留正收益组、静态 KEEP 非 null 高估 | 本轮 SinceFirstBigBuy08 六键全部 ineligible low_coverage | no_signal/rejected — 不进候选；仅用覆盖率 96.7~100% 的 SinceFirstBigBuy05 族，且对 null fail-open 显式披露 |
| 上轮经验：薄样本 n=30/recent 12 必须披露缩量/右尾/单票依赖（本轮近期剔 BOME 后 11 回合 ROI -8.01%） | 所有候选 staticEvidence 含 volumeDropPct / recentVolumeDropPct / ex-top1 近期口径 / thresholdCurve | 已写入每个候选 risks 与 staticEvidence |
| 上轮经验：台账 caution 键须逐条核销；max5sRisePct/maxBlockBuyBnb 台账已否证；小样本分带正向多为单票驱动 | lbc caution mentions=27 / chg10Pct caution mentions=11 已逐条列出引用语境（不同阈值/不同类型/卖腿条件，无 regular 门层高侧否证） | P1/P2 保留正式候选但 risks.ledger_review 强披露，交 skeptic 复核；其余 caution 键按 backlog/rejected 处理 |
| A2 gate-injury 25 臂误伤审计（mm_giant_buy_block/mm_burst_then_dry/mm_big_block_buy/mm_heavy_sell_pressure/mm_notorious_holder/mm_double_giant_block/mm_fast_block_pull 高误伤嫌疑分） | A1 正式候选键与上述臂键无交集，与 A2 放宽/拆门方向独立 | A1 只收紧；A/B 时对照基线须固定 A2 开关状态 |
| 上一轮 T313 续二十三：普通做市币卖出侧快止损/捆绑做市币离场/止损豁免将卖门等均已否证（逐 tick 回放砍右尾） | 本轮亏损票多为买点后快速破位/下跌止损 | 仍不提议卖侧规则（A1 收紧走买点门控） |

### 已否证/警戒高亮
- `max5sRisePct` 高侧：T317 续四已否证按 5 秒涨幅拦截（净伤害），且阈值 61.59 距 top1 FLAPPY(61.16) 仅 0.43pt → rejected。
- `maxBlockBuyBnb` 高侧 1.1722：同键已有 3 条激活臂 + T317 续四否证 → rejected。
- `maxBlockRisePct` / `recentMaxBlockRisePct` >=25.46：T317/T395 否证块涨幅拦截 + 距 BOME(25.42) 0.04pt → rejected。
- `bundleClusterSharePct` >=25.9：Δ+54.96pt 但 DROP 掉 FLAPPY(ROI 259.59%)，bigWinnerDrop=1/top5Drop=1 → rejected（右尾误伤）。
- `launchEqualClusterBnb` >=0.2296：上轮旧基线因近期退化被拒；新基线 recent Δ+7.36pt 但仅 2 个 DROP 且与 P1 共线 8/11 → backlog。
- SinceFirstBigBuy08 族：覆盖率 43~53% 低覆盖 + null fail-open 偏差 → no_signal/rejected。

## 4. 正式候选（5 个，全部显式激活臂 / 零新 FA 键 / 缺失 fail-open / 原子化）

### 1. mm_reg_launch_bundle_cluster_dom

**普通做市币新增显式激活臂 mm_reg_launch_bundle_cluster_dom（launchBundleClusterSharePct >= 25.2 拒）**

- **条件**：`launchBundleClusterSharePct >= 25.2（缺失/null/非有限数 fail-open）`（single_factor_threshold，conditionCount=1，independentClauseCount=1）
- **类型/方向**：gate_arm / track=existing_pointtype_improvement / subflow=tighten / direction=tighten / targetType=market_maker_regular_pit
- **拟改文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`、`test/_test_mm_regular_type.cjs`、`test/_test_point_type_router.cjs`、`test/_test_factor_prebuy_check.cjs`；零新 FA 键；仅 regular policy 显式激活；不改主包/触发腿。
- **因子含义**：launchBundleClusterSharePct = 出生窗（首 tick 起 90s，launchBundleWinMs）内「同 block 首买簇」中金额最大簇的买入 BNB ÷ 出生窗总买入 BNB ×100（分母含非首买与 null wallet 行；无簇=0 有证据零值）。高值=开盘最初 90 秒的买盘由单一同块捆绑簇主导（一批同伙在同块集中首买、吃掉大部分早期买盘），散户/独立买盘承接薄；低值=早期买盘分散、非单一簇控盘。
- **机制（谁买/谁卖/为什么亏/为什么可事前识别）**：做市闭环要能继续「台阶式」拉盘需要筹码在早期被多批真实买家分散接走；出生窗首买簇占比 >=25.2% 说明庄家/捆绑团伙在开盘 90 秒就拿下四分之一的早期买盘（单一同块首买簇），后续拉高找不到足够独立接盘方，容易在买点后集中砸回。拦截的是「开盘买盘已被单一捆绑簇主导」的普通做市币买点；放过首买簇占比 <25.2% 的分散票。
- **改法解释**：仅在 market_maker_regular_pit.policy.factorCheckArmActivate 末位追加一条显式激活臂 mm_reg_launch_bundle_cluster_dom（比较器 >=，比较值 25.2）；只拦普通做市币类型、键缺失/非有限数 fail-open 不命中；不改触发判据（普通做市币 condition 仍保留 launchBundleClusterSharePct<=40）、不改主包腿、零新 FA 键。「触发是触发、过滤是过滤」——用门层收紧而非改识别判据，避免把 25.2~40 的帧改分类到其他点位类型。
- **静态证据（audit 30 回合全量复算，与 analysis.json 交叉一致）**：
  - 全窗 DROP：n=18（60%）胜率 33.33% ROI -9.61% 净 -0.345842B / 成本 3.6B；KEEP：n=12 胜率 50% ROI 82.31% 净 1.975473B；ΔROI **55.15pt**（净额改善 +0.345842B）；wNeg **3/5**；top5Drop **0**；bigWinnerDrop **0**；permutationP 0.01。
  - 近期（w0/w1，n=12；baseline 12 回合 41.67% / ROI 8.45% / 0.202829B）：DROP n=10（83.3%）胜率 30% ROI -12.3% 净 -0.245922B；KEEP n=2 胜率 100% ROI 112.19% 净 0.448751B；**近期 ΔROI 103.74pt**；近期 wNeg 2/2；近期 top5Drop 0 / bigWinnerDrop 0；perm p 0.01。
  - T1/T2+：t1Drop n=18 ROI -9.61%；t2Drop {"n":0,"note":"全 30 成交回合 T1（trig=1），无 T2+"}
  - 逐窗：

| 窗 | 基线n | 胜率 | ROI | DROP n | DROP胜率 | DROP ROI | KEEP n | KEEP ROI | 保留ΔROI(pt) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 5 | 40% | -5.61% | 5 | 40% | -5.61% | 0 | n/a | n/a |
| w1 | 7 | 42.86% | 18.49% | 5 | 20% | -18.99% | 2 | 112.19% | 93.7 |
| w2 | 4 | 50% | 35.51% | 1 | 100% | 12.16% | 3 | 43.3% | 7.79 |
| w3 | 10 | 20% | 11.6% | 5 | 20% | -17.9% | 5 | 41.1% | 29.5 |
| w4 | 4 | 75% | 113.85% | 2 | 50% | 13.7% | 2 | 213.99% | 100.14 |

  - 阈值曲线（邻域稳定性）：

| 阈值 | DROP n | DROP ROI | 近期 DROP n | 近期 DROP ROI | top5Drop | bigWinnerDrop |
|---|---:|---:|---:|---:|---:|---:|
| 23 | 22 | 18.59% | 11 | 6.06% | 3 | 3 |
| 24 | 20 | 9.67% | 11 | 6.06% | 2 | 2 |
| 24.5 | 20 | 9.67% | 11 | 6.06% | 2 | 2 |
| 24.7 | 19 | 0.2% | 10 | -12.3% | 1 | 1 |
| 24.8 | 18 | -9.61% | 10 | -12.3% | 0 | 0 |
| 25 | 18 | -9.61% | 10 | -12.3% | 0 | 0 |
| 25.2 | 18 | -9.61% | 10 | -12.3% | 0 | 0 |
| 25.4 | 17 | -8.83% | 10 | -12.3% | 0 | 0 |
| 25.9 | 16 | -8.99% | 9 | -12.96% | 0 | 0 |
| 26.3 | 15 | -10.4% | 9 | -12.96% | 0 | 0 |
| 27.2 | 14 | -11.37% | 8 | -14.98% | 0 | 0 |
| 29.4 | 10 | -10.2% | 6 | -16.64% | 0 | 0 |

  - 大赢家保护：我羊你啊 223.59%（launchBundleClusterSharePct=23.3）、中式英语 204.4%（launchBundleClusterSharePct=8.2）、FLAPPY 259.59%（launchBundleClusterSharePct=18）、币安火种 176.78%（launchBundleClusterSharePct=24.7）、BOME 189.57%（launchBundleClusterSharePct=24.5）
- **风险**：
  - `thin_sample`：总 n=30、近期 n=12；DROP 18 回合偏大（缩量 60.0% 全窗 / 83.3% 近期），近期 KEEP 仅 2 回合（BOME 189.57%、Repeat 34.81%，均 w1 赢家）——近期 ΔROI +103.74pt 由「近期 10 个 DROP 多为亏损 + 仅留 2 个赢家」支撑，右尾性质极强，必须全局五窗 A/B 验证。
  - `threshold_cliff`：阈值 25.2 距 top5 大赢家 币安火种 24.7（ROI 176.78%）仅 0.5、距 BOME 24.5（189.57%）0.7；若阈值下调到 24.7 会立即砍掉大赢家（扫描阈值曲线 23→24.8 由正转过：24.7 时 DROP big=1/ROI 0.2%，24.8 起 big=0/ROI -9.6%）。阈值 25.2~25.9 平台内方向稳定（ΔROI 55.15→41.31pt），但下沿紧贴大赢家。
  - `ledger_review`：台账 mentions=27、caution=true：逐条核对 docs/交易策略改进与Case台账.md 与 docs/当前最优买卖策略.md——涉 (a) PT125/PT127 普通/强势做市触发判据 launchBundleClusterSharePct<=40 的立法与回测；(b) T376/其它类型触发改进；(c) T405 market_maker_rhythm_pit 该键 keep≥24.7 的跨类型观察（不同类型，不能外推）；(d) T427 mm_early_confirm 窄区间 [23.8,27.3] 非单调观察（不同类型）。未检索到对 market_maker_regular_pit 门层高侧 >=25.2 的否证；但跨类型方向相反信号须 skeptic 复核。
  - `collinearity`：与 backlog 的 launchEqualClusterBnb>=0.2296 重叠 8/11；与 bundleClusterSharePct>=25.9（同族当前 10s 窗首买簇占比，掉 FLAPPY 大赢家）不同键；与现有 mm_thin_main_blocks（最早两波≥8钱包×≤0.17B）部分重叠（6/18），但后者不含「首买簇占比」语义。
  - `a2_independence`：A1 收紧臂，与 A2 放宽/拆门方向独立；若 A2 放宽 mm_tail_quiet/mm_multi_wallet_bundle 等既有臂，本臂仍只在 policy 显式列表内单独生效，不共享键。
- **交易论点**：谁买=开盘同块捆绑团伙/做市庄：首块或前几块多个同伙钱包同块集中首买，拿走出生窗最大簇份额。；谁卖=后续获利盘与早期捆绑团伙；买点后缺乏独立散户承接时，卖方在同块集中砸回。；为什么亏=买点接在「早期买盘已被单一捆绑簇主导」的票上，上涨台阶靠少数同伙对倒撑起，回调坑处没有真实散户接盘，买后快速破位/下跌止损。；为什么可事前识别=launchBundleClusterSharePct 在出生窗冻结（首 tick+90s 后恒定，fire 时刻现算可得），纯历史/当时买盘结构，不含买后信息、不用市场截面。；失效边界=若新市场出现「大额首买簇但后续持续散户涌入」的票，可能被误拦；近期 KEEP 仅 2 回合样本薄；阈值紧贴 24.7 大赢家。；共线=与 launchEqualClusterBnb 高侧部分重叠；与触发层 lbc<=40 同键但方向同为高侧收紧（不改触发层，仅门层截断）。；拟落形式=显式激活臂（policy factorCheckArmActivate 末位）；单因子单阈值；零新 FA 键；缺失 fail-open。

### 2. mm_reg_chg10_surge_overheated

**普通做市币新增显式激活臂 mm_reg_chg10_surge_overheated（chg10Pct >= 84.47 拒）**

- **条件**：`chg10Pct >= 84.47（缺失/null/非有限数 fail-open）`（single_factor_threshold，conditionCount=1，independentClauseCount=1）
- **类型/方向**：gate_arm / track=existing_pointtype_improvement / subflow=tighten / direction=tighten / targetType=market_maker_regular_pit
- **拟改文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`、`test/_test_mm_regular_type.cjs`、`test/_test_point_type_router.cjs`、`test/_test_factor_prebuy_check.cjs`；零新 FA 键；仅 regular policy 显式激活；不改主包/触发腿。
- **因子含义**：chg10Pct = 买点当下末可靠价相对 10 秒前最近可靠价的涨跌幅 %（原料 FA 可靠价链 _relPriceTrend；窗内无更早价自序列首价起；无可靠价=null fail-open）。高值=买点前 10 秒价格已垂直拉升 >84%（追在短时脉冲末端）；低值=近 10 秒温和或回调。
- **机制（谁买/谁卖/为什么亏/为什么可事前识别）**：普通做市币的健康买点是台阶式推进中的回调次低坑，不应在 10 秒内已翻倍式急拉后追入；chg10Pct>=84.47% 表示买点前 10 秒价格已单边急拉 >84%，此时买盘动能大部分已兑现、后续接力买盘稀少，买点接在脉冲顶部，回调/破位概率高。拦截的是近 10 秒已垂直拉升的追高买点；放过 10 秒涨幅温和/回调的买点。
- **改法解释**：仅在 market_maker_regular_pit.policy.factorCheckArmActivate 末位追加 mm_reg_chg10_surge_overheated（chg10Pct >= 84.47 拒；缺失/非有限数 fail-open）；不改触发判据/主包/其它类型；零新 FA 键。与既有 mm_fast_block_pull（tradedBlkChg10Pct>=50，最近 10 个有交易块区间涨幅）不同键：chg10Pct 是时间窗动量（10 秒），衡量「买点当下 10 秒急拉」而非块级累计。
- **静态证据（audit 30 回合全量复算，与 analysis.json 交叉一致）**：
  - 全窗 DROP：n=9（30%）胜率 11.11% ROI -18.11% 净 -0.326015B / 成本 1.8B；KEEP：n=21 胜率 52.38% ROI 46.56% 净 1.955646B；ΔROI **19.4pt**（净额改善 +0.326015B）；wNeg **4/4**；top5Drop **0**；bigWinnerDrop **0**；permutationP null（scan 未提供）。
  - 近期（w0/w1，n=12；baseline 12 回合 41.67% / ROI 8.45% / 0.202829B）：DROP n=3（25%）胜率 33.33% ROI -22.34% 净 -0.134061B；KEEP n=9 胜率 44.44% ROI 18.72% 净 0.33689B；**近期 ΔROI 10.27pt**；近期 wNeg 2/2；近期 top5Drop 0 / bigWinnerDrop 0；perm p null。
  - T1/T2+：t1Drop n=9 ROI -18.11%；t2Drop {"n":0,"note":"全 30 成交回合 T1（trig=1），无 T2+"}
  - 逐窗：

| 窗 | 基线n | 胜率 | ROI | DROP n | DROP胜率 | DROP ROI | KEEP n | KEEP ROI | 保留ΔROI(pt) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 5 | 40% | -5.61% | 1 | 0% | -41.62% | 4 | 3.4% | 9.01 |
| w1 | 7 | 42.86% | 18.49% | 2 | 50% | -12.71% | 5 | 30.97% | 12.48 |
| w2 | 4 | 50% | 35.51% | 0 | n/a | n/a | 4 | 35.51% | 0 |
| w3 | 10 | 20% | 11.6% | 5 | 0% | -16.34% | 5 | 39.54% | 27.94 |
| w4 | 4 | 75% | 113.85% | 1 | 0% | -14.25% | 3 | 156.55% | 42.7 |

  - 阈值曲线（邻域稳定性）：

| 阈值 | DROP n | DROP ROI | 近期 DROP n | 近期 DROP ROI | top5Drop | bigWinnerDrop |
|---|---:|---:|---:|---:|---:|---:|
| 74 | 13 | 19.99% | 4 | -9.48% | 2 | 2 |
| 77 | 13 | 19.99% | 4 | -9.48% | 2 | 2 |
| 79 | 10 | 1.38% | 3 | -22.34% | 1 | 1 |
| 79.59 | 10 | 1.38% | 3 | -22.34% | 1 | 1 |
| 80 | 9 | -18.11% | 3 | -22.34% | 0 | 0 |
| 82 | 9 | -18.11% | 3 | -22.34% | 0 | 0 |
| 84.47 | 9 | -18.11% | 3 | -22.34% | 0 | 0 |
| 85 | 8 | -19.36% | 3 | -22.34% | 0 | 0 |
| 86 | 8 | -19.36% | 3 | -22.34% | 0 | 0 |
| 88 | 7 | -19.86% | 3 | -22.34% | 0 | 0 |
| 90 | 6 | -23.69% | 2 | -35.08% | 0 | 0 |

  - 大赢家保护：我羊你啊 223.59%（chg10Pct=77.29）、中式英语 204.4%（chg10Pct=27.61）、FLAPPY 259.59%（chg10Pct=61.16）、币安火种 176.78%（chg10Pct=79.59）、BOME 189.57%（chg10Pct=66.99）
- **风险**：
  - `thin_sample`：总 n=30、近期 n=12；DROP 9（缩量 30.0%，近期 25.0%），近期 DROP 仅 3 回合（ROI -22.34%，1 胜 2 负）、KEEP 9 回合（ROI +18.72%）；DROP 中唯一赢家 ZecPad 仅 +3.14%。
  - `ledger_review`：台账 mentions=11、caution=true：核对 docs/交易策略改进与Case台账.md——涉 (a) 卖腿条件 chg10Pct>=0 / >=3 的反转/重入条件（非买门否证）；(b) T427 mm_early_confirm 窄区间 chg10Pct∈[61.76,72.6] 非单调观察（不同类型、不同区间）；(c) 当前最优策略中卖腿引用。未检索到对 regular_pit 高侧 >=84.47 的否证；但 T317 续四已否证按「5 秒涨幅 max5sRisePct>=80」宽口径在四市场窗/高点站住场景拦（净伤害）——本键 chg10Pct 与其高度共线（max5sRise>=61.59 与本候选重叠 8/9，台账明确点名 max5sRisePct 别再提），skeptic 须判定 chg10Pct 是否属同一已被否证机制；A/B 若显示仅靠追高右尾则不落。
  - `collinearity`：与 backlog 的 reboundFromLow5sPct>=62.08 重叠 7/9、tailBuyBnb4s>=2.3181 重叠 5/7、chg5Pct>=61.84 完全同集合（同 7 回合）、max5sRisePct>=61.59 重叠 8/9；与既有 mm_fast_block_pull（tradedBlkChg10Pct>=50）部分重叠但键不同。
  - `threshold_robustness`：阈值 84.47 在数据空档 [79.59,84.47] 上端（下一值 86）；平台 80~88 稳定全负，big 赢家最高 79.59（币安火种 ROI176.78）距阈值 4.88pt，是五个候选里阈值余量最好的；下调至 78 会掉 1 个大赢家（大赢家 79.59 恰好 >78）。
  - `a2_independence`：A1 收紧臂；与 A2 放宽方向独立；不共享既有臂键。
- **交易论点**：谁买=做市庄在短时脉冲段对倒/扫货把价格 10 秒推高 >84% 后，追高散户与后知后觉资金接盘；买点落在脉冲后段。；谁卖=脉冲前埋伏盘与做市庄在急拉末端开始派发，买后很快回落触发做市币破位/下跌止损。；为什么亏=10 秒内急拉 84% 意味着买点已远离成本区，做市币的「回调次低坑」前提被破坏；一旦庄家停止推价，无自然买盘承接，快速回撤。；为什么可事前识别=chg10Pct 由 FA 可靠价链在 fire 时刻 as-of 现算（末可靠价 vs 10s 前），不含买后信息、非市场截面。；失效边界=若出现真实利好/叙事驱动持续拉升（非做市对倒），急拉后仍可续涨；高波动新币 10s 涨幅天然大；需 A/B 确认 not 仅砍右尾。；共线=与 rebound/tailBuy4s/chg5Pct 同属「临近买点追高」簇，与已否证 max5sRisePct 高侧高度重叠（台账风险）。；拟落形式=显式激活臂（policy factorCheckArmActivate 末位）；单因子单阈值；零新 FA 键；缺失 fail-open。

### 3. mm_reg_short_block_span_since_bigbuy

**普通做市币新增显式激活臂 mm_reg_short_block_span_since_bigbuy（minMaxBlockSpanSinceFirstBigBuy05 <= 6 拒）**

- **条件**：`minMaxBlockSpanSinceFirstBigBuy05 <= 6（字段须为有限数字；缺失/null/非number fail-open）`（single_factor_threshold，conditionCount=1，independentClauseCount=1）
- **类型/方向**：gate_arm / track=existing_pointtype_improvement / subflow=tighten / direction=tighten / targetType=market_maker_regular_pit
- **拟改文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`、`test/_test_mm_regular_type.cjs`、`test/_test_point_type_router.cjs`、`test/_test_factor_prebuy_check.cjs`；零新 FA 键；仅 regular policy 显式激活；不改主包/触发腿。
- **因子含义**：minMaxBlockSpanSinceFirstBigBuy05 = 自首个单块买入额 >=0.5 BNB 的大买入块起，有交易块价格链（_tradedBlockPrices，链尾最多 40 块）后缀中「最低价块↔最高价块」的序号跨度 |maxIdx−minIdx|+1；后缀不足 2 块=null。低值(<=6)=大资金进场后价格链的低点与高点只隔 ≤6 个有交易块（整段涨跌在很短的块跨度内完成、直上直下，不是持续多块阶梯）；高值=低高点相隔多块，价格是逐步台阶推进。
- **机制（谁买/谁卖/为什么亏/为什么可事前识别）**：普通做市币的「台阶式拉盘」要求价格在不同有交易块间逐步推进（低点→高点跨越多个有交易块）；首个 0.5 BNB 大买入块之后，低点与高点只隔 ≤6 个有交易块说明行情是短促一波脉冲（或证据链太短尚未形成持续做市节奏），买点位于这波短促行情的后段，后续没有连续台阶接力，容易被砸回。拦截「大买入块后低高点压在 ≤6 块内」的短促票；放过跨度 >=7 块、走过多级台阶的票。
- **改法解释**：仅普通做市币 policy.factorCheckArmActivate 末位追加 mm_reg_short_block_span_since_bigbuy（minMaxBlockSpanSinceFirstBigBuy05 <= 6 拒；缺失/null/非有限数 fail-open）；不改触发判据/主包/其它类型；零新 FA 键（既有首个大买入块锚定族键）。注意与类型触发判据里的 minMaxBlockSpan>=8 不同键（后者是全程有交易块链，本键是「首个 0.5 BNB 大买入块之后」的后缀子链）。
- **静态证据（audit 30 回合全量复算，与 analysis.json 交叉一致）**：
  - 全窗 DROP：n=12（40%）胜率 16.67% ROI -16.63% 净 -0.399158B / 成本 2.4B；KEEP：n=18 胜率 55.56% ROI 56.36% 净 2.028789B；ΔROI **29.2pt**（净额改善 +0.399158B）；wNeg **4/4**；top5Drop **0**；bigWinnerDrop **0**；permutationP null（scan 未提供）。
  - 近期（w0/w1，n=12；baseline 12 回合 41.67% / ROI 8.45% / 0.202829B）：DROP n=5（41.7%）胜率 20% ROI -16.84% 净 -0.168406B；KEEP n=7 胜率 57.14% ROI 26.52% 净 0.371235B；**近期 ΔROI 18.07pt**；近期 wNeg 2/2；近期 top5Drop 0 / bigWinnerDrop 0；perm p null。
  - T1/T2+：t1Drop n=12 ROI -16.63%；t2Drop {"n":0,"note":"全 30 成交回合 T1（trig=1），无 T2+"}
  - 逐窗：

| 窗 | 基线n | 胜率 | ROI | DROP n | DROP胜率 | DROP ROI | KEEP n | KEEP ROI | 保留ΔROI(pt) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 5 | 40% | -5.61% | 1 | 0% | -20.16% | 4 | -1.97% | 3.64 |
| w1 | 7 | 42.86% | 18.49% | 4 | 25% | -16.01% | 3 | 64.49% | 46 |
| w2 | 4 | 50% | 35.51% | 0 | n/a | n/a | 4 | 35.51% | 0 |
| w3 | 10 | 20% | 11.6% | 6 | 16.67% | -16.85% | 4 | 54.27% | 42.67 |
| w4 | 4 | 75% | 113.85% | 1 | 0% | -14.25% | 3 | 156.55% | 42.7 |

  - 阈值曲线（邻域稳定性）：

| 阈值 | DROP n | DROP ROI | 近期 DROP n | 近期 DROP ROI | top5Drop | bigWinnerDrop |
|---|---:|---:|---:|---:|---:|---:|
| 2 | 1 | 1.49% | 0 | n/a | 0 | 0 |
| 3 | 2 | -16.25% | 0 | n/a | 0 | 0 |
| 4 | 2 | -16.25% | 0 | n/a | 0 | 0 |
| 5 | 4 | -19.62% | 2 | -23% | 0 | 0 |
| 6 | 12 | -16.63% | 5 | -16.84% | 0 | 0 |
| 7 | 14 | -2.76% | 5 | -16.84% | 1 | 1 |
| 8 | 24 | 15.33% | 9 | -14.88% | 3 | 3 |
| 13 | 26 | 21.86% | 11 | 6.06% | 4 | 4 |

  - null/fail-open 复算：scan 把 null 回合排除在 drop/keep 之外（DROP 12 / KEEP 17 非空）；引擎 fail-open 实际保留 null 回合 OASER(+41.65%) → effective KEEP 18 / ROI 56.36%；两种口径均强正（scan ΔROI 30.06pt / effective ΔROI 29.20pt）。
  - 大赢家保护：我羊你啊 223.59%（minMaxBlockSpanSinceFirstBigBuy05=8）、中式英语 204.4%（minMaxBlockSpanSinceFirstBigBuy05=47）、FLAPPY 259.59%（minMaxBlockSpanSinceFirstBigBuy05=8）、币安火种 176.78%（minMaxBlockSpanSinceFirstBigBuy05=7）、BOME 189.57%（minMaxBlockSpanSinceFirstBigBuy05=13）
- **风险**：
  - `thin_sample`：总 n=30、近期 n=12；DROP 12（缩量 40.0%，近期 41.7%），近期 DROP 5 回合（ROI -16.84%，1 胜 4 负，唯一胜 ZecPad +3.14%）vs KEEP 7 回合（ROI +26.52%，4 胜 3 负）；近期 ΔROI +18.07pt。
  - `null_fail_open`：minMaxBlockSpanSinceFirstBigBuy05 覆盖率 96.7%（29/30 非空）：唯一 null 为 OASER(w4, ROI +41.65%)，后缀只有 1 个有交易块（chain<2 → null）。引擎 fail-open 会保留该正收益回合（effective KEEP 18 回合含 OASER、ROI 56.36%、ΔROI vs baseline +29.20pt）；scan 报告 KEEP ROI 57.22%/Δ30.06pt 是剔除 null 后的非空口径，落地实际效果按 fail-open 口径略低（仍强正）。
  - `threshold_cliff`：阈值 <=6 的下一个值是 7（币安火种 ROI 176.78% 恰为 span=7），阈值上调到 7 立刻掉 1 个大赢家（曲线：<=6 DROP12/ROI-16.6%/big0；<=7 DROP14/ROI-2.8%/big1）；整数块跨度下 6 vs 7 是尖锐断层，必须锁线并在 A/B 观察。
  - `collinearity`：与 tradedBlkCountSinceFirstBigBuy05<=6 高度共线（重叠 11/12；后者覆盖 100% 但会掉 OASER 正收益回合 +41.65%，故优先 span 版）；同属 SinceFirstBigBuy05 族，与触发条件的 minMaxBlockSpan>=8 / tradedBlkCount>=8 不同键；若 A/B 有效需避免与 tradedBlkCount 版重复叠加。
  - `mechanism_boundary`：低跨度既可能来自「短促一波」也可能来自「大买入块刚发生、链极短」（两回合 span=6 但 tradedBlkCount=6；最极端后段大买会缩短后缀链）；键语义是块级价格几何，需 A/B 确认不是只砍掉早期短龄票。
  - `a2_independence`：A1 收紧臂；与 A2 放宽方向独立；不共享既有臂键。
- **交易论点**：谁买=首个 ≥0.5 BNB 大买单来自做市庄/大户；随后在 ≤6 个有交易块内价格已被打到区间高点/低点，追入买点在短促行情末端。；谁卖=大买入块后的获利盘与庄家；短促行情结束后缺乏多级台阶承接，卖压直接打穿。；为什么亏=做市票需要多块台阶推进形成持续成交与参与者扩散；低高点挤在 ≤6 块内说明价格已完成一波脉冲，买点接在末段，后续无新台阶接力。；为什么可事前识别=只依赖 fire 前已发生的有交易块价格链后缀（首个 ≥0.5 BNB 块锚定），as-of 现算，无前视。；失效边界=短龄但后续能继续走台阶的票会被提前拦掉（阈值 6 紧贴大赢家 7）；若 0.5 BNB 大买入块锚过晚/过晚出现，后缀链过短会误判。；共线=与 tradedBlkCountSinceFirstBigBuy05 高共线；与早期形态类因子共线，但与 lbc/chg10 机理不同（块跨度几何 vs 首买簇份额/10s 动量）。；拟落形式=显式激活臂（policy factorCheckArmActivate 末位）；单因子单阈值；缺失/null fail-open；零新 FA 键。

### 4. mm_reg_effective_buyers_thin

**普通做市币新增显式激活臂 mm_reg_effective_buyers_thin（bundledEffBuyers300 <= 14 且 buyCount60s >= 1 证据门 拒）**

- **条件**：`bundledEffBuyers300 <= 14 AND buyCount60s >= 1（两键任一缺失/null/非有限数 fail-open 不命中）`（primary_factor_plus_same_mechanism_evidence_gate，conditionCount=2，independentClauseCount=1）
- **类型/方向**：gate_arm / track=existing_pointtype_improvement / subflow=tighten / direction=tighten / targetType=market_maker_regular_pit
- **拟改文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`、`test/_test_mm_regular_type.cjs`、`test/_test_point_type_router.cjs`、`test/_test_factor_prebuy_check.cjs`；零新 FA 键；仅 regular policy 显式激活；不改主包/触发腿。
- **因子含义**：bundledEffBuyers300 = 买点前 300 秒（slowDevAvgWinMs）内「有效独立买家实体数」：先按钱包去重（每钱包取窗内最早一笔买入），再把同块等额簇（≥2 钱包、金额 0.0001 舍入后 ±2% 合并）折算成一个实体，effBuyers = max(nBuyers − bundleWallets.size + bundleEntities, 1)。低值(<=14)=捆绑簇折算后只剩 ≤14 个独立买方实体，买盘高度集中在少数做市/捆绑实体、真实散户广度不足；高值=独立买方基础厚、筹码有更多分散承接者。buyCount60s = 买前 60 秒内单笔 ≥尘线（0.0029B）的买入笔数（有证据零值）；用作证据门 buyCount60s>=1 确保 300s 买入窗非空、effBuyers 不是「未计算/空窗默认 1」的伪低值。
- **机制（谁买/谁卖/为什么亏/为什么可事前识别）**：做市币拉高的后续承接依赖足够多的独立买家实体；300s 窗有效独立买家 <=14（剔除同块等额捆绑簇重复计数后仍只有 ≤14 个买方实体）意味着筹码集中在少数庄/捆绑团伙，拉高后缺少独立散户接力，买点之后一有卖压就无承接快速下跌。拦截「300s 有效买家过少（买盘集中在少数实体）」的普通做市币买点；放过独立买方基础 >=15 个实体的票。
- **改法解释**：仅在 market_maker_regular_pit.policy.factorCheckArmActivate 末位追加 mm_reg_effective_buyers_thin；条件=主因子 bundledEffBuyers300 <= 14 叠加同机制证据门 buyCount60s >= 1（防键未计算/空窗默认 effBuyers=1 混入低值桶；30 个已成交回合 buyCount60s 最小 14，证据门不改变静态样本）。不改触发判据/主包/其它类型；零新 FA 键。
- **静态证据（audit 30 回合全量复算，与 analysis.json 交叉一致）**：
  - 全窗 DROP：n=12（40%）胜率 33.33% ROI -11.35% 净 -0.272395B / 成本 2.4B；KEEP：n=18 胜率 44.44% ROI 52.83% 净 1.902026B；ΔROI **25.67pt**（净额改善 +0.272395B）；wNeg **4/4**；top5Drop **0**；bigWinnerDrop **0**；permutationP null（scan 未提供）。
  - 近期（w0/w1，n=12；baseline 12 回合 41.67% / ROI 8.45% / 0.202829B）：DROP n=6（50%）胜率 50% ROI -5.23% 净 -0.062796B；KEEP n=6 胜率 33.33% ROI 22.14% 净 0.265625B；**近期 ΔROI 13.69pt**；近期 wNeg 2/2；近期 top5Drop 0 / bigWinnerDrop 0；perm p null。
  - T1/T2+：t1Drop n=12 ROI -11.35%；t2Drop {"n":0,"note":"全 30 成交回合 T1（trig=1），无 T2+"}
  - 逐窗：

| 窗 | 基线n | 胜率 | ROI | DROP n | DROP胜率 | DROP ROI | KEEP n | KEEP ROI | 保留ΔROI(pt) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 5 | 40% | -5.61% | 4 | 50% | -5.43% | 1 | -6.29% | -0.68 |
| w1 | 7 | 42.86% | 18.49% | 2 | 50% | -4.83% | 5 | 27.82% | 9.33 |
| w2 | 4 | 50% | 35.51% | 1 | 0% | -12.37% | 3 | 51.47% | 15.96 |
| w3 | 10 | 20% | 11.6% | 5 | 20% | -18.49% | 5 | 41.68% | 30.08 |
| w4 | 4 | 75% | 113.85% | 0 | n/a | n/a | 4 | 113.85% | 0 |

  - 阈值曲线（邻域稳定性）：

| 阈值 | DROP n | DROP ROI | 近期 DROP n | 近期 DROP ROI | top5Drop | bigWinnerDrop |
|---|---:|---:|---:|---:|---:|---:|
| 10 | 2 | -9.89% | 0 | n/a | 0 | 0 |
| 12 | 4 | -9.86% | 1 | 3.14% | 0 | 0 |
| 13 | 7 | -15.2% | 3 | -9.94% | 0 | 0 |
| 14 | 12 | -11.35% | 6 | -5.23% | 0 | 0 |
| 15 | 14 | 4.02% | 6 | -5.23% | 1 | 1 |
| 16 | 15 | 3.21% | 6 | -5.23% | 1 | 1 |
| 17 | 22 | 11.95% | 9 | -10.79% | 2 | 2 |
| 18 | 24 | 18.09% | 9 | -10.79% | 3 | 3 |
| 28 | 27 | 22.6% | 11 | 6.06% | 4 | 4 |

  - 证据门：`buyCount60s >= 1`（防止 bundledEffBuyers300 未计算/空窗回退值 1 混入低值桶；30 回合全部满足，min buyCount60s=14）。
  - 大赢家保护：我羊你啊 223.59%（bundledEffBuyers300=15）、中式英语 204.4%（bundledEffBuyers300=46）、FLAPPY 259.59%（bundledEffBuyers300=17）、币安火种 176.78%（bundledEffBuyers300=18）、BOME 189.57%（bundledEffBuyers300=28）
- **风险**：
  - `thin_sample`：总 n=30、近期 n=12；DROP 12（缩量 40.0%，近期 50.0%），近期 DROP 6 回合 ROI -5.23%（3 胜 3 负，胜率 50%，含 ENERGY +29.13%/Labubu +10.92%/ZecPad +3.14% 三个小赢）vs KEEP 6 回合 ROI +22.14%（2 胜 4 负）；近期 DROP 仍为负但幅度弱、胜率不低，近期改善更多来自 KEEP 集中高收益。
  - `window_mixed_recent`：逐窗：w0 基线 -5.61%，DROP 4 回合 -5.43%，KEEP 1 回合（布拉布拉仙人）-6.29% → w0 保留子集反而比基线差 -0.68pt；w1 KEEP +27.82% vs 基线 18.49%(+9.33pt)、w2 +15.96pt、w3 +30.08pt、w4 无 DROP。全窗 4 个含 DROP 窗 DROP 均为负，但近期 w0 未改善须披露。
  - `threshold_cliff`：阈值 <=14 距 top2 大赢家 我羊你啊(ROI 223.59%) 的 bundledEffBuyers300=15 仅 1 个买家实体；曲线 <=14 DROP12 ROI -11.3% big0；<=15 DROP14 ROI +4.0% big1（立刻掉我羊你啊）。我羊你啊、FLAPPY(17)、币安火种(18)、BOME(28) 都在阈值上方但 我羊仅差 1。
  - `evidence_gate`：bundledEffBuyers300 在 FA 部分构建/未算该键时会回退 bundledAvg.effBuyers=1（会被低值桶误命中）；因此条件必须带 buyCount60s>=1 证据门（两者任一缺失即 fail-open）。30 回合 buyCount60s 最小值 14、均满足；但实现单测必须覆盖「bundledAvg 未计算回退 1 + buyCount60s=0 不命中」。
  - `collinearity`：与 bundledAvgTradeBnb300>=0.2109 高度共线（重叠 10/12；后者阈值紧贴 我羊你啊 0.2071 / 中式英语 0.2104 两个大赢家，已列 backlog/rejected）；与 lbc 重叠 10/12、span 6/12、chg10 4/12；与既有 mm_multi_wallet_bundle/mm_micro_bundle_streak 语义相关但不同键。
  - `a2_independence`：A1 收紧臂；与 A2 放宽方向独立；不共享既有臂键。
- **交易论点**：谁买=少数做市/捆绑实体控制 300s 窗内绝大多数买盘（同块等额簇折算后有效买家 <=14），买点由这些实体推出来。；谁卖=这些少数实体在高位派发；因为独立买方实体太少，散户承接层薄，卖压一到无接力。；为什么亏=买方广度（独立参与者数量）是 Meme 做市币能持续台阶的基础；有效买家实体少意味着筹码集中在少数人手里，拉高后易砸盘。；为什么可事前识别=统计 fire 前 300s 内已发生买入事件的钱包与同块等额簇，as-of 现算，无前视；证据门 buyCount60s 同样成本低。；失效边界=样本中近期 DROP 胜率 50%（3 个小赢），w0 保留子集略差于基线；阈值紧贴 top2 大赢家 15；若做市币只有少数大额真买家但长期拉升，会被误拦。；共线=与 bundledAvgTradeBnb300 高共线；与 lbc/span 部分重叠；与 mm_multi_wallet_bundle（>=4钱包块占比>=60 且每钱包中位<0.14）语义相邻但不同指标。；拟落形式=显式激活臂（policy factorCheckArmActivate 末位）；1 主条件 + 1 同机制证据门；缺失 fail-open；零新 FA 键。

### 5. mm_reg_large_first_buy_cluster

**普通做市币新增显式激活臂 mm_reg_large_first_buy_cluster（bundleClusterSize >= 6 拒）**

- **条件**：`bundleClusterSize >= 6（缺失/null/非有限数 fail-open）`（single_factor_threshold，conditionCount=1，independentClauseCount=1）
- **类型/方向**：gate_arm / track=existing_pointtype_improvement / subflow=tighten / direction=tighten / targetType=market_maker_regular_pit
- **拟改文件**：`src/market-analysis/factor-pre-buy-check.js`、`src/market-analysis/point-type-router.js`、`src/web/static/js/experiment_signals.js`、`test/_test_mm_regular_type.cjs`、`test/_test_point_type_router.cjs`、`test/_test_factor_prebuy_check.cjs`；零新 FA 键；仅 regular policy 显式激活；不改主包/触发腿。
- **因子含义**：bundleClusterSize = 买点前 10 秒（bundleWinMs）活动窗内，同一 block 的「首买簇」中钱包数最多的簇规模（每钱包留窗内最早一笔首买，按 block 聚合；空窗=0 有证据零值）。高值(>=6)=单块内 ≥6 个钱包同时首买（组织化同块捆绑簇，筹码集中在一个块的批量钱包里）；低值=没有 ≥6 钱包的同块首买簇，买盘更分散。
- **机制（谁买/谁卖/为什么亏/为什么可事前识别）**：普通做市币「同块钱包成对买入」是其形态特征，但当同块首买簇膨胀到 ≥6 个钱包时，这批买盘不是自然散户巧合，而是组织化批量钱包在同一块集中建仓/对倒；筹码集中在单一簇后后续缺乏外部买盘接力，买点接在捆绑簇拉盘的顶部。拦截「10s 窗内最大同块首买簇 ≥6 钱包」的票；放过簇规模 ≤5 的票。
- **改法解释**：仅在 market_maker_regular_pit.policy.factorCheckArmActivate 末位追加 mm_reg_large_first_buy_cluster（bundleClusterSize >= 6 拒；键缺失/非有限数 fail-open）；不改触发判据/主包/其它类型；零新 FA 键。与既有组织的三方臂互补：mm_thin_main_blocks 查「最早两波 ≥8 钱包 × 每钱包 ≤0.17B 穷庄」、mm_micro_bundle_streak 查「连续 ≥3 块 ≥6 钱包 × 每钱包中位 ≤0.08B」、mm_multi_wallet_bundle 查「≥4 钱包块占比≥60 ∧ 每钱包中位<0.14」——本臂只按「单个最大同块首买簇钱包数」一刀，覆盖大额或非连续块的大簇捆绑。
- **静态证据（audit 30 回合全量复算，与 analysis.json 交叉一致）**：
  - 全窗 DROP：n=8（26.7%）胜率 25% ROI -12.53% 净 -0.200457B / 成本 1.6B；KEEP：n=22 胜率 45.45% ROI 41.59% 净 1.830088B；ΔROI **14.43pt**（净额改善 +0.200457B）；wNeg **4/4**；top5Drop **0**；bigWinnerDrop **0**；permutationP null（scan 未提供）。
  - 近期（w0/w1，n=12；baseline 12 回合 41.67% / ROI 8.45% / 0.202829B）：DROP n=4（33.3%）胜率 25% ROI -6% 净 -0.047971B；KEEP n=8 胜率 50% ROI 15.68% 净 0.2508B；**近期 ΔROI 7.23pt**；近期 wNeg 2/2；近期 top5Drop 0 / bigWinnerDrop 0；perm p null。
  - T1/T2+：t1Drop n=8 ROI -12.53%；t2Drop {"n":0,"note":"全 30 成交回合 T1（trig=1），无 T2+"}
  - 逐窗：

| 窗 | 基线n | 胜率 | ROI | DROP n | DROP胜率 | DROP ROI | KEEP n | KEEP ROI | 保留ΔROI(pt) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| w0 | 5 | 40% | -5.61% | 1 | 0% | -20.16% | 4 | -1.97% | 3.64 |
| w1 | 7 | 42.86% | 18.49% | 3 | 33.33% | -1.27% | 4 | 33.32% | 14.83 |
| w2 | 4 | 50% | 35.51% | 2 | 50% | -11.18% | 2 | 82.2% | 46.69 |
| w3 | 10 | 20% | 11.6% | 2 | 0% | -26.94% | 8 | 21.23% | 9.63 |
| w4 | 4 | 75% | 113.85% | 0 | n/a | n/a | 4 | 113.85% | 0 |

  - 阈值曲线（邻域稳定性）：

| 阈值 | DROP n | DROP ROI | 近期 DROP n | 近期 DROP ROI | top5Drop | bigWinnerDrop |
|---|---:|---:|---:|---:|---:|---:|
| 3 | 27 | 12.94% | 12 | 8.45% | 3 | 3 |
| 4 | 18 | 7.94% | 8 | 8.07% | 2 | 2 |
| 5 | 10 | 26.61% | 5 | 33.12% | 2 | 2 |
| 6 | 8 | -12.53% | 4 | -6% | 0 | 0 |
| 7 | 5 | -11.7% | 4 | -6% | 0 | 0 |
| 8 | 4 | -9.58% | 3 | -1.27% | 0 | 0 |
| 10 | 3 | -8.51% | 2 | 4.49% | 0 | 0 |

  - 大赢家保护：我羊你啊 223.59%（bundleClusterSize=3）、中式英语 204.4%（bundleClusterSize=1）、FLAPPY 259.59%（bundleClusterSize=2）、币安火种 176.78%（bundleClusterSize=5）、BOME 189.57%（bundleClusterSize=5）
- **风险**：
  - `thin_sample`：总 n=30、近期 n=12；DROP 8（缩量 26.7%，近期 33.3%），近期 DROP 4 回合 ROI -6.00%（1 胜 3 负，唯一胜 Repeat +34.81%）vs KEEP 8 回合 ROI +15.68%（4 胜 4 负）；近期 ΔROI +7.23pt（scan 摘要 7.22pt 为两位舍入差；五个候选里最低）。
  - `threshold_cliff`：阈值 >=6 紧贴两个大赢家 币安火种(ROI 176.78%, bundleClusterSize=5) 与 BOME(189.57%, =5)；曲线 >=5 会掉这两个大赢家（DROP 10/ROI +26.6%/big2），>=6 才 big0（DROP 8/ROI -12.5%）。整数离散值 5→6 是尖崖；必须锁 6 并重点看 A/B 中是否误杀簇=6 的新大赢家。
  - `window_direction`：逐窗保留集相对基线均未变差（w0 +3.64pt / w1 +14.83pt / w2 +46.69pt / w3 +9.63pt / w4 无 DROP），4 个含 DROP 窗 DROP 均负；但 w1 保留集内含 Repeat(34.81%)，近期 KEEP 仅 8 回合且中位 -1.57%。
  - `collinearity`：与 P1 lbc 重叠 6/8（lbc 已覆盖 6 个），在 lbc 之上增量仅 2 回合 / 净约 +0.001B（汤圆 -34.51 与 Repeat +34.81 相互抵消）；与既有 mm_micro_bundle_streak / mm_multi_wallet_bundle / mm_thin_main_blocks 语义相邻但键不同（组合使用时需在 A/B 审计 sole/增量）。
  - `a2_independence`：A1 收紧臂；与 A2 放宽方向独立；不共享既有臂键。
- **交易论点**：谁买=同一区块内 ≥6 个钱包同时首次买入的组织化批量钱包（做市/捆绑团伙）；买盘以同块集群形式出现。；谁卖=该捆绑簇在拉高后集中派发；簇外没有足够自然买家接力。；为什么亏=≥6 钱包同块首买是强组织化痕迹，筹码集中在单一簇；簇一旦开始出货，同块集中砸盘造成快速下跌。；为什么可事前识别=10s 活动窗内同块首买簇规模由 fire 前已发生 tick 计算（bundleClusterSize），as-of 现算，无前视。；失效边界=两个大赢家簇规模恰为 5（距阈值 1 钱包）；若真实造势盘由 6+ 钱包同块集体建仓后继续拉，会被误拦。；共线=与 P1 lbc 高度重叠（6/8），在 lbc 之上增量小；与既有捆绑类臂语义相邻。；拟落形式=显式激活臂（policy factorCheckArmActivate 末位）；单因子单阈值；缺失 fail-open；零新 FA 键。

## 5. Backlog 与 rejected 摘要（完整 274 键见 JSON factorReview/improvementIdeas）

### Backlog（有统计但未进正式候选）

| 键 | 侧/阈值 | 关键统计 | 原因 |
|---|---|---|---|
| bundledAvgTradeBnb300 | high 0.2109 | DROP n=12 ROI -11.81% vs KEEP n=18 ROI 53.14% / Δ25.98pt / recent Δ15.08pt / wNeg 4/4 / big 0 | DROP 12 回合 ROI -11.81% vs KEEP 18/+53.14%，ΔROI+25.98pt/近期+15.08pt/4/4 窗负；但阈值 0.2109 距 top3 大赢家 中式英语(0.2104, ROI204.4%) 仅 0.0005、距 top2 我羊你啊(0.2071, ROI223.59%) 仅 0.0038 —— 极端 cliff；且与 P4 bundledEffBuyers300 重叠 10/12 → 列 backlog/拒作独立候选。 |
| tradedBlkCountSinceFirstBigBuy05 | low 6 | DROP n=12 ROI -12.61% vs KEEP n=18 ROI 53.67% / Δ26.51pt / recent Δ18.07pt / wNeg 3/4 / big 0 | ΔROI+26.51pt/近期+18.07pt/3/4 窗；与 P3 span<=6 高度共线（重叠 11/12）；区别=本键覆盖 100% 但会拦掉 OASER(tradedBlk=1 但 ROI +41.65%)，span 版因 null fail-open 保留该正收益；作为 P3 替代列 backlog。 |
| launchMinVsFloorPct | low 7.45 | DROP n=7 ROI -18.05% vs KEEP n=23 ROI 40.92% / Δ13.76pt / recent Δ4.55pt / wNeg 4/4 / big 0 | low@7.45 统计方向为正（DROP n=7 ROI=-18.05% vs KEEP n=23 ROI=40.92%；ΔROI +13.76pt；近期 ΔROI +4.55pt；wNeg 4/4；top5/big 0），但未进入本轮 5 个正式候选（机制优先级/共线/阈值稳健性/薄样本审查未通过），列 backlog 留档。 |
| reboundFromLow5sPct | high 62.08 | DROP n=11 ROI -20% vs KEEP n=19 ROI 54.46% / Δ27.3pt / recent Δ11.31pt / wNeg 4/4 / big 0 | ΔROI+27.3pt/近期+11.31pt/4/4 窗 DROP 负/DROP 11 回合 0% 胜率/全大赢家保留；但阈值 62.08 距 top1 大赢家 FLAPPY(rebound=61.16, ROI259.59%/+0.519B) 仅 0.92pt，阈值降到 60 即掉 top1；与 P2 chg10 重叠 7/9、与 max5sRise 重叠 11/13 → 列 backlog 作 P2 替代/后手，不建议本轮与 P2 同落。 |
| tailBuyBnb6s | high 2.6578 | DROP n=7 ROI -24.45% vs KEEP n=23 ROI 42.87% / Δ15.71pt / recent Δ14.05pt / wNeg 4/4 / big 0 | 高侧 ΔROI+15.71pt/近期+14.05pt/4/4 窗 DROP 负/DROP 7 回合 0% 胜率/top5 0/big 0；但同键已被既有臂 mm_tail_quiet（低侧 ≤0.99 ∧ prevTickGapBlocks≥5）占用（反向尾，需审中间段与两尾叠加），且阈值 2.6578 距 top1 FLAPPY(2.5805) 仅 0.077B → backlog/不重复同键。 |
| buyVolumeBnbSinceFirstBigBuy05 | low 2.26 | DROP n=9 ROI -11.7% vs KEEP n=21 ROI 43.81% / Δ16.65pt / recent Δ11.36pt / wNeg 3/4 / big 0 | ΔROI+16.65pt/近期+11.36pt/3/4 窗；同 SinceFirstBigBuy05 族，与 P3 span / tradedBlkCount 重叠，近期 DROP 仅 3 回合 → backlog。 |
| launchEqualClusterBnb | high 0.2296 | DROP n=11 ROI -13.4% vs KEEP n=19 ROI 50.65% / Δ23.49pt / recent Δ7.36pt / wNeg 3/4 / big 0 | 优先度待定：ΔROI+23.49pt/近期+7.36pt/3/4 窗 DROP 负/top5 0/big 0，但上轮 loop-20261220-1130Z PF-reg-145 在旧 T424b 107 回合基线上因「近期 ΔROI -0.17pt≤0」被拒；新基线 recent 仅 2 个 DROP(均亏 -28.36%，w0 0 DROP)且与 P1 lbc 重叠 8/11、P1 之上近期增量 0 → 列 backlog，待 P1 A/B 后评估增量。 |
| firstBlockBuyTotalBnb | low 0.294 | DROP n=9 ROI -15.1% vs KEEP n=21 ROI 45.27% / Δ18.11pt / recent Δ9.65pt / wNeg 4/4 / big 0 | ΔROI+18.11pt/近期+9.65pt/4/4 窗/DROP 9 回合近全负(仅 AI +1.49%)/top5 0/big 0；但阈值 0.294 距 top4 大赢家 BOME(firstBlockBuyTotal=0.2989, ROI189.57%) 仅 0.0049B（阈值 0.3 时 DROP ROI 转正 +2.5%、big1）→ 极端 cliff；上轮 backlog；列 backlog 等更稳健线（如首块占比族）。 |
| actNetBnb | high 2.8609 | DROP n=8 ROI -11.46% vs KEEP n=22 ROI 41.21% / Δ14.05pt / recent Δ9.89pt / wNeg 4/4 / big 0 | ΔROI+16.26pt/4/4 窗；与既有臂 mm_reg_act15s_overheated(actTotalBnb15s>=3.9669) 同属「临近买点量能过热度」高相关（重叠 9/12）；近期 DROP ROI -5.4% 若胜率 60% 靠正收益段被高估；同键族不重复 → backlog。 |
| tradedBlkChg5Pct | high 42.06 | DROP n=10 ROI -12.42% vs KEEP n=20 ROI 46.95% / Δ19.79pt / recent Δ7.64pt / wNeg 4/5 / big 0 | ΔROI+19.79pt/4/5 窗但近期 DROP ROI -2.24%（胜率 30%）近期较弱；与既有 mm_fast_block_pull(tradedBlkChg10Pct>=50) 及 T395 块涨幅类（partly 否定）相关 → backlog。 |
| firstBlockBuySupplyPct | low 3.5216 | DROP n=8 ROI -15.98% vs KEEP n=22 ROI 42.85% / Δ15.69pt / recent Δ9.65pt / wNeg 4/4 / big 0 | ΔROI+15.69pt/近期+9.65pt/4/4 窗；但该键是普通做市触发判据 <25 的子句（低侧收紧会改识别分类，属 criterion_change 且易与首块总额族共线），近期 DROP 与 firstBlockBuyTotal 几乎同集（3r -20.5%），ledger caution mentions=44 → backlog。 |
| graduationProgress | low 0.13578 | DROP n=7 ROI -1.4% vs KEEP n=23 ROI 35.85% / Δ8.69pt / recent Δ12.36pt / wNeg 2/5 / big 0 | ΔROI+10.62pt/近期+12.36pt 但 wNeg 3/5（w2/w4 DROP 正）且 fourmeme=市值/72锚、flap/gang=资金口径跨平台阈值语义不同；DROP 8 含 3 胜；ledger caution mentions=7 → backlog。 |
| tinyBuySharePct60s | low 5.26 | DROP n=7 ROI -10.78% vs KEEP n=23 ROI 38.71% / Δ11.55pt / recent Δ11.1pt / wNeg 3/4 / big 0 | ΔROI+11.55pt/近期+11.1pt/3/4 窗；但阈值 5.26 距 top1 大赢家 FLAPPY(tinyShare=5.56) 仅 0.30pt（阈值 6 时 DROP 含 FLAPPY、ROI 转 +23%/big1）→ 极端 cliff；backlog。 |
| bundleClusterHoldCircPct | high 38.4 | DROP n=5 ROI -13.57% vs KEEP n=25 ROI 35.31% / Δ8.15pt / recent Δ12.89pt / wNeg 2/3 / big 0 | ΔROI+8.15pt/近期+12.89pt 但 windowsDropNegative 2/3、DROP 仅 5 回合、ledger caution mentions=18；与 maxBlockBuyCircPct 完全同集；backlog。 |
| maxBlockBuyCircPct | high 38.4 | DROP n=5 ROI -13.57% vs KEEP n=25 ROI 35.31% / Δ8.15pt / recent Δ12.89pt / wNeg 2/3 / big 0 | ΔROI+8.15pt/近期+12.89pt 但 windowsDropNegative 2/3、DROP 仅 5 回合；与 bundleClusterHoldCircPct 同集；backlog。 |
| chg5Pct | high 61.84 | DROP n=7 ROI -18.58% vs KEEP n=23 ROI 41.08% / Δ13.92pt / recent Δ8.71pt / wNeg 5/5 / big 0 | high@61.84 统计方向为正（DROP n=7 ROI=-18.58% vs KEEP n=23 ROI=41.08%；ΔROI +13.92pt；近期 ΔROI +8.71pt；wNeg 5/5；top5/big 0），但未进入本轮 5 个正式候选（机制优先级/共线/阈值稳健性/薄样本审查未通过），列 backlog 留档；ledger.caution=true mentions=37。 |
| tailBuyBnb4s | high 2.3181 | DROP n=7 ROI -18.58% vs KEEP n=23 ROI 41.08% / Δ13.92pt / recent Δ8.71pt / wNeg 5/5 / big 0 | ΔROI+13.92pt/近期+8.71pt/5/5 窗 DROP 负/DROP 7 回合 0% 胜率/top5 0/big 0；但阈值 2.3181 距 top2 大赢家 我羊你啊(tail4=2.2357, ROI223.59%) 仅 0.082B，阈值降即掉大赢家；与 P2 chg10 重叠 5/7、近期 DROP 仅 2 回合 → backlog。 |
| gmgnUserPct | low 36.08 | DROP n=5 ROI -16.27% vs KEEP n=25 ROI 35.85% / Δ8.69pt / recent Δ10.53pt / wNeg 3/3 / big 0 | ΔROI+8.69pt(<10pt)/近期+10.53pt/3/3 窗；DROP 仅 5 回合(<minDropRounds 6)，阈值 36.08 距 39.89(币安火种 39.89) 3.81；样本过薄 → backlog。 |
| riseSpeed | high 1047.7312438410897 | DROP n=6 ROI -19.61% vs KEEP n=24 ROI 38.85% / Δ11.69pt / recent Δ8.71pt / wNeg 4/4 / big 0 | high@1047.7312438410897 统计方向为正（DROP n=6 ROI=-19.61% vs KEEP n=24 ROI=38.85%；ΔROI +11.69pt；近期 ΔROI +8.71pt；wNeg 4/4；top5/big 0），但未进入本轮 5 个正式候选（机制优先级/共线/阈值稳健性/薄样本审查未通过），列 backlog 留档；ledger.caution=true mentions=15。 |
| launchFirstSecondBuyBnb | low 0.3 | DROP n=5 ROI -16.78% vs KEEP n=25 ROI 35.95% / Δ8.79pt / recent Δ9.65pt / wNeg 4/4 / big 0 | ΔROI+8.79pt/近期+9.65pt/4/4 窗；与 firstBlockBuyTotal/firstBlockBuySupply 近窗同集（首波买盘薄族），Δ<10pt 且无独立机制；backlog。 |
| actBuyBnb | high 3.1647017472753034 | DROP n=6 ROI -17.63% vs KEEP n=24 ROI 38.36% / Δ11.2pt / recent Δ7.38pt / wNeg 4/4 / big 0 | high@3.1647017472753034 统计方向为正（DROP n=6 ROI=-17.63% vs KEEP n=24 ROI=38.36%；ΔROI +11.2pt；近期 ΔROI +7.38pt；wNeg 4/4；top5/big 0），但未进入本轮 5 个正式候选（机制优先级/共线/阈值稳健性/薄样本审查未通过），列 backlog 留档；ledger.caution=true mentions=11。 |
| holderTrendCV | high 0.54697 | DROP n=5 ROI -11.99% vs KEEP n=25 ROI 34.99% / Δ7.83pt / recent Δ7.88pt / wNeg 3/3 / big 0 | ΔROI+10.17pt/3/3 窗/近期+7.88pt；阈值 0.54697 落在密集点 [0.5450,0.5470,0.5500] 无天然空档，且近期 DROP 仅 3 回合；backlog。 |
| postSweepMedBlockBuyBnb | high 0.395 | DROP n=7 ROI -8.19% vs KEEP n=23 ROI 37.92% / Δ10.76pt / recent Δ2.1pt / wNeg 4/5 / big 0 | high@0.395 统计方向为正（DROP n=7 ROI=-8.19% vs KEEP n=17 ROI=48.44%；ΔROI +21.28pt；近期 ΔROI +0.81pt；wNeg 4/5；top5/big 0），但未进入本轮 5 个正式候选（机制优先级/共线/阈值稳健性/薄样本审查未通过），列 backlog 留档。 |
| holderRecent4BlockNetChange | low 4 | DROP n=4 ROI -27.93% vs KEEP n=26 ROI 35.64% / Δ8.48pt / recent Δ7.13pt / wNeg 4/4 / big 0 | ΔROI+8.48pt/4/4 窗/近期+7.13pt；与既有 mm_holder_recent4_weak(holderTrendRecent4RiseCount<3)/早买 mm_holder_recent4_no_growth 同族，近期仅 2 DROP；backlog。 |
| holderTrendSlopeExSniper | high 0.18857142857142856 | DROP n=7 ROI -9.31% vs KEEP n=23 ROI 38.26% / Δ11.1pt / recent Δ6.04pt / wNeg 3/4 / big 0 | high@0.18857142857142856 统计方向为正（DROP n=7 ROI=-9.31% vs KEEP n=23 ROI=38.26%；ΔROI +11.1pt；近期 ΔROI +6.04pt；wNeg 3/4；top5/big 0），但未进入本轮 5 个正式候选（机制优先级/共线/阈值稳健性/薄样本审查未通过），列 backlog 留档。 |
| firstBlockBuyMaxWalletBnb | low 0.1669 | DROP n=6 ROI -16.79% vs KEEP n=24 ROI 38.15% / Δ10.99pt / recent Δ4.99pt / wNeg 4/4 / big 0 | ΔROI+10.99pt/近期+4.99pt/4/4 窗/DROP 6 回合 0% 胜率；与既有 mm_thin_main_blocks（launchBundleWaveMaxWalletBnb≤0.17×≥8钱包）语义相邻且近期仅 2 DROP → backlog。 |
| sybilClusterHolderCircPct | high 15.8 | DROP n=8 ROI -13.83% vs KEEP n=22 ROI 42.07% / Δ14.91pt / recent Δ2.6pt / wNeg 3/4 / big 0 | high@15.8 统计方向为正（DROP n=8 ROI=-13.83% vs KEEP n=22 ROI=42.07%；ΔROI +14.91pt；近期 ΔROI +2.6pt；wNeg 3/4；top5/big 0），但未进入本轮 5 个正式候选（机制优先级/共线/阈值稳健性/薄样本审查未通过），列 backlog 留档。 |
| evenClusterHoldCircPct | high 24.1 | DROP n=8 ROI -7.22% vs KEEP n=22 ROI 39.66% / Δ12.5pt / recent Δ1.34pt / wNeg 3/4 / big 0 | high@24.1 统计方向为正（DROP n=8 ROI=-7.22% vs KEEP n=22 ROI=39.66%；ΔROI +12.5pt；近期 ΔROI +1.34pt；wNeg 3/4；top5/big 0），但未进入本轮 5 个正式候选（机制优先级/共线/阈值稳健性/薄样本审查未通过），列 backlog 留档；ledger.caution=true mentions=7。 |

### Rejected 高亮（右尾误伤 / 同键重复 / 台账否证 / 阈值 cliff / 低覆盖）

- `bundleClusterSharePct`：high@25.9 Δ+54.96pt 但 bigWinnerDrop=1/top5Drop=1（掉 FLAPPY 259.59%）→ 右尾否证
- `max5sRisePct`：high@61.59 Δ+35.56pt 但 T317 续四否证 5s 涨幅拦截 + 距 FLAPPY 0.43pt cliff
- `maxBlockBuyBnb`：high@1.1722 同键 3 激活臂 + T317 续四否证
- `maxBlockRisePct / recentMaxBlockRisePct`：high@25.46 T317/T395 否证块涨幅拦截 + 距 BOME 25.42 0.04pt cliff
- `actTotalBnb15s`：high@3.4602 同键 mm_reg_act15s_overheated(>=3.9669) 已在 policy，重复
- `blkNetBuyRatioPct`：low@50.59 同键 mm_reg_blk_net_buy_weak / mm_heavy_sell_pressure 已在 policy，重复
- `legPostGapBuyBnb / legMaxGapSec`：同键 mm_reg_post_gap_buy_thin 已在 policy，重复
- `bundle4WalletBuyerSharePct / bundle4WalletPerWalletMedianBnb`：同键 mm_multi_wallet_bundle 已在 policy；high@44.44 亦同键
- `actNetBnb`：high@2.8609 与 mm_reg_act15s_overheated 同过热机制高相关 → backlog
- `bundledAvgTradeBnb300`：high@0.2109 Δ+25.98pt 但距 中式英语 0.2104 仅 0.0005 / 我羊你啊 0.2071 仅 0.0038 cliff → backlog
- `firstBlockBuyTotalBnb`：low@0.294 距 BOME 0.2989 仅 0.0049 cliff → backlog
- `tinyBuySharePct60s`：low@5.26 距 FLAPPY 5.56 仅 0.30 cliff → backlog
- `tailBuyBnb4s / tailBuyBnb6s`：high@2.3181/2.6578 与 chg10 追高簇共线且距大赢家 0.082B/0.077B cliff；tailBuyBnb6s 同键已有 mm_tail_quiet → backlog
- `reboundFromLow5sPct`：high@62.08 Δ+27.3pt/0% 胜但距 FLAPPY 61.16 仅 0.92pt cliff、与 chg10 重叠 7/9 → backlog
- `launchEqualClusterBnb`：high@0.2296 上轮因近期退化被拒；新基线近 2 DROP 且与 P1 共线 → backlog
- `SinceFirstBigBuy08 族`：6 键 coverage 43~53% low_coverage + null fail-open 偏差 → no_signal/rejected

## 6. 置换校准与门控简单原则

- scan 置换：permutations=300、permutationTopN=10、seed=1；仅 top10 candidates 有候选级 p：launchBundleClusterSharePct 25.2 p=0.01、25.4 p=0.0066、25.9 p=0.0199、26.3 p=0.0166、27.2 p=0.0133、27.5 p=0.0233、27.6 p=0.01；bundleClusterSharePct 29.4 p=0.0199、29.6 p=0.0066、30.5 p=0.0266。其余阈值/键无 p（candidatesTruncated=true；候选级置换未做全族 max-stat 校准）→ 均为 in-sample 线索，必须 skeptic + 全局五窗 A/B。
- 门控简单原则：5 个正式候选全部为显式激活臂；4 条单因子单阈值 + 1 条主因子+同机制证据门（P4）；无条件 OR 复合臂、无多理由打包、不写进触发腿、零新 FA 键、缺失 fail-open；独立条件各自成臂。
- A2 独立性：A1 五键与 gate-injury 25 臂键域无交集；A2 放宽/拆门既有臂不影响 A1 条件；A/B 对照基线须记录 A2 开关状态。

## 7. 总结

market_maker_regular_pit 新五窗基线 PT286/FP144：30 回合 12 胜 40.00% / ROI 27.16% / +1.6296B（近期 w0/w1 12 回合 41.67% / ROI 8.45% / +0.2028B；剔 BOME 后 11 回合 ROI -8.01%）。高度右尾依赖：5 个 ≥100% 大赢家合计 +2.1078B（占净额 129.3%），非 big 25 回合 ROI -9.56%；全部 30 回合为 T1（无 T2+）。全因子覆盖：346 因子键 = 274 scanned + 72 excluded（constant 54 / observation 14 / excluded 4）；eligible 187；factorReview 全 274 键逐键留档（candidate 5 / backlog 28 / rejected 131 / no_signal 110）。5 个正式候选（全部显式激活臂、单因子/1 主条件+1 证据门、零新 FA 键、缺失 fail-open、bigWinnerDrop=0/top5Drop=0）：①mm_reg_launch_bundle_cluster_dom（launchBundleClusterSharePct>=25.2，DROP 18/ROI -9.61% vs KEEP 12/+82.31%，Δ+55.15pt，recent Δ+103.74pt，permP=0.01，缩量 60%/近期 83%，阈值距大赢家 0.5pt）；②mm_reg_chg10_surge_overheated（chg10Pct>=84.47，DROP 9/-18.11% vs KEEP 21/+46.56%，Δ+19.40pt，recent Δ+10.27pt，4/4 窗负，阈值空档 79.59~84.47 宽 4.88pt，但台账 T317 续四 max5sRise 否证相关性须 skeptic 审）；③mm_reg_short_block_span_since_bigbuy（minMaxBlockSpanSinceFirstBigBuy05<=6，DROP 12/-16.63% vs KEEP 17/+57.22%（非空）/effective KEEP 18/+56.36%，Δ+30.06pt/effective+29.20pt，recent Δ+18.07pt，4/4 窗负，null 1 回合 OASER+41.65% fail-open 保留，阈值<=7 即掉大赢家 币安火种）；④mm_reg_effective_buyers_thin（bundledEffBuyers300<=14 ∧ buyCount60s>=1 证据门，DROP 12/-11.35% vs KEEP 18/+52.83%，Δ+25.67pt，recent Δ+13.69pt，4/4 窗 DROP 负，阈值距 我羊你啊(15) 1 实体，近期 w0 保留子集 -0.68pt）；⑤mm_reg_large_first_buy_cluster（bundleClusterSize>=6，DROP 8/-12.53% vs KEEP 22/+41.59%，Δ+14.43pt，recent Δ+7.22pt，4/4 窗负，阈值紧贴 BOME/币安火种（均为 5））。improvementIdeas 共 288 条（no_signal 110 / rejected 140 / candidate 5 / backlog 33）；所有候选只作 in-sample 线索，须 skeptic pre_ab + 全局五窗 A/B。

### 结论
- 近期优先：P1/P2/P3/P5 的保留集逐窗 ROI 均不低于基线（P1 w0 无 KEEP、w1 +93.7pt；P2 w0 +9.01 / w1 +12.48；P3 w0 +3.64 / w1 +46.0；P5 w0 +3.64 / w1 +14.83）；P4 全窗 4/4 窗 DROP 为负但近期 w0 保留集略差 -0.68pt、近期 DROP 胜率 50%，风险最高但全窗 ΔROI 最大之一。
- 全部候选样本薄（n=30 / recent 12）、右尾依赖、多个阈值紧贴大赢家；must disclose 且交 skeptic/A/B 裁决。
- 阻塞：无。未改代码/库/git；未删除任何实验行。
