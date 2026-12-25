# QA 独立验证报告：M2 回放性能优化第四轮（后台周期 flush / flap P0 装载期预计算 / FA·引擎热路径裁剪）+ 182 基准审计

- 验证对象：`main` 合并提交 `4f863ab8c5f28237e0adcc89fe7ff83326d3e35b`（第一父 `eca4db56b` main；第二父 `2ac398cdb` `feat/m2-perf-round4` 代码提交，diff 范围 `dbab78d10..2ac398cdb` 30 文件）。
- 隔离工作树：`/private/tmp/rm-m2-perf4-qa`（分支 `qa/m2-perf-round4`，基于 `4f863ab8c`）；未改 `main`、未 push、未触碰 182 主树 `/home/ubuntu/richer-js`（只读核对后 HEAD 仍 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`）、未触碰 live `a000d92c`（PID 3741395 仍在跑）、未删除/重跑任何实验行。
- 环境：macOS Darwin 24.1.0；`rustc`/`cargo` 1.100.1（`source "$HOME/.cargo/env"`）；全程 `--offline`；零 DB/真实外网测试（182 仅只读 ssh 查证据文件与只读 REST 查实验行）；`config/strategy-packs/trading-standard-v1.json` 为既有未跟踪测试夹具，测试期间临时复制、测后删除；临时 target 与探针已全部清理，工作树仅留本报告。
- 审阅范围：报告 `docs/rust-migration/gates/m2-perf-round4-report.md`、spec 附录（`backtest-engine.md` / `tick-cache-writebuffer-stats.md`）、`git diff dbab78d10..2ac398cdb` 全 30 文件、合并拓扑与合并后行为。

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| **M2 性能第四轮代码（`2ac398cdb`，30 文件）语义保持 + 测试 + 182 证据审计** | **PASS（范围限定）** | 静态审阅未发现策略/因子/门层/阈值/精度/落库行形状改动；合并无冲突解决改动（30 文件与分支树逐文件相同）；182 回放 63.738s / JS 66.432s（0.96×）、诊断 diff=0、exact 53235、stats/metrics 同值、DB 两个实验行 completed 保留均有证据/DB 只读核对；7 crate 测试 1659 passed / **1 failed（既有 main 侧缺陷，非本轮引入）** / 3 ignored；`-D warnings` 0；**17/19 tamper 被 committed 测试捕获**（另 1 个为仅性能安全网 mutant、1 个暴露 committed 测试盲区但独立探针捕获）；独立探针验证 flap 预计算命中/回退与 roundtrip 增量 min 不变量。 |
| **合并后 `4f863ab8c` 全量测试绿色** | **FAIL（既有 main 侧，非本轮引入）** | `richer-backtest --test m2_t9_fixtures::m2_t9_coverage_report_is_consistent_and_honest` 失败：测试硬编码 `m2Fixtures.count == 172`，但 `docs/rust-migration/gates/m2-coverage-report.json` 在 main `efd0007e1` 已重生成成 `187`（`m2T9Count=165` 仍一致）；`eca4db56b`（合并前 main）同样失败，本轮分支未改这两个文件。 |
| **182 基准与证据（只读审计）** | **PASS（证据自洽 + DB 实查核对）** | 报告声称的数值与 `/home/ubuntu/m2perf4-out/{evidence,diag,exact}.json`、DB 实验行/统计/行数一致；残余：原始运行日志与 36MB 导出 JSON 已删，exact 仅保留计数+前 100 条 diff，无法独立重算 41 次/55.636s 与 30m 毫秒数；见 §4。 |
| **Gate 2 / 完整 M2-T9** | **不构成** | M2 剩余多窗 w1~w4/金狗、exact=0/volatile 口径收口、真实 M1-T4+M3+M5 端到端等未闭合；且合并 HEAD 存在上述 main 侧测试漂移需先修；未自动标 Gate。 |

**Blocking（本轮 diff 内）：无（B=0）**。最高优先级非阻断发现：**N1 异步周期 flush 与终态 flush 的错误传播竞态**（独立探针已证实：终态批被后台线程抢走时写失败只打 ERROR 日志、`flush()` 返回 Ok、实验仍可标记 completed）；以及 **N0（合并 HEAD 既有 main 侧测试失败）**。二者见 §7。

---

## 1. 静态语义保持审阅（逐项 PASS / N）

> 总体：`git diff --name-only eca4db56b..4f863ab8c` 恰为 30 个分支文件（无合并解决内容）；30 文件与 `2ac398cdb` 逐文件一致（仅 `README.md` 双方各自追加，合并结果同时保留两侧）。无新 crate、无 `Cargo.lock` 变更、`Cargo.toml` 仅加 `[profile.release] lto="thin" codegen-units=1`。`git diff --check` 干净。

### 1.1 后台周期 flush（`prod.rs` / `replay.rs` / `backtest_prod.rs`）——PASS（附 N1/N7）

- **opt-in 与默认**：`ProdReplaySink::new` 默认 `async_periodic_flush: false`；仅生产 CLI `richer-cli/src/backtest_prod.rs:634` 显式 `.with_async_periodic_flush(true)`（全仓生产构造点仅此一处）。fixture/测试默认仍同步，`m2_t4_replay`（13）、`m2_fixtures_parity`（14）、`m2_qa_probes`（44）等全绿。
- **并发写安全**：`buffer` 改 `Option<Arc<BacktestWriteBuffer>>`；`BacktestWriteBuffer::flush` 自带 `flush_gate` wait/notify 串行化 + `take_batch` 锁内 swap（主循环只向 pending 追加）；后台线程调用同一 `flush(exp)`，不会并发写同一批；终态 `flush()` 先 `drain_background_flushes`（join 全部句柄，panic 记 ERROR「周期性 flush 线程异常」）再同步 flush 剩余；`stop()` 先（按需）flush 再 drain 再置 stopped；`ReplayEngine::run` finally 顺序 `set_market_feed_enabled(false) → drain_background_flushes → drain_direct_writes → destroy_tpa → 终态/统计`；`Drop` 再 drain 兜底；线程创建失败回退同步路径。**单批内行顺序/内容不变**，批边界可因线程调度偏移（与 JS fire-and-forget 同类）。
- **N1（非阻断，真实语义漂移）**：见 §7——后台/终态 flush 争用 final pending 批导致终态写失败可被后台线程吞成日志（`flush()` 返回 Ok）。报告「错误传播语义不变」不严格成立；round3 同步终止 flush 的 fail-loud 状态可靠性在竞态下退化。已由独立探针复现，见 §3。
- **N7（非阻断）**：`periodic_flush` 每个 5000-tick 边界无条件 spawn 线程（182 窗口 330,590 ticks → 最多 66 次边界；41 条非空「flush 完成」日志与 `flush_count=41` 自洽）：慢 DB 下排队 OS 线程可累积（无并发上限/单 worker 队列）；另外 `BacktestWriteBuffer::flush` 的 `flush_gate` 非 RAII，若后台线程在 `do_flush` 内 panic（仅内部 scoped worker `resume_unwind` 等极端路径）gate 会永久为 true，随后 drain 后再调 `flush()` 会卡在 cv 等待。实际 transport 不 panic，风险低；建议外层加 guard/上限。

### 1.2 flap P0 装载期精确指纹预计算（`flap_precompute.rs` / `process_tick.rs` / `lib.rs` / `backtest_prod.rs`）——PASS（附 N3/N8）

- **指纹覆盖**：`flap_p0_fingerprint_text` = `flap-fit-v1|<len>|` + 每 tick `trade_type,bnb_amount,token_amount,price_bnb`（JS Number→String，SHA-1），长度与顺序均入指纹；`FlapFitTick::from_js_values` 两侧同构（`ReplayTick.trade_type` → `JsValue::Str`；FA `tick_to_fa_tick` 亦为 `Some(Str)`）。任何输入/顺序/数量偏差 → 指纹不同 → FA 不命中 → 回落 `fit_flap_p0_with_cache`，数值与旧路径逐位一致。
- **命中消费**：FA 仅在 `flap_p0_cache_path.is_none()` 时查 `flap_fit_seed`；exact key 命中且 `v > 0` 才 `mem::take(_launch_fit_ticks)` + `launch_price_bnb = v`；否则原内联逻辑（含 `mem::take`、`p0 > 0` 判定、≤0 时后续继续拟合行为）不变。`seed_flap_fit_cache` 空 map 不设置；`ignore_launch_price_bnb=true` 或 ticks 空直接空 map。
- **预测器镜像核查**：`precompute_flap_p0_cache` 复刻 FA `process_tick` 的 ts truthy 前置、chain-late 复合水位（有限 bn/li 才比较）、`accept_price` 中位数网络（len 3/4/5、OUTLIER_RATIO=1000、recent 容量 5）、`price_reliable`（`!chain_late && price>0 && !outlier && bnb>=min_price_update_bnb`）、`platform=="flap"`、`launch_price_bnb>0`（meta `launchPriceBnb`，与 ReplayEngine `register_token` 传参一致）、`token_amount>0`、35 tick 截止。差异（如 dust tick gate 未建模、timestamp=Infinity 行为）只会造成**miss 回退**，不产生错误值；`workers = max(1).min(jobs.len())`，workers 1 与 4 种子 map 相同（探针验证）。
- **独立探针验证**（临时测试，测后删除）：（a）用**故意篡改的 seed 值**配同一指纹 → FA 实际消费该篡改值（证明命中路径确实发生，而非只靠回退）；（b）改一笔价格 → 走内联结果、不等旧 seed；（c）25 组随机 600 tick 多 token 流（含 2000× 异常价、尘额、0 token_amount、chain-late/重复块序、四 meme/flap 混合、meta launchPrice 0/正值、空 platform 早期）seeded 与 plain 的 `launch_price_bnb`/全因子表逐位相等；`ignore_launch_price_bnb=true` 空 seed。2/2 passed。
- **N3（测试/可观测性盲区）**：`m2_perf_round4::flap_p0_precompute_cache_hits...` 只断言 `seed.len()==1` 与最终值相等；**无法区分「命中消费」与「指纹键写错导致永远 miss 回退」**（两者数值都正确）。我构造「预计算价格乘 1.01 → 必然 miss」mutant，committed 测试 0 failed（T18）。另外生产无 seed 命中/未命中计数或日志，182 无法独立量化命中率（报告称装载期预计算约 3.1s、回放省 ~13s 只能从墙钟间接推断）。建议补一个 sentinel 值命中断言（如本 QA 探针）与 hit/miss 计数器日志。

### 1.3 `TokenMetaMap` HashMap 索引（`data_sources.rs`）——PASS

- `set` 已有键原位覆盖（保持首次插入位置）、新键 push 并写 `index`；`get` O(1) 取 `entries[i]`；`PartialEq` 只比 `entries`；`Clone` 带 index。唯一可变入口 `set`/`set_from_entries`，无绕过索引的字段外修改。`m2_perf_round4::token_meta_map_index_preserves_insertion_order_and_overwrite` 通过；tamper T10（get off-by-one）被捕获。全量 fixtures 通过佐证 18k token 查找与旧序一致。

### 1.4 FA prune `retain` O(n)（`lifecycle.rs`）——PASS

- 阶段 1：谓词逐键等价（`position_count()>0 || held` 保留；`now - max(lastTick,created) > max_age` 淘汰；`!(...)` 保持 NaN→保留语义）；`IndexMap::retain` 保序，`pruned = before-after` 与旧 `shift_remove` 计数一致。阶段 2：候选排序/上限循环同旧，`drop_set` + `retain` 与逐个 `shift_remove` 的集合/顺序/计数等价。`m2_perf_round4::fa_prune_...` 通过（含 Stage1 顺序与 Stage2 上限）；tamper T11（谓词反转）被捕获。

### 1.5 eligibility 轻量视图 + 缓存（`engine/abstract/lifecycle.rs`、`backtest_runtime.rs`）——PASS

- 逐键核对 `StrategyEngine::is_strategy_eligible` / `evaluate` / `may_trigger`：`token_data` 仅用于 `completedPairs.length`、`strategyExecutions[id].{count,lastExecuted}`；`pool_token_eligibility_jsval` 精确产这两键（`lastExecuted` None→Undefined 与全量视图一致）；空对象缓存对所有 0/0 token 共享（只读）。缓存 key=token 地址，签名 `(pairs len, execs[(id,count,lastExecuted bits)])`；任一变化/顺序变化重建；只消费 `&self` 不写回。
- `pool_token_fsf_jsval` 只供 `fsf_eval`/`blocked_signal_shape`：核对 `engine_contract::engine_factor_sell_filter_evaluate`（token 仅 `token`/`symbol`/`token_display`）、`build_blocked_signal_shape`（`token`/`symbol`）、`sell_gate_layer`（`token`/`symbol`），无其他字段读取；backtest `fsf_eval` 行构造还用 `PoolToken.token/symbol` 原值，等价。
- 测试：`m2_perf_round4::eligibility_view...` 通过（直接函数差分）；缓存失效由既有 `m2_qa_probes` 3 项 + `m2_t5_buy_path` 间接覆盖——tamper T12（缓存永不过期）被 `reverify_t6_sell_max_executions` 等 3 项捕获；tamper T13（completedPairs 恒空）被 `m2_perf_round4` 捕获。

### 1.6 `FactorObject` Cow key / `JsVal::prop` 快路径（`js_value.rs`、`strategy/value.rs`、`sell_point_type.rs`、`factor_adapter.rs`）——PASS（附 N5）

- `FactorObject.entries: Vec<(Cow<'static,str>, JsValue)>`：`from_entries` 包装 `Cow::Owned`、`from_cow_entries` 复用 `Cow::Borrowed`；hash 表/`get_str`/`PartialEq`/`into_map`/`iter` 语义一致；`adapter_for_frame` 复用 `FactorMap` 的 `Cow::Borrowed` 字面量 key（仅 Owned 才 clone），键序不变；`factor_results_to_jsval` 与 `sell_point_type` 调用点 `to_string()` 等价旧 `clone()`。
- `JsVal::prop` 固定槽位映射与 `cheat_snapshot::model::{Tick,Wallet}::to_jsval` key 序逐项核对一致（tick 15 键 / wallet 12 键）；**仅当槽位 key 与请求 key 完全一致才返回**，否则回落原 first-match 线性扫描；非固定形状对象零影响。tamper T16（去掉 key 等值校验）被 `cheat_state_builder_units` 捕获。
- **N5（理论边界，非阻断）**：若某个对象含**重复 key**且目标 key 出现在固定槽位之前，旧线性首匹配返回前值，新快路径返回槽位值（槽位 key 等值校验无法察觉「更早也有同 key」）。生产 `Tick/Wallet` 形状由固定 key 唯一构造；未见可触发路径，记录为理论边界。

### 1.7 write-buffer metadata 减克隆（`write_buffer.rs`）——PASS

- `obj_spread_with_metadata(existing, update, merged)` 与原 `obj_spread(existing,update)` + `obj_set("metadata", merged)` 逐键序等价：existing 键序（metadata 占原槽位）→ update 非 metadata 键原位覆盖/追加（已跳过 metadata）→ 必要时末尾补 metadata；已按「existing/update 都是普通对象」调用条件核对（仅 `(Some(a),Some(b))` truthy metadata 分支进入）。
- 累加器快路径：`acc_entries.is_empty()` 且 `current_over Some(entries)` 时不重写 update metadata（对象内容/键序本就相等），acc 存一份；`None` 时存空对象并写回（等价旧 `obj_spread_entries([],None)`）；非空 acc 保持原 `obj_spread_entries`（base 序+over 覆盖/追加）。base-only key/覆盖/跨批语义由 `m2_write_buffer`（15 项，含新增 `metadata_acc_preserves_base_only_keys_on_same_batch_merge`）锁定；tamper T14（覆盖改追加）与 T23（跳过 acc_set）均被捕获。

### 1.8 TPA inactive 跳索引（`backtest_runtime.rs`/`pure.rs`/`init.rs`）——PASS

- `is_tpa_gate_active_for_load` 与门层实际调用一致（门层仅当某激活类型 policy `tpaCheck=="active"` 才调 TPA；`RuntimeInit::from_backtest` 与 bundle 使用同一 registry；生产 `RuntimeTpaPort::set_wallet_ticks_index` 在 load 期注入并置 `tpa_wallet_ticks_injected=true`）。`ensure_pull_index` 仅 `tpa_load_active && !injected` 时回退构建（覆盖直接构造 runtime 的非 load 测试路径）；inactive 时跳过 330k tick JsVal/索引构建；未发现 active 路径漏建。tamper T15（load gate 恒 false）被 `m2_cli_prod::prod_engine_tpa_active_hit_e2e` 捕获；TPA active E2E（hit/pass/pruning/loopback 等）全绿。

### 1.9 roundtrip 增量 min（`roundtrip.rs`）——PASS（附 N4）

- 静态证明：该分支仅在已有钱包 `ord < prev_ord` 时进入；对 `old_min1/min2/w1` 分四种情形逐一核对，`min1/min2` 与全表插入序重扫结果恒等；`bk.w1` 在 `min1 != min2` 时必为该唯一最小钱包（等价），`min1 == min2` 时 `w1` 可能保留不同并列钱包，但所有消费点（`rt_book_contribution` 内用本地重算 w1；卖分支 `other_ord = if w1!=w {min1} else {min2}`）在两值相等时不可观测。非有限 ord/min1 回退 `rt_book_refresh_min`；写入改 `get_mut` 保序同值。
- 独立探针（临时内置测试，测后还原）：8000 步随机买/卖（含乱序块号、None 块、1e7 档 ord）逐步断言 `min1/min2`、`bk.c==rt_book_contribution(bk)`、全局 exact/cross 计数恒等——全通过；确定性乱序并列场景证实 `w1` 存储 `"B"` vs 重扫 `"A"`（仅并列时）。
- **N4（非阻断）**：① committed `t4e_units`（20 项）/fixtures 未覆盖 `ord < old_min1` 分支——tamper T19（漏 `bk.min1 = ord`）下 `t4e_units` 20/20 全绿（survived）；独立定向探针（A@5/B@4/A@3）可捕获。建议补 committed 单测。② 上述 `w1` 并列差只影响 `snapshot_state_encoded` 的 `_rtAmtBook.w1` 字段（fixture 状态快照可见），不影响任何因子/贡献/输出行；182 diag diff=0 佐证窗口内无输出差异。

### 1.10 `MemPullTicks::pull` 直转（`backtest_runtime.rs`/`pure.rs`）——PASS

- 逐段对照旧 `mem_pull_ticks_from_index` + `js_json_to_jsval`：token 小写键/缺失/空行分支（对象 key 顺序 rows/anchorTickCount/capped/partial 相同）、锚点二分 `ts<=anchor` 且仅 finite&&>0 截断、`apply_block_time_patch(&mut rows[..cut])` 就地补丁、≤3000 直转、>3000 取 tail[cut-3000..cut] + 去重 head[:300] + anchorTickCount=tail.len() cap=true 全同；`round4_runtime_tests`（3 项含新旧逐值 bit 对拍）全绿；tamper T17（tail_start off-by-one）被捕获。

### 1.11 cheat snapshot 已排序跳过 sort（`cheat_snapshot/mod.rs`）——PASS

- 与 `v8_sort_indices`/TimSort 核对：比较器同函数；`sorted.windows(2).all(cmp(prev,cur)!=Greater)` 成立时 `count_and_make_run` 必扫出整段非降 run（`run_len==n ≥ min_run`，不触发 `binary_insertion_sort`，无 merge 逆序），V8 排序对整段升序输入保持原序；否则走原排序。即便比较器因 block_number 数字/字符串 `strict_eq` 判等出现非传递，相邻逐对检查仍使 TimSort 首 run 覆盖全数组、不改序。tamper T20（恒跳过 sort）被 `cheat_snapshot_units` 捕获。

### 1.12 其余小改动——PASS

- `replay.rs register_token`：去掉每 token `meta.clone()`，改为块内借用各取所需并 clone 结果（`created_at_sec/total_supply/grad/launch/symbol/name/creator/createTxHash/platform/creator_raw`），`meta_str` truthy/空值/`creator` Null vs 缺失语义逐分支相同；`pool_name`、`pool_data`、`token_symbol`、`raw_api_data.creator`、row `creator_address` 同值。
- `replay.rs` prune 结果绑定仅借阅拆分；`pure.rs` 仅 pub(crate) 可见性；`replay.rs evaluate_sell_path` 预取 `PoolToken`（调用点 `evaluate_sell_path` 传入刚 clone 的 token，中间无状态变更；扫描/premise 仍传 None 现取）等价；`factors_js` 提前转换一次复用（blocked 路径多算一次纯转换，结果不变）；`analysis/buy_point/service.rs` `rows_val` 复用 prop 结果替代二次 clone+重建（Array 非空判定/`row_count`/后续 `watermark_of`/`latest_quote_token`/snapshot 同值）。
- `analysis` `cheat_snapshot` 与 `buy_point/service` 无其他改动；全量 fixtures parity 通过。

### 1.13 构建配置 lto

- 仅 `rust/Cargo.toml` 新增 `[profile.release] lto="thin" codegen-units=1`：影响 release 产物优化，不改任何编译期语义/常量；测试为 dev profile 不受影响。本地本轮未重跑 release 构建（182 报告称使用该 profile；属未独立复核项）。

---

## 2. 测试结果

### 2.1 7 crate 离线测试

```bash
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/qa-m2-perf4-target cargo test \
  --manifest-path /private/tmp/rm-m2-perf4-qa/rust/Cargo.toml \
  -p richer-backtest -p richer-fa -p richer-strategy -p richer-analysis \
  -p richer-engine -p richer-cli -p richer-core --offline --no-fail-fast
```

结果（`--no-fail-fast`）：**1659 passed / 1 failed / 3 ignored**（181 个 test result 段含 doc-tests；3 ignored 为既有 `bench_engine_load_rows`、`bench_gzip_stream_memory_shape`、`dump_fuzz_samples`）。
唯一失败：`richer-backtest --test m2_t9_fixtures::m2_t9_coverage_report_is_consistent_and_honest`（15 passed / 1 failed）：断言 `m2Fixtures.count == 172`，实际 `docs/rust-migration/gates/m2-coverage-report.json` 为 `187`（`m2T9Count=165` 相符）。
**归因**：`git show eca4db56b:docs/.../m2-coverage-report.json` 已是 187 且 `eca4db56b:.../m2_t9_fixtures.rs` 仍写 172（main `efd0007e1` 只重生成 report，未同步测试）；`git diff eca4db56b..4f863ab8c -- rust/crates/richer-backtest/tests/m2_t9_fixtures.rs` 为空；分支树未改。**非本轮引入，合并 HEAD 既有失败。**

首轮未加 `--no-fail-fast` 时 cargo 在该 binary 即中止（此前 401 passed / 0 failed），故用 `--no-fail-fast` 重跑得完整计数。计数自洽：本轮分支净新增 10 个测试（`m2_perf_round4` +6、`m2_cli_prod` +2、`m2_write_buffer` +1、`richer-backtest --lib round4_runtime_tests` +1）；1660 总测试 = round3 合并快照 1650 + 10（10 个新测试全绿）。

关键套件（全绿）：`m2_perf_round4` 6、`m2_write_buffer` 15、`m2_cli_prod` 34（含 TPA 8 + perf3 2 + round4 2）、`m2_perf_round3` 4、`m2_fixtures_parity` 14、`m2_t4_replay` 13、`m2_t5_buy_path` 15、`m2_t5_t7_row_fixtures` 3、`m2_t9_gate_replay_fixtures` 4、`m2_t9_idscript_fixtures` 4、`m2_t9_fixtures` 15/16（唯一上述失败）、`m2_qa_probes` 44、`m2_perf_round2_concurrency` 7、`m2_perf_round2_write_http` 2、`m2_perf_round2_http` 2、`m2_t3_pipeline` 5、`tpa_active_oracle` 1、`t4e_units` 20、`t4e_fixtures_parity` 2、`m5_t9_coverage` 3。

### 2.2 其余 workspace crate（补测）

```bash
CARGO_TARGET_DIR=/private/tmp/qa-m2-perf4-target cargo test --manifest-path rust/Cargo.toml \
  -p richer-config -p richer-supabase -p richer-collector -p richer-web --offline --no-fail-fast
```

结果：**407 passed / 0 failed / 0 ignored**（57 段）；仅既有 manifest 警告 `richer-config: unused dependency richer-core`。
合并树工作区合计：**2066 passed / 1 failed / 3 ignored**。报告 §1/§4 写「workspace 2058 passed / 0 failed」应为其分支树（base `dbab78d10`）口径——核对 `git show dbab78d10:docs/.../m2-coverage-report.json` 为 172 且同树 `m2_t9_fixtures.rs` 期望 172；合并后 main 侧新增测试与 M-B1 使合并树计数变为 2066 passed/1 failed（未复跑分支树，仅核文件），故合并不复现 2058/0。

### 2.3 警告与静态扫描

```bash
RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-m2-perf4-target-warn cargo check \
  --manifest-path rust/Cargo.toml --offline --tests --examples \
  -p richer-backtest -p richer-fa -p richer-strategy -p richer-analysis \
  -p richer-engine -p richer-cli -p richer-core
```

结果：**exit 0，0 行 warning/error**（Finished dev profile 13.17s）。

静态扫描（`git diff dbab78d10..2ac398cdb -- 'rust/crates/*/src/**'` 新增行）：
- `.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `dbg!` / `println!` / `eprintln!` / `unsafe` / `R4PROF`：**0 命中**（`js_value.rs` 既有 `unsafe get_unchecked` 为基线代码未改）。
- 全仓 `grep -rn "R4PROF\|R3PROF" rust/`：仅 docs 提及，无代码残留。
- 变更路径：分支 commit 仅 `rust/` 27 文件 + `docs/rust-migration/` 3 文件；无 JS/策略/DDL；`rust/Cargo.lock` 无 diff；无新外部 crate。`git diff --check dbab78d10..4f863ab8c` 干净。
- 注：`git diff dbab78d10..4f863ab8c --name-only` 中 `scripts/rust-parity/record-m4-external-fixtures.cjs` 属 main 侧 `dbab78d10..eca4db56b` 既有提交，不在本轮分支 `2ac398cdb` 内。

---

## 3. Tamper 反证与独立探针

### 3.1 Tamper（临时改生产码 → 跑目标测试 → `git checkout` 还原并核 sha256；工作树最终干净）

脚本自动备份/还原并比对 sha256（全部 `restored_sha_ok=True`）。共 19 项：

| # | 临时篡改（文件） | 目标测试 | 结果 |
|---|---|---|---|
| T1 | `prod.rs` 构造默认 `async_periodic_flush: false→true`（opt-in/opt-out 反转） | `m2_cli_prod::...errors_logged_and_default_stays_sync` | **捕获 FAIL**（默认同步断言） |
| T2 | `prod.rs` `drain_background_flushes` 置空（不 join） | `m2_cli_prod::...nonblocking_order_drain_and_drop` | **捕获 FAIL**（「drain_background_flushes must wait…」） |
| T2b | `prod.rs` `Drop` 去掉 `drain_background_flushes` | 同上 | **捕获 FAIL**（drop 后行数 0≠1） |
| T3 | `richer-core/launch_price.rs` 指纹漏 `price_bnb` 字段 | `m2_perf_round4::flap_p0_precompute...` | **捕获 FAIL**（改价后命中旧 seed，bit 不等） |
| T3b | `process_tick.rs` 取 `seed.values().next()` 不按指纹查（=报告 T1） | 同上 | **捕获 FAIL** |
| T10 | `data_sources.rs` `TokenMetaMap::get` 索引 `*i + 1`（=报告 T2 类） | `m2_perf_round4::token_meta_map...` | **捕获 FAIL**（`Some("2") != Some("9")`） |
| T11 | `lifecycle.rs` prune 谓词反转（留 stale 删 fresh；=报告 T3 类） | `m2_perf_round4::fa_prune...` | **捕获 FAIL**（pruned 3≠2） |
| T12 | `backtest_runtime.rs` eligibility 缓存命中恒真（跳过 pairs/exec 签名比较） | `m2_qa_probes` + `m2_t5_buy_path` | **捕获 FAIL**（`reverify_t6_sell_max_executions`、`...card_sizing_and_cooldown`、`...fsf_blocked_starts_cooldown` 3 项） |
| T13 | `engine/lifecycle.rs` `completedPairs` 恒空（=报告 T4） | `m2_perf_round4::eligibility_view...` | **捕获 FAIL**（pair 用例选腿不符） |
| T14 | `write_buffer.rs` `obj_spread_with_metadata` 更新键只追加不覆盖 | `m2_write_buffer::metadata_acc_preserves...` | **捕获 FAIL**（重复 `executed` 键） |
| T15 | `pure.rs` `is_tpa_gate_active_for_load` 恒 false | `m2_cli_prod::prod_engine_tpa_active_hit_e2e` | **捕获 FAIL**（激活 TPA 被误跳） |
| T16 | `strategy/value.rs` `JsVal::prop` 槽位快路径去掉 key 等值检查 | `cheat_state_builder_units` | **捕获 FAIL**（`state_single_tick_sections_and_flags`） |
| T17 | `backtest_runtime.rs` `MemPullTicks` capped `tail_start = cut - 3000 + 1` | `richer-backtest --lib round4_runtime_tests` | **捕获 FAIL**（anchorTickCount 2999≠3000） |
| T18 | `flap_precompute.rs` 预计算 fit tick 用 `price_bnb*1.01`（永远 miss 的 perf mutant） | `m2_perf_round4::flap_p0_precompute...` | **未捕获（PASS）**：语义安全回退，测试无法区分命中/未命中 → N3 |
| T19 | `roundtrip.rs` 删 `bk.min1 = ord`（`ord < old_min1` 分支） | `richer-fa --test t4e_units` | **未捕获（20/20 PASS）**：committed 测试未覆盖该乱序分支 → N4；独立定向探针可捕获（见下） |
| T20 | `cheat_snapshot/mod.rs` 恒跳过 sort | `cheat_snapshot_units` | **捕获 FAIL**（snapshot fixture diff） |
| T21 | `replay.rs` `run` finally 去掉 `drain_background_flushes`（=报告 T5） | `m2_perf_round4::terminal_drain::replay_run_drains...` | **捕获 FAIL**（缺 `drain_bg`） |
| T22 | `prod.rs` `with_async_periodic_flush` 忽略入参恒 false（=报告 T6） | `m2_cli_prod::...nonblocking_order_drain_and_drop` | **捕获 FAIL**（耗时 306ms ≥150） |
| T23 | `write_buffer.rs` `acc_entries` 空快路径跳过 `acc_set`（=报告 T7） | `m2_write_buffer::metadata_acc_preserves...` | **捕获 FAIL**（跨批丢 `keep/a/b`） |

结论：报告所列 T1–T7 等价篡改全部被 committed 测试捕获（**17/19 被 committed 捕获**）；两处未捕获均为「语义安全但测试防不住」的性能/分支回归（N3/N4），已由独立探针补证。报告已列出的 T1–T7 声称属实。

### 3.2 独立探针（临时测试文件/模块，测后删除，均零 DB 零网络）

1. **flap 预计算探针**（`zz_qa_round4_probe.rs`，2 tests passed）：
   - `qa_flap_seed_hit_path_consumed_and_miss_falls_back`：precompute 生成 seed → 将唯一 fingerprint 对应值改成 `1.5×` 喂给 FA → 最终 `launch_price_bnb` 恰等于篡改值（**证明 exact-fingerprint 命中路径真实消费**）；改一笔价格后 → 等于 inline 结果且≠篡改值（回退正确）。
   - `qa_flap_seed_randomized_messy_streams_match_inline`：25 组×600 ticks×5 token 随机流（2000× 异常价、尘额/0 值、out-of-order/重复块序、meta launchPrice 0/正值、fourmeme 混合），`workers=1` 与 `workers=4` seed map 相同，seeded vs plain `launch_price_bnb` 位模式与全因子表逐位相等；`ignore_launch_price_bnb=true` 空 seed。
2. **roundtrip 增量 min 探针**（临时 `#[cfg(test)]` 模块于 `roundtrip.rs`，测后 `git checkout` 还原）：
   - 8000 步随机买卖（乱序块号/None 块）：逐步断言 `min1/min2` 与重扫相等、`bk.c == rt_book_contribution(bk)`、全局 exact/cross 计数与各桶之和相等 → **全通过**。
   - 确定性并列场景（A@5、B@3、A@3）：`min1/min2/c` 全等；记录 `stored w1="B"` vs `rescan w1="A"`（仅 `min1==min2` 并列、输出不可观测；见 N4）。
   - 定向序列（A@5、B@4、A@3）在正常代码通过；应用 T19 篡改（漏 `min1=ord`）后断言失败（`min1` bits 不等）——证明探针可捕获而 committed `t4e_units` 不可。
3. **异步终态 flush 错误传播探针**（临时测试追加 `m2_cli_prod.rs`，测后还原）：慢传输 150ms + 首个后台 flush 占住 gate → 加入终态失败 trade 行 + 再 spawn 一个后台 flush → 调 `sink.flush("exp1")`：结果 `flush_ok=true, trades_rows=0, logs_has_bad=true`。**复现 N1**：终态批被排队后台线程抢走，写失败只记 ERROR（「周期性 flush 失败 / 批量插入失败」），`flush()` 返回 `Ok(())`，`ReplayEngine::run` 不会据此置 failed。

---

## 4. 182 实测证据审计（只读 ssh；未重跑基准/未写 DB）

只读核对对象：`/home/ubuntu/m2perf4-out/{evidence.json,diag.json,exact.json}`、DB REST 只读查询、182 `ps`/HEAD。

| 报告声称 | 独立核对结果 | 判定 |
|---|---|---|
| 实验 `63bdb806-…`、`24426c80-…` 均 completed 留行 | DB：`63bdb806` status completed（created 06:58:45Z, started 07:09:46.244Z, stopped 07:10:50.077Z, trading_mode=backtest）；`24426c80` completed（started 07:09:16.878Z, stopped 07:09:21.229Z）；当前 running/initializing 实验仅 live `a000d92c`，无 backtest 在跑 | ✓ |
| 全窗 63.737s vs JS 66.432s（0.96×） | evidence `replay_s=63.738`（start 07:09:46.337 → done 07:10:50.075 = 63.738s；报告取日志 63737ms）；`66.432/63.738=1.0423` → 0.959×、快 4.1%，与报告一致；JS 66.432s 引自 round3 报告 | ✓（JS 值未重跑） |
| 装载 14.769s / 预计算+配置段 4.773s | evidence `load_s=14.769`（first 07:09:26.795→ready 07:09:41.564）、`precomp_gap_s=4.773`（ready→start）；`start` 与 DB started_at 差 93ms；段内「约 3.1s 预计算」无日志/计数佐证 | ✓ 数值自洽；内部控制项未独立复核 |
| 后台 flush 41 次 / 55.636s | evidence `flush_count=41`, `flush_sum_ms=55636`；330,590 ticks / 5000 = 66 个边界，41 应为**非空「flush 完成」日志条数**（其余边界线程取到空批或合并），与实现自洽；原始日志已删，无法独立计数 | ✓ 文件自洽；残余 |
| 完整性三条 0/0/0 | evidence `ERROR=0, WRITE_FAIL=0, GATE_EXC=0`；原文日志未保留；DB 行数与 diag Rust 导出全等且无异常行可作旁证 | ✓（摘要自洽） |
| 诊断对拍 diff=0：832/108/3364/15079/15079/52 全 matched，`tradeSignalRef` 216/0 | `diag.json`：`equal=true, diffCount=0`；rows：experimentsWrites 1/1、perToken 52/52、signals 832/832、snapshots 3364/3364、tokenRows 15079/15079、tokenStatuses 15079/15079、trades 108/108，全部 missing=0 extra=0；relations.tradeSignalRef checked=216 diffs=0；`requireRowOrder=true`。DB 实查 Rust 实验行数：signals 832、trades 108、snapshots 3364、experiment_tokens 15079，与 Rust 侧导出数逐一吻合 | ✓ |
| exact 53235 volatile | `exact.json`：`equal=false, diffCount=53235`，rows 全部 matched missing=0 extra=0；`diffs` 仅保留前 100 条，全部为 `calculatedAt/stopped_at/observation.{durationMs,maxYieldMs,replayYields}/signals.id` 等 volatile；`diag.json` 在忽略 volatile 集后 diff=0（ignored hits=53233），说明全部非 volatile 路径相同，余 2 条与 `$.observation` 叶子展开（durationMs/maxYieldMs/replayYields 3 项 vs 符号串 1 命中）自洽；无法逐条核 53235 全路径（文件截断） | ✓ 逻辑闭合 + 抽样全 volatile；全路径未独立复核 |
| stats/metrics 逐位相同 | evidence `statsEqual=true, metricsEqual=true`；DB `63bdb806.stats`：winRate 63.46153846153846、bnbChange 2.5705427366223876、profitCount 33、lossCount 18、tokenCount 52、totalSpent 10.399999999999995、totalReturn 24.716757082907584、totalReceived 12.970542736622383，与 round3 JS 对拍值逐位一致；metrics 15 键（signalCount 692、signalExecuted 108、trades 108/108、debounceFired 229267、preFilterSkipped 23581、faPruned 16185、initialBalance 100、finalBalance 102.4537、profitBnb 2.4537、profitPct 2.45 等）见 evidence | ✓ |
| 30m 子窗 4259ms vs JS 4716ms（0.90×） | evidence `w30m.replay_s=4.259`，load 3.198s，precomp_gap 0.314s，flush 2/3198ms，完整性 0/0/0；DB `24426c80` 与 JS `3a151ab6` 行数完全一致（signals 70、trades 2、snapshots 60、experiment_tokens 449），`stats` 逐字段完全相同（winRate 100、bnbChange 0.08679592542559803、tokenCount 1、totalReturn 43.397962712799014、totalSpent 0.2、totalReceived 0.286795925425598）；JS 行 started/stopped 差 4.747s（报告 4716ms）；30m 未做行级 JSON 导出（报告已诚实声明） | ✓ 统计/行数 DB 核对；毫秒与行级未独立复核 |
| 版本横幅 PT333/CF1/FP183/AF3/BPF3/SPT8 / 包 v185 | 合并树常量：PT333/CF1/FP183/AF3/BPF3/SPT8 齐全；DB strategy_library `479f3109-…` name=trading-standard-v1 version=185，与实验 config.strategyId 一致；配置窗口 `2026-12-23T00:00Z~2026-12-24T04:40Z`、30m 窗口 `12:40Z~13:10Z`、signalGateReal=true、点类型激活 11 个 | ✓ |
| 182 主树未动 / live 未碰 / 无残留 | 主树 HEAD `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`；PID 3741395 live 仍运行；无 `richer-js-m2perf4`/`richer-cli backtest` 残留进程；`/home/ubuntu` 仅剩 `m2perf4-out/`（3 JSON 共计 50KB） | ✓ |
| 报告 §1/§4「7 crate 全量 2058 passed / 0 failed」 | 合并树实跑 7 crate = 1659 passed / 1 failed / 3 ignored（失败为上述 main 侧 coverage 测试漂移）；workspace 全量分两批实跑合计 2066 passed / 1 failed / 3 ignored。2058 应对应分支 base 树（`dbab78d10` 时 report 172，测试期望 172）；合并后 main 侧新增测试 + M-B1 使合并不复现 | **文档计数口径不准**（N2） |

**证据残余（诚实边界）**：原始运行日志/36MB 导出 JSON 已清理；无法独立重算 `回放 63.737s`/`41 次 55.636s`/预计算 3.1s/30m 4716ms，也无法逐条检查 53235 个 exact diff 路径；上述结论基于小型摘要 JSON + DB 只读交叉核对。`evidence.json` 的 `done` 与 DB `stopped_at` 相差 2ms，说明该次运行结束时没有尚未完成的后台 flush 拖尾（否则 `finally` drain 会推迟 stopped_at）；但此结论不适用于 N1 的故障场景。

---

## 5. 未越界检查

- 变更仅限 `rust/` 27 文件 + `docs/rust-migration/` 3 文件（`README.md`、round4 报告、两份 spec 附录）；无 JS/策略/DDL/配置改动；`rust/Cargo.lock` 无变更；无新外部 crate（`Cargo.toml` 仅加 release profile）。
- 生产源码 diff 无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`dbg!`/`println!`/`eprintln!`/新增 `unsafe`；无 `R4PROF` 等插桩残留。
- 合并拓扑：`4f863ab8c` 第一父 `eca4db56b`、第二父 `2ac398cdb`；`git diff --name-only eca4db56b..4f863ab8c` 恰 30 文件；30 文件内容与 `2ac398cdb` 逐文件一致（仅 README 两侧追加合并），无冲突解决残留。
- 182 只做只读 ssh（读文件、读 DB REST、ps、git rev-parse），未起进程、未改主树、未动实验行/live。

---

## 6. 设计评估与建议

1. **后台周期 flush 是否对生产 CLI 默认开启？** 应保持当前「库默认同步、仅生产 CLI opt-in」：已核对 `richer-cli/src/backtest_prod.rs:634` 确实开启 `.with_async_periodic_flush(true)`（全仓唯一生产构造点）；fixtures/单测/其他调用方默认同步，确定性不变。收益明确（182 回放从同步 flush 阻塞 45s 降到主循环不再等待）。**安全边界尚有一处需补**：N1 终态错误传播竞态——建议在 `BacktestWriteBuffer`/`ProdReplaySink` 记录后台 flush 的累计错误（如 `Arc<AtomicUsize>` 或错误标志），终态 `flush()` 在 drain 后若发现后台有错误返回 Err；或让后台 flush 仅处理 spawn 时快照、终态批由终态 flush 独占写（保留 fail-loud 语义）。不修时至少在报告中改口径为「写失败日志保留、但终态状态可能仍 completed」，并补 committed 回归测试（本报告探针可直接转正）。另建议给排队后台线程加单 worker 队列/上限（N7）。
2. **LTO `thin` + `codegen-units=1`**：仅影响 release 构建时间与产物，无运行时语义影响；dev 测试不受影响。本地未做 release 编译耗时对比（报告称 182 使用了该 profile；属残余）；若 CI 有 release 构建时限需关注。
3. **是否值得合并**：代码质量/收益比高，语义保持证据充分（全套测试、17 项 tamper、独立探针、182 诊断 diff=0），**值得保留/合并**（已在 main）。合并后应尽快处理：① main 侧 `m2-coverage-report.json` 187 vs 测试 172 的失败（否则所有验收入口红灯）；② N1 异步终态错误传播；③ N3/N4 补 committed 回归（预计算命中 sentinel、roundtrip 乱序 min）；④ 更新报告 §1/§4 测试计数口径与 README「unQA」状态文字。
4. **Gate 2**：**不应标 Gate 2**。本轮只是单代表窗口 frozen 基准的性能优化；M2 剩余多窗 w1~w4/金狗、exact=0/`volatile` 口径、M1-T4+M3+M5 端到端等未闭合，且合并 HEAD 存在上述既有 main 测试失败。

---

## 7. 发现清单

### Blocking（本轮 diff 内）

- **无（B=0）**。

### 合并 HEAD 既有阻断（非本轮引入）

- **M-B1（main 侧测试漂移）**：`m2_t9_fixtures::m2_t9_coverage_report_is_consistent_and_honest` 在 `eca4db56b` 与 `4f863ab8c` 均失败（测试期望 172，报告为 187；`efd0007e1` 重生成报告未同步测试）。本轮 diff 未触碰这两文件。影响：合并 HEAD 7-crate/workspace 全量测试非全绿；需单独提交修正（更新测试期望到 187 或重生成匹配报告，并核对 fixture-index 187 与 `m2T9Count=165` 的文档口径）。

### 非阻断 / 种子风险 / 测试盲区（N）

1. **N1 异步周期 flush 终态错误传播竞态（建议后续尽快修）**：`ProdReplaySink::flush` 先 `drain_background_flushes()`，但排队/在飞的后台线程在 drain 期间会 `take_batch` 抢走**终态批**并写入；若写失败，错误只由后台线程记 ERROR，`flush()` 随后对空批返回 `Ok(())`，`ReplayEngine::run` 仍走 completed（round3 同步路径该错误经终态 `flush() -> Err` 置 failed）。独立探针已复现（§3.2-3）。JS 侧 `_writeBuffer.flush` 本身吞 DB 错误且不 reject，故「日志+completed」与 JS 观测一致，但与本轮报告「错误传播不变」不符且 Rust 终态状态变得依赖线程时序。非数据静默丢失（行确实失败且日志有 ERROR），但会误报 completed，建议按 §6.1 修。
2. **N2 报告测试计数口径不准**：报告 §1/§4 将 workspace 2058 passed/0 failed 写成「7 crate 全量」；合并树 7 crate 实测 1659 passed/1 failed/3 ignored（既有 M-B1），workspace 分两批 2066 passed/1 failed/3 ignored；分支 base 树才可能为 2058/0。README 附录仍写「unQA、未 push/未合 main」，属历史状态文字。
3. **N3 flap 预计算命中率无观测 + committed 测试防不住「永远 miss」**：测试只能验回退路径数值正确，无法区分命中/回退（T18 mutant 存活）；生产无 hit/miss 计数/日志，182 只能凭墙钟推断。另预计算未建模 dust tick gate（`bnb<min_tick_bnb` 的 t 在回放被跳过但预测器仍计），只会造成部分 token miss 回退、不影响正确性。建议：加 sentinel seed 测试 + hit/miss 日志/统计。
4. **N4 roundtrip 增量 min 两个边界**：① committed `t4e_units`/fixtures 未覆盖 `ord < old_min1`（已有钱包乱序更早）分支，T19 漏更新 `min1` 仍全绿；独立探针证明正常代码 min1/min2/c/计数器全等且能捕获 T19，建议补 committed 单测；② 并列最小（`min1==min2`）时 `w1` 可能保留与 JS `_rtBookRefreshMin` 不同的并列钱包（探针 `"B"` vs `"A"`），对所有因子/贡献/输出不可观测（消费点在两值相等时退化），仅 `snapshot_state_encoded` 的 `_rtAmtBook.w1` 可观察；182 diag diff=0。
5. **N5 `JsVal::prop` 快路径重复 key 理论边界**：固定槽位 key 等值检查只防「不同 key」，若对象含重复 key 且目标 key 已出现在更早索引，旧首匹配与新槽位返回值可能不同；生产固定形状 Tick/Wallet 无重复 key，未见可达路径。
6. **N6 182 证据为摘要级且原始日志已删**：只能核对 summary JSON + DB 行数/统计/时间戳；41 次/55.636s、3.1s 预计算、exact 53235 全路径、30m 毫秒数未能独立重算；报告已诚实列部分边界，但 §6 的 41 次计数与 66 个边界 spawn 的差异应解释为「非空 flush 日志数」，避免误读为 flush 调用次数。
7. **N7 后台 flush 线程无上限 + gate panic 风险**：每 5000 tick 无条件 spawn（330k=66 上限），慢 DB/故障时线程排队累积；`flush_gate` 非 RAII，后台线程 panic 于 `do_flush` 可使 gate 永久 true、随后终态 flush 死等（极端路径；transport 正常不 panic）。建议单 worker 队列/上限与 RAII guard。
8. **N8 预计算未命中 token 的边界差异清单**（仅影响命中率，不影响语义）：dust tick gate 未镜像、`timestamp=Infinity` FA 视为 truthy 而预测器跳过、`flap_p0_cache_path` 非空时 FA 不走 seed 但 CLI 仍做预计算（浪费 CPU）。若后续要优化装载期耗时，可对齐这些条件。
9. **N9 构建/警告范围**：`-D warnings` 仅对 7 crate 跑；其余 4 crate 存在既有 `richer-config: unused dependency richer-core` manifest 警告（与 diff 无关）。本地未复跑 release LTO 构建与耗时。

---

## 8. 结论与残余风险

- **本轮范围（`2ac398cdb` / 合并 `4f863ab8c` 的 M2 perf round4 改动）：PASS（范围限定）**。语义保持静态审阅逐项通过；合并无冲突改动；7 crate 测试 1659 passed / 3 ignored / 仅 1 个既有 main 侧失败；`-D warnings` 0；17 项 tamper 被 committed 捕获 + 2 项独立探针补证；182 报告核心数值与 DB/摘要证据自洽且无夸大；无新 crate/Cargo.lock/JS/策略/DDL/插桩残留。
- **合并 HEAD 全量测试绿色：FAIL（既有 main 侧 M-B1，非本轮引入）**。需另提交修复；不因此否定本轮代码质量，但 Gate/验收前必须处理。
- **建议合并后修复项**：M-B1（main 测试期望 187）；N1（异步终态写失败错误传播）；N3/N4 补 committed 回归；N2 报告计数/状态文档；N7 worker 上限/guard。
- **残余风险**：N1 仅在「终态批写失败 + 后台线程抢批」竞态触发（成功率极低但可复现）；182 证据无原始日志/全量 diff 路径无法二次复核绝对数值；M2 多窗与 exact=0 口径未闭合，本轮不构成 Gate 2。
- **明确不构成**：Gate 2 / 完整 M2-T9；未重跑 182 基准、未改任何实验/DB 数据、未测 release LTO 编译时间。

（本 QA 报告仅提交在新分支 `qa/m2-perf-round4`（基于 `4f863ab8c`），未 push、未合 main；临时 target `/private/tmp/qa-m2-perf4-target`、`-target-warn`、探针/脚本与复制的 `config/strategy-packs/` 均已清理，工作树与分支保留。）
