# M2 production CLI/BacktestEngine B1/B2 修复独立复验报告

- 复验对象：main `eb3e27a23816a71a53b5a5e4184cf0f6bae6561a`（merge：`fix(rust-fa,rust-backtest,rust-cli): M2 CLI QA B1 FA rosters/fresh profiles + B2 config writeback updated_at/exists (N1-N5,N9,N10)`，第二父 `3e618aa53` / branch `fix/m2-cli-prod-b1b2`，merge 父 `cac308afb`）。
- 被复验报告：`docs/rust-migration/gates/qa-m2-cli-prod-verification.md`（对象 `92cfb1422` / 实现 `1c86c8288`，结论 FAIL：B1 FA rosters/fresh profiles 未接线、B2 config 写回缺 `updated_at` 与 `exists()` 语义；另有 N1–N10）。
- 隔离工作树：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-cli-prod-reverify eb3e27a23`（HEAD `eb3e27a23816a71a53b5a5e4184cf0f6bae6561a`）；未改 main、未 push、未触碰 `/Users/nobody1/Desktop/Codes/richer-js`。
- 环境：macOS Darwin 24.1.0；Rust `rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)`（`source "$HOME/.cargo/env"`）；全部 cargo 命令 `--offline`。零真实 DB/外部网络：仅 in-process FakeDb 与 `127.0.0.1` loopback fake PostgREST；未打印任何真实 secret。
- 工作树缺 untracked `config/strategy-packs/trading-standard-v1.json`（main 同路径为 untracked），按约定从主仓临时复制后跑全量测试（`tools_cli7.rs::strategy_cli_js_oracle_parity` 需要），测试后已删除；`git status` 最终干净（仅报告 commit 后新增报告文件）。
- 方法：逐项读 JS oracle（`BacktestEngine.js` / `AbstractTradingEngine.js` / `FourMemeFactorAggregator.js` / `fresh-wallet-profiles.js` / `tpa-gate.js` / `ExperimentFactory.js` / `ExperimentDataService.js`）与 spec（§2.6/§2.7/§5.2/§7.2/§7.3），对照 Rust 实现；跑全量与关键回归；临时追加 4 组独立 probe 后还原；11 项源码篡改反证后还原；静态扫描；诚实缺口核对。

## 1. 结论

**本次 M2 production CLI/BacktestEngine 修复独立复验：PASS（范围限定：M2 prod CLI B1/B2 阻断闭合 + N1–N5/N9/N10 收口；未含完整 T9/182 Gate）。**

- **B1 闭合**：生产 `ProdBacktestEngine::initialize` 现已在 tick 装载与回放之前调用 `init_fa_rosters_and_fresh_profile`，按 JS 同序加载 fresh wallet 画像（`gmgn_wallet_profiles`，失败 fail-fast、空表 `injected=true`、address 游标分页）与 11 项名单（smartBot/sniper DB + 9 文件 loader）；全部 11 项名单在 `RichFa`/FA 各有真实消费点（非仅存状态）。独立 probe 以 12 个因子条件 E2E 验证：每个名单在册时均产生预期买信号，缺名单/不符条件对照均 0 信号。真实 `config/rosters` 文件全部可被 Rust loader 解析（无加载失败告警）。
- **B2 闭合**：`PostgrestExperimentRepository::update_config` 现先做 `exists` GET（`select=id&id=eq.<id>`），无行/查询错误返回 `实验不存在`；存在时仅消耗一次 `ClockSite::ExperimentConfigUpdatedAt`，PATCH body 恰为 `{config, updated_at}`，`updated_at` 为 24 字符毫秒 UTC ISO（与 `new Date().toISOString()` 同形）并取注入 Clock 值；失败 best-effort warn 且启动继续（exit 0）；E1 gang 复检已移到 config 写回之前；旧 `update_experiment_config` 与 N10 死调用已移除。
- **N1–N5 / N9 / N10 闭合**（逐项见 §4）；另有若干非阻断残余/盲区见 §6（含 1 项新发现的多行 exists 边缘与 1 项 cwd 路径说明）。
- **未宣称 M2 Gate 2 / 完整 T9 完成**：`docs/rust-migration/README.md` 仍标 M2 prod CLI IN_QA、完整 M2-T9 Gate INCOMPLETE；提交仅修改 Rust 代码/测试，无夸大完成声明。

## 2. 测试执行与计数

命令（最终干净树重跑，退出码 0）：

```bash
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-m2-cli-prod-reverify/rust/Cargo.toml \
  -p richer-fa -p richer-backtest -p richer-engine -p richer-cli --offline
```

- 实测：**112 个测试二进制，1030 passed，0 failed，2 ignored**（ignored = `bench_engine_load_rows` / `bench_gzip_stream_memory_shape`，均为 `m2_perf` bench）。
  - 注：交付方声称 1025 passed/0 failed/2 ignored；本机实测为 1030 passed（多次一致），差异应为统计时点/口径（非失败）；结论口径不变（全绿）。
- 关键回归（全部通过）：
  - `m2_cli_prod.rs`：**22 passed / 0 failed**（原 14 + 新增 8：`prod_engine_loads_famous_roster_for_factors`、`prod_engine_fresh_wallet_profiles_loaded_and_failure_fail_fast`、`prod_engine_config_writeback_exists_then_patch_with_clock_updated_at`、`prod_config_writeback_exists_missing_and_clock_not_consumed`、`prod_engine_gang_meta_e1_recheck_precedes_config_writeback`、`prod_fa_roster_init_semantics_and_boundaries`、`prod_replay_sink_direct_write_failure_logs_match_js`、`prod_engine_pack_log_disabled_legs_and_sell_point_types`）。
  - `m2_t8_cli.rs` 16/16、`m2_t8_runner.rs` 17/17、`m2_t9_fixtures.rs` 16/16、`m2_qa_probes.rs` 44/44、`m2_qa_b1_b5.rs` 10/10、`m2_qa_fixes.rs` 11/11、`m2_fixtures_parity.rs` 14/14、`m2_t1_config_gate0.rs` 21/21、`m2_t2_data_sources.rs` 7/7、`m2_t3_pipeline.rs` 5/5、`m2_t4_replay.rs` 13/13、`m2_t5_buy_path.rs` **14/14**、`m2_tick_cache.rs` 13/13、`m2_write_buffer.rs` 11/11、`m2_stats.rs` 9/9、`m5_engine_cli.rs` 19/19。
  - `richer-fa` 全部测试二进制通过（含 `t4a_units` 23、`t4d_units` 11、`t4d_fixtures_parity` 2 等）。
- 告警门：`RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml -p richer-fa -p richer-backtest -p richer-engine -p richer-cli --offline --no-run` → 退出码 0，`warning:` 0 条、`error` 0 条。
- 静态扫描（仅本提交新增生产行，`git diff cac308afb eb3e27a23 -- rust/crates/{richer-backtest,richer-cli,richer-engine,richer-fa}/src`）：无 `.unwrap()` / `.expect(` / `panic!` / `unsafe` / `SystemTime` / `.round()` / `unreachable!` / `todo!` / `unimplemented!`；无 Cargo.toml / Cargo.lock 变更，无新增外部 crate；新增生产代码使用注入 `Clock`/`IdGenerator`/`Sleeper`，`SystemTime` 仅测试 helper。

## 3. 逐项证据（JS oracle ↔ Rust + 独立验证）

### 3.1 B1 FA rosters / fresh wallet profiles

**接线位置与顺序**：`rust/crates/richer-cli/src/backtest_prod.rs:513-530` 在 metadata/E1/writeback 之后、`RuntimeInit`/ticks 装载之前构造 `RichFa` 并调用 `init_fa_rosters_and_fresh_profile`；`rust/crates/richer-backtest/src/prod.rs:541-800` 实现加载。顺序与 JS `BacktestEngine._initializeDataSources`（`BacktestEngine.js:550-645`）完全一致：

fresh profiles → smart_bot → sniper → copy → famous → famous behavior → notorious → smartMoney → machine → sybil → cheatCrew → gmgnProfiled。

**每个名单逐项对照与消费点**：

| # | 名单 | JS 装载（文件/DB + 语义） | Rust 装载 | Rust FA 真实消费点/可观测因子 | 独立验证 |
|---|---|---|---|---|---|
| 0 | fresh wallet 画像 | `fresh-wallet-profiles.js:14-32`：`gmgn_wallet_profiles` select `address,winrate` order address asc limit 1000 + `address>last` 分页；错误 throw `gmgn_wallet_profiles 加载失败: <msg>`；`BacktestEngine.js:549-555` 包裹 `新钱包画像集注入失败（freshWalletHoldPct 依赖）: <msg>` fail-fast；空表→`injected=true` | `postgrest_repos.rs:392-431` 同列/同序/同 limit/同 `gt address` 游标；同错文案；`prod.rs:546-554` 同包裹文案 fail-fast；`shared.rs:203-225` 空 map 仍 `injected=true`、`Number(w)\|\|0`、小写键、`_isFreshWallet` 原始查找 | `factor_map.rs:131-141` `freshWalletHoldPct`；`wallet.rs:261-268` `_fresh_hold_tokens` | 既有 E2E 测试 + probe：成功路径真实发 GET（`select=address&order=address.asc&limit=1000`）；失败 exit 1 + 精确文案 + status failed + 0 signals/trades；1001 行分两页（第 2 页 `address=gt.`）map=1001；空表 injected=true；`freshWalletHoldPct > 0` E2E：空画像触发买、非 fresh 对照不触发 |
| 1 | smart_bot（DB） | `FourMemeFactorAggregator.js:1806-1850`：`wallets` select `id,address` `chain='bsc'` `category=wsConfig.factorParams.smartBotCategory??'smart_bot'` `id>last` order id asc limit 1000；每页 4 次尝试、2s/4s/6s 退避；失败抛错调用方 warn fail-open；集合保留原大小写 | `prod.rs:419-493` `StoreWalletRosterDb` 同查询形状/重试/错误文案；`prod.rs:556-585` category 取 `factorParams.smartBotCategory` 缺省 `smart_bot`、setter 原样集合；`rosters.rs:785-818` id 游标分页 | `process_tick.rs:612-632`（直推价格段）、`wallet.rs:457-471`（defer 补跑）、`t4d_factors.rs:638-642,720` `smartBotCount` | `prod_fa_roster_init_semantics_and_boundaries`（查询形状、category、边界）；Scenario G 自定义 category；Scenario E DB 失败重试 sleeps `[2000,4000,6000]×2` + fail-open；probe E2E `smartBotCount > 0`：category=smart_bot 触发、category=other 对照 0 |
| 2 | sniper（DB） | `FourMemeFactorAggregator.js:1854-1895`：同分页，`chain='bsc'` + `token_count >= 50`（无 category） | `prod.rs:586-615` `SNIPER_TOKEN_COUNT_THR=50`（`rosters.rs:8`），同分页/重试；失败 warn `sniper 名单加载失败(fail-open, sniperHolderShare 将恒 null)` | `t4d_factors.rs:151-176,722` `sniperHolderShare`（top20 剔 creator） | 同上测试；probe E2E `sniperHolderShare > 0`：token_count=50 触发、49 对照 0（含 `token_count=gte.50` 且无 category 查询断言） |
| 3 | copy 跟单簇 | `FourMemeFactorAggregator.js:1912-1943`：`config/rosters/copy-wallet-roster.json`，`wallets[] {address}` 非空字符串小写；文件缺失/损坏抛错→调用方 warn（fail-closed：因子 null） | `rosters.rs:280-296` 同路径名/解析/小写；`prod.rs:618-636` warn 文案同 JS | `t4d_factors.rs:348-381` `maxCopyWalletHolderCircPct`（None→null） | 既有 loader/unit + probe E2E `maxCopyWalletHolderCircPct > 0` 在册触发、缺失对照不触发 |
| 4 | famous 极著名 | `FourMemeFactorAggregator.js:1955-1987`：同文件 `wallets[]` 字符串小写；ENOENT→空 Set（fail-open），schema 错抛错 | `rosters.rs:298-326` 同；`prod.rs:637-654` warn 文案同 JS | `t4d_factors.rs:371-437` `famousCopyWalletCircPct/SupplyPct/BuySharePct/HoldSharePct`；`famous.rs`、`inflow.rs`、`process_tick.rs`、`wallet.rs` 多处 | 既有 E2E `famousHoldSharePct > 0`（有名单买/空名单对照 0）；probe E2E `famousCopyWalletCircPct > 0` 在册触发/对照 0 |
| 5 | famous behavior 分组 | `FourMemeFactorAggregator.js:1999-2074`：同文件 `behavior` 段；合法组 `scalper/swing/holder/partial/unknown`；`unknown` 跳过；不在 wallets 的键 warn 忽略；非法分组 id throw；无 behavior 段/ENOENT→空 Map | `rosters.rs:336-457` 完整同语义；新增 `load_famous_behavior_groups_with_warnings` 返回 `ParsedBehaviorSection{warns}`；`prod.rs:655-681` 逐条 warn 输出 | `famous.rs:231`、`wallet.rs:303`、`t4d_factors.rs:461-487,776-803` 十六键 `famous<Scalper\|Swing\|Holder\|Partial>{BuyN,BuyBnb,HoldSharePct,SinceBuySec}` | `prod_fa_roster_init...` Scenario A/B（合法/unknown/名单外 warn/非法组 id fail-open 且不落状态）；probe E2E `famousSwingBuyN > 0` 分组命中触发、无名单对照 0 |
| 6 | notorious | `FourMemeFactorAggregator.js:2092-2119`：`notorious-wallets.json` 字符串数组小写；ENOENT 空 Set；schema 错抛错 | `rosters.rs:459-487`；`prod.rs:684-701` | `t4d_factors.rs:491-520` `notoriousWalletCircPct/SupplyPct`；`famous.rs:224` exNotorious；`subset.rs:1303` | 既有 + probe E2E `notoriousWalletCircPct > 0` 在册触发/对照 0 |
| 7 | smartMoney | `FourMemeFactorAggregator.js:2144-2178`：`smartmoney-accum.json` `sources.smartmoney` 键集小写；缺 sources 段 throw；ENOENT 空 Set；`snapshots` 仅日志 | `rosters.rs:489-552` 同（含数组键数字索引 quirk）；`prod.rs:703-720` | `t4d_factors.rs:439-458` `smartCopyWalletCircPct`；`famous.rs:279`；`inflow.rs:16`；`process_tick.rs`、`wallet.rs` | 既有 + probe E2E `smartCopyWalletCircPct > 0` 在册触发/对照 0 |
| 8 | machine | `FourMemeFactorAggregator.js:2187-2221`：`machine-wallets.json` 字符串数组小写；ENOENT 空 Set；schema 错 throw | `rosters.rs:554-580`；`prod.rs:722-739` | `wallet.rs:569-598` machine flow ring → `t4d_factors.rs:584-596,862` `machineNetBuy180` | 既有 + probe E2E `machineNetBuy180 > 0` 在册触发/对照 0 |
| 9 | sybil | `FourMemeFactorAggregator.js:2290-2339`：`sybil-clusters.json` 字符串数组 + `sybil-clusters-manual.json` 人工锚定合并；主文件先落槽、manual 缺失可、manual schema 错抛错（主名单已保留）；主缺失=空 Set 不读 manual | `rosters.rs:612-662` 同顺序/同槽位语义；`prod.rs:741-758` | `concentration.rs:104-130`；`t4d_factors.rs:522-559` `sybilClusterHolderCircPct`/`holdersExSybil`/`buyVolumeBnbExSybil`；`subset.rs` | `prod_fa_roster_init...` Scenario C/D（主缺/缺失 fail-open、manual 坏留主名单）；probe E2E `sybilClusterHolderCircPct > 0` 在册触发/对照 0 |
| 10 | cheatCrew | `FourMemeFactorAggregator.js:2346-2377`：`cheat-crew-wallets.json` `wallets[]` 支持 string 或 `{address, role}`；非法元素 throw；ENOENT 空 Set；全小写 | `rosters.rs:664-740` 同（含 `JSON.stringify(...).slice(0,80)` UTF-16 截断）；`prod.rs:760-777` | `t4d_factors.rs:522-540,834` `cheatCrewBuyBnb`/`cheatCrewWallets`；`subset.rs:1332` | 既有 + probe E2E `cheatCrewBuyBnb > 0` `{address,role}` 在册触发/对照 0 |
| 11 | gmgnProfiled | `FourMemeFactorAggregator.js:2241-2269`：`gmgn-profiled-wallets.json` `wallets[{address}]` 小写；ENOENT 空 Set；schema 错 throw | `rosters.rs:582-610`；`prod.rs:779-796` | `wallet.rs:390-405` `_gmgn_buyer_profiled` → `t4d_factors.rs:627-635,723` `gmgnProfiledBuyerPct` | 既有 + probe E2E `gmgnProfiledBuyerPct > 0` 在册触发/对照 0 |

- **未发现「只对 famous 生效、其它 roster 仅存状态/未注入/未消费」**：11 项 + fresh 全有可观测因子消费点；`prod_fa_roster_init_semantics_and_boundaries` 断言装载后状态；独立 probe 对 12 项逐一 E2E 产生真实买信号，并为每一项配对照（缺名单/错 category/token_count=49/非 fresh 买家）确认 0 信号。
- **生产 E2E 真实发起 gmgn_wallet_profiles 查询**：测试断言请求 `GET .../gmgn_wallet_profiles?select=address%2Cwinrate&order=address.asc&limit=1000`；loopback 二进制请求链亦出现该查询；probe 确认 1001 行分页为 2 次 GET。
- **默认 roster 目录**：`ProdBacktestEngine::new` 缺省 `PathBuf::from("config/rosters")`（`backtest_prod.rs:150`）；生产仅 `backtest.rs:959` 构造，不调用 `with_roster_dir`；`with_roster_dir` 仅测试注入（grep 全仓仅 `m2_cli_prod.rs:829`）。与 CLI 其它路径（`config/default.json`、`config/.env`、`./logs`、`data/tick-cache/backtest`）同为 cwd 相对；JS 使用 `path.resolve(__dirname,'..','..','config','rosters')`（模块锚定仓库根），运行时需 cwd=仓库根（见 §6 N-R2）。

### 3.2 B2 config.strategyResolved 写回

对照：JS `ExperimentFactory.updateConfig`（`ExperimentFactory.js:343-392`）先 `exists(experimentId)`（`394-411`：`from('experiments').select('id').eq('id', id).single()`，任何 error→false），不存在返回 `{success:false, error:'实验不存在'}`；存在则 PATCH `experiments?id=eq.<id>` body `{config, updated_at: new Date().toISOString()}`。spec §5.2（`1123-1125`）要求写回 best-effort 且落库时间字段读注入 Clock。

Rust 实现与独立验证：

- **请求序列与形状**：`backtest.rs:824-857` `PostgrestExperimentRepository::update_config`：先 `select_single("experiments", SelectSpec{columns:"id", eq("id", id), limit:1})`；无行/查询错误→`Err("实验不存在")`；存在→`clock.now_iso(ClockSite::ExperimentConfigUpdatedAt)`→PATCH `update_rows("experiments", [eq("id", id)], {config, updated_at}, false)`。
  - 独立 loopback 真实二进制 probe 观测：`GET http://127.0.0.1:<port>/rest/v1/experiments?select=id&id=eq.exp1&limit=1`，其后 `PATCH`；`exists_idx < patch_idx`。
- **Clock 消耗**：`ClockSite::ExperimentConfigUpdatedAt` 已加入 `richer-backtest/src/determinism.rs` 枚举 / `ALL` / `name`（`47/90/132`）。测试 `prod_config_writeback_exists_missing_and_clock_not_consumed` 断言：存在→`sites == [ExperimentConfigUpdatedAt]` 恰 1 次；缺失→`[]`；exists 查询 500 错→`[]`；引擎层缺失实验→计数 0。probe 追加：PATCH 500 错误时 Clock 仍恰 1 次，错误传播；PATCH 失败（自定义 repo Err）时引擎继续、终态 completed、exit 0。
- **PATCH payload**：恰 2 键 `{config, updated_at}`，`config.strategyResolved` 在场；`updated_at` 取 Clock 注入值（测试固定 `2023-11-14T22:15:11.000Z`，`RecordingClock` 对 `ExperimentConfigUpdatedAt` 使用与 `StrategyResolvedAt` 不同 ms）。probe 以真实 `SystemSiteClock` 验证 payload `updated_at` 为 24 字符毫秒 UTC ISO（`YYYY-MM-DDTHH:MM:SS.mmmZ`，年=当前墙钟年 2026），与 `new Date().toISOString()` 同形（`time_iso::to_iso_string`）。
- **无行/多行/查询错误分支**：
  - 无行 → `实验不存在`，无 PATCH，无 Clock；测试断言。
  - 查询错误（exists GET 500）→ `实验不存在`，无 PATCH，无 Clock；测试断言。
  - 多行 → **见 §6 N-B2-1**：因 `.limit(1)`，FakeDb 两行模拟返回 1 行→exists=true→PATCH Ok；与代码注释及 JS `.single()`（PGRST116→false）不一致，但 `experiments.id` 为 PK（`docs/database.sql:108-122` `experiments_pkey`），真实 schema 不可达，判非阻断。
- **best-effort warn 文案/继续启动**：`backtest_prod.rs:345-375` 调 `writeback_strategy_resolved`；repo Err 转为 `{success:false,error}`，经 `pack.rs:525` 生成 `strategyResolved 审计写回失败（不影响启动）: <error>`；测试断言缺失实验时日志含该文案且 exit 0、不发 strategyResolved PATCH；probe 断言 repo Err 时同文案 + 回放完成 completed + exit 0，与 JS `_resolveStrategyPack` catch warn 不阻断一致。
- **E1 gang 复检在写回之前**：`backtest_prod.rs:481-506`：metadata 装载→E1 `check_gate0_config(&gate_recheck)`（`499`）→仅通过后 `writeback_config`（`506`）。测试 `prod_engine_gang_meta_e1_recheck_precedes_config_writeback` 断言 gang meta 失败 exit 1、无 exists GET、无 strategyResolved PATCH、status failed；篡改 T6 复现失败。
- **trait/其它调用方同步**：`richer-engine/src/traits.rs:206-211` `ExperimentRepo::update_config(id, config, updated_at)`；`postgrest_repos.rs:81-97` PATCH `{config, updated_at}`；测试 fake 同步 `m5_engine_cli.rs:89`、`m5_orchestration_support/mod.rs:758-764`，仅签名补参，无行为弱化；生产调用方仅 `backtest_prod.rs:361` `ExperimentRepository::update_config`。
- **旧 helper/死调用清理**：`PostgrestBacktestClient::update_experiment_config` 已删（grep 0 残留）；`resolve_richer_bin(None)` 死调用与 import 已从 `backtest.rs` 移除（`resolve_richer_bin` 仅余 `runner/dispatch.rs` 定义及 runner 自身使用）。

### 3.3 N1–N5 / N9 / N10

- **N1（TPA token_profiles 预载）**：`PostgrestBacktestClient::load_token_profiles` 改为 `columns("token_address,category,profile,classified_at,category_visible_at")` 且无 limit（`prod.rs:390-407`）；`RuntimeTpaPort::preload_token_profiles` 单 chunk 查询错误改为 `WARN [TpaGate] token_profiles 批量查询失败（N token）: <msg>` 并 `continue`（不写该 chunk cache，其它 chunk 继续，整批不失败）；`m2_cli_prod` 形状测试断言 5 列/无 limit；`m2_t5_buy_path` 新测 150 token 分 2 chunk、首 chunk 失败仍 Ok、cache=50、warn 文案；篡改 T8 反证。
- **N2（buffer off 直写语义）**：`prod.rs:1001-1105,1244-1280`：token INSERT 非 23505 改 WARN `[DataService] 保存代币失败: <msg>` 并返回 `Ok(())`（不再产生引擎 `回放代币落库失败`/`[ERROR]`）；token status UPDATE 失败改 WARN `[DataService] 更新代币状态失败: addr → status: msg`；snapshot 失败文案 `创建投资组合快照失败`；买/卖信号 INSERT 失败按 JS 上下文 `[BuyEval]/[SellEval] 信号保存失败 | symbol 保存信号失败: msg`，强平 `[BacktestEngine] 强平信号保存失败 | addr 保存信号失败: msg`；因子过滤拦截行失败 `WARN [SellEval] 因子卖出过滤拦截行落库失败（已吞） | symbol 保存信号失败: msg`，全部对照 `TradeSignal.save()`/`BacktestEngine.js:3164/4250/4593`、`AbstractTradingEngine.js:1633/2978`。测试 `prod_replay_sink_direct_write_failure_logs_match_js` 覆盖五类失败并断言无 `[ERROR]`/`落库失败`/旧文案；篡改 T10 反证。
- **N3（TPA 补 block_time 计数）**：`TpaGatePort::set_wallet_ticks_index` 增加 `patched_block_time` 参数；`init.rs:781-816` 将 `ensure_ticks_block_time` 返回的 `patched` 透传；`RuntimeTpaPort` 日志用 `patched_block_time`（`prod.rs:1357-1374`）；`m2_t3_pipeline` 断言 `saw_patched == Some(3)`；`m2_t5_buy_path` 断言日志 `补 block_time 1 笔`；篡改 T9 反证。
- **N4（策略包解析日志）**：`backtest_prod.rs:272-332` 买腿数扣除 `pointType.disabledLegs`，并按 JS 格式输出 `（包 N 买腿，专属腿停用 P…）` 及 `卖出点位类型 <version>（源）：激活 … [停用 …]`（对齐 `AbstractTradingEngine.js:676-681`）；测试 `prod_engine_pack_log_disabled_legs_and_sell_point_types` 断言文案；篡改 T11 反证。
- **N5（dry-run 断言）**：`m2_cli_prod.rs` 两个 dry-run 测试均已改为 `reqs.iter().all(|r| r.method == "GET" && (experiments? || strategy_library?))`（不再有 `&&`/`||` 优先级漏洞），并显式禁止 ticks/events/experiment_tokens/token_profiles/strategy_signals/trades/gmgn_wallet_profiles/wallets；probe/T7 篡改确认该断言实际拦截写回、名单查询与 tick/元数据读。
- **N9（E1 顺序）**：见 §3.2，已固定 E1 复检先于写回；测试断言。
- **N10（死调用）**：见 §3.2，`resolve_richer_bin(None)` 已删，无残留引用。

## 4. 独立 probe（临时追加后已还原，零真实 DB/网络）

| # | probe | 断言 | 结果 |
|---|---|---|---|
| P1 | `qa_probe_all_rosters_e2e_injected_and_consumed` | 对 12 项名单（copy/famous/behavior/notorious/smartMoney/machine/gmgnProfiled/sybil/cheatCrew/smartBot/sniper/fresh）各跑一次生产 E2E：在册时对应因子条件触发 buy 信号；对照（空 roster/错 category/49 token/非 fresh）0 信号 | **PASS**（12 项 on 全触发、12 项 off 全不触发） |
| P2 | `qa_probe_b2_loopback_exists_updated_at_and_patch_failure_best_effort` | 真实 loopback + `richer-cli` 二进制：`GET experiments?select=id&id=eq.exp1&limit=1` 先于 PATCH；body 恰 `{config,updated_at}`；updated_at 24 位 ISO-ms-Z 且为当前墙钟年；直接 PATCH 500 时 Clock 仍恰 1 次；引擎 update_config Err 时 warn + exit 0 + status completed | **PASS** |
| P3 | `qa_probe_fresh_profiles_pagination_empty_injected_and_real_rosters_parse` | 1001 行 gmgn_wallet_profiles 分页 2 次 GET（limit=1000 → `address=gt.`）、map=1001、值转换正确；空表 `injected=true`；从真实工作树 `config/rosters` 加载全部文件成功（无 `名单加载失败`，各集合非空） | **PASS** |
| P4 | `qa_probe_b2_exists_multi_row_behavior` | 2 行同 id 模拟：实际 `Ok(())`、Clock 消耗 1、GET 带 `limit=1` 后 PATCH | 观测结果见 §6 N-B2-1（非阻断） |

## 5. tamper 反证（11 项；每次 `git checkout -- <file>` 还原，最终树干净）

| # | 类型 | 篡改 | 运行测试 | 结果 |
|---|---|---|---|---|
| T1 | B1 | `backtest_prod.rs` 跳过 `init_fa_rosters_and_fresh_profile` 调用 | `prod_engine_loads_famous_roster_for_factors` | **失败**（signals=[]，期望 famous buy） |
| T2 | B1 | `prod.rs` fresh 画像加载 `.unwrap_or_default()` 去掉 fail-fast | `prod_engine_fresh_wallet_profiles_loaded_and_failure_fail_fast` | **失败**（rc=0≠1） |
| T3 | B1 | `rosters.rs` `load_famous_copy_wallets` 强制返回空集合 | `prod_engine_loads_famous_roster_for_factors` | **失败**（0 buy signal） |
| T4 | B2 | `backtest.rs` 删除 exists 前置查询（`exists=true`） | `prod_config_writeback_exists_missing_and_clock_not_consumed` | **失败**（请求数 1≠2，缺 exists GET） |
| T5 | B2 | `backtest.rs` `updated_at` 改固定字符串、不读 Clock | `prod_engine_config_writeback_exists_then_patch_with_clock_updated_at` | **失败**（`2020-…`≠`2023-11-14T22:15:11.000Z`） |
| T6 | N9 | `backtest_prod.rs` 在 metadata/E1 前额外调用 `writeback_config` | `prod_engine_gang_meta_e1_recheck_precedes_config_writeback` | **失败**（E1 失败后仍出现 exists GET） |
| T7 | N5 | `backtest_prod.rs` `dry_run` 改调 `initialize` | `prod_engine_dry_run_no_writes_and_failures` | **失败**（出现 PATCH/名单/ticks/graduation 读） |
| T8 | N1 | `prod.rs` TPA chunk 错误改回 `?` fail-fast | `n1_tpa_preload_chunk_error_warns_and_continues_and_n3_log_uses_patched_count` | **失败**（`Err("chunk boom")`） |
| T9 | N3 | `init.rs` 传 `0` 代替 `patched` | `load_pipeline_order_block_clock_index_tpa_and_failure_winner` | **失败**（`Some(0)`≠`Some(3)`） |
| T10 | N2 | `prod.rs` snapshot 失败文案改回 `快照保存失败` | `prod_replay_sink_direct_write_failure_logs_match_js` | **失败** |
| T11 | N4 | `backtest_prod.rs` 日志买腿数未扣除 disabled legs | `prod_engine_pack_log_disabled_legs_and_sell_point_types` | **失败** |

## 6. 发现清单

### 阻断级

- 无（B1、B2 阻断已闭合；N1–N5/N9/N10 已收口）。

### 非阻断 / 残留 / 盲区（N）

- **N-B2-1（新发现，非阻断）`exists` 多行分支实际不返回 `实验不存在`**：`backtest.rs:833-839` 的 exists 查询带 `.limit(1)`，且 `select_single` 本身也补 `limit=1`；PostgREST/ FakeDb 返回至多 1 行，因此 `select_single` 的 `rows.len()>1 → PGRST116` 分支不可达。独立 probe P4 两行同 id 模拟结果 `Ok(())` + 消耗 1 个 Clock，而 JS `.single()`（`Accept: application/vnd.pgrst.object+json`）对多行返回 PGRST116→false→`实验不存在`。因 `experiments.id` 是 PRIMARY KEY（`docs/database.sql` `experiments_pkey`），真实 schema 下不可达；代码注释“including row missing / multiple rows”与 `.single()` 严格语义不完全准确。建议（非必须）改注释或改用不带 limit 的查询 + 显式行数判断，以便测试锁定。
- **N-R2（默认 roster 路径与 cwd）**：Rust 生产缺省 `config/rosters` 为进程 cwd 相对路径（与 CLI 的 `config/default.json`/`config/.env`/`./logs` 一致），而 JS 用 `__dirname` 锚定仓库根。两者在「cwd=仓库根」运行时等价；但 `cli_binary_*_loopback` 测试在临时 cwd 下运行，默认路径指向不存在的 `temp/config/rosters`，会静默走 fail-open 空名单（只看日志无法发现）。本次 P3 以真实绝对路径 `config/rosters` 验证了真实文件可解析；生产 runner 须保证 cwd=仓库根（同 JS runner `node main.js` 约定），建议集成 smoke 显式在仓库根 cwd 跑一次二进制并断言 `加载极著名钱包名单: N 个`。
- **N-LOG（名单加载日志文案简化，纯日志）**：Rust 日志省略了 JS 的部分 INFO 细节（ENOENT 时 JS 的「XX 名单未配置（path 缺失）…」文案；famous behavior 无 behavior 段时的 info、分组计数/中文标签；copy 的 `generatedAt`、smartMoney 的 `snapshots`、machine 的 `version`、sybil 的「主名单 N + 人工锚定 M」、cheat 的 `version`、gmgn 的 `generatedAt`）。状态/因子/失败语义一致，仅日志核对时需注意。
- **N-TPA（既有，非本提交引入；已知残留）**：`RuntimeTpaPort::preload_token_profiles` 逐 chunk 串行（JS 8-worker）；`preload_tpa_token_profile_rows` 返回累计 cache len 而调用方 `cache +=` 会对多 chunk 重复累计（当前未被日志/结果消费）；Rust 未输出 JS 的 `TPA 门 token 分类预载: N token → cache M` 日志。当前注册表无 `tpaCheck=active` 类型，路径不可达；N1 已修的列/limit/错误语义正确。
- **N-N6/7/8（已知残留，未改）**：N6：`prod_engine_replay_failed_terminal_handled_exit0` 仍用 `FailEngine` seam，未做真实 `ProdReplaySink` 回放失败故障注入 E2E；`--force` 重跑 23505 批量降级无 E2E；TPA active 无 E2E；frozen 仅源通道 E2E。N7：`ProdReplaySink::flush` 的 `stats.errors` 检查仍为死代码（`BacktestWriteBuffer` 从不填 errors）。N8：Case 计数 HEAD 仍 `select=*`、`case_collections` 仍 `limit=1`（JS `maybeSingle`）。均与交付方所列一致。
- **N-LOG-ATTR（已知残留「token 失败日志归属」）**：N2 已将 token INSERT/UPDATE 失败改为 WARN `[DataService]` 写入实验日志，避免 `[ERROR]`/`落库失败` 污染；但 JS 的 DataService logger 是独立 logger（实验日志无此行），Rust 仍把该 WARN 写入实验日志文件——属已声明残留，行为不影响完整性三条。
- **N-SPEC（已知残留）**：`richer-backtest/src/determinism.rs` 新增 `ClockSite::ExperimentConfigUpdatedAt`，但 spec §7.2 A 的 `ClockSite` 枚举清单与 §7.2 表尚未同步该站点（文档滞后，非代码问题）。
- **N-CLAIM（测试计数）**：交付声称 1025 passed；本机实测 1030 passed/0 failed/2 ignored（112 二进制），差异不影响结论，但报告以实测为准。

### 诚实缺口核对（如实）

- 已知残留全部如实：`ClockSite` 枚举 spec 未同步（确认）；TPA 串行（确认，且补充既有 cache_count/日志缺口）；token 失败日志归属（确认）；N6/N7/N8 未改（确认代码/测试未变）；182 大窗 warm/frozen 未跑（提交与文档均未声称）；TPA active 无 E2E（确认）。
- 未宣称 M2 Gate 2 或完整 T9 完成：`docs/rust-migration/README.md` 保持 M2 prod CLI IN_QA、完整 M2-T9 Gate INCOMPLETE；commit 仅代码/测试修复，无夸大文档。
- 未发现用 `SkeletonEngine` 冒充生产或新增虚假完成声明。

## 7. 结论（范围限定）

- **结论：PASS**（范围限定：M2 production CLI/BacktestEngine 的 B1 `FA rosters/fresh profiles` 与 B2 `config.strategyResolved` 写回阻断闭合 + N1–N5/N9/N10 收口；**不含**完整 M2-T9 Gate、182 大窗 warm/frozen 对拍、TPA active E2E、真实外部集成与 M2 Gate 2 审批）。
- 依据：全量 1030 passed / 0 failed / 2 ignored；`-D warnings` 0 警告；B1 12 项名单跨 JS/Rust 语义逐项一致且 E2E 可观测；B2 真实 loopback 请求序列/payload/Clock/失败策略与 JS/spec 一致；11 项 tamper 全部被测试拒绝；静态扫描干净、无新增 crate。
- 非阻断遗留：N-B2-1（多行 exists 边缘，PK 下不可达）、N-R2（默认 roster 路径与 cwd 依赖/二进制测试盲区）、N-LOG（日志文案简化）、N-TPA（既有 TPA 串行/计数/日志缺口）、N6/N7/N8、token 失败日志归属、spec ClockSite 同步、测试计数口径差异。均不改变 B1/B2 闭合结论。
