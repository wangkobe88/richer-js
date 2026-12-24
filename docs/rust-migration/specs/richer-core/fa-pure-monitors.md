# M1：FA 纯监测/算法叶子规格（richer-core）

- 任务：rm-js-archaeologist（M1 core 纯监测/算法叶子，配套 `crate-dependency-adjudication.md` §2/§3/§4.1）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：**richer-core**；依赖仅 richer-core 自身（`jsnum`/常量）；零 DB、零网络、零系统时钟
- 对应裁定：`docs/rust-migration/design/crate-dependency-adjudication.md` §2 #8（burst）、#9（swings）、#13（mm-shape）、#4（cheat-grade 常量）、§3.3、§4.1
- 对应 `test-matrix.json`：见各节「测试锚」；当前 `burst_cooldown_exit`/`mm_shape_monitor`/`mm_strong_shape_lost` 条目 `suggestedCrate=richer-analysis/pending-triage`，按裁定应同步为 `richer-core`（详见 §8.4）
- QA 预审：`docs/rust-migration/gates/qa-m1-spec-review-core-leaves.md` §4（F1-F5 已全部落定到本 spec；已录制 `rust/fixtures/core/fa-pure-monitors.json` 35 例逐例对齐，`swings_bp_adapter_ext_duplicate_index` 为 F2 必补录样例，见 §4.2-6/§7.2-22）

---

## 1. 范围与文件清单

| # | JS 源文件（行数） | 本 spec 展开覆盖 | 目标 core 模块 | 归属 | 主要下游消费者 |
|---|---|---|---|---|---|
| 1 | `src/trading-engine/core/burst-cooldown-exit.js`（202） | 常量引用共享 spec + `locateBurstCrew`、`buildBurstCooldownView`、`evaluateBurstCooldown`（全量） | `burst_cooldown_exit.rs` | M1 / richer-core | FA（`getBurstCooldownView` L4529）、`FourMemeWssTradingEngine`（L1108/L3733）、`BacktestEngine`（L1058/L3883） |
| 2 | `src/market-analysis/buy-point-snapshot.js` 的 `detectSwings`（L151-183）+ FA 私有 `_detectSwingsOnArr`（`FourMemeFactorAggregator.js` L671-704） | 一份 zigzag 算法核心 + BP/FA 两形状适配器（仅算法，buy-point-snapshot 其它全部归 M3） | `swings.rs` | M1 / richer-core | FA `_trendCognitionFactors`（阈值 5）、FA `_flexFall`（阈值 factorParams.flexFallSwingPct ?? 8）、BP `computeBuyPointDerived`（阈值 20，M3） |
| 3 | `src/market-analysis/mm-shape-monitor.js`（169） | 常量 + `isMmShapeAliveLoose` / `isMmShapeAliveStrict` / `isMmShapeExemptBuyType` / `isMmDownsideExitLeg`（全量） | `mm_shape_monitor.rs`（依赖同 crate `market_maker_types`） | M1 / richer-core | FA（L98、L6392-6437、L12067-12077）、`sell-gate-layer.js`（L115、L348-350、L589，M3） |
| 4 | `src/market-analysis/cheat-grade.js` | **仅常量** `CHEAT_LEVEL_SCORES`（已落 `fa-shared-constants.md` §6；本文件不重复展开，引用 shared-constants） | `cheat_level_scores.rs` | 常量 M1 / richer-core；其余 M3/richer-analysis | FA L11912 等 |

> 本文件不改变任何 pointType/门臂/策略语义；`pointtype-arm-matrix.json` 中相关因子键 `mmShapeBrokenSec`、`mmShapeBrokenStrictSec` 作为 FA 输出键登记（其发射/状态机归 FA T4g，不在本纯叶子 spec 实现）。

---

## 2. 通用契约

1. **零 DB/网络/时钟**：全部入参显式传入（`t0Ms`/`nowMs`/`thrPct`）；函数不读 `Date.now`、不创建定时器、不写全局状态。
2. **JS 数值语义**：统一 IEEE-754 f64；`TimeMs = f64` 口径与 `core-pure-modules.md` §3.2 一致；涉及 `toFixed(4)`（burst view）与 `toFixed(2)`（swing legs）必须调用 `richer-core::jsnum` 的 JS `toFixed` 语义（不得用 Rust `format!("{:.4}")` 代替——JS 按二进制精确值舍入、存在 `0.00015.toFixed(4)="0.0001"` / `0.00005.toFixed(4)="0.0001"` 等行为；实测表见 §3.3/§4.3）。
3. **缺失 ≠ null**：本文件函数均按 JS 原式读取属性；输入对象缺键时得到 `undefined`。凡用 `=== null` 判断处（如 `lastAbs2Ms === null`、`since === null`）与缺键不同；fixture 必须能表达缺键（不写 `null` 代替）。
4. **数组/遍历顺序**：burst 的函数**不在内部排序**（按 `ring` 数组原序迭代；`locateBurstCrew` 的滑动窗算法假设 `ring` 的 `ms` 非递减）；swings 不做排序（按输入价格序列顺序）；Set 输出若出现须保持插入序（JS `Set` 迭代序）。
5. **无异常兜底**：null 守卫按各函数源码精确复刻（见各节）；不得给非法输入加额外校验而改变 JS 结果（例如 `detectSwings(null, …)` JS 抛 TypeError，`_detectSwingsOnArr(null, …)` 返回空结构）。

---

## 3. `burst-cooldown-exit.js` 函数（richer-core::burst_cooldown_exit）

常量定义与精确值见 `fa-shared-constants.md` §9：

```js
BURST_COOLDOWN_DEFAULTS = Object.freeze({
  check1Sec: 15, check1MinAbsorbBnb: 0.1, check2ConfirmSec: 8,
  check2Sec: 30, check2MinAbsorbBnb: 0.05,
});
BURST_CREW_LOOKBACK_MS = 60000;
BURST_CREW_WIN_MS = 5000;
BURST_CREW_END_GRACE_MS = 5000;
BURST_CREW_RING_MAX = 2000;
```

### 3.1 数据形状

- `ring`: `Array<{ms: number, side: 'buy'|'sell', w: string|null, bnb: number}>`（FA ring 行；defer 乱序回推时非严格有序，但生产 ring 追加顺序一般按处理时序；**函数不排序**，fixture 只对有序列录制期望，并记录乱序边界说明）。
- `arm`: `{t0Ms: number, ownWallets?: Set<string>}`（FA `_bcArm` 形状；`ownWallets` 为 live 自有钱包集合）。
- `cfg`: `BURST_COOLDOWN_DEFAULTS` 形状对象（必须非 null/非 undefined；`cfg == null` 时读取属性在 JS 抛 TypeError）。**fixture 中 `cfg` 可为部分对象**（`{}` / 缺键 / 0 / null / `$jsUndefined`），逐键按 §3.3/§3.4 的 `||` 或 `!= null` 规则回落/保留。
- 行过滤条件严格：`t.ms >= lo && t.ms <= hi`（两端**闭区间**）；`t.side === 'buy'` 精确小写比较；`t.w` truthy 才认（`null`/`''`/`0` 排除）；`t.bnb || 0`（`null`/`undefined`/`0`/`NaN` → 0，有效）。
- **输入值模型（QA F3 必需）**：`fa-pure-monitors.json` 的输入是编码后的 JS 值（`$jsUndefined` / `$jsNumber` / `$jsSet` 等），允许：
  - `ring`：`null`、`undefined`（`$jsUndefined`）、数组、缺失；
  - `arm.ownWallets`：缺失 / `null` / `$jsSet`；
  - `view`（evaluate）：`null`、`undefined`、`false`、`0`、`""`、`{}`、缺字段对象（如缺 `lastAbs2Ms`）/显式 `undefined` 字段；
  - `cfg`：部分对象（仅含要覆盖的键）。
  Rust 侧**必须**提供以下两层入口并明确 fixture 用 Value 层：
  1. **typed 生产入口**（§3.6 `locate_burst_crew` / `build_burst_cooldown_view` / `evaluate_burst_cooldown`）：接收完整 typed `BurstCooldownView`、完整 `BurstCooldownConfig`、`Option<&[BurstCrewRow]>`、`BurstArm`；生产路径从 build view → evaluate 恒完整。
  2. **JsValue/Value 适配入口**（§3.6 `locate_burst_crew_value` / `build_burst_cooldown_view_value` / `evaluate_burst_cooldown_value`）：`serde_json::Value` 或模块 `JsValue` enum（含 Missing/Undefined/Null/Bool/Number/String/Array/Object/Set，解码 `$js*` 编码）；**fixture 的 `op:"locateBurstCrew" / "buildBurstCooldownView" / "evaluateBurstCooldown"` 全部走这一层**（含完整 view 的用例，保证两条路径语义同源）。JS 属性读取语义：缺键/非对象原始值取属性 = `undefined`；`view` 真值判定按 JS truthiness（`false/0/-0/NaN/""/null/undefined` 假）；算术/比较前按 JS ToNumber（缺失→NaN，null→0，数字字符串→数，bool→0/1）；`lastAbs2Ms === null` 仅对 `Null` 为真（`Missing`/`Undefined` 为假）。

### 3.2 `locateBurstCrew(ring, t0Ms) -> {crewSet, winStartMs, winEndMs, crewBnb} | null`（L59-105）

逐行语义：

1. `if (!Array.isArray(ring) || ring.length === 0) return null;`（`null`/`undefined`/非数组/空数组 → null；不抛）。
2. `lo = t0Ms - BURST_CREW_LOOKBACK_MS`（−60000）；`hi = t0Ms + BURST_CREW_END_GRACE_MS`（+5000）。
3. `rows = ring.filter(t => t.ms >= lo && t.ms <= hi)`：
   - 过滤保持 `ring` 原序；
   - `ms` 落在边界：`t0Ms-60000` **包含**、`t0Ms+5000` **包含**、`t0Ms-60001`/`t0Ms+5001` 排除；
   - 若含 `null` 元素，JS 访问 `t.ms` 抛 TypeError（生产 ring 不会有 null；Rust 入参模型可 `Vec<RingRow>`，若要 Value 入口须复刻抛错或标非法输入）。
4. `if (rows.length === 0) return null;`（fire 前 60s + fire 后 5s 内无行 → null；**无 burst 语境**：FA 视 crew 空集 → 全部买算承接，fail-open 放行方向）。
5. 最密 5s 窗定位（**假设 `rows` 按 `ms` 非递减**）：
   ```text
   best = null
   for i in 0 .. rows.length-1:
     j = i
     while j < rows.length && rows[j].ms - rows[i].ms <= 5000: j++
     n = j - i
     buyBnb = Σ_{k=i..j-1, rows[k].side==='buy' && rows[k].w} (rows[k].bnb || 0)
     endMs = rows[j-1].ms
     if best == null || n > best.n
        || (n === best.n && (buyBnb > best.buyBnb
            || (buyBnb === best.buyBnb && endMs > best.endMs))):
       best = { n, i, endIdx: j-1, buyBnb, endMs }
   ```
   - 窗口端点：`rows[j].ms - rows[i].ms <= 5000` 含恰 5000ms（闭区间）；`best.endIdx = j-1`（窗口末行下标）。
   - **T199c 平手破除序**（2026-11-20 0x4509 案）：`n` 大者胜 → 并列时窗内 `buyBnb` 大者胜 → 再并列时 `endMs` 更晚（更贴 fire）者胜；三键全等保留先遇到者（严格 `>` 比较；first-found）。旧形状仅 `n > best.n` 会让更早旧窗胜，事故反证见 `_test_burst_cooldown_exit.cjs` T199c 四条夹具。
   - 卖单计入密度 `n` 但不计 `buyBnb`；卖单簇赢密度会让 `crewSet` 为空集（承接全量误计），平手破除用买力优先把同密度买簇顶掉（测试「卖单簇不产空 crew」）。
6. `if (best === null || best.n === 0) return null;`（`best.n` 实际 ≥1；防御分支）。
7. `winStartMs = rows[best.i].ms`；`winEndMs = rows[best.endIdx].ms`。
8. 遍历 **rows 全量**（过滤后的行，非仅窗口 slice）累计成员：
   ```text
   crewSet = new Set(); crewBnb = 0
   for t of rows:
     if t.ms >= winStartMs && t.ms <= winEndMs && t.side === 'buy' && t.w:
       crewSet.add(t.w); crewBnb += t.bnb || 0
   ```
   - `crewSet`: 窗口 `[winStartMs, winEndMs]` 闭区间内所有买单的 `w`；**Set 插入序 = rows 中首次出现顺序**（fixture 对拍按此序；消费方只用 size/membership，但严格比较需保持）。
   - `crewBnb`: 仅 `side==='buy' && w` 的 `bnb||0` 之和（顺序=rows 遍历序；浮点并列求和不能重排，除非容差比较）。
   - 窗口外的 rows（仍可能在 60s lookback / 5s grace 过滤内）不加入 crew，但会影响最密窗定位的候选。
9. 返回 `{crewSet, winStartMs, winEndMs, crewBnb}`（注意此层 **不** 做 `toFixed(4)`；`buildBurstCooldownView` 才舍入）。

边界/反例（Node 实测，fixture 用）：

| 输入 | 输出 |
|---|---|
| `ring=[]` / `null` | `null` |
| 仅 `ms=t0-60001` 一行买 0.1 | `null`（窗口过滤为空→null） |
| 仅 `ms=t0-60000` 一行买 0.1 | 非 null：crewSet `['a']`、winStart=winEnd=t0-60000、crewBnb=0.1（lo 含） |
| `[t0-60001 buy a 0.1, t0+5000 buy b 0.1]` | 仅 b 入候选/crew：crewSet `['b']`、winStart=winEnd=t0+5000（hi 含；a 被过滤） |
| `[t0-60001 buy a 0.1, t0+5001 buy b 0.1]` | `null`（两侧均出窗） |
| `[t0 buy a 0.1, t0+1000 buy b 0.2]` | crewSet `['a','b']`（插入序=行序）、winStart=t0、winEnd=t0+1000、crewBnb≈0.30000000000000004（JS 逐位值；比较容差 1e-9） |
| 0x4509 夹具：旧簇 t-47s 两卖 0.1185/0.1321 + t-42s 两买 0.0494×2 + t-38s 两买 0.0247×2；真波 t-1000 c1/c2 0.0988/0.0989 + t0 c3/c4 0.1292/0.0890 | crewSet 4 `{c1,c2,c3,c4}`（**不含** old1/old2）、crewBnb≈0.4159；build view w1=0；eval t0+15000 → sell batch `w1` |
| 买力第一序：旧窗 t-40s/-36s 各 a/b 0.125×2（合计 0.5）、贴 fire 窗 t-1s/0 各 c/d 0.074×2（合计 0.296） | 两窗均 n=4 → 旧窗胜：crewSet `{a,b}`、crewBnb≈0.5 |
| 等买力兜底：旧窗 t-50s/-46s x1/x2 各 0.1×2（0.4）、贴 fire 窗 t-1s/0 y1/y2 各 0.1×2（0.4） | n/buyBnb 全平 → 更晚 endMs 胜：crewSet `{y1,y2}`、crewBnb≈0.4 |
| 卖单簇：前卖簇 t-40s/-36s 各 2 卖（买力 0，n=4）；后买簇 t-1s/0 各 2 买 0.15（买力 0.6，n=4） | 买簇胜：crewSet 4、crewBnb≈0.6，不含 dump 钱包 |
| 577c 夹具（fire 前 1s 波 + fire 后 1s 波尾 + fire 后 5s 新买） | 7 个波成员（含 fire+1s `w_top`；fire+5s `w_late` 在 hi 边界内但 ms>winEnd 不入 crew；`w_first` 在 -90s 出 lo） |

### 3.3 `buildBurstCooldownView(ring, arm, cfg) -> view`（L117-143）

逐行语义：

1. 配置秒（**`||` 语义**，0/falsy 回落缺省）：
   ```text
   c1 = (cfg.check1Sec || 15) * 1000
   c2 = (cfg.check2Sec || 30) * 1000
   ```
   - `cfg.check1Sec = 0` → 用 15；`null`/`undefined`/`NaN`/`''` → 缺省；**非零字符串**（如 `'5'`）因 `*` 隐式转数而生效；负数保留。
   - `cfg == null` 在此抛 TypeError；`arm == null` 读 `arm.t0Ms` 抛 TypeError。
2. `crew = locateBurstCrew(ring, arm.t0Ms) || { crewSet: new Set(), winStartMs: null, winEndMs: null, crewBnb: 0 }`（locate 返回 null 时用空 crew——全量买算承接）。
3. `own = arm.ownWallets || new Set()`（缺失/null → 空集；空 Set 等价）。
4. 遍历 `for (const t of (ring || []))`（`ring` null/undefined → 空迭代；不排序）：
   - 跳过 `t.side !== 'buy' || t.ms < arm.t0Ms`（`t.ms === arm.t0Ms` **计入**；fire 前买不计承接）。
   - 跳过 `!t.w || crew.crewSet.has(t.w) || own.has(t.w)`（null/空钱包不计；crew 成员买不计；own 钱包买不计）。
   - `if (t.ms < arm.t0Ms + c1)` → `w1Bnb += t.bnb || 0`；`if (t.ms > (lastAbs1Ms || 0)) lastAbs1Ms = t.ms`。
   - `else if (t.ms < arm.t0Ms + c2)` → `w2Bnb += t.bnb || 0`；`if (t.ms > (lastAbs2Ms || 0)) lastAbs2Ms = t.ms`。
   - `t.ms >= arm.t0Ms + c2` → 忽略。
   - **边界精确**：`t.ms == t0` 入 w1；`t.ms == t0+c1` 入 **w2**（第一分支严格 `<`，第二分支半开 `[c1, c2)`）；`t.ms == t0+c2` **不入任何桶**；w1=`[t0, t0+c1)`，w2=`[t0+c1, t0+c2)`。
   - **lastAbs 正数 quirk**：`lastAbs1Ms` 初始 null，`(lastAbs1Ms || 0)`；因此 `t.ms <= 0` 的首行不会把 lastAbs 设为该值（`0 > 0` false；负数也不大于 0），后续正值才设。生产 epoch ms 恒 >0；fixture 若含 0/负 ms 按 JS 值锁定（见 §7 fixture）。
5. 返回对象键序固定：
   ```text
   {
     t0Ms: arm.t0Ms,
     crewSize: crew.crewSet.size,
     crewBnb: +(crew.crewBnb || 0).toFixed(4),
     w1Bnb: +w1Bnb.toFixed(4),
     w2Bnb: +w2Bnb.toFixed(4),
     w2SoFarBnb: +w2Bnb.toFixed(4), // 与 w2Bnb 同源同值；字段分离供快线消费（as-of=ring 末）
     lastAbs1Ms, lastAbs2Ms,
   }
   ```
   - 舍入：`+(x.toFixed(4))`（6 位小数四舍五入到 4 位后转回 number）。实证（Node）：`0.1+0.2=0.30000000000000004` → `0.3`；`0.12345 → 0.1235`；`0.00005 → 0.0001`；`0.00015 → 0.0001`；`1e-7 → 0`；`0.000049 → 0`。必须用 `jsnum` 的 `to_fixed`。
   - `lastAbs1Ms/lastAbs2Ms` 原样 number 或 `null`（无命中保持 null；`null` 不是 0）。
   - `w2SoFarBnb === w2Bnb`（此实现恒等；不随 evaluate 时刻重算）。

边界/反例（Node 实测）：

- 复合样例：`ring` = `[t0-1000 buy crew 0.5, t0 buy new0 0.01, t0+14999 buy a 0.1, t0+15000 buy b 0.2, t0+29999 buy c 0.3, t0+30000 buy d 0.4]`，`arm={t0Ms:t0, ownWallets:new Set()}`，`cfg=defaults`：
  - locate crew 只看 `[t0-60000, t0+5000]` → 行 `crew` 与 `new0` 构成 2 行窗（买力 0.51）；crewSet=`{crew,new0}`，crewSize=2，crewBnb=0.51。
  - `new0` 虽在 t0 承接窗内但属 crew → 不计；`crew` 行 ms<t0 且属 crew → 不计；`a`(14999) 入 w1（`<t0+15000`），`b`(15000) 入 w2（`<t0+30000`），`c`(29999) 入 w2，`d`(30000) 出界不计。
  - 返回：`{t0Ms:t0, crewSize:2, crewBnb:0.51, w1Bnb:0.1, w2Bnb:0.5, w2SoFarBnb:0.5, lastAbs1Ms:t0+14999, lastAbs2Ms:t0+29999}`。
- `arm` 缺 `ownWallets`（undefined）与 `ownWallets:new Set()` 逐位相同。
- `ring=null`/`[]`：`{t0Ms:t0, crewSize:0, crewBnb:0, w1Bnb:0, w2Bnb:0, w2SoFarBnb:0, lastAbs1Ms:null, lastAbs2Ms:null}`。
- 乱序容忍：同一组行顺序打乱（defer 回推）→ `w1Bnb/w2Bnb` 不变（按 ms 过滤/分桶，不按顺序）；`lastAbs` 取最大值不变（前提均为正值）；`crewSet` 内容不变但 **插入序可能随行序变化**（fixture 对乱序样例只断言数值/集合内容，或比较排序后成员）。
- 排除项样例（测试 2 / 已录制 `burst_build_view_buckets_exclusions`）：`ring` 有 `crew_a` t0-1s 买 0.5、`crew_a` t0+2s 续买 0.2、`own_me` t0+3s 自买 0.25、`null` 钱包 t0+4s 买 0.3、`absorb1` 10s 0.12 + 12s 0.06、`absorb2` 20s 0.07 → locate 波窗 `[t0-1s, t0+4s]`（恰 5000ms，4 行，买力 0.5+0.2+0.25=0.95，null 钱包不计）→ `crewSet={crew_a,own_me}`（size=2，crewBnb=0.95）；build view 输出 `{t0Ms, crewSize:2, crewBnb:0.95, w1Bnb:0.18, w2Bnb:0.07, w2SoFarBnb:0.07, lastAbs1Ms:t0+12000, lastAbs2Ms:t0+20000}`。

### 3.4 `evaluateBurstCooldown(view, nowMs, cfg) -> null | sell-object | release-object`（L155-191）

逐行语义（分支顺序严格，**不可重排**）：

1. `if (!view) return null;`（仅 null/undefined/0 等 falsy；对象 `{}` 真值继续）。
2. 配置：
   ```text
   c1 = (cfg.check1Sec || 15) * 1000
   c2 = (cfg.check2Sec || 30) * 1000
   confSec = (cfg.check2ConfirmSec || 8) * 1000
   x1 = cfg.check1MinAbsorbBnb != null ? cfg.check1MinAbsorbBnb : 0.1
   x2 = cfg.check2MinAbsorbBnb != null ? cfg.check2MinAbsorbBnb : 0.05
   ```
   - 三个秒用 `||`（0/falsy→缺省）；两个 BNB 阈值用 **`!= null`**（`0` 合法生效、`false`/`''` 也保留、仅 `null`/`undefined` 回落缺省）；`NaN != null` 为 true → x=NaN（后续 `<` 比较恒 false，行为按 JS）。
3. `elapsed = nowMs - view.t0Ms`。
4. `if (elapsed < c1) return null;`（未到批 1 检查点；含 `elapsed` 为 NaN → false 不返回 → 继续，但后续比较均 false → 最终 null）。
5. **批 1（优先于批 2，迟到扫描仍有效）**：`if (view.w1Bnb < x1)` → 返回：

   ```json
   {"action":"sell","batch":"w1","reason":"burst 承接冷盘·批1(15s 承接不足)",
    "info":{"batch":"w1","w1Bnb":<view.w1Bnb>,"w2Bnb":<view.w2Bnb>,"crewSize":<view.crewSize>,"elapsedSec":<Math.round(elapsed/1000)>}}
   ```

   - 严格 `<`：`w1Bnb === x1` **不**触发（免疫）；`w1Bnb = 0.0999/x1=0.1` 触发。
   - `info.w2Bnb` 取 `view.w2Bnb`（不是 `w2SoFarBnb`）。
   - 只要过了 `elapsed >= c1`，即便 elapsed 已 ≥30s（迟到扫描）仍先判批 1（测试「批 1 迟到扫描仍有效」20s 点 w1=0.03 → sell w1）。
6. **批 2 兜底**：`if (elapsed >= c2)`：
   - `if (view.w2Bnb < x2)` → 返回 `batch:"w2-final"`、`reason:"burst 承接冷盘·批2(30s 承接不足)"`、`info {batch:"w2-final", w1Bnb, w2Bnb, crewSize, elapsedSec}`（严格 `<`；`0.05===x2` 不触发）；
   - 否则返回 `{action:'release', reason:'burst 承接在场(30s 存活解除)'}`（**仅两键**，无 batch/info）。
   - 批 2 兜底在快线之前判断：`elapsed >= c2` 时不会进入快线分支。
7. **批 2 快线（事件驱动）**：`if (elapsed >= c1 + confSec && view.w2SoFarBnb < x2 && (view.lastAbs2Ms === null || nowMs - view.lastAbs2Ms >= confSec))` → 返回 `batch:"w2-fast"`、`reason:"burst 承接冷盘·批2(段内承接枯竭)"`、`info {batch:"w2-fast", w1Bnb, w2Bnb: view.w2SoFarBnb, crewSize, elapsedSec}`。
   - 门槛：默认 `c1+confSec = 23000`；必须同时满足段内累计 `< x2` 且（`lastAbs2Ms === null` 或距末笔承接 `>= confSec`，闭区间）。
   - `lastAbs2Ms` 严格 `=== null`：若为 `undefined` 或缺失，`nowMs - undefined` = NaN → `NaN >= confSec` false → 条件不成立（不清 null）；fixture `burst_eval_fast_line` 的 `fast_lastAbs2_key_missing`（缺键）与 `fast_lastAbs2_explicit_undefined`（`$jsUndefined`）均断言 `null`。**typed 生产 view 的 `last_abs1_ms/last_abs2_ms: Option<f64>` 语义 = JS `null`（`None` 即 null；build view 恒产出 `None`(null) 或 `Some(x)`(number)，永不缺键）**；缺键 vs `undefined` vs `null` 的三态只由 Value 入口承载（`evaluate_burst_cooldown_value`，§3.6），不得用 `Option<f64>` 冒充三态。
   - `info.w2Bnb` 明确取 **`view.w2SoFarBnb`**（与批1/兜底取 `view.w2Bnb` 不同；fixture 用两者不同值锁定）。
   - 23s 时 `lastAbs2Ms === null` → 触发（即使无任何承接记录）；`lastAbs2Ms = t0+15000` 在 now=t0+23000 → diff=8000 >=8000 触发；`lastAbs2Ms=t0+15001` → 7999 <8000 不触发；`elapsed=22000` 不触发（<23000）。
8. 否则返回 `null`（未到时点/等待中/不动作）。

`elapsedSec`：`Math.round(elapsed / 1000)`（JS 四舍五入到整数毫秒→秒；对负值/半值语义用 jsnum::js_round；生产 `elapsed >= c1 > 0` 恒正）。

返回形状汇总：
- `null`：无动作；
- `{action:'sell', batch:'w1'|'w2-final'|'w2-fast', reason, info}`（键序 `action,batch,reason,info`；`info` 键序 `batch,w1Bnb,w2Bnb,crewSize,elapsedSec`）；
- `{action:'release', reason}`（键序 `action,reason`）。

**`BurstCdInfo` 精确定义（QA F3 补齐）**：

```rust
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BurstCdInfo {
    pub batch: String,       // "w1" | "w2-final" | "w2-fast"
    #[serde(rename = "w1Bnb")] pub w1_bnb: f64,
    #[serde(rename = "w2Bnb")] pub w2_bnb: f64, // w1/w2-final 取 view.w2Bnb；w2-fast 取 view.w2SoFarBnb
    #[serde(rename = "crewSize")] pub crew_size: u64,
    #[serde(rename = "elapsedSec")] pub elapsed_sec: i64, // jsnum::js_round(elapsed/1000)
}
```

- `BurstCdInfo` 输出 JSON 键逐字为 `batch,w1Bnb,w2Bnb,crewSize,elapsedSec`（`serde` 显式 rename；禁止 `crew_size` 泄漏）；`elapsedSec` 为整数 number（JS `Math.round` 结果；生产 elapsed≥0；若出现 `-0` 按 JS 编码标注，见 js-numeric）。

边界/反例（Node 实测，均 `cfg=defaults`，`t0` 为基准）：

| 场景（view 字段） | nowMs | 结果 |
|---|---:|---|
| w1Bnb=0 等任意，`now=t0+14000` | t0+14000 | `null`（未到 15s） |
| `w1Bnb=0.1`（恰 x1），`lastAbs2Ms:null`, w2=0 | t0+15000 | `null`（批1 免疫；未到 23s 快线） |
| `w1Bnb=0.0999` | t0+15000 | `sell/w1`，reason 逐字，`info.elapsedSec=15` |
| `w1Bnb=0.05`（低于 x1），`w2Bnb=0.05` | t0+25000 | `sell/w1`（批 1 优先于批 2 兜底；`info.w2Bnb=0.05`） |
| `w1Bnb=0.2`, `w2Bnb=0`, `w2SoFarBnb=0`, `lastAbs2Ms:null` | t0+23000 | `sell/w2-fast`（`elapsed=23000>=23000`、`lastAbs2=null`） |
| `w1Bnb=0.2`, `w2SoFarBnb=0`, `lastAbs2Ms:t0+15000` | t0+23000 | `sell/w2-fast`（diff=8000 >= 8000） |
| `w1Bnb=0.2`, `w2SoFarBnb=0`, `lastAbs2Ms:t0+15001` | t0+23000 | `null`（diff=7999 < 8000；未到 30s） |
| `w1Bnb=0.2`, `w2SoFarBnb=0`, `lastAbs2Ms:t0+15000` | t0+22000 | `null`（elapsed<23000） |
| c97a 反证：`w1Bnb=0.17`, `w2Bnb=0.098`, `w2SoFarBnb=0.098`, `lastAbs2Ms:t0+19000` | t0+23000 | `null`（量 0.098≥0.05；且 lastAbs 仅 4s<8s） |
| `w1Bnb=0.17`, `w2Bnb=0.098` | t0+30000 | `release`（30s 段末承接 ≥0.05） |
| `w1Bnb=0.15`, `w2Bnb=0.0499`（w1 已过线） | t0+30000 | `sell/w2-final`，`info.w2Bnb=0.0499` |
| `w1Bnb=0.15`, `w2Bnb=0.05`（恰 x2） | t0+30000 | `release` |
| 583a 形状：`w1Bnb=0`, `w2Bnb=0` | t0+15000 | `sell/w1`（先于 w2-final） |
| `view={}`（无 t0Ms/w1Bnb）：elapsed NaN | 任意 | `null`（比较均 false；JS 不抛） |
| cfg `{check1Sec:0, check2Sec:0, check1MinAbsorbBnb:0, check2MinAbsorbBnb:0}`，view `w1=0,w2=0` | t0+30000 | 秒回落缺省 15/30；x1=0、x2=0 因 `!= null` 保留；`0<0` false → `release`（elapsed 30000 ≥ 30000） |
| cfg `{check1Sec:0, check1MinAbsorbBnb:0.05}`, view `w1=0` | t0+15000 | c1 回落 15s；x1=0.05 → `0<0.05` → `sell/w1` |

### 3.5 下游消费者（接口契约）

- FA `setBurstCrewRingEnabled(enabled)` / `_bcRing` 记录 + `armBurstCooldown(token,t0,ownWallets)` / `getBurstCooldownView(token,cfg)` L4523-4530 / `clearBurstCooldown`；`clearBuyState` 时同步清 arm（`_test_burst_cooldown_exit.cjs` 集成段）。
- `FourMemeWssTradingEngine._scanBurstCooldown` L3718+ → `evaluateBurstCooldown(view, Date.now(), this._burstCooldown)`；arm 资格线 = 门链 `t189SbwBurst`（`levels.stallBurstWave===1`，源码锁 T189b）。
- `BacktestEngine._scanBurstCooldown/_emitBurstCooldownSell` L3883（虚拟时钟 `nowTs` 透传）；`_burstCooldown` 配置对象由 `BURST_COOLDOWN_DEFAULTS` 归一（`Number.isFinite(Number(x)) ? Number(x) : default`，见 engines L1108-1112/L1058-1062）。
- 卖出动作：`bypassDebounce=true`、`cards:'all'`、strategy id `burstCooldown`（引擎层构造，不在本模块）；`release` → `clearBurstCooldown` 不卖。

### 3.6 Rust API 建议（`richer-core/src/burst_cooldown_exit.rs`）

```rust
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BurstCooldownConfig { pub check1_sec: f64, pub check1_min_absorb_bnb: f64,
    pub check2_confirm_sec: f64, pub check2_sec: f64, pub check2_min_absorb_bnb: f64 }

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BurstCrewRow { pub ms: f64, pub side: String, pub w: Option<String>, pub bnb: Option<f64> }

#[derive(Debug, Clone)] pub struct BurstCrew { pub crew_set: Vec<String>, /* 保持插入序；或 IndexSet */
    pub win_start_ms: f64, pub win_end_ms: f64, pub crew_bnb: f64 }
pub fn locate_burst_crew(ring: Option<&[BurstCrewRow]>, t0_ms: f64) -> Option<BurstCrew>;

pub struct BurstArm { pub t0_ms: f64, pub own_wallets: Option<HashSet<String>> } // None = 缺失/null（均空集）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
pub struct BurstCooldownView { pub t0_ms: f64, pub crew_size: u64, pub crew_bnb: f64,
    pub w1_bnb: f64, pub w2_bnb: f64, pub w2_so_far_bnb: f64,
    pub last_abs1_ms: Option<f64>, pub last_abs2_ms: Option<f64> } // 生产 view：None = JS null；Some(x) = number；build 永不缺键（缺键/undefined 三态仅 Value 层）
pub fn build_burst_cooldown_view(ring: Option<&[BurstCrewRow]>, arm: &BurstArm, cfg: &BurstCooldownConfig) -> BurstCooldownView;

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BurstCdInfo { pub batch: String,
    #[serde(rename = "w1Bnb")] pub w1_bnb: f64,
    #[serde(rename = "w2Bnb")] pub w2_bnb: f64,
    #[serde(rename = "crewSize")] pub crew_size: u64,
    #[serde(rename = "elapsedSec")] pub elapsed_sec: i64 }

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum BurstCooldownVerdict { Sell { batch: String, reason: String, info: BurstCdInfo }, Release { reason: String } }
pub fn evaluate_burst_cooldown(view: Option<&BurstCooldownView>, now_ms: f64, cfg: &BurstCooldownConfig) -> Option<BurstCooldownVerdict>;

// ── JsValue / Value 适配层（fixture 与 JS quirk 入口；完整 JS 语义）──
/// 解码后的 JS 值：Missing=属性缺键/实参未传；Undefined=显式 undefined；Null；Number(f64，含 NaN/±Inf）；String；Bool；
/// Array；Object；Set。可与 richer-core 既有 JsValue 统一（对齐 T1/T3）；若未合入则本模块定义最小 enum。
pub enum JsValue { Missing, Undefined, Null, Bool(bool), Number(f64), String(String),
    Array(Vec<JsValue>), Object(std::collections::BTreeMap<String, JsValue>), Set(Vec<JsValue>) }

pub fn locate_burst_crew_value(ring: &JsValue, t0_ms: f64) -> Option<BurstCrew>; // ring 接受 Null/Undefined/Array/Missing；t0Ms fixture 恒 number（若需非数按 jsnum ToNumber）
pub fn build_burst_cooldown_view_value(ring: &JsValue, arm: &JsValue, cfg: &JsValue) -> BurstCooldownView;
pub fn evaluate_burst_cooldown_value(view: &JsValue, now_ms: f64, cfg: &JsValue) -> Option<BurstCooldownVerdict>;
```

- **fixture 入口约定（QA F3）**：已录制 `fa-pure-monitors.json` 中所有 `op:"locateBurstCrew" / "buildBurstCooldownView" / "evaluateBurstCooldown"` 用例一律走 Value 层（ring/arm/view/cfg 为解码后的 JsValue）；typed 入口供生产代码调用（build→evaluate 完整 view）与 Rust 单测补充完整视图场景。`view={}` / falsy view / 缺 `lastAbs2Ms` / 显式 undefined / 部分 `cfg` 等均可在 Value 层精确执行；**禁止**把这些用例塞进全字段非 Option 的 typed struct 造成语义丢失。Value 层语义：
  - `!view`（Missing/Undefined/Null/Bool(false)/Number(NaN/±0)/String("")）→ `None`；其余（Number≠0、Bool(true)、String非空、Array、Object、Set）视为 truthy 对象，其属性读取按 JS（非 Object/Array/Set 原始值读任意属性 → Undefined；Array/Set 无对应命名属性；仅 Object 可按 key 取）；读得 `t0Ms` 缺失/非数经 ToNumber → NaN → 最终 `elapsed` NaN → 各比较 false → `None`。
  - `nowMs` 为 number（调用方传）；`view.t0Ms/w1Bnb/w2Bnb/w2SoFarBnb/crewSize/lastAbs2Ms` 读取后按 JS ToNumber/比较算；`lastAbs2Ms === null` 仅 `JsValue::Null` 为真，`Missing`/`Undefined` 走 `nowMs - ToNumber(undefined=NaN) >= confSec` false 分支。
  - `cfg` 在 JS 中若为 null/undefined 会在读属性时抛 TypeError；fixture cfg 恒为对象（可空 `{}`）；Value 层逐键：秒 `cfgKey || default`（truthiness：Missing/Undefined/Null/false/0/-0/NaN/'' → default；非空字符串/非零数/true 原值后 `*1000` ToNumber）；阈值 `cfgKey != null ? cfgKey : default`（仅 Missing/Undefined/Null 回落；0 保留；false/'' 保留后比较时 ToNumber；NaN 保留）。typed 层 `BurstCooldownConfig` 字段恒 f64 完整对象，由引擎归一后使用。
- 配置语义：`cfg` 在生产恒完整；`||` 回落（0→缺省）与 `!= null`（0 保留）在 Rust 侧用 `Option<f64>` 或专用 wrapper 表达，**不得**统一用 `Option::unwrap_or` 抹平差异。typed 配置可由 `BurstCooldownConfig::from_normalized(...)` 构造（引擎 L1108-1112 已做 `Number.isFinite(Number(x)) ? Number(x) : default`）；Value 入口按上段 JS 原式逐键。
- `ring` 行模型：`side` 生产恒 `'buy'|'sell'`；`w` 用 `Option<String>`（`None` = JS null；空串 `Some("")` 为 falsy 被排除）；`bnb` 用 `Option<f64>`（`None`/0 → `|| 0`；`NaN` 也按 `|| 0`? 注意 JS `NaN || 0` → 0，故用 `if x.is_nan() || x==0 {0} else {x}` 表达）。`build_burst_cooldown_view_value` 对 ring `Null`/`Undefined`/`Missing` 均按空；`ring` 非数组按 `!Array.isArray`（JS locate 返回 null；build 的 `(ring||[])` 对 truthy 非数组会尝试迭代可能抛错，fixture 不做此输入）。
- `crew_set` 插入序：`Vec<String>` + `HashSet<String>` 并行或 `IndexSet`；fixture 中 `$jsSet` 顺序锁定。**乱序用例** `burst_build_view_unordered_ring` 已录制为仅比较输出数值字段（`t0Ms/crewSize/crewBnb/w1Bnb/w2Bnb/w2SoFarBnb/lastAbs1Ms/lastAbs2Ms`），不输出 `crewSet`/`$jsSet`（`jsOnly.note` 记录乱序不保证插入序）；Rust fixture parity 对该例按实际 expected 键集合逐键比较（无 `crewSet` 键），不得额外要求集合顺序。

---

## 4. zigzag 摆动检测（`detectSwings` / FA `_detectSwingsOnArr`）→ `richer-core::swings`

> 范围：仅算法核心与两形状适配器。`buy-point-snapshot.js` 其余（`buildBuyPointSnapshot`/`computeBuyPointDerived`/`bpTEndOf`/`bpInWin`/`BP_*` 全量）归 M3/richer-analysis；FA 不 require 该模块其余部分。

### 4.1 两份 JS 实现与字段适配

| 项 | BP `detectSwings(rel, thrPct)`（`buy-point-snapshot.js` L151-183） | FA `_detectSwingsOnArr(arr, thrPct)`（`FourMemeFactorAggregator.js` L671-704） |
|---|---|---|
| 输入点 | `{dt, priceBnb, ...}`（可带额外字段） | `{ts, price, ...}`（`_relPriceTrend` 点，可带 `blk` 等） |
| 价格读取 | `t.priceBnb` / `runMax.priceBnb` | `t.price` / `runMax.price` |
| 时间字段写入 points/dt | `runMax.dt` / `runMin.dt` / `ext.dt` | `runMax.ts` / `runMin.ts` / `ext.ts` |
| 空输入守卫 | `if (rel.length < 2)`（`rel` null/undefined → 抛 TypeError） | `if (!arr || arr.length < 2)`（null/undefined → 返回空结构） |
| `<2` 返回 | `{points:[], legs:[], lastDir:null, ext:null}` | 同左（新对象） |
| 正常返回 `points` | `[{dt, price, kind}]`（`price` 数值，`kind:'high'|'low'`） | 同左（`dt` 取 `ts`） |
| 返回 `legs` | `[{fromDt, toDt, amplPct}]` | 同左 |
| 返回 `ext` | **原始极值点对象**（rel 元素引用，含 `priceBnb` 及原附加字段，如 `tag`/`blk`；重复 `(dt,priceBnb)` 时取**最后一次赋值给 ext 的元素**，见 `ext_index`） | **新归一对象** `{dt: ext.ts, priceBnb: ext.price}`（仅两键，丢弃附加字段；同样以 `ext_index` 回填） |
| `lastDir` | `<2` → null；否则 `dir` ∈ {0,1,-1} | 同左 |
| 阈值调用点 | `computeBuyPointDerived` 传 `BP_SWING_THRESHOLD_PCT = 20`（L70/L318） | `_trendSwingsOf` 传 `TREND_SWING_PCT = 5`（L137/L706-708）；`_flexFall` 传 `flexFallSwingPct`（有限正数）否则 **8**（L7558） |

- **Rust 单一算法核心**：输入抽象点 `(dt: f64, price: f64)`（或泛型保留用户附加字段用于 BP ext）；返回核心结果 `{points, legs, last_dir, ext_index: Option<usize>, ext: Option<(f64,f64)>}`（`ext_index` 见 §4.4，**必须**保留，不能只回传 `(dt,price)`）；再写薄适配器：
  - BP adapter：`ext = rel[ext_index]`（**原输入元素**，保留 `priceBnb` 与 `tag`/`blk` 等附加字段，按原键序/引用语义输出）；points/legs 同核心；
  - FA adapter：`ext = {dt: arr[ext_index].ts, priceBnb: arr[ext_index].price}`，points `dt` 取 `ts`。
  - **不要**在 Rust 复制两套计算逻辑；字段差异只留在适配层。

#### 4.1b FA `_detectSwingsOnArr` 录制入口（集成层约定，不改 JS 源码；QA F1）

- **事实**：`FourMemeFactorAggregator.js` L671 的 `_detectSwingsOnArr` 是**模块级私有 function**（非类原型方法、未在 `module.exports` 导出）；实测 `typeof new FourMemeFactorAggregator(...)._detectSwingsOnArr === 'undefined'`，也没有公共 API 直接暴露它。只经 `_trendSwingsOf`（L706）与 `_flexFall`（L7558）内部调用。因此 `record-core-fixtures.cjs` 的公共 require 无法直接录 FA adapter 形状。
- **已录制文件采用的可观测入口（权威约定）**：`scripts/rust-parity/record-core-shared-fixtures.cjs` 的 `loadWithInternalExports()`（L169-180）读取 `src/services/FourMemeFactorAggregator.js` **源码原文**，在**内存中**用 Node `Module._compile` 编译追加两行导出（不改磁盘源文件；`sourceSha256` 记录源码 hash）：
  ```js
  module.exports.__detectSwingsOnArr = _detectSwingsOnArr;
  module.exports.__TREND_SWING_PCT = TREND_SWING_PCT;
  ```
  随后 `FA_INTERNAL.__detectSwingsOnArr(c.arr, c.thrPct)` 执行真实源码函数产出 expected。已录制 `fa-pure-monitors.json` 头部的 `internalExports` 元数据记录：
  ```json
  "internalExports": {
    "src/services/FourMemeFactorAggregator.js": {
      "symbols": ["_detectSwingsOnArr", "TREND_SWING_PCT"],
      "method": "Node Module._compile 内存中编译源码原文 + 附加 module.exports 导出行；源文件未改动"
    }
  }
  ```
- **规范**：这是**集成层录制约定**，不是业务 API；不改 JS 源码、不在生产代码使用 `__` 导出。所有 `op:"_detectSwingsOnArr"` 用例（`swings_fa_adapter_9groups`、`swings_fa_adapter_ext_normalized`、`swings_flex_thr_8_and_callers` 的 `kind:"fa"` 分支）均由该入口录制；Rust 侧只依赖 `richer-core::swings` 的 FA adapter（映射 `ts/price → dt/priceBnb`），不需要复刻 JS 私有函数导出机制。若未来把 FA adapter 提为独立纯模块导出，录制器可改用公共导出并同步更新 `internalExports` 元数据（无行为变化）；当前基线以已录制 35 例/内存注入为准。`_test_uptrend_cognition_factors.cjs` E3 的 JS 源码锁（要求 FA require `buy-point-snapshot` 的 `detectSwings`）保留在 JS 回归，Rust 侧不要求对应源码断言。

### 4.2 核心算法逐行语义（L153-182 / L672-703 同序）

输入：`rel/arr` 长度 `>= 2`；`thrPct` number（调用方给 5/8/20；不做校验；字符串会隐式参与算术）。

伪代码（严格保留顺序/比较符）：

```text
points = []
dir = 0
ext = rel[0]; extIndex = 0
runMax = rel[0]; runMin = rel[0]
for i = 1 .. len-1:
  t = rel[i]; p = price(t)
  if dir === 0:
    if p >= price(runMax):
      runMax = t; ext = t; extIndex = i
    else if p <= price(runMin):
      runMin = t; ext = t; extIndex = i
    else:
      fromMax = (p / price(runMax) - 1) * 100
      fromMin = (p / price(runMin) - 1) * 100
      if fromMax <= -thrPct:
        points.push({dt: dt(runMax), price: price(runMax), kind: 'high'})
        dir = -1; ext = t; extIndex = i
      else if fromMin >= thrPct:
        points.push({dt: dt(runMin), price: price(runMin), kind: 'low'})
        dir = 1; ext = t; extIndex = i
  else if dir === 1:
    if p >= price(ext):
      ext = t; extIndex = i
    else if (p / price(ext) - 1) * 100 <= -thrPct:
      points.push({dt: dt(ext), price: price(ext), kind: 'high'})
      dir = -1; ext = t; extIndex = i
  else: // dir === -1
    if p <= price(ext):
      ext = t; extIndex = i
    else if (p / price(ext) - 1) * 100 >= thrPct:
      points.push({dt: dt(ext), price: price(ext), kind: 'low'})
      dir = 1; ext = t; extIndex = i

seq = points.map(p -> {dt: p.dt, price: p.price}) + [{dt: dt(ext), price: price(ext)}]
legs = []
for i = 1 .. seq.length-1:
  legs.push({
    fromDt: seq[i-1].dt,
    toDt: seq[i].dt,
    amplPct: +(((seq[i].price / seq[i-1].price) - 1) * 100).toFixed(2)
  })
return {points, legs, lastDir: dir, ext_index: extIndex, ext: adapterExt(rel, extIndex)}
```

关键语义与边界：

1. **dir=0 阶段（未定向）的双向追踪**：
   - `p >= runMax.price` → 更新 runMax=t、ext=t（**相等也算新 max，取较晚点**）；`else if p <= runMin.price` → 更新 runMin=t、ext=t（相等算新 min，取较晚点；注意 `else if` 链：当 `p >= runMax` 为真时不会检查 runMin）。
   - **只有 `runMin.price < p < runMax.price`（严格在区间内部）才计算 fromMax/fromMin**；若 p 是新高/新低则仅更新追踪极值，**不确认摆动点**。→ 纯单调涨/跌序列（如 `[100,101,102]` 或 `[100,100,100,94.9]`）永远确认不了首摆点，`lastDir` 恒 0，`points=[]`，`ext` 为最后一个更新点（`[100,101,102]` → ext=dt3 price102；`[100,100,100,94.9]` → runMin 逐次更新，ext=dt4 price94.9）。
   - **双阈值同时满足时峰确认优先**：先判 `fromMax <= -thrPct`（push high, dir=-1）；否则再判 `fromMin >= thrPct`（push low, dir=1）。例 `[100,90,94.5]`：runMin=90，t=94.5：fromMax=(94.5/100−1)×100=−5.5 ≤−5 **且** fromMin=+5 ≥5 → 先判 fromMax → 确认 **high**（runMax=dt1,100），`dir=-1`，`ext=t(94.5)`；**不**确认 low。
   - 确认峰/谷点使用被确认的极值（runMax/runMin）的 dt/price（不是 t）；随后 `ext=t`（当前点进入新段）。
2. **dir=1（上涨段）**：
   - `p >= ext.price` → 更新 ext=t（相等取较晚点；这段 ext 是当前段最高点候选）；
   - 否则 `(p/ext.price−1)×100 <= -thrPct` → 回撤达阈值：确认 `ext` 为 high 点，`dir=-1`，`ext=t`（当前点为新下跌段候选低点）。
   - 未达阈值：无动作（ext 不变；注意 p 低于 ext 但未达阈值时不更新 ext——ext 是段内最大值）。
3. **dir=-1（下跌段）**：
   - `p <= ext.price` → 更新 ext=t（相等取较晚点；段内最低候选）；
   - 否则 `(p/ext.price−1)×100 >= thrPct` → 反弹达阈值：确认 `ext` 为 low 点，`dir=1`，`ext=t`（当前点为新上涨段候选高点）。
4. **阈值比较边界**：所有比较均为 `<=` / `>=` / `>=` / `<=`（含端）；但计算采用 JS f64 原式 `(a/b - 1) * 100`，**不设 epsilon**。例 `[100,120,114]`：`(114/120−1)×100 = -5.000000000000004 <= -5` → 确认 high（legs ampl `-5`）；`[100,106,100.7]`：`100.7/106` 的 f64 结果使降幅为 `-4.999999999999989 > -5` → 不确认（lastDir 0）。fixture 必须用 Node 录制值，**Rust 不得自行加容差或改写算式顺序**（`p / prev - 1` 与 `(p - prev)/prev` 不等价于最低位；严格按 `(p/prev - 1) * 100`）。
5. **legs 构造**：`seq = confirmed points + 当前未完成段极值 ext`；相邻段（含最后未完成段到 ext）一条 leg：`fromDt=seq[i-1].dt`、`toDt=seq[i].dt`、`amplPct = +(((seq[i].price / seq[i-1].price) - 1) * 100).toFixed(2)`。
   - 若 `points` 为空 → `seq=[ext]` → `legs=[]`；
   - 若 `points` 非空 → `legs` 数 = `points.length`（含最后一段到 ext；即使 ext 与最后点时间/价格相同也产生一条 leg，值 0）。
   - `+x.toFixed(2)`：6 位→2 位十进制舍入再转 number；`-0.00` → JS `+(-1e-9).toFixed(2)` 得到 `-0`（`Object.is(-0,-0)`）；对拍编码可能要处理 `-0`（见 core-pure-modules §13.0.1；若数学上可能只在微幅负值出现，fixture 用正常值并注明）。`toFixed` 必须走 jsnum。
6. **`ext` 语义与 `ext_index`（QA F2 强制）**：未完成段当前极值候选，不是确认摆点；BP 传 BP 原对象（可带 extra 字段），FA 归一为 `{dt, priceBnb}`。`<2` 时 `ext=null`、`ext_index=null`、`lastDir=null`、`points=[]`、`legs=[]`（`lastDir` 用 null，不是 0）。
   - **`ext_index` 规则**：输入数组下标（0-based）恒跟踪「最后一次被赋给 `ext` 的元素」：初始 `ext=rel[0]` → `ext_index=0`；每次 `ext=t` 赋值（dir=0 新 max/新 min、确认峰/谷后 `ext=t`、dir=±1 更新极值或确认后 `ext=t`）→ `ext_index=i`；未更新时保持原下标。相等比较（`p >= price(runMax)` / `p <= price(runMin)` / `p >= price(ext)` / `p <= price(ext)`）命中时会把 `ext` 更新为当前 `t`，因此重复 `(dt,price)` 的多个输入**取最后一个满足相等更新的下标**（延迟点胜出），`ext_index` 唯一确定回填对象；不得仅凭 `(dt,price)` 在前向搜索/哈希取值（会错取第一个或同键附加字段错配）。
   - BP adapter：`ext = rel[ext_index]`（原对象引用语义；保留 `priceBnb`/`tag`/`blk` 等全部字段与输入键序）；FA adapter：`ext = {dt: arr[ext_index].ts, priceBnb: arr[ext_index].price}`（两键新对象，附加字段丢弃）。
   - **fixture 说明**：已录制 35 例中 `swings_bp_adapter_ext_raw` 覆盖附加字段保留（两例），但**尚未包含**「重复 `(dt,priceBnb)` 但附加字段不同」的 ext 回填反例；QA 要求追加（建议 id `swings_bp_adapter_ext_duplicate_index`，输入如 `rel=[{dt:1,priceBnb:100,tag:'a'},{dt:2,priceBnb:120},{dt:3,priceBnb:114,tag:'first'},{dt:4,priceBnb:114,tag:'second'}]` 期望 `ext_index` 取后、`ext.tag='second'`；确切输入/期望由录制器生成）。在该例入 fixture 前，Rust 单测 `swings_bp_adapter_ext_duplicate_index` 必须按上述索引规则自测；录制器追加后再纳入 parity。
7. **无输入校验/无异常处理**：价格 NaN/undefined/0 不做保护——`0` 除导致 Infinity/NaN 后比较为 false；BP `rel=null` 抛 TypeError（`rel.length`），FA `arr=null` 返回空结构。Rust typed 入口处理空 slice；Value 入口若需复刻 null 抛错可显式标非法输入。
8. **顺序前提**：输入序列假定按链上/时间顺序（`rel` 为 BP 可靠价序列，`arr` 为 FA `_relPriceTrend` 链序 OR `blkArr` 块归并后的 `{ts,price}` 序列）；函数内部**不排序**；dt 可不单调时算法仍按数组下标推进，输出顺序随输入。

### 4.3 Node 实测边界样例（fixture 逐字记录）

`detectSwings(rel, 5)`（`rel` 元素 `{dt, priceBnb}`）：

| 输入 `rel` | 期待输出（JSON） |
|---|---|
| `[]` 或单点 | `{"points":[],"legs":[],"lastDir":null,"ext":null}` |
| `[[1,100],[2,101],[3,102]]` | `{"points":[],"legs":[],"lastDir":0,"ext":{"dt":3,"priceBnb":102}}` |
| `[[1,100],[2,120],[3,114],[4,115]]` | `{"points":[{"dt":2,"price":120,"kind":"high"}],"legs":[{"fromDt":2,"toDt":3,"amplPct":-5}],"lastDir":-1,"ext":{"dt":3,"priceBnb":114}}` |
| `[[1,100],[2,90],[3,96],[4,97]]` | `{"points":[{"dt":2,"price":90,"kind":"low"}],"legs":[{"fromDt":2,"toDt":4,"amplPct":7.78}],"lastDir":1,"ext":{"dt":4,"priceBnb":97}}` |
| `[[1,100],[2,90],[3,94.5],[4,95]]`（双阈值→峰优先） | `{"points":[{"dt":1,"price":100,"kind":"high"}],"legs":[{"fromDt":1,"toDt":3,"amplPct":-5.5}],"lastDir":-1,"ext":{"dt":3,"priceBnb":94.5}}` |
| `[[1,100],[2,120],[3,114.01]]`（峰差 -4.99 未过，谷阈 +14.01 过） | `{"points":[{"dt":1,"price":100,"kind":"low"}],"legs":[{"fromDt":1,"toDt":3,"amplPct":14.01}],"lastDir":1,"ext":{"dt":3,"priceBnb":114.01}}` |
| `[[1,100],[2,100],[3,100],[4,94.9]]`（dir=0 新低更新不确认） | `{"points":[],"legs":[],"lastDir":0,"ext":{"dt":4,"priceBnb":94.9}}` |
| `[[1,100],[2,106],[3,100.7]]`（f64 边界，-4.999999999999989 未达 -5） | `{"points":[],"legs":[],"lastDir":0,"ext":{"dt":2,"priceBnb":106}}` |
| 同上 `thrPct=20`（`[[1,100],[2,120],[3,114]]`） | `{"points":[],"legs":[],"lastDir":0,"ext":{"dt":2,"priceBnb":120}}` |
| BP 带附加字段：`[{dt:1,priceBnb:100,tag:"x"},{dt:2,priceBnb:120,tag:"y"},{dt:3,priceBnb:114,tag:"z"}]` | `{"points":[{"dt":2,"price":120,"kind":"high"}],"legs":[{"fromDt":2,"toDt":3,"amplPct":-5}],"lastDir":-1,"ext":{"dt":3,"priceBnb":114,"tag":"z"}}`（ext 保留原对象字段） |
| FA 适配器等价：输入 `{ts:1,price:100},{ts:2,price:120},{ts:3,price:114}`（`thr=5`） | `points:[{dt:2,price:120,kind:'high'}]`、`legs:[{fromDt:2,toDt:3,amplPct:-5}]`、`lastDir:-1`、`ext:{dt:3,priceBnb:114}`（仅 `dt,priceBnb` 两键） |

FA 集成锚（测试已覆盖，规格供 T4c）：`test/_test_uptrend_cognition_factors.cjs` A 段（zigzag 状态机 A1/A2/A3；注意 A2 单调爬升 dir=0 不确认首摆点，early trend 分支由调用方处理）、D 段（下跌趋势两键镜像）、E7c（随机序列对拍）、E3 源码锁（`TREND_SWING_PCT=5`、require detectSwings、禁 Date.now）；`test/_test_buy_point_lib.cjs` L312-313（`detectSwings([],20)` / 单点 → 空结构 `lastDir=null`）。

### 4.4 Rust API 建议（`richer-core/src/swings.rs`）

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SwingKind { High, Low }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SwingPoint { pub dt: f64, pub price: f64, pub kind: SwingKind } // 字段输出键 dt/price/kind

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwingLeg { pub from_dt: f64, pub to_dt: f64, pub ampl_pct: f64 }

#[derive(Debug, Clone, PartialEq)]
pub struct SwingCoreResult { pub points: Vec<SwingPoint>, pub legs: Vec<SwingLeg>,
    pub last_dir: Option<i32>,                         // <2 → None；否则 Some(0|1|-1)
    pub ext_index: Option<usize>,                      // <2 → None；否则输入 points 数组下标（唯一回填来源）
    pub ext: Option<(f64, f64)> }                      // (dt, price) 便捷值；回填原对象必须用 ext_index

pub fn detect_swings_core(points: &[(f64, f64)], thr_pct: f64) -> SwingCoreResult;
```

- **`ext_index` 是强制字段（QA F2）**：核心必须输出 `ext_index`（输入下标，规则见 §4.2-6：初始 0；每次 `ext=t` 赋值更新为 `i`；相等比较更新取较晚元素）。`<2` 时 `ext_index=None`。仅凭 `ext: Option<(f64,f64)>` 无法在重复 `(dt,priceBnb)` 或带附加字段时回填原对象——`ext` 仅作便利校验，**适配层禁止用 `(dt,price)` 反查输入**。
- 适配层（可在同 crate 或上层）：
  - BP：`detect_swings_core` 输入 `(dt, priceBnb)`，输出 `points/legs/lastDir` 同上；`ext = rel[c_result.ext_index.unwrap()]`（原输入元素，保留 `priceBnb`+附加字段；`rel` 可带 `tag`/`blk` 等任意字段）；若输入为自定义结构，返回原索引指向的完整对象（不得重新构造丢字段）。
  - FA：输入 `(ts, price)`，输出 `ext = {dt: arr[ext_index].ts, priceBnb: arr[ext_index].price}`（仅两键，丢附加字段）；points `dt`/`price` 同核心。
  - 绑定验证：`swings_bp_adapter_ext_raw`（附加字段保留）与 `swings_fa_adapter_ext_normalized`（附加字段丢弃、ext 仅两键）已录；重复 `(dt,priceBnb)` 反例按 §4.2-6 待录/单测补齐。
- 数值：`ampl_pct = jsnum::number(jsnum::to_fixed(raw, 2))`，`raw = (seq[i].price / seq[i-1].price - 1.0) * 100.0`；不得用 `f64::round` 代替 `toFixed`；`last_dir: Option<i32>`（`None` only `<2`）。

---

## 5. `mm-shape-monitor.js` → `richer-core::mm_shape_monitor`

### 5.1 精确常量（L35-65、L100-111、Node 实测）

| 常量 | 值 | 冻结 |
|---|---|---|
| `MM_SHAPE_LOOSE_LINES` | `{"blockGapLe1Pct16":60,"tradesPerSecSinceLaunch":1,"actTotalBnb":0.29,"bundle2WalletBnbSharePct":40,"bundle2WalletBnbShareWinPct":40}` | `Object.freeze` |
| `MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT` | `70` | number |
| `MM_SHAPE_LOOSE_KEYS` | `["blockGapLe1Pct16","tradesPerSecSinceLaunch","actTotalBnb","bundle2WalletBnbSharePct","bundle2WalletBnbShareWinPct","currentVsLaunchPct"]` | `Object.freeze` |
| `MM_SHAPE_BROKEN_MIN_SEC` | `3` | number |
| `MM_SHAPE_EXEMPT_BUY_TYPES` | `["market_maker_rhythm_pit","market_maker_low_pit","market_maker_regular_pit","mm_early_confirm","mm_early_sellpoint_block","mm_early_sellpoint_famous","mm_early_sellpoint_peakcap","mm_early_sellpoint_effective_buy","mm_early_absorption_rebound","mm_early_sellpoint"]`（10 项，顺序固定） | `Object.freeze` |
| `MM_SHAPE_STRICT_LINES` | `{"blockGapLe1Pct16":75,"tradesPerSecSinceLaunch":1.25,"actTotalBnb":1,"bundle2WalletBnbSharePct":50,"bundle2WalletBnbShareWinPct":50}` | `Object.freeze` |
| `MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT` | `75` | number |
| `MM_SHAPE_STRICT_KEYS` | 同 `MM_SHAPE_LOOSE_KEYS`（独立冻结数组，6 键同序） | `Object.freeze` |

- 注意数值字面量 `1.0`/`1` 在 JS 同一值；Rust 用 `f64`（`1.0`/`75.0`）。
- `MM_SHAPE_EXEMPT_BUY_TYPES` 与 `MARKET_MAKER_BUY_TYPES`（13 项，见共享 spec §4）**不同步**：含旧 `market_maker_low_pit`，不含 `mm_early_organic_momentum`/`high_momentum_cool_turnover`/`market_maker_late_pit`/`mm_early_organic_absorption`（JS 注释 L27-28 声明两清单独立；`_test_mm_strong_shape_lost`/`_test_mm_shape_monitor` 只测部分成员；fixture 全表锁定）。
- `MM_SHAPE_BROKEN_MIN_SEC` 在 sell-gate-layer 用 `>=`（3.0 恰线豁免；测试 G5），本模块只导出不做 gate 判定。

### 5.2 三态判据：`isMmShapeAliveLoose(factors) -> true|false|null`（L74-84）

```text
if (!factors) return null            // null/undefined/0/-0/''/false/NaN → null；对象/数组/非空串/非零数/true 真值继续
for k of MM_SHAPE_LOOSE_KEYS:        // 固定 6 键顺序
  if !(typeof factors[k] === 'number' && Number.isFinite(factors[k])) return null
for k of Object.keys(MM_SHAPE_LOOSE_LINES):   // 5 键顺序（blockGapLe1Pct16, tradesPerSecSinceLaunch, actTotalBnb, bundle2WalletBnbSharePct, bundle2WalletBnbShareWinPct）
  if factors[k] < MM_SHAPE_LOOSE_LINES[k] return false
if factors.currentVsLaunchPct < 70 return false
return true
```

- **证据检查优先于阈值**：任一键缺失/null/undefined/NaN/±Infinity/非 number（字符串数字/布尔/对象）→ `null`，即使其它键已跌破线也返回 `null`（不是 false）。例 `{...ALIVE, blockGapLe1Pct16: 10, actTotalBnb: null}` → `null`。
- **factors 真值/非对象边界**：`!factors` 为真（null/undefined/0/-0/false/''/NaN）→ `null`；truthy 非对象（`1`、`'x'`、`true`、`[]`、非空对象缺键）在 JS 中属性读取均得 `undefined` → 6 键证据检查失败 → `null`（不抛错）。`factors` 可为完整/缺键/含 null/undefined/NaN/字符串/布尔/对象/数组等任意键值；已录制 `mm_shape_loose_evidence_precedence`（40 例）与 `mm_shape_strict_evidence_precedence`（26 例）逐项覆盖并**固化完整输入 `factors` 对象**（六键齐全的阈值表见 `mm_shape_loose_table`/`mm_shape_strict_table`；Rust parity 直接消费 fixture 的 `input.cases[].factors`，不得由测试代码自行补全/重造输入）。
- **阈值严格 `<`**：恰在线（60/1.0/0.29/40/40/70）→ **仍 alive(true)**；低于线 → false；`currentVsLaunchPct` 不设上界（100000 → true）；破发负值（`<70`）→ false。
- 不抛错；不修改入参。

`isMmShapeAliveStrict(factors)`（L118-128）：同构，用 `MM_SHAPE_STRICT_KEYS`（6 键同列表）、`MM_SHAPE_STRICT_LINES`（75/1.25/1.0/50/50）、floor=75。证据优先/precedence 与 loose 完全相同。两函数独立，互不影响。

Node 实测：

- loose（`ALIVE` 全为买入档值 80/1.5/2.5/60/60/80）→ true；
  - 逐键恰线 60 / 1.0 / 0.29 / 40 / 40 / 70 → true；
  - 逐键刚低于 59.99 / 0.99 / 0.28 / 39.99 / 39.99 / 69.99 → false；curVs=-50 → false；curVs=100000 → true；
  - 6 键任一 null/undefined/NaN → null；`factors=null` → null；`{}` → null；`{...ALIVE, blockGapLe1Pct16: 10, actTotalBnb: null}` → null。
- strict（`ALIVE`=85/1.5/2.5/60/60/80）→ true；
  - 逐键恰线 75 / 1.25 / 1.0 / 50 / 50 / 75 → true；
  - 逐键刚低 74.99 / 1.24 / 0.99 / 49.99 / 49.99 / 74.99 → false；curVs=-1 → false；curVs=100000 → true；
  - 任一 6 键 null/undefined/NaN → null；`factors=null` → null；
  - 同帧 `{gap16:65, tps:1.3, act:1.5, b2:55, b2win:55, curVs:78}` → loose **true**、strict **false**（测试 A20/A21）；
  - `{...ALIVE, actTotalBnb:"1"}` → strict null（字符串不被接受；Node 实测已确认）。

### 5.3 `isMmShapeExemptBuyType(pointTypeId) -> boolean`（L131-133）

- 实现：`MM_SHAPE_EXEMPT_BUY_TYPES.includes(pointTypeId)`（严格相等，无强转）。
- 10 项（按序，见 §5.1）：`market_maker_rhythm_pit`、`market_maker_low_pit`、`market_maker_regular_pit`、`mm_early_confirm`、`mm_early_sellpoint_block`、`mm_early_sellpoint_famous`、`mm_early_sellpoint_peakcap`、`mm_early_sellpoint_effective_buy`、`mm_early_absorption_rebound`、`mm_early_sellpoint`。
- 非成员 false：`market_maker_late_pit`、`mm_early_organic_momentum`、`high_momentum_cool_turnover`、`mm_early_organic_absorption`、`steady_trend_climb`、`normal`、`null`、`undefined`、`''`、数字/对象（no coercion；无 `String()`）。
- 测试锚：`_test_mm_shape_monitor.cjs` C1-C5（含 late_pit false、null/非做市 false）；注意 C 段未覆盖 `market_maker_low_pit` true、`mm_early_sellpoint_*` true 全部成员——fixture 全表补锁。

### 5.4 `isMmDownsideExitLeg(leg) -> boolean`（L135-154）

模块加载时构造两个正则：

```js
_MM_POSITIVE_TYPE_RE = new RegExp(
  `boughtByPointType\\s*==\\s*'(?:${MARKET_MAKER_BUY_TYPES.join('|')})'`);
_MM_LOSS_DRAWDOWN_RE = /\b(?:profitPercent|drawdownFromHighestSinceLastBuy)\s*<=?/;
```

实现：

```text
if leg == null return false
text = typeof leg.condition === 'string' ? leg.condition
     : (typeof leg.conditionText === 'string' ? leg.conditionText : null)
if (!text) return false
return _MM_POSITIVE_TYPE_RE.test(text) && _MM_LOSS_DRAWDOWN_RE.test(text)
```

语义细节：

- **文本来源优先级**：`leg.condition` 为字符串时**只**用它（即使不匹配也不回落 `conditionText`）；仅当 `condition` 不是字符串（例如 AST 对象/undefined/null）时用 `conditionText`（字符串）；两者都非字符串 → `null` → false；空串 `!text` → false。
- `_MM_POSITIVE_TYPE_RE`：
  - 用**当前** `MARKET_MAKER_BUY_TYPES`（13 项，共享 spec §4）在模块加载时 join `|`；不锚定整串（substring 匹配），无前导 `\b`；`boughtByPointType` 后 `\s*==\s*`（允许零或多空白含换行/tab），随后单引号+完整类型 id+闭合单引号；**只匹配 `==`**，不匹配 `!=`；匹配任一 13 类（含 `market_maker_late_pit`、`mm_early_organic_momentum`、`high_momentum_cool_turnover`、`mm_early_organic_absorption` 等即便不在 exempt 清单中的类型）。
  - 例：`boughtByPointType=='mm_early_confirm' AND profitPercent<=-5` → 匹配（紧凑写法）。
  - `boughtByPointType != 'market_maker_rhythm_pit' AND ...` → 不匹配（`!=` 排除臂）。
- `_MM_LOSS_DRAWDOWN_RE`：
  - `\b`（JS 无 `u` 标志时为 ASCII word boundary：`[A-Za-z0-9_]` 与非后者之间）；键名 `profitPercent` 或 `drawdownFromHighestSinceLastBuy` 之一；`\s*`；`<=?` 即 `<` 或 `<=`（`<` 后可选 `=`）；其后内容不限（不要求数值）。
  - 大小写敏感；`profitPercent >=` / `profitPercent >` / `profitPercent =` 不匹配；`profitPercent < 0`/`<= -20`/`<-5` 均匹配；`myprofitPercent <= 1`：`\b` 前是 `y`（word）与 `p`（word）之间无边界 → 不匹配。
- 已知 corpus 结果（测试 B1-B14，fixture 锁）：
  - true：`mmBreakdownExit` 主包条件（含 `(boughtByPointType == 'market_maker_rhythm_pit' OR ... ) AND currentVsLaunchPct < 70 AND profitPercent <= -10 ...`）；`mmShapeBreak` 主包条件（含 `... AND (marketCap >= 13.4 AND profitPercent <= -20) ...`）；`conditionText` 形态；`condition` AST 对象 + `conditionText` 字符串；历史 `dipBounceExit` 文本（`boughtByPointType == 'market_maker_late_pit' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)`；仅签名测试，该腿已撤出主包）；紧凑 `boughtByPointType=='mm_early_confirm' AND profitPercent<=-5`。
  - false：`null`、`{}`、空串；`profitLockExit`（无正向做市子句，只有 `drawdown...`）；`hardStopLoss`（`boughtByPointType != ...` 排除臂）；`spikeUpTrim`（`chg5Pct >= 30 AND profitPercent >= 20`，无正向做市/无 `<`）；`profitTakeProfit100`（`profitPercent > 100 ...`）；做市买入条件（无亏损/回撤子句）；下跌止损腿（`marketCap >= 6 AND fallLegSecAfterEntry >= 15 ...`，无正向做市子句）；做市票时间检测腿（`boughtByPointType == 'mm_early_confirm' AND realHoldDuration >= 60`，无亏损/回撤）；`condition` 字符串不匹配而 `conditionText` 匹配（优先级反例：已录制 `precedence_condition_string_wins_over_conditionText` → false、`condition_empty_string_no_fallback` → false、`condition_number_falls_back_to_conditionText` → true、`conditionText_number_not_string` → false）。
- **强制实现约束（QA F4，Lead 默认严格逐位复刻——不再只是「建议」）**：**禁止**直接使用 Rust 默认 `regex` crate 的 `\s`/`\b`（Unicode 语义）实现这两条正则。必须二选一：
  1. **手写 JS 等价 matcher**（推荐，零新依赖）：
     - JS `\s` 精确字符集（ECMAScript 无 `u`：WhiteSpace + LineTerminator）= `\t`(U+0009), `\n`(U+000A), `\v`(U+000B), `\f`(U+000C), `\r`(U+000D), space(U+0020), U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF。**不得**包含 Rust `char::is_whitespace` 额外接受的 U+0085（NEL）、U+180E、U+200B、U+001C–U+001F；不得漏掉 U+FEFF（与 Rust regex Unicode `\s` 两方向都不同）。
     - JS `\b`（无 `u`）为 **ASCII word boundary**：word 字符仅 `[A-Za-z0-9_]`；`\b` 成立 ⇔ 前/后字符恰有一个是 ASCII word 或串边界。因此 `é`、全角 `ｐ`、`-` 等非 ASCII word 字符视为非词字符；`_` 是词字符。
     - 正向正则匹配：按 `boughtByPointType` + `js_ws*` + `==` + `js_ws*` + `'` + 完整 type id + `'` 做子串搜索（无前导 `\b`；类型 id 精确字面量；仅 `==` 非 `!=`；单引号非双引号）。
     - loss/drawdown 正则匹配：在文本任意位置寻找（可选）ASCII word boundary，后接 `profitPercent` 或 `drawdownFromHighestSinceLastBuy`，再 `js_ws*`，再 `<` 可选跟 `=`；其后不限。即先判断 key 起始位置 `pos`：`pos == 0 || !is_ascii_word(text[pos-1])`，且 key 字面量完全匹配；然后跳过 JS 空白，匹配 `<`（可选 `=`）。不支持大小写不敏感；不支持 `>`/`=`/`!=`。
     - **新增做市类型防护**：当前 13 个 id 仅含 `[a-z_]` 无正则元字符；若未来新类型 id 含 `.`/`+`/`(` 等，JS `join('|')` 会按正则解释，迁移前须在 `market_maker_types` 侧加 escape 规则或改用等价的字面量 alternation（并在双方对拍）；本基线按原样 join。
  2. 若使用 `regex` crate：必须显式写出上述 ASCII/精确字符类构造（禁用默认 Unicode `\s`/`\b`），列依赖变更，并与 JS `RegExp.prototype.test` 在现有 corpus + 必测反例 + 随机 fuzz 上全等。
  - **必测反例（已录制于 `mm_downside_leg_signature_table`）**：
    - `boughtByPointType\t==\n'mm_early_confirm' AND\nprofitPercent\t<=\n-5` → **true**（tab/newline 属 JS `\s`）；
    - `boughtByPointType\u00a0==\u3000'mm_early_confirm' AND profitPercent\u2028<= -5`（NBSP + 表意空格 + 行分隔符）→ **true**；
    - `boughtByPointType\ufeff== 'mm_early_confirm' AND profitPercent <= -5`（U+FEFF）→ **true**；
    - `boughtByPointType\u000b== 'mm_early_confirm' AND profitPercent <= -5`（垂直制表）→ **true**；
    - `boughtByPointType\u0085== 'mm_early_confirm' AND profitPercent <= -5`（U+0085 不是 JS `\s`）→ **false**；
    - `boughtByPointType == 'mm_early_confirm' AND éprofitPercent <= -5` → **true**（`é` 非 ASCII word，边界成立；QA 点名等价例 `éprofitPercent <= 1` 亦为 true；Rust Unicode `\b` 会误判 false）；
    - `boughtByPointType == 'mm_early_confirm' AND profitPercent\u0085<= 1` → **false**（U+0085 非 JS `\s`；QA 点名例）；
    - `boughtByPointType == 'mm_early_confirm' AND profitPercent\ufeff<= 1` → **true**（U+FEFF 是 JS `\s`；QA 点名例）；
    - `boughtByPointType == 'mm_early_confirm' AND ｐrofitPercent <= -5`（全角 p 非字面 ASCII p）→ false；
    - `_profitPercent <= -5` → **false**（`_` ASCII word，无边界）；`-profitPercent <= -5` → **true**；`myprofitPercent <= -5`/`xprofitPercent <= -5` → **false**；
    - `profitPercent < -5`、`profitPercent<-5`、`drawdownFromHighestSinceLastBuy<=-10` → **true**；`profitPercent = -5`、`profitPercent > -5` → **false**；
    - 双引号类型 `boughtByPointType == "mm_early_confirm" ...` → false；带后缀引号内 `'mm_early_confirmX'` → false；非做市 `'normal'` → false；已移出 `'market_maker_low_pit'`/`'late_pit_shakeout_reclaim'` → false。
  - 录制 fixture 的 `mm_downside_leg_signature_table` 共 53 条用例已包含以上全部 corpus 与边界（见 §7.3）；Rust 单测除逐条 fixture 外，应对手写 matcher 与 JS `RegExp.prototype.test` 做随机文本差分 fuzz（含 Unicode 空白/非 ASCII 前缀/多类型/换行）。

### 5.5 下游消费者

- FA：
  - L98 import 两 alive 函数；`_noteMmShapeState(state, now, factors)` L6392-6404：`now` 非有限直接 return（不改状态）；`state._mmShapeLastEvalMs !== null && now < lastEval` 时 return（单调守卫：回退不推进不倒退）；`alive = isMmShapeAliveLoose(factors)`；`true` → `_mmShapeBrokenSinceMs=null`；`false` → 若 `null` 则锁存 `now`（持续破位保持起点）；`null`（证据不足）→ 清零（fail-closed 于豁免：不累计破位时长）；最后 `_mmShapeLastEvalMs = now`（同刻重复评估允许，最后一次生效）。
  - `_mmShapeBrokenSecAt(state, now)` L6407-6412：`since = _mmShapeBrokenSinceMs`；`since == null` → 0；`now` 非有限或 `now < since` → 0；否则 `parseFloat(((now - since)/1000).toFixed(1))`（1 位小数，`toFixed` jsnum）。
  - 严格版 `_noteMmShapeStrictState` / `_mmShapeBrokenStrictSecAt` L6420-6437 用 `isMmShapeAliveStrict` + 独立字段 `_mmShapeStrictBrokenSinceMs/_mmShapeStrictLastEvalMs`，与宽松状态机互不触碰（测试 B13/B14）。
  - 发射点 `_buildFactorMap` L12067-12077：`!_neededKeys` 时推进对应状态机；`factors.mmShapeBrokenSec` / `mmShapeBrokenStrictSec` 以 `now` 现算（无新 tick 也随 now 走）；`neededKeys` 子集路径只读不推进（测试 E5）。
- 卖门层（M3）：`sell-gate-layer.js` L115 import `MM_SHAPE_BROKEN_MIN_SEC, isMmShapeExemptBuyType, isMmDownsideExitLeg`；L348-350 `mmShapeBrokenLongExempt = isMmShapeExemptBuyType(boughtPType) && isNum(mmShapeBrokenSec) && mmShapeBrokenSec >= MM_SHAPE_BROKEN_MIN_SEC && isMmDownsideExitLeg(leg)`（只豁免 famous_hold 一门；阈值 3.0 含端；缺因子 fail-closed）；L589 另一处按类型/门使用同一谓词。此处不改卖门实现（M3 spec）。
- 测试锚：`_test_mm_shape_monitor.cjs` A1-A22（loose 真值表/缺证据/常量锁）、B1-B14（签名）、C1-C5（exempt 类型子集）、D1-D14（FA 状态机）、E1-E5（因子发射/子集只读）、F1-F5（案源帧 ZSHEEP 12:32:49→12:32:54=5.0s）、G1-G17（门层 famous 豁免）；`_test_mm_strong_shape_lost.cjs` A1-A24（strict 真值表/常量/六键同组）、B1-B14、C、D。

### 5.6 Rust API 建议（`richer-core/src/mm_shape_monitor.rs`，use crate::market_maker_types）

```rust
pub const MM_SHAPE_LOOSE_LINES: [(&str, f64); 5] = [...];
pub const MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT: f64 = 70.0;
pub const MM_SHAPE_LOOSE_KEYS: [&str; 6] = [...];
pub const MM_SHAPE_BROKEN_MIN_SEC: f64 = 3.0;
pub const MM_SHAPE_EXEMPT_BUY_TYPES: [&str; 10] = [...];
pub const MM_SHAPE_STRICT_LINES: [(&str, f64); 5] = [...];
pub const MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT: f64 = 75.0;
pub const MM_SHAPE_STRICT_KEYS: [&str; 6] = [...];

/// None = 证据不足（JS null）；Some(true)=alive；Some(false)=broken
pub fn is_mm_shape_alive_loose(factors: Option<&serde_json::Value>) -> Option<bool>;
pub fn is_mm_shape_alive_strict(factors: Option<&serde_json::Value>) -> Option<bool>;
/// 若 factors 为 typed map，可提供等价 Map<&str, f64> 入口；必须保留「任一键非 finite number → None（优先）」。
pub fn is_mm_shape_alive_loose_map(factors: Option<&std::collections::HashMap<String, f64>>) -> Option<bool>;

pub fn is_mm_shape_exempt_buy_type(point_type_id: Option<&str>) -> bool;
pub fn is_mm_downside_exit_leg(leg: Option<&serde_json::Value>) -> bool; // 或 typed LegInput{condition: Value, condition_text: Option<String>}
```

- `Value` 入口必须区分缺失/null/string/bool/number：`factors.get(k)` 缺键或非 `Value::Number`（且不能接受 `$jsNumber` 解码后的 NaN/Inf：`as_f64().filter(is_finite)`）→ None。
- `is_mm_downside_exit_leg` 文本取值必须 `condition` 先于 `conditionText` 且仅 `Value::String` 认可；空串 false。
- 正则实现：**必须**用 §5.4 手写 JS 等价 matcher（精确 `\s` 字符集 + ASCII `\b`；禁默认 Unicode regex 语义）；`isMmDownsideExitLeg` 的 `Value` 入口按 `condition` string 优先（空串不回退）→ `conditionText` string，二者皆非 string → false。接受内部 `_MM_POSITIVE_TYPE_RE`/`_MM_LOSS_DRAWDOWN_RE` 的静态/预编译 matcher（等价即可）。

---

## 6. `cheat-grade.js` 常量

本文件只需引用共享常量 `CHEAT_LEVEL_SCORES`（见 `fa-shared-constants.md` §6）：完整键值表 `grade/level/sbw/activity/dominance`，无 `abnormal`。本文件不再展开其余 `cheat-grade` 导出（M3/richer-analysis）。

---

## 7. fixture 清单（`rust/fixtures/core/fa-pure-monitors.json`，已录制 35 例）

**已录制文件**：`rust/fixtures/core/fa-pure-monitors.json`（**35 例**，`generatedBy=scripts/rust-parity/record-core-shared-fixtures.cjs`，`nodeVersion=v23.4.0`，`baselineCommit=093732b3`）；本 spec 与已录制文件逐例对齐。`jsModule` 为**数组**（与部分旧 fixture 单字符串不同；loader 须同时允许 string/`string[]`）；`internalExports` 记录 FA 私有符号的内存注入方式（见 §4.1b）。

```json
{
  "schemaVersion": 1,
  "file": "fa-pure-monitors.json",
  "module": "richer-core::fa_pure_monitors",
  "jsModule": [
    "src/trading-engine/core/burst-cooldown-exit.js",
    "src/market-analysis/buy-point-snapshot.js (detectSwings only)",
    "src/services/FourMemeFactorAggregator.js (_detectSwingsOnArr adapter)",
    "src/market-analysis/mm-shape-monitor.js"
  ],
  "baselineCommit": "093732b3",
  "nodeVersion": "v23.4.0",
  "generatedBy": "scripts/rust-parity/record-core-shared-fixtures.cjs",
  "sourceSha256": { /* burst/buy-point-snapshot/FourMemeFactorAggregator/mm-shape-monitor/market-maker-types 的 sha256 */ },
  "internalExports": {
    "src/services/FourMemeFactorAggregator.js": {
      "symbols": ["_detectSwingsOnArr", "TREND_SWING_PCT"],
      "method": "Node Module._compile 内存中编译源码原文 + 附加 module.exports 导出行；源文件未改动"
    }
  },
  "fixtures": [ /* 下列 35 例 */ ]
}
```

编码规则同 `core-pure-modules.md` §13.0.1；真值表 `input:{cases:[{name,...}]}` → `expected:{results:[{name,result}]}`；单调用/单构造 `input:{...}` → `expected:{...}`；`burst_tiebreak_0x4509_view_eval` 类 `input:{ring,arm,cfg,nowMs}` → `expected:{view,evaluate}`；`jsOnly` 字段记录 JS 侧事实（冻结/插入序注记/私有函数说明/null 抛错标记）。**fixture harness 的 `op` 语义**：`locateBurstCrew` → `locate_burst_crew_value`（typed 亦可，ring null/undefined 均 None）；`buildBurstCooldownView` → `build_burst_cooldown_view_value`；`evaluateBurstCooldown` → `evaluate_burst_cooldown_value`（所有 view/cfg 用例均走 Value 层；见 §3.6）；`detectSwings` → BP `detect_swings`（含 `$jsThrow` 用例）；`_detectSwingsOnArr` → FA adapter（录制时经 `FA_INTERNAL.__detectSwingsOnArr` 真实源码计算；Rust 侧由 `richer-core::swings` FA adapter 执行 `ts/price→dt/priceBnb` 映射）；`isMmShapeAliveLoose/Strict`、`isMmShapeExemptBuyType`、`isMmDownsideExitLeg` → §5 函数；常量 op 读对应 const。

### 7.1 burst-cooldown-exit（14 例）

| # | fixture id | 已录制输入/用例与期望锚 |
|---:|---|---|
| 1 | `burst_locate_crew_empty_and_bounds` | 12 例 batch：`ring_null`/`ring_undefined`/`ring_empty`→null；`only_before_lo_60001`→null；`only_at_lo_60000`→crew `a`、win=1699999940000、crewBnb 0.1；`lo_60001_and_hi_5000`→仅 b；`lo_60001_and_after_hi_5001`→null；`only_at_hi_5000`→a；`only_after_hi_5001`→null；`lo_and_hi_tie_later_end`→b；`window_exact_5000_inclusive`→crew `{a,b}`、win 1699999980000..1699999985000、crewBnb 0.6；`window_exact_5001_excluded`→crew `{b,c}`、win 1700000005001..同、crewBnb 0.6 |
| 2 | `burst_locate_crew_basic_577c` | 3 例：`577c_wave_tail_member`→`$jsSet:["w_c1","w_c2","w_b1","w_b2","w_b3","w_b4","w_top"]`、win 1699999999000..1700000004000、**crewBnb=0.9134**（不含 w_first；w_late 不在 crew）；`583a_mid_fire_wave`→`$jsSet:["w_p1","w_p2","w_p3","w_p4"]`、win 1699999998000..1700000002000、**crewBnb=1.57**；`fire_plus_1s_single_row`→`$jsSet:["w_a"]`、win 1700000001000..同、**crewBnb=0.01** |
| 3 | `burst_locate_crew_tiebreak_0x4509` | 事故现场：`crewSet={w_c1,w_c2,w_c3,w_c4}`（不含 w_old1/old2）、win 1699999999000..1700000000000、**crewBnb=0.41589999999999994**（JS 逐位值；容差 1e-9）；旧簇 `t-47s/-42s/-38s` + 真波 `t-1s/t0` |
| 4 | `burst_tiebreak_0x4509_view_eval` | 同 ring；view `{t0Ms:1700000000000,crewSize:4,crewBnb:0.4159,w1Bnb:0,w2Bnb:0,w2SoFarBnb:0,lastAbs1Ms:null,lastAbs2Ms:null}`；evaluate t0+15000 → `sell/w1`、reason 逐字、info `{batch:"w1",w1Bnb:0,w2Bnb:0,crewSize:4,elapsedSec:15}` |
| 5 | `burst_locate_crew_tiebreak_buy_power` | n 平（4 vs 4），旧窗买力 0.5 > 贴 fire 窗 0.296 → `crewSet={w_a,w_b}`、win 1699999960000..1699999964000、crewBnb 0.5 |
| 6 | `burst_locate_crew_tiebreak_later_end` | n/买力全平（0.4 vs 0.4）→ 更晚窗胜：`crewSet={w_y1,w_y2}`、win 1699999999000..1700000000000、crewBnb 0.4 |
| 7 | `burst_locate_crew_sell_cluster` | 前卖簇 n=4/买力 0 vs 后买簇 n=4/买力 0.6 → 买簇胜：`crewSet={w_b1..w_b4}`、win 1699999999000..1700000000000、crewBnb 0.6 |
| 8 | `burst_build_view_buckets_exclusions` | 单例 `input:{ring,arm,cfg}` → `{t0Ms:1700000000000,crewSize:2,crewBnb:0.95,w1Bnb:0.18,w2Bnb:0.07,w2SoFarBnb:0.07,lastAbs1Ms:1700000012000,lastAbs2Ms:1700000020000}`（`crewSet` 含 crew_a+own_me，null wallet 不计金额但计入窗行数） |
| 9 | `burst_build_view_boundaries_and_rounding` | 8 例：`composite_spec`→crewSize 2/crewBnb 0.51/w1 0.1/w2 0.5/lastAbs 14999/29999；`window_boundaries_t0_c1_c2`→crewSize 3/crewBnb 0.3/w1 0.01/w2 0.025/lastAbs1 t0/lastAbs2 t0+29999（t0 入 w1、t0+15s 入 w2、t0+30s 出界）；`rounding_01_plus_02`→w1 0.3；`rounding_0.12345`→0.1235；`rounding_0.00005`→0.0001；`rounding_0.00015`→0.0001；`rounding_1e-7`→0；`rounding_0.000049`→0（crewSize 0 等） |
| 10 | `burst_build_view_falsy_cfg_and_null_ring` | 8 例：`cfg_check1sec_zero_check2sec_zero_fallback`→秒 0 回落 15/30、w1 0.1/w2 0.2/lastAbs 10s/20s；`ring_null`/`ring_undefined`→全零视图（lastAbs null）；`ownWallets_missing`/`ownWallets_explicit_empty`/`ownWallets_null`→同结果（w1 0.1/lastAbs1 t0+6s）；`zero_absolute_ms_lastabs_quirk`/`negative_absolute_ms_lastabs_quirk`→ms<=0 不设 lastAbs（按 `(lastAbs||0)` quirk） |
| 11 | `burst_build_view_unordered_ring` | 2 例 `ordered`/`shuffled`（行序打乱）：结果均 `{t0Ms,crewSize:1,crewBnb:0.5,w1Bnb:0.1,w2Bnb:0.2,w2SoFarBnb:0.2,lastAbs1Ms:1700000005000,lastAbs2Ms:1700000016000}`；`jsOnly.note` 声明 locate 不排序、crew 单位钱包未断言集合插入序。**该例无 `crewSet` 输出键**，Rust parity 只比实际 expected 键，不额外比较集合顺序 |
| 12 | `burst_eval_gate_order_boundaries` | 16 例：`elapsed_14000_null`→null；`w1_exact_x1_immune_15000`→null；`w1_just_below_0999_sell_w1`→sell/w1(elapsedSec 15)；`w1_priority_over_w2_25s`/`w1_priority_over_w2_final_30s`→均优先 sell/w1；`w1_late_scan_20s`→sell/w1；`583a_w1_zero_w2_zero_15000`→sell/w1；`w2_final_0499_30000`→sell/w2-final；`release_exact_x2_005_30000`/`release_c97a_30000`→release；`w1_above_no_action_at_15000`→null；`view_empty_object`/`view_null`→null；`elapsedsec_round_15499/15500/15600`→elapsedSec 15/16/16（jsnum round） |
| 13 | `burst_eval_fast_line` | 9 例：`fast_23s_lastAbs_null_distinct_w2SoFar`→w2-fast，info.w2Bnb=w2SoFar=0.01（view.w2Bnb=0.02 不同，锁键）；`fast_lastAbs_diff_exact_8000`→w2-fast；`fast_lastAbs_diff_7999_no_action`→null；`fast_elapsed_22000_not_yet`→null；`fast_c97a_amount_gate_098`→null；`fast_lastAbs2_key_missing`→null；`fast_lastAbs2_explicit_undefined`→null；`fast_w2SoFar_exact_x2_005_no_action`→null；`w2_final_uses_w2Bnb_not_w2SoFar`→w2-final info.w2Bnb=0.02（非 w2SoFar 0.01） |
| 14 | `burst_eval_reason_info_exact_and_release` | 21 例：`exact_w1_577c`/`exact_w2_final_583a`/`exact_w2_fast`/`exact_release_c97a` 完整 JSON（reason 文案/键序/release 仅 action+reason）；`falsy_view_null/undefined/false/zero/empty_string`→null；`view_empty_object`→null；`cfg_seconds_zero_fallback_14000_null`、`cfg_thresholds_zero_and_seconds_zero_release_30000`、`cfg_check1sec_zero_fallback_14000_null`、`cfg_x1_zero_keeps_zero_15000_null`、`cfg_x1_null_uses_default`、`cfg_x1_missing_uses_default`、`cfg_x1_005_with_check1sec_zero`、`cfg_confirm_sec_zero_fallback_16000_null`、`cfg_x2_zero_keeps_zero_release`、`cfg_x2_null_uses_default_sell_w2_final`、`w1_sell_25s_priority_info_w2` 逐项锁 `||` vs `!= null` 差异 |

### 7.2 swings（12 例）

| # | fixture id | 已录制输入/用例与期望锚 |
|---:|---|---|
| 15 | `swings_lt2_empty` | 4 例：`empty_thr5`/`single_thr5`/`empty_thr20`/`single_thr20` → `{points:[],legs:[],lastDir:null,ext:null}` |
| 16 | `swings_dir0_tracking_no_confirm` | 4 例：`monotonic_rise`→ext dt3 102 lastDir 0；`monotonic_fall`→ext dt3 98；`equal_two_points_take_later`→ext 为第 2 点（dt2 100）；`flat_then_new_low`→ext dt4 94.9（新低更新不确认） |
| 17 | `swings_peak_and_valley_confirm` | `peak_eq`：`[[1,100],[2,120],[3,114],[4,115]]` → points high dt2/price120、legs `[{2,3,-5}]`、lastDir -1、ext `{dt:3,priceBnb:114}`；`valley_ok` → low dt2/90、legs `[{2,4,7.78}]`、lastDir 1、ext `{dt:4,priceBnb:97}` |
| 18 | `swings_peak_priority_both_threshold` | `[[1,100],[2,90],[3,94.5],[4,95]]` thr5 → high dt1 (100)（-5.5 先判）非 low；legs `[{1,3,-5.5}]`、lastDir -1、ext `{dt:3,priceBnb:94.5}` |
| 19 | `swings_peak_just_below_then_valley` | `[[1,100],[2,120],[3,114.01]]` thr5 → low dt1 (100)、legs `[{1,3,14.01}]`、lastDir 1、ext `{dt:3,priceBnb:114.01}` |
| 20 | `swings_f64_threshold_no_epsilon` | `f64_100_106_100_7_thr5`→points[] lastDir 0 ext dt2/106（-4.999999999999989 未触 -5）；`thr20_100_120_114`→points[] lastDir 0 ext dt2/120；`thr5_100_120_114`→high dt2/120、legs `[{2,3,-5}]`、lastDir -1、ext dt3/114 |
| 21 | `swings_legs_tofixed2` | 2 例多点往返：`round_trip_a`→points high dt3(130)/low dt5(110)/high dt7(125)，legs ampl `-15.38/13.64/-6`，lastDir -1、ext dt8/117.5；`round_trip_b`→5 points、5 legs `-11.2/19.82/-9.7/18.23/-8.45`、lastDir -1、ext dt7/13 |
| 22 | `swings_bp_adapter_ext_raw` | `extra_fields_preserved_on_ext`→ext `{dt:3,priceBnb:114,tag:"z",blk:12}`（保留附加字段）；`extra_fields_valley_last_point`→ext `{dt:4,priceBnb:97,tag:"d",blk:4}`；points 用 `price` 数值。**待补 QA F2 反例**：重复 `(dt,priceBnb)` 不同附加字段（见 §4.2-6；已录制 35 例尚未含，录制器追加前由 Rust 单测先锁 `ext_index` 规则） |
| 23 | `swings_bp_null_throws` | `jsOnly:true`；`input:{rel:null,thrPct:5}`；`expected:{"$jsThrow":{"name":"TypeError","message":"Cannot read properties of null (reading 'length')"}}` |
| 24 | `swings_fa_adapter_9groups` | `op:"_detectSwingsOnArr"`（内部注入入口见 §4.1b）；15 例：`fa_lt2_null/undefined/empty/single`→空结构；`fa_dir0_monotonic_rise`→ext dt3/102；`fa_dir0_low_updates_equal`→ext dt4/94.9；`fa_peak_confirm`→high dt2/legs -5/ext dt3/114；`fa_valley_confirm`→low dt2/legs 7.78/ext dt4/97；`fa_peak_priority_both_threshold`→high dt1/legs -5.5；`fa_peak_just_below_then_valley`→low dt1/legs 14.01；`fa_f64_100_106_100_7_thr5`→points[] lastDir 0；`fa_thr20_100_120_114`→points[] lastDir 0；`fa_thr5_100_120_114`→high/legs -5；`fa_legs_tofixed2_round_trip_a/b`→同 §4.3 多段 |
| 25 | `swings_fa_adapter_ext_normalized` | 2 例：`extra_fields_dropped_from_ext`→points high dt2/legs -5/lastDir -1、ext `{dt:3,priceBnb:114}`（仅两键，丢 tag/blk）；`valley_ext_normalized`→low dt2/legs 7.78/ext `{dt:4,priceBnb:97}` |
| 26 | `swings_flex_thr_8_and_callers` | `expected.constants={BP_SWING_THRESHOLD_PCT:20,TREND_SWING_PCT:5,factorParams_flexFallSwingPct_default:8}`；5 例：同一 `[100,90,96]` thr5 → low dt2/legs 6.67/lastDir 1/ext dt3 96（fa 与 bp 各一）；thr8 与 thr20（fa/bp）→points[] lastDir 0 ext dt2 90 |

### 7.3 mm-shape-monitor（9 例）

| # | fixture id | 已录制输入/用例与期望锚 |
|---:|---|---|
| 27 | `mm_shape_constants_exact` | 全部常量值与键序（见 §5.1）：`LOOSE_LINES`/`LOOSE_KEYS`/`LOOSE_FLOOR=70`/`BROKEN_MIN_SEC=3`/`EXEMPT_BUY_TYPES` 10 项/`STRICT_LINES`/`STRICT_FLOOR=75`/`STRICT_KEYS`；`strictKeysEqualsLooseKeysContent=true`；`jsOnly` 记各 frozen=true、`STRICT_KEYS_sameRefAsLOOSE_KEYS=false` |
| 28 | `mm_shape_loose_table` | 18 例：`alive_high`/`all_exact_lines`/`curVs_exact_70_alive`/逐键 exact line（60,1.0,0.29,40,40,70）→true；逐键 just below（59.99/0.99/0.28/39.99/39.99/69.99）→false；curVs 100000→true；curVs -50/-1e9/0→false |
| 29 | `mm_shape_loose_evidence_precedence` | 40 例：6 键各自 null / `$jsUndefined` / NaN → null；`Infinity`/`-Infinity`/字符串数字/布尔/对象/数组作用于 key → null；`factors`=null/undefined/0/false/''/NaN/{} /[]→null；`evidence_precedence_break_plus_null`（blockGap 10 + actTotalBnb null）→null；缺 key →null。全部结果 null |
| 30 | `mm_shape_strict_table` | 16 例：`alive_high`/`all_exact_lines`/`curVs_exact_75_alive`/逐键 exact（75,1.25,1.0,50,50,75）→true；just below（74.99/1.24/0.99/49.99/49.99/74.99）→false；curVs 100000→true，-1→false |
| 31 | `mm_shape_strict_evidence_precedence` | 26 例：6 键 null/undefined/NaN；字符串 `1`/`75`、Infinity；factors null/undefined/{}；`evidence_precedence_break_plus_null`→null；缺 actTotalBnb→null。全部 null |
| 32 | `mm_shape_loose_vs_strict_same_frame` | 3 例：`frame_loose_true_strict_false`→`{loose:true,strict:false}`；`frame_both_alive_high`→`{true,true}`；`frame_both_broken_low`→`{false,false}` |
| 33 | `mm_shape_exempt_types_table` | 25 例：10 个 exempt 成员（rhythm/low_pit/regular/early_confirm/sellpoint_block/sellpoint_famous/sellpoint_peakcap/sellpoint_effective_buy/absorption_rebound/sellpoint）→true；`mm_early_organic_momentum`/`high_momentum_cool_turnover`/`market_maker_late_pit`/`mm_early_organic_absorption`/`late_pit_shakeout_reclaim`/`steady_trend_climb`/`normal`/''/null/undefined/数字/布尔/对象/尾空格/大写→false |
| 34 | `mm_downside_leg_signature_table` | 53 例：B1-B14 主包/corpus 全量；优先级（`precedence_condition_string_wins_over_conditionText` false、`condition_number_falls_back_to_conditionText` true、`condition_empty_string_no_fallback` false、`conditionText_number_not_string` false）；空白（tab/newline/NBSP/表意空格/行分隔符/U+FEFF/U+000B 均 true；**`whitespace_u0085_not_js_space` false**）；边界（`myprofitPercent` false、`_profitPrefix` false、`-profitPrefix` true、**`éprofitPrefix` true**、全角 p false、`xprofitPrefix` false）；运算符（`<`/`<`无空格/`drawdown<=` true；`=`/`>` false）；类型（双引号/引号内后缀/非做市 false；13 类全 true；已移出 low_pit/late_pit_shakeout_reclaim false） |
| 35 | `mm_shape_broken_min_sec` | `expected:{MM_SHAPE_BROKEN_MIN_SEC:3,gteBoundary:[{name:"2.9",value:2.9,result:false},{name:"3.0",value:3,result:true},{name:"3.1",value:3.1,result:true}]}`；仅参考门层 `>=` 边界，函数实现归 M3 sell-gate-layer |

---

## 8. 验收测试清单

### 8.1 Rust 单元测试（建议名，crate `richer-core`）

- `burst_cooldown_exit`：`burst_locate_crew_empty_and_bounds`、`burst_locate_crew_sliding_window_and_tiebreak`（n→buyBnb→endMs 四夹具）、`burst_build_view_exclusions_and_buckets`（含 crewBnb=0.95）、`burst_build_view_boundaries_and_tofixed4`（jsnum）、`burst_build_view_falsy_cfg_fallback`、`burst_eval_gate_order_and_reasons`、`burst_eval_fast_boundaries`、`burst_eval_cfg_zero_vs_null_semantics`、`burst_value_adapter_falsy_view_and_partial_cfg`（Value 层：`{}`/falsy/缺 `lastAbs2Ms`/显式 undefined/缺键 cfg）、`burst_cd_info_serde_keys`（`batch,w1Bnb,w2Bnb,crewSize,elapsedSec` 逐键 + 两个 w2Bnb 源差异）、`burst_fixture_parity`
- `swings`：`swings_lt2_and_null_guards`、`swings_dir0_tracking_and_confirm_priority`、`swings_dir1_dirneg1_transitions`、`swings_threshold_f64_no_epsilon`、`swings_legs_tofixed2`、`swings_bp_adapter_shape`、`swings_fa_adapter_shape`、`swings_bp_adapter_ext_index_rule`（含重复 `(dt,priceBnb)` 不同附加字段取最后赋值下标；**待补录制 case `swings_bp_adapter_ext_duplicate_index`**，录制前单测自锁）、`swings_detect_swings_null_throws_message`（逐字 `Cannot read properties of null (reading 'length')`）、`swings_fixture_parity`
- `mm_shape_monitor`：`mm_shape_constants_exact`、`is_mm_shape_alive_loose_truth_table`、`is_mm_shape_alive_strict_truth_table`、`mm_shape_evidence_priority_null`、`mm_shape_falsy_and_nonobject_factors`、`is_mm_shape_exempt_buy_type_table`、`is_mm_downside_exit_leg_signature_table`、`mm_regex_js_equivalent_counterexamples`（强制：`éprofitPercent <= 1` true、`profitPercent\u0085<= 1` false、`profitPercent\ufeff<= 1` true、NBSP/tab/newline true、U+0085 false、全角 p false、`_` 前缀 false 等）、`mm_regex_diff_fuzz_vs_js`（**强制**：手写 matcher vs JS `RegExp.prototype.test` 随机文本差分 fuzz，含 Unicode 空白/非 ASCII 前缀/多类型/换行）、`mm_shape_fixture_parity`
- 所有 `*_fixture_parity` 读 `rust/fixtures/core/fa-pure-monitors.json`（35 例），按 `core-pure-modules.md` §13.0.4 比较器契约执行；Value 适配入口是 `evaluateBurstCooldown`/`buildBurstCooldownView` 等 op 的验收入口。

### 8.2 JS 侧对拍锚（回归时必须确认未变）

```bash
node test/_test_burst_cooldown_exit.cjs          # pure 段 1~3 + T199c + FA 集成/源码锁（4/5 段 M2/M5）
node test/_test_uptrend_cognition_factors.cjs    # FA zigzag 调用/趋势认知（依赖 swings）
node test/_test_buy_point_lib.cjs                # detectSwings <2 边界（M3 BP 全量另测）
node test/_test_mm_shape_monitor.cjs             # A/B/C + D~G FA/门层
node test/_test_mm_strong_shape_lost.cjs         # strict A + FA 严格状态机（B/C/D）
```

### 8.3 inactive pointType / 门臂临时开启对拍

- 本 spec 的纯监测/算法模块本身不定义 pointType/门臂；但下游强制关联：
  - `isMmShapeExemptBuyType` 清单含 `market_maker_low_pit`（注册表 `active:false` 留档）——迁移后仍须 **true**（JS 源码现状），不得因 inactive 删除；对拍时如临时开启 `market_maker_low_pit` 类型，门层 `mm_shape_broken` 豁免按本函数全清单生效。同时 `MM_SHAPE_EXEMPT_BUY_TYPES` 不含新类型 `mm_early_organic_momentum`/`high_momentum_cool_turnover`/`mm_early_organic_absorption`——对拍这些类型时不得误享 T390 豁免（待用户裁定若需扩展才改）。
  - `mmShapeBrokenSec`/`mmShapeBrokenStrictSec` 为 FA 因子键（`pointtype-arm-matrix.json` 已登记）：FA 切片须发射数值 0（无破位/证据不足）与正秒数；`isMmShapeAlive*` 覆盖 6 键三态全边界（含 `currentVsLaunchPct` null/缺证据 → null 不累计）。
  - `burst-cooldown-exit` 为引擎机制（卖动作 bypass 全清），非 pointType；arm 资格依赖门链 `sbw==1`（T189b，引擎层，源码锁在 `_test_burst_cooldown_exit.cjs` 第 4 段），纯函数层无 pointType 耦合。
  - `detectSwings` 为 BP/FA 共用算法；M3 BP 的 `detectSwings` 对拍须覆盖阈值 20 与附加字段 ext 形状。

### 8.4 台账/归属同步（需 Lead/PM 操作，本 spec 不改 JSON）

- `crate-dependency-adjudication.md` §3.2 #5：`burst-cooldown-exit` 从 `richer-analysis/M3` → `richer-core/M1`；§2 #9 `detectSwings` → `richer-core::swings`（其余 buy-point-snapshot → richer-analysis M3）；§2 #13 `mm-shape-monitor` → `richer-core`；§2 #4 `CHEAT_LEVEL_SCORES` → `richer-core`（其余 cheat-grade → richer-analysis M3）。`test-matrix.json` 当前对 `_test_burst_cooldown_exit.cjs`/`_test_mm_shape_monitor.cjs`/`_test_mm_strong_shape_lost.cjs` 标 `suggestedCrate=richer-analysis/pending-triage`，需同步为 `richer-core`（部分测试含 M2/M5 引擎段，按段切分/映射说明）。
- `ledger.json` `core.pure-modules` 扩列（`burst_cooldown_exit`/`swings`/`mm_shape_monitor`/`fa-shared-constants` 族）由 Lead 同步；本 spec 只读不改。

---

## 9. 已落定裁定（原 OPEN-QUESTIONS 按 Lead 默认严格逐位复刻 JS 关闭）

> 依据：`crate-dependency-adjudication.md` §0（逐位复刻 JS、不自行修语义）与 QA 预审 `qa-m1-spec-review-core-leaves.md` 建议；以下均为**确定约束**，无未决行为分歧。

1. **`locateBurstCrew` 对乱序 ring 的假设**：保持 JS 原样——**不排序**，滑动窗假设 `rows` 按 `ms` 非递减；fixture `burst_build_view_unordered_ring` 只对单钱包 crew 的 build view 数值字段录 expected（无 `crewSet` 输出键），不引入排序后集合的额外协议。若未来生产需要乱序 locate，须先改 JS 并同步 spec（当前不改语义）。
2. **`buildBurstCooldownView` 的 `lastAbs` 对 `ms<=0` 不设置**：保持 `(lastAbs1Ms || 0)` quirk；已录制 `zero_absolute_ms_lastabs_quirk` / `negative_absolute_ms_lastabs_quirk` 两例锁定，不要求修复。
3. **`MM_SHAPE_EXEMPT_BUY_TYPES` 含 `market_maker_low_pit`**：按源码锁 10 项，`isMmShapeExemptBuyType('market_maker_low_pit')===true`；4 个新做市类型（organic_momentum/high_momentum_cool_turnover/late_pit/organic_absorption）不在清单 → false；不跨清单合并。已录制 `mm_shape_exempt_types_table` 25 例覆盖。
4. **`isMmDownsideExitLeg` 正则语义**：**强制**手写 JS 等价 matcher（§5.4 精确 JS WhiteSpace+LineTerminator 字符集 + ASCII word boundary `[A-Za-z0-9_]`）；禁止直接使用 Rust 默认 `regex` 的 Unicode `\s`/`\b`。必测反例（`éprofitPercent <= 1` true、`profitPercent\u0085<= 1` false、`profitPercent\ufeff<= 1` true、NBSP/tab/newline true、U+0085 false、全角 p false、`_` 前缀 false）已录 53 例 `mm_downside_leg_signature_table` 并纳入强制差分 fuzz。若引入 `regex` crate 只能显式构建等价字符类且须列依赖审批+fuzz；不登记近似 divergence。
5. **`detectSwings` ext 回填（QA F2）**：核心 `SwingCoreResult` 必须含 `ext_index: Option<usize>`（§4.4，按下标唯一回填；相等更新取较晚元素）；BP adapter 取 `rel[ext_index]` 原对象（保留附加字段），FA adapter 生成 `{dt, priceBnb}` 两键归一对象；仅靠 `(dt,price)` 反查被禁止。已录 `swings_bp_adapter_ext_raw`/`swings_fa_adapter_ext_normalized`；重复 `(dt,priceBnb)` 不同附加字段反例 `swings_bp_adapter_ext_duplicate_index` 为 QA F2 必补项——当前 35 例尚未含，录制器追加前 Rust 单测按索引规则自锁（无行为歧义）。
6. **FA `_detectSwingsOnArr` 录制入口（QA F1）**：模块私有不可直接调用（`fa._detectSwingsOnArr === undefined`）；按已录制 35 例的集成层约定——`scripts/rust-parity/record-core-shared-fixtures.cjs` 用 Node `Module._compile` 在内存中编译源码原文 + 追加 `module.exports.__detectSwingsOnArr = _detectSwingsOnArr; module.exports.__TREND_SWING_PCT = TREND_SWING_PCT;`，**不改 JS 源文件**；`internalExports` 元数据记 `symbols:["_detectSwingsOnArr","TREND_SWING_PCT"]`。`richer-fa` 不 require 整个 buy-point-snapshot，直接依赖 `richer-core::swings` FA adapter；`_test_uptrend_cognition_factors.cjs` E3 的 JS 源码锁保留在 JS 回归，Rust 侧不做对等源码断言。若将来把 FA adapter 提为公共纯模块，录制器改用公共导出并同步元数据，语义不变。
7. **`JsValue`/typed 双层入口（QA F3）**：fixture 的 view/cfg/ring/arm 边界用例一律走 §3.6 Value 层（不改变 JS 语义；`{}`/falsy/缺键/显式 undefined/部分 cfg 全部可执行）；生产 typed 入口 `BurstCooldownView` 完整字段恒有（`last_abs*: Option<f64>` 表 null），`BurstCdInfo` 字段名/键序已定义。`JsValue` 若与 T1/T3 既有类型重名/重复，由 Lead 统一为同一类型或薄 re-export（无行为差异）。
