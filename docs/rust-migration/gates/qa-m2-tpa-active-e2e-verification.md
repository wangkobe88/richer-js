# M2 TPA `tpaCheck:'active'` 参数化 E2E + 3 处生产修复独立 QA 报告

- QA 对象：`main` 新合并提交 `144de10adaa5d10e4881db906606e7f2cff59e5e`（merge；第一父 `0c2c85fa7`，第二父 / 功能分支 `feat/m2-tpa-active-e2e` 提交 `22487ec11`）；被审报告 `docs/rust-migration/gates/m2-tpa-active-e2e-verification.md`。
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-tpa 144de10ad`（HEAD `144de10ad…`）；未改 `main`、未 push、未触碰 `/Users/nobody1/Desktop/Codes/richer-js`。
- 环境：macOS Darwin 24.1.0；`rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)`（`source "$HOME/.cargo/env"`）；全部 cargo 命令 `--offline`；`CARGO_TARGET_DIR=/private/tmp/qa-m2-tpa-target`（从主仓 target clonefile 隔离，测后删除）。零真实 DB / 外部网络 / key：仅 in-process FakeDb 与 `127.0.0.1` loopback fake PostgREST；未打印任何 secret。
- 工作树按约定临时复制 untracked `config/strategy-packs/trading-standard-v1.json` 跑全量（`tools_cli7.rs` 需要），测试后已删除。
- 方法：独立读生产代码 + JS 对照（非只看测试）；重跑 JS oracle 录制器逐字节比对；自写 4 组独立 probe（RichFa FA state / AbstractEngine live FA state / 新场景 JS↔Rust conviction-gate-service 对拍 / 生产 E2E 新数据）；9 项源码篡改反证（备份+还原+md5 校验）；全量 6 crate 测试与 `-D warnings` check；静态扫描；残余核对。

## 0. 结论

**本次 M2 TPA active 参数化 E2E + 3 处生产修复 + JS oracle 独立 QA：PASS（范围限定；不构成 Gate 2 / M2-T9 完成）。**

- 3 处生产修复（① 回测 `RichFa::fa_state_jsval` 补 TPA FA state 字段；② 实时 `AbstractEngine::fa_state_jsval` + `FaWalletState`/`EngineFa::wallet_state`；③ `RuntimeTpaPort::preload_token_profiles` 多 chunk `cache =` 修复 + 预载/跳过日志）语义正确，与 JS `getTokenState` / `tpa-gate.js` / `BacktestEngine.js` 口径一致；新旧测试与独立 probe 均通过。
- 参数化接缝全部默认 `None` 回落内嵌 `point_types()`；生产注册表 29 项与默认激活表未改（仍无任何 `tpaCheck`，dormant）。T447 激活集裁剪（未激活不调 TPA / 无 `tpa_position` 行 / 无 `tpaFactors`；实验级 `pointTypes.active` 关闭后零 `token_profiles` 请求）经 E2E 与独立 probe 确认。
- JS oracle fixture 由真实 `src/market-analysis/tpa-conviction.js` + `tpa-gate.js` 重新生成，**与提交逐字节一致**（49 cases）；E2E 走真实生产 `BacktestApp` + `ProdBacktestEngine` + `ReplayEngine` 路径（FakeDb PostgREST 与真实 loopback HTTP/curl 各一）。
- 测试：6 crate **1478 passed / 0 failed / 2 ignored**（165 个 test result 行；另 6 个 doc-test 0 tests）；`RUSTFLAGS="-D warnings" cargo check --tests` 6 crate **exit 0 / 0 warning**；新增/修改生产行静态扫描 0 项 `unwrap/expect/panic!/unsafe/SystemTime/.round()`；无 Cargo/Cargo.lock 变更。
- 发现：**B = 0**，**N = 7**（2 项测试覆盖缺口、1 项 fixture 索引登记缺失、1 项 oracle legacy 输入人工固定、3 项低严重度残余/环境项；均不影响本范围结论）。详见 §7。

## 1. 变更面与静态核对

- `git diff --stat 0c2c85fa7 144de10ad`：18 files changed, **5451 insertions(+), 67 deletions(-)**；全部为功能提交 22487ec11 相对 merge 第一父的内容（`git show --stat 144de10ad` 同）。
  - 生产（12 文件）：`richer-strategy/src/strategy/{mod,pack,point_type}.rs`、`richer-engine/src/abstract/{buy_path,collector_bridge,lifecycle,strategy_pack}.rs`、`richer-backtest/src/{init,prod,replay,backtest_runtime}.rs`、`richer-cli/src/backtest_prod.rs`。
  - 测试/夹具/脚本：`richer-analysis/tests/tpa_active_oracle.rs`（149 行）、`richer-engine/tests/m5_tpa_fa_state.rs`（78 行）、`richer-cli/tests/m2_cli_prod.rs`（+851：7 个 TPA E2E + 辅助）、`rust/fixtures/analysis/tpa-sell/tpa-active-oracle.json`（3522 行 / 49 cases）、`scripts/rust-parity/record-m2-tpa-active-oracle.cjs`（361 行）、被审报告。
  - 未改生产注册表 JSON `rust/crates/richer-strategy/src/strategy/point_types_v1.json`（29 entries，`tpaCheck` 出现 0 次，active 默认 11）、未改策略包、未改 `divergence.json`/既有 QA 报告。
- 静态扫描（仅新增/修改生产行）：`git diff 0c2c85fa7 144de10ad -- 'rust/crates/*/src/*.rs' 'rust/crates/*/src/**/*.rs' | grep '^+' | grep -v '^+++' | grep -nE 'unwrap\(|expect\(|panic!|unsafe\b|SystemTime|\.round\(\)'` → **0** 命中。
- `git diff --name-only 0c2c85fa7 144de10ad -- '*Cargo.toml' '*Cargo.lock'` → **空**（无新增 crate/依赖）。
- 新增测试/脚本无外网/真实 DB/key：`m2_cli_prod` 新增段与 oracle 脚本无 `http(s)://`/`supabase` 真实端点；loopback 测试仅 `TcpListener::bind("127.0.0.1:0")` + `SafeCurlTransport`；fake key 为 `test-service-key` / `loopback-service-key`。

## 2. 3 处生产修复核验

### 2.1 回测 `RichFa::fa_state_jsval`（`rust/crates/richer-backtest/src/replay.rs`）

对照 JS `src/services/FourMemeFactorAggregator.js::getTokenState` / `processTick` / `_applyWalletAggregation`：

| 字段 | JS 来源 / 语义 | Rust 修复 | 核验 |
|---|---|---|---|
| `totalBuyTokens` / `totalSellTokens` | state 初值 0；`processTick` 每 tick 累加 `token_amount`（价格段恰一次，与 defer 无关） | `state.total_buy_tokens` / `total_sell_tokens`（state.rs 初值 0.0；process_tick.rs Step16 唯一写点） | E2E hit 快照 `TPAPre_walletHoldingPct=0.18`（(2010−250)/1e6×100）与 JS oracle 一致；篡改 T7b 隐藏两键 → 0.0 ≠ 0.18 被抓 |
| `_walletNetTokens` | Map<wallet=sender||trader, 净持仓 token>；仅在 `walletAddr && tokenAmount>0` 同步写；初值空 Map；Map 保首次插入序 | `IndexMap<String,f64>`（初值空；wallet.rs Step13 同判式；`IndexMap::insert` 保首插序） | 独立 probe P1a：初值 0/空；W1 买 1000 卖 250 → 750，W2 600−100=500，W3 200；顺序 `[W1,W2,W3]`；unknown → `None` |
| `_walletRoutedBuyBnb` | 仅 `isBuy` 且 `trader_address.toLowerCase() ∈ AGGREGATOR_ROUTER_ADDRS` 累加；初值空 Map | wallet.rs Step13j + `is_aggregator_router_addr` ASCII 小写匹配 | P1a：W2 经 GMGN 路由 +0.3、W3 经大写路由 +0.1、W1 不入表；卖不记 |
| `walletHoldingPct` | **不是 JS token state 字段**；由 `tpa-gate.js::_buildHoldingFactors` 用 `(totalBuyTokens||0)-(totalSellTokens||0)` / `totalSupply||0` ×100 现算（toFixed(2)）；`totalSupply<=0` → null | `tpa_service.rs::build_holding_factors` 同式；`FaStateView` 读 totalSupply / totalBuyTokens / totalSellTokens | P2 独立 probe：新 totals 1950/150/supply 10000 → service `walletHoldingPct=18.0`；E2E hit=0.18、pass 等值对 JS oracle |
| 类型/缺失语义 | 数字（token 数量）、对象 Map（数值）；`_walletNetTokens` 缺失 → `collectTopHolders` 空 → `insufficient_data` fail-open | `JsVal::Number` / `JsVal::Object` 有序键值；`FaStateView::from_jsval` 解析 object / `$jsMap` | 篡改 T7a 把 `_walletNetTokens` 改名（模拟缺失）→ E2E 变 `insufficient_data/pass=true/executed`，命中测试失败（证修复解除了原「永远 insufficient_data」阻断） |
| 其它既有字段 | `token/createdAtMs/totalSupply/platform/creatorAddress/symbol/name/currentPriceBnb/lastFundsBnb/graduated` 原样保留 | 新增 4 键追加于 pairs 末尾；无删改 | 既有 E2E / M2 fixtures 全绿 |

- 合并对象用 `JsVal::object_from` → `JsVal::Object(Vec)` 保插入序；`TpaGateService::evaluate_memory` 经 `AnalysisGateServices::tpa_evaluate → FaStateView::from_jsval` 消费（`gate_orchestrator.rs` 路径已读）。`RichFa` 在 richer-backtest（非 richer-fa；任务简述中的 crate 归属以实际文件为准）。
- 非 TPA 消费面无回归：`fa_state_jsval` 仅被 gate 层 meta/tpa_evaluate 使用；新增键不影响 meta 读取字段；`richer-fa` encode/decode 未改；既有 fixtures 全绿。
- 篡改 T7a/T7b 均被 `prod_engine_tpa_active_hit_e2e` 捕获（细节 §6）。

### 2.2 实时 `AbstractEngine::fa_state_jsval` + `FaWalletState`/`EngineFa::wallet_state`

- `lifecycle.rs`：新增 `FaWalletState { total_buy_tokens, total_sell_tokens, wallet_net_tokens: Vec<(String,f64)>, wallet_routed_buy_bnb: Vec<(String,f64)> }`（Derive Default）；trait `EngineFa::wallet_state` 默认返回 `None`（脚本化测试 fake 安全：无 TPA 字段 → 若走 TPA 为 insufficient_data fail-open，与此前字段缺失行为一致，不 panic/不误拦）。
- 两个生产实现均覆盖：`FactorAggregator`（`lifecycle.rs`）与 `SharedEngineFa`（`collector_bridge.rs`，读同一 `TokenState` 的 `total_buy_tokens` / `total_sell_tokens` / `_wallet_net_tokens` / `_wallet_routed_buy_bnb`，保序）。生产无其它 `EngineFa` 实现（grep 确认：仅两者 + 测试 FakeFa）。
- `buy_path.rs::AbstractEngine::fa_state_jsval`：保留原有 5 键，`wallet_state` 为 `Some` 时追加 `totalBuyTokens/totalSellTokens/_walletNetTokens/_walletRoutedBuyBnb`；`token_snapshot` 为 `None` 仍返回 `Undefined`（既有行为）。
- 独立 probe **P1b**（真实 `FactorAggregator` 3 ticks（含 GMGN 路由买）+ `SharedFa` + `AbstractEngine`）验证：`totalSupply=10000/creatorAddress/platform` 原字段在位；`totalBuyTokens=1600/totalSellTokens=250`；`_walletNetTokens=[(W1,750),(W2,600)]`、`_walletRoutedBuyBnb=[(W2,0.3)]`；unknown → `Undefined`。通过。
- 现有 `m5_tpa_fa_state` 仅测 `FactorAggregator as EngineFa::wallet_state`（未测 `SharedEngineFa`、未测 `AbstractEngine::fa_state_jsval` 合并、未测 routed buy）；篡改 T9 证明其盲区，见 N-3。
- `m5_tpa_fa_state` 本身有效：覆盖初始注册→3 tick 的 buy/sell 累计（150/25）、W1 净 75 / W2 净 50 顺序、routed 空、未知 token None；缺 routed/merge 覆盖已在 N-3 记录。

### 2.3 `RuntimeTpaPort::preload_token_profiles`（`rust/crates/richer-backtest/src/prod.rs`）

- 对照 JS `tpa-gate.js::preloadTokenProfiles`：返回值是**累计 `_tokenProfileCache.size`**（非每批增量）→ 修复为 `cache = self.runtime.preload_tpa_token_profile_rows(chunk, js_rows)`（赋值）；`preload_tpa_token_profile_rows` 内跳过已缓存 token、对 chunk 内 token 写入匹配行（多行取首行）或 `Null`、返回 `token_profile_cache.len()`；与 JS 每批 `set(a, normalize(resolved.get(a)||null))`、返回 size 语义一致。
- 分块 100；单 chunk 查询失败 `WARN token_profiles 批量查询失败（N token）: <msg>` 并 `continue`（不写 cache、不失败整批、fail-open）；`PostgrestBacktestClient::load_token_profiles` 每次仅被传 ≤100 chunk，走串行单 chunk 分支；5 列 select（`token_address,category,profile,classified_at,category_visible_at`）无 limit。
- 新增日志与 JS 对齐：
  - 预载：`TPA 门 token 分类预载: N token → cache M`（JS `_preloadTpaTokenProfiles` 同文）；
  - 跳过：`🧹 跳过 TPA 门预载与钱包索引（无激活点位类型 tpaCheck=active）`（JS `_runLoadPipeline` 同文，TpaGateService 恒构造 → 触发条件等价）；
  - 钱包索引：既有 `TPA 门钱包索引注入: N 笔 → W wallets（补 block_time P 笔）`。
- E2E `prod_engine_tpa_preload_chunk_failure_warn_e2e` 验证 150 token 首 chunk 失败 → warn + cache 50 + completed + 无 `[ERROR]`；独立 probe P3：250 token 三 chunk、中间失败（首尾成功）→ 3 请求、marker 仅在请求 2、日志 `250 token → cache 150`、主票 TPA `assessed/zhuang_dumped`、执行 failed；证明赋值正确（旧 `+=` 会得 250）。
- 既有测试对 `cache +=` 回归**无捕获力**（150 token 用例仅一个成功 chunk，累计值与单次值同为 50）；见 N-2 与篡改 T8。
- 对 M2 CLI QA N-TPA / `qa-m2-cli-prod-reverify.md` 的影响：其列出的三项（串行；`cache +=` 多 chunk 累计错；缺外层预载日志）中两项已被本提交修复并保持既有 N1 测试绿；串行仍为残余（见 N-5）。旧 QA 报告原文未改。

## 3. 参数化接缝与默认不变

- 接缝清单（全部默认 `None` / 委托原入口）：
  - `richer-strategy`：`PointTypeRuntime::from_owned(Vec<PointTypeEntry>)`（`Cow`，静态 `point_types()` 仍借用）、`point_type_ids_for`、`resolve_point_type_override_for` / `resolve_point_type_card_quota_for` / `effective_point_type_active_for` / `assert_leg_point_type_bindings_for` / `resolve_engine_premise_for`；`resolve_strategy_pack` → `resolve_strategy_pack_with_registry(..., None)`。
  - `richer-engine`：`resolve_strategy_pack_with_gate0` → `resolve_strategy_pack_with_gate0_registry(..., None)`（仅纯 resolve 段传注册表；Gate 0 检查不含 pointType 遍历）。
  - `richer-backtest`：`build_backtest_strategy_bundle` → `_with_registry(..., None)`；`tpa_load_active` 使用同注册表；`BacktestRuntime::point_type_runtime: Option<PointTypeRuntime<'static>>` 默认 `None`；`set_point_type_registry` 同时更新 `PremiseEvaluator`（全注册表 condition 列表，与 `PremiseEvaluator::new()` 同构）与分类 runtime；三处分类调用点（买评估 L943、fpRetry L2064、premise confirm gate L2354）全部改用 runtime（grep `classify_point_type` 确认无遗漏）。
  - `richer-cli`：`ProdBacktestEngine::point_type_registry: Option<Vec<PointTypeEntry>>`（默认 None）；`with_point_type_registry`；`validate_and_resolve` 用注册表解析包/Gate0/`point_type_active_by_id`/`tpa_load_active`；`initialize` 在同一次构建中对同一 `Vec` 调 `runtime.set_point_type_registry(entries.clone())`（顺序在 runtime 构造后、load pipeline 之前，保证 TPA 预载/索引/回放分类同一注册表）。
- 生产注册表/default 不变：`point_types_v1.json` 未动（29 entries、无 `tpaCheck`、`normal` 仍末位 fallback）；`point_type_ids()`/`resolve_strategy_pack`/`classify_point_type` 等旧入口仍指向同一内嵌注册表。独立 probe P3 ③：不注入注册表运行同一 pack → 日志出现跳过 TPA 预载、`token_profiles` 请求 0、命中的买腿分类为 `normal` 并丢弃（`点位类型未捕捉，丢弃不交易`）、无成交、无 `tpa_position`/`tpaFactors`/`[ERROR]`。
- 审计剩余静态注册表引用：`richer-backtest/src/engine.rs` 的 `BacktestEngine::resolve_strategies`（非 Prod 装配路径，未改，仍 None 等价）、`validate_pack_standard`（工具路径）、`richer-cli` 工具（clone/exp_tools/golden_dog_miss）、`premise.rs::premise_confirm_condition`（仅单测调用，生产未用）；均不在 `ProdBacktestEngine` 生产回测路径，不构成注入遗漏。
- T447 激活集裁剪核验：
  - `gate_activation.rs::resolve_gate_activation` 仅 `tpaCheck==='active'` → `tpa=active`；`gate_orchestrator` 仅 `activation.tpa==='active' && fp_effective_pass` 才调 `tpa_evaluate`；`build_gate_layer_rows` 仅 `activation.tpa==='active'` 才生成 `tpa_position`；`tpaFactors` 仅 `status==='assessed'`（`build_tpa_factors_snapshot_val` 否则 Null → metadata 不插入）。
  - E2E pruning/skip：registry 同时激活 skip 类型（先）+ tpa 类型（后）→ 分类 skip：`tpaGate.status=policy_pass/policy=tpaCheck:skip`、无 `tpaFactors`、无 `tpa_position` 行、即使 hit 形状也放行成交；仍因存在激活 tpa 类型而预载/注索引；实验级 `pointTypes.active` 关闭唯一 tpa 类型 → `tpa_load_active=false`：跳过日志、零 `token_profiles` 请求、无钱包索引日志、信号照常执行。均通过。
  - `is_tpa_gate_active_for_load` 与 JS `_isTpaGateActiveForLoad` 逐键对齐（modules.pointType 真 ∧ 任一有效激活类型 `policy.tpaCheck==='active'`；override 查表 else 默认 `active !== false`）。
  - 低度观察（非本提交引入）：`tpa_load_active` 只依赖 pointType 模块+激活策略，而 `gate_services` 构造另要求 unified v2 模块；若某包 pointType 开但无 v2 门，可预载空转（RuntimeTpaPort cache 0）/索引 0，但 TPA 在该包下不可达，无决策影响；正常 unified v2 包一致。记入残余。

## 4. JS oracle 与 E2E / 独立 probe

### 4.1 JS oracle 真实性与覆盖面

- 运行 `node scripts/rust-parity/record-m2-tpa-active-oracle.cjs`（TZ=UTC）→ `wrote …/tpa-active-oracle.json (49 cases, sha256 0b8573449e3bd9663a43e5805207c362fa4931191ded19b2c7c1c4c123d5afb8)`，与提交文件 `cmp` **BYTE-IDENTICAL**；脚本期望值全部来自 `require` 的真实 `src/market-analysis/tpa-conviction.js` / `tpa-gate.js` 调用（`resolveConvictionConfig` / `computeConviction` / `computeWalletHistoryQuality` / `aggregateWalletHistoryQuality` / `evaluateConvictionGate` / `evaluateTpaGate` / `buildTpaGateRow` / `buildTpaFactorsSnapshot`），无硬编码期望。
- Fixture 49 cases 类型分布：`convictionGate` 20、`conviction` 11、`walletHistory` 6、`tpaEvaluate` 3、`walletHistoryAgg` 3、`convictionConfig` 2、`tpaRow` 1、`tpaSnapshot` 1、`tpaThrows` 1、`convictionConfigThrows` 1。
- 独立核对要点：
  - hit 四分支顺序与恰线：`gate_dumped_below`(0.799999→zhuang_dumped) / `gate_dumped_exact_08`(0.8→不命中) / `gate_order_all_four_hit` & `gate_order_dumped_beats_weak`(→zhuang_dumped) / `gate_order_weak_beats_retail`(65→weak_zhuang) / `gate_order_retail_beats_conviction`(60→low_retail_willingness) / `gate_conviction_exact_60`(→low_conviction)；`weak_zhuang`≤65、`retail`≤60、`conviction`≤60（恰线命中）、`hf < 0.8` 严格小于。
  - NaN/±Infinity/缺失对象/`available` 非 true：NaN holdFrac 不命中、Inf holdFrac 不命中、NaN strength 放行、-Inf strength 命中、`missing_objects`/null/false/0/'true' 全不命中；`tpa_invalid_conviction_lines_throws` 抛出与 JS 逐字相同 message（`[TpaConviction] conviction.lines.zhuangStrengthThr 非法（=NaN，须有限数值 ≥0 ≤100）`）。
  - conviction 公式：`zhuangStrength=100×(0.5×retention+0.5×commitment)`、`retailWillingness=100×(0.4×留存+0.2×广度+0.2×仍持仓率+0.2×(1−近30s卖压))`、`convictionScore=0.5×zhuang+0.5×retail`；dust/asOf/窗口闭区间/custom config/top1 无账本 fail-open retention=1/5 种 unavailable 优先级/钱包回退与平手序；walletHistory 多 token/类别剔除/outlier 严格 true/当前代币不计/asOf 边界/disabled/aggregate top3 原始索引 quirk；均覆盖。
  - fail-open：`evaluate_tpa_gate` 的 legacy `gmgn_exempt` 覆盖、`convictionEnabled:false` 回滚 legacy、`gmgnExempt` 覆盖 conviction、非法 convictionLines throw；`decide_gate_layer` 的 insufficient/fail pass=true 由 E2E 覆盖。
- 局限（N-4）：`e2e_hit_tpa_evaluate` 的 legacy 输入（`score:1.17`、`zhuang` 分桶对象、`walletHoldingPct:0.18`、`walletHistory` 汇总）在录制脚本中手工固定，未由 JS `TpaGateService.evaluate` 端到端计算；conviction/walletHistory/gate/row/snapshot 均为真实 JS 计算。E2E 将其作为 expected 比对 Rust 输出，能钉住纯函数与 snapshot 映射，但 legacy scorer 在这些 tick 上的 JS 端到端值未由本 oracle 独立产生（既有 M3 805 ops fixtures 覆盖 wallet/scorer/service 主干）。

### 4.2 7 个生产 E2E（`richer-cli/tests/m2_cli_prod.rs`）

- 装配真实性：`run_tpa_e2e_engine` → `ProdBacktestEngine::with_point_type_registry` → `BacktestApp::run`（生产 CLI 装配、锁/仓库/日志/写回）→ `ProdBacktestEngine::initialize`（`validate_and_resolve` → 包解析 → Gate0 → token 元数据 → `RichFa` → `Runtime` → `run_load_pipeline` → `ReplayEngine` + `set_runtime`）→ `StartOutcome`。传输层为进程内 `FakeTransport`（FakeDb 模拟 PostgREST 7 表与状态码注入）或 `SafeCurlTransport` → 真实 TCP `127.0.0.1` `LoopbackServer`；无外部网络/DB。
- 7 个用例全部通过（名称见 §5），断言包括：pointType/门链五段/tpa 投影（不含 conviction 明细）/`tpaFactors` 整表与 JS oracle 相等/`tpa_position` 行与 JS oracle 相等/执行状态 failed|executed/trades 有无/wallet 索引与预载日志/5 列无 limit/loopback HTTP token_profiles 请求/无 `[ERROR]`。
- 独立检查未发现明显自证（不强断言固定耗时、不 mock 门层本身；oracle 用文件逐位比对；FakeDb 真走 PostgrestStore 查询/写入解析）。唯一注意点为 N-4 的 legacy 输入手工固定。
- 独立 probe P3（临时测试，测后删除）：
  1. 250 token / 3 chunk（100+100+50）、中间 chunk 注入 500 → warn + `250 token → cache 150` + 3 请求 + marker 仅在第 2 请求 + TPA `assessed/zhuang_dumped` + failed + 无 `[ERROR]` → **ok**（旧 `+=` 会 250）。
  2. pass 形状 ticks + 实验配置 `tpaGate.conviction.lines.zhuangStrengthThr=100` → `hit=true/code=weak_zhuang`、门层 primary `{tpa, tpa_gate_weak_zhuang}`、行 blocked、`TPAPre_zhuangStrength=100`、failed 无成交 → **ok**（验证实验级 TPA 配置经生产路径透传）。
  3. 不注入注册表（默认生产注册表）+ 同一 pack → 跳过 TPA 预载日志、零 `token_profiles` 请求、买腿分类 `normal` 丢弃、无成交、无 TPA 行/快照 → **ok**。

### 4.3 独立 probe P1/P2（临时测试/脚本，测后删除）

- **P1a**（`richer-backtest` 临时 test）：`RichFa` 初值（totals 0、两 map 空）→ 5 ticks（含卖、GMGN 路由买、大写路由买）→ `fa_state_jsval`：`totalBuyTokens=1800`、`totalSellTokens=350`、`_walletNetTokens` 有序 `[(W1,750),(W2,500),(W3,200)]`、`_walletRoutedBuyBnb` 有序 `[(W2,0.3),(W3,0.1)]`、unknown `None`。**1 passed**。
- **P1b**（`richer-engine` 临时 test）：真实 `FactorAggregator` + `SharedFa::new(..., CollectorClock, NullLogger)` + `AbstractEngine::new` → `fa_state_jsval` 合并字段（`1600/250`、有序 net/routed、原字段、unknown `Undefined`）。**1 passed**。
- **P2**（`/private/tmp/qa-m2-p2.cjs` 用真实 JS 计算 3 个新场景 → 临时 Rust test 读取期望）：场景 1（新持仓/成交组合）JS c1 `{zs:84.3, rw:80.5, cs:82.4, available:true}`、default gate pass、custom `convictionThr=85` → `low_conviction`；场景 2 tiny top3 commitment → `zs=57.5` → `weak_zhuang`；场景 3 retail 全清 → `rw=18.7` → `low_retail_willingness`。Rust `compute_conviction` 三场景与 JS 全字段一致；`evaluate_conviction_gate` 决策一致；`evaluate_tpa_gate` 新输入（conviction 覆盖 legacy hit → pass；custom thr → hit）与 JS 全字段相等；`TpaGateService::evaluate_memory`（FaStateView 具 `totalSupply=10000,totalBuyTokens=1950,totalSellTokens=150`）→ `assessed`、hit/code/conviction 与 JS 一致、`walletHoldingPct=18.0`、`durationMs=0`、config custom lines 透传；场景 2 service → `weak_zhuang`、`walletHoldingPct=14.0`。**1 passed**。
- 局限：P2 首版调用 service 时 `token_profile_cache` 为空被 memory 路径 `DB token_profiles repo unavailable (memory path)` 拒绝（符合 fail-loud 设计），补入 `("0xtok", Null)`（等价 JS 预载 miss 写 null）后通过；该行为与 E2E 预载路径一致。

## 5. 测试与检查

- 命令：`source "$HOME/.cargo/env" && CARGO_TARGET_DIR=/private/tmp/qa-m2-tpa-target cargo test --manifest-path /private/tmp/qa-m2-tpa/rust/Cargo.toml -p richer-fa -p richer-strategy -p richer-analysis -p richer-backtest -p richer-engine -p richer-cli --offline --no-fail-fast`
- 结果：**1478 passed / 0 failed / 2 ignored**（165 个 `test result` 行；另 6 个 doc-test 0 tests；`EXIT=0`）。分 crate：

| crate | passed | failed | ignored | test result 行 |
|---|---:|---:|---:|---:|
| richer-fa | 172 | 0 | 0 | 19 |
| richer-strategy | 106 | 0 | 0 | 10 |
| richer-analysis | 197 | 0 | 0 | 31 |
| richer-backtest | 231 | 0 | 2 | 25 |
| richer-engine | 484 | 0 | 0 | 49 |
| richer-cli | 288 | 0 | 0 | 31 |

  忽略项：`bench_engine_load_rows`、`bench_gzip_stream_memory_shape`（bench 类，既有）。
  四 crate 小计（analysis+backtest+engine+cli）= **1200**；被审报告记 **1191**，差额 +9 恰为合并进来的 main 侧新测试 `richer-cli/tests/gmgn_readonly_smoke.rs`（9 tests，来自合并父 `0c2c85fa7` 之前的 `006ca1769`；被审分支复测时未含该 main 提交），非计数错误。
- 关键目标回归（全绿）：`tpa_active_oracle` 1/1（`m2_tpa_active_js_oracle_parity`，49 cases）、`m5_tpa_fa_state` 1/1、`m2_cli_prod` 29/29（含 7 个新 TPA E2E）、`m2_qa_probes` 44/44、`m2_t9_fixtures` 16/16、`m2_t9_gate_replay_fixtures` 4/4、`m2_t9_idscript_fixtures` 4/4、`m2_t5_t7_row_fixtures` 3/3、`m2_fixtures_parity` 14/14、`m2_t5_buy_path` 14/14、`analysis::fixtures_parity` 1/1（805 ops 断言）、`tpa_gate_units` 12/12、`tpa_conviction_units` 6/6。
- 首轮全量异常：首轮（未加 `--no-fail-fast`）在 `richer-backtest/tests/m2_perf_round2_write_http.rs::prod_tpa_profile_chunks_fetch_concurrently_in_input_order` 失败一次：`curl 传输中断（exit 56）`（彼时机器上另有 `cargo test --workspace` 进程并发运行）；单测重跑与第二轮全量均通过。该测试文件本提交未改，非本次改动引入（记 N-7）。
- 警告：`RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-m2-tpa-target cargo check --manifest-path /private/tmp/qa-m2-tpa/rust/Cargo.toml --tests -p richer-fa -p richer-strategy -p richer-analysis -p richer-backtest -p richer-engine -p richer-cli --offline` → **Finished，exit 0，0 warning 行，0 error 行**。
- 静态扫描 / Cargo 变更：见 §1（均 0）。

## 6. Tamper 反证（生产源码临时篡改，跑目标测试后即还原；还原后 md5 与原文件一致）

| # | 篡改（临时） | 目标测试 | 结果 |
|---|---|---|---|
| T1 | `richer-strategy/src/strategy/gate_activation.rs`：`tpaCheck` 强制 `"skip"`（激活绕过） | `m2_cli_prod::prod_engine_tpa_active_hit_e2e` | **失败**（`gateLayer.pass` true≠false，tpaGate 变 policy_pass） |
| T2 | `richer-analysis/src/factor_checks/gate_layer.rs`：insufficient_data/fail 分支 `pass=true→false`（破坏 fail-open） | `m2_cli_prod::prod_engine_tpa_insufficient_data_and_fail_open_e2e` | **失败**（`tpaGate.pass` false≠true） |
| T3 | `richer-analysis/src/tpa_conviction.rs`：`convictionScore = 0.6*zhuang+0.4*retail`（公式） | `tpa_active_oracle` | **失败**（oracle diff：42.5 vs 47、85 vs 83、70.2 vs 68.2 等） |
| T4 | `richer-backtest/src/prod.rs`：chunk 查询错误 `continue → return Err(e)`（预载改 fail-fast） | `m2_t5_buy_path::n1_tpa_preload_chunk_error_warns_and_continues_and_n3_log_uses_patched_count` | **失败**（`Err("chunk boom")`，期望 warn 继续） |
| T5 | `richer-analysis/src/factor_checks/gate_layer.rs`：`build_gate_layer_rows` 的 `if activation.tpa=="active"` 改 `if true`（破坏 T447 裁剪） | `m2_cli_prod::prod_engine_tpa_activation_pruning_and_skip_e2e` | **失败**（skip 类型出现 `tpa_position` 行） |
| T6 | `richer-analysis/src/tpa_conviction.rs`：`evaluate_conviction_gate` 交换 `weak_zhuang` 与 `zhuang_dumped` 顺序（hit 顺序） | `tpa_active_oracle` | **失败**（`gate_order_*` 期望 zhuang_dumped 实得 weak_zhuang） |
| T7a | `richer-backtest/src/replay.rs`：`_walletNetTokens` 键名改错（模拟缺字段） | `m2_cli_prod::prod_engine_tpa_active_hit_e2e` | **失败**（变 insufficient_data/fail-open，`execution_status=executed`） |
| T7b | `richer-backtest/src/replay.rs`：`totalBuyTokens`/`totalSellTokens` 键名改错（保留 maps） | `m2_cli_prod::prod_engine_tpa_active_hit_e2e` | **失败**（`TPAPre_walletHoldingPct` 0 vs 0.18） |
| T8 | `richer-backtest/src/prod.rs`：`cache =` 改回 `cache +=`（回归修复③的 bug） | 现有 7 个 TPA E2E（`prod_engine_tpa_`）vs 独立 P3 probe | 现有 7/7 **全部通过（未捕获，N-2）**；P3 `qa_p3_preload_multi_success_chunks_cumulative_cache` **失败**（cache 250≠150） |
| T9 | `richer-engine/src/abstract/buy_path.rs`：`totalBuyTokens` 键名改错（破坏 live 合并） | 现有 `m5_tpa_fa_state` vs 独立 P1b probe | 现有 **通过（未捕获，N-3）**；P1b **失败**（Undefined≠1600） |

所有篡改文件均已从 `/private/tmp/qa-m2-backup/` 恢复并 `md5` 比对一致（`tpa_conviction.rs a03ba2…`、`gate_activation.rs e1e82d…`、`gate_layer.rs ef9943…`、`prod.rs 1b0876…`、`replay.rs da8f60…`、`buy_path.rs fe2db3…`）；临时 probe 文件已删除，工作树除报告外干净。

## 7. 发现（B / N）

**B（阻断）：0。**

**N（非阻断，如实）：**

- **N-1（低，登记/元数据）**：新增 fixture `rust/fixtures/analysis/tpa-sell/tpa-active-oracle.json`（49 cases / 100903 bytes）未登记到 `rust/fixtures/analysis/tpa-sell/index.json`（仍列 4 文件/34 fixtures/811 ops）与 `docs/rust-migration/fixture-index.json`（`byDirectory["rust/fixtures/analysis/tpa-sell"].files=4`、bytes 2598306）；fixture 头也缺 M3 fixtures 具备的 `baselineCommit`/`nodeVersion`/`sourceSha256`。测试直接读文件不依赖索引，无功能影响；请 PM 同步登记。
- **N-2（中，测试覆盖缺口）**：生产修复③（`cache =` 替换 `cache +=`）无回归测试守护。现有 150-token E2E 与 `m2_t5_buy_path` N1 用例均只让**首个 chunk 失败、仅第二个 chunk 成功**（累计值 50 与单次增量相同），把赋值改回 `+=` 时 7 个 TPA E2E 全绿（篡改 T8 实证）；独立 250-token 三 chunk（中 chunk 失败、首尾成功）probe 才区分（150 vs 250）。建议补「多成功 chunk 累计 cache 值」测试（如 250 token 或 150 token 全成功期望 cache 150）。
- **N-3（中，测试覆盖缺口）**：`m5_tpa_fa_state` 只测 `FactorAggregator as EngineFa::wallet_state`，未覆盖：`SharedEngineFa::wallet_state`、`AbstractEngine::fa_state_jsval` 合并输出、`_walletRoutedBuyBnb`（GMGN 路由买）与字段顺序。篡改 `buy_path.rs` 的 `totalBuyTokens` 键名时 `m5_tpa_fa_state` 仍绿（T9），独立 P1b 捕获；独立 P1a 覆盖 routed/顺序/初值。建议把 P1a/P1b 场景并入正式测试。
- **N-4（低，oracle 范围）**：`e2e_hit_tpa_evaluate` / `e2e_pass` 的 legacy 输入（`score:1.17`、`zhuang` 分桶、`walletHoldingPct:0.18`、`walletHistory` 汇总）在 `record-m2-tpa-active-oracle.cjs` 中手工固定，不是 JS `TpaGateService.evaluate` 端到端输出；真实 JS 计算的是 `evaluateTpaGate` 及其后的 gate/row/snapshot/conviction/walletHistory。E2E 用它钉住 Rust 纯函数输出与 snapshot，但对这些 tick 的 legacy scorer 端到端值未由本 oracle 独立计算（M3 既有 805 ops 覆盖 scorer/service 主干）。独立 P2 已用真实 JS 验证新场景 conviction/gate/service 与 `walletHoldingPct` 公式。
- **N-5（低，残余 parity）**：`RuntimeTpaPort::preload_token_profiles` 仍逐 100-chunk 串行（JS `preloadTokenProfiles` 8-worker 并发）；未在查询前过滤已缓存 token（JS `missing` 过滤由 service 承担；回测只预载一次、首轮 cache 空，无行为影响）；JS 服务内层日志 `preloadTokenProfiles: N token（M 批）/ X s` 未输出（仅外层「TPA 门 token 分类预载」）；回测 `TpaGateService` 仍用默认 `FixedClock(0)`/`NoopLogger`，`durationMs` 恒 0（oracle 以 0 固定；决策 as-of 显式传 `anchorMs` 不受影响）。报告已披露串行/内层日志/durationMs；未提「缺 pre-filter」。
- **N-6（低，范围/残余未完成）**：生产注册表仍无任何 `tpaCheck:'active'` 类型（dormant；本次未改默认激活状态，仅测试注册表参数化开启）；未在 182 真库/大窗口跑真实 TPA active 回测（仅 loopback/fake PostgREST + 内存夹具）；M5 实时引擎仅补 `fa_state_jsval` 暴露，live TPA tick 缓冲 `initWalletTicksBuffer`/`preloadRecentWalletTicks`/`ingestWalletTick`/`trimWalletTicksBuffer` 未接线（live TPA 生效仍待后续）；未标完整 Gate 2 / M2-T9 完成。被审报告 §7 对这些均如实披露，结论与措辞准确。另：`tpa_load_active` 与 `gate_services` 构造条件不完全同源（非本提交引入），在未启用 unified v2 门的假设包下预载空转（cache 0）但 TPA 不可达、无决策影响。
- **N-7（信息，环境 flake）**：首轮全量测试中既有 `m2_perf_round2_write_http::prod_tpa_profile_chunks_fetch_concurrently_in_input_order` 因 `curl 传输中断（exit 56）` 失败一次（当时另有 `cargo test --workspace` 进程并发）；单跑与第二轮全量通过；该文件未在本提交变更。

## 8. 范围声明

本报告仅覆盖：TPA 门 `tpaCheck:'active'` 参数化端到端验证 + 3 处生产 TPA 修复 + JS oracle。**不构成完整 Gate 2 / M2-T9 验收**，不改变生产注册表/策略包/默认激活状态，不涉及 182 实库/大窗验证。
