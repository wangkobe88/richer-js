# QA 验收报告：M1-T4i `richer-fa` 子集快路径 / 触发预筛 / 热路径 / 490 键

- 验证人：rm-qa（独立 QA；不信任研发自测/harness，自写独立 codec/runner、JS 探针与独立 Rust 探针，逐段审查源码）
- 日期：2026-12-24
- 验证对象：commit `abc9f8d4`（`feat(rust-fa): M1-T4i subset/trigger fast path + 490 keys + bench (12/12 fixtures)`）
- Fixture / Recorder：commit `a14d4b10`（`rust/fixtures/fa/t4i/` 12 fixtures；`scripts/rust-parity/fa-t4i-fixture-harness.cjs` / `record-fa-t4i-fixtures.cjs`）；`a14d4b10..abc9f8d4` 的 T4i fixtures/harness/recorder **无改动**
- 规格：`docs/rust-migration/specs/richer-fa/M1-T4i-spec.md`（r2；QA 预审 PASS：`gates/qa-m1-spec-review-T4i.md`）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
  - `git diff --stat 093732b3..abc9f8d4 -- src config` 为**空**；`abc9f8d4` 全部变更均位于 `rust/crates/richer-fa/`（`NON_FA_FILES=0`），无改其它 crate 生产语义
- 隔离说明：全部编译/测试/benchmark 均在 `git archive abc9f8d4` 快照 `/tmp/qa-t4i-snap` 内完成（`CARGO_BUILD_JOBS=2`）；未修改仓库代码/spec/fixtures，仅创建本报告，未 commit。

## 结论摘要

| 验收项 | 结论 | 证据 |
|---|---|---|
| `cargo test -p richer-fa --offline` | **全绿** | **171 passed / 0 failed / 0 ignored**（T4a–T4h 156 + T4i 15），`richer-fa` 编译零 warning；T4i fixtures **12/12 PASS**（默认 `T4I_INTEGRATION=false` 亦全跑） |
| `T4G_INTEGRATION=1 T4H_INTEGRATION=1 T4I_INTEGRATION=1 cargo test -p richer-fa --offline` | **全绿** | **171 passed / 0 failed / 0 ignored**；T4i **12/12 PASS**（`T4I_INTEGRATION=true`）；T4g/T4h 集成回归全绿 |
| `cargo test --workspace --offline` | **全绿** | **606 passed / 0 failed / 3 ignored**（3 个既有 bench/fuzz ignored）；4 条既有 manifest `unused dependency richer-core` warning（richier-collector/config/engine/web），`richer-fa` 0 warning；`cargo clippy` 本机工具链未安装（无法运行），见 §1 备注 |
| Recorder `--check` / 重录字节一致 | **通过** | `--check` exit 0；重录到 `/tmp/qa-t4i-recorded` 后 `diff -rq` 无差异；**12 fixtures / 1629 ops / 418 expectIds / 2 events / 5 jsOnlyExpectIds / 4 oracleCalls** |
| Fixture 元数据独立校验（自写 Node，不经研发 harness） | **12/12 通过** | `fixtureSha256` 逐文件复算一致；7 个 `sourceSha256` 与快照实际字节一致；`expectIds`⇔ops⇔`expect` 同集无重复；`eventsExpectCount` 一致；5 个 jsOnly 与 `jsOnly:true` op 双向一致；所有 `keySetSorted` 严格排序且与自有键集合相等；`keys-001` oracle 490 与 23（preFilter 出窗）可复算，且 23 键 == 490 − emptyFull 键集 |
| 独立 JS 回放器（自写 codec+runner，12 fixtures 全重放） | **0 diff** | 非 jsOnly **413/413** 一致；jsOnly **5/5** 一致；events **2/2** 一致；jsOracle **4/4** 一致；1629 ops 全执行 |
| 独立 Rust 探针（外置 crate path-dep 快照，不经研发 harness） | **0 fail** | FA 侧 **364/364** 通过 + events **2/2** 通过（跳过 54 = 49 个消费侧条件 op + 5 个 jsOnly）；消费侧生产 `richer-strategy` 探针 **52/52**（49 个条件 op + 3 个常量 op），两探针并集覆盖全部 **413** 个非 jsOnly 期望；独立 JS 直接探针 **136/136** |
| 生产 `src` 红线 / 依赖 / 类型 | **通过** | `rust/crates/richer-fa/src/` 全量扫描 `unwrap/expect/panic/unreachable/todo/unimplemented/SystemTime/std::time/Date.now/.round()/unsafe` → **0 命中**；Cargo.toml 仅新增 `[[bench]]`、**无新依赖**、无 `richer-strategy` 依赖；`TimeMs=f64`；无 DB/网络/系统钟 |
| 语义正确性（键集/子集/neededKeys/preFilter/emit/错误/T4h） | **存在 1 处 blocking 边界缺陷** | 常规路径、490 键与三清单 sha、176 单键/cheap/organic/8 键 Object.is、neededKeys 445/486/452/459/446、状态副作用、emit-off、T4h cross-slice 全部通过；**但 `should_skip_tick_build` 对 `createdAtMs=NaN` 与 JS/自身 build 不一致（B1）** |
| 键完整性闭包审计 | **交付物缺失（blocking）** | 490/9 切片/矩阵/三清单通过；但 spec §7.2 强制要求的 149 条件引用键闭包检查在 Rust 侧**不存在**，且 T4i 消费侧 fixture 用测试本地镜像而非生产 `richer-strategy`（B2；本 QA 独立复查确认当前 JS/生产 Rust 实现实际一致） |
| 性能 Q5 | **主项达标；8 键需 Lead 口径澄清** | 背靠背三对实测复现研发报告：full **2.28–2.36×**、fast(176) **3.80–3.83×**、cheap **3.06×** 均 ≥2×；small(8) 同集对拍 **1.28–1.29×**（<2×），但 vs JS full 为 **27.8×**、≤0.25× full 结构参考达标（0.082×）；`full/parse=0.98<4`，`full/clone=19.4>4`（clone 非 A2 镜像口径）。详见 §4 |
| **Blocking** | **2 项** | **B1**（功能性边界缺陷：`should_skip_tick_build` NaN age 与 JS/完整构建不一致）；**B2**（强制交付物缺失：149 条件闭包审计 + 消费侧未用生产 `richer-strategy` 验证） |

**最终结论：FAIL（commit `abc9f8d4`）**。核心 490 键 / 子集 / neededKeys / preFilter 常规路径 / T4h 兼容 / fixtures 字节一致 / richer-fa 171 与 workspace 606 测试全绿，且独立双语言探针无常规路径差异；但存在 1 个可复现的功能边界缺陷与 1 个 spec 明确“必须提供”的验收交付物缺口。两项修复面均很小（B1 一行 + 单测；B2 补审计测试/脚本），修复并复验后可转 PASS。

---

## 1. 隔离快照与测试证据

```text
快照：git archive abc9f8d4 | tar -x -C /tmp/qa-t4i-snap
命令：source "$HOME/.cargo/env"
      cd /tmp/qa-t4i-snap/rust && CARGO_BUILD_JOBS=2 cargo test -p richer-fa --offline
      cd /tmp/qa-t4i-snap/rust && CARGO_BUILD_JOBS=2 T4G_INTEGRATION=1 T4H_INTEGRATION=1 T4I_INTEGRATION=1 cargo test -p richer-fa --offline
      cd /tmp/qa-t4i-snap/rust && CARGO_BUILD_JOBS=2 cargo test --workspace --offline
      cd /tmp/qa-t4i-snap/rust && CARGO_BUILD_JOBS=2 cargo test -p richer-fa --offline --test t4i_fixtures_parity -- --nocapture
```

| 套件 | 测试 | 结果 |
|---|---:|---|
| T4a–T4h 回归 | 156 test functions | 全绿（T4a 32 fixtures / T4b 20 / T4c 20 / T4d 22 / T4e 24 / T4f 18 / T4g 19 / T4h 15 集成全 PASS） |
| T4i units | 13 test functions | 全绿 |
| T4i parity | 2 test functions（12 fixtures） | 默认 `T4i fixtures: 12/12 PASS (0 pending integration, T4I_INTEGRATION=false)`；env 开 `12/12 PASS` |
| **richer-fa 合计** | **171** | **171 passed / 0 failed / 0 ignored；0 warning** |
| **workspace** | — | **606 passed / 0 failed / 3 ignored**；warning 仅 4 个既有 manifest `unused dependency richer-core`（8 行，非本片 crate） |

备注：
- `cargo clippy -p richer-fa --offline --all-targets` 因本机稳定工具链未安装 `cargo-clippy` 无法执行（`rustup component add clippy` 未由 QA 擅自安装）；`cargo test` 编译零 warning，静态红线独立扫描 0 命中。
- workspace 3 个 ignored 为既有 bench/fuzz（与 T4i 无关）。
- 默认与 env 两次 `richer-fa` 测试均为 171 tests，且 T4i 的 12 fixtures 在默认模式即全部执行（`scope=independent`），未被 integration 门跳过。

## 2. Recorder / 元数据 / 独立回放与探针

### 2.1 Recorder

| 项 | 实测 |
|---|---|
| `node scripts/rust-parity/record-fa-t4i-fixtures.cjs --check` | exit 0；`M1-T4i fixtures 校验一致：12 个文件`；490 / fast 176 / cheap 108 / organic 12 sha 均与 spec 一致 |
| 重录到 `/tmp/qa-t4i-recorded` + `diff -rq rust/fixtures/fa/t4i /tmp/qa-t4i-recorded` | 重录 exit 0；**diff 无差异（字节一致）** |
| 合计 | 12 fixtures / **1629 ops** / **418 expectIds** / **2 events** / **5 jsOnlyExpectIds** / **4 oracleCalls** |
| 逐 fixture | keys 35/26、subset 352/91、organic 200/23、neededkeys 75/24、cheap 80/80、prefilter 79/58、emit-off 19/16、errors 27/24、cross-slice 21/10、random-001 243/22、random-002 215/22、random-003 283/22（ops/expectIds） |

### 2.2 自写 Node 元数据校验（`/tmp/qa-t4i-indep/meta.cjs`，不 require 研发 harness）

- **12/12 通过**：`fixtureSha256` 逐文件按 `JSON.stringify(without fixtureSha256, null, 2)` 复算一致；`slice="M1-T4i"`、`schemaVersion=1`、`baselineCommit="093732b3"`。
- `sourceSha256` 7 文件（FourMemeFactorAggregator / ConditionEvaluator / StrategyEngine / BacktestEngine / point-type-router / sell-point-type-router / deploy-trading-strategy）与快照实际 sha 全部一致。
- `expectIds`（418，无重复）⇔ ops 带 `expectId`（无重复）⇔ `expect` 键集三方相等；`eventsExpectCount=2` 与 `events` 长度一致。
- `jsOnlyExpectIds` 5 个与 `jsOnly:true` op 双向一一对应（errors fixture：`noStateTrigNum, noStatePfTrigNum, numNeededThrow, strNeededQuirk, boolNeededThrow`）。
- 所有带 `keySetSorted` 的期望（含 events.factors）：严格升序、`keySetSorted` 与对象自有键集逐项相等、`events[].factorsKeyCount == keySetSorted.length`。
- `jsOracle` 4 次：keys 490（sha `07d95b24…5039`，含 `fullKeysSorted`/`fullKeysInsertionOrder` 内部复算一致）；preFilter 出窗 23 键（sha 复算一致）；且 **23 键 == 490 − `emptyFull` 键集**（独立交叉验证）。

### 2.3 自写独立 JS 回放器（`/tmp/qa-t4i-indep/replay.cjs`，自写 codec/runner，不 require 任何 `fa-t4*.cjs`）

直接加载快照 `src/services/FourMemeFactorAggregator.js` 与生产 `ConditionEvaluator`，重放 12 fixtures 全部 **1629 ops**，按自写 codec 对 `expect`/`events`/`jsOracle` 逐值深比较（区分 `NaN`/`-0`/own `$jsUndefined`）：

| 指标 | 结果 |
|---|---|
| 非 jsOnly expect | **413/413 一致**（12/12 fixture） |
| jsOnly expect | **5/5 一致** |
| events | **2/2 一致** |
| jsOracle | **4/4 一致** |
| 差异 | **0** |

### 2.4 独立 Rust 探针（外置 crate path-dep 快照，不经研发 harness）

**A. FA 侧探针 `/tmp/qa-t4i-indep/rs-probe`**（读取 fixture 原始 ops，自写 op 调度/投影/事件采集；跳过 `jsOnly` 与消费侧条件 op）：

| 指标 | 结果 |
|---|---|
| 非跳过 expect 对拍 | **364/364 pass，0 fail**（覆盖 keys/subset/organic/neededkeys/prefilter/emit-off/errors 非 jsOnly/cross-slice/random 1–3 以及 cheap 的 `isOrganicShapeMatched` 28 + 常量 3） |
| events | **2/2 pass** |
| 跳过 | 54（49 个 cheap 消费侧条件 op + 5 个 `jsOnly`） |

**B. 消费侧生产代码探针 `/tmp/qa-t4i-indep/rs-strategy-probe`**（直接调 `richer-strategy` 生产 `ConditionEvaluator::collect_factor_keys` / `extract_buy_range_from_condition` / `evaluate_tri`，derive 用生产 `collect_factor_keys` + `richer_fa::TRIGGER_CHEAP_KEYS` 镜像 BacktestEngine）：

| 指标 | 结果 |
|---|---|
| cheap fixture 条件类 op | **52/52 pass，0 fail**（collectFactorKeys 4 + extractBuyRange 16 + evaluateTri 26 + deriveTriggerKeys 3 + 常量 3） |
| 并集覆盖 | FA 侧 364 与消费侧 49 个独有期望并集 = 全部 **413** 个非 jsOnly 期望；5 个 jsOnly 按 spec q10 由 JS 回放 5/5 验证 |

**C. 独立 JS 直接探针 `/tmp/qa-t4i-indep/probe.cjs`（136/136 通过，不用 fixture/harness）**：
- **键集/常量**：JS 490 键与矩阵逐键相等、sha 一致；源码 `_SUBSET_FAST_KEY_LIST`(176)/`_TRIGGER_CHEAP_KEY_LIST`(108)/`_ORGANIC_SHAPE_DEPENDENCY_KEYS`(12) 与 Rust `keys.rs`/`organic.rs` **同序逐键相等**；cheap⊆fast、organic⊆fast、cheap∪organic=110、fast∪cheap∪organic=176；`FastKeySet` 索引表恰覆盖 0..175 且 `index i -> SUBSET_FAST_KEYS[i]`。
- **120-tick rich 状态**（与 bench 同源）：full 490 键、`fdv == marketCap`；fast(176) 键集精确且逐键 Object.is；cheap 键集 = cheap∪organic(110) 且逐键 Object.is；organic 请求输出 13 键逐键相等；8 键子集恰 8 键相等；**其余 175 个 fast 单键各自 fresh 实例单键输出恰 1 键并逐键 Object.is**；空 needed / 空 Set 返回 0 键。
- **10-tick neededKeys 慢路径**：null/full ≥486、`['notAKey']`=445、`['age']`=1、mixed/trendDataPoints 触发 trend 组、holderTrendDataPoints 触发 holderTrend 组、firstBigBuy/holderHistory 单键最多 +1、`minVsFirstPricePct` 回完整 445、全 490 值对 full（除 mmShape/organic 状态推进键）零 diff；state 副作用：full 推进 mmShape、needed 不推进、有机请求只推进 organic；持仓后 `[]`/`['age']`/`['notAKey']` 均 445。
- **preFilter**：出窗时 skip/build/trigger 三路 true/null/null 且每次 +1（3）；边界 2.0/10.0 不跳、1.999/10.001 跳；NaN 界永不跳；字符串界按 ToNumber；持仓豁免；`getFactorKeys` 出窗 23/1、含 0 区间 490/0。
- **errors**：无 state build/trigger(null/[]/Set/数字)=null、skip=false、skipped=0；无 state applyWalletTick 抛出逐字 T4a 消息；有 state 重复 age 去重、`[]` 0 键、数字 throw `not iterable`、`'abc'` 字符集回落 445。
- **T4h cross-slice**：四通道注入 + anchor 后 full 含 narrative/issuer/cheat/bpHolder/preCheat/FP/priceBack 预期值；`['cheatGrade']` slow 445 且 T4h 值 = full；fast 2 键不受注入影响；`getFactorKeys` 490。
- **自造随机流 3 seeds × 3 checkpoints**：full vs fast / cheap / 随机 fast 子集（含 organic 时键数=requested∪deps）逐键 Object.is 全过。

**D. 键闭包独立审计（Node 快照基线源码）**：
- 收集 122 条条件：`POINT_TYPES` 28 非空 + premise confirm + 19 个 `*_CONDITION` 常量 + `SELL_POINT_TYPES` 6 档 + 主包 `PACK_DEFINITION` 22 buy / 40 sell；用生产 JS `ConditionEvaluator.collectFactorKeys` 得 **149 唯一键，0 不在 490**。
- 主包 buy 触发键 **85**，∩`TRIGGER_CHEAP_KEYS` = **53**，not-in-fast = **0**。

## 3. Blocking 缺陷（须修复后复验）

### B1. `should_skip_tick_build` 对 `createdAtMs = NaN` 的 age 算式与 JS / 完整构建不一致

- **位置**：`rust/crates/richer-fa/src/lifecycle.rs:333`（`if state.created_at_ms != 0.0`）vs `factor_map.rs:59` / `subset.rs:188`（`js_truthy_f64(state.created_at_ms)`）。
- **最小反例**（快照实跑，零 DB）：
  - 构造：`register_token("0xn", createdAtMs=1700000000000, totalSupply=1e9)` → `patch_state_encoded("0xn", [("createdAtMs", {"$jsNumber":"NaN"})])` → `set_pre_filter([{2,10}])` → `now=1700000000000+5000`。
  - **JS 实测**：`shouldSkipTickBuild = true`；`buildFactorMap = null`；两次调用后 `preFilterSkipped = 2`。
  - **Rust 实测**：`should_skip_tick_build = false`（`preFilterSkipped` 仍 0）→ `build_factor_map = None`（再计到 1）；即 `should_skip_tick_build ⇔ build_factor_map is_none` 不变式在该输入上反向成立。
  - 根因：JS age 为 `state.createdAtMs ? (now-createdAtMs)/60000 : 0`（NaN 为 falsy → 0）；Rust `should_skip_tick_build` 用 `!= 0.0`（NaN != 0 为真 → age=NaN），而 `in_any_range(NaN, [2,10])` 因 `!(false||false)=true` 判在窗；完整构建与 subset 使用 `js_truthy_f64` 得 age=0 判出窗 → 两条路径分裂。
  - 对照：`-0`/`null`/`0`/`±Infinity` 两侧一致；仅 NaN 分叉。
- **期望**：两路径共享同一 age 算式/唯一谓词（JS 同形），此输入 `should_skip=true`、build `None`、两调用各 +1；修复：`should_skip_tick_build` 改用 `js_truthy_f64(state.created_at_ms)` 或抽取共享 `state_age_minutes(state, now)` 供 build/subset/should_skip 共用；补 `createdAtMs=$jsNumber NaN` + preFilter 出窗/在窗单测与 fixture 期望。
- **Spec 依据**：§6.2（“唯一谓词函数…两个调用点的 age 算式相同”“已注册 token `should_skip_tick_build == build_factor_map.is_none()`”）与 §11.6。

### B2. spec §7.2 强制闭包审计缺失；消费侧 T4i fixture 未验证生产 `richer-strategy`

- **现状**：
  1. `t4i_units.rs` 仅有 490/矩阵/9 切片/三清单 sha 断言；**全仓找不到** 对 `POINT_TYPES`/premise/`*_CONDITION`/`SELL_POINT_TYPES`/主包 buy+sell 条件收集键并断言 `149 ⊆ 490` 的 Rust test 或脚本，也没有断言主包 85 触发键 ⊆ fast list。
  2. `t4i_fixtures_parity.rs`（L1221–1810）为 `collectFactorKeys` / `extractBuyRangeFromCondition` / `evaluateTri` **在测试内自实现了一套 parser/evaluator 镜像**（注释称避免把 `richer-strategy` 加进 `richer-fa` 依赖）；生产 `richer-strategy` 代码**从未被 T4i 的 80-op cheap fixture 驱动**。这同时偏离 spec §9.3「消费侧直接复用 `richer-strategy`，T4i 只加集成 fixture，不重写」与 §7.2「用 `richer-strategy::ConditionEvaluator::collect_factor_keys`」。
- **期望**（最小修复，任选其一，零 DB）：
  - 由于 Q6 禁止 `richer-fa` 依赖 `richer-strategy`，把消费侧验证放到 **`richer-strategy` 集成测试**或独立脚本：①读取/解析基线源码条件（POINT_TYPES 28、premise、19 常量、sell 6 档、主包 22 buy / 40 sell）用生产 `ConditionEvaluator::collect_factor_keys` 收集并断言唯一 149 ⊆ 490、主包 85 ∩ cheap 53 ⊆ fast；②将该 49 个条件 op（collect/range/tri/derive）纳入 `richer-strategy` fixture 测试（可复用/引用 T4i 数据，或直接在该 crate 测试中断言同 52 个结果），删掉 `richer-fa` 测试内的重复 parser/evaluator 镜像或明确降级为仅数据构造。
- **Spec 依据**：§7.2 items 3/4（“T4i 必须提供（Rust test 或脚本）以下闭包检查”）、§9.3、§11.8（“149 条件引用键 ⊆ 490”验收项）、§11.12。
- **QA 独立复核（降低风险的事实）**：用生产 JS `ConditionEvaluator` 实测 122 条件 → 149 键 0 缺失、主包 85/53/0 不在 fast；用独立 Rust 探针直接调生产 `richer-strategy` 实测 cheap 条件 op **52/52 一致**。即**当前功能无已知分叉**，缺口在强制验收测试/交付物与测试镜像漂移风险；不改变其作为 spec 明确“必须提供”条的 blocking 性质。

## 4. 性能 Q5：独立实测、口径裁定建议

### 4.1 方法与原始数据（同机背靠背）

命令：在 `/tmp/qa-t4i-snap` 中交替执行 `node rust/crates/richer-fa/benches/fa_t4i_js_bench.cjs` 与已编译 `cargo bench -p richer-fa --bench fa_t4i_bench --offline` 的 release 二进制，3 对（darwin/arm64 vs macos/aarch64，同一 120-tick 固定 rich 状态、同 rosters/fresh/sybil/behavior、full 均 490 键）：

| 运行 | JS full | JS fast(176) | JS cheap(108→110) | JS small(8) | Rust full | Rust fast | Rust cheap | Rust small | Rust clone ref | Rust parse ref |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| pair1 | 82.81 | 53.13 | 14.67 | 3.83 | 37.00 | 13.67 | 4.83 | 3.00 | 1.92 | 37.33 |
| pair2 | 85.60 | 52.50 | 14.88 | 3.96 | 37.25 | 13.88 | 4.83 | 3.04 | 1.92 | 37.83 |
| pair3 | 84.31 | 52.00 | 14.67 | 3.92 | 36.54 | 13.62 | 4.79 | 3.04 | 1.88 | 37.12 |
| 均值(中位数) | 84.24 | 52.54 | 14.74 | 3.90 | 36.93 | 13.72 | 4.82 | 3.03 | 1.91 | 37.43 |
| 研发报告 | — | — | — | — | — | — | — | — | — | 报告：full 2.36× / fast 3.80× / cheap 3.06× / small 1.28×（本 QA 复现 2.28–2.36 / 3.80–3.83 / 3.06 / 1.28–1.29×） |

### 4.2 比值矩阵

| 对比口径 | full | fast(176) | cheap(110) | small(8) | 判定 |
|---|---:|---:|---:|---:|---|
| **Rust 同键集 vs JS 同键集**（同请求键集） | **2.28×**（报告 2.36×） | **3.83×**（报告 3.80×） | **3.06×** | **1.29×**（报告 1.28×） | fast/cheap/full ≥2×；**small <2×** |
| **Rust 触发/子集 vs JS full `buildFactorMap`**（Q5 字面另一种基线） | 2.28× | **6.14×** | **17.47×** | **27.79×** | 全部 ≥2× |
| Rust 相对 full 加速（§8.2 报告项） | 1× | 2.69× | 7.66× | 12.19× | — |
| 结构参考比值 | full/parse **0.98**（<4）；full/clone **19.4**（>4） | — | cheap/full **0.130**（≤0.5 ✓） | small/full **0.082**（≤0.25 ✓） | parse 口径达标；clone 口径不达标（见下） |

### 4.3 方法学评估

- **合格点**：固定确定性状态（两脚本逐行同源：120 ticks、7 钱包、价格/bnb/块号/ts/roster/fresh/sybil/behavior/config 全部对齐，full keys 均 490）；预热 200/500/500/1000 次、迭代 1000/3000/3000/5000 次；输出 mean/median/p95 并以中位数算比；同机背靠背（3 对交替）；Rust 侧 p95 紧贴中位数（抖动 <2%），JS 侧 full p95 有 GC/JIT 长尾（最高 214us vs 中位 85us），但三对中位数稳定、与研发报告比值一致。
- **次要瑕疵**：未绑核/未关后台负载；输出不自动带 commit/环境字段（人工记录）；JS 样本建议更多次或取多轮中位数；状态在迭代间有推进（两侧一致，warmup 后稳定，可接受）。
- **`full/FactorMap clone` 参考比无效性**：spec §8.2 的 A2 镜像是 `build ÷ JSON.parse 同大小因子表`（JS ratio≈1.2）；Rust `full/parse = 0.98 < 4` 对应 A2 且达标。`full/clone = 19.4` 的分母 `FactorMap::clone` 只是 O(n) 结构拷贝（1.9us），并非 A2 口径；把 clone 当 `<4` 硬门会把“clone 很快”误判成“build 很慢”。§11.9 已把次要结构比值降为“报告参考”；建议验收以 `full/parse` 为准、`full/clone` 仅作诊断或从脚本门槛删去。

### 4.4 Q5 裁定建议（8 键是否 blocking）

- **口径解读**：Q5/§8.2 主目标写“同状态/**同请求键集**下，Rust 子集/触发路径 vs JS `buildFactorMap`（或等价 JS 基线）≥2×”。因 JS `buildFactorMap` 不接 neededKeys，“等价 JS 基线”对 subset 应取 JS `buildTriggerFactorMap(同键集)`；按此严格口径，**8 键 1.28–1.29× < 2× 不达标**。但若按字面分母取 `JS buildFactorMap`(full)，small=27.8× 达标；且 8 键是 bench 自选的固定开销微基线（生产主包触发 85 键/cheap 53 键，非 8 键），其 `small/full=0.082` 已满足 §8.2 结构参考 ≤0.25×。
- **建议裁定**：**当前建议不单独判 Q5 blocking，但必须由 Lead 书面确认/登记口径豁免**：①Q5 主目标限定为 full + fast(176) + cheap(108)（均 ≥2×，且覆盖生产 85/53 键集）；或②对 8 键只报告两种基线（同集 1.28× / vs JS full 27.8×），不作 2× 门槛。若 Lead 坚持“任意键集（含 8 键）同集对拍均须 ≥2×”，则 **Q5 升级为 blocking**——最小改进目标是把 Rust small(8) 从 3.03µs 降到 ≤1.95µs（对照 JS 3.90µs），方向：减少 8 键路径固定开销（FastKeySet 构建改为查表式/栈上小集合、避免通用 FactorMap/IndexMap 预分配与 Fnv 构造、8 键内 `actTotalBnb30s` 稀疏扫描避免中间 Vec/重复遍历 events），或登记 Lead 豁免并附理由与基线。
- **benchmark 交付物**：脚本+数据均存在可复跑，本报告 §4.1 即同机数据报告；但仓库未提交独立 benchmark 数据文件（见 N2）。

## 5. 源码审查与跨切片边界

### 5.1 静态红线 / 依赖 / 类型

- `rust/crates/richer-fa/src/` 全量扫描 `\.unwrap\(\)|\.expect\(|panic!|unreachable!|todo!|unimplemented!|SystemTime|std::time|Date\.now|\.round\(\)|unsafe` → **0 命中**；测试文件自身扫描锁（`t4i_hot_path_and_source_guards`）同款通过。
- `Cargo.toml` 仅增加 `[[bench]] name="fa_t4i_bench" harness=false`；无新依赖、无 dev-dependency、无 `richer-strategy` 依赖；`Cargo.lock` 未变；bench 使用 `std::time::Instant`（仅 bench，允许）。
- `TimeMs = f64`；一切 now/时间显式入参；`get_factor_keys(now_ms)` / `should_skip_tick_build(token, now)` / build 均无系统钟。
- `FactorMap` 使用 `IndexMap<Cow<'static,str>, FactorValue, FnvBuildHasher>`；`insert_*` 覆盖保持原位置；`fdv` 单次插入即最终值（Rust 顺序为 marketCap→fdv；JS 字面量为 fdv→marketCap，键序非契约，见 N4）；`FactorValue::{Bool,Undefined}` 编码正确。

### 5.2 `keys.rs`

- `SUBSET_FAST_KEYS` 176 / `TRIGGER_CHEAP_KEYS` 108 与 JS 源清单**同序逐键相等**；`ORGANIC_SHAPE_DEPENDENCY_KEYS` 通过 `pub use crate::organic::...` re-export T4g 单一实现（未复制第二份），与 JS 同序相等；三 sha 常量与实测一致；cheap⊆fast、organic⊆fast、cheap∪organic=110、并集=176。
- `FastKeySet` 176-bit bitset（3×u64 + len），`fast_key_index` 是 176 个精确字符串 arm，索引 0..175 无重且与清单同序（独立探针验证）；`can_use_subset` 空集 true。

### 5.3 `subset.rs`（1474 行）

- 独立子集实现，不调用 `build_factor_map_inner` / `build_factor_map_with_needed`（源码锁 + 人工核对）；分配容量 = `eff.len()`（organic 请求时 requested∪deps），不分配/填充 490 map；不碰 positions/peakProfit/mmShape；准确复刻 JS 的 `currentVsLaunchPct || _hasCheatAnchor` 锚 min 单调更新。
- 有效键集：仅请求 `secSinceOrganicShape` 且缺依赖时 clone bitset 并并入 12 deps，否则直接借用 requested。organic 末尾同函数同序调用 `note_organic_shape_state`。
- 稀疏快路径：`activity_sparse_raw` 仅用于纯总量 8 键 + `buyTickBnb`（且 8 键/全部纯总量或单 buyTick；含 anchor/wallet/split 等键自动回落完整 activity 路径）；`chg_of_windows_raw` 对 5/10/30s 反扫等价正向 overwrite；`blockLiquidity` 内联与完整同式（排序/中位 floor(n/2)/CV toFixed 3）；`crowd_wallets_30s` 快路径与参考 `toFixed(6)` 分组一致；随机 fixture 与独立探针逐键 Object.is 均验证。
- 不可达漂移分支（Q3）：未实现 `minVsFirstPricePct`/`maxTickGapAfter20TradesSec`/holderHistory 7 死发射及 6 个仅 needAny 键；均不在 fast 清单，公共 API 永不进入 subset；未误加入常量；未登记 divergence 文档（轻量观察，见 N6）。

### 5.4 `factor_map.rs` / neededKeys 门控

- 入口 `needed_keys` 有效化：None=full；Some 且含 `secSinceOrganicShape` 时 union 12 deps；`_need`/`_needAny` 语义与各切片 helper 一致。base 445（370 literal + 75 无条件追加）恒在场；条件组 45 键按组/门槛/逐键发射；`fdv == marketCap`；`debug_assert` 键数范围 `[445, 490]`。
- 慢路径额外 clone 了 needed 键集（即使未请求 organic）——与 spec “其余借用”建议不符，但仅慢路径小集合，非热路径，非阻塞（N5）。
- T4g 尾部：`if needed.is_none()` 才推进 mmShape；organic 仅请求时推进；T4h `project_injections` 在 mmShape/organic 前无条件执行；与 spec §2.5 副作用矩阵一致（独立探针验证）。

### 5.5 preFilter / emit / errors

- `prefilter.rs`：`AgeRange` 保存 `min_raw/max_raw` 以匹配 `getPreFilter` 原值编码（含 `$jsNumber` NaN/-0/Infinity、字符串、`??` 仅换 null/undefined）；`in_any_range` 与 JS `!(age<min || age>max)` 同式；`parse_age_ranges` 对 falsy/空数组→None、非数组真值包一层、越界 NaN/字符串语义一致；`[null]` 元素 Rust 得 [-Inf,Inf]（jsOnly，spec 已注明）。
- `set_pre_filter` 不重置 `pre_filter_skipped`；`get_factor_keys` 走探针 state 完整构建（受 preFilter 影响、出窗 23/skipped+1、不入 `_states`、不动 stats），未做静态键表绕过。
- `emitFactors`：emit false 不 build（`preFilterSkipped` 不增）、返回 `{factors:null,…}`；emit true 出窗不 emit；defer 两段 emit/事件形状/tick 字段与 applyWalletTick 两段 as-of 均经 emit-off fixture 与独立双探针验证。
- `build_trigger_factor_map`：先查 state（无 state 返回 Ok(None)，先于 neededKeys，数字不抛为 Rust 类型边界）；`None`→full；`Some(keys)`：全 fast 且未持仓 → `should_skip_tick_build`（计数）→ subset；持仓或含非 fast → 完整 needed 路径（IndexSet 去重，未知键保留慢路径）；空集区分于 None。
- **B1**：`lifecycle.rs:333` age 用 `created_at_ms != 0.0`，与 build/subset 的 `js_truthy_f64` 不一致（NaN 分叉）。

### 5.6 旧测试适配 / 断言强度 / 越界检查

- `abc9f8d4` 改动旧测试仅：①`FactorMap` 键类型 `String -> Cow`（`k.as_ref()`、`k.clone().into()`）；②T4e/T4f/T4g parity 的 `actualKeys` 增加 `sort()`——核对旧 fixture `actualKeys` 原本即排序，属对齐而非放宽；③`AgeRange` 字面构造改 `AgeRange::from_number_bounds`（补 raw 字段）；④T4d/T4e/T4f/T4g/T4h parity 的 `T4x_KEYS.contains(&k.as_str())` 改迭代比较。**无断言删除/放宽/跳过**；T4a–T4h fixtures 未改动且回归全绿。
- T4i 未改任何其它切片生产公式语义：改动其它切片文件主要是 `KeyLookup`/`needed_keys` 参数化、稀疏活动/动量共享 helper、T4g 尾部 needed 判断与 T4h 投影接入；全部 T4a–T4h 单测/fixtures 与 T4i cross-slice fixture 验证通过。
- T4h neededkeys/cross-slice：T4h 原 neededkeys fixture 在 T4i 子集快路径落地后仍过（T4h 集成 15/15 通过）；`fa-t4i-cross-slice-001` 独立探针 10/10 验证 T4h 67 键在 full/slow-needed/subset 下行为、anchor min 与 `priceBackToAlmostLaunch`。

## 6. 非阻塞遗留与观察

| # | 观察 | 证据/说明 | 建议 |
|---|---|---|---|
| N1 | `fixture-index.json` 未登记 T4i | `docs/rust-migration/fixture-index.json` 的 `smallFixtures`/`largeFixtures` 均 `[]`（不仅 T4i）；`ledger.json` M1-T4i `status:"pending"`/`owner:null`；`active-surface.md`/`test-matrix.json` 无 T4i 条目 | Lead/PM 按流程登记/更新 |
| N2 | `fa-t4i-large-001`（182）未创建/未登记；benchmark 数据报告未入库 | spec §10.3 列 large 大文件（不进 git）；仓库只有 bench 脚本，无独立数据报告文件（本报告 §4 给出可复现数据） | 补 182 大文件与 fixture-index 登记；bench 数据归档到 gate/ledger |
| N3 | `full/FactorMap clone` 参考比 19.4 > 4 | 仅 `full/parse=0.98<4` 对应 A2 镜像；§11.9 已降为“参考” | 明确以 `full/parse` 为准；或脚本注释/删除 clone 门槛避免误判 |
| N4 | Rust 键插入顺序与 JS 不逐字一致 | JS 字面量 `fdv` 在 `marketCap` 前一键；Rust `factor_map.rs` 先 marketCap 后 fdv，且各切片块序不同；键序非契约（§2.2 #6，compare 忽略键序）；`t4i_units` 锁的是 Rust 内部顺序 `fdv==mc+1` | 文档标注/如需字节序对拍再统一 |
| N5 | 慢路径 clone needed 键集 | `factor_map.rs:167` 对非 organic slow path 也 clone `IndexSet`；spec §8.2 建议借用 | 可选优化，非热路径 |
| N6 | 不可达漂移分支未实现/未登记 divergence | Q3 允许不实现；实现直接省略，公共 API 不可达、常量未误加 | 可在 divergence/spec 备注登记（若流程要求） |
| N7 | T4i 条件闭包/生产策略验证以测试本地镜像替代（已升 B2） | `t4i_fixtures_parity.rs` L1221–1810 本地 parser；本 QA 独立生产探针 52/52 通过 | 随 B2 一并解决 |
| N8 | benchmark JS 段噪声/无 pinning/无 commit 输出 | JS full p95 最高 214us vs 中位 85us；三对中位稳定复现报告 | 可选：多轮中位/绑核/输出带环境与 commit |
| N9 | `cargo clippy` 未运行 | 本机工具链未安装 clippy 组件 | 有 clippy 的环境补跑零新增确认 |
| N10 | T4i fixture 命名 alias | spec §7.2 写 `fa-t4i-trigger-keys-001`，实际为 `fa-t4i-cheap-001` 的 `deriveTriggerKeys` 段（notes 已注明 alias）；`cross-slice-001` 为额外 fixture | 文档统一即可，非阻塞 |

## 7. 复现命令与临时产物

```bash
# 隔离快照
rm -rf /tmp/qa-t4i-snap && mkdir -p /tmp/qa-t4i-snap
git archive abc9f8d4 | tar -x -C /tmp/qa-t4i-snap

# 测试
source "$HOME/.cargo/env"
(cd /tmp/qa-t4i-snap/rust && CARGO_BUILD_JOBS=2 cargo test -p richer-fa --offline)
(cd /tmp/qa-t4i-snap/rust && CARGO_BUILD_JOBS=2 T4G_INTEGRATION=1 T4H_INTEGRATION=1 T4I_INTEGRATION=1 cargo test -p richer-fa --offline)
(cd /tmp/qa-t4i-snap/rust && CARGO_BUILD_JOBS=2 cargo test -p richer-fa --offline --test t4i_fixtures_parity -- --nocapture)
(cd /tmp/qa-t4i-snap/rust && CARGO_BUILD_JOBS=2 cargo test --workspace --offline)

# Recorder / 独立校验（QA 自写脚本位于 /tmp/qa-t4i-indep）
cd /tmp/qa-t4i-snap
node scripts/rust-parity/record-fa-t4i-fixtures.cjs --check
node scripts/rust-parity/record-fa-t4i-fixtures.cjs --out /tmp/qa-t4i-recorded && diff -rq rust/fixtures/fa/t4i /tmp/qa-t4i-recorded
node /tmp/qa-t4i-indep/meta.cjs /tmp/qa-t4i-snap           # 12/12 metadata
node /tmp/qa-t4i-indep/replay.cjs /tmp/qa-t4i-snap         # 413 non-jsOnly + 5 jsOnly + 2 events + 4 oracle, 0 diff
node /tmp/qa-t4i-indep/probe.cjs /tmp/qa-t4i-snap          # 136/136 direct JS probe
(cd /tmp/qa-t4i-indep/rs-probe && CARGO_TARGET_DIR=/tmp/qa-t4i-indep/rs-target cargo run --offline -- /tmp/qa-t4i-snap/rust/fixtures/fa/t4i /tmp/qa-t4i-indep/rust-out.json)
node /tmp/qa-t4i-indep/compare-rust.cjs                    # 364 pass/0 fail/54 skipped, events 2/2
(cd /tmp/qa-t4i-indep/rs-strategy-probe && CARGO_TARGET_DIR=/tmp/qa-t4i-indep/rs-target cargo run --offline)  # 52/52
(cd /tmp/qa-t4i-indep/rs-probe && CARGO_TARGET_DIR=/tmp/qa-t4i-indep/rs-target cargo run --offline --bin nan_probe)  # B1 反证

# 性能背靠背
cd /tmp/qa-t4i-snap
node rust/crates/richer-fa/benches/fa_t4i_js_bench.cjs
(cd rust && CARGO_BUILD_JOBS=2 cargo bench -p richer-fa --bench fa_t4i_bench --offline)
```

临时产物均在 `/tmp/qa-t4i-*`、`/tmp/qa-t4i-indep/` 下（QA 自建）；仓库内仅新增本报告，未改代码/spec/fixtures，未 commit。

## 8. 最终结论

**FAIL（commit `abc9f8d4`）**，blocking **2 项**：

1. **B1（功能）**：`should_skip_tick_build` 对 `createdAtMs=NaN` 使用 `!= 0.0` 而 build/subset 使用 `js_truthy_f64`，导致 preFilter `[2,10]` 下 Rust `shouldSkip=false / build=None / skipped 0→1`，与 JS `true / null / 2` 相反且破坏“已注册 token `should_skip ⇔ build is_none`”不变式（spec §6.2/§11.6）。修复：共享同一 age 算式/predicate + 补 NaN createdAtMs 单测与 fixture。
2. **B2（交付物）**：spec §7.2 强制要求的 149 条件引用键闭包检查（含主包 85/53 ⊆ fast）在 Rust test/脚本中缺失；T4i 消费侧 fixture 在 `t4i_fixtures_parity.rs` 用测试本地 parser/evaluator 镜像而非生产 `richer-strategy`，违反 §9.3/§7.2。QA 独立验证当前生产 `richer-strategy` 行为 52/52 一致、149 键闭包成立，无已知功能分叉，但强制验收项须补齐或由 Lead 明确豁免登记。

其余核心验收（171 项测试全绿与 env 集成、workspace 606 绿、12/12 fixtures 字节一致、元数据 12/12、独立 JS 回放 413+5+2+4 零差异、独立 Rust FA 探针 364/0、生产 strategy 探针 52/52、136/136 直接探针、静态红线/依赖/T4h 兼容）均通过。**Q5**：full 2.28–2.36× / fast 3.80–3.83× / cheap 3.06× 达标；8 键同集 1.28–1.29× 低于 2×，需 Lead 按 §4.4 明确口径（限定生产键集/full 基线）或签字豁免；若坚持 8 键硬门槛则升级 blocking。修复 B1/B2 并按 §4.4 落定 Q5 口径后建议复验转 PASS。
