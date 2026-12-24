# M1：FA 纯监测/算法叶子规格（richer-core）

- 任务：rm-js-archaeologist（M1 core 纯监测/算法叶子，配套 `crate-dependency-adjudication.md` §2/§3/§4.1）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：**richer-core**；依赖仅 richer-core 自身（`jsnum`/常量）；零 DB、零网络、零系统时钟
- 对应裁定：`docs/rust-migration/design/crate-dependency-adjudication.md` §2 #8（burst）、#9（swings）、#13（mm-shape）、#4（cheat-grade 常量）、§3.3、§4.1
- 对应 `test-matrix.json`：见各节「测试锚」；当前 `burst_cooldown_exit`/`mm_shape_monitor`/`mm_strong_shape_lost` 条目 `suggestedCrate=richer-analysis/pending-triage`，按裁定应同步为 `richer-core`（详见 §8）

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
- `cfg`: `BURST_COOLDOWN_DEFAULTS` 形状对象（必须非 null/非 undefined；`cfg == null` 时读取属性在 JS 抛 TypeError）。
- 行过滤条件严格：`t.ms >= lo && t.ms <= hi`（两端**闭区间**）；`t.side === 'buy'` 精确小写比较；`t.w` truthy 才认（`null`/`''`/`0` 排除）；`t.bnb || 0`（`null`/`undefined`/`0`/`NaN` → 0，有效）。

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
- 排除项样例（测试 2）：`ring` 有 `crew_a` 波成员续买 0.2、`own_me` 自买 0.25、`null` 钱包买 0.3、`absorb1` 10s 0.12 + 12s 0.06、`absorb2` 20s 0.07 → `w1=0.18`、`w2=0.07`、`lastAbs1=t0+12000`、`lastAbs2=t0+20000`、`crewSize=2`（波成员 crew_a + own_me 在波窗内）。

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
   - `lastAbs2Ms` 严格 `=== null`：若为 `undefined` 或缺失，`nowMs - undefined` = NaN → `NaN >= confSec` false → 条件不成立（不清 null）；Rust typed view 用 `Option<TimeMs>` 表达 `null` 与缺键差异（缺键按 JS 实参行为，生产 view 恒有键）。
   - `info.w2Bnb` 明确取 **`view.w2SoFarBnb`**（与批1/兜底取 `view.w2Bnb` 不同；fixture 用两者不同值锁定）。
   - 23s 时 `lastAbs2Ms === null` → 触发（即使无任何承接记录）；`lastAbs2Ms = t0+15000` 在 now=t0+23000 → diff=8000 >=8000 触发；`lastAbs2Ms=t0+15001` → 7999 <8000 不触发；`elapsed=22000` 不触发（<23000）。
8. 否则返回 `null`（未到时点/等待中/不动作）。

`elapsedSec`：`Math.round(elapsed / 1000)`（JS 四舍五入到整数毫秒→秒；对负值/半值语义用 jsnum::js_round；生产 `elapsed >= c1 > 0` 恒正）。

返回形状汇总：
- `null`：无动作；
- `{action:'sell', batch:'w1'|'w2-final'|'w2-fast', reason, info}`（键序 `action,batch,reason,info`；`info` 键序 `batch,w1Bnb,w2Bnb,crewSize,elapsedSec`）；
- `{action:'release', reason}`（键序 `action,reason`）。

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

pub struct BurstArm { pub t0_ms: f64, pub own_wallets: HashSet<String> }
#[derive(Debug, Clone, Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
pub struct BurstCooldownView { pub t0_ms: f64, pub crew_size: u64, pub crew_bnb: f64,
    pub w1_bnb: f64, pub w2_bnb: f64, pub w2_so_far_bnb: f64,
    pub last_abs1_ms: Option<f64>, pub last_abs2_ms: Option<f64> }
pub fn build_burst_cooldown_view(ring: Option<&[BurstCrewRow]>, arm: &BurstArm, cfg: &BurstCooldownConfig) -> BurstCooldownView;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum BurstCooldownVerdict { Sell { batch: String, reason: String, info: BurstCdInfo }, Release { reason: String } }
pub fn evaluate_burst_cooldown(view: Option<&BurstCooldownView>, now_ms: f64, cfg: &BurstCooldownConfig) -> Option<BurstCooldownVerdict>;
```

- 配置语义：`cfg` 在生产恒完整；`||` 回落（0→缺省）与 `!= null`（0 保留）在 Rust 侧用 `Option<f64>` 或专用 wrapper 表达，**不得**统一用 `Option::unwrap_or` 抹平差异。若提供 `from_json` 映射，需保留 `0.0` 与缺省差异：秒字段 `if v != 0.0 && v.is_finite()`? 注意 JS `||` 对 `NaN`/`''`/`null`/`undefined`/`false`/`0` 都回落；typed struct 可直接在函数里用 JS 式 `js_truthy` 辅助（`if cfg.check1_sec != 0.0 && !cfg.check1_sec.is_nan()` 不够，还要 null/undefined 由 Option 层处理）。
- `ring` 行模型：`side` 生产恒 `'buy'|'sell'`；`w` 用 `Option<String>`（`None` = JS null）；`bnb` 用 `Option<f64>`（`None`/0 → `|| 0`）。若 fixture 需测试 `w:''`，保留 String 可空串（truthy 判定：`!w.is_empty()`）。
- `crew_set` 插入序：`Vec<String>` + `HashSet<String>` 并行或 `IndexSet`；fixture 中 `$jsSet` 顺序锁定。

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
| 返回 `ext` | **原始极值点对象**（rel 元素引用，含 `priceBnb` 及原附加字段，如 `tag`/`blk`） | **新归一对象** `{dt: ext.ts, priceBnb: ext.price}`（仅两键，丢弃附加字段） |
| `lastDir` | `<2` → null；否则 `dir` ∈ {0,1,-1} | 同左 |
| 阈值调用点 | `computeBuyPointDerived` 传 `BP_SWING_THRESHOLD_PCT = 20`（L70/L318） | `_trendSwingsOf` 传 `TREND_SWING_PCT = 5`（L137/L706-708）；`_flexFall` 传 `flexFallSwingPct`（有限正数）否则 **8**（L7558） |

- **Rust 单一算法核心**：输入抽象点 `(dt: f64, price: f64)`（或泛型保留用户附加字段用于 BP ext）；返回核心结果 `{points: Vec<SwingPoint{dt,price,kind}>, legs: Vec<SwingLeg{from_dt,to_dt,ampl_pct}>, last_dir: Option<i32>, ext: Option<CoreExt{dt,price}>}`；再写薄适配器：
  - BP adapter：`ext -> 原输入元素`（保留原字段/`priceBnb`）；points/legs 同核心；
  - FA adapter：`ext -> {dt, priceBnb}`，points `dt` 取 `ts`。
  - **不要**在 Rust 复制两套计算逻辑；字段差异只留在适配层。

### 4.2 核心算法逐行语义（L153-182 / L672-703 同序）

输入：`rel/arr` 长度 `>= 2`；`thrPct` number（调用方给 5/8/20；不做校验；字符串会隐式参与算术）。

伪代码（严格保留顺序/比较符）：

```text
points = []
dir = 0
ext = rel[0]
runMax = rel[0]; runMin = rel[0]
for i = 1 .. len-1:
  t = rel[i]; p = price(t)
  if dir === 0:
    if p >= price(runMax):
      runMax = t; ext = t
    else if p <= price(runMin):
      runMin = t; ext = t
    else:
      fromMax = (p / price(runMax) - 1) * 100
      fromMin = (p / price(runMin) - 1) * 100
      if fromMax <= -thrPct:
        points.push({dt: dt(runMax), price: price(runMax), kind: 'high'})
        dir = -1; ext = t
      else if fromMin >= thrPct:
        points.push({dt: dt(runMin), price: price(runMin), kind: 'low'})
        dir = 1; ext = t
  else if dir === 1:
    if p >= price(ext):
      ext = t
    else if (p / price(ext) - 1) * 100 <= -thrPct:
      points.push({dt: dt(ext), price: price(ext), kind: 'high'})
      dir = -1; ext = t
  else: // dir === -1
    if p <= price(ext):
      ext = t
    else if (p / price(ext) - 1) * 100 >= thrPct:
      points.push({dt: dt(ext), price: price(ext), kind: 'low'})
      dir = 1; ext = t

seq = points.map(p -> {dt: p.dt, price: p.price}) + [{dt: dt(ext), price: price(ext)}]
legs = []
for i = 1 .. seq.length-1:
  legs.push({
    fromDt: seq[i-1].dt,
    toDt: seq[i].dt,
    amplPct: +(((seq[i].price / seq[i-1].price) - 1) * 100).toFixed(2)
  })
return {points, legs, lastDir: dir, ext: adapterExt(ext)}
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
6. **`ext` 语义**：未完成段当前极值候选，不是确认摆点；BP 传 BP 原对象（可带 extra 字段），FA 归一为 `{dt, priceBnb}`。`<2` 时 `ext=null`、`lastDir=null`、`points=[]`、`legs=[]`（`lastDir` 用 null，不是 0）。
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
    pub last_dir: Option<i32>, pub ext: Option<(f64, f64)> } // (dt, price)

pub fn detect_swings_core(points: &[(f64, f64)], thr_pct: f64) -> SwingCoreResult;
```

- 适配层（可在同 crate 或上层）：
  - BP：`detect_swings_core` 输入 `(dt, priceBnb)`，输出 `points/legs/lastDir` 同上；`ext` 需回填原始 rel 元素（索引/引用），保留 `priceBnb`+附加字段；
  - FA：输入 `(ts, price)`，输出 `ext = {dt, priceBnb}`；points `dt`/`price` 同核心；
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
if (!factors) return null            // null/undefined/0/''/false → null；对象/数组真值继续
for k of MM_SHAPE_LOOSE_KEYS:        // 固定 6 键顺序
  if !(typeof factors[k] === 'number' && Number.isFinite(factors[k])) return null
for k of Object.keys(MM_SHAPE_LOOSE_LINES):   // 5 键顺序（blockGapLe1Pct16, tradesPerSecSinceLaunch, actTotalBnb, bundle2WalletBnbSharePct, bundle2WalletBnbShareWinPct）
  if factors[k] < MM_SHAPE_LOOSE_LINES[k] return false
if factors.currentVsLaunchPct < 70 return false
return true
```

- **证据检查优先于阈值**：任一键缺失/null/undefined/NaN/±Infinity/非 number（字符串数字/布尔/对象）→ `null`，即使其它键已跌破线也返回 `null`（不是 false）。例 `{...ALIVE, blockGapLe1Pct16: 10, actTotalBnb: null}` → `null`。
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
  - false：`null`、`{}`、空串；`profitLockExit`（无正向做市子句，只有 `drawdown...`）；`hardStopLoss`（`boughtByPointType != ...` 排除臂）；`spikeUpTrim`（`chg5Pct >= 30 AND profitPercent >= 20`，无正向做市/无 `<`）；`profitTakeProfit100`（`profitPercent > 100 ...`）；做市买入条件（无亏损/回撤子句）；下跌止损腿（`marketCap >= 6 AND fallLegSecAfterEntry >= 15 ...`，无正向做市子句）；做市票时间检测腿（`boughtByPointType == 'mm_early_confirm' AND realHoldDuration >= 60`，无亏损/回撤）；`condition` 字符串不匹配而 `conditionText` 匹配（优先级反例，建议新增 fixture）。
- **Rust 实现注意**：`\s` 在 JS 是 ECMAScript WhiteSpace+LineTerminator（含 `\t\n\v\f\r 空格 \u00a0 \u1680 \u2000-\u200a \u2028 \u2029 \u202f \u205f \u3000 \ufeff`）；`\b` 为 ASCII 词边界（无 `u` 时）。若用 `regex` crate 须逐语义对拍（其 `\s`/`\b` Unicode 语义有差异）；也可手写与上述字符类精确等价的匹配器，并对现有 corpus + 随机文本与 JS `RegExp.prototype.test` 做差分 fuzz。生产条件串仅 ASCII，但 fixture 应含换行/tab/紧凑写法/Unicode 空白边界反例。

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
- 正则建议：用 JS 兼容 matcher（见 §5.4）；若引入 `regex` crate 须列依赖变更审批并做差分 fuzz。

---

## 6. `cheat-grade.js` 常量

本文件只需引用共享常量 `CHEAT_LEVEL_SCORES`（见 `fa-shared-constants.md` §6）：完整键值表 `grade/level/sbw/activity/dominance`，无 `abnormal`。本文件不再展开其余 `cheat-grade` 导出（M3/richer-analysis）。

---

## 7. fixture 清单（`rust/fixtures/core/fa-pure-monitors.json`）

统一文件头（编码规则同 `core-pure-modules.md` §13.0.1）：

```json
{
  "schemaVersion": 1,
  "file": "rust/fixtures/core/fa-pure-monitors.json",
  "module": "richer-core::fa_pure_monitors",
  "jsModule": [
    "src/trading-engine/core/burst-cooldown-exit.js",
    "src/market-analysis/buy-point-snapshot.js (detectSwings only)",
    "src/services/FourMemeFactorAggregator.js (_detectSwingsOnArr adapter)",
    "src/market-analysis/mm-shape-monitor.js"
  ],
  "baselineCommit": "093732b3",
  "fixtures": [ /* 下列 case */ ]
}
```

### 7.1 burst-cooldown-exit

| fixture id | 内容 / 期望锚 |
|---|---|
| `burst_locate_crew_empty_and_bounds` | `ring=null`/`[]` → null；仅 `t0-60001`→null；`t0-60000` 单行→crew `{a}` win=t0-60000 crewBnb=0.1；`[t0-60001 a, t0+5000 b]`→仅 b；`[t0-60001 a, t0+5001 b]`→null；单行 t0+5000 含、t0+5001 不含 |
| `burst_locate_crew_basic_577c` | 577c 夹具（含 fire+1s 波尾 w_top、fire+5s w_late、-90s w_first）→ crewSize=7/crewSet 含 w_top 不含 w_first；crewBnb 逐值 |
| `burst_locate_crew_tiebreak_0x4509` | 事故现场两窗：结果 crewSet 4 `{c1,c2,c3,c4}`、crewBnb≈0.4159；build view w1=0；eval t0+15000 → sell w1 |
| `burst_locate_crew_tiebreak_buy_power` | n 平、买力 0.5 vs 0.296 → 旧窗 `{a,b}`、crewBnb 0.5 |
| `burst_locate_crew_tiebreak_later_end` | n/买力平 0.4 vs 0.4 → 贴 fire 窗 `{y1,y2}`、crewBnb 0.4 |
| `burst_locate_crew_sell_cluster` | 卖单簇 n=4 vs 买簇 n=4 买力 0.6 → `{b1..b4}`、crewBnb 0.6，不含 dump 钱包 |
| `burst_build_view_buckets_exclusions` | 排除 crew 续买/own 自买/null wallet + w1/w2 分桶 + lastAbs 时刻（w1=0.18/w2=0.07/lastAbs 12s/20s/crewSize=2） |
| `burst_build_view_boundaries_and_rounding` | §3.3 复合样例（crewSize 2/w1 0.1/w2 0.5/lastAbs 14999/29999）+ 边界 t0 入 w1、t0+c1 入 w2、t0+c2 出界 + 0.1+0.2→0.3、0.12345→0.1235、0.00005→0.0001、0.00015→0.0001、1e-7→0 |
| `burst_build_view_falsy_cfg_and_null_ring` | `cfg.check1Sec=0`/`check2Sec=0` 回落 15/30；`ring=null` → 全零视图；`arm.ownWallets` 缺失等于空集；`lastAbs` 对 ms=0/负 ms 不设（$jsNumber 负数可选） |
| `burst_build_view_unordered_ring` | 有序 vs 乱序同组行 → w1/w2/lastAbs 相同（crewSet 内容比较；插入序按乱序行序记 jsOnly 注记） |
| `burst_eval_gate_order_boundaries` | §3.4 表全部边界：14s null、15s w1=0.1 immune、w1=0.0999 sell w1、w1 迟到 25s 仍 w1、30s w2=0.0499 w2-final、w2=0.05 release、583a w1=0 w2=0 → w1 |
| `burst_eval_fast_line` | 23s lastAbs null → w2-fast；lastAbs=t0+15000（diff=8000）→ w2-fast；lastAbs=t0+15001 → null；22s（elapsed<23000）→ null；c97a 量门反证 0.098 → null；`info.w2Bnb` 用 w2SoFarBnb（view w2Bnb 与 w2SoFarBnb 设不同值锁键） |
| `burst_eval_reason_info_exact_and_release` | 四类返回完整 JSON（reason 文案、info 键序、release 仅 action/reason）；`!view` → null；`view={}` → null；cfg 阈值 `0`（`!=null`）与秒 `0`（`||`）差异对照；`elapsedSec` Math.round 样例 |

### 7.2 swings

| fixture id | 内容 / 期望锚 |
|---|---|
| `swings_lt2_empty` | `[]`/1 点 → `{points:[],legs:[],lastDir:null,ext:null}`；FA adapter `arr=null` 同空结构 |
| `swings_dir0_tracking_no_confirm` | `[100,101,102]` → ext 102 lastDir 0；`[100,100,100,94.9]` → ext 94.9 lastDir 0；`[100,100]` 相等更新取较晚点（ext 为第 2 点） |
| `swings_peak_and_valley_confirm` | peak_eq `[[1,100],[2,120],[3,114],[4,115]]` → high@dt2、legs -5、lastDir -1 ext 114；valley_ok `[[1,100],[2,90],[3,96],[4,97]]` → low@dt2、legs 7.78、lastDir 1 ext 97 |
| `swings_peak_priority_both_threshold` | `[[1,100],[2,90],[3,94.5],[4,95]]` → high@dt1（fromMax -5.5 先判）非 low；legs -5.5 |
| `swings_peak_just_below_then_valley` | `[[1,100],[2,120],[3,114.01]]` → low@dt1、legs 14.01、lastDir 1 |
| `swings_f64_threshold_no_epsilon` | `[[1,100],[2,106],[3,100.7]]` thr=5 → points[] lastDir 0（-4.999999999999989 未触 -5）；对应 `thr=20` `[[1,100],[2,120],[3,114]]` → points[] lastDir 0（5%<20） |
| `swings_legs_tofixed2` | 多点往返序列（≥2 次确认）验证每段 amplPct toFixed(2) 舍入与未完成段 leg；含负数/正数段 |
| `swings_bp_adapter_ext_raw` | BP 输入含附加字段（tag/blk）→ ext 保留原对象字段+priceBnb；points price；`detectSwings(null,5)` 抛 TypeError 记 `$jsThrow`（jsOnly，Rust Value 入口可选择 panic/Err 记录） |
| `swings_fa_adapter_ext_normalized` | FA `_detectSwingsOnArr` 等价输入（`{ts,price}`、thr=5）：points `dt` 取 ts、ext `{dt,priceBnb}` 仅两键；与 BP 同序列（字段映射后）points/legs/lastDir 逐位相同 |
| `swings_flex_thr_8_and_callers` | 可选（FA 集成 fixture）：`flexFallSwingPct` 缺省 8 的阈值行为（`_flexFall` 从 `_test_uptrend_cognition_factors` 选 1 例）；注释说明 BP 20/FA 5/FA flex 8 |

### 7.3 mm-shape-monitor

| fixture id | 内容 / 期望锚 |
|---|---|
| `mm_shape_constants_exact` | §5.1 全部常量（值/顺序/frozen jsOnly）；LOOSE_KEYS 与 STRICT_KEYS 内容相等但独立数组 |
| `mm_shape_loose_table` | ALIVE 全高档→true；6 键逐键恰线（60,1.0,0.29,40,40,70）→true；逐键差 0.01/0.001→false；curVs=100000 true；curVs=-50 false；curVs=-1e9 false（负有限 <70） |
| `mm_shape_loose_evidence_precedence` | 6 键逐键 null/undefined/NaN 各→null；`factors=null`→null；`{}`→null；`{...ALIVE, blockGapLe1Pct16: 10, actTotalBnb: null}`→null（证据优先）；字符串 `'80'`、`NaN`、`Infinity` → null |
| `mm_shape_strict_table` | 同构严格线 75/1.25/1.0/50/50/75 恰线 true、刚低 false；curVs 100000 true/-1 false；同帧 loose true & strict false 对照 |
| `mm_shape_strict_evidence_precedence` | 6 键 null/undefined/NaN→null；null factors→null；字符串数字→null |
| `mm_shape_exempt_types_table` | 10 成员全 true（含 low_pit、全部 sellpoint/absorption 系列）；late_pit/organic_momentum/high_momentum_cool_turnover/organic_absorption/steady_trend_climb/normal/''/null/undefined/数字→false |
| `mm_downside_leg_signature_table` | B1-B14 全量（主包 mmBreakdownExit/mmShapeBreak、conditionText、AST+conditionText、dip 文本 true；profitLock/hardStop/spike/takeProfit/buyCond/downtrend false；紧凑写法 true；timed leg false；null/{}/空串 false）+ 新增优先级反例（condition 字符串不匹配 + conditionText 匹配 → false）+ 换行/tab 空白变体 + `myprofitPercent <= 1` false + 非 ASCII 空白/Unicode 边界（按 JS 录制） |
| `mm_shape_broken_min_sec` | 常量 3；参考门层 `>= 3` 边界（2.9 filter/3.0 exempt，jsOnly 同步 `_test_mm_shape_monitor` G4/G5 契约；门层实现归 M3） |

---

## 8. 验收测试清单

### 8.1 Rust 单元测试（建议名，crate `richer-core`）

- `burst_cooldown_exit`：`burst_locate_crew_empty_and_bounds`、`burst_locate_crew_sliding_window_and_tiebreak`（n→buyBnb→endMs 四夹具）、`burst_build_view_exclusions_and_buckets`、`burst_build_view_boundaries_and_tofixed4`（jsnum）、`burst_build_view_falsy_cfg_fallback`、`burst_eval_gate_order_and_reasons`、`burst_eval_fast_boundaries`、`burst_eval_cfg_zero_vs_null_semantics`、`burst_fixture_parity`
- `swings`：`swings_lt2_and_null_guards`、`swings_dir0_tracking_and_confirm_priority`、`swings_dir1_dirneg1_transitions`、`swings_threshold_f64_no_epsilon`、`swings_legs_tofixed2`、`swings_bp_adapter_shape`、`swings_fa_adapter_shape`、`swings_fixture_parity`
- `mm_shape_monitor`：`mm_shape_constants_exact`、`is_mm_shape_alive_loose_truth_table`、`is_mm_shape_alive_strict_truth_table`、`mm_shape_evidence_priority_null`、`is_mm_shape_exempt_buy_type_table`、`is_mm_downside_exit_leg_signature_table`、`mm_regex_diff_fuzz_vs_js`（可选但强烈建议，若不用 regex crate 亦做手写 matcher 与 JS 录制语料随机 fuzz）、`mm_shape_fixture_parity`
- 所有 `*_fixture_parity` 读 `rust/fixtures/core/fa-pure-monitors.json`，按 `core-pure-modules.md` §13.0.4 比较器契约执行。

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

## 9. OPEN-QUESTIONS / 需 Lead 确认

1. **`locateBurstCrew` 对乱序 ring 的假设**：算法滑动窗 `while (rows[j].ms - rows[i].ms <= 5000) j++` 依赖 `rows` 按 `ms` 非递减；defer 乱序回推时 FA ring 行可能非严格有序（`_test_burst_cooldown_exit.cjs` 只验证 build view 对乱序的分桶不变，未测 locate 乱序）。本 spec 按 JS 原样（不排序）锁定，fixture 只对有序列录 expected；若生产需对乱序 ring 支持，应由用户裁定改 JS 并同步 spec（当前不改语义）。**无行为分歧**。
2. **`buildBurstCooldownView` 的 `lastAbs` 对 `ms<=0` 不设置**：源头是 `(lastAbs1Ms || 0)`；生产 epoch ms 恒 >0，实际不可达；本 spec 标记 quirk 并在 fixture 可选锁，不要求修复。
3. **`MM_SHAPE_EXEMPT_BUY_TYPES` 含 `market_maker_low_pit`（已移出 `MARKET_MAKER_BUY_TYPES`）**：JS 现状且非全部单测覆盖；若用户裁定清理旧类型须改 JS/测试并同步本 spec；当前迁移按源码原样（含 low_pit → true）。
4. **`isMmDownsideExitLeg` 正则语义依赖 JS `\s`/`\b`**：Rust 若用第三方 regex crate，`\s`/`\b` Unicode 语义与 ECMAScript 存在潜在差异；建议手写等价 matcher + 差分 fuzz，或以 `divergence.json` 登记近似边界（生产仅 ASCII 空白/标识符，风险极低）。请 Lead 确认依赖策略。
5. **`detectSwings` 的 ext 形状差异（BP 原对象 vs FA `{dt,priceBnb}`）**：裁定 §2 #9/§3.3 已确认统一核心 + 薄适配；本 spec 按此写，不改 JS 输出形状；M3 BP spec 需引用同一核心。
6. **`buy-point-snapshot.js` 的 `detectSwings` 在 FA 只是名义 require（实际未调用）**：FA 用 `_detectSwingsOnArr`；迁移 `richer-fa` 不应 require 整个 buy-point-snapshot，直接依赖 `richer-core::swings` 的 FA adapter；`_test_uptrend_cognition_factors.cjs` E3 源码锁期望 FA require detectSwings 的那条会在 Rust 侧失效（JS 保留不变；Rust 侧无需对应源码 assert，登记说明即可）。
