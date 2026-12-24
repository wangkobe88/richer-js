# M2 T5 / T6 / T7 B1–B10(+B11) 修复后复验报告

- 对象：`richer-backtest` M2-T5（买路径/premise）、M2-T6（卖路径/硬出口/扫描/过滤）、M2-T7（执行账本/写库/统计）
- 复验基线：**main `87a1319d0`**（含 `19aeae2a2`、`43e2d868f`、`0b2854112`、B11 修复 `95b0f2519`/`4efdccc9a` 及 M5 prod 合并；本地 main 已前进，以本地仓库为准）
- 工作仓库：`/Users/nobody1/Codes/richer-js`（仅写本报告；未改其它文件、未 commit/push）
- 隔离快照：`/private/tmp/qa-m2-t5-t7-reverify-87a`（`git archive 87a1319d0`；收尾 `git status` 干净）
- 独立探针（编译运行后已移出快照，副本保留）：
  - `/private/tmp/qa-reverify-87a-probes/qa_probes_r2.rs`（前次 T5/T7 13 探针）
  - `/private/tmp/qa-reverify-87a-probes/qa_probes_t6_old.rs`（前次 T6 7 探针）
  - `/private/tmp/qa-reverify-87a-probes/qa_reverify_probes.rs`（本轮扩展：29 探针，含 B11、premise、卖路径逐项、T7）
- 编译 target：`/private/tmp/qa-m2-t5-t7-reverify-target`、`/private/tmp/qa-m2-t5-t7-reverify-target-warn`（已清理）
- 对照基线：规格 `backtest-engine.md` §4.2/4.3/4.4/5/7.2/10/11、`tick-cache-writebuffer-stats.md` §3/§4；JS `BacktestEngine.js` / `AbstractTradingEngine.js` / `entry-premise.js` / `StrategyEngine.js` / `token-pool.js` / `sell-debounce.js` / `TokenPool` / `Trade` / `TradeSignal` / `ExperimentStatsService`

## 1. 结论摘要

| 切片 | 结论 | 说明 |
|---|---|---|
| **M2-T5 买路径 + premise 第一版** | **FAIL** | B1–B4 全部闭合（独立探针 P1/P2/P3/P13 通过）；FP retry 仍为构造期显式 fail-loud（探针通过）；premise 第一版主链（arm-at-fill / observe / confirmGate pass+fail / timeout scan / revert / 让位 / unanchor）可跑，但存在 **3 个阻断级 premises 行为偏差**（R1 超时误锁 failed、R2 未确认前提不跳过硬出口、R3 due 跳过止损/硬出口），TPA 门仍未接线（U1 通用性缺口） |
| **M2-T6 卖路径/硬出口/扫描** | **FAIL** | B8/B9/B10/B11 与 B2 卖失败形状闭合；evaluate_sell_path/去抖/冷却/卖点类型/sell gate/factor sell filter/5 硬出口/stopLoss/stall/burst/premise scan/卡牌 sizing/maxExecutions 独立探针对拍通过；但 T6 与 premise 的交互有 R2/R3（同属硬出口路径），另有 **R4 stall 卖出缺 `markLastExitWeakZhuang`**、**R5 `burstCooldownInfo` 写入 signal metadata 与 JS 不一致**（字段值本身正确，见 §3） |
| **M2-T7 交易账本/写库/统计** | **PASS（已交付切片）** | B2/B4/B5/B6/B7/B8 闭合；B5/B6/B7 独立探针与前端新探针全部通过；残余均为非阻断/未完成范围（N9 时钟/ID 耗尽吞错、stats 仍读内存账本非录制 DB 分页、生产 CLI/DB sink 未装配，详见 §7） |

**总体：B1–B10 全部闭合；B11 已修复并验证；T7 已交付切片 PASS；T5/T6 因本轮新发现 5 项 parity 阻断/待裁偏差仍 FAIL。**

---

## 2. B1–B10 复验（全部闭合）

| ID | 期望（JS/spec） | 本轮实测（87a1319d0） | 探针 | 状态 |
|---|---|---|---|---|
| B1 tokenCreateTime | 秒 `1700000000` | `1700000000` | qa_probes_r2 P1 / dev `t5_b1_*` | **闭合** |
| B2 执行失败 signal metadata | `{executed:false, metadata:{execution_status:'failed', tradeResult:result}}`；早退失败 tradeResult 仅 `{success:false,reason}`；有 `PM 交易异常(回放)` | 买/卖失败均为该形状；零金额 `tradeResult={success:false,reason:'余额不足或计算金额为0'}` 无 message/error；PM 失败有 `PM 交易异常(回放)` | P2/P3 + `m2_t5_buy_path` | **闭合** |
| B3 买成功毕业补卖竞态 | 买成功点若已毕业且未补卖 → 立即 `毕业事件全清` | 探针 P13（毕业事件先于买入）产出 `毕业事件全清` | P13 | **闭合** |
| B4 零金额/PM/卖失败 metrics 与日志 | 零金额买不计数不 ERROR；PM 异常记 ERROR 后再记买入失败；卖早退不计数 | 零金额买 `total_trades=0,failed_trades=0` 且无 `买入失败(回放)`；PM 失败有两条 ERROR；`execute_sell` 无持仓 `executed_attempt=false` | P2/P3 + 新探针 `reverify_t7_execute_sell_no_holding_not_attempt` | **闭合**（残余：强平失败分支无失败 ERROR 日志，见 §7 R6） |
| B5 BufferClock 站点 | flush duration 走 ObservationOnly；`TokenStatusUpdatedAt` 只给 token status | `updated_at=1970-01-01T00:00:05.000Z`，flush 不消耗 TokenStatusUpdatedAt | P7 + `m2_t7_execution`（已改期望） | **闭合** |
| B6 experiments.stats 9 键/日志 | 9 键含 `calculatedAt`；写成功后仅一次 `收益统计已写入`；数值走 jsnum `toFixed`；失败 ERROR | 9 键齐全；`calculatedAt="2023-11-14T22:13:20.000Z"`（Clock 注入）；成功日志恰一次且格式 `📊 收益统计已写入: 1 票 \| 胜率 0.0% \| 净额 +0.0000 BNB \| 收益率 +0.00%`；write_stats Err 时仅 ERROR `回测结束 stats 计算失败（终态不受影响）: boom` 且终态 completed | P6 + `reverify_t7_stats_calculated_at_and_log_format` / `reverify_t7_stats_write_failure_logs_error_and_keeps_completed` | **闭合**（残余：stats 读取仍内存账本，见 §7） |
| B7 portfolio_snapshots Decimal | `String(Decimal)` 精确串 | `cash_balance="99.89950000000000001"`；`total_value`/native 变体同样 Decimal 精确 | P5 + `reverify_t7_snapshot_decimal_total_value` | **闭合** |
| B8 强平 trade metadata | 无 `loopCount` | 无 `loopCount`，含 `signalId/timestamp/buyPrice/profitPercent/holdDuration/sellPercentage` | P4 | **闭合** |
| B9 exitKind | stopLoss/hardExit/毕业/burst 落 `other`；stall 落 `stall` | stopLoss=`other`；firstBlock=`other`；graduation=`other`；burst=`other`；stall=`stall` | P9 + `reverify_t6_exit_kinds_stall_and_firstblock` / `reverify_t6_exit_kind_graduation_other` | **闭合** |
| B10 时间止损名称 | `Math.round(timeSec/60)` → `(2min)` | `止损-持有超时仍亏损(2min)` | P9 | **闭合** |

附：前次非阻断 N1（normal blocked raw update）由 `0b2854112` 修复，P10 通过；N7（Trade 零金额字符串）修复，P8 通过。

---

## 3. B11 复验与 burstCooldownInfo 元数据

- **B11 已修复**：`scan_burst_cooldown` 复用 `richer_engine::abstract::scans::burst_cooldown_desc`，三个批次 reason 与 JS `_emitBurstCooldownSell` 模板逐字一致（独立探针实测）：
  - w1：`burst承接冷盘(15s承接0<0.1B)`；`burstCooldownInfo.reason="burst 承接冷盘·批1(15s 承接不足)"`
  - w2-fast：`burst承接冷盘(段内承接枯竭8s)`；reason `burst 承接冷盘·批2(段内承接枯竭)`
  - w2-final：`burst承接冷盘(30s承接0.01<0.05B)`；reason `burst 承接冷盘·批2(30s 承接不足)`
- **burstCooldownInfo 全字段**：Rust 产出 `{batch, w1Bnb, w2Bnb, crewSize, elapsedSec, reason}`，值逐项与 JS `verdict.info + reason` 一致（w1 elapsedSec=16、w2-fast=24、w2-final=31，batch/w1Bnb/w2Bnb/crewSize/reason 均核验）。
- **R5（parity 偏差，待裁/阻断严格对拍）**：Rust 在 `emit_sell_signal_body`（`backtest_runtime.rs:1834-1835`）把 `strategy.burstCooldownInfo` 写入 `strategy_signals.metadata.burstCooldownInfo`；**JS `BacktestEngine._emitSellSignal` 的 metadata 白名单不含该键**（`BacktestEngine.js:4200-4265`），M5 `hard_exit.rs:402` 注释亦明确 “burstCooldownInfo lives ONLY on the strategy object and is never emitted into signal metadata”。`docs/rust-migration/divergence.json` 无对应条目。独立探针 `js_parity_burst_cooldown_info_is_not_in_signal_metadata` 失败（实际 metadata 含该键）。若 Lead 裁定按规格 §4.4 留痕列写入 signal metadata，须补记 divergence/双行为 fixture；否则应移出 metadata（保留 strategy 对象字段）。同类还有 `emitMetadata` 被拷入回测 signal metadata（`backtest_runtime.rs:1837-1839`），JS BacktestEngine 不展开 `emitMetadata`（仅 live `FourMemeWssTradingEngine` 有）；当前回测无可携带该键的策略，属潜伏差异。

---

## 4. 本轮新发现阻断/偏差（R1–R5）

> 独立探针位于 `/private/tmp/qa-reverify-87a-probes/qa_reverify_probes.rs`；行号以 `87a1319d0` 为准。

### R1 [T5 premise][阻断] 超时 `due` 误锁 `failed=true`（JS 仅在确认帧门拒时置 failed）

- Rust：`backtest_runtime.rs:1573-1580` 在 `PremiseObserveVerdict::Due` 分支无条件 `mark_entry_premise_failed`（超时也置 failed 终态）。
- JS：`AbstractTradingEngine.js:3152-3175` `_premiseObserve` 对超时只返回 `'due'`，不写 `p.failed`；`markEntryPremiseFailed` 全仓仅 `_premiseConfirmGate` 门拒处调用（`AbstractTradingEngine.js:3270`）。下次 if 条件复真（holds）时 JS 仍走 `confirmEntryPremise`（holds 判在 overdue 之前）。
- 探针 `reverify_premise_timeout_does_not_latch_failed`：tick2 超时 → tick3 条件复真；JS 应 `premise_confirmed`，Rust marks 仅 `premise_failed:0xt`，失败。
- 影响：前提超时后若 premiseFailExit 未立即成交（过滤门/卖失败/冷却），后续确认判据复真时 Rust 永久判失效，卖腿反复触发；JS 可重新确认。

### R2 [T5/T6][阻断] 未确认前提不跳过硬出口（`RuntimeHardView::entry_premise` 恒 `None`）

- Rust：`backtest_runtime.rs:137-139` `fn entry_premise(&self, _token) -> Option<EntryPremise> { None }`。共享 `hard_exit.rs` 的 `no_buy_exit_hit`（241-245）、`post_fill_wash_exit_hit`（318-322）、`post_fill_rt_wave_exit_hit`（360-364）仅在 `entry_premise` 为 Some 且未确认时跳过；传 None 等于视为无前提。
- JS：`AbstractTradingEngine.js:3339-3340` / `3408-3409` / `3452-3453` 明确 `const premise = getEntryPremise(addr); if (premise && !premise.confirmed) return null;`（T347 续：早买待确认交给 premise 机制，硬出口不得抢跑，否则撤回回合缺失导致首买腿不可见）。
- 探针 `reverify_premise_unconfirmed_skips_hard_exits`：持仓前提未确认且未超时、noBuy 命中（6s、0.01B）；JS 应跳过并由末尾强平兜底，Rust 实际卖出 `做市币无新买盘离场(成交后 6.0s 累计外部买 0.010B)`，失败。
- 影响：`mm_early_confirm` 早买仓位在 3s 待确认窗内会被 noBuy/postFillWash/postFillRtWave 提前清仓且不走 premise 撤回回合，破坏后续回补。

### R3 [T5/T6][阻断] premise `due` 在 tick 路径跳过硬出口/止损且先于硬出口执行卖腿

- Rust：`backtest_runtime.rs:1573-1591` 在 `premise_observe_inner` 的 Due 分支直接 `evaluate_sell_path_at(..., None, ...)`（tick=None）并返回 Due；`replay.rs:2585-2587` `PremiseVerdict::Due => { premise_skip_sell = true; }`，整段硬出口链（firstBlock→noBuy→slam→postFillWash→rtWave→stopLoss）与策略卖腿被跳过。
- JS：`BacktestEngine.js:2280-2335` 中 `_premiseSkipSell` 初始 false；`due` 不设置它，仅在 `holds` 且补门通过时置 true。`due` 后照常按序跑硬出口/止损，再走策略卖腿（`_evaluateSellPath` 带当前 tick）；`_premiseEvaluateSellPath` 仅用于无 tick 的时限扫描。
- 探针 `reverify_premise_due_does_not_block_stoploss`：tick2 超时 due + profit=-50% + 价格止损 -30%，premiseFail 卖腿条件不成立；JS 应先触发 `止损-价格跌破成本线`，Rust 仅产生 `回放结束强平`，失败。
- 影响：①同一 tick 内硬出口/止损优先级与 JS 相反；②若 premiseFailExit 未成交，`p.failed` 持续为真，Rust 每 tick 都跳过硬出口/止损，止损保护对该仓位永久失效；③tick 路径 Due 传 `tick=None` 丢失确认窗腿的证据计数。

### R4 [T6][阻断/parity] stall 卖出缺 `markLastExitWeakZhuang`

- Rust：`emit_sell_signal_body` 成功分支（`backtest_runtime.rs:1947-1949`）只调用 `mark_last_exit_kind`，全 crate 无 `mark_last_exit_weak_zhuang` 调用（M5 共享 `sell_path.rs:649` 有）。
- JS：`BacktestEngine.js:4262-4270` 在 `_exitKind==='stall'` 时读取 `sellGate.gateLayer.rows` 是否含 `{id:'weak_zhuang',hit:true}`，并调用 `FA.markLastExitWeakZhuang(addr, _wzHit)`（true/false 都写，覆盖写）。
- 探针 `reverify_t6_stall_weak_zhuang_mark`：stall 卖出 metadata 的 `sellGateLayer.rows` 明含 `weak_zhuang hit:true`，Rust marks 仅 `exit_kind:0xt:stall`、无 `exit_wz`，失败。
- 影响：断流回补腿 `weak_zhuang` 排除对回放结果失准（`lastExitWeakZhuang` 恒 null）。

### R5 [T6][parity 待裁] `burstCooldownInfo` 写入 signal metadata（见 §3）

---

## 5. T6 逐项对拍结果（本轮实现主链）

| 项 | 结果 | 证据/备注 |
|---|---|---|
| `evaluate_sell_path` / `_reconfirmAndSell` / `_onSellDebounceFire` | 通过 | 独立立即卖、确认窗 fire、条件恢复不卖；卖腿 sink 经条件/过滤/debounce/门层留痕 |
| 卖确认去抖（bypass / window / maxWait forced / byType） | 通过 | 探针 `t6_sell_confirm_window_maxwait_forced_trace`、`t6_sell_point_type_gate_layer_and_bytype_override`、`m2_t5_buy_path`；`sellDebounce{mode,debounceMs,minTicks,maxWaitMs,waitMs,type,forced}` 与 JS 一致 |
| 卖腿冷却（成功后冷却；过滤门拦截后冷却） | 通过 | `reverify_t6_card_sizing_and_cooldown`（t+2s 冷却跳过、t+12s 重试）、`reverify_t6_fsf_blocked_starts_cooldown`（fsf 拦截后冷却于 t+1s 不卖、t+11s 卖） |
| maxExecutions | 通过 | `reverify_t6_sell_max_executions`（cards=1/2 部分卖一次，余仓强平） |
| 卖点类型 / sellGateLayer / active+policy | 通过 | `t6_sell_point_type_gate_layer_and_bytype_override`（normal 分类、byType 1000ms 覆盖、7 行 sellGateLayer） |
| factor sell filter blocked 行 / 去重 / 直写 | 通过 | `t6_fsf_blocked_row_direct_insert_and_cooldown`（confidence 0、无 buyPrice/holdDuration/sellPercentage/cardTrade/sellDebounce、不计 totalSignals）、`reverify_t6_fsf_blocked_dedupe`（连续拦截仅 1 行） |
| 5 硬出口（firstBlock/noBuy/slam/postFillWash/postFillRtWave） | 通过（premise 交互除外 R2） | `t6_hard_exits_firstblock_nobuy_slam_wash_rtwave`：名称/strategyId/tickNow 时刻/trade executed_at 正确；R2 暴露未确认前提跳过缺失 |
| stopLoss 硬出口（价格/时间/优先级） | 通过（premise 交互除外 R3） | `t6_stop_loss_hard_exit_blocks_strategy_sell`、P9、R3 探针 |
| stall 扫描 + stallClose + exitKind | 通过（R4 除外） | `t6_stall_scan_catchup_and_stall_close_metadata`（virtual t0+46000、`stallClose{60,55,null}`、stall exitKind）；`reverify_t6_exit_kinds_stall_and_firstblock`；首 tick 直调 `hooks.scan_stalled_sell_legs`（`replay.rs:2435`）潜伏接线缺陷仍在（首 tick 无持仓，暂不可观察） |
| burst 扫描（w1/w2-fast/w2-final）+ 名称 + info | 通过（R5 metadata 除外） | `reverify_b11_burst_w1_w2fast_w2final_desc_and_info`；`t6_burst_scan_w1_sell` |
| premise 扫描/确认/超时离场/撤回 | 通过（R1/R3 除外） | `reverify_premise_scan_timeout_fires_premise_fail_leg_and_reverts`、`reverify_premise_confirm_gate_pass_and_arm_at_fill`、`reverify_premise_confirm_gate_reject_fails_and_reverts_round` |
| 卡牌 sizing（sell cards / all / cardTrade） | 通过 | `reverify_t6_card_sizing_and_cooldown`（4→2 卡半卖 0.5/cardTrade{2,4,2}，余 2 卡 again 1.0/cardTrade{2,2,0}） |
| exitKind（stall/other） | 通过 | P9 + 新探针五路径 |
| `evaluate_sell_path` 信号/失败 metadata | 通过（B2） | 卖失败 `tradeResult` 形状由代码复核 + `m2_t5_buy_path`；强平失败分支日志见 §7 R6 |

## 6. T5 premise 第一版 / FP retry / TPA 门

### 6.1 已验证通过

- **arm-at-fill**：U1 路径买入成交后 `premise_set`（探针 `reverify_premise_confirm_gate_pass_and_arm_at_fill`）；无 premise 类型时走 Clear（JS `_premiseArmAtFill` 同款）。
- **observe**：holds/不 holds/超时 due/失败 due 状态机经 U1 探针覆盖；`confirmGate=false` 与 `unified=false` 的直接确认路径在共享模块内。
- **confirmGate**：U1 真实门层 pass（mark checking → gate pass → confirm，日志 `前提已确认（确认帧补门通过）`）与 fail（gate reject → mark failed → due → 重建因子 → premiseFailExit，marks `premise_failed`）均通过；不写 signal 行（除正常买/卖）。
- **timeout scan**：tick+1000 > since+500 时 scan 路径触发 `premiseFailExit` 并走卖信号/回合撤回（`premise_revert`）通过。
- **revert 回合**：premise fail 卖腿全清成功后 `remove_last_completed_pair` + `revert_entry_anchors`（marks `premise_revert`）通过。
- **前提腿让位**：确认腿已发过信号（被门拒也计数）→ 早买腿触发时 `前提腿让位`、不落信号不成交（`reverify_premise_leg_yields`）。
- **T110 unanchor**：前提腿 admit 后撤回冷却锚，确认腿可在 3s 内发射并成交（`reverify_premise_throttle_unanchor`，tick2 +500ms）。
- **FP retry fail-loud**：`signal_gate_real && 任一 signalGate leg fpRetry>0` → `BacktestRuntime::new` 返回 `Err("M2-T5 FP retry 尚未接线...")`；`signal_gate_real=false` 允许（与 JS signalGate legs 全排除一致）。`fp_retry_due`/`try_fp_retry` 仍为固定 `false` 桩（`backtest_runtime.rs:2315-2335`），但该路径被构造期 fail-loud 封死，不静默。
- **U1 门层**：前次 P11/P12 仍然通过（构造仅 U1+signalGateReal+任一 gate module；通过/拒绝五段 metadata）。

### 6.2 残余阻断/缺口

- R1/R2/R3（阻断，见 §4）。
- **TPA 门未接线**：`build_gate_services` 恒 `tpa: None`（`backtest_runtime.rs:2215`）；`RuntimeInit.tpa_gate`/`tpa_load_active` 未被 runtime 消费。任何 `policy.tpaCheck:'active'` 的点位类型会得到 `{status:'fail',reason:'tpa_service_absent'}` 且无 `tpaFactors` 快照，与 JS 构造 `_tpaGateService` 不一致；当前主包无 active tpaCheck（T397 裁定），不影响主包，但 U1 通用性未完成。
- **确认帧补门忽略 FA 投影**：`premise_confirm_gate_inner` 只用 `out.pass`，未应用 `out.fa_projection`（JS `_gateLayerEvaluate` 仍执行投影）。当前影响小，属 parity 残留。
- **日志细节**：前提已确认日志缺 token/类型/持有秒数；BuyEval 日志在 premise 让位之前（JS 让位在 BuyEval 前）；N2。

## 7. T7 验收与未完成/非阻断缺口（§4 对照）

### 7.1 已通过（T7 核心）

- 账本数学/费用 0.5%/Decimal 现金/均价/持仓/卡账本/轮账本/完成对/余额边界：沿用前次 T7 探针（全过）+ `m2_t7_execution` 5 项。
- Trade/TradeSignal 行形状/ID/created_at/executed_at（Clock 注入）/零金额字符串/Q-WB-OFF：前次探针 P8 + 交付测试。
- WriteBuffer opts 强转/瞬断分类/重试/批大小 100·500/降级逐条/metadata 合并跨批/阶段序/并发 8/token status 串行/upsert：前次探针与 `m2_write_buffer` 全过。
- B5/B6/B7 本轮新探针：见 §2。
- 本轮 T7 新探针：`reverify_t7_stats_calculated_at_and_log_format`、`reverify_t7_stats_write_failure_logs_error_and_keeps_completed`、`reverify_t7_snapshot_decimal_total_value`、`reverify_t7_execute_sell_no_holding_not_attempt` 全部通过。

### 7.2 未完成缺口（按 §4 登记，非 T7 阻断）

1. **stats 读取接缝仍是内存账本**：`BufferedReplaySink::calculate_stats`（`backtest_io.rs:582-599`）用 `StoreTradesRepository`（`backtest_io.rs:271-328`）读 `MemoryWriteStore.inserts`，不是 §5.4/§7.1 #23 要求的录制 DB 分页响应（行序/tie/`42P01`/`PGRST116` 不可注入）；排序用原始 `created_at` 字符串（`Z`/`+00:00` 混用风险）。`SupabaseWriteSink` 已存在（`write_buffer.rs:229`）但未接入任何 ReplaySink。
2. **N9 确定性硬契约（§7.2 A）脚本耗尽仍被吞错**：
   - `SiteEngineClock`/`FixedSiteClock`/`BufferClock`/`ObservationClock`/`StatsClockAdapter` `Clock Err → 0.0`（`backtest_io.rs:51-59,67-75,100-115,367-373`）；
   - `EngineIdsAdapter` `Id Err → ""`（`backtest_io.rs:129-131`）；`BacktestExecution::execute_trade` / `build_signal_row` 耗尽回退 `"trade"`/`"signal"`（`backtest_exec.rs:279-290,592-594`）；
   - stats `calculatedAt` 失败回退 `1970-01-01T00:00:00.000Z`（`stats/pnl_fifo.rs:389-392`）。
   未回落系统钟，但违反「脚本耗尽=显式失败」，可能重复 PK/错误时间。
3. **N10 WriteBuffer 次要偏差**：阶段二三表 round-robin 串行而非 JS `Promise.all` 并行（输出集合/计数一致，调用交错属 observation）；退避 delay `jsnum::round` 取整；`DbError` 无 `statusCode` 字段。
4. **N2 日志偏差**：BuyEval 缺 earlyReturn/age/tick；SellEval 缺 symbol/`（去抖确认后）`/profitPercent；`PM 交易异常`/`买入失败`/`卖出失败` 模块 tag 为 `BacktestEngine` 而非 `_executeBuy`/`_executeSell`/`executeTrade`；`StopLoss`/5 硬出口/`BurstCooldown` 专用日志缺失；完成对/部分卖/强平数值未用 JS `toFixed(2)/(0)/(6)/(4)`；normal 丢弃日志 tag `SignalGate` vs `BuyEval`；R6 强平失败分支完全无失败/PM ERROR 日志（`backtest_runtime.rs:2848-2855,2891-2895`，JS `_forceSellAllRemaining` 经 `_executeSell` 会落 `卖出失败(回放)`）。
5. **N3 统一门层异常分支**：Rust catch 后 WARN `因子门异常` 并写 `execution_status=failed` 返回；JS 异常传播到 `_runBuyEvaluation` catch 打 ERROR `回放买腿评估异常`、signal 保持未执行；`因子门异常` 被完整性检查计数。
6. **N4 买信号行构建失败被静默吞**：`evaluate_buy_path` `let _ = do_evaluate_buy_path(...)`（`backtest_runtime.rs:634`），`build_signal_row` 错误不落 `信号保存失败 | symbol msg`。
7. **N5/N6 直接 API 缺口**：`execute_buy`/`execute_sell` 不自行注入 `timestamp`/`pointTypeCardQuota`/`cardTrade`/`buyPrice` 等（依赖 caller）；`execute_trade` 无 `price || position.currentPrice` fallback、`signalId` 空串未 `|| null`。
8. **N8 累亏/锁边界**：`cum_loss_totals` 仅在 `cum_loss_lock_pct` 配置时更新，缺 JS 非有限回算；`lockTokenAfterSell` 正常卖腿走 `Strategy`，硬出口走 `strategy_val`；`latestPrice` 检查先于 SellEval 日志；`emit_sell_signal_body` 先 `mark_last_exit_kind` 后 `clear_buy_state`（JS 相反，暂无可观察差异）。
9. **premise 细节**：confirmGate 忽略 FA projection；前提日志缺 symbol/时长；tick 路径 Due 传 tick=None（R3 已含）。
10. **T6 首 tick stall 直调 hooks**：`replay.rs:2434-2435` 首 tick 调 `self.hooks.scan_stalled_sell_legs` 而非 runtime dispatch（首 tick 无持仓，暂不产生显性偏差）。

### 7.3 测试 / fixture / 生产接线缺口（与 §4.3 一致）

- `rust/fixtures/backtest/` 仍无 `M2-T5/M2-T6/M2-T7` 目录；`fixture-index.json` 无 `bt-t5-*`/`bt-t6-*`/`bt-t7-*` 及对应 quirk 项；`docs/rust-migration/specs/richer-backtest/coverage-matrix.json` 不存在。
- 交付测试：`m2_t5_buy_path.rs` 12 项、`m2_t7_execution.rs` 5 项；本轮独立探针已覆盖 B11、premise 主链、卖路径/冷却/卡牌/硬出口/扫描等，但尚未并入交付回归集；测试仍用 `SeqIds`/`AllClock` 自造桩（未使用 fixture `clockScript`/`idScript`）。
- 生产入口仍未装配：`richer-cli/src/backtest.rs:815` 仍 `SkeletonEngine::new(...)`，`ReplayEngine`/`BacktestRuntime`/`BufferedReplaySink`/`SupabaseWriteSink` 未接入 CLI/DB；属 T8/T9 范围，当前不能称「T5/T6/T7 生产端到端已落地」。

---

## 8. 回归与纪律验证（`87a1319d0` 隔离快照）

| 项 | 结果 |
|---|---|
| `cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline`（clean tree，探针已移出） | **584 passed / 0 failed / 2 ignored**（2 ignored 为 `m2_perf.rs` 既存） |
| `cargo test ... -p richer-cli --test m2_t8_cli --offline` | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --all-targets --offline` | **exit 0，0 warning** |
| 静态纪律扫描 `richer-backtest/src` | 无 `SystemTime::now`/`.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`/`rand::`/`Uuid::new_v4`/`reqwest`/tokio/std net；无 `/Users/`、`/home/`、`/private/tmp`、hostname 等宿主路径；仅 `write_buffer.rs` 抽象 `PostgrestClient` trait 与 `SupabaseWriteSink` 泛型适配（零真实 DB/网络） |
| 交付测试计数 | `m2_t5_buy_path` 12/12、`m2_t7_execution` 5/5 |
| 独立探针结果 | 前次 T5/T7 探针：**13/13 通过**（B1–B10/N1/N7/P11–P13）；前次 T6 探针：**6/7 通过**（唯一 fail=旧 premise fail-loud 期望，因 premise 已实现而失效，非缺陷）；新 `qa_reverify_probes`：**29 项中 24 过 / 5 失败**，5 失败恰为 §4/§3 的 R1–R5 |
| 快照状态 | `/private/tmp/qa-m2-t5-t7-reverify-87a` `git status` 为空；临时 target 已清理；main 工作树仅新增本报告 |

---

## 9. 修复建议（按优先级）

1. **修 R1/R2/R3（T5 premise 第一版，阻断）**：
   - `RuntimeHardView` 持有并可读 `fa.get_entry_premise(token)`，恢复 noBuy/wash/rtWave「未确认前提跳过」；
   - `premise_observe_inner` 的 Due 分支不要自行 `evaluate_sell_path_at(..., None)`，仅返回 Due/设置标志；`replay.rs` tick 路径 Due 不置 `premise_skip_sell`，按 JS 顺序继续硬出口→止损→`evaluate_sell_path(带 tick)`；仅 scan 路径调用 `_premiseEvaluateSellPath`（tick=None）；
   - 超时 due 不调用 `mark_entry_premise_failed`（仅在 `_premiseConfirmGate` 门拒时置 failed=true，保留写一次）。
2. **修 R4**：`emit_sell_signal_body` 在 stall exitKind 时按 sellGateLayer rows 计算 weak_zhuang hit 并调用 `fa.mark_last_exit_weak_zhuang(addr, hit)`（true/false 均写）。
3. **处理 R5**：按 Lead 裁定二选一——移除 `emit_sell_signal_body` 对 `burstCooldownInfo`/`emitMetadata` 的 metadata 拷贝以严格 JS parity；或补 `divergence.json` 批准条目 + 双行为 fixture，并同步 JS/M5 注释与 fixtures 期望。
4. **补齐确定性与生产接缝**：N9 脚本耗尽改显式 Err（或测试侧 panic）；stats 读取接缝支持录制 DB 分页（含行序/tie/错误码）；修 R6 强平失败日志/首 tick stall dispatch；TPA 服务按 §2.7/U1 约定接线或明确登记范围边界。
5. **补齐交付物与回归锁**：按 §10 补 `bt-t5-*`/`bt-t6-*`/`bt-t7-*`/quirk fixtures、`fixture-index.json`、`coverage-matrix.json`；把 `qa_reverify_probes` 的 R1–R5 反例与 B1–B11 探针纳入回归测试；生产 CLI/DB sink 接线后再做 T8/T9 端到端对拍。
