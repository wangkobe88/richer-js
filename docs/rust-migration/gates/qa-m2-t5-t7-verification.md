# M2 T5 / T6（已交付部分）/ T7 独立 QA 验证报告

- 对象：`richer-backtest` M2-T5（买路径）、M2-T6（卖路径/硬出口，已交付部分）、M2-T7（执行账本/写库/统计）
- 提交：`b0e5378b526fdbf8d917ec7ef4aaa1fa22165fbb`（实现 `24613ad67` T7 + `51c975fff` T5/T6 seam；T2-T4 不在本次范围）
- 工作仓库：`/Users/nobody1/Codes/richer-js`（未改 main 工作树代码/fixtures/spec）
- 隔离快照：`/private/tmp/qa-m2-t5-t7`（detached HEAD `b0e5378b5`，收尾时 `git status` 干净）
- 独立探针：`/private/tmp/qa-m2-t5-t7-probes.rs`（13 个探针，在快照 `tests/` 下编译运行后已移出，不污染交付树）
- 编译 target：`/private/tmp/qa-m2-t5-t7-target`（已清理）
- 对照基线：`docs/rust-migration/specs/richer-backtest/{backtest-engine.md §4.2/4.3/4.4/5/7.2/10/11, tick-cache-writebuffer-stats.md §3/§4}`、JS `BacktestEngine.js` / `AbstractTradingEngine.js` / `TokenPool` / `Trade.js` / `TradeSignal.js` / `stall-sell-leg.js` / `ExperimentStatsService` 口径（权威 §4）
- 方法：隔离快照编译 + 交付测试全量回归 + 独立探针按 JS 语义断言（探针失败即暴露实现偏差，不依赖研发测试的预期值）

## 1. 结论摘要

| 切片 | 结论 | 说明 |
|---|---|---|
| **M2-T5 买路径** | **FAIL** | U3 纯包、normal 默认 skip、U1 统一门层通过/拒绝与五段 metadata 经独立探针确认可用；但存在 4 个阻断级对拍偏差（`tokenCreateTime` 单位、执行失败 metadata 形状、买成功毕业补卖竞态挂点缺失、零金额/PM 失败 metrics 与日志），另有 FP retry/resume、premise 挂点、TPA 门未接线等未完成项 |
| **M2-T6（已交付子片）** | **FAIL** | 已交付的 `_emitSellSignal` 核心/卡牌 sizing/轮账本/完成对/FA clear/毕业卖/强平/price+time 止损主流程在快照内可跑；但已交付部分有 4 个阻断级偏差（强平 trade metadata 多 `loopCount`、`lastExitKind` 落 `unknown` 而非 `other`、时间止损名称未 `Math.round`、卖执行失败 metadata 形状错）+ 失败日志缺失。`evaluate_sell_path`/去抖/断流/burst/premise/多数硬出口/卖出过滤与卖点类型均未实现（按任务约定不计本次阻断，但必须列为未完成缺口，且代码是静默 no-op 而非研发 commit 所称 fail-loud） |
| **M2-T7 执行/写库/统计** | **FAIL** | 账本数学（T7 核心：0.5% 费、Decimal 现金/均价/持仓/卡账本/轮账本、余额边界、Trade/TradeSignal 行形状、注入 ID/Clock、Q-WB-OFF、WriteBuffer opts/重试/分批/metadata 合并/阶段序/降级/并发/UPSERT）经交付测试与独立探针基本对拍通过；但 T7 接缝有 5 个阻断级偏差（`BufferedReplaySink` 时钟站点消费错位、`experiments.stats` 写回仅 4 键且日志重复/提前打成功、快照现金/总资产 f64 精度丢失、执行失败 signal metadata 形状、强平 trade metadata 形状 + 零金额/PM 失败路径 metrics/日志） |

**总体判定：T5 FAIL / T6 已交付部分 FAIL / T7 FAIL。** 主要根因集中在 `backtest_runtime.rs`（信号 metadata/失败分支/毕业补卖/exitKind/止损名称）、`backtest_io.rs`（BufferClock 与 Stats 接缝）与 `backtest_exec.rs`（零值/Trade 行/失败日志/未注入 metadata 字段）。研发自带测试（`m2_t5_buy_path.rs` 3 项、`m2_t7_execution.rs` 5 项）全部通过，但覆盖面较窄且 `m2_t7_execution.rs` 把 BufferClock 的错位消费固化成错误期望值（见 B5）。

---

## 2. 阻断级缺陷（已交付范围必须修复）

> 探针编号对应 `/private/tmp/qa-m2-t5-t7-probes.rs`；实际行为均为在 `b0e5378b5` 快照实测。

### B1 [T5/T7][阻断] 买信号 `metadata.tokenCreateTime` 单位错（ms vs JS 秒）

- 位置：`rust/crates/richer-backtest/src/backtest_runtime.rs:829,832`（`token.created_at * 1000.0`）
- JS：`BacktestEngine.js:3612` `const tokenCreateTime = token.createdAt || null;`，而 `TokenPool.addToken` 的 `createdAt = tokenData.created_at`（`_registerToken` 传 `createdAtSec`，**秒**）→ 期望 `1700000000`。
- 实测（探针 P1）：`1700000000000`。所有买信号的 `metadata.tokenCreateTime` 均差 1000 倍，信号行对拍必失败。
- 修复：写 `token.created_at`（秒），不要乘 1000。

### B2 [T5/T6/T7][阻断] 执行失败 signal metadata 形状错（缺 `tradeResult`、多 `execution_reason/execution_error`）

- 位置：`backtest_runtime.rs:957-963`（买失败）、`1262-1266`（卖失败），误用 `backtest_io.rs:605-623` 的 `build_signal_status_update("failed", Some(result))`
- JS：
  - 买 `_evaluateBuyPath:3791`：`_bufferSignalUpdate(signalId, { executed:false, metadata:{ execution_status:'failed', tradeResult: result } })`
  - 卖 `_emitSellSignal:4305`：同款 `tradeResult: result`
  - `execution_reason/execution_error` 仅用于 `_updateSignalStatus`（门层失败等），不是执行失败分支。
- 实测（探针 P2/P3）：最终 signal metadata 无 `tradeResult`，却有 `execution_reason` + `execution_error`（PM 失败时两键均写入）。执行失败信号行的落库形状与 JS 不一致。
- 另：`to_signal_trade_result` 对早退失败（`余额不足或计算金额为0`）还多写 `message/error`（JS 该 ret 只有 `{success:false, reason}`）；修复 B2 时须同时对齐 `tradeResult` 对象形状。

### B3 [T5][阻断] 买成功后的毕业补卖竞态挂点缺失

- 位置：`backtest_runtime.rs:875-954`（买成功副作用在 `mark_entry_weak_zhuang`/burst/executed 更新后直接结束，没做毕业检查）
- JS：`_evaluateBuyPath` step 18 尾部（`BacktestEngine.js:3774-3786`）：`if (faState?.graduated || _graduatedTokens.has(addr)) { if (!_graduationSoldTokens.has(addr)) await _emitGraduationSell(...) }`；§4.6 #11 明确三挂点缺一不可。
- 实测（探针 P13：毕业事件先于买入 fire，token 因监控态未卖，随后买入成交）：Rust 只产生 `回放结束强平` 信号，没有 `毕业事件全清` 信号；JS 在买入成功点立即补卖。对后续价格变化/信号统计产生实质偏差。
- 修复：买成功分支补 `if fa.get_state(addr).graduated || state.graduated_tokens.contains(addr) && !state.graduation_sold_tokens.contains(addr) → emit_graduation_sell`。

### B4 [T5/T7][阻断] 零金额买失败 metrics 与 ERROR 日志不匹配；PM 异常日志缺失

- 位置：`backtest_runtime.rs:863-877, 955-974`；`backtest_exec.rs:253-330`（PM Err 分支无日志）
- JS：
  - `_executeBuy:4316-4318` 在 `amountInBNB <= 0` 时**直接 return**，不 `totalTrades++/failedTrades++`、不写 `买入失败(回放)` ERROR；`_evaluateBuyPath` 失败分支只走 buffer 更新。
  - PM 异常：`executeTrade:4688-4700` catch 写 ERROR `PM 交易异常(回放) | symbol dir msg`，随后 `_executeBuy` 再写 `买入失败(回放)`。
- 实测：
  - 探针 P3（`initialBalance=0`，buy amount=0）：Rust `metrics.total_trades=1, failed_trades=1`，日志含 ERROR `买入失败(回放) | TST reason=余额不足或计算金额为0`。JS 期望 0/0 且无该 ERROR。
  - 探针 P2（余额恰差手续费，PM 返回 `Insufficient cash balance...`）：Rust 有 `买入失败(回放)`，但无 `PM 交易异常(回放)`。
- 同类：卖/强平 `_executeSell` 早退 `无持仓` 时 JS 不计数，Rust runtime 仍无条件 `total_trades++/failed_trades++`；卖失败也缺 `卖出失败(回放) | symbol reason=...` ERROR。这些会影响失败路径日志锚点与完整性计数语义。

### B5 [T7][阻断] `BufferedReplaySink` 时钟站点错位：`TokenStatusUpdatedAt` 被 duration 多消费

- 位置：`backtest_io.rs:78-97`（`BufferClock` 对所有 `richer_core::Clock::now_ms()` 固定读 `ClockSite::TokenStatusUpdatedAt`）+ `write_buffer.rs:864,931`（`do_flush` 的 `t0` 与 `duration_ms` 各调一次）
- JS：`_doFlush` 的 `t0`/`durationMs` 用 `Date.now()`，属于 **ObservationOnly**（§7.2 表：flush `durationMs` 不逐位对比）；`TokenStatusUpdatedAt` 只给每条 token 状态更新取 `new Date().toISOString()`（§3.4/§3.6/§7.2）。
- 实测（探针 P7：`ScriptedClock` 仅给 `TokenStatusUpdatedAt=[5000]`，1 条 token status 更新）：`do_flush` 的 t0 先吃掉 `5000`，token update 拿到耗尽后的 `0` → `updated_at="1970-01-01T00:00:00.000Z"`；期望 `1970-01-01T00:00:05.000Z`。每次 flush 多消耗 2 个脚本值，直接破坏确定性脚本消费数与落库 `updated_at` 逐位。
- 连带问题：交付测试 `m2_t7_execution.rs:345-385` 以 `[10_000,20_000,30_000,40_000]` 期望 token status `20_000`，把错误行为固化了；应按 JS 语义（duration 走 ObservationOnly，token update 消费第一个 `TokenStatusUpdatedAt`）重写。
- 同类：`SiteEngineClock`/`BufferClock`/`StatsClockAdapter`/`add_token_status_update_direct` 均把 Clock `Err` 吞成 `0`/`"Invalid Date"`/`1970`（见 N9），违反 §7.2 A「脚本耗尽=显式失败」。

### B6 [T7][阻断] `experiments.stats` 写回仅 4 键、缺 `calculatedAt`；成功日志重复且提前打印

- 位置：`backtest_io.rs:562-583`（`calculate_stats` 丢弃 `ExperimentStats` 只返回 4 字段 `StatsWriteSummary`，并在此处先打 `收益统计已写入`）；`replay.rs:2266-2309`（用 4 键 json 调 `write_stats`，并再打一遍 `收益统计已写入`，且用 Rust `{:.1}/{:.4}/{:.2}` 格式）
- JS/权威 §4.1.4 / §5.2.5：
  - `experiments.stats` 规范键固定 9 个：`tokenCount, profitCount, lossCount, winRate, totalReturn, bnbChange, totalSpent, totalReceived, calculatedAt`（`stats/pnl_fifo.rs:222-236` 已有 `ExperimentStats::to_json()` 可直用）；`calculatedAt` 来自 Clock `StatsCalculatedAt`。
  - `收益统计已写入` 只在 `experiments.update({stats})` 成功之后打印一次；写失败打 ERROR `回测结束 stats 计算失败（终态不受影响）: ...`，不得先打成功行。
  - 日志数值格式必须走 `jsnum::to_fixed`，Rust `{:.1}` 等非 JS `toFixed` 语义。
- 实测（探针 P6）：写入值 `{"tokenCount":1,"winRate":100.0,"bnbChange":0.1,"totalReturn":100.0}`，缺 `profitCount/lossCount/totalSpent/totalReceived/calculatedAt`；探针 P3 日志可见 `📊 收益统计已写入` 连续两行。
- 另外 `BufferedReplaySink` 的 stats 读取强绑 `StoreTradesRepository`（内存写账本），不是 §5.4/§7.1 #23 要求的「录制 DB 分页响应（含行序/tie/错误码）真实查询」接缝；`42P01/PGRST116→[]` 等语义在该路径不可注入。

### B7 [T7][阻断] `portfolio_snapshots` cash/total 用 f64 丢失 Decimal 精度

- 位置：`replay.rs:1809-1837`（`build_snapshot_row` 用 `self.state.total_value()`/`self.state.cash` 转 `jsnum::number_to_string`）；`backtest_runtime.rs:435-458` `sync_state_from_exec` 把 Decimal 转 `to_number()` 存 f64
- JS：`BacktestEngine.js:4611-4637` `String(portfolio.totalValue || 0)` / `String(portfolio.cashBalance || portfolio.availableBalance || 0)`，`cashBalance/totalValue` 是 **Decimal**，`String(Decimal)` 输出 Decimal 精确字符串（§5.2.4）。
- 实测（探针 P5：`tradeAmount=0.1, price=0.3`，按 Decimal(20) 同算法现金应为 `99.89950000000000001`）：快照 `cash_balance="99.8995"`（f64 截断）。真实回放中非整除价格/手续费极常见，快照行字符串将与 JS 大面积不一致。
- 修复：`ReplayState.cash/total_value` 或快照生成直接读取 `BacktestExecution` 的 `Decimal`（`current_balance().value_of()` / PM `total_value` 的 Decimal 值）而不是 f64。

### B8 [T6/T7][阻断] 强平 trade `metadata` 多 `loopCount` 键

- 位置：`backtest_runtime.rs:1768`（`tmeta.insert("loopCount", ...)`）
- JS：`_forceSellAllRemaining:4597` 传 `{ signalId, timestamp: signal.timestamp.toISOString() }`，`_executeSell:4403-4418` 只补 `buyPrice, profitPercent, holdDuration, sellPercentage, [cardTrade]`；§5.2.2 明确强平 trade metadata 无 `loopCount`。
- 实测（探针 P4）：强平 sell trade metadata = `{"signalId":...,"loopCount":1,"timestamp":...,"buyPrice":0.5,"profitPercent":0,"holdDuration":-0.2,"sellPercentage":1}`；JS 期望无 `loopCount`。每次回放结束持仓强平都会产生该行，属高频落库形状偏差。

### B9 [T5/T6][阻断] `classifyExitKind` 落入 `"unknown"` 而非 JS `"other"`

- 位置：`backtest_runtime.rs:1163-1170`（`strategy` 为 `None` 时 `unwrap_or("unknown")`）；调用方：`emit_hard_exit_sell:1622` 传 `strategy=None`；公开 `emit_sell_signal:1705` 同样传 `None`
- JS：`_emitSellSignal:4262` 对所有卖路径执行 `classifyExitKind(strategy)`；`stall-sell-leg.js:121-136` 对无 `condition` 的硬出口/毕业/止损等价 strategy 返回 `'other'`。`lastExitKind` 会被 `mm_recovery_reentry`/回补腿消费。
- 实测（探针 P9）：止损触发后 FA marks 记录 `last_exit_kind:0xt:unknown`；JS 期望 `last_exit_kind:0xt:other`。
- 修复：`emit_sell_signal_body` 应从 `strategy_val`（或传入的显式 strategy 形状）计算 exit kind，而不是 `Option<&Strategy>` 缺省 `unknown`。

### B10 [T6][阻断] 时间止损 signal `reason` 未 `Math.round(timeSec/60)`

- 位置：`backtest_runtime.rs:1611-1612`（`mins = time_sec / 60.0` 直接传入 `stop_loss_time_strategy`，名称用 `js_number_display(mins)`）
- JS：`BacktestEngine.js:3837` `name: \`止损-持有超时仍亏损(${Math.round(this._stopLossTimeSec / 60)}min)\``
- 实测（探针 P9：`timeStopMinutes=1.5`→90s）：Rust 信号 `reason="止损-持有超时仍亏损(1.5min)"`，JS 期望 `... (2min)`。该 `reason` 会落库到 `strategy_signals.reason` 与 trade 归因展示。

---

## 3. 非阻塞缺陷（parity / 观测 / 边界）

| ID | 问题 | 位置 / 探针 | 说明 |
|---|---|---|---|
| N1 | normal 分支 blocked 原始 update 多 `executed:false` | `backtest_runtime.rs:690-700`；探针 P10 | JS normal 分支用 `_updateSignalMetadata` → `{metadata:{execution_status:'blocked', execution_reason:...}}`；Rust 用 `build_signal_status_update` 多写 `executed:false`。最终 pending insert 行因初始 `executed:false` 合并后相同，但 raw update/fixture 对拍与逐条 sink 观察不一致 |
| N2 | 多处日志文案/级别/缺失不对齐 | 见下 | BuyEval 缺 `earlyReturn/age/tick`；SellEval 缺 symbol/`（去抖确认后）`/profitPercent；买入成功日志格式差（缺 symbol/卡数/余额、amount 来源）；`PM 交易异常(回放)`/`卖出失败(回放)`/`异常(回放)` 缺失；`StopLoss` 日志缺失；统一门层 `🧮 因子过滤门层 ... 放行/拒 code`、FP/TPA/AF/cheat 拒买日志缺失；normal 丢弃日志 tag `SignalGate` vs JS `BuyEval`；强平/部分卖/完成对日志用 raw 数值而非 JS `toFixed(2)/(0)/(6)/(4)`（`backtest_runtime.rs:1041-1046,1220-1251`、`replay.rs:2700` 等） |
| N3 | 统一门层异常分支行为不同 | `backtest_runtime.rs:765-786` | JS `_gateLayerEvaluate` 未 catch，异常传播到 `_runBuyEvaluation` catch 打 ERROR `回放买腿评估异常: ...`、signal 保持未执行未写 failed；Rust catch 后打 WARN `因子门异常: ...` 并写 `execution_status=failed` 后返回。错误路径文案/级别/状态落库均不同（且 `因子门异常` 被 §5.5 完整性检查 substring 计数） |
| N4 | 买信号行构建失败被静默吞 | `backtest_runtime.rs:489`（`let _ = do_evaluate_buy_path(...)`） | `build_signal_row` 的 `?` 错误（例如无效时间）最终被丢弃，不记 `信号保存失败 \| symbol msg`；JS `_evaluateBuyPath:3170-3180` 有 catch + ERROR |
| N5 | `execute_buy`/`_execute_sell` 未自行注入 metadata 字段 | `backtest_exec.rs:404-496,501-570` | JS `_executeBuy` 覆盖 `metadata.timestamp` 并追加 `pointTypeCardQuota/cardTrade`；`_executeSell` 覆盖 `timestamp` 并追加 `buyPrice/profitPercent/holdDuration/sellPercentage/cardTrade`。Rust 依赖 caller 预填（runtime 当前已填；直接 API/独立单测与 JS 形状不符；`timestamp=None` 时 Rust 还会沿用 metadata 里的旧 `timestamp`，与 JS 覆盖为 `undefined` 不同） |
| N6 | `execute_trade` 缺 `price \|\| position.currentPrice` fallback；`signalId` 空串未 `|| null`；PM 错误无日志 | `backtest_exec.rs:253-330` | JS `executeTrade:4655-4658`；Rust 直接使用 0 价，且 `None`/空串语义略异；PM `Err` 时不写 `PM 交易异常(回放)` |
| N7 | Trade 零/非有限金额字符串为 null | `backtest_exec.rs:107-121,312-314`；探针 P8 | JS `String(inputAmount)` → `"0"`/`"NaN"`（真值字符串）→ row `"0"`/`"NaN"`；Rust `truthy_amount_str` 输出 `null`（price=0 等直接 API 路径可达） |
| N8 | 累亏闩锁/锁 token/卡账本边界 | `backtest_runtime.rs:1172-1198` | `cum_loss_totals` 仅在 `cum_loss_lock_pct` 配置时更新，且缺 JS 的「非有限时用最新价/token.buyPrice 回算」；日志文案不同。`lockTokenAfterSell` 取自 `Option<&Strategy>`，public `emit_sell_signal` 路径（strategy=None）忽略 strategy_val 中该字段。`buyPrice/holdDuration` 的 0 值 truthy 边界与 JS 略异。`emit_sell_signal_body` 的 `latestPrice` 检查先于日志（JS 先日志后检查） |
| N9 | Clock/ID 脚本耗尽被吞（§7.2 A 硬契约） | `backtest_exec.rs:282-283,587-589`（Trade/Signal 回退字面量 `"trade"`/`"signal"`）；`backtest_io.rs:58,93-95,111,465-468`（`0`/`""`/`"Invalid Date"`）；`stats/pnl_fifo.rs:398-401`（`1970-...`） | 未回落系统钟，但把耗尽错误静默转成 0/空串/字面量，可能导致重复 PK 或错误时间而不失败。应显式失败（Err/panic 仅在测试/脚本实现） |
| N10 | WriteBuffer 次要偏差 | `write_buffer.rs:864,931,886-921` | 阶段二用「三表 round-robin 串行」而非 JS `Promise.all` 并行（§3.4；输出集合/计数一致，耗时/调用交错属 observation，但若 fixture 录制 JS mock 完成序会不一致）；`db_call_with_retry` 退避 delay 用 `jsnum::round` 转整数（JS `setTimeout` 小数毫秒语义）；`DbError` 缺 `statusCode` 字段；`StoreTradesRepository` 以原始 `created_at` 字符串排序（混用 `Z`/`+00:00` 时有风险）且是内存账本 |
| N11 | `RuntimeInit` 死字段 / 透传缺口 | `backtest_runtime.rs:82-84,103-149` | `tpa_gate`、`tpa_load_active` 未消费；`bundle.premise_leg_ids` 未进入 `RuntimeInit`；`experiment_config` 未消费；`sell_point_type_active/policy`、`factor_sell_filter`、`premise_by_type` 目前均未接线（对应 T6 缺口） |
| N12 | `emit_sell_signal_body` 稳定顺序/日志顺序 | `backtest_runtime.rs:1170-1235` | 先 `mark_last_exit_kind` 后 `clear_buy_state`（JS 相反；当前 FA `clear_buy_state` 不清 lastExitKind，暂无可观察差异，但顺序不一致，未来字段可能踩坑） |

---

## 4. 未完成缺口（不按本次阻断处理，但不得当已 PASS）

### 4.1 T5 规格内未完成项

1. **FP 拒绝重试 / resume 未实现**：`fp_retry_due`、`try_fp_retry` 固定返回 `false`（`backtest_runtime.rs:1511-1532`）；`evaluate_buy_path` 无 `opts.resume`，无 `metadata.fpRetry`、无重评间隔/预算/过期状态机、无 `opts.resume.gateLayer` 直传。§10 T5 范围明确包含 `_fpRetry*`/resume。当前是静默 false，**不是 fail-loud**。
2. **前提确认挂点**：`_premiseLegYields` 让位、`_premiseThrottleUnanchor`、`_premiseArmAtFill` 均缺（`premise_observe/confirm_gate` 直接返回 `None/Pass`，`backtest_runtime.rs:1534-1554`）；`premise_by_type/premise_leg_ids` 未传入 runtime。
3. **TPA 门未接线**：`AnalysisGateServices { tpa: None }`（`backtest_runtime.rs:1408-1412`）；`build_gate_services` 不构造 `TpaGateService`，不注入钱包 tick 索引/profile；任何 `policy.tpaCheck:'active'` 的点位类型会得到 `tpa_service_absent`（fail-open 放行 + 无 `tpaFactors` 快照），与 JS 构造 `_tpaGateService` 的行为不一致。当前主包无 active tpaCheck（T397 裁定）所以不影响主包，但 U1 通用性未完成。
4. **`_runBuyEvaluation` 其他未验证/未覆盖**：cheap pre-screen/mayTrigger/triggerOnly code path 存在，但交付测试/独立探针均未构造 `buy_trigger_keys` + `trigger_cheap_keys` 做 JS 对拍；无 FP/T110 失败日志/metrics 细项（perf counters 如 `fireCheapBuild/fireCheapEval` 未实现）。

### 4.2 T6 未实现（按研发 commit 承认的范围；但注意均为静默 no-op，非 fail-loud）

1. **策略卖腿评估未接线**：`evaluate_sell_path` 直接返回 `TradeOutcome::fail("卖出策略评估未接线")`（`:1625-1634`），且 `replay.rs` 调用点 `let _ = ...` 丢弃结果，无日志/计数。因此卖腿策略评估、`factorSellFilter`（`sell-gate-layer`/`factor-sell-filter`）、`sellPointType` 分类与 `sellGateLayer/sellPointType/sellDebounce` metadata、卖腿 cooldown/maxExecutions、`stallClose` metadata 全部不可达。
2. **卖确认去抖**：`on_sell_debounce_fire` 空实现（`:1636-1645`），确认窗 fire 后不会 `_reconfirmAndSell`。
3. **stall / burst / premise 扫描**：`scan_stalled_sell_legs`、`scan_burst_cooldown`、`scan_premise_exit` 全空（`:1647-1649`）；`run_inner` 首 tick 断流路径（`replay.rs:2359`）还直接调 `self.hooks.scan_stalled_sell_legs` 而非 runtime dispatch，属潜伏接线缺陷。
4. **硬出口**：`hard_exit_hit` 只实现 `StopLoss`；`FirstBlock` 调 `get_first_block_buyer_exit` 后**丢弃命中恒 false**（`:1579-1585`）；`NoBuy/SlamNoCover/PostFillWash/PostFillRtWave` 走 `_ => false`（`:1586-1589`）。`emit_hard_exit_sell` 仅支持 StopLoss/FirstBlock，其余返回 `tradeOutcome::fail("硬出口{}未实现")`（但不会到达）。当前主包含 `market_maker_regular_pit`（firstBlock/noBuy/slam/postFillWash/postFillRtWave 启用）与 stall/burst/premise 机制，Rust runtime 跑当前包会实质漏掉这些退出。
5. **`_premiseArmAtFill`/去抖/`_premiseEvaluateSellPath`/撤回合计** 全部缺失；`_reconfirmAndSell` 缺失；`burstCooldown` 卖腿缺失。
6. **`emit_sell_signal_body` strategy 信息未从 `strategy_val` 读取**：`classify_exit_kind`/`lockTokenAfterSell` 依赖 `Option<&Strategy>`，graduation/hard exit/公开 hooks 路径传 `None`（见 B9/N8）。

### 4.3 测试 / fixture / 生产接线缺口

1. **T5/T7 规格 fixture 全缺**：`rust/fixtures/backtest/` 无 `M2-T5`/`M2-T6`/`M2-T7` 目录，`fixture-index.json` 无 `bt-t5-buy-001`、`bt-t5-skip-normal-001`、`bt-t5-resume-001`、`bt-t5-unified-v2-001`、`bt-t5-u3-pure-001`、`bt-t7-fee-001`、`bt-t7-write-buffer-001`、`bt-t7-stats-001`、`bt-t7-rows-001` 及 `bt-quirk-legacy-default-meta`/`wscfg`/`buy-meta-factors`/`pm-fee`/`pm-bnb`/`pm-no-mtm`/`snapshot-zero`/`wb-off`/`stats-fifo` 等；也无 `coverage-matrix.json`/`bt-arm-*` 映射。
2. **交付测试覆盖薄**：`m2_t5_buy_path.rs` 仅 3 项（U3 全流程、normal 默认 skip、U1 services 构造 + 调过），未测 `writeNormalSignals=true`、cheap/triggerOnly、T110、trigger 计数/排除、U1 拒绝路径、TPA/premise/FP retry；`m2_t7_execution.rs` 仅 5 项，未测失败路径/零金额/快照精度/强平 metadata/stats 9 键/日志次数，且把 BufferClock 错位消费写成期望（B5）。测试使用自造 `SeqIds`（非 fixture `idScript`/`clockScript`），无法证明逐位 exact。
3. **生产入口未接**：`BacktestRuntime`、`BufferedReplaySink` 仅在 `m2_t5_buy_path.rs`/`m2_t7_execution.rs` 构造；`richer-cli/src/backtest.rs` 仍是 `SkeletonEngine`（未接 `ReplayEngine`/runtime）；无 DB `ReplaySink`/PostgREST 写适配（`SupabaseWriteSink` 已有但未接）；stats 读内存 store 而非录制 DB 分页（B6 末尾）。按 ledger 属 T8/T9/DB adapter pending，但不是「T5/T7 已完整落地」。
4. 无明显宿主路径硬编码（新文件无 `/Users/`、`/home/`、`hostname`、`/private/tmp`）；无 panic/unwrap/expect/todo/unimplemented/系统钟/随机/网络调用（全 crate 扫描）。

---

## 5. 回归与纪律验证

| 项 | 结果 |
|---|---|
| `cargo test -p richer-backtest -p richer-engine --offline`（隔离快照，clean tree，无探针） | **553 passed / 0 failed / 2 ignored**（62 个 test result；`m2_perf.rs` 2 ignored 为既存）|
| `cargo test -p richer-cli --test m2_t8_cli --offline` | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --all-targets --offline` | **exit 0，0 warning** |
| 静态纪律（`richer-backtest/src` 全量） | 无 `SystemTime::now`/`.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`/`rand::`/`Uuid::new_v4`/`reqwest`/tokio 网络；外部输入走 Clock/IdGenerator/Sleeper/WriteSink/ReplaySink 注入（耗尽吞错见 N9） |
| 快照状态 | `/private/tmp/qa-m2-t5-t7` 收尾 `git status` 为空；main 工作树未改动（仅按任务写本报告） |
| 探针独立验证通过的正向项 | T5：U3 全流程（signal/trade/token 行、preBuyCheckResult `reason='跳过购买前检查'`、trendFactors/factors、force sell）；normal 默认 skip（0 insert/0 trade、totalSignals+1）；U1 门层构造仅 `signalGateReal && unified_gate_layer && 任一 gate module`（U3=false；p12）；U1 真实门层通过/拒绝（quiet_hold_low_turnover：点分类 + `pointType` + 五段 `factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint` + `gateLayer` + `signalGate`；拒绝 gateLayer.pass=false、无 trade、failed+reason；通过 gateLayer.pass=true、执行买入、executed=true update；探针 p11 通过）。T7：`calculate_buy_amount` 全部规格探针值；0.5% 费/现金/持仓/均价/总估值（99.8995→99.924375→99.94925）；部分卖/全清 `close_return=(-50,-0.05)`；卡牌 quota/cardTrade/cardLedger（4→6）；Q-WB-OFF 更新丢失 + 直写；Trade/TradeSignal 键/ID/created_at/executed_at（Clock 注入）；余额不足文案；WriteBuffer 11 项（opts 强转表、瞬断判定表、metadata 合并/跨批、swap/空 flush、分批/阶段、重试 WARN/ERROR/降级诊断、并发池、token 顺序/updated_at、phase 全序、upsert 降级）全过 |
| 未调旧链确认 | `backtest_runtime.rs`/`replay.rs`/`exec`/`io` 无 PreBuy/EarlyParticipant/SameName/Narrative/GMGN/旧四挂点/`_evaluatePermanentBlock` 调用或 stub（仅 M3 `FactorChecksPreBuyJudge` 因子路径与纯 `prebuy.rs` 投影）；未构造门服务仅 U3/signalGateReal=false |

---

## 6. 关键证据（探针 → 实际）

| 探针 | 断言（JS/spec 期望） | 实测（`b0e5378b5`） |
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

## 7. 修复建议优先级

1. **先修阻断 B1/B2/B3/B10/B9/B8/B4**（均为 `backtest_runtime.rs`/`backtest_exec.rs` 局部问题，改动小、影响所有信号/交易/快照行）：`tokenCreateTime` 秒、失败 metadata `tradeResult`、失败分支 metrics/log、毕业补卖挂点、exitKind 从 strategy_val 计算、时间止损 `Math.round`、强平去 `loopCount`、PM/卖出失败 ERROR 日志。
2. **修 T7 接缝 B5/B6/B7**：拆分 BufferClock（duration 用 ObservationOnly，不让 `TokenStatusUpdatedAt` 被 t0/duration 消费）；`calculate_stats` 返回完整 `ExperimentStats` + 统一 `to_json()` 写回；成功日志移到 write 成功后且只打一次、用 `jsnum::to_fixed`；快照直接用 Decimal 字符串；stats 读取接缝支持注入录制 `TradesRepository` 页（含 42P01/PGRST116）。
3. **补齐确定性硬契约**：所有脚本 Clock/Id/统计时间耗尽路径显式返回 Err，不再 `0`/`""`/`"1970"`/`"signal"`/`"trade"` 兜底（N9）；重写 `m2_t7_execution.rs` 中固化的错误 `TokenStatusUpdatedAt` 期望。
4. **T5/T6 收口**：实现或明确登记缺口为未完成（不要把静默 no-op 称为 fail-loud）；FP retry/resume、TPA 服务接线、premise 挂点、T6 卖路径/硬出口/去抖/stall/burst/sell-filter 按切片补齐并登记 fixtures/coverage；生产 CLI/DB sink 接入后再做 T9 端到端对拍。
5. **补交付物**：按 §10 补齐 `bt-t5-*`/`bt-t7-*`/quirk fixtures、`clockScript`/`idScript` 与 `fixture-index.json`/coverage 映射；以独立探针（本报告探针集）纳入回归锁，防回归（尤其是 B1/B2/B5/B6/B7/B8/B9/B10）。
