# QA 验证报告：M1-T3 `richer-core` 8 个纯模块实现（含 blocking 修复复验）

- 审阅人：rm-qa（独立 QA）
- 日期：2026-12-24（初验 FAIL → 修复复验）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；`git diff 093732b3..HEAD -- src/trading-engine/core/` 为空（8 个 JS 模块与基线逐字一致）
- 初验对象：`c94bbb70`（8 模块实现）
- 复验对象：`012b1740`（QA 4 项 blocking 修复）+ `43d6fa85`（divergence 登记）；复验时 HEAD `2215c157`（并行提交 T1/T2，不触及 `richer-core`）
- 被测文件：
  - `rust/crates/richer-core/src/{block_clock,buy_signal_throttle,fp_retry_tracker,js,platforms,replay_yield,sell_confirm_debouncer,sell_debounce,tick_debouncer,time,timer,ordered,error}.rs`
  - `rust/crates/richer-core/tests/core_fixtures_parity.rs`
  - `rust/Cargo.toml` / `rust/crates/richer-core/Cargo.toml` / `rust/Cargo.lock`
  - `rust/fixtures/core/*.json`（8 文件 331 例）
  - `docs/rust-migration/divergence.json`

## 结论摘要

**结论：PASS（4 项 blocking 均已闭合；残余为集成层 fixture 补录与 spec 签名文档同步项，不阻塞 M1-T3 验收）**

| 项 | 状态 |
|---|---|
| `cargo test -p richer-core`（108 单测 + 8 fixture parity） | 全绿 |
| fixtures 331 例（325 passed / 6 jsOnly skip / 0 diff） | 通过 |
| `cargo test --workspace --no-fail-fast`（含 T1/T2 已提交测试） | 全绿 |
| 独立重跑 JS oracle 对 331 例 fixture 回算 | 0 diff（初验已核，fixture 未变） |
| 6 个 jsOnly skip 合法性 | 全部属协议不可表达 / Lead 已裁定，未发现掩盖 bug |
| 4 项 blocking 修复逐项复验 | 全部闭合（详见 §1） |
| 新引入回归 / 偷工检查 | 未发现；新增 13 个单测锁修复点；parity 恒真式已改真断言 |

### 初验 4 项 blocking 的复验状态

| 编号 | 原问题 | 复验结论 | 证据 |
|---|---|---|---|
| B-1 | `JSON.stringify` 键序不保真（无 `preserve_order`，硬编码 `PREFERRED`） | **已闭合** | `rust/crates/richer-core/Cargo.toml:9` 开启 `serde_json` feature `preserve_order`；`js.rs:526-548` 删除 `PREFERRED`，按 Map 插入序输出，并对单键 `$jsSet`/`$jsMap`/`$jsThrow` 输出 `"{}"`（对应 JS `JSON.stringify(Set/Map/Error)`）。单测 `js.rs:784` + `sell_debounce.rs:810` 锁定非规范键序/嵌套/Set-Map 反例；本机 Node 23.4 实测输出与单测期望逐字一致 |
| B-2 | 构造 Value adapter 的 `null`/`undefined` opts 与 JS 不符（不报错 / 旧 V8 文案） | **已闭合** | `tick_debouncer.rs:130-150` / `sell_confirm_debouncer.rs:319-340` 对无参、`$jsUndefined`、`null` 返回 Node 23.4 逐字 `JsTypeError`；`fp_retry_tracker.rs:149-155` 补 `null` 抛错；`block_clock.rs:86-91`、`replay_yield.rs:99-103` 改用 Node 23.4 的 `Cannot read properties of null (reading '…')`。本机 Node v23.4.0 探针逐项核对全部 27 个构造边界（含 primitive/array/default）一致；新增单测 5 处（`block_clock.rs:664`、`replay_yield.rs:362`、`fp_retry_tracker.rs:613`、`tick_debouncer.rs:811`、`sell_confirm_debouncer.rs:1612`） |
| B-3 | spec 强制要求的 `divergence.json` 登记缺失 | **已闭合** | `43d6fa85` 写入 `DIV-M1-T3-001`（localeCompare/ICU，Q6）、`DIV-M1-T3-002`（number typeKey quirk，Q9）、`DIV-M1-T3-003`（replay-yield 无事件循环让出，§6/Q13），均 `accepted-lead`；复验 `entries` 3 条 |
| B-4 | `SellConfirmDebouncer` timer 回调只按 token 查当前 pending，违反 §7.6 捕获 entry 契约 | **已闭合（代码/语义）** | `sell_confirm_debouncer.rs:673-704` `on_debounce_timer`/`on_max_timer` 新签名携带 `handle`，构造 `FiredTimer` 委托 `on_timer_fired`；`on_timer_fired`（712-746）校验 `timer_meta` 的 token/kind 并按 epoch 取捕获 entry（pending 同 epoch 或 archived），stale/cleared/unknown handle 一律 no-op。新增单测 `scd_stale_timer_after_clear_does_not_fire_new_entry`（1552）覆盖 clear 后旧 handle（debounce/max）不误触发新 entry、新 handle 正常触发 |
| parity 恒真式 | `core_fixtures_parity.rs:700` `distinct = a != b || true` | **已闭合** | 改为比较两个同时存活 `Vec` 的 `as_ptr()`；`a.push` 后重建验证独立性 |

## 1. 复验详细证据

### 1.1 B-1 preserve_order 影响面核查（compare / canonicalize / JS 错误文案）

- **JS 错误文案**：`js.rs` 改为遍历 `serde_json::Map`（`preserve_order` 后 = 插入序）；`sell_debounce.rs:242-269` 透传 `js_json_stringify`。
  - 独立 node 探针（Node v23.4.0）实测与 Rust 新增单测期望逐字一致：
    - `{minTicks:8, debounceMs:0}` → `{"sellDebounce":{"minTicks":8,"debounceMs":0}}`
    - 嵌套 `byType` 双向键序 + 顶层 `bypassDebounce` 先行：
      `{"bypassDebounce":false,"sellDebounce":{"minTicks":8,"debounceMs":0,"byType":{"mid_cap":{"maxWaitMs":5,"debounceMs":0,"minTicks":1},"low_cap":{"minTicks":2,"maxWaitMs":3,"debounceMs":4}}}}`
    - 嵌套 `new Set()/new Map()` → `"set":{},"map":{}`
  - 既有 90 个 compared 的 sell-debounce fixture（含 18 个非法配置逐字文案）仍 0 diff。
- **compare.rs / canonicalize**：`compare.rs::canonicalize` 显式对 key 排序后再插入；`compare_json::walk` 自己合并 key 并排序；对象键序无关契约不受影响。单测 `exact_pass_key_order_insensitive` / `canonicalize_sorts_keys` 全过；JS 侧 `scripts/rust-parity/compare.cjs` 未改。另核实 `indexmap::IndexMap::PartialEq`（`indexmap-2.15.0/src/map.rs:1968-1975`）按键值无关顺序比较，现有 `assert_eq!(Value)` 单测不会因顺序产生误判。
- **js_entries / js_values**：随 preserve_order 改为插入序，反而更贴近 JS `Object.entries/values`；`summarizeSellLegDebounce` 仍用显式 `BTreeMap` 排序（Q6 码点序）不受影响。
- **跨 crate feature 合并（需知晓，不阻塞）**：`cargo tree -p richer-strategy -e features` 确认 `richer-core` 启用的 `serde_json/preserve_order` 会通过 feature 合并传播到整个 workspace（`rich-strategy` 等同样编译为 IndexMap）。全 workspace 测试当前全绿；下游若曾假设 `serde_json::Map` 为 BTreeMap 排序序（迭代序）需由 T1/T2 归属方知晓并避免依赖。`Cargo.lock` 新增 `foldhash 0.2.0`（serde_json preserve_order 依赖，已纳入 lock）。
- **残余边界（非 blocking，sell-leg 域不会出现）**：
  1. JS `JSON.stringify` 会把整数索引键提前并按数值升序枚举（`{a:1, 0:2}` → `{"0":2,"a":1}`），Rust `preserve_order` 仍按插入序；非法配置若带纯数字键的 fuzz 用例需另处理。
  2. 超过 `2^53` 的整数：serde_json 保留 u64 精确值（`9007199254740993`），JS `JSON.parse` 舍入为 `9007199254740992`；配置域数字远小于此。

### 1.2 B-2 构造 Value adapter 逐项 JS 实测对照

Node v23.4.0 实测输出（独立 `node -e` 探针）：

| 输入 | JS 实测 | Rust 实现 |
|---|---|---|
| `new BlockClock(null)` | `TypeError: Cannot read properties of null (reading 'blockIntervalMs')` | 同文案（`block_clock.rs:86-91`） |
| `createReplayYielder(null)` | `TypeError: Cannot read properties of null (reading 'sliceMs')` | 同文案（`replay_yield.rs:99-103`） |
| `new TickDebouncer(null)` | `TypeError: Cannot destructure property 'debounceMs' of 'object null' as it is null.` | 同文案（`tick_debouncer.rs:146-149`） |
| `new TickDebouncer(undefined)` / 无参 | `TypeError: Cannot destructure property 'debounceMs' of 'undefined' as it is undefined.` | 同文案（`tick_debouncer.rs:130-143`，同时覆盖 `$jsUndefined`） |
| `new SellConfirmDebouncer(null/undefined/无参)` | 同上 destructure 文案 | 同文案（`sell_confirm_debouncer.rs:319-340`） |
| `new FpRetryTracker(null)` | `TypeError: Cannot read properties of null (reading 'spacingMs')` | 同文案（`fp_retry_tracker.rs:149-155`） |
| `new FpRetryTracker(undefined)` / 无参 | 合法，默认 200/30000 | `from_opts_value(None)` → 200/30000（符合 `= {}` 默认） |
| `new TickDebouncer(5/"x"/true/[])`、`new SellConfirmDebouncer(5/"x"/true/[])` | 合法，字段 undefined → 默认（real 模式） | `from_opts_value` 非 object 走默认，单测覆盖 |
| `new FpRetryTracker(5/"x"/[]/true)`、`BlockClock(5/"x"/[])`、`createReplayYielder(5/"x"/[])` | 合法默认 | Value adapter 走默认，单测覆盖 |

### 1.3 B-4 捕获 entry 语义与签名复核

- 新 API：
  - `on_debounce_timer(&mut self, scheduler, token, handle, now_ms)`
  - `on_max_timer(&mut scheduler, token, handle, now_ms)`
  - 二者构造 `FiredTimer { handle, token, kind, fired_at }` 后统一走 `on_timer_fired`。
- `on_timer_fired` 行为：按 `handle` 取 `timer_meta`（含 token/epoch/kind），校验 token/kind，再按 `pending.get(token)` 同 epoch 或 `archived[epoch]` 取注册时 entry，不回退到「token 当前 pending」。
- stale 场景：`clear`/`clear_with_scheduler` 移除 meta 并清 handle 后，旧 handle 到达返回 `None`，既不 fire 旧 entry 也不误伤同 token 新 entry（单测 `scd_stale_timer_after_clear_does_not_fire_new_entry` 覆盖旧 debounce/old max/显式 `on_timer_fired` 三条 stale 路径 + 新 handle 正常 fire）。
- 残余细节（非 blocking）：
  1. **单测盲点**：该测试先对 live handle 用错误 token 调用（已消费 `timer_meta`），紧接着用同一 handle 调 `on_max_timer` 测「kind 不匹配」——实际第二次失败是因为 meta 已被消费，未独立触达 kind 不匹配分支。代码逻辑正确（token/kind 校验存在），建议补一条 fresh handle 的独立 kind-mismatch 单测。
  2. `on_timer_fired` 当前先 `timer_meta.remove(&handle)` 再校验 token/kind；错误调用会消费掉该 handle 的 meta（正常驱动从 scheduler 取 token/kind 不会出现）。可考虑校验通过后再移除。
  3. **spec 签名同步**：`core-pure-modules.md` §3.5/§7.4 仍写 `on_debounce_timer(token, now)`（无 handle）；实现已改为带 `handle` 的捕获 entry 路径。M5 接入前须同步 spec 文本与 M5 任务卡，否则按旧文档调用会编译失败。此为文档/集成待办，不影响 M1 纯状态机功能验收。

### 1.4 额外修正（初验非 blocking 项）复核

- `SellDebounceFireTrace` 非字符串 truthy `typeKey`：`FireInfo.type_key` / `FireTrace.type` 改为 `Option<JsNum>`（`sell_debounce.rs:64-119`），truthy 判定用 `JsNum::is_truthy`；`typeKey:5` 输出 `type:5`（单测 `sell_debounce.rs:862` 锁定），与 JS 一致。
- `BlockClock.annotate` noBlock 原值保留：`block_clock.rs:237-253` 分开 noBlock 分支（`no_block++` + 原样写 `vt = timestamp`），保留字符串/布尔/数组/对象/`$jsNumber` 标记；有效块号路径仍按数值计算。单测 `block_clock.rs:685`。
- `undefined` tick 与 `null` 区分：`tick_debouncer.rs` / `sell_confirm_debouncer.rs` `normalize_tick` 将 `$jsUndefined` 保留为 marker、仅 Null → None；parity harness `StateDriver` 缺 `tick` 键时传 `$jsUndefined` 而非 None。`tick_timestamp` 的 `undefined`/`null` TypeError 文案分开；单测 `tick_debouncer.rs:839`、`sell_confirm_debouncer.rs:1636` 覆盖快照/事件/错误文案。
- `SellLegOpts` 非数值类型保留：字段改为 `Option<JsNum>`（`sell_confirm_debouncer.rs:56-104`），比较/计算处统一 `to_number()`，`info.debounceMs/minTicks/maxWaitMs` 保留原值；单测 `sell_confirm_debouncer.rs:1661` 锁 `"100"/"1"/"5000"/typeKey 7` 原始类型与算术强转。
- parity harness：`StateDriver::new` 返回 `Result` 处理构造抛错；`touch` 缺 tick 区分 undefined；`resolvePlatformsNewArray` 真 `as_ptr` 检查；均通过。

## 2. 执行命令与结果（复验，2026-12-24）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-core
cargo test --manifest-path rust/Cargo.toml -p richer-core --test core_fixtures_parity -- --nocapture
cargo test --manifest-path rust/Cargo.toml --workspace --no-fail-fast
```

- `richer-core` 单元测试：**108 passed; 0 failed**（初验 95 + 新增 13）。
- fixture parity：8 个 test 全过，**total=331, compared=325, passed=325, skipped_jsOnly=6, diffs=0**：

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

- `cargo test --workspace --no-fail-fast`：全 workspace 各 crate/test 全绿（含 richer-core 108/8、richer-strategy 已提交的 condition_fixtures_parity 3/3、strategy_engine_spec 29/29、strategy_fixtures_parity 3/3、condition_evaluator_spec 23/23 等）。复验中途曾见未提交 T1/T2 WIP 的 `strategy_fixtures_parity` 失败（`SE-STAT-001b` 键序 / `SE-LOAD-014`），随后并行提交 `2215c157` 修正，当前 HEAD 全绿；该失败不属于 T3 修复 diff（`richer-strategy` 文件不在 `012b1740`）。
- 独立 JS oracle 重算（上一轮已执行，fixtures 未改动）：331 例 `TOTAL 331 DIFFS 0`。
- 6 个 jsOnly skip 仍为：`platforms_returns_new_array`、`sell_debounce_ctor_params_{real,virtual,arbitrary}`、`sell_debounce_resolve_typekey_number_quirk`、`replay_yield_stats_fresh_object`；同初验，均属引用身份/Q9 已裁定，非掩盖 bug。
- JS anchor 测试未改（`src/trading-engine/core/` 与基线 diff 为空）：初验结果仍有效（7 项全绿；`_test_replay_yield` A 段偶发 flake 复跑 36/0；`_test_entry_premise` 基线既有 I1 红，J1/J2/J2b 覆盖于 fixture）。

## 3. 集成层需补录 fixture 清单（7 类，研发已列）

以下均已有 Rust 单测锁定，但缺 fixture/parity 录制（按 spec §13 协议补录）：

1. **错误文案 `JSON.stringify` 键序 / 特殊载荷**（`sell-debounce`）：
   - 非规范顶层键序（`{minTicks, debounceMs}`）、嵌套 `byType` 双向键序、额外未知键、`$jsSet`/`$jsMap`/`$jsThrow` 单键包装输出 `{}`；
   - 建议附带残余边界：纯数字索引键（JS 提前升序）与 >2^53 整数（若把任意 JSON fuzz 纳入契约）。
2. **构造函数 Value adapter opts 边界**（5 模块）：
   - `BlockClock(null)` / `createReplayYielder(null)` 的 Node 23.4 TypeError 文案；
   - `TickDebouncer` / `SellConfirmDebouncer` 的 `null` / `undefined` / 无参 / `$jsUndefined` / primitive / array；
   - `FpRetryTracker(null)`（抛）vs `undefined`/无参/primitive（默认）。
   - 需录制器支持 state/single case 的 ctor 抛错捕获（当前 JS `runSellConfirmState`/`runTickDebouncerState` 在 runner 外构造，不能直接录 ctor 抛错）。
3. **`onDebounceTimer` / `onMaxTimer` 步骤（带 `TimerHandle`）**（spec §13.0.2 已列但现 0 例）：
   - 正常 debounce/max 捕获 entry 触发；stale-after-clear（旧 debounce/old max/显式 `on_timer_fired`）no-op；错误 token、独立 fresh handle 的错误 kind；epoch/captured-entry。
   - 需同步 JS harness + Rust `StateDriver` 支持该 step op 并传入 handle（当前仅有 `fireNextDue`/`runUntilIdle`）。
4. **`undefined` tick vs `null` tick**：
   - virtual 首触/已 pending/`debounceMs<=0` 的 `TypeError` 文案 `undefined` vs `null`；real 快照/事件 `$jsUndefined` vs `null`；`touchTs` 交互；`tickIdentity` 对 undefined 的处理。
5. **`legOpts` 非 number 原始类型保留**：
   - `debounceMs`/`minTicks`/`maxWaitMs` 为数字字符串（`"100"`/`"1"`/`"5000"`）、`typeKey` 数字 7 等；`info` 快照保留原值而运算按 `to_number`；空串/NaN/null/undefined 回落与 `_isWindowParams` 交互。
6. **`sellDebounceFireTrace` 非字符串 truthy `typeKey`**：
   - `typeKey:5` 原样 `type:5`；object/array truthy 原样；`0`/`""`/`false`/`null`/`undefined`/NaN 省略 `type`。同时核对 `FireInfo` 从 SellConfirm 冻结 entry 输出的 `typeKey` 仍为字符串/null。
7. **`BlockClock.annotate` noBlock 非数值 timestamp 原值**：
   - `block_number:null` + `timestamp` 为数字串/布尔/数组/对象/`$jsNumber`(NaN/Infinity/-0)，`vt` 写回原值且 `noBlock` 计数一次、状态不动；有效 block_number 路径仍数值计算；重复 annotate。

### 附：集成/文档同步待办（非 fixture）

- 同步 `core-pure-modules.md` §3.5/§7.4 的 `on_debounce_timer` / `on_max_timer` 签名为带 `handle` 版本，并同步 M5 任务卡（driver 必须把 `TimerHandle` 带入回调，不能只传 token/now）。
- 复核 `preserve_order` 全局 feature 合并对 T1/T2 下游 `serde_json::Map` 插入序使用方的影响（当前全 workspace 测试通过；注意 `rich-strategy/src/strategy/value.rs` 等处的 BTreeMap 排序假设注释/逻辑需由归属方确认）。
- 补独立 kind-mismatch 单测（fresh handle），以及多到期项 `advance`/`runUntilIdle` 中 onFire 抛错/重入的语义锁定（见初验非 blocking 项）。
- `core-pure-modules.md` 初验非 blocking 项中的 `compare.rs` epoch 级浮点相对容差风险保留记录，供后续大 epoch 非整数毫秒输出时注意。
