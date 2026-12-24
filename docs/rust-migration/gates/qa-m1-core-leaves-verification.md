# QA 验证报告：M1 core 叶子实现（jsnum / launch_price / fa-shared-constants / fa-pure-monitors）

- 审阅人：rm-qa（独立 QA）
- 日期：2026-12-24（初验 FAIL → 修复复验）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；`git diff 093732b3..HEAD -- <上述 13 个 JS 源文件>` 为空
- 风险环境：macOS arm64，Node `v23.4.0` / V8 `12.9.202.28-node.11`，rustc `1.100.1`，cargo `1.100.1`
- 初验对象：`e41910d3` / `3c47bad9` 等（jsnum/launch_price/shared_constants/pure_monitors 初版）
- 复验对象：`09fd1590`（monitors N2 修复）+ `0b0ea7be`（jsnum B1/B2/N1/N3 修复 + fa 适配）；复验时 HEAD `526d80c4`（`0b0ea7be..HEAD` 对 `richer-core` / `richer-fa` 源码无后续改动，后续为文档/其它里程碑提交）
- 被测文件：
  - `rust/crates/richer-core/src/jsnum.rs` + `jsnum/{bigint,bitwise,fixture,json,math,number_to_string,parse,string_to_number,to_fixed,transcendentals,value}.rs`
  - `rust/crates/richer-core/src/launch_price.rs`
  - `rust/crates/richer-core/src/fa_shared_constants.rs`
  - `rust/crates/richer-core/src/fa_pure_monitors.rs`
  - `rust/crates/richer-core/tests/{jsnum_fixtures_parity,launch_price_parity,fa_shared_constants_parity,fa_pure_monitors_parity,core_fixtures_parity}.rs`
  - `rust/fixtures/core/{js-numeric,launch-price,fa-shared-constants,fa-pure-monitors}.json`
  - `rust/crates/richer-fa/{src/util.rs,src/state.rs}`（仅适配新 `Result` 签名）
- 方法：运行正式 cargo 测试 + 独立 Node oracle 复算 + 临时 Rust 探针（`/tmp/qa-probe`，未入仓）对真实 JS 模块做差分 fuzz；只修改本报告，不改代码/其它文件，不 commit。

## 结论摘要

**结论：PASS（初验 2 项 blocking B1/B2 与 N1/N2/N3 修复项均已闭合；独立反例、100k 位级/21k parseInt/2600 BigInt/1350 burst/600 swings 差分 0 diff；无偷工、无回归。残余为非阻塞文档/极端 JS quirk 项，见 §5。）**

| 项 | 结果 |
|---|---|
| `cargo test --manifest-path rust/Cargo.toml --workspace --offline` | 全绿：richer-core 108 unit + 8 T3 条 + 8 monitors tests + 2 shared + 5 jsnum tests + 4 launch tests；richer-fa T4a 2+15、richer-strategy 等全部 ok |
| `jsnum_fixtures_parity`（6008 例） | 6008 / 6008 passed，0 failed（fixture 未变） |
| `launch_price_parity`（228 例） | 228 / 228 passed，0 failed |
| `fa_shared_constants_parity`（19 例） | 19 / 19 passed，0 failed |
| `fa_pure_monitors_parity`（37 例） | 37 / 37 passed，0 failed |
| 既有 T3：108 unit + 331 fixtures | 108 passed；331 total = 325 compared / 325 passed / 6 jsOnly skipped / 0 diff |
| ignored/skip | 仅 `dump_fuzz_samples` 为 `#[ignore]`（手动导出门禁工具，非断言测试）；已手动执行并 Node 全量校验（见 §2.1）。T3 的 6 个 jsOnly 为既有协议 skip；无静默跳过 |
| B1 修复（BigInt vs 极小/小数 f64） | 闭环：`0n<0.0001` true、`<=` true、`>`/`>=`/`==` false；2600 例 BigInt 差分 0 diff；dump cmpn 3016 例 0 diff |
| B2 修复（BigInt↔String StringToBigInt / 精确比较 / floorValue） | 闭环：`gt("12.5",0n)` false、`ge` false、`lt("-1.5",0n)` false、`gt("1e3",0n)` false、`gt("Infinity",-1n)` false；`9007199254740993n > "9007199254740993"` false 且 `==` true；`floor_launch_price_bnb_value(1n,"2e-9")` = 1n；dump cmps 1527 例 0 diff |
| N1 修复（parseInt V8 各 radix） | 闭环：独立 21,583 例 parseInt（全部 radix/长度/前导零/前缀/符号/BigInt radix）与 Node 0 diff；`"718419035430997600"` radix36 bits `459a0c2ed4a618ce`；`"z"×17` bits `456d9fe779881945`；dump parseint 5150 例 0 diff |
| N2 修复（monitors Value/非有限输出） | 闭环：swings 600 例随机（含 0/NaN/Inf）0 diff（初验 37 例 non-finite null 差异已消除）；burst 1350 例（含 92 例残缺/NaN view）0 diff（初验 92 例差异已消除） |
| N3 修复（隐式 ToNumber BigInt TypeError） | 闭环：1958 例矩阵（global isFinite/isNaN、toInteger、toFixed/precision/exponential 参数、parseInt radix、max/min、Mulberry32、p0、fit BigInt 惰性求值）0 diff，逐字错误文案一致；workspace 全绿 |
| 100k 位级 fuzz 声明复跑 | String 111,040 + log/log2/log10 各 100,003 + exp 120,004 + pow 125,340 + cmpn 3,016 + cmps 1,527 + parseint 5,150 全量 Node 校验 0 diff（NaN payload 按 spec 忽略） |
| 偷工/硬编码/依赖 | 未发现硬编码期望/按用例特判；`richer-core` 仍仅依赖 serde/serde_json/rust_decimal/zmij（无 fa/strategy/analysis 依赖） |

## 1. 正式执行命令与结果（复验）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml --workspace --offline -- --nocapture
```

- `cargo test --workspace --offline`：全 workspace 各 crate/test 全绿，无 failed/ignored（除 `dump_fuzz_samples` 1 个显式 ignored）。
- `richer-core` 单测：`108 passed; 0 failed; 0 ignored`。
- `tests/core_fixtures_parity.rs`（8 tests）：331 total = 325 compared / 325 passed / 6 jsOnly skipped / 0 diff（与 T3 初验一致）。
- `tests/fa_pure_monitors_parity.rs`（8 tests，较初验 +2）：`total=37 compared=37 passed=37 skipped=0 diffs=0`。
- `tests/fa_shared_constants_parity.rs`（2 tests）：`total=19 compared=19 passed=19 skipped=0 diffs=0`。
- `tests/jsnum_fixtures_parity.rs`（6 tests：5 passed + 1 ignored）：`total=6008 passed=6008 failed=0`。
- `tests/launch_price_parity.rs`（4 tests）：`total=228 passed=228 failed=0`。
- 其余 workspace：richer-fa `t4a_fixtures_parity` 2/2、`t4a_units` 15/15；richer-strategy 各套 14+25+3+2+35+3 全过；cli 6/6；其余 0 tests ok。
- ignored/skip 复核：仍只有 `tests/jsnum_fixtures_parity.rs` 的 `dump_fuzz_samples` 被忽略，作为手动 fuzz 导出工具；本轮已执行（§2.1）。`core_fixtures_parity` 的 6 个 `skipped_jsOnly` 均为既有 T3 协议 skip；叶子模块 fixture 无跳过。
- 新增单测：jsnum 新增 `qa_blocking_b1_b2_bigint_comparisons`、`qa_blocking_n1_parse_int_v8_semantics`、`qa_blocking_n3_bigint_implicit_tonumber_throws`；launch_price 新增 `qa_blocking_b2_n3_launch_price_value_semantics`；monitors 新增 `n2_swings_nonfinite_output_encoding`、`n2_burst_partial_view_js_semantics`。

## 2. 修复项独立复验

### 2.1 100k 位级 fuzz 闸门（含新增 BigInt/parseInt 段）

```bash
JSNUM_FUZZ_DUMP=/tmp/rust_jsnum_fuzz_new.txt cargo test --manifest-path rust/Cargo.toml \
  -p richer-core --test jsnum_fixtures_parity dump_fuzz_samples -- --ignored --nocapture
```

输出：`str=111040 pos=100003 (log/log2/log10 each) exp=120004 pow=125340 cmpn=3016 cmps=1527 parseint=5150`。独立 Node 校验器（`/tmp/validate_jsnum_fuzz_new.cjs`，未入仓）逐行重算：

| 域 | 样本数 | diff | 说明 |
|---|---:|---:|---|
| `String(x)` | 111,040 | 0 | 含 tie/1e14/subnormal/10^k/2^k/±0/Inf/NaN |
| `Math.log` / `log2` / `log10` | 各 100,003 | 0 | NaN payload 按 spec 忽略，非 NaN 位全等 |
| `Math.exp` | 120,004 | 0 | 全等 |
| `Math.pow` | 125,340 | 0 | 含特殊值网格；NaN payload 忽略 |
| `cmpn`（BigInt vs Number 四关系+`==` 双向） | 3,016 | 0 | 含 0n 对 0.0001/极小次正规/2^-11/2^-12/±Inf/NaN/随机位型 |
| `cmps`（BigInt vs String 四关系+`==` 双向） | 1,527 | 0 | 含非法串、hex/bin/oct、空白、>2^53 整数串 |
| `parseint`（各 radix/长串/前缀/符号） | 5,150 | 0 | 含 radix36/3/7 长串、BigInt radix?（typed number radix 集） |

### 2.2 B1 复验：BigInt vs Number 极小/小数

独立探针 + Node v23.4.0：

| 调用 | Rust 实测 | Node v23.4.0 |
|---|---|---|
| `lt(0n, 0.0001)` | `true` | `true` |
| `le(0n, 0.0001)` | `true` | `true` |
| `gt(0n, 0.0001)` | `false` | `false` |
| `ge(0n, 0.0001)` | `false` | `false` |
| `loose_equal(0n, 0.0001)` / 反向 | `false` / `false` | `false` / `false` |
| `lt(0n, 1e-300)` | `true` | `true` |
| `ge(0n, 1e-300)` | `false` | `false` |

- 修复点：`bigint.rs:442-447` 改为 `sh < 64 && (mant & ((1u64 << sh) - 1)) == 0`（当前行 `bigint.rs:447`），不再把 `sh>=64` 当整数；新增 `BigInt::cmp_signed`（L382-392）。
- 独立 BigInt 专项 fuzz（`/tmp/bigint_diff.cjs`，2600 例随机 1~1200 bit BigInt vs Number/String 双向，含全部旧反例）：**diff 0**（初验 129 diff）。

### 2.3 B2 复验：BigInt↔String / floor Value adapter

| 调用 | Rust 实测 | Node v23.4.0 |
|---|---|---|
| `gt("12.5", 0n)` | `false` | `false` |
| `ge("12.5", 0n)` | `false` | `false` |
| `lt("-1.5", 0n)` | `false` | `false` |
| `gt("1e3", 0n)` | `false` | `false` |
| `gt("Infinity", -1n)` | `false` | `false` |
| `gt(9007199254740993n, "9007199254740993")` | `false` | `false` |
| `loose_equal(9007199254740993n, "9007199254740993")` | `true` | `true` |
| `gt(9007199254740993n, "9007199254740992")` | `true` | `true` |
| `lt(9007199254740992n, "9007199254740993")` | `true` | `true` |
| `floor_launch_price_bnb_value(1n, "2e-9")` | `BigInt("1")` | `1n` |
| `floor_launch_price_bnb_value(16n, "0x10")` | `BigInt("16")` | `16n` |
| `floor_launch_price_bnb_value(100n, "10")` | `Str("10")` | `"10"` |
| `floor_launch_price_bnb_value(16n, " 10 ")` | `Str(" 10 ")` | `" 10 "` |
| `floor_launch_price_bnb_value(16n, "\u00A02\u00A0")` | `Str("\u00A02\u00A0")` | `"\u00A02\u00A0"` |
| `floor_launch_price_bnb_value(16n, "\u00852")` | `BigInt("16")` | `16n` |
| `floor_launch_price_bnb_value(1n, "12.5")` | `BigInt("1")` | `1n` |
| `floor_launch_price_bnb_value(1n, "Infinity")` | `BigInt("1")` | `1n` |
| `floor_launch_price_bnb_value(1n, 0.5)` | `Number(0.5)` | `0.5` |

- 修复点：`value.rs:418-448` 的 `string_to_bigint` 文法；`value.rs:370-390` `abstract_lt` 增加 `(Str, BigInt)`/`(BigInt, Str)` 走 StringToBigInt 成功→`cmp_signed` 精确比较、失败→`None`（四关系 false）。`loose_equal` 原已走 StringToBigInt。
- 独立复验：`bigint_diff.cjs` 2600 例 **diff 0**；`jsnum_diff.cjs` 2956 例中相关错误已全部消失（仅余 §5 R1 V8 极端对象 quirk 与测试脚本 artifact）。

### 2.4 N1 复验：parseInt V8 各 radix

- 独立实现对照（`/tmp/parseint_fuzz2.cjs`）：**21,583 例**覆盖 radix ∈ {未传/0/1/2..36/37/-1/100/2.9/16.9/4294967306/4294967312/-2147483648/0.5/null/true/false/"16"/"2.9"/"abc"/""/NaN/±Inf/0n/1n/2n/10n/36n/-1n/100n}，字符串长度 0~310+、含前导零 0/1/1000 个、0x/0X/0b/0o、正负号、JS/非 JS 空白、非法后缀、非 ASCII、BigInt/数组/对象入参：与 Node `parseInt` **diff 0**（含 BigInt radix 抛 `TypeError: Cannot convert a BigInt value to a number` 逐字一致）。
- 关键锚复验：
  - `parse_int("718419035430997600", Some(36))` bits `459a0c2ed4a618ce`（正确舍入值为 `...cd`，按 V8 取 `...ce`）；
  - `"z"×17` radix36 bits `456d9fe779881945`；`"2"×49` radix3 bits `44c95638a82487f9`；`"1"×1023` radix2 bits `7fe0000000000000`；`"1"×1024` radix2 `Infinity`；`"f"×16` radix16 bits `43f0000000000000`；
  - `"1"+"0"×308` radix10 bits `7fe1ccf385ebc8a0`；`"1"+"0"×309` radix10 `Infinity`；
  - `"-0"`/`"-0"` radix16 bits `8000000000000000`；`"00x10"` auto → `0`；`"-0000"` radix36 `-0`；`"000z"` radix36 `35`；`"-0x10"` radix10 `-0`（0）。
- 实现审查：`parse.rs` 三支（radix 10 `BigUint` 精确至 309 位/≥310 位短路 Infinity；2/4/8/16/32 精确位累积+ties-even；其它 radix 分块 32-bit 整数 + 双精度 `mul_add` FMA，块阈值 `0xFFFF_FFFF/36`，与 V8 arm64 实测一致）。`parse.rs:105-173` `parse_power_of_two`、`parse.rs:175-210` `parse_generic`、`parse.rs:212-241` `parse_digits_by_radix` 分派。独立 21k fuzz 与 dump 5150 例共同验证。
- 说明：spec 文本「前导零不得先剥离」与 Node 行为/实现不符，见 §5 R4（实现与 Node 一致，无需改码）。

### 2.5 N3 复验：BigInt 隐式 ToNumber / 算术混用 TypeError

- 独立矩阵（`/tmp/n3_fuzz.cjs`，1958 例，随机值含 BigInt/数组/对象/字符串/布尔/null/undefined/NaN/±Inf）覆盖并全部 **0 diff**：
  - 全局 `isFinite`/`isNaN`（含数组含 BigInt：`isNaN([1n]) === false`）；
  - `to_integer_or_infinity`（含 `1.5→1`、`-0.5→-0`、NaN/0→+0、±Inf、BigInt 抛 `Cannot convert a BigInt value to a number`）；
  - `toFixed`/`toPrecision`/`toExponential` 的 BigInt 参数（先于 NaN/Infinity/RangeError 校验抛同文案 TypeError；`toPrecision(undefined)` 仍短路返回字符串）；
  - `parse_int_value` 字符串及 `radix` BigInt（`parseInt("10",2n)` 抛 convert 文案；`parseInt(10n)=10` 不抛；`parseInt("10",undefined)=10`）；
  - `max/min` 参数列表（`max(1n,2)`、`min(1n)`、`max(NaN,1n)` 均抛 convert 文案；`max([1n],2)=2` 不抛；参数先全部 implicit 转换后判 NaN）；
  - `p0_bnb_from_max_raising` 的 BigInt rate（正 BigInt → `Cannot mix BigInt and other types, use explicit conversions`；`0n/-1n` → 短路径 `None`；maxRaisingWei BigInt 经 `Number()` 合法）；
  - `Mulberry32::from_js_value` BigInt seed（`a |= 0` 混合错误；`4294967296` 归 0 等非 BigInt 正常）；
  - `fit_flap_p0_bnb_value` 的 BigInt 字段（loss 算术处抛 mix 错误；早期 cutoff 剪枝前未触达的后续 BigInt 不抛；`trade_type` BigInt 严格比较不抛；BigInt seed 经 `String()` 合法）。
- 逐字文案对照 Node：`Cannot convert a BigInt value to a number`（隐式 ToNumber / parseInt radix / 参数）；`Cannot mix BigInt and other types, use explicit conversions`（p0 rate / Mulberry seed / fit 字段）。
- API/适配：`to_fixed/to_precision/to_exponential` 返回 `JsNumberError{name(),message()}`；`global_is_finite_value/global_is_nan_value/max/min/parse_int_value/to_integer_or_infinity` 返回 `Result<_, JsTypeError>`；`p0_bnb_from_max_raising`/`Mulberry32::from_js_value` 返回 `Result`；`richer-fa` 的 `js_max_values`/`js_max2` 仅对 f64 输入加 `.expect`，语义不变；workspace 全绿。

### 2.6 N2 复验：monitors Value 层 / 非有限输出 / ext_index

- **swings 非有限编码**：`fa_pure_monitors.rs:1269-1304` 改为逐字段 `jsnum::encode_number` 输出 `points/legs/lastDir`，`ext` 继续 `encode_js_value`。独立 600 例随机序列（0/NaN/±Inf 价格、重复、阈值 0.1~50、BP 附加字段、FA 归一 ext）与真实 JS `detectSwings`/`_detectSwingsOnArr` 对照：**diff 0**（初验 37 例 `amplPct=±Inf/NaN` 输出 `null` 差异全部消除）。新增单测 `n2_swings_nonfinite_output_encoding` 覆盖 Infinity/-Infinity/NaN 与 ext 附加字段。
- **burst 残缺/非有限 view**：`fa_pure_monitors.rs:412-477` 新增 `BurstCdInfoValue`/`BurstCooldownVerdictValue`（原始 JS 值保留 undefined/NaN/±Inf/-0，`to_json_value` 用 `$jsUndefined`/`$jsNumber` 编码）；`evaluate_burst_cooldown_value`（L1013-1090）改用 `view_prop_value` + `js_less_than_value`（含字符串字典序、NaN/undefined 不可比），`elapsedSec` 保留 `Math.round(NaN)=NaN`，缺失字段保留 `undefined`。独立 1350 例 burst 差分（350 locate + 350 build + 650 eval；乱序/缺字段/NaN/空钱包/ownWallets 缺失/null/Set/cfg 部分键含 0/null/NaN/字符串/布尔/残缺与 falsy view）与真实 `burst-cooldown-exit.js` 对照：**diff 0**（初验 92 例 eval 差异全部消除；完整 view 与残缺 view 均 0 diff）。新增单测 `n2_burst_partial_view_js_semantics` 覆盖 12 类残缺/falsy view 与字符串字典序比较。
- **ext_index** 与手写 matcher 未回归：37/37 monitors fixture 与真实 JS 回算 0 diff；regex 5000 文本随机差分仍 0 diff（§2.7）。

### 2.7 其它独立复验（与初验同口径）

- **launch_price**：
  - fixture 228 例与真实 JS 回算：0 实际 diff（含 fit p0/seed/cache 指纹与行解析）；cache 解析逻辑与 FA `_loadFlapP0Cache` 一致。
  - `fitFlapP0Bnb` 41 例随机/边界（tie token_amount、字符串/缺字段/null/NaN/Inf/数组/`BUY`、null 元素 TypeError、非数组）与真实 JS 位级 **0 diff**（其中 2 例仅探针打印 `throw:TypeError:` 与脚本 `throw:` 前缀差异，消息逐字一致）；N3 矩阵另加 30+ 例 BigInt 字段 fit（惰性抛错/不抛）0 diff。
  - `fit`/`loss` 无 FMA/无重排/无时钟/IO；`p0` 800 组随机值对 **0 diff**（42 例 BigInt rate 现均按 JS 抛 `Cannot mix BigInt...` 一致）。
  - `floor` 900 组随机值对：898 组一致；2 组差异均为极端 `floorLaunchPriceBnb([12.5], 1n)`（V8 引擎 quirk，见 §5 R1；初验 13 组 BigInt/string 差异已消除）。
  - `transcendentals.rs` 仍为真实 V8 fdlibm/FMA 移植（100k 位级 0 diff 复验，§2.1）。
- **共享常量**：fixture 19/19 与真实 JS 模块逐值/逐字符串复核一致（未改动）；`SELL_PASS_GATE_IDS` 源行校验、`ACTIVITY_HOLD_DEFAULTS` 同引用、`sellCapUsdNote` 全表 19 组一致。
- **monitors fixture**：37/37 与真实 JS 模块/源码函数回算一致（初验已核，fixture 未变；本轮新增 2 个 N2 单测通过）。
- **fixture 来源与基线**：4 份 fixture 的 `sourceDigests`/`sourceSha256` 与当前 JS 文件 sha256 全匹配（js-numeric 7/7、launch-price 7/7、fa-shared-constants 10/10、fa-pure-monitors 5/5）；`git diff 093732b3..HEAD -- <13 JS 源文件>` 为空；fixture 数量仍 6008/228/19/37（无 fixture 篡改）。
- **无偷工/无硬编码**：实现源码无 fixture id/期望值硬编码（如 696778/379222/644647/121003 等仅在测试）；无按用例分支；`transcendentals`/`parse_int` 算法为真实移植并通过大规模独立随机位级对拍；无跳过校验。
- **依赖**：`richer-core` 依赖树仍仅 `serde`/`serde_json`/`rust_decimal`/`zmij`；无 `richer-fa`/`richer-strategy`/`richer-analysis`，无 `sha1` 依赖。
- **JS oracle 单测**：JS 源与基线逐字一致（未改动）；上一轮 18 个相关 `_test_*.cjs` 全部 0 失败（launch_price_p0 13、mm_shape_monitor 97、mm_strong_shape_lost 71、burst_cooldown_exit 28、holder_concentration_factor 24、entry_small_sell_bundle_exit 20、gmgn_router_share 7、stall_restart 73、cheat_grade 142 断言、weak_zhuang_system 37、sell_point_type_router 107、uptrend_cognition_factors 75、fa_backtest_speedups 7、current_vs_launch_factor 40、mm_early_organic_absorption 18、mm_early_sellpoint 14、mm_early_sellpoint_block 18、t440_sell_split_legs 25）。

## 3. 初验 blocking 清单复验状态

| 编号 | 原问题 | 复验结论 | 关键证据 |
|---|---|---|---|
| B1 | BigInt 与极小/小数 f64 比较/宽松相等错（`bigint.rs` `sh>=64` 当整数） | **已闭合** | `bigint.rs:442-447` 修 `is_int`；`0n<0.0001` 四关系/== 全与 Node 一致；2600 例 BigInt 差分 0 diff；dump cmpn 3016 例 0 diff |
| B2 | 关系比较 BigInt↔String 转 f64，非 StringToBigInt/精确比较 | **已闭合** | `value.rs:370-390` 双边 StringToBigInt+`cmp_signed`；`gt("12.5",0n)`、`-1.5<0n`、`1e3>0n`、`Infinity>-1n` 全 false；`9007199254740993n` 对同串 >false/==true；`floor(1n,"2e-9")`=1n；2600 例 + dump cmps 1527 例 0 diff |
| N1 | parseInt 大非 2 幂 radix 与原 spec 正确舍入不一致 | **已闭合（按 Lead 裁定严格 V8 oracle）** | `parse.rs` 三支算法；21,583 独立 fuzz + dump parseint 5150 例 0 diff；radix36/3/7 反例与 radix10/2 幂锚全一致 |
| N3 | BigInt 隐式 ToNumber/Math/参数/radix/算术混用 | **已闭合** | `to_number_implicit` 区分显式/隐式；`JsNumberError`；1958 例矩阵 0 diff（错误文案逐字一致）；p0/Mulberry/fit/fa 适配与 workspace 全绿 |
| N2 | swings 非有限输出 null；burst 残缺 view 字段/elapsedSec NaN | **已闭合** | swings 600 例 0 diff；burst 1350 例 0 diff；新增 2 组单测通过；37/37 monitors fixture 不变 |

**当前 blocking 清单：无。**

## 4. 实现审查结论

- `jsnum` 仍是唯一 JS 数值语义实现；`js.rs` 数值入口继续委托 `jsnum`，三处 WIP 缺陷（`{:e}`、U+0085 空白、f64 大进制累加）仍无回归；`js.rs:150`/`js.rs:159` 适配 `max/min` 的 `Result`。
- `launch_price`：`loss`/`delta`/`s += e1*e1 + e2*e2*4.0`/返回式顺序不变；BigInt 走独立 `loss_raw` 惰性求值，未改变纯 f64 路径；无 FMA/时钟/IO/随机。
- `fa_shared_constants` 未改动语义；`fa_pure_monitors` 仅改 Value 输出/残缺 view，typed 生产路径（`BurstCooldownView`/`BurstCooldownVerdict`）形状与行为保持，N2 修复通过新 `BurstCooldownVerdictValue` 承载 Value 层 quirk。
- 跨 crate 依赖符合裁定；`richer-fa` 仅适配 `jsnum::max` 的 `Result`（f64-only 输入 `.expect`）。

## 5. 非阻塞发现 / 待 Lead 裁定 / 残余风险

### R1. V8 Node 23.4.0 在「BigInt 在左、数组/对象在右」关系比较上的 quirk（与 ES 规范/实现不一致）

- 现象（本机 Node v23.4.0 实测）：`1n < [12.5]` → `true`、`1n < ["12.5"]` → `true`、`1n < ["1e3"]` → `true`、`1n <= [12.5]` → `true`、`ge(9007199254740993n, [12.5])` → `true`；而同义的 `[12.5] > 1n` → `false`、`[12.5] >= 1n` → `false`（V8 引擎自身左右方向不一致）。逐项矩阵显示：`BigInt op Object` 被 V8 按 ToNumber(对象) 比较（`["1e3"]` 当 1000），`Object op BigInt` 才按 ES StringToBigInt（`["1e3"]` 非法→全 false）。
- 当前实现遵循 spec §3.5.5(4)「对象/数组 → ToPrimitive 后按 String↔BigInt」：`lt(1n, [12.5])` 返回 `false`（与 Node 的 `true` 相反）；`gt([12.5], 1n)` 返回 `false`（与 Node 一致）。
- 影响：`jsnum_diff` 2956 例中 2 例、`floor` 900 组随机中 2 组（均 `floorLaunchPriceBnb([12.5], 1n)` → Node `1n`，Rust 返回 `[12.5]`）命中；初验原 B2 反例（BigInt/string 基本类型、`floor(1n,"2e-9")`）已全部正确。
- 定性：属于 Node/V8 特定版本的行为 quirk（且与 ES 规范、V8 自身反向表达式不一致），生产/业务输入（launchConst 为 number/null、minRel 为 number/null、condition 因子为 number）不会出现。**建议不为此复刻 V8 bug**；请 Lead 决定是否在 divergence 登记并在 spec §3.5.5(4) 注明「对象右操作数的 V8 方向 quirk 不复刻（按 ES 规范）」；若要严格 Node 行为需按操作数方向特判（不建议）。

### R2. fa_pure_monitors Value 层的 BigInt 入参仍按数值转 f64（超出 spec/业务数据形状）

- 新 N2 修复后，数值/字符串/缺失/NaN view 全部 0 diff；但 monitor 的独立 `js_abstract_less`（`fa_pure_monitors.rs:308-334`）未接 jsnum BigInt/StringToBigInt；`evaluate_burst_cooldown_value` 的 `elapsed = now_ms - js_to_number(t0Ms)` 也未对 BigInt 抛混合错误。
- 实测差异（合成、超出 fixture/spec 形状）：`view={t0Ms,w1Bnb:"12.5",w2Bnb:0}, cfg.check1MinAbsorbBnb=20n`：Node `"12.5" < 20n` 为 false → null；Rust 12.5<20 true → `sell w1`。`view.w1Bnb=10n, cfg.x1="12.5"`：Node false → null；Rust true → `sell w1`。`view.t0Ms=BigInt`：Node 抛 `Cannot mix BigInt and other types`；Rust 转数返回结果。
- 现有 fixture/新测试均无 BigInt 输入（cfg 字段文档为 number/string/bool/null，view 字段 number/null/undefined）；初验该缺口已存在（非本轮新引入），且生产 FA view/cfg 不含 BigInt。建议在 fa-pure-monitors spec 明确「Value 层不承诺 BigInt 字段」或后续接 jsnum 语义；不作为 M1 core 叶子 blocking。

### R3. spec API 命名/签名与实现轻微漂移（文档待同步）

- `docs/rust-migration/specs/richer-core/js-numeric.md` §2.2 写：`implicit_to_number`、`JsArgError`、`JsTypeError { message: &'static str }`、`parse_int_value(v, radix: Option<&JsValue>)`；实现及测试为：`to_number_implicit`、`JsNumberError`、`JsTypeError { message: String }`、`parse_int_value(v, radix: Option<JsValue>)`。行为与错误名称/文案已由测试/fixture 锁定；请 dev/spec 同步名称与所有权签名（或在 core 提供别名），避免 M1-T4b/后续 slice 按文档编译失败。非阻塞（不影响二进制行为）。

### R4. spec §3.4 「前导零不得先剥离」表述与 Node 实测/实现不符

- spec §3.4 分支 C 注「前导零不得先剥离……会改变块边界」。实测 Node v23.4.0：`parseInt("0".repeat(1000)+"z".repeat(100), 36)` 与 `parseInt("z".repeat(100), 36)` 均为 bits `603fd5863c3eb049`（加 1/1000 个前导零结果相同，与「含零会改变分块边界」的直觉不同）。实现 `parse.rs:309` 起先剥前导零，与 Node 21,583 例独立 fuzz 0 diff。建议订正 spec 文字（保持实现，不需改码）。

### R5. FMA 平台绑定残余风险（沿用初验 N5）

- `transcendentals.rs` 与 `parse.rs::parse_generic` 显式 `mul_add` 复刻 Node arm64 clang FMA 收缩；本机 Node v23.4.0/V8 12.9.202.28-node.11 上 100k+ 与 21k parseInt 逐位 0 diff。若 182/x86_64 的 Node 构建不做 FMA 收缩，`Math.log/exp/pow` 与非 2 幂 parse_int 可能与 Rust 差 1 ulp。建议 Lead 确认 182 平台 oracle 一致性（必要时在 182 跑同一 dump/parseint 对拍）。非阻塞本机门禁。

### R6. 其它轻微观察（沿用初验，不阻塞）

- `js.rs` 仍保留 T3 wrapper 辅助层（`JsNum`、`js_json_stringify` 等；数值入口全部委托 `jsnum`，无第二套数值语义），与「薄 re-export」字面表述有差异。
- `launch_price.rs` 将 cache 文本解析纯 helper（无 SHA1/IO）放在 core，与 spec §4「缓存/SHA1 归 richer-fa」文字略有出入；无依赖违规。
- `flap_p0_fingerprint_text` 对 null tick 吞异常、burst locate/build 对 ring 内 null 元素静默跳过（JS 抛 TypeError）；均属非法输入，fixture 无此形状。
- `fa_pure_monitors.rs:48-102` 未知 `$js*` marker 直接 panic（协议枚举外输入）。

## 6. 复现命令汇总

```bash
# 1) workspace 全量测试
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path rust/Cargo.toml --workspace --offline -- --nocapture

# 2) 100k 位级 fuzz 导出（含新增 cmpn/cmps/parseint 段）
JSNUM_FUZZ_DUMP=/tmp/rust_jsnum_fuzz_new.txt cargo test --manifest-path rust/Cargo.toml \
  -p richer-core --test jsnum_fixtures_parity dump_fuzz_samples -- --ignored --nocapture
node /tmp/validate_jsnum_fuzz_new.cjs          # 本次 QA 临时校验器，未入仓

# 3) 独立差分脚本（本次 QA 临时脚本，均在 /tmp，未入仓）
node /tmp/bigint_diff.cjs                     # 2600 例 BigInt 比较/转换
node /tmp/parseint_fuzz2.cjs                  # 21,583 例 parseInt 各 radix
node /tmp/n3_fuzz.cjs                         # 1958 例 N3 隐式 ToNumber/p0/fit/mulberry 矩阵
node /tmp/swings_diff.cjs                     # 600 例 swings（含非有限）
node /tmp/burst_diff.cjs                      # 1350 例 burst Value 层（含残缺 view）
node /tmp/launch_price_diff.cjs               # fit 41 / floor 900 / p0 800
node /tmp/jsnum_diff.cjs                      # 2956 例 jsnum 广泛差分

# 4) 最小反例（Node 侧）
node -e 'console.log(0n<0.0001, 0n<=0.0001, 0n>0.0001, 0n>=0.0001, 0n==0.0001)'
# => true true false false false（Rust 一致）
node -e 'console.log("12.5">0n, "12.5">=0n, "-1.5"<0n, "1e3">0n, "Infinity">-1n)'
# => false false false false false（Rust 一致）
node -e 'console.log(9007199254740993n>"9007199254740993", 9007199254740993n=="9007199254740993")'
# => false true（Rust 一致）
node -e 'const lp=require("./src/market-analysis/launch-price.js"); console.log(lp.floorLaunchPriceBnb(1n,"2e-9"))'
# => 1n（Rust floor_launch_price_bnb_value 一致）
node -e 'console.log(parseInt("718419035430997600",36).toPrecision(17))'
# => "2.0153346291817114e+27"（Rust bits 459a0c2ed4a618ce）
node -e 'try{isFinite(1n)}catch(e){console.log(e.name, e.message)}'
# => TypeError Cannot convert a BigInt value to a number（Rust 一致）
```

未决/后续：

1. 无 blocking 项；M1 core 叶子可判 PASS。
2. R1（V8 BigInt-对象关系 quirk）、R2（monitor BigInt 入参）请 Lead 决定是否登记 divergence / 扩展 spec；R3/R4 为 spec 文档订正项。
3. R5（FMA 平台依赖）需在 182/oracle 平台确认后再定回测端到端对拍基线。
4. 本报告只修改本文件，未改被测代码/其它文件，未 commit；临时探针与 fuzz 脚本均在 `/tmp`（`/tmp/qa-probe`、`/tmp/bigint_diff.cjs`、`/tmp/jsnum_diff.cjs`、`/tmp/parseint_fuzz2.cjs`、`/tmp/n3_fuzz.cjs`、`/tmp/swings_diff.cjs`、`/tmp/burst_diff.cjs`、`/tmp/burst_bigint_edge.cjs`、`/tmp/launch_price_diff.cjs`、`/tmp/validate_jsnum_fuzz_new.cjs`）。
