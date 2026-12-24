# M2 T5 / T6 / T7 独立 QA 验证报告

- 对象：`richer-backtest` M2-T5（买路径）、M2-T6（卖路径/硬出口，**已交付部分**）、M2-T7（执行账本/写库/统计）
- 验证基线：main `f0dad195e`（`merge: PM sync r2`；含 T5/T7 `b0e5378b5` 与 T6 `5787a9a1c` + `753d9a4d7`）；首轮基线 `b0e5378b5` 的结论已在 `f0dad195e` 复核，T5/T7 缺陷全部仍存在
- 工作仓库：`/Users/nobody1/Codes/richer-js`（未改 main 工作树代码/fixtures/spec，仅写本报告）
- 隔离快照：`/private/tmp/qa-m2-t5-t7-r2`（detached HEAD `f0dad195e`，收尾 `git status` 干净）；首轮 `/private/tmp/qa-m2-t5-t7`（`b0e5378b5`）
- 独立探针（编译运行后已移出快照，副本保留）：
  - `/private/tmp/qa-m2-t5-t7-probes-r2.rs`（T5/T7 13 探针，r2 复跑：11 fail / 2 pass）
  - `/private/tmp/qa-m2-t5-t7-t6-probes.rs`（T6 7 探针，r2：6 pass / 1 fail）
- 编译 target：`/private/tmp/qa-m2-t5-t7-r2-target`、`/private/tmp/qa-m2-t5-t7-r2-target-warn`（已清理）
- 对照基线：`docs/rust-migration/specs/richer-backtest/{backtest-engine.md §4.2/4.3/4.4/5/7.2/10/11, tick-cache-writebuffer-stats.md §3/§4}`、JS `BacktestEngine.js` / `AbstractTradingEngine.js` / `TokenPool` / `Trade.js` / `TradeSignal.js` / `stall-sell-leg.js` / `ExperimentStatsService` 口径（权威 §4）
- 方法：隔离快照编译 + 交付测试全量回归 + 独立探针按 JS 语义断言（不依赖研发测试的预期值；下文中行号均以 `f0dad195e` 为准）

## 1. 结论摘要

| 切片 | 结论 | 说明 |
|---|---|---|
| **M2-T5 买路径** | **FAIL** | U3 纯包、normal 默认 skip、U1 统一门层通过/拒绝与五段 metadata 经独立探针确认可用；premise/FP retry 未接线已改为构造期显式 fail-loud（探针通过）。但 4 个阻断级对拍偏差仍在（`tokenCreateTime` 单位、执行失败 metadata 形状、买成功毕业补卖竞态挂点缺失、零金额/PM 失败 metrics 与日志），另有 TPA 门未接线、FP retry/resume 未实现（现 fail-loud 拒绝而非实现）等缺口 |
| **M2-T6（已交付部分）** | **FAIL** | 本轮新实现主链路经 6 个独立探针正向确认：`evaluate_sell_path`/`_reconfirmAndSell`/`_onSellDebounceFire` 接 StrategyEngine + SellGateWrapper（sellPointType/sellGateLayer metadata、byType 覆盖、blocked 直写行）、bypass/确认窗/forced 留痕、stall 扫描+`stallClose` metadata、5 个共享 hard_exit（firstBlock/noBuy/slam/postFillWash/postFillRtWave）、毕业卖/强平、`stopLoss` 优先、premise/FP-retry fail-loud 均可用；但仍有 5 个阻断级偏差（**B11 burst 卖出 reason 名称错误**〔新〕+ 沿用的 B8 强平 `loopCount`、B9 exitKind `unknown` 覆盖全部 hard exit/毕业/burst/stall、B10 时间止损名称、B2 卖失败 metadata）+ 失败日志缺失。未接线项（premise 实际执行、FP retry resume、TPA、`scan_premise_exit`、`burstCooldownInfo` metadata）按协调口径列为非阻断范围边界，未当 PASS |
| **M2-T7 执行/写库/统计** | **FAIL** | 账本数学（0.5% 费、Decimal 现金/均价/持仓/卡账本/轮账本、余额边界、Trade/TradeSignal 行形状、注入 ID/Clock、Q-WB-OFF、WriteBuffer opts/重试/分批/metadata 合并/阶段序/降级/并发/UPSERT）基本对拍通过；阻挡项仍为 5 个接缝偏差（BufferClock 时钟站点错位、`experiments.stats` 仅 4 键+日志重复/提前打成功、快照 f64 精度、失败 signal metadata 形状、强平 metadata + 零金额/PM 失败路径） |

**总体判定：T5 FAIL / T6 已交付部分 FAIL / T7 FAIL。** 主要根因集中在 `backtest_runtime.rs`（metadata/失败分支/毕业补卖/exitKind/止损名称/burst 名称）、`backtest_io.rs`（BufferClock 与 Stats 接缝）与 `backtest_exec.rs`（零值/Trade 行/失败日志）。研发自带测试（`m2_t5_buy_path.rs` 7 项、`m2_t7_execution.rs` 5 项）全部通过，但覆盖面仍窄，且 `m2_t7_execution.rs` 仍把 BufferClock 错位消费固化为期望值（B5）。

---

## 2. 阻断级缺陷（已交付范围必须修复）

> 探针编号对应 `/private/tmp/qa-m2-t5-t7-probes-r2.rs`（P*）与 `/private/tmp/qa-m2-t5-t7-t6-probes.rs`（T6-*）；实际行为均在 `f0dad195e` 快照实测。

### B1 [T5/T7][阻断] 买信号 `metadata.tokenCreateTime` 单位错（ms vs JS 秒）

- 位置：`rust/crates/richer-backtest/src/backtest_runtime.rs:935,938`（`token.created_at * 1000.0`）
- JS：`BacktestEngine.js:3612` `const tokenCreateTime = token.createdAt || null;`（`createdAt` 为**秒**）→ 期望 `1700000000`。
- 实测（P1）：`1700000000000`。所有买信号 `tokenCreateTime` 差 1000 倍。
- 修复：写 `token.created_at`（秒），不要乘 1000。

### B2 [T5/T6/T7][阻断] 执行失败 signal metadata 形状错（缺 `tradeResult`、多 `execution_reason/execution_error`）

- 位置：`backtest_runtime.rs:1067`（买失败）、`1673`（卖失败），误用 `backtest_io.rs:608` 的 `build_signal_status_update("failed", Some(result))`
- JS：买 `_evaluateBuyPath:3791` / 卖 `_emitSellSignal:4305` 均写 `{ executed:false, metadata:{ execution_status:'failed', tradeResult: result } }`；`execution_reason/execution_error` 仅用于 `_updateSignalStatus`。
- 实测（P2/P3 + T6 买/卖路径）：最终 signal metadata 无 `tradeResult`，却有 `execution_reason` + `execution_error`。
- 另：`to_signal_trade_result` 对早退失败（`余额不足或计算金额为0`）还多写 `message/error`（JS 只有 `{success:false, reason}`）；修复 B2 时须同时对齐 `tradeResult` 对象形状。

### B3 [T5][阻断] 买成功后的毕业补卖竞态挂点缺失

- 位置：`backtest_runtime.rs:1000-1088`（买成功副作用后直接结束，无毕业检查）
- JS：`_evaluateBuyPath` step 18 尾部（`BacktestEngine.js:3774-3786`）：`if (faState?.graduated || _graduatedTokens.has(addr)) { if (!_graduationSoldTokens.has(addr)) await _emitGraduationSell(...) }`；§4.6 #11 三挂点缺一不可。
- 实测（P13：毕业事件先于买入 fire）：Rust 只产生 `回放结束强平`，无 `毕业事件全清`；JS 买入成功点立即补卖。
- 修复：买成功分支补 `fa.graduated || state.graduated_tokens.contains(addr)` ∧ `!state.graduation_sold_tokens.contains(addr)` → `emit_graduation_sell`。

### B4 [T5/T7][阻断] 零金额买失败 metrics 与 ERROR 日志不匹配；PM 异常/卖失败日志缺失

- 位置：`backtest_runtime.rs:1060-1088`（失败分支无条件 `failed_trades+=1` + ERROR）；`backtest_exec.rs:253-330`（PM Err 无日志）
- JS：`_executeBuy:4316-4318` 在 `amountInBNB <= 0` 时**直接 return**，不计数、不写 `买入失败(回放)` ERROR；PM 异常 `executeTrade:4688-4700` 写 ERROR `PM 交易异常(回放) | symbol dir msg`，随后 `_executeBuy` 再写 `买入失败(回放)`；`_executeSell` 早退 `无持仓` 不计数，失败写 `卖出失败(回放) | symbol reason=...`。
- 实测：P3（`initialBalance=0`）Rust `total_trades=1, failed_trades=1` + ERROR；JS 期望 0/0 且无该 ERROR。P2（余额差手续费）缺 `PM 交易异常(回放)`。卖失败同缺 `卖出失败(回放)`，强平/卖早退同样多计数。

### B5 [T7][阻断] `BufferedReplaySink` 时钟站点错位：`TokenStatusUpdatedAt` 被 duration 多消费

- 位置：`backtest_io.rs:78-97`（`BufferClock::now_ms` 固定读 `ClockSite::TokenStatusUpdatedAt`）+ `write_buffer.rs:864,931`（`do_flush` 的 `t0`/`duration_ms` 各调一次）
- JS：`_doFlush` 的 `t0`/`durationMs` 用 `Date.now()`（ObservationOnly，§7.2）；`TokenStatusUpdatedAt` 只给每条 token 状态更新取 ISO 时间。
- 实测（P7：ScriptedClock 仅 `TokenStatusUpdatedAt=[5000]`，1 条 token status 更新）：`updated_at="1970-01-01T00:00:00.000Z"`；期望 `1970-01-01T00:00:05.000Z`。每次 flush 多消耗 2 个脚本值，破坏消费数与 `updated_at` 逐位。交付测试 `m2_t7_execution.rs:345-385` 固化了错误期望（`20_000`），须按 JS 重写。

### B6 [T7][阻断] `experiments.stats` 写回仅 4 键、缺 `calculatedAt`；成功日志重复且提前打印

- 位置：`backtest_io.rs:562-583`（`calculate_stats` 仅返回 4 字段 `StatsWriteSummary` 并先打 `收益统计已写入`）；`replay.rs:2277-2309`（用 4 键 json 调 `write_stats` 并再打一遍，Rust `{:.1}/{:.4}/{:.2}` 非 jsnum）
- JS/§4.1.4/§5.2.5：`experiments.stats` 固定 9 键 `tokenCount, profitCount, lossCount, winRate, totalReturn, bnbChange, totalSpent, totalReceived, calculatedAt`（`stats/pnl_fifo.rs:222-236` 的 `ExperimentStats::to_json()` 可直用）；`收益统计已写入` 仅在 `experiments.update({stats})` 成功后打一次；数值走 `jsnum::to_fixed`。
- 实测（P6）：写入 `{"tokenCount":1,"winRate":100.0,"bnbChange":0.1,"totalReturn":100.0}`；P3 日志连续两行 `📊 收益统计已写入`。
- 另：stats 读取强绑内存 `StoreTradesRepository`，非 §5.4/§7.1 #23 要求的录制 DB 分页响应接缝（`42P01/PGRST116→[]` 不可注入）。

### B7 [T7][阻断] `portfolio_snapshots` cash/total 用 f64 丢失 Decimal 精度

- 位置：`replay.rs:1809-1837`（`js_str` 基于 `state.total_value()/state.cash` f64）；`backtest_runtime.rs:541` `sync_state_from_exec`（`to_number()`）
- JS：`BacktestEngine.js:4611-4637` `String(Decimal)` 精确字符串（§5.2.4）。
- 实测（P5：`tradeAmount=0.1, price=0.3`，Decimal 现金应为 `99.89950000000000001`）：快照 `cash_balance="99.8995"`。
- 修复：快照直接用 `BacktestExecution` 的 Decimal 字符串。

### B8 [T6/T7][阻断] 强平 trade `metadata` 多 `loopCount` 键

- 位置：`backtest_runtime.rs:2384`（`force_sell_one` 的 `tmeta.insert("loopCount", ...)`）
- JS：`_forceSellAllRemaining:4597` 传 `{ signalId, timestamp }`，`_executeSell:4403-4418` 只补 `buyPrice, profitPercent, holdDuration, sellPercentage, [cardTrade]`；§5.2.2 强平 trade metadata 无 `loopCount`。
- 实测（P4）：`{"signalId":...,"loopCount":1,"timestamp":...,"buyPrice":0.5,"profitPercent":0,"holdDuration":-0.2,"sellPercentage":1}`。

### B9 [T5/T6][阻断] `classifyExitKind` 落入 `"unknown"` 而非 JS `"other"`（覆盖全部 hard exit / 毕业 / burst / stall）

- 位置：`backtest_runtime.rs:1578`（`strategy` 为 `None` 时 `unwrap_or("unknown")`）；调用方：`emit_hard_exit_sell`、毕业卖、`scan_stalled_sell_legs`、`scan_burst_cooldown`、`force_sell_one`、公开 `emit_sell_signal` 均传 `None`
- JS：`_emitSellSignal:4262` 对全部卖路径执行 `classifyExitKind(strategy)`；无 `condition` 的 strategy 返回 `'other'`；`lastExitKind` 被 `mm_recovery_reentry` / 回补腿消费。
- 实测（P9 + T6 硬出口探针）：止损后 `last_exit_kind:...:unknown`；5 个 hard exit 同样落 `unknown`。JS 期望 `other`。
- 修复：`emit_sell_signal_body` 用 `strategy_val`（而非 `Option<&Strategy>` 缺省）计算 exit kind。

### B10 [T6][阻断] 时间止损 signal `reason` 未 `Math.round(timeSec/60)`

- 位置：`backtest_runtime.rs:2053-2054`（`mins = time_sec / 60.0` 直接传入 `stop_loss_time_strategy`）
- JS：`BacktestEngine.js:3837` `Math.round(this._stopLossTimeSec / 60)`。
- 实测（P9：`timeStopMinutes=1.5`→90s）：Rust `止损-持有超时仍亏损(1.5min)`，JS 期望 `(2min)`。

### B11 [T6][阻断] burst 承接冷盘卖出 `reason` 名称错误（新缺陷）

- 位置：`backtest_runtime.rs:2210-2263`（`scan_burst_cooldown`，第 2242-2245 行把 `batch` 原值 `"w1"`/`"w2-final"`/`"w2-fast"` 直接作为 `batch_desc` 传给 `burst_cooldown_strategy(&batch, info_json)`）；`richer-engine/src/abstract/hard_exit.rs:556-564`（name 直接拼 `batch_desc`）
- JS：`BacktestEngine.js:3896-3910` `_emitBurstCooldownSell` 名称按批次现算：
  - w1：`burst承接冷盘(15s承接${w1Bnb}<${check1MinAbsorbBnb}B)`（探针期望 `burst承接冷盘(15s承接0<0.1B)`）
  - w2-fast：`burst承接冷盘(段内承接枯竭${check2ConfirmSec}s)`
  - 其他：`burst承接冷盘(${check2Sec}s承接${w2Bnb}<${check2MinAbsorbBnb}B)`
  - 且 `strategy.burstCooldownInfo = { ...verdict.info, reason: verdict.reason }`，日志 `触发{name}(回放)`。
- 实测（T6 探针 `t6_burst_scan_w1_sell`）：Rust 信号 `reason="burst承接冷盘(w1)"`；JS 期望 `burst承接冷盘(15s承接0<0.1B)`。与 P9 同类的 exit-kind（`burstCooldown` 契约无 `condition`，也落 `unknown`，见 B9）。
- 参照实现：M5 `richer-engine/src/abstract/scans.rs:258-304` 已有同款 `desc` 生成 + `burst_info`（含 `reason`），runtime 未复用。修复：在 `scan_burst_cooldown` 按 cfg/verdict 生成 `desc` 并复用 M5 逻辑（`burst_cooldown_strategy(&desc, info_with_reason)`）。
- 范围边界：`burstCooldownInfo` 按当前协调口径“尚未写卖出 metadata”（JS `_emitSellSignal` 不将其拷入 signal metadata，M5 注释 OQ-M5-8 亦称 quirk parity），本项非阻断留档。

---

## 3. 非阻塞缺陷（parity / 观测 / 边界）

| ID | 问题 | 位置 / 探针 | 说明 |
|---|---|---|---|
| N1 | normal 分支 blocked 原始 update 多 `executed:false` | `backtest_runtime.rs:799-805`；P10 | JS normal 分支用 `_updateSignalMetadata` → `{metadata:{execution_status:'blocked', execution_reason:...}}`；Rust 用 `build_signal_status_update` 多写 `executed:false`。合并后最终行相同，但 raw update/fixture 逐条 sink 对拍不一致 |
| N2 | 多处日志文案/级别/缺失不对齐 | 见右 | BuyEval 缺 `earlyReturn/age/tick`；SellEval 缺 symbol/`（去抖确认后）`/profitPercent；买入成功日志缺 symbol/卡数/余额；`PM 交易异常(回放)`/`卖出失败(回放)`/`异常(回放)` 缺失；`StopLoss`/hard exit 日志缺失；统一门层/FP/TPA/AF/cheat 拒买日志缺失；normal 丢弃 tag `SignalGate` vs JS `BuyEval`；强平/部分卖/完成对数值未 `toFixed(2)/(0)/(6)/(4)`；burst 日志缺 `(回放)`（T6 探针可见） |
| N3 | 统一门层异常分支行为不同 | `backtest_runtime.rs:870-890` | JS `_gateLayerEvaluate` 未 catch，异常传播到 `_runBuyEvaluation` catch 打 ERROR `回放买腿评估异常: ...`、signal 保持未执行；Rust catch 打 WARN `因子门异常: ...` 并写 `execution_status=failed`（`因子门异常` 被 §5.5 完整性计数） |
| N4 | 买信号行构建失败被静默吞 | `backtest_runtime.rs:489` | `build_signal_row` 的 `?` 错误最终被丢弃，不记 `信号保存失败 \| symbol msg`；JS 有 catch + ERROR |
| N5 | `execute_buy`/`_execute_sell` 未自行注入 metadata 字段 | `backtest_exec.rs:404-496,501-570` | JS `_executeBuy` 覆盖 `metadata.timestamp` 并追加 `pointTypeCardQuota/cardTrade`；`_executeSell` 覆盖 `timestamp` 并追加 `buyPrice/profitPercent/holdDuration/sellPercentage/cardTrade`。Rust 依赖 caller 预填；`timestamp=None` 时沿用旧值 |
| N6 | `execute_trade` 缺 `price \|\| position.currentPrice` fallback；`signalId` 空串未 `|| null`；PM 错误无日志 | `backtest_exec.rs:253-330` | JS `executeTrade:4655-4658` |
| N7 | Trade 零/非有限金额字符串为 null | `backtest_exec.rs:107-121,312-314`；P8 | JS `String(0)` → `"0"`；Rust `truthy_amount_str` → `null` |
| N8 | 累亏闩锁/锁 token/卡账本边界 | `backtest_runtime.rs`（`emit_sell_signal_body`） | `cum_loss_totals` 仅在 `cum_loss_lock_pct` 配置时更新，缺 JS 非有限回算；`lockTokenAfterSell` 取自 `Option<&Strategy>`，public `emit_sell_signal`（strategy=None）忽略；`latestPrice` 检查先于日志（JS 先日志后检查）。本轮 T6 接 StrategyEngine 后普通卖腿已可走 `strategy_val`，但 hard exit/毕业/burst/stall 仍为 `None`（同 B9 根因） |
| N9 | Clock/ID 脚本耗尽被吞（§7.2 A 硬契约） | `backtest_exec.rs:282-283,587-589`；`backtest_io.rs:58,93-95,111,465-468`；`stats/pnl_fifo.rs:398-401` | 耗尽时静默成 `0`/`""`/`"Invalid Date"`/`"signal"`/`"trade"`/`1970-...`；未回落系统钟，但可能重复 PK 或错误时间而不失败，应显式 Err |
| N10 | WriteBuffer 次要偏差 | `write_buffer.rs:864,931,886-921` | 阶段二三表 round-robin 串行（JS `Promise.all` 并行）；退避 delay `jsnum::round` 取整；`DbError` 缺 `statusCode`；`StoreTradesRepository` 用原始字符串排序且为内存账本 |
| N11 | `RuntimeInit` 字段消费缺口 | `backtest_runtime.rs:82-149` | `tpa_gate`/`tpa_load_active` 未消费（`AnalysisGateServices { tpa: None }`）；`experiment_config` 未消费；T6 已把 `sell_point_type_active/policy`、`factor_sell_filter`、`burst_cooldown_config`、`stalled_sell_leg_scan_enabled` 等接入（本轮核验），但 `premise_by_type/premise_leg_ids`/`fpRetry` 仍只 fail-loud 未实现 |
| N12 | `emit_sell_signal_body` 顺序 | `backtest_runtime.rs`（`emit_sell_signal_body`） | 先 `mark_last_exit_kind` 后 `clear_buy_state`（JS 相反；当前无可观察差异） |

---

## 4. 未完成缺口 / 已交付范围边界（不按本次阻断处理，但不得当已 PASS）

### 4.1 T5 规格内未完成项（r2 状态）

1. **FP 拒绝重试 / resume 未实现**：`fp_retry_due`/`try_fp_retry` 仍固定 false；无 `opts.resume`、`metadata.fpRetry`、重评间隔/预算/过期状态机。**r2 已加构造期 fail-loud**：`signalGateReal && 任一 signalGate leg fpRetry>0` → `BacktestRuntime::new` 返回 Err（`backtest_runtime.rs:359-371`），探针 T6-1（`t5_unwired_premise_and_fp_retry_fail_loud`）确认 `signalGateReal=false` 时允许。这是范围边界，不是实现。
2. **前提确认挂点**：`_premiseLegYields` 让位、`_premiseThrottleUnanchor`、`_premiseArmAtFill` 均缺；**r2 已加构造期 fail-loud**：`premise_enabled=true` → `BacktestRuntime::new` 返回 Err（`backtest_runtime.rs:351-354`），探针 T6-1 确认。`scan_premise_exit` 仍空（`backtest_runtime.rs:2265`）——因前提启用即 fail-loud，仅 `premise off` 可达。
3. **TPA 门未接线**：`AnalysisGateServices { tpa: None }`；`policy.tpaCheck:'active'` 的点位类型会 `tpa_service_absent`（fail-open + 无快照）。当前主包无 active tpaCheck（T397 裁定），不影响主包，但 U1 通用性未完成。
4. **T5 U1 完整 e2e 缺**：交付测试 `u1_unified_gate_services_constructed_and_invoked` 仅构造并调用；独立探针 P11 覆盖了 U1 通过/拒绝与五段 metadata，但缺少 fixture 化的 `bt-t5-unified-v2-001` 端到端对拍；cheap pre-screen/mayTrigger/triggerOnly 仍无 JS 对拍；无 `fireCheapBuild/fireCheapEval` 等 perf counter。
5. **`_runBuyEvaluation` 其余项**：FP/T110 失败日志与 metrics 细项未对齐。

### 4.2 T6 未实现 / 范围边界（r2 已落主链路，剩余缺口）

> 首轮（b0e）所见「策略卖腿未接线/去抖空/硬出口仅 StopLoss/scan 全空」已在 r2 实现，见 §2/§5 证据；下列是 r2 仍缺或明确边界项。

1. **premise 实际执行**：`premise_enabled=true` fail-loud；`scan_premise_exit` 空（仅 premise off 可达）；`_premiseArmAtFill` 未接线。
2. **FP retry / resume**：同 4.1#1（fail-loud）。
3. **TPA 门**：同 4.1#3。
4. **`burstCooldownInfo` 未写入卖出 metadata**（协调已知边界；M5 OQ-M5-8 注释同款）。
5. **`scan_burst_cooldown` 名称/reason**：见 B11（已按阻断处理，非“缺口”）。
6. **`replay.rs:2367` 首 tick 断流路径仍直调 `self.hooks.scan_stalled_sell_legs`**（非 runtime dispatch）：首 tick 无持仓，当前不产生显性偏差，但属潜伏接线缺陷。
7. **`emit_hard_exit_sell`/毕业/burst/stall 仍传 strategy=None**：导致 B9 与 N8 `lockTokenAfterSell` 边界，待随 B9 一起收口。
8. **卖信号 `sellDebounce` 的 window 路径在首 tick 触发后如何返回 events**：本轮探针只验证 trace/执行时序，未逐位对拍 JS 首帧所有日志/字段（观察项）。

### 4.3 测试 / fixture / 生产接线缺口（r2）

1. **T5/T6/T7 规格 fixture 仍全缺**：`rust/fixtures/backtest/` 现只有 `M2-T2/M2-T3/M2-T4` 等，无 `M2-T5`/`M2-T6`/`M2-T7` 目录，`fixture-index.json` 无 `bt-t5-*`/`bt-t6-*`/`bt-t7-*`（含 `bt-t5-resume-001`、`bt-t5-unified-v2-001`、`bt-t5-u3-pure-001`、`bt-t7-fee-001`、`bt-t7-write-buffer-001`、`bt-t7-stats-001`、`bt-t7-rows-001` 及 quirk 项）与 `coverage-matrix` 映射。
2. **交付测试覆盖**：`m2_t5_buy_path.rs` 7 项（U3 全流程、normal skip、U1 构造调用、`t6_immediate_sell_bypass_metadata_and_execution`、`t6_sell_confirm_window_fires_after_debounce_and_traces`、`t5_unwired_premise_and_fp_retry_fail_loud`、`t6_stop_loss_hard_exit_blocks_strategy_sell`）；`m2_t7_execution.rs` 5 项。未测失败路径/零金额/快照精度/强平 metadata/stats 9 键/日志次数/fsf blocked 行/maxWait forced/hard exit 五类/burst；且 BufferClock 错位消费仍写为期望（B5）。测试自造 `SeqIds`，非 fixture `idScript/clockScript`，无法证明逐位 exact。
3. **生产入口未接**：`richer-cli/src/backtest.rs` 仍是 `SkeletonEngine`（未接 `ReplayEngine`/runtime）；无 DB `ReplaySink`/PostgREST 写适配（`SupabaseWriteSink` 已有但未接）；stats 读内存 store 而非录制 DB 分页（B6）。
4. 无明显宿主路径硬编码；无 panic/unwrap/expect/todo/unimplemented/系统钟/随机/网络调用（全 crate 扫描）。

---

## 5. 回归与纪律验证（r2 / `f0dad195e`）

| 项 | 结果 |
|---|---|
| `cargo test -p richer-backtest -p richer-engine --offline`（隔离快照，clean tree，无探针） | **557 passed / 0 failed / 2 ignored**（`m2_perf.rs` 2 ignored 既存） |
| `cargo test -p richer-cli --test m2_t8_cli --offline` | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --all-targets --offline` | **exit 0，0 warning**（独立 target，已清理） |
| 静态纪律（`richer-backtest/src` 全量） | 无 `SystemTime::now`/`.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`/`rand::`/`Uuid::new_v4`/`reqwest`/tokio 网络；外部输入走 Clock/IdGenerator/Sleeper/WriteSink/ReplaySink 注入（耗尽吞错见 N9） |
| 快照状态 | `/private/tmp/qa-m2-t5-t7-r2` 验证收尾 `git status` 空；main 工作树未改动（仅写本报告）。注：验证完成后该临时路径被外部会话改动、main 也已前进（`19aeae2a2`），本报告行号/结论均以 `f0dad195e` 实测为准 |
| 探针独立结果 | 旧 T5/T7 13 探针：**11 fail / 2 pass**（P11 U1 通过/拒绝、P12 无 gate services 通过；其余 fail 对应 B1-B10/N1/N7/P13）；T6 7 探针：**6 pass / 1 fail**（fail=B11） |
| 探针正向确认（T6 r2） | ① fail-loud：premise / FP retry 构造期 Err、`signalGateReal=false` 允许；② sellPointType/sellGateLayer metadata + `sellDebounce.byType` normal 覆盖（`1000ms`）；③ fsf blocked 行直写（`reason=🛡 因子卖出过滤拦截（famous_hold）`、无 buyPrice/holdDuration/sellPercentage/cardTrade/sellDebounce、无执行信号、`total_signals` 不计 blocked）；④ 确认窗 maxWait 强制卖 `forced:true` 留痕；⑤ stall 扫描补触发（虚拟时刻）+ `stallClose {stalledSec:60,effectiveSec:55,tier:null}` + bypass；⑥ 5 个共享 hard_exit 全部触发且名称与 JS 一致、strategyId 正确、tickNow 时钟正确；⑦ `stopLoss` 硬出口优先于卖腿（`t6_stop_loss_hard_exit_blocks_strategy_sell` 测试通过） |
| 探针正向确认（T5/T7，沿用首轮） | T5：U3 全流程（signal/trade/token 行、preBuyCheckResult、trendFactors/factors、force sell）；normal 默认 skip（0 insert/0 trade、totalSignals+1）；U1 门层构造仅 `signalGateReal && unified_gate_layer && 任一 gate module`；U1 通过/拒绝（点分类+pointType+五段+gateLayer+signalGate）。T7：`calculate_buy_amount` 全部规格值；0.5% 费/现金/持仓/均价/总估值；部分卖/全清；卡牌 quota/cardTrade/cardLedger；Q-WB-OFF；Trade/TradeSignal 键/ID/created_at/executed_at；余额不足文案；WriteBuffer 11 项全过 |
| 未调旧链确认 | `backtest_runtime.rs`/`replay.rs`/`exec`/`io` 无 PreBuy/EarlyParticipant/SameName/Narrative/GMGN/旧四挂点/`_evaluatePermanentBlock` 调用或 stub（仅 M3 `FactorChecksPreBuyJudge` 因子路径与纯 `prebuy.rs` 投影）；未构造门服务仅 U3/signalGateReal=false |

---

## 6. 关键证据（探针 → 实际，r2 `f0dad195e`）

| 探针 | 断言（JS/spec 期望） | 实测 |
|---|---|---|
| P1 tokenCreateTime | `1700000000`（秒） | `1700000000000` |
| P2 买失败 signal metadata | 有 `tradeResult`，无 `execution_reason/error`；有 `PM 交易异常(回放)` | 无 `tradeResult`，有 `execution_reason`+`execution_error`；无 PM ERROR |
| P3 零金额买 | `total_trades=0,failed_trades=0`，无 `买入失败` ERROR | `total_trades=1,failed_trades=1`，有 ERROR |
| P4 强平 trade metadata | 无 `loopCount` | `"loopCount":1` |
| P5 快照 cash | Decimal 精确字符串 `99.89950000000000001` | `99.8995` |
| P6 stats 写回/日志 | 9 键 + 单次 `收益统计已写入` | 4 键（缺 5 键）+ 两次日志 |
| P7 BufferClock | `updated_at=1970-01-01T00:00:05.000Z` | `1970-01-01T00:00:00.000Z` |
| P8 Trade 零金额 | `"0"` | `null` |
| P9 时间止损/exitKind | reason `止损-持有超时仍亏损(2min)`；`last_exit_kind:...:other` | `(1.5min)`；`last_exit_kind:...:unknown` |
| P10 normal blocked raw update | 仅 `metadata` 键 | 多 `"executed":false` |
| P11 U1 门层通过/拒绝 | 五段+gateLayer+pointType+signalGate；拒无 trade；过买+executed | **通过**（正向确认） |
| P12 U3 门服务 | 不构造 gate services | **通过** |
| P13 买成功毕业补卖 | sell reason `毕业事件全清` | 仅 `回放结束强平` |
| T6-1 premise/FP-retry fail-loud | `new(premise=true)` Err 含 premise；`signalGateReal+fpRetry>0` Err 含 FP retry；`signalGateReal=false` Ok | **通过** |
| T6-2 sellPointType/sellGateLayer/byType | metadata `sellPointType.type="normal"`、`sellGateLayer`(SG8 7 行)、`sellDebounce{mode:window,debounceMs:1000,...type:"normal"}`、buyPrice/profitPercent/holdDuration/trendFactors | **通过** |
| T6-3 fsf blocked 直写行 | confidence 0、`🛡 因子卖出过滤拦截（famous_hold）`、metadata 含 blocked/filter/pointType(ultra_cap)/gateLayer、无买卖执行字段、`total_signals` 不计 blocked | **通过** |
| T6-4 确认窗 maxWait | `waitMs>=1000`、`forced:true`、字段齐全 | **通过** |
| T6-5 stall 扫描+stallClose | 虚拟 t0+46000 触发、`stallClose{stalledSec:60,effectiveSec:55,tier:null}`、bypass | **通过** |
| T6-6 5 类 hard exit | 名称与 JS 一致、strategyId 正确、rtWave signal created_at=tickNow、trade executed_at=注入 Clock | **通过** |
| T6-7 burst 扫描（w1） | reason `burst承接冷盘(15s承接0<0.1B)` | `burst承接冷盘(w1)`（**B11**） |

## 7. 修复建议优先级

1. **先修阻断 B1/B2/B3/B4/B8/B9/B10/B11**（集中于 `backtest_runtime.rs`/`backtest_exec.rs`，改动小、影响所有信号/交易/快照行）：`tokenCreateTime` 秒、失败 metadata `tradeResult`、失败分支 metrics/log、毕业补卖挂点、exitKind 从 strategy_val 计算（覆盖 hard exit/毕业/burst/stall）、时间止损 `Math.round`、强平去 `loopCount`、burst 名称复用 M5 `scans.rs` 的 desc+reason、PM/卖出失败 ERROR 日志。
2. **修 T7 接缝 B5/B6/B7**：拆分 BufferClock（duration 用 ObservationOnly，不让 `TokenStatusUpdatedAt` 被 t0/duration 消费）；`calculate_stats` 返回完整 `ExperimentStats` + `to_json()`；成功日志移后且只打一次、用 `jsnum::to_fixed`；快照直接用 Decimal 字符串；stats 读取接缝支持注入录制 DB 分页。
3. **补齐确定性硬契约**：脚本 Clock/Id/统计时间耗尽路径显式返回 Err（N9）；重写 `m2_t7_execution.rs` 中固化的错误 `TokenStatusUpdatedAt` 期望。
4. **范围边界收口**：premise/FP retry/T5 U1 e2e/TPA、`scan_premise_exit`、`burstCooldownInfo`、首 tick stalled hook 直调、生产 CLI/DB sink 接入（T8/T9）逐项登记；不要把 fail-loud 边界当作已实现。
5. **补交付物**：按 §10 补齐 `bt-t5-*`/`bt-t6-*`/`bt-t7-*`/quirk fixtures、`clockScript`/`idScript` 与 `fixture-index.json`/coverage 映射；将本报告独立探针集纳入回归锁（尤其 B1/B2/B5/B6/B7/B8/B9/B10/B11）。
