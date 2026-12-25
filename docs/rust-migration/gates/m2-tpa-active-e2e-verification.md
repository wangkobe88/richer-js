# M2 TPA `tpaCheck:'active'` 参数化端到端验证（补缺口报告）

- 分支：`feat/m2-tpa-active-e2e`（隔离 worktree `/private/tmp/rm-tpa-e2e`，基线 `main` = `51d1db6ef8a6b84ba4b8658154b7f4f356d9aeac`）
- 范围：**仅**补齐 M2 Gate 2 的已知缺口「TPA 门 `tpaCheck:'active'` 参数化开启的端到端验证」（QA `qa-m2-cli-prod-reverify.md` N-TPA / N6「TPA active 无 E2E」）；**不构成完整 Gate 2 / M2-T9 完成**，不改生产注册表默认激活状态，不改 `divergence.json` 既有项与 QA 原文
- 约束遵守：零真实外网 / 零真实 DB / 零 secret；仅 `127.0.0.1` loopback fake PostgREST；`cargo --offline`；未改 main / 未 push / 未碰 Desktop 仓库；未新增 crate

## 0. 结论

| 项目 | 结论 |
|---|---|
| 参数化开启 `tpaCheck:'active'`（测试注册表覆盖，走生产代码路径） | 已实现：`ProdBacktestEngine::with_point_type_registry` + `BacktestRuntime::set_point_type_registry` + `PointTypeRuntime::from_owned`；生产默认（`None`）逐字回落内嵌 `point_types()` |
| 审计中发现并修复的生产 TPA 路径真实缺陷 | **3 个**：① 回测 `RichFa::fa_state_jsval` 缺 `_walletNetTokens`/`_walletRoutedBuyBnb`/`totalBuyTokens`/`totalSellTokens`（导致 TPA 永远 `insufficient_data`）；② 实时 `AbstractEngine::fa_state_jsval` 同缺（补 `FaWalletState`/`EngineFa::wallet_state`）；③ `RuntimeTpaPort::preload_token_profiles` 多 chunk `cache +=` 累计错算 + 缺 JS 预载日志/跳过日志 |
| 生产 E2E（Backtest CLI 装配 + ReplayEngine） | 7 个新 E2E（fake PostgREST ×6 + loopback real HTTP ×1）：hit / pass / 激活集裁剪与 skip / insufficient_data + fail-open / 空表 token_profiles + walletHistory / 150-token 首 chunk 失败 warn 跳过 / loopback HTTP |
| JS oracle 对照 | 既有 TPA fixtures 153+204 ops 全绿；新增 `tpa-active-oracle.json` 49 cases（真实 `tpa-conviction.js`+`tpa-gate.js` 生成）全绿；E2E metadata/行/快照逐位对拍 |
| 测试 / 警告 / 静态扫描 / tamper | 见 §5–§7 |

## 1. TPA 接线审计（生产路径）

### 1.1 现行接线（`tpaCheck:'active'` 全链路）

1. **装载/配置**：`richer-cli backtest` → `BacktestApp` → `ProdBacktestEngine::validate_and_resolve`
   - `build_backtest_strategy_bundle*` → `resolve_strategy_pack_with_gate0_registry` → `resolve_strategy_pack_with_registry`；解析 pointType policy + 实验级 `config.pointTypes.active` 得有效激活表（`point_type_active_by_id`）。
   - `pure::is_tpa_gate_active_for_load(point_type_module_on, active_by_id, registry)`：任一**有效激活** pointType 的 `policy.tpaCheck === 'active'` → `tpa_load_active=true`（JS `_isTpaGateActiveForLoad` 同款：要求 `modules.pointType` 为真）。
   - `RuntimeInit::from_backtest` + `BacktestRuntime::new` → `build_gate_services` 无条件构造 `TpaGateService`（`align_classified_as_of:true`；`AnalysisGateServices{ tpa: Some(...) }`）。
2. **预载（tpa_load_active=true 时）**：`run_load_pipeline` groupA 含 TPA 预载任务 → `RuntimeTpaPort::preload_token_profiles` → 100-token 分块 `PostgrestBacktestClient::load_token_profiles`（`select token_address,category,profile,classified_at,category_visible_at`，无 limit）→ `BacktestRuntime::preload_tpa_token_profile_rows` 归一化写 `token_profile_cache`；单 chunk 失败 `WARN [TpaGate] token_profiles 批量查询失败（N token）: <msg>` + 跳过该 chunk（不写 cache、不失败整批）。
3. **钱包/代币 tick 索引**：`run_load_pipeline` 在 BlockClock 与 per-token 索引之后 `ensure_ticks_block_time(&mut ticks)` → `RuntimeTpaPort::set_wallet_ticks_index(ticks, patched)` → `TpaGateService::set_wallet_ticks_index` 建 wallet(`sender||trader`)→ticks 与 token→ticks 双索引，日志 `TPA 门钱包索引注入: N 笔 → W wallets（补 block_time P 笔）`。
4. **信号/门层**：回放买腿触发（`signalGate` 腿）→ `classify_point_type(_with)` 用同一份激活表分类→ 得 `pt_info.policy` → `evaluate_gate_layer_pure`（`gate_orchestrator::evaluate_gate_layer`）：
   - `resolve_gate_activation(policy)`：`tpa = policy.tpaCheck === 'active' ? 'active' : 'skip'`（缺键/脏值=skip）；`gate_usage` 得 TPA 是否被使用；`prepare_gate_layer` 一次内存取数。
   - TPA 惰性评估仅当 `activation.tpa==='active' && fp_effective_pass(...)`：`AnalysisGateServices::tpa_evaluate` 取 `tokenAddress`/`faState`（`LoopFa::fa_state_jsval`）/`asOfMs=anchor_ms`（`BacktestRuntime` 传虚拟锚，含买腿 debounce fire 时刻）→ `FaStateView::from_jsval` → `TpaGateService::evaluate_memory`（holder profiles → legacy scorer → walletHistory → `computeConviction` → `evaluateTpaGate`）。
   - 判定：`decide_gate_layer` 投影 `tpaGate` 段（assessed 时只保留 `status/pass/hit/code/score/ratio/.../lines`，**不含** conviction 明细）；`hit=true` → `primary={gate:'tpa', code:'tpa_gate_<code>'}` + `statusUpdate` 写信号 failed；`policies` 全 skip 时通过。
   - 留痕：`meta_update` 写五段 + `gateLayer` + `tpaFactors`（仅 `status==='assessed'` 时 `buildTpaFactorsSnapshot` 34 键）；`build_gate_layer_rows` **仅当 `activation.tpa==='active'`** 才生成 `tpa_position` 行（`blocked = hit && activated`）。
5. **激活集裁剪（T447）**：policy `tpaCheck` 非 `active` → `gate_usage.tpa=false` → 不调用 `tpa_evaluate`、`tpaGate={status:'policy_pass', policy:'tpaCheck:skip'}`、无 `tpa_position` 行、无 `tpaFactors`；`tpa_load_active` 独立按「任一有效激活类型带 tpaCheck=active」决定是否预载/注索引。

### 1.2 缺口定位

- **注册表 dormant**：内嵌 PT333 注册表 29 个 pointType 无任何 `policy.tpaCheck==='active'`；生产默认配置下 TPA 预载/索引/门段不可达（设计如此，非缺陷）。测试/实验级须用**注册表副本**给目标类型加 `tpaCheck:'active'`（spec `tpa-sell-gate.md` §1261/§1334 同口径）；不得改生产注册表/包。
- **真实缺陷 A（阻断）**：`RichFa::fa_state_jsval`（回测 ReplayEngine 的 FA 状态视图）只输出 `token/createdAtMs/totalSupply/platform/creatorAddress/symbol/name/currentPriceBnb/lastFundsBnb/graduated`，缺 JS `tpa-gate.js` 实际读取的 `_walletNetTokens` / `_walletRoutedBuyBnb` / `totalBuyTokens` / `totalSellTokens`。任何激活 TPA 类型的生产回测信号都会 `collect_top_holders=[]` → `{status:'insufficient_data', reason:'no_positive_holders'}` fail-open，TPA 门形同虚设。已按 JS `getTokenState` 口径修复（plain object map 由 `FaStateView::from_jsval` 解析）。
- **真实缺陷 B（实时口径）**：`AbstractEngine::fa_state_jsval` / `FaTokenSnapshot` 同样缺上述字段。新增 `FaWalletState` + `EngineFa::wallet_state`（默认 `None` 不影响测试假 FA），在 `FactorAggregator` / `SharedEngineFa` 实现并从 `TokenState` 读取，`fa_state_jsval` 合并输出。
- **真实缺陷 C（预载计数/日志）**：`RuntimeTpaPort::preload_token_profiles` 对累计返回值 `preload_tpa_token_profile_rows` 做 `cache +=`，多 chunk 重复累计；已改为赋值。补 JS 既有日志 `TPA 门 token 分类预载: N token → cache M` 与关载日志 `🧹 跳过 TPA 门预载与钱包索引（无激活点位类型 tpaCheck=active）`。
- **测试参数化缺失**：`build_backtest_strategy_bundle` / `resolve_strategy_pack` / `point_types()` 分类全部硬编码静态注册表，无法在不改生产注册表的前提下通过生产路径开启 TPA。已加 `_with_registry` / `_registry` 变体与 `PointTypeRuntime::from_owned`，默认行为不变。

## 2. 参数化开启方式（测试/实验级，生产默认不变）

- 新增接缝（全部默认 `None` → 内嵌 `point_types()`，逐字保持现行生产行为）：
  - `richer-strategy::strategy::point_type`：`PointTypeRuntime::from_owned(Vec<PointTypeEntry>)`（内部 `Cow`，静态 `point_types()` 仍借用）；`*_for` 辅助函数（`resolve_point_type_override_for` / `effective_point_type_active_for` / `assert_leg_point_type_bindings_for` / `resolve_point_type_card_quota_for` / `resolve_engine_premise_for`）。
  - `pack::resolve_strategy_pack_with_registry(..., Option<&[PointTypeEntry]>)`（原 `resolve_strategy_pack` 委托 `None`）。
  - `richer-engine::abstract::strategy_pack::resolve_strategy_pack_with_gate0_registry(..., Option<&[PointTypeEntry]>)`（原函数委托 `None`）。
  - `richer-backtest::init::build_backtest_strategy_bundle_with_registry`（原函数委托 `None`）；`tpa_load_active` 使用同注册表；`BacktestRuntime::set_point_type_registry`（分类/前提评估器使用同注册表）。
  - `richer-cli::backtest_prod::ProdBacktestEngine::with_point_type_registry(Vec<PointTypeEntry>)`：生产装配路径（pack 解析、Gate0、TPA load gate、分类、门层）统一注入。
- 测试内构造：克隆 `point_types()`，在 `normal` 之前插入测试专用 probe 类型（`condition: "currentPrice > 0"`；policy `factorCheckArms:"skip", actFront:"pass", cheatCheck:"skip", buyPoint:"skip", tpaCheck:"active"` 或省略 `tpaCheck`），产物无任何生产注册表改动；可叠加实验级 `config.pointTypes.active` 覆盖验证激活表裁剪。

## 3. E2E 覆盖（`richer-cli/tests/m2_cli_prod.rs`，生产 `BacktestApp` + `ProdBacktestEngine` + `ReplayEngine` 路径）

| 测试 | 场景 / 断言 |
|---|---|
| `prod_engine_tpa_active_hit_e2e` | `zhuang_dumped` 命中：TB 事件 4 个钱包 + 历史 clean token；断言 pointType=`tpa_e2e_probe`、`gateLayer.pass=false/primary={tpa,tpa_gate_zhuang_dumped}`、`tpaGate` 投影字段（不含 conviction 明细）、`factorCheck.gates` 的 `tpa_position` 行 hit/activated/blocked/code/value、**整张 `tpaFactors` 快照与 JS oracle 逐位相等**、`tpaRow` 与 JS oracle 相等、信号 `execution_status=failed` + reason、无成交；预载/wallet 索引日志、token_profiles 5 列/no-limit、无 `[ERROR]` |
| `prod_engine_tpa_active_pass_e2e` | 全指标过线：`tpaGate.status=assessed/pass=true/hit=false/code=null`、`tpa_position` 行不拦、`tpaFactors` 值对照 JS oracle（conviction）、`execution_status=executed`、买单成交 |
| `prod_engine_tpa_activation_pruning_and_skip_e2e` | ① 注册表同时激活 skip 类型（先）+ tpa 类型（后）：分类得 skip → `tpaGate.status=policy_pass/policy=tpaCheck:skip`、无 `tpaFactors`、**无 `tpa_position` 行**、即使 hit 型数据也放行成交（证明 T447 未调用 TPA），但 `tpa_load_active=true` 仍预载/注索引；② 实验级 `pointTypes.active` 关闭唯一 tpa 类型 → `tpa_load_active=false`：跳过日志、**零 token_profiles 请求**、无钱包索引日志、信号照常通过 |
| `prod_engine_tpa_insufficient_data_and_fail_open_e2e` | ① 全钱包净持仓 ≤0：`tpaGate.status=insufficient_data/pass=true/reason=no_positive_holders`、行 `数据不足（fail-open 放行）`/code `insufficient_data`/不 blocked、无 `tpaFactors`、放行成交；② `tpaGate.walletScore=null` 触发 scorer TypeError：`status=fail/pass=true/reason=Cannot read properties of null (reading 'strategy')`、行 `计算失败（fail-open 放行）`/code `fail`、无 `tpaFactors`、放行成交 |
| `prod_engine_tpa_empty_profiles_and_wallet_history_e2e` | 空 `token_profiles` 表：预载缓存写 null（`2 token → cache 2`，不报错）；历史 token `0xhist` 未分类被计入 walletHistory：`TPAPre_walletHistoryScore/Top3Score/Holders` 与 JS oracle（0.989 / 0.995 / 1）一致，同时 TPA 照常命中 |
| `prod_engine_tpa_preload_chunk_failure_warn_e2e` | 150 tokens 分 2 chunk（100+50），首 chunk 注入 500 `chunk boom`：断言 2 次请求、首含标记地址、`WARN token_profiles 批量查询失败（100 token）: chunk boom`、`TPA 门 token 分类预载: 150 token → cache 50`、钱包索引日志（补 block_time=1）、实验 `completed`、无 `[ERROR]` |
| `prod_engine_tpa_active_loopback_http_e2e` | 同 hit 装配但全部 PostgREST 请求经真实 HTTP（`SafeCurlTransport` → `LoopbackServer` 127.0.0.1），断言命中拦截、`tpaFactors` 等于 JS oracle、预载日志与 HTTP `token_profiles` 请求、无 `[ERROR]` |

另：`richer-engine/tests/m5_tpa_fa_state.rs` 锁定 `FactorAggregator::wallet_state` 输出（net tokens / total buy-sell token）。

## 4. JS oracle 对照

- 既有 `m3_tpa_sell_fixtures_parity` 继续全绿（`tpa-conviction.json` 153 ops + `tpa-gate.json` 204 ops 等，合计 805）。
- 新增 `scripts/rust-parity/record-m2-tpa-active-oracle.cjs`（调用真实 `src/market-analysis/tpa-conviction.js` / `tpa-gate.js`，编码沿用 `core-fixture-codec.cjs`，TZ=UTC/frozen clock）→ `rust/fixtures/analysis/tpa-sell/tpa-active-oracle.json` **49 cases**；新增 `richer-analysis/tests/tpa_active_oracle.rs` 逐案对拍，覆盖：
  - E2E hit/pass 同源 tick/net 的 `computeConviction`、`evaluateConvictionGate`、`evaluateTpaGate`、`buildTpaGateRow`、`buildTpaFactorsSnapshot`；
  - hit 顺序四分支优先级与恰线（`top1HoldFrac` 0.799999/0.8、`zhuangStrength` 65、`retailWillingness` 60、`convictionScore` 60）、NaN/±Infinity/缺失对象/`available` 类型错误；
  - conviction 组件：topN/bigShare/retailCountRef/top3BuyBnbRef/recentWindowSec/minTickBnb 覆盖、retail 留存/广度/承接率/近期卖压、dust/asOf/窗口闭区间边界、钱包回退优先级与排序平手、卖先买后、top1 无账本 fail-open(retention=1)、5 种 unavailable 原因与优先级；
  - walletHistory：多历史 token（5x/2x/1x）、类别剔除、outlier 严格 true、当前代币不计、asOf 边界、disabled、空表 E2E 场景及 aggregate（top3 原始索引/非正净持仓跳过）；
  - 配置解析默认/覆盖/非法 throw、`evaluateTpaGate` 非法 `convictionLines` throw、gmgnExempt 覆盖 conviction、legacy 回滚。
- E2E 生产 metadata（`tpaFactors` / `tpa_position` 行 / `tpaGate` 投影字段）直接与上述 fixture 的 JS expected 比较，避免仅靠手写常量。

## 5. 测试与检查

- 命令：`source "$HOME/.cargo/env" && cargo test --manifest-path /private/tmp/rm-tpa-e2e/rust/Cargo.toml -p richer-analysis -p richer-backtest -p richer-engine -p richer-cli --offline`
  - 按任务说明临时复制 untracked `config/strategy-packs/trading-standard-v1.json`（测后删除；否则原有 `tools_cli7` 因缺文件失败，与本次改动无关）。
  - 结果：`**1191 passed / 0 failed / 2 ignored**（139 个 test result 行，`EXIT=0`；含新增 `m2_cli_prod` 7 个 TPA E2E、`tpa_active_oracle` 1 个用例集 49 cases、`m5_tpa_fa_state` 1 个）`
- 警告：`RUSTFLAGS="-D warnings" cargo check --manifest-path ... --tests -p richer-analysis -p richer-backtest -p richer-engine -p richer-cli --offline` → `**通过，0 warning**（exit 0）`
- 静态扫描（新增/修改生产代码）：无 `unwrap/expect/panic!/unsafe/SystemTime/.round()`；无新增 crate。
- 无新增外部依赖；新增测试文件/夹具/生成脚本均为离线零 DB 零网络。

## 6. Tamper 反证

对生产代码临时注入 6 项篡改（跑对应测试后立即还原；还原后与备份逐字节比对一致），全部被新增测试捕获（失败）：

| # | 篡改内容（临时） | 目标测试 | 结果 |
|---|---|---|---|
| T1 | `richer-strategy/src/strategy/gate_activation.rs`：`resolve_gate_activation` 强制 `tpa="skip"`（激活绕过） | `prod_engine_tpa_active_hit_e2e` | **失败**（`gateLayer.pass` left `true` ≠ right `false`） |
| T2 | `richer-analysis/src/factor_checks/gate_layer.rs`：`decide_gate_layer` 的 `insufficient_data`/`fail` 分支置 `tpa_pass=false`（破坏 fail-open） | `prod_engine_tpa_insufficient_data_and_fail_open_e2e` | **失败**（`execution_status` left `null` ≠ right `"executed"`） |
| T3 | `richer-analysis/src/tpa_conviction.rs`：`convictionScore = 0.6*zhuang + 0.4*retail`（conviction 公式） | `m2_tpa_active_js_oracle_parity` | **失败**（oracle diff） |
| T4 | `richer-backtest/src/prod.rs`：`RuntimeTpaPort` chunk 查询错误 `continue` → `return Err(e)`（预载失败改 fail-fast） | `prod_engine_tpa_preload_chunk_failure_warn_e2e` | **失败**（进程 rc left `1` ≠ right `0`） |
| T5 | `richer-analysis/src/factor_checks/gate_layer.rs`：`build_gate_layer_rows` 无条件生成 TPA 行（破坏 T447 激活集裁剪） | `prod_engine_tpa_activation_pruning_and_skip_e2e` | **失败**（skip 类型出现 `tpa_position` 行） |
| T6 | `richer-analysis/src/tpa_conviction.rs`：`evaluate_conviction_gate` 交换 `zhuang_dumped` / `weak_zhuang` 顺序（hit 顺序） | `m2_tpa_active_js_oracle_parity` | **失败**（`gate_order_dumped_beats_weak` 等 oracle diff） |

## 7. 残余缺口（如实）

- 生产注册表仍无任何 `tpaCheck:'active'` 类型（dormant 默认；本次未改注册表/策略包/默认激活状态；开启仅经测试注册表参数化）。
- 未在 182 上跑真实大窗口/真实 DB 的 TPA active 回测（无 DB/外网约束）；仅 loopback fake PostgREST 与内存夹具。
- `RuntimeTpaPort::preload_token_profiles` 仍逐 chunk 串行（JS 8-worker 并发的既有差异）；内部 `preloadTokenProfiles` 服务日志未输出（仅补引擎外层日志）；`preload_tpa_token_profile_rows` 对已在缓存 token 的过滤由 service 承担，当前 backtest 仅一次预载无影响。
- `BacktestRuntime` 构造 `TpaGateService` 仍用默认 `TpaDeps`（`FixedClock(0)`、`NoopLogger`）：回测 `anchorMs` 显式传入故决策不受影响，`durationMs` 恒 0（JS 为墙钟耗时，非确定性字段；oracle 以 0 固定）；`ensure_ticks_block_time` 已保证无缺 `block_time` 行，故 `setWalletTicksIndex` 告警不触发。
- Rust 实时引擎（M5）尚未接线 TPA 的 live tick 缓冲初始化/预载/逐笔 ingest/裁剪（`initWalletTicksBuffer`/`preloadRecentWalletTicks`/`ingestWalletTick`/`trimWalletTicksBuffer`）；本次只修复 `fa_state_jsval` 实时 FA 字段暴露（`wallet_state`），live TPA 生效仍为后续 M5 工作。
- 未标完整 Gate 2 / M2-T9 完成；未改 `divergence.json`、QA 报告原文、生产注册表、策略包与默认激活表。
