# QA 独立验收报告：M3 analysis-tools 第二批（buy-point state/run/build-set、strategy deploy/derive/migrate/clone、noconv-tokens）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：首轮 commit `924ee4cb`（`feat(rust-analysis,rust-cli,rust-strategy): M3 tools batch2 (buy-point state/run/build-set, strategy deploy/derive/migrate/clone, noconv)`）；**复验 2 对象**：commit `2bf797e9`（`fix(rust-analysis,rust-cli): tools batch2 QA B1-B3 + index registration (13 files/313 ops)`）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md`（v3；实测 sha256 `128a8a040c166e21883f5b7675b444b47d7ad88f010b229ddc3c02abcde5a741`，与各新 fixture `specSha256` 一致）；语义基线 `093732b3`（tag `rust-migration-base-20261224`）
- 验证快照：首轮 `git archive 924ee4cb | tar -x -C /tmp/qa-m3-b2`；**复验 2 `git archive 2bf797e9 | tar -x -C /tmp/qa-m3-b2-r2`**（全程在 `/tmp` 隔离快照编译/测试/探针；工作树 batch3 未提交 WIP 未触碰；未改代码/spec/fixtures；未 commit；仅修改本报告）
- **当前结论：PASS（复验 2，commit `2bf797e9`；本批交付子集）** —— 首轮阻断 B1–B3 已全部关闭并经独立探针反例复跑确认：state 560 例非抛错差异 0、noconv 12/12 首行一致、build-set 11/11 一致；同时闭合 N2（run 缺 ticks ENOENT 文案）、N6（phaseSplit 空计数）、N8（clone `--mode ''`）、N9 部分（build_set null token/exclude 日志/注释）；fixtures 重录并经 7 个 recorder `--check` 字节一致，`index.json` 已登记 13 文件 / 313 ops / 59 cases；目标三 crate 377 passed / 0 failed / 0 ignored / 0 warning，workspace 回归通过（§6）。首轮记录保留于 §1–§5；残留非阻塞（N1 stack、N3/N4/N5/N7/N8 残余、N10 部分盲区、N11 PM 台账同步、N13 真实 DB 网关）与整体 M3 剩余工具边界不变（§4/§6）。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 编译 / 单测 / 告警 | PASS | `CARGO_BUILD_JOBS=2 cargo test -p richer-cli -p richer-analysis -p richer-strategy --offline`：**376 passed / 0 failed / 0 ignored / 0 warning**（exit 0）；新增 14 个测试函数（`tools_cli5` 2、`tools_cli6` 5、`tools_cli7` 2、`tools_cli8` 2、`buy_point_state_units` 2、`strategy_tools_pure_parity` 1） |
| workspace 回归 | PASS（附注） | `cargo check --workspace --offline` exit 0（仅既有 `richer-config` 未用 `richer-core` manifest 警告）；`cargo test --workspace --offline` exit 0：**1299 passed / 0 failed / 3 ignored**（3 ignored 为既有环境门控 T4G/T4H/T4I 集成测试；仅既有 `richer-config` manifest 警告 1 条，非本批代码） |
| 生产 src 禁用项 / 依赖 / O-15 | PASS | 16 个变更生产 `.rs` 文件无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`Date.now`/`.round()`/`unsafe`；commit 未改任何 `Cargo.toml`/`Cargo.lock`，无新外部依赖/async/网络/EVM；DB 一律 trait 注入 + `Unavailable*` fail-loud 占位 |
| JS 基线 / Recorder / Fixture 元数据 | PASS（index 登记见 N11） | 目标 JS/脚本相对 `093732b3..924ee4cb` diff=0；5 个新 recorder + 2 个旧 recorder `--check` 全 rc=0 字节一致；6 文件 `specSha256`/`sourceSha256` 全匹配；无宿主绝对路径；pack 快照与 JS 导出一致（22 买 / 40 卖 / version 0 / 40 卖腿去抖显式齐全） |
| 零 DB / 网络 / sandbox 完整性 | PASS | 新 sandbox 全部 stub `dbManager`（strategy 另 stub `StrategyLibraryService`）；静态无网络/DB 调用；archive 快照无 `config/.env`、环境无 SUPABASE/JEV 凭据；`--check` 与探针离线完成；未发现残留真实 Supabase 查询 |
| 独立 probe：strategy pure（179 例） | PASS（边界差异见 N3–N5） | 173/179 与 JS 原始 JSON 逐字（含键序）一致；6 处差异=3 处畸形非对象 ws 段（N4）、2 处非法 JSON 错误文案（N3）、1 处 `toString` 原型键（N5） |
| 独立 probe：buy-point state（560 例） | **FAIL（B1）** | 120/120 随机真实 snapshot 全一致；真实零价全窗 snapshot 触发 **B1**（`较 ATH ?` 漏 `%`）；另 3 处 synthetic phaseSplit 空计数（N6）与 32 处非法类型变异 JS TypeError（N7） |
| 独立 probe：noconv（12 例） | **FAIL（B2）** | 8/8 成功路径精确一致（含 d=-100/0/MATCH_MS 边界、wide 2999/3000、时间相同时刻 tie、BUY 大写、failed 剔除）；4 个错误例中 **B2**（多笔未匹配报最后一笔，JS 报第一笔）+ 缺 `Error: ` 前缀/stack（N1） |
| 独立 probe：buy-point run（9 例） | PASS（错误文案/守卫边界见 N2/N8） | 7/9 逐字一致（limit 0/小数/负数/字符串、only 重复+空白、signalInfo 空、token meta 缺失）；缺失 ticks 报错文案差异（N2）；非 dry 未知参数 exit 3 为 spec OQ-1 有意守卫 |
| 独立 probe：build-set（11 例） | **FAIL（B3）** | 8/10 JS 对照逐字一致（cheat 1000 行告警、blockTimeMs、flap 默认 supply、limitExp 满页、address 大写归一、usage 族）；早失败两例缺 stdout 首行（**B3**）；DIV-001 无 `legs` schema 下 Rust 成功（JS 失败），符合签字 |
| strategy CLI / OQ-4 | PASS（少量测试盲区 N10） | fixture 32 cases 的 stdout/stderr/logs/inserted 逐字节一致；pack canonical 键序无关/数组序敏感/不等判定实测通过；22/40 腿形状审计通过；无硬编码腿条件（仅 `idleSecSinceLastSubstantialTick` 检签与错误文案） |
| mine-ladder 无独立 CLI | 合理 | JS `mine-ladder.mjs` 亦为纯导出模块（无 `main`/`process.argv`）；Rust 已有 `richer-cli::mine_ladder` 库 + 6 ops fixture，被 build-set / golden-dog 消费 |
| 验收边界 | 未完成 | 全部 DB 网关仍 `Unavailable*` 占位（无 PostgREST transport）；spec T7 GMGN / T9 case-sync / T11 backtest-token-case / T12 exp-cleanup / T13 daily 等未交付；index/ledger/README/test-matrix 未同步（N11） |

## 1. 验证证据明细

### 1.1 编译、单测、workspace、静态纪律

- 目标 crate 测试：`cd /tmp/qa-m3-b2/rust && CARGO_BUILD_JOBS=2 cargo test -p richer-cli -p richer-analysis -p richer-strategy --offline` → exit 0，**376 passed / 0 failed / 0 ignored / 0 warning**。
  - 新测试：`richer-cli/tests/tools_cli5.rs` 2、`tools_cli6.rs` 5、`tools_cli7.rs` 2、`tools_cli8.rs` 2；`richer-analysis/tests/buy_point_state_units.rs` 2；`richer-strategy/tests/strategy_tools_pure_parity.rs` 1。
  - 既有回归（含 `tools_parity` 3、`buy_point_fixtures_parity` 1、`strategy_fixtures_parity` 3、`t4i_key_closure` 2 等）全过。
- `cargo check --workspace --offline` → exit 0；唯一警告为既有 `richer-config/Cargo.toml:8` `richer-core` unused dependency manifest 警告，非本批文件。
- `cargo test --workspace --offline` → exit 0，**1299 passed / 0 failed / 3 ignored**（160 个 result 块；3 ignored 为既有 T4G/T4H/T4I 环境门控集成测试）；本批 crate 0 新增 warning。
- 二进制冒烟（`target/debug/richer-cli`）：`--help` 列出 `buy-point build-set` / `strategy` / `clone-experiment` / `noconv-tokens`；`buy-point run --set nope`（非 dry）→ stderr `UNSUPPORTED_LIVE_LLM: buy-point run ...` exit 3；`strategy bogus` → exit 2；`status` 输出含新 subcommands（`migrationStage` 仍 `M2-batch2`，N11）。
- 生产 `src` 静态扫描（`git show --name-only 924ee4cb` 的 16 个 `rust/crates/*/src/*.rs`）：禁用项 0 命中。无 `std::time::SystemTime` / `Date.now` / `.round()` / `unsafe`；时间全部经 `Clock` 注入（CLI 壳 `SystemClock`，测试 `FixedClock`）。
- 依赖/O-15：`git diff 924ee4cb^ 924ee4cb --name-only | grep -E 'Cargo\.(toml|lock)'` 为空；无新增外部 crate/异步/网络/EVM/加密依赖；JSON 复用既有 `serde_json`（`preserve_order` 由 `richer-core` 传递启用）与 `richer-strategy::JsVal`。
- JS 基线：`git diff 093732b3 924ee4cb --stat -- scripts/buy-point scripts/deploy-trading-strategy.cjs scripts/deploy-factor-generation-pack.cjs scripts/migrate-sell-debounce-legs.cjs scripts/clone-experiment.cjs scripts/tmp-noconv-tokens.cjs scripts/tmp-round-pnl.cjs src/market-analysis/buy-point-state-builder.js src/market-analysis/buy-point-snapshot.js src/market-analysis/buy-point-result-mapper.js src/market-analysis/factor-pre-buy-check.js src/strategies/StrategyEngine.js src/trading-engine/core/stall-sell-leg.js src/trading-engine/core/GmgnPreBuyService.js src/market-analysis/point-type-router.js src/market-analysis/sell-point-type-router.js src/market-analysis/module-registry.js src/web/services/StrategyLibraryService.js` 输出为空（diff=0）；commit 文件仅 `config/`、`rust/`、`scripts/rust-parity/`。

### 1.2 Fixtures / Recorder / 元数据 / OQ-4 快照

在 `/tmp/qa-m3-b2` 以 `TZ=UTC` 运行（recorder 子进程 temp root 需要可解析 `dotenv`/`@supabase/supabase-js` 等模块；`/private/tmp/qa-rec-deps` 仅含 ethers，最初 noconv/strategy-cli 报 `Cannot find module 'dotenv'`；将快照 `node_modules` 只读 symlink 到工作树完整 `node_modules` 后全部 rc=0，见 N12）：

| 命令 | 结果 |
|---|---|
| `m3-tools-batch2-fixtures.cjs --check` | rc=0 `OK --check：buy_point_state.json（14 ops）+ buy_point_run.json（5 cases）+ buy_point_build_set.json（8 cases）字节一致` |
| `m3-tools-strategy-fixtures.cjs --check` | rc=0 `OK --check：strategy_tools_pure.json 字节一致（60 ops）` |
| `m3-tools-strategy-cli-fixtures.cjs --check` | rc=0 `OK --check：strategy_tools_cli.json 字节一致（32 cases）` |
| `m3-tools-noconv-fixtures.cjs --check` | rc=0 `OK --check：noconv_tokens.json 字节一致（3 cases）` |
| `m3-tools-pack-snapshot.cjs --check` | rc=0 `OK --check：config/strategy-packs/trading-standard-v1.json 字节一致` |
| `record-m3-tools-fixtures.cjs --check`（旧） | rc=0 `OK --check：6 op fixtures + 6 CLI cases + index 字节一致（234 ops / 234 expectIds / 7 files）` |
| `record-m3-tools-cli-fixtures.cjs --check`（旧） | rc=0 cross-path + direct 双 OK（6 cases） |

新 fixtures 元数据（快照文件与 git blob 一致；`--check` 后未改写）：

| fixture | 形态 | 数量 | bytes | sha256（前 16） | `specSha256` | `sourceSha256` |
|---|---|---:|---:|---|---|---|
| `buy_point_state.json` | ops | 14 | 880,874 | `ba6581eff28ab81c` | 匹配 | `buy-point-state-builder.js` 匹配 |
| `buy_point_run.json` | cases | 5 | 101,041 | `f7eb7341edb166bb` | 匹配 | `run.mjs` / `lib.mjs` / `buy-point-state-builder.js` 匹配 |
| `buy_point_build_set.json` | cases | 8 | 231,516 | `3439f0503f3e4b5f` | 匹配 | `build-set.mjs` / `lib.mjs` / `mine-ladder.mjs` 匹配 |
| `strategy_tools_pure.json` | ops | 60 | 61,206 | `930505561d91d439` | 匹配 | `clone-experiment.cjs` / `migrate-sell-debounce-legs.cjs` / `deploy-factor-generation-pack.cjs` 匹配 |
| `strategy_tools_cli.json` | cases | 32 | 305,370 | `baa790dfdbff7fea` | 匹配 | 上述 3 + `deploy-trading-strategy.cjs` 匹配 |
| `noconv_tokens.json` | cases | 3 | 32,626 | `14248b525f39070b` | 匹配 | `tmp-noconv-tokens.cjs` / `tmp-round-pnl.cjs` 匹配 |

- 合计 6 文件 / 1,612,633 bytes / 74 ops（expectId 唯一）/ 48 cases；`nodeVersion=v23.4.0`；`baselineCommit=093732b3`；`fixtureId` 齐全。
- 宿主路径扫描（`/Users/`、`/home/`、`/private/tmp`、`/var/folders`、`/tmp/`、`qa-m3-b2`、`qa-run-`、`nc-oracle`、`bp-bs-oracle`）：6 文件 0 命中。
- OQ-4 快照 `config/strategy-packs/trading-standard-v1.json`：181,848 bytes / sha256 `d7e58d8d5b6b43ba...`；顶层 `['schemaVersion','name','description','version','definition']`（1 / `trading-standard-v1` / JS `ENTRY_DESC` / 0 审计值）；`definition` 顶层键 `['buyLegs','sellLegs','modules']`，买 22 腿（priority 20,22,23,26,27,29,31,32,21,24,25,33,34,28,35,36,37,38,39,40,30,41）、卖 40 腿（`stallStop` … `highProfitNoBackingExit`），`modules={factorCheck:'v1', cheatCheck:'v2', actFrontGate:'v2', buyPointCheck:'v2', pointType:'v1'}`；40 卖腿均有显式 `bypassDebounce:true` 或 `sellDebounce` 对象。Rust 侧无硬编码腿条件/`ENTRY_DESC`（仅 `idleSecSinceLastSubstantialTick` 检签及错误文案）。
- `rust/fixtures/analysis/tools/index.json` 仍为旧 **7 files / 234 ops / 234 expectIds / 6 CLI cases**（`generatedBy record-m3-tools-fixtures.cjs`），未登记新 6 文件；`docs/rust-migration/fixture-index.json` 无 `rust/fixtures/analysis/tools` 目录与 qaStatus；`ledger.json`/`README.md`/`test-matrix.json` 仍标 analysis-tools pending（非阻塞，N11；见 §3）。
- `divergence.json` 已含 `DIV-M3-TOOLS-001`（build-set ladder 读 v2 `definition.buyLegs`）与 `DIV-M3-TOOLS-002`（golden-dog/scan 批≤100+分页），状态 `accepted-lead (2026-12-24, commit ce54a2c8)`。

### 1.3 零 DB / 网络与 sandbox 核查（含"早期真实 Supabase 查询"确认）

- 当前 5 个新 recorder/sandbox 静态扫描（`supabase|fetch\(|https?\.|createClient|getClient`）：仅 4 个 sandbox 中出现对 `dbManager.getClient()` 的**显式 stub 返回**（build-set / strategy / noconv；run sandbox 只冻结 Date）；无真实 Supabase/fetch/HTTP 调用。
- `m3-tools-strategy-sandbox.cjs:152` 在安装 `Module._load` hook 之前 `require` 真实 `StrategyLibraryService.js`：该文件顶层无 `dbManager` require（唯一 `require('../../services/dbManager')` 在方法内 lazy 行 329），且 sandbox 已用 `FakeStrategyLibraryService` 覆盖 list/getById/create/update；只调用其 `validatePack` 纯导出，不触 DB/网络。
- `tmp-noconv-tokens.cjs` 顶层 `dotenv.config()` 未被 noconv sandbox stub（会读取本地 `config/.env`，若存在），但 `dbManager` 被 stub 为空内存表，仍零 DB/网络；建议后续 sandbox 一并 stub `dotenv` 以彻底隔离环境文件。
- archive 快照无 `config/.env`；进程环境无 `SUPABASE_URL/SERVICE_KEY/ANON_KEY`、`TYPESAFE_API_KEY`（结果均为 0 命中）；所有 recorder `--check` 与独立探针均在该环境完成，未发生 DB/网络访问；无残留"recorder 早期真实 Supabase 查询"路径。

### 1.4 独立 JS↔Rust 探针（不依赖研发 harness）

方法：直接 `require` 真实 JS 模块（`clone-experiment.cjs`、`migrate-sell-debounce-legs.cjs`、`deploy-factor-generation-pack.cjs`、`buy-point-state-builder.js`、`buy-point-snapshot.js`）产期望；Rust 侧临时测试（仅置于 `/tmp` 快照，验证后已移出快照，不进仓库）直接调用公开 API/带自写 fake gateway 的 `run_buy_point`/`build_set`/`run_noconv_tokens`；比较采用原始 JSON 字符串逐字（比 `compare_json` 的键序无关+1e-9 容差更严）。CLI oracle 使用既有零 DB sandbox preload（JS 真实脚本）。

#### 1.4.1 strategy pure（179 例：migrate 27+11+1 / clone 105 / derive 22）

- **173 例完全一致**（原始 JSON 含键序）。覆盖：`migrateSellLeg` 非对象腿（null/array/number/string）、`sellDebounce` array/string/bool/number、`debounceMs` `0/'0'/null/''/false/[0]`、部分补齐、未知键、负值/非数值、bypass 非 true、key 顺序；`migratePackSellLegs` 非数组/原语元素/全冲突/全非法/id=0/priority null；`clone` 全部 10 函数 + 2 常量（`applyPointTypes` default/空/重复/未知/漏 normal/保留 quota=0/null/忽略其他键；`applyPointTypeQuota` 多键正反序/0/1/1.1/负数/字符串值/空对象/null/数组/坏 JSON/无 active；`applySellPointTypes` 保留 policy/空段删段；`applySellPointTypePolicy` 多键正反序/嵌套多键/已有段覆盖/未知类型/坏维度/坏值；`applyPerCardBnb` `'0.1'/0.1/'0.10'/'1e-3'/'0x10'/'abc'/''/'  '/0/负/Infinity/true/false/[0.2]/[0.2,0.3]/{}/null/undefined`；`applyGmgnPreBuy` 平台段/回测拒/大小写/既有合并；`convertMode` 全模式链/缺钱包 flap/gang/非对象段；`stripPackOwnedKeys`/`ensureLiveStandardSections` 嵌套 merge/显式 false 保留/零值；`deriveFactorPack` v1/v2、only 子集/空数组、already/kept、空/缺失/null modules、非法键/模块形状/源包类型）。
- 6 处差异（均非正常配置路径）：
  1. `ensureLiveStandardSections` / `convertMode` / `applyGmgnPreBuy`：当 `cfg[sec]` 为数组或字符串（畸形配置）时 JS 保持原值（对 primitive 赋值静默失败但照打 changes 日志），Rust 归一为 object（N4）。
  2. `applySellPointTypePolicy` 非法 JSON 错误文案：V8 `Expected property name...` vs serde_json `key must be a string...`（前缀相同；N3）。
  3. `deriveFactorPack(..., targetKey:'toString')`：JS `in` 命中对象原型链并接受（把 modules 改为 `"toString"`），Rust 按 spec §2.10.2 拒绝（N5）。

#### 1.4.2 buy-point state（560 例：159 初始 + 401 变异）

- 初始 159 例：39 个手写边界 snapshot（空/minimal/dtBase/cheatBurst 变体/负数与 0/phaseSplit 各分支/dumpBlock·dump2Block/famousTraces null·空·多行/各项 null 组合/305 ticks/45 wallets/ASCII 硬帽/emoji 边界）+ 120 个随机真实 snapshot（`buildBuyPointSnapshot` 构造：随机 1–260 tick、dust/outlier/router/null sender/同块/乱序、symbol/name emoji·空·50 字、meta 缺失/quoteToken、signalInfo/cheatBurst/famousRoster 随机）。**120/120 随机真实 snapshot 原始 JSON 逐字一致**；39 手写中 2 处差异（`snap_phase_dust_sell_only` synthetic phaseSplit 空计数 N6；`snap_cheat_derived` priceArc ath=0 B1）。
- 真实 builder 零价全窗验证：`buildBuyPointSnapshot([row(price=0,outlier=false)...], meta, {anchorTickCount:2})` → `cheatDerived.priceArc = {first:0,ath:0,athDt:0,last:0}`；JS state 行 `...→ 末 0.00e+0（较 ATH ?%）`，Rust `...（较 ATH ?）`（**B1**）。
- 401 变异例：在含 phaseSplit/dump/famous 等的真实 snapshot 上随机置 null/0/''/12.34/删键（400）+ 零价真实 snapshot（1）。差异 36：1 处真实零价（priceArc，B1）+ 3 处 phaseSplit 三计数字段 null/undefined 渲染（N6）+ 32 处把数值字段改成字符串导致 JS `toFixed is not a function` 抛错而 Rust 宽松转数（N7，畸形 snapshot，非 builder 产物）。除上述外全部一致。

#### 1.4.3 noconv-tokens（12 例）

- 成功路径 8/8 逐字一致（stdout + exit 0）：`d=-100` 恰界允许、`d=-101` 拒、`d=0`、`d=MATCH_MS` 与 `+1`、wideMatched 2999/3000 边界、同 ms 多信号 `firstAt` 稳定 + 多类型、`sym=null→''`、`trade_direction` `BUY` 大写/`null`/failed 不计、多实验 + 空实验、无参数 exit0。
- 错误路径 4 例：
  - **B2**：`two_unmatched_buys`（同 token 两笔成功买 10s/20s、无信号、`MATCH_MS=1000`）：JS 首行 `TOKENS_FATAL Error: 买信号未匹配：0xaa… 2026-01-01T00:00:10.000Z（该票已执行 BUY 信号 无）`；Rust `TOKENS_FATAL 买信号未匹配：0xaa… 2026-01-01T00:00:20.000Z（…）`（报最后一笔）。
  - 其余 3 例（`match_then_unmatched`、`d_minus101`、`d_match_plus1`）只有 `Error: ` 前缀与 JS stack 缺失（N1），消息主体/exit1 一致。

#### 1.4.4 buy-point run --dry（9 例）

- 7/9 逐字一致（stdout/stderr/exit/archive 文件字节）：`--limit 0`、`1.5`、`-1`、`abc`（均忽略）、`--only " BP-T001 , BP-T001 "`、`signalInfo:{}`（策略=undefined 文案）、`tokens` 缺 meta 退化 `{address}`。
- 差异：`run_missing_ticks`（ticksFile 不存在）→ JS `❌ 异常: ENOENT: no such file or directory, open '<ROOT>/...json'`，archive `error` 同文；Rust `❌ 异常: No such file or directory (os error 2)`（N2）。`run_unknown_arg_nondry`（非 dry + 未知参数）JS exit2 `未知参数`，Rust 顶层 LLM 守卫先判 exit3（spec §1.2 有意行为，非缺陷；dev 单测同锁）。
- 另：`--limit --dry` 被 parseArgs 消费为 limit 值时 JS `dry=false` 走非 dry，Rust 外层 raw-args 守卫仍见 `--dry` 走 dry 路径（N8 畸形参数）。

#### 1.4.5 buy-point build-set（11 例，自写 fake gateway + JS sandbox oracle）

- 8/10 对照逐字一致（stdout/stderr/exit/files 全字节）：`--dedupe-sec 1.5` / `--live-exp-count 0` / `--horizon-min abc` / `--source --legs-lib` 等 usage exit2；token_address 大写经 lowercase 归一后成功；`cheat_detection` 1000 行触发 `⚠ cheat_detection 批 0 满 1000 行帽` 并正确取最新 `unhealthy` 剔除；`payload.blockTimeMs` 数值/ISO + flap 默认 1e9 supply 的 `tokens`/set 文件字节；`--limit-exp 500` 拉满 1000 行页 fail-loud exit1；`--keep-cheat`/`--exclude-legs`/`--tick-time-from-meta`/ladder 等 8 个 recorder fixture 亦字节一致（含 hint>行数告警回退）。
- **B3**：`bs_no_live_exps` 与 `bs_missing_exps_order` 的 stdout：JS 首行 `构建买入点位测试集: s（源=trades / 去重窗 0s / ticks 窗盖至最晚点位+15min / 前向 horizon 60,300,900s / ladder 挖掘=none）`，Rust stdout 为空（stderr/exit2 一致）。
- `bs_ladder_v2_cols_js_fail`（schema 仅 `id,name,version,definition`、无 `legs` 列）：JS 按基线行为查 `legs` 报 `column strategy_library.legs does not exist` exit1；Rust 成功读取 `definition.buyLegs` exit0 且调用 `strategy_library:signal-source-ladder-v1`（DIV-M3-TOOLS-001 生效）。

#### 1.4.6 strategy CLI / OQ-4 / canonical

- `strategy_tools_cli.json` 32 cases（migrate 8 / derive 9 / deploy 4 / clone 11；含 dry/commit create/skip/update、backup 文件、inserted-experiments、live executor/reuse-wallet CONFIG_JSON、pointTypes/quota/sellPolicy/perCard、case collection、legacy pack 转换、--no-gates、help/usage）Rust 测试逐字节比对 stdout/stderr/logs/inserted，全绿；recorder `--check` 确认 fixture 与当前 JS 字节一致（传递闭合 JS↔Rust）。
- 独立 canonical 测试：读取真实 pack 快照，逆序所有对象键 → `definitions_equal` true；追加键 / 交换 sellLegs 数组顺序 → false；22/40 腿断言通过。
- 未独立模拟 409 冲突（dev FakeRepo 亦无该用例）：源码 `deploy_pack`/`derive_pack`/`migrate_debounce` 对 `repo.update` 错误 `?` 传播为 `FATAL …` exit1，与 JS `svc.update` 抛错一致（N10 覆盖盲区）。

### 1.5 源码审查要点

- **强项**：JS→Rust 逐字文案/键序（`JsVal` 有序对象 + `preserve_order`）；`tools_json` 的 `pretty_stringify(_indent)` 与 `compact_stringify` 正确处理 undefined 省略/数组 null/数字；`state_builder` 120 随机真实 snapshot 原始 JSON 全一致（含 UTF-16 长度/切片、硬帽、famous/cheatBurst/signalInfo、20 桶价格、首 50 末 250 ticks、top40 wallets、近 120s 聚合）；`canonical_json` UTF-16 键排序与数组序敏感；`atomic_json` tmp+rename 与 JS 一致（失败时残留 tmp、已写 ticks 文件保留、set 不写），migrate 先写备份再逐包 update；`strategy_library.rs` 仅 trait + 比较助手，不重写 `validate_pack`；`mine-ladder` 复用既有实现；所有 CLI DB 入口 fail-loud 占位，无隐藏兜底/静默空结果。
- **错误路径**：错误消息首行/前缀/stack 与 JS 存在系统性差别（N1）及具体函数差异（N2/N3）；`buy_point_run` 非 dry 守卫抢占参数错误（spec 有意，N8）。
- **类型/缺失域**：Rust 对 snapshot 非数值字段、非对象 `ws` 段等采取宽松归一，JS 多数抛 TypeError 或静默不生效（N4/N7）；正常 builder/DB 产物不出现，但严格 Value 域对拍不一致。
- **测试质量**：oracle 类测试为字节级强断言（`tools_cli5/6/7/8`、`buy_point_state_units` fixture、`strategy_tools_pure_parity`）；但存在盲区/弱断言：`tools_cli6.rs:499-524` DIV-001 测试的 `schema_val()` 仍含 `legs` 列、row 缺 legs、只断言 exit0（若误查 legs 返回 null→0 腿也会过；fixture `bs_signals_ladder_dedupe` 同时给 `legs` 与 `definition` 同值亦不能证明列选择）；`tools_cli8.rs:166` 以 `starts_with("TOKENS_FATAL 买信号未匹配…")` 锁定了 Rust 缺失 `Error: ` 前缀的形态且仅单笔未匹配掩盖 B2；`compare_json` 键序无关+浮点容差，独立原始 JSON 探针承担更严核对（详见 N10）。

## 2. Blocking（首轮 `924ee4cb`；复验 2 `2bf797e9` 已全部闭合，见 §6）

### B1. `buy-point state` 的 `priceArc` 回撤在 `ath <= 0` 时漏 `%`（真实 snapshot 可达）

- **位置**：`rust/crates/richer-analysis/src/buy_point/state_builder.rs:902-916`（`drawdown` 仅在 `ath > 0` 分支含 `%`，模板 `"…（较 ATH {}）"` 不再补 `%`）。
- **JS 事实**（`src/market-analysis/buy-point-state-builder.js:281-282`）：`const drawdown = d.priceArc.ath > 0 ? ((d.priceArc.last / d.priceArc.ath - 1) * 100).toFixed(1) : '?';` 随后 `` `…（较 ATH ${drawdown}%）` `` —— `%` 恒在插值外。
- **最小反例（真实 builder 产物）**：两笔 `price_bnb=0`、`price_outlier=false` 的 tick 经 `buildBuyPointSnapshot` → `snapshot.cheatDerived.priceArc = {first:0,ath:0,athDt:0,last:0}`（`cheat-snapshot.js:2026-2032` 只滤 outlier/null，0 价可入；`buy-point-snapshot.js:200` 透传）。

| 侧 | `state` 对应行 |
|---|---|
| JS | `价格拱(全窗可靠价): 首 0.00e+0 → ATH 0.00e+0（t+0s）→ 末 0.00e+0（较 ATH ?%）` |
| Rust 实测 | `价格拱(全窗可靠价): 首 0.00e+0 → ATH 0.00e+0（t+0s）→ 末 0.00e+0（较 ATH ?）` |

- **spec/JS 依据**：spec §2.2.4/§6.1/§4「stdout/state 逐字」与 JS 行 282；`state` 是 Jev 输入文本，须逐字对拍。`state_cheat_derived`/`zero_price_real` 及变异 `mut_258` 均复现（`ath` 为 0/null/undefined/NaN 都走该分支）。
- **修复**：模板改为 `（较 ATH {}%）`（非正 ath 时 `drawdown="?"`），或非正分支返回 `"?%"`；补零价 snapshot unit/fixture（`state` 含 `较 ATH ?%`）。

### B2. `noconv-tokens` 多笔未匹配买入时报告最后一笔而非第一笔（错误语义错位）

- **位置**：`rust/crates/richer-cli/src/noconv_tokens.rs:223-266`（`attribute_rounds` 回调返回 `None` 后继续扫描后续买，`*err_slot.borrow_mut() = Some(...)` 被后续未匹配覆盖）。
- **JS 事实**（`scripts/tmp-noconv-tokens.cjs:62`）：匹配回调在首个未匹配买处 `throw new Error(\`买信号未匹配：${a} ${buy.created_at}（该票已执行 BUY 信号 ...）\`)`，立即中止并报告**第一笔**。
- **最小反例**：实验 `E1`、token `0xaa…aa` 两笔成功买（`created_at` 10s / 20s），`strategy_signals` 为空，`MATCH_MS=1000`。

| 侧 | stderr 首行 |
|---|---|
| JS | `TOKENS_FATAL Error: 买信号未匹配：0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2026-01-01T00:00:10.000Z（该票已执行 BUY 信号 无）` |
| Rust 实测 | `TOKENS_FATAL 买信号未匹配：0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2026-01-01T00:00:20.000Z（该票已执行 BUY 信号 无）` |

- **spec/JS 依据**：spec §2.8.2「无匹配 → throw `买信号未匹配：addr created_at（该票已执行 BUY 信号 ...）`；异常 stderr `TOKENS_FATAL <stack>` exit 1」与 JS 行 62/79；exit 码与 token 正确但定位到错误买点。`tools_cli8` 单测仅有一笔未匹配，未覆盖。
- **修复**：`err_slot` 仅在为空时写入（或回调一旦已出错立即短路/中止 FTL 流程），保证首个未匹配买被报告；补两笔未匹配用例（并顺带对齐 `Error: ` 前缀，见 N1）。

### B3. `buy-point build-set` 早失败（无 live 实验 / 显式实验不存在 / experiments 查询失败）缺 stdout 首行

- **位置**：`rust/crates/richer-cli/src/buy_point_build_set.rs:906` 先 `load_experiments()?`，首行日志在 `912-926` 才 push；JS `scripts/buy-point/build-set.mjs:321` 先 `console.log(构建买入点位测试集: ...)`，`323` 才 `await loadLiveExperiments(...)`。
- **最小反例**：
  1) experiments 表仅 virtual 记录：`--name s --legs-lib none` → exit 2、stderr `无 live 实验（--exps 显式指定）`；
  2) `--name s --exps e2,e1,z1,z2 --legs-lib none`（z1/z2 不存在）→ exit 2、stderr `实验不存在: z1,z2`；
  3) experiments 查询错误（gateway Err）→ exit 1 `❌ Error: experiments 查询失败: ...`。

| 侧 | stdout |
|---|---|
| JS | 首行 `构建买入点位测试集: s（源=trades / 去重窗 0s / ticks 窗盖至最晚点位+15min / 前向 horizon 60,300,900s / ladder 挖掘=none）` |
| Rust 实测 | 空串（首个 `push` 在 `load_experiments` 之后） |

- **spec/JS 依据**：spec §4/§6「CLI 协议测试：stdout 关键行逐字比对」与 JS 行 321/323；`parseArgs` 用法错误（缺 name/非法 source/horizon/未知参数）在两边均先于首行退出，fixture 8 例只覆盖 usage 未覆盖早失败，故漏检。
- **修复**：在 `run_flow` 最前（`parse_args` 通过后、`load_experiments` 前）输出首行并记录 `built_at` 可保持原时序（`builtAt` 仅落文件，可在加载后取）；补单测/fixture 断言两例早失败 stdout 首行。

## 3. 非阻塞遗留（首轮 `924ee4cb` 清单；复验 2 闭合/残留状态见 §6.5）

| 编号 | 遗留 | 最小反例 / 证据 | 建议 |
|---|---|---|---|
| N1 | 新 CLI 错误路径缺 JS `Error: ` 前缀与 stack（JS `FATAL Error: msg\n at…` / `TOKENS_FATAL Error: …` / `❌ Error: …`；Rust `FATAL msg` / `TOKENS_FATAL msg` / `❌ msg`） | `tools_cli8` 其他 3 个错误例；`build_set`/`clone`/`strategy` top-catch | 至少对齐首行 `Error: ` 前缀；stack 差异按既有 N5/N7 惯例登记 |
| N2 | `buy-point run` 缺 ticks 文件错误文案不同：JS `ENOENT: no such file or directory, open '<path>'`（stderr 与 archive `error`），Rust `No such file or directory (os error 2)` | `run_missing_ticks` 探针；另 set JSON 语法错 V8 vs serde 文案同类 | 归一缺失文件/解析错误首行或登记 error-path divergence |
| N3 | `clone.applySellPointTypePolicy` 非法 JSON 错误文案：V8 `Expected property name or '}' in JSON at position 1 (line 1 column 2)` / `Unexpected token 'x', "x" is not valid JSON` vs serde_json `key must be a string at line 1 column 2` / `expected value at line 1 column 1` | 独立探针 `c_pol_bad_json`/`c_pol_bad_json2`（前缀 `--sell-policy 须为 JSON 对象 …：` 两边一致，仅后缀不同） | fix 消息或登记（spec 只要求 throw） |
| N4 | 畸形非对象 `ws` 段（数组/字符串）行为差异：JS `ensureLiveStandardSections`/`convertMode`/`applyGmgnPreBuy` 保留原值（对 primitive 赋值静默失效但照写 changes），Rust 归一为 object | 探针 `c_els_sec_array`、`c_mode_bt_live_sec_nonobj`、`c_gm_on_gang_nonsec` | 非法配置输入；可在 clone 入口校验 `ws` 段须对象 fail-fast，或登记 quirk |
| N5 | `deriveFactorPack` targetKey 原型链键：JS `targetKey in TARGET_DEFAULT_NAMES` 接受 `toString`/`constructor`/`__proto__` 等并写入非法模块键；Rust 按 spec §2.10.2 拒绝 | 探针 `d_bad_target_str`（JS 返回 `modules:{cheatCheck:"toString",…}`；Rust throw `--to 仅支持 v1（Jev 代）/ v2（因子代）`） | Rust 更安全且符合 spec；建议在 spec/divergence 注明 JS 原型 quirk 不复刻 |
| N6 | `state_builder` phaseSplit 三计数 `preBuyN/postBuyN/postSellN`：JS 原始模板（null/undefined 渲染 `null`/`undefined`），Rust `nn_or_q` 渲染 `?` | `snap_phase_dust_sell_only`、`mut_264`、`mut_349`（真实 builder 恒为数字，仅手写/异常 snapshot 触发） | 按 JS 改为 `js_to_string`（去 `nn_or_q`）即可零风险对齐 |
| N7 | `state_builder` 对畸形类型宽松转数（32 变异例：数值字段为字符串时 JS 抛 `toFixed is not a function`，Rust 继续产 state）；缺数组 JS 抛 `length` TypeError，Rust 当空 | 变异探针 `mut_9` 等 32 例 | 非 builder 产物；可按需要 fail-loud 或登记 Value 域差异 |
| N8 | CLI 参数边角：`clone --mode ''` JS falsy 继承基底，Rust 判非 live/virtual FATAL；`buy-point run --limit --dry` Rust raw-args 守卫走 dry 而 JS parse `dry=false`；非 dry 未知参数 JS exit2/Rust exit3（后者为 spec OQ-1 有意） | 源码/探针 | `--mode ''` 与 raw `--dry` 守卫可对齐 parse 结果；非 dry 守卫保留并在 spec 注明 |
| N9 | 小差异：`build_set` cheat 行 `token_address=null` 时 JS `String(null\|\|'')=''` 跳过、Rust `js_to_string()='null'` 可能收录；`--exclude-legs` 重复腿日志未 dedupe（JS Set）；deploy 快照未校验 `schemaVersion`；`strategy` 未知子命令文案 `Some("bogus")`；`buy_point.rs:1-6` 顶部注释仍写 run/build-set NOT implemented；`state` 硬截断/`shortWallet` 命中代理对中点时 UTF-16 孤立代理→U+FFFD（DIV-M3-002 同类） | 源码审阅 + 探针 | 低风险；顺手修正注释/文案，其余登记 |
| N10 | 测试盲区/弱断言：`tools_cli6:499-524` DIV-001 断言弱（schema 含 legs、row 缺 legs、仅 exit0；fixture 同时含 legs+definition）；`tools_cli8:166` 锁定无 `Error: ` 前缀且单笔未匹配；缺 B1–B3、N2/N3/N4/N6、409、`--pack-file` 有效更新、`--gmgn-prebuy` CLI、noconv 分页上限等用例；`compare_json` 键序无关+容差（独立 raw 探针补强） | 见 §1.5 | 补上述回归并在 DIV-001 断言 schema 不含 `legs` 且 `buyLegs` 真正触发（如 set counts/ladderByLeg） |
| N11 | 文档/台账/index 未同步（沿用此前 N11）：`rust/fixtures/analysis/tools/index.json` 仍 7 文件/234 ops/6 cases（缺新 6 文件 74 ops + 48 cases）；`docs/rust-migration/fixture-index.json` 无 `analysis/tools`；`ledger.json`/`README.md`/`test-matrix.json` 仍 analysis-tools pending；`status.migrationStage` 仍 `M2-batch2` | §1.2 实读 | PM 同步登记；DIV-001/002 已在 divergence.json ✓ |
| N12 | Recorder 运行环境依赖：temp sandbox 硬链/符号链接 `ROOT/node_modules`；`noconv` 脚本 require `dotenv`、strategy sandbox require 真实 `StrategyLibraryService.js`，仅 `NODE_PATH=/private/tmp/qa-rec-deps/node_modules`（只有 ethers）时两者 `--check` 报 `MODULE_NOT_FOUND: dotenv`；使用完整 `node_modules` 后全 rc=0 | 本次首轮 `--check` 日志 | 文档注明 QA/CI 需完整依赖（或补 `dotenv` 等最小集）；非 recorder 缺陷 |
| N13 | DB 网关仍全部 `Unavailable*` 占位（`UnavailableBuildSetGateway`/`UnavailableCloneGateway`/`UnavailableStrategyLibraryRepo`/`UnavailableNoconvGateway`），真实 PostgREST transport 未接；二进制只能跑纯/文件路径（`run --dry`、`deploy --pack-file` 校验前、无 DB 前的用法/错误） | 源码 `*.rs`；二进制冒烟 | 按整体 M3/后续切片接线；本批按注入 traits/fake 验收范围 |

## 4. 验收边界（本批未做 / 整体 M3 剩余 / 红线）

- **本批已交付**：`T2` 的 `buy-point state builder`（14 ops）、`run --dry`（5 cases；非 dry → `UNSUPPORTED_LIVE_LLM` exit 3）、`build-set`（8 cases + DIV-001 逻辑）；`T10` 的 `strategy deploy`（OQ-4 外置 `config/strategy-packs/trading-standard-v1.json`，22/40 腿）、`derive-pack`、`migrate-debounce`、`clone-experiment`；`T8` 的 `noconv-tokens`（3 cases）。`mine-ladder` 作为既有库（6 ops）无独立 CLI 合理（JS 同为纯导出、无 main；被 build-set/golden-dog 调用）。
- **整体 M3 spec 未交付**：`T7` gmgn-wallet-profiles / gmgn-token-forensics（OQ-2 client）；`T9` sync-case-collection（`case_collection` 共享核心）；`T11` backtest-token-case；`T12` exp-cleanup + 旧四步；`T13` daily/名单维护（scan-copy-trade-clusters / build-sybil-clusters / build-machine-wallets-roster / run-daily 编排，OQ-7）；`T15` backfill-token-creates 归 M4。上述不在本批 commit 范围，**不构成对本批实现本身的扣分，但整体 M3 / Gate 3 仍未完成**。
- **网关/整合缺口**：本批全部 DB 依赖以 trait + fake 测试（零 DB/零网络）验证，CLI 二进制内无真实 PostgREST/DB transport（N13）；spec §4/§6 要求的「fake PostgREST 验证查询形状/列名/批大小」在 build-set/build-set-signals 仅以 FakeBsGw 方法调用记录与 trait 文档锁定，未来接真实 transport 时需复核列名/分页/批大小（25/100/1000/4000/2001 等）。
- **红线复核**：全程 `/tmp` 快照；未连真实 DB/网络（无 `.env`/无凭据；sandbox 全 fake）；未删/改实验、未跑重实验；未改 JS/Rust 源码/spec/fixtures；未 commit；工作树仅新增本报告。`DIV-M3-TOOLS-001/002` 已在 `divergence.json`；`add`/non-dry 等 Jev 入口按 OQ-1 exit3。
- **workspace 回归**：`cargo check --workspace --offline` PASS；`cargo test --workspace --offline` **1299 passed / 0 failed / 3 ignored** exit0（仅既有 `richer-config` manifest 警告）。

## 5. 首轮结论与后续（历史；已由 §6 复验 2 更新为 PASS）

- **本批已交付子集（commit `924ee4cb`）：FAIL** —— B1–B3 为独立探针确认的逐字对拍阻断（B1 影响真实零价窗 snapshot 的 Jev state 文本；B2 错误消息定位到错误买点；B3 早失败缺 stdout 协议首行）。主流程实现质量高：fixture/recorder 字节一致、120 随机真实 state、179 pure 边界、noconv 成功路径、run/build-set 主流路径与 32 strategy CLI case 均通过；修复面很小且明确。
- **最小闭合清单（建议一次提交）**：
  1. B1：`state_builder.rs` priceArc `%` 移到分支外（`（较 ATH {}%）`），补零价真实 snapshot 用例。
  2. B2：`noconv_tokens.rs` 保留首个未匹配错误（不覆盖），补两笔未匹配用例；顺带对齐 `Error: ` 前缀（N1）。
  3. B3：`buy_point_build_set.rs` 首行日志移到 `load_experiments()` 之前，补早失败 stdout 断言。
  4. 建议顺手：N6（phaseSplit 三计数 `js_to_string`）、N10 弱断言/盲区补测、N11 PM 同步 index/ledger/fixture-index/test-matrix/README、N9 注释/文案。
  5. 若上述闭合且全量回归/fixture `--check` 复跑通过，本批可转 **PASS（交付子集）**；整体 M3 仍按 §4 剩余清单推进。

## 6. 复验 2（commit `2bf797e9`；B1–B3 修复 + index 登记）

- **复验对象**：commit `2bf797e943b31b84990db09c2a78724dd13c736e`（`fix(rust-analysis,rust-cli): tools batch2 QA B1-B3 + index registration (13 files/313 ops)`；22 files / +6813 −70；父 `7f4b7280`）。
- **验证快照**：`git archive 2bf797e9 | tar -x -C /tmp/qa-m3-b2-r2`（工作树 batch3 未提交 WIP（exp_cleanup/backtest_token_case/roster/lib.rs 等）未触碰；只在 `/tmp/qa-m3-b2-r2` 编译/测试/探针；仅修改本报告；未 commit）。
- **结论：PASS（复验 2，commit `2bf797e9`；本批交付子集）** —— B1–B3 全部闭合；N2/N6/N8（clone）与 N9 部分同步闭合；fixtures 重录 + `index.json` 登记 + 7 个 recorder `--check` 字节一致；目标三 crate 377 passed / 0 failed / 0 ignored / 0 warning，workspace 回归通过。残留均为非阻塞（§6.5）与整体 M3 未交付边界（§4/§6.6）。

### 6.1 首轮阻断项 B1–B3 闭合核验

| 项 | 修复（源码） | 新增证据 | 独立探针复跑 | 判定 |
|---|---|---|---|---|
| B1 state priceArc `?%` + phaseSplit nullish | `state_builder.rs` 价格拱模板改 `（较 ATH {}%）`（drawdown 不再自含 `%`，行 900-913）；phaseSplit 三计数改 `js_to_string()`（行 569/573/575） | `buy_point_state.json` 14→**19 ops**：`state_zero_price_arc`（真实零价窗）、`state_arc_ath0_synthetic`、`state_arc_ath_negative`、`state_arc_ath_null`、`state_phase_counts_nullish`；`buy_point_state_units` 断言 19 ops | 独立 state 探针 **560 例**：非抛错差异 **0**（含真实零价 `zero_price_real`、`snap_cheat_derived`、`mut_258`、`snap_phase_dust_sell_only`、`mut_264`、`mut_349` 全与 JS 原始 JSON 逐字一致）；仅剩 32 例 invalid-type 变异 JS TypeError（N7，非 builder 产物） | **闭合** |
| B2 noconv 多笔未匹配报首笔 + `Error:` 前缀 | `noconv_tokens.rs:154` `TOKENS_FATAL Error: {}`；行 244-260 仅 `slot.is_none()` 时写入 `err_slot`（保留首笔） | `noconv_tokens.json` 3→**4 cases**：`noconv_two_unmatched_first`（`matchMs:1000`、无信号、期望首行 `TOKENS_FATAL Error: 买信号未匹配：… 2026-01-01T00:00:00.000Z（…无）`，`stderrTruncated:true`）；`tools_cli8` 新增 `noconv_two_unmatched_reports_first_buy_and_error_prefix` 精确整行断言；原用例断言前缀更新为 `TOKENS_FATAL Error:` | 独立 noconv 探针 **12/12** 一致（原 `two_unmatched_buys` 现报 10s 首笔；4 个错误例首行均与 JS 首行逐字；8 成功用例 exact；stack 行仍省略见 N1） | **闭合** |
| B3 build-set 早失败首行日志前移 | `buy_point_build_set.rs`：首行 `构建买入点位测试集: …` 移到 `load_experiments()`（行 927）之前（行 910-925）；补 `exclude_dedup` 日志去重 | `buy_point_build_set.json` 8→**10 cases**：新增 `bs_no_live_exps`、`bs_missing_exps`（期望 exit2 + stdout 首行 + stderr）；`tools_cli6` `build_set_shape_and_error_paths` 增补 experiments 查询错误/缺实验两例首行断言 | 独立 build-set 探针 **11/11** 一致（`bs_no_live_exps`/`bs_missing_exps_order` stdout 首行一致；其余 8 对照 + DIV-001 无 `legs` schema 成功） | **闭合** |

### 6.2 其他同步修复（N2/N6/N8/N9/N10）

- **N2（run 缺 ticks 文案）**：`buy_point_run.rs:201-213` 新增 `node_fs_error`（`NotFound` → `ENOENT: no such file or directory, open '<path>'`；`PermissionDenied` → `EACCES: …`），接入 ticks 读取（行 302）；`buy_point_run.json` 5→**6 cases**（`run_dry_missing_ticks`，recorder 对 stdout/stderr/archive 文件内容统一归一 `<ROOT>`；`tools_cli5` 同步对 stdout/stderr/archive 做 root 归一）→ 独立 run 探针差异由 4→2（均来自同一 `run_unknown_arg_nondry` 故意 OQ-1 守卫，`missing_ticks` 已一致；实际 **8/9 cases** 一致）。
- **N6（phaseSplit 空计数）**：见 B1；独立 probe 的 `snap_phase_dust_sell_only`/`mut_264`/`mut_349` 已零差异。
- **N8（clone `--mode ''`）**：`clone_experiment.rs:229` `arg_of("--mode").filter(|s| !s.is_empty())`；`strategy_tools_cli.json` 32→**33 cases**（`clone_dry_mode_empty`：继承回测基底 + `⚠ 未指定 --mode…` + dry 输出，exit0）→ Rust fixture 测试逐字节通过。
- **N9（部分）**：`buy_point_build_set.rs` cheat 行 `token_address` 空值按 JS `||''` 跳过空串（行 608-615）；`--exclude-legs` 日志按 Set 顺序去重（行 954-960）；`buy_point.rs:1-6` 过期注释更新。残留见 §6.5 N9。
- **N10（测试强化）**：`tools_cli6.rs` DIV-001 测试 schema 已移除 `legs` 列且断言 `counts.ladderByLeg.t1==1` / `pointsBySource.ladder==1`（真正证明读 `definition.buyLegs`）；`tools_cli8` 新增两笔未匹配精确断言；B1/B3/N2/N6/N8 均有 fixture 或单测；`tools_parity.rs` 断言改 `fixtures.len() >= 7` 且仅遍历 4 个旧 pure-lib ops fixture（与改前实际遍历集一致，原有 `total_ops >= 190`/`js_only == 0` 保留，4 文件 212 ops 覆盖未降；index 完整性由 recorder `--check` + QA 元数据校验兜底）。残留盲区见 §6.5 N10。

### 6.3 Fixtures / Recorder / 元数据 / index（复验 2 实测）

7 个 recorder `--check` 全 rc=0（`TZ=UTC`；快照 `node_modules` symlink 完整依赖）：

| 命令 | 结果 |
|---|---|
| `m3-tools-batch2-fixtures.cjs --check` | rc=0 `buy_point_state.json（19 ops）+ buy_point_run.json（6 cases）+ buy_point_build_set.json（10 cases）字节一致` |
| `m3-tools-strategy-fixtures.cjs --check` | rc=0 `strategy_tools_pure.json 字节一致（60 ops）` |
| `m3-tools-strategy-cli-fixtures.cjs --check` | rc=0 `strategy_tools_cli.json 字节一致（33 cases）` |
| `m3-tools-noconv-fixtures.cjs --check` | rc=0 `noconv_tokens.json 字节一致（4 cases）` |
| `m3-tools-pack-snapshot.cjs --check` | rc=0 `config/strategy-packs/trading-standard-v1.json 字节一致`（未变，181,848 bytes / `d7e58d8d…`） |
| `record-m3-tools-fixtures.cjs --check`（含 index 装配） | rc=0 `index 字节一致（313 ops / 313 expectIds / 13 files）` |
| `record-m3-tools-cli-fixtures.cjs --check` | rc=0 `golden_dog_cli.json 字节一致（6 cases）` |

复验 2 新 fixtures（均无宿主路径；`specSha256=128a8a04…` 全匹配；`sourceSha256` 与源文件逐项匹配）：

| fixture | 形态 | 数量 | bytes | sha256（前 16） |
|---|---|---:|---:|---|
| `buy_point_state.json` | ops | 19 | 1,109,582 | `95526d94c0376134` |
| `buy_point_run.json` | cases | 6 | 105,734 | `42da94f82e152742` |
| `buy_point_build_set.json` | cases | 10 | 274,248 | `4c86bbfa1208cb6b` |
| `strategy_tools_pure.json` | ops | 60 | 61,206 | `930505561d91d439`（未变） |
| `strategy_tools_cli.json` | cases | 33 | 311,063 | `74294a4f8e0430cd` |
| `noconv_tokens.json` | cases | 4 | 39,962 | `a150bd61079339a9` |

- 6 文件合计 **1,901,795 bytes / 79 ops / 53 cases**；`rust/fixtures/analysis/tools/index.json` 现登记 **13 files / 313 ops / 313 expectIds / 59 cases**（旧 7 文件 234 ops + 6 cases + 新 6 文件；`baselineCommit=093732b3`、`specSha256` 匹配、`sourceSha256` 合并 17 源键）。
- 独立元数据校验：index 13/13 条目 `bytes`+`sha256` 与磁盘逐文件一致；67 项 `sourceSha256` 与当前源文件全部一致；新 6 fixture 宿主路径命中 0（全 index 仅既有 `daily_parse.json` 含 `/home/` 协议样本）。

### 6.4 回归 / 静态纪律 / 红线（复验 2）

- `CARGO_BUILD_JOBS=2 cargo test -p richer-cli -p richer-analysis -p richer-strategy --offline` → exit 0，**377 passed / 0 failed / 0 ignored / 0 warning**（较首轮 +1：`tools_cli8` 新单测；新增/更新后：`tools_cli5` 2、`tools_cli6` 5、`tools_cli7` 2、`tools_cli8` 3、`buy_point_state_units` 2、`strategy_tools_pure_parity` 1）。
- `cargo check --workspace --offline` → exit 0（仅既有 `richer-config` manifest 未用依赖警告）；`cargo test --workspace --offline` → exit 0，**1370 passed / 0 failed / 3 ignored**（167 result 块；3 ignored 为既有 T4G/T4H/T4I 环境门控）；本批 crate 0 warning。
- 二进制冒烟（`cargo build -p richer-cli --offline`）：`--help` 列出 `buy-point build-set` / `strategy` / `clone-experiment` / `noconv-tokens`；`buy-point run --set nope`（非 dry）→ exit3 + `UNSUPPORTED_LIVE_LLM`；`strategy bogus` → exit2。
- 静态：变更生产文件（`state_builder.rs`、`noconv_tokens.rs`、`buy_point_build_set.rs`、`buy_point_run.rs`、`clone_experiment.rs`、`buy_point.rs`）禁用项 0 命中（无 unwrap/expect/panic/unreachable/todo/unimplemented/SystemTime/Date.now/.round()/unsafe）；`git diff 2bf797e9^ 2bf797e9 --name-only | grep -E 'Cargo\.(toml|lock)'` 为空（无新依赖，O-15 维持）；目标 JS/脚本相对 `093732b3..2bf797e9` diff=0（commit 改动仅 rust 源码/测试/fixtures/recorder）。
- 零 DB/网络：sandbox 未改（仍 stub dbManager/StrategyLibraryService），快照无 `config/.env`、环境无 SUPABASE/JEV 凭据；全部 recorder 与独立探针离线完成。红线：未连 DB/网络、未改代码/spec/fixtures（仅本报告编辑）、未 commit、未触碰工作树 batch3 WIP。

### 6.5 残留非阻塞（复验 2 状态）

| 编号 | 状态 | 说明 |
|---|---|---|
| N1 | 部分闭合 | noconv `Error: ` 前缀已对齐；JS stack 行仍不输出（noconv fixture 用 `stderrTruncated` 只锁首行+前缀，`tools_cli8` 精确锁首行）；`clone`/`strategy` 的 `FATAL` 仍缺 JS 的 `Error: ` 前缀与 stack，`run` 顶层非逐点异常 `❌ msg` 缺 `Error: `（沿用此前 N5/N7 非阻塞惯例） |
| N2 | 闭合（缺 ticks）/ 残余 | 缺 ticks 文件 ENOENT/EACCES 文案已对齐；其他 IO 错误仍回落 os error 文案；`run` JSON 解析错误/顶层 V8 vs serde 文案未对齐 |
| N3 | 未变 | `clone.applySellPointTypePolicy` 非法 JSON 后缀文案 V8 vs serde_json（前缀相同，throw 行为一致） |
| N4 | 未变 | 畸形非对象 `ws` 段（数组/字符串）JS 保持原值+照打 changes，Rust 归一 object（3 probe 例） |
| N5 | 未变 | `deriveFactorPack targetKey:'toString'`（及原型键）JS `in` 接受、Rust 按 spec §2.10.2 拒（Rust 安全且合 spec；建议登记 divergence） |
| N6 | **闭合** | phaseSplit 三计数 null/undefined 渲染已对齐（fixture `state_phase_counts_nullish` + 独立探针零差异） |
| N7 | 未变 | state 畸形类型变异 32 例 JS TypeError vs Rust 宽松转数（非 builder 产物；探针 560 例中仅此 32 差异） |
| N8 | 部分闭合 | clone `--mode ''` 闭合（fixture `clone_dry_mode_empty`）；`run --limit --dry` 外层 raw `--dry` 守卫仍与 JS parse 结果不同（畸形参数）；非 dry 未知参数 exit3 为 spec OQ-1 有意 |
| N9 | 部分闭合 | build_set null token_address 跳过/`--exclude-legs` 日志 dedupe/`buy_point.rs` 注释已修；残余：deploy 快照未校验 `schemaVersion`、`strategy` 未知子命令文案 `Some("bogus")`、state 截断/短钱包命中代理对 UTF-16 孤立代理→U+FFFD、**新增观察**：`build_set` `builtAt` 采样点 Rust 在收集完成后（`buy_point_build_set.rs:1540`）而 JS 在 main 开始（`build-set.mjs:320`），SystemClock 下含耗时差（fixture FixedClock 无差） |
| N10 | 部分闭合 | 已补：DIV-001 强断言（schema 无 `legs` + `ladderByLeg.t1=1`/`pointsBySource.ladder=1`）、noconv 两笔未匹配整行单测、B1/B3/N2/N6/N8 fixtures、`tools_parity` 4 文件 212 ops 保留；残余盲区：409 冲突、`--pack-file` 有效更新、`--gmgn-prebuy` CLI、N3/N4/N7 边界；**新观察**：`record-m3-tools-fixtures.cjs` EXTRA_FIXTURES 的 `fixtureId` 校验 `fdoc.fixtureId !== ... && meta.kind === 'ops' && meta.id !== 'noconv_tokens'` 对 `cli-oracle`（含 noconv）永不触发（当前实际 ID 均正确）；index `buy_point_state` description 有 `Jeev` 拼写错 |
| N11 | 部分闭合 | **`rust/fixtures/analysis/tools/index.json` 已闭合**（13 files/313 ops/313 expectIds/59 cases；sha/bytes 全匹配）；`docs/rust-migration/fixture-index.json` 仍列旧 tools 7 文件/234 ops + `pendingWipFixtures` 6 条（旧 caseCount/bytes，需移入 smallFixtures/stats）；`ledger.json`/`README.md` 仍写 batch2 `924ee4cb` NOT QA；`test-matrix.json` 未登记新 fixture id；`status.migrationStage` 仍 `M2-batch2` → 待 PM 在本 PASS 后同步 |
| N12 | 未变 | recorder 子进程 symlink `ROOT/node_modules`；`noconv`/`strategy-cli` 需完整依赖（`dotenv`/`@supabase/supabase-js`），仅 `qa-rec-deps`（ethers）不足；本次仍用完整 node_modules 离线通过 |
| N13 | 未变 | DB 网关全 `Unavailable*` 占位（无 PostgREST transport）；整体 M3 剩余工具（T7 GMGN、T9 case-sync、T11 backtest-token-case、T12 exp-cleanup、T13 daily/名单等）未交付，Gate 3 未完成 |

### 6.6 复验 2 结论

- **B1、B2、B3 全部闭合**，独立探针原反例复跑通过（state 560 例非抛错差异 0；noconv 12/12 首行；build-set 11/11；run 8/9 余 1 为有意守卫）；N2/N6/N8（clone）/N9 部分/N10 部分同步改善；fixtures 19/6/10/33/4 重录字节一致，index 13 文件/313 ops/59 cases 登记正确；目标三 crate 377 passed / 0 warning、workspace check/test 通过、无新依赖/无禁用项/零 DB 网络/未触碰 WIP。
- **本批交付子集（commit `2bf797e9`）：PASS**。残留非阻塞项（§6.5）建议 PM 同步台账/fixture-index/README/test-matrix，并在后续切片处理 N1/N3/N4/N5/N7/N8 残余与 N13 真实 DB 网关；整体 M3 / Gate 3 仍按 §4 剩余清单推进。
