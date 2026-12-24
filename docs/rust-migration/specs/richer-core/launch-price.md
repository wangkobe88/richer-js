# M1-CORE 叶子规格：`richer-core::launch_price`（`launch-price.js` 全量）

- 任务：rm-js-archaeologist（M1-CORE-LEAVES / 依赖拓扑第 2 项）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 目标 crate：**`richer-core`**（零内部依赖；**依赖同 crate `jsnum`**；不依赖任何其它 crate）
- 对应台账：`docs/rust-migration/ledger.json` → `core.launch-price`（js: `src/market-analysis/launch-price.js`，M1）
- 对应测试矩阵：`docs/rust-migration/test-matrix.json` → `test/_test_launch_price_p0.cjs`（当前 `suggestedCrate: richer-analysis / pending-triage`；按依赖裁定 §2 / §4.1 应更新为 **`richer-core`**，本 spec 不改台账文件）
- 实测环境：Node v23.4.0 / V8 12.9.202.28-node.11（基准提交 JS 文件干净，本文行号即基线行号）
- JS 源文件：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`（216 行，`require` 数为 0）
- 原则：**逐位复刻**。`fitFlapP0Bnb` 对浮点运算顺序、32 位 PRNG 语义、种子 `Number→String` 文本、`Math.log` 位模式高度敏感；错误不可「容差兜底」，必须按 fixture 位级对拍。

---

## 1. 范围与导出清单

### 1.1 JS 导出（`module.exports`，L205–212）

| # | 导出 | 类型 | 说明 |
|---|---|---|---|
| 1 | `FOURMEME_LAUNCH_PRICE_BNB` | number 常量 | four.meme 主流档 P₀ = `4496173469e-18` |
| 2 | `FLAP_LAUNCH_PRICE_BNB` | number 常量 | flap 主力档 P₀ = `6.14 / (107036752 + 1e9)` |
| 3 | `FOURMEME_P0_MAXRAISING_COEF` | number 常量 | `3.1888e-10` |
| 4 | `resolveLaunchPriceBnb(platform, quoteToken)` | `(string\|null, string\|null) -> number\|null` | 平台常量锚解析 |
| 5 | `floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb)` | `(number\|null, number\|null) -> number\|null` | T130/T134 滚动地板 |
| 6 | `p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate)` | `(bigint\|number\|string, number) -> number\|null` | four.meme 闭式逐票 P₀ |
| 7 | `fitFlapP0Bnb(ticks)` | `(Array<Tick4>) -> number\|null` | flap 恒积曲线反解 P₀（坐标下降） |

### 1.2 JS 内部 helper（未导出，但必须实现并单测）

| 名称 | JS 位置 | Rust 对应 |
|---|---|---|
| `mulberry32(a)` | L115–121 | `pub struct Mulberry32` / `pub fn mulberry32(seed: i32) -> impl FnMut() -> f64`（建议放 `launch_price` 或 `jsnum` 并导出供单测/fixture） |
| `loss(R,h,lb,ls,cutoff)` 闭包 | L146–158（`fitFlapP0Bnb` 内） | 内部 `fn loss(scalars: &FitScalars, r: f64, h: f64, lb: f64, ls: f64, cutoff: f64) -> f64` |
| 种子折叠循环 | L161–165 | 内部 `fn seed_from_ticks(ticks: &[FitTick]) -> i32` |
| 坐标下降主循环 | L166–196 | `fit_flap_p0_bnb` 内（顺序不可改） |

### 1.3 调用端契约（实现在 `richer-fa` T4a，但为本模块缓存/指纹/消费者链的一部分，必须一起对拍）

| 调用端 | JS 位置 | 语义摘要 |
|---|---|---|
| FA `_perTokenLaunch(state)` | `FourMemeFactorAggregator.js` L1685–1689 | `ignoreLaunchPriceBnb===true` → `resolve`；否则 `state.launchPriceBnb > 0` → 它；否则 `resolve` |
| FA `setLaunchPriceBnb(token, p0)` | L1752–1760 | 非空 token && `p0 > 0` 才写；仅当已有 state 且 `!(state.launchPriceBnb > 0)` 时写（write-once） |
| FA flap 惰性拟合触发 | L2840–2852 | 仅 `!ignoreLaunchPriceBnb && platform==='flap' && !(launchPriceBnb>0) && _launchFitTicks.length<35 && tokenAmount>0`；满 35 调 `_fitFlapP0`，**无论成败清空缓冲**；`p0 != null && p0 > 0` 才落 `launchPriceBnb` |
| FA `_fitFlapP0(ticks)` 缓存/指纹 | L1697–1718 | 无路径直调 `fitFlapP0Bnb`；有路径走 sha1 缓存（§4） |
| FA `_loadFlapP0Cache()` | L1721–1744 | 缓存文件加载与容错（§4） |
| FA `_floorLaunchPriceBnb` 调点 | L6551、6967、9314、9333、9354、9363、9435、9519、10370、10743 | `floorLaunchPriceBnb(this._perTokenLaunch(state), state._minRelPriceBnb || state._firstBuyPriceBnb)`；部分点 `?? state._relFirstPriceBnb` 兜底 |
| four.meme collector | `src/collectors/fourmeme-ankr-ws-collector.js` L953–955 | `p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate)` → 非 null 才 `setLaunchPriceBnb(lower(token), p0)` |
| cheat-snapshot / buy-point-snapshot（M3） | `cheat-snapshot.js` L1383–1392、2047–2049；`buy-point-snapshot.js` L858–898 | `tokenMeta.launchPriceBnb > 0 ? 它 : resolveLaunchPriceBnb(platform, quoteToken)`；再 `floorLaunchPriceBnb(const, minRel)` |

### 1.4 非目标

- 不实现 `_ignoreLaunchPriceBnb` 机制/状态机本身（归 `richer-fa` T4a）；不实现链上 `getLogs`/曲线参数读取（M4 collector）。
- 不改变任何常量、阈值、拟合初值或迭代次数。

---

## 2. 精确常量（Node 23.4.0 实测；Rust 必须位级相等）

| 常量 | JS 表达式 | `String(v)` | `toPrecision(17)` | IEEE-754 bits (big-endian hex) |
|---|---|---|---|---|
| `FOURMEME_LAUNCH_PRICE_BNB` | `4496173469e-18` | `4.496173469e-9` | `4.4961734689999996e-9` | `3e334f98528da557` |
| `FLAP_LAUNCH_PRICE_BNB` | `6.14 / (107036752 + 1e9)` | `5.546337995470633e-9` | `5.5463379954706326e-9` | `3e37d2435bacbcee` |
| `FOURMEME_P0_MAXRAISING_COEF` | `3.1888e-10` | `3.1888e-10` | `3.1887999999999999e-10` | `3df5e9cbd963978f` |

Rust 建议直接写位精确构造，避免十进制字面量解析器差异论证成本：

```rust
pub const FOURMEME_LAUNCH_PRICE_BNB: f64 = f64::from_bits(0x3e334f98528da557);
pub const FLAP_LAUNCH_PRICE_BNB: f64 = 6.14_f64 / (107036752.0_f64 + 1e9_f64); // 断言 bits == 0x3e37d2435bacbcee
pub const FOURMEME_P0_MAXRAISING_COEF: f64 = f64::from_bits(0x3df5e9cbd963978f);
```

注意 `FLAP_LAUNCH_PRICE_BNB` 必须按原式 `6.14 / (107036752 + 1e9)` 计算（分母加法与除法都是单步 IEEE 运算，与 Rust 相同；但若改写成预计算字面量须用上述 bits 并注释来源）。`_test_current_vs_launch_factor.cjs` G 段源码锁字符串 `4496173469e-18` 与 `6.14 / (107036752 + 1e9)`——迁移后该源码锁应改为 Rust 常量位断言。

---

## 3. 逐函数语义

### 3.1 `resolveLaunchPriceBnb(platform, quoteToken)`

```js
function resolveLaunchPriceBnb(platform, quoteToken) {
  if (platform === 'fourmeme') return FOURMEME_LAUNCH_PRICE_BNB;
  if (platform === 'flap') return FLAP_LAUNCH_PRICE_BNB;
  return null; // gang/未知平台：旧口径
}
```

- 严格 `===`（区分大小写、不强制转换）；`quoteToken` 参数**完全不参与**返回值（2026-11-09 起 quote 盘同常量；保留参数仅签名兼容）。
- 无副作用、不抛异常。

| `platform` | 返回 |
|---|---|
| `'fourmeme'` | `4.496173469e-9`（任意 quoteToken） |
| `'flap'` | `5.546337995470633e-9`（任意 quoteToken，含非 null quote） |
| `'gang'` / `'FOURMEME'` / `'Flap'` / `''` / `null` / `undefined` / `123` / 对象 | `null` |

Rust 签名建议：`pub fn resolve_launch_price_bnb(platform: Option<&str>, _quote_token: Option<&str>) -> Option<f64>`；未知/大小写不符 → `None`。`None` 对应 JS `null`（消费方回落旧口径首可靠价）。

### 3.2 `floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb)`

```js
function floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb) {
  if (launchConstBnb === null || !(launchConstBnb > 0)) return null;
  if (minRelPriceBnb != null && minRelPriceBnb > 0 && minRelPriceBnb < launchConstBnb) {
    return minRelPriceBnb;
  }
  return launchConstBnb;
}
```

精确分支：

1. `launchConstBnb === null` **或** `!(launchConstBnb > 0)` → 返回 `null`。
   - `undefined`：`!(undefined > 0)` 为真 → `null`（与 `null` 同结果，但走的是第二个条件）。
   - `0`/`-0`/负数/`NaN`/`undefined`/`''`/`false` → `null`；`+Infinity` 通过（`Infinity > 0`）。
   - **JS 强制转换 quirk**：`launchConstBnb` 为非数字（数字字符串/布尔）时按 JS 关系比较转换；若通过检查且没有更小 minRel，**原样返回该非数字值**（实测 `floorLaunchPriceBnb('4.5e-9', 0) === '4.5e-9'`（字符串），`(true, 1e-9) === 1e-9`）。
2. `minRelPriceBnb != null`（排除 `null`/`undefined`）且 `minRelPriceBnb > 0` 且 `minRelPriceBnb < launchConstBnb`（**严格小于**）→ 返回 `minRelPriceBnb`（原样，含字符串 quirk：`(4.5e-9, '1e-9') === '1e-9'` 字符串）。
3. 否则返回 `launchConstBnb` 原值。

注意：
- `minRel === launchConst` 或更大 → 返回 `launchConstBnb`（不是 minRel；二者数值相等但对象身份/类型可能不同）。
- `minRel = NaN`：`NaN > 0` false → 返回 `launchConstBnb`。
- `minRel = -0`：`-0 > 0` false → 返回 `launchConstBnb`。
- `launchConst = Infinity` 且 `minRel = 1e-9` → `1e-9 < Infinity` true → 返回 `1e-9`。

实测表（`[launchConst, minRel] -> 结果`）：

| 输入 | 结果 |
|---|---|
| `[null, 1e-9]` | `null` |
| `[0, 1e-9]` / `[-0, 1e-9]` / `[-1, 1e-9]` / `[NaN, 1e-9]` | `null` |
| `[Infinity, 1e-9]` | `1e-9` |
| `[4.5e-9, 0]` / `[4.5e-9, null]` / `[4.5e-9, undefined]` / `[4.5e-9, NaN]` / `[4.5e-9, -1]` | `4.5e-9` |
| `[4.5e-9, 1e-9]` | `1e-9` |
| `[4.5e-9, 4.5e-9]` / `[4.5e-9, 5e-9]` | `4.5e-9` |
| `['4.5e-9', '1e-9']` | `'1e-9'`（字符串） |
| `[4.5e-9, '1e-9']` | `'1e-9'`（字符串 quirk） |
| `[true, 1e-9]` | `1e-9` |

Rust 建议：主签名 `pub fn floor_launch_price_bnb(launch_const_bnb: Option<f64>, min_rel_price_bnb: Option<f64>) -> Option<f64>`（业务调用面都是 number|null）；另在 fixture adapter 层用 `JsValueLike` 覆盖字符串 quirk（标 `jsOnly` 或实现 JS 强制转换）。若业务可接受 typed 签名，须在 OPEN-QUESTION 记录 quirk 不在核心复刻的裁定。

### 3.3 `p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate)`

```js
function p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate) {
  if (maxRaisingWei == null || !(Number(maxRaisingWei) > 0)) return null;
  if (quoteBnbRate == null || !(quoteBnbRate > 0)) return null;
  return Number(maxRaisingWei) * FOURMEME_P0_MAXRAISING_COEF / 1e18 * quoteBnbRate;
}
```

精确分支与运算顺序：

1. `maxRaisingWei == null`（`==` 宽松：捕获 `null` 与 `undefined`）→ `null`。
2. `Number(maxRaisingWei) > 0` 为假 → `null`：
   - `0n`/`-1n`/`0`/`-1`/`NaN`/`Infinity`? **注意 `Infinity > 0` 为真**（`10n**400n` → `Number` 为 `Infinity` → 通过，最终返回 `Infinity`）。
   - `''` → `Number('')=0` → `null`；`'abc'` → `NaN` → `null`；`true` → `Number(true)=1` → 通过（实测返回 `3.1888e-28`）。
   - 字符串按 §3.2（js-numeric.md）`Number(str)` 规则转换（含空白 trim、`0x` 十六进制、十进制小数/指数）。
   - BigInt → 最近偶数舍入 f64；`14100000000000000001n` 与 `14100000000000000000n` 同为 `1.41e19`；`9007199254740993n` → `9007199254740992`。
3. `quoteBnbRate == null` 或 `!(quoteBnbRate > 0)` → `null`（`undefined`/`null` 被 `== null` 捕获；`0`/负数/`NaN` 被 `> 0` 拒；`true` / `'0.5'` 按 JS 关系比较与后续乘法强制转换，`quoteBnbRate` **未**经过显式 `Number()`，其强制转换发生在 `> 0` 与乘法中）。
4. 返回值严格按**从左到右**运算顺序：
   `((Number(maxRaisingWei) * FOURMEME_P0_MAXRAISING_COEF) / 1e18) * quoteBnbRate`
   （不得改写为 `* (quoteBnbRate / 1e18)` 或先除后乘等不同结合序；实测两组顺序在该文样本上恰同，但语义上必须保持原 AST 顺序以防其它输入的 1 ulp 差异。）

实测表：

| `maxRaisingWei` | `quoteBnbRate` | 结果（`toPrecision(17)` / bits） |
|---|---|---|
| `14100000000000000000n` | `1` | `4.4962080000000003e-9` (`3e334fa20ac62a5d`) |
| `10000000000000000000000n` | `1/460`（`0.002173913043478261`） | `6.9321739130434782e-9` (`3e3dc6017da05bd6`) |
| `'14100000000000000000'` | `1` | `4.4962080000000003e-9`（同 BigInt） |
| `14100000000000000000`（number） | `1` | `4.4962080000000003e-9` |
| `'  0x10 '` | `1` | `5.1020799999999999e-27` (`3a7943a79f4bbfb5`) |
| `123456789012345678901234567890n` | `1.23` | `48.422518082715840` (`4048361512919dd8`) |
| `10n ** 400n` | `1` | `Infinity` |
| `1n` | `0.5` | `1.5944000000000000e-28` (`3a2943a79f4bbfb5`) |
| `9007199254740993n` | `1` | `2.8722156983518075e-12` (`3d8943a79f4bbfb5`) |
| `Number.MAX_VALUE` | `1` | `5.7324838684489521e+280` (`7a3943a79f4bbfb4`) |
| `true` | `1` | `3.1888000000000000e-28` (`3a3943a79f4bbfb5`) |
| `1` | `Infinity` | `Infinity` |
| `1` | `'0.5'` | `1.5944000000000000e-28` |
| `0n` / `''` / `'abc'` / `-1n` / `NaN` / `null` / `undefined` | `1` | `null` |
| `14100000000000000000n` | `0` / `null` / `undefined` | `null` |

注意：`A1` 的闭式 `4.496208e-9` 与常量 `4.496173469e-9` 相差 ~0.00077%（`_test_launch_price_p0.cjs` A1 容差 0.1%）：闭式系数 `3.1888e-10` 是五档拟合近似值，**不得**用常量替换闭式结果。

Rust 建议：
- 核心输入可用枚举 `MaxRaisingWei { BigInt(String/i128/u128), Number(f64), Str(String) }`，先做 JS `Number()` 转换（bigint→正确舍入 f64；str 按 jsnum `string_to_number`）再走 f64 公式；
- 业务链路（collector）传 bigint；若 Rust 收集层直接传 `u128` 或十进制串，转 f64 必须**最近偶数舍入**（`u128 as f64` 需单测确认；任意大数用 bignum/标准十进制解析）。
- 返回 `Option<f64>`（`null` → `None`；`Infinity` 合法返回 `Some(inf)`）。

### 3.4 `mulberry32(a)`（确定性 PRNG，逐位依赖 32 位 JS 语义）

JS 原文（L115–121）：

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

逐步语义（全部 int32/u32 封闭、无精度损失）：

1. `a |= 0`：初始种子 ToInt32（`NaN`→0；`4294967296`→0；`-1`≡`0xFFFFFFFF`≡`4294967295`）。
2. `a = (a + 0x6D2B79F5) | 0`：`0x6D2B79F5 = 1831565813`；在 double 中相加（整数和精确 ≤ ~2^32），再 ToInt32（等价 `wrapping_add` 到 int32）。
3. `t = Math.imul(a ^ (a >>> 15), 1 | a)`：
   - `a >>> 15`：把 `a` 的位模式当 u32 右移 15（高 15 位补 0），结果再参与 `^` 时转 int32；
   - `a ^ (...)`: 32 位异或（int32）；
   - `1 | a`：与 1 做位或（int32）；
   - `Math.imul(x, y)`：两参 ToUint32 后相乘，取低 32 位再解释为有符号 int32。
4. `t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t`：
   - 计算 `t ^ (t >>> 7)` → imul 第二参 `61 | t` → 结果与 `t` 用 double 相加（可为 ±2^32 量级、精确）→ `^ t` 转 int32。
5. 返回 `((t ^ (t >>> 14)) >>> 0) / 4294967296`：`t ^ (t >>> 14)` 得 int32，然后 `>>> 0` 转 **u32**（0..4294967295），除以 `2^32`（精确）得 `[0,1)` f64。

实测锚（前 3 个 u32 = `f64 * 2^32` 精确整数；f64 为 17 位精度）：

| 种子 | 第 1..3 个 u32 | 第 1..3 个 f64 |
|---|---|---|
| `0`（含 `NaN`、`4294967296`） | `1144304738, 1416247, 958946056` | `0.26642920868471265, 0.00032974570058286190, 0.22327202744781971` |
| `1` | `2693262067, 11749833, 2265367787` | `0.62707394058816135, 0.0027357211802154779, 0.52744703995995224` |
| `-1`（≡ `4294967295`） | `3850105811, 813802916, 3073704848` | `0.89642261411063373, 0.18947825673967600, 0.71565267816185951` |
| `696778`（B1 种子） | `4217061222, 172430807, 3205568762` | `0.98186107864603400, 0.040147175779566169, 0.74635463813319802` |
| `775375`（B2 种子） | `681777991, 1454962765, 2961554572` | `0.15873880847357213, 0.33875991706736386, 0.68954065721482038` |
| `18010`（t1 种子） | —（rnd4 见下） | `0.17423969949595630, 0.85455185221508145, 0.30861299228854477, 0.51631893264129758` |
| `379222`（t1p 种子） | — | `0.42743165628053248, 0.15570916072465479, 0.62560905353166163, 0.73570237215608358` |

Rust 参考实现（必须单测逐位对拍）：

```rust
#[derive(Clone, Copy)]
pub struct Mulberry32 { a: i32 }
impl Mulberry32 {
    pub fn new(seed_i32: i32) -> Self { Self { a: seed_i32 } }
    pub fn next_f64(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6D2B79F5u32 as i32);
        let a = self.a;
        let t0 = (a ^ ((a as u32 >> 15) as i32)).wrapping_mul(1 | a);
        let t1 = t0.wrapping_add((t0 ^ ((t0 as u32 >> 7) as i32)).wrapping_mul(61 | t0));
        let t = t1 ^ t0;
        let u = (t ^ ((t as u32 >> 14) as i32)) as u32;
        (u as f64) / 4294967296.0
    }
}
```

> `seed` 在 `fitFlapP0Bnb` 中恒为 `0..=1000002`（见 §3.5 折叠），`as i32` 无歧义；单测仍覆盖负数/大数种子 ToInt32 行为。

### 3.5 `fitFlapP0Bnb(ticks)`

#### 3.5.1 输入 / 输出契约

- 输入 `ticks`：JS 任意值；`if (!Array.isArray(ticks) || ticks.length < 2) return null;`（非数组、`[]`、单元素 → `null`；typed array/对象 → `null`）。
- 元素形状（`fitFlapP0Bnb` 只读 4 字段）：`{ trade_type, bnb_amount, token_amount, price_bnb }`。**注意**：`_fitFlapP0` 缓存指纹也只用这 4 字段；FA 状态 `_launchFitTicks` 实际存的正是这 4 键（从 tick 抽取）。
- 额外边界：`ticks.length ≥ 2` 但元素为 `null`/`undefined` 时，**预处理循环读取 `t.trade_type` 直接抛 TypeError**（实测 Node 23.4.0：`"Cannot read properties of null (reading 'trade_type')"` / `"Cannot read properties of undefined (reading 'trade_type')"`）。
- 字段不校验不强制转数：`buyA[i] = (t.trade_type === 'buy')`（**严格、大小写敏感**；`'BUY'`/缺失/其它 → 走卖分支 `ls`）；
  `gA[i] = t.bnb_amount; tokA[i] = t.token_amount; pxA[i] = t.price_bnb`。若字段为字符串/缺失，JS 在算术/`String()`/`Math.log` 处按 JS 强制转换与 NaN 传播（正常业务为 number）。
- 返回：`number`（`b0 / (1e9 + b1)`，位于 `b0/(1e9+b1)`，可能是 `Infinity`/`NaN`/负值/任意有限数，JS 不校验）；或 `null`（仅上述数组/长度前置不满足；元素抛错除外）。无副作用、无时钟、无 I/O、确定性。

#### 3.5.2 种子推导（L161–165）

```js
let seed = 0;
for (const c of String(ticks[0].price_bnb) + '|' + String(ticks[0].token_amount)) {
  seed = (seed * 31 + c.charCodeAt(0)) % 1000003;
}
```

- 拼接文本 = `js_number_to_string(price_bnb) + "|" + js_number_to_string(token_amount)`（若字段原本是字符串，则 `String(str)` 原样；`undefined`→`"undefined"`、`null`→`"null"`、`NaN`→`"NaN"`）。**`number_to_string` 必须与 js-numeric.md §3.1 逐位一致**（阈值 1e-7/1e21、`-0`→`0`、指数格式等）。
- 迭代语义：JS `for...of` 按 **Unicode code point** 迭代；`c.charCodeAt(0)` 取该 code point 的**首个 UTF-16 code unit**。对 BMP 字符（含 ASCII 数字）等价 `c as u32`；对星形平面字符（如某些 emoji）JS 取高代理位（`0xD800..0xDBFF`），Rust 若用 `char as u32` 会得到真实码点而分歧。**精确实现对已解码 code point 取 `encode_utf16().next()`**（业务上数字字段回退为 ASCII，但按此实现零成本保真）：
  ```rust
  for ch in s.chars() {
      let code = ch.encode_utf16(&mut [0u16; 2])[0] as i64;
      seed = (seed * 31 + code) % 1000003;
  }
  ```
- `seed` 始终为 `0..=1000002` 的整数（double 精确）；`%` 结果非负（因 seed≥0、code>0）。
- 空串不可能（至少含 `'|'`）；若首字段为 `''` 也含 `'|'`（code 124）。

实测种子：

| 用例 | `String(price_bnb) + '|' + String(token_amount)` | `seed` |
|---|---|---|
| B1 合成主档 30 tick | `5.726635762198851e-9\|17566378.978682518` | `696778` |
| B2 合成高开档 30 tick | `8.151141501161056e-9\|12286500.42484653` | `775375` |
| 2 tick 样本（`5.5e-9, 1e7`） | `5.5e-9\|10000000` | `614913` |
| `_test_fa_backtest_speedups` mkTicks(1) 35 tick | `5.5e-9\|9090909090909.092` | `18010` |
| 同上 mkTicks(1.0001) 35 tick | `5.5005499999999996e-9\|9090909090909.092` | `379222` |

#### 3.5.3 预抽标量数组（L133–143）

```js
const n = ticks.length;
const buyA = new Array(n), gA = new Array(n), tokA = new Array(n), pxA = new Array(n);
for (let i = 0; i < n; i++) {
  const t = ticks[i];
  buyA[i] = t.trade_type === 'buy';
  gA[i] = t.bnb_amount;
  tokA[i] = t.token_amount;
  pxA[i] = t.price_bnb;
}
```

此循环即抛 TypeError 的位置（`t` 为 null/undefined 时读 `trade_type`）。**此遍历是语义的一部分**（先全量提取再进入 loss），提取顺序不得与 seed 计算调换（seed 在预抽之后，但只读 `ticks[0]` 两字段；若 `ticks[0]` 为 null，预抽先抛错而非 seed 读取）。

#### 3.5.4 `loss(R, h, lb, ls, cutoff)` 精确语义（L146–158）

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

逐项钉死（Rust 实现不得重排/融合）：

1. **参数域守卫**：`!(R > 0 && h > -1e9 && lb > 0.5 && lb < 1.5 && ls > 0.5 && ls < 1.5)` → 返回字面量 **`1e18`**（`1000000000000000000.0`，精确可表示）。
   - 严格不等：`h == -1e9` 拒；`lb == 0.5` / `lb == 1.5` 拒；`ls` 同理；`R == 0` 拒。
   - 任一为 `NaN` → 条件链 false → `!false` = true → 返回 `1e18`。
   - 返回 `1e18` 而非 `Infinity`：当初始 `bestL` 为 `Infinity` 时 `1e18 < Infinity` 会接受该候选（当前坐标下降从初值单步无法越界，故实际不触发；仍必须逐字保留 `1e18`，勿改 `f64::INFINITY`）。
2. `N0 = 1e9 + h`；`k = N0 * R`（注意先加后乘）。
3. 状态 `eth = 0.0`、`N = N0`、`s = 0.0`。
4. 每 tick 顺序：
   - `de = if is_buy { lb * g } else { ls * g }`（乘法左操作数 lb/ls）
   - `eth += if is_buy { de } else { -de }`（**保持 `eth + (-de)` 写法**，不得改成 `eth -= de` 以规避 -0 边界差异；正常数值等价但按原文）
   - `N2 = k / (eth + R)`
   - `ds = if is_buy { N - N2 } else { N2 - N }`
   - `post = k / (N2 * N2)`（先平方后除）
   - `e1 = js_log(ds / tok)`（`jsnum::log`，V8 位模式；除法先于 log）
   - `e2 = js_log(post / px)`
   - `s += e1 * e1 + e2 * e2 * 4.0`：JS 左结合求值 `s = s + ((e1*e1) + ((e2*e2)*4))`；**不得**写成 `4.0 * e2 * e2`、`e2.powi(2)`、`mul_add`/FMA（Rust 默认不融合，但禁用 `-C target-feature=+fma`/fast-math 的构建假设必须写进实现注释；`#[target_feature]` 禁止）。
   - `N = N2`
   - **剪枝**：仅 `i < n - 1` 且 `s >= cutoff` 时立即 `return s`（含等于；最后一项不做剪枝）。`NaN` 的 `s` 满足比较恒 false → 继续；若最终 `s` 为 `NaN` 返回 `NaN`。
5. `loss` 的 `cutoff`：
   - 初始评估 `loss(b0,b1,b2,b3, Infinity)`：有限 `s` 恒 `< Infinity` 不剪枝；若 `s` 中途成 `Infinity`，`Infinity >= Infinity` 为 true → 提前返回 `Infinity`。
   - 候选评估 `loss(c0,c1,c2,c3, bestL)`：一旦部分和 `>= bestL` 即返回（候选终值只会因后续 `e²≥0` 不减；若有 `NaN` 后续和可能变 `NaN`，但被剪候选必 `>= bestL` 或 `NaN`，`l < bestL` 必 false，接受/拒绝结果与不剪枝相同——除 `Infinity` 之后接 `NaN` 的极端输入：剪枝返回 `Infinity` 而全算会 `NaN`；按 JS 现行代码逐字复刻剪枝即可）。

#### 3.5.5 坐标下降主循环（L166–196）

初值：

```text
b0 = 6.14        (R)
b1 = 107036752   (h)
b2 = 0.99        (lb)
b3 = 1.01        (ls)
step0 = 1.0
step1 = 2e7
step2 = 0.02
step3 = 0.02
bestL = loss(b0, b1, b2, b3, Infinity)
dirs = [1, -1]
```

主循环（**严格顺序**）：

```text
for it in 0..1800 {                       // 1800 轮
  for j in 0..4 {                         // j=0:R, 1:h, 2:lb, 3:ls
    for di in 0..2 {                      // di=0: d=+1, di=1: d=-1
      d = dirs[di]
      sj = (j==0 ? step0 : j==1 ? step1 : j==2 ? step2 : step3)
      r = rnd()                           // 每次迭代恰好调用 1 次 PRNG（共 14400 次）
      delta = d * sj * (0.3 + r)          // 左结合: ((d * sj) * (0.3 + r))
      c = b.clone()
      c[j] += delta                       // 只有当前坐标加 delta
      l = loss(c[0], c[1], c[2], c[3], bestL)
      if l < bestL {                      // 严格小于；相等/NaN 不更新
        b = c
        bestL = l
      }
    }
  }
  if it % 300 == 299 {                    // it = 299,599,899,1199,1499,1799 共 6 次
    step0 *= 0.5; step1 *= 0.5; step2 *= 0.5; step3 *= 0.5;
  }
}
return b0 / (1e9 + b1);
```

关键不可变点：
- **PRNG 调用次序 = `(it, j, di)` 字典序**，共 `1800 × 4 × 2 = 14400` 次；`rnd()` 只在 `delta` 表达式里调用一次；`loss` 不调用 PRNG。
- **接受即更新当前基**：同一 `(it, j)` 的 `di=1` 候选以 `di=0` 可能更新后的 `b` 为基础；`c` 每次从当前 `b` 完整复制。
- `delta` 精确顺序 `d * sj * (0.3 + rnd())`；`0.3 + r` 单步加法；不得改写 `sj * 0.3 + sj * r`。
- `step *= 0.5` 为精确二进制减半；6 次后终值：`step0=0.015625`、`step1=312500`、`step2=step3=0.0003125`。
- 最终返回 `b0 / (1e9 + b1)`：先 `1e9 + b1` 再除；不做任何校验/裁剪。
- 迭代次数 1800、方向 [1,-1]、坐标序 R→h→lb→ls、初值与步长均为业务契约（改任一值 P₀ 变）。

#### 3.5.6 临界行为实测

| 输入 | 返回 | 说明 |
|---|---|---|
| `[]` / 单元素 / `null` / `undefined` / `{length:2}` | `null` | `Array.isArray` 或 `length < 2` |
| 合成主档 B1（30 tick，R=6.14,h=107036752,lb=0.99，初值恰为真值） | `5.546337995470633e-9`（bits `3e37d2435bacbcee`，**Object.is 等于 `FLAP_LAUNCH_PRICE_BNB`**） | 初始 `loss=0`（实测），任何候选 `l < 0` 不成立 → **零次接受**，直接返回初值比 `6.14/(1e9+107036752)`；B1 只验证初始路径，不验证下降 |
| 合成高开档 B2（30 tick，R=8.53,h=70911234） | `7.9377775096150861e-9`（bits `3e410bd6deacf562`） | 完整下降路径锚；见 §6 中间快照 |
| 2 tick（buy 0.1/1e7/5.5e-9；buy 0.2/1.8e7/5.8e-9） | `5.4812687604172860e-9` | seed 614913；64 次接受 |
| 2 tick（buy 0.1/1e7/5.5e-9；sell 0.05/8e6/6.1e-9） | `5.7331300078656605e-9` | |
| 2 tick（sell 0.1/1e7/5.5e-9；buy 0.2/1.8e7/5.8e-9） | `5.6582420179997863e-9` | |
| 2 tick（全 sell） | `5.8222217777198235e-9` | |
| 2 tick 全零（bnb=0,tok=0,price=0） | `5.546337995470633e-9`（=FLAP 常量） | `loss` 变 `Infinity`/`NaN`、无接受 → 初值 |
| 2 tick NaN bnb | `5.546337995470633e-9` | 同上 |
| 2 tick 价格含 0 | `5.546337995470633e-9` | `log(post/0)=Infinity`；见 §3.5.4 剪枝 |
| 2 tick token_amount 含 0 | `5.546337995470633e-9` | |
| 2 tick `{}` / 缺字段 | `5.546337995470633e-9` | 全部 NaN → 初值 |
| `trade_type:'BUY'`（大写）+ `'sell'` | `6.1749921092160566e-9` | `'BUY'` 被判非 buy → sell 分支 |
| `[null, tick]` / `[undefined, tick]` | 抛 `TypeError`（文案见 §3.5.1） | Node 23.4.0 录制 |

> 价格/代币量级：B1/B2 使用 `price_bnb ≈ 5.7e-9~1e-8`、`token_amount ≈ 1e7`、`bnb_amount ≈ 0.1`（与 FA 真实 flap 票一致）。

---

## 4. 调用端缓存 / 指纹契约（FA `_fitFlapP0` / `_loadFlapP0Cache`，实现归 `richer-fa` T4a）

> 源码：`FourMemeFactorAggregator.js` L1697–1744。缓存**只做加速、不改变输出**（同输入同 P₀；`_test_fa_backtest_speedups.cjs` C1 以 `Object.is` 锁定）；但指纹/序列化依赖 `jsnum::number_to_string`，故合同在此写死。

### 4.1 缓存路径开关

- `this._flapP0CachePath = config.flapP0CachePath || null`（假值 → 无缓存，直调 `fitFlapP0Bnb`）。
- 有路径时：首次调用若 `this._flapP0Cache === null` 调 `_loadFlapP0Cache()`；之后复用内存 Map。
- M1 建议：`richer-fa` 定义 `trait FlapP0Cache { fn get(&self, hash: &str) -> Option<f64>; fn put(&mut self, hash: &str, p0: f64); }`，默认 `MemoryCache`/`Noop`；文件实现（可选 feature/M2）。

### 4.2 指纹（cache key）

```js
let fp = 'flap-fit-v1|' + ticks.length + '|';
for (let i = 0; i < ticks.length; i++) {
  const t = ticks[i];
  fp += t.trade_type + ',' + t.bnb_amount + ',' + t.token_amount + ',' + t.price_bnb + '|';
}
const hash = crypto.createHash('sha1').update(fp).digest('hex');
```

- 文本拼接规则（JS `+` 串联，逐字段 `js_to_string_value`）：
  - 版本串固定 `'flap-fit-v1'`（**改 `fitFlapP0Bnb` 算法/输出时必须同步改版本串并换缓存**，见 JS 注释）；
  - `ticks.length` 用 `number_to_string`（整数）；
  - 每 tick：`trade_type + ',' + bnb_amount + ',' + token_amount + ',' + price_bnb + '|'`；
  - `undefined`→`"undefined"`、`null`→`"null"`、数字按 §3.1（例：`5.5e-9`、`9090909090909.092`、`5.5005499999999996e-9`、`5.5e-9`）；字符串原样；无空格分隔。
- SHA-1 输入为上述字符串的 **UTF-8 字节**；输出**小写 40 位 hex**（Node `crypto.createHash('sha1').update(fp).digest('hex')`）。
- 实测指纹：
  - `_test_fa_backtest_speedups` mkTicks(1) 前 35 tick：`fp` 前缀 `flap-fit-v1|35|sell,0.05,9090909090909.092,5.5e-9|buy,0.07,12791228871630.883,5.4725e-9|...`，`fp.length=1702`，sha1 = **`19cb3cadefc9dbe3941e2ce6b02e34739654b5a4`**，p0 = **`2.91637548546756e-10`**（bits `3df40a8ac1453783`）；
  - mkTicks(1.0001) 前 35 tick：`fp.length=1722`，sha1 = **`3aa0fc10919e3c8a294c71875d4bb76173ee49ca`**，p0 = **`2.9004661064854216e-10`**；
  - 缓存文件行实测：`19cb3cadefc9dbe3941e2ce6b02e34739654b5a4 2.91637548546756e-10\n`（p0 以 `number_to_string` 写入）。
- Rust 侧 SHA-1 需确定性实现（`sha1` crate 或纯 Rust；须加入依赖评估/锁版本；避免任何 locale/paths 影响）；hex 小写。

### 4.3 命中 / 写入 / 文件格式

```js
const hit = this._flapP0Cache.get(hash);
if (hit !== undefined) return hit;
const p0 = _fitFlapP0Bnb(ticks);
if (p0 != null && p0 > 0) {
  this._flapP0Cache.set(hash, p0);
  try { fs.appendFileSync(this._flapP0CachePath, `${hash} ${p0}\n`); }
  catch (e) { this._logger?.warn?.(`flap P0 拟合缓存写入失败（不影响本次结果）: ${e.message}`); }
}
return p0;
```

- 命中判定 `hit !== undefined`：缓存值即使是 `-0`/`0`/`NaN` 也会返回（正常路径不会存入这些）；内存 Map 存 `p0` 原值（包括 `Infinity`，因 `Infinity > 0` 为 true；`NaN > 0` false 不存）。
- `p0 == null` 或 `p0 <= 0`（含 `NaN`）→ **不写缓存、直接返回 p0**。
- 写文件：向路径**追加**一行 `${hash} ${p0}\n`，p0 文本用 `number_to_string(p0)`（有限数最短往返文本；`Infinity` 写 `"Infinity"`）。
- 写失败（如权限/目录问题）**只 warn、不抛**，不影响返回值。
- 命中不重复写（`_test_fa_backtest_speedups` C1 断言行数保持 1）。

### 4.4 `_loadFlapP0Cache` 读取语义

```js
const map = new Map();
try { fs.mkdirSync(path.dirname(this._flapP0CachePath), { recursive: true }); }
catch (e) { warn(`flap P0 拟合缓存目录创建失败: ${e.message}`); }
try {
  const txt = fs.readFileSync(this._flapP0CachePath, 'utf8');
  for (const line of txt.split('\n')) {
    if (line.length < 43 || line[40] !== ' ') continue;
    const hash = line.slice(0, 40);
    const v = Number(line.slice(41));
    if (!Number.isFinite(v) || !(v > 0)) continue;
    map.set(hash, v);
  }
} catch (e) {
  if (e.code !== 'ENOENT' && warn) warn(`flap P0 拟合缓存读取失败（按空缓存继续）: ${e.message}`);
}
this._flapP0Cache = map;
```

精确要点（全部纳入 Rust 内存/文件缓存实现）：
- 先递归 `mkdir` 父目录；失败仅 warn，继续尝试读。
- `split('\n')` 行切分；空行/短行跳过（**`line.length < 43` 跳过**：40 位 hash + 1 空格 + 至少 2 字符值；实测 `40位hash + " 5"` 长 42 **被跳过**，`" 0.5"` 长 44 接受）。
- `line[40] === ' '`（第 41 个字符必须是普通空格；`\t` 不接受）；`hash = line.slice(0, 40)` **不校验 hex 合法性**。
- `Number(line.slice(41))` 使用 `jsnum::string_to_number` 完整 JS 规则（实测接受：`0.5`、`1e-9`、` 1`（前导空格）、`1e-9 `（尾随空格）、`0x10`→`16`；拒绝：`NaN`→非有限、`Infinity`→非有限、`0`/`-1`→非正；注意 `1e-9\n` 经 split 不加换行；若 CRLF 残留 `\r`，`Number` trim 会接受）。
- 仅 `Number.isFinite(v) && v > 0` 入 Map；`map.set` 后者覆盖前者（重复 hash 最后一次胜出；Map 插入序与业务无关）。
- 读失败：`ENOENT` 静默（空缓存继续）；其它错误 warn 并继续空缓存。
- 加载完成写回 `this._flapP0Cache = map`（即使 mkdir/read 失败）。
- **文件缓存读取是可达性边缘**：若文件被手改写入非最短文本（如 `2.916375485467560e-10`），缓存命中返回的 `Number(...)` 与重新拟合的 double 可能差 1 ulp；正常由本程序追加的文本经 shortest round-trip 必与 `p0` 位级一致。逐字复刻读取即可。

---

## 5. 测试锚拆解

### 5.1 `test/_test_launch_price_p0.cjs`（核心验收锚）

| 段 | 用例 | 断言 | Rust 对应 |
|---|---|---|---|
| A1 | `p0BnbFromMaxRaising(14100000000000000000n, 1)` | 与 `FOURMEME_LAUNCH_PRICE_BNB` 相对误差 < 0.1%；实测值 `4.4962080000000003e-9` | 位级相等 fixture + 容差断言 |
| A2 | `p0BnbFromMaxRaising(10000000000000000000000n, 1/460)` | 与 `6.932e-9` 相对误差 < 1%；实测 `6.9321739130434782e-9` | 同上 |
| A3 | `maxRaising=0n` / `rate=0` / `rate=null` | `null` | 同上 |
| B1 | `fitFlapP0Bnb(synthTicks(30, 6.14, 107036752))` | 相对 `FLAP_LAUNCH_PRICE_BNB` 误差 < 1%；**实测恰等于常量**（loss 初值 0，零更新） | 位级 + 轨迹断言（零接受） |
| B2 | `fitFlapP0Bnb(synthTicks(30, 8.53, 70911234))` | 与 `7.97e-9` 相对误差 < 3%；实测 `7.9377775096150861e-9` | 位级 + 中间快照 |
| B3 | `[]`、单 tick | `null` | 同上 |
| C1–C4 | FA `_perTokenLaunch` | 真实 P₀ 优先 / `launchPriceBnb=0` → 平台常量 / 未知平台 `null` | 归 `richer-fa` T4a |
| D1–D3 | FA flap 35 tick 惰性拟合 / fourmeme 不拟合 / 已注入不覆盖 | 归 `richer-fa` T4a | T4a fixture `fa-t4a-p0-001` |

合成曲线生成器（fixture 生成器必须同式，用 `Math.sin`！）：

```js
function synthTicks(n, R, h, lb = 0.99) {
  const N0 = 1e9 + h, k = N0 * R;
  let eth = 0, N = N0;
  const out = [];
  for (let i = 0; i < n; i++) {
    const g = 0.1 + 0.02 * Math.sin(i);
    const de = lb * g; eth += de;
    const N2 = k / (eth + R);
    out.push({ trade_type: 'buy', bnb_amount: g, token_amount: N - N2, price_bnb: k / (N2 * N2) });
    N = N2;
  }
  return out;
}
```

> 注意：`synthTicks` 用 JS `Math.sin` 生成输入，fixture 应**直接固化生成出的 30/35 条数值**（不要求 Rust 侧重算 `Math.sin`）；上表给出的首 tick 数值即可作为输入种子核对。

### 5.2 `test/_test_fa_backtest_speedups.cjs` C1（缓存）

- 以 `flapP0CachePath` 构造 FA、喂 36 tick flap（前 35 参与拟合）；断言 `Object.is(state.launchPriceBnb, fitFlapP0Bnb(ticks.slice(0,35)))`、首跑落 1 行、第二实例命中不重算（文件仍 1 行）、不同 `seedP=1.0001` 独立算并追加（2 行）→ 锚见 §4.2 的 sha1/p0。
- 另 A/B/D 段不使用 `launch_price`。

### 5.3 `test/_test_current_vs_launch_factor.cjs`

- G 段源码锁：文件含 `4496173469e-18`、`6.14 / (107036752 + 1e9)`、`_perTokenLaunch` 优先级、`_resolveLaunchPriceBnb(state.platform, state.quoteToken)`（Rust 侧改为常量位断言 + 结构/行为断言）。
- H 段行为：fourmeme 分母=FM 常量、flap（含 quote 盘）分母=FL 常量、gang=null 旧口径。
- `_test_backtest_quote_token_passthrough.cjs` A 段：同一两态常量断言；`_test_cheat_gate_engine.cjs` L441 使用 FM 常量作价；`_test_launch_bundle_factors.cjs` S5/J 段与 `_test_since_entry_factors.cjs` J7c 是 FA 消费点源码锁（`_floorLaunchPriceBnb` 用法），归 T4a/后续切片行为对拍。

---

## 6. Fixture 清单：`rust/fixtures/core/launch-price.json`

### 6.1 Schema

沿用 `rust/fixtures/core/*.json` 与 T1/T3 编码约定（`$jsNumber` / `$jsUndefined` / `$jsThrow`）：

```json
{
  "schemaVersion": 1,
  "file": "rust/fixtures/core/launch-price.json",
  "module": "core.launch-price",
  "jsModule": "src/market-analysis/launch-price.js",
  "baselineCommit": "093732b3",
  "oracle": { "node": "v23.4.0", "v8": "12.9.202.28-node.11" },
  "fixtures": [
    {
      "id": "lp-const-001",
      "op": "constants",
      "expected": {
        "FOURMEME_LAUNCH_PRICE_BNB": { "value": 4.496173469e-9, "bits_be": "3e334f98528da557", "string": "4.496173469e-9" },
        "FLAP_LAUNCH_PRICE_BNB": { "value": 5.546337995470633e-9, "bits_be": "3e37d2435bacbcee", "string": "5.546337995470633e-9" },
        "FOURMEME_P0_MAXRAISING_COEF": { "value": 3.1888e-10, "bits_be": "3df5e9cbd963978f", "string": "3.1888e-10" }
      }
    },
    {
      "id": "lp-resolve-001",
      "op": "resolve_launch_price_bnb",
      "input": { "platform": "flap", "quoteToken": "0xquote" },
      "expected": { "value": 5.546337995470633e-9, "bits_be": "3e37d2435bacbcee" }
    }
  ]
}
```

- 浮点输出一律附 `bits_be`（16 位 big-endian hex）；`null` 用 JSON `null`；输入特殊值用 `$jsNumber`；BigInt 输入用 `{"$jsBigInt":"14100000000000000000"}`（或字符串字段 + op 显式 bigint 标志；沿用 T1 未定义 BigInt 编码时可新增 `$jsBigInt` 并在 spec/loader 登记）。
- `op` 集合：`constants`、`resolve_launch_price_bnb`、`floor_launch_price_bnb`、`p0_bnb_from_max_raising`、`mulberry32`、`fit_flap_p0_bnb`、`cache_fingerprint`、`cache_line_parse`（后两个为 FA 缓存联动，可放 `richer-fa` fixture，但指纹输入文本/SHA-1/解析结果必须与此处同源）。
- `fit_flap_p0_bnb` 用例输入 = 4 字段 ticks 全量数值（或 `synthTicks` 参数 + 固化首 tick 断言）；期望 = `{p0, p0_bits_be, seed, seed_str, best_l0, accepts, snapshots?}`，其中 `snapshots` 可选记录第 0/299/1799 轮后的 `b0,b1,b2,b3,bestL,step0..3`（§6.2 已给出 B2 实测值）。

### 6.2 必含用例与实测期望

| id | 场景 | 关键期望（实测 Node 23.4.0） |
|---|---|---|
| `lp-const-001` | 三常量 | 位值见 §2 |
| `lp-resolve-001..008` | `'fourmeme'`/`'flap'`（不同 quoteToken）/`'gang'`/`'FOURMEME'`/`''`/`null`/`undefined`/`123` | 常量或 `null`（§3.1） |
| `lp-floor-001..015` | §3.2 全表（含 `Infinity`、字符串/布尔 quirk，quirk 标 `jsOnly` 或 typed 裁定） | §3.2 表 |
| `lp-p0-001..014` | §3.3 全表（BigInt/number/string/hex/超大/非法/`true`/`Infinity`/rate 边界） | §3.3 表（含 bits） |
| `lp-mulberry32-001..007` | 种子 `0`/`1`/`-1`/`4294967295`/`4294967296`/`NaN`/`696778`/`775375`/`18010`/`379222` 前 3–4 输出（u32 + f64 bits） | §3.4 表 |
| `lp-fit-001` | B1 synth 30（R=6.14,h=107036752） | p0=`5.546337995470633e-9` bits `3e37d2435bacbcee`（`Object.is` 常量）；seed `696778`；seedStr 见 §3.5.2；`best_l0=0`、`accepts=0` |
| `lp-fit-002` | B2 synth 30（R=8.53,h=70911234） | p0=`7.9377775096150861e-9` bits `3e410bd6deacf562`；seed `775375`；`seedStr="8.151141501161056e-9|12286500.42484653"`；`best_l0=9.9212596969271623`；`accepts=115`；第 0 轮后 `b=(6.5987388084735716, 90878047.378282666, 1.0066597559200601, 1.01)`、`bestL=5.6404848171428510`；第 299 轮后 `b=(8.1923138473276040, 38362498.057555079, 0.98340106057096277, 1.01)`、`bestL=0.0052504930861109779`、`step=(0.5,1e7,0.01,0.01)`；第 1799 轮终态 `b=(8.4248218488856281, 61357771.577822857, 0.98851854412976570, 1.01)`、`bestL=0.00043494079868866971`、`step=(0.015625,312500,0.0003125,0.0003125)` |
| `lp-fit-003..006` | 2 tick：buy+buy / buy+sell / sell+buy / all-sell | `5.4812687604172860e-9` / `5.7331300078656605e-9` / `5.6582420179997863e-9` / `5.8222217777198235e-9`；seed 均 `614913`（首 tick 相同） |
| `lp-fit-007..011` | 全零 / NaN bnb / price=0 / tok=0 / 缺字段 | 均 `5.546337995470633e-9`（初值，无更新） |
| `lp-fit-012` | 大写 `'BUY'` + `'sell'` | `6.1749921092160566e-9` |
| `lp-fit-013` | `[]` / 单 tick / `null` / `undefined` / `{length:2}` | `null` |
| `lp-fit-014` | `[null, tick]`、`[undefined, tick]` | `$jsThrow:{name:"TypeError",message:"Cannot read properties of null (reading 'trade_type')"}` / `"...undefined..."` |
| `lp-fit-015` | mkTicks(1) 35 tick | p0=`2.91637548546756e-10` bits `3df40a8ac1453783`；seed `18010`；sha1 `19cb3cadefc9dbe3941e2ce6b02e34739654b5a4` |
| `lp-fit-016` | mkTicks(1.0001) 35 tick | p0=`2.9004661064854216e-10`；seed `379222`；sha1 `3aa0fc10919e3c8a294c71875d4bb76173ee49ca` |
| `lp-fit-017` | 种子敏感性：同 2 tick 把首 tick price 由 `5.5e-9` 改 `5.5000001e-9` / `5.5001e-9` | `5.4778154709418203e-9` / `5.4692050683917604e-9`（证明 seed 文本必须逐字一致） |
| `lp-cache-001..006` | 指纹文本构造 / sha1 / 行写入格式 / 加载行解析 | `flap-fit-v1|35|...` + sha1 + 行 `"{hash} {p0}\n"`；解析：len<43 跳过、`line[40]!==' '` 跳过、`Number` 规则（`0x10→16`、`Infinity`/`NaN`/`0`/`-1` 拒）、重复 hash 后者胜出、ENOENT 静默 |

> fixture 期望中的 `Math.sin` 合成输入与 cache 测试 tick 必须按 JS 原样生成后**逐字段固化**（如 `synthTicks` 的每个 `bnb_amount/token_amount/price_bnb` 精确十进制字符串），Rust 不重算 `Math.sin`。

### 6.3 差分 fuzz（QA）

- 随机 flap tick 流（确定性 PRNG，seed 入 fixture）：n ∈ {2,3,5,10,30,35,50}；价格 ~1e-10..1e-7、bnb ~0.001..1、token ~1e4..1e9；buy/sell 混合。对每例断言 `fitFlapP0Bnb` **位级相等**（`to_bits()`），并记录 `seed`/`accepts`/`bestL` 作为中间锚；至少 200 例。任何 1 ulp 差异须定位到 `js_log`/运算顺序/编译融合，不允许放宽容差。
- 边界随机：零/负/NaN/Infinity/零 token/零 price/缺字段/字符串字段（若 adapter 支持）；`trade_type` 大小写/空串/非字符串。
- `mulberry32` 随机种子 500 个 × 前 8 输出位级对拍。
- `p0BnbFromMaxRaising` 随机 BigInt（含 >2^53、>2^64、>10^308）与十进制字符串/hex 字符串对拍。
- 缓存：随机指纹文本（含 `undefined`/`null`/科学计数数字）对拍 sha1 与行解析结果。

---

## 7. Rust 实现建议

### 7.1 文件布局

```
rust/crates/richer-core/src/launch_price/
  mod.rs          # 常量 + resolve/floor/p0 + re-export
  fit.rs          # fit_flap_p0_bnb + FitTick/FitScalars + loss + 种子折叠
  prng.rs         # Mulberry32（或放 jsnum::bitwise 之上；依赖 jsnum 位运算 helper）
  tests.rs        # 常量位断言、loss 单元、坐标下降轨迹、fixture 驱动
```

`rich-core` `Cargo.toml` 仅依赖 `serde`/`serde_json`/`rust_decimal`（现有）；本模块**零新依赖**（SHA-1 缓存实现归 `richer-fa`，若引入 `sha1` crate 在那里评估）。

### 7.2 类型与接口建议

```rust
pub const FOURMEME_LAUNCH_PRICE_BNB: f64 = f64::from_bits(0x3e334f98528da557);
pub const FLAP_LAUNCH_PRICE_BNB: f64 = 6.14_f64 / (107036752.0_f64 + 1e9_f64);
pub const FOURMEME_P0_MAXRAISING_COEF: f64 = f64::from_bits(0x3df5e9cbd963978f);

pub fn resolve_launch_price_bnb(platform: Option<&str>, quote_token: Option<&str>) -> Option<f64>;
pub fn floor_launch_price_bnb(launch_const_bnb: Option<f64>, min_rel_price_bnb: Option<f64>) -> Option<f64>;
pub fn p0_bnb_from_max_raising(max_raising_wei: &JsBigNumber, quote_bnb_rate: Option<f64>) -> Option<f64>;

#[derive(Debug, Clone, Copy)]
pub struct FitTick<'a> { // 或 owned 4 字段；trade_type 保留原始字符串/值语义
    pub trade_type: &'a str, // 或 JsValueLike
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub price_bnb: f64,
}
pub fn fit_flap_p0_bnb(ticks: &[FitTick<'_>]) -> Option<f64>;
pub fn mulberry32(seed: i32) -> Mulberry32;
```

- `maxRaisingWei` 用 `JsBigNumber`（`BigInt(String)` / `Number(f64)` / `String(String)`）或由调用方先按 jsnum 转 `f64`；转换逻辑放 jsnum/adapter（§3.3）。
- `FitTick`：业务链路正常类型是 `f64` + `&str`；若需对拍字符串/缺失字段 quirk，提供 `from_js_values` adapter（用 `JsValueLike` + `js_to_number`/`js_to_string`）并将 typed 主路径与 quirk 路径分开测试。`trade_type === 'buy'` 严格比较。
- 异常：`fit_flap_p0_bnb` 对 `null`/`undefined` 元素返回 `Err(TypeError)`（或 typed API 直接要求 `&[FitTick]`，由 adapter 层产生同文案错误；fixture 以 `$jsThrow` 编码）；`ticks.len() < 2` 返回 `Ok(None)`。
- 不暴露 `loss` 为公开 API 也可，但建议 `pub(crate)` 供单测直接喂边界（守卫、cutoff、NaN）。

### 7.3 数值顺序与构建确定性

- **禁止 FMA 融合**（`mul_add`、`-C target-feature=+fma`、`-ffast-math` 等价物）：`s += e1*e1 + e2*e2*4.0`、`delta = d*sj*(0.3+r)`、`post = k/(N2*N2)` 必须逐操作 IEEE round-to-nearest。
- `jsnum::log` 必须与 V8 位模式一致（见 `js-numeric.md` §3.12/§8 Q1）。在 `jsnum` 未锁定位模式前，`fit.rs` 可用受控 `pub fn log(x: f64) -> f64 { crate::jsnum::log(x) }`，单测直接断 `Math.log` 样本 bits。
- `rnd()` 每轮调用 1 次 → 用 `for it in 0..1800 { for j in 0..4 { for di in 0..2 { ... } } }` 原样嵌套；不要把 `dirs` 改成迭代器导致不同顺序；不要提前终止（即使 `bestL == 0` 也必须跑完 1800 轮，PRNG 状态无关紧要但步长/浮点对拍要求一致；若未来优化须证明输出位级不变）。
- `step *= 0.5` 用精确除以 2；`1e9 + h` 在 `loss` 与最终返回处都要按原表达式计算（不要缓存最终 `1e9+b1` 到 early exit 之外逻辑改变）。
- 可空/NaN：Rust `f64` 原生支持 NaN/±Inf；`!(R > 0.0 && ...)` 布尔取反在 NaN 下与 JS 一致；`partial_cmp` 不要用于守卫（NaN 语义不同），直接用 `>`/`<` 运算符（Rust 对 NaN 返回 false，与 JS 一致）。

### 7.4 缓存（richer-fa 侧）

- `_fit_flap_p0` 与 `_load_flap_p0_cache` 在 T4a 实现；M1 需提供 `flap_p0_fingerprint(ticks: &[FitTick]) -> String`（用 `jsnum::number_to_string`/`to_string_value` 拼文本）与 `sha1_hex_utf8(&str) -> String`（由 richer-fa 或 core 内纯实现；SHA-1 算法与输入为 ASCII/UTF-8 字节，注意 sha1 结果小写）。若放 core，统一供 M2/回测复用。
- 文件 I/O 错误处理语义（warn 文本、ENOENT 静默、mkdir 递归、追加写）按 §4；M1 可不落文件实现，仅 trait + 内存 + 指纹/解析纯函数。

---

## 8. 验收清单

1. `cargo test -p richer-core` 全绿；`jsnum` 与 `launch_price` 单测零 DB/网络/时钟。
2. 三常量 `to_bits()` 与 §2 完全一致（`3e334f98528da557` / `3e37d2435bacbcee` / `3df5e9cbd963978f`）。
3. `resolveLaunchPriceBnb` 全分支（含 `'gang'`/大小写/`null`/`undefined`）与 `floorLaunchPriceBnb` 全表（含 `Infinity`/`-0`/`NaN`/严格 `<`/相等）通过。
4. `p0BnbFromMaxRaising` 全表（BigInt/number/string/hex/`true`/`Infinity`/超大/非法/left-to-right 运算顺序）位级或 `null` 一致。
5. `mulberry32` 种子 `0/1/-1/4294967295/4294967296/NaN/696778/775375/18010/379222` 输出 u32/f64 位级一致（至少 4 个输出）。
6. `fitFlapP0Bnb`：
   - B1 返回位等于 `FLAP_LAUNCH_PRICE_BNB`（`accepts=0`、`best_l0=0`）；
   - B2 返回 `7.9377775096150861e-9`（bits `3e410bd6deacf562`），且 `seed=775375`、`best_l0=9.9212596969271623`、`accepts=115`、第 0/299/1799 轮快照 `b/bestL/step` 逐位一致；
   - 2-tick / 全零 / NaN / 缺字段 / `'BUY'` / 数组长度 null 分支 / null 元素 TypeError 文案全部通过；
   - 35-tick mkTicks(1)/(1.0001) 的 p0/seed/sha1 锚通过；
   - 随机 fuzz 200 例位级相等。
7. 缓存契约：指纹文本（含 `undefined`/`null`/科学计数）与 sha1 锚一致；行写入格式 `"{hash} {p0}\n"`；行解析长度/空格/`Number` 规则/重复覆盖/ENOENT 静默全部通过；缓存命中与未命中 `Object.is` 相同。
8. 源码审查：`fit.rs` 无 `mul_add`/`target_feature`/重排；无 `f64::round`/`format!` 替代 jsnum；无 `SystemTime::now`/I/O/rand crate。
9. 现有 JS 单测重放：`_test_launch_price_p0.cjs` A/B（C/D 归 T4a）、`_test_fa_backtest_speedups.cjs` C1 锚、`_test_current_vs_launch_factor.cjs` G/H 的常量/行为断言（源码锁改 Rust 断言）。
10. 发现任何 V8/Rust 差异登记 `divergence.json` 与 §9；不私自放宽容差。

---

## 9. OPEN-QUESTIONS

| # | 问题 | 现状 JS 事实 | 建议 |
|---|---|---|---|
| Q1 | `Math.log` 位模式确定性 | `fitFlapP0Bnb` loss 用 `Math.log`；ES 不规定精确值，V8 固定实现；Rust std 委托系统 libm（macOS 抽样与 V8 同，Linux 未证） | 依赖 `jsnum` 锁定 V8 位模式（fdlibm/V8 移植或 `libm` crate），未锁定前不得宣布 `fitFlapP0Bnb` 对拍通过 |
| Q2 | `mulberry32` 是否对外导出 | JS 未导出（仅模块内） | Rust 可 `pub` 导出（测试/复用）；不计入 JS 导出契约，但语义/算法必须一致 |
| Q3 | `floorLaunchPriceBnb` 非 number 入参 quirk | 字符串/布尔通过 JS 比较后原样返回（`'4.5e-9'` 返回字符串） | 业务调用面全为 number|null；建议 typed `Option<f64>` + adapter 层处理 quirk，fixture quirk 例标 `jsOnly` 或由 adapter 实现；需 Lead 确认 |
| Q4 | `p0BnbFromMaxRaising` BigInt 编码与输入类型 | JS `Number(bigint)` 最近偶数舍入；collector 传 bigint（ether `maxRaising`）；脚本传 string/number | fixture 增加 `$jsBigInt` 编码（或约定字符串+op 标志）；Rust 用 `JsBigNumber`/显式枚举；大数转 f64 需正确舍入单测 |
| Q5 | `fitFlapP0Bnb` 非 number 字段 | `t.trade_type === 'buy'` 严格；其余字段在算术/`String` 中 JS 强制转换；`null`/`undefined` 元素抛 TypeError 文案依赖 V8/Node 版本 | typed `FitTick` 为主路径；quirk/adapter 用例标 `jsOnly` 或按 Node 23.4.0 文案锁 `$jsThrow`；Lead 裁定是否在核心复刻弱类型 |
| Q6 | `Infinity` 拟合结果缓存 | `p0 != null && p0 > 0` 对 `Infinity` 为真 → 内存缓存与文件行可写 `"Infinity"`；重载时 `Number.isFinite` 拒绝丢弃 | 逐字复刻；fixture 可覆盖（非业务正常路径，可标低优先级） |
| Q7 | 缓存 SHA-1 依赖与归属 | FA 内 `crypto.createHash('sha1')`；`_loadFlapP0Cache` 文件 I/O | M1 定义 trait + 指纹/解析纯函数；SHA-1 用纯 Rust 实现（`sha1` crate 需评估锁版本）；文件适配 M2/T4a |
| Q8 | `test-matrix.json` 归属 | `test/_test_launch_price_p0.cjs` 目前 `suggestedCrate: richer-analysis / pending-triage` | 按依赖裁定 §4.1 应改为 `richer-core`；由 Lead/PM 更新台账，本 spec 不直接改 |
| Q9 | `fitFlapP0Bnb` 优化自由度 | 当前逐位锁定 1800 轮 × 8 候选；注释称 2026-12-17 改写后逐位不变 | 迁移先逐字复刻；任何加速（并行候选评估）须证明 PRNG 调用序、接受基更新与浮点顺序不变，否则禁止 |

---

## 10. 关联文件（绝对路径）

- JS 源：`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/launch-price.js`
- 依赖/规范：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/js-numeric.md`
- 依赖裁定：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/design/crate-dependency-adjudication.md`（§2 #7/#23、§3.3、§4 拓扑序 2、§4.1）
- 调用端 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`（§7.3、§9.2 `fa-t4a-p0-001`、§12 Q14）
- 测试锚：
  - `/Users/nobody1/Desktop/Codes/richer-js/test/_test_launch_price_p0.cjs`
  - `/Users/nobody1/Desktop/Codes/richer-js/test/_test_fa_backtest_speedups.cjs`（C 段）
  - `/Users/nobody1/Desktop/Codes/richer-js/test/_test_current_vs_launch_factor.cjs`
  - `/Users/nobody1/Desktop/Codes/richer-js/test/_test_backtest_quote_token_passthrough.cjs`
  - `/Users/nobody1/Desktop/Codes/richer-js/test/_test_cheat_gate_engine.cjs`
  - `/Users/nobody1/Desktop/Codes/richer-js/test/_test_launch_bundle_factors.cjs`、`/Users/nobody1/Desktop/Codes/richer-js/test/_test_since_entry_factors.cjs`（FA 消费点源码锁）
- 调用端 JS：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`（L87、L1685–1689、L1697–1744、L1752–1760、L2840–2852）、`/Users/nobody1/Desktop/Codes/richer-js/src/collectors/fourmeme-ankr-ws-collector.js`（L26、L953–955）、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/cheat-snapshot.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/buy-point-snapshot.js`
- Rust 侧待建：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/launch_price/`、`/Users/nobody1/Desktop/Codes/richer-js/rust/fixtures/core/launch-price.json`
