# M2 production BacktestEngine/CLI 装配独立 QA 验证报告

- 验证对象：main `92cfb1422`（`feat(rust-cli,rust-backtest): M2 production BacktestEngine/CLI assembly ...`，merge 父提交之一；被测特性提交 `1c86c8288`，branch `feat/m2-cli-prod`）。
- 隔离工作树：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-cli-prod 92cfb1422`（HEAD `92cfb14222c3b05579d66c3a83ca590de774f6fa`）；未改 main、未 push、未触碰 `/Users/nobody1/Desktop/Codes/richer-js`。
- 环境：macOS Darwin 24.1.0，Rust 工具链来自 `$HOME/.cargo/env`，全部 cargo 命令带 `--offline`。零真实网络/DB：仅 in-process fake transport 与 `127.0.0.1` loopback fake PostgREST。
- 工作树缺 untracked `config/strategy-packs/trading-standard-v1.json`（main 仓库同路径为 untracked），按约定从主仓临时复制后运行全量测试（`tools_cli7.rs::strategy_cli_js_oracle_parity` 需要），测试后删除；未提交任何被测代码改动（tamper/probe 临时改动均已还原，见 §5）。
- 方法：读 JS oracle 源码（`BacktestEngine.js` / `AbstractTradingEngine.js` / `main.js` / `ExperimentFactory.js` / `ExperimentDataService.js` / `ExperimentStatsService.js` / `BacktestWriteBuffer.js` / `tpa-gate.js` / `fresh-wallet-profiles.js` / `experiment-instance-lock.js`）对照 Rust 实现；跑全量与回归测试；6 项源码篡改反证 + 5 项独立 probe（含临时测试后还原）。

## 1. 结论

**本次 M2 production BacktestEngine/CLI 装配独立 QA：FAIL。**

阻断项/合同偏差：
- **B1（阻断）**：生产 `ProdBacktestEngine::initialize` 未加载任何 FA 名单（JS 的 9 个文件 roster + `freshWalletHoldPct` 画像集，JS 还含 smartBot/sniper DB 名单）——`RichFa::from_backtest` 用 `SharedFaState::default()`（全部 None/空），生产路径从未调用 `richer-fa` 已实现的 roster loader / `set_fresh_wallet_profiles`。主包（`config/strategy-packs/trading-standard-v1.json`）买/卖条件与卖出门层实际引用 `famousBuySharePct/famousHoldSharePct/famousLifetimeBuyN/smartLifetimeBuyN/recentFamousSellBnb/famousLifetimeBuyBnb/holdersExSybil` 及 `famous_hold/smart_hold/machine_hold` 门，真实回测的因子/门结果将与 JS 系统性偏离。独立 probe 证实：生产 E2E 零 `gmgn_wallet_profiles` 查询；famous 名单钱包买入且买腿条件 `famousHoldSharePct > 0` 时零信号零成交（JS 该因子=100 会触发）。
- **B2（阻断合同偏差）**：`config.strategyResolved` best-effort 写回 payload 缺 `updated_at`（且缺 JS `ExperimentFactory.updateConfig` 的 `exists()` 前置查询与 `实验不存在` 分支）；`ExperimentRepo::update_config` 仅 PATCH `{"config":...}`。JS payload 为 `{config, updated_at: new Date().toISOString()}`，spec §7.2/§7.3 也把 `updated_at` 列为必须读注入 Clock 的落库时间字段；Rust 未消耗对应时钟点，写回后 `experiments.updated_at` 不更新，确定性对拍 payload 不一致。独立 probe 实测 PATCH body 只有 `{"config":...}`。

核心装配面（CLI 参数/退出码/状态机、PostgREST tick/元数据/graduation 查询红线、三通道、TickCache frozen、WriteBuffer/stats 9 键、RuntimeInit 重建修复、Gate0 分阶段顺序）经测试与独立 probe/tamper 验证通过；测试全绿（832 passed / 0 failed / 2 ignored），未发现用 SkeletonEngine 冒充生产或虚假宣称已完成 182 大窗/真实集成。

**范围限定**：本 PASS/FAIL 仅覆盖本提交的 M2 production 装配与上述本地零 DB/网络测试；真实 182 大窗 warm/frozen 对拍、真实外部集成、TPA `tpaCheck=active` E2E、`--force` 重跑 23505 专项 E2E、replay-failed 真故障注入 E2E 均未完成（见 §6）。

## 2. 测试执行与计数

全量命令（退出码 0）：

```bash
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-m2-cli-prod/rust/Cargo.toml \
  -p richer-backtest -p richer-engine -p richer-cli --offline
```

- 结果：**89 个测试二进制，832 passed，0 failed，2 ignored**（ignored 为 `m2_perf` 压测 bench）。首次运行 `tools_cli7` 因缺 untracked `config/strategy-packs/trading-standard-v1.json` 失败；从主仓临时复制后全量通过，非代码缺陷。
- 关键回归（全部通过）：
  - `richer-cli/tests/m2_cli_prod.rs`：**14 passed / 0 failed**（`prod_tick_query_client_shapes_source_and_case`、`prod_metadata_window_graduation_tpa_adapters_shapes`、`prod_write_sink_and_replay_sink_smoke`、`prod_replay_sink_direct_paths_when_buffer_off`、`prod_engine_source_experiment_end_to_end`、`prod_engine_window_channel_end_to_end`、`prod_engine_case_collection_end_to_end`、`prod_engine_frozen_tick_cache_read_only`、`prod_engine_dry_run_no_writes_and_failures`、`prod_engine_lock_conflict_missing_exp_and_invalid_pack_exit_codes`、`prod_engine_point_type_anchor_logged`、`prod_engine_replay_failed_terminal_handled_exit0`、`cli_binary_loopback_postgrest_end_to_end`、`cli_binary_dry_run_no_writes_loopback`）。
  - `m2_t8_cli.rs` 16/16、`m2_t8_runner.rs` 17/17、`m2_t9_fixtures.rs` 16/16、`m2_t4_replay.rs` 13/13、`m2_t3_pipeline.rs` 5/5、`m2_write_buffer.rs` 11/11、`m2_stats.rs` 9/9、`m2_t1_config_gate0.rs` 21/21、`m2_t2_data_sources.rs` 7/7、`m2_tick_cache.rs` 13/13、`m2_fixtures_parity.rs` 14/14、`m2_qa_probes.rs` 44/44、`m2_qa_b1_b5.rs` 10/10、`m2_qa_fixes.rs` 11/11。
  - `richer-engine` 各 `m5_*`/`fixture_runner` 全通过。

## 3. 独立语义对照（JS oracle）

### 3.1 CLI 行为与状态机

- 参数解析：`-e/--experiment-id`（空格与 `=` 两形）、`--force`、`--dry-run`、help；`--experiment` 显式拒；未知参数/缺 id exit 1。JS runner 契约要求 `backtest -e <id> --force`，Rust 满足；JS 短参 `-f` 未支持（runner 不使用，仅记录）。
- 锁：先 `acquire_experiment_lock` 再读实验；`Denied` 不写任何状态直接 exit 1、保留锁文件（与 JS `EXPERIMENT_LOCK_HELD` 路径一致）；锁/I/O 其它错误走 `startup_fail_mode` 释放锁 + `updateStatus('failed')`（与 JS catch 路径一致）。tamper 5 证实测试能抓住锁拒启误写状态。
- 状态 payload 与 JS 逐字对照（`BacktestApp`/`StatusUpdate`/`ReplayEngine::build_status_payload`）：
  - `--force` 非 initializing → `{status:'initializing'}` 仅此键、不耗 Clock；失败容忍。
  - 启动失败 → `{status:'failed', stopped_at}`，`ExperimentStatusStoppedAt` 取两次后者；无 `updated_at`。
  - running 由 `BacktestApp` 在 `initialize` 成功后写一次 `{status, updated_at, started_at, stopped_at:null}`；引擎 sink 不写 running；E2E 断言 `running_n=1`、`completed_n=1`、stats PATCH 独立，无双写。
  - 回放内部失败 → `{status:'failed', updated_at}` 无 `stopped_at`（Q-STATUS-FAILED）；引擎 sink 写终态，`BacktestApp` 在 `terminal_status_handled_by_engine()=true` 时直接 exit 0（JS parity）。
  - 完成 → `{status:'completed', updated_at, stopped_at}`；状态写失败仅 ERROR 日志且不写 stats，与 JS `_finalStatusSet` 语义一致（注意 JS `_updateExperimentStatus` 自身吞错、`_finalStatusSet` 仍置 true，Rust 同构：`update_experiment_status` 内部吞错后仍置 `final_status_set=true` 并算 stats）。
- `--dry-run`：只做 config Gate0 + 策略包解析/标准校验 + config 解析；不写状态、不写 `strategyResolved`、不读 ticks/元数据/统计、不启动回放、不耗 `StrategyResolvedAt`；成功 stdout JSON `dryRun:true`、释放锁、exit 0；非法配置 exit 1 不写状态。独立 probe 严格断言请求集仅 `GET /experiments?` 与 `GET /strategy_library?`，且 `--force + --dry-run` 不改写非 initializing 状态（通过）。
- logger：`FileLogger::new_owned`（Arc owned clock/output）与 `FileLogger::new` 语义一致（空 expId→`main`、ensure_dir 失败返回 Err、echo cache）；生产 CLI 在 `./logs` 创建并写 `experiment-<id>-<UTC date>.log`；loopback 二进制测试验证日志锚点与 `[ERROR]`=0。
- 非 backtest 模式 exit 1；缺实验 exit 1（不创建行）；非法 pack exit 1 且写启动失败 payload、释放锁。均经测试覆盖。

### 3.2 DB 查询形状（红线逐项）

- ticks（`PostgrestClient` + `tick_source`）：
  - `head_id`：`select id [collection_id=eq] order id.desc limit 1`，匹配 JS `_fetchHeadTickId`。
  - 探针 `probe_chunk`：`select id`（无 ORDER BY）、50 地址/批 `.in(token_address,...)`、`platform=eq.<单值>`、锚定 `id=gt.<after>`、`limit=1`（JS 未锚定也 `limit(1)`）；表源 `case_ticks` + `collection_id=eq`；`anchor_exists` `id=eq.<id> limit 1` + scope。匹配。
  - count/rows 合一 `count_fetch_chunk`：`select TICK_SELECT_COLUMNS`、无 ORDER BY、`token_address=in(...)`（调用方已按 50 切块）、`platform=eq`、`id=gt.after&id=lte.head`（闭区间）、`limit=1000`、`Prefer: count=exact` 且从 `Content-Range` 解析 count。匹配 JS 与红线 11。
  - 单 token keyset：`eq token_address + eq platform + gt/lte + order id.asc + limit 500`；唯一允许 ORDER BY 的形状；匹配。
  - `case_ticks` 表源与 `collection_id` 过滤覆盖所有读数；E2E 断言 `wss_price_ticks` 零请求且 `case_ticks` 请求全带 `collection_id=eq.case-1`。
- 三通道元数据：
  - 源实验：`experiment_tokens select(...) eq experiment_id order created_at asc offset/limit 500`，分页保护 2000 页，九键映射（symbol/name/platform/createdAtSec/totalSupply/creator/graduationThresholdBnb/createTxHash/launchPriceBnb）与 JS 逐键对照一致；源实验存在性先 `load_experiment` 检查。
  - 时间窗：`wss_events kind=eq.token_create platform=eq.<单值> block_time=gte/lte ... limit=1000` + `Prefer: count=exact` + 无 ORDER BY（二分逻辑在 `sidecar`，m2_t2/t3 覆盖）；sidecar/frozen 分支与 `cacheEnabled && scopeKey` 条件同 JS。
  - Case 集合：`case_collections id/name limit1`、`case_collection_tokens precheck select(token_address,platform,sync_state) limit 1000 无 order`、计数 `HEAD count=exact`、分页 `select(token_address,platform,token_meta) order id.asc offset/limit 500`，上限 5000、未 synced 拒启/豁免、空集拒启、token_meta 正式形状防线、对账；E1 gang 复检含 Case 平台并集与已载 token 元数据。
  - `tokenAddresses` 在装载后统一裁剪并 warn；`tokenAddresses` 空数组 config 阶段 fail-fast。
- graduation：`wss_events`/`case_events` `select(token_address,payload,block_time) eq kind=graduation in(token_address, batch≤50) [collection_id=eq]`，无 ORDER BY；失败重试 3 次、`map_pool` 并发 5、blockTimeMs 优先、稳定 ts 排序、sidecar/frozen 同 JS。
- 排序/终态统计：`trades select * eq experiment_id order created_at.asc, id.asc offset/limit 1000`（spec §4.0 #4 的确定性加强；JS 现行只按 created_at，为已登记 divergence）；内存 FIFO 按 `created_at||executed_at → executed_at||0 → String(id)` 三级排序。42P01/PGRST116 映射空 trades、其它错误 `查询交易数据失败: ...`。
- 次要形状差异（N8）：Case 计数 HEAD 用 `select=*`（JS `select=id`）；`case_collections` 用 `limit=1` 而非 `maybeSingle`；TPA `token_profiles` 查询选全列+`limit 1000`（JS 选 5 列无 limit）；TPA 预载串行（JS 8 worker）。结果等价。

### 3.3 写库与统计

- `BacktestWriteBuffer` 复用权威实现：strategies signals 批 100、其余 500；瞬断退避重试（成功只 WARN、耗尽 ERROR 不降级）、确定性错误批量 ERROR + 逐条降级定位（含 >50 字符列诊断）、信号 UPDATE 并发池 8 且等 INSERT 完成、token status 串行入队序、错序/跨批 metadata 累积合并、`stats.errors` 恒空（与 JS `_doFlush` 一致，WB-OQ-1）。`ProdReplaySink` 只负责 buffer 与直写路由/状态/stats。
- `ProdReplaySink`：
  - buffer 开启：信号 insert/update/trade/snapshot/token insert/token status 全部入 buffer；flush 走 buffer；5000 tick 段边界调用 `periodic_flush`（Rust 同步写 vs JS fire-and-forget，语义等价、性能差异）。
  - buffer 关闭（B6 Q-WB-OFF）：`add_signal_update` 静默丢弃（无直写，tamper 4 证实测试会抓住）；信号 insert、trade insert、snapshot、token insert 直写；token status 指 UPDATE；23505 token insert 吞掉返回成功（与 `ExperimentDataService.saveToken` 一致）。tamper 4 使信号 update 直写后测试失败，证明 Q-WB-OFF 断言非空跑。
  - 行形状：`experiment_tokens`（experiment_id/token_address/token_symbol/blockchain/platform/data_source/discovered_at/status/raw_api_data/creator_address 可选）与 JS `_registerToken` 对照一致；`strategy_signals`/`trades`/`portfolio_snapshots` 行由既有 T5/T7 引擎构造，缓冲/直写经 `insert_rows`/`update_rows` 原样落库。
  - 状态/统计：终态 status 与 stats 仅由引擎 sink 写（`BacktestApp` 只写 running，不双写）；stats 从 DB `trades` 读全后按 JS 同公式（FIFO dust<=1e-8、`totalReceived=Σ(realized+remainingCost)` quirk、totalCost=spent||1、profit/loss/winRate、totalReturn、bnbChange、totalSpent、totalReceived）算 9 键 + `calculatedAt`（读注入 Clock `StatsCalculatedAt`）；空 trades 返回 9 键全 0 + calculatedAt（独立 probe 验证精确 ISO）；只 completed 才计算写入；计算/写入失败 ERROR `回测结束 stats 计算失败（终态不受影响）: ...` 且不回滚终态。
- 独立 probe `qa_probe_empty_stats_nine_keys_and_clock`：空 trades stats 9 键、零值、`calculatedAt=2023-11-14T22:13:20.000Z`（固定时钟）通过。
- 统计 payload 9 键测试经 tamper 3（删 `calculatedAt`）反证：测试失败。

### 3.4 RuntimeInit 修复、Gate0 顺序、配置注入

- RuntimeInit 修复真实有效：旧实现 `clone_strategy_engine` 用 `Strategy::to_fixture_json()` 重建，其中 `condition` 被序列化为 AST 对象而非字符串，`StrategyEngine::load_strategies` 经 `parse_condition_js` 只接受非空字符串 → `条件表达式必须是字符串`。tamper 6 恢复旧实现后 E2E 立即失败（`回测运行时构造失败: 条件表达式必须是字符串`）；新实现 `build_engine_from_bundle` 直接用 `bundle.strategy_config`（与 bundle 初始装载相同的 `assemble_backtest_strategy_array` 产物）重建，保留 condition 字符串、`conditionText`、signalGate/sellDebounce/byType/sellKind/passGate/buyPhase/cards 等全部字段，无归一化字段丢失。轻微差异：重建时 `available_factor_ids/preBuy/gmgn` 传 None（不做二次因子校验，bundle 已用 FA 键集 + 空 legacy 键集校验过）。
- Gate0 顺序：`validate_and_resolve` 先 `check_gate0_config`（E1/E5/E6/E7/E8，config-only 无 DB 读）→ 读策略包 → `build_backtest_strategy_bundle` 内 `resolve_strategy_pack_with_gate0`（config gate → read pack → E2/E2b modules → 标准 resolveModules/pointType/sellDebounce/sellKind → E3/E4 legs）→ 真实 `PackRow`（id/name/version/definition）与真实 `experiment_id` 传入 `resolve_strategy_pack_strict`，错误文案带真实包名/版本/实验 id；策略包缺失错误 `[T202] 策略包解析失败（strategyId=...）: 未找到` 与 JS 一致。metadata 加载后再做一次含 Case 平台并集/token 元数据平台的 E1 gang recheck（见 N9 顺序小注）。
- `resolvedAt`：仅在校验全部成功后调用一次 `ClockSite::StrategyResolvedAt`，随后用 `set_resolved_at` 替换 `strategyResolved.resolvedAt`（`--dry-run` 不消耗）；与 JS `_resolveStrategyPack` 末尾 `new Date()` 时机一致，测试固定时钟得到预期 ISO。
- `experiment_id`/`Config` 注入：`cfg.experiment_id=Some(record.id)` 写入 engine 配置；`base_config` 从 `config/default.json` 加载（缺失为 None、损坏报错）；`env_frozen` 读 `BACKTEST_TICK_CACHE_FROZEN=1`；`ExperimentRepository::load_experiment` 经 service-key `PostgrestStore` 读 `experiments`（`limit 1` 替代 single，缺失映射 None → `实验不存在: id`）；`load_strategy_pack` 读 `strategy_library by id`。
- 生产路径确认不使用 `SkeletonEngine`：`run_backtest_cli` 构造 `ProdBacktestEngine` + `PostgrestExperimentRepository`；`SkeletonEngine`/`BACKTEST_UNIMPLEMENTED` 仅保留在类型定义与 m2_t8_cli 历史 seam 测试中。

### 3.5 静态扫描

- 仅扫本提交新增行（`git diff 0c2839db1 92cfb1422` 新增行）：无 `.unwrap()`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round()`/`unreachable!`/`todo!`/`unimplemented!`。既有 `backtest_runtime.rs:3161` 的 `.round()` 不在本提交改动中。
- 无 Cargo.toml 变更、无新增外部 crate；新生产文件无硬编码 URL / key / 外部服务地址（测试 fake URL 仅 `*.test` 与 loopback）。
- `prod.rs`/`backtest_prod.rs` 使用注入 `Clock`/`IdGenerator`/`Sleeper`；`SystemTime` 仅测试 helper 用于临时目录名。

## 4. 发现清单

### B 级（阻断）

- **B1（阻断）生产装配漏加载 FA 名单与 fresh wallet 画像集**：`ProdBacktestEngine::initialize` / `RichFa::from_backtest` 只构造 FA，未调用 `richer-fa` 的 9 个文件 roster loader（copy/famous/famousBehavior/notorious/smartMoney/machine/gmgnProfiled/sybil/cheatCrew）、未调用 `load_fresh_wallet_winrates`/`set_fresh_wallet_profiles`，也未接 smartBot/sniper DB 名单；`SharedFaState::default()` 全空。JS `BacktestEngine._initializeDataSources` 无条件加载 11 名单（warn fail-open）+ fresh wallet 画像（失败 throw 拒启）。probe 证据：生产 E2E 请求列表 0 次 `gmgn_wallet_profiles`；使用 `config/rosters/famous-copy-wallets.json` 首家钱包的买入 tick + 买腿 `famousHoldSharePct > 0` 时，Rust 生产 0 信号 0 成交（日志正常完成），而 JS 加载名单后该因子=100 会触发买。主包及策略库多腿/卖出门层依赖这些名单因子，真实回测将与 JS 系统性不一致；且 fresh wallet 加载失败的启动 fail-fast 语义完全缺失。spec 依据 §2.2 步骤 4、§2.6、§7.1 #12、§7.3 `rosters` fixture。**需修复后再进生产/Gate。**
- **B2（阻断合同偏差）`config.strategyResolved` 写回缺 `updated_at`（及 exists 预检/`实验不存在` 分支）**：`PostgrestExperimentRepository::update_config` → `ExperimentRepo::update_config` 仅 PATCH `{"config": ...}`；JS `ExperimentFactory.updateConfig` 先 `exists()`（GET `experiments select id single`），不存在返回 `{success:false,error:'实验不存在'}`，存在则 PATCH `{config, updated_at: new Date().toISOString()}`；spec §7.2/§7.3 明确 `updated_at` 须来自注入 Clock。probe 证实 PATCH body 无 `updated_at`、请求序列无 exists GET、无对应 ClockSite 消耗。影响：审计时间戳不更新、与 JS/确定性 fixture payload 不一致。**需修复（补 updated_at + Clock 注入 + exists 行为，或登记 divergence 并获 Lead 裁定）。**

### N 级（非阻断/低风险，但需记录）

- **N1 TPA `token_profiles` 预载错误语义偏离 JS**：`TpaProfileSource::load_token_profiles` 首次查询失败即返回 Err，`run_load_pipeline` 将其作为装载失败（exit 1 启动失败）；JS `TpaGateService.preloadTokenProfiles` 每 chunk 失败只 warn、不写 cache、继续（fail-open），运行期可补查。另 Rust 串行 chunk、选全列+limit 1000，JS 8 worker、选 5 列无 limit。当前注册表无 `tpaCheck=active` 类型，暂不可达，但激活 TPA 后会改变启动失败面。
- **N2 `writeBufferEnabled=false` 直写错误路径未复用 `write_disabled.rs` 语义**：`ProdReplaySink` 自行实现直写，非 23505 的 token INSERT 失败返回 Err → 引擎打 `回放代币落库失败 ...`（含 `[ERROR]` 且含完整性关键词 `落库失败`），JS `ExperimentDataService.saveToken` 吞错只写 data-service logger（实验日志无 ERROR、返回 false 调用方不检查）；token 状态 UPDATE 失败 Rust 写实验日志 ERROR，JS 仅 data-service logger；snapshot 失败文案 Rust `快照保存失败` vs JS `创建投资组合快照失败`；关闭缓冲时买/卖/强平信号 直写失败统一 `强平信号保存失败`（JS 买/卖为 `信号保存失败 | <symbol> <msg>`）。仅调试模式 + 写失败时发生，影响完整性三条计数与日志文案。
- **N3 TPA 钱包索引日志 `补 block_time` 计数偏差**：`RuntimeTpaPort::set_wallet_ticks_index` 以 `ticks.iter().filter(block_time.is_some()).count()` 作为 annotated；但 pipeline 已先 `ensure_ticks_block_time(&mut ticks)` 就地补齐，结果等于总 tick 数。JS 用 `ensureTicksBlockTime` 返回的**修补数` n`**。仅 TPA active 时出现，属日志/锚点偏差。
- **N4 策略包解析日志简化**：`log_pack_anchors` 的 `买{buy_n}/{sell_n} 腿` 用 `def.buyLegs.len()`（未扣除停用专属腿）且无 JS 的 `（包 X 买腿，专属腿停用 P…）` 与 `卖出点位类型 …` 段；不影响行为，可能影响依赖日志文案的核对。
- **N5 既有 dry-run 测试断言优先级 bug**：`m2_cli_prod.rs:1378` `r.method == "GET" && r.url.contains("strategy_library") || r.url.contains("/experiments?")` 因 `&&` 优先于 `||`，理论上允许 `POST /experiments?`；`cli_binary_dry_run_no_writes_loopback` 只断言 method==GET 未断言不读 ticks/元数据。本次独立 probe 已严格覆盖并通过，建议修断言加固。
- **N6 测试/诚实缺口**：`prod_engine_replay_failed_terminal_handled_exit0` 使用 `FailEngine` seam（terminal_handled=true），未覆盖真实 `ProdReplaySink` 回放失败写 `{status:'failed', updated_at}` + ERROR + 无 stats 的端到端故障注入（ReplayEngine 失败路径另有 m2_t4_replay scripted sink 覆盖）；`--force` 重跑同实验的 23505 experiment_tokens 批量降级日志无 E2E（仅直写/单测级 23505 smoke）；TPA `tpaCheck=active` E2E 缺失；frozen 仅源实验通道 E2E（时间窗 token-meta/graduation frozen sidecar 仅单测）；真实 182 大窗 warm/frozen 对拍未做。spec 已如实声明其中大部分；未发现「假完成」或生产使用 SkeletonEngine。
- **N7 `ProdReplaySink::flush` 的 `stats.errors` 检查是死代码**：`BacktestWriteBuffer` 从不填充 `errors`（恒空，与 JS `stats.errors` 恒 `[]` 一致），所以实际行为与 JS WB-OQ-1 一致（失败靠日志 ERROR 不靠 Err），但该检查易误导后续维护；建议注释/清理或按 spec 设计结构化返回。
- **N8 查询形状次要差异**：Case 计数 HEAD `select=*`（JS `select=id`）；`case_collections` `limit=1`（JS `maybeSingle`）；TPA profiles 全列+limit（见 N1）。不影响结果契约。
- **N9 Gate0 E1 复检晚于 config 写回**：`initialize` 先 `validate_and_resolve`（含 `writeback_config` PATCH `experiments.config`），再加载 token 元数据并做 E1 gang 复检；若 Case/元数据含 gang 平台，复检会启动失败，但 `strategyResolved` 已写入。注释写“before any ... DB write”与事实不符；Gate0 层本身无交易数据写入，仅审计配置被先改。
- **N10 冗余死调用**：`run_backtest_cli` `let _ = resolve_richer_bin(None);` 结果未使用，无副作用（删留均可）。

## 5. 独立 probe / tamper 反证（全部零真实 DB/网络）

临时探针追加到 `m2_cli_prod.rs` 运行后已用原文件覆盖还原；tamper 每次 `git checkout -- <file>` 还原，最终 `git status` 仅剩临时复制的 untracked `config/strategy-packs/`（已删除）。

| # | 类型 | 改动/断言 | 运行测试 | 结果 |
|---|---|---|---|---|
| 1 | tamper | `prod.rs` count_fetch `lte(id, head)` → `lt(id, head)` | `prod_tick_query_client_shapes_source_and_case` | 测试失败（`count` 1.0 ≠ 2.0），闭区间 head anchor 测试非空跑 |
| 2 | tamper | `backtest.rs` dry-run 分支改调 `engine.initialize(&ctx)` | `prod_engine_dry_run_no_writes_and_failures` | 测试失败（出现 PATCH strategyResolved、experiment_tokens/ticks 读） |
| 3 | tamper | `pnl_fifo.rs` `ExperimentStats::to_json` 删 `calculatedAt` | `prod_write_sink_and_replay_sink_smoke` | 测试失败（`calculatedAt` 缺失）；9 键断言有效 |
| 4 | tamper | `prod.rs` `add_signal_update` 缓冲关闭时改直写 PATCH | `prod_replay_sink_direct_paths_when_buffer_off` | 测试失败（信号行出现 `executed=true`），Q-WB-OFF quirk 断言非空跑 |
| 5 | tamper | `backtest.rs` 锁 Denied 分支增写 failed 状态 | `prod_engine_lock_conflict_missing_exp_and_invalid_pack_exit_codes` | 测试失败（实验 status 由 initializing 变 failed） |
| 6 | tamper | `backtest_runtime.rs` 恢复旧 `to_fixture_json` 重建 StrategyEngine | `prod_engine_source_experiment_end_to_end` | 测试失败（`回测运行时构造失败: 条件表达式必须是字符串`），证实修复为真实修复且测试锁定 |
| P1 | probe | dry-run 严格请求集：只允许 GET experiments/strategy_library，禁止 ticks/元数据/统计/任何写；`--force + --dry-run` 不写 initializing、不写 strategyResolved | 临时 `qa_probe_dry_run_strict_request_set_and_force_no_write` | **PASS**（补齐既有断言盲区） |
| P2 | probe | 空 `trades` 的 `ProdReplaySink::calculate_stats`：9 键齐全、8 数值键=0、`calculatedAt` 等于固定 Clock ISO | 临时 `qa_probe_empty_stats_nine_keys_and_clock` | **PASS** |
| P3 | probe | 源实验 E2E 应触发 JS 的 `gmgn_wallet_profiles` 加载查询 | 临时 `qa_probe_fresh_wallet_profiles_loaded_on_init` | **FAIL（证实 B1）**：请求列表无任何 `gmgn_wallet_profiles` |
| P4 | probe | famous 钱包买入 + 买腿 `famousHoldSharePct > 0` 应触发买信号（需 roster 加载） | 临时 `qa_probe_famous_roster_loaded_for_factors` | **FAIL（证实 B1）**：0 信号 0 成交，日志 `信号 0/0` |
| P5 | probe | `strategyResolved` PATCH body 应含 JS 同形 `updated_at` | 临时 `qa_probe_config_writeback_updated_at_and_exists_check` | **FAIL（证实 B2）**：body 仅 `{"config":...}` |

## 6. 诚实缺口核对

- 提交说明/`backtest-engine.md` 交付锚已如实声明未做：真实 182 大窗 warm/frozen smoke、TPA `tpaCheck=active` 基线 E2E、`--force` 重跑同实验 23505 E2E、真实外部集成；`SkeletonEngine` 仅保留历史 seam 测试。核对代码与注释，未发现把 SkeletonEngine 残留用于 production、未发现宣称已完成上述未做项。
- 例外/需补充声明：交付锚声称“exit0/replay-failed”与“dry-run 零写”覆盖较完整，但 replay-failed 测试为 `FailEngine` seam（非真实 `ProdReplaySink` 故障注入）、dry-run 零读断言存在 N5 优先级问题；且交付锚未提及 **B1（FA 名单/fresh wallet 未接线）** 与 **B2（updateConfig payload 缺 updated_at）**，此为本次 QA 发现的真实缺口。

## 7. 结论（范围限定）

- **结论：FAIL**（存在阻断项 B1、B2）。
- 通过面（范围限定为本提交本地零 DB/网络测试 + JS 源码静态语义对照）：全量 832 passed / 0 failed / 2 ignored；`m2_cli_prod.rs` 14/14；6 项 tamper 反证全部被测试拒绝；P1/P2 probe 通过；tick/metadata/graduation 查询红线、三通道、TickCache frozen（源通道）、WriteBuffer/Stats 9 键与空数据/Clock、CLI 参数/退出码/状态机、RuntimeInit 重建修复、Gate0 分阶段顺序在本地测试范围内通过。
- 未通过：生产装配缺失 FA 名单与 fresh wallet 画像加载（B1，真实回测因子/门层行为偏离 JS 且缺启动 fail-fast）；`strategyResolved` 写回缺 `updated_at`/exists 语义（B2，合同/Clock/fixture payload 不符）。
- 修复 B1/B2 并重跑本报告 §2 命令与 §5 probe 后，方可进入真实 182 大窗 warm/frozen 与端到端 Gate。
