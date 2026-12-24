# M3：作弊盘检测分析（`richer-analysis::cheat_*`）

- 任务：rm-js-archaeologist（M3 / richer-analysis）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；注册表快照 PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
- 目标 crate：**richer-analysis**
- 依赖：`richer-core`（`routers`、`fa_shared_constants`、`cheat_level_scores`、`launch_price`、`jsnum`）；跨 owner 模块只引用不重复定义：`factor-responders`/`gate-layer` 纯核归 `factor-checks.md`（`factor_responders.rs`/`gate_layer.rs`），`stall-restart` 归 `tpa-sell-gate.md`（`sell_side/stall_restart.rs`），`prepareGateLayer`/BP service 契约归 `buy-point-analysis.md`（`buy_point::service`）；M5 引擎编排（`_gateLayerEvaluate`/`_actFrontGateEvaluate`/`_cheatGateHardReject` 等）不在本 spec 实现范围，仅锁调用契约。
- 范围纪律：只读分析，不改 JS；JS 现状中的歧义/疑似缺口标 `OPEN-QUESTION`，不得擅自“修掉”。
- 数值例：全部为本地零 DB 零网络 Node v23.4.0 探针实测（`require` 真模块），非手算。
- 相关台账：`docs/作弊盘检测与Case台账.md`（现行机制表/版本演进见台账，本文不抄案史）。

---

## 1. 范围与文件清单

| # | JS 源文件 | 行数 | 本 spec 覆盖 | 目标 Rust 模块 | 现役/停用 |
|---|---|---:|---|---|---|
| 1 | `src/market-analysis/cheat-snapshot.js` | 2373 | 全量（`buildSnapshotFromRows` / `aggregateWallets` / `walletOf` / `isRouterWallet` / `loadFamousRoster` / `computeDerived` / `countPumpDumps` / 全部常量） | `richer-analysis::cheat_snapshot` | **现役**（v2 因子代 AF 门、BP 快照共用 `cheatDerived`） |
| 2 | `src/market-analysis/cheat-state-builder.js` | 410 | 全量（`buildCheatState` + 格式化函数 + 常量） | `richer-analysis::cheat_state_builder` | 现役于 Jev 代/离线回放；v2 不产 state，但须迁移（工具/回滚/对拍） |
| 3 | `src/market-analysis/cheat-result-mapper.js` | 376 | 全量（`buildObservation` + `readActivityLevel/readStallBurst/readPhenomenon` + 常量/白名单） | `richer-analysis::cheat_result_mapper` | 现役（`factor-responders` 复用题 id 域与白名单；v1 映射保留） |
| 4 | `src/market-analysis/cheat-grade.js` | 752 | 全量（`gradeObservation` / `levelsFromObservation` / `CHEAT_LEVEL_SCORES` / `scoreLevel` / `strongbackerShapeHit` / 常量） | `richer-analysis::cheat_grade`（`CHEAT_LEVEL_SCORES` 数值引用 `richer-core::cheat_level_scores`） | **现役**（v2 `judgeCheatFactor` 走 `gradeObservation`） |
| 5 | `src/market-analysis/cheat-shadow-judge.js` | 124 | 全量（`judgeWashPairLevel` / `judgeInsiderLevel` / `judgeCodeLevels` + 常量） | `richer-analysis::cheat_shadow_judge` | 现役（纯观察 FA 键 `cheatWashPairCodeLevel` / `cheatInsiderSupplyCodeLevel`，门侧零消费） |
| 6 | `src/market-analysis/act-judge.js` | 391 | 全量（`judgeActLevel` / `judgeStallBurstWave` / `LINES` / 常量） | `richer-analysis::act_judge` | **现役**（v2 AF 门 `factor-responders.judgeActFrontFactorFull` 调用） |
| 7 | `src/market-analysis/act-stage.js` | 45 | **非本 spec 定义范围**（authority：`richer-core/fa-shared-constants.md` §5 → `richer-core::fa_shared_constants`，`fa_shared_constants.rs`）；本模块只引用 `ACT_STAGE_HOT_MIN_ATH_VS_PCT` / `isColdStage` | `richer-core::fa_shared_constants`（引用） | **现役**（E 通道阶段前提、AF1 coldStage、stall-restart ⑤） |
| 8 | `src/market-analysis/stall-restart.js` | 106 | **非本 spec 定义范围**（owner：`tpa-sell-gate.md` §1.1/§3.6.5/§7.1 → `richer-analysis::sell_side::stall_restart`）；本模块只消费其输入字段：snapshot 产 9 个 `stallRestart*` + `burstLastGapSec` + `athVsLaunchPct`（11 输入） | `sell_side/stall_restart.rs`（tpa-sell-gate owner） | **现役**（AF1 `restart_exempt`、快照 `stallRestart*`；`evaluateStallRestart` 逐字语义以 owner spec 为准） |
| 9 | `src/market-analysis/factor-responders.js` | 167 | **非本 spec 定义范围**（owner：`factor-checks.md` §1.2/§3/§12.1 → `richer-analysis::factor_responders`）；本模块只引用 v2 因子代消费接口：`judgeCheatFactor` 输出形状（见 §9.2）、`judgeActFrontFactorFull`/`judgeActFrontFactor` 输入输出（见 §9.3） | `factor_responders.rs`（factor-checks owner） | **现役**（v2 因子代唯一结论源；`cheat` 模块键 CF1 / AF3） |
| 10 | `src/market-analysis/CheatCheckService.js` | 2037 | 重点 v2 因子代 gate/AF 路径 + 豁免/denied 纯判定 + memSource/DB 双源 `_pullTicks*`/`_shadowAudit`/`_normalizeMeta`/`_loadCreateMeta`/`_writeRow` 的 active 服务 DB I/O 契约（纯规划/摘要函数 + 注入 DB seam，§11）；Jev v1 状态机列为停用但保留默认投影/失败语义/fail-fast 清单 | `richer-analysis::cheat_service::{mod,types,exemptions,pull,contract}`（I/O 编排归 M5） | 部分现役（v2 因子入口 + 纯函数 + active 服务 I/O 纯核）；**Jev v1 驱动状态机不迁移**（§11） |
| 11 | `src/trading-engine/core/gate-layer.js`（仅 cheat 消费面） | 514 | **非本 spec 定义范围**（owner：`factor-checks.md` §1.3/§4/§12.1 → `richer-analysis::gate_layer`）；本模块只列 cheat 数据契约：`cheatGateInfo`/`decideGateLayer` cheat 段/`t189SbwBurst`/`cheatGateRow` 值形状（§9.2） | `gate_layer.rs`（factor-checks owner） | 现役（统一门层） |
| 12 | `src/market-analysis/BuyPointCheckService.js` L290-341 | 999 | **非本 spec 定义范围**（owner：`buy-point-analysis.md` §3.5.2/§6.1/§8 Q-BP-5 → `richer-analysis::buy_point::service`）；本模块只列消费者数据需求：`prebuilt.pull.anchorTickCount` 过 cheat `_minTicks`，`prebuilt.snapshot.cheatDerived` 作为 AF3 判档输入（§9.4） | `buy_point::service`（buy-point-analysis owner） | 现役 |

关联测试（全部纯函数/内存桩）：见 §12。当前 `pointtype-arm-matrix.json` 对应面：
- `factorKeys.keys` 490 键中 cheat 相关 **61** 个（56 个 `cheat*` + `bpHolderConcentration` + `preCheatResult` + `priceBackToAlmostLaunch` + 2 个名单键 `cheatCrewBuyBnb`/`cheatCrewWallets`）；其中由本模块投影的为 **56 `cheat*` + `bpHolderConcentration`（57）**，另 CD381 重检双键 2 个由 FA 自管；名单两键由 FA roster 段发射（不在本模块）。
- `gateArms.codes` 119 个中与本模块门协作相关的为 `wash_wallet`（FP「作弊类」臂，位于 `factor-pre-buy-check.js`，不属本模块）；`act_low`/`wash_wallet_cluster` 等 8 个 policy 引用名不在 `GATE_ARM_CODES`（由 M1 spec 追踪）。
- `pointTypes` 29 个中 `cheatCheck` policy：25 `skip`（门不激活）、1 `g23NoSlowGrind`（`famous_holder_cold_pit`，`active:false`）、1 `g23NoE`（`strongbacker_solo_dance`，`active:false`）、2 缺省（`unfired_low_activity` `active:false`、`normal` `active:true`）；`actFront` policy：27 `pass`、2 缺省。**所有 pointType/臂含 `active:false` 均须在本模块纯函数层支持参数化对拍（ruleset 差集、豁免档位、denied 臂）。**

---

## 2. 上游与通用契约

1. **零 DB / 零网络 / 零系统时钟**：`cheat-snapshot`、`cheat-state-builder`、`cheat-result-mapper`、`cheat-grade`、`cheat-shadow-judge`、`act-judge`、`stall-restart`、`factor-responders` 全部为纯函数，不读 `Date.now`；`computeDerived` 的全部时间来自 `block_time` 派生 `dt`（相对 `createdAt` 或首 tick 秒，整数取整）。
2. **钱包口径**（与 FA 一致）：`wallet = COALESCE(sender_address, trader_address)`，但用 JS `||` 而非 null 合并（`walletOf` L280-282：`row.sender_address || row.trader_address || null`；空串 `''` 视同缺失回退 trader）。地址归一用 `String(x).toLowerCase()`；`tr/se` 字段总是小写或 `null`。
3. **资金 vs 价格口径分叉**：
   - 资金统计（`totalBuyBnb/totalSellBnb/wallets/簇/对敲/Wash/持仓聚合/活跃度笔均/金额吞吐`）**不滤** `price_outlier`，尘 tick 照计；
   - 价格序列（`priceArc` 仅滤 outlier/null；`maxDrawdownPct/pumpStable/athVsLaunchPct/launch minRel` 额外要求 `priceBnb > 0`；见各处）只滤 `price_outlier=true` 与价缺失（各块略有差异，逐键见 §3）。
4. **聚合路由伪钱包**：`AGGREGATOR_ROUTER_ADDRS` 9 址（`richer-core::routers`），成员判定 `String(x).toLowerCase()` 后 `Set.has`（大小写不敏感的消费者口径；`isRouterWallet` L2334-2336、`isRouterTrader` L285-288 都显式小写）。
   - 伪钱包**不进** `wallets`（`aggregateWallets` 跳过）→ 不进 `top1/top2BuyPct`、持仓锚、簇持仓分子、活跃度正净域、`famous` 与 `noBuySell` 分子；
   - 伪钱包**照进** `totalBuyBnb/totalSellBnb/buyN/sellN`、`routerPct/routerBuyN/routerEntryBuyPct`、`sameBlockClusters/equalClusters/exactEqualBlock` 等块簇（未显式剔 router 的块结构统计）、`sameAmountWalletPct`、`maxBlockBuy*`、`postStall` 钱包计数；
   - `burstWaveBundle*` 与 `nearDump*` 显式剔 router；`stallRestart` 行级聚合不剔 router（注释写 wallet=sender||trader）；`spike` 持仓域来自 `wallets`（已剔）。
   - **router-only 簇边界**：`sbMembers`/`eqMembers` 收集原始 `t.wallet`（**未剔 router**），仅因 `posNet` 无 router 键贡献 0；若簇全为 router 钱包，`bundleMembers.size > 0` 而 `bundleBuyPct` 可为 `0`（非 null）、`clusterHoldSupplyPct` 可为 `null`。Rust **不得**改成“先过滤 router”实现（会改变 null/0 分叉）。
5. **事件侧字段域**：`r.trade_type === 'buy' ? 'BUY' : 'SELL'`（非 `'buy'` 一律 SELL）；`outlier = (price_outlier === true)`（严格 true）；`senderMissing = !r.sender_address`；`tok = token_amount ?? null`；`priceBnb = price_bnb ?? null`；`quote = quote_token ?? null`；`block = block_number ?? null`；`txHash = tx_hash ?? null`。
6. **缺失 ≠ null ≠ undefined**（对拍关键）：
   - `buildSnapshotFromRows` 的输入是 DB 行或内存行（同形状）；`row.x ?? null` 对 `undefined/null` 都落 null。
   - 输出 `derived` 显式全键 182 个，缺证据默认 `null`（有证据零值用 `0`/`0.0`/`false`/空数组，各键注明）。
   - 分类/判定输入通过 `_pct` / `_anchorPct` / `_anchorNum` / `num` 做形状守卫；**NaN/Infinity/负号**在 `_pct`/`_anchorPct` 下按缺席（null），在 `_anchorNum`/`num` 下保留有限负数（见 §5/§7）。
7. **JS 数值/字符串语义**：一律 IEEE-754 f64。所有 `toFixed(n)` / `toExponential(n)` / `Math.round` / `Math.log/exp/sqrt` / 模板串 `${number}` 必须走 `richer-core::jsnum`（见 `richer-core/js-numeric.md` §3.1/§3.6-3.8/§5.3）；**不得**用 Rust `format!("{:.n}")` 或 `.round()` 替代。
   - Node 实测边界：`(0.01).toFixed(3) = "0.010"`；`(0.009999).toFixed(4) = "0.0100"`；`(0.00009999).toFixed(4) = "0.0001"`；`(0.00009999).toExponential(1) = "1.0e-4"`；`(0.06154).toFixed(4) = "0.0615"`、`(0.06155).toFixed(4) = "0.0616"`；`0.3/0.1 = 2.9999999999999996`。
8. **排序/稳定序与插入序**：V8 `Array.prototype.sort` 稳定。凡并列排序（簇按长度/sumBnb、`wallets` 按 buyBnb、`posSorted`、`block` 升序、`clusterRoundTrips` 按 sellBnb、`famousBuyDts` 遍历顺序）**必须保留输入插入序**作为平手次序（Rust 用 `sort_by` 需 `stable` 且 tie 比较保持等值；或显式带原下标）。
9. **窗口与边界**：锚窗行集由调用方给定（`pullLimit=3000` 尾窗 + 满帽 `headLimit=300`），`anchor.tickCount` 由调用方 `options.anchorTickCount` 权威传入（**禁止用 rows.length 反推**，见 §9 `_pullTicksDb`）；所有窗口判断用**链上真序 `(block_number, log_index)`**，`dt` 以秒为整数（`Math.round((ms - baseMs)/1000)`）。

---

## 3. 快照构建 `cheat-snapshot.js` → `cheat_snapshot`

### 3.1 常量（L31-277，Node 实测原值）

| 常量 | 值 | 行 | 用途 |
|---|---:|---:|---|
| `EQUAL_AMOUNT_ROUND` | `10000` | 31 | 等额簇四位舍入粒度 |
| `EQUAL_AMOUNT_MIN_BNB` | `0.001` | 33 | 等额/精确等额尘门（快照层固定值） |
| `SAME_BLOCK_CLUSTER_MIN` | `3` | 35 | 同块簇最小笔数 / 等额簇最小笔数 / 等额带最小钱包数 |
| `EXACT_EQUAL_BLOCK_MIN_WALLETS` | `2` | 37 | 精确等额同块簇最小钱包数 |
| `EQUAL_BAND_PCT` | `0.02` | 39 | ±2% 对数带宽度 |
| `CHURN_WINDOW_SEC` | `60` | 41 | 首买→首卖 <60s 快冲计数 |
| `ACTIVITY_LOW_TPM` | `15` | 43 | 活跃度低档密度线（笔/分） |
| `ACTIVITY_HIGH_TPM` | `70` | 44 | high 档线 |
| `ACTIVITY_ULTRA_TPM` | `140` | 45 | ultra 档线 |
| `ACTIVITY_DUST_AVG_BNB` | `0.05` | 47 | 笔均尘级线 |
| `ACTIVITY_LONG_GAP_SEC` | `120` | 48 | 长空窗线 |
| `ACTIVITY_IDLE_GAP_SEC` | `20` | 50 | 静默段门槛（idlePct 分子） |
| `ACTIVITY_BUCKET_SEC` | `30` | 52 | CV 物理桶宽 |
| `ACTIVITY_CV_MIN_BUCKETS` | `3` | 53 | CV 最少桶数 |
| `ACTIVITY_UNEVEN_CV` | `1.0` | 54 | 不均衡线 |
| `PUMP_DUMP_MIN_PCT` | `5` | 61 | 拉砸 zigzag 噪声下限（%） |
| `PUMP_DUMP_SIGMA_MULT` | `1.5` | 62 | 波动率自适应倍率 |
| `NEAR_SEG_SEC` | `30` | 67 | 临近买点段固定窗（秒） |
| `NEAR_PRE_BG_SEC` | `120` | 83 | 尾 10s 背景段窗长 |
| `NEAR_PRE_WALLET_DUST_BNB` | `0.02` | 84 | 背景段钱包尘线（段内买+卖合计） |
| `ROUTER_ENTRY_MIN_BUYS` | `15` | 91 | routerEntryBuyPct 最小样本笔数 |
| `NEAR_DUMP_MIN_SELLERS` | `4` | 102 | 达标砸块最少独立卖方 |
| `NEAR_DUMP_MIN_SELL_BNB` | `0.5` | 103 | 达标砸块最小卖额 |
| `NEAR_DUMP_NEAR_SEC` | `60` | 104 | 贴锚窗（距窗末） |
| `BURST_WAVE_SEC` | `5` | 111 | 最密波窗 / 单段绑定波窗 |
| `BURST_STALL_GAP_SEC` | `30` | 123 | 沉积静默段门槛 |
| `BURST_SEG_SEARCH_SEC` | `60` | 133 | 出口后捆绑搜索域窗长 |
| `BURST_BUNDLE_WALLET_DUST_BNB` | `0.03` | 153 | 捆绑钱包块内单钱包买额尘线 |
| `BURST_SCAN_DUST_BNB` | `0.03` | 173 | burst 判定主链行集尘埃线（买/卖单笔 <0.03 剔除） |
| `BURST_WAVE_TAIL_GAP_SEC` | `5` | 188 | 流量簇切分阈值（gap ≥5s 断簇） |
| `SPIKE_SEC` | `3` | 230 | 尖刺最密秒窗 |
| `SPIKE_CLUSTER_GAP_SEC` | `60` | 231 | 尖刺簇切分 gap 线 |
| `POST_STALL_GAP_SEC` | `300` | 244 | 断流重启段门槛 |
| `PUMP_STABLE_R2` | `0.95` | 263 | 稳定斜率段 R² 线 |
| `PUMP_STABLE_MIN_POINTS` | `4` | 264 | 稳定斜率段最少可靠价点 |
| `FAMOUS_FOLLOW_WINDOW_SEC` | `60` | 274 | famous 跟单窗 |
| `FAMOUS_DOM_HIGH_PCT` | `50` | 276 | famous 主导度 high 线 |
| `FAMOUS_DOM_MID_PCT` | `25` | 277 | famous 主导度 mid 线 |

导出（L2344-2373，Node `Object.keys` 实测**共 28 项 = 7 函数 + 21 常量**）：函数 `buildSnapshotFromRows`, `computeDerived`, `aggregateWallets`, `walletOf`, `isRouterWallet`, `countPumpDumps`, `loadFamousRoster`；常量 21 个：`EQUAL_AMOUNT_MIN_BNB, EQUAL_BAND_PCT, SAME_BLOCK_CLUSTER_MIN, CHURN_WINDOW_SEC, FAMOUS_FOLLOW_WINDOW_SEC, FAMOUS_DOM_HIGH_PCT, FAMOUS_DOM_MID_PCT, ACTIVITY_LOW_TPM, ACTIVITY_HIGH_TPM, ACTIVITY_ULTRA_TPM, ACTIVITY_DUST_AVG_BNB, ACTIVITY_LONG_GAP_SEC, ACTIVITY_BUCKET_SEC, ACTIVITY_CV_MIN_BUCKETS, ACTIVITY_UNEVEN_CV, PUMP_DUMP_MIN_PCT, PUMP_DUMP_SIGMA_MULT, PUMP_STABLE_R2, PUMP_STABLE_MIN_POINTS, POST_STALL_GAP_SEC, ROUTER_ENTRY_MIN_BUYS`（§3.1 其余 17 个常量仅模块内用、不导出）。`isRouterTrader` 不导出。

### 3.2 `buildSnapshotFromRows(rows, tokenMeta, options = {})`（L334-386）

输入契约：
- `rows`: 任意序 `wss_price_ticks` 行/内存行，字段 `trade_type, trader_address, sender_address, bnb_amount, price_bnb, price_outlier, block_number, log_index, block_time, token_amount, tx_hash, quote_token`。
- `tokenMeta`: `{address, symbol, name, platform, quoteToken, createdAt, creatorAddress, totalSupply, launchPriceBnb?, createTxHash?}`。
- `options`: `{capped, anchorTickCount, famousRoster}`（`famousRoster` 仅单测/注入；缺省读 `config/rosters/famous-copy-wallets.json`）。

流程（顺序敏感）：
1. **稳定重排**：`sorted = [...(rows||[])].sort((a,b) => (a.block_number??0) - (b.block_number??0) || (a.log_index??0) - (b.log_index??0))`；缺 block/log 当 0（L335-339）。相同 `(block,log)` 保持原输入序。
2. **时间基准**：
   - `createdMs = tokenMeta?.createdAt ? Date.parse(tokenMeta.createdAt) : null`；
   - `baseMs = Number.isFinite(createdMs) ? createdMs : (sorted.length ? Date.parse(sorted[0].block_time) : null)`；
   - `dtBase = Number.isFinite(createdMs) ? 'created' : 'first_tick'`（注意：`createdAt` 可解析但 `Number.isFinite` 才生效；非法日期→`first_tick`）。
   - **`baseMs=NaN` quirk**：若 `createdAt` 缺失/不可解析且首行 `block_time` 也不可解析 → `baseMs = NaN`（不是 null）。后续 **ms 有限**行 `Number.isFinite(ms) && baseMs !== null` 为真 → `dt = Math.round((ms - NaN)/1000) = NaN`（**不是 null**）；首行 ms 不可解析→null。`dts` 仅按 `!== null && !== undefined` 过滤 → **NaN 行进入 `dts`/`waveTicksAll`**；Node 实测 3 行（首行 ms 非法、后两行有效、createdAt 缺失）：`dtBase='first_tick'`、dt=`[null, NaN, NaN]`，派生 `spanSec=NaN, tickCount=2, ticksPerMin=NaN, avgTradeBnb=0.1, maxGapSec=null, idlePct=NaN, activityLevel='mid', activityCv=null, actWeightedThroughputBnbPerMin=NaN, throughputBnbPerMin=NaN, maxDrawdownPct=0, priceArc.athDt=null, pumpStablePoints=null`。Rust **逐位复刻 NaN 穿透语义**，不得改成 null（Lead 裁定）；fixture 用 `$jsNumber` 编码 NaN。
3. **tick 数组**（L346-372，字段与顺序固定）：`i`（重排后下标，0..len-1）、`dt`（`Number.isFinite(ms) && baseMs !== null ? Math.round((ms - baseMs)/1000) : null`，见上 `baseMs=NaN` quirk）、`side`、`bnb`（**原始 `r.bnb_amount`，不 `||0`**）、`tok`、`priceBnb`、`wallet`、`tr`（trader 小写或 null）、`se`（sender 小写或 null）、`block`、`txHash`、`viaRouter`、`outlier`、`quote`、`senderMissing`。
   - Node 实测：`dt` 对 1.5s 差 → `2`（`Math.round(1.5)=2`）。
4. `snapshot.anchor.tickCount = Number.isFinite(options.anchorTickCount) ? options.anchorTickCount : ticks.length`（L376）；`snapshot.capped = options.capped === true`（严格 true）。
5. `snapshot.wallets = aggregateWallets(ticks, tokenMeta)`（L383）。
6. `snapshot.derived = computeDerived(snapshot, options.famousRoster)`（L384）。返回对象键序：`tokenMeta, anchor, capped, dtBase, ticks, wallets, derived`（`snapshot` 字面量 L374-382）。
7. `tokenMeta` 浅拷贝 `{...tokenMeta}`（若 `tokenMeta` 为 undefined，`{...undefined}` = `{}`；JS 不抛）。

### 3.3 `aggregateWallets(ticks, tokenMeta)`（L394-413）

- 遍历 `ticks || []`：跳过 `!t.wallet`（null/空串）；跳过 `isRouterWallet(t.wallet)`（注意 `isRouterWallet` 会 `String(w).toLowerCase()` 再查表，但存入 Map 的键是原始 `wallet` 大小写——`byWallet` 键大小写敏感，生产行一般为小写）。
- 条目字段（L400）：`{w, buyBnb:0, buyN:0, sellBnb:0, sellN:0, buyTok:0, sellTok:0, maxBuyBnb:0, firstBuyDt:null, firstSellDt:null, lastActDt:null, isCreator:false}`。
- 逐 tick（`isBuy = t.side === 'BUY'`；`bnb = t.bnb || 0`——`null/undefined/0/NaN/''` 都为 0；`tok = t.tok || 0`）：
  - BUY：`buyBnb += bnb; buyN++; buyTok += tok; if (bnb > maxBuyBnb) maxBuyBnb = bnb; if (firstBuyDt === null) firstBuyDt = t.dt`（**首次 BUY 的 dt 可为 null，此时 `firstBuyDt` 被设为 null，后续 BUY 仍会再判定 `=== null` 覆盖！**见下边界）；
  - SELL：`sellBnb += bnb; sellN++; sellTok += tok; if (firstSellDt === null) firstSellDt = t.dt`；
  - `if (t.dt !== null && t.dt !== undefined && (lastActDt === null || t.dt > lastActDt)) lastActDt = t.dt`。
- `creator = tokenMeta?.creatorAddress ? String(...).toLowerCase() : null`；返回 `[...byWallet.values()].map(e => ({...e, isCreator: creator !== null && e.w.toLowerCase() === creator})).sort((a,b)=> b.buyBnb - a.buyBnb)`（稳定排序，平手保持首次出现序）。
- Node 实测（ZERODAY 66-tick）：`wallets[0]` 等字段与 `buyBnb` 降序成立；`creator`：`firstBuyDt=0, firstSellDt=6, buyBnb=0.5`；`maxBuyBnb=0.5`。

### 3.4 `computeDerived(snapshot, famousRoster)` 全键公式与顺序（L422-2281）

> 所有键按返回值对象（L2160-2280）顺序登记；**派生依赖顺序**按代码执行序。返回值共 **182 键**（Node `Object.keys(derived).length === 182`）。以下每组标注行号区间。

#### 3.4.1 全量行计量与比例（L426-529）

`ticks = snapshot.ticks || []`。

| 键 | 公式（JS 精确） | 行 | 缺证据/边界 |
|---|---|---|---|
| `totalBuyBnb` | 所有 `side==='BUY'` 行 `Σ(t.bnb || 0)` | 427-435 | 0 |
| `totalSellBnb` | 所有 SELL 行 `Σ(t.bnb || 0)` | 同上 | 0 |
| `buyN` / `sellN` | 行计数（含 router、outlier、尘） | 同上 | 0 |
| `routerBuyBnb`（内部） | `routerBuyBnb += bnb` 当 `t.viaRouter && isBuy` | 433 | 0 |
| `routerBuyN` | `viaRouter && isBuy` 计数 | 433 | 0（保留为事故反证载体） |
| `unresolvedSenderTickCount` | `t.senderMissing` 计数（**全量行**，含伪钱包行） | 434 | 0 |
| `wallets` | `snapshot.wallets && snapshot.wallets.length ? snapshot.wallets : aggregateWallets(ticks, snapshot.tokenMeta)` | 438-439 | [] |
| `walletCount` | `wallets.length` | 2162 | 0 |
| `top1BuyPct` | `totalBuyBnb > 0 && wallets.length ? (wallets[0].buyBnb / totalBuyBnb) * 100 : null` | 442 | null |
| `top2BuyPct` | `totalBuyBnb > 0 && wallets.length > 1 ? ((wallets[0].buyBnb + wallets[1].buyBnb) / totalBuyBnb) * 100 : null` | 443-444 | null |
| `routerPct` | `totalBuyBnb > 0 ? (routerBuyBnb / totalBuyBnb) * 100 : null` | 447 | null；**不 toFixed** |
| `routerEntryBuyPct` | `buyN >= 15 ? +((routerBuyN / buyN) * 100).toFixed(1) : null` | 457-458 | null（<15 笔/零买入） |
| `churn60sWalletCount` | `wallets` 中 `firstBuyDt!==null && firstSellDt!==null && firstSellDt - firstBuyDt < 60` 计数（**严格 <60**） | 461-465 | 0 |
| `noBuySellBnb`（返回） | `wallets` 中 `(buyBnb||0) <= 0`（即 `buyBnb||0` 为假值，含负数？`(e.buyBnb||0)>0` 为假即进入）且 `sellBnb>0` 的 `sellBnb` 求和 | 479-484 | 0 |
| `noBuySellWallets` | 上述钱包数 | 同上 | 0 |
| `noBuySellPct` | `totalSellBnb > 0 ? +((noBuySellBnb / totalSellBnb) * 100).toFixed(1) : null` | 485 | null |
| `totalVolumeBnb`（内部） | `totalBuyBnb + totalSellBnb` | 492 | 0 |
| `noBuySellVolumePct` | `totalVolumeBnb > 0 ? +((noBuySellBnb / totalVolumeBnb) * 100).toFixed(1) : null` | 493 | null |
| `insiderSellBnb`（内部） | 遍历 `wallets`，`if (e.isCreator) continue;`；`buy=e.buyBnb||0; sell=e.sellBnb||0`；`sell > 0 && buy < sell * 0.1` 累加 sell | 507-512 | 0 |
| `insiderSellWallets` | 上述组钱包数 | 同上 | 0 |
| `noBuySellBnbExCreator`（返回） | 非 creator 钱包中 `buy===0 && sell>0` 的 sell 求和 | 511 | 0 |
| `noBuySellWalletsExCreator` | 上述钱包数 | 511 | 0 |
| `insiderSellPct` | `totalSellBnb > 0 ? +((insiderSellBnb / totalSellBnb) * 100).toFixed(1) : null` | 513 | null |
| `insiderSellBuyPct` | `totalBuyBnb > 0 ? +((insiderSellBnb / totalBuyBnb) * 100).toFixed(1) : null` | 514 | null（注意分子可为 0 时输出 0，非 null，只要 totalBuy>0） |
| `noBuySellVolumePctExCreator` | `totalVolumeBnb > 0 ? +((noBuySellBnbExCreator / totalVolumeBnb) * 100).toFixed(1) : null` | 515-516 | null |
| `buyerWalletCount` | `wallets.reduce((n,e)=> n + ((e.buyN||0) > 0 ? 1 : 0), 0)` | 523 | 0 |
| `anchorBuySellRatio` | `totalSellBnb > 0 ? +(totalBuyBnb / totalSellBnb).toFixed(2) : null` | 529 | null |

> 缺证据语义：单 tick 最小夹具（1 BUY 0.1，platform flap，totalSupply 1e9）Node 实测：`totalBuyBnb=0.1, totalSellBnb=0, buyN=1, sellN=0, walletCount=1, top1BuyPct=100, top2BuyPct=null, routerPct=0, routerEntryBuyPct=null, noBuySellPct=null, noBuySellBnb=0, noBuySellWallets=0, noBuySellVolumePct=0, insiderSellPct=null, insiderSellBuyPct=0, insiderSellWallets=0, noBuySellWalletsExCreator=0, noBuySellVolumePctExCreator=0, buyerWalletCount=1, anchorBuySellRatio=null`。

#### 3.4.2 块簇 / 等额簇 / 精确等额同块 / 脉冲（L531-676）

- `blockBuys`: `Map<block, tick[]>`（仅 `side==='BUY' && block !== null`；`block===undefined` 也算 `!== null` → 会以 `undefined` 键入 Map！但 `t.block` 来自 `?? null`，故生产恒 null 或 number；Rust 侧 `block: Option<u64>`）。保持首次出现顺序。
- **`sameBlockClusters`**（L538-548）：
  - 过滤 `arr.length >= 3`；按 `arr.length` 降序（稳定，平手保持 Map 插入序）；`slice(0,10)`；
  - 每项 `{block, n: a.length, wallets: new Set(a.map(t=>t.wallet)).size, sumBnb: Σ(t.bnb||0), firstDt: a[0].dt}`。
  - ⚠ `wallets` 的 `Set` **包含 `null` 钱包**（无 wallet 的买行中 null 计为 1 个“钱包”）；Node 实测：3 笔 null-wallet 同块买 → `{block:5,n:3,wallets:1,sumBnb:0.6000000000000001,firstDt:0}`，`walletCount=0`。
- **`equalClusters`**（L551-569）：
  - 遍历 ticks：仅 BUY；`bnb=t.bnb||0`；`if (bnb < 0.001) continue`；`k = Math.round(bnb * 10000)`；`evenBuckets: Map<k, tick[]>`（Map 插入序）。
  - 过滤 `a.length >= 3`；按 length 降序稳定；`slice(0,10)`；每项 `{amt: k / 10000, n: a.length, wallets: new Set(a.map(t=>t.wallet)).size, firstDt:a[0].dt}`（同样 null 计入 `wallets`；Node 实测 3 笔 null-wallet 0.05 → `{amt:0.05,n:3,wallets:1,firstDt:0}`）。
  - 注意 `amt` 可能因浮点 `Math.round` 与原值有细微差（`k/10000`）；等额桶不剔 router。
- **`exactEqualBlock*`**（L591-628）：
  - 遍历 `blockBuys`（**按插入序**）：`buckets = Map<toFixed(4) 字符串, tick[]>`；行过滤 `wallet !== null && wallet !== undefined`（跳过 null/undefined），`bnb=t.bnb||0`, `if (bnb < 0.001) continue`，`k = Number(bnb).toFixed(4)`。
  - 对每桶：`wallets = new Set(a.map(t=>t.wallet)).size`；`if (wallets < 2) continue`；push 簇 `{block, amt: Number(k), wallets, n: a.length, sumBnb: Σ(t.bnb||0), firstDt: a[0].dt}`。
  - `clusters.length > 0` 时：按 `sumBnb` 降序（稳定）；`exactEqualBlockClusterCount = clusters.length`；`exactEqualBlockMaxWallets = max(wallets)`；`if (totalBuyBnb > 0) exactEqualBlockBuyPct = +((Σ sumBnb / totalBuyBnb) * 100).toFixed(1)`；`exactEqualBlockClusters = clusters.slice(0,5)`。
  - 缺证据：无合格簇 → `pct=null, count=0, max=0, []`。
  - Node 实测（ZERODAY）：`exactEqualBlockClusterCount=4, exactEqualBlockMaxWallets=2, exactEqualBlockBuyPct=24.2`；`0.06154` vs `0.06155` 因 `toFixed(4)` 不同（`0.0615`/`0.0616`）→ 不成簇（实测 `[]`、count=0）。
- **`pulseBlockCount` / `pulseBlockBuyPct` / `pulseMaxGapBlocks` / `pulseGapBlocks` / `pulseBlockClusters`**（L651-675）：
  - `pulseAll = blockBuys` 过滤 `a.length>=3` → map `{block, dt:a[0].dt, n:a.length, wallets:new Set(a.map(t=>t.wallet)).size, sumBnb}` → 按 `block` 数值升序（稳定）。
  - 若 `pulseAll.length > 0`：`pulseBlockCount = pulseAll.length`；`if (totalBuyBnb>0) pulseBlockBuyPct = +((Σ sumBnb / totalBuyBnb) * 100).toFixed(1)`；`for i=1..: pulseGapBlocks.push(pulseAll[i].block - pulseAll[i-1].block - 1)`；`if (pulseGapBlocks.length>0) pulseMaxGapBlocks = Math.max(...pulseGapBlocks)`；`pulseBlockClusters = pulseAll.slice(0,5)`。
  - 缺证据：无脉冲块 → `count/pct/max=null`，`pulseGapBlocks=[]`，`pulseBlockClusters=[]`；仅 1 块 → `count=1, pct` 可算, `gaps=[], max=null`。
  - Node 实测（ZERODAY）：`pulseBlockCount=7, pulseBlockBuyPct=61.5, pulseMaxGapBlocks=136`。

#### 3.4.3 持仓占比、组织买入、对敲（L678-774）

- `posNet`: 来自 `wallets`，`net = (e.buyBnb||0) - (e.sellBnb||0)`，`if (net > 0) posNet.set(e.w, net)`；`posTotal = Σ posNet.values()`。`holdPctOf(memberSet)`：`if (!memberSet.size || posTotal <= 0) return null; return (Σ memberSet 在 posNet 的净持仓 / posTotal) * 100`（不 toFixed）。
- `sbMembers`: 遍历 `blockBuys`，`arr.length >= 3` 时对 `if (t.wallet) sbMembers.add(t.wallet)`（**剔 null**）。
- `sameBlockHoldPct = holdPctOf(sbMembers)`。
- `bands`: `bandBase = Math.log(1 + 0.02)`；遍历 ticks：仅 BUY && `t.wallet` truthy；`bnb=t.bnb||0`；`if (bnb < 0.001) continue`；`k = Math.round(Math.log(bnb)/bandBase)`；`bands: Map<k, Set<wallet>>` 加 `t.wallet`（原始大小写；**不转小写**；与 `e.w` 必须字符串全等才能命中 posNet）。
  - Node 实测带键：`0.33/0.3298/0.3302 → k=-56`；`0.05/0.0501 → -151`；`0.001/0.000999 → -349`。
- `eqMembers`: 所有 `ws.size >= 3` 的 `ws` 并集。
- `equalBandHoldPct = holdPctOf(eqMembers)`。
- `bundleMembers = new Set([...sbMembers, ...eqMembers])`。
- `buyOf = Map(wallets.map(e=>[e.w, e.buyBnb||0]))`；`sumBuyOf(set)` 求和。
- `bundleBuyPct = bundleMembers.size>0 && totalBuyBnb>0 ? +((sumBuyOf(bundleMembers)/totalBuyBnb)*100).toFixed(1) : null`。
- **`washPair*`**（L750-774）：
  - `washBand = Math.log(1 + 0.02)`；`blks: Map<block, {sells:[], buys:[]}>`：遍历 ticks，跳过 `block===null`；跳过 `(t.bnb||0) < 0.001`；按 `t.side==='BUY' ? 'buys' : 'sells'` 入桶（保持链序）。
  - 对每个 block（Map 插入序）：`sells=[...o.sells]`；遍历 `o.buys` 顺序：`si = sells.findIndex(s => Math.abs(Math.log((b.bnb||0) / (s.bnb||1))) <= washBand)`；命中则 `sells.splice(si,1); pairN++; pairBnb += b.bnb || 0`（**每笔 sell 至多配一次；buy 顺序贪心首个匹配**；分母 `s.bnb||1` 防 0；`b.bnb||0` 为 0 时 log(0)=-Infinity 不匹配）。
  - `if (pairN > 0)`: `washPairCount = pairN`；`washPairSellPct = totalSellBnb > 0 ? (pairBnb/totalSellBnb)*100 : null`；`washPairBuyPct = totalBuyBnb > 0 ? (pairBnb/totalBuyBnb)*100 : null`（**两占比不 toFixed**；实测样例 `washPair: 3, 67.33333333333333, 66.22950819672133`, totalSell=3, totalBuy=3.05）。
  - `pairN===0`（含无 block 合格行）→ 三键保持 `null`（有证据缺席）。
  - Node 实测：sells 0.5,0.5 + buys 0.5,0.5 同块配 2 对；另一块 sell 1/buy 1.02 配 1 对（log(1.02)=0.0198 ≤ log(1.02)）；再一块 sell 1/buy 1.03 不配（log(1.03)=0.02956 > 0.0198）。

#### 3.4.4 单一钱包持仓 / 持仓分布 / 持有者基数 / HHI / 流通（L776-915）

- `posNetTok`: `wallet` 的 `netTok = (e.buyTok||0) - (e.sellTok||0)`，`>0` 入 Map；`posTokTotal = Σ`；`posSorted = [...posNetTok.entries()].sort((a,b)=> b[1]-a[1])`（稳定，平手保持 wallets 序）。
- `top1NetTok = posSorted[0]?.[1] ?? 0`；`top2NetTok = posSorted[1]?.[1] ?? 0`；`top3NetTok = posSorted[2]?.[1] ?? 0`。
- `totalSupply = Number(meta.totalSupply) > 0 ? Number(...) : null`。
- `top1HoldSupplyPct = totalSupply !== null && top1NetTok > 0 ? top1NetTok/totalSupply*100 : null`（**不 toFixed**）；`top1HoldCircPct = posTokTotal > 0 && top1NetTok > 0 ? top1NetTok/posTokTotal*100 : null`。
- `top2HoldSupplyPct = totalSupply!==null && top2NetTok>0 ? top2NetTok/totalSupply*100 : null`；
  `top1Top2HoldSupplyPct = totalSupply!==null && top2NetTok>0 ? (top1NetTok+top2NetTok)/totalSupply*100 : null`（均为 **`top2NetTok>0` 必需**——只有 1 个持有人时两个都 null）。
- `posHolderCount = posSorted.length`；`top1Top2HoldCircPct = posTokTotal>0 && top2NetTok>0 ? (top1NetTok+top2NetTok)/posTokTotal*100 : null`；`top3HoldCircPct = posTokTotal>0 && top3NetTok>0 ? (top1NetTok+top2NetTok+top3NetTok)/posTokTotal*100 : null`。
- `holderHHI = posTokTotal>0 && posSorted.length>=2 ? Σ_{posSorted} (v/posTokTotal)^2 : null`（不 toFixed）。
- `circSupplyPct = totalSupply!==null && posTokTotal>0 ? posTokTotal/totalSupply*100 : null`。
- `top1Top2FirstBuyGapSec`：`walletOf = Map(wallets.map(e=>[e.w,e]))`；取 posSorted 第 0/1 名对应 wallet 条目 `w1/w2`；若均存在且 `firstBuyDt` 均 `!== null && !== undefined` → `Math.abs(w1.firstBuyDt - w2.firstBuyDt)`；否则 null。
- `clusterHoldSupplyPct`：`totalSupply!==null && bundleMembers.size>0` 时 `m = Σ posNetTok.get(w)||0`；`if (m>0) m/totalSupply*100`（否则 null）。
- `t1PlusClusterSupplyPct`：`totalSupply!==null && bundleMembers.size>0 && posSorted.length>0` 时 `m = top1NetTok + Σ_{w∈bundle, w!==posSorted[0][0]} (posNetTok.get(w)||0)`；`m/totalSupply*100`（否则 null）。
- `firstBuyBlockOf`: 遍历 ticks `side==='BUY' && wallet`；首次出现时 `set(t.wallet, t.block)`（保持顺序，t.block 可 null）。
- **`holderHHIEntities`**（L901-913）：若 `!(posTokTotal>0 && posSorted.length>=2)` → null；否则按 `firstBuyBlockOf.get(w) ?? 'solo_'+w` 聚合并净持仓（同首买块合并为 `'b'+blk`，无首买块为 `'solo_'+w`）；`if (entSum.size < 2) return null`；`h = Σ (v/posTokTotal)^2`。
- `holdingsProfile`（L1906-1919，先于返回；依赖后续 `firstBuyBlockOf`）：`posSorted.slice(0,3).map(([w, netTok]) => { const e = walletOf.get(w) || {}; return { w, netTok, supplyPct: totalSupply!==null ? netTok/totalSupply*100 : null, circPct: posTokTotal>0 ? netTok/posTokTotal*100 : null, buyBnb: e.buyBnb||0, buyN: e.buyN||0, sellBnb: e.sellBnb||0, sellN: e.sellN||0, firstBuyDt: e.firstBuyDt ?? null, firstSellDt: e.firstSellDt ?? null, firstBuyBlock: firstBuyBlockOf.get(w) ?? null } })`。

#### 3.4.5 著名钱包单极控盘锚（L917-990；G20 门侧退役，BP 筹码判读原料）

- 前提：`roster && roster.size > 0 && posTotal > 0`（`roster` = 参数若 `!== undefined`（含 null）否则 `loadFamousRoster()`）；`loadFamousRoster`（L298-310）：模块缓存（undefined 未加载/null 失败/Set）；`require('../../config/rosters/famous-copy-wallets.json')`；`parsed && Array.isArray(parsed.wallets) ? new Set(arr.map(w=>String(w).toLowerCase())) : null`；require/解析异常 → null。
- `famousInWin = wallets.filter(e => roster.has(e.w.toLowerCase()))`；若无命中，以下全部保持 `null`（含 `famousFollowerTop3Pct`/`famousGroupBuyPct`）。
- `fSum = Σ posNet.get(e.w)||0`；`fTop1 = max(0, 最大的 net)`（仅 `net > fTop1` 时更新，初始 0）。
- `famousBuyDts = ticks.filter(t => t.side==='BUY' && t.dt!==null && t.wallet && roster.has(t.wallet.toLowerCase())).map(t=>t.dt)`（**不排序**，保持链序；重复 dt 保留）。
- `followers`: `wallets` 中非 famous（`!roster.has(e.w.toLowerCase())`）且 `firstBuyDt !== null && !== undefined`，存在 `fd ∈ famousBuyDts` 使 `e.firstBuyDt >= fd && e.firstBuyDt - fd <= 60` → 加入（首次命中即 break）。注意 `firstBuyDt` 为 null 的钱包跳过。
- `folSum = Σ_{followers} (posNet.get(w)||0)`。
- `famousFollowerTop3Pct`：仅 `followers.size > 0` 时计算：`folPosNets = [...followers].map(w => Math.max(posNet.get(w)||0, 0)).sort((a,b)=>b-a)`；`folPosSum = Σ`；`if (folPosSum>0) +((Σ folPosNets.slice(0,3) / folPosSum) * 100).toFixed(1)`。
- `famousGroupBuyPct = totalBuyBnb>0 ? +((sumBuyOf(new Set([...famousInWin.map(e=>e.w), ...followers]))/totalBuyBnb)*100).toFixed(1) : null`。
- `famousHoldPct = +((fSum/posTotal)*100).toFixed(1)`；`famousTop1Pct = +((fTop1/posTotal)*100).toFixed(1)`；`famousFollowerPct = +((folSum/posTotal)*100).toFixed(1)`；`famousDominancePct = +(((fSum+folSum)/posTotal)*100).toFixed(1)`；`famousDominanceLevel = famousDominancePct >= 50 ? 'high' : >=25 ? 'mid' : 'low'`（**对已 toFixed(1) 的值比较**）。
- 无 famous 命中/roster null/posTotal≤0 → 七键全 null。

#### 3.4.6 活跃度族与全窗金额/临近段/尾窗/背景/时间衰减（L993-1234）

- `dts = ticks.map(t=>t.dt).filter(v => v !== null && v !== undefined)`（保持链序）。
- 若 `dts.length >= 2`（**否则以下全部保持 null**）：
  - `spanSec = dts[last] - dts[0]`（**不 clamp**，可为 0/负值若乱序）；`tickCount = dts.length`；`spanClamped = Math.max(1, spanSec)`。
  - `ticksPerMin = +((dts.length / spanClamped) * 60).toFixed(2)`。
  - 遍历相邻差 `g = dts[i] - dts[i-1]`：`if (g > maxGapSec) maxGapSec = g`（`maxGapSec` 初值 `null`：JS `g > null` 即 `g > 0`；**若所有 gap ≤ 0（如全 0）则 `maxGapSec` 保持 null**——Node 实测同秒两 tick：`spanSec=0, ticksPerMin=120, maxGapSec=null, idlePct=0`）；`if (g >= 20) idleSec += g`。
  - `idlePct = +((idleSec / spanClamped) * 100).toFixed(1)`。
  - `avgTradeBnb = +((totalBuyBnb + totalSellBnb) / ticks.length).toFixed(4)`——**分母是 `ticks.length`（含 `dt===null` 行）**，不是 `dts.length`。Node 实测：2 有效 dt + 1 无效 dt（各 0.1）→ `tickCount=2, avgTradeBnb=0.1, buyN=3`。
  - `activityLevel`：`if (maxGapSec >= 120 || ticksPerMin < 15 || avgTradeBnb < 0.05) 'low'; else if (ticksPerMin >= 140) 'ultra'; else if (ticksPerMin >= 70) 'high'; else 'mid'`。
  - `bucketN = Math.ceil(spanClamped / 30)`；若 `bucketN >= 3`：`cnt = new Array(bucketN).fill(0)`；对每个 `dt`：`cnt[Math.min(bucketN-1, Math.floor((dt - dts[0]) / 30))]++`（若 `dt < dts[0]` 则下标为负，写数组非索引属性、不参与 reduce——乱序边界）；`mean = dts.length / bucketN`；`std = sqrt(Σ(v-mean)^2 / bucketN)`；`activityCv = +(std/mean).toFixed(2)`；`activityUneven = activityCv >= 1.0`。
  - 否则 `activityCv/activityUneven` 保持 null（ZERODAY 实测 `activityCv=1.06, activityUneven=true`；`span 9s` 例 `activityCv=null`）。
- **时间衰减加权**（L1096-1107，条件同为 `dts.length>=2`）：
  - `tEndW = dts[last]`；遍历 ticks：跳过 `dt` null/undefined；`dtAgo = tEndW - t.dt`；`if (dtAgo < 0 || dtAgo > 120) continue`；`wsum += (t.bnb||0) * Math.exp(-dtAgo/60)`；
  - `normMin = (60 * (1 - Math.exp(-2))) / 60`（Node 实测 `0.8646647167633873`）；`actWeightedThroughputBnbPerMin = +(wsum / normMin).toFixed(2)`。
  - Node 实测：`t=110 买 1、t=120..123 各买 0.5`（4 笔，tEnd=123）→ `3.19`（QA 实测 `3.1875` 舍入）；若为 `t=119..123` **5 笔**各 0.5 → `3.73`；`normMin=0.8646647167633873`。fixture 按前者录制并锁 3.19。
- **全窗金额/回撤/拉砸**（L1108-1132，条件 `dts.length>=2`）：
  - `buyAmts = ticks.filter(side BUY).map(t=>t.bnb||0).sort((a,b)=>a-b)`；若非空：`buyMedianBnb = +(buyAmts[Math.floor((buyAmts.length-1)/2)].toFixed(6))`（**下中位**，偶数取 `(n-1)/2` 整除）。
  - `throughputBnbPerMin = +(((totalBuyBnb+totalSellBnb) / spanClamped) * 60).toFixed(2)`。
  - `relPx = ticks.filter(t => !t.outlier && t.priceBnb !== null && t.priceBnb !== undefined && t.priceBnb > 0).map(t=>t.priceBnb)`。
  - 若 `relPx.length>=2`：`pk=relPx[0]; dd=0; for p: if (p>pk) pk=p; d=(pk-p)/pk; if (d>dd) dd=d`；`maxDrawdownPct = +(dd*100).toFixed(1)`。
  - `pd = countPumpDumps(relPx)`；非 null 时写 `pumpDumpPumps=pd.pumps; pumpDumpDumps=pd.dumps`（否则保持 null）。
- **临近段七键**（L1133-1161，条件 `spanSec > 30`；否则全 null）：
  - `fromDt = dts[last] - 30`；遍历 ticks：跳过 dt null/undefined 或 `t.dt <= fromDt`（**严格 >**）；`segN++`；`segDts.push(t.dt)`；`segBnbSum += t.bnb||0`；BUY 则 `segBuyN++; segBuyAmts.push(t.bnb||0); segBuyBnbSum += t.bnb||0`，否则 `segSellN++; segSellBnbSum += t.bnb||0`。
  - 输出：`nearSegTickN=segN`；`nearSegTicksPerMin=+((segN/30)*60).toFixed(2)`；`nearSegBnbPerMin=+((segBnbSum/30)*60).toFixed(2)`；`nearSegBuyN/SellN`；`nearSegBuyBnb=+segBuyBnbSum.toFixed(4)`；`nearSegSellBnb=+segSellBnbSum.toFixed(4)`；`segBuyAmts.sort((a,b)=>a-b)` 非空时 `nearSegBuyMedianBnb=+(segBuyAmts[floor((len-1)/2)].toFixed(6))`；`nearSegMaxGapSec = max(0, max_{i≥1}(segDts[i]-segDts[i-1]))`（初始 0；单行段=0）。
  - ⚠ `spanSec == 30` 不产出临近段（`>` 严格）。
- **尾窗键 + 段前背景**（L1163-1234，条件 `dts.length>=2`，**短窗也恒算**）：
  - `_lastDt = dts[last]`；遍历 ticks（跳过 dt null/undefined）：
    - `t.dt > _lastDt - 10`（**严格 >**）→ `_t10N++, _t10Bnb += bnb||0`；BUY → `_t10BuyN++, _t10BuyBnb += bnb||0`；**非 BUY 且 `t.wallet` truthy** → `_t10SellW.add(t.wallet)`（**原始大小写**，非 lower；null wallet 不计）。且 `t.dt > _lastDt - 5`（严格 >）→ `_t5N++`；BUY → `_t5BuyN++, _t5BuyBnb += bnb||0`。
    - `else if (t.dt > _lastDt - 30)` → `_pre20Bnb += bnb||0`。
  - 输出：`nearTail10TickN=_t10N`；`nearTail10BnbPerMin=+((_t10Bnb/10)*60).toFixed(2)`；`nearPre20BnbPerMin=+((_pre20Bnb/20)*60).toFixed(2)`；`nearTail5TickN=_t5N`；`nearTail5BuyN=_t5BuyN`；`nearTail5BuyBnb=+_t5BuyBnb.toFixed(4)`；`nearTail10SellWallets=_t10SellW.size`；`nearTail10BuyN=_t10BuyN`；`nearTail10BuyBnb=+_t10BuyBnb.toFixed(4)`。
  - **段前背景两键**（同条件）：再遍历 ticks（跳过 dt null/undefined）：
    - `t.dt > _lastDt - 10` → 更新 `_tailMinDt = min(...)`；
    - else → 更新 `_preMaxDt = max(...)`；且若 `t.dt > _lastDt - 10 - 120 && t.wallet` → `_preBgBnb.set(t.wallet, (..||0) + (t.bnb||0))`（**含卖行、含尘、wallet 原始大小写**）。
  - 若 `_preMaxDt !== null && _tailMinDt !== null`：`nearPre10GapSec = _tailMinDt - _preMaxDt`；`nearPre10Wallets = count(v >= 0.02 for v of _preBgBnb.values())`；否则两键保持 null（整窗都在尾 10s 内=极早窗）。
  - Node 实测（ZERODAY）：`nearTail10TickN=2, nearTail10BnbPerMin=2.85, nearPre20BnbPerMin=0, nearTail5TickN=2, nearTail5BuyN=0, nearTail5BuyBnb=0, nearTail10SellWallets=2, nearTail10BuyN=0, nearTail10BuyBnb=0, nearPre10GapSec=77, nearPre10Wallets=2`。

#### 3.4.7 burst 波族 / 单段绑定波 / stallRestart / 出口段 / 流量簇 / 段前背景 / 捆绑（L1236-1644）

全部位于 `if (waveTicksAll.length >= 2)` 内（`waveTicksAll = ticks.filter(t => t.dt !== null && t.dt !== undefined)`；**`waveTicks` 等价 `waveTicksAll`（D3.65 全窗化）**；`burstScan = waveTicksAll.filter(t => (t.bnb||0) >= 0.03)`）。

- **沉积段定位**（L1363-1366）：`_lastGapIdx = -1`；`for i=1..burstScan.length-1: if (burstScan[i].dt - burstScan[i-1].dt >= 30) _lastGapIdx = i`（**取最后一个达标 gap，含等号**）。
- **launch 地板与 price 锚**（L1375-1416）：
  - `_quoteTk = waveTicks.some(t => t.quote) ? 'quote' : null`；
  - `_constLaunch = tokenMeta?.launchPriceBnb > 0 ? tokenMeta.launchPriceBnb : resolveLaunchPriceBnb(tokenMeta?.platform ?? null, _quoteTk)`（`launch-price.js`，M1 core spec `launch-price.md`：fourmeme=`4496173469e-18`、flap=`6.14/(107036752+1e9)`、其它 null）；
  - `_minRel = 0`；遍历 `waveTicksAll`：`if (!t.outlier && t.priceBnb > 0 && (_minRel === 0 || t.priceBnb < _minRel)) _minRel = t.priceBnb`；
  - `_launch = _constLaunch !== null && _constLaunch > 0 ? floorLaunchPriceBnb(_constLaunch, _minRel) : null`（= `min(_constLaunch, _minRel)` 当 `_minRel>0` 且更小，否则常量）；
  - 若 `_launch !== null && > 0`：
    - `_firstRel = waveTicks.find(t => !t.outlier && t.priceBnb > 0)`；存在则 `burstWaveStartVsLaunchPct = +(((_firstRel.priceBnb/_launch)-1)*100).toFixed(1)`；
    - 若 `_lastGapIdx >= 0`：`_exitRel = burstScan.slice(_lastGapIdx).find(t => !t.outlier && t.priceBnb > 0)`；存在则 `burstExitVsLaunchPct = +((_exitRel.priceBnb/_launch -1)*100).toFixed(1)`（**整个 burstScan 后缀找首个可靠价，不是只看出口行本身**）。
  - 缺证据：`_launch` null/≤0 或找不到可靠价 → 对应键 null。
- **全窗最密 5s 波两键**（L1417-1437，**全窗口径**，与 `_lastGapIdx` 无关）：
  - 双指针遍历 `waveTicksAll`（**含卖行与尘行**）：`curN++`；BUY 则 `curBuy += bnb||0`；`if (t.wallet) curWallets` 计数；`while (t.dt - waveTicks[j].dt > 5) { 移除 j 行：curN--; BUY 则 curBuy -= bnb||0; wallet 计数减 1（<=0 delete）; j++ }`；`if (curN > bestN) { bestN=curN; bestBuy=curBuy; bestWalletN=curWallets.size }`（**严格 >**，平手保持先到；密度看所有行笔数、买额只看 BUY；`bestWalletN` 记录窗口当前钱包数含卖行钱包）。
  - 输出：`burstWaveBuyBnb = +bestBuy.toFixed(4)`；`burstWaveWallets = bestWalletN`（**无 wallet 行才为 0；全卖窗若卖行带 wallet，bestWalletN 可为 >0**——窗口钱包数含卖行；有证据零值）。
- **单段绑定波族 + stallRestart**（L1439-1643，仅 `_lastGapIdx >= 1`；否则以下全 null）：
  - `_exitTick = burstScan[_lastGapIdx]`；`burstLastGapSec = _exitTick.dt - burstScan[_lastGapIdx-1].dt`。
  - `_exitAllIdx = waveTicksAll.indexOf(_exitTick)`（引用相等；`burstScan` 元素是 `waveTicksAll` 同对象引用，生产恒找到）。
  - `_zone = waveTicksAll[_exitAllIdx..]` 直到 `waveTicksAll[i].dt - _exitTick.dt > 60` break（**全行**，含尘/卖；闭区间 ≤60）。
  - `_win = burstScan[_lastGapIdx..]` 直到 `burstScan[i].dt - _exitTick.dt > 5` break（**剔尘行集**；闭区间 ≤5）。
  - **stallRestart 九键**（L1470-1503）：
    - `stallRestartExitSide = _exitTick.side`；`stallRestartExitBnb = +_exitTick.bnb.toFixed(4)`（exitTick 来自 burstScan，bnb 必为有限数 ≥0.03）；`stallRestartWaveRows = _win.length`；
    - `_srPrevAllIdx = waveTicksAll.indexOf(burstScan[_lastGapIdx-1])`；
    - 遍历 `waveTicksAll[0.._exitAllIdx-1]`：`if (i <= _srPrevAllIdx && t.wallet) _srWallets.add(t.wallet)`（**原始大小写**）；`_srVol += t.bnb||0`；`if (!_srFirstRel && !t.outlier && t.priceBnb > 0) _srFirstRel = t.priceBnb`；若有 wallet：聚合 `_srAgg[w] = {netTok, buyBnb}`；BUY：`netTok += t.tok||0; buyBnb += t.bnb||0`，SELL：`netTok -= t.tok||0`；
    - `_srBuyers = count(a.buyBnb >= 0.015)`；`_srHolders = count(a.netTok > 0 && a.netTok * _srFirstRel >= 0.015)`（**用首个可靠价折算，注意 `_srFirstRel` 可能是 0 → holders 恒 0**）；
    - 输出：`stallRestartEarlyWallets=_srWallets.size`；`stallRestartVolPreBnb=+_srVol.toFixed(4)`；`stallRestartHolders=_srHolders`；`stallRestartBuyers=_srBuyers`；`stallRestartRetention=_srBuyers>0 ? +(_srHolders/_srBuyers).toFixed(3) : null`；
    - `stallRestartExitToAnchorSec = waveTicksAll[last].dt - _exitTick.dt`。
    - 线值引用 `SR_HOLDER_DUST_BNB = 0.015`（`stall-restart.js` L52 单点）。
  - `if (_win.length >= 2)`（**出口行孤笔 `_win.length < 2` → 10 个波族键保持 null**：`burstExitWave{FromDt,EndDt,BuyBnb,Wallets}`、`burstSecSinceWaveEnd`、`burstWaveWalletNetBnb`、`burstWaveSellBackPct`、`burstWaveNetBnb`、`burstWaveWalletAvgBnb`、`burstWaveWalletMedianBnb`；`burstLastGapSec`/`burstExitVsLaunchPct` 与 `stallRestart*` 族保留）：
    - `burstExitWaveFromDt = _win[0].dt`；
    - `burstWaveNetBnb = +_win.reduce((s,t)=> s + (t.side==='BUY' ? (t.bnb||0) : -(t.bnb||0)), 0).toFixed(4)`（波窗自身净流，可负）；
    - `_buyRows = _win.filter(side BUY)`；`_lastBuyDt = max(dt for _buyRows)`（无买 null）；`burstExitWaveEndDt = _lastBuyDt`；
    - `burstExitWaveBuyBnb = +Σ_buyRows (t.bnb||0).toFixed(4)`（无买=0）；
    - `_waveWalletBuys = Map`（仅 `_buyRows` 中 `t.wallet` truthy 的 Σ买）；`burstExitWaveWallets = _waveWalletBuys.size`；
    - `if (_buyRows.length > 0 && _waveWalletBuys.size > 0)`：
      - `_sums = [...values].sort((a,b)=>a-b)`；`_mid = floor(len/2)`；`burstWaveWalletMedianBnb = +(len%2 ? _sums[_mid] : (_sums[_mid-1]+_sums[_mid])/2).toFixed(4)`；`burstWaveWalletAvgBnb = +(Σ_sums / _waveWalletBuys.size).toFixed(4)`；
      - 遍历 `waveTicksAll`：`if (!t.wallet || !_waveWalletBuys.has(t.wallet)) continue`；BUY 加 `_wb`，否则 `_ws`；`burstWaveWalletNetBnb = +(_wb-_ws).toFixed(4)`；`burstWaveSellBackPct = +((_ws/_wb)*100).toFixed(1)`；若 `_lastBuyDt !== null`：`burstSecSinceWaveEnd = waveTicksAll[last].dt - _lastBuyDt`。
    - **分支 A：无 BUY 行（全卖窗）**：`_buyRows.length===0` → `burstExitWaveEndDt=null`、`burstExitWaveBuyBnb=0`、`burstExitWaveWallets=0`、`burstWaveNetBnb` 可为负；`burstWaveWalletNetBnb/SellBackPct/Avg/Median/SecSinceWaveEnd` 保持 null（`burstExitWaveFromDt` 仍为首行 dt）。
    - **分支 B：有 BUY 行但钱包全 null**（`_buyRows.length>0 && _waveWalletBuys.size===0`）：Node 实测（`_win>=2`、两笔 null-wallet 买单 0.9）→ `burstExitWaveFromDt`=首行 dt、`burstExitWaveEndDt`=末买 dt（如 61）、`burstExitWaveBuyBnb=0.9`、`burstExitWaveWallets=0`、`burstWaveNetBnb=0.9`；仅 `burstWaveWalletNetBnb/SellBackPct/Avg/Median/SecSinceWaveEnd` 为 null（与全卖窗的 EndDt/BuyBnb 不同，Rust 必须分开实现）。
  - **出口段卖压三键**（L1552-1563，无 `_win` 条件——只要 `_lastGapIdx>=1`）：
    - `_seg = waveTicksAll.slice(_exitAllIdx)`（出口行→窗末全行）；`_segBuy=Σ买 bnb||0`；`_segSell=Σ卖 bnb||0`；`burstExitSegBuyBnb=+_segBuy.toFixed(4)`；`burstExitSegSellBnb=+_segSell.toFixed(4)`；`if (_segBuy+_segSell>0) burstExitSegSellPct=+((_segSell/(_segBuy+_segSell))*100).toFixed(1)`（防御性 0 → null）。
  - **CD407 burst 流量簇三键 + T192**（L1564-1596）：
    - 从 `_i=_exitAllIdx` 扫 `waveTicksAll`：每段从 `_i` 起累计 `_cBuy/_cSell`，直到 `_prev !== null && t.dt - _prev.dt >= 5` 时 **break**（段内相邻 gap <5；段间 gap ≥5 的行是下一段起点）；`_tot=_cBuy+_cSell`；`if (_tot > _bestTotal) { _bestTotal=_tot; _bestBuy=_cBuy; _bestSell=_cSell; _bestEndDt=_prev? _prev.dt : null }`（`_bestTotal` 初 -1；平手保持先到）；`_i = _j`。
    - `burstWaveSegBuyBnb = _bestTotal > 0 ? +_bestBuy.toFixed(4) : null`；`burstWaveSegSellBnb = _bestTotal > 0 ? +_bestSell.toFixed(4) : null`；`if (_bestTotal>0) burstWaveSegSellPct = +((_bestSell/_bestTotal)*100).toFixed(1)`；
    - `if (_bestTotal>0 && _bestEndDt !== null) burstSecSinceSegEnd = waveTicksAll[last].dt - _bestEndDt`。
  - **段前背景两键**（L1597-1611，仅 `_exitAllIdx > 0`）：
    - `_preEnd = waveTicksAll[_exitAllIdx-1].dt`；`_preStart = _preEnd - 60`；从 `i=_exitAllIdx-1` 倒序：`if (t.dt < _preStart || t.dt > _preEnd) break`；`_pn++; _pb += t.bnb||0`；
    - `burstPreSegTicksPerMin = _pn`（**60s 固定窗笔数，等价笔/分**）；`burstPreSegBnbPerMin = +_pb.toFixed(4)`。
  - **CD405 burst 捆绑收割两键**（L1612-1642）：
    - 有段即先置 `burstWaveBundleMaxWallets = 0; burstWaveBundleAdjPairSum = 0`（有证据零值）；
    - 遍历 `_zone`：`side==='BUY' && block !== null && block !== undefined && t.wallet`；`_bw2 = String(t.wallet).toLowerCase()`；`isRouterWallet(_bw2)` 跳过；按 `block` → `Map(lower wallet → Σ bnb||0)` 累计；
    - `_bl2 = [...entries].map(([block, perWallet]) => ({block, n: count(v >= 0.03 for v of perWallet.values())})).sort((a,b)=>a.block-b.block)`（去尘后**钱包数**，每钱包块内合计≥0.03 才计）；
    - `maxWallets = max(b.n)`；相邻 diff===1 的 `b.n + prev.n` 取 max → `AdjPairSum`。
  - Node 实测（合成 8 行，钱包分配必须写明：t0 d 买 0.2、t10 e 买 0.2、t20 f 买 0.2，gap 40s，t60 d 买 0.5、t61 e 买 0.4、t62 f 卖 0.1、t64 f 买 0.1、t70 d 买 0.05；若各行钱包互不相同则得 `burstWaveWalletNetBnb=0.9, burstWaveSellBackPct=10`）：`burstLastGapSec=40, burstExitWaveFromDt=60, burstExitWaveEndDt=64, burstExitWaveBuyBnb=1, burstExitWaveWallets=3, burstSecSinceWaveEnd=6, burstWaveWalletNetBnb=1.55, burstWaveSellBackPct=6.1, burstWaveNetBnb=0.9, burstWaveWalletAvgBnb=0.3333, burstWaveWalletMedianBnb=0.4, burstWaveSegBuyBnb=1, burstWaveSegSellBnb=0.1, burstWaveSegSellPct=9.1, burstSecSinceSegEnd=6, burstPreSegTicksPerMin=3, burstPreSegBnbPerMin=0.6, burstExitSegBuyBnb=1.05, burstExitSegSellBnb=0.1, burstExitSegSellPct=8.7`；`stallRestartExitSide=BUY, exitBnb=0.5, exitToAnchorSec=10, waveRows=4, earlyWallets=3, volPreBnb=0.6, holders=0, buyers=3, retention=0`；`judgeStallBurstWave(derived) === 'burst'`。
  - ZERODAY 实测：`burstLastGapSec=127, burstExitVsLaunchPct=15.6, burstExitWaveBuyBnb=0, burstExitWaveWallets=0, burstSecSinceWaveEnd=null, burstWaveWalletNetBnb=null, burstWaveSellBackPct=null, burstWaveNetBnb=-0.4754, burstWaveWalletAvgBnb=null, burstWaveWalletMedianBnb=null, burstExitSegSellPct=100, burstWaveSegSellPct=100, burstSecSinceSegEnd=0, burstPreSegTicksPerMin=3, burstPreSegBnbPerMin=0.478, burstWaveBundleMaxWallets=0, burstWaveBundleAdjPairSum=0, burstWaveBuyBnb=3.6796, burstWaveWallets=13, burstWaveStartVsLaunchPct=16.6`。

#### 3.4.8 burst 尖刺族（L1646-1722）

- `dtTicks = ticks.filter(dt non-null)`；`dtTicks.length >= 2` 才计算，否则全 null。
- `maxGap=0; gapIdx=-1; for i=1..: g=dtTicks[i].dt-dtTicks[i-1].dt; if (g > maxGap) {maxGap=g; gapIdx=i}`（严格 >；全 0 gap → `maxGap=0, gapIdx=-1`）。
- `spikePreGapSec = maxGap`；`spikeClusterSplit = maxGap >= 60`；`cluster = spikeClusterSplit ? dtTicks.slice(gapIdx) : dtTicks`；`spikeClusterN = cluster.length`；`spikeClusterSpanSec = cluster.length ? cluster[last].dt - cluster[0].dt : null`；
- `clusterBuyRows = cluster.filter(side BUY)`；`spikeClusterBuyBnb = +Σ(bnb||0).toFixed(4)`（0 时=0）。
- `posNetByWallet = Map(lower(wallet) → net)`（来自 `wallets`，`net>0` 才入）；`denomPosNet = Σ net`。
- 若 `clusterBuyRows.length > 0 && clusterBuy > 0`：
  - `buys = clusterBuyRows.slice().sort((a,b)=>a.dt-b.dt)`（**按 dt 升序；同 dt 稳定保持链序**）；
  - 双指针最密 `SPIKE_SEC=3` 秒窗：`while (t.dt - buys[j].dt > 3)` 移除旧行；窗口维护 `curBuy`（Σ买 bnb||0）、`curN`（窗口买行数）、`curW`（Map(lower wallet→计数)）；
  - 选择：`if (!best || curBuy > best.buy + 1e-12 || (Math.abs(curBuy-best.buy) <= 1e-12 && curW.size > best.walletN))` → `best={buy:curBuy,buyN:curN,walletN:curW.size,fromDt:buys[j].dt,toDt:t.dt,wallets:new Set(curW.keys())}`（平手看钱包数，再平手先到；`1e-12` 容差）。
  - `numPosNet = Σ_{w∈best.wallets} (posNetByWallet.get(w)||0)`；
  - 输出：`spikeBuyBnb=+best.buy.toFixed(4)`；`spikeBuyN=best.buyN`；`spikeWallets=best.walletN`；`spikeFromDt=best.fromDt`；`spikeToDt=best.toDt`；`spikeBuyPctInBurst=+((best.buy/clusterBuy)*100).toFixed(1)`；`spikePosNetBnb=+numPosNet.toFixed(4)`；`spikeHoldPctAll=denomPosNet>0 ? +((numPosNet/denomPosNet)*100).toFixed(1) : null`；
  - `spikePosPct`：若 `spikeClusterSpanSec !== null && > 0` → `Math.max(0, Math.min(100, Math.round(((best.fromDt-cluster[0].dt)/spikeClusterSpanSec)*100)))`；否则 `0`（单点簇）。
- 缺证据：无买到尖刺条件 → `spikeBuyBnb/BuyN/Wallets/FromDt/ToDt/PosPct/BuyPctInBurst/PosNetBnb/HoldPctAll` 保持 null；但 `spikePreGapSec/spikeClusterSplit/ClusterN/ClusterSpanSec/ClusterBuyBnb` 已算（可能 `clusterBuyBnb=0`）。
- ZERODAY 实测：`spikeBuyPctInBurst=null, spikeHoldPctAll=null`（簇内无买尖刺条件？见测试锁值；由 Node 实测输出为准）。

#### 3.4.9 断流重启段（L1724-1800）

- `dtTicks2 = ticks.filter(dt non-null)`；需 `length>=2`，否则全 null。
- `maxGap2=0; gapIdx2=-1; for i=1..: g; if (g > maxGap2) {maxGap2=g; gapIdx2=i}`。
- 仅当 `maxGap2 >= 300`：`seg = dtTicks2.slice(gapIdx2)`；`pre = dtTicks2.slice(0,gapIdx2)`；`postStallSpanSec = seg[last].dt - seg[0].dt`；
  - `segBuys = seg.filter(side BUY)`；`postStallBuyBnb = +Σ(bnb||0).toFixed(4)`（0 时=0）；
  - `segBuyerSet = new Set(lower(wallet))`（仅 wallet truthy）；`postStallBuyerCount = segBuyerSet.size`；
  - 仅当 `segBuyerSet.size>0 && postStallBuyBnb>0`：
    - `preWallets = new Set(lower(wallet))`（pre 全行买卖都算）；`fresh = count(segBuyerSet not in preWallets)`；`postStallFreshBuyerPct = +((fresh/size)*100).toFixed(1)`；
    - `segBlockBuys`: 按 non-null block 分组的 `segBuys`；逐块：`blkBnb=Σ bnb||0` 更新 `maxBlkBnb`；块内按 `Number(bnb).toFixed(4)` 分桶（**仅 wallet 非 null/undefined 且 bnb>=0.001**）；每桶不同钱包数 `>=2` 时 `clusterBnb += Σ a bnb||0`；
    - `postStallEqualClusterPct = +((clusterBnb / postStallBuyBnb)*100).toFixed(1)`；`postStallMaxBlockBuyPct = +((maxBlkBnb / postStallBuyBnb)*100).toFixed(1)`（分母=已 toFixed(4) 的 `postStallBuyBnb`！）。
- 缺证据：无 ≥300s 间隙 → 六键全 null；有段但无买入 → `span` 算、`buyBnb=0, buyerCount=0`，其余 **3** 键（`postStallFreshBuyerPct`/`postStallEqualClusterPct`/`postStallMaxBlockBuyPct`）null。
- Node 实测（gap 350s，段内 3 买 0.2：wallet c2/c3/b1 各一）：`postStallSpanSec=3, postStallBuyBnb=0.6, postStallBuyerCount=3, postStallFreshBuyerPct=66.7, postStallEqualClusterPct=0, postStallMaxBlockBuyPct=33.3`。

#### 3.4.10 协同买入参考四键 + 创建者峰值 + 持仓分布（L1802-1919）

- 遍历 ticks（`side BUY`）：
  - `wl = t.wallet ? String(t.wallet).toLowerCase() : null`；`buyWallets.add(wl)`（仅 truthy）；`if (t.bnb !== null && t.bnb !== undefined)`: 档 `k = Number(t.bnb).toFixed(4)`（**无尘门**；`amtBuckets: Map<k, Set<lower wallet>>`，仅 wl truthy 时 add）；
  - `if (t.block === null || t.block === undefined) continue`；`buyBlocks` Map：`o = buyBlocks.get(block) || {n:0,bnb:0,firstDt:t.dt}`；`o.n++; o.bnb += t.bnb||0`；`set`。
- 若 `buyBlocks.size > 0`：选最大块 `for [block,o]: if (!maxBl || o.n > maxBl.n || (o.n===maxBl.n && o.bnb > maxBl.bnb)) { maxBl=o; maxKey=block }`（平手先到）；`maxBlockBuyCount=maxBl.n`；`maxBlockBuyPct = totalBuyBnb>0 ? +((maxBl.bnb/totalBuyBnb)*100).toFixed(1) : null`；`ordered = [...buyBlocks.keys()].sort((a,b)=>a-b)`；`idx = ordered.indexOf(maxKey)`；若 `idx>0`：`prev=buyBlocks.get(ordered[idx-1])`；若 maxBl.firstDt 与 prev.firstDt 都非 null/undefined → `maxBlockPreGapSec = Math.max(0, maxBl.firstDt - prev.firstDt)`（`idx===0` 保持 null）。
- 若 `buyWallets.size > 0`：`topN = max over amtBuckets.values() of set.size`；`sameAmountWalletPct = +((topN/buyWallets.size)*100).toFixed(1)`（**分母含 router 钱包**，因 buyWallets 来自原始 ticks；`topN` 可为 0 若所有 t.bnb 皆 null）。
- **创建者三域匹配与峰值**（L1875-1905）：
  - `creatorAddr = tokenMeta?.creatorAddress ? String(...).toLowerCase() : null`；`creatorWallet=null, creatorBuyBnb=0, creatorBuyN=0, creatorSellBnb=0, creatorSellN=0`；
  - 若 `creatorAddr`：遍历 ticks：
    - `w = t.wallet ? String(t.wallet).toLowerCase() : null`；`if (w !== creatorAddr && t.tr !== creatorAddr && t.se !== creatorAddr) continue`（行级 **wallet / trader / sender 任一域**命中即 creator 通道）；
    - `creatorWallet = creatorAddr`；BUY → `creatorBuyBnb += t.bnb||0; creatorBuyN++`；SELL → `creatorSellBnb += t.bnb||0; creatorSellN++`；
    - `if (t.tok === null || t.tok === undefined) { tokMissing = true; break; }`（**立即 break**：该行之后的 creator 买/卖也不计，因为统计已在 break 前更新该行；后续行不处理）；BUY → `sawBuy=true; net += t.tok`；SELL → `net -= t.tok`；`if (net > peak) peak = net`。
  - `if (!tokMissing && sawBuy && peak > 0 && totalSupply !== null) creatorPeakHoldSupplyPct = +((peak/totalSupply)*100).toFixed(2)`（否则 null）。
- `holdingsProfile` 见 §3.4.4（L1906-1919；在 creator 块后立即计算）。

#### 3.4.11 簇占在场流通 / 簇闭环（L1921-2023）

- `holdTokCircPctOf(memberSet)`：`if (!memberSet.size || posTokTotal <= 0) return null; m=Σ posNetTok.get(w)||0; return (m/posTokTotal)*100`（不 toFixed）→ `sameBlockHoldCircPct = holdTokCircPctOf(sbMembers)`；`equalBandHoldCircPct = holdTokCircPctOf(eqMembers)`。
- 簇闭环（L1960-2023）：仅 `bundleMembers.size > 0` 时：
  - `rtClusters`：
    - 遍历 `blockBuys`：`arr.length >= 3` → `{kind:'same_block', label:'块'+block, members: new Set(arr.map(t.wallet).filter(Boolean)), firstDt: arr[0].dt}`；
    - 遍历 `evenBuckets`：`ws = new Set(arr.map(t.wallet).filter(Boolean))`；`if (ws.size >= 3)` → `{kind:'equal', label: (k/10000).toFixed(4)+'×'+ws.size, members: ws, firstDt: arr[0].dt}`。
  - `memberSells`: 遍历 ticks，`side SELL && wallet && bundleMembers.has(wallet)` → 按 wallet 收集卖行（保持链序）。
  - 对每个簇 `c`：对每个成员 `w`：`fb = firstBuyBlockOf.get(w)`；`if (fb === null || fb === undefined) continue`；遍历 memberSells[w]：`if (s.block === null || s.block < fb) continue;` 收集到 `sellBlocks`（按 block，数组保持链序）；
  - `blocks = [...sellBlocks].filter(([,a]) => new Set(a.map(s=>s.wallet)).size >= 2).map(([block,a]) => ({block, dt:a[0].dt, n:a.length, sellBnb: Σ(s.bnb||0)})).sort((a,b)=>a.block-b.block)`；若 `blocks.length===0` continue；
  - `buyBnb = Σ_{w∈c.members} (buyOf.get(w)||0)`；`sellBnb = Σ blocks.sellBnb`；
  - `clusterRoundTrips.push({kind, label, wallets:c.members.size, firstDt, buyBnb:+buyBnb.toFixed(4), sellBnb:+sellBnb.toFixed(4), blocks: blocks.map(b=>({block,dt,n,sellBnb:+b.sellBnb.toFixed(4)}))})`；
  - 记账去重：`countedBlocks.add(b.block)`；`counted.set(s.i, s.bnb||0)`（tick.i 去重跨簇）。
  - 后处理：`clusterRoundTrips.sort((a,b)=>b.sellBnb-a.sellBnb)`（稳定）；`clusterRoundTrips.splice(5)`；`clusterRoundTripBlocks = countedBlocks.size`；`if (counted.size > 0) { rtBnb=Σ counted.values(); denomBuy=sumBuyOf(bundleMembers); clusterRoundTripPct = denomBuy>0 ? +((rtBnb/denomBuy)*100).toFixed(1) : null; clusterRoundTripSellPct = totalSellBnb>0 ? +((rtBnb/totalSellBnb)*100).toFixed(1) : null } else { clusterRoundTripPct = 0 }`（**`else` 只置 pct=0，`clusterRoundTripSellPct` 保持 null**）。
  - 若 `bundleMembers.size === 0`：`clusterRoundTripPct/SellPct` 保持 null、`clusterRoundTripBlocks=0`、`clusterRoundTrips=[]`。
  - ZERODAY 实测：`clusterRoundTripPct=93.2, clusterRoundTripSellPct=83.1, clusterRoundTripBlocks=8`。

#### 3.4.12 价格拱 / 阶段前提 / pump 数值锚 / 贴锚砸出（L2025-2158）

- **`priceArc`**（L2025-2032）：遍历 ticks，`if (t.outlier || t.priceBnb === null || t.priceBnb === undefined) continue`（**不要求 price>0**）；`first` 首次赋值；`if (ath === null || t.priceBnb > ath) { ath=t.priceBnb; athDt=t.dt }`；`last = t.priceBnb`；返回 `first !== null ? {first, ath, athDt, last} : null`（键序 first,ath,athDt,last）。Node 实测：首行 price=0、次行 2e-9 → `priceArc={"first":0,"ath":2e-9,"athDt":1,"last":2e-9}`。
- **`athVsLaunchPct`**（L2034-2055）：
  - `_minRelStage = min(t.priceBnb for ticks where !outlier && priceBnb > 0)`（无则 0）；
  - `_constStage = tokenMeta?.launchPriceBnb > 0 ? meta.launchPriceBnb : resolveLaunchPriceBnb(meta?.platform ?? null, null)`（quoteToken 恒传 null，现实现忽略）；
  - `_launchStage = _constStage !== null && _constStage > 0 ? floorLaunchPriceBnb(_constStage, _minRelStage) : null`；
  - `if (_launchStage !== null && _launchStage > 0 && ath !== null && ath > 0) athVsLaunchPct = +(((ath/_launchStage)-1)*100).toFixed(1)`；否则 null。
  - Node 实测：`priceArc` 例（首 0、次 2e-9；flap 常量≈5.546e-9；`_minRelStage=2e-9`→floor 2e-9）→ `athVsLaunchPct=0`；ZERODAY 实测 `athVsLaunchPct=230.8`。
- **pump 数值锚**（L2057-2101）：
  - `relPump = ticks.filter(!outlier && priceBnb !== null/undefined && dt !== null/undefined && priceBnb > 0).map(t=>({dt:t.dt, logP:Math.log(t.priceBnb)}))`；
  - 若 `relPump.length >= 4`（`PUMP_STABLE_MIN_POINTS`）：
    - O(n²) 枚举 `i` 与 `j≥i`：`x = relPump[j].dt - relPump[i].dt`，`y = logP`；累加 `n,sx,sy,sxx,syy,sxy`；`if (n < 3) continue`；`dx = n*sxx - sx*sx`；`dy = n*syy - sy*sy`；`if (dx<=0 || dy<=0) continue`；`r2 = ((n*sxy - sx*sy)**2) / (dx*dy)`；若 `r2 >= 0.95`：`span = relPump[j].dt - relPump[i].dt`；`if (best===null || span > best.span) best={points:n, span, r2, slope:(n*sxy-sx*sy)/dx}`（**平手保持先到**）；
    - 输出：`pumpStablePoints = best ? best.points : 0`；`pumpStableSpanSec = best ? best.span : 0`；`pumpStableR2 = best ? +best.r2.toFixed(3) : null`；`pumpStableSlopePctPerMin = best ? +(best.slope*60*100).toFixed(2) : null`；`logRise = relPump[last].logP - relPump[0].logP`；`pumpRisePerBuyBnb = +(logRise / Math.max(totalBuyBnb, 0.001)).toFixed(2)`；`pumpSellTickCountPct = +((sellN / ticks.length) * 100).toFixed(1)`（分母 ticks.length）。
  - 若 `relPump.length < 4` → 六键全 null。
  - Node 实测：线性 5 点（t=0..40 步 10s，价 `1e-9*exp(0.1*i)`）→ `points=5, span=40, r2=1, slope=60, risePerBuy=0.8, sellTickPct=0`。ZERODAY 实测：`points=3`（注：<4 点为什么有值？ZERODAY relPump≥4 且有 3 点子段 R²≥0.95：`pumpStablePoints=3, pumpStableSpanSec=13, pumpStableR2=0.983, pumpStableSlopePctPerMin=-35.54, pumpRisePerBuyBnb=-0.01, pumpSellTickCountPct=45.5`——**子段 `n` 最小 3，不是 4；`PUMP_STABLE_MIN_POINTS=4` 只限制总点数**）。
- **贴锚砸出（nearDump）**（L2103-2158）：
  - `_anchorDt`：从 ticks 末往前找第一个 `dt` 非 null/undefined 的行；`_anchorDt=null` 则全部保持 null；
  - `_blockAgg`: 遍历 ticks，跳过 `block === null/undefined`、跳过 `!t.wallet`；`_w = String(t.wallet).toLowerCase()`；`isRouterWallet(_w)` 跳过；按 block 聚合 `{block, lastDt:null, sellBnb:0, buyBnb:0, sellers:new Set()}`；BUY → `buyBnb += t.bnb||0`；SELL → `sellBnb += t.bnb||0; sellers.add(_w)`；`if (t.dt !== null && !== undefined && (lastDt===null || t.dt > lastDt)) lastDt=t.dt`（**dt 缺失行仍进金额/卖方但 lastDt 保持 null → 该块不达标**）。
  - 若 `_blockAgg.size`：`_bl = [...values].sort((a,b)=>a.block-b.block)`；`_suffix`（长度 len+1 全 0；倒序累加 `_suffix[i] = _suffix[i+1] + _bl[i].buyBnb`）；
  - 遍历 `i`：`b = _bl[i]`；`if (b.sellers.size < 4) continue`；`if (b.sellBnb < 0.5) continue`；`if (b.lastDt === null || _anchorDt - b.lastDt > 60) continue`；`_qualN++`；`_absorb = +_suffix[i+1].toFixed(4)`（**严格更大 block 的买入承接；同块买入只进观察键**）；`if (!_worst || _absorb < _worst.absorb) _worst = {...b, absorb:_absorb}`（严格 <，平手先到）。
  - 若 `_qualN > 0 && _worst`：`nearDumpQualBlocks=_qualN`；`nearDumpMinAbsorbBnb=_worst.absorb`；`nearDumpWorstSellers=_worst.sellers.size`；`nearDumpWorstSellBnb=+_worst.sellBnb.toFixed(4)`；`nearDumpWorstSecToAnchor=_anchorDt - _worst.lastDt`；`nearDumpWorstSameBlkBuyBnb=+_worst.buyBnb.toFixed(4)`。
  - Node 实测：4 卖方各卖 0.2 同块 10（lastDt=12），后续块 11 买 0.02 + 块 12 买 0.03 → `qual=1, minAbs=0.05, worstSellers=4, worstSell=0.8, sec=8, sameBlkBuy=0`（`absorb=0.05` 恰在 `_exemptDeniedReason` 的 `<0.05` 门外，实测 denied=null）。

#### 3.4.13 `countPumpDumps(prices, opts = {})`（L2293-2331）

- `minPct = Number.isFinite(opts.minPct) && opts.minPct > 0 ? opts.minPct : 5`；`sigmaMult = Number.isFinite(opts.sigmaMult) && opts.sigmaMult > 0 ? opts.sigmaMult : 1.5`。
- `if (!Array.isArray(prices) || prices.length < 3) return null`；
- `lr = []`；`for i=1..: a=prices[i-1], b=prices[i]; if (a>0 && b>0) lr.push(Math.log(b/a))`；`if (lr.length < 2) return null`；
- `mean = Σlr/lr.length`；`variance = Σ(v-mean)^2/lr.length`；`sigma = sqrt(variance)`；`theta = Math.max(minPct/100, sigmaMult*sigma)`；
- `if (!(theta > 0) || !Number.isFinite(theta)) return null`；
- `ext = prices[0]; trend = 0; pumps=0; dumps=0`；遍历 `i=1..`：
  - `trend===0`: `if (p >= ext*(1+theta)) trend=1; else if (p <= ext*(1-theta)) trend=-1`；
  - `trend===1`: `if (p > ext) ext=p; else if (p <= ext*(1-theta)) { pumps++; ext=p; trend=-1 }`；
  - else (`trend===-1`): `if (p < ext) ext=p; else if (p >= ext*(1+theta)) { dumps++; ext=p; trend=1 }`；
- 返回 `{pumps, dumps, total: pumps+dumps}`。
- **语义命名**：`pumps` 计数「上涨段确认后的回落反转」（trend=1 时跌破 theta）；`dumps` 计数「下跌段确认后的反弹反转」（trend=-1 时涨破 theta）。均需先有方向段。
- Node 实测：
  - `[100,105,100.5,101,100.2]` → `{pumps:0,dumps:0,total:0}`（sigma 大，theta 抬高）；
  - `[100,100,100,100,100,100,100,100,100,100,110,100,110,100]` → `{pumps:1,dumps:0,total:1}`（lr 非零 4 项 ±0.09531，sigma=0.0528686，theta=0.0793029，θ*sd 线 7.93% < 9.53%）；
  - `[100]`/`[100,101]` → null；`[100,100,100]` → `{0,0,0}`；opts `{minPct:2,sigmaMult:0.5}` 对 `[100,103,100.5,104,100.2]` → `{pumps:1,dumps:0,total:1}`。
  - ZERODAY 实测：`pumpDumpPumps=2, pumpDumpDumps=1`。

### 3.5 返回值键序（L2160-2280，182 键）

Rust 侧结构体序列化必须与 JS 同键名（camelCase）且**不得缺键**（全键显式 null）。完整键序（按源码返回对象顺序）：
`totalBuyBnb, totalSellBnb, buyN, sellN, walletCount, top1BuyPct, top2BuyPct, routerPct, routerBuyN, routerEntryBuyPct, unresolvedSenderTickCount, churn60sWalletCount, sameBlockClusters, equalClusters, sameBlockHoldPct, equalBandHoldPct, bundleBuyPct, washPairCount, washPairSellPct, washPairBuyPct, top1HoldSupplyPct, top1HoldCircPct, top2HoldSupplyPct, top1Top2HoldSupplyPct, top1Top2FirstBuyGapSec, posHolderCount, top1Top2HoldCircPct, top3HoldCircPct, holderHHI, holderHHIEntities, circSupplyPct, clusterHoldSupplyPct, t1PlusClusterSupplyPct, holdingsProfile, sameBlockHoldCircPct, equalBandHoldCircPct, clusterRoundTripPct, clusterRoundTripSellPct, clusterRoundTripBlocks, clusterRoundTrips, famousHoldPct, famousTop1Pct, famousFollowerPct, famousDominancePct, famousDominanceLevel, famousFollowerTop3Pct, famousGroupBuyPct, ticksPerMin, avgTradeBnb, maxGapSec, idlePct, spanSec, tickCount, buyMedianBnb, throughputBnbPerMin, maxDrawdownPct, pumpDumpPumps, pumpDumpDumps, nearSegTickN, nearSegTicksPerMin, nearSegBuyMedianBnb, nearSegBnbPerMin, nearSegMaxGapSec, nearSegBuyN, nearSegSellN, nearSegBuyBnb, nearSegSellBnb, nearTail10TickN, nearTail10BnbPerMin, nearPre20BnbPerMin, nearTail5TickN, nearTail5BuyN, nearTail5BuyBnb, nearTail10SellWallets, nearTail10BuyN, nearTail10BuyBnb, actWeightedThroughputBnbPerMin, nearPre10GapSec, nearPre10Wallets, burstWaveBuyBnb, burstWaveWallets, burstWaveStartVsLaunchPct, burstExitVsLaunchPct, burstLastGapSec, burstExitWaveFromDt, burstExitWaveEndDt, burstExitWaveBuyBnb, burstExitWaveWallets, burstSecSinceWaveEnd, burstWaveWalletNetBnb, burstWaveSellBackPct, burstWaveNetBnb, burstWaveWalletAvgBnb, burstWaveWalletMedianBnb, burstExitSegBuyBnb, burstExitSegSellBnb, burstExitSegSellPct, burstWaveSegBuyBnb, burstWaveSegSellBnb, burstWaveSegSellPct, burstSecSinceSegEnd, burstPreSegTicksPerMin, burstPreSegBnbPerMin, burstWaveBundleMaxWallets, burstWaveBundleAdjPairSum, nearDumpQualBlocks, nearDumpMinAbsorbBnb, nearDumpWorstSellers, nearDumpWorstSellBnb, nearDumpWorstSecToAnchor, nearDumpWorstSameBlkBuyBnb, spikePreGapSec, spikeClusterSplit, spikeClusterN, spikeClusterSpanSec, spikeClusterBuyBnb, spikeBuyBnb, spikeBuyN, spikeWallets, spikeFromDt, spikeToDt, spikePosPct, spikeBuyPctInBurst, spikePosNetBnb, spikeHoldPctAll, pumpStablePoints, pumpStableSpanSec, pumpStableR2, pumpStableSlopePctPerMin, pumpRisePerBuyBnb, pumpSellTickCountPct, noBuySellPct, noBuySellBnb, noBuySellWallets, noBuySellVolumePct, insiderSellPct, insiderSellBuyPct, insiderSellWallets, noBuySellWalletsExCreator, noBuySellBnbExCreator, noBuySellVolumePctExCreator, buyerWalletCount, anchorBuySellRatio, exactEqualBlockBuyPct, exactEqualBlockClusterCount, exactEqualBlockMaxWallets, exactEqualBlockClusters, pulseBlockCount, pulseBlockBuyPct, pulseMaxGapBlocks, pulseGapBlocks, pulseBlockClusters, postStallSpanSec, postStallBuyBnb, postStallBuyerCount, postStallFreshBuyerPct, postStallEqualClusterPct, postStallMaxBlockBuyPct, stallRestartExitSide, stallRestartExitBnb, stallRestartExitToAnchorSec, stallRestartWaveRows, stallRestartEarlyWallets, stallRestartVolPreBnb, stallRestartHolders, stallRestartBuyers, stallRestartRetention, maxBlockBuyCount, maxBlockBuyPct, maxBlockPreGapSec, sameAmountWalletPct, creatorPeakHoldSupplyPct, creatorWallet, creatorBuyBnb, creatorBuyN, creatorSellBnb, creatorSellN, activityLevel, activityCv, activityUneven, priceArc, athVsLaunchPct`。

### 3.6 合成/事故现场基准（Node 实测）

- ZERODAY 66-tick（`scripts/cheat-detection/fixtures/zeroday-66.json`）实测摘要：`buyN=36, sellN=30, totalBuyBnb=7.6439, totalSellBnb=7.1103, walletCount=27, top1BuyPct=7.45, top2BuyPct=14.89, routerPct=83.54, routerBuyN=28, routerEntryBuyPct=77.8, churn60sWalletCount=20, unresolvedSenderTickCount=0, spanSec=235, tickCount=66, ticksPerMin=16.85, avgTradeBnb=0.2235, buyMedianBnb=0.2475, throughputBnbPerMin=3.77, maxDrawdownPct=67.4, idlePct=54, maxGapSec=77, activityLevel="mid", activityCv=1.06, activityUneven=true, actWeightedThroughputBnbPerMin=0.55, sameBlockHoldPct=20.869162038639065, equalBandHoldPct=28.14055017434586, bundleBuyPct=82.9, noBuySellPct=5.8, noBuySellBnb=0.41462413852970975, noBuySellWallets=2, noBuySellVolumePct=2.8, insiderSellPct=5.8, insiderSellBuyPct=5.4, insiderSellWallets=2, noBuySellWalletsExCreator=2, noBuySellVolumePctExCreator=2.8, buyerWalletCount=25, anchorBuySellRatio=1.08, exactEqualBlockBuyPct=24.2, exactEqualBlockClusterCount=4, exactEqualBlockMaxWallets=2, pulseBlockCount=7, pulseBlockBuyPct=61.5, pulseMaxGapBlocks=136, maxBlockBuyCount=3, maxBlockBuyPct=13, maxBlockPreGapSec=1, sameAmountWalletPct=16, creatorWallet="0x8eda8b7b24130a1d4f2b8ab2cfdec41fd2e5482c", creatorBuyBnb=0.5, creatorBuyN=1, creatorSellBnb=0, creatorSellN=0, posHolderCount=0, priceArc={first:6.467e-9..., ath:1.835e-8, athDt:70, last:5.980e-9}`（精确位见 fixture 录制）。
- 乱序输入（`shuffled`）→ `JSON.stringify(derived)` 与顺序输入逐字相同（`_test_cheat_detection_lib` B 段）；`tick.i` 连续 0..len-1。
- 合成单 tick 基准见 §3.4.1，完整 182 键 JSON 已可由 Node 探针输出（录制到 fixture）。

---

## 4. state-builder `cheat-state-builder.js` → `cheat_state_builder`

> 现役定位：Jev v1 链路与离线回归 runner/存档展示使用；**v2 因子代门不调用 `buildCheatState`**（`judgeCheatFactor` 不消费 snapshot、`CheatCheckService._factorGate` 零拉数零 state）。仍完整迁移（回滚基线 + `scripts/cheat-detection/run.mjs` + 存档）。

### 4.1 常量与格式化（L18-54）

- `MAX_STATE_CHARS = 20000`；`TICK_SHOW_MAX = 300`；`TICK_HEAD_KEEP = 200`；`WALLET_SHOW_MAX = 40`。
- `fmtBnb(x)`：`x === null || undefined ? '?' : (x >= 0.01 ? x.toFixed(3) : x.toFixed(4))`。
  - Node 实测：`0.1 → "0.100"`、`0.01 → "0.010"`、`0.009999 → "0.0100"`、`0.0001 → "0.0001"`、`null → "?"`。
- `fmtBnbFine(x)`：`null/undefined ? '?' : (x >= 0.0001 ? x.toFixed(4) : x.toExponential(1))`；实测 `0.00009999 → "1.0e-4"`。
- `fmtPrice(p)`：`null/undefined ? '?' : p.toExponential(2)`；实测 `2e-9 → "2.00e-9"`、`1e-9 → "1.00e-9"`；ZERODAY `6.467e-9 → "6.47e-9"`。
- `shortWallet(w)`：`!w → 'UNKNOWN'`；否则 `String(w).slice(0,6) + '…' + String(w).slice(-4)`（注意过短字符串会重叠，Node 实测 `'0x123' → '0x123…x123'`：`slice(0,6)='0x123'`、`slice(-4)='x123'`）。
- `fmtDt(dt)`：`null/undefined ? '?' : 't+' + dt + 's'`（模板串数字用 `Number::toString`，`0` → `"0"`）。

### 4.2 `buildCheatState(snapshot)`（L61-408）

返回 `{state, promptChars: state.length, truncated: {ticks, wallets, hardCap}}`。分区顺序固定（`parts.join('\n\n')`）：`[TOKEN]` → `[ANCHOR]` → `[PRECOMPUTED]（代码端已算事实，直接采信）` → `[TICKS]（链上真序 (block, log_index)；tx=交易哈希前 8 位——相同 tx= 的行=同一笔链上交易拆出的多个事件）` → `[WALLETS]（按买入额降序；已剔除聚合路由伪钱包）` → `[判定指引]`。

- **[TOKEN]**（L67-82）：
  - `address=${meta.address||'?'} symbol=${meta.symbol||'?'} name=${meta.name||'?'} platform=${meta.platform||'?'}`；
  - 若 `meta.quoteToken` 真值：附一行 `quote_token=${meta.quoteToken}（非 BNB 计价盘：下列 bnb 金额已在写入时换算为 BNB 域，读侧照抄；换算失败的链上交易整行不入表=本窗口可能缺行）`；
  - `created=${meta.createdAt||'?'} creator=${meta.creatorAddress ? shortWallet(meta.creatorAddress) : 'unknown'}${meta.createTxHash ? ' createTx=' + String(meta.createTxHash).replace(/^0x/,'').slice(0,8) : ''}`；
  - 若 `snapshot.dtBase === 'first_tick'`：附 `⚠ token 创建时间缺失：t+Ns 基准退化为首 tick 时刻（非创建时刻）`；
  - 固定聚合路由机制说明行（原文见源码 L80，含 `w=UNRESOLVED*` 说明）。
- **[ANCHOR]**（L84-85）：`本材料 = 截至第 ${snapshot.anchor.tickCount} 笔 tick 的 as-of 切片${snapshot.capped ? '（token 历史超拉数帽：窗口=最早一段+最近一段，中段未含——统计仅基于窗口内行）' : ''}。判定对象=截至此锚的盘面状态，不是 token 终身属性。`
- **[PRECOMPUTED]** 行（按代码顺序，条件渲染；未列出则不渲染整行）：
  1. 总买入/总卖出（恒）：`总买入 ${fmtBnb(d.totalBuyBnb)} BNB / ${d.buyN} 笔；总卖出 ${fmtBnb(d.totalSellBnb)} BNB / ${d.sellN} 笔`；
  2. `独立钱包数（已剔除聚合路由伪钱包）: ${d.walletCount}`（恒）；
  3. `top1BuyPct !== null` → `买入 top1 钱包占比 ${toFixed(1)}%` +（`top2BuyPct!==null ? ' / top2 合计 '+toFixed(1)+'%' : ''`）+ 固定括注；否则 `买入 top1 钱包占比: 无可归因买入`；
  4. `washPairCount !== null/undefined` → 同块对敲行（写 `washPairCount`、`washPairSellPct===null?'—':toFixed(1)+'%'`、`washPairBuyPct` 同）；
  5. `noBuySellPct !== null/undefined` → 零买入纯卖方行（`noBuySellWallets`、`fmtBnb(noBuySellBnb)`、`noBuySellPct.toFixed(1)`、`noBuySellVolumePct.toFixed(1)`）；
  6. `sameAmountWalletPct !== null/undefined` → 同档金额参考行；
  7. `exactEqualBlockBuyPct !== null/undefined` → 精确等额同块购买行（`exactEqualBlockClusterCount`、`toFixed(1)`；前 3 簇 `t+${firstDt}s 块${block} 内 ${wallets} 钱包各买 ${amt.toFixed(4)}`，>3 附 `另有 N 簇`）；
  8. `postStallSpanSec !== null/undefined` → 断流重启段行；
  9. `burstLastGapSec !== null/undefined` → 停滞突发波事实行，三分支：`burstExitWaveBuyBnb > 0`（完整波行，含可选 `burstWaveNetBnb`/`burstWaveWalletNetBnb`+`burstWaveSellBackPct`/`burstSecSinceWaveEnd`）／`=== 0`（零买入波行，可选 `burstWaveNetBnb < 0` 出货提示）／否则（出口行孤笔行）；出口价注记：`burstExitVsLaunchPct == null ? '（出口价位置锚缺失）' : '，出口价 ' + (>=0?'+':'') + value + '% vs 发行价地板'`；
  10. `pumpStablePoints !== null/undefined` → pump 数值锚行（`pumpStableR2===null?'—':value`、`pumpStableSlopePctPerMin===null?'—':value+'%/分'`）；
  11. 单一钱包持仓集中度（三分支：双锚齐备／仅 circ／无正净持仓）；
  12. `holdingsProfile` 数组非空 → `持仓分布:` 前三行（`shortWallet`、supplyPct/circPct `toFixed(1)`、`netTok/1e6 toFixed(2) "M"`、买/卖 `fmtBnb`、`首买@fmtDt`、`（块 N）`、`首卖距首买 N 秒`）+ `前两大合计占总供应量`（可选 `首买相差 N 秒`）+ `前两大合计占在场流通`（可选 `前三`）+ 创建者不在前三时的曾持峰值句 + 持有者尾巴；
  13. `sameBlockHoldCircPct` 或 `equalBandHoldCircPct` 非 null → 捆绑簇持仓集中度行；
  14. `clusterRoundTripBlocks > 0` → 簇买→同块卖回闭环行（前 3 簇、每簇前三块、`toFixed(3)`）；
  15. 活跃度数值行（**恒**）：窗口时长/笔数/每分钟/笔均/最大间隔/无交易期占比/买卖笔额/买盘中位/金额吞吐/最大回撤/时间衰减加权/段前静默/段前独立钱包；`sellN===0` 附 `——全窗零卖出`；
  16. `nearSegTickN !== null/undefined` → 临近买点段（最后 30 秒）行；
  17. `nearTail10TickN !== null/undefined` → 临近尾窗行；
  18. `unresolvedSenderTickCount > 0` → `⚠ sender 未解析行 N/总行` 行；
  19. `快进快出钱包（首买→首卖 <60s）: ${d.churn60sWalletCount} 个`（恒）；
  20. `priceArc` 真值 → 价格拱行（drawdown：`ath>0 ? ((last/ath-1)*100).toFixed(1) : '?'`，附 `%`）否则 `价格拱: 无可靠价行`；
  21. `outlierN = ticks.filter(t=>t.outlier).length`；>0 → outlier 行；
  - 注意：famous 行、同块/等额簇行、代码活跃度档位行、routerPct 行、sbw 簇渲染等已按设计撤除，**state 不得出现**（测试断言锁）。
- **[TICKS]**（L351-369）：
  - 展示集：`ticks.length > 300` → `ticks.slice(0,200).concat(ticks.slice(ticks.length-100))`，`truncated.ticks=true`，首行声明 `（共 N 笔，超展示帽：保留最早 200 笔 + 最近 100 笔，中段省略——[PRECOMPUTED] 统计仍基于全窗口）`。
  - 逐行：`${fmtDt(t.dt)} ${t.side} ${fmtBnb(t.bnb)} @${fmtPrice(t.priceBnb)} ${w}${t.block !== null ? ' blk='+t.block : ''}${t.txHash ? ' tx='+String(t.txHash).replace(/^0x/,'').slice(0,8) : ''}${flags ? ' '+flags : ''}`；
    - `w = t.senderMissing && isRouterWallet(t.wallet) ? 'w=UNRESOLVED*' : 'w='+shortWallet(t.wallet)`；
    - flags：`[OUTLIER]`（`t.outlier`）与 `[CREATOR]`（`t.wallet && meta.creatorAddress && String(t.wallet).toLowerCase() === String(meta.creatorAddress).toLowerCase()`）以 `''` 过滤后再 `join('')`（若两标同时则拼接无空格，如 `[OUTLIER][CREATOR]`）。
- **[WALLETS]**（L371-386）：`wallets.length > 40` → 取前 40、`truncated.wallets=true`、首行 `（共 N 个钱包，按买入额保留 top 40）`；每行 `${shortWallet(e.w)} 买 ${fmtBnb(e.buyBnb)}×${e.buyN} 卖 ${fmtBnb(e.sellBnb)}×${e.sellN} 首买@${fmtDt(e.firstBuyDt)} 首卖@${fmtDt(e.firstSellDt)} 末动@${fmtDt(e.lastActDt)}${e.isCreator ? ' [CREATOR]' : ''}`。
- **[判定指引]**（L388-400）：固定 5 行文本（逐字见源码；包含「分仓伪装」「同块带/等额带在健康票上也常见」「强庄≠作弊」等）。
- **硬帽**（L402-406）：`state = parts.join('\n\n')`；若 `state.length > 20000` → `truncated.hardCap=true`；`state = '⚠（材料超 20000 字符预算，尾部被硬截断——[PRECOMPUTED] 事实段完整可信）\n' + state.slice(0, 20000)`（总长可为 20048，Node 实测；`promptChars=state.length`）。
- Node 实测：ZERODAY state `promptChars=8942`，六段齐全，无 quote 注记（BNB 盘）；含 `t+0s BUY 0.500 @6.47e-9 w=0x8eda…482c blk=130554073 [CREATOR]`、`快进快出钱包（首买→首卖 <60s）: 20 个`、`无交易期占比 54%`、`临近买点段 ... 买盘中位 ? BNB`（buy 数 0 时 median=null 展示 `?`）；400 tick 截断实测 `tick lines=300, truncated={"ticks":true,"wallets":false,"hardCap":false}, promptChars=17725`；50 wallets 截断实测 40 行；单 tick 最小 state 1952 chars（Name 长度 30000 时 hardCap 20048）。

---

## 5. result-mapper `cheat-result-mapper.js` → `cheat_result_mapper`

### 5.1 常量与 id 域（L33-70）

- `PHENOMENON_IDS = ['equal_amount_split','coordinated_sell_back','sell_dispersion']`（3；`creator_front_run` D3.74 退役出清单——输入答案即使在场也被忽略，Node 实测 `phenomena` 只有 3 键）。
- `EXT_PHENOMENON_IDS = ['stall_burst_wave','amount_tiering','same_block_buy_wave','insider_supply_sell','slow_grind_pump','wash_pair']`（6；`holdings_balance`/`burst_spike_concentration`/`strong_backer_pressure` 已退役出清单）。
- `LEVEL_ORDER = {none:0, weak:1, moderate:2, strong:3}`；`ACTIVITY_LEVELS=['low','mid','high','ultra']`；`BUNDLED_LEVELS=['low','mid','high']`；`STALL_BURST_LEVELS=['none','burst']`；`STALL_BURST_LEGACY_LEVELS=['weak','moderate','strong','burst_suspect','burst_cheat','burst_normal']`。

### 5.2 读取函数（L73-156）

- `_phenomenon(answers, id)`（L73-87）：
  - `a = answers && answers[id]`；`if (!a || !a.probabilities) throw new Error(\`现象题 ${id} 答案缺失或无概率分布: ${JSON.stringify(a).slice(0,120)}\`)`；
    - ⚠ **JS 实际行为分三态（Node 实测）**：
      1. `answers = null` 或 `answers = {equal_amount_split: null}`（`a === null`）→ `JSON.stringify(null)="null"` → **设计 Error**「`现象题 equal_amount_split 答案缺失或无概率分布: null`」；
      2. `answers = {}` 或该 id 键缺席（`a === undefined`）→ `JSON.stringify(undefined)` 返回 `undefined`，随后 `.slice` 抛 `TypeError: Cannot read properties of undefined (reading 'slice')`；
      3. `a.probabilities = {}`（空对象，truthy）→ 进入 argmax 后 `best=null` → `best.bucket` 抛 `TypeError: Cannot read properties of null (reading 'bucket')`。
      Rust 按三态分别锁 `$jsThrow`（类型+精确文案）。
  - argmax：遍历 `Object.entries(a.probabilities)` 插入序：`if (best === null || p > best.prob) best = {bucket, prob:p}`（**严格 >**，平手取先插入桶；Node 实测 `{none:.4, weak:.4}` → `none`）。
  - 空 probabilities → `best=null` → `best.bucket` 抛 `TypeError: Cannot read properties of null (reading 'bucket')`（Node 实测）。
  - `level = LEVEL_ORDER[best.bucket]`；`if (level === undefined) throw new Error(\`现象题 ${id} 未知桶名 '${best.bucket}'（题集/映射漂移——PHENOMENON_LEVELS 须同步）\`)`；返回 `{bucket, prob, level}`。
- `_anchorPct(anchors, key)`（L90-93）：`typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null`。
- `_anchorNum(anchors, key)`（L97-100）：`typeof v === 'number' && Number.isFinite(v) ? v : null`（允许负数；Node 实测 `pumpDumpPumps:-2` 保留，`NaN/Infinity` → null）。
- `_activityLevel(answers)`（L107-118）：无答案/无 probabilities → `null`（容缺，Node 实测 `readActivityLevel({}) → null`）；argmax 同（严格 >）；**但 `probabilities:{}` 时 `best=null` → `best.bucket` 抛 `TypeError: Cannot read properties of null (reading 'bucket')`（Node 实测，须登记）**；`!ACTIVITY_LEVELS.includes(best.bucket)` → throw 精确文案 `活跃度题 activity_level 未知桶名 '${bucket}'（题集/映射漂移——ACTIVITY_LEVELS 须同步）`；返回 `{bucket, prob}`。
- `_bundledDominance(answers)`（L125-127）：**恒 `null`**（D3.74 退役；旧档答案忽略）。
- `_stallBurst(answers)`（L144-156）：无答案/无 probabilities → null（`readStallBurst({}) → null`）；argmax 同；**但 `probabilities:{}` 时抛 `TypeError: Cannot read properties of null (reading 'bucket')`（Node 实测，须登记）**；若 best.bucket ∈ `STALL_BURST_LEGACY_LEVELS` → `null`（旧档断代，Node 实测 `strong`/`burst_suspect` → null）；若不在 `STALL_BURST_LEVELS` → throw `停滞突发波题 stall_burst_wave 未知桶名 '${bucket}'（题集/映射漂移——STALL_BURST_LEVELS 须同步）`；返回 `{bucket, prob}`。

### 5.3 `buildObservation(answers, anchors = null)`（L171-360）

- `phenomena`：对 3 个 `PHENOMENON_IDS` 逐个 `_phenomenon`（任一缺失/未知桶 throw），输出 `{id: bucket}`。
- `extLevels`：对 6 个 `EXT_PHENOMENON_IDS`：
  - 若 `!a || !a.probabilities` → `extPh[id] = null`（容缺，不 throw）；
  - `stall_burst_wave` → `v = _stallBurst(answers); extPh[id] = v ? v.bucket : null`；
  - 其它 → `extPh[id] = _phenomenon(answers, id).bucket`（在场未知桶 throw）。
- `activityLevel = _activityLevel(answers)`；`bundledDominance = _bundledDominance(answers)`（恒 null）。
- `anchors`: 固定 **90 键**（Node `Object.keys(obs.anchors).length === 90`），逐键用 `_anchorPct` 或 `_anchorNum`（下表；键序固定按源码 L198-358）：
  - `_anchorPct`：`sameBlockHoldPct, equalBandHoldPct, bundleBuyPct, washPairCount, washPairSellPct, washPairBuyPct, top1HoldSupplyPct, top1HoldCircPct, top2HoldSupplyPct, top1Top2HoldSupplyPct, top1Top2FirstBuyGapSec, top1Top2HoldCircPct, top3HoldCircPct, clusterHoldSupplyPct, t1PlusClusterSupplyPct, burstMaxGapSec, burstWaveBuyBnb, burstWaveWallets, burstWaveStartVsLaunchPct, burstExitVsLaunchPct, burstLastGapSec, burstExitWaveFromDt, burstExitWaveEndDt, burstExitWaveBuyBnb, burstExitWaveWallets, burstSecSinceWaveEnd, burstWaveSellBackPct, burstWaveWalletAvgBnb, burstWaveWalletMedianBnb, noBuySellPct, noBuySellVolumePct, insiderSellPct, insiderSellBuyPct, insiderSellWallets, noBuySellWalletsExCreator, noBuySellVolumePctExCreator, maxBlockBuyCount, maxBlockBuyPct, maxBlockPreGapSec, sameAmountWalletPct, creatorPeakHoldSupplyPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount, clusterRoundTripPct, clusterRoundTripSellPct, clusterRoundTripBlocks, spikeBuyPctInBurst, spikeHoldPctAll, anchorBuySellRatio, exactEqualBlockBuyPct, exactEqualBlockClusterCount, exactEqualBlockMaxWallets, pulseBlockCount, pulseBlockBuyPct, pulseMaxGapBlocks, routerEntryBuyPct, pumpStablePoints, pumpStableSpanSec, pumpStableR2, pumpSellTickCountPct, postStallSpanSec, postStallBuyerCount, postStallFreshBuyerPct, postStallEqualClusterPct, postStallMaxBlockBuyPct, nearDumpQualBlocks, nearDumpMinAbsorbBnb, nearDumpWorstSellers, nearDumpWorstSellBnb, nearDumpWorstSecToAnchor, nearDumpWorstSameBlkBuyBnb, burstExitSegSellPct, burstWaveSegSellPct, burstWaveBundleMaxWallets, burstWaveBundleAdjPairSum`；
  - `_anchorNum`：`pumpDumpPumps, pumpDumpDumps, posHolderCount, burstWaveWalletNetBnb, burstWaveNetBnb, pumpStableSlopePctPerMin, pumpRisePerBuyBnb, postStallBuyBnb, burstExitSegBuyBnb, burstExitSegSellBnb, burstWaveSegBuyBnb, burstWaveSegSellBnb, burstPreSegBnbPerMin, burstPreSegTicksPerMin`。
  - 键总 90；**源码尾段顺序（L347-357）**：`burstExitSegSellPct → burstWaveSegSellPct → burstPreSegBnbPerMin → burstPreSegTicksPerMin → burstWaveBundleMaxWallets → burstWaveBundleAdjPairSum`（`burstPreSeg*` 位于 `burstWaveSegSellPct` 之后、`burstWaveBundle*` 之前；整段键序以 `Object.keys` 录制为准）。
- 输出顶层键：`phenomena, extLevels, activityLevel, bundledDominance, anchors`（**无 verdict/cheatProb/patternType/ruleAudit**；Node 实测）。
- 导出（L362-376）：`buildObservation`, `PHENOMENON_IDS`, `EXT_PHENOMENON_IDS`, `LEVEL_ORDER`, `ACTIVITY_LEVELS`, `BUNDLED_LEVELS`, `STALL_BURST_LEVELS`, `readActivityLevel: _activityLevel`, `readStallBurst: _stallBurst`, `readPhenomenon: _phenomenon`。

---

## 6. 分级 `cheat-grade.js` → `cheat_grade`

### 6.1 版本与常量（L318-336，L503-568）

- `CHEAT_GRADE_RULES_VERSION = 'G24'`；`CHEAT_RULESET_IDS = ['g23','g23NoSlowGrind','g23NoE']`（数组顺序锁）。
- `CHEAT_LEVEL_SCORES` 完整值见 `richer-core/fa-shared-constants.md` §6（`grade {healthy:0,unhealthy:1,cheat:2}` / `level {none:0,weak:1,moderate:2,strong:3}` / `sbw {none:0,burst:1}` / `activity {low:0,mid:1,high:2,ultra:3}` / `dominance {low:0,mid:1,high:2}`；**无 abnormal 键**）。本模块引用 core 同一常量，不复制。
- `scoreLevel(map, value)`（L339-342）：`value == null → null`（null/undefined）；`Object.prototype.hasOwnProperty.call(map, value) ? map[value] : null`（未知值/非字符串键→null）。
- `MAIN_IDS`（L528-533）：`['equal_amount_split','coordinated_sell_back','sell_dispersion', ...EXT_PHENOMENON_IDS.filter(id => id !== 'stall_burst_wave')]` → 实际 8 项：`equal_amount_split, coordinated_sell_back, sell_dispersion, amount_tiering, same_block_buy_wave, insider_supply_sell, slow_grind_pump, wash_pair`（Node/测试锁）。
- `STRONGBACKER_RULE_VERSION = 'SB1'`；`STRONGBACKER_RULE = {burstWaveBuyBnbMin:2.2, top2HoldSupplyPctMin:4.5, sameAmountWalletPctMax:15}`。

### 6.2 `levelsFromObservation(observation, extras = {})`（L354-499）

- `obs = observation || {}`；`ph = obs.phenomena || {}`；`ex = obs.extLevels || {}`；`fx = extras || {}`（当前未使用）。
- `act = obs.activityLevel && obs.activityLevel.bucket ? obs.activityLevel.bucket : null`（空串/0/null → null）；`dom` 读取但当前 levels 未输出 `bundledDominance` 键（L360 读取后无使用）。
- `levels`（10 键，顺序固定 L362-379）：`equalAmountSplit`（level map, ph.equal_amount_split）、`coordinatedSellBack`（ph.coordinated_sell_back）、`sellDispersion`（ph.sell_dispersion）、`stallBurstWave`（sbw map, ex.stall_burst_wave）、`amountTiering`（ex.amount_tiering）、`sameBlockBuyWave`（ex.same_block_buy_wave）、`insiderSupplySell`（ex.insider_supply_sell）、`slowGrindPump`（ex.slow_grind_pump）、`washPair`（ex.wash_pair）、`activityLevel`（activity map, act）。**无 creatorFrontRun / holdingsBalance / burstSpikeConcentration / abnormalBehavior / bundledDominance 键**（Node 实测 10 键）。
- `buckets`（10 键，顺序 L380-391）：对应字符串原值 `ph.x ?? null` / `ex.x ?? null` / `activityLevel: act`（保留非字符串原值若直接传入；见边界）。
- `anchors`（**57 键**白名单，L393-497；顺序固定）：`sameBlockHoldPct, equalBandHoldPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount, washPairCount, washPairSellPct, washPairBuyPct, top1HoldSupplyPct, top1HoldCircPct, top2HoldSupplyPct, top1Top2HoldSupplyPct, top1Top2FirstBuyGapSec, clusterHoldSupplyPct, t1PlusClusterSupplyPct, burstMaxGapSec, burstWaveBuyBnb, burstWaveWallets, burstWaveStartVsLaunchPct, burstExitVsLaunchPct, burstWaveWalletNetBnb, burstWaveNetBnb, nearDumpQualBlocks, nearDumpMinAbsorbBnb, nearDumpWorstSellers, nearDumpWorstSellBnb, nearDumpWorstSecToAnchor, nearDumpWorstSameBlkBuyBnb, burstExitSegBuyBnb, burstExitSegSellBnb, burstExitSegSellPct, burstWaveSegBuyBnb, burstWaveSegSellBnb, burstWaveSegSellPct, burstWaveBundleMaxWallets, burstWaveBundleAdjPairSum, noBuySellPct, noBuySellVolumePct, insiderSellPct, insiderSellBuyPct, insiderSellWallets, noBuySellWalletsExCreator, noBuySellVolumePctExCreator, spikeBuyPctInBurst, spikeHoldPctAll, anchorBuySellRatio, exactEqualBlockBuyPct, exactEqualBlockClusterCount, exactEqualBlockMaxWallets, pulseBlockCount, pulseBlockBuyPct, pulseMaxGapBlocks, maxBlockBuyCount, maxBlockBuyPct, maxBlockPreGapSec, sameAmountWalletPct, creatorPeakHoldSupplyPct`。
  - 全部用 `_pct(an.k)`（`typeof v==='number' && Number.isFinite(v) && v>=0 ? v : null`）**除** `burstWaveWalletNetBnb` / `burstWaveNetBnb`：`=== null || === undefined ? null : Number(v)`（保留负值；直接传 NaN 时 Number(NaN)=NaN 会保留，但 `buildObservation` 经 `_anchorNum` 已置 null）。
  - `burstWaveWalletNetBnb` **在** 57 键内（`Number(v)` 保留负值，Node 实测 -0.5 保留；其余 `_pct` 键负值/NaN→null）。
  - **90→57 丢键全表（33 键，Node 实测；`levels.anchors` 中这些键是“键缺席”`'k' in anchors === false`，不是显式 null）**：
    | 类 | 丢键（33） |
    |---|---|
    | 单键 | `bundleBuyPct, pumpDumpPumps, pumpDumpDumps, posHolderCount, top1Top2HoldCircPct, top3HoldCircPct, routerEntryBuyPct, pumpStablePoints, pumpStableSpanSec, pumpStableR2, pumpStableSlopePctPerMin, pumpRisePerBuyBnb, pumpSellTickCountPct` |
    | burst 单段族（9） | `burstLastGapSec, burstExitWaveFromDt, burstExitWaveEndDt, burstExitWaveBuyBnb, burstExitWaveWallets, burstSecSinceWaveEnd, burstWaveSellBackPct, burstWaveWalletAvgBnb, burstWaveWalletMedianBnb` |
    | burst 段前（2） | `burstPreSegBnbPerMin, burstPreSegTicksPerMin` |
    | clusterRoundTrip（3） | `clusterRoundTripPct, clusterRoundTripSellPct, clusterRoundTripBlocks` |
    | postStall（6） | `postStallSpanSec, postStallBuyBnb, postStallBuyerCount, postStallFreshBuyerPct, postStallEqualClusterPct, postStallMaxBlockBuyPct` |
    - 补：前面单键 13 + burst 单段 9 + 段前 2 + cluster 3 + postStall 6 = **33**。其中 **CD410 `sell_driven_activity` 依赖 `burstPreSegBnbPerMin/TicksPerMin` → 经 service 路径（只带 57 键 anchors）不可达**；`_cheatBurstForBp`（BP67）读的 8 个 additive 字段经 service 恒 undefined/null（除 `burstWaveWalletNetBnb` 在 57 内保留）；`top1Top2HoldCircPct/top3HoldCircPct` 与 `posHolderCount` 同缺（当前被 `posHolderCount` 早退掩盖）。**Rust 按 JS 逐位复刻 57 键白名单，不得把 `burstPreSeg*`/其它丢键加回**（否则与 JS 对拍全面分叉）。
- 返回 `{levels, buckets, anchors}`。

### 6.3 `gradeObservation(observation, extras = {})`（L587-746）

规则集：
- `ruleset = ex.ruleset === undefined || ex.ruleset === 'g23' ? 'g23' : ex.ruleset`；
- `if (!CHEAT_RULESET_IDS.includes(ruleset)) throw new Error(\`[cheat-grade] 未知规则集 ${JSON.stringify(ex.ruleset)}（可用：g23/g23NoSlowGrind/g23NoE）\`)`（Node 实测 `ruleset:'nope'` → `[cheat-grade] 未知规则集 "nope"（可用：g23/g23NoSlowGrind/g23NoE）`；`ruleset:null` → `... 未知规则集 null ...`）。
- `noSlowGrind = ruleset==='g23NoSlowGrind'`；`noE = ruleset==='g23NoE'`。
- 输入归一：`obs = observation || {}`；`ex = extras || {}`；`ph = obs.phenomena||{}`；`ext = obs.extLevels||{}`；`lv` 将 `PHEN_IDS`（ph）与 `EXT_PHENOMENON_IDS`（ext）按 `?? null` 填入；`sbw = ext.stall_burst_wave ?? null`。
- `strongHit = MAIN_IDS.filter(k => lv[k]==='strong' && !(noSlowGrind && k==='slow_grind_pump'))`；`modAll = MAIN_IDS.filter(k => lv[k]==='moderate').length`。
- `act = obs.activityLevel && typeof obs.activityLevel.bucket === 'string' ? obs.activityLevel.bucket : null`；`anchors = obs.anchors || {}`；`noBuySell = _pct(anchors.noBuySellPct)`；`retailEntry = _pct(anchors.routerEntryBuyPct)`。
- 通道（按代码 push 顺序；全留痕；最终 grade 取最重：任一 cheat → cheat，否则任一 unhealthy → unhealthy，否则 healthy）：
  1. **A（八主判 strong）**：若 `strongHit.length > 0`：
     - `lonePumpBurst = strongHit.length === 1 && strongHit[0] === 'slow_grind_pump' && sbw === 'burst' && modAll < 3`；
     - 真 → push `{level:'unhealthy', code:'A_downgrade_single_pump_burst'}`；假 → push `{level:'cheat', code:\`A_strong:${strongHit.join('+')}\`}`（多 strong 用 `+` 连接，顺序按 MAIN_IDS）。
     - 注：`insider_supply_sell === 'strong'` 在 MAIN_IDS 内 → 单独 strong 直接 A cheat（Node 实测 `insider strong + noBuySell24.9` → `cheat A_strong:insider_supply_sell`，即便 L 线 25 未达）。
  2. **E（活跃度低）**：`if (act === 'low' && sbw !== 'burst' && !noSlowGrind && !noE)`：
     - `_stageCold = ex.enableActStageCold === true && isColdStage(ex.stageAthVsLaunchPct)`（`act-stage.js`：finite number 且 <80；Node 实测 `79.9` 冷、`80` 不冷）；`if (!_stageCold) push {level:'unhealthy', code:'E_low_activity'}`。
  3. **L（insider 联立臂）**：`if ((lv.insider_supply_sell === 'moderate' || lv.insider_supply_sell === 'strong') && noBuySell !== null && noBuySell >= 25)` → push `{level:'unhealthy', code:\`L_insider_sell${noBuySell.toFixed(0)}\`}`（保留两位？`toFixed(0)` 四舍五入；如 25 → "25"）。
  4. **M（超高活跃度）**：`if (act === 'ultra')` → push `{level:'unhealthy', code:'M_hyper_activity'}`。
  5. **N（聚合路由入口占比）**：`if (retailEntry !== null && retailEntry < 10)` → push `{level:'unhealthy', code:\`N_no_retail_entry${retailEntry.toFixed(1)}\`}`（恰 10.0 不触发；null 不触发）。
- `grade = reasons.some(r=>r.level==='cheat') ? 'cheat' : reasons.some(r=>r.level==='unhealthy') ? 'unhealthy' : 'healthy'`。
- `version = CHEAT_GRADE_RULES_VERSION + (ruleset !== 'g23' ? '@' + ruleset : '')`（如 `'G24'` / `'G24@g23NoSlowGrind'` / `'G24@g23NoE'`）。
- 返回 `{grade, reasons, version}`。
- 容缺：`observation = null` 或全 null 字段 → `{grade:'healthy', reasons:[], version:'G24'}`；锚负数/NaN 由 `_pct` 置 null；`act` 非字符串（除 null）→ null（M/E 不触发）；`sbw` null 按非 burst（Node 实测 E low + sbw null → unhealthy）。
- `g23NoSlowGrind`：A 排除 slow_grind_pump strong；E 整体不产 unhealthy；其余照旧（Node 实测 `g23NoSlowGrind` agree 19/42；`g23NoE` 仅 E 去掉、A/M 照判；`g23` 28/42）。
- `strongbackerShapeHit(derived)`（L558-568）：`!derived → false`；`(derived.burstWaveBuyBnb ?? 0) >= 2.2` 否则 false；`(derived.top2HoldSupplyPct ?? 0) >= 4.5` 否则 false；`sameAmountWalletPct !== null && !== undefined && < 15` 否则 false（null 按不过）；`washPairCount !== null && !== undefined && !== 0` → false（null=干净）；`activityLevel === 'low'` → false；否则 true。Node 实测：阈值恰线 `2.2/4.5/14.9` true；`sameAmountWalletPct=15` false；`burst=2.19` false；`wash=1` false；`wash=null` true；`sameAmountWalletPct=null` false；`activityLevel=null` true；`null` false。

### 6.4 42 票黄金集口径（`scripts/cheat-detection/data/cheat-grade-golden-42.json`）

- 本地 JSON（**不得读 DB**）；`{generatedFrom, rulesVersion:'G24', cases:[{caseId, expect, observation, extras?}], replayNote}`；42 例；**实际 `expect` 分布 = `{cheat:23, unhealthy:11, healthy:8}`**（仅三值；`strongbacked`/`unclear` 等其它值为工具链历史枚举域，本文件 42 例中未出现）。
- Node 实测当前基线：`agree=28/42`；14 条偏差逐字：`CD56:cheat>healthy, CD84:healthy>unhealthy, CD95:unhealthy>healthy, CD97:cheat>healthy, CD100:unhealthy>healthy, CD103:unhealthy>healthy, CD105:healthy>unhealthy, CD107:healthy>unhealthy, CD108:cheat>unhealthy, CD113:unhealthy>healthy, CD114:unhealthy>healthy, CD116:unhealthy>healthy, CD119:cheat>healthy, CD121:cheat>healthy`（`_test_cheat_grade.cjs` 545-583 逐字锁）。
- 规则集对照实测：`g23` 28、`g23NoSlowGrind` 19、`g23NoE` 27。
- `scripts/cheat-detection/fixtures.json` 366 例（`{caseId, symbol, addr, platform, anchor:{tickCount[,capped]}, expect:{verdict/patternsIncludes/cheatProbGte}, note, addedAt, expectSince, expectBecause}`）；`loader`（`scripts/cheat-detection/lib.mjs`）强制 `anchor.tickCount` 正整数、token×anchor 唯一等（仅工具链，不进运行时；可作 CLI 迁移输入域）。`scripts/cheat-detection/fixtures/zeroday-66.json` 是唯一本地 tick 事故夹具（66 行）。

---

## 7. 影子档位预判 `cheat-shadow-judge.js` → `cheat_shadow_judge`

- 定位：`wash_pair` / `insider_supply_sell` 两道题的「占比轴机械翻译」，**门侧零消费**；输出进 `codeLevels` → FA 观察键 `cheatWashPairCodeLevel` / `cheatInsiderSupplyCodeLevel`（0-3 或 null）。
- 常量（L20-35）：`WASH_LEVEL_SELL_PCT_WEAK=10`、`_MODERATE=25`、`_STRONG=50`；`WASH_LEVEL_MIN_COUNT_WEAK=3`（**导出但程序未使用**）、`_MODERATE=5`、`WASH_LEVEL_MAX_COUNT_NONE=2`；`INSIDER_LEVEL_PCT_MODERATE=10`、`_STRONG=25`、`INSIDER_SOLO_VOLUME_PCT_EXEMPT=15`、`INSIDER_NETWORK_MIN_WALLETS=2`；`LEVEL_BUCKETS=['none','weak','moderate','strong']`。
- `judgeWashPairLevel(d)`（L44-66）：
  - `fin(v) = typeof v==='number' && Number.isFinite(v) ? v : null`；`count=fin(d?.washPairCount)`、`sellPct=fin(d?.washPairSellPct)`、`trace={washPairCount:count, washPairSellPct:sellPct, washPairBuyPct:fin(d?.washPairBuyPct)}`。
  - 若 `count===null || sellPct===null`：`d && typeof d.washPairCount==='number' && d.washPairCount===0` → `{level:0,bucket:'none',branch:'zero_pair',trace}`；否则 `{level:null,bucket:null,branch:'unrated',trace}`。
  - 若 `count <= 2 || sellPct < 10` → `none` / `collision`；
  - 若 `count >= 5 && sellPct >= 50` → `strong`（level 3）/ `dominant`；
  - 若 `count >= 5 && sellPct >= 25` → `moderate`（level 2）/ `evident`；
  - 否则 → `weak`（level 1）/ `sporadic`。
  - Node 实测对照：count=3,sell=15 → weak；4,60 → weak；5,30 → moderate；10,95 → strong；3,9 → none；0,null → zero_pair；{} → unrated。
- `judgeInsiderLevel(d)`（L74-107）：
  - `fin` 读 `sellPct=insiderSellPct, buyPct=insiderSellBuyPct, wallets=insiderSellWallets, soloWallets=noBuySellWalletsExCreator, soloVolumePct=noBuySellVolumePctExCreator`；trace 五键（键序同上）。
  - 若 `sellPct===null || buyPct===null || wallets===null` → `{level:null,bucket:null,branch:'unrated',trace}`；
  - `if (wallets === 0)` → `{level:0,bucket:'none',branch:'no_group',trace}`；
  - `soloExempt = soloWallets === 1 && soloVolumePct !== null && soloVolumePct < 15`；若真：`sellPct >= 10 ? weak/solo_exempt : none/solo_exempt_none`；
  - `network = wallets >= 2`；若 `sellPct >= 25 && buyPct >= 25 && network` → strong/network_dominant（3）；
  - 若 `sellPct >= 10` → moderate/evident（2）；否则 weak/sporadic（1）。
  - Node 实测：B1..B11 全见 `_test_cheat_shadow_judge.cjs`；`D()` 默认 30/30/3/2/20 → strong；`insiderSellBuyPct=10` → moderate；`wallets=1` → moderate；`sell=15,buy=5` → moderate；`sell=6,buy=4` → weak；`sell=75,buy=20,wallets=1,solo=1,vol=14` → weak/solo_exempt；`vol=20` → moderate；`sell=8,...` → none/solo_exempt_none；`wallets=2,...` → moderate。
- `judgeCodeLevels(derived)`（L110-115）：`{washPair: judgeWashPairLevel(derived), insiderSupplySell: judgeInsiderLevel(derived)}`（`{}` → 两题 level null；Node 实测）。
- Service 集成（L1494-1500）：`require('./cheat-shadow-judge')` 包在 try/catch，模块加载/计算异常 → `codeLevels=null`（fail-open 观察通道；不影响判定链）。

---

## 8. 活跃度因子判定 `act-judge.js` + `act-stage.js` + `stall-restart.js`

### 8.1 `act-stage.js`（非本 spec 定义范围，引用 `richer-core/fa-shared-constants.md` §5）

`ACT_STAGE_HOT_MIN_ATH_VS_PCT` 与 `isColdStage` 的常量值、判据与边界表权威归 **`richer-core/fa-shared-constants.md` §5**（Rust `richer-core::fa_shared_constants`，`ACT_STAGE_HOT_MIN_ATH_VS_PCT=80.0`、`is_cold_stage`）；**本 spec 不重复定义**，仅列 cheat 侧消费点：E 通道阶段前提 `enableActStageCold === true && isColdStage(ex.stageAthVsLaunchPct)`（§6.3）、AF coldStage（§9.3，`_gateActStageCold && isColdStage(derived.athVsLaunchPct)`）、stall-restart ⑤（owner `tpa-sell-gate.md` §3.6.5）。

### 8.2 `act-judge.js`（AF3，`ACT_JUDGE_VERSION='AF3'`）

常量（L38-101，Node 实测）：
`NEAR_ALIVE_BPM_MIN=1.0`、`THROUGHPUT_DEAD_BPM=1.5`、`THROUGHPUT_HIGH_BPM=10`、`TPM_HIGH=70`、`TPM_ULTRA=140`、`TPM_SPARSE=10`、`ACTIVITY_LOW_TPM_REF=15`、`BUY_MEDIAN_DUST_BNB=0.001`、`BUY_MEDIAN_COMMON_BNB=0.05`、`DRAWDOWN_FLAT_PCT=5`、`IMBALANCE_N_RATIO=5`、`IMBALANCE_BNB_RATIO=3`、`EARLY_WIN_SEC=60`、`EARLY_WIN_N=30`、`IDLE_PCT_MAJOR=60`、`IDLE_PCT_QUARTER=25`、`MAX_GAP_LONG_SEC=40`、`TAIL_DROP_RATIO=3`、`SELL_DOMINANCE_RATIO=3`、`PRE10_GAP_SEC=15`、`PRE10_WALLETS_MAX=2`、`TIME_STRUCT_RATIO=0.6`、`SELL_WALLETS_COOP=10`、`TAIL_BUY_DUST_BNB=0.001`、`SELL_EVIDENCE_BNB=0.001`、`BURST_WAVE_MIN_BNB=0.29`、`BURST_WAVE_AVG_MIN_BNB=0.03`、`BURST_WAVE_MAX_SEC_SINCE_END=45`；`ACT_ORDER={low:0,mid:1,high:2,ultra:3}`；**`LINES` 导出为上述 28 键集合**（`Object.keys(LINES).length=28`；`opts.lines` 逐键覆盖 `Object.assign({}, LINES, opts.lines)`）。

`judgeActLevel(derived = {}, opts = {})`（L113-336；默认参数仅覆盖 `undefined`，`judgeActLevel(null)` 会读属性抛 TypeError，上游 `judgeActFrontFactorFull` 已挡 null；`judgeStallBurstWave(null)` 同）：
- `num(v) = typeof v==='number' && Number.isFinite(v) ? v : null`；`sbwBurst = opts.sbwBurst === true`。
- **证据门**：`spanSec=num(derived.spanSec)`；`tickCount=num(derived.tickCount)`；若 `spanSec===null || tickCount===null || tickCount < 1` → `{act:null, arm:'no_evidence', trace:{spanSec, tickCount}}`（**trace 仅两键**，不是全 trace 形状；Node 实测 `judgeActLevel({})` 逐字）。
- trace 生成器 `t(arm, extra)` 包含 **26 个**数值锚（`spanSec, tickCount, ticksPerMin, idlePct, maxGapSec, buyMedianBnb, throughputBnbPerMin, maxDrawdownPct, buyN, sellN, totalBuyBnb, totalSellBnb, nearSegBnbPerMin, nearSegBuyMedianBnb, nearSegBuyBnb, nearSegSellBnb, nearTail10BnbPerMin, nearPre20BnbPerMin, nearTail5BuyN, nearTail5BuyBnb, nearTail10SellWallets, nearTail10BuyN, nearTail10BuyBnb, nearPre10GapSec, nearPre10Wallets, actWeightedThroughputBnbPerMin`）均经 `num` + `...(extra||{})`；返回时 `trace: t(arm).trace`（即 `arm` 不入 trace 内，顶层返回 `{act, arm, trace}`）。
- 判序（**严格按代码顺序，臂顺序不可重排**）：
  1. **⑦ 出货臂 → ultra（直接 return）**：`sellWallets=num(nearTail10SellWallets)`；`t10BuyN=num(nearTail10BuyN)`；`t10BuyBnb=num(nearTail10BuyBnb)`；若 `sellWallets !== null && sellWallets >= 10 && (t10BuyN === null || t10BuyN <= 1 || (t10BuyBnb !== null && t10BuyBnb < 0.001))` → `act:'ultra', arm:'coop_dump'`, trace extra `{sellWallets, tail10BuyN:t10BuyN, tail10BuyBnb:t10BuyBnb}`。
  2. **⑦ 衰减臂 → mid**：`t10Bpm=num(nearTail10BnbPerMin)`；`pre20Bpm=num(nearPre20BnbPerMin)`；`t5N=num(nearTail5TickN)`；`t5BuyN=num(nearTail5BuyN)`；`t5BuyBnb=num(nearTail5BuyBnb)`；`notDropped = pre20Bpm===null || pre20Bpm===0 || (t10Bpm!==null && t10Bpm >= pre20Bpm/3)`；若 `pre20Bpm !== null && pre20Bpm > 0 && t10Bpm !== null && t10Bpm < pre20Bpm/3 && (t5N === null || t5N <= 1 || t5BuyN === null || t5BuyN === 0)` → `act='mid', arm='near_decay'`（不 return，继续背景校验）。
  3. **else 密集臂/死寂臂**：
     - `hasNear = num(nearSegTickN) !== null`；`segBpmRaw = num(nearSegBnbPerMin)`；`segBpm = segBpmRaw !== null ? segBpmRaw : t10Bpm`（**nullish 代理**）；
     - `dense = segBpm !== null && segBpm >= 1.0 && notDropped && t5BuyN !== null && t5BuyN >= 1 && t5BuyBnb !== null && t5BuyBnb >= 0.001`；
     - `denseDenied=null`；若 `dense`：
       - 成色反锚：`segBuy=num(nearSegBuyBnb)`、`segSell=num(nearSegSellBnb)`；`if (segSell !== null && segSell >= 0.001 && (segBuy === null || segSell >= segBuy*3))` → `dense=false; denseDenied='color'`；
       - 段前背景反锚（仅当仍 dense）：`gap=num(nearPre10GapSec)`、`bgW=num(nearPre10Wallets)`；`if (gap !== null && bgW !== null && gap >= 15 && bgW <= 2)` → `dense=false; denseDenied='bg'`；
     - 若 `dense` → `act='high', arm='near_alive'`；
     - `else if (hasNear && denseDenied === null)` → 死寂臂：`segBuyMedian=num(nearSegBuyMedianBnb)`；`if ((segBuyMedian !== null && segBuyMedian < 0.001) || (segBpmRaw !== null && segBpmRaw < 1.5))` → `act='low', arm='near_dead'`（否则 act 仍 null 落入综合）；
     - `else if (denseDenied === 'bg')` → `act='mid', arm='near_alive_bg_denied'`；
     - `else if (denseDenied === 'color' && hasNear)` → 死寂臂同条件：`(segBuyMedian <0.001) || (segBpmRaw <1.5)` → `act='low', arm='near_dead'`；否则 act 仍 null。
  4. **全窗低档腿（无条件覆盖步骤 2-3 的结果，但不覆盖步骤 1）**：`tpm0=num(ticksPerMin)`、`avg0=num(avgTradeBnb)`；`if (tpm0 !== null && tpm0 < 15 && avg0 !== null && avg0 < 0.05) { act='low'; arm='sparse_dust'; }`。
     - ⚠ Node 实测：密集臂 `near_alive/high` 但 `ticksPerMin=10, avgTradeBnb=0.01` → `{act:'low', arm:'sparse_dust'}`；`near_decay/mid`、`near_dead`、`near_alive_bg_denied` 同被覆盖；**步骤 1 `coop_dump` 已提前 `return`，不被覆盖**（实测 `sellWallets=12, t10BuyN=0, t10BuyBnb=0, ticksPerMin=10, avgTradeBnb=0.01` → `{act:'ultra', arm:'coop_dump'}`）。见 OPEN-QUESTION。
  5. **若 `act === null`（均不命中，全窗+临近综合）**：
     - `nearTwoWay = segTickN !== null && segTickN >= 12 && segBuyN !== null && segBuyN >= 3 && segSellN !== null && segSellN >= 3 && segBpmRaw3 !== null && segBpmRaw3 >= 1.0 && notDropped`（`nearSegTickN/BuyN/SellN/nearSegBnbPerMin`）；
     - `tpm=num(ticksPerMin)`、`thr=num(throughputBnbPerMin)`；
     - 若 `tpm !== null && tpm >= 140 && thr !== null && thr >= 10` → `ultra / whole_window_ultra`；
     - `else if (nearTwoWay || (tpm !== null && tpm >= 70 && thr !== null && thr >= 10))` → `high / (nearTwoWay ? 'near_two_way' : 'whole_window_high')`；
     - else → `mid / whole_window`。
  6. **全窗背景校验（只压不抬；cap）**：`cap(level, capArm, force=false)`：`if (!force && arm === 'near_alive') return; if (ACT_ORDER[act] > ACT_ORDER[level]) { act=level; arm=capArm; }`（**严格 >** 才压；act null 不压）。
     - ① `idlePct >= 60` → `cap('low','idle_major')`；
     - ③ `buyMedianBnb !== null && < 0.001 && throughputBnbPerMin !== null && < 1.5` → `cap('low','dust_fake_active')`；
     - ④ 单向死水（force=true）：`buyN>=3 && sellN>=1 && buyN >= sellN*5 && buyBnb !== null && sellBnb !== null && buyBnb >= sellBnb*3 && dd !== null && dd < 5 && !earlyWin`（`earlyWin = spanSec < 60 && tickCount < 30`）→ `cap('low','one_way_dead', true)`；
     - 全窗量级四腿联立（force=true）：`tpm3 < 10 && thr3 < 1.5 && buyMedian !== null && < 0.05 && ((idlePct !== null && idlePct >= 25) || (maxGap !== null && maxGap >= 40))` → `cap('low','sparse_four_legs', true)`；
     - D3.73 时间结构（force=true）：`if (!sbwBurst && act === 'high') { segBpm2 > 0 && weighted !== null && weighted < segBpm2*0.6 → cap('mid','time_structure', true) }`；
     - ⑥ burst 反锚：`if (sbwBurst && act === 'low') { act='mid'; arm='burst_raised'; }`（在 cap 之后）。
- 返回 `{act, arm, trace: t(arm).trace}`。
- `_test_act_judge` 32 断言（A1-A2/B1-B5/C1-C4/D1-D3/E1-E5/F1-F2/G1-G7）全部通过；Node 实测 `dense + idle70` 保持 high（`near_alive` 豁免非强制 cap）；`near_alive + time_structure` → mid/time_structure（force 有效）。

`judgeStallBurstWave(derived = {}, opts = {})`（L348-372）：
- `lastGap = num(burstLastGapSec)`；`if (lastGap === null) return 'none'`；
- `waveBuy = num(burstExitWaveBuyBnb)`、`waveWallets = num(burstExitWaveWallets)`；`if (waveBuy===null || waveWallets===null || waveBuy<=0 || waveWallets<2) return 'none'`（孤笔/无波 CD422）；
- `if (waveBuy < C.BURST_WAVE_MIN_BNB /*0.29*/) return 'none'`；
- `avg = num(burstWaveWalletAvgBnb)`；`if (avg !== null && avg < C.BURST_WAVE_AVG_MIN_BNB /*0.03*/) return 'none'`；
- `since = num(burstSecSinceWaveEnd)`；`if (since !== null && since > C.BURST_WAVE_MAX_SEC_SINCE_END /*45*/) return 'none'`；
- `winNet = num(burstWaveNetBnb)`；`if (winNet !== null && winNet < 0) return 'none'`；
- `walletNet = num(burstWaveWalletNetBnb)`；`if (walletNet !== null && walletNet < 0) return 'none'`；
- 返回 `'burst'`；`null` 锚容缺照判（量级/户均/跨度/流向各自独立；`lastGap` 必在，waveBuy/wallets 必在；其余 null 不拦）。
- Node/测试：BURST_KEYS 默认（gap60, buy0.5, wallets4, net0.3, walletNet0.2, avg0.07, since10）→ burst；buy 0.11 → none；avg 0.016 → none；since 130 → none；avg/since null → burst；wallets 1 → none；net -0.1 / walletNet -0.05 → none；buy 0 → none；net/walletNet null → burst。

### 8.3 `stall-restart.js`（非本 spec 定义范围，owner：`tpa-sell-gate.md`）

Lead 裁定：`stall-restart.js` 全量规格（9 常量、`evaluateStallRestart` 11 键 legs/9 腿 fail 顺序/下游、`SR_HOLDER_DUST_BNB` 单点）归 **`tpa-sell-gate.md` §1.1/§3.6.5/§7.1**（Rust `richer-analysis::sell_side::stall_restart`）；本 spec 不重复定义。cheat 侧只锁消费契约：
- **输入字段（11）**：`cheat-snapshot` 产出 9 个 `stallRestart*`（§3.4.7）+ `burstLastGapSec` + `athVsLaunchPct`；snapshot 的 holders 折算尘线 0.015 与 `SR_HOLDER_DUST_BNB` 同值（单点归属 owner spec）。
- **null vs undefined 语义（与 owner 一致，本 spec 只提醒，不另定义）**：`evaluateStallRestart(null)` → `legs` 11 键存在且**全 `null`**；`evaluateStallRestart({})` / `undefined` → 11 键存在但值为 **`undefined`**（`JSON.stringify` 得 `{}`；fixture 用 `$jsUndefined` 编码）。两态 `fail` 均含 9 腿。
- **service 调用点**：`_actFrontFactorFromPrebuilt`（L803）与 `_actFrontPull`（L814）对 `derived` 调 `evaluateStallRestart(derived)`，返回的 `hit` 仅在 `act==='low'` 时传入 `actFrontRoute(..., stallRestart)` 并挂到 assessed 结果 `stallRestart` 字段（§9.3）；纯判定/路由权威见 `factor-checks.md` §3.5。
- 测试锚：`_test_stall_restart` 73 passed（owner 侧）；`_test_act_front_gate` 74 断言覆盖 `restart_exempt`。

### 8.4 `actFrontRoute`（非本 spec 定义范围，owner：`factor-checks.md` §3.5）

`actFrontRoute(act, burst, wash, coldStage, stallRestart)` 的**完整规则表/优先序/route 常量与 AF3 应答规则权威归 `factor-checks.md` §3.5**（`factor_responders.rs`）；**本 spec 不重复定义**，只锁 service 调用契约：`CheatCheckService` 导出该函数（L159-168）并在 `_actFrontFactorFromPrebuilt`/`_actFrontFactorChain` 中调用，按返回的 `path` 写入 `stats.actFrontRouted[path]` 与 assessed 结果 `path`（`_test_act_front_gate` 74 断言、`_test_stall_restart` D 段覆盖；全部路由矩阵归 factor-checks fixture）。

---

## 9. `CheatCheckService.js` v2 因子代与接口契约（`cheat_service::{mod,types,exemptions,pull,contract}`）

### 9.1 构造配置（L198-300）

`config` = `fourmemeWs.cheatCheck`（flap 经 `_mergedWsConfig` 同键）；`enabled = config.enabled === true`（**缺段/缺 enabled=关**，物化语义）。

数值归一 `num(v, dflt, min=0) = Number.isFinite(v) && v >= min ? v : dflt`（L199）：
| 键 | 默认（`DEFAULTS` L98-109，Node 实测） | 最小值 |
|---|---:|---:|
| `timeoutMs` | 30000 | 1 |
| `settleDelayMs` | 4000 | 0 |
| `minTicks` | 6 | 1 |
| `failCooldownMs` | 10000 | 0 |
| `pullLimit` | 3000 | 10 |
| `headLimit` | 300 | 10 |
| `gate.awaitMs`（`_gateAwaitMs`） | 15000 | 1 |
| `settleFlushMs` | 600 | 0 |

- `parseActivityExemptLevels(config.gate && config.gate.activityExemptLevels)`（L170-189）：`undefined/null` → `Set(['high'])`；非数组 → `throw Error(\`cheatCheck.gate.activityExemptLevels 须为数组（合法域 low/mid/high/ultra），got ${typeof v}\`)`（Node 实测 `'high'` → "... got string"）；逐元素不在 `ACTIVITY_EXEMPT_DOMAIN=['low','mid','high','ultra']` → `throw Error(\`cheatCheck.gate.activityExemptLevels 非法档位 '${x}'（合法域 low/mid/high/ultra；显式 []=关豁免）\`)`（Node 实测 `['high',null]` → `非法档位 'null'...`）；显式 `[]` → 空集（关豁免）；`['high','ultra']` 可显式恢复。
  - ⚠ 该解析在 constructor 无条件执行（**即使 `factorMode:true`**）→ 非法配置在构造期 fail-fast throw（须迁移到 Rust config 校验）。
- `gate.actStageColdExempt === true` → `_gateActStageCold`（默认 false）；`gate.alwaysRecheck` → `_alwaysRecheck`（默认 false，Jev 路径用）。
- `memSource`：`_auditShadow = config.memSource ? config.memSource.auditShadow !== false : true`（缺段默认 true；Node 实测 `{}` → true、`{memSource:{auditShadow:false}}` → false）。
- `persist = config.persist !== false`（默认 true；`persist:false` 回测隔离：跳过 `_writeRow` 与 `_bootstrapHistory`，但进程内粘滞/拉黑/inflight 照常）。
- `deps`: `{dbClient, now, loadLlm, waitIdle, pullTicks, factorMode, factorJudge, actFrontFactorJudge, actFrontFactorJudgeFull}`。
  - `_factorMode = deps.factorMode === true`；`_factorJudge = deps.factorJudge || judgeCheatFactor`；`_actFrontFactorJudge = deps.actFrontFactorJudge || judgeActFrontFactor`；`_actFrontFactorJudgeFull = deps.actFrontFactorJudgeFull || judgeActFrontFactorFull`。
- 进程内状态（重启清）：`_failUntil Map`、`_inflight Map`、`_actFrontInflight Map`、`_bootstrapped Set`、`_promptWritten Set`、`_llm`、`_gateBlocked Set`、`_gateUnhealthyGrades Map`、`_lastGrade Map`、`_strongbackerLike Set`、`_createMetaCache`（惰性建 Map，L1910）。
- `get enabled`；`get factorMode`；`get alwaysRecheck`；`get _version`（L1621-1623）：`factorMode ? CHEAT_FACTOR_VERSION('CF1') : (this._llm ? this._llm.CHEAT_QUESTIONS_VERSION : null)`。
- `stats` 全键（L273-300，Node/对象键集）：`analyzed, skippedInsufficientTicks, cooldownSkipped, rowsWritten, writeFailed, timeouts, errors, inflightJoined, gateNoted, gateBlockedHits, gateTimeouts, gateGraded, stickyReused, stickyBootstrapped, forceRechecks, unblocked, alwaysRechecks, settleIdleHits, settleIdleTimeouts, shadowAudits, shadowMismatches, shadowErrors, strongbackerHits, persistSkipped, activityExemptions, stallBurstExemptions, exemptDenied, dumpAbsorbDenied, burstSellDenied, sellDrivenDenied, dumpRatioDenied, burstBundleDenied, ultraCheatDenied, activityCheatDenied, marketResets, resetInsufficientRejects, actFrontNoted, actFrontJoined, actFrontTimeouts, actFrontRouted{reject_low,reject_ultra,reject_wash,burst_exempt,restart_exempt,high_skip,mid_full,fail_open}, factorJudged, actFrontFactorJudged, factorErrors`。

### 9.2 v2 因子代作弊门（现役）

- `gateBuyPoint(tokenAddress, tokenMeta = {}, context = {}, opts = {})`（L359-441）：
  - `if (!this._enabled) return {status:'disabled'}`；
  - `token = String(tokenAddress || '').toLowerCase()`；空 → `{status:'invalid_token'}`；`stats.gateNoted++`；
  - **`if (this._factorMode) return this._factorGate();`（L368，在一切 Jev 状态机之前）**。
- `_factorGate()`（L1591-1604）：
  - `try { const judged = this._factorJudge(); stats.factorJudged++; if (judged.grade 为 cheat|unhealthy|healthy) stats.gateGraded++; return judged; } catch (e) { stats.factorErrors++; _log('warn', ...); return {status:'fail', reason:'factor_error'}; }`。
  - **零拉数、零 bootstrap、零落表、零 per-token 进程态（仅 `stats.gateNoted/factorJudged/gateGraded/factorErrors` 计数变化）、不消费 opts（ruleset/awaitMs/forceRecheck/recheckUnhealthy/anchorMs/alwaysRecheck 全部忽略）**；`judgeCheatFactor(snapshot=null, opts={})`（`factor-responders.js` L97-111；owner `factor-checks.md` §3）：
    - `obs = buildFactorObservation(cheatFactorLevels(snapshot), null)`：`cheatFactorLevels` 现为 **CF1 精简代恒 `{}`** → obs.phenomena 3 键全 null、extLevels 6 键全 null、activityLevel null、bundledDominance null、anchors `{}`（空对象，不是 90 键 null 样本）；
    - `graded = gradeObservation(obs, {})` → 恒 `{grade:'healthy', reasons:[], version:'G24'}`；
    - `ruleset = CHEAT_RULESET_IDS.includes(opts.ruleset) ? opts.ruleset : 'g23'`；`gateGraded = ruleset==='g23' ? graded : gradeObservation(obs, {ruleset})`（因 obs 全空，两者皆 healthy）；
    - `levelsFromObservation(obs, {})` → 10 levels 键全 null、10 buckets 键全 null、57 anchors 键全 null；
    - 返回 `{status:'analyzed', grade: gateGraded.grade, reasons: gateGraded.reasons, ...(gateGraded!==graded ? {rawGrade: graded.grade, ruleset} : {}), levels, buckets, anchors, model: factorModel('CF1')}` → Node 实测 `{"status":"analyzed","grade":"healthy","reasons":[],... ,"model":"factor@CF1"}`，键集 `['status','grade','reasons','levels','buckets','anchors','model']`（**无 unhealthyGrades/blocked/cached/strongbackerLike/codeLevels/exempt**）。
  - 引擎 v2 消费（M5 接口，AbstractTradingEngine L2281-2304 `_cheatGateFactorEvaluate`）：`res = await service.gateBuyPoint(tokenAddress, {}, {experimentId, signalId}, {})`；`res.grade` ∈ cheat/unhealthy → pass=false + metadata `cheatCheck: cheatGateInfo(res)` + status failed `cheat_gate_${grade}`；healthy → pass=true + info；无 grade（异常/fail）→ fail-open pass=true；**不投影 FA cheat 键、不重锚 almost_launch、不写引擎拉黑 Set、不做 awaitMs/late/清仓/翻案**（`_test_factor_responders` G1 锁）。
- `gate-layer.js` 统一门层消费（**权威规格 owner：`factor-checks.md` §1.3/§4/§12.1 → `richer-analysis::gate_layer`**；本 spec 不重复定义 `resolveGateActivation`/`gateUsage`/`compactCheatComputed`/`gateLayerBpPlan`/`decideGateLayer` 等，以下只列 cheat 数据契约与消费值形状，冲突以 owner spec 为准）：
  - `cheatGateInfo(res)`（12 键，消费 `res` 形状）：`{status, grade, cached: res.cached===true, reasons: res.reasons||[], unhealthyGrades: res.unhealthyGrades ?? 0, levels: res.levels ?? null, buckets: res.buckets ?? null, anchors: res.anchors ?? null, strongbackerLike: res.strongbackerLike ?? 0, exempt: res.exempt ?? null, unblocked: res.unblocked===true, ...(res.model ? {model:res.model} : {})}`（Node/测试键集 12 键）；v2 `res` 无 `unhealthyGrades/blocked/cached/strongbackerLike/codeLevels/exempt` → `0/false/null` 补齐，`model:'factor@CF1'` 透传。
  - `decideGateLayer` cheat 段消费形状：`skipCheat`（`AF_SKIP_CHEAT_PATHS={'burst_exempt','restart_exempt','high_skip'}`）→ `{status:'skipped_by_act_front', path, act, sbw, wash, version, levels:{stallBurstWave: af.sbw==='burst'?1:null}, computed}`；否则用 `cheat` 判定（`isCheatReject = grade==='cheat'||grade==='unhealthy'`）→ `cheatPass=false`, `primary={gate:'cheat', code:'cheat_gate_${grade}'}`, `reasonText = '作弊门拒买（' + grade + ' [' + reasonCodes + ']）'`（`reasonCodes = reasons.map(r=>r.code).join(',')`）；`cheat=null` → `{status:'not_reached', computed}`。
  - `t189SbwBurst = !!(cheatCheck.levels && cheatCheck.levels.stallBurstWave === 1)`（L311；资格线载体，供 M5 `burstCooldown` arm；注意因子代 CF1 自身 levels 全 null，但 `skipped_by_act_front` 时从 AF sbw 透传 burst=1）。
  - `cheatGateRow`（L433-449）**按源码分支逐字锁**：`grade = cheat && cheat.grade`；`hit = isCheatReject(cheat)`；`activated = activation.cheat !== 'skip' && !skippedByAf`；`blocked = hit && activated`；`code = hit ? 'cheat_gate_' + grade : null`；label `'作弊门 CF1（因子代）'`；`value` 按 **cheat 真值** 分流（不是按 grade/status）：
    - `cheat` truthy 且 `grade==='healthy'` → `'恒放行（无专属判据）'`（Node 实测 hit=false）；
    - `cheat` truthy 且 `grade!=='healthy'` → `` `${grade}${skippedByAf ? '·活跃度门让位' : ''}` ``；Node 实测 `grade='cheat'` → `'cheat'`（hit/blocked true，code `cheat_gate_cheat`）；`grade='unhealthy'` → `'unhealthy'`（code `cheat_gate_unhealthy`）；**真实 `_factorGate` fail 对象 `{status:'fail',reason:'factor_error'}`（truthy，grade undefined）→ value 为 `"undefined"`（模板串 `${undefined}`），hit=false**；
    - `cheat` falsy（null/undefined）→ `` `未判定（${cheat && cheat.status}${cheat && cheat.reason ? `: ${cheat.reason}` : ''}）` ``；Node 实测 `cheat=null` → `'未判定（null）'`（即使 computed 带 `{status:'fail',reason:'no_result'}`，行值仍 `'未判定（null）'`）。
    - fixture `gate_layer_cheat.json` 归 factor-checks owner，须录五态 row.value（healthy/cheat/unhealthy/fail/null）与 `cheatCheck.grade` 为 undefined 的序列化（JS 对象有键、JSON 省略）。
  - M5 编排（AbstractTradingEngine L2111-2266 `_gateLayerEvaluate`；**编排归 M5，本节只锁 cheat 调用契约**）：① `bpSvc.prepareGateLayer(...)` 一次取数（见 §9.4/BP owner）；② 按 usage：`fp`（prebuilt）→ `af = cheatSvc.evaluateActFront(..., {prebuilt: prep})`（仅 `usage.af && _actFrontGateEnabled===true`）→ `cheat = cheatSvc.gateBuyPoint(tokenAddress, {}, {experimentId, signalId}, {})`（`usage.cheat` 时**无条件调用**，且 catch `factor_error`）→ TPA（惰性）→ BP；③ `decideGateLayer`；④ 一次写 `factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint` + `gateLayer` 段（cheatCheck 段 `model` 透传）。

### 9.3 v2 因子代活跃度前置门（AF3）

> 归属：`judgeActFrontFactorFull`/`judgeActFrontFactor` 的 AF3 应答规则与 `actFrontRoute` 完整规则表权威归 **`factor-checks.md` §3.5**；`stall-restart` 归 **`tpa-sell-gate.md` §3.6.5**；`act-stage` 常量归 **`richer-core/fa-shared-constants.md` §5**。本节**不重复定义**上述判据，只锁 `CheatCheckService.evaluateActFront` 的调用点、返回形状、stats 与 fail-open 语义。

- `evaluateActFront(tokenAddress, tokenMeta = {}, context = {}, opts = {})`（L476-517）：
  - `if (!enabled) return {status:'disabled'}`；空 token → invalid_token；`stats.actFrontNoted++`；
  - **factorMode 分支（L485-492）**：`stats.actFrontFactorJudged++`；`if (opts.prebuilt && opts.prebuilt.ok === true) return this._actFrontFactorFromPrebuilt(opts.prebuilt);` 否则 `return this._actFrontFactorChain(token, tokenMeta, context, opts);`（**不进入 Jev 链的 inflight join / awaitMs race / `_ensureLlm`**）。
- `_actFrontFactorFromPrebuilt(prebuilt)`（L696-729）：
  - `pull = prebuilt.pull`；`if (pull.anchorTickCount < this._minTicks)` → `stats.skippedInsufficientTicks++; stats.actFrontRouted.fail_open++; return {status:'insufficient_ticks', anchorTickCount: pull.anchorTickCount}`（阈值用 **cheat 服务自身 `_minTicks`**，与 BP 服务阈值独立；Node 实测 minTicks=100/prebuilt 12 → insufficient_ticks，默认 minTicks=6 则通过）；
  - `derived = prebuilt.snapshot && prebuilt.snapshot.cheatDerived || null`；`if (!derived)` → `stats.actFrontRouted.fail_open++; return {status:'fail', reason:'no_cheat_derived'}`；
  - `j = this._actFrontFactorJudgeFull({derived})`（注入函数默认 `judgeActFrontFactorFull`；注意传参为 `{derived}` 包装对象以匹配 `snapshot.derived` 读取）→ `{act, sbw, wash, arm, trace, model}`；
  - `stageCold = this._gateActStageCold && isColdStage(typeof derived.athVsLaunchPct === 'number' ? derived.athVsLaunchPct : null)`；
  - `stallRestart = evaluateStallRestart(derived)`；
  - `path = actFrontRoute(j.act, j.sbw === 'burst', j.wash, stageCold, j.act === 'low' && stallRestart.hit)`；`stats.actFrontRouted[path] = (..||0)+1`；
  - 返回 `{status:'assessed', act:j.act, sbw:j.sbw, wash:j.wash, path, version:'AF3', model:j.model, arm: j.arm ?? null, trace: j.trace ?? null, ...(gateActStageCold ? {stageCold, athVsLaunchPct: typeof derived.athVsLaunchPct==='number' ? derived.athVsLaunchPct : null} : {}), ...(j.act === 'low' ? {stallRestart} : {})}`；
  - catch → `stats.errors++; warn('AF 因子链（统一门层）异常'); stats.actFrontRouted.fail_open++; return {status:'fail', reason: message}`（fail-open 放行进 cheat）。
  - Node 实测：12 行合成快照 → `_actFrontFactorFromPrebuilt` 返回 `{status:'assessed', act:'low', sbw:'none', wash:null, path:'reject_low', version:'AF3', model:'factor@AF3', arm:'near_dead', trace:{...}}`。
- `_actFrontFactorChain(token, tokenMeta, context, opts)`（L666-689）：
  - `pulled = await this._actFrontPull(token, tokenMeta, context, opts)`；`!pulled.ok` → 透传 `pulled.result`；否则 `snapshot = pulled.snapshot`；`j = this._actFrontFactorJudge(snapshot)`（四键版 `judgeActFrontFactor`，只取 act/sbw/wash/model；**无 arm/trace**）；`path = actFrontRoute(j.act, j.sbw==='burst', j.wash, stageCold, j.act==='low' && stallRestart.hit)`；返回 `{status:'assessed', act, sbw, wash, path, version:'AF3', model, ...(gateActStageCold ? {stageCold, athVsLaunchPct} : {}), ...(j.act==='low' ? {stallRestart} : {})}`（**无 arm/trace**，形状锁见 `_test_gate_layer` B5b/B5c）；catch → `{status:'fail', reason}` + fail_open。
- `_actFrontPull(token, tokenMeta, context, opts)`（L738-779）：
  - 1) settle：`waitIdle && _settleDelayMs > 0` → `Promise.race([Promise.resolve(waitIdle(token)), timeout(_settleDelayMs)])`，**仅当 `!this._deps.pullTicks` 时再 sleep `_settleFlushMs`**；否则若 `_settleDelayMs>0` sleep 固定值；
  - 2) fail 冷却：`failUntil = _failUntil.get(token)||0`；`_now() < failUntil` → `stats.cooldownSkipped++; stats.actFrontRouted.fail_open++; return {ok:false, result:{status:'fail', reason:'cooldown'}}`；
  - 3) 拉数：`_anchorMs = Number.isFinite(opts.anchorMs) && opts.anchorMs > 0 ? opts.anchorMs : null`；`pull = await this._pullTicks(token, _anchorMs)`；`pull.anchorTickCount < _minTicks` → skippedInsufficientTicks/fail_open/`{ok:false,result:{status:'insufficient_ticks', anchorTickCount}}`；
  - 4) 快照：`createMeta = await this._loadCreateMeta(token)`（**注意 read 路径：非 prebuilt 仍查 DB 的 `_loadCreateMeta` 兜底 creator**）；`meta = this._normalizeMeta(...)`；`snapshot = buildSnapshotFromRows(pull.rows, meta, {capped:pull.capped, anchorTickCount:pull.anchorTickCount})`；`_stageAth = derived.athVsLaunchPct 为 number ? value : null`；`_stageCold = _gateActStageCold && isColdStage(_stageAth)`；`_stallRestart = evaluateStallRestart(derived)`；返回 `{ok:true, snapshot, stageCold, stageAthVsLaunchPct, stallRestart}`。
- 引擎 AF 挂点（M5 接口，AbstractTradingEngine L2773-2838；**五种出口形状逐字锁**）：
  1. **早退（未启用）**：`_actFrontGateEnabled !== true || !this._cheatCheckService || !this._cheatCheckService.enabled` → `{pass:true, skipCheat:false, info:null}`（**不写 metadata**）。
  2. **policy 直通**：`ctx.pointTypePolicy && ctx.pointTypePolicy.actFront === 'pass'` → 若 `signalId` 写 metadata `{actFrontGate: info}`（失败只 warn）→ `{pass:true, skipCheat:false, info:{status:'policy_pass', policy:'actFront:pass'}}`。
  3. **调用与元数据**：否则构造 meta（`createdAtMs = token.createdAt ? token.createdAt * 1000 : null`）调 `evaluateActFront(tokenAddress, meta, {experimentId, signalId}, { ...(!_factorAf ? {awaitMs: this._cheatGateAwaitMs} : {}), ...(Number.isFinite(ctx.anchorMs) && ctx.anchorMs > 0 ? {anchorMs: ctx.anchorMs} : {}) })`；res truthy 且 `signalId` → 写 metadata `{actFrontGate: res}`（失败只 warn）。
  4. **assessed reject**：`res.status==='assessed' && res.path ∈ {'reject_low','reject_ultra','reject_wash'}` → `await _updateSignalStatus(signalId,'failed',{message:`活跃度前置门拒买: ${res.path}（act=${res.act}）`, reason: \`act_front_${res.path.replace('reject_','')}\`})` → `{pass:false, reason:\`活跃度前置门拒买（${reason}）\`, info:res}`。
  5. **非 assessed fail-open / assessed skip**：`skipCheat = !!(res && res.status==='assessed' && (res.path==='burst_exempt'||res.path==='restart_exempt'||res.path==='high_skip'))`；返回 `{pass:true, skipCheat, info:res}`——**non-assessed（`insufficient_ticks`/`fail`/`disabled`/`timeout_fail_open`/Jev assessed act=null path=fail_open）`info` 为原 `res`（带原 status/reason/anchorTickCount 等），不是 `{status:'error'}`**；仅 `evaluateActFront` 抛出异常被 catch 才返回 `{pass:true, skipCheat:false, info:{status:'error', reason: e?.message || String(e)}}`。

### 9.4 统一门层取数 `BuyPointCheckService.prepareGateLayer`（非本 spec 定义范围，owner：`buy-point-analysis.md` §3.5.2）

Lead 裁定：`prepareGateLayer` 与 BP service 契约全量归 **`buy-point-analysis.md` §3.5.2/§2.4/§6.1/§8 Q-BP-5（Rust `richer-analysis::buy_point::service`）**；本 spec 不重复定义 13 步契约，只锁 cheat 侧消费者数据需求：
- `prebuilt` 形状：`{ok:true, token, snapshot, pull, meta}`（BP 返回）；`snapshot.cheatDerived` 必须逐位等于 `cheat_snapshot::build_snapshot_from_rows(rows, meta, {capped, anchorTickCount}).derived`（同一 rows/meta/options；`_test_gate_layer` B1c 锁）；`pull` 形状 `{rows, anchorTickCount, capped, partial:false, fromMem:true, watermark, quoteToken}`。
- **cheat 消费顺序**：`evaluateActFront(..., {prebuilt: prep})` → `_actFrontFactorFromPrebuilt` 先判 `prebuilt.pull.anchorTickCount < cheatSvc._minTicks`（cheat 自身阈值，与 BP `_minTicks` 独立）→ 取 `prebuilt.snapshot.cheatDerived || null`（缺失 `{status:'fail',reason:'no_cheat_derived'}`）→ `judgeActFrontFactorFull({derived})` → `evaluateStallRestart(derived)` → `actFrontRoute(...)`。
- **零 DB 读精确边界（与 BP spec Q-BP-5 同文）**：`prepareGateLayer` 自身无 DB 调用；唯一潜在 DB 是第 11 步 `await _loadArbBotWallets()`——ctor 预热未完成且未注入 `arbBotWallets` Set 时首次会 await 一次 `gmgn_wallet_profiles` 查询；**fixture/单测注入 `deps.arbBotWallets` Set 或等待预热完成后断言 `from()` 0 调用**；生产首次未预载完成时照 JS 语义 await 该次 loader/DB；`_actFrontFactorFromPrebuilt` 路径不调 `_loadCreateMeta`（零 DB）。
- 短路/失败语义（`pullTicks_absent`/`ring_miss`/`ring_partial`/`insufficient_ticks`/`error`）以 BP owner spec 为准；cheat 侧 `insufficient_ticks` 计入 `stats.skippedInsufficientTicks/actFrontRouted.fail_open`，`no_cheat_derived`/调用异常 fail-open 放行进 cheat。

### 9.5 memSource 行环与 DB 双源 + auditShadow（现役/按配置启用）

`_pullTicks(token, anchorMs = null)`（L1757-1774）：
- `pullMem = this._deps.pullTicks`；若存在：`mem = await pullMem(token, anchorMs)`；若 `mem && Array.isArray(mem.rows) && mem.rows.length > 0` → 返回 `{rows:mem.rows, anchorTickCount:mem.anchorTickCount, capped:!!mem.capped, watermark:_watermarkOf(mem.rows), quoteToken:_latestQuoteToken(mem.rows), fromMem:true}`（**mem hit 零 DB 查询**；`_test_cheat_mem_pull_ticks` B1）；
- miss：`_log('info', 'mem拉数miss（600ms+DB 兜底）...')`；`await sleep(_settleFlushMs)`（等 tickBuffer flush 边界）→ **`return this._pullTicksDb(token, anchorMs)`（必须透传 `anchorMs`；否则回测前视）**。
- 若未注入 `pullTicks`：直接 `_pullTicksDb(token, anchorMs)`（无额外等待）。

`_pullTicksDb(token, anchorMs = null)`（L1782-1823）：
- `anchorIso = anchorMs != null ? new Date(anchorMs).toISOString() : null`；
- tail：`from('wss_price_ticks').select(TICK_SELECT_COLUMNS).eq('token_address', token)` +（anchorIso 有则 `.lte('block_time', anchorIso)`）`.order('block_number',{ascending:false}).order('log_index',{ascending:false}).limit(pullLimit)`；`tail.error` → `throw new Error('ticks 拉取失败: ' + message)`。
- 空 → `{rows:[], anchorTickCount:0, capped:false, watermark:null, quoteToken:null}`；
- `tailRows.length < pullLimit` → `rows = tailRows.slice().reverse()`；`{rows, anchorTickCount:rows.length, capped:false, watermark:_watermarkOf(rows), quoteToken:_latestQuoteToken(rows)}`；
- 满帽：head 查询同 conditions，`.order('block_number',{ascending:true}).order('log_index',{ascending:true}).limit(headLimit)`；error → `throw new Error('ticks 首段拉取失败: ' + message)`；`seen = Set(tailRows.map(r=>\`${r.block_number}:${r.log_index}\`))`；`headOnly = headRows.filter(!seen)`；`rows = headOnly.concat(tailRows.slice().reverse())`；返回 `anchorTickCount = tailRows.length`（**权威锚=tail 单查询行数，非 rows.length**）、`capped:true`、watermark/quoteToken 用合并后的 rows（链升序，last 行=tail 最新）。
- `_watermarkOf(rowsAsc)`（L1855-1859）：`last=rowsAsc[last]`；`if (!last || last.block_number == null) return null`；`{block:last.block_number, log: last.log_index ?? null, key: \`${last.block_number}:${last.log_index ?? 0}\`}`。
- `_latestQuoteToken(rowsAsc)`（L1861-1866）：从尾向前首个 truthy `quote_token`；否则 null。
- 排序/字段：`TICK_SELECT_COLUMNS = 'block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token'`（L111）。

`_shadowAudit(token, memPull)`（L1832-1853，`fromMem && _auditShadow` 时 fire-and-forget，`_chain` L1241-1243；`_test_cheat_mem_pull_ticks` B6/B7）：
- `await sleep(_settleDelayMs + 2000)`；`dbPull = await this._pullTicksDb(token)`（**不传 anchorMs**）；`stats.shadowAudits++`；`wm = memPull.watermark`；`if (!wm) return`（无链上水位跳过）；
- `dbAligned = dbPull.rows.filter(r => { const b = r.block_number ?? Number.MAX_SAFE_INTEGER; if (b !== wm.block) return b < wm.block; return (r.log_index ?? 0) <= (wm.log ?? 0); })`（按 mem watermark 截断，剔除 mem 拉数后新落行）；
- `digest(rows) = rows.map(r => \`${r.block_number}:${r.log_index}:${r.trader_address}:${r.sender_address ?? 'null'}:${r.bnb_amount}:${r.trade_type}:${r.price_bnb}:${r.price_outlier ?? false}\`).join(';')`（字段顺序固定；**`r.price_outlier ?? false` 语义：`null`/`undefined` → `false`，字符串（如 `'false'`/`'true'`）沿用原值，布尔原样**）；
- 不等 → `stats.shadowMismatches++` + warn（**只告警不拦截不重试**）；异常 → `stats.shadowErrors++`（全吞）。
- 引擎注入口径（M5，`_test_cheat_mem_pull_ticks` C/D 锁）：`waitIdle` 恒注入（闭包 `_senderResolver`）；`pullTicks` 仅 `cheatCheck.memSource.enabled === true` 显式开注入，值=`this._cheatRingPull(token)`（both 按 token 平台分派 collector；未知平台 null；空映射 null）；`default.json` `fourmemeWs.cheatCheck.memSource.enabled=false`、`auditShadow=true`（D4 锁）。行环为 collector `_pushTickRow` 咽喉点同引用对象（含尘行，head 保底 300/tail 3000，断流 60min 清扫，partial 语义）——collector 归 `richer-collector` spec，本 spec 只锁 service 消费形状。
- **active 服务 DB I/O 契约（§11 统一口径）**：`_pullTicks`/`_pullTicksDb`（L1782-1823，v2 非 prebuilt AF 链 `_actFrontFactorChain→_actFrontPull→_pullTicks` mem miss 亦走此路）、`_shadowAudit`、`_normalizeMeta`、`_loadCreateMeta`（非 prebuilt `_actFrontPull` L812 调用，查 `wss_events` + token 级缓存）、`_writeRow`（L1938-2034，纯 row+digest 构建 + 注入 DB seam 插入契约；`persist:false → stats.persistSkipped++`）均**纳入迁移**（纯规划/摘要函数 + 注入 DB/clock/timer trait，fixture 对拍；不实现 Jev 驱动状态机）。`_writeRow`/`_shadowAudit` 虽当前仅由 Jev `_chain` 调用，其纯构建/对齐/落库形状仍按注入 seam 迁移对拍（见 §11/§13 #10）。

### 9.6 失败/冷却/落库（**Jev v1 现役代码参考语义；非 Rust 实现范围**；v2 不走）

> ⚠ **非 Rust 实现范围**：本节描述 Jev v1 `_chain`/`_actFrontChain`/`_bootstrapHistory`/sticky/blocked/inflight/awaitMs/late/alwaysRecheck 等**驱动状态机**，Gate 0 已排除 Jev v1/LLM，**Rust 不实现**；只保留 §11 列出的默认投影/fail-fast/纯函数与 active 服务 DB I/O 纯构建（`_pullTicksDb`/`_normalizeMeta`/`_loadCreateMeta`/`_writeRow`/`_shadowAudit` 的纯规划与摘要形状）。请勿照本节实现整套状态机。

- `_ensureLlm`（L1608-1618）：缓存 `this._llm`；`deps.loadLlm` 或 dynamic import `../narrative/analyzer/llm/JevClient.mjs` + `./llm/cheat-questions.mjs`（**CJS→ESM 动态 import；本迁移不迁 Jev/LLM**）。
- `_now()`（L1625）：`deps.now ? deps.now() : Date.now()`。
- `_client()`（L1627-1637）：`deps.dbClient` 或 `require('../services/dbManager').getClient()`（service key，红线 3；路径事故锁：`market-analysis` 下必须 `../services/...`）。
- `_log(level,msg)`（L1639-1652）：`logger[level]('', 'CheatCheck', msg)` 或 console；失败吞。
- `drain(maxWaitMs=5000)`（L331-338）：等待 `Promise.allSettled([..._inflight.values()])` 与 timeout race。
- `_stickyResult(token, lg)`（L319-328）：`stats.stickyReused++`；返回 `{status:'graded', grade:lg.grade, cached:true, reasons:lg.reasons??[], unhealthyGrades:_gateUnhealthyGrades.get(token)??0, levels:lg.levels??null, buckets:lg.buckets??null, anchors:lg.anchors??null, strongbackerLike: _strongbackerLike.has(token)?1:0}`。
- `_blockedResult(token)`（L1659-1672）：`stats.gateBlockedHits++`；`lg = _lastGrade.get(token) || _lastGrade.get(token+'@g23')`；返回 `{status:'graded', grade:'cheat', blocked:true, reasons:[{level:'cheat', code:'gate_blocked'}], unhealthyGrades:_gateUnhealthyGrades.get(token)??0, levels:lg?lg.levels??null:null, buckets:..., anchors:..., strongbackerLike}`（**失败行/blocked 行消费端同构**）。
- `_maybeUnblock(token, res)`（L788-796）：若 `!res || !_gateBlocked.has(token)` 或 `grade` 非 healthy/unhealthy → 原样；否则 `_gateBlocked.delete(token); stats.unblocked++; log info; return {...res, unblocked:true}`。
- `isGateBlocked(token)`（L799-801）：`_gateBlocked.has(String(token||'').toLowerCase())`。
- `gateBuyPoint` v1 路径（L359-441，**停用但需列出契约/默认投影**）：
  - `ruleset = CHEAT_RULESET_IDS.includes(opts.ruleset) ? opts.ruleset : 'g23'`；`skey = token + '@' + ruleset`；
  - `_force = opts.forceRecheck === true || this._alwaysRecheck === true`；
  - 拉黑秒回：`_gateBlocked.has(token) && !_force` → `_applyActivityExempt(_blockedResult(token))`；
  - 计数：`opts.forceRecheck===true → stats.forceRechecks++`；`else if (_alwaysRecheck) stats.alwaysRechecks++`；
  - 粘滞秒回：`!(_force) && lg && (lg.grade==='healthy' || (opts.recheckUnhealthy===false && lg.grade==='unhealthy'))` → `_applyActivityExempt(_stickyResult(token, lg))`；
  - inflight：`_inflight.get(skey)` 或启动 `_chain(token, tokenMeta, context, _chainOpts).finally(delete)`，`_chainOpts` 在 `_alwaysRecheck && !opts.forceRecheck` 时透传 `forceRecheck:true`；否则 `stats.inflightJoined++`；
  - `awaitMs = Number.isFinite(opts.awaitMs) && opts.awaitMs > 0 ? opts.awaitMs : _gateAwaitMs`；`Promise.race([chain, sleep(awaitMs)])`；超时 → `stats.gateTimeouts++`；`late = chain.then(r => _maybeUnblock(token, _applyActivityExempt(r)))`；返回 `{status:'timeout_fail_open', late, strongbackerLike: _strongbackerLike.has(token)?1:0}`（**调用方挂 late 补拉黑/清仓/投影**）；
  - 结果 grade 三态 → `stats.gateGraded++`；返回 `_applyActivityExempt(_maybeUnblock(token, result))`。
- `_chain`（L1168-1580）顺序（**Jev v1 停用；形状语义供回归/默认投影**）：
  1) settle（waitIdle race + idle 命中/超时统计；非 mem 源尾随 sleep settleFlushMs）；2) `_ensureLlm` 失败 → `stats.errors++; _failUntil.set(token, now+failCooldownMs); return {status:'fail', reason:'llm_load', strongbackerLike}`；3) fail 冷却 → **`{status:'fail', reason:'cooldown', strongbackerLike}`**（含 `strongbackerLike` 键）；4) `_bootstrapHistory(token)`；4b) `_gateBlocked.has(token) && !forceRecheck` → `_blockedResult(token)`；4c) 粘滞复检（`_lastGrade.get(token+'@'+_rs)` healthy 或 recheckUnhealthy=false unhealthy → `_stickyResult`，`stats.stickyBootstrapped++`）；5) `_pullTicks`（+shadowAudit）；6) `minTicks` 预门 → `{status:'insufficient_ticks', anchorTickCount, strongbackerLike}`；7) `_loadCreateMeta` → `_normalizeMeta` → `buildSnapshotFromRows` → `buildCheatState`；7b) `strongbackerShapeHit(derived)` 首次命中 → `_strongbackerLike.add(token); stats.strongbackerHits++`（零 Jev 依赖，Jev 超时/失败轮照评）；8) `_runJev(state, buildCheatQuestions())`（`timeoutMs` 竞速；超时/错误 → `_writeRow` verdict timeout/error + `_failUntil` + return fail，迟到结果丢弃）；9) `buildObservation(answers, anchors…)`（异常 → `_writeRow` error `mapper: msg` + 冷却 + `reason:'mapper_error'`）；`anchorSellCount = count(r.trade_type !== 'buy')`；`_gradeExtras = {anchorSellCount, stageAthVsLaunchPct: derived.athVsLaunchPct number ? value : null, enableActStageCold: this._gateActStageCold}`；`graded=gradeObservation(obs,_gradeExtras)`；`obs.grade/reasons/version/anchorSellCount`；`_rs = CHEAT_RULESET_IDS.includes(opts.ruleset) ? opts.ruleset : 'g23'`；`gateGraded = _rs==='g23' ? graded : gradeObservation(obs, {..._gradeExtras, ruleset:_rs})`；`_writeRow`；`stats.analyzed++`；`levelsFromObservation(obs)`；`codeLevels = judgeCodeLevels(derived)`（try/catch fail-open）；活动豁免资格：`activityExempt = grade==='cheat' ? _isCheatExemptEligible(_actBucket, levels, anchors) : ((_isActivityExempt(_actBucket) || _isStallBurstExempt(levels, anchors)) && !_exemptDeniedReason(levels, anchors))`；`grade==='cheat' && !activityExempt` → `_gateBlocked.add(token)`；`grade==='unhealthy'` → `_gateUnhealthyGrades` 计数 +1；`_lastGrade.set(token+'@'+_rs, {grade,reasons,version,ruleset:_rs,unhealthyGrades,levels,buckets,anchors})`；日志；返回 `{status:'analyzed', grade:gateGraded.grade, reasons, ...(gateGraded!==graded?{rawGrade:graded.grade,ruleset:_rs}:{}), unhealthyGrades, levels, buckets, anchors, ...(codeLevels?{codeLevels}:{}), strongbackerLike}`。
  - 外层 catch：`stats.errors++; _failUntil.set(...); _log('error', '分析链异常（已吞，不影响交易）'); return {status:'fail', reason:'chain_error', strongbackerLike}`。
- `_bootstrapHistory(token)`（L1682-1748，Jev v1；persist=false 时跳过并记 `_bootstrapped`）：
  - 查询 `cheat_detection` select `verdict,analyzed_at,snapshot_digest`，`.eq('token_address', token).eq('question_version', this._version).eq('is_valid', true).order('analyzed_at',{ascending:false}).limit(8)`；
  - rows 扫描：`g = r.snapshot_digest && r.snapshot_digest.grade`；`g==='cheat'` → cheatSeen=true, cheatDigest ||= digest（时间倒序首条=最新）；`g==='unhealthy'` → unhealthy++；`_gateUnhealthyGrades.set(token, unhealthy)`；
  - `cheatLv = cheatDigest ? levelsFromObservation(cheatDigest) : null`；`cheatSeen && !_isCheatExemptEligible(cheatLv?.buckets?.activityLevel, cheatLv?.levels, cheatLv?.anchors)` → `_gateBlocked.add(token)`（**CD391 三点同构：版本域恢复也检查豁免资格**）；
  - `gradedRow = rows.find(r => r.snapshot_digest && r.snapshot_digest.grade)`；若存在且 `!_lastGrade.has(token+'@g23')`：`levelsFromObservation(d)`；`_lastGrade.set(token+'@g23', {grade:d.grade, reasons:d.gradeReasons||[], version:d.gradeVersion||this._version, ruleset:'g23', unhealthyGrades:unhealthy, levels, buckets, anchors})`；
  - 异常 catch → warn 按无历史继续。
- `_runJev(state, questions)`（L1916-1935）：`timeoutMs` Promise race；超时 resolve `{ok:false, kind:'timeout'}`；迟到日志丢弃；错误 `{ok:false, kind:'error', error}`。
- `_writeRow(token, meta, pull, mapped, raw, context, derived)`（L1938-2034）：
  - `if (!this._persist) { stats.persistSkipped++; return; }`；
  - `promptKey = ${token}\0${this._version}`；`isFirst = !_promptWritten.has(promptKey)`；
  - `buyBnb/sellBnb = Σ pull.rows (trade_type==='buy' ? buy : sell) bnb_amount||0`；
  - `digest` 字段（L1950-2007 全键；**观测存档口径**）：
    `tickCount: pull.anchorTickCount, capped: pull.capped, watermark: pull.watermark, quoteToken: pull.quoteToken || null, buyBnb: Number(buyBnb.toFixed(4)), sellBnb: Number(sellBnb.toFixed(4)), phenomena: mapped.phenomena ?? null, extLevels: mapped.extLevels ?? null, activityLevel: mapped.activityLevel ?? null, bundledDominance: mapped.bundledDominance ?? null, abnormalBehavior: null, anchors: mapped.anchors ?? null, grade: mapped.grade ?? null, gradeReasons: mapped.gradeReasons ?? null, gradeVersion: mapped.gradeVersion ?? null, anchorSellCount: mapped.anchorSellCount ?? null, strongbackerLike: _strongbackerLike.has(token) ? 1 : 0, activity: { ticksPerMin, avgTradeBnb, maxGapSec, idlePct, spanSec, tickCount, buyMedianBnb, throughputBnbPerMin, maxDrawdownPct, nearSegTickN, nearSegTicksPerMin, nearSegBuyMedianBnb, nearSegBnbPerMin, nearSegMaxGapSec, nearSegBuyN, nearSegSellN, nearTail10TickN, nearTail10BnbPerMin, nearPre20BnbPerMin, nearTail5TickN, nearTail5BuyN, nearTail5BuyBnb, nearTail10SellWallets, actWeightedThroughputBnbPerMin, nearPre10GapSec, nearPre10Wallets, level: derived.activityLevel ?? null, cv: derived.activityCv ?? null, uneven: derived.activityUneven ?? null }`（各值 `derived.k ?? null`）。
  - row 字段（L2008-2024）：`token_address: token, platform: meta.platform || null, question_version: this._version, verdict: mapped.verdict ?? 'observed', cheat_prob: null, pattern_type: null, answers_raw: raw ? {answers: raw.answers, model: raw.model || null, usage: raw.usage || null} : null, jev_prompt: raw && isFirst ? raw.state : null, snapshot_digest: digest, anchor_tick_count: pull.anchorTickCount, fail_reason: mapped.failReason || null, source_experiment_id: context.experimentId || null`；
  - insert 到 `cheat_detection`；`if (raw && isFirst) _promptWritten.add(promptKey)`；`stats.rowsWritten++`；异常 → `stats.writeFailed++` + `_log('error', '落库失败（行丢，loud 留痕）...')`（**不抛**）；**DDL 红线**：`cheat_detection.verdict` CHECK 域须含 `'observed'`（新部署 DDL 先于代码）。
- `_normalizeMeta(token, tokenMeta, pull, createMeta=null)`（L1868-1884）：`{address: token, symbol: tokenMeta.symbol||null, name: tokenMeta.name||null, platform: tokenMeta.platform||null, quoteToken: pull.quoteToken||null, createdAt: tokenMeta.createdAtMs ? new Date(tokenMeta.createdAtMs).toISOString() : (tokenMeta.createdAt||null), totalSupply: tokenMeta.totalSupply ?? null, creatorAddress: tokenMeta.creatorAddress || (createMeta && createMeta.creator) || null, createTxHash: (createMeta && createMeta.txHash) || null}`。
- `_loadCreateMeta(token)`（L1891-1913）：`_createMetaCache` 率先命中；查询 `wss_events` select payload `.eq('token_address', token).eq('kind','token_create').limit(1)`；`p = data[0]?.payload`；`out = {creator: p.creator || null, txHash: p.txHash || p.tx_hash || null}`；try/catch 吞错（fail-open `{}`）；缓存 `out`（包括空 `{}`，token 级终身）。
- `_actFrontChain`（Jev 版 L520-658，**停用**）：`_ensureLlm` → fail 冷却 → `_pullTicks` → minTicks → `_loadCreateMeta`/`_normalizeMeta`/`buildSnapshotFromRows`/`buildCheatState` → `_stageAth/_stageCold` → `evaluateStallRestart` → `buildActFrontQuestions`（缓存回填）→ Jev 3 题 timeout race → `readActivityLevel/readStallBurst/readPhenomenon(wash_pair)`（异常 fail-open `read_error`）→ `act` 缺席 → assessed path `fail_open`；`actFrontRoute(...)`；返回 assessed 带 `stageCold/athVsLaunchPct`（灰度开时）与 `stallRestart`（act=low 时）。`_actFrontInflight` join / awaitMs race 同款（超时 `timeout_fail_open` + `actFrontRouted.fail_open++`）。**统计**：Jev AF 链读档成功后 L632 会 `stats.analyzed++`（与 cheat `_chain` 同计数，影响 Jev v1 观测，不迁）。
- `_test_cheat_detection_service` 200 断言覆盖 A/B/C/D/D5/D6/D7/D8/D9/D10/E/F/G/H/Z/Z2 + W/Y；`_test_cheat_gate_engine` 181 断言覆盖 A/A9/B/C/D/E/F/G/H（含 CD379 豁免/清理/迟到/清仓/FA 45→49 键投影/反证）。

### 9.7 活跃度豁免与不豁免纯判定（**v2 CF1 因 grade 恒 healthy 不可达；仍全量迁移并对拍**）

- `_isActivityExempt(bucket)`（L804-806）：`!!bucket && this._activityExemptLevels.size > 0 && this._activityExemptLevels.has(bucket)`。
- `_isStallBurstExempt(levels, anchors)`（L853-864）：`if (!levels) return false; if (levels.stallBurstWave !== 1) return false;`（**严格 1**；null/缺席不豁免）；`an = anchors || {}`；`winNet = an.burstWaveNetBnb; if (typeof winNet === 'number' && winNet < 0) return false;`；`net = an.burstWaveWalletNetBnb; if (typeof net === 'number' && net < 0) return false;`；否则 true（**CD398 流向硬腿；null/undefined 容缺；0 不拒**）。
- `_exemptDeniedReason(levels, anchors)`（L982-1045，**臂序严格**）：
  1. `if (!levels) return null;`；`lv(k) = levels[k] == null ? 0 : levels[k]`（缺席/断代=none）；
  2. `if (lv('washPair') >= 3) return 'wash_pair';`（washPair strong；Node 实测 3→wash_pair）；
  3. **CD400 dump_no_absorption**：`typeof an.nearDumpQualBlocks==='number' && >=1 && typeof an.nearDumpMinAbsorbBnb==='number' && < 0.05` → `'dump_no_absorption'`（严格 <0.05；恰 0.05 实测 null）；
  4. **CD403 dump_low_absorption**：`nearDumpQualBlocks >=1` ∧ `nearDumpWorstSellers >= 8 (DUMP_RATIO_MIN_SELLERS)` ∧ `nearDumpMinAbsorbBnb number` ∧ `nearDumpWorstSellBnb number && >0` ∧ `nearDumpMinAbsorbBnb / nearDumpWorstSellBnb < 0.3 (DUMP_LOW_ABSORPTION_RATIO)` → `'dump_low_absorption'`（实测 0.29/1 → 命中；0.3/1 恰线 → null）；
  5. **CD401 burst_exit_sell_pressure**：`lv('stallBurstWave') === 1` ∧ `typeof an.burstWaveSegSellPct === 'number' && >= 30` ∧ `typeof an.burstWaveSegSellBnb === 'number' && >= 0.3` → `'burst_exit_sell_pressure'`（实测 sbw0 不命中；sbw1 30%/0.3 命中；29.9% null；**只读 CD407 burst 流量簇三键**，旧 `burstExitSeg*` 纯观察）；
  6. **CD405 burst_bundled_wave**：`typeof an.burstWaveBundleMaxWallets === 'number' && >= 7 (BURST_BUNDLE_MIN_WALLETS)` → `'burst_bundled_wave'`；或 `typeof an.burstWaveBundleAdjPairSum === 'number' && >= 7` → 同码（**不限 sbw**；实测 max 7 命中、6+adj7 命中）；
  7. 否则 `null`（pump/holdings 臂已移除）。
- `_isCheatBurstExempt(levels, anchors)`（L1069-1071）：`_isStallBurstExempt(levels, anchors) && !_exemptDeniedReason(levels, anchors)`。
- `_isCheatExemptEligible(bucket, levels, anchors)`（L1082-1086）：`actHit = _isActivityExempt(bucket); if (actHit && bucket === 'ultra' && !_isCheatBurstExempt(levels, anchors)) return false; return (actHit || _isStallBurstExempt(levels, anchors)) && !_exemptDeniedReason(levels, anchors);`
  - Node 实测 eligibility 矩阵：`low sbw0 false / low sbw1 true / mid sbw0 false / mid sbw1 true / high sbw0 true / high sbw1 true / ultra sbw0 false / ultra sbw1 true`；`ultra+sbw1+wash3` (exemptDeniedReason 拦) → false；`mid sbw1+burstWaveNetBnb:-1` → false（流向硬腿）。
- `_applyActivityExempt(res)`（L1105-1164，**四个出口统一变换**：入口 blocked/sticky、chain result、timeout late 包）：
  - `if (!res || _activityExemptLevels.size === 0) return res;`
  - `if (res.grade !== 'cheat' && res.grade !== 'unhealthy') return res;`
  - `act = res.buckets && res.buckets.activityLevel; actHit = _isActivityExempt(act); stallBurst = _isStallBurstExempt(res.levels, res.anchors); if (!actHit && !stallBurst) return res;`
  - `denied = _exemptDeniedReason(res.levels, res.anchors); if (denied) { stats.exemptDenied++; 细分计数 dumpAbsorbDenied/dumpRatioDenied/burstSellDenied/burstBundleDenied++; return {...res, exemptDenied: denied}; }`（原判保持）。
  - **CD410 sell_driven_activity 成色腿**（仅 `actHit && res.anchors`）：
    - `preCold = typeof an.burstPreSegBnbPerMin==='number' && typeof an.burstPreSegTicksPerMin==='number' && an.burstPreSegBnbPerMin < 0.5 (SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN) && an.burstPreSegTicksPerMin < 6 (SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN)`（线值来自 `factor-pre-buy-check.js` L5097-5098 单源 import）；
    - `segBuy = an.burstExitSegBuyBnb; segSell = an.burstExitSegSellBnb;`
    - `if (preCold && typeof segBuy==='number' && segBuy > 0 && typeof segSell==='number' && segSell / segBuy >= 3 (SELL_DRIVEN_EXIT_SELL_BUY_RATIO)) { stats.sellDrivenDenied++; return {...res, exemptDenied:'sell_driven_activity'}; }`
    - **Node 实测浮点边界**：`segSell=0.3, segBuy=0.1` → `0.3/0.1 = 2.9999999999999996 < 3` → **不拦**（返回 healthy + `exempt:{code:'activity_high', originalGrade:'unhealthy'}`）；`segSell=0.3001` → `3.0009999999999994 >= 3` → `exemptDenied:'sell_driven_activity'`。必须复刻 IEEE 除法（不得用固定小数/小数高精度比较）。
    - 作用域：代码条件为 `if (actHit && res.anchors)`，`stallBurst` 不阻止该检查；若 `actHit` 与 `stallBurst` 同时成立且形状命中，仍返回 `exemptDenied:'sell_driven_activity'`（Node 实测：`grade:'unhealthy', buckets:{activityLevel:'high'}, levels:{stallBurstWave:1}, anchors:{burstPreSegBnbPerMin:0.4, burstPreSegTicksPerMin:5, burstExitSegBuyBnb:0.1, burstExitSegSellBnb:0.31}` → `exemptDenied:'sell_driven_activity'`）。仅 `actHit` 为假（纯 `stallBurst` 准入）时该腿不执行。
    - **⚠ 经 service 不可达（B2/Node 端到端实测）**：`burstPreSegBnbPerMin/TicksPerMin` **不在 `levelsFromObservation` 57 键白名单**（§6.2 丢键表）；service 的四个出口（`_chain` → `levelsFromObservation(obs)`、`_stickyResult`/`_blockedResult` 取 `_lastGrade`、`_bootstrapHistory` 恢复）都只带 57 键 anchors → **`_applyActivityExempt` 的 `sell_driven_activity` 腿在经 service 路径恒不可达（`preCold` 恒 false）**；只有直接传完整 90 键 anchors（纯函数调用/测试 H 直接注入）才可触发。Node 端到端探针：18 行夹具（t0 15 笔不同钱包各买 0.01，t100 买 0.03，t161 买 0.1，t162 卖 0.4）→ derived `buyN=17, routerEntryBuyPct=0, burstPreSegTicksPerMin=1, burstPreSegBnbPerMin=0.03, burstExitSegBuyBnb=0.1, burstExitSegSellBnb=0.4, burstExitSegSellPct=80, burstLastGapSec=61`；`gateBuyPoint` 端到端 → `{status:'analyzed', grade:'healthy', reasons:[{level:'unhealthy', code:'N_no_retail_entry0.0'}], exempt:{code:'activity_high', originalGrade:'unhealthy'}}` 且返回 `anchors` 无 `burstPreSeg*`；同一结果换完整 anchors 直接 `_applyActivityExempt` → `exemptDenied:'sell_driven_activity'`。**Rust 逐位复刻该不可达性，不得把 `burstPreSeg*` 加回 57 键**；fixture 双路径锁两结果（§13 #10）。
  - **CD391 ultra_cheat 收紧**：`if (res.grade === 'cheat' && actHit && act === 'ultra' && !_isCheatBurstExempt(res.levels, res.anchors)) { stats.ultraCheatDenied++; return {...res, exemptDenied:'ultra_cheat'}; }`；
  - 豁免成功：`stats.activityExemptions++; if (stallBurst) stats.stallBurstExemptions++; code = actHit ? 'activity_' + act : 'stall_burst'; return {...res, grade:'healthy', exempt: {code, originalGrade: res.grade}}`。
  - Node 实测矩阵（默认 `activityExemptLevels=['high']`）：
    - `cheat high` → healthy `{code:'activity_high',originalGrade:'cheat'}`；
    - `cheat ultra` → cheat（无 exempt）；
    - `cheat ultra + sbw1` → healthy `{code:'stall_burst',originalGrade:'cheat'}`；
    - `cheat high + wash3` → cheat `exemptDenied:'wash_pair'`；
    - `cheat high + sbw1` → healthy `activity_high`；
    - `unhealthy high` → healthy `activity_high`；
    - `unhealthy high + nearDump(1,0.04)` → unhealthy `exemptDenied:'dump_no_absorption'`；
    - `unhealthy low + sbw1` → healthy `stall_burst`；
    - `unhealthy mid + sbw1 + burstWaveNetBnb:-0.1` → unhealthy（无 exemptDenied 键；资格在 `_isStallBurstExempt` 被流向腿否）；
    - `unhealthy high + sbw1 + segSellPct30/segSellBnb0.3` → unhealthy `exemptDenied:'burst_exit_sell_pressure'`；
    - `unhealthy mid + sbw1 + bundleMax7` / `adj7` → unhealthy `exemptDenied:'burst_bundled_wave'`；
    - `unhealthy mid + sbw1 + nearDumpRatio`（sellers8,absorb0.29,sell1）→ unhealthy `exemptDenied:'dump_low_absorption'`；
    - `unhealthy high + segBuy0.1/segSell0.3` → healthy activity_high（浮点边界）；
    - `unhealthy high + segBuy0.1/segSell0.3001` → unhealthy `exemptDenied:'sell_driven_activity'`；
    - `res.buckets.activityLevel='low'` 且非 burst → 不豁免（原判；默认豁免集只 high）。
- 引擎清仓/拉黑联动接口（M5，**非本模块实现**）：`AbstractTradingEngine._cheatGateHardReject(tokenAddress, token, signalId, reasonCodes, nowMs = Date.now(), res = null)`（L2035-2047）**顺序/文案逐字**：① `if (res) await _updateSignalMetadata(signalId, { cheatCheck: this._cheatGateInfo(res) })` → ② `this._cheatBlockedTokens.add(tokenAddress)` → ③ warn `🚫 作弊盘门拉黑 | ... [${reasonCodes}]` → ④ `await this._cheatExitPosition(tokenAddress, 'cheat 判定', nowMs)` → ⑤ `await _updateSignalStatus(signalId, 'failed', { message: \`作弊盘门拒买: cheat [${reasonCodes}]\`, reason: 'cheat_gate_cheat' })` → 返回 `{pass:false, reason:\`作弊盘门拒买（cheat 拉黑+持仓清仓联动 [${reasonCodes}]）\`}`；`_projectCheatFactors`（L3029-3040）：`FA.setCheatFactors(tokenAddress, {grade, unhealthyGrades, blocked, levels, anchors, strongbackerLike, codeLevels})`；`_cheatExitPosition`（L3049+）走 `_emitSellSignal` 全清链；`_cheatGateLateConsume`（L2594-2609）：迟到包若 `unblocked===true` 解除引擎 Set；投影；grade cheat → 引擎 Set add + `_cheatExitPosition`；`FourMemeWssTradingEngine` 信号链首有拉黑双源短路（`_cheatBlockedTokens.has || service.isGateBlocked`）；`_cheatGateEvaluateBinary` recheckCondition 评估（fire 因子表；异常按假 warn）→ opts.forceRecheck，`markCheatGateEvaluated(tokenAddress, vsLaunchAtFire)` 重锚 almost_launch 窗（`ALMOST_LAUNCH_PCT=10`，FA L1128；`priceBackToAlmostLaunch = min <= 10 ? 1 : 0`，无锚 null；`preCheatResult = _cg.grade ?? null`）。**v2 因子路径不进入此状态机**（`_test_factor_responders` F/G 锁：零投影、零重锚、零拉黑、零清仓、零 unblocked）。
- `alwaysRecheck`（gate.alwaysRecheck）：v1 下 `_force` 绕过 blocked/sticky 秒回真调重判，计数 `stats.alwaysRechecks`（**与 `opts.forceRecheck` 分账**）；v2 因子路径不计数（`_test_factor_responders` F1 实测 alwaysRechecks=0）。

### 9.8 FA 投影键来源与计数（实测）

FA `_buildFactorMap` 作弊段（`FourMemeFactorAggregator.js` L11858-12026）与 CD381 重检段（L12028-12052）：
- **`factors.cheat* = 56 键**（Node 源码扫描去重：57 个赋值中 56 个 `cheat` 前缀 + `bpHolderConcentration`）：
  - grade 3：`cheatGrade`（`_CHEAT_LEVEL_SCORES.grade[_cg.grade] ?? null`）、`cheatUnhealthyGrades`（`_cg ? (_cg.unhealthyGrades ?? 0) : 0`）、`cheatBlocked`（`_cg && _cg.blocked===true ? 1 : 0`）。
  - shadow 2：`cheatWashPairCodeLevel`、`cheatInsiderSupplyCodeLevel`（`_cg.codeLevels.*.level ?? null`）。
  - levels 16 读自 `_lv`：`cheatEqualAmountSplit, cheatCoordinatedSellBack, cheatCreatorFrontRun, cheatSellDispersion, cheatStallBurstWave, cheatAmountTiering, cheatSameBlockBuyWave, cheatInsiderSupplySell, cheatSlowGrindPump, cheatWashPair, cheatHoldingsBalance, cheatBurstSpikeConcentration, cheatStrongBackerPressure, cheatActivityLevel, cheatBundledDominance, cheatAbnormalBehaviorRatio`。其中 **6 键当前恒 null**（`levelsFromObservation` 不产出 `creatorFrontRun/holdingsBalance/burstSpikeConcentration/strongBackerPressure/bundledDominance/abnormalBehavior`；`cheatHoldingsBalance` 等为存量条件串兼容键）。
  - anchors 34 个 `_an.*` 直读 + `bpHolderConcentration`（来自 `judgeHolderConcentration({posHolderCount: _an.posHolderCount ?? null, top1HoldCircPct, top1Top2HoldCircPct, top3HoldCircPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount}, factors.currentVsLaunchPct ?? null).level`）。anchors 读键（Node 源码扫描）：`cheatSameBlockHoldPct, cheatEqualBandHoldPct, cheatSameBlockHoldCircPct, cheatEqualBandHoldCircPct, cheatBuyerWalletCount, cheatWashPairCount, cheatWashPairSellPct, cheatWashPairBuyPct, cheatTop1HoldSupplyPct, cheatTop1HoldCircPct, cheatTop2HoldSupplyPct, cheatTop1Top2HoldSupplyPct, cheatTop1Top2FirstBuyGapSec, cheatClusterHoldSupplyPct, cheatT1PlusClusterSupplyPct, cheatBurstMaxGapSec, cheatBurstWaveBuyBnb, cheatBurstWaveWallets, cheatNoBuySellPct, cheatInsiderSellPct, cheatInsiderSellBuyPct, cheatInsiderSellWallets, cheatNoBuySellWalletsExCreator, cheatNoBuySellVolumePctExCreator, cheatSpikeBuyPctInBurst, cheatSpikeHoldPctAll, cheatAnchorBuySellRatio, cheatExactEqualBlockBuyPct, cheatMaxBlockBuyCount, cheatMaxBlockBuyPct, cheatMaxBlockPreGapSec, cheatSameAmountWalletPct, cheatCreatorPeakHoldSupplyPct, cheatRouterEntryBuyPct`（34）+ `bpHolderConcentration`。
  - `cheatStrongbackerLike`（`_cg.strongbackerLike === 1 ? 1 : 0`）。
- **CD381 重检 2 键**（L12028-12052）：`preCheatResult = _cgPc && _cgPc.grade ? _cgPc.grade : null`；`priceBackToAlmostLaunch`：无锚 null；有锚时当 `currentVsLaunchPct != null` 更新 `minVsLaunch = min(旧, vsL)`；`minVsLaunch != null ? (minVsLaunch <= 10 ? 1 : 0) : null`。
- 合计本模块语义来源 = **57 键（56 cheat* + bpHolderConcentration）+ 2 重检键 = 59 键**；`pointtype-arm-matrix.json` 中 cheat 相关 61（另 `cheatCrewBuyBnb`/`cheatCrewWallets` 来自 FA roster 段 L9685-9691，不属本模块）。
- **投影来源**：v1 引擎 `_projectCheatFactors` 传 `res.{grade,unhealthyGrades,blocked,levels,anchors,strongbackerLike,codeLevels}`，其中 `levels/anchors` 来自 `levelsFromObservation(obs)`（57 键白名单）；**v2 因子路径不投影**（`_cheatFactorOverrides` 保持 null → **本模块 59 键（57+2）= 56 null + 3 zero**：`cheatUnhealthyGrades=0`、`cheatBlocked=0`、`cheatStrongbackerLike=0`，其余 56 个 `cheat*`（含 `bpHolderConcentration`）=null；FA roster 2 键 `cheatCrewBuyBnb/Wallets` 另 0；`_test_factor_responders` G1、G4 锁）。
- **OPEN-QUESTION（实测缺口，33 丢键全表见 §6.2）**：
  1. `cheatRouterEntryBuyPct`：57 键无 `routerEntryBuyPct`，但 FA L12025 读 `_an.routerEntryBuyPct` → 经 service 投影恒 null（Node 实测 `obs.anchors.routerEntryBuyPct=5` → `lv.anchors` 无该键 → FA 恒 null）；Grade N 通道读 `obs.anchors` 原值不受影响。
  2. `bpHolderConcentration`：`judgeHolderConcentration` 入参 7 输入中 `posHolderCount`、`top1Top2HoldCircPct`、`top3HoldCircPct` **均不在 57 键** → 经 service 投影恒 null（`posHolderCount=null` 首行即 `{level:null}` 早退，另两键缺失被掩盖）；仅 direct `setCheatFactors` 注入完整 AN（`_test_cheat_gate_engine` D）可出数值；BP 快照的 `bpHolderConcentration` 路径走 `buy-point-snapshot` 自有 anchor，不依赖本 57 键。
  3. **BP67 `_cheatBurstForBp` 桥接丢键（Node 实测）**：引擎 L2064-2082 读 `info.anchors` 的 12 字段——4 个旧键在 57 内（`maxGapSec, burstWaveBuyBnb, burstWaveWallets, burstExitVsLaunchPct`）；8 个 additive 字段中 **7 个经 service 恒 null/undefined**（`burstLastGapSec, burstExitWaveBuyBnb, burstExitWaveWallets, burstSecSinceWaveEnd, burstWaveSellBackPct, burstWaveWalletAvgBnb, burstWaveWalletMedianBnb`），**`burstWaveWalletNetBnb` 在 57 内可用（负值保留，Node 探针 -0.3 保留）**；此外 burst 单段族丢的 `burstExitWaveFromDt/EndDt` 共 9 键不被 `_cheatBurstForBp` 读。BP state `[ANCHOR]` 对这 7 键只能回退旧键；**Rust 逐位复刻服务 57 键返回形状，不修 JS**（若 Lead 后续裁定修复，须单独立案并改 `_lastGrade`/FA/BP67 全链对拍）。

---

## 10. 边界与反例（来自测试与 Node 探针）

| 主题 | 反例/边界 | Node 实测结果 | 源/测试锚 |
|---|---|---|---|
| router 伪钱包 | GMGN 路由行 sender=null（trader=router）3 行 | 资金计 1.50 BNB/6 买；`walletCount=2`；`routerPct=60.00%`×4；`unresolvedSenderTickCount=3`；`top1BuyPct=40.00%`（分母含 router 1.50） | `_test_cheat_detection_lib` C |
| routerEntry 样本 | 买 6 笔 vs 15 笔 | 6→null；15 笔（3 笔 router）→20；14→null | 同上 C |
| 9 址扩录 | 第二址 `0x9689992f…8341` | 计入 `routerBuyN`/`viaRouter` | 同上 C |
| outlier 双口径 | 卖行 price_outlier=true 9.9e-7 | 资金 `totalSellBnb=0.10` 照计；`priceArc.ath=2.0e-9` 不被污染 | 同上 C |
| 等额尘门 | 0.0005×3 | 不入等额簇；0.05×3 入簇 `amt=0.05` | 同上 D |
| churn 边界 | 首买→首卖 59s / 60s / 无卖 | 仅 59s 计入（`<60` 严格） | 同上 D |
| 等额带捕获 | 0.33/0.3298/0.3302 跨块 | `equalClusters=[]`（四位精确口径空）；`equalBandHoldPct=9.0%` | 同上 D |
| 同块簇 null 钱包 | 3 笔 null wallet 同块 | `wallets=1`（Set 计 null 一项）、`walletCount=0` | Node 探针 §3.4.2 |
| 等额簇 null 钱包 | 3 笔 null wallet 0.05 | `wallets=1`、`walletCount=0` | Node 探针 |
| 全 0 gap | 同秒 2 tick | `spanSec=0, ticksPerMin=120, maxGapSec=null, idlePct=0` | Node 探针 |
| avg 分母 | 2 有效 dt + 1 dt=null 行（各 0.1） | `tickCount=2, avgTradeBnb=0.1, buyN=3` | Node 探针 |
| exact 等额舍入 | 0.06154 / 0.06155 同块两钱包 | `toFixed(4)`=0.0615/0.0616 → 0 簇 | Node 探针 |
| priceArc 零价 | 首行 price=0，次行 2e-9（flap） | `priceArc={first:0,ath:2e-9,athDt:1,last:2e-9}`；`athVsLaunchPct=0`（minRel=2e-9 floor）；`pumpStable=null`（有效价 2 点 <4） | Node 探针 |
| washPair 对称/去向 | 0.5×2卖 + 0.5×2买同块；1/1.02；1/1.03 | `washPairCount=3, sellPct=67.3333…, buyPct=66.2295…`（不 toFixed） | Node 探针 |
| postStall | gap 350s + 3 买 | `span=3, buy=0.6, buyers=3, fresh=66.7, eq=0, maxBlk=33.3` | Node 探针 |
| nearDump | 4 卖 0.2 同块 + 后续 0.02/0.03 买 | `qual=1, minAbs=0.05, worstSellers=4, worstSell=0.8, sec=8, sameBlkBuy=0`；`_exemptDeniedReason` 0.05 恰线不拦 | Node 探针 §3.4.12 |
| burst 单段 | 合成 8 行（gap40 → t60 波） | 见 §3.4.7 全键值；`judgeStallBurstWave='burst'` | Node 探针 |
| burst 出口孤笔 | `_win.length < 2` | **10 键** null（`burstExitWave{FromDt,EndDt,BuyBnb,Wallets}`、`burstSecSinceWaveEnd`、`burstWaveWalletNetBnb/SellBackPct/NetBnb/Avg/Median`）；`burstLastGapSec`/`burstExitVsLaunchPct`/`stallRestart*` 保留 | Node 探针 §3.4.7 |
| burst 纯卖窗 | `_win>=2` 无 BUY | `burstExitWaveBuyBnb=0`、`Wallets=0`、`EndDt=null`、`burstWaveNetBnb` 可为负；wallet 族 null | 源码核 |
| burst 全 null-wallet 买窗 | `_win>=2` 有 BUY 但钱包全 null | `FromDt=首行dt, EndDt=末买dt(61), BuyBnb=0.9, Wallets=0, burstWaveNetBnb=0.9`；仅 `burstWaveWalletNetBnb/SellBackPct/Avg/Median/SecSinceWaveEnd` null | Node 探针 §3.4.7 |
| baseMs=NaN | 首行 block_time 非法 + createdAt 缺失 + 后两行合法 | `dtBase='first_tick', dt=[null,NaN,NaN], spanSec=NaN, tickCount=2, ticksPerMin=NaN, avgTradeBnb=0.1, maxGapSec=null, idlePct=NaN, activityLevel='mid', activityCv=null, actWeightedThroughputBnbPerMin=NaN, throughputBnbPerMin=NaN, maxDrawdownPct=0, priceArc.athDt=null, pumpStablePoints=null` | Node 探针 §3.2 |
| pumpDumps | 全部 gap 0 / 锯齿 / 单点 | `[100×10,110,100,110,100]` → `{pumps:1,dumps:0,total:1}`（θ=0.07930）；`[100]` null；`[100,100,100]` `{0,0,0}`；ZERODAY `2/1` | Node 探针 |
| pumpStable 最少点数 | `PUMP_STABLE_MIN_POINTS=4` 只限制总点数 | ZERODAY `points=3` 子段（R²=0.983）；线性 5 点 → points=5/span40/r2=1/slope=60 | Node 探针 |
| state 格式化 | `0.009999` / `noBuySell` 展示 | `fmtBnb(0.009999)="0.0100"`；`fmtBnbFine(0.00009999)="1.0e-4"`；`fmtPrice(null)="?"` | Node 探针 |
| state 硬帽 | meta.name 30000 X | `promptChars=20048, truncated.hardCap=true`，前缀 `⚠（材料超 20000 字符预算...` | Node 探针 |
| mapper 严格 throw（三态） | `answers={}` / `answers=null` 或 `answers[id]=null` / 空 probabilities | `{}`→`TypeError: Cannot read properties of undefined (reading 'slice')`；`null`→**设计 Error**「`现象题 equal_amount_split 答案缺失或无概率分布: null`」；空 probabilities→`TypeError: Cannot read properties of null (reading 'bucket')`；`_activityLevel`/`_stallBurst` 空 probabilities 亦抛 `TypeError ... reading 'bucket'` | Node 探针 §5.2 |
| mapper 旧档 sbw | `strong`/`burst_suspect` | 返回 null（断代不映射） | Node 探针 |
| mapper argmax 平手 | `{none:.4,weak:.4}` | `none`（插入序先到） | Node 探针 |
| mapper 锚负数/NaN | `washPairCount:NaN, sellPct:-1, buyPct:Inf, pumpDumpPumps:-2` | 前三 null，`pumpDumpPumps=-2` 保留 | Node 探针 |
| grade 通道矩阵 | A/E/L/M/N 及降级 | A strong wash→cheat；pump+burst→unhealthy downgrade；E low→unhealthy；E low+cold79.9→healthy；E low+cold80→unhealthy；L insider moderate/noBuySell25→unhealthy L_insider_sell25；M ultra→unhealthy；N 9.9→unhealthy N_no_retail_entry9.9；N 10→healthy；N null→healthy | Node 探针 §6.3 |
| grade ruleset | g23NoSlowGrind/g23NoE/未知 | 见 §6.3；未知 throw 文案实测 | `_test_cheat_grade` |
| shadow judge | wash/insider 全分支 | 见 §7；`{}` → 两题 level null | `_test_cheat_shadow_judge` 22 |
| act judge 臂序 | 出货/衰减/密集/死寂/背景/时间/cap | 见 §8.2；`near_alive` 豁免非强制 cap；time_structure force 压 high→mid | `_test_act_judge` 32 |
| act judge sparse_dust | 覆盖步骤 2-3 不覆盖 coop_dump | `tpm=10, avg=0.01` + near_alive → low/sparse_dust；`sellWallets=12,t10BuyN=0,t10BuyBnb=0` + `tpm=10,avg=0.01` → **ultra/coop_dump**（步骤 1 早 return） | Node 探针 §8.2 / OPEN-QUESTION |
| sell_driven 浮点 | `0.3/0.1` | `2.9999999999999996 < 3` → 不拦；`0.3001/0.1` → 拦 | Node 探针 §9.7 |
| AF 路由 | 64 组合 | 完整规则/矩阵归 factor-checks §3.5 与 owner fixture（本 spec §8.4 只引用 service 调用契约） | `_test_act_front_gate` + `_test_stall_restart` D（factor-checks fixture 覆盖） |
| service 配置非法 | `activityExemptLevels` 非数组/非法元素 | 构造期 throw 精确文案（Node 实测） | `_test_cheat_detection_service`/`_test_cheat_gate_engine` |
| v2 因子门 | factorMode=true | `gateBuyPoint` → `{status:'analyzed', grade:'healthy', reasons:[], ..., model:'factor@CF1'}`；opts 全忽略；零拉数/零落表/**零 per-token 进程态（仅 stats.gateNoted/factorJudged/gateGraded/factorErrors 计数）**；异常 `{status:'fail',reason:'factor_error'}` | `_test_factor_responders` F |
| v2 AF prebuilt | 12 行快照，minTicks=6 | `{status:'assessed', act:'low', sbw:'none', path:'reject_low', version:'AF3', model:'factor@AF3', arm:'near_dead', trace:{...}}`；BP `_minTicks=100` 时 `insufficient_ticks` | Node 探针 §9.3 |
| prepareGateLayer 短路 | 无 pullTicks / null / partial / 少 tick | `insufficient_history/pullTicks_absent` / `ring_miss` / `ring_partial` / `insufficient_ticks`；自身零 DB——注入 `arbBotWallets`/预热完成时 `from()` 调用 0（首次未预载且未注入时第 11 步 `_loadArbBotWallets()` 会 await 一次查询，BP spec Q-BP-5） | `_test_gate_layer` B |
| mem miss 锚透传 | `pullTicks` 注入但 miss | `return this._pullTicksDb(token, anchorMs)`（透传 anchorMs；tail/head 两处 `.lte('block_time', iso)`） | Node/源码锁 §9.5 |
| CD410 service 不可达 | 18 行夹具端到端 vs 完整 anchors 直调 | `gateBuyPoint` → `healthy + exempt activity_high`（anchors 无 `burstPreSeg*`）；完整 anchors 直调 `_applyActivityExempt` → `exemptDenied:'sell_driven_activity'` | Node 探针 §9.7 |

---

## 11. 停用依赖隔离与默认投影

> Gate 0 已裁定：Jev v1 检测链（`llm/*`、`JevClient`、`cheat-questions.mjs`、题集版本路径）、叙事、GMGN、gang、OPB 不迁移。本模块仍须保留下列**默认投影/字段/失败语义**以保持 v2 现役与对拍兼容：

1. **Jev v1 驱动状态机（不迁）**：`CheatCheckService._chain` / `_actFrontChain` / `_ensureLlm` / `_runJev` / `_bootstrapHistory` 驱动的 sticky、blocked、inflight、awaitMs/late、alwaysRecheck、forceRecheck/recheckCondition、activity 豁免变换挂状态机出口等——**Rust 不实现 Jev 驱动**（也不引入 JevClient/`cheat-questions.mjs`/题集版本/LLM）。
   - **但下列现行 v2 active 服务 DB I/O 契约纳入迁移**（**纯规划/摘要/校验函数 + 注入 DB/clock/timer trait**，fixture 对拍；§9.5/§9.6/§13 #10 同口径）：`_pullTicks`（mem hit / miss 等待 + **`_pullTicksDb(token, anchorMs)` 透传 anchorMs**）、`_pullTicksDb`（tail/head 去重/权威锚=tail 行数/capped/watermark/quoteToken/查询计划）、`_shadowAudit`（对齐与 digest 纯函数；非阻断）、`_normalizeMeta`、`_loadCreateMeta`（查询形状 + token 级缓存 + fail-open `{}`）、`_writeRow`（row+digest 纯构建 + 注入 DB seam 插入契约，含 `persist:false → persistSkipped++`）；`_writeRow`/`_shadowAudit` 虽当前仅由 Jev `_chain` 调用，仍按注入 seam 迁移对拍（不实现其调用状态机）。`_pullTicksDb` 亦是 v2 非 prebuilt AF 链（`_actFrontFactorChain→_actFrontPull→_pullTicks` mem miss）的真实路径。
   - **纯判定函数全量迁移**：`actFrontRoute`（owner factor-checks §3.5）、`parseActivityExemptLevels`、`_isActivityExempt`、`_isStallBurstExempt`、`_exemptDeniedReason`、`_isCheatBurstExempt`、`_isCheatExemptEligible`、`_applyActivityExempt`、`stallRestart`（owner tpa-sell-gate §3.6.5）、`act-judge`、`gradeObservation`/`levelsFromObservation`、`strongbackerShapeHit` 照全量迁移并用 fixture 对拍（含 `activityExemptLevels` 非法值构造期 fail-fast；`judgeCheatFactor`/`judgeActFrontFactor*` owner factor-checks）。
2. **v2 因子代（现役）**：`judgeCheatFactor`（CF1 恒 healthy，但 `gradeObservation`/`levelsFromObservation` 真运行）、`judgeActFrontFactorFull`（AF3 真判档）、`judgeActFrontFactor`、`buildFactorObservation`、`factorModel` 版本串 (`factor@CF1` / `factor@AF3`) 必须逐字一致（owner `factor-checks.md` §3，本模块只消费形状）。v2 下 **FA cheat 键不投影**：本模块 59 键 = **56 null + 3 zero**（`cheatUnhealthyGrades=0`、`cheatBlocked=0`、`cheatStrongbackerLike=0`，其余 56 `cheat*`（含 `bpHolderConcentration`）null；roster 2 键另 0）；`preCheatResult=null`、`priceBackToAlmostLaunch=null`（无锚 fail-closed；条件串须带 `IS NULL` 臂——但 v2 策略包实际无引用）。`cheat_detection` 不落 v2 行（`_writeRow` 纯构建仅契约对拍）。
3. **停用题/键（保留空投影、不得删键）**：
   - `creator_front_run`（D3.74）→ 输入忽略、`levelsFromObservation` 不产 `creatorFrontRun`；FA `cheatCreatorFrontRun` 恒 null。
   - `holdings_balance`（D3.72）→ FA `cheatHoldingsBalance` 恒 null；`strong_backer_pressure`（D3.74）→ `cheatStrongBackerPressure` 恒 null；`burst_spike_concentration`（D3.76）→ `cheatBurstSpikeConcentration` 恒 null（尖刺两锚仍在 anchors）；`abnormal_behavior_ratio`（D3.77）→ `cheatAbnormalBehaviorRatio` 恒 null（digest 键 `abnormalBehavior:null` 保留）；`bundled_trade_dominance`（D3.74）→ `bundledDominance` 恒 null（`BUNDLED_LEVELS` 仍导出）；`famous` 门（G20/CD416）→ `famous*` 锚仍在 snapshot（BP 原料）但 grade 零消费、FA 无投影；`D/J/G/R` 通道退役（只留 `A/E/L/M/N` + A 降级豁免 + 豁免/denied 链）。
   - 旧 condition 兼容键 `cheatRealParticipation` 严禁残留（`_test_cheat_gate_engine` 锁）。
4. **默认关闭服务/配置**：`enabled` 缺省 false → `gateBuyPoint`/`evaluateActFront` 返回 `{status:'disabled'}` 零链路；`memSource.enabled` 缺省 false、`auditShadow` 默认 true；`gate.actStageColdExempt` 缺省 false；`gate.activityExemptLevels` 缺省 `['high']`（CD409）；`persist` 缺省 true；`backtest.signalGateReal` 时引擎注入 `persist:false`（回测隔离：不写表、不读生产 bootstrap 行，进程内粘滞照常——Rust 若只做 v2 无粘滞，只需保留 config 校验）。
5. **回测现役因子代零 Jev**：`BacktestEngine` 有 `_runBuyEvaluation`（L1097/L2901）且同时保留统一门层与原四挂点（L3169 起）——**现役因子代包**（`_packFactor` → `factorMode=true`/`_gateLayerUnified=true`）回测零 Jev：`_gateLayerPullTicks` 来自 tick 索引（memPullTicksFromIndex），`prepareGateLayer` 同一纯函数，`cheatCheck≠skip` 调 `gateBuyPoint`（CF1 healthy），不写 FA 投影、不落 `cheat_detection`、零清仓/翻案。**v1 回滚包**（modules 非因子代）在 `signalGateReal=true` 下仍会构造 Service 并走 Jev `_cheatGateEvaluateBinary`/`_actFrontGateEvaluate`（persist:false）——**v1 回滚基线不在本次迁移验收范围**，运行时消费入口按 `backtest-engine.md` §2.7 / `point-type-routing.md` r3 规则 fail-fast（`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` / `Jev v1 module excluded by Gate 0`）；纯 `module_registry` 解析保真保留 v1 oracle（factor-checks Q4）。`PreBuyCheckService` legacy 不迁移（`active-surface.md` 表；本模块不引用它）。
6. **依赖边界**：本模块依赖 `richer-core::{routers, fa_shared_constants, cheat_level_scores, launch_price, jsnum}`；引用 `factor-pre-buy-check.js` 仅两个常量 `BURST_CONTEXT_PRESEG_MIN_BNB=0.5` / `BURST_CONTEXT_PRESEG_MIN_TICKS=6`（`SELL_DRIVEN_PRESEG_*` 线值单源，Rust 侧应下沉 `richer-core` 或 `richer-analysis::cheat_service::types` 单点，勿复制字面量）；不依赖 narrative / Jev / gmgn / OPB / gang / portfolio / collector（memSource 行环由 M5 注入 trait）。
7. **Node/运行时环境**：`_test_cheat_mem_pull_ticks.cjs` 本地运行在构造 collector 时因 ethers 配置缺失抛 `UNCONFIGURED_NAME`（需环境 `.env`/RPC 配置），非逻辑失败；Rust 单测不得依赖 collector 构造——用纯行环夹具或抽离 `pullTokenTicks` 纯逻辑（collector 归 `richer-collector` spec）。

---

## 12. 测试锚总表（全部本地纯函数/内存桩，无 DB 无网络）

| 测试文件 | 断言/结果（Node 实测） | 覆盖节 | 备注 |
|---|---|---|---|
| `test/_test_cheat_detection_lib.cjs` | 660 断言，通过 | A ZERODAY 66-tick 全键 / B 截窗+乱序 / C router/outlier / D 等额尘门/churn/dt 退化 / E state builder / F mapper 观测组装 / G 活跃度数值族 / H `anchorCountAt` / I famous 锚 | 最重锚；含事故现场反证 |
| `test/_test_cheat_grade.cjs` | 142 断言，通过 | G24 版本；A 八主判/降级/尖刺退役；B/C/H/I/J/D/F/G/E/K/L/R/M/N 各通道与退役反证；优先级/容缺；42 票黄金集 28/42 + 14 偏差逐字；T217/T225 规则集；G23 阶段前提；`CHEAT_LEVEL_SCORES`/`levelsFromObservation`/`scoreLevel` | 改规则须重裁黄金集 |
| `test/_test_cheat_shadow_judge.cjs` | 22 passed | A wash 8 例 / B insider 11 例 / C 总入口+桶序 | |
| `test/_test_act_judge.cjs` | 32 通过 / 0 失败 | A 版本+证据门；B 低档五正例；C 四臂+高/超高；D 反锚；E 抬档/时间结构；F 锚缺席；G sbw 11 例 | 改线值/判序必跑 |
| `test/_test_stall_restart.cjs` | 73 passed | A 六腿边界/null；B 快照九键真实夹具（中文房间/铁匠命中、否决六张、无静默全 null、state 零变化）；C FP 门端到端；D AF `restart_exempt` 纯函数+引擎+service；E 版本钉/源码锁 | 大夹具内嵌；E `FACTOR_PREBUY_VERSION` 断言随版本演进（现 FP183） |
| `test/_test_act_front_gate.cjs` | 74 断言，通过 | A `actFrontRoute`；B AF 题集；C `evaluateActFront` 分流/故障；D 引擎灰度/分流；E FP N 通道升格撤回；F T205 阶段前提；G 因子代 AF 门 | Jev 部分用内存桩 |
| `test/_test_factor_responders.cjs` | 136 通过 / 0 失败 | A 版本/来源；B AF 因子判定；C cheat 精简代；D BP 因子答案；E2 派生包；F service 因子模式（F1-F8 零 Jev/零拉数/零态/失败 fail-open/AF)；G 引擎挂点集成+接线锁；H 零依赖锁 | 引用 `factor-responders`、`CheatCheckService`、`BuyPointCheckService`、`AbstractTradingEngine`、FA |
| `test/_test_gate_layer.cjs` | 120 通过 / 0 失败 | A FP 纯函数层；B service 层统一取数（B1-B6，`prepareGateLayer` 全契约/短路/零 DB/prebuilt≡旧入口/arm+trace）；C 决策核穷举对拍；D 引擎编排器 + fpRetry 重评 | 门层接口权威锁 |
| `test/_test_cheat_detection_service.cjs` | 200 断言，通过 | A enabled；B 首析全链；C minTicks；D 粘滞；D5 forceRecheck 翻案；D6 burst 臂；D7 dump 承接；D8 出口卖压；D9 捆绑承接比；D10 burst 捆绑收割；E 满帽；F 失败；G bootstrap 三态；H join/落库失败/接线锁；Z `gateBuyPoint` 分级门（A/E/L/M/N + 锚精确值 + 尖刺 + D3.35 四键）；W 退役反证；Y anchorMs/persist:false；Z2 CD393 截窗退役 | 用内存 DB/LLM 桩 |
| `test/_test_cheat_gate_engine.cjs` | 181 通过 / 0 失败 | A 条件表达式挂点；A9 上下文合并；B 迟到；C 清仓；D FA 投影 45→49 键（含 `cheatRouterEntryBuyPct` 直接注入口径）、`preCheatResult`/`priceBackToAlmostLaunch`、锚 API、事故反证（Set 探针）；E 源码锁；F CD379 豁免；G CD389 alwaysRecheck；H CD410 成色腿 | |
| `test/_test_cheat_mem_pull_ticks.cjs` | 本地 exit=1（环境：collector 构造 ethers 缺 RPC → `UNCONFIGURED_NAME`；非逻辑断言失败） | A 三 collector 行环（50/3400/3200/4000 行、同引用、清扫 59/61min、partial、A14 RING_IDLE_MAX_MS=60min）；B service 双源（B1-B7 mem hit/miss/settle/shadow 五情形）；C 引擎 `_cheatRingPull`；D 源码锁/config 默认 | 需 `.env`/RPC 环境或拆纯逻辑；Rust 不依赖 collector 构造 |
| `test/_test_cheat_crew_roster.cjs` | 17 通过 | FA `cheatCrewBuyBnb/Wallets` roster（非本模块，但同作弊域）；A 现场；B 卖腿不计；C 0 语义；D defer；E 乱序；F 探针；G loader；H 大小写；I 源码锁 | 归 richer-fa roster spec；本 spec 仅在 FA 投影说明中引用 |
| `test/_test_cheat_market_reset.cjs` | 20 断言，通过 | CD393 截窗退役后 BP 侧 `minVsLaunchPct` 口径锁 + 平台常量锚 | 归 buy-point/launch-price；本模块确认 `marketResets/resetInsufficientRejects` 恒 0 |
| 其他间接锁 | `_test_gate_layer`、`_test_backtest_trigger_factor_subset`、`_test_factor_gate_categories`（C8/D8d 信号页/门层源码锁） | 涉及 `gate-layer` / 信号页渲染契约（M5/M6） | **`_test_factor_gate_categories` 基线红：124 通过 / 6 失败**（A2 键序 + C1/C2/C4 门数硬编码 + D1 PT333 快照陈旧，见 factor-checks §0.4）；**不得作为全绿验收门**（回归实现不得混入这 6 条既有断言） |

`scripts/cheat-detection/`：`lib.mjs`（`loadAndValidateFixtures` / `interpret` / `anchorCountAt` / `buildCase` 等纯函数，anchor 必填、caseId `CD<n>`、token×anchor 唯一）；`replay.mjs`（零配额观测重放，读 `data/` 存档与 `fixtures.json`）；`run.mjs`（182 跑真调 Jev 的回归 runner，不迁移进运行时）。`fixtures.json` 366 例；`fixtures/zeroday-66.json` 唯一 tick 夹具；`data/cheat-grade-golden-42.json` 42 例规则回归。

---

## 13. Fixture 需求（Rust 对拍清单，零 DB）

建议目录 `rust/fixtures/analysis/cheat-analysis/`（由录制脚本从基线 commit 生成，编码规则同 `core-pure-modules.md` §13.0.1：缺失键 vs null/undefined、`$jsNumber`/`$jsUndefined`/`$jsThrow`；数组序敏感；浮点 abs/rel ≤1e-9；非浮点逐位）。**每个 fixture 记 `op`、`sourceTest`、`input`、`expected`、`jsOnly`（如需）**：

1. **`snapshot_zeroday_66.json`**（核心）：输入 = `scripts/cheat-detection/fixtures/zeroday-66.json` 的 `rows` + `tokenMeta`（注意 `rows` 字段名与 DB 同形；可复用录制器转换）；输出 = `snapshot`（含 `ticks` 15 字段、`wallets` 12 字段及其顺序、`anchor`、`dtBase`、`capped`）+ `derived` 全 **182 键** + `stale`? 无需 state 同文件（分开）。另录 `shuffled` 输入 → 同 `derived`（乱序收敛）。
2. **`snapshot_micro_cases.json`**：逐项小夹具（全部 Node 实测录制）：
   - router/伪钱包/outlier/证据洞（C 夹具：top1 40.00、routerPct 60.00、routerBuyN 4、walletCount 2、unresolved 3、ath 2e-9）；
   - 15 笔恰界 routerEntryBuyPct=20 与 14 笔=null（9 址第二址）；
   - 等额尘门 0.0005×3/0.05×3、churn 59/60/无卖、等额带 0.33±0.2（equalClusters=[]、equalBandHoldPct=9.0）；
   - 同块/等额 null-wallet `wallets=1`；
   - 全 0 gap `maxGapSec=null, tickCount=2, ticksPerMin=120`；dt=null 行 avg 分母；dt 1.5s 取整 2；
   - exact 等额 toFixed(4) 0.06154/0.06155 → 0；
   - `priceArc` zero/outlier；`athVsLaunchPct` floor×minRel；`pumpStable` 线性 5 点 (5/40/1/60/0.8/0)、ZERODAY 3 点子段、flat 全 0/`r2=null`；
   - `countPumpDumps` 表（null/0/锯齿/opts 覆盖）；
   - washPair 贪心/带宽边界/未舍入输出；
   - burst 合成 8 行（**钱包分配见 §3.4.7**：d/e/f，全键值）+ 出口孤笔（`_win<2` → **10 键** null）+ 纯卖窗（`buy=0, netBnb<0, EndDt=null`）+ **全 null-wallet 买窗**（`EndDt=61, BuyBnb=0.9, Wallets=0, NetBnb=0.9`，wallet 族 null）+ launch 地板低开票；
   - nearDump 0.05 恰线、ratio 0.3 恰线；
   - postStall 350s + fresh 66.7；**无段内买入**（`span` 算、`buy=0/buyers=0`、其余 **3** pct 键 null）；
   - **`baseMs=NaN`**（首行 block_time 非法 + createdAt 缺失，后两行合法；`$jsNumber` NaN 编码 `[null,NaN,NaN]` 及 §3.2 派生子集）；
   - stallRestart 九键（snapshot 侧字段值；`evaluateStallRestart` legs/fail 归 tpa-sell-gate owner）。
   - 每个用例同时录 `spike*`/`famous*`（注入 famousRoster Set 的合成样例，含 null/空集/命中/跟单 60s 边界/dominance 50/25 恰线）。
3. **`state_builder.json`**：ZERODAY state 逐字全文（promptChars=8942）；合成单 tick（六段全、fmt 边界 0.009999/0.00009999/null price/UNRESOLVED*/OUTLIER/CREATOR/quote 注记/first_tick 警告/capped 权威锚 `anchorTickCount=20` 行 30）；400 tick 截断（ticks true，300 行，声明）；50 wallets 截断（40 行）；meta.name 30000 硬帽（20048 chars）；`fmtBnb/fmtBnbFine/fmtPrice/shortWallet/fmtDt` 真值表（含 `shortWallet('0x123') → '0x123…x123'` 重叠 quirk 实测值）。
4. **`mapper_observation.json`**：`buildObservation` 正常（3 phenomena + 6 ext + activity + bundledDominance null + anchors 90 键全量，**键序按 Object.keys 录制**）；EXT 容缺（缺 key→null）；sbw 旧档（strong/burst_suspect→null）；平手 argmax；未知桶 throw 文案；**异常三态分别录 `$jsThrow`**：(a) `answers={}` → `TypeError: Cannot read properties of undefined (reading 'slice')`；(b) `answers=null` 或 `answers[id]=null` → **设计 Error**「`现象题 equal_amount_split 答案缺失或无概率分布: null`」；(c) `probabilities:{}` → `TypeError: Cannot read properties of null (reading 'bucket')`（`_activityLevel`/`_stallBurst` 空 probabilities 同 TypeError `reading 'bucket'`）；`_anchorPct` 负数/NaN/Infinity vs `_anchorNum` 负数保留；`readActivityLevel/readStallBurst/readPhenomenon` 各一例。
5. **`grade_golden42_and_channels.json`**：
   - 42 票黄金集整包：42×`{caseId, observation, extras, expected:{grade, reasons, version}}`（从本地 `cheat-grade-golden-42.json` 录制；**不读 DB**）；另录 `diffs14` 与 `agreeCount=28` 元数据；
   - 通道真值表（A strong 8 题各自 + 降级 lone pump burst + modAll 3 反例；E low×sbw×cold×ruleset；L threshold 24.9/25；M ultra；N 9.9/10/null）；容缺（null/全 null/负数/NaN）；ruleset 三值 + 未知/`null` throw；`levelsFromObservation` 全键（10 levels / 10 buckets / 57 anchors）含负/NaN 锚与 **57 键白名单逐键校验 + 33 丢键缺席断言**（§6.2 全表：`routerEntryBuyPct`、`posHolderCount`、`burstPreSegBnbPerMin/TicksPerMin`、`top1Top2HoldCircPct`、`top3HoldCircPct`、`burstLastGapSec`、`burstExitWave*`、`burstSecSinceWaveEnd`、`burstWaveSellBackPct`、`burstWaveWalletAvgBnb/MedianBnb`、`pump*`、`postStall*`、`clusterRoundTrip*`、`bundleBuyPct`、`pumpDump*`；`'k' in anchors === false`；`burstWaveWalletNetBnb` 在 57 内且 -0.5 保留）；`CHEAT_LEVEL_SCORES`/`scoreLevel` 见 core fixture（引用同一期望）；`strongbackerShapeHit` 9 用例；42 例 golden 实际 `expect` 分布 `{cheat:23, unhealthy:11, healthy:8}`。
6. **`shadow_judge.json`**：A1-A8 / B1-B11 / C1-C3 全部输入输出含 trace（22 用例）。
7. **`act_judge.json`**：`_test_act_judge` A-G 全部输入/期望（含 `trace` 全键 26 锚；`no_evidence` 两键特例；`opts.lines` 覆盖至少 2 例）；加 sparse_dust 覆盖 near_alive/near_decay/near_dead/near_alive_bg_denied 四例 + **coop_dump 不被 sparse_dust 覆盖**反例（`sellWallets=12,t10BuyN=0,t10BuyBnb=0,tpm=10,avg=0.01` → `ultra/coop_dump`，锁 JS 现状）；`judgeStallBurstWave` 11 例；`LINES` 常量全表（**28 键**）；`ACT_JUDGE_VERSION='AF3'`。
8. **`stall_restart.json`**（**owner：`tpa-sell-gate.md` §3.6.5/§13**；本 spec 不重复录制）：六腿边界表、`legs` 全键、`fail` 顺序、`SR_*` 常量，以及 `evaluateStallRestart(null)`（11 键全 null）与 `evaluateStallRestart({})`（11 键存在 undefined，`$jsUndefined`）双例归 owner；本 spec 的 `snapshot_micro_cases` 只锁 snapshot 侧 9 个 `stallRestart*` 字段值。
9. **`service_exemption.json`**：
   - `actFrontRoute` 全组合（64）**归 `factor-checks.md` owner fixture**（本 spec 只锁 service 消费 path 与 `stats.actFrontRouted`）；
   - `parseActivityExemptLevels`：undefined/null→`['high']`、`['high','ultra']`、`[]`、非数组/非法元素 throw 文案；
   - `_isActivityExempt`/`_isStallBurstExempt`/`_exemptDeniedReason`（wash/dump005/dump0049/ratio030/dumpLowAbs/burstSell sbw0/1/29.9/30/bundle7/bundle6+adj7/null levels/顺序优先组合）/`_isCheatExemptEligible` 8 组合/`_applyActivityExempt` 矩阵（§9.7 全部，含浮点 0.3/0.1 边界、anchor 缺失、activityExemptLevels 显式 `[]` 与 `['high','ultra']`、拒绝臂优先）；
   - **CD410 双路径 fixture（B2 必加）**：(a) 完整 anchors 直接调 `_applyActivityExempt` → `grade:'unhealthy', exemptDenied:'sell_driven_activity'`；(b) 同夹具经 `gateBuyPoint` 端到端（service 57 键 anchors）→ `grade:'healthy', exempt:{code:'activity_high', originalGrade:'unhealthy'}`，并断言返回 `anchors` 无 `burstPreSegBnbPerMin/TicksPerMin`（`'k' in` false）——锁“经 service 不可达”；
   - 配置默认/归一化（`DEFAULTS` 全键、非法 min/max 回落、`persist:false`、`auditShadow` 缺省/关闭）。
10. **`service_v2.json`**（**跨 owner 拆分**：`judgeCheatFactor`/`judgeActFrontFactorFull`/`judgeActFrontFactor`/`buildFactorObservation`/`factorModel` 归 `factor-checks.md` owner fixture；`prepareGateLayer` 归 `buy-point-analysis.md` owner；`evaluateStallRestart` 归 `tpa-sell-gate.md` owner；本 spec 只录 `CheatCheckService` 自身接口与 active I/O 纯核）：
    - （引用 owner）`judgeCheatFactor` / `judgeActFrontFactor*` 输出形状仅在此作为输入/期望契约索引，不重复录制；本 spec 录 **service 消费结果**：`CheatCheckService(factorMode:true).gateBuyPoint` 输出/忽略 opts/异常 fail-open `{status:'fail',reason:'factor_error'}`/stats `factorJudged/gateGraded/gateNoted/factorErrors`；
    - `evaluateActFront` prebuilt 正常/reject_low/burst_exempt（构造 derived sbw=burst）/insufficient_ticks/no_cheat_derived/minTicks/factorMode=false 不进入（不测 Jev）；**monkeypatch/stub judge 注入** 验证 per-signal 无状态（失败/翻案/不拉黑）；`_actFrontFactorFromPrebuilt` 输出（含 arm/trace）；**引擎 AF 挂点五出口形状**：early-disabled `{pass:true,skipCheat:false,info:null}` / policy_pass / reject（pass:false + failed reason `act_front_*`）/ skipCheat（`burst_exempt|restart_exempt|high_skip`，info=res）/ catch `{pass:true,skipCheat:false,info:{status:'error',reason}}` / non-assessed `info:res` 原样（`insufficient_ticks`/`fail`/`disabled`/`timeout_fail_open`）；
    - `_actFrontFactorChain` 非 prebuilt 路径形状（无 arm/trace；`_loadCreateMeta` 调用；`_pullTicks` mem miss → `_pullTicksDb(token, anchorMs)`）；**mem miss 透传 anchorMs fixture**：抓取 `_pullTicksDb` 调用 `(token, anchorMs)` 与 tail/head 两处 `.lte('block_time', iso)`；
    - **active 服务 DB I/O 契约（纯规划函数 + 注入 DB/clock/timer seam，§11 统一口径）**：`_pullTicks` mem hit 形状/`anchorTickCount` 透传/`partial` 不检查/miss 等待 + 透传 anchorMs（假时钟或纯函数）；`_pullTicksDb` 查询序列（supabase 链式桩录制 SQL 形状/limit/order/lte 与 head 去重/锚=tail 行数/capped/watermark/quoteToken；空/未满帽/满帽/错误 throw）；`_shadowAudit` 对齐与 digest（watermark null 跳过、db 对齐前后行、一致/mismatch/异常计数；`price_outlier ?? false` null→false/字符串原样）；`_normalizeMeta` 各分支（createdAtMs=0 falsy、createMeta 兜底、非法 createdAtMs 抛 RangeError 被外层 catch）；`_loadCreateMeta` 查询形状与缓存（含失败 `{}` 缓存、`_createMetaCache` 首次才建）；`_writeRow` row+digest 全键（注入桩插入：首行 `jev_prompt` 与 isFirst 第二次 null、`persist:false → persistSkipped++`、digest activity 30 键、row 字段含 `verdict:'observed'` 默认）。
    - （引用 owner）`prepareGateLayer` ok 形状/`cheatDerived` 逐位等于 `buildSnapshotFromRows`/`pullTicks_absent`/`ring_miss`/`ring_partial`/`insufficient_ticks`/`error`/arbBot 注入后零 DB 归 BP owner fixture；本 spec 仅锁 `_actFrontFactorFromPrebuilt` 对 `prebuilt.pull`/`prebuilt.snapshot.cheatDerived` 的消费。
11. **`fa_projection_shape.json`**（如归 richer-fa 则引用）：输入 `_cg`（levels/buckets/anchors/codeLevels/strongbackerLike/grade/unhealthyGrades/blocked）→ 56 `cheat*` + `bpHolderConcentration` 映射期望（含 `_an.*` 34 键 + `bpHolderConcentration` 7 输入；`top1Top2HoldCircPct`/`top3HoldCircPct`/`posHolderCount` 经 service 57 键恒缺→`judgeHolderConcentration` 首行 null）+ `preCheatResult`/`priceBackToAlmostLaunch`（含 almost_launch 10 线、无锚 null、mark 重锚、min 更新）；另录默认 `_cg=null` **59 键 = 56 null + 3 zero**（`cheatUnhealthyGrades/cheatBlocked/cheatStrongbackerLike=0`；roster 2 键另 0）与 `lr` 空（factor 模式不投影）；另录 **BP67 `_cheatBurstForBp` 输入形状**：service 57 键 anchors → 4 旧键有值、8 additive 中 7 键 null/undefined、`burstWaveWalletNetBnb` 可用（-0.3 保留）。
12. **`gate_layer_cheat.json`**（**owner：`factor-checks.md` fixture**；本 spec 不重复录制）：`resolveGateActivation`/`gateUsage` cheat 段、`cheatGateInfo`/`compactCheatComputed`/`cheatGateRow` 五态（healthy / cheat / unhealthy / fail `{status:'fail',reason:'factor_error'}` → `"undefined"` / null → `"未判定（null）"`）、`decideGateLayer` cheat 段（not_reached/policy_pass/skipped_by_act_front/assessed cheat|unhealthy|healthy/fail）、t189SbwBurst。

**Fake clock / 纯函数优先（QA §4.4）**：v2 现役路径（factorMode `gateBuyPoint` 同步、`evaluateActFront` prebuilt 无定时器）优先纯函数 fixture，不碰定时器；`_pullTicks`/`_pullTicksDb`/`_shadowAudit`/`_normalizeMeta`/`_loadCreateMeta`/`_writeRow` 拆出纯规划/摘要函数（`watermark_of`, `latest_quote_token`, `shadow_digest`, `shadow_align`, `normalize_meta`, `write_row_row_and_digest`, query plan）作确定性对拍；`awaitMs`/`late`/settle 竞速与 `sleep` 需注入 `deps.setTimeout`/`sleep` 假时钟，**Jev v1 不迁 → 仅 `jsOnly` 参考录制，不进入 Rust 验收**。`_test_cheat_mem_pull_ticks` 本地 env fail（`UNCONFIGURED_NAME`），Rust 用纯行环夹具，不构造 collector。

Fixture 录制建议：新增一个纯 Node 录制脚本读取上述测试输入构造或直接 require 源码跑真函数写 JSON；**只读仓库本地文件，禁止连接 Supabase**。`scripts/cheat-detection/fixtures.json`/golden-42 可按需以「工具链输入域」另录，不进入运行时。

---

## 14. Rust 结构 / 切片建议

### 14.1 模块布局（`richer-analysis/src/`，与 sibling spec 既有路径对齐）

```
rust/crates/richer-analysis/src/
  cheat_snapshot/
    mod.rs               // build_snapshot_from_rows / aggregate_wallets / compute_derived 编排
    constants.rs         // 快照 38 常量（21 导出 + 17 内部；与 JS 同名）
    model.rs             // TickX, WalletAgg, DerivedSnapshot(182 字段), Snapshot
    wallets.rs           // walletOf/isRouterWallet/aggregateWallets/famous roster
    activity.rs          // 活跃度族/临近段/尾窗/背景/时间衰减/countPumpDumps
    clusters.rs          // 同块/等额/精确等额/脉冲/持仓占比/对敲/簇闭环/HHI
    holdings.rs          // posNetTok/HHI/持仓分布/creator 三域/famous
    burst.rs             // burstScan/单段波/stallRestart 9 字段/出口段/流量簇/背景/捆绑/spike/postStall/pumpStable/nearDump
  cheat_state_builder.rs // build_cheat_state + fmt_* + state 常量（全部走 jsnum）
  cheat_result_mapper.rs // build_observation/read_*/PHENOMENON_IDS/EXT_* / 90-anchor
  cheat_grade.rs         // grade_observation/levels_from_observation(57 白名单)/score_level/strongbacker_shape_hit
  cheat_shadow_judge.rs
  act_judge.rs           // judge_act_level/judge_stall_burst_wave/LINES(28)/常量（版本 AF3）
  cheat_service/
    mod.rs               // CheatCheckService 编排：factor gate / actFront prebuilt|chain / exemptions 接线
    types.rs             // FactorCheatConfig, GateResult, ActFrontResult, Pull, Row/Digest 等形状
    exemptions.rs        // parse_activity_exempt_levels/is_activity_exempt/is_stall_burst_exempt/
                         // exempt_denied_reason/is_cheat_exempt_eligible/apply_activity_exempt（纯）
    pull.rs              // watermark_of/latest_quote_token/shadow_digest/shadow_align/to mem pull shape/
                         // normalize_meta/create_meta cache/write_row 纯构建 + query plan；trait TickSource/Clock/Timer/RowSink
    contract.rs          // 服务 DB I/O 契约：pull_ticks_db / write_row insert / shadow_audit / load_create_meta（注入 seam）
```

- **跨 owner 引用不复制**：`factor_responders.rs` + `gate_layer.rs` + `module_registry.rs` 归 `factor-checks.md` §12.1（本 spec 只消费 `judgeCheatFactor`/`judgeActFrontFactorFull`|`judgeActFrontFactor` 输出与 `gate-layer` cheat 数据形状）；`sell_side/stall_restart.rs` 归 `tpa-sell-gate.md` §7.1；`buy_point::service`（`prepare_gate_layer`）归 `buy-point-analysis.md` §6.1。**本 spec 不创建 `cheat/responders.rs`、`cheat/stall_restart.rs`、`gate_layer_prep` 或任何 `gate_layer.rs`/`factor_responders.rs` 副本**（`gate_layer.rs`/`factor_responders.rs` 由 factor-checks owner 落在同 crate）。
- **版本常量（本模块 + 被引用 owner）**：`CHEAT_GRADE_RULES_VERSION='G24'`（cheat_grade）、`CHEAT_FACTOR_VERSION='CF1'` / `ACT_FRONT_FACTOR_VERSION='AF3'`（factor_responders owner）、`ACT_JUDGE_VERSION='AF3'`（act_judge）、`STRONGBACKER_RULE_VERSION='SB1'`（cheat_grade）——**不重复列 AF3**。
- `richer-core` 复用：`routers::{is_aggregator_router_addr, is_gmgn_router_addr}`、`fa_shared_constants::is_cold_stage`（`ACT_STAGE_HOT_MIN_ATH_VS_PCT` 同模块）、`cheat_level_scores::CHEAT_LEVEL_SCORES`、`launch_price::{resolve_launch_price_bnb, floor_launch_price_bnb}`、`jsnum::{to_fixed, to_fixed_to_f64, to_exponential, round, log, exp, sqrt, number_to_string, ...}`；`factor-pre-buy-check` 两常量 `SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN=0.5` / `SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN=6` 建议放 `richer-analysis::cheat_service::types` 或 `richer-core` 单点（与 FP 共用，勿复制字面量）。
- **M5 引擎边界**：`CheatCheckService` 在 Rust 拆成纯 `cheat_gate_factor()` / `cheat_evaluate_act_front(prebuilt|pull)` / `cheat_exemption_*`，由 `richer-engine` 的 `GateLayerOrchestrator` 调用；`prepare_gate_layer`（BP owner）与 `buy-point-snapshot` 的 `cheat_derived` 复用 `cheat_snapshot::build_snapshot_from_rows`（唯一快照实现）。`deps.dbClient/loadLlm/Jev` 不进入 Rust（Jev v1 状态机不迁）；`pullTicks`/`waitIdle`/`clock`/`timer`/`rowSink` 以 trait/closure 注入（M5 提供 collector 行环/回测 tick 索引/DB seam）；`prebuilt` 路径不调 `_loadCreateMeta`（零 DB）；非 prebuilt 的 AF 因子路径（`_actFrontFactorChain`）mem miss 透传 `anchorMs` 走注入 `TickSource`（DB query plan fixture 对拍）；`_loadCreateMeta` 仅非 prebuilt 路径调用，注入 DB seam。
- **JS 数值/语义适配层**：`DerivedSnapshot` 字段用 `Option<f64>`/`Option<u64>`/`Option<bool>`/`Option<String>`/`Vec<...>`；对「JS 把 null 参与数值比较（`g > null`）」「`undefined` vs `null`」「NaN 保留/置 null」这几处，不把整个结构做成 JsValue——**在算法函数里显式复刻分支**（例：`max_gap_sec: Option<f64>` 且仅在出现 `g > 0.0` 时置 Some；`avg_trade_bnb` 分母用原始 `ticks.len()`（含 dt=null））；但 **mapper/grade/state 格式化/豁免变换/exemptions 的入参**建议提供 `JsValue` 或 typed + 明确 null/缺失转换器（`Observation` 可用 typed，因为 `buildObservation` 输出 all keys；`gradeObservation` 需容忍 `obs.phenomena=null`/`obs.activityLevel=null`/`anchors` 任意键）。
- **字符串/顺序**：`state` 各段按固定顺序拼装（`Vec<String>` + `join("\n")`），所有数字展示走 `jsnum`；`toFixed` 返回字符串后再 `parseFloat` 的地方（如 `+((...).toFixed(4))`）用 `jsnum::to_fixed_to_f64`（注意 `parseFloat` 行为与 `to_fixed_to_f64` 一致）。JSON 码风（camelCase 键）与 JS `?? null` 同步。
- **稳定排序**：Rust `slice::sort_by` 是稳定排序（`sort_unstable_by` 禁止用于并列键）；`Map` 插入序用 `IndexMap` 或 `Vec` + `HashMap<index>`；`HashSet` 若需计数/输出顺序不用其迭代序。
- **不可变常量**：全部线值写 `pub const` 并在单测逐字断言；`ACTIVITY_EXEMPT_DOMAIN` 等数组顺序保留。

### 14.2 切片建议（按依赖拓扑，便于逐个交付与对拍）

| 切片 | 内容 | 产出/测试建议名 |
|---|---|---|
| **C1**：`cheat_snapshot::{model,constants}` + 快照基础（ticks/wallets/全量计数/块簇/等额/wash/持仓/活跃度/对拍码） | §3.1-3.4.6、§3.4.10-3.4.12 中基础部分；`countPumpDumps`（可提前）；`baseMs=NaN` quirk | `cheat_snapshot_zeroday_parity`, `cheat_snapshot_micro_cases_parity`, `cheat_pump_dumps_table` |
| **C2**：快照高级段（burst 族/stallRestart 9 字段/spike/postStall/pumpStable/nearDump/famous/HHI/clusterRoundTrips） | §3.4.7-3.4.12（`evaluateStallRestart` legs 归 tpa owner） | `cheat_burst_family_cases`, `cheat_stall_restart_snapshot`, `cheat_famous_anchors`, `cheat_snapshot_key_order_182` |
| **C3**：state-builder | §4 | `cheat_state_zeroday_chars`, `cheat_state_truncation_hardcap`, `cheat_state_fmt_table` |
| **C4**：mapper + shadow judge | §5、§7 | `cheat_mapper_observation_parity`, `cheat_mapper_strict_errors`, `cheat_shadow_judge_table` |
| **C5**：cheat_grade + act_judge | §6、§8.2（`factor_responders`/`gate_layer` 归 factor-checks C5；`stall_restart` 归 tpa-sell-gate；本切片只消费其接口） | `cheat_grade_golden42`, `cheat_grade_channels_rulesets`, `cheat_levels_from_observation_57`, `cheat_act_judge_cases` |
| **C6**：`cheat_service::exemptions` + `pull` 纯函数 + `types` | §9.1、§9.5、§9.7 | `cheat_activity_exempt_matrix`, `cheat_denied_arms_order`, `cheat_cd410_dual_path`, `cheat_pull_watermark_shadow_digest`, `cheat_config_validate_failfast`（`actFrontRoute` 矩阵归 factor-checks） |
| **C7**：`cheat_service::contract`（active DB I/O 纯核）+ v2 gate/AF 消费出口 + M5 集成契约 | §9.2/§9.3/§9.4/§9.5/§9.8、§11 | `cheat_db_pull_query_shape`, `cheat_mem_miss_anchor_passthrough`, `cheat_act_front_prebuilt_parity`, `cheat_act_front_hook_exits`, `cheat_fa_projection_mapping`（可与 richer-fa 协同）；跨 owner 验收由 factor-checks/BP/tpa-sell-gate 各自 fixture 覆盖 |

---

## 15. 验收清单

### 15.1 Rust 单测（建议名，crate `richer-analysis`）

- `cheat_snapshot_zeroday_parity`：读 fixture `snapshot_zeroday_66`，逐键比较 182 derived、ticks/wallets 顺序与字段；
- `cheat_snapshot_micro_cases_parity` / `cheat_snapshot_key_order_182`；
- `cheat_pump_dumps_table`、`cheat_burst_family_cases`、`cheat_near_dump_boundary`、`cheat_pump_stable_o2`；
- `cheat_state_zeroday_chars`、`cheat_state_truncation_hardcap`、`cheat_state_fmt_table`；
- `cheat_mapper_observation_parity`、`cheat_mapper_strict_errors`（**三态** `$jsThrow` 精确文案：`{}` TypeError `.slice` / null 设计 Error / 空 probabilities TypeError `.bucket`）、`cheat_mapper_anchor_shapes`；
- `cheat_grade_golden42`（42 例 + agree=28 + diffs14 + expect 分布 23/11/8）、`cheat_grade_channels_rulesets`、`cheat_levels_from_observation_57`（**57 键 + 33 丢键缺席断言**，含 `burstPreSeg*`/`routerEntryBuyPct`/`posHolderCount`）、`cheat_strongbacker_rule`；
- `cheat_shadow_judge_table`；
- `cheat_act_judge_cases`（A-G + sparse_dust 覆盖步骤 2-3 + **coop_dump 不被覆盖**、`judgeActLevel(null)` TypeError 可选用例）、`cheat_stall_burst_wave`；（`cheat_stall_restart_legs` 归 `tpa-sell-gate` owner）
- `cheat_activity_exempt_matrix`（含 activityExemptLevels `['high']`/`[]`/`['high','ultra']`）、`cheat_denied_arms_order`（wash→dump→ratio→burstSell→bundle）、`cheat_sell_driven_float_boundary`、**`cheat_cd410_dual_path`**（直调完整 anchors → `exemptDenied:'sell_driven_activity'` vs service 端到端 → `healthy/activity_high`，并断言 service anchors 无 `burstPreSeg*`）、`cheat_config_validate_failfast`；（`cheat_act_front_route_matrix` 归 factor-checks owner）
- `cheat_pull_watermark_shadow_digest`、`cheat_db_pull_query_shape`（注入 DB seam 桩录制 tail/head/lte/锚=tail/capped）、`cheat_mem_miss_anchor_passthrough`（mem miss → `_pullTicksDb(token, anchorMs)` 且 tail/head 两处 lte）、`cheat_write_row_digest_shape`、`cheat_load_create_meta_cache`、`cheat_normalize_meta_branches`；
- `cheat_act_front_prebuilt_parity`、`cheat_act_front_hook_exits`（五出口形状：early-disabled / policy_pass / reject / skipCheat / catch error + non-assessed `info:res`）、`cheat_fa_projection_mapping`（56 null + 3 zero、`_cheatBurstForBp` 输入形状）；
- 跨 owner 验收引用（不重复实现）：`cheat_factor_responders_v2` / `cheat_prepare_gate_layer_shortcircuits` / `cheat_gate_layer_cheat_rows` / `cheat_stall_restart_legs` 分别在 factor-checks、buy-point-analysis、tpa-sell-gate 的 fixture/单测验收；
- 每个 `*_fixture_parity` 用统一比较器（编码后标准 JSON，支持 `$jsNumber` NaN/±Infinity/-0、`$jsUndefined`、`$jsThrow`；逐位/容差）。

### 15.2 JS 侧对拍锚（改动后必须保持的现有绿灯）

```bash
node test/_test_cheat_detection_lib.cjs        # 660
node test/_test_cheat_grade.cjs                # 142
node test/_test_cheat_shadow_judge.cjs         # 22
node test/_test_act_judge.cjs                  # 32/0
node test/_test_stall_restart.cjs              # 73
node test/_test_act_front_gate.cjs             # 74
node test/_test_factor_responders.cjs          # 136
node test/_test_gate_layer.cjs                 # 120
node test/_test_cheat_detection_service.cjs    # 200
node test/_test_cheat_gate_engine.cjs          # 181
node test/_test_cheat_crew_roster.cjs          # 17（FA roster 域）
node test/_test_cheat_market_reset.cjs         # 20（BP/launch 域）
# _test_cheat_mem_pull_ticks.cjs 需 .env/RPC（collector ethers 构造），本地无配置会因 UNCONFIGURED_NAME 退出
# _test_factor_gate_categories.cjs 基线红：124 通过 / 6 失败（A2 键序 + C1/C2/C4 门数硬编码 + D1 PT333 快照陈旧）
#   ——不作为全绿验收门，回归不得混入这 6 条既有断言
```

### 15.3 dormant/参数化对拍要求

- **全部 29 个 pointType 的 `cheatCheck`/`actFront` policy 组合**：`skip`/`g23`/`g23NoSlowGrind`/`g23NoE`/`pass` 均须在 `gradeObservation`/`resolveGateActivation` 层逐组合录制（ruleset 差集即便 v2 CF1 忽略，也必须作为纯函数迁移并对拍；`famous_holder_cold_pit`、`strongbacker_solo_dance` 两个 `active:false` 类型是唯一 ruleset 引用者）。
- **豁免/denied 全臂**：`activityExemptLevels` 三配置（缺省/`['high','ultra']`/`[]`）、`enableActStageCold` 开/关、`burstWaveNetBnb`/`burstWaveWalletNetBnb` 负/零/null、`burstWaveSeg*` 阈值 30/0.3 恰线、`burstWaveBundle*` 7 恰线、`nearDumpMinAbsorbBnb` 0.05 与 ratio 0.3 恰线、`sell_driven` 0.3/0.1 浮点边界——均应 fixture 覆盖，不以当前 v2 不达为由省略。
- **act-judge `opts.lines` 覆盖**：至少覆盖 3 个线值与默认不同的用例（验证 `LINES` 合并语义）。
- **v2 集成回归**：`_test_factor_responders` G 段全链（AF3→CF1→BPF3、不投影/不重锚/不拉黑）、`_test_gate_layer` B/C/D 段；Rust 侧对应 `cheat_gate_layer_contract_parity`。

---

## 16. OPEN-QUESTIONS / 风险

1. **`levelsFromObservation` 57 键白名单丢 33 键（Node 实测，全表见 §6.2）**：
   - `routerEntryBuyPct`（N 通道 grade 仍读 90 键原值，不受影响）与 `posHolderCount` **外加** `top1Top2HoldCircPct`/`top3HoldCircPct`（`bpHolderConcentration` 7 输入丢 3，被 `posHolderCount=null` 首行早退掩盖）→ 经 service 返回/投影 FA 恒 null。
   - **CD410 `sell_driven_activity` 经 service 不可达**（`burstPreSegBnbPerMin/TicksPerMin` 不在 57）；**BP67 `_cheatBurstForBp`** 8 additive 字段中 7 个经 service 恒 null/undefined（`burstWaveWalletNetBnb` 在 57 内可用）；`burstExitWaveFromDt/EndDt` 等另丢。
   - 本 spec 按 JS 现状**逐位复刻**（57 键白名单、33 键缺席、`CD410` 仅完整 anchors 直调可达），**不修 JS、不得加回丢键**；是否修复需 Lead/用户另案裁定（会改变 FA/BP67/CD410 全链对拍），并以 §13 #9/#11 双路径 fixture 为唯一保险。
2. **mapper 异常三态**：`_phenomenon` 设计文案带 `JSON.stringify(a).slice(0,120)`，但 `a===undefined`（`{}`/缺键）→ `JSON.stringify(undefined)` 为 undefined → TypeError `.slice`；`a===null`（`answers=null` 或 `answers[id]=null`）→ **设计 Error**「…: null」；空 probabilities → `best.bucket` TypeError；`_activityLevel`/`_stallBurst` 空 probabilities 亦 TypeError `reading 'bucket'`。fixture 三态分别 `$jsThrow` 锁定（类型+精确文案）；是否统一改成设计文案/友好错误需 Lead 确认（会改变行为）。
3. **`sameBlockClusters`/`equalClusters`/`pulseBlockClusters` 的 `wallets` 把 `null` 钱包计为 1 个**：`new Set(a.map(t => t.wallet)).size` 未过滤 null；而 `exactEqualBlock` 显式跳过 null/undefined。生产行 `walletOf` 可能为 null（两域皆空），建议保留 JS 口径并对拍；若视为 bug 须由用户裁定。
4. **`maxGapSec` 全 0 gap 时为 `null`（非 0）**：因 `g > maxGapSec` 初值 null 的比较语义；`idlePct` 仍为 0、`ticksPerMin` 正常。`spikePreGapSec` 则初始 0（不同写法）。须逐字复刻并在 fixture 写明。
5. **`judgeActLevel` 的 `sparse_dust` 腿覆盖步骤 2-3 结果、不覆盖步骤 1 `coop_dump`**（Node 实测：`near_alive/high`、`near_decay/mid`、`near_dead`、`near_alive_bg_denied` 在 `ticksPerMin<15 ∧ avgTradeBnb<0.05` 时被改写为 `low/sparse_dust`；`coop_dump` 步骤 1 提前 return，不被覆盖——`sellWallets=12,t10BuyN=0,t10BuyBnb=0,tpm=10,avg=0.01` → `ultra/coop_dump`）。保留 JS 现状还是修正，需用户/Lead 裁定；本 spec 以现状为准并单测锁。
6. **`sell_driven_activity` 的浮点边界**：`segSell/segBuy >= 3` 受 IEEE 影响（0.3/0.1 = 2.9999999999999996 不触发）。Rust 必须用 f64 真除法，不得改用 `segSell >= segBuy*3`（两者在边界不同：0.3 与 0.1*3 的乘积亦为 0.30000000000000004，实际两者均 false；但一般输入可能分叉）。本 spec 按原式 `segSell / segBuy >= 3` 锁定。
7. **`56` / `57` / `59` / `61` 计数口径**：CLAUDE.md 写「FA 投影 56 键」；源码实测为 `cheat*` 56 键 + `bpHolderConcentration` 1 + CD381 重检 2 = 59 个赋值键；matrix 490 键中 cheat 相关 61（另含 FA roster 的 2 键）。本 spec 以源码实测为准；请台账统一措辞。
8. **`ruleset` 在 v2 因子代无消费点**：`gate-layer.js` 只记录 `cheatRuleset`；`CheatCheckService._factorGate()` 调 `_factorJudge()` 不传 `opts.ruleset`（即便传也因 CF1 全空而 healthy）。`g23NoSlowGrind`/`g23NoE` 只对 Jev v1 与纯函数 `gradeObservation` 有意义；Rust 是否仅保留纯函数（Jev 驱动不迁）请 Lead 确认；两个 inactive pointType 引用应在对拍中验证 policy 解析，但 v2 决策无差异。
9. **`alwaysRecheck`/`forceRecheck`/`recheckCondition`/`recheckUnhealthy`/sticky/bootstrap/Jev late 包**：均属 Jev v1 状态机（不迁）。但 `CheatCheckService` 构造期仍解析/校验 `activityExemptLevels`（v2 也 throw）——Rust config 校验必须保留该 fail-fast；`gate.alwaysRecheck` 等键保留读取/默认 false（不实现行为）。`_bootstrapHistory` 状态机不迁；**但 `_writeRow` 的 row+digest 纯构建与注入 DB seam 落库形状按 §11 纳入迁移对拍**（含 `persist:false → persistSkipped++`、`verdict:'observed'` 默认）；DDL 红线 `cheat_detection.verdict` CHECK 须含 `'observed'` 仅 M6 历史读/工具需要时适用（v2 不落行）。
10. **state builder 与 Jev prompt**：v2 不构建 state/不落 `jev_prompt`（state 迁移用于工具/回滚/对拍；`_writeRow` 仅纯构建契约对拍，`jev_prompt` 字段规则仍按 row 构建 fixture 锁定）；state 的 BNB/TICKS/WALLETS 排版与 `toFixed` 全依赖 `jsnum`（`to_fixed/to_exponential/number_to_string`）——需 `richer-core::jsnum` 先通过其 QA 闸门；若 `jsnum::to_exponential` 未就绪，C3 切片阻塞（`fmtPrice/fmtBnbFine`）。
11. **`_normalizeMeta` 边界**：`createdAtMs=0` 为 falsy → 回落 `tokenMeta.createdAt`；`quoteToken` 来自 pull 末行扫描（mem/DB 同口径）；`creatorAddress` 引擎 meta 优先、token_create 兜底；`createTxHash` 仅取 DB token_create 的 `txHash||tx_hash`（v2 prebuilt 路径不读，恒 null——state 的 createTx 在 v2 不出现）。
12. **`_test_cheat_mem_pull_ticks` 本地环境失败**：collector 构造 ethers 需配置；CI 需 `.env`/RPC 或拆分纯 `pullTokenTicks` 逻辑；不阻塞 Rust fixture（行环形状可从测试工厂或 collector spec 取）。
13. **窗口/行集差异（已知）**：`buildSnapshotFromRows` 对 `options.anchorTickCount` 不做范围校验（可小于 `ticks.length`；满帽时 head 行参与计算但锚只算 tail 行数）；`capped=true` 时 `length` 可能为 3300 而 `anchor.tickCount=3000`；state `[ANCHOR]` 用权威锚。`headOnly.concat(tail.reverse())` 依赖 head 升序全早于 tail（若窗口内 `(block,log)` 重复/截断异常不校验）。
14. **`famous` 名单文件**：`loadFamousRoster` 模块级缓存与文件路径 `config/rosters/famous-copy-wallets.json`（fa `famous-copy-wallets.json` 同源）；文件缺失/`wallets` 非数组 → null（不抛）；Rust 侧加载器应支持显式注入（fixture）与缺省文件路径；本模块仅 `cheat-snapshot` 依赖它，`famous` 锚族门侧已退役、仅 BP 筹码原料。
15. **`act-judge` 常量 `BURST_WAVE_MAX_SEC_SINCE_END=45` vs 测试注释“>60s”**：源码恒定 45（`_test_act_judge` G1d 用 130 只锁「超远→none」，`_test_factor_responders` 等未锁 60 边界）；本 spec 以常量 45 为准，请 lead 注意勿按注释改回 60。
16. **`cheat_state_builder` `fmtBnb` 四舍五入展示**：`0.009999` 显示 `0.0100`（因 `<0.01` 分支 `toFixed(4)` 进位），与 `0.01` 显示 `0.010` 位数不同；这是 JS 现状（对拍须锁，不要“修正”成统一 3 位）。
17. **`burstWaveStartVsLaunchPct` / `burstExitVsLaunchPct` 与 `athVsLaunchPct` 的 launch 地板口径不同**：前两者用 `waveTicksAll` 行集（`dt` 非空、全行含 outlier 滤）的 `_minRel`，后者用全 `ticks` 的 `_minRelStage`（`!outlier && price>0`）；当 `dt` 缺失行有更低可靠价时两者会分叉。且 `_quoteTk` 仅决定传参，`resolveLaunchPriceBnb` 现实现忽略 quoteToken（flap quote 同常量）。按源码逐字迁移。
18. **`priceArc` 不过滤 price≤0**（只滤 outlier/null/null 字段），而 `athVsLaunchPct` 要求 `ath>0` 且 `minRel>0`；`maxDrawdownPct/pumpStable` 要求 `price>0`；`relPx` 与 `priceArc` 的行集不一致（前者 `price>0`，后者只 `!null`）。逐块保留。
19. **`nearDump` 的 `_anchorDt` 取自“链序最后一行中 dt 非空的行”**，不一定是 `dts[last]`（同一，因 `dts` 也是非空 dt 序列，但 `ticks` 可能有尾部 dt=null 行）；若 `ticks` 链序 dt 非单调（回放乱序）`anchorDt - lastDt` 可为负。按源码。
20. **`exactEqualBlock` / `postStall` 的 `Number(bnb).toFixed(4)` 桶键是字符串**：`-0` 与 `0`、`0.1000` 格式化为 `"0.1000"`；`Number(k)` 还原时 `amt` 为数值（`0.1`）。Rust 必须以 `to_fixed(4)` 生成键（不能用 `(x*1e4).round()`——两者舍入边界不同，Node 实测 0.06154/0.06155 已验证）。
21. **`service._pullTicks` mem 命中条件**：`mem && Array.isArray(mem.rows) && mem.rows.length > 0` 才 hit；`rows=[]` 视为 miss 并等待 `settleFlushMs` 回落 DB（即使 `anchorTickCount=0`）；`mem.anchorTickCount` 缺失时原样透传（后续 `anchorTickCount < minTicks` 的 NaN 比较为 false → 不会 short-circuit；生产引擎总是给）。Rust 侧建议保留 `Option<u32>` 语义并按 JS 比较复刻/或 fail-fast（请 Lead 确认，JS 当前是静默 NaN 比较）。**mem miss 必须 `_pullTicksDb(token, anchorMs)` 透传 anchorMs**（fixture `cheat_mem_miss_anchor_passthrough` 锁 tail/head 两处 lte）。
22. **`baseMs=NaN → dt=NaN` 穿透（B3.5，Lead 裁定逐位复刻）**：首行 `block_time` 不可解析且 createdAt 缺失/非法时 `baseMs=NaN`，后续合法 ms 行 `dt=NaN`（不是 null），NaN 进入 `dts`/`waveTicksAll` 并致 `spanSec/ticksPerMin/idlePct/actWeightedThroughputBnbPerMin/throughputBnbPerMin=NaN`、`activityLevel='mid'`、`priceArc.athDt=null`、`pumpStablePoints=null`（Node 实测见 §3.2）。**fixture 比较器必须支持 `$jsNumber` NaN**（不得以 JSON null 代替），Rust 不得改写为 null。
23. **`prepareGateLayer` “零 DB 读”精确边界（B1.4，与 BP spec Q-BP-5 统一）**：`prepareGateLayer` 自身无 DB 调用；唯一潜在 DB 是第 11 步 `await _loadArbBotWallets()`（ctor 预热未完成且未注入 `arbBotWallets` 时首次 await 一次 `gmgn_wallet_profiles` 查询）；fixture 注入 Set 或等预热完成断言 `from()` 0 调用，生产首次未预载照 JS await。本 spec 不再重复定义该契约（owner `buy-point-analysis.md` §3.5.2）。
24. **BacktestEngine v1 回滚包**：现役因子代包回测零 Jev；v1 回滚包（modules 非因子代）在 `signalGateReal=true` 下仍构造 Service 走 Jev `_cheatGateEvaluateBinary`/`_actFrontGateEvaluate`（persist:false）——不在本迁移验收；运行时消费入口按 `backtest-engine.md` §2.7 / `point-type-routing.md` r3 fail-fast；纯 `module_registry` 解析保留 v1 oracle（factor-checks Q4）。
25. **跨 owner 归属（Lead 裁定 + B1）**：`actFrontRoute`/AF3 完整规则表、`factor_responders`、`gate_layer` 归 `factor-checks.md`；`stall-restart` 归 `tpa-sell-gate.md` §3.6.5；`act-stage` 常量归 `richer-core/fa-shared-constants.md` §5；`prepareGateLayer`/BP service 归 `buy-point-analysis.md`。本 spec 只引用不重复定义，已删重复公式/路由表/fixture 录制要求；同步 `ledger.json`/`test-matrix.json` 单一 owner 须由 Lead 在派工前确认（注意当前仓库 `factor-checks.md` §1.0/§3.5 文本仍指向 cheat-analysis 为权威，需要跨 spec 平行同步后方无互指）。
26. **`judgeActLevel(null)` / `judgeStallBurstWave(null)`**：JS 默认参数仅覆盖 `undefined`，传 `null` 读属性抛 TypeError（上游 `judgeActFrontFactorFull` 已挡 null）；Rust 入口建议用 `Option` 并返回 `no_evidence` 或保持抛错由 Lead 确认（fixture 目前只录 `undefined`/`{}` 与显式用例，未锁 null 异常）。
