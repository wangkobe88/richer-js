# QA 验证报告：M1-T4b `richer-fa` 活跃度/流量/静默/burst/块窗/动量（82 键）

- 验证人：rm-qa（独立 QA，不信任研发自测）
- 日期：2026-12-24
- 验证对象：commit `e073de03`（实现：`feat(richer-fa): M1-T4b … 20 fixtures 3121 ops 0 diff`）
- 规格：`M1-T4b-spec.md` r3（`698ad236`；其后仅 `0dc4a975` r4 勘误 `neededKeys` 说明，82 键清单/sha 未变）
- Fixture/recorder：`267e54e4`（20 fixtures / 3121 ops / 317 expectIds / 36 events）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/` 为 0 行，11 个 `sourceSha256` 源文件与 `e073de03` blob 及当前工作区逐字节一致
- 隔离说明：验证开始时 HEAD=`e073de03`，本地 `cargo test -p richer-fa` 全绿；随后并行会话在同一工作区写入未提交的 T4c 文件并推进 HEAD 到 `c4b13a8d`（`git diff e073de03..HEAD -- rust/ scripts/ test/ src/` 为空，仅文档变更），工作区 `t4a_fixtures_parity` 因 T4c 半成品无法编译。按红线 15，本轮所有最终证据均在 **`git archive e073de03` 干净快照**（`/tmp/qa-t4b-clean`，独立 `CARGO_TARGET_DIR`）中获得；未改仓库代码/spec/fixture，仅创建本报告，未 commit。
- 方法：干净快照跑全套 cargo 测；对 T4a/T4b 用真实 JS 源码重跑 recorder 到 `/tmp` 逐字节比对；自写独立 JS oracle runner（不调用研发的 `fa-t4b-fixture-harness.cjs` 执行逻辑，直接 `require` 真实 `src/services/FourMemeFactorAggregator.js`）生成 19 个探针 fixture（2237 ops）与 Rust 实测对拍；额外把 rounded 键精确十进制断言从 3 键扩到 40 键做位级校验；声明边界探针；源码静态扫描与逐行语义核对。

## 结论摘要

**结论：PASS（M1-T4b 验收通过；未发现 blocking 缺陷；存在若干非阻塞遗留与 1 项需 Lead 签字的跨切片归属协调项）**

| 项 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-fa --offline`（干净快照） | 全绿 | T4a fixtures **32/32**（3065 ops/17 events）+ T4a units **23**；T4b fixtures **20/20**（3121 ops/317 expectIds/36 events）+ T4b units **12**；fixture 元数据测试 2+2；richer-fa 编译零警告、0 ignored |
| `cargo test --workspace --offline`（干净快照） | 全绿 | **266 passed / 0 failed / 1 ignored**（唯一 ignored 为 richer-core `jsnum_fixtures_parity` 既有 1 项，非 T4b） |
| 真实 JS oracle 重算 | 通过 | T4b 20 文件 + T4a 32 文件均与仓内 fixture **逐字节相同**；T4b 3121 ops / 317 expectIds / 36 events；T4a 3065 ops / 564 expectIds / 17 events |
| Fixture 元数据 | 20/20 通过 | `fixtureSha256` 全复算一致；`expectIds`≡ops 声明且顺序/计数一致；`eventsExpectCount` 一致；`sourceSha256` 11 文件匹配；`baselineCommit=093732b3`；`pathClasses` 与 spec §2.5 精确一致（a=47/b=22/c=13，合 82）；`pathDependent:true` 8 个（anchor-001、defer-order-001、netbuy-router-001、quietexit-001、random-001..003、window-001） |
| 键集/哈希/默认值 | 通过 | spec §1.1 解析 82 键、去重 82，sha `e0ea6a6d…c1b1b6`，顺序与 fixture `sliceKeys` 完全一致；空态 82 键 = **41 null + 41 0**（0 其它）、quietExit 六键全 null；T4b 空实例 keys 143、JS oracle 记录 490 键 sha `07d95b24…5039`；`SUBSET_FAST_T4B_KEYS` 36 键与 JS `_SUBSET_FAST_KEY_LIST ∩ T4B` 集合完全一致 |
| 独立 JS 探针（自写 runner）对拍 | 通过 | **19/19 fixtures、2237 ops、2237 expectIds、6 events 全部 PASS**；82/82 键在探针中均有非 null 覆盖；把 rounded 键精确位断言扩至 40 键后 20+19 fixtures 仍全 PASS |
| 源码/依赖/静态扫描 | 通过 | `richer-fa/src` 禁用项（`unwrap()`/`expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`std::time`/`.round()`/`Date.now`）**0 命中**；依赖仅 `richer-core`+`serde`+`serde_json`+`indexmap`；零 DB/网络/系统钟；无 fixture 地址/期望硬编码 |
| T4a 回归 | 通过 | 32/3065 ops、23 单测、fixture keys 61/23（`keys-001`=61、`keys-prefilter-001`=23/23/61、`encode-001`=61）、全字段 `state-001`/`encode-001` 全过；T4a fixtures 重算字节不变 |
| 跨切片（T4c/T4h/T4i）残留 | 记录在案 | `currentVsLaunchPct` 恒 None（T4c/T4h）；`buildTriggerFactorMap(neededKeys≠null)` 抛 `UnsupportedNeededKeys`（T4i）；`_walletEvents`/`_firstBigBuyer` 写点由 T4b 补实现（与 JS 一致、非阻塞，但需 Lead 归属签字） |

---

## 1. 执行证据

### 1.1 干净快照测试（`/tmp/qa-t4b-clean` = `git archive e073de03`）

```text
cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline -- --nocapture
  t4a_fixtures_parity: 2 passed  — T4a fixtures: 32/32 PASS
  t4a_units:            23 passed
  t4b_fixtures_parity: 2 passed  — T4b fixtures: 20/20 PASS
  t4b_units:            12 passed
  richer-fa 编译零警告；0 ignored

cargo test --manifest-path rust/Cargo.toml --workspace --offline
  合计 266 passed / 0 failed / 1 ignored（richer-core jsnum_fixtures_parity 既有 ignored）
  richer-core 108+8+8+2+5(+1 ignored)+4；richer-fa 2+23+2+12；
  richer-strategy 14+25+3+2+35+3；richer-cli 6；richer-supabase 4；其余 0 测试 crate 通过
```

### 1.2 真实 JS oracle 重算（干净快照内执行）

| 对象 | 命令（`--out /tmp/...`） | 结果 |
|---|---|---|
| T4b 20 fixtures | `node scripts/rust-parity/record-fa-t4b-fixtures.cjs --out /tmp/qa-t4b-clean-recompute` | 20 文件 / 3121 ops / 317 expectIds / 36 events；`diff -rq` 与 `rust/fixtures/fa/t4b` **逐字节一致** |
| T4a 32 fixtures | `node scripts/rust-parity/record-fa-t4a-fixtures.cjs --out /tmp/qa-t4a-clean-recompute` | 32 文件 / 3065 ops / 564 expectIds / 17 events；`diff -rq` 与 `rust/fixtures/fa/t4a` **逐字节一致**（32 T4a 字节不变） |

元数据独立校验（Node）：20/20 `fixtureSha256` 复算一致（`JSON.stringify(copy,null,2)` 去 sha 重算）；`expectIds` 与 ops `expectId` 逐项同序同集、无重复、`expect` 键集相等；`events.length === eventsExpectCount`；`sourceSha256` 11 文件匹配 `git show e073de03:<path>` 与当前文件；`baselineCommit === '093732b3'`；`projection.sliceKeySha256 === e0ea6a6d…`；`pathClasses` 与 spec §2.5 表格逐键相等（47/22/13）；`pathDependent` 布尔标记仅出现于 8 个跨路径 fixture。

### 1.3 独立 JS 零 DB 探针（不调用研发 harness 执行器）

- 脚本：`/tmp/qa-t4b-probes.cjs`（自写最小 runner：直接 `require` `src/services/FourMemeFactorAggregator.js`，仅复用 `core-fixture-codec.cjs` 的编码协议；逐 op 自行实现 `registerToken/processTick/applyWalletTick/buildFactorMap/patchTokenState/getTokenState/getStats/setSubstantialTickBnb/prune*/mark/get/clear anchor/newFa/useInstance`）。
- 产出：`/tmp/qa-t4b-probes/*.json` — **19 fixtures / 2237 ops / 2237 expectIds / 6 events**；在干净快照加 `RICER_FA_T4B_FIXTURES=/tmp/qa-t4b-probes` 跑 `t4b_all_fixtures_parity`：**19/19 PASS**。
- 82 键覆盖检查：19 个探针快照中 **82/82 键均出现非 null 值**（0 键仅 null/零）。
- Rounded 键精确校验：把干净快照内临时副本 `t4b_fixtures_parity.rs` 的 `check_rounded_keys_exact` `STRICT` 从仓内 3 键（均为 T4a）扩到 40 键（T4a 3 + spec §2.3 全部 T4b rounded/Math.round 键：`actTradersPerBnb/actNewTradersRatio/actAvgTradeBnb/actTradesPerSec/actTradesPerSec30s/tailBuyBnb4s/tailBuyBnb6s/splitBuyBnb90/splitBuySharePct90/tinyBuySharePct60s/tradesNetBuyRatioShortWin/tradesNetBuyRatioLongWin/blkNetBuyRatioPct/tradesRouterPct/gmgnRouterBuySharePct/quietExitVsLaunchPct/maxTickGapSec/maxTickGapAfter20TradesSec/prevTickGapSec/secSinceLastLongTickGap/maxBlockRisePct/recentMaxBlockRisePct/recentBlockDropPct/max5sRisePct/max10sDropPct/chg3/5/10/30/60/300Pct/priceMa60SlopePct/reboundFromLow5sPct/tradesNetBuyShortWinBnb/quietExitTailBuyBnbEx/quietExitOthersBuyBnb/quietExitLatchHoldPct`），20 仓内 fixtures + 19 探针 **39/39 PASS（位级一致）**。

| 探针 fixture | 覆盖点 | 代表性断言（真实 JS oracle） |
|---|---|---|
| `qa-t4b-empty` | 空态 82 键/状态默认值/stats/缺失 token | 41 null + 41 0；quietExit 六键 null；`_quietExitSnap` 等默认值 |
| `qa-t4b-window-boundaries` | `now-W` 计入 vs `now-W-1` 排除（10/15/30/60/90/300s、tail 4/6s）+ 未来 ts | t300=9.19、t90=5.19、t60=2.94、t30=2.04、t15=1.24、60Ex15=1.7、90Ex60=2.25；buyCount60s=10、tiny=20%、crowd=7；10s 窗 trades=5/traders=5/buyers=4/sellers=1；tail=0.07/0.12；anchor15sMax=0.7 |
| `qa-t4b-quiet-burst` | quiet 59999/60000、二次、burst 29999/30000、独立；**quietThresholdMs=-10000 负 gap quirk**；threshold=0 同 ts | 负阈值旧 tick 触发：`_quietSpanMs=-5000`、snap 创建、`lastTickAt` 不回落；0 阈值 gap=0 触发 |
| `qa-t4b-quietexit-direct` | **真实钱包 tick 直推**（覆盖 T4b 补的 `_walletEvents`/`_firstBigBuyer` 生产写点）+ 快照/二次静默不覆盖 | big=1、endSell=1、latchHold=87.5、othersBuy=0.1、tailBuyEx=0.1、vs=4.53、span=71000、surgeBuy=0.45；小 gap 不覆盖 |
| `qa-t4b-quietexit-defer` | defer-all vs 交错 defer vs 双 emit 旧 `tick.timestamp` as-of | defer-all 快照全空（0/0/null/0/0）但 vs=4.53/span=71000；交错=1/87.5/0.1；6 条 emit 时序与旧 ts 因子 |
| `qa-t4b-netbuy-order` | `tradesNetBuy*` 到达序尾窗 + 空/零窗口 | 直推 ShortWin=-300/ShortWinBnb=0.5；乱序 apply=100/1.5；LongWin 均 -33.33；`netBuyWinTrades=0` → -100/0 |
| `qa-t4b-anchor` | 无坐标(null)/缺键、同秒块号/logIndex、后入环胜、带坐标不被抢、buyTickBnb 0/负/0.09995 | A/B/D/E/G 断言通过；C 同块 li9 买锚 0.09995；F 零/负 bnb → null；缺键因子输出一致 |
| `qa-t4b-blockwin-flow` | `_actBlockTs` 直推 vs defer 裁剪时序差、`_blkFlow` size>96 裁剪、迟到旧块、`_blkFlowMax` 不回拨 | direct/defer `_actBlockTs` 长度不同（构造 26 vs 25）；129 块后晚期 block20 插入触发裁剪、size 96→64；size=64 时插旧 block10 保留（JS quirk）；max 不回落 |
| `qa-t4b-block-chain` | 块收盘/涨跌链、`maxBlockDropPct` raw、`maxBlockRisePct` toFixed(2)、同块等值→0 quirk、迟到块忽略、30s 边界 | drop raw 24.999999999999993；rise 14.29；29.999/30.000 含、30.001 null；等值 intra=0 |
| `qa-t4b-momentum` | chg 边界/断流冻结、ma60 边界、rebound 5000/5001、max5s/max10s 边界、crash clamp、rise 种子/样本不足、pruneRel/ pruneRecent、outlier/dust/chainLate 隔离 | chg3=22.22/max5s=37.5；70@11s→30、64@11s→36、10001→0；ma=45.45；rebound 40→0；crash -7.5/-25；rise 37.5/375；无仓 null；pruneRel 59 条且 lastPruned `{ts:11000,price:1.01e-5}`（无 blk）；outlier/dust/chainLate 不入 `_relPriceTrend`（仅 4 条可靠） |
| `qa-t4b-substantial` | 默认 0.01、累计、sell 计入、55s 恰线/55001、负 bnb、Math.max 防回拨、`setSubstantialTickBnb` 多种关法 | 默认/自定义推水位 ts；55000 不重置、55001 重置；旧 tick 不拉回；null/0/-1/NaN/Infinity/"0.5"/true 关闭且保旧水位 |
| `qa-t4b-params-priceback` | 14 个 factorParams 覆盖、priceBack API（mark/get/clear、大小写、NaN/undefined/null、token falsy）、build 0/1/null、大写 raw miss、quietExitVsLaunch 4.53/5.00/未知平台/注入/ignore 标志 | pb 60→0、8→1、重 mark10→1、10.01→0、mark(null)→null、clear→null、大写 miss→null；vs 4.53/5.00/null/注入非 null/ignore→4.53 |
| `qa-t4b-quietexit-variants` | 尾窗 180s 边界、同 ts 买卖 tie、仅卖、latch tokens=0/负、`Math.round(-0.5)`→**-0** 编码、latch 未建、出口 outlier 不可靠、二次 quiet 覆盖 | big/others/tail/endSell/latchHold 逐值；`_quietExitSnap.latchHold` 与因子 `quietExitLatchHoldPct` 均 `$jsNumber:"-0"`；outlier 出口 vs=null 但 snap 仍建；二次 quiet span=70000 |
| `qa-t4b-emit-errors` | `emitFactors:false/true`、defer 双段、`applyWalletTick` 无 state 抛错文案且不增计数、无效 tick、白名单/未知字段错误、缺失 build | 2 events；`walletDeferredApplied=2`（抛错未增）；错误均为 `$jsThrow` 且文案一致 |
| `qa-t4b-activity-misc` | `_pruneActivityEvents` 自动+显式（floor 32 留尾）、`newTraders` firstSeen min 乱序、split、crowd、tiny 边界、`_walletEvents` 600s 头扫裁剪、`_firstBigBuyer` write-once、`_actBlockTs` 同块刷新、`_blkFlow` | 70 事件显式 prune → 恰留 32；newTraders=5/traders=6/splitWallets=1/crowd=10；firstBigBuyer 仅首笔 big 1000；old 尾行不裁 |
| `qa-t4b-router` | GMGN/其它路由/大写 trader/sell 不计/非 GMGN 路由 | 66.67/50；仅其它路由 100/0；无路由 null |
| `qa-t4b-gaps-boundary` | 20 笔豁免 vs 21 笔计入、299/300 长断档、599/600、旧乱序 tick 保留 prevGapSec/块差钳 0、`_blockGapRing` | s21 null、s22=50；299→maxGap=299/null；599/600 递减值；old prevGapSec=300/prevGapBlocks=0 |
| `qa-t4b-random-indep-1..2` | 自写 PRNG 两流各 200 tick（随机买卖/价格/尘/0/负 bnb/缺块号/回退 ts/30–70s 与 305s 断档/随机参数含 `quietThresholdMs<=0`）；直推 vs defer+乱序 apply 分别录期望 | 全 120 投影 + 24 个状态字段（含 `_activityEvents/_recentTicks/_relPriceTrend/_walletEvents/_firstBigBuyer/_quietExitSnap/_blkFlow/_actBlockTs/_blockRiseRing/_blockCloseRing/...`）逐键对拍通过 |

### 1.4 T4b 补全的 wallet 写点独立验证

- 直接用真实 JS 与 Rust 对拍（探针 P4 直推真实钱包 tick、P5 defer 交错、P16 随机流）：`_walletEvents` push 条件/字段/600s 头扫裁剪、`_firstBigBuyer` write-once 条件与字段均与 JS 一致并通过状态快照逐键对拍。
- 仓内 dev fixtures 多数把 `quietThresholdMs` 设极大以避开 quiet（random-001=1e9、random-003=7.2e6、defer-order=1e9、window-001 默认阈值未触发），quietexit-001 的多数臂走 patch 种子/ wallet-null tick；因此**研发 fixtures 对这两个写点的直接覆盖有限，独立探针补齐了该覆盖**（见 §4.1）。

---

## 2. 源码审查与语义核对

逐行对照 `src/services/FourMemeFactorAggregator.js` 与 Rust `rich` 实现（`activity.rs / flow.rs / quiet_burst.rs / block_window.rs / momentum.rs / gaps.rs / price_back.rs / t4b_factors.rs / process_tick.rs / wallet.rs / encode.rs / state.rs / types.rs / util.rs / shared.rs / lifecycle.rs`）：

1. **数值/舍入**：所有 `toFixed/parseFloat/Math.round/Math.min/Math.max` 走 `richer_core::jsnum::{to_fixed,parse_float,round}` 与 `util::{js_math_max_values,js_math_min_values}`；`-0`、NaN、Infinity、`toFixed` 非有限输入均按 JS；`encode_number` 整数归一（1.0→1）与 `$jsNumber` 特殊值一致。独立探针含 -0（latchHold）、NaN、Infinity、十进制边界，位级一致。
2. **窗口/边界**：`e.ts >= now-W` 闭下界无上界（act/tiny/tail/anchor15s）、`crowdWallets30s` `[now-30000, now]` 有上界、`e.bn == null` 跳过；`tradeCount-1 > 20` 严格；`gapSec >= 300`；quiet/burst 在 `lastTickAt` 更新前判 gap（`>=` 含线，负阈值 quirk 复刻）；`actTradesPerSec30s` 独立于 activityWinMs；`split` 第二遍仅在 `_needSplit`；`_pruneActivityEvents` floor+32/maxCut 留尾；`_pruneRelPriceTrend` 600s 严格 `<` + `lastPruned{ts,price}` 去 blk；`pruneRecentTicks` 严格 `>`。
3. **锚 tick 定序**：`(ts,bn,li)` 比较含 `Number.isFinite` 严格检查（字符串/NaN→-Infinity）、同 ts 块号大者、同块 li `>=`（完全同位后入环胜）；`buyTickBnb` 仅锚为买且有限>0 取原值，否则 null；`anchor15sMaxBuyBnb` 严格 `>`。
4. **quiet/burst/quietExit**：`_snapshotQuietExit` 五字段（hi=触发前 `lastTickAt`、`e.ts > hi` 排除、活跃窗/尾窗闭下界、latch 剔除、`endSell` 严格 `>`、`Math.round(x*10000)/10000` 与 `latchHold` `round((net/tokens)*10000)/100`）；快照只在 quiet 分支定格、defer apply 不重算；`quietExitVsLaunchPct` 仅 `_quietExitPriceBnb>0`、floor=`floor_launch_price_bnb(perTokenLaunch, firstBuyPrice)` 且不读 `_minRelPriceBnb`；`_perTokenLaunch` 对 `ignoreLaunchPriceBnb`/launchPriceBnb>0/平台常量的三级顺序与 JS 一致；未知平台+首买价非零→null。
5. **块链与动量**：同块等值可靠价进 else 分支 `intra=0` 可把 `maxBlockDropPct` 从 null 置 0；`maxBlockDropPct` raw 输出、`maxBlockRisePct/recent*` toFixed(2)；`_blockRiseRing` 结算时刻 ts 剪 30s；`recentBlockDropPct` ≤4 闭合环+当前收盘、w=1..3；`_chgOfWindow/_reboundFromWindowLow/_priceMaSlopeOf/max5sRiseOfLast/max10sDropOf` 逐分支一致（窗端点、逆扫 break、`minPrice>0`、`curMax||0`、空/非正价 null）。
6. **扫描/位置/锚 API**：`_scanRecentTicks` 单趟（可靠提取、`csWh` 严格 `>` 首达、rise `<=` 最近触谷、稳定排序升序）；`risePct5m/riseVel5m` 读 `_positions[_lastPositionKey].buyTime`（`Number()||0`）、`rsCut=max(now-300000,buyTs)` 无仓 Infinity、门槛/分母钳；`priceBack` 锚 API lowercase 写 / raw `state.tokenAddress` 读、`!token→false`、`Number.isFinite(vs)`、Math.min 含 NaN 传播、`<=10` 含 10、重 mark 复位、clear 删键；`compute_price_back_to_almost_launch` 返回 `Option<i64>`，无锚/大写 raw miss→null。
7. **processTick 交错序**：step11 block gap 环 → step19 router（trader 层 lower-case 查 9 址表，含 GMGN 子集，只买）→ 34.1a `_relPriceTrend.push` → 34.1b dip hook（no-op）→ 34.2 `_tradedBlockPrices`（T4a 不动）→ 34.2b/c `max5s/max10s` latch → 34.2d `_pruneRelPriceTrend` → 34.2e 回调位 → 34.8 块收盘链 → 36 `_recentTicks` push+prune → 39 quiet → 40 burst → 41 lastTickAt(Math.max)+gap → 42 substantial → 43 build/emit。与 spec §1.3/JS 实测逐条一致；直接路径 wallet 段（step31）先于价格段写点与 quiet，defer 段由 `applyWalletTick` 恰计一次。
8. **编码/补丁**：`EXTRA_STATE_FIELDS` 覆盖 spec §8.1 全部字段；`encode_state_field`/`patch_state_field` 双向支持 41 个 T4b 字段，camelCase 键（`tailBuyEx/endSell/latchHold/othersBuy/buyTime` 等）、`$jsMap` 数值键保序、`$jsSet/$jsNumber/$jsUndefined`、惰性字段三态；`_positions` 保留额外字段原样（T4f 扩展不改形状）。`t4b_units::state_t4b_fields_patch_and_encode_roundtrip` + 20 fixtures 状态快照 + 独立探针验证。
9. **错误/emit**：`emitFactors===false` 不构建不 emit；`emitFactors` 非 false 默认开；`applyWalletTick` 无 state 抛 `[FA] applyWalletTick: token … 无 state——价格段必须先行（processTick deferWallet）` 且不增 `walletDeferredApplied`；无效 token/timestamp 返回 null；patch/get 白名单外字段抛错，文案与 JS harness 一致。
10. **`Vec<Value>` 占位字段**：`_recentTicks/_activityEvents/_relPriceTrend/_blockRiseRing` 等仍 `Vec<Value>` 但读取统一经 `prop_number/value_to_number/prop_truthy/prop_strict_finite_*`（JS ToNumber/truthy/Number.isFinite 语义）；运行时 push 用 `jsnum::encode_number`；patch 原样保存并按编码协议输出。规范输入下语义与编码均与 JS 一致（探针覆盖 `$jsNumber`/`$jsUndefined`/null/普通数值）；仅存在下列 typed 边界（§5.5）。
11. **静态扫描/依赖/隔离**：`rust/crates/richer-fa/src/` 禁用项 0 命中；无 DB/网络/系统钟/新服务依赖；`cargo tree -p richer-fa --depth 1` 仅 `richer-core/indexmap/serde/serde_json`；`src/` 无 fixture ID/地址/期望常量硬编码；无 `#[ignore]`、无 fixture `jsOnly/skip` 标记。

---

## 3. T4a 回归与其他 crate

- `t4a_all_fixtures_parity` 32/32 PASS（3065 ops/17 events），重算 32 文件字节不变；`t4a_fixture_projection_metadata_matches_keys` PASS。
- `t4a_units` 23/23 PASS（含 `encode_patch_roundtrip_helpers`、`js_math_max_semantics_no_expect`、`lazy_state_fields_preserve_null_vs_undefined`、`lazy_holder_tokens_initialize_independently`、`flap_p0_fingerprint_missing_null_and_cache_hash` 等）。
- 61/23 key probe：`fa-t4a-keys-001` 61、`fa-t4a-encode-001` 61、`fa-t4a-keys-prefilter-001` 23/23/61；`t4a_units::t4a_key_lists_hashes_and_probe` 更新为 143 键（T4a+T4b+渐进），preFilter 出窗仍 23；全字段状态 `fa-t4a-state-001`、编码往返 `fa-t4a-encode-001` 全过。
- 测试改动审查：`t4a_fixtures_parity.rs` 仅增 slice 参数；M1-T4a slice 下 `getFactorKeys` 不再断言「恰 61」（因 Rust 现已恒返回 143），改为校验 T4a+渐进全部在场后归一化输出 61；**T4b slice 下严格断言 143 键**（`t4a_fixtures_parity.rs:753` / `t4b_fixtures_parity.rs:796`），且 T4a fixtures 的 61 键期望仍由 fixture 对拍。`t4a_units` 仅把 61→143、event factors 38→120 的期望随 T4b 键集更新，行为断言未削弱。
- 其余 crate：workspace 全绿（266 passed / 0 failed / 1 ignored），见 §1.1。

---

## 4. 研发报告越界点核对

### 4.1 `_walletEvents` / `_firstBigBuyer` 最小写点（T4b 在 `wallet.rs` 补实现）

**JS 对照**：
- JS `_applyWalletAggregation` T225 `_walletEvents`（L3766–3772）：`if (walletAddr && bnbAmount > 0) { push({ts:tick.timestamp,w:walletAddr,buy:isBuy===true,bnb:bnbAmount}); cut=tick.timestamp-fp.quietExitActiveWinMs; 头扫 while(ts<cut) 到首个不满足即停；splice(0,i) }`。
- JS `_applyWalletAggregation` T214 `_firstBigBuyer`（L3879–3881，位于 `if(walletAddr){ if(tokenAmount>0){ ... if(isBuy){ ... } } }` 内）：`if (!state._firstBigBuyer && bnbAmount >= fp.firstBigBuyerMinBnb) state._firstBigBuyer = { wallet: walletAddr, tokens: tokenAmount };`。

**Rust 对照**（`e073de03:rust/crates/richer-fa/src/wallet.rs:49`、`:126`）：
- `_wallet_events`：`walletAddr Some && bnbAmount > 0` 才 push，`buy` 为 bool、`bnb` 为归一 `bnbAmount`；600s 裁剪按数组头部 `while ts < cut` 停于首个未出窗行后 `drain(0..i)`；字段/顺序/编码（`WalletEvent` camelCase）与 JS 一致。
- `_first_big_buyer`：位于 `if wallet_addr { if token_amount > 0.0 { ... } }` 内，条件 `is_buy && is_none() && bnb_amount >= first_big_buyer_min_bnb`，写入 `{wallet,tokens}`；与 JS 逐条件一致。
- 放置位置：`_walletEvents` 在 Rust wallet 段最顶（JS 在 `_totalTrades++`/`_slowDevBuyRing` 之后，先于 `_bcRing`/bundle/K 组）；两者只读写自身字段，不依赖同段其它 T4a/T4b 状态，顺序无可观测差异；`_firstBigBuyer` 位于 holder 计数更新之后、K 组之前，与 JS 相同。

**与 spec 的归属差异**：spec §1.3 #10 / §3 表 / §8.6 Q3 写「`_walletEvents` T4f 写、T4b 不写」「`_firstBigBuyer` T4d/T4f 写、T4b 只读」，而实现由 T4b 写了这两点。**核对结论**：与 JS 逐条件一致，无越权侵入 T4d/T4f 其它字段；独立探针 P4（直推真实钱包）/P5（交错 defer）/P16（随机流）证明若删除，直推路径 quietExit 五键会与 JS 不符（dev fixtures 多数用极大 `quietThresholdMs` 或 patch 种子规避了依赖，覆盖不足；独立探针补上）。**处置建议（非阻塞 T4b 功能验收，但 T4d/T4f 开工前必办）**：由 Lead 在 ledger + T4b/T4d/T4f 切片 spec 签字确认「这两处生产写点归 T4b，T4d/T4f 不再重复实现」；否则后续切片会重复 push/双计。

### 4.2 `currentVsLaunchPct` 恒 None（T4c/T4h 未接线）

- `rust/crates/richer-fa/src/t4b_factors.rs:127`：`let current_vs_launch_pct: Option<f64> = None;`，随后 `compute_price_back_to_almost_launch(None, &state.token_address, &mut anchors)`。
- JS 全量 `buildFactorMap` 中 `currentVsLaunchPct` 只要 `state._relPriceBnb > 0` 即非 null（实测单笔可靠 tick 后为 11.21），因此 JS 在锚存在时会推进 `minVsLaunch` 并可能输出 0/1，而 T4b Rust build 在「有锚 + 有可靠价」场景与 JS 不一致。**这是 spec 明示的分片边界**（§1.3 #12、§5.15、§8.6 Q2：T4b 接受 None/T4h 接线及 `fa-t4h-cheat-anchor-001`/CD381 验收），非 T4b 缺陷；`fa-t4b-priceback-001` 已按 spec 覆盖 JS 可达 null + 锚 API + Rust helper 真值表。**T4h 必须接线并用集成 fixture 验收 0/1 与 min 推进副作用。** 需注意：T4h 接线时不要误用 `currentVsLaunchPct` 的 key 缺失语义；T4c 需按 JS L10736–10750 实现（含 `_relFirstPriceBnb` 兜底、`_minRelPriceBnb || _firstBuyPriceBnb` 地板）。

### 4.3 neededKeys / subset 未实现（T4i）

- `lifecycle.rs:379-391`：`build_trigger_factor_map(token, now, Some(_))` 返回 `Err(FaError::UnsupportedNeededKeys)`；harness 两边（JS/Rust）均拒绝非 null neededKeys（M1-T4i 范围）。
- `activity.rs` / `t4b_factors.rs` 已按 §4.5 落了 `_needSet/_needSplit/need_any/need` 占位辅助（全部调用方当前恒传 `None`），`SUBSET_FAST_T4B_KEYS` 36 键常量存在且与 JS `_SUBSET_FAST_KEY_LIST ∩ T4B` 精确一致；`factor_map.rs:297` 的 `debug_assert_eq!(factors.len(), T4A_KEYS.len() + T4B_KEYS.len())` 仍假定恒发 120 键。**T4i 需实现慢路径/子集快路径、neededKeys 时 T4b 占位接线、更新该 debug_assert 与 getFactorKeys 全量 490 验收。** 非 T4b 阻塞。

### 4.4 `Vec<Value>` 等状态表示

- 语义与编码对规范输入无差异（见 §2.10）；`_quietExitSnap/_walletEvents/_firstBigBuyer/_positions` 已强类型且 camelCase 编码；运行时 push 均走 `jsnum::encode_number`；`_blkFlow` 强类型 `IndexMap<i64, BlockFlow>` 保序；`_actBlockTs` `Option<IndexMap<i64,i64>>` 保序；`_walletFirstSeenTs` 保序。
- 对象键顺序在 `serde_json::Value` 内可能按排序输出（与 JS 插入序不同），`compare_json` 键序无关，已由全部 fixtures/探针验证；若未来有外部消费者按原始 JSON 字符串比较状态快照需注意（非文本比较协议，非阻塞）。

---

## 5. 差异清单（区分 blocking / 非阻塞）

### Blocking

**无**（在 M1-T4b 验收口径内：82 键完整/默认/行为/fixture 对拍/独立探针/边界/错误/编码/静态红线全部通过；T4a 无回归；workspace 全绿）。

### 非阻塞遗留 / 协调项

| # | 项 | 证据/最小反例 | spec 依据与建议 |
|---|---|---|---|
| N1 | **跨切片归属**：T4b 实现了 spec 归 T4f/T4d 的 `_walletEvents`/`_firstBigBuyer` 生产写点（`wallet.rs:49/126`） | 与 JS 逐条件一致；独立探针 P4/P5/P16 依赖并通过；若删除直推 quietExit 必偏离 JS；dev fixtures 多数用极大 quiet 阈值或 patch 种子规避 | 非功能阻塞；**T4d/T4f 开工前须 Lead 在 ledger + 相关切片 spec 签「写点归 T4b，后续切片勿重复实现」**，否则有双计风险 |
| N2 | `currentVsLaunchPct` 恒 None（`t4b_factors.rs:127`） | JS 单可靠 tick 即非 null（实测 11.21）；有锚+有价时 JS 会推进 min 出 0/1，Rust build 暂不推进 | spec §1.3#12/§5.15/§8.6 Q2 明示延至 T4c 接线 + T4h `fa-t4h-cheat-anchor-001`/CD381；T4b `priceback` fixture 仅覆盖可达 null/锚 API/helper 单测。按 spec 非阻塞 |
| N3 | neededKeys/subset 面未实现（`lifecycle.rs:390` 抛 `UnsupportedNeededKeys`；`factor_map.rs:297` debug_assert 120） | JS/Rust harness 均显式拒绝非 null neededKeys；M1-T4b 无 neededKeys fixture | spec §4.5/§8.5#8 归 T4i；T4i 接线时须同步占位/子集与 490 键总验收 |
| N4 | **提交版 parity 测试 rounded 精确断言仅 3 键（均 T4a）**：`t4b_fixtures_parity.rs:1128` `STRICT: [&str;3]` | QA 在干净快照临时副本扩到 40 键（含全部 T4b rounded/Math.round 键）后 20 仓内 + 19 探针全部位级 PASS；说明当前实现正确但测试未锁死 | spec §8.5#3 要求 rounded 键精确十进制；建议后续把 T4b rounded 键补入 `STRICT`（非阻塞，功能已独立验位级一致） |
| N5 | T4a 测试严格键集放松：`t4a_fixtures_parity.rs:794` 在 M1-T4a slice 下不再断言 sorted==61，而是校验 T4a+渐进在场后 `sorted = union`（61）；`t4a_units.rs` 期望改 143/120 | 因 Rust `get_factor_keys` 现恒返回 143（T4b 实现后）；T4b slice 仍严格 `sorted==143` 且 fixture 期望 61 键对拍通过 | 可接受的回归适配；建议保留说明（非阻塞） |
| N6 | **typed 边界**：tick 缺 `block_number`/`log_index` 键时，JS `_activityEvents.bn/li` 存原始 `undefined` → 状态快照 `{"$jsUndefined":true}`；Rust `FaTick` typed Option 存 `null` | 最小反例 `/tmp/qa-typed-boundary/qa-typed-missing-bn.json`：Rust 对拍报 `_activityEvents[0].bn/li type-mismatch js={"$jsUndefined":true} rust=null`；**因子输出一致**；显式 `null` 时双方一致（全部仓内 fixture 用 null 或数值） | spec §2.1/§1.4#11/Q6 明确 `FaTick` typed、fixture 只喂规范数值；不阻塞。若真实 collector 行可能缺键且需状态快照逐位一致，后续在采集/E2E 层统一补键或记录 divergence |
| N7 | **typed 状态 patch 边界**：非法 patch 形状会被强类型解码归一，JS 保留原值——`_positions` 值非对象（如 `null`）→ Rust `{}`；`_firstBigBuyer.tokens:null`→Rust NaN(`$jsNumber:"NaN"`)；`_quietExitSnap.big:null`→Rust 0（因子 quietExitBigBuyers 0 vs JS null）；`_walletEvents` 字符串 `ts/bnb`→Rust 转数（快照 string vs number）；非惰性数值状态字段 patch null→0 | JS 直接探针输出已记录（`_positions:$jsMap[["p",null]]`、`_firstBigBuyer:{tokens:null}`、`quietExitBigBuyers:null`、`_walletEvents` ts 字符串） | spec §8.1 约定 patch 种子 canonical（`_positions` 最小 `{buyTime:number}`、`_walletEvents`/`_firstBigBuyer`/`_quietExitSnap` 数值布尔形状）；生产写点 canonical。非阻塞 typed 边界，建议在 §8.1/§8.6 登记 |
| N8 | **非整数 factorParams**：`netBuyWinTrades/LongTrades` 为小数（如 2.5）且事件数足够时，JS `for (let j = Math.max(0, len - 2.5); …) evts[j].buy` 抛 `TypeError: Cannot read properties of undefined (reading 'buy')`；Rust `flow.rs:24 tail_start` 截断为整数索引继续计算 | Node 复现：3 笔事件 + `netBuyWinTrades:2.5` → JS THROW；Rust 不抛 | spec 未定义小数 count 语义；config 未校验；属畸形参数非阻塞。建议 T4i/配置校验阶段明确整数约束，或文档登记 |
| N9 | 其它非规范 tick/状态 typed 边界：tick `block_number/log_index` 为浮点/NaN/字符串→Rust i64 截断/None（JS Number/NaN）；`_walletEvents` 缺 `w` 键→JS undefined vs Rust null；`_relPriceTrendLastPruned` 缺 ts 键→Rust 省略键 vs JS `$jsUndefined`；非惰性数值状态字段 null | 源码审计（`encode.rs` 类型解码、`activity.rs:445-470`、`momentum.rs`） | spec Q10/§8.1 canonical 输入；非阻塞 |
| N10 | **工作区并行会话**：验证期间出现未提交 T4c 文件（`t4c_factors.rs` 等）并改动 T4b 测试文件，导致当前工作区就地 `cargo test` 不能编译 `richer-fa` | 本报告所有结论基于 `git archive e073de03` 干净快照；`git diff e073de03..HEAD -- rust/ scripts/ test/ src/` 为空（之后并行会话改动仅在工作区未提交） | 非 T4b 缺陷；提醒后续 QA 必须隔离快照；并行会话提交前需自行修绿 T4a/T4b 回归 |

---

## 6. 可复核记录（临时路径，未入库）

- 干净快照：`/tmp/qa-t4b-clean`（`git archive e073de03`）；独立 target `/tmp/qa-t4b-target`。
- 独立探针 runner：`/tmp/qa-t4b-probes.cjs`；探针 fixture：`/tmp/qa-t4b-probes/`（19 文件 / 2237 ops）。
- 重算目录：`/tmp/qa-t4b-clean-recompute`（T4b 20）、`/tmp/qa-t4a-clean-recompute`（T4a 32）。
- 声明边界反例：`/tmp/qa-typed-boundary/qa-typed-missing-bn.json`（预期 FAIL，2 diffs：`_activityEvents[0].bn/li`）。
- 关键复跑命令：

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /tmp/qa-t4b-clean
CARGO_TARGET_DIR=/tmp/qa-t4b-target cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline -- --nocapture
CARGO_TARGET_DIR=/tmp/qa-t4b-target cargo test --manifest-path rust/Cargo.toml --workspace --offline
RICER_FA_T4B_FIXTURES=/tmp/qa-t4b-probes CARGO_TARGET_DIR=/tmp/qa-t4b-target \
  cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline --test t4b_fixtures_parity t4b_all_fixtures_parity -- --nocapture
```

---

**最终结论：PASS（M1-T4b 验收通过；无 blocking 缺陷；非阻塞遗留与跨切片协调项见 §5，其中 N1 需 Lead 归属签字以保护 T4d/T4f 语义）。**
