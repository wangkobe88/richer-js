# QA 预审报告：M1-T4b（richer-fa 82 键：活跃度/流量/静默/burst/块窗/动量）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/launch-price.js` 为空
- 当前工作区 HEAD：`87e62291`（审阅期间并行会话推进；语义基线文件未变）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4b-spec.md`（1110 行）
- 上游参照：`factor-aggregator-plan.md`（§4.F1 / §5.2 / §6）、`M1-T4a-spec.md`、`docs/rust-migration/design/crate-dependency-adjudication.md`、`rust/crates/richer-fa/src/*`（T4a 已实现骨架，commit `beb0f0c6`）
- 方法：逐节对照 JS 源码、plan/注册表/现有 fixture harness 与单测源码，独立运行零 DB/零网络 JS 探针与测试；只写本报告，不改其它文件，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4b-spec.md` | **NEEDS-FIX** | 82 键清单/sha、`_activityFactors`/tiny/netBuy/blkNet/动量纯函数/quiet·burst/gap·substantial/块链的公式与写点主链经逐项核对与 JS 一致，自报偏差基本真实；但存在**跨路径等价断言与 JS 不符**（quietExit 定格时序、tradesNetBuy 尾窗到达序）、**跨切片所有权冲突未签**（T4b 声称实现 T4c/T4e 标注的状态与纯函数）、**验收范围未定**（rise 需 `_positions` 种子、priceBack 0/1 需 T4c+T4h）、**三个最小数值例错误**、**测试锚事实错误与基线红未标注**、以及默认 fixture 空态文本与实测不符。 |

> **实测要点**：T4b 82 键清单与 plan §5.2 / JS `getFactorKeys()` / `pointtype-arm-matrix.json` 完全一致（0 多 0 少），sha256 实测 `e0ea6a6d…c1b1b6`；9 切片并集 490 及全量 sha `07d95b24…539` 一致；空 state 下 82 键全部在场（默认值与 §4 一致，`quietExit*` 全为 `null`）；§5.16 的 14 个 factorParams 与硬编码常量逐值一致；`_SUBSET_FAST_KEY_LIST` 36 键、`_TRIGGER_CHEAP_KEY_LIST` 17 键逐键一致。**公式主体未发现误抄**，问题集中在边界/例子/测试锚/跨路径语义与跨切片治理。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 键集、sha 与默认值（零 DB / 零网络）

| 探针 | 实测结果 |
|---|---|
| plan §5.2 T4b 块解析 | 82 键，去重 82，sha256 = `e0ea6a6d230eea52bcb6805f1bde10147bdfc0da70c3407780d9a7b67cd1b1b6` |
| spec §1.1 列表解析 | 82 键、顺序与 plan 逐项相同，sha 同上 |
| `new FourMemeFactorAggregator({}).getFactorKeys()` | 490 键，sha256 = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`（spec §1.1 声明一致） |
| T4b 82 键 ⊆ JS `getFactorKeys()` | 0 缺失 |
| T4b 82 键 ⊆ `pointtype-arm-matrix.json.factorKeys.keys` | 0 缺失 |
| T4a 38 + T4b 82 + 渐进 23 | 143 键，去重 143（无重叠；§8.5 第 2 条自洽） |
| `registerToken(createdAtMs=T0,totalSupply=1e9)` 后空 state `buildFactorMap(T0+60000)` | 82 键全部 `hasOwnProperty` 为真；`quietExitBigBuyers/EndWithSell/LatchHoldPct/OthersBuyBnb/TailBuyBnbEx/VsLaunchPct` 全为 `null`（非 0）；`quietSpanMs/burstStallMs/max5sRisePct/max10sDropPct/crashSpeedPctPerSec/tradesRouterPct=0`；`anchorTickIsBuy=0`、`buyTickBnb=null`；其余与 §4 一致 |
| `_SUBSET_FAST_KEY_LIST` ∩ T4b | 36 键，与 spec §4.5 L413 列出的 36 键逐键相同 |
| `_TRIGGER_CHEAP_KEY_LIST` ∩ T4b | 17 键（与 §6 L950 声明一致） |
| §4 逐键行覆盖 | 82 行编号 1–82 与 §1.1 顺序逐键一致（0 缺 0 重） |

### 0.2 独立 JS 探针（反例证据）

| 探针 | 实测结果 |
|---|---|
| `quietExitVsLaunchPct` 高开例（fourmeme 常量 `4496173469e-18`、首买 `5e-9`、出口 `4.7e-9`） | `parseFloat((100*(4.7e-9/CONST-1)).toFixed(2))` = **`4.53`**（非 spec §4.2 #37 L341 的 `4.54`；上游测试 `_test_signal_source_factors.cjs` 标题也写 4.54，但断言实际是 `parseFloat(...toFixed(2))` 即 4.53） |
| `max10sDropPct` 10s 边界（100@1s → 价格@11s） | `64@11s` → **`36`**；`70@11s` → **`30`**。spec §4.4 #70 L384 写「100@1s→64@11s 恰10s→30」自相矛盾（30 对应 70；64 对应 36；测试 `_test_max10s_drop_factor.cjs` A5 用的是 `100→70`） |
| `tradesRouterPct` 例（dev 0.6 + router 0.6 → 普通买 0.6） | 实测：dev 0.6 + router 0.6 → `50`；再加普通买 0.6 → **`33.33`**（0.6/1.8），非 spec §4.2 #63 L367 的 `66.67`。`66.67` 来自测试 C3 的 `1.2 router / 0.6 普通`（1.2/1.8） |
| `quietThresholdMs=-10000` + 乱序旧 tick（T0+100s 后到 T0+95s） | `state._quietSpanMs = -5000`，且 `_quietExitSnap` 被创建（`tailBuyEx=0.2`）→ spec §4.2 #38 L342「旧 tick ts-prev 为负不触发」「含 0/负→任何非负 gap 触发」不完整：阈值为负时负 gap 也可触发，`quietSpanMs` 可为负 |
| 未知平台（`platform=null`）+ 首买可靠价 `5e-9` + `_quietExitPriceBnb=4.7e-9` | `quietExitVsLaunchPct = null`（`_floorLaunchPriceBnb(null, …)` 返回 null，不回退首买价）→ spec §4.2 #37 L341 的「无锚（未知平台且首买价无）→null」表述易被实现为「未知平台但有首买价则用首买价」 |
| `markCheatGateEvaluated('0xAbC', 60)` + 大写 token state 构建 | `getCheatGatePriceAnchor('0xAbC'/'0xabc')` 均返回 `{minVsLaunch:60}`（写入 lowercase），但 `buildFactorMap('0xAbC')` 的 `priceBackToAlmostLaunch = null`（raw lookup 未命中）→ 大小写 quirk 真实 |
| 直推 vs 乱序 defer（同事件集；`netBuyWinTrades=2`，事件 buy1.0@1s, buy0.5@2s, sell2@3s） | 直推 `tradesNetBuyRatioShortWin=-300, tradesNetBuyShortWinBnb=0.5`；乱序 apply（sell 先入环）→ `100, 1.5`。**尾窗键按到达序选样，不是浮点尾差，跨路径不收敛** |
| 直推 vs defer（价格段全跑完再 apply 全部 wallet；quiet 60s 场景） | `quietExitBigBuyers/EndWithSell/LatchHoldPct/OthersBuyBnb/TailBuyBnbEx` 直推=`1,1,80,0.1,0.1` vs defer=`0,0,null,0,0`（quiet 定格发生在价格段、当时 `_walletEvents/_firstBigBuyer/_walletNetTokens` 尚未被 wallet 段填充）；`quietExitVsLaunchPct=11.21`、`quietSpanMs=71000`、`quietSurge*=0.45/1` 两路一致 |

### 0.3 独立运行 JS 单测锚

| 测试 | 结果 | 备注 |
|---|---|---|
| `_test_activity_window_factors.cjs` | 49 通过 / **1 失败（exit 1）** | 仅 H1 源码锁失败（正则找不到 `_activityFactors(state, now)`——现行签名为三参）；A–G/L 行为全过 |
| `_test_activity_window_multi.cjs` | 24/24 | — |
| `_test_anchor_tick_chain_order.cjs` | 23 项全过 | — |
| `_test_netbuy_window_factors.cjs` | 44 通过 / 0 失败 | — |
| `_test_tiny_buy_crowd_arm.cjs` | 38 通过 / 0 失败 | — |
| `_test_split_buy_arm.cjs` | 21 通过 / 0 失败 | — |
| `_test_uptrend_cognition_factors.cjs` | 75 通过 / 0 失败 | — |
| `_test_mm_late_type.cjs` | 20 通过 / 0 失败 | — |
| `_test_signal_source_factors.cjs` | 73 断言全过（exit 0） | J 只测 quietExit 4 键 + surgeSell，**未断言 `quietExitOthersBuyBnb`** |
| `_test_burst_wave_factors.cjs` | 19 通过 / 0 失败 | — |
| `_test_quiet_hold_low_turnover_type.cjs` | 17 通过 / 0 失败 | — |
| `_test_mm_tail_quiet_arm.cjs` | 8 通过 / **5 失败（exit 1）** | A1/B1/C1/C3 版本号/臂表源码锁红；D1 在最终门臂列表 deepEqual 处失败（新臂集合变化），其前 T4b 键值断言通过 |
| `_test_max10s_drop_factor.cjs` | 24 通过 / **1 失败（exit 1）** | 仅 D4 源码锁红（要求写点紧邻 push，实际中间插有 `_updateDipState`/块链）；A/B/C/E 行为全过 |
| `_test_fa_backtest_speedups.cjs` | 7 通过 / 0 失败 | — |
| `_test_price_ma_slope.cjs` | 10/10 | — |
| `_test_rebound_from_low5s.cjs` | 19 通过 / 0 失败 | — |
| `_test_traded_block_chg.cjs` | 13 通过 / 0 失败 | T4c 键，spec 声明不重放 |
| `_test_fa_early_trades_factors.cjs` | 20 通过 / **1 失败（exit 1）** | 仅 F5 源码/状态锁红（state 仍有 `_earlyBuyBnb/_earlyFamousBuyBnb`）；A–E 行为全过 |
| `_test_gmgn_router_share.cjs` | 7 通过 / 0 失败 | — |
| `_test_mm_heavy_sell_pressure_arm.cjs` | 16 通过 / 0 失败 | — |
| `_test_mm_recent_block_rise.cjs` | 11 通过 / 0 失败 | — |
| `_test_high_hold_gap90_arm.cjs` | 11 通过 / **3 失败（exit 1）** | C1/D1/D2 注册表/模板 `?v=505` 锁红；A1–A5 全过 |
| `_test_high_hold_gate_arms.cjs` | 58 通过 / **9 失败（exit 1）** | C2/C3/C5/E7/F5/G7/H5/I7/J7（新臂/版本/模板锁；E7 被新臂 `hhr_price_vs_mean180_low` 抢先命中）；B4b 通过 |
| `_test_fourmeme_fa_factors.cjs` | 42 通过 / 0 失败 | 测试实际调用 `git show 7cbbdee`（当前 repo 可跑） |
| `_test_recent_ticks_scan.cjs` | 25 通过 / 0 失败 | — |
| `_test_early_pullback_hold_refined_factors.cjs` | 16 通过 / 0 失败 | — |
| `_test_cheat_gate_engine.cjs` | 181 通过 / 0 失败 | CD381 覆盖 null/0/1/重锚 |
| `_test_backtest_trigger_factor_subset.cjs` | 18 通过 / 0 失败 | — |
| 补充：`_test_stall_sell_leg.cjs` | 134 通过 / 0 失败 | **B 段是 `idleSecSinceLastSubstantialTick` 的专门 FA 单测**（0.01 门/累计/卖向/探针），spec 漏列 |
| 补充：`_test_dust_padded_crowd_arm.cjs` | 40 通过 / 0 失败 | **E2/E4 直接验 FA `buyCount60s/tinyBuySharePct60s` 两端口径与 60s 边界**，spec 漏列 |
| 补充（plan 列而 spec 未提）：`_test_burst_cooldown_exit.cjs` | 28 通过 / 0 失败 | 其 FA 段属 `_bcRing/_bcArm`（`_bcRing: null` 初值/T4f），非 T4b 的 burst 波键 |
| 补充（plan 列而 spec 未提）：`_test_leg_gap_split_shape.cjs` / `_test_wash_wallet_arm.cjs` | 13 / 24 通过 | 分别属 T4c/T4a/T4d 键，非 T4b 实现 |

---

## 1. 已核对一致（无需修改的部分）

1. **键清单/sha/覆盖**：plan §5.2、spec §1.1、JS `getFactorKeys()`、`pointtype-arm-matrix.json` 完全一致；§4 82 行逐键一一对应；空态 82 键全在场且默认值与 §4 逐键一致（见 §0.1）。
2. **参数/常量**：§5.16 的 14 项 `FACTOR_PARAM_DEFAULTS`（`activityWinMs 10000`、`activityWinLongMs 360000`、`quietThresholdMs 60000`、`quietExitActiveWinMs 600000`、`quietExitTailWinMs 180000`、`firstBigBuyerMinBnb 0.3`、`substantialTickBnb 0.01`、`crashSpeedWindowMs 10000`、`crashSpeedMinDtMs 3000`、`riseMinTicks 8`、`riseMinElapsedMin 0.1`、`netBuyWinBlocks 20`、`netBuyWinTrades 20`、`netBuyWinLongTrades 100`）与 JS L793–940 逐值一致；硬编码常量（0.05、3、0.0029/0.049/60000、30000/60000、30000、300、20、30000、10000、300000、10、各环上限）与 JS 一致。
3. **§5.1 `_activityFactors`**：逐行核对 JS L7244–7413：`_needSet/_needSplit` 键集、W15/30/60/90/300 嵌套累加先于 cutoff、cutoff 为 `e.ts >= cutoff`（闭下界无上界）、anchor `(ts,bn,li)` 定序与 `el >= anchorLog`、`anchor15sMaxBuyBnb` 严格 `>`、`buyTickBnb` 原值/`Number.isFinite`/`>0`、tail 4/6s、split 第二遍 perW 插入序与 `n>=3`、各 `toFixed` 位数与 null/0 语义、`_needSet=false` 占位均准确。
4. **§5.2 `_tinyBuyCrowdFactors`**：L6279–6295 逐行一致（`Number(e.bnb)`、`>=0.0029`、`<0.049`、无上界、0 笔 count=0/share=null）。
5. **§5.3–5.5**：`_pruneRecentTicks`(L6237–6244)、`_pruneActivityEvents`(L6254–6265，floor=max(short,long,32)、`<= floor+32` 早退、cutoff=max(2×win,long)、严格 `<`、maxCut 保尾)、`_pruneRelPriceTrend`(L6467–6484，`<=64` 早退、2×`CHG_LONG_TREND_WINDOW_MS`=600000、严格 `<`、保存 `lastCut` 且 `price>0`)、`_netBuyWinFactors`(L8073–8095)、`_blkNetBuyRatioPct`(L8105–8119) 与 §5.4/5.5/5.12 公式一致。
6. **§5.6 动量纯函数**：`_chgOfWindow`、`_reboundFromWindowLow`、`_priceMaSlopeOf`、`_max5sRiseOfLast`、`_max10sDropOf`、`_max5sRiseOf` 参考实现均与 JS L362–374 / 386–398 / 578–594 / 602–618 / 629–641 / 643–657 逐分支一致（含窗端点、断流冻结、逆扫 break、`minPrice>0` 守卫、负 curMax 保留）。
7. **§5.7–5.11**：
   - quiet 状态机 L3133–3153、`_snapshotQuietExit` L6988–7020（hi=上一 lastTickAt、act/tail 窗、`e.ts>hi` 跳过、latch/`endSell` 严格 `>`、`Math.round` 舍入式）逐行一致；
   - burst 状态机 L3160–3174 一致；
   - `lastTickAt`（Math.max）L3178–3179、gap 统计 L3187–3198（`>=` vs `>`、`tradeCount-1>20`、`gapSec>=300`）、足额水位 L3206–3220（55s 严格 `>`、cum 清零/startTs、`>=` 触发）一致；
   - 钱包段写点 L4090–4128（`_activityEvents` 原始 bn/li、`_blkFlow` `>96` 删 `<=max-64`、`_actBlockTs` `size>64` 用 `max(ts,lastTickAt||0)-60000`、`_walletFirstSeenTs` min、`_noteFollowCrowd` 位置、prune 传 `tick.timestamp`）一致；
   - 块链 L3029–3087（块切换结算、`_blockRiseRing` 当笔 ts 剪 30s、`_blockCloseRing` ≤4、同块 close/high/intraDrop 含等值→0 quirk）一致；
   - `_tradedBlkWin*` L3362–3379 一致。
8. **§5.13–5.15**：`crowdWallets30s` L11121–11131（`e.ts>now` 跳过、`e.bn==null` 跳过、组先建后加钱包、`toFixed(6)`）；`_scanRecentTicks` L6504–6534 与 crash/rise 读点 L9976–10021（buyTs/rsCut、csWh 严格 `>` 首达、rise `<=` 最近触谷、稳定排序、分母钳 0.1、raw 输出）；`priceBackToAlmostLaunch` L12037–12052 + anchor API L12221–12239 均一致。
9. **§4.5 占位行为**：`_needSet/_needSplit/_needAny/_need/_scan/fast-list` 对 T4b 键的占位规则与 JS 一致（36 fast-list 键已实测核对；fast list 外 46 键回落慢路径），仅有两处笔误见 §3。
10. **§1.4/§8.6 自报偏差真实性**：逐项实测/源码核对为真——
    - `_relPriceTrend.push`/prune 与块收盘链被 T4a spec §5 步 34.1/34.8 标 `[T4c]`/`[T4c/e]`（T4a L606、L611），而 T4b 键直接依赖（JS L2861/L2886/L2888/L2889、L3029–3087）；
    - `priceBackToAlmostLaunch` 算子在 L12037–12052，依赖 T4c 键 `factors.currentVsLaunchPct`（L10736）与 T4h 模块级锚（L1120/L12221–12239）；
    - `quietExit*` 依赖 T4f `_walletEvents`（L3765–3772）与 T4d/T4f `_firstBigBuyer`（L3879–3881）；
    - `risePct5m/riseVel5m` 依赖 `_positions/_lastPositionKey`（L9979–9981），无仓/无 buyTime 恒 null；
    - `_cheatGatePriceAnchor` 大小写 quirk 真实（L12224 `toLowerCase` 写 vs L12041 raw lookup，探针复现）；
    - `ALMOST_LAUNCH_PCT=10`（L1128）与注释 `=20`（L12033）不一致；`CHG_TREND_WINDOW_MS`（L124）仅注释提及、实际 prune 用 2×`CHG_LONG_TREND_WINDOW_MS`（L6473）；JS 无 `_buildFraction`，`crowdWallets30s` 为 L11121 内联 IIFE；`_max5sRiseOfLast` 为生产写点（L2886）；`_activityEvents.bn/li` 存原始值而 `_blkFlow/_actBlockTs` 用 Number 后有限值（L4090、L4092–4118）；`maxBlockDropPct` raw 发射而 rise/recent/blockDrop 均 `toFixed(2)`；`_pruneActivityEvents/_pruneRecentTicks` 本体由 T4a 提供（Rust `state.rs:362/383` 已实现）。
11. **跨切片接口存在性**：`richer-core::fa_shared_constants`（9 址 `AGGREGATOR_ROUTER_ADDRS` + `GMGN_ROUTER_ADDR` + `is_*`）、`launch_price::floor_launch_price_bnb`、`jsnum::{to_fixed,round,parse_float,number_to_string}` 均已落盘；T4a `state.rs` 已预留 T4b 所需全部字段；`richer-fa/Cargo.toml` 已含 `indexmap`。
12. **测试锚文件名**：§8.3/§9 列出的 28 个测试文件全部存在。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. §2.5/§8.2 的跨路径等价断言与 JS 行为不符（quietExit 定格时序 + tradesNetBuy 尾窗到达序）

**位置**：spec §2.5 L224–232（尤其 L228–231）、§8.2 L981（`fa-t4b-window-001`）、L987（`quietexit-001`）、L995（`defer-order-001`）、§8.5 L1062/L1075。

**JS 事实（探针证据见 §0.2）**：

1. **`tradesNetBuyRatioShortWin/LongWin`、`tradesNetBuyShortWinBnb` 本质上是到达序尾窗**（JS L8078–8085 取 `Math.max(0, len-M)..len-1`；源码注释亦明示「尾 N 笔按到达序」）。乱序 `applyWalletTick` 改变 `_activityEvents` 到达序后，尾窗选中的事件集合可以完全不同（探针 `netBuyWinTrades=2`：直推 `-300 / 0.5` vs 乱序 apply `100 / 1.5`），这不是浮点容差可吸收的差异。spec L231「集合/计数/整数/布尔与 rounded 键在相同事件集下应一致」与 §8.2「乱序终态（整数/rounded 精确）」对该三键不成立；`_pruneActivityEvents` 按到达序从头部裁也会使两种路径的保留集合不同（旧行插尾滞留）。
2. **`quietExitBigBuyers/EndWithSell/LatchHoldPct/OthersBuyBnb/TailBuyBnbEx` 定格于 quiet 触发瞬间（价格段）**：`_snapshotQuietExit(state, ts)` 在 price 段调用（JS L3133–3146），读取当时已写入的 `_walletEvents/_firstBigBuyer/_walletNetTokens`。defer 两阶段下 wallet 段尚未回推（或仅部分回推）时，快照内容永久冻结为「当时实际态」，之后 `applyWalletTick` 不会重算。探针（先跑完所有 `processTick(deferWallet:true)` 再 apply 全部 wallet）直推 `1,1,80,0.1,0.1` vs defer `0,0,null,0,0`。§2.5 L226–229 的「价格段 vs 钱包段」键清单未列 `quietExit*`，且 §8.2 L995 要求整数/集合/rounded 键一致——对 quietExit 快照键不成立（`quietExitVsLaunchPct`/`quietSpanMs`/`quietSurge*` 则两路一致，因它们在 price 段取价/累加）。
3. `applyWalletTick` emit 时 `_buildFactorMap(state, tick.timestamp)`（JS L4422）用的是**该 deferred tick 自己的旧 ts**，不是最新 now：乱序回推时 as-of 键（`act*` 窗口闭下界无上界会多纳、`crowdWallets30s` 上界会漏掉 later 事件、`recentMaxBlockRisePct`/`idle*`/`secSinceLastLongTickGap`/`quietSurgeSec`/`burstWaveSec`/`crashSpeedPctPerSec` 以旧 now 现算）在 wallet 段 emit 的值可与最终 `buildFactorMap(latest now)` 不同；§2.2 L194 已提到 `tick.timestamp`，但 §2.5 L229「更新为含当前 tick 的值」与 fixture 断言需按该事实分别对拍。

**要求修改**：
- 把 T4b 82 键按跨路径性质分三类写清：(a) 直推≡defer（同链序 apply）且 order-independent；(b) 仅浮点累加序差异（容差，rounded 档避开十进制 tie）；(c) 结构上路径相关——`tradesNetBuy*`（到达序尾窗）、`quietExit*` 快照五键（quiet 定格时 wallet 态，含 defer 时点差）、无坐标 tick 的 `anchorTickIsBuy/buyTickBnb`（到达序）。
- §8.2 `window-001`/`defer-order-001`/`random-*` 必须**逐臂以该臂真实 JS 运行期望对拍**，不要对 (c) 类键断言直推≡乱序 defer；至少单独列出允许差异清单及原因（并与 JS 源码行号绑定）。
- 在 §2.5/§5.7 明确：quiet 触发时 `_quietExitSnap` 定格后不再随 `applyWalletTick` 重算（含 `_firstBigBuyer` 未建/`_walletNetTokens` 滞后的冻结结果）；fixture 必须按实际 op 时序（先 process 全部再 apply / 交替 apply）分别录制。
- `fa-t4b-momentum-001`/`window-001` 对 `defer` 双 emit 的期望须按 JS 事件记录逐条取（`events` 顺序与两次 now 不同属预期）。

---

### B2. 跨切片所有权冲突未获签，且 JS 精确交错序未写成可执行契约

**位置**：spec §1.3 L137–143、§8.6 Q1 L1084；对撞：T4a spec §5 步 34.1（L606）与 34.8（L611）标 `[T4c]`/`[T4c/e]`；plan §6 T4c 范围（L344–346）明确列 `_chgOfWindow`/`_reboundFromWindowLow`/`_max5sRiseOf*`/`_max10sDropOf`/`_priceMaSlopeOf`/`_pruneRelPriceTrend` 与 `_relPriceTrend` 原料。

**问题**：
1. 仅 T4a spec 的槽位标签被 spec 反驳，**plan §6 的 T4c 范围同样把这些纯函数/写点划给 T4c**；spec 只引用了 plan §4.F1 的 `_pruneRelPriceTrend` 作为理由。若 Lead 不明确签「T4b 实现、T4c/T4e 只读」，会出现 T4b/T4c 双写 `_relPriceTrend`/动量纯函数、T4b/T4e 双写块收盘链。必须同步修订 plan/ledger/T4c/T4e 切片 spec（本 spec 不改 JSON 也要在 §6/§8.5 留「Lead 签字 + 对应切片 spec 修订」门项）。
2. **顺序未写精确**：JS `priceReliable` 段实际顺序是（L2861→L2889）：
   `_relPriceTrend.push` → `_updateDipState`(T4g) → `_tradedBlockPrices` 链(T4a) → `_max5sRisePct=_max5sRiseOfLast` → `_max10sDropPct=_max10sDropOf` → `_pruneRelPriceTrend` → `_trendRunMaxPrice` 回调族(T4c)。
   T4a spec 把 34.1（含 max5s/max10s/prune/回调）排在 34.2（`_tradedBlockPrices` 链）之前，与 JS 实际交错不同（当前两者无数据依赖，但 T4g/T4c 回填后顺序敏感，且 T4a Rust `process_tick.rs` 目前只落了 34.2）。spec L141 仅说「顺序必须按 JS」而未展开该序，建议逐条编号列出各钩子槽位与属主（同 T4a §5 方式）。
3. T4b §1.3 第 9 条（L148）把 `_pruneActivityEvents` 列入「wallet 段写点」，但 Q11（L1094）又说函数本体归 T4a；应改为「调用点（本体 T4a `state.rs:383`）」以免被理解成 T4b 重写第二份。

---

### B3. 独立对拍范围/状态类型未定：`risePct5m/riseVel5m` 与 `priceBackToAlmostLaunch` 的 fixture 在 T4b 内不可闭环；harness 需具体扩展项

**位置**：spec §1.3 L150–151、§8.1 L968–972、§8.2 L992–993（momentum/priceback）、§8.5 L1060/L1075/L1077、§8.6 Q2 L1085/Q4 L1087。

**问题**：
1. `fa-t4b-momentum-001`（L992）要求测 `risePct5m/riseVel5m` 的「种子持仓（buyTime）/无仓 null/样本<8/riseMinElapsedMin 钳」，`fa-t4b-priceback-001`（L993）要求测 mark(60)→0 / 回落≤10→1 / 重锚 / mark(null) / 清锚。但：
   - Rust T4a `state.rs:243` `_positions: Vec<()>` 是占位类型；`_positions/_lastPositionKey` 不在当前 `encode.rs` patch 支持内；Q4 允许把非 null rise 测试「或延至 T4f 集成对拍」。
   - `priceBackToAlmostLaunch` 的 0/1 依赖 T4c 的 `factors.currentVsLaunchPct`（T4b 不实现）与 T4h anchor API；Q2 允许只验无锚 null。
   这造成 §8.5「82 键逐键对拍」与 §8.2 fixture 清单口径矛盾：T4b 可独立验证的只有 rise 恒 null/无锚 null。**须 Lead 明确二选一**：(a) T4b 落最小 `_positions` 种子结构（并更新 state.rs/encode.rs patch 白名单）+ T4h anchor 接口（可无 T4c 注入时只验 null/锚推进副作用），或 (b) §8.5 明确豁免 `risePct5m/riseVel5m` 非 null 与 `priceBackToAlmostLaunch` 0/1 至 T4f/T4h 集成验收，并把 `fa-t4b-momentum-001`/`priceback-001` 范围收窄。
2. **harness 具体缺口**（§8.1 L968–972 只写「或增加 slice 参数」）：
   - `scripts/rust-parity/fa-t4a-fixture-harness.cjs` 当前 `T4A_KEYS` 硬编码 38 键、`projectFactors` 只投影 T4a、`getFactorKeys` 对全量路径硬断言 `expectedSorted.length !== 61`（L450–456）——T4b 必须参数化为 `T4a∪T4b`（或 82）投影与 143 键期望，否则所有 T4b fixture 在录制时就抛错；
   - 需新增 `pruneRelPriceTrend` op（`_pruneRelPriceTrend(state, now)`）、按 §8.1 扩展 `ALL_STATE_FIELDS`、以及 Rust `encode.rs::patch_state_field`/state 快照对新字段（`_quietExitSnap`/`_blkFlow` Map/`_actBlockTs` 等）的双向编解码；这些应在 spec 中列为具体改动清单而非「建议」。
3. `fa-t4b-default-001`（L980）与 §8.5 L1077 要求空态 quietExit「0/null」，但探针为空态六键**全 null**（非某些 0）；见 B6。

---

### B4. 规范表内最小数值例错误（会被实现者/fixture 复核当作 oracle）

| 位置 | 现文 | JS 实测 | 修正 |
|---|---|---|---|
| §4.2 #37 L341 | 高开票四舍五入 `4.54` | **`4.53`**（`4.7/4.496173469=1.045333…`） | 改 4.53；上游 `_test_signal_source_factors.cjs:298` 标题也误写 4.54（断言本身是表达式 4.53），fixture 录制以 JS 真值为准 |
| §4.4 #70 L384 | `100@1s→64@11s 恰10s→30` | `64@11s → 36`；`70@11s → 30` | 改为 `70@11s→30`（或 `64@11s→36` 并另列 70 例）；与测试 A5 对齐 |
| §4.2 #63 L367 | dev 0.6 + router 0.6 → 50；随后普通买 0.6 → `66.67` | 普通买 0.6 后 = 0.6/1.8 = **`33.33`**；`66.67` 需 router=1.2、普通=0.6 | 改为「router 1.2 + 普通 0.6 → 66.67」或普通买后写 33.33 |

### B4b 边界/空值语义精确化（同属规范表，须改）

1. **§4.2 #37 L341 null 列**："无锚（未知平台且首买价无）→null" 易误导。实测（§0.2）：`platform=null` 即使 `_firstBuyPriceBnb>0`，`_floorLaunchPriceBnb(null, firstBuy)` 仍返回 null → 输出 null；`firstBuyPrice` 只是地板第二参，**不能单独成锚**。正确表述：`floor == null`（`_perTokenLaunch` 非正/`_resolveLaunchPriceBnb` 返回 null 且 `launchPriceBnb<=0`）或 `floor<=0` → null；仅 fourmeme/flap 常量或注入的 `launchPriceBnb>0` 才产生分母。
2. **§4.2 #38 L342**：`quietThresholdMs` 可覆盖为 `0/负`，但原文「旧 tick ts-prev 为负不触发」仅在 `quietThresholdMs>0` 成立。实测 `quietThresholdMs=-10000` + 旧 tick（gap=-5s）：`-5000 >= -10000` 触发 quiet，`_quietSpanMs=-5000` 且 `_quietExitSnap` 被创建（snapshot 含旧 tick 与前一笔，因 `e.ts<=hi` 不排除等于 hi 的前一笔）。须注明该 quirk；或 fixture 明确禁负阈值（但 spec 自己声称支持）。

### B5. 测试锚事实错误、漏列与基线红未标注（QA 重放会误判）

**位置**：§4.2 #35 L339、#47 L351、§8.3 L1005–1032（尤其 L1013/L1016/L1022/L1027）、§8.5 L1062、§13 L1109。

1. **#35 `quietExitOthersBuyBnb`**：§4.2 L339 锚写「`_test_signal_source_factors` J 源码/公式」、§8.3 L1013 写「J（quietExit 快照五键 + surgeSell）」——实测 `grep quietExitOthersBuyBnb test/_test_*.cjs` 仅命中 `_test_fourmeme_fa_factors` 键白名单与 `_test_point_type_router`（外部输入），**没有任何 JS 单测断言 FA 输出 `quietExitOthersBuyBnb`**；`_test_signal_source_factors` J 只断言 big/tailBuyEx/endSell/latchHold（4 键）+ surgeSell。必须删除「J 五键」表述，并明确 `fa-t4b-quietexit-001` 为首个真值断言（建议同时在 JS 侧补一条最小断言或 fixture 必含）。
2. **#47 `idleSecSinceLastSubstantialTick`**：§4.2 L351 写「无专门 FA 单测（需 fa-t4b-substantial-001）」——实测 `test/_test_stall_sell_leg.cjs` **B 段**（B1a–B1d/B2a/B2b，L116–149）就是 FA 水位键专门单测（0.01 恰线、卖向累计、两笔 0.006 累计 38→28、探针收键），134/0 全过。应把 `_test_stall_sell_leg.cjs` 加入锚点/§8.3（新 fixture 只需补 55s 窗、`setSubstantialTickBnb` 关闭、Math.max 防回拨）。
3. **§8.3 漏列 plan 明确要求的 `_test_dust_padded_crowd_arm.cjs`**：E2/E4 直接测 FA `buyCount60s/tinyBuySharePct60s` 两端口径与 60s 边界（40/0 通过）；应补入 §8.3/§13。plan 列的 `_test_burst_cooldown_exit.cjs`（FA 段属 `_bcRing/_bcArm`→T4f，非 T4b 键）、`_test_leg_gap_split_shape.cjs`（T4c 键）、`_test_wash_wallet_arm.cjs`（T4a/T4d 键）应在 spec 中说明「不属 T4b 行为重放」以免验收口径分歧。
4. **基线红未标注**：§8.5 L1062「§8.3 表格所有 T4b 行为段通过」若按整文件重放会失败，实测基线红：
   - `_test_activity_window_factors.cjs` H1 源码锁红（`_activityFactors(state, now)` 三参变更）；
   - `_test_mm_tail_quiet_arm.cjs` A1/B1/C1/C3 版本/臂表红、D1 最终门臂列表 deepEqual 红（其前 T4b 键值断言通过）；
   - `_test_max10s_drop_factor.cjs` D4 源码锁红；
   - `_test_fa_early_trades_factors.cjs` F5 源码/状态锁红（`_early*` 字段仍在）；
   - `_test_high_hold_gap90_arm.cjs` C1/D1/D2 注册表/模板版本红；
   - `_test_high_hold_gate_arms.cjs` C2/C3/C5/E7/F5/G7/H5/I7/J7 红（E7 已被新臂抢先命中；B4b 绿）。
   必须在 §8.3 逐行标注「可重放行为段 vs 基线红/源码锁（改 Rust 结构断言）」及哪些只用 fixture 重放，否则 QA 无法区分实现的回归与基线陈旧。
5. **§8.5 L1062 `_test_fourmeme_fa_factors`「不依赖历史 commit」**：该 JS 测试实际在进程内调用 `git show 7cbbdee:src/services/FourMemeFactorAggregator.js`（L147/L1034），只是当前 repo 有该 commit 才通过。应改为「Rust fixture/重放不得依赖 `git show`；JS oracle 录制时固定当前基线输出与 sha」。

### B6. `fa-t4b-default-001` 与空态默认值实测不符（§8.2 L980）

- L980 同句既把 `quietExit*` 列入「为 null」，又在后面写「`buyCount60s,tradedBlkWin*,quietExit snap` 等为 0」；实测空态：`buyCount60s=0`、`tradedBlkWin30s/60s=0`，但 `quietExitBigBuyers/EndWithSell/LatchHoldPct/OthersBuyBnb/TailBuyBnbEx/VsLaunchPct` **全为 null**，`quietExitSnap` 自身 null。`quietSurgeSec/burstWaveSec` null；`quietSurgeBuyBnb/SellBnb`、`burstWaveBuyBnb/SellBnb/BuyN` 0。请把该句改为逐组精确清单（直接以 §0.1 实测表为准），避免 fixture 写手按错期望。

---

## 3. 非阻断勘误与细节建议

1. **helper 行号结束位置含后续 JSDoc（不误导演进分支，但「JS 行号」不精确）**：
   - §1.2 L113 / §5.6：`_chgOfWindow` 实为 362–374（非 385）；`_reboundFromWindowLow` 386–398（非 416）；`_max5sRiseOf` 578–594（非 601）；`_max5sRiseOfLast` 602–618（非 628）；`_max10sDropOf` 629–641（非 642）；`_priceMaSlopeOf` 643–657（非 670）。
   - §1.2 L127–129 / §5：`_pruneRecentTicks` 6237–6244（非 6243）；`_pruneActivityEvents` 6254–6265（非 6266）；`_tinyBuyCrowdFactors` 6279–6295（非 6303）；`_pruneRelPriceTrend` 6467–6484（非 6486）；`_scanRecentTicks` 6504–6534（非 6544）；`_snapshotQuietExit` 6988–7020（非 7022）；`_activityFactors` 7244–7413（非 7431）；`_netBuyWinFactors` 8073–8095（非 8094）；`_blkNetBuyRatioPct` 8105–8119（非 8128）。起始行全部准确、分支无误抄。
2. **§4.5 笔误**：L402「但多项窗/锚/尾窗/**split 计算本身仍执行**」——JS 中 split 第二遍在 `if (_needSplit)` 内，`_needSplit=false` 不执行（只是返回 0/null）；L407 键名 `tradesNetBuyRatioShortWin/ShortWinBnb/LongWin` 应为 `tradesNetBuyRatioShortWin / tradesNetBuyShortWinBnb / tradesNetBuyRatioLongWin`；L410 `boundFromLow5sPct` 应为 `reboundFromLow5sPct`。
3. **§1.4 第 8 条**：`_test_fa_backtest_speedups.cjs` 实际自带参考实现 `max5sRiseRef`（L35–36），并不调用 FA 内部 `_max5sRiseOf`；「保留供参考对拍」措辞不准确。
4. **§2.3 / Q9 舍入键与累加序**：spec 同时声明「浮点累加序有尾差」与「rounded 键精确」；对由 `_activityEvents` 求和后 `toFixed(2/4)` 的键（`actAvgTradeBnb/actTradersPerBnb/actNewTradersRatio/splitBuy*Bnb90/quietExit*latchHold/tailBuy*` 等）跨乱序到达理论上可能落在十进制 tie 翻边。fixture 选值应避开 tie，或对 rounded-from-float 键也允许 compare 容差并在 spec 明确。
5. **§2.5 `applyWalletTick` emit 的 now**：已在 §2.2 写了 `tick.timestamp`，建议在 §2.5 也补一句「乱序 deferred 的 wallet 段 emit 以该旧 tick ts 为 as-of，as-of 键可与最终 build 不同；events 逐条期望由 JS 录制」，避免 fixture 误按最新 now 手算。
6. **§8.2 L982** 「恰 now-15000/60000/90000/**300001**」建议明确为「now-W 计入、now-W-1 排除（含 W=300000/300001）」；另 `fa-t4b-momentum-001` 可显式加 `_pruneRecentTicks` 边界（64/300s）用例（harness 已有 op，但 fixture 清单未点名）。
7. **§8.5 第 3/7 条**：第 3 条「编码 §9.1 同 T4a」应写「T4a §9.1」（本 spec 编码在 §8.1）；第 7 条要求 `emitFactors:false` 不构建不 emit、`applyWalletTick` 无 state 抛错且不增 `walletDeferredApplied`，但 §8.2 清单无对应 T4b fixture；建议显式复用 `fa-t4a-emit-off-001`/`fa-t4a-errors-001` 或补 T4b 版本（至少断言 82 键事件为空）。
8. **§8.3 行 L1013「D（quiet 四键）」**：D 实际断言 `quietSpanMs/quietSurgeBuyBnb/quietSurgeSec` 三键（`quietSurgeSellBnb` 在 J）。
9. **§8.1 L971** 状态白名单扩展已核对覆盖 T4b 所需全部字段（`_recentCumBnb/_recentCumStartTs` 已在 T4a harness DEFAULT，`_recentTicks/_activityEvents` 已在 T4a EXTRA）；建议注明对应 Rust `encode.rs` patch/快照也需同步扩字段，以及 `_positions` 的类型决定（见 B3）。
10. **§8.1 L969** 投影建议明确选「T4a∪T4b=120 键」还是 82 键（推荐 120 键，顺带保 T4a 回归）；并注明 `getFactorKeys` 探针在有 preFilter 实例上会只剩 23 键（T4a §2.5 实测），T4b fixture 的 `getFactorKeys` 用例应限空实例（preFilter=null、feed off）。
11. **§7/L956 措辞**：「唯一与停用/后续注入耦合的键是 priceBackToAlmostLaunch」与其后 `risePct5m/riseVel5m`、quietExit 依赖 T4f/T4d 写点的说明并列，建议改为「主要耦合键」以免读者漏看 rise/quietExit。
12. **§8.3 `_test_signal_source_factors` J 标题 4.54** 为上游陈旧标签（断言是表达式 4.53）；spec 引用其数值时不要照抄标签。

---

## 4. Fixture / harness 独立对拍能力评估

**总体**：§8.2 的 16 组 fixture 设计覆盖面较好——82 键均有对应场景（默认、window、multi、anchor、tiny、netbuy-router、quiet-burst、quietexit、gap-idle、substantial、block、blockwin-gap、momentum、priceback、params、defer-order、random），状态白名单扩展字段（§8.1 L971）经核对覆盖 T4b 全部读写字段，codec 支持 `$jsMap/$jsSet/$jsNumber/$jsUndefined` 且 harness 已有 `registerToken/processTick/applyWalletTick/buildFactorMap/buildTriggerFactorMap/getTokenState/patchTokenState/setSubstantialTickBnb/pruneRecentTicks/pruneActivityEvents` 等 op。**但独立对拍仍缺以下必须项**：

1. 按 B1 重写 `defer-order`/`window-001` 的跨路径断言：逐臂 JS 录制期望，不要求 `tradesNetBuy*` 与 quietExit 快照键直推≡乱序 defer；并在 fixture 场景中分别设计「价格段全跑完再 apply」「交替 apply」「乱序 apply」三种时序（尤其 quietExit 定格时刻）。
2. 按 B3 决定 `risePct5m/riseVel5m` 非 null 与 `priceBackToAlmostLaunch` 0/1 是否留在 T4b；若留，需明确 `_positions/_lastPositionKey` 种子结构（Rust state/encode）与 T4h anchor API；若不留，§8.2/§8.5 明示延至 T4f/T4h。
3. 按 B5 增补：`quietExitOthersBuyBnb` 首个真值断言（现 JS 无用例）、`_test_stall_sell_leg` B、`_test_dust_padded_crowd_arm` E2/E4、`emitFactors:false`/`applyWalletTick` 抛错复用/新增 fixture、`pruneRecentTicks` 边界、以及逐行标注基线红重放范围。
4. harness 改动落到可执行清单：`T4A_KEYS`/`projectFactors`/`getFactorKeys` 的 slice 参数化（143 键、120 或 82 键投影）、新 op `pruneRelPriceTrend`、`ALL_STATE_FIELDS` 扩展、Rust `encode.rs` 新字段 patch/快照；`fa-t4a-fixture-harness.cjs` 当前硬断言 61 键（L450–456）与 T4a 投影会阻断 T4b fixture 录制。
5. `fa-t4b-quietexit-001` 场景需明确 `_firstBigBuyer` 未建/已建两分支、`_walletNetTokens` 负/零 rounding（`Math.round(-0.5)` 产生 `-0`）、`quietExitOthersBuyBnb` latch 剔除与累加序；`quietExitVsLaunchPct` 补「未知平台 + 首买价非零仍 null」用例与「`launchPriceBnb>0` 注入」用例。
6. `fa-t4b-random-*` 需显式排除或编码非有限输出（`graduationAnchorBnb=0` 等）、固定 seed、并说明 random factorParams 下 `quietThresholdMs<=0` 的负 gap quirk（若纳入随机域）；同时随机 200–500 tick 会必然触发 `tradesNetBuy*` 尾窗差异，不得按直推≡乱序 defer 断言。

---

## 5. 未决风险

1. **外部依赖闸门未闭**：`richer-core` 叶子 QA 报告（`docs/rust-migration/gates/qa-m1-core-leaves-verification.md`）结论为 **FAIL**（jsnum BigInt 比较 B1/B2；另有 N1 parse_int/radix、N3 BigInt 隐式转数裁定项）。T4b 的 rounding 全链依赖 `richer-core::jsnum::{to_fixed,round,parse_float,number_to_string}`；核心 QA 的 100k 位级 fuzz 对这几条路径为 0 diff，但整体 `richer-core` 叶子验收未 close，T4b 验收前须由 Lead 明确「B1/B2 修复并重验」或「T4b 仅依赖已验路径并记豁免」。
2. **T4a 实现/工作树状态**：T4a 已落 commit `beb0f0c6`（27 fixtures/2964 ops 0 diff）；审阅期间工作区 `rust/crates/richer-core/**` 有并行会话未提交修改。T4b 开始前应按红线 15 固定目标提交并在工作树内打印版本；T4a/T4b 的 state.rs 强类型替换需确保 T4a 27 fixtures 不回退。
3. **未来切片协调**：T4c/T4e/T4d/T4f/T4h 的 spec 尚未落盘；若 B2/B3 的归属与验收范围不在本 Gate 前签字，后续会重复实现或互相改写状态。
4. **跨路径 fixture 噪声**：如 B1/§3.4 所述，尾窗到达序与 rounded-from-float 的十进制 tie 可能在随机 fixture 中制造非实现性 diff；需在 fixture 设计/比较规则上明确。

---

## 6. 结论与放行条件

**`M1-T4b-spec.md`：NEEDS-FIX。**

82 键清单/sha、默认参数、公式主体、写点与顺序（除 B2 的精确交错书写）、§1.4/§8.6 自报偏差均已核对准确，可作为实现基础；但以下 **6 项 blocking** 必须在 rust-dev 开工与 fixture 录制**前**修正并由 Lead 签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | 跨路径等价断言错误：`tradesNetBuy*` 到达序尾窗、`quietExit*` 快照 deferred 定格时序；§2.5/§8.2 须分三类键并按逐臂 JS 期望对拍 | spec L224–232、L981、L987、L995、L1062 |
| B2 | 跨切片所有权冲突（`_relPriceTrend` push/prune、动量纯函数、块链）与 plan §6 T4c / T4a 34.1·34.8 冲突；须签字+修订 T4c/T4e 并写清 JS 精确交错序；`_pruneActivityEvents` 调用点/本体措辞 | spec L137–148、L1084；T4a L606/L611；plan L344–346 |
| B3 | `risePct5m/riseVel5m`（`_positions` 种子/状态类型）与 `priceBackToAlmostLaunch` 0/1（T4c+T4h）验收范围未定；harness 改 slice/投影/143 键/新 op/状态字段/Rust encode 清单须可执行 | spec L150–151、L968–972、L992–993、L1060、L1075、L1085、L1087 |
| B4 | 三处最小数值例错误（#37 `4.54→4.53`、#70 `64@11s→30` 应为 70 或 36、#63 普通买 0.6 后应为 33.33）；#37 未知平台 null 措辞、#38 负阈值旧 tick quirk 精确化 | spec L341、L342、L367、L384 |
| B5 | 测试锚事实错误（`quietExitOthersBuyBnb` 无 JS 单测、`_test_stall_sell_leg` B 是专门单测）、漏列 `_test_dust_padded_crowd_arm`/plan 文件归属、6 个含基线红的测试须逐段标注重放范围、`_test_fourmeme_fa_factors` `git show` 依赖说明 | spec L339、L351、L1005–1032、L1062、L1109 |
| B6 | `fa-t4b-default-001` 空态文本「quietExit snap 等为 0」与实测 `quietExit*` 全 null 矛盾；按实测表精确列出 | spec L980 |

> 修复上述项后，建议再做一次针对性复审（重点复核 B1/B2/B3 的修订文本与 harness 改动清单即可，无需重审全部公式）。

---

## 7. r2 复验（2026-12-24，commit `d5269f27`）

- 复验对象：`docs/rust-migration/specs/richer-fa/M1-T4b-spec.md`（1155 行），sha256 `03185d7c3dcc08299f0d6a9852baa70e171b2890a61bb2ff0329a204149d5b42`（与协调消息一致）
- 同步对象：`M1-T4a-spec.md`（工作树/仓库当前版）、`M1-T4c-spec.md`、`factor-aggregator-plan.md`、`tasks/M1-T4-fa-factor-aggregator.md`、`ledger.json`
- 方法：读 r2 全文与 T4a/T4c/plan 同步 diff；对照 JS 源码 L2861–2902/L3029–3087/L12037–12052/L12221–12239 与 Rust `encode.rs`/`state.rs`；独立 Node 探针复测数值例、空态 41/41、quietExit/tradesNetBuy 跨路径、负阈值 quirk、锚 API；复查测试锚与基线红原因。

### 7.1 复验结论摘要

| 项 | 复验结果 | 说明 |
|---|---|---|
| B1 跨路径三类键与 quietExit/tradesNetBuy 实测 | **基本闭合，残留分类重叠（见 R3）** | §2.5 L236–253 已补三类键与旧 now/定格/尾窗实测；所有数值与 Node 探针一致；但 (a)/(b)/(c) 列表仍有交叉（`tradesNetBuy*` 同时在 (b)(c)1；`quietSurge*`/`burst*` 同时在 (a)(b)） |
| B2 跨切片所有权与精确交错序 | **文档已闭合（流程门：Lead 签字 + T4e spec 落盘签收，已列入 §8.5 #10）** | T4b §1.3 L137–160、T4a L633–662、T4c L129/L140/L209/L446–449、plan L220–222/L346–350/L569–570、task card、ledger 全部一致；JS 实测序 `push→_updateDipState→_tradedBlockPrices→max5s→max10s→prune→回调`；T4c L494 散文漏列中间 `_tradedBlockPrices`（上方代码块已列全），建议补一句 |
| B3 验收/状态/harness 可实施性 | **部分闭合，尚有残留阻断（R1/R2）** | `_positions` 最小种子、priceBack 分片验收（T4b 锚 API+helper 真值表 / T4h full build 0/1）、harness slice/143 键/expectIds/新 op/encode 清单均已写；但锚 API 归属在 §1.2/§3/§5.15 标题/§8.4 仍有「T4h 归属/只接收接口」旧句；`computePriceBackToAlmostLaunch` 无 JS oracle 实现口径；helper 返回类型 `Option<f64>` 与 integer 0/1|null 不一致；`state_field_json` 函数名不存在（实际 `encode_state_field`） |
| B4 数值例/边界修正 | **闭合** | `4.53`、`70@11s→30`/`64@11s→36`、`33.33`/`66.67` 全部 Node 复测一致；#37 未知平台/launchPriceBnb 注入与 #38 负阈值 quirk 已写且实测一致 |
| B5 测试锚/基线红 | **基本闭合，残留说明错误（R4）** | 6 个基线红文件逐段标注与实测一致；补入 `_test_stall_sell_leg` B、`_test_dust_padded_crowd_arm` E2/E4；`quietExitOthersBuyBnb` 锚纠正；但 D4 基线红原因写错（实际是旧 push 字面量缺 `blk`，非中间插入）；netbuy C 乱序断言说明略失真 |
| B6 空态 41 null + 41 zero | **闭合** | Node 实测 82 键 = 41 null + 41 zero（0 个其它值），逐键集合与 §8.2 L1013 完全一致（仅 Markdown 反引号差异）；键集/sha 未变（`e0ea6a6d…c1b1b6`，全量 `07d95b24…539`） |

### 7.2 r2 独立探针记录（Node v23.4.0，零 DB）

| 探针 | 实测结果 | 对照 spec |
|---|---|---|
| `quietExitVsLaunchPct` 高开（fourmeme 常量、首买 5e-9、出口 4.7e-9） | `4.53` | §4.2 #37 L362：4.53（已修正） |
| 未知平台 + 首买 5e-9 + 出口 4.7e-9 | `null` | §4.2 #37：一致 |
| 未知平台 + `launchPriceBnb=6e-9` + 首买 5e-9 + 出口 4.7e-9 | `-6`（floor=min(6e-9,5e-9)=5e-9） | §4.2 #37：「按 min(launchPriceBnb,firstBuy) 出值」一致 |
| `max10sDropPct` 100@1s → 11s | `70@11s → 30`；`64@11s → 36` | §4.4 #70 L405：一致 |
| `tradesRouterPct` dev 0.6 + router 0.6 → +普通 0.6 | `50` → **`33.33`**；router 1.2 + 普通 0.6 → `66.67` | §4.2 #63 L388：一致 |
| 空态 `registerToken(createdAtMs=T0,totalSupply=1e9)` → `buildFactorMap(T0+60000)` | 82 键：41 null、41 0、0 其它；null/zero 集合与 §8.2 L1013 逐键相同；`quietExit*` 六键全 null | §8.2 L1013：一致 |
| 空态键集/sha | 82 键 sha `e0ea6a6d…c1b1b6`；JS `getFactorKeys()` 490 键 sha `07d95b24…539` | §1.1/§8.5 #2：一致 |
| tradesNetBuy 探针（`netBuyWinTrades=2`；B1.0@1s, B0.5@2s, S2@3s） | 直推：ShortWin `-300`、ShortWinBnb `0.5`、LongWin `-33.33`；乱序 apply（sell 先入环）：`100`、`1.5`、`-33.33` | §2.5 L248（c）1、§8.2 L1018：逐值一致 |
| quietExit 直推 vs defer（价格段全跑完再 apply 全部 wallet；exit=5e-9） | 直推 `big/endSell/latchHold/othersBuy/tailBuyEx = 1/1/80/0.1/0.1`；defer-all `0/0/null/0/0`；`quietExitVsLaunchPct=11.21`、`quietSpanMs=71000`、`quietSurgeBuyBnb=0.45`、`quietSurgeSec=1` 两路一致 | §2.5 L249、§8.2 L1020：逐值一致 |
| quietExit 直推 vs 交错 defer（每 tick process 后立即 apply；出口 tick 为 latch 钱包加买 0.6B） | `quietExitLatchHoldPct` 直推 `117.5` vs defer `80`；`big/endSell/othersBuy/tailBuyEx` 同（1/1/0.1/0.1） | §2.5 L249「可差 1 tick 的 latch/net 状态；_walletEvents 因 e.ts>hi 一致」：一致 |
| `quietThresholdMs=-10000`；先 T0+100s 再旧 tick T0+95s | `_quietSpanMs=-5000`；`_quietExitPriceBnb=4.9e-9`；`_quietExitSnap={big:0,tailBuyEx:0.2,endSell:0,latchHold:null,othersBuy:0.2}`（2 条 walletEvents 均入） | §4.2 #38 L363、§5.7 L745：一致 |
| 锚 API `mark('0xAbC',60)` / `getCheatGatePriceAnchor('0xAbC'/'0xabc')` / `clear` | get 对两种大小写均返回 `{minVsLaunch:60}`；clear 返回 `true` 后 get 返回 `null`；大写 state token 的 `buildFactorMap` lookup 为 `null`（raw miss） | §4.4 #82、§5.15：一致（helper 直调 oracle 见 R2） |

### 7.3 非阻断项复核

- **r1 §3 勘误**：helper 行号（L362–374、386–398、578–594、602–618、629–641、643–657；L6237–6244、6254–6265、6279–6295、6467–6484、6504–6534、6988–7020、7244–7413、8073–8095、8105–8119）已按实测修正；§4.5 `split 第二遍不执行`、键名、`reboundFromLow5sPct` 笔误已修；§1.4 第 8 条已改为 `max5sRiseRef` 自带参考；§3.4 舍入 tie 已在 §2.3 L217/§8.5 #3 写明；§2.5 已补旧 `tick.timestamp` emit；§7 已改「主要耦合键」；§8.2 已补 `_pruneRecentTicks` 边界与 `fa-t4b-emit-errors-001`；§8.5 已把 `_test_stall_sell_leg` B/`_test_dust_padded_crowd_arm` E2/E4 纳入。基本均已闭合。
- **T4b/T4a/T4c/plan 交错序一致性**：逐行核对 JS L2861–2902：
  `_relPriceTrend.push`(L2861) → `_updateDipState`(L2863) → `_tradedBlockPrices`(L2870–2884) → `_max5sRisePct`(L2886) → `_max10sDropPct`(L2888) → `_pruneRelPriceTrend`(L2889) → 回调族(L2894–2902) → RSI/5m/峰值(T4c) → 块链(L3029–3087)。
  T4a spec L633–662、T4b §1.3 L142–151、T4c spec L129/L140/L209/L446–449、plan L95/L221 全部一致；T4c L494 散文建议补上 `_tradedBlockPrices` 位于 push 与 max5s 之间（代码块已正确）。T4e 未落盘，已在 T4b L138/L160、T4a Q21、T4c、plan L368/L570、ledger 备注明确「落盘时签收」。
- **harness 可实施性（除 R2）**：`fa-t4b-fixture-harness.cjs`/T4a harness 参数化设计可行；确认当前 `executeFixture(def)` 单参、`T4A_KEYS`/`projectFactors`/`getFactorKeys` 硬编码 61 检查（harness L450–456）与 `ALL_STATE_FIELDS` 扩展点（L74/L464/L507）均如 spec 所述；`EXTRA_STATE_FIELDS`/`patch_state_field` 实际位置 `encode.rs:90/451`；状态白名单 41 字段在 JS `_createEmptyState` 全部存在（探针确认，0 缺名）；`_positions` 当前仅 `state.rs:239` `Vec<()>` 与 `state.rs:355` `.len()`，替换 `IndexMap<String, PositionSeed>` 改动面小。`T4A_KEYS∪T4B_KEYS=120`、143 键集合自洽。
- **测试锚基线红**：r2 表列 6 个基线红文件及原因（除 R4 的 D4 原因外）与 r1 实测一致；新增 `_test_stall_sell_leg`（134/0）、`_test_dust_padded_crowd_arm`（40/0）、排除的 `_test_burst_cooldown_exit`（28/0）/`_test_leg_gap_split_shape`（13/0）/`_test_wash_wallet_arm`（24/0）均与实测一致。

### 7.4 r2 残留阻断项（轻量文档/清单修正，修后可放行）

#### R1（B3 残留）锚 API 所有权仍自相矛盾 + helper 返回类型与键类型不一致

**位置**：
- 已正确写「T4b 实现锚 API」：§1.3 L159、§4.4 #82 L417、§5.15 L926–929、§7 L982、§8.2 L1026、§8.5 #10 L1120、§8.6 Q2 L1127。
- 仍残留旧归属/旧接口措辞：
  - §1.2 L134「锚 API（**T4h 归属**，T4b 键使用）」；
  - §3 导语 L259「（除模块级 `_cheatGatePriceAnchor` **属 T4h**）」；
  - §3 表 L309「`_cheatGatePriceAnchor`…**T4h API 写**；T4b 读」；
  - §5.15 标题 L916「priceBackToAlmostLaunch 与锚 API（**T4h 接口**…）」；
  - §8.4 L1096「唯一模块级锚 `_cheatGatePriceAnchor` 属 `SharedFaState`（**T4h**），**T4b 只接收/调用接口**」（与 L1091 `price_back.rs` 注释「T4b implements」直接矛盾）。
- **helper 返回类型**：§5.15 L927 写 `compute_price_back_to_almost_launch(...) -> Option<f64>`，但 §4.4 #82 键类型为 `integer 0|1|null`、§8.2 L1026 真值表为 0/1；应统一为 `Option<i64>`/`Option<u8>`（或明确 `Option<f64>` 仅存 0.0/1.0 且编码为整数域，但建议沿键类型）。

**要求**：上述 5 处残留统一改为「T4b 实现锚 API（mark/get/clear）与 helper；T4h 负责把 `currentVsLaunchPct` 接线进 full build 并做 `fa-t4h-cheat-anchor-001` 集成验收」；helper 返回类型与 §4.4 #82 对齐。

#### R2（B3 残留）`computePriceBackToAlmostLaunch` 的 JS oracle 未定义；`state_field_json` 函数名不存在

**位置**：§8.1 L1001（新 op）、L1005（Rust encode 必改清单）、L1006（「所有期望由真实 JS 运行产生（禁手写）」）、§8.4 L1080（同样写 `state_field_json`）。

**事实**：
1. JS 基线没有可调用的 `computePriceBackToAlmostLaunch` / `compute_price_back_to_almost_launch`（`grep` 仅命中 L12047/L12050 内联赋值，无导出函数）；`FourMemeFactorAggregator` 只导出静态 `markCheatGateEvaluated/getCheatGatePriceAnchor/clearCheatGatePriceAnchor`。而 fixture 录制由 JS harness 执行 ops 生成 `expect`（`scripts/rust-parity/record-fa-t4a-fixtures.cjs` → `executeFixture`）；按现 spec 实现该 op 时，JS 侧没有「真实 JS 运行」可调，只能手写复刻 L12037–12052 逻辑（违反 L1006「禁手写」），且 raw 大小写 miss / `vs=NaN` 无法直接经 `buildFactorMap` 注入。须明确 JS oracle 实现（例如：op 定义受源码行锁的 JS 适配器；或真值表用例改由 `buildFactorMap` 配合 `patchTokenState`/锚对象构造期望并说明 `vs=NaN`、raw miss 的录制路径；或把 helper 真值表降为 Rust 单测并以 CD381/固定 JS 期望锚定并登记）。
2. Rust `encode.rs` 实际函数为 `encode_state_field`（L191）与 `patch_state_field`（L451），不存在 `state_field_json`；清单应改名（或明确新函数名）。
3. 补充（同区）：当前 T4a fixture 顶层无 `expectIds` 字段（查 `fa-t4a-default-001.json` 顶层键；recorder 仅日志里用 `expectIds` 计数），若按 §8.1 L1000 对「所有 slice」强制 `def.expect` 键集 ≡ `def.expectIds`，现有 T4a 27 个 fixture 会全部抛错；应写「仅 T4b/新 fixture 强制或为 T4a 回填/缺省跳过」。
4. 补充（编码形状）：§8.4 L1080 的 `QuietExitSnap{big,tail_buy_ex,end_sell,latch_hold,others_buy}` 与 `PositionSeed{buy_time}` 未明确快照 JSON 键名须保持 JS camelCase（`tailBuyEx/endSell/latchHold/othersBuy/buyTime`）；state 快照严格比较下会被 snake_case 序列化打挂，建议在 §8.1/§8.4 写明 serde rename（或手动编码键名）与 `_positions` 值形状。

#### R3（B1 残留）§2.5 三类键不是互斥划分

**位置**：§2.5 L245–248（及依赖它的 §8.2 L1028、§8.6 Q9 L1134）。

**重叠**：
- `tradesNetBuyShortWinBnb`、`tradesNetBuyRatioShortWin/LongWin` 同时列在 **(b)** L246（「尾窗集合相同时仅浮点」）与 **(c)1** L248（「结构上路径相关」）。虽然 (b) 带条件，但按字面同一键可被归两类，fixture 断言规则不唯一。
- `quietSurgeBuyBnb/SellBnb`、`burstWaveBuyBnb/SellBnb` 同时被 **(a)** L245 的 `quietSurge*`/`burst*` 通配与 **(b)** L246 点名收录。
- `quietExitOthersBuyBnb/TailBuyBnbEx` 的累加在 **(b)** L246 出现（「若快照时刻事件集相同」），而 `quietExit*` 五键整体在 **(c)2** L249；`tradedBlkWin*` 在 **(a)** L245 但 **(c)5** L252 给出了 `_actBlockTs` 裁剪时序反例。
- 建议：改为互斥三分（或给出优先级 `(c) > (b) > (a)` 并逐键只留一处）；所有 82 键逐键落一张 class 表（至少把通配展开），§8.2 defer-order 直接引用该表。

#### R4（B5 残留）D4 基线红原因写错 + netbuy C 说明失真

**位置**：§8.3 L1054（`_test_max10s_drop_factor` D4 行）、L1043（`_test_netbuy_window_factors` 说明）。

**事实**：
- `test/_test_max10s_drop_factor.cjs:196` 用 `src.indexOf('state._relPriceTrend.push({ ts, price: priceBnb });', iWrite - 2000)` 找写点；现行 JS L2861 是 `... push({ ts, price: priceBnb, blk: blockNumber });`（多了 `blk: blockNumber`），故 `iPush = -1`，L201 断言「写点须在 `_relPriceTrend.push` 之后」失败。**不是** spec L1054 写的「push 与 max10s 间插有 `_updateDipState`/`_tradedBlockPrices` 链」（即便插了，`indexOf` 仍能在 iWrite 之前找到旧字面量吗？不会，因为该测试要的是子串存在；当前字面量新增 `blk` 才是根因）。请更正基线红描述（仍属与本实现无关的源码锁陈旧，重放 A/B/C/E 不受影响）。
- `test/_test_netbuy_window_factors.cjs` C 段仅 4 笔事件（<20 短窗/100 长窗），尾窗集合相同，断言乱序==正序成立；§8.3 L1043 写「注意其『乱序』断言与 §2.5(c)1 一致：逐臂录期望，不要求尾窗收敛」易被误读为测试已覆盖尾窗不收敛；建议改为「C 段仅 n≤窗口、同尾集特例；不得外推 n>窗口 的乱序收敛（(c)1）」。

### 7.5 放行判断

- **B2 / B4 / B6 已闭合**；**B1 主体（实测值/三类事实）已闭合**、**B5 主体已闭合**（仅 R4 说明文字）。
- 仍有 **R1–R4 四项轻量残留**（均文档/清单级，不改公式与 82 键主体）需要在 rust-dev 开工与 fixture 录制前修正：R1 锚 API 归属/类型自相矛盾；R2 不存在的 `state_field_json` + `computePriceBackToAlmostLaunch` JS oracle 未定义 + T4a `expectIds` 兼容；R3 三类键非互斥划分；R4 D4 基线红原因与 netbuy C 说明错误。
- 因此 r2 复验结论：**NEEDS-FIX（轻度残留，R1–R4 修正后可放行；无需重审公式主体）**。修正并核对后，建议由 Lead 完成 B2 跨切片归属签字（§8.5 #10），并在 T4e spec 落盘时签收同一裁定。

---

## 8. r3 最终复验（2026-12-24，commit 698ad236）

**复验对象**：`docs/rust-migration/specs/richer-fa/M1-T4b-spec.md`，commit `698ad236`（`docs(rust-migration): M1-T4b spec r3 修订（R1-R4 闭合）`），1161 行；实测 sha256 = `cea385b2533bdfc823854460c4dce1026158cd0a421f01cf3ca6d1b05edfb944`（与协调者提供一致）。本轮只读核对 spec/JS/Rust 界面并以脚本解析表格，未改任何实现/其它文档。

### 8.1 R1 闭合：锚 API 归属与 helper 返回类型统一

- **归属统一为 T4b 实现锚 API**：L134、L159、L168、L258、L265、L315、L423、L922、L933–935、L977、L988、L1007、L1097、L1101–1102、L1133 全部一致写「T4b 实现 `markCheatGateEvaluated`/`getCheatGatePriceAnchor`/`clearCheatGatePriceAnchor` 与纯 helper；T4h 只做 full build 的 `currentVsLaunchPct` 接线与集成验收」；无旧「T4h 归属 API」残留（全量 grep `T4h` 逐条核对，仅保留集成验收范围）。
- **返回类型一致**：§5.15 L937 helper 签名 `compute_price_back_to_almost_launch(vs_launch: Option<f64>, token: &str, anchors: &mut ...) -> Option<i64>`，与 §4.4 #82 输出类型 `integer 0|1|null`、§5.15 L934「内部锚 `Option<f64>` → 返回 0/1/null」及 §8.6 Q2 一致。
- **验收切分明确且「不再延后」**：T4b 验收 = 真实 JS `buildFactorMap` 可达 null 用例 + 真实 JS static 锚 API 契约 + Rust helper 单测真值表；T4h 集成验收 = `fa-t4h-cheat-anchor-001`/CD381 full build 级 0/1 与 min 推进副作用（§5.15 L935、§8.2 L1032、§8.6 Q2 同文）。

### 8.2 R2 闭合：oracle op / expectIds 兼容 / encode 函数名 / camelCase

- **删除不存在的 JS oracle op**：§8.1 L1007 明确「不新增 `computePriceBackToAlmostLaunch`：JS 基线不存在该 helper 导出，禁止用 JS 侧手写适配器伪造 oracle」；T4b 新增 op 仅 `pruneRelPriceTrend` 与三个真实 JS static 锚入口。§5.15 L934、§8.2 L1032（`fa-t4b-priceback-001`）同步写「不设 JS 不存在的 helper oracle op」，null 用例由真实 JS `buildFactorMap` 录制，helper 0/1 真值表改 **Rust 单测**（固定 JS L12037–12052 表达式期望：60→0、8→1、10→1、10.01→0、重锚/清锚/NaN→0、大写 raw miss null），并登记与 `_test_cheat_gate_engine` CD381 锚定；`vs=NaN` 等 JS build 不可达分支仅 Rust 单测并注明。
- **expectIds 向后兼容既有 T4a 32 fixtures**：§8.1 L1000 列出顶层 `expectIds`，L1006 明确「仅对声明了顶层 `expectIds` 的 T4b/新 fixture 强制；已有 T4a 32 个 fixture 顶层无该字段 → 跳过该校验（或录制器回填），不得打断既有 T4a 27/32 fixtures」；§8.5 L1109 同款复述。
- **encode 函数名与 JSON 键名**：§8.4 与 §8.1 清单已改为实际 Rust 名 `encode_state_field`（L191）/`patch_state_field`（L451），不再有 `state_field_json`；明确快照 JSON 键保持 JS camelCase（`QuietExitSnap{big,tailBuyEx,endSell,latchHold,othersBuy}`、`PositionSeed{buyTime}`、`RelPricePoint{ts,price,blk}`、`BlockFlow{b,s}`、`BlockRiseEntry{ts,pct}`、`_walletEvents{ts,w,buy,bnb}`、`_firstBigBuyer{wallet,tokens}`），并要求 Rust 快照/补丁逐键往返单测。

### 8.3 R3 闭合：§2.5 三类键互斥单类表 47+22+13 = 82

- 用 Node 脚本独立解析 §2.5 表格行与 §1.1 编号清单：**a=47、b=22、c=13，合计 82、去重后 82**；表中键集与 §1.1 的 82 键**恰好相等**（missing=[]、extra=[]、dups=[]）。
- 表头与正文明确「优先级 `(c) > (b) > (a)`，每键仅此一列」「表格已展开全部 82 键」；r2 指出的 `tradesNetBuy*`、`quietSurge*`/`burst*`、`quietExit*`、`tradedBlkWin*` 重叠均已消解（各自只落一个类，其余类下不再点名）。
- 独立计算 §1.1 82 键 `sha256(sorted(keys).join("\n"))` = `e0ea6a6d230eea52bcb6805f1bde10147bdfc0da70c3407780d9a7b67cd1b1b6`，与 r1/r2 及 spec 声明一致（r3 未改 82 键清单）。
- §8.6 Q9 与 §8.2 `fa-t4b-quietexit-001`/窗口 fixture 已引用单类表规则（(a) 精确、(b) 浮点容差、(c) 逐臂实录且不得断言直推≡乱序 defer）。

### 8.4 R4 闭合：D4 基线红原因与 netbuy C 说明

- §8.3 `_test_max10s_drop_factor` 行已改为真实根因：现行 JS L2861 为 `push({ ts, price: priceBnb, blk: blockNumber })`（多 `blk`），测试 `:196` 搜索旧字面量 `state._relPriceTrend.push({ ts, price: priceBnb });` → `iPush=-1` 导致断言失败；不再误写「中间插入 `_updateDipState`/`_tradedBlockPrices`」，并仍标注为与本实现无关的源码锁陈旧（A/B/C/E 行为可重放）。
- §8.3 `_test_netbuy_window_factors` 行已改为「C 段仅 4 笔事件（n≤20/100 窗口）同尾集特例，乱序==正序成立；不得外推为 n>窗口 的乱序收敛（(c)1 尾窗按到达序）」；与 §2.5 (c)1 一致，不再误导测试已覆盖不收敛。

### 8.5 r3 未引入新问题

- 抽查 §4.1 #79/#80/#81/#82 数值、桶边界与 §4.4 #82 类型/默认值未变；§8.1 harness 改动（slice 参数表、getFactorKeys 143 硬断言、state 白名单、`PositionSeed` 种子、camelCase）可实施，且与 T4a 既有 harness/32 fixtures 兼容路径明确。
- 仅存流程性门项（spec §8.5 #10 已列）：Lead 对 §1.3 跨切片归属裁定签字并同步 `ledger.json`/`test-matrix.json`；T4e spec 落盘时签收同一裁定；另有 T4h 集成 fixture `fa-t4h-cheat-anchor-001`/CD381 按 spec 归 T4h/T4c 接线后的必过验收。这些不阻塞本片 spec 放行。

### 8.6 最终结论

**PASS**。R1–R4 全部闭合，无 blocking 项；82 键清单与 sha 未变，§2.5 单类表 47+22+13 互斥完备，R1 返回类型 `Option<i64>` 与 §4.4 #82 一致，R2 已删除不存在的 oracle op 且 `expectIds` 兼容既有 32 个 T4a fixtures，R4 基线红说明已更正。建议 Lead 按上述流程项完成签字/签收后，T4b 可进入实现与 fixture 录制。
