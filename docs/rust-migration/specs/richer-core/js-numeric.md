# M1-CORE 叶子规格：`richer-core::jsnum`（ECMAScript 数值语义）

- 任务：rm-js-archaeologist（M1-CORE-LEAVES 前置叶子）；**本版已按 QA 预审报告 `docs/rust-migration/gates/qa-m1-spec-review-core-leaves.md` §1 逐条修正**
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；Node `v23.4.0` / V8 `12.9.202.28-node.11`；rustc `1.100.1`
- 目标 crate：**`richer-core`**（全 workspace 唯一 JS 数值语义权威实现）
- 对应台账：`docs/rust-migration/ledger.json` → `core.jsnum`（M1，`js: []`）
- 对应 fixture（已录制）：**`rust/fixtures/core/js-numeric.json`**（**6008 例**，§6 对齐；QA 补录后现状）
- fixture 编码器：`scripts/rust-parity/core-fixture-codec.cjs`（当前不支持 `$jsBigInt`，需集成层扩展，§6.1 给出精确协议）

> **核心纪律**
> 1. JS 数值语义是业务语义的一部分：`fitFlapP0Bnb` 种子/P0 缓存指纹依赖 `String(x)`，`toFixed` 舍入依赖精确十进制展开，`currentVsLaunchPct` 边界依赖舍入结果。
> 2. **`format!("{:e}")` / `Display` 禁止用于对外 JS 数值字符串**：QA 实测其最短数字串在 tie 上 ≠ V8（§3.1.1、§5.2）。
> 3. **不得默认依赖 Rust std/libm 的超越函数**：QA 实测 `ln/exp/pow` 与 V8 差异显著（§3.12、§5.4），须通过 100k+ 点位级对拍硬闸门。

---

## 1. 范围与权威实现

### 1.1 消费者（基线 093732b3）

| 消费者 | 用到的语义 |
|---|---|
| `src/market-analysis/launch-price.js` | `String(price_bnb)`/`String(token_amount)` 种子；`Math.log`；`Math.imul`/位运算；`Number(x)`、关系比较、`!= null`/`===` |
| `src/services/FourMemeFactorAggregator.js` | `parseFloat(x.toFixed(n))`（单文件 `parseFloat(` 184 处、`toFixed(` 212 处、`parseFloat(...toFixed...)` 形态约 181 处）；`Math.round/floor/ceil/max/min/abs/sqrt/log`；`tokenAmount.toPrecision(10)`；`Number()`/`Number.isFinite`/`Number.isInteger`；`String`/模板串/`+` 拼接 |
| `src/market-analysis/cheat-state-builder.js`、`buy-point-state-builder.js`（M3） | `toFixed(1..4)`、`toExponential(1/2)`（state 文本/摘要进入 Jev prompt 与对拍） |
| `src/market-analysis/cheat-snapshot.js`、`tpa-conviction.js`（M3） | `Math.log/exp/sqrt/log2`、`**`、`Math.round`、`toFixed` |
| `src/strategies/ConditionEvaluator.js`（T1） | `Number()` 字面量、`Number.isFinite`、NaN 比较 |
| collectors（M4） | `Number(ethers.formatEther(...))`、`Math.pow`、`parseInt`/`Math.round` |

### 1.2 权威实现与 `richer-core::js` 的关系

- **`richer-core::jsnum` 为唯一权威实现**；现有 WIP `rust/crates/richer-core/src/js.rs`（由 T3 产出、已被 `block_clock` 等模块使用）**必须改为对 `jsnum` 的薄 re-export / 别名**，禁止双轨漂移。
- 历史 WIP `js.rs` 曾有三处缺陷（QA 预审定位、QA 验证报告 §3 已确认消除；保留作防回归验收项；下列行号为修订前实测，当前实现行号已变动）：
  1. `js_number_to_string` 内 `let sci = format!("{:e}", ax);`（当前 `js.rs` L313）→ tie 数字与 V8 不同（§3.1.1），改用 §5.2 方案；
  2. `fn is_js_ws(c: char)`（当前 `js.rs` L62）用 `c.is_whitespace() || c == '\u{FEFF}'` → 额外接受 U+0085（JS 拒绝），改用 §3.2.1 显式表；
  3. `parse_radix`（当前 `js.rs` L157）用 `acc = acc * base + d` f64 逐位累加 → 大进制串与 JS 正确舍入不同（§3.2.3），改用精确大整数 + 一次正确舍入。
- 现有 `js::*` 调用点（`block_clock`/`platforms` 等 T3 模块）保持函数名可用（re-export），行为随 `jsnum` 修正。

### 1.3 非目标

- 不实现 `Intl.*`、`toLocaleString`、区域化/千分位；不实现 `Number.prototype.toString(radix)`（基线零引用）；不实现完整 JS 对象原型/原型链（普通对象 ToPrimitive 只按 §2.2 规则）。

---

## 2. 统一值模型、公开 API 与参数契约

### 2.1 `JsValue`（与 T1 `condition-evaluator.md` §3.2 / T3 `core-pure-modules.md` §13.0.1 统一）

```rust
pub enum JsValue {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    Str(String),
    BigInt(String),                 // 有符号十进制整数串（$jsBigInt）；显式 Number(BigInt) 按 §3.2.4，隐式 ToNumber 抛 TypeError（§2.2/§3.5.5）
    Array(Vec<JsValue>),
    Object(Vec<(String, JsValue)>), // 普通对象（键值保序；用于 ToString → "[object Object]"，ToNumber → NaN）
}
```

> 本 spec 不再使用自造名 `JsValueLike`；T1/T3/Rust harness 共用上述 `JsValue`。`Map`/`Set` 不参与 jsnum 运算（fixture 未涉及）。

`JsValue` 转换规则（与 fixture 对齐）：
- **ToBoolean（`truthy`）**：`Undefined/Null/Number(±0/NaN)/Str("")/BigInt("0")` 为 false；其它 BigInt（含 `-0` 不存在，负数/非零）true；`Array`/`Object` 恒 true。
- **ToString（`to_string_value`）**：Undefined→`"undefined"`；Null→`"null"`；Bool→`"true"`/`"false"`；Number→`number_to_string`；Str 原样；BigInt→十进制串（`String(1n)="1"`、`String(-10n)="-10"`）；Array→按 `,` join（元素 null/undefined 输出空串，嵌套数组递归，普通对象元素 `"[object Object]"`，示例 `[]→""`、`[1,2]→"1,2"`、`[null,undefined]→","`、`[5]→"5"`）；普通 Object→`"[object Object]"`。
- **显式 `Number(v)` / `to_number_value(v)`**：Undefined→NaN；Null→+0；Bool→1/0；Number 原值；Str→`string_to_number`；**BigInt→§3.2.4（`Number(BigInt)` 最近偶数舍入，合法不抛）**；Array→先 ToString 再 `string_to_number`（`[]→0`、`[5]→5`、`[1,2]→NaN`、`[null]→0`；fixture 将这些标 `jsOnly`，仍提供 Value 路径测试）；普通 Object→NaN。
- **抽象 ToNumber（隐式数值上下文，`to_number_implicit(v) -> Result<f64, JsTypeError>`）**：与显式 `Number(v)` 唯一关键差异——**BigInt 原语抛 `TypeError("Cannot convert a BigInt value to a number")`**（不转 Number）；其余同显式路径（String/Array/Object/Null/Bool/Undefined）。用于全局 `isFinite/isNaN`、`Math.*`（`max/min/round/floor/ceil/trunc/abs/log/log2/log10/exp/pow/sqrt`）、`toFixed/toPrecision/toExponential` 的 digits 参数、`parseInt` 的 radix、`to_integer_or_infinity`、一元 `+` 等（详见 §3.5.5）。
- **算术混合 BigInt 与其它类型**：`+ - * / % **` 在一边 BigInt、另一边 Number/Boolean/Null/Undefined/String（非字符串 `+` 拼接）时抛 `TypeError("Cannot mix BigInt and other types, use explicit conversions")`；`+` 与 String 时若任一侧 String 则字符串拼接（`1n + "1" === "11"`、`"a" + 1n === "a1"`）；`1n - "1"` / `1n * "1"` 抛混合错误；`1n + 1n === 2n`；`-1n === -(1n)`（BigInt 取负合法）；一元 `+1n` 走 ToNumber 抛 `"Cannot convert a BigInt value to a number"`（§3.5.5）。
- **属性读取**（用于 `fitFlapP0Bnb` 等）：`v.key`；`Null`/`Undefined` 读取抛 TypeError（§launch-price）；`Str` 数字键取字符；其余原始值读取得 `Undefined`（普通 JS boxed 但无自有键）；`Object` 查键缺失→`Undefined`。

### 2.2 导出 API（`richer_core::jsnum`）

```rust
// 错误类型（Node 23.4.0 逐字文案）
pub struct JsTypeError { pub message: &'static str }
pub const BIGINT_TO_NUMBER_MSG: &str = "Cannot convert a BigInt value to a number";
pub const BIGINT_MIX_MSG: &str = "Cannot mix BigInt and other types, use explicit conversions";
pub enum JsNumberError { TypeError { message: &'static str }, RangeError { message: &'static str } }
// Rust harness 编码：Err → {"$jsThrow":{"name":"TypeError"|"RangeError","message":...}}（fixture 期望逐字比较）

// 字符串化 / 解析
pub fn number_to_string(x: f64) -> String;                       // §3.1
pub fn string_to_number(s: &str) -> f64;                         // §3.2（Number(str)）
pub fn to_number_value(v: &JsValue) -> f64;                      // 显式 Number(v)（§2.1/§3.2；BigInt 合法）
pub fn to_number_implicit(v: &JsValue) -> Result<f64, JsTypeError>; // 抽象 ToNumber；BigInt→Err(BIGINT_TO_NUMBER_MSG)（§3.5.5）
pub fn to_string_value(v: &JsValue) -> String;                   // String(v) / + 拼接（§2.1/§3.1）
pub fn parse_float_value(v: &JsValue) -> f64;                    // parseFloat(v)（先 ToString；BigInt→十进制串合法）
pub fn parse_float(s: &str) -> f64;                              // parseFloat(str)（§3.3）
pub fn parse_int_value(v: &JsValue, radix: Option<&JsValue>) -> Result<f64, JsTypeError>; // parseInt(s, radix?)（§3.4；radix BigInt 抛 TypeError）
pub fn parse_int(s: &str, radix: Option<f64>) -> f64;            // 已按 ToString/ToInt32 归一后的字符串版（radix 已是 JS number）
pub fn to_integer_or_infinity(v: &JsValue) -> Result<f64, JsTypeError>; // ToIntegerOrInfinity；BigInt→Err(BIGINT_TO_NUMBER_MSG)
pub fn string_to_bigint(s: &str) -> Option<JsBigInt>;            // ES StringToBigInt（§3.5.5；非法→None）

// 定点 / 有效数字 / 科学计数（参数是 JS 参数值，不是 Option<f64>！）
pub fn to_fixed(x: f64, digits: Option<&JsValue>) -> Result<String, JsNumberError>;       // None≡undefined/缺省
pub fn to_fixed_to_f64(x: f64, digits: Option<&JsValue>) -> Result<f64, JsNumberError>;   // parseFloat(toFixed)
pub fn to_precision(x: f64, precision: Option<&JsValue>) -> Result<String, JsNumberError>;
pub fn to_exponential(x: f64, fraction_digits: Option<&JsValue>) -> Result<String, JsNumberError>;

// 取整 / 极值（typed f64 入口；Value 入口或适配层必须先 to_number_implicit，BigInt→TypeError）
pub fn round(x: f64) -> f64;      // Math.round
pub fn floor(x: f64) -> f64;      // Math.floor
pub fn ceil(x: f64) -> f64;       // Math.ceil
pub fn trunc(x: f64) -> f64;      // Math.trunc
pub fn abs(x: f64) -> f64;        // Math.abs
pub fn max(args: &[JsValue]) -> Result<f64, JsTypeError>;  // Math.max(...args)（to_number_implicit；空→-Inf；NaN 传播；BigInt→Err）
pub fn min(args: &[JsValue]) -> Result<f64, JsTypeError>;  // Math.min(...args)

// 超越函数（V8 位模式；§3.12 硬闸门；禁止 std/libm 直接默认；typed f64 入口）
pub fn log(x: f64) -> f64;
pub fn log2(x: f64) -> f64;
pub fn log10(x: f64) -> f64;
pub fn exp(x: f64) -> f64;
pub fn pow(x: f64, y: f64) -> f64;
pub fn sqrt(x: f64) -> f64;

// 谓词 / 真值 / 比较 / 逻辑（全部对齐 fixture op）
pub fn number_is_finite_value(v: &JsValue) -> bool;   // Number.isFinite（不强制转换；BigInt→false）
pub fn global_is_finite_value(v: &JsValue) -> Result<bool, JsTypeError>; // 全局 isFinite（to_number_implicit；BigInt→Err）
pub fn number_is_nan_value(v: &JsValue) -> bool;      // Number.isNaN（不强制转换；BigInt→false）
pub fn global_is_nan_value(v: &JsValue) -> Result<bool, JsTypeError>;    // 全局 isNaN（to_number_implicit；BigInt→Err）
pub fn number_is_integer_value(v: &JsValue) -> bool;  // Number.isInteger（仅 Number；BigInt→false）
pub fn truthy(v: &JsValue) -> bool;
pub fn strict_equal(a: &JsValue, b: &JsValue) -> bool; // ===
pub fn loose_equal(a: &JsValue, b: &JsValue) -> bool;  // ==（BigInt 规则 §3.5.5）
pub fn object_is(a: &JsValue, b: &JsValue) -> bool;    // Object.is
pub fn same_value_zero(a: &JsValue, b: &JsValue) -> bool; // Map/Set/includes 键语义
pub fn array_includes(arr: &[JsValue], v: &JsValue) -> bool; // SameValueZero
pub fn array_index_of(arr: &[JsValue], v: &JsValue) -> i64;  // ===；未找到 -1
pub fn logical_or(a: &JsValue, b: &JsValue) -> JsValue;     // 返回原操作数
pub fn logical_and(a: &JsValue, b: &JsValue) -> JsValue;
pub fn nullish_coalesce(a: &JsValue, b: &JsValue) -> JsValue;
pub fn lt/le/gt/ge(a: &JsValue, b: &JsValue) -> bool;        // §3.5 / §3.5.5（BigInt 规则；不抛）

// 32 位位运算
pub fn to_int32(x: f64) -> i32;
pub fn to_uint32(x: f64) -> u32;
pub fn imul(a: f64, b: f64) -> i32;      // Math.imul（ToUint32 双方，低 32 位有符号）
pub fn shr_u(a: f64, shift: f64) -> u32; // (a >>> (shift & 31))

// JSON 数值
pub fn json_stringify_number(x: f64) -> String; // 有限用 number_to_string，-0→"0"，非有限→"null"
pub fn json_parse_number(s: &str) -> Result<f64, JsSyntaxError>; // 数字/±0/±Infinity 溢出；非法→SyntaxError 文案

pub const NUMBER_CONSTANTS: ...; // MAX_SAFE_INTEGER/MIN_SAFE_INTEGER/EPSILON/MAX_VALUE/MIN_VALUE/INFINITIES/NaN/PI/E
```

**参数契约（QA B4 修正）**：
- `digits` / `precision` / `fractionDigits` 用 `Option<&JsValue>`：`None` 表示参数**缺省或显式 `undefined`**（JS 对两者语义相同）；`Some(Null)` 表示显式 `null`；`Some(Number/Str/Bool/Array/Object/BigInt)` 表示对应 JS 值。**禁止**用 `Option<f64>`（无法区分 `toPrecision()`/`toPrecision(undefined)` 的默认分支与 `toPrecision(null)`→0→RangeError，也无法表达 `"2.9"`、`[2]`、`true`、`false`、`"abc"`）。
- `to_integer_or_infinity(v)` 语义：先 **抽象 ToNumber**（`to_number_implicit`：Null→+0；Undefined→NaN；Bool→1/0；Str→string_to_number；**BigInt→`TypeError("Cannot convert a BigInt value to a number")`**；Array→ToString 后 ;Object→NaN）；`NaN`/`±0` → `+0.0`；`±Infinity` → `±Infinity`；其余向零截断（`2.9→2`、`-0.5→-0.0` 视为 0 整数值）。`toFixed/fractionDigits` 的越界判定用结果 `f.is_finite()` + `0.0 <= f <= 100.0`（`Infinity` → RangeError）；`toPrecision` 用 `p < 1 || p > 100` 且非有限→RangeError，但顺序见 §3.7。BigInt 参数在 ToIntegerOrInfinity 处即抛 `JsNumberError::TypeError`（先于 RangeError/NaN 分支，§3.6–3.8）。
- Bitwise 的 `shift`：JS `>>>` 右侧取 `ToUint32(shift) & 31`（负数/大数按模 32）；`imul` 返回有符号 int32（Rust `i32`）。
- `number_constants` 值（fixture `jsnum-const-0001`）：`MAX_SAFE_INTEGER=9007199254740991`、`MIN_SAFE_INTEGER=-9007199254740991`、`EPSILON=2.220446049250313e-16`（bits `3cb0000000000000`）、`MAX_VALUE=1.7976931348623157e308`（`7fefffffffffffff`）、`MIN_VALUE=5e-324`（`0000000000000001`）、`±Infinity`、`NaN`、`PI`（`400921fb54442d18`）、`E`（`4005bf0a8b145769`）。

---

## 3. 精确规则与实测锚（Node v23.4.0）

### 3.1 `Number → String`（`number_to_string` / `String(x)` / 模板串 / `+` 拼接 / `to_string_value` 数字分支）

#### 3.1.1 规则与 tie-even（QA B1 修正）

1. `NaN`→`"NaN"`；`+0`/`-0`→`"0"`；`±Infinity`→`"Infinity"`/`"-Infinity"`。
2. 负有限数取绝对值、前置 `"-"`。
3. 正有限非零数：取**最短十进制数字串 `s`**（`k=s.len()`，无前导/尾随零）与位置 `n`，使 `value = s × 10^(n-k)`，`k` 最小；并列候选取最接近真值者，仍并列取**末位偶数**。格式（ES 阈值）：
   - `k ≤ n ≤ 21`：`s` + `(n-k)` 个 `'0'`
   - `0 < n ≤ 21`（且 `n < k`）：`s[..n] + "." + s[n..]`
   - `-6 < n ≤ 0`：`"0." + (-n) 个 '0' + s`
   - 其余：`k==1` → `s + "e" + 符号 + |n-1|`；`k>1` → `s[0] + "." + s[1..] + "e" + 符号 + |n-1|`；指数非负写 `"+"`、负写 `"-"`、无前导零。

**⚠ 禁止 `format!("{:e}", x)` / `format!("{}", x)`（Rust `flt2dec`）作为最短数字串**：
- 实测反例（QA §0.3-1，本机复算）：V8 在 `n+0.25` 类 tie 选末位偶数，Rust `{:e}`/`Display` 选奇数：
  - bits `4311a9745977b851` = `1242847946599956.25`：V8 `String="1242847946599956.2"`；Rust `{:e}`=`1.2428479465999563e15`（Display 同 `...563`）；zmij 1.0.23=`1242847946599956.2` ✅。
  - bits `42b9639a44af5290` = `27915580649298.5625`：V8 `"27915580649298.562"`；Rust `...563e13`；zmij=`"27915580649298.562"` ✅。
  - bits `42d6eaac64f9c128` ≈ `100788681828100.625`：V8 `"100788681828100.62"`；Rust `1.0078868182810063e14`；zmij=`"100788681828100.62"` ✅。
  - 注：同一 double 的 `toPrecision(17)` 分别是 `...563`/`...563`/`...63`，**不是** `String()` 文本；fixture 的字符串期望一律取 V8 `String(x)`，不得用 `toPrecision(17)` 冒充。
- 规模实测（QA）：随机有限非零 double 29,996 个中 7 个差异（0.023%）；`token_amount` 量级 ~1e14 的 50,000 个样本中 **1,550 个差异（3.1%）**；flap 价格量级 `1e-9..1e-7` 的 20,000 个样本恰 0 差异（所以现有 B1/B2/35-tick 锚未暴露问题，但任意 token_amount 可命中）。**一旦 seed/指纹命中 tie，P₀ 会完全不同（非 ±1ulp）**，见 `launch-price.md`。
- 可行方案（已本地验证方向）：`zmij 1.0.23`（已在 `rust/Cargo.lock`，由 `serde_json` 间接依赖；MIT；纯 Rust Schubfach 移植）在 49,983 个随机 double 上与 V8 数字串 0 差异且 4 个 tie 反例全对；但记号阈值/格式与 JS 不同（§5.2），必须解析后按 §3.1.1 重排。**硬闸门：≥100,000 个随机/定向 double（含 tie、1e14 量级、subnormal、10 的幂邻域）逐位字符串对拍全等**（§6.4）。

#### 3.1.2 实测表（部分；全量以 fixture `number_to_string` 590 例为准）

| 输入（bits/值） | V8 `String(x)` |
|---|---|
| `0` / `-0` | `"0"` |
| `0.1+0.2` | `"0.30000000000000004"` |
| `1/3` | `"0.3333333333333333"` |
| `1e-5` | `"0.00001"` |
| `1e-6` | `"0.000001"` |
| `1e-7` / `1.5e-7` | `"1e-7"` / `"1.5e-7"` |
| `5.546337995470633e-9` | `"5.546337995470633e-9"`（注意不是 `...6326e-9`） |
| `4.496173469e-9` | `"4.496173469e-9"` |
| `3.1888e-10` | `"3.1888e-10"` |
| `5e-324` | `"5e-324"` |
| `2.2250738585072014e-308` | `"2.2250738585072014e-308"` |
| `1.7976931348623157e308` | `"1.7976931348623157e+308"` |
| `1e20` / `1e21` | `"100000000000000000000"` / `"1e+21"` |
| `999999999999999900000` | `"999999999999999900000"` |
| `123456789012345680000` | `"123456789012345680000"` |
| `12345678901234568` | `"12345678901234568"` |
| `1.005` / `2.675` | `"1.005"` / `"2.675"` |
| `1.2345678901234566e-9` | `"1.2345678901234566e-9"` |
| `5.726635762198851e-9` | `"5.726635762198851e-9"` |
| `17566378.978682518` | `"17566378.978682518"` |
| `9007199254740991` | `"9007199254740991"` |
| `NaN`/`±Infinity` | `"NaN"`/`"Infinity"`/`"-Infinity"` |
| tie `4311a9745977b851` | `"1242847946599956.2"` |
| tie `42b9639a44af5290` | `"27915580649298.562"` |
| tie `42d6eaac64f9c128` | `"100788681828100.62"` |

字符串拼接（`+` / 模板串）：`undefined→"undefined"`、`null→"null"`、`true/false`、数组 `[1,2]→"1,2"`、`[null,undefined]→","`、普通对象→`"[object Object]"`（见 `to_string_value` 18 例）。

### 3.2 `String → Number`（`string_to_number` / `Number(str)` / `to_number_value`）

#### 3.2.1 JS 空白集（精确列举；QA B4 修正）

`Number(str)`、`parseFloat`、`parseInt` 开头剥离的字符集**完全一致**，为 ECMA-262 `WhiteSpace ∪ LineTerminator`：

| 类别 | 码点 |
|---|---|
| TAB/LF/VT/FF/CR/SPACE | `U+0009 U+000A U+000B U+000C U+000D U+0020` |
| NBSP/ZWNBSP | `U+00A0 U+FEFF` |
| 其它 Zs | `U+1680 U+2000 U+2001 U+2002 U+2003 U+2004 U+2005 U+2006 U+2007 U+2008 U+2009 U+200A U+202F U+205F U+3000` |
| 行分隔/段分隔 | `U+2028 U+2029` |

**明确排除**（不得视为空白）：`U+0085`（NEL——Rust `char::is_whitespace()` 为 true 但 JS 拒绝）、`U+180E`、`U+200B`、`U+001C–U+001F`、`U+00AD` 等。
- 反例（frozen）：`Number("\u00851")`、`parseFloat("\u00851")`、`parseInt("\u00851")` 均为 `NaN`（实测）；`Number("\uFEFF2")=2`、`Number("\u00A01\u00A0")=1`、`Number("\u20283\u2029")=3`、`Number("\u30001\u3000")=1`、`Number("\u200B1")=NaN`、`Number("\u180E1")=NaN`、`Number("\u000B1\u000C")=1`（fixture 均已录且 6008 例已含 U+0085/U+180E/U+200B/U+001C–1F 全码点组 `string_to_number-ws`/`parse_float-ws`/`parse_int-ws`，QA 补录）。
- 实现必须是**显式码点表**（`matches!(c, '\u{0009}' | ...)`），不得用 `char::is_whitespace()` / `str::trim()`（均含 U+0085 且 Rust trim 不含 U+FEFF 等差异）。WIP `js.rs::is_js_ws` 必须按此修。

#### 3.2.2 `Number(str)` 文法

1. 剥上述空白；空串/纯空白 → `+0`。
2. `"Infinity"`/`"+Infinity"`/`"-Infinity"`（精确大小写）→ ±Infinity；`"infinity"`/`"INFINITY"` → NaN。
3. 无符号进制前缀（**前缀前不得有符号**）：`0x/0X`、`0b/0B`、`0o/0O`；前导/trailing 空白允许；无小数点/指数/下划线/符号；非法数字→NaN（`0b2`、`0x`、`0b`、`0o8`、`0x-1`、`0x1p3` 均 NaN）。
4. 十进制：`[+-]? (digits [. digits?]? | . digits) ([eE] [+-]? digits)?`；`1.`/`+.5`/`-.5` 合法；`"."`、`"+"`、`"1e"`、`"1e+"`、`"1_000"`、`"1,000"`、`"12px"`、`"1 2"`、`"- 1"`、`"--1"` → NaN。
5. 十进制结果**正确舍入**（round-to-nearest ties-even）；溢出→`±Infinity`（`1e309`、`1.7976931348623159e308`）；下溢→`±0`（`1e-400`→0、`-1e-400`→-0、`1e-324`→0、`5e-324`→最小次正规）；`"-0"`/`"-0.0"`/`"-0.0e5"`→`-0`；超长十进制串（>1000 位、`123456789012345678901234567890.123456789`）也须正确舍入（可用 Rust 核心十进制解析器 `parse::<f64>()` 对**已通过文法校验的规范化串**；Rust 核心解析是正确舍入且跨平台确定）。

#### 3.2.3 大进制串与十进制大整数：禁止 f64 逐位累加（QA B4）

- 实测反例（QA §0.3-4，本机复算）：`Number("0x3e1766e34ad651b9d890ca7")` = `1.2010226110599547e+27`（bits **`458f0bb371a56b29`**）；f64 逐位累加 `acc=acc*16+d` 得 `1.2010226110599546e+27`（bits `...b28`，1 ulp 错）。200,000 条 17–41 位随机 hex 串中 **20,477 条不同（10.2%）**；随机二进制串 **47,463/200,000 不同（23.7%）**。fixture 现有 `0x1ffffffffffffffffffffffff`、`0b111...`（53 个 1）、`0o777...`、`0x10000000000000000`、`0xffffffffffffffff`、`0xdeadbeef` 等例；QA 补录后 6008 例已含 `string_to_number-bigradix` 9 例（含 `0x3e1766e34ad651b9d890ca7`）与 `string_to_number-bigradix-fuzz` 300 例（hex/bin/oct 各 100）。
- 算法（不是 f64 累加）：
  1. 按进制验证数字字符并解析为**精确无符号大整数**（极限长度：先估算 bit 长度；十进制/十六进制串可能数百位；可用多 limb u64 或 `num-bigint`，或对明显超大串短路判定 `Infinity`——但边界值必须精确）；
  2. 零 → `+0`；
  3. 求 `bit_len = b`；
  4. 若值 ≥ `2^1024 - 2^970`（溢出舍入阈值：max finite `= 2^1024 - 2^971`，半个 ulp `= 2^970`，tie 舍入到偶数 `2^1024` → Infinity）→ `+Infinity`；
  5. `b ≤ 53`：精确转 u64 → f64（精确）；
  6. `b > 53`：右移 `s=b-53` 位：保留高 53 位 `q`、余数 `r`；比较 `r` 与 `2^(s-1)`：`r > half` 或（`r == half` 且 `q` 为奇）→ `q += 1`；若 `q == 2^53` 则 `q >>= 1; s += 1`；随后 `(q as f64) * 2.0^s`（`2^s` 为精确幂；乘后若溢出→Infinity，注意 `2^1024` → Infinity）；
  7. 符号位：`Number` 进制前缀无符号（无符号位）；`BigInt` / `parseInt` 走各自带符号规则。
- `parse_int` 的大十进制整数同样走第 1/3–7 步（带符号），不得 `acc = acc*10 + d`（fixture `"123456789012345678901234567890"` → `1.2345678901234568e+29`、`"-9007199254740993"` → `-9007199254740992`）。

#### 3.2.4 BigInt 输入（`$jsBigInt`）→ Number

- 输入编码：`{"$jsBigInt":"<十进制整数>"}`（正则 `^-?\d+$`；可含 `-`，无 `+`/空白/下划线；`core-fixture-codec` 统一 encode/decode/validateEncoded，输入解码为 JS BigInt / Rust `JsValue::BigInt`）。当前 fixture `to_number_value` 36 例中含 10 个 BigInt 例（`jsnum-tonum-0024..0032`）与 `truthy`/`strict_equal` 等。
- **显式 `Number(bigint)` / `to_number_value`** = 精确整数→f64 **最近偶数**舍入（与 §3.2.3 第 3–7 步同）：实测
  - `Number(14100000000000000000n) = 14100000000000000000`（bits `43e875a86970a040`）
  - `Number(14100000000000000001n)` 同 `14100000000000000000`（bits `43e875a86970a040`）
  - `Number(9007199254740993n) = 9007199254740992`（`4340000000000000`）
  - `Number(10n ** 400n) = Infinity`（`7ff0000000000000`）；`-(10n**400n)` → `-Infinity`
  - `Number(-1n)=-1`、`Number(0n)=0`
- **隐式抽象 ToNumber**（`to_number_implicit`）遇 BigInt **抛 `TypeError("Cannot convert a BigInt value to a number")`**，不是转 Number（§3.5.5、§6.3 待补录）。`String(BigInt)`/`parseFloat(BigInt)`/`parseInt(BigInt)` 走 ToString 合法。
- `$jsBigInt` 也参与 `truthy`（`0n` false、`1n` true）、`strict_equal`（`0n === 0` false）、`loose_equal`/`lt/le/gt/ge`（§3.5.5）。

#### 3.2.5 实测表（`to_number_value`/`string_to_number`；注意数值记法 vs String 文本）

| 输入 | 结果（数值） | `String(结果)` |
|---|---|---|
| `undefined` | `NaN` | `"NaN"` |
| `null` / `true` / `false` | `0` / `1` / `0` | `"0"`/`"1"`/`"0"` |
| `""` / `" "` / `"\t\n\r"` | `0` | `"0"` |
| `"-0"` / `"-0.0e5"` | `-0` | `"0"`（bits `8000000000000000`） |
| `"01"` / `"010"` | `1` / `10` | |
| `"1."` / `".5"` / `"+.5"` / `"-.5"` | `1` / `0.5` / `0.5` / `-0.5` | |
| `"1e3"` / `"1E-3"` / `"1e+3"` / `"1e-3"` | `1000` / `0.001` / `1000` / `0.001` | |
| `"0x10"` / `"0X10"` / `"  0x10  "` | `16` | |
| `"0b101"` / `"0o17"` | `5` / `15` | |
| `"Infinity"`/`"+Infinity"`/`"-Infinity"` | `±Infinity` | 大小写敏感 |
| `"infinity"` / `"NaN"` / `"1_000"` / `"12px"` / `"1e"` / `"."` / `"0x"` / `"0b2"` / `"1.2.3"` / `"-0x10"` / `"+0x10"` / `"- 1"` | `NaN` | |
| `"1e309"` / `"-1e309"` | `±Infinity` | |
| `"1e-400"` / `"-1e-400"` | `0` / `-0` | |
| `"5e-324"` / `"2.2250738585072014e-308"` | 最小次正规 / 最小正规 | bits `0000000000000001` / `0010000000000000` |
| `"9007199254740993"` | `9007199254740992` | `"9007199254740992"` |
| `"14100000000000000000"` | `14100000000000000000` | `"14100000000000000000"` |
| `"10000000000000000000000"` | `1e22` | `"1e+22"` |
| `"0x1ffffffffffffffffffffffff"` | `1.5845632502852868e29` | |
| `"123456789012345678901234567890.123456789"` | 正确舍入（由 Node 录 fixture） | |
| `[12.5]`（parseFloat 等 ToString 路径） | `12.5` | |

### 3.3 `parseFloat`

- 参数 `v` 先 `to_string_value(v)`（数组/对象等按 §2.1；fixture `parse_float-nonstring` 14 例：`12.5→12.5`、`1e21→1e21`、`-0`→0? 注意 `parseFloat(-0)`：`String(-0)="0"` → 0（+0）；fixture expected `0` bits `0000000000000000` 或显示 0；`NaN→NaN`、`±Infinity→±Infinity`、`null→NaN`、`undefined→NaN`、`true/false→NaN`、`[12.5]→12.5`、`[1,2]→1`、`{}→NaN`、`"0x10"→0`）。**BigInt 走 ToString 合法（`parseFloat(1n)=1`，不抛）**；`String(BigInt)` 十进制串。
- 字符串：剥 §3.2.1 同一 JS 空白集（开头），按最长前缀匹配 `[+-]?(Infinity | digits[.digits?] | .digits)([eE][+-]?digits)?`；不识别 `0x/0b/0o`；尾部非法字符停；无合法前缀→NaN；`-0`→-0；溢出→±Infinity。
- 实测：`parseFloat("12px")=12`、`"  12  "=12`、`"-12.5e2abc"=-1250`、`".5xyz"=0.5`、`"0x10"=0`、`"0b10"=0`、`"0o17"=0`、`"Infinityx"=Infinity`、`"1e"=1`、`"1e+"=1`、`"1e-"=1`、`"1_000"=1`、`"1,000"=1`、`"1e309"=Infinity`、`"-1e-400"=-0`、`"12.5.6"=12.5`、`"- 1"=NaN`、`"\u00A01.5"=1.5`、`"\uFEFF2.5"=2.5`、`"\u200B3"=NaN`、`"\u00851"=NaN`（补录）。
- `to_fixed_to_f64(x, digits)` = `parse_float(&to_fixed(x, digits)?)`；必须走同一 helper，不可用近似。

### 3.4 `parseInt`（**严格 Node/V8 oracle；不是统一「正确舍入」**，QA 验证 §N1 / Lead 裁定）

> **Lead 裁定（严格按 Node/V8 oracle，`docs/rust-migration/gates/qa-m1-core-leaves-verification.md` §N1）**：`parse_int` 必须复刻 V8 12.9.202.28（Node v23.4.0 arm64 基线）的实际算法，而非对全部 radix 做精确整数→正确舍入。V8 对 radix 10 与 2 的幂（2/4/8/16/32）精确；对其它 radix 超过 2^53 后用**分块整数 + 双精度 FMA** 累加，可与正确舍入差 1 ulp。**不得**用「BigUint 精确 + ties-even」统一替代（会与 oracle 差）。

1. **参数预处理**：
   - `s = to_string_value(v)`（数组/对象 join；BigInt→十进制串；`parseInt(1n)=1` 合法）。
   - `radixArg` 缺省/`undefined` → 0；先 **`ToInt32(to_number_implicit(radixArg))`**：
     - **BigInt radix → 抛 `TypeError("Cannot convert a BigInt value to a number")`**（`parseInt("10",2n/0n/10n)` 均抛，§3.5.5）。
     - `null/NaN/±Infinity/缺省 → 0`；`2.9→2`；`16.9→16`；`true→1`（radix 1 → NaN 结果）；`false→0`；`"16"→16`；`"2.9"→2`；`"abc"→NaN→0`；`"0x10"→16`；`4294967306→10`、`4294967312→16`（32 位回绕）、`-2147483648→-2147483648`、`100→100`。
2. **空白 / 符号 / 前缀 / 扫描**：
   - 剥离开头 JS 空白集（§3.2.1 同一集合；U+FEFF/U+00A0 接受、U+0085/U+200B 不接受）；可选单个 `+`/`-`；**符号与 `0x` 可并存**：`"-0x10"`（radix 缺省或 16）= `-16`、`"+0x10"=16`、`"  -0x10  "=-16`。
   - 自动 radix（ToInt32 后为 0）：剥空白与符号后若前缀 `0x`/`0X` → radix=16 且吞前缀，否则 radix=10。
   - 给定 radix：`< 2` 或 `> 36` → 返回 `NaN`（不抛）；radix=16 时允许并吞掉 `0x`/`0X` 前缀；其它 radix（含 10）不吞 `0x`（`"0x10",10→0`、`"0b10",2→0`）。
   - 从左到右取**最长合法数字前缀**（数字字符 `0-9a-zA-Z` 大小写不敏感，值 `< radix`）；遇到非法字符停止（忽略其后全部）；无任何数字 → `NaN`。
   - 符号在最后施加到幅值：`parseInt("-0") = -0`（bits `8000000000000000`）、`parseInt("-0",16)=-0`；负溢出 → `-Infinity`。
3. **幅值（`magnitude`）解析——按 radix 分三支（V8 `NumberParseIntHelper` 实测反汇编）**：
   - **分支 A：`radix == 10`** —— 精确十进制→double：对接受的最长十进制数字前缀做 round-to-nearest-ties-even 精确舍入（V8 走 `StringToDouble` 路径；等价于 `Number(BigInt(digits))` 的正确舍入）。支持任意多前导零（前导零无影响）；有效数字≥310 位必然 > DBL_MAX → `Infinity`；309 位按精确值舍入（如 `"1"+"0".repeat(308)` → `1e308` bits `7fe1ccf385ebc8a0`）。**注**：本分支不是 chunk-FMA；`parseInt("123456789012345678901234567890",10)=1.2345678901234568e29` bits `45f8ee90ff6c373e`（朴素 f64 逐位累加会错成 `...373d`）。
   - **分支 B：`radix ∈ {2, 4, 8, 16, 32}`（2 的幂）** —— 精确位累积 + ties-even 舍入：等价于把数字串解析为精确大整数后一次正确舍入到 f64（V8 `HandlePowerOfTwoCase → InternalStringToIntDouble<N>`：先累入 u64，超过 53 位后按移位/guard/sticky 精确舍入）。前导零跳过；任意长度；溢出阈值 `≥ 2^1024 - 2^970` → `±Infinity`。实测：`parseInt("f".repeat(16),16)=18446744073709552000` bits `43f0000000000000`；`parseInt("1".repeat(1023),2)=8.98846567431158e307` bits `7fe0000000000000`；`parseInt("1".repeat(1024),2)=Infinity`；`"0x1ffffffffffffffffffffffff",16 = 1.5845632502852868e29` bits `4600000000000000`。
   - **分支 C：其它 radix（3..36 去掉 2/4/8/10/16/32，如 3,5,6,7,9,11..15,17..31,33..36）** —— **V8 分块整数累加 + 双精度融合乘加（FMA）**：
     ```
     THRESHOLD = 0x071c71c7 = 119304647          // floor((2^32 - 1) / 36)
     result: f64 = 0.0
     chunk: u32 = 0
     power: u32 = 1                              // radix^k（当前块位数）
     for each digit d (包括前导零，按输入顺序逐个处理):
       next_power = power * radix                // u32；由下条件保证不溢出
       if next_power > THRESHOLD:
         result = fma(result, power as f64, chunk as f64)   // 融合乘加，单次舍入（arm64 fmadd）
         chunk = 0
         power = 1
       chunk = chunk * radix + d                 // u32 精确（chunk < power ≤ THRESHOLD，product < 2^32）
       power = power * radix
     result = fma(result, power as f64, chunk as f64)
     return sign * result
     ```
     - 关键点：**块刷新发生在当前数字之前**（当 `power * radix > THRESHOLD`）；`power` 是已累计块的 `radix^k`；`chunk` 是该块 k 位整数值；最后再对残余块做一次 FMA。
     - **块长度 k** = 满足 `radix^k ≤ 119304647` 的最大 k：radix 3 → k=16（3^16=43,046,721；3^17>阈值）；radix 5 → k=11；radix 7 → k=9；radix 36 → k=5（36^5=60,466,176 ≤ 阈值，36^6>阈值）；radix 6 → k=10（6^10=60,466,176）；阈值固定与 radix 无关以保 `power*radix` 在 u32 内。
     - **前导零可先剥离**（2026-12-24 QA 复验订正）：Node 实测 `"0"*1000+"z"*100` radix36 与不带零结果同 bits `603fd5863c3eb049`、`"0"*1000+"z",36 = 35`；实现剥离前导零后分块，21,583 例 parseInt 独立 fuzz 与 Node 0 diff。
     - **FMA**：基线 V8 arm64 构建的 `result * power + chunk` 编译为硬件 `fmadd`（融合单次舍入）；Rust 必须用 `f64::mul_add` 复刻，不得普通乘后加。若在无 FMA 收缩的 V8 构建/平台运行，非 2 次幂 radix >2^53 结果可能差 1 ulp——**本 spec 的 oracle 锁定基线 Node v23.4.0 arm64（macOS，V8 12.9.202.28-node.11）**，fixture 由此录制；182 等平台需按 oracle 复核（见 §8 Q9）。
     - **长度/溢出**：无显式长度上限；逐字符扫描直到非法字符；f64 溢出（`result` 变 `±Infinity`）后继续 FMA 仍为 `±Infinity`，最终返回 `±Infinity`；不提前截断。
     - 实测锚（V8 23.4.0）：
       - `parse_int("718419035430997600", Some(36))` = `2.0153346291817114e+27` bits **`459a0c2ed4a618ce`**；同一串精确正确舍入为 bits `459a0c2ed4a618cd`（**差 1 ulp，必须以 V8 `...ce` 为准**）。
       - `parseInt("z".repeat(17),36)` = `2.8651179995807045e26` bits `456d9fe779881945`（精确/朴素逐位均 `...944`；chunk-FMA 得 `...945`）；`"z".repeat(18)` bits `45c0a9f2345c8e37`（精确 `...e36`）。
       - `parseInt("2".repeat(49),3)` = `2.3929932923061756e23` bits `44c95638a82487f9`（精确 `...87f8`）。
       - `parseInt("1".repeat(30),7)` = `3.756556715115376e24` bits `4508dbdac7d7d799`（精确 `...79a`）。
       - `parseInt("z".repeat(100),36)` = `4.268252238120275e155` bits `603fd5863c3eb049`；`"z".repeat(200),36 = Infinity`。
       - QA 实测首次差异长度（V8 vs 正确舍入）：radix 36 len 17（`z`×17）、radix 7 len 30、radix 5 len 36、radix 3 len 49。
     - 参考 Rust 实现（已用 Node 907 例随机非 2 次幂 radix + 长串全对拍 0 diff）：
       ```rust
       const THRESHOLD: u32 = 0x071c71c7;
       fn parse_generic(digits: &[u32], radix: u32) -> f64 {
           let mut result = 0.0f64; let mut chunk = 0u32; let mut power = 1u32;
           for &d in digits {
               if power.wrapping_mul(radix) > THRESHOLD {
                   result = result.mul_add(power as f64, chunk as f64);
                   chunk = 0; power = 1;
               }
               chunk = chunk.wrapping_mul(radix).wrapping_add(d);
               power = power.wrapping_mul(radix);
           }
           result.mul_add(power as f64, chunk as f64)
       }
       ```
4. 其它实测：`parseInt("08")=8`、`"0x10"=16`、`"10",2=2`、`"12px"=12`、`"1e3"=1`、`"0.0000001"=0`、`"1e21"=1`、`"Infinity"=NaN`、`"077"=77`、`"10n"=10`、`"0x-10"=NaN`、`"10",1=NaN`、`"10",37=NaN`、`"10",-1=NaN`、`"zz",36=1295`、`"10",36=36`、`"10",10=10`（`"10",0` 同 10）、`"10",2.9=2`、`"0x10",0=16`、`"0x10",16=16`、`"0x10",10=0`、`"10",4294967306=10`、`"10",4294967312=16`、`"0"*1000+"1",10=1`、`"0"*1000+"z",36=35`、`"-0"`→`-0`。
5. fixture 补充（§6.3）：现有 `parse_int-radix` 无长 radix36/非 2 次幂用例，须补 `parse_int("718419035430997600",36)`、`"z".repeat(17,36)`、radix3/5/7 长串、`"0"*1000+"1"*20,36`、`parse_int` radix BigInt TypeError 等（不可改期望为正确舍入值）。

### 3.5 谓词 / 真值 / 比较 / 逻辑

- **`Number.isFinite`**：仅 `Number` 且有限；`"1"`→false、`null`→false、`{}`/`[]`→false、`1e21`→true、`-0`→true、`±Infinity`/NaN→false；**BigInt `1n` → false**（不强制转换）。**全局 `isFinite`**：先 **to_number_implicit**：`"1"`→true、`""`→true（0）、`null`→true、`true`→true、`undefined`→false、NaN/±Inf→false；**BigInt → 抛 `TypeError("Cannot convert a BigInt value to a number")`**（`isFinite(1n)` 实测）。`Number.isNaN` vs 全局 `isNaN` 同构（`Number.isNaN("NaN")=false`、`Number.isNaN(1n)=false`；`isNaN("abc")=true`；`isNaN(1n)` 抛同文案 TypeError）。
- **`Number.isInteger`**：仅 Number、有限、`fract()==0`（`1e21` true；`1.5` false；`1e308` true；字符串 false；**BigInt `1n` → false**）。
- **ToBoolean（`truthy`）**：falsy = `false, +0, -0, 0n, NaN, "", null, undefined`；其余 true（`"0"`、`"false"`、`[]`、`{}`、`Infinity`、负数均 true）。fixture 22 例含 BigInt `"0"` false / `"1"` true、数组 `[]`/`[0]` true、`{a:1}` true。
- **`strict_equal`（`===`）**：NaN≠NaN；`-0===0` true；类型不同一律 false（`0n === 0` false、`1n === "1"` false、`1n === true` false、`null === undefined` false）；BigInt vs BigInt 精确值相等（`1n===1n` true）。
- **`object_is`**：`Object.is(NaN,NaN)=true`、`Object.is(-0,0)=false`、`Object.is(-0,-0)=true`；BigInt 与 BigInt 精确值相等 true；BigInt 与不同类型（Number/String/Bool/Object）false。
- **`same_value_zero`**：`NaN` 与 `NaN` true；`-0` 与 `0` true（`[a].includes(b)` 实测）；BigInt 与同值 BigInt true、与 Number（如 `0n` vs `0`）**false**（不同类型）；`array_includes` 用 SameValueZero；`array_index_of` 用 `===` 返回索引或 `-1`（`[NaN].indexOf(NaN)=-1`、`[-0].indexOf(0)=0`）。
- **`logical_or` / `logical_and` / `nullish_coalesce`**：返回**原操作数**（`0 || 5 → 5`、`NaN || 0 → 0`、`"" || "x" → "x"`、`[] || 0 → []`、`0n || 5 → 5`；`1 && 2 → 2`、`0 && 2 → 0`、`1n && 2 → 2`；`0 ?? 1 → 0`、`"" ?? 1 → ""`、`NaN ?? 1 → NaN`、`null ?? 1 → 1`、`undefined ?? 1 → 1`、`0n ?? 1 → 0n`、`null ?? 1n → 1n`）。不抛异常（BigInt 只做真值判断）。Rust 返回 `JsValue` 原值（编码时保 `-0`/NaN/BigInt）。
- **关系比较 `lt/le/gt/ge`（非 BigInt 部分）**：NaN 及转 NaN 的值恒 false；`undefined`→NaN；`null` 关系比较转 `+0`（`null >= 0` true、`null > 0` false、`null < 1` true），但 `null == 0` false、`null == undefined` true；两字符串按 UTF-16 码元字典序；字符串/数字混合→ToNumber；`"" <= 0` true；`"10" > 9` true；`"abc" > 0` false；数组/对象→ToPrimitive。
- **BigInt 比较/宽松相等 → §3.5.5（QA 验证 B1/B2 修正，严格 Node/V8 规则，不抛异常）**。

#### 3.5.5 BigInt 与 Number/String/Boolean 等比较与宽松相等（**QA 验证 B1/B2 修正；完整规则**）

> 修正旧版笼统句「BigInt 与字符串/数字按数值」——**不正确**：BigInt↔Number 才是精确数值比较；BigInt↔String 走 ES `StringToBigInt`（非法串→不可比/不等）；BigInt↔Boolean/Null 等按 ToNumeric/宽松规则；BigInt 与 Number 不同不会隐式 ToNumber 抛错（关系/相等不抛）。

**(1) `StringToBigInt` 文法（`string_to_bigint`；用于 BigInt↔String 的 `==` 与关系比较，与 `BigInt(str)` 构造器同语法）**
1. 剥离首尾 JS 空白（§3.2.1 同一集合：含 `\t\n\v\f\r space U+00A0 U+FEFF U+2028 U+2029 U+3000…`；**拒绝** U+0085/U+200B/U+180E 等）。实测 `" \u00a0-10\u00a0 " == -10n` true；`"\ufeff+10" == 10n` true；`"\u0085-10"`/`"\u200b10"` 均不可比（全 false）。
2. 空串/纯空白 → `0n`（实测 `0n == ""`/`" "`/`"\t\n"` true；`1n == ""` false）。
3. 十进制分支：可选单个 `+`/`-` 符号（**符号合法**；`"+1" == 1n` true、`"-1" < 0n` true、`" -1 " == -1n` true、`"-0" == 0n` true）；后接 ASCII 十进制数字（允许前导零：`"016" == 16n`、`"00" == 0n`）；无小数点/指数/下划线/`n` 后缀（`"1.0"`、`"1.5"`、`"1e3"`、`"1E3"`、`"1_0"`、`"1n"`、`"+"`、`"-"`、`"12_3"` 均不可比）。
   - 注：QA 验证报告 §4 B2 括号写「不允许带符号前缀」仅对 `0x/0b/0o` 进制前缀成立；十进制带符号在 Node v23.4.0 实测合法（`"+1"==1n`、`"-1"<0n` 为 true），按真实 JS 实现。
4. 进制前缀分支：`0x/0X`（16）、`0b/0B`（2）、`0o/0O`（8），**前缀前不得有符号**（`"-0x10"`、`"+0x10"`、`"-0b10"`、`"+0o10"`、`"0x+10"`、`"0x-10"`、`"0x"` 均不可比）；大小写不敏感；前缀前后允许空白（`" 0x10 "` 合法）；`"0x1f"`、`"0X1F"`、`"0B11"`、`"0O17"` 合法；`"0b2"` 等非法数字不可比。
5. 非法 → 抽象 `undefined`（`string_to_bigint` 返回 `None`）：**`==` 返回 false；`< <= > >=` 四个全部返回 false**（不是反向 true，也不是抛错）。
6. 非 ASCII 数字（`"１２"`、`"١٢"`）、小数/指数/Infinity/NaN/逗号/空白中置（`"- 10"`、`"+ 10"`）均不可比。`BigInt()` 构造器对非法输入抛 SyntaxError（`"Cannot convert 1.5 to a BigInt"`），但对比较操作不抛。

**(2) 关系比较 BigInt ↔ String（StringToBigInt 成功→精确 BigInt 有符号比较；失败→四运算全 false）**

| 表达式 | Node 23.4.0 实测 |
|---|---|
| `"12.5" > 0n` / `">="` / `"<"` / `"<="` | 全 `false`（`StringToBigInt("12.5")` 失败） |
| `"-1.5" < 0n` / `"1e3" > 0n` / `"Infinity" > -1n` | 全 `false` |
| `"0x10" > 0n` / `"0x10" == 16n` / `" 0x10 " == 16n` | `true` / `true` / `true` |
| `"10" > 9n` / `"10" == 10n` / `" 10 " == 10n` / `"016" == 16n` | `true` / `true` / `true` / `true` |
| `"+1" == 1n` / `"-1" == -1n` / `"-1" < 0n` / `"  -1 " == -1n` | `true` / `true` / `true` / `true` |
| `"" == 0n` / `" " == 0n` / `"-0" == 0n` / `"0x" == 0n` / `"-0x10"` any | `true` / `true` / `true` / `false` / 全 `false` |
| `"1.0" == 1n` / `"1.5"` / `"1e3"` / `"Infinity"` / `"1n"` | 全 `false`（关系四运算亦 false） |
| `9007199254740993n > "9007199254740993"` | **`false`**（相等；`==` true） |
| `9007199254740993n == "9007199254740993"` | `true`（精确 BigInt，不经 f64） |
| `9007199254740993n > "9007199254740992"` | `true`；`"9007199254740992" < 9007199254740993n` true |
| `9007199254740993n > 9007199254740992`（Number） | `true`（BigInt vs Number 精确）；`==` false |
| `10n > 9`（Number） | `true` |
| `"9007199254740993" == 9007199254740993n` | `true`（反向同） |

**(3) 关系比较 BigInt ↔ Number（精确数学值；不转 f64、不丢 >2^53 精度；NaN → 四运算全 false；±Infinity 按序）**
- 规则：`x < y`：若任一为 NaN → undefined→false；BigInt 对 `+Infinity` → true、对 `-Infinity` → false；有限 Number 拆成精确值（mantissa×2^exp）与 BigInt 有符号比较：整数部分按精确 BigInt 比；Number 有非零小数时 `0n` 等整数与极小正小数仍严格有序（**不得因 |x|<2^-11 把非整数 double 判成整数**——QA B1 反例）；负数反向。
- 实测（四运算 `< <= > >=` 与 `==`）：

| 表达式 | `<` | `<=` | `>` | `>=` | `==` |
|---|---|---|---|---|---|
| `0n` vs `0`（含 `-0`） | false | true | false | true | **true** |
| `0n` vs `0.0001` | **true** | true | false | false | **false** |
| `0n` vs `1e-300` | **true** | true | false | false | **false** |
| `0n` vs `2^-11`（`0.00048828125`） | **true** | true | false | false | **false** |
| `0n` vs `2^-12`（`0.000244140625`） | **true** | true | false | false | **false** |
| `0n` vs `0.5` / `1` / `1.5` | true | true | false | false | false |
| `0n` vs `-0.5` / `-1` / `-1.5` | false | false | true | true | false |
| `0n` vs `9007199254740992` / `1e21` | true | true | false | false | false |
| `0n` vs `+Infinity` / `-Infinity` | true / false | true / false | false / true | false / true | false |
| `0n` vs `NaN` | false | false | false | false | false |
| `1n` vs `1.5` | true | true | false | false | false |
| `1n` vs `1` | false | true | false | true | true |
| `1n` vs `0.0001` | false | false | true | true | false |
| `9007199254740992n` vs `9007199254740992` | false | true | false | true | true |
| `9007199254740993n` vs `9007199254740992` | false | false | **true** | true | **false** |
| `1000000000000000000000n` vs `1e21` | false | true | false | true | **true** |
| `1000000000000000000001n` vs `1e21` | false | false | true | true | false |
| `2n` vs `1.9999999999999998` | false | false | true | true | false |
| `1n` vs `1.0000000000000002` | true | true | false | false | false |

**(4) 关系比较 BigInt ↔ Boolean/Null/Undefined/Object**
- Boolean → ToNumber（`true→1,false→0`）后按 BigInt↔Number：`1n < true` false、`1n <= true` true、`1n == true` **true**、`0n == false` **true**、`2n == true` false、`0n < false` false、`0n < true` true；**关系与宽松相等都不抛**。
- Null → `+0` 数值比较：`0n >= null` true、`0n > null` false、`0n == null` **false**、`1n > null` true、`1n == null` false。
- Undefined → NaN：关系四运算全 false、`==` false（`1n < undefined` false、`1n == undefined` false）。
- 对象/数组 → ToPrimitive（`[1]`→`"1"`、`{}`→`"[object Object]"`）后按 String↔BigInt：`1n == [1]` **true**、`1n == ["1"]` true、`1n == ["1.0"]` false、`1n == []` false、`1n == {}` false、`1n == {valueOf(){return 1}}` true、`[2] > 1n` true。
- String 与 BigInt 关系/相等绝不经过 `to_number_value(Str)`（旧实现把 `"12.5"`/`"1e3"`/`"Infinity"` 转 f64 导致反向 true，**禁止**）。

**(5) 宽松相等 `==` 全规则（`IsLooselyEqual`）**
1. 同类型：BigInt↔BigInt 精确相等；其余同类型照旧（NaN≠NaN、`-0==0`）。
2. **BigInt ↔ String**：`n = string_to_bigint(s)`；`None` → false；成功 → 精确 BigInt 相等（与 (2) 同源，不得走 f64）。
3. **BigInt ↔ Number**：仅当 Number 有限且其**精确数学值**为整数并与 BigInt 相等 → true；`NaN/±Infinity`/小数 → false。`0n == -0` true；`0n == 0.0001` false；`1n == 1.0` true；`1n == 1.5` false；`10n**21n == 1e21` true；`1000000000000000000001n == 1e21` false；`9007199254740993n == 9007199254740992` false；`9007199254740992n == 9007199254740992` true。
4. **BigInt ↔ Boolean**：ToNumber(Boolean) → 0/1 后按 3：`1n == true` true、`0n == false` true、`2n == true` false。
5. **BigInt ↔ Null/Undefined**：恒 false（不转 Number）。
6. **BigInt ↔ Object/Array**：ToPrimitive 后按 String↔BigInt 或 Number 规则（见 (4)）；`1n == {valueOf(){return 1}}` true。
7. BigInt ↔ Symbol 不存在于 JsValue；普通对象/数组已覆盖。
8. 其它非 BigInt 对子照旧：`null == undefined` true、`null == 0` false；`"" == 0` true、`false == 0` true、`"1" == 1` true；`NaN == x` false；`[] == ""` true、`[5] == 5` true。

**(6) 隐式 ToNumber / 算术混用遇 BigInt → 抛 TypeError（QA N3 修正；旧版误写「BigInt→§3.2.4」）**

| 场景 | Node 23.4.0 实测 | 规则/文案 |
|---|---|---|
| `Number(1n)`、`to_number_value(BigInt)` | `1`（不抛） | 显式 `Number(BigInt)` → §3.2.4 |
| `String(1n)`、`Boolean(1n)`、`parseFloat(1n)`、`parseInt(1n)` | `"1"` / `true` / `1` / `1` | ToString/ToBoolean 合法 |
| `Number.isFinite(1n)` / `Number.isNaN(1n)` / `Number.isInteger(1n)` | `false` / `false` / `false` | 不强制转换，不抛 |
| `isFinite(1n)` / `isNaN(1n)`、`global_is_finite_value` / `global_is_nan_value` | **抛** | `TypeError("Cannot convert a BigInt value to a number")` |
| `Math.max(1,1n)` / `Math.min(1n)` / `Math.round(1n)` / `Math.floor(1n)` / `Math.abs(1n)` / `Math.sqrt(4n)` / `Math.log(1n)` / `Math.pow(2n,2)` / `Math.pow(2,2n)` | **抛** | 同上（`Math.*` 参数先 to_number_implicit） |
| `(1.2).toFixed(2n)` / `(NaN).toFixed(2n)` / `(1.2).toPrecision(2n)` / `(NaN).toPrecision(2n)` / `(1.2).toExponential(2n)` | **抛** | 同上；**先于** RangeError/NaN 分支（digits=BigInt 在 ToIntegerOrInfinity 即抛） |
| `parseInt("10", 2n)` / `parseInt("10", 0n)` / `parseInt("10", 10n)` | **抛** | 同上（radix 的 ToInt32→ToNumber） |
| `+1n` | **抛** | 同上（一元 `+` 是 ToNumber） |
| `1 * 1n` / `1 + 1n` / `1n + 1` / `1 - 1n` / `1 / 1n` / `1n ** 2` / `1n - "1"` / `1n * "1"` / `1n + true` / `1n + null` / `1n + undefined` | **抛** | `TypeError("Cannot mix BigInt and other types, use explicit conversions")` |
| `1n + "1"` / `"a" + 1n` / `1n + "a"` | `"11"` / `"a1"` / `"1a"` | `+` 有 String → 字符串拼接 |
| `1n + 1n` / `1n * 2n` / `1n ** 2n` / `-1n` | `2n` / `2n` / `1n` / `-1n` | 同 BigInt 运算合法 |
| `JSON.stringify(1n)` | **抛** | `TypeError("Do not know how to serialize a BigInt")`（若 Value 路径提供） |

> 实现影响：`global_is_finite_value`/`global_is_nan_value`/`max`/`min`/`to_fixed`/`to_fixed_to_f64`/`to_precision`/`to_exponential`/`parse_int_value`/`to_integer_or_infinity` 的返回类型必须能表达 `TypeError`（§2.2 `Result<_, JsTypeError> / Result<_, JsNumberError>`）；typed `f64` 数学入口（`round/floor/ceil/trunc/abs/log/pow/sqrt`）只接收 f64，若上层提供 Value adapter 必须先 `to_number_implicit` 并把 BigInt 抛为同文案 TypeError。**不得**静默用 `Number(BigInt)` 代替（QA N3 明确）。

### 3.6 `Number.prototype.toFixed`

参数 `digits: Option<&JsValue>`（§2.2）。规范顺序（已实测锁定）：

1. `f = ToIntegerOrInfinity(digits)`（`None/undefined→0`；`null→0`；`NaN→0`；`true→1`；`false→0`；`2.9→2`；`"2.9"→2`；`"abc"→NaN→0`；`[2]`→ToNumber([2])=2（fixture 标 `jsOnly`）；`Infinity→+∞`；**BigInt → 抛 `TypeError("Cannot convert a BigInt value to a number")`（先于后续所有校验；实测 `(1.2).toFixed(2n)` 与 `(NaN).toFixed(2n)` 均抛）** → `JsNumberError::TypeError`）。
2. **先校验**：`f` 非有限或 `f < 0` 或 `f > 100` → `RangeError("toFixed() digits argument must be between 0 and 100")`（即使 `x` 是 NaN/±Infinity 也先抛，实测 `NaN.toFixed(-1)`/`Infinity.toFixed(101)` 抛）→ `JsNumberError::RangeError`。
3. `x` 非有限 → `"NaN"`/`"Infinity"`/`"-Infinity"`。
4. `|x| ≥ 1e21` → `number_to_string(x)`（`-1e21` → `"-1e+21"`；`1.7976931348623157e308` → `"1.7976931348623157e+308"`）。
5. 符号：`x < 0` 才加 `"-"`（`-0 < 0` false → `"0.00"`；`-0.4` 加 `-` 舍入到 0 → `"-0"`）。
6. 精确二进制十进制展开，取 `n = round_half_up(|x| × 10^f)`（并列取较大 n/幅值入）；按 `f` 位插小数点补零。
7. `f=0` 无小数点；`n=0` 且 `f>0` 输出 `0.00…`。

实测（fixture `to_fixed` 75 基础 + 400 fuzz；节选）：

| 表达式 | 结果 |
|---|---|
| `(1.005,2)` / `(2.675,2)` | `"1.00"` / `"2.67"` |
| `(1.45,1)` / `(1.55,1)` / `(1.25,1)` | `"1.4"` / `"1.6"` / `"1.3"` |
| `(0.125,2)` / `(0.5,0)` / `(1.5,0)` / `(2.5,0)` | `"0.13"` / `"1"` / `"2"` / `"3"` |
| `(-0.5,0)` / `(-1.5,0)` / `(-2.5,0)` | `"-1"` / `"-2"` / `"-3"` |
| `(-0,2)` / `(-0,0)` | `"0.00"` / `"0"` |
| `(-0.4,0)` / `(0.4,0)` / `(-0.0001,2)` / `(0.0001,2)` | `"-0"` / `"0"` / `"-0.00"` / `"0.00"` |
| `(0.5,2)` / `(1e-7,2)` / `(-1e-7,2)` | `"0.50"` / `"0.00"` / `"-0.00"` |
| `(1e-7,7)` / `(1e-7,8)` | `"0.0000001"` / `"0.00000010"` |
| `(1e21,2)` / `(-1e21,2)` | `"1e+21"` / `"-1e+21"` |
| `(1e20,2)` / `(-1e20,2)` | `"100000000000000000000.00"` / `"-100000000000000000000.00"` |
| `(123.456,0)` / `(1)` / `(2)` | `"123"` / `"123.5"` / `"123.46"` |
| `(1.255,2)` / `(0.615,2)` / `(999.995,2)` | `"1.25"` / `"0.61"` / `"1000.00"` |
| `(-1.005,2)` / `(1234.5678,6)` | `"-1.00"` / `"1234.567800"` |
| `(1000000000000000100,0)` | `"1000000000000000128"` |
| `(0.1,20)` | `"0.10000000000000000555"` |
| `(4.496173469e-9,10)` / `(18)` | `"0.0000000045"` / `"0.000000004496173469"` |
| `(5.5e-9,18)` | `"0.000000005500000000"` |
| `(1.23456789,10)` | `"1.2345678900"` |
| `(1.2345,100)` | 100 位精确展开（fixture 全串） |
| `(5e-324,2)` / `(10)` | `"0.00"` / `"0.0000000000"` |
| `(NaN,2)` / `(Infinity,2)` / `(-Infinity,2)` | `"NaN"` / `"Infinity"` / `"-Infinity"` |
| `(NaN,-1)` / `(101)` / `(Infinity)` / `(-Infinity)` / `(Infinity,101)` | 抛 `RangeError`（同上文案） |
| `(1.2, undefined)` / `(null)` / `(NaN)` / `(false)` / `("abc")` | `"1"` |
| `(1.2, true)` / `(1.9, undefined)` | `"1.2"` / `"2"` |
| `(1.2345,2.9)` / `("2.9")` / `("2")` | `"1.23"` |
| `(1.2,[2])`（`jsOnly`） | `"1.20"` |
| `(1.2, 1000000000)` | 抛 `RangeError` |
| `(1.2, 2n)` / `(NaN, 2n)`（补录） | 抛 `TypeError("Cannot convert a BigInt value to a number")` |

### 3.7 `Number.prototype.toPrecision`

参数 `precision: Option<&JsValue>`：

1. `x = thisNumberValue`。
2. `precision` 缺省或 `undefined`（`None`）→ 返回 `number_to_string(x)`（**先于一切校验**；`(1.2).toPrecision(undefined)="1.2"`、`(1e-7).toPrecision()="1e-7"`）。
3. `p = ToIntegerOrInfinity(precision)`（`null→0`；`NaN→0`；`2.9→2`；`[3]→3`（`jsOnly`）；**BigInt → 抛 `TypeError("Cannot convert a BigInt value to a number")`，先于 NaN/Infinity/范围校验**（实测 `(1.2).toPrecision(2n)`、`(NaN).toPrecision(2n)` 均抛）→ `JsNumberError::TypeError`）。
4. `x` 非有限 → `"NaN"`/`"Infinity"`/`"-Infinity"`（**先于范围检查**；`NaN.toPrecision(0)="NaN"`、`Infinity.toPrecision(0)="Infinity"`、`Infinity.toPrecision(101)="Infinity"`）。
5. 有限数且 `p < 1 || p > 100` → `RangeError("toPrecision() argument must be between 1 and 100")`（`NaN` 因第 4 步不抛）。
6. 符号 `x<0` 加 `"-"`（`-0` 不加）；取 `p` 位有效数字半入（幅值），`n==10^p` 进位 `n/=10, e+=1`；`e < -6 || e >= p` → 科学计数（`d0[.d1..dp-1]e±e`）；否则定点补零至 `p` 位有效数字。`x=0`：`p=1`→`"0"`，`p>1`→`"0."+0×(p-1)`。

实测（fixture `to_precision` 65 基础 + 300 fuzz）：

| 表达式 | 结果 |
|---|---|
| `(0.0001234,2)` / `(123.456,2)` / `(0.000001234,2)` | `"0.00012"` / `"1.2e+2"` / `"0.0000012"` |
| `(1e-7,1)` / `(1e21,3)` / `(1e21,5)` | `"1e-7"` / `"1.00e+21"` / `"1.0000e+21"` |
| `(0,3)` / `(-0,3)` / `(-0,1)` | `"0.00"` / `"0.00"` / `"0"` |
| `(1234.5,3)` / `(1.005,3)` / `(99.99,3)` / `(999.9,3)` | `"1.23e+3"` / `"1.00"` / `"100"` / `"1.00e+3"` |
| `(100,2)` / `(12345,4)` / `(-123.456,4)` | `"1.0e+2"` / `"1.235e+4"` / `"-123.5"` |
| `(1.2e-7,5)` | `"1.2000e-7"` |
| `(1e-7,10)` / `(1e-9,10)` / `(1234567890123,10)` | `"1.000000000e-7"` / `"1.000000000e-9"` / `"1.234567890e+12"` |
| `(17566378.978682518,10)` | `"17566378.98"`（FA `rtAmountKey` 真实输入） |
| `(0.1+0.2,10)` / `(1.23456789,10)` / `(1,5)` | `"0.3000000000"` / `"1.234567890"` / `"1.0000"` |
| `(NaN,3)`/`(Infinity,3)`/`(-Infinity,3)` | `"NaN"`/`"Infinity"`/`"-Infinity"` |
| `(NaN,0)`/`(NaN,101)`/`(Infinity,0)`/`(Infinity,101)` | `"NaN"`/`"NaN"`/`"Infinity"`/`"Infinity"`（不抛） |
| `(1.2,0)`/`(101)`/`(-1)`/`(null)` | 抛 `RangeError`（同上文案） |
| `(1.2,[3])`（`jsOnly`） | `"1.20"` |
| `(1.2,2n)` / `(NaN,2n)`（补录） | 抛 `TypeError("Cannot convert a BigInt value to a number")` |

### 3.8 `Number.prototype.toExponential`

参数 `fractionDigits: Option<&JsValue>`：

1. `f = ToIntegerOrInfinity(fractionDigits)`（`None/undefined` → 缺省分支；`null→0`；`NaN→0`；`2.9→2`；`true→1`；`false→0`；**BigInt → 抛 `TypeError("Cannot convert a BigInt value to a number")`（先于非有限/范围校验；实测 `(1.2).toExponential(2n)` 抛）** → `JsNumberError::TypeError`）。
2. `x` 非有限 → `"NaN"`/`"Infinity"`/`"-Infinity"`（**先于范围校验**；`NaN.toExponential(-1)="NaN"`、`Infinity.toExponential(101)="Infinity"`）。
3. `f` 给出且非有限或 `f<0 || f>100` → `RangeError("toExponential() argument must be between 0 and 100")`。
4. 符号 `x<0` 加 `"-"`（`-0` 不加）；`f` 给出时取 `p=f+1` 位有效数字半入；缺省用最短有效数字（同 §3.1 的最短数字串，改用科学计数）；格式 `d0[.d1..df]e±e`（指数恒带符号，`e+0` 也写 `+`）。

实测：

| 表达式 | 结果 |
|---|---|
| `(0.12345,1)` / `(1234,2)` | `"1.2e-1"` / `"1.23e+3"` |
| `(0,2)` / `(-0,2)` / `(0)` / `(-0)` | `"0.00e+0"` / `"0.00e+0"` / `"0e+0"` / `"0e+0"` |
| `(1e21,2)` / `(1e-9,2)` | `"1.00e+21"` / `"1.00e-9"` |
| `(123.456,0)` / `(4)` | `"1e+2"` / `"1.2346e+2"` |
| `(1.5,0)` / `(1.25,1)` / `(9.99,1)` / `(0.009999,1)` | `"2e+0"` / `"1.3e+0"` / `"1.0e+1"` / `"1.0e-2"` |
| `(5.546337995470633e-9,1)/(2)/(4)` | `"5.5e-9"` / `"5.55e-9"` / `"5.5463e-9"` |
| `(4.496173469e-9,2)` | `"4.50e-9"` |
| `(1234)`（缺省） / `(1.2,undefined)` | `"1.234e+3"` / `"1.2e+0"` |
| `(1.2,null)/(NaN)` | `"1e+0"` |
| `(NaN/±Infinity,2)` | `"NaN"`/`"Infinity"`/`"-Infinity"` |
| `(NaN,-1)/(101)`、`(Infinity,-1)/(101)` | 不抛（"NaN"/"Infinity"） |
| `(1.2,-1)/(101)/(Infinity)` | 抛 `RangeError`（同上文案） |
| `(1.2,2n)` / `(NaN,2n)`（补录） | 抛 `TypeError("Cannot convert a BigInt value to a number")` |

### 3.9 `Math.round`

ECMAScript：最接近整数，恰为半整数向 `+∞` 取；保留 `-0`：
- 非有限/`±0`/已整数（含 `|x| ≥ 2^52`）→ 原值（`-0→-0`）。
- `[0,0.5)`→`+0`；`[-0.5,0)`→`-0`；其余负 `floor` 后 `frac >= 0.5` 进一。**禁止 `floor(x + 0.5)`**（`0.49999999999999994 + 0.5` 双舍入成 1）。

实测：`0.5/1.5/2.5→1/2/3`；`-0.5→-0`；`-1.5→-1`；`-2.5→-2`；`0.49999999999999994→0`；`-0.49999999999999994→-0`；`±1e-300→±0`；`-0→-0`；`1e21→1e21`；`4503599627370495.5→4503599627370496`；`±1234.567→±1235`；`NaN/±Infinity→原值`。

### 3.10 `Math.floor` / `ceil` / `trunc` / `abs`

- Rust `f64::floor/ceil/trunc/abs` 与 JS 位模式一致（已验 `-0` 位模式）：`floor(-0.5)=-1`、`ceil(-0.5)=-0`、`trunc(-0.5)=-0`、`floor(1e-300)=0`、`ceil(-1e-300)=-0`；`NaN/±Inf` 原值；`abs(-0)=+0`、`abs(NaN)=NaN`。
- Value 入口/适配层先 `to_number_implicit`：**BigInt 抛 `TypeError("Cannot convert a BigInt value to a number")`**（`Math.round(1n)`/`Math.floor(1n)`/`Math.abs(1n)` 实测）；typed f64 入口不接收 BigInt。
- 同理 §3.9 `Math.round` 与 §3.12 所有 Math 超越函数（`Math.sqrt(4n)`、`Math.log(1n)`、`Math.pow(2n,2)`、`Math.pow(2,2n)` 等）在 Value 入口遇 BigInt 抛同文案 TypeError（`Math.pow` 任一参数 BigInt 均抛）。

### 3.11 `Math.max` / `min`

- 参数 `JsValue` 逐个 **to_number_implicit**：`null→0`、`true→1`、`"2"→2`、`undefined→NaN`、Array→ToString 后 Number；**BigInt → 抛 `TypeError("Cannot convert a BigInt value to a number")`**（`Math.max(1,1n)`、`Math.min(1n)` 实测；不是混合错误，也不是转 Number）→ `Result<f64, JsTypeError>`。参数从左到右求值，遇到 BigInt 即抛（前面参数不影响抛错）。
- 任一 NaN → NaN（**Rust `f64::max` 忽略 NaN，禁止直接用**）。
- 空参数：max→`-Infinity`（bits `fff0000000000000`）、min→`+Infinity`（`7ff0000000000000`）。
- `±0`：`max(0,-0)=+0`、`max(-0,0)=+0`、`max(-0,-0)=-0`、`min(0,-0)=-0`、`min(-0,-0)=-0`。
- 实测 fixture：`max([1]) =1`、`max([1,2,3])=3`、`max([-5,-2,-9])=-2`、`max([1,NaN])=NaN`、`min()` 等；补录 `max([1,1n])`/`min([1n])` 为 `$jsThrow TypeError` 同文案。

### 3.12 `Math.log` / `log2` / `log10` / `exp` / `pow` / `sqrt`（QA B3 修正）

#### 3.12.1 实测风险（不能用少量点相同外推）

- ES 规范称这些函数为 implementation-approximated，**业务对拍以 V8 12.9.202.28 位模式为准**（`fitFlapP0Bnb` loss 每轮 2 次 `Math.log`）。
- QA 实测（本机 rustc 1.100.1 / macOS，60,000 个随机正数）：Rust std `ln` 与 V8 差 **2,327（3.9%）**、`exp` 差 **4,996（8.3%）**、`pow` 差 **5,536（9.2%）**，全部 1 ulp；loss 相关域：`ln(1±0.1)` 233/20,000、`ln(0.5..2)` **1,449/20,000（7.2%）**、`ln(1e-9..1e-8)` 104/20,000。**本 spec 原表 11 个固定锚恰好相同只是巧合，不能作为实现依据。**
- 结论：**禁止默认使用 Rust std 的 `ln/exp/powf`（其委托系统 libm，平台相关且已实测不等）**。必须提供**纯 Rust 的 V8 同版 `base/ieee754` fdlibm 等价实现（内嵌移植）**，或经 100k+ 定向 fuzz 证明位级全等的实现（例如 `libm` crate 仅在验证通过后采用）；`sqrt` 可用硬件 `f64::sqrt`（IEEE 正确舍入，与 V8 一致）。
- **硬闸门（blocking）**：`log/log2/log10/exp/pow` 与 V8 的 **≥100,000 定向样本逐位全等**（`to_bits()`），覆盖：loss 域 `ln(0.5..2)`、`ln(1±0.1)`、`ln(1e-9..1e-8)`、subnormal、2 的幂邻域、10 的幂邻域、near-1、`-0`、`±Inf`、NaN 与特殊值表。任一位差异=阻断（不得放宽容差、不得悄悄容差进 P₀ 对拍）。若短期内无实现能达标：**标记 blocking OPEN-QUESTION 交 Lead/用户裁定**，但验收中**禁止**以 std/libm 默认通过。
- 现有 fixture 的 `log/f2/log10/exp/pow/sqrt` 固定锚（35/23/20/26/61/24 例）与 fuzz（360/360/360/220/250/200 例）**不足以**替代上述 100k 闸门（现有 fuzz 为随机正数/混合，须另跑定向 100k 并产出对拍报告/哈希）。

#### 3.12.2 固定位级锚（fixture 已有；节选）

| 调用 | 值 | bits |
|---|---|---|
| `log(1)` / `log(2)` / `log(10)` / `log(0.5)` | `0` / `0.6931471805599453` / `2.302585092994046` / `-0.6931471805599453` | `0000000000000000` / `3fe62e42fefa39ef` / `40026bb1bbb55516` / `bfe62e42fefa39ef` |
| `log(1.0000000000000002)` / `log(1.0000000000000004)` | `2.2204460492503128e-16` / `4.440892098500625e-16` | `3cafffffffffffff` / `3cbffffffffffffe` |
| `log(1e-9)` / `log(5.5e-9)` / `log(5.546337995470633e-9)` | `-20.72326583694641` / `-19.018517744707985` / `-19.010127947601426` | `c034b927f32bffb8` / `c03304bd9433ea9e` / `c0330297bec3b946` |
| `log(4.496173469e-9)` / `log(1e-300)` / `log(1e-7)` | `-19.22003914213669` / `-690.7755278982137` / `-16.11809565095832` | `c03338547c375126` / `c085963447f87fb5` / `c0301e3b843eaa73` |
| `log(Math.E)` / `log(1.5)` / `log(101.8)` / `log(100)` | `1` / `0.4054651081081644` / `4.623010104116422` / `4.605170185988092` | `3ff0000000000000` / `3fd9f323ecbf984c` / `40127df65c5907c5` / `40126bb1bbb55516` |
| `log(0.9999999999999999)` / `log(3)` / `log(7)` / `log(0.001)` | `-1.1102230246251565e-16` / `1.0986122886681096` / `1.9459101490553132` / `-6.907755278982137` | `bca0000000000000` / `3ff193ea7aad030a` / `3fff2272ae325a57` / `c01ba18a998fffa0` |
| `log(5e-324)` / `log(MAX_VALUE)` | `-744.4400719213812` / `709.782712893384` | `c0874385446d71c3` / `40862e42fefa39ef` |
| `log2(8)=3`、`log10(1000)=3`、`exp(1)=2.718281828459045`、`exp(-2)=0.1353352832366127`、`pow(2,96)=7.922816251426434e+28` | | `4008000000000000`、`4005bf0a8b145769`、`3fc152aaa3bf81cc`、`45f0000000000000` |
| `PI` / `E` | `3.141592653589793` / `2.718281828459045` | `400921fb54442d18` / `4005bf0a8b145769` |

#### 3.12.3 特殊值（QA B3 补全）

- `log/log2/log10`：`±0` → `-Infinity`；`<0`/`-Infinity`/NaN → NaN；`Infinity` → Infinity。
- `exp`：`±0`→`1`；`-Infinity`→`0`；`Infinity`→Infinity；NaN→NaN。
- `sqrt`：`-0`→`-0`；`+0`→`+0`；`<0`（含 `-1`、`-Infinity`）→ **NaN**（**不是「按符号」**；`QA 修正：sqrt(-Infinity)=NaN`）；`+Infinity`→`+Infinity`；NaN→NaN。
- `pow` 特殊值（ES 完整表，bits 对齐 fixture `jsnum-pow-0001..0061`）：
  - `pow(x, ±0) = 1`（**即使 x 为 NaN/±Infinity/±0**：`NaN^0=1`、`±0^0=1`、`Inf^0=1`）；
  - `pow(1, y) = 1`（y 有限）；`pow(1, ±Infinity) = NaN`；`pow(1, NaN) = NaN`；
  - `pow(-1, ±Infinity) = NaN`；`pow(x, NaN) = NaN`（x≠1 或 y=NaN；实际上 ES: 若 y 为 NaN 且 x 不是 ±1? 精确：`pow(1,NaN)=NaN`、`pow(NaN,1)=NaN`、`pow(NaN,NaN)=NaN`，但 `pow(NaN,0)=1`）；
  - `pow(NaN, y) = NaN`（y≠0）；
  - `pow(±0, y)`：y>0 且非奇整数 → `+0`；y>0 奇整数 → 对 `-0` 得 `-0`、对 `+0` 得 `+0`；y<0 且非奇整数 → `+Infinity`；y<0 奇整数 → 对 `-0` 得 `-Infinity`、对 `+0` 得 `+Infinity`；`pow(0,±Infinity)`：正∞→0、负∞→Infinity（`-0` 同样 `(-0)^∞=0`、`(-0)^-∞=Infinity`）；
  - `pow(-∞, y)`：y 奇整数正→`-Infinity`、偶整数正或非整数正→`+Infinity`；y 奇整数负→`-0`、偶整数负或非整数负→`+0`；`pow(-∞,0)=1`；
  - `pow(+∞, y)`：y>0→`+Infinity`；y<0→`+0`；`pow(+∞,0)=1`；
  - 负有限底：y 为有限奇整数 → 负/正有限（`(-2)^3=-8`）；偶整数 → 正；非整数 → NaN（`(-8)^(1/3)=NaN`、`(-4)^0.5=NaN`）；
  - 典型实测 bits：`(-0)^3=-0`（`8000000000000000`）、`(-0)^2=+0`、`(-0)^0.5=+0`、`(-0)^-1=-Infinity`（`fff0000000000000`）、`(-0)^-2=+Infinity`、`0^-1=+Infinity`、`(-∞)^3=-Infinity`、`(-∞)^2=+Infinity`、`(-∞)^0.5=+Infinity`、`4^-1074=0`（`0000000000000000`）、`0.5^1074=5e-324`、`10^308=1e308`、`10^309=Infinity`、`2^1024=Infinity`、`(-2)^31=-2147483648`、`(-2)^32=4294967296`、`2^53=9007199254740992`；
  - `**` 与 `Math.pow` 同（`1 ** Infinity = NaN`）。

### 3.13 32 位位运算与 `Math.imul`

- `ToInt32(x)`：ToNumber；NaN/±0/±Infinity → +0；否则向零截断后模 `2^32` 映射到 `[-2^31, 2^31-1]`；`Math.imul(a,b)`：双方 ToUint32，乘积低 32 位按有符号 int32；`x >>> n`：`x` ToUint32，`n` 取 `ToUint32(n) & 31`；`|`/`&`/`^` 按 int32 位模式。
- 实测：`4294967296|0=0`、`1<<31=-2147483648`、`(-1)>>>0=4294967295`、`(-1)>>>15=131071`、`imul(0xffffffff,5)=-5`、`imul(2147483647,2)=-2`、`0x6D2B79F5|0=1831565813`；fixture `to_int32`/`to_uint32`/`imul`/`shr_u` 共 125 例（含小数/NaN/±Inf/大数/移位 0/15/31/32/33/-1）。

### 3.14 JSON 数值

- `JSON.stringify(x)`：有限数用 `number_to_string(x)`；`-0`→`"0"`；`NaN`/`±Infinity`→`"null"`；实测 `JSON.stringify(1000000000000000100)`=`"1000000000000000100"`（输入 double bits `43abc16d674ec801`；而 `(1000000000000000100).toFixed(0)="1000000000000000128"`——`String` 与 `toFixed` 输出不同，勿混）。
- `JSON.parse(s)` 数字：`-0` 保 `-0`（`jsnum-json-0018`）；`1.0`→1；`1e21`→1e21；`9007199254740993`→`9007199254740992`；`1e999`→Infinity、`-1e999`→-Infinity；`1e-7`、`-1.5e-3`、`0.1` 正确舍入；`[]`/`{}` 返回原结构（fixture op 用 JSON.parse 通用）；非法 `"NaN"` 抛 `SyntaxError`，V8 文案实测 `"NaN" is not valid JSON`（`$jsThrow` 录入）。
- `JSON.stringify(BigInt)`：JS 抛 `TypeError("Do not know how to serialize a BigInt")`；本模块 `json_stringify_number(x: f64)` 仅接收数值；若 Value 适配器遇 BigInt 须同文案抛错（§3.5.5）。
- `JSON` 序列化规则与 compare 契约：`$jsNumber` 编码对象按结构比较；`expected_bits_be` 仅当结果为 number 且非 NaN（含 ±0/±Infinity）；NaN 的 payload 依 V8 内部运算而异（例如 `Math.log(-1)` 得 `0x7ff4000000000000`），**fixture 对 NaN 不写 bits（`null` 或省略）**，以 `{"$jsNumber":"NaN"}` 结构相等比较；这是 §6 的统一规则。

### 3.15 Locale / API 无关性

固定 `'.'` 小数点、无千分位、指数恒小写 `e` 且带显式符号、无前导零；禁用 ICU/`toLocaleString`/区域化格式；Rust 不得用 `format!("{:.n}")`/`Display`/`{:e}` 替代 §3.1/§3.6–3.8。

---

## 4. Rust 默认行为高风险对照（实测）

| 风险点 | JS 行为 | Rust 默认 | 结论 |
|---|---|---|---|
| 最短数字串 | `String(4311a9745977b851)="1242847946599956.2"` 等 tie-even | `{:e}`/`Display` 给 `...563`（7/29,996 随机、~1e14 量级 3.1% 差异） | ❌ 禁止 `{:e}`/`Display`；用 §5.2 方案 + 100k 闸门 |
| 记号阈值 | `1e-6`→`0.000001`、`1e-7`→`1e-7`、`1e20`→21 位整数、`1e21`→`1e+21` | `Display`: `1e-9`→`0.000000001`、`1e21` 全展开；zmij: 固定范围 −5..=15、整数带 `.0`、`format()` 输出 `inf`/`-inf`/`NaN` | ❌ 必须解析+按 ES 重排；zmij 仅借最短数字串 |
| `toFixed` 舍入 | `(0.5).toFixed(0)="1"`、`(2.5)→"3"`、`(-0.5)→"-1"`、`(1.25,1)="1.3"`、`(0.125,2)="0.13"` | `format!("{:.0}",0.5)="0"`、`2.5→"2"`、`-0.5→"-0"`、`1.25→"1.2"`、`0.125→"0.12"`（半偶） | ❌ 精确 bignum 半入；`(1.005)/(2.675)/(123.456)` 恰同是巧合 |
| `toFixed` ≥1e21 | `(1e21).toFixed(2)="1e+21"` | `format!("{:.2}",1e21)` 全位展开 + `.00` | ❌ 特殊分支 |
| `toExponential` 文本 | `"1.23e+3"`、`(-0,2)="0.00e+0"` | `"{:.2e}"`: `"1.23e3"`（缺 `+`）、`"-0.00e0"`（带负号） | ❌ |
| `Math.round` | `-0.5→-0`、`-1.5→-1`、`-2.5→-2` | `f64::round`: `-0.5→-1`、`-1.5→-2`、`-2.5→-3` | ❌ 自实现 |
| `Math.max/min` | NaN 传播 | `f64::max` 忽略 NaN | ❌ 自实现 |
| 空白集 | 拒绝 U+0085/U+180E/U+200B/U+001C–1F；接受 U+FEFF/U+00A0/U+2028/U+2029 | `char::is_whitespace()` **含 U+0085**；Rust trim 不含 U+FEFF；WIP `js.rs::is_js_ws` 踩坑 | ❌ 显式码点表 |
| 大进制/大整数解析（`Number`/`to_number_value`） | `Number("0x3e1766e34ad651b9d890ca7")=1.2010226110599547e27`；hex 差异 10.2%、bin 23.7% | WIP `parse_radix` f64 逐位累加给 `...546e27` | ❌ 精确大整数 + 一次正确舍入（**仅 Number()/BigInt，不适用于 parseInt 分支 C**） |
| `parseInt` 非 2 次幂 radix | V8 radix36/3/5/7 超 2^53 用分块整数+FMA；`("718419035430997600",36)` bits `459a0c2ed4a618ce`（正确舍入是 `...cd`） | 统一 BigUint+ties-even 给 `...cd` | ❌ 按 §3.4 分三支：radix10 精确、2/4/8/16/32 精确、其它分块 u32 + `f64::mul_add`（阈值 0x071c71c7）；基线 arm64 FMA |
| BigInt 比较/相等 | `0n<0.0001` true、`0n==0.0001` false、`"12.5">0n` false、`9007199254740993n=="9007199254740993"` true（StringToBigInt） | 若把 String 转 f64 或把极小正小数当整数 → 反向 true/错 | ❌ §3.5.5 精确 BigInt vs Number（含小数）/StringToBigInt/Boolean/Null 全表 |
| BigInt 隐式 ToNumber | `isFinite(1n)`/`Math.max(1n)`/`(1.2).toFixed(2n)`/`parseInt("10",2n)` 抛 TypeError；`Number(1n)=1` 合法 | 若统一按 `Number(BigInt)` 返回数值 | ❌ 区分显式 `to_number_value` 与 `to_number_implicit`（BigInt→TypeError）；算术混用→mix TypeError |
| 超越函数 | V8 位模式 | std libm 60k 点差异 ln 3.9%/exp 8.3%/pow 9.2%；loss 域 `ln(0.5..2)` 7.2% | ❌ 纯 Rust V8/fdlibm + 100k 位级闸门；禁止默认 std |
| `Number(str)` / `parseFloat` / `parseInt` | 文法见 §3.2–3.4 | `from_str` 报错/不 trim/接受 `"inf"`/不接受前缀 | ❌ 自实现 |
| `JSON.stringify(1.0)` | `"1"` | serde_json `1.0` | ⚠ compare 按数值；字符串对拍走 `json_stringify_number` helper |
| `-0`/NaN 编码 | `-0` 区分；NaN 结构比较 | serde_json 不能存 NaN | 用 `$jsNumber`；`expected_bits_be` NaN 省略 |

---

## 5. Rust 实现建议

### 5.1 模块布局

```
rust/crates/richer-core/src/
  js.rs                  # 改为 pub use crate::jsnum::*;（兼容 T3 现有调用点；删除重复实现）
  jsnum/
    mod.rs               # §2 API 导出 + JsValue + JsRangeError/JsSyntaxError
    value.rs             # JsValue / ToNumber / ToString / truthy / 比较 / 逻辑
    number_to_string.rs  # §3.1（zmij 最短数字串 + ES 记号重排）
    string_to_number.rs  # §3.2（空白表 / 文法 / BigInt / 大进制正确舍入）
    parse.rs             # §3.3/§3.4 parseFloat/parseInt
    bigint.rs            # 精确整数 ↔ f64 最近偶数 + 正确舍入（供 Number 大进制/BigInt/parseInt 的 radix10 与 2^k 分支；parseInt 其它 radix 见 §3.4 分支 C）
    to_fixed.rs          # §3.6 精确十进制展开（bignum）
    to_precision.rs      # §3.7/§3.8
    math.rs              # §3.9–3.11 round/floor/ceil/trunc/abs/max/min
    transcendentals.rs   # §3.12 纯 Rust V8/fdlibm log/log2/log10/exp/pow + sqrt
    bitwise.rs           # §3.13
    json.rs              # §3.14 json_stringify_number/json_parse_number
    tests/               # fixture 驱动 + 100k fuzz（默认被忽略但 CI/验收必跑）
```

### 5.2 `Number → String`：`zmij` 方案（QA B1 采纳，已验证方向）

- **依赖**：`rust/Cargo.lock` 已有 `zmij 1.0.23`（`checksum 29666d0abbfad1e3dc4dcf6144730dd3a3ab225bbbdac83319345b1b44ccfc1b`，`serde_json 1.0.157` 依赖它；MIT；纯 Rust `no_std` Schubfach/yy 移植）。在 `rust/Cargo.toml` workspace dependencies 与 `richer-core/Cargo.toml` 显式加入 `zmij = "1.0.23"`（锁定同版本；`cargo` 会复用 lock 条目并更新直接依赖清单——**属需要更新的 Cargo 口径**，T4a 实现时执行）。
- **API**：`zmij::Buffer::new()` + `format_finite(x)` 仅对**有限** `x` 调用；先自行处理 `NaN→"NaN"`、`±Infinity→"Infinity"/"-Infinity"`、`±0→"0"`（`format_finite(-0.0)` 给 `"-0.0"`；`format()` 给 `"inf"`/`"-inf"`/`"NaN"`，均不可直接对外）。
- **实测 zmij 1.0.23 行为**（本机 probe）：
  - tie 三例与 V8 一致：`4311a9745977b851→"1242847946599956.2"`、`42b9639a44af5290→"27915580649298.562"`、`42d6eaac64f9c128→"100788681828100.62"`；
  - 记号与 JS 不同：`0→"0.0"`、`1→"1.0"`、`1e-5→"0.00001"`、`1e-6→"1e-6"`、`1e15→"1000000000000000.0"`、`1e16→"1e+16"`、`1e20→"1e+20"`、`1e21→"1e+21"`、`5e-324→"5e-324"`、`MAX_VALUE→"1.7976931348623157e+308"`、`123.456→"123.456"`；固定范围 `dec_exp ∈ [-5,15]`、整数带 `.0`（zmij `FIXED_DEC_EXP = -5..=15`，Rust 移植版注释说明与上游 `-4..=15` 不同）。
  - 50k 随机对比（QA 实测 49,983 例）仅记号差异、数字串 0 差异（4 tie 全对）。
- **解析 zmij 输出为 `(sign, digits, dec_exp)`**：
  1. 去掉前导 `-` 记录符号；
  2. 若含 `e`/`E`：拆 mantissa 与指数 `E`；mantissa 去 `.` 得数字串；若 mantissa 有小数，`dec_exp = E`（已按首位对齐：`d.ddd e E` 首位 decimal exponent = E）；若 mantissa 为整数（如 `1e+21`），同样 `dec_exp = E`；
  3. 无 `e`：去 `.` 后定位小数点位置 `dp`（无小数点则为末尾），`dec_exp = 首个非零数字位置相对小数点的十进制指数 = dp - first_nonzero_index - 1`；例如 `"0.00001"` digits `"1"` first_nonzero=5 dp=1 → `dec_exp=-5`；`"1000000000000000.0"` → 去 `.0` 后 digits `"1"` dec_exp=15；`"123.456"` digits `"123456"` dec_exp=2；
  4. 去掉 digits 尾随 `'0'`（以及可能的 `.0` 产生的尾零），保证 shortest digits 无尾零（`"1.0"`→digits `"1"`、`"1.5"`→digits `"15"`）；
  5. 按 ES §3.1 阈值输出（`n = dec_exp + 1`，`k = digits.len()`）：`k≤n≤21` 补零；`0<n≤21` 插点；`-6<n≤0` 补 `0.`；否则科学计数（k==1 省略 `.`；指数 `n-1` 带 `+`/`-`、无前导零）。
- **替代方案**：自研 tie-even shortest（Schubfach/Ryu 等）或 `ryu` crate——**必须通过同一组 tie 反例 + ≥100k 随机/定向位型 fuzz 全等**后才能采用；`{:e}`/`Display` 已证伪，禁止。
- **硬闸门命令/报告**：确定性 PRNG 生成 ≥100,000 个 double（含 3 个 tie、`token_amount≈1e14` 均匀/位型采样、subnormal、10 的幂邻域、[1e-7,1e21] 边界、随机 `u64` 位型）；JS 与 Rust 各自输出字符串，逐字节相等；报告 diff 数必须为 0，写入验收记录（建议 `logs/` 或 fixture 补充 `jsnum-str-tie-*` + fuzz 摘要）。

### 5.3 `toFixed/toPrecision/toExponential` 精确算法

- `double = m × 2^e`（`m` 53 位整数，`e ∈ [-1074,971]`）。
- `toFixed(f)`（`|x|<1e21`，0≤f≤100）：`N = round_half_up(|x| × 10^f) = round_half_up(m × 2^(e+f) × 5^f)`；`e+f ≥0` 精确整数乘；`<0` 用右移余数比较 half（余数×2 ≥ 除数→进一），**并列进一（幅值半入）**；输出按 f 插小数点。
- `toPrecision(p)` / `toExponential(f)`：先精确求 `e10 = floor(log10(|x|))`（用 10 的幂精确比较，禁止 `log10` 浮点结果定界）；`p` 位有效数字量化（大整数乘/除以 5 的幂），进位 `n==10^p` 处理；按 ES 规则（`e<-6 || e>=p` 科学计数）格式化。
- 规模最大约 1400 bit（`|x|~1e308` + 100 位 digits），可用多 limb `u64` 小 bignum（推荐自写 ~150 行，易审计）或引入 `num-bigint`（纯 Rust、确定性、锁版本）；`rust_decimal`（128 bit）不够。

### 5.4 超越函数实现（blocking 闸门）

- 首选：内嵌 V8 同版 `base/ieee754` 的 `log`/`log2`/`log10`/`exp`/`pow` 实现（fdlibm 派生；V8 12.9.202.28，纯算法、无 libm/平台依赖）。
- 次选：引入纯 Rust `libm` crate（fdlibm 移植），**仅在 ≥100k 定向 V8 bits 全等后采纳**；采纳前不得写「推荐/已对拍」。
- 禁止：Rust `f64::ln/exp/powf`（系统 libm）；任何 1 ulp 容差；以 11 个固定锚或现有 360 点 fuzz 代替 100k 闸门。
- 特殊值（§3.12.3）逐条单测；`sqrt` 用 `f64::sqrt`。

### 5.5 `String → Number` / 大进制 / BigInt

- `string_to_number`：显式空白码点表（§3.2.1）；解析文法后：十进制交给 Rust 核心正确舍入解析（仅规范化后的合法串）；`0b/0o/0x` 走精确大整数（`bigint.rs`）→一次正确舍入；BigInt 同路径。**禁止 f64 逐位累加**。（此条仅针对 `Number()`/`to_number_value`，**不适用于 `parseInt` 分支 C**。）
- **`parse_int`（Lead 裁定严格 V8 oracle，§3.4）**：按 radix 三支实现——radix 10 精确十进制→f64（同 `Number` 十进制路径）；radix 2/4/8/16/32 精确大整数→ties-even（可复用 `bigint.rs` 精确整数舍入）；其它 radix 用 **分块 u32 累计 + `f64::mul_add`（FMA）**，`THRESHOLD=0x071c71c7`，包含前导零按原始序列分块，符号最后施加。**不得**用统一正确舍入替代非 2 次幂 radix。需单测/对拍锚：radix36 `"718419035430997600"` bits `459a0c2ed4a618ce`、`"z"*17` `456d9fe779881945`、radix3 `"2"*49` `44c95638a82487f9`、radix7 `"1"*30` `4508dbdac7d7d799`；用 Node 907+ 随机非 2 次幂 radix 全对拍。
- `bigint.rs` 规则：零→`+0`（符号位由调用方处理 `-0`）；符号位独立；`bit_len`；溢出阈值 `2^1024 - 2^970`；`bit_len≤53` 精确；否则右移+guard/sticky tie-even；`2^s` 精确缩放；溢出→±Infinity。
- 十进制超长串（>1000 位：`10^400` → Infinity、`-1e-400`→-0）：交给正确舍入解析器并限制输入长度防 DoS（契约上字符串来自 fixture/配置，须支持超长到溢出判定正确）。
- **BigInt 比较/相等（§3.5.5）**：`string_to_bigint` 显式文法（空白集、十进制可选符号、无符号 0x/0b/0o、非法→None）；关系与 `loose_equal` 对 `(Str, BigInt)`/`(BigInt, Str)` **必须走 StringToBigInt**（`string_to_bigint` 成功→任意精度有符号 BigInt 比较；失败→false/不可比），禁止先 `string_to_number` 转 f64。BigInt↔Number 比较拆 double 为精确 `m×2^e` 与 BigInt 精确比较（含 0n 对小正小数、>2^53 整数、±Infinity/NaN/±0 规则；禁止 `sh>=64 ⇒ is_int` 类近似）。BigInt↔Boolean 转 Number；BigInt↔Null 关系转 0、宽松相等 false；BigInt↔Undefined 全 false；Object 先 ToPrimitive。
- **显式 vs 隐式 ToNumber**：实现两个入口——`to_number_value`（显式 `Number(v)`，BigInt→§3.2.4）与 `to_number_implicit`（抽象 ToNumber，BigInt→`Err(TypeError("Cannot convert a BigInt value to a number"))`）。所有隐式点（`global_is_finite/is_nan`、`max/min`、`round/floor/ceil/trunc/abs/log/...` Value 入口、`toFixed/toPrecision/toExponential` digits、`parseInt` radix、`to_integer_or_infinity`、一元 `+`）走 `to_number_implicit`；算术 BigInt 混合抛 `"Cannot mix BigInt and other types, use explicit conversions"`（§3.5.5）。(6)「BigInt 出现在隐式 ToNumber 场景」的精确 TypeError 文案与影响用例是本版新增硬契约。

### 5.6 依赖表（明确口径）

| 依赖 | 用途 | 状态/许可 | 结论 |
|---|---|---|---|
| `zmij = "1.0.23"` | §5.2 最短数字串 | 已在 `Cargo.lock`（serde_json 间接），MIT，纯 Rust no_std | **新增为 `richer-core` 直接依赖**（workspace + crate Cargo.toml；Cargo.lock 复用同版本） |
| 自写 bignum 或 `num-bigint` | §5.3/§5.5 精确十进制/大进制 | 纯 Rust、确定性 | 自写优先；`num-bigint` 需锁版本评估 |
| V8 `ieee754` 移植 或 `libm` | §3.12 超越函数 | 纯 Rust | 内嵌 V8 实现首选；`libm` 须 100k fuzz 全等后采纳 |
| std `flt2dec` (`{:e}`/`Display`) | — | — | **禁止**用于 JS 数字字符串 |
| std `f64::ln/exp/powf` | — | 平台 libm | **禁止默认** |
| ICU/locale crate | — | — | 禁止 |

---

## 6. Fixture 对齐：`rust/fixtures/core/js-numeric.json`

> 已录制文件现状：**6008 例**（QA 预审后已补录 tie/tie-range/ws/bigradix/qa/pow-special/loss 等组），生成器 `scripts/rust-parity/record-core-leaf-fixtures.cjs`，基线 `093732b3`，Oracle Node `v23.4.0` / V8 `12.9.202.28-node.11`。当前 fixture 头部 `inputSemantics.qa_b1_b4` 记录补录说明。本 spec §6 以现状文件为契约，并列出 QA 验证报告 §4/§5 发现、**现有文件仍未覆盖而必须补录**的用例（BigInt 比较/相等、parseInt 分支 C 长串、隐式 ToNumber BigInt TypeError）。

### 6.1 文件头、编码与 schema（与已录文件一致）

```json
{
  "schemaVersion": 1,
  "file": "js-numeric.json",
  "module": "core.jsnum",
  "jsModule": "(ECMAScript / Node v23.4.0)",
  "baselineCommit": "093732b3",
  "baselineCommitFull": "093732b360a3301b47c136114567afcf3b8284df",
  "recordedAtGitHead": "a6cd02571d094e073030e54d5f8cc2c3076ea959",
  "oracle": { "node": "v23.4.0", "v8": "12.9.202.28-node.11" },
  "generator": "scripts/rust-parity/record-core-leaf-fixtures.cjs",
  "sourceDigests": { "src/market-analysis/launch-price.js": "…", "…": "…" },
  "encoding": {
    "$jsNumber": "{\"$jsNumber\":\"NaN\"|\"Infinity\"|\"-Infinity\"|\"-0\"}",
    "$jsUndefined": "{\"$jsUndefined\":true}",
    "$jsBigInt": "{\"$jsBigInt\":\"<十进制整数>\"}（^-?\\d+$；core-fixture-codec 统一 encode/decode；输入解码为 JS BigInt，用于 to_number_value/to_string_value/比较的 BigInt 用例）",
    "$jsThrow": "{\"$jsThrow\":{\"name\":\"RangeError\"|\"TypeError\"|\"SyntaxError\"|\"Error\",\"message\":\"<Node v23.4.0 实测逐字文案>\"}}（仅期望输出）"
  },
  "inputSemantics": {
    "inputs": "输入值按上述编码解码为真实 JS 值后调用真实 JS 原语；键缺席=参数省略，$jsUndefined=显式 undefined。",
    "x_bits_be/expected_bits_be": "16 位大端 hex。expected_bits_be 仅当结果为 number 且非 NaN（NaN payload 依 V8 内部运算而异，如 Math.log(-1) 得 0x7ff4000000000000；NaN 以 $jsNumber 结构比较）；±0/±Infinity 附 bits。",
    "ops": "op 名与 spec §6.1 一致，另含扩展 op：to_number_value / to_string_value / to_fixed_to_f64 / global_is_finite / global_is_nan / number_constants / strict_equal / loose_equal / object_is / same_value_zero / array_includes / array_index_of / logical_or / logical_and / nullish_coalesce / json_parse_number。",
    "compare": "字符串/布尔/结构/数组序/编码串逐位一致；标准 JSON 数值浮点 abs/rel ≤ 1e-9；bits 字段供逐位硬断言。",
    "qa_b1_b4": "QA 补录：tie 反例 3 + 邻域 15 + tie-range 250；JS 空白集全码点（string_to_number-ws/parse_float-ws/parse_int-ws）；大进制 9 + hex/bin/oct fuzz 300；parseInt(-0)；toFixed/toPrecision/toExponential undefined vs null/大整数/tie；pow 特殊值表；$jsBigInt 由 core-fixture-codec 统一编解码。"
  }
}
```

- `scripts/rust-parity/core-fixture-codec.cjs` **现已支持 `$jsBigInt`**（encode bigint→`{$jsBigInt: v.toString()}`、decode→BigInt、validateEncoded 校验单键+`^-?\d+$`；QA 验证报告 §1.3 确认）；`$jsBigInt` 当前用于输入侧；若新补录用例期望输出 BigInt（如比较函数一般返回 boolean 不需要）可同编码输出。Rust fixture loader 将 `$jsBigInt` 解码为 `JsValue::BigInt(String)`，不经 JSON number 丢精度。
- 每例字段：`id`、`group`、`op`、`input`、`expected`、`x_bits_be`（仅当输入含 number x 时）、`expected_bits_be`（仅结果 number 且非 NaN；NaN 为 `null` 或省略）、`sourceTest`、可选 `note`、可选 `jsOnly`。
- **NaN payload 规则**：NaN 永不要求 bits（`null` 或省略），用 `{"$jsNumber":"NaN"}` 结构比较；±0/±Infinity 的 bits 必须记录（`0000000000000000`/`8000000000000000`/`7ff0000000000000`/`fff0000000000000`）。

### 6.2 已录制覆盖（**6008 例**；op 名单/计数对齐）

**op 名单（49 个）**：同 §6.1 `ops` + 主列表（`number_to_string, to_string_value, to_number_value, string_to_number, parse_float, parse_int, to_fixed, to_fixed_to_f64, to_precision, to_exponential, round, floor, ceil, trunc, abs, max, min, log, log2, log10, exp, pow, sqrt, to_int32, to_uint32, imul, shr_u, number_is_finite, global_is_finite, number_is_nan, global_is_nan, number_is_integer, truthy, lt, le, gt, ge, strict_equal, loose_equal, object_is, same_value_zero, array_includes, array_index_of, logical_or, logical_and, nullish_coalesce, json_stringify_number, json_parse_number, number_constants`）；QA 新增用例复用这些 op/group，无新 op。

**byGroup 计数（total 6008，现状文件实测）**：

| group | n | group | n | group | n |
|---|---:|---|---:|---|---:|
| number_to_string | 90 | number_to_string-fuzz | 500 | number_to_string-tie | 15 |
| number_to_string-tie-range | 250 | to_string_value | 26 | to_number_value | 36 |
| string_to_number | 102 | string_to_number-fuzz | 120 | string_to_number-ws | 72 |
| parse_float-ws | 33 | parse_int-ws | 33 | string_to_number-bigradix | 9 |
| string_to_number-bigradix-fuzz | 300 | parse_float | 49 | parse_float-nonstring | 14 |
| parse_int | 33 | parse_int-radix | 54 | parse_int-negzero | 4 |
| to_fixed | 75 | to_fixed-qa | 34 | to_fixed-fuzz | 400 |
| to_fixed_to_f64 | 34 | to_precision | 65 | to_precision-qa | 31 |
| to_precision-fuzz | 300 | to_exponential | 59 | to_exponential-qa | 22 |
| to_exponential-fuzz | 200 | round/floor/ceil/trunc/abs | 45 each | max | 35 |
| min | 35 | log | 35 | log2 | 23 |
| log10 | 20 | exp | 26 | pow | 61 |
| pow-special | 27 | sqrt | 24 | log-fuzz | 360 |
| log2-fuzz | 360 | log10-fuzz | 360 | exp-fuzz | 220 |
| pow-fuzz | 250 | sqrt-fuzz | 200 | log-fuzz-loss | 240 |
| to_int32/to_uint32 | 37 each | imul | 23 | shr_u | 28 |
| number_is_finite/global_is_finite/number_is_nan/global_is_nan/number_is_integer | 16 each | truthy | 22 | lt/le/gt/ge | 33 each |
| strict_equal/loose_equal/object_is/same_value_zero | 25 each | array_includes/array_index_of | 10 each | logical_or/logical_and/nullish_coalesce | 12 each |
| json_stringify_number | 17 | json_parse_number | 14 | number_constants | 1 |

- `jsOnly` 仍为 9 例（to_number_value 7 + to_fixed 1 + to_precision 1）；新增组未增 jsOnly（`string_to_number-ws` 等全部真实执行）。`$jsThrow` 覆盖 to_fixed/to_precision/to_exponential/json_parse_number（含新增 qa 组）。
- **现有覆盖缺口（QA 验证报告实测）**：`lt/le/gt/ge` 33×4 例中 **0 个 BigInt**；`loose_equal` 25 例仅 3 个 BigInt（均为与 0/1 整数简单例，无小数/字符串）；`strict_equal`/`object_is`/`same_value_zero` 仅 3 个 BigInt；`global_is_finite/global_is_nan/max/min` 0 个 BigInt；`to_fixed/to_precision/to_exponential` digits/precision 0 个 BigInt；`parse_int` 0 个 radix BigInt 且无长非 2 次幂 radix 串。这就是 QA 验证 B1/B2/N1/N3 未被 fixture 捕获的原因，必须按 §6.3 补录。
- fixture 头部 `sourceDigests` 为录制时快照；本 spec 修订后由重录刷新（不在本次修改范围）。

### 6.3 现有 6008 例未覆盖、**必须补录**的用例（QA 验证 §4 B1/B2、§5 N1/N3）

**（A）BigInt 比较/宽松相等（对应 QA 验证 B1/B2；Node 23.4.0 实测，全部必须 `$jsThrow` 无、返回 boolean）**

| 补录 id 组 | 输入（left, right） | 期望 |
|---|---|---|
| `jsnum-lt/le/gt/ge-bigint-num-*` | `(0n, 0.0001)` / `(0.0001, 0n)` | `< true, <= true, > false, >= false`（反向对称）；`0n == 0.0001` false |
| 同上 | `(0n, 1e-300)`、`(0n, 2^-11=0.00048828125)`、`(0n, 2^-12=0.000244140625)` | `< true, <= true, > false, >= false`；`== false`（B1 极小正小数反例） |
| 同上 | `(0n, 0.5/1/1.5)`、`(0n, -0.5/-1/-1.5)`、`0n vs 0/-0` | `0n<正 true`；`0n>负 true`；`0n==0/-0 true` |
| 同上 | `(1n, 1.5)`、`(1n, 1.0)`、`(2n, 1.9999999999999998)`、`(1n, 1.0000000000000002)` | `1n<1.5 true`；`1n==1 true`；`2n>1.999.. true`；`1n<1.0000000000000002 true` |
| 同上 | `(9007199254740993n, 9007199254740992)`、`(9007199254740992n, 9007199254740992)` | `>` true/`==` false；`==` true（>2^53 精确） |
| 同上 | `(1000000000000000000000n, 1e21)`、`(1000000000000000000001n, 1e21)` | `==` true；`>` true/`==` false |
| 同上 | `(0n, ±Infinity)`、`(1n, ±Infinity)`、`(0n, NaN)` | 标准序；NaN 全 false |
| `jsnum-lt/le/gt/ge-bigint-str-*` | `("12.5", 0n)`、`("-1.5", 0n)`、`("1e3", 0n)`、`("Infinity", -1n)`、`("abc", 0n)`、`("0x", 0n)`、`("-0x10", 0n)` | 四个关系全 **false**；`==` false（StringToBigInt 失败） |
| 同上 | `("0x10", 0n)`、`("0x10", 16n)`、`(" 0x10 ", 16n)`、`("0B11", 3n)`、`("0O17", 15n)` | `>` true；其余相等 true |
| 同上 | `("10", 9n)`、`(" 10 ", 10n)`、`("016", 16n)`、`("+1", 1n)`、`("-1", -1n)`、`("-1", 0n)`、`(" -1 ", -1n)` | `"10">9n` true；`"−1"<0n` true；相等 true |
| 同上 | `("", 0n)`、`(" ", 0n)`、`("\t\n", 0n)`、`("-0", 0n)`、`("1.0", 1n)`、`("1.5", 1n)`、`("1n", 1n)`、`("1_0", 10n)` | 前三+`-0` 相等 true；其余全 false |
| 同上 | `(9007199254740993n, "9007199254740993")` 及反向 | `>` `>=` **false**；`<=` `<` false?（相等：`< false, <= true, > false, >= true`）；`==` **true**；`===` false |
| 同上 | `(9007199254740993n, "9007199254740992")`、`("9007199254740992", 9007199254740993n)` | `<`/`>` 分别 true；`==` false |
| `jsnum-leq-bigint-*` | `(1n, true)`、`(0n, false)`、`(2n, true)`、`(1n, null)`、`(1n, undefined)`、`(1n, [1])`、`(1n, ["1"])`、`(1n, ["1.0"])`、`(1n, [])`、`(1n, {})`、`(1n, {valueOf(){return 1}})` | true/false/true/false/false/true/true/false/false/false/true（对象用例可标 jsOnly 或 Value adapter） |
| `jsnum-rel-bigint-*` | `(1n, true)`、`(1n, null)`、`(0n, null)`、`(1n, undefined)`、`([2], 1n)` | `1n<=true` true/`==` true；`1n>null` true；`0n>=null` true；与 undefined 全 false；`[2]>1n` true |
| `jsnum-svz/strict-bigint-*` | `(0n, 0)`、`(0n, "0")`、`(1n, 1n)` | `strict_equal`/`object_is`/`same_value_zero` 跨类型全 false；BigInt 同值 true |

**（B）parseInt 分支 C / 大非 2 次幂 radix（对应 QA 验证 N1；期待 V8 分块 FMA 值，**不是**正确舍入值）**

| 补录 id 组 | 输入 | 期望（Node 23.4.0 实测） |
|---|---|---|
| `jsnum-pi-v8radix-*` | `"718419035430997600", radix 36` | `2.0153346291817114e+27` bits **`459a0c2ed4a618ce`**（勿录 `...cd`） |
| 同上 | `"z".repeat(17), 36` / `"z".repeat(18), 36` | bits `456d9fe779881945` / `45c0a9f2345c8e37` |
| 同上 | `"2".repeat(49), 3` / `"1".repeat(30), 7` | bits `44c95638a82487f9` / `4508dbdac7d7d799` |
| 同上 | `"z".repeat(100), 36` / `"z".repeat(200), 36` | `4.268252238120275e155` bits `603fd5863c3eb049` / `Infinity` |
| 同上 | `"0".repeat(1000)+"z", 36`；`"0".repeat(1000)+"1".repeat(20), 36` | `35`；按含前导零分块与 V8 一致（recorder 录精确值/位数） |
| 同上 | `"123456789012345678901234567890", 10`；`"1".repeat(1024), 2`；`"1".repeat(1023), 2` | bits `45f8ee90ff6c373e`；`Infinity`；`7fe0000000000000`（radix10/2幂精确分支回归） |
| `jsnum-pi-bigint-radix-*` | `("10", 2n)`、`("10", 0n)`、`("10", 10n)` | `$jsThrow TypeError` 文案 `"Cannot convert a BigInt value to a number"` |

**（C）隐式 ToNumber 遇 BigInt 抛 TypeError（对应 QA 验证 N3；全部 `$jsThrow` 精确文案）**

| 补录 id 组 | 输入 | 期望 |
|---|---|---|
| `jsnum-gisf-bigint-*` / `jsnum-gisn-bigint-*` | `global_is_finite`/`global_is_nan`，`x={"$jsBigInt":"1"}` | `$jsThrow {"name":"TypeError","message":"Cannot convert a BigInt value to a number"}` |
| `jsnum-max/min-bigint-*` | args `[1,{$jsBigInt:"1"}]`、`[{$jsBigInt:"1"}]` | 同文案 `$jsThrow`（不是 NaN/mix） |
| `jsnum-tofixed/toprec/toexp-bigint-digits-*` | `digits/precision/fractionDigits={"$jsBigInt":"2"}`，x 含 `1.2` 与 `NaN` | 同文案 `$jsThrow`（先于 RangeError/NaN 分支） |
| `jsnum-mathvalue-bigint-*`（若 Value 入口覆盖） | `round/floor/ceil/trunc/abs/log/exp/sqrt/pow` 参数 BigInt（`pow(2n,2)`、`pow(2,2n)`） | 同文案 `$jsThrow`；typed f64 入口不适用则标 `jsOnly` 并单测 Value 适配层 |
| `jsnum-json-bigint-*`（若 Value 路径） | `json_stringify_number` 输入 BigInt | `$jsThrow TypeError` 文案 `"Do not know how to serialize a BigInt"` |
| 非抛回归（已/应存在） | `Number(1n)`、`String(1n)`、`Boolean(1n)`、`parseFloat(1n)`、`parseInt(1n)`、`Number.isFinite(1n)`/`isNaN(1n)`/`isInteger(1n)` | 数值/字符串/布尔/false 不抛（`to_number_value` 已有 BigInt 例；补 parseFloat/parseInt/Bool 等） |

**（D）大闸门验收报告（非 fixture 入库，见 §7）**：Number→String ≥111k（已通过 + 本修订后仍须复跑）；log/log2/log10/exp/pow ≥100k bits 全等（已通过；保留报告）；**新增** `parse_int` 分支 C 对拍 ≥907 随机串 + 定向长串（或 Node 侧随机差分 ≥2000 例）bits 全等；BigInt 比较专项 ≥2600 例（QA 验证规模）全对拍。

> 上述（A）–（C）补录由集成层/QA 按 recorder 流程录入；在录入并全绿前，验收项 2/3/4/8 中新对应项不得勾选通过；**不得修改期望来掩盖 Rust 偏差**（例如不得把 `parseInt(...,36)` 期望写成正确舍入值，或把 BigInt 比较期望写成 Rust 当前错误值）。

---

## 7. 验收清单（修订）

1. `cargo test -p richer-core` 全绿；零 DB/零网络/零 locale；`js` 模块数值入口全部委托 `jsnum`（QA 验证已确认三处 WIP 缺陷消除；保留防回归断言）。
2. **`rust/fixtures/core/js-numeric.json` 6008 例全部通过**（`$jsBigInt` 由 codec 统一编解码；jsOnly 经 Value adapter；`expected_bits_be` 位级硬断言；NaN 结构比较）。
3. **Number→String 硬闸门**：tie 三反例 + ≥100,000 随机/定向 double（含 1e14）逐字节全等（diff=0）；禁止 `{:e}`/`Display`。
4. **超越函数硬闸门**：`log/log2/log10/exp/pow` 各 ≥100,000 定向样本 V8 bits 全等（diff=0，含 loss 域与特殊值表）；禁止默认 std/libm。
5. 空白集：显式码点表；U+0085/U+180E/U+200B/U+001C–1F 反例；`Number/parseFloat/parseInt("\u00851")=NaN`。
6. **`Number()` 大进制**：精确大整数+一次正确舍入；`0x3e1766e34ad651b9d890ca7` bits `458f0bb371a56b29`；≥20,000 大进制 fuzz；BigInt 10 例。
7. **`parseInt`（§3.4，V8 oracle）**：radix 10 精确、radix 2/4/8/16/32 精确、其它 radix 分块 u32+`f64::mul_add` 阈值 `0x071c71c7`；锚：`"718419035430997600",36` bits `459a0c2ed4a618ce`、`"z"*17,36` `456d9fe779881945`、`"2"*49,3` `44c95638a82487f9`、`"1"*30,7` `4508dbdac7d7d799`、`"1"*1023,2` `7fe0000000000000`、`"1"*1024,2` Infinity、`"0x1ffffffffffffffffffffffff",16` `4600000000000000`、`"0"*1000+"z",36`=35；`parseInt("-0")`=-0；radix BigInt→TypeError；随机非 2 次幂 radix 对拍 ≥2000 例 0 diff；**不得**用 BigUint ties-even 统一实现。
8. **BigInt 比较/相等（§3.5.5）**：`0n` 对 `0.0001/1e-300/2^-11/2^-12` `< true == false`；`"12.5">0n`/`"-1.5"<0n`/`"1e3">0n`/`"Infinity">-1n` 四关系全 false；`9007199254740993n=="9007199254740993"` true 且 `>` false；`"0x10"==16n`、`""==0n`、`"+1"==1n`、`"-0x10"` invalid；`1n==true`、`0n==false`、`1n==null` false；`1n==[1]` true；BigInt↔Number 精确（`1e21==10n**21n` true、`9007199254740993n==9007199254740992` false）；≥2600 例专项差分 0 diff。
9. **隐式 ToNumber BigInt TypeError（§3.5.5(6)）**：`isFinite/isNaN`→global、`max/min`、`toFixed/toPrecision/toExponential` digits/BigInt（含 NaN x）、`parseInt` radix BigInt、`to_integer_or_infinity`、Value 版 Math 全抛 `"Cannot convert a BigInt value to a number"`；算术混用抛 `"Cannot mix BigInt and other types, use explicit conversions"`；`Number(1n)/String(1n)/Boolean(1n)/parseFloat(1n)/parseInt(1n)` 不抛；`to_number_value` 仍走 §3.2.4。
10. 原型方法 §3.6–3.8（含 BigInt 参数 TypeError 顺序、RangeError 文案、undefined vs null、全表锚）、`pow` 特殊值、JSON 数值、谓词/逻辑/数组 ToString 全过。
11. 补录用例（§6.3 A/B/C）落地并通过；若未录，验收报告明确标注未闭合不得 PASS。

---

## 8. OPEN-QUESTIONS（按 Lead 默认严格逐位复刻，已定/无悬空）

| # | 事项 | 裁定/落地 |
|---|---|---|
| Q1 | 超越函数实现路径 | **严格逐位复刻 V8**：内嵌 V8 12.9.202.28 `ieee754` 移植首选；`libm` 仅在 100k 定向 fuzz 全等后采用；std/libm 默认禁止。短期不可达则 blocking 升级 Lead/用户，不得放宽容差。 |
| Q2 | 精确十进制展开 bignum | 自写小 bignum 或锁版本 `num-bigint`；禁止 128-bit Decimal；覆盖 digits=100/指数 308 极端。 |
| Q3 | 最短数字串路径 | 否决 `{:e}`/`Display`；默认 `zmij 1.0.23`（lockfile 已有，MIT，新增直接依赖）+ ES 重排 + tie/100k 闸门。 |
| Q4 | `JsValue` / jsOnly | 统一 T1/T3 `JsValue`；Value adapter 必须通过全部 jsOnly；不实现原型链/自定义 valueOf。 |
| Q5 | RangeError/SyntaxError/TypeError 文案 | 逐字录 Node 23.4.0：三种 digits RangeError、`"NaN" is not valid JSON`、`Cannot convert a BigInt value to a number`、`Cannot mix BigInt and other types, use explicit conversions`、`Do not know how to serialize a BigInt`、`Cannot read properties of null/undefined (reading 'trade_type')`（后者归 launch-price）；错误对象携带 message，禁止 messageContains。 |
| Q6 | `$jsBigInt` 协议 | 已落地（`core-fixture-codec.cjs` encode/decode/validate 支持 `{-?}` 十进制串；fixture 输入侧使用）；输出同编码备用。无需再裁定。 |
| Q7 | `toString(radix)` | 不实现（基线零引用）。 |
| Q8 | fixture 补录 | 原 QA B1–B4 补录已入 6008 例；QA 验证新增 A/B/C 组（BigInt 比较/parseInt 分支 C/隐式 ToNumber TypeError）由集成层/QA 按 recorder 补录；未录前对应验收项不得勾选。 |
| Q9 | `parse_int` 大非 2 次幂 radix & FMA 平台 | **Lead 裁定严格 Node/V8 oracle（不做 divergence 放宽）**：按 §3.4 分块+FMA（阈值 0x071c71c7），基线与 fixture 锁定 Node v23.4.0 arm64（V8 fdlibm/fmadd）；x86_64/其它平台 Node 若因编译不收缩 FMA 出现 1 ulp 差异，需在 182 按同一 oracle 复核并在验收报告记录平台；不得把期望改成正确舍入值。 |
| Q10 | BigInt 比较/相等与隐式 ToNumber | **Lead 裁定严格 JS 语义**：BigInt↔String 走 `StringToBigInt`（非法→false/不可比）；BigInt↔Number 精确数学比较（含 0n 对极小正小数非整数）；BigInt 隐式 ToNumber 抛 TypeError（不转 Number），显式 `Number(BigInt)` 合法；算术混用抛 mix TypeError。无剩余裁量。 |

---

## 9. 关联文件（绝对路径）

- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`
- QA 预审：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-core-leaves.md`
- **QA 实现验证报告**：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-core-leaves-verification.md`（B1/B2/N1/N3 修正依据）
- 下游 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/launch-price.md`、`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`
- 编码/比较协议：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/core-pure-modules.md`（§13.0.1）、`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/core-fixture-codec.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/compare.cjs`
- 目标 fixture：`/Users/nobody1/Desktop/Codes/richer-js/rust/fixtures/core/js-numeric.json`（**6008 例**）；录制器 `/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/record-core-leaf-fixtures.cjs`
- 被测实现（QA 验证对象）：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/jsnum.rs`、`jsnum/{value,bigint,parse,string_to_number,number_to_string,to_fixed,math,transcendentals}.rs`
- 目标 JS 语义参照：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/cheat-state-builder.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/buy-point-state-builder.js`
- 测试锚：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_launch_price_p0.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_fa_backtest_speedups.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_current_vs_launch_factor.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_fourmeme_fa_factors.cjs`
