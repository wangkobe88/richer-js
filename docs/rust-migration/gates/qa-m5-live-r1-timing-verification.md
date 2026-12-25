# QA 独立验证报告：M5 live R1 + 异步 RPC/timing parity（`085ee1212`）

- 日期：2026-12-25
- 验证对象：`085ee121270fb8558379a4a2322d17e11ec9bb7e` `merge: M5 live R1 rosters + async RPC/timing parity (fix/m5-live-trigger-timing)`
  - `fee700b96` live 非阻塞 RPC（quote-rate / helper / launch-price / resolver）+ FA 11 名单 + G4 摘要
  - `3b436ffff` `market_regime_snapshots` 整数编码
  - 报告：`docs/rust-migration/gates/m5-live-trigger-timing-report.md`
- 隔离方式：独立 worktree `/private/tmp/rm-m5-r1-qa`，分支 `qa/m5-live-r1-timing`（基于 `085ee1212`）；未改 main、未 push、未触碰 182 主树/生产 live/实验行；未运行真实 live、未做 DB 写。
- 范围：diff `5285e9e61..085ee1212` 全部 21 文件（20 Rust + 1 报告）静态审阅 + 本地离线测试复核 + 6 项独立 tamper 反证 + 182 `/home/ubuntu/rm-live-trigger-evidence/` 只读核对。未跑全 workspace。

---

## 0. 结论

| 维度 | 结论 | 摘要 |
|---|---|---|
| **异步 RPC 卸载语义** | **PASS** | 四条生产阻塞链（quote SWR/Refresh、helper token-quote、四 Meme launch-price quote、resolver HTTP fallback）均在 pump 外执行、pump 内 poll 回收；缓存/等待者/负缓存/错误与日志语义与同步状态机共用同一收尾函数；超时 8s 有界；未发现丢结果/永久 pending/死锁路径。见 §1 |
| **R1 FA 名单 / market feed / G4** | **PASS** | live 启动复用回测同一 `init_fa_rosters`（9 文件 + 2 DB roster），顺序/失败 fail-open/日志与 JS live 及既有回测口径一致；market feed init 开/stop 关；G4 摘要格式与影子日志逐项一致；DB roster 查询形状与 JS 相同。见 §2 |
| **`market_regime_snapshots` 整数编码** | **PASS** | 整数列按 JS `JSON.stringify` 编码（整数无小数点、非有限→null），单测覆盖；列类型核对一致。见 §2.5 |
| **测试复核（本地离线）** | **PASS** | `RUSTFLAGS="-D warnings" cargo test -p richer-collector -p richer-engine -p richer-cli --offline --no-fail-fast` → **988 passed / 0 failed / 0 ignored，108 个测试二进制，0 warning**。注：报告写 986，实测多 2（无害计数差）；需临时放回 gitignored `config/strategy-packs/trading-standard-v1.json` 才能让 `tools_cli7::strategy_cli_js_oracle_parity` 通过（与报告注释一致，用后已删除、未提交）。见 §3 |
| **独立 tamper 反证** | **PASS（6/6 如预期失败）** | 异步结果不回收 / quote 缓存键错 / resolver poll 不唤醒 / market feed 未开 / snapshot 退回浮点序列化 / roster 失败 panic 全部被对应测试抓住。见 §4 |
| **182 证据只读核对** | **PASS（附证据缺口）** | 12min 影子窗口/停止状态、计数、ERROR 三条全 0、稳态 4 条延迟与 factorDiffs=[]、G4/名单/collector 统计均与证据一致；但「JS P26 三个时刻 24.957/28.074/31.221 顺序配对」「名单计数与 JS live 一致」「0 成交/生产存活」在证据目录内只有部分佐证。见 §5 |
| **切换到生产 live** | **条件 GO（可切，限观察窗与断言）** | 代码层无新增阻断；R1 与稳态 timing 已验证。残余：启动后 2–3min 预热期 2.85–5.35s 滞后未闭合、Rust 真实下单路径本次影子 0 成交未实测、G2/G3/G5/latencyTrace 缺口。若要求「零已知触发滞后」则维持 NO-GO 等下一迭代。不自动标 Gate 5。见 §6 |

**本 QA 不标 Gate 5**；是否切换由 Lead/Boss 结合 §6 裁定。

---

## 1. 异步 RPC 卸载语义（逐项）

### 1.1 接线与执行路径（已核对）
- `CurlRpc::new` 为 `curl_backed=true`，`with_transport`/`with_helper_transport`/`with_logs_transport`/`with_quote_backfill_transport`/`with_token_create_backfill_transport` 均置 `curl_backed=false` → 测试/注入同步传输完全走原同步路径（零行为变化）；生产 `CurlRpc` 懒创建 `BackgroundRpcPool`（4 worker 线程 + 无界 mpsc 任务队列 + 完成 Vec）。
- `ChainRpc` 新增四个默认 hooks（`enqueue_quote_rate_fetch` / `drain_quote_rate_fetches` / `enqueue_helper_token_quote` / `drain_helper_token_quotes`），默认返回 `None`/空 → fake/同步测试零变化；`SharedRpc` 透传。
- 回收挂点：`Collector::pump_timers` 开头调用 `poll_async_rpc_results`（`async_poll_active` 重入保护，防止 helper 重试路径递归 `pump_timers(None)` 时重入）；`CollectorRuntime::pump` 在 resolver `pump_timers` 之前调用 `poll_async_provider_results`。
- `AsyncHttpRpcProvider`：`SrProvider::request` 在后台线程执行真实 HTTP（`HttpRpcProvider::with_curl`），立即返回既有 `__deferred__:` 哨兵；完成写入共享 `AsyncSrProviderQueue`；`SenderResolver::poll_async_provider_results` drain 后逐个 `complete_deferred`；`engine.rs` 在 resolver 启用时注入 async factory + queue。

### 1.2 四条链的等价性
| 链 | 卸载/回收 | 同步版本语义对照 | 结论 |
|---|---|---|---|
| Quote SWR（`StaleUseOld`） | `start_background_quote_refresh` → `quote_rate_fetch_start` 先 `enqueue_quote_rate_fetch` 返回 `Deferred{state:None}`，等待者 `RefreshOnly`；pump poll 后 `finish_quote_rate_pending` 写缓存/回放日志/累加 dust | 触发 tick 立即用旧汇率（`Some(r)` 返回，不阻塞）；新汇率在 poll 后生效；重复 quote 由 `pending_quote_rates.quote` 去重 | PASS（测试断言旧值立即用、新值 poll 后生效、窗口内不重复请求） |
| Quote Refresh（缓存 miss） | `Refresh` 无 pending 时 enqueue → `Deferred` → 挂 waiter 返回 None；已有 pending 时并入 waiter；poll 结果 fan-out（External/FmTrade/FlTrade/Gradition） | 与同步链共用 `finish_quote_rate_pending`（缓存 `set_result` / 失败 `set_negative` + warn 文案 / `v2_dust_pair_downgraded` 累加 / 日志回放逐级一致） | PASS（测试断言未 poll 不释放交易、poll 后恰成交一次、二次 pump 不重复） |
| Helper token-quote | `token_quote_run_state` 循环顶部先 enqueue → `Deferred{key, state}`；完成 `complete_quote_deferred` 有 state → `token_quote_resume` → 原重试状态机（不可见/失败时 `sleep_ms` + 重试计数，仍为已知同步残余）；无 state 的 legacy 分支保持原逻辑 | 失败/不可见计数、重试次数、warn/debug 文案、`quote_token_queried` 累加与同步路径同一函数 | PASS（测试断言 pump 线程零同步 helper 调用、完成后缓存/计数正确、未 poll 不误完成） |
| FourMeme launch-price quote（非 BNB quote） | `finish_launch_price_bnb` 在 `token_quote.insert` 之后 enqueue，挂 `pending_launch_price_quotes` 立即返回；poll 后 `finish_launch_price_quote` → `p0_bnb` → `set_launch_price_bnb` | 成功 rate>0 才设 P0；`Ok(None/<=0)` 不设；`Err` debug「发行价反解失败(回落常量)」；stub 路径（`quote_rate_stub*`）不走 async 保持测试可控 | PASS（测试断言未 poll 不设 P0、poll 后设 P0、未 poll 第二票保持无 P0） |
| Resolver HTTP fallback | `AsyncHttpRpcProvider::request` 线程执行 → `__deferred__:__async_srpc_N`；`poll_async_provider_results` → `complete_deferred`（pending_tx_lookups / pending_blocks / pending_wss 三条既有状态机） | 结果形状、超时/重试 timer、`block_join_rows`/`sender_null` 统计由既有状态机处理；超时后迟到结果因 key 不在 pending 被安全忽略 | PASS（单测断言空队列不唤醒、完成后块预取 join 命中且不降级） |

### 1.3 边界/资源审阅（发现均为非阻断注记）
- **超时**：`RpcClient` 默认 8s（curl 传输同），worker 内 quote/helper 均使用默认超时；超时返回 `Err` 经同一收尾路径负缓存/降级，等待者被放行，不会永久 pending。resolver 侧既有超时 timer 覆盖 `__deferred__`（既有单测 `layer5_..._timeout` 覆盖）。
- **重复/in-flight**：quote 按 `quote` 去重（`pending_quote_rates`）；helper 按 `token` 去重（`pending_token_quotes`）；launch price 每 token-create 一次；resolver 每次请求独立 key。
- **内存有界**：pending 列表受 quote/helper 去重约束；完成队列每轮 pump 全量 drain；`async_poll_active` 防止递归重入。`poll_async_rpc_results` 内若 helper 重试又 enqueue 新任务，循环会再次 drain（非忙等，未完成即退出）。
- **取消/stop**：collector 停止/drop 时 `CurlRpc` 及其 pool 被 drop，`Sender` drop 后 worker 排空退出（无显式 join，但线程为 detached、无共享外部资源）；resolver 中未完成 deferred 项留在进程内至进程退出，无新泄漏路径。
- **注记 A（非阻断）**：背景 quote worker 使用 enqueue 时刻的 `quote_decimals_cache` 快照，worker 学到的 decimals 不回写 collector 缓存 → 每次 SWR 刷新可能重复查 decimals（额外 worker RPC，不阻塞 pump），且若尘池降级路径重复触发，`stats.v2_dust_pair_downgraded` 可能比同步路径多计；对汇率结果与交易语义无影响。
- **注记 B（非阻断，风险项）**：`AsyncHttpRpcProvider::request` 每个 resolver RPC 新建一个 OS 线程、无上限/无线程池；影子实测 fallback 速率约 228 次/12min（≈0.32/s）且 8s 超时封顶，正常负载无虞；长时间 RPC 全故障且请求速率高时存在线程增长风险，建议后续改线程池或有界信号量。
- **注记 C（理论边界）**：`BackgroundRpcPool::enqueue_*` 忽略 `tx.send` 错误；仅当全部 worker 线程异常退出（当前 worker 路径无 panic/`unwrap`）才会返回无对应结果的 key。`sync` 函数中所有 `Mutex` poison 均以 `into_inner` 容错或 `if let Ok` 忽略（后者若 poison 会丢 completion，同样仅 panic 场景）。
- **注记 D（理论边界）**：`db_json_num`/`db_json_opt_num` 走 `jsnum::encode_number`，`-0.0` 会编码为 fixture marker（JS `JSON.stringify(-0)` 为 `0`）；当前快照字段实际取值出现 `-0.0` 概率极低，未在本次触发，建议后续若复用该 helper 时显式归零。
- **`scans.rs` 改动核对**：仅把快照行构造抽为 `market_regime_snapshot_row` 并改数值编码（+单测）；快照落表失败计数/日志路径未变；`pump_timers` 只新增异步 poll，无其它行为变化。
- **静态门**：变更的生产代码新增行 0 命中 `unwrap/expect/panic!/unsafe/todo!/unimplemented!/dbg!`；无新依赖/crate，`Cargo.lock`/`Cargo.toml` 零改动。

---

## 2. R1：FA 11 名单 / market feed / G4 / 快照编码

### 2.1 接线
- `ProductionPortsFactory::build`（`richer-cli/src/engine.rs`）在 `SharedFa::new` 后构造 `LiveFaRosterLoader { store, fa: shared_fa.inner_handle(), logger }` 并注入 `ports.fa_roster_loader`；dry-run 零 I/O 断言扩展为要求 loader 存在（`m5_engine_cli`）。
- `AbstractEngine::initialize_data_sources`：fresh profiles（原 fail-fast）→ `fa.set_market_feed_enabled(true)` → 有 loader 则 `load_rosters("config/rosters", &ws_merged, Some(experiment_id))`，无 loader 则 warn「FA 名单加载跳过」；`stop()` 置 `set_market_feed_enabled(false)`。
- `LiveFaRosterLoader` 调 `richer_backtest::prod::init_fa_rosters`（与回测共用同一实现：2 DB roster + 9 文件 roster，顺序 copy → famous → famous behavior → notorious → smart → machine → sybil → cheat → gmgn），缓冲日志在完成后按序回放引擎 logger，`ThreadBtSleeper` 实现 DB 分页重试 sleep；失败全部 warn 继续（fail-open），文件 loader 自身 null/empty 语义沿用既有 Rust/JS 实现。
- 回测原 `init_fa_rosters_and_fresh_profile` 语义保持不变（fresh fail-fast + `init_fa_rosters`）；backtest replay 另有自己的 `set_market_feed_enabled(true)`（`:1324`）与 stop 关闭（`:2437`），本改动不影响回测。

### 2.2 JS 对照
- JS `FourMemeWssTradingEngine._initializeDataSources` 同样 `setMarketFeedEnabled(true)`、fresh profiles 之后加载 smart_bot/sniper（warn fail-open）+ 9 文件 roster，并在 stop 置 false（`:1975`）。
- 文件路径核对：JS `loadSmartMoneyWallets` 实读 `config/rosters/smartmoney-accum.json`（`:2150`，非 `data/kol-study/`），与 Rust `roster_dir` 一致；`config/rosters` 9 文件均在仓库且与影子日志计数对应（本地核对 copy 351、famous 51、notorious 5、smart 213、machine 1734、cheat 6、gmgn 5271；sybil 由聚类加载器解析出 829）。
- DB roster 查询形状：Rust `SelectSpec` `columns=id,address` + `chain=eq bsc` +（category=eq 或 token_count>=50）+ `id > after_id` + `order id asc` + `limit`（与 JS `.from('wallets').select('id, address').eq('chain','bsc')...limit(pageSize)` 一致）；SNIPER 阈值 Rust 常量 50 = JS `SNIPER_TOKEN_COUNT_THR=50`；分页终止与 4 次重试/2s 递增 sleep 沿用既有回测 loader。

### 2.3 影子日志验证（182 evidence，详见 §5）
`rust-m5-timing-shadow2-engine.log` 启动行：`smart_bot 0` / `sniper 0` / `跟单簇 351` / `极著名 51` / `famous 行为分组 41` / `臭名昭著 5` / `聪明钱 213` / `机器钱包 1734` / `sybil 829` / `做市/作弊团队 6` / `GMGN 画像 5271`，与 dry-run 日志完全一致；compare `RUST_FACTOR_NONZERO { famousN: 7, smartN: 6, machine: 7, sybil: 6, notorious: 7, p27: 3 }`，P27 恢复触发。未见「名单加载跳过」。

### 2.4 G4 启动摘要
影子日志行与报告引用逐字一致：策略包 `trading-standard-v1 v185`（`479f3109-41ac-4424-bb2b-5309c47ee88a`）、买腿 11 卖腿 40、卡牌 true `perCardBNB=0.001`、点位类型激活 12/29 停用专属腿 11、卖出点位类型激活 7、前提确认 true、平台 `fourmeme+flap`、debounce 200/1000、modules `{"pointType":"PT333","cheatCheck":"CF1","factorCheck":"FP183","actFrontGate":"AF3","buyPointCheck":"BPF3"}`。摘要逻辑读取已解析的 `strategy_resolved`/点位类型表/ws 配置，字段来源正确。

### 2.5 `market_regime_snapshots` 整数编码
- `scripts/sql/create-market-regime-snapshots.sql`：`newborn_count_1h BIGINT`、`cohort_n INTEGER`、`fed_age_ms BIGINT`；其余 `rocket_rate_30m/young_mean_ret_30m/death_rate_30m/flow_bs_ratio_10m/flow_buy_bnb/flow_sell_bnb` 为 `DOUBLE PRECISION`。
- `db_json_num` 对有限值走 `richer_core::jsnum::encode_number`（0.0/整数值→JSON 整数，非整数→浮点），非有限→`null`（JS `JSON.stringify(NaN/Infinity)` 语义）；`db_json_opt_num` 对 Option 同规则。与 JS `JSON.stringify(0)==="0"` 一致；测试断言无 `:0.0`、NaN/Inf→null。
- 影子日志 `快照落表失败` 0 次（修复前该错误已不再出现）。

---

## 3. 测试复核

- 命令（隔离 worktree，离线）：
  `RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/rm-m5-r1-qa-target cargo test --manifest-path rust/Cargo.toml -p richer-collector -p richer-engine -p richer-cli --offline --no-fail-fast`
  → **988 passed / 0 failed / 0 ignored（108 个测试二进制），退出码 0，0 warning**。
  - 备注 1：需临时复制 gitignored `config/strategy-packs/trading-standard-v1.json` 才能让 `richer-cli --test tools_cli7` 的既存 oracle 测试通过（首次缺该文件时仅此 1 条失败；复制后全绿；副本未提交、已清理）。
  - 备注 2：报告声称 986 passed，本次实测 988（+2 计数差，不影响结论；可能是计数口径差异）。
- 新测试清单与质量：
  - `m5_live_async_rpc.rs`（4 条，零 DB/零网络，MockRpc）：SWR 刷新不阻塞 tick 且 poll 后生效并累计 dust/日志；Refresh 挂起交易直到 worker 结果 poll（含「空 poll 不放行」与「二次 pump 不重复」反证）；helper token-quote 异步入队/回收（含未 poll 不误完成反证）；launch-price quote 异步设 P0（含未 poll 不设反证）。覆盖「异步完成 + 不阻塞 + 不误完成」，未覆盖 quote 失败 Err 收尾（该路径与同步路径共用 `finish_quote_rate_pending`，已有同步测试覆盖）与 stop 中断在途任务。
  - `sender_resolver_units.rs` 新增 1 条：async provider deferred → poll 恢复 block join、空队列不唤醒；覆盖成功与未唤醒反证。
  - `m5_live_rosters.rs`（3 条，零网络 fake RawHttpTransport，仅读仓库 `config/rosters`）：9 文件 roster 槽非空、smart_bot/sniper Some、恰 2 次 `/rest/v1/wallets` 查询、日志回放；坏目录 fail-open（famous/sybil Some(empty)、copy None、warn）；合成 tick 验证 9 个 roster 因子非零 + 无 loader 全 0 反证。**注意**：测试只断言槽「非空/Some」，并未断言 351/51/41/… 精确计数（报告 §5.1 措辞「断言 … 计数」略夸大；精确计数来自影子日志，已在 §2.3 核实）。
  - `m5_orchestration_lifecycle.rs` 新增 1 条：loader 被调一次且参数为 `config/rosters` + ws 配置对象 + exp id；init 后 market feed 开、start+stop 后关。
  - `m5_engine_cli.rs`：dry-run 与真实构造断言 `fa_roster_loader.is_some()`，零 I/O 断言保持。
  - `scans.rs` 单测：整数列无小数点、非有限→null。
  - 全部新测试零 DB、零真实网络（fake transport / MockRpc / 本地仓库文件读），符合要求。
- 测试缺口（非阻断）：无异步 RPC 停止/取消与完成队列上限的专门测试；无 resolver 多请求并发/超时后迟到 completion 的额外测试（既有超时单测覆盖）；无市场快照与 JS `JSON.stringify` 逐键对拍（仅整数/null 断言）。

---

## 4. 独立 tamper 反证（6 项，全部「改生产码 → 对应测试失败 → 还原」）

| # | 篡改（生产代码） | 运行测试 | 结果 | 失败证据（摘要） |
|---|---|---|---|---|
| T1 | `collector.rs::poll_async_rpc_results` 开头直接 return（异步结果永不回收） | `richer-collector --test m5_live_async_rpc quote_rate_swr_refresh_does_not_block_tick_and_applies_on_pump` | **FAILED 如预期** | `m5_live_async_rpc.rs:231` `left: StaleUseOld(2.0) / right: PositiveFresh(3.0)` |
| T2 | `collector.rs::finish_quote_rate_pending` 把结果写入错误缓存键 `0xwrong-key-tamper` | 同上 | **FAILED 如预期** | 同断言：缓存仍为 `StaleUseOld(2.0)` |
| T6 | `sender_resolver.rs::poll_async_provider_results` 直接 `return 0`（poll 不唤醒 deferred） | `richer-collector --test sender_resolver_units async_provider_results_poll_resumes_deferred_block_and_tamper_stays_pending` | **FAILED 如预期** | `sender_resolver_units.rs:683` poll 计数 0≠1 |
| T4 | `lifecycle.rs` 跳过 `set_market_feed_enabled(true)`（用 `black_box(false)` 条件） | `richer-engine --test m5_orchestration_lifecycle fa_roster_loader_port_invoked_and_market_feed_enabled_at_init` | **FAILED 如预期** | market_feed_enabled 断言失败（init 后未开） |
| T5 | `scans.rs::db_json_num` 改回 `serde_json::json!(x)`（整数序列化为 `0.0`） | `richer-engine --lib market_regime_row_encodes_integer_columns_without_decimal_point` | **FAILED 如预期** | `scans.rs:810` 断言 `"newborn_count_1h":1` 失败（输出为 `1.0`） |
| T3 | `prod.rs` 跟单簇 roster 加载 `Err` 分支改为 `panic!`（破坏 fail-open） | `richer-cli --test m5_live_rosters live_fa_roster_loader_missing_dir_is_fail_open_tamper` | **FAILED 如预期** | 测试进程 panic（`prod.rs:711`），坏目录不再 fail-open |

（首次 T5 调用因 `--test --lib` 参数错误未执行测试，已改用 `--lib` 重跑并得到上表有效结果；其余 5 项一次生效。全部 tamper 已 `git checkout` 还原，worktree 恢复干净。）

---

## 5. 182 证据只读核对（`/home/ubuntu/rm-live-trigger-evidence/`）

只读 `ls/head/grep/cat`；未写任何文件、未查 DB、未触碰生产进程。

### 5.1 已核实与报告一致
- **实验行与窗口**（`rust-m5-timing-shadow2-compare.out` `EXPS`）：`3813b551-cdfd-4bdc-b065-ab61e9282d19` `started_at=2026-12-25T08:36:41.51+00:00`、`stopped_at=2026-12-25T08:48:43.456+00:00`、`status=stopped`（12min02s）；`a000d92c-a5d9-46f2-96e1-b69de60ad3cc` `stopped_at=null,status=running`（compare 运行时）。`rust-m5-timing-shadow-engine.log`（`32760c4b`）末尾 `finalStatus:"stopped","stoppedBySignal":"SIGTERM"`，保留停止状态。
- **完整性三条**（`rust-m5-timing-shadow2-engine.log`）：`[ERROR]`=0、`落库失败`=0、`因子门异常`=0、`快照落表失败`=0。优雅停止 `{"ok":true,"finalStatus":"stopped"}`，`metrics=factorsUpdated:6498 debounceFired:660`。
- **名单与启动**：11 条名单计数、G4 摘要、`FA preFilter 已启用（11 个 age 区间）`与 §2.3/2.4 逐项一致。
- **collector 统计**：`submitted=4547 eoaFast=224 routerMapHits=1593 wssTxResolved=2592 wssTxLookups=2640 wssTxFallbacks=137 blockPulls=91 senderNull=0 rpcErrors=0 backlogHighWater=672` 与报告一致。
- **QuoteSet 冷启动**：`持久映射加载(异步流式) workers=16` → `3831261 条 → 非BNB计价=705336 水位=141377767`；启动回放 19 events；缺口暂存重放 `694 条（换算=55）`。
- **信号对照**：`WINDOW ... RUST_N 7 JS_N 12`、`RUST_P {"P26":3,"P27":3,"P31":1}`、`JS_P {"P27":4,"P26":3,"🛡因子卖出过滤拦截（weak_zhuang）":3,"P31":1,"P0":1}`、`MATCHED_N 7 UNMATCHED_RUST_N 0`；7 条全在 HELP `0x9b3dae85…`。
- **稳态 4 条**：P27 `+12ms`、P31 `+15ms`、P27 `+222ms`、P27 `+562ms`，均 `gateEq true`、`factorDiffs=[]`，门拒码与报告一致。
- **R1 非零**：`RUST_FACTOR_NONZERO { famousN: 7, smartN: 6, machine: 7, sybil: 6, notorious: 7, p27: 3 }`（P27 恢复触发）。
- **预热期残余**：日志行序显示 3 条 P26（Rust 08:38:27.802 / 32.309 / 36.571）发生在 QuoteSet 加载完成（`3831261 条`）及回放/暂存重放之前；首条 factorDiffs 7 键（含 `actTotalBnb`、`machineNetBuy180`、`holdersExSybil` 等）与 `gateEq false`，确呈状态滞后形态。

### 5.2 证据不足 / 过度声称（不改变结论，但报告应如实标注）
1. **JS 三个 P26 精确时刻**：compare 输出只打印匹配行的 JS 时刻：`js 08:38:28.074`（配 rust 27.802，dt -272ms、门不同）、`js 08:38:31.221`（被 rust 32.309 与 36.571 两次复用）。报告 §5.3 声称「按同腿顺序对应 JS 08:38:24.957 / 28.074 / 31.221，延迟 +2.845/+4.235/+5.350」——其中 `24.957` 未出现在证据目录任何输出中，`+2.845/+4.235/+5.350` 是按 3 个 JS P26 信号时刻推断的顺序配对，无法仅凭证据目录独立复核；证据目录仅直接支持「Rust P26 有 3 条且明显晚于/异帧于 JS」这一定性结论。报告已披露 compare 贪心配对会误配（-272ms）并同时列出，做法合理，但精确延迟数值应标注为推断。
2. **「名单计数与生产 JS live 一致」**：证据目录仅有 Rust 影子日志，未见 JS live 同期名单日志快照；能独立核实的只是 Rust 日志计数与仓库 `config/rosters` 文件一致（且 JS/Rust 读同一路径/同一文件加载器）。结论可信但证据不在目录内。
3. **「0 成交」**：证据目录无 trades 查询结果文件；只能从影子日志中所有 BuyEval 均停在 `GateLayer ... 拒`、无执行/成交日志间接推断 0 成交。
4. **「生产 live a000d92c 全程存活未触碰」**：证据目录仅 compare 时刻的 EXPS 快照（running）；无进程/时间线日志，无法从目录独立证明全程存活。
5. **「7 条同 token/同腿一一对应」**：同 token（HELP）与腿多重集对应可核实；时间配对并非严格一一对应（P26 侧贪心匹配重复/错位，报告已披露），P27/P31 稳态 4 条配对无歧义。
6. 顺带记录：早期调试影子 `rust-m5-timing-shadow-engine.log`（`32760c4b`）含 2 条 `[ERROR]`（非本次 12min 影子证据；报告未对其做「ERROR=0」声称，此处仅提示勿混用两份日志）。

---

## 6. 切换建议（GO/NO-GO）与注意事项

**结论：条件 GO（代码层 PASS，可安排切换；不建议无条件直接切）**。若 Boss/Lead 要求「零已知触发滞后」才切，则维持 **NO-GO**，等预热期同步 RPC（`tm2_token_infos` / `fetch_bnb_usd` / QuoteSet 冷启动）异步化与真实成交路径影子后再切。

理由：
- **已闭合**：R1（11 名单 + market feed，因子非零、P27 恢复）；B-LIVE-1 稳态触发时序（4 条稳态 +12/+15/+222/+562ms、因子/门拒一致）；快照整数编码；完整性三条全 0。无新增阻断缺陷。
- **未闭合残余（必须在切换决策中接受或规避）**：
  1. 启动后 ~2–3min 预热期 3 条 P26 滞后 2.85–5.35s（根因未完全钉死；日志指向 QuoteSet 3.83M 流式加载/启动回放 + 同步 `tm2_token_infos` 等冷启动开销）；窄阈值（如 `actTotalBnb≈2.1`、`blockGapLe1Pct16=80`）下可能再次漏触发。
  2. Rust 真实下单路径（下单/回执/余额差记账/卡账本/卖出/PCS/税/毕业接管）在本次 12min 影子 **0 成交未实测**（仅有既有单测/路由测试与上一轮 QA 切片覆盖）；首次真实成交需人工盯盘。
  3. G2 `txReceiptViaWss` 未接线、G3 live `strategyResolved` 审计回写缺失、G5 趋势因子键集差异、Rust 信号 metadata 缺 `latencyTrace`——不影响成交语义，但影响审计/延迟观测与逐键对拍。
  4. helper quote 失败/不可见重试仍可能 `sleep_ms` 阻塞 pump；pump 仍有同步 DB 写（tickBuffer flush/save_token/event writer/stats/快照）；resolver async 每请求一线程（故障期风险）；quote worker decimals 缓存不回写（非阻断注记 A）。

**切换时注意事项**
- **切换前**：再次只读核对生产 live 是否已平仓/无持仓（报告称 08:37 买/08:44 卖已平仓、余额约 0.624 BNB；本 QA 未独立核 DB/链上余额）——建议平仓后切换以避开恢复路径与预热期叠加；避开新币爆发/高活跃时段重启；保留 JS 实验配置与回滚路径（异常时停 Rust 进程、恢复 JS live 启动）；确认新版二进制构建自 `085ee1212`（0 warning）且无旧 binary 混跑。
- **预热期（启动后前 5 分钟）**：已知 2–3min 触发可能滞后 2.85–5.35s，属已知残余；此窗口内若错过窄阈值触发不应直接判代码回归；重点观察是否出现 >10s 卡顿或 `[ERROR]`。
- **启动后断言（逐条核对日志）**：
  1. 11 条名单日志齐全：`smart_bot 0`/`sniper 0`/`跟单簇 351`/`极著名 51`/`famous 行为分组 41`/`臭名昭著 5`/`聪明钱 213`/`机器钱包 1734`/`sybil 829`/`作弊团队 6`/`GMGN 画像 5271`；**不得出现**「FA 名单加载跳过」。
  2. G4 启动摘要：`trading-standard-v1 v185 (479f3109-41ac-4424-bb2b-5309c47ee88a)`、买腿 11 卖腿 40、`卡牌=true perCardBNB=0.001`、点位类型激活 12/29 停用专属腿 11、卖出点位类型激活 7、前提确认 true、平台 fourmeme+flap、debounce 200ms/1000ms、modules `PT333/CF1/FP183/AF3/BPF3`。
  3. 启动行含 `FA preFilter 已启用（11 个 age 区间）`、双平台模式、`QuoteSet 持久映射加载` 与 `TokenQuoteSet 启动回放完成`。
  4. 运行期完整性三条：`[ERROR]`、`落库失败`、`因子门异常` 全 0；`快照落表失败` 0（每 60s 快照后在 DB 应可见 `market_regime_snapshots` 新行且无 integer 报错）。
  5. 首 10min 触发观测：应见 `BuyEval`/`GateLayer` 日志（含 P27 `high_hold_retail`）；对照同窗 JS 基线或因子快照核对同 token 同腿与门拒码；关注 quote 刷新日志（`quote 汇率源=...`）不再伴随长时间 tick 停滞。
  6. 停止/退出演练预期：优雅停止日志 `finalStatus=stopped`、`metrics=factorsUpdated/debounceFired`、collector 统计 `senderNull=0`、`rpcErrors` 正常；market feed 在 stop 关闭。
- **首次真实成交观察**：核对信号 metadata 门层、下单参数（金额/卡牌/滑点/gas/tax 上限）、回执与余额差记账、trade 行与卡账本、卖腿/冷却/毕业与外部盘路由；若与预期不符立即停止并回滚 JS。
- **Gate 状态**：本 QA 仅给出上述结论，**不自动将 Gate 5 标 PASS/关闭**。

---

## 7. 边界与卫生

- 未修改 main、未 push/merge、未触碰 182 主树/生产 live/实验行；未运行真实 live；未做 DB 写；182 仅只读 `ssh` 读证据目录。
- 无新 crate / `Cargo.toml` / `Cargo.lock` 改动；无策略/阈值/因子口径改动（改动仅 Rust 运行时接线、编码与测试、报告）。
- 生产代码新增行无 `unwrap/expect/panic!/unsafe/todo!/unimplemented!/dbg!`。
- 临时产物：worktree 内测试用 `config/strategy-packs/trading-standard-v1.json` 副本已删、`/private/tmp/rm-m5-r1-qa-target` 与临时测试/tamper 日志已清理；保留隔离 worktree 与分支 `qa/m5-live-r1-timing` 供复核。
