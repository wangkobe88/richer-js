# M2 TPA active E2E QA N-1 / N-2 / N-3 收口附录

- 对象：`docs/rust-migration/gates/qa-m2-tpa-active-e2e-verification.md` 的 N-1（fixture 登记与元数据）、N-2（多成功 chunk 累计 cache 回归测试缺口）、N-3（`SharedEngineFa` / `AbstractEngine::fa_state_jsval` 合并与 routed buy 覆盖缺口）。
- 范围：仅收口 N-1..N-3；N-4..N-7 保持 QA 报告留档；**不改 QA 报告原文**、不改 `divergence.json` 既有 accepted 项、不改生产注册表/策略包默认激活状态；**不构成 Gate 2 / M2-T9 完成**。
- 分支：`fix/m2-tpa-qa-n1n3`（隔离 worktree `/private/tmp/rm-tpa-n13`；基线 `main` `c39b793cc`）。
- 约束：零真实外网/DB/key；`cargo --offline`；未新增 crate / 未改 `Cargo.toml`/`Cargo.lock`；测后清理临时 target/文件。

## N-1：fixture 元数据 + 双索引登记

1. `scripts/rust-parity/record-m2-tpa-active-oracle.cjs`
   - 顶层补齐与 M3 fixtures 一致的元数据：`baselineCommit: "093732b3"`、`nodeVersion: process.version`（`v23.4.0`）、`spec: "docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md"`、`specSha256`（`d3a211e0…`）、`sourceSha256`（`src/market-analysis/tpa-conviction.js` `c32353dd…`、`src/market-analysis/tpa-gate.js` `81f7c47d…`）；`jsModule` 改为数组（与 M3 fixture 约定一致）。
   - 重新生成 `rust/fixtures/analysis/tpa-sell/tpa-active-oracle.json`：**cases 逐字不变（49 cases）**；文件字节 100903 → **101378**，sha256 `05b6105b…` → **`a47b00c2bf46a52058604eeab6bf4f2c3b19a0e10ae78af2e6d1b05e0ce28921`**。
2. `rust/fixtures/analysis/tpa-sell/index.json`
   - 登记第 5 个文件（域 `tpa_active_oracle`；49 cases 按 case 计 `fixtureCount/opCount/expectCount = 49`，`fixtureIds`/`expectIds` 为 49 个 case id，`jsOnlyExpectIds: []`）。
   - stats：files 4 → **5**；fixtures 34 → **83**；ops/expectIds 811 → **860**；jsOnly 仍 6；bytes 2598306 → **2699684**。
   - `scripts/rust-parity/record-m3-tpa-sell-fixtures.cjs` 的 index 生成器同步更新：`opts.out` 存在 `tpa-active-oracle.json` 时自动追加该条目（`--out` 临时目录未复制该文件则跳过），避免下次重跑 M3 recorder 覆盖丢失登记；M3 四个 fixture 自身字节与重放语义未变。
3. `docs/rust-migration/fixture-index.json`
   - `smallFixtures` 新增 `rust/fixtures/analysis/tpa-sell/tpa-active-oracle.json`（`slice: "M2-tpa-active-e2e"`、`crate: "richer-analysis"`、sha256/bytes/indexRecordedSha256/sha256MatchesIndex/expectIdsCount 与磁盘一致）。
   - stats：smallFixtureFiles 765 → **766**；bytes 116795745 → **116897123**；fixtureCount 12752 → **12801**；opCount 42212 → **42261**；`byDirectory["rust/fixtures/analysis/tpa-sell"]` = 5 files / 2699684 bytes / 83 fixtures / 860 ops；`byCrate["richer-analysis"]` = 59 files / 41799583 bytes / 393 fixtures / 5078 ops；`generatedAt` 更新，`notes` 首条计数同步并追加 N-1 登记说明。
   - `docs/rust-migration/README.md` 的 r7 快照行（765 文件等）为 r7 当时事实，未整体重写；以 `fixture-index.json` 当前登记为准，待下次 PM sync 收口。
4. 校验（全部离线）：
   - `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` → `OK --check：24 tools fixtures + index + fixture-index 全量 766 条目 sha256/bytes 与磁盘一致`。
   - 独立脚本全量核对：766 条 smallFixtures sha256/bytes/indexRecordedSha256/sha256MatchesIndex 0 错配；`tpa-sell/index.json` 5 条目与磁盘 sha/bytes/counts/ids 一致；两索引 tpa-sell 路径集合一致。
   - `tpa-sell/index.json` 无其它 checker 或测试依赖：`fixtures_parity.rs` 硬编码 4 个 M3 schema 文件列表（不改它，避免把 `cases` schema 的 oracle 当 `fixtures` 重放）；`tpa_active_oracle.rs` 与 `m2_cli_prod.rs` 直读 fixture 文件；无其它脚本消费该 index。
   - `record-m3-tpa-sell-fixtures.cjs --out <tmp> --self-check`（临时目录预置 oracle 副本）：811 expectIds 全部重放一致 + M3 四文件字节不变；临时目录生成的 index 与提交的 `tpa-sell/index.json` 逐字节一致。注：worktree 无 `node_modules`，复跑时仅用临时只读 stub 满足无关 `require('uuid'/'dotenv'/ '@supabase/supabase-js')`（不入库、不改变 replay 输出，M3 四文件逐字节相同）。

## N-2：多成功 chunk 累计 cache 回归测试

- 新增 `richer-backtest/tests/m2_t5_buy_path.rs::n2_tpa_preload_multi_success_chunks_cumulative_cache_and_logs`（直接走 `RuntimeTpaPort::preload_token_profiles`）：
  - 250 token 三 chunk（`100+100+50`）全成功 → `calls=3`、`token_count=250`、**`cache_count=250`**（`cache +=` 回归会得 100+200+250=550），日志恰一条 `TPA 门 token 分类预载: 250 token → cache 250`、无失败日志；**重复预载同一批 token** 仍为 `cache_count=250`、日志两条（已缓存 token 跳过、不重复计入）。
  - 250 token 中间 chunk 失败（首/尾成功）→ `calls=3`、WARN `token_profiles 批量查询失败（100 token）: chunk boom 2`（一次）、**`cache_count=150`**（`cache +=` 会得 100+150=250）、日志 `250 token → cache 150`；重试仍为 150。
  - 150 token 两 chunk 全成功 → `cache_count=150`（`cache +=` 会得 250）。
- 新增生产 E2E `richer-cli/tests/m2_cli_prod.rs::prod_engine_tpa_preload_multi_chunk_cumulative_cache_e2e`（真实 `BacktestApp` + `ProdBacktestEngine` + `ReplayEngine` + FakeDb PostgREST 路径）：
  - 250 token 三 chunk、marker 地址置于中间 chunk：注入该请求 500 → 3 次 `token_profiles` 请求（marker 仅在请求 2）、WARN `token_profiles 批量查询失败（100 token）: chunk boom mid`、日志 `250 token → cache 150`（断言不出现 `cache 250`）、5 列 select/no `limit=`、实验 `completed`、无 `[ERROR]`。
  - 同种子不注入失败：3 请求、日志 `250 token → cache 250`（断言不出现 `cache 550`）、无失败日志、`completed`、无 `[ERROR]`。
- 篡改反证 T-N2：`rust/crates/richer-backtest/src/prod.rs` 临时把 `cache =` 改回 `cache +=` → 上述新增单测与 E2E **均失败**（`cache_count` 550≠250 / 日志不符）；还原后 sha256 `3477df7f…` 与备份一致。

## N-3：SharedEngineFa / fa_state_jsval 合并与 routed buy 覆盖

- 扩展 `richer-engine/tests/m5_tpa_fa_state.rs::shared_engine_fa_and_abstract_engine_fa_state_merge_tpa_inputs`（复用既有 first test 不动）：
  - 真实 `FactorAggregator` 经 `SharedFa::new` 包装、`SharedFa::engine_fa()` 得 `SharedEngineFa`；新注册 token 初值经 `SharedEngineFa::wallet_state` 为 0 / 0 / 空 map / 空 routed。
  - 4 ticks：W1 普通买 1000；W2 经小写 GMGN 路由买 600；W3 经大写聚合路由（`AGGREGATOR_ROUTER_ADDRS[1]`）买 200；W1 经路由卖出 250。断言 `totalBuyTokens=1800`、`totalSellTokens=250`、`_walletNetTokens` 顺序 `[W1 750, W2 600, W3 200]`、`_walletRoutedBuyBnb` 顺序 `[W2 0.3, W3 0.1]`（卖出不进 routed、非路由 W1 不入表）、未知 token `None`。
  - 用同一 `SharedEngineFa` 构造真实 `AbstractEngine`（`EngineMode::Virtual`，最小 injected ports），调用 `fa_state_jsval("0xtok")`：断言键序恰为原 5 键（`platform,totalSupply,creatorAddress,currentPriceBnb,symbol`）+ 追加 4 键（`totalBuyTokens,totalSellTokens,_walletNetTokens,_walletRoutedBuyBnb`），标量值、两个 map 的插入序与数值、未知 token 仍为 `JsVal::Undefined`。
- 篡改反证：
  - T-N3a：`rust/crates/richer-engine/src/abstract/buy_path.rs` 临时改错 `totalBuyTokens` 键名 → 新测试**失败**（键序/取值失配），而既有 `factor_aggregator_wallet_state_exposes_tpa_inputs` 仍通过（验证原 T9 盲区已补）；还原后 sha256 `bff96f6b…` 一致。
  - T-N3b：`rust/crates/richer-engine/src/abstract/collector_bridge.rs` 临时将 `SharedEngineFa::wallet_state` 的 `wallet_routed_buy_bnb` 置 `Vec::new()` → 新测试**失败**（routed map 失配）；还原后 sha256 `6346e18e…` 一致。

## 验证记录

- 全量测试：`cargo test --manifest-path rust/Cargo.toml -p richer-analysis -p richer-backtest -p richer-engine -p richer-cli --offline` → **1203 passed / 0 failed / 2 ignored**（140 个 test result 行，exit 0；2 ignored 为既有 `bench_engine_load_rows` / `bench_gzip_stream_memory_shape`；新增 3 个测试、`m2_tpa_active_js_oracle_parity`、`m3_tpa_sell_fixtures_parity` 与全部 `prod_engine_tpa_*`（既有 7 + 新增 1）全绿）。测试用 untracked `config/strategy-packs/trading-standard-v1.json` 临时从主仓复制（未入库），测后删除。
- 警告：`RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --tests -p richer-analysis -p richer-backtest -p richer-engine -p richer-cli --offline` → **exit 0，0 warning**。
- 静态扫描：本次未改任何 Rust 生产源码（`git diff -- 'rust/crates/*/src/**/*.rs'` 为空；临时篡改已还原并与原 sha256 逐字节一致）；无 `unwrap/expect/panic!/unsafe/SystemTime/.round()` 新增；无 Cargo 变更。
- 未改：QA 报告原文、`divergence.json`、生产注册表/策略包、其它既有 fixtures。**不标 Gate 2 / M2-T9 完成**。

## N-4..N-7 状态（留档）

- N-4（oracle legacy 输入手工固定）、N-5（预载串行/内层日志/durationMs/pre-filter）、N-6（注册表 dormant / 未跑 182 / live TPA 缓冲未接线）、N-7（环境 flake）按 QA 报告留档，本次未处理；未改变其结论。
