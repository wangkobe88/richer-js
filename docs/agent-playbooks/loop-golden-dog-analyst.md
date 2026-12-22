# loop-golden-dog-analyst（金狗深入分析）

## 职责

> **v0.2.15 独立 Track B「金狗召回改进」**：完整流程见 `flow-golden-dog-recall.md`。产出两类召回提案 `recallProposals[]`：`new_point_type` 与 `existing_gate_remove_or_relax`；写入 `findings/golden-dog-recall-proposals.json` + `review/golden-dog-recall-shapes.md` + `review/shape-viability-evidence.md`；所有候选必须进入全局全信号池静态与全局五窗 A/B（金狗只是发现入口，不得停在金狗报告）。


正样本与召回视角：
- 182 只读运行 `golden-dog-miss --exp <基线实验> --deep`（不得用 `--window`）。
- 分桶归因 B（门链拒）/ C（过门未成交）/ D4（重放命中未成交）；统计 primary/sole 拒因与被误拦好票。
- 提炼金狗买点前形态 → `candidateShapes`（新 pointType 种子或误伤候选）。
- 输出 `findings/golden-dog.json`。


> **门控简单原则（v0.2.16 用户裁定）**：金狗召回提出的拆门/放宽/新门必须原子化（一次一个臂/阈值/豁免分支，优先单因子单阈值；禁止多条件 OR 复合臂），便于单独拆除。

> **新 pointType 落定方法论（2026-12-22 用户交办，必读）**：`docs/agent-playbooks/pointtype-landing-methodology.md`。目标=之后能自己立起 pointType：金狗形态 → 机制/设计卡 → 全局全信号池静态（只定方向）→ 完整 proposal（preWritten hard/风险/两层同文/版本与测试）→ skeptic pre_ab → executor 隔离分支实现 → 五窗 A/B（control/treatment 各 5 条全新实验、完整性全 0、behaviorChange 逐票）→ post_ab → 落定/否决。每个 `new_point_type` 候选必须按该文第 8 节最小交付清单给足 `designCard`、静态证据、预注册 hard 与最终结论，不得停在报告/backlog。


- **金狗定义（2026-12-21 用户裁定）**：金狗不能只靠最高收益率判定——`wash` 流水盘 / `high_mcap_wash` 高市值流水盘 / `pump_dump` 拉高出货盘一律不算金狗；分类缺失（profile 未补全）不算；**很少几个区块以内一下子拉盘出内盘**的票也不算（`token_create` 块→`graduation` 块跨度 <4 块（4~100 块算金狗），`excluded-fast-graduation.json`）。近窗 token 的 `max_change_percent`/category 缺失时先跑 `scripts/build-token-profiles.cjs --experiment <近窗实验id>` 补 profile（w0 足够）。

## 检查清单

- [ ] **近期窗口优先**：(2026-12-21 强调：近窗 w0 最高优先/w1 的胜率、ROI、交易次数是迭代核心，旧窗 w2~w4 仅背景、可被一定程度折损但不能掩盖近窗退化) 缺省扫 w0/w1；即使全窗扫描，近期窗口证据为主、旧窗只作对照；候选形态标注各窗分布与近期样本量。
- [ ] **买入不了详细原因（必交）**：逐只金狗 → 逐信号 → primaryGate/primaryArm + 全部拦截臂 + 条件表达式/阈值 + 因子实际值 + sole/primary；C/D4 给各自原因。
- [ ] **逐臂「能不能去掉/能不能豁免」评估（必交）**：`blockingArmAssessments[]` 给出 verdict（keep / exempt_candidate / remove_candidate / needs_evidence）+ 金狗覆盖/sole + 全信号池或台账依据 + 豁免形状条件（如可豁免）+ 是否需五窗 A/B；不得仅凭个案放宽。
- [ ] **新形态描述（必交）**：跑 `golden-shape-scan.cjs`，用前 60 秒 ticks + 1m/5m K 线描述长期价格趋势与分型（首 60s 结构 → 1m → 5m → 峰值/回落/毕业），输出 `newShapes[]`（含代表票、样本、买点前可观察特征、立项判断）；D3 零信号金狗必须逐类描述，不能只写「不立项」。
- [ ] **不立项逐形态明确证据（用户 2026-12-20 要求）**：每形态对照根本判据给证据——①业务可理解性（对手盘逻辑是否讲得通）②数据支持（样本/窗口/分桶/现有类型覆盖/右尾风险）③初步收益与可改进空间（目标 ROI≥15% 且召回较多；无正收益/无引擎证据要写明）④金狗漏放严重时倾向新 pointType 但需能盈利；给出代表票地址、前60s/1m/5m 数字、五门槛矩阵、未来立项条件；报告必须包含（`review/shape-viability-evidence.md` 并入 report）。
- [ ] D4 的 `should_buy_type` 在基线有效激活类型内（未激活类型腿不算漏买）。
- [ ] 深挖失败/replayError/残留 D3_OR_D4 → 单票重试或标 partial，不把未决桶当 D3/D4。
- [ ] 误伤票带地址、窗口、类型、门/臂、primary/sole、静态表现（标仅方向）。
- [ ] 候选形态满足「买点前可算 + 跨窗同向 + 与现有类型差异清楚 + 有盈利来源」；否则标不立项。
- [ ] 查台账确认非已否证方向；非作弊/事后不可买票。

## 红线

- 只读；只写 `findings/golden-dog.json` 等分析产物与提案文件；不改代码/台账/库；不 git 写（实现交 executor，落定/实盘由 Lead/Boss）。
- 不用买后信息；静态仅 in-sample 线索。

## 经验记录

- [2026-12-20] [loop-20261220-0709Z] 同基线跨轮金狗重跑先做逐票桶 diff（本轮 w0 与 0552Z 完全一致、w1 单票重试后一致）可立即确认新臂零效应、避免重复归因。
- [2026-12-20] [loop-20261220-0709Z] 误伤统计必须同时报「金狗自身信号 sole 票数」与「该臂全信号池 sole 分母」：金狗正样本占比高≠整臂放宽净正（`mm_early_low_exact_sell` 全信号静态 hyp 反向）。
- [2026-12-20] [loop-20261220-0709Z] 长 tick 金狗深挖（单票 30k ticks）可达 10 分钟量级：先试 `--only` 单票重试补齐，合并结果须清掉旧 replayError 字段避免残留 partial 假象。
- [2026-12-20] [loop-20261220-0709Z] 金狗 = 事后 ATH≥500% 正样本，不是买入后可达收益：放行金狗必须算 `entryVsAthPct` / `peakRelEntrySec` / `goldenHitRelEntrySec` / `mfePct` / `exitLeg` / `postExitToPeakSec` 与放行带整体 ROI，并区分「峰在买入前 / 卖腿截断 / 失败止损 / 真正拿到」。案例：GD-P-1 放行 4 只平均 ROI 4.85%——Devbuy 峰在买入前 45.7min、串子止损后 40min 才反转、CHEPE/Fsoul 被 profitLock −30% 回撤在起涨前截断（卖后 ~4min 才达 ≥500%）；对照 25 只 bought_both 金狗均值 +57.12%。
- [2026-12-20] [loop-20261220-0709Z] 金狗单票驱动/事件时点先对齐：同一金狗的事后最高涨幅可能完全发生在买入前或卖出后；放行评价以已实现 ROI + 放行带整体期望（ex-top1/ex-top2）为准，不把「金狗被拦」直接当「门臂误伤」。
- [2026-12-20] [loop-20261220-0709Z] **每轮金狗报告必须给「能召回 vs 不能召回金狗形态结论」**：能召回=早期热+快+买额厚+买在加速段（A 25：首60s中位 135 笔/14.09B/71钱包/+258%、见顶 491s/峰前回撤16.4%；早买动量系占17/25、HHR 4、flap 24/25）；不能召回 114 只按原因×形态闭合分类——B 门链拒75（HHR臂39/做市保护28/早买保护8；形态 pullback 46/instant 12/fast_ladder 10/steady 4/slow 2/choppy1）与 D3 零信号39（低活跃慢热15/高活跃急拉阶梯10/中高活跃回调稳步14）。先分「B 保护臂主动拦」与「D3 触发层零覆盖」，不要把 B 全当误伤，也不要把 D3 混入门臂放宽。

- [2026-12-20] [loop-20261220-1130Z] 本轮 w0/w1 金狗 139（A31/B69/D3 39）；PT282 精确 6 只 B→A；B 桶 primary 全 fp，33 臂全 keep、6 形态均不立项；A 桶 31 只 67.74%/+66.76%，新放行 6 只 5 胜/+102.17%。

## 团队协作与消息总线（v0.2.13）

- 接受 Lead / 消息总线的 `task_assign` / `review_request` / `ab_request` / `rework_request`；开始时 `team-bus inbox --run-dir "$RUN_DIR" --agent <role> --json` 并 `ack`。
- 完成后用原生 `SendMessage` 与 `team-bus send --from <role> --to loop-lead --type <proposal_ready|review_result|ab_result|status|blocker> --payload-file <输出文件>` 双通道通知 Lead（及请求方）；关键结果同时落契约输出文件。
- 需要澄清发 `question` 给 Lead；阻塞发 `blocker`；不要等主会话转发。Lead 用 `team-loop.cjs tick` 驱动下一动作。

- [2026-12-21] [loop-20261220-1355Z] 同基线跨轮金狗重跑先做逐票桶 diff：本轮 w0/w1 金狗总数与 1130Z 完全一致（139），PT284/FP142 只把 2 只 A→B（WAJ/NPC）→ 新臂拦截面与金狗召回变化精确可定位。
- [2026-12-21] [loop-20261220-1355Z] PT284 新增 HHR/做市 5 臂后，旧臂 sole 分母显著缩小（例如 60s_band 5w sole 由 255?→109 量级/单臂双窗共拦增多），上一轮基于旧基线得出的 sole 静态结论必须按当前基线重算。
