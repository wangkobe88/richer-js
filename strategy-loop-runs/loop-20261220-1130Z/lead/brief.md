# Lead 阶段简报 — loop-20261220-1130Z（预检阶段）

- **阶段**：preflight 完成；下一步进入阶段 A 五窗基线（尚未开始跑批）。
- **runId / 模式 / 入口**：`loop-20261220-1130Z` / `propose`（只分析/提案，不实施部署）/ `entry=both`。
- **窗口**：anchor=`2026-12-20T01:30:00Z`，固定五窗 48h（UTC）：
  - w0 `12-18T01:30Z ~ 12-20T01:30Z`（最优先）
  - w1 `12-16T01:30Z ~ 12-18T01:30Z`
  - w2 `12-14T01:30Z ~ 12-16T01:30Z`
  - w3 `12-12T01:30Z ~ 12-14T01:30Z`
  - w4 `12-10T01:30Z ~ 12-12T01:30Z`
- **代码与版本**：本地 `HEAD=origin/main=dd5c0f2f`（干净）；远端 182 无运行中 backtest；隔离工作树 `/home/ubuntu/richer-js-loop-1130` `HEAD=dd5c0f2f`；版本 `PT282 / FP141 / SPT6 / 主包 trading-standard-v1 v175`；模板实验 `d1c64cab-3139-465f-9b65-6a97204369ee`（8 类激活：normal、high_hold_retail、mm_early_confirm、market_maker_late_pit、market_maker_rhythm_pit、market_maker_regular_pit、mm_early_organic_momentum、high_momentum_cool_turnover）。
- **状态文件**：`plan.json`、`state.json` 已生成，`lead/status.json` 已写初始占位（`currentStage=preflight`，`goalMetrics` 为 pending_baseline 占位，待基线完成后回填真实数字）。
- **上轮背景（仅供参照，不作本轮结论）**：P-20261220-3 已落定（PT282，移除 organic policy 误继承 `mm_early_low_exact_sell`）；当时实测 w0 ROI 仅 2.00%（98 回合 / 30.61%），recent 8.09%，overall 18.57%；w0 仍低于 10% 目标、距理想 20% 差距大；cardQuota 下一阶段策略仍待五窗引擎 A/B 验证。本轮需在 PT282/FP141/v175 上重新跑基线，不能复用 PT281 的旧基线与旧数字。

## 下一步派发计划（写于 `lead/status.json.nextDispatches`，主会话统一调度）

1. **high · 阶段 A**：`loop-backtest-runner` 在 dd5c0f2f 新工作树克隆模板 8 类激活并跑五窗基线 + `analyze-windows.cjs all`，产出 `baseline-run.json` / `analysis.json`；闸门：HEAD 硬断言、树内版本打印断言（PT282/FP141/SPT6/v175）、完整性四条全 0、reconcile 四项为 0。
2. **high · 阶段 B（基线完成后并行）**：
   - `loop-golden-dog-analyst`（w0、w1，minGain=500，剔除 wash/high_mcap_wash/pump_dump，deep=true）→ `findings/golden-dog.json` + deep-dive + block/shapes；
   - `loop-pointtype-analyst`（weakPointTypes + 全因子覆盖扫描：`factorScanCoverage`/`factorReview[]`/`excludedFactors[]`/`improvementIdeas[]` 必填）→ `findings/pointtype-<type>.json`；
   - 按需 `loop-sell-analyst`（配置开启 + 上轮卖侧右尾截断根因）→ `findings/sell.json`；
   - 按需 `loop-market-regime-analyst`（若 w0 异常偏弱/多窗为负）→ `findings/market-regime.json`。
3. **阶段 C**：主会话合并候选建档 → `loop-onchain-skeptic` pre_ab（`approve_for_ab` 方可进入实现；`recent_window_regression` 一票否决）。
4. **阶段 D**：`loop-lead` 收尾汇总 `report.md`、`improvement-points.md`、`next-strategy.md`（按 pointType 卡牌额度）与提案卡、更新 backlog/playbook 经验、回填 `lead/status.json` 的 goalMetrics/瓶颈/nextStrategy。

## 待 Boss 裁定

- 本轮暂无阻塞性裁定项；若候选进入 A/B 或需落定，主会话/Boss 闸门再确认。

---

# 阶段 1 基线（2026-12-20T11:43Z）

## 核心结果（w0 最前）

代码提交 `dd5c0f2f`（`PT282 / FP141 / SPT6 / 主包 trading-standard-v1 v175`）；五窗 5/5 回测 `status=ok`，完整性四条全 0（errorCount / writeFailCount / gateExceptionCount / buySignalUnmatched），`bannerOk=true`、`statsWritten=true`，对账 `mismatchTokens=0 / officialErrors=0 / maxOfficialDiff=0 / unmatchedRounds=0`。

| 窗口 | 起止（UTC） | 回合 | 胜率 | ROI | 净额 BNB（成本） |
|---|---|---:|---:|---:|---:|
| **w0** | 12-18 01:30 ~ 12-20 01:30 | 98 | 30.61% | **+2.00%** | +0.3919（19.6） |
| w1 | 12-16 01:30 ~ 12-18 01:30 | 101 | 38.61% | +14.00% | +2.8287（20.2） |
| **recent (w0+w1)** | — | **199** | **34.67%** | **+8.09%** | **+3.2206（39.8）** |
| w2 | 12-14 01:30 ~ 12-16 01:30 | 155 | 46.45% | +23.44% | +7.2675（31.0） |
| w3 | 12-12 01:30 ~ 12-14 01:30 | 125 | 40.00% | +16.63% | +4.1586（25.0） |
| w4 | 12-10 01:30 ~ 12-12 01:30 | 109 | 41.28% | +32.99% | +7.1928（21.8） |
| 总体 | 五窗合计 | 588 | 40.14% | +18.57% | +21.8395（117.6） |

- **目标达成度**：w0 ROI 2.00%，距 10% 目标差 **8.0pt**、距理想 20% 差 **18.0pt**；recent(w0+w1) 8.09% 也低于 10%。**未达目标，且尚未到瓶颈**（候选扫描与金狗归因还没做，未排除任何可执行方向）。
- 单窗特征：w0 的 avgWinRoiPct 仅 53.26%（w1 67.09 / w2 75.10 / w4 106.03），中位 ROI -11.1%，说明近期不仅胜率低、赢单高度也被压缩；w2~w4 同口径显著为正，问题主体是近期弱类型退化。
- 漏斗：w0 809 买信号→98 成交；w1 1040→101；w2 1553→155；w3 1147→125；w4 1078→109。
- 右尾集中度：top5 盈利 +3.7581 BNB / 占总盈亏 17.21%；bigWinnerCount=64。

## 分 pointType（近期弱优先，recent = w0+w1）

| 类型 | 全窗 n / 胜率 / ROI（净额） | recent n / 胜率 / ROI（净额） | 各窗 ROI w0 / w1 / w2 / w3 / w4 | 健康 |
|---|---|---|---|---|
| market_maker_late_pit | 26 / 50.00% / 38.72%（+2.0132） | 7 / 14.29% / **-5.00%**（-0.0701） | -23.51 / +19.66 / +46.11 / +81.80 / +21.83 | ⚠ weak（近期 n 薄） |
| mm_early_confirm | 157 / 32.48% / 16.78%（+5.2701） | 51 / 23.53% / **-4.96%**（-0.5056） | **-9.34** / +0.83 / +40.20 / +14.29 / +35.69 | ⚠ weak（w0 最大亏损源） |
| high_hold_retail | 141 / 46.10% / 15.73%（+4.4364） | 39 / 38.46% / **-1.40%**（-0.1092） | -3.79 / +0.45 / +7.57 / +19.99 / +35.69 | ⚠ weak |
| market_maker_regular_pit | 107 / 31.78% / 9.85%（+2.1068） | 39 / 25.64% / **+1.44%**（+0.1119） | -3.76 / +6.37 / +16.08 / +13.51 / +13.60 | ⚠ weak（全窗 ROI<15） |
| market_maker_rhythm_pit | 7 / 42.86% / 33.46%（+0.4684） | 3 / 33.33% / +2.94%（+0.0177） | -19.52 / +47.87 / +136.70 / -24.01 / — | 样本薄，不列 weak |
| high_momentum_cool_turnover（B） | 33 / 51.52% / 30.63%（+2.0219） | 7 / 57.14% / +21.60%（+0.3024） | +24.84 / +17.29 / +22.31 / +26.09 / +59.03 | 健康 |
| mm_early_organic_momentum（A） | 117 / 45.30% / 23.60%（+5.5227） | 53 / 49.06% / +32.77%（+3.4734） | +27.68 / +36.67 / +14.51 / -3.58 / +33.92 | 健康（w0 主要正贡献） |

- **w0 亏损归因方向**：mm_early_confirm（w0 -0.5419 BNB）、late_pit（-0.1880）、regular（-0.1430）、HHR（-0.1289）；w0 正贡献由 A organic（+1.2731）与 B cool turnover（+0.1987）撑住。
- 全因子扫描已就绪（`analysis.json.factorScan.perType`）：weak 4 类型 scannedKeys 295~320 键 + excludedFactors 42~53 键，`factorSummaries` 逐键双向最优阈值覆盖全量，`candidatesTruncated=true`（仅列 top 25，总计 215~2114 条候选）——pointtype-analyst 必须逐键审计并完整枚举 improvementIdeas，不得只看 top 25。
- 新类型提醒：B cool turnover 近期 n 仅 7（w0 n=4），A organic 五窗强度高；两者可持续性与额度判断留待候选/收尾阶段。

## 下一步派发（已写入 `lead/status.json.nextDispatches`）

1. **high · loop-golden-dog-analyst**（与 pointtype 并行）：w0、w1 金狗漏买扫描（minGain=500，剔 wash/high_mcap_wash/pump_dump，deep=true）→ `findings/golden-dog.json` + `golden-dog-deep-dive.md` + `golden-block-{w0,w1}.json` + `golden-shapes-{w0,w1}.json`；必交 blockingArmAssessments / shapeProfiles / newShapes，金狗须报 entryVsAthPct、peakRelEntrySec、mfePct、exitLeg、postExitToPeakSec。
2. **high · loop-pointtype-analyst × 4**（弱类型全因子审计）：`market_maker_late_pit`、`mm_early_confirm`、`high_hold_retail`、`market_maker_regular_pit` → `findings/pointtype-<type>.json`；必须含 `factorScanCoverage`、`factorReview[]`（逐键）、`excludedFactors[]`、`improvementIdeas[]`（完整枚举 candidate/backlog/rejected/needs_evidence）。
3. **normal · loop-sell-analyst**：配置 sellAnalyst.enabled=true + 上轮卖侧右尾截断根因（w0 赢单 avgWinRoiPct 仅 53~89%）→ `findings/sell.json`。
4. **normal · loop-market-regime-analyst**：w0（2.00%）相对 w1/w2/w4 明显偏弱 → 宏观/regime 归因与可比性提醒（只归因不产候选）→ `findings/market-regime.json`。
5. 后续闸门（依赖上列产物）：候选合并建档 → `loop-onchain-skeptic` pre_ab（approve_for_ab 方可实现；recent_window_regression 一票否决）→ propose 收尾（report.md / improvement-points.md / next-strategy.md 按 pointType 卡牌额度）。

## 待 Boss 裁定

- 阶段 1 无阻塞性裁定项。w0 未达 10% 目标，Lead 已按规则安排阶段 B 继续迭代，不以 w2~w4 好数字掩盖 w0。

---

# 阶段 2A 宏观归因（2026-12-20T12:08Z）

w0 浅盘（新币 225/h、流买 64、big100=4），organic 仍 +27.68%；弱类型因赢单压缩非退潮，旧窗不可直比。文件 findings/market-regime.json（0 候选）。

# 阶段 2B pointType 全因子审计（2026-12-20T12:08Z）

4 弱类型全因子审计完（思路 157/286/305/282）：候选 5——HHR 2（buyCountRatioPct≤56.71、actTotalBnb90s≥6.7491 拒）、regular 3（blkNetBuyRatioPct≤50.59、actTotalBnb15s≥3.9669、legPostGapBuyBnb≤0.594 证据门）；late_pit/early 0；样本内、缩量 45~64%。文件 findings/pointtype-*.json×4。

# 阶段 2C 卖侧诊断（2026-12-20T12:08Z）

sellFly 126/错卖 35/回吐 55；holdEnd −4.44B 不支持放宽 profitLock。候选 SELL-1：bundlePumpExit 豁免 famous_hold，9 回合 9/9 Δ+0.8115B（recent +0.2678B，样本薄）；analyze-sell.cjs 4 缺陷待立。文件 findings/sell.json。

# 阶段 2D 金狗漏买分析（2026-12-20T12:10Z）

金狗 139（A31/B69/D3 39）；PT282 6 只 B→A；B 桶 primary 全 fp 门，TOP 误伤 HHR/做市臂，33 臂全 keep；6 形态均不立项；A 桶 31 只 21 胜/67.74%/+66.76%，新放行 6 只 +102.17%；两票重试成功。

# 阶段 2E 候选合并与提案建档（2026-12-20T12:12Z）

6 提案：HHR P1/P2（Δ+3.15/4.58pt，P2 bigWinner1）；regular P3~5（Δ+6.63/11.78/5.17pt，P4 缩量64%，P5 二梯队）；SELL P6 bundlePumpExit 豁 famous（9回合+0.8115B薄）。skeptic 审查中。

---

# 阶段 2E/2F 重新汇报（按 2026-12-20 用户修改要求；2026-12-20T12:37:07.887Z）

- 2E/2F 大报告新增：每个提案逐项解释 **因子含义**、**改法含义**、**skeptic 完整理由**（不只结论）；宏观归因表格补充（新币数量/cohort/流量/收益分位/死亡率）+ w0 分类型盈亏拆解；4 个 pointType 各一张**因子过滤策略备选表**。
- 按用户新哲学（只挡完全无法解释的数据趋势；薄样本/未做置换/缩量只作风险披露；可解释弱腿门控先 A/B、误伤再撤）重审 6 提案：P1/P2/P3/P4/P6 → approve_for_ab；P5 → revise（唯一原因是证据门 legGapSec>0 技术漏洞，非样本薄）。
- 产出：report.md / improvement-points.md/json / next-strategy.md / proposals/*.md；完整表格见 report.md。

---

# 阶段 3 五窗 A/B 与落定（2026-12-20T13:43:49.277Z）

- C0 对照 8b3e1573（PT282/FP142）588/40.14%/18.57%/+21.8395B。五轮 A/B（全完整性 0）：P1 19.84% +1.27pt 5/5 recent+0.87 → 落定；P2 19.68% +1.11pt 4/5 recent+1.14，毕业误伤 QI 1 → hold_for_user；P3 20.50% +1.93pt 5/5 recent+1.53 → 落定；P4 21.04% +2.47pt 5/5 recent+1.59（bigWinner 筷子非毕业）→ 落定；P5 19.18% +0.61pt → reject。
- 落定：main 集成 P1+P3+P4（PT283/FP142）；主包 v175 零部署；实盘未重启，上线哪些由 Boss 决策。
- 新增：金狗误伤分析 + G-P-1/2/3 数据验证提案；被提案 pointType 交易理念/数据章节；提案语义修正（v0.2.11）与每轮 3-5 A/B 规则。

---

# 阶段 4 最终落定与实盘切换（2026-12-20）

- 用户裁定「凡是数据支持的都可以落」→ P2/P5 追加落定，main `13bee8ac`（PT284/FP142）五臂全激活。
- 实盘：旧 `fd24a205` 优雅停止（PID 3683233，DB stopped，锁释放；持仓净0仅微量尘）；新 `25f48868-4d97-4275-8b93-d81ce7c4c352` 启动（PID 3869811 running，PT284/FP142，同钱包/6类/0.001x4/GMGN off，启动日志 0 ERROR）。
