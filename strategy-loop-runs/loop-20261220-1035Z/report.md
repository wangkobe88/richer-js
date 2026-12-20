# strategy-loop 迭代报告 — loop-20261220-1035Z（过拦松绑专项 · P-20261220-3）

## 1. 本次运行

- runId：`loop-20261220-1035Z`；mode：interactive；anchor：`2026-12-20T01:30:00Z`
- 五窗：w0 `2026-12-18T01:30Z~2026-12-20T01:30Z` / w1 `12-16T01:30Z~12-18T01:30Z` / w2 `12-14T01:30Z~12-16T01:30Z` / w3 `12-12T01:30Z~12-14T01:30Z` / w4 `12-10T01:30Z~12-12T01:30Z`
- 基线：复用 T430 五窗（PT281/FP141/v175，主包 trading-standard-v1 v175）：570 回合 / 39.65% / ROI 17.41% / +19.8420B；w0 92 / 30.43% / 0.28%；w1 96 / 35.42% / 9.12%；recent 188 / 32.98% / 4.79%。
- 触发：Boss 2026-12-20「如果确认有一些环节拦截过度，可以基于数据进行松绑；优化 w0 是根本目标，而其中关键是买入金狗」。
- 本次结论：发现并实现一处明确的过拦松绑 **P-20261220-3**（`mm_early_organic_momentum` 误继承 `mm_early_low_exact_sell`），fresh 同树五窗 A/B 已验证通过，等待 post_ab 终审与 Boss 批准落定（**未合并 main、未部署、未重启实盘**）。

## 2. 发现的过拦环节：误继承的早买保护臂

- `mm_early_low_exact_sell`（`exactRoundTripSellSharePct < 20` 拒，FP 因子门臂）是 **T337 只为 `mm_early_confirm` 校准**的早买保护臂（T337 注释与台账均写明现行激活方只有 `mm_early_confirm`）。
- T429 新增 `mm_early_organic_momentum`（做市币-早买·多渠道强动能）与 `high_momentum_cool_turnover` 时，把早买保护臂清单整组复制过去，未按新的强动能类型重新校准，导致 organic 被系统性误拦。
- T430 五窗逐信号扫描（仅本臂 blocked=sole 拦截）：

| pointType | 信号 | 唯一 token | hyp300/信号 | ex-top1 | ex-top2 | 胜率 | 中位 ret300 |
|---|---:|---:|---:|---:|---:|---:|---:|
| **mm_early_organic_momentum** | **34** | **25** | **+0.20** | +0.18 | +0.16 | **65%** | +68.6% |
| mm_early_confirm（本臂目标类型） | 34 | — | −0.03 | −0.06 | −0.07 | 12% | −39.6% |
| high_momentum_cool_turnover | 12 | 11 | +0.08 | +0.02 | −0.03 | 33% | −23.8% |

organic 逐窗 sole：w0 12 信号/9 token +0.20（含 3 只新可召回金狗 SPACE SHEEP/APARTMENT/Djungelskog + 2 只已 A 票额外信号）；w1 8/6 +0.18（3 只新金狗 招财猫/吉祥羊/量子 + psyopcat 额外信号）；w2 8/5 +0.32；w3 2/2 −0.11；w4 4/3 +0.16。token 级 25 票均值 +82.5%、15/25 胜、ex-top2 +52.6%。
同臂在 early_confirm 仍强保护、在 cool_turnover 不稳健，因此**只从 organic policy 移除，其余两类型保留**（单变量、机制可解释、不是普遍松绑）。

## 3. 代码包与实现

- 分支：`loop/loop-20261220-1035Z/P-20261220-3`，commit `5ff977ba`（父提交 main `5cf44538`）；未合并 main；为 182 实验已推 origin（`branchPushedForExperiment:true`）。
- 改动：`src/market-analysis/point-type-router.js` 仅将 `mm_early_organic_momentum.policy.factorCheckArmActivate` 从 9 条减为 8 条（移除 `mm_early_low_exact_sell`），`POINT_TYPE_VERSION PT281→PT282`；测试同步 PT282 版本与臂清单断言；零新 FA 键、主包 v175 零改动、卖侧零改动。
- 单测：`_test_mm_early_low_exact_sell_arm`（13/0）、`_test_t429_momentum_types`（19/0）、`_test_point_type_router`、`_test_fp_arm_add_mix`、`_test_gate_layer`、`_test_mm_regular_type` 全过。

## 4. 五窗 A/B 设计（满足 skeptic pre_ab 两条 condition）

- **fresh 同树对照，未复用 T430 行**：control 在 `5cf44538`（PT281/FP141/v175）跑新建 5 条；treatment 在 `5ff977ba`（PT282/FP141/v175）跑新建 5 条；窗口/激活表/策略包/模板相同。
- 对照臂精确复现 T430：`570 / 39.65% / 17.41%`，逐窗数值逐位一致。
- 完整性：10 条干净实验全部 `RC=0 / ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0 / 买信号未匹配=0`；两臂逐窗 `preFilterSkipped` 与 `faPruned` 完全同值（28283/20626、33784/24066、43441/28011、36382/26060、31891/23217），证明触发/preFilter 零漂移。
- 事故留档：首轮对照 w2/w3 在 10:43:40–52Z 遭遇 Supabase `fetch failed`（w3 ERROR=93、w2 WRITE_FAIL=1），已弃用该两条结果；改由串行重跑的干净克隆 `w2b=2335c78b-d2bb-4920-b1fb-f49166014161`、`w3b=bd51ccd9-eb5d-4a87-b581-ac1603fdf415` 取代。**无效对照行（禁止后续误复用）**：w2 = `c9a0e5d5-1256-4566-8d0d-fe1333dab154`（名 `loop-20261220-1035Z-p3-ctl-w2`）、w3 = `37635a9a-9f5c-4ad7-b6d0-af58d7f2562f`（名 `loop-20261220-1035Z-p3-ctl-w3`）；均已 completed 非运行态，按红线留库未删、未参与任何统计。
- 实验 id：
  - control：w0 `02512262-cec9-4bcc-9850-9500d1761d87`、w1 `9d2766b2-0060-43ee-a114-00e6c83bfce9`、w2 `2335c78b-d2bb-4920-b1fb-f49166014161`、w3 `bd51ccd9-eb5d-4a87-b581-ac1603fdf415`、w4 `75a6b3f9-d4fb-4ac4-81fc-247004aaa98a`
  - treatment：w0 `87be5637-d489-42d4-8597-1ce38926d510`、w1 `d7b6cf3b-8449-43f9-a37f-31a482b84101`、w2 `60579609-e2e3-458d-b7b9-d2c78eb427c2`、w3 `ec4aa1c0-b2c3-4d1f-99a2-03255b73b8f0`、w4 `1ec9b839-7d79-4254-ad87-21c3bac7a871`

## 5. A/B 结果

| 窗 | 对照 ROI / 胜率 / 净额 / 回合 | 处理 ROI / 胜率 / 净额 / 回合 | ΔROI | Δ胜率 | Δ净额 | Δ回合 |
|---|---|---|---:|---:|---:|---:|
| w0 | 0.28% / 30.43% / +0.0513 / 92 | 2.00% / 30.61% / +0.3919 / 98 | +1.72pt | +0.18pt | +0.3406 | +6 |
| w1 | 9.12% / 35.42% / +1.7512 / 96 | 14.00% / 38.61% / +2.8287 / 101 | +4.88pt | +3.19pt | +1.0775 | +5 |
| w2 | 22.27% / 46.05% / +6.7709 / 152 | 23.44% / 46.45% / +7.2675 / 155 | +1.17pt | +0.40pt | +0.4966 | +3 |
| w3 | 17.44% / 40.65% / +4.2901 / 123 | 16.63% / 40.00% / +4.1586 / 125 | **−0.81pt** | −0.65pt | −0.1316 | +2 |
| w4 | 32.61% / 41.12% / +6.9784 / 107 | 32.99% / 41.28% / +7.1928 / 109 | +0.38pt | +0.16pt | +0.2144 | +2 |
| **all** | 17.41% / 39.65% / +19.8420 / 570 | 18.57% / 40.14% / +21.8395 / 588 | **+1.16pt** | +0.49pt | **+1.9975** | +18 |
| **recent** | 4.79% / 32.98% / +1.8025 / 188 | 8.09% / 34.67% / +3.2206 / 199 | **+3.30pt** | +1.69pt | +1.4181 | +11 |

- 4/5 窗改善；`top5Miss=0`、`bigWinnerMiss=0`、0 lost tokens（据此 top10 亦无丢失）；其他 6 个点位类型逐窗逐类型 PnL/回合逐位相同。全部增量来自 `mm_early_organic_momentum`：99→117 回合、+3.5252→+5.5227B、ROI 17.80%→23.60%。skeptic 另指出总买入信号数较对照少约 32 条而成交 +18 票，与「首信号放行后入场、后续重复信号被状态/配额抑制」方向一致，非反证。

### 实际释放（实际成交票，非静态信号）

- 25 只静态 token 全部兑现：**18 只全新票 + 7 只既有 organic 票提前入场**；**0 只票丢失**；增量 +1.9975B = 新票 **+1.8773B** + 既有票 **+0.1203B**。
- 18 只新票：10 胜 8 负（55.56%），平均 ROI **+52.15%**，中位 **+34.06%**，成本 3.6B；逐窗 w0 6 票 +0.2776B、w1 5 票全胜 +1.1153B、w2 3 票 +0.4216B、w3 2 票 −0.1316B、w4 2 票 +0.1944B。
- **ex-top2 实际释放**：去掉 SPACE SHEEP、招财猫后 16 票仍均值 **+31.16%**、净 **+0.9970B**、8/16 胜；w3 微退全部来自新票 PQC −0.0622B、FA −0.0693B。
- 7 只既有票（大孜然 +0.0954、E/Skill −0.0005、羊年不打烊 −0.0318、psyopcat −0.0378、WOOL +0.0060、BURN +0.0690、病毒 +0.0200）均为同一票首个信号被拦改为提前入场（4 正 3 负，净 +0.1203B），非丢失/误伤。
- **w0 集中度诚实披露**：w0 新增 6 票仅 2 胜；剔除 SPACE SHEEP 后 w0 新增票增量 **−0.1755B**、剔除新增 top2 后 **−0.2482B**；w0 净增 +0.3406B 主要来自 SPACE SHEEP（+0.4531B）与 Djungelskog（+0.0727B）两只金狗（另 7 只既有票中 w0 三只净 +0.0631B）。五窗聚合口径剔新增 top2 后整体 ROI 17.88%（对照 17.41%，+0.47pt）、剔 top3 17.69%（+0.28pt）；近期 w0+w1 新票 ex-top2 9 票 +0.5128B/5 胜/中位 +32.24%，w1 新票 5/5 全胜且 ex-top2 +0.3995B。**不以五窗 ex-top2 正数掩盖 w0 单票依赖，按 Boss「w0 关键是买入金狗」目标如实呈现。**
- **6 只新可召回金狗 6/6 实际买入**：SPACE SHEEP +226.57%/+0.4531B（105s）、招财猫 +213.58%/+0.4272B（357s）、量子 +131.68%/+0.2634B（5s）、Djungelskog +36.36%/+0.0727B（37s）、吉祥羊 +35.79%/+0.0716B（794s）、APARTMENT −30.97%/−0.0619B（8s）；5/6 胜，合计 **+1.2261B**。

### 预注册标准逐条核对

1. w0 ROI 提升：0.28%→2.00%（+1.72pt，+0.3406B，+6 票），新增 3 只金狗全买到。**满足**。
2. recent w0+w1 ΔROI>0 且无单窗回落 >1.5pt：recent +3.30pt；w0 +1.72pt、w1 +4.88pt；最大单窗回落 w3 −0.81pt。**满足**。
3. overall 不下降；top5/top10/大赢家/毕业误伤 0；DROPPED 0：overall +1.16pt/+1.9975B；`top5Miss=0`/`bigWinnerMiss=0`；0 lost tokens（top10 必然全保留）；无既有非 organic 类型变化。**满足**。
4. 完整性/版本/activate/preFilter：见 §4；**满足**。
5. 机制归因：全部新增成交均来自 organic 被放行信号（18 新票 + 7 提前入场，共 25 静态 token）；**满足**。

## 6. post_ab skeptic 终审：**approve_land**（附落定后条件）

裁决文件：`skeptic/P-20261220-3-post.json`（reviewedAt 2026-12-20T11:00:22Z）。摘要：预审两条件均满足；机制成立（T337 仅按 `mm_early_confirm` 校准、T429 九臂整组复制致 organic 误继承；只删 organic、其余两类型保留）；无前视/口径漂移/红线违反；建议 **approve_land（仅代码落定与文档归档，不自动部署/重启实盘，须用户批准）**。

**flags**：`thin_sample`、`tail_dependent`、`multiple_testing`、`other:w0_ex_top1_negative_single_ticket_dependent`、`other:w3_minor_regression_within_tolerance`、`other:golden_apartment_fast_stop_loss_sell_side`、`other:control_w2w3_replaced_after_transient_clean_rerun`、`other:top10_and_true_graduation_miss_not_reported`、`other:total_buy_signals_decreased_32_executed_increased_18`、`other:no_auto_live_deploy_user_approval_required`。

**落定后必做（requiredChanges 6 条）**：
1. 落定范围仅限合并候选分支 `5ff977ba`（PT282/FP141/v175）与台账/文档更新；不自动部署策略包、不重启或切换实盘，任何实盘部署须用户明确批准。
2. 在报告与交易台账如实披露 w0 集中度（w0 新增 6 票仅 2 胜、ex-top1 −0.1755B、ex-top2 −0.2482B；w0 净增主要来自 SPACE SHEEP 与 Djungelskog 两只金狗，不得只用五窗聚合 ex-top2 +31.16% 掩盖）——本文 §5 已披露。
3. APARTMENT 买入后 8s 以 −30.97% 离场而静态 max600s 为 +172.7%：属卖侧时机损失，不得据此再动买入门；如需优化卖侧须另立提案走独立 A/B。
4. 登记 w3 退化 −0.81pt/−0.1316B（PQC/FA 各亏约 0.06–0.07B）为已知可接受残差；后续若 w0/w1 连续回落或 organic 新增票 ex-top2 转负，再评估给 organic 单独校准阈值而非直接移除。
5. 台账注明首轮对照 w2/w3 无效行 id/名称（见 §4，Supabase 瞬断弃用、留库未删、completed 非运行态），防后续误复用。
6. 后续另立提案对 T429 复制到 organic 的其余 8 条保护臂做静态清单核对，排查同类误继承；本次落定不夹带，任何移除须独立五窗 A/B。

## 7. 最终结论与下一阶段策略

- **落定（2026-12-20 用户批准）**：已合并 main（merge commit `1250ae73`，含 `5ff977ba` PT282/FP141/v175）；主包 v175 无需策略库部署；交易台账 T431 / `docs/当前最优买卖策略.md` / backlog 已更新；实盘更新见 T431。
- **P-20261220-3**：业务理解成立（误继承保护臂、按类型校准）、静态数据支持、五窗 A/B 验证通过（w0/w1/recent 全改善，整体剔 top2 仍 +0.47pt，6/6 新金狗实际买入，0 丢失/0 top5 误伤；同时如实披露 w0 新增票 ex-top2 为负、依赖两只金狗）；skeptic **post_ab 已 approve_land**；改为**等待 Boss 明确批准后才合并 main、部署与（另行批准的）实盘重启**。当前状态 `ab_done`，候选分支 `loop/loop-20261220-1035Z/P-20261220-3` @ `5ff977ba`。
- 剩余不能召回金狗与过拦：本轮松绑后，w0/w1 金狗 A 桶由 25→31（新增买入 6 只），B 桶 75→69；此前「能召回 vs 不能召回」形态结论继续有效（能召回=首 60s 中位 135 笔/14.09B/71 钱包/+258%、见顶 ~491s、多段上涨 44%、flap 24/25；不能召回主因 HHR 保护臂 39、做市保护 28、早买保护 8（本轮已证实并移除其中 organic 误继承臂）、形态 pullback_relaunch 46/instant_spike 12/fast_ladder 10/steady_climb 4/slow_heat 2/choppy_wave 1、D3 零信号 39）。其余手不普遍放宽，逐臂按证据审查。
- **下一阶段策略**：见 `next-strategy.md/.json`（基于 PT282 实测的 cardQuota 分档：organic/cool 全额 1，early_confirm/HHR/regular/late 半额 0.5，rhythm 不激活；线性投影 w0 2.00%→7.89%、recent 8.09%→13.63%、overall 18.57%→19.78%、成本 117.6→73.1；w0 仍低于 10% 目标，需继续卖侧 profitLock 右尾截断等专项）。该策略未部署、未做新 A/B，须 Boss 批准后按红线验证。

## 8. 文件与复现

- 提案/证据：`proposals/P-20261220-3.json`、`review/early_low_exact_sell_overblocking.json`、`review/overblocking-P-20261220-3.md`、`skeptic/P-20261220-3.json`、`skeptic/P-20261220-3-post.json`
- A/B：`ab/ab.json`、`ab/ab-analysis.md`、`ab/ctl-summary.json`、`ab/trt-summary.json`、`ab/ab-release.json`、`ab/ab-changed-dump.txt`、`ab/integrity.json`
- 工具：`tools/ab-release-analysis.cjs`；台账：`improvement-points.json`、`state.json`；下一阶段：`next-strategy.md/.json`
- 未删除任何有数据实验行；无效首轮对照 w2/w3 留库标注；182 工作树：control `/home/ubuntu/richer-js-loop-p3-ctl`（5cf44538）、treatment `/home/ubuntu/richer-js-loop-p3`（5ff977ba）。
