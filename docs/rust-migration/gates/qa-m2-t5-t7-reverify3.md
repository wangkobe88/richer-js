# M2 T5 / T6 / T7 复验三报告（FP retry F1–F7 修复）

- 对象：`richer-backtest` M2-T5（买路径/premise/FP retry/resume/TPA）、M2-T6（卖路径/硬出口/扫描）、M2-T7（执行账本/写库/统计）
- 复验基线：**main `ec043f56a`**（含 F1–F7 修复 `e91f956d4`/合并 `ec043f56a`；此前上一轮基线 `855933b96` 的 R1–R5、FP retry、TPA 接线、M5-T9/M2-T9 等）
- 工作仓库：`/Users/nobody1/Codes/richer-js`（仅写本报告；未改其它文件、未 commit/push）
- 隔离快照：`/private/tmp/qa-m2-t5-t7-r4-ec0`（`git archive ec043f56a`；收尾 `git status` 干净）
- 独立探针（编译运行后已移出快照，副本保留 `/private/tmp/qa-reverify-ec0-probes/`）：
  - `qa_probes_r2.rs`（T5/T7 13 探针）
  - `qa_probes_t6_old.rs`（T6 7 探针）
  - `qa_reverify_probes.rs`（44 探针：B1–B11、R1–R5、T6 全项、T7、FP retry 全链、F1–F8、TPA）
- 编译 target：`/private/tmp/qa-m2-t5-t7-r4-target`、`/private/tmp/qa-m2-t5-t7-r4-target-warn`（已清理）
- 对照基线：规格 `backtest-engine.md` §4.2/4.3/4.4/5/7.2/10/11、`tick-cache-writebuffer-stats.md` §3/§4；JS `BacktestEngine.js` / `AbstractTradingEngine.js` / `FpRetryTracker.js` / `entry-premise.js` / gate-layer / TPA service 等

## 1. 结论摘要

| 切片 | 结论 | 说明 |
|---|---|---|
| **M2-T5 买路径 + premise + FP retry/resume + TPA** | **PASS（已交付切片）** | F1–F7 修复经独立探针逐项确认：F1 entryActivity 原信号锚、F2 recordStrategyExecution、F3 毕业补卖竞态、F4 skip 不写 metadata、F5 重评门层 anchorMs=Some(tickNow) 无未来 tick 泄漏、F6 重评仍拒写 failed status、F7 markBuyFire/clear、burstCooldownArm、normal blocked 分支（核心阻断语义）均通过；FP retry 状态机全链（登记/200ms/30s/条件翻假/attempts/耗尽/通过续跑/真实门层）通过；B1–B4、R1–R3 保持闭合。残余仅剩非阻断项：F8（retry 分类转 normal 时的 attempt 记账/pending 记序为边缘 parity，与 JS 不同但同样不交易）、pointType raw update 顺序、markRebought/burst armed=true 未构 fixture、TPA active 未可端到端验证、交付测试缺 FP resume 专项（详见 §5/§7） |
| **M2-T6 卖路径/硬出口/扫描** | **PASS（保持）** | R1–R5 修复保持；B2/B8/B9/B10/B11 闭合；T6 全项独立探针（evaluate_sell_path/去抖/冷却/fsf 冷却/maxExecutions/卖点类型/sellGateLayer/fsf 行与去重/5 硬出口/stopLoss/stall/burst/premise scan/卡牌/exitKind）通过 |
| **M2-T7 执行/写库/统计** | **PASS（保持）** | T7 探针全过（Decimal 快照、stats calculatedAt/日志/失败日志、BufferClock、无持仓不计数）；残余非阻断/未完成（N9、stats 内存账本、CLI SkeletonEngine/DB sink、fixtures/coverage）与上轮一致 |

**总体：T5 PASS（已交付切片）/ T6 PASS / T7 PASS；F1–F7 全部闭合，无新增阻断缺陷；非阻断残余与未完成缺口见 §5–§7。**

---

## 2. F1–F7 复验（全部闭合）

| ID | 修复点（`e91f956d4`） | 独立探针实测（ec043f56a） | 状态 |
|---|---|---|---|
| **F1** 续跑 `mark_entry_activity` 用原信号登记时刻 | `fp_retry_try_inner` 传 `pending.registered_at` → `resume_after_gate_pass(entry_activity_at)` → `mark_entry_activity(token, entry_activity_at)`（`backtest_runtime.rs:1633,2085-2090,1732`） | `reverify2_fp_retry_resume_entry_activity_anchor` 通过：Rust 锚=`2023-11-14T22:13:20.200Z`（原 fireTs/registeredAt），与 buy signal `created_at` 一致（不再是重评 21.000s） | **闭合** |
| **F2** 续跑成功记 `record_strategy_execution` | `resume_after_gate_pass` 成功分支调用 `state.token_pool.record_strategy_execution(token, "bsc", strategy.id, now_ts)`（`backtest_runtime.rs:1728-1736`） | `reverify2_fp_retry_resume_records_strategy_execution` 通过：`get_strategy_execution("0xt","bsc","buy_gate")` → `count=1` | **闭合** |
| **F3** 续跑买成功毕业补卖竞态 | `resume_after_gate_pass` 尾部补 `graduated_now` 检查 + `graduation_sold_tokens` + `emit_sell_signal_inner`（`backtest_runtime.rs:1790-1816`） | `reverify2_fp_retry_resume_graduation_race` 通过：毕业事件于 tick1 消费（未买），tick2 重评通过续跑买入后立即卖出 `毕业事件全清`（不再仅强平） | **闭合** |
| **F4** 条件翻假 skip 不写 fpRetry metadata | 删除 `fp_retry_try_inner` skip 分支的 `update_signal_fp_meta`（仅 `note_skip` + debug 日志）；skips 只在 attempt/expired/exhausted 更新携带；交付测试 `t5_fp_retry_expired_and_condition_flip_skip` 已更新为 skip 后无 updates | `reverify2_fp_retry_skip_metadata_js_parity` 通过：tick1 拒 + tick2 翻假 skip 后 metadata.fpRetry 保持 `{budget:2, firePriceBnb:1.0, signalCreatedAt:20.200Z, attempts:[]}`（无 skipped，骨架未丢）；expiry 仍携带 skipped=1（`reverify2_fp_retry_spacing_horizon_skip_expiry` 通过） | **闭合** |
| **F5** 重评门层 `anchor_ms=Some(tick_now)` 防前视 | `fp_retry_try_inner` GateLayerContext `anchor_ms: Some(tick_now)`（`backtest_runtime.rs:1979`） | `reverify3_fp_retry_gate_anchor_no_future_leak` 通过：ticks 含 tick1(t0)、tick2(t0+1000 重评 pass)、未来 tick3(t0+5000)；buy signal `metadata.gateLayer.snapshot.anchorTickCount=2`（仅 ≤重评 tick 的 2 条，未来 tick 未泄漏；旧 None 会=3） | **闭合** |
| **F6** 重评仍拒写 `status_update` failed | `fp_retry_try_inner` 重评后写 `gl.status_update` → `build_signal_status_update("failed", ...)`（`backtest_runtime.rs:2026-2032`） | `reverify3_fp_retry_retry_reject_writes_failed_status` 通过：budget=1 首拒 + 重评拒，捕获到 2 条 `{executed:false,metadata.execution_status:'failed'}` 更新（首评 + 重评），重评条含 `execution_reason`/`execution_error` | **闭合** |
| **F7** 续跑成功副作用/分支 | `resume_after_gate_pass` 补 `mark_rebought`（repeat）、burst arm/`burstCooldownArm` metadata（传 `gl.t189_sbw_burst`）、`try_fp_retry` 前后 `mark_buy_fire`/`clear_buy_fire`；`fp_retry_try_inner` 补 normal blocked 分支与 pointType 更新前置（`backtest_runtime.rs:1633-1818,1922-1988,2958`） | `reverify3_fp_retry_resume_mark_buy_fire_and_clear` 通过（buy_fire≥2、clear_fire≥2：首评+重评各一次）；`reverify3_fp_retry_resume_burst_cooldown_arm_metadata` 通过（armed=false 路径写 `burstCooldownArm:{armed:false}` 且未 arm）；`reverify3_fp_retry_resume_normal_blocked_branch` 实测最终 `pointType.type="normal"`、`execution_status="blocked"`、`execution_reason="未归入任何点位类型（丢弃不交易）"`、无交易（核心阻断语义正确）；残余见 §5 F8（attempt/pending 记序） | **闭合（核心）**；F8 非阻断边缘 parity |

### FP retry 全链回归（真实 U1 quiet_hold 门层 fixture）

- 通过：构造接受 `fpRetry` + `fp_retry_register`；门拒登记骨架 metadata（budget/firePriceBnb/signalCreatedAt/attempts:[]）；200ms spacing（1050/1199 不到点，1200 到点）；30s 严格过期（31000 未过期，31001 expired + pending 清除）；条件翻假 skip 不烧预算/pending 保留/不写 metadata；expiry metadata `{expired:true,budget,attempts:[],skipped:1}`；真实门层重评仍拒 attempts reason `因子门拒买（…）`/budget=1 耗尽 exhausted=true；reject→pass attempts n1 reject/n2 pass；通过 resume 复用原信号行（无新 insert）、`triggerNo=1`（不耗新触发）、trade `signal_id`=原信号 id、created_at=重评 tick、metadata `execution_status=executed`/`gateLayer.pass=true`/`attempts=[{n:1,verdict:'pass',reason:null,at}]`；metrics total/executed/trades 正确。

---

## 3. 前次全量探针回归

| 探针集 | 结果（ec043f56a） |
|---|---|
| `qa_probes_r2`（前次 T5/T7 13 探针） | **13/13 通过**（B1 tokenCreateTime 秒、B2 失败 metadata/tradeResult/早退 reason-only/PM ERROR、B3 毕业补卖竞态、B4 零金额不计数/PM ERROR、B5 BufferClock、B6 stats 9 键/calculatedAt/单次日志/失败 ERROR、B7 快照 Decimal、B8 强平无 loopCount、B9 exitKind、B10 时间止损 2min、P10 normal blocked raw、P11 U1 门层、P12 U3 无门服务、P13 毕业补买、N7 零金额字符串） |
| `qa_probes_t6_old`（前次 T6 7 探针） | 6/7 通过；唯一失败 `t6_fail_loud_premise_and_fp_retry` 为已过时旧 fail-loud 期望（premise/FP retry 现已实现，非缺陷；新探针按新语义通过） |
| `qa_reverify_probes`（44 探针） | **43 通过 / 1 失败**（唯一失败=§5 F8 非阻断边缘 parity）；覆盖 B1–B11、R1–R5、T6 全项、T7、FP retry 全链、F1–F7 |
| R1–R5 保持 | 全部通过（超时不锁 failed/条件复真确认、未确认前提跳过三硬出口、due 不跳过止损顺序、stall weak_zhuang 标记、burstCooldownInfo 不写 metadata + 三批次 reason） |
| T6 保持 | 全部通过：去抖/冷却（成功+fsf 拦截起算）/maxExecutions/卖点类型/sellGateLayer/fsf 行与去重/5 硬出口/stopLoss/stall/burst/premise scan/卡牌 sizing/exitKind |
| T7 保持 | 全部通过：snapshot Decimal、stats calculatedAt/日志/失败日志、execute_sell 无持仓不计数、BufferClock、Q-WB-OFF 等 |

---

## 4. TPA （构造 PASS / active 行为仍为未验证缺口）

- 真实 `TpaGateService` 构造接线保持：`reverify2_tpa_service_constructed_in_u1` 通过（`has_tpa_service=true`）；`ensure_pull_index` 仍预载 wallet/token ticks。
- 上轮列明的 active 缺口仍存在（非本轮 F1–F7 范围，但必须在 T5 残余中列明）：
  1. registry `point_types_v1.json` 仍无任何 `policy.tpaCheck:'active'` 类型（T397 裁定），无自然入口/natural fixture；
  2. runtime 新建的 `TpaGateService` 未注入 `token_profiles`（`TpaDeps` 无 profile store，构造时 `token_profile_cache` 为空），而 `gate_orchestrator.rs:804` 调 `tpa.evaluate_memory(...)`；有持仓者且 cache miss 时返回 `DB token_profiles repo unavailable (memory path)`，与 JS 用预载 `token_profiles` 的 active 判定不一致；`RuntimeInit.tpa_load_active` 与 load pipeline 的 TPA 预载结果仍未接到 runtime 服务。
  3. 无 TPA active 端到端测试/fixture。

---

## 5. 非阻断残余 / 新增观察（不影响 T5 PASS 结论，但需列明）

### F8 [T5 FP retry 边缘 parity·非阻断] 重评分类转 `normal` 时 Rust 在 gate 重评/recordResult 之前短路

- 现状：`fp_retry_try_inner` 在分类出 `normal` 后直接写 `pointType` + `{execution_status:'blocked', execution_reason:'未归入任何点位类型（丢弃不交易）'}` 并 `return true`（`backtest_runtime.rs:1950-1968`），**不执行 gate 重评、不调用 `recordResult`、不消耗预算/attempts**；pending 保留（每 tick 可再次进入）。
- JS：`__fpRetryTickInner` 先 `_classifyPointType` → `_gateLayerEvaluate`（normal policy `{}` 仍走全门）→ `recordResult`（primary≠fp 记 pass 并清 pending；primary=fp 记 reject 耗预算）→ 若 pass 才 `dispatchResume`；`_evaluateBuyPath` resume 在门链段先落 pointType，再在 `if (_ptInfo.type==='normal')` 分支写 blocked 并返回（不再看 gl.pass）。即 JS 的 normal blocked 在 `recordResult` 之后，attempt/pending/预算行为与 Rust 不同；且若 JS 重评 primary=fp 拒，JS 保持 failed（不写 blocked），Rust 仍写 blocked。
- 探针 `reverify3_fp_retry_resume_normal_blocked_branch`：最终 pointType normal/execution_status blocked/无交易均正确，但 `fpRetry.attempts` 长度=0（JS 按重评结果至少 1 条）；失败。
- 影响：仅当“触发时分类为非 normal、重评时因子漂移到 normal”的罕见边缘；两边均不交易、均阻断，无资金/持仓风险；影响 signal metadata 的 attempts/blocked 形状与 pending 生命周期（Rust pending 残留至 30s 过期）。建议把 normal 判定移到 `recordResult` 之后（或在 gate 重评后按 JS 记一次 attempt），归入后续小修。

### 其他观察（非阻断）

1. **pointType update raw 顺序**：Rust 在 `fp_retry_try_inner` 先写 pointType 再 gate meta；JS 的 gate meta 在 `__fpRetryTickInner` 的 `_gateLayerEvaluate` 已同步入 buffer，resume 后才写 pointType，故 raw update 序列为 gate→fpRetry→pointType（Rust 为 pointType→gate→fpRetry）；最终合并 metadata 相同（键集/值一致，对象键序无关），仅逐条 sink 观察差异。
2. **F7 未构 fixture 的两支**：`markRebought`（`buyPhase:'repeat'` 续跑）与 burst `armed:true`（gate outcome `t189_sbw_burst=true`）在代码 diff 中存在（`backtest_runtime.rs:1741-1761` 由 `gl.t189_sbw_burst` 驱动），本轮未独立构造 fixture（armed=false 路径与 markBuyFire/clear 已验证）；如实列为代码级复核未 fixture 覆盖。
3. **TPA active**：见 §4。
4. **日志细节（N2）**：FP 拒后登记日志（JS `FP 拒后挂起重试 | budget=... signalId=...`）、重评通过/仍拒日志文案/次数、BuyEval/SellEval/硬出口/停止/强平数值格式等仍与 JS 文案不完全一致（不影响行为/状态）；`emit_signal` 等既有 N2/N3/N4/N5/N6/N8/N10/N12 维持上轮登记。
5. **首 tick stall 直调 hooks**（`replay.rs:2435` 首 tick 调 `hooks.scan_stalled_sell_legs` 非 runtime dispatch）仍存（首 tick 无持仓，暂不可观察）。
6. **强平失败分支**仍缺 `卖出失败(回放)`/PM 失败 ERROR 日志。

---

## 6. 测试 / fixture / 生产接线缺口（与上轮一致，T6/T7 PASS 的非阻断范围）

1. **交付测试缺口**：`m2_t5_buy_path.rs` 12 项；R1 有交付单测（`t5_premise_observe_confirm_and_timeout`）、R5/B11 metadata 有交付断言、FP skip/expiry 有 `t5_fp_retry_expired_and_condition_flip_skip`；但 **R2/R3/R4、FP retry/resume set（F1–F8）、TPA active、U1 端到端 fixture 均仍无交付专项测试**（仅本轮独立探针覆盖）。
2. **fixtures/覆盖**：`rust/fixtures/backtest/` 仍无 M2-T5/M2-T6/M2-T7 目录（现有 M2-T2/T3/T4/T9 等）；`docs/rust-migration/gates/m2-coverage-report.json` 为 `pass=false / INCOMPLETE (honest diff)`（independent missing 29/7/119/490）；无 T5/T6/T7 专项 fixture/coverage-matrix。
3. **生产入口**：`richer-cli/src/backtest.rs:815` 仍 `SkeletonEngine::new(...)`；`ReplayEngine`/`BacktestRuntime`/`BufferedReplaySink`/`SupabaseWriteSink` 未接 CLI/DB（T8/T9）。
4. **T7 非阻断**：N9 时钟/ID 脚本耗尽吞错（`SiteEngineClock`/`BufferClock`/`StatsClockAdapter`→0、`EngineIdsAdapter`→`""`、`execute_trade`/`build_signal_row` 回退字面量、stats `calculatedAt` 1970）；stats 读取仍 `StoreTradesRepository` 读内存账本（`backtest_io.rs:271-328,583`），非录制 DB 分页；`SupabaseWriteSink` 未接线。
5. **T6 非阻断**：N2 日志、N8 累亏/锁边界、首 tick stall、强平失败日志、T6 专项 fixtures 缺。

---

## 7. 回归与纪律验证（`ec043f56a` 隔离快照）

| 项 | 结果 |
|---|---|
| `cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline`（clean tree，探针已移出） | **597 passed / 0 failed / 2 ignored**（2 ignored=`m2_perf.rs` 既存；m2_t5_buy_path 12、m2_t7_execution 5、m2_t9_fixtures 9） |
| `cargo test ... -p richer-cli --test m2_t8_cli --offline` | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --all-targets --offline` | **exit 0，0 warning** |
| 静态纪律扫描 `richer-backtest/src` | 无 `SystemTime::now`/`.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`/`rand::`/`Uuid::new_v4`/`reqwest`/`TcpStream`/`tokio::net`/`std::net`；无宿主路径；仅 `write_buffer.rs` 抽象 `PostgrestClient` trait 与 `SupabaseWriteSink` 泛型适配（零真实 DB/网络） |
| 独立探针结果 | `qa_probes_r2` 13/13；`qa_probes_t6_old` 6/7（1 过时 fail-loud）；`qa_reverify_probes` 44 项：**43 过 / 1 失败**（唯一失败=F8 非阻断边缘 parity） |
| 快照状态 | `/private/tmp/qa-m2-t5-t7-r4-ec0` `git status` 为空；临时 target 已清理；main 仅新增本报告 |

---

## 8. 建议（非阻断/后续）

1. 修 F8：将 `fp_retry_try_inner` 的 normal 判定移到 gate 重评 + `recordResult` 之后（与 JS `__fpRetryTickInner`→resume 顺序一致），避免 pending 残留与 attempts 缺失；同时可统一 pointType update 的 raw 顺序（可选）。
2. 补交付测试/fixture：把 F1–F8、R2/R3/R4、TPA active、U1 端到端加入交付回归；补 `bt-t5-*`/`bt-t6-*`/`bt-t7-*` fixtures 与 coverage；补齐 T9 coverage diff=0。
3. TPA active 收口：把预载 `token_profiles` 注入 runtime `TpaGateService`（或 profile repo/cache），并补 tpaCheck active 夹具验证 `tpaFactors`/门决策。
4. T7/T8/T9：N9 脚本耗尽显式 Err、stats 录制 DB 分页接缝、生产 CLI/DB sink 接线；日志 N2 对齐。
