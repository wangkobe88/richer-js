# QA 预审报告：M1-T4d（richer-fa 75 键：集中度 / holders 扩展 / 钱包 / 名单族）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js src/market-analysis/launch-price.js src/trading-engine/pre-check/aggregator-routers.js` 为空
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-fa/M1-T4d-spec.md`（1227 行，文件 sha256 `1e35921f7711f3651a88782bfbcb070721ec329f5d6da3783e1620ccc20b26ac`；任务消息中的 sha `5d975f90…` 与 spec §1.1/plan 的**键清单 sha** 一致，两者均已核对）
- 当前工作区 HEAD：审阅期间由 `6c70b333` 推进至 `6b7a2d5b`（并行会话；语义基线 JS 文件与 T4d spec sha 均未变）
- 方法：逐节对照 JS 源码、plan §5.2/§6、T4a/T4b/T4c/T4e/T4f/T4h/T4i specs、Rust 现有 `state/shared/types/encode` 与 harness；独立运行 Node 零 DB/零网络探针与 `_test_*.cjs` 重放；只写本报告，不改 spec/代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4d-spec.md` | **NEEDS-FIX** | 75 键清单/sha、集中度/名单族逐键公式、loader 语义、`_applyWalletAggregation` 槽位与绝大多数数值例经逐项实测与 JS 一致；但存在**跨路径等价断言错误（`_noteSmartInflow` 直推 vs defer）**、**gmgnEntry `unknown` 投影自相矛盾（checked 应为 1）**、**`neededKeys` 占位/共享门规则与 JS 不符/不完整**、**三个数值例不可按所述输入复现**、**跨切片所有权/验收键数未按 Lead 裁定同步**、以及**测试锚漏列（直接测 T4d 键的 `_test_since_entry_factors`）与 harness 异步 loader/错误消息/基线选择缺口**。 |

> **实测要点**：75 键清单与 plan §5.2 / JS `getFactorKeys()`（490 键）/ `pointtype-arm-matrix.json` 完全一致（0 多 0 少），9 切片并集 490、两两零重叠，sha 全部一致；空态 75 键全在场且 **55 零 / 20 null** 与 spec §1.1 精确一致；9 个 roster JSON sha/规模/结构、famous behavior 分组（51 键含 10 unknown → loader 41 键）、sybil 主+manual=825、smartmoney 213（sources.smartmoney，不读 kol）、cheatCrew 4/6 均与 spec 一致；§8 E1/P2/P3/P4/P5/P6/P7/P8/P9/P10/P11/P12(A3–A12)/P13/P15/P16/P17/P18/P19/P20 主值实测复核通过；§9 全部测试文件状态/基线红计数与实测一致。**公式主体未发现误抄**，问题集中在跨路径语义、neededKeys 交叉副作用、若干示例前提、跨切片文档同步与 fixture 可实施性。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 键集、sha、切片互斥、空态默认（零 DB / 零网络）

| 探针 | 实测结果 |
|---|---|
| spec §1.1 列表 / plan §5.2 T4d 块 | 75 键、去重 75、顺序相同；sha256(`sorted.join("\n")`) = `5d975f90de513a000ca92c94e39ace191b724db36e50a43264a7475356d462dc` |
| 9 切片解析 | T4a 38 / T4b 82 / T4c 80 / T4d 75 / T4e 81 / T4f 36 / T4g 31 / T4h 67；两两无重复；并集 490，sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039` |
| `new FourMemeFactorAggregator({}).getFactorKeys()` | 返回 `Set`，490 键，sha 同上；T4d 75 键 0 缺失 |
| `pointtype-arm-matrix.json.factorKeys.keys` | 490 键；T4d 75 键 0 缺失 |
| 空态 `registerToken(createdAtMs=1000000,totalSupply=1e9)` → `buildFactorMap(1060000)` | 75 键全部 `hasOwnProperty`；55 个 `Object.is(v,0)` / 20 个 `null` / 0 其它 / 0 缺失；零集与 null 集与 §1.1 逐键相同 |
| `_SUBSET_FAST_KEY_LIST` ∩ T4d | 23 键，与 §5.5 列表逐键一致；`buildTriggerFactorMap(23键)` 返回恰 23 键、逐键 `Object.is` 与 full 相同 |

### 0.2 §8 数值例/边界独立复测（Node v23.4.0）

| 探头 | 实测结果 | 对照 spec |
|---|---|---|
| P2 集中度基线（supply 1e8；5 买 + 纯卖 + 无钱包买） | 全部 15 个输出、`_circTokens=135000000`、`_walletNetTokens` 序均与 §8 P2 逐值一致（含 `counterpartyOverlapVolume=0.24615384615384617`、`top3=0.75`、`top5=0.9`、`bigHolder 4/0.9/5`） | 一致 |
| P3 无 supply（w1 30M/1.1B） | `top1Circ=100, top1Supply=null, top2Supply=null, top3/5=null, bigHolderShare=null, famousCopySupply=0, devSelf/devHold=null`；**但 `notoriousWalletSupplyPct` 在无 notorious 名单时为 `0`（非 null）**；notorious 名单激活后为 `null` | **§8 P3 L922 缺「notorious 名单激活」前提，见 B4** |
| P4 大写 famous（同址大写 `"0xF1"` vs 名单 `"0xf1"`） | `earlyBnb=0.3, earlyFam=0, famousEarlyBuySharePct=0, famousLifetimeBuyN=1, famousLifetimeBuyBnb=0.3, sinceLastFamousAnyBuySec=null, sinceLastFamousBigBuySec=null, famousFollowSlotMaxWallets=0, smartBotCount=0, famousCopyWalletCircPct=100, famousHoldSharePct=100` | 大小写不对称 quirk 一致 |
| P5 defer 到达序（buy@+3000 / sell@+2000） | buyfirst：`pend=+2000, famousSellPendingSec=3`；sellfirst：`null, null` | 一致 |
| P6 follow 对抗序 | `chain=5, adv=0, lateAll=5` | 一致 |
| P7 smartInflow（3 个**不同**钱包 SM/FAM1/FAM2） | relay `eventAt=+400000`；ready offsets `[0,59999,60000,60001]=[1,1,1,0]`；mirror 正/倒序首见实体分别 `ts=1000,price=1e-9` / `ts=1050,price=1.001e-9`，`amt=0.2, firstTok=2e8`；presence `0.05`：残 4%→0、5%→1（默认 ratio=0 时 96% 清仓仍 1）；cap `6B→null / 5B→eventAt=+3000`；cliff `0.98→null / 0.99→eventAt=+3000`；窗 619s→null | 一致；**但 §8 P7 L930 把 3 实体的后两个都写成 FAM，按字面同一钱包复跑只有 2 实体、eventAt=null、ready=0，见 B4** |
| P8 behavior orphan（F1 buy 0.001 不可靠） | `_famousGrpBuyWallets=null, _famousGrpPosNet={swing:10000000}, famousSwingBuyN=0, famousSwingHoldSharePct=0, famousLifetimeBuyN=0, famousHoldShare=100` | 一致 |
| P9 firstBigBuyer | `0.299→null`；`0.3 token=0→null/latch null`；`0.3/50M sell40M→20`；`A0.5→B0.4` 与 `B0.4→A0.5` latch 分别锁 A/B（到达序敏感） | 一致 |
| P10 bigBuyers（dust=0.015/1e-6=15000） | buy .19/20k→`1/1`；sell10k→`1/0`；sell5k→held 0；buy .01/20k→`1/1`；0.189 不入队；0.019+0.002 与 0.01+0.01 阈值累计→`smartBotCount=2` | 一致（`_test_golden_pit_factors` 14/14 复跑通过） |
| P11 sweep / maxBlockBuyCircPct | supply 1e8：block100 1.0B/12,345,678 tok + block101 8.0B/87,654,322 tok → `maxBlockBuyCircPct=87.7, maxBlockBuyWallets=1, postSweepMedBlockBuyBnb=null, _circTokens=1e8` | 一致 |
| P12 smartBigPos | A3–A12 通过 `_test_smart_unwound_release`（A–D 全过）；compaction（**卖 tokenAmount 传 −0.5e6 时**）精确复现 `evs=142, base={net:215000000,pk:215000000,pc:4.300000000000003,bt:172000000,bb:3.4400000000000026}, cur={net:333500000,pk:333500000,pc:6.669999999999968,bt:267000000,bb:5.339999999999974}, lastSeq=8990` | 一致；**但按字面「卖 0.5e6（正数）」复跑值不同，见 B4** |
| P13 roster 清空前/后 | 构造 1 supplier/famous/w1 买 .3/10M→卖 .1/1M、w2 买 .1/1M；before/after 全部 27 键与 §8 P13 逐值一致（`smartBotCount 1→1; sniper/maxCopy 90→null; famousCopyCirc 90→0; supply .9→0; buyShare 75→0; holdShare 90→0; early 75→75; follow 1→1; lifetimeN 1→1; pend 2→2; scalperBuyN 1→1; notorious 90/.9→0/0; smartCopy 90→0; smartBigPos 90/1→null/0; smartLifetime 1→1; sinceSmart 3→3; recentSmartSell .1→.1; machineNet .2→.2; gmgnProfiled 50→50; cheatCrew .3/1→0/0; sybil 90→0; buyVolEx .1→.4; holdersExSybil 1→2） | 一致 |
| P14 E1 全名单 | 75 键全量输出与 §8.2 表逐项一致（`top1Circ 22.22222222222222, top2Circ 40.74074074074074, top3 .075, top5 .09, maxBlockBuyCirc 0, sweepWallets 1, postSweep .15, sniper 55.55555555555556, gmgnUser 33.33, gmgnProfiled 20, famousBuy 22.8, early 65.42, follow 2, hold 55.56, scalper .2/1/22.22/7.5, swing .5/1/33.33/8.5, smartBigPos 100/1, notorious 14.8148/2, cheatCrew .1/1, sybil 40.7, buyVolEx 2.42, machineNet .5, bigBuyers 2/2 …），`_circTokens=135000000, totalBuy=3.07, holders=4` | 一致 |
| P15 neededKeys `{age, top2HolderSupplyPct}` | 11 个样本值逐项一致；但见 B3 的其余 neededKeys 交叉副作用问题 | 样本一致 |
| P16 dump（SAFUPILL） | now=+4800→`max 4, sec 0.6, best={wallet:0xf91a,mb:4,lastSellTs:+4200}`；now=+11000→`sec 6.8`；地址 tie/等额最早 seq/无块号回退/重扫计数（B2 0/4/0）均随 `_test_fa_factor_map_hot_path`/`_test_mm_big_buyer_dumping_arm` 通过 | 一致 |
| P17 dev | `_test_dev_unwound_arm` A1–A12 复跑通过（11/9/10/0、无 createTxHash 0/9、supply0 null、prune 复流 0/1） | 一致 |
| P18 名单精确值 | copy FLY=`25/122×100=20.491803278688526`（test≤0.1）、sybil 乌龟 `80/130→61.5`、notorious `50/50` 与 `75/30`、cheatCrew `.6043/3`、sniper top20 `7.073170731707316`、smartBot `.019 alone 0 / +.002 1 / .01+.01 1→2`、gmgnUser `33.33/53.85/42.86/20`、gmgnProfiled `null/0/50/66.67/100` | 一致 |
| P19 near/zone 边界（fourmeme `4496173469e-18`） | curVs `10→0/0/0/0`；`10.01→1/.1/.1/.1`；`40→1/.1/.1/.1`；`40.01→0/0/.1/.1`；`60→0/0/.1/.1`；`60.01→0/0/0/0`（nearBuys/nearBnb/zoneBuy/zoneSell） | 一致 |
| P20 路由/画像 | A 直连 100、B 路由 50 → 33.33；清 B→0；清 A→0；fallback router 25 → 42.86；清 B→20；gmgnProfiled 1/1→100、1/2→50、2/3→66.67；无买家 null、未加载/空 0 | 一致 |

### 0.3 JS 单测锚重放（`node test/_test_<名>.cjs`）

| 测试 | 实测 | 与 spec §9 一致性 |
|---|---|---|
| `_test_famous_share_factors` | 21/0 rc0 | 一致 |
| `_test_famous_behavior_factors` | 46/1 rc1（仅 I3 源码锁红） | 一致 |
| `_test_famous_follow_slot` | 17/17 rc0 | 一致 |
| `_test_copy_wallet_roster_factors` | 34/0 rc0 | 一致 |
| `_test_sybil_cluster_factor` | 31/0 rc0 | 一致 |
| `_test_notorious_wallet` | 14/14 rc0 | 一致 |
| `_test_cheat_crew_roster` | 17/0 rc0 | 一致 |
| `_test_gmgn_user_pct_factor` | 15/0 rc0 | 一致 |
| `_test_gmgn_profiled_pct` | 8/8 rc0 | 一致 |
| `_test_gmgn_entry_check` | 43/0 rc0 | 一致（但 spec §6.2 #17 文字反，见 B2） |
| `_test_smart_inflow_factors` | 27/0 rc0 | 一致 |
| `_test_smart_unwound_release` | 80/1 rc1（仅 H1 源码锁红） | 一致 |
| `_test_smart_money_trend_climb` | 31/31 rc0 | 一致 |
| `_test_creator_reserve_retired` | 12/0 rc0 | 一致 |
| `_test_top2_holder_circ` | 24/0 rc0 | 一致 |
| `_test_top_holder_supply` | 20/0 rc0 | 一致 |
| `_test_dev_unwound_arm` | 48/0 rc0 | 一致 |
| `_test_wallet_net_single_pass` | 11/0 rc0 | 一致 |
| `_test_k_group_no_materialize` | 12/0 rc0 | 一致 |
| `_test_golden_pit_factors` | 14/14 rc0 | 一致 |
| `_test_mm_big_buyer_dumping_arm` | 26/0 rc0 | 一致 |
| `_test_fa_factor_map_hot_path` | 7/7 rc0 | 一致 |
| `_test_circ_denominator_cap` | 19/0 rc0 | 一致 |
| `_test_fa_deferred_wallet_feeding` | 49/0 rc0 | 一致 |
| `_test_fourmeme_fa_factors` | 42/0 rc0（进程内 `git show 7cbbdee`） | 一致 |
| 基线红：`_test_mm_famous_heavy_arm` / `_test_mm_machine_net_buy_heavy_arm` / `_test_mm_thin_main_blocks_arm` | 9/5、5/2、8/4（rc1，均非 T4d 公式） | 一致 |
| 参考：`_test_mm_pure_pair_arm` 37/0、`_test_mm_small_bundle_share_high_arm` 16/0、`_test_high_hold_retail` 48/0、`_test_quiet_hold_low_turnover_type` 17/0、`_test_fa_wallet_denomination` 62/0 | 全通过 | 一致 |
| **补测（plan 列 T4d 但 spec 未列）**：`_test_since_entry_factors.cjs` | **109/0 rc0**（K/M/N 直接验 T4d 键，J/L 验 T4d 计数器） | **spec §9/§11 漏列，见 B6** |
| **补测**：`_test_mm_notorious_holder_arm.cjs` | 9/0 rc0（plan T4d 测试清单列出；消费 notorious 两键） | spec 未列，见 B6 |
| **补测**：`_test_gmgn_router_share.cjs` | 7/0 rc0（plan T4d 清单列出，但键属 T4b `tradesRouterPct/gmgnRouterBuySharePct`） | 建议在 spec 注明归 T4b |
| **补测**：`_test_smart_money_trend_climb.cjs` 等其它 T4d 键出现的门/臂测试 | 多个通过；非 FA 计算主体 | plan/spec 已按主体归属 |

### 0.4 roster 文件实测（sha / 规模 / loader）

实测 9 文件 sha 与 §3.3 表**逐项一致**；loader 实跑：

- copy 351；famousCopy 51；famousBehavior 41（真文件 behavior 51 键：scalper 10 / swing 12 / holder 7 / partial 12 / unknown 10，loader 跳过 unknown → 41）；notorious 5；smartmoney 213（sources.kol 94 不读，snapshots=72 为数字）；machine 1734（v3）；gmgnProfiled 5271；sybil 825（主 819 + manual 6，clusters 155）；cheatCrew 6（v4）。
- `config/rosters/famous-wallet-profiles.json`、`bluechip-owner-wallets.json` 未被 FA 加载；`freshWalletWinrates` 由引擎 `src/core/fresh-wallet-profiles.js` 加载后 `setFreshWalletProfiles` 注入（已核对，`Number(r.winrate)||0`、address 小写、失败 throw）。

---

## 1. 已核对一致（无需修改的部分）

1. **键清单/哈希/覆盖/空态**：plan §5.2、spec §1.1、JS `getFactorKeys()`、`pointtype-arm-matrix.json` 全一致；§5 75 行逐键逐一核对源码公式、窗口、0/null、舍入与大小写规则，主体无误抄；空态 55 零/20 null 精确一致。
2. **参数与常量**：`FACTOR_PARAM_DEFAULTS` 18 项 T4d 参数 + `holderDustBnb/slowDevAvgWinMs/minPriceUpdateBnb` 与 Rust `config.rs` 字段/默认值逐值一致；常量（`FOLLOW_WIN_MS=2000`、`FOLLOW_ANCHOR_MAX=16`、`SMART_POS_KEEP_EVTS=128`、`SNIPER_TOKEN_COUNT_THR=50`、各键组）与源码一致；`_floorLaunchPriceBnb`/`resolveLaunchPriceBnb`/`AGGREGATOR_ROUTER_ADDRS` sha 与内容一致。
3. **名单 loader 语义**（§3.3）：9 文件 + behavior 解析/schema 防线/ENOENT/损坏/幂等（空 Set/Map truthy、失败可重试）/手动锚定/sybil main 缺不读 manual/manual 错已落主集/smartmoney 无 sources vs 无 smartmoney/cheatCrew 两形状与空串/大小写归一，全部与 JS 源码一致；DB loader（smart_bot/sniper）分页/4 次重试/token_count≥50/地址原样与 fresh loader 契约与源码一致；实际路径 `config/rosters/smartmoney-accum.json` 与注释漂移已如实注明。
4. **`_applyWalletAggregation` 顺序与 T4d 槽位**（§4.1/§4.2）：与 JS L3676–4361 逐行核对，槽位顺序（EPR→maxSingle→entrySmallSell→firstBlockBuyer→sellBlockMap→bundleBlocks→dev→totalTrades→slowDev→walletEvents→bcRing→equalBundle→netTokens→roundTrip→fbExit→allHold/fresh→smartPos→famousGrp→holderCount→holderCountExDust→bigBuyersHeldDust→firstBigBuyer/routed→K 组 gmgn/cohort→walletDump→16.1–16.10→holderTrend→activity/follow/prune→launch/circ/bundle）与属主标注与 T4a 槽位表一致；`_slowDevBuyRing` 写点与 T4e §6.11 契约一致。
5. **逐族公式/边界/大小写**：
   - top1/top2/top3/top5/bigHolder/counterparty/sniper/smartBot/gmgnUser/gmgnProfiled/maxCopy/famousCopy/famousBuyShare/famousHoldShare/famousEarly/famousFollow/famousLifetime/participant/groups/smartCopy/smartBigPos/notorious/cheatCrew/sybil/dev/dump/firstBigBuyer/machine/inflow/gmgnEntry/bigBuyers 逐键公式与 §5.1–§5.4 一致；
   - 大小写矩阵 §2.6 经源码逐行核对与 P4/P13 实测为真（含 `_famousCopyWallets` 混合 raw/lower、`_smartMoneyWallets` 混合、`_gmgnProfiledWallets`/`_machineWallets` raw、`_isInflowWallet` raw、读点 lower、dev lower、dump raw 等）；
   - 舍入（`Math.round(x*10)/10`、`Math.round(x*1000)/10`、`Math.round(x*1e4)/1e4`、`Number/parseFloat(toFixed(...))`）与 null/0 语义（含 `famousCopyWalletSupplyPct=0` vs `notoriousWalletSupplyPct=null`、`maxCopy/sniper` null fail-closed、`famous*` fail-open 0、`smartBigPosRemainPct` null）一致；
   - `_sweepBlockStats` 平局三键/后块中位/舍入、`maxBlockBuyCircPct` 三路径公式、`_maxBuyBlockWallets` 空钱包块 quirk（E1/P11）、`maxBuyBlockWallets` 与 `_blockBuyWalletsAll` sweep 异源均一致；
   - `_dumpQualOf/_dumpBetter/_dumpScan/_dumpTouch` 全序/tie seq/地址升序/重扫不变量一致；
   - `_noteSmartPosition/_smartPosStep/_smartPosReplay`（seq 键、late、稳定排序、压实 256→128、`seq` 相等非 late、`cur` 原地更新）与源码一致；P12 数值在正确输入下精确复现；
   - `_noteFollowCrowd` 闭窗/16 锚逐出/扫环/大小写不敏感、`_noteFamousFlow/_noteSmartFlow` 挂起/裁剪/窗、`_noteSmartInflow/_evalInflowEvent` 镜像/在场腿/链额/容差/首事件 write-once 与共享实体引用语义一致（P7 镜像/在场腿已复测）；`_noteFamousLifetimeBuy` 组/notorious 写时快照/旧 3 参 ts 守卫一致。
6. **T4d 构建读点/neededKeys 大框架**：`_circDen`、top20 单趟、`_need`/`_needAny` 主门、subset 23 键、P15 样本值、23 fast 键 Object.is 全等均与 JS 一致（除 B3 列出的占位/交叉副作用不完备）。
7. **§8 数值例**：除 B4 列出的前提/输入问题外，P2/P4/P5/P6/P8–P11/P13–P20 均 Node 实测复现；E1 全量输出表逐值一致；P17 通过 JS 单测复现。
8. **§9 测试锚基线与计数**：所有列出的测试文件存在、通过/失败计数与失败原因（源码锁红/注册表臂漂移）与实测一致（仅漏列问题见 B6）。
9. **跨切片对齐项（与 Lead 裁定一致）**：`_applyWalletAggregation` 按 T4a 槽位切分（T4d 只 `[T4d]` 行含 `_slowDevBuyRing`）；名单计数 9 JSON + 2 DB + fresh；`_evenBuyBuckets` 归 T4e；`_maxBuyBlockWallets/_blockBuy*All` 写点归 T4e；`_walletEvents/_bcRing/_fbExitAt/_firstBlockBuyerBnb` 归 T4f；`_noteFollowCrowd` 调用点与 T4b 活动环一致；holderTrend 写入在 activity 之前与 T4c spec 一致。
10. **停用依赖**：T4d 75 键无条件产出，不依赖 narrative/cheat/accountHealth/OPG 服务；`gmgnEntry` 仅投影共享 override（默认 checked0/present null/三计数 null）；fresh 仅注入面；Rust 无需新增外部依赖；`Error`/undefined 等编码框架（`$jsThrow/$jsUndefined/$jsMap/$jsSet/$jsNumber`）已存在。

---

## 2. Blocking 缺口（须修正/签字后再派 rust-dev 与录制 fixture）

### B1. `_noteSmartInflow` 直推 vs defer 等价断言与 JS 不符（跨路径错误）

**位置**：spec §2.5 L159（「直推 ≡ defer…除 near/zone 与 earlyBuy 外均应一致」）、§4.5 L661 行尾注、§4.6 L685（smartInflowReady 分类未列 direct/defer）、§10.2 L1115（`fa-t4d-defer-order-001`「全键差集应为空」）、§10.5 L1188（「差集仅 §2.5 记录边界」）。

**JS 事实（Node 复现）**：
- 直推 price 段 B（JS L2686–2693）条件为 `!deferWallet && blockNumber !== null && (isBuy ? bnbAmount >= inflowMinFirstBnb : bnbAmount > 0) && walletAddr && _isInflowWallet(walletAddr)`；它位于 outlier 判定/`priceReliable` 之前，**不读** `chainLate`/`priceOutlier`/`price_outlier`，也不要求 `bnbAmount >= minPriceUpdateBnb`。
- defer 路径 price 段 B 被 `!deferWallet` 跳过；wallet 段 16.10（JS L4052–4058）要求 `vars.smartBotEligible === true`；`applyWalletTick`（JS L4391–4392）定义 `smartBotEligible = tick.price_accepted === true && bnbAmount >= minPriceUpdateBnb`；引擎 collector 透传 `price_accepted = priceFa.priceAccepted === true`（`priceAccepted = !chainLate && priceBnb>0 && !priceOutlier`）。
- 因此**对 outlier 行、chainLate 行、以及 0<bnb<0.002 的卖单**，直推会喂 `_noteSmartInflow`，defer 不会（即使 `price_accepted` 正确透传为 false）。实测：smart 名单 `{sm1,sm2,sm3}`；t1 sm1 买 .1@1e-6/blk1，t2 sm2 买 .1@1e-3/blk2（触发 `_acceptPrice` outlier），t3 sm3 买 .1@1e-3/blk3 → 直推 `ents=[sm1,sm2,sm3], _inflowEventAt=T0+3000, smartInflowReady=1`；defer（`price_accepted=[true,false,true]`）`ents=[sm1,sm3], _inflowEventAt=null, smartInflowReady=0`。
- 另：直推 price 段 B 用该 tick 的 `sender_address || trader_address || null`；defer wallet 段用真 sender（若价格段 sender 缺失且 trader 落在 inflow 名单，亦可能不同）。

**要求修改**：
1. §2.5 等价断言改为：直推≡defer 的例外至少包括 (a) `_famousNearLaunchBuy*`/`_famousLaunchZone*` 锚读取时机；(b) **`_noteSmartInflow`/`smartInflowReady`（非可靠行：outlier/chainLate/低额卖单；direct price 段 B 无 priceReliable/outlier/chainLate/minBnb 门，defer 16.10 需 smartBotEligible）**；`earlyBuy` 两路条件等价（可说明不再作为例外，除非 `price_accepted` 不可靠）。
2. §4.5 L661 补充「direct B 在 outlier/chainLate/低额卖单上照跑，defer 因 smartBotEligible=false 漏写」；§4.6 `smartInflowReady` 行补 direct/defer 路径相关。
3. §10.2 `fa-t4d-defer-order-001` 不得断言全键差集为空；须分别覆盖非 outlier、outlier、chainLate、低额卖单四类，按各路径 JS 实测录制；`fa-t4d-random` 同步。
4. §10.5 item 7 改写为「差集按 §2.5 例外表逐键断言（含 `_noteSmartInflow` 路径差）」。

---

### B2. §6.2 #17 `gmgnEntry state='unknown'` 投影与 JS/§5.4 自相矛盾（checked 应为 1）

**位置**：spec §6.2 L898：「`state='unknown'` 投影同未检查（**checked 0**/present null/计数 null…）」；对照 §5.4 #69 L817、#70 L818、§5.2/Q2 以及 JS L11846–11856。

**JS 事实**：
```js
const _ge = state.tokenAddress && _gmgnEntryOverrides
  ? _gmgnEntryOverrides.get(state.tokenAddress) || null : null;
factors.gmgnEntryChecked = _ge ? 1 : 0;
factors.gmgnEntryPresent = _ge ? (_ge.state === 'entered' ? 1 : _ge.state === 'none' ? 0 : null) : null;
factors.gmgnEntrySmartWallets = _ge && _ge.state !== 'unknown' ? _ge.smartWallets : null;
```
只要存在 truthy 快照（`{state:'unknown'}` 或 `{}`），`gmgnEntryChecked = 1`、`present = null`、三计数 `null`（unknown）或 `undefined`（非 unknown 缺字段）。Node 探针：`FA.setGmgnEntryFactors('0xt',{state:'unknown'})` → `gmgnEntryChecked=1, gmgnEntryPresent=null, smart/whale/renowned=null`。（JS 源码注释 L12160 自述 checked=0 是陈旧注释，不可照抄；引擎 writer 对 unknown 不 set 所以生产不出现该快照，但手工/测试投影按代码为 1。）

**要求修改**：把 L898 改为「`state='unknown'` 快照：`checked=1, present=null, 三计数=null`（引擎 listener 对 unknown 不调 set，故生产常态无快照）；无快照/空对象（`|| null`）→ checked=0/present=null/三计数 null」。同步 §10.2 misc/fixture 的 unknown 期望（与 T4h spec P6 一致）。

---

### B3. `neededKeys` 占位/交叉副作用与 JS 不符且不完备

**位置**：spec §5.5 L829/L831/L833–834、§5.2 L784、§5.1 #1–#2、§10.2 `fa-t4d-subset-001` L1118、§10.5 item 9 L1190。

**实测偏差**：
1. **键数错误**：L831 写「完整 `_buildFactorMap` 带 `opts.neededKeys`（返回 **490**/字面量全键）」。实测 `_buildFactorMap(state, now, {neededKeys:new Set(['age'])})` 返回 **445** 个自有键（空态无 neededKeys 的 full build 也是 467 而非 490；`getFactorKeys()` 490 含 23 个渐进键；T4i spec 明确 base 445）。请求 `holderTrendDataPoints` 时为 447（按 need 追加 2 键）。必须改为「字面量 base 445（+按 neededKeys 按需追加键；完整空态 467；getFactorKeys 490 含渐进 23）」并使 fixture 断言按 slice 计算。
2. **famous 组共享门未写全**：源码读门是 `_needAny(_FAMOUS_GROUP_FACTOR_KEYS) && state._famousGrpBuyWallets`，一旦请求任一 group 键即计算并发射**全部 16 键**真实值。实测（w1=scalper、w1 买 .3）`_buildFactorMap(st,now,{neededKeys:Set(['famousSwingBuyN'])})` → `famousSwingBuyN=0, famousScalperBuyN=1, famousScalperBuyBnb=0.3, famousScalperHoldSharePct=100, famousScalperSinceBuySec=3`。spec L784 只写 `_famousGrpBuyWallets` 门，L833 只写未请求时 16 键 0/null；须补「`_needAny` 共享计算 + 16 键同真」。
3. **notorious 共享门**：L833 写「未请求时 `notoriousWalletCircPct/SupplyPct=0`」；实测请求 `notoriousWalletCircPct` 且名单激活 supply=0 时 literal 输出 `notoriousWalletSupplyPct=null`（非 0）；supply>0 时输出真实值（如 100/1）。须注明 `(need circ || need supply)` 共享计算。
4. **top1/top2 与 `_circDen` 交互（可 >100）**：`_circDen` 仅当 `_needAny(_CIRC_DEN_FACTOR_KEYS)` 才累 Σ正净，且该键集**不含** `top1HolderSupplyPct` / `top2HolderSupplyPct`。实测场景：A 买 10M（circTokens=10M）、B 纯卖 5M（circTokens=5M、posNet=10M、circDen_full=10M）：
   - full：`top1HolderCircPct=100, top2HolderCircPct=100`；
   - `neededKeys=['top1HolderSupplyPct']`：`top1HolderSupplyPct=1` 但 `top1HolderCircPct=200`（用 `_circDen=max(_circTokens,0)=5M`）；
   - `neededKeys=['top2HolderSupplyPct']`：`top2HolderSupplyPct=1` 但 `top2HolderCircPct=200`、`top3=0.01, top5=0.01`；
   - 另 top20 趟由 7 键任一触发时还会同时真实计算 `gmgnUserPct`/`devHoldSupplyPct`（探针：w1 路由买 .3/10M + dev 买 .3/5M，请求 `top2HolderSupplyPct` → `gmgnUserPct=66.67, devHoldSupplyPct=0.5`）。
   §5.1 #3 虽列了 `_top20` 门键、§4.7 列了 `_circDen` 门，但 §5.5 未说明「请求兄弟键会算出非占位值、且 top1/top2 Circ 在 uncapped circDen 下可 >100」；须在 §5.5 逐项列明共享趟/门副作用（或给出交叉副因子表）。
5. **bundle 跨键副作用**：L833 括注「bundle IIFE 非 full 分支返回 ZERO」易被读成未请求即 0；实测 `neededKeys=['bundleClusterSize']` → `maxBlockBuyCircPct=100`（full `_bundleClusterFactors` 同算），`neededKeys=['age']` 或仅 `maxBlockBuyCircPct` 时才 0/特算。须与 T4e §7.9/T4i 对齐写明。
6. **shared 门其它同型**：`cheatCrew*` / `sweep*` / `smartBigPos*` / `maxBlockCopy`（`_need` 单键）等；至少把「哪键触发哪趟/哪组共享计算」完整列在 §5.5（当前仅散落在 §5 各键备注）。

**要求修改**：修正 L831 键数；在 §5.5 增补共享门副作用清单（top20 趟、`_circDen` 门、sybil `_needSybil`、notorious、famousCopy、famous 组 16、smartBigPos、top1、bundle、sweep、cheatCrew），并把 `fa-t4d-subset-001` 扩为含这些交叉用例（或明确交由 T4i 的 neededKeys fixture 逐项锁定并由 T4d 实现）。这是 blocking 级，因为按文字独立门实现会在 T4i/neededKeys 对拍中产生整批差异。

---

### B4. §8 数值例/输入前提错误（会被 fixture/实现当 oracle）

| 位置 | 现文 | Node 实测反例 | 正确期望/修正 |
|---|---|---|---|
| §8 P3 L922 | 「w1 买 30M/1.1B → … `notoriousWalletSupplyPct:null` …」未说明 notorious 名单激活 | 无 roster 时 `notoriousWalletSupplyPct=0`；仅 `setNotoriousWalletsForTest(new Set(['n1']))` 且 `totalSupply=0` 时返回 `null`（`notoriousWalletCircPct=0`） | 补前提「notorious 名单激活」或把示例期望改 0；正文 §5.4 #57 语义正确 |
| §8 P7 L930 | 「接力（SM@1000、FAM@200000、FAM@400000…）→ ready [1,1,1,0]，`_inflowEventAt=T0+400000`」 | 同一 `FAM` 钱包重复买会命中 `ents.has(wallet)` → 只有 2 实体、不 eval → `eventAt=null, ready=0`；改用 3 个不同钱包（SM/FAM1/FAM2）才得到题述值 | 标明 3 个不同钱包（如 SM/FAM1/FAM2） |
| §8 P12 L940 | 「compaction probe：400 笔（i%3=2 卖 0.5e6 其余买 1e6，bnb 0.02/0，seq 5000+10i）→ evs=142,base={net:215000000,...},cur={net:333500000,...}」 | 若调用 `_noteSmartPosition(..., tokenAmount=+0.5e6)`（卖单正 token 量，生产口径），`d=-tokenAmount` → 实测 `evs=142,base={net:129000000,pk:129500000,pc:2.5900000000000016,bt:172000000,bb:3.4400000000000026},cur={net:200500000,pk:200500000,pc:4.009999999999981,bt:267000000,bb:5.339999999999974},lastSeq=8990`；题述数值仅当卖单传 **负** `tokenAmount=-0.5e6`（`d=-(-0.5e6)=+0.5e6`）时复现 | 明确 helper 输入的卖单 `tokenAmount` 符号（建议用正 token 量重录期望，或注明负值 quirk 并同时锁正/负两例） |

**要求修改**：上述三处按 Node 实测修正；P12 需同时说明 `_noteSmartPosition` 的 `d = isBuy ? tokenAmount : -tokenAmount` 对传入负 tokenAmount 的符号翻转（生产 `token_amount` 非负，sell 会得到负 d；直接 helper 传入负值会得到正 d）。fixture 录制必须按实际输入（正/负）分别锁。

---

### B5. 跨切片所有权/验收文档未按 Lead 裁定同步，且 T4d spec 仍保留开放措辞

**位置/事实**：
1. **gmgnEntry 5 键（Lead 裁定：T4d 负责投影/默认，T4h 排除）**：T4d spec §1.4 #4 L65、§10.6 Q1 L1198 仍写「静态 API 可随 T4d 一并落（或留给 T4h）… 见 Q1」；`fa-t4d-misc-001` L1113 写「gmgnEntry 投影（**if T4d owns**）」。同时 T4h spec §1.4 L194/L204-205、OPEN-Q2 L1021 仍提议「T4h 单一实现（含投影块 + set/get/clear API）」，与 Lead 裁定/ T4d spec 冲突；`SharedFaState.gmgn_entry_overrides` 已在 `shared.rs`。必须：T4d spec 把 5 键投影/默认/API 落实为确定项（删除 if/建议措辞），同步 T4h spec 排除 5 键；明确静态 API 唯一属主（建议 T4d，T4h 只经 shared 注入）避免双实现。
2. **`maxBlockBuyCircPct` / `_sweepBlockStats`（Lead 裁定：T4d 提供共享纯 helper，T4e 调用同一 helper，禁止双公式）**：T4d spec §1.4 #3 L64、§10.4 L1168、Q13 与裁定一致；但 T4e spec §1.3 L142/L143、Q1 L160/L162/L1746 仍写「T4e 提供 `_sweepBlockStats`… T4d 调 T4e helper」「`_bundleClusterFactors` 返回 12 值含 maxBlockBuyCircPct」并在 Q1 建议 T4e helper/T4d 发射。须同步 T4e spec/plan/ledger 为「T4d 提供 helper，T4e `_bundleClusterFactors` 调用同一 helper」；否则双公式漂移风险。
3. **T4a `holdersExSybil` `_needSybil` 门（T4d Q7 L1204 / §1.4 #5 L66）**：T4a spec L889 现文仍为 `sybilRosterActive = _sybilClusterWallets && size>0`，缺 `_needAny(_SYBIL_FACTOR_KEYS)`。实测：名单激活、w1/w2 买 30M/20M，`_buildFactorMap(neededKeys=['age'])` → `holdersExSybil=2, buyVolumeBnbExSybil=0.7, sybilClusterHolderCircPct=0`；请求 `holdersExSybil` 或完整路径 → `1, 0.2, 60`。T4a spec 应补此门并让 T4a 实现使用 T4d `sybil_stats` 的 `active`；否则 T4a/T4d 两处口径冲突。另 T4a spec §1.3 行 T4d 仍列 `_evenBuyBuckets`，而 T4d/T4e 已定归 T4e，需同步移除。
4. **298 键验收依赖 T4c 未落地**：spec L24/L1102/L1124/L1180 固定期望 `getFactorKeys` = T4a+T4b+T4c+T4d+23 = 298。当前 Rust `types.rs` 只有 `T4A_KEYS/T4B_KEYS`（T4c 未实现；T4b 实现为工作树未提交）。若 T4d 先于 T4c 落码，期望应为 218（38+82+75+23）而非 298；建议仿 T4e spec 写成按已落切片参数化（或明确 Gate 要求 T4c 先落并更新 298 断言）。`fa-t4d-default-001` 同。

**要求修改**：完成上述 T4d/T4e/T4h/T4a spec 同步并记录 Lead 裁定（或由 Lead 在 Gate 前签字）；T4d spec 删除 Q1/Q7/Q13 的「待定/if」措辞；键数期望参数化或声明 T4c 前置。

---

### B6. 测试锚漏列 + harness 可实施性缺口

**A. 测试锚漏列（直接测 T4d 键）**
- **`test/_test_since_entry_factors.cjs`（109/0 rc0）未列入 §9/§11**：K 段直接验 `sinceLastFamousBigBuySec`/`recentFamousSellBnb`（含 123.5s = (now-lastAt)/1000、窗口）；M 段直接验 `sinceLastSmartBigBuySec`/`recentSmartSellBnb`；N 段直接验 `machineNetBuy180`（正/负/窗/裁剪）；J/L 段验 `_famousNearLaunchBuys/_famousNearLaunchBuyBnb/_famousLaunchZone*` 计数器（T4f 输出经其计算）。T4f spec L1069 明确写「K/M/N 属 T4d 键不归本片」，故 T4d 必须列入并重放「K/M/N（+ J/L 计数器）」。
- **`test/_test_mm_notorious_holder_arm.cjs`（9/0 rc0）**：plan T4d 测试清单 L365 列出，直接消费 `notoriousWalletCircPct/notoriousWalletSupplyPct` 臂真值表（T407 双条件/缺席 fail-open）；§9 仅列了其它臂测试（如 mm_pure_pair/small_bundle 等）而无此文件，建议加入类型锚/非 T4d FA 主体说明。
- `test/_test_gmgn_router_share.cjs`（7/0 rc0）plan T4d 清单列出，但键属 T4b（`tradesRouterPct/gmgnRouterBuySharePct`）；建议明确归 T4b（T4b §8.3 已列）。

**B. harness 与 fixture 可实施性**
1. **loader ops 异步缺口**：现有 `scripts/rust-parity/fa-t4a-fixture-harness.cjs` / `fa-t4b-fixture-harness.cjs` 的 `executeFixture` 是**同步**函数（无 async/await；T4b harness L601）；而 9 个 roster loader 全部是 `static async load*`（L1806/L1854/L1912/L1955/L1999/L2092/L2144/L2187/L2241/L2290/L2346）。§10.3.3 设计的 `callLoader` 若同步调用只会拿到 Promise，无法 inspect Set/Map；须明确把 fixture executor/recorder 改为 async（或在 loader 专用异步 runner 中 await），并规定 `callLoader` 的记录顺序/等待语义。否则 `fa-t4d-rosters-loader-001` 无法按 spec 实现。
2. **loader 异常期望口径**：harness 对 op 抛错直接 `encode(e)` 为 `$jsThrow {name,message}`（T4b harness L248–249），compare 按 full message 比；而 JS loader 的 schema 错消息含绝对路径（`path.resolve(...)`），JSON.parse 损坏消息含 Node v23 特有位置文案；§10.4 却只要求「复刻 schema 判定/错误消息，测试锁定关键 message **片段**」。须明确：要么 Rust 精确复刻完整 message（含注入路径/固定损坏文案），要么 fixture 对 loader 异常只记录/比较 `{name, threw}` 或定义 message 归一（例如 fsStub 的 corrupt 固定 Node 同版文案 + 路径注入同值）；否则 loader 失败 fixture 必红。另 `fsStub` 的 ENOENT 必须抛带 `code='ENOENT'` 的 Error（否则 loader catch 分支不认）。
3. **harness 基线选择**：T4b 已落 `fa-t4b-fixture-harness.cjs`（含 `SLICE_CONFIG`、`expectIds`、T4A∪T4B 投影、`getFactorKeys` 参数化、`pruneRelPriceTrend` 等），而 T4d §10.3 仍以 T4a harness「移除硬编码 61」为基础建议。建议明确基于 T4b harness 增加 T4d slice（T4D_KEYS/T4D_KEY_HASH、投影组合、getFactorKeysExpected 298/参数化、`ROSTER_SETTERS` 加 sybil、ASYNC loader），避免两份 harness 分叉；并注明 T4a 旧 fixture 顶层无 `expectIds` 时跳过（T4b 已实现）。
4. **`fa-t4d-sweep-001` 三路径范围**：T4d 只发射 `maxBlockBuyCircPct`；完整 `_bundleClusterFactors` 属 T4e。若 T4d 先于 T4e 落码，Rust 完整路径 `maxBlockBuyCircPct` 走 T4d helper（与 JS full 路径值以同类公式对拍），三路径同值应明确「T4d helper/subset/neededKeys 内联」与「JS full `_bundleClusterFactors` 录制期望；Rust 全路径在 T4e 落下后由 T4e 调 T4d helper 验收」，否则 T4d 无法独立交付该 fixture 全路径。
5. **Q2 缺失字段与 §10.4 类型**：§10.4 写 `FactorValue` 无需新变体（全 Number/Null），但 Q2/T4h spec 允许 `gmgnEntry*Wallets` 缺字段为 JS `undefined`（`$jsUndefined`）；需明确 T4d fixture 只使用显式三字段快照（`smartWallets:null/number` 等），或 Rust 输出支持 Undefined 编码；生产 writer 不会缺字段（已核对 `GmgnEntryCheckService._classify` 仅 entered/none 写 set 且三键均有限数；unknown 不 set），故 Q2 可按 Lead「不影响生产路径可接受」落定，但 spec 应把 fixture 约定写死。

---

## 3. 非阻断勘误 / 精确化建议

1. **§4.3 L555 顺序句与 JS/下表不一致**：现文「A →（outlier 判定）→ wallet 聚合（… 执行 B）→ … → priceReliable 块 → C–G」。实际源码顺序：A（L2579–2594）→ chainLate 计算（L2654–2678）→ **B（L2686–2693，outlier 判定 L2695 之前）**→ outlier/priceReliable 定值（L2695–2698）→ EPR 数据面/`priceReliable` tick 更新（L2700–2713）→ **wallet 聚合（L2719–2723）**→ 价格追踪（L2732 起）→ `if (priceReliable)` 块（L2785 起，含 `_minRelPriceBnb` L2833、`_relPriceTrend.push` L2861、C–G L2904–2965）。表格 B 行正确，建议改 L555 为「A → chainLate → B → outlier/priceReliable 定值 → wallet 聚合 → priceReliable 块 → C→D→E→F→G」。
2. **§2.1 L96–97 log_index/fallback 措辞**：原文「smartPos/dump 在 `tick.log_index != null` 时 `Number(tick.log_index)`，否则 fallback（smartPos→0；dump→到达序计数）」不准确。JS 实际：二者均以 `blockNumber !== null` 决定是否用链上序键；block 存在且 li 缺失时 `_seq = blockNumber*1e7 + 0`（smartPos/dump）；**仅当 blockNumber===null 才用到达序计数**（`_dumpArrivalSeq`/`_smartPosArrivalSeq`）。§4.2.3/§4.2.9 代码块已正确，建议同步 §2.1。
3. **§5.1 #16/#18/#67「名单 null/空→0」措辞**：`smartBotCount`、`gmgnProfiledBuyerPct`、`machineNetBuy180` 读点均**无名单门**；「名单 null/空→0」仅在从未加载/从未写入时成立，累计后清空名单值不变（P13 实测 `1→1`、`50→50`、`.2→.2`）。§6.1 表已正确；建议在上述行注明「写时门，读不判名单；清名单不清已累计」，防止实现者加读时门。
4. **§2.3 `dumpingBuyerLastSellSec` 舍入函数**：表中归 `Number(x.toFixed(1))`，实际为 `parseFloat(Math.max(0,(now-lastSellTs)/1000).toFixed(1))`；数值结果等价（有限数），如追求逐字可改 `parseFloat`。
5. **§5.5 L829/L831「字面量全键」用词**（与 B3 同源）：建议统一为「字面量基础键集合（T4i 锁定 445；按 neededKeys 追加条件键；空态 full build 467；`getFactorKeys` 490 含渐进 23）」。
6. **plan 与 spec fixture/测试名映射**：plan §6 T4d 列的 `fa-t4d-hosts-001`/`fa-t4d-rosters-001`/`fa-t4d-smartpos-001` 在 spec 拆/并为 `fa-t4d-concentration-001`/`rosters-loader-001`/`rosters-filter-001`/`smart-001`；建议在 §10.2 加一行映射说明（holderCount 跨 0/dust 属 T4a，由 T4a 测试覆盖），避免验收口径分歧。
7. **`_test_fourmeme_fa_factors` 的 `git show` 说明**已写，但 §10.5 item 4 仍写「行为场景通过且不依赖 git show」宜明确「Rust fixture 不依赖历史 commit；JS oracle 录制固定当前基线输出与 sha」。
8. **§11 关联文件**：建议补充 `_test_since_entry_factors.cjs`、`_test_mm_notorious_holder_arm.cjs` 及 T4e/T4h spec 同步文件路径（与 B5/B6 相关）。

---

## 4. Fixture / harness 可实施性评估（除 B5/B6 外）

**总体可实施**：§10.2 的 fixture 设计覆盖 75 键（default/concentration/no-supply/sweep/rosters-loader/rosters-filter/famous/smart/inflow/machine/dump/misc/case/defer-order/params/prune-multi/subset/random/large）；状态白名单（§10.3.2）逐项核对覆盖 T4d 全部读写字段（含 `_devSelfBuyTokens` 已在 T4a DEFAULT）；嵌套类型需补 encode/patch 支持（`_walletDump/_smartPosPeak/_famousFollowAnchors/_famousGrp*/_inflowEntities/_dumpBest`，`-Infinity` 用 `$jsNumber`，`Map/Set` 用 `$jsMap/$jsSet`）；`$jsUndefined/$jsThrow` codec 已存在。Rust 结构建议（§10.4：`rosters.rs/dump.rs/famous.rs/smart.rs/inflow.rs/concentration.rs/t4d_factors.rs`）与当前 `richer-fa` 扁平模块兼容，无新增依赖；`SharedFaState` 已含 11 名单槽位与 `gmgn_entry_overrides`；`state.rs` 已预留绝大多数 T4d 字段（部分目前为 `Value` 占位，按 §3.1 强类型化可行）。

**仍须补/确认项**（已列 B3/B5/B6）：
1. `callLoader` 异步执行（现有 harness 同步）与 loader 异常消息期望策略；
2. T4d slice 参数化/投影/`getFactorKeys` 期望参数化（T4b harness 已有骨架，T4c 依赖需参数化）；
3. `fa-t4d-inflow-001`/`defer-order-001`/`random` 的直推 vs defer 期望须加入 outlier/chainLate/低额卖单用例并按各路径录制（B1）；
4. `fa-t4d-subset-001` 的 neededKeys 交叉副作用用例（B3）；
5. `fa-t4d-sweep-001` 完整 `_bundleClusterFactors` 路径验收边界（B6）；
6. `callNoteSmartFlow`/`callNoteSmartLifetimeBuy` 等 helper 直调 op 目前 §10.3.3 未列（如需直接验 `_noteSmartFlow` 卖 bnb≤0 不设 pend/不 push 等边界建议补；否则由 processTick 覆盖）；
7. 2 DB loader（smart_bot/sniper）fixture 归属：harness 无 supabase/async 支持，建议明确仅 Rust 契约单测/config-engine 层验收，不塞进 JS fixture；或在 spec 写清 stub 形状与 async op。

---

## 5. 未决风险

1. **T4c 尚未落码**：当前 Rust 工作树仅 T4a（已提交）+ T4b（未提交实现）；T4d 的 298 键期望与完整 fixture 回归依赖 T4c；并行会话可能先落 T4d 或 T4c，需 Lead/PM 明确顺序或参数化断言。
2. **跨切片文档漂移**：T4h spec（gmgnEntry 归属/API）、T4e spec（`_sweepBlockStats`/maxBlockBuyCircPct helper 归属）、T4a spec（`holdersExSybil` `_needSybil`、`_evenBuyBuckets` 槽位）与 Lead 裁定/T4d 存在文字冲突；若不先同步，会出现双写/两个 helper 公式。
3. **loader 失败 fixture 的精确消息**：Node `JSON.parse` 的 SyntaxError 文案/路径注入与 Rust `serde_json` 错误文案不能自然一致；必须选择「固定错误输入+精确复刻」或「放宽异常比较」，否则 `fa-t4d-rosters-loader-001` 无法对拍 PASS。
4. **`_inflowEntities` 共享实体 codec**：JS 快照重复值、patch 无法恢复共享引用；fixture 镜像场景须走 ops 顺序（spec §3.5 已约定，Rust 需 arena/`Rc` 实现并锁内部共享语义，不能只靠 patch）。
5. **Q2 `undefined` 快照字段**：生产 writer 不产生缺字段（entered/none 三计数恒有限数；unknown 不 set），OPEN-QUESTION 可接受；但若未来有人手工 set 缺字段 snapshot，typed Rust 的 null/undefined 语义需明确。
6. **`richer-core::jsnum` 叶子 QA 历史 FAIL**：T4b 报告提到 core leaves QA 曾 FAIL（jsnum B1/B2/N1/N3）；若 T4d 开工前未闭合，Math.round/toFixed 路径（`maxBlockBuyCircPct`、`sybilClusterHolderCircPct`、`cheatCrewBuyBnb`、各类 `Number/parseFloat(toFixed)`）的验收需 Lead 豁免/复验结论。
7. **T4e/T4i 后期集成**：`maxBlockBuyCircPct` helper 的共享契约、`bundle` 12 键 neededKeys 交互、fast list 23 键与 T4i 的占位对拍，均需在 T4e/T4i 联调中再次确认。

---

## 6. 结论与放行条件

**`M1-T4d-spec.md`：NEEDS-FIX。**

75 键清单/sha、空态 55/20、公式主体、loader 语义、`_applyWalletAggregation` 槽位与 §8 绝大多数数值例均已独立实测确认，可作为实现基础；但以下 **6 项 blocking** 必须在 rust-dev 开工与 fixture 录制**前**修正并由 Lead 完成跨切片同步：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | `_noteSmartInflow` 直推 vs defer 等价断言错误（direct price B 无 outlier/chainLate/minBnb 门；defer 16.10 需 smartBotEligible；Node 反例 ents 3/ready1 vs ents 2/null0）；§2.5/§4.5/§4.6/§10.2 `defer-order`/§10.5 需改例外表与逐路径录制 | spec L159、L661、L685、L1115、L1188；JS L2686–2693 / L4052–4058 / L4391–4392 |
| B2 | §6.2 #17 `gmgnEntry state='unknown'` 写 checked 0，实际 checked=1/present null/三计数 null；改文字，别照抄 JS 陈旧注释 | spec L898 vs L817–818；JS L11846–11856 |
| B3 | `neededKeys` 契约：L831 返回键数错（445 base，非 490）；共享门副作用未列全（famous 组 16 整组算、notorious circ/supply 共享、top1/top2 用未算 posNet 的 `_circDen` 可 >100、top2Supply 泄漏 gmgnUser/devHold、bundle 键算 maxBlockBuyCircPct） | spec L829–834、L784；Node 探针（见 B3） |
| B4 | 数值例/输入前提错误：P3 notorious 需名单激活；P7 三实体需 3 个不同钱包；P12 compaction 数值仅在卖单 `tokenAmount=-0.5e6` 时成立（正 token 值不同）；§2.1 fallback 触发条件为 blockNumber===null 而非 li null | spec L922、L930、L940、L96–97 |
| B5 | 跨切片所有权/验收未按 Lead 裁定同步：gmgnEntry Q1/fixture 仍开放且 T4h spec 仍称 T4h 实现；maxBlockBuyCircPct/_sweepBlockStats T4e spec 仍称 T4e helper；T4a holdersExSybil `_needSybil` 缺门；298 键期望依赖未落的 T4c | spec L24、L64–66、L1113、L1198/L1204/L1210、L1102/L1124/L1180；T4h/T4e/T4a specs |
| B6 | 测试锚漏列 `_test_since_entry_factors.cjs`（K/M/N 直接测 T4d 键，109/0）与 `_test_mm_notorious_holder_arm.cjs`（9/0 plan 列出）；harness 异步 loader/E2E 缺口（同步 executeFixture vs async loaders）、loader 异常 `$jsThrow` 文案口径、T4b harness 复用与 T4e 全路径边界须写清 | spec §9/§11、§10.3/§10.4、L1102/L1105/L1106/L1113 |

修正上述项并完成 T4h/T4e/T4a spec 同步后，可进入 rust-dev 实现与 fixture 录制；建议复审重点复核 B1 的跨路径例外表、B3 的 neededKeys 交叉副作用矩阵、B5 的跨切片签字以及 B6 的 harness 改动清单（无需重审已核对一致的公式主体）。

---

## 7. r2 复验（2026-12-24，commit `cc785897`，spec sha256 `18ce7a00bff97ddb0f3f327ff64f38f8b4f0299125f15a4cc60e4c586492f349`）

- 复验对象：`M1-T4d-spec.md` r2（cc785897，1410 行；75 键 sha 仍 `5d975f90…`）；核对 `git diff 6c70b333..cc785897` 全部 hunk。
- 复验时仓库 HEAD 已由并行会话推进至 `16ada285`（T4b/T4e/T4f/T4g 后续 spec 修订在此之后）；以下同时核对当前跨切片 spec 与 T4b/T4e/T4g 后续裁定，避免 r2 文档承诺与现状脱节。
- 方法：独立 Node 零 DB 探针重跑 P21/P22/低额卖单/loader 文案/JSON.parse 文案/neededKeys 交叉表；逐项对照 T4a/T4b/T4e/T4f/T4g/T4h 当前 spec 与 T4b/T4e/T4g 最新 commit；未改 spec/代码，仅更新本报告。

### 7.1 r1 B1–B6 闭合核对

| 项 | 复验结果 | 独立证据 |
|---|---|---|
| **B1** smartInflow 跨路径 | **闭合** | 按 r2 P21 脚本实测：direct `["sm1","sm2","sm3"] / 1700000003000 / ready 1`，defer `["sm1","sm3"] / null / ready 0`；低额卖单（.001/0.5e6）direct `soldTok=500000` vs defer `0`；§2.5 例外表、§4.5 L661、§4.6 `smartInflowReady`、§10.2 `defer-order-001`（五类）、§10.5 item7 均已改写为直接≠defer 逐路径录制 |
| **B2** gmgnEntry unknown | **闭合** | Node 实测：无快照 `checked0/present null/三计数 null`；`{state:'unknown'}` `checked1/present null/三计数 null`；`{}` `checked1/present null/三计数 undefined`；`entered`→`1/1/2/1/0`，`none`→`1/0/0/0/0`；§6.2 #17、§5.4 #69–#73、§7 均已改，并注明 JS L12160 注释陈旧 |
| **B3** neededKeys/共享门 | **大部分闭合，残留 1 项（R1）** | 实测 `neededKeys:['age']` 445 键（T4d 75 键 0 缺）、空态 full 467、`getFactorKeys()` 490；P22 脚本输出与 r2 L1119/§8 P22 逐项一致（`counts 445 467 490`、`fgrp 0 1 0.3 100 1`、`top1Supply→top1C200`、`top2Supply→top2C200`、`leak 100/1.5/66.67/0.5`、`bundle 100/5·0/0·100/0·100/5`）；另独立探针核对表行 4（famousCopy 共享/独立）、行 6（notorious supply0→null/noRoster→0/supply1e9→3）、行 7（sybil 100/0/0 与 0/1/0.3）、行 8（smartBigPos 100/1 与 null/0）、行 9（cheatCrew .3/1）、行 10（sweep 1/null 与 0/null）、行 12（bigHolder/counterparty 分组独立）全部与 JS 一致；**但表行 13（L886）仍把 `sniperHolderShare` 列为「单键 `_need` 门（不触及其他 T4d 键）」——实测请求 `sniperHolderShare` 会触发 top20 趟，输出 `top2HolderCircPct=200, top2HolderSupplyPct=1, top3/5=0.01`（与表行 1 矛盾），见 R1** |
| **B4** 数值例/前提 | **闭合** | P3 已补 notorious 名单激活前提并注明无名单为 0；P7 已改 SM/FAM1/FAM2 三不同钱包并注明同钱包只有 2 实体/ready0；P12 已分列正/负 tokenAmount 两套实测值（positive：`base net=129000000/pk=129500000/pc=2.5900000000000016/bt=172000000/bb=3.4400000000000026`，`cur net=200500000/pk=200500000/pc=4.009999999999981/bt=267000000/bb=5.339999999999974`；negative：`base net=215000000...`、`cur net=333500000...`，均与独立探针一致）；§2.1 已改为仅 `blockNumber===null` 回退到达序、有块无 li 加 0；`dumpingBuyerLastSellSec` 已单列 parseFloat |
| **B5** 跨切片归属 | **部分闭合；新增/后续裁定残留 3 项（R2–R4）** | 已实测当前稿：T4h spec 已同步排除 gmgnEntry 5 键（`T4d 单一实现`，提交 `67745af5`/`cc265079`）；T4e r2（`e289fb0a`）已同步 T4d 提供 `sweep_block_stats`/`max_block_buy_circ_pct`、T4e 不实现/不复制；T4a spec 已加 `holdersExSybil` neededKeys 补注（`7484ab2a`）；T4d Q1/Q7/Q13 已关闭，298 已参数化为 218/298。**但**：① T4e r2 把 `_evenBuyBuckets` 写点判给 T4d（T4e 只读），T4d r2 仍归 T4e 且未列写点契约（R2）；② T4b QA 提交 `800396d2`（晚于 cc785897）题述「Lead 签 `_walletEvents`/`_firstBigBuyer` 写点归 T4b」，T4b Rust `wallet.rs` 已实现两点，而 T4d r2 仍把 `_firstBigBuyer` 列为 T4d 写点、`_walletEvents` 列 T4f（R3，双写/覆盖风险）；③ T4e r2/T4g r2 统一 `TimeMs=f64` 并点名 T4d 时间字段须改 f64，T4d r2 全部时间字段/事件仍 `i64`（R4） |
| **B6** 测试锚/harness/loader 文案 | **闭合（外加 1 处文案澄清）** | spec §9/§11 已补 `_test_since_entry_factors.cjs`（实测 109/0，K/M/N 直测 T4d 键）、`_test_mm_notorious_holder_arm.cjs`（9/0）、`_test_gmgn_router_share.cjs`（7/0 归 T4b）；§10.3 已改为基于 `fa-t4b-fixture-harness.cjs` 扩 slice、新增 `executeFixtureAsync` await 9 个 async loader、DB loaders 不塞 JS fixture、`fsStub` ENOENT 带 code；loader schema/DB 缺失 client 文案与 JSON.parse 固定 payload 文案已逐条 Node 实测**逐字一致**（见 7.2）；**澄清**：`loadSmartMoneyWallets` 的「无 sources 段」throw 模板对应 `{}`（无 sources 键）；`{"sources":{}}` 按 loader 语义返回空 Set 不抛，fixture 须用 `{}` 触发错误分支 |

### 7.2 r2 新增文案/探针独立实测

- **loader schema/DB 文案（Node v23.4.0，逐字对照 r2 §3.3 模板）**：
  - copy/famousCopy/notorious/machine/gmgnProfiled/sybil/manual/cheat 的 schema 错、famous behavior schema 与非法分组、cheat 元素 `42`、DB 两个缺 client、ENOENT message 全部与 r2 表一致；`{}` 触发 smartmoney：`[FourMemeFA] loadSmartMoneyWallets: 名单 schema 不符（<P>/smartmoney-accum.json 无 sources 段）`，一致。
  - JSON.parse 固定 payload：`""` / `"{ \"wallets\": ["` → `Unexpected end of JSON input`；`"{bad}"` → `Expected property name or '}' in JSON at position 1 (line 1 column 2)`；`"{\"wallets\": [}"` / `[1,` → `Unexpected token '}', "{"wallets": [1,}" is not valid JSON`（对应）；`"not json"` → `Unexpected token 'o', "not json" is not valid JSON`——全部与 r2 L107–111 一致。
- **P22 全表**：除 R1 行 13 外逐行与实测一致（行 1/2/3/4/5/6/7/8/9/10/11/12/14；含 `famousHoldShare` 独立、notorious/famousCopy/sybil 共享、bundle 分支）。
- **未发现 r2 引入其它公式回归**：75 键空态 55/20、E1、P2–P20 主体未改动或仅文字澄清；`_test_*` 文件未改，原重放结果继续有效。

### 7.3 剩余阻断项（r2 修订/跨切片同步后即可放行）

| 编号 | 内容 | 位置与证据 |
|---|---|---|
| **R1（B3 残留）** | §5.5 B 表行 13 把 `sniperHolderShare` 列为「单键 `_need` 门（不触及其他 T4d 键）」，与表行 1 及 JS 矛盾。实测请求 `sniperHolderShare`（场景 A 买 10M / B 卖 5M、circTokens=5M）→ `top2HolderCircPct=200, top2HolderSupplyPct=1, top3HolderShare=0.01, top5HolderShare=0.01, gmgnUserPct=0, devHoldSupplyPct=0`（sniper 自身为 0）。须把 sniper 移入行 1/注明触发 top20 趟+自身 `_need` 门；另建议行 13 注明 `maxCopyWalletHolderCircPct`/`smartCopyWalletCircPct` 也在门 2（会触发 Σ正净累加，虽不产生其他 T4d 真值）；`fa-t4d-subset-001` 补 sniper 用例 | spec r2 L886、L863（行 1）、L865（行 2）；JS L9870–9899 |
| **R2（B5 残留：`_evenBuyBuckets`）** | T4e r2（`e289fb0a`，Lead 已裁）明确「`_evenBuyBuckets` 写点归 T4d 钱包段（L4258–4265，条件 `isBuy && walletAddr && bnbAmount >= fp.earlyUniformDustBnb`，无 block 门；`_ek = (Math.round(bnbAmount*1e4)/1e4).toFixed(4)`；`get||=new Set(); add(walletAddr)` raw；全史不裁），T4e 只读」；T4d r2 仍把 `_evenBuyBuckets` 归 T4e（§1.3 L56、§3.1 L251、§4.1 L383）且 §4.1 无 T4d 钱包段写行、§10.4 wallet.rs 未列。须由 Lead 确认最新归属并同步：若归 T4d，在 §4.1/§4.2 增加 T4d 写点契约（含 state `_evenBuyBuckets` 类型/白名单/encode），若归 T4e则改回 T4e spec；当前 T4d L1324「已核对 T4e 已同步」不成立 | T4e spec L139/L155/L165/L897；T4d r2 L56/L69/L251/L383/L1324；JS L4258–4265 |
| **R3（B5 残留：`_firstBigBuyer`/`_walletEvents` 归 T4b）** | T4b QA 验证提交 `800396d2` 题述「Lead 签 `_walletEvents`/`_firstBigBuyer` 写点归 T4b」，报告 §5 N1 要求「T4d/T4f 开工前由 Lead 在 ledger+spec 签归 T4b、后续切片勿重复实现」；T4b Rust `rust/crates/richer-fa/src/wallet.rs:49/123–128` 已实现两点。T4d r2 仍写 `_firstBigBuyer` 写点归 T4d（§1.3 L53、§3.1 L231、§4.1 row13i L334、§4.2.6、§10.4 wallet.rs）与 `_walletEvents` T4f（row10）。若 T4d 照 spec 再实现 `_firstBigBuyer`/若 T4f 实现 `_walletEvents`，与 T4b 双写（`_walletEvents` 双 push 直接破坏 quietExit 计数；`_firstBigBuyer` 虽 write-once 但归属冲突）。须在 T4d spec 删除/改引 T4b 实现、同步 T4f/ledger | r2 L53/L231/L334/L341–345/L1296；T4b 提交 `800396d2` 与 `qa-m1-T4b-verification.md` §4.1/§5 N1；`wallet.rs:49/123–128` |
| **R4（B5 残留：TimeMs=f64）** | T4e r2（`e289fb0a`）§2.4 明确 Lead 裁定统一 `pub type TimeMs = f64`、**禁止整数 ms 截断/仅整数 fixture 回退**；T4g r2（`524d85c8`）§3.2/时间表明确点名 T4d 字段 `_famous_big_buy_last_at/_smart_big_buy_last_at/_smart_any_buy_last_at/_inflow_event_at` 等由 T4d 落地时同步改 `f64`。T4d r2 §3.1 仍全用 `i64`：`DumpSell.ts`、`DumpBest.last_sell_ts`、`_famousBigBuyLastAt/_famousAnyBuyLastAt/_famousSellPendAt/_smartBigBuyLastAt/_smartAnyBuyLastAt/_inflowEventAt`、`SellEvent.ts`、`FollowAnchor.ts`、`MachineFlowEv.ts`、`InflowEntity.ts`、`SlowDevBuyEv.ts`、`_famousGrpLastBuyAt` Map 值、`buildFactorMap(now)` 等；T4e/T4g fixture 含小数 `TimeMs` 时会截断导致 T4d 窗口/事件排序/`since*`/`ready`/`dumping*` 与 JS 差异。须把 T4d 全部时间字段/事件 `ts`/`now` 改为 `TimeMs=f64`（state/encode/patch/fixture 同步），并让 `DumpSell`/`SmartPosEv`/`SlowDevBuyEv` 等跨片契约按 f64 对齐 | r2 L214–240（§3.1）、L1173–1175、L1296；T4e r2 §2.4 L243–245；T4g r2 时间表 L269/L139 |

### 7.4 r2 非阻断残留与建议

1. **§3.3 loader 错误表补充触发 payload**：`loadSmartMoneyWallets` 的 `无 sources 段` 错误需 `{}`/无 `sources` 键触发；`{"sources":{}}` 是空 Set 非错误（已在 §3.3 #7 描述但错误表可加注）。
2. **§10.5 item 11 的「已核对 T4a/T4e/T4h 均已按 Lead 裁定同步」** 在当前并行演进下已过时：T4b/T4e/T4g 后续 commit/工作树又产生 R2–R4 归属/类型变更；建议改为「当前稿已知同步项逐项列出，开工前按最新 ledger/commit 再核对」。
3. **T4e/T4b/T4f/T4g 工作树存在并行未提交修改**（复验时 `docs/.../M1-T4f-spec.md`、`M1-T4g-spec.md` 为 M；T4b/T4e 最新 commit 已进入 HEAD）：R2–R4 的最终口径建议由 Lead 在 ledger 统一签字并写入相关切片 spec 后再派 T4d 实现。
4. 其余 r1 非阻断勘误（§4.3 顺序、§2.1 fallback、§5.1 名单读门措辞、dumping parseFloat、plan fixture 映射、§11 测试锚）均已在 r2 闭合。

### 7.5 r2 最终结论

**FAIL（NEEDS-FIX；轻量但阻断）**：r2 已使 **B1 / B2 / B4 / B6 全部闭合**、**B3 主表与 P22 实测闭合（仅残余 R1 一行表错）**、**B5 的 gmgnEntry/sweep/sybil 三项闭合**；但仍有 **4 项剩余阻断（R1–R4）**：neededKeys 表行 13 的 sniper 共享门错误（R1），以及 T4e/T4b/T4g 后续 Lead 裁定/实现带来的跨切片归属与类型冲突（`_evenBuyBuckets` 写点 R2、`_firstBigBuyer`/`_walletEvents` 归 T4b 的双写风险 R3、`TimeMs=f64` R4）。修正 R1–R4 并在 ledger/T4d/T4e/T4f/T4b spec 签字同步后，建议仅做轻量复验（无需重审已闭合的 B1/B2/B4/B6 与公式主体），即可转为 PASS。

---

## 8. r3 复验（2026-12-24，commit `1f9ad3e3`，spec sha256 `58e433591ccb1e5a0d9198dda4e0752d62a4c265c463c679d5aec66da28533e1`）

- 复验对象：`M1-T4d-spec.md` r3（commit `1f9ad3e3`，`98 insertions / 64 deletions`，33 个 hunk；75 键清单 sha 仍 `5d975f90de513a000ca92c94e39ace191b724db36e50a43264a7475356d462dc`）；核对 `git diff cc785897..1f9ad3e3` 全部 hunk（新增 §1.4 #20–#22、§4.2.12、§10.2 `fa-t4d-even-buckets-001`/`fa-t4d-timems-001`、Q15–Q17）。
- 方法：JS 源码逐行对照（`_walletEvents` L3766–3772、`_firstBigBuyer` L3879–3881、`_evenBuyBuckets`/`_buyBlockTrack` L4258–4275、top20 门 L9870–9902、`_CIRC_DEN_FACTOR_KEYS` L1325–1332、`_circDen` L10058–10072、maxCopy L10162–10176、smartCopy L10268–10278）；Node v23.4.0 零 DB/零网络探针（sniper/maxCopy/smartCopy 的 neededKeys、`_evenBuyBuckets`、小数毫秒时间戳、`_walletDump.ms`）；Rust `wallet.rs` 对照；T4a/T4b/T4e/T4f/T4g 当前 spec、T4b QA 报告与提交元数据核对。未改 spec/代码，仅更新本报告。

### 8.1 R1–R4 逐项闭合核对

| 项 | 状态 | 独立证据 |
|---|---|---|
| **R1** `sniperHolderShare` 共享门 | **闭合** | JS L9870–9872 的 top20 `_needAny` 列表明确含 `'sniperHolderShare'`（另有自身 `_need('sniperHolderShare') && _sniperWallets`，L9894–9902）。独立探针（A 买 10M / B 卖 5M、`_circTokens=5M`、空 sniper Set）请求 `['sniperHolderShare']` 实测输出：`sniper=0, top2C=200, top2S=1, top3=0.01, top5=0.01, gmgnUserPct=0, devHoldSupplyPct=0, top1C=0, top1S=0`，与 r3 §5.5 行 1、行 13、§8 P22 新增行与脚本期望输出逐值一致；r3 行 13 已把 sniper 从「单键 `_need` 门」移除并指向行 1；行 2 已注明 `maxCopyWalletHolderCircPct`/`smartCopyWalletCircPct` 属 `_CIRC_DEN_FACTOR_KEYS`（伪派触发 Σ正净）——独立探针以名单含 A 验证：仅请求 `maxCopyWalletHolderCircPct` → `100`（若 `_circDen` 未计入 posNet 则为 `200`），仅请求 `smartCopyWalletCircPct` → `100`，与 r3 说明一致；`fa-t4d-subset-001` 已补 sniper 与 maxCopy/smartCopy 用例 |
| **R2** `_evenBuyBuckets` 写点归 T4d | **闭合** | JS L4258–4275 与 r3 §4.2.12 代码块逐字一致：位于 `if (isBuy)` 块尾部，条件 `if (walletAddr && bnbAmount >= this._fp.earlyUniformDustBnb)`（默认 `earlyUniformDustBnb=0.01`，L921；无 block 门；不看 tokenAmount）；`_ek=(Math.round(bnbAmount*1e4)/1e4).toFixed(4)`；`state._evenBuyBuckets.get(_ek) ||= new Set()` + `add(walletAddr)` raw；`if (blockNumber != null) this._buyBlockTrack(state, Number(blockNumber), walletAddr, bnbAmount)` 在该 if 内。独立探针：block=null 的 0.01、block=5 的 0.01004、block=null 的 0.01 → 键 `"0.0100"`（Set `Wa/Wb/We`）；0.01005 → `"0.0101"`；0.009999 与卖单不入桶；`_buyBlocks` 只出现块 5（block=null 的 Wa 只入桶未调 `_buyBlockTrack`）。r3 已同步 §1.3 依赖表、§3.1 `_evenBuyBuckets` 类型、§4.1 行 18b/说明、§4.2.12、§4.5 表、§4.6 收敛表、§10.2 新 fixture、§10.3 白名单/patch、§10.4 `wallet.rs`、§10.5 Q15；与当前 T4e spec（L139/L155/L165/L326/L555–557/L695/L897–901：T4d 写、T4e 只读、`_buyBlockTrack` 同门内调用）一致 |
| **R3** `_firstBigBuyer`/`_walletEvents` 归 T4b | **T4d 侧闭合；跨切片文档同步尚欠（见 §8.2）** | r3 全文已把两写点改为 T4b：§1.3 依赖表、§3.1（`_firstBigBuyer` 只读，T4b 写/类型）、§3.3 说明、§4.1 行 10/13i、§4.2.6（改只读说明，不实现写点）、§4.5、§4.6、§5.2、§5.4 #66、§9.3 #15、§10.2 P9/misc/random、§10.3 白名单注、§10.4 `wallet.rs`（不得双写）、§10.5 item 11、Q16（`_walletEvents` T4b 写/T4f 读、`_firstBigBuyer` T4b 写/T4d/T4b/T4f 只读）。核对 Rust `rust/crates/richer-fa/src/wallet.rs`：L49–60 `_wallet_events` push（`walletAddr && bnb>0`）+ 600s 头扫裁剪，L123–128 `_first_big_buyer` latch（`wallet_addr && token_amount>0 && is_buy && none && bnb >= first_big_buyer_min_bnb`），均与 JS L3766–3772 / L3879–3881 一致；T4b QA 提交 `800396d2` 题述 Lead 签归 T4b、报告 §4.1/§5 N1。**注意**：T4b spec 与 T4f spec 尚未按该签字更新（详见 §8.2），T4f 开工前须由 Lead 同步，否则 T4f 照其现行 spec 会与 T4b 双写 `_walletEvents` |
| **R4** `TimeMs=f64` | **闭合（1 处非阻断误标，见下）** | r3 已将 §1.4 #22/§2.1/§2.2/§3.1/§10.3/§10.4 的全部时间字段、事件 ts、`now`、`tick.timestamp`、Map 值改为 `TimeMs=f64`：`_famousBigBuyLastAt/_famousAnyBuyLastAt/_famousSellPendAt/_smartBigBuyLastAt/_smartAnyBuyLastAt/_inflowEventAt`、`_famousGrpLastBuyAt`、`DumpSell.ts/DumpBest.last_sell_ts/SellEvent.ts/FollowAnchor.ts/MachineFlowEv.ts/InflowEntity.ts/SlowDevBuyEv.ts`、`_slowDevBuyRing.ts`、`_buildFactorMap(state, now: TimeMs)`；剩余 `i64` 仅为计数/块号/到达序/块表键及禁止截断条款（逐行 grep 核对无时间字段残留）；与 T4e r2 §2.4、T4g r2 §2.2/§2.6 一致；新增 `fa-t4d-timems-001` 与 §10.2/§10.4 小数毫秒 patch/encode 要求。JS 探针确认小数 ms 原样保留（如 `tick.timestamp=T0+1000.25` 时存储为 f64）。**误标**：`_walletDump.ms` 被列入时间字段（§1.4 #22 L86、§3.1 L219 `ms:TimeMs`），但 JS L3943–3948 的 `ms` 是**链上序键** `_seq`（`blockNumber*1e7 + log_index`，无块号时为 `_dumpArrivalSeq` 到达序计数），不是时间戳；独立探针 block=1/li=1 → `_walletDump.ms=10000001`（非 `T0+…`）。§4.2.9 代码/`_dumpQualOf`（`s1.seq > r.ms`）均正确；因 `pub type TimeMs = f64` 是别名无运行时差异，但属事实性误标：应把 §3.1 恢复 `ms:f64` 并从 §1.4 #22 时间清单删除（非阻断，建议顺手修正） |

### 8.2 r2 非阻断残留与 r3 新增项

| 项 | 状态 | 说明 |
|---|---|---|
| §3.3 smartmoney 错误触发 payload | **闭合** | 错误表与 §3.3 #7 已注明：`{}`/无 `sources` → throw `…无 sources 段`；`{"sources":{}}` → 空 Set 不抛；`fa-t4d-rosters-loader-001` 同步写入 `{}` vs `{"sources":{}}` 用例（与 r2 实测文案一致） |
| §10.5 item 11 时点表述 | **闭合** | 已改为「当前稿已知同步项逐项列出；开工前按最新 ledger/commit 再核对 T4b/T4e/T4f/T4g 并行演进稿」，并逐项列明 R2/R3/R4 裁定与「本 spec 不改其它切片」 |
| 新增 fixture/验收锚 | **合理** | `fa-t4d-even-buckets-001`（条件/布尔/舍入键/无 block 门/`_buyBlockTrack` 仅非 null block 调一次/patch roundtrip）与 `fa-t4d-timems-001`（小数 ms 窗边界/encode/patch）已进 §10.2 必过清单与 §11 #5；§10.3 白名单/patch 编码补 `_evenBuyBuckets` 与 f64 禁截断；§10.2 random 加小数 ms、`_evenBuyBuckets` 种子。`fa-t4d-subset-001` 补 R1 用例 |
| **跨切片残留（非 T4d spec 文本缺陷，Lead 须办）** | **未完成** | T4b spec（commit 仍为 r4 稿）L311–312 表、L749、L979、Q3 L1134 仍写「`_walletEvents` T4f 写、T4b 不写（L311/L749）」「`_firstBigBuyer` T4d/T4f 写（L312/L749/L979）」；T4f spec（r3，`2b85895f`，晚于 T4b QA 签字 `800396d2`）L142/L166/L278 仍把 `_walletEvents` 写点列为 T4f 钱包段钩子、`§1.3` L155 把 `_firstBigBuyer` 列 T4d 依赖；`docs/rust-migration/ledger.json` 无相关写点归属条目；T4b 签归 T4b 只出现在 `800396d2` 提交标题、T4b QA 报告 §4.1/§5 N1（原文写明「须 Lead 在 ledger + 相关切片 spec 签」）。T4d r3 自身指令安全（不写两处、只读 `_firstBigBuyer`），但 **T4f 若按其现行 spec 开工会与 T4b 双写 `_walletEvents`（quietExit 计数翻倍）**。须 Lead 在 T4f 开工前把 T4b/T4f spec 与 ledger 同步为「两写点归 T4b，T4f 只读」 |
| `_walletDump.ms` 误标 | **非阻断文档勘误** | 见 §8.1 R4 行：实为链上序键（`block*1e7+li` / 到达序），非时间；§4.2.9 公式正确，`TimeMs=f64` 别名下无行为差异，但 §1.4 #22/§3.1 应改回 `ms:f64`（与 `DumpSell.seq:f64` 对称） |
| 并行工作树 | 已清 | 复验时 `docs/rust-migration/specs/richer-fa/` 无未提交修改（r2 时 M1-T4f/T4g 等已入 HEAD）；HEAD=`1f9ad3e3` |

### 8.3 r3 最终结论

**PASS（`M1-T4d-spec.md` r3 可移交 rust-dev 实现与 fixture 录制）。** 定向复验确认：
- **R1 闭合**（sniper 触发 top20 趟与 maxCopy/smartCopy 门 2 均经 JS 探针逐值验证）；
- **R2 闭合**（`_evenBuyBuckets` 写点/钩子/状态/encode/patch/fixture 与 JS L4258–4275 及 T4e r2 一致，探针验证舍入键/无 block 门/`_buyBlockTrack` 条件）；
- **R3 在 T4d 规范面闭合**（删除 `_firstBigBuyer` 写点、`_walletEvents` 归 T4b；与 T4b Rust `wallet.rs:49/123–128` 一致；T4d 只读不双写）；
- **R4 闭合**（全部时间字段/事件 ts/`now` 为 `TimeMs=f64`，剩余 `i64` 均非时间；仅 `_walletDump.ms` 属误标非阻断勘误，应改回 `f64`）；
- r2 非阻断项（smartmoney payload、§10.5 item 11、并行工作树）均已闭合；新增 `fa-t4d-even-buckets-001`/`fa-t4d-timems-001` 与 subset 用例可实施。

**放行后仍需 Lead 立即处理的跨切片事项（不阻塞 T4d，但阻塞 T4f 开工）**：把 T4b spec（L311–312/L749/L979/Q3）与 T4f spec（L142/L155/L166/L278）及 ledger 同步为「`_walletEvents` 与 `_firstBigBuyer` 写点归 T4b、T4f 只读」；否则 T4f 按现行 spec 实现会与 T4b Rust 双写。同时建议顺手修正 T4d spec §1.4 #22/§3.1 的 `_walletDump.ms` 类型标注（`TimeMs` → `f64`）。
