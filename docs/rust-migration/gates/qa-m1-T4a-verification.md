# QA 验证报告：M1-T4a `richer-fa` 核心骨架 + 基础因子（38 键）

- 审阅人：rm-qa（独立 QA）
- 日期：2026-12-24
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；已核对 `src/services/FourMemeFactorAggregator.js`、`src/market-analysis/launch-price.js`、`src/trading-engine/pre-check/aggregator-routers.js`、`src/market-analysis/cheat-grade.js`、`src/market-analysis/buy-point-snapshot.js`、`src/market-analysis/sell-point-type-router.js`、`src/market-analysis/mm-shape-monitor.js`、`src/market-analysis/entry-small-sell-bundle-exit.js`、`src/trading-engine/core/burst-cooldown-exit.js`、`src/trading-engine/TrendDetector.js`、`src/trading-engine/HolderTrendDetector.js` 在 `093732b3..HEAD` 无 diff。
- 被测对象：
  - `rust/crates/richer-fa/src/**`（`beb0f0c6` 实现；最新提交 `0b0ea7be` 对 `state.rs`/`util.rs` 的 `.expect()` 适配亦纳入审查；当前 HEAD `fe28461a` 仅改 docs）
  - `rust/crates/richer-fa/tests/{t4a_fixtures_parity,t4a_units}.rs`
  - `rust/fixtures/fa/t4a/*.json`（27 文件）
  - `rust/crates/richer-fa/Cargo.toml`
- 对照规格：`docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4a.md`
- 方法：在仓库工作树执行指定 `cargo test`；另基于 `git archive HEAD` 干净快照复跑（避免并行会话脏文件影响）；独立用真实 JS 源码（零 DB/零网络）重算全部 fixture 与抽查；生成最小反例探针验证未覆盖边界。不修改被测代码、不 commit。

## 结论摘要

**结论：FAIL（主体功能与 27/27 fixtures / 2964 ops 对拍通过，但存在 1 项硬性静态验收违规 + 4 项可复现的 JS/spec 语义偏差，均给出最小反例与行号）**

| 项 | 结果 |
|---|---|
| `cargo test -p richer-fa -- --nocapture` | 全绿：fixture parity 2 tests（27/27 fixtures、2964 ops）、单测 15、ignored 0；零警告 |
| fixtures skip/jsOnly/忽略 | 无：27 个 JSON 无 `jsOnly`/`skip` 字段，无 `#[ignore]`，parity 无跳过逻辑 |
| 真实 JS oracle 重算 | 27/27 fixtures expect + events 0 diff；`fixtureSha256` 全可重算；`sourceSha256` 11 文件匹配当前 JS；独立不走 dev harness 抽查 8 fixtures 0 diff |
| 38 键 + 23 渐进键 / 56 默认值 | 通过：38 键 sha `241ae419…05ba`；空实例 61 键、preFilter 出窗 23 键且 skipped+1；56 项默认值逐位一致 |
| 状态字段（284 JS 字段） | 通过：全部字段存在且空态初值逐项一致（Rust 多 7 个 §3.3.1 惰性字段）；默认快照白名单 73 项逐项同序 |
| 写点顺序 / defer / chainLate / preFilter / 生命周期 / P0 缓存 / 事件 / 多实例 | 主路径核对通过（详见 §3） |
| 依赖边界 / 禁 API | 依赖仅 `richer-core` + `serde`/`serde_json`/`indexmap`；无 DB/网络/`SystemTime`/`std::time`/`unwrap()`/TODO；**但有 2 处 `expect()` 违反验收项 10** |
| 发现偏差 | **5 项 blocking（见 §4），另有非阻塞边界/残余（见 §5）** |

---

## 1. 执行命令与结果

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-fa -- --nocapture
```

- `t4a_all_fixtures_parity`：**27/27 PASS**；逐 fixture ops 总计 **2964**；events 总计 **11**（basic-001 5、defer-001 6）。
- `t4a_fixture_projection_metadata_matches_keys`：通过，逐文件断言 schemaVersion=1、`projection.sliceKeys` 与 38 键顺序一致、sha256=`241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba`。
- `t4a_units`：**15 passed / 0 failed**；lib/doc 0 tests；**0 ignored**；`richer-fa` 编译零警告。
- 另在 `git archive HEAD` 干净快照（`/tmp/rm-qa-t4a-head`）复跑，结果同上（0 failed）。仓库工作树曾短暂含并行会话未提交的 `richer-core` 改动导致首轮编译错误；该改动已由并行提交清理，当前工作树指定命令全绿。快照中 `richer-core` 其余测试因归档缺 `src/**/*.js` 无法运行，不属 T4a 结论。

### 1.1 fixtures / 断言真实性核查

- 枚举统计：27 JSON、2964 ops、467 expect 键、11 events；文件列表与 spec §9.2 必含项逐项对应（多出 `fa-t4a-prune-helpers-001`）。
- 无静默跳过：`t4a_fixtures_parity.rs` 无 `continue`/条件过滤/`jsOnly` 分支；遍历目录下全部 `.json`，失败即 panic 汇总。
- 比较器：`compare_json`（非浮点/结构/数组序/缺失≠null 严格；整数 exact；浮点 abs/rel ≤1e-9）；额外 `check_rounded_keys_exact` 递归对 `tradesPerSecSinceLaunch`/`freshWalletHoldPct`/`buyCountRatioPct` 做 `f64::to_bits()` 位级校验（expect 与 events 两侧都跑）。
- events 为真实整体比较：逐条比较 `{instance,name:"factorsUpdated",tokenAddress,tick(8 字段),factors(38 键投影)}` 且顺序敏感；`emitFactors:false` 用例 events 为 `[]`。
- 未发现硬编码：`src/` 无 fixtureId/地址/期望常量特判；`fa-t4a-*` 仅出现在 tests/docs。

## 2. 独立 JS oracle 重算（零 DB / 零网络）

### 2.1 全量真实 JS 回算

用 `scripts/rust-parity/fa-t4a-fixture-harness.cjs` 对全部 27 个 fixture 重新执行真实 JS 源码（每个 fixture 重新 require FA）：

- expect：**27/27 与落盘期望 0 diff**；
- events：**27/27 0 diff**；
- `fixtureSha256`：27/27 按 `JSON.stringify(obj,null,2)` 重算一致；
- `sourceSha256`：11 个 JS 源文件实测 sha 与 fixture 记录一致；
- `jsOracle`：keys-001 记录 JS 空实例 490 键 + sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`，fixture expect 为 T4a 61 键子集；keys-prefilter 记录出窗 23 键、含 0 区间 490 键、skipped=1/2，与 expect 一致。

### 2.2 不走 dev harness 的直接 JS 抽查

另用自写的最小 op 执行脚本（直接 `require` FA，不经 `fa-t4a-fixture-harness.cjs`）重算：`default-001`、`basic-001`（含 5 条 events）、`holders-001`、`chainlate-001`、`wash-001`、`errors-001`、`prune-001`、`trigger-facade-001`：**逐项 0 diff**；keys 两个 fixture 的 490/61 与 23/23 + skipped 计数亦直接复现。

### 2.3 JS 现有 oracle 测试未被破坏

已运行与 T4a 相关的 17 个零 DB JS 单测：15 个全过；两项为 spec §11.4 已注明的基线既有源码锁红：

- `_test_fresh_wallet_hold`：11 通过 / 1 失败（E1 源码锁，行为 A–D 过）；
- `_test_mcap_bnb_domain`：13 通过 / 1 失败（F3 源码锁 `3 !== 1`，行为 A–E 过）。

其余：`token_age_sec` 43/0、`holders_ex_dust` 21/0、`lifetime_volume_keys` 15/0、`fa_wallet_denomination` 62/0、`fa_prefilter` 40/0、`live_prefilter_parity` 24/0、`fa_deferred_wallet_feeding` 49/0、`graduation_sell_and_anchor` 47/0、`gang_graduation_progress` 23/0、`backtest_fa_prune` 55/0、`launch_price_p0` 13/0、`sybil_cluster_factor` 31/0、`wash_wallet_arm` 24/0、`fourmeme_fa_factors` 42/0、`circ_denominator_cap` 19/0。

## 3. 独立实现审计（抽查要点）

- **状态字段**：`new FA` 空 state 284 键与 Rust `TokenState`（284 + `tokenAddress`/`createdAtMs` + 7 个惰性字段）逐字段映射无缺；全部初值（含 `_eprPeakSeq=-1`、`_runningMinAfterFirst9sBnb/Bnb=Infinity`、`dataCollectionRound=1` 等）逐项比对一致；73 项默认快照白名单顺序/内容与 JS harness 一致，encode/patch 覆盖全白名单。
- **56 默认值**：JS `FourMemeFactorAggregator.FACTOR_PARAM_DEFAULTS` 与 Rust `FactorParams::default()` 逐键数值一致（56/56）。
- **38 键公式**：逐键对照 JS `_buildFactorMap` 全量路径与 `_addT4aFactors`/`_buildSubset...` 片段：`platform/age/tokenAgeSec/sinceFirstTradeSec`、价格回退 `firstPriceBnbLocal`、`currentPrice/highestPrice/drawdown/earlyReturn/riseSpeed`、`txVolumeU24h/tvl`、计数/`uniqueTraderCount`（trader 口径）/`buyWallets`、`lifetime*` 实例 Map、`freshWalletHoldPct`（toFixed(2)、`_isFreshWallet` 原样大小写 quirk）、`holdersExDust`（首可靠价固化重扫）、`holdersExSybil`（lowercase 匹配正净）、`graduationProgress`（fourmeme/flap/gang 分支、`??15`、`_gradFundsThresholds`）、`buyCountRatioPct`/`tradesPerSecSinceLaunch`（toFixed/parseFloat、负龄/0 龄 null）、`washWalletCount`（≥0.02 双向）均逐语句一致。
- **写点与顺序**：`processTick` 价格段（字段更新、隐含汇率/资金、platform/quote 回填与 poolInflow、计数、直接路径 wash、totals/lifetime、首块脉冲与首块累计、uniqueTraders、chainLate 复合水位（含 `<=` 与 null logIdx 比较）、outlier 比较网络逐字移植 3/4/5 分支、可靠价链、`_firstBuyPriceBnb/_firstTradeAtMs`、`_minRelPriceBnb`、flap 35 笔 P0 拟合、`_tradedBlockPrices` 同块末价/新块 push/60→40 裁剪/count 与实例 Map 同步、`lastTickAt` `Math.max` 防回拨、build/emit 顺序）与 JS 一致。
- **钱包段 / defer**：`_applyWalletAggregation` T4a 子集顺序（dev 创建交易自买、`_totalTrades`、净持仓/fresh/`holderCount`/`holderCountExDust`、K 组、defer wash、`_circTokens`）一致；两阶段价格版滞后与 wallet 版补全 fixtures 覆盖；乱序收敛 fixture 0 diff。
- **生命周期/缓存**：`registerToken` 字段规则与 write-once、prune 重挂/覆盖边界、`pruneStaleTokens` 严格 `>`/保护集/稳定排序/容量、`_perTokenLaunch` 三分支、`setLaunchPriceBnb`、`noteGraduation`、`_graduationFunds*`、`_fitFlapP0` 指纹/SHA1（含标准向量）/缓存命中与写失败 warn、`_loadFlapP0Cache`（UTF-16 行长、`line[40]==' '`、Number 解析、重复覆盖保位、ENOENT）均与 JS 一致（除 §4 B3）。
- **preFilter / getFactorKeys**：`setPreFilter` 语义、`shouldSkipTickBuild` 与 `_buildFactorMap` 共用 `in_any_range` 且同点计数、`getFactorKeys` 探针走完整构建（出窗 23 键 + skipped+1、不写 `_states`、不增 stats）均通过 fixtures/单测。
- **多实例/共享**：实例级 Map 独立（lifetime/块链/计数/阈值学习/缓存），模块级 fresh/sybil/名单经 `SharedFaState` 共享；双实例隔离 fixture 通过。
- **依赖与禁 API**：`cargo tree -p richer-fa --depth 1` 仅 `richer-core` + `indexmap`/`serde`/`serde_json`；`src/` 无 `SystemTime`/`std::time`/网络/DB/`std::process`/`unwrap()`/`f64::round()`/`format!("{:.`/TODO/unimplemented!；**唯一静态违规为两处 `.expect()`（B1）**。

## 4. Blocking 清单（最小反例/行号）

### B1（硬性静态验收）生产代码 2 处 `.expect()`

- 位置：`rust/crates/richer-fa/src/state.rs:16`、`rust/crates/richer-fa/src/util.rs:56`（`0b0ea7be` 适配 `jsnum::max` 改 `Result` 时加入）。
- 规格：M1-T4a spec §11.10 明确「静态检查 ./生产代码无 `unwrap()`/`expect()`…（可 grep）」。
- 说明：`jsnum::max(&[JsValue::Number…])` 当前不会返回 Err，但 `expect` 仍构成验收硬性违规。建议改 `match` / `unwrap_or(f64::NAN)`（按实际不可能分支处理）并去除生产 `expect`。

### B2（factorParams 非法值严格复刻）`substantialTickBnb` 字符串/布尔被 ToNumber 后误接受

- 位置：`config.rs:202-213`（`with_overrides` 对所有值先 `value_to_number`），`config.rs:191`、`lib.rs:106-110/136-142`（构造后 `set_substantial_tick_bnb` 用 f64 判 `is_finite && >0`）；JS `FourMemeFactorAggregator.js:1505` + `setSubstantialTickBnb` 用不转型的 `Number.isFinite(v) && v > 0`。
- 规格：§4.2「浅合并；未校验类型」、§7.3 item 3「null/undefined/字符串/NaN 可覆盖数值…严格复刻：不得因强类型纠错非法值」、§12 Q4。
- 最小反例（已生成探针 fixture 与 JS 实测）：
  - config `{fourmemeWs:{maxTrackedTokens:300,factorParams:{substantialTickBnb:"0.5"}}}` → JS `getInstanceState.substantialTickBnb = null`；Rust = `0.5`。
  - `factorParams:{substantialTickBnb:true}` → JS `null`；Rust = `1`。
- 影响：`getInstanceState` 可观测差异；该字段为 T4b 水位阈值来源，会改变后续切片行为。修复：该键合并保留 JS 原值类型（非 JSON number/`$jsNumber` 一律按 `Number.isFinite` 非 number 处理即置 null），不要先整体 ToNumber。

### B3（`_fitFlapP0` 指纹契约）缺失/`null` 字段的 JS 字符串化未复刻

- 位置：`types.rs:444-481`（`FlapFitTick::from_json` 缺失数值→`NaN`、`null`→`value_to_number`=0；`to_js_value` 把 None 一律 `Undefined`）、`flap_p0.rs:122-130`（指纹基于该类型）；JS `FourMemeFactorAggregator.js:1697-1706` 直接拼接 `t.trade_type + ',' + t.bnb_amount + …`（缺失→`undefined`、`null`→`null`）。
- 规格：§3.5.5 明确列出指纹字符串化规则「数字按 number_to_string…`undefined`→`"undefined"`、`null`→`"null"`」。
- 最小反例（探针 fixture，cache path `__TMP__`）：
  - tick 缺 `bnb_amount`：JS 缓存行哈希 `573ee7bfb4a18e0249224af095974a028696a8bc`；Rust `e4a6dd5d217f8adc741f4c7c501fa333caccfea7`（p0 值相同，哈希/缓存键不同）。
  - tick 字段 `trade_type:null, bnb_amount:null`：JS 哈希 `3d6939a0ff417e19a9924857f806aa7196b4289f`；Rust `8ddce937f1f4544975d84d848031a656dbe0c3eb`。
- 影响：非法/残缺 tick 的跨进程 P0 缓存命中与文件内容不一致；真实 `processTick` 产出的 35 笔 tick 字段完整，但 `fitFlapP0` op/`_fitFlapP0` 公开方法按 spec 应逐字复刻。修复：指纹直接基于原始 tick JSON/JsValue 字段（区分缺失/null），或 `FlapFitTick` 保留 JsValue 字段。

### B4（状态快照/patch 语义）惰性字段 `null` 与 `undefined` 被合并

- 位置：`encode.rs:274-289`（`_recentCumBnb/_recentCumStartTs/_rtArrivalSeq/_bcRing` 的 `None` 一律编码 `$jsUndefined`）与 `encode.rs:544-551`（`decode_opt_f64/decode_opt_i64` 将 `null` 与 `$jsUndefined` 都映射 `None`；`_bcRing` 非数组一律 `None`）。
- 规格：§9.1 patchTokenState「按解码值赋值（`Object.assign` 语义）」、§3.3.1 状态快照区分 undefined；JS §3.3.1 初始 undefined，但被 patch 为 `null` 时值为 `null`。
- 最小反例（探针 fixture）：`patchTokenState {_recentCumBnb:null,_recentCumStartTs:null,_rtArrivalSeq:null,_bcRing:null}` 后 `getTokenState` 读 4 键 → JS 全 `null`；Rust 全 `{"$jsUndefined":true}`（4 项 type-mismatch）。
- 影响：仅通过 `patchTokenState` 路径可观测（生产写入前为 undefined、写入后为数值/数组）；但它是 T4a 验收 schema 的正式状态观测 op。修复：对惰性字段用 `Option<Option<…>>` 或原值 JsValue 保留 null/undefined（`_bcArm` 已采用 Option<Value> 区分，见 encode.rs:553-560）。

### B5（状态字段一致性）`patchTokenState.tokenAddress` 后 `_lifetimeVolumes` 键与 JS 不一致

- 位置：`process_tick.rs:210-213` 用 map key `token_address` 写 lifetime；`factor_map.rs:191` 用 `state.token_address` 读；JS `FourMemeFactorAggregator.js:2562` 写/`_buildFactorMap` 读均用 `state.tokenAddress`。
- 规格：§9.1 `tokenAddress` 在白名单且 patch 可改；§7.2 `lifetimeBuyVolumeBnb/lifetimeTradeVolumeBnb` 公式依赖 `_lifetimeVolumes`。
- 最小反例（探针 fixture）：register `0xold` → `patchTokenState {tokenAddress:"0xnew"}` → `processTick(token_address:"0xold", bnb_amount:0.01)` → `buildFactorMap("0xold")`：
  - JS：`lifetimeVolumes` 键 `"0xnew"`，两 lifetime 键 `0.01`；
  - Rust：键 `"0xold"`，两 lifetime 键 `0`（`inst` 与 `pt.factors` 共 5 处 diff）。
- 影响：patch-only 边界（正常流程 map key 与 state.tokenAddress 一致）；但属状态字段一致性偏差。修复：lifetime 写点使用 `state.token_address`（与 JS 同源）。

## 5. 非阻塞风险 / 残余观察

1. **事件 tick `trade_type: null` vs 缺失**：JS event 保留 `trade_type:null`，Rust `FaTick` 以 `Option<String>` 将两者都编码 `$jsUndefined`（`types.rs:155, 384-389`）。属 §12 Q10 typed boundary（生产/现有 fixtures 只给字符串或缺失）；建议登记 divergence 或保留 null 标记。
2. **`js_dirname` 极端路径**：Node `path.dirname("//a")==="//"`，Rust `flap_p0.rs:77-102` 返回 `"/"`；常规缓存路径一致（fixtures 覆盖正常/尾斜杠/空/无目录）。
3. **`getFactorKeys` parity harness 过宽**：`t4a_fixtures_parity.rs:702-739` 在实际键数 ≥38 时仅断言包含 38+23 后返回并集而非与实际键集逐项相等；当前实现确实恰返回 61 键，但该写法未来可能掩盖多出的键。建议改为断言实际排序后 == 并集。
4. **`resetShared` 旧实例语义**：JS harness 重新 require 模块（旧模块 fresh 变为 injected=true 空集），Rust harness 换新 `Arc<SharedFaState>`，旧实例保留旧 Arc；现存 fixtures 在 resetShared 后只使用新实例，未暴露差异。spec §3.4 的 `reset_for_test` 默认态语义与 JS harness reload 并不完全同构，后续建议明确。
5. **构造器未建 TrendDetector/HolderTrendDetector 占位**：spec §4.3 步骤 10/11 列出，T4a 无任何可观测消费，T4c 需补齐；非 T4a 行为缺口。
6. **182 大历史 fixture 缺失**：`docs/rust-migration/fixture-index.json` 为空，spec §9.2 的 `fa-large-t4a-*`（182 历史窗口）尚未生成/登记；本地 27 fixtures 全通过，但历史窗口逐 tick/性能基线（§11.10「T4i 前记录每 tick 基线」）尚未交付。
7. **dev 报告/OPEN 项**：仓库中未发现独立 T4a dev 报告文件，提交信息未列 OPEN 项；spec §12 Q1–Q20 已全部落地（源码无 TODO/未实现分支），§11.4 旧 JS oracle 重放已由本 QA 独立运行验证与 fixtures 覆盖。建议后续补一份 dev 报告记录重放范围与基线红处理。

## 6. 复现要点（最小探针）

- 探针 fixture 由真实 JS harness 执行同一脚本生成（`config/ops` 按 §9.1 编码，`projection` 为 38 键 sha `241ae419…`），加入临时副本的 `rust/fixtures/fa/t4a/` 后运行：
  - `qa-probe-subst-string` / `-bool`：见 B2；
  - `qa-probe-p0-malformed` / `-null`：见 B3（`readCacheFile` 对比文件行哈希）；
  - `qa-probe-null-patch`：见 B4；
  - `qa-probe-patch-tokenaddr`：见 B5。
- 所有探针均在 `/tmp` 干净快照内运行，未写入仓库；仓库内 fixtures 与源码保持原样。

---

**最终结论：FAIL（需修复 §4 B1–B5 后复验；主体 27/27 fixtures / 2964 ops 与真实 JS oracle 对拍 0 diff 已确认）**
