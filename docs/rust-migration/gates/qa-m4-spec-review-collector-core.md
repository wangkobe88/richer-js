# QA 预审报告：M4 collector-core（richer-collector 采集内核）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 当前工作区 HEAD：`a90c5360`（审阅期间目标 JS 文件无改动；`git diff --stat 093732b3..HEAD -- src/collectors src/services/FourMemeFactorAggregator.js src/trading-engine/implementations/FourMemeWssTradingEngine.js config/default.json scripts/backfill-token-creates.cjs` 为空）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-collector/collector-core.md`（1106 行；sha256 `1f60d0dd2c77a750c4cc342076b04193169a26797b1c32413245b9c2a423f79d`）
- 上游参照：`docs/rust-migration/specs/richer-collector/external-market.md`、`docs/rust-migration/specs/richer-fa/M1-T4b-spec.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`、`docs/rust-migration/active-surface.md`、`docs/rust-migration/divergence.json`、`docs/rust-migration/test-matrix.json`
- 方法：逐节对照 6 个 JS 采集源文件、引擎接线、FA/TokenPool/RE/WR/BF/CLI 源码，独立运行 Node v23.4.0 零 DB/零网络探针与相关 `_test_*.cjs` 重放；只创建本报告，不改 spec/代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `collector-core.md` | **NEEDS-FIX** | 采集语义骨架、topic0/ABI/行环/水位/汇率/SR/WR/BF 主体与大量数值例经独立探针核对一致；但存在**行环乱序排序数值例错误**、**FM `_feedWallet` quote_token 误述**、**多个事件 stats 计数与 decode 顺序写反**、**FA 两阶段“乱序收敛”断言与 M1-T4b 实测冲突**、**FA 契约细节（`_eprTickKey`/`noteGraduation`）错误**、**基线红/测试锚/矩阵计数不完整**、**Lead 裁定未落 spec（Q21 无明确建议等）**、**fixture/harness 不可直接执行**、**引擎接线归属与切片边界未定**、**停用隔离验收误伤现役 GMGN 路由**、**router-events 畸形 topics 行为与“缺字段→null”不符**。 |

**实测要点**：10 个事件 topic0 与 `ethers.id` 逐字节一致；`p0BnbFromMaxRaising`、平台常量、V2/V3/dust、回填 plan、router 提取、行环 3500 满帽/未播种/水位告警等数值例均已复测；`_test_embedded_collector_architecture` 48/0、`_test_tick_buffer_watermark` 73/0、`_test_wss_event_writer_retry` 27/0、`_test_token_create_backfill` 49、`_test_watcher_quote_conversion` 100/0、`_test_fourmeme_quote_conversion` 全过、`_test_flap_quote_conversion` 81、`_test_wait_token_idle_event` 14、`_test_backtest_quote_token_passthrough` 9、`_test_sender_switch_and_router` 46/0、`_test_fa_deferred_wallet_feeding` 49/0、`_test_tx_seen_receipt` 50 项均验证；两个已知基线红确认属测试环境/夹具问题，另发现第三个同类基线红 `_test_cheat_mem_pull_ticks`。**以上数据说明主链正确；但下列 blocking 必须在 rust-dev 开工与 fixture 录制前修正。**

---

## 0. 本次独立探针与测试记录（可复现）

### 0.1 Node 探针（零 DB / 零网络，Node v23.4.0）

| 探针 | 实测结果 | 对照 spec |
|---|---|---|
| `ethers.id` 计算 FM 5 事件 topic0 | `0x396d5e90…cad20` / `0x7db52723…62942` / `0x0a5575b3…bae19` / `0xc18aa711…c44b0` / `0x8f9ab4bd…57132` | §4.1 表全一致 |
| `ethers.id` 计算 FL 5 事件 topic0 | `0x504e7f36…99603` / `0xa800a203…e8ff7` / `0x03a4693e…3b861a` / `0x6e4f4763…4ff7d` / `0x3ceb902d…07a8c` | §5.1 表全一致 |
| `FLAP_TOTAL_SUPPLY` | `1000000000` | §0.1/§5.2 一致 |
| `FOURMEME_LAUNCH_PRICE_BNB` / `FLAP_LAUNCH_PRICE_BNB` | `4.496173469e-9` / `5.546337995470633e-9` | §11.1 一致 |
| `p0BnbFromMaxRaising(14100000000000000000n, 1)` / `0.01` | `4.496208e-9` / `4.4962080000000004e-11` | §4.3/§11.1 一致 |
| `isDustV2WbnbReserve` 边界 | `9999999999999999n→true`，`10000000000000000n→false`，`14201060353170n→true` | §4.3/§11.1 一致 |
| V2 汇率例（6dec quote token0=quote，r0=1000e6, r1=2e18） | `0.002` | §11.1 一致 |
| V3 汇率例（sqrtP=floor(2^96√2)） | raw `2.0000000000000004`；18dec→`2.0000000000000004`；6dec token0=quote→`2.0000000000000004e-12`；6dec token0=other→`4.999999999999999e-13` | §4.3/§11.1 一致 |
| `planTokenCreateBackfillRange` 4 例 | `{950,1100,false}` / `{1001,1100,true}` / `{0,1100,false}` / `null` | §10.2 一致 |
| `extractRouterEventUsers` GMGN 双槽 / d36b data / 5994 哨兵排除 | 均与 §8.2 探针样本一致 | 一致 |
| 行环 3500 行（seed `partial:false`） | `rows=3300, anchorTickCount=3000, capped=true, partial=false`；`rows[0]=0x0, rows[299]=0x12b(=299), rows[300]=0x1f4(=500), rows[last]=0xdab(=3499)` | §6.3/§11.1 一致 |
| 行环未播种 10 行 | `rows=10, anchorTickCount=10, capped=false, partial=true, ringPartialPulls=1` | 一致 |
| 行环乱序 push `(5,2,'z'),(5,1,'a'),(4,9,'b')` | **`['b','a','z']`** | **§6.3 L642 / §11.1 L893 写 `['z','a','b']`，错误（B1）** |
| 水位告警 threshold=5/reAlert=150ms | 5 行：alerts=1 peak=5；再 20 行：alerts=1 peak=5；+170ms 第 26 行：alerts=2 peak=26；buffer.length=26 | §6.4/§11.1 一致 |
| FM `_fetchQuoteRateFromRpc` WBNB 大小写 | 混合大小写常量→立即 `1` 不调用源；小写→`v2,v3(原样大小写),mh` 返回 null | §4.3/§14 Q3 一致（实为现行 JS 死分支） |
| FL vs FM `_fetchQuoteRateFromRpc` 在 `_bnbUsd=0` | FM 调用 `v2,v3,mh` 返回 null；FL 调用 `v2,v3` 返回 null（不调多跳） | §4.3/§5.7 一致 |
| SR `setRouterEventUser('0xABC','0xUSER')` | map key `0xabc`；`get('0xABC')` undefined、`get('0xabc')` `0xuser` | §14 Q4 事实一致 |
| FM `_feedWallet` 实传 tick 对象 | 含 `quote_token: '0xq'`（14 键）；FL `_feedWallet` 无 `quote_token` | **§2.3 L223/§6.1 L612/§13.5 L1067 写两平台均不带，错误（B2）** |
| FM `_fetchLaunchPriceBnb` + `_tm2Contract` 返回全零结构 | `_tokenQuote` 永久缓存 `0x0`；随后 `_getTokenQuote` 直接命中缓存不调用 `_ensurePcsContracts` | §14 Q21 现象真实；spec 缺明确建议（B7） |
| FL `_applyQuoteSet` 单调去重 | 同位置/更旧返回 false；更晚 true；零地址删除非 BNB 条目 | §5.3 一致 |
| `extractRouterEventUsers({address:GMGN, topics:[null], txHash})` | **throw `TypeError: Cannot read properties of null (reading 'toLowerCase')`**；`topics:[123]` throw；`topics:[valid,null]` 返回 null | **§8.2 L777-788“缺字段→null”不覆盖此边界（B11）** |
| `test-matrix.json` `suggestedCrate='richer-collector'` | 共 14 项；collector 本域 7（含 `_test_flap_session_created_backfill_bypass`）+ 他域 7 | **§0.2 L37-40 写 6+4+8，计数错误（B6）** |

### 0.2 JS 测试重放结果（本机 `node <file>`，Node v23.4.0）

| 测试 | 结果 | 备注 |
|---|---|---|
| `_test_embedded_collector_architecture.cjs` | 48 通过 / 0 失败 | 含 F1/F2 guard、F3 stop 顺序、F5 setExperimentId 计数 |
| `_test_sender_switch_and_router.cjs` | 46 通过 / 0 失败 | 消费侧 COALESCE/router share（FA 域） |
| `_test_tick_buffer_watermark.cjs` | 73 通过 / 0 失败 | 参数化两 collector |
| `_test_wss_event_writer_retry.cjs` | 27 通过 / 0 失败 | A–G |
| `_test_token_create_backfill.cjs` | 49 断言全过 | A–I |
| `_test_fourmeme_quote_conversion.cjs` | 全部通过 | 含 B2 ANKR 推导 |
| `_test_watcher_quote_conversion.cjs` | 100 通过 / 0 失败 | T1–T16 |
| `_test_wait_token_idle_event.cjs` | 14 条全过 | LAT-2 |
| `_test_backtest_quote_token_passthrough.cjs` | 9 passed | 回测穿透契约 |
| `_test_flap_quote_conversion.cjs` | 81 断言全过 | trader（非本 spec） |
| `_test_sender_resolver.cjs` 默认 | **exit 1**（UNCONFIGURED_NAME） | 与 §11.2 基线红 1 一致 |
| `_test_sender_resolver.cjs --unhandled-rejections=warn` | **256 断言全过** | 同上 |
| `_test_flap_session_created_backfill_bypass.cjs` 默认 | **exit 1**（T3 FATAL `Cannot read properties of undefined (reading 'price_bnb')`） | 与 §11.2 基线红 2 一致 |
| 同测试：模块加载前 `FlapAnkrWsCollector.prototype._fetchQuoteRateFromRpc = async()=>0.5` | **34 passed / 0 failed** | 证明红因=LAT-3 预热先启动 inflight，产品语义正确、必须迁移 |
| 补充：`_test_fa_deferred_wallet_feeding.cjs` | **49 通过 / 0 失败** | 两阶段喂食/chainLate/lastTickAt + collector 源码锁；spec 未列锚（B6） |
| 补充：`_test_tx_seen_receipt.cjs` | **50 项断言全过** | `_onTickEmitted` 钩子与引擎/trader 契约；spec 未列锚（B6） |
| 补充：`_test_cheat_mem_pull_ticks.cjs` 默认 | **exit 1**（同 UNCONFIGURED_NAME） | **第三个基线红（同根因）** |
| 补充：`_test_cheat_mem_pull_ticks.cjs --unhandled-rejections=warn` | **133 断言全过** | 行环 A1–A14 权威 oracle（三 collector）+ D3 引擎分派 |

### 0.3 配置默认值核对

`config/default.json`：`fourmemeWs/flapWs.tickBuffer = {flushIntervalMs:500, flushThreshold:100, batchSize:500, alertThresholdRows:100000, alertReAlertMs:600000}`；`minTickBnb:0.001`；`pingIntervalMs:10000`；`reconnect:{2000,60000}`；`bnbUsd.refreshMs:60000`；`wssDownGuardMs:900000`、`downGuardSelfHealMs:300000`；`fourmemeWs.quoteRate:{ttlMs:30000,staleMaxMs:300000,negTtlMs:60000,v2MinWbnbReserve:0.01,retryDelayMs:1000,retryMaxAttempts:3}`；`flapWs.quoteRate:{ttlMs:30000,staleMaxMs:300000,negTtlMs:60000,backfillRpcUrl:'ankrFromEnv',fullBackfillMinutes:43200}`；`senderResolve` 全字段与 §1.1 表一致；`factorParams.minPriceUpdateBnb=0.002`。代码回退（`flushIntervalMs || 2000` 等）实测与 §1.1 表一致。

---

## 1. 已核对一致（可选作为实现基础）

1. **导出与常量**：§0.1 六文件导出清单实测一致；FM/FL topic0 表、ABI data types、PCS Router/Factory/V3 tiers/WBNB/USDT 地址、`PENDING_LOG_MAX_WAIT_MS=300`、`BLOCK_TIME_CACHE_SIZE=600`、行环常量 `300/3000/300000/3600000`、`QUOTE_BACKFILL_BLOCKS_PER_MIN=80`、`FLAP_TOTAL_SUPPLY=1e9` 全部一致。
2. **配置/生命周期/停止顺序**：§1.1–1.4 表中 default.json 与代码回退逐项核对一致；构造零副作用；ENG `_createCollectors` 共享 resolver/writer、callbacks 双投（onBackfillTokenCreate 只 enqueue）、不调 `setExperimentId`、TPA/快速回执/水位钩子挂载均与源码一致；stop 顺序 `eventWriter → senderResolver → collectors → externalMarketWatcher`（ENG 1935–1965）与 F5 源码锁一致。
3. **直连口径 7 条**：§1.5 逐条源码核对成立（`experiment_id` null、tvl 不传 offers/funds、`price_outlier` 回写行入 buffer 前、浅合并覆盖、guard 判据、QuoteSet 回填、service key）。
4. **WSS 机制（FM/FL 同构）**：§3.1–3.8 的 `_connect/open` 订阅（newHeads id1、logs id2 带 topic0 白名单、router id3 条件、attachWss）、`_onMessage` 分派（sub ack / id≥100 旧表优先 / `_rpcPending` / subscription / error）、`_rpcRequest`（id 初值 100、timeout、wss_rpc_error/wss_not_open/wss_rpc_timeout/wss_connection_closed/wss_stopped）、unknownTopic0、块时间缓存 600、pending 队列 2000、LAT-4 300ms fallback、心跳/重连退避/forceReconnect/_ensureIntervals、定时器表均与 FM/FL 源码一致。
5. **FM/FL 事件处理与公式**：§4.1–4.5、§5.1–5.7 的字段映射、盘型查询（归档 blockTag/重试/临时失败/永久缓存）、`_fetchLaunchPriceBnb` 公式、`_getQuoteConversion` TTL/SWR/负缓存/inflight、FM 四级源（含多跳）与 FL 三级源（bnbUsd≤0 即 null）、V2 灰尘降级、V3 流动性门/列排序/token0 方向、QuoteSet 实时/回放/盲期暂存白名单/单调去重/持久化加载/水位驱动/失败退避、毕业 funds 换算均逐行核对一致；§11.1 除行环乱序举例外的数值例全部复测通过。
6. **FA 喂食与 tick 管线（除 B2/B4/B5）**：§2.1 tickRow 字段与 null 语义、`wss_price_ticks` upsert（23505/duplicate/数据错误二分/网络错 unshift 绝不丢行）、watermark 告警/恢复/O(1)/零 drop、行环 `push/sweep/pullTokenTicks` 主逻辑（3500/重叠/partial/同引用）、`_emitTick` 顺序（onTickEmitted → priceUsd/receivedAt → latency → TokenPool → tickRow → 两阶段分流 → onTick）、`_feedFa`/`_pushTickRow`、`_feedWallet` 尘门与 price_accepted 透传、chainLate/outlier/reliable price、holderTrend 事件环重建接口、data-plane `_eprRowOutlier` 逻辑，均与源码和 `_test_fa_deferred_wallet_feeding` 对应。
7. **SenderResolver**：§7.1–7.8 六层链（router map → txFrom cache → WSS 单笔主路径 + in-flight join/溢出/熔断/复查 → 块预取 join 裸 `p.send('eth_getBlockByNumber',[hex,true])` + fn 内形状门 → 单行 fallback → 重试/NULL）、熔断阈值、缓存裁剪、`waitTokenIdle/pendingFor/_bumpSeq/_notifyIdleWaiters`、stop 收尾、getStats、logger receiver 绑定均与 SR 815 行及 `_test_sender_resolver`（warn 模式 256）/`_test_wait_token_idle_event` 一致。
8. **RE**：§8.1–8.2 源表 6 址/7 topic0/双键 spec（GMGN/3508/01a2 三事件/d36b-296b anon/5994 前置）、topics 剥 24 hex、data 候选序与形状门（含 0xEeee 哨兵排除）、缺 address 不回退、返回值 shape 均与源码一致（畸形 topics 边界见 B11）。
9. **WR**：§9 行形状（无 heartbeat、payload 原样）、立即写失败入队、单行 insert、per-row 独立重试（survivors 保序、while 消费 flush 中新增）、`_writing` 重入、水位 > 阈值节流/回落、stop 残余 kind 留痕与幂等、默认参数均与源码及 27/0 测试一致。
10. **BF 与 CLI**：§10.1–10.6 归一化/异常文案、区间规划（截断保留尾部/负值 null）、`loadTokenCreateWatermark` 查询与 `block_time` 排序、`backfillMissedTokenCreates` 跳过次序/rangeOverride/全成全写/getLogs 3 次退避/getBlock 8 并发 3 次/decode 归一形状/批内+DB 去重（不按 platform）/串行回调/汇总/log、collector 接线（只 enqueue、不注册 pool/FA、不播种环）、CLI 参数/筛选/100 批 insert/50 批回读/`--dry` 均与源码及 49 断言一致。
11. **直连口径与基线红**：两个已知基线红复核与 §11.2 描述一致（`_test_sender_resolver` 256 断言在 warn 下全过；`_test_flap_session_created_backfill_bypass` 原型桩前移后 34/0）；`_test_embedded_collector_architecture` A4 的 `minTickBnb=0.777` 浅合并事实存在。
12. **停用依赖（除 B10 措辞）**：6 文件顶层 require 仅 `ws/ethers/router-events/launch-price/latency-trace/token-create-backfill/BlockchainConfig/dbManager`，无 `src/narrative/**`、Jev、OPB、GmgnRiskCheckService/GmgnPreBuy/GmgnWalletStats/AccountHealth/GmgnEntry 等停用服务直接引用；latency 只经 `noteTick`。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. §6.3/§11.1 行环乱序排序数值例错误

**位置**：spec L642（§6.3）、L893（§11.1）。

**现文**：`乱序 push (bn5,li2) (bn5,li1) (bn4,li9) → rows 序 ['z','a','b']（bn4→bn5,li1→li2）`。

**独立探针**（零 DB，直接调用 FM 实例 `_ringPush`/`pullTokenTicks`）：
```
push (bn5,li2,'z'), (bn5,li1,'a'), (bn4,li9,'b')
pullTokenTicks → ['b','a','z']
```
按 `cmp`：`bn4/li9=b` 最先，随后 `bn5/li1=a`、`bn5/li2=z`；`['z','a','b']` 与“bn4→bn5,li1→li2”的括号说明本身矛盾。

**要求**：改为 `['b','a','z']`（或改写输入标签使期望与标签一致）；§6.3 与 §11.1 两处同步。该例是行环 fixture 录制 oracle，错值会被直接写进 Rust 单测期望。

---

### B2. FM `_feedWallet` 实带 `quote_token`，spec 误写“两平台均不带”

**位置**：spec L223（§2.3）、L612（§6.1）、L1067（§13.5 验收“quote_token 仅价格段”）。

**JS 事实**：
- FM `_feedWallet`（`src/collectors/fourmeme-ankr-ws-collector.js:1088-1106`）第 1104 行明确有 `quote_token: decoded.quoteToken || null,`（与 `_feedFa` 同字段），探针捕获 applyWalletTick tick 14 键含 `quote_token='0xq'`；
- FL `_feedWallet`（`flap-ankr-ws-collector.js:1532-1548`）才是不带 `quote_token`；
- FA `applyWalletTick` 当前确实只在 `processTick`（FA:2532-2533）读 `quote_token`，所以现有因子不变；但 spec 把两平台 tick 契约写成同一形状，fixture 对 `applyWalletTick` 入参/未来 FA 变更（如 wallet 段补 quote_token 防御）会对拍失败。

**要求**：§2.3/§6.1/§13.5 改为“FM `_feedWallet` 带 `quote_token: decoded.quoteToken || null`；FL `_feedWallet` 不带 `quote_token`”；§13.5 改为“quote_token：`_feedFa` 两平台均带，FM `_feedWallet` 也带，FL `_feedWallet` 不带；FA `state.quoteToken` 在价格段 write-once 捕获”。§2.3 的 `（FM:1090-1106 / FL:1534-1548）` 注释同步标注差异。

---

### B3. 多个事件的 stats 计数与 decode 顺序写反/缺写（畸形 data 时 stats 分歧）

**位置**：spec L408（§4.1）、L463（§4.5）、L507（§5.3）、L523（§5.5）。

**JS 实测顺序**（FM/FL 源码逐行）：

| 事件 | JS 实际顺序 | spec 现文 |
|---|---|---|
| FM TokenCreate | `createDecoded++` → `_parseTokenCreateInfo` | L408 正确 |
| FM TokenPurchase/Sale | decode → `purchase/saleDecoded++` → quote 换算 | L408 正确 |
| FM LiquidityAdded | **decode → `liquidityAdded++`**（FM:750-751） | L463 写“`stats.liquidityAdded++`；decode 4 元组”**反了** |
| FM TradeStop | **`tradeStop++` → decode**（FM:789-790） | L408/L467 未明示顺序；应写明“先计数后 decode” |
| FL TokenCreated | `tokenCreated++` → `_parseTokenCreatedInfo` | L493 正确 |
| FL TokenBought/Sold | decode → 换算 → `tokenBought/Sold++` → tokenAmount → dedupe | L514-519 正确 |
| FL TokenQuoteSet | **decode → `quoteSetEvents++`**（FL:816-817） | L507 写“`stats.quoteSetEvents++`；decode”**反了** |
| FL LaunchedToDEX | **decode → `launchedToDex++`**（FL:842-843） | L523 写“`stats.launchedToDex++`；decode 4 元组”**反了** |

**影响**：畸形 `data`/decode 失败是 §11.4 fuzz 必含输入；decode 抛错时 JS 只 `decodeFailed++`（TradeStop 例外：`tradeStop` 已先 ++），按现 spec 实现会导致 stats 计数与 JS 不一致、fixture 失败。

**要求**：§4.1/§4.5/§5.3/§5.5 逐事件明确“计数 vs decode/parse 前后”，特别标明 FM TradeStop 先计数、FM LiquidityAdded/FL QuoteSet/LaunchedToDEX 后计数；§13.3 增加畸形 data 的每事件 stats 断言。

---

### B4. §6.1“wallet 段乱序收敛”是过度断言；与 M1-T4b 实测/规格冲突

**位置**：spec L606（§6.1）、L1033（§13.3 `fa_two_phase_contract_reorder`）、L1067（§13.5 两阶段验收）。

**JS/上游事实**（`M1-T4b-spec.md` §2.5 L248–254、`qa-m1-spec-review-T4b.md` B1 及源码）：
- `tradesNetBuyRatioShortWin/LongWin`、`tradesNetBuyShortWinBnb` 取 `_activityEvents` **到达序尾 N 笔**（FA:8078–8085），乱序 `applyWalletTick` 改变集合，不是浮点容差可吸收（实测 `netBuyWinTrades=2`：直推 `-300/0.5` vs 乱序 `100/1.5`）；`_pruneActivityEvents` 也按到达序头部裁剪。
- `quietExitBigBuyers/EndWithSell/LatchHoldPct/OthersBuyBnb/TailBuyBnbEx` 在 quiet 触发瞬间价格段 `_snapshotQuietExit`（FA:3133–3146）按当时 wallet 态**永久定格**，defer 两阶段下 wallet 段尚未回推时与直推不同（实测直推 `1/1/80/0.1/0.1` vs defer-all `0/0/null/0/0`）。
- `applyWalletTick` emit 用**该 deferred tick 自己的 `tick.timestamp`** 作 `_buildFactorMap` 的 now（FA:4422），乱序回推的 as-of 键可与最终最新 now 不同。
- M1-T4b 已将 82 键按互斥三类划分（a 47 路径无关 / b 22 浮点累加序 / c 13 结构路径相关），并规定 (c) 类逐臂录 JS 期望、不得断言直推≡乱序 defer。

**要求**：
- L606 改为限定表述：“wallet 聚合状态（holders/K 组/holderTrend/TPA 等）乱序重放收敛；但 FA 尾窗到达序键（`tradesNetBuy*`）、quietExit 快照五键、无坐标 tick 的 `anchorTickIsBuy/buyTickBnb` 等按 M1-T4b §2.5 (c) 类路径相关，乱序 defer 不收敛”。
- §6.2 补“`applyWalletTick` emit 的 now=该 deferred tick 的旧 timestamp”一句（可引用 T4b §2.5 (c)4）。
- §13.3 `fa_two_phase_contract_reorder` 必须按 T4b §2.5 单类表逐键设断言规则（(a) 精确、(b) 容差、(c) 逐臂录 JS 期望并标 `pathDependent:true`），且分别为“价格段全跑完再 apply / 交替 apply / 乱序 apply”录制；§13.5 验收不得写成全键乱序等价。
- 若 collector fixture 使用 `fa_two_phase_*` 与 richer-fa 共享，须在 spec 写明“由 M1-T4b 规格的类表裁决期望”。

---

### B5. §6.2 FA 契约细节错误：`_eprTickKey` 键格式、`noteGraduation` 作用

**位置**：spec L626、L628。

1. **`_eprTickKey`（L626）**：spec 写 `tickKey = block_number+log_index`。JS `FourMemeFactorAggregator.js:7097-7106` 实际：
   - `tick.tx_hash != null`（非空 string）→ `'t|' + tx_hash + '|' + log_index`（collector 行恒走此支）；
   - 否则 `block_number` 与 `log_index` 均非空 → `'b|' + block_number + '|' + log_index`；
   - 否则 `'f|' + block_number + '|' + log_index + '|' + timestamp + '|' + trade_type + '|' + bnb_amount + '|' + token_amount`。
   应把三支写全，并注明 collector tick（含 `tx_hash/log_index`）键=`t|...`；否则 fixture 手算 pending 键与 JS 不一致。
2. **`noteGraduation`（L628）**：spec 写“用 `fundsBnb` 更新 `poolInflowBnb`/毕业阈值学习”。JS `FA:5172-5182` 实际只：置 `state.graduated=true`；若 `state.platform==='flap' && fundsBnb>0`，`_gradFundsThresholds` 按 `quoteToken` 小写（或 null）write-once 学习；**不碰 `poolInflowBnb`**（`poolInflowBnb` 在 `processTick` 每 tick 累计，FA:2536/2540）。应改正，避免 fixture/断言误期望 noteGraduation 后 `poolInflowBnb` 变化。

---

### B6. 测试锚/基线红/矩阵归属不完整

**位置**：spec L37–40（§0.2）、L896–919（§11.2）、L1023–1058（§13.3/13.4）、L1072（§13.5）。

1. **漏第三基线红与行环权威 oracle**：`test/_test_cheat_mem_pull_ticks.cjs` 默认 `node` 同样 exit 1（`ethers` 6.16 `UNCONFIGURED_NAME value=""`，来自测试 A11 在三 collector `{cfgKey:{}}` 空 contracts 上 `_handleTokenCreate` 触发 FM fire-and-forget `_fetchLaunchPriceBnb/_getTokenQuote`）；`--unhandled-rejections=warn` 下 **133 断言全过**。其 A1–A14 就是本 spec 行环（三 collector 参数化；A9 即乱序排序 oracle），D3 是引擎行环分派接线。spec §11.2/§13.4 均未列。要求：加入基线红表（与 `_test_sender_resolver` 同根因）；§13.4 `tick_ring_pull_semantics` 明确引用其 A1–A14（Rust 侧 FM/FL 子集，gang 用例标 jsOnly）；§0.2 说明其矩阵建议归 `richer-analysis` 但 collector 段应纳入本 crate 对拍。
2. **漏列两个现役锚**：
   - `_test_fa_deferred_wallet_feeding.cjs`（49/0）：direct/defer 两阶段、chainLate、lastTickAt Math.max、FM 旧单段形状源码锁——§6.1/§6.2 的直接 oracle；spec 仅在 §13.4 用 `B5/B6/B7/B8/B9/B10`（`_test_sender_resolver` 编号）代称，未列文件。
   - `_test_tx_seen_receipt.cjs`（50 项全过）：`_onTickEmitted` 首行钩子与引擎/TxSeenSignal/trader 契约（§2.4/§6.1）；应列跨域锚。
   - 另 `_test_sender_resolver` 的 `C8[gang]` / gang 段不能在 Rust collector 侧移植（gang 不迁），§13.4 应注明仅 FM/FL 断言为 Rust oracle、gang 段为 JS-only。
3. **§0.2 计数错误**：test-matrix `suggestedCrate='richer-collector'` 实际 14 项 = **本域 7**（含 `_test_flap_session_created_backfill_bypass`）+ **他域 7**（trader 4 + FA 1 + external 2）。spec 写“覆盖（6）”“分错（4，且含已在本表的 flap_session）”“他域（8）”，三项均对不上且 `6+4+8=18`。要求重算并明确：覆盖/契约锁 7 + 矩阵分错 crate 属本域 3（`tick_buffer_watermark`、`wait_token_idle_event`、`backtest_quote_token_passthrough`）+ 他域 7；Q20 建议 PM 将这些归属同步。

---

### B7. Lead 裁定未落入 spec（含 Q21 缺明确建议）且多数 OQ 无处置结论

**位置**：spec L439、L958、L1079–1101（§14 全表）。

逐项核对 Lead 先行裁定：

| OQ | Lead 裁定 | spec 现状 | 要求 |
|---|---|---|---|
| Q1（L1079） | 两个基线红仅为测试环境/夹具问题，记录但不得放宽产品语义 | §11.2 L915 建议“Rust 不应复刻该异常通道（collector 构造校验 contracts 缺失或测试夹具补齐地址）”；Q1 问“是否 Rust 要求 contracts 缺失 fail-fast” | 改为：基线红登记为环境/夹具问题；Rust 默认保持 JS 运行期语义（构造不因 contracts 缺失抛错），不得以红放宽/擅改产品语义；若决定加构造校验须登记 divergence + Lead 裁定 |
| Q2（L1080） | 同上（基线红=夹具问题） | 建议修测试（QuoteSet 前注入桩），产品语义必须迁移（§11.2 L919） | 显式写入 Lead 裁定；允许同步修 JS 测试夹具（桩前移），不改 LAT-3 预热语义 |
| Q3（L1081） | 逐字复刻并登记 divergence/说明 | §4.3 L439 “保留逐字行为”；Q3 写推荐逐字但未绑定裁定/divergence 登记形式 | 明确“按 Lead 裁定：逐字复刻 `quote === WBNB_BSC` 死分支（大小写不归一）；登记 divergence/说明（如 `divergence.json` `DIV-M4-*` 条目或 spec 固定说明）”；加 fixture（混合大小写→1；小写→走 V2/V3/multihop） |
| Q6（L1084） | default.json=500 优先、代码缺省 2000 按 JS | 表格 L61 正确写两层；Q6 仅“建议 500 并注明” | 改写为两层规则：读取配置对象时 default.json 500 生效；对象缺失/键缺失时保持 JS `|| 2000` 回退；两者各配单测 |
| Q7（L1085） | writer stop 后/start 前 enqueue 按 JS 观测语义/标未定义 | Q7 仍问“复刻还是 fail-fast/拒绝”；§9 未描述 start 前路径 | 写入：按 JS 观测语义复刻（start 前 `_supabase=null` 抛 TypeError 被 catch 入队等待 start 后 flush；stop 后仍尝试写/入队不拦截），并标注 `start 前/stop 后` 为未定义生命周期边界 + fixture 锁定 |
| Q8（L1086） | pending-log 300ms 兜底无重试照 JS | Q8 问“是否保持逐字行为？”未决；未记录 `_maybeFallbackPendingBlocks` 在 `_send` 前即置 `rpcRequested=true`（WS 非 OPEN 时请求被 `_send` 静默丢弃也不重试） | 明确“按 JS 逐字保持：rpcRequested 只置一次、无重试；缺 timestamp/NaN 或非 OPEN 丢弃后仅待新 head 回填”；fixture 覆盖 NaN/缺 timestamp/非 OPEN |
| Q15（L1093） | gang 不迁；运行时遇 gang 配置显式 fail-fast/忽略策略写死（不实例化 gang collector） | L958 仅“建议 fail-fast/仅保留历史数据读取，不启动采集——列 Q15”；Q15 写“需 Lead/用户裁定边界（M5 消费）” | 写死一种策略（建议：Rust collector/引擎 `platform='gang'` 显式 fail-fast 报错，不构造 collector；历史数据读取走其他通道）；写进 §12.1/§13.5 验收与 `engine_wiring` 测试（不得 fallback 到 fourmeme） |
| Q21（L1099） | 按 JS 现状复刻（若要改安全行为须登记 divergence + Lead 裁定），spec 明确建议 | Q21 仅问“可能需 Rust 同样行为或补防线，属策略/机制裁定”，**无建议、无 divergence 表述** | 明确建议“按 JS 现状逐字复刻 `_fetchLaunchPriceBnb` 的 `if (!_tokenQuote.has(tk)) set(tk, quote)`（含零结构 `0x0` 竞态永久缓存）；如需补防线须登记 divergence + Lead 裁定”；补 fixture 覆盖 `_tm2Contract` 返回全零结构后 cache=`0x0` + 后续 `_getTokenQuote` 命中缓存 |

其余未被 Lead 裁定的 OQ 在 spec 中也多无“默认处置”：
- **Q4** 路由映射键大小写（实测真实 bug；`setRouterEventUser` 存 lower、消费 raw 查找）——须给默认处置或升 Lead；至少写明“未裁定前 Rust 逐字复刻 + fixture 锁 mixed-case miss”或决定归一+divergence。
- **Q5** `_processedTickKeys` 未 lower（同 tx 不同大小写双计）；同上。
- **Q9** FL `_loadQuoteMapFromDb` 无界（362 万行）；须明确“语义逐字（可流式/并发优化但结果等价）+ fixture 缩小集”，或裁定改语义。
- **Q10** `loadTokenCreateWatermark` 按 `block_time` 排序 NULLS FIRST 风险；须确认现实数据是否含 null `block_time`，裁定“是否加 NOT NULL/改序”（改=divergence）；建议先 182 只读小查询确认（重查询远程）。
- **Q11** stats 字符串/日志文案是否纳入对拍——建议明确“stats 字段/数值与回调序列纳入；日志文案不纳入 except 指定留痕字符串（或逐条列白名单）”。
- **Q12** seq 裁剪不对称（`pendingFor` 可为负、`waitTokenIdle` 早真）——涉及作弊门 settle，须裁定保持逐字或修正+divergence。
- **Q13** FL 裸调 `_processLog`——建议 Rust 统一 `Result` 传播（异常路径行为等价；JS unhandled rejection 属缺陷不是产品语义），登记说明即可。
- **Q14** 环 partial 升级——涉及 D4 拒买，须裁定（建议逐字保持；若升级须 Lead 签字）。
- **Q18** 并发/顺序执行器——§13.1 有建议设计但无裁定；须绑定 fixture“首笔 quote RPC 挂起 + 后续同 token log”并写清 Rust 任务调度/顺序期望。
- **Q20** 测试矩阵归属——与 B6 计数一起改 spec/由 PM 批量改矩阵。
- **Q23** CLI 直接 insert vs 走 WR——建议默认逐字直接 insert（无唯一约束、读方幂等），若改走 WR 须说明生命周期/重试队列；写入结论。
- Q16/Q17/Q19/Q22 已有明确处置（照抄两套 await stats / f64 运算顺序 + 极端储备 fuzz / 复刻负缓存+桩前移 / 确认无需改），保留。

---

### B8. §13.3 fixture/harness 不可直接执行（缺可落地录制方案）

**位置**：spec L1023–1034（§13.3）、L1040–1058（§13.4）、L1062–1063（§13.5）。

**问题**：
1. §13.3 只列“建议 id + 场景类别”，**没有**：fixture 文件路径/目录约定、每条场景的 JSON schema、op 集合（如 `ws_open/ws_send_frame/ws_emit/rpc_canned/clock_advance/db_stub/snapshot`）、期望输出投影字段（`tickRows/eventRows/callbacks/stats/pullTokenTicks/ring/state`）、`stored` 值与大小写规范、error/throw 期望编码方式。对比同仓 `external-market.md §7` 逐 fixture 列路径+必含用例+录制说明，当前不达同等可执行度。
2. **JS 侧无录制 harness / 注入 seam 说明**：FM/FL 内部直接 `new WebSocket(this._wsUrl)`、`new ethers.JsonRpcProvider/Contract`、`dbManager.getClient()`、`Date.now()`；现有测试靠原型/字段打桩（如 `_pcsFactoryContract`、`_supabase`、`_fetchQuoteRateFromRpc`）。§13.3 未指定录制脚本（例如 `scripts/rust-parity/record-collector-fixtures.cjs`）与 JS 侧 mock 方案（替换 ws/providers/supabase/clock 的 hook 或模块级 stub），也未说明是“从 182 抓真实帧 → 回放”还是“ethers 合成 → 由 JS 实例录制期望”。无此层，JS oracle 期望无法被确定性生成。
3. **必录集合缺口**（至少补）：
   - 事件 stats：畸形 `data`/截短 data 下各事件 `stats` 计数（B3）与 `decodeFailed`；
   - FM vs FL `_feedWallet` tick 形状差异（FM 带 `quote_token`，B2）；
   - `fa_two_phase_contract_reorder` 的 (c) 类 path-dependent 键逐臂期望（B4，禁止全键直推≡乱序）；
   - WBNB lowercase/uppercase 路由（Q3）；`_fetchLaunchPriceBnb` 全零 `quote=0x0` 永久缓存（Q21）；`_fetchQuoteRateFromRpc` `bnbUsd=0` FM 继续 multihop vs FL null（§4.3/5.7）；
   - `router_events` 畸形 `topics:[null]/非字符串/短 topic`（B11）；
   - LAT-4：pending 超 300ms RPC、响应缺 timestamp/NaN、非 OPEN 丢弃、`_pendingLogs` >2000 丢弃最老、head 回填；
   - WR start 前 enqueue、stop 后 enqueue、stop 残余 kind、flush 中 enqueue；
   - backfill：`normalizeTokenCreateBackfillConfig` 全部 throw 分支、rangeOverride 非法 throw、getLogs 3 次失败 throw（全不成不成写）、getBlock 失败 throw、DB 去重 error、decode 失败计数、CLI dry/写/回读；
   - 配置：default.json 500 vs 缺键 2000（Q6）、各 `??`/`||` 键类型边界（`minTickBnb=0`、`alertThresholdRows=0` 等）。
4. §13.4 映射测试名具体到文件/段号不足（`_test_sender_resolver` A1-A27 混入 gang；`_test_watcher_quote_conversion` 100 断言、`_test_fourmeme_quote_conversion` 等需注明“行为断言可移植 / 源码锁改行为断言”）；`§13.6` 被 §0.2 L36 引用但**不存在**，跨域“采集→FA 全键”验收只在 §13.5 一句带过。

**要求**：在 §13.3 落一版可执行录制/回放契约（fixture 路径+JSON 结构+op 列表+期望投影+录制脚本名+JS 侧 stub 方案+基线断言+compare 调用方式+大文件 182 SHA 流程），并把上述缺口用例列入必录集合；把 §13.4/§13.5 的 `engine_wiring`/跨域全键验收落到实际可跑命令或明确归 M2/M3 哪个 spec 的 fixture。

---

### B9. 引擎接线归属 / 切片与注入依赖边界未定

**位置**：spec L12、L128–143、L340–349、L977–981、L991–1013、L1057、L1066。

1. **归属矛盾**：spec 目标写“目标归属 `richer-collector`”，但 §1.4 `_createCollectors`、§3.7 `_checkWssDownGuard`、stop 顺序、`_wsPlatforms`、`_onTickBuffered` 等均为 `FourMemeWssTradingEngine`（richer-engine M5）代码；§13.4 L1057 又列 `engine_wiring::stop_order_and_no_set_experiment_id`，§13.5 L1066 要求集成测试断言 stop 顺序；同批 `external-market.md §0.1` 明确“引擎接线归 M5”。§13.1 模块布局没有 engine 模块，Q15 又标注“M5 消费”。须明确：M4 是否交付 `richer-engine` 侧最小接线（`_createCollectors`/stop/guard 的 Rust 实现）及归属测试放哪个 crate；若归 M5，则 §13.4/§13.5 的 `engine_wiring` 项应改为“M5 契约 + 本 crate 仅提供回调/hook 接口与 fake 组装测试”，并给出本 crate 可独立验收的边界。
2. **切片表缺项**：
   - 无 M4 切片编号/任务映射（external-market 有 S1–S7+M4-T1..T5），`scripts/backfill_token_creates.rs` 写“M4 后半或 richer-cli 挂载”未定；
   - 未列 `richer-collector/Cargo.toml` 需新增依赖（当前只有 `richer-core/serde/serde_json`，无 `richer-supabase`；`richer-fa` sink trait 放哪）；
   - §12.4 注入点遗漏 `launch-price.js` 纯函数（FM 现役 import `p0BnbFromMaxRaising`/常量，`richer-core::launch_price` 已有 `p0_bnb_from_max_raising` 可复用；§13.1 未写）、`BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl` 默认值与 fallback（FM/FL/SR/BF/CLI 五处使用，应纳入配置常量/EnvConfig）；`ethers` 的 `formatEther`/`AbiCoder`/`id` 虽在 RPC row 提到 ABI，但需明确十进制/舍入与 `ethers.formatEther` 的逐位口径（Number(formatEther(bigintWei)) 已在 §2.5 说明，注入表可引用）。
3. §13.2 列出的 `richer-supabase` 原语（PostgrestClient/insert/upsert/select chain `eq/in/gt/order/limit`/`{data,error}` 形状/错误 code+message）与当前 skeleton（仅 `SupabaseConfig/Filter{Eq,In}/page_ranges/range_header/headers`）差距明确，但无独立切片/测试清单/错误保留（23505、数据错误 regex）验收点。

**要求**：补引擎接线归属结论与切片任务表（含 Cargo 依赖、`richer-supabase` 原语子任务、`backfill_token_creates` 归属），§12.4 补 launch-price/BlockchainConfig 注入；把 §0.2 引用的“§13.6 端到端”补成实际章节或删除引用并写明归属上游。

---

### B10. “停用模块隔离：无 GMGN 引用”与现役 GMGN 路由组件冲突

**位置**：spec L967（§12.3）、L1070（§13.5）。

**事实**：collector 现役 `require('./router-events.js')`，该模块导出 `GMGN_ROUTER_ADDRESS`、`ROUTER_EVENT_SPECS`（GMGN/3508/01a2/d36b/296b/5994 六源）、GMGN Swap/FeeCollected 订阅与 `_handleRouterEvent` 映射；`FM/FL/SR` 注释/代码多处提到 GMGN 路由事件（sender 零 RPC 回查正源，属现役而非停用服务）。spec §12.3 L967 与 §13.5 L1070 的“无 ... GMGN 引用”若按字面 grep/验收会误删或误报。

**要求**：改为“无停用 GMGN 服务引用（`GmgnRiskCheckService`/`GmgnPreBuyService`/`GmgnWalletStats`/`GmgnEntryCheck`/GMGN HTTP API/`src/market-analysis/llm` 等）；`router-events.js` 的 GMGN 聚合路由地址/事件属现役 sender 解析订阅（§8），必须保留并迁移”。§13.5 同步改验收表述，并在停用依赖隔离检查列白名单（`router-events.js` 的 `GMGN_ROUTER_ADDRESS`、`sender-resolver.js` 的 routerMap 相关注释/字段）。

---

### B11. router-events 畸形 topics 行为与 §8.2“缺字段→null”不符

**位置**：spec L777–788（§8.2，尤其 L777–779、L788）。

**JS 实测**：`extractRouterEventUsers`：
- `log.topics = [null]`（已知 source address）→ **throw `TypeError: Cannot read properties of null (reading 'toLowerCase')`**；
- `topics = [123]` → throw `topics[0].toLowerCase is not a function`；
- `topics = [validTopic, null]` → 返回 null（因 byAddr[topic] 无 spec）；
- 已知地址 + topics 为空数组 → null；未知地址 → null；缺 `log.address` → null。
collector 路径：`_onMessage` 的 subscription 分支在 `ws.on('message')` try/catch 内（catch → `stats.decodeFailed++` + error 日志），直接调 `extractRouterEventUsers` 则抛错。spec §8.2 L777/L788 写“缺字段/缺 address → null（fail-safe）”，未覆盖 `topics[0]` 非字符串/undefined/null 的真实 throw 分支；§11.4 fuzz 明确包含“缺字段”。

**要求**：§8.2 精确列出 `topics[0]` 类型前置（`typeof topics[0] === 'string'` 才查表，否则按 JS 实际 throw 或明确决定 fail-safe null + 登记 divergence/Lead 裁定）；若逐字复刻，写清 collector `_onMessage` catch 使该畸形 router 帧表现为 `decodeFailed++` 且不中断；并将该输入加入 `router_decode_*` fixture。若决定 Rust 改成 fail-safe null，属行为差异，须登记 divergence 并由 Lead 裁定（不得静默收紧/放宽）。

---

## 3. 非阻断勘误与细节建议

1. **§3.5 L311 pending 回填调用**：写 `_processLog(item.logEntry, ts)`，JS 实际（FM:544/FL:586）为 `this._processLog(item.logEntry, this._blockTimes.get(item.blockNumber))`；常规路径与 head 同块等价，但应照源码写精确引用，避免异常/缓存陈旧时误用新 head 的 ts。
2. **§1.4 L142 stop 顺序（FL）**：JS FL `stop()` 先 flush → 丢弃未 settled 的 `_pendingDuringBackfill` → `_tokenRing.clear()`；spec 步骤 ⑤/⑥ 把 `_tokenRing.clear()` 写在丢弃前。FM 是先 clear（无 pending 丢弃）；虽 stop 期无观测差异，建议按实际顺序分列 FM/FL。
3. **§5.3 L509 日志条件**：JS FL 实时 `TokenQuoteSet` 的 `非 BNB 计价代币: ...` info 日志在 `if (applied && quoteToken !== ZERO_ADDRESS)` 内无条件打，预热 `_refreshQuoteRate` 仅在其内再判断 `!_quoteRates.has && !_quoteRateInflight.has`；spec 文字易读成日志也受预热条件限制，请拆开写。
4. **§0.2 L36 引用“§13.6”**：spec 无 §13.6；§0.2 的“录制事件流→采集→FA 因子全键”只在 §13.5 一句带过。补章节或改引用。
5. **§13.1 L1013 引用“§14 Q19”**：并发/顺序语义是 Q18（Q19 是负缓存/预热）；改引用。§4.3 L432 “见 §14 Q21 / Q3”中 Q3 与 launch price 无直接关系，建议只指 Q21；§13.3 L1028 `ws_router_sub_{gmgn_swap,fee,3501a2,d36b,296b,5994}` 的 `3501a2` 建议拆成 `3508,01a2`（6 源 id）。
6. **§13.5 L1065**：“直连 7 红线”只罗列 5 项证据，建议把 §1.5 其余两项（tvl 恒 0 / service key；wss-down 判据/实验级覆盖）也列出；并把验收 7 条与 §1.5 表编号一一对应。
7. **§13.4 测试映射**：`sender_resolver::full_chain_matrix` 不应要求移植 `C8[gang]`；`collector::tick_ring_pull_semantics` 建议明确引用 `_test_cheat_mem_pull_ticks` A1–A14（去 gang 参数）；`collector::tick_pipeline_two_phase_order` 建议引用 `_test_sender_resolver` B5–B10 **与** `_test_fa_deferred_wallet_feeding`；掉「two-phase 契约」并标明 B4 类表；新增 `collector::config_normalize_and_defaults`、`token_create_backfill::cli_contract`、`router_events::malformed_topics`（B11）建议测试名。
8. **§4.1 L408 / §4.5 L463 等行文**：TradeStop 顺序（B3）建议统一在 §4.1 表中新增“计数时机”列，并列出 `createDecoded/purchaseDecoded/saleDecoded/liquidityAdded/tradeStop/tokenCreated/tokenBought/tokenSold/quoteSetEvents/launchedToDex` 的精确位置。
9. **§2.2 L212**：`tokenMetaFromCreatePayload` 在 `src/trading-engine/core/token-create-meta.js` 的“九键”映射中，`graduationThresholdBnb` 只读 `gradAmtBnb`（FM info 无 → null），`launchPriceBnb` 只读 `payload.launchPriceBnb`（collector 不写）；spec 已写“collector info 无 → null”，建议顺带注明 `tokenMetaFromCreatePayload` 的 `createdAtSec` 用行 `block_time` 的 epoch 秒（`new Date(blockTime).getTime()/1000`），与 collector payload 的 `blockTimeMs` 无直接键名关系，防 fixture 误改 payload 键。
10. **§6.2 `_applyWalletAggregation` 口径**：spec 概称“holders/K 组/holderTrend/GMGN routedBuy”，建议补“`wallet = sender_address || trader_address`（defer 价格段无 wallet 段）”与“`priceAcepted` 透传用于 smartBot”已在 §2.3/§6.2；细节可引用 `_test_fa_wallet_denomination` / `_test_fa_deferred_wallet_feeding` 而不重复。
11. **§11.4 fuzz 建议**：补“畸形 router topics（null/非字符串）”“stats 计数 vs decode 失败”“quote_token 在 FM/FL `_feedWallet` 差异”“WBNB case / zero quote cache”三类；fuzz 对 stats 的期望建议按事件独立对比（不要只比总和）。
12. **§12.1 gang 边界**：`token-create-meta.js` 的 gang 分支 lazy require gang 常量已说明；建议同时写“Rust `richer-collector` 不编译/不链接 `gang-ankr-ws-collector`，`resolvePlatforms('gang')` 在 Rust collector 入口必须显式拒绝/报错（见 Q15）”，与 §13.5/L1070 的验收措辞一致。

---

## 4. Fixture / harness 可实施性评估

**正面**：§13.3 覆盖了主要资产类别（WS 帧、FM/FL 10 事件、RPC 响应、DB 行、纯算法、端到端），§12.4 给出了 `WsTransport/RpcClient/Clock/DbClient/TokenPoolSink/FactorSink/LatencySink/EnvConfig/Logger` 注入职责，`richer-core` 已有 `jsnum`/`launch_price`/compare/codec 可复用；用 ethers 合成 ABI 帧 + canned RPC JSON 回放完全可行；大文件放 182 的策略与 `fixture-index.json` 一致。

**但不满足“可直接派工录制”**（B8）：
1. 无具体 fixture 文件路径/JSON schema/ops/期望投影/录制脚本名/JS 侧 stub 方案（对比 `external-market.md §7` 逐 fixture 列路径与必含用例，当前明显不足）。
2. JS oracle 生成路径未定：collector 无 transport/DB/clock 可注入 seam；现有测试靠打桩私有字段/原型，录制脚本需要明确 monkeypatch 清单（`ws` 构造器、`ethers.JsonRpcProvider`/`Contract`、`dbManager.getClient`、`Date.now`、`latencyTrace`）或改用“合成事件流 → JS 真实例 → 录输出”并固定时钟。
3. 必录集合缺 B2/B3/B4/B11/Q3/Q6/Q7/Q8/Q21 以及 LAT-4 非 OPEN/NaN、WR 生命周期、backfill 异常、配置校验 throw、CLI dry/写/回读的具体场景与断言字段级（见 B8 第 3 点）。
4. `compare.cjs` 对接未定义：流式 WS/RPC 场景的期望应序列化为 compare 可吃的 JSON（对象键序无关、缺失≠null、浮点 ≤1e-9），并明确 float→rounded 键与 path-dependent 键的容差/实录规则（与 M1-T4b §2.5 一致）。
5. 建议的最小落地：先在 `scripts/rust-parity/` 建 `collector-fixture-harness.cjs` + `record-collector-fixtures.cjs`，定义固定 schema（如 `{id, baseline, ops:[{t_ms, op, ...}], expect:{tickRows, eventRows, callbacks, stats, ring, events, error}}`），Rust 侧 `parity::collector_replay_*` 用同一 schema；先录 6 个纯逻辑/单文件用例（router_events、backfill_plan/normalize、ring_pull、watermark、wr_retry、quote_math），再录 WS/RPC 集成场景。

---

## 5. 23 OQ 处理完整性对照

（除注明外，行号指 spec §14 L1079–1101；R=已给结论，O=未决，P=与 Lead 裁定不符/缺执行细节）

| # | 主题 | spec 现状 | Lead 裁定/QA 判定 |
|---|---|---|---|
| Q1 | `_test_sender_resolver` 基线红 + contracts 校验 | 问 fail-fast vs 夹具；§11.2 建议 Rust 构造校验 | P：按 Lead 红=夹具/环境，不得放宽产品语义；默认保持 JS 构造语义，若加校验须 divergence+签字（补第三红见 B6） |
| Q2 | flap session 基线红 | 建议修测试桩；§11.2 语义必须迁移 | R（补入 Lead 裁定与“允许同步修 JS 夹具，不改 LAT-3 预热”） |
| Q3 | FM `quote===WBNB_BSC` 死分支 | §4.3 保留逐字；Q3 推荐逐字 | P：补 Lead 裁定 + “登记 divergence/说明”的具体落点 + fixture |
| Q4 | SR 路由映射键大小写 | 问复刻/归一，未决 | O：真实 quirk；缺默认处置/裁定（建议逐字+fixture 或 Lead 裁定） |
| Q5 | `_processedTickKeys` 大小写 | 问复刻/归一，未决 | O：缺默认处置 |
| Q6 | `flushIntervalMs` 500 vs 2000 | 建议 500 并注明；§1.1 表两层 | P：按 Lead 明确“default.json 500 优先、代码缺省 2000 按 JS”两层缺一不可，配单测 |
| Q7 | WR start 前/stop 后 enqueue | 问复刻/拒绝，未决 | P：按 Lead 写“JS 观测语义复刻 + 标未定义生命周期 + fixture” |
| Q8 | pending `rpcRequested` 无重试 | 问是否逐字，未决 | P：按 Lead 逐字 300ms 无重试；补 `_send` 非 OPEN 也置 true 的说明与 fixture |
| Q9 | FL `_loadQuoteMapFromDb` 无界 | 问逐字/性能另议 | O：缺结论（建议语义逐字+可流式等价优化+fixture 缩小集） |
| Q10 | watermark 按 `block_time` 排序 null 风险 | 问改序/过滤 | O：需 182 只读确认数据；改=divergence 需裁定 |
| Q11 | stats 字符串/日志文案是否对拍 | 问范围 | O：建议明确 stats/数值/回调纳入、日志文案排除或白名单 |
| Q12 | SR seq 裁剪不对称 | 问保持/修正 | O：涉及 cheat settle 早放行，需裁定（建议逐字+风险留档或 Lead 签修正） |
| Q13 | FL 裸调 `_processLog` | 建议统一 Result 传播；问是否登记 | R（补“登记 FL 异常路径说明；不复制 unhandled rejection”） |
| Q14 | 环 partial 升级 | 问保持/升级 | O：涉及 D4 拒买，需裁定（默认逐字） |
| Q15 | gang 平台配置行为 | 仅建议 fail-fast/仅历史读；Q15 待裁 | P：按 Lead 写死“不实例化 gang collector + 显式 fail-fast/忽略策略”，补 §12.1/§13.5 验收 |
| Q16 | await 统计双套 | 明确照抄两套字段 | R |
| Q17 | 四层数值精度 | 明确 f64 同序+容差+fuzz 超 2^53 | R（建议把验收命令与 fuzz 区间写进 §13.5） |
| Q18 | 并发/顺序执行器 | 问 Rust 策略；§13.1 有建议 | O：缺最终选择/fixture 绑定（且 §13.1 指向 Q19 错，见 §3.5） |
| Q19 | 负缓存×预热 | 明确复刻+fixture 桩前移 | R |
| Q20 | test-matrix 归属 | 问是否 PM 批量改；§0.2 计数错 | P：先修 §0.2 计数（B6）；归属改法待 PM/Lead |
| Q21 | `_fetchLaunchPriceBnb` 写 `0x0` 永久缓存 | 仅问“同行为或补防线”，**无建议** | P：按 Lead 明确建议逐字复刻 + divergence/Lead 裁定条件；补 fixture |
| Q22 | QuoteSet 回放 blockTimeMs | 无需改，确认 | R |
| Q23 | CLI 直接 insert vs WR | 问是否走 WR | O：建议默认逐字直接 insert+重复容忍；需写结论 |

**完整性结论**：23 条数量齐全、编号连续；但 Q3/Q6/Q7/Q8/Q15/Q21 未按 Lead 裁定落定（Q21 无明确建议、Q3 divergence 登记形式缺失），Q1/Q2 红处置与 Lead“不得放宽产品语义”的边界需改正，且 11 条 O（Q4/Q5/Q9/Q10/Q11/Q12/Q14/Q18/Q20/Q23 + Q13 的登记）无默认处置或裁定，不能直接进入实现/fixture（B7）。

---

## 6. 未决风险

1. **M1-T4b 与 collector 的跨 crate fixture 耦合**：`fa_two_phase_contract_reorder` 若不按 T4b §2.5 类表录制，会导致 collector/FA 任一侧的 path-dependent 键对拍失败；需要 M4/M1-T4b 共用单一录制 harness 并在 spec 引用同一规则。
2. **第三基线红及潜在同类红**：`_test_cheat_mem_pull_ticks` 与 `_test_sender_resolver` 同为 Node23 unhandled rejection + 空 contracts 夹具问题；修夹具或加 `--unhandled-rejections=warn` 在 182/CI 执行方式需统一说明（QA 建议在 QA 报告标注而非改产品语义）。其他以空 contracts 构造 collector 的测试（若有新增）可能同样红，验收时先加 warn 模式复跑判定。
3. **WBNB/Q21 等“按 JS 现状复刻”的潜在缺陷**：Q3 死分支、Q4 键大小写、Q5 dedupe 大小写、Q12 seq 裁剪、Q14 partial 升级、Q21 0x0 缓存均是 JS 现役已知 quirk；Rust 若顺手修正会打破逐位对拍并改变生产行为（如争抢盘型缓存）。必须在 spec/divergence 中逐条锁“默认逐字 / 修正须裁定”。
4. **Q9/Q10 数据依赖**：FL QuoteSet 全表 362 万行加载与 `block_time IS NULL` 排序风险需在 182 只读小结果确认（不在本地跑重查询）；未确认前 Rust 实现按逐字语义，避免把“性能优化”变成语义变化。
5. **M4 与其他 crate 的切片接口未签**：`richer-supabase` 原语、engine wiring、`launch_price` 复用、`FactorSink`/`TokenPoolSink` trait 边界若未在 spec/Lead 处定稿，多个研发切片会重复造接口或产生反向依赖（richer-collector ↔ richer-fa/engine）；建议像 T4b 一样把跨切片所有权签成流程门项。

---

## 7. 结论与放行条件

**`collector-core.md`：NEEDS-FIX。**

主链语义（topic0/ABI/事件字段/盘型与汇率/QuoteSet 回放/行环/水位/FA 喂食主体/两阶段/SR 六层/WR/BF/CLI/配置默认值/直连红线/stop 顺序）经源码逐行核对与独立 Node 探针 & 测试重放，**可作为实现基础**；但下列 **11 项 blocking** 必须在 rust-dev 开工与 fixture 录制前修正，并由 Lead 对 B7 中未决 OQ 与 B9 归属签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | 行环乱序排序数值例错误：输入 `(5,2,'z'),(5,1,'a'),(4,9,'b')` 实际应为 `['b','a','z']` | spec L642、L893 |
| B2 | FM `_feedWallet` 实带 `quote_token`（仅 FL 不带）；spec 写两平台均不带 | spec L223、L612、L1067 |
| B3 | stats 计数与 decode 顺序写反/未列：FM LiquidityAdded 后计、TradeStop 先计；FL TokenQuoteSet/LaunchedToDEX 后计 | spec L408、L463、L507、L523 |
| B4 | “wallet 段乱序收敛”过度断言；按 M1-T4b §2.5 分 (a)/(b)/(c) 类，path-dependent 键逐臂录 JS 期望；补 deferred emit 旧 timestamp | spec L606、L1033、L1067；M1-T4b §2.5 |
| B5 | FA 契约细节错：`_eprTickKey`=`t|tx|li` 优先（非仅 block+log）；`noteGraduation` 不更新 `poolInflowBnb` | spec L626、L628 |
| B6 | 基线红漏第三红 `_test_cheat_mem_pull_ticks`（133/0 warn）；漏列 `_test_fa_deferred_wallet_feeding`/`_test_tx_seen_receipt`；§0.2 matrix 计数/归属错（实为 7+7） | spec L37–40、L896–919、L1023–1058、L1072 |
| B7 | Lead 裁定未落 spec：Q3 divergence 登记、Q6 双缺省、Q7/Q8 决策、Q15 gang 写死、Q21 明确建议；Q1/Q2 与基线红/语义边界；其余 OQ 缺默认处置 | spec L439、L958、L1079–1101 |
| B8 | §13.3 fixture/harness 不可直接执行：缺路径/schema/ops/录制脚本/JS stub/compare 对接与必录边界用例 | spec L1023–1058、L1062–1063 |
| B9 | 引擎接线归属（richer-collector vs M5）与切片边界未定；依赖/注入清单缺 `launch_price`/`BlockchainConfig`、Cargo/`richer-supabase` 子任务、CLI 归属；§13.6 悬空 | spec L12、L991–1013、L1057、L1066；§0.2 L36 |
| B10 | “无 GMGN 引用”误伤现役 `router-events.js` GMGN 路由订阅（6 源之一）；应只禁停用 GMGN 服务 | spec L967、L1070 |
| B11 | router-events `topics:[null]`/非字符串在已知地址下 JS throw TypeError，非“缺字段→null”；collector 路径表现为 `decodeFailed++` | spec L777–788 |

修正后建议做一次针对性复审：复核 B1–B11 的修订文本 + §13.3/§13.4/§13.5 的可执行清单 + Lead 对 Q4/Q5/Q9–Q14/Q18/Q23 与 B9 归属的签字即可，无需重审已核对一致的主链。

---

## 8. r2 复验（2026-12-24，commit `717d31a0`）

- 复验对象：`docs/rust-migration/specs/richer-collector/collector-core.md`，commit `717d31a0`（`docs(rust-migration): M4 collector-core spec r2（B1-B11 闭合）`）；实测 sha256 = `3a16e2b37444834d54c107ac964ec94ea0792c5126d73703f07559b753b4f6d`（与协调者提供一致）；`wc -l` = 1269（协调者报 1270，差 1 行不影响内容；以 sha 为准）。
- 方法：读 r2 全文 diff（+318/-154）并对照基线 JS 源码、M1-T4b §2.5、`divergence.json`/`fixture-index.json`、`richer-core::platforms/launch_price`、`richer-supabase` skeleton、外部 `external-market`/`engine abstract` spec，复跑关键 Node 探针（WBNB 大小写、零 quote 缓存、SR 大小写、FM `_feedWallet` 键集、行环乱序）；只追加本报告，不改 spec/代码，不 commit。

### 8.1 B1–B11 逐项闭合

| 编号 | r2 修订 | 独立核对结论 |
|---|---|---|
| B1 | §6.3 探针与 §11.1 表、§13.3 `collector-ring`、§13.4 A9 全部改为 push `(5,2,'z'),(5,1,'a'),(4,9,'b')` → `['b','a','z']` | **闭合**；与 Node 探针一致，全文已无 `['z','a','b']` 残留 |
| B2 | §2.3/§6.1/§13.5/§5.8 改“FM `_feedWallet` 带 `quote_token`（14 键）/FL 不带（13 键）”，并给 FM 完整键序；`_feedFa` 两平台均带 | **闭合**；与 FM:1104、FL:1532-1548 源码及探针键集一致 |
| B3 | §4.1 新增“计数 vs decode/parse 先后”表；§4.5/§5.3/§5.5 改 FM LiquidityAdded decode→计数、TradeStop 计数→decode、FL QuoteSet/LaunchedToDEX decode→计数；§13.3 必录畸形 data stats | **闭合**；逐行核对 FM:750-751/788-790、FL:816-817/842-843 一致；TokenCreate/Purchase/Sale、FL TokenCreated/Bought/Sold 原有正确项保留 |
| B4 | §6.1 删除“wallet 段乱序收敛”，引用 M1-T4b §2.5 互斥单类表（47+22+13），列出 (c) 13 键及实测值；§6.2 补 deferred emit 旧 `tick.timestamp`；§13.3 `fa-two-phase-reorder.json` 三 arm 分路录、禁止全键等价；§13.5 同步 | **闭合**；与 M1-T4b §2.5/QA T4b B1 逐项一致 |
| B5 | §6.2 `_eprTickKey` 三支精确格式（collector 行 `t\|tx\|li`）；`noteGraduation` 改为只置 graduated + flap/fundsBnb>0 学 `_gradFundsThresholds`、不动 `poolInflowBnb`；§13.5 验收同步 | **闭合**；与 FA:7097-7106、FA:5172-5182 源码一致 |
| B6 | §0.2 重算 14=本域7+他域7、另列错分 3 与跨域锚 3；§11.2 增 `_test_fa_deferred_wallet_feeding` 49/0、`_test_tx_seen_receipt` 50、第三基线红 `_test_cheat_mem_pull_ticks` 133/0 warn；§13.4 映射 A1–A14、gang jsOnly、跨域锚；§13.5 登记三红 | **闭合**；实测数字与 §0.2 计数均与本机重放一致；`_test_gang_collector_decode.cjs` 存在，jsOnly 标记合理 |
| B7 | §14 全 23 条改为状态表：Q1/Q2/Q3/Q6/Q7/Q8/Q15/Q21 落入 Lead 裁定；其余给“默认逐字复刻/默认处置/已确认”+ divergence 门槛；§4.3/§9/§10/§12.1/§13.3/§13.5 同步落文 | **闭合**；Q1/Q2 红=环境/夹具且不放宽语义；Q6 500/2000 两层；Q7 JS 观测语义+未定义边界；Q8 no-retry 含 `_send` 非 OPEN；Q15 写死 fail-fast 不 fallback；Q21 明确建议逐字+安全警告+fixture；Q3 accepted-replicate+说明（见 8.3 注） |
| B8 | §13.3 重写为可执行契约：schema v1、投影/错误/undefined/NaN 规范、完整 ops 集、录制/回放脚本名、JS 侧 `ws`/`ethers`/`dbManager`/时钟 stub 方案、compare 命令与 `pathDependent`/`jsOnly` 规则、15 个必录 fixture 表与边界用例清单；§13.4 单测映射同步；§13.5 验收同步 | **闭合**（可派工录制）；残留为编码约定与既有 codec 的小不一致，见 8.3（非阻断） |
| B9 | 文件头/§1.4/§3.7/§13.1/§13.6 落定归属：M4=6 JS 源语义+trait+CLI+harness；M5 引擎接线；补 S1–S6/M4-T1–T6 切片、Cargo 依赖、模块布局、§13.2 `M4-T2S` 六项原语与四错误分支验收；§12.4 补 `launch_price`（`richer-core` 已有 `p0_bnb_from_max_raising` 实测存在）、`BlockchainConfig/默认 RPC`、`Scheduler`、`DbError`；补 §13.6 跨 crate 验收 | **闭合**；与 `richer-core::launch_price`/`platforms`、`richer-supabase` skeleton、`external-market`/M5 spec 归属一致；§0.2 的 §13.6 引用已落地 |
| B10 | §12.3/§13.5 区分停用 GMGN 服务（禁止）与现役 `router-events.js` GMGN 聚合路由地址/6 源订阅/`routerMap*` stats（白名单必须保留） | **闭合**；与 6 文件源码实际引用一致 |
| B11 | §3.2/§8.2 增 `topics[0]` 类型前置与四种输入行为；Rust 默认 `Err(RouterDecodeError::InvalidTopic0Type)`（不 panic/null）；collector 路径 `routerEvents++`→throw→外层 catch `decodeFailed++` + error 日志、不破坏订阅/映射；§11.4/§13.3/§13.4 增用例与测试名 | **闭合**；与 Node 探针（`[null]`/`[123]` throw、`[valid,null]`/未知地址 null）及 FM/FL 源码一致；小措辞见 8.3 |

### 8.2 r1 非阻断项闭合核对

- §3.5 pending 回填参数已改为 `this._blockTimes.get(item.blockNumber)`（并注明勿用新 head ts）——闭合。
- §1.4 FL stop 顺序已分列 `flush → 丢弃未 settled pending → ring.clear`（FM `flush → ring.clear`）——闭合。
- §5.3 FL 实时 TokenQuoteSet 日志/预热已拆两层——闭合（顺序细节见 8.3）。
- §0.2 的 `§13.6` 悬空引用已补 §13.6 小节——闭合。
- §13.1 的 `§14 Q19` 已改 Q18；§4.3 仅指 Q21；`3501a2` 已移除——闭合。
- §13.5 直连 7 红线已逐条列 ①–⑦ 对应 §1.5——闭合。
- §13.4 测试映射已改 `_test_cheat_mem_pull_ticks` A1–A14/`_test_fa_deferred_wallet_feeding`/`_test_tx_seen_receipt` 及 gang `jsOnly`——闭合。
- §4.1 stats 顺序表、§2.2 `tokenMetaFromCreatePayload` 九键/`createdAtSec`、§6.2 wallet COALESCE、§11.4 fuzz 增补、§12.1 gang 边界——均闭合。

### 8.3 r2 残留非阻断（不阻塞放行；建议实现/录制前顺手改）

1. **fixture 编码约定与既有 codec 不一致（§13.3 L1103/L1136/L1152/L1154）**：spec 规定 `NaN/±Infinity` 用 `{"$nonFinite":"..."}`、BigInt 用 `{"$bigint":"..."}`、并称“`js-numeric` 不支持 `$jsBigInt`”；但仓库现行 `scripts/rust-parity/core-fixture-codec.cjs` 与 `rust/crates/richer-core/src/jsnum/fixture.rs` 已支持 `$jsNumber`/`$jsBigInt`（codec 顶层注释与 encode/decode 实测），`compare.cjs` 也不识别 `$nonFinite`/`$bigint`（按普通对象结构比较）。若 JS recorder 用 codec、Rust harness 用 `$nonFinite` 会直接失配；若双方都照 spec 自定编码则 `compare.cjs` 的“识别”说法不成立。建议二选一：统一复用 `$jsNumber`/`$jsBigInt`（推荐，少一套协议），或在 §13.3/§13.4 明确 compare 双侧需新增 `$nonFinite`/`$bigint` 识别并作为 M4-T5 子任务；同时更正“js-numeric 不支持 $jsBigInt”表述。
2. **schema 示例 `new_collector` 缺 ws 端点**（§13.3 L1115-1117）：示例 config 仅 `{fourmemeWs:{contracts:{}}}` 后直接 `start`；按 FM/FL `start()` 的 JS 语义，`endpointFrom` 未设且无 `endpoint`/env 时 `_wsUrl=null` 会 throw「缺少 ankr WSS 端点」。示例应补 `endpoint`（或注明 harness 注入 `ANKR_WS_URL`/`endpointFrom`），否则按示例录 `collector-router-events` 会在 start 失败。
3. **`clock_advance_ms` / `timer_advance_ms` 约定略歧义**（§13.3 L1121-1122/L1143）：ops 说明先写两者分工“分别测 TTL 与 timer”，随后写“简化约定统一 clock_advance_ms 同步推进时钟并运行到期定时器”；建议明确最终只保留一种推荐语义（并说明 timer_advance_ms 是否仍实现）。
4. **§5.3 TokenQuoteSet 两层顺序**（L528-531）：JS 实际先 `if (!has && !inflight) _refreshQuoteRate(...).catch()` 再 `logger.info`；spec 编号 1 日志、2 预热次序反了；均为 fire-and-forget/日志，非行为差异，建议对齐源码顺序。
5. **§8.2 `[validTopic0, null]` 原因措辞**（L817）：GMGN 地址 + `ROUTER_SWAP_TOPIC0` 查表是命中（spec 存在），返回 null 是因为 topics-kind 的 `slots [1,2]` 均无 truthy 槽位；应写“查表命中但槽位缺失/或未知组合查表未命中均返回 null”，避免实现者误以为查表行为不同。
6. **Q5/Q14 fixture 实体未点名**：§14/§13.5 都说“fixture 锁定”，但 §13.3 文件表未明确列出 Q5 mixed-case dedupe 双计（`collector-e2e-fourmeme` 只写“dedupe 裁剪”）与 Q14 trade 先到 lazy partial 后迟到 create 不升级（`collector-ring` 只写重复 create 不重置/未播种/复活）；建议在对应 fixture 行补这两条，防录制遗漏。
7. **Q3 说明登记形式**：Lead 要求“逐字复刻并登记 divergence/说明”；r2 在 §4.3/§14 Q3 写了完整说明并声明“与 JS 一致无需新增 divergence 条目”（合理，因为 Rust≡JS 无行为差异）。若 Lead 仍要求在 `divergence.json` 留一条说明性条目，由 Lead 决定即可，不影响实现语义。
8. **§13.5 命令写法**：`cargo test --manifest-path rust/Cargo.toml -p richer-collector --workspace` 中 `-p` 与 `--workspace` 语义叠加；建议统一为 `cargo test -p richer-collector`（或 `--workspace` 跑全仓）并明确 M4 验收跑哪条。

### 8.4 23 OQ 复验

r2 §14 表 23 条编号连续、状态齐全；Lead 先行裁定逐项核对：
- Q3/Q6/Q7/Q8/Q15/Q21 与 Lead 裁定一致；Q21 明确建议逐字复刻并给安全警告/divergence 门槛，fixture 指明 `collector-quote-math`。
- Q1/Q2 基线红=测试环境/夹具问题、不得放宽产品语义、LAT-3/LAT-4 必迁，与 Lead 一致；第三红亦按同口径登记。
- 其余 OQ（Q4/Q5/Q9/Q10/Q11/Q12/Q13/Q14/Q16/Q17/Q18/Q19/Q20/Q22/Q23）均有明确“默认逐字复刻/默认处置/已确认”与 divergence 门槛；Q10 保留“182 只读小确认”数据依赖项，不改语义。
- 未发现与 Lead 裁定或产品语义冲突的 OQ 条目。

### 8.5 最终结论

**`collector-core.md` r2（commit `717d31a0`，sha256 `3a16e2b37444834d54c107ac964ec94ea0792c5126d73703f07559b753b4f6d`）：PASS。**

- B1–B11 全部实质闭合，r1 非阻断项全部闭合；无剩余阻断项。
- 放行后的流程项（非阻断）：① Lead 若需在 `divergence.json` 为 Q3 留说明性条目则补一行；② PM 按 §0.2/Q20 同步 `test-matrix.json` 本域归属（3 项错分 + 跨域锚备注）；③ fixture 录制前按 8.3 第 1/2/3 条统一编码与示例端点/时钟 op 约定，并在 §13.3 补 Q5/Q14 两条显式用例（不改语义）。
- 复核证据：B1 行环、B2 键集、WBNB 大小写、Q21 零 quote 缓存、B11 畸形 topics、三基线红（256/34/133）、`_test_fa_deferred_wallet_feeding` 49/0、`_test_tx_seen_receipt` 50 项等均与本机 Node v23.4.0 实测一致；`richer-core::launch_price` 导出与 `richer-supabase` skeleton、`fixture-index.json largeFixtures` 结构核对一致。
