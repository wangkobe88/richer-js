# QA 预审报告：M1-T4e（richer-fa 81 键：bundle/launch/首块/块表/当前块/entrySmallSell）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`；已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/entry-small-sell-bundle-exit.js src/market-analysis/launch-price.js` 为空
- 当前工作区 HEAD：`b0ccbfe6`（工作区有并行会话 Rust/docs 未提交改动，未改 JS 语义基线文件）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4e-spec.md`（1780 行；文件 sha256 = `562de91f10f22ce0591d045178cd631c4514d4b68b843b5150de9e32c0a3a87b`；键清单 sha256 = `c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72`）
- 上游参照：`factor-aggregator-plan.md`（§4.F4 / §5.2 / §6）、`M1-T4a/T4b/T4c/T4d/T4f-spec.md`、`qa-m1-spec-review-T4b.md`、`qa-m1-core-leaves-verification.md`
- 方法：逐节对照 JS 源码与实测行为；独立运行 Node 零 DB/零网络探针、边界反例、跨路径 direct/ordered/reverse defer 对拍；重放 §10 列出的全部 JS 单测并额外检索漏列测试；只新建本报告，未改 spec/代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4e-spec.md` | **NEEDS-FIX** | 81 键清单/sha/空态默认值/公式主体/§8 数值例/§10 已列测试全部独立复核一致；但**未落实 Lead 先行裁定的跨切片所有权**（`_evenBuyBuckets` 写点、`_sweepBlockStats`/`maxBlockBuyCircPct` helper、`_entrySmallSellBundleFactors` reader、`_roundTripNoteTick` pos 字段契约）、**亚秒时间仍留作未决 Q3 且给出仅整数回退**、**`bundleCluster*` 无序 defer 跨路径等价分类错误（有最小反例）**、**fixture 81 键投影规则与 neededKeys/子集路径自相矛盾**、**测试锚漏列/事实错误**及一处数值说明错误。 |

> **实测要点**：plan §5.2 / spec §1.1 / JS `getFactorKeys()` / `pointtype-arm-matrix.json` 的 81 键完全一致，sha `c70a58e1…aed72`；9 切片两两无交集且并集 490；空态 81 键 = 38 个 0 + 42 个 null + `bundledEffBuyers300=1`，与 §2.3/§7.8 逐键相等；P0–P23 全部实跑输出与 §8 实测表逐字一致；§10 已列测试逐项重放与 spec 标注的 pass/fail 一致。**问题集中在跨切片裁决未回写、时间类型、无序 defer 分类、fixture 投影/漏测锚与少量文档数值。**

---

## 0. 本次实测与探针记录（可复现）

### 0.1 键集、sha、矩阵与默认值

| 探针 | 实测结果 | 对照 spec |
|---|---|---|
| plan §5.2 `M1-T4e（81）` 解析 | 81 键、去重 81、顺序与 spec §1.1 完全一致；sha256 = `c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72` | §1.1 一致 |
| 9 切片并集 | T4a 38 / T4b 82 / T4c 80 / T4d 75 / T4e 81 / T4f 36 / T4g 31 / T4h 67（T4i 未列于 plan 同段），并集 490、去重 490、两两零交集 | §1.1 前置声明一致 |
| `new FourMemeFactorAggregator({}).getFactorKeys()` | `Set` 490 键，sha256 = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`；T4e 81 键 0 缺失 | §1.1 一致 |
| `pointtype-arm-matrix.json.factorKeys.keys` | 490 键；T4e 81 键 0 缺失 | §1.1 一致 |
| 空态 `registerToken(createdAtMs=T0,totalSupply=1e9)` → `buildFactorMap(T0+60000)` | 81 键全部 `hasOwnProperty`；38 个 `0`、42 个 `null`、唯一其它 `bundledEffBuyers300=1`；0/1 之外无 NaN/undefined | §2.3/§8.1 一致（两个集合逐键相同） |
| §7.8 表格解析 | 81 行、编号 1–81 与 §1.1 顺序逐键相同；各行默认类型/默认值与空态实测一致 | 一致 |
| `_SUBSET_FAST_KEY_LIST` ∩ T4e / `_TRIGGER_CHEAP_KEY_LIST` ∩ T4e / `_ORGANIC_SHAPE_DEPENDENCY_KEYS` ∩ T4e | 32 / 21 / 4 键，逐键与 §4.3 列出的清单相同 | 一致 |
| JS `_createEmptyState` 对 §3.1 67 个 T4e 字段逐一检查 | 67 字段全部存在；初值/惰性 null/undefined（`_rtArrivalSeq`）/Map/Set/0 与 §3.1 一致；`_bundleEvents`/`_blockBuyAgg`/`_blockBuyWalletsAll`/`_blockBuyBnbAll`/`_blockFirstTsAll`/`_blockTickCountAll`/`_walletFirstBuyTs`/`_launch*`/`_buyAmountsAll`/`_rt*`/`_sbEq*`/`_evenBuyBuckets` 均空容器 | 一致 |
| §4.2 硬编码常量 | 全部数值与 JS 源逐项相同（1e-9/10/1e-6/16/3/5/10000/4/0.1/3000/8/0.01/5/0.2/256/64/6/0.08/5/0.2/0.01/0.5/0.5/0.8/32/5000/2000/5）；entry 文件 10/0.015/0.15/0.2 与 5/0.055/0.8 一致 | 一致 |
| §4.1 factorParams | `bundleWinMs=10000 / bundlePumpMinWallets=5 / launchBundleWinMs=90000 / holderDustBnb=0.015 / earlyUniformDustBnb=0.01 / slowDevAvgWinMs=300000` 与 `config.rs` 现有字段/默认值一致 | 一致 |

### 0.2 §8 探针 P0–P23 独立运行

从 spec §8.18/§8.19 原样提取脚本到临时文件（仅改 require 绝对路径）执行，输出与 spec 打印结果**逐项一致**：

- P0：`81 c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72`
- P1：`{"present":81,"z":38,"nul":42,"eff":1,"launch":0,"bundle2":null,"cur":null,"gap":null}`
- P2 bundle：size2 / share83.3 / ratio`1.4999999999999998` / evenGap1 / sameTrader50 / maxBlockBuyCircPct66.7 / hold66.7 / top2 100 / top3 100 / even* 0
- P3 even：100/3/1/size1/share33.3
- P4 launch：15 键值全对（size5/share60/eqW5/eqBnb0.15/big0/f0 5/wave10/waves2/dom100/waveMin5/waveMax0.15/waveMaxWallet0.03/firstSecond0.25/post0）
- P5 launch defer：`chain={5,5,8,7}`；`lateFirst={0,0,0,0}`；`reverse={0,0,0,0}`
- P6 cur/prev/peak：`0.3/20/0/0/0.3/12/25/0/0`
- P7 liq/single：`med 0.75 / cv 0.577 / single 1.45 / density null / bundle2 0 / max 0.8 / top2 1.3 / prevSell 100 / prevChg 0 / streak 1 / curTotal 0.1`
- P8 sbEq/rt：`2/50/0/25/1`；P9：`100/100/2/sellShare0`
- P10 entrySmall：`{fresh10:1,prior3:0,loose5:1,medfail:0,empty:null}`（注：§8.10 解释文字 `loose5` 有 `noPriorAll=1` 笔误，见 B6）
- P11：`0 8`；P12 firstBlock：early/late 六键全对（含 rise 122.41、share 0.4285714285714286、amountShare 42.86）
- P13 firstBigBuy：12 键全对（05:7/4/0.714/4/3/1.75；08:6/3/0.5/2/4/1.05）
- P14 bundledAvg：`0.0668 3`；P15 gap：`37.5 35.29 [5×11,1×6]`
- P16 neededKeys['age']：`69 present / 12 absent`，eff=1/cur=null/maxSingle=0
- P17 T172：`1.1176 0 0`；P18 eq：`direct8/chain8/shuffle1/reverse1`；P19 sbEq order：`normal1/buyFirst0`
- P20 rtwave：direct1 / defer0 / exactSell100；P21 streak：after101 `{50,null,1,100,0.1}`、after102 `{0,100,0,-25}`
- P22 blocknull：`evenGroups1/evenWallets3/amountsLen3/blockBuyAggSize0/launchFirstBuysSize3/curBlockTotal null`
- P23 density：`density100/bundle2 100/closed4/bundleBlocks4/microStreak2/microCount4`

### 0.3 独立边界/反例探针（非 spec 自带）

| 探针 | 实测结果 |
|---|---|
| `_trackEqualBundleBuy` blockNumber=0（8 钱包同块） | `_maxEqualBundleWallets=0`、`_pendingBundleBlock=null`（quirk 为真） |
| `_trackEqualBundleBuy` 0.0099/0.01/路由地址 | 0.0099 不入、0.01 入、路由地址跳过；后续块结算 max=1，桶仅 `0.0200:["0xc"]` |
| `_buyBlockTrack` 单笔阈值 | 同块 2×0.2：`large=false,bundle=false,two=true`；单笔 0.299：`large=false`；单笔 0.3：`large=true,bundle=true`；0.01 入表 |
| `_noteSameBlockEqBnbPair` KEEP | 块 0..20 最终 keys=`[4..20]`（17 块）；块 0..15 后新增块 100 → keys=`[100]` |
| `_launchWindowAdvance` 恰线 | `firstTickAt=T0+1000, ts=T0+6000, win=5000` → 未关窗；`ts=T0+6001` → `_launchWindowClosed=true,_launchFrozen` 非空；触发行不入窗 |
| `_launchBundleFactors` 首时点负差 quirk | 首 tick 块 100 ts+5000 后到达块 101 ts+1000（`ts−fbTs=-4000<1000`）→ `launchFirstSecondBuyBnb=0.3`（更早 ts 块也纳入） |
| `_launchBundleFactors` 等额尘线 | `earlyUniformDustBnb=0.01`：0.0099×3 → eqW=0/eqBnb=0；0.01×3 → eqW=3/eqBnb=0.03（但 `holderDustBnb=0.015` 使 sized 为空 → clusterSize=0/f0=0，符合两套尘线分离） |
| `bundleClusterSameTrader` trader 全 null | 两钱包同块 → `bundleClusterSameTrader=100`（null 同键） |
| `bundleCluster*` 无序 defer 最小反例 | **见 B3**：4 行事件（<64）即可让 direct `size0/share0` vs reverse apply `size2/share100` |
| `buildTriggerFactorMap`（32 fast keys） | 返回键集恰为请求的 32 键（`Object.keys(sub).length=32`）；与 full 32 键 `Object.is` 全等；slow `neededKeys` 同 32 键也全等 |
| `neededKeys:['blockLiquidityMedBnb']`（2 块） | `med=1, cv=0.429`（共享 `_needAny` 门 → 只请求一个时另一个也被计算并发值，见 B6/§3） |
| `_test_peak_mcap_factor` / `_test_slow_develop_factors` / `_test_mm_rhythm_factors` / `_test_mm_exact_roundtrip_arm` / `_test_first_block_exit` | 6/0、17/0、6 组全过、12 过/6 败、30/0（前两个/rhythm 为 spec §10 漏列，见 B5） |

### 0.4 JS 单测重放（§10 已列文件）

| 测试 | 实跑结果 | 备注 |
|---|---|---|
| `_test_bundle_block_density.cjs` | 8/0 rc0 | 与 spec 一致 |
| `_test_bundle_cluster_factors.cjs` | 92/0 rc0 | 一致 |
| `_test_launch_bundle_factors.cjs` | 141/0 rc0 | 一致 |
| `_test_even_cluster_factors.cjs` | 26/0 rc0 | 一致 |
| `_test_first_block_buy_supply_pct.cjs` | rc1 | 在 `tok:'100000000'` 触发 `TypeError: tokenAmount.toPrecision is not a function`；与 §1.4 #19/§10 一致（前置数值断言通过） |
| `_test_mm_first_block_pump_fade_arm.cjs` | 10 过/6 败 rc1 | 失败恰为 B1/B3/B4/B6/C1/C3；A 全过 |
| `_test_mm_first_block_small_bundle_arm.cjs` | 8 过/5 败 rc1 | A1/B1/C1/C3/D1 败；D1 为后增 `mm_small_bundle_share_high` 加入臂集 |
| `_test_mm_micro_bundle_streak.cjs` | 11/0 rc0 | 一致 |
| `_test_mm_multi_wallet_bundle_arm.cjs` | 18 过/4 败 rc1 | 败 A1/C1/C3/D1；B1–B11 全过 |
| `_test_mm_small_bundle_share_high_arm.cjs` | 16/0 rc0 | 一致 |
| `_test_mm_thin_main_blocks_arm.cjs` | 8 过/4 败 rc1 | 败 A1/B1/C1/C3；C4/C5 过 |
| `_test_mm_uniform_buy_amount.cjs` | 14/0 rc0 | 一致 |
| `_test_mm_first_big_buy_blocks_arm.cjs` | 15/0 rc0 | 一致 |
| `_test_mm_first_big_buy_stale_arm.cjs` | 10/0 rc0 | 一致 |
| `_test_mm_double_giant_block.cjs` | 14/0 rc0 | 一致 |
| `_test_mm_giant_buy_block_arm.cjs` | 17/0 rc0 | 一致 |
| `_test_mm_low_block_liquidity_arm.cjs` | 6 过/5 败 rc1 | 败 A1/B1/C1/C2/C3；D1 过 |
| `_test_mm_pure_pair_arm.cjs` | 37/0 rc0 | 一致 |
| `_test_mm_split_t409.cjs` | 47/0 rc0 | 一致 |
| `_test_sellpoint_cur_block_factors.cjs` | 23/0 rc0 | 一致 |
| `_test_round0f_cur_block_buy.cjs` | 6/0 rc0 | 一致 |
| `_test_sellpoint_round0d/e_types.cjs`、`_test_round0f_types.cjs` | 12/0、13/0、14/0 rc0 | 一致 |
| `_test_entry_small_sell_bundle_exit.cjs` | 20/0 rc0 | 一致 |
| `_test_post_fill_wash_exit.cjs` | 32/0 rc0 | 一致 |
| `_test_post_fill_rt_wave_exit.cjs` | 33/0 rc0 | 一致 |
| `_test_t280g_bundle_pump_exit.cjs` | 44/0 rc0 | 一致 |
| `_test_traded_block_prune_survival.cjs` | 9/0 rc0 | 一致 |
| `_test_launch_price_p0.cjs` | 13/0 rc0 | 一致 |
| `_test_circ_denominator_cap.cjs` | 19/0 rc0 | 一致 |
| `_test_fourmeme_fa_factors.cjs` | 42/0 rc0 | 实际内部调 `git show 7cbbdee`，与 spec 说明一致 |
| `_test_backtest_trigger_factor_subset.cjs` | 18/0 rc0 | 一致 |
| `_test_mm_tail_quiet_arm.cjs` | 8 过/5 败 rc1 | 败 A1/B1/C1/C3/D1；与 spec 一致 |
| `_test_organic_shape_memory.cjs` | 24/0 rc0 | 一致 |

### 0.5 跨路径 direct / ordered / reverse 随机对拍

- 确定性 PRNG 3 个 seed × 220 tick（买卖、12 钱包、不同块/时间/金额、尘/0 token、区块跳变、launch 窗 20s、bundledAvg 窗 20s）：
  - **direct vs ordered defer（先全部 `processTick(deferWallet:true)`，再按原序 `applyWalletTick`）**：3 个 seed 的 **81 键差异均为 0**（浮点 ≤1e-9），支持 §2.5 的 ordered ≡ direct。
  - **direct vs reverse 无序 defer**：seed 1/2/3 差异分别 16/17/17 键，主要是 `launch*`（launch 窗提前冻结，已知）与 **`bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader`**（见 B3 最小反例）；其余 81 键一致或仅浮点尾差。
- 另有独立探针：`_maxEqualBundleWallets` direct 8 / chain 8 / shuffle 1 / reverse 1（与 §8.11 P18 一致）；pos `_pwRtWaveMax` direct 1 / 先卖后买 0 且 `exactRoundTripSellSharePct=100`（与 §8.13 P20 一致）。

---

## 1. 已核对一致（无需修改的主体）

1. **81 键清单/sha/矩阵/重叠**：plan、spec §1.1、JS `getFactorKeys()`、`pointtype-arm-matrix.json` 四处一致；9 切片无交集、并集 490；T4e 81 键 ⊆ 矩阵；§7.8 81 行逐键与 §1.1 同序。
2. **空态默认值**：实测精确为 38 个 0 + 42 个 null + `bundledEffBuyers300=1`，与 §2.3/§8.1 逐键一致；`§7.8` 每行类型/默认正确。
3. **§4 常量/factorParams**：§4.1 六项 factorParams 与 JS `FACTOR_PARAM_DEFAULTS`/Rust `FactorParams` 一致；§4.2 全部硬编码常量与 JS 源逐值一致（行号基本准确）；entry 文件常量 10/0.015/0.15/0.2 与 5/0.055/0.8 一致；§4.3 键组 32/21/4 与源码一致。
4. **§5 写点顺序与条件**：价格段 step 10/23/24/29 的 JS 行与 T4a §5 步骤号完全对齐；§5.2 `_applyWalletAggregation` 的 T4e 钱包写点顺序（maxSingle→trackEntrySmallSell→firstBlockBuyerBnb→sellBlockMap→bundleBlocks→…→trackEqualBundleBuy→roundTrip→…→step18a–g）与源码逐条一致；各写点门（`!isBuy && bnbAmount>0 && blockNumber 非空`、`isBuy && blockNumber 非空`、`walletAddr && tokenAmount>0`、`blockNumber` 0/null/falsy、`launchWindowClosed` 位置）与实测一致；bundle 缺块表 throw 文案逐字一致；`applyWalletTick` no-state throw/不增 `walletDeferredApplied` 一致。
5. **§6 写点公式**：`_noteSameBlockEqBnbPair`（ln 1e-6、最小 li、每卖一次、KEEP 稀疏 17 块、反向不回补）、`_roundTripNoteTick`（钱包级望远镜计数、toPrecision(10) 桶、tin+ticker 更新、`sellsMayChange` 差分、own/cross 计算、pos wave `vt`/elapsed/块序排除/乱序不补记）、`_buyBlockTrack` 家族（块闭合、ring 32、large 单笔 0.3、差量 apply）、`_bundleTrackBlock/_bundleEvalBlock`（256 裁剪、max 闭合、countingSince、64 簇、minGap）、`_trackEqualBundleBuy`（block 0 falsy、dust 0.01、路由排除、toFixed(4) 桶、最后块不结算）、`_trackSmallBundle5Block`（>=5 且 avg<0.2、跨线/掉线/补钱包）、`_trackEntrySmallSellBundle`（最小块号/最小 ts/perW/qualCount/candidate/prune 30s/120s/64）、`_updateCurBlockTick/_Reliable`（rollover、carry-forward、舍入后 streak、迟到旧块忽略、同块后到可靠价胜）、launch 写点（`_launchWindowAdvance` 先于行写、closed 门、`_launchBuyBnb` 无 wallet 门、`_launchBlkFirstTs` 全 tick、`_walletFirstBuyTs/_bundleEvents` 不受 closed 门）、`_pruneBundleEvents` 公式，均与 JS 源逐行核对一致。
6. **§7 读点公式**：`_bundleClusterFactors`（perWallet 最早、block tie-break、share 分母 `_activityEvents` 无上界、raw ratio、evenGap size2→1、sameTrader null 同键、maxBlockBuyCircPct 公式、top1/2/3 槽零和 quirk 与 null 守卫、evenUnion 并集去重、out 字段、返回顺序）、`_bundledAvgTradeFactors`（0.001 硬线、2% 贪心合并、effBuyers 下限 1）、`_launchBundleFactors`（冻结短路、dust 两套线、T172 round4/0.19、等额链 <1e-5、两波首二块、firstSecond `<1000` 无下界、5000 帽/Map 保序）、`_firstBigBuySinceFactors`（0.5/0.8 最小块号锚、链过滤、tps 用两位 ageSec、负数 buySince、NULL/缺 ts 语义）、cur/prev/peak/singleSeller/blockLiquidity/blockGap/sbEq/roundtrip/entryBundle/bundledAvg/micro/buyAmountCore 读点全部与 JS 源一致；§7.9.1/§7.9.2/§7.9.3 的完整路径与 neededKeys 占位/子集语义基本准确（blockLiquidity 逐键措辞见 R/B6）。
7. **§8 数值例**：P0–P23 全部实测输出与 spec 打印一致；§8.2–§8.17 的行文解释数值（除 §8.10 `noPriorAll=1` 笔误）均与实测相符；§1.4 #1–#26 自报偏差逐条实跑/源码核对为真（含 block 0、单笔 large、T172、负差 firstSecond、dump 非 bool、streak 舍入、toPrecision(10) 形状、字符串 tokenAmount TypeError）。
8. **§10 测试锚（已列部分）**：表内每项的通过/失败数、基线红项与原因均与重放一致；`_test_fourmeme_fa_factors` 的 `git show 7cbbdee` 依赖说明真实；§11.3 验收项主体合理；§9 停用依赖（无 narrative/gmgn/cheat/SharedFaState 名单）经源码核对成立。
9. **跨切片其余接口**：`_firstBlockBuyerBnb` T4f 写/T4e 读、`_slowDevBuyRing` T4d 写/T4e 读、`_blockGapRing` T4b 写/T4e 读、`_relHighestPriceBnb` T4c 写/T4e 读、`_maxEqualBundleWallets` T4e 写/T4f 清零读、`_bundleCountingSince` T4f 写/T4e 读、`_positions` T4f API 均与 T4d/T4f spec 现状一致（除 B1 所列）。

---

## 2. Blocking 缺口（须修订后再派 rust-dev / 录制 fixture）

### B1. Lead 先行裁定的跨切片所有权未落实（spec 仍按旧“提议/待签”书写，且多处与裁定相反）

Lead 裁定（本轮必须核对并回写）：
1. `maxBlockBuyCircPct` 键归 **T4d**；`_sweepBlockStats` 共享纯 helper 由 **T4d** 提供，T4e 调用同 helper，**禁止双公式**。
2. `_entrySmallSellBundleFactors` **reader 归 T4f**；tracker `_trackEntrySmallSellBundle` 归 **T4e**。
3. `_evenBuyBuckets` 写点归 **T4d 钱包段**（JS L4260 附近），**T4e 只读用于因子**；`_roundTripNoteTick` 属 **T4e**，写 T4f pos 字段通过 **T4f helper/同式**，不得另建。
4. 亚秒时间见 B2；launch defer 乱序见 B3（spec 主体符合，但 Q2 另有错误）。

#### B1-a `_sweepBlockStats` / `maxBlockBuyCircPct` 归属与公式所有权不符

- **spec 位置**：`§1.2 L113`（`_sweepBlockStats` 列入本片纯函数）；`§1.3 L142`（「`_sweepBlockStats` 按 plan F4 由 T4e 提供纯函数」「T4d 调用 T4e helper 或同式（需 Lead 签）」）；`L143`（「T4e 按 JS 原样实现整 helper（含第 12 值）」「T4d 调 T4e helper」）；`§1.4 L160`（「本 spec：T4e helper 返回整 12 值」）；`§7.1 L913` 标题及 `L938`（step 10 内联 `maxBlockBuyCircPct` 公式）；`§13 Q1 L1746`（建议「T4e 实现 `_bundleClusterFactors`（返回 12 值）… `_sweepBlockStats` 纯 helper」）；`§13 Q4 L1749`（「T4d 若独立实现必须调同 helper / 同式」）。
- **JS 事实**：`_sweepBlockStats` 在 JS L533–563 是独立纯函数，供 T4d 两键 `maxBlockBuyWallets/postSweepMedBlockBuyBnb` 使用；T4e 81 键没有任何键调用它；`maxBlockBuyCircPct` 在 `_bundleClusterFactors` L8319–8326 仅使用 `_maxBuyBlockWallets`/`_walletNetTokens`/`circDen` 公式，且在 `_buildFactorMap` L10089–10098 与子集 L9595–9604 另有内联同式快路径（正是 Lead 要禁止的双公式点）。
- **正确期望**：T4d 提供 `sweep_block_stats` 与 `max_block_buy_circ_pct` 两个共享纯 helper（T4d spec L64/L691/L719/Q13 已如此提议）；T4e 仅写 `_blockBuyWalletsAll/_blockBuyBnbAll/_maxBuyBlockWallets` 并在 `_bundleClusterFactors`（若为 JS 12 值形状保留该字段）调用 T4d `max_block_buy_circ_pct` helper，或 T4e helper 只产 11 键、由 T4i/T4d 组装；**T4e 不得实现/复制 `_sweepBlockStats` 或 `maxBlockBuyCircPct` 公式**。需同步修改 §1.2/§1.3/§1.4/§7.1/§11.1/§13 Q1/Q4；T4d spec L243/L350 仍写 `_evenBuyBuckets` 归 T4e，也需同步修订。

#### B1-b `_entrySmallSellBundleFactors` reader 仍写成 T4e 可共享/可选实现

- **spec 位置**：`§1.3 L145`（「建议 T4f 实现或调用 T4e 共享 helper，Lead 签」）；`§1.4 L161`（「Lead 可裁定共享」）；`§6.7.3 L774`（完整 read helper 公式，虽标 T4f 两键）；`§11.1 L1638`（`entry_small_sell.rs # _trackEntrySmallSellBundle (+ 状态), _entrySmallSellBundleFactors 可选共享 helper`）；`§12.2 L1709`（harness 可选 op `callEntrySmallSellBundleFactors（T4f 联测）`）；`§12.3 L1726`（「若有 T4f helper：…联测」）；`§13 Q1 L1746`（「或 T4e 提供共享 helper」）。
- **正确期望**：Lead 已裁定 **T4f 独占 reader `_entrySmallSellBundleFactors` 与两键 `secSinceEntrySmallSellBundle/entrySmallSellBundleWallets`**；T4e 只实现 `_trackEntrySmallSellBundle`（写 `_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_entrySmallSellBundlePruneAt/_walletFirstBuyBlock`）与 81 键中的 `curBlockSellBundleDump`。§6.7.3 只能作为「跨切片参考公式（T4f §5.9 同文，不属 T4e 交付面）」保留；删除 `§11.1` 的共享 helper、把 `§12.2` op 归 T4f harness / 标注 T4f 联测、§13 Q1 去掉「T4e 提供共享 helper」；T4f spec L159 明确要求「T4e spec 须删除对 reader 的实现声明」。

#### B1-c `_evenBuyBuckets` 写点归属与裁定相反（spec 多处写 T4e 写）

- **spec 位置**：`§1.2 L118`（T4e 钱包段写点含 `_evenBuyBuckets`）；`§1.3 L153`（「**本片写**」「提议 Lead 判 T4e 写、T4d 不重写」）；`§1.4 L163`（「建议 T4e 写，T4d 不写」）；`§1.4 L171`（block=null 写入门行为）；`§3.1 L318`（写点「钱包段 L4258–4265」）；`§5.2 L546`（步 18c 在 T4e 钱包写点内）；`§5.3` 文案涉及；`§6.10.8 L880–883`；`§7.8 #30 L1162`（「写 `_evenBuyBuckets`（T4e）」）；`§11.2 L1652`；`§13 Q1 L1746`；`§12.3 fa-t4e-bundle-001`（用真实 ticks 测 even 并集/清仓/尘门）。
- **JS 事实**：`_evenBuyBuckets` 写点在 `_applyWalletAggregation` L4258–4265（`if (walletAddr && bnbAmount >= fp.earlyUniformDustBnb) { _ek = ...; _evenBuyBuckets.get(_ek).add(walletAddr); ... }`），读点仅 `_bundleClusterFactors` L~8380（T4e 11 键中的 evenCluster*）。
- **正确期望**：按 Lead 裁定，**T4d 钱包段写 `_evenBuyBuckets`**，T4e 仅读 `_evenBuyBuckets` 产 `evenClusterHoldCircPct/evenClusterWallets/evenClusterGroups`；T4e 写点清单（§1.2/§3.1/§5.2/§6.10/§7.8/§11）删去写入；T4e 独立 fixture（`fa-t4e-bundle-001`/`fa-t4e-misc-001` 的 even 段）改为 `patchTokenState` 种 `_evenBuyBuckets` 或声明依赖 T4d 写点集成（Lead 已裁定写点归 T4d，故独立验收应可 patch 状态）；T4d spec L243/L350/L54 及 T4a spec/plan 对 `_evenBuyBuckets` 的归属也须同步改为 T4d 写、T4e 读。

#### B1-d `_roundTripNoteTick` 的 T4f pos 字段契约未写 T4f helper/同式，且类型与 T4f spec 冲突

- **spec 位置**：`§1.3 L147`（「T4e `_roundTripNoteTick` 写 pos `_pwRtWaveGroups/_pwRtWaveMax`」「T4f PositionState 必须含这 3 字段」）；`§6.2 L636–657` 内联实现；`§3.4 L405`（`_pwRtWaveGroups: IndexMap<String, i64>`、`_pwRtWaveMax: i64`）；`§11.1 L1638`（`roundtrip.rs` 含 pos 写）；全篇无 `note_post_fill_rt_wave`。
- **T4f 事实**：T4f spec §1.4 #3 / §5.10 / §11 明确要求 T4e 在 `same>0` 分支调用 T4f `note_post_fill_rt_wave(...)` 或同位置逐字同式，不得另建字段；T4f spec §3.3 的 `_pwRtWaveGroups` 是 `IndexMap<String, f64>`、`_pwRtWaveMax` 是 `f64`（当前 T4e spec 写成 i64）。
- **正确期望**：T4e 拥有 `_roundTripNoteTick`；对 pos 字段只在 T4f 定义的 `PositionState`/`PositionSeed` 上写 `_pwRtWaveGroups`/`_pwRtWaveMax`（f64，key `blk|blk`，elapsed `[0,10000]`，`_evTs=vt??timestamp`），调用 T4f helper `note_post_fill_rt_wave` 或同一源码位置逐字同式；不另建 pos/字段类型；同步 `§1.3 L147`/`§6.2`/`§3.4 L405`/`§11.1`/`§13 Q1`。当前工作区 Rust `types.rs::PositionSeed` 还是 `buy_time: Option<i64>` + 原始 fields，T4e 实施前需与 T4f 统一（f64/TimeMs + 字段解码）。

### B2. 亚秒时间仍为 OPEN-QUESTION Q3，并保留“只喂整数 ms / 截断”违背 Lead 裁定

- **spec 位置**：`§2.1 L196`（`timestamp` → `Option<i64>`，「亚秒阻塞见 §13 Q3」）；`§2.4 L241`（「T4a 已定 Rust API `now_ms: i64`」「**OPEN-QUESTION §13 Q3**：建议…用 f64 或显式明确夹具只喂整数」「当前 spec 数值例全为整数 ms」）；`§3.1 L338`（`_bundle_counting_since` `Option<f64>`「建议」）；`§3.4 L397`（「建议；见 §13 Q3」）；`L402`（`timestamp` 目前 `Option<i64>`；「若最终决定保留 i64…」）；`§12.3 L1735`（`fa-t4e-vt-fractional-001（视 §13 Q3 裁定）`，conditional）；`§13 Q3 L1748`（「若坚持 i64，须记录截断/不支持，fixture 只用整数 ms；需 Lead 定 API 签名」）。
- **Lead 裁定**：JS `fireTs/buyTime/vt` 可为小数，Rust 对应使用 **f64/TimeMs（不因 i64 丢小数）**；**fixture 覆盖整数与小数**。Lead 已定，不再是 open question。
- **当前 Rust 现状验证**：`rust/crates/richer-fa/src/types.rs:309` `FaTick.timestamp: Option<i64>`、`state.rs:83` `_bundle_counting_since: Option<i64>`、`types.rs` `PositionSeed.buy_time: Option<i64>`、`factor_map.rs:38` `build_factor_map_inner(..., now_ms: i64)`、`activity.rs`/`momentum.rs`/`state.rs` 多处 `now_ms: i64`；确实存在静默截断风险。
- **正确期望**：
  1. 明确统一 `TimeMs`（f64）用于 `buildFactorMap` 的 `now`、`_buildFactorMap`、`tick.vt`、`_evTs`、`pos.buyTime`/`pos.buySignalAt`、`_bundleCountingSince`、`_pwRtWave` elapsed、`_entrySmallSellBundleFactors` 的 `now/anchor` 等；若 `tick.timestamp` 仍保留 i64，必须证明其与 `fireTs` 分离且 `_evTs(vt)`/`now` 全部 f64；不得把“fixture 只喂整数”当默认方案。建议把 `timestamp` 及使用它的 `_bundleEvents.ts`/`_blockBuyAgg.t`/`_blockFirstTsAll`/`_launchBlkFirstTs`/`_walletFirstBuyTs`/`_entrySmallSellBlocks.ts`/`_blkCur.lastTs` 全部建模为 `TimeMs` 或保证无小数丢精度，并同步 T4a/T4b/T4c/T4f/T4i 的 `now/timestamp` 签名（否则 T4e 内部 f64 也会被上游 API 截断）。
  2. `fa-t4e-vt-fractional-001` 改为**必含**（非“视裁定”），且至少覆盖：`now`/`fireTs` 小数对 `_bundleClusterFactors` cutoff、`_bundledAvgTradeFactors` cutoff、`_firstBigBuySinceFactors` age/tps、`firstBlockBuyShare` 窗口边界、`_entrySmallSellBundleFactors`（T4f）窗口；`vt` 与 `buyTime` 小数对 `_pwRtWave elapsed` 边界 `[0,10000]`；`_bundleCountingSince` 小数与整数 `firstTs` 比较；整数 ms 对照。`fa-t4e-default/launch/curblock/firstbigbuy` 也各加一例小数 `buyTime/now/vt`。
  3. 修订 §2.4/§3.4/§12.3/§13 Q3；不得以“若保留 i64 记 jsOnly”关闭此门。

### B3. `bundleCluster*` 无序 defer 跨路径分类错误（有最小反例，非浮点/非 64 裁剪）

- **spec 位置**：`§2.5 L256`（`bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader/...` 的 A≡C 列写「**基本是**（`_bundleEvents` 每钱包最早行 min 语义；`_activityEvents`/Map 顺序仅浮点尾差；`_bundleEvents` 64 条裁剪按到达序可丢不同事件）」）；`§13 Q2 L1747`（建议把 `fa-t4e-orders-001` 收敛断言限定为 `bundle*`/`_buyBlocks`/`bundleCluster*`/…）；`§12.3 L1729`（`fa-t4e-defer-order-001` 要求 unordered 断言 §2.5「是」类键收敛）；`§8.17` 清单无此 quirk。
- **JS 源码事实**：`_applyWalletAggregation` L4297–4307 在 `_walletFirstBuyTs` 首次或更早时 `_bundleEvents.push({ts,...})`；乱序 apply 晚到的**更早首买**不会删除之前以较晚买推入的记录；`_bundleClusterFactors` L~8260 先 `if (e.ts < cutoff) continue;` 再按钱包 dedup（不按 `_walletFirstBuyTs` 剪除窗口内较晚行）。因此同一钱包先到“较晚买”、后到“更早首买”时，数组同时保留较晚行与更早行，读点把更早行按 cutoff 过滤后，较晚行仍参与聚簇；direct 中较晚买从未被 push（`tick.timestamp < _walletFirstBuyTs` 不成立）。
- **最小实测反例**（零 DB）：
  - 配置：`bundleWinMs=10000`；4 个 tick：w1 buy 0.1 blk100 ts T0+1000 li1；w1 buy 0.2 blk110 ts T0+9000 li2；w2 buy 0.1 blk100 ts T0+1000 li3；w2 buy 0.2 blk110 ts T0+9000 li4；`now=T0+12000`（cutoff=T0+2000）。
  - **direct**：`_bundleEvents` 只含 `[w1@1000, w2@1000]` → `_bundleClusterFactors` 全被 cutoff 过滤；结果 `bundleClusterSize=0, bundleClusterSharePct=0, bundleClusterAmountRatio=0, bundleClusterEvenGap=0, bundleClusterSameTrader=0`。
  - **unordered defer（先价格段全部 `deferWallet:true`，再任意顺序 apply；本例反序 apply）**：`_bundleEvents` 含 w1/w2 的 9000 与 1000 共 4 行（len=4 < 64，非裁剪）；cutoff 后保留 9000 两行 → `bundleClusterSize=2, bundleClusterSharePct=100, ...`（同时 `bundleClusterEvenGap=1` 若 li 全等间隔；按实际 li 值输出）。差异是结构性，不是 1e-9 浮点尾差，也不是 64 条裁剪。
  - 随机探针（3 seeds × 220 tick）同样复现 `bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader` direct≠reverse；`bundleClusterHoldCircPct/top2/top3/evenCluster*` 因基于 `_blockBuyWalletsAll`/`_evenBuyBuckets` 的 Set 与 Map 收敛，未见差异。
- **正确期望**：严格复刻 JS（保留 `_bundleEvents` 多次 push + 读点 cutoff 先过滤语义）。§2.5 表必须把 `bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader` 列为 **unordered defer 结构性不收敛（逐臂实录，不得断言 A≡C；即使事件数 ≤64）**，或在表内标注精确条件与 JS 行号；`§13 Q2` 删除 `bundleCluster*` 出无序收敛断言集；`fa-t4e-defer-order-001`/`fa-t4e-random` 对无序 arm 只按 JS 录制的 per-arm 期望比对（或单列 `fa-t4e-bundle-defer-unordered-001`）；`fa-t4e-bundle-001` 中“逆序乱序 bit 一致”仅适用于不含“较晚同钱包买先到、更早首买后到且跨 cutoff”的场景，需注明或改单列。

### B4. Fixture 投影规则自相矛盾：`projectFactors` 断言 81 键全在 vs neededKeys/子集路径缺失键

- **spec 位置**：`§12.1 L1679`（「**投影规则**：81 键必须全部 `hasOwnProperty`（JS 运行断言）」；`§12.3 L1734`（`fa-t4e-neededkeys-001`：`age` → 69/12；`_buildSubsetFactorMap` 32 fast keys 逐键 Object.is）；`§7.9.2 L1232`（12 个 firstBigBuy 键缺席）；`§7.9.3`（子集只发 requested 键）。
- **JS 实测**：`_buildFactorMap(state, now, {neededKeys:new Set(['age'])})` 中 T4e 81 键 **69 在场 / 12 缺席**（且 full 总键数 445，不是 490）；`buildTriggerFactorMap(token, now, fastKeys32)` 只返回**恰好 32 个请求键**（非 81 键）。若按 §12.1 的 `projectFactors` 对这两类 op 强制断言 81 键 `hasOwnProperty`，录制器会直接抛错（重现 T4b QA B3 的 harness 问题）。
- **正确期望**：明确两种投影模式：(a) 完整 `buildFactorMap`/full `events` 投影 81 键全在；(b) `neededKeys` 慢路径保存「实际在场/缺席键集合/缺席列表 + 在场键值」，`_buildSubsetFactorMap` 只投影 requested 集合（并对照 full 的值在 Rust 侧做 Object.is/逐键比较），或在 fixture 中把 neededKeys 结果单独作为 key/value 映射记录，不套 81 全在断言。同步修订 §12.1/§12.3/§11.3 的 fixture 门禁与 harness 设计。

### B5. 测试锚漏列 + 事实错误（§8.16、§10、§13 Q11）

| 位置 | 现文/问题 | 实测事实与正确期望 |
|---|---|---|
| `§8.16 L1394` | 「`_test_t280g`? bundled avg tests likely elsewhere? plan T4e test list no dedicated; fixture cover」 | **事实错误**：`test/_test_slow_develop_factors.cjs` 是 T236 专门 FA 两键单测，**17/17 rc0**，直接覆盖 `bundledAvgTradeBnb300/bundledEffBuyers300`（一姐形状/2% 带宽/0.001 尘/复买/defer 乱序/窗裁剪/空态/源码口径）；应列入 §8.16/§10/§13 并注明 not in plan |
| `§10` 表 | 未列 `_test_slow_develop_factors.cjs` | 应补 17/0（T4e bundledAvg；`sinceLaunchTrades` 为 T4a 键） |
| `§10` 表 | 未列 `_test_mm_exact_roundtrip_arm.cjs` | 12 过/6 败 rc1：**A2/A3/B1–B7 真 FA T4e `exactRoundTripWalletSharePct/SellSharePct/crossWalletExactSellCount` 行为通过**（含 defer 乱序 120 种序位一致）；失败为 A1/C1/C3/C4/D1/D3 注册表/臂顺序/源码锁陈旧（非 T4e 回归）；应补入并标注基线红 |
| `§10` 表 | 未列 `_test_peak_mcap_factor.cjs` | 6/0 rc0：直接测 T4e `peakMcapBnb`（含空态/round4/尘/新峰/`totalSupply`/`_relHighestPriceBnb` 同源/defer/full-subset-cheap Object.is）；T4f spec §1.4 #11 已明确指出其不属 T4f；应归 T4e 并补入 §10 |
| `§10` 表 | 未列 `_test_mm_rhythm_factors.cjs` | rc0（6 组断言全过）：B 段直接测 T4e `blockGapLe1Pct64`（含 gap 0/1/4、环裁剪 64、null 语义、负 gap 钳 0、探针），A/F/G 为 T4a/T4c 键；应补入 |
| `§10` 表 / plan | plan T4e 列 `_test_first_block_exit.cjs`，spec 未提 | 实跑 30/0 rc0；该测试主要覆盖 T4f 首块买入钱包出口（`_firstBlockBuyerBnb` 写点为 T4f）；T4e 仅读 `firstBlockBuyMaxWalletBnb`（可 patch 种子）。应说明归属 T4f（或 T4e 只记录读点用例），避免验收争议 |
| `§13 Q11 L1756` | 「5 个臂测试陈旧…；`_test_mm_tail_quiet_arm` D1 臂表红」 | 若按修订后的 §10 表，基线红清单应补齐 `_test_mm_exact_roundtrip_arm`（6 项注册/源码锁红）及上述测试的归属/状态；数字与实测对齐 |

其余 §10 已列测试的 pass/fail 计数与原因均实测一致（见 §0.4），不属于此项。

### B6. §8.10 说明数值错误 + §7.9.2 blockLiquidity 共享门表述不准确

1. **§8.10 L1350**：`loose5` 解释写「`loose n=5, noPriorAll=1, med=.02<=.055, sellBnb>.buyBnb(0) → 1`」。**实测/公式**：5 个新钱包都没有前买，`noPriorAll=5`（`noPriorAll/n = 5/5 = 1`，满足 `>=0.8-1e-9`）；P10 输出 `loose5=1` 仍正确，但文字 `noPriorAll=1` 错误，会被 fixture/实现核对误用。请改为 `noPriorAll=5（5/5=1）`。
2. **§7.9.2 L1234** 行「`blockLiquidityMedBnb/Cv`、`singleSellerBlockSellBnb` | `_needAny` 门 → 未请求时分别 null/null 与 0」与 JS 不完全一致：`blockLiquidity` 两键共用单个 `_needAny(['blockLiquidityMedBnb','blockLiquidityCv'])` 门，且字面量无条件发两值——**只请求其一也会同时计算并输出另一键的真值**（实测 2 块状态 `neededKeys:['blockLiquidityMedBnb']` → `med=1, cv=0.429`；两键都未请求才 `null/null`）。正确期望：分别写明「两键都未请求 → null/null；请求任一 → 两键均按状态计算（`med` 与 `cv` 可非 null）」；`singleSellerBlockSellBnb` 才是个体 `_needAny` 单键门（未请求 → 0）。（§7.6.1 正文本身正确，仅该表行需改。）

### B7. Rust 基线状态描述过时（影响实施清单与类型迁移）

- **spec 位置**：`§3.4 L395–401` / `§13 Q5 L1750` 称 T4a 当前 `_positions: Vec<()>`；当前工作区 `rust/crates/richer-fa/src/state.rs:242` 实际已是 `IndexMap<String, PositionSeed>`，`types.rs:789` 已有 `PositionSeed { buy_time: Option<i64>, fields }`（T4b 已用 `_positions` 做种子），`encode.rs` 已有 `_positions` 解码/编码。`_pending_bundle_block: Option<i64>`、`_bundle_counting_since: Option<i64>`、`_max_buy_block_wallets: Option<Value>`、`_block_buy_agg: Vec<(Value,Value)>` 仍需按 §3.4 替换为强类型，但 `_positions` 不是 `Vec<()>`。
- **正确期望**：按当前工作树实际类型重写 §3.4 第 1/5 条与 Q5（避免实施者按旧描述回退 T4b 的 `PositionSeed`）；明确 T4e 需在 `PositionSeed`/T4f `PositionState` 上增加/强类型化 `buy_time: Option<f64>`（或 `TimeMs`）、`buy_signal_at`、`_pwRtWaveGroups`、`_pwRtWaveMax`，并与 T4f spec 类型一致（见 B1-d/B2）；同时确认 `_maxBuyBlockWallets` 共享集合句柄的 `Send` 约束方案（`Rc<RefCell<IndexSet>>` 在 `FactorAggregator` 内当前为单线程字段，可行但需在 spec/单测固定）。

---

## 3. 非阻断勘误与细节建议

1. **§1.4 #24 L183**：`_firstBlockBuyerBnb` 条件省略 `blockNumber !== undefined`，但 `processTick`/`applyWalletTick` 局部 `blockNumber` 已规范为 `null|number`（无 undefined），语义无差异；可保留或补全。
2. **§7.3 步 4 L998 / eqGroups key**：JS key 为 `e.blk + '|' + (Math.round(e.bnb * 1e4) / 1e4)`（数字转字符串参与 key）。虽该 key 只用于内部分组，Rust 需用 `richer_core::jsnum::number_to_string` 对 round 结果格式化并与 JS 一致（尤其负/指数/尾零边界）；建议在 §7.3 明确。
3. **§7.7 L1120** `firstBlockBuyShare` 文字「无买入 → null」不够精确：JS 条件只认 `_firstBuyAt !== null && now-_firstBuyAt >= firstBlockWindowMs && totalBuyBnb > 0`；例如买 tick `bnb=0` 先建立 `_firstBuyAt`、后续窗内无买入而 totalBuyBnb>0（来自窗外买）时输出 `0` 而非 null；§7.8 #37 公式已准确，建议正文与公式对齐。
4. **§13 Q2/Q7 状态**：Lead 已裁定 launch 无序 defer 不收敛按实测拆 fixture、严格复刻 quirk；Q2 默认方向正确但应标记「Lead 已裁」，并按 B3 修正 `bundleCluster*` 条目；Q7 建议全部严格复刻，可标记已裁（不修 JS）。
5. **§13 Q6 firstTickAt=null**：建议明确 Rust 采用 `None` 等价 JS `null` 转 0 的减法行为（`ts - 0`），并补一个 `patchTokenState` 无 `firstTickAt` 的 fixture；否则 typed 契约拒绝此输入会与 JS 分叉。
6. **§9 间接耦合清单**：列了 `_circTokens/_walletNetTokens/_buyerAddresses/_activityEvents/_relHighestPriceBnb/_slowDevBuyRing/_blockGapRing/_firstBlockBuyerBnb/_positions/_bundleCountingSince`，但遗漏 `_tradedBlockPrices/_tradedBlockCount`（`_firstBigBuySinceFactors` 依赖）、`firstTickAt`（`launchToFirstBigBuyXXSec`/`_launchWindowAdvance`）、`firstBlockNumber/totalBuyBnb/_minRelPriceBnb/_firstBuyPriceBnb/_relFirstPriceBnb`（firstBlock/rise 读点）；建议补全以免“停用依赖”审计漏项（均属 T4a/T4c，不改变结论）。
7. **§12.2 嵌套结构编码**：`_blockBuyAgg`、`_rtAmtBook`（含 Infinity）、`_buyBlocks`、`_bundleBlocks`、`_entrySmallSellBlocks`、`_pendingBundleBlock`、`_launchFrozen` 需明确快照/补丁的 JSON 键名保持 JS camelCase（与 T4b R2 同款），Rust struct 字段若 snake_case 必须显式编码映射；`_maxBuyBlockWallets` 需 `$jsSet` 与共享引用语义的往返单测。
8. **§12.3 `fa-t4e-launch-001` L1718** 的 `5000 帽`：`_LAUNCH_MAX_WALLETS` 是模块级常量，不能通过 `factorParams`/`patchTokenState` 直接缩小；若无 harness 注入钩子，要么生成 5001 钱包 fixture（体积较大），要么明确该点只做 Rust 结构/边界单测（如 `launch_first_buys` 内部 cap 参数化测试），不要写「可 patch cap 场景」。
9. **§12.3 `fa-t4e-misc-001`** 的「module-scope 常量边界」应由 Rust 单测断言常量值/用法，fixture harness 无对应 op；建议移到 Rust 单测清单。
10. **§12.2 harness 基线**：当前已有 `scripts/rust-parity/fa-t4b-fixture-harness.cjs`（已含 `SLICE_CONFIG` 143 键及 `_positions/_firstBigBuyer/_walletEvents` 等 41 字段），而 `fa-t4a-fixture-harness.cjs` 仍硬编码 T4a 61 键投影；T4e 建议明确以 T4b harness 参数化模式扩展（新增 M1-T4e slice / 281 键 / 120+81 或 81 投影），并列出 `ALL_STATE_FIELDS` 中尚缺的上游字段（如 `_firstBlockBuyerBnb` 目前不在 T4b harness 白名单，需由 T4f 或 T4e fixture 临时补入）。
11. **§10 `fa-t4e-entrysmall-001` L1726** 的「直推/有序 defer/乱序（无非剪）」表述建议改为「乱序仅测非 prune 场景；prune 30s/120s/64 的乱序节流单列用例并逐臂录期望」，与 §2.5 `_entrySmallSellBlocks` 依赖到达序的说明一致。
12. **§8.18/§8.19 探针脚本**：相对路径 `require('./src/...')` 需从仓库根运行；建议在报告/fixture 脚本中注明 cwd，避免 `/tmp` 执行失败（本次已用绝对路径复跑）。

---

## 4. Fixture / harness 独立对拍能力评估

**总体**：§12 的 16 组基 fixture + random + large 覆盖了 81 键的全部范围（bundle/launch/blocktables/firstblock/curblock/firstbigbuy/entrysmall/equalbundle/misc/default/neededkeys/errors/keys/launch-defer/defer-order/random/prune/vt），且 §8.18/§8.19 的探针脚本为每块提供了可执行基线；§12.2 的 67 个 T4e state 字段与 §3.1 逐项一致（已脚本比对缺失=0、多余=0）；但独立对拍仍缺以下必须项（与 B1–B5 同源）：

1. **投影模式**（B4）：full 81 全在 vs neededKeys 69/12 vs subset 32 键必须分模式编码；否则 `projectFactors` 在 `fa-t4e-neededkeys-001` 录制即抛错。
2. **所有权改写后的 fixture 依赖**（B1）：
   - `_evenBuyBuckets` 归 T4d 写后，`fa-t4e-bundle-001` 的 even 并集/清仓/尘门必须 `patchTokenState` 种 `_evenBuyBuckets` 或待 T4d 集成；T4e 自身测试不写该表；
   - `_entrySmallSellBundleFactors` 归 T4f 后，`fa-t4e-entrysmall-001` 的 T4f 联测需在 T4f harness 或标注不在 T4e 验收；T4e 仅投影 `curBlockSellBundleDump` 与 tracker 状态；
   - `maxBlockBuyCircPct`/`_sweepBlockStats` 归 T4d helper 后，T4e bundle fixture 不应再手算 12th 值，需通过 T4d helper 共享或 T4e 只投 11 键。
3. **无序 defer 逐臂实录**（B3）：`fa-t4e-defer-order-001`/random 的 unordered arm 对 `launch*` 与 `bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader` 必须逐臂录 JS 期望，不能按“收敛类”统一断言；建议增加最小反例 fixture `fa-t4e-bundle-defer-unordered-001`（4 tick，旧/新同钱包买跨 cutoff）。
4. **亚秒 fixture**（B2）：`fa-t4e-vt-fractional-001` 改为必含并扩展 `now/fireTs/buyTime/vt/_bundleCountingSince` 用例；整数与小数各一套；与 T4f `_positions` 种子联合验证 `buySignalAt`/`buyTime`。
5. **测试锚/补丁**（B5）：补 `_test_slow_develop_factors`、`_test_mm_exact_roundtrip_arm`（B1–B7 重放）、`_test_peak_mcap_factor`、`_test_mm_rhythm_factors`；`_test_first_block_exit` 明确归 T4f；`fa-t4e-firstblock-001` 若用 T4f 写点需等 T4f 或 patch `_firstBlockBuyerBnb`（当前 T4b harness 白名单未含，需补）。
6. **harness 具体改动清单**：以 T4b harness 为基扩展 M1-T4e slice（81 键 hash 断言、281 键 `getFactorKeys` 期望、T4a∪T4b∪T4e 或 81 投影、`ALL_STATE_FIELDS` 全 67 + 上游字段）；实现 `$jsMap/$jsSet/$jsNumber` 对 `_rtAmtBook`/`_blockBuyAgg`/`_buyBlocks` 等嵌套往返；Rust `encode.rs` 强类型字段/快照/patch 往返单测；`FaTick.vt` + 时间类型（B2）。
7. **状态快照观察点**：`fa-t4e-launch-defer-001` 需观察 `_launchWindowClosed/_launchFrozen/_launchFirstBuys/Map` 顺序；`fa-t4e-equalbundle-001` 需观察 `_pendingBundleBlock/_maxEqualBundleWallets`；`fa-t4e-roundtrip-001` 需观察 `_rtAmtBook/_rtArrivalSeq/_positions._pwRtWave*`；`fa-t4e-prune-001` 需观察 `_bundleEvents/_blockBuyAgg/_bundleBlocks/_bundleClusterTs/_sbEqBnbBlockSells/_entrySmallSellBlocks`；上述均已在 §§12.2/12.3 列出，但需与 B1–B5 的所有权/投影修订同步。

---

## 5. 未决风险

1. **跨文档联动未闭合**：T4d spec（L243/L350 `_evenBuyBuckets` 归 T4e、T4d 是否/如何调用 T4e helper 与 Lead 裁定相左）、T4a spec（`_evenBuyBuckets`/`now`/`timestamp` 旧类型）、T4f spec（`_pwRtWaveGroups` f64 vs T4e i64）、plan §6/§5.2/test-matrix/ledger 需由 Lead/PM 同步；本 spec 单独修订后仍需这些文件签收，否则实施者会按旧归属双写或空实现。
2. **时间 API 的统一范围**：若只把 T4e 内部改为 f64/TimeMs 而 T4a `FaTick.timestamp`、T4b/T4c `_activityFactors`/`_relPriceTrend`/T4i `build_factor_map` 仍为 i64，入口转换处仍会截断小数；需 Lead 指定统一 `TimeMs` 类型与改造范围（建议把 `now`/`timestamp`/`buyTime`/`buySignalAt`/`vt` 同步迁移）。
3. **`_maxBuyBlockWallets` 共享集合与 `Send`/编码**：`Rc<RefCell<IndexSet<String>>>` 的共享引用语义在 `TokenState` 内的可行性与快照对象身份映射需确认（当前 Rust `FactorAggregator.states: IndexMap<String,TokenState>` 为单线程字段，技术上可行，但需明确编码/克隆/equality 单测；若未来要求 Send，需另立等价方案）。
4. **JS 测试陈旧/基线红**：`test/_test_first_block_buy_supply_pct.cjs`（字符串 tokenAmount TypeError）及 6 个臂测试/registry 源码锁基线红；`_test_mm_exact_roundtrip_arm` 也 6 项红。Rust 验收仅重放行为段并记录；若要求全量 JS 回归绿，需用户/Lead 裁定是否先修 JS 测试（本任务禁改 JS）。
5. **`richer-core` 叶子验收前提**：当前 `qa-m1-core-leaves-verification.md` 结论 PASS（初验 FAIL 已修复），T4e 新增大量使用 `jsnum::to_precision/to_fixed/round/parse_float/number_to_string` 与 `launch_price::floor_launch_price_bnb`，建议在 T4e fixture 录制前按红线 15 固定 182 提交并打印版本/断言，复核这些路径在 T4e 参数域无回退。
6. **第 6 节/§13 文档中的 OPEN-QUESTIONS**：Q1/Q3 已在 Lead 先行裁定中决定却仍标 open；若不改，会导致实现/rfixture 沿用旧“建议/可选/整数 ms/共享 helper”路径，造成双公式或验收分歧。Q6（firstTickAt=null）、Q8–Q10 需在 fixture 固定严格复刻，不得静默兜底。

---

## 6. 结论与放行条件

**`M1-T4e-spec.md`：NEEDS-FIX。**

81 键清单/sha/矩阵一致性、空态 38+42+1、§4 常量、§5 写点顺序、§6/§7 公式主体、§8 全部数值例（P0–P23 + 独立边界探针）、§10 已列测试重放均通过独立复核；但以下 **B1–B7** 须在 rust-dev 开工与 fixture 录制前修订并由 Lead/PM 同步文档：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | Lead 裁定的跨切片所有权未落实：`_sweepBlockStats`/`maxBlockBuyCircPct` 归 T4d helper、T4e 禁双公式；`_entrySmallSellBundleFactors` reader 归 T4f；`_evenBuyBuckets` 写点归 T4d 钱包段、T4e 只读；`_roundTripNoteTick` 走 T4f helper/同式且 `_pwRtWave*` 类型对齐 f64 | spec L113、L118、L131、L142–143、L145、L147、L153、L160–163、L318、L405、L546、L880–883、L913–938、L1162、L1638、L1709、L1726、L1746 |
| B2 | 亚秒时间仍为 OPEN-QUESTION Q3 且保留仅整数 ms/截断回退；须按 Lead 裁定统一 f64/TimeMs 并必含整数+小数 fixture（now/fireTs/buyTime/buySignalAt/vt/_bundleCountingSince） | spec L196、L207、L241、L338、L397、L402、L1735、L1748；当前 Rust `types.rs:309`/`state.rs:83`/`factor_map.rs:38` |
| B3 | `bundleCluster*` 无序 defer 分类错误：4 tick 最小反例 direct `size0/share0` vs reverse apply `size2/share100`（非 64 裁剪、非浮点）；须按逐臂实录，Q2 不得断言收敛 | spec L256、L1729、L1747、§8.17；最小反例与 JS 行 L4297–4307/`_bundleClusterFactors` |
| B4 | Fixture 投影规则冲突：§12.1 强制 81 键 `hasOwnProperty`，但 neededKeys 慢路径 69/12、subset 仅 32 请求键；须分投影模式/记录缺席集合 | spec L1679、L1734、§7.9.2 L1232、§7.9.3 |
| B5 | 测试锚漏列与事实错误：§8.16 称无 bundledAvg 专门测试（实际 `_test_slow_develop_factors` 17/0）；漏列 `_test_mm_exact_roundtrip_arm`（12/6 红）、`_test_peak_mcap_factor`（6/0）、`_test_mm_rhythm_factors`（rc0）；`_test_first_block_exit` 归 T4f 需说明；Q11 基线红清单同步 | spec L1394、L1583–1620、L1756 |
| B6 | §8.10 `loose5` 数值说明 `noPriorAll=1` 应为 5；§7.9.2 blockLiquidity 共享 `_needAny` 门表述须精确（只请求一个也计算输出另一键） | spec L1350、L1234 |
| B7 | Rust 基线状态描述过时（`_positions: Vec<()>` 实际已是 `PositionSeed`）；须按当前工作树重写 §3.4/Q5 并对齐 T4f PositionState 类型 | spec L395–401、L405、L1750；`state.rs:242`/`types.rs:789` |

> 建议修订后做一次轻量复审（重点复核 B1 的 ownership 文本、B2 的时间类型全链、B3 的 §2.5/Q2 分类与 fixture 断言、B4 投影规则、B5/B6/B7 文档改动即可，无需重审公式主体）。B1–B7 闭合后再派 rust-dev 实现与录制 fixture。

---

## 7. r2 复验（2026-12-24，commit `e289fb0a`）

- **复验对象**：`docs/rust-migration/specs/richer-fa/M1-T4e-spec.md`，commit `e289fb0a`（`docs(rust-migration): M1-T4e spec r2（B1-B7 闭合）`），1849 行；实测 sha256 = `d1c9aab045f7473352d7d57fa2ce699920cff80cfeec3591bcf20f245a2219aa`（与协调者提供一致）。
- **同步对象**：`M1-T4d-spec.md`（r2 `cc785897`）、`M1-T4f-spec.md`（r2 `3c3dd27d`，并行工作区有未提交 QA/修订文件）、`factor-aggregator-plan.md`、当前 Rust 工作树。
- **方法**：读 r2 全文与 `git diff e289fb0a^ e289fb0a`；逐项核对 B1–B7 与非阻断勘误；独立运行 P24 反例、P16/投影模式、blockLiquidity 探针；核对当前 Rust 行号/类型；未改 spec/代码，仅追加本报告，不 commit。
- **键集/默认值完整性**：§1.1 仍为 81 键，sha256 实测 `c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72` 未变；§2.3 全 0 列表 38 键、全 null 列表 42 键、唯一 `bundledEffBuyers300=1` 与实测一致。

### 7.1 B1–B7 与勘误闭合复核

| 项 | 复验结果 | 核对要点（r2 实测/源码） |
|---|---|---|
| **B1 跨切片所有权与 helper 禁双公式** | **闭合** | §1.2 L113 改为外部 T4d helper `max_block_buy_circ_pct`（T4e 不实现/不复制）；§1.3 L137–158 整表明确：T4d 提供 `sweep_block_stats`/`max_block_buy_circ_pct`，T4e 只写 `_blockBuyWalletsAll/_blockBuyBnbAll/_maxBuyBlockWallets`；`_bundleClusterFactors` T4e 只产 11 键（§7.1 L930/步骤 10/14/15 明确不实现第 12 键公式与快路径）；§6.10.8 明确 `_evenBuyBuckets` 写点归 T4d、T4e 只读且 fixture 用 patch；§1.3/§6.7.3 L789 明确 `_entrySmallSellBundleFactors` reader 仅 T4f、T4e 不实现/不提供共享 helper、§6.7.3 仅参考；§1.3/§1.4 #8/§6.2 L647 明确 `_roundTripNoteTick` 属 T4e、pos 写入经 T4f `note_post_fill_rt_wave` 或逐字同式、字段类型与当前 T4f r2 对齐（时间 `TimeMs`、计数 `i64`）；§11.1 `entry_small_sell.rs` 仅 tracker、`block_tables.rs` 不写 `_evenBuyBuckets`；§12.1/§12.2/§12.3 移除 T4e reader 联测 op、改用 T4d helper/补 `_evenBuyBuckets`；§13 Q1/Q4 标已闭合。 |
| **B2 TimeMs = f64 全链** | **闭合** | §2.4 L243–248 明确 `pub type TimeMs = f64`，覆盖 `now`/`tick.timestamp`/`tick.vt`/`_evTs`/`pos.buyTime`/`pos.buySignalAt`/`_bundleCountingSince`/`_bundleEvents.ts`/`_blockBuyAgg.t`/`_blockFirstTsAll`/`_walletFirstBuyTs`/`_bundleBlocks.firstTs`/`_entrySmallSellBlocks.ts`/`_entrySmallSellBundlePruneAt`/`_blkCur.lastTs`/`_launchBlkFirstTs`/`_launchFirstBuys.ts`/`_bundleClusterTs` 及 T4a/T4b/T4c/T4f/T4i 接口补丁，禁止整数截断/仅整数 fixture 回退；§2.1 L202/213 改 `Option<TimeMs>`；§3.1/§3.2 字段全改 `TimeMs`；§3.4 L405–412 指出当前 `types.rs:485 timestamp Option<i64>`、`factor_map.rs:40 now_ms: i64`、`state.rs:84 _bundle_counting_since Option<i64>` 等并列为接口补丁；§12.3 `fa-t4e-vt-fractional-001` 改 **必含**（整数+小数：now/fireTs/vt/buyTime/buySignalAt/_bundleCountingSince）；§13 原 Q3 已移出并注明关闭。实测/工作树核对：`state.rs:243 _positions: IndexMap<String,PositionSeed>`、`types.rs:971 PositionSeed`、`state.rs:84/291`、`types.rs:485`、`factor_map.rs:40` 与 spec 引用一致。 |
| **B3 bundleCluster 无序 defer** | **闭合** | §1.4 #27、§2.5 L263、§8.17 P24、§11.3 #7、§12.3 `fa-t4e-bundle-defer-unordered-001`、§13 Q2/Q7(j) 全部一致：5 键（`bundleClusterSize/SharePct/AmountRatio/EvenGap/SameTrader`）列为结构性不收敛、禁止断言 unordered ≡ direct。独立运行 P24 脚本输出逐字匹配：`direct`/`ordered` 均 `{size0,share0,ratio0,evenGap0,sameTrader0}` 且 `_bundleEvents=2`；`reverse` 为 `{size2,share100,ratio1,evenGap1,sameTrader50}` 且 `_bundleEvents=4`（4 tick <64，非裁剪/非浮点）。`fa-t4e-bundle-001` 已限定乱序一致范围；`fa-t4e-defer-order-001`/random 改为逐臂录 JS 期望。 |
| **B4 三投影模式** | **闭合** | §12.1 L1729–1734 明确 `mode:"full"`（81 全在）/`"neededKeys"`（记录 present/absent/values，不强制 81 全在）/`"subset"`（actualKeys==requestedKeys，仅 32 键）；§12.2 `projectFactors` 三模式接口；§7.9.3 L1257/§8.17 P16 记录实测：`age` → 69 在场/12 缺席/总键 445，`buildTriggerFactorMap(fast32)` 恰 32 键且与 full 同键值 `Object.is`（独立探针复现）；§11.3 #3/#8 与 §12.3 `fa-t4e-neededkeys-001` 同步。 |
| **B5 测试锚与基线红** | **闭合** | §8.16 L1407 起补 `test/_test_slow_develop_factors.cjs`（17/0 rc0，T236 专门两键单测）；§10 补入 `_test_slow_develop_factors`（17/0）、`_test_peak_mcap_factor`（6/0）、`_test_mm_rhythm_factors`（rc0）、`_test_mm_exact_roundtrip_arm`（12/6，A1/C1/C3/C4/D1/D3 陈旧，A2/A3/B1–B7 真 FA 行为全过）、`_test_first_block_exit`（30/0，明确归 T4f，不作为 T4e 验收）；§13 Q11/Q12 同步基线红与归属（含 `_test_mm_tail_quiet_arm` 8/5）。独立重放状态与表内逐项一致。 |
| **B6 loose5 / blockLiquidity** | **闭合** | §8.10 L1364 改 `noPriorAll=5（5/5=1）`；§7.9.2 L1249 与 §7.6.1 L1086 明确 `blockLiquidityMedBnb/Cv` 共用一个 `_needAny` 门、请求任一即两键均算并输出（独立探针 2 块 `neededKeys:['blockLiquidityMedBnb']` → `med=1, cv=0.429`）；§8.17 P16 同步。 |
| **B7 Rust 基线** | **闭合** | §3.1/§3.2/§3.4/§13 Q5 改为当前工作树事实：`_positions: IndexMap<String, PositionSeed>`（`state.rs:243`、`types.rs:971`）非 `Vec<()>`，不得回退 T4b/T4c 能力；列出待替换 `_pending_bundle_block Option<i64>`、`_bundle_counting_since Option<i64>`、`_max_buy_block_wallets Option<Value>`、`_block_buy_agg Vec<(Value,Value)>`；固定 `Rc<RefCell<IndexSet<String>>>` 共享句柄与编码/克隆/相等/prune 独立性单测；与 T4f 对齐 `PositionSeed/PositionState`（`buy_time/buy_signal_at: Option<TimeMs>`、`_pwRtWaveGroups: IndexMap<String,i64>`、`_pwRtWaveMax: i64`）和 `note_post_fill_rt_wave`；行号已实测核对。 |
| **非阻断勘误** | **基本闭合** | §1.4 #24 补 `blockNumber!==undefined`；§7.3 步 4 补 `number_to_string`；§7.7 精确 `firstBlockBuyShare` 条件（含 bnb=0 首买→0 例）；§13 Q2/Q6/Q7 标已裁/补 None→0 减法+fixture；§9 补全间接耦合字段；§12.2 补 camelCase/`$jsSet` 共享往返；§12.3 5000 帽改 Rust 参数化单测/5001 钱包；module-scope 常量移 Rust 单测；harness 基线改 T4b 参数化；entrySmall prune 乱序单列 fixture；§8.18/§8.19 注明仓库根 cwd。 |

### 7.2 r2 残留非阻断项（不阻塞 PASS）

1. **fixture ID 笔误**：§2.5 L272 写 `fa-t4e-launch-defer-unordered-001`，而 §1.4 #5、§12.3 L1775 与 §13 Q2 使用 `fa-t4e-launch-defer-001`；统一为后者（或改名并同步所有引用）即可。建议 Lead 顺手修订。
2. **§10 `_test_peak_mcap_factor` 编号**：表内写「A1–A5 真 FA…」但同格列出 A6 内容、实跑为 A1–A6（6/0）；属文字笔误，建议改为 A1–A6。
3. **§12.3 `fa-t4e-neededkeys-001` 单 fixture 含 neededKeys + subset 两模式**：§12.1 顶层 `projection.mode` 是单值；实施时按 op 级 `projection.mode` 记录（spec §12.1 已写「按该 op 的 projection mode 投影」），建议在 fixture 表中显式注明双 op/双 mode，避免 harness 单值解析歧义。
4. **跨文档同步仍待 Lead/PM**：`M1-T4d-spec.md`（r2）正文仍有旧 `_evenBuyBuckets` 归 T4e 的残留段（如 L56/L251/L383 的清单/写点表；其 L66/Q13 已确认 Lead 裁定）、`M1-T4a-spec.md` 旧 `_evenBuyBuckets` 行与时间签名、`factor-aggregator-plan.md` 旧归属需同步；`M1-T4f-spec.md` 仍引用已删除的 `T4e §13 Q3` 且写 T4a 边界 `as f64` 提升（T4e 现要求 T4a `timestamp/build now` 统一 `TimeMs` 接口补丁）——均不阻塞 T4e spec 放行，但实施前须由 Lead 统一签收，否则 T4a/T4d/T4f/T4e 接口/归属可能不一致。
5. **实现前置提醒**：T4e fixture 的 `fa-t4e-firstblock-001` 需要 `_firstBlockBuyerBnb`（当前 T4b harness 未列，spec 已注明需 T4f 或临时补入）；`fa-t4e-bundle-001`/`misc` 的 even 段依赖 T4d 写点或 `patchTokenState` 种 `_evenBuyBuckets`；`fa-t4e-vt-fractional-001` 必含且须与 T4a/T4b/T4c/T4f/T4i 的 `TimeMs` 接口补丁同时落地；这些均已在 r2 spec §3.4/§12 中作为可执行约束列出。

### 7.3 最终结论

**PASS。** B1–B7 与 §3 非阻断勘误均已闭合：Lead 跨切片所有权/helper 禁双公式/`_evenBuyBuckets` 写点/`_entrySmallSellBundleFactors` reader/`_roundTripNoteTick` pos 契约落实；`TimeMs=f64` 全链与必含整数+小数 fixture 落实；`bundleCluster*` 无序 defer 结构性不收敛的最小反例（P24）已独立复现并写入 §1.4/§2.5/§8.17/§12.3/§13；三投影模式（full/neededKeys/subset）与 69/12/445/32 实测对齐；测试锚/基线红/`loose5`/`blockLiquidity`/Rust 基线均修正；81 键清单、sha、空态默认与公式主体未受本次修订影响。剩余仅为上述非阻断文字/跨文档同步项，建议在 rust-dev 开工与 fixture 录制前由 Lead 顺手修正并与 T4a/T4d/T4f/plan 同步签收。

---

## 8. r3 复验（2026-12-24，commit `a19e7568`）

- **复验对象**：`docs/rust-migration/specs/richer-fa/M1-T4e-spec.md`，commit `a19e7568`（`docs(rust-migration): M1-T4e spec r3（blockBuyAgg prune 路径相关/mixed/jsOnly 约定）`），1867 行；实测 sha256 = `bbf5f19cad0e5b327e5f4775d15d52bc0e66a5384970965bc54b15ea3ed63b4a`（与协调者提供一致）；81 键清单 sha `c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72` 未变（`fa-t4e-fixture-harness.cjs` 常量断言通过）。
- **同步对象**：已提交 fixtures `d7ab9d66`（24 fixtures / 7187 ops / 457 expectIds，`rust/fixtures/fa/t4e/`）与录制器 `scripts/rust-parity/record-fa-t4e-fixtures.cjs`、T4e harness `scripts/rust-parity/fa-t4e-fixture-harness.cjs`。
- **方法**：读 r3 diff（`git diff a19e7568^ a19e7568`，66 行改动）与 r3 全文；独立 Node 零 DB 探针复现 `_blockBuyAgg` prune 反例；逐项核对已提交 fixture 的 `projection`/`jsOnlyExpectIds`/`callBundleClusterFactors`/`events`/`_positions` 实际编码；未改 spec/代码，仅追加本报告，不 commit。

### 8.1 定向修订闭合复核

| r3 修订项 | 复验结果 | 独立核对要点 |
|---|---|---|
| **(1) `maxBlockBuyBnb/top2BlockBuyBnb` 在 `_blockBuyAgg > 64` 剪枝下归路径相关 (c)** | **准确闭合** | 独立探针（65 块：blk100 两笔 0.2995+0.5005=0.8，另 64 块各 0.01、跨 33s > 2×10s）输出与 spec 实测逐位一致：direct `maxBlockBuyBnb=0.8`（`top2=0.81`）vs unordered defer `0.5005`（`top2=0.5105`）；`_pruneBundleEvents`（L6305–6319）确为 `size>64` 时按到达 `tick.timestamp` 删 `agg.t < now-2*bundleWinMs`，晚到块行部分和重建。`§1.4 #28`、`§2.5`（A≡C 否，(c) 类，仅当 >64 块且时间跨度 >2×`bundleWinMs`）、`§6.10.7`、`§8.17 #11`、`§11.3 #7`、`§12.3` 表述一致且未再要求 unordered ≡ direct；条件为必要条件（<=64 块或跨度 <=2×窗时 cutoff 不删任何条目，不触发分叉）。 |
| **(2) 顶层 projection `mode:"mixed"`** | **准确闭合** | `fa-t4e-neededkeys-001.json` 实测 `projection.mode="mixed"`、`modes=["neededKeys","subset"]`、`sliceKeyCount=81`、`projectionKeyCount=281`、`projection.expectIds` 与顶层 `expectIds` 逐项相等（19 个）；`nkAge` `{presentKeys(69),absentKeys(12),values(69)}`、`nkSubset32` `{requestedKeys(32),actualKeys(32),values}`、`nkCallBundle` `{factors,out}`、`nkFull` 为 full 投影。§9.1/§12.1 四模式（full/neededKeys/subset/mixed）与 §12.2 `projectFactors(...opName...)` 一致，无残留「三模式」冲突。 |
| **(3) `jsOnlyExpectIds` / op `jsOnly`** | **准确闭合** | 24 个 fixture 中仅 `fa-t4e-errors-001.json` 带 `jsOnlyExpectIds:["errStrTokenAmount"]`；对应 op 为 `processTick` 且 `"jsOnly":true`、`tick.token_amount:"100000000"`；`expect.errStrTokenAmount` 实测 `{"$jsThrow":{"name":"TypeError","message":"tokenAmount.toPrecision is not a function"}}`，与 §9.1/§1.4 #19/§12.3 逐字一致；其余 fixture 均省略该顶层键（符合「仅非空时输出」）。 |
| **(4) `callBundleClusterFactors` factors 11 键 / out 10 键** | **准确闭合** | `nkCallBundle` 实测 `factors` 恰 11 个 T4e 键（不含 `maxBlockBuyCircPct`）、`out` 恰 10 键 `blk,wallets,windowBuyBnb,circTokens,maxBlockBuyTokens,maxBlockBuyBlk,maxAllBlockHoldTokens,top2UnionHoldTokens,top3UnionHoldTokens,evenUnionHoldTokens`（不含 `maxBlockBuyHoldTokens`）；与 JS `_bundleClusterFactors` 原生 12 键 + `out` 11 字段的差异正是投影约定（T4d helper 负责 `maxBlockBuyCircPct`/`out.maxBlockBuyHoldTokens`；T4e 11 键的 hold 值用 `maxAllBlkHold` 而非 `maxBlkHold`），§7.1 步 13/§9.1/§12.2/§12.3 一致。 |
| **(5) events tick 固定 8 字段** | **准确闭合** | `fa-t4e-defer-order-001.json` 实含 6 条 events，每条顶层键 `instance,name,tokenAddress,tick,factors`；`tick` 键恰为 8 个且顺序/字段名与 spec 一致：`token_address,trade_type,price_bnb,price_usd,block_number,timestamp,tx_hash,log_index`（无 `trader_address/sender_address/bnb_amount/token_amount` 等）。§9.1/§12.1/§12.3 一致。 |
| **(6) inert pos 哨兵 4 键** | **准确闭合** | `fa-t4e-roundtrip-001.json` 等 fixture 的 `patchTokenState._positions` 实测形状与 §9.1 完全一致（`buyTime/buySignalAt` 含小数、`buyPriceBnb:1e-8`、`highestPriceSinceBuyBnb:1e9`、`highestPriceSinceBuyAt:0`、`mcap40TokenAgeSec:0`、`highestHoldersSinceBuy:1e9`、`highestHoldersSinceBuyAt:0`、`peakProfitPct:1e9`、`_pwRtWaveGroups:Map()`、`_pwRtWaveMax:0`）；`getTokenState` 原样回显全部键，仅 `_pwRtWaveGroups/_pwRtWaveMax` 被 T4e 改写，哨兵 4 键保持不变（录制器 L3791/L4189/L4251 断言在案）。 |

### 8.2 r3 残留项（不阻塞 r3 修订闭合，但需落地）

1. **`fa-t4e-blockbuyagg-prune-unordered-001` 尚未落地且无未覆盖标注**：已提交 24 个 fixture（`d7ab9d66`）中**不存在**该文件；`fa-t4e-random-001..003` 的 `notes/description` 也未标注「<64 块、未覆盖 `_blockBuyAgg` prune quirk」，`docs/rust-migration/fixture-index.json` 当前为空（`smallFixtures: []`）。§12.3 该行写明「若本轮不录须在 fixture-index/notes 显式标注未覆盖」，当前两个落点均无记录；§1.4 #28/§2.5/§8.17 #11/§11.3 #7 则按「需 fixture 锁定」表述。本 QA 已用独立探针复现该 quirk（见 §8.1），spec 技术结论成立，但建议在 rust-dev 验收前补录该 fixture，或按 §12.3 豁免条款在 `fa-t4e-random-*/prune-001` notes 或 fixture-index 显式标注未覆盖，避免「必含 fixture 清单」与实际 24 fixtures 资产不一致。
2. **r2 非阻断项未顺手修正**（r3 范围外，仍非阻断）：§2.5 L274 仍写 `fa-t4e-launch-defer-unordered-001`，实际 fixture 为 `fa-t4e-launch-defer-001`（§1.4 #5/§12.3/§13 同引）；§10 `_test_peak_mcap_factor` 行仍写「A1–A5」（实为 A1–A6/6 项 6/0）。
3. **`mode:"mixed"` 的 `modes` 列表语义**：`fa-t4e-neededkeys-001` 的 `modes` 为 `["neededKeys","subset"]`，但同 fixture 也包含 `buildFactorMap`（full）与 `callBundleClusterFactors`（helpers 投影）；spec §12.1 已按 op 名明确列举这四类 op，实际录制与 spec 一致，仅 `modes` 列表是「非 full 的特殊模式」缩写，建议在 §12.1 用一句注明以免后续工具误以为 `modes` 穷举全部 op 模式。
4. **跨文档同步仍待 Lead/PM**：T4a/T4d/T4f/plan 旧归属与旧 `TimeMs` 签名同步仍未签收（同 r2 §7.2 #4，r3 未改其它文件）。

### 8.3 r3 最终结论

**PASS。** r3 三项定向修订均准确闭合且与已提交 JS fixtures 实测一致：`maxBlockBuyBnb/top2BlockBuyBnb` 的 `_blockBuyAgg>64` prune 路径相关归类与 exact 反例（direct `0.8` vs unordered `0.5005`）经独立探针复现、各章分类/清单同步无矛盾；`projection.mode:"mixed"` 与 `fa-t4e-neededkeys-001` 实际元数据一致；`jsOnlyExpectIds/op.jsOnly`、`callBundleClusterFactors` 11 键/out 10 键、events tick 8 字段、inert pos 4 键哨兵均与 fixture/harness 实测一致。81 键清单与 sha 未变。剩余为 §8.2 的非阻断文字/跨文档项，以及 `fa-t4e-blockbuyagg-prune-unordered-001` 的 fixture 补录或未覆盖标注（技术结论已独立验证，需在实现验收前闭环）。
