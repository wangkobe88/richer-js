# QA 预审报告：M1-T4g（richer-fa 31 键：状态机派生 dip/mmShape/organic/EPR/峰后 + 市场截面）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对
  `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/mm-shape-monitor.js src/market-analysis/market-maker-types.js src/trading-engine/pre-check/aggregator-routers.js` 为空
- 当前工作区 HEAD：审阅开始时 `cc719f15`，审阅期间并行会话推进至 `b0ccbfe6`（T4e spec 落盘、T4b r3 等）；语义基线目标文件未变
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4g-spec.md`（1383 行；文件 sha256 `9c15e7926f9d98570033966066d05be3ccaaf87bf36fb0ff21aec83ace07acf4`；31 键清单 sha256 `90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf`）
- 上游参照：`factor-aggregator-plan.md` §4.F6/§4.F8/§5.1/§5.2/§6/§7/§9、`M1-T4a/T4b/T4c/T4d/T4e/T4f/T4h/T4i-spec.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`、`M1-T4c` QA 报告、`rust/crates/richer-fa/src/*`（T4a 已实现；工作树另有并行 T4b 未提交改动）
- 方法：逐节对照 JS 源码、plan/注册表/矩阵/其它切片 spec 与现有 fixture harness；独立运行零 DB/零网络 Node 探针（`/tmp/qa-t4g-probe.cjs`、`/tmp/qa-t4g-epr.cjs`、`/tmp/qa-t4g-postpeak.cjs`、`/tmp/qa-t4g-market.cjs` 及多段 `node -e`）与 20 个既有 `_test_*.cjs`；只写本报告，不改 spec/代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4g-spec.md` | **NEEDS-FIX（r1）→ r2 FAIL → r3 复验 PASS（见 §8 最终结论）** | r1 全部阻断 B1–B8 与 11 条非阻断勘误在 r2/r3 闭合；r2 残留 R1（cls Phase 1 依赖 T4c）与 R2（TimeMs 放宽清单）在 r3 闭合：Phase 1b `requires:["T4a","T4c"]`、独立子段仅 patch 固定值且不得断言峰链；§2.6 23 项覆盖 HEAD 全部时间语义 i64。31 键 sha、公式主体、B2/B4/B7 实测、fixture/harness/encode 清单均保持正确。 |

> **实测要点**：plan §5.2 / spec §1.1 / JS `getFactorKeys()` / `pointtype-arm-matrix.json` 31 键完全一致（0 多 0 少），sha `90bbeb6b…`；全量 490 键 sha `07d95b24…`；空 state 31 键全在场且精确 7 个 0 + 24 个 null；`_SUBSET_FAST_KEY_LIST` ∩ T4g=25、`_TRIGGER_CHEAP_KEY_LIST` ∩ T4g=11、organic 12 依赖全在 fast list；§7.2–§7.8 数值例除 §2.3 的 `-0` 断言、§7.5#7 写法歧义、§4.6.2 负 mk 描述外全部复现；20 个 T4g 相关 JS 测试实跑计数与基线红清单全与 spec §9.3 一致。**公式主体未发现误抄**，问题集中在边界/语义口径/跨切片治理/验收范围。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 键集、sha、矩阵与空态（零 DB / 零网络）

| 探针 | 实测结果 |
|---|---|
| plan §5.2 `M1-T4g` 块解析 | 31 键、去重 31，sha256 = `90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf` |
| spec §1.1 列表解析 | 31 键、顺序与 plan 逐项相同，sha 同上 |
| `new FourMemeFactorAggregator({}).getFactorKeys()` | 490 键，sha256 = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`（与 spec §1.1 一致） |
| T4g 31 键 ⊆ JS `getFactorKeys()` / ⊆ `pointtype-arm-matrix.json.factorKeys.keys` | missing 均 `[]` |
| 与其它切片交集 | 对 plan 全部 9 切片（T4a 38 / T4b 82 / T4c 80 / T4d 75 / T4e 81 / T4f 36 / T4h 67 / T4i 0）逐项交集均为 0；九切片并集 490、无重复 |
| 空 state（`registerToken('0xt',{createdAtMs:1700000000000,totalSupply:1e9})` + `buildFactorMap(T0+60000)`、feed off） | 31 键全部 `hasOwnProperty` 为真；7 个 `0` = `dipActive,dipReboundPct,dipTriggerDropPct,shakeoutReclaim,mmShapeBrokenSec,mmShapeBrokenStrictSec,postPeakBuyBnb`；其余 24 个全 `null`（含 `dipPreHighMcap`、`secSinceOrganicShape`、9 个 postPeak/EPR、14 个 market）；与 §5/§7.1 一致 |
| `_SUBSET_FAST_KEY_LIST` ∩ T4g | 25 键 = dip 5 + EPR 5 + market 14 + `secSinceOrganicShape`；缺 6 键 = `mmShapeBrokenSec,mmShapeBrokenStrictSec,postPeakBuyBnb,postPeakLiqPct,postPeakSmallBuyShareBnbPct,postPeakSmallBuyShareCntPct`（与 §7.8 一致） |
| `_TRIGGER_CHEAP_KEY_LIST` ∩ T4g | 11 键 = dip 5 + EPR 5 + `secSinceOrganicShape`（与 §7.8 一致） |
| `_ORGANIC_SHAPE_DEPENDENCY_KEYS` 12 键 | 全在 `_SUBSET_FAST_KEY_LIST`（`includes` 全 true）；slow 请求 `secSinceOrganicShape` 时 `_buildSubsetFactorMap` 返回 13 键 = 本键 + 12 依赖（实测列出 13 键） |
| §4 逐键行/§5 逐键表 | §5 编号 1–31 与 §1.1 逐键顺序一致（0 缺 0 重）；市场 14 键映射与 JS L11624–11639 逐项一致 |
| 关键 JS 行号核对 | `_updateDipState` 6334–6380、`_noteMmShapeState` 6392–6404、`_mmShapeBrokenSecAt` 6407–6412、`_noteMmShapeStrictState` 6420–6432、`_mmShapeBrokenStrictSecAt` 6435–6440、`_noteOrganicShapeState` 6456–6465、`postPeakLiqPctOf` 748–760、`_secVol` 2568–2574、`_updateDipState` 调用 2863、`_postPeak*` 清零 3014–3023、`_postPeakBuy*` 3090–3098、`_marketOnTick` 3119–3124、`applyWalletTick` 4394–4412、EPR 族 7025–7225、market 5735–5896、读点 9859/10472–10480/10593–10615/10715–10719/10781–10786/11302–11310/11624–11639/12070–12086、静态导出 12305/12317–12318 均与源码一致（±1 行偏差见 §3） |

### 0.2 独立 JS 探针（§4/§7 数值与边界）

| 探针 | 实测结果 |
|---|---|
| §7.2 `postPeakLiqPctOf` | `[10,4,2,2]→20`、`[10]→null`、`[10,0,0]→null`、`[]→null`、`null→null`、`[1,2,3,4,8,0,2,6]→50`、`[5,5,1]→60`、`[3,3]→100`；稀疏洞数组 `[10,<hole>,4,2,2]→20`；全部与 spec 表一致 |
| §7.3 `toFixed` quirks | `(0.349).toFixed(1)="0.3"`、`(0.35).toFixed(1)="0.3"`、`(0.25).toFixed(1)="0.3"`、`(70.05).toFixed(1)="70.0"→70`；与 spec 一致 |
| §7.3 mmShape 状态机 | 直调 `_noteMmShapeState` 复跑：alive@T0→since null/lastEval T0；curVs=69.999@+2s→since=T0+2000；gap16=60→清 null；gap16=59@+6s→since=T0+6000；同刻 NaN→清 null；act=0.29 恰线 alive；0.28 broken；now 回退忽略；同 now 先 alive 后 broken→since=T0+12000；全部命中 |
| §7.3 strict 谓词 | `curVs=75` 恰线 alive；gap74.99 broken；六键恰线（75/1.25/1.0/50/50/75）全 alive；与 spec 一致 |
| §7.4 organic 谓词/latch | GOOD 真；`firstBlockBuySupplyPct=25` 假、24.99 真；`currentVsLaunchPct=300` 真、300.01 假；`tradedBlkCount=70` 真、70.01 假；`riseSpeed=null` 假；`factors=null` 假；latch：null factors@T0→null 且 lastEval=T0；match@T0→0；match@T0+29994→0；no match@T0+30005→0.01；backdate T0-1→null 不推进；Infinity→null；round `1234→1.23`、`5655→5.66`、`1005→1`；全部命中 |
| §7.4 dip | 110→96 触发 `dropPct=-12.727…`、`dipTriggerDropPct=-12.73`、`dipPreHighMcap=110000000000`；读点 T0 与 T0+15000 active=1、T0+15001 active=0 且 state 仍存；`now=NaN` active=1、shakeoutReclaim=0；回弹 100→4.17；收复 110→reclaim=1 且 holdUntil=T0+63000，holdUntil 仍 1，holdUntil+1→0；全命中 |
| §7.5 EPR ex1–ex4 | 与 spec 全部一致：首峰 upLeg 0.1/wave 100；t+5s `mdd=20.00`、upLeg 0.1 锁存、B 入堆；t+10s 新峰 `upLeg=0.5`、deque `[[5000,8e-9,1,0.1,0],[10000,1.2e-8,2,0.3,0]]`、wave 3/3；t+11s A 卖 `mdd=16.67`、wave=66.7、netA=0 |
| §7.5 EPR ex5 defer 逆序 | 价格段后 pending=2、build wave=null、upLeg=0.1；apply t2 后 pending=1/members=[]/stillLong=0/heap=1；apply t1 后 pending=0/members=[`0xa`]/wave=100；与 spec 一致 |
| §7.5 EPR ex6 heap 晋升 | 逆序 apply 后 members=[b,a]、heap=[[c,bn12]]、buyers=2/long=2/wave=100；t4 新峰直接入集+晋升 C → members=[b,a,c,d]、buyers=4/long=4/wave=100；A 卖半仓 long=4，全卖 long=3/wave=75（spec 数值例中 A 初始 token_amount 更大，语义一致） |
| §7.5 EPR ex7 数据面 | 校正探针（属对象字段可带 `price_outlier`）后：t0 buy 0.1→seq 1/cumBuy 0.1/net 100；dust 0.0005→不变；`price_outlier:true`→不变；`bnb=0.001` 恰线入数据面（新票 seq1/cumBuy0.001；接在 0.1 后 seq2/cumBuy0.101）；`price=0` 不入；defer dust pending=0；与 spec 一致（§7.5#7 写法歧义见 §2 B4） |
| §7.5 ex8 `_eprTickKey`/`_eprKeyCmp` | `t|0xabc|3`、`t|0xabc|`、`b|5|3`、`f|||1700000000000|sell|0.5|0`、`b|0|0`；`cmp(K1 bn10,K2 bn9)=1`、`cmp(K2 ts200,K3 ts150)=50`、`cmp(null,K1)=-1`、`cmp(null,null)=0`；全命中 |
| §7.5 ex9 `postPeakLowAgeSec` | 有低点 T0+2000：build T0+2000→0、T0+2750→0.75、T0+1999→0；命中 |
| §7.6 postPeak（真实 tick） | t0 首峰：postPeakBuyBnb=0、shares null/null、secVol=[0.1]；t+1..+5s（+5s block 1 chainLate）：0.259 / 30.5 / 66.67 / liq=20，secVol=[0.1,0.079,0.5,0.08,0.1,0.2]；+6s 新峰 reset 四计数 0；+600s 0.5 计入（secVol len=601, sec600=0.5）；+601s 不计（len 仍 601）；build(T0+601000).postPeakLiqPct=40；全命中 |
| §7.7 市场主场景 | T0=1758900000000 对齐；snapshot @T0+5s 逐字段与 spec 完全一致（`flowBuyBnb=1.4, flowSellBnb=0.2, totalBnb=1.5999999999999999, tradeCount=4, activeWallets=3/buyers=3/sellers=1, avg=0.39999999999999997, bnbPerWallet=0.5333333333333333, fedAgeMs=4000`）；同分钟 memo 冻结（新 tick 9 后仍 1.4）；下一分钟解冻 buy=10.4/n=5/wallets=4；一致 |
| §7.7 边界 | newborn 60m 恰/±1；负龄入册；cohort 10m-1/10m/40m/40m+1；death 539999/540000/540001；rocket/youngMean（3 票 100/50/0 → 1/3、49.99999999999999、death 0）；flowBsRatio 0.99→null、1.0→0、0.3/1→0.3；bnb=0 tick → n=1/w=1/buy=0/avg=0/bpw=0/bs=null；11 槽环（min12 buy=1.0999999999999999，min13 窗内旧分钟 5.0→5.999999999999998，min14 窗外旧分钟 7.0 丢弃→5.899999999999998）；TTL 65m 恰 size=1 / +1 size=0；birth 40m size=1 / 41m size=0 且 fedAge 仍计；feed on 无 tick 快照零/null 组合；全部命中 |
| §7.7 defer+memo | `processTick(deferWallet:true)` emit：wallets=0/buy=0.3/n=1；`applyWalletTick` emit：wallets 仍 0（同分钟 memo 冻结）；同分钟 build wallets=0；下一分钟 build wallets=1；与 spec 一致 |
| §7.8 `getFactorKeys` feed-on memo | `Date.now=T0`、feed on 下先 `getFactorKeys()`（490 键）→ 新 tick 同分钟 `computeMarketSnapshot(T0+2000)` 返回冻结空快照（newborn=0,buy=0,n=0,w=0）；证实探针写 memo 副作用 |
| §4.6.2 负 mk 边界（spec 错误实测） | `fa._marketOnTick('x', -1, true, 0.1, 1e-8, true, 'w')` 抛 `TypeError: Cannot read properties of undefined (reading 'k')`（`ringFlow[-1]` undefined）；`ts=1000`（mk=0）时 `_marketOnTick` 写入 slot（k=0）但 `computeMarketSnapshot(1000)` 因 `s.k>0` 排除，flow/count/wallets 全 0 |
| §2.3 `-0` 断言反例 | 构造 EPR 新峰净额 `-6e-8`：`parseFloat((0.004-0.00400006).toFixed(4)) = -0`，实测 `upLegNetBnb` `Object.is(-0)===true`（JSON 序列化为 0）；spec §2.3「parseFloat(toFixed) 路径产 +0」不成立 |
| `_clsTicks`/`_maintainCls` 属主（源码 + 各 spec 核对） | 当前 T4a Rust 仅 `lib.rs` 存 `maintain_cls` 标志、`state.rs` 预留字段，`process_tick.rs` 无任何写点；JS 步 34.5/37 在 T4a/T4b/T4c/T4e spec 中分别被标为 `[T4c/OPB]` / `[T4g/OPB]` / `(T4g)` / 「不属 T4c→T4a/T4g 负责」，而 T4g spec 未认领（见 B3） |

### 0.3 独立运行 JS 单测锚（20 个文件，串行）

| 测试 | 实跑结果 | 与 spec §9.3 声明 |
|---|---|---|
| `_test_mm_shakeout_reclaim.cjs` | 11/0（exit 0） | 一致 |
| `_test_mm_shape_monitor.cjs` | **97 通过 0 失败**（exit 0） | 一致（但 D 段实际 D1–D14，spec 写 D1–D11，见 §3） |
| `_test_mm_strong_shape_lost.cjs` | **71 通过 0 失败**（exit 0） | 一致（B/C 行为、D 归 M3） |
| `_test_organic_shape_memory.cjs` | 24/0（exit 0） | 一致（A–L 行为可重放；K 为源码锁；M–O 归 M3） |
| `_test_early_pullback_hold_refined_factors.cjs` | 16/0（exit 0） | 一致 |
| `_test_mm_post_peak_dry_arm.cjs` | 11/0（exit 0） | 一致 |
| `_test_mm_post_peak_small_buy_dominant_arm.cjs` | 16/0（exit 0） | 一致 |
| `_test_mm_burst_then_dry_arm.cjs` | 28 通过 / **10 失败（exit 1）**；失败恰为 A6/C2/C3/C4/D4/D8/D9/D12/E1/F1 | 一致；B1–B8 全绿 |
| `_test_market_regime.cjs` | 73/0（exit 0） | 一致（S0–S10 全行为锚） |
| `_test_market_newborn_hot_arm.cjs` | 8 通过 / **3 失败（exit 1）**；失败恰为 B1/C1/C2 | 一致；A1/A2/B2–B6/C3 绿 |
| `_test_t429_momentum_types.cjs` | 19/0（exit 0） | 一致（E1 行为锚） |
| `_test_mm_late_type.cjs` | 20/0（exit 0） | 一致（dip 仅条件真值表） |
| `_test_mm_early_organic_absorption.cjs` | 18/0（exit 0） | 一致 |
| `_test_epr_absorption.cjs` / `_arms` / `_combo` | 28/0、25/0、19/0 | 一致（均无 processTick/buildFactorMap，非 FA 行为） |
| `_test_early_pullback_hold_refined.cjs` | 13/0（exit 0） | 一致 |
| `_test_fourmeme_fa_factors.cjs` | 42/0（exit 0）；确实调用 `git show 7cbbdee` | 一致（Rust fixture 不得依赖 git show） |
| `_test_backtest_trigger_factor_subset.cjs` | 18/0（exit 0） | 一致 |
| `_test_tiny_buy_crowd_arm.cjs` | 38/0（exit 0） | 一致（不属 T4g 行为重放） |

### 0.4 低速/慢路径与 subset 实测（spec §2.3/§3.5/§5）

| 探针（空 state 或带状态） | 实测 |
|---|---|
| 慢路径 `_buildFactorMap(st, now, {neededKeys:[]})` | 30 键在场、`secSinceOrganicShape` 缺席（与 §2.3 一致） |
| 慢路径 `neededKeys=['postPeakLiqPct']` / `['marketNewbornCount1h']` / `['postPeakBuyBnb']` / `['mmShapeBrokenSec']` | 均 30 键在场、仅 sec 缺席；market/EPR/dip 默认值（空态）与 §2.3 描述的表面值一致 |
| **慢路径 dip 带活跃事件**（110→96；`neededKeys=['dipActive']` 或 `['dipPreHighMcap']`） | **5 个 dip 键全部输出实值** `{dipActive:1, dipPreHighMcap:110000000000, dipTriggerDropPct:-12.73, dipReboundPct:0, shakeoutReclaim:0}`；仅整组未请求（`[]`/`['tokenAgeSec']`）时才全部为默认 0/null |
| **慢路径 EPR 带峰**（t0 buy + t+5s 跌价；`neededKeys=['upLegNetBnb']`/`['waveBuyerStillLongPct']`） | **5 个 EPR 键全部输出实值** `{postPeakLowAgeSec:0, rebound:0, mdd:20, upLegNetBnb:0.1, waveBuyerStillLongPct:100}`；整组未请求时全 null |
| 慢路径 market（feed on，请求任一键 vs 不请求） | 请求 1 键 → 14 键全实值（buy=0.3,n=1,w=1…）；不请求 → 14 键全 null（与 §5.4 一致） |
| subset `_buildSubsetFactorMap` 请求 `['secSinceOrganicShape']` | 13 键 = 本键 + 12 依赖（全实值按 need 逐键写）；请求 `['dipActive','marketNewbornCount1h']` 仅返回这 2 键；请求未知键 `{}`；请求非 fast 键直接调 subset 返回 `{}`（公共入口会走慢路径） |
| 慢路径 `neededKeys=['secSinceOrganicShape']` | 31 键全在场（sec + 12 依赖实算 + 其余默认）；不含本键 → 30 键、sec 缺席（与 §4.3.3 一致） |

### 0.5 跨路径（direct vs defer）实测反例

| 场景 | 实测 |
|---|---|
| mmShape（token `0xm`，created T0-60000、supply 1e9、flap；4 tick：blocks 100–103，price 1e-8→1.05e-8→0.9e-8→0.85e-8，bnb 0.05，ts T0..T0+1500 每 500ms；direct `processTick(t,{})`；defer `processTick(t,{deferWallet:true})`+`applyWalletTick(t,{})` 正序/逆序；末次 `buildFactorMap('0xm',T0+2000)`） | **direct**：`_mmShapeBrokenSinceMs=T0+1000`, `brokenSec=1`；**defer 正序**：`since=T0+1500`, `brokenSec=0.5`；**defer 逆序**：`since=T0+2000`, `brokenSec=0`。同事件集、钱包全部回推、同 `now` 最后 build 仍不同 |
| organic（`_test_organic_shape_memory` 的 8 块真实 tick 流，ROUTER=`0x968999…8341`，created T0、supply 2e9；direct 与 defer 均 emitFactors 默认 true；末次 `buildFactorMap(TOKEN,T0+20000)` 非命中帧） | **direct**：`_organicShapeLastMs=T0+4100`、`secSinceOrganicShape=15.9`；**defer 正序**：同 direct；**defer 逆序 apply**：`lastMs=null`、`sec=null`。即使全部 wallet 已 apply，终态仍不同 |
| market defer+memo（§7.7 场景） | 同分钟 defer 价格段 emit 冻结 memo 后，`applyWalletTick` 与同分钟 build 的 `marketActiveWallets10m` 仍 0；下一分钟才 1；direct 同 tick 集 wallets=1（spec §1.4-#10 已记，§2.5 已标路径相关） |

### 0.6 当前实现/契约状态（支撑跨切片结论）

- 093732b3..HEAD 仅有 T4a 已提交实现（`rust/crates/richer-fa`：T4a 38 键 + 23 渐进键 = 61 键；`lifecycle.rs:389` 对 `build_trigger_factor_map(neededKeys≠None)` 返回 `FaError::UnsupportedNeededKeys`；`process_tick.rs` 无 `_clsTicks`/market/EPR/dip 写点）。
- 工作树有并行会话未提交的 T4b 文件（`activity.rs` 等）；T4c/T4d/T4e/T4f/T4g/T4h/T4i 的实现均未落地。
- T4e spec 在审阅期间落盘（commit `b0ccbfe6`），其 §1.1/§4.3（L473）明确 `blockGapLe1Pct16`、`bundle2WalletBnbSharePct`、`firstBlockBuySupplyPct`、`launchBundleClusterSharePct` 等归 T4e，且声明 `_ORGANIC_SHAPE_DEPENDENCY_KEYS` 含 4 个 T4e 键；T4e §5.1（L480/L500/L510）槽位表把 EPR/市场/峰后等标 T4g（与 T4g 一致）。
- T4a `now_ms: i64` 契约：T4a spec L149/L1140/Q3；Rust `lifecycle.rs:30,252,351,396` 均为 `i64`；`FaTick.timestamp: Option<i64>`（types.rs:309）。

---

## 1. 已核对一致（无需修改的部分）

1. **键清单 / sha / 矩阵 / 切片互斥**：§1.1、plan §5.2、JS `getFactorKeys()`、`pointtype-arm-matrix.json` 31 键完全一致；与 9 切片零重叠；全量 490 sha 一致；§5 逐键表 1–31 与 §1.1 同序同键。
2. **空态与默认值**：完整路径 31 键全在场，精确 7 个 0 + 24 个 null（§5.4、§7.1 实测一致）；`getFactorKeys` 空实例 490 键（feed off）。
3. **常量与 state 初值**：§0/§3.1/§3.2/§4 中的 dip（15000/15000/60000/-12/300000/60000）、postPeak（600/0.08/0.1）、market（3600000/3900000/100/540000/11/1/2400000）、EPR（0.001/180000）、organic 阈值、mmShape 宽松/严格线（60/1.0/0.29/40/40/70；75/1.25/1.0/50/50/75）、state 初值（`_secVol=[]`、`_postPeak*=0`、`_dip*=null/[]`、`_mmShape*=null`、`_organicShape*=null`、EPR 全字段、market 单例默认）逐项与 JS 一致。
4. **dip / shakeout**（§4.1）：`_updateDipState` 写点队列（pop `<=`、shift 严格 `>`）、15s episode/60s cooldown 严格 `>`、`-12` 含等线、trough/rebound、shakeout 收复 `>=` 前高/60s hold（`ts > holdUntil` 才清）/5min 严格 `>`/新触发覆盖旧 shakeout、读点 `now` 非有限保留、`shakeoutReclaim` 独立于 dip 存活、totalSupply 守卫、subset 逐键 `need` 门控 —— 全部与源码/实测一致。
5. **mmShape**（§4.2）：两纯函数三态（全有限+各线 `<` 破位+curVs 下沿；缺失/NaN/Inf/字符串/null→null）与 `mm-shape-monitor.js` 逐行一致；宽松/严格状态机（非有限 now return；`now < lastEval` 跳过；alive true/null 清 since；false 首次锁存；同 now 重评 last wins；严格独立字段）与源码一致；`_mmShapeBrokenSecAt` 边界 349/350/250/70050ms 实测一致；完整推进 / slow 只读 / 同 ts re-eval 语义正确。
6. **organic**（§4.3）：14 子句/12 唯一键顺序与阈值（含 `firstBlockBuySupplyPct < 25` 严格）、`_finiteNum` 守卫、`_ORGANIC_SHAPE_DEPENDENCY_KEYS` 顺序、latch 单调水位/永不清零/非有限 now 不变状态/先 latch 后读键/Math.round 舍入（1234/5655/1005ms）、slow 含本键并入 12 依赖并发射 vs 不含缺席、subset `_wantOrganicShape` 物化 12 依赖 —— 全部正确。
7. **EPR**（§4.4）：`_eprChainKey`（空串/非数值→缺、bn/li 双有限才用链坐标）、`_eprKeyCmp` 公式（含 null 规则与混合回退 ts/seq；方向措辞见 B4）、`_eprTickKey` 五种实测样例、堆 push/pop 算法与实际 0-based 实现、`_eprSyncWaveMembers` 惰性跳过与晋升、`_eprOnPriceRow`（seq 先增/cum 先累计、deque 单调递增 `>=` pop/180s 严格 `<`、首峰/严格新峰/严格更低低点、wb=dq[0]、upLeg round4、相等高低不刷新）、`_eprOnWalletRow`（lower wallet、firstBuyKey 只买且严格更早才更新、成员/入堆分支、tokenAmount>0 delta、wasLong/nowLong 增量）、`_earlyPullbackHoldFactors` 五键公式与 null/NaN 语义、pending 登记/出队/去重/pendingCount>0 wave=null、数据面三值 outlier 规则与尘线 —— 全部与源码及 §7.5 数值例一致。
8. **postPeak**（§4.5）：`postPeakLiqPctOf`（argmax 严格 `>` 并列取早、after 只取 `>0`、偶数中位均值、非数组 null、round2）、`_secVol` 写点（`bnbAmount>0`、`Math.floor((ts-firstTickAt)/1000)`、`0..600` 闭、稀疏、`||0`）、`_postPeakBuy*` 条件与 `<0.08`/`<0.1` 严格线、600s 闭端、round4/round2 标量、BnbPct 双守卫 vs CntPct 单守卫、`postPeakLiqPct` 的 `_need` 门控、两峰值口径独立（逐秒成交额峰 vs 可靠价全时峰）—— 全部正确（§7.6 实测逐值一致）。
9. **市场截面**（§4.6）：`_marketRegisterBirth`（startedAt 先设、registry.has 守卫、birth>0、40m 注册门、负龄可入册、原始大小写 key、prune 复活不重计）、`_marketBucket`（`mk%11`、`slot.k===mk` 复用、旧分钟 null、新分钟清零）、`_marketNoteWallet`（lower、mask 1/2/|、插入序）、`_marketOnTick`（flow/count 全量含 bnb0、钱包可空、`rec.lastTs=ts` 无 max、firstPrice 首可靠冻结、`rel > peakRelPct` 首价 null quirk、FIFO 65m `<=` 写时裁）、`_marketOnWalletTick`（只补 mask 不动 flow/n）、`_getMarketSnapshot`（memo `snapMinute===mk && snap`、cohort/newborn/rocket/death/retSum 顺序、`s.k>0 && mk-s.k<11` 含未来槽、集合并集、totalBnb/avg/bpw/flowBsRatio 分母与 null、minCohort 门槛、14 键映射 raw）—— 全部正确；§7.7 主场景/边界/环/TTL/注册门/defer+memo 全部复现。`setMarketFeedEnabled` 三态与共享单例语义一致（Rust `SharedFaState` 已有同款 setter 语义）。
10. **槽位顺序**：processTick 中 `_marketRegisterBirth`(首 tick firstTickAt 后)、`_secVol`(流量后)、EPR 价格行/pending(priceOutlier/priceReliable 后、wallet 段前)、`_updateDipState`(L2861 push 后/L2870 块链前)、`_postPeakBuy*`(priceReliable 块后、`_recentTicks` 前)、`_marketOnTick`(cls 后、quiet 前)、`applyWalletTick` 中 `_marketOnWalletTick`→EPR pending 出队→`_applyWalletAggregation` 顶部 `_eprOnWalletRow`、末尾 `_buildFactorMap` 尾部 mmShape→strict→organic —— 与 JS 及 T4a/T4b r3/T4c/T4e spec 的精确交错序一致。`_postPeakReset` 归 T4c（清零+局部信号）由 T4a 步 34.6、T4c §1.3/§5.3(h)、T4g §1.3/§6.2 三方一致（Lead ledger 签字待补）。
11. **`_test_*` 锚点事实**：§9.3 表 20 个文件计数、段号（除 D 段小偏差）、基线红清单与原因（`_test_mm_burst_then_dry_arm` 10 项、`_test_market_newborn_hot_arm` 3 项）、`_test_fourmeme_fa_factors` `git show` 依赖、`_test_epr_absorption*` 非 FA 行为、`_test_mm_late_type` 不驱动 dip 状态机、`_test_organic_shape_memory` H/I/J 依赖、`_test_mm_shakeout_reclaim` A4 subset 依赖——均实测属实。
12. **fast/cheap 归属**：25 / 11 键与 6 个非 fast 键清单、organic 12 依赖全在 fast、`TRIGGER_CHEAP_KEYS` 静态导出 108 键——实测一致。
13. **停用服务/依赖**：T4g 无叙事/Jev/GMGN/作弊/FP 注入投影；Cargo 依赖仅 `richer-core + serde + serde_json + indexmap`；`mm-shape-monitor` 只迁两谓词可避免 `market-maker-types` 依赖；无 DB/网络/系统钟需求；`_secVol` 稀疏洞与 null 在 T4g 逻辑等价（已实测）。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1（高）跨切片前置排期与验收范围未定：T4g 大量 fixture/行为锚依赖尚未落地的 T4b/T4c/T4e/T4i 与 T4c reset 信号

**位置**：spec §1.3 L87–98、§1.4-#4 L105、§6.1 L1052–1066、§9.1 L1237、§9.2 L1260–1269（尤其 mmshape/organic/postpeak/neededkeys/defer-order/random）、§9.3 L1278–1293、§9.5 L1337/L1339/L1341–1346。

**问题与 JS 实测反例**：

1. **mmShape 完整 build 推进**：6 键判据中 T4e 占 3 键（`blockGapLe1Pct16`/`bundle2WalletBnbSharePct`/`bundle2WalletBnbShareWinPct`）、T4b 占 `actTotalBnb`、T4c 占 `currentVsLaunchPct`，T4a 仅 `tradesPerSecSinceLaunch`。T4g 单独实现时这些键不在因子表 → `isMmShapeAliveLoose` 得 `undefined` → 返回 `null` → `_mmShapeBrokenSinceMs` 被清零。JS `_test_mm_shape_monitor.cjs` E2–E5（真实 tick）断言 E3 `st._mmShapeBrokenSinceMs === T0+10000`、E4 `build(T0+14000).mmShapeBrokenSec===4`，T4g-only 会得 `null`/`0`；spec §9.2 `fa-t4g-mmshape-001` 的「全量 build … defer 同 ts 两次 build 钱包段后重评」不可闭环。
2. **organic 完整 build**：12 依赖键全来自 T4a(3)/T4b(2)/T4c(3)/T4e(4)。`_test_organic_shape_memory.cjs` B1 真实 tick 断言 `secSinceOrganicShape===0` 且 `_organicShapeLastMs===NOW`；T4g-only 缺 9 个依赖 → `_isOrganicShapeMatched` 恒 false → `null`/lastMs 恒 null。H1/H2/I1/J1 同。
3. **峰后买入三键**：`_postPeakBuyBnb` 累计依赖 T4c 峰链写 `_relHighestPriceBnb` 并产出同 tick `_postPeakReset`。T4g-only（无 T4c）时 `_relHighestPriceBnb` 恒 0 → 条件永不满足 → `postPeakBuyBnb` 恒 0；例：JS t0 reliable buy 0.1 + 后 t1 buy 0.2 → JS 0.2（T4c 首 tick 置峰、t1 计），T4g-only 0；若按 §1.4-#4 用 patch 种 `_relHighestPriceBnb>0`，则 t0 也会被计入，且「新峰清零/首峰不计」无法通过 patch 局部 bool 复现。`fa-t4g-postpeak-001`「新峰清零」与 §9.5 item 9「reset 同 tick 排除」在 T4c 未落地前不能作为 T4g 端到端验收项。
4. **slow / subset / cheap 路径**：T4a `build_trigger_factor_map(neededKeys≠None)` 当前直接 `Err(FaError::UnsupportedNeededKeys)`（`rust/crates/richer-fa/src/lifecycle.rs:389`）；subset/慢路径/cheap 调度由 T4i 拥有（T4g §1.3 L96 自认）。但 §9.2 `fa-t4g-neededkeys-001`、`fa-t4g-organic-001`（H/I/J）、`fa-t4g-mmshape-001`（slow 只读）及 §9.3 A4/C1/H1/D1 重放都要求 slow/subset/cheap 已实现。
5. **`getFactorKeys` 231 键门槛**：§9.1 L1237 / §9.5 item 2 L1337 写「T4g 验收时 Rust=231 键（T4a∪T4b∪T4c∪T4g）」，该数只有在 T4b、T4c 的 Rust 实现均已落地时才成立（61 + T4c 增 57 + T4b 82 + T4g 31 = 231）；T4c 若仅 spec 未实现则当前 Rust 为 61（或加 T4b 82 = 143；加 T4g 31 = 174/92）。
6. **T4e 依赖签字**：T4e spec 已于审阅期间落盘（`b0ccbfe6`），与 T4g 在 EPR/市场/峰后槽位一致，且其 §1.1/§4.3（L473）明确 T4e 提供 organic 4 键与 `blockGapLe1Pct16`（mmShape 3 键）；但 T4g §6.2 交叉所有权表没有 T4e 行、未把 T4e 列为验收前置或要求 T4e/T4g 互签。§10 关联文件也未列 T4e spec。

**正确期望 / 修改要求**：

- 在 spec 新增「排期前置与验收分工」一节（参照 T4c QA N10 / T4b B3 处理方式），明确二选一并写死：
  - **(A) 顺序门禁**：T4g Rust 实现/验收排在 T4b、T4c、T4e、T4i 落地之后；列出前置清单（T4b：`actTotalBnb`/`gmgnRouterBuySharePct`；T4c：`currentVsLaunchPct`/`tradedBlkCount`/`minMaxBlockSpan`/`_relHighestPriceBnb`/`_postPeakReset` 信号；T4e：mmShape 3 键 + organic 4 键；T4i：`needed_keys`/subset/cheap/fast list；T4h 投影块位置）与集成门禁 fixture。
  - **(B) 独立验收范围**：T4g 本片验收只含不依赖其它切片的部分（`fa-t4g-default-001` 空态、`fa-t4g-dip-001`、`fa-t4g-epr-001`、`fa-t4g-postpeak-001` 的 `_secVol`/`postPeakLiqPct`、`fa-t4g-market-001`、直接调用 op 的 mmShape/organic 状态机与谓词、`_eprTickKey`/`_eprKeyCmp`/`postPeakLiqPctOf` 纯函数、state 白名单）；把 mmShape/organic 完整 build 推进、`_postPeakReset` 清零、slow/subset/cheap、§9.3 E2–E5/B1/H/I/J/A4/C1、231 键 `get_factor_keys` 显式标为 T4b/T4c/T4e/T4i 集成门禁（或注明用 `patchTokenState`/直接 helper 测试的最小范围与不可测项）。
- §9.2 逐条标注 scope（哪些 fixture T4g 独立可录、哪些依赖前置）；§9.5 item 3/4/11 按 scope 拆开。
- §6.2 增加 T4e 行（签收 T4e/T4g 依赖键归属与槽位），§10 补 T4e spec 路径；Lead 在 ledger 记录 T4g 前置与 `_postPeakReset` 归 T4c 签字。

---

### B2（高）慢路径组值语义写错：dip / EPR 是「整组任一请求即全组实值」，不是默认/null

**位置**：spec §2.3 L169；§5.1 L993–997；§5.3 L1015–1021；§3.5 L380–394；对照 T4i spec §6 行（"组内是否按单键过滤以代码为准"）。

**JS 事实（探针 §0.4）**：

- 慢路径（`opts.neededKeys≠null`）下 `_needAny(_DIP_FACTOR_KEYS)`：**只要任一 dip 键在有效键集中**，`_buildFactorMap` 就计算全部 5 个标量并全部发射（无逐键 `_need`）；仅当整组都不在请求集时 5 键才取默认 0/null。实测带活跃 dip 事件（110→96）：
  - `neededKeys=['dipActive']` → `{dipActive:1, dipPreHighMcap:110000000000, dipTriggerDropPct:-12.73, dipReboundPct:0, shakeoutReclaim:0}`（4 个未请求键也是实值）；
  - `neededKeys=['dipPreHighMcap']` 同样全 5 键实值；
  - `neededKeys=[]` / `['tokenAgeSec']` → 全默认值 `0/null`。
- 慢路径 `_needAny(_EARLY_PULLBACK_HOLD_FACTOR_KEYS)`：**任一 EPR 键被请求** → `_earlyPullbackHoldFactors` 返回 5 个实值并全部发射；整组未请求才是 `_EARLY_PULLBACK_HOLD_EMPTY`（全 null）。实测带峰：`neededKeys=['upLegNetBnb']` 或 `['waveBuyerStillLongPct']` → 5 键全实值 `{postPeakLowAgeSec:0, reboundFromPostPeakLowPct:0, maxDrawdownFromPeakPct:20, upLegNetBnb:0.1, waveBuyerStillLongPct:100}`；`[]`/`['tokenAgeSec']` → 全 null。
- 对照：market 14 键在 §5.4 已写对「任一请求→14 键全实值」；`postPeakLiqPct` 是单键 `_need`（未请求→null）；`secSinceOrganicShape` 未请求→缺席；subset 才是逐键 `need(k)` 过滤。

**现文问题**：§2.3 L169 把慢路径写成「EPR 5 键以 `_EARLY_PULLBACK_HOLD_EMPTY` 的 null 在场；dip 5 键以空态默认值 ... 在场」，未限定「整组均未请求时」，易被实现为逐键占位；slow 对拍（`fa-t4g-neededkeys-001`）会全红。

**正确期望**：改为「dip/market/EPR 三组均为组级 all-or-nothing：整组未请求时各取默认/null；组内任一键被请求时整组按真实状态计算并全量发射（无逐键过滤）。逐键过滤只存在于 subset 路径（`_buildSubsetFactorMap` 的 `need(k)`）与 `postPeakLiqPct` 的单键 `_need`、`secSinceOrganicShape` 的条件发射」。§5.1/§5.3 相应注明，并在 fixture 中增加「带状态 + 只请求组内一键」用例（dipActive / upLegNetBnb 各一条）。

---

### B3（中高）`_clsTicks`/`_maintainCls` 轨迹与 `_relHighestPriceUsd`/afterFirst9s 缺属主

**位置**：T4g spec §3.3 L311（step 11 内「L2971–2973 cls `_relHighestPriceUsd`（_maintainCls，保留位）」）、L330（step 14「L3104–3117 `_clsTicks`（_maintainCls）」）、§1.2 L78–83（方法清单未列）、§1.3 L89–98（未分配）、§8 L1220（仅写 OPB 为停用服务、无投影）；对撞：

- T4a spec L658「34.5 `[T4c/OPB]` cls 轨迹（`_maintainCls`：`_relHighestPriceUsd`、afterFirst9s 族）」、L665「37. `[hook→T4g/OPB]` `_clsTicks` push + `_lastBigTickAt` + `_pruneClsTicks`（仅 `_maintainCls`）」；
- T4b spec L992「`_maintainCls` 轨迹（T4g）与本片 T4b 状态独立」；
- T4c spec L135/L462「`_relHighestPriceUsd`（L2971–2973，`_maintainCls` 路径）不属 T4c 键，T4a/T4g 负责」；
- T4e spec L1575「`_maintainCls=false` 不影响 T4e 键/写点（T4e 不写 `_clsTicks`）」；
- plan L25/L508「`maintainClassifierTracks=true`（缺省）维护 `_clsTicks`/`_lastBigTickAt`/`_relHighestPriceUsd`/`afterFirst9s` 族；`maintainClassifierTracks:false` 的跳过量须逐项一致；默认 true 时相关行为对拍须覆盖（clsTicks 裁剪、`_lastBigTickAt` 等）」。
- 当前 Rust T4a 只有 `lib.rs` 的 `maintain_cls` 字段与 `state.rs` 预留字段，`process_tick.rs` 无任何写点（grep `maintain_cls|_cls_ticks|_prune_cls` 仅命中 lib.rs/state.rs）。T4g §9.1 item2 ALL_STATE_FIELDS 也未列这些状态字段。

**问题**：其它四份 spec/plan 都把 `_maintainCls` 轨迹推给 T4g，而 T4g spec 只在 processTick 步骤表里出现无属主的步骤（11 的 cls 子步、14 的 `_clsTicks`），§1.2/§1.3/§9.4 均未认领，造成 T4a→T4g 交接空洞：若 T4g 不实现，则默认 `maintainClassifierTracks=true` 下 `_clsTicks/_lastBigTickAt/_pruneClsTicks/_relHighestPriceUsd/_afterFirst9s*` 行为与 JS 永久不一致（计划/QA 要求的跳过量对拍无从落地）。

**正确期望**：Lead 二选一并写进 spec：(a) T4g 显式认领 `_maintainCls` 轨迹（列出 `_pruneClsTicks`/`_clsTicks` push/`_lastBigTickAt`/`_relHighestPriceUsd`/afterFirst9s 方法、state 字段、config 门、单测/fixture（含 `maintainClassifierTracks:true/false` 跳过量）并加入 ALL_STATE_FIELDS 白名单与 Rust encode 清单）；或 (b) 明确归其它切片（如 T4a/OPB 侧）并同步修订 T4a/T4b/T4c/T4e spec 与 plan，T4g 从步骤表移除对应实现义务（只保留 slot 注释）。

---

### B4（中）边界 / 方向 / 计数 / 数值事实错误（会被实现者与 fixture 当 oracle）

| # | 位置 | 现文 | JS 实测 / 事实 | 正确期望 |
|---|---|---|---|---|
| 1 | §4.4.2 L650 | 比较返回 `a-b` 的符号（**≥0 表示 a 不晚于 b**） | JS 注释 L7032 与实测：`cmp(K1 bn10,K2 bn9)=1`（a 更晚），`cmp` 为 `a-b` 符号，`≤0` 才表示 a 不晚于 b | 改为「`≤0`（含 0）表示 a 不晚于 b；>0 表示 a 晚于 b」，Rust `Ordering`/`i8` 符号一致 |
| 2 | §4.6.2 L892（对照 L884） | 若 mk 为负：`slot.k` 0 falsy → 覆盖 `slot.k=mk`（负），snapshot `s.k > 0` 排除 | JS `mk % 11` 余数同被除数 → `ringFlow[负下标]` 为 `undefined` → `slot.k` 抛 `TypeError: Cannot read properties of undefined (reading 'k')`；实测 `_marketOnTick('x', -1, …)` 抛错。另 `mk=0`（ts∈[0,60000)）：`slot.k===0` 直接返回，数据写入 slot 但 `s.k` 恒 0 → snapshot 永远排除（实测 flow/count/wallets 全 0） | 负 mk 改为「JS 抛 TypeError（正常正数时间戳不可达；Rust 若保持不抛须登记 divergence 或按同语义返回错误）」；补 mk=0 quirk（写入但 snapshot 不计） |
| 3 | §2.4 L178 | `_eprPendingHeap` 二叉最小堆（数组物理下标，**1-based** 父 `(i-1)>>1`） | JS 为 **0-based** 数组：root 下标 0，父 `(i-1)>>1`，子 `2i+1/2i+2`（L7047–7078）；堆物理序在 state 快照可见（§9.1 要求保序） | 删「1-based」，改为「0-based 数组（root=0），父 `(i-1)>>1`」 |
| 4 | §1.3 L91/L93、§6.1 L1063 | T4e「mmShape 6 键中的 **4 键**」；L1063「T4e **其余 4 键**」；L91「organic 12 依赖键中 3 个属 T4c/T4e」 | mmShape 6 键归属实测（plan slices）：T4e 仅 **3** 键（`blockGapLe1Pct16,bundle2WalletBnbSharePct,bundle2WalletBnbShareWinPct`）+ T4a `tradesPerSecSinceLaunch` + T4b `actTotalBnb` + T4c `currentVsLaunchPct`（1+1+1+3=6；写 4 会变 7）；organic 12 依赖 = T4a 3 + T4b 2 + T4c 3 + T4e 4（T4e spec L473 亦确认 4 键） | 改「mmShape 6 键中 3 键来自 T4e」；L91 改「organic 12 依赖键中 T4c 占 3 个（另 T4e 4 个）」 |
| 5 | §4.1.2 L484 | `dipReboundPct` **可为负** | `_updateDipState` 先 `if (price < trough) trough=price` 再 `(price/trough-1)*100`，正常写点恒 `>=0`（trough 以上回弹正/持平 0）；仅 state 被外部 patch 才可能负 | 改为「正常写点恒 ≥0；读点 `(st.reboundPct \|\| 0).toFixed(2)`（若 state 被 patch 为负亦按 round2 输出）」 |
| 6 | §2.3 L171 | `-0`：「`parseFloat(toFixed)`/`Math.round` 路径产 +0；仅 market* 原始减法若出现 `-0` 用 `$jsNumber:"-0"`」 | 实测 `upLegNetBnb`：构造 EPR 新峰净额 `-6e-8` → `parseFloat((-0.00006).toFixed(4))` = **`-0`**（`Object.is(-0)===true`；JSON 序列化丢符号为 0）；`parseFloat((-0.00001).toFixed(2))` 亦 `-0` | 改为「round 路径在负数极小值落入 (-10^-d/2, 0) 时也会产 `-0`（尤其 `upLegNetBnb` 可负）；encode/compare 必须区分 `-0` 并用 `$jsNumber:"-0"`，Rust round4 必须保留 f64 符号（`jsnum::to_fixed`+`parse_float` 行为），不得用 `+0` 归一」；建议 fixture 加 `upLegNetBnb=-0` 用例 |
| 7 | §7.5 第 7 条 L1167 | 顺序写「t0 buy 0.1 → dust → outlier true → … → `bnb=0.001` 恰线 → seq 1，cumBuy 0.001」 | 实测：在 t0=0.1 流上再加 0.001 数据面行会得 `seq=2, cumBuy=0.101`、net 增加 tokenAmount；`seq 1/cumBuy 0.001` 只在**新票首行即 0.001 buy** 的独立子场景成立；`outlier true` 行「seq 1/cumBuy 0.1」也以先有 t0 0.1 为前提（孤立 outlier 行 seq=0/cumBuy=0） | 拆成明确独立子场景（每条标注是否基于 t0 0.1 基线），避免 fixture 写错期望 |

---

### B5（中）时钟契约冲突：T4a 已落 `now_ms: i64`，但 T4g 多处要求 non-finite / 非整数 `now` 语义与测试

**位置**：T4g spec §2.2 L153/L156、§3.1 L218–223（建议 `_mmShape*`/`_organicShape*` f64）、§4.1.2 L481、§4.2.2 L536–541、§4.3.2 L583–599、§4.4.5 L788、§9.2 L1259（dip「now 非有限读点 quirk」）/L1260（mmshape「NaN/null」）/L1261（organic「非有限 now」）、§9.5 item 5 L1340 / item 7 L1342；对撞：T4a spec L149「Rust：`now_ms: i64` 必传」、L1140「所有对外 API 显式 `now_ms: i64`」、Q3 L1189；Rust `lifecycle.rs:30,252,351,396` 均 `i64`、`FaTick.timestamp: Option<i64>`（types.rs:309）。

**问题**：`i64` 无法表达 `NaN`/`±Infinity`，也无法表达非整数 ms；但 T4g spec 大量描述并在 §9.2/§9.5 要求对这些 `now` 行为对拍（如 `dipActive` 非有限 now 保留事件、`mmShapeBrokenSec` 非有限 now 返回 0、organic 非有限 now 返回 null 不改状态、`postPeakLowAgeSec` NaN 传播、`computeMarketSnapshot` 缺省/NaN）。若按 T4a 契约实现，这些 fixture/单测不可录制；若改 API 为 f64，则破坏 T4a/T4b/T4c 已签契约与现有 27+ fixtures。

**正确期望**：明确二者之一并同步：
- (a) 公共 API 保持 `now_ms: i64`（与 T4a 一致）；T4g 内部核心 helper（`update_dip/note_mm_shape/note_organic/early_pullback_hold_factors/get_market_snapshot` 等）以 f64 参数实现并保留非有限/小数语义，非有限/非整数 `now` 只做**单元级**测试（不经 fixture op/公共 i64 API），§9.2 相应移除/改写「fixture 覆盖非有限 now」；state 中 `_mmShape*`/`_organicShape*` 用 `Option<f64>`（与 spec §3.1 建议一致）。
- (b) 若 Lead 决定公共 API 支持 f64 `now`，须修订 T4a/T4b/T4c spec、Rust 签名与全部既有 fixtures，并列入 ledger 变更。
- 同时修正 §3.1 对 `_mm_shape_*`「now 为 ms 整数」与 f64 建议的含糊表述，使类型决定与 API 一致。

---

### B6（中）§9.6 Q3 `getFactorKeys` 纯函数化默认与 T4a 已裁定/已实现契约冲突

**位置**：T4g spec §2.2 L156、§7.8 L1214、§9.1 L1237、§9.6 Q3 L1357；对撞：T4a spec §2.5 L178/Q2 L1188/L1189、T4a Rust `lifecycle.rs:395–419`（`get_factor_keys(&mut self, now_ms: i64)` 走探针 state + 完整构建 + preFilter skip；空实例 61 键 / 出窗 23 键），T4b/T4c/T4i 均沿用。

**问题**：Q3 默认写「首选：`get_factor_keys` 纯函数返回 490 键集，无模型侧副作用；对拍探针副作用…按 T4a §2.5 单独用例复刻」，但：
1. T4a Q2 已明确裁定「复刻探针行为；不得实现成纯静态键表（若将来改用需登记 divergence）」，现有 Rust 与 T4a 27 fixtures 已按此锁定；
2. 纯函数「无副作用」与同句「对拍探针副作用（preFilter 23 键+skipped；feed on memo）」自相矛盾；
3. T4g §7.8/§2.2 自己描述 feed-on 下 `getFactorKeys()` 写 market memo（实测 §0.2 已复现），若纯函数化该行为丢失，T4a §12 Q2 要求的 T4g 验收项消失；
4. 「纯函数返回 490」要求静态知道全部切片键（T4i 职责），在其它切片未落地前不可行。

**正确期望**：删除纯函数化首选，默认与 T4a Q2 一致：`get_factor_keys(&mut self, now_ms)` 走探针 state 完整构建（复用 preFilter）；T4g 只负责在其完整构建路径中实现 `_getMarketSnapshot(now)` 的 memo 写副作用，并由 `fa-t4g-*` 单列 feed-on 用例验证（调用前后 `computeMarketSnapshot` 冻结可观察）。490 键集合与 sha 由 T4i 最终锁定；231 键中间态按 B1 scope 处理。

---

### B7（中）跨路径终态断言有 JS 反例（mmShape / organic 终态不等价）

**位置**：spec §2.5 L191（mmShape「终态（若同事件集且钱包段全回推后再 build 同 now）可一致」）、L192（organic「终态（同事件集 + 同 now 最后 build）与直推逐步按 `(ts, factors)` 序列一致」）、§9.2 L1266（defer-order「终态同 now 一致项」）、§9.5 item 3 L1338、item 6 L1341 / item 7 L1342。

**JS 实测反例（§0.5）**：

1. **mmShape 终态不同**（同事件集、同 now、全部钱包已 apply、最终 build）：direct `since=T0+1000, brokenSec=1`；defer 正序 `since=T0+1500, brokenSec=0.5`；defer 逆序 `since=T0+2000, brokenSec=0`。原因：defer 价格段 emit 与 wallet 段 emit 的 factors 序列与 direct 不同（钱包段依赖键如 `bundle2WalletBnbSharePct/WinPct` 在价格段尚未到位），`_mmShapeBrokenSinceMs` 首次锁存时刻不同且不会重置；即使同事件集钱包全回推后同 now build，历史锁存仍不同。
2. **organic 终态不同**（8 块真实 tick 流；最终 build 在非命中帧 `T0+20000`）：direct（每 tick emit）`_organicShapeLastMs=T0+4100, sec=15.9`；defer 正序同；**defer 逆序 apply** `lastMs=null, sec=null`（`now < lastEval` 守卫跳过旧 ts 的 wallet build，丢掉了匹配帧）。§2.5 已说「乱序回推且 ts 更早时被守卫跳过」，但未把它归入终态不等价；§9.2「终态同 now 一致项」若包含 mmShape/organic 会错。
3. **market 同分钟终态**：§1.4-#10/§2.5 已标钱包三键路径相关，但 §9.2「终态同 now 一致项」表述仍宽泛（同分钟 direct vs defer 的 final build wallets 不同，实测 §0.2）。

**正确期望**：
- §2.5 明确唯一可断言「直推≡defer 终态（同事件集/同 now，不依赖 emit 时序）」的键：dip 5 键、`_secVol`/`postPeakLiqPct`、`postPeakBuyBnb`/两份额（给定同 T4c reset 序列）、EPR price 侧 5 键、EPR wallet 侧 `waveBuyerStillLongPct`（全部 apply 完且 pending=0 后）；并明确 **mmShapeBrokenSec/StrictSec（含 state since）/secSinceOrganicShape（含 lastMs/lastEval）/market 钱包三键** 在 defer（尤其乱序 apply、或同分钟 memo 冻结）下终态可不同，必须逐臂按 JS 事件序列录制，不得断言直推≡defer 终态。
- §9.2 `fa-t4g-defer-order-001` 与 `fa-t4g-random-*` 的 diff 断言按此清单执行：为 direct、defer 正序、defer 逆序三种时序分别录 JS 期望；不要对 mmShape/organic 做跨臂终态相等断言。
- §9.5 item 3 同步改写。

---

### B8（中）Fixture harness / Rust encode 改动清单不完整（不可直接实施）

**位置**：spec §9.1 L1231–1252（item 1 L1237、item 2 L1238、item 3 L1239、item 4 L1240–1249、item 6 L1251）、§9.4 L1301–1332。

**问题/缺口**：

1. **Rust `encode.rs` 缺字段清单未写**：§9.1 item 2 只列 JS harness `ALL_STATE_FIELDS`/`patchTokenState` 扩展 35 个字段；但 Rust `encode.rs` 的 snapshot/patch 白名单与 `patch_state_field`（L709 起）当前对 `_secVol`、`_postPeak*`、`_dip*`、`_shakeout*`、`_mmShape*`、`_organicShape*`、`_epr*` 共 35 字段**无任何 match arm**（grep `_sec_vol|_dip_|_epr_|_mm_shape|_organic_shape|_post_peak` 无命中；仅 `_relHighestPriceBnb/_relHighestAt` 已有）。不补则所有涉及 T4g state 的 patch/snapshot fixture 在 Rust 端直接失败。需列出具体 Rust 改动：`DEFAULT_STATE_FIELDS`/`EXTRA_STATE_FIELDS`（JS 与 Rust 两侧同步）、`getTokenState` 快照编码、`patch_state_field` 新增 35 arm（含 Map/Set/Object/Vec 解码与 `_secVol` 稀疏表示）、`state.rs` 强类型替换后既有 T4a/T4b fixtures 回跑。
2. **`_secVol` 编码未定案**：JS `encode` 对稀疏数组用 `.map` 保留洞、JSON 序列化洞→null、`decode` 得 dense null；codec（`core-fixture-codec.cjs`）无 `$jsSparseArray`。spec item 3 说「洞→null 或新增 `$jsSparseArray`（推荐后者）」，但若扩展须同步 `core-fixture-codec` + `validateEncoded` + Rust encode + 所有 fixture；建议直接定案「洞→null（等价语义已证）」或给出扩展的逐文件改动清单与兼容策略（避免 `$js*` 校验分支漏改）。
3. **新建 op 的边界不明**：
   - `setMarketFeedEnabled` 已在 T4a harness L336 存在（并调用 `rec.ctor.setMarketFeedEnabled`），spec 把它列新 op 会误导工作量；
   - `computeMarketSnapshot {now?, expectId}` 的 `now` 缺省走 `Date.now()`（JS `now ?? Date.now()`），需说明 harness 固定在 clock；Rust op 映射同；
   - `callIsMmShapeAlive` 需 harness 直接 `require('src/market-analysis/mm-shape-monitor.js')`（FA 不导出谓词），且 `resetShared` 后要确保 mm-shape-monitor 仍可 require；`callNoteMmShapeState` 等需明确返回 undefined 编码 `$jsUndefined`；
   - `shared` 字段已声明「含 marketFeed 初态」（L1234）但 `_applyShared` 无该键 schema 与读写规则；需定义（如 `shared.marketFeedEnabled=false` + 每例前后 `setMarketFeedEnabled(false)`）。
4. **`getFactorKeys` 投影/期望集不可直接编码**：T4a harness 把 JS 490 投影到 T4a∪gradual 61（L444–456）；T4g item 1 写「Rust=231 键」却无 union 构造与前置条件；且与 B1 依赖冲突。须定义 `getFactorKeys` 用例在 T4g 验收时的具体投影集合（或拆成 T4i 的 490 keys fixture，T4g 只做「T4g 31 键 ⊆ 探针键集」断言）。
5. **`projection.sliceKeys` 写法**：item L1234 写 `sliceKeys:31`（数字），T4a/T4c/T4d/T4f/T4h schema 均为 `sliceKeys: [键数组]` + `sliceKeyCount`；应按现行 schema 写数组（否则 fixture 校验/索引不一致）。
6. **fixture 录制脚本与 Rust 测试接线**：未列出 `rust/crates/richer-fa/tests/t4g_fixtures_parity.rs`（或扩展现有 harness）与 `fixture-index.json` 登记；`fa-large-t4g-001` 182 流程也未给命令/输出路径。建议补可执行清单（参考 T4a/T4b 落地文件）。

---

## 3. 非阻断勘误与细节建议

1. **`_test_mm_shape_monitor.cjs` D 段范围**：§9.3 L1278 写「FA 状态机 D1–D11」，实际 D1–D14（D12 同刻再评破位起点不变、D13 同刻恢复清零、D14 非法 now 忽略；见 test L151–157）。改「D1–D14」。
2. **行号微差**：§0 L36 静态导出 `isOrganicShapeMatched`/`ORGANIC_SHAPE_DEPENDENCY_KEYS` 实际 12317/12318（spec 写 L12316 起，可接受）；§0 L33 `_cls` 段「L12067–12086」注释从 12067 起、函数调用 12070/12076/12084 正确；§4.6.3 L900 `_marketOnTick` 伪代码「若 fs：…；`fs.n++`；`_marketNoteWallet`」排版易读成只有三元在 if 内——建议明确 `if (fs) { b/s; n++; noteWallet; }`；§4.4.2 L661 `_eprTickKey` `String(0)`/布尔/空白串的 Number/String 强制语义只列常见值，若 fixture 引入数字型 tx_hash/block_number 需注明与 JS `String()`/`Number()` 一致。
3. **§2.4 L182 输出顺序**：T4h 投影块在字面量结束（L11651）与 T4g 尾三键（L12067–12086）之间（T4h spec §4.8 L93/L196/L389 明确 T4h 必须在 T4g 尾三键之前）；T4g §2.4/§3.5 应补一句「T4g 尾三键在 T4h `project_injections` 之后执行，T4g 不重排/不覆盖 T4h 注入值」以免实现把尾三键紧贴字面量。
4. **§1.3 L93/L1063 依赖计数**（已列 B4#4）；§1.3 L90「T4b `_relPriceTrend.push`」，T4g 不读其内容可注明。
5. **§2.2 L153 / §9.1 item6**：`computeMarketSnapshot` 的 JS 缺省是 `now ?? Date.now()`（`null`/`undefined` 才回落，`0` 有效）；fixture/harness 传 `now:0` 应走 mk=0 而非墙钟（与 B4#2 的 mk=0 quirk 相关）。
6. **§9.5 item 2「成熟态 fixture 31 键全在场」**：建议给出「成熟态」定义或直接用 `fa-t4g-epr-001`/`market-001` 后段 build 作为该断言载体。
7. **§9.6 Q14 / §1.4-#20 测试归属**：已核对 `_test_mm_late_type`/`_test_epr_absorption*` 不驱动 FA 状态机（仅条件真值/注册表）；建议 Lead/PM 同步 `test-matrix.json` 与 plan §6 测试表（避免后续按 plan 误要求重放这三/四文件）。`_test_mm_early_organic_absorption` 亦建议登记入 test-matrix。
8. **§2.3「secSinceOrganicShape 输出（正数…）」**：实际可输出 0（匹配帧/<10ms）；改为「非负」。
9. **§4.4.5 L789 自问句**：「新峰后（low=peak、`_relPriceBnb` 更新为当前峰价？注意…）」建议去掉问号写成确定句：「priceReliable 块 L2786 在 `_eprOnPriceRow` 之后写 `_relPriceBnb=priceBnb`，build 时新峰行 rebound=0」。
10. **§4.6.1 L877**：「注册后 feed 关再开（regime 新对象）→ registry 空，后续 tick 不再触发 `_marketRegisterBirth`（`firstTickAt` 已非 null）→ 该 token 不入册」正确，建议 fixture 显式覆盖该序列（现有 market-001 描述停在「首 tick feed off 不补注册」）。
11. **`_eprSyncWaveMembers` 引用相等 vs 结构相等**（§2.4 L178 / §4.4.4 L720）：JS 是 `cur !== top.key`（对象引用相等）；正常 ops 流中因 `seq` 唯一，结构相等与引用相等等价；但若 fixture 用 `patchTokenState` 同时种 `_eprWalletFirstBuyKey` 与 `_eprPendingHeap` 且值结构相同，JS 会视为不同引用（惰性跳过），Rust 结构相等会晋升。建议明确禁止此类 patch 组合或规定 `EprChainKey` 比较语义（在文档/测试中锁定）。

---

## 4. Fixture / harness 独立对拍能力评估

**总体**：§9.2 的 12 类 fixture 设计覆盖面完整（31 键均被 default/dip/mmshape/organic/epr/postpeak/market/neededkeys/random 等覆盖）；§9.1 的状态白名单扩展字段（35 个 + 已有 `_relHighestPriceBnb/_relHighestAt`）经与 JS 源码核对覆盖 T4g 全部读写状态，`_eprPendingWallet/_eprWalletNet/_eprWalletFirstBuyKey` 用 `$jsMap`、`_eprWaveMembers` 用 `$jsSet`、`_eprPendingHeap` 保序的方案可实施；直接调用 op（`callPostPeakLiqPctOf`/`callIsOrganicShapeMatched`/`callIsMmShapeAlive`/`callNoteMmShapeState`/`callMmShapeBrokenSecAt`/`callNoteOrganicShapeState`/`callUpdateDipState`/`callEarlyPullbackHoldFactors`）均对应 JS 现有公开方法/静态导出/module 函数，可实施。`computeMarketSnapshot`/`getMarketRegistrySize`/`setMarketFeedEnabled` 均存在（后者已在 T4a harness 实现）；跨实例共享 market 单例在 Rust harness 已有同一 `Arc<Mutex<SharedFaState>>` 给 `newFa` 的先例，可复现 S1/S9。

**落地前必须解决的独立对拍能力项（对应 B1/B2/B4/B6/B7/B8）**：

1. **按 B1 定义 scope**：T4g 独立可闭环的 fixture = default/dip/epr/postpeak(secVol/liqPct)/market/直接 op 状态机/纯函数；依赖 T4b/T4c/T4e/T4i 的 fixture（mmshape 全量推进、organic 全量推进/cheap、postpeak 新峰清零、neededkeys slow/subset、random、large）须标为集成门禁或改 patch/直接 helper 最小断言；否则录制即期望不一致。
2. **按 B2 补 slow 组值用例**：带状态（dip active / EPR peaked）+ `neededKeys` 仅含组内一键，断言同组其余 4 键为实值（对照整组未请求为默认/null）。
3. **按 B7 改 defer-order/random 断言**：direct、defer 正序、defer 逆序三臂分别录 JS 期望；mmShape/organic/market 钱包三键不做跨臂终态相等断言；EPR wave 仅断言全部 apply 完 pending=0 后与直推一致；dip/secVol/postPeakLiqPct/postPeakBuy 可做终态等价（T4c 就位时）。
4. **按 B8 补清单**：Rust `encode.rs` 的 `DEFAULT/EXTRA_STATE_FIELDS` + snapshot + `patch_state_field` 35 arm；`_secVol` 编码定案；`shared.marketFeedEnabled` schema；`projection.sliceKeys` 数组；`getFactorKeys` 预期集合与前置；Rust `t4g_fixtures_parity.rs` 与 fixture-index 登记。
5. **按 B5 决定 now 类型**：若保持 i64，§9.2 的「非有限 now」「非整数 now 舍入」改为 Rust 单元级 f64 helper 测试；fixture 只录整数 now；若改 f64 则同步 T4a 全部 fixtures。
6. **随机 fixture**：seed、随机 factorParams 域（`marketCohortWinMs/marketMatureMs/marketMinCohort/minPriceUpdateBnb/...`）、随机 `setMarketFeedEnabled` 开关（注意全局单例在 fixture 内 off/on）与非法/NaN 输入策略须固定；随机 tick 值避免十进制 tie（rounded-from-float 键），random-* 需显式排除 B7 类跨臂终态断言。
7. **`fa-t4g-market-001`**：建议把 mk=0（ts<60s）与负 ts（JS TypeError）作为边界用例或显式排除（B4#2）；`createdAtMs=0` 用 patch 而非 registerToken（spec 已写）；`computeMarketSnapshot` 缺省 now 用固定 clock；跨实例 memo 用 `newFa`+`useInstance`。
8. **`fa-t4g-epr-001`**：补 `upLegNetBnb=-0` 用例（B4#6）、`price_outlier:false` 引擎拒绝行、chainLate、重复 tickKey pending 去重、180s 恰线/180001、`_eprKeyCmp` 混合回退、heap 物理序快照（确认 0-based 表述修正后）。
9. **默认 fixture**：`getTokenState` 需使用 `fields` 列出 T4g 字段（无 fields 时 JS `getTokenState` 返回 trackedTokens 而非 state 快照）；`getFactorKeys` 记录 JS 490/sha 与当前验收范围投影。

---

## 5. 未决风险

1. **外部依赖闸门**：`richer-core` 叶子 QA 历史 FAIL 项（jsnum BigInt 比较等）已于 `0b0ea7be` 修复并 T4a 复验 PASS；T4g 依赖 `jsnum::{to_fixed,parse_float,round}`（含 `-0` 符号保持）需在实现前确认当前 `richer-core` 已验版本，尤其 `parse_float("-0.0000")` 是否返回 `-0`（若返回 +0 将破坏 B4#6）。
2. **并行会话与移动基线**：审阅期间 HEAD 推进（T4b r3/T4e spec/T4h 对齐等）且工作树存在未提交 T4b 实现；T4g 开工前须按红线 15 固定目标提交并重跑 T4a/T4b fixtures 回归。T4e spec 刚落盘，T4g §6.2/§10 须补签收。
3. **T4g 与 T4i 接口重叠**：subset/slow/cheap/getFactorKeys 490 锁定在 T4i；T4g 验收若早于 T4i，两片 fixture（`fa-t4g-neededkeys-001` vs `fa-t4i-*`）期望形状需对齐，避免重复实现或互相改坏。
4. **数值跨路径噪声**：`_secVol`/`postPeakBuyBnb` 浮点累加在乱序 defer 下顺序同价格段（WSS 到达序），但若 fixture 人为乱序 processTick（非 defer）可能与链序不同；随机 fixture 应按 §9.5 比较规则（非浮点 bit、浮点 ≤1e-9、rounded 精确十进制、-0/NaN 编码）设定。
5. **共享单例测试隔离**：market `_marketRegime` 跨实例/跨 fixture 若未 `setMarketFeedEnabled(false)` 或重载模块，会污染后续 fixture 的 memo/registry；Rust harness 每 fixture 新建 `SharedFaState`（现有 t4a/t4b parity 模式）可规避，需在 T4g harness 显式写死。

---

## 6. 结论与放行条件

**`M1-T4g-spec.md`：NEEDS-FIX。**

31 键清单/sha、空态默认、常量/state 初值、dip/shakeout、mmShape 谓词+状态机、organic、EPR、postPeak/EPR 累计、市场截面 14 键的公式主体、写点槽位与 §7 数值例（除已列勘误）、既有测试锚与基线红清单均已核对与 JS 一致，可作为实现基础；但以下 **8 项 blocking** 必须在 rust-dev 开工与 fixture 录制**前**修正并由 Lead 签字：

| 编号 | 严重度 | 内容 | 关键位置 |
|---|---|---|---|
| B1 | 高 | 跨切片前置排期/验收范围未定（T4b/T4c/T4e/T4i + T4c `_postPeakReset`；mmshape/organic 全量推进、postpeak 新峰清零、neededkeys、231 键均在依赖未落时不可闭环）；T4e spec 签字/§10 未列 | spec L87–98、L105、L1237、L1260–1269、L1278–1293、L1337/1339/1341–1346 |
| B2 | 高 | 慢路径组值语义错：dip/EPR 组任一键请求即全组实值发射（仅整组未请求为默认/null）；subset 才逐键过滤 | spec L169、L993–997、L1015–1021、L380–394 |
| B3 | 中高 | `_clsTicks`/`_lastBigTickAt`/`_pruneClsTicks`/`_relHighestPriceUsd`/afterFirst9s 无属主；T4a/T4b/T4c/T4e 推给 T4g，T4g 未认领；plan 要求 default(true) 覆盖 | spec L311、L330、L1220；T4a L658/L665；T4b L992；T4c L135/L462；T4e L1575；plan L25/L508 |
| B4 | 中 | 边界/方向/计数/数值事实错误：cmp「≥0 不晚于」应 ≤0；负 mk 实抛 TypeError（非覆盖 slot.k）；heap 0-based 非 1-based；mmShape T4e 3 键非 4、organic 依赖表述；dipRebound 正常不为负；`-0` 可出自 `parseFloat(toFixed)`（`upLegNetBnb` 实测 -0）；§7.5#7 子场景混淆 | spec L650、L892（对照 884）、L178、L91/L93/L1063、L484、L171、L1167 |
| B5 | 中 | 时钟契约冲突：T4a 已落 `now_ms: i64`，T4g 多处要求 NaN/Inf/非整数 now 语义与 fixture 对拍；`_mmShape*` 建议 f64 含糊 | spec L153/L218–223、L481、L536–541、L583–599、L788、L1259–1261、L1340/1342；T4a L149/L1140/Q3；lifecycle.rs:30,252,351,396 |
| B6 | 中 | `getFactorKeys` Q3 默认纯函数化与 T4a Q2/已落 `get_factor_keys(&mut self, now_ms)` 探针+preFilter 副作用契约冲突；与 §7.8 memo 自相矛盾 | spec L156、L1214、L1237、L1357；T4a L178/L1188/L1189；lifecycle.rs:395–419 |
| B7 | 中 | 跨路径终态断言有 JS 反例：mmShape direct vs deferOrd/deferRev 的 brokenSince/brokenSec 不同（实测 1000/1 vs 1500/0.5 vs 2000/0）；organic direct vs deferRev 终态不同（15.9 vs null）；§9.2「终态同 now 一致项」须修订 | spec L191–192、L1266、L1338、L1341–1342 |
| B8 | 中 | harness/Rust 改动清单不完整：Rust `encode.rs` 35 字段 snapshot/patch 缺失未列；`_secVol` 编码未定案；setMarketFeedEnabled 已有；callIsMmShapeAlive require 路径；`shared.marketFeedEnabled` schema；`sliceKeys` 数组；getFactorKeys 投影/前置；Rust parity 测试与 fixture-index | spec L1231–1252、L1301–1332；encode.rs:709+；core-fixture-codec.cjs |

**放行条件**：上述 8 项修正（B1 须 Lead 明确排期/验收 scope 并签 T4e/T4c 归属；B2/B4/B5/B6/B7 修订 spec 文本；B3 落实属主；B8 给出可执行 harness/Rust encode 清单）后，建议做一次针对性复审（重点复核 B1 的 scope 表、B2 的慢路径表述、B4 表格勘误、B5/B6 契约选择、B7 的路径分类与 §9.2 断言），无需重审全部公式。修复前不建议派 rust-dev 实现 T4g 或录制 `fa-t4g-*` fixtures。


---

## 7. r2 复验与最终结论（commit `524d85c8`）

- 复验对象：`docs/rust-migration/specs/richer-fa/M1-T4g-spec.md`（1725 行；sha256 `656a341d498cf9d8ff5f5a93daed0c8034f6fcda71f9322d9dfd4c6c5f15a764`；31 键 sha `90bbeb6b…` 未变）
- 复验基线：commit `524d85c8`（T4g spec r2）；语义基线 `093732b3` 目标 JS 文件 diff 仍为空；当前 Rust HEAD（提交 `e073de03`）为 T4a+T4b 已落、T4c/T4d/T4e/T4f/T4g/T4h/T4i 未落（工作树另有并行未提交 T4c 改动）
- 方法：重读 r2 全文并逐项对照上一轮 B1–B8 + 非阻断勘误；独立重跑零 DB/零网络探针（B2 §7.9、B4 §7.10、B7 §7.11、cls/T4c 依赖、`_test_fa_wallet_denomination`/`_test_recent_ticks_scan`/`_test_token_classifier`）；对 HEAD `e073de03` 的 Rust 源码 grep 核对 §2.6 放宽清单与 §9.1 42 字段/encode 清单。只改本报告，不改 spec/代码，不 commit。

### 7.1 上一轮 B1–B8 闭合矩阵

| 项 | 状态 | 核对结论 |
|---|---|---|
| B1 跨切片前置/验收范围 | **部分闭合（受 R1 影响）** | §1.5 新增 Phase 1/Phase 2 分层与签字表（L129–140）、§9.2 逐 fixture `scope/requires`（L1564–1589）、§9.5 分层验收（L1666–1688）、§6.2 T4e/T4c/T4h/Lead 三项归属（L1235–1254）已到位；mmshape/organic/postpeak/neededkeys/slow-groups/keys-integration/random 等集成项均已标 Phase 2。**但 Phase 1 ⑨ 把 cls 轨迹列为「仅需 T4a、不依赖 T4c」不成立（见 §7.2 R1）**；Phase 1 仍写「不依赖 T4b」而 T4b 已落（表述陈旧，非阻断）；其余 Phase 1 项（default/dip/epr/postpeak-indep/market/mmshape-indep/organic-indep/state-encode/keys-indep/feedon）经复核可独立闭环。 |
| B2 慢路径组级语义 | **闭合** | §2.3 L191–202、§5.1 L1146、§5.3 L1166、§7.9 L1384–1389、§9.2 `fa-t4g-slow-groups-001`（L1578）已写明 dip/EPR/market 组级 all-or-nothing、subset 逐键 `need(k)`。独立探针复跑 §7.9：dip（supply=1000，100→86）`neededKeys=['dipActive']` → `{dipActive:1,dipPreHighMcap:100000,dipTriggerDropPct:-14,dipReboundPct:0,shakeoutReclaim:0}`，`['tokenAgeSec']` → 全默认；EPR（t0 0.1@1e-8 + t+5s 0.05@8e-9）`['upLegNetBnb']` → `{age:0,reb:0,mdd:20,up:0.1,wave:100}`，未请求 → 全 null；与 spec 逐值一致。 |
| B3 cls 族认领 + 42 字段表 | **认领与字段表闭合；Phase 1 依赖未闭合（R1）** | §1.2 L86、§3.1 L312–318、§4.7 L1071–1138、§6.2 L1243、§9.1 L1492–1560 已唯一认领 `_clsTicks/_lastBigTickAt/_pruneClsTicks/_relHighestPriceUsd/_afterFirst9s*` 并列出 7 个 cls 字段；35 核心 + 7 cls = **42 字段**（脚本核对 §9.1 表 42 行编号 1–42 无重无缺），字段名/编码/解码与 JS 源码 L1516–1525/2971–2984/3109–3117/8744–8756 一致；`_maintainCls` 开关、`_lastBigTickAt` 无 max、`_pruneClsTicks` peakCutoff/min/严格 `<`/1500 截尾只从头剪、afterFirst9s 顺序均与 JS 逐行一致。**但 Phase 1 独立验收依赖 T4c 峰字段（R1）。** |
| B4 边界/方向/计数/数值勘误 | **闭合** | 实测复核 §7.10（L1391–1398）全部命中：`_eprKeyCmp` 方向已改「≤0 不晚于」；heap 已改 0-based；负 mk 已改「抛 TypeError、非写负 slot.k」+ mk=0 quirk；`-0` 已承认 round 路径可产（独立探针：首峰 buy 0.004 @1e-8 + 新峰 sell 0.00400006 @2e-8 → `upLegNetBnb=-0`、`Object.is(-0)=true`，state 同 -0）；`dipReboundPct` 正常恒 ≥0 已改；mmShape T4e 3 键/organic 依赖 3+2+3+4=12 计数已在 §1.3 L96、§5 #6–#8、§6.1 L1223 修正；§7.5#7 已拆 A/B/C/D 四独立子场景（与实测一致）。§2.3 L204 `_secVol` 洞→null 定案并明确不改 codec；§4.4.2 补 JS String/Number 强制语义；§2.4 L210 禁止同结构 key patch 组合。 |
| B5 TimeMs f64 契约与放宽清单 | **未闭合（R2）** | §2.2 L163–176、§2.6 L235–266 已把 API/状态时间统一为 `TimeMs=f64`、明确 `now=NaN/±Inf/小数/-0/0` 语义与 `now=0` mk=0 quirk，并列出 T4a 主入口、state 字段、T4b 部分模块与 encode 时间字段；**但放宽清单漏了当前 T4a/T4b 代码中的多个 i64 时间结构体/签名（见 §7.2 R2），按现清单实现会编译失败或截断非整数/NaN tick 时间。** |
| B6 `getFactorKeys` Q3 | **闭合** | §2.2 L175、§7.8、§9.1 `fa-t4g-keys-independent-001`/`keys-feedon-001`、§9.6 Q3（L1698）已改为严格复刻探针（T4a Q2/T4i Q7）、不做纯函数化；preFilter 23 键/skipped+1 与 feed-on memo 副作用单列并验证；空实例 490/sha 记录、Phase 1 投影 T4g 31 子集、Phase 2 231 键、T4i 锁 490 分层清楚。 |
| B7 跨路径终态分类 | **闭合** | §2.5 L217–233 已逐键分类可断言/不可断言集合；§7.11 L1400–1418 三臂反例；独立复跑与原文逐值一致：mmShape direct `since=T0+1000, brokenSec=1` / defer 正序 `T0+1500, 0.5` / 逆序 `T0+2000, 0`；organic（8 块 tick，末 build T0+20000）direct/正序 `lastMs=T0+4100, sec=15.9`，逆序 `null/null`；market 同分钟 memo direct=1 vs defer=0。§9.2 `fa-t4g-defer-order-001`/`random-*` 明确 direct/defer 正序/defer 逆序三臂独立录制、不做被禁终态断言；EPR wave 仅 pending=0 后可比。 |
| B8 harness/encode 可执行清单 | **闭合（含非阻断勘误）** | §9.1 L1434–1562 已给出：fixture schema（`scope`/`requires` 在顶层、`projection.sliceKeys` 为 31 键数组、`shared.marketFeedEnabled` schema 与 harness 复位规则、clock/op 的 `$jsNumber` 支持）；T4b harness `SLICE_CONFIG` 复用 + M1-T4g slice 配置、独立/集成 getFactorKeys 模式、feed-on/preFilter 两 fixture；42 字段 JS harness 扩展 + **Rust `encode.rs` 42 行逐字段 snapshot/patch 编码表**（含 `-0`/Infinity/`$jsMap`/`$jsSet`/物理序/`_secVol` 洞→null）；新增 op 清单（含 callPruneClsTicks/callMarketOnTick/callEpr* 等，已注明 `setMarketFeedEnabled` 已有）；Phase1/2 cargo 命令、`T4G_INTEGRATION=1` 门禁、`fixture-index.json` small/large 登记、禁止 patch 组合、T4a/T4b 回归要求。可实施性成立（小勘误见 §7.4）。 |
| 上一轮非阻断 11 条 | **基本闭合** | D1–D14 已改（§9.3 L1598）；行号/静态导出 12317/12318 已改；T4h 尾三键顺序已写进 §2.4 L215；依赖计数已改；mk=0/负 mk 已写；成熟态定义已补（§9.2 L1589）；`secSinceOrganicShape` 非负已改；自问句已消；市场 feed off→on 不补注册已加 fixture；heap patch 禁令已加。残留小项见 §7.4。 |

### 7.2 剩余阻断（必须修正后 T4g 才可开工/验收）

#### R1（阻断，B1/B3 残留）cls 轨迹 Phase 1 独立性不成立：`_relHighestPriceUsd` 与 `_pruneClsTicks` 依赖 T4c 峰链 `_relHighestPriceBnb`/`_relHighestAt`

**位置**：spec §1.5 L135（Phase 1 ⑨「仅需 T4a priceReliable/firstTickAt；`fa-t4g-cls-001`」）、L137（签字⑤只列 T4a/T4b 放宽）、§4.7.1 L1075–1084（条件 `priceBnb > state._relHighestPriceBnb`）、§4.7.3 L1124–1127（`peakCutoff = state._relHighestAt || 0`）、§9.2 L1575（`fa-t4g-cls-001` scope `independent / ["T4a"]`，且断言「两开关下 …`_relHighestPriceBnb/_relHighestAt` 仍更新」、`_relHighestPriceUsd` 非峰不回填、`_pruneClsTicks` peakCutoff min）、§9.3 L1616–1618、§9.5 L1672/L1679（Phase 1 JS 行为锚列 `_test_fa_wallet_denomination`/`_test_recent_ticks_scan`/`_test_token_classifier` cls 段）。

**JS/当前 Rust 事实**：

1. `_relHighestPriceBnb`/`_relHighestAt` 由 T4c 峰链（L3014–3023）在 `priceReliable` 块内、cls 写点（L2971–2984）**之后**更新；T4a/T4b 不写它们。对 HEAD `e073de03` grep：`_rel_highest_price_bnb =` / `_rel_highest_at =` 仅出现在 `encode.rs:807–808`（patch），无运行期写点。
2. JS 实测（token `0xcls`，`maintainClassifierTracks:true`）：t0 可靠价 1e-8 usd=1 → t+1s 可靠价 0.8e-8 usd=0.8：`_relHighestPriceBnb=1e-8`、`_relHighestAt=T0`、`_relHighestPriceUsd=1`（非峰 tick 不回填）；再 t+70s 可靠价 0.7e-8：`_pruneClsTicks` 因 `peakCutoff=T0`、`cutoff=min(now-60s, T0)=T0` 保留 `_clsTicks` 全部 `[T0,T0+1000,T0+70000]`。若无 T4c 峰链（Phase 1 仅有 T4a/T4b+T4g）：`_relHighestPriceBnb` 恒 0 → 第 2 笔会被判为新峰并覆写 `_relHighestPriceUsd=0.8`；`_relHighestAt` 恒 0 → 70s 后 `cutoff=T0+10000`，T0/T0+1s 两条被裁掉。行为完全不同。
3. JS 既有测试 `_test_token_classifier.cjs` §4（L479–507：peak 后全留、pre-peak 60s 裁剪、1500 上限、`_relHighestPriceUsd` BNB 峰 USD 快照）与 `_test_fa_wallet_denomination.cjs` H1/H2（L386–396）都依赖 T4c 峰链更新；`fa-t4g-cls-001`「`_relHighestPriceBnb/_relHighestAt` 仍更新」在 Phase 1（T4c 未落）无法成立。`_test_recent_ticks_scan.cjs` 并无 cls 行为断言（仅用 `_pruneClsTicks` 作源码切片边界，见 §7.4）。

**正确期望 / 修改要求**（任选其一并全片同步）：

- **(a) 拆 Phase 1/2（推荐）**：`fa-t4g-cls-001` 的 peak 耦合部分——`_relHighestPriceUsd` 首峰/新峰/非峰不回填、`_pruneClsTicks` 的 `peakCutoff=min(now-60s,_relHighestAt)`、两开关下 `_relHighestPriceBnb/_relHighestAt` 仍更新——标 `requires:["T4c"]` / 移入 Phase 2（或 `both` 段）；Phase 1 独立段只验 `_maintainCls` 开关、afterFirst9s 族（仅需 T4a `priceReliable/firstTickAt`）、`_clsTicks` 字段/push、`_lastBigTickAt`、`_pruneClsTicks` 60s 窗/1500 上限/只从头剪（且 fixture 通过 `patchTokenState` 显式种 `_relHighestPriceBnb/_relHighestAt` 为 0 或给定值，使 JS/Rust 同输入）。§1.5 ⑨、§9.2 该行、§9.5 L1672/L1679 同步修改；把 `_test_token_classifier` §4、`_test_fa_wallet_denomination` H 从 Phase 1 行为锚移到 Phase 2（或明确 patch 方案）。
- **(b) 把 T4c 最小峰链 hook（仅 `_relHighestPriceBnb/_relHighestAt` 更新 + `post_peak_reset` 信号，不含 T4c 其余 80 键）提前到 T4g Phase 1 前置**：需与 T4c spec/Lead 协调并写入 §1.5 前置/签字，明确重复实现风险与归属（不推荐，破坏 T4c 单一所有权）。

#### R2（阻断，B5 残留）§2.6 TimeMs f64 放宽清单不完整（漏当前 T4a/T4b 时间字段/签名）

**位置**：spec §2.6 L235–257（尤其 L248–257 表）、§9.5 L1680（要求「§2.6 i64→f64 放宽后重跑 T4a/T4b fixtures 全字节不变」）。

**HEAD `e073de03` 源码实测漏项**（逐项来自 `git show HEAD:rust/crates/richer-fa/src/...`）：

1. **`types.rs::EventTick.timestamp: i64`**（types.rs:545/551）与 `EventTick::to_json` 用 `Value::Number(self.timestamp.into())`（types.rs:586–588）；构造点 `process_tick.rs:513`（首段 emit）与 `wallet.rs:277`（apply emit）。§2.2/§2.6 要求 `tick.timestamp` 为 TimeMs f64 且 fixture 支持 `$jsNumber`（NaN/±Inf/小数），若 EventTick 不改 f64 + `encode_number`，非整数/非有限 tick 的 emitted event 会截断或无法编码，且与 §9.1「events 逐条全字段」矛盾。当前清单只写了 `FaTick.timestamp`，未写 EventTick。
2. **`types.rs::TradedBlockPrice.ts: i64`**（types.rs:715/717，`state._traded_block_prices` 元素）；写点 `process_tick.rs:401–408`、`encode.rs::traded_block_json` L223 `Value::Number(e.ts.into())`、`decode_traded_blocks` L685–687 `decode_i64`；`state.rs` `_traded_block_prices: Vec<TradedBlockPrice>` 亦未列。T4a 步 34.2 每 tick 写本 tick `ts`，非整数/NaN ts 会截断/丢精度，state 快照对拍必错。
3. **T4b 模块函数签名遗漏**（§2.6 L252 只列了部分）：
   - `activity.rs:441` `write_activity_wallet_segment(..., ts: i64, ...)`（只列 L106/L364/L397/L521）；
   - `momentum.rs:35` `push_rel_price_trend(..., ts: i64, ...)`、`:53` `update_dip_state_hook(_state, _ts: i64, ...)`（只列 L207/L253/L318/L346；T4g 会替换 hook，但 T4b 当前调用点仍须同步）；
   - `block_window.rs:16` `update_block_chain(..., ts: i64, ...)`（只列 `recent_max_block_rise_pct` L114）；
   - `quiet_burst.rs:36` `snapshot_quiet_exit(..., ts: i64, ...)`、`:120` `quiet_state_update(..., ts: i64, ...)`、`:157` `burst_state_update(..., ts: i64, ...)`（只列 `quiet_burst_factors` L232）；
   - `gaps.rs:54` `update_substantial_watermark(..., ts: i64, ...)`（只列 `update_tick_gaps`/`gap_idle_factors`）。
4. **调用方/辅助类型遗漏**：`process_tick.rs:475` `state.last_tick_at = Some(js_max_i64(prev, ts))`（应改 f64 `js_max2`；否则 `lastTickAt`/`maxTickGapAfter20TradesSec` 等语义受 i64 截断）；`wallet.rs:47,162` `tick.timestamp.unwrap_or(0)` 进入上述 i64 签名；`lifecycle.rs:20` `truthy_or_zero_i64` 用于 `prune_stale_tokens` 的 `last_tick_at/created_at_ms` 比较；`state.rs::TokenState::new(created_at_ms: i64)`（L30/37）与 `created_at_ms: i64`（L31）签名；`types.rs::FaTick::from_value` L340 `value_to_opt_i64`（对应字段改 `value_to_opt_f64`）。
5. **T4f 种子**：`types.rs::PositionSeed.buy_time: Option<i64>`、`from_buy_time(ms: i64)`、`from_encoded` 的 `value_to_opt_i64`（types.rs:795–821/972–1012 区域），被 T4b `momentum.rs:333` `buy_time_number()` 相关路径接触；若按 §2.2 全局 TimeMs f64，需同步放宽或在清单显式注明「T4f 落盘时随 T4f 改（当前先保持；仅整数 seed）」，避免列表不完整。
6. **`scripts/rust-parity/fa-t4a/t4b-fixture-harness.cjs` 路径笔误**：实际为两个文件 `fa-t4a-fixture-harness.cjs`、`fa-t4b-fixture-harness.cjs`（非目录）；同时 T4g harness 必须继承 T4b harness 的 `T4B_EXTRA_STATE_FIELDS`（41 字段）再合并 42 字段（§9.1 L1496 的 `ALL_STATE_FIELDS = DEFAULT ∪ EXTRA` 表述易读成只用 T4a DEFAULT+T4g 42，需明确 union T4b extras）。

**正确期望**：在 §2.6 表补齐上述 1–5（含精确文件/符号/修改值：`EventTick.timestamp`/`TradedBlockPrice.ts`/`PositionSeed.buy_time` → f64、`EventTick::to_json` 与 `traded_block_json`→`encode_number`、`decode_traded_blocks`→`decode_f64`、各 T4b 函数 `ts/now_ms` → `TimeMs`、process_tick/wallet 的 EventTick 构造与 `js_max`、`TokenState::new`、`FaTick::from_value`、`truthy_or_zero`），并在 §9.5 L1680 验收项中列出这些回归点。修完后与 HEAD 实际文件逐项对照确认无剩余 i64 时间参数/字段（block_number/log_index/seq/count 保持 i64）。

### 7.3 非阻断残留与勘误

1. **§9.1 L1496 无 `fields` 行为写错**：现文「无 `fields` 仅返回 `DEFAULT_STATE_FIELDS`」；JS harness 实际 `getTokenState` 无 fields 时返回 `fa.getTrackedTokens()`（T4a harness L477 / T4b harness L471–473 附近）。因 T4g 所有 fixture 明确要求传 fields，不阻断；改为「无 fields 沿用 harness 返回 trackedTokens，T4g fixture 必须传 fields」即可。
2. **§9.3 L1617 `_test_recent_ticks_scan.cjs` 描述不实**：该文件全文无 `_clsTicks/_relHighestPriceUsd/_afterFirst9s` 断言（grep 仅命中 L268 源码切片结束标记字符串 `_pruneClsTicks`）；实跑 25/0 但只是 `_recentTicks`/`_scanRecentTicks` 锚。建议从 cls 锚点移除或改为「`_recentTicks` 热路径锚，非 cls 行为」；`_test_fa_wallet_denomination`（62/0，H1/H2 确有 cls 字段断言）与 `_test_token_classifier`（128/0，§4 L479–507 确有 `_clsTicks` 动态保留/1500/USD 快照断言）描述属实。
3. **§1.2 L86「T4a/T4b/T4c/T4e spec 均已指向 T4g」不完全成立**：T4a spec L658（step 34.5）仍标 `[T4c/OPB]`，T4c spec L135/L462 写「T4a/T4g 负责」；T4b L992/T4e L1575 已指 T4g。建议 Lead/PM 同步 T4a/T4c 文本（与 §6.2 签字项一致），避免后续切片误解。
4. **§9.3 表格格式**：L1615 空行把 `_test_fa_wallet_denomination`（L1616）起三行隔在表外，渲染不成表；建议删空行。
5. **§9.1 `_secVol` 稀疏编码**：JS `encode` 对稀疏数组 `.map` 会保留洞（非 dense null），仅 JSON 序列化后洞→null；记录脚本须确认 `expect` 经 JSON roundtrip 再落盘/比较，否则 JS 内存侧可能把洞与 Rust dense null 判不等。建议 §9.1 item 3/7 补一句「expect 落盘/比较前 JSON roundtrip（洞→null），Rust 侧 dense null」。
6. **§1.5 Phase 1 表述陈旧**：写「不依赖 T4b 实现」，但 HEAD `e073de03` T4b 已落；Phase1 实际运行于 T4a+T4b Rust 之上（T4g 31 子集投影不受影响）。建议更新为「T4a+T4b 已落（或按当前 HEAD）」。

### 7.4 最终结论

**`M1-T4g-spec.md` r2（commit `524d85c8`）：FAIL（未完全闭合，仅剩 2 项阻断 R1/R2）。**

| 编号 | 严重度 | 剩余阻断 | 关键位置 |
|---|---|---|---|
| R1 | 阻断（高-中） | cls 轨迹 Phase 1 独立性错误：`_relHighestPriceUsd` 依赖 T4c `_relHighestPriceBnb`（非峰不回填）、`_pruneClsTicks` 依赖 T4c `_relHighestAt`（peakCutoff）；`fa-t4g-cls-001` 的 `requires:["T4a"]` 与「`_relHighestPriceBnb/_relHighestAt` 仍更新」在 T4c 未落 Phase 1 不可能（JS 实测：无 T4c 时第 2 笔覆写 USD、70s 后裁掉峰前 tick）；`_test_token_classifier` §4 / `_test_fa_wallet_denomination` H 同依赖。须按 R1(a) 拆 Phase/`requires:["T4c"]` 或 R1(b) 提前 T4c 最小峰链 hook 并签归属 | spec L135/L137、L1075–1084、L1124–1127、L1575、L1672/L1679 |
| R2 | 阻断（中） | §2.6 TimeMs f64 放宽清单漏 current T4a/T4b 时间结构体/签名：`types.rs::EventTick.timestamp`（含 `to_json` `Value::Number(i64)`）、`types.rs::TradedBlockPrice.ts`（含 `traded_block_json`/`decode_traded_blocks`/process_tick 写点）、T4b `write_activity_wallet_segment(ts)`/`push_rel_price_trend(ts)`/`update_dip_state_hook(ts)`/`update_block_chain(ts)`/`snapshot_quiet_exit(ts)`/`quiet_state_update(ts)`/`burst_state_update(ts)`/`update_substantial_watermark(ts)`、`process_tick.rs:475 js_max_i64`、`wallet.rs` ts 入口、`TokenState::new`、`FaTick::from_value value_to_opt_i64`；`PositionSeed.buy_time` 需放宽或明确 T4f 延后；harness 路径笔误/`ALL_STATE_FIELDS` union 表述 | spec L235–257、L1496、L1680；HEAD `types.rs:551,717,796`；`encode.rs:223,685`；`activity.rs:441`；`momentum.rs:35,53`；`block_window.rs:16`；`quiet_burst.rs:36,120,157`；`gaps.rs:54` |

**已闭合**：B2（组级 all-or-nothing 与实测一致）、B3 所有权认领与 42 字段表、B4 全部边界/方向/计数/`-0` 修正、B6 getFactorKeys 探针契约、B7 跨路径三臂分类与实测、B8 harness/encode 可执行清单（含 42 行逐字段表/命令/fixture-index/禁用 patch 组合）、以及上一轮 B1 的 Phase2 分层与 T4c/T4e/T4h 签字（除 R1 的 cls Phase1 死口）、上一轮 11 条非阻断勘误（除 §7.3 小项）。

**放行条件**：修正 R1 与 R2（R1 须同步 §1.5/§9.2/§9.5/§9.3 与 T4c 协调；R2 补齐 §2.6 表并与 HEAD `e073de03` 源码逐项核对）+ §7.3 小项后，可再复验（仅需复核 R1 的 cls Phase 分层/`requires` 与新增清单、R2 的完整字段表即可；无需重审已闭合公式）。在 R1/R2 修正前，T4g Phase 1 仍会被 cls 依赖与 TimeMs 编译缺口阻断，不建议派 rust-dev 开工/录制 `fa-t4g-*`。


---

## 8. r3 复验与最终结论（commit `3128600b`）

- 复验对象：`docs/rust-migration/specs/richer-fa/M1-T4g-spec.md`（1766 行；sha256 `fe60f4d08676ceedb26f8add7aeabd8f9f40c9f666ab5d5e7216540ee6f50764`；31 键 sha `90bbeb6b…` 未变）
- 复验基线：commit `3128600b`（r3）；语义基线 `093732b3` 目标 JS 文件 diff 仍为空；Rust HEAD 仍 `e073de03`（T4a+T4b 已落，T4c/T4e/T4i 等未落）
- 方法：核对 `git diff 524d85c8 3128600b` 全部 hunk（仅 R1/R2/非阻断定点修改，未触及 §4.1–§4.6 公式与 §7.1–§7.11 实测值）；独立对照 HEAD `e073de03` 源码核查 §2.6 23 项放宽清单覆盖；验证 Phase 1b/`requires`/命令/锚点一致性。只改本报告，不改 spec/代码，不 commit。

### 8.1 R1 闭合（cls 轨迹 Phase 1b / `requires:["T4a","T4c"]`）

| 核对点 | 结果 |
|---|---|
| 分层验收 | §1.5 L130–142 新增 **Phase 1b（cls，`requires:["T4a","T4c"]`，T4c 落地后必过）**；Phase 1 表 L136 已移除 cls 峰耦合项，改为「不含 cls 峰耦合行为」且前置写明 `T4a + T4b 已落`；Phase 1b 表 L137 明确 `fa-t4g-cls-001` 为 `scope:"both"`、独立子段不得作为 cls 验收、不要求 T4b/T4e/T4i |
| 无 T4c 禁令与反例 | L142、§4.7 L1093/L1104/L1152 写入实测反例（t0 1e-8/USD=1 → t0+1s 0.8e-8/USD=0.8 → t0+70s 0.7e-8；无 T4c 会覆写 USD=0.8 且 70s 裁掉峰前 tick），明确 T4g 不实现/不复制/不模拟 T4c `_relHighestPriceBnb/_relHighestAt` 峰链；独立复跑 JS 探针与该反例一致（有 T4c：`_relHighestPriceUsd=1`、`_relHighestAt=T0`、`_clsTicks` 全留 `[T0,T0+1000,T0+70000]`） |
| fixture 分级 | §9.2 L1587/L1596：`fa-t4g-cls-001` 为 `both`、integration 段 `requires:["T4a","T4c"]`；independent 子段只允许 `patchTokenState` 显式给定 `_relHighestPriceBnb/_relHighestAt` 固定值，测开关/afterFirst9s/`_clsTicks`/`_lastBigTickAt`/60s+1500 prune，且不得主张峰链更新/非峰不回填/peakCutoff |
| 验收与锚点 | §9.3 L1636–1638：`_test_fa_wallet_denomination` H1/H2、`_test_token_classifier` §4 标 Phase 1b（requires T4a+T4c）；`_test_recent_ticks_scan` 纠正为 `_recentTicks` 热路径、非 cls 锚；§9.5 L1692/L1693 Phase 1 列表移除这两测试；新增 Phase 1b 命令（`T4G_INTEGRATION=1 cargo test ... -- fa-t4g-cls-001`）与 item 12（L1711–1721），Phase 2 item 13（L1724）前置包含 Phase 1b 已过；§9.1 L1492 fixture-index 标 `scope:"both", requires:["T4a","T4c"]` |
| 签字 | §1.5 L139 / §6.2 L1263 记录 Lead 已定：`_relHighestPriceBnb/_relHighestAt` 仍归 T4c、cls 轨迹归 T4g、cls 验收 requires T4a+T4c；T4a/T4c 文本同步列为 Lead/PM 文档项（L87 已登记 T4a L658 与 T4c L135/L462 现状） |

**结论：R1 闭合。**

### 8.2 R2 闭合（§2.6 TimeMs f64 放宽清单 23 项）

- §2.6 L247–281 已扩为 **23 行逐项表**，独立对照 HEAD `e073de03` 源码逐项验证覆盖之前漏项及全库剩余时间语义 i64：
  1. `types.rs::EventTick.timestamp: i64` + `EventTick::to_json` `Value::Number(i64)` + `process_tick.rs`/`wallet.rs` 构造点 → **第 2 项**；
  2. `types.rs::TradedBlockPrice.ts: i64` + `state._traded_block_prices` + `process_tick.rs` step 34.2 写点 + `encode.rs::traded_block_json` `Value::Number(e.ts.into())` + `decode_traded_blocks` `decode_i64` → **第 3 项**；
  3. T4b 签名：`activity.rs:441 write_activity_wallet_segment(ts)` + `max_ts_buy`（第 9 项）；`momentum.rs:35 push_rel_price_trend(ts)`、`:53 update_dip_state_hook(ts)`（第 10 项）；`block_window.rs:16 update_block_chain(ts)`（第 11 项）；`quiet_burst.rs:36 snapshot_quiet_exit(ts)`、`:120 quiet_state_update(ts)`、`:157 burst_state_update(ts)`（第 12 项）；`gaps.rs:54 update_substantial_watermark(ts)` + `last_substantial_tick_at js_max2`（第 13 项）；`t4b_factors` 等 `now_ms`（第 14 项）；
  4. 调用方/辅助：`process_tick.rs` `last_tick_at = Some(js_max_i64(prev, ts))`（第 15 项）、`wallet.rs` `tick.timestamp.unwrap_or(0)`/`as f64`/`EventTick`（第 16 项）、`lifecycle.rs` `truthy_or_zero_i64`（第 6 项）、`TokenState::new/created_at_ms`（第 7 项）、`FaTick::from_json value_to_opt_i64`（第 1/17 项）、`js_max_i64` 时间用法（第 22 项）、`PositionSeed.buy_time/from_buy_time/from_encoded`（第 18 项）、`state.rs` 全部 T4a/T4b 时间字段/映射/`prune_*_at`（第 8/19/20 项）、`encode.rs` 全部时间字段/`_actBlockTs` values/`traded_block_json`/`decode_traded_blocks`（第 21 项）、两个 harness 的 `$jsNumber` 时间支持（第 23 项，路径笔误已更正）；
  5. 对 HEAD 全库 grep 剩余时间语义 i64（`activity now_ms/max_ts_buy`、`block_window ts/now_ms`、`encode time fields`、`factor_map now_ms`、`gaps ts/now_ms/js_max_i64`、`lifecycle now_ms/truthy_or_zero_i64`、`momentum ts/now_ms`、`process_tick js_max_i64`、`quiet_burst ts/now_ms`、`state time fields`、`t4b_factors now_ms`、`types timestamp/created_at_ms/ts/buy_time`）逐符号落在 23 项表或明确的保留项（block/logIndex/seq/count/block 键）与后续 T4d/T4f 登记项（`_bundle_counting_since/_last_exit_at/_famous_*_at/_smart_*_at/_inflow_event_at` 等 L269 已说明）中，无遗漏。
  6. §9.5 Phase 1 item 11（L1700–1707）已列出全量放宽回归清单、grep 断言与 T4a 27 + T4b 既有 fixtures 回跑要求。

**结论：R2 闭合。**

### 8.3 非阻断残留闭合

| 项 | 状态 |
|---|---|
| §9.1 无 `fields` getTokenState 行为 | 已改为「沿用 harness 现有行为；核对 HEAD harness 实为返回 `DEFAULT_STATE_FIELDS` 快照；无论哪种不含 T4g 42 字段，fixture 必须显式 fields」（L1517）；独立核对 HEAD `fa-t4a/t4b-fixture-harness.cjs` L464–480/L459–475 确实返回 DEFAULT 快照，描述已正确（仅保留一句「QA §7.3 记为返回 trackedTokens」历史注记，无碍） |
| `_test_recent_ticks_scan` 描述不实 | 已改正为非 cls 行为、不纳入 cls 锚（§9.3 L1637、§9.5 L1693/L1728）；独立 grep 确认无 cls 断言 |
| T4a/T4c cls 归属文本未同步 | §1.2 L87 显式登记现状（T4a L658 仍 `[T4c/OPB]`、T4c L135/L462 写 T4a/T4g）并列为 Lead/PM 文档同步项，主归属已由 §1.5/§6.2 Lead 已定签字锁定，不阻断 T4g 实现 |
| §9.3 表格断行 | 已修复（cls 三行合并入同一表，L1636–1638） |
| `_secVol` 稀疏 JSON roundtrip | §9.1 L1518 与 L1583 已明确 `expect` 落盘/比较前 `JSON.parse(JSON.stringify(expect))` roundtrip（洞→null），Rust dense null 对拍 |
| Phase 1 「不依赖 T4b」陈旧表述 | 已改为「T4a + T4b 已落 Rust 骨架（当前 HEAD `e073de03` 及后续修补）」（§1.5 L136、§9.2 L1587），与当前 HEAD 一致 |
| `ALL_STATE_FIELDS` 并集 | L1517 已明确 `T4a H.ALL_STATE_FIELDS ∪ T4B_EXTRA_STATE_FIELDS(41) ∪ T4G_EXTRA_STATE_FIELDS(42)`，Rust 同步并集；不得仅 `DEFAULT ∪ T4g 42` |

### 8.4 最终结论

**`M1-T4g-spec.md` r3（commit `3128600b`，sha256 `fe60f4d0…f50764`）：PASS。**

- 上一轮残留阻断 **R1（cls Phase 1 依赖 T4c）** 与 **R2（TimeMs 放宽清单不完整）** 均已闭合；上一轮 B1–B8 与 11 条非阻断勘误全部闭合（含 §7.3 小项）。31 键清单/sha、7 个 0 + 24 个 null 空态、B2/B4/B7 实测数值均未变动。
- 非阻断建议（不阻塞放行）：
  1. Lead/PM 按 §1.2 L87 与 §6.2 同步 T4a spec L658、T4c spec L135/L462 的 cls 归属描述；
  2. §9.1 L1517 可删去「QA §7.3 记为返回 trackedTokens」历史括注，只留当前 harness 事实（返回 DEFAULT 快照）；
  3. 落地时按 §2.6 `grep` 断言实查 HEAD 全库无时间语义 i64 残留（含 `_traded_block_prices`/`EventTick`/T4b 签名/`PositionSeed`）。
- 放行：T4g 可派 rust-dev 开工 Phase 1（独立验收）并开始录制 `fa-t4g-*`（`scope:"independent"`）；`fa-t4g-cls-001` 峰耦合段按 Phase 1b（requires T4a+T4c）、mmShape/organic/postpeak 集成段与 neededkeys/slow-groups/keys-integration/defer-order/random 按 Phase 2（requires T4b+T4c+T4e+T4i）门禁执行，Phase 1b/Phase 2 未过不得把 T4g 标为完成。
