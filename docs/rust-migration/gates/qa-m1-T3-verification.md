# QA 验证报告：M1-T3 `richer-core` 8 个纯模块实现

- 审阅人：rm-qa（独立 QA）
- 日期：2026-12-24
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；验证时 HEAD `1a9b2d95`（`c94bbb70` 为被测实现提交）
  - 已核对：`git diff 093732b3..HEAD -- src/trading-engine/core/` 为空（8 个 JS 模块与基线逐字一致）。
- 被测对象：
  - `rust/crates/richer-core/src/{block_clock,buy_signal_throttle,fp_retry_tracker,js,platforms,replay_yield,sell_confirm_debouncer,sell_debounce,tick_debouncer,time,timer,ordered,error}.rs`
  - `rust/crates/richer-core/tests/core_fixtures_parity.rs`
  - `rust/fixtures/core/{block-clock,buy-signal-throttle,fp-retry-tracker,platforms,replay-yield,sell-confirm-debouncer,sell-debounce,tick-debouncer}.json`
- spec：`docs/rust-migration/specs/richer-core/core-pure-modules.md`（含 §15 Lead 裁定）

## 结论摘要

**结论：FAIL（有 blocking 项；主体语义/fixture 对拍通过，但严格对拍边界与 spec 强制登记项未闭合）**

| 项 | 状态 |
|---|---|
| `cargo test -p richer-core`（95 单测 + 8 fixture parity） | 全绿 |
| fixtures 331 例（325 passed / 6 jsOnly skip / 0 diff） | 通过 |
| 独立重跑 JS oracle 对 331 例 fixture 回算 | 0 diff（fixture 未被篡改/手写） |
| 6 个 jsOnly skip 合法性 | 全部属于协议不可表达/Lead 已裁定，未发现掩盖 bug |
| 8 模块核心算法/边界/状态机语义抽查 | 未发现主路径语义误抄；发现下列 blocking 边界偏差 |

### Blocking 清单（最小反例与证据行号）

#### B-1 `JSON.stringify` 键序不保真 → `resolveSellLegDebounce` 错误文案在合法输入上逐位不一致

- 证据：
  - `rust/Cargo.toml:24` / `rust/crates/richer-core/Cargo.toml:9`：`serde_json = "1"` 未开启 `preserve_order`（该 feature 依赖未缓存的 `foldhash`，见 `js.rs:526-530` 注释）。因此 fixture 输入解析为 `serde_json::Map`（默认 `BTreeMap`，键已排序）。
  - `rust/crates/richer-core/src/js.rs:514-548`：`stringify_inner` 对对象硬编码 `PREFERRED = ["debounceMs","minTicks","maxWaitMs","byType"]`（`532`），其余键按 `BTreeMap` 顺序输出（`541-547`），并非 JS 插入序。
  - `rust/crates/richer-core/src/sell_debounce.rs:242-269`：`error_message` 按 JS 模板拼入 `js_json_stringify(v)`（`256`/`265`）。
- 最小反例（本机 Node v23.4.0，直接 require 基线 JS）：
  ```js
  const m = require('./src/trading-engine/core/sell-debounce.js');
  try { m.resolveSellLegDebounce({ id:'x', action:'sell', sellDebounce:{ minTicks:8, debounceMs:0 } }); } catch(e) { console.log(e.message); }
  // 末尾：": {\"sellDebounce\":{\"minTicks\":8,\"debounceMs\":0}}"
  ```
  Rust 路径会输出 `": {\"sellDebounce\":{\"debounceMs\":0,\"minTicks\":8}}"`（`debounceMs` 被 `PREFERRED` 强提前）。同理任意嵌套对象/`byType` 键序/额外未知键序均可能不同。
- 影响：spec §5.3 第 7 步与 §3.6 要求“拒绝原因文案逐位一致”；当前 fixture 的非法配置用例全部恰好是规范键序（`debounceMs,minTicks,maxWaitMs`），所以 0 diff 不能证明该契约成立。现有 fixture 未覆盖非规范键序。
- 其他同类小缺口（同属 `js_json_stringify`）：输入值为编码 `$jsSet`/`$jsMap` 时 JS `JSON.stringify(new Set/Map)` 为 `"{}"`，Rust 会输出 `{"$jsSet":[...]}` / `{"$jsMap":[...]}`。
- 要求：修复为保留输入键序（启用 `preserve_order` 并解决依赖缓存，或为错误载荷保留有序解析），或由 Lead 裁定后登记 `divergence.json` 并在 spec 明确“错误文案 JSON 段按规范键序”的偏离（不得静默默认通过）。

#### B-2 构造函数 Value adapter 的 `null` / `undefined` opts 行为与 JS 不一致（无错误 / 错误文案不符）

本机 Node v23.4.0 实测（基线 fixture 由 Node 23.4 录制）：

| 调用 | JS（Node 23.4） | Rust 当前 |
|---|---|---|
| `new TickDebouncer(null)` / `new TickDebouncer(undefined)` / `new TickDebouncer()` | `TypeError: Cannot destructure property 'debounceMs' of 'object null'/'undefined' as it is ...` | `TickDebouncer::from_opts_value(Some(Null/Undefined/None))` 返回默认实例，不报错（`tick_debouncer.rs:124-140`） |
| `new SellConfirmDebouncer(null/undefined/无参)` | `TypeError: Cannot destructure property 'debounceMs' of ...` | `SellConfirmDebouncer::from_opts_value` 返回默认实例，不报错（`sell_confirm_debouncer.rs:313-338`） |
| `new FpRetryTracker(null)` | `TypeError: Cannot read properties of null (reading 'spacingMs')` | `from_opts_value(Some(Null))` 返回默认 200/30000（`fp_retry_tracker.rs:144-158`；`None`/undefined 默认正确，因为 JS 构造函数有 `= {}` 默认） |
| `new BlockClock(null)` | `TypeError: Cannot read properties of null (reading 'blockIntervalMs')` | 抛 `JsTypeError` 但 message 写死为旧 V8 文案 `Cannot destructure property 'blockIntervalMs' of 'null' as it is null.`（`block_clock.rs:84-91`） |
| `createReplayYielder(null)` | `TypeError: Cannot read properties of null (reading 'sliceMs')` | 抛 `JsTypeError` 但 message 写死为 `Cannot destructure property 'sliceMs' of 'null' as it is null.`（`replay_yield.rs:92-103`） |

- 证据：`BlockClock`/`ReplayYielder` 的选项参数在 JS 有默认 `= {}`，`undefined`/无参走默认（Rust `None` 正确），但 `null` 触发解构 TypeError；`TickDebouncer`/`SellConfirmDebouncer` 的构造函数在 JS **没有** `= {}` 默认，`undefined`/无参/`null` 全部抛 `Cannot destructure...`。
- 影响：严格对拍/fuzz 非法构造输入时行为分叉（“该抛不抛”或“文案不同”）；fixture 未覆盖 opts 本身为 `null`/`undefined`（仅覆盖字段为 `undefined`/`null`；StateDriver 在 `tests/core_fixtures_parity.rs:956` 把缺失 ctor 归一成 `{}`，掩盖了无参/显式 undefined 抛错路径）。
- 要求：按 Node 23.4 基线修正 Value adapter（`Tick/SellConfirm` 在 None/Null/`$jsUndefined` 时返回 `Err(JsTypeError)` 及实测文案；`FpRetryTracker` 在 `Some(Null)` 时同款；`BlockClock`/`ReplayYielder` 文案改为 `Cannot read properties of null (reading '...')`），或经 Lead 裁定登记 divergence。

#### B-3 spec 强制要求的 `divergence.json` 登记缺失

- spec §5.3/§5.5/§15 Q6 明确要求登记「不实现 ICU 全量排序，未来非 ASCII/特殊标点 id 出现时重评」；§5.5/§15 Q9 明确要求登记「`typeKey` 为 number 时 JS 返回原 number 的 quirk（Rust 归一为字符串）」；§13.7-7 要求在 divergence 说明 replay-yield `NaN`/`-Infinity` 非生产域行为。
- 实际：`docs/rust-migration/divergence.json` 的 `entries` 仍为 `[]`（未新增任何条目）。
- 影响：spec/README 流程契约未满足（README：“任一 Gate 必须清零相关 divergence”），且当前 Q6/Q9 的 jsOnly 跳过与实现行为差异没有正式台账登记。此项为流程/契约阻塞，需在 Gate 签署前补齐（或由 Lead 书面豁免并更新 spec）。

#### B-4 `SellConfirmDebouncer` 公开 timer 回调 API 违反 §7.6「不得只按 token 查当前 pending」的捕获 entry 契约

- spec §7.6 明确：JS 闭包捕获 `entry` 引用；M1 driver 必须把 timer 注册时 entry 快照/epoch 随 handle 传入，**不得**只按 token 查当前 pending。
- 证据：`rust/crates/richer-core/src/sell_confirm_debouncer.rs:641-676` 的 `on_debounce_timer(scheduler, token, now_ms)` 与 `on_max_timer(scheduler, token, now_ms)` 均只 `self.pending.get(token)`；若 token 已换成新 entry，会按新 entry 判定/fire，而非 JS 捕获的旧 entry。Dev 另提供 `on_timer_fired(&FiredTimer)`（`681-704`，按 handle 查 `timer_meta`/`archived` epoch），但 spec §3.5 给 M5 的点名入口是 `on_debounce_timer(token, now)` / `on_max_timer(token, now)`；且 `clear()`/`clear_with_scheduler` 会移除 `timer_meta`，使 `archived` 分支在“clear 后旧 handle 若仍被触发”的场景下也返回 `None` 而非 JS 捕获 entry 路径。`ARCHIVE_CAP=1024`（`359-367`）也会淘汰旧 epoch。
- 影响：正常驱动的 clear 会清 scheduler handle，因此 fixtures 与常规路径不暴露；但这是对 spec 明文约束的偏离，且 M5 若按 §3.5 方法名接线会落在 token-only 路径。需在 M1/M5 接口对齐中修正（或把 `on_timer_fired`/handle 快照定为唯一入口并同步 spec）。

### 非 blocking 观察 / 未决风险

1. **`SellDebounceFireTrace` 非字符串 truthy `typeKey`**：`sell_debounce.rs:75-79` 把 truthy `typeKey` 转字符串；JS `sellDebounceFireTrace` 原样返回（如 `typeKey:5` → `type:5` number）。引擎经 `_touchTypeKey` 恒为字符串/null，实际低风险；建议并入 Q9 divergence 条目。
2. **`BlockClock.annotate` 的 noBlock 原值保留**：`block_clock.rs:220-247` 先把 `timestamp` 经 `JsNum::to_number` 转 f64 再回写 `vt`；JS 在 `block_number` 缺失且 `timestamp` 为字符串/布尔/对象时把原值写入 `vt`（例 `{timestamp:'1700000000123',block_number:null}` JS `vt` 为字符串，Rust 为数字）。spec §4.5 明言 fixture 只用数值 timestamp，属已限定的非生产域 quirk。
3. **虚拟 `advance` 批处理重入/抛错语义**：`SellConfirmDebouncer::advance`（`621`）与 `TickDebouncer::advance`（`275`）一次返回全部事件并先改完全部状态；JS 在 `[...pending]` 循环中逐项同步调用 onFire，若 onFire 在多个到期项中的第一项抛错会中止循环（余项保留 pending），且 onFire 内重入 touch 其他 token 的时序不同。fixture 的 `onFireThrows` 只有单 token 单事件，不覆盖此差异；若 M2/M5 回调可能抛错/重入需明确契约。
4. **`undefined` tick 归一为 null**：Rust `Option<Value>` 快照把 JS `undefined` 与 `null` 合并（`tick_debouncer.rs`/`sell_confirm_debouncer.rs` `normalize_tick`；parity harness `tests/core_fixtures_parity.rs:1065` 也先过滤 nullish）；fixture 只含 `tick:null`。若输入 `tick` 键存在且为 `undefined`，JS 快照编码 `{"$jsUndefined":true}`、虚模式 TypeError 文案为 `undefined`，Rust 会输出 `null`/null 文案。
5. **legOpts 非 number 值类型丢失**：`SellLegOpts::from_value`（`sell_confirm_debouncer.rs:65-90`）对 `debounceMs/minTicks/maxWaitMs` 走 `js_number_parse` 转 f64，JS 原样保留（如 `debounceMs:"1000"` 会进入 `info.debounceMs` 字符串）。引擎域为 number，fixture 未覆盖。
6. **fixture 覆盖小缺口**：
   - spec §13.0.2 列出 `onDebounceTimer`/`onMaxTimer` steps，但 8 个 fixture 的 `steps.op` 统计中两者均为 0 次（`sell-confirm-debouncer` 只有 touch/advance/clear/clearAll/fireNextDue/runUntilIdle/advanceClock/size/stats；`tick-debouncer` 同构）——这两个公开入口仅靠 Rust 单测基本覆盖。
   - `tests/core_fixtures_parity.rs:700` `resolvePlatformsNewArray` 的 `distinct = a != b || true` 是恒真式（该 case 已标 jsOnly 跳过，且 Rust 单测 `resolve_platforms_returns_new_vec` 真锁 fresh Vec，但若取消 skip 该断言无效）。
   - 3 个 `sellDebouncerCtorParams` case 因 `jsOnly:["onFire===input"]` 整例跳过，可比较的 4 个字段未进 fixture 对拍（Rust 单测覆盖 real/virtual/weird）。
   - 无 fixture 覆盖 B-1 非规范键序与 B-2 的 opts null/undefined。
7. **`compare.rs` 相对容差在 epoch-ms 量级的宽度**：`compare.rs` 浮点允许 `diff <= 1e-9 * max(|a|,|b|,1)`；在 `1.7e12` 量级约允许 `1.7s` 差异。当前时间输出在整数毫秒时走积分精确比对，故现有 fixture 未被掩盖；未来若引入大 epoch 非整数毫秒输出需注意该放宽。
8. **台账状态**：`docs/rust-migration/ledger.json` 中 `core.pure-modules` 仍 `status:"pending", spec:null`、`M1-T3` 仍 `implementation-in-progress`（由 Lead/PM 在 Gate 后同步，不属代码缺陷）。

## 0. 执行命令与原始结果

### 0.1 Rust 测试

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-core
cargo test --manifest-path rust/Cargo.toml -p richer-core --test core_fixtures_parity -- --nocapture
```

结果：

- 单元测试：`95 passed; 0 failed; 0 ignored`。
- fixture parity（8 test，均 ok）：`total=331, compared=325, passed=325, skipped_jsOnly=6, diffs=0`：

| 模块 | total | compared | passed | skipped_jsOnly | diffs |
|---|---:|---:|---:|---:|---:|
| block-clock | 44 | 44 | 44 | 0 | 0 |
| buy-signal-throttle | 32 | 32 | 32 | 0 | 0 |
| fp-retry-tracker | 16 | 16 | 16 | 0 | 0 |
| platforms | 24 | 23 | 23 | 1 | 0 |
| replay-yield | 22 | 21 | 21 | 1 | 0 |
| sell-confirm-debouncer | 58 | 58 | 58 | 0 | 0 |
| sell-debounce | 94 | 90 | 90 | 4 | 0 |
| tick-debouncer | 41 | 41 | 41 | 0 | 0 |
| **合计** | **331** | **325** | **325** | **6** | **0** |

### 0.2 独立重跑 JS oracle 复核 fixture（不写盘）

用 `scripts/rust-parity/core-fixture-harness.cjs` 的 `runSingleCase`/`runStateCase` 对 8 个 fixture 文件逐例从 fixture 的 encoded 输入重新调用真实 JS 模块，再与 `expected` 用 `scripts/rust-parity/compare.cjs` 比对：

- 结果：`TOTAL 331 DIFFS 0`（8 个文件逐文件 0 diff）。说明 fixture 的 expected 确由基线 JS 模块产生，未被手写或漂移。

### 0.3 JS 侧 anchor 单测（零 DB 零网络）

| 测试 | 结果 |
|---|---|
| `node test/_test_backtest_block_clock.cjs` | 76 通过 / 0 失败 |
| `node test/_test_replay_yield.cjs` | 首跑 35 通过 / 1 失败（A 段事件循环饿死时序偶发，属已知 flake）；复跑 36 通过 / 0 失败 |
| `node test/_test_sell_debounce_leg_config.cjs` | 282 通过 / 0 失败 |
| `node test/_test_sell_debounce_mechanisms.cjs` | 109 通过 / 0 失败 |
| `node test/_test_tick_debouncer.cjs` | 17/17 |
| `node test/_test_buy_signal_throttle.cjs` | 47 通过 / 0 失败 |
| `node test/_test_fp_retry_gate.cjs` | 全绿 |
| `node test/_test_entry_premise.cjs` | 整体 exit 1（基线既有 I1 旧断言，非本任务引入）；J1/J2/J2b 已由 `buy-signal-throttle.json` 的 `bst_unanchor_J1*`/`J2*`/`J2b` 等 fixture 覆盖并通过 |

### 0.4 6 个 jsOnly skip 逐项核对

| case | skip 标记 | 判定 |
|---|---|---|
| `platforms_returns_new_array` | `jsOnly:true` | 合法：引用身份 `a !== b` 无法用 JSON 表达；Rust 单测 `resolve_platforms_returns_new_vec` 锁 fresh Vec |
| `sell_debounce_ctor_params_real/virtual/arbitrary`（3 例） | `jsOnly:["onFire===input"]` | 合法（回调同一性不可 JSON 表达）；可比较字段被整例跳过，Rust 单测 `ctor_params_neutral_placeholder` 锁了字段与 mode |
| `sell_debounce_resolve_typekey_number_quirk` | `jsOnly:true` | 合法：Lead Q9 明文裁定 JS 返回 number 为 js-only/divergence，Rust 签名为 `Option<&str>` |
| `replay_yield_stats_fresh_object` | `jsOnly:true` | 合法：返回对象引用独立性（外部改副本不污染）无法用值比较；Rust 单测 `replay_yield_stats_fresh_and_log_format` 锁 |

未发现“用 jsOnly 吞掉真实 bug”的情况（对应 Rust 单测均验证了被跳过的可表达行为；但制度上仍需补齐 B-3 的 divergence 条目）。

## 1. 逐模块抽查结论

- **block-clock**：真值表/同秒连续回钳（`(103,S)→S+999, (104,S)→S+999, clampDown=2, gap=0`）、跨秒 `clampUp`、reanchor/timeRegress、`checkCadence` 含端 1%、`annotate` 跳过 null/缺 timestamp/0 合法/重复 annotate、随机流/stall 流/440 流数值与 fixture 全一致；Q5 字符串 `'250'` 与 `timeOf('100')` 经 `js_number_parse` 复刻，符合 Lead 允许“存储统一 f64”的裁定。主路径语义通过（仅非数值 timestamp/noBlock 原值保留见 O-2）。
- **sell-debounce**：`_isWindowParams` 严格 finite、byType 优先级（loaded 空 `{}` 不回落、null 回落）、7 个 sellPointType + unknown/空串/null、`fireTrace` 半毫秒舍入/负差 0/forced 严格 true/type falsy 省略、`summarize` 旁路优先/第二趟仅跳过 strict true/UTF-8 码点序、`maxSellDebounceMs` 含 byType 与旁路腿覆盖窗、错误文案主体逐字一致。**错误文案 JSON 键序见 B-1；fireTrace 非字符串 truthy typeKey 见 O-1。**
- **两个 debouncer**：virtual/real 双模式、双门 AND 含端、maxWait 逃生含端、`debounceMs` undefined/NaN/negative 语义、dedup `seenKeys` 有界 `≤minTicks+1` 与交错回推、real FakeScheduler 同刻 `(due,seq)` 序、clear/clearAll 保留 stats、onFire 抛错状态已清（单事件）均一致；`Touch` 首真 tick 冻结、real 既有 tick 不更新、null 扫描 no-op/计数语义一致。**`SellConfirmDebouncer` 捕获 entry API 见 B-4；批处理重入见 O-3；undefined tick 见 O-4。**
- **BuySignalThrottle**：构造 `Number.isFinite ? max(0,floor) : 缺省`、cap→time→tick 顺序与半开窗边界、被拦不记账/不建 state、`tickCount` 非有限 fail-open 不增 tickDropped、`unanchor` 仅撤最近一次/窗口含端 2000/node 非 number 拒/restore `-Infinity`/fireCount 不回退/clear 保留三计数；J1/J2/J2b oracle 全过。无偏差。
- **FpRetryTracker**：`Number(budget)` 强转与整数/正数判定、signalId `== null` 拒但 0/''/false 合法、覆盖与 no-op 不覆盖、tickCheck expired（严格 > / 优先）与 spacing（>=）、recordResult truthy pass、`reason || null` 保留非字符串 truthy、attempts 累积浅拷贝语义、noteSkip 纯观测、clear/clearAll；quirk fixture 全过。无偏差（构造 opts null 见 B-2）。
- **replay-yield**：sliceMs 校验/默认/小数/字符串拒绝/null 字段错误文案、首 tick gap 0、严格片边界、请求时算 gap/完成时更新锚、时钟回拨、NaN/-Infinity 非生产域、stats 新鲜对象、log 格式、决策中性 C2 全部一致。**opts 本身 null 的 TypeError 文案见 B-2。**
- **platforms**：全表含大小写/空白/非字符串/特殊编码/无参/显式 undefined 均 `['fourmeme']`（除 both/flap/gang），`both` 不含 gang，每次新数组。无偏差。

## 2. 建议的 Gate 前置动作

1. 修 B-1 或在 Lead 裁定后登记 divergence 并修订 spec（不得让非规范键序输入静默输出不同错误文案）。
2. 修 B-2 的构造函数 Value adapter（null/undefined opts 抛错与 Node 23.4 文案逐字对齐），并补 fixture（单次 op 或 state ctor 失败用例）。
3. 在 `divergence.json` 补齐 spec 明确要求的 Q6（localeCompare）、Q9（number typeKey）及 replay 非生产域条目，或取得 Lead 豁免并更新 spec。
4. 对齐 B-4：要么让 M5 只用带 handle/epoch 的 `on_timer_fired` 并同步 spec §3.5/§7.6，要么把 `on_debounce_timer`/`on_max_timer` 改为携带捕获 entry/epoch。
5. 建议补 fixture 覆盖：`onDebounceTimer`/`onMaxTimer` steps、多到期项 onFire 抛错/重入、`from_opts_value` null/undefined、非规范键序错误文案；同时把 `core_fixtures_parity.rs:700` 的恒真 `distinct` 修成真正的独立性检查。
