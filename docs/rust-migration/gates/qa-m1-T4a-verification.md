# QA 验证报告：M1-T4a `richer-fa` 核心骨架 + 基础因子（38 键）

- 审阅人：rm-qa（独立 QA）
- 日期：2026-12-24（初验 FAIL → 修复复验 PASS）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；已核对 `src/services/FourMemeFactorAggregator.js`、`src/market-analysis/launch-price.js`、`src/trading-engine/pre-check/aggregator-routers.js`、`src/market-analysis/cheat-grade.js`、`src/market-analysis/buy-point-snapshot.js`、`src/market-analysis/sell-point-type-router.js`、`src/market-analysis/mm-shape-monitor.js`、`src/market-analysis/entry-small-sell-bundle-exit.js`、`src/trading-engine/core/burst-cooldown-exit.js`、`src/trading-engine/TrendDetector.js`、`src/trading-engine/HolderTrendDetector.js` 在 `093732b3..HEAD` 无 diff。
- 初验对象：`beb0f0c6`（实现）+ `0b0ea7be`（core jsnum 改 `Result` 后 `.expect` 适配）→ 初验 FAIL（5 项 blocking，见 §4）。
- 复验对象：`77bacfed`（`fix(richer-fa): M1-T4a QA 5 项 blocking 修复`，仅改 `rust/crates/richer-fa/**`）；复验时 HEAD `77bacfed`。
- 被测对象：`rust/crates/richer-fa/src/**`、`rust/crates/richer-fa/tests/{t4a_fixtures_parity,t4a_units}.rs`、`rust/fixtures/fa/t4a/*.json`（27 文件）、`rust/crates/richer-fa/Cargo.toml`。
- 方法：仓库工作树执行指定 `cargo test` + 独立干净快照（`git archive HEAD` 到 `/tmp`）复跑；独立用真实 JS 源码（零 DB/零网络）重算全部 fixture、直接复查 5 项修复；在 `/tmp` 快照生成 18 个临时边缘探针 fixture（真实 JS oracle）与 Rust 对拍；源码静态扫描。不修改被测代码、不 commit。

## 结论摘要

**结论：PASS（初验 5 项 blocking 均已闭合；27/27 fixtures / 2964 ops 0 diff；21 单测全过；workspace 全绿）**

| 项 | 复验结果 |
|---|---|
| `cargo test -p richer-fa --offline -- --nocapture` | 全绿：fixture parity 2 tests（27/27 fixtures、2964 ops）、单测 **21**、ignored **0**、编译零警告 |
| `cargo test --workspace --offline` | 全绿（richer-core 108/8/8/2、richer-fa 2+21、richer-strategy/其余 crate 全过；非 richer-fa 既有 1 ignored 不影响） |
| fixtures skip/jsOnly/忽略 | 无：27 个 JSON 无 `jsOnly`/`skip` 字段，无 `#[ignore]`；getFactorKeys 全量路径已增严格断言 actual==61 |
| 真实 JS oracle 重算 | 27/27 fixtures expect + events 0 diff；fixtureSha256 全可重算；sourceSha256 11 文件匹配当前 JS；独立不走 dev harness 抽查 8 fixtures 0 diff |
| 初验 5 项 blocking | 全部闭合（详见 §1、§2）：静态扫描零禁用项；B2/B3/B4/B5 经真实 JS 重算与 18 个临时探针逐项 0 diff |
| 38 键 + 23 渐进键 / 56 默认值 / 284 状态字段 | 通过：sha `241ae419…05ba`；空实例 61 键、preFilter 出窗 23 键且 skipped+1；56 默认值逐位一致；JS 284 状态字段全部存在且初值一致 |
| 依赖边界 | 仅 `richer-core` + `serde`/`serde_json`/`indexmap`；无 DB/网络/`SystemTime`/`std::time`/`unwrap()`/`expect()`/`panic!`/`unreachable!` |
| 残余 | 非阻塞项见 §5；5 个建议补录 fixture 尚未入库（已由 21 单测 + QA 临时探针锚定，不阻塞 PASS，建议后续补录） |

---

## 1. 执行命令与结果（复验，HEAD `77bacfed`）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline -- --nocapture
cargo test --manifest-path rust/Cargo.toml --workspace --offline
```

- `t4a_all_fixtures_parity`：**27/27 PASS**；逐 fixture ops 总计 **2964**；events 总计 **11**（basic-001 5、defer-001 6）。
- `t4a_fixture_projection_metadata_matches_keys`：通过（schemaVersion=1、38 键顺序、sha `241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba`）。
- `t4a_units`：**21 passed / 0 failed**（原 15 + 修复新增 6：`js_math_max_semantics_no_expect`、`factor_params_substantial_tick_bnb_requires_js_number`、`flap_p0_fingerprint_missing_null_and_cache_hash`、`lazy_state_fields_preserve_null_vs_undefined`、`lifetime_volume_uses_state_token_address_after_patch`、`event_tick_trade_type_null_vs_missing`）。
- 干净快照（`git archive HEAD`）复跑结果一致。
- 禁 API 静态扫描：`grep -rn "unwrap()|expect(|panic!|unreachable!|todo!|unimplemented!|SystemTime|std::time|\.round()|format!(\"{:\." rust/crates/richer-fa/src/` → **无命中**。
- `cargo tree -p richer-fa --depth 1`：仅 `richer-core`、`indexmap`、`serde`、`serde_json`。

## 2. 初验 5 项 blocking 的复验状态

| 编号 | 原问题 | 复验结论 | 证据（代码/实测） |
|---|---|---|---|
| B1 | 生产代码 2 处 `.expect()` 违反 §11.10 | **已闭合** | `state.rs:16`/`util.rs:56` 的 `.expect` 已删除；新增纯 f64 `util::js_math_max_values`（NaN 传播、+0 胜 -0、空输入 -Infinity），`js_max2` 与 `pruneActivityEvents` 调用它；`src/` 禁用项扫描零命中；单测 `js_math_max_semantics_no_expect` |
| B2 | `factorParams.substantialTickBnb` 字符串/布尔被 ToNumber 误接受 | **已闭合** | `config.rs:209-217` 对 `substantialTickBnb` 改用 `value_strict_number_opt`，非 JS number 编码 NaN→构造 null；JS/探测实测：`"0.5"`→null、`true`→null、`null`→null、`undefined`→null、`-0`→null、`Infinity`→null、`0.5`→0.5；对应探针 fixture 与 JS 0 diff；单测覆盖 12 组 |
| B3 | `_fitFlapP0` 指纹未复刻缺失/`null` 的 JS 字符串化 | **已闭合** | `FlapFitTick` 四个字段改存 `JsValue`（保留 undefined/null/str/num/bool），`to_js_value` 走 `launch_price::flap_p0_fingerprint_text`，`fit_flap_p0_pure` 走 `fit_flap_p0_bnb_values`；`raw_json` 保留 patch/快照往返；单测 Node 23.4 锚点（case_a `9e2d18a2…`、case_b `6d99328f…`、case_c `dbed04c4…`）经 QA 真实 Node 独立重算逐字/逐位一致；缺失字段 `573ee7bf…`、null `3d6939a0…`、字符串数字 `6f2ac76a…` 探针与 JS 0 diff |
| B4 | 惰性字段 `null` 与 `undefined` 被合并 | **已闭合** | `_recentCumBnb/_recentCumStartTs/_rtArrivalSeq` 改 `Option<Option<T>>`、`_bcRing` 改 `Option<Value>`（`state.rs` + `encode.rs` `decode_lazy_*`）；初值 undefined→`$jsUndefined`、patch null→`null`、patch 数值/数组→原值、patch `$jsUndefined`→`$jsUndefined`；探针 null/undefined/值三组与 JS 0 diff；单测覆盖 5 惰性字段 |
| B5 | patch `tokenAddress` 后 `_lifetimeVolumes` 键偏差 | **已闭合** | `process_tick.rs:213-215` 写 `_lifetimeVolumes` 改键 `state.token_address`（`factor_map.rs` 读一致）；`_tradedBlockCountsByToken` 仍按参数键（与 JS L2879 一致）；探针 patch `0xold→0xnew`：JS/Rust `lifetimeVolumes` 均键 `"0xnew"`、lifetime 两键 `0.01`，0 diff；单测同锚 |

## 3. 独立 JS oracle 重算与额外边缘探针

### 3.1 全量真实 JS 回算

- 用真实 JS 源码重跑 27 fixtures：expect **27/27 0 diff**、events **27/27 0 diff**、`fixtureSha256` 全匹配、`sourceSha256` 11 文件匹配当前 JS。
- 不走 dev harness 的自写最小执行器抽查 `default-001`、`basic-001`（5 events）、`holders-001`、`chainlate-001`、`wash-001`、`errors-001`、`prune-001`、`trigger-facade-001`：**0 diff**；keys 两 fixture 的 JS 490 键 sha `07d95b24…` 与 preFilter 23/23/490、skipped=1/2 直接复现。
- JS 现有 oracle 单测：15 个全过；`_test_fresh_wallet_hold`（11/1，E1 源码锁）与 `_test_mcap_bnb_domain`（13/1，F3 源码锁）为 spec §11.4 已注明基线既有红。

### 3.2 QA 临时边缘探针（真实 JS oracle vs Rust，0 diff）

在 `/tmp` 干净快照用真实 JS harness 生成 18 个临时 fixture（未写入仓库），逐一与 Rust 对拍，全部通过（45/45 含原 27）：

- B2 7 例：`substantialTickBnb` = `"0.5"`/`true`/`null`/`undefined`/`0.5`/`-0`/`Infinity`。
- B3 3 例：缺失 `bnb_amount`、`null` 字段、字符串数字字段；对比 `fitFlapP0` 值与 `readCacheFile` 缓存行哈希。
- B4 3 例：惰性字段 patch `null` / `$jsUndefined` + `_bcArm:null` / 具体值（1.25、ts、seq、数组）。
- B5 1 例：patch `tokenAddress` 后 processTick → 38 键 + `getInstanceState`。
- 事件 trade_type 3 例：`null` / 缺失 / `5`（`trade_type` 现保留 `JsValue`，`is_buy` 仅 `=== 'buy'`；事件原样编码）。
- launchFitTicks 状态快照 1 例：processTick 推入 `trade_type` 为字符串 / `null` / 缺失三笔后 `getTokenState._launchFitTicks`。

另直接 Node 探针（不经 dev harness）复核：B2 七种输入、B3 缓存行哈希、B4 null 值、B5 `lifetimeVolumes` 键与两键值、events `trade_type` 三态，均与 Rust 输出/单测期望一致。

### 3.3 其他修复与实现审计

- 修复顺带闭合初验非阻塞项：
  - `getFactorKeys` parity 在全量路径增加 `sorted == union` 严格断言（实际必须恰 61 键），不再只在包含性上放宽。
  - `resetShared` parity 先按 JS harness 语义清旧共享面再换新 `SharedFaState`。
  - `js_dirname` 改为 Node `path.posix.dirname` 逐字算法；QA 对 21 个路径（含 `//a`→`//`、`///a/b`、`/a//b`→`/a/`、`a//b`→`a/`、`.`/`..`/空）与 Node 23.4 逐项一致。
- 状态字段：284 个 JS state 键映射与初值、73 项默认快照白名单、56 默认值、38 键公式、写点顺序、defer/乱序、chainLate、preFilter 探针副作用、生命周期/缓存、多实例共享隔离均复验一致（原轮次已逐项核对，本次 diff 仅触及上述修复点）。
- 依赖/禁用项：无 DB/网络/系统时钟/panic 宏/未实现宏/`f64::round`/`format!("{:.`；`richer-fa` 仅依赖 `richer-core` + `serde`/`serde_json`/`indexmap`。
- 未发现 fixture 期望硬编码或特判规避；`src/` 无 fixtureId/地址/期望常量。

## 4. 初验 blocking 记录（已全部闭合，留档）

1. B1 `.expect()` 两处（`state.rs:16`、`util.rs:56`）——已删，纯 f64 实现。
2. B2 `factorParams.substantialTickBnb` 建构成非法类型时 JS `Number.isFinite` 不转型语义——已按 strict number 修正。
3. B3 `_fitFlapP0` 指纹缺失/`null` 字符串化与缓存哈希差异——已保留 `JsValue` 并走 core 指纹。
4. B4 `patchTokenState` 惰性字段 `null` vs `undefined` 编码差异——已三态表示。
5. B5 patch `tokenAddress` 后 `_lifetimeVolumes` 写入键不一致——已改 `state.token_address`。

## 5. 非阻塞残余 / 后续建议（不阻塞 PASS）

1. **5 个建议补录 fixture 尚未入库**：`subst-tick-type`、`p0-malformed`、`lazy-patch-null`、`patch-token-address`、`trade-type-null`。研发已用 6 个 Rust 单测（含 Node 23.4 锚）锚定；QA 用真实 JS oracle 的 18 个临时探针逐项验证 0 diff。**结论：不需要先补 fixture 才 PASS**；建议后续把这 5 类（或 QA 探针）固化为仓库 fixture，防回归。
2. **182 大历史 fixture 缺失**：`docs/rust-migration/fixture-index.json` 为空，spec §9.2 `fa-large-t4a-*` 与 §11.10「T4i 前每 tick 性能基线」尚未交付；本地 27 fixtures + 随机流（3×~200 tick、defer/defer-order）已覆盖，但历史窗口与性能基线留待 M1-T4 后续/182 验证。
3. **构造器未建 TrendDetector/HolderTrendDetector 占位**：spec §4.3 步骤 10/11 列出，T4a 无常驻可观测消费，T4c 接入时补齐。
4. **dev 报告/OPEN 项**：仓库无独立 T4a dev 报告文件；源码无 TODO/未实现分支，spec §12 Q1–Q20 全部落地；旧 JS oracle 重放已由本 QA 独立运行与 fixtures 覆盖，建议后续补一份重放范围说明。
5. **typed 边界（§12 Q10）**：`FaTick` 其余字段仍按 typed 解码（如 `log_index` 浮点截断、`tx_hash` 非字符串等非规范输入属 Q10 边界，fixtures 不喂）；`trade_type` 本次已提升为 `JsValue` 保留 null/missing/非字符串，原残余风险已消除。

---

**最终结论：PASS（初验 5 项 blocking 全部闭合；27/27 fixtures / 2964 ops + 21 单测 + 18 个独立边缘探针 0 diff；workspace 全绿；残余项均为非阻塞）**

---

## 6. 增量复验（r3：`153a2266` + `660c3b4e`，当前 main；32 fixtures / 3065 ops）

**增量结论：PASS（`a112478f` 复验后；初轮 r3 发现 1 项非对称初始化 blocking，已闭合，见 §6.4。前次 B1–B5 修复保持闭合，5 个补充 fixture 与 32/32 对拍通过）**

### 6.1 执行与通过项

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline -- --nocapture
cargo test --manifest-path rust/Cargo.toml --workspace --offline
```

- `t4a_units`：**22 passed / 0 failed**（新增 `lazy_holder_tokens_undefined_until_wallet_segment`）。
- fixtures：**32/32 PASS**、**3065 ops**、**17 events**；新增 5 文件：`fa-t4a-lazy-patch-null-001`（10 ops）、`fa-t4a-p0-malformed-001`（44）、`fa-t4a-patch-token-address-001`（12/2 events）、`fa-t4a-subst-tick-type-001`（16）、`fa-t4a-trade-type-null-001`（19/4 events）。全量 32 位 projection sha 均为 `241ae419…05ba`、baselineCommit `093732b3`。
- 独立 JS oracle 重算全部 32 fixtures：expect + events（编码后）**32/32 0 diff**；`fixtureSha256` 全匹配；`sourceSha256` 11 文件匹配当前 JS；workspace 全绿。
- 复验 `_allHoldTokens/_freshHoldTokens` 正常路径（直接 Node 探针 + Rust）：
  - 初始：两键不在 state 键集/值为 `undefined` → `getTokenState` 编码 `$jsUndefined`（Rust 同）。
  - 首次钱包段（直推/两段 defer 均验证）：`_allHoldTokens=1000`、`_freshHoldTokens=0`（未注入 fresh）/`1000`（fresh 注入）；读点 `freshWalletHoldPct=0`/`100` 无回归。
  - patch 两键同时 `null` 后快照为 `null`、首次钱包段后 `_allHoldTokens=1000`、非 fresh 钱包 `_freshHoldTokens` 保持 `null`，Rust 同。
  - read point 直接探针：`all=100,fresh=50`→`50`；`all=null,fresh=null`→`0`，Rust 同。
  - 前次 B1–B5 修复（去 `.expect`、`substantialTickBnb` strict number、P0 指纹、5 个惰性字段 null/undefined、tokenAddress lifetime 键）在 32 fixtures + 新单测下保持闭合；`src/` 禁用项仍零命中。

### 6.2 增量 blocking（新发现）：惰性 holder tokens 初始化耦合，非对称 patch/undefined 语义偏差

- 位置：`rust/crates/richer-fa/src/wallet.rs:73-81`：
  ```rust
  if state._all_hold_tokens.is_none() {
      state._all_hold_tokens = Some(Some(0.0));
      state._fresh_hold_tokens = Some(Some(0.0));
  }
  state._all_hold_tokens = Some(Some(... + held_delta));
  if shared.is_fresh_wallet(w) { state._fresh_hold_tokens = Some(Some(... + held_delta)); }
  ```
- JS 语义（`FourMemeFactorAggregator.js:3820-3825`）：两字段**各自独立** `if (x === undefined) x = 0;`（`null` 不初始化）；all 累加；fresh 仅在 `_isFreshWallet` 时累加（未初始化时保持 `0`，已 patch 值保留）。
- 最小反例（真实 JS oracle，/tmp 临时 fixture `qa-r3-*`，Rust 对拍结果）：

| 场景（register → patch → processTick buy token=1000 by 0xw1） | JS 结果 | Rust 当前结果 |
|---|---|---|
| A：只 patch `_freshHoldTokens:50`（all 初始 undefined，未注入 fresh） | `_allHoldTokens=1000`, `_freshHoldTokens=50` | `_freshHoldTokens=0`（all None 分支把 fresh 50 覆盖为 0） |
| B：注入 fresh 但 `0xw1` 非 fresh（winrate 0.5），只 patch `_allHoldTokens:100` | `_freshHoldTokens=0` | `_freshHoldTokens=$jsUndefined`（all 非 None 时 fresh None 永不初始化） |
| C：只 patch `_freshHoldTokens:null`（all 初始 undefined，非 fresh） | `_freshHoldTokens=null` | `_freshHoldTokens=0`（null 被覆盖） |
| D：只 patch `_allHoldTokens:null`（fresh 初始 undefined，非 fresh） | `_freshHoldTokens=0` | `_freshHoldTokens=$jsUndefined` |
| E：注入 fresh（空集=全 fresh），只 patch `_freshHoldTokens:50` | `_freshHoldTokens=1050`, `freshWalletHoldPct=105` | `_freshHoldTokens=1000`, `freshWalletHoldPct=100` |
| K：首次 tick 后两键已有值，patch `_freshHoldTokens:$jsUndefined`，二次 tick 非 fresh | `_freshHoldTokens=0` | `_freshHoldTokens=$jsUndefined` |

- 影响：`patchTokenState` 白名单包含两键且 spec §3.3.1/r2 要求 `Option<Option<f64>>` 三态逐位；非对称 patch / 单键 undefined 后首次钱包段会改变 `freshWalletHoldPct`（E 场景 105 vs 100）与状态快照。正常未 patch 路径（32 fixtures 覆盖）无回归；新增 `lazy_holder_tokens_undefined_until_wallet_segment` 单测只覆盖“两键同时 undefined”的正常路径，`fa-t4a-lazy-patch-null-001` 只覆盖旧 5 个惰性字段，未覆盖本场景。
- 修复建议：按 JS 独立初始化，不耦合且不覆盖已有值：
  ```rust
  if state._all_hold_tokens.is_none() { state._all_hold_tokens = Some(Some(0.0)); }
  if state._fresh_hold_tokens.is_none() { state._fresh_hold_tokens = Some(Some(0.0)); }
  // 后续用 flatten().unwrap_or(0.0) + held_delta（null 经 JS += 转 0 同构）
  ```
  并补 1 个 fixture/单测覆盖“只 patch 一键 + 首次钱包段（fresh/非 fresh）”与“首 tick 后 patch undefined 再 tick”。

### 6.3 增量残余

- 5 个补充 fixtures 已入库并独立重算 0 diff；`scripts/rust-parity/record-fa-t4a-fixtures.cjs` 同步增加录制。
- spec r2 同步修订了 Q12 与 T4b 跨切片写点归属；38 键清单与 sha 未变。
- 其余非阻塞项同 §5（182 大 fixture/性能基线等）。

### 6.4 增量 blocking 复验（`a112478f`，HEAD 当前 main `a7a33518` docs-only）

**复验结论：PASS — §6.2 非对称初始化 blocking 已闭合，23 单测 + 32/32 fixtures 全过。**

- 修复：`rust/crates/richer-fa/src/wallet.rs:73-77` 改为两字段各自 `if is_none() { = Some(Some(0.0)); }` 独立初始化、互不覆盖；新增单测 `lazy_holder_tokens_initialize_independently`（fresh-only patch 50、all null + fresh undefined 两例）。
- 命令与结果（HEAD `a112478f`）：
  - `cargo test -p richer-fa --offline -- --nocapture`：**32/32 fixtures（3065 ops）+ 23 units 全过**，0 ignored，零警告。
  - 独立 JS oracle 全量重算 32 fixtures：expect + events **32/32 0 diff**（3065 ops）；fixtureSha256 全匹配；`src/` 禁用项扫描仍零命中。
- 用 §6.2 的 6 个真实 JS 最小反例（/tmp 干净快照 `git archive HEAD` 内生成 `qa-r3-A/B/C/D/E/K` 临时 fixture，真实 JS oracle 录制）逐项对拍 Rust：**全部 0 diff**：
  - A（only fresh=50，all 初始 undefined，非 fresh tick）：JS/Rust 均 `all=1000, fresh=50`；
  - B（注入 fresh 非 fresh 钱包，only all=100）：均 `fresh=0`；
  - C（only fresh=null，非 fresh）：均 `fresh=null`；
  - D（only all=null，fresh undefined，非 fresh）：均 `fresh=0`；
  - E（全 fresh，only fresh=50）：均 `fresh=1050, freshWalletHoldPct=105`；
  - K（首 tick 后 patch fresh=undefined 再非 fresh tick）：均 `fresh=0`。
  - 同批附加探针（G 两键同时 null、H read point patch 数值、I 两段 defer、J all null+fresh=7、F 正常初始路径）亦全部 0 diff；干净快照 fixtures 43/43 PASS（32 仓内 + 11 QA 探针）。
- 残余：无新增 blocking；§5/§6.3 非阻塞项不变（182 历史大 fixture/性能基线等后续补）。

**最终结论（r4）：PASS（M1-T4a 验收通过：32/32 fixtures / 3065 ops、23 单测、workspace 绿；B1–B5 与增量非对称初始化 blocking 全部闭合）**
