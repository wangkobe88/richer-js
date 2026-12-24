# M1-T4f 实现规格：richer-fa 持仓 / 入场 / 离场状态与硬出口读点（36 键）

- 切片：M1-T4f（richer-fa 第 6 片；plan §4.F5 / §5.2 / §6）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；核对时工作区 HEAD `660c3b4e`，`src/services/FourMemeFactorAggregator.js` 与三个依赖文件相对基线 diff 为空；FA 文件 SHA-256 = `46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f`（12,349 行）
- 目标 JS：`src/services/FourMemeFactorAggregator.js`（下称 JS；行号均为该文件）
- 依赖纯模块：`src/trading-engine/core/burst-cooldown-exit.js`（已由 `docs/rust-migration/specs/richer-core/fa-pure-monitors.md` §3 规格化）、`src/market-analysis/entry-small-sell-bundle-exit.js` 常量（`docs/rust-migration/specs/richer-core/fa-shared-constants.md`）、`src/market-analysis/sell-point-type-router.js` 的 `SELL_CAP_LINES.megaCapBnb`（=40）
- 本片 36 键清单 sha256 = `212e9eda0ffb03fb51d73d9d29ae2d46f2303c06265c6fee52fb01edf4eb87e7`（校验方法：`sha256(sorted(keys).join("\n"))`）
- 上游参照：`factor-aggregator-plan.md`、`M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`、`richer-core/fa-pure-monitors.md`、`richer-core/fa-shared-constants.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- 权威性：正文与 JS 源码冲突时以 JS 源码为准；本 spec 每条公式/边界均按 `093732b3` 基线 JS 实测或源码逐行核对；歧义处标 `OPEN-QUESTION`。

---

## 0. 本次实测与探针记录（可复现）

所有探针均零 DB 零网络，直接用 `node - <<'EOF' ... EOF` 调用 `src/services/FourMemeFactorAggregator.js`。下列结果即正文数值例的 oracle。

### 0.1 键集 / sha / 矩阵

| 探针 | 结果 |
|---|---|
| plan §5.2 `#### M1-T4f（36）` 解析后排序求 sha | 36 键、去重 36；sha256 = `212e9eda0ffb03fb51d73d9d29ae2d46f2303c06265c6fee52fb01edf4eb87e7` |
| `new FourMemeFactorAggregator({}).getFactorKeys()` | 490 键，sha256 = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`；含 T4f 36 键（0 缺失）；不含 `buyTime` / `highestPriceSinceLastBuyBnb` |
| `pointtype-arm-matrix.json.factorKeys` | 490 键，含 T4f 36 键（0 缺失）；不含 `buyTime` / `highestPriceSinceLastBuyBnb` |
| `_SUBSET_FAST_KEY_LIST` ∩ T4f | 7 键：`boughtByPointType, entryActTotalBnb30s, entryWeakZhuangShape, lastExitKind, lastExitWeakZhuang, rebought, secSinceLastExit`（无 `entryPremiseFailed`、无位置键） |
| `_TRIGGER_CHEAP_KEY_LIST` ∩ T4f | 同一 7 键 |
| T4a 38 ∪ T4f 36 | 74 键，无重叠（T4a sha `241ae419…`，T4f sha `212e9eda…`） |

### 0.2 关键数值探针（结果写入 §4 / §5）

| 探针 | 实测结果 |
|---|---|
| 空仓空态 `registerToken(createdAtMs=T0,totalSupply=1e9)` + 1 tick 后 `buildFactorMap(T0+2000)` | 36 键全部 own-property 在场；默认值见 §4.1 表（7 键为 `0`：`buyPrice, buyPriceBnb, holdDuration, realHoldDuration, profitPercent, entrySmallSellBundleWallets, entryPremiseFailed`；其余 29 键 `null`） |
| 基本持仓：`setBuyState({buyPriceBnb:1e-8,buyPriceUsd:7.45e-6,buyTime:T0+2000,buySignalAt:T0+1000,buyExecutedPriceBnb:1.1e-8})`，`buildFactorMap(T0+62000)` | `buyPrice=7.45e-6, buyPriceBnb=1e-8, buySignalAt=T0+1000, buyExecutedAt=T0+2000, buyExecutedPriceBnb=1.1e-8, holdDuration=61, realHoldDuration=60, profitPercent=0, highestPriceSinceLastBuy=7.45e-6, drawdownFromHighestSinceLastBuy=0, peakMarketCapSinceLastBuy=10, entryMarketCap=10, highestHolderCountSinceLastBuy=1, holderDrawdownFromHighestSinceLastBuy=0, peakProfitPct=0, secSincePeak=60, mcapPeakBnb=10, secSinceMcapPeak=60, mcapRiseHalfSec=0, tokenAgeAtMcap40Sec=null, sinceEntry*=0, secSinceEntrySmallSellBundle=null, entrySmallSellBundleWallets=0, entryActTotalBnb30s=null, entryWeakZhuangShape=null, entryPremiseFailed=0, boughtByPointType=null, lastExitKind=null, secSinceLastExit=null, lastExitWeakZhuang=null, rebought=null` |
| 同票后续可靠价 `price_bnb=1.5e-8` @ `T0+30000`，`buildFactorMap(T0+40000)` | `profitPercent=49.999999999999986`（raw，未舍入）, `peakProfitPct=49.999999999999986`, `drawdownFromHighestSinceLastBuy=0`, `secSincePeak=10`, `secSinceMcapPeak=10`, `mcapRiseHalfSec=14`, `mcapPeakBnb=14.999999999999998`, `peakMarketCapSinceLastBuy=14.999999999999998`, `highestPriceSinceLastBuy=0.000011174999999999999` |
| fire 峰回填（0xc7fe 比例：fire 100 / 冲高 123.6@T0+5000 / 成交回落 83.9@T0+12000，`buyPriceBnb=100,buyTime=T0+12000,buySignalAt=T0`，build `T0+15000`） | `peakProfitPct=23.599999999999998`, `drawdownFromHighestSinceLastBuy=-32.119741100323616`, `profitPercent=-16.099999999999994`, `highestPriceSinceLastBuy=123.6`, `peakMarketCapSinceLastBuy=123600000000`, `mcapPeakBnb=123600000000`, `secSincePeak=10`（峰时刻=`pend.peakAnyAt`=T0+5000）, `mcapRiseHalfSec=0`（峰早于 buyTime 钳 0）, `tokenAgeAtMcap40Sec=5`（首达 40 时票龄=(T0+5000−T0)/1000）, 消费后 `_pendingBuyFire=null` |
| `tokenAgeAtMcap40Sec` 场景 A：入场即 ≥40 BNB（`createdAtMs=T0,totalSupply=1e9,buyPriceBnb=5e-8,buyTime=T0+5000`） | `setBuyState` 当刻即锁存 `5`（`5e-8×1e9=50≥40`）；随后 `T0+10000` 20 BNB、`T0+61000` 40 BNB 仍恒 `5`（写一次不回退 `null`） |
| `tokenAgeAtMcap40Sec` 场景 B：入场 <40 BNB（`createdAtMs=T0,totalSupply=1e9,buyPriceBnb=1e-8,buyTime=T0+1000`） | 入场 `null`；`T0+10000` 2e-8（20 BNB）→ `null`；`T0+61000` 4e-8（恰 40 BNB）→ `61`；回落再涨仍 `61` |
| `highestHolderCountSinceLastBuy` / `holderDrawdown`：入场时 holders=1；随后 2 笔新钱包买 → holders=3；再 2 钱包卖光 → holders=1 | 买入后 `{holders:3, highestHolderCountSinceLastBuy:3, holderDrawdownFromHighestSinceLastBuy:0}`；卖出后 `{holders:1, highestHolderCountSinceLastBuy:3, holderDrawdownFromHighestSinceLastBuy:-66.66666666666666}` |
| 同一 holder 场景 direct vs defer | direct 下新钱包 tick 后 `highestHolderCountSinceLastBuy=2`；defer 价格段（wallet 段前）`highestHolderCountSinceLastBuy=1`，`applyWalletTick` 后 holders=2 但峰值仍 1（直到下一笔 accepted tick 才更新） |
| `getSlamNoCoverExit` 测试 A3 形状（pre 0.5+0.5+1.0，入场后 block110 0.1；block111 @T0+5000 li=5 sell 0.9 @8e-9；观察 block112 0.3@T0+6999 + block113 0.1@T0+7000） | `{hitMs:T0+7000, hitBn:113, hitLi:7, price:8.6e-9, sellBnb:0.9, topSellerBnb:0.9, dropPct:-19.999999999999996, volBefore:2.1, cumBuyBnb:0.4, cover:0.4444444444444445, delayMs:2000, slamBlock:111}`；把 `nowMs` 改成 `T0+999999` 结果完全相同（`nowMs` 不参与） |
| slam 无持仓（`_positions` 空）但环内有同样 slam 序列 | 仍返回 hit（`entryMs=null` → `Number.isFinite(null)` false → 不跳过；Lead 裁定严格复刻，见 §5.7） |
| slam 环首条被处理事件 `bn=null` 且环长≥2（经正常 `processTick(block_number:null)` 两笔可达） | `getSlamNoCoverExit` 抛 `TypeError: Cannot read properties of null (reading 'sellBnb')`（`blk` 未创建；Lead 裁定严格复刻：Rust `Result<Option<SlamHit>, FaError>` 返回 `FaError::JsTypeError` 同文案，fixture `$jsThrow`，非 jsOnly，见 §5.7） |
| `secSinceEntrySmallSellBundle` 舍入（事件块 ts=T0+20000；build 于 since 后 dt） | dt=0→0；dt=5→0.01；dt=10→0.01；dt=15→0.01；dt=10000→10；dt=30000→30；dt=30010→30.01；dt=30015→30.02（`Math.max(0,dt/1000).toFixed(2)` 的二进制浮点行为） |
| `secSinceLastExit`：`markLastExitKind('stall', T0+1000)` | build(T0+1000)=0；build(T0+2234)=`1.23`；build(T0+500)=`0`（钳 0）；build(T0+NaN)=`null` |
| `markEntryActivity` 边界：events ts=T0+10000(1), T0+15000(2), T0+45000(4), T0+45001(8)；`asOf=T0+45000` | 锁存 = `6`（`[asOf-30000, asOf]` 两端闭：含 T0+15000 与 T0+45000，排除 T0+45001）；无活动事件时锁存 `0`（有证据零值）；`clearBuyState` 后不变 |
| 空 `_positions` 但已写 latch（mark* + setEntryPremise） | `entryActTotalBnb30s=0.1, entryWeakZhuangShape=0, entryPremiseFailed=1, boughtByPointType='mmm', lastExitKind='other', secSinceLastExit=0, lastExitWeakZhuang=0, rebought=1`；位置键仍取空仓默认（`buyPrice=0, profitPercent=0, peakProfitPct=null`） |
| `setBuyState(null)`（有 state） | 抛 `TypeError: Cannot read properties of null (reading 'buyPriceBnb')`；无 state 时 `setBuyState('unknown', null)` 直接 return 不抛；Rust Value 适配层返回 `FaError::JsTypeError` 逐字文案（`$jsThrow`），执行时钟严格传 `now_ms` 不读系统钟；`setBuyState({})` 合法（buyTime 取 `now_ms`，其余按 §5.1 默认） |
| 部分键 `_positions` 种子（patch）：T4b `{buyTime:T0+1200}`；T4c `{buyTime:T0+1200,buySignalAt:T0+1200,buyPriceBnb:1e-8}`；T4e 同 T4c + `{_pwRtWaveGroups:Map(),_pwRtWaveMax:0}`，build `T0+62000` | T4c/T4e：`buyPrice=1e-8, buyPriceBnb=1e-8, buySignalAt=T0+1200, buyExecutedAt=T0+1200, buyExecutedPriceBnb=null, holdDuration=60.8, realHoldDuration=60.8, profitPercent=0, highestPriceSinceLastBuy=NaN, drawdownFromHighestSinceLastBuy=null, peakMarketCapSinceLastBuy=null, entryMarketCap=null, highestHolderCountSinceLastBuy=undefined, holderDrawdownFromHighestSinceLastBuy=null, peakProfitPct=0, secSincePeak=null, mcapPeakBnb=null, secSinceMcapPeak=null, mcapRiseHalfSec=null, tokenAgeAtMcap40Sec=null, sinceEntry*=0, secSinceEntrySmallSellBundle=null, entrySmallSellBundleWallets=0`；T4b 另 `buyPrice=undefined, buyPriceBnb=undefined`（`highestPriceSinceLastBuy=NaN` 同）。`getHolderFactors` 30 键中 `highestPriceSinceLastBuyBnb=undefined`、`highestHolderCountSinceLastBuy=undefined`（T4b 另 `buyPrice/buyPriceBnb=undefined`）；`getOpenPositions` 每项 31 键（含 `positionKey` + 30，undefined/NaN 保留原值）；`getTokenState({fields:['_positions']})` 仅编码已种键（T4c 3 键）；patch 后 price tick 不 panic 且不改 pos 对象 |
| 部分 T4c 种子后价格升到 2e-8（`buyPriceBnb=1e-8`，`buyTime=T0+1200`，tick `T0+2200`，build `T0+62000`） | `profitPercent=100, peakProfitPct=0`（`p > undefined` 为 false，不初始化），`highestPriceSinceLastBuy=NaN, drawdownFromHighestSinceLastBuy=null, highestHolderCountSinceLastBuy=undefined, tokenAgeAtMcap40Sec=null`；pos 对象仍只有 3 键 |
| 部分种子显式 Null 槽 `{buyTime:T0+1200,buySignalAt:T0+1200,buyPriceBnb:1e-8, highestPriceSinceBuyBnb:null}`（4 键）+ price tick `5e-8`（50 BNB）@T0+2200（createdAtMs=T0,totalSupply=1e9） | `highestPriceSinceBuyBnb=5e-8`（第一步 `5e-8 > null` 已更新为 Value）、**新增键** `highestPriceSinceBuyAt=T0+2200` 与 `mcap40TokenAgeSec=2.2`（4 键→6 键）；若种子已显式含这两键为 null 则同键覆写为上述值（键数不变）；若 tick 改 `2e-8`（20 BNB）：`highestPriceSinceBuyBnb=2e-8, highestPriceSinceBuyAt=T0+2200`，mcap40 条件不成立 → 若种子缺该键仍缺、若为显式 null 仍 null；仅 Missing/Undefined 槽不写/不新增键 |
| 部分种子 `{buyTime:T0+1200}` 调 `clearFirstBlockBuyerExit` | JS 赋值两字段：`pos._fbExitAt=null` 且 `pos._fbExitWallet=null` → pos 键集由 1 键变 3 键（新增两个 present null 键） |
| 多仓 p1(1e-8) + p2(2e-8)，clear p2 | 顶层 `buyPriceBnb` 从 2e-8 变回 1e-8；`_lastPositionKey='p1'`；`getHolderFactors` 返回 30 键（含内部 `buyTime`/`highestPriceSinceLastBuyBnb`）；未知 key 返回 null；`getOpenPositions` 返回 1 项且 `positionKey='p1'` |
| `getBurstCooldownView` 无 ring + arm(t0) | `{t0Ms:t0, crewSize:0, crewBnb:0, w1Bnb:0, w2Bnb:0, w2SoFarBnb:0, lastAbs1Ms:null, lastAbs2Ms:null}`；`clearBurstCooldown` 后 view=null；`armBurstCooldown('tok', NaN)`=false；ownWallets `['0xABC','']` → Set `['0xabc']` |
| JS `toFixed` 边界（`node -e`） | `(0.005).toFixed(2)='0.01'`, `(0.015).toFixed(2)='0.01'`, `(30.005).toFixed(2)='30.00'`, `(30.015).toFixed(2)='30.02'`, `(1.234).toFixed(2)='1.23'`, `(2.345).toFixed(2)='2.35'` |

复现命令模板（零 DB）：

```bash
node - <<'EOF'
const FA = require('./src/services/FourMemeFactorAggregator.js');
const T0 = 1700000000000;
const fa = new FA({ fourmemeWs: {}, maintainClassifierTracks: false }, { info(){}, warn(){}, error(){}, debug(){} });
fa.registerToken('tok', { createdAtMs: T0, totalSupply: 1e9 });
fa.processTick({ token_address:'tok', trade_type:'buy', trader_address:'w', sender_address:'w',
  price_bnb:1e-8, price_usd:1e-8*745, bnb_amount:0.1, token_amount:1e5,
  block_number:1, timestamp:T0+1000, tx_hash:'0x1', log_index:1 }, { emitFactors:false });
fa.setBuyState('tok', { buyPriceBnb:1e-8, buyPriceUsd:7.45e-6, buyTime:T0+2000,
  buySignalAt:T0+1000, buyExecutedPriceBnb:1.1e-8 });
console.log(fa.buildFactorMap('tok', T0+62000));
EOF
```

---

## 1. 范围与切片边界

### 1.1 T4f 负责的 36 键（固定编号；§4 逐键表同编号）

1. `buyPrice`
2. `buyPriceBnb`
3. `buySignalAt`
4. `buyExecutedAt`
5. `buyExecutedPriceBnb`
6. `holdDuration`
7. `realHoldDuration`
8. `profitPercent`
9. `highestPriceSinceLastBuy`
10. `drawdownFromHighestSinceLastBuy`
11. `peakMarketCapSinceLastBuy`
12. `entryMarketCap`
13. `highestHolderCountSinceLastBuy`
14. `holderDrawdownFromHighestSinceLastBuy`
15. `peakProfitPct`
16. `secSincePeak`
17. `mcapPeakBnb`
18. `secSinceMcapPeak`
19. `mcapRiseHalfSec`
20. `tokenAgeAtMcap40Sec`
21. `sinceEntryEqualBundleWallets`
22. `sinceEntryFamousLaunchZoneBuyBnb`
23. `sinceEntryFamousLaunchZoneNetBnb`
24. `sinceEntryFamousLaunchZoneSellBnb`
25. `sinceEntryFamousNearLaunchBuyBnb`
26. `sinceEntryFamousNearLaunchBuys`
27. `secSinceEntrySmallSellBundle`
28. `entrySmallSellBundleWallets`
29. `entryActTotalBnb30s`
30. `entryWeakZhuangShape`
31. `entryPremiseFailed`
32. `boughtByPointType`
33. `lastExitKind`
34. `secSinceLastExit`
35. `lastExitWeakZhuang`
36. `rebought`

> 全部键必须在 `buildFactorMap` 完整路径恒为 own-property（含空仓空态，值见 §4.1）。`_positionFactors` 内部额外返回 `buyTime`、`highestPriceSinceLastBuyBnb`，**不属于 490 键/矩阵**，只出现在 `getHolderFactors` / `getOpenPositions` 返回值中；`buildFactorMap` 顶层不发射它们（实测见 §0.1）。

### 1.2 本片实现的方法 / 常量（确切 JS 行号）

| 类别 | 方法 / 结构 | JS 行号 |
|---|---|---|
| 常量 | `RT_WALLET_MATCH_REL_TOL=1e-9` / `rtApproxEq`（**唯一 owner = T4e** `richer-fa::roundtrip`；T4f 的 `_fbExitAt` 只调用同一实现，不重复定义） | 155–162 |
| 常量 | `POST_FILL_WASH_*` / `POST_FILL_RT_WAVE_*` | 172–182 |
| 常量 | `FIRST_BLOCK_BUYER_*` | 187–194 |
| 常量 | `MM_NO_BUY_EXIT_*` | 205–207 |
| 常量 | `SLAM_NO_COVER` / `SLAM_NO_COVER_TYPES` | 213–225 |
| 常量 | `_MEGA_CAP_MCAP_BNB = SELL_CAP_LINES.megaCapBnb` | 93–96 |
| 常量 | `_ENTRY_SMALL_SELL_BUNDLE`（来自 `entry-small-sell-bundle-exit.js`） | 100–103 |
| 常量 | `BURST_COOLDOWN_DEFAULTS` / `BURST_CREW_RING_MAX` / `buildBurstCooldownView` | 88 |
| 静态挂载 | `FIRST_BLOCK_BUYER_EXIT` / `FIRST_BLOCK_BUYER_EXIT_DOWNTREND` / `MM_NO_BUY_EXIT` / `SLAM_NO_COVER` / `SLAM_NO_COVER_TYPES` / `POST_FILL_WASH_EXIT` / `POST_FILL_RT_WAVE_EXIT` | 12320–12340 |
| 状态字段（`_createEmptyState`） | H 组 + 惰性 `_bcRing/_bcArm` | 5541–5579（`_bcRing/_bcArm` 惰性见 §3.2） |
| pending fire | `markBuyFire` 4594–4602、`clearBuyFire` 4605–4609；写点 `_pendingBuyFire` 峰值 2767–2771 / 3024–3027 | — |
| 买入臂/入场 latch | `markBoughtByPointType` 4629–4635、`markEntryActivity` 4649–4663、`markEntryWeakZhuang` 4674–4680 | — |
| entry premise | `setEntryPremise` 4696–4712、`markEntryPremiseFailed` 4718–4724、`getEntryPremise` 4727–4731、`revertEntryAnchors` 4741–4752、`markEntryPremiseChecking` 4759–4765、`releaseEntryPremiseChecking` 4768–4772、`confirmEntryPremise` 4779–4786 | — |
| 离场 latch | `markLastExitKind` 4801–4807、`markLastExitWeakZhuang` 4818–4822、`markRebought` 4830–4835 | — |
| 持仓 | `setBuyState` 4837–4929、`clearBuyState` 4934–4946、`_entrySmallSellBundleFactors` 9025–9056、`_positionFactors` 9059–9175 | — |
| 硬出口·slam | `_noteSlamEvent` 4957–4978、`getSlamNoCoverExit` 4987–5062 | — |
| 硬出口·首块/成交后 | `getFirstBlockBuyerExit` 5064–5071、`clearFirstBlockBuyerExit` 5077–5085、`getPostFillBuyStats` 5091–5098、`getPostFillWashStats` 5106–5116、`getPostFillRtWaveStats` 5126–5142 | — |
| 持仓查询 | `getHolderFactors` 5147–5153、`getOpenPositions` 5155–5161 | — |
| burst 承接冷盘 API | `setBurstCrewRingEnabled` 4503–4505（T4a 存值）、`armBurstCooldown` 4514–4520、`getBurstCooldownView` 4526–4530、`clearBurstCooldown` 4533–4536 | — |
| 写点（processTick 价格段） | `_nbCumBnb` 2491–2497；持仓峰/mcap40/最高持有人/pending peakAny 2748–2771；slam 直推 2781–2783；pending peakRel 3025–3027 | — |
| 写点（钱包段） | `_firstBlockBuyerBnb` 3696–3699；`_bcRing` 3777–3781；`_fbExitAt` 3798–3815（紧跟 `_roundTripNoteTick` 3795）；`_walletEvents` 3766–3772 由 **T4b** `wallet.rs` 实现（Lead 签，T4f 只读不重复写） | — |
| 写点（applyWalletTick） | slam defer 4414–4416 | — |
| 写点（T4e `_roundTripNoteTick` 内） | `_pwRtWaveGroups` / `_pwRtWaveMax` 3621–3638 | — |
| 读点 | `_buildFactorMap`：preFilter 持仓豁免 9782；`peakProfitPct` 推进 9803–9809；无仓 `positionFactors` 默认 9812–9852；最新仓选择 9853–9856；`entryPremiseFailed` 10588–10592；36 键映射 10633–10682 / 10959–10982 / 11642–11650 | — |
| 读点（子集） | `_buildSubsetFactorMap` 的 7 个状态 latch 键 9408–9421 | — |

### 1.3 本片**不实现**（跨切片依赖）

| 归属 | 内容 | 与本片接口 |
|---|---|---|
| T4a（已实现） | `_createEmptyState` 骨架/字段预留、`registerToken`、`setBurstCrewRingEnabled` 布尔存值、`processTick`/`_applyWalletAggregation` 骨架与钩子位、`_buildFactorMap` 字面量框架、`preFilter`/`shouldSkipTickBuild`（含 `_positions.size===0` 判定）、`pruneStaleTokens`（`_positions.size>0` 持仓保护） | 本片在 T4a 预留槽位填实现；不重写 T4a 骨架；state 字段占位（`_positions: Vec<()>` 等）由本片替换为强类型 |
| T4b | `_activityEvents` 写点（钱包段）、`_pruneActivityEvents`；`risePct5m/riseVel5m` 只读 `_positions` | 本片 `markEntryActivity` 只读 `_activityEvents`；本片不改 T4b 写点 |
| T4c | `fallLeg*AfterEntry` 只读最新仓 `buySignalAt/buyTime/buyPriceBnb`；`_relPriceBnb` 写点 | 本片提供 `_positions/_lastPositionKey` 与 `_positionFactors`；T4c 只读；T4c spec 已把 `tokenAgeAtMcap40Sec` 写点让给本片 |
| T4d | 钱包聚合（`_walletNetTokens`、famous 计数 `_famousNearLaunchBuys/_famousNearLaunchBuyBnb/_famousLaunchZoneBuyBnb/_famousLaunchZoneSellBnb`、名单等；`_firstBigBuyer` 写点归 T4b） | 本片 `setBuyState` 只快照 famous 计数锚；`_fbExitWatch` 只读 `_walletNetTokens` |
| T4e | `_trackEntrySmallSellBundle`（写 `_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_walletFirstBuyBlock`）、`_noteSameBlockEqBnbPair`（写 `_sbEqBnbPairCount`）、`_roundTripNoteTick`（写 `_rtWalletBuyTok/_rtWalletSellTok` 与 `_pwRtWave*`）、`_trackEqualBundleBuy`/`_settleEqualBundleBlock`（写 `_maxEqualBundleWallets`）、`rtApproxEq/rtAmountKey` | **Lead 已裁定（闭合）**：`_entrySmallSellBundleFactors` reader 仅 T4f 实现；T4e 只维护三个写状态字段（`_trackEntrySmallSellBundle`）。`_roundTripNoteTick` 属 T4e，写 T4f pos 字段 `_pwRtWaveGroups/_pwRtWaveMax` 必须经 T4f 导出的 helper `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)` 或逐字同式（语义等价、单字段源、不得双份字段/语义；见 §1.4 #3/§5.10）。`rtApproxEq` 唯一 owner=T4e，T4f `_fbExitAt` 调用同一实现（§1.4 #14） |
| T4g | `_updateDipState`、`_noteMmShape*`、`_noteOrganicShapeState`、EPR、峰后、市场截面 | 本片不碰；其读点不写 `_positions` |
| T4h | 注入投影（cheat/narrative/issuer/gmgnEntry/FP/preCharge） | 本片无投影键；`entryPremiseFailed` 是状态现算键，不属注入投影 |
| T4i | 子集快路径（`_buildSubsetFactorMap`）、`_SUBSET_FAST_KEY_LIST`/`_TRIGGER_CHEAP_KEY_LIST`、`getFactorKeys` 490 断言 | 本片按 JS 现状指出 7 个 T4f 键在 fast/cheap 清单、`entryPremiseFailed` 与位置键不在；T4i 统一维护 |

### 1.4 plan / 既有 spec 与 JS 实测的偏差与归属修正（Lead 已裁定项闭合；余下仅事实勘误）

1. **T4f 范围补全 burst API**：plan §6 T4f 范围行未列 `armBurstCooldown/getBurstCooldownView/clearBurstCooldown/setBurstCrewRingEnabled/_bcRing/_bcArm`，但 plan §4.F5 与本片键列表明确列 `burstCooldown` `_bcRing/_bcArm` 与引擎 `buildBurstCooldownView`；T4a spec §1.3/§3.3.1/§6 也把 `_bcRing/_bcArm` 写点与本片 API 划给 T4f。**本 spec 纳入 T4f**（`setBurstCrewRingEnabled` 本身沿用 T4a 已实现的布尔存值）。纯函数 `locateBurstCrew/buildBurstCooldownView/evaluateBurstCooldown` 已在 `fa-pure-monitors.md` §3 归属 **`richer_core::fa_pure_monitors`**，本片不重复迁移函数，只做 FA 状态/API 接线（Rust 模块名实测：`rust/crates/richer-core/src/fa_pure_monitors.rs`）。
2. **`_entrySmallSellBundleFactors` 归属（Lead 已裁定，闭合）**：**T4f 拥有 reader `_entrySmallSellBundleFactors`（9025–9056）与两键发射；T4e 拥有 writer `_trackEntrySmallSellBundle`（8808–8871）与状态字段维护**。T4e spec 中的旧「T4f 实现或调用 T4e 共享 helper」表述按本裁定同步为「reader 仅 T4f；T4e 只写三字段」；T4f 独立 fixture 用 `patchTokenState` 种三字段覆盖读者全分支。
3. **`_roundTripNoteTick` 写 T4f pos 字段（Lead 已裁定，闭合）**：`_roundTripNoteTick` 属 T4e；其中 3621–3638 写 `pos._pwRtWaveGroups/_pwRtWaveMax`（T4f pos 字段）**必须经 T4f 导出的 helper `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)` 或逐字同式**（语义等价、单字段源、不得双份字段/语义；字段结构以本 spec §3.3 为准）。T4e spec 中「T4e 需实现同一函数」同步为「调用 T4f helper 或逐字同式」。
4. **`_firstBlockBuyerBnb` / `_fbExitAt` / `_walletEvents` / `_bcRing` 钱包段钩子（已定）**：T4a spec §6 把槽位 4/10/11/13 标 `[hook→T4f]`；T4f 提供 `_firstBlockBuyerBnb`/`_bcRing`/`_fbExitAt` 三个钩子（`_walletEvents` 槽位 3766–3772 归 T4b `wallet.rs`，Lead 签，T4f 不重复写）并在 T4a `_applyWalletAggregation` 的 JS 原位置（3696/3777/3798）调用；`_fbExitAt` 槽位严格在 T4e `_roundTripNoteTick`（3795）之后。plan §4.F5 写「首块买单累计（≥0.1）」措辞易误为累计带阈值：实际 3696–3699 **累计所有首块买单（`bnbAmount>0`、wallet 真值）不设门槛**；`0.1` 只在 `setBuyState` 构造 `_fbExitWatch` 时作资格线（`b >= 0.1`）。
5. **`markEntryActivity` 上下界是双闭**：plan §4.F5 写 as-of 「严格上下界」；JS 实际 `e.ts >= asOfMs - 30000 && e.ts <= asOfMs`（两端闭；实测 §0.2 `asOf=T0+45000` 同时含 `T0+15000` 与 `T0+45000`）。本 spec 按 JS 双闭。
6. **`getSlamNoCoverExit(token, nowMs)` 的 `nowMs` 未使用**：函数体不读 `nowMs`（JS 4987–5062 只在签名出现）；「as-of」由环内最后事件判定（`hit` 必须等于排序后最后事件的 `(ts,bn,li)`）。实测同一状态传入 `T0+7000` 与 `T0+999999` 返回相同对象。本 spec 要求保留签名但不参与计算。
7. **`tokenAgeAtMcap40Sec` 写点在价格段**：JS 有两个写点：(a) `setBuyState` 入场初始化（4849–4851）；(b) `processTick` accepted 价格循环内（2758–2761，在 T4c `_pushPriceSeriesPoint` 2772 之前）。T4c spec §1.3 已把该键/写点归 T4f；T4a/T4c 的 Rust `process_tick.rs` 须在 Step 32 accepted 分支内（更新 `highest_price_bnb` 后、任何 T4c price-series push 前）插入本片 hook。
8. **`peakProfitPct` 推进在 `_buildFactorMap` 头部**（9803–9809）：T4a 骨架须在构造 `positionFactors` 前调用本片 hook；子集路径（`_buildSubsetFactorMap`）不推进也不构建位置键（前置 `_positions.size===0`）。
9. **`setBuyState` / `getOpenPositions` / `getHolderFactors` 的 `Date.now()` 缺省**：plan §6 写「两处 Date.now()」；实测至少 4 处：`setBuyState` 的 `initBuyTime`（4846）、`highestPriceSinceBuyAt`（4885）、`highestHoldersSinceBuyAt`（4890）以及 `_bundleCountingSince` fallback（4925）；另有 `getHolderFactors` 默认参数（5147）、`getOpenPositions` 每个条目各调一次（5159）。Rust 一律显式注入 `now_ms`（§2.2）。
10. **`markLastExitWeakZhuang` 与 `markEntryWeakZhuang` 的类型语义**：JS `markLastExitWeakZhuang` 用 `hit ? 1 : 0`（4821，truthy 无 bool 校验；`undefined`→0）；`markEntryWeakZhuang` 严格 `typeof isWeak === 'boolean'`（4678）。**裁定（Q4）**：Rust typed API 两者均取 `bool`（生产引擎恒传 boolean `_wzHit` / `isWeak`）；非 boolean truthy 字符串（如 `'yes'`→1）属 JS 动态类型 quirk，fixture 标 `jsOnly` 并注明「typed bool 参数不可表达非布尔值」；JS 真值保留在 §4.3/§7 文档。
11. **plan T4f 测试锚误差**：plan §6 T4f 列表的 `_test_peak_mcap_factor.cjs` 实际测 `peakMcapBnb`（T4e 键）+ `_relHighestPriceBnb`（T4c 写点），**不含任何 T4f 键**；`_test_graduation_sell_and_anchor.cjs` 不调用 T4f FA 方法、不以 FA 产出 T4f 因子（仅 stub 字面量出现 `profitPercent/holdDuration` 作引擎输入）；`_test_mm_strong_shape_lost.cjs` 不涉 T4f 实现（仅字面量因子表 + T4g `_noteMmShapeStrictState`/`_mmShapeStrictSecAt` 与 FA 因子发射 A/B/C/D 段）。plan 漏列但直接测本片的：`_test_mcap_bnb_domain.cjs`（D 段 `peakMarketCapSinceLastBuy`）、`_test_weak_zhuang_system.cjs`（B 段 `entryWeakZhuangShape`）、`_test_fa_prefilter.cjs`（B3）、`_test_live_prefilter_parity.cjs`（B5/C3）、`_test_backtest_tick_build_skip.cjs`（A3/A9）、`_test_live_restore_point_type.cjs`（B：`setBuyState` + `markBoughtByPointType(null)`）、`_test_high_profit_no_backing_exit.cjs`（C2 `peakProfitPct`）、`_test_fourmeme_fa_factors.cjs`（baseline 含持仓生命周期 + `scenarioPeakProfit`）。详见 §10。
12. **`_noteSlamEvent` 的 `createdAtMs=0` 语义**：`Number.isFinite(state.createdAtMs)`（4960）对 0 为真（与 `age` 等处用 truthy `state.createdAtMs ?` 不同），故 `createdAtMs=0` 时 `base=0`、任何 `ts>65000` 都会清环。按 JS 复刻并单列边界。
13. **`_slamRing` 空块号 quirk（Lead 已裁定：严格复刻，非 jsOnly）**：若入场后首条被处理事件 `bn=null`（`curBn` 初始也是 null），`if (t.bn !== curBn)` 不建 `blk`，随后 `blk.sellBnb` 抛 `TypeError: Cannot read properties of null (reading 'sellBnb')`；经正常 `processTick(tick.block_number:null)` 两笔（入场后）即可复现（实测 §0.2）。Rust `get_slam_no_cover_exit -> Result<Option<SlamHit>, FaError>`，该形状返回 `FaError::JsTypeError { message: "Cannot read properties of null (reading 'sellBnb')" }`，`name()="TypeError"`；fixture 用 `expectId` + `$jsThrow` 锁定。另 `_slamRing` 自身年龄门只看 `createdAtMs/firstTickAt` 与 `ts`，与是否持仓无关；读点在 `entryMs` 非有限（无持仓）时不跳过任何事件 → 无持仓也能命中 slam，**Lead 已裁定严格复刻（保留 hit，不改为 null）**。
14. **`rtApproxEq` / `rtAmountKey` 归属（Lead 已裁定，闭合）**：唯一 owner = **T4e**（`richer-fa::roundtrip`，`RT_WALLET_MATCH_REL_TOL=1e-9`、`RT_AMOUNT_KEY_PRECISION=10`；实现 `a>0 && b>0 && |a-b| <= max(a,b)*1e-9` 与 `toPrecision(10)`）。T4f 的 `_fbExitAt` 直接调用 T4e 同一实现，**不得在本片复制第二份 `rtApproxEq`**；若 T4e 尚未落盘，T4f 模块引用其公开 helper（不在 T4f 定义常量/函数）。
15. **时间类型（B3，与 T4e r2 统一；Lead 已裁定，无整数回退）**：本 spec 统一 `pub type TimeMs = f64;`。`buyTime/buySignalAt/_bundleCountingSince/vt` 及本片全部时间戳/时钟入参（`now_ms/as_of_ms/at_ms/ts/...`）一律 `TimeMs`/`Option<TimeMs>`，禁止静默截断小数 ms、禁止“仅整数 fixture”回退。**T4a 接口补丁（Lead 已裁，T4e r2 同步）**：`FaTick.timestamp: Option<TimeMs>`（原 `Option<i64>` 类型补丁；`FaTick::from_json` 数值解析 f64，小数保留；0/缺省仍按 JS 语义 None）与 `build_factor_map`/`build_trigger_factor_map now_ms: TimeMs`（原 i64；与 `register_token`/`get_factor_keys` 等 T4a 所有 `now` 入口同步为 TimeMs），不在边界做 `as f64` 整数回退；`_pwRtWaveGroups/_pwRtWaveMax` 计数按 T4e 统一 `IndexMap<String,i64>` / `i64`（输出 JS number）。
16. **`_positions` 部分键种子（B4，Lead 方向）**：Rust `PositionState` 每字段用 `JsField<T>` 四态（Missing/Undefined/Null/Value；见 §3.3.1；等价于 `Option<Option<Option<T>>>`，缺键/null/值三态场景退化为 `Option<Option<T>>`: None=Missing、Some(None)=Null、Some(Some(v))=Value），编码只输出 present 键，`_positionFactors`/price loop 对 Missing/Undefined/Null 逐键按 JS 运算语义产出 `NaN`/`$jsUndefined`/`null`/数值；不得在全量快照中补默认键。T4b/T4c/T4e/T4i 的最小种子编码形状保持不变（§9.2.4 逐片列出）。
17. **`markBuyFire(NaN)` 实际语义（Lead 裁定严格复刻）**：JS `firePriceBnb || 0` 对 `NaN` 为 `0`（**不是 NaN 传播**），结果 `peakAnyBnb = Math.max(0, state.currentPriceBnb || 0)`（实测 current 1e-8 → `1e-8`）。Rust f64 支持 NaN，按同一 `||` 语义严格复刻并纳入 fixture（不再列 jsOnly）。

---

## 2. 输入 / 输出契约（T4f 视角）

### 2.1 新增 tick 字段需求

T4a `FaTick` 现有字段（`token_address/timestamp/trade_type/trader_address/sender_address/price_bnb/price_usd/bnb_amount/token_amount/offers/funds_bnb/block_number/log_index/tx_hash/platform/quote_token/price_outlier/price_accepted`）**缺 `vt`**，且 `timestamp` 须按 Lead/T4e r2 接口补丁改 `Option<TimeMs>`（见 §1.4 #15）：

| 字段 | JS 读取与规则 | Rust 类型建议 |
|---|---|---|
| `timestamp`（T4a 类型补丁） | 所有 T4f 写点/API 的 `ts`（slam/rtWave/wallet 钩子/`_nbCumBnb` 比较/`applyWalletTick` build now）；JS 数值毫秒可小数，0/缺省 falsy 返回 null | **`Option<TimeMs>`（`TimeMs=f64`）**；不做整数截断/回退（T4a 接口补丁，T4e r2 §2.4 同款） |
| `vt` | 仅 T4f 硬出口原料：`_roundTripNoteTick` 的 rt wave 事件时刻取 `typeof tick.vt === 'number' && Number.isFinite(tick.vt) ? tick.vt : (typeof tick.timestamp === 'number' && finite ? tick.timestamp : null)`（JS 3624–3626） | `Option<f64>`（= `Option<TimeMs>`；回测虚拟块时钟，可小数；实时通常缺省） |
| `price_accepted` | `applyWalletTick` 已有（T4a）；T4f 的 defer `_noteSlamEvent` 也读 `tick.price_accepted === true && priceBnb > 0 ? priceBnb : null`（JS 4415–4416） | `Option<bool>`（沿用 T4a） |

> `vt` 必须加入 `FaTick`（**`FaTick::from_json` 手写解析**：JSON number 且有限 → `Some(v)`，否则 `None`；当前 Rust `FaTick` 无 serde derive，见 `types.rs:122–175`）与 fixture tick schema；不含 `vt` 时回退 `timestamp`（与 JS 一致）。同时按 §1.4 #15 把 `FaTick.timestamp` 由 `Option<i64>` 改为 `Option<TimeMs>`（`from_json` 数值解析 f64，小数保留）。T4a/T4e 的 tick 类型说明须同步（T4e r2 `e289fb0a` 已同步 `timestamp: Option<TimeMs>`/`vt: Option<TimeMs>`；T4a 按接口补丁改）。

### 2.2 时钟注入（统一时间类型 `pub type TimeMs = f64;`）

**时间域契约（Lead 裁定 B3，与 T4e r2 统一，无整数回退）**：本 spec 所有时间戳/时钟入参一律 `TimeMs = f64`（不静默截断小数 ms）：`buy_time` / `buy_signal_at` / `vt` / `highest_*_at` / `_fb_exit_at` / `_nb_anchor_ms` / `EntryPremise.since_ms` / `confirmed_at_ms` / `SlamEvent.ts` / `SlamHit.hit_ms` / `_last_exit_at` / `_bundleCountingSince`、`tick.timestamp`（`Option<TimeMs>`）及全部 T4f API 的 `now_ms/as_of_ms/at_ms/ts`。**T4a 接口补丁（Lead 已裁）**：`FaTick.timestamp` 由 `Option<i64>` 改 `Option<TimeMs>`；`build_factor_map`/`build_trigger_factor_map now_ms`（及 T4a 其他 `now` 入口）由 `i64` 改 `TimeMs`，无 `as f64` 整数提升回退、无“仅整数 fixture”回退；T4f 内部**不**出现时间 `as i64`/`round`/`parseInt`。`_pwRtWaveGroups`/`_pwRtWaveMax` 计数按 T4e 统一为 `i64`（编码/输出为 JS number）。

| API | JS 时钟行为 | Rust 接口要求 |
|---|---|---|
| `setBuyState(token, buyState, positionKey='default')` | `buyTime`/`buySignalAt` 由调用方给（可小数）；`buyTime` 缺失/0 → `Date.now()`；`highestPriceSinceBuyAt`/`highestHoldersSinceBuyAt` 无 `buyTime` 时 → `Date.now()` | 显式传 `now_ms: TimeMs`；`buy_state.buy_time: Option<TimeMs>`，`None` 或 `Some(0)` 回落 `now_ms`；`buy_signal_at: Option<TimeMs>` 保留 0（见 §5.1/§3.3） |
| `getHolderFactors(token, positionKey='default', now=Date.now())` | `now` 缺省 `Date.now()`（可小数） | 显式 `now_ms: TimeMs`；不得读系统钟 |
| `getOpenPositions(token)` | 无参数；每个条目各调一次 `Date.now()` | 提议显式 `now_ms: TimeMs`（§12 Q3）；fixture 用 `clock.nowMs` 固定 JS `Date.now()`，保证同值 |
| `getSlamNoCoverExit(token, nowMs)` | `nowMs` 形参存在但全函数未使用 | `get_slam_no_cover_exit(token: &str, _now_ms: TimeMs) -> Result<Option<SlamHit>, FaError>`（`_now_ms` 与 JS 签名对齐但不参与计算；`Result` 见 §5.7/§12 Q2） |
| `getPostFillRtWaveStats(token, key='default', nowMs=undefined)` | `nowMs` 省略/undefined → 不过期；`null` 或非 number（字符串/对象/布尔）或 NaN/±Inf → 返回 `null`；有限 number → `[0,10000]` 内保留 max，否则归 0 | 三态入参 `JsOptF64 { Undefined, Null, Number(f64) }`（或 `Option<Option<f64>>`: None=Undefined/缺省，Some(None)=null，Some(Some(x))=number）；`Number(NaN/±Inf)` 返回 `None`（同 JS fail-closed）；字符串等非 number 合成输入 `jsOnly`（typed 层不可表达） |
| `markEntryActivity(token, asOfMs)` | `asOfMs` 由调用方给；非 number/非有限 → no-op | 显式 `as_of_ms: TimeMs`（校验有限；NaN/Inf f64 可表示 → no-op，严格复刻） |
| `markLastExitKind(token, kind, atMs)` | `atMs` 有限 number 才覆盖 `_lastExitAt`（可小数）；省略保留旧值 | `at_ms: Option<TimeMs>`（非有限按省略处理） |
| `confirmEntryPremise(token, atMs)` | 有限 number 写 `confirmedAtMs`（可小数），否则 `null` | `at_ms: Option<TimeMs>` |
| `setEntryPremise(token, premise)` | `sinceMs` 由调用方给 | `since_ms: TimeMs`（校验有限）；`timeout_ms: f64`（校验有限 >0） |
| `registerToken` / `buildFactorMap` / `buildTriggerFactorMap` / `getFactorKeys` | T4a 已定（`now` 缺省 `Date.now()`，可小数） | `now_ms: TimeMs`（T4a 接口补丁统一 f64，无整数回退；见上时间域契约） |

### 2.3 数值 / 空值 / 舍入约定（T4f 专属）

- 全部数值为 JS `double`；本片 36 键**仅两个键舍入**：
  - `secSinceLastExit = Math.max(0, parseFloat(((now - lastExitAt) / 1000).toFixed(2)))`（10974–10975；`_buildSubsetFactorMap` 9417–9418 同式）
  - `secSinceEntrySmallSellBundle = parseFloat(Math.max(0, (now - e.ts) / 1000).toFixed(2))`（9054）
  - 其余 34 键全部 raw（累计/比值/秒数均不舍入）；`peakProfitPct` / `profitPercent` / `drawdown*` / `highestPriceSinceLastBuy` / `mcapPeakBnb` / `peakMarketCapSinceLastBuy` 均原样输出。
- **`||` vs `??` 逐处保留**（不得统一）：
  - `buyPriceUsd: buyState.buyPriceUsd || null`（0/NaN/'' → null）；`buyPrice = buyPriceUsd || buyPriceBnb`（0/null → 回落 BNB）
  - `buyTime: buyState.buyTime || now`（0 → now）；`buySignalAt: buyState.buySignalAt ?? buyState.buyTime ?? null`（0 保留）；`buyExecutedPriceBnb: buyState.buyExecutedPriceBnb ?? null`（0 保留）
  - `entryMarketCapBnb` 沿用 `prevPos.entryMarketCapBnb != null`（0 视作已设）
  - `peakProfitPct: pos.peakProfitPct || 0`；`_nbCumBnb || 0`；`_pwRtWaveMax || 0`；`state._maxEqualBundleWallets || 0`；`_famous* || 0`
  - `mcap40TokenAgeSec == null`（松散判 null/undefined，0 已锁存）
  - `tokenAgeAtMcap40Sec: pos.mcap40TokenAgeSec ?? null`；`entryMarketCap: pos.entryMarketCapBnb ?? null`；`buySignalAt` 映射 `?? pos.buyTime ?? null`
  - `anchorMs: pos.buyTime ?? null`（wash stats）
- **`Math.max` 语义**：采用 JS `Math.max`（NaN 传播；任意参数 NaN → NaN）。本片 `Math.max(0, ...)` 用于 `secSince*`（now 非有限时 `Math.max(0, NaN)` = NaN，而 `secSincePeak` 外层 `?` 只判 anchored 时间；`secSinceLastExit` 先判 `Number.isFinite(now)`；`mcap40` 的 `Math.max(0, (ts-createdAtMs)/1000)` 若 ts/createdAt NaN 会得 NaN；Rust 用 `TimeMs=f64` 时须保留该 NaN 传播语义；正常时间字段为有限数）。
- **负零**：`profitPercent` 等若 0 可产出 `0`；`Math.max(0, -0)` 返回 `0`（JS `Math.max(0,-0)` = +0）。`-0` 字段 `rtWaveMax` 若从 `_pwRtWaveMax || 0` 得 +0。fixture 用 `$jsNumber:"-0"` 仅在确实产出时记录；本片正常路径无 `-0`。
- **null vs 缺失**：36 键在完整 `buildFactorMap` 输出**全部存在**（无缺键）；值为 JS `undefined` 时（部分种子派生，如 `highestHolderCountSinceLastBuy`）该键仍 own-property、编码 `$jsUndefined`；`NaN` 编码 `$jsNumber:"NaN"`。`getHolderFactors` 无仓/无 state 返回 `null`；有仓返回 30 键对象（可含 `$jsUndefined`/NaN 值）；`getOpenPositions` 无 state 返回 `[]`、有仓每项 31 键（`positionKey`+30）；硬出口 getter 无触发/无仓返回 `null`；`getEntryPremise` 无前提返回 `null`；`mark*/set*` 多数无返回值（JS `undefined`，编码 `$jsUndefined`），`setEntryPremise`/`markEntryPremiseFailed`/`markEntryPremiseChecking`/`confirmEntryPremise`/`revertEntryAnchors`/`armBurstCooldown` 返回 `boolean`。
- **舍入库**：必须走 `richer_core::jsnum::{to_fixed, parse_float, round}`（真实 JS `toFixed` 浮点行为；见 §0.2 `30.005→30.00` vs `30.015→30.02`）。不得用 Rust `format!("{:.2}")` 替代。

### 2.4 结构 / 顺序 / 不变式

- `state._positions` 是 JS `Map`，插入序；覆盖已有 key 不改变其在 Map 中的位置；`_lastPositionKey` 跟踪最近一次 `setBuyState` 的 key。
- `_firstBlockBuyerBnb` 是 `Map<rawWallet, f64>`，插入序；`_fbExitWatch` 是 `Set<rawWallet>`，按 Map 迭代序插入（状态快照 `$jsSet` 顺序依赖此序）。
- `_pwRtWaveGroups` 是 `Map<"${buyBlk}|${sellBlk}", count>`，插入序；值累加。
- `_slamRing` 是数组，按到达序 push；读点 `slice().sort(...)` 不改原环（JS `Array.prototype.sort` 稳定；参见 §5.7）。
- `_bcRing` 是数组，按到达序 push，FIFO 截断至最近 2000；`view` 不排序。
- `_activityEvents` 按 arrival 序（T4b 写）；`markEntryActivity` 按该序累加 float。
- `entrySmallSellBundle` 候选块 `Set` 迭代序不影响 `latestTs`（取 max）与 `maxW`（取 max）；仅等值 tie 无差异。
- `_lastPositionKey` 删除回退：`clearBuyState(key)` 若 `key===_lastPositionKey` → 取剩余 Map 的**最后一个插入项 key**；若剩余 0 → `null`；若删的不是 `_lastPositionKey` → 不变。
- 两个全局（非 per-position）语义：
  - `_maxEqualBundleWallets` 每次 `setBuyState` 无条件清零（4923），`sinceEntryEqualBundleWallets` 读 state 全局；
  - `_entryPremise` / `_bcArm` 仅当 `_positions.size===0` 由 `clearBuyState` 清；`_entryActTotalBnb30s` / `_entryWeakZhuangShape` / `_boughtByPointType` / `_lastExit*` / `_rebought` 不清。

---

## 3. 状态字段与 PositionState

### 3.1 `TokenState` 字段（本片读写；初值来自 `_createEmptyState` 5541–5579）

| 字段 | 初值 | 写方 / 时机 | 读方 / 说明 |
|---|---|---|---|
| `_positions` | `Map()` | T4f `setBuyState`/`clearBuyState` | T4f 全部读点；T4c/T4e/T4b 只读 |
| `_lastPositionKey` | `null` | `setBuyState` → 新 key；`clearBuyState` 删中时回退剩余末项/null | 顶层因子取此仓；`_nbCumBnb`/`_fbExitAt` 只作用于该仓；`getSlamNoCoverExit` 取 `positions.get(lastKey \|\| 'default')` |
| `_firstBlockBuyerBnb` | `Map()` | 钱包段钩子（3696–3699）：`isBuy && walletAddr && bnbAmount>0 && blockNumber!=null && firstBlockNumber!==null && Number(blockNumber)===firstBlockNumber` → `set(rawWallet, (get\|\|0)+bnbAmount)` | `setBuyState` 构造 `_fbExitWatch`；T4e `firstBlockBuyMaxWalletBnb` 读同一 map（10496）；**不清仓、不按仓重置** |
| `_slamRing` | `null` | `_noteSlamEvent`（直推 processTick 2781 / defer applyWalletTick 4415） | `getSlamNoCoverExit`；不清仓、不复位；Rust 类型 `Option<Vec<SlamEvent>>`（None=null；SlamEvent.ts=TimeMs；bn/li=Option<i64>） |
| `_pendingBuyFire` | `null` | `markBuyFire` 覆盖写；价格段 peakAny 2768–2771 / priceReliable peakRel 3025–3027；`setBuyState` 消费置 null；`clearBuyFire` 置 null | `setBuyState` 回填；T4a hook 读；Rust 类型 `Option<PendingBuyFire{ peak_any_bnb:f64, peak_any_at:Option<TimeMs>, peak_rel_bnb:f64 }>` |
| `_boughtByPointType` | `null` | `markBoughtByPointType` 写一次；`revertEntryAnchors` 清 null；`clearBuyState` **不清** | 因子键 32 |
| `_entryActTotalBnb30s` | `null` | `markEntryActivity` 写一次；`revertEntryAnchors` 清 null；`clearBuyState` 不清 | 因子键 29 |
| `_entryWeakZhuangShape` | `null` | `markEntryWeakZhuang` 写一次（1/0）；`revertEntryAnchors` 清 null；`clearBuyState` 不清 | 因子键 30 |
| `_entryPremise` | `null` | `setEntryPremise` 覆盖写/清；状态机各 API 原地修改；`clearBuyState` 仓位清空时置 null | 因子键 31（现算）；Rust `Option<EntryPremise>`（`since_ms:TimeMs`, `timeout_ms:f64`, `confirmed_at_ms:Option<TimeMs>`） |
| `_lastExitKind` | `null` | `markLastExitKind` 覆盖写（白名单） | 因子键 33 |
| `_lastExitAt` | `null` | `markLastExitKind` 当 `atMs` 有限 number 时写；否则保持 | 因子键 34；Rust `Option<TimeMs>` |
| `_rebought` | `null` | `markRebought` 写一次置 1；不清 | 因子键 36 |
| `_lastExitWeakZhuang` | `null` | `markLastExitWeakZhuang` 覆盖写 1/0；不清 | 因子键 35 |
| `_bcRing`（惰性） | `undefined`（首次 ring 开启且 push 时建 `[]`） | 钱包段钩子 3777–3781：`if (_bcRingEnabled)` push + `>2000` splice 头 | `getBurstCooldownView`（`_bcRing || []`）；Rust `Option<Vec<BurstCrewRow>>`（None=undefined；Some(vec)=array；`BurstCrewRow{ms:f64,side:String,w:Option<String>,bnb:f64}`，可复用 `richer_core::fa_pure_monitors::BurstCrewRow`） |
| `_bcArm`（惰性） | `undefined` | `armBurstCooldown` 覆盖写 `{t0Ms,ownWallets:Set}`；`clearBurstCooldown`/`clearBuyState`(全清) 置 `null` | `getBurstCooldownView`（`!state._bcArm` → null）；Rust `Option<Option<BurstArm>>`（None=undefined，Some(None)=null，Some(Some(v))=object；见 §3.2） |

本片还会读/改下列他片字段（不得本片另建副本）：

| 字段 | 本片动作 | 属主 |
|---|---|---|
| `_maxEqualBundleWallets` | `setBuyState` 置 0；`_positionFactors` 读（`\|\|0`） | T4e 维护（`_settleEqualBundleBlock`） |
| `_bundleCountingSince` | `setBuyState` 若 `== null` 置 `pos.buyTime \|\| now`；`revertEntryAnchors` 置 null | T4e 维护/读；Rust 类型 `Option<TimeMs>`（`TimeMs=f64`，不截断小数；T4a 当前占位 `Option<i64>` 按 Lead 接口补丁改 `Option<TimeMs>`，无整数回退） |
| `_entryBundleBuyClusters` / `_entryBundlePairMinGapSec` / `_bundleClusterTs` | `setBuyState` 不动；`revertEntryAnchors` 清 null/0/null | T4e 维护/读 |
| `_walletEvents` | 钱包段 3766–3772 push+裁剪（按 `quietExitActiveWinMs`） | **写点 T4b**（Lead 签，`wallet.rs` 已实现）；T4f 只读/不重复写；T4b `_snapshotQuietExit` 读 |
| `_walletNetTokens` | `setBuyState` 读（watch 资格）；钱包段主写 | T4a/T4d |
| `_activityEvents` | `markEntryActivity` 读 | T4b 写 |
| `_rtWalletBuyTok` / `_rtWalletSellTok` | `_fbExitAt` 钩子读 | T4e `_roundTripNoteTick` 写 |
| `_sbEqBnbPairCount` | `setBuyState` 快照 `_pwPairCountAtFill`；`getPostFillWashStats` 读 | T4e `_noteSameBlockEqBnbPair` 写 |
| `_famousNearLaunchBuys` / `_famousNearLaunchBuyBnb` / `_famousLaunchZoneBuyBnb` / `_famousLaunchZoneSellBnb` | `setBuyState` 快照锚（`\|\|0`） | T4d 写 |
| `_entrySmallSellBlocks` / `_entrySmallSellBundleCandidateBlocks` / `_walletFirstBuyBlock` | `_entrySmallSellBundleFactors` 读 | T4e `_trackEntrySmallSellBundle` 写 |
| `holderCount` / `currentPriceBnb` / `lastImpliedBnbUsd` / `totalSupply` / `createdAtMs` / `firstBlockNumber` / `_relPriceBnb` | 读 | T4a 写/维护 |

### 3.2 惰性字段编码（T4a §3.3.1 + 本片类型）

- `_bcRing`：初始 `undefined`；首次 ring 开启且 push 时建数组；本片**不清** `_bcRing`。Rust：`Option<Vec<BcRingEntry>>`（`None`=undefined，编码 `$jsUndefined`；`Some(vec)` 编码 JSON 数组）。`BcRingEntry { ms: TimeMs, side: String, w: Option<String>, bnb: f64 }`（字段名编码 `ms/side/w/bnb`；`w` null 保留；可对齐 `richer_core::fa_pure_monitors::BurstCrewRow{ms,side,w,bnb}` 但 FA 存 `bnb: f64` 以保真 0 值）。
- `_bcArm`：初始 `undefined`；`armBurstCooldown` 后对象；`clearBurstCooldown`/`clearBuyState` 全清后为 `null`。Rust：`Option<Option<BurstArmState>>`（外层 `None`=undefined→`$jsUndefined`；`Some(None)`=null；`Some(Some(v))`=object）。`BurstArmState { t0_ms: TimeMs, own_wallets: IndexSet<String> }`（**保序**，编码 `$jsSet` 插入序）；调用 `richer_core::fa_pure_monitors::build_burst_cooldown_view` 时把 `own_wallets` 转为 core 的 `BurstArm { t0_ms, own_wallets: Some(HashSet<String>) }`（core 类型按 `fa_pure_monitors.rs:355`；membership 语义与序无关）。不得把初始 undefined 与清除后的 null 合并。
- 其余字段初值均为 `null`/`Map`/数值，无 undefined（`_entrySmallSellBundlePruneAt` 初值 0 由 T4e 用于节流，T4f 不读写；状态白名单若 T4e 复用需加，§9.2.2 标注）。
- `_positions`：`setBuyState` 创建**全键** PositionState（25 字段全部 present：Value 或 Null）；`patchTokenState` 可种**部分键**（仅 present 键，见 §3.3.1）。

### 3.3 `PositionState`（`pos`）形状（`setBuyState` pos 字面量 4852–4920；副作用 4923–4928）

**统一时间类型**：`pub type TimeMs = f64;`（见 §2.2；所有时间字段用 TimeMs，不用 i64）。**字段槽类型**：`JsField<T>` 四态（§3.3.1；`setBuyState` 全键建全时每字段均为 `Value(T)` 或 `Null`；`patchTokenState` 部分种子时未给字段为 `Missing`）。下表「值类型」指 `JsField<T>` 的 `T`；null 字段在 `JsField<f64>` 中为 `Null` 而非 `Value(null)`。

| 字段 | 初值 / 公式（JS 名） | 值类型 `T` | 说明 |
|---|---|---|---|
| `buyPriceBnb` | `buyState.buyPriceBnb \|\| 0` | f64 | 成本锚（fire 价口径）；0 允许 |
| `buyPriceUsd` | `buyState.buyPriceUsd \|\| null` | f64 | 0/NaN → Null；USD 优先 |
| `buyTime` | `buyState.buyTime \|\| Date.now()` | **TimeMs** | 成交时刻（可小数）；`None`/Some(0)/缺失 → 注入 `now_ms`（Value(now_ms)） |
| `buySignalAt` | `buyState.buySignalAt ?? buyState.buyTime ?? null` | **TimeMs** | 0 保留；`None`/缺失 → 回落原始 `buyState.buyTime`（可为 0）→ 再回落 Null；**不随 buyTime 的 `\|\|` 兜底改写**（§7.8） |
| `buyExecutedPriceBnb` | `buyState.buyExecutedPriceBnb ?? null` | f64 | 0 保留；虚拟/回测 Null |
| `entryMarketCapBnb` | `prevPos && prevPos.entryMarketCapBnb != null ? prevPos.entryMarketCapBnb : (anchorBnb>0 && totalSupply>0 ? anchorBnb*totalSupply : null)` | f64 | 首买锚；**同 key 重复 set 保留**（`!= null` 含 0）；清仓后重置 |
| `entryFamousNearLaunchBuys` | `state._famousNearLaunchBuys \|\| 0` | f64 | 每次 set 重锚（含同 key 补买） |
| `entryFamousNearLaunchBuyBnb` | `state._famousNearLaunchBuyBnb \|\| 0` | f64 | 同上 |
| `entryFamousLaunchZoneBuyBnb` | `state._famousLaunchZoneBuyBnb \|\| 0` | f64 | 同上 |
| `entryFamousLaunchZoneSellBnb` | `state._famousLaunchZoneSellBnb \|\| 0` | f64 | 同上 |
| `entryMaxEqualBundleWallets` | `state._maxEqualBundleWallets \|\| 0` | f64 | 仅审计锚（随后 state 清零）；因子不读此字段 |
| `highestPriceSinceBuyBnb` | `Math.max(anchorBnb, state.currentPriceBnb \|\| 0, pend ? pend.peakAnyBnb : 0)` | f64 | 任意接受价轨峰；fire 窗回填 |
| `highestPriceSinceBuyAt` | `(pend && pend.peakAnyAt) \|\| buyState.buyTime \|\| Date.now()` | **TimeMs** | 峰时刻；pend.peakAnyAt 优先（可早于 buyTime）；可小数 |
| `mcap40TokenAgeSec` | 若 `totalSupply>0 && initHigh*totalSupply >= 40`：`Math.max(0, (((pend && pend.peakAnyAt) \|\| initBuyTime) - createdAtMs)/1000)` else `null` | f64 | 写一次；后续价格段也可写（§5.11） |
| `highestHoldersSinceBuy` | `state.holderCount \|\| 0` | f64 | accepted 价 tick 且 `holderCount >` 时更新（§5.11） |
| `highestHoldersSinceBuyAt` | `buyState.buyTime \|\| Date.now()` | **TimeMs** | 仅状态快照可见，无因子键 |
| `peakProfitPct` | 若 `pend && pend.peakRelBnb>0 && anchorBnb>0`：`Math.max(0, (Math.max(anchorBnb, pend.peakRelBnb)/anchorBnb - 1)*100)` else `0` | f64 | running max；build 头部推进 |
| `_fbExitWatch` | `new Set()`，遍历 `_firstBlockBuyerBnb` 插入序，`b >= 0.1 && (state._walletNetTokens.get(w)\|\|0) > 0` 加入 | IndexSet<String> | raw wallet 保序；入场快照；后续净持仓变化不移出 |
| `_fbExitAt` | `null` | **TimeMs** | 首次清仓锁存；清除 API 置 Null 可重锁 |
| `_fbExitWallet` | `null` | String | 触发钱包 raw |
| `_nbAnchorMs` | `initBuyTime` | **TimeMs** | 成交锚（成交后新买盘整秒+1000 起点） |
| `_nbCumBnb` | `0` | f64 | 成交后外部买入累计（价格段写） |
| `_pwPairCountAtFill` | `state._sbEqBnbPairCount \|\| 0` | f64 | 成交时 pairCount 快照 |
| `_pwRtWaveGroups` | `new Map()` | `IndexMap<String,i64>` | `${buyBlk}\|${sellBlk}` → 笔数（**i64**，与 T4e 统一） |
| `_pwRtWaveMax` | `0` | i64 | 单组最大笔数（**i64**，与 T4e 统一） |

`setBuyState` 在构造 pos 之后**副作用顺序**（4923–4928）：
1. `state._maxEqualBundleWallets = 0;`
2. `if (state._bundleCountingSince == null) state._bundleCountingSince = pos.buyTime || Date.now();`（`Option<TimeMs>`；写入 `Value(TimeMs)`）
3. `state._positions.set(positionKey, pos);`
4. `state._lastPositionKey = positionKey;`
5. `state._pendingBuyFire = null;`

### 3.3.1 部分键种子（`patchTokenState`）与 `JsField<T>` 语义（Lead 裁定 B4）

**四态槽（必须保留缺键/present undefined/null/值）**：
```rust
pub enum JsField<T> { Missing, Undefined, Null, Value(T) }
// 也可写为 Option<Option<Option<T>>>：None=Missing，Some(None)=Undefined，
// Some(Some(None))=Null，Some(Some(Some(v)))=Value；只用三态时退化为 Option<Option<T>>。
```
- **patch 解码**（`_positions` 的 `$jsMap` 值对象）：键缺席 → `Missing`；`{"$jsUndefined":true}` → `Undefined`；`null` → `Null`；数字/字符串/数组/Map/Set → `Value`（嵌套 `_fbExitWatch` `$jsSet`→IndexSet；`_pwRtWaveGroups` `$jsMap`→IndexMap；数值按 JS number 解码为 f64/i64）。`_positions` 整体替换（JS `state._positions = v`）；支持表中全部 25 键；未知键 fixture 报错（T4b/T4c/T4e/T4i 种子均只用已知键）。
- **状态编码**（`encode_state_field(state, "_positions")`）：JS `Map` 按插入序编码 `$jsMap`；每个 pos 对象**只输出非 `Missing` 的键**（`Undefined`→`$jsUndefined`；`Null`→`null`；`Value`→值/嵌套编码；`_fbExitWatch` `$jsSet` 保序、`_pwRtWaveGroups` `$jsMap` 保序）。`setBuyState` 全键仓输出 25 键；T4c 最小种子 `{buyTime,buySignalAt,buyPriceBnb}` 输出恰 3 键；T4b `{buyTime}` 输出 1 键；T4e 五项种子输出 5 键。**不得为缺失字段补默认值/补键**。
- **JS 读取语义（逐算子精确）**：
  - `Missing`/`Undefined` 读作 JS `undefined`；`Null` 读作 `null`；`Value(v)` 读作 v。
  - 算术 `* / + -`：`undefined → NaN`、`null → 0`、`Value(v) → v`。
  - 关系比较 `> >= < <=`：`undefined → NaN`（比较恒 false）；`null → 0`；`Value(v)` 数值比较。
  - `??`/`== null`：Missing/Undefined/Null → nullish；Value（含 0/NaN）非 nullish。
  - `x || 0` / `x || null`：Missing/Undefined/Null/0/NaN → 0（或 null）；其余 Value 返回原值。
  - 真值判断：Missing/Undefined/Null/0/NaN → false；其余 Value 为 true。
  - 编码输出：`undefined` 值（含 `_positionFactors` 计算结果为 undefined 的字段）→ `$jsUndefined`；`NaN` → `$jsNumber:"NaN"`；`null` → `null`。
- **`_positionFactors` 30 键在缺失字段下的行为**（`Missing/Undefined` 行；`Null` 由上面算子语义决定，表中注明特例）：
  - `sinceEntryFamousNearLaunchBuys/BuyBnb`、`sinceEntryFamousLaunchZoneBuyBnb/SellBnb/NetBnb`：`pos.entry*||0` → Missing/Undefined/Null 均 0；差值 = `Math.max(0, state - 0)`。
  - `sinceEntryEqualBundleWallets`：state `_maxEqualBundleWallets||0`，与 pos 字段无关。
  - `secSinceEntrySmallSellBundle` / `entrySmallSellBundleWallets`：`anchor = buySignalAt ?? buyTime`；两者均 Missing/Null → anchor undefined/null → `Number.isFinite` false → `null/0`；仅 buyTime 有值则按 §5.9；无事件 → `null/0`。
  - `buyPrice`：`pos.buyPriceUsd || pos.buyPriceBnb`（JS `||` 返回最后操作数）。Missing 两者 → `$jsUndefined`；Null 两者 → `null`；任一 Value 非零取先者，否则取后者原值（可为 undefined/null）。
  - `buyPriceBnb`：直接读 `pos.buyPriceBnb` → Missing→`$jsUndefined`，Null→`null`，Value→number。
  - `buyTime`（仅 getHolderFactors/getOpenPositions 发射；顶层不发射）：直接读 → Missing→`$jsUndefined`，Null→`null`，Value→TimeMs。
  - `buySignalAt`：`buySignalAt ?? buyTime ?? null` → Missing/Null 跳过；T4b `{buyTime}` → buyTime。
  - `buyExecutedAt`：`buyTime ?? null` → Missing/Null → `null`。
  - `buyExecutedPriceBnb`：`buyExecutedPriceBnb ?? null` → Missing/Null → `null`。
  - `holdDuration`：`holdAnchor = buySignalAt ?? buyTime`；Missing/Null → `holdAnchor` 为 undefined/null（falsy）→ `0`；buySignalAt 有值（含 0）→ 0 得 0，否则 `(now - anchor)/1000`。
  - `realHoldDuration`：`buyTime` Missing/Null/0 → `0`；有值 → `(now - buyTime)/1000`。
  - `profitPercent`：`buyPriceBnb > 0 && currentBnb > 0`；Missing→关系 false，Null→0>0 false → `0`。
  - `highestPriceSinceLastBuy`：`buyPrice` 同式 `highestPriceSinceBuyBnb * (lastImpliedBnbUsd || 0)`；**Missing/Undefined → `NaN * n = NaN`（编码 `$jsNumber:"NaN"`）**；Null → `0 * n = 0`；Value(v) → v×implied。
  - `highestPriceSinceLastBuyBnb`（仅 getHolderFactors/getOpenPositions）：直接读 → Missing→`$jsUndefined`，Null→`null`。
  - `drawdownFromHighestSinceLastBuy`：`peak > 0 && current > 0`；Missing→false → `null`；Null→0>0 false → `null`。
  - `entryMarketCap`：`entryMarketCapBnb ?? null` → Missing/Null → `null`。
  - `peakMarketCapSinceLastBuy` / `mcapPeakBnb`：`peak > 0 && totalSupply > 0`；Missing→false→`null`；Null→false→`null`。
  - `highestHolderCountSinceLastBuy`：直接读 `pos.highestHoldersSinceBuy` → **Missing/Undefined → `$jsUndefined`**；Null→`null`；Value→number。
  - `holderDrawdownFromHighestSinceLastBuy`：`peakHolders > 0`；Missing→false→`null`；Null→false→`null`。
  - `peakProfitPct`：输出 `pos.peakProfitPct || 0` → Missing/Null/NaN/0 → `0`；Value 非零原值。**build 推进**（§5.11 C）：对全部 pos，`p = ((_relPriceBnb - buyPriceBnb)/buyPriceBnb)*100`（仅 buyPriceBnb>0 && rel>0）；`if (p > pos.peakProfitPct)`：existing Missing/Undefined → 比较 false（**不写入**）；Null → `p > 0`（p>0 时写 Value(p)）；Value(v) → p>v 时写。→ 部分种子 `{buyPriceBnb:1e-8,...}` 缺 `peakProfitPct` 时，即使价格涨到 2e-8 输出仍 `0`（实测 §0.2）。
  - `secSincePeak` / `secSinceMcapPeak`：`highestPriceSinceBuyAt ? Math.max(0,(now-at)/1000):null`；Missing/Null/0 → `null`（Value(0) falsy → null）。
  - `mcapRiseHalfSec`：`highestPriceSinceBuyAt != null && buyTime ? Math.max(0,(at-buyTime)/2000):null`；Missing/Null highestAt → `null`；`Value(0)` 通过 `!= null` 但 buyTime 须 truthy；buyTime Missing/Null/0 → `null`；否则计算（峰早于 buy → 钳 0）。
  - `tokenAgeAtMcap40Sec`：`mcap40TokenAgeSec ?? null` → Missing/Null → `null`。
- **`_buildFactorMap` 顶层映射缺失行为**：`positionFactors.buyPrice`/`buyPriceBnb`/`highestPriceSinceLastBuy`/`highestHolderCountSinceLastBuy` 无 `??` 兜底（undefined 保留为 `$jsUndefined`，NaN 保留为 `$jsNumber:"NaN"`）；`entryMarketCap`/`secSincePeak`/`sinceEntry*`/`mcapPeakBnb`/`secSinceMcapPeak`/`mcapRiseHalfSec`/`tokenAgeAtMcap40Sec` 有 `?? null`（undefined/null → null）；`entrySmallSellBundleWallets` 有 `?? 0`；`peakProfitPct` P 恒 number。故最小 T4c 种子实测 top-level 36 键输出见 §0.2；T4b `{buyTime}` 额外 `buyPrice=undefined, buyPriceBnb=undefined`。
- **`getHolderFactors` / `getOpenPositions`**：`_positionFactors` 输出对象 30 键全部 present（缺失派生值为 `undefined` 键编码 `$jsUndefined`，NaN 编码 `$jsNumber:"NaN"`）；`getOpenPositions` 每项 `{positionKey, ...30}` = **31 键**；实测 T4c 最小种子 `getHolderFactors` 30 键中 `buyPrice`（T4b）、`buyPriceBnb`（T4b）、`highestPriceSinceLastBuyBnb`、`highestHolderCountSinceLastBuy` 为 `$jsUndefined`，`highestPriceSinceLastBuy` 为 `NaN`。
- **priceAccepted 循环（§5.11 A）对部分种子的行为**：`priceBnb > pos.highestPriceSinceBuyBnb`：Missing/Undefined → 比较 false（不更新、不新增键）；**Null → `priceBnb > 0` 为真，第一步即把槽更新为 `Value(priceBnb)` 并写入 `highestPriceSinceBuyAt = Value(ts)`（若原缺该键则新增 present 键）**；Value 正常。**紧接着**的 `pos.mcap40TokenAgeSec == null`（Missing/Undefined/Null 均 true）读的是**更新后的** `pos.highestPriceSinceBuyBnb`：① Missing/Undefined 前一步未更新 → `undefined * totalSupply = NaN`，`NaN >= 40` false，不写 `mcap40TokenAgeSec`、不新增键；② **显式 Null 槽前一步已更新为 `Value(priceBnb)` → 用更新后的 `priceBnb * totalSupply >= 40` 判定，成立时写 `mcap40TokenAgeSec = Value(max(0,(ts-createdAtMs)/1000))` 并新增该键**（实测：部分种子 `{buyTime,buySignalAt,buyPriceBnb, highestPriceSinceBuyBnb:null}` + price tick `5e-8`（50 BNB）@T0+2200 → `highestPriceSinceBuyBnb=5e-8, highestPriceSinceBuyAt=T0+2200, mcap40TokenAgeSec=2.2`，pos 由 4 键变 6 键；若种子另显式含 `highestPriceSinceBuyAt:null,mcap40TokenAgeSec:null` 则同两键被覆写为上述值（键数不变）；若 tick 为 `2e-8`（20 BNB）则 `highestPriceSinceBuyBnb=2e-8`、`highestPriceSinceBuyAt=T0+2200`，`mcap40TokenAgeSec` 不锁存——缺键仍缺/显式 null 仍 null）；③ Value 正常。`state.holderCount > pos.highestHoldersSinceBuy`：Missing/Undefined → false（不更新、不新增键）；**Null → `holderCount > 0` 为真 → 更新为 `Value(holderCount)` 并写入/新增 `highestHoldersSinceBuyAt = Value(ts)`**；Value 正常。**限定**：**Missing/Undefined 字段不会被写入/新增键**（T4c 纯缺键三种子 patch 后 price tick 实测 pos 仍只有原 3 键）；**显式 present Null 槽可被同一次 accepted price loop 赋值更新为 Value，并新增伴随键**（`highestPriceSinceBuyAt`/`highestHoldersSinceBuyAt`/`mcap40TokenAgeSec`）。
- **硬出口 getter 对部分种子**：`getFirstBlockBuyerExit` `_fbExitAt == null`（Missing/Null）→ null；Value → `{atMs, wallet: pos._fbExitWallet}`（wallet Missing→`$jsUndefined`）；`clearFirstBlockBuyerExit` 直接执行 JS 赋值 `pos._fbExitAt = null; pos._fbExitWallet = null;` → **两槽都置 `Null`（present null，编码 `"null"`，非 `$jsUndefined`）；若原 pos 缺这两键则同时新增两个 present null 键**（实测部分种子 `{buyTime}` clear 后键集 `buyTime,_fbExitAt,_fbExitWallet`）。`getPostFillBuyStats` `_nbAnchorMs == null` → null（Missing/Null）；否则 `cumBuyBnb = _nbCumBnb ||0`（Missing→0）。`getPostFillWashStats` `_pwPairCountAtFill == null` → null；否则 `anchorMs = buyTime ?? null`、delta 按 `state._sbEqBnbPairCount ||0`。`getPostFillRtWaveStats` `buyTime == null` → null（Missing/Null）；`rtWaveMax = _pwRtWaveMax ||0`（Missing/Null→0）。`getSlamNoCoverExit` `entryMs = buySignalAt ?? buyTime ?? null`（Missing/Null→null）。
- **相关 fixture 期望**：`fa-t4f-partial-seed-001` 覆盖 T4b/T4c/T4e 三种最小种子与 `getTokenState({fields:['_positions']})` 原样键集、`buildFactorMap` 36 键、`getHolderFactors`/`getOpenPositions`、patch 后 price tick；**补显式 Null 槽 + ≥40 BNB tick 用例**（`{buyTime,buySignalAt,buyPriceBnb, highestPriceSinceBuyBnb:null}` + tick 5e-8@T0+2200 → `highestPriceSinceBuyBnb=5e-8, highestPriceSinceBuyAt=T0+2200, mcap40TokenAgeSec=2.2` 并**新增** `highestPriceSinceBuyAt`/`mcap40TokenAgeSec` 两键 4→6 键；若种子已显式含两键 null 则覆写；对照 2e-8 tick → mcap40 不锁存；对照 Missing/Undefined 槽 → 不新增键）；**补 `clearFirstBlockBuyerExit` 于仅 `{buyTime}` pos → 新增 `_fbExitAt:null,_fbExitWallet:null` 两个 present null 键**；`fa-t4f-position-001` 另含 `buyTime=0`/`buySignalAt=0` 显式值用例。

### 3.4 复位 / 隔离

- Rust 建议 `FactorAggregator::new` 每个 fixture 新实例；`TokenState::new` 按 T4a 字段初始化。本片不引入模块级可变状态（`SLAM_NO_COVER` 等为 `const`）。
- 多实例之间 position/state 完全独立；`SharedFaState` 仅名单/override/fresh/market 共享，与 T4f 无新增共享状态。

---

## 4. 36 键逐键规格

> 公共约定：`state` = token state；`now` = build/读取入参（ms）；`pos` = `state._positions.get(state._lastPositionKey)`（顶层因子选仓）；`P` = `_positionFactors(state, pos, now)`（仅持仓时）；无持仓时使用 `positionFactors` 无仓默认对象（9812–9852）。`round2(x)=parseFloat(x.toFixed(2))`。除特别注明外不做舍入。`state` 直发 8 键（#29–#36）即使在无持仓时也照常发射（latch 可能已写，实测 §0.2）。

### 4.1 空仓空态默认值总表（`fa-t4f-default-001` 期望）

| # | 键 | 默认 | # | 键 | 默认 |
|---:|---|---|---:|---|---|
| 1 | `buyPrice` | `0` | 19 | `mcapRiseHalfSec` | `null` |
| 2 | `buyPriceBnb` | `0` | 20 | `tokenAgeAtMcap40Sec` | `null` |
| 3 | `buySignalAt` | `null` | 21 | `sinceEntryEqualBundleWallets` | `null` |
| 4 | `buyExecutedAt` | `null` | 22 | `sinceEntryFamousLaunchZoneBuyBnb` | `null` |
| 5 | `buyExecutedPriceBnb` | `null` | 23 | `sinceEntryFamousLaunchZoneNetBnb` | `null` |
| 6 | `holdDuration` | `0` | 24 | `sinceEntryFamousLaunchZoneSellBnb` | `null` |
| 7 | `realHoldDuration` | `0` | 25 | `sinceEntryFamousNearLaunchBuyBnb` | `null` |
| 8 | `profitPercent` | `0` | 26 | `sinceEntryFamousNearLaunchBuys` | `null` |
| 9 | `highestPriceSinceLastBuy` | `null` | 27 | `secSinceEntrySmallSellBundle` | `null` |
| 10 | `drawdownFromHighestSinceLastBuy` | `null` | 28 | `entrySmallSellBundleWallets` | `0` |
| 11 | `peakMarketCapSinceLastBuy` | `null` | 29 | `entryActTotalBnb30s` | `null` |
| 12 | `entryMarketCap` | `null` | 30 | `entryWeakZhuangShape` | `null` |
| 13 | `highestHolderCountSinceLastBuy` | `null` | 31 | `entryPremiseFailed` | `0` |
| 14 | `holderDrawdownFromHighestSinceLastBuy` | `null` | 32 | `boughtByPointType` | `null` |
| 15 | `peakProfitPct` | `null` | 33 | `lastExitKind` | `null` |
| 16 | `secSincePeak` | `null` | 34 | `secSinceLastExit` | `null` |
| 17 | `mcapPeakBnb` | `null` | 35 | `lastExitWeakZhuang` | `null` |
| 18 | `secSinceMcapPeak` | `null` | 36 | `rebought` | `null` |

> 注意 #29–#36 无持仓但 latch 已写时输出 latch 值（实测 §0.2），不是恒默认。

### 4.2 位置因子 28 键（#1–#28；来自 `_positionFactors`，无仓取默认）

| # | 键 | 类型/单位 | 精确公式（含短路/舍入） | 写点 / 依赖 | null/边界 | 实测最小例 | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 1 | `buyPrice` | number | `pos.buyPriceUsd \|\| pos.buyPriceBnb`（USD 优先；0/null → BNB） | `setBuyState`（buyPriceUsd/buyPriceBnb） | 无仓 0；两价均 0 → 0；buyPriceUsd 0 → BNB | `buyPriceUsd=7.45e-6, buyPriceBnb=1e-8` → `7.45e-6`（0.2 探针） | `_test_fourmeme_fa_factors`（基线条目） |
| 2 | `buyPriceBnb` | number BNB | `pos.buyPriceBnb`（set 时 `buyState.buyPriceBnb \|\| 0`） | `setBuyState` | 无仓 0；0 允许 | `1e-8` | `_test_prebuy_peak_backfill` G4/F3、`_test_mcap_arc_exit` |
| 3 | `buySignalAt` | number ms\|null | `pos.buySignalAt ?? pos.buyTime ?? null` | `setBuyState` | 无仓 null；0 保留；缺失回落 buyTime | `T0+1000`（buySignalAt） | `_test_prebuy_peak_backfill` G3/F3、`_test_mcap_arc_exit` |
| 4 | `buyExecutedAt` | number ms\|null | `pos.buyTime ?? null` | `setBuyState` | 无仓 null | `T0+2000` | `_test_prebuy_peak_backfill` G4 |
| 5 | `buyExecutedPriceBnb` | number\|null | `pos.buyExecutedPriceBnb ?? null` | `setBuyState`（`buyExecutedPriceBnb ?? null`） | 无仓 null；0 保留；虚拟/回测=null | `1.1e-8`；缺省 null（G6） | `_test_prebuy_peak_backfill` G5/G6 |
| 6 | `holdDuration` | number s | `holdAnchor = pos.buySignalAt ?? pos.buyTime; holdAnchor ? (now - holdAnchor)/1000 : 0` | pos 锚；`now` 入参 | 无仓 0；锚为 0 → 0；不取 max（now<锚 得负） | `now=T0+62000, buySignalAt=T0+1000` → `61` | `_test_prebuy_peak_backfill` G1/F4、`_test_entry_market_cap` |
| 7 | `realHoldDuration` | number s | `pos.buyTime ? (now - pos.buyTime)/1000 : 0` | pos.buyTime | 无仓 0；buyTime 0→0 | 同例 → `60`；G2 43 | `_test_prebuy_peak_backfill` G2/F4、`_test_entry_market_cap` E |
| 8 | `profitPercent` | number % | `if buyPriceBnb>0 && currentPriceBnb>0: ((cur - buy)/buy)*100 else 0` | pos.buyPriceBnb、`state.currentPriceBnb` | 无仓 0；buy=0/cur=0 → 0（非 -100）；raw 不舍入 | `buy=100, cur=83.9` → `-16.099999999999994`；`buy=1e-8,cur=1.5e-8` → `49.999999999999986` | `_test_prebuy_peak_backfill` A4/F6、`_test_high_profit_no_backing_exit` C2 |
| 9 | `highestPriceSinceLastBuy` | number USD | `pos.highestPriceSinceBuyBnb * (state.lastImpliedBnbUsd \|\| 0)` | pos.highestPriceSinceBuyBnb（accepted 价格峰 + pend 回填）、lastImpliedBnbUsd | 无仓 null；有仓恒 number（无汇率为 0，不 null） | 峰 1e-8、implied 745 → `7.45e-6`；比例例 123.6（implied 1） | 无 FA 专门断言（`_test_token_pool_buytime` 是 tokenPool 字段非 FA）→ 必须补 fixture |
| 10 | `drawdownFromHighestSinceLastBuy` | number %\|null | `if peak>0 && currentPriceBnb>0: ((cur - peak)/peak)*100 else null` | pos.highestPriceSinceBuyBnb、currentPriceBnb | 无仓 null；峰/现价任一 ≤0 → null；0 表示在峰顶 | `83.9 vs 123.6` → `-32.119741100323616` | `_test_prebuy_peak_backfill` A3、`_test_sec_since_peak` A/B、`_test_mcap_arc_exit` B |
| 11 | `peakMarketCapSinceLastBuy` | number BNB\|null | `pos.highestPriceSinceBuyBnb>0 && state.totalSupply>0 ? pos.highestPriceSinceBuyBnb * state.totalSupply : null` | pos 峰（任意接受价轨）；totalSupply | 无仓 null；无 supply → null | 1e-8×1e9=`10`；2.5e-8×1e9=`25` | `_test_mcap_bnb_domain` D1（8000）、`_test_mcap_arc_exit` B1/C1（15/25） |
| 12 | `entryMarketCap` | number BNB\|null | `pos.entryMarketCapBnb ?? null` | setBuyState：同上（prev 非 null 保留，否则 anchorBnb×supply） | 无仓 null；anchor 0 或 supply 0 → null；补买保留首锚；清仓重置 | `6.5e-6×1e9=6500`；同 key 补买 `9e-6` 后仍 6500；清仓再买取新值 | `_test_entry_market_cap` A/B/C/D（28/0） |
| 13 | `highestHolderCountSinceLastBuy` | number\|null | `pos.highestHoldersSinceBuy` | setBuyState 初始 `holderCount\|\|0`；accepted 价 tick 时若 `state.holderCount >` 更新（2762–2765） | 无仓 null；有仓 0 起 | 入场 1→涨 3→回 1：`3`（峰不回退） | **无 JS 测试提及** → P0 必补 fixture（含 direct vs defer） |
| 14 | `holderDrawdownFromHighestSinceLastBuy` | number %\|null | `if pos.highestHoldersSinceBuy>0: ((state.holderCount - pos.highestHoldersSinceBuy)/pos.highestHoldersSinceBuy)*100 else null` | pos 峰 holder、state.holderCount | 无仓 null；峰 0 → null；当前 0 → -100 | 峰 3 现 1 → `-66.66666666666666`；峰=现 → `0` | **无 JS 测试提及** → P0 必补 fixture |
| 15 | `peakProfitPct` | number %\|null | build 前推进：对**所有** pos：`if buyPriceBnb>0 && _relPriceBnb>0 { p=((_relPriceBnb-buy)/buy)*100; if (p > pos.peakProfitPct) pos.peakProfitPct=p }`；`P` 返回 `pos.peakProfitPct \|\| 0` | `_buildFactorMap` 9803–9809（完整路径/带 neededKeys 完整路径）；setBuyState pend 回填初值 | 无仓 null（**有仓 0**）；回撤不回退；`getHolderFactors` 不推进（可能滞后） | 峰 3e-8 / 买 1e-8 → `200`；回 2e-8 仍 `200`（C2）；fire 回填 `23.599999999999998` | `_test_high_profit_no_backing_exit` C2、`_test_prebuy_peak_backfill` A2/E1/E3/H1、`_test_sec_since_peak` C2/E1/F2、`_test_fourmeme_fa_factors` scenarioPeakProfit |
| 16 | `secSincePeak` | number s\|null | `pos.highestPriceSinceBuyAt ? Math.max(0,(now - pos.highestPriceSinceBuyAt)/1000) : null` | pos.highestPriceSinceBuyAt（accepted 峰时刻 + pend 回填） | 无仓 null；峰时刻 0 → null；不取整；now<峰→0 | `now=T0+62000, 峰时刻 T0+2000` → `60`；峰 T0+30000、now T0+40000 → `10`；E2 30；F1 10 | `_test_sec_since_peak` B/C/D/E/F/G、`_test_prebuy_peak_backfill` |
| 17 | `mcapPeakBnb` | number BNB\|null | 与 #11 同式：`highestPriceSinceBuyBnb>0 && totalSupply>0 ? peak*supply : null` | 同 #11 | 无仓 null；无 supply null | `25`（C1）、`30`（D3）、`35`（F3）、`null`（H1） | `_test_mcap_arc_exit` A–I（44/0） |
| 18 | `secSinceMcapPeak` | number s\|null | 与 #16 同式（同锚 `highestPriceSinceBuyAt`） | 同 #16 | 无仓 null；峰时刻 0 → null | `secSincePeak` 同值：`10`（C3/D2/F2） | `_test_mcap_arc_exit` C2/C3/D2/F2/H2/I |
| 19 | `mcapRiseHalfSec` | number s\|null | `pos.highestPriceSinceBuyAt != null && pos.buyTime ? Math.max(0,(highestPriceSinceBuyAt - buyTime)/2000) : null` | 峰时刻、buyTime（均 TimeMs） | 无仓 null；峰早于 buyTime → 0（不是 null）；峰时刻 null/Missing → null；`highestPriceSinceBuyAt=0`（仅 patch 种子可达）时 `!= null` 通过、有 buyTime 则算得 `0`（非 null）；buyTime 0/Missing/Null → null | `峰 T0+39000, buy T0+10000` → `14.5`；再峰 T0+59000 → `24.5`；入场即峰 → `0`；fire 回填早于 buyTime → `0` | `_test_mcap_arc_exit` B2/C2/D1/F4/G1/H2/I |
| 20 | `tokenAgeAtMcap40Sec` | number s\|null | setBuyState 初始化（§3.3）或 accepted 价格 tick 首次 `pos.highestPriceSinceBuyBnb*totalSupply >= 40` 时 `Math.max(0,(ts - createdAtMs)/1000)`；写一次不再改 | 写点 2758–2761（`ts`=tick 时间戳）；阈值 `fa_shared_constants::SELL_CAP_LINES.mega_cap_bnb=40` | 无仓 null；从未到达 null；总供给 0 → null；回落/再涨不覆写；清仓→null 再买重算 | **入场 <40 场景**（buyPriceBnb=1e-8,created T0）：入场 null → T0+10000 20 BNB null → T0+61000 4e-8 恰 40 → `61` → 回落再涨仍 `61`；**入场 ≥40 场景**（buyPriceBnb=5e-8,buyTime=T0+5000,created T0）：setBuyState 当刻锁存 `5`，之后 20/40 BNB tick 恒 `5`（不回退 null）；fire 峰 T0+3000 → `3` | `_test_mega_cap_first_reach` A1–A6（9/0）；`fa-t4f-firebackfill-001`/`position-001` |
| 21 | `sinceEntryEqualBundleWallets` | number\|null | `P` 返回 `state._maxEqualBundleWallets \|\| 0`（**不读 pos 锚**；setBuyState 已清零） | T4e 维护 `_maxEqualBundleWallets`；setBuyState 清零 4923 | 无仓 null；有仓 0（无簇） | 入场前 9 簇被清零；入场后 5 簇 → `5`（C1） | `_test_since_entry_bundle_wave` C1/D1，`_test_entry_premise` L2 |
| 22 | `sinceEntryFamousLaunchZoneBuyBnb` | number BNB\|null | `Math.max(0, (state._famousLaunchZoneBuyBnb\|\|0) - (pos.entryFamousLaunchZoneBuyBnb\|\|0))` | T4d 计数器写；setBuyState 锚 | 无仓 null；差值负数钳 0 | 锚后域内买 0.35 → `0.35`（L1） | `_test_since_entry_factors` L |
| 23 | `sinceEntryFamousLaunchZoneNetBnb` | number BNB\|null | `BuyBnb差值 - SellBnb差值`（可负；两差值各自先 `Math.max(0,·)`） | 同上 | 无仓 null；可 ≤0 | 0.35−0.25=`0.10`（L1）；0.25−1.0=`-0.75`（L2） | `_test_since_entry_factors` L1b/L2/L4 |
| 24 | `sinceEntryFamousLaunchZoneSellBnb` | number BNB\|null | `Math.max(0, (state._famousLaunchZoneSellBnb\|\|0) - (pos.entryFamousLaunchZoneSellBnb\|\|0))` | T4d；锚 | 无仓 null | 0.25（L1） | `_test_since_entry_factors` L1 |
| 25 | `sinceEntryFamousNearLaunchBuyBnb` | number BNB\|null | `Math.max(0, (state._famousNearLaunchBuyBnb\|\|0) - (pos.entryFamousNearLaunchBuyBnb\|\|0))` | T4d；锚 | 无仓 null | 0.2（L3） | `_test_since_entry_factors` J/L3 |
| 26 | `sinceEntryFamousNearLaunchBuys` | number\|null | `Math.max(0, (state._famousNearLaunchBuys\|\|0) - (pos.entryFamousNearLaunchBuys\|\|0))` | T4d；锚 | 无仓 null；入场前计数不进差值 | 2（J1）；1（J3b）；补买/清仓重锚 0（J3c） | `_test_since_entry_factors` J1–J4 / L3 |
| 27 | `secSinceEntrySmallSellBundle` | number s\|null | `_entrySmallSellBundleFactors`：见 §5.9；`latestTs!==null ? parseFloat(Math.max(0,(now-latestTs)/1000).toFixed(2)) : null` | 读 T4e 状态三字段；锚 `pos.buySignalAt ?? pos.buyTime` | 无仓 null；无合格事件 null；now<e.ts 不计；now 非有限/锚非有限 → null/0 | 事件 ts=T0+20000：now=+20000→`0`；+5000ms→`5`；+30000ms→`30`；+30010ms→`30.01`；dt=5ms→`0.01`；dt=15ms→`0.01` | `_test_entry_small_sell_bundle_exit` B/C（20/0） |
| 28 | `entrySmallSellBundleWallets` | integer | `maxW`（所有在 `[anchor,now]` 内且合格的候选块的合格钱包数最大值；无→0） | 同 #27 | 无仓默认 0；无事件 0 | 10（B1/B2/B9）；9 钱包不成立→0（B2）；0.0149/0.1501 出界→0（B3） | `_test_entry_small_sell_bundle_exit` B1–B10/C |

### 4.3 状态 latch / 离场 8 键（#29–#36；state 直发，无仓也发射）

| # | 键 | 类型 | 精确公式 | 写点 / 依赖 | null/边界 | 实测最小例 | 测试锚 |
|---:|---|---|---|---|---|---|---|
| 29 | `entryActTotalBnb30s` | number BNB\|null | `state._entryActTotalBnb30s != null ? state._entryActTotalBnb30s : null` | `markEntryActivity` 写一次（§5.5） | 未锁存 null；锁存 0 是 0；清仓不清；revert 清 | 锁存 6（§0.2）；零成交锁存 0；测试 B1 0.4 | `_test_entry_activity_latch` A–D（21/0） |
| 30 | `entryWeakZhuangShape` | 0\|1\|null | `state._entryWeakZhuangShape != null ? value : null` | `markEntryWeakZhuang` 写一次（bool） | 未锁存 null；清仓不清；revert 清 | true→`1`；false→`0`；'yes'→null | `_test_weak_zhuang_system` B（37/0）、`_test_entry_premise` L2 |
| 31 | `entryPremiseFailed` | 0\|1 | `(ep && !ep.confirmed && (ep.failed===true \|\| (typeof now==='number' && isFinite(now) && now > ep.sinceMs + ep.timeoutMs))) ? 1 : 0` | `state._entryPremise`；`now` 入参；10588–10592 | 无前提/已确认/未超时 0；**严格 `>`**；failed 终态 1；清仓前提清除→0 | `since=T0+1500,timeout=3000`：now=T0+4500→0；T0+4501→1；confirmed→0；failed=true→1（F7） | `_test_entry_premise` F7、G/H/J/K/L |
| 32 | `boughtByPointType` | string\|null | `state._boughtByPointType != null ? value : null` | `markBoughtByPointType` 写一次；revert 清；清仓不清 | 未标 null；空串/非字符串 no-op；可写空白串（仅 `!pointType` 拒） | `'mm_early_confirm'`→`'mm_early_confirm'`；二次不覆盖；`''`→null | `_test_bought_by_point_type`（7/7）、`_test_entry_premise` L2/L4 |
| 33 | `lastExitKind` | string\|null | `state._lastExitKind != null ? value : null` | `markLastExitKind` 覆盖写（白名单 5 值） | 未卖 null；非白名单 no-op | `'stall'→'stall'` 后 `'downtrend'` 覆盖；`'bad'` no-op（B2–B5） | `_test_corrective_reentry` B1–B5（基线 4 红见 §10） |
| 34 | `secSinceLastExit` | number s\|null | `state._lastExitAt != null && typeof now==='number' && isFinite(now) ? Math.max(0, parseFloat(((now - _lastExitAt)/1000).toFixed(2))) : null` | `_lastExitAt`（markLastExitKind atMs）；10974–10975；子集 9417–9418 同式 | 无卖出 null；负差钳 0；非有限 now null；舍入 2 位 | at=T0+1000：now=T0+1900→`0.9`；+2234→`1.23`；now<T0+1000→`0`；NaN→`null` | `_test_corrective_reentry` B2/B3 |
| 35 | `lastExitWeakZhuang` | 0\|1\|null | `state._lastExitWeakZhuang != null ? value : null` | `markLastExitWeakZhuang` 覆盖写（JS `hit ? 1 : 0`） | 未发生过 null；清仓不清；revert 不清；**Rust typed API `hit: bool`**（true→1/false→0）；JS 非 boolean truthy（`'yes'`→1）属动态类型 quirk 标 jsOnly（生产引擎恒传 boolean） | `true`→`1`；`false`→`0`；二次覆盖（C4/C5）；`'yes'`→1 jsOnly | `_test_corrective_reentry` C4/C5 |
| 36 | `rebought` | 1\|null | `state._rebought != null ? value : null` | `markRebought` 写一次置 1 | 未回补 null；写一次不覆盖；清仓不清 | 首次→`1`；重复仍 `1`（C2） | `_test_corrective_reentry` C1–C3 |

---

## 5. API 逐方法精确语义（行号 + 返回 + 副作用 + 边界）

> 统一约定：无 state 时，多数写 API 为静默 no-op（返回 `undefined`），除 `setEntryPremise` 返回 `false`、`revertEntryAnchors` 返回 `false`、`armBurstCooldown` 返回 `false`、`get*` 返回 `null`/`[]`。以下逐条列清。

### 5.1 `setBuyState(tokenAddress, buyState, positionKey='default')`（4837–4929）

1. 取 state：**无 state → return（不检查 buyState、不抛；`setBuyState('unknown', null)` 直接返回 undefined）**。**有 state 且 `buyState` 为 `null`/`undefined`** → 解引用 `buyState.buyPriceBnb` 抛 `TypeError: Cannot read properties of null (reading 'buyPriceBnb')`（`undefined`/缺省同理 message `"Cannot read properties of undefined (reading 'buyPriceBnb')"`）。Rust 生产 typed API 接收 `&BuyState`；harness op `setBuyState` 的 Value 适配层对**有 state** 的 `null`/`undefined` 返回 `FaError::JsTypeError { message }`（逐字），fixture 用 `expectId` + `$jsThrow` 锁定（非 jsOnly）；无 state 用例普通返回 `$jsUndefined` 不抛；`{}` 合法（字段缺省按 §5.1 默认：`buyPriceBnb=0,buyPriceUsd=null,buyTime=now,buySignalAt=null,buyExecutedPriceBnb=null`；op 解码 `BuyState` 时 `buyPriceBnb` 缺失须 unwrap_or(0)，`buyTime` 缺失 None）。
2. `pend = state._pendingBuyFire || null`
3. `anchorBnb = buyState.buyPriceBnb || 0`
4. `prevPos = state._positions.get(positionKey) || null`
5. `initBuyTime = buyState.buyTime || Date.now()`（Rust：`buy_time` 为 None 或 Some(0) → `now_ms`；负值/非零保留）
6. `initHighSinceBuyBnb = Math.max(anchorBnb, state.currentPriceBnb || 0, pend ? pend.peakAnyBnb : 0)`
7. `initMcap40TokenAgeSec = (state.totalSupply > 0 && initHighSinceBuyBnb * state.totalSupply >= 40) ? Math.max(0, (((pend && pend.peakAnyAt) || initBuyTime) - state.createdAtMs) / 1000) : null`
   - 注：`(pend && pend.peakAnyAt) || initBuyTime` 用 truthy：`peakAnyAt=0`/null 回落 initBuyTime。
8. 构造 `pos`（字段逐项见 §3.3；特别注意 `buyPriceUsd: buyState.buyPriceUsd || null`、`buySignalAt: buyState.buySignalAt ?? buyState.buyTime ?? null`、`buyExecutedPriceBnb: buyState.buyExecutedPriceBnb ?? null`、`entryMarketCapBnb` 只看 `prevPos.entryMarketCapBnb != null` 保留、famous 各锚当前 counter、`_fbExitWatch` 快照、`peakProfitPct` pend 回填式、`_nbAnchorMs=initBuyTime`、`_nbCumBnb=0`、`_pwPairCountAtFill=state._sbEqBnbPairCount||0`、`_pwRtWaveGroups=new Map()`、`_pwRtWaveMax=0`）。
9. 副作用：`_maxEqualBundleWallets=0`；`if (_bundleCountingSince == null) _bundleCountingSince = pos.buyTime || Date.now()`；`_positions.set(positionKey, pos)`；`_lastPositionKey=positionKey`；`_pendingBuyFire=null`。
10. 返回 `undefined`。
11. **多仓 / 覆写语义**：
    - 同 key 再次 set：Map 位置不变（保持原插入序）；`prevPos.entryMarketCapBnb != null` 保留首买锚，否则重新计算；**其余锚（famous 四键、`entryMaxEqualBundleWallets`）均重新从当前 state 快照（即重锚为 0 差值）**；`_fbExitWatch` 重算；`_fbExitAt`/`_fbExitWallet` 重置 null；`_nbAnchorMs`/`_nbCumBnb` 重置；`_pw*` 重置；`peakProfitPct` 按本次 pend 重算（无 pend → 0）。
    - 新 key：`_lastPositionKey` 指向新 key；旧仓保留在其 Map 位置。
    - `positionKey` 参数缺省仅对 `undefined` 生效（传 `null` 则 Map key 为 null；typed Rust 用显式 `&str`）。
12. 数值例：见 §0.2（基本持仓 / fire 回填 / mcap40 / 多仓）。

### 5.2 `clearBuyState(tokenAddress, positionKey='default')`（4934–4946）

1. 无 state → return。
2. `_positions.delete(positionKey)`。
3. 若 `_lastPositionKey === positionKey`：`remaining = [..._positions.keys()]`；`_lastPositionKey = remaining.length ? remaining[remaining.length-1] : null`（**Map 插入序末项**，不是最近 set 时间）。
4. 若 `_positions.size === 0`：`state._bcArm = null`（即使原为 undefined）；`state._entryPremise = null`。
5. 不清：`_pendingBuyFire`、`_firstBlockBuyerBnb`、`_slamRing`、`_bcRing`、`_boughtByPointType`、`_entryActTotalBnb30s`、`_entryWeakZhuangShape`、`_lastExitKind`、`_lastExitAt`、`_lastExitWeakZhuang`、`_rebought`、`_maxEqualBundleWallets`、`_bundleCountingSince`；不重置 `_famous*` 计数。
6. 返回 `undefined`。
7. 边界：删不存在的 key 且原 positions 已空 → 仍执行步骤 4（arm/premise 置 null）；positions 非空 → `_lastPositionKey` 不变（若删的不是 last）或按剩余末项回退。

### 5.3 pending fire：`markBuyFire` / `clearBuyFire` 与写点

- `markBuyFire(tokenAddress, firePriceBnb)`（4594–4602）：
  - 无 state → return `undefined`。
  - `state._pendingBuyFire = { peakAnyBnb: Math.max(firePriceBnb || 0, state.currentPriceBnb || 0), peakAnyAt: null, peakRelBnb: 0 }`。
  - **覆盖式单槽**（再次 fire 重置，旧 pending 不合并）；不继承旧峰；不触碰 `_positions`。
  - 边界：`firePriceBnb` 缺失/0/**NaN** → `firePriceBnb || 0` 为 `0`（JS `NaN` falsy），故 `peakAnyBnb = Math.max(0, state.currentPriceBnb || 0)`（**不是 NaN 传播**；实测 current=1e-8 → `1e-8`，current=0 → `0`）；`firePriceBnb=Infinity` → `Infinity || 0 = Infinity` → `peakAnyBnb=Infinity`（编码 `$jsNumber:"Infinity"`）。Rust f64 严格复刻 `||` 语义（Lead 裁定；纳入 fixture，不标 jsOnly）。
- `clearBuyFire(tokenAddress)`（4605–4609）：无 state → return；否则 `state._pendingBuyFire = null`；返回 `undefined`；幂等。
- 写点（`processTick`）：
  - `const _pend = state._pendingBuyFire;`（2734；在价格追踪前取引用）
  - accepted 分支（2736–2775，条件 `!chainLate && priceBnb>0 && !priceOutlier`）：若 `_pend && priceBnb > _pend.peakAnyBnb` → `peakAnyBnb=priceBnb; peakAnyAt=ts`。**尘 tick（bnb<minPriceUpdateBnb）仍 accepted → 推进 peakAny；outlier/chainLate 不推进**。
  - priceReliable 分支（2785+，2785–3027 段内 3025–3027）：若 `_pend && priceBnb > _pend.peakRelBnb` → `peakRelBnb=priceBnb`（只吃可靠价、不记录时刻）。
  - 同时持仓峰（2749–2766）与 pending peakAny 同门：更新 `pos.highestPriceSinceBuyBnb/At`、`pos.mcap40TokenAgeSec`、`pos.highestHoldersSinceBuy/At` 也在 accepted 分支。
- 消费：`setBuyState` 读取并向 pos 回填（§3.3/§5.1），随后置 null；无 pending 时所有回填项退化为旧行为（`highest=Math.max(anchor,current)`、`peakProfitPct=0`、`highestPriceSinceBuyAt=buyTime||now`、`mcap40` 按 initHigh）。测试 `_test_prebuy_peak_backfill` F/H 锁定无 mark 逐位一致。
- 数值例：§0.2 0xc7fe 比例；测试 E 组 clearBuyFire 后 peakProfitPct=20（靠 build 对回落价 120 vs 100 的 running max），对照组未 clear=50。

### 5.4 入场 / 离场 latch API（写入与校验）

| API | 行为（JS 精确） | 返回 | 边界 / 幂等 |
|---|---|---|---|
| `markBoughtByPointType(token, pointType)` 4629–4635 | 无 state return；`state._boughtByPointType != null` → return（写一次）；`typeof pointType !== 'string' \|\| !pointType` → return；否则赋值 | undefined | 写一次首买定终身；补买/清仓不覆盖；`''`/null/数字 no-op；只有 `!pointType` 判空（空白串 `' '` 接受）；`revertEntryAnchors` 清后新写生效（L4） |
| `markEntryActivity(token, asOfMs)` 4649–4663 | 无 state return；latch != null → return（写一次）；`typeof asOfMs !== 'number' \|\| !isFinite` → return；`lo = asOfMs - 30000`；`act30=0`；遍历 `state._activityEvents`：`e.ts >= lo && e.ts <= asOfMs` → `act30 += e.bnb`；若 `isFinite(act30)` 写 latch | undefined | **双闭区间**；不改 `_activityEvents`；不调 prune；清仓不清；revert 清；空环写 `0`；非有限 asOf（NaN/null/字符串/Infinity/对象）no-op；未注册 token no-op |
| `markEntryWeakZhuang(token, isWeak)` 4674–4680 | 无 state return；latch != null → return（写一次）；`typeof isWeak !== 'boolean'` → return；`latch = isWeak ? 1 : 0` | undefined | 严格 boolean；0 也算已锁存；清仓不清；revert 清；`'yes'` no-op |
| `markLastExitKind(token, kind, atMs)` 4801–4807 | 无 state return；`kind` ∉ `{'stall','downtrend','weak_zhuang','mm_exit','other'}` → return；`state._lastExitKind = kind`；若 `typeof atMs==='number' && isFinite(atMs)` → `state._lastExitAt = atMs` | undefined | **覆盖写**；非白名单 no-op（不写 kind 也不写 at）；atMs 缺失/非有限保留旧 `_lastExitAt`（不清空）；清仓不清 |
| `markLastExitWeakZhuang(token, hit)` 4818–4822 | 无 state return；`state._lastExitWeakZhuang = hit ? 1 : 0` | undefined | 覆盖写；无 boolean 校验（truthy/falsy）；undefined→0；清仓不清；revert 不清 |
| `markRebought(token)` 4830–4835 | 无 state return；`state._rebought != null` → return（写一次）；否则 `state._rebought = 1` | undefined | 写一次；清仓不清；revert 不清（实测 §0.2） |
| `revertEntryAnchors(token)` 4741–4752 | 无 state return false；清：`_bundleCountingSince=null`、`_entryBundleBuyClusters=0`、`_entryBundlePairMinGapSec=null`、`_bundleClusterTs=null`、`_boughtByPointType=null`、`_entryActTotalBnb30s=null`、`_entryWeakZhuangShape=null`；返回 true | bool | 恰 7 字段（L2）；不动 `_lastExitKind/_lastExitAt/_lastExitWeakZhuang/_rebought/_entryPremise/_slamRing/_firstBlockBuyerBnb/_positions/_famous*`；只由引擎 `_revertPremiseRound` 在撤回回合成功后调用（L3） |

> `entryWeakZhuangShape` 与 `boughtByPointType` 的 revert：见 `_test_entry_premise` L2/L4（revert 后可由再买重新写一次）。

### 5.5 entry premise 状态机全 API（4696–4786）

**状态对象 `state._entryPremise`** 形状（非 null 时）：
```js
{
  confirmTypeId: string,        // 非空字符串（空白串通过校验；仅 !x 判空）
  sinceMs: number,              // finite
  timeoutMs: number,            // finite 且 > 0
  confirmGate: boolean,         // confirmGate !== false（默认 true）
  confirmCondition: string|null,// undefined/null → null；否则必须非空白字符串，原样存储（不去 trim）
  failed: boolean,              // 初始 false
  confirmed: boolean,           // 初始 false
  confirmedAtMs: number|null,   // 初始 null
  checking: boolean             // 初始 false
}
```

| API | 输入校验 / 行为 | 返回 |
|---|---|---|
| `setEntryPremise(token, premise)` 4696–4712 | 无 state → `false`。`premise === null \|\| premise === undefined` → `state._entryPremise = null; return true`（**覆盖写清**）。否则解构 `premise || {}`；拒绝（返回 `false`、不写、旧值保留）：`confirmTypeId` 非非空 string；`sinceMs` 非 finite number；`timeoutMs` 非 finite number 或 `<=0`；`confirmCondition` 既非 undefined/null 且（非 string 或 `trim()` 为空）。通过则覆盖写新对象，`confirmGate: confirmGate !== false`、`confirmCondition: typeof confirmCondition === 'string' ? confirmCondition : null` | boolean |
| `markEntryPremiseFailed(token)` 4718–4724 | `p = state._entryPremise`；`!p \|\| p.confirmed \|\| p.failed` → false；否则 `p.failed = true`；返回 true | boolean（写一次） |
| `getEntryPremise(token)` 4727–4731 | 无 state 或无 premise → `null`；否则 `{...p}` 浅拷贝（调用方改动不污染；字段全为原始值） | object\|null |
| `revertEntryAnchors(token)` 4741–4752 | 见 §5.4 | boolean |
| `markEntryPremiseChecking(token)` 4759–4765 | `p` 不存在 / `p.confirmed` / `p.checking` → false；否则 `p.checking=true` 返回 true（**不检查 `failed`**：failed=true 且未 confirmed/checking 时仍可置 checking） | boolean |
| `releaseEntryPremiseChecking(token)` 4768–4772 | `if (p) p.checking = false;` 无返回值（无 p 也 no-op；已 confirmed 也清 checking） | undefined |
| `confirmEntryPremise(token, atMs)` 4779–4786 | `!p \|\| p.confirmed` → false；否则 `p.confirmed=true`；`p.confirmedAtMs = typeof atMs==='number' && isFinite(atMs) ? atMs : null`；返回 true（**即使此前 failed=true 也可确认**；已 confirmed 写一次不改 confirmedAtMs） | boolean |

**与引擎的契约（只读/调用约定，不属 FA 实现）**：
- `AbstractTradingEngine._premiseArmAtFill(token, pointTypeId, fillMs)`（AbstractTradingEngine 3080–3095）：启用时类型带 premise → `setEntryPremise(token, {confirmTypeId, sinceMs: fillMs, timeoutMs, confirmGate: p.confirmGate, confirmCondition: p.confirmCondition})`；类型不带 premise/无类型 → `setEntryPremise(token, null)`；未启用 → 不调用（FA 锁存保持 null）；返回 FA 写入结果。
- `_premiseObserve`（3150–3195 附近）：读 `getEntryPremise`；confirmed → `'none'`；checking → `'none'`（不超时不离场）；满足确认判据：`confirmGate=true`（默认）→ `markEntryPremiseChecking` 成功返回 `'holds'`，`confirmGate=false` → `confirmEntryPremise(token, nowMs)` 返回 `'confirmed'`；到期（`nowMs > sinceMs+timeoutMs`，严格大于）→ `'due'`；未到期 → `'wait'`。
- `_premiseConfirmGate`（3240–3285）：门通过 → `confirmEntryPremise(token, nowMs)`；门拒 → `markEntryPremiseFailed(token)` 返回 `'due'`（之后 `entryPremiseFailed` 恒 1，交卖腿 `premiseFailExit`）；finally `releaseEntryPremiseChecking(token)`（即使评估期间仓位已清、`getEntryPremise` 已 null，也安全 no-op）。
- `_premiseArmAtFill` 在买成交点调用（在 `markEntryWeakZhuang` 之后）；`clearBuyState` 全清即清 premise；`revertEntryAnchors` 在前提离场撤回回合成功后调用。
- 因子键 `entryPremiseFailed` 由 FA build 现算（§4.3 #31）；卖腿 `premiseFailExit` 条件 `entryPremiseFailed == 1`（策略包，不在本片）。

**实测边界例（F1–F7，§0.2）**：
- `setEntryPremise(token, {confirmTypeId:'mm',sinceMs:T0+1500,timeoutMs:3000})` → get 回 `{confirmTypeId:'mm',sinceMs:T0+1500,timeoutMs:3000,confirmGate:true,confirmCondition:null,failed:false,confirmed:false,confirmedAtMs:null,checking:false}`；非法 `sinceMs:NaN` / `timeoutMs:0` / `timeoutMs:-1` / `confirmTypeId:''` / 非对象 `'mm'` / `confirmCondition:'   '` 均返回 false 且不改原值。
- `entryPremiseFailed`：since=T0+1500,timeout=3000：now=T0+4500→0；T0+4501→1；`confirmEntryPremise(T0+1800)` 后 T0+9999→0；`markEntryPremiseFailed` 后 now=T0+2000→1；`markEntryPremiseFailed` 二次 false；`clearBuyState` 后 T0+5000→0。
- `getEntryPremise` 返回副本：改副本 confirmed 不影响内部。
- `confirmEntryPremise(token, NaN)` → true 且 `confirmedAtMs=null`。
- `markEntryPremiseFailed` 在 confirmed=true 后返回 false。
- `releaseEntryPremiseChecking` 返回 `undefined`。
- F6：`setBuyState` 后 `setEntryPremise`，`clearBuyState` 全清 → `getEntryPremise=null`。

### 5.6 硬出口·首块买入钱包清仓：`getFirstBlockBuyerExit` / `clearFirstBlockBuyerExit` 与钱包段锁存

**原料 `_firstBlockBuyerBnb`（钱包段钩子，3696–3699）**：
`if (isBuy && walletAddr && bnbAmount > 0 && blockNumber != null && state.firstBlockNumber !== null && Number(blockNumber) === state.firstBlockNumber) state._firstBlockBuyerBnb.set(walletAddr, (get||0) + bnbAmount)`
- 钱包 key **原样大小写**（`walletAddr = sender_address || trader_address || null`）；只累计买单（不看 sender 是否解析）；累计所有首块买单，无 0.1 门槛；对 `Number(blockNumber) === firstBlockNumber` 判断（`blockNumber` 已转 Number/null）。
- 直推/两阶段 defer 均在 wallet 段执行一次（defer 经 `applyWalletTick`）；`_firstBlockBuyerBnb` 跨仓位保留。

**入场 watch 快照**（`setBuyState`）：遍历 `state._firstBlockBuyerBnb` 插入序：`b >= 0.1 && (state._walletNetTokens.get(w) || 0) > 0` → `watch.add(w)`（`FIRST_BLOCK_BUYER_MIN_BNB=0.1` 含等）。`_walletNetTokens` key 与 `_firstBlockBuyerBnb` key 同为 raw wallet；若入场时已清仓/净≤0 不入 watch。

**清仓锁存（钱包段钩子 3798–3815，位于 `_roundTripNoteTick` 3795 之后；仅 `tokenAmount > 0` 分支内）**：
```
if (!isBuy && state._positions.size > 0) {
  const pos = state._positions.get(state._lastPositionKey);
  if (pos && pos._fbExitAt == null && pos._fbExitWatch && pos._fbExitWatch.has(walletAddr)) {
    buyTok = state._rtWalletBuyTok.get(walletAddr) || 0;   // T4e 本 tick 已更新
    sellTok = state._rtWalletSellTok.get(walletAddr) || 0;
    if (sellTok > 0 && rtApproxEq(buyTok, sellTok)) {
      entryAt = (typeof pos.buySignalAt === 'number' && isFinite(pos.buySignalAt)) ? pos.buySignalAt : pos.buyTime;
      fbTs = tick.timestamp;
      if (typeof entryAt === 'number' && isFinite(entryAt)
          && typeof fbTs === 'number' && fbTs >= entryAt
          && fbTs - entryAt <= 3000) {
        pos._fbExitAt = fbTs;
        pos._fbExitWallet = walletAddr;
      }
    }
  }
}
```
- 只检查 `_lastPositionKey` 指向的 pos（不是 default 或全部）；`_fbExitAt` 一旦设置不再改写（写一次，直到 clear API/重新 set）。
- `rtApproxEq(a,b)`（唯一 owner=T4e，T4f 调用同一实现）：`a>0 && b>0 && |a-b| <= max(a,b)*1e-9`。
- `entryAt` 优先 `buySignalAt`（有限 number），否则 `buyTime`；窗口 `[entryAt, entryAt+3000]` 含两端（B1 dt=3000 触发，B2 dt=3001 不触发，B3 ts<entry 不触发）；`sellTok>0` 必需。
- watch 钱包部分卖出（净>0）不触发；累计买≈卖即锁存（A3/A4）。
- `clearFirstBlockBuyerExit` 后同仓同钱包若再次满足可重新锁存；`clearBuyState` 删除 pos 自然清除事件（D1）；再买重新快照（已清仓 wDev 净 0 不入 watch，D2）。
- 两阶段 defer 与直推一致（E1）。

**读/清 API**：
```js
getFirstBlockBuyerExit(tokenAddress, positionKey='default') { // 5064–5071
  state=...; if(!state) return null;
  pos = _positions.get(positionKey) || (_lastPositionKey ? _positions.get(_lastPositionKey) : null);
  if (!pos || pos._fbExitAt == null) return null;
  return { atMs: pos._fbExitAt, wallet: pos._fbExitWallet };
}
clearFirstBlockBuyerExit(tokenAddress, positionKey='default') // 5077–5085
  state...; pos 同 fallback；if (!pos) return; pos._fbExitAt=null; pos._fbExitWallet=null;
```
- 返回值对象新分配；wallet 为 raw 大小写。
- `positionKey` 显式存在即用该 key；不存在才 fallback 到 `_lastPositionKey`（即使该 key 已不存在→null）。默认 `'default'`：若存在 default 仓，即使 last 是 p2 也读 default。

### 5.7 硬出口·早期单块砸盘无承接：`_noteSlamEvent` / `getSlamNoCoverExit`

**常量 `SLAM_NO_COVER`（L212–224）**：
`{maxTokenAgeSec:30, maxPreVolBnb:20, minBlockSellBnb:0.8, minTopSellerBnb:0.3, minDropPct:15, observeMs:2000, maxCoverRatio:0.5, minDustBnb:0.001, ringMaxMs:65000, ringMaxLen:5000}`；`SLAM_NO_COVER_TYPES` 10 项（见 §8 静态常量）。

**写点 `_noteSlamEvent(state, ts, bn, li, isBuy, bnb, wallet, priceAcceptedBnb)`（4957–4978）**（Rust：`ts: TimeMs`；`bn/li` 经 `Number()` 后存 `Option<i64>`；字符串坐标/空串 `Number("")=0` 等合成输入 jsOnly——typed `FaTick` 的 `block_number/log_index` 只给整数/null，`timestamp` 为 `TimeMs`）：
1. `if (!state || !Number.isFinite(ts)) return;`（ts 非 number/NaN/Inf → 丢弃）。
2. `base = Number.isFinite(state.createdAtMs) ? state.createdAtMs : state.firstTickAt`（**0 也算有限**）；若 `Number.isFinite(base) && ts - base > ringMaxMs` → `if (state._slamRing && state._slamRing.length) state._slamRing = null; return;`（空数组保 `[]`；不清长度不 push）。
3. `bnN = bn != null && Number.isFinite(Number(bn)) ? Number(bn) : null`；`liN` 同式。
4. `ring = state._slamRing; if (!ring) { ring = state._slamRing = []; }`
5. push `{ ts, bn: bnN, li: liN, buy: isBuy === true, bnb: bnb > 0 ? bnb : 0, w: wallet ? String(wallet).toLowerCase() : null, p: priceAcceptedBnb > 0 ? priceAcceptedBnb : null }`。
6. `if (ring.length > ringMaxLen) ring.splice(0, ring.length - ringMaxLen)`（保留最近 5000）。

调用点：
- 直推 `processTick` 2781–2783：`if (!deferWallet) _noteSlamEvent(state, ts, blockNumber, logIdx, isBuy, bnbAmount, walletAddr, priceAccepted ? priceBnb : null)`（`blockNumber`=Number 或 null；`logIdx`=Number 或 null；`walletAddr=sender||trader||null`；price 按本地 `priceAccepted` 判定）。
- defer `applyWalletTick` 4414–4416：`_noteSlamEvent(state, tick.timestamp, blockNumber, tick.log_index, isBuy, bnbAmount, tick.sender_address || tick.trader_address || null, tick.price_accepted === true && priceBnb > 0 ? priceBnb : null)`（`tick.log_index` 原值进函数内 Number 化；price 依赖 **collector 透传 `price_accepted === true`**；缺该标志 → `p=null`，defer 与直推可能出现价格轨差异，fixture 必须显式传 `price_accepted:true` 做等价对拍）。
- `_slamRing` 只在 `processTick` 价格段（非 defer）或 `applyWalletTick` 钱包段后记录，两条路径每 tick 恰一次；`applyWalletTick` 无 state 在进入前已 fail-loud（T4a）。

**读点 `getSlamNoCoverExit(tokenAddress, nowMs)`（4987–5062；`nowMs` 未使用）**。Rust 签名（Lead 裁定，Q2/Q7）：
`fn get_slam_no_cover_exit(&self, token: &str, _now_ms: TimeMs) -> Result<Option<SlamHit>, FaError>`。
新增 `FaError::JsTypeError { message: String }`（`name()` 返回 `"TypeError"`；`message()` 原样返回 `message`）；null-bn 形状返回 `Err(FaError::JsTypeError { message: "Cannot read properties of null (reading 'sellBnb')" })`，fixture `expectId` 编码 `{"$jsThrow":{"name":"TypeError","message":"Cannot read properties of null (reading 'sellBnb')"}}`。
```
state = states.get(token); if (!state || !state._slamRing || state._slamRing.length < 2) return null;
evs = state._slamRing.slice().sort(comparator);   // 稳定排序，不改原环
  comparator(a,b):
    if (a.bn!=null && b.bn!=null && a.bn!==b.bn) return a.bn-b.bn;
    if (a.bn!=null && b.bn!=null && a.li!=null && b.li!=null && a.li!==b.li) return a.li-b.li;
    return a.ts-b.ts;
pos = state._positions && state._positions.get(state._lastPositionKey || 'default');
entryMs = pos ? (pos.buySignalAt ?? pos.buyTime ?? null) : null;
entered=false; curBn=null; blk=null; lastRel=null; cumVol=0; pending=null; hit=null;
for t of evs:
  if (!entered) {
    if (Number.isFinite(entryMs) && t.ts < entryMs) {
      if (t.p != null && t.p > 0) lastRel = t.p;
      if (t.bnb >= minDustBnb) cumVol += t.bnb;
      continue;
    }
    entered = true; curBn = null; blk = null;
  }
  if (t.bn !== curBn) {
    curBn = t.bn;
    blk = { ref: lastRel, sellBnb: 0, sellers: new Map(), volBefore: cumVol };
  }
  if (t.p != null && t.p > 0) lastRel = t.p;
  dust = !(t.bnb >= minDustBnb);          // NaN/0.0009/负 → dust；0.001 起非 dust
  if (!dust) cumVol += t.bnb;
  if (!dust && t.w && !t.buy) {
    blk.sellBnb += t.bnb;
    blk.sellers.set(t.w, (blk.sellers.get(t.w) || 0) + t.bnb);
  }
  price = lastRel;
  if (pending) {
    if (!dust && t.buy) pending.cumBuy += t.bnb;
    if (t.ts >= pending.ts + observeMs && price > 0) {
      cover = pending.sellBnb > 0 ? pending.cumBuy / pending.sellBnb : Infinity;
      if (cover < maxCoverRatio) { hit = {...}; break; }
      pending = null;
    }
  }
  if (!pending && !hit && blk.sellBnb >= minBlockSellBnb && price > 0 && blk.ref > 0) {
    maxSel = max over blk.sellers.values() (0 if none)
    drop = (price / blk.ref - 1) * 100;
    if (maxSel >= minTopSellerBnb && drop <= -minDropPct && blk.volBefore <= maxPreVolBnb) {
      pending = { ts:t.ts, sellBnb:blk.sellBnb, topSellerBnb:maxSel, dropPct:drop,
                  volBefore:blk.volBefore, cumBuy:0, slamBlock:t.bn };
    }
  }
after loop:
  if (!hit) return null;
  last = evs[evs.length-1];
  if (hit.hitMs !== last.ts || hit.hitBn !== last.bn || hit.hitLi !== last.li) return null;
  return hit;
```
- `hit` 形状：`{hitMs: TimeMs, hitBn: Option<i64>, hitLi: Option<i64>, price, sellBnb, topSellerBnb, dropPct, volBefore, cumBuyBnb, cover, delayMs: TimeMs, slamBlock: Option<i64>}`；`delayMs = t.ts - pending.ts`（`>=2000`）；`dropPct` raw；`cover` raw（`cumBuy / pending.sellBnb`；pending 创建时 sellBnb>=0.8>0，一般不会走 Infinity 分支，但保留条件）。
- 口径要点：
  - **入场前事件**（`t.ts < entryMs`，仅当 `entryMs` 为有限 number）：只推进 `lastRel`（t.p>0）与 `cumVol`（非尘），**不检测 slam**；`t.ts === entryMs` 进入后作为首条事件；**无仓位时 `entryMs` 为 null → `Number.isFinite(null)` false → 首条事件即 `entered=true`；无仓但环内同 slam 序列仍返回同一 hit（Lead 裁定：严格复刻 JS，不改为 null；保留在 `fa-t4f-early-slam-001` 真值断言）**。
  - 进入后首条事件强制 `curBn=null; blk=null`；首条事件 `bn !== null` 才创建 `blk`（`ref=lastRel`、`volBefore=cumVol`，均为该块前值）；**若首条被处理事件 `bn=null`（`bnN=null`），`blk` 保持 null，循环到达 `blk.sellBnb` 访问时抛 `TypeError`（Lead 裁定：严格复刻、非 jsOnly；`FaError::JsTypeError` 文案 `"Cannot read properties of null (reading 'sellBnb')"`；经正常 `processTick(block_number:null)` 两笔即可复现，见 §0.2；后续事件 `bn=null` 因 `null !== curBn` 会先创建 `blk`，不会抛）**。
  - 块切换条件 `t.bn !== curBn`（同块不重置；`curBn` 从 null 或上一块号；`bn` 乱序变化也按到达排序后重开块）。
  - `maxSel` 为块内单钱包累计卖额最大（同钱包多笔卖累加，wallet 已小写）。
  - 观察期：`pending` 存在时，当前 tick 的非尘买单**先**加入 `pending.cumBuy`，然后判断 `t.ts >= pending.ts + 2000 && price>0`；`cover < 0.5`（严格小于；恰 0.5 取消）→ hit & break；否则 `pending=null`，**同一 tick 继续落入下方新 slam 检测**（若当前 `blk` 满足条件可立即建新 pending）。
  - `pending` 活动时不再创建新 pending（`!pending` 门）；新块不取消旧 pending。
  - 命中后 break，`hit` 只在对象字段与排序后**最后一个事件** `(ts,bn,li)` 严格相等时返回；否则 null（因此非最后 tick 的旧命中不返回；同 ts/bn/li 并列允许通过，见注释）。
- 边界实测（A1–A12）：A1 slam 当 tick 未到 2s→null；A2 +1999ms→null；A3 +2000ms cover 0.444<0.5→命中；A4 后续非触发 tick→null（旧命中不返回）；A5 cover 恰 0.5→null；A6 取消后新 slam 重算→命中；A7 sell 0.79<0.8→null；A8 max seller 0.25<0.3→null；A9 drop −14.9% > −15%→null；A10 恰 −15%（8.5e-9/1e-8）→命中；A11 volBefore 21>20→null；A12 入场前 slam 不追溯；B1 defer≡直推。

### 5.8 硬出口·成交后无新买盘：`_nbCumBnb` 写点 / `getPostFillBuyStats`

**写点（processTick Step 9，2491–2497；价格段，直推与 defer 均执行一次）**：
```
if (isBuy && bnbAmount > 0 && state._positions.size > 0) {
  const pos = state._positions.get(state._lastPositionKey);
  if (pos && pos._nbAnchorMs != null) {
    const anchorNextSec = Math.floor(pos._nbAnchorMs / 1000) * 1000 + 1000;
    if (ts >= anchorNextSec) pos._nbCumBnb = (pos._nbCumBnb || 0) + bnbAmount;
  }
}
```
- 只累计买单且 `bnbAmount>0`；卖单不计；`positions.size>0` 且 `_lastPositionKey` 对应 pos；`_nbAnchorMs = initBuyTime`（成交时刻）——**成交锚所在整秒的下一秒起**才累计（同秒后续块/买单不计；T364；例 19.3s 成交 → 20.0s 起算，19.0s 的 0.1188B 不计）。
- `_nbAnchorMs` 在 `setBuyState` 固定；同 key 再 set 重置为新的 `initBuyTime` 且 `_nbCumBnb=0`；清仓删除 pos；不清 `_positions` 之外状态。
- 价格段执行，不依赖 `deferWallet`；`applyWalletTick` 不重复累加（A6）。

**读点 `getPostFillBuyStats(tokenAddress, positionKey='default')`（5091–5098）**：
```
state; if(!state) return null;
pos = _positions.get(positionKey) || (_lastPositionKey ? _positions.get(_lastPositionKey) : null);
if (!pos || pos._nbAnchorMs == null) return null;
return { anchorMs: pos._nbAnchorMs, cumBuyBnb: pos._nbCumBnb || 0 };
```
边界：无仓/清仓 null；新仓 `{anchorMs:FILL, cumBuyBnb:0}`；成交前买单不计；卖单不计；早于锚整秒的迟到买单不计（A4）；非有限 cum 用 `||0`。

### 5.9 硬出口·买入后小额捆绑砸盘确认离场：`_entrySmallSellBundleFactors`（9025–9056）+ 两键

**常量（`ENTRY_SMALL_SELL_BUNDLE`，rich-core `fa-shared-constants.md`）**：`MIN_WALLETS=10, MIN_WALLET_BNB=0.015, MAX_WALLET_BNB=0.15, MAX_PRIOR_BUY_SHARE=0.2, WINDOW_SEC=30, DRAWDOWN_PCT=-20`；本函数另用 `+1e-9` 容差比较 max/priorShare。**状态原料（T4e `_trackEntrySmallSellBundle` 写）**：`_walletFirstBuyBlock`（Map 小写钱包→最小买入块号）、`_entrySmallSellBlocks`（Map bn→`{bn, ts(块内最小 ts), perW:Map(w,累计卖额), qualCount}`）、`_entrySmallSellBundleCandidateBlocks`（Set 合格候选块）。**读者不写这些状态**。

```
_entrySmallSellBundleFactors(state, pos, now):
  anchor = pos.buySignalAt ?? pos.buyTime;
  empty = { secSinceEntrySmallSellBundle: null, entrySmallSellBundleWallets: 0 };
  if (!Number.isFinite(anchor) || !Number.isFinite(now)) return empty;
  cset = state._entrySmallSellBundleCandidateBlocks;
  if (!cset || cset.size === 0 || !state._entrySmallSellBlocks) return empty;
  lo = MIN_WALLET_BNB; hi = MAX_WALLET_BNB + 1e-9;
  latestTs = null; maxW = 0;
  for bn of cset:                                  // Set 插入序；结果只取 max
    e = _entrySmallSellBlocks.get(bn);
    if (!e || e.qualCount < MIN_WALLETS) continue;
    if (!Number.isFinite(e.ts) || e.ts < anchor || e.ts > now) continue;  // 两端闭 [anchor, now]
    q=0; noPrior=0;
    for [w,v] of e.perW:
      if (v < lo || v > hi) continue;
      q++;
      fb = _walletFirstBuyBlock ? _walletFirstBuyBlock.get(w) : undefined;
      if (fb === undefined || fb > bn) noPrior++;  // 同块买入 fb===bn 不算 noPrior
    if (q < MIN_WALLETS) continue;
    priorShare = (q - noPrior) / q;
    if (priorShare > MAX_PRIOR_BUY_SHARE + 1e-9) continue;
    if (latestTs === null || e.ts > latestTs) latestTs = e.ts;
    if (q > maxW) maxW = q;
  return {
    secSinceEntrySmallSellBundle: latestTs !== null
      ? parseFloat(Math.max(0, (now - latestTs) / 1000).toFixed(2)) : null,
    entrySmallSellBundleWallets: maxW,
  };
```
- 关键语义：
  - `pos` 锚用 `buySignalAt ?? buyTime`；无持仓时不调用（顶层取无仓默认 null/0）。
  - 候选块时间 `e.ts` 是块内最小卖单 ts（T4e tracker 维护）；`anchor <= e.ts <= now` 两端闭；`now` 小于事件块 → 跳过（B8 入场前事件 / 未到 now 不显示）。
  - 合格钱包 = 该钱包在块内累计卖额 ∈ `[0.015, 0.150000001]`；q 为该块合格钱包数；q>=10 且前买占比 ≤0.2+1e-9。
  - 前买判定：`_walletFirstBuyBlock` 记录小写钱包的**最小**买入块号（T4e tracker）；无记录或 `fb > bn` 计 noPrior（后块买入不算前买；同块买入/更早块买入算前买）。**读者在 build 时刻查当前 `_walletFirstBuyBlock`**：事件后某钱包才买入（fb>bn）仍计 noPrior；若先在更早块买过（min fb<bn）则算前买（B7）。
  - `secSince` 取**最近**合格块 ts；`entrySmallSellBundleWallets` 取**所有**合格块中最大合格钱包数（可来自较早块，B9）。
  - 结果舍入 `parseFloat(Math.max(0, dtMs/1000).toFixed(2))`；`now`/`anchor` 非有限 → `{null, 0}`；无候选/无合格 → `{null, 0}`。
  - 两阶段 defer / 乱序块内卖单：tracker 按块聚合、ts 取 min、perW 累加，读者序无关；实测 C1/C2 直推≡defer≡乱序。
- 数值例（B1/B2/B3/B7/B9）：10 钱包各 0.061–0.072、1/10 前买、块 200 ts=ENTRY+20000 → 事件成立：now=事件时刻→sec=0、wallets=10；+5s→5；+30s→30；+30.01s→30.01（条件 `<=30` 过、`30.01` 不过）；9 钱包→null/0；含 0.015 与 0.15 边界成立；0.0149/0.1501 不计只剩 9→null；同钱包两笔 0.03+0.03 合并为 1 钱包（0.06）；跨块 5+5 不合并；2/10 前买成立、3/10 不成立；后块买入不破坏、同块买入算前买；多次事件取最近 sec；入场前事件不算，入场后算。

### 5.10 硬出口·成交后原数往返波次：`_pwPairCountAtFill` / `_pwRtWave*` 与 `getPostFillWashStats` / `getPostFillRtWaveStats`

**锚快照（`setBuyState`）**：`_pwPairCountAtFill = state._sbEqBnbPairCount || 0`；`_pwRtWaveGroups = new Map()`；`_pwRtWaveMax = 0`。同 key 再 set / 新仓 / 清仓重入均重锚。

**rt wave 写点（JS 位于 T4e `_roundTripNoteTick` 3621–3638，仅卖单 own 原数卖回分支 `same>0` 且 `positions.size>0`）**：
- 条件：`ownOrdWave = bk.buyMin.get(walletAddr); ownOrdWave !== undefined && ownOrdWave >= 1e7 && ord >= 1e7`（块序 ord=`block*1e7+log_index`；缺块号时 ord=`_rtArrivalSeq` 小于 1e7 → 不分组，A8）。
- 事件时刻 `_evTs = (typeof tick.vt === 'number' && Number.isFinite(tick.vt)) ? tick.vt : (typeof tick.timestamp === 'number' && Number.isFinite(tick.timestamp) ? tick.timestamp : null)`；`_evTs===null` 跳过。
- 组键 `wk = `${Math.floor(ownOrdWave/1e7)}|${Math.floor(ord/1e7)}``（买入块|卖出块）。
- 对**所有** `state._positions.values()`（不仅 last）：
  - `if (!_pos._pwRtWaveGroups || _pos.buyTime == null) continue;`
  - `_elapsed = _evTs - _pos.buyTime;` 若 `!(_elapsed >= 0 && _elapsed <= 10000)` continue（早窗 `[buyTime, buyTime+10000]` 两端闭）；
  - `wc = (_pos._pwRtWaveGroups.get(wk) || 0) + 1; set(wk,wc); if (wc > (_pos._pwRtWaveMax || 0)) _pos._pwRtWaveMax = wc;`
- 计数组口径 = 合格**卖单笔数**（非去重钱包；同钱包同块同桶多笔各计，A12）；`same` 为同钱包原数卖回（T4e 计算）；跨钱包同额 only cross 不计（A5）；非原数不配（A4）。
- 写点按 T4e/T4f 边界（Lead 已裁定，与 §1.3/§1.4 #3 统一）：`_roundTripNoteTick` 属 T4e；其中写 T4f pos 字段必须**经 T4f 导出的 helper `note_post_fill_rt_wave(state, tick, walletAddr, ownOrd, ord)` 或逐字同式**（语义等价、单字段源、不得双份字段/语义）；字段名 `_pwRtWaveGroups`（`JsField<IndexMap<String,i64>>`）/ `_pwRtWaveMax`（`JsField<i64>`）与快照编码固定（§3.3/§3.3.1）；`_evTs` 类型 `TimeMs=f64`（`vt` 优先可小数）。

**读点 A：`getPostFillWashStats(tokenAddress, positionKey='default')`（5106–5116）**：
```
state; if(!state) return null;
pos = _positions.get(positionKey) || (_lastPositionKey ? _positions.get(_lastPositionKey) : null);
if (!pos || pos._pwPairCountAtFill == null) return null;
return {
  anchorMs: pos.buyTime ?? null,
  pairCountDelta: Math.max(0, (state._sbEqBnbPairCount || 0) - pos._pwPairCountAtFill),
};
```
- `_sbEqBnbPairCount` 由 T4e `_noteSameBlockEqBnbPair`（价格段 2500，依赖 T4e；值本身为同块卖→买精确同额 BNB 对倒对数）维护；T4f 只读。成交前已配的对含在锚快照里不计；卖在成交前、买在成交后同块 → 买单 tick 到达时 pair 数 +1 → delta +1（B4）。补买/新仓各自独立快照（B6）；清仓 null；重入重锚 delta 0 起（B5）。

**读点 B：`getPostFillRtWaveStats(tokenAddress, positionKey='default', nowMs=undefined)`（5126–5142）**：
```
state; if(!state) return null;
pos = _positions.get(positionKey) || (_lastPositionKey ? _positions.get(_lastPositionKey) : null);
if (!pos || pos.buyTime == null) return null;
rtWaveMax = pos._pwRtWaveMax || 0;
if (nowMs !== undefined) {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return null;
  elapsed = nowMs - pos.buyTime;
  if (!(elapsed >= 0 && elapsed <= 10000)) rtWaveMax = 0;
}
return { anchorMs: pos.buyTime, rtWaveMax };
```
- 第三参三态：省略/undefined → 不做过期截断（返回存量 max）；`null`/非 number/NaN/±Inf → 返回 `null`（fail-closed）；有限 number → 过期窗 `[buyTime, buyTime+10000]` 外归 0，窗内保留（恰 0/10000 保留）。
- 无仓位/清仓（pos 删除）→ null；无波次→ 0（有证据零值）；`anchorMs` = `pos.buyTime`；`rtWaveMax` raw 不取整。
- 数值例（E1–E6 JINYANG）：7 钱包同块买→建仓（rtWaveMax 0）→同块原数卖回 7 笔 rtWaveMax 1..7；3 笔时 `<4` 不触发引擎；4 笔命中；`now=BUY_AT+10000` 仍命中、+10001 归 0；卖单时间在 `buyTime+10001` 不进组；`vt` 在窗内而 `timestamp` 超窗仍计入（A11）。

### 5.11 持仓峰推进 / `tokenAgeAtMcap40Sec` / `highestHoldersSinceBuy` 写点

**A. priceAccepted 分支（processTick 2748–2771；位于 `state.highestPriceBnb` 更新之后、T4c `_pushPriceSeriesPoint` 2772 之前）**：
```
for (const pos of state._positions.values()) {
  if (priceBnb > pos.highestPriceSinceBuyBnb) {
    pos.highestPriceSinceBuyBnb = priceBnb;
    pos.highestPriceSinceBuyAt = ts;
  }
  if (pos.mcap40TokenAgeSec == null && state.totalSupply > 0
      && pos.highestPriceSinceBuyBnb * state.totalSupply >= 40) {
    pos.mcap40TokenAgeSec = Math.max(0, (ts - state.createdAtMs) / 1000);
  }
  if (state.holderCount > pos.highestHoldersSinceBuy) {
    pos.highestHoldersSinceBuy = state.holderCount;
    pos.highestHoldersSinceBuyAt = ts;
  }
}
if (_pend && priceBnb > _pend.peakAnyBnb) { _pend.peakAnyBnb = priceBnb; _pend.peakAnyAt = ts; }
```
- 条件只要求 `!chainLate && priceBnb>0 && !priceOutlier`（任意接受价轨）：**尘 tick（bnb<minPriceUpdateBnb）照推峰**（`_test_sec_since_peak` F1 / `_test_mcap_arc_exit` F3）；outlier/chainLate 不推。
- `mcap40` 阈值 `40` = `richer_core::fa_shared_constants::SELL_CAP_LINES.mega_cap_bnb` 单一真相源；`>=40` 含等（39.9999999 null、40.0000001 锁存）；`ts` 用 tick 时间戳（不是 build now，Type TimeMs）；写一次后不覆写（回落再涨保持首达票龄；入场即 ≥40 当刻锁存后不回退 null）；清仓再买从 init/null 重算。
- `highestHoldersSinceBuy` 读 `state.holderCount`：直推路径钱包段在价格段之前执行（T4a Step 31 < Step 32）→ 当 tick 新持有人计入；defer 路径价格段在 `applyWalletTick` 之前 → 用上一 tick 的 holderCount，`applyWalletTick` 不回补该峰（直到下一笔 accepted tick；实测 §0.2）。fixture 必须按直推/defer 分别录制期望，不得断言两路相同。
- `pending` peakAny 同门（尘埃照吃；outlier/chainLate 不吃）。

**B. priceReliable 分支（3024–3027；位于 `_relHighestPriceBnb` 更新后、块跌幅链 3029 前）**：
`if (_pend && priceBnb > _pend.peakRelBnb) _pend.peakRelBnb = priceBnb;`（只吃可靠价，dust 不推进 peakRel）。

**C. `peakProfitPct` 推进（`_buildFactorMap` 9803–9809）**：
`for (const _pos of state._positions.values()) { if (_pos.buyPriceBnb>0 && state._relPriceBnb>0) { const p=((state._relPriceBnb-_pos.buyPriceBnb)/_pos.buyPriceBnb)*100; if (p > _pos.peakProfitPct) _pos.peakProfitPct=p; } }`
- 每个 build 前对全部仓位推进；`getHolderFactors`/`getOpenPositions` **不**调用该推进（只读 `_positionFactors`）；`_buildSubsetFactorMap` 仅在 `_positions.size===0` 时可达（无推进意义）；完整路径带 `opts.neededKeys` 仍执行该推进（JS 无 `_need` 守卫）。
- 初始值来自 pend（若 `peakRelBnb>0 && anchorBnb>0`）或 0；`pos.peakProfitPct || 0` 输出。

### 5.12 `getHolderFactors` / `getOpenPositions`

- `getHolderFactors(tokenAddress, positionKey='default', now=Date.now())`（5147–5153）：
  - 无 state → `null`；无该 key 的 pos → `null`（**无 fallback 到 last**）；否则返回 `_positionFactors(state, pos, now)`。
  - 输出恒 30 键：`sinceEntryFamousNearLaunchBuys, sinceEntryFamousNearLaunchBuyBnb, sinceEntryFamousLaunchZoneBuyBnb, sinceEntryFamousLaunchZoneSellBnb, sinceEntryFamousLaunchZoneNetBnb, sinceEntryEqualBundleWallets, secSinceEntrySmallSellBundle, entrySmallSellBundleWallets, buyPrice, buyPriceBnb, buyTime, buySignalAt, buyExecutedAt, buyExecutedPriceBnb, holdDuration, realHoldDuration, profitPercent, highestPriceSinceLastBuy, highestPriceSinceLastBuyBnb, drawdownFromHighestSinceLastBuy, entryMarketCap, peakMarketCapSinceLastBuy, highestHolderCountSinceLastBuy, holderDrawdownFromHighestSinceLastBuy, peakProfitPct, secSincePeak, mcapPeakBnb, secSinceMcapPeak, mcapRiseHalfSec, tokenAgeAtMcap40Sec`（= 28 个位置 T4f 键 + `buyTime` + `highestPriceSinceLastBuyBnb`，顺序即 JS 返回字面量顺序）；**不包含** state 直发 8 键（#29–#36）。
  - 不推进 `peakProfitPct`；`now` 显式传 `TimeMs`（可小数，不截断）；JS 默认 `Date.now()`（fixture 由 harness 固定）。
- `getOpenPositions(tokenAddress)`（5155–5161）：
  - 无 state → `[]`；按 `_positions` 插入序返回 `[{positionKey: key, ..._positionFactors(state,pos,Date.now())}, ...]`；无仓 → `[]`。
  - JS 无 now 参数，每个条目各调 `Date.now()`；Rust 提议显式 `now_ms: TimeMs`（§12 Q3），fixture 用 `clock.nowMs` 固定；对象含 `positionKey` 与 30 位置键（总 31 键；缺失派生值 `undefined`/NaN 按 §3.3.1 编码）。
  - 不推进 `peakProfitPct`。

### 5.13 burst 承接冷盘 API（FA 接线；纯函数归 richer-core）

- `setBurstCrewRingEnabled(v)`（4503–4505，T4a 已实现）：`this._bcRingEnabled = v === true`；构造器初始 `false`（TA spec §4.3）；只严格 boolean true 开启。
- 钱包段钩子 `_bcRing`（3774–3782）：
  ```
  if (this._bcRingEnabled) {
    let ring = state._bcRing; if (!ring) { ring = []; state._bcRing = ring; }
    ring.push({ ms: tick.timestamp, side: isBuy ? 'buy' : 'sell', w: walletAddr, bnb: bnbAmount });
    if (ring.length > 2000) ring.splice(0, ring.length - 2000);
  }
  ```
  直推/两阶段均在 wallet 段每行恰一次（defer 价格段 sender 未定值不记；挂 wallet 段保证 sender 真值）。`w` 为 raw walletAddr（**不 lowercase**）；`bnbAmount` 可为 0/负（照推）；`walletAddr` 可 null；ring 截断保留最近 2000 行（FIFO，不排序）。
- `armBurstCooldown(tokenAddress, t0Ms, ownWallets=[])`（4514–4520）：
  - 无 state 或 `!Number.isFinite(t0Ms)` → `false`。
  - `own = new Set([...(ownWallets || [])].map(w => String(w).toLowerCase()).filter(Boolean))`（Set 去重、保留首次插入序；null/undefined → 空集；空串剔除）。
  - `state._bcArm = { t0Ms, ownWallets: own }`（覆盖写）；返回 `true`。
  - JS quirk：若传入 string 作为 ownWallets，展开为单字符集合；typed Rust 用 `&[String]`；fixture 只喂数组/空。
- `getBurstCooldownView(tokenAddress, cfg)`（4526–4530）：
  - 无 state 或 `!state._bcArm`（undefined/null/falsy）→ `null`。
  - 否则 `buildBurstCooldownView(state._bcRing || [], state._bcArm, cfg || BURST_COOLDOWN_DEFAULTS)`。
  - 纯函数契约见 `fa-pure-monitors.md` §3.1–§3.4（`locateBurstCrew`：lookback 60000、win 5000、endGrace 5000、ringMax 2000；窗口滑动 `rows[j].ms - rows[i].ms <= 5000`；选最密窗 n 大→窗内买 BNB 大→endMs 晚→先遇到保留；crewSet=窗内 buy 且 w 的 wallets；crewBnb 累加）；`buildBurstCooldownView`：`c1=(cfg.check1Sec || 15)*1000`、`c2=(cfg.check2Sec || 30)*1000`（`||` 0/缺失回落默认）；遍历 ring：`side==='buy' && ms>=t0 && w && !crewSet.has(w) && !own.has(w)`；`ms < t0+c1` → w1Bnb 累加 + lastAbs1Ms=max（初始 0 语义 `ms > (lastAbs1Ms||0)`）；`else if ms < t0+c2` → w2Bnb/lastAbs2Ms；输出 `{t0Ms, crewSize, crewBnb:+toFixed(4), w1Bnb:+toFixed(4), w2Bnb:+toFixed(4), w2SoFarBnb:+toFixed(4), lastAbs1Ms, lastAbs2Ms}`（`t0Ms` 原值不 rounding；后三 BNB 用 JS 一元 `+x.toFixed(4)`；`lastAbs*Ms` null 或 ms 原值）。
  - 注意 ring `w` raw vs `own` lowercased：大小写不同不匹配（例如 ring `'0xOWN'`、own `'0xown'`）；只有当该钱包也被 crewSet 收录时才排除。按 JS 原样复刻（不要 normalize ring w）。
  - `cfg`：生产由引擎归一为完整 `richer_core::fa_pure_monitors::BurstCooldownConfig`（字段 f64 完整）；FA typed API 接收 `Option<&BurstCooldownConfig>` 直接透传 `build_burst_cooldown_view`。fixture op 的 `cfg?` 可为部分对象/`{}`/`{check1Sec:0}`：harness/Value 适配层按 richer-core `build_burst_cooldown_view_value` 的 `||`/`!= null` 归一规则（见 `fa-pure-monitors.md` §3.6）解码为完整 config 后再调 typed API。`evaluateBurstCooldown` 归引擎/其他 crate，不属 FA。
  - 数值例（`_test_burst_cooldown_exit` §4）：577c 夹具 7 笔波 → `crewSize=7, w1Bnb=0.069`（波尾 0.177 属 crew 不计），evaluate 批1 触发；own 测试单钱包 crew `w1Bnb=0`；defer wallet 段后 crewSize=1、crewBnb>0；clearBuyState 全清后 view=null；ring 未启用时 ring 空 → crewSize 0。
- `clearBurstCooldown(tokenAddress)`（4533–4536）：有 state → `state._bcArm = null`；无 state no-op；返回 undefined；幂等；不清 `_bcRing`。
- `clearBuyState` 与 burst：`_positions.size===0` 时 `_bcArm = null`（4943）；`_bcRing` 保留。

---

## 6. 写点时序与两阶段（defer）契约（必须与 T4a 骨架逐槽对齐）

### 6.1 `processTick`（价格/钱包段）中的 T4f 槽位（按执行顺序）

| 步骤（T4a 编号） | JS 行 | T4f 动作 | 备注 |
|---|---|---|---|
| 步 9 | 2491–2497 | `_nbCumBnb` 累计（§5.8） | 在钱包段/价格追踪之前；直推与 defer 都执行；依赖 `state._positions` 已存在 |
| 步 31 钱包段槽 4 | 3696–3699 | `_firstBlockBuyerBnb` 累计 | 仅非 defer 在此执行；defer 在 `applyWalletTick` 执行 |
| 步 31 钱包段槽 10 | 3766–3772 | `_walletEvents` push+裁剪（**归 T4b 实现**，T4f 不重复写） | `walletAddr && bnbAmount>0`；cut=`tick.timestamp - fp.quietExitActiveWinMs`；头部 `< cut` 剔除（`<` 严格） |
| 步 31 钱包段槽 11 | 3774–3782 | `_bcRing` push（`_bcRingEnabled`） | 见 §5.13 |
| 步 31 钱包段槽 13 | 3798–3815 | `_fbExitAt` 锁存 | **严格在 T4e `_roundTripNoteTick`（3795）之后**；在 `tokenAmount>0` 分支内 |
| 步 32 accepted 块 | 2748–2771 | 持仓峰 / `mcap40` / `highestHoldersSinceBuy` / pending peakAny | 在 `_pushPriceSeriesPoint`（2772，T4c）之前；在 `state.currentPriceBnb` 更新后 |
| 步 33 | 2781–2783 | `if (!deferWallet) _noteSlamEvent(...)` | defer 不记，交 `applyWalletTick` |
| 步 34.7（priceReliable） | 3025–3027 | pending peakRel | 在 `_relHighestPriceBnb` 更新（3015–3023）后、块跌幅链（3029）前 |
| 步 43 | 3225 | `_buildFactorMap`（内含 peakProfitPct 推进 + 36 键读） | T4a 已调 |

> JS 精确写点序（L2491–L2522）：Step 9 `_nbCumBnb` L2491–2497 → T4e Step 10 `_noteSameBlockEqBnbPair` L2500 → T4b Step 11 `_blockGapRing` L2505–2515 → Step 12 implied/funds/offers L2517–2522（`lastImpliedBnbUsd` L2519、`lastFundsBnb` L2521、`lastOffers` L2522）→ 钱包聚合 L2715 → 价格段 L2736（L2585 为 famous/smart any-buy 段，非 Step 12）。

### 6.2 `applyWalletTick`（T4a 已有骨架 4372–4446）中的 T4f 槽位

- 进入时无 state 已 `throw WalletTickWithoutState`（T4a），T4f 不改。
- 调 `_applyWalletAggregation`（其中执行钱包段槽 4/10/11/13；槽 10 `_walletEvents` 归 T4b，T4f 提供槽 4/11/13 即 `_firstBlockBuyerBnb/_bcRing/_fbExitAt`）。
- **之后**（4414–4416）调 `_noteSlamEvent(..., tick.price_accepted === true && priceBnb > 0 ? priceBnb : null)`。
- 再按 `opts.emitFactors !== false` 调 `_buildFactorMap(state, tick.timestamp)`（4420）并 emit；emit 的 `now` 是该 deferred tick 自己的 `timestamp`（不是最新 now；乱序回推时 as-of 键与最终 build 可不同；T4b §2.5 已记）。
- slam / T4f 钩子均在 `_buildFactorMap` 之前完成；`_buildFactorMap` 内 peakProfitPct 推进对 apply 时的 state 生效。

### 6.3 直推 vs 两阶段 defer 的 T4f 差异（fixture 必测）

| 键 / 状态 | 直推 vs defer（同 tick 序列、同序 apply） | 原因 / JS 行 |
|---|---|---|
| `_nbCumBnb` / `getPostFillBuyStats` | ≡（价格段双方都执行） | 2491–2497 |
| `_firstBlockBuyerBnb` / `_bcRing` / `_fbExitAt`（T4f）；`_walletEvents`（T4b，Lead 签） | ≡（给定 apply 顺序相同；乱序回推时 `_fbExitAt` 依赖钱包事件到达序、`_walletEvents` 头部裁剪可留乱序旧行，见 T4b） | 3696/3777/3798（T4f）；3766–3772（T4b） |
| `_pwRtWave*` / `getPostFillRtWaveStats` | ≡（wallet 段 `_roundTripNoteTick` 同源；注意 `tick.vt`/`tick.timestamp` 须同传；`_roundTripNoteTick` 属 T4e） | 3621–3638 |
| `_slamRing` / `getSlamNoCoverExit` | `price_accepted===true` 且价格有效时 ≡；**若 defer tick 缺 `price_accepted`/为 false**，defer `p=null`、direct `p=priceBnb`（`t.p` 缺失可改写 lastRel/drop 判定） | 2782 vs 4415–4416 |
| `highestHolderCountSinceLastBuy` / `holderDrawdown*` | **可不同**：direct 价格段在钱包段后看到本 tick holderCount；defer 价格段在 apply 前看到旧 holderCount，apply 不回补（直到下一 accepted tick） | 2748–2766 vs Step 31/32 顺序；§0.2 实测 |
| `_fbExitWatch` 入场快照 | 取决于 `setBuyState` 调用时刻的 `_firstBlockBuyerBnb/_walletNetTokens`；defer 若先 `setBuyState` 后 `applyWalletTick` 会读到旧态 | 4898–4905 |
| `mcap40TokenAgeSec` / `highestPriceSinceBuyBnb` / `highestPriceSinceBuyAt` / `peakProfitPct`（价格推进部分） | ≡（accepted 价格段双方同序） | 2749–2761/3025 |
| 其余 36 键（含 latch/premise） | ≡（由显式 API 驱动，无路径差异） | — |

> fixture 禁止对 `highestHolderCountSinceLastBuy` 与 `getSlamNoCoverExit`（defer 缺 `price_accepted` 时）写「直推≡defer」断言；应逐臂按 JS 实测记录或显式传 `price_accepted:true`。

---

## 7. 边界、反例、quirk 与 fail 方向清单

1. **`entryPremiseFailed` 严格大于**：`now === sinceMs + timeoutMs` → 0；`+1ms` → 1；`failed=true` 立即 1（不等超时）；`confirmed=true` 覆盖 failed（factor 0）；无前提 0；清仓后前提置 null → 0。
2. **`markEntryPremise*` 状态交互**：`markEntryPremiseChecking` 不检查 `failed`；`release` 清 checking 无返回；`markEntryPremiseFailed` 写一次（已 confirmed/已 failed 返回 false）；`confirm` 写一次（已 confirmed false；atMs 非有限 → confirmedAtMs null）；`setEntryPremise(null)` 清且返回 true；非法形状不覆盖旧值。
3. **`setEntryPremise` 校验边界**：`confirmGate` 非 `!==false` 一律 true（undefined/null/0/1/'false' → true）；`confirmCondition` 空白字符串拒绝、`undefined/null` → null、合法字符串原样（含前后空格）存储；`sinceMs`/`timeoutMs` 必须 finite number；`timeoutMs<=0` 拒绝；`confirmTypeId` 只判非空（空白串接受）；非对象 premise（如 `'mm'`）字段全 undefined → 拒绝。
4. **`markEntryActivity` 双闭 + 写一次**：`[asOf-30000, asOf]`；asOf 非有限/非 number no-op；latch 写一次（第二次任意 asOf 不覆盖）；`0` 锁存（非 null）；`clearBuyState` 不清；`revertEntryAnchors` 清；累加 `e.bnb`（含买+卖，`_activityEvents` 全部条目；不做窗口裁剪副作用）。
5. **`markBoughtByPointType`/`markEntryWeakZhuang`/`markRebought` 写一次**：首写生效；清仓不清；revert 清前三者中的 pointType/weak（rebought 不清）；`markEntryWeakZhuang` 仅 bool，其它类型 no-op；`markBoughtByPointType` 仅非空 string；`markRebought` 任何调用置 1。
6. **`markLastExitKind` 白名单覆盖写**：仅 5 个 kind；非法 no-op（不改 kind/at）；`atMs` 非有限/缺省不覆盖旧 `_lastExitAt`；`_lastExitAt` 不清仓不清；`markLastExitWeakZhuang` JS 用 `hit ? 1 : 0` 覆盖写（`undefined`→0）；**Rust typed API 取 `bool`（true→1/false→0）；非 boolean truthy 字符串（`'yes'`→1）为 jsOnly（typed bool 不可表达，生产引擎恒传 boolean `_wzHit`）**。
7. **`revertEntryAnchors` 精确 7 字段**，且返回 bool；未知 token false；不影响 `_lastExit*`/`_rebought`/`_entryPremise`/`_positions`；`entryBundleBuyClusters`/`entryBundlePairGapSec`（T4e）随之变化（L2 断言变化键含两 T4e 键）。
8. **`setBuyState` 边界**：`buyPriceBnb=0` 合法（entryMarketCap null、profitPercent 0）；`buyPriceUsd=0` → null → buyPrice 回落 BNB；`buySignalAt=0` 保留 0 且 holdDuration 因 `holdAnchor ?` 得 0；`buyTime=0` → 用 now（TimeMs）；**`buySignalAt` 若缺省而 `buyTime=0`（显式 0）→ `buySignalAt` 得原始 `buyState.buyTime` 的 `0`（不是 now；§5.1 第 8 步；`BuyState.buy_time=Some(0.0)` 时 `pos.buyTime=Value(now_ms)` 而 `buySignalAt=Value(0.0)`；fixture 必测）**；`entryMarketCap` 补买保留；famous 锚重锚；`_fbExitWatch` 快照仅合格钱包（`>=0.1` 且 net>0）；`_lastPositionKey` 总指向本次 key；pending 消费清空；`_maxEqualBundleWallets` 清零；`_bundleCountingSince` 仅首次 null 时设（`Option<TimeMs>`）；`buyTime/buySignalAt` 可小数且不截断。
9. **`clearBuyState` 边界**：删非 last 不改 `_lastPositionKey`；删 last 取剩余 Map 末项（插入序）；全清置 `_bcArm=null` 与 `_entryPremise=null`；不删 `_firstBlockBuyerBnb/_slamRing/_bcRing/_pendingBuyFire` 与 5 个 latch；未知 key 且已空也会置 arm/premise null。
10. **`getHolderFactors` / `getOpenPositions`**：`getHolderFactors` 精确 key 无 fallback；未知 token/key null；`getOpenPositions` 插入序；每项含 `positionKey` + 30 位置键；不推进 `peakProfitPct`；空仓 `[]`。
11. **硬出口 getter fallback 顺序**：`getFirstBlockBuyerExit/clearFirstBlockBuyerExit/getPostFillBuyStats/getPostFillWashStats/getPostFillRtWaveStats` 都是 `positions.get(positionKey) || (lastPositionKey ? positions.get(lastPositionKey) : null)`；默认 `positionKey='default'`。因此显式 `'default'` 存在时优先 default 而非 last；显式不存在 key 时才回落 last。
12. **`getPostFillRtWaveStats` 三态 nowMs**：省略/undefined 不过期；null/非 number（字符串/对象/布尔）/NaN/±Inf → null；有限 → `[buyTime, buyTime+10000]` 内保留否则 0；`elapsed<0`（nowMs<buyTime）也归 0；无仓位/buyTime null → null；`rtWaveMax || 0`；`buyTime/nowMs/elapsed` 为 TimeMs（f64，可小数，不截断）。
13. **`getSlamNoCoverExit` quirks**：`nowMs` 未用；`ring.length<2` 提前 null；entryMs 非有限（无仓）不跳过事件（无仓可命中，严格复刻）；排序比较器字段缺失回落 ts；入场前事件只推 lastRel/cumVol；首条处理后事件 `bn=null` 经正常 tick 可达，抛 `FaError::JsTypeError` 文案 `"Cannot read properties of null (reading 'sellBnb')"`（`name()="TypeError"`，fixture `$jsThrow`，非 jsOnly）；`dust` 定义 `!(bnb>=0.001)`（NaN/负/0.0009 皆尘）；`volBefore` 为进入 slam 块前的全史非尘累计（含入场前）；`cover < 0.5` 严格；pending 取消同 tick 可开新 pending；as-of 要求 hit 的 `(ts,bn,li)` 严格等于最后事件；`dropPct`/`cover` raw。
14. **`_noteSlamEvent` quirks**：`createdAtMs=0` 有限 → base=0；`bn/li` 经 Number 强转；`w` 小写、空/缺省 null；`bnb<=0`（含 NaN）→0；`p<=0`→null；tick ts 非有限丢弃；base 非有限不设年龄门；超 age 清环（仅非空环置 null）；环上限 5000 splice 保后。
15. **`_nbCumBnb`**：成交秒 `floor(anchor/1000)*1000+1000` 起；`ts >=` 该秒；价格段每 tick 一次；只买单且 `bnbAmount>0`、`positions.size>0`、lastPositionKey 仓、`_nbAnchorMs != null`；同 key 补买重置锚与累计。
16. **`_fbExitAt`**：窗口 `[entryAt, entryAt+3000]` 含两端；`entryAt` 优先有限 `buySignalAt` else `buyTime`；`rtApproxEq` 相对 1e-9 且两侧 >0；`_fbSell>0`；只 lastPositionKey 仓；写一次（`_fbExitAt==null`）；watch raw key 匹配 `walletAddr` raw；clear API 清两字段可重锁；清仓删 pos。
17. **`entrySmallSellBundle`**：`anchor/now` 有限；`e.ts` 两端闭；`lo/hi/priorShare` 带 `+1e-9`；`qualCount<10` 跳过；`q` 重数（不信任 qualCount 单独）；同块买入算前买、只后块买入不算；`secSince` 2 位舍入（`30.005→30`、`30.015→30.02`）；`wallets` 取所有合格块 max；无候选 → null/0。
18. **`peakProfitPct` 推进时机**：只在 build（完整/full with neededKeys）对全部仓推进；`getHolderFactors` 不推进；不使用 `currentPriceBnb` 而用 `state._relPriceBnb`；buyPriceBnb<=0 或 rel<=0 不推进；raw 不舍入；无仓默认 null、有仓 0 起；**部分种子（`peakProfitPct` Missing/Undefined）时 `p > undefined` 恒 false 不写入，输出仍 `pos.peakProfitPct || 0 = 0`（§3.3.1；Null 则 `p > 0` 可写）**。
19. **`tokenAgeAtMcap40Sec`**：两写点（setBuyState init、accepted 价格循环）；`>=40` 含等；`Math.max(0, ...)` 防负；写一次不覆写；清仓后新仓重置；`createdAtMs=0` 会按 0 计算；`totalSupply<=0` 不写。
20. **`highestHoldersSinceBuy` 路径差**：direct 见当前 tick 钱包更新；defer 见旧值且 apply 不回补（直到下一 accepted tick）；`holderDrawdown` 可到 -100 若 holderCount 0 且峰>0；无峰（0）→ null。
21. **`_firstBlockBuyerBnb`**：blockNumber 必须严格等于 `firstBlockNumber`（Number 比较）；wallet raw；无 0.1 累计门槛；跨仓累积不清。
22. **`_bcRing`**：仅在 `_bcRingEnabled===true` 记录；wallet raw；`side` 由 `isBuy`；`bnb` 可为 0/负；上限 2000 splice 头；`clearBuyState` 不清 ring；`_bcArm` clear 置 null 而非 undefined。
23. **`armBurstCooldown`**：no state / 非有限 t0 → false；ownWallets 小写+过滤空+Set 去重；覆盖 arm；返回 true；`getBurstCooldownView` 无 arm/state → null；`cfg` 缺省/部分字段 `||` 默认；view BNB 一元 `+toFixed(4)`。
24. **`markBuyFire`**：`firePriceBnb || 0` 与 `currentPriceBnb || 0` 取 max；`peakAnyAt=null`；`peakRelBnb=0`；覆盖旧 pending；`clearBuyFire` 幂等；pending 在 `setBuyState` 消费清空；无 pending 的 `setBuyState` bit 一致。
25. **非有限 / 类型边界（Lead 裁定 Q4 落定；逐项处理见 §12 Q4）**：
   - **严格复刻（fixture 真值；不得标 jsOnly）**：`getSlamNoCoverExit` null-bn `FaError::JsTypeError` 文案逐字 + `$jsThrow`；无仓 slam hit；`markBuyFire(NaN)`（`NaN||0=0`，非 NaN 传播）与 `markBuyFire(Infinity)`（`$jsNumber:"Infinity"`）；`setBuyState(token, null)` TypeError（Value 适配层返回 `FaError::JsTypeError` message `"Cannot read properties of null (reading 'buyPriceBnb')"`，`$jsThrow`；缺省/undefined 同理 message `"Cannot read properties of undefined (reading 'buyPriceBnb')"`）；`getPostFillRtWaveStats` null/NaN/Inf；`markEntryActivity` NaN/Inf no-op；`markLastExitKind atMs` NaN/Inf 不覆盖；`confirmEntryPremise atMs` NaN/Inf → null；`setBuyState` `buyTime=0`/`buySignalAt=0`/小数时间；`getHolderFactors`/`getOpenPositions` 部分种子 `$jsUndefined`/NaN。
   - **jsOnly（fixture 明确标 jsOnly 并注原因；typed API 不可表达）**：`markEntryWeakZhuang('yes')` / `markLastExitWeakZhuang('yes')` 等非 boolean（typed `bool`；生产引擎恒传 boolean）；`setBuyState` 非 null/undefined 的原始类型或数组（typed `&BuyState`；仅 null/undefined 错误由 Value 适配层逐字复刻）；token 参数非字符串（typed `&str`）；tick 的 `block_number/log_index` 字符串数字强转（`Number("")=0` 等，typed `Option<i64>`；T4a 边界）与 `timestamp` 字符串强转（typed `Option<TimeMs>`，f64 不接字符串）；`getPostFillRtWaveStats` 字符串等非 number nowMs（typed `JsOptF64`）。`buildFactorMap(now=NaN)`：`now: TimeMs=f64` 可表示 NaN，不列 jsOnly，由 T4a TimeMs 边界按 JS 严格复刻（T4f 不另设整数回退）

---

## 8. 常量与静态导出（必须与 JS 逐值一致）

| 常量 / 静态导出 | 值（JS 实测/源码） | JS 位置 |
|---|---|---|
| `FIRST_BLOCK_BUYER_EXIT` | `{minBnb: 0.1, windowMs: 3000}` | 187–188, 12320–12322 |
| `FIRST_BLOCK_BUYER_EXIT_DOWNTREND` | `{minLegSec: 1, minDepthPct: 5, maxChg3Pct: 0}` | 193–195, 12324 |
| `MM_NO_BUY_EXIT` | `{minWaitMs: 5000, windowMs: 8000, maxBuyBnb: 0.02}` | 205–207, 12326–12328 |
| `SLAM_NO_COVER` | `{maxTokenAgeSec: 30, maxPreVolBnb: 20, minBlockSellBnb: 0.8, minTopSellerBnb: 0.3, minDropPct: 15, observeMs: 2000, maxCoverRatio: 0.5, minDustBnb: 0.001, ringMaxMs: 65000, ringMaxLen: 5000}` | 213–224, 12330 |
| `SLAM_NO_COVER_TYPES` | `['mm_early_confirm','market_maker_regular_pit','market_maker_rhythm_pit','market_maker_low_pit','mm_early_sellpoint_block','mm_early_sellpoint_famous','mm_early_sellpoint_peakcap','mm_early_sellpoint_effective_buy','mm_early_absorption_rebound','mm_early_sellpoint']` | 225, 12331 |
| `POST_FILL_WASH_EXIT` | `{minPairs: 3, maxProfitPct: 5}` | 172–173, 12333–12335 |
| `POST_FILL_RT_WAVE_EXIT` | `{minCount: 4, windowMs: 10000, maxProfitPct: 5}` | 180–182, 12337–12340 |
| `RT_WALLET_MATCH_REL_TOL` / `RT_AMOUNT_KEY_PRECISION` | `1e-9` / `10`（唯一 owner=T4e；T4f 调用同一实现） | 155, 156 |
| `_MEGA_CAP_MCAP_BNB` | `richer_core::fa_shared_constants::SELL_CAP_LINES.mega_cap_bnb` = `40` | 95–96 |
| `_ENTRY_SMALL_SELL_BUNDLE` | `{SIGNATURE_FACTOR:'secSinceEntrySmallSellBundle', WALLETS_FACTOR:'entrySmallSellBundleWallets', MIN_WALLETS:10, MIN_WALLET_BNB:0.015, MAX_WALLET_BNB:0.15, MAX_PRIOR_BUY_SHARE:0.2, WINDOW_SEC:30, DRAWDOWN_PCT:-20}`（=`richer_core::fa_shared_constants::ENTRY_SMALL_SELL_BUNDLE` 单源） | 100–103（rich-core） |
| `BURST_COOLDOWN_DEFAULTS` / `BURST_CREW_RING_MAX` / `BURST_CREW_LOOKBACK_MS` / `BURST_CREW_WIN_MS` / `BURST_CREW_END_GRACE_MS` | `{check1Sec:15, check1MinAbsorbBnb:0.1, check2ConfirmSec:8, check2Sec:30, check2MinAbsorbBnb:0.05}` / `2000` / `60000` / `5000` / `5000`（=`richer_core::fa_shared_constants` / `fa_pure_monitors` 对应常量，按 `fa-shared-constants.md`/`fa-pure-monitors.md`） | 88（rich-core） |

> 静态 `SLAM_NO_COVER_TYPES` 顺序必须保真（测试/引擎按数组值使用，`deepStrictEqual`/includes）；`SLAM_NO_COVER` 对象键顺序按上表（JSON 比较若按结构则无关，单测按 deepStrictEqual 值）。`FIRST_BLOCK_BUYER_EXIT_DOWNTREND` FA 不读取但引擎用，作为静态导出保留。

---

## 9. 对拍 fixture、harness 与 Rust 结构

### 9.1 Fixture 录制（沿用 T4a schema/编码）

- 目录建议 `rust/fixtures/fa/t4f/`；录制脚本 `scripts/rust-parity/record-fa-t4f-fixtures.cjs` + `fa-t4f-fixture-harness.cjs`（或参数化既有 `fa-t4a-fixture-harness.cjs` 的 slice/投影，见 §9.2）。
- 每个 fixture 头：`fixtureId, slice:"M1-T4f", schemaVersion:1, baselineCommit:"093732b3", sourceSha256`（FA `46a010ca…` + 依赖文件 sha）、`projection {sliceKeys, sliceKeyCount:36, sliceKeySha256:"212e9eda…", fullFactorsProjected:false}`。
- 编码沿用 `core-fixture-codec.cjs`（`$jsNumber/$jsUndefined/$jsSet/$jsMap/$jsThrow`）。**嵌套编码要求**：`getTokenState` 的 `_positions` 是 Map→对象→(`_fbExitWatch`:Set, `_pwRtWaveGroups`:Map)；codec 已递归支持。Rust `encode_state_field("_positions")` 必须：
  - 全键 pos（`setBuyState`）输出 25 键；
  - **部分种子 pos（`patchTokenState`）只输出已种的非 Missing 键**（T4b `{buyTime}`→1 键；T4c `{buyTime,buySignalAt,buyPriceBnb}`→3 键；T4e 五项→5 键；present `$jsUndefined`/null/value 原样），不补默认键（§3.3.1）；
  - 缺失/`undefined` 状态字段用 `$jsUndefined`（如初始 `_bcRing/_bcArm`）；`_bcArm.ownWallets` 与 `_fbExitWatch` 为 `$jsSet`（插入序）；`_positions`/`_pwRtWaveGroups`/`_firstBlockBuyerBnb` 的 Map 顺序=插入序；`NaN`→`$jsNumber:"NaN"`。
- 投影建议：`T4F_KEYS`（36 键，必断言每键 hasOwnProperty）或 `T4A∪T4F`（74 键，顺带 T4a 回归，推荐）；`getFactorKeys` 用例记录 JS 实测 490 键与 sha，Rust 期望按当前已实现切片并集参数化：`预期 = 已实现 literal 切片键并集 ∪ GRADUAL(23)`。本片独立验收（只落 T4a+T4f 时）期望 **97 键**（T4a 38 + T4f 36 + GRADUAL 23）；若 T4b 82 已落则 **179 键**（=T4a∪T4b∪T4f∪GRADUAL）；T4i 才断言 490。**T4a fixture harness 当前硬编码 `expectedSorted.length !== 61` 必须参数化移除**（T4a 用例仍 61；T4f 用例按当前并集）。
- 时钟：harness 已 monkey-patch `Date.now = () => _currentNow()`，覆盖 `setBuyState` 缺省 `buyTime/最高时刻`、`getHolderFactors` 缺省 now、`getOpenPositions` 每项 now；`getPostFillRtWaveStats` 第三参 `opts` 字段缺失→undefined、`null`→null、`$jsNumber`→NaN/±Inf/finite；fixture 中 `clock.nowMs` 设为相关时点（否则 `getOpenPositions` 的 holdDuration 巨大但 JS oracle 同样巨大，仍可对拍；推荐显式设）。**小数时间用例**：`tick.timestamp=T0+2000.5`、`buyTime=T0+1000.5`、`buySignalAt=T0+1000.5`、`vt=T0+3000.5`、`nowMs` 小数、`getPostFillRtWaveStats nowMs` 小数、`getHolderFactors now` 小数——JS oracle 用小数（`$jsNumber` 不需要，普通 JSON number 可表小数），Rust 必须逐位保留 f64（`tick.timestamp`/`vt`/`buyTime`/`buySignalAt`/`now` 全为 `TimeMs`，不得截断整数）。
- 事件 `events` 期望同 T4a：记录每次 emit 的 `{instance,name,tokenAddress,tick全字段,factors投影}`；`emitFactors:false` 无事件；defer 两段各一条。
- 所有期望由真实 JS 运行产生（禁手写）；`fa-t4f-*` 文件可进 git（小）；长历史流登记 `fixture-index.json`。

### 9.2 Harness 改动清单（可执行）

1. `T4A_KEYS` / `projectFactors` / `getFactorKeys` 参数化为 slice 配置：新增 `T4F_KEYS`（36，含 hash 校验）、`projectFactors` 可选 `T4A∪T4F` 74 键投影（断言全键存在）；**移除 T4a harness L444–460 的硬编码 `expectedSorted.length !== 61`**，改为按当前已实现切片并集配置期望（T4a=61；T4a+T4f=97；加 T4b=179；T4i=490），同时记录 JS oracle 490 键与 sha。
2. `ALL_STATE_FIELDS`（`DEFAULT_STATE_FIELDS`+`EXTRA_STATE_FIELDS`）追加：
   - H 组：`_positions, _lastPositionKey, _firstBlockBuyerBnb, _slamRing, _pendingBuyFire, _boughtByPointType, _entryActTotalBnb30s, _entryWeakZhuangShape, _entryPremise, _lastExitKind, _lastExitAt, _rebought, _lastExitWeakZhuang, _bcRing, _bcArm`
   - 观察/种子：`_maxEqualBundleWallets, _bundleCountingSince, _entryBundleBuyClusters, _entryBundlePairMinGapSec, _bundleClusterTs, _walletEvents, _activityEvents, _walletNetTokens, _rtWalletBuyTok, _rtWalletSellTok, _sbEqBnbPairCount, _famousNearLaunchBuys, _famousNearLaunchBuyBnb, _famousLaunchZoneBuyBnb, _famousLaunchZoneSellBnb, _entrySmallSellBlocks, _entrySmallSellBundleCandidateBlocks, _walletFirstBuyBlock, holderCount, currentPriceBnb, lastImpliedBnbUsd, _relPriceBnb, createdAtMs, totalSupply, firstBlockNumber`
   - **`_entrySmallSellBundlePruneAt`**（初值 0，T4e 写、T4f 读者不读）T4f 不需要；T4e 集成复用同一 harness 时追加。
   - （既有 T4a/T4b 字段保持；若 T4b spec 已加入相关字段避免重复。）
3. 新增 op（全部支持 `instance`、`expectId`、返回 void→`$jsUndefined`）：
   - `setBuyState {token, buyState:{buyPriceBnb?,buyPriceUsd?,buyTime?,buySignalAt?,buyExecutedPriceBnb?}, positionKey?}`（`buyState` 可为 `{}`；**`null`/缺失→Value 适配层返回 `FaError::JsTypeError` 逐字 message，`$jsThrow`**；`buyPriceBnb` 缺失解码为 0；`buyTime`/`buySignalAt` 为 number（可小数），缺失 None）
   - `clearBuyState {token, positionKey?}`
   - `markBuyFire {token, firePriceBnb}`（支持 `$jsNumber:"NaN"/"Infinity"`；f64 直接接收）/ `clearBuyFire {token}`
   - `markBoughtByPointType {token, pointType}` / `markEntryActivity {token, asOfMs}` / `markEntryWeakZhuang {token, isWeak}`（bool）
   - `setEntryPremise {token, premise}`（`premise` 可为 object/null/缺失→undefined；字段 `sinceMs/timeoutMs` 可 NaN/Inf → 拒绝）/ `markEntryPremiseFailed {token}` / `getEntryPremise {token}` / `markEntryPremiseChecking {token}` / `releaseEntryPremiseChecking {token}` / `confirmEntryPremise {token, atMs?}` / `revertEntryAnchors {token}`
   - `markLastExitKind {token, kind, atMs?}` / `markLastExitWeakZhuang {token, hit}`（bool）/ `markRebought {token}`
   - `getSlamNoCoverExit {token, nowMs?}`（Rust 返回 `Result`；`Ok` 捕获值，`Err(JsTypeError)` 编 `$jsThrow`）/ `getFirstBlockBuyerExit {token, positionKey?}` / `clearFirstBlockBuyerExit {token, positionKey?}`
   - `getPostFillBuyStats {token, positionKey?}` / `getPostFillWashStats {token, positionKey?}` / `getPostFillRtWaveStats {token, positionKey?, nowMs?}`（区分字段缺省 vs `null`；`nowMs` 非 number 字符串在 JS 为 null，Rust typed 层 jsOnly）
   - `getHolderFactors {token, positionKey?, now?}`（缺省用当前 clock/now 参数，TimeMs · 可为小数）/ `getOpenPositions {token}`
   - `armBurstCooldown {token, t0Ms, ownWallets?}` / `getBurstCooldownView {token, cfg?}`（`cfg` 部分对象按 richer-core Value 归一规则解码）/ `clearBurstCooldown {token}`
   - 可选直调 debug op：`noteSlamEvent {token, ts, bn, li, isBuy, bnb, wallet, priceAcceptedBnb}`（或仅通过 processTick/applyWalletTick 驱动，覆盖 age 门/上限需大量 tick；建议提供以便 ring 边界用例；`ts` f64）。
   - `setBurstCrewRingEnabled`（T4a 已有）；`processTick` 的 tick 加入可选 `vt` 字段（number 可小数，其他类型不识别→None）。
4. `patchTokenState` 支持嵌套 `_positions`（**四态部分键解码**，§3.3.1）与 `_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_walletFirstBuyBlock`（供 T4f 独立种 seed）。**各切片最小键集合（与 T4b/T4c/T4e/T4i 对齐，去掉错写的 `buyPriceUsd`）**：
   - T4b：`{buyTime}`（1 键）
   - T4c：`{buyTime, buySignalAt, buyPriceBnb}`（3 键）
   - T4e：`{buyTime, buySignalAt, buyPriceBnb, _pwRtWaveGroups, _pwRtWaveMax}`（5 键）
   - T4i：持仓 fixture 可用 `setBuyState` op 或上述最小/完整种子（T4i 需持仓完整路径 445 键投影；推荐用 `setBuyState` 生成全键 pos，避免 partial NaN/undefined 进入 T4i 投影）。
   - Rust `encode_state_field("_positions")` 对部分种子只输出已种键（§3.3.1）；`getTokenState({fields:['_positions']})` 原样键集锁定；T4f 自身 fixture 优先用 `setBuyState`，patch 时用于部分种子专项用例。
5. `getTokenState` 默认白名单扩展为 T4a+T4f（或字段列表参数显式传）；`getFactorKeys` 用例区分空实例（preFilter=null/feed off）与 preFilter 出窗（参考 T4a §2.5）。
6. 代码/编码（**Rust 现状实测名**）：
   - `scripts/rust-parity/record-fa-t4f-fixtures.cjs` 录制并写 `sourceSha256`/projection。
   - Rust `encode.rs`：实际导出 `DEFAULT_STATE_FIELDS` / `EXTRA_STATE_FIELDS` / `is_allowed_state_field` / `encode_state_field` / `patch_state_field`；`lifecycle.rs` 实际方法 `snapshot_state_encoded` / `patch_state_encoded`（**无 `state_snapshot` 函数**）。把 `_positions`/`_slamRing`/`_pendingBuyFire`/`_entryPremise`/`_bcRing`/`_bcArm` 强类型序列化（JS 字段名/嵌套 `$jsMap/$jsSet`/四态槽同构）；在 `is_allowed_state_field` 与 `patch_state_field` 白名单加 §9.2.2 全部字段；原位替换 T4a 占位 `Vec<()>`/`Option<Value>`。
   - Rust `types.rs`：`T4F_KEYS: [&str;36]` + sha 常量；`TimeMs = f64`；`FaTick.vt: Option<f64>`（**`FaTick::from_json` 手写解析**，非 serde derive；JSON number 且有限→Some，否则 None）；`JsField<T>` 四态；`PositionState`/`SlamEvent`/`SlamHit`/`PendingBuyFire`/`EntryPremise`/`BurstArmState`/`JsOptF64` 等结构；`FaError::JsTypeError { message }`（`name()="TypeError"`）。
   - Rust `state.rs`：`TokenState` 字段替换为强类型（§3）；`_positions: IndexMap<String, PositionState>`；`_bc_ring: Option<Vec<BcRingEntry>>`（None=undefined）；`_bc_arm: Option<Option<BurstArmState>>`（None=undefined，Some(None)=null，Some(Some(v))=object）；`_bundle_counting_since: Option<TimeMs>`；`_last_exit_at: Option<TimeMs>`。
   - Rust `process_tick.rs`/`wallet.rs`：按 §6 槽位插入 T4f hook。**Step 9 `_nbCumBnb` 精确槽位（B6）**：JS 实际序为局部量（`is_buy/bnb_amount/price_bnb/token_amount/block_number`）之后 **Step 9 L2491–2497 → T4e Step 10 `_noteSameBlockEqBnbPair` L2500 → T4b Step 11 `_blockGapRing` L2505–2515 → Step 12 implied/funds/offers L2517–2522（`lastImpliedBnbUsd` L2519、`lastFundsBnb` L2521、`lastOffers` L2522；L2585 是 famous/smart any-buy 段，非 Step 12）**，之后才是钱包聚合 L2715 与价格段 L2736。T4f `_nbCumBnb` 必须插在局部量之后、**T4e Step 10 与 T4b Step 11 之前**（若当前工作树 T4b 已把 Step 11 `gaps::block_gap_ring_update` 放在 Step 12 前，T4f hook 须插在该 Step 11 之前，不得只插在其后/仅在 Step 12 前）；T4a 槽位序不得调换。其余：Step 32 accepted 块内（更新 `highest_price_bnb` 后、T4c `_pushPriceSeriesPoint` 前）持仓峰/mcap40/highestHolders/pendingAny；Step 33 slam；Step 34.7 pending rel；wallet Step 4/10/11/13；applyWalletTick slam（4414–4416）在 build 前。
   - Rust `factor_map.rs`：`build_factor_map_inner` 在 `positionFactors` 构造前推进 peakProfitPct；构造 36 键；`position_factors` / `entry_small_sell_bundle_factors` helper；`entryPremiseFailed`；子集路径 `_buildSubsetFactorMap`（若 T4i 已实现）保持 7 个 latch 键、不发射 `entryPremiseFailed`/位置键；**公共入口（`build_trigger_factor_map` / `processTick`）已保证 `_positions.size===0` 前置，helper 本体不 panic、不加 assert，保持 JS 行为（直接调 helper 非空 pos 也只返回子集键）**。
   - Rust `lib.rs`：API 方法（见 §9.3）。
   - `get_factor_keys` 事实：`lifecycle.rs` 用 `TokenState::new("__FACTOR_KEY_PROBE__")` + `build_factor_map_inner` + `merge_gradual_keys`，当前返回 61 仅因只实现 T4a 38+23 gradual；**不是硬编码**。

### 9.3 Rust API 建议（`richer-fa`）

建议新增 `position.rs`（或 `t4f.rs`）承载 PositionState/API，`types.rs` 放常量/结构：

```rust
pub type TimeMs = f64;
pub enum JsField<T> { Missing, Undefined, Null, Value(T) } // §3.3.1 四态
pub struct BuyState {
    pub buy_price_bnb: Option<f64>,      // None/Some(0)/Some(NaN) → 0（JS ||0 严格复刻）；op 缺省 None
    pub buy_price_usd: Option<f64>,      // None/Some(0)/Some(NaN) → Null（JS ||null）；f64 可表示 NaN → 严格复刻
    pub buy_time: Option<TimeMs>,        // None/Some(0.0)/Some(NaN) → now_ms（JS || Date.now()）；可小数
    pub buy_signal_at: Option<TimeMs>,   // Some(0.0)/Some(NaN) 保留（?? 只跳 nullish）；None → 回落原始 buy_time → Null
    pub buy_executed_price_bnb: Option<f64>, // Some(NaN) 保留为 NaN（?? 只跳 nullish）；None → Null
}
pub struct EntryPremise { pub confirm_type_id: String, pub since_ms: TimeMs, pub timeout_ms: f64,
    pub confirm_gate: bool, pub confirm_condition: Option<String>,
    pub failed: bool, pub confirmed: bool, pub confirmed_at_ms: Option<TimeMs>, pub checking: bool }
pub enum PremiseArg { Clear, Set(EntryPremiseInput) } // Input 字段用 Option 表示缺失/非法，校验后写
pub enum JsOptF64 { Undefined, Null, Number(f64) }
pub struct PendingBuyFire { pub peak_any_bnb: f64, pub peak_any_at: Option<TimeMs>, pub peak_rel_bnb: f64 }
pub struct SlamEvent { pub ts: TimeMs, pub bn: Option<i64>, pub li: Option<i64>,
    pub buy: bool, pub bnb: f64, pub w: Option<String>, pub p: Option<f64> }
pub struct SlamHit { pub hit_ms: TimeMs, pub hit_bn: Option<i64>, pub hit_li: Option<i64>,
    pub price: f64, pub sell_bnb: f64, pub top_seller_bnb: f64,
    pub drop_pct: f64, pub vol_before: f64, pub cum_buy_bnb: f64,
    pub cover: f64, pub delay_ms: TimeMs, pub slam_block: Option<i64> }
pub struct BurstArmState { pub t0_ms: TimeMs, pub own_wallets: IndexSet<String> } // 保序；调 core 时转 HashSet
pub enum FaError { /* 既有 + */ JsTypeError { message: String } }
// name(): JsTypeError => "TypeError"；message(): 原样
```

`PositionState` 字段类型见 §3.3（每字段 `JsField<T>`；`buy_time/buy_signal_at: JsField<TimeMs>`；`_pw_rt_wave_groups: JsField<IndexMap<String,i64>>`；`_pw_rt_wave_max: JsField<i64>`；`_fb_exit_watch: JsField<IndexSet<String>>`；`_fb_exit_wallet: JsField<String>`；其余 numeric `JsField<f64>`）。

`FactorAggregator` 方法（`TimeMs` 显式注入）：
- `set_buy_state(&mut self, token: &str, buy_state: &BuyState, position_key: &str, now_ms: TimeMs)`
- `clear_buy_state(&mut self, token: &str, position_key: &str)`
- `mark_buy_fire(&mut self, token: &str, fire_price_bnb: f64)` / `clear_buy_fire(&mut self, token: &str)`
- `mark_bought_by_point_type(&mut self, token: &str, point_type: Option<&str>)`
- `mark_entry_activity(&mut self, token: &str, as_of_ms: TimeMs)`
- `mark_entry_weak_zhuang(&mut self, token: &str, is_weak: bool)`（typed bool；非 bool JS 值 jsOnly，§12 Q4）
- `set_entry_premise(&mut self, token: &str, premise: PremiseArg) -> bool`
- `mark_entry_premise_failed(&mut self, token: &str) -> bool`
- `get_entry_premise(&self, token: &str) -> Option<EntryPremise>`
- `revert_entry_anchors(&mut self, token: &str) -> bool`
- `mark_entry_premise_checking(&mut self, token: &str) -> bool`
- `release_entry_premise_checking(&mut self, token: &str)`
- `confirm_entry_premise(&mut self, token: &str, at_ms: Option<TimeMs>) -> bool`
- `mark_last_exit_kind(&mut self, token: &str, kind: &str, at_ms: Option<TimeMs>)`
- `mark_last_exit_weak_zhuang(&mut self, token: &str, hit: bool)` / `mark_rebought(&mut self, token: &str)`
- `note_slam_event(state: &mut TokenState, ts: TimeMs, bn: Option<i64>, li: Option<i64>, is_buy: bool, bnb: f64, wallet: Option<&str>, price_accepted_bnb: Option<f64>)`
- `get_slam_no_cover_exit(&self, token: &str, _now_ms: TimeMs) -> Result<Option<SlamHit>, FaError>`（null-bn → `Err(JsTypeError)` 文案逐字）
- `get_first_block_buyer_exit(&self, token: &str, position_key: Option<&str>) -> Option<FirstBlockExit>`
- `clear_first_block_buyer_exit(&mut self, token: &str, position_key: Option<&str>)`
- `get_post_fill_buy_stats(&self, token: &str, position_key: Option<&str>) -> Option<PostFillBuyStats>`
- `get_post_fill_wash_stats(&self, token: &str, position_key: Option<&str>) -> Option<PostFillWashStats>`
- `get_post_fill_rt_wave_stats(&self, token: &str, position_key: Option<&str>, now_ms: JsOptF64) -> Option<PostFillRtWaveStats>`
- `get_holder_factors(&self, token: &str, position_key: &str, now_ms: TimeMs) -> Option<PositionFactors>`（30 位置键含 buyTime/highestPriceSinceLastBuyBnb；缺失值为 `$jsUndefined`/NaN 等价）
- `get_open_positions(&self, token: &str, now_ms: TimeMs) -> Vec<OpenPosition>`（JS 无 now 参数；fixture 固定 Date.now）
- `arm_burst_cooldown(&mut self, token: &str, t0_ms: TimeMs, own_wallets: &[String]) -> bool`
- `get_burst_cooldown_view(&self, token: &str, cfg: Option<&BurstCooldownConfig>) -> Option<BurstCooldownView>`
- `clear_burst_cooldown(&mut self, token: &str)`
- 内部 helper：`position_factors`, `entry_small_sell_bundle_factors`（**唯一实现，T4f**）, `note_post_fill_rt_wave`（供 T4e 调用或同式; 单字段源）, `wallet_hooks`（首块累计/walletEvents/bcRing/fbExit）；`rt_approx_eq` 引用 T4e 实现（不本片定义）。

> Rust `position_key` 在 JS 默认 `'default'`；typed API 显式传 `"default"` 或 `Option<&str>` 内部 unwrap_or("default")。

### 9.4 必含 fixture 清单（建议 id；期望全部由 JS oracle 录制）

| fixture id | 场景 | 关键断言/覆盖 |
|---|---|---|
| `fa-t4f-default-001` | 空态 `registerToken` 后 `buildFactorMap`；以及空 `_positions` 但已写 8 个 latch | 36 键默认全表（§4.1）；空 state 的 `getHolderFactors=null/getOpenPositions=[]/getEntryPremise=null/getFirstBlockBuyerExit=null/getPostFill*=null/getSlamNoCoverExit=null`；latch 无仓发射值（§0.2） |
| `fa-t4f-position-001` | `setBuyState` 基础（含 `buyPriceUsd` 0/缺省、`buySignalAt` 0/缺省、**`buyTime=0` 显式 0 → `buySignalAt` 得 0**、`buyExecutedPriceBnb` 0/null）；价格/成交/峰/回撤；`getHolderFactors`/`getOpenPositions`；多仓 p1/p2、覆写同 key（entryMarketCap 保留 vs famous 重锚）、clear p2 回退 p1、clear 全清；`totalSupply=0`；最高持有人峰/回撤（含 direct 场景）；`mcap40` 两场景（入场≥40 当刻锁存且不回退；入场<40→null→首达 61） | #1–#19、#21–#26、#28；`getOpenPositions` 顺序/键；Map 插入序；§0.2 mcap40 场景 A/B |
| `fa-t4f-firebackfill-001` | 0xc7fe 比例；outlier/chainLate 不推进；尘双轨（peakAny 吃/peakRel 不吃）；clearBuyFire vs 未 clear；无 mark 退化 bit 一致；mark 覆盖；`markBuyFire(NaN)`（`peakAnyBnb = max(0,currentPriceBnb)`，实测 current 1e-8→1e-8）与 `markBuyFire(Infinity)`（`$jsNumber:"Infinity"`）；`highestPriceSinceBuyAt`/`mcap40` 初值用 `pend.peakAnyAt`；`mcapRiseHalfSec` 峰早于 buyTime 钳 0 | #4–#9、#11、#15–#20；`_pendingBuyFire` 状态非 null→null；E/H 组；§0.2 mcap40 场景 A/B |
| `fa-t4f-premise-001` | setEntryPremise 合法/非法/null/undefined/confirmGate true-false-缺省/confirmCondition 空白-合法-缺省；get 副本；checking/release/failed/confirm 写一次/atMs NaN；entryPremiseFailed 边界（恰超时 0、+1 1、failed 1、confirmed 0、清仓清 0、无仓无前提）；多仓清一个保留 premise、清最后清除；revert 七字段与保留字段 | #31（+ 与 #30/#32/#33/#34/#35/#36 交互）；F1–F7；G2/G2b/G4 对应 FA 状态 |
| `fa-t4f-entry-latches-001` | markBoughtByPointType（写一次/空/非字符串/空白/revert、无 state）；markEntryActivity 边界（`asOf-30000` 含、`asOf` 含、`asOf+1` 不含、零/负/NaN/Infinity、写一次、清仓不清、revert 清、无环写 0）；markEntryWeakZhuang（bool true/false/写一次/revert；**非 bool `'yes'` 标 jsOnly 理由 typed bool**）；markLastExitKind（5 白名单+非法+覆盖+atMs 缺省/有限/非有限）；markLastExitWeakZhuang（bool true/false/覆盖；**非 bool truthy `'yes'` 标 jsOnly**）；markRebought（写一次、revert 不清）；全在无仓场景 | #29–#36；§0.2 latch 实测 |
| `fa-t4f-partial-seed-001` | patch `_positions` 最小种子（T4b `{buyTime}` / T4c `{buyTime,buySignalAt,buyPriceBnb}` / T4e 五项）→ `buildFactorMap`/`getHolderFactors`/`getOpenPositions`/`getTokenState({fields:['_positions']})`；部分种子后 `processTick` price 段；显式 null/undefined 槽（`buyPriceUsd:null`、`peakProfitPct:null` 等）与缺键区分；**显式 Null 槽 + ≥40 BNB tick 用例**（`{buyTime,buySignalAt,buyPriceBnb, highestPriceSinceBuyBnb:null}` + tick `5e-8`@T0+2200 → `highestPriceSinceBuyBnb=5e-8, highestPriceSinceBuyAt=T0+2200, mcap40TokenAgeSec=2.2` 并新增 `highestPriceSinceBuyAt`/`mcap40TokenAgeSec` 两键 4→6 键；另录显式三 null 种子覆写在位；tick `2e-8` → mcap40 不锁存；Missing/Undefined 槽 → 不写/不新增键）；**`clearFirstBlockBuyerExit` 于 `{buyTime}` pos → `_fbExitAt:null,_fbExitWallet:null` 两 present null 键**；`getFirstBlockBuyerExit`/`getPostFill*`/`getSlamNoCoverExit` 部分种子行为 | §3.3.1；§0.2 partial rows：`highestPriceSinceLastBuy=NaN`、`highestHolderCountSinceLastBuy=$jsUndefined`、`getOpenPositions` 31 键、状态快照仅已种键、Null 槽更新与新增键 |
| `fa-t4f-hardexit-fb-001` | 首块累计（只首块/只买/bnb=0/wallet raw）；watch 资格（0.1 边界、净>0、买前已清仓）；锁存边界（entryAt 用 buySignalAt/buyTime；dt=0/3000/3001；ts<entry；部分卖；rtApproxEq 边界）；写一次；clear 后重锁；clearBuyState/再买 watch；fallback default/last；defer≡direct | `getFirstBlockBuyerExit` / `clearFirstBlockBuyerExit` / state `_firstBlockBuyerBnb/_fbExitWatch/_fbExitAt/_fbExitWallet`；`_test_first_block_exit` A–E/H |
| `fa-t4f-hardexit-postfill-001` | `_nbCumBnb` 成交秒+1000 边界（同秒不计/次秒计/早于锚秒不计/卖不计/仅 lastPositionKey）；同 key 重置锚；getPostFillBuyStats 多仓 fallback；Wash：锚快照、成交后 delta、跨成交边界（卖前买后）、清仓/重锚、补买独立、fallback；RtWave：patch _positions 种子或驱动 T4e（若未落则 seed）验证分组/own/cross/vt 优先/窗边界/nowMs 三态(int、null、NaN、省略)/多仓/非块号/clear；`_pwRtWaveGroups` 状态快照 | `getPostFillBuyStats/WashStats/RtWaveStats`；`_test_post_fill_wash_exit` A/B；`_test_post_fill_rt_wave_exit` A/E；`_test_mm_no_buy_exit` A/D/E/F |
| `fa-t4f-early-slam-001` | ring 写入（age 65000/65001、createdAtMs=0、firstTickAt fallback、ts 非有限、bn/li null、wallet 小写/null、bnb/p 边界、5000 截断）；直推 vs defer（`price_accepted:true/false/缺省`）；重放全分支（entry 前/entry 含等、block ref、dust 0.001、0.8/0.3/-15/20 边界、观察 2000/1999、cover 0.5 严格、取消后新 slam、同 tick 新 pending、as-of 非最后事件、ring<2）；**无仓命中真值断言**；**null-bn（经正常 `processTick(block_number:null)` 两笔）`expectId` + `$jsThrow` 逐字 `TypeError: Cannot read properties of null (reading 'sellBnb')`**；`expect` 精确字段；bn/li 字符串数字强转标 jsOnly | `getSlamNoCoverExit`（Rust `Result`）；`_test_early_slam_exit` A/B；state `_slamRing` |
| `fa-t4f-esb-001` | patch 种 `_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_walletFirstBuyBlock`（或集成 tracker）：10/9 钱包；0.015/0.15/0.0149/0.1501；同钱包多笔；prior 2/10 vs 3/10 vs 10/10；同块/先块/后块买入；anchor buySignalAt/buyTime/缺失；e.ts 在 anchor/now 边界/now 外；多次事件 latest/maxW；舍入例 0.005/0.015/30.005/30.015；清仓/无事件 | #27/#28；`_test_entry_small_sell_bundle_exit` B/C |
| `fa-t4f-burst-001` | ring 开启/关闭、push 字段与上限 2000（大 loop 或直接 patch ring）；arm ownWallets 小写/去重/空串/hit；无 state/NaN t0；view 577c 夹具 `crewSize=7,w1Bnb=0.069`；T199c 平手破除（n→buyBnb→endMs）；lookback 60000/60001、win 5000 边界、endGrace 5000；crew/own 排除；集合/own 大小写 quirk；w1/w2 区间边界；4 位舍入；clearBuyState 全清清 arm、clearBurstCooldown 幂等、ring 保留 | `armBurstCooldown/getBurstCooldownView/clearBurstCooldown`；state `_bcRing/_bcArm`（含初始 `$jsUndefined` vs 清后 null）；`_test_burst_cooldown_exit` §4；纯函数用例归 richer-core fixtures |
| `fa-t4f-defer-order-001` | 同 tick 流 direct vs `deferWallet`+同序/乱序 apply：直推/defer 的 `highestHolderCountSinceLastBuy` 差异、defer 缺 `price_accepted` 的 slam p=null 差异逐臂录制；`_pwRtWave` 同块分组与先卖后买不补记（T4e 已落时驱真路径，否则 patch 种子）；其余 36 键按 JS 实测；events 两段形状 | #13/#14/#15 等；§6.3 表 |
| `fa-t4f-errors-001` | no-state getters null/[]；`mark*` no-op；`setEntryPremise` no-state false；`getPostFillRtWaveStats` nowMs null/NaN/Inf；`getEntryPremise` copy；`getSlamNoCoverExit` ring<2；`applyWalletTick` 无 state `$jsThrow`（复用 T4a）；**有 state 且 `setBuyState(token,null)`/缺省 → `$jsThrow` 逐字 TypeError 文案（Value 适配层）；无 state 调 `setBuyState('unknown',null)` → 不抛直接 return**；`setBuyState({})` 合法；jsOnly 清单：非 bool `'yes'`→weak/exitWeak、非对象 premise 原始值、token 非字符串、字符串 bn/li、字符串 timestamp、`getPostFillRtWaveStats` 字符串 nowMs（`buildFactorMap(now=NaN)` 由 T4a TimeMs 边界处理，不列本片 jsOnly） | 错误/空值契约；§12 Q4 裁定表 |
| `fa-t4f-fractional-time-001` | 小数 `tick.timestamp=T0+2000.5`（驱动 slam ts、rtWave `_evTs` 回退、wallet `_walletEvents`/`_bcRing` ms、`_nbCumBnb` 比较）、`buyTime=T0+1000.5`、`buySignalAt=T0+1000.5`、`vt=T0+3000.5`、`getHolderFactors now=T0+62000.5`、`getPostFillRtWaveStats nowMs` 小数、`_nbAnchorMs` 整秒边界（1000.5 所在整秒 T0+1000 → 次秒 T0+2000 起算）、`_fbExitAt` dt=3000.5 超窗、`_entryPremise` sinceMs 小数、`_lastExitAt` 小数 → `secSinceLastExit` toFixed 精确；状态快照 f64 不截断 | 时间域契约（B3/§2.2）；`TimeMs` 逐位保留 |
| `fa-t4f-prefilter-pos-001` | 复用 T4a §9.2 预留用例：preFilter 出窗 + `setBuyState`（持仓不跳过、`shouldSkipTickBuild=false`、build 非 null）/ `clearBuyState` 后恢复跳过并计数；`_test_fa_prefilter` B3/B3b、`_test_live_prefilter_parity` B5/C3、`_test_backtest_tick_build_skip` A3/A9 | 36 键出窗/持仓豁免；`preFilterSkipped` |
| `fa-t4f-random-001..N` | 确定性 PRNG 200–500 tick + 随机 API 序列（setBuyState/clearBuyState/mark*/premise/tick/apply/defer 乱序/chainLate/outlier/dust/多仓）；每检查点 36 键 + 硬出口 getter 输出 + state 快照；随机 seed 落盘 | 36 键全量、边界 fuzz、乱序收敛（按 JS 逐臂） |
| `fa-large-t4f-001`（可选，182） | 历史窗口 1–2 token 全量 tick（带真实 setBuyState/mark* 回放） | 大文件不入 git，登记 `fixture-index.json` |

### 9.5 Rust 验收与测试建议

- Rust 单测名建议：`fa_t4f_position_factors_basic`, `fa_t4f_position_multi_clear`, `fa_t4f_fire_backfill`, `fa_t4f_premise_state_machine`, `fa_t4f_entry_latches`, `fa_t4f_first_block_exit`, `fa_t4f_postfill_stats`, `fa_t4f_rt_wave`, `fa_t4f_slam_replay`, `fa_t4f_slam_edges`, `fa_t4f_esb_factors`, `fa_t4f_burst_api`, `fa_t4f_defer_divergence`, `fa_t4f_invalid_inputs_js_only`。
- 对拍 `compare.cjs` 规则：非浮点/结构/数组/Map/Set 顺序逐位；浮点 abs/rel ≤1e-9；`$jsNumber` 串相等（NaN==NaN、-0≠0）；缺失 ≠ null。
- 精确断言：`secSinceLastExit`、`secSinceEntrySmallSellBundle` 的 toFixed 结果精确十进制；`_positionFactors` 的 raw 浮点可用容差但舍入键用精确值。
- 目录建议：`docs/rust-migration/specs/richer-fa/M1-T4f-spec.md` 配套 `rust/fixtures/fa/t4f/`。

---

## 10. 现有 JS 测试锚（行为重放清单 / 基线与源码锁）

> 实测环境：2026-12-24 本机 `node test/<file>`；以下「基线」列为当前基线 `093732b3` 实际结果；**基线红不是本片实现回归**，验收只重放行为段并对其余源码锁/注册表锁用 Rust 结构断言替代。

| 测试文件 | 结果（实测） | 与 T4f 相关段（重放范围） | 备注 / 基线红 |
|---|---|---|---|
| `_test_entry_premise.cjs` | 48 通过 / **1 失败** | F（F1–F7 FA 锁存/因子）、L（L1/L1b/L2/L4 及 L3 的 FA 侧 revert 断言）；A–E 引擎/注册表、G–K 引擎行为为参考 | 唯一红 = **I1**（A/B 对拍包 `factorCheckArmActivate` 漂移：少 `confirm_age_stale`、多 `mm_small_bundle_share_high` 等新臂），非 FA；全部 F/L 行为通过；参考 status `_test_entry_premise` G/H/J/K/L 引擎侧 |
| `_test_corrective_reentry.cjs` | 30 通过 / **4 失败** | B（`markLastExitKind` 覆盖/白名单/atMs、`secSinceLastExit`）、C（`markRebought` 写一次、`markLastExitWeakZhuang` 覆盖）、G1/G2（键集/未知键防线）；A 为引擎 classifyExitKind | 4 红 = **D2/E2/E3/F1**（注册表判据/policy 逐字、主包 P22/P23 臂表、preFilter 区间计数从 2 变 3 的臂漂移），非 FA；B/C/G 全通过 |
| `_test_entry_activity_latch.cjs` | 21 通过 / 0 失败 | A–D（未锁存/双闭窗/写一次/零/非有限/无 token/探针）；E 引擎源码锁 | 全通过 |
| `_test_entry_market_cap.cjs` | 28 通过 / 0 失败 | A–D（entryMarketCap 首买锚/补买保留/清仓重置/缺锚 null）、E/F 条件真值（用 FA 值）、G 快照透传、H 键集 | 全通过 |
| `_test_bought_by_point_type.cjs` | 7 / 7 通过 | A（写一次）、B（非字符串/空 no-op、未标 null）、C（发射+探针）、D/E（条件真值/null fail-closed）、F（setBuyState 不覆盖、补标生效） | 全通过 |
| `_test_first_block_exit.cjs` | 30 通过 / 0 失败 | A（watch 集/原料/锁存/写一次）、B（3s 边界）、C（资格过滤）、D（clear/再买）、E（defer≡直推）、H2/H3（clear API/无仓不抛）、C4/H1（常量对锁）；F/G/H4/H5 引擎方法参考 | 全通过 |
| `_test_post_fill_wash_exit.cjs` | 32 通过 / 0 失败 | A（同块对倒因子真值表——T4e 依赖）、B（`getPostFillWashStats` B1–B6）、D1（常量）；C/E/F 引擎/源码锁参考 | FA 行为全通过；A 属 T4e 但 B 读点依赖其 `_sbEqBnbPairCount` |
| `_test_post_fill_rt_wave_exit.cjs` | 33 通过 / 0 失败 | A（`getPostFillRtWaveStats` A1–A13）、E（JINYANG 复刻）、C1/C4（常量）；B/C/D 引擎/源码锁参考 | 全通过；A 的写点来自 T4e `_roundTripNoteTick` |
| `_test_early_slam_exit.cjs` | 20 通过 / 0 失败 | A（原料重放真值表 A1–A12）、B（defer≡直推）、C? 引擎门参考；D 源码锁 | 全通过；D 源码锁改 Rust 断言 |
| `_test_mm_no_buy_exit.cjs` | 27 通过 / 0 失败 | A（`_nbCumBnb`/`getPostFillBuyStats` A1–A7）、D（事故复刻 D1–D5）、E（defer 恰计一次）、F（清仓/再买重置）、C1（常量）；B/C2/C3/G 引擎/源码锁参考 | 全通过 |
| `_test_burst_cooldown_exit.cjs` | 28 通过 / 0 失败 | §4（FA ring/arm/view/clear 集成）、§5 引擎 D6 行为参考；§1–§3 纯函数归 richer-core `fa-pure-monitors.md` | 全通过；FA 段只测 FA 接线 |
| `_test_prebuy_peak_backfill.cjs` | 37 通过 / 0 失败 | A（0xc7fe 比例回填）、B/C（outlier/chainLate 不推进）、D（尘双轨）、E（clearBuyFire）、F（无 mark 退化）、G（双时长/执行键）、H（回测形状 bit 一致） | 全通过 |
| `_test_sec_since_peak.cjs` | 25 通过 / 0 失败 | A–K（无仓 null、起算、新高、不新高、outlier、尘推峰、asOf、getHolderFactors 同源、清仓、快照透传、探针/条件）；J/K 快照/键集可参考 | 全通过 |
| `_test_mcap_arc_exit.cjs` | 44 通过 / 0 失败 | A–I（无仓 null、事故形状、基础拱形、再破高、回落、outlier/尘、X=0、无 supply、清仓/asOf）；J/K 快照/探针 | 全通过 |
| `_test_mega_cap_first_reach.cjs` | 9 通过 / 0 失败 | A1–A6（`tokenAgeAtMcap40Sec` 锁存/边界/门槛/写一次/两阶段/单一真相源）；B 门层参考、C 源码锁 | 全通过 |
| `_test_entry_small_sell_bundle_exit.cjs` | 20 通过 / 0 失败 | B（事件识别真值表）= tracker(T4e) 写三字段 + reader(T4f，已裁定唯一 owner) 读；C1/C2（直推/defer/乱序）同；A/D/E 常量/门/登记；T4f fixture 用 patch 种三字段独立验 reader 全分支，不依赖 T4e | 全通过 |
| `_test_since_entry_factors.cjs` | 109 通过 / 0 失败 | J（T133 famous near_launch 入场计数 J1–J4）、L（T161 launch zone L1–L4）；K/M/N 属 T4d 键不归本片 | FA 全通过 |
| `_test_since_entry_bundle_wave.cjs` | 11 通过 / 0 失败 | C1（入场前簇清零、入场后 5 簇→5）、D1（未仓 null）、E3/E4 源码口径；A/B 属 T4e 检测 | 全通过；C 依赖 setBuyState 清零 + state max |
| `_test_high_profit_no_backing_exit.cjs` | 14 通过 / 0 失败 | C2（peakProfitPct running max 推进/回撤不回退；无仓 null；值 200）；C1/C3/C4 键集/失败方向/code 锁参考 | 全通过 |
| `_test_weak_zhuang_system.cjs` | 37 通过 / 0 失败 | B（entryWeakZhuangShape 未锁存/写一次/非 bool no-op/无 token/快照/键集）；C/D 门与源码 | 全通过 |
| `_test_fa_prefilter.cjs` | 40 通过 / 0 失败 | B3/B3b（持仓不跳过、清仓恢复跳过）——T4a spec 明确留给 T4f | 全通过 |
| `_test_live_prefilter_parity.cjs` | 24 通过 / 0 失败 | B5/C3（持仓出窗仍 build/emit 对拍、defer wallet 段）——T4a 留给 T4f | 全通过 |
| `_test_backtest_tick_build_skip.cjs` | 39 通过 / 0 失败 | A3/A9（持仓票 `shouldSkipTickBuild=false`、谓词⇔build-null 含 held 生命周期） | 全通过 |
| `_test_mcap_bnb_domain.cjs` | 13 通过 / **1 失败** | D（D1 `peakMarketCapSinceLastBuy=8000` BNB 域、无汇率依赖）、E2/E3 键集；D 段其余节；F1/F2/F4 源码锁 | 唯一红 = **F3**（源码正则要求 `peakMarketCapSinceLastBuy` 乘式恰 1 处，实测 `pos.highestPriceSinceBuyBnb * state.totalSupply` 共 **3 行**：L2759 T4f `mcap40TokenAgeSec` 写入条件、L9144 `peakMarketCapSinceLastBuy`、L9167 `mcapPeakBnb`）；行为全通过 |
| `_test_fourmeme_fa_factors.cjs` | 42 通过 / 0 失败 | 第 1 段基线零 diff（含 setBuyState/clearBuyState 生命周期、持仓键；`git show 7cbbdee` 基线文件）、`scenarioPeakProfit`（peakProfitPct 200/running/清仓后新仓/getHolderFactors） | 全通过；Rust fixture/重放不得依赖 `git show`（同 T4b 结论） |
| `_test_live_restore_point_type.cjs` | 5 通过 / 0 失败 | B（`setBuyState`、`markBoughtByPointType(TOK, anchor.pointType || null)` 的 null no-op、恢复回填） | 全通过 |
| `_test_graduation_sell_and_anchor.cjs` | 47 通过 / 0 失败 | **不属 T4f**（不调用 T4f FA 方法、不以 FA 产出 T4f 因子；仅 stub 字面量出现 `profitPercent/holdDuration` 作引擎输入 + T4a 毕业键）；plan 列 T4f 锚点有误 | 全通过；不计本片验收 |
| `_test_peak_mcap_factor.cjs` | 6 通过 / 0 失败 | **不属 T4f**（测 `peakMcapBnb` T4e 键 / `_relHighestPriceBnb` T4c；无 T4f 键）；plan 列 T4f 锚点有误 | 全通过；不计本片验收 |
| `_test_mm_strong_shape_lost.cjs` | 71 通过 / 0 失败 | **不属 T4f**（仅字面量因子表评估 + T4g `_noteMmShapeStrictState`/`_mmShapeStrictSecAt` 与 FA 因子发射 A/B/C/D 段）；plan 列 T4f 锚点有误 | 全通过；不计本片验收 |

补充（非 T4f 验收但依赖本片 `setBuyState` 的跨切片测试）：`_test_flex_fall_leg.cjs`、`_test_uptrend_cognition_factors.cjs`（T4c AfterEntry 用 `setBuyState` 种子）、`_test_t280g_bundle_pump_exit.cjs`（`setBuyState` + T4e 簇）、`_test_recent_ticks_scan.cjs`（`setBuyState` 种子）。本片不得破坏其 `setBuyState` 语义（尤其 `buyTime/buySignalAt/buyPriceBnb` 与 `_positions` 行为）。

---

## 11. 验收清单（T4f）

1. 36 键全部输出（完整路径 + 空态默认逐键与 §4.1/§4.2/§4.3 一致；`hasOwnProperty` 全真）；`getFactorKeys` 含 36 键；T4a+T4f 并集 74 无重叠；JS oracle 490/sha 记录在 fixture。
2. JS↔Rust 对拍（`compare.cjs`）通过：非浮点/结构/数组/Map/Set 顺序逐位；浮点 abs/rel ≤1e-9；`secSinceLastExit`/`secSinceEntrySmallSellBundle` 舍入精确值；缺失 ≠ null；`$jsNumber` 串比较（NaN/-0）。
3. §9.4 必含 fixtures 全部录制并由 Rust 通过；`fa-t4f-default-001` 覆盖空态 + latch 无仓；`fa-t4f-position-001` 覆盖 28 位置键（含无 JS 单测的 `highestHolderCountSinceLastBuy`/`holderDrawdownFromHighestSinceLastBuy`/`highestPriceSinceLastBuy`）+ mcap40 两场景 + `buyTime=0`；`fa-t4f-partial-seed-001` 覆盖 T4b/T4c/T4e 最小种子、状态快照仅已种键（Missing/Undefined 不写；显式 Null 槽 + ≥40 BNB tick 更新 `highestPriceSinceBuyBnb/highestPriceSinceBuyAt/mcap40TokenAgeSec` 并新增键；`clearFirstBlockBuyerExit` 两 present null 键）、`highestPriceSinceLastBuy=NaN`/`highestHolderCountSinceLastBuy=$jsUndefined`/`getOpenPositions` 31 键；`fa-t4f-fractional-time-001` 覆盖小数 TimeMs 不截断；`fa-t4f-prefilter-pos-001` 覆盖持仓豁免；`fa-t4f-early-slam-001` 含无仓 hit 真值与 null-bn `$jsThrow`；`fa-t4f-errors-001` 含 `setBuyState(null)` `$jsThrow`；`fa-t4f-hardexit-*`/`esb`/`burst`/`premise` 覆盖全部硬出口 API 分支。
4. §10 表格行为段全部重放通过；基线红（I1、D2/E2/E3/F1、F3）明确记录为非本片；源码锁改 Rust 结构断言；`_test_peak_mcap_factor`/`_test_graduation_sell_and_anchor`/`_test_mm_strong_shape_lost` 不纳入本片行为验收。
5. `cargo test --manifest-path rust/Cargo.toml -p richer-fa` 零警告（与 T4a/T4b/T4c 统一）；无 DB/无网络/无系统时钟读取（所有 now 显式传入）；`get_open_positions`/`get_holder_factors` 时钟注入确定；`FaError::JsTypeError` 的 `name()/message()` 与 fixture `$jsThrow` 逐字一致。
6. T4f 写点顺序（§6）在 Rust `process_tick.rs`/`wallet.rs`/`factor_map.rs` 逐槽核对：**`_nbCumBnb`（Step 9）在局部量后、T4e Step 10（L2500 `_noteSameBlockEqBnbPair`）与 T4b Step 11（L2505 `_blockGapRing`）之前，早于 Step 12 implied/funds/offers（L2517–2522；`lastImpliedBnbUsd` L2519、`lastFundsBnb` L2521、`lastOffers` L2522）与钱包/价格段**；持仓峰/mcap40/highestHolders/pendingAny 在 accepted 块内 `_pushPriceSeriesPoint` 前；slam 直推在 priceReliable 前、defer 在 wallet agg 后 build 前；pendingRel 在 `_relHighestPriceBnb` 后、块跌幅链前；wallet 钩子 4/10/11/13 槽且 `_fbExitAt` 在 `_roundTripNoteTick` 后；`peakProfitPct` 推进在 `_buildFactorMap` `positionFactors` 前。
7. `_positions/_slamRing/_pendingBuyFire/_entryPremise/_bcRing/_bcArm` 状态编码与 JS `getTokenState` 嵌套 encode 逐字段一致：`_positions` 全键/部分种子只输出已种键（§3.3.1），`_bcRing` None=`$jsUndefined`/Some=array，`_bcArm` `Option<Option<BurstArmState>>` 三态（`$jsUndefined`/null/object）且 ownWallets 保序 `$jsSet`；`encode_state_field`/`patch_state_field`/`is_allowed_state_field` 白名单扩充可重放；不静默截断 TimeMs。
8. 停用/跨切片：不触 T4b/T4c/T4d/T4e/T4g/T4h 语义；不修改策略包/注册表/JS/Rust 其他切片代码。跨文档同步另行执行（T4e r2 `e289fb0a` 已同步 reader/helper/TimeMs；plan/ledger/test-matrix 锚点待并行更新；见 §12 Q8）。

---

## 12. 裁定与 OPEN-QUESTIONS（Lead 裁定项已写入正文并闭合；余下真正未决）

### 12.1 Lead 已裁定并闭合

| 编号 | 裁定结论（已写入正文） | 落点 |
|---|---|---|
| Q1 | 跨切片所有权闭合：`_entrySmallSellBundleFactors` reader 仅 T4f（`_trackEntrySmallSellBundle` writer 归 T4e）；`_roundTripNoteTick` 属 T4e，写 T4f pos 字段经 T4f helper `note_post_fill_rt_wave` 或逐字同式（单字段源、不得双份）；钱包段 4 钩子归 T4f；`tokenAgeAtMcap40Sec` 写点归 T4f；`rtApproxEq/rtAmountKey` 唯一 owner=T4e（T4f 调用同一实现） | §1.2/§1.3/§1.4 #1–4/#14、§5.10、§9.3 |
| Q2 | `getSlamNoCoverExit` 严格复刻 JS：null-bn 首条处理后事件 `Result<Option<SlamHit>, FaError>` 返回 `FaError::JsTypeError { message: "Cannot read properties of null (reading 'sellBnb')" }`（`name()="TypeError"`；fixture `expectId`+`$jsThrow`，**非 jsOnly**；正常 `processTick(block_number:null)` 可达）；无持仓 `entryMs=null` 仍返回同一 hit（不改为 null，fixture 真值） | §1.4 #13、§5.7、§7.13、§9.4 `early-slam` |
| Q4 | 非法/TypeError quirk：能确定性复刻的严格复刻（`markBuyFire(NaN/Infinity)`、有 state 的 `setBuyState(null/undefined)` `$jsThrow`、`getPostFillRtWaveStats` null/NaN/Inf、`markEntryActivity` NaN/Inf no-op、`markLastExitKind/confirmEntryPremise atMs` NaN/Inf、null-bn slam）；仅 typed API 不可表达的合成输入标 jsOnly 并逐项理由（非 bool 字符串→typed bool、非对象 setBuyState/非字符串 token、字符串数字 tick 坐标、`getPostFillRtWaveStats` 字符串 nowMs）；无 state 的 `setBuyState(null)` 不抛（正常 return） | §5.3、§5.7、§7.25、§9.4、§11 |
| Q7 | `_noteSlamEvent` bn/li：null/缺失正常路径存 `Option<i64>(None)`；字符串数字/空串 `Number()` 强转合成输入 jsOnly（typed 整数；原因：`FaTick.block_number/log_index` 为 `Option<i64>`；时间字段 `timestamp`/`vt` 则统一 `TimeMs`）；null-bn 错误走 Q2 `FaError::JsTypeError` 逐字文案 | §5.7、§7.14/§7.25 |

### 12.2 已定方向（按本 spec 落实，不再留替代方案）

| 编号 | 结论 | 落点 |
|---|---|---|
| Q5 | `_bcRing: Option<Vec<BcRingEntry>>`（None=undefined，Some=array）；`_bcArm: Option<Option<BurstArmState>>`（None=undefined，Some(None)=null，Some(Some(v))=object）；FA ownWallets 用保序 `IndexSet<String>` 编码 `$jsSet` 插入序，调 `richer_core::fa_pure_monitors::BurstArm.own_wallets: Option<HashSet<String>>` 时转换；**删除「fixture 状态快照只单元素/排序」替代方案** | §3.2、§9.1、§9.2.6 |
| Q6 | `get_factor_keys` 为探针构建（`TokenState::new`+`build_factor_map_inner`+`merge_gradual_keys`），当前 61 因仅实现 T4a；**硬编码 61 在 T4a fixture harness L444–460，必须参数化移除**；T4f 独立验收期望 T4a+T4f∪GRADUAL=97（若 T4b 已落=179；T4i=490）；fixture 记录 JS 490+sha；已修正事实 | §9.1、§9.2.1、§9.2.6、§11 #5 |

### 12.3 余下 OPEN-QUESTIONS（真正未决）

| 编号 | 未决点 | 现状 / 证据 | 建议 |
|---|---|---|---|
| Q3 | 时钟 API 形状：`getOpenPositions` JS 无 now 参数（每项 `Date.now()`）、`getSlamNoCoverExit(nowMs)` 未用 nowMs | §2.2；T4a 原则「Rust 一律显式 now，禁止库内取系统钟」 | 建议 `get_open_positions(token, now_ms: TimeMs)` 显式传；`get_slam_no_cover_exit(token, _now_ms: TimeMs)` 保留未用形参；fixture 用 `clock.nowMs` 固定 JS `Date.now()`，记录在 fixture header。待确认签名 |
| Q8 | 测试锚清单与跨文档同步 | §1.4 #11 / §10：plan 的 `_test_peak_mcap_factor`、`_test_graduation_sell_and_anchor`、`_test_mm_strong_shape_lost` 不属本片（已实测）；补入 8 个漏列锚；T4e spec 已提交 r2 `e289fb0a`（reader/tracker、roundTrip helper、TimeMs 已同步，跨切片最终签收以 T4e r2 为准）；仅剩 plan/ledger/test-matrix 锚点待并行更新（本任务只改 T4f spec，不动其它文件） | 本 spec 已按实测修订；待并行更新 plan/ledger/test-matrix |

---

## 13. 关联文件（绝对路径）

- JS 目标：`/Users/nobody1/Desktop/Codes/richer-js/src/services/FourMemeFactorAggregator.js`
- 依赖纯模块：`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/core/burst-cooldown-exit.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/entry-small-sell-bundle-exit.js`、`/Users/nobody1/Desktop/Codes/richer-js/src/market-analysis/sell-point-type-router.js`（只取 `SELL_CAP_LINES.megaCapBnb`；T4f 不依赖 `aggregator-routers.js`/无 router 因子）
- 上游 spec：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`、`M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`、`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-core/fa-pure-monitors.md`、`fa-shared-constants.md`、`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/gates/qa-m1-spec-review-T4b.md`
- 引擎消费者：`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/core/AbstractTradingEngine.js`（`_premiseArmAtFill` 3080–3095、`_premiseObserve` 3150–3195、`_premiseConfirmGate` 3240–3285、`_firstBlockExitHit` 3300+、`_noBuyExitHit` 3340+、`_postFillWashExitHit` 3408+、`_postFillRtWaveExitHit` 3452+、`_slamNoCoverExitHit` 3379+）、`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/implementations/FourMemeWssTradingEngine.js`（setBuyState/mark*/arm 等）、`/Users/nobody1/Desktop/Codes/richer-js/src/trading-engine/implementations/BacktestEngine.js`
- 测试锚（均在 `/Users/nobody1/Desktop/Codes/richer-js/test/`）：`_test_entry_premise.cjs`、`_test_entry_activity_latch.cjs`、`_test_entry_market_cap.cjs`、`_test_corrective_reentry.cjs`、`_test_bought_by_point_type.cjs`、`_test_first_block_exit.cjs`、`_test_post_fill_wash_exit.cjs`、`_test_post_fill_rt_wave_exit.cjs`、`_test_early_slam_exit.cjs`、`_test_mm_no_buy_exit.cjs`、`_test_burst_cooldown_exit.cjs`、`_test_prebuy_peak_backfill.cjs`、`_test_sec_since_peak.cjs`、`_test_mcap_arc_exit.cjs`、`_test_mega_cap_first_reach.cjs`、`_test_entry_small_sell_bundle_exit.cjs`、`_test_since_entry_factors.cjs`、`_test_since_entry_bundle_wave.cjs`、`_test_high_profit_no_backing_exit.cjs`、`_test_weak_zhuang_system.cjs`、`_test_fa_prefilter.cjs`、`_test_live_prefilter_parity.cjs`、`_test_backtest_tick_build_skip.cjs`、`_test_mcap_bnb_domain.cjs`、`_test_fourmeme_fa_factors.cjs`、`_test_live_restore_point_type.cjs`
- Rust 现状（供实现替换/扩展）：`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-fa/src/{state.rs,encode.rs,process_tick.rs,wallet.rs,factor_map.rs,lifecycle.rs,types.rs,lib.rs}`、`/Users/nobody1/Desktop/Codes/richer-js/rust/crates/richer-core/src/{fa_pure_monitors.rs,fa_shared_constants.rs}`；编码 API `richer_fa::encode::{encode_state_field,patch_state_field,is_allowed_state_field}`；`lifecycle.rs::get_factor_keys` 为探针构建（`TokenState::new`+`build_factor_map_inner`+`merge_gradual_keys`，当前 61=T4a 38+GRADUAL 23，非硬编码）；T4a harness 硬编码 61 在 `scripts/rust-parity/fa-t4a-fixture-harness.cjs:444–460`（须参数化）。
- 相关文档（只读参考，本任务不改）：`docs/rust-migration/specs/richer-fa/factor-aggregator-plan.md`、`M1-T4a-spec.md`、`M1-T4b-spec.md`、`M1-T4c-spec.md`、`M1-T4d-spec.md`、`M1-T4e-spec.md`、`M1-T4g-spec.md`、`docs/rust-migration/specs/richer-core/{fa-pure-monitors.md,fa-shared-constants.md}`、`docs/rust-migration/gates/qa-m1-spec-review-T4f.md`。
- 对拍 harness：`/Users/nobody1/Desktop/Codes/richer-js/scripts/rust-parity/fa-t4a-fixture-harness.cjs`、`record-fa-t4a-fixtures.cjs`、`core-fixture-codec.cjs`、`compare.cjs`
- 矩阵/台账：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/pointtype-arm-matrix.json`、`ledger.json`、`test-matrix.json`、`fixture-index.json`
