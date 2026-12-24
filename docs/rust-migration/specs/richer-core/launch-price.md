# M1-CORE 叶子规格：`richer-core::launch_price`（`launch-price.js` 全量）

- 任务：rm-js-archaeologist（M1-CORE-LEAVES / 依赖拓扑第 2 项）；**本版已按 QA 预审 `docs/rust-migration/gates/qa-m1-spec-review-core-leaves.md` §2 与 QA 实现验证 `docs/rust-migration/gates/qa-m1-core-leaves-verification.md`（B2 floor BigInt / N3 隐式 ToNumber BigInt 等）逐条修正**
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；Node `v23.4.0` / V8 `12.9.202.28-node.11`；rustc `1.100.1`
- 目标 crate：**`richer-core`**（仅依赖同 crate `jsnum`；不依赖任何其它 crate/JS 模块）
- 对应台账：`docs/rust-migration/ledger.json` → `core.launch-price`（M1）
- 已录制 fixture：**`rust/fixtures/core/launch-price.json`**（**228 例**，§6 对齐；QA 补录后现状）
- 关联测试：`test/_test_launch_price_p0.cjs`（`test-matrix.json` 当前 `suggestedCrate: richer-analysis`，按依赖裁定 §4.1 应改为 `richer-core`；本 spec 不改台账）

> **前置硬条件（QA B1）**：本模块**只有在 `jsnum::number_to_string` 通过 tie 反例 + ≥100k 随机位型 fuzz（`js-numeric.md` §3.1.1/§7.3）之后才能宣布对拍通过**；且 `fitFlapP0Bnb` 的 `loss` 依赖 `jsnum::log` 通过 ≥100k V8 位级闸门（`js-numeric.md` §3.12/§7.4）。`String(token_amount)` 一旦在 tie 上错 1 个数字，seed 文本改变 → PRNG 流全变 → P₀ 位级完全不同（非容差问题）。

---

## 1. 范围与导出清单

### 1.1 JS 公开导出（`src/market-analysis/launch-price.js` L208–216，文件 216 行）

| # | 导出 | 类型 | 说明 |
|---|---|---|---|
| 1 | `FOURMEME_LAUNCH_PRICE_BNB` | number 常量 | `4496173469e-18`（L43） |
| 2 | `FLAP_LAUNCH_PRICE_BNB` | number 常量 | `6.14 / (107036752 + 1e9)`（L46） |
| 3 | `FOURMEME_P0_MAXRAISING_COEF` | number 常量 | `3.1888e-10`（L97） |
| 4 | `resolveLaunchPriceBnb(platform, quoteToken)` | `(any, any) -> number\|null` | L56 |
| 5 | `floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb)` | `(any, any) -> any\|null` | L69 |
| 6 | `p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate)` | `(any, any) -> number\|null`（正 BigInt `quoteBnbRate` 抛混合 TypeError） | L107 |
| 7 | `fitFlapP0Bnb(ticks)` | `(any) -> number\|null` | L131–206 |

### 1.2 JS 内部 helper（未导出，必须实现并单测/受审计录制）

| 名称 | JS 行号（基线实测） | Rust 对应 |
|---|---|---|
| `mulberry32(a)` | L114–120 | `pub struct Mulberry32`（§3.4；建议暴露 `new_i32` + `from_js_value`） |
| 预抽标量数组循环 | L138–149 | `fit.rs` 输入展开（§3.5.3） |
| `loss(R,h,lb,ls,cutoff)` 闭包 | L153–172 | `fn loss(scalars, r, h, lb, ls, cutoff) -> f64` |
| 种子折叠循环 | L174–177（`rnd` L178） | `fn seed_from_ticks(ticks) -> i32` |
| 坐标下降主循环 | L183–204，返回 L205 | `fit_flap_p0_bnb` |

### 1.3 调用端契约（实现归 `richer-fa` T4a；行号为基线实测）

| 调用端 | JS 位置 | 语义摘要 |
|---|---|---|
| FA `_perTokenLaunch(state)` | `FourMemeFactorAggregator.js` L1685 | `ignoreLaunchPriceBnb===true` → `resolve(platform, quoteToken)`；否则 `state.launchPriceBnb > 0` → 它；否则 `resolve` |
| FA `_fitFlapP0(ticks)` | L1697–1718 | 无 `flapP0CachePath` 直调 `fitFlapP0Bnb`；有路径走 sha1 缓存（§4） |
| FA `_loadFlapP0Cache()` | L1722–1744 | 缓存文件加载/容错（§4） |
| FA `setLaunchPriceBnb(tokenAddress, p0Bnb)` | L1754 | 非空 token && `p0Bnb > 0`；仅存在 state 且 `!(state.launchPriceBnb > 0)` 才写（write-once） |
| FA flap 惰性拟合触发 | L2841–2852 | `!ignoreLaunchPriceBnb && platform==='flap' && !(launchPriceBnb>0) && _launchFitTicks.length<35 && tokenAmount>0`；满 35 调 `_fitFlapP0`，**无论成败清空缓冲**；`p0 != null && p0 > 0` 才落 `launchPriceBnb` |
| FA `_floorLaunchPriceBnb` 调点 | `_floorLaunchPriceBnb(` 行：6551、6967、9314、9333、9354、9363、9435、9519、10370、10743、10761、10883、10902、11482（`this._perTokenLaunch(state)` 在紧邻下一行/同行的 6552、6968、9315、9334、9355/9364、9436、9520、10371、10744、10762、10884、10903、11483） | `floorLaunchPriceBnb(perTokenLaunch, state._minRelPriceBnb \|\| state._firstBuyPriceBnb)`；部分点 `?? state._relFirstPriceBnb` 兜底 |
| four.meme collector | `src/collectors/fourmeme-ankr-ws-collector.js` L953–955（require L26） | `p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate)`；非 null 才 `setLaunchPriceBnb(String(token).toLowerCase(), p0)` |
| cheat-snapshot / buy-point-snapshot（M3） | `cheat-snapshot.js` L1383–1392、L2047–2049；`buy-point-snapshot.js` L858–898 | `tokenMeta.launchPriceBnb > 0 ? 它 : resolveLaunchPriceBnb(...)` → `floorLaunchPriceBnb(const, minRel)` |

> 行号采用「函数/符号锚 + 基线行号」双写；实现/QA 复审以符号名为准（JS 源文件基线 `093732b3` 干净，行号即基线）。

### 1.4 非目标

- 不实现 FA 状态机/缓存文件 I/O/collector RPC；不改变任何常量/初值/迭代次数/运算顺序。

---

## 2. 精确常量（Node 23.4.0 实测）

| 常量 | JS 表达式（行号） | `String(v)` | `toPrecision(17)`（仅精确值文本，非 String()） | bits big-endian |
|---|---|---|---|---|
| `FOURMEME_LAUNCH_PRICE_BNB` | `4496173469e-18`（L43） | `4.496173469e-9` | `4.4961734689999996e-9` | `3e334f98528da557` |
| `FLAP_LAUNCH_PRICE_BNB` | `6.14 / (107036752 + 1e9)`（L46） | `5.546337995470633e-9` | `5.5463379954706326e-9` | `3e37d2435bacbcee` |
| `FOURMEME_P0_MAXRAISING_COEF` | `3.1888e-10`（L97） | `3.1888e-10` | `3.1887999999999999e-10` | `3df5e9cbd963978f` |

```rust
pub const FOURMEME_LAUNCH_PRICE_BNB: f64 = f64::from_bits(0x3e334f98528da557);
pub const FLAP_LAUNCH_PRICE_BNB: f64 = 6.14_f64 / (107036752.0_f64 + 1e9_f64); // bits == 0x3e37d2435bacbcee
pub const FOURMEME_P0_MAXRAISING_COEF: f64 = f64::from_bits(0x3df5e9cbd963978f);
```

**文本形式约定（QA §2.3 勘误）**：fixture 中数值字段为 JSON number（+ `bits_be`）；仅 `cache_line`/`cache_fingerprint` 的字符串按 `String(x)`（JS 最短往返）生成；上表 `toPrecision(17)` 列只是精确值说明，**不得**当 `String()` 使用（例：`String(7.9377775096150861e-9)="7.937777509615086e-9"`、`String(6.1749921092160566e-9)="6.174992109216057e-9"`）。

---

## 3. 逐函数语义

### 3.1 `resolveLaunchPriceBnb(platform, quoteToken)`（L56）

```js
if (platform === 'fourmeme') return FOURMEME_LAUNCH_PRICE_BNB;
if (platform === 'flap') return FLAP_LAUNCH_PRICE_BNB;
return null;
```

- 严格 `===`（区分大小写、不做类型转换）；`quoteToken` 完全不参与返回值。
- 实测（fixture `lp-resolve-001..023` + `001b`，共 24 例）：`'fourmeme'`→FM；`'flap'`→FL（任意 quoteToken：`"0xquote"`/`null`/`undefined`/`""`/省略）；`'gang'`/`'FOURMEME'`/`'Flap'`/`'flap '`/`' fourmeme'`/`''`/`null`/`undefined`/`123`/`true`/`{}`/`[]`/`'0xabc'`/`'FLAP'` → `null`。
- Rust：`pub fn resolve_launch_price_bnb(platform: Option<&str>, quote_token: Option<&str>) -> Option<f64>`；非字符串 platform（`Value true/{}`/`[]`）同样 `None`。`None` 对应 JS `null`。

### 3.2 `floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb)`（L69）

```js
if (launchConstBnb === null || !(launchConstBnb > 0)) return null;
if (minRelPriceBnb != null && minRelPriceBnb > 0 && minRelPriceBnb < launchConstBnb) {
  return minRelPriceBnb;
}
return launchConstBnb;
```

精确分支（**QA 验证 B2/N3 修正：必须支持 BigInt 与 JS 比较规则，不能只按 f64 语义**）：
1. `launchConstBnb === null`（只捕获 null；undefined 由 `!(undefined>0)` 捕获）或 `!(launchConstBnb > 0)` → `null`：
   - Number：`0/-0/负数/NaN` → null；`Infinity` 通过。
   - **BigInt**：`-1n/0n` → null（`-1n > 0` false）；`1n`（任意正 BigInt）→ 通过（BigInt↔Number 0 关系比较，不抛，见 `js-numeric.md` §3.5.5）。
   - String/Boolean/Null/Undefined/Object：按 JS 关系比较（转 Number/ToPrimitive）；`''`/`'0'`/`false`/`'abc'`/`undefined`/`NaN` → null；`'4.5e-9'`/`true` 通过。
2. `minRelPriceBnb != null` 且 `minRelPriceBnb > 0` 且 **严格 `<`** `launchConstBnb` → 返回 `minRelPriceBnb` **原值**：
   - `minRel > 0`：BigInt 与 Number 0 比较（`1n>0` true、`0n>0` false、`-1n>0` false，不抛）；String→Number；Boolean→Number。
   - **`minRel < launchConstBnb` 是 JS `<`，当两侧涉及 BigInt 时按 `js-numeric.md` §3.5.5**：
     * BigInt ↔ BigInt：精确有符号比较。
     * BigInt ↔ String 或 String ↔ BigInt：**StringToBigInt**（§3.5.5：十进制可选 `+/-`、无符号 `0x/0b/0o`、空白、空串→0n；非法串→不可比/false）；**不成功则 `<` 为 false**。
     * BigInt ↔ Number：精确数学值比较（含非整数、±Infinity、NaN→false；不抛）。
     * BigInt ↔ Boolean：Boolean→Number（0/1）后比较；BigInt ↔ Null：null→0；BigInt ↔ Undefined：→NaN→false；Object→ToPrimitive 后重试。
     * 其余（非 BigInt）两侧按 ToNumeric/ToPrimitive 常规比较。
   - **返回值永远是原 `minRel` 对象**（可能是 BigInt、字符串、布尔、数字），不是转换后的值。
3. 否则返回 `launchConstBnb` **原值**（可能是 BigInt/字符串/布尔/数字/null 不可能在此）。

**BigInt 强转实测（QA 验证 B2，全部 Node v23.4.0 实测；必须加入 fixture §6.3）**：

| 输入 `(launchConst, minRel)` | 返回（原值类型） | 说明 |
|---|---|---|
| `(1n, "2e-9")` | **`1n`（BigInt）** | `"2e-9">0`→Number 2e-9>0 true；`"2e-9"<1n`→StringToBigInt 失败→false；返回 launchConst `1n`（**QA 验证反例：不得返回 `"2e-9"`**） |
| `(2n, "1")` | `"1"`（String） | StringToBigInt("1")=1n <2n true |
| `(2n, "3")` | `2n` | `"3"`→3n <2n false |
| `(1n, "0")` / `(1n, "-1")` / `(1n, "1e0")` / `(1n, "1.0")` / `(1n, "+2")` / `(1n, "-2")` / `(1n, " 2 ")` / `(1n, "10n")` / `(1n, "")` / `(1n, "   ")` | `1n` | `minRel >0` 可能真/假，但 `< 1n` 均 false（非法或 ≥1n 或空串=0n） |
| `(1n, "0x2")` / `(1n, " 2 ")` | `1n` | `"0x2">0` 转 Number 2>0 true；`"0x2"<1n` 2n<1n false |
| `(3n, "0x2")` / `(20n, "0x10")` | `"0x2"` / `"0x10"`（String） | StringToBigInt 成功且小于 launchConst |
| `(30n, "0b10")` / `(30n, "0o10")` | `"0b10"` / `"0o10"` | 2n/8n <30n |
| `(1n, 1n)` / `(1n, 0n)` / `(2n, 1n)` / `(10n, 20n)` / `(10n, 10n)` / `(10n, 9n)` | `1n` / `1n` / `1n` / `10n` / `10n` / `9n` | BigInt↔BigInt 精确；`1n<1n` false 返回 launchConst |
| `(1n, true)` / `(2n, true)` / `(1n, false)` | `1n` / `true`（Boolean）/ `1n` | true→ToNumber 1；`1<2n` true 返回原 `true`；false→0 |
| `(1n, null)` / `(1n, undefined)` / `(1n, NaN)` / `(1n, Infinity)` / `(1n, -Infinity)` | 均 `1n` | null→0；undefined/NaN→不可比；Infinity 不小于 1n |
| `(1n, 0.5)` / `(1n, 0.0001)` / `(1n, 1.5)` | `0.5` / `0.0001` / `1n` | BigInt↔Number 精确：0.5<1n true；1.5<1n false |
| `(2n, 1)` / `(2n, 1.999)` / `(2n, 2.0001)` | `1` / `1.999` / `2n` | Number 原值返回 |
| `(-1n, "2e-9")` / `(0n, "2e-9")` / `(1n, "2e-9")` | `null` / `null` / `1n` | `launchConst >0` 对 BigInt 用关系比较 |

**原有非 BigInt quirk（保留，12 例 `jsOnly`）**：`('4.5e-9', 0) → '4.5e-9'`；`('4.5e-9','1e-9') → '1e-9'`；`(4.5e-9,'1e-9') → '1e-9'`；`(true,1e-9) → 1e-9`；`(true,0) → true`；`(true,2e-9) → 2e-9`；`(true,'x') → true`；`('1','2') → '1'`；`(false,1e-9) → null`；`('',1e-9) → null`；`('0',1e-9) → null`；`('abc',1e-9) → null`；`(1,0.5) → 0.5`。
- **Rust 接口（修正）**：
  - `pub fn floor_launch_price_bnb(launch_const_bnb: Option<f64>, min_rel_price_bnb: Option<f64>) -> Option<f64>`：业务 typed 路径（不含 BigInt/字符串/布尔），不得用于 quirk 对拍。
  - `pub fn floor_launch_price_bnb_value(launch_const_bnb: &JsValue, min_rel_price_bnb: &JsValue) -> JsValue`：**必须返回原值（含 BigInt/String/Bool/Number/Null）**；内部用 `jsnum` 的 JS `<` / `>` 与 `string_to_bigint` 规则（BigInt↔String 必经 StringToBigInt，不得转 f64），不得 panic/抛（除非未来支持 Symbol）；必须通过 fixture 12 个 jsOnly quirk 例 + §6.3 新增 BigInt 例；`BigInt` 输出用 `{"$jsBigInt":"..."}` 编码。
- **现有 43 例全表（`lp-floor-001..043`）**：`001..024`、`036`、`038..043` 同前版实测（`001 (null,1e-9)→null` … `043 (-Infinity,1e-9)→null`）；`025..035,037` 12 个 `jsOnly` quirk 见上。**BigInt 例未在现有 43 例中，按 §6.3 补录。**

### 3.3 `p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate)`（L107）

```js
if (maxRaisingWei == null || !(Number(maxRaisingWei) > 0)) return null;
if (quoteBnbRate == null || !(quoteBnbRate > 0)) return null;
return Number(maxRaisingWei) * FOURMEME_P0_MAXRAISING_COEF / 1e18 * quoteBnbRate;
```

1. `maxRaisingWei == null`（null/undefined）或 `!(Number(maxRaisingWei) > 0)` → null：
   - BigInt → 按 `jsnum` §3.2.4 最近偶数舍入；`10n**400n` → `Infinity > 0` true → 通过并最终返回 `Infinity`。
   - 字符串 → `jsnum::string_to_number`（含空白/hex/十进制；`''`→0→null；`'abc'`→NaN→null；`'  0x10 '`→16）。
   - `true`→1 通过；`false`→0 null；`NaN`→null。
2. `quoteBnbRate == null` 或 `!(quoteBnbRate > 0)` → null；`quoteBnbRate` 未显式 `Number()`：
   - Number/字符串数字/Boolean：`> 0` 按 ToNumber（`'0.5'`→0.5、`true`→1、`Infinity` 通过、`NaN`/`'abc'`/负数/0 → null）。
   - **BigInt**：`quoteBnbRate > 0` 是 BigInt↔Number 关系比较（**不抛**）：`0n`/负 BigInt → `!(>0)` true → 返回 `null`（乘法不执行）；**正 BigInt 通过 guard 后进入第 3 步乘法 → 抛 `TypeError("Cannot mix BigInt and other types, use explicit conversions")`**（实测 `p0BnbFromMaxRaising(14100000000000000000n, 10n)`、`(14100000000000000000n, 1n)`、`(1n, 1n)` 均抛；`(…, 0n)`/`(…, -1n)` → null；`maxRaisingWei` 先失败（`0n`/`null`/`NaN`）时直接 null 不抛）。
3. 运算顺序严格左结合：`((Number(maxRaisingWei) * FOURMEME_P0_MAXRAISING_COEF) / 1e18) * quoteBnbRate`；`quoteBnbRate` 为正 BigInt 时最后一步 number×BigInt 触发上述混合 TypeError（不是转换为 Number）。

实测（fixture `lp-p0-001..072`，含 `$jsBigInt`；现有 72 例无 quoteBnbRate BigInt，按 §6.3 补录）：

| maxRaisingWei | quoteBnbRate | 结果（bits） |
|---|---|---|
| `$jsBigInt "14100000000000000000"` | `1` | `4.496208e-9` (`3e334fa20ac62a5d`) |
| `$jsBigInt "10000000000000000000000"` | `0.002173913043478261` | `6.932173913043478e-9` (`3e3dc6017da05bd6`) |
| `'14100000000000000000'` / `14100000000000000000` | `1` | 同 `4.496208e-9` |
| `'  0x10 '` | `1` | `5.10208e-27` (`3a7943a79f4bbfb5`) |
| `$jsBigInt "123456789012345678901234567890"` | `1.23` | `48.42251808271584` (`4048361512919dd8`) |
| `$jsBigInt "1000...000"`（400 位，10^400） | `1` | `Infinity` (`7ff0000000000000`) |
| `$jsBigInt "1"` | `0.5` | `1.5944e-28` (`3a2943a79f4bbfb5`) |
| `$jsBigInt "9007199254740993"` | `1` | `2.8722156983518075e-12` (`3d8943a79f4bbfb5`) |
| `Number.MAX_VALUE` | `1` | `5.732483868448952e+280` (`7a3943a79f4bbfb4`) |
| `true` | `1` | `3.1888e-28` (`3a3943a79f4bbfb5`) |
| `1` | `Infinity` | `Infinity` |
| `1` | `'0.5'` | `1.5944e-28` |
| `0n`/`''`/`'abc'`/`-1n`/`NaN`/`null`/`undefined` | `1` | `null` |
| `14100000000000000000n` | `0`/`null`/`undefined` | `null` |
| `14100000000000000000n` | `10n` / `1n`（补录） | **抛 `TypeError("Cannot mix BigInt and other types, use explicit conversions")`** |
| `1n` | `1n`（补录） | 抛同上 mix TypeError |
| `14100000000000000000n` | `0n` / `-1n`（补录） | `null`（guard 先拒，不抛） |
| `0n` / `null` | `10n`（补录） | `null`（maxRaising 先拒，不抛） |
| `14100000000000000000n` | `true` / `'10'` | `4.496208e-9` / `4.496208e-8`（非 BigInt 强制转换） |

Rust 输入类型：`JsValue`（或 `JsBigNumber { BigInt(String), Number(f64), Str(String), Bool(bool), Null, Undefined }`）；`$jsBigInt` 按 §6.1 编码；`maxRaisingWei` 必须走显式 `Number(maxRaisingWei)`（`jsnum::to_number_value`，BigInt 合法舍入）；`quoteBnbRate` 的 `>0` 走 JS 关系比较，乘法一步须按 JS 语义对「正 BigInt」抛 `TypeError("Cannot mix BigInt and other types, use explicit conversions")`；返回类型改为 **`Result<Option<f64>, JsTypeError>`**（或 `Option<f64>` + 单独 Value 入口返回 Result；typed 业务路径可保留 `Option<f64>` 但不得吞掉 Value 路径的 throw）。`Infinity` 合法返回 `Some(inf)`。

### 3.4 `mulberry32(a)`（L114–120）

```js
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
```

逐步语义：
1. 首次调用 `a |= 0`：ToInt32（`NaN/undefined/null/±Infinity/0.5/0→0`；`4294967296/4294967297→0/1`；`-1/4294967295/-4294967297→-1`；`"17"→17`；`1.5→1`；`-1.5→-1`）。构造时先做 ToInt32 与首次调用时做等价（无外部可观测状态）。
2. `a = (a + 0x6D2B79F5) | 0`（`0x6D2B79F5=1831565813`；double 相加精确后 ToInt32，等价 int32 `wrapping_add`）。
3. `t = Math.imul(a ^ (a >>> 15), 1 | a)`：`>>>` 为 u32 逻辑右移；`^`/`|` 为 int32；`imul` = ToUint32 相乘取低 32 位后按 int32。
4. `t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t`（加法在 double 精确 ≤ 2^32 量级，随后 `^` ToInt32）。
5. 返回 `((t ^ (t >>> 14)) >>> 0) / 4294967296`（u32 / 2^32 精确，范围 `[0,1)`）。

**对外 API（QA B4 + QA 验证 BigInt 语义修正）**：JS 未导出但 fixture op `mulberry32` 必须可测；Rust 导出：
```rust
pub struct Mulberry32 { a: i32 }
impl Mulberry32 {
    pub fn new_i32(seed_i32: i32) -> Self;          // 已 ToInt32 的种子
    pub fn from_js_value(seed: &JsValue) -> Result<Self, JsTypeError>; // 对齐 `a |= 0`：ToNumeric；BigInt→mix TypeError
    pub fn next_f64(&mut self) -> f64;
    pub fn next_u32(&mut self) -> u32;              // Math.floor(next_f64()*2^32) 精确等价
}
```
- `a |= 0` 是位运算，操作数做 **ToNumeric** 而非 ToNumber：Number/String/Bool/Null/Undefined 走 ToNumber→ToInt32；**BigInt 种子与 Number 0 混合 → 抛 `TypeError("Cannot mix BigInt and other types, use explicit conversions")`**（实测 `mulberry32(1n)()`、`mulberry32(0n)()` 均抛该文案）。故 `from_js_value` 返回 `Result`，不得用显式 `Number(BigInt)` 吞掉。
- fixture harness 走 `from_js_value`：`"17"`→17、`null`→0、`undefined`→0、`NaN`/`±Infinity`→0、`0.5`→0、`1.5`→1、`-1.5`→-1、`4294967297`→1、`-4294967297`→-1；BigInt 种子补录 `$jsThrow`（§6.3）。

实测（fixture `lp-mulberry32-001..022`，全部 `count:4`；下表给 `seed_i32` 与前 3 个 u32，第 4 个及 `f64_bits_be[4]` 见 fixture）：

| id | seed 输入 | seed_i32 | u32[0..3] |
|---|---|---:|---|
| 001 | `0` | 0 | `1144304738, 1416247, 958946056` |
| 002 | `1` | 1 | `2693262067, 11749833, 2265367787` |
| 003 | `-1` | -1 | `3850105811, 813802916, 3073704848` |
| 004 | `4294967295` | -1 | 同 003 |
| 005 | `4294967296` | 0 | 同 001 |
| 006 | `NaN` | 0 | 同 001 |
| 007 | `696778` | 696778 | `4217061222, 172430807, 3205568762` |
| 008 | `775375` | 775375 | `681777991, 1454962765, 2961554572` |
| 009 | `18010` | 18010 | `748353811, 3670272258, 1325482709` |
| 010 | `379222` | 379222 | `1835804985, 668765753, 2686970425` |
| 011 | `2147483647` | 2147483647 | `1842962257, 546041740, 1654754255` |
| 012 | `-2147483648` | -2147483648 | `3524353788, 1924613307, 3365584844` |
| 013 | `1.5` | 1 | 同 002 |
| 014 | `-1.5` | -1 | 同 003 |
| 015 | `"17"` | 17 | `2908338376, 827455176, 2282276500` |
| 016 | `undefined` | 0 | 同 001 |
| 017 | `null` | 0 | 同 001 |
| 018 | `Infinity` | 0 | 同 001 |
| 019 | `-Infinity` | 0 | 同 001 |
| 020 | `0.5` | 0 | 同 001 |
| 021 | `4294967297` | 1 | 同 002 |
| 022 | `-4294967297` | -1 | 同 003 |

（`f64_bits_be` 锚例：seed 0 首值 `0.26642920868471265` bits `3fd10d2d18800000`；seed 1 首值 `0.6270739405881613` bits `3fe410fd5e600000`；seed 696778 首值 `0.981861078646034` bits `3fef6b67ecc00000`；完整数组以 fixture 为准。）

Rust 参考实现：

```rust
impl Mulberry32 {
    pub fn from_js_value(seed: &JsValue) -> Self {
        Self { a: jsnum::to_int32(jsnum::to_number_value(seed)) }
    }
    pub fn new_i32(a: i32) -> Self { Self { a } }
    pub fn next_u32(&mut self) -> u32 {
        self.a = self.a.wrapping_add(0x6D2B79F5u32 as i32);
        let a = self.a;
        let t0 = (a ^ ((a as u32 >> 15) as i32)).wrapping_mul(1 | a);
        let t1 = t0.wrapping_add((t0 ^ ((t0 as u32 >> 7) as i32)).wrapping_mul(61 | t0));
        let t = t1 ^ t0;
        (t ^ ((t as u32 >> 14) as i32)) as u32
    }
    pub fn next_f64(&mut self) -> f64 { self.next_u32() as f64 / 4294967296.0 }
}
```
（`to_int32` 先把 ToNumber 结果按 JS ToInt32，处理 `NaN/Inf/小数/大数`。）

### 3.5 `fitFlapP0Bnb(ticks)`（L131–206）

#### 3.5.1 输入契约：必须支持 JS 值语义的 `FitTickValue`（QA B3）

`fitFlapP0Bnb` 只接受数组类型（`Array.isArray`）且 `length ≥ 2`，否则返回 `null`（`[]`、单元素、`null`、`undefined`、`{length:2}`、字符串、数字、对象、布尔均 `null`；fixture `lp-fit-013a..i`）。

元素形状（4 字段）：`trade_type / bnb_amount / token_amount / price_bnb`。**字段不做校验/预转换**，按 JS 强转语义使用：
- `trade_type`：严格 `=== 'buy'`；`'BUY'`/缺失/`null`/其它（**含 BigInt**，如 `trade_type:1n` 不等于 `'buy'` 且不抛）→ 卖分支（`lp-fit-012`；`trade_type=1n` 实测输出与 sell 分支相同 `5.658242017999786e-9`）。
- `bnb_amount / token_amount / price_bnb`：任意 `JsValue`（含 number、字符串、缺失/`undefined`、`null`、`NaN`/`±Infinity`、数组/对象、**BigInt**）。
  - **seed** 用 `String(字段)`（`jsnum::to_string_value`）：`"1e7"`（字符串）的 `String` 是 `"1e7"`，而数字 `1e7` 是 `"10000000"`；`undefined`→`"undefined"`，`null`→`"null"`，`NaN`→`"NaN"`，`Infinity`→`"Infinity"`，`-0`→`"0"`，BigInt→十进制串（`String(1n)="1"`，合法不抛）。**因此字符串 `"1e7"` 与数字 `1e7` 产生不同 seed → 不同 P₀**（实测：seed `121003` vs `614913`；P₀ `5.468738086383598e-9` vs `5.481268760417286e-9`，fixture `lp-fit-str-001`）。
  - **loss 算术**：JS 源码对字段做**算术运算符**（`lb * g`、`ls * g`、`eth + ...`、`ds / tok`、`post / px`）。对普通值等价于 `ToNumber`（字符串 `"1e7"` 转 10000000；`null`→0；`undefined`/缺失/对象→NaN；数组→ToString 后 Number；可在预抽后转一次 f64，但 seed 必须用原始值 `to_string_value`）。**对 BigInt 字段：`number * BigInt`/`number / BigInt` 抛 `TypeError("Cannot mix BigInt and other types, use explicit conversions")`**（实测 `bnb_amount/token_amount/price_bnb` 任一为 BigInt 均抛，含第二 tick 才出现 BigInt 的情形；`loss` 计算在 seed 之后，抛错前 seed 已算但无副作用）→ Value 路径返回 `Err(JsTypeError(MIX))`；**不得**用 `to_number_value(BigInt)` 转数或静默返回初值。trade_type BigInt 不抛（不走算术）。
- 元素为 `null`/`undefined` 时，JS 预抽循环读取 `t.trade_type` 抛 `TypeError`（Node 23.4.0 实测逐字文案）：
  - `[null, …]` → `"Cannot read properties of null (reading 'trade_type')"`（`lp-fit-014a`）
  - `[undefined, …]` → `"Cannot read properties of undefined (reading 'trade_type')"`（`lp-fit-014b`）
  - 其它原始值元素（数字/字符串/布尔）在 JS 里属性读取为 `undefined`（不抛），如需完全保真可在 Value adapter 实现；非对象/数组元素的异常与行为须与 JS 一致。

Rust 建议接口（同时保留 typed 快路径与全量 Value 路径，**Value 路径为契约主路径**）：

```rust
pub struct FitTickValue {                    // 各字段为 jsnum::JsValue（缺失属性 = Undefined）
    pub trade_type: JsValue,
    pub bnb_amount: JsValue,
    pub token_amount: JsValue,
    pub price_bnb: JsValue,
}
pub fn fit_flap_p0_bnb_values(ticks: &[JsValue]) -> Result<Option<f64>, JsTypeError>;
// 可选 typed 快路径（仅数值字段；内部复用同一 loss/循环）：
pub fn fit_flap_p0_bnb_typed(ticks: &[FitTickF64]) -> Option<f64>;
```
fixture `lp-fit-001..017b`（含 `{}` 缺字段、`NaN`、字符串字段、`null` 元素）与 `lp-cache-fp-003..006` 必须通过 Value 路径执行；typed 快路径只能作为数值输入的优化，不得作为唯一实现（否则 QA 指出的字符串/缺失 coercion 无法对拍）。

#### 3.5.2 种子推导（L174–178）

```js
let seed = 0;
for (const c of String(ticks[0].price_bnb) + '|' + String(ticks[0].token_amount)) {
  seed = (seed * 31 + c.charCodeAt(0)) % 1000003;
}
```
- 拼接文本 = `to_string_value(price_bnb) + "|" + to_string_value(token_amount)`（§3.5.1；seed 对两字段敏感；`trade_type`/`bnb_amount` 不参与）。
- JS `for...of` 按 Unicode code point 迭代，`charCodeAt(0)` 取该 code point 的**首个 UTF-16 code unit**（普通 BMP/ASCII 等价码点；星形平面字符取高代理位）。Rust 精确实现：
  ```rust
  for ch in s.chars() {
      let unit = ch.encode_utf16(&mut [0u16; 2])[0] as i64;
      seed = (seed * 31 + unit) % 1000003;
  }
  ```
- `seed` 恒 `0..=1000002` 精确整数；`%` 非负。
- 实测：B1 `"5.726635762198851e-9|17566378.978682518"` → `696778`；B2 `"8.151141501161056e-9|12286500.42484653"` → `775375`；2-tick `"5.5e-9|10000000"` → `614913`；mkTicks(1) `"5.5e-9|9090909090909.092"` → `18010`；mkTicks(1.0001) `"5.5005499999999996e-9|9090909090909.092"` → `379222`；`{}` 缺字段 `"undefined|undefined"` → `468039`；全零 `"0|0"` → `50020`；price 0 `"0|10000000"` → `883824`；token 0 `"5.5e-9|0"` → `235294`；字符串 `"1e7"` `"5.5e-9|1e7"` → `121003`；tie `"5.5e-9|100788681828100.62"` → `644647`。

#### 3.5.3 预抽标量（L138–149）

```js
const n = ticks.length;
const buyA = new Array(n), gA = new Array(n), tokA = new Array(n), pxA = new Array(n);
for (let i = 0; i < n; i++) {
  const t = ticks[i];
  buyA[i] = t.trade_type === 'buy';
  gA[i] = t.bnb_amount; tokA[i] = t.token_amount; pxA[i] = t.price_bnb;
}
```
- 此循环先于 `loss`/seed（`t` 为 null/undefined 时在此抛 TypeError；`lp-fit-014a/b`）。
- `buyA[i]` 严格字符串 `'buy'`；其余字段保留 `JsValue` 供 seed ToString 与 loss ToNumber。
- 注意 `Array(length)` 洞：JS `for (let i=0;i<n;i++) ticks[i]` 读洞为 `undefined` → 读取 `undefined.trade_type` 抛 TypeError（`[ , ,]` 形式；fixture 未录，可作为补充）。

#### 3.5.4 `loss(R, h, lb, ls, cutoff)`（L153–172）

```js
const loss = (R, h, lb, ls, cutoff) => {
  if (!(R > 0 && h > -1e9 && lb > 0.5 && lb < 1.5 && ls > 0.5 && ls < 1.5)) return 1e18;
  const N0 = 1e9 + h, k = N0 * R;
  let eth = 0, N = N0, s = 0;
  for (let i = 0; i < n; i++) {
    const isBuy = buyA[i];
    const g = gA[i];
    const de = isBuy ? lb * g : ls * g;
    eth += (isBuy ? de : -de);
    const N2 = k / (eth + R);
    const ds = isBuy ? N - N2 : N2 - N;
    const post = k / (N2 * N2);
    const e1 = Math.log(ds / tokA[i]);
    const e2 = Math.log(post / pxA[i]);
    s += e1 * e1 + e2 * e2 * 4;
    N = N2;
    if (i < n - 1 && s >= cutoff) return s;
  }
  return s;
};
```

逐项不可变点：
1. 守卫 `!(R>0 && h>-1e9 && lb>0.5 && lb<1.5 && ls>0.5 && ls<1.5)` → 返回字面量 **`1e18`**（可精确表示为 f64，bits `43abc16d674ec800`；不得改 Infinity）；NaN 任一 → 1e18；严格不等边界（`h == -1e9` 拒；`lb/ls == 0.5/1.5` 拒）。
2. `N0 = 1e9 + h`；`k = N0 * R`；`eth = 0.0`、`N = N0`、`s = 0.0`（f64）。
3. 每 tick（i 升序）：
   - `g = to_number_value(raw_g)`；`tok = to_number_value(raw_tok)`；`px = to_number_value(raw_px)`（等价于 JS 算术中的隐式 ToNumber；预抽后一次性转换也等价，但 `s` 的运算顺序不受影响）。
   - `de = if is_buy { lb * g } else { ls * g }`
   - `eth += if is_buy { de } else { -de }`（保持 `+ (-de)`）
   - `N2 = k / (eth + R)`
   - `ds = if is_buy { N - N2 } else { N2 - N }`
   - `post = k / (N2 * N2)`
   - `e1 = jsnum::log(ds / tok)`；`e2 = jsnum::log(post / px)`（**`jsnum::log` 位级 V8 闸门未通过前本函数不得验收**）
   - `s += e1 * e1 + e2 * e2 * 4.0`（左结合 `(e1*e1) + ((e2*e2)*4)`；禁止 `4.0*e2*e2`、`mul_add`/FMA）
   - `N = N2`
   - `if i < n - 1 && s >= cutoff { return s; }`（最后一项不剪枝；`NaN >= cutoff` false；`Infinity >= Infinity` true）
4. `loss` 初始 `cutoff=Infinity`；候选 `cutoff=bestL`；剪枝只影响提前返回，接受判定仍 `l < bestL` 严格小于。

#### 3.5.5 坐标下降（L183–205）

```text
b0=6.14, b1=107036752, b2=0.99, b3=1.01
step0=1.0, step1=2e7, step2=0.02, step3=0.02
bestL = loss(b0,b1,b2,b3, Infinity)
dirs = [1, -1]
for it in 0..1800:
  for j in 0..4:                  # R, h, lb, ls
    for di in 0..2:               # d = +1, -1
      sj = j==0 ? step0 : j==1 ? step1 : j==2 ? step2 : step3
      r = rnd()                   # 每次 (it,j,di) 恰 1 次，总 14400 次
      delta = d * sj * (0.3 + r)  # ((d*sj)*(0.3+r))
      c = b.clone(); c[j] += delta
      l = loss(c0,c1,c2,c3, bestL)
      if l < bestL { b = c; bestL = l; }
  if it % 300 == 299 { step0*=0.5; step1*=0.5; step2*=0.5; step3*=0.5; }
return b0 / (1e9 + b1)
```
- 接受即更新基（同 `j` 的 `di=1` 使用 `di=0` 更新后的 `b`）；PRNG 调用序严格 `(it,j,di)`；`0.3+r` 单步加法；`step *=0.5` 6 次后终值 `0.015625 / 312500 / 0.0003125 / 0.0003125`；返回 `b0/(1e9+b1)` 无校验。
- 禁止 FMA/`-ffast-math`/重排；任何优化须证明 PRNG 序、接受基、浮点运算序不变。

#### 3.5.6 实测关键行为（fixture 全量 43 例）

| 场景 | 结果（bits） |
|---|---|
| 非数组/长度<2（`[]`、单元素、`null`、`undefined`、`{length:2}`、`"ab"`、`123`、`{}`、`true`） | `null` |
| `[null, tick]` / `[undefined, tick]` | 抛 `TypeError`（逐字文案见 §3.5.1） |
| B1 synth 30（R=6.14,h=107036752,lb=0.99） | `p0=5.546337995470633e-9` (`3e37d2435bacbcee`，`Object.is(FLAP_LAUNCH_PRICE_BNB)`)；`seed=696778`；`best_l0=0`；`accepts=0`（初值 loss=0，严格 `<` 零更新；snapshots 0/299/1799 仅 step 减半） |
| B2 synth 30（R=8.53,h=70911234） | `p0=7.937777509615086e-9` (`3e410bd6deacf562`)；`seed=775375`；`seed_str="8.151141501161056e-9\|12286500.42484653"`；`best_l0=9.921259696927162` (`4023d7af59dad99e`)；`accepts=115`；snap 0/299/1799 见 §6.2 |
| 2-tick 全零 / NaN bnb / price=0 / token=0 / `{}` | `p0=5.546337995470633e-9`（初值）；`best_l0` 分别 NaN/NaN/Infinity/Infinity/NaN；`accepts=0`；seed 分别 50020/614913/883824/235294/468039 |
| `'BUY'` + `'sell'` | `p0=5.949796676056158e-9` (`3e398ddee17dd0d3`)（对应 fixture `lp-fit-012`，§6.2） |
| 字符串 `token_amount:"1e7"`（已录 `lp-fit-str-001`） | `seed_str="5.5e-9\|1e7"`、`seed=121003`、`p0=5.468738086383598e-9` (`3e377cf0ecedaa96`)；与数值 `1e7` 的 `5.481268760417286e-9` 不同 |
| 字段含 `$jsBigInt`（bnb/token/price 任一） | 抛 `TypeError("Cannot mix BigInt and other types, use explicit conversions")`（seed 先算但无副作用）；`trade_type:1n` 不抛、走卖分支（sell+buy 输出 `5.658242017999786e-9`）；见 §6.3 补录 |
| `mulberry32(1n)`/`(0n)` 种子（补录） | `a |= 0` 位运算混型抛 `TypeError("Cannot mix BigInt and other types, use explicit conversions")`（不是 "Cannot convert…"） |

---

## 4. 缓存 / 指纹契约与归属（QA B5 裁定）

**唯一归属：全部实现于 `richer-fa`（T4a），`richer-core::launch_price` 只提供 `launch-price.js` 的纯函数。** 已录制 fixture `launch-price.json` 中的 `cache_fingerprint` / `cache_line` / `cache_line_parse` / `cache_load_missing` 属于**消费端集成用例**（从 FA `_fitFlapP0`/`_loadFlapP0Cache` 录制/复现），由 `richer-fa` 的 harness/实现承接；`richer-core` 不引入 SHA-1 依赖。若 `richer-fa` 使用 `sha1` crate（纯 Rust、确定性、MIT/Apache；锁版本）或自写纯 Rust SHA-1，**在 `rich-fa` 的 Cargo.toml 更新，不在 core**。

### 4.1 缓存开关与指纹（`FourMemeFactorAggregator.js` `_fitFlapP0` L1697–1718）

- 无 `flapP0CachePath` → 直接 `fitFlapP0Bnb`；有路径 → 首次调 `_loadFlapP0Cache()`（`_flapP0Cache` 内存 Map 懒加载）。
- 指纹：
  ```js
  let fp = 'flap-fit-v1|' + ticks.length + '|';
  for (const t of ticks) fp += t.trade_type + ',' + t.bnb_amount + ',' + t.token_amount + ',' + t.price_bnb + '|';
  const hash = crypto.createHash('sha1').update(fp).digest('hex'); // UTF-8, 小写 40 hex
  ```
  - 所有字段经 JS `+` 串联（`jsnum::to_string_value`）：`undefined→"undefined"`、`null→"null"`、`NaN→"NaN"`、`Infinity→"Infinity"`、`-0→"0"`、数字最短往返串（§3.1；**依赖 jsnum tie 修正**）、字符串原样（`"1e7"` 保持 `"1e7"`）。无空格。
  - 版本串固定 `'flap-fit-v1'`；改 `fitFlapP0Bnb` 输出时须同步改版本串并重录缓存（JS 注释约束）。
- 命中：`hit !== undefined` 直接返回（不调 fit）；未命中调 fit；`p0 != null && p0 > 0` 才写入内存 Map 并追加文件（`Infinity > 0` 为真，会写入 `"Infinity"`；`NaN` 不写）。写文件：`appendFileSync(path, `${hash} ${p0}\n`)`，`p0` 用 `String(p0)`；写失败只 `warn("flap P0 拟合缓存写入失败（不影响本次结果）: <msg>")`、不改返回值。
- 实测指纹（fixture `cache_fingerprint` 10 例）：

| id | 输入 | `fp_length` | `sha1` |
|---|---|---:|---|
| `lp-cache-fp-001` | mkTicks(1) 前 35 tick | 1702 | `19cb3cadefc9dbe3941e2ce6b02e34739654b5a4`（fp 全文见 fixture） |
| `lp-cache-fp-002` | mkTicks(1.0001) 前 35 tick | 1722 | `3aa0fc10919e3c8a294c71875d4bb76173ee49ca` |
| `lp-cache-fp-003`（jsOnly） | `[buy{undefined×3},sell]` | 83 | `3b0a2a2bdf37feb7466ce04c895d3b1cf26b4c14`；fp=`flap-fit-v1\|2\|buy,undefined,undefined,undefined\|sell,undefined,undefined,undefined\|` |
| `lp-cache-fp-004`（jsOnly） | null 字段 | 58 | `ae7d97a45c461205dc8577d17ccb65caa004d172`；fp=`flap-fit-v1\|2\|buy,null,null,null\|null,0.1,10000000,5.5e-9\|` |
| `lp-cache-fp-005`（jsOnly） | NaN/±0/Infinity | 48 | `aac66ac0d173e78c35f94e15c5cc61055b53dcc5`；fp=`flap-fit-v1\|2\|buy,NaN,NaN,NaN\|sell,0,0,Infinity\|` |
| `lp-cache-fp-006`（jsOnly） | 字符串字段 `"0.05","1e7","5.5e-9"` + `-0` | 45 | `0394c2664043a1ec4fe7cd237c34ff612ca1ee62`；fp=`flap-fit-v1\|2\|buy,0.05,1e7,5.5e-9\|sell,0,0,0\|` |
| `lp-cache-fp-007` | 1 tick | 38 | `5ad603e15eaee10d285352046b8c964f4c584fc0`；fp=`flap-fit-v1\|1\|buy,0.1,10000000,5.5e-9\|` |
| `lp-cache-fp-008` | 0 tick | 14 | `ae4045d6db17f65806300ecfa638af8bdd4fd22d`；fp=`flap-fit-v1\|0\|` |
| `lp-cache-fp-009` | 2 tick（`1e+21/1e-7/5e-324`、`1.005/2.675/17566378.978682518`） | 72 | `e586dd9be8bf963e313060851755a412a0ebbaaf`；fp=`flap-fit-v1\|2\|buy,1e+21,1e-7,5e-324\|sell,1.005,2.675,17566378.978682518\|` |

- 行格式 fixture：`lp-cache-line-001` → `"19cb3cadefc9dbe3941e2ce6b02e34739654b5a4 2.91637548546756e-10\n"`；`lp-cache-line-002` → `"3aa0fc10919e3c8a294c71875d4bb76173ee49ca 2.9004661064854216e-10\n"`。

### 4.2 `_loadFlapP0Cache()`（FA L1722–1744）

- 先 `fs.mkdirSync(path.dirname(path), {recursive:true})`，失败 warn `flap P0 拟合缓存目录创建失败: <msg>` 继续。
- 读文件 `utf8`，按 `\n` 切行（**不 trim**）：`line.length < 43 || line[40] !== ' '` 跳过；`hash = line.slice(0,40)`（不校验 hex）；`v = Number(line.slice(41))`（`jsnum::string_to_number` 完整规则：接受 `0x10`/前导空格/尾随空格/`\r` trim、`1e-9 `；拒绝 `Infinity`/`NaN`/`0`/`-1`/`-0`/含空格 `1 2`/`0.5abc`）；仅 `Number.isFinite(v) && v > 0` 入 `Map`（`map.set` 重复 hash 后者覆盖前者，Map 插入位置保持首次位置）；空文件 → 空 Map；读错误 `ENOENT` 静默，其它 warn `flap P0 拟合缓存读取失败（按空缓存继续）: <msg>`；最终赋值 `this._flapP0Cache = map`。
- fixture `cache_line_parse` 8 例 + `cache_load_missing` 1 例（经真实 `FA._loadFlapP0Cache` 读临时文件，expected 为 Map 插入序 `entries [{hash, value, bits_be, value_text}]`）：

| id | 输入（`txt`） | 期望 |
|---|---|---|
| `lp-cache-parse-001` | `a×40 + " 0.5\n"` | `[{hash:a, value:0.5, bits:3fe0000000000000, value_text:"0.5"}]` |
| `lp-cache-parse-002` | `a×40 " 5\n"`、`b×40 " 0.5\n"`、`c×40 "\t0.7\n"` | 仅 b（len<43/非空格跳过） |
| `lp-cache-parse-003` | `a×40 " 0x10\n"`、`b×40 "  1\n"`、`c×40 " 1e-9 \n"`、`d×40 " Infinity\n"`、`e×40 " NaN\n"`、`f×40 " 0\n"`、`1×40 " -1\n"`、`2×40 " -0\n"` | 仅 a=16、b=1、c=1e-9 |
| `lp-cache-parse-004` | `a 0.5`、`b 1`、`a 0.7` | `a→0.7`（后者覆盖） |
| `lp-cache-parse-005` | CRLF 两行 `1e-9\r\n`、`2.5\r\n` | 两值均接受 |
| `lp-cache-parse-006` | `""` | `[]` |
| `lp-cache-parse-007` | `"z"×40 + " 0.123\n"` | 接受（hash 不校验 hex） |
| `lp-cache-parse-008` | `a×40 " 1 2\n"`、`b×40 " 0.5abc\n"` | `[]` |
| `lp-cache-parse-009`（op `cache_load_missing`） | 文件不存在 | `[]`（ENOENT 静默） |

---

## 5. 测试锚拆解

### 5.1 `test/_test_launch_price_p0.cjs`

| 段 | 用例 | 断言（实测） | 对应 |
|---|---|---|---|
| A1 | `p0BnbFromMaxRaising(14100000000000000000n,1)` | 相对 FM 常量误差 <0.1%；值 `4.496208e-9` bits `3e334fa20ac62a5d` | fixture `lp-p0-001` |
| A2 | `(10000000000000000000000n, 1/460)` | 相对 `6.932e-9` 误差 <1%；值 `6.932173913043478e-9` bits `3e3dc6017da05bd6` | `lp-p0-002` |
| A3 | `0n`/rate 0/null | `null` | `lp-p0-*` |
| B1 | `synthTicks(30, 6.14,107036752)` | 相对 FL 常量 <1%；**实测恰等于 FL 常量**（`Object.is`；loss0=0、accepts=0） | `lp-fit-001` |
| B2 | `synthTicks(30, 8.53,70911234)` | 相对 `7.97e-9` <3%；实测 `7.937777509615086e-9` bits `3e410bd6deacf562` | `lp-fit-002` |
| B3 | `[]`/单 tick | `null` | `lp-fit-013a/b` |
| C1–C4 | FA `_perTokenLaunch` | 真实 P₀ 优先 / 0 回落常量 / 未知平台 null | `richer-fa` T4a |
| D1–D3 | FA flap 35 tick 惰性拟合 / fourmeme 不拟合 / 已注入不覆盖 | 归 `richer-fa` T4a | T4a `fa-t4a-p0-001` |

`synthTicks` 生成式（fixture 已固化 30/35 条数值，Rust 不重算 `Math.sin`）：

```js
function synthTicks(n, R, h, lb = 0.99) {
  const N0 = 1e9 + h, k = N0 * R; let eth = 0, N = N0; const out = [];
  for (let i = 0; i < n; i++) {
    const g = 0.1 + 0.02 * Math.sin(i);
    const de = lb * g; eth += de; const N2 = k / (eth + R);
    out.push({ trade_type: 'buy', bnb_amount: g, token_amount: N - N2, price_bnb: k / (N2 * N2) });
    N = N2;
  }
  return out;
}
```

### 5.2 `test/_test_fa_backtest_speedups.cjs` C1

- 36 tick flap 前 35 参与拟合；`Object.is(p1, fitFlapP0Bnb(前35))`、首跑落 1 行、第二实例命中不重写、`mkTicks(1.0001)` 独立算并行 2 行；锚见 §4.1。A/B/D 段不涉及 `launch_price`。

### 5.3 `test/_test_current_vs_launch_factor.cjs` 等

- G 段源码锁 `4496173469e-18`、`6.14 / (107036752 + 1e9)`、`_perTokenLaunch` 优先级（Rust 改为常量 bits 断言 + 结构断言）；H 段 FM/FL/gang 行为；`_test_backtest_quote_token_passthrough.cjs` A 段两态常量；`_test_cheat_gate_engine.cjs` L441 用 FM 常量；`_test_launch_bundle_factors.cjs` S5/J、`_test_since_entry_factors.cjs` J7c 是 FA 消费点源码锁（归 T4a/后续切片行为对拍）。

---

## 6. Fixture 对齐：`rust/fixtures/core/launch-price.json`（**228 例**，现状文件）

### 6.1 文件头、编码、inputSemantics（与已录文件一致）

- `schemaVersion:1`；`file:"launch-price.json"`；`module:"core.launch-price"`；`jsModule:"src/market-analysis/launch-price.js"`；`baselineCommit:"093732b3"`；`oracle:{node:"v23.4.0",v8:"12.9.202.28-node.11"}`；`generator:"scripts/rust-parity/record-core-leaf-fixtures.cjs"`；`sourceDigests` 含 JS 源、两份 spec（**spec 修订后为录制时旧哈希，复录时刷新**）与 recorder；现状文件新增 `qaAdditions` 段记录 QA 补录。
- 编码：
  - `$jsNumber`：`{"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}`；
  - `$jsUndefined`：`{"$jsUndefined":true}`；
  - **`$jsBigInt`**：`{"$jsBigInt":"<十进制整数>"}`（正则 `^-?\d+$`；`core-fixture-codec.cjs` 已统一 encode/decode/validateEncoded；现有 228 例输入侧用于 `p0_bnb_from_max_raising.maxRaisingWei`；**本版新增 floor 返回 BigInt 的补录用例允许输出侧同编码**）；
  - `$jsThrow`：`{"$jsThrow":{"name":"TypeError"|"Error","message":"<Node v23.4.0 实测逐字>"}}`（仅期望输出）。
- `inputSemantics` 要点（与 fixture 原文对齐）：
  - ops：`constants / resolve_launch_price_bnb / floor_launch_price_bnb / p0_bnb_from_max_raising / mulberry32 / fit_flap_p0_bnb / cache_fingerprint / cache_line / cache_line_parse / cache_load_missing`（后四者为 FA 消费端用例，归属 `richer-fa` §4）。
  - arguments：键缺席=参数省略；`$jsUndefined`=显式 undefined；`floor` 非 number 入参标 `jsOnly`（保留 JS 强转 quirk，由 Value adapter 通过）。
  - `fit_expected_shape`：非 null 时 `expected = {p0, p0_bits_be, seed, seed_str, best_l0, best_l0_bits_be, accepts, snapshots?}`；`p0=null` 时 `expected=null`；元素 null/undefined 时 `expected=$jsThrow`。
  - `snapshots`：键 `"0"/"299"/"1799"`（每轮结束、含 step 减半后的状态）；每字段 `b0..b3/bestL/step0..3` 为 `{value, bits_be}`。
  - `trace_source`（**录制入口闭合，QA B2**）：录制器从真实 `fitFlapP0Bnb.toString()` 提取源码，校验三处注入锚恰匹配 1 次，仅注入只读观测语句（`seed`/`seedStr`/`bestL0`/`accepts`/`snapshots[0,299,1799]`），**不改任何算术/顺序**；对每例断言 `Object.is(inst.p0, 真实模块返回值)`（异常则比较 name+message 全等）；该受审计插桩是 fixture 内部态（seed/bestL/accepts/snapshots）的合法 oracle 来源。`mulberry32` 由正则从 `launch-price.js` 源码提取并检查 `0x6D2B79F5` 锚后执行（不手抄）。实现/QA 复核须保留此机制与 `sourceDigests`（baseline JS 文件 sha256）作为审计链。
    - 可观测方案定案（三选一，现行已采 (a)）：(a) **受审计源码插桩**（首选；注入只读 trace + 逐例 `Object.is(p0, real)` 断言 + 基线文件 sha256 留档）；(b) 私有导出 wrapper（仅 recorder 入口，不改变 JS 源语义）；(c) 由集成层录制时注入观测并独立断言公共返回值。禁止手抄期望、禁止改算术顺序。公共返回值 `p0` 始终来自真实模块，trace 字段仅作中间锚。
  - `mulberry32`：输入 seed 按 JS `a|=0` ToInt32；`expected.seed_i32`、`u32`（`f64*2^32` 精确整数）、`f64`、`f64_bits_be`。
  - `cache`：`cache_fingerprint` 的 fp = `"flap-fit-v1|"+len+"|"+每 tick "trade_type,bnb_amount,token_amount,price_bnb|"`，sha1=UTF-8 小写 hex；`cache_line` 为 `${hash} ${p0}\n`；`cache_line_parse` 经真实 `FA._loadFlapP0Cache` 读临时文件，expected 为 Map 插入序 `[{hash,value,bits_be,value_text}]`；`cacheRoundtrip`：录制器用真实 FA(`flapP0CachePath=tmpdir`) 喂 36 tick 验证首跑落盘行 == sha1+空格+p0+`\n`、第二实例命中不重写；tmp 结束即删。
  - cache op 输入/输出 schema：
    - `cache_fingerprint`: input `{"ticks":[{trade_type,bnb_amount,token_amount,price_bnb}, …]}`（原值可为缺键/`$jsNumber`/字符串）；expected `{"fp":string, "fp_length":number, "sha1":40hex}`。
    - `cache_line`: input `{"hash":string, "p0":number}`；expected 字符串 `${hash} ${String(p0)}\n`。
    - `cache_line_parse`: input `{"txt":string}`（完整文件文本，`$jsUndefined` 不出现）；expected `[{"hash":string,"value":number|$jsNumber,"bits_be":hex|null,"value_text":String(value)}, …]`（Map 插入序；空→`[]`）。
    - `cache_load_missing`: input `{}`；expected `[]`。
  - `bits`：16 位大端 hex（`DataView.setFloat64`）；NaN 的 `bits_be` 为 `null`（V8 NaN payload 依运算而异，以 `$jsNumber` 结构比较）；±0/±Infinity 附 bits。

### 6.2 已录制覆盖（**228 例**；op/计数对齐）

- counts：`total: 228`；byGroup：`constants 1, resolve_launch_price_bnb 24, floor_launch_price_bnb 43, p0_bnb_from_max_raising 72, mulberry32 22, fit_flap_p0_bnb 43, cache_fingerprint 10, cache_line 4, cache_line_parse 9`（其中 op `cache_line_parse` 8 + op `cache_load_missing` 1）。QA 补录（`qaAdditions`）包括：`lp-fit-tie-001`、`lp-fit-str-001`、`lp-fit-null-001`、`lp-fit-tie-cache-001`、`lp-cache-fp-010`、`lp-cache-line-003/004`（`lp-cache-line-004` 锁 `p0=Infinity` 写行 `"Infinity"`），且 `lp-fit-004/012/017a/017b` 等向量完整内嵌 `input.ticks`。
- 字段：`id, group, op, input, expected, sourceTest, expected_bits_be?, note?, jsOnly?`；`constants` 每常量给 `{value, bits_be, string}`（`string` 为 JS `String(v)`）。

**关键向量与期望（完整 228 例以 fixture 为准）**：

1. **constants**：`lp-const-001`（§2 表三常量）。
2. **resolve**（24 例）：`lp-resolve-001..004` fourmeme（quoteToken `"0xquote"/null/undefined/""`）→ FM；`005..008` flap 同 pattern → FL；`009` gang→null；`010` FOURMEME→null；`011` Flap→null；`012` `"flap "`→null；`013` `" fourmeme"`→null；`014` `""`→null；`015` null→null；`016` undefined→null；`017` 123→null；`018` 123+quote→null；`019` true→null；`020` `{}`→null；`021` `[]`→null；`022` `"0xabc"`→null；`023` `"FLAP"`→null；`001b` 缺 quoteToken + flap→FL。
3. **floor**（43 例）：§3.2 全表；其中 `lp-floor-025..035,037` 共 12 例标 `jsOnly`（字符串/布尔 quirk，语义见 §3.2；Value adapter 必须通过）。
4. **p0**（72 例，`lp-p0-001..072`）：含 `$jsBigInt`、number、字符串（十进制/hex/空白/非法）、`true/false/null/undefined`、`Infinity`（rate 与 maxRaising）、10^400、MAX_VALUE、非法组合；A1/A2 锚见 §3.3。全部走 `jsnum` BigInt/字符串转换。
5. **mulberry32**（22 例）：§3.4 表全量（seed 输入含 `null`/`undefined`/`"17"`/`0.5`/`1.5`/`-1.5`/`±Infinity`/`4294967296`/`4294967297`/`-4294967297`/`NaN`/`±2^31`；`count:4`）；每例期望 `{seed_i32,u32[4],f64[4],f64_bits_be[4]}`。API 必须支持任意 JS 值输入（§3.4 `from_js_value`）。
6. **fit**（43 例，含 12 fuzz + `lp-fit-tie-001`/`lp-fit-str-001`/`lp-fit-null-001` 等 QA 补录）：
   - `lp-fit-001`（B1）：`synthTicks(30,6.14,107036752)` 逐值固化在 fixture（首 tick `{buy,0.1,17566378.978682518,5.726635762198851e-9}`，末 tick `{buy,0.08672732231574065,7059848.251176238,1.227713310489003e-8}`）；`p0=5.546337995470633e-9` (`3e37d2435bacbcee`)，`seed=696778`，`seed_str="5.726635762198851e-9|17566378.978682518"`，`best_l0=0` (`0000…`)，`accepts=0`；snapshots 0/299/1799：`b=(6.14,107036752,0.99,1.01)` 不变、`bestL=0`，step 0 轮 `(1,2e7,0.02,0.02)`、299 轮 `(0.5,1e7,0.01,0.01)`、1799 轮 `(0.015625,312500,0.0003125,0.0003125)`。
   - `lp-fit-002`（B2）：`synthTicks(30,8.53,70911234)`（首 tick `{buy,0.1,12286500.42484653,8.151141501161056e-9}`，末 tick `{buy,0.08672732231574065,5949098.489080429,1.454077330648072e-8}`）；`p0=7.937777509615086e-9` (`3e410bd6deacf562`)，`seed=775375`，`seed_str="8.151141501161056e-9|12286500.42484653"`，`best_l0=9.921259696927162` (`4023d7af59dad99e`)，`accepts=115`；snapshots：
     - 0 轮：`b0=6.598738808473572 [401a651bc944f5c2]`、`b1=90878047.37828267 [4195aac17d835c88]`、`b2=1.00665975592006 [3ff01b47429e0419]`、`b3=1.01 [3ff028f5c28f5c29]`、`bestL=5.640484817142851 [40168fdb407cda33]`、steps 初始；
     - 299 轮：`b0=8.192313847327604 [40206276f5e9ae14]`、`b1=38362498.05755508 [41824aec1075df70]`、`b2=0.9834010605709628 [3fef7805804020c5]`、`b3=1.01`、`bestL=0.005250493086110978 [3f75818a817bc8c4]`、steps `(0.5,1e7,0.01,0.01)`；
     - 1799 轮：`b0=8.424821848885628 [4020d9823fd72e18]`、`b1=61357771.57782286 [418d41f65c9f6197]`、`b2=0.9885185441297657 [3fefa1f1a450dc2c]`、`b3=1.01`、`bestL=0.0004349407986886697 [3f3c8118818d684d]`、steps `(0.015625,312500,0.0003125,0.0003125)`。
   - `lp-fit-003`：`buy 0.1/1e7/5.5e-9 + buy 0.2/1.8e7/5.8e-9` → `p0=5.481268760417286e-9` (`3e378ab7ff26a30a`)，seed 614913，`best_l0=0.7201387347594347` (`3fe70b60634bfca5`)，accepts 64。
   - `lp-fit-004`：`buy 0.1/1e7/5.5e-9 + sell 0.05/8e6/6.1e-9` → `p0=5.7331300078656605e-9` (`3e389fa4a2ac66fb`)，seed 614913，`best_l0=0.36030734074735243` (`3fd70f46854130db`)，accepts 59。
   - `lp-fit-005`：`sell 0.1/1e7/5.5e-9 + buy 0.2/1.8e7/5.8e-9` → `p0=5.658242017999786e-9` (`3e384d4d8a4d26e5`)，seed 614913，`best_l0=0.8527501330624296` (`3feb49baa5a53586`)，accepts 97。
   - `lp-fit-006`：`sell 0.1/1e7/5.5e-9 + sell 0.2/1.8e7/5.8e-9` → `p0=5.8222217777198235e-9` (`3e390199bd41f9d1`)，seed 614913，`best_l0=1.0629917144450642` (`3ff1020399975e4c`)，accepts 104。
   - `lp-fit-007`：`buy 0/0/0 + sell 0/0/0` → `p0=5.546337995470633e-9` (`3e37d2435bacbcee`)，seed 50020，`seed_str="0|0"`，`best_l0=NaN`，accepts 0。
   - `lp-fit-008`：`buy bnb=NaN, tok=1e7, price=5.5e-9 + buy 0.2/1.8e7/5.8e-9` → seed 614913，`best_l0=NaN`，accepts 0，p0 常量。
   - `lp-fit-009`：`buy 0.1/1e7/price=0 + buy 0.2/1.8e7/5.8e-9` → seed 883824，`seed_str="0|10000000"`，`best_l0=Infinity` (`7ff0000000000000`)，accepts 0，p0 常量。
   - `lp-fit-010`：`buy 0.1/tok=0/5.5e-9 + buy 0.2/1.8e7/5.8e-9` → seed 235294，`seed_str="5.5e-9|0"`，`best_l0=Infinity`，accepts 0，p0 常量。
   - `lp-fit-011`：`[{},{}]` → seed 468039，`seed_str="undefined|undefined"`，`best_l0=NaN`，accepts 0，p0 常量。
   - `lp-fit-012`：`BUY 0.1/1e7/5.5e-9 + sell 0.05/8e6/6.1e-9` → `p0=5.949796676056158e-9` (`3e398ddee17dd0d3`)，seed 614913，`best_l0=0.49535897668584317` (`3fdfb3f623295386`)，accepts 39（大写 `BUY` 走卖分支）。
   - `lp-fit-017a`：`buy 0.1/1e7/5.5000001e-9 + buy 0.2/1.8e7/5.8e-9` → `p0=5.47781547094182e-9` (`3e3786ebfb6b7874`)，seed 921062，`seed_str="5.5000001e-9|10000000"`，`best_l0=0.7201387288859613`，accepts 73。
   - `lp-fit-017b`：首 tick price `5.5001e-9` → `p0=5.4692050683917604e-9` (`3e377d745e874209`)，seed 664236，`best_l0=0.7201328626603489`，accepts 58。
   - `lp-fit-013a..i`：`[]`、单元素、`null`、`undefined`、`{length:2}`、`"ab"`、`123`、`{}`、`true` → `null`。
   - `lp-fit-014a/b`：`[null, tick]` / `[undefined, tick]` → `$jsThrow TypeError`（文案见 §3.5.1）。
   - `lp-fit-015`：35-tick mkTicks(1)（首 tick `{sell,0.05,9090909090909.092,5.5e-9}`，末 tick `{buy,0.13,18090508079799.094,7.186088938273962e-9}`）→ `p0=2.91637548546756e-10` (`3df40a8ac1453783`)，seed 18010，`seed_str="5.5e-9|9090909090909.092"`，`best_l0=6697.775111311161` (`40ba29c66db1e432`)，accepts 1952；snapshots：
     - 0 轮：`b0=4.985448147784918 [4013f11951ba8f5c]`、`b1=119209011.8457709 [419c6bf0cf6211c4]`、`b2=1.0004227470783518 [3ff001bb484e0419]`、`b3=1.033433442566544 [3ff088f18166a7f0]`、`bestL=6505.609875239191 [40b9699c20c89ef7]`、steps 初始；
     - 299 轮：`b0=1.3844910614285624 [3ff626e019670a40]`、`b1=4935530701.426339 [41f262e38cd6d249]`、`b2=1.4990058335876097 [3ff7fbed8a7c5a1f]`、`b3=1.499556934742257 [3ff7fe2f699353f8]`、`bestL=5048.497603695595 [40b3b87f62f4aef3]`、steps `(0.5,1e7,0.01,0.01)`；
     - 1799 轮：`b0=3.054883595253923 [40087066cf759eb8]`、`b1=9474932362.024559 [4201a5fff450324c]`、`b2=1.4999865877497947 [3ff7fff1efad2f1d]`、`b3=1.4999879950233153 [3ff7fff3697048b4]`、`bestL=5031.213478919617 [40b3a736a68df224]`、steps `(0.015625,312500,0.0003125,0.0003125)`。
   - `lp-fit-016`：35-tick mkTicks(1.0001)（首 tick `5.5005499999999996e-9`，末 tick `7.18680754716779e-9`）→ `p0=2.9004661064854216e-10` (`3df3ee8dcec149e1`)，seed 379222，`seed_str="5.5005499999999996e-9|9090909090909.092"`，`best_l0=6697.774582214103` (`40ba29c64b051da3`)，accepts 1948；snapshots：
     - 0 轮：`b0=5.684290839275345 [4016bcb6bcde8f5c]`、`b1=125548933.07063323 [419deee614485414]`、`b2=1.0052037507100031 [3ff015508731db23]`、`b3=1.0161940489234402 [3ff04254b0e84189]`、`bestL=6610.055085262257 [40b9d20e1a1157e3]`、steps 初始；
     - 299 轮：`b0=1.4920491288974889 [3ff7df6ee84a3d74]`、`b1=4644967485.46838 [41f14dc943d77e7c]`、`b2=1.497494203088805 [3ff7f5bc7b4374bc]`、`b3=1.4999216598505154 [3ff7ffaddab9eb85]`、`bestL=5052.751420268581 [40b3bcc05d14271b]`、steps `(0.5,1e7,0.01,0.01)`；
     - 1799 轮：`b0=3.0071587131088022 [40080ea93a357853]`、`b1=9367846417.459652 [420172eff08bad5e]`、`b2=1.4999734942824579 [3ff7ffe434ecf5c2]`、`b3=1.4999216598505154 [3ff7ffaddab9eb85]`、`bestL=5031.375031281532 [40b3a760020cd128]`、steps `(0.015625,312500,0.0003125,0.0003125)`。
   - `lp-fit-fuzz-001..012`（PRNG `mulberry32(0x51A7F17)`，n=2/3/5）：fixture 记每个输入 ticks 与期望；`p0`/`seed`/`accepts` 依次为：`001 4.880798248009187e-9/468926/86`、`002 7.465895160252475e-9/590892/98`、`003 5.912912084885069e-9/910004/72`、`004 6.063803472151337e-9/284942/735`、`005 5.773111023177871e-9/750741/625`、`006 5.290745494791661e-9/217471/77`、`007 5.88418947634785e-9/37375/322`、`008 6.710093451778419e-9/936852/76`、`009 7.022703472685649e-9/764877/93`、`010 7.520644531649233e-9/47798/77`、`011 7.055878704115053e-9/215461/328`、`012 7.533338530482424e-9/237769/92`。
7. **cache_fingerprint**（10 例，含 QA 补录 `lp-cache-fp-010` 35-tick tie 输入）：§4.1 表；`lp-cache-fp-003..006` 标 `jsOnly`（undefined/null/NaN/字符串字段，Value 路径必须通过）。
8. **cache_line**（4 例）与 **cache_line_parse / cache_load_missing**（9 例）：§4.1/§4.2 表；`cache_line_parse` 输入为 `{txt}`，期望 `[{hash,value,bits_be,value_text}]`；`cache_load_missing` 输入 `{}`、期望 `[]`；新增 `lp-cache-line-003`（35-tick tie 指纹行）、`lp-cache-line-004`（p0=Infinity 行文本 `"<hash> Infinity\n"`）。

### 6.3 现有 228 例未覆盖、**必须补录**的用例（QA 验证 B2/N3/隐式 ToNumber）

> 原 QA 预审补录项（tie、字符串 `"1e7"`、null 字段、35-tick tie 缓存等）现已在 228 例中；以下为 **QA 验证报告新发现**（BigInt floor、p0 BigInt rate、fit BigInt 字段、mulberry32 BigInt 种子）尚缺的用例，须按同一受审计 recorder 补录（本任务不改 fixture）：

| 补录 id 组 | 输入 | 期望（Node v23.4.0 实测） |
|---|---|---|
| `lp-floor-bigint-*`（核心 B2 传播） | `floorLaunchPriceBnb(1n, "2e-9")` | **`{"$jsBigInt":"1"}`**（返回原 BigInt；**不得返回 `"2e-9"`**） |
| 同上 | `(2n,"1")` / `(2n,"3")` / `(1n,"0")` / `(1n,"-1")` / `(1n,"0x2")` / `(1n," 2 ")` | `"1"` / `{"$jsBigInt":"2"}` / `1n` / `1n` / `1n` / `1n` |
| 同上 | `(3n,"0x2")` / `(20n,"0x10")` / `(30n,"0b10")` / `(30n,"0o10")` | `"0x2"` / `"0x10"` / `"0b10"` / `"0o10"`（String） |
| 同上 | `(1n,1n)` / `(2n,1n)` / `(1n,0n)` / `(10n,20n)` / `(10n,10n)` / `(10n,9n)` | `1n` / `1n` / `1n` / `10n` / `10n` / `9n` |
| 同上 | `(1n,true)` / `(2n,true)` / `(1n,false)` / `(1n,null)` / `(1n,undefined)` / `(1n,NaN)` / `(1n,Infinity)` / `(1n,-Infinity)` | `1n` / `true` / `1n` / `1n` / `1n` / `1n` / `1n` / `1n` |
| 同上 | `(1n,0.5)` / `(1n,0.0001)` / `(1n,1.5)` / `(2n,1)` / `(2n,1.999)` / `(2n,2.0001)` | `0.5` / `0.0001` / `1n` / `1` / `1.999` / `2n` |
| 同上 | `(-1n,"2e-9")` / `(0n,"2e-9")` | `null` / `null`（`launchConst >0` 拒） |
| `lp-p0-bigint-rate-*` | `p0BnbFromMaxRaising(14100000000000000000n, 10n)`；`(…,1n)`；`(1n,1n)` | `$jsThrow {"name":"TypeError","message":"Cannot mix BigInt and other types, use explicit conversions"}` |
| 同上 | `(14100000000000000000n, 0n)` / `(…, -1n)` / `(0n,10n)` / `(null,10n)` | `null`（guard 先拒，不抛） |
| 同上 | `(14100000000000000000n, true)` / `(…, "10")` | `4.496208e-9` / `4.496208e-8`（非 BigInt 强转） |
| `lp-fit-bigint-*` | 任一 tick 的 `bnb_amount`/`token_amount`/`price_bnb` 为 `$jsBigInt`（含第二 tick 才出现） | `$jsThrow {"name":"TypeError","message":"Cannot mix BigInt and other types, use explicit conversions"}` |
| 同上 | `trade_type: {"$jsBigInt":"1"}`（其余数值正常，二 tick sell/buy 组合） | 不抛，按非 `'buy'` 卖分支（sell+buy 实测 p0 `5.658242017999786e-9` bits `3e384d4d8a4d26e5`） |
| `lp-mulberry32-bigint-*` | `seed: {"$jsBigInt":"1"}` / `{"$jsBigInt":"0"}` | `$jsThrow {"name":"TypeError","message":"Cannot mix BigInt and other types, use explicit conversions"}`（`a |= 0` 位运算混型） |
| `lp-cache-fp-bigint-*`（可选） | tick 字段 BigInt | `String(BigInt)` 参与指纹（如 `1`），不抛（`+` 拼接 ToString 合法） |

> 现有 228 例中 `lp-fit-012` 是 `BUY 0.1/1e7/5.5e-9 + sell 0.05/8e6/6.1e-9`（p0=`5.949796676056158e-9`），不得替换输入；补录前对应验收项不得勾选通过。

---

## 7. Rust 实现建议

### 7.1 文件布局

```
rust/crates/richer-core/src/launch_price.rs（或 launch_price/）
  mod.rs        # 3 常量 + resolve/floor/p0/Value adapter + Mulberry32 导出
  fit.rs        # FitTickValue、预抽、seed、loss、坐标下降
  tests.rs      # fixture 驱动 + B1/B2 轨迹快照 + tie/字符串补录用例
```
- `richer-core` 不依赖 `sha1`/文件 I/O；缓存（指纹/SHA-1/文件解析）在 `richer-fa::flap_p0_cache`（§4）。
- `richer-core` Cargo 新增直接依赖仅来自 `jsnum` 的 `zmij = "1.0.23"`（已评估，见 `js-numeric.md` §5.6）；本模块自身零新依赖。

### 7.2 类型/接口

```rust
pub const FOURMEME_LAUNCH_PRICE_BNB: f64 = f64::from_bits(0x3e334f98528da557);
pub const FLAP_LAUNCH_PRICE_BNB: f64 = 6.14_f64 / (107036752.0_f64 + 1e9_f64);
pub const FOURMEME_P0_MAXRAISING_COEF: f64 = f64::from_bits(0x3df5e9cbd963978f);

pub fn resolve_launch_price_bnb(platform: Option<&str>, quote_token: Option<&str>) -> Option<f64>;
pub fn floor_launch_price_bnb(launch_const_bnb: Option<f64>, min_rel_price_bnb: Option<f64>) -> Option<f64>;
pub fn floor_launch_price_bnb_value(launch_const_bnb: &JsValue, min_rel_price_bnb: &JsValue) -> JsValue; // 原值（含 BigInt/String/Bool）
pub fn p0_bnb_from_max_raising_values(max_raising_wei: &JsValue, quote_bnb_rate: &JsValue) -> Result<Option<f64>, JsTypeError>; // 正 BigInt rate→Err(MIX)
pub fn p0_bnb_from_max_raising_typed(max_raising_num: f64, quote_bnb_rate: f64) -> Option<f64>; // 可选数值快路径（不得用于 Value 对拍）

pub struct FitTickValue { pub trade_type: JsValue, pub bnb_amount: JsValue, pub token_amount: JsValue, pub price_bnb: JsValue }
pub fn fit_flap_p0_bnb_values(ticks: &[JsValue]) -> Result<Option<f64>, JsTypeError>; // BigInt 字段→Err(MIX)
pub fn fit_flap_p0_bnb_typed(ticks: &[FitTickF64]) -> Option<f64>; // 可选快路径，仅数值输入
pub struct Mulberry32 { a: i32 }
impl Mulberry32 { pub fn from_js_value(seed: &JsValue) -> Result<Self, JsTypeError>; /* BigInt seed→Err(MIX) */ }
```

### 7.3 数值顺序与确定性

- 禁止 FMA（`mul_add`、`+fma`、fast-math）与重排：`loss`/`delta`/`s += e1*e1 + e2*e2*4.0`/`post = k/(N2*N2)` 逐操作 IEEE RN。
- `jsnum::log` 须通过 100k V8 位级闸门（否则 `loss` 不接受、`fit` 不得宣布对拍通过）；`sqrt` 用硬件。
- `loss` 与最终返回 `1e9 + h`/`1e9 + b1` 分别按原式；`step *=0.5` 精确；循环嵌套/PRNG 调用序 14400 次不可省（即使 bestL==0 也跑满 1800 轮）。
- **禁止在 `fit` 中引入时钟/随机源**：PRNG 仅 `Mulberry32`（由 seed 派生）；`fit` 纯函数、零 I/O。

### 7.4 缓存实现（`richer-fa`，T4a）

- 实现 `FlapP0Cache` trait（默认内存/无缓存）；文件实现可选（M2/T4a）；SHA-1 用 `sha1` crate 或自写纯 Rust（`richer-fa` Cargo.toml 新增依赖，锁版本；`richer-core` 不新增）。指纹文本拼接必须用 `jsnum::to_string_value`/`number_to_string`（§4.1）；行解析用 `jsnum::string_to_number`（§4.2）；写失败仅 warn 文案逐字。

### 7.5 Cargo 口径（统一依赖表，QA B5）

| crate | 依赖变更 | 说明 |
|---|---|---|
| `richer-core` | 仅来自 `jsnum` 的 `zmij = "1.0.23"`（`Cargo.lock` 已有 1.0.23，由 serde_json 间接引入；新增为直接依赖，workspace/Cargo.toml 同步） | 本模块自身不新增依赖；**不加 `sha1`**；无 I/O |
| `richer-fa`（T4a） | 若用 `sha1` crate 实现指纹/缓存行，在 `richer-fa/Cargo.toml` 新增并锁版本（纯 Rust、确定性；或用自写 SHA-1）；workspace `Cargo.toml` 统一登记 | 缓存指纹/解析/SHA-1/文件适配全部在此层（§4） |
| `richer-core` 超越函数 | 内嵌 V8 `ieee754` 移植（无外部依赖）或验证通过的纯 Rust `libm` | 受 `js-numeric.md` 100k 位级闸门约束；禁止系统 libm 默认 |
| 其它 | 不新增 ICU/locale/rand/时间依赖 | `fit` 零 I/O、零时钟、零随机（除确定性 PRNG） |

> 上述 Cargo 更新由 T4a 实现任务执行（本次 spec 修订不改 Cargo 文件）；`zmij` 直接依赖与 `richer-fa` 的 `sha1` 口径须在 PR 中登记并在 `cargo test --workspace` 验证。

---

## 8. 验收清单（修订，QA 验证 B2/N3）

1. `cargo test -p richer-core` 全绿；`launch_price`/`jsnum` 零 DB/零网络/零时钟。
2. **前置闸门**：`jsnum::number_to_string` tie+≥100k fuzz；`jsnum::log` ≥100k V8 位级；**`jsnum` BigInt 比较（§3.5.5）与 `parse_int` V8 算法（§3.4）通过**（`js-numeric.md` §7.7–§7.9）。未通过前本模块不得判 PASS。
3. 三常量 bits 精确（`3e334f98528da557`/`3e37d2435bacbcee`/`3df5e9cbd963978f`）；`resolve`、`floor`（现有 43 例含 12 个 jsOnly quirk 经 Values adapter）+ **新增 BigInt floor 用例**（`(1n,"2e-9")→1n` 等，§6.3）、`p0`（现有 72 例 + **quoteBnbRate 正 BigInt 抛 mix TypeError**、0n/负 BigInt/前置 null 不抛）全部通过。
4. `Mulberry32::from_js_value` 对 fixture 22 种子（含 `"17"`/`null`/`undefined`/`NaN`/`±Inf`/小数/±2^32 回绕）前 4 个 u32/f64 bits 全等；**BigInt seed 抛 mix TypeError**（`from_js_value` 返回 Err，§6.3）。
5. **`rust/fixtures/core/launch-price.json` 228 例全部通过**：`fit_flap_p0_bnb` 43 例（含 B1/B2、2-tick、`{}`/NaN/0、大写 `BUY`、null 元素 TypeError、35-tick、12 fuzz、tie/str/null 补充）、`cache_*` 10+4+9 例由 `richer-fa` 承接（SHA-1 依赖在 FA）。
6. **补录用例**（§6.3）：上述 228 例已含 tie/str/null；**新增缺口中必须补录**——floor BigInt 组（`lp-floor-bigint-*`，含 `(1n,"2e-9")→{"$jsBigInt":"1"}`）、p0 BigInt rate（`$jsThrow` mix）、fit BigInt 字段（`$jsThrow` mix，trade_type BigInt 不抛）、mulberry32 BigInt seed（`$jsThrow` mix）；补录前对应验收项不得勾选。
7. `FitTickValue` Value 路径覆盖字符串/缺失/null/NaN/BigInt 字段与缓存指纹 `jsOnly` 例；不得用 typed `f64` 冒充 `undefined`、不得用 `to_number_value(BigInt)` 吞掉 mix TypeError。
8. 源码审查：`launch_price` fit/loss 无 FMA/`mul_add` 与重排；无 `f64::round`/`format!` 替代 jsnum；无 `SystemTime::now`/I/O/rand；`richer-core` 无 `sha1` 依赖；`richer-fa` Cargo 更新（如用 `sha1`）已登记。（注意：`jsnum::parse_int` 分支 C **按设计使用 `f64::mul_add`**，不属 fit/loss 禁 FMA 范围。）
9. 现有 JS 单测重放：`_test_launch_price_p0.cjs` A/B（C/D 归 T4a）、`_test_fa_backtest_speedups.cjs` C1 锚、`_test_current_vs_launch_factor.cjs` G/H 行为/常量断言。

---

## 9. OPEN-QUESTIONS（按 Lead 默认严格逐位复刻，已定/无悬空）

| # | 事项 | 裁定/落地 |
|---|---|---|
| Q1 | `Math.log` 位模式 | 与 `js-numeric.md` §8 Q1 同一裁定：内嵌 V8 `ieee754` 或经 100k bits 全等验证的实现；`fit` 验收以 `jsnum::log` 闸门通过为前提；禁止 std/libm 默认；若不可达为 blocking 并升级用户，不得容差。 |
| Q2 | `mulberry32` 导出/种子 API | 导出 `Mulberry32`；`from_js_value(&JsValue) -> Result<Self, JsTypeError>` 对齐 `a |= 0`（ToNumeric：Number/String/Bool/Null/Undefined→ToInt32；**BigInt→mix TypeError**）；另提供 `new_i32`；fixture 22 例 + BigInt seed 补录走 `from_js_value`。 |
| Q3 | `floor` 非 number 入参（含 BigInt） | **Lead 裁定严格 JS 语义**：提供 typed `Option<f64>` + `floor_launch_price_bnb_value(&JsValue) -> JsValue`（原值返回，含 BigInt/String/Bool）；BigInt↔String 比较按 jsnum StringToBigInt（`(1n,"2e-9")` 返回 `1n`，不是 `"2e-9"`）；现有 12 个 jsOnly + 新增 `lp-floor-bigint-*` 用例全通过；不得丢 quirk。 |
| Q4 | BigInt `$jsBigInt` 输入/输出与 p0 rate | `$jsBigInt` 由 codec 统一编解码（当前 72 例输入侧；新 floor BigInt 输出侧同编码）；`p0BnbFromMaxRaising` 的 `maxRaisingWei` 显式 Number(BigInt) 合法，**`quoteBnbRate` 正 BigInt 抛 `"Cannot mix BigInt and other types, use explicit conversions"`**，0n/负 BigInt 或 maxRaising 先拒返回 null；Value 入口返回 `Result<Option<f64>, JsTypeError>`。 |
| Q5 | `FitTick` 非 number/BigInt 字段 | `FitTickValue`（`JsValue` 字段）+ Value 主路径；字符串/缺失/null/NaN 保留 seed ToString vs loss ToNumber 分离；**任一 bnb/token/price 为 BigInt → 抛 mix TypeError**（`trade_type:BigInt` 仅不匹配 `'buy'`，不抛）；补录 `lp-fit-bigint-*`。 |
| Q6 | `Infinity` 写缓存 | 逐字复刻：`p0 != null && p0 > 0` 对 `Infinity` 为真 → 内存/文件写 `"Infinity"`；重载 `Number.isFinite` 拒（丢弃）；fixture `lp-cache-line-004` 已锁。 |
| Q7 | 缓存/SHA-1 归属 | 全部留 `richer-fa`（T4a）；`launch-price.json` 的 cache 组为消费端集成用例，由 `richer-fa` 实现/harness 承接；`richer-core` 零 sha1 依赖；若 `richer-fa` 用 `sha1` crate 则在其 Cargo.toml 更新并锁版本。 |
| Q8 | `test-matrix.json` 归属 | `test/_test_launch_price_p0.cjs` 应由 Lead/PM 同步为 `richer-core`；本 spec 不改 JSON。 |
| Q9 | 优化自由度 | 迁移先逐字 1800×4×2；任何加速须证明 PRNG 调用序/接受基/运算顺序不变，并以 B2 轨迹快照反证。 |
| Q10 | fixture 录制入口/内部态 | 采用已录制的**受审计源码插桩**方案（§6.1 `trace_source`/`mulberry32` 源码提取/真实 FA 临时文件 roundtrip + `sourceDigests`），不用手抄期望；补录用例由同一 recorder 流程生成并断言 `Object.is(p0, real)`。 |
| Q11 | 与新 QA 验证偏差联动 | BigInt 比较/相等与 `parse_int` 的 V8 分块 FMA 裁定见 `js-numeric.md` §8 Q9/Q10；本模块 floor/p0/fit/Mulberry32 已按同一严格 Node/V8 语义写入 §3.2/§3.3/§3.4/§3.5.1，无剩余裁量。 |

---

## 10. 关联文件（绝对路径）

- JS 源：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`
- 依赖 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/js-numeric.md`（Number→String/log/tie 闸门）
- QA 预审：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-core-leaves.md`
- **QA 实现验证报告（B2/N3 修正依据）**：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-core-leaves-verification.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`（§2 #7/#23、§3.3、§4 拓扑序 2、§4.1）
- 调用端 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`（§7.3、§9.2 `fa-t4a-p0-001`、§12 Q14）
- 已录制 fixture：`/Users/nobody1/Desktop/Codes/richer-js/rust/fixtures/core/launch-price.json`（**228 例**）；编码器 `/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/core-fixture-codec.cjs`；录制器 `/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/record-core-leaf-fixtures.cjs`
- 被测实现（QA 验证对象）：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/launch_price.rs`（§3.2 floor Value 适配器、§3.3 p0、§3.4 Mulberry32、§3.5 fit 均须按本修订复核）
- 测试锚：`/Users/nobody1/Desktop/Codes/richer-js/test/_test_launch_price_p0.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_fa_backtest_speedups.cjs`（C 段）、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_current_vs_launch_factor.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_backtest_quote_token_passthrough.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_cheat_gate_engine.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_launch_bundle_factors.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_since_entry_factors.cjs`
- 调用端 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`（`_perTokenLaunch` L1685、`_fitFlapP0` L1697、`_loadFlapP0Cache` L1722、`setLaunchPriceBnb` L1754、惰性触发 L2841、floor 调点见 §1.3）、`/Users/nobody1/Desktop/Codes/richer-js/src/collectors/fourmeme-ankr-ws-collector.js`（L26、L953–955）、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/cheat-snapshot.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/buy-point-snapshot.js`
- Rust 侧待建：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/launch_price/`、`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/flap_p0_cache.rs`（若采用）
