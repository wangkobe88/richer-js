# M1-CORE 叶子规格：`richer-core::jsnum`（ECMAScript 数值语义）

- 任务：rm-js-archaeologist（M1-CORE-LEAVES 前置叶子）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 目标 crate：**`richer-core`**（零内部依赖；全 workspace 可引用）
- 对应台账：`docs/rust-migration/ledger.json` → `core.jsnum`（milestone M1，`js: []`——无单一 JS 源文件，语义来自 ECMAScript 规范与 V8 23.4.0 实测）
- 对应测试矩阵：`docs/rust-migration/test-matrix.json` 无独立 `_test_jsnum*.cjs`；本模块由使用方测试间接锚定（`_test_launch_price_p0.cjs`、`_test_fa_backtest_speedups.cjs` C 段、`_test_current_vs_launch_factor.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_strategy_*` 等）。建议新增 `rust/crates/richer-core/src/jsnum/` 单测 + `rust/fixtures/core/js-numeric.json`。
- 实测环境：**Node v23.4.0 / V8 12.9.202.28-node.11**（与 `condition-evaluator.md` §1.5.1 基线一致）。本文所有「实测」值均由 `node` 在本机跑出，**不是手算**；fixture 录制器必须锁定同一 Node 版本。
- 定位：`docs/rust-migration/design/crate-dependency-adjudication.md` §3.3 / §4 拓扑序第 1 项——**先于一切舍入/字符串化**；`launch_price`（第 2 项）依赖本模块的 `js_number_to_string` / `js_log` / 位运算语义。

> **核心纪律**：JS 数值语义是业务语义的一部分，不是「格式化细节」。`fitFlapP0Bnb` 种子文本错 1 个字符 → P₀ 全错；`toFixed` 舍入差 1 ulp → `currentVsLaunchPct` 边界翻转；`Math.round` 负半方向错 → 价格序列/统计尾差。Rust 默认行为（`Display` / `format!` / `f64::round` / `f64::max` / `f64::from_str`）**多处不一致**，不得直接替代（§4 有实测对照）。

---

## 1. 范围与消费者映射

### 1.1 M1/M2/M3 现役消费者（静态盘点，基线 093732b3）

| 消费者 | 具体调用 | 需要的 helper |
|---|---|---|
| `src/market-analysis/launch-price.js` | `String(price_bnb)` / `String(token_amount)` 拼种子；`Math.log`（loss）；`Math.imul`、`^`、`>>>`、`|0`（`mulberry32`）；`Number(x)`、`> 0` 比较（`p0BnbFromMaxRaising`）；`!= null`、`===`（`resolveLaunchPriceBnb`） | `js_number_to_string`、`js_log`、32 位位运算、`js_to_number`、`js_truthy`/比较规则 |
| `src/services/FourMemeFactorAggregator.js` | `parseFloat(x.toFixed(n))`（n=1..4 为主，T4a：`tradesPerSecSinceLaunch` 4 位、`freshWalletHoldPct` 2 位、`buyCountRatioPct` 2 位；另有大量 1/2/3/4/6 位）、`Math.round`（`_trendMaxPullbackPct`、金额归一 `Math.round(b*1e4)/1e4`）、`Math.floor`（秒/300s 桶、分钟桶）、`Math.ceil`、`Math.max/Math.min`、`Math.abs`、`Math.sqrt`、`Math.log`（SB_EQ 同额对倒对 `1e-6` 带）、`tokenAmount.toPrecision(10)`（`rtAmountKey`）、`Number(x)` / `Number.isFinite` / `Number.isInteger`、`|| 0` 回退、字符串化 `String(x)` / 模板串 / `+` 拼接（P0 缓存指纹） | 全量 §3 |
| `src/market-analysis/cheat-state-builder.js`、`buy-point-state-builder.js`（M3） | `toFixed(1/2/3/4)`、`toExponential(1/2)`（state 文本/摘要指纹；**输出进入 Jev prompt 与对拍**） | `js_to_fixed`、`js_to_exponential` |
| `src/market-analysis/cheat-snapshot.js`（M3） | `Math.log`、`Math.exp`、`Math.sqrt`、`**`（= `Math.pow`）、`Math.round`、`toFixed` | §3.6/§3.9/§3.12 |
| `src/market-analysis/tpa-conviction.js`（M3） | `Math.log2` | §3.12 |
| `src/strategies/ConditionEvaluator.js`（M1-T1） | `Number()` 解析字面量；`Number.isFinite`；NaN 比较恒 false | §3.2/§3.5 |
| collectors（M4） | `Number(ethers.formatEther(...))`（十进制字符串）；`Math.pow`（V3 slot0）；`parseInt`/`Math.round`（金额换算） | §3.2/§3.12 |
| 页面/日志（M6/非对拍核心） | 模板串 `${n}`、`toExponential`/`toFixed` | 同一 helper（禁另写一套） |

### 1.2 非目标

- 不实现 `Intl.*`、`toLocaleString`、区域设置/千分位/本地化数字；本体系全部数值文本用 **C/ECMAScript 固定格式**（小数点 `.`、指数小写 `e`、无分组分隔符）。
- 不实现 `Number.prototype.toString(radix)`（非 10 进制；现行现役代码零引用）。
- 不实现 `BigInt` 除法/格式；`p0BnbFromMaxRaising` 的 BigInt→Number 只要求 IEEE 最近偶数舍入（§3.2）。
- 不依赖 ICU / locale 环境变量；输出必须跨平台逐字符一致。

---

## 2. 导出 helper 清单（`richer_core::jsnum`）

建议 API（命名可调，语义不可调；`richer-fa::jsnum` 只做薄 re-export，**禁止另写一套**）：

```rust
// ── 字符串化 / 解析 ──
pub fn number_to_string(x: f64) -> String;                  // String(x) / `${x}` / + 拼接数字段
pub fn string_to_number(s: &str) -> f64;                    // Number(str)
pub fn to_number_value(v: &JsValueLike) -> f64;             // Number(value)（bool/null/undefined/str/num）
pub fn to_string_value(v: &JsValueLike) -> String;          // String(value) / + 拼接（undefined/null/bool/对象）
pub fn parse_float(s: &str) -> f64;                         // parseFloat(str) / Number.parseFloat
pub fn parse_int(s: &str, radix: Option<i32>) -> f64;       // parseInt(str, radix?)（返回 f64，非 i64）

// ── 定点 / 有效数字 / 科学计数（ECMA-262 精确算法） ──
pub struct JsRangeError;                                    // RangeError（digits/precision 越界）
pub fn to_fixed(x: f64, digits: Option<f64>) -> Result<String, JsRangeError>;      // 缺省=0
pub fn to_fixed_to_f64(x: f64, digits: Option<f64>) -> Result<f64, JsRangeError>;  // parseFloat(x.toFixed(d)) 单点组合
pub fn to_precision(x: f64, precision: Option<f64>) -> Result<String, JsRangeError>;
pub fn to_exponential(x: f64, digits: Option<f64>) -> Result<String, JsRangeError>;

// ── Math 取整 / 极值 ──
pub fn round(x: f64) -> f64;    // Math.round（向 +∞ 取整；负半得 -1/-2/...；-0.5 → -0）
pub fn floor(x: f64) -> f64;    // Math.floor（Rust f64::floor 语义一致，仍统一走 helper）
pub fn ceil(x: f64) -> f64;     // Math.ceil
pub fn trunc(x: f64) -> f64;    // Math.trunc（JS 源未用，保留对称）
pub fn abs(x: f64) -> f64;      // Math.abs（-0 → +0；NaN → NaN）
pub fn max(xs: &[f64]) -> f64;  // Math.max(...)（NaN 传播；空 → -Infinity；+0/-0 规则）
pub fn min(xs: &[f64]) -> f64;  // Math.min(...)（NaN 传播；空 → +Infinity）

// ── 超越函数（V8 口径钉死；见 §3.12） ──
pub fn log(x: f64) -> f64;      // Math.log
pub fn log2(x: f64) -> f64;     // Math.log2
pub fn log10(x: f64) -> f64;    // Math.log10
pub fn exp(x: f64) -> f64;      // Math.exp
pub fn pow(x: f64, y: f64) -> f64; // Math.pow / **
pub fn sqrt(x: f64) -> f64;     // Math.sqrt

// ── 谓词 / 真值 / 比较 ──
pub fn number_is_finite(x: f64) -> bool;       // Number.isFinite
pub fn number_is_integer(x: f64) -> bool;      // Number.isInteger（含 1e21 → true；NaN/Inf → false）
pub fn number_is_nan(x: f64) -> bool;          // Number.isNaN
pub fn truthy(v: &JsValueLike) -> bool;        // JS ToBoolean
pub fn js_lt(a: &JsValueLike, b: &JsValueLike) -> bool;  // <（含 null/undefined/字符串/NaN 规则）
pub fn js_le / js_gt / js_ge(...);             // 同上（或提供 f64 专版 + 值版）
pub fn same_value_zero(a: f64, b: f64) -> bool; // Map/Set/includes 键语义（NaN==NaN, -0==+0）

// ── 32 位位运算（mulberry32 用） ──
pub fn to_int32(x: f64) -> i32;                // |0 / ^ / ToInt32
pub fn to_uint32(x: f64) -> u32;               // >>> 0 / ToUint32
pub fn imul(a: i32, b: i32) -> i32;            // Math.imul（低 32 位有符号）
pub fn shr_u(a: u32, shift: u32) -> u32;       // x >>> n（shift 按 JS 规则 &31）
```

> 约定：`Option<f64>` 表示 JS `undefined` 与显式数字的区别（与 T1/T3 的 `$jsUndefined` 编码配套）；「缺省」与 `null` 不等价的地方逐函数注明（如 `toFixed(null)` → 0，`toPrecision(undefined)` → ToString，`toPrecision(null)` → RangeError）。

---

## 3. 精确规则与实测锚

### 3.1 `Number → String`（`number_to_string` / `String(x)` / 模板串 / `+` 拼接）

ECMA-262 `Number::toString` 规则（基数 10）：

1. `NaN` → `"NaN"`；`+0` 与 `-0` → `"0"`；`+Infinity` → `"Infinity"`；`-Infinity` → `"-Infinity"`。
2. 负有限数：先取绝对值，结果前置 `"-"`。
3. 正有限非零数：取**最短十进制数字串** `s`（`k = s.len()` 位，无前导/尾随零）与位置 `n`，使 `value = s × 10^(n-k)` 且 `k` 最小；若有多个候选取最接近真值者，仍并列取**末位偶数**。然后用固定/指数格式：
   - `k ≤ n ≤ 21`：`s` + `(n-k)` 个 `'0'`（如 `1e20` → 21 位整数）
   - `0 < n ≤ 21`（且 `n < k`）：`s[0..n]` + `"."` + `s[n..]`
   - `-6 < n ≤ 0`：`"0."` + `(-n)` 个 `'0'` + `s`
   - 其余（`n ≤ -6` 或 `n > 21`）：
     - `k == 1`：`s` + `"e"` + 符号 + `|n-1|`
     - `k > 1`：`s[0]` + `"."` + `s[1..]` + `"e"` + 符号 + `|n-1|`
     - 指数符号：`n-1 >= 0` 写 `"+"`，否则 `"-"`；**指数无前导零**（`e-9`、`e+21`，不是 `e-09`）。
4. 字号：指数标记为**小写 `e`**。

实测（Node 23.4.0）：

| 输入（精确语义） | `String(x)` 实测 |
|---|---|
| `0` | `"0"` |
| `-0` | `"0"` |
| `0.1 + 0.2` | `"0.30000000000000004"` |
| `1/3` | `"0.3333333333333333"` |
| `1e-6` | `"0.000001"` |
| `1e-7` | `"1e-7"`（阈值：`n=-6`，`-6 < n` 不成立） |
| `1.5e-7` | `"1.5e-7"` |
| `1e-8` | `"1e-8"` |
| `5.546e-9` | `"5.546e-9"` |
| `4.496173469e-9` | `"4.496173469e-9"` |
| `3.1888e-10` | `"3.1888e-10"` |
| `5e-324`（最小次正规） | `"5e-324"` |
| `2.2250738585072014e-308` | `"2.2250738585072014e-308"` |
| `1.7976931348623157e308` | `"1.7976931348623157e+308"` |
| `1e20` | `"100000000000000000000"` |
| `1e21` | `"1e+21"` |
| `999999999999999900000` | `"999999999999999900000"` |
| `123456789012345680000` | `"123456789012345680000"` |
| `12345678901234568` | `"12345678901234568"` |
| `1.005` | `"1.005"` |
| `2.675` | `"2.675"` |
| `1.2345678901234566e-9` | `"1.2345678901234566e-9"` |
| `0.00000123456789` | `"0.00000123456789"` |
| `NaN` / `±Infinity` | `"NaN"` / `"Infinity"` / `"-Infinity"` |
| `5.726635762198851e-9`（launch-price 用例 seed 文本） | `"5.726635762198851e-9"` |
| `17566378.978682518` | `"17566378.978682518"` |

**字符串拼接（`+` / 模板串）**：`String(undefined)="undefined"`、`String(null)="null"`、`String(true)="true"`、`String(false)="false"`、数字走 `number_to_string`；数组 `join(',')`；普通对象 `"[object Object]"`。P0 缓存指纹在字段缺失时实际产出 `"undefined"`/`"null"`，如：
`'flap-fit-v1|1|' + undefined + ',' + undefined + ',' + null + ',' + NaN + '|'`
→ `"flap-fit-v1|1|undefined,undefined,null,NaN|"`（实测）。

> 种子字符串的**逐位锁定**是 `launch-price.md` 的前置：`fitFlapP0Bnb` 对 `String(ticks[0].price_bnb) + '|' + String(ticks[0].token_amount)` 做字符折叠（见 launch-price.md §3.3）。

### 3.2 `String → Number`（`string_to_number` / `Number(str)`）

`Number(value)` 完整规则：

1. 非字符串输入先 ToNumber：`undefined → NaN`、`null → +0`、`true → 1`、`false → +0`；大整数 BigInt → **最近偶数舍入的 f64**（可能 `±Infinity`）；对象/数组走 ToPrimitive（`[]→0`、`[5]→5`、`[1,2]→NaN`）。
2. 字符串：先剥离首尾 JS `WhiteSpace + LineTerminator`（**含 U+00A0、U+FEFF、U+2028、U+2029 等**；实测 `Number("\u00a01\u00a0")=1`、`Number("\ufeff2")=2`、`Number("\u20283\u2029")=3`；`U+200B`/`U+180E` **不**剥离 → `NaN`）。注意不得直接用 Rust `str::trim()`（其字符集与 ECMAScript 列表不等价，尤其 U+FEFF）。
3. 空串或纯空白 → `+0`。
4. `"Infinity"` / `"+Infinity"` / `"-Infinity"`（大小写敏感；`"infinity"` → `NaN`）→ ±无穷。
5. 前缀进制整数（**仅无符号**，允许前后空白）：`0x`/`0X`（16）、`0b`/`0B`（2）、`0o`/`0O`（8）；不允许小数点/指数/下划线；非法数字 → `NaN`（如 `0b2`）；超大值按精确整数→f64 最近偶数舍入（实测 `"0x1ffffffffffffffffffffffff"` → `1.5845632502852868e+29`）。
6. 十进制数面量：`[+-]?(digits[.digits?]? | .digits)([eE][+-]?digits)?`；不允许下划线、逗号、尾随字符、`"."` / `"+"` 单独；`"-0"`/`"-0.0e5"` → **`-0`**；溢出 → `±Infinity`；下溢 → `±0`（实测 `Number('-1e-400')` 为 `-0`）；结果按正确舍入（round-to-nearest-ties-even）转 f64。
7. 任何其它形式 → `NaN`（`"12px"`、`"1_000"`、`"1e"`、`"0x"`、`"010"` 是 **10**、`"-0x10"` **NaN**）。

实测表：

| 字符串 | `Number(s)` | 附注 |
|---|---|---|
| `""` / `" "` / `"\t\n\r"` | `0` | |
| `"-0"` / `"-0.0e5"` | `-0` | `Object.is(-0)` |
| `"01"` / `"010"` | `1` / `10` | 前导零按十进制 |
| `"1."` / `".5"` / `"+.5"` / `"-.5"` | `1` / `0.5` / `0.5` / `-0.5` | |
| `"1e3"` / `"1E-3"` | `1000` / `0.001` | |
| `"0x10"` / `"0X10"` / `"  0x10  "` | `16` | |
| `"0b101"` / `"0o17"` | `5` / `15` | |
| `"Infinity"` / `"+Infinity"` / `"-Infinity"` | `±Infinity` | 大小写敏感 |
| `"infinity"` / `"NaN"` / `"1_000"` / `"12px"` / `"1e"` / `"."` / `"0x"` / `"0b2"` / `"1.2.3"` | `NaN` | |
| `"1e309"` / `"-1e309"` | `±Infinity` | |
| `"9007199254740993"` | `9007199254740992` | 最近偶数舍入 |
| `"14100000000000000000"` | `1.41e19`（精确） | launch-price A1 入参 |
| `"10000000000000000000000"` | `1e22` | launch-price A2 入参 |

BigInt→Number：实测 `Number(14100000000000000000n) = 1.41e19`（该值 48 位有效二进制，精确）；`Number(14100000000000000001n)` 同 `1.41e19`；`Number(9007199254740993n) = 9007199254740992`；`Number(10n ** 400n) = Infinity`。Rust 实现必须用**正确舍入**的整数→f64（十进制定点串可用标准 `str::parse::<f64>()` 的前缀规则，但先按 §3.2 语法校验；十六/二/八进制大整数需自算或走 bignum）。

### 3.3 `parseFloat`

- 先 `ToString(参数)`（若已是字符串直接用），剥离开头 JS 空白（同上集合），按**最长前缀**匹配 `StrDecimalLiteral`：
  `[+-]?(Infinity | digits[.digits?] | .digits)([eE][+-]?digits)?`
  （只接受十进制；**不**识别 `0x/0b/0o`；无任何合法前缀 → `NaN`）。
- 尾部非数字字符忽略；`"-0"` → `-0`；溢出 `±Infinity`。
- 实测：`parseFloat("12px")=12`、`parseFloat("  12  ")=12`、`parseFloat("-12.5e2abc")=-1250`、`parseFloat(".5xyz")=0.5`、`parseFloat("0x10")=0`、`parseFloat("0b10")=0`、`parseFloat("Infinity")=Infinity`、`parseFloat("1e")=1`、`parseFloat("1_000")=1`、`parseFloat("1,000")=1`、`parseFloat("1e309")=Infinity`、`parseFloat("")=NaN`、`parseFloat(" ")=NaN`。
- `parseFloat(x.toFixed(n))` 是 FA 的 403 处主用法：`to_fixed_to_f64(x, digits)` 必须走本 helper 的字符串解析（不得用 f64 乘方/截断近似）。

### 3.4 `parseInt`

- radix 先 `ToInt32`（`undefined`/`0` → 自动：剥空白与符号后若以 `0x`/`0X` 开头按 16 且吞前缀，否则 10；radix `1` / `<2` / `>36` / 负数 → `NaN`，不抛异常；`2.9 → 2`；`-1 → NaN`）。
- 允许前导空白与 `+/-`；radix=0/16 时 `0x` 前缀在符号之后也识别；非 16 时 `0x` 不被识别（`parseInt("0x10",10)=0`）。
- 取最长合法数字前缀，无则 `NaN`；结果按 double 返回（可能超 2^53 舍入）；`parseInt("-0")=0`（+0）。
- 实测：`parseInt("08")=8`、`parseInt("0x10")=16`、`parseInt("10",2)=2`、`parseInt("12px")=12`、`parseInt("  -0x10")=-16`、`parseInt("10",2.9)=2`、`parseInt("10",1)=NaN`、`parseInt("10",37)=NaN`、`parseInt("10",-1)=NaN`、`parseInt("z",36)=35`、`parseInt("1e3")=1`、`parseInt("0.0000001")=0`、`parseInt("1e21")=1`、`parseInt("Infinity")=NaN`、`parseInt("")=NaN`。

### 3.5 谓词 / 真值 / 比较 / 相等

- **`Number.isFinite(x)`**：不强制转换，仅 `typeof x === 'number'` 且有限；`Number.isFinite("1") === false`（全局 `isFinite("1") === true`，会 ToNumber；`isFinite(null) === true`）。`Number.isNaN("NaN") === false`。
- **`Number.isInteger(x)`**：有限且 `floor(x) === x`；`Number.isInteger(1.0)=true`、`Number.isInteger(1e21)=true`、`NaN/±Inf/false`。
- **`Number.MAX_SAFE_INTEGER = 9007199254740991`**；`Number.EPSILON = 2.220446049250313e-16`。
- **ToBoolean（falsy 全集）**：`false, +0, -0, 0n, NaN, "", null, undefined` → false；其余全部 true（`"0"`、`"false"`、`[]`、`{}`、Infinity、负数均 true）。实测数组 `[0,-0,NaN,'',null,undefined,'0','false',[],{},0n,false]` → `[false,false,false,false,false,false,true,true,true,true,false,false]`。
- **`||` / `&&` / `??`**：`||` 走 truthy 并返回**原操作数**（`NaN || 0` → 0；`-0 || 0` → 0；`[] || 0` → `[]`）；`??` 仅 `null`/`undefined` 触发回退（`0 ?? 1` → 0、`"" ?? 1` → `""`、`NaN ?? 1` → `NaN`）。Rust 不得用 `f64::default()` 混同。
- **`Object.is` / `===` / SameValueZero**：`NaN === NaN` false；`Object.is(NaN, NaN)` true；`-0 === 0` true 但 `Object.is(-0, 0)` false；`Array.includes` 用 SameValueZero（`[NaN].includes(NaN)=true`、`[0].includes(-0)=true`），`indexOf` 用 `===`（`[NaN].indexOf(NaN)=-1`、`[-0].indexOf(0)=0`）。`Map`/`Set` 键用 SameValueZero（`Map.set(-0,…)` 与 `0` 同键；`NaN` 同键）。FA 的 `_states` 等键为字符串；若数值 key 出现须保持此语义。
- **关系比较 `< <= > >=`**：`NaN` 参与任何比较恒 false；`undefined` 转 NaN（比较恒 false）；`null` 在关系比较中转 `+0`（实测 `null >= 0` true、`null > 0` false、`null < 1` true），但 `null == 0` **false**、`null == undefined` true；字符串 vs 数字按 ToNumber；两串按 UTF-16 字典序；`"" == 0` true、`"" <= 0` true、`"10" > 9` true、`"abc" > 0` false。
- **算术**：f64 IEEE-754 双精度；除零得 `±Infinity`/`NaN`（不 panic）；`%` 为 fmod 语义（符号随被除数：`-5 % 3 = -2`、`5 % -3 = 2`，Rust `%` 与 JS 一致）；`**` 等同于 `Math.pow`（§3.12）。
- **`-0` 传播**：`-0 * 3 = -0`、`1 / -0 = -Infinity`、`-0 + 0 = +0`、`-0 + -0 = -0`；比较时与 `+0` 相等。Rust 算术位模式一致，但**输出编码/比较器**须区分 `-0`（`$jsNumber:"-0"`）。

### 3.6 `Number.prototype.toFixed`

ECMA-262 算法（必须逐条复刻）：

1. `x = thisNumberValue(this)`。
2. `f = ToIntegerOrInfinity(fractionDigits)`（`undefined → 0`；`null → 0`；`NaN → 0`；`2.9 → 2`；`"2" → 2`；`Infinity → +∞`；`-Infinity → -∞`）。
3. 若 `f` 非有限或 `f < 0` 或 `f > 100` → **RangeError**（在校验 NaN/Infinity 之前！实测 `(NaN).toFixed(-1)` 与 `(Infinity).toFixed(101)` 均抛 RangeError）。
4. 若 `x` 非有限 → 返回 `Number::toString(x)`（`"NaN"`/`"Infinity"`/`"-Infinity"`）。
5. 若 `|x| ≥ 1e21` → 返回 `Number::toString(x)`（含负号；`-0` 走不到此分支因 `|-0|<1e21`）。
6. 符号：`x < 0` 才加 `"-"`（`-0 < 0` 为 false → `(-0).toFixed(2) === "0.00"`）；令 `x = |x|`。
7. 取整数 `n`，使 `n / 10^f` 最接近 `x`，**并列取较大的 n**（幅值半入）。计算必须基于 double 的**精确二进制十进制展开**（不是先转十进制近似再舍入）。
8. 输出：`n` 的十进制整数表示按 `f` 位插小数点（`n=0` 且 `f>0` 仍输出 `0.00…`）；`f=0` 无小数点。

实测（节点值已核对）：

| 表达式 | 结果 |
|---|---|
| `(1.005).toFixed(2)` | `"1.00"`（二进制精确值 1.00499999999999989…） |
| `(2.675).toFixed(2)` | `"2.67"`（2.67499999999999982…） |
| `(1.45).toFixed(1)` | `"1.4"` |
| `(1.55).toFixed(1)` | `"1.6"` |
| `(1.25).toFixed(1)` | `"1.3"`（恰半 → 幅值入） |
| `(0.125).toFixed(2)` | `"0.13"` |
| `(0.5).toFixed(0)` / `(1.5)` / `(2.5)` | `"1"` / `"2"` / `"3"` |
| `(-0.5).toFixed(0)` / `(-1.5)` / `(-2.5)` | `"-1"` / `"-2"` / `"-3"` |
| `(-0).toFixed(2)` | `"0.00"` |
| `(0.5).toFixed(2)` | `"0.50"` |
| `(1e-7).toFixed(2)` / `(-1e-7).toFixed(2)` | `"0.00"` / `"-0.00"` |
| `(1e-7).toFixed(7)` / `(8)` | `"0.0000001"` / `"0.00000010"` |
| `(1e21).toFixed(2)` | `"1e+21"`（走 ToString） |
| `(1e20).toFixed(2)` | `"100000000000000000000.00"` |
| `(1e-21).toFixed(2)` | `"0.00"` |
| `(123.456).toFixed(0)` / `(1)` / `(2)` | `"123"` / `"123.5"` / `"123.46"` |
| `(1.255).toFixed(2)` / `(0.615).toFixed(2)` | `"1.25"` / `"0.61"` |
| `(999.995).toFixed(2)` | `"1000.00"` |
| `(-1.005).toFixed(2)` | `"-1.00"` |
| `(1000000000000000128).toFixed(0)` | `"1000000000000000128"`（精确展开，JS 字面量显示为 1000000000000000100 但真值即此） |
| `(0.1).toFixed(20)` | `"0.10000000000000000555"` |
| `(4.496173469e-9).toFixed(10)` / `(18)` | `"0.0000000045"` / `"0.000000004496173469"` |
| `(5.5e-9).toFixed(18)` | `"0.000000005500000000"` |
| `(1.23456789).toFixed(10)` | `"1.2345678900"` |
| `(NaN).toFixed(2)` / `(Infinity)` / `(-Infinity)` | `"NaN"` / `"Infinity"` / `"-Infinity"` |
| `(NaN).toFixed(-1)` / `(NaN).toFixed(101)` | 抛 `RangeError`（V8 文案实测：`toFixed() digits argument must be between 0 and 100`） |
| `(1.2).toFixed()` / `(1.2).toFixed(undefined)` / `(null)` / `(NaN)` | `"1"` |
| `(1.2345).toFixed(2.9)` / `("2.9")` | `"1.23"` |
| `(1.2345).toFixed(Infinity)` | 抛 `RangeError` |

### 3.7 `Number.prototype.toPrecision`

1. `x = thisNumberValue`。
2. 若 `precision` 为 `undefined` → 返回 `Number::toString(x)`（**必须先于范围检查**；实测 `(1.2).toPrecision(undefined)==="1.2"`、`(1e-7).toPrecision()==="1e-7"`）。
3. `p = ToIntegerOrInfinity(precision)`（`null → 0`；`NaN → 0`；`2.9 → 2`；`undefined` 已在第 2 步处理）。
4. 若 `x` 非有限 → 返回 `"NaN"` / `"Infinity"` / `"-Infinity"`（**在范围检查之前**！实测 `(NaN).toPrecision(0) === "NaN"`、`(NaN).toPrecision(101) === "NaN"`、`(Infinity).toPrecision(0) === "Infinity"`、`(Infinity).toPrecision(101) === "Infinity"`）。
5. 若 `p < 1` 或 `p > 100` → **RangeError**（有限数；实测 `(1.2).toPrecision(0)` / `(101)` / `(null)` 抛）。
6. 符号：`x < 0` 加 `"-"`，取绝对值；`-0` 不加负号。
7. 令 `e = floor(log10(x))`（按精确值校正），取 `p` 位有效数字整数 `n` 使 `n × 10^(e-p+1)` 最接近 `x`（半入、幅值）；若 `n == 10^p` 则 `n /= 10, e += 1`。
8. 输出判定：若 `e < -6` 或 `e >= p` → 科学计数：`d0` + (若 `p>1`: `"." + d1..dp-1`) + `"e"` + 符号 + `|e|`；否则定点：按 `e` 放小数点，不足位数补零，确保总共 `p` 位有效数字（如 `p=2, x=0.0001234` → `e=-4`、`"0.00012"`，见下表）。
9. `x = 0`：`e=0`，输出 `"0"`（`p=1`）或 `"0." + (p-1) 个 0`；`p=1` 时 `"0"`。

实测：

| 表达式 | 结果 |
|---|---|
| `(0.0001234).toPrecision(2)` | `"0.00012"` |
| `(123.456).toPrecision(2)` | `"1.2e+2"`（`e=2 ≥ p=2`） |
| `(0.000001234).toPrecision(2)` | `"0.0000012"`（`e=-6`，不 < -6） |
| `(1e-7).toPrecision(1)` | `"1e-7"` |
| `(1e21).toPrecision(3)` | `"1.00e+21"` |
| `(0).toPrecision(3)` / `(-0).toPrecision(3)` | `"0.00"` |
| `(-0).toPrecision(1)` | `"0"` |
| `(1234.5).toPrecision(3)` | `"1.23e+3"` |
| `(1.005).toPrecision(3)` | `"1.00"` |
| `(99.99).toPrecision(3)` | `"100"`（进位进位后定点仍 `e=2 < p=3`） |
| `(999.9).toPrecision(3)` | `"1.00e+3"`（进位后 `e=3 ≥ p`） |
| `(100).toPrecision(2)` | `"1.0e+2"` |
| `(12345).toPrecision(4)` | `"1.235e+4"` |
| `(-123.456).toPrecision(4)` | `"-123.5"` |
| `(1.2e-7).toPrecision(5)` | `"1.2000e-7"` |
| `(1e-7).toPrecision(10)` | `"1.000000000e-7"` |
| `(1e-9).toPrecision(10)` | `"1.000000000e-9"` |
| `(1234567890123).toPrecision(10)` | `"1.234567890e+12"` |
| `(17566378.978682518).toPrecision(10)` | `"17566378.98"`（FA `rtAmountKey` 真实输入形态） |
| `(0.1+0.2).toPrecision(10)` | `"0.3000000000"` |
| `(1.23456789).toPrecision(10)` | `"1.234567890"` |
| `(1).toPrecision(5)` | `"1.0000"` |
| `(NaN).toPrecision(3)` / `(Infinity)` / `(-Infinity)` | `"NaN"` / `"Infinity"` / `"-Infinity"` |
| `(NaN).toPrecision(0)` / `(101)` | `"NaN"`（不抛） |
| `(1.2).toPrecision(0)` / `(101)` / `(-1)` / `(null)` | 抛 `RangeError`（V8 文案实测：`toPrecision() argument must be between 1 and 100`） |

> `rtAmountKey(tokenAmount) = tokenAmount.toPrecision(10)` 用于 FA T326 原数买回原数卖回的精确同量桶（`RT_AMOUNT_KEY_PRECISION=10`）；字符串必须与 V8 逐字符一致（包括 `17566378.98` 这类定点截尾/补零形态）。

### 3.8 `Number.prototype.toExponential`

1. `x = thisNumberValue`。
2. `f = ToIntegerOrInfinity(fractionDigits)`（`undefined → 缺省分支`；`NaN → 0`；`2.9 → 2`）。
3. 若 `x` 非有限 → 返回 `"NaN"` / `"Infinity"` / `"-Infinity"`（**先于范围检查**；实测 `(NaN).toExponential(-1) === "NaN"`）。
4. 若 `f` 给出且 `f < 0` 或 `f > 100` → **RangeError**（`Infinity` → RangeError）。
5. 符号：`x < 0` 加 `"-"`，取绝对值；`-0` 不加负号 → `"0.00e+0"`。
6. `f` 给出：取 `p = f+1` 位有效数字（半入）并输出科学计数；`f` 缺省：使用 `Number::toString` 的最短有效数字串输出科学计数（如 `1234 → "1.234e+3"`、`1e-7 → "1e-7"`、`1 → "1e+0"`）。
7. 格式：首位数字；`f>0` 时 `"."` + 恰好 `f` 位；`"e"` + 符号（`+` 恒写非负指数，包括 `e+0`）+ 指数绝对值（无前导零）。

实测：

| 表达式 | 结果 |
|---|---|
| `(0.12345).toExponential(1)` | `"1.2e-1"` |
| `(1234).toExponential(2)` | `"1.23e+3"` |
| `(0).toExponential(2)` / `(-0).toExponential(2)` | `"0.00e+0"` |
| `(1e21).toExponential(2)` | `"1.00e+21"` |
| `(1e-9).toExponential(2)` | `"1.00e-9"` |
| `(123.456).toExponential(0)` / `(4)` | `"1e+2"` / `"1.2346e+2"` |
| `(1.5).toExponential(0)` | `"2e+0"` |
| `(1.25).toExponential(1)` | `"1.3e+0"` |
| `(9.99).toExponential(1)` | `"1.0e+1"`（进位） |
| `(0.009999).toExponential(1)` | `"1.0e-2"` |
| `(5.546337995470633e-9).toExponential(1/2/4)` | `"5.5e-9"` / `"5.55e-9"` / `"5.5463e-9"` |
| `(4.496173469e-9).toExponential(2)` | `"4.50e-9"` |
| `(1234).toExponential()` | `"1.234e+3"` |
| `(-0).toExponential()` / `(1e-7).toExponential()` | `"0e+0"` / `"1e-7"` |
| `(NaN/Infinity/-Infinity).toExponential(2)` | `"NaN"` / `"Infinity"` / `"-Infinity"` |
| `(NaN).toExponential(-1)` / `(101)` | `"NaN"`（不抛） |
| `(Infinity).toExponential(-1)` / `(101)` | `"Infinity"`（不抛） |
| `(1.2).toExponential(null)` / `(NaN)` | `"1e+0"`（0 位小数 → p=1） |
| `(1.2).toExponential(-1)` / `(101)` / `(Infinity)` | 抛 `RangeError`（V8 文案实测：`toExponential() argument must be between 0 and 100`） |

### 3.9 `Math.round`（`round`）

ECMAScript：取**最接近的整数，恰为半整数时取较大值（向 +∞）**；保留 `-0` 符号：

- 非有限/`±0`/已是整数（含 `|x| ≥ 2^52`）→ 原值（`-0` 保 `-0`）。
- `0 ≤ x < 0.5` → `+0`；`-0.5 ≤ x < 0` → `-0`（**注意不是 +0**）。
- 其余：对负数，`floor(x)` 后按 `x - floor(x) >= 0.5` 进一（半向 +∞）；实现**不得**用 `floor(x + 0.5)`（会因双舍入把 `0.49999999999999994 + 0.5` 算成 `1`）。

实测：

| 输入 | `Math.round` | 备注 |
|---|---|---|
| `0.5` / `1.5` / `2.5` | `1` / `2` / `3` | 半向 +∞ |
| `-0.5` | `-0`（`Object.is`） | Rust `f64::round` 给 `-1` ❌ |
| `-1.5` / `-2.5` | `-1` / `-2` | Rust 给 `-2` / `-3` ❌ |
| `0.49999999999999994` | `0` | 双舍入反例 |
| `-0.49999999999999994` | `-0` | |
| `0.5000000000000001` / `-0.5000000000000001` | `1` / `-1` | |
| `1e-300` / `-1e-300` | `0` / `-0` | |
| `0` / `-0` | `0` / `-0` | |
| `1e21` / `-1e21` | 原值 | 已整数 |
| `4503599627370495.5`（=2^52−0.5） | `4503599627370496` | |
| `1234.567` / `-1234.567` | `1235` / `-1235` | |
| `NaN` / `±Infinity` | 原值 | |

### 3.10 `Math.floor` / `ceil` / `trunc` / `abs`

实测与 Rust 标准库一致（已用 rustc 1.100.1 验证 `-0` 位模式）：

| x | floor | ceil | trunc |
|---|---|---|---|
| `0.5` | `0` | `1` | `0` |
| `-0.5` | `-1` | `-0` | `-0` |
| `-0` | `-0` | `-0` | `-0` |
| `1.9` / `-1.9` | `1` / `-2` | `2` / `-1` | `1` / `-1` |
| `1e-300` / `-1e-300` | `0` / `-1` | `1` / `-0` | `0` / `-0` |
| `NaN` / `±Infinity` | 原值 | 原值 | 原值 |

`Math.abs(-0) = +0`；`Math.abs(NaN)=NaN`；`Math.abs(-Infinity)=Infinity`。Rust `f64::floor/ceil/trunc/abs` 位模式一致，可薄封装。

### 3.11 `Math.max` / `Math.min`

- 可变参，每个参数先 `ToNumber`（`Math.max(null,1)=1`、`Math.max(undefined,1)=NaN`、`Math.max('-2',1)=1`）。
- **任意参数为 NaN → 结果 NaN**（实测 `Math.max(1,NaN)=NaN`）。⚠ Rust `f64::max` 忽略 NaN 返回另一操作数，**不得直接用**。
- 空参数：`Math.max() = -Infinity`、`Math.min() = +Infinity`。
- `±0`：`Math.max(0,-0) = +0`、`Math.min(0,-0) = -0`、`Math.max(-0,-0) = -0`（实测；Rust 1.100.1 同名行为当前恰同，仍须显式单测锁）。

### 3.12 `Math.log` / `log2` / `log10` / `exp` / `pow` / `sqrt`（V8 口径钉死）

ECMA-262 标注这些函数为「implementation-approximated」；**业务对拍以 V8 12.9.202.28 的实际双精度位模式为准**（`fitFlapP0Bnb` 的 loss 每轮 2 次 `Math.log`，任一位不同可改变接受/拒绝 → P₀ 逐位漂移）。

实测位模式（IEEE-754 big-endian hex）：

| 调用 | 结果（十进制） | bits |
|---|---|---|
| `Math.log(1)` | `0` | `0000000000000000` |
| `Math.log(2)` | `0.6931471805599453` | `3fe62e42fefa39ef` |
| `Math.log(10)` | `2.302585092994046` | `40026bb1bbb55516` |
| `Math.log(0.5)` | `-0.6931471805599453` | `bfe62e42fefa39ef` |
| `Math.log(1.0000000000000002)` | `2.2204460492503128e-16` | `3cafffffffffffff` |
| `Math.log(1e-9)` | `-20.72326583694641` | `c034b927f32bffb8` |
| `Math.log(5.5e-9)` | `-19.018517744707985` | `c03304bd9433ea9e` |
| `Math.log(1e-300)` | `-690.7755278982137` | `c085963447f87fb5` |
| `Math.log(Math.E)` | `1` | `3ff0000000000000` |
| `Math.log(1.5)` | `0.4054651081081644` | `3fd9f323ecbf984c` |
| `Math.log(101.8)` | `4.623010104116422` | `40127df65c5907c5` |
| `Math.log2(8)` / `Math.log2(0.5)` | `3` / `-1` | `4008000000000000` / `bff0000000000000` |
| `Math.log10(1000)` | `3` | `4008000000000000` |
| `Math.exp(1)` | `2.718281828459045` | `4005bf0a8b145769` |
| `Math.exp(-2)` | `0.1353352832366127` | `3fc152aaa3bf81cc` |
| `Math.pow(2,96)` | `7.922816251426434e+28` | `45f0000000000000` |
| `Math.sqrt(4)` 等 | IEEE 正确舍入 | — |

特殊值（实测）：

- `log/log2/log10`: `-0` 与 `0` → `-Infinity`；`<0` / `-Infinity` / `NaN` → `NaN`；`Infinity` → `Infinity`。
- `exp`: `0`/`-0` → `1`；`-Infinity` → `0`；`Infinity` → `Infinity`；`NaN` → `NaN`。
- `sqrt`: `-0` → `-0`（保号）；`-1` → `NaN`；`±Infinity` 按符号；`NaN` → `NaN`。IEEE .sqrt 在 Rust 与 V8 均正确舍入，一致。
- `pow`: `pow(1, Infinity)=NaN`、`pow(-1, Infinity)=NaN`、`pow(NaN, 0)=1`、`pow(-8, 1/3)=NaN`、`pow(0,-1)=Infinity`、`pow(-0,-1)=-Infinity`、`pow(-0,-2)=Infinity`；`**` 与 `Math.pow` 同（实测 `1 ** Infinity` 为 `NaN`）。
- `Math.PI` bits `400921fb54442d18`；`Math.E` = `2.718281828459045`。

**Rust 平台差异**：本机（macOS 24.1 / rustc 1.100.1）`f64::ln()` 对上述抽样点逐位与 V8 相同（已测），但 Rust std 的 `ln/exp/powf` 委托**系统 libm**，Linux/glibc 版本/架构（x86_64 vs aarch64）可能差 1 ulp。**不得依赖 std 的超越函数**：推荐在 `jsnum` 内嵌纯 Rust fdlibm/V8 `base/ieee754` 等价实现（或 `libm` crate 的 fdlibm 移植，评估其确定性/许可/无 std 依赖），并用随机样本对拍 V8 位模式；`sqrt` 可用硬件 `f64::sqrt`（IEEE 要求正确舍入）。

### 3.13 32 位位运算与 `Math.imul`（`mulberry32` 依赖）

- **ToInt32(x)**：`NaN`/`±0`/`±Infinity` → `+0`；否则 `trunc(x)` 取模 `2^32`，结果映射到 `[-2^31, 2^31-1]`（向零截断）。`Math.imul(a,b)`：两参各自 ToUint32，乘积模 `2^32`，按有符号 int32 解释。
- **`x >>> n`**：`x` 先 ToUint32，`n` 取 ToUint32 后 `& 31`，逻辑右移得无符号 `0..2^32-1`。
- **`^` / `|` / `&`**：两操作数 ToInt32，按位运算，结果视为有符号 int32。
- 实测：`1<<31 = -2147483648`、`4294967296|0 = 0`、`(-1)>>>0 = 4294967295`、`(-1)>>>15 = 131071`、`Math.imul(0xffffffff,5) = -5`、`Math.imul(2147483647,2) = -2`、`0x6D2B79F5|0 = 1831565813`。
- `mulberry32` 的逐位规范见 `launch-price.md` §3.3（`a = a.wrapping_add(0x6D2B79F5)` 等；所有中间量在 int32/u32 内封闭，无精度损失）。

### 3.14 JSON 数值序列化

- `JSON.stringify(x)` 对有限数使用与 `Number::toString(x)` **完全相同的数字文本**（含指数阈值），`-0` → `"0"`，`NaN`/`±Infinity` → `"null"`（实测）。
- `JSON.parse("-0")` 保留 `-0`；`JSON.parse` 数字按最近偶数舍入。
- 对拍工具 `scripts/rust-parity/compare.cjs` ↔ `rust/crates/richer-core/src/compare.rs`：安全整数精确，其余浮点 `abs/rel ≤ 1e-9`；`$jsNumber` 编码对象按结构逐位比较（`{"$jsNumber":"-0"}` ≠ `0`）。**非有限/负零/huge exponent 输出必须以 `$jsNumber` 编码入 fixture**（与 T1/T3 §13.0.1 统一）；不得依赖 serde_json 对 `f64` 的默认文本（`1.0` 输出 `"1.0"`、`NaN` 不能序列化）。

### 3.15 Locale / API 无关性

- 所有输出固定 `'.'` 小数点、无千分位、无本地化；指数标记恒小写 `e`；指数恒显式符号（`e+21` / `e-9`），指数数字无前导零（`e-9` 非 `e-09`）。
- 禁用 ICU、`toLocaleString`、区域化 `{:e}` 扩展与任何依赖环境变量的行为。Rust 侧不得使用 `format!("{:.n}")` / `Display` 的输出替代 §3.1/§3.6–3.8（§4）。

---

## 4. Rust 默认行为的高风险不一致点（实测对照）

以下均在 rustc 1.100.1（macOS）实测，格式与 Node 23.4.0 对照：

| 风险点 | JS 结果 | Rust 默认结果 | 结论 |
|---|---|---|---|
| 最短表示记法 | `String(1e-9)="1e-9"`、`String(1e-7)="1e-7"`、`String(1e21)="1e+21"` | `Display`: `1e-9→"0.000000001"`、`1e-7→"0.0000001"`、`1e21→"1000000000000000000000"`、`5.546e-9→"0.000000005546337995470633"` | ❌ 必须按 §3.1 重排；可用 `{:e}` 提取最短数字串再按 ES 规则格式化（实测 `{:e}` 数字串与 JS 最短数字串一致：`1.005e0`、`3.0000000000000004e-1`、`1.2345678901234566e-9`、`5e-324`） |
| `toFixed` 半偶 vs 半入 | `(0.5).toFixed(0)="1"`、`(2.5)→"3"`、`(-0.5)→"-1"`、`(1.25).toFixed(1)="1.3"`、`(0.125).toFixed(2)="0.13"` | `format!("{:.0}",0.5)="0"`、`2.5→"2"`、`-0.5→"-0"`、`1.25→"1.2"`、`0.125→"0.12"` | ❌ Rust 是 round-half-even；须按 §3.6 精确 bignum 算法 |
| 非半值巧合点 | `(1.005).toFixed(2)="1.00"`、`(2.675)→"2.67"`、`(123.456)\toFixed(2)="123.46"` | `1.00` / `2.67` / `123.46` 恰同 | 只测这些会**误以为** Rust `format!` 可用 |
| `toFixed` 大数 | `(1e21).toFixed(2)="1e+21"` | `format!("{:.2}",1e21)="1000000000000000000000.00"` | ❌ 须特殊分支 `|x|≥1e21 → number_to_string` |
| `Math.round` 负半 | `-0.5→-0`、`-1.5→-1`、`-2.5→-2` | `f64::round`: `-0.5→-1`、`-1.5→-2`、`-2.5→-3`（远离零） | ❌ 须 §3.9 自实现 |
| `Math.max/min` NaN | `Math.max(1,NaN)=NaN` | `1.0f64.max(NaN)=1.0` | ❌ 须显式 NaN 传播 |
| `Number(str)` | 剥首尾空白（含 U+00A0/U+FEFF/U+2028/U+2029），空串→0，`"0x10"→16`，`"Infinity"` 精确大小写 | `"".parse::<f64>()` 报错、不 trim、`"0x10"` 报错、接受 `"inf"`/`"NaN"`（大小写不敏感） | ❌ 须 §3.2 自实现解析器 |
| `parseFloat` | 前缀解析、无十六进制、`"12px"→12` | Rust `from_str` 要求整串合法、不支持前缀 | ❌ 自实现 |
| `parseInt` | radix 前缀/符号/截断、返回 f64 | Rust 无同名语义 | ❌ 自实现 |
| `toPrecision`/`toExponential` 检查顺序 | `NaN.toPrecision(0)="NaN"`（不抛）、`NaN.toFixed(-1)` 抛 RangeError | — | ⚠ 各方法检查序不同，见 §3.6–3.8 |
| `toExponential` 文本 | `"1.23e+3"`（`+` 号、小写 e、指数无零填充） | `format!("{:.2e}",1234.0)="1.23e3"`（无 `+`、指数无前导零） | ❌ 关键字面差异（少了 `+`） |
| `toExponential` 零 | `(-0).toExponential(2)="0.00e+0"` | `format!("{:.2e}",-0.0)="-0.00e0"` 带负号/无 `+` | ❌ |
| 超越函数 | V8 固定位模式 | std 委托系统 libm（平台相关；macOS 抽样点恰同） | ⚠ 必须纯 Rust 钉死 + 对拍 |
| `JSON.stringify(1.0)` | `"1"` | serde_json `1.0`（`f64` 序列化为 `"1.0"`） | ⚠ compare 解析为数值后相等；若对拍字符串文本须另处理 |
| `-0` JSON/编码 | `JSON.stringify(-0)="0"`；`$jsNumber` 表区分 | serde_json 序列化 `-0.0` 为 `-0.0` | 输出编码器统一转 `$jsNumber` 或按 compare 数值比较 |

---

## 5. Rust 实现建议（模块布局 / 算法 / 依赖评估）

### 5.1 模块布局

```
rust/crates/richer-core/src/jsnum/
  mod.rs               # 导出 §2 API + 语义文档注释 + 单测 re-export
  number_to_string.rs  # ES Number::toString（含 shortest-digit → ES 记法）
  string_to_number.rs  # Number(str) / ToNumber / ToString value 适配
  parse.rs             # parseFloat / parseInt
  to_fixed.rs          # toFixed（精确十进制展开 + 半入，bignum 辅助）
  to_precision.rs      # toPrecision / toExponential
  math.rs              # round/floor/ceil/trunc/abs/max/min + log/log2/log10/exp/pow/sqrt
  bitwise.rs           # to_int32/to_uint32/imul/shr_u（供 mulberry32 与通用位运算）
  bignum.rs            # 小型无符号大整数（或使用 num-bigint，见 §5.3）
  predicates.rs        # truthy / 比较 / SameValueZero / Number.isFinite 等
```

### 5.2 算法要点

1. **最短数字串**：不要自己写 Ryu/Grisu。两条路径均可（二选一，须单测/fuzz 锁定）：
   - A. 用 Rust 标准库 `format!("{:e}", x)` 取得最短往返数字串与指数（本机抽样与 V8 一致），自行解析成 `(sign, digits, exp)`，再按 §3.1 规则重排为 JS 文本。**只解析 `{:e}`，绝不直接输出 `Display`**。
   - B. 显式引入 `ryu`（或 `serde_json` 已间接使用的 `zmij`，先在 `Cargo.lock` 锁定版本/校验和，属确定性纯算法、无 locale/IO）获取最短数字串，再按 §3.1 重排。需评估依赖引入（workspace 决策）并记录在 Cargo.toml；更偏好 A（零新依赖），以 fuzz 对拍证明与 V8 逐位一致。
2. **`toFixed` / `toPrecision` / `toExponential` 精确十进制展开**：double = `m × 2^e`（`m` 53 位、`e ∈ [-1074, 971]`）。按 ES 规范做**精确有理数舍入**：
   - `toFixed(f)`：`N = round_half_up(m × 2^(e+f) × 5^f)`（`e+f ≥ 0` 为精确整数乘法；`<0` 时右移并比较余数，半入即余数 ≥ 除数一半 → 进一）；按 `f` 插小数点。
   - `toPrecision(p)` / `toExponential(f)`：先精确求 `e10 = floor(log10(|x|))`（用 10 的幂表精确比较，不能用 `log10` 的浮点结果定 e，防 `1e-7` 边界错位）；按 `p` 位量化（需大整数乘/除以 5 的幂），处理进位 `10^p`；按 ES 判定定点/指数并补零。
   - 规模：`|x| < 1e21` 且 f ≤ 100 时数值量级最多约 `10^121`，`toPrecision` 最大指数 308 + 100 ≈ 408 位十进制 → 约 1400 bit；建议 `bignum.rs` 实现多 limb `u64` 乘/移位/除法，或经评估引入纯 Rust `num-bigint`（确定性、无 locale；体积/许可确认）。**不得用 `f64` 乘方/`format!` 近似**。
3. **`Math.log` 等**：实现或引入 fdlibm 移植（与 V8 `ieee754` 同源）并逐位对拍；`sqrt` 直接 `f64::sqrt`。不要依赖系统 libm。
4. **`Math.round`**：按 §3.9 整数位操作或 `floor` + 比较；专门锁 `0.49999999999999994`、`-0.5`、`-1.5`、`-0`。
5. **`String → Number`**：手写状态机匹配 ECMAScript 文法 + 正确舍入（可复用 Rust 标准库 `parse::<f64>()` 做**已校验十进制段**的正确舍入——Rust 核心十进制→f64 解析是正确舍入且确定；但须先自行处理空白/前缀/Infinity/空串并拒绝 Rust 额外接受的 `inf`/`nan` 形式）。十六/二/八进制大整数：可用 `u128` 快速路径 + bignum 回退到正确舍入。
6. **`toString` 值适配**：为 `serde_json::Value` 衍生/映射提供 `JsValueLike`，区分 `Null`/`Missing(undefined)`/`Bool`/`Number`/`String`/`Array`/`Object`；`to_string_value` 对 undefined→"undefined"、null→"null"、bool→"true"/"false"、数组按 `,` 拼接、普通对象→"[object Object]"。**缺失键 ≠ null** 的语义保持与 T1/T3 一致。

### 5.3 依赖评估

| 候选 | 用途 | 确定性/许可 | 建议 |
|---|---|---|---|
| Rust std `{:e}` | 最短数字串提取 | 纯算法、跨平台一致（以 fuzz 验证） | **首选**，零新依赖 |
| `ryu` / `zmij` | 同上（直接 API） | 纯算法、无 locale；serde_json 已用 `zmij` | 备选；引入须评估版本锁定与 workspace 策略 |
| `libm`（fdlibm 移植） | `log/log2/log10/exp/pow` | 纯 Rust、无 std libm 差异；V8 同源算法 | 推荐（或内嵌同等实现），并以 fixture 位模式锁定 |
| `num-bigint` | 精确十进制展开 | 纯 Rust、确定性、Apache/MIT | 可接受，或自写最小 bignum（更好控面积） |
| ICU / `fluent` / locale crate | — | 不确定/超范围 | **禁止** |

---

## 6. Fixture 清单：`rust/fixtures/core/js-numeric.json`

### 6.1 Schema

沿用 T3 `core-pure-modules.md` §13.0 风格：

```json
{
  "schemaVersion": 1,
  "file": "rust/fixtures/core/js-numeric.json",
  "module": "core.jsnum",
  "jsModule": "(ECMAScript / Node 23.4.0)",
  "baselineCommit": "093732b3",
  "oracle": { "node": "v23.4.0", "v8": "12.9.202.28-node.11" },
  "fixtures": [
    {
      "id": "jsnum-str-001",
      "op": "number_to_string",
      "input": { "x": { "$jsNumber": "NaN" } },
      "expected": "NaN"
    },
    {
      "id": "jsnum-str-002",
      "op": "number_to_string",
      "input": { "x": { "$jsNumber": "-0" } },
      "expected": "0"
    },
    {
      "id": "jsnum-tofixed-001",
      "op": "to_fixed",
      "input": { "x": 1.005, "digits": 2 },
      "expected": "1.00"
    },
    {
      "id": "jsnum-tofixed-range-001",
      "op": "to_fixed",
      "input": { "x": { "$jsNumber": "NaN" }, "digits": -1 },
      "expected": { "$jsThrow": { "name": "RangeError", "message": "toFixed() digits argument must be between 0 and 100" } }
    }
  ]
}
```

- 数值输入用 **IEEE-754 big-endian hex 字符串** 还是 JSON 数字？建议：常规值用 JSON number（可读），特殊值用 `$jsNumber`，并**为所有浮点位级用例另加 `"x_hex":"3ff0147ae147ae14"` 字段**（loader 优先按 hex 精确还原 double，避免 JSON 十进制往返造成歧义；期望值比对按字符串逐位，数值按 `$jsNumber`/安全整数精确）。若录制器输出 `RangeError.message`，须实测 V8 文案并锁定（Node 23.4.0）。
- `op` 集合（Rust harness 同名分派）：
  `number_to_string`、`string_to_number`、`parse_float`、`parse_int`、`to_fixed`、`to_fixed_to_f64`、`to_precision`、`to_exponential`、`round`、`floor`、`ceil`、`trunc`、`abs`、`max`、`min`、`log`、`log2`、`log10`、`exp`、`pow`、`sqrt`、`number_is_finite`、`number_is_integer`、`number_is_nan`、`truthy`、`lt`、`le`、`gt`、`ge`、`to_int32`、`to_uint32`、`imul`、`shr_u`、`json_stringify_number`。
- 输出浮点对比：`log/exp/pow` 期望用 `x_bits`/`expected_bits` 或 `$jsNumber` 十进制 17 位？**位级必须逐位相等**：建议 expected 同时给 `expected`（JSON 数字用于 compare）与 `expected_hex`（big-endian bits，Rust 单测直接 `to_bits()` 断言）。`number_to_string`/`to_fixed` 等字符串结果按字符串精确比较。

### 6.2 必含用例组（全部由 Node 23.4.0 录制，含 §3 表中全部实测点）

| 组 / id 前缀 | 覆盖内容 |
|---|---|
| `jsnum_str_*` | §3.1 全表：`-0`、`0.1+0.2`、阈值 `1e-6`/`1e-7`、`1e20`/`1e21`、次正规 `5e-324`、`MAX_VALUE`、整数 21 位/22 位、`NaN`/`±Inf`；另加 2000 个随机位型 double（seed 固定、`u64 → f64` 含 subnormal/极大/极小数）逐位字符串 |
| `jsnum_str_to_num_*` | §3.2 全表 + 空白变体（`\u00a0`/`\ufeff`/`\u2028`/`\u2029` 接受；`\u200b`/`\u180e` 拒绝）+ `0x/0b/0o` + 正负号 + 溢出/下溢 + `-0` + bigint（若干） |
| `jsnum_parse_float_*` | §3.3 全表 + 截断 + `-0` + 对象/数字输入（toString 后解析） |
| `jsnum_parse_int_*` | §3.4 全表 + radix 边界 0/1/2/16/36/37/-1/2.9 + 符号+`0x` + 大数舍入 |
| `jsnum_pred_*` | `Number.isFinite` vs 全局 `isFinite`、`isInteger`、`isNaN`、`MAX_SAFE_INTEGER`、`EPSILON`；truthy 全集；`||`/`??` 返回原值（用多种值）；`Object.is`/SameValueZero/includes/indexOf |
| `jsnum_rel_*` | `NaN` 全比较、`null>=0`/`null==0`/`null==undefined`/`""==0`/`"10">9`/`"abc">0`/`undefined<1` |
| `jsnum_tofixed_*` | §3.6 全表 + digit 强制转换（`null`/`NaN`/`2.9`/`"2.9"`/`Infinity`）+ `NaN/Inf` 与越界次序（`NaN.toFixed(-1)` 抛）+ `-0`/`1e21`/`1e20`/`1e-7` 正负/`1000000000000000128`/`(0.1,20)`/`(4.496173469e-9,10/18)`/`(1.25,1)`/`(0.125,2)`/`(0.5,0)`/`(2.5,0)`/`(-0.5,0)`/`(1.005,2)`/`(2.675,2)` + 随机 500 个 double × digits {0,1,2,3,4,6,8,10,18,100} |
| `jsnum_toprec_*` | §3.7 全表 + `undefined` 默认 → ToString、`null` 抛、NaN/Inf 越界不抛、`0.000001234`/`1e-7`/`99.99`/`999.9`/`1e21`/`1e-9` + 随机 500 double × p {1,2,3,6,10,17,21,100} |
| `jsnum_toexp_*` | §3.8 全表 + digits 缺省/`0`/`1`/`2`/`4`/`null`/`NaN`/`2.9` + NaN/Inf 越界不抛 + 进位 `9.99`/`0.009999` + 随机 200 组 |
| `jsnum_round_*` | §3.9 全表 + 大量半边取值（`n+0.5`/`n-0.5`、2^52 附近、±1e-300、`-0`） |
| `jsnum_floor_*` | floor/ceil/trunc/abs 全表与 `-0` 位模式 |
| `jsnum_maxmin_*` | NaN 传播、空参、`±0`、字符串/null/undefined 强制转换（`Math.max(null,1)=1` 等） |
| `jsnum_math_*` | §3.12 表中全部位级锚 + 特殊值 + `pow` 特殊表 + `log2/log10/exp` 随机 500 点；断言 `to_bits()` 与 V8 相等 |
| `jsnum_bitwise_*` | §3.13 全部 + ToInt32 边界（`4294967296`、`2^31`、`-2^31-1`、`NaN`、`Infinity`、小数）+ `imul` 边界 + `>>>` shift 掩码（0/15/31/32/33/-1） |
| `jsnum_json_*` | `JSON.stringify(1.0)=1`、`-0→"0"`、`1e21`、`1e-7`、`NaN/Inf→null`；`JSON.parse("-0")` 保 `-0` |

### 6.3 差分 fuzz 要求（QA 执行）

- 生成器确定性（固定 PRNG，如 mulberry32 seed 写进 fixture 元数据）；跨 f64 位型采样：特殊值、2 的幂邻域、十进制 10 的幂邻域、随机 `u64` 位型（过滤 NaN 只用于字符串/解析；保留 NaN/Inf 给谓词/数学特殊值）。
- 对 `to_fixed`/`to_precision`/`to_exponential` 用随机 `(x, digits)` 对拍 JS oracle 与 Rust；任何 1 字符差异即失败。
- 对 `log/exp/pow` 抽样至少 1000 点，要求 `to_bits()` 全等；若 `libm` 在个别点与 V8 差 1 ulp，必须记录并裁定（不得放松 launch_price 的 loss 比较语义）。
- 严格对拍命令：`node scripts/rust-parity/compare.cjs --js out-js.json --rust out-rust.json`（字符串/结构逐位；`$jsNumber` 结构相等）。

---

## 7. 验收清单

1. `cargo test -p richer-core` 全绿、零警告；**零 DB、零网络、零 locale 依赖**。
2. `rust/fixtures/core/js-numeric.json` 全部 case PASS；字符串类结果逐字符相等（含 `RangeError` 文案若录入）。
3. §3 每个实测锚（尤其 `(1.005).toFixed(2)="1.00"`、`(2.675)="2.67"`、`(1.25).toFixed(1)="1.3"`、`(0.5).toFixed(0)="1"`、`(-0).toFixed(2)="0.00"`、`(1e21).toFixed(2)="1e+21"`、`String(1e-7)="1e-7"`、`String(1e20)="100000000000000000000"`、`String(1e21)="1e+21"`、`String(-0)="0"`、`Math.round(-0.5)` 为 `-0`、`Math.round(-1.5)=-1`、`Math.max(1,NaN)=NaN`）在 Rust 单测中以 `to_bits()`/字符串字面量硬断言。
4. `to_fixed_to_f64` 与 `parse_float(number_to_string/to_fixed(...))` 组合对拍；FA 三个主使用点（`tradesPerSecSinceLaunch` 4 位、`freshWalletHoldPct` 2 位、`buyCountRatioPct` 2 位）的边界值精确相等。
5. `js_log` 与 V8 位模式逐位一致（含 launch-price 种子样本 `Math.log(5.5e-9)` 等）；`mulberry32` 位运算 helper 在 `launch-price.json` 中联动验证。
6. `{:.e}` / `Display` 未被任何生产路径直接用于对外数字文本（源码审查/单测 grep 锁）。
7. 输出编码：`-0`/`NaN`/`±Inf` 经 `$jsNumber` 编码器可往返；compare 对编码对象按结构判等。
8. 文档同步：实现中若发现新 V8/Node 版本差异，记入 `divergence.json` 与 §8。

---

## 8. OPEN-QUESTIONS

| # | 问题 | 现状事实 | 建议 |
|---|---|---|---|
| Q1 | `Math.log/exp/pow` 的位级实现选择 | ES 规范允许多种近似；V8 固定实现；Rust std 在 macOS 抽样与 V8 一致但依赖系统 libm | Lead 裁定：优先纯 Rust fdlibm/V8 移植（`libm` 或内嵌）并加位级 fixture；若引入 `libm` crate 需登记依赖评估 |
| Q2 | 精确十进制展开使用自写 bignum 还是 `num-bigint` | 需要最多 ~1400 bit 整数运算；workspace 现用 `rust_decimal`（128 bit）不够 | 建议先评估（体积/许可/构建时间）；两种都可确定，纯自写面积小但需充分 fuzz |
| Q3 | 最短数字串路径 A（解析 `{:e}`）还是 B（`ryu`/`zmij`） | A 零新依赖，实测抽样一致；B 有直接 API | 默认 A + fuzz；若发现 `{:e}` 任何差异（含 NaN/Inf/慢路径）切 B |
| Q4 | `JsValueLike` 的覆盖面（数组/对象 ToPrimitive） | 现役业务数字字段基本为 number/string/null/undefined；`Number([5])` 等仅泛用语义 | M1 先实现标量（num/str/bool/null/undefined）；数组/对象由上层适配器在需要时显式转换并标 `jsOnly`；不实现完整 JS 对象系统 |
| Q5 | `toFixed/toPrecision/toExponential` 的 `RangeError.message` | Node 23.4.0 文案随参数变化（`toFixed()` digits argument must be between 0 and 100 等） | fixture 若要锁文案，须在录制时逐条采集；Rust `JsRangeError` 可携带同文案；或按 T1 `$jsThrow` 约定登记 |
| Q6 | 非有限/负零的 compare 语义 | `compare.cjs` 原生数字对 NaN 不等；T1/T3 用 `$jsNumber` 编码 | 沿用 T1/T3 编码协议；fixture loader 解码、compare 按结构比较，不修改 compare 实现 |
| Q7 | `Number.prototype.toString(radix)` | 现役零引用 | 不实现；如未来需要另立任务 |

---

## 9. 关联文件（绝对路径）

- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`（§3.3、§4 拓扑序 1、§4.1）
- 上游/下游 spec：
  - `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/launch-price.md`（本模块的强消费者）
  - `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`（§7.3 数值语义、§12 Q14）
  - `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/core-pure-modules.md`（§13 特殊值编码/compare 契约）
  - `/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-strategy/condition-evaluator.md`（§3.2 编码、§1.5.1 Node 基线）
- 目标 JS 语义参照：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/cheat-state-builder.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/buy-point-state-builder.js`
- 测试锚：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_launch_price_p0.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_fa_backtest_speedups.cjs`（C 段）、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_current_vs_launch_factor.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_fourmeme_fa_factors.cjs`
- Rust 侧待建：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/jsnum/`、`/Users/nobody1/Desktop/Codes/richer-js/rust/fixtures/core/js-numeric.json`
