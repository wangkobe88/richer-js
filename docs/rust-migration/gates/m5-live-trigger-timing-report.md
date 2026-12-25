# M5 live 触发时序滞后 + FA 名单缺失（B-LIVE-1 / R1）调查与修复报告

- 日期：2026-12-25
- 分支：`fix/m5-live-trigger-timing`（隔离 worktree `/private/tmp/rm-m5-live-lag`；基于 main `f414fd0f0`；本地合并检查对最新 main `5285e9e61` 无冲突；未改 main、未 push、未碰 182 主树/生产 live `a000d92c`/任何实验行）
- 提交：
  - `fee700b96` `fix(richer-collector,richer-engine,richer-cli): live non-blocking RPC + FA rosters parity (B-LIVE-1/R1)`
  - `3b436ffff` `fix(richer-engine): encode market regime snapshot integers as JS JSON numbers`
  - 本报告单独提交 `docs(rust-migration): M5 live trigger timing / R1 report`
- 结论：
  - **B-LIVE-1 主因已定位并修复（稳态对齐）**：Rust live collector 在单线程 pump 内同步阻塞执行多段 RPC（quote 汇率 SWR 刷新 / Refresh 链、FourMeme 发行价反解 quote 拉取、helper `getTokenInfo`、resolver HTTP 回退），BSC 公共 dataseed 单次 `eth_call` 约 285ms，V2 刷新 3–4 次、V3 USDT 中转链 11–18 次，刷新期间 pump 停顿数秒，造成触发评估滞后 1.5–4.7s，窄阈值（如 BrainToken `actTotalBnb 2.12–2.49 vs 2.1`、`blockGapLe1Pct16 81.25 vs 80`）即漏触发。现全部改为后台 RPC 池异步执行 + pump poll 回收，不改变任何策略/阈值/因子语义。
  - **R1（live 不加载 FA 11 个名单）已修复**：live 启动复用回测同一份名单加载器（9 个 `config/rosters/*.json` + DB `wallets` smartBot/sniper），并启用 market feed；影子实验验证全部名单计数与生产 JS live 一致、famous*/smart*/machine*/sybil*/notorious*/gmgn* 因子非零、P27 `high_hold_retail` 恢复触发。
  - **附带修复一个启用 market feed 后暴露的既有缺陷**：`market_regime_snapshots` upsert 会把 `0.0` 序列化成 `0.0` 写入 BIGINT/INTEGER 列，PostgREST 报 `invalid input syntax for type integer: "0.0"`；已按 JS `JSON.stringify(0)→0` 语义编码（整数无小数点、非有限数→null）。
  - **182 虚拟影子（12min，与生产 JS live 同窗）**：Rust 7 条买入信号全部与 JS 同 token/同腿对齐；稳态 4 条延迟 +12/+15/+222/+562ms，因子逐键一致、门拒码一致；`[ERROR]=0`、`落库失败=0`、`因子门异常=0`。**残余**：影子启动后约 2min 预热期内 3 条 P26 相对 JS 同腿晚 2.85–5.35s（帧不同；日志顺序显示发生在 QuoteSet 3.83M 映射流式加载/启动回放完成前，主线程仍有同步 `tm2_token_infos` 等冷启动开销），根因未完全钉死，列为切换后的首要观察项。详见 §5。

## 1. 调查范围与约束

- 182：全程未改主树（验证期 HEAD 恒为 `3edb9f6e3`）；生产 live `a000d92c-a5d9-46f2-96e1-b69de60ad3cc`（`node main.js start-experiment` PID `3741395`）全程存活、未触碰；未发真实单、未删实验行。虚拟影子实验 `32760c4b-c167-42e2-b74d-e96ce9091069`（早停调试）与 `3813b551-cdfd-4bdc-b065-ab61e9282d19`（正式 12min）均保留且 `stopped`。
- 版本：策略包 `trading-standard-v1` v185 / `479f3109-41ac-4424-bb2b-5309c47ee88a`；PT333 / FP183 / CF1 / AF3 / BPF3；与生产 live 相同。
- 182 临时构建目录 `/home/ubuntu/rm-m5-live-lag`、`/home/ubuntu/rm-m5-live-lag-target`、构建日志、`/tmp/rm_m5_compare.*` 已清理；小证据留在 `/home/ubuntu/rm-live-trigger-evidence/`（`rust-m5-timing-dryrun.log`、`rust-m5-timing-shadow2-engine.log`、`rust-m5-timing-shadow2-compare.out`、`rust-m5-timing-shadow-engine.log`）。

## 2. 根因 A：采集/引擎主循环同步阻塞 RPC（B-LIVE-1 滞后主因）

### 2.1 机制
Rust live `richer-cli engine` 的 collector pump 单线程顺序执行 WS 收消息 → 解码 → tick/事件处理 → timers（去抖、quote 刷新、resolver 轮询）→ FA → 买评估调度。生产 `CurlRpc` 是同步 safe-curl，以下 RPC 链原先直接在 pump 内阻塞：
1. **Quote 汇率 SWR 过期刷新**（`ConversionDecision::StaleUseOld` → 原 `start_background_quote_refresh` 实为同步）：每 quote TTL（30s）到期即同步跑一次 `fetch_quote_rate_from_rpc`。V2 池 3–4 次 RPC；非 BNB quote 走 PCS V3 WBNB 或 V3 USDT 中转（quote/USDT ÷ BNB/USD），11–18 次顺序 RPC。
2. **Quote 汇率 `Refresh`**（必须拿到新汇率才放行交易）同样阻塞 pump。
3. **FourMeme 新币发行价反解** `finish_launch_price_bnb`：非 BNB quote 时同步 `fetch_quote_rate_from_rpc`。
4. **helper `getTokenInfo`**（`get_token_quote`）同步 RPC；重试路径还有阻塞 `sleep_ms`。
5. **SenderResolver 回退 `SrProvider` HTTP**（块预取 / 单笔 tx 查询）同步执行（影子 12min 内 `blockPulls=91`、`wssTxFallbacks=137`）。

### 2.2 证据（182 实测）
- 182 到 `bsc-dataseed1/2/3` 与 defibit 单次 `eth_call` 约 **285ms**；V2 刷新约 0.85–1.14s；V3 USDT 链约 3–5s。
- 此前 `e707a813` 调试影子（08:48 前窗口）DBG fire 时间戳重构（`created_at` 锚）= 出现 8–11s 的触发空档（07:51:32.7→43.7、07:52:08.7→16.9 等），且与日志 `quote 汇率源=PCS V3 USDT 中转` / V2 静默刷新时刻重合；同窗 20 条 V3 刷新日志。
- JS live 的 `_getQuoteConversion` 为异步非阻塞（事件循环 + SWR 直接返回旧值），不会阻塞 tick 消费；Rust 同步链是两者结构差异，非策略差异。

### 2.3 修复（不改策略/阈值/因子口径）
- `richer-collector/src/rpc.rs`：`CurlRpc` 增加 `curl_backed` 标记（仅真实 curl 后端启用异步；`with_transport`/测试桩保持同步原路径）与 **`BackgroundRpcPool`**（4 worker 线程 + 完成队列）。任务：
  - `QuoteRate`：用独立 `CurlRpc` replica 执行 `fetch_quote_rate_from_rpc`（带独立 logger 缓冲区与 decimals 缓存快照），原样返回结果/日志/V2 尘池降级计数；
  - `HelperTokenQuote`：独立 replica 调 `helper_get_token_info` → `helper_info_to_value`（camelCase 形状与 `helper_info_from_value` 互逆）。
  - `CurlRpc` 实现 `ChainRpc` 新 async hooks：`enqueue_quote_rate_fetch`、`drain_quote_rate_fetches`、`enqueue_helper_token_quote`、`drain_helper_token_quotes`；默认实现仍返回 `None`/空（fake/同步测试零变化）。
  - 新增 `AsyncHttpRpcProvider` + `async_http_provider_factory`：resolver HTTP 请求丢线程池执行，pending 时返回 `__deferred__:__async_srpc_<n>`，pump 轮询完成后 `complete_deferred`。
- `richer-collector/src/sinks.rs`：新增 `QuoteRateFetchOutcome` 与上述默认 hooks，保持 `ChainRpc` 既有同步方法签名不变。
- `richer-collector/src/collector.rs`：
  - `quote_rate_fetch_start` 先尝试 `enqueue_quote_rate_fetch`（快照 decimals cache），成功返回 `QuoteRateStart::Deferred { key, state: None }`，保持原 `Refresh`/SWR/waiter 状态机不变；无异步 hook 时走原同步状态机。
  - `finish_launch_price_bnb` 非 BNB quote 改为 enqueue 并发 `PendingLaunchPriceQuote { deferred_key, token, max_raising_wei }`；poll 完成后设置 `p0_bnb` / `set_launch_price_bnb`，失败仅 debug `发行价反解失败(回落常量)`。
  - `token_quote_run_state` 先 enqueue helper quote，成功即 Deferred。
  - 新增 `finish_quote_rate_pending`、`finish_launch_price_quote`、`replay_buffered_logs`、`poll_async_rpc_results`（`async_poll_active` 重入保护）：在 `pump_timers` 开头 drain 完成结果（顺序对齐原同步完成语义：先更新缓存/派发 waiter、回放后台日志）。
- `richer-collector/src/sender_resolver.rs`：新增 `async_provider_results: Option<AsyncSrProviderQueue>`、`enable_async_provider_results`、`poll_async_provider_results`（drain 后 `complete_deferred`）。
- `richer-collector/src/collector_host.rs`：`pump` 每轮先 `poll_async_provider_results`，再 `pump_timers`。
- `richer-cli/src/engine.rs`：启用 resolver 时创建 queue、注入 `async_http_provider_factory` 并挂到 resolver。

### 2.4 残余（同属 pump 同步 I/O，未在本次改动）
- `tm2_token_infos` 新币创建仍同步 RPC（每票 1 次，约 0.285s）；启动/新币爆发期连续多个新币可累积数秒延迟，**与影子预热期 2.85–5.35s 滞后时间窗吻合**（未做逐帧埋点证实）。
- 同步 DB 写入：tickBuffer 500ms flush、`save_token`、WSS event writer、stats/快照落表。
- `fetch_bnb_usd` 定时同步 RPC；`get_block_timestamp_sec` pending-log 回退同步 RPC。
- QuoteSet 3.83M 持久映射流式加载（16 worker、pump 每轮最多 8×1024 条应用）与启动回放 694 条（换算 55）发生在启动后 ~2min；与预热期滞后相关，未独立量化。
- helper quote 失败/不可见重试仍可能 `sleep_ms` 阻塞。

## 3. 根因 B（R1）：live 未加载 FA 11 个名单 + market feed

### 3.1 事实
生产 `ProductionPortsFactory` 未设置 `EnginePorts.fa_roster_loader`，`AbstractEngine::initialize_data_sources` 只加载 fresh wallet profiles；9 个 `config/rosters/*.json` 与 DB `wallets` 的 smartBot/sniper 均未加载，`market_feed` 也未启用。JS live `_initializeDataSources` 全量加载。

后果（与本分支前影子因子 diff 一致）：`famous*` / `smart*` / `machine*` / `sybil*` / `notorious*` / `gmgn*` 恒 0/null、`holdersExSybil` 虚高（23 vs 14）；P27 `high_hold_retail` 永不触发；P20 收紧；卖侧 famous/smart/machine 门永不拦；FP 相关臂（mm_machine_net_buy_heavy / mm_notorious_holder / hmct_sybil_cluster_thin / high_hold_sybil_cluster_overhang / mm_early_sellpoint_famous_sell_high）永不命中。

### 3.2 修复
- `richer-backtest/src/prod.rs`：把原 `init_fa_rosters_and_fresh_profile` 拆为 fresh profile 加载 + **`pub fn init_fa_rosters(fa, init: &FaRosterInit)`**（完整保留 11 名单加载、空名单/失败 fail-open 语义、日志计数）；回测原顺序不变（fresh 仍 fail-fast）。
- `richer-engine/src/traits.rs`：新增 `FaRosterLoader { fn load_rosters(&self, roster_dir, ws_config, experiment_id) }`。
- `richer-engine/src/abstract/lifecycle.rs`：`EnginePorts.fa_roster_loader: Option<Box<dyn FaRosterLoader>>`，`initialize_data_sources` 中 fresh profiles 后启用 `fa.set_market_feed_enabled(true)` 并调用 loader（缺 loader 时 warn「FA 名单加载跳过」）；`stop()` 关闭 market feed。
- `richer-engine/src/abstract/collector_bridge.rs`：`SharedFa::inner_handle()`、`SharedEngineFa::set_market_feed_enabled`。
- 新增 `richer-cli/src/engine_rosters.rs`：`LiveFaRosterLoader` 用注入的 PostgREST store + engine logger（缓冲回放）+ 线程 sleeper 调 `init_fa_rosters`；`engine.rs` 在 `SharedFa::new` 后注入 `ports.fa_roster_loader`。
- **G4 启动摘要**（`lifecycle.rs`）：`🚀 启动摘要 | 策略包=… v… (id) | 买腿=… 卖腿=… | 卡牌=… perCardBNB=… | 点位类型激活=a/b 停用专属腿=… | 卖出点位类型激活=… | 前提确认=… | 平台=… | debounce=…ms/…ms | modules=…`。

## 4. 附带修复：market regime 快照整数编码

启用 market feed 后，每 60s 快照 upsert 报：
`[ERROR] 快照落表失败（累计 1）: invalid input syntax for type integer: "0.0"`。
原因：`serde_json::json!(f64)` 把 `0.0` 序列化为 `0.0`，PostgREST 对 BIGINT/INTEGER 列（`newborn_count_1h`、`cohort_n`、`fed_age_ms`）拒收；JS `JSON.stringify(0)` 产出 `0`。
修复：`richer-engine/src/abstract/scans.rs` 抽出 `market_regime_snapshot_row`，数值经 `richer_core::jsnum::encode_number` 编码（整数值→整数，非有限→null；`rocket_rate_30m` 等可空 f64 同规则）；加零 DB 单测 `db_json_num_tests::market_regime_row_encodes_integer_columns_without_decimal_point`（断言无 `:0.0`、NaN/Inf→null）。

## 5. 测试与 182 验证

### 5.1 本地零 DB 零网络测试
新增/扩展：
- `richer-collector/tests/m5_live_async_rpc.rs`（4 条）：SWR 刷新不阻塞 tick、poll 后应用；`Refresh` 挂起交易直到 worker 结果回收（tamper：仅 pump 不 poll 不落交易）；helper token quote 异步入队/回收（tamper：空队列不误完成）；发行价 quote 异步拉取、poll 后设置 P0（tamper：未 poll 不设）。
- `richer-collector/tests/sender_resolver_units.rs`：`async_provider_results_poll_resumes_deferred_block_and_tamper_stays_pending`。
- `richer-collector/src/rpc.rs` 单测：`helper_info_to_value_roundtrips_expected_camel_case_shape`、`default_chainrpc_async_hooks_are_noop_sync_fallback`。
- `richer-cli/tests/m5_live_rosters.rs`（3 条）：真实 repo `config/rosters` + fake PostgREST 加载，断言 9 文件名单槽非空（copy 351 / famous 51 / behavior 41 / notorious 5 / smart 213 / machine 1734 / sybil 829 / cheat 6 / GMGN 5271）、smart_bot/sniper Some、2 次 wallets 查询、日志回放；坏目录 fail-open（famous/sybil Some(empty)、copy None、warn）；合成 FA tick 验证 famousLifetimeBuyN / famousBuySharePct / famousCopyWalletCircPct / smartLifetimeBuyN / machineNetBuy180 / sybilClusterHolderCircPct / notoriousWalletCircPct / gmgnProfiledBuyerPct / cheatCrewBuyBnb > 0，并 tamper：不注入 loader 全 0。
- `richer-engine/tests/m5_orchestration_lifecycle.rs`：`fa_roster_loader_port_invoked_and_market_feed_enabled_at_init`（loader 调用一次、参数 `config/rosters` + ws config 对象 + exp id；init 后 market_feed 开、start+stop 后关）。
- `richer-cli/tests/m5_engine_cli.rs`：dry-run / 真实构造均断言 `ports.fa_roster_loader.is_some()`；既有 dry-run 零 I/O 断言保持通过。
- `richer-engine/src/abstract/scans.rs`：快照整数编码单测（§4）。

结果：`RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml -p richer-collector -p richer-engine -p richer-cli --offline --no-fail-fast` → **986 passed / 0 failed / 0 ignored（108 个测试二进制），0 warning**。注：worktree 临时软链 gitignored `config/strategy-packs/trading-standard-v1.json` 供既有 CLI oracle 测试，未跟踪、未提交。

### 5.2 182 编译与 dry-run（`rust-m5-timing-dryrun.log`）
- `RUSTFLAGS="-D warnings" cargo build --release -p richer-cli --offline --locked --target-dir /home/ubuntu/rm-m5-live-lag-target` 成功（0 warning）。
- dry-run 名单日志（与 JS live 一致）：
  `smart_bot 0`、`sniper 0`、`跟单簇 351`、`极著名 51`、`famous 行为分组 41`、`臭名昭著 5`、`聪明钱 213`、`机器钱包 1734`、`sybil 829`、`作弊团队 6`、`GMGN 画像 5271`。
- G4 启动摘要：
  `🚀 启动摘要 | 策略包=trading-standard-v1 v185 (479f3109-41ac-4424-bb2b-5309c47ee88a) | 买腿=11 卖腿=40 | 卡牌=true perCardBNB=0.001 | 点位类型激活=12/29 停用专属腿=11 | 卖出点位类型激活=7 | 前提确认=true | 平台=fourmeme+flap | debounce=200ms/1000ms | modules={"pointType":"PT333","cheatCheck":"CF1","factorCheck":"FP183","actFrontGate":"AF3","buyPointCheck":"BPF3"}`

### 5.3 182 虚拟影子（`3813b551-cdfd-4bdc-b065-ab61e9282d19`，`rust-m5-timing-shadow2-engine.log`）
- 窗口：`2026-12-25T08:36:41.510Z` → `08:48:43.456Z`（12min），与生产 JS live `a000d92c` 同跑；优雅停止 `{"ok":true,"tradingMode":"virtual","engineKind":"fourmeme","finalStatus":"stopped"}`；`metrics=factorsUpdated:6498 debounceFired:660`。
- 完整性：`[ERROR]=0`、`落库失败=0`、`因子门异常=0`；无 `快照落表失败`；collector 统计 `submitted=4547 eoaFast=224 routerMapHits=1593 wssTxResolved=2592 wssTxLookups=2640 wssTxFallbacks=137 blockPulls=91 senderNull=0 rpcErrors=0 backlogHighWater=672`。
- 信号对照（`rust-m5-timing-shadow2-compare.out`）：Rust 发出 7 条 BUY 全部在 HELP `0x9b3dae85968c7fbf7cd05177d781a939ab0e7777`（`SOMEBODY HELP`）：P26×3、P27×3、P31×1；JS live 同窗共 12 条（含未进入 Rust 池的 `0x36eb2e85…` P27 及 weak_zhuang 卖出过滤拦截/P0 卖），同 token 同腿 7 条一一对应，`UNMATCHED_RUST_N=0`。
- 稳态对齐（QuoteSet 映射加载完成后的 4 条）：
  - P27 08:43:50.803 vs JS 08:43:50.791（**+12ms**，`high_hold_retail`，门拒 `factor_gate_high_hold_60s_band`，factorDiffs=[]）
  - P31 08:42:17.724 vs JS 08:42:17.709（**+15ms**，`market_maker_late_pit`，门拒 `factor_gate_mm_late_weak_rebound_pit`，factorDiffs=[]）
  - P27 08:42:00.429 vs JS 08:42:00.207（**+222ms**，门拒 `factor_gate_high_hold_sell_tick_heavy`，factorDiffs=[]）
  - P27 08:41:29.571 vs JS 08:41:29.009（**+562ms**，同门拒，factorDiffs=[]）
- R1 非零验证：`famousN=7/7、smartN=6/7、machine=7/7、sybil=6/7、notorious=7/7、p27=3`（每条 Rust BUY 信号 metadata/factor 均从名单算出非零；P27 触发 3 次，修复前恒不触发）。对照 JS P27 08:41:29 因子：famousN=2、smartN=3、machine=0.2989、sybil=0、holdersExSybil=85，Rust 同帧一致。
- **预热期残余**：最早 3 条 P26（Rust 08:38:27.802 / 08:38:32.309 / 08:38:36.571）按顺序对应 JS 08:38:24.957 / 08:38:28.074 / 08:38:31.221，延迟 **+2.845s / +4.235s / +5.350s**，且评估帧因子不同（如 Rust 首条 `actTotalBnb=3.455 age=21.8` vs JS 首条 `3.084 age=18.95`；Rust 第二条与 JS 第三条价格族相同但 `age` 晚 1.09s、`act` 更低——呈实时状态落后于墙钟的形态）。日志顺序显示这 3 条发生在 `QuoteSet 持久映射加载: 3831261 条 → 非BNB计价=705336`（08:38:3x 完成）与 `TokenQuoteSet 启动回放完成 events=19`、`回放缺口暂存重放 694 条` 之前；启动后同一时间窗有密集 `新代币入池`（每票同步 `tm2_token_infos` 等冷启动阻塞）。**该预热期滞后根因未完全钉死**，但仅在启动后 ~2min 出现，加载完成后未再复现。
- 对照差异说明：compare 脚本按最近时间贪心配对时首条 Rust P26 会误配到 JS 08:38:28.074（-272ms、门不同、factorDiffs 6 键）；按同腿顺序配对才是真实对应（+2.845s）。二者均列出以免误读。
- BrainToken `0x2ff6264d…`（P26/P29 漏触发现场）与 07:51 鸡坚强 `0x590a3a47…` 不在本次影子窗口活跃池内，未做定向二次复现；机制层验证由同票 HELP 的 3×P26 覆盖（预热期滞后仍存在，稳态已消）。JS 信号 metadata 的 `latencyTrace` Rust 侧尚未落（见残余）。

## 6. 残余风险 / 未覆盖面（切换前须知）

1. **启动预热期延迟未完全闭合**：影子前 2–3min 的 3 条 P26 仍滞后 2.85–5.35s（窄阈值下可能再次漏触发）。高概率与同步 `tm2_token_infos`（每新币 ~0.285s）批量化 + QuoteSet 3.83M 映射流式加载/启动回放并发有关；建议切换后观察启动后前 5min 的 BuyEval 与 JS 基线（或下一迭代把 `tm2_token_infos`/`fetch_bnb_usd`/DB 写入也异步化）。
2. pump 仍存在同步 DB 写入（tickBuffer 500ms flush、save_token、event writer、stats/snapshot）；本次未测其对高负载下的长尾影响。
3. helper quote 重试路径仍可能阻塞 `sleep_ms`；resolver WSS→dataseed 回退在 RPC 慢时仍有 1 个 RTT 级延迟（已异步化 HTTP 调用本身）。
4. G2 `txReceiptViaWss` 未接线；G3 live `strategyResolved` 审计回写缺失；G5 趋势因子键集差异未在本分支处理；Rust 信号 metadata 缺 `latencyTrace`（JS 有）。均不影响成交语义，但影响审计/延迟观测与逐键 diff。
5. 12min 影子 0 成交（均为门拒），未走真实买卖/回执/余额差/平仓路径；本分支未发任何真实单。
6. 生产 live 切换本身需重启进程：重启后前几分钟处于上述预热期；当前生产无持仓（08:37 买 / 08:44 卖已平仓，余额 ~0.624 BNB），重启无持仓迁移成本，但需接受预热期漏触发的残余风险。

## 7. 切换建议

- R1 阻断已修复并在 182 影子验证；稳态触发时序、因子逐键与门拒与 JS live 对齐；完整性三条全 0。**本分支代码层面具备合并/QA 条件**；是否直接切换生产 `a000d92c` 由 Lead/QA 结合上述预热期残余裁定（本 agent 未触碰生产 live/实验行）。若切换，建议重启时机避开新币爆发段，并在重启后前 5 分钟重点看 `新代币入池` 密集时段的 BuyEval 延迟与 `快照落表失败`/`[ERROR]`。
