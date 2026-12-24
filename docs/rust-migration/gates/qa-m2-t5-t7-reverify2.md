# M2 T5 / T6 / T7 复验二报告（R1–R5 修复 + FP retry/resume + TPA）

- 对象：`richer-backtest` M2-T5（买路径/premise/FP retry/TPA）、M2-T6（卖路径/硬出口/扫描）、M2-T7（执行账本/写库/统计）
- 复验基线：**main `855933b96`**（含 T5/T6 R1–R5 修复 `937365965`/合并 `369edfdbf`、FP retry/resume `3eb7a366c`、TPA 接线 `1582dc929`、M5-T9 fixtures `cea21e63a`/`71b8ed571`、M2-T9 oracle/fixtures `1277569dc`/`debd55510`、M5 prod QA 修复 `24bc63ecd`/`855933b96`）
- 工作仓库：`/Users/nobody1/Codes/richer-js`（仅写本报告；未改其它文件、未 commit/push）
- 隔离快照：`/private/tmp/qa-m2-t5-t7-r3-855`（`git archive 855933b96`；收尾 `git status` 干净）
- 独立探针（编译运行后已移出快照，副本保留 `/private/tmp/qa-reverify-855-probes/`）：
  - `qa_probes_r2.rs`（前次 T5/T7 13 探针）
  - `qa_probes_t6_old.rs`（前次 T6 7 探针）
  - `qa_reverify_probes.rs`（39 探针：B1–B11、R1–R5、T6 全项、T7、FP retry/resume、TPA）
- 编译 target：`/private/tmp/qa-m2-t5-t7-r3-target`、`/private/tmp/qa-m2-t5-t7-r3-target-warn`（已清理）
- 对照基线：规格 `backtest-engine.md` §4.2/4.3/4.4/5/7.2/10/11、`tick-cache-writebuffer-stats.md` §3/§4；JS `BacktestEngine.js` / `AbstractTradingEngine.js` / `FpRetryTracker.js` / `entry-premise.js` / `StrategyEngine.js` / `token-pool.js` / `sell-debounce.js` / `ExperimentStatsService`

## 1. 结论摘要

| 切片 | 结论 | 说明 |
|---|---|---|
| **M2-T5 买路径 + premise + FP retry/resume + TPA** | **FAIL** | R1–R3 已修复并经独立探针确认；B1–B4 闭合；TPA 真实 `TpaGateService` 构造已接线；FP retry 状态机/门拒登记/200ms 间隔/30s 过期/条件翻假不烧预算/attempts/耗尽/重评通过续跑（同信号行、不耗触发、不另落行）均经真实门层探针通过。但 **FP retry/resume 仍有 4 项探针实测阻断/parity 偏差（F1–F4）+ 3 项代码级缺口（F5–F7）**：续跑成交的 entryActivity 锚错、未记 `recordStrategyExecution`、缺毕业补卖竞态挂点、skip 误写 metadata；重评门层 `anchorMs=None` 造成未来 tick 前视；重评拒未写 statusUpdate；缺 `markRebought`/burst arm/`markBuyFire`/normal 分支。TPA active 行为未可端到端验证（token_profiles 未预载 + 注册表无 active tpaCheck 类型） |
| **M2-T6 卖路径/硬出口/扫描** | **PASS（已交付切片）** | R2/R3（与 premise 交互）修复通过；R4 stall `mark_last_exit_weak_zhuang` 修复通过；R5 `burstCooldownInfo` 移除 metadata、B11 reason 文案三批次正确；B2/B8/B9/B10 保持闭合；T6 全项独立探针（evaluate_sell_path/去抖/冷却/冷却被 fsf 拦截起算/maxExecutions/卖点类型/sell gate/fsf 拦截行与去重/5 硬出口/stopLoss/stall/burst/premise scan/卡牌 sizing/exitKind）通过。残余为非阻断缺口/测试缺口（R2/R3 无交付专项测试、T6 fixtures 缺、首 tick stall 直调 hooks、N2 日志、强平失败日志、N8 等） |
| **M2-T7 执行/写库/统计** | **PASS（已交付切片）** | 前次 T7 PASS 保持；B2/B4/B5/B6/B7/B8 闭合；T7 独立探针（snapshot Decimal、stats calculatedAt/日志/失败日志、BufferClock、无持仓不计数等）全过。残余非阻断/未完成（N9 Clock/ID 耗尽吞错、stats 仍读内存账本非录制 DB 分页、生产 CLI 仍 SkeletonEngine、DB sink 未接、M2-T9 fixtures/coverage 未覆盖 T5/T6/T7） |

**总体：R1–R5 全部闭合；B1–B11 全部闭合；T6 PASS、T7 PASS；T5 因 FP retry/resume 续跑与重评门层残余偏差 FAIL。**

---

## 2. R1–R5 复验（全部闭合）

| ID | 修复点 | 独立探针实测（855933b96） | 状态 |
|---|---|---|---|
| **R1** premise 超时 due 不锁 `failed`/条件复真可确认 | `premise_observe_inner` Due 不再 `mark_entry_premise_failed`（`backtest_runtime.rs:2100-2110`）；超时由 `overdue` 现算 | `reverify_premise_timeout_does_not_latch_failed` 通过：tick2 超时 due 后 marks 无 `premise_failed`，tick3 条件复真 marks 出现 `premise_confirmed`；`reverify_premise_scan_timeout_fires_premise_fail_leg_and_reverts` 更新后通过（无 `premise_failed`，仍触发 PremiseFail 卖腿 + `premise_revert`） | **闭合** |
| **R2** 未确认前提跳过 noBuy/postFillWash/postFillRtWave | `RuntimeHardView::entry_premise` 读真实 FA（`backtest_runtime.rs:142-144`） | `reverify_premise_unconfirmed_skips_hard_exits` 通过：前提未确认且未超时 + noBuy 6s/0.01B 命中；Rust 不再产出 `做市币无新买盘离场`（JS 跳过） | **闭合** |
| **R3** premise due tick 路径不跳过硬出口/止损顺序 | `replay.rs:2585-2591` Due 分支重建因子并继续硬出口→止损→`evaluate_sell_path(tick)`；`scan_premise_exit` 才走 tick=None（`backtest_runtime.rs:3254-3258`） | `reverify_premise_due_does_not_block_stoploss` 通过：tick2 超时 due + profit=-50% + 止损 -30%；Rust 正确先卖 `止损-价格跌破成本线`（JS 同序）；`reverify_premise_scan_timeout...` 通过（scan 路径仍 PremiseFail） | **闭合** |
| **R4** stall 卖出 `markLastExitWeakZhuang` | `emit_sell_signal_body` stall 分支按 sellGateLayer rows 计算 wz_hit 并调用 `mark_last_exit_weak_zhuang`（`backtest_runtime.rs:2459-2477`） | `reverify_t6_stall_weak_zhuang_mark` 通过：rows 含 `weak_zhuang hit:true` → marks `exit_wz:0xt:true` | **闭合** |
| **R5** `burstCooldownInfo` 不写入 signal metadata，reason 文案正确 | 移除 `burstCooldownInfo`/`emitMetadata` 的 metadata 拷贝（`937365965`）；`scan_burst_cooldown` 继续用 `burst_cooldown_desc` | `reverify_b11_burst_w1_w2fast_w2final_desc_and_info`（更新后）通过：w1=`burst承接冷盘(15s承接0<0.1B)`、w2-fast=`burst承接冷盘(段内承接枯竭8s)`、w2-final=`burst承接冷盘(30s承接0.01<0.05B)`；三批次 metadata 均无 `burstCooldownInfo`；`js_parity_burst_cooldown_info_is_not_in_signal_metadata` 通过 | **闭合** |

---

## 3. B1–B11 回归

- 前次 T5/T7 13 探针（`qa_probes_r2`）：**13/13 通过**（B1 tokenCreateTime 秒、B2 失败 metadata/早退 reason-only、B3 毕业补卖竞态、B4 零金额不计数/PM ERROR、B5 BufferClock、B6 stats 9 键+calculatedAt+单次日志+失败 ERROR、B7 快照 Decimal、B8 强平无 loopCount、B9 exitKind other/stall、B10 时间止损 2min、P10 normal blocked raw、P11 U1 门层、P12 U3 无门服务、P13 毕业补买、N7 零金额字符串）。
- 前次 T6 探针（`qa_probes_t6_old`）：6/7 通过；唯一失败 `t6_fail_loud_premise_and_fp_retry` 因 premise/FP retry 均已实现（旧 fail-loud 期望过时，非缺陷）；新探针已按新语义更新并通过。
- B11：三批次 reason 与 JS 一致；`burstCooldownInfo` 字段仍构造于 strategy 对象（R5 后不落 signal metadata）；交付测试 `t6_b11_burst_cooldown_reason_desc_and_metadata` 已改为断言 metadata 缺席。

---

## 4. FP retry / resume 独立验证

### 4.1 通过项（真实门层 fixture：U1 + quiet_hold_low_turnover arm）

| 项 | 探针 | 实测 |
|---|---|---|
| 构造期不再 fail-loud / 公开登记 | `reverify_t5_fp_retry_fail_loud_boundary`、`reverify2_fp_retry_*` | `SignalGate.fpRetry=2` 正常构造；`fp_retry_register` 返回 true |
| 门拒登记 + 骨架 metadata | `reverify2_fp_retry_reject_register_skeleton_metadata` | tick1 gate FP 拒：signal failed、`gateLayer.pass=false`、`signalGate.triggerNo=1`、`fpRetry={budget:2, firePriceBnb:1.0, signalCreatedAt=fireTs(20.200Z), attempts:[]}`，无 skipped；无交易；`total_signals=1` |
| 200ms spacing | `reverify2_fp_retry_spacing_horizon_skip_expiry` | 注册 1000ms：1050/1199 不到点；1200 到点 |
| 30s 地平线（严格 >） | 同上 | 31000（diff=30000）未过期；31001 expired；过期 metadata `{expired:true,budget:2,attempts:[],skipped:1}` 且 pending 清除（32000 不再 due） |
| 条件翻假 skip：不烧预算/pending 保留 | 同上 | currentPrice=0 → skip；attempts 仍 0、budget 未减；pending 保留（due 仍 true）；随后 31001 过期正常落痕 |
| 重评仍拒 attempts / 耗尽（budget=1） | `reverify2_fp_retry_reject_exhaustion_budget1` | tick2 gates 仍拒：`attempts=[{n:1,verdict:'reject',reason:'因子门拒买（…）',at:t+1000}]`、`exhausted:true`；无交易；后续 tick 不再重试；单 signal 行 |
| reject→pass 多次 attempts | `reverify2_fp_retry_reject_then_pass_resume` | tick2 reject、tick3 pass：attempts 长度 2（n1 reject/n2 pass/pass reason null）；复用原 signal；trade `signal_id`=原信号 id；created_at=重试 tick |
| 重评通过续跑基本语义 | `reverify2_fp_retry_pass_resume_basic` | BUY signal 行仍 1 条（不另落行）；`signalGate.triggerNo=1`（不耗新触发）；`gateLayer.pass=true`；`execution_status=executed`；`fpRetry.attempts=[{n:1,verdict:'pass',reason:null,at:t+1000}]`；buy trade `signal_id`=原信号 id、input/output 正确、created_at=t+1000；`total_signals=2`（buy+强平）、`executed_signals=2`、`total_trades=2`、`successful_trades=2` |

### 4.2 新发现缺陷（F1–F7）

### F1 [T5 FP resume][阻断] 续跑成交 `mark_entry_activity` 锚错（用重试 tick 而非原信号登记时刻）

- Rust：`resume_after_gate_pass` `ctx.fa.mark_entry_activity(token_address, now_ts)`（`backtest_runtime.rs:1732`），`now_ts`=重评 tick（如 t+1000）；未接收 `pending.registered_at`。
- JS：`dispatchResume` 传 `signalRegisteredAt: p.registeredAt`（`AbstractTradingEngine.js:1966`）；`_evaluateBuyPath` 成功分支 `markEntryActivity(addr, opts.resume && Number.isFinite(opts.resume.signalRegisteredAt) ? opts.resume.signalRegisteredAt : nowTs)`（`BacktestEngine.js:3747-3749`），注释明确 T203 续跑路径 fireTs 是重评 tick、须取原信号登记时刻。
- 探针 `reverify2_fp_retry_resume_entry_activity_anchor`：期望 `2023-11-14T22:13:20.200Z`（原 fireTs），实际 `2023-11-14T22:13:21.000Z`（重试 tick），失败。
- 影响：`entryActTotalBnb30s` 锁存窗偏移 800ms，影响断流卖侧 `stall_quiet_hold`/`activity_hold` 等以买入点位时刻 30s 成交额为判据的门。

### F2 [T5 FP resume][阻断] 续跑成功未记 `recordStrategyExecution`

- Rust：`resume_after_gate_pass`（`backtest_runtime.rs:1627-1775`）成功分支无 `state.token_pool.record_strategy_execution(...)`（正常买路径在 `1183` 有）。
- JS：成功分支 Step 18 先 `_tokenPool.recordStrategyExecution(token.token, token.chain, strategy.id, nowTs)`（`BacktestEngine.js:3722`），resume 路径同样经过该段。
- 探针 `reverify2_fp_retry_resume_records_strategy_execution`：期望 `count=1`，实际 `Some(StrategyExecution { count: 0, last_executed: None })`，失败。
- 影响：买入腿 `cooldownSec`/`maxExecutions` 与策略执行计数失真（续跑买入腿可被重复评估/统计偏差）。

### F3 [T5 FP resume][阻断] 续跑买成功缺毕业补卖竞态挂点

- Rust：`resume_after_gate_pass` 无 `graduated_now`/`graduation_sold_tokens` 检查与 `emit_sell_signal_inner`（正常买成功路径在 `backtest_runtime.rs:1260-1299`）。
- JS：`_evaluateBuyPath` 成功分支尾部（含 resume）检查 `faState?.graduated || _graduatedTokens.has(token.token)` 且未卖 → `_emitGraduationSell`（`BacktestEngine.js:3781-3788`），三挂点之一。
- 探针 `reverify2_fp_retry_resume_graduation_race`：毕业事件于 tick1 被消费（token 尚未买，`graduated_tokens` 置位），tick2 重评通过续跑买入；JS 应随即发出 `毕业事件全清`，Rust 仅 `回放结束强平`，失败。

### F4 [T5 FP skip metadata][parity] skip tick 误写 `fpRetry` metadata 并丢弃骨架锚

- Rust：`fp_retry_try_inner` 条件翻假分支 `note_skip` 后立即 `update_signal_fp_meta`，写入 `{budget, attempts, skipped}`（`backtest_runtime.rs:1878-1891`），覆盖掉初始骨架（丢失 `firePriceBnb`/`signalCreatedAt`）。
- JS：`__fpRetryTickInner` 条件翻假分支仅 `tr.noteSkip` + `debug` 日志，**不调用 `_updateSignalMetadata`**（`AbstractTradingEngine.js:1909-1915`）；`skips` 只在后续 attempt/exhausted/expired 留痕时一并写入（`FpRetryTracker.js` 注释亦如此）。
- 探针 `reverify2_fp_retry_skip_metadata_js_parity`：tick1 FP 拒 + tick2 条件翻假 skip 后结束；JS 期望 metadata.fpRetry 保持 `{budget:2, firePriceBnb:1.0, signalCreatedAt:fireTs, attempts:[]}`（无 skipped）；Rust 实际 `{"budget":2,"attempts":[],"skipped":1}`，失败。
- 备注：交付测试 `m2_t5_buy_path.rs:655`（`t5_fp_retry_expired_and_condition_flip_skip`）把 skip 写 metadata 固化为期望，与 JS 源码行为不一致，需裁定/修正。

### F5 [T5 FP 重评门层][阻断·前视红线] 重评 gateLayer 缺 `anchorMs`（NONE → 拉全量 ticks）

- Rust：`fp_retry_try_inner` 构造 `GateLayerContext { anchor_ms: None, ... }`（`backtest_runtime.rs:1922-1930`，注释 “no anchorMs on retry”）。
- JS：`_fpRetryTickBacktest` 向 `_fpRetryTick` 传 `fpCtx={anchorMs: tickTs}`（其中 tickTs 实参=tickNow，`BacktestEngine.js:2349,2993`），`__fpRetryTickInner` 调 `_gateLayerEvaluate(..., {...fpCtx})` → 重评门层锚定重评 tick 虚拟时刻（`AbstractTradingEngine.js:1934-1949`）。
- 影响：Rust `evaluate_gate_layer_pure` 因 anchor=None 不向 `prepare_gate_layer` 传 `anchorMs`；`MemPullTicks.pull` 走 `mem_pull_ticks_from_index(..., None)` 时 `cut = rows.len()`（`pure.rs:305-321`），把重评时刻之后的未来 tick 一并喂给门层快照——违反 §7.2 回测禁前视红线，且门结果可与 JS 不一致（复杂度较高未构行为 fixture，按代码级阻断记录）。
- 修复：传 `anchor_ms: Some(tick_now)`。

### F6 [T5 FP 重评拒][parity] 重评门层返回的 `status_update` 未写回 signal

- Rust：`fp_retry_try_inner` 重评后只写 `gl.meta_update` 与 `fpRetry` metadata，未对 `gl.status_update` 调用失败状态更新（对比正常首评路径 `backtest_runtime.rs:1022-1027` 有写 `build_signal_status_update("failed", ...)`）。
- JS：`_gateLayerEvaluate` 无论首评/重评都在 `if (dec.statusUpdate) await _updateSignalStatus(signalId, 'failed', dec.statusUpdate)`（`AbstractTradingEngine.js:2231-2233`）。
- 影响：重评仍拒时 `execution_reason`/`execution_error` 不随最新拒绝原因更新；逐条 metadata/状态落库对拍不一致（重评拒 fixture 未写入交付测试）。

### F7 [T5 FP resume][残余 parity/缺口] 续跑成功副作用与正常买成功分支仍有差异

代码对照 `resume_after_gate_pass`（`backtest_runtime.rs:1627-1775`）与 JS 成功分支（`BacktestEngine.js:3690-3790`）：
1. `strategy.buyPhase == 'repeat'` 时缺 `FA.markRebought`（JS 3758）；
2. 缺 burst 承接 arm 与 signal metadata `burstCooldownArm`（JS 3763-3769）；Rust 未把重评 gate outcome 的 `t189_sbw_burst` 传入 resume；
3. 重评评估未调用 `FA.mark_buy_fire` / `clear_buy_fire`（JS `_evaluateBuyPath` 起始与 finally；正常买路径 Rust `backtest_runtime.rs:774-775,636/1295?`，resume 无）；
4. 未处理重评分类为 `normal` 的丢弃分支（JS 3190-3204 在 resume 下仍 blocked 返回；Rust 无 normal 判定直接续跑）；
5. `pointType` metadata 更新顺序：JS 在 gate 评估前（3196-3205），Rust 在 gate pass 后 `resume_after_gate_pass` 内；最终合并 metadata 相同但 raw update 次序不同；
6. 重评通过日志文案/初始化日志缺 JS `FP 拒后挂起重试`、`重评通过（第 N 次）` 等（N2）。

> 结论：FP retry 状态机与基本续跑已可用，但续跑副作用/门层 as-of 仍不满足 JS 逐位对拍；上述 F1/F2/F3/F5 为阻断，F4/F6/F7 为 parity 阻断/缺口。

---

## 5. TPA 真实服务接线（构造 PASS / active 行为缺口）

- **已接线**：`build_gate_services` 构造真实 `TpaGateService::new(&init.tpa_gate, TpaDeps{align_classified_as_of:true,..Default})` 并置 `AnalysisGateServices.tpa = Some(tpa)`（`backtest_runtime.rs:2740-2752`）；`has_tpa_service` 返回 true。独立探针 `reverify2_tpa_service_constructed_in_u1` 通过；交付测试 `u1_unified_gate_services_constructed_and_invoked` 亦断言。
- **钱包 tick 索引**：`ensure_pull_index` 将全量 ticks 补 `block_time` 后 `tpa.set_wallet_ticks_index(...)`（`backtest_runtime.rs:502-532`），与 JS 回测内存索引口径一致（TPA 内部按 asOf 过滤钱包 ticks）。
- **active 行为未可端到端验证（缺口，需列明）**：
  1. 当前注册表 `point_types_v1.json` **无任何 `policy.tpaCheck:'active'` 类型**（T397 裁定），Rust 分类路径无法自然进入 TPA 评估；无 TPA active fixture/测试。
  2. runtime 新建的 `TpaGateService` 仅预载 wallet/token ticks，**未把 `token_profiles` 预载进服务 `token_profile_cache`**（`TpaDeps` 无 profile store，`TpaGateService::new` 初始化空 cache）；而 `gate_orchestrator` 调 `tpa.evaluate_memory(...)`（`gate_orchestrator.rs:804`）→ `compute_wallet_profiles_batch(... allow_db=false)` 遇到 ticks 内缺失 token profile 即返回 `Err("DB token_profiles repo unavailable (memory path)")`。因此若未来/自定义类型启用 tpaCheck active 且票有持仓者，当前会得到 tpa `fail` 兜底而非 JS 用预载 profiles 的判定。`RuntimeInit.tpa_load_active`（及 load pipeline 的 TPA 预载结果）未接到 runtime 的 TPA 服务。
- 结论：构造层 PASS；active 评估路径**未完成/未验证**，应列为 T5/U1 通用性残余缺口。

---

## 6. T6 逐项复验（全部通过）

| 项 | 结果 | 证据 |
|---|---|---|
| evaluate_sell_path / reconfirm / debounce fire | 通过 | `t6_immediate_sell_bypass_metadata_and_execution`、`t6_sell_confirm_window_maxwait_forced_trace` |
| 卖确认去抖（bypass/window/forced/byType） | 通过 | `t6_sell_point_type_gate_layer_and_bytype_override` 等 |
| 卖腿冷却（成交后 + fsf 拦截后） | 通过 | `reverify_t6_card_sizing_and_cooldown`（t+2s 跳过、t+12s 重试）、`reverify_t6_fsf_blocked_starts_cooldown` |
| maxExecutions | 通过 | `reverify_t6_sell_max_executions` |
| 卖点类型 / sellGateLayer / fsf blocked 行与去重 | 通过 | `t6_fsf_blocked_row_direct_insert_and_cooldown`、`reverify_t6_fsf_blocked_dedupe` |
| 5 硬出口 + stopLoss 优先级/名称/tickNow | 通过 | `t6_hard_exits_firstblock_nobuy_slam_wash_rtwave`、`t6_stop_loss_hard_exit_blocks_strategy_sell`、P9 |
| stall 扫描/stallClose/exitKind/weak_zhuang 标记 | 通过 | `t6_stall_scan_catchup_and_stall_close_metadata`、`reverify_t6_exit_kinds_stall_and_firstblock`、`reverify_t6_stall_weak_zhuang_mark`（R4） |
| burst w1/w2-fast/w2-final 名称与 metadata 缺席 | 通过 | `reverify_b11_burst_w1_w2fast_w2final_desc_and_info`、`js_parity_burst_cooldown_info_is_not_in_signal_metadata` |
| premise 交互（跳过硬出口/止损优先/scan timeout/revert/让位/unanchor/confirmGate） | 通过 | §2 R1–R3 + `reverify_premise_*` 6 探针 |
| 卡牌 sizing（0.5/1.0/cardTrade） | 通过 | `reverify_t6_card_sizing_and_cooldown` |
| exitKind（stall/other：stopLoss、firstBlock、graduation、burst、stall） | 通过 | P9 + `reverify_t6_exit_kind_graduation_other` 等 |

T6 残余非阻断缺口：R2/R3 无交付专项测试（仅本独立探针）；T6 专项 fixtures（`bt-t6-sell-001`/`bt-t6-hards-001`/`bt-t6-premise-001`）仍缺；首 tick stall 仍直调 `hooks.scan_stalled_sell_legs`（`replay.rs:2435`，首 tick 无持仓暂不可观察）；强平失败分支缺 `卖出失败(回放)`/PM 失败日志；N2 日志文案；N8 累亏/锁边界。

---

## 7. T7 与未完成缺口（§4 对照）

- T7 已交付切片 **PASS 保持**：`reverify_t7_snapshot_decimal_total_value`、`reverify_t7_stats_calculated_at_and_log_format`、`reverify_t7_stats_write_failure_logs_error_and_keeps_completed`、`reverify_t7_execute_sell_no_holding_not_attempt` + 前次 T7 探针/P6/P7/P8 全过。
- 非阻断/未完成缺口（与上次一致）：
  1. **N9 确定性硬契约（§7.2 A）**：`SiteEngineClock`/`FixedSiteClock`/`BufferClock`/`ObservationClock`/`StatsClockAdapter` Clock Err→0；`EngineIdsAdapter` Id Err→`""`；`execute_trade`/`build_signal_row` 回退 `"trade"`/`"signal"`；stats `calculatedAt` 回退 1970。
  2. **stats 读取接缝**：`BufferedReplaySink::calculate_stats` 仍用 `StoreTradesRepository` 读内存账本（`backtest_io.rs:271-328,583`），未接录制 DB 分页响应（行序/tie/`42P01`/`PGRST116` 不可注入）；`SupabaseWriteSink`（`write_buffer.rs:229`）存在但未接线。
  3. **生产入口**：`richer-cli/src/backtest.rs:815` 仍 `SkeletonEngine::new(...)`；`ReplayEngine`/`BacktestRuntime`/`BufferedReplaySink`/`SupabaseWriteSink` 未接 CLI/DB。
  4. **Fixtures/覆盖**：`rust/fixtures/backtest/` 现有 M2-T2/T3/T4/T9 等 14 个 index 条目，**无 M2-T5/M2-T6/M2-T7**；`docs/rust-migration/gates/m2-coverage-report.json` 存在但 `pass=false` / `INCOMPLETE (honest diff)`（independent missing 29/7/119/490）；T9 7 fixtures 仅覆盖 block-clock/mainloop/graduation/stop 等。
  5. **T5/T6 专项交付测试缺**：R2/R3/R4/R5 中仅 R1 有交付测试（m2_t5_buy_path: timeout recovery）；无 R2/R3 硬出口/止损顺序专项、无 stall weak_zhuang 专项、无 FP retry resume 专项（F1–F7 全部无交付测试）、无 TPA active 测试、无 U1 端到端 fixture。
  6. N2 日志、N3 门层异常、N4 信号行构建错误吞、N5/N6 直接 API、N10 WriteBuffer round-robin/取整/statusCode、N12 顺序等保持上轮登记。

---

## 8. 回归与纪律验证（`855933b96` 隔离快照）

| 项 | 结果 |
|---|---|
| `cargo test --manifest-path rust/Cargo.toml -p richer-backtest -p richer-engine --offline`（clean tree，探针已移出） | **597 passed / 0 failed / 2 ignored**（2 ignored=`m2_perf.rs` 既存；含 m2_t5_buy_path 12、m2_t7_execution 5、m2_t9_fixtures 9） |
| `cargo test ... -p richer-cli --test m2_t8_cli --offline` | **16 passed / 0 failed** |
| `RUSTFLAGS="-D warnings" cargo check -p richer-backtest -p richer-engine --all-targets --offline` | **exit 0，0 warning** |
| 静态纪律扫描 `richer-backtest/src` | 无 `SystemTime::now`/`.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`/`rand::`/`Uuid::new_v4`/`reqwest`/`TcpStream`/`tokio::net`；无宿主路径；仅 `write_buffer.rs` 抽象 `PostgrestClient` trait 与 `SupabaseWriteSink` 泛型适配（零真实 DB/网络） |
| 独立探针结果 | `qa_probes_r2`：13/13 通过；`qa_probes_t6_old`：6/7（1 为过时 fail-loud 期望）；`qa_reverify_probes`：39 项中 **35 过 / 4 失败**（4 失败= F1 entryActivity 锚、F2 recordStrategyExecution、F3 毕业补卖、F4 skip metadata；F5–F7 为代码级发现） |
| 快照状态 | `/private/tmp/qa-m2-t5-t7-r3-855` `git status` 为空；临时 target 已清理；main 仅新增本报告 |

---

## 9. 修复建议优先级

1. **FP retry resume 阻断（F1/F2/F3）**：`resume_after_gate_pass` 接收并透传 `pending.registered_at` 作为 `mark_entry_activity` 的 as-of（JS `signalRegisteredAt`）；成功分支补 `token_pool.record_strategy_execution(token, chain, strategy.id, now_ts)`；尾部补买成功毕业补卖竞态检查（与正常分支共用提取 helper，避免双份漂移）。
2. **FP retry 门层前视（F5）**：`GateLayerContext.anchor_ms = Some(tick_now)`（与 JS `fpCtx.anchorMs=tickNow` 一致），并补一条「重评仓门层只看见 ≤ 重评 tick」的探针/回归锁。
3. **FP skip metadata（F4）**：条件翻假 skip 不写 `fpRetry` metadata（仅 `note_skip`），并同步修正交付测试 `t5_fp_retry_expired_and_condition_flip_skip` 的旧期望；skips 只在 attempt/expired/exhausted 更新中携带。
4. **FP 重评拒状态（F6）+ 续跑残余（F7）**：重评门层后按 `gl.status_update` 写失败状态（与首评一致）；补齐 `mark_rebought`、burst arm/`burstCooldownArm`、`mark_buy_fire`/`clear_buy_fire`、normal 丢弃分支与 pointType update 顺序；补 FP resume 专项交付测试。
5. **TPA active 收口**：把 load pipeline 预载的 `token_profiles` 注入 runtime `TpaGateService`（或提供 profile repo/cache 注入），并补 TPA active 的 U1 fixture（含 tpaCheck active 自定义类型/策略包）验证 `tpaFactors`/门决策。
6. **交付物/测试补强**：把本报告 R1–R5 与 F1–F7 反例纳入交付回归；补 T6 专项/U1 e2e/fixtures 与 coverage；生产 CLI/DB sink 接线（T8/T9）后再做端到端对拍。
