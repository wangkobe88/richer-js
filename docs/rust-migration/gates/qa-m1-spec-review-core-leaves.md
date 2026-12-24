# QA 预审报告：M1-CORE 叶子 spec ×4（js-numeric / launch-price / fa-shared-constants / fa-pure-monitors）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；Node `v23.4.0` / V8 `12.9.202.28-node.11`；rustc `1.100.1`
  - 已核对：本报告引用的 JS 源码文件与基线一致（`git diff 093732b3..HEAD -- <12 个源文件>` 为空，工作区无改动）。
- 审阅对象：
  1. `docs/rust-migration/specs/richer-core/js-numeric.md`
  2. `docs/rust-migration/specs/richer-core/launch-price.md`
  3. `docs/rust-migration/specs/richer-core/fa-shared-constants.md`
  4. `docs/rust-migration/specs/richer-core/fa-pure-monitors.md`
- 方法：逐节对照 JS 源码、`test/_test_*.cjs`，独立执行零 DB/零网络 JS 单测与 Node/Rust 探针；不修改被测 spec/JS/实现，只写本报告，不 commit。

## 结论摘要

| spec | 结论 | 一句话理由 |
|---|---|---|
| `js-numeric.md` | **NEEDS-FIX** | 数值/字符串规则与 §3 实测锚几乎全对；但 **§5.2 推荐路径 A（`format!("{:e}")` 取最短数字串）经实测不成立**（Rust 与 V8 在 `...5625` 类 tie 上数字不同，随机 double 约 0.023%、`token_amount≈1e14` 区间 3.1%），且 BigInt fixture 编码未闭环、`Math` 位平断言/API 与 op 清单/空白集有缺口。 |
| `launch-price.md` | **NEEDS-FIX** | 常量 bits、`mulberry32`、`p0BnbFromMaxRaising` 全表、`fitFlapP0Bnb` B1/B2/2-tick/35-tick/缓存 sha1/p0 锚经实测**逐位一致**；但依赖 `js-numeric::number_to_string` 的正确性（路径 A 缺陷会经 seed/指纹传染 P₀），fixture 内部态/缓存 op 的录制入口与部分输入向量未闭合，typed `FitTick` 无法承载已列入 fixture 的缺字段/字符串强制转换语义，内部行号引用多处漂移。 |
| `fa-shared-constants.md` | **PASS**（附非阻塞勘误） | 9 个源模块的全部常量/字符串文本/冻结属性/函数行为经 require + node 实测逐项一致（9 路由地址、13 项做市类型与两段全文、80 线、`CHEAT_LEVEL_SCORES`、`SELL_CAP_LINES`/USD note 全表、policy domain、`SELL_PASS_GATE_IDS`、entry-small 全字段与 description、burst 常量、holder 常量表）；仅文档勘误/归属说明建议修正。 |
| `fa-pure-monitors.md` | **NEEDS-FIX（轻度）** | burst-cooldown / zigzag swings / mm-shape-monitor 全部函数语义、边界、正则、常量与 Node 实测一致（含 0x4509 tie-break、`toFixed(4)`、`-4.999999999999989` 无 epsilon、三态证据优先、10 项豁免表）；但 fixture 录制入口（模块私有 `_detectSwingsOnArr`）、typed View 无法承载 `view={}`/缺字段用例、BP ext 回填缺索引、`BurstCdInfo` 未定义，以及 `\s`/`\b` 不能靠默认 regex crate 的口径需升级为强制约束。 |

> 未发现任何一条「非显然常量/全文/位级数值」被误抄：表中的所有 bits、sha1、p0、seed、snapshot、常量值与条件全文均已以真实 JS 运行复算（见 §0）。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 JS 单测重放（零 DB 零网络，基线实测）

| 测试 | 结果 |
|---|---|
| `node test/_test_launch_price_p0.cjs` | 13 passed / 0 failed |
| `node test/_test_current_vs_launch_factor.cjs` | 40 通过 / 0 失败 |
| `node test/_test_fa_backtest_speedups.cjs` | 7 通过 / 0 失败（C1 缓存 sha1/p0 命中） |
| `node test/_test_mm_shape_monitor.cjs` | 97 passed / 0 failed |
| `node test/_test_mm_strong_shape_lost.cjs` | 71 passed / 0 failed |
| `node test/_test_burst_cooldown_exit.cjs` | 28 通过 / 0 失败 |
| `node test/_test_holder_concentration_factor.cjs` | 24 passed / 0 failed |
| `node test/_test_entry_small_sell_bundle_exit.cjs` | 20 passed / 0 failed |
| `node test/_test_sell_point_type_router.cjs` | 107 通过 / 0 失败 |
| `node test/_test_gmgn_router_share.cjs` | 7 通过 / 0 失败 |
| `node test/_test_cheat_grade.cjs` | 142 断言全过 |
| `node test/_test_uptrend_cognition_factors.cjs` | 75 通过 / 0 失败 |
| `node test/_test_stall_restart.cjs` | 73 通过 / 0 失败 |
| `node test/_test_weak_zhuang_system.cjs` | 37 通过 / 0 失败 |
| `node test/_test_mm_early_organic_absorption.cjs` | 18 passed / 0 failed |
| `node test/_test_mm_early_sellpoint.cjs` | 14 passed / 0 failed |
| `node test/_test_mm_early_sellpoint_block.cjs` | 18 passed / 0 failed |
| `node test/_test_t440_sell_split_legs.cjs` | 25 通过 / 0 失败 |
| `node test/_test_gmgn_user_pct_factor.cjs` | 15 passed / 0 failed |
| `node test/_test_fa_deferred_wallet_feeding.cjs` | 49 通过 / 0 失败 |
| `node test/_test_fa_early_trades_factors.cjs` | **20 通过 / 1 失败（基线既有红：F5 `state` 仍有三字段 `_earlyBuyBnb/_earlyFamousBuyBnb`；router 因子断言通过）** |
| `node test/_test_entry_premise.cjs` | 整体有既有红（spec 已注明 I1 旧断言），本 leaf 相关段通过 |

### 0.2 Node / Rust 独立探针（关键复算结果）

| 探针 | 结果 |
|---|---|
| jsnum `Number→String` §3.1 全表 | 逐项与 spec 一致（`-0→"0"`、`1e-6/1e-7` 阈值、`1e20/1e21`、`5e-324`、`MAX_VALUE`、`0.1+0.2`、`1.2345678901234566e-9`、`17566378.978682518` 等） |
| jsnum `String→Number` §3.2 全表 + 空白 | 除下文 U+0085 等空白集合缺口外，逐项一致（`0x/0b/0o`、`-0`、`14100000000000000000`、`9007199254740993→9007199254740992`、`0b2/0x/1_000`→NaN） |
| `parseFloat` / `parseInt` 全表 | 逐项一致（含 `parseFloat("0x10")=0`、`parseInt("  -0x10")=-16`、`radix=2.9/1/37/-1`） |
| `toFixed`/`toPrecision`/`toExponential` 全表 + RangeError 文案 | 逐项一致（含 `(1.005).toFixed(2)="1.00"`、`(NaN).toFixed(-1)` 文案、`toPrecision(null)` 抛 vs `undefined` 返回 "1.2"、`(-0).toExponential(2)="0.00e+0"`） |
| `Math.round/floor/ceil/trunc/abs/max/min/bitwise/JSON` 全表 | 逐项一致（含 `Math.round(-0.5)=-0`、`0.49999999999999994→0`、`Math.max(1,NaN)=NaN`、`(-1)>>>15=131071`） |
| `Math.log/exp/pow` 表内 bits | 11 个 `Math.log` 锚 + `exp/pow/pi` bits 与 spec §3.12 全一致 |
| launch-price 三常量 bits | `3e334f98528da557` / `3e37d2435bacbcee` / `3df5e9cbd963978f` 全一致 |
| `resolveLaunchPriceBnb` / `floorLaunchPriceBnb` / `p0BnbFromMaxRaising` 全表 | 逐一一致（含字符串/布尔 quirk、BigInt、hex、`10n**400n→Infinity`、`MAX_VALUE` bits `7a3943a79f4bbfb4`、左结合顺序） |
| `mulberry32` 表 10 种子前 4 输出 u32/f64 | 与 spec §3.4 一致（NaN/4294967296≡0；-1≡4294967295） |
| `fitFlapP0Bnb` B1/B2/2-tick/BUY/NaN/缺失/TypeError | B1 p0 bits `3e37d2435bacbcee`、accepts=0、best_l0=0；B2 p0 bits `3e410bd6deacf562`、seed 775375、best_l0=9.921259696927162（17 位 `...1623`）、accepts=115、第 0/299/1799 轮 `b`/`bestL`/`step` 逐位一致；2-tick buy+buy `5.481268760417286e-9` accepts=64、buy+sell `5.7331300078656605e-9`、sell+buy `5.6582420179997863e-9`、all-sell `5.8222217777198235e-9`、BUY+sell `6.1749921092160566e-9`；seed 敏感性两锚一致；TypeError 文案一致 |
| `fitFlapP0Bnb` 35-tick 指纹 | mkTicks(1) `fp.length=1702`、sha1 `19cb3cadefc9dbe3941e2ce6b02e34739654b5a4`、p0 `2.91637548546756e-10` bits `3df40a8ac1453783`；mkTicks(1.0001) `fp.length=1722`、sha1 `3aa0fc10919e3c8a294c71875d4bb76173ee49ca`、p0 `2.9004661064854216e-10` — 全一致（需注意 spec 表中部分 p0 用 `toPrecision(17)` 文本而非 `String(p0)`，见 §2.4） |
| 共享常量全量 | rout 9 址全小写 42 字符、GMGN 首项；13 项做市清单与 cond/notCond 全文逐字；`CHEAT_LEVEL_SCORES` JSON 逐键；`SELL_CAP_LINES`/`sellCapUsdNote` 13 样例；`SELL_POLICY_VALUE_DOMAIN` 6 键未冻结；`SELL_PASS_GATE_IDS=['weak_zhuang']` 冻结；`ACTIVITY_HOLD_DEFAULTS === SGL.ACTIVITY_HOLD_DEFAULTS`；entry-small 五导出全字段/description 含 `≥`/`~` 逐字；burst/holder 常量全一致 |
| burst-cooldown | §3.2/§3.3/§3.4 边界表逐项复现一致（0x4509 crew `c1..c4`、crewBnb 0.4159、w1=0、15s sell/w1；buy-power/later-end/sell-cluster tie-break；复合 view；`+toFixed(4)` 舍入样例；批1/w2-final/w2-fast/release 文案与键序；`cfg` 秒 `||` vs 阈值 `!= null`） |
| swings | BP `detectSwings` §4.3 全表逐项一致（含 `[[1,100],[2,90],[3,94.5],[4,95]]` 峰优先、`[[1,100],[2,106],[3,100.7]]` 无 epsilon、`detectSwings(null,5)` TypeError 文案 `Cannot read properties of null (reading 'length')`；ext 保留原对象 `tag`）；FA 适配器源码核对形状一致 |
| mm-shape-monitor | 两套常量、loose/strict 全表与证据优先、`MM_SHAPE_EXEMPT` 10 项与两清单差集（exempt−MM=`market_maker_low_pit`；MM−exempt=4 项）逐项一致；签名 B1–B14 全部复现（含 `condition` 空串不回退 `conditionText`、`éprofitPercent` 为 true 的 ASCII `\b` 特性、NBSP/tab/newline） |
| 共享常量矩阵对账 | `pointtype-arm-matrix.json` 的 `sellCapLines`/`stallQuietHoldDefaults`/`activityHoldDefaults`/`sellPolicyValueDomain`/`marketMakerBuyTypes`（13）与 JS/spec 一致 |

### 0.3 关键反例（跨 spec，均已实测复现）

1. **Rust `{:e}` 的最短数字串 ≠ V8 `String(x)`**（见 §1 B1）：
   - `f64::from_bits(0x4311a9745977b851)` = `1242847946599956.25`：V8 `String(x)="1242847946599956.2"`；Rust `{:e}`=`1.2428479465999563e15`（Rust `Display` 同 `...563`）；`zmij` 1.0.23 = `1242847946599956.2`。
   - 随机有限非零 double 29,996 个：7 个差异（0.023%）；`token_amount` 量级 ~1e14 的 50,000 个样本：**1,550 个差异（3.1%）**（例 `bits 42d6eaac64f9c128`：JS `100788681828100.62` vs Rust `{:e}` `1.0078868182810063e14`）；当前 flap 价格量级 1e-9..1e-7 的 20,000 个样本为 0 差异（故 B1/B2/35-tick 现有锚未被击中，但任意 token_amount 可击中）。
2. **Rust std 超越函数与 V8 非逐位一致**（见 §1 B3）：本机 rustc 1.100.1/macOS 实测 60,000 个随机正数：`ln` 差 2,327（3.9%）、`exp` 差 4,996、`pow` 差 5,536（均 1 ulp）；loss 相关域 `ln(1±0.1)` 233/20,000、`ln(0.5..2)` 1,449/20,000（7.2%）、`ln(1e-9..1e-8)` 104/20,000。spec §3.12 表内固定 11 个样本恰好同，不能外推。
3. **Rust `char::is_whitespace` 比 JS `Number()` 空白集多 U+0085**（见 §1 B4）：JS `Number("\u00851")`/`parseFloat`/`parseInt` 全为 `NaN`；Rust `'\u{85}'.is_whitespace()==true`。现存 WIP `rust/crates/richer-core/src/js.rs` 的 `is_js_ws = c.is_whitespace() || c == '\u{FEFF}'` 恰好踩中。
4. **逐位 f64 累加解析大进制串不复刻 JS 正确舍入**（见 §1 B4）：200,000 条 17–41 位随机 hex 串中 20,477 条不同；例 `0x3e1766e34ad651b9d890ca7`：JS `1.2010226110599547e27`（bits `458f0bb371a56b29`）vs 逐位累加 `...546e27`（bits `...b28`）；二进制 47,463/200,000 不同。
5. **BigInt 编码协议未实现**（见 §1 B2/§2 B2）：`scripts/rust-parity/core-fixture-codec.cjs` `encode(14100000000000000000n)` 直接抛 `encode: bigint 不可编码 ($)`，`decode/validateEncoded` 无 `$jsBigInt` 分支，与 T1/T3 的 `$js*` 校验器也会冲突。
6. **`fitFlapP0Bnb` 种子对非数值字段敏感**：`token_amount:"1e7"` 与 `1e7` 产生不同 seed（121003 vs 614913）与 p0（`5.468738086383598e-9` vs `5.481268760417286e-9`）；typed `FitTick{f64}` 无法表达该 coercion（见 §2 B3）。

---

## 1. `js-numeric.md` 预审

### 1.1 已核对一致（无需改语义）

- §3.1 `Number→String` 规则与全部实测行、§3.2 `Number(str)` 全表、§3.3 `parseFloat` 全表、§3.4 `parseInt` 全表、§3.5 谓词/真值/比较/SameValueZero/`-0` 传播、§3.6–3.8 三个原型方法算法与 RangeError 文案/校验顺序、§3.9–3.11 `round/floor/ceil/trunc/abs/max/min`、§3.13 位运算、§3.14 JSON 序列化、§3.15 locale 约束：均经 node 逐项复算一致（§0.2）。
- §3.12 表内 11 个 log/exp/pow/pi 位级锚与特殊值行为（`pow(1,∞)=NaN`、`pow(NaN,0)=1`、`pow(-0,-1)=-Infinity` 等）一致；`sqrt(-0)=-0` 一致。
- §2 helper 命名划分、§4 Rust 默认行为对照表中 `Display`/`format!`/`f64::round`/`f64::max`/Rust `parse` 的差异实测均成立（`"1e309".parse::<f64>()=Ok(inf)`、`"-1e-400"→-0.0`、`+1.5/.5/1.` 均可 parse，需语法校验拦 `inf/NaN/Infinity`）。

### 1.2 Blocking 缺口（须修正后再实现/fixture 录制）

#### B1. §5.2 路径 A「`format!("{:e}")` 最短数字串与 V8 一致」不成立（最高优先级）

- 位置：`js-numeric.md` L484–486（§5.2 算法要点 1）、L500（§5.3 表 `std {:e}` 首选）、L446（§4 风险表声称 `{:e}` 数字串与 JS 一致）、L604（Q3 默认 A）。
- 实测反例已给出（§0.3-1）：V8 在 `n+0.25` tie 上按 ECMAScript「closest，并列取末位偶数」选 `...2`；Rust `flt2dec` shortest 选 `...3`（与 V8 同样的 17 位、同样 round-trip，但数字不同）。`format!("{}", x)` 同样给 `...3`。
- 影响：
  - `string_to_number` 无碍，但 **`number_to_string` 的 P0 seed（`String(price_bnb)+"|"+String(token_amount)`）与 FA 缓存指纹会漂移**；price 量级虽暂未命中，但 token_amount 在 ~1e14 量级命中率 3.1%，一旦命中 seed 变→PRNG 流全变→P₀ 完全不同（非 ±1ulp）。
  - 现有 WIP 实现 `rust/crates/richer-core/src/js.rs::js_number_to_string`（L267 `let sci = format!("{:e}", ax);`）已经用了路径 A，必须改；否则 T3 既有模块与 M1 叶子都会踩坑。
- 实测可行替代：`zmij` 1.0.23（已在 `rust/Cargo.lock`，由 `serde_json` 间接使用）在 49,983 个随机有限 double 上与 V8 数字串**0 差异**，同时 4 个 tie 反例全对；但 `zmij` 的记号阈值与 JS 不同（实测 `1e-6→"1e-6"`、`1e21→"1000000000000000000000"`、`1e20→fixed`、`-0→"-0.0"`），因此必须解析其 `(digits, exp)` 后按 §3.1 的 ES 阈值规则重排（并先特判 NaN/±Inf/±0）。亦可自写 tie-even shortest 或 `ryu` 需同样验证 tie 行为。
- 要求：§5.2 删除/降级路径 A 为「禁止」；Q3 改为默认 `zmij`（版本锁定并补许可/workspace 决策）或自研 tie-even；fixture `jsnum_str_*` 必含 tie 反例（至少 `0x4311a9745977b851`、`0x42b9639a44af5290`、`0x42d6eaac64f9c128`）并做 ≥100k 随机位型 fuzz；同步修 `js.rs`。

#### B2. BigInt 用例与 fixture 编码协议未闭环

- 位置：`js-numeric.md` L155、L181、L561（fixture 组「bigint（若干）」）；`launch-price.md` L601（`{"$jsBigInt":...}` 仅为建议）、L612/L621–622/L633/L721。
- 现状：`scripts/rust-parity/core-fixture-codec.cjs` 的 `encode()` 对 bigint **throw**，`decode()`/`validateEncoded()` 无 `$jsBigInt`；`core-pure-modules.md` §13.0.1 也未登记。没有统一扩展的话，这两个 fixture 文件既录不出也跑不了，且 `validateEncoded` 会因未知 `$js` 键拒收。
- 要求：Lead 裁定 BigInt 编码（推荐扩 `$jsBigInt` 单键字符串，同步 `core-fixture-codec.cjs`/`core-pure-modules.md` §13.0.1/T1 编码表/Rust 解码器），并在两份 spec 的 schema 示例与 op 列表明确 `maxRaisingWei`/`BigInt` 参数编码；否则删除 BigInt fixture 用例（不可接受的降级，因 `p0BnbFromMaxRaising` 业务输入就是 bigint）。

#### B3. 超越函数位级契约与实测表述需收紧（`Math.log/exp/pow`）

- 位置：`js-numeric.md` L385–417（§3.12）、L458（§4 风险表「超越函数」）、L572（fixture 组「随机 500 点」）、L580（fuzz 至少 1000 点）、L602（Q1 建议 `libm` crate）；`launch-price.md` L682/L718（依赖）。
- 实测（§0.3-2）：本机 Rust std 的 `ln/exp/pow` 在 60,000 随机点上差异 3.9%/8.3%/9.2%（1 ulp）；loss 域 `ln(0.5..2)` 7.2% 差异。表中固定 11 个抽样点相同只是巧合，spec §4 的「macOS 抽样点恰同」不足以描述风险，必须写明随机实测差异。
- `libm` crate 与 V8 `base/ieee754` 并非已验证等价（V8 自有 fdlibm port 的边界处理/表可能不同；本机无缓存无法测，但必须在 QA 前验证）。不能默认「推荐 `libm` = 对拍过」。
- 要求：
  1. §3.12/§4 更新为上述实测数字；删除「抽样一致」的误导性表述。
  2. Q1 Lead 默认严格逐位：在 `jsnum` 内嵌 V8 同版 fdlibm 实现（或 `libm` 仅在 100k+ 定向 fuzz 全等后采用，fuzz 覆盖 subnormal、幂邻域、near-1、负零、`±Inf` 与特殊值表）；把「`log` 与 V8 100k 点 bits 全等」列为 `launch_price` fixturing 的前置硬闸门。任何 1 ulp 差异不得放松 P₀ 对拍；若差异无法消除，须 Lead/用户裁定（不能悄悄容差）。
  3. fixture/fuzz 点数从 500/1000 提高到 ≥100k 或分层定向集（随机 1000 点对 1 ulp 稀有区覆盖不足）。
  4. 补全 ES `Math.pow` 特殊值表（当前 §3.12 仅列 7 条）：至少 `pow(±0, y)` 奇偶/负指数符号、`pow(-∞, 奇/偶)`、`pow(±∞, ∓1)=±0`、`pow(1, NaN)=1`、`pow(NaN, 0)=1`、`pow(0,0)=1`、`pow(x, ±0)=1`（含 NaN/Inf）、`pow(-0, 3)=-0`、`pow(-0, 0.5)=+0` 等，全部以 `bits` 锚入 fixture。
  5. 修正 L413 措辞：`Math.sqrt(-Infinity) = NaN`（不是「按符号」）；`sqrt(+Infinity)=+Infinity`。

#### B4. API 参数类型 / 空白集 / 大数解析 / fixture op 清单缺口

- **参数 `Option<f64>` 与 JS 参数语义不闭合**（L54–57、L92）：`toPrecision(undefined)` 返回 `ToString`、`toPrecision(null)` 抛 RangeError；`toFixed("2.9")`、`toFixed(null)`、`toFixed("abc")` 需 ToNumber/ToIntegerOrInfinity；单个 `Option<f64>` 无法同时表示「缺省/undefined、显式 null、字符串、NaN/Inf」。必须明确分层（推荐：`digits/precision` 接受 `JsValueLike`/`JsArg`，或明确规定 harness 先按 JS 规则 `ToIntegerOrInfinity` 并约定 `None`=undefined、显式 `null` 映射为 `Some(0.0)` 等，并在 fixture schema 写明编码）。
- **空白集未精确列举**（L156）：只说「含 U+00A0/U+FEFF/U+2028/U+2029 等」不够；JS 完整集 = `\t \n \v \f \r space U+00A0 U+1680 U+2000–200A U+2028 U+2029 U+202F U+205F U+3000 U+FEFF`。必须显式排除 Rust `char::is_whitespace` 额外包含的 **U+0085**，以及 U+180E/U+200B/U+001C–001F。`parseFloat`（L185）与 `parseInt`（L194–195「剥空白」）必须复用同一 JS 空白集，不能用 Rust `trim`。建议加入反例 fixture：`Number/parseFloat/parseInt("\u00851")===NaN`、`Number("\uFEFF2")===2`。
- **大数进制解析**（L181 已提醒但未给具体反例/禁止写法）：把「十/二/八进制大整数不得用 f64 逐位累加」写成硬要求并加入反例（§0.3-4），因为逐位累加与正确舍入差异显著（hex 10.2% / bin 23.7%）。
- **fixture op 清单漏 helper**（L552–553 vs §2）：§2 的 `to_number_value`、`to_string_value`、`same_value_zero` 不在 `op` 集合；`to_string_value` 是 P0 seed（`String(undefined/null/数组/对象)`）与 §3.1 拼接用例的必需入口，`to_number_value` 是 §3.2 非字符串输入（bool/null/BigInt）的入口。需补 op 与用例组（`jsnum_strval_*`/`jsnum_tonum_*`/`jsnum_svz_*`），并明确 `parse_float`/`parse_int` 的非字符串输入编码（对象/数字/BigInt）。
- **RangeError 文案与参数覆盖**：`toFixed(-0.5)` 为 "1"（非 RangeError）、`toPrecision(-0.5)` 抛 RangeError、`toFixed("abc")` 为 "1"，规则能推出但表未列，建议进 fixture 并锁定 V8 文案（仅已知确定文案；L606 已提）。
- **`JsValueLike` 未定义**：本 spec 自造名，而 T1/T3 已约定 `JsValue`（含 Array/Object/Map）；需统一为同一类型/coercion 契约，避免 T1/T3 与 jsnum 两套 coercion 漂移。
- **与 `richer-core::js` 的重复实现**：T3 已产出 `js.rs`（`js_number_to_string/js_number_parse/js_math_round/js_to_string_value` 等）并被现有模块使用；本 spec 应声明 `jsnum` 为唯一权威实现、`js::*` 改为薄 re-export（并修 WIP `js.rs` 的 `{:e}`、U+0085 空白、f64 累加进制三处缺陷，见 §5）。

### 1.3 非阻塞勘误 / 建议

- §1.1 L22 / §3.3 L190 称 FA 有「403 处 `parseFloat(x.toFixed(n))` 主用法」：实测 FA 内 `parseFloat(` 184 次、`toFixed(` 212 次、`parseFloat(...toFixed...)` 形态约 181 处；403 与单文件事实不符，建议改为「约 180 处」或给出统计口径。
- §3.2 表 L178–179 用 `1.41e19`/`1e22` 记数值（列名 `Number(s)`），而 `String(Number("10000000000000000000000"))` 实际是 `"1e+22"`、`String(Number("14100000000000000000"))` 是 `"14100000000000000000"`；各表混用 shortest 文本与 `toPrecision(17)` 文本（launch-price 同，见 §2.4）。建议表头明确「数值记法 vs `String()` 实测」，fixture expected 用 JSON number+bits 或精确最短串，避免录制器照抄 17 位串当字符串。
- §6.1/§6.2 id 前缀用连字符 `jsnum-str-001` 与下划线 `jsnum_str_*` 混用；随机 2000 位型 double 的 PRNG/种子未指定（建议固定写 mulberry32 + seed 或 xorshift 常量）。
- §3.2 第 5 条 `0b/0o/0x` 前缀大整数「按精确整数→f64 最近偶数舍入」与第 6 条十进制结果「正确舍入」已写清，但未说明十进制超长串（>1000 位）路径；建议 fixture 加 `10^400`、`-1e-400`、超长小数。
- §5.2 算法 6 的 `JsValueLike` 对象数组 ToPrimitive 与 Q4 的「M1 只实现标量」存在张力；若 M1 只做标量，fixture 中 `Number([5])`/`Number([1,2])` 需标 `jsOnly` 或由 adapter 实现，写清归属。

### 1.4 OPEN-QUESTION 建议（QA 立场，Lead 默认严格逐位）

| Q | QA 建议 |
|---|---|
| Q1 超越函数 | 不依赖系统 std；内嵌 V8 同源 fdlibm 或 `libm` + 100k 点 V8 bits 对拍（先证后用）；任何 1 ulp 差异按 blocking 处理，不放松 launch_price。 |
| Q2 bignum | 自写可控小 bignum 或 `num-bigint`（锁版本）；必须覆盖 `toFixed/toPrecision/toExponential` 极端 digits=100/指数 308 的精确有理数舍入；禁止 128-bit Decimal。 |
| Q3 shortest digits | **否决路径 A**；优先 `zmij`（已在 lockfile）解析后按 ES 规则重排 + tie 反例/fuzz；或自研 tie-even；勿用 `{:e}`/`Display` 直接输出。 |
| Q4 JsValueLike | 统一到 T1/T3 的 `JsValue`；M1 至少含 Number/String/Bool/Null/Undefined/BigInt（及明确由 adapter 处理的 Array/Object），并在 spec 写明数组/对象 ToPrimitive 归属；BigInt 编码随 B2 一起定。 |
| Q5 RangeError 文案 | 对已列参数逐条录制 Node 23.4.0 文案；`JsRangeError` 携带 message；不加入 `messageContains` 放行；对未知/未覆盖参数只比 name 或标 jsOnly。 |
| Q6 非有限/负零编码 | 沿用 T1/T3 `$jsNumber` 结构比较；不改 compare；补充 `$jsBigInt` 协议（B2）。 |
| Q7 radix toString | 维持不实现；若后续引入另立任务。 |

---

## 2. `launch-price.md` 预审

### 2.1 已核对一致（无需改语义）

- §2 三常量 bits/17 位/最短串全对；`FLAP` 原式计算 bits 一致。
- §3.1–3.3 `resolveLaunchPriceBnb`、`floorLaunchPriceBnb` 全分支与 quirk、`p0BnbFromMaxRaising` 全表（BigInt/number/string/hex/`true`/Infinity/非法/左结合）逐位一致（§0.2）。
- §3.4 `mulberry32` 算法、int32/u32 封闭性、10 个种子的前 3–4 个 u32/f64 全一致；Rust 参考实现逐运算与 JS 等价（`wrapping_mul` 对 `Math.imul`、`wrapping_add` 再 XOR 对 double 相加再 ToInt32 均位等价）。
- §3.5 `fitFlapP0Bnb`：
  - 输入/长度/null 元素 TypeError、预抽顺序、seed 折叠（含星形平面 `encode_utf16` 首单元）、`loss` 守卫 `1e18`、`cutoff` 剪枝（含最后一项不剪）、主循环嵌套序/PRNG 14400 次/step 6 次减半/返回式：全部与 JS 源码逐行核对一致。
  - B1/B2 全部实测锚（p0 bits、seed、seedStr、best_l0、accepts=115、第 0/299/1799 轮快照 b/bestL/step）复算一致；B2 快照的 17 位十进制文本与 double 位级一致（`toPrecision(17)`）。
  - 2-tick 四个结果、`'BUY'` 大小写、NaN/全零/缺字段/`{}`、seed 敏感性两锚：一致。
  - 35-tick mkTicks(1)/(1.0001) 的 fp.length/sha1/p0 bits/seed（18010/379222）：一致（§0.2）。
- §4 FA 调用端 `_perTokenLaunch`/`_fitFlapP0`/`_loadFlapP0Cache`/`setLaunchPriceBnb`/惰性拟合触发/行解析长度<43、`line[40]===' '`、`Number()` 规则、重复覆盖、ENOENT 静默、mkdir/读失败 warn 文案与追加写格式：与 JS 源码一致。
- §5.1 测试锚 `_test_launch_price_p0.cjs` A1/B1/B2/B3 及 `_test_fa_backtest_speedups` C1 全过；C/D 归 T4a 合理。

### 2.2 Blocking 缺口

#### B1. 强依赖 js-numeric 的最短数字串正确性（与 §1 B1 联动）

- 位置：L267–281（seed 折叠依赖 `String(price_bnb)`/`String(token_amount)`）、L454–464（缓存指纹依赖 `js_to_string_value`）、L474（行写入依赖 `String(p0)`）。
- 反例：`token_amount` 量级 ~1e14 的 tie double 在 Rust `{:e}` 下会出现不同数字（§0.3-1）；一旦 seed 文本变，PRNG 流变→P₀ 位级完全不同（非容差问题）。当前 B1/B2/35-tick 输入恰好未撞上，但业务输入不可保证。
- 要求：`launch-price.md` 的验收前置显式写明「`jsnum::number_to_string` 通过 tie 反例与 fuzz（§1 B1）后本模块才能宣布对拍通过」；增加一条 seed 敏感性 fixture：用 `{price_bnb:5.5e-9, token_amount:<bits 42d6eaac64f9c128 的 double>}` 之类 tie 输入锁定 `seedStr`（JS `"100788681828100.62"`），防止实现用 `{:e}` 蒙混过关。

#### B2. Fixture 录制入口 / 内部态 / 缓存 op / 部分输入向量未闭合

- **内部态不可从公共 JS 取得**（L603、L614–615、L621）：`fit_flap_p0_bnb` 的 expected 含 `seed/seed_str/best_l0/accepts/snapshots`，而公共 `fitFlapP0Bnb(ticks)` 只返回 p0；`mulberry32` 未导出；`cache_fingerprint`/`cache_line_parse` 不是独立纯函数（在 FA `_fitFlapP0`/`_loadFlapP0Cache` 内、依赖 fs/crypto）。标准 `record-core-fixtures.cjs`/harness 无法直接调用它们得到「真实 JS oracle」。必须二选一写清：(a) 规定录制器对 `launch-price.js` 源码做**受审计的源码插桩**（vm 注入导出/计数器），或 (b) 只在 fixture 断言公共返回值 p0（seed/accepts 作为 Rust 侧单测独立断言，由 JS 公式算出记录在 fixture 但注明非公共 oracle），缓存用例移到 T4a/FA fixture 由 FA 实例+临时文件录制。否则 fixture 不是闭环的。
- **部分 fixture 输入向量缺失**（L610–624）：
  - `lp-fit-004`（全 sell）只给输出 `5.8222217777198235e-9`，未列两 tick；我实测匹配输入为 `sell 0.1/1e7/5.5e-9 + sell 0.2/1.8e7/5.8e-9`。
  - `lp-fit-012`（`'BUY'` 大写 + `'sell'`）只给输出 `6.1749921092160566e-9`，未列 tick；实测匹配为 `BUY 0.1/1e7/5.5e-9 + sell 0.2/8e6/5.8e-9`（与买+sell 的 0.05/8e6/6.1e-9 不同）。
  - `lp-fit-017` seed 敏感性未明确第二 tick 向量（推断为 buy+buy 的 `0.2/1.8e7/5.8e-9`）。
  - `lp-mulberry32-001..007` 编号长度与列出的 10 个种子不一致。
  - `lp-cache-001..006` 未给输入 tick 文本/行文本 schema；`cache_line_parse` op 未定义输入/输出编码。
  - 要求：为每个 `lp-fit-*` 写死完整 tick 数组（或引用 fixture 内 `ticks` 字段的逐值定义），且说明 `synthTicks` 的 30/35 条数值已固化（不做 Rust 侧重算 `Math.sin`）。
- **BigInt 编码与 `$jsBigInt` 未登记**（L601、L721；与 §1 B2 同一问题）。

#### B3. `FitTick` typed API 无法承载 spec 自己列入的行为

- 位置：L262（字段不校验不强制转数，字符串/缺失按 JS 强制转换）、L664–670（`FitTick` 字段 `&str`/f64）、L675（Quirk 用 adapter）、L615–620（`{}`/缺字段/`'BUY'` 用例）。
- 实测：`[{}, valid]` 与 `[{price_bnb:NaN,token_amount:NaN}, valid]` 的 seed 不同（468039 vs 905299，只是因 loss 变 NaN 才都返回初值）；更关键地，第一 tick 为 `{trade_type:'buy', bnb_amount:0.1, token_amount:'1e7', price_bnb:5.5e-9}` 时 seed=121003、p0=`5.468738086383598e-9`，与数值 `1e7` 的 `5.481268760417286e-9` 不同（§0.3-6）。缺失/undefined/字符串字段在 typed `FitTick` 中无法表达（`String(undefined)` vs `String(NaN)` 不同，`f64` 无法代表 undefined）。
- 要求：定义 `FitTickValue`/`JsValue` adapter 契约并让 fixture 的 `lp-fit-007..014` 通过该 Value 路径执行；若决定核心只提供 typed API，则必须把字符串/缺字段 quirk 标 `jsOnly` 并请 Lead 明确裁定（默认严格逐位复刻下 QA 不建议省）。同时补齐 `TypeError` 文案 `$jsThrow` 的精确消息来源（Node 23.4.0 已录）。

#### B4. `mulberry32` 对外 API / 种子 ToInt32 与 fixture op 可测试性

- 位置：L32（建议不导出但 fixture op 需用）、L236–252（`Mulberry32::new(seed_i32: i32)` 但表/验收要求 seed `4294967296`、`NaN`、`-1`）、L613、L700。
- 问题：`new(seed_i32)` 要求调用方先自行 ToInt32，而 JS 的 `a |= 0` 发生在闭包首次调用；4294967296/NaN 无法直接送入 i32 API，需在 spec 明确 `Mulberry32::new(seed_f64)`（内部 `to_int32`）或 fixture harness 先按 JS `a|=0` 转；同时 JS 未导出该函数，fixture 录制入口需与 B2 一并定。

#### B5. 缓存 SHA-1 / 指纹归属与「core 零新依赖」自相矛盾

- 位置：§6.1 L602 把 `cache_fingerprint`/`cache_line_parse` 放进 `launch-price.json` op；L650/§7.1 说本模块零新依赖、SHA-1 归 richer-fa；L689 又建议 `sha1_hex_utf8` 可放 core；L724 Q7 说 `sha1` crate 需评估。
- 要求：明确唯一归属——推荐指纹/解析/SHA-1 全部留 `richer-fa`（T4a spec），`launch-price.json` 只放纯函数 op；若坚持放 core，需 Lead 批准 `sha1` 依赖或内嵌纯 Rust SHA-1 并登记。同时 M1 核心不应为非生产路径缓存引入未评估依赖。

### 2.3 非阻塞文档勘误

- **内部行号系统性漂移**（§1.2 L30–35）：`src/market-analysis/launch-price.js` 实测——`mulberry32` L114（spec 115）、预抽循环 L138–149（spec 133–143）、`loss` L153–172（spec 146–158）、seed 折叠 L174–178（spec 161–165）、主循环 L183–205（spec 166–196）；`fitFlapP0Bnb` L131–206、`module.exports` L208–216（216 行文件总长正确）。FA 点：`_perTokenLaunch` L1685（对）、`_fitFlapP0` L1697（对）、`_loadFlapP0Cache` L1722（spec 1721）、`setLaunchPriceBnb` L1754（spec 1752）、惰性触发 L2841（spec 2840）；`_floorLaunchPriceBnb` 调点列表经 grep 与源码位置多处 +0/+1（6552/6968/9315/9334/9354/9363/9435/9520/10371/10744，另有 10762/10884/10903/11483 未列）。建议改符号锚或统一更正。
- **p0 文本形式混用**：spec 多用 `toPrecision(17)` 文本（如 `7.9377775096150861e-9`、`6.1749921092160566e-9`、`5.4778154709418203e-9`），而 `String(p0)` 是 `7.937777509615086e-9`、`6.174992109216057e-9`、`5.47781547094182e-9`（同一 double）。§6.1 schema 的 `expected.value` 是 JSON number 尚可；若录制器用 `String(p0)` 生成字符串字段需统一说明（缓存行写盘用 `String(p0)`）。建议表头注「17 位为精确值文本，非 String()」。
- §6.2 `lp-fit-014` 记录了 TypeError 文案 `"Cannot read properties of null (reading 'trade_type')"`（实际一致）；`detectSwings` 类同。
- §4.2 实测指纹行的 p0 值 `2.91637548546756e-10` 与文件中 `String(p0)` 一致；提供 `bits` 也已核对。
- Q8 测试矩阵归属（`richer-analysis`→`richer-core`）需 Lead/PM 同步；本 spec 不改 JSON 合理。

### 2.4 OPEN-QUESTION 建议

| Q | QA 建议 |
|---|---|
| Q1 Math.log 位模式 | 同 §1 Q1：严格逐位为默认；`launch_price` 验收以 `jsnum::log` 100k 点 bits 全等为前提。 |
| Q2 mulberry32 导出 | 可 `pub` 导出并放 `jsnum::bitwise` 之上；明确 `new(seed: f64)` 内部 ToInt32 或 `new_from_js_value`；录制器入口同 B2。 |
| Q3 floor 非 number quirk | 默认严格：核心提供 typed `Option<f64>`，同时提供 `floor_launch_price_bnb_value(JsValue)` adapter（实现在 core 或明确由 T4a/消费层统一走），fixture 保留字符串/布尔 quirk 不标掉；若 Lead 选择 typed-only，则把 quirk 标 `jsOnly` 并写 divergence 留档——QA 不建议丢。 |
| Q4 BigInt 输入 | 随 §1 B2 定编码；Rust 用 `JsBigNumber` 枚举（BigInt 字符串/Number/Str）并先按 jsnum `Number()` 正确舍入；大数转 f64 单测覆盖 >2^53/>2^64/>10^308/hex/非法。 |
| Q5 非 number 字段 | 见 B3：保留 Value adapter + quirk fixture；不可用 NaN 冒充 undefined 的字符串化。 |
| Q6 Infinity 缓存 | 逐字复刻即可；fixture 可放低优先级用例：`Infinity > 0` 写入内存/文件 `"Infinity"`，重载 `Number.isFinite` 丢弃；注明非正常业务路径。 |
| Q7 缓存 SHA1 归属 | 见 B5：统一放 `richer-fa`；若放 core 需审批依赖或纯 Rust 实现。 |
| Q8 test-matrix | Lead/PM 同步为 `richer-core`；spec 不改台账合理。 |
| Q9 优化自由度 | 迁移先逐字 1800×4×2；任何加速须证明 PRNG 调用序/接受基/浮点顺序不变；增加 B2 轨迹快照作为反证。 |

---

## 3. `fa-shared-constants.md` 预审

### 3.1 已核对一致（逐值/逐字）

- §3 `aggregator-routers.js`：9 址顺序/42 字符/全小写/小写 `.has` 大小写敏感/GMGN 首项与成员关系（node 实测 `set.size=9`、`has(GMGN)=true`、mixed/upper raw=false）。消费者行号（FA L2601/3891/6584、cheat-snapshot L287/2335/L451、EarlyParticipantCheckService L866）核对一致。
- §4 `market-maker-types.js`：13 项数组顺序与 `Object.freeze`、`marketMakerBuyTypeCondition()` 与 `notMarketMakerBuyTypeCondition()` 全文逐字一致（node 打印对拍）、`isMarketMakerBuyType` 非成员/尾空格/null/数字/对象全 false。
- §5 `act-stage.js`：`ACT_STAGE_HOT_MIN_ATH_VS_PCT=80`、`isColdStage` 对 79.999999/80/80.01/-1/null/undefined/'50'/false/NaN/±Infinity 结果与 spec 一致（`-Infinity` 因 `Number.isFinite` 为 false 返 false）。
- §6 `CHEAT_LEVEL_SCORES`：5 个子对象键值逐项、无 `abnormal`；FA 投影 `unknown→null` 口径与源码一致。
- §7 `sell-point-type-router.js` 常量：`SPT8`、`MEGA_CAP_FIRST_REACH_MAX_AGE_SEC=180`、`SELL_CAP_LINES` 五键（含 low=6）、`SELL_CAP_USD_PER_BNB=745`、`SELL_POLICY_VALUE_DOMAIN` 6 键全 `['skip']` 未冻结且值数组未冻结、`STALL_QUIET_HOLD_MODES=['filter','extend']`、`STALL_QUIET_HOLD_DEFAULTS` 键序/值、`ACTIVITY_HOLD_DEFAULTS` 键序/值、`sellCapUsdNote` 13 个样例全部逐字符一致；`SGL.ACTIVITY_HOLD_DEFAULTS === router.ACTIVITY_HOLD_DEFAULTS` 为 true；`SELL_PASS_GATE_IDS` 定义于 `sell-gate-layer.js` L147、导出 L728、`Object.freeze(['weak_zhuang'])`、StrategyEngine 错误文案插值一致。
- §8 `entry-small-sell-bundle-exit.js`：5 个导出逐字段/键序/frozen/description 全文（含 `≥`、`~`、全角字符）与 JS 完全一致；`ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION` 精确串；签名函数 10 组输入结果一致（含 `includes` 无词边界、空串/非字符串 false）；FA 事件语义描述（q≥10、priorShare≤0.2+1e-9、loose05 中位/无前买/卖>买、sec toFixed(2)、最大 q）与 FA L8832+/8976+/9025+ 源码一致。
- §9 `burst-cooldown-exit.js` 常量：defaults 键序/值/frozen、`BURST_CREW_*` 4 值、FA ring 2000 FIFO 裁剪、engine 配置归一读法核对一致。
- §10 `holder-concentration-factor.js`：12 数值常量 + `LEVEL_BUCKETS` 值/未冻结、`judgeHolderConcentration` 全分支顺序/阈值/严格或非严格/价格豁免/返回键序与源码一致（单测 24 全过）。
- 矩阵文件 `pointtype-arm-matrix.json` 的对应字段（`sellCapLines`/`stallQuietHoldDefaults`/`activityHoldDefaults`/`sellPolicyValueDomain`/`marketMakerBuyTypes`）与 JS/spec 一致。

### 3.2 非阻塞勘误 / 建议（无 blocking）

1. `_test_fa_early_trades_factors.cjs`（§3.4/§13.2 测试锚）在基线即为 **20 通过 / 1 失败**（F5 源码锁：state 仍有 `_earlyBuyBnb/_earlyFamousBuyBnb` 两字段），但本文件相关 `tradesRouterPct` 断言通过；应在 §13.2 表加基线状态注记，避免复跑时误判为本改动回归（`_test_entry_premise` 已注明，此文件漏注）。
2. §7.2 L321 描述 `Math.round` 为「`floor(x+0.5)`」对 `0.49999999999999994` 不成立（js-numeric §3.9 已指出）；本函数非负域且实现要求调用 `jsnum::round`，建议注释改为「JS `Math.round`（见 js-numeric §3.9，不可用 `floor(x+0.5)`）」。
3. §12 文件头 `"jsModule"` 为数组而既有 `rust/fixtures/core/*.json` 为单字符串；若 loader 对类型有约束需统一（建议 `jsModules` 或明确允许字符串/数组）。
4. §7.2 生成条件文本（`mega_cap`/`market_maker_loss`）称为集成锚但 §12 fixture 表未包含对应 `sellPointTypeConditionText` 用例（归 T2 router spec）；建议加一条跨 spec 的引用/case 或在 §12 明注「由 T2 fixture 覆盖」。
5. §10 把 `judgeHolderConcentration` 的完整行为规格写在共享常量叶子中（实现归 T4h）；§14 Q1 已注明，建议 fixture 归属也明确（`fa-shared-constants.json` 只保留常量，`holder_concentration_judge_table` 迁 T4h），避免两处重复录制/漂移。
6. §1 L27 「`sellPointTypes[7]`」易误读为第 8 项；实际注册表 7 个类型（id 0..6），建议写 `sellPointTypes`（7 项）。
7. `holder_concentration` 的 `a` falsy（`0`/`''`/`false`）也走 `a || {}`，spec §10.2 只写 null/undefined；补一句更精确（不影响正常业务）。
8. 小行号漂移：§4.3 引用 `sell-point-type-router.js L99/L181` 的 `market_maker_loss` 实际在约 L168–181；`_curBlockSellBundleDump` 实际 L8976（spec L8983）。建议以符号名为主锚。

### 3.3 OPEN-QUESTION 建议

- Q1 holder 归属：同意 T4h 归 `richer-fa`；请 Lead 同步 `test-matrix.json` / ledger 并明确 fixture 只放一处。
- Q2 `SELL_PASS_GATE_IDS` 落点：同意 core `sell_gate_ids.rs` 单点，M3 `sell-gate-layer` 与 T2 `StrategyEngine` 均引 core，不复制字面量。
- Q3 `market_maker_low_pit` 仍留 `MM_SHAPE_EXEMPT_BUY_TYPES`：保持 JS 现状锁 true；不因 inactive 删除；在 §13.3 已写，执行即可。
- Q4 `SELL_POLICY_VALUE_DOMAIN` 未冻结 + 仅 `skip`：保持原值；`active` 由 router `validatePolicyDims` 处理（源码 L342 确实拼 `[...domain[dim],'active']`），不加进常量数组。
- Q5 `sellCapUsdNote` 依赖 jsnum：前置为 js-numeric 修正；当前 13 个样例均能用修正后的 `Number::toString` 复现；无需额外裁定。

---

## 4. `fa-pure-monitors.md` 预审

### 4.1 已核对一致（语义/边界/正则）

- §3 burst-cooldown：`locateBurstCrew` 空/边界（±60000/5000 闭区间）/最密窗/tie-break（n→buyBnb→endMs→first-found）/crewSet 插入序/crewBnb 累加序/不排序假设、`buildBurstCooldownView` 的 `||` 秒回落、`!= null` 阈值回落、三排除（crew/own/null w/空 w）、w1/w2 半开区间、`lastAbs(||0)` quirk、`+(x.toFixed(4))` 舍入样例、返回键序与 `w2SoFarBnb` 同源、`evaluateBurstCooldown` 分支顺序（批1迟到优先→w2-final→release→w2-fast）、`lastAbs2Ms===null` 严格判断、`info` 字段/键序/reason 文案/elapsedSec `Math.round`，全部与 `burst-cooldown-exit.js` 逐行一致并经 node 复算（§0.2）。
- §4 zigzag swings：BP `detectSwings`/FA `_detectSwingsOnArr` 字段差异、`<2` 守卫差异（BP null 抛 TypeError vs FA null 返回空结构）、dir=0 双向追踪与峰优先、dir=1/-1 状态迁移、`(p/prev-1)*100` 无 epsilon 边界（`100.7/106` 未触发）、points/legs/ext/lastDir 构造、`+toFixed(2)`、ext 形状差异（BP 原对象保留附加字段/FA `{dt,priceBnb}`）均与源码/实测一致。
- §5 mm-shape-monitor：两套 lines/keys/floor/brokenMinSec/exempt 10 项及与 `MARKET_MAKER_BUY_TYPES` 的差集（`low_pit` 仅在 exempt；4 个新类型不在 exempt）逐项一致；`isMmShapeAliveLoose/Strict` 三态与「证据检查优先于阈值」、阈值 `>`/`<` 边界；`isMmShapeExemptBuyType` strict includes；`isMmDownsideExitLeg` 文本优先级（`condition` 为空串时不回退 `conditionText`）、两正则构造与 corpus 全部 B1–B14 复现（含 `!=` 排除臂、紧凑写法、`myprofitPercent` 不匹配、非 ASCII `éprofitPercent` JS 为 true、NBSP/tab/newline）；`MM_SHAPE_BROKEN_MIN_SEC` 门层 `>=` 引用。
- §5.5 FA 状态机行内容（`_noteMmShapeState`/`_mmShapeBrokenSecAt`/Strict 同构/`_buildFactorMap` neededKeys 只读不推进）与 FA L6392–6437、L12067–12077 一致；单测 97+71 全过。

### 4.2 NEEDS-FIX（fixture / API 契约缺口；核心语义无误）

#### F1. 模块私有 `_detectSwingsOnArr` 无法被 fixture 录制器调用

- 位置：§4.1 L275（列为 FA `_detectSwingsOnArr`）、§7.2 `swings_fa_adapter_ext_normalized` L601、§4.4 L408–410。
- 现状：`FourMemeFactorAggregator.js` L671 的 `_detectSwingsOnArr` 是**模块级 function**，不在类原型上（实测 `typeof new FA(...)._detectSwingsOnArr === "undefined"`），也未 `module.exports`；只经 `_trendSwingsOf`/`_flexFall` 内部调用。`record-core-fixtures.cjs` 没有它的入口，无法由「真实 JS 源码运行」录制 `swings_fa_adapter_ext_normalized` 及 FA 形状期望。
- 要求：明确录制方式（推荐：录制器用受审计的源码提取/封装导出该内部函数，或把 FA adapter 作为独立纯模块导出并由 `richer-fa` 薄调用；若选择只测 BP 核心 + 单测 Rust adapter 常量映射，则在 spec 说明并标 `jsOnly` 录制来源），否则该 fixture 不闭环。

#### F2. 推荐 Rust 核心结果 `ext: Option<(f64,f64)>` 无法唯一回填 BP 原对象

- 位置：§4.4 L401–406、L409（BP adapter `ext -> 原输入元素（保留原字段/priceBnb）`）。
- 问题：BP `detectSwings` 的 `ext` 是**原 `rel` 元素引用**（含 `tag`/`blk` 等附加字段）；若 `rel` 中存在 `(dt, priceBnb)` 相同的多个元素（或只是同 dt 同价不同附加字段），仅靠 `(dt, price)` 无法确定是哪一个（实测 BP 返回最后一个满足相等更新者）。Rust 核心返回 `(f64,f64)` 丢失索引，adapter 无法精确还原。
- 要求：`SwingCoreResult` 增加 `ext_index: Option<usize>`（或 `ext: Option<SwExtRef>`，typed 层用索引、适配层取原元素）；fixture 加重复 `(dt,priceBnb)` 不同附加字段的 ext 反例（BP 侧）。

#### F3. Typed `BurstCooldownView` / `BurstArm` 与 fixture 的 `{}` / 缺字段 / `undefined` 用例不兼容

- 位置：§3.4 L195（`lastAbs2Ms === null` vs `undefined` 差异）、§3.4 边界表 L224（`view={}` → null）、§3.6 L250–254（`BurstCooldownView` 全字段非 Option，`last_abs*` 是 `Option<f64>` 无法区分 null/缺键），§7.1 L586–587（`view={}`、`cfg` 缺省等用例）。
- 问题：`BurstCooldownView` 结构体没有 `w1Bnb` 等的 Option/缺字段表达，`view={}`、`view` 缺 `lastAbs2Ms`（undefined 不触发快线）无法从 typed API 传入；`BurstCdInfo` 在 §3.6 代码块被引用但未定义（serde 字段名/`camelCase`/键序未写，容易 `crew_size` vs `crewSize` 漂移）。
- 要求：补 `BurstCdInfo` 定义（`#[serde(rename_all="camelCase")]` 或显式 rename，字段 `batch,w1Bnb,w2Bnb,crewSize,elapsedSec`）；为 `evaluate_burst_cooldown` 提供 `Option<&serde_json::Value>`/`ViewArg` 入口或让 View 字段可缺省，并明确 fixture 用哪条入口；`view={}` 期望 null 要可执行。

#### F4. `\s`/`\b` 正则语义必须写成强制约束（不能只作为风险提示）

- 位置：§5.4 L505、L541、§9 Q4 L658。
- 实测（§0.2）：JS（无 `u`）`\b` 是 ASCII 词边界，`éprofitPercent <= 1` 返回 **true**；Rust `regex` 默认 Unicode `\b` 会认为 `é` 与 `p` 间无边界而返回 **false**。JS `\s` 含 `U+00A0/U+FEFF/U+2028/...`，但**不含 U+0085**；Rust `regex` Unicode `\s` 包含 U+0085 且不含 U+FEFF，两个方向都会错。生产条件串虽仅 ASCII，但 fixture 明确要求 Unicode/空白边界对拍。
- 要求：QA 建议 Lead 默认严格：**不采用默认 regex crate 语义**，手写与 JS 精确等价的 matcher（显式 JS WhiteSpace+LineTerminator 集合 + ASCII 词字符表），或使用 regex crate 的 ASCII/显式字符类模式并做差分 fuzz；在 §5.4/§9 将 3 个反例（`éprofitPercent <= 1`、`profitPercent\u0085<= 1`、`profitPercent\uFEFF<= 1`、NBSP/tab/newline）列为必测，不能仅「建议」。
- 另注：`_MM_POSITIVE_TYPE_RE` 直接 join 类型 id（未 escape）；现 13 项仅 `[a-z_]` 安全，须在源码注释/防线注明新增含正则元字符类型必须 escape。

#### F5. 其它 fixture 闭环细节（建议同期修）

- `burst_locate_crew_basic_577c`（§7.1 L576）只写「crewSize=7/crewBnb 逐值」未给精确 `crewBnb` 数值；应按 `toFixed` 前原值（`locateBurstCrew` 不舍入）给出或引用 fixture 内输入+由 JS 录制。
- `burst_build_view_unordered_ring`（L584）：`crewSet` 插入序随乱序变，spec 已注明以内容/排序比较；但协议 §13.0.4 对 `$jsSet` 是顺序敏感比较——需明确该 case 的输出编码（例如输出 `[...set].sort()` 或仅 `crewSize`），否则用例自身不可稳定对拍。
- `swings_bp_adapter_ext_raw` 的 `detectSwings(null,5)` 只写 `$jsThrow`，未给逐字 message；按协议应录 `"Cannot read properties of null (reading 'length')"`（已实测）。
- `swings` 表 L378/L380 等 17 位/精确数值文本与 `String()` 混用，同 §1/§2 建议统一。
- `mm_shape_loose_table` 等未列全量输入对象；fixture 录制时须固化完整 `factors`（含 6 键），并覆盖 `factors` 为真值非对象（如 `[]`/`1`/`'x'` → null）在 Value 入口的语义（L437 已写）。

### 4.3 OPEN-QUESTION 建议

| Q | QA 建议 |
|---|---|
| Q1 乱序 ring | 保持 JS 原样不排序、fixture 只对可预期有序录音；在 fixture 注释标边界；若未来要支持需先改 JS 并同步 spec（当前不改语义）。 |
| Q2 `lastAbs` 对 ms<=0 | 保持现状，标记 quirk，fixture 可选锁；不要求修复。 |
| Q3 `MM_SHAPE_EXEMPT` 含 `low_pit` | 按源码锁 10 项（low_pit true、4 新类型 false）；不跨表合并。 |
| Q4 正则语义 | **升级为强制手写 JS 等价 matcher/显式字符集**（见 F4）；如引入 regex crate 需列依赖审批 + 差分 fuzz，且不得用默认 Unicode `\b`/`\s`。 |
| Q5 ext 形状 | 统一核心 + 薄 adapter；核心必须返回 `ext_index`（见 F2），BP/FA 适配字段差异保留；M3 BP spec 引用同一核心。 |
| Q6 FA 不 require buy-point-snapshot | 同意：`richer-fa` 直接依赖 `richer-core::swings` 的 FA adapter；JS 侧 `_test_uptrend_cognition_factors` E3 源码锁在 Rust 侧失效仅登记说明，不要求 Rust 源码 assert。 |

---

## 5. 跨 spec / WIP 实现风险（供 Lead 与开发注意，不在本次修改范围）

1. **`rust/crates/richer-core/src/js.rs`（未跟踪 WIP，来自 T3）已踩 §1 B1/B4 三处坑**：
   - `js_number_to_string` L267 用 `format!("{:e}", ax)` → tie 数字与 V8 不同（§0.3-1）。
   - `is_js_ws` L61 `c.is_whitespace() || c == '\u{FEFF}'` → 额外接受 U+0085（JS 拒绝）；`parseFloat/parseInt` 若复用同口径同错。
   - `parse_radix` 用 f64 逐位累加（`acc = acc*base + d`）→ 大进制串与 JS 正确舍入差 1+ ulp（§0.3-4）。
   - 另 `js_math_round` 的 `-0` 处理（`r==0 && x<0 → -0`）与 `js_math_max/min` NaN/±0 目前看起来正确，但应补单测锁 `-0.5/-0.49999999999999994/0.49999999999999994`。
   建议 Lead 要求 `richer-core::js` 改为 `jsnum` 薄 re-export/统一入口，并补上述反例 fixture，否则 T3 已有模块与 M1 叶子会双轨漂移。
2. **依赖顺序**：`js-numeric` 未修 B1/B3/B4 前，`launch-price`、`fa-shared-constants::sellCapUsdNote`、`fa-pure-monitors::toFixed(4)` 都不能宣布对拍通过。建议 `jsnum` 作为独立 Gate 前置（先修 spec 再实现/fixture）。
3. **fixture 基础设施**：现有 `core-fixture-codec.cjs` 需新增 `$jsBigInt`（B2）；`record-core-fixtures.cjs` 需要为 4 个新文件加模块入口/op 分派；模块私有函数的录制方式（launch-price `mulberry32`/内部态、FA `_detectSwingsOnArr`）需统一约定（建议在 fixture 规范中增加「受审计源码插桩 recorder」一节，记录插桩脚本与基线文件 hash，防止手抄期望）。
4. **本报告未修改任何源码/spec 文件，未 commit**；探针脚本均在 `/tmp`，未入仓。

---

## 6. Blocking 汇总清单（修完可再审）

**js-numeric.md**
- B1 §5.2/§5.3/§4/Q3：废弃 `{:e}` 路径 A，改 tie-even shortest（`zmij` 解析+ES 重排或自研），补 tie 反例与 fuzz。
- B2 BigInt fixture 编码（与 launch-price 共用 `$jsBigInt` 协议）。
- B3 超越函数位平契约：更新实测表述、以 V8 bits 100k 点 fuzz 为 `log/exp/pow` 实现前置、补全 pow 特殊值表、修正 sqrt(-∞)=NaN 措辞。
- B4 参数 coercion/`Option<f64>`、JS 空白集显式列举（排除 U+0085）、大进制串禁 f64 累加、补 op `to_string_value/to_number_value/same_value_zero`、统一 `JsValue` 并声明与 `richer-core::js` 的关系。

**launch-price.md**
- B1 子项：在 `jsnum` 修正前本模块不得通过；补 tie token_amount seed 反例 fixture。
- B2 fixture 录制闭环：内部态/`mulberry32`/cache op 的可达性，补全 `lp-fit-004/012/017` 等输入 tick 向量与 op schema；BigInt 编码。
- B3 `FitTick` typed API 无法承载缺字段/字符串 coercion（补 `FitTickValue` adapter 或 Lead 裁定 jsOnly 范围）；TypeError 精确消息。
- B4 `Mulberry32` 种子 ToInt32 API 可测试性。
- B5 缓存 SHA-1/指纹/SHA 依赖归属矛盾。
- （非阻塞）内部行号漂移与 p0 文本形式统一。

**fa-shared-constants.md**
- 无 blocking；建议修非阻塞勘误（`_test_fa_early_trades_factors` 基线红注记、Math.round 措辞、fixture header 类型、holder 用例归属）。

**fa-pure-monitors.md**
- F1 `_detectSwingsOnArr` 录制入口闭合。
- F2 核心结果需 `ext_index`（BP 原对象回填）。
- F3 补 `BurstCdInfo` 定义 + `view={}`/缺字段的 Value/adapter 入口。
- F4 正则：强制 JS 等价 `\s`/`\b` matcher，加 Unicode 空白/`é` 反例，禁用默认 regex 语义。
- F5（轻微）577c crewBnb 值、unordered `$jsSet` 比较口径、`detectSwings(null)` 精确 message。

**结论**：`fa-shared-constants.md` **PASS**（非阻塞勘误可随实现修）；其余三份 **NEEDS-FIX**。核心常量与算法语义本身未发现误抄，问题集中在 **js-numeric 最短数字串路径错误**、**BigInt/fixture 协议未闭环**、**超越函数位级要求表述不足** 及 **两个模块的录制/typed API 缺口**。
