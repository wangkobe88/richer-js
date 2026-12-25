# M2 回放性能第四轮优化报告（JS↔Rust 深度剖析 / 后台周期 flush / flap P0 装载期预计算 / 热路径分配与转换）

- 日期：2026-12-25（UTC）
- 作者：rm-rust-dev / rm-integration-dev
- 分支：`feat/m2-perf-round4`（worktree `/private/tmp/rm-m2-perf4`，**未 push、未合 main**）
- 基线：`main` @ `dbab78d10`（含 perf3 `74695aead`、多窗准备、TPA 等）
- 前序输入：`docs/rust-migration/gates/m2-perf-round3-report.md`、`qa-m2-perf-round3-verification.md`、`m2-perf-round2-report.md`
- **不构成 Gate 2 / 完整 M2-T9**；不改任何 QA 报告原文，不改 `divergence.json`，不改策略/因子/门层/精度/输出/时序语义

## 1. 结论摘要

1. **根因不是「Rust 单线程比 JS 慢 2 倍」，而是三块可量化的结构性开销**：
   - perf3 回放 126.884s 中 **45.231s（62 次）是同步周期 flush 阻塞主循环**（JS 为 fire-and-forget Promise 与回放重叠 + undici keep-alive）；改为生产 opt-in 后台 flush 后，回放直接降到 86s 级（但后台 62 次 flush 自身仍约 50s 的 curl/TLS 子进程 CPU 开销，与主循环争用 CPU）。
   - **flap P0 拟合**：Rust `jsnum::log` 为软件实现，650 次 flap 首次 35-tick 拟合单次约 20ms，合计约 13s 纯 CPU；且尝试「异步线程池 offload」后在**同一 tick 立即需要因子**，`resolve_wait=13.056s/650` 完全抵消并发收益（prof3 实测，代码已剔除）。改为**装载期按精确指纹投机预计算 + 精确命中才消费 + miss 回退内联拟合**：拟合计算移到装载阶段用 2–4 线程并行完成，回放主循环只做 O(1) 指纹查表。
   - **FA/引擎热路径的额外分配与线性扫描**：`TokenMetaMap::get` O(n) 线性扫（`register_token` 曾占 3.2s）、`prune_stale_tokens` 的 `shift_remove` O(n²)、每 tick `PoolToken`/因子表多次克隆、`JsVal::prop` 对固定形状 tick/wallet 行每次线性扫 12–27 键、eligibility/fsf 全量 token 对象转换、TPA inactive 仍构建 330k tick 的 `JsVal` 索引、gate pull 先深克隆整行 `Vec<JsonValue>` 再转 `JsVal`、sell path 重复 `PoolToken` clone 与因子表再转换、`acc` 空时 metadata 多一次深拷贝等。
2. **本轮语义保持优化（已落地）**：后台周期 flush（opt-in，生产 CLI 开启，测试默认同步）、flap P0 装载期预计算（fingerprint 精确命中）、`TokenMetaMap` HashMap 索引、FA prune `retain` O(n)、eligibility 轻量视图+缓存、`JsVal::prop` 固定槽位 O(1) 快路径、`FactorObject` key `Cow<'static,str>`、write-buffer metadata 减少克隆、`MemPullTicks::pull` 直接 `JsonValue→JsVal`、cheat snapshot 已有序跳过 sort、sell path 复用因子 JsVal 与 token、TPA inactive 跳过 tick index、wallet/roundtrip 写入改用 `get_mut`/`contains` 减分配、`with_async_periodic_flush`、`[profile.release] lto="thin" codegen-units=1`。**未改任何策略/条件/因子公式/门层/数据格式/输出语义**。
3. **182 同一窗口/同一 frozen 缓存干净实测**（新实验行 `63bdb806-fe55-45d4-86ff-cc16d2c2f937`，completed 留行）：**回放 63.737s，首次低于 JS 基线 66.432s（0.96×，快 4.1%；perf3 126.884s → 1.99× 加速）**；诊断对拍 diff=0、exact 53235 全 volatile、stats/metrics 逐位同、完整性 0/0/0；30m 子窗 4259ms vs JS 4716ms（0.90×）。见 §6。
4. 本地零 DB/网络测试：7 crate 全量 **2058 passed / 0 failed / 3 ignored**；`RUSTFLAGS="-D warnings" cargo check --tests` 0 警告；生产 diff 静态扫描 0 命中；无新 crate、`Cargo.lock` 无变更；**7/7 tamper 反证均被对应测试捕获**。

## 2. JS↔Rust 深度对比（根因量化）

### 2.1 墙钟拆解（同一 28.67h frozen 窗口）

| 指标 | JS 基线 `23460660` | Rust 第二轮 clean frozen `8d4167e9` | Rust 第三轮 clean frozen `2baaee5c` | Rust 本轮 clean（§6） |
|---|---:|---:|---:|---:|
| 回放耗时 | **66.432s** | 206.591s | 126.884s | **63.737s** |
| 装载（frozen） | 54.4s（warm） | 14.0s | 10.7s | **14.769s（另 4.773s 预计算/配置段）** |
| 周期 flush | 62 次约 32.2s（后台，与回放重叠，undici keep-alive） | 50.9s / 62（同步阻塞） | 45.231s / 62（同步阻塞，均 729.5ms） | **41 次 / 55.636s（后台，含争用等待）** |
| 相对 JS 回放 | 1.00× | 3.11× | 1.91× | **0.96×（Rust 快 4.1%）** |

- JS 日志分段（round3 已记录，仅作量级参照）：`advance=24.976s`（其中 fire 229,267；fireBuild 4.225 / fireEval 6.790 / gateLayer 4.215 / fireFull 2.303+1.653 / fireCheap 10.080+2.574 / skip 216,451）、`processTick=20.114s`、`buildFactorMap=12.775s`、`sell=0.718s`、`other=15.548s`；周期 flush 在 Node 事件循环外后台执行。
- Rust perf3 的 126.884s = **同步 flush 45.231s** + 主循环纯计算 ~81.65s。也就是说「慢 1.91×」里约 0.68× 是确定性 I/O 串行模型差异，0.7× 是 flap fit/分配/扫描等纯计算差异；本轮分别处理两者。

### 2.2 Rust 本轮优化前剖面（prof4，临时 `R4PROF` 插桩，未入提交；插桩本身有额外开销）

- `loop.dispatch_buy = 45.959s`（calls=330,590；其中 `buy.cheap_build 20.939s/229,267`（含 `fa.subset_build 10.832s/242,083`）、`buy.eval_buy_path 18.395s/12,816`、`buy.trigger_build 3.282s/12,816`、`buy.may_trigger 1.599s`、`buy.cheap_adapter 0.548s`、`buy.token_js_cheap 0.247s`）
- `loop.fa_process_tick = 16.077s/281,609`；其中 `fa.wallet_agg 8.523s`、`fa.price32 3.696s`、`fa.momentum_block 2.712s`、`wallet.roundtrip 2.636s`、`fa.pre_wallet 1.502s`、`fa.recent_push 1.078s`、`wallet.activity_write 0.784s`、`wallet.block_buy_tables 0.628s`、`wallet.dump 0.250s`
- `flap.resolve_wait = 13.056s/650`（异步 fit 池在同一 tick 立即等待；另有 `p32.flap_fit 47,742 calls`）
- `fa.full_build 10.596s/12,535`（`t4e 3.309 / t4b 2.761 / t4d 2.217 / t4c 1.218 / t4g 0.364 / t4f 0.119`）；`held.build_factor_main 9.211s/9,794`
- `buy.gate_layer = 9.148s/636`：`gate.prepare_total 7.483s` → `gate.prepare_snapshot 6.599s`（`cheat.try_build_total 3.449s`〔`cheat.compute_derived 2.309`〕、`bp.compute_derived 3.146s`〔`bp.famous 1.063 / bp.s327 0.448 / bp.s_rhythm 0.214 ...`〕）、`gate.prepare_pull 0.841s`；`buy.step4_full_rebuild 1.386s/2,303`
- `buf.add_signal_update 2.778s/2,016`（`buf.update.meta_block 1.888s`）
- `held.eval_sell_path 2.192s/9,794`；`held.hard_exit_chain 0.715s`；`loop.held_branch 3.128s`
- `ensure_pull_index 2.743s`（`pull_index.build 1.010 / tick_vals 1.396 / tpa_index 0.336`）；`loop.fa_prune 1.723s/339`；`loop.register 0.766s/15,079`
- `loop.periodic_flush 0.004s/61`（后台线程异步后主循环不再等待；后台 flush 自身 CPU 仍计入进程 User time）

### 2.3 核查到的「Rust 额外工作」与 HTTP 开销

1. **flush 传输模型差异（最大项）**：JS 用 undici 全局 keep-alive，每次 flush 仅 HTTP 请求/响应开销且与主循环事件循环并发；Rust 生产 sink 每次调用起 curl 子进程并新建 TLS 连接（无 keep-alive），62 次 flush 各自 ~730–1100ms。同步时直接阻塞主循环 45s；后台化后墙钟不再阻塞，但 62 次 curl 的进程/TLS/JSON 序列化 CPU 仍与主循环争用（最终回放中背景 flush 合计 ~50s CPU，普通 4 核/8 核机上约带来数秒级 CPU 争用），这也是历史 `clean` 波动的一部分原因。
2. **flap fit 软件 `log`**：`richer_core::jsnum` 的 `log` 为精确 JS 语义实现（迭代量较大），fit 算法对 35 tick × 8 候选反复求 log，单币约 20ms；JS V8 原生 Math.log 快一个数量级以上。本轮不改变 JS 数值语义，改用「预计算 + 多线程 + 精确指纹复用」把成本移出回放关键路径。
3. **重复对象/字符串分配**：FA wallet 聚合对同一钱包反复 `to_lowercase()`/`to_string()` 与 `insert` 覆盖（即使 key 已存在）；roundtrip 刷新整本 min 表；`JsVal::prop` 对固定形状行逐字段线性扫；`FactorObject` 每帧 clone 全部 key String；eligibility 为每次 may_trigger 全量构造 token JsVal；fsf 为每次卖出评估构造全量 token+factors；gate pull 先把 330k 行深拷贝为 JsonValue 再转 JsVal。
4. **inactive 机制仍做全量准备**：TPA 门未激活（本窗口无 `tpaCheck:'active'` 点位类型）时，装载日志已明确跳过预载，但 `ensure_pull_index` 仍为 TPA 构建 330k tick 的 JsVal 索引（0.336s + 额外 `tick_vals` 生成）。（注：本轮最终 clean 日志里 load 阶段已由主逻辑跳过 TPA；`ensure_pull_index` 的双保险 `tpa_load_active && !injected` 防止非 load-pipeline 测试/调用路径重复构建。）
5. **O(n)/O(n²) 结构**：`TokenMetaMap` 线性查找 17,298 个 token；`prune_stale_tokens` 用 `shift_remove` 维护顺序（每轮 prune ~1.7s，339 轮）；`build_pull_index` 上一轮已修，但 pull 转换仍多一次深拷贝。

## 3. 本轮优化项与语义保持依据

> 所有改动均不改变策略条件/因子公式/门层判定/精度/落库行结构；新增/修改测试全部零 DB 零真实网络。

### 3.1 后台周期 flush（最大墙钟收益；opt-in）

- `ProdReplaySink.buffer` 改 `Option<Arc<BacktestWriteBuffer<...>>>`；新增 `async_periodic_flush`（默认 **false**，生产 CLI `backtest_prod.rs` 显式 `.with_async_periodic_flush(true)`）与 `flush_handles`。
- `periodic_flush`：opt-in 时 `reap_finished_flushes()`（回收已完成线程、线程 panic 打 ERROR 同款日志）→ spawn `backtest-periodic-flush` 线程执行同一个 `b.flush(exp)`；线程创建失败时**同步回退**（批量仍落库）。
- `BacktestWriteBuffer::flush` 内部自有 flush gate/swap-and-write 串行化，主循环在后台 flush 期间只向 pending 队列追加；不会并发写同一批或丢行。
- `ReplaySink` 新增 `drain_background_flushes()`（默认 no-op）：`ReplayEngine::run` finally 在 `drain_direct_writes()` **之前**调用；`stop()` 同样先 drain 再置 stopped；终态同步 `flush()` 先 join 后台线程再刷剩余批次；`ProdReplaySink::Drop` join 兜底。
- 反证测试：`m2_cli_prod.rs` 新增 2 项（慢传输下非阻塞时序、顺序、drain、Drop、错误日志、默认同步保持）；`m2_perf_round4.rs` 新增 terminal drain 顺序（run 成功/失败路径与 stop 路径）。默认构造路径逐字保持旧同步行为，既有 fixture 测试零改动全绿。

### 3.2 flap P0 装载期精确指纹预计算（回放 −13s 级）

- 新模块 `richer-backtest/src/flap_precompute.rs`：按 `ReplayTick` 流预测每个 token 的前 35 个可靠 fit tick（镜像 FA `process_tick` 的 outlier/reliable/platform/launchPriceBnb 判据），线程池（`available_parallelism().min(4)`）调用 `fit_flap_p0_pure` 计算 P0，以 `flap_p0_fingerprint_hex` 为 key 返回 seed map；仅保留 >0。
- 生产 CLI 在 `run_load_pipeline` 后、`ReplayEngine::new` 前调用并写入 `fa.seed_flap_fit_cache(seed)`（`richer-fa/src/lib.rs` 新增字段/seed 接口）。FA `process_tick` 达到 35 tick 且无外部 cache path 时计算实际指纹，**仅 exact key 命中且值 >0 才消费**；任何不一致（meta 预设 launchPrice、prune/reanchor、异常 tick 等）自动走原内联 `fit_flap_p0_with_cache`，语义与旧路径完全一致。
- 评估后剔除的方案（留档）：异步 fit 线程池 + 同 tick wait 无效（prof3 实测 `resolve_wait=13.056s` 与同步拟合同量级，且增加状态机复杂度），本轮已完全移除该代码。
- 反证测试：`m2_perf_round4::flap_p0_precompute_cache_hits_exact_fingerprint_and_falls_back_on_mismatch`（命中结果与内联 `fit_flap_p0_pure` 逐位相同；改动价格使指纹失配时回退内联并得到正确结果）。

### 3.3 引擎/FA/分析热路径（语义保持）

| 文件 | 优化与等价依据 |
|---|---|
| `richer-backtest/src/data_sources.rs` | `TokenMetaMap` 加 `HashMap<String, usize>` 索引，`get/set` O(1)；`entries` 保持插入序（`PartialEq` 仅比 entries）；`m2_perf_round4::token_meta_map_index_preserves_insertion_order_and_overwrite` 锁定顺序/覆盖/比较语义 |
| `richer-fa/src/lifecycle.rs` | `prune_stale_tokens` 用保序 `retain` O(n) 替代两次 `shift_remove` O(n²)，返回 pruned 计数与容量行为不变；`m2_perf_round4::fa_prune_retains_insertion_order_and_matches_shift_remove_semantics` 对照旧语义 |
| `richer-fa/src/process_tick.rs`, `wallet.rs` | `tick_wallet_addr` 返回 `Option<&str>` 零分配；wallet 聚合对已有 key 用 `get_mut`/`contains` 避免 `to_string` 重建；roster 小写判断 `roster_contains_lower`（已 ASCII 小写时零分配，非 ASCII/大写回退 `to_lowercase`）；roundtrip 写入 `get_mut`；语义同值 |
| `richer-fa/src/roundtrip.rs` | 已有钱包 ord 下降时 O(1) 增量更新 `min1/w1/min2`（删除全表 `rt_book_refresh_min` 扫描）；非有限或旧 min 非有限时仍回退全表刷新；写入改 `get_mut` |
| `richer-engine/src/abstract/lifecycle.rs`, `factor_adapter.rs` | 新增 `pool_token_eligibility_jsval`（仅 `completedPairs` 数量 + `strategyExecutions` 的 count/lastExecuted 字段，供 may_trigger/evaluate eligibility）；`pool_token_fsf_jsval`（仅 token/symbol，供 fsf_eval）；backtest runtime 新增 `elig_cache`（按 token 签名失效）与空对象缓存；`m2_perf_round4::eligibility_view_matches_full_token_data_for_strategy_eligibility` 逐位/逐字段差分 |
| `richer-strategy/src/js_value.rs`, `strategy/value.rs`, `strategy/sell_point_type.rs`, `factor_adapter.rs` | `FactorObject.entries` key 改 `Cow<'static, str>` + `from_cow_entries`，`adapter_for_frame` 不再逐键 clone String；`JsVal::prop` 对固定 tick/wallet 形状增加槽位快路径（**仅当槽位 key 与请求 key 完全一致**才返回，否则回退原 first-match 线性扫描；非固定 shape 对象零影响） |
| `richer-backtest/src/backtest_runtime.rs`, `richer-backtest/src/pure.rs` | `MemPullTicks::pull` 直接由 `JsonValue` slice 转 `JsVal`（不再先深克隆 Vec 再转），保留 capped head/tail 合并、去重 key、`block_time` 就地补丁与 anchorCount 语义；`round4_runtime_tests::mem_pull_ticks_direct_jsval_matches_legacy_reference` 逐位对照旧实现；`ensure_pull_index` 仅在 `tpa_load_active && !tpa_wallet_ticks_injected` 时构建 330k tick JsVal/TPA index；`evaluate_sell_path_at` 接受预取 `PoolToken` 免二次 clone，`factors_js` 每 held tick 只转一次并传 `fsf_eval` 复用；`eligibility_token_jsval` 缓存 |
| `richer-backtest/src/write_buffer.rs` | `obj_spread_with_metadata` 避免合并 existing pending update 时深克隆随后被覆盖的 metadata；acc 为空时直接存/复用当前 metadata（一次拷贝而非两次），空/非对象回退旧路径；`m2_write_buffer::metadata_acc_preserves_base_only_keys_on_same_batch_merge`（含跨批 acc）锁定保留仅 base 有的 key 与键序 |
| `richer-analysis/src/buy_point/service.rs` | `prepare_gate_layer` 去掉 `rows_val` 整表深克隆（借用/转换合并）；`richer-analysis/src/cheat_snapshot/mod.rs` `build_snapshot_data` 若已按 comparator 有序则跳过 V8 TimSort（同序不变；无序回退原排序） |
| `richer-backtest/src/prod.rs`, `replay.rs`, `richer-cli/src/backtest_prod.rs` | 后台 flush（见 3.1）；`register_token` 去掉多余 `meta.clone`；`run`/`stop` drain 顺序；生产 CLI 开启后台 flush |
| `rust/Cargo.toml` | `[profile.release] lto = "thin"; codegen-units = 1`（仅编译优化，不改语义；本地 release LTO 构建成功、182 用该 profile 实测） |

## 4. 测试、警告、静态扫描与 tamper 反证

- 本地零 DB/网络：`cargo test --offline --manifest-path rust/Cargo.toml --workspace` → **2058 passed / 0 failed / 3 ignored**（237 个 test result 段全部 0 failed；3 ignored 为既有 ignored bench；`m2_perf_round4` 6、`m2_write_buffer` 15、t4e/t4g 等 roundtrip 相关套件已按最终源码复跑全绿）。新增：`richer-backtest/tests/m2_perf_round4.rs` 6 项（flap 预计算命中/miss、TokenMetaMap 顺序、FA prune 顺序、eligibility 差分、run/stop drain 顺序 2 项）；`backtest_runtime::round4_runtime_tests` 1 项（pull 直转差分）；`m2_cli_prod.rs` +2 项（异步定期 flush 非阻塞/顺序/drain/Drop/错误日志/默认同步）；`m2_write_buffer.rs` +1 项（同批/跨批 metadata base-only key 保留）；既有 `m2_fixtures_parity`、`m2_t4_replay`、`m2_t5_buy_path`、`m2_t9_*`、`m2_perf_round2_*`、`m2_perf_round3` 等全绿。
- `RUSTFLAGS="-D warnings" cargo check --offline --tests --workspace`：**0 warning**。
- 生产 diff 静态扫描（`git diff HEAD -- 'rust/crates/*/src/**'` 新增行）：无 `.unwrap()` / `.expect(` / `panic!` / `todo!` / `unimplemented!` / `dbg!` / `println!` / `eprintln!` / `unsafe` / `hasattr`；无 `Cargo.lock` 变更、无新外部 crate；`git diff --check` 干净；临时 R4PROF 插桩已全部移除（未入提交）。

### 4.1 Tamper 反证（临时改坏生产码 → 目标测试必须红灯 → 备份逐字节还原）

| # | 临时篡改 | 目标测试 | 结果与断言 |
|---|---|---|---|
| T1 | flap precompute seed 不比对 fingerprint，直接取任意值 `seed.values().next()` | `m2_perf_round4::flap_p0_precompute...` | FAIL：失配场景命中错误 P0 |
| T2 | `TokenMetaMap` 索引写入恒 0 | `m2_perf_round4::token_meta_map...` | FAIL：覆盖/查找位置错误 |
| T3 | FA prune 条件恒真（不淘汰） | `m2_perf_round4::fa_prune...` | FAIL：pruned/保留集合不符 |
| T4 | eligibility 轻量视图 `completedPairs` 恒空 | `m2_perf_round4::eligibility_view...` | FAIL：与全量 token 视图差异 |
| T5 | `ReplayEngine::run` finally 跳过 `drain_background_flushes` | `m2_perf_round4::replay_run_drains...` | FAIL：顺序日志缺 `drain_bg` |
| T6 | `async_periodic_flush` 开关恒 false | `m2_cli_prod::prod_replay_sink_async_periodic_flush...` | FAIL：慢传输阻塞断言 |
| T7 | acc 空快路径跳过 `acc_set`（丢跨批 metadata 累加器） | `m2_write_buffer::metadata_acc...`（含新增跨批用例） | FAIL：跨批 `keep:9` 丢失/合并键缺 |

> 还原后全部目标测试重新全绿；`git diff` 无 `.tamper.bak` 残留。

## 5. 语义等价与边界说明

- **输出/行列顺序**：flush 改为后台后，单次 flush 的批次边界可能因线程调度包含边界后少量新入队行（JS 同样 fire-and-forget 且 flush 期间主循环继续），最终 DB 行内容/键序/计数不变；对拍以最终行集（忽略 volatile id/时间）为准。
- **flap fit 数值**：预计算调用同一 `fit_flap_p0_pure` 与同一 `FlapFitTick::from_js_values`；fingerprint 覆盖所有拟合输入（trade_type/bnb/token/price）与顺序；任何预测偏差自动回退内联，不产生近似值。
- **性能测量**：R4PROF 插桩仅用于定位（build prof4 有 79.904s 级额外开销/计时），最终数字取无插桩 build9 clean；LTO 与代码清理后的最终二进制 `richer-cli` 仅对应本轮分支源码。
- **未做/风险高收益小留档**：持久连接 HTTP 传输（自实现 TLS/keep-alive，复杂度高且可能带来协议细节风险，未做）；把 write_buffer 序列化/JSON 转换完全移到后台（需确保最终 DB 顺序与错误传播，留待后续）；FA 全量 `serde_json::Value` 环改 typed struct（改动面大）；gate snapshot 内部算法重写（本轮仅去重复拷贝/跳过已排序）。

## 6. 182 真实窗口基准（2026-12-25 UTC）

- 窗口：`2026-12-23T00:00:00Z ~ 2026-12-24T04:40:00Z`（28.67h；330,590 ticks / 17,298 tokens / 51 strategies；`backtest.signalGateReal=true`；点位类型激活 11 个；策略包 `trading-standard-v1 v185`）。
- 182 隔离 worktree（基础 `3edb9f6e3` + 本轮补丁；frozen 缓存 43MB 复用）；运行前后 DB backtest running/initializing 均 `[]`；未跑 live；未改 182 主树（清理后 HEAD 仍 `3edb9f6e3`）；所有新建实验行 completed 留行；基准运行前确认另一任务 canary 已结束，无 CPU 争用（除本运行自身后台 flush 线程）。
- 命令：`env TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1 /home/ubuntu/richer-js-m2perf4-target/release/richer-cli backtest -e 63bdb806-fe55-45d4-86ff-cc16d2c2f937 --force`（新克隆行，源 `e4b81b8c-aab0-49eb-9e9f-ddcac101e019`）。
- 版本横幅：`PT333 / CF1 / FP183 / AF3 / BPF3 / SPT8 / 包 v185`。

| 指标 | 数值 |
|---|---|
| 实验行 | `63bdb806-fe55-45d4-86ff-cc16d2c2f937`（completed 留行） |
| 启动 → `回放数据就绪` | 14.769s（首日志 07:09:26.795 → `回放数据就绪` 07:09:41.564） |
| `回放就绪` → `开始回放`（预计算+配置） | 4.773s（含约 3.1s flap 预计算；clean3 同段 1.634s） |
| `开始回放` → `回放完成` | **63.737s** |
| 周期 flush（后台） | **41 次 / 55.636s（后台，含争用等待）** |
| 完整性三条 | `[ERROR]=0 / 落库失败=0 / 因子门异常=0` |
| 事件循环让出 | 5718 次（最长占用 434ms） |
| 进程 CPU/墙钟（`/usr/bin/time -v`） | elapsed **85.45s**（1:25.45）；User 143.73s / Sys 9.88s；CPU 179%；RSS 1,851,528 KB |

### 6.1 JS ↔ Rust 对拍（`scripts/rust-parity/compare.cjs --module backtest`）

- 诊断模式（`--ignore-volatile` + `$.snapshots[*].created_at` + `$.tokenRows[*].id/created_at/updated_at`）：**equal=true, diffCount=0**；全部行 matched（experimentsWrites 1/1、perToken 52/52、signals 832/832、snapshots 3364/3364、tokenRows 15079/15079、tokenStatuses 15079/15079、trades 108/108；missing=0 extra=0）
- exact 模式（无 ignore）：**equal=false, diffCount=53235（与 round3 同 volatile 集合：id/created_at/updated_at/executed_at/stats.calculatedAt/observation 等；全部行 matched missing=0 extra=0）**
- `tradeSignalRef`：**checked=216, diffs=0**
- stats / metrics：**`experimentStats` 8 键（除墙钟 `calculatedAt`）与 `metrics` 15 键逐位相同：winRate 63.46153846153846、bnbChange 2.5705427366223876、profitCount 33、lossCount 18、tokenCount 52、totalReturn 24.716757082907584、signalCount 692、signalExecuted 108、tradesTotal/Success 108/108、debounceFired=229267、preFilterSkipped=23581、faPruned=16185**
- 行覆盖：**全部行 matched missing=0 extra=0；tradeSignalRef 216/0；`observation`（durationMs/yields/maxYieldMs）为运行期非确定性观测，差异属预期**

### 6.2 与 perf3 / JS 对比

- JS `23460660` 66.432s；perf3 `2baaee5c` 126.884s（1.91×）；本轮 **63.737s**（相对 JS **0.96×（Rust 快 4.1%）**，相对 perf3 **1.99× 加速（−49.8%）**）。
- 同机同代码族 A/B（阶段记录）：build4 clean `1f830179` 82.004s（async flush + TokenMetaMap/剪枝/部分转换 + 异步 flap 池未解决等待）；prof4 `1c415dca` 79.904s；本轮 final（去 prof、预计算、LTO 等）**63.737s**。装载阶段新增预计算工作量使装载时间上升（14.77s → 19.54s（预计算+配置 1.63→4.77s，含约 3.1s 并行 fit）），但可并行且换得回放主循环不再支付 flap fit；总墙钟（装载+回放）从 perf3 的 137.6s 降至 **83.28s（perf3 137.6s → 1.65×；JS 首日志→回放完成 120.87s → 0.69×）**。

### 6.3 30m 子窗冒烟（`2026-12-23T12:40:00Z ~ 13:10:00Z`；8581 ticks / 582 tokens）

- 实验行 `24426c80-cf35-462c-8d48-839b46596c5c`（completed 留行，克隆源 `e33754d5`；同一 build9/frozen 缓存），`TZ=UTC BACKTEST_TICK_CACHE_FROZEN=1`：
  - 首日志 07:09:13.457 → `回放数据就绪` 07:09:16.655（装载 3.198s）→ `开始回放` 07:09:16.969（预计算段 0.314s）→ `回放完成` 07:09:21.228：**回放 4259ms**（日志 `4259ms`），墙钟总耗时 7.771s；`/usr/bin/time -v` elapsed 8.45s（User 7.99s/Sys 0.89s，RSS 146,560 KB）；flush 2 次 / 3198ms；完整性三条 0/0/0；信号 67/2、交易 2（成功 2）、收益 +0.0844 BNB、统计 1 票/100%/+0.0868/+43.40%。
  - JS 30m 参考（`3a151ab6-5a63-4902-a8df-fe97ff93df8f`，同窗）：回放 4716ms，总 8.383s（装载 3.624s+配置 0.043s），信号/交易/统计同值；本轮 Rust 回放 **0.90× JS（快 9.7%）**。诚实边界：30m 仅日志/统计口径比对，未导出 30m 行级 JSON 对拍；行级诊断对拍以全窗 §6.1 为准。

## 7. 残余瓶颈与下一轮路线（硬数据）

> 基于 prof4（未含本轮最后几项优化时）与最终结果，残余排序：

1. **后台 flush 的 CPU 争用 + curl 无 keep-alive**：最终实测后台 flush 41 次 / 55.636s（per-thread `用时` 含 gate 等待/争用，非主循环阻塞；User 143.73s 中 curl/TLS 占大头），与主循环争用 CPU；下一步方向：① 单进程复用 HTTP 连接（不新增 crate 时需自实现或引入 TLS 依赖，风险需评估）② 减少 flush 次数/增大批（当前每 5000 tick ~1.3s 一次，JS 同频；可研究批量合并）③ 用 Rust 原生 async/HTTP 或本地 proxy 复用（需新 crate/部署约束，未做）。
2. **gate 链路（prof4 约 9.1s/636 次）**：`prepare_snapshot 6.6s`（cheat derived 2.3 + bp derived 3.1 + famous 1.1）+ `pull 0.84s` 仍是最重单点；可做 snapshot 内部热点（BP famous/s327 等）的按需计算/缓存及 ticks 预索引复用，但需严格 as-of/语义测试。
3. **因子子集/全量构建（prof4 subset 10.8s + full 10.6s）**：`build_factor_map` 仍大量构造 `serde_json::Value` 与字符串 key；下一轮可考虑 typed ring/键复用/只处理 needed_keys 的子阶段；本轮已做 key Cow 与 prop 快路径。
4. **FA process_tick 纯计算（prof4 16.1s；wallet agg 8.5s）**：wallet 聚合虽减分配但仍占主要；要再降需 typed 状态表/批量 wallet 索引，动作大、需逐个因子对拍。
5. **held / sell path（prof4 held branch 3.1s + build_factor_main 9.2s）**：`factors_js` 复用与 `pre_token` 已削一部分；剩余为 sell legs evaluate/门层与每 held tick 全量因子构建。
6. **prune/register/ensure_pull_index**：本轮 O(n) prune、TokenMetaMap、pull 直转、TPA inactive skip 后预计从 prof4 的 ~5.2s 降到 ~2–3s；进一步可考虑按需 pull index 与 token meta 懒加载。
7. **LTO 已启用**（thin + codegen-units=1）；继续 PGO/更激进 LTO 收益与编译时间需权衡，未测。

## 8. 182 清理与实验行

- 实验行（全部 completed **留行，未删**）：本轮新增 `63bdb806-fe55-45d4-86ff-cc16d2c2f937`（final full clean build9）、`24426c80-cf35-462c-8d48-839b46596c5c`（final 30m clean build9）；此前轮次留行 `79546fa0`, `e6bd7049`, `6293d091`, `1048255c`, `3d5ef61d`, `1f830179`, `1c415dca`, `a1dc094c` 等。
- 已清理：182 隔离 worktree `/home/ubuntu/richer-js-m2perf4`、target `/home/ubuntu/richer-js-m2perf4-target`、临时 tar/patch、两份 36MB 导出 JSON；保留 DB 实验行与小型摘要 `/home/ubuntu/m2perf4-out/{evidence,diag,exact}.json`（52KB）；182 主树 HEAD 仍 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`，未动 live 进程，清理后复查 DB 无 running/initializing backtest。
- 本地：清理临时 target / 临时文件 / untracked 测试副本；分支 `feat/m2-perf-round4`，未 push。
