# QA 验证报告：M1 core 叶子实现（jsnum / launch_price / fa-shared-constants / fa-pure-monitors）

- 审阅人：rm-qa（独立 QA）
- 日期：2026-12-24
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；`git diff 093732b3..HEAD -- <上述 13 个 JS 源文件>` 为空
- 被测对象：
  - `rust/crates/richer-core/src/jsnum.rs` + `jsnum/{bigint,bitwise,fixture,json,math,number_to_string,parse,string_to_number,to_fixed,transcendentals,value}.rs`
  - `rust/crates/richer-core/src/launch_price.rs`
  - `rust/crates/richer-core/src/fa_shared_constants.rs`
  - `rust/crates/richer-core/src/fa_pure_monitors.rs`
  - `rust/crates/richer-core/tests/{jsnum_fixtures_parity,launch_price_parity,fa_shared_constants_parity,fa_pure_monitors_parity,core_fixtures_parity}.rs`
  - `rust/fixtures/core/{js-numeric,launch-price,fa-shared-constants,fa-pure-monitors}.json`
- 环境：macOS arm64，Node `v23.4.0` / V8 `12.9.202.28-node.11`，rustc `1.100.1`，cargo `1.100.1`
- 方法：运行正式 cargo 测试 + 独立 Node oracle 复算 + 临时 Rust 探针（`/tmp/qa-probe`，未入仓）对真实 JS 模块做差分 fuzz；不修改被测代码/其它文件，不 commit。

## 结论摘要

**结论：FAIL（核心叶子实现主体质量高、全部 fixture 与 100k 位级闸门通过；但 `jsnum` 的 BigInt 比较语义存在 2 类可复现的 JS/spec 偏差，且未被现有 fixture 覆盖，构成 blocking。）**

| 项 | 结果 |
|---|---|
| `cargo test --manifest-path rust/Cargo.toml -p richer-core -- --nocapture` | 全绿：108 unit + 8 条 T3 fixtures + 6 monitors + 2 shared + 2 jsnum + 3 launch；0 failed |
| `jsnum_fixtures_parity`（6008 例） | 6008 / 6008 passed，0 failed（含全部 `$jsBigInt`/jsOnly 用例，无 skip） |
| `launch_price_parity`（228 例） | 228 / 228 passed，0 failed |
| `fa_shared_constants_parity`（19 例） | 19 / 19 passed，0 failed |
| `fa_pure_monitors_parity`（37 例） | 37 / 37 passed，0 failed |
| 既有 T3：108 unit + 331 fixtures | 108 passed；331 total = 325 compared / 325 passed / 6 jsOnly skipped / 0 diff |
| ignored / skip 合规性 | 仅 1 个 `#[ignore]`（`dump_fuzz_samples`，手动导出门禁样本，非断言测试）；已手动执行并独立 Node 对拍 0 diff。T3 的 6 个 jsOnly skip 为既有协议 skip。无静默跳过 |
| 100k 位级 fuzz 声明 | 已独立复跑并 Node 校验：String 111,040 例 0 diff；log/log2/log10 各 100,003 例 0 diff；exp 120,004 例 0 diff；pow 125,340 例 0 diff（NaN payload 按 spec 忽略） |
| launch_price 浮点顺序 / 禁 FMA / fdlibm 真实性 | `fit`/`loss` 无 FMA 无重排；`fit` 41 例随机差分与真实 JS 位级 0 diff；transcendentals 为真实 V8 fdlibm 移植（含 arm64 FMA 收缩复现），100k 位级全等，非硬编码 |
| 共享常量逐值与字符串 | fixture 19/19 与真实 JS 模块逐键/逐字节复核一致 |
| monitors Value 层 / ext_index / 手写 matcher | 37/37 fixture 与真实 JS 复核一致；swings 600 例、burst 1350 例、regex 5000 例随机差分无核心算法偏差（另有非阻塞 Value/输出编码缺口，见 §5） |
| 偷工 / 硬编码 / 测试特判 | 未发现；实现中无 fixture id/期望值硬编码，无按用例分支 |
| 跨 crate 依赖 | `richer-core` 仅依赖 `serde`/`serde_json`/`rust_decimal`/`zmij`，不依赖 `richer-fa`/`richer-strategy`/`richer-analysis` |

## 1. 正式执行命令与结果

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-core -- --nocapture
```

测试输出汇总（`/tmp/qa_m1_core_test.log`）：

- unittests `src/lib.rs`：`108 passed; 0 failed; 0 ignored`（含 `js.rs`、T3 模块单测）。
- `tests/core_fixtures_parity.rs`（8 tests 全过）：

| 模块 | total | compared | passed | skipped_jsOnly | diffs |
|---|---:|---:|---:|---:|---:|
| platforms | 24 | 23 | 23 | 1 | 0 |
| fp-retry-tracker | 16 | 16 | 16 | 0 | 0 |
| tick-debouncer | 41 | 41 | 41 | 0 | 0 |
| sell-debounce | 94 | 90 | 90 | 4 | 0 |
| buy-signal-throttle | 32 | 32 | 32 | 0 | 0 |
| replay-yield | 22 | 21 | 21 | 1 | 0 |
| sell-confirm-debouncer | 58 | 58 | 58 | 0 | 0 |
| block-clock | 44 | 44 | 44 | 0 | 0 |
| **合计** | **331** | **325** | **325** | **6** | **0** |

- `tests/fa_pure_monitors_parity.rs`：6 tests 全过；`total=37 compared=37 passed=37 skipped=0 diffs=0`。
- `tests/fa_shared_constants_parity.rs`：2 tests 全过；`total=19 compared=19 passed=19 skipped=0 diffs=0`。
- `tests/jsnum_fixtures_parity.rs`：3 tests：`js_numeric_fixture_parity` 通过（`total=6008 passed=6008 failed=0`）、`jsnum_tie_whitespace_bigradix_gates` 通过、`dump_fuzz_samples` 为 `ignored`。
- `tests/launch_price_parity.rs`：3 tests 全过；`total=228 passed=228 failed=0`；`launch_price_constants_bits`、`launch_price_tie_and_string_coercion_supplemental` 通过。
- doc-tests：0 tests。

### 1.1 ignored 与 skip 合规性复核

- 全 crate 仅 `tests/jsnum_fixtures_parity.rs:428` `#[ignore]` 一个测试：`dump_fuzz_samples` 是手动导出大规模 fuzz 样本的工具（需 `JSNUM_FUZZ_DUMP` 环境变量；未设环境变量时直接 return），不是断言测试；无其它被忽略测试。
- 手动执行该 ignored 测试并独立校验，见 §2.1，结论 0 diff；不存在以 `#[ignore]` 静默跳过校验的情况。
- T3 的 6 个 `skipped_jsOnly` 由 `core_fixtures_parity.rs:119` 按 fixture `jsOnly` 元数据显式跳过并计入输出；与 T3 QA 报告结论一致（引用身份/已裁定 jsOnly 用例），未掩盖新叶子问题。
- `fa_shared_constants_parity`、`fa_pure_monitors_parity`、`launch_price_parity`、`jsnum_fixtures_parity` 中 `jsOnly` 用例均未跳过（jsnum 的 9 个 jsOnly 由 Value adapter 实际执行并对拍）。

### 1.2 JS oracle 侧单测回归（零 DB 零网络）

独立执行以下 JS 单测，全部 0 失败：

- `test/_test_launch_price_p0.cjs`：13 passed / 0 failed
- `test/_test_mm_shape_monitor.cjs`：97 passed / 0 failed
- `test/_test_mm_strong_shape_lost.cjs`：71 passed / 0 failed
- `test/_test_burst_cooldown_exit.cjs`：28 通过 / 0 失败
- `test/_test_holder_concentration_factor.cjs`：24 passed / 0 failed
- `test/_test_entry_small_sell_bundle_exit.cjs`：20 passed / 0 failed
- `test/_test_gmgn_router_share.cjs`：7 通过 / 0 失败
- `test/_test_stall_restart.cjs`：73 passed / 0 failed
- `test/_test_cheat_grade.cjs`：142 断言全过
- `test/_test_weak_zhuang_system.cjs`：37 通过 / 0 失败
- `test/_test_sell_point_type_router.cjs`：107 通过 / 0 失败
- `test/_test_uptrend_cognition_factors.cjs`：75 通过 / 0 失败
- `test/_test_fa_backtest_speedups.cjs`：7 通过 / 0 失败
- `test/_test_current_vs_launch_factor.cjs`：40 通过 / 0 失败
- `test/_test_mm_early_organic_absorption.cjs`：18 passed / 0 failed
- `test/_test_mm_early_sellpoint.cjs`：14 passed / 0 failed
- `test/_test_mm_early_sellpoint_block.cjs`：18 passed / 0 failed
- `test/_test_t440_sell_split_legs.cjs`：25 通过 / 0 失败

### 1.3 fixture 来源与基线完整性

- 对 4 份 core 叶子 fixture 的 `sourceDigests` / `sourceSha256` 与当前 JS 文件 sha256 逐项复核：`js-numeric.json` 7/7、`launch-price.json` 7/7、`fa-shared-constants.json` 10/10、`fa-pure-monitors.json` 5/5 全部匹配。
- `git diff 093732b3..HEAD --` 上述 13 个 JS 源文件为空，确认 oracle 源未被迁移期间改动。
- `scripts/rust-parity/core-fixture-codec.cjs` 已支持 `$jsBigInt` 的 encode/decode/validate（L39、L85、L140），闭合 QA B2。

## 2. 独立复跑验证（不只看测试结果）

### 2.1 100k 位级 fuzz 闸门（`dump_fuzz_samples` 独立复跑 + Node 校验）

命令：

```bash
export PATH="$HOME/.cargo/bin:$PATH"
JSNUM_FUZZ_DUMP=/tmp/rust_jsnum_fuzz.txt \
  cargo test --manifest-path rust/Cargo.toml -p richer-core \
  --test jsnum_fixtures_parity dump_fuzz_samples -- --ignored --nocapture
```

输出：`str=111040 pos=100003 (log/log2/log10 each) exp=120004 pow=125340`。用 Node v23.4.0（arm64/V8 12.9.202.28-node.11）逐行重算并按 IEEE bits 比对：

| 域 | 样本数 | 非 NaN 逐位 diff | 结果说明 |
|---|---:|---:|---|
| `String(x)`（含 tie、1e14 量级、subnormal、10^k/2^k 邻域、±0/Inf/NaN） | 111,040 | **0** | 逐字节相等 |
| `Math.log` | 100,003 | **0** | NaN payload 与 V8 不同（5,002 例），按 spec §3.14/fixture 规则 NaN 只比结构不比 payload；非 NaN 位全等 |
| `Math.log2` | 100,003 | **0** | 同上（5,002 例 NaN payload 差异） |
| `Math.log10` | 100,003 | **0** | payload 也一致 |
| `Math.exp` | 120,004 | **0** | 全等 |
| `Math.pow` | 125,340 | **0** | 特殊值全网格 + 随机；NaN payload 差异 10,225 例（仅 NaN 内部表示） |

另外独立 fuzz：

- 大进制 `string_to_number`：20,000 例（hex 8,000 + bin 8,000 + oct 4,000，17~112 位）Rust vs Node bits **0 diff**。
- `Number(BigInt)`：800 例随机大整数（1~1200 bit，正负）Rust `BigUint::to_f64` vs Node `Number(bigint)` bits **0 diff**。
- 失败用例 `0x3e1766e34ad651b9d890ca7`：Rust bits `458f0bb371a56b29` 与 Node 一致。

### 2.2 jsnum 广泛随机差分（真实 Node vs Rust 探针，2956 例）

覆盖 `number_to_string` / `string_to_number` / `parse_float` / `parse_int` / `to_fixed` / `to_precision` / `to_exponential` / `round,floor,ceil,trunc,abs,max,min` / `log,log2,log10,exp,pow,sqrt` / 位运算 / 谓词 / 关系与相等比较 / 逻辑 / 数组 includes,indexOf / `to_number_value` / `to_string_value` / `json_stringify_number` / `json_parse_value` / `json_parse_number` 数字、空白、BigInt、数组对象等。

除以下明确归因外，**无其它 diff**：

- `parse_int` 大非 2 次幂进制 1 例（见 §5 N1，spec 与 V8 实现差异）。
- BigInt 关系比较（见 §4 blocking B2；含数组先 ToPrimitive 成字符串再与 BigInt 比较的同根问题）。
- `same_value_zero(["1"], ["1"])` 1 例：测试脚本复用同一数组引用导致 JS 同引用 true，Rust JSON 两次序列化为不同对象；属测试构造 artifact，非实现问题（fixture 标量范围不涉及引用身份）。
- 14 例 `json_parse_number` 非数字 JSON/非法文案差异：公开 API 按 spec 只定义数字解析（fixture harness 使用 `json_parse_value` 处理 `[]`/`{}` 并已通过），非法文案除 `"NaN"` 外 spec 未锁定，属测试脚本过度期待。

### 2.3 BigInt 专项差分（2600 例）

对照 Node：

- `Number(BigInt)` / `to_number_value(BigInt)`：0 diff。
- 关系/相等比较（BigInt vs Number / String 双向，共 1800+ 例）：**129 diff**，归为 §4 B1（5 例）与 §4 B2（124 例）。
- 典型结果：`loose_equal(BigInt("0"), 0.0001)` Rust `true` vs Node `false`；`gt(Str("12.5"), BigInt("0"))` Rust `true` vs Node `false`；`gt(BigInt("9007199254740993"), Str("9007199254740993"))` Rust `true` vs Node `false`。

### 2.4 launch_price 独立复算

- **fixture 228 例与真实 JS 模块回算**：launch-price 全量 op 复核，除脚本对 constants 期望结构误读外 **0 实际 diff**（含 fit 的 p0/seed_str/seed、mulberry32、cache_fingerprint sha1、cache_line、cache_line_parse、cache_load_missing）；cache 解析与真实 FA `_loadFlapP0Cache` 逻辑（UTF-16 长度、`line[40]`、`Number(slice(41))`、重复 hash 覆盖保位）一致。
- **fit 独立差分**：41 例随机/边界 ticks（真实数值、tie token_amount bits `4311a9745977b851`/`42b9639a44af5290`/`42d6eaac64f9c128`、字符串 `"1e7"`/`"0.1"`/`"abc"`/`""`、null/缺失字段、NaN/±Infinity/-0、数组字段、`BUY`/空 trade_type、非数组/长度<2、null/undefined 元素 TypeError）**41/41 位级 0 diff**（与真实 `src/market-analysis/launch-price.js` 对比）。
- **floor 独立差分**：900 组随机 JS 值对；887 组一致；13 组 diff 全为 BigInt `launchConst` + 字符串 `minRel`（例 `floorLaunchPriceBnb(1n, "2e-9")` JS 返回 `1n`，Rust 返回 `"2e-9"`），根因同 §4 B2，不是 floor 自身算术问题。
- **p0 独立差分**：800 组随机 JS 值对；758 组一致；42 组 diff 全为 JS 抛 `TypeError: Cannot mix BigInt and other types`（`quoteBnbRate` 传 BigInt，超出 spec 输入契约 number/string/bool/等），Rust 返回数值（见 §5 N3）。
- **浮点顺序与 FMA 审查**：
  - `launch_price.rs` 内无 `mul_add`/FMA/重排：`loss` 的 `s += e1*e1 + e2*e2*4.0`、`eth += ±de`、`k/(n2*n2)`、`delta = d*sj*(0.3+r)`、返回 `b0/(1e9+b1)` 均按 JS 逐操作 IEEE RN；坐标下降 PRNG 14400 次序、快照 0/299/1799 与 step 减半时机均与 JS 源逐行一致。
  - `launch_price.rs:77-78` p0 左结合 `((max_num * COEF) / 1e18) * rate`，无 FMA。
  - `transcendentals.rs` 不是硬编码：为 V8 12.9 fdlibm 逐函数移植；`mul_add` 仅用于复现 Node arm64 clang FMA 收缩的 fdlibm 表达式（L59-61 注释），100k 位级验证已证明非硬编码且本机逐位一致；`sqrt` 用硬件 `f64::sqrt`。
  - 无 `{:e}`/`Display` 最短数字串：`number_to_string.rs` 使用 `zmij 1.0.23` + ES 阈值重排，111k 位级 0 diff。
  - 无时钟/IO/随机：`launch_price`/`jsnum`/`fa_shared_constants`/`fa_pure_monitors` 无 `SystemTime`/`Instant`/`fs`/网络/rand（`fit` 仅确定性 `Mulberry32`）。

### 2.5 共享常量独立复核（真实 JS require vs fixture/Rust）

用 Node 直接 `require` 9 个 JS 模块与 `fa-shared-constants.json` 19 例期望逐项核对：

- `AGGREGATOR_ROUTER_ADDRS` 9 项顺序/小写/42 位、`GMGN_ROUTER_ADDR` 首项、size、`is_gmgn_router_addr`、raw has vs consumer lower-case 契约：一致。
- `MARKET_MAKER_BUY_TYPES` 13 项顺序、`marketMakerBuyTypeCondition` / `notMarketMakerBuyTypeCondition` 全文、`isMarketMakerBuyType` 真值表（含已移除类型/尾空格/null/非字符串）：一致。
- `ACT_STAGE_HOT_MIN_ATH_VS_PCT=80`、`isColdStage` 全表（含 `-Infinity` false、`80` false、`-0` true）：一致。
- `CHEAT_LEVEL_SCORES` 5 子表、无 `abnormal`、投影查表：一致。
- `SELL_CAP_LINES`/`SELL_CAP_USD_PER_BNB=745`/`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC=180`/`SELL_POINT_TYPE_VERSION=SPT8`、`sellCapUsdNote` 19 组全表、`SELL_POLICY_VALUE_DOMAIN` 6 键单元素 `['skip']`、`STALL_QUIET_HOLD_MODES`、`STALL_QUIET_HOLD_DEFAULTS`、`ACTIVITY_HOLD_DEFAULTS`（`SGL.ACTIVITY_HOLD_DEFAULTS === router.ACTIVITY_HOLD_DEFAULTS` 为 true）：一致。
- `SELL_PASS_GATE_IDS=['weak_zhuang']`、源文件 L147 原文、`validate_sell_pass_gate` 错误文案：一致。
- `ENTRY_SMALL_SELL_BUNDLE*` 全字段/键序/description（含 `≥`/`~`/全角字符）与 13 组签名函数：一致。
- `BURST_COOLDOWN_DEFAULTS` 与 4 个 `BURST_CREW_*` 常量、holder 12 常量 + `LEVEL_BUCKETS` + 14 exportNames + `judgeHolderConcentration` 全分支表：一致。
- 常量模块无 `Date.now`/网络/DB；`STALL_QUIET_HOLD_DEFAULTS.mode='filter'` 与 `MODES[0]` 一致；sum 定值均 f64。

### 2.6 fa-pure-monitors 独立复核

- **全量 37 例 fixture 与真实 JS 回算**：用真实 `burst-cooldown-exit.js`、`mm-shape-monitor.js`、源码提取的 `detectSwings` / `_detectSwingsOnArr` 计算并解码 fixture 输入/期望，**37/37 0 diff**（覆盖 burst locate/build/eval、tie-break 0x4509、toFixed(4)、`||` vs `!= null`、swings 9 组/阈值 5/8/20/ext_index 重复点、mm 常量/宽松严格三态/证据优先/豁免清单/53 条签名表）。
- **手写 JS 等价 matcher**：5000 条随机+定向文本（Unicode 空白含 U+0085/U+FEFF/U+00A0/U+3000/U+2028/U+2029、全角字符、emoji、`!=`、多种引号、53 条语料扩展）与真实 `RegExp`（由 `MARKET_MAKER_BUY_TYPES` 构造的正向正则 + `/\b(?:profitPercent|drawdownFromHighestSinceLastBuy)\s*<=?/`）比对：**0 diff**（pos true 32、loss true 553）；§5.4 必测反例全部通过（`éprofitPercent <= 1` true、U+0085 false、U+FEFF true、NBSP/tab/newline true、全角 p false、_ 前缀 false）。
- **swings 随机差分**：600 组随机价格序列（2~29 点、重复/单调/随机游走/零价/NaN、阈值 0.1~50、BP 附加字段保留、FA 归一 `{dt,priceBnb}`）与真实 JS 对比：核心 points/legs/lastDir/ext/amplPct 算术 **0 diff**；另有 37 组 JS 输出非有限（0 价导致 `amplPct=±Infinity/NaN`）时 Rust JSON 输出为 `null`（非阻塞，见 §5 N2）。
- **burst 随机差分**：350 组 locate + 350 组 build + 650 组 eval（随机 ring 乱序/缺 ms/缺 bnb/NaN/空钱包、ownWallets 缺失/null/Set、cfg 部分键/0/null/NaN/字符串/布尔、view 缺失字段/NaN/假值、now 边界）：locate 350/350、build 350/350、eval 558 个完整 view 全 0 diff；92 个 eval diff 全部来自不完整/含 NaN 的 view 字段（非阻塞，见 §5 N2）。

## 3. 实现审查结论（偷工 / 规范 / 依赖）

- **无硬编码期望/按测试特判**：搜索实现源码无 fixture id、魔法期望值（696778/379222/644647/121003 等仅出现在测试断言或 JS 基线）、无按数据特判分支；transcendentals 常量与 fdlibm 表一致，且 100k 随机位级对拍证明算法为真实移植。
- **未跳过校验**：`*_fixture_parity` 全部真比较；`launch_price_parity` 顶层 `expected_bits_be` 硬断言位级；`fa_pure_monitors_parity` 对 `$jsSet` 顺序/键集合真比较；`fa_shared_constants_parity` 读取真实 JS 源行并校验 `SELL_PASS_GATE_IDS` 声明。
- **跨 crate 依赖裁定**：`cargo tree -p richer-core --depth 1` 仅 `rust_decimal`/`serde`/`serde_json`/`zmij`；无 `richer-fa`/`richer-strategy`/`richer-analysis`/`richer-backtest` 依赖；jsnum/launch_price 无 `sha1` 依赖（SHA-1 仅在测试 helper 内自实现）。
- **WIP `js.rs` 三缺陷**：均已消除。`js_number_to_string`（L133-135）、`js_number_parse`（L127-129）、`js_math_round/floor/max/min`（L138-161）、`js_is_truthy`（L164-166）、`js_to_string_value`（L100-102）、`js_number_parse_str`（L63-65）均委托 `jsnum`；全文件无 `{:e}`、无 `char::is_whitespace`、无 f64 逐位 radix 累加。仍保留 531 行的 T3 `JsNum`/`js_json_stringify` 等 wrapper 辅助层（非重复数值语义；与「薄 re-export」字面要求有差异，见 §5 N4）。
- **空白集/大进制/BigInt**：`string_to_number.rs:9-28` 显式码点表（含 U+FEFF/U+00A0/U+2028 等，排除 U+0085/U+180E/U+200B/U+001C-1F）；大进制走 `BigUint` 精确整数 + ties-even 一次舍入（20k fuzz 0 diff）；`$jsBigInt` 走 `BigInt` 十进制精确解析 + `BigUint::to_f64`（800 随机 0 diff，`10^400→Infinity`、`9007199254740993→9007199254740992`）。
- **launch_price 禁止项**：`fit`/`loss` 无 FMA/重排/时钟/IO/随机；`format!("{:e}")`/`Display` 未用于对外数值字符串；`f64::round`/`f64::max` 未替代 jsnum。
- **缓存归属说明**：`launch_price.rs:329-379` 实现了指纹文本/缓存行格式/缓存文本解析的纯 helper（无 SHA1/IO依赖），SHA-1 由测试 helper 计算；spec §4 原意缓存与 SHA-1 归 `richer-fa`，此处落在 core 属纯 helper 扩张（未违反零 sha1 依赖红线，见 §5 N6）。

## 4. Blocking 清单（必须修复或 Lead 裁定后才可 PASS）

### B1. jsnum：BigInt 与极小正小数比较/宽松相等错误

- 位置：`rust/crates/richer-core/src/jsnum/bigint.rs:430-440`（`cmp_biguint_f64` 的 `is_int` 判定）+ `value.rs:157-188`（`cmp_bigint_f64`）、`value.rs:327-339`（numeric_cmp）、`value.rs:444-446`（BigInt vs Number loose_equal）。
- 根因：`let is_int = if e >= 0 { true } else { let sh = (-e) as usize; sh >= 64 || (mant & ((1u64 << sh) - 1)) == 0 };` 当 `sh >= 64`（即正数 `x < 2^-11`）时短路为 `is_int = true`；但此时 `floor=0` 且 `mag=0`，被误判为 `0 == 极小正小数`。`mant` 为 53 位非零，正确结果应为非整数（`0n < x`）。
- 最小反例（独立探针 `jsnum` API vs Node v23.4.0）：

| 调用 | Rust 返回 | Node v23.4.0 |
|---|---|---|
| `lt(BigInt("0"), Number(0.0001))` | `false` | `true` |
| `ge(BigInt("0"), Number(0.0001))` | `true` | `false` |
| `loose_equal(BigInt("0"), Number(0.0001))` | `true` | `false` |
| `loose_equal(Number(0.0001), BigInt("0"))` | `true` | `false` |
| `lt(BigInt("0"), Number(1e-300))` | `false` | `true` |

- 影响面：凡 `0n` 与 `(0, 2^-11)` 内非整数 double 做 `< <= > >= ==` 均错；现有 fixture 未覆盖（`lt/le/gt/ge` 中无 BigInt 用例，`loose_equal` 仅 BigInt vs 0/1 整数）。
- 建议修复：`sh >= 64` 分支不得视为整数（仅当 `sh == 0` 或 `mant` 低位为 0 且可安全移位时 `is_int=true`；因 `mant` 恒非零，`e<0 && sh>=64` 应判 `is_int=false`）。补 fixture/单测：`0n` vs `0.0001`/`1e-300`/`2^-11`/`2^-12`/`0.5` 四向关系与 `==`。

### B2. jsnum：关系比较 BigInt ↔ String 未按 ES StringToBigInt / 精确 BigInt 语义

- 位置：`rust/crates/richer-core/src/jsnum/value.rs:288-309`（`to_primitive` / `prim_to_numeric` 把 String 一律转 `Numeric::Number(string_to_number(s))`）、`value.rs:327-339`（`numeric_cmp`）、`value.rs:358-374`（`abstract_lt`）；`bigint.rs:392` 的 `cmp_biguint_f64` 只处理 f64。
- JS 实际语义（ES `IsLessThan`/`IsLooselyEqual` + StringToBigInt）：String 与 BigInt 关系比较先将字符串按 BigInt 字面量（JSON 空白剥离、支持 `0x/0b/0o`、不允许小数点/指数、不允许带符号前缀）转换为 BigInt：
  - 转换成功 → 精确有符号大整数比较（不经过 f64，不丢 >2^53 精度）；
  - 转换失败 → 关系运算返回 undefined → `< <= > >=` 全 false；
  - 实现却把字符串转 f64 再与 BigInt 数值比较：非法数字串得到反向 true，且合法大整数串超过 2^53 时可能按 f64 舍入后比较。
- 最小反例（已用独立探针 + Node 实测）：

| 调用 | Rust 返回 | Node v23.4.0 |
|---|---|---|
| `gt(Str("12.5"), BigInt("0"))` | `true` | `false`（StringToBigInt("12.5") 失败） |
| `ge(Str("12.5"), BigInt("0"))` | `true` | `false` |
| `lt(Str("-1.5"), BigInt("0"))` | `true` | `false` |
| `gt(Str("1e3"), BigInt("0"))` | `true` | `false` |
| `gt(Str("Infinity"), BigInt("-1"))` | `true` | `false` |
| `gt(BigInt("9007199254740993"), Str("9007199254740993"))` | `true` | `false`（相等；且 `loose_equal` 同输入为 `true`，内部自相矛盾） |
| `gt(BigInt("9007199254740993"), Str("9007199254740992"))` | `true` | `true`（偶然一致） |
| `floor_launch_price_bnb_value(BigInt("1"), Str("2e-9"))` | `Str("2e-9")` | `BigInt("1")` |

- 传播：`launch_price.rs:49-60` `floor_launch_price_bnb_value` 直接使用 jsnum `gt/lt`，故 Value adapter 在 900 组随机 floor 对照中出现 13 组上述偏差（与 spec §3.2 「保留 JS 强转 quirk / 严格逐位」冲突）。
- 相关 spec 文本需同步澄清：`js-numeric.md` §3.5 写「BigInt 与字符串/数字按数值（`10n > 9` true）」；按真实 JS，BigInt↔String 是 StringToBigInt（非法字符串返回 undefined→false/不等），BigInt↔Number 才是数值比较。
- 建议修复：在关系比较层对 `(Prim::Str, Prim::BigInt)` 双边走与 `loose_equal` 同源的 `string_to_bigint`；成功则用精确 `BigInt` 有符号比较（补 `BigInt::cmp_signed`），失败返回与 NaN 等价的「不可比」（`None`/false）。同步补 fixture：BigInt lt/le/gt/ge 表（全部前述反例 + `"0x10" > 0n`/`"10" > 9n`/`" 10 "`/`"016"`/`"1e3"`/`"Infinity"`/超 2^53 整数串），以及 `floor_launch_price_bnb` BigInt launchConst quirk 例。

> 说明：B1、B2 是同一 `jsnum` 比较子系统的两个独立语义缺口，均为直接可复现的最小反例；虽然生产路径（BigInt 仅出现于 p0/parse 等少数入口，极小正小数比较与 BigInt↔String 比较概率低）影响面有限，但 `richer-core::jsnum` 是 M1 全工作区 JS 数值语义权威实现且 spec 要求逐位对齐，故列为 blocking。

## 5. 非阻塞发现 / 需要 Lead 裁定的 spec 与 JS 偏差

### N1. `parse_int` 大非 2 次幂进制：spec 要求「正确舍入」与 V8 实际实现不同

- `parse.rs:135-147` 用 `BigUint::from_radix_digits` + `BigUint::to_f64`（`bigint.rs:305-341`）做精确整数→正确舍入（ties-even）。
- Node v23.4.0 `parseInt` 对 radix 10 及 2 次幂 radix（2/8/16/32）精确，但对其它 radix（如 3/5/7/36）在结果超过 2^53 后采用 double 逐位累加，可差 1 ulp：
  - `parse_int("718419035430997600", Some(36.0))`：Rust bits `459a0c2ed4a618cd`（正确舍入值）vs Node `459a0c2ed4a618ce`；
  - radix 36 首次差异长度 17（如 `"z".repeat(17)`），radix 7 首次 30、radix 5 首次 36、radix 3 首次 49。
- spec §3.4 明确写「大整数须正确舍入（§3.2.3）」——Rust 实现了 spec，但与 JS oracle 不同；现有 `parse_int-radix` 的 radix 36 fixture 只有 `"10"/"zz"/"z"/"Z"/"y"/"+zz"` 短串。
- 生产 `parseInt` 调用点仅 radix 省略/10/16（web query 与 `parseInt(head.number, 16)`），影响极低。建议 Lead 裁定：保持「正确舍入」并在 spec/divergence 登记与 V8 的已知差异，或按 V8 实现复刻（不建议）。补一条明确 divergenc 记录即可。

### N2. fa-pure-monitors Value 层 / JSON 输出的非有限数与残缺 view 缺口

- **swings 非有限输出编码**：`fa_pure_monitors.rs:1119-1138` `swings_core_to_json` 用 `serde_json::to_value` 序列化 `SwingPoint`/`SwingLeg`；当输入含 0/NaN 价格导致 `amplPct=±Infinity/NaN`（`detect_swings_core` L1093-1099）时，serde_json 输出 `null`，而 JS/协议应表达为 `$jsNumber:"Infinity"/"NaN"`（`ext` 用 `encode_js_value` 已正确）。600 例随机 swings 中 37 例（6.2%）命中；typed 核心 f64 值正确，仅 JSON adapter 编码丢失。建议改用 `encode_number` 输出点/腿字段（fixture 行为正常价不触发；可补 0 价/NaN 价用例明确协议）。
- **burst Value 层残缺 view 字段**：`fa_pure_monitors.rs:381-402/862-868/896-950`：
  - view 缺 `t0Ms` 但含 `w1Bnb` 小于 x1 时，JS 仍走 `w1` 分支并返回 `info.elapsedSec = Math.round(NaN)=NaN`、缺失 `w2Bnb`/`crewSize` 为 `undefined`；Rust `round_elapsed_sec(NaN)=0`、`num_to_u64_saturating` 缺失 crewSize→0、缺失数值→NaN/输出 null。650 例随机 eval 中 92 例（均为不完整/NaN view；完整 view 0 diff）出现此类差异。
  - spec §3.4 第 7 条「view={} / 缺 t0Ms → elapsed NaN → 各比较均 false → None」只对 `w1Bnb`/`w2Bnb` 也缺席时成立；`view={crewSize,w1Bnb:0.05,...}` 等部分 view 实际 JS 返回 `sell`。建议明确 Value 层对残缺 view 的契约（保持 JS 导出语义还是限制只处理完整 view），补 fixture。
- **Null 环行/字段行为**：`locate_burst_crew_value`（L647-660）对 ring 中 null 元素经 `row_ms_js` 得 NaN 后静默 filter，而 JS 访问 `t.ms` 抛 TypeError；`flap_p0_fingerprint_text`（launch_price.rs:333-351）对 null tick 用 `get_property(...).unwrap_or(Undefined)` 吞掉 JS TypeError；`row_wallet_js` 只认字符串 wallet / `bnb_or_zero_js` 对字符串 bnb 与 JS 字符串拼接 quirk 不符。均属非法/非契约输入（spec 数据形状为合法 ring/ticks），生产不会出现；与 spec 文字「Value 层全 JS quirk」有跨度。

### N3. BigInt 出现在隐式 ToNumber 场景：spec 统一转 Number，JS 实际抛 TypeError

- `global_is_finite_value(BigInt("1"))` / `global_is_nan_value`、`max/min` 含 BigInt、`to_fixed(1, Some(BigInt("2")))` 等：JS 抛出 `TypeError: Cannot convert a BigInt value to a number`；spec §2.1/§3.11 统一规定 BigInt→§3.2.4；Rust 按 spec 返回数值。
- `launch_price::p0_bnb_from_max_raising(2e-9, BigInt("10"))`：JS 抛 `TypeError: Cannot mix BigInt and other types`；Rust 返回 `Some(3.8e-28...)`（800 随机 p0 对照中 42 例，均为 quoteBnbRate 传 BigInt；spec 契约 `quoteBnbRate` 为 number 类，不属业务输入）。
- 结论：按 spec 实现；建议 spec 明确「`to_number_value`/数值 API 对 BigInt 采 Number(BigInt) 语义，隐式运算/JS 会抛错的边界不作为 M1 契约」或在 divergence 登记，避免后续消费方按 JS 行为期待抛错。

### N4. `js.rs` 与「薄 re-export」字面要求

- `js-numeric.md` §1.2/§7.1 要求 `js.rs` 改为对 `jsnum` 的薄 re-export/别名；现状 `js.rs` 仍有 531 行，保留 T3 `JsNum`、`js_json_stringify`、`js_plus_then_to_number`、`js_normalize_encoded_value` 等 wrapper 辅助层（数值入口全部委托 `jsnum`，三处 WIP 缺陷已修，无第二套数值语义）。为 T3 既有模块兼容保留，功能上无漂移；如验收严格按「薄 re-export」字面，可后续在 M2 前收敛文件体积/拆分 wrapper 到 `js_value.rs`，不阻塞当前叶子语义正确性。

### N5. transcendentals 的 FMA 移植与平台绑定（残余风险）

- `transcendentals.rs:59-61` 注释明确为复现 Node arm64（Apple clang `-O2`/FMA 收缩）下的 V8 fdlibm 行为而显式使用 `mul_add`；本机 Node v23.4.0/V8 12.9.202.28-node.11（arm64）100k+ 样本逐位 0 diff，证明不是 fixture 硬编码。
- 风险：该实现与特定平台 V8 构建的浮点收缩行为绑定；若 182 或其它 x86_64 环境的 Node 构建编译 fdlibm 时不做 FMA 收缩，`Math.log/exp/pow` 可能与本 Rust 实现出现 1 ulp 差异（进而影响 `fitFlapP0Bnb` 的 P₀ 位级对拍）。建议 Lead 确认 182 上 Node/V8 构建平台与基准（并在 182 跑同一 `dump_fuzz_samples` 对拍）；若平台不一致，需按平台选择非 FMA fdlibm 变体或重新录 oracle。

### N6. 其它轻微观察

- `launch_price.rs:300-308` `fit_flap_p0_bnb_trace` 忽略 `_snapshot_iters` 参数，恒采 0/299/1799（仅测试 helper，fixture 恰用此三点，可接受）。
- `launch_price_parity.rs:39-94` 在测试内自实现 SHA-1（生产代码无 SHA-1 依赖）；`launch_price.rs:329-379` 将 cache 文本解析纯 helper 放 core，与 spec §4「缓存/SHA-1 全归 richer-fa」的归属文字有偏差但无依赖/IO 违规。
- `fa_pure_monitors.rs:48-102` `decode_fixture_object_marker` 遇未知 `$js*` key 直接 panic（协议内 key 均覆盖；fixture loader 如遇未来新 marker 会 panic 而非报错返回，可改 Result）。
- `transcendentals` 的 NaN payload 与 V8 不同（如 `log(-1)`）；spec §3.14 已明确 NaN 只比结构不比 payload，不算问题。

## 6. 复现命令与未决风险汇总

```bash
# 正式测试
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml -p richer-core -- --nocapture

# 100k 位级 fuzz 门禁（独立导出 + Node 校验）
JSNUM_FUZZ_DUMP=/tmp/rust_jsnum_fuzz.txt cargo test --manifest-path rust/Cargo.toml \
  -p richer-core --test jsnum_fixtures_parity dump_fuzz_samples -- --ignored --nocapture
node /tmp/validate_jsnum_fuzz.cjs   # 本次 QA 临时脚本，未入仓

# 最小反例（Node 侧）
node -e 'console.log(0n < 0.0001, 0n == 0.0001, 0n >= 0.0001)'
# 期望 true false false；Rust jsnum::lt/loose_equal/ge 现返回 false/true/true
node -e 'console.log("12.5" > 0n, "12.5" >= 0n, "-1.5" < 0n)'
# 期望 false false false；Rust jsnum::gt/ge/lt 现返回 true/true/true
node -e 'console.log(9007199254740993n > "9007199254740993")'
# 期望 false；Rust 现返回 true（且 loose_equal 返回 true）
node -e 'const lp=require("./src/market-analysis/launch-price.js"); console.log(lp.floorLaunchPriceBnb(1n,"2e-9"))'
# 期望 1n；Rust floor_launch_price_bnb_value 现返回 "2e-9"
```

未决风险/待办：

1. **B1/B2 未闭合前不得判 PASS**；修复后需补 BigInt 比较 fixture（含 A1-A2 反例与 >2^53 整数串）并重跑 100k/差分。
2. **N1（parse_int 大非 2 次幂 radix）** 需 Lead/用户裁定 spec 正确舍入 vs V8 实际 double 累加；建议记 divergence，不改生产契约。
3. **N5（FMA 平台绑定）** 需在 182/oracle 平台确认 V8 构建一致性；这是 M2 回测对拍前必须确认的残余风险。
4. **N2（monitors Value 层非有限输出/残缺 view）** 在 M3 BP/引擎接入前建议补 fixture 锁定协议或收窄 Value 层契约；不影响当前 37/37 fixture 与生产完整输入。
5. 本报告只写本文件，未改代码/其它文件，未 commit；临时探针与 fuzz 脚本均在 `/tmp`（`/tmp/qa-probe`、`/tmp/jsnum_diff.cjs`、`/tmp/launch_price_diff.cjs`、`/tmp/swings_diff.cjs`、`/tmp/burst_diff.cjs`、`/tmp/regex_diff.cjs`、`/tmp/bigint_diff.cjs` 等），不入仓。
