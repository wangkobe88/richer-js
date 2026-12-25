# richer-collector · 采集内核（fourmeme/flap ankr WSS + SenderResolver + WssEventWriter + TokenCreate 回填）语义规格（M4）

> 状态：spec r2（M4 修订版：闭合 QA 预审 `docs/rust-migration/gates/qa-m4-spec-review-collector-core.md` B1–B11 + 非阻断；Lead 对 OQ 的裁定与默认处置见 §14）
> 语义基线：`093732b3`（JS 冻结 tag `rust-migration-base-20261224`）
> JS 源（行数按基线）：
> - `src/collectors/fourmeme-ankr-ws-collector.js`（1707 行，下称 **FM**）
> - `src/collectors/flap-ankr-ws-collector.js`（1862 行，下称 **FL**）
> - `src/collectors/sender-resolver.js`（815 行，下称 **SR**）
> - `src/collectors/router-events.js`（180 行，下称 **RE**）
> - `src/collectors/wss-event-writer.js`（176 行，下称 **WR**）
> - `src/collectors/token-create-backfill.js`（288 行，下称 **BF**）
> - 引擎接线：`src/trading-engine/implementations/FourMemeWssTradingEngine.js`（下称 **ENG**，`_createCollectors` 1268-1372 / `stop` 1914-2030 采集段 1935-1965 / `_runMainLoop` 1670-1674 / `_checkWssDownGuard` 6314-6352）
> - 下游接口：`src/services/FourMemeFactorAggregator.js`（下称 **FA**）、`src/core/token-pool.js`、`src/trading-engine/core/latency-trace.js`
> 目标归属（**QA B9 落定**）：采集内核实现/生命周期/纯算法/传输与依赖 trait/CLI 薄壳/本域 fixture harness 归 **`richer-collector`（M4）**；`richer-supabase` 承接 PostgREST upsert/insert/select 传输原语（M4 子任务 `M4-T2S`）；**引擎接线**（`FourMemeWssTradingEngine._createCollectors`/stop 顺序/`_checkWssDownGuard`/`_wsPlatforms`/hooks/`TxSeenSignal` 挂载）归 **`richer-engine`（M5）**——本文 §1.4/§3.7 为 M5 可验收契约，M4 只提供接口 + fake 组装测试，不实现引擎；交易器归 M5。
> 不在本 spec 范围（归属另档，见 §12）：`gang-ankr-ws-collector.js`（**门 0 裁定不迁**，常量留 JS 仓）、`external-market-watcher.js` + `external-market/*`（external-market spec）、FA/回测/门层内部算法（M1/M2/M3 spec；本文只锁采集侧喂入契约与反证点）、交易器（`_test_flap_quote_conversion` 等实属 trader）。

本文件是**可执行语义规格**：全部行为按 JS 源码逐行核对 + 基线 Node v23.4.0 探针实测；Rust 必须与 JS 逐位对拍（字符串/布尔/null/对象结构/列表顺序逐位；浮点 abs/rel ≤1e-9）。**不自行改策略语义**；歧义/基线红集中列 §14。

---

## 0. 范围与映射

### 0.1 导出清单

| 文件 | `module.exports` | 语义摘要 |
|---|---|---|
| FM | `FourMemeAnkrWsCollector`、`TOPIC0_MAP` | four.meme TokenManager2（+可选 V1）WSS 采集：TokenCreate/TokenPurchase/TokenSale/LiquidityAdded/TradeStop |
| FL | `FlapAnkrWsCollector`、`TOPIC0_MAP`、`FLAP_TOTAL_SUPPLY` | flap Portal WSS 采集：TokenCreated/TokenBought/TokenSold/LaunchedToDEX/TokenQuoteSet；`FLAP_TOTAL_SUPPLY = 1e9` |
| SR | `SenderResolver`、`resolveAnkrHttpUrlFromEnv`、`DEFAULT_RPC_URLS`、`KIND_EOA`（`'eoa'`） | `sender_address` 解析链 + 路由映射 + per-token 水位等待 |
| RE | `GMGN_ROUTER_ADDRESS`、`ROUTER_SWAP_TOPIC0`、`ROUTER_FEE_TOPIC0`、`ROUTER_EVENT_SOURCE_ADDRS`、`ROUTER_EVENT_TOPIC0_WHITELIST`、`ROUTER_EVENT_SPECS`、`ROUTER_EVENT_SUBSCRIPTION`、`extractRouterEventUsers` | 6 个聚合路由源 / 7 个 topic0 的双键解码 + 订阅参数 |
| WR | `WssEventWriter` | `wss_events` 写入 + per-row 重试队列 + 水位告警 + 停机冲刷 |
| BF | `TOKEN_CREATE_BACKFILL_DEFAULTS`、`normalizeTokenCreateBackfillConfig`、`planTokenCreateBackfillRange`、`resolveAnkrHttpFromEnv`、`loadTokenCreateWatermark`、`backfillMissedTokenCreates` | 停机空窗 TokenCreate 启动回填（纯逻辑 + 主流程） |

### 0.2 矩阵 / 测试映射

- `pointtype-arm-matrix.json`：**无 collector 条目**（本模块不定义 pointType / sellPointType / gateArm / factorKey）。但采集产出的 tick 行、行环、FA 喂食顺序是全部 29 个 pointType / 119 门臂 / 490 因子键的原料，跨 crate 端到端对拍归属见 **§13.6**（`collector→FA` replay 由 M2/M3 fixture 与 M1-T4b 类表共同驱动）。
- `test-matrix.json` 中 `suggestedCrate='richer-collector'` 的 **14 项 = 本域 7 + 他域 7**（QA B6 重算）：
  - **本域 7（本 spec 覆盖）**：`test/_test_embedded_collector_architecture.cjs`、`_test_sender_resolver.cjs`、`_test_wss_event_writer_retry.cjs`、`_test_token_create_backfill.cjs`、`_test_fourmeme_quote_conversion.cjs`、`_test_watcher_quote_conversion.cjs`、`_test_flap_session_created_backfill_bypass.cjs`。
  - **矩阵分错 crate 但属本域 3（应改 `richer-collector`）**：`_test_tick_buffer_watermark.cjs`（现 `richer-analysis`）、`_test_wait_token_idle_event.cjs`（现 `richer-analysis`）、`_test_backtest_quote_token_passthrough.cjs`（现 `richer-backtest`，作为 quote_token 透传契约锁引用）。
  - **矩阵分到 `richer-collector` 但实属他域 7**：`_test_flap_quote_conversion.cjs`、`_test_flap_minout_signal_anchor.cjs`、`_test_flap_tax_guard.cjs`、`_test_fourmeme_actual_received.cjs`（交易器 → `richer-engine`）；`_test_fourmeme_fa_factors.cjs`（FA → `richer-fa`）；`_test_external_market_watcher.cjs`、`_test_external_trailing_exit.cjs`（external-market spec）。
  - **跨域锚（非 matrix 本域，但须列入本 spec 对拍/验收）**：`_test_cheat_mem_pull_ticks.cjs`（现 `richer-analysis`；**A1–A14 三 collector 行环权威 oracle**，其中 FM/FL 段为 Rust 对拍 oracle、gang 段 `jsOnly`；D3 引擎分派归 M5）；`_test_fa_deferred_wallet_feeding.cjs`（FA 域，49/0；两阶段/chainLate/lastTickAt + collector 源码锁，直接 oracle）；`_test_tx_seen_receipt.cjs`（engine/trader 域，50 项；`_onTickEmitted` 首行钩子契约）。
  - `ledger.json` 模块：`collector.wss`（`richer-collector`，M4，pending）与 `collector.external-market`（另档）；矩阵归属由 PM 按本节建议批量同步（§14 Q20）。

---

## 1. 配置、环境与生命周期

### 1.1 配置缺省值（`config/default.json` + 代码回退）

`config/default.json` 的 `fourmemeWs` / `flapWs` 段由 `ENG._createCollectors` 逐平台浅合并实验级覆盖（§1.3）。**缺省值表**（配置值 vs 代码回退）：

| 键 | 配置段 | default.json | 代码回退（FM:138-152,219-225 / FL:154-167,224-233） |
|---|---|---|---|
| `endpointFrom` | both | `'env'` | 非 `'env'` 时读 `config.endpoint` |
| `contracts.tokenManagerV2` | fourmeme | `0x5c952063c7fc8610FFDB798152D69F0B9550762b` | `''`（空串→下游 ethers Contract 报错） |
| `contracts.tokenManagerV1` | fourmeme | `0xEC4549caDcE5DA21Df6E6422d448034B5233bFbC` | `''` |
| `subscribeV1` | fourmeme | `false` | `config.subscribeV1 === true` |
| `contracts.portal` | flap | `0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0` | `''` |
| `pingIntervalMs` | both | `10000` | `\|\| 10000` |
| `reconnect.minDelayMs` | both | `2000` | `\|\| 2000` |
| `reconnect.maxDelayMs` | both | `60000` | `\|\| 60000` |
| `tickBuffer.flushIntervalMs` | both | **500** | `\|\| 2000`（⚠ 配置 500 生效；缺省对象才 2000） |
| `tickBuffer.flushThreshold` | both | `100` | `\|\| 100`（`>=` 触发立即 flush） |
| `tickBuffer.batchSize` | both | `500` | `\|\| 500` |
| `tickBuffer.alertThresholdRows` | both | `100000` | `?? 100000` |
| `tickBuffer.alertReAlertMs` | both | `600000` | `?? 600000` |
| `minTickBnb` | both | `0.001` | `?? 0.001` |
| `bnbUsd.refreshMs` | both | `60000` | `\|\| 60000` |
| `quoteRate.ttlMs` | both | `30000` | `?? 30000` |
| `quoteRate.staleMaxMs` | both | `300000` | `?? 300000` |
| `quoteRate.negTtlMs` | both | `60000` | `?? 60000` |
| `quoteRate.v2MinWbnbReserve` | both | `0.01` | `?? 0.01` |
| `quoteRate.retryDelayMs` | fourmeme | `1000` | `?? 1000` |
| `quoteRate.retryMaxAttempts` | fourmeme | `3` | `?? 3` |
| `quoteRate.backfillRpcUrl` | flap | `'ankrFromEnv'` | `?? null`（null=回退主 rpcUrl） |
| `quoteRate.fullBackfillMinutes` | flap | `43200`（30 天） | `?? 43200` |
| `quoteRate.pendingBackfillMax` | flap | 未配置 | `?? 50000` |
| `tokenCreateBackfill` | both | 未配置 → **缺省开** | `normalizeTokenCreateBackfillConfig(undefined)` → `{enabled:true,maxBlocks:20000,overlapBlocks:50,chunkBlocks:5000,rpcUrl:null}` |
| `dryRun` | both | 未配置 | `=== true` 才开 |
| `wssGuard`（引擎读） | both | `wssDownGuardMs:900000`、`downGuardSelfHealMs:300000` | `ENG` 247-249 `?? 15min / ?? 5min` |

`senderResolve`（**ENG 只读 `baseConfig.senderResolve`，不合并实验级**，ENG 1285-1292）：

| 键 | default.json | SR 代码回退（SR:100-128） |
|---|---|---|
| `enabled` | `true` | 必须 `=== true` 才构造 resolver |
| `rpcMode` | `'urls'` | `\|\| 'urls'`；`'ankrFromEnv'` 推导失败 **throw**（fail-loud，SR:770-774） |
| `rpcUrls` | 5 个 dataseed 域名 | 空/非数组 → `DEFAULT_RPC_URLS`（同 5 域名，SR:71-77） |
| `concurrency` | `8` | `?? 4` |
| `backlogLimit` | `20000` | `?? 20000` |
| `retryLimit` | `2` | `?? 2` |
| `retryDelayMs` | `3000` | `?? 3000` |
| `kindCacheLimit` | `200000` | `?? 200000` |
| `txFromCacheLimit` | `50000` | `?? 50000` |
| `logEvery` | `10000` | `?? 10000` |
| `callTimeoutMs` | `0` | `?? 0`（0=关，不包超时） |
| `blockCacheLimit` | `16` | `?? 16` |
| `routerEventMapLimit` | `50000` | `?? 50000` |
| `routerEventMap` | 未配置 | getter `!== false` → 默认 true |
| `seqCacheLimit` | 未配置 | `?? 100000` |
| `shapeBreakerThreshold` | 未配置 | `?? 10` |
| `shapeBreakerPauseMs` | 未配置 | `?? 600000`（10min） |
| `wssInflightLimit` | 未配置 | `?? 32` |
| `wssRequestTimeoutMs` | 未配置 | `?? 8000` |
| `wssErrorBreakerThreshold` | 未配置 | `?? 5` |
| `wssCooldownMs` | 未配置 | `?? 600000`（10min） |

- **`tickBuffer.flushIntervalMs` 两层缺省（Lead Q6 裁定）**：`config/default.json` 的 `fourmemeWs/flapWs.tickBuffer.flushIntervalMs = 500` 在读取配置对象时生效；仅当配置对象/该键缺失时，JS `this._tickBufferCfg.flushIntervalMs || 2000` 回退为 `2000`。Rust 配置归一必须显式保留两层（不得把 500 写成代码缺省或把 2000 写成运行时缺省）；各配单测（§13.4 `collector::config_normalize_and_defaults`）。

### 1.2 环境变量与端点推导

- WSS 端点：`config.endpointFrom === 'env'` → `process.env.ANKR_WS_URL || (process.env.ANKR_API_KEY ? 'wss://rpc.ankr.com/bsc/ws/'+ANKR_API_KEY : null)`；否则 `config.endpoint || null`（FM:134-136 / FL:150-152）。`start()` 时端点仍空 → `throw`（FM:292-294 / FL:322-324）。
- ANKR HTTP（归档/回填/helper）：三处各自独立实现、语义逐字相同：`resolveAnkrHttpUrlFromEnv`（SR:83-89）、`resolveAnkrHttpFromEnv`（BF:76-82）、`FM._resolveAnkrHttpUrl`（FM:1352-1360）；`FL._resolveBackfillRpcUrl`（FL:1134-1145）。
  - 规则：取 `ANKR_WS_URL.split('/').pop()`；长度 `>= 20` 才认作 key；否则取 `ANKR_API_KEY`（长度 `>= 20`）；有 key → `https://rpc.ankr.com/bsc/<key>`，否则 `null`。无 key 的 `wss://rpc.ankr.com/bsc/ws` 尾段 `'ws'` 不合格。
- 链上 RPC（非 ANKR）：
  - SR：`rpcMode='urls'` → `rpcUrls` 池（5 dataseed）；`'ankrFromEnv'` → ANKR HTTP；`_makeProvider(url)` = `new ethers.JsonRpcProvider(url, 56, { batchMaxCount: 1, staticNetwork: true })`（SR:803-805）。
  - FM/FL `_fetchBnbUsd` 与 `_ensurePcsContracts`：`BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl` = `https://bsc-dataseed1.binance.org/`（`src/utils/BlockchainConfig.js:100-112`）。FM `_ensurePcsContracts` 用 `{batchMaxCount:1}`（FM:1335），helper 用 ANKR HTTP `{batchMaxCount:1}`（FM:1342-1343）；FL `_ensurePcsContracts` 直接 `new JsonRpcProvider(rpcUrl)`（FL:1021，无 batchMaxCount）。
  - 回填 provider：FM/FL `_makeTokenCreateBackfillProvider(rpcUrl)` = `new ethers.JsonRpcProvider(rpcUrl, 56, { batchMaxCount: 1 })`（FM:839-841 / FL:1324-1326）；FL QuoteSet 回放 provider 同款（FL:1176-1178）。
- Supabase：**一律 `dbManager.getClient()`（service key 优先：`SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY`，`src/services/dbManager.js:62-88`；anon 对 `wss_*` 被 RLS 静默过滤 = 红线）**。懒获取：FM/FL 在 `_flushTickBuffer` / 回填 / `_loadQuoteMapFromDb` 首次需要时 `require('../services/dbManager')`；WR 在 `start()` 取。

### 1.3 实验级配置覆盖

- ENG `_createCollectors`（1298-1330）：对每个 `_wsPlatforms()` 平台取 `sectionCfg = {...baseConfig[section], ...experiment.config[section]}`，构造 `new Ctor({ [section]: sectionCfg }, logger, tokenPool, factorAggregator, callbacks, senderResolver)`。
  - `_wsPlatforms()` = `resolvePlatforms(experiment.config.platform)`（`'both'` → `['fourmeme','flap']`（刻意不含 gang）；`'flap'` 子类 → `['flap']`；缺省 → `['fourmeme']`）。
  - 浅合并仅顶层：实验级 `fourmemeWs.minTickBnb` 覆盖生效（架构单测 A4：`_minTickBnb === 0.777`）；对象键（`tickBuffer`、`quoteRate`）整对象替换，不深合并。
  - 引擎级参数（debounce 等）读 `_wsConfigSectionName()` 单段（both 恒 `fourmemeWs`）；collector 两平台各读各自段。

### 1.4 构造 / 启动 / 停止顺序（★红线；**ENG 接线=M5 契约，M4 只提供接口与 fake 组装测试**）

- **归属**：以下 1–7 / 启动 / 停止的 `FourMemeWssTradingEngine` 代码属 **`richer-engine`（M5）**；M4 `richer-collector` 交付可挂载的 `start/stop/submit/enqueue/callbacks/hooks` 接口，并以 fake host 断言本段契约（§13.4 `collector::engine_host_contract_fake`）。
- **构造零副作用**：FM/FL/SR 构造仅建字段/Map/统计与配置归一化（`normalizeTokenCreateBackfillConfig` 可在此 throw）；不建 WS、不建 timer、不取 supabase、不建 provider（全懒）。
- ENG 构造期 `_createCollectors`（1268-1372）：
  1. `baseConfig.senderResolve.enabled === true` → `this._senderResolver = new SenderResolver(senderCfg, this.logger)`；否则 `this._senderResolver = null`（collector 收 null → 无 resolver 直推路径）。
  2. `this._eventWriter = new WssEventWriter(this.logger); this._eventWriter.start();`（先于 collector 起 30s 重试定时器）。
  3. `this._txSeenSignal = (this._isLive && this._liveTxReceiptViaWss) ? new TxSeenSignal() : null`（`liveTxReceiptViaWss` 缺省 true）。
  4. 逐平台 `new Ctor(...)`，callbacks：
     - `onTokenCreate(info)` → `eventWriter.enqueue('token_create', platform, info)` + `_handleNewToken(info, platform)`
     - `onBackfillTokenCreate(info)` → **仅** `eventWriter.enqueue('token_create', platform, info)`（不注册 pool/FA、不写 experiment_tokens、不播种行环）
     - `onGraduation(info)` → `eventWriter.enqueue('graduation', platform, info)` + `_handleGraduation(info)`
     - `onQuoteSet`：仅 `platform === 'flap'` → `({token, quoteToken, blockNumber, logIndex, blockTimeMs, txHash}) => eventWriter.enqueue('token_quote_set', 'flap', info)`；fourmeme 为 `null`
  5. 注入钩子：`collector._onTickBuffered = row => tpaGateService.ingestWalletTick(row)`；`collector._onTickEmitted = txHash => { if (txSeenSignal) notify(txHash) }`；`collector._onTickBufferHighWatermark = len => { if (!telegramNotifier) return; sendMessage(...).catch(()=>{}) }`；`collector._platformLabel = platform`。
  6. 入 `_collectors` 数组与 `_collectorsByPlatform` Map（both 双 collector 共享同一 resolver/writer 实例）。
  7. **★绝不调 `collector.setExperimentId`**（08-27 防线；ENG 全文件 `.setExperimentId(` 出现次数 ≡ `logger.setExperimentId(` 次数，单测 `_test_embedded_collector_architecture` F5 锁）。collector 虽有 `setExperimentId` 方法（FM:277-279 / FL:307-309），引擎不调用 → `tickRow.experiment_id` 恒 `null`。
- **启动**：`ENG._runMainLoop` 首段 `for (const c of this._collectors) c.start();`（ENG:1670-1674）。`start()` 顺序（FM:291-307 / FL:321-337）：置 `stats.startTime=Date.now()` → `_connect()`（建 WebSocket，事件驱动，open 后发订阅）→ 挂 `_tickFlushTimer`（`flushIntervalMs`）→ `_fetchBnbUsd()` + 挂 `_bnbUsdTimer`（`refreshMs`）→ `_startHeartbeat()`（30s）→ info 日志。
- **停止**（ENG `stop` 1935-1965）★不可换序：① `await this._eventWriter.stop()`（先冲刷 create 事件，防丢 token 永久不可见）→ ② `await this._senderResolver.stop()`（残余/在途行 NULL 回推进 tickBuffer，此时 collector 仍在才能收）→ ③ 逐 collector `await c.stop()`（flush tickBuffer + 关 WS）→ ④ externalMarketWatcher.stop。各自独立 try/catch。
  - collector `stop()`（FM:309-338 / FL:339-376）：① reject `_rpcPending` 全部（`wss_stopped`，`wssRpcErrors += size`）→ ② ws `removeAllListeners()`，`CONNECTING` 态 `terminate()` 否则 `close()`，`_ws=null` → ③ 清全部定时器（FM: ping/heartbeat/tickFlush/bnbUsd/reconnect/pendingFallback；FL 另有 quoteBackfillRetryTimer）→ ④ `await _flushTickBuffer()`（关闭前写完；dryRun 丢弃）→ ⑤ **顺序分列**：**FM** `_tokenRing.clear()` → info 日志；**FL** 若 `!_quoteBackfillSettled && _pendingDuringBackfill.length` → warn 并清空暂存（宁丢不污染）→ `_tokenRing.clear()` → info 日志（FL:365-375）。
  - SR `stop()`（SR:351-388）：见 §7.10。
  - WR `stop()`（WR:153-169）：见 §9。

### 1.5 直连口径红线（逐条落到代码）

| # | 口径 | 代码证据 |
|---|---|---|
| 1 | `wss_price_ticks.experiment_id` 恒 `NULL`；引擎绝不 `collector.setExperimentId` | FM:993 / FL:1434 `experiment_id: this._experimentId ?? null`；`_experimentId` 构造 null（FM:227 / FL:251）且仅 `setExperimentId` 能改；ENG 不调（单测 F5） |
| 2 | tvl/AVE 因子不在 collector；FA 不传 `offers/funds_bnb` | `_feedFa` 刻意为不传（FM:1054-1055,1068 / FL:1494-1495）；`TokenPool.updatePrice(...,{},)` 不注入 AVE 因子（FM:986 / FL:1427） |
| 3 | `price_outlier` INSERT 带最终 flag（多实验 first-writer-wins） | `_feedFa` 在行入 buffer 前回写 `tickRow.price_outlier = true`（FM:1076-1078 / FL:1520-1522）；upsert `ignoreDuplicates:true` onConflict `tx_hash,log_index`（FM:1237 / FL:1679） |
| 4 | 实验级 collector 配置覆盖：per-platform 浅合并 | ENG:1314-1318；架构单测 A4 |
| 5 | wss-down guard 判据=`collector.getLastMessageAt()` | FM:281-283 / FL:311-313；ENG `_checkWssDownGuard` 6314-6352 |
| 6 | flap `TokenQuoteSet` 映射持久化 + 启动回放 + 水位驱动增量 | FL:815-839（实时落 `token_quote_set`）、1153-1221（DB 加载/回放）、1252-1281（分块/应用）；见 §5.6 |
| 7 | 查询 `wss_price_ticks/wss_events` 一律 `dbManager.getClient()` service key | WR:67-68；FM:1269-1272,843-853；FL:1711-1714,1187-1191,1334-1338 |

---

## 2. 数据形状与数据库契约

### 2.1 `wss_price_ticks` 行（tickRow）

字段（FM:992-1014 / FL:1433-1455；DB 消费侧 `BacktestEngine.js:79` SELECT 列与之吻合）：

| 字段 | 类型 | 来源 / 变换 | null 语义 |
|---|---|---|---|
| `experiment_id` | uuid/null | `this._experimentId ?? null` | 恒 null（红线 1） |
| `token_address` | text | `decoded.token` = `lowerAddr(事件 d[token])` | 必有 |
| `tx_hash` | text | `logEntry.transactionHash` **原样**（不 lowercase） | 必有 |
| `log_index` | int | `parseInt(logEntry.logIndex, 16)` | 必有 |
| `trade_type` | `'buy'\|'sell'` | TokenPurchase/TokenBought → `'buy'`；TokenSale/TokenSold → `'sell'` | 必有 |
| `trader_address` | text | `lowerAddr(事件 trader/account)`（msg.sender，可为路由合约） | 必有 |
| `sender_address` | text/null | 初始 `null`；resolver 定值后写 `tx.from` 小写；无 resolver 直推恒 `null` | null=未解析/耗尽 |
| `price_bnb` | number | `Number(ethers.formatEther(weili))`；quote 盘乘 `conv.rate` | 必有（>0 由 FA 判） |
| `price_usd` | number/null | `this._bnbUsd > 0 ? decoded.priceBnb * this._bnbUsd : null`（FM:971-972） | bnbUsd 未就绪=null |
| `bnb_amount` | number | `Number(formatEther(cost/eth))`；quote 盘乘 rate | 必有 |
| `token_amount` | number | `Number(formatEther(amount))`，**汇率换算不改** | 必有 |
| `price_outlier` | bool | 初始 `false`；FA 价格段返回 `priceOutlier:true` → 置 `true`（无 resolver 直推同） | 必有 |
| `block_number` | int | `parseInt(logEntry.blockNumber, 16)` | 必有 |
| `block_time` | ISO string | `new Date(decoded.blockTimeMs).toISOString()`（`blockTimeMs = blockTimeSec*1000`，`blockTimeSec` 来自 newHeads/RPC 块时间） | 必有 |
| `received_at` | ISO string | `new Date(Date.now()).toISOString()`（发 tick 时墙钟） | 必有 |
| `platform` | `'fourmeme'\|'flap'` | 常量 | 必有 |
| `quote_token` | text/null | `decoded.quoteToken ?? null`（非 BNB 计价盘 quote 小写地址；BNB 盘 null） | null=BNB 盘 |

写入语义（FM:1233-1297 / FL:1675-1739 完全同构）：
- `from('wss_price_ticks').upsert(batch, { onConflict: 'tx_hash,log_index', ignoreDuplicates: true })`。
- 成功或 `error.code==='23505'` 或 message 含 `'duplicate'` → `{written: batch.length, failed: 0}`（重复行计入 written）。
- 数据错误 = message 匹配 `/out of range|invalid input syntax|does not exist|bad value/i`：单条 → warn + `stats.ticksFlushFailed++` + `{written:0,failed:1}`（丢弃坏行）；多条 → `mid=Math.floor(len/2)` 递归二分定位丢弃坏行。
- 其他错误 throw → 上层把整批 `unshift(...batch)` 回缓冲并 break 下一轮重试（**绝不丢行**）。
- `_flushTickBuffer`：`buffer.length===0` 返回；`_flushInProgress` 返回（并发防重入）；`dryRun` → `buffer=[]` 丢弃；懒取 supabase 失败（throw）→ `_flushInProgress=false` 返回；循环 `splice(0,batchSize)` upsert，成功累计 `totalWritten`，catch 时 `ticksFlushFailed += batch.length`、`unshift(...batch)`、break；结束 `ticksWritten += totalWritten; _flushInProgress=false`。
- 对象引用：`_tickBuffer` 存的就是 tickRow 对象；`_ringPush` 存同一引用；FA 回写 `price_outlier` 与 resolver 回写 `sender_address` 都直接改该对象（在 flush 前定值）。

### 2.2 `wss_events` 行（WR 行形状）

WR `enqueue(kind, platform, info)`（WR:76-90）构造并写：
```json
{ "kind": "<token_create|graduation|token_quote_set>",
  "platform": "<fourmeme|flap>",
  "token_address": "<info.token || null>",
  "payload": <info 原对象>,
  "block_time": "<info.blockTimeMs ? new Date(info.blockTimeMs).toISOString() : null>" }
```
- **绝不写 heartbeat 行**；无唯一约束，多实验并发/重复写同 payload 可容忍（读方取最早 `token_create`、`token_quote_set` 按 `(blockNumber,logIndex)` 排序应用幂等）。
- 列：`id`（自增，`_loadQuoteMapFromDb` 用 `id` keyset 分页）、`kind`、`platform`、`token_address`、`payload`(jsonb)、`block_time`(timestamptz)、`created_at`（表默认）。
- 各 kind payload 形状（即 collector 回调 info）：
  - **fourmeme `token_create`**（FM:804-818）：`{creator, token, requestId(string), name, symbol, totalSupply(number Ether, 18 decimals), blockNumber, blockTimeMs, txHash}`（`d[6]=launchTime`、`d[7]=launchFee` 恒 0 不用）。
  - **flap `token_create`**（FL:1287-1303）：`{eventTsSec(number), creator, nonce(string), token, name, symbol, meta(ipfs url), taxToken(boolean = token.endsWith('7777')), blockNumber, blockTimeMs, txHash}`（**无 totalSupply**；下游 `tokenMetaFromCreatePayload` 用 `FLAP_TOTAL_SUPPLY=1e9`，`src/trading-engine/core/token-create-meta.js:31-34`）。
  - **fourmeme `graduation`**（FM:774-784）：`{token, offers(number Ether), quote(lower, address(0)=BNB), fundsBnb(number|null), blockNumber, blockTimeMs, txHash}`。
  - **flap `graduation`**（FL:869-880）：`{token, dexPool(lower), tokenAmount(number Ether), fundsBnb(number|null), fundsQuote(number|null), quoteToken(lower|null), blockNumber, blockTimeMs, txHash}`。
  - **flap `token_quote_set`**（FL:824-829）：`{token, quoteToken, blockNumber, logIndex, blockTimeMs, txHash}`。
- `payload` 消费侧相关字段（`tokenMetaFromCreatePayload`，`src/trading-engine/core/token-create-meta.js`，九键）：`symbol/name/creator/txHash/gradAmtBnb/launchPriceBnb`。collector info **无 `gradAmtBnb`/`launchPriceBnb` 键** → 映射为 null（`graduationThresholdBnb` 只读 `gradAmtBnb`；`launchPriceBnb` 只读 `payload.launchPriceBnb`，collector 不写——FA 回落平台常量）；`totalSupply` 对 `platform==='flap'` 固定 `FLAP_TOTAL_SUPPLY`（不读 payload）；**`createdAtSec` 取行 `block_time` 的 epoch 秒**（`new Date(blockTime).getTime()/1000`），与 payload 的 `blockTimeMs` 无键名映射——fixture 不得把 `blockTimeMs` 改名为 `createdAtSec` 或删行 `block_time`。

### 2.3 喂给 FA 的 tick 对象

FM/FL `_feedFa` 构造的 `tick`（FM:1059-1074 / FL:1499-1518）：
```
{ token_address, trade_type, trader_address, sender_address, price_bnb, price_usd,
  bnb_amount, token_amount, block_number, timestamp: decoded.blockTimeMs,
  tx_hash, log_index, quote_token, [price_accepted (仅 applyWalletTick)] }
```
- **刻意不含 `offers` / `funds_bnb`**（对齐 DB 行与回测口径，tvl 因子恒 0；单测 `_test_sender_resolver` B8）。
- **`quote_token` 入参差异（QA B2，必须分别锁定 tick 形状）**：`_feedFa` **两平台均带** `quote_token: decoded.quoteToken || null`（FM:1073 / FL:1517，T127 断链防线，单测 `_test_backtest_quote_token_passthrough`）；`_feedWallet`：**FM 带** `quote_token: decoded.quoteToken || null`（FM:1104，applyWalletTick tick 共 14 键），**FL 不带** `quote_token`（FL:1534-1548，13 键）。当前 FA `applyWalletTick` 只在 `processTick` 读 `quote_token`（FA:2532-2533），`state.quoteToken` 价格段 write-once 捕获；但两平台 applyWalletTick 入参形状与 fixture 对拍须按平台区分，未来 FA 在 wallet 段补读 quote_token 时不得因形状差异失败。
- 尘 tick（`decoded.bnbAmount < minTickBnb`）**两段都跳过**（返回 null）：仍入 buffer/行环/落库，但不进 FA。`!factorAggregator` 同样跳过。
- `_feedWallet` 仅在 resolver 路径回推时调用，`price_accepted: priceFa ? priceFa.priceAccepted === true : false`（FM:1105 / FL:1547）；直推路径不调 applyWalletTick（processTick 非 defer 内部完成钱包段）。FM `_feedWallet` 键序/字段：`token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, timestamp, tx_hash, log_index, quote_token, price_accepted`；FL 为同序去掉 `quote_token`。

### 2.4 注入接口契约

- **TokenPool**：`getToken(token, 'bsc')`；`addToken({token, chain:'bsc', platform, data_source:'wss', name, symbol, created_at: Math.floor(blockTimeMs/1000), current_price_usd:null, creator_address})` 返回 bool（已存在 false → 不计数）；`updatePrice(token, 'bsc', priceUsd, receivedAt, {})`（仅 `priceUsd > 0 && tokenPool && getToken` 命中时；只更新池中已存在 token）。
- **FA**：
  - `registerToken(tokenAddress, {createdAtMs: blockTimeMs, totalSupply, name, symbol, creatorAddress: creator, createTxHash: txHash, platform: 'fourmeme'|'flap'})`（FM:887-898 / FL:1366-1377）。FA `registerToken`（FA:1591-1615）：新建 state `_createEmptyState(token, info.createdAtMs || Date.now())`；已存在则 `createdAtMs` 取更小（乱序 TokenCreate 回填权威锚）、`totalSupply>0` 覆盖、name/symbol/creator/createTxHash/platform 回填；`registered=true`。
  - `processTick(tick, opts)` → `{factors, priceAccepted, priceOutlier}` 或 `null`（FA:2444-2452）；`opts = { deferWallet:true }`（两阶段价格段）；`opts.emitFactors` 缺省 true。
  - `applyWalletTick(tick, opts)`（FA:4372-4430）：state 不存在 **throw** `[FA] applyWalletTick: token ... 无 state——价格段必须先行`（fail-loud）；补 wallet 段 + smartBot（`smartBotEligible = price_accepted===true && bnbAmount >= minPriceUpdateBnb`）+ holderTrend 事件缓冲；发第二次 `factorsUpdated`；返回因子快照。
  - `setLaunchPriceBnb(tokenLower, p0)`（FM:955；FA:1754；write-once，经 `_fetchLaunchPriceBnb` 注入）。
- **callbacks**（构造第 5 参，全部可选）：`onTokenCreate(info)`、`onTick(tick)`（`{token_address, trade_type, price_bnb, price_usd, timestamp: blockTimeMs}`，在 `_emitTick` 末尾同步调用，**早于慢路 resolver 回推**）、`onGraduation(info)`、`onQuoteSet(info)`（仅 flap 实时 applied 事件）、`onBackfillTokenCreate(info)`。
- **钩子属性**（引擎注入，全部可选）：`_onTickEmitted(txHash)`（`_emitTick` 首行同步，live WSS 快速回执）；`_onTickBuffered(tickRow)`（`_pushTickRow` 入 buffer 后同步，TPA 摄取；此时 sender 已定值）；`_onTickBufferHighWatermark(len)`（try/catch 包裹）；`_platformLabel`（日志/getStats 标签）。
- **latencyTrace**：`latencyTrace.noteTick(token, {blockTimeMs, wsLogAt, emitAt, platform})`（FM:974-979 / FL:1416-1421）——外部纯内存模块 `src/trading-engine/core/latency-trace.js`（无 trace 时 no-op，`lastTicks` 上限 5000）。Rust 侧作为可选 sink 注入（默认 no-op）。

### 2.5 数值口径（JS Number / ethers formatEther）

- 所有 BNB/代币数量均为 `Number(ethers.formatEther(bigintWei))`：先由 ethers 精确转十进制字符串，再 `Number()` 转 IEEE754 double；**不是** bigint 除法直接转 float。`totalSupply` 同理（18 decimals 假设）。
- 报价换算在 Number 域乘法：`priceBnb *= conv.rate; bnbAmount *= conv.rate; fundsBnb *= conv.rate`；`tokenAmount` 不变。
- V2 汇率：`Number(reserve1 * 10^quoteDecimals) / Number(reserve0 * 10^18)`（或相反）；BigInt 先乘后转 Number（可能超 2^53 丢低位；精确复刻即可）。V3：`raw = (Number(sqrtPriceX96) / 2^96)^2`；`otherPerQuote = token0===quote ? raw * 10^(decimals-18) : 1 / (raw * 10^(18-decimals))`。
- 地址一律小写：`lowerAddr(a) = (a || '').toLowerCase()`（FM:104 / FL:122）；`quote`/`token`/`creator`/`trader`/`from`/`txHash(路由映射键)` 小写；`tickRow.tx_hash`、`wss_events.payload.txHash` 保原样。
- 时间戳：tick `timestamp`=块时间毫秒（`blockTimeSec*1000`）；`block_time`/`received_at` ISO；`block_time` 的秒级来源是 newHeads/`eth_getBlockByNumber` 的 `timestamp` hex 解析 int。

---

## 3. WSS 连接、订阅、消息路由、定时器与自愈（FM / FL 机制同构）

> FM 与 FL 机制层逐字复制（FL 文件头注明改动任一须评估另一份）。下表行号 FM / FL 对写；差异单列。

### 3.1 `_connect()` 与 `open` 订阅（FM:342-399 / FL:380-434）

- `this._ws = new WebSocket(this._wsUrl)`（`ws` 库）。
- `open` 回调：
  1. `_send({jsonrpc:'2.0', id:1, method:'eth_subscribe', params:['newHeads']})`。
  2. logs 订阅：`params: ['logs', { address: logAddresses, topics: [Array.from(TOPIC0_MAP.keys())] }]`，`id: 2`。
     - FM `logAddresses = (subscribeV1 && tokenManagerV1) ? [tokenManagerV2, tokenManagerV1] : [tokenManagerV2]`（FM:352-354）。
     - FL `address: [this._portal]`；**两平台均带 topic0 白名单**（ANKR 按推送消息计费：FM unknown ~42%，FL unknown ~74% 实测，FL:389-393）。取舍：合约升级新事件类型不可再发现（unknownTopic0 计数恒 0），诊断时须人工去 topics 重订阅。
  3. 路由事件订阅（条件：`senderResolver && senderResolver.routerEventMapEnabled`）：`_routerEventSubId = null; _send({jsonrpc:'2.0', id:3, method:'eth_subscribe', params:['logs', ROUTER_EVENT_SUBSCRIPTION]})`（FM:364-367 / FL:399-402）。
  4. CD378 主路径挂载：`if (_senderResolver && typeof attachWss==='function') _senderResolver.attachWss(this._rpcRequest.bind(this))`（FM:371-373 / FL:406-408）——重连再 open 天然重挂（清零 resolver 冷却）；both 双 collector last-writer-wins。
  5. `_pingTimer = setInterval(() => { if (ws && readyState===OPEN) ws.ping(); }, pingIntervalMs)`（FM:375-379；`readyState` 用 `WebSocket.OPEN`）。
- `message`：`_onMessage(data)` 包 try/catch，异常 `stats.decodeFailed++` + error 日志（FM:382-389）。
- `error`：仅 error 日志（不重连；close 事件才触发）（FM:391-393）。
- `close`：warn + `_scheduleReconnect()`（FM:395-398）。
- `_send(payload)`：仅 `ws.readyState === OPEN` 时 `ws.send(JSON.stringify(payload))`，否则静默丢弃（FM:401-405）。**订阅请求若在 OPEN 前 `_send` 不会发；仅 open 回调调 `_send`。**

### 3.2 `_onMessage(data)` 分派（FM:435-497 / FL:470-541）

1. `JSON.parse(data.toString())` 失败 → `stats.decodeFailed++` 返回。
2. **任何成功解析帧** → `stats.lastMessageAt = Date.now()`（wss-down guard 心跳）。
3. **订阅确认帧**：`msg.id !== undefined && msg.result !== undefined && typeof msg.result === 'string'`：
   - `id===1` → `_headSubId = result`
   - `id===2` → `_logSubId = result`；FM：若 `!_tokenCreateBackfilled` → 置 true 并 `_scheduleTokenCreateBackfill()`（FM:450-453）；FL：若 `!_quoteBackfilled` → 置 true、`_quoteBackfillSettled = false`、`_scheduleQuoteBackfill()`；若 `!_tokenCreateBackfilled` → 置 true、`_scheduleTokenCreateBackfill()`（FL:489-497）
   - `id===3` → `_routerEventSubId = result`
   - 日志：FM `id∈{1,2,3}` 打 info；FL 仅 `id∈{1,2}` 打 info（FL:499-501；id3 不打）。
   - 返回（**不落到下方 error 分支**）。
4. **RPC 响应**：`msg.id !== undefined && msg.id >= 100`：
   - 先查 `_blockTimeRequests.has(msg.id)` → `_onBlockTimeResponse(msg)` 并返回（**旧表优先**，fire-and-forget 先例不动）。
   - 否则查 `_rpcPending.get(msg.id)`：命中则 delete、`clearTimeout(entry.timer)`；`msg.error` 存在 → `stats.wssRpcErrors++`、`reject(new Error('wss_rpc_error: '+JSON.stringify(msg.error).slice(0,200)))`；否则 `resolve(msg)`（整帧）。miss 静默返回。
5. **订阅推送**：`msg.method==='eth_subscription' && msg.params`：
   - `params.subscription === _headSubId` → `_handleHead(result)`
   - `=== _logSubId` → `_handleLog(result)`
   - `else if (_routerEventSubId && params.subscription === _routerEventSubId)` → `_handleRouterEvent(result)`
   - 返回。
6. **错误帧**（`msg.error` 非空，非上述）：warn 日志 `RPC 错误帧: ...slice(0,200)`（FM:494-496 / FL:538-540）。
- 未匹配的 eth_subscription（subId 空/未知）：静默忽略。
- 路由事件畸形帧（`topics[0]` 为 null/非字符串且 address 命中 6 源）：`extractRouterEventUsers` throw → 落到外层 `ws.on('message')` try/catch → `stats.decodeFailed++` + error 日志；`_handleRouterEvent` 已先行 `stats.routerEvents++`（§8.2 B11）。

### 3.3 通用 WSS 请求通道 `_rpcRequest(method, params, timeoutMs=8000)`（FM:415-433 / FL:450-468）

- 非 OPEN/无 ws → `stats.wssRpcErrors++`，`reject(new Error('wss_not_open'))`（同步）。
- `id = this._rpcId++`（初值 100，与块时间兜底共享发号器）；建 `{resolve, reject, timer}` 挂 `_rpcPending`；timer 超时 → delete、`wssRpcErrors++`、`reject('wss_rpc_timeout: <method>')`；`stats.wssRpcRequests++`；`_send({jsonrpc:'2.0', id, method, params})`。
- 成功响应 `resolve(msg)`（整帧，调用方读 `msg.result`）。
- 终态清理保证：应答（§3.2.4）、超时、断连 `_scheduleReconnect`（reject `'wss_connection_closed'`，`wssRpcErrors += size`）、`stop()`（reject `'wss_stopped'`）四路必清 `_rpcPending` 与 timer。
- 单测 B12.1-7（重放/error/timeout/not_open/断连双 reject/id≥100 仲裁/stop reject）。

### 3.4 topic0 白名单与 unknownTopic0 计数

- `TOPIC0_MAP` 模块加载时用 `ethers.id(sig)`（keccak256）本地计算；**订阅参数 topics[0] 白名单 = `Array.from(TOPIC0_MAP.keys())`**。
- `_handleLog`：`topic0 = logEntry.topics?.[0] || null`；`TOPIC0_MAP.get(topic0)` 未命中 → FM `stats.unknownEvents++`（FM:634-637）；FL `stats.unknownEvents++` 且 `_unknownTopic0Counts.set(topic0, (count||0)+1)`（FL:676-679；getStats 输出 `unknownTopic0` 对象，键可为 `"null"` 当 topic0 null）。
- 无 indexed 参数：four.meme 与 flap 的 10 个事件全部无 indexed 参数（topics 只有 topic0），业务参数全在 `data`（FM:13-18 / FL:32-41）。**indexed 地址剥 padding 仅出现在 RE 的 topics-kind 与已排除的 gang**（§8：`'0x' + topics[slot].slice(26)`）。
- 零 DB 单测源码锁：`_test_sender_resolver` C6（id3 订阅/回调/subId 双清/require）、`_test_embedded_collector_architecture` F。

### 3.5 块时间缓存、pending log 与 RPC 兜底（LAT-4：300ms）

- `_handleHead(head)`（FM:519-551 / FL:563-593）：
  1. `stats.headsReceived++`；`this._lastHeadAt = Date.now()`。
  2. `blockNumber = parseInt(head.number,16)`、`ts = parseInt(head.timestamp,16)`；任一 NaN → 返回。
  3. `_blockTimes.set(blockNumber, ts)`；若 `size > 600`（`BLOCK_TIME_CACHE_SIZE`）→ 按块号数值升序排序删除最小者直到 600。
  4. 若 `_pendingLogs.length > 0`：遍历；`_blockTimes.has(item.blockNumber)` → `pendingLogsResolved++`、`_recordPendingWait(item)`、**`_processLog(item.logEntry, this._blockTimes.get(item.blockNumber))`**（FM:544 带 `.catch(error log)`，FL:586 裸调；**勿写成新 head 的 `ts`**）；否则留 remain；`_pendingLogs = remain`；`_maybeFallbackPendingBlocks()`。
- `_handleLog(logEntry)`（FM:630-669 / FL:672-708）：
  1. `stats.logsReceived++`；topic0 判定（命中则继续）。
  2. `blockNumber = logEntry.blockNumber != null ? parseInt(hex,16) : null`。
     - 若 `blockNumber != null`：`arrivalKey = txhash.lower + ':' + logIndexInt`（`_logArrivalKey`；缺 txHash/logIndex→null）；记 `_logArrivals.set(key, Date.now())`；若 size > 50000 → 删前 25000 条（插入序）。
     - `blockNumber == null` → `stats.decodeFailed++` 返回。
  3. `blockTimeSec = _blockTimes.get(blockNumber)`：
     - 已知 → 调 `_processLog(logEntry, blockTimeSec)`（FM 尾随 `.catch(error log)`，FL 裸调，见 §14 Q13）。
     - 未知 → `_pendingLogs.push({logEntry, blockNumber, receivedAt: Date.now()})`；若 `length > 2000` → `splice(0, length-2000)`（丢最老）；`_maybeFallbackPendingBlocks()`；`_schedulePendingFallback()`；返回。
- `_schedulePendingFallback()`（FM:554-564 / FL:596-606）：若 `_pendingFallbackTimer` 已挂或队列空返回；`setTimeout(300ms)`（`PENDING_LOG_MAX_WAIT_MS = 300`，LAT-4 由 15000→300）：回调清 timer → `_maybeFallbackPendingBlocks()` → 若仍有 pending 且 ws OPEN(1) → 再次 `_schedulePendingFallback()`；`unref()`。
- `_maybeFallbackPendingBlocks()`（FM:567-581 / FL:609-623）：遍历 pending；`now - receivedAt < 300` 跳过；`item.rpcRequested` 已 true 跳过；否则**先置 `item.rpcRequested = true`**、`stats.pendingLogsFallbackRpc++`、`rpcId=_rpcId++`、`_blockTimeRequests.set(rpcId, item.blockNumber)`、`_send({jsonrpc:'2.0', id:rpcId, method:'eth_getBlockByNumber', params:['0x'+bn.toString(16), false]})`。⚠ `_send` 在 WS 非 OPEN 时静默丢弃，而 `rpcRequested` 已置 true → 该 item 不再发 RPC（只可能靠后续 head 回填）；按 JS 逐字保持（Lead Q8）。
- `_onBlockTimeResponse(msg)`（FM:583-602 / FL:625-644）：取回 blockNumber 并 delete；`ts = msg.result?.timestamp ? parseInt(hex,16) : NaN`，NaN → 返回（**item 仍留在 pending 且 rpcRequested=true，不再重试**；Lead Q8 裁定照 JS 逐字保持）；写 `_blockTimes`；遍历 pending 回填（命中→resolved++、`_recordPendingWait`、**`_processLog(item.logEntry, this._blockTimes.get(item.blockNumber))`**；未命中留 remain）；`_pendingLogs = remain`。
- `_recordPendingWait(item)`：`ms = max(0, Date.now()-receivedAt)`；`pendingWaitCount++`；`pendingWaitMsSum += ms`；`pendingWaitMsMax = max`（LAT 统计）。
- `_takeLogArrival(logEntry)`：按 key 取并删除 `_logArrivals`，返回到达时刻或 null（`wsLogAt` 随 decoded 进 latencyTrace）。

### 3.6 心跳、重连与强踢（FM:1613-1689 / FL:1764-1840）

- `_startHeartbeat()`：`setInterval(30000)`——`!ws || readyState !== OPEN` → warn `WebSocket 未连接，触发重连` + `_scheduleReconnect()`；否则 `this._reconnectDelay = this._reconnectMinDelay`（仅每 30s 检查到 OPEN 才重置退避）。
- `_scheduleReconnect()`（幂等：`_reconnectTimer` 存在直接返回）：
  1. reject 全部 `_rpcPending`（`wss_connection_closed`，`wssRpcErrors += size`，清 timer）。
  2. `stats.reconnects++`。
  3. 若 ws 存在：`removeAllListeners()`；`CONNECTING` → `terminate()` 否则 `close()`；`_ws=null`。
  4. 清 `_pingTimer`；`_logSubId=_headSubId=_routerEventSubId=null`（**不清 `_tokenCreateBackfilled` / `_quoteBackfilled` → 回填每进程只跑一次**）。
  5. info 日志 `计划重连: delay=...ms attempt=...`。
  6. `_reconnectTimer = setTimeout(() => { _reconnectTimer=null; _connect(); }, _reconnectDelay)`。
  7. `_reconnectDelay = Math.min(_reconnectDelay * 2, _reconnectMaxDelay)`（初值 minDelay 2000；序列 2s→4s→…→60s）。
- `forceReconnect()`（FM:1639-1645 / FL:1790-1796，wss-down-guard 自愈入口）：`_reconnectTimer` 存在 → 返回 `false`；否则 warn `强制重连（断流守护触发）`、`_ensureIntervals()`、`_scheduleReconnect()`、返回 `true`。`_ensureIntervals()` 补齐缺失的 heartbeat/tickFlush/bnbUsd 定时器（forceReconnect 在定时器被清后仍可恢复）。
- 停止语义：`stop()` 不走 `_scheduleReconnect`（listeners 已摘无 close 路径），故自行 reject `_rpcPending`（`wss_stopped`）。

### 3.7 引擎 wss-down-guard（60s，ENG:1697-1702, 6314-6352；单测 F1/F2；**M5 实现契约**）

- `_intervals.wssDownGuard = setInterval(() => _checkWssDownGuard().catch(error log), 60000)`；在 `_runMainLoop` 注册（collector.start 之后）。
- `_checkWssDownGuard()`：
  1. `_status !== RUNNING || _isStopped` → 返回；`_collectors.length === 0` → 返回。
  2. 逐个 collector：`last = c.getLastMessageAt()`；`since = last || c.stats?.startTime || null`；`last` 真 → `anyLast=true`；`since` 空跳过；`anyAnchor=true`；`silentMs = Date.now()-since`；取 `worstSilentMs=max`；若 `silentMs >= _wssSelfHealMs`（缺省 5min，`downGuardSelfHealMs ?? 300000`）→ `try c.forceReconnect()`（异常 error log）。
  3. `!anyAnchor` → 返回。
  4. 若 `worstSilentMs >= _wssDownThresholdMs`（缺省 15min，`wssDownGuardMs ?? 900000`）：`!_wssDownFlagged` → 置真、error 日志、`await _updateExperimentStatus('wss_down')`。
  5. `else if (_wssDownFlagged && anyLast)` → 置假、info 日志、`await _updateExperimentStatus('running')`。
- 判据细节：`last || stats.startTime` 表示**从未收到任何消息**时以启动时刻为静默起点；恢复判定靠 `silentMs` 回落（`anyLast` 仅要求曾收过消息）。

### 3.8 定时器总表

| 定时器/延时 | 间隔/时长 | 挂点 | 说明 |
|---|---|---|---|
| `_pingTimer` | pingIntervalMs=10000 | open | OPEN 时 `ws.ping()` |
| `_heartbeatTimer` | 30000 | start | 非 OPEN 触发重连；OPEN 重置退避 |
| `_tickFlushTimer` | tickBuffer.flushIntervalMs（配置 500 / 代码 2000） | start | `_flushTickBuffer()` |
| `_bnbUsdTimer` | bnbUsd.refreshMs=60000 | start | `_fetchBnbUsd()` |
| `_reconnectTimer` | 2s..60s 指数 | close/scheduleReconnect | `_connect()` |
| `_pendingFallbackTimer` | 300ms（循环） | pending log | LAT-4 主动查块时间 |
| `_quoteBackfillRetryTimer` | 30s→60s→…→300s | FL QuoteSet 回放失败 | 无轮次上限 |
| WR `_retryTimer` | eventRetryMs=30000 | WR start | `_flush()` |
| SR retry timers | retryDelayMs=3000（per item） | item 第 6 层 | 退避后 `backlog.unshift(item)` |

---

## 4. fourmeme collector（FM）

**共用链上常量（FM:61-97 / FL:85-115，两文件各复制一份；逐字迁移）**：

| 常量 | 值 |
|---|---|
| `PANCAKE_V2_ROUTER` | `0x10ED43C718714eb63d5aA57B78B54704E256024E` |
| `WBNB_BSC` | `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`（⚠ 混合大小写；`lowerAddr` 后为 `0xbb4cdb...`） |
| `USDT_BSC` | `0x55d398326f99059fF775485246999027B3197955`（BSC 上 18 decimals） |
| `PCS_V2_FACTORY` | `0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73` |
| `PCS_V3_FACTORY` | `0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865` |
| `V3_FEE_TIERS` | `[100, 500, 2500, 10000]` |
| `TM2` `_tokenInfos` ABI | `_tokenInfos(address) view returns (address base, address quote, uint256 template, uint256 totalSupply, uint256 maxOffers, uint256 maxRaising, uint256 launchTime, uint256 offers, uint256 funds, uint256 lastPrice, uint256 K, uint256 T, uint256 status)` |
| `TOKEN_MANAGER_HELPER3`（仅 FM） | `0xF251F83e40a78868FcfA3FA4599Dad6494E46034`；`getTokenInfo(address) view returns (uint256 version, address tokenManager, address quote, uint256 lastPrice, uint256 tradingFeeRate, uint256 minTradingFee, uint256 launchTime, uint256 offers, uint256 maxOffers, uint256 funds, uint256 maxFunds, bool liquidityAdded)` |
| `ZERO_ADDRESS` | `0x0000000000000000000000000000000000000000` |
| `PENDING_LOG_MAX_WAIT_MS` | `300`（两 collector；gang 仍 15000） |
| `BLOCK_TIME_CACHE_SIZE` | `600` |
| `RING_HEAD_LIMIT / RING_TAIL_LIMIT` | `300 / 3000` |
| `RING_SWEEP_INTERVAL_MS / RING_IDLE_MAX_MS` | `300000 / 3600000` |
| `QUOTE_BACKFILL_BLOCKS_PER_MIN`（仅 FL） | `80` |
| `FLAP_TOTAL_SUPPLY` | `1e9` |

### 4.1 事件签名、topic0 与 ABI decode

事件签名（FM:34-40），topic0（基線 Node 探针实测，`ethers.id(sig)`）：

| 事件 | 签名 | topic0 | data 类型（FM:48-51） |
|---|---|---|---|
| TokenCreate | `TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)` | `0x396d5e902b675b032348d3d2e9517ee8f0c4a926603fbc075d3d282ff00cad20` | `['address','address','uint256','string','string','uint256','uint256','uint256']` |
| TokenPurchase | `TokenPurchase(address,address,uint256,uint256,uint256,uint256,uint256,uint256)`（FM:36，8 个 uint256） | `0x7db52723a3b2cdd6164364b3b766e65e540d7be48ffa89582956d8eaebe62942` | `['address','address','uint256'×6]`（`TRADE_DATA_TYPES`） |
| TokenSale | `TokenSale(address,address,uint256,uint256,uint256,uint256,uint256,uint256)`（FM:37，8 个 uint256） | `0x0a5575b3648bae2210cee56bf33254cc1ddfbc7bf637c0af2ac18b14fb1bae19` | `['address','address','uint256'×6]`（`TRADE_DATA_TYPES`） |
| LiquidityAdded | `LiquidityAdded(address,uint256,address,uint256)` | `0xc18aa71171b358b706fe3dd345299685ba21a5316c66ffa9e319268b033c44b0` | `['address','uint256','address','uint256']` |
| TradeStop | `TradeStop(address)` | `0x8f9ab4bd7eff0d085f91575d50cd83f97aa5258e24ded7630d4fd6739e857132` | `['address']` |

> 注：TokenPurchase/TokenSale 完整签名均为 8 个 uint256（FM:36-37），上表 topic0 由该签名计算。

字段映射（`_processLog` FM:671-799）：
- TokenCreate（`_parseTokenCreateInfo`, FM:804-818）：`d[0]=creator, d[1]=token, d[2]=requestId(toString), d[3]=name(string), d[4]=symbol(string), d[5]=totalSupply(Number(formatEther)), d[6]/d[7] 不用`；`blockNumber`、`blockTimeMs`、`txHash` 注入。
- TokenPurchase/TokenSale（FM:686-747）：`d[0]=token, d[1]=account(trader), d[2]=price(18dec wei → priceBnb), d[3]=amount(tokenAmount), d[4]=cost(bnbAmount), d[5]=fee(不用), d[6]=offers(Number(formatEther)), d[7]=funds(fundsBnb)`。
- LiquidityAdded（FM:749-786）：`d[0]=token, d[1]=offers, d[2]=quote, d[3]=funds`。
- TradeStop（FM:788-793）：`d[0]=token`，仅 info 日志。
- 解码用 `ethers.AbiCoder.defaultAbiCoder().decode(types, data)`（`data = logEntry.data || '0x'`）；任一异常 → `stats.decodeFailed++` + error 日志（FM:794-798）。
- **计数 vs decode/parse 先后（QA B3：畸形 data 时 stats 分歧，必须逐事件锁定）**：
  - TokenCreate：**`createDecoded++` → `_parseTokenCreateInfo`**（FM:680-683，parse 抛错已计 createDecoded 且 decodeFailed++）
  - TokenPurchase/TokenSale：**`decode` → `purchaseDecoded/saleDecoded++`**（FM:687-689，decode 抛错不计数）
  - LiquidityAdded：**`decode` → `liquidityAdded++`**（FM:750-751）
  - TradeStop：**`tradeStop++` → `decode`**（FM:788-790，**唯一先计数后 decode**；decode 抛错 tradeStop 已 +1 且 decodeFailed++）

### 4.2 TokenCreate 处理链 `_handleTokenCreate(info)`（FM:872-930）

严格顺序：
1. `info.blockNumber != null` → `_tokenCreateBlock.set(token, Number(blockNumber))`（供归档块查询）。
2. 行环播种：键 `String(info.token||'').toLowerCase()`；**若 `_tokenRing` 尚无该键** → 置 `{head:[], tail:[], total:0, lastPushAt: Date.now(), partial:false}`；`stats.ringTokens = size`。
3. `factorAggregator.registerToken(info.token, {createdAtMs: blockTimeMs, totalSupply, name, symbol, creatorAddress: creator, createTxHash: txHash || null, platform:'fourmeme'})`。
4. TokenPool：`existing = tokenPool.getToken(token,'bsc')`；`!existing` 才 `addToken({...})`，成功 `tokensAddedToPool++` + info 日志。
5. `callbacks.onTokenCreate?.(info)`（引擎侧双投：wss_events + experiment_tokens）。
6. fire-and-forget：`_fetchLaunchPriceBnb(token).catch(()=>{})`；`_getTokenQuote(tokenLower).catch(()=>{})`（LAT-3 预热盘型，首笔 tick 不再等 RPC）。

### 4.3 four.meme 盘型识别与 quote→BNB 换算

- `_ensurePcsContracts()`（FM:1329-1346，惰性、仅一次）：创建 `_pcsProvider`（dataseed，batchMaxCount 1）、`_pcsFactoryContract`(PCS V2 Factory)、`_pcsV3FactoryContract`(V3 Factory)、`_tm2Contract`(TokenManager2 `_tokenInfos`)、`_helperProvider`（`_resolveAnkrHttpUrl() || rpcUrl`，batchMaxCount 1）、`_helperContract`(TokenManagerHelper3 `getTokenInfo`)、`_pcsRouterContract`(PCS V2 Router `getAmountsOut`)。
- **`_getTokenQuote(token)`**（FM:1377-1433）：返回 `Promise<string|null>`（quote 小写地址；`0x0`=BNB 盘；null=盘型不可得→调用方跳过 tick）。
  1. `_tokenQuote` 命中即返回（**永久缓存，quote 终态定终身**）。
  2. `_tokenQuoteInflight` 命中 → join 同一 promise（`_awaitQuoteWithStats` 记时）。
  3. 主流程最多 `1 + retryMaxAttempts = 4` 次尝试：
     - 有创建块（`_tokenCreateBlock.get(token)`）→ `getTokenInfo(token, { blockTag: createBlock })`（**C 按创建块归档查询**；无 createBlock → latest 单参，勿显式传 undefined——ethers v6 会把第二实参解析成 overrides 报 no matching fragment）；
     - `tokenManager = lower(info.tokenManager)`；若 `=== 0x0...0` → `stats.quoteTokenNotVisible++`；还有尝试 → sleep `retryDelayMs=1000` continue；否则 debug 日志并 **返回 null（不缓存）**；
     - 否则 `quote = lower(info.quote)` → `_tokenQuote.set(token, quote)`、`stats.quoteTokenQueried++` → 返回 quote；
     - catch：还有尝试 → `stats.quoteTokenQueryRetried++`、sleep、continue；耗尽 → `stats.quoteTokenQueryFailed++`、warn、返回 null（**失败不缓存**，下笔 tick 重试）。
  - 三重根治背景（2026-12-06 抗量子 660 USDT→660 BNB 案）：B=统一 Ankr HTTP helper；C=按创建块归档；A=tokenManager=0x0 短时重试。`_awaitQuoteWithStats` 累计 `tokenQuoteAwaitCount/Sum/Max`。
- **`_fetchLaunchPriceBnb(token)`**（FM:937-961，fire-and-forget）：`_ensurePcsContracts()` → `_tm2Contract._tokenInfos(token)` → `quote = lower(info.quote || ZERO)`；若 `!_tokenQuote.has(token)` 则回填 `_tokenQuote.set(token, quote)`（LAT-3）；`maxRaisingWei = info.maxRaising`；`!(Number(maxRaisingWei) > 0)` 返回；`quoteBnbRate = quote===ZERO ? 1 : await _fetchQuoteRateFromRpc(quote)`（null/≤0 返回）；`p0 = p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate)`；`p0 != null` → `factorAggregator.setLaunchPriceBnb(tokenLower, p0)`。catch → `logger.debug`（静默回落平台常量）。注意 `_tm2Contract` 用 `_pcsProvider`（dataseed），与归档读取不同源；且 `_tokenQuote` 的回填不校验 `tokenManager` 是否零地址（竞态可能缓存 `0x0`，见 **§14 Q21**）。**Q21 裁定（Lead）**：按 JS 现状逐字复刻该行为（含全零结构 `quote=0x0` 被永久缓存、后续 `_getTokenQuote` 命中缓存不建合约）；**安全警告/建议（不改行为）**：生产若见 BNB 盘误判可评估后续修复（缓存前校验 tokenManager 非零/改走归档块），但必须另立 divergence + Lead 裁定；fixture `collector-quote-math` 锁定该场景。
  - `p0BnbFromMaxRaising(maxRaisingWei, rate) = Number(maxRaisingWei) * 3.1888e-10 / 1e18 * rate`（`launch-price.js`；探针：maxRaising=14.1e18, rate=1 → `4.496208e-9`；rate=0.01 → `4.496208e-11`；FA 常量回落 `4.496173469e-9`）。
- **`_getQuoteConversion(quote)`**（FM:1457-1472）：TTL 缓存 `_quoteRates`（`{rate, fetchedAtMs, negative}`）：
  - 命中：`age=now-fetchedAtMs`；negative：`age < negTtlMs(60000)` → return null；否则落到刷新；非 negative：`age < ttlMs(30000)` → `{rate}`；`age < staleMaxMs(300000)` → 触发 `_refreshQuoteRate(quote).catch(()=>{})`（SWR 后台刷新）并立即返回旧 `{rate}`；`age >= staleMaxMs` → 阻塞刷新。
  - 未命中/已过期 → `_refreshQuoteRate(quote)`（FM 直接返回，不加 await 统计；FL 包 `_awaitQuoteWithStats`）。
- **`_refreshQuoteRate(quote)`**（FM:1478-1501）：`_quoteRateInflight` join；IIFE `try { rate = await _fetchQuoteRateFromRpc(quote); set({rate, fetchedAtMs:Date.now(), negative: rate==null}); return rate==null?null:{rate}; } catch { warn; set({rate:null, fetchedAtMs:Date.now(), negative:true}); return null; }`；finally 删 inflight。**内部全 catch 永不 reject**；同 quote 并发共享 promise（同 token tick 序列在换算点保序）。
- **`_fetchQuoteRateFromRpc(quote)`**（FM:1511-1526）四级顺序：
  0. `if (quote === WBNB_BSC) return 1;`（**注：WBNB_BSC 为混合大小写常量，而 quote 为小写 → 生产实际恒不命中；Lead 裁定 Q3 = accepted-replicate：Rust 逐字复刻该大小写敏感比较，不归一；与 JS 一致不新增 divergence，若未来修正另立 divergence + Lead 裁定；见 §14 Q3**）。另 `_ensurePcsContracts()`。
  1. `_fetchQuoteRateV2(quote)` 非 null → 返回。
  2. `_fetchQuoteRateV3(quote, WBNB_BSC)` 非 null → 返回。
  3. `if (_bnbUsd > 0)`：`_fetchQuoteRateV3(quote, USDT_BSC)` 非 null → `usdtPerQuote / _bnbUsd`；`_bnbUsd<=0` 时**跳过源③**继续源④（与 FL 不同，FL 直接 null）。
  4. `_fetchQuoteRateMultiHop(quote)` 非 null → 返回；否则 null。
- **源① `_fetchQuoteRateV2`**（FM:1532-1552）：`getPair(quote, WBNB_BSC)`；零地址→null；`Promise.all([getReserves(), token0()])`；`reserve0===0n || reserve1===0n` → null；`quoteIsToken0 = lower(token0) === quote`；`wbnbReserve = quoteIsToken0 ? reserve1 : reserve0`；`isDustV2WbnbReserve(wbnbReserve, v2MinWbnbReserve)` → debug 日志（FL 另 `stats.v2DustPairDowngraded++`）并 null（降级 V3）；`decimals = _quoteDecimalsOf(quote)`；`decExp = 10n**BigInt(decimals)`；`rate = quoteIsToken0 ? Number(reserve1*decExp)/Number(reserve0*10n**18n) : Number(reserve0*decExp)/Number(reserve1*10n**18n)`；`rate>0 ? rate : null`。
  - **`isDustV2WbnbReserve(wbnbReserveWei, minBnb=0.01)`**（静态纯函数，FM:1323-1326 / FL:1036-1039）：`minWei = BigInt(Math.round(Number(minBnb)*1e18))`；`BigInt(wbnbReserveWei) < minWei`。探针：`9999999999999999n`(0.01 差 1 wei) → true；`10000000000000000n` → false；`14201060353170n`(1.42e-5 BNB，METAB 事故池) → true。
- **源②/③ `_fetchQuoteRateV3(quote, other)`**（FM:1558-1584 / FL:1070-1099 同款，FL 多 info 日志）：遍历 `V3_FEE_TIERS=[100,500,2500,10000]` 调 `getPool(quote, other, fee)`；非零池查 `liquidity()`；`liq>0n` 入候选（零流动性挂价池弃）；候选空 → null；按 `liq` 降序稳定排序取 `candidates[0]`；`slot0()` + `token0()` 并行；`sqrtP=slot0.sqrtPriceX96`；`!sqrtP || sqrtP<=0n` → null；`raw=(Number(sqrtP)/2^96)^2`；`decimals=quote decimals`，`otherDecimals=18`（WBNB/USDT 均 18）；`lower(token0)===quote` → `otherPerQuote = raw * 10^(decimals-18)`；否则 `1 / (raw * 10^(18-decimals))`；`otherPerQuote > 0` 否则 null。探针：sqrtP=floor(2^96×√2) → raw≈2.0000000000000004；quote 18dec token0=quote → 2.0000000000000004；quote 6dec token0=quote → 2.0000000000000004e-12；token0=other → 4.999999999999999e-13。
- **源④ `_fetchQuoteRateMultiHop(quote)`**（仅 FM:1587-1599）：`decimals=_quoteDecimalsOf(quote)`；`oneQuote=10n**BigInt(decimals)`；`_pcsRouterContract.getAmountsOut(oneQuote, [quote, WBNB_BSC])`；`!amounts || length<2` → null；`wbnbOut = Number(formatEther(amounts[last]))`；`wbnbOut>0 ? wbnbOut : null`；异常（无 pair revert）→ null。
- `_quoteDecimalsOf(quote)`（FM:1602-1609 / FL:1102-1109）：`_quoteDecimalsCache` 缓存；`new Contract(quote, ERC20_DECIMALS_ABI, provider).decimals()` → `Number` → 缓存（异常向上抛，由外层 catch 处理）。

### 4.4 four.meme 交易事件精确流程（FM:686-747）

对 TokenPurchase / TokenSale：
1. decode 8 元组；`stats.purchaseDecoded++` 或 `saleDecoded++`。
2. `token = lower(d[0])`；`priceBnb = Number(formatEther(d[2]))`；`tokenAmount = Number(formatEther(d[3]))`；`bnbAmount = Number(formatEther(d[4]))`；`fundsBnb = Number(formatEther(d[7]))`。
3. **盘型查询** `quote = await this._getTokenQuote(token)`：`quote == null` → `stats.nonBnbQuoteSkipped++`，**return（不 emitTick、不落库、不喂 FA、不留 dedupe）**。
4. 若 `quote !== ZERO_ADDRESS`：`conv = await _getQuoteConversion(quote)`；null → `stats.quoteRateUnavailable++`、`nonBnbQuoteSkipped++`，return；否则 `priceBnb*=conv.rate; bnbAmount*=conv.rate; fundsBnb*=conv.rate; quoteToken=quote; stats.quoteConverted++`。
5. **去重**：`tickKey = ${logEntry.transactionHash}-${parseInt(logEntry.logIndex,16)}`（txHash 原样大小写）；已见 → `stats.duplicateTicks++` return；否则加入 `_processedTickKeys`；若 size > 200000 → `new Set([...entries.slice(entries.length / 2)])`（保留后一半）。
6. `_emitTick({token, tradeType: purchase?'buy':'sell', trader: lower(d[1]), priceBnb, tokenAmount, bnbAmount, offers: Number(formatEther(d[6])), fundsBnb, quoteToken, blockNumber, blockTimeMs, txHash: logEntry.transactionHash, logIndex, wsLogAt})`。
- 注：统计 `purchaseDecoded/saleDecoded` 在换算前；`tokenBought/tokenSold` 不存在于 FM（FL 才有，且在换算后计）。

### 4.5 four.meme 毕业 `LiquidityAdded`（FM:749-786）与 TradeStop

- decode 4 元组 → **`stats.liquidityAdded++`**（FM:750-751，先 decode 后计数）；`gradToken=lower(d[0])`；`quote=lower(d[2])`；`fundsBnb=Number(formatEther(d[3]))`；`quoteToken=null`。
- 若 `quote !== ZERO_ADDRESS`：`quoteToken=quote`；`conv=await _getQuoteConversion(quote)`；成功 `fundsBnb*=rate; stats.quoteConverted++`；失败 `fundsBnb=null; stats.quoteRateUnavailable++`。
- `fundsDesc = fundsBnb!=null ? fundsBnb.toFixed(6)+' BNB' : unfmt+' '+quoteToken+'(未换算)'`；info 日志。
- `callbacks.onGraduation({token, offers: Number(formatEther(d[1])), quote, fundsBnb, blockNumber, blockTimeMs, txHash})`（quote 为 lower 地址；`fundsBnb:null` 诚实语义）。
- `TradeStop`：**`stats.tradeStop++` → decode 1 元组**（FM:789-790，先计数后 decode）；info 日志，无回调。

---

## 5. flap collector（FL）

### 5.1 事件签名、topic0 与 decode

事件签名（FL:56-62）与 Node 探针 topic0（`ethers.id(sig)`）：

| 事件 | 签名 | topic0 | data 类型（FL:70-73） |
|---|---|---|---|
| TokenCreated | `TokenCreated(uint256,address,uint256,address,string,string,string)` | `0x504e7f360b2e5fe33cbaaae4c593bc55305328341bf79009e43e0e3b7f699603` | `['uint256','address','uint256','address','string','string','string']` |
| TokenBought | `TokenBought(uint256,address,address,uint256,uint256,uint256,uint256)` | `0xa800a2038683844fac66747f771bfdfae862eb28b16bcfa387afa9fbacce8ff7` | `['uint256','address','address','uint256'×4]` |
| TokenSold | `TokenSold(uint256,address,address,uint256,uint256,uint256,uint256)` | `0x03a4693e592f5e75dc7c136acb39b146d2b4966c0e509c34f362dee02b3b861a` | 同 `TRADE_DATA_TYPES` |
| LaunchedToDEX | `LaunchedToDEX(address,address,uint256,uint256)` | `0x6e4f47630b8745b8cacbd44f42a8a33e7eea7cc08ef22fc7630f4f385784ff7d` | `['address','address','uint256','uint256']` |
| TokenQuoteSet | `TokenQuoteSet(address,address)` | `0x3ceb902d3c555c21c3415b6aa839104b18e4825b2f8324011ff979089a507a8c` | `['address','address']` |

- TokenCreated（FL:1287-1303）：`eventTsSec=Number(d[0])`（仅存档，年龄用块时间）、`creator=lower(d[1])`、`nonce=d[2].toString()`、`token=lower(d[3])`、`name=d[4]`、`symbol=d[5]`、`meta=d[6]`、`taxToken=token.endsWith('7777')`（税币地址后缀 7777；标准 8888，只标记不过滤）、`blockNumber, blockTimeMs, txHash`。
- 交易（FL:762-813）：`d[0]=ts(不用)`、`d[1]=token`、`d[2]=trader`、`d[3]=amount(tokenAmount)`、`d[4]=eth(bnbAmount)`、`d[5]=fee(不用)`、`d[6]=postPrice`（**成交后价**，18 decimals 计价币/token）；`priceBnb=Number(formatEther(d[6]))`。无 offers/funds。
- LaunchedToDEX（FL:841-883）：`d[0]=token, d[1]=pool(dexPool), d[2]=tokenAmount, d[3]=eth`。
- TokenQuoteSet（FL:815-839）：`d[0]=token, d[1]=quoteToken`。
- 未知 topic0 另记 `_unknownTopic0Counts`（§3.4）。

### 5.2 TokenCreated 处理（FL:752-759, 1355-1403）

- `_processLog` 命中 TokenCreated：`stats.tokenCreated++`；`info = _parseTokenCreatedInfo(...)`；**`_sessionCreatedTokens.add(info.token)`（盲期白名单正源）**；`_handleTokenCreate(info)`。
- `_handleTokenCreate(info)` 顺序（与 FM 同构但无 launch price/quote 预热）：
  1. 行环播种（无则 `partial:false`）。
  2. `FA.registerToken(info.token, {createdAtMs: blockTimeMs, totalSupply: FLAP_TOTAL_SUPPLY (1e9), name, symbol, creatorAddress: creator, createTxHash: txHash || null, platform:'flap'})`。
  3. TokenPool 添加（同 FM：platform 'flap'、data_source 'wss'、created_at 秒）。
  4. `callbacks.onTokenCreate?.(info)`。

### 5.3 TokenQuoteSet（非 BNB 计价映射）实时路径

- `_stashExemptDuringBackfill(eventName, data)`（FL:900-909）：按事件类型 decode（LaunchedToDEX 用 4 元组，其余用 7 元组）取 `token`（d[0] / d[1]）；返回 `_nonBnbQuoteTokens.has(token) || _sessionCreatedTokens.has(token)`；decode 异常 → false（保守暂存）。
- `_applyQuoteSet(token, quoteToken, blockNumber, logIndex)`（FL:916-928）：
  - `last = _quoteSetBlocks.get(token)`；若 `last && (blockNumber < last[0] || (blockNumber === last[0] && logIndex <= last[1]))` → **return false（旧事件被忽略，不回退）**。
  - 置 `_quoteSetBlocks.set(token, [blockNumber, logIndex])`；`quoteToken === ZERO_ADDRESS` → `_nonBnbQuoteTokens.delete(token)`（BNB 计价，删除条目）；否则 `.set(token, quoteToken)`；return true。
- 实时 `_processLog` TokenQuoteSet（FL:815-839）：
  - **decode `QUOTE_SET_DATA_TYPES` → `stats.quoteSetEvents++`**（FL:816-817，先 decode 后计数）→ `_applyQuoteSet(token, quoteToken, blockNumber, logIndex)`。
  - `applied && callbacks.onQuoteSet` → 回调 `{token, quoteToken, blockNumber, logIndex, blockTimeMs, txHash}`（引擎写 `wss_events kind='token_quote_set'`；**被单调去重拒绝的事件不回调不落库**）。
  - `if (applied && quoteToken !== ZERO_ADDRESS)`（FL:830-837，**两层分开**）：
    1. **无条件** info 日志 `非 BNB 计价代币: token=... quote=... tx=...`；
    2. `if (!this._quoteRates.has(quoteToken) && !this._quoteRateInflight.has(quoteToken))` → `_refreshQuoteRate(quoteToken).catch(()=>{})`（LAT-3 预热；已在缓存/inflight 则跳过）。
- `_nonBnbQuoteTokens` 只存非 BNB quote（`0x0` 删除）；未记录 token 默认 BNB 盘（冷启动盲期由回放+暂存兜住）。

### 5.4 flap 交易事件精确流程（FL:762-813）

1. **decode 7 元组**（FL:763，decode 抛错不计数）；`token=lower(d[1])`；`priceBnb=Number(formatEther(d[6]))`；`bnbAmount=Number(formatEther(d[4]))`；`quoteToken=null`。
2. `quote = _nonBnbQuoteTokens.get(token)`：若存在 → `conv=await _getQuoteConversion(quote)`；null → `stats.nonBnbQuoteSkipped++` return（不 emitTick/不落库/不留 dedupe）；否则 `priceBnb*=rate; bnbAmount*=rate; quoteToken=quote; stats.quoteConverted++`。
3. **`stats.tokenBought++` 或 `tokenSold++`**（FL:781-782；decode+换算成功后计；quote 跳过路径不计数）。
4. `tokenAmount=Number(formatEther(d[3]))`（FL:784，计数之后）。
5. dedupe `tickKey = txHash + '-' + logIndexInt`（同 FM 规则/裁剪 200000 保留后一半）。
6. `_emitTick({token, tradeType, trader: lower(d[2]), priceBnb, tokenAmount, bnbAmount, quoteToken, blockNumber, blockTimeMs, txHash, logIndex, wsLogAt})`。

### 5.5 flap 毕业 `LaunchedToDEX`（FL:841-883）

- **decode 4 元组 → `stats.launchedToDex++`**（FL:842-843，先 decode 后计数）；`gradToken=lower(d[0])`；`fundsBnb=Number(formatEther(d[3]))`；`fundsQuote=null; quoteToken=null`。
- `quote=_nonBnbQuoteTokens.get(gradToken)`：存在 → `fundsQuote=fundsBnb; quoteToken=quote; conv=await _getQuoteConversion(quote)`；成功 `fundsBnb*=rate; stats.quoteConverted++`；失败 `fundsBnb=null; stats.quoteRateUnavailable++`。
- info 日志；`callbacks.onGraduation({token, dexPool: lower(d[1]), tokenAmount: Number(formatEther(d[2])), fundsBnb, fundsQuote, quoteToken, blockNumber, blockTimeMs, txHash})`。

### 5.6 flap 启动 QuoteSet 回放（持久映射 + 盲期暂存白名单）

- 订阅确认 id=2 首次（FL:489-497）：`_quoteBackfilled=true`、`_quoteBackfillSettled=false`、`_scheduleQuoteBackfill()`。
- **盲期暂存**（FL:717-746）：`_processLog` 顶部——若 `!_quoteBackfillSettled` 且事件∈`{TokenBought, TokenSold, LaunchedToDEX}`：
  - `_stashExemptDuringBackfill(eventName, data)` 为真 → `stats.sessionBypassDuringBackfill++` 并**继续走正常处理**（白名单：本进程实时已见 TokenCreated 或实时 QuoteSet 已 apply）；
  - 否则 push `{logEntry, blockTimeSec}` 到 `_pendingDuringBackfill`；若长度 > `_pendingBackfillMax`（缺省 50000）→ `splice(0, len-max)` 丢最老、`stats.pendingBackfillDropped++`、当值 `===1 || %1000===0` 时 error 日志；`stats.pendingDuringBackfill = length`；return（**不 decode 不 emit**）。
  - TokenCreated / TokenQuoteSet 不暂存（create 不依赖计价；实时 QuoteSet 是映射正源）。
- `_scheduleQuoteBackfill(retryDelayMs=0)`（FL:1118-1126）：执行 `_backfillQuoteSets().catch(err => { next = retryDelayMs===0 ? 30000 : Math.min(retryDelayMs*2, 300000); warn `TokenQuoteSet 启动回放失败(${next}s 后重试)`; _quoteBackfillRetryTimer = setTimeout(() => _scheduleQuoteBackfill(next), next); })`。成功即静默；**不设轮次上限**；stop 清该 timer。
- `_backfillQuoteSets()`（FL:1153-1172）：
  1. rpcUrl = `_resolveBackfillRpcUrl() || BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl`；`provider = _makeBackfillProvider(rpcUrl)`（`JsonRpcProvider(rpcUrl,56,{batchMaxCount:1})`）。
  2. `toBlock = await provider.getBlockNumber()`。
  3. `watermark = await this._loadQuoteMapFromDb()`（异常 throw → 走退避重试，**绝不带空表回放冒充**）。
  4. `fromBlock = watermark != null ? max(0, watermark - 100) : max(0, toBlock - Math.ceil(fullBackfillMinutes * 80))`（`QUOTE_BACKFILL_BLOCKS_PER_MIN = 80`；default 43200 → `3,456,000` 块）。
  5. `logs = await _fetchQuoteSetLogs(provider, fromBlock, toBlock)`（分块 `CHUNK=2000`，每块 `getLogs({address: this._portal, topics:[ethers.id(EVENT_SIGS.TokenQuoteSet)], fromBlock, toBlock})`，块间 `setTimeout(500ms)`；块序拼接）。
  6. `_applyQuoteSetLogs(logs)`（FL:1271-1281）：逐 log decode `QUOTE_SET_DATA_TYPES` → `_applyQuoteSet(lower(d[0]), lower(d[1]), parseInt(blockNumber,16), parseInt(logIndex,16))`；计数 applied → `stats.quoteSetBackfilled = applied`（**回放结果不落库**——水位驱动下次重启自动重拉停机期）。
  7. info 日志 `TokenQuoteSet 启动回放完成: blocks from→to（水位=...增量|DB空·全量窗） events=... applied后非BNB计价=... rpc=host`。
  8. `await _flushPendingDuringBackfill()`。
- `_loadQuoteMapFromDb()`（FL:1186-1221）：
  - 懒取 supabase；循环 `from('wss_events').select('id, payload').eq('kind','token_quote_set').eq('platform','flap').gt('id', afterId).order('id',{ascending:true}).limit(1000)`；错误 throw；空页/不足 1000 结束；`afterId = page[last].id`。
  - 无行 → 返回 null（水位 null）。
  - 过滤 `p.token && p.quoteToken && Number.isFinite(p.blockNumber) && Number.isFinite(p.logIndex)`；按 `blockNumber` 升序、同块 `logIndex` 升序排序；逐条 `_applyQuoteSet(lower(token), lower(quote), blockNumber, logIndex)`（**零地址行也参与排序**：压制更早非零记录但不入映射）；`stats.quoteSetPersistLoaded = sorted.length`；`watermark = sorted.length ? sorted[last].blockNumber : null`；info 日志；返回水位。
  - 注：全量加载可达数百万行（注释 362 万行 ~3 分钟），无上限/分片退出；见 §14 Q9。
  - **Rust 生产实现注记（2026-12-25 M5 B1，分支 `fix/m5-quote-map-startup`；不改 JS/语义）**：`SupabaseDbClient` 实现 `DbClient::start_quote_map_stream(workers=16)` —— 1 次 max-id 查询 + `(0,max_id]` 16 路后台 keyset 分片（每请求仍 `select=id,payload&kind=eq.token_quote_set&platform=eq.flap&id=gt.*&order=id.asc&limit=1000`），每 worker 仅保存每 token 最大 `(blockNumber,logIndex)` 终态（HashMap，raw 行逐页丢弃），有界 channel 回传 compact `Entries` + `Summary{raw_rows,valid_rows,max_block}`；collector `pump_ws` 首尾各 poll 最多 8 条消息（≤16 批/轮），单调 `apply_quote_set`，全 worker 结束（receiver disconnect）后再走原 `settle`（水位/回放窗/log/pending flush 逐字同 §5.6）。流式/DB 错误保持原 30s→300s 退避与 pending 不丢；DB 映射已加载后 replay 失败仅重试 settle。`DbClient::start_quote_map_stream` 缺省 `None` 保持 legacy 同步 `load_quote_map_from_db`（fixture/普通 DB 逐位不变；同步路径内部改为逐页 compact 解析避免全量 `Vec<Value>`）。结果 keys/values/水位/stats 与 JS 等价；大表流式路径 map 迭代顺序非语义性（见修复报告 §4）。修复报告：`docs/rust-migration/gates/m5-quote-map-startup-fix-report.md`。
- `_flushPendingDuringBackfill()`（FL:1230-1249）：
  1. **先置 `_quoteBackfillSettled = true`**（之后实时事件不再暂存，即使 pending 空）。
  2. pending 空 → return。
  3. 取走 pending 数组并清空、`stats.pendingDuringBackfill=0`；info `重放开始`。
  4. `for (const item of pending) await this._processLog(item.logEntry, item.blockTimeSec)`（串行保序；此时 settled=true 不再暂存）；全部成功 → `stats.pendingBackfillFlushed += pending.length`、info 完成；异常 → error 日志 `重放中断`（已重放条数不计入 flushed，剩余丢弃；`_processLog` 内部已全 catch，此为防御层）。
- stop 时未 settled 且 pending 非空 → warn `停止时 QuoteSet 回放未完成，丢弃暂存事件 N 条（计价未知，宁丢不污染）`，清空、`stats.pendingDuringBackfill=0`。
- **对拍口径（Q11 默认处置）**：stats 全部数值字段/回调序列/tick 行纳入 compare；日志文案不纳入，仅纳入指定留痕字符串白名单（如 `[TickBuffer高水位]`、`停机残余`、`重试队列高水位`、`TokenCreate 启动回填完成`、`回放缺口暂存...`）或以 `logContains` 单独断言，不逐字比较整条日志。
- `_resolveBackfillRpcUrl()`（FL:1134-1145）：`'ankrFromEnv'` → 推导（合格 key 才返回 URL，否则 null）；否则 `_quoteBackfillRpcUrl || null`。

### 5.7 flap quote 汇率（三级源，无多跳）

- `_fetchQuoteRateFromRpc(quote)`（FL:1003-1014）：`_ensurePcsContracts()`；① V2 → ② `_fetchQuoteRateV3(quote, WBNB_BSC)` → ③ `bnbUsd = _bnbUsd; if (bnbUsd <= 0) return null;`（**不继续**）→ `_fetchQuoteRateV3(quote, USDT_BSC) / bnbUsd`；无源④；无 WBNB 特判。
- `_getQuoteConversion(quote)`（FL:934-951）：同 FM 的 TTL/SWR/负缓存逻辑；未命中/过期走 `return this._awaitQuoteWithStats(this._refreshQuoteRate(quote))`（LAT 统计 `quoteConversionAwaitCount/Sum/Max`）。
- `_ensurePcsContracts()`（FL:1017-1024）：仅 V2/V3 factory；provider `new JsonRpcProvider(rpcUrl)`（无 batchMaxCount）。
- `isDustV2WbnbReserve`（FL:1036-1039）同 FM；V2 灰尘分支额外 `stats.v2DustPairDowngraded++` 与 debug 日志（FL:1050-1055）。
- V3 命中时 info 日志（FL:1096-1097）：`quote 汇率源=PCS V3 (USDT 中转|WBNB): quote=... pool=... fee=... rate(other)=...`。

### 5.8 FM vs FL 差异表（对拍必查）

| 维度 | FM fourmeme | FL flap |
|---|---|---|
| 事件数 | 5（TokenCreate/Purchase/Sale/LiquidityAdded/TradeStop） | 5（TokenCreated/Bought/Sold/LaunchedToDEX/TokenQuoteSet） |
| `unknownTopic0` 分布 | 仅计数 `unknownEvents` | 另 `_unknownTopic0Counts` Map，getStats 输出 |
| 盘型识别 | 每笔 trade `await _getTokenQuote`（永久缓存；失败跳过 tick） | 无 RPC：默认 BNB，仅 `_nonBnbQuoteTokens` 映射内走换算 |
| QuoteSet | 无 | 有；持久化/启动回放/盲期暂存/单调去重 |
| 汇率源 | V2 → V3 WBNB → V3 USDT/bnbUsd → **多跳 getAmountsOut** | V2 → V3 WBNB → V3 USDT/bnbUsd（bnbUsd≤0 即 null） |
| WBNB 特判 | `quote===WBNB_BSC`（大小写死分支） | 无 |
| launch price | `_fetchLaunchPriceBnb` 逐票反解 `_tokenInfos.maxRaising` → FA `setLaunchPriceBnb` | 无（FA 惰性拟合/常量） |
| 税币 | 无 | `taxToken` 标记（token 尾 7777） |
| `totalSupply` in info | 事件 d[5] | 无（FA 用 `FLAP_TOTAL_SUPPLY=1e9`） |
| `_feedWallet` tick 形状 | 带 `quote_token`（FM:1104，14 键） | **不带** `quote_token`（FL:1534-1548，13 键） |
| stats 字段 | `createDecoded/purchaseDecoded/saleDecoded/liquidityAdded/tradeStop/unknownEvents/quoteTokenQueried/quoteTokenQueryFailed/quoteTokenQueryRetried/quoteTokenNotVisible/quoteConverted/quoteRateUnavailable/nonBnbQuoteSkipped/poolUpdates` | `tokenCreated/tokenBought/tokenSold/launchedToDex/quoteSetEvents/nonBnbQuoteSkipped/quoteConverted/quoteRateUnavailable/v2DustPairDowngraded/quoteSetBackfilled/quoteSetPersistLoaded/pendingDuringBackfill/pendingBackfillFlushed/pendingBackfillDropped/sessionBypassDuringBackfill/unknownEvents/poolUpdates` |
| `getStats` 额外键 | connected、bnbUsd、tickBufferLength、pendingLogs、blockTimeCacheSize、dedupeSetSize、uptimeSeconds | 同 + `nonBnbQuoteTracked`、`quoteRateCacheSize`、`unknownTopic0` |
| `_processLog` 调用处 | `_handleLog`/`_handleHead`/`_onBlockTimeResponse` 多数带 `.catch`（`_onBlockTimeResponse` FM:596 裸调） | 全部裸调 |
| `id===2` 确认 | 只触发 tokenCreate 回填 | 触发 QuoteSet 回放 + tokenCreate 回填；id3 不打 info |

---

## 6. 共享 tick 管线（FM / FL 同构）

### 6.1 `_emitTick(decoded)` 精确顺序（FM:965-1045 / FL:1407-1486）

1. `if (this._onTickEmitted) this._onTickEmitted(decoded.txHash)`（**最先**，同步，live 快速回执）。
2. `priceUsd = this._bnbUsd > 0 ? decoded.priceBnb * this._bnbUsd : null`。
3. `receivedAt = Date.now()`。
4. `latencyTrace.noteTick(decoded.token, { blockTimeMs: decoded.blockTimeMs, wsLogAt: decoded.wsLogAt ?? null, emitAt: receivedAt, platform: 'fourmeme'|'flap' })`。
5. TokenPool 价格：`if (this.tokenPool && priceUsd && priceUsd > 0)`：`tok = tokenPool.getToken(decoded.token,'bsc')`；命中 → `tokenPool.updatePrice(decoded.token,'bsc',priceUsd,receivedAt,{})`；`stats.poolUpdates++`。
6. 构造 `tickRow`（§2.1；`sender_address:null`, `price_outlier:false`, `experiment_id: this._experimentId ?? null`）。
7. 分流：
   - 有 resolver：
     ```
     const priceFa = this._feedFa(decoded, tickRow, priceUsd, { deferWallet: true });
     this._senderResolver.submit({
       tickRow, trader: decoded.trader, txHash: decoded.txHash,
       pushRow: (row) => { this._feedWallet(decoded, row, priceUsd, priceFa); this._pushTickRow(row); },
     });
     ```
   - 无 resolver：`this._feedFa(decoded, tickRow, priceUsd); this._pushTickRow(tickRow);`
8. `if (callbacks.onTick) callbacks.onTick({token_address: decoded.token, trade_type: decoded.tradeType, price_bnb: decoded.priceBnb, price_usd: priceUsd, timestamp: decoded.blockTimeMs})`。注意此回调在慢路 resolver 回推**之前**同步执行，内容取 decoded 非 tickRow。
- 两阶段喂食语义（2026-10-14 鸡蛋案）：价格段 WSS 到达即喂（`deferWallet:true`，fire 价/lastTickAt 不被 RPC 回查延迟与乱序污染）；wallet 段等 sender 定值后回推补喂（真 sender 计数 holders/K 组/holderTrend/GMGN routedBuy）。EOA 快路在 `submit` 内同步回推 → 两段同 tick 先后执行（与旧单段零时序差）；合约行按回查完成序回推。
- **⚠ 乱序回推不是全键收敛（QA B4；按 `docs/rust-migration/specs/richer-fa/M1-T4b-spec.md §2.5`）**：wallet 聚合中确有乱序无关终态（`holderCount`/K 组/holderTrend 事件环重建/TPA 净值等），但 FA 键按跨路径单类表（优先级 `(c)>(b)>(a)`，82 键互斥 47+22+13）分三类，**不得断言「wallet 段乱序收敛」/直推≡乱序 defer**：
  - **(a) 路径无关（47 键）**：同链序事件集下直推 ≡ 同序 defer 终态（含 `actTrades/actBuyers/...`、`max5sRisePct`、`quietSpanMs`、`quietExitVsLaunchPct`、`idle*`、`maxTickGap*` 等；c4 事件级旧 now 见下）。
  - **(b) 仅浮点累加序（22 键）**：同事件集同窗口集合下仅到达序导致浮点尾差（`actBuyBnb/actSellBnb/actNetBnb/actTotalBnb*`、`tailBuyBnb4s/6s`、`splitBuyBnb90`、`tinyBuySharePct60s`、`blkNetBuyRatioPct` 等），compare 容差 ≤1e-9。
  - **(c) 结构路径相关（13 键，不得直推≡乱序）**：`tradesNetBuyRatioLongWin/tradesNetBuyRatioShortWin/tradesNetBuyShortWinBnb` 取 `_activityEvents` **到达序尾 N 笔**（FA:8078-8085；实测 `netBuyWinTrades=2`、序列 buy1.0@1s/buy0.5@2s/sell2.0@3s：直推 `ShortWin=-300, ShortWinBnb=0.5, LongWin=-33.33` vs 乱序 apply（sell 先入环）`ShortWin=100, ShortWinBnb=1.5, LongWin=-33.33`）；`quietExitBigBuyers/quietExitEndWithSell/quietExitLatchHoldPct/quietExitOthersBuyBnb/quietExitTailBuyBnbEx` 在 quiet 触发瞬间价格段 `_snapshotQuietExit` 按当时 wallet 态**永久定格**（FA:3133-3146；实测直推 `1/1/80/0.1/0.1` vs defer-all `0/0/null/0/0`）；`anchorTickIsBuy/buyTickBnb` 在无坐标（`bn/li` 缺失/非有效数）时同位按到达序后入者胜；`tradedBlkWin30s/60s` `_actBlockTs` 64 块裁剪边界可差 1 tick；`priceBackToAlmostLaunch` 依赖外部 `_cheatGatePriceAnchor`/构建时点。**逐臂录 JS 期望并标 `pathDependent:true`**。
  - **(c)4 事件级 as-of**：`applyWalletTick` 的 emit 用**该 deferred tick 自己的 `tick.timestamp`** 作 `_buildFactorMap` 的 `now`（FA:4422），乱序回推旧 tick 时所有 now/as-of 型键按旧时刻现算，events 期望逐条按 JS 实录，不得用手算最新 now 替代（§6.2）。
- `_feedFa(decoded, tickRow, priceUsd, opts={})`（FM:1057-1080 / FL:1497-1524）：
  - `if (!factorAggregator || decoded.bnbAmount < minTickBnb) return null;`（尘 tick 不进 FA，`price_outlier` 保持 false，仍落表）
  - `faResult = FA.processTick({token_address, trade_type, trader_address, sender_address: tickRow.sender_address || null, price_bnb, price_usd, bnb_amount, token_amount, block_number, timestamp: blockTimeMs, tx_hash, log_index, quote_token: decoded.quoteToken || null}, opts)`（**不含 offers/funds_bnb**）
  - `if (faResult && faResult.priceOutlier) tickRow.price_outlier = true;`
  - return faResult。
- `_feedWallet(decoded, tickRow, priceUsd, priceFa)`（FM:1088-1107 / FL:1532-1549）：同尘门/无 FA 跳过；`FA.applyWalletTick({同 tick 字段, price_accepted: priceFa ? priceFa.priceAccepted === true : false})`。**形状差异（QA B2）**：FM 带 `quote_token: decoded.quoteToken || null`（FM:1104，applyWalletTick 入参 14 键）；FL **不带** `quote_token`（FL:1534-1548，13 键）。`_feedFa` 两平台均带 `quote_token`。
- `_pushTickRow(tickRow)`（FM:1110-1120 / FL:1552-1562）：`stats.ticksBuffered++` → `_ringPush(tickRow)` → `_tickBuffer.push(tickRow)` → `_onTickBuffered?.(tickRow)` → `if (buffer.length >= flushThreshold) _flushTickBuffer()`（**不 await**）→ `_checkTickBufferWatermark()`。

### 6.2 FA 侧精确判据（采集/FA 契约，FA 实现属 richer-fa）

以下为 tick 喂入后 FA 决定的精确算法（供采集对拍与 fixture 使用；行号见 FA）：
- **尘门**：collector 侧 `decoded.bnbAmount < minTickBnb(0.001)` 跳过两段（FM:1058/1089 / FL:1498/1533）；FA 内另有可靠价尘门 `minPriceUpdateBnb = 0.002`（`factorParams.minPriceUpdateBnb` 缺省 0.002，default.json 显式 0.002）与数据面尘线 `EPR_DUST_BNB = 0.001`（FA:1303）、`WASH_TICK_MIN_BNB = 0.02`（FA:151）。**三线并存，勿混**。
- **首见注册**：`processTick` 若 `_states` 无该 token → `_createEmptyState(tokenAddress, ts)` 并 `_states.set`（FA:2464-2468），`createdAtMs = ts`（首 tick 时间），`platform=null`、`totalSupply=0`，直到 TokenCreate 的 `registerToken` 回填（乱序迟到 register 仅回填更早 createdAt）。`state.tickCount++`；首 tick 置 `firstTickAt=ts`；首块号 `firstBlockNumber`；`registerToken` 到达置 `registered=true`。
- **chainLate（链上序迟到判据）**（FA:2666-2677）：仅当 `blockNumber !== null && logIdx !== null`：`logIdx = tick.log_index != null ? Number(tick.log_index) : null`；若 `state._lastChainBlock !== null && (blockNumber < _lastChainBlock || (blockNumber === _lastChainBlock && logIdx <= _lastChainLogIdx))` → `chainLate=true`、`stats.chainLateTicks++`；否则推进 `_lastChainBlock = blockNumber; _lastChainLogIdx = logIdx`。链证据缺失（块号/logIndex 任 null）→ fail-open（不判迟到，也不推进水位）。迟到行：**流量/滑窗/块成交额照计**，跳过 outlier 判定与价格接受链（不进 _recentPrices、不推 currentPrice 等）。
- **离群价 `_acceptPrice`**（FA:5902-5940）：`state._recentPrices`（最多 5 个已接受价）；`recent.length >= 3` 时取中位数 `mid = sorted[floor(n/2)]`（3/4/5 长度用排序网络等价）；若 `mid > 0 && (priceBnb > mid*1000 || priceBnb < mid/1000)` → return false（**OUTLIER_RATIO=1000**，不推入窗口）；否则 `recent.push(priceBnb)`，超 5 `shift`，return true。`length < 3` 直接接受并推入（含 0 价？`priceOutlier = !chainLate && priceBnb > 0 && !_acceptPrice` → priceBnb≤0 不进 `_acceptPrice`，故 0 价不污染窗口）。
  - `priceOutlier = !chainLate && priceBnb > 0 && !_acceptPrice(state, priceBnb)`（FA:2696）。
  - `priceAccepted = !chainLate && priceBnb > 0 && !priceOutlier`（FA:2735-2737）。
  - **collector 回写**：`faResult.priceOutlier` → `tickRow.price_outlier=true` 在行入 buffer 前定值（first-writer-wins；INSERT 即最终 flag，无事后 UPDATE）。
- **可靠价 `priceReliable`**（FA:2697）：`!chainLate && priceBnb > 0 && !priceOutlier && bnbAmount >= minPriceUpdateBnb(0.002)`。只有可靠价推进可靠价链：`_relPriceBnb=priceBnb`、首可靠价冻结 `_relFirstPriceBnb`、首价尘埃固化 `_holderDustTokens=holderDustBnb/priceBnb`、秒桶/宽 bar/峰值链/dd/块链。`priceAccepted`（未乘 0.002 门）推进 `firstPriceBnb/currentPriceBnb/highestPriceBnb/lastPriceAt/_priceSeries(10s 桶 8 点)/`持仓峰。两者共用 `_pendingBuyFire` 峰。
- **数据面行**（T447）：`_eprRowOutlier = tick.price_outlier===true ? true : (priceOutlier===true && tick.price_outlier!==false)`；`_eprDataPlane = !_eprRowOutlier && priceBnb > 0 && bnbAmount >= EPR_DUST_BNB(0.001)`；defer 路径在价格段登记 `_eprPendingWallet[_eprTickKey(tick)] = rowSeq`，wallet 段回推时按 `_eprTickKey(tick)` 取回并出队（`_eprPendingCount--`）。**`_eprTickKey` 三支精确格式（FA:7097-7106；QA B5）**：
  1. `tick.tx_hash != null` 且 `String(tick.tx_hash)` 非空 → `'t|' + String(tx_hash) + '|' + (log_index != null ? String(log_index) : '')`（**collector 行恒走此支：`t|tx_hash|log_index`**）；
  2. 否则 `block_number` 与 `log_index` 均非空 → `'b|' + bn + '|' + li`（`String` 化）；
  3. 否则 → `'f|' + bn + '|' + li + '|' + tick.timestamp + '|' + (tick.trade_type || '') + '|' + (tick.bnb_amount || 0) + '|' + (tick.token_amount || 0)`。
  （`tx_hash != null` 即取支 1，空字符串才落支 2；`li` 为空字符串时支 1 仍返回 `t|tx|`；fixture 手算 pending 键须用此格式。）**两阶段契约**：`applyWalletTick` 必须能找到 state，否则 throw；priceFa 的 `priceAccepted` 透传 `price_accepted`（smartBot 资格 = `price_accepted===true && bnbAmount>=minPriceUpdateBnb`）。
- **holderTrend 事件环重建**（FA:5987-6075）：defer 路径 wallet 段不覆盖写块桶，而是 `_recordHolderEvent(state, blockNumber, walletAddr, isBuy, tokenAmount)`——`events.push({block, wallet, buy, amt})`；若 `events.length > 64` 按块降序保留最近 `HOLDER_SERIES_MAX_POINTS+2`（8+2=10）个不同块事件裁剪；置 `_holderSeriesDirty=true`。`_rebuildHolderSeries`（在 `buildFactorMap` 消费前）：稳定按 `block` 排序（同块保到达序）→ 首次计算 `_holderExSniperStartBlock`（排序后正数第 `HOLDER_TREND_SKIP_SLOTS+1` 个不同块；`HOLDER_TREND_SKIP_SLOTS=4`）→ 取最近 `HOLDER_SERIES_MAX_POINTS=8` 个不同块为窗 → 终态 `holderCount` 与 `_walletNetTokens` 逆向撤销窗内 touched 钱包事件得起点 → 正放每块得快照（wallet=null 占位行保留块集但不改净持仓）→ `_holderSeries`（8 点封顶）。完整公式见 richer-fa spec；采集侧保证：`block_number`/`log_index` 必传（乱序回推 `block_number` 归桶正确）、`sender_address` 真值在 wallet 段到位。
- **`registerToken`/`noteGraduation`/`setLaunchPriceBnb`**：
  - `noteGraduation({token, fundsBnb, quoteToken})`（ENG:6243 透传完整 info；**FA:5172-5182 精确语义（QA B5）**）：state 缺失 → no-op；`state.graduated = true`；`if (state.platform !== 'flap' || !(Number(fundsBnb) > 0)) return;`；`key = quoteToken ? String(quoteToken).toLowerCase() : null`；`if (!this._gradFundsThresholds.has(key)) this._gradFundsThresholds.set(key, Number(fundsBnb))`（write-once 逐 quote 学习）。**不更新 `poolInflowBnb`**（`poolInflowBnb` 在 `processTick` 每 tick 累计，FA:2536/2540；fixture 不得断言 noteGraduation 后 poolInflowBnb 变化）。
  - `state.quoteToken` 在 `processTick` 由 `tick.quote_token` write-once 捕获（FA:2532-2533）；`launchPriceBnb` write-once（`_fetchLaunchPriceBnb` → FA:1754；0=未注入回落平台常量 `_resolveLaunchPriceBnb`）。
  - 钱包口径：wallet = `sender_address || trader_address`（FA:2458/3677 等单点 COALESCE）；defer 价格段无 wallet 段（`_applyWalletAggregation` 推迟到 `applyWalletTick`）；详见 `_test_fa_wallet_denomination.cjs` 与 `_test_fa_deferred_wallet_feeding.cjs`（49/0）。
- **两阶段 emit 时钟（QA B4 / T4b §2.5 c4）**：`applyWalletTick` 发出 `factorsUpdated` 前调 `_buildFactorMap(state, tick.timestamp)`（FA:4422）——`now` = **该 deferred tick 自己的旧 `tick.timestamp`**，不是最新时刻；events 逐条按 JS 实录，最终 build 类仍按 T4b 类表。
- **tvl 恒 0**：collector 不传 offers/funds，FA 不读；回测/虚拟一致。

### 6.3 行环（per-token tick 行环，cheat 门 memSource ②；FM:1130-1197 / FL:1572-1639）

常量（FM:56-59 / FL:81-84）：`RING_HEAD_LIMIT=300`（出生最早段保底永不滚出）、`RING_TAIL_LIMIT=3000`（FIFO 最近段）、`RING_SWEEP_INTERVAL_MS=300000`（5min 惰性清扫节流，挂 push，零 timer）、`RING_IDLE_MAX_MS=3600000`（60min 无新 tick 清环；T253 D4：10min→60min，断流复活票须保全史；被清后复活=partial）。
- `_ringPush(tickRow)`：`tok = tickRow.token_address`；空返回；`e = _tokenRing.get(tok)`；无 → 新建 `{head:[], tail:[], total:0, lastPushAt:0, partial:true}`（**非 TokenCreate 播种 = partial:true**），`stats.ringTokens=size`；`e.total++`；`e.lastPushAt=Date.now()`；`e.head.length < 300` → `head.push(row)`（永不滚出）；`e.tail.push(row)`，若 `tail.length > 3000` → `splice(0, len-3000)`（只看末尾 3000）；若 `now - _ringLastSweepAt >= 300000` → `_ringLastSweepAt=now; _sweepTokenRing(now)`。
- `_sweepTokenRing(now)`：遍历 `_tokenRing`，`now - e.lastPushAt > 3600000` → delete、`stats.ringSwept++`；`stats.ringTokens = size`。
- `pullTokenTicks(token, pullLimit=3000, headLimit=300)`（**同步纯读**，cheat/统一门层通过 `ENG._cheatRingPull` 调用，ENG:1834-1849）：
  - 无条目或 `total===0` → null。
  - 若 `e.partial === true` → `stats.ringPartialPulls++`（**仍返回数据**，同时透出 `partial:true` 让门层按历史不完整处理）。
  - 排序 `cmp(a,b)`：`a.block_number ?? Number.MAX_SAFE_INTEGER` 与 `b...` 数值差；相等则 `(a.log_index ?? 0) - (b.log_index ?? 0)`；`tail` 复制后 `sort(cmp)`（链上真序，防 resolver 乱序回推）。
  - `total <= pullLimit` → `{rows: tail, anchorTickCount: total, capped:false, partial}`。
  - `total > pullLimit`：`seen = Set(tail.map(r => r.block_number+':'+r.log_index))`；`headOnly = e.head.filter(r => !seen.has(...))`；返回 `{rows: headOnly.concat(tail), anchorTickCount: tail.length, capped: true, partial}`（满帽：真总数未知，与 DB 满帽同构）。
  - **探针实测**：3500 行（index 0..3499，seed partial:false）→ `rows=3300, anchorTickCount=3000, capped=true, partial=false, rows[0].tx_hash=0x0, rows[299]=0x299, rows[300]=0x500, rows[last]=0x3499`；未播种 10 行 → `rows=10, anchorTickCount=10, capped=false, partial=true, ringPartialPulls=1`；乱序 push **`(bn5,li2,'z'), (bn5,li1,'a'), (bn4,li9,'b')`** → rows 序 **`['b','a','z']`**（排序键 bn4/li9 → bn5/li1 → bn5/li2）；未知 token → null。
- `stop` 清空 `_tokenRing`（进程态内存源，cheat 门 mem 源 miss=insufficient_history 绝不回落 DB）。
- `_handleTokenCreate` 只对**尚无环条目**的 token 播种 partial:false；若 trade 先到已懒建 partial:true，迟到 create 不升级 partial（**Q14 默认处置：逐字保持**；涉及 D4 门层拒买，升级须 Lead 签字；fixture 覆盖）。

### 6.4 tickBuffer 水位监控（FM:1204-1224 / FL:1646-1666）

- `_pushTickRow` 尾部每次调用 `_checkTickBufferWatermark()`；**全程零 splice/shift/drop**（单测 `_test_tick_buffer_watermark` J2 源码锁）。
- `len = _tickBuffer.length`；`len >= alertThresholdRows`（缺省 100000，**`>=` 语义**）：
  - 仅当 `now - _tickLastAlertAt >= _tickAlertReAlertMs`（缺省 600000）：
    - `_tickLastAlertAt = now`；`_tickBufferHighWatermark = true`；`stats.tickBufferHighWatermarkPeak = max(peak, len)`；`stats.tickBufferHighWatermarkAlerts++`；error 日志 `[TickBuffer高水位] buffer=${len} 阈值=${threshold} 累计写失败=${ticksFlushFailed}——落库速度跟不上，绝不丢行`；`try _onTickBufferHighWatermark(len) catch {}`。
  - 节流窗内即使更高水位也不重告、**不更新峰值**（峰值只在告警时刻取）。
- `len < threshold && _tickBufferHighWatermark` → `_tickBufferHighWatermark=false`；info 日志 `[TickBuffer高水位恢复] buffer=${len} 已回落至阈值 ${threshold} 以下`（只一次）。
- 测试数值例：threshold=5 / reAlert=150ms：第 5 行告警 1 次 peak=5；20 行节流内不重告 peak 仍 5；sleep 160ms 后第 26 行重告 peak=26；buffer.length 始终=push 总数 26；清空后 push 1 行 → 1 条恢复 info；再跨窗超阈再告 alerts=3；回调 throw 被吞告警照常；缺省 threshold=100000 / reAlert=600000（两 collector）。

---

## 7. SenderResolver（SR）

### 7.1 构造与统计（SR:96-185）

- 配置缺省见 §1.1；`this._logger = logger || console`。
- Map/状态：`_kindCache`（trader→'eoa'，终身）、`_txFromCache`（txHash→from）、`_blockTxCache`（blockNumber→Promise<Map<lower txHash, lower from>>）、`_routerEventMap`（txHash lower→user lower）、`_enqSeq` / `_doneSeq`、`_idleWaiters`（token→Set<waiter>）、`_backlog` 数组、`_timers` Set<{timer,item}>、`_inflight` 计数、`_rrIndex`、`_providers`、`_stopped`、`_warnTs` Map、`_wssFn`、`_wssTxInflight` Map、`_wssErrorStreak`、`_wssCooldownUntil`、`_shapeDegradeStreak`、`_prefetchPausedUntil`。
- `stats` 全部字段（SR:156-184）：`submitted, eoaFast, routerMapHits, routerMapLateHits, routerMapRetryHits, routerMapMisses, blockPulls, blockJoinRows, blockNotFound, blockShapeDegrades, blockFallbackRows, wssTxResolved, wssTxLookups, wssTxFallbacks, wssOverflows, wssCooldowns, txFromResolved, senderNull, retried, backlogOverflow, backlogHighWater, blockLookups, txLookups, txFromCacheHits, callTimeouts, rpcErrors, pushFailures`。
- `KIND_EOA = 'eoa'` 是 `_kindCache` 唯一值域；合约 trader 不落 kind 缓存（未知即入队）。

### 7.2 `submit` 与快路（SR:275-300）

```
stats.submitted++
token = tickRow.token_address || null; if (token) _bumpSeq(_enqSeq, token)
if (kindSync(trader) === 'eoa'):
    stats.eoaFast++; _pushResolved({tickRow, pushRow}, trader); return      // 同步回推；即使已 stopped
if (_stopped):
    stats.senderNull++; _pushResolved(..., null); return                     // 停机后到货 NULL 直推保行
_enqueue({tickRow, trader, txHash, pushRow, retries: 0})
stats.backlogHighWater = max(..., _backlog.length)
if (submitted % logEvery === 0) info(进度: JSON.stringify(stats))
_pump()
```
- `kindSync(trader)` = `_kindCache.get(trader) || null`。
- `_pushResolved(entry, sender)`（SR:730-749）：`if (entry.resolved) return; entry.resolved = true;`；`entry.tickRow.sender_address = sender`；`token` 非空 → `_bumpSeq(_doneSeq, token)`，若 `_idleWaiters.has(token)` → `setImmediate(() => _notifyIdleWaiters(token))`（LAT-2 同拍合并）；`try entry.pushRow(tickRow) catch { stats.pushFailures++; error log }`。**幂等防重复**。
- `_enqueue`（SR:411-420）：若 `_backlog.length >= backlogLimit` → `oldest = shift()`、`stats.backlogOverflow++`、warn、`_pushResolved(oldest, null)`（最老行 NULL 强制落库）；再 push。
- `_pump`（SR:423-440）：`while (_inflight < concurrency && _backlog.length && !_stopped)`：shift、`_inflight++`、`_processItem(item).catch(err => { stats.senderNull++; error log; _pushResolved(item,null) }).finally(() => { _inflight--; _pump(); })`。

### 7.3 `_processItem` 完整解析链（SR:442-572）

严格按以下顺序（每层命中即 `_pushResolved` 并 return）：
1. **路由事件映射**：`routerUser = _routerEventMap.get(item.txHash)`（**item.txHash 原样，不 lower**；`setRouterEventUser` 存的是 lower → 见 §14 Q4）；`!== undefined` → `stats.routerMapHits++` push；否则 `stats.routerMapMisses++`。
2. **txFrom 缓存**：`cachedFrom = _txFromCache.get(item.txHash)` 非 undefined → `stats.txFromCacheHits++` push。
3. **CD378 ANKR WSS 同连接单笔 `eth_getTransactionByHash`（主路径）**：仅当 `_wssFn && Date.now() >= _wssCooldownUntil`：
   - `_wssTxInflight.size >= wssInflightLimit(32)`：`stats.wssOverflows++`、`stats.wssTxFallbacks++`（继续步骤 4）。
   - 否则 `p = _wssTxInflight.get(txHash)`；无 → `stats.wssTxLookups++`；`p = _wssLookupTx(txHash)`；存 map；`p.then(() => { if same p delete })`（完成后清 inflight）。
   - `wssFrom = await p`：非 null → `stats.wssTxResolved++` push return；null → `stats.wssTxFallbacks++`；**复查路由映射**（`_routerEventMap.get(item.txHash)` 非 undefined → `stats.routerMapLateHits++` push return）。
   - `_wssLookupTx(txHash)`（SR:234-252，**永不 reject**）：无 fn → null；`try msg = await fn('eth_getTransactionByHash', [txHash], wssRequestTimeoutMs)`；catch → `_onWssError(err)` 返回 null；成功 `_wssErrorStreak = 0`；`from = (msg?.result && typeof msg.result.from === 'string') ? msg.result.from.toLowerCase() : null`；非 null 则 `_cacheTxFrom(txHash, from)` 与 `_cacheKind(from, 'eoa')`；返回 from。
   - `_onWssError(err)`（SR:255-265）：`_wssErrorStreak++`；若 `>= wssErrorBreakerThreshold(5)` 且 `_wssCooldownUntil < now` → `_wssCooldownUntil = now + wssCooldownMs(600000)`；`stats.wssCooldowns++`；限频 warn key `'wssCooldown'` ms=cooldownMs。失败计数不回落（仅成功或 attachWss 清零）。
4. **块预取 join（dataseed 回退层）**：`blockNumber = item.tickRow.block_number ?? null`；若 `!= null`：
   - `try from = await _joinBlock(item.txHash, blockNumber)`；catch：`err.isBlockLag` → `stats.blockNotFound++`（不 failover）；否则 `stats.rpcErrors++`、限频 warn `'blockFetchFail'`（默认 30s）。
   - `from != null` → `stats.blockJoinRows++` push return。
   - **复查路由映射①**：lateUser 非 undefined → `stats.routerMapLateHits++` push return（**不计 blockFallbackRows**）。
   - `stats.blockFallbackRows++`（块+复查①均未定值，口径收窄）。
5. **单行 `getTransactionByHash` fallback**（SR:693-712）：`_lookupTxFrom(txHash)`：`stats.txLookups++`；`_withTimeout(_rpcCall(p => p.getTransaction(txHash)), 'getTransaction(...)')`；`tx?.from` → lower、`_cacheTxFrom`、`_cacheKind(from,'eoa')`、返回 from；无 from → null；catch → `stats.rpcErrors++`、warn、null。
   - `from != null` → `stats.txFromResolved++` push return。
   - **复查路由映射②（进重试前）**：retryUser 非 undefined → `stats.routerMapRetryHits++` push return。
6. **重试或 NULL**：`if (item.retries < retryLimit && !_stopped)`：`item.retries++`、`stats.retried++`、建 `{timer, item}` 加入 `_timers`；`setTimeout(retryDelayMs=3000)` 到点：从 `_timers` delete；若已 stopped → `stats.senderNull++` pushResolved(null)；否则 `_backlog.unshift(item)`（放回**队首**保序）→ `_pump()`。否则：`stats.senderNull++`、warn `tx 反查耗尽留 NULL: tx=... trader=...`、pushResolved(null)。
- **路径不变量**（单测 A20）：终态行数 = 路径计数和；A20 用例：`blockFallbackRows=2, txFromResolved=1, senderNull=1, ...` 5 行 5 路径全覆盖。
- **去重键大小写 quirk（Q5 默认处置：逐字复刻）**：`_processedTickKeys` 键 `${transactionHash}-${logIndex}` 不 lower（同 tx 不同大小写可双计）；与 Q4 同属逐字保留，归一需 divergence + Lead 裁定；fixture 锁 mixed-case。

### 7.4 块预取 join 精确语义（SR:582-672）

- `_joinBlock(txHash, blockNumber)`：
  - `if (Date.now() < _prefetchPausedUntil) return Promise.resolve(null)`（熔断期停预取，行落单行 fallback）。
  - `p = _blockTxCache.get(blockNumber)`；无：`stats.blockPulls++`；`p = _pullBlockTxMap(blockNumber)`；cache.set；若 `cache.size > blockCacheLimit(16)` → 删最旧插入键（FIFO，非 LRU）；`p.catch(() => { if cache.get(blockNumber) === p delete })`（失败不留缓存）。
  - `return p.then(map => { from = map.get(txHash) || null; if (from != null) { _cacheTxFrom(txHash, from); _cacheKind(from,'eoa'); } return from; })`。
- `_pullBlockTxMap(blockNumber)`（SR:618-672）：
  - `stats.blockLookups++`；`n = Number(blockNumber)`；`!Number.isSafeInteger(n) || n < 0` → throw；`hexTag = '0x'+n.toString(16)`。
  - `block = await _withTimeout(_rpcCall(p => p.send('eth_getBlockByNumber', [hexTag, true]).then(b => { if (b===null) return null; if (!b || !Array.isArray(b.transactions)) { e.blockShape=true; throw e('块形状退化(transactions 非数组)') } if (b.transactions.length && typeof b.transactions[0]==='string') { e.blockShape=true; throw e('块形状退化(hash 数组,verbose 未生效)') } return b; })), 'getBlock(n)')`。
    - **CD377 要害**：必须**裸调 `p.send('eth_getBlockByNumber',[hexTag,true])`**；ethers `getBlock(n,true)` 抽象路径实测恒返回 hash 字符串数组致 join 静默失效一周（单测 C5 源码锁）。形状校验放 `_rpcCall` 的 fn 内——形状退化是 200-OK 成功响应，只有 fn 内 throw 才触发端点 failover。
  - `_rpcCall(fn)`（SR:779-792）：`providers`；`idx = (_rrIndex++) % n`；逐端点 `fn(providers[idx])`，失败 failover 下一个，全失败 throw 最后错误（每次调用轮询起点）。
  - catch：`err.blockShape` → `stats.blockShapeDegrades++`；`_shapeDegradeStreak++`；限频 warn `'blockShape'`；若 `_shapeDegradeStreak >= shapeBreakerThreshold(10)` → `_prefetchPausedUntil = Date.now() + shapeBreakerPauseMs(600000)`、error 日志 `块预取熔断 10min...`；**return `new Map()`（负缓存：空 Map 留缓存防同块重拉风暴）**。非 blockShape → throw（网络/超时，reject 逐出缓存）。
  - 成功路径先 `_shapeDegradeStreak = 0`（即使随后发现 block===null 也归零）。
  - `block === null` → throw `e.isBlockLag = true`（端点尚无该块 lag；不 failover；promise reject 逐出缓存，下笔/重试重拉）。
  - 构造 map：遍历 `block.transactions`，仅 `tx && typeof tx.hash==='string' && typeof tx.from==='string'` → `map.set(tx.hash.toLowerCase(), tx.from.toLowerCase())`。
- `_withTimeout(promise, label)`（SR:715-727）：`callTimeoutMs<=0` 原样返回；否则 `Promise.race` 超时 reject `${label} 超时 ${ms}ms`、`stats.callTimeouts++`，finally 清 timer。
- `_makeProvider` / `_resolveRpcUrls` / `_ensureProviders`（SR:769-805）：见 §1.2；`_rpcCall` 还需 provider 池懒初始化（首次打印 `RPC 池就绪: hosts`）。

### 7.5 路由事件映射（SR:206-213；RE 见 §8）

- `setRouterEventUser(txHash, user)`：空任一返回；`_routerEventMap.set(txHash.toLowerCase(), user.toLowerCase())`；若 `size > routerEventMapLimit(50000)` → 删除前 `Math.floor(size/2)` 个键（插入序）。**大小写 quirk（Q4 默认处置：未裁定前逐字复刻）**：`_processItem` 三处查表用原样 `item.txHash`（不 lower）；若上游 txHash 为 mixed-case 则路由映射恒 miss（后续块预取兜底但不零 RPC）。fixture 锁 mixed-case miss；归一化属行为变更，须 divergence + Lead 签字。
- `routerEventMapEnabled` getter：`_cfg.routerEventMap !== false`（缺省 true）。
- 采集器 `_handleRouterEvent(log)`（FM:507-515 / FL:551-559）：`stats.routerEvents++`；`extracted = extractRouterEventUsers(log)`；null 返回；`stats.routerEventUsers += users.length`；逐个 `setRouterEventUser(extracted.txHash, user)`（**同 tx 多用户时后者覆盖前者**，如 Swap 双槽；见 §8）。
- 双 collector 订阅幂等写；写入的是 lower txHash 与 lower user。

### 7.6 WSS 通道挂入（SR:222-226）

`attachWss(fn)`：`_wssFn = typeof fn === 'function' ? fn : null`；`_wssErrorStreak = 0`；`_wssCooldownUntil = 0`。collector `open` 每次调用（重连再 open 天然重挂、清零冷却）。未注入（单测/未接线）→ 层 3 天然跳过（=CD377 行为 bit 一致）。

### 7.7 per-token 水位（waitTokenIdle / pendingFor / idleWaiters，SR:303-345, 403-409, 738-741）

- `pendingFor(token)` = `(enqSeq.get(token) || 0) - (doneSeq.get(token) || 0)`。
- `_bumpSeq(map, token)`：`set(token, old+1)`；若 `map.size > seqCacheLimit(100000)` → 删前 `floor(size/2)` 键。**已知风险（Q12 默认处置：逐字复刻 + 风险留档）**：`_enqSeq`/`_doneSeq` 独立裁剪；裁剪后同 token 新入队从 1 起、若 done 残留更大 → `pendingFor` 可为负 / `waitTokenIdle` 可能提前 true（cheat settle 早放行风险）。修正须 divergence + Lead 裁定；fixture 覆盖裁剪后行为。
- `waitTokenIdle(token, deadlineMs=4000)`：`target = enqSeq.get(token) || 0`；`doneSeq >= target` → 立即 true；建 waiter `{target, resolve, timer}`，注册（cleanup 清 timer 与 Set，空则删 token）；`timer = setTimeout(() => resolve(false), max(0,deadlineMs))`；注册后复查 `done>=target` → resolve(true)。**语义**：只等内容开始时刻已入队的行；等待期间新入队行不打断等待（活跃票 fire 后持续成交不阻塞 settle）；deadline 到返回 false（帽语义，不区分超时原因）。
- `_notifyIdleWaiters(token)`：`_pushResolved` 用 `setImmediate` 合并同拍，对 `done >= waiter.target` 逐个 `resolve(true)`。
- EOA 快路 submit 同帧入队+定值（enq/done 同步推进）→ waitTokenIdle 立即返回 true（unfired 行不等待）。

### 7.8 缓存裁剪、日志、stop、getStats

- `_cacheKind` / `_cacheTxFrom`（SR:751-766）：set 后若 size > limit 删前 `floor(size/2)` 键（插入序）。`_kindCache` 唯一值 `'eoa'`；只由 WSS/块/单行反查的 from 反哺（from 恒 EOA）。
- `_warnThrottled(key,msg,ms=30000)`（SR:684-690）：同 key 在 ms 内只打一次。
- 日志绑定：`_logInfo/_logWarn/_logError` 用 `(logger.info||logger.log)?.call(logger, '', 'SenderResolver', msg)`（SR:810-812；**必须保接收者 `this`**，2026-10-09 a21fa102 崩溃案：解引用裸调 logger 方法 TypeError → 连锁 reject 崩进程）。
- `stop()`（SR:351-388）：幂等 `_stopped=true`；先解析所有 idle waiter 为 false 并清空；`_wssFn = null`（collector 先 stop 后 resolver.stop，防残余 in-flight 行再走 WSS）；`deadline = now+3000`，每 50ms 轮询等 `_inflight === 0`（最多 3s）；遍历 `_timers` 清 timer、`stats.senderNull++`、`_pushResolved(item,null)`、清空；drain `_backlog` 逐个 shift、`senderNull++`、pushResolved(null)；destroy 所有 provider；info 日志。
- `getStats()`：`{...stats, backlog, kindCacheSize, txFromCacheSize, blockCacheSize, routerEventMapSize}`。
- 单测锚：`_test_sender_resolver` A1-A27（256 断言，含 WSS 层 A21-A27）；`_test_wait_token_idle_event`（14 条 LAT-2）。

---

## 8. router-events（RE）

### 8.1 源表（双键 `(address 小写, topic0 小写)`，RE:67-93）

| # | 地址（小写） | 事件 topic0 | 解码 spec | 说明 |
|---|---|---|---|---|
| 1 | `0x1de460f363af910f51726def188f9004276bf4bc`（GMGN） | Swap `0x8619026a40d38bedb4002fe511cea4bc4a9b336710efe8f21a61869a7ee0f02a` | `{kind:'topics', slots:[1,2]}` | 双槽都取 |
| 1 | 同上 | FeeCollected `0x205442d60b70af1203d43cab62352c3b69b94f091be32fe683198057282b5c92` | `{kind:'topics', slots:[2]}` | topics[1]=收费方不取 |
| 2 | `0x3508dca95a64c9378cb07ef6f40553a50905372a` | Swap / FeeCollected（同 topic0） | 同 GMGN | 与 GMGN 同款同槽位 |
| 3 | `0x01a21c857a3219991fba2b1a2824b1b758966b54` | `0xb4ebd56706d27fa01a1b393765021ba216f704b12bb50a87bf257d3ba6cd7bdc` / `0xb948f731b5e342e038ab722853f67007c439a74137633184c1d0513b21bf5a64` / `0x21b6fec1f2802e62136bec4c68f458c7ca5573dbc108f9e80233f840f0ff1587` | `{kind:'topics', slots:[1]}` ×3 | 三事件均 topics[1]=用户 |
| 4 | `0xd36b6d646ac6e23672e9eedec558164c7f2d6deb` | 匿名 `0x20efd6d5195b7b50273f01cd79a27989255356f9f13293edc53ee142accfdb75` | `{kind:'data', words:[0,3]}` | 刻意不取 word1/2（tokenIn/tokenOut 槽位） |
| 5 | `0x296b00198dc7ec3410e12da814d9267bb8df506a` | 同上 20ef… | `{kind:'data', words:[0,3]}` | 与 d36b 同族同款（双键防两址撞车） |
| 6 | `0x5994814f2c4040b863a0125a45de152a8c2a4dec`（前置合约） | `0x1bb43f2da90e35f7b0cf38521ca95a49e68eb42fac49924930a5bd73cdf7576c` | `{kind:'data', words:[2]}` | 0x168303… 路由恒定前置中介（非 trader 层地址，勿加入 `AGGREGATOR_ROUTER_ADDRS`） |

- `ROUTER_EVENT_SOURCE_ADDRS` 顺序 = [GMGN, 3508, 01a2, d36b, 296b, 5994]（GMGN 居首，RE:96-103）。
- `ROUTER_EVENT_TOPIC0_WHITELIST` 7 个 topic0（顺序：Swap, Fee, 01a2×3, 20ef, 1bb4，RE:106-114）。
- `ROUTER_EVENT_SUBSCRIPTION = { address: ROUTER_EVENT_SOURCE_ADDRS, topics: [ROUTER_EVENT_TOPIC0_WHITELIST] }`（RE:117-120；eth_subscribe logs 语义：address 数组内 OR、topics[0] 数组内 OR、跨字段 AND）。
- 与 `src/trading-engine/pre-check/aggregator-routers.js` 的 `AGGREGATOR_ROUTER_ADDRS`（9 址，trader 层）**是两张语义不同的清单**；5994 前置不得加入彼表。

### 8.2 `extractRouterEventUsers(log)` 精确算法（RE:147-169）

1. `topics = log && Array.isArray(log.topics) ? log.topics : null`；`!topics || !topics.length || !log.transactionHash` → null（`topics` 非数组/空数组、`transactionHash` 缺失/空串均 null）。
2. `typeof log.address !== 'string' || !log.address` → null（**缺 address 不回退单键**，防跨源撞车洞）。
3. `byAddr = ROUTER_EVENT_SPECS[log.address.toLowerCase()]`；`spec = byAddr ? byAddr[topics[0].toLowerCase()] : null`；`!spec` → null（未知组合不消费、绝不从 data 猜）。
   - **⚠ `topics[0]` 类型前置（QA B11，JS 真实 throw 分支，非「缺字段→null」）**：仅当 `byAddr` 为真值（`log.address` 是小写后命中 6 源之一的字符串）时才求值 `topics[0].toLowerCase()`：
     - 已知地址 + `topics = [null]`（或 `[undefined]`）→ **throw `TypeError: Cannot read properties of null (reading 'toLowerCase')`**（undefined 对应 reading 'toLowerCase' of undefined）；
     - 已知地址 + `topics = [123]`（非字符串）→ **throw `TypeError: topics[0].toLowerCase is not a function`**；
     - 已知地址 + `topics = [validTopic0, null]`（次槽畸形）→ `topics[0]` 为合法字符串，查表未命中 → **返回 null**（不 throw）；
     - 未知地址 + `topics = [null]` → `byAddr` 为 undefined，三元短路不求值 `topics[0]` → **返回 null**；
     - `topics = []` / 缺 topics / 缺 address / 缺 transactionHash → 步骤 1/2 已返回 null。
   - **Rust 默认处置**：逐字复刻该抛错条件（Rust 入口返回 `Err(RouterDecodeError::InvalidTopic0Type)`，不 panic、不静默 null；直接调用方 fixture 记 `throws` 期望；若改 fail-safe null 属行为差异，须登记 divergence + Lead 裁定）。
   - **collector 路径表现**：`_handleRouterEvent(log)` 先 `stats.routerEvents++`（FM:508 / FL:552），再调 `extractRouterEventUsers(log)`；异常沿 `_onMessage` → `ws.on('message')` 的 try/catch（FM:382-389 / FL:417-424）被接住：`stats.decodeFailed++` + error 日志 `消息处理异常: ...`；`stats.routerEventUsers` 不增、`_routerEventSubId`/订阅/映射表不被破坏、不中断后续帧；`lastMessageAt` 已在本帧解析成功时更新。
4. topics kind：遍历 `spec.slots`：`if (topics[slot]) users.push('0x' + topics[slot].slice(26).toLowerCase())`（**剥左填充 24 hex / 12 字节，取后 20 字节小写；不做长度/形状校验**）。
5. data kind：遍历 `spec.words`（候选序）：
   - `_dataWordAt(data, i)`：`data` 须 string 且 startswith `'0x'`；`start = 2 + i*64`；`data.length >= start+64` 才 `slice(start, start+64)` 否则 null。
   - `_isAddressShapedWord(word)`：string 且 length 64；小写后前 24 字符全 `'0'`；后 40 字符 tail 非全 `'0'` 且非全 `'e'`（排除 0xEeee…×40 原生哨兵；右对齐 20 字节地址标准 ABI 形状）。
   - 首个过形状门的 word → `users.push('0x' + word.slice(24).toLowerCase())` 并 **break（单用户）**。
6. 返回 `users.length ? { txHash: log.transactionHash.toLowerCase(), users } : null`。
- 探针样本：GMGN Swap topics `[swap, pad(0xaa..), pad(0xbb..)]`, txHash `0x12…12` → `{txHash:'0x1212…12', users:['0xaaaa…','0xbbbb…']}`（两用户）。
- 链上真实样本 tests B11.7/B11.8（d36b data word0 用户 + word1/2 token 槽；5994 word0=0xEeee 哨兵排除 → word2 用户）。
- 失败保留：映射 miss 不等待，块预取 join 兜底互补；data 槽漂移另一地址形状字=静默错值风险（缓解=候选序收紧+抽查）。畸形 topics 的 throw 精确语义与 collector catch 表现见 §8.2 步骤 3 与 §11.4 fuzz。

---

## 9. WssEventWriter（WR）

- 常量：`EVENT_RETRY_MS_DEFAULT = 30000`；`EVENT_ALERT_THRESHOLD_ROWS_DEFAULT = 1000`；`EVENT_ALERT_RE_ALERT_MS_DEFAULT = 600000`（WR:33-35）。构造：`_retryMs = cfg.eventRetryMs || 30000`；`_alertThresholdRows = cfg.eventAlertThresholdRows ?? 1000`；`_alertReAlertMs = cfg.eventAlertReAlertMs ?? 600000`；`stats={eventsWritten,eventsFailed,queuePeak,queueAlerts}`（WR:42-62）。
- `start()`（WR:65-73）：`_retryTimer` 已挂返回；`this._supabase = require('../services/dbManager').getClient()`；`setInterval(() => _flush().catch(error log), _retryMs)`。
- `enqueue(kind, platform, info)`（WR:76-90）：构造行（§2.2）；`_write(row).catch(() => { _queue.push(row); _checkQueueWatermark(); warn 落库失败进重试队列 | kind=... platform=... token=... queue=... })`。**立即尝试插入，失败才入队**（绝不 fire-and-forget 静默丢）。**单行 insert（无批量）**；并发 enqueue 的 `_write` 可并行（无串行化），成功序不保证。**`enqueue` 不检查 `started/stopped`**。
- **生命周期边界（Lead Q7 裁定：按 JS 观测语义逐字复刻 + 标未定义边界）**：
  - **`start()` 前 `enqueue`**：`_supabase` 仍为 `null` → `_write(row)` 内 `this._supabase.from(...)` 同步抛 `TypeError`，因 `_write` 是 async 转为 rejected promise → 被 `enqueue` 的 `.catch` 接住 → 行 push 进 `_queue`、`_checkQueueWatermark()`、warn 日志（`queue=1`）。随后 `start()` 设 `_supabase` 并挂 30s 定时器，下一轮 `_flush`（或手动/`stop`）写入该行。证据链：`_write`（WR:92-96）→ `enqueue` catch（WR:84-89）。Rust 复刻「未 start 入队等待后续 flush」，并标 `start-before-enqueue` 为**未定义生命周期边界**（fixture `wr-start-before-enqueue` 锁定）。
  - **`stop()` 后 `enqueue`**：`_stopped` 只保护 `stop()` 幂等，不拦截 `enqueue` → 仍立即 `_write`（`_supabase` 在 stop 后保留）成功则 `eventsWritten++`，失败则进 `_queue`（但 `_retryTimer` 已清、无人再自动 flush，除非再次手动 `_flush`/`start`）。标 `stop-after-enqueue` 为未定义生命周期边界，fixture `wr-stop-after-enqueue` 锁定。
  - **断言范围**：stats 数值（eventsWritten/eventsFailed/queuePeak/queueAlerts/queueLength）、queue 内容、写调用序列纳入对拍；日志文案不纳入（§14 Q11）。
- `_write(row)`（WR:92-96）：`await supabase.from('wss_events').insert([row])`；error → throw；成功 `stats.eventsWritten++`。
- `_flush()`（WR:105-132）：`if (_writing || _queue.length === 0) return;` `_writing=true`；`survivors=[]; failed=0; firstErr=null`；`while (_queue.length > 0) { row=_queue.shift(); try { await _write(row) } catch(e) { stats.eventsFailed++; failed++; firstErr ||= e; survivors.push(row) } }`；`_queue = survivors`；`failed>0` → warn `events 重试 N 条失败保留（下轮再试） | queue=... 首错: ...`；`finally _writing=false`；然后 `_checkQueueWatermark()`。
  - **per-row 独立重试（批次 4b）**：坏行不堵好行（事故反证：旧实现队头坏行整轮中断；单测 A）；失败行保相对序（读方幂等，保序非正确性要求）；flush 进行中 enqueue 失败 push 到同一 `_queue`，while 继续消费，绝不丢行（单测 B）。
- `_checkQueueWatermark()`（WR:135-150）：`len=_queue.length`；`len>queuePeak` → 更新；若 `len > alertThresholdRows`：`!_queueAlerted || now - _lastQueueAlertAt >= _alertReAlertMs` → set alerted、lastAlertAt=now、`stats.queueAlerts++`、error 日志 `重试队列高水位 | queue=... > ...（per-row 重试继续，绝不丢事件）`；`else if (_queueAlerted && len <= threshold)` → alerted=false、info 日志 `重试队列回落 | queue=...`。
- `stop()`（WR:153-169）：`if (_stopped) return; _stopped=true;` 清 `_retryTimer`；`try await _flush() catch error log`；若仍有残余：`kinds = [...new Set(queue.map(r=>r.kind))].join(',')`；error 日志 `停机残余 N 条 event 未落库（kind=...）——token_create 残余=对应 token 永久不可见`。（⚠ 不阻止 stop 后 enqueue；见 §14 Q7。）
- `getStats()`：`{...stats, queueLength}`。
- 单测 `_test_wss_event_writer_retry` 27/27：A 坏行不堵好行、B flush 中 enqueue 不丢、C 失败入队/恢复清空、D 水位节流/回落/再告、E stop 残余 kind 去重与幂等、F 默认参数、G 源码锁。

---

## 10. TokenCreate 启动回填（BF）与 CLI

### 10.1 配置归一（BF:24-58）

- `DEFAULTS = {enabled:true, maxBlocks:20000, overlapBlocks:50, chunkBlocks:5000, rpcUrl:null}`（块深≈2.5h@0.45s/块）。
- `normalizeTokenCreateBackfillConfig(raw)`：
  - `raw === false` → `{...DEFAULTS, enabled:false}`；
  - `raw === undefined || null || true` → `{...DEFAULTS}`；
  - 非 object 或 Array → throw `'tokenCreateBackfill 配置须为对象、boolean 或 false'`；
  - 合并后校验：`enabled` 必须 boolean；`maxBlocks`/`chunkBlocks` 正整数；`overlapBlocks` 非负整数；`rpcUrl` string 或 null/undefined（undefined→null）；否则 throw 对应中文消息。
- 归一在 collector 构造时调用（FM:196 / FL:213）→ 脏配置构造期 fail-fast。

### 10.2 区间规划 `planTokenCreateBackfillRange`（BF:61-73，纯函数）

- 入参非有限或 watermarkBlock<0 / headBlock<0 → null。
- `fromBlock = max(0, floor(watermarkBlock) - overlapBlocks)`；`toBlock = floor(headBlock)`；`fromBlock > toBlock` → null。
- `toBlock - fromBlock + 1 > maxBlocks` → `fromBlock = toBlock - maxBlocks + 1; truncated=true`（**截断保留尾部**）。
- 返回 `{fromBlock, toBlock, truncated}`。
- 探针：`{1000,1100,50,20000}` → `{950,1100,false}`；`{1000,1100,50,100}` → `{1001,1100,true}`；`{5,1100,50,20000}` → `{0,1100,false}`；`{1200,1100,10,20000}` → null。

### 10.3 水位读取 `loadTokenCreateWatermark(supabase, platform)`（BF:85-98）

`from('wss_events').select('payload, block_time').eq('kind','token_create').eq('platform', platform).order('block_time',{ascending:false}).limit(1)`；error throw `读取 token_create 水位失败: ...`；无行 → null；`bn = Number(row.payload?.blockNumber)`；非有限或 ≤0 → null；返回 `Math.floor(bn)`。（⚠ 按 `block_time` 排序非 `blockNumber`，且 null block_time 排序语义见 §14 Q10：Lead 默认逐字，先 182 只读小查询确认现实是否含 null `block_time`；确认前不得改序/加过滤；若改=divergence+Lead 裁定。）

### 10.4 `backfillMissedTokenCreates(opts)` 精确流程（BF:131-279）

- 入参：`{platform, moduleName, addresses, topic0, decodeLog(logLike, blockTimeMs), callbacks, logger, config, provider, supabase, dryRun?, rangeOverride?}`。
- 跳过次序（**先于任何 RPC/DB**）：
  1. `dryRun` → `{skipped:'dry_run'}`；
  2. `!cfg.enabled` → `{skipped:'disabled'}`；
  3. `addresses` 空/非数组 → `{skipped:'no_address'}`；
  4. `callbacks.onBackfillTokenCreate` 非函数 → `{skipped:'no_callback'}`；
  5. `!provider` → throw `'TokenCreate 回填缺少 provider'`；`!supabase` → throw `'TokenCreate 回填缺少 supabase client'`。
- 区间：有 `rangeOverride`：`fromBlock=floor(Number(...))`、`toBlock=floor(...)`；非有限/负/from>to → throw；`head=toBlock`；`range={fromBlock,toBlock,truncated:false}`（不读水位、不查 watermark）。否则：`watermark = await loadTokenCreateWatermark`；null → info `跳过：DB 无历史 token_create 水位` 返回 `{skipped:'no_watermark'}`；`head = await provider.getBlockNumber()`；`range = plan(...)`；null → info `跳过：无回填区间（水位=... head=...）` 返回 `{skipped:'empty_range', watermark, head}`。
- `range.truncated` → warn `区间超过 maxBlocks=...，已截断: blocks from→to（水位=... head=...）`。
- **getLogs 分块**（BF:178-196）：`for (s=fromBlock; s<=toBlock; s+=chunkBlocks)`：`e = min(toBlock, s+chunkBlocks-1)`；每块最多 3 次尝试，`getLogs({address: addresses, fromBlock: s, toBlock: e, topics:[topic0]})`；失败 sleep `250*attempt`（250ms、500ms）；3 次全败 → throw `getLogs s-e 失败: ...`（**全量成功才写**，避免半截写入后水位前移永久漏前段）；成功 chunk 非空 push。`logs.length===0` → info 完成（链上事件=0 回填补写=0）并返回 `{fromBlock,toBlock,truncated,watermark,logs:0,decoded:0,existing:0,inserted:0,decodeFailed:0}`。
- **块时间**（BF:204-216）：`blockNumbers = [...new Set(logs.map(l => Number(l.blockNumber)).filter(Number.isFinite))]`；`mapWithConcurrency(blockNumbers, 8, async bn => { getBlock(bn) 最多 3 次，失败 sleep 200*attempt; 仍失败 throw 'getBlock bn 失败: ...'; blockTs.set(bn, Number(blk.timestamp)) })`。
- **解码**（BF:218-247）：逐 raw log：`bn=Number(raw.blockNumber)`；`ts=blockTs.get(bn)`；非有限 → decodeFailed++ continue；构造 `logLike = {address, topics, data, blockNumber: '0x'+bn.toString(16), logIndex: '0x'+Number(raw.logIndex||0).toString(16), transactionHash}`（归一 hex 同 WSS logEntry 形状）；`try info = decodeLog(logLike, ts*1000)`；异常 → decodeFailed++、warn `TokenCreate 回填解码失败 block=... tx=...` continue；`!info || !info.token` → decodeFailed++ continue；`key = String(info.token).toLowerCase()`；批内 `seenToken` 去重；push decoded。
- **DB 去重**（BF:249-261）：`tokenList = decoded.map(lower)`；按 50 一批：`from('wss_events').select('token_address').eq('kind','token_create').in('token_address', batch)`（**不按 platform 过滤**）；error throw `查询已有 token_create 失败: ...`；收集 existing 小写。`missing = decoded.filter(not existing)`。
- **回调**（BF:262-264）：`for (const info of missing) await callbacks.onBackfillTokenCreate(info)`（串行 await；引擎回调只 `eventWriter.enqueue('token_create', platform, info)`，本身异步无 await 语义）。
- 汇总（BF:265-278）：`{fromBlock,toBlock,truncated,watermark,logs:logs.length,decoded:decoded.length,existing:decoded.length-missing.length,inserted:missing.length,decodeFailed}`；info 日志 `TokenCreate 启动回填完成: blocks from→to（截断） 水位=...|区间覆写 链上事件=... 已存在=... 回填补写=... 解码失败=...`。

### 10.5 collector 侧接线与边界（FM:820-870 / FL:1305-1353）

- 触发：仅首次 logs 订阅确认（id=2）后 `_scheduleTokenCreateBackfill()`（`_tokenCreateBackfilled` 防重，重连不再跑）。
- 条件：`dryRun || !cfg.enabled` 返回；`callbacks.onBackfillTokenCreate` 非函数返回；否则 fire-and-forget `_backfillMissedTokenCreates().catch(err => warn 'TokenCreate 启动回填失败（不影响实时采集）: ...')`。
- `_resolveTokenCreateBackfillRpcUrl()`：`cfg.rpcUrl` 优先；否则 ANKR HTTP（FM `_resolveAnkrHttpUrl` / FL 导入 `resolveAnkrHttpFromEnv`）；否则 `BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl`。
- provider：`_makeTokenCreateBackfillProvider(rpcUrl)`（`JsonRpcProvider(rpcUrl, 56, {batchMaxCount:1})`）。
- addresses：FM `[tokenManagerV2]` +（`subscribeV1 && tokenManagerV1` 时追加）；FL `[portal]`。
- topic0：FM `ethers.id(EVENT_SIGS.TokenCreate)`；FL `ethers.id(EVENT_SIGS.TokenCreated)`。
- decodeLog：直接调用 `_parseTokenCreateInfo` / `_parseTokenCreatedInfo`（**不调 `_handleTokenCreate`** → 不注册 tokenPool/FA、不写 experiment_tokens、不播种行环；空窗 tick 缺失不得冒充完整历史 D4；单测 I3 源码锁）。
- supabase：`this._supabase || dbManager.getClient()`。

### 10.6 CLI `scripts/backfill-token-creates.cjs` 契约

- 入口：`node scripts/backfill-token-creates.cjs --from-block <n> --to-block <n> [--platforms fourmeme,flap] [--dry]`；加载 `config/.env`；必要参数缺失/非整数/负/from>to/未知平台 → exit 1 中文错误。
- 取 `dbManager.getClient()`（service key）；rpcUrl = `resolveAnkrHttpFromEnv() || BlockchainConfig...rpcUrl`；`provider = JsonRpcProvider(rpcUrl,56,{batchMaxCount:1})`；打印块区间与 head。
- 构造两 collector（读 `default.json` contracts；`endpointFrom:'env'`）只为复用 `_parseTokenCreateInfo` / `_parseTokenCreatedInfo`。
- 配置固定 `{enabled:true,maxBlocks:20000,overlapBlocks:0,chunkBlocks:5000,rpcUrl}`；`rangeOverride:{fromBlock,toBlock}`；platform 选择单/双。
- 回调收集行 `{kind:'token_create', platform, token_address: info.token, block_time: info.blockTimeMs ? new Date(info.blockTimeMs).toISOString() : null, payload: info}`（与 WR 行同形，无 id）；打印每行；`--dry` 打印将补录数并 exit 0。
- 非 dry 且 rows>0：100 行/批 `supabase.from('wss_events').insert(batch)`，错即 throw；再按 50 地址/批 `select('token_address').eq('kind','token_create').in(...)` 回读计数；打印 `WROTE N 条；回读 token_address 命中 M 行`；exit 0。
- **CLI 写入语义默认处置（Q23）**：逐字直接 `insert`（不走 `WssEventWriter` 重试队列）；`wss_events` 无唯一约束、并发重复 `token_create` 可容忍（读方取最早/幂等）；若改为经 WR 或加去重须另立设计 + divergence/Lead 裁定（§14 Q23）。

---

## 11. 边界、反例与基线实测

### 11.1 Node 探针实测数值例（v23.4.0，基线 093732b3）

| 项 | 输入/表达式 | 实测输出 |
|---|---|---|
| FM topic0 全表 | `ethers.id(EVENT_SIGS[name])` | 见 §4.1（5 值） |
| FL topic0 全表 | 同上 | 见 §5.1（5 值） |
| `FLAP_TOTAL_SUPPLY` | 常量 | `1000000000`（1e9） |
| `p0BnbFromMaxRaising` | `14100000000000000000n, 1` | `4.496208e-9` |
| 同上 quote 盘 | `14100000000000000000n, 0.01` | `4.4962080000000004e-11` |
| 平台常量 | `FOURMEME_LAUNCH_PRICE_BNB` / `FLAP_LAUNCH_PRICE_BNB` | `4.496173469e-9` / `5.546337995470633e-9` |
| `planTokenCreateBackfillRange` | 见 §10.2 | 见 §10.2 |
| `isDustV2WbnbReserve` | `9999999999999999n, 0.01` / `10000000000000000n, 0.01` | `true` / `false` |
| `isDustV2WbnbReserve` | `14201060353170n`（默认 0.01） | `true`（T111 事故池） |
| V2 汇率例 | quote 6dec、token0=quote、r0=1000e6、r1=2e18 | `rate = 0.002` |
| V3 汇率例 | sqrtPriceX96=floor(2^96√2)、quote 18dec token0=quote | `2.0000000000000004` |
| V3 汇率例 | 同上 quote 6dec token0=quote | `2.0000000000000004e-12` |
| V3 汇率例 | 同上 quote 6dec token0=other | `5e-13`(≈4.999999999999999e-13) |
| `extractRouterEventUsers` GMGN Swap 两槽 | pad(0xaa..), pad(0xbb..), tx `0x12..` | `{txHash:'0x1212…', users:['0xaaaa…','0xbbbb…']}` |
| 行环满帽 | 3500 行 | rows=3300(capped=true), anchorTickCount=3000, head 0..299 + tail 500..3499 |
| 行环未播种 | 10 行 | rows=10, anchorTickCount=10, capped=false, partial=true, ringPartialPulls=1 |
| 行环乱序排序 | push `(5,2,'z'),(5,1,'a'),(4,9,'b')` | tx 序 `['b','a','z']` |
| 水位告警 | threshold=5 / reAlert=150ms | 5 行告警 1（peak 5）；节流内 20 行不重告（peak 仍 5）；+160ms 后 26 行告警 2（peak 26） |

### 11.2 零 DB 单测基线实测（本机 `node <file>`，Node v23.4.0；QA 独立复测一致）

| 测试 | 结果 | 说明 |
|---|---|---|
| `_test_embedded_collector_architecture.cjs` | ✅ 48 通过 / 0 失败 | A 接线（双平台/实验级覆盖/shared resolver-writer）、B 事件双投、C tick 端到端、D TPA 接线、E 双平台/Flap 回归、F 源码锁（含 stop 顺序 F3 / setExperimentId 计数 F5）、G 启动接线 |
| `_test_sender_switch_and_router.cjs` | ✅ 46 通过 / 0 失败 | 消费侧 COALESCE / router share（属 richer-analysis/FA 域） |
| `_test_tick_buffer_watermark.cjs` | ✅ 73 通过 / 0 失败 | 两 collector 参数化；J 源码锁零 drop；L config 双键 |
| `_test_wss_event_writer_retry.cjs` | ✅ 27 通过 / 0 失败 | A-G |
| `_test_token_create_backfill.cjs` | ✅ 49 断言 | A 归一/规划 B 主流程 C 跳过 D 截断 E getLogs 重试 F 解码失败 G 真 collector 形状 H 只跑一次 I 引擎回调源码锁 |
| `_test_fourmeme_quote_conversion.cjs` | ✅ 全部通过 | A dust 边界 B getTokenQuote（含 A 重试 3 次/C blockTag 137732139）B2 ANKR 推导 C 源顺序（WBNB→1、V2→V3→USDT/bnbUsd→多跳→null）D 交易分支 E 毕业分支 |
| `_test_watcher_quote_conversion.cjs` | ✅ 100 通过 / 0 失败 | T1-T16（换算/TTL/SWR/负缓存/异常/inflight 保序/QuoteSet 单调/毕业/启动回放/分块/退避/回放 URL 五分支/暂存保护/持久化/V2 灰尘） |
| `_test_wait_token_idle_event.cjs` | ✅ 14 条 | LAT-2 事件驱动 waitTokenIdle |
| `_test_backtest_quote_token_passthrough.cjs` | ✅ 9 passed | quote_token 透传契约（回测） |
| `_test_fa_deferred_wallet_feeding.cjs` | ✅ 49 通过 / 0 失败 | **跨域锚（QA B6 增补）**：direct/defer 两阶段、chainLate、lastTickAt Math.max、FM 旧单段形状源码锁（§6.1/§6.2 直接 oracle） |
| `_test_tx_seen_receipt.cjs` | ✅ 50 项断言全过 | **跨域锚（QA B6 增补）**：`_onTickEmitted` 首行钩子与引擎/TxSeenSignal/trader 契约（§2.4/§6.1） |
| `_test_flap_quote_conversion.cjs` | ✅ 81 断言 | **trader**（Portal 二段式 swap），不属本 spec |
| **`_test_sender_resolver.cjs`** | ❌ 默认 exit 1；`--unhandled-rejections=warn` 下 ✅ 256 断言 | **基线红 1（环境+测试夹具）**：见下 |
| **`_test_flap_session_created_backfill_bypass.cjs`** | ❌ 默认 exit 1（T3 失败 FATAL）；模块加载前原型桩 `_fetchQuoteRateFromRpc=async()=>0.5` 后 ✅ 34 passed | **基线红 2（测试陈旧于 LAT-3）**：见下 |
| **`_test_cheat_mem_pull_ticks.cjs`** | ❌ 默认 exit 1（同 `UNCONFIGURED_NAME`）；`--unhandled-rejections=warn` 下 ✅ **133 断言全过** | **基线红 3（与红 1 同根因）**：见下；A1–A14 为三 collector 行环权威 oracle（FM/FL 为 Rust oracle，gang jsOnly）、D3 引擎分派 |

**基线红 1：`_test_sender_resolver`（Node 23 strict unhandled rejection）**
- 触发：测试 B 段用 `{fourmemeWs:{}}`（无 contracts）构造 FM collector 并调 `_handleTokenCreate`（B10 行 753），collector fire-and-forget `_fetchLaunchPriceBnb` / `_getTokenQuote` → `_ensurePcsContracts()` 以空 `tokenManagerV2=''` 调 `new ethers.Contract('', TM2_ABI, provider)`；ethers 6.16 对空 target 异步生成 ENS 错误（`UNCONFIGURED_NAME value=""`）成为 unhandled rejection；Node v23 默认 `--unhandled-rejections=throw` 终止进程。warn 模式下 **256 断言全过**。
- **Lead 裁定（Q1）**：基线红登记为**测试环境/夹具问题**；**不得以红放宽/擅改产品语义**；Rust 默认保持 JS 运行期语义（构造不因 contracts 缺失抛错；运行到首笔 trade/quote 查询才失败），若决定加构造校验须登记 divergence + Lead 裁定；QA 跑 JS 基线锚统一加 `--unhandled-rejections=warn` 或修测试夹具（补齐 contracts 地址）。本 spec 不改 JS。

**基线红 2：`_test_flap_session_created_backfill_bypass` T3**
- 触发：LAT-3（commit `380df54a`）在 FL:830-834 给实时 `TokenQuoteSet` 加 fire-and-forget 汇率预热 `_refreshQuoteRate(quoteToken)`；测试 T3 先 `_processLog(QuoteSet)`（预热启动进入 `_quoteRateInflight`，离线环境真实 RPC 失败落负缓存/返回 null），随后才 `c._fetchQuoteRateFromRpc = async()=>0.5` 打桩；trade 走 `_getQuoteConversion` join 已存在 inflight（晚到实例桩拦截不到）→ 负缓存 → tick 跳过 → `_tickBuffer[0]` undefined。
- **Lead 裁定（Q2）**：同为**测试夹具问题**，**LAT-3 预热与 LAT-4 兜底产品语义正确、必须迁移**，不得因此删/弱化预热；允许同步修 JS 测试夹具（QuoteSet 前注入桩/改用可注入 provider），不改预热语义。原型桩提前返回 0.5 后 **34 断言全过**。

**基线红 3：`_test_cheat_mem_pull_ticks`（与红 1 同根因）**
- 触发：测试 A11 在三 collector `{cfgKey:{}}`（空 contracts）上 `_handleTokenCreate` 触发 FM fire-and-forget `_fetchLaunchPriceBnb/_getTokenQuote` → 同 `UNCONFIGURED_NAME value=""` unhandled rejection → Node 23 默认 exit 1；`--unhandled-rejections=warn` 下 **133 断言全过**。
- **Lead 裁定**：同 Q1（测试环境/夹具问题，不放宽产品语义）；其 A1–A14（行环 3 collector 参数化，A9 乱序排序 oracle）与 D3 分派为行环权威 oracle；Rust 侧仅 FM/FL 段移植、gang 段标 `jsOnly`（§13.4）。

### 11.3 事故反证与最小边界（fixture 必须覆盖）

1. **exp_id 恒 NULL（08-27 防线）**：ENG 不调 collector.setExperimentId；tickRow experiment_id null → 删实验不级联删 wss_price_ticks（ENG F5；`_test_embedded_collector_architecture` B/C）。
2. **公共路由污染（0x1de460 案）**：trader_address=router 合约；sender_address=tx.from EOA；两阶段喂食物价段不依赖 sender，wallet 段用真 sender（`_test_sender_resolver` A2/A3/A4/B5）。
3. **flap quote 冒充（0xcf91，2026-09-27）**：盲期未回放完成不得把 quote 价当 BNB 价落库 → 暂存/白名单/回放；`_test_watcher_quote_conversion` T14/T15、`_test_flap_session_created_backfill_bypass` T1-T9。
4. **盲期白名单（0xdf7a，2026-10-28）**：session-created BNB 票即时处理不暂存；历史票照暂存；decode 失败保守暂存；QuoteSet 实时先到即时换算（T2/T3/T4/T5/T8/T9）。
5. **fourmeme ERC20 quote 盘（44 BNCB→44 BNB，2026-12-03）**：TokenCreate 同块首笔 trade 时 getTokenInfo 返回全零结构 → A 重试/C 创建块归档/B Ankr helper；`_test_fourmeme_quote_conversion` B（tokenManager=0x0 ×2 后成功，attempt=3；耗尽返回 null 不缓存 0x0）；D3/D4 跳过语义；E3 fundsBnb=null。
6. **V2 灰尘池（T111 MAX/METAB）**：WBNB 储备 1.42e-5 BNB 挂价 rate 2.0966（真实≈0.87，虚高 2.4×）→ `wbnbReserve < 0.01e18` 降级 V3；边界恰 0.01 不拦；自定义阈值 0.5 边界。
7. **V3 零流动性挂价（wTCENTx，2026-09-30）**：`liquidity<=0n` 池全部弃用；USDT 中转 ÷ bnbUsd；bnbUsd=0 时 FM 继续多跳、FL 直接 null。
8. **CD377 块预取形状退化**：ethers `getBlock(n,true)` 恒返回 hash 数组 → 必须裸 `p.send('eth_getBlockByNumber',[hex,true])` + fn 内形状门（`!Array.isArray(transactions)` / `typeof transactions[0]==='string'`）→ 200-OK 也 failover；全端点退化 → 负缓存空 Map（blockPulls 不增）+ 连续 10 块熔断 10min（`_test_sender_resolver` A15-A17）。
9. **CD378 WSS 单笔主路径**：txFrom 缓存后、块 join 前插入层；in-flight join（A25 lookups=1/resolved=2）；3 错熔断（A23b：`wssErrorBreakerThreshold` 测试置 3；默认 5）；溢出 32 计数（A24）；熔断期不调 WSS 不计 lookups/fallbacks（A26）；无 wssFn 走块 join（A27）；WSS null 后 late 复查（A22）；重连 attachWss 清零冷却。
10. **T426 TokenCreate 空窗回填**：只补 wss_events；DB 无水位跳过；maxBlocks 截断尾部；getLogs 全成全写；去重按 token_address + kind 不按 platform；回调只 enqueue（`_test_token_create_backfill` A-I）。
11. **T253 D4 行环完整性**：TokenCreate 播种 partial:false；懒建/清扫复活 partial:true；60min 清扫窗（0x4509 断流 12m10s 须保全史）；满帽 head300+tail3000 拼接去重。
12. **LAT-2/3/4**：waitTokenIdle 事件驱动（setImmediate 合并同拍）；QuoteSet/TokenCreate 预热；pending log 300ms RPC 兜底（当前无单测 → fixture 必补）。
13. **tickBuffer 绝不丢行**：水位告警仅 log/回调，buffer 全程零 splice/shift/drop；落库失败整批 unshift 重试；坏行二分定位仅丢单坏 tick。
14. **WR create 行绝不丢**：队头坏行不堵队列；flush 中 enqueue 不丢；stop 残余 kind 留痕。
15. **wss-down guard**：60s 检查，≥5min 强踢、≥15min 置 wss_down；从未收消息以 startTime 为锚。

### 11.4 差分 fuzz 建议（QA）

- WSS 帧乱序/重复/跨块：随机生成 newHeads/logs/QuoteSet/trade 序列（含同块多 tx、logIndex 倒置、重复 txHash:logIndex、未知 topic0、缺字段、非法 data），比较 FM/FL 的 `_tickBuffer` 行集合（按 tx_hash+log_index 排序后逐字段）、ring `pullTokenTicks` 输出、stats 计数。
- SenderResolver 乱序/延迟/失败注入：随机 router map 到达时点、WSS null/error、块 null/形状退化/网络错、txFrom 命中、stop 竞态、overflow；断言每个 tick 最终 sender（或 null）且路径计数和=终态行数。
- 汇率/RPC 形状 fuzz：随机 reserves/decimals/sqrtPriceX96/liquidity、missing pool、revert、dust 边界 ±1 wei；比较 rate 与换算结果（≤1e-9）。
- 回填区间 fuzz：随机 watermark/head/overlap/maxBlocks/chunkBlocks、乱序 log、重复 token、decode 异常、getLogs/getBlock 瞬时失败；比较 summary 与回调顺序。
- 时钟 fuzz：冻结/推进 Date.now 验证 TTL/SWR/负缓存/breaker/reconnect 退避/水位节流/回放退避。
- **形态边界 fuzz（QA B3/B11/B2/B7 增补）**：畸形 `topics:[null]/[123]/[valid,null]`（router-events 与 collector decodeFailed 计数）、畸形/截短 data 下**每事件独立** stats 计数（TokenCreate/Purchase/Sale/LiquidityAdded/TradeStop；FL TokenCreated/Bought/Sold/QuoteSet/LaunchedToDEX；不得只比总和）、FM/FL `_feedWallet` tick 键集差异（FM 14 键含 `quote_token`、FL 13 键）、WBNB 大小写（混合 → 立即 1；小写 → 源 V2/V3/multihop）与 `_fetchLaunchPriceBnb` 全零 quote 永久缓存 `0x0`、`_send` 非 OPEN 时 fallback 请求被丢弃且 `rpcRequested` 不重试、`_processLog` 异常/decode 失败计数。

---

## 12. 停用模块耦合、外部依赖与注入点

### 12.1 gang 边界（不迁）

- `src/collectors/gang-ankr-ws-collector.js`（1684 行）按 Gate 0 裁定**不迁移**（CLAUDE「gang 平台已停止」；全自动子空间否证）。保留 JS 代码与常量（`GANG_TOTAL_SUPPLY=1e9`、`TOPIC0_MAP`、`V3_CREATED_TOPIC0` 等）。
- 与本次迁移的交界线：
  - `router-events.js` 为三 collector 共享——**迁 RE，gang 留 JS**（其 require 引用不受影响）。
  - `token-create-meta.js` 里 `platform==='gang'` 分支 lazy require gang 常量；Rust 侧 gang 路径不在 M4 范围（若 web/回测需读历史 gang 行，可保留常量占位，见 M2/M3 spec）。
  - FL 的 QuoteSet/quote 机制**不要**复制进 gang；gang 用「Created topics[3] 定终生 + wss_events token_create 48h 重建 + 未知 token 暂存队列」，与 flap 的 `TokenQuoteSet` 回放不同源，不在本 spec 实现范围。
  - **Rust 运行时边界（Lead Q15 裁定，写死）**：Rust `richer-collector` **不编译/不链接** `gang-ankr-ws-collector`；Rust collector 入口与 M5 引擎 `_wsPlatforms` 等价入口遇 `platform` 含 `'gang'`（含 `'gang'` 单平台或任何 platforms 列表含 gang）**显式 fail-fast 报错**（如 `CollectorError::UnsupportedPlatform("gang")`），**不实例化 gang collector、不静默 fallback 到 fourmeme/flap、不启动采集**；历史 gang 数据读取走其他通道（Web/回测，不在 M4 采集路径）。验收：§13.4 `collector::gang_config_fail_fast` + §13.5 + M5 `engine_wiring` 契约；`resolvePlatforms` 移植（richer-core）本身保留 `'gang'→['gang']` 语义供历史工具，但 collector 构造入口拒绝。
  - gang collector 仍保留 `PENDING_LOG_MAX_WAIT_MS=15000`（未随 LAT-4 改），FL/FM 为 300——说明 LAT-4 只改现役两平台。
- `token-create-backfill.js` 的 `normalize...`/`backfillMissedTokenCreates` 不按平台分支（platform 仅用于水位查询与日志）；Rust BF 纯逻辑支持 `fourmeme`/`flap`，传 `'gang'` 由 collector 入口 fail-fast 拦截（防回填 gang 行）。

### 12.2 外部行情（另档）

- `external-market-watcher.js` + `external-market/{ankr-ws-client,chain-configs,swap-decoder,pool-discovery}.js` 属 external-market spec（只订阅本实验持仓毕业票池 V2 Swap/Sync、回撤卖出）。采集侧仅通过 `onGraduation(info)` 提供 `dexPool` / `quoteToken` / `quote` 字段（§2.2），供引擎 `_armExternalMarketWatch`（ENG:6276-6281）。

### 12.3 停用服务隔离（QA B10 修正口径）

- **禁止的停用服务依赖**（collector 不得直接/间接 require）：叙事分析 `src/narrative/**`、Jev/`src/market-analysis/llm/**`、OPB `OnlineProfileBuilder`、legacy preBuy 链、**停用 GMGN 服务**（`GmgnRiskCheckService`、`GmgnPreBuyService`、`GmgnWalletStats`、`GmgnEntryCheck`、GMGN HTTP `GMGNTokenAPI`/`token-info` 等）。采集链纯事件→tick/事件持久化→FA/tokenPool/引擎回调。
- **现役白名单（必须保留并迁移，不得按「无 GMGN 引用」误删）**：`router-events.js` 的 `GMGN_ROUTER_ADDRESS`（`0x1de460…f4bc`）与 6 源订阅表/Swap/FeeCollected topic0、FM/FL/SR 的 `_handleRouterEvent`/`routerEventMap`/路由映射相关注释与字段（sender 零 RPC 回查正源，§8）；SR 的 `routerMapHits/LateHits/RetryHits` 等 stats。验收 grep 须配白名单：仅允许上述 router-events GMGN 聚合路由订阅与 `sender-resolver` 路由映射命名，不允许出现停用 GMGN 服务类/HTTP 调用。
- 采集器仅通过引擎回调间接进入：`_handleNewToken`（`_enrichCorpus` 等，引擎侧；停用叙事/关服务时不应影响采集）；`_handleGraduation`（FA.noteGraduation + 毕业卖/外盘）。Rust collector 应采用注入 trait/sink，不内置任何叙事/GMGN 服务逻辑。
- `latencyTrace` 是唯一跨到 trading-engine 的模块引用（`noteTick`）；Rust 可定义 `LatencySink` 默认 no-op（LAT 观测，不参与交易判定）。
- 默认关机制（gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck）在引擎层，不在 collector。

### 12.4 外部依赖与注入点（Rust 必须显式注入，便于零网络单测）

| 依赖 | JS 形态 | JS 调用点 | Rust 建议 trait / 注入 |
|---|---|---|---|
| WSS 传输 | `ws` WebSocket（open/message/error/close/send/ping/terminate/close/readyState） | FM `_connect`, FL `_connect` | `WsTransport`（事件流 + `send_json` + `ping` + close/abort）+ 可注入脚本化 transport（fixture 重放） |
| JSON-RPC over WSS & HTTP | ethers `JsonRpcProvider` / `Contract` / `AbiCoder` | `_rpcRequest`、SR providers、PCS/Helper 合约调用、getLogs/getBlock | `RpcClient`（method/params→JSON 响应；可注入 canned 响应）；`ProviderPool`（轮询索引 + per-call failover）；ABI decode 用 alloy/ethers-rs 等价（keccak topic0 必须与 `ethers.id` 逐位相同）；`formatEther→f64` 与 decimal 口径见 §2.5 |
| 时钟与定时器 | `Date.now()` + `setInterval/setTimeout/setImmediate` | 全部 | `Clock` trait（now_ms）+ 可注入 scheduler/暂停时钟（tokio time pause 或手动队列） |
| 数据库 | supabase-js `from().upsert/insert/select/eq/in/gt/order/limit` | FM/FL flush、watermark、WR、QuoteMap load、BF | `DbClient` trait（PostgREST 语义；`richer-supabase` 扩展 upsert/insert/select 构件）；service key |
| TokenPool | 实例方法 | `_handleTokenCreate`, `_emitTick` | `TokenPoolSink` trait（getToken/addToken/updatePrice） |
| FA | 实例方法 | `_handleTokenCreate`, `_feedFa`, `_feedWallet`, `_fetchLaunchPriceBnb` | `FactorSink` trait（register_token/process_tick/apply_wallet_tick/set_launch_price_bnb）——**trait 定义在 `richer-collector::sinks`，实现由 `richer-engine`/adapter（M5）提供**，避免 collector 反向依赖 `richer-fa`/`richer-engine`；M4 单测用 fake sink |
| launch-price 纯函数 | `src/market-analysis/launch-price.js`（FM 现役 require `p0BnbFromMaxRaising`；常量亦被 FA/回测引用） | FM `_fetchLaunchPriceBnb`（FM:26,953） | **复用 `richer-core::launch_price`**（已有 `p0_bnb_from_max_raising`、`FOURMEME_LAUNCH_PRICE_BNB`、`FLAP_LAUNCH_PRICE_BNB`）；collector 不复制公式，单测对拍 `launch-price.json` |
| BlockchainConfig / 默认 RPC | `src/utils/BlockchainConfig.js` `CHAIN_CONFIGS.bsc.network.rpcUrl`（`https://bsc-dataseed1.binance.org/`）、`fallbackRpcUrls` | FM `_fetchBnbUsd`/`_ensurePcsContracts`/回填、FL `_ensurePcsContracts`/回放/回填、SR `resolveAnkrHttpUrlFromEnv` 回退之外、BF/CLI | `ChainConfig` 纯数据常量（`richer-core` 或 collector config；含 bsc chainId=56、rpcUrl、fallback）；`EnvConfig` 注入 `ANKR_WS_URL/ANKR_API_KEY/SUPABASE_*`；测试全部注入，不读全局 |
| 引擎回调/钩子 | 构造 callbacks + 属性钩子 | FM/FL | 回调结构 + 可选 hook trait（on_tick_emitted/on_tick_buffered/on_tick_buffer_high_watermark） |
| LatencyTrace | 模块单例 `noteTick` | `_emitTick` | `LatencySink` trait 默认 no-op |
| 环境变量 | `process.env.ANKR_WS_URL/ANKR_API_KEY` | 端点/Ankr 推导 | `EnvConfig`（构造注入，不读全局） |
| Logger | 依赖 `this` 的 logger 方法 `(expId, tag, msg[, data])` | 全部 | `Logger` 接口（保留 tag 常量；Rust 无需 receiver 坑） |
| 排程/定时 | `Date.now/setInterval/setTimeout/setImmediate` | 全部 | `Clock` + `Scheduler`（可 `clock_advance`/`run_due_timers` 手动推进，fixture 用） |
| DB 客户端错误码 | supabase-js `{data,error:{code,message}}` | FM/FL flush/BF/FL DB load/WR | `DbClient::insert/upsert/select` 返回 `Result<Vec<Value>, DbError{code,message}>`；`23505` 与数据错误正则原样保留（见 §13.2） |

---

## 13. Rust 结构 / 切片 / fixture harness 与验收

### 13.1 归属边界、切片与模块布局（QA B9 落定）

**归属**：M4 `richer-collector` = 6 个 JS 源文件语义（FM/FL/SR/RE/WR/BF）+ 传输/时钟/DB/sink trait + `backfill_token_creates` CLI 薄壳 + 本域 fixture harness/recorder；**M5 `richer-engine`** = `FourMemeWssTradingEngine` 接线（`_createCollectors`/`stop` 顺序/`_checkWssDownGuard`/`_wsPlatforms` 显式 gang fail-fast/hooks 组装/`TxSeenSignal`/TPA 钩子/事件双投回调）；M4 只定义并测试接口与 fake host 组装（§1.4/§3.7 是 M5 契约）。

**切片与 M4 任务拆分**（依赖无环；`M4-T1` 可先于传输层）：

| 切片 | 目标内容 | 依赖 | M4 主任务 |
|---|---|---|---|
| `S1` 纯常量/纯函数 | RE 源表+decode；FM/FL `TOPIC0_MAP`（`ethers.id` 等值）；ABI decode/`formatEther` 口径；`isDustV2WbnbReserve`；BF `normalize/plan/resolveAnkrHttpFromEnv`；V2/V3/multihop 汇率纯数学（可注入 RPC 结果） | `richer-core`（`jsnum`/`launch_price`/`compare`） | `M4-T1` |
| `S2` 持久/队列纯状态 | `WssEventWriter` 重试队列/水位/stop；`tick_ring`；tickBuffer flush/upsert bisect/水位 | `S1`、`DbClient` trait | `M4-T2` |
| `S2S` `richer-supabase` 原语 | PostgREST insert/upsert/select 链/错误码保留（§13.2） | `richer-core` | `M4-T2S`（并行子任务，rust-dev） |
| `S3` SenderResolver | 六层链/缓存/块预取/形状退化/WSS breaker/`waitTokenIdle` | `S1`、`Clock`、`RpcClient`、`WsRpcFn` | `M4-T3` |
| `S4` FM/FL collector 状态机 | 构造/WS 消息分派/解码/quote 盘/QuoteSet 回放+盲期/tick pipeline 两阶段/行环接点/回填接线/LAT-2/3/4 | `S1`–`S3`、`WsTransport`、`Scheduler`、`FactorSink`/`TokenPoolSink`/hooks | `M4-T4` |
| `S5` fixture harness/recorder | JS fake WS/RPC/DB/clock 录制、Rust 回放 harness、compare 接入、大文件 182 | 全部 | `M4-T5` |
| `S6` CLI 薄壳 | `backfill_token_creates` 子命令（参数校验/--dry/写/回读，复用 BF） | `S1`、`S2S` | `M4-T6`（归属 `richer-collector` `bin/`；若 `richer-cli` 统一挂载则仅换入口，不改逻辑） |

**Cargo 依赖建议（`rust/crates/richer-collector/Cargo.toml`，现状仅 `richer-core/serde/serde_json`；新增需 PM/Lead 批 workspace 依赖）**：
- 普通依赖：`richer-core`（`jsnum`/`launch_price`/`Clock`/错误/JSON 对拍）、`richer-supabase`（PostgREST 原语）、`serde`/`serde_json`。
- 异步/传输（与 `external-market` 共用方案；若 M4 先用同步抽象 + 手动驱动可后置）：`tokio = { version="1", features=["rt","rt-multi-thread","macros","time","sync","signal"] }`、`async-trait = "0.1"`（或全 trait 返回 `Pin<Box<dyn Future>>` 避免依赖）；可选 `futures-util`。**不引入** `richer-fa`/`richer-engine` 为普通依赖（sink trait 在 collector，实现归上层 adapter/M5）；集成测试如需真 FA 放 `richer-cli/tests` 或独立测试 crate，避免环。
- 生产传输：`tokio-tungstenite`（WS）、`reqwest`（ANKR HTTP/dataseed JSON-RPC/PostgREST 若 `richer-supabase` 未含）；ABI 解码：`alloy-core`/自实现 keccak+ABI（必须与 `ethers.id`/`AbiCoder` 逐位一致，fixture 锁）。测试 dev-deps：仅 `serde_json`/`richer-core`。

**模块布局（`rust/crates/richer-collector/src/`）**：

```
lib.rs
config.rs           // 收集器配置归一/默认值；两层 flushInterval(500 default.json / 2000 代码回退)；BF 配置校验
types.rs            // TickRow, WssEventRow, Decoded*, GraduationInfo, QuoteSetInfo, TokenCreateInfo, error
clock.rs            // Clock + Scheduler trait；SystemClock/TestClock/ManualScheduler
topic0.rs           // 事件签名→topic0 编译期常量（等值 fixture 锁 ethers.id）
abi.rs              // decode 工具（address lower、formatEther→f64、hex parse、_isAddressShapedWord）
sinks.rs            // FactorSink/TokenPoolSink/LatencySink/EngineHooks/DbClient/RpcClient/WsTransport
fourmeme/           // collector.rs + ws.rs + decode.rs + quote.rs
flap/               // collector.rs + ws.rs + decode.rs + quote_set.rs + backfill.rs
tick_pipeline.rs    // _emitTick/_feedFa/_feedWallet/_pushTickRow、tickBuffer、watermark、upsert bisect
tick_ring.rs        // head300/tail3000/sweep/pullTokenTicks
quote_rate.rs       // TTL/SWR/负缓存/inflight + V2/V3/multihop（纯数学可单测）
router_events.rs    // 6 源双键表、extractRouterEventUsers（含 Err 语义）、订阅参数
sender_resolver.rs  // 六层链/缓存/块预取/形状退化熔断/WSS breaker/waitTokenIdle
wss_event_writer.rs // 重试队列/水位/stop/生命周期边界
token_create_backfill.rs // 配置/区间/水位/主流程
bin/backfill_token_creates.rs // S6 CLI 薄壳
```
- 必须**单一实现**共享管线（JS 两份复制是历史；Rust 用配置/泛型区分 FM/FL，逐位保持 §5.8 差异表）；若为对拍保留薄壳也共用 tick pipeline/ring/writer/sender。
- **并发/顺序默认处置（Q18，fixture 绑定）**：JS 对每条 log fire-and-forget 调 `_processLog`（await 盘型/汇率 RPC 挂起当前 log 不阻塞后续 log）；QuoteSet 回放重放为串行 `await`。Rust 默认采用 per-log 任务 + 共享 `quoteInflight`/`_tokenQuoteInflight` join，**输出序按 await 完成序（与 JS microtask 同构）**；fixture `collector_quote_slow_then_next_log` 必测「首笔 quote RPC 挂起 + 后续同 token log 到达」，若实测序与 JS 不同以 JS 实录为准校准实现，不得改业务语义（§14 Q18）。

### 13.2 `richer-supabase` 需补原语（`M4-T2S` 子任务与验收）

当前 skeleton 仅 `SupabaseConfig` / `Filter {Eq, In}` / `page_ranges` / `range_header` / `headers`。本 crate 需补：
1. `PostgrestClient`（`reqwest` 或可注入 `HttpTransport`）：service key 优先（`SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY`）；72s timeout（对齐 `dbManager.DEFAULT_TIMEOUT_MS=72000`）；表端点 `{url}/rest/v1/{table}`。
2. `insert(table, rows)`：`POST`，`Prefer: return=minimal` 或按 supabase-js 默认；单行/批量（WssEventWriter 单行 `[row]`；CLI 100 批；BF 不直接写）。
3. `upsert(table, rows, on_conflict, ignore_duplicates)`：`POST` + `Prefer: resolution=ignore-duplicates`（或 `merge-duplicates`）、`on_conflict=tx_hash,log_index`；用于 `wss_price_ticks`。
4. `select(table)` 链：`columns`、`eq`、`in`（批≤50 由调用方切）、`gt`、`order(col, asc/desc)`、`limit`；返回 `Result<Vec<Value>, DbError>`；`DbError { code: Option<String>, message: String }` **逐字保留**（`23505` 与数据错误正则 `/out of range|invalid input syntax|does not exist|bad value/i` 判定在 collector 侧）。
5. `DbClient` trait（collector 侧）暴露上述操作 + `WriteRecorder` 测试实现（记录 `(table, op, payload)`）；生产 adapter 调 `PostgrestClient`。
6. **验收子任务**：`richer-supabase` 自测仅纯逻辑/请求构造（headers/URL/query/filter/Prefer/body/错误解析）；collector 单测用 fake `DbClient` 零网络；`richer-collector` 对拍 `db_*` fixtures 仅走 fake，不触网。**错误码 `23505`/duplicate/数据错误/网络错误四分支**在 `tick_upsert_bisect` 单测各一例。

### 13.3 Fixture / harness 可执行契约（QA B8）

**约定**：小型 fixture 进 git（`rust/fixtures/collector/`）；大文件（真实 tick/事件流 >2MB）存 182 并登记 `docs/rust-migration/fixture-index.json` 的 `largeFixtures`（`{id, path182, sha256, bytes, baseline, recorder, note}`），**不进 git**；录制前硬断言 JS 目标文件在基线 commit `093732b3` 零差异、打印 Node 版本与 baseline；脱敏（不写 key、不写私有 RPC URL）。JSON 值规范：大整数（reserve/wei）用十进制字符串（避免 JSON number 丢精度，不用 `$jsBigInt`，`js-numeric` 不支持）；浮点用 JSON number，compare 容差 abs/rel ≤1e-9；对象键序无关；**缺失键 ≠ null**；错误期望用 `expect.errors`（不依赖 `$jsThrow`）。

**场景 JSON schema（v1）**：
```json
{
  "schemaVersion": 1,
  "id": "collector-router-events",
  "baseline": "093732b3",
  "module": "router_events",
  "clock": { "startMs": 1700000000000 },
  "ops": [
    { "t_ms": 0, "op": "call", "target": "extractRouterEventUsers", "args": [ { "address": "0x1de460f363af910f51726def188f9004276bf4bc", "topics": ["0x8619..."], "transactionHash": "0x..." } ] },
    { "t_ms": 0, "op": "new_collector", "platform": "fourmeme", "config": { "fourmemeWs": { "contracts": {} } } },
    { "t_ms": 0, "op": "start" },
    { "t_ms": 0, "op": "ws_open" },
    { "t_ms": 0, "op": "ws_frame", "raw": { "jsonrpc": "2.0", "id": 2, "result": "0xsub" } },
    { "t_ms": 0, "op": "ws_frame", "raw": { "jsonrpc": "2.0", "method": "eth_subscription", "params": { "subscription": "0xsub", "result": { "topics": ["0x..."], "data": "0x...", "blockNumber": "0x20", "logIndex": "0x0", "transactionHash": "0x..." } } } },
    { "t_ms": 10, "op": "rpc_canned", "match": { "method": "eth_getBlockByNumber", "params": ["0x20", false] }, "response": { "jsonrpc": "2.0", "id": 100, "result": { "timestamp": "0x65bd4b40" } } },
    { "t_ms": 10, "op": "timer_advance_ms", "ms": 300 },
    { "t_ms": 310, "op": "clock_advance_ms", "ms": 310 },
    { "t_ms": 310, "op": "snapshot" }
  ],
  "expect": {
    "projections": {
      "tickRows": [], "eventRows": [], "callbacks": [], "stats": {},
      "sentFrames": [], "pullTokenTicks": null, "ring": null,
      "quoteCache": null, "pendingLogs": [], "errors": [], "error": null
    },
    "pathDependent": [],
    "logContains": []
  }
}
```
**值规范化与错误编码（fixture/compare 共用）**：按 JS JSON 序列化口径投影——`undefined` 字段**省略**、`null` 显式保留；字符串保持 JS 输出大小写（地址/`quote_token`/`from`/路由映射 user 小写；`tx_hash`/`txHash` 原样；`block_time`/`received_at` 为 `toISOString()`）；直接调用返回 BigInt 时编码 `{"$bigint":"<十进制>"}`（collector 行值均为 Number，不写字符串）；`NaN/±Infinity` 编码 `{"$nonFinite":"NaN"|"Infinity"|"-Infinity"}`；浮点写 JSON number，compare abs/rel ≤1e-9。throw 期望写入 `expect.error`（单次）或 `expect.errors` 数组：`{"opIndex": <int>, "name": "TypeError", "messageContains": "..."}`（Rust 侧 Err 映射同名字段）；`expect.pathDependent` 列相对路径（如 `callbacks.applyWalletTick.args[0].tradesNetBuyRatioShortWin`）标逐臂实录；`stats` 按字段数值逐项对齐（含畸形 data 后各计数，不得只比总和）。

**ops 集合（harness 必实现）**：
- 生命周期：`new_collector(platform, config, callbacks_spec, sender_resolver_spec?)`、`start`、`stop`、`new_writer`、`new_sender_resolver`、`new_backfill`、`new_backfill_plan`。
- WS：`ws_open`、`ws_frame`（raw object/string）、`ws_close`、`ws_error`、`ws_connect_fail`、`ws_emit_message`（raw string）、`ws_snapshot_sent`。
- RPC/HTTP：`rpc_canned(match: {urlIndex?, method, params?, to?, data?}, response)`；`rpc_sequence`（按序匹配）；`rpc_fail`（网络错/超时）；`provider_failover`（指定端点索引响应）；`quote_rate_stub`（直接设 `_fetchQuoteRateFromRpc` 返回值，**在对应 op 前生效**，用于 Q19 预热前桩）。
- DB：`db_select_canned(table, filters, rows)`、`db_insert_result(table, {error})`、`db_upsert_result(table, {error})`、`db_fail_table`（全局失败开关）、`db_writes` projection。
- 时钟/定时器：`clock_advance_ms`（推进 `Date.now` 并触发到期 timers/microtasks）、`timer_advance_ms`（仅触发到期定时器，不改墙钟可分别测 TTL 与 timer）——简化约定：**统一 `clock_advance_ms` 同步推进时钟并运行到期定时器**；`flush_microtasks`（跑完 Promise 链）；`set_immediate_flush`。
- 调用/断言：`call(target, args)`（纯函数/实例方法）、`set_field`（打桩私有字段如 `_fetchQuoteRateFromRpc`、`_bnbUsd`、`_tm2Contract`）、`snapshot`（记录投影）、`expect_throw(op_index?, errorName, messageContains)`。
- 录制脚本：**`scripts/rust-parity/record-collector-fixtures.cjs`**（生成 oracle `jsExpected`）+ **`scripts/rust-parity/collector-fixture-harness.cjs`**（共用 runner/投影序列化/JS monkeypatch）；可复用 `scripts/rust-parity/core-fixture-codec.cjs` 的规范化。运行：`node scripts/rust-parity/record-collector-fixtures.cjs --id <id|all> [--update] [--assert-baseline 093732b3] [--print]`。
- **JS 侧 stub 方案（必须写进 harness，禁止真网络/真 DB）**：
  - `ws`：在 require 缓存/`Module._load` 替换为 `FakeWebSocket`（实现 `on/removeAllListeners/send/ping/terminate/close/readyState`；记录出站帧；按 op 注入 open/message/error/close）。
  - `ethers`：保留 `AbiCoder`/`id`/`formatEther` 真实现（合成日志/解码）；替换 `JsonRpcProvider`/`Contract` 为 `FakeProvider`/`FakeContract`（按 `(method, params/to, data)` 回放 canned 响应；`send('eth_getBlockByNumber')`/`getTransaction`/`getLogs`/`getBlockNumber`/`call`；支持多端点数组按索引 failover）；等价打桩 collector 私有 provider/contract 字段（`_pcsFactoryContract`、`_pcsV3FactoryContract`、`_helperContract`、`_tm2Contract`、`_pcsRouterContract`、`_routerContract`、`_makeProvider`、`_makeBackfillProvider`）。
  - `dbManager.getClient`：替换为 `FakeSupabaseClient`（`from(table).select/insert/upsert/eq/in/gt/order/limit` 链返回 `{data,error}`，记录写调用；`error.code/message` 可配）。
  - 时钟/定时器：`Date.now` 注入 `TestClock`；`setInterval/setTimeout/setImmediate` 注入手动队列（按 `t_ms` 触发；`unref` 兼容）；`_sleep` 由定时器队列驱动。
  - 观测：`latencyTrace.noteTick` spy；`_onTickEmitted`/`_onTickBuffered`/`_onTickBufferHighWatermark` 记录调用；FakeSink 记录 `processTick`/`applyWalletTick` 入参（含键集，用于 B2 差异）、`registerToken`、`setLaunchPriceBnb`、TokenPool 调用；logger 收集 `error/warn/info` 文本供 `logContains` 白名单断言。
  - 录制输出：脚本把 **expect 整个投影** 写入 fixture（`jsExpected` 可内嵌 `expect`，或 `expect` 即 JS 录制结果）；浮点原样 JSON；`NaN/Infinity` 用 `{"$nonFinite":"NaN"}` 编码（compare 端识别）；undefined 字段不输出（缺失≠null）。
- **Rust 侧 harness**：`rust/crates/richer-collector/tests/collector_fixture_replay.rs`（或 `parity::collector_replay_*`）读取同 schema、用 TestClock/ManualScheduler/FakeWs/FakeRpc/FakeDb/FakeSink 回放，输出 `{"id":..., "projections":{...}}`；未知 op → fail。
- **compare 对接命令**：`node scripts/rust-parity/compare.cjs --js <fixture.expect.json> --rust <rust.out.json> --abs-tol 1e-9 --rel-tol 1e-9 --json`；JS 侧把 `expect.projections` 抽为临时 JSON（`--emit-js-expect`）或直接比较同一结构；`pathDependent` 列出的键仅做「同 arm 实录一致」（Rust 期望 = JS 同 arm 录制值），不做跨 arm 等价断言；`jsOnly` 字段（如 gang 段、V8 特有）显式排除并登记说明。CI/182 零网络零 DB（`--unshare-net` 或 harness 拒绝真实 socket）。

**必录 fixture 文件表（`rust/fixtures/collector/`；小 JSON 进 git）**：

| 路径 | 覆盖 | 必含用例（来自 B1–B11 + QA 缺口） |
|---|---|---|
| `collector-router-events.json` | RE 纯函数 + 订阅参数 | 6 源×7 topic0 全表；Swap 双槽/ Fee 单槽；01a2 三事件；d36b/296b data words；5994 哨兵排除；短 data/缺 data；**畸形 `topics:[null]`(throw)/`[123]`(throw)/`[valid,null]`(null)/未知地址+`[null]`(null)/空数组**；首尾大小写；订阅对象逐字 |
| `collector-backfill-core.json` | BF 纯逻辑+主流程+CLI | `normalizeTokenCreateBackfillConfig` 全合法/全 throw 分支（对象/数组/类型/负/0）；`plan` 4 例 + 边界；`rangeOverride` 非法 throw；`resolveAnkrHttpFromEnv` 各 env；水位查询行（含 null block_time）；getLogs 分块/3 次失败 throw 全不写；getBlock 失败 throw/decode 失败计数/批内去重/DB 去重（不按 platform）/回调序/汇总字段；**CLI dry/写/回读/参数校验**（`collector-cli-backfill.json` 或同文件 `cli` 段，fake DB 记录 100 批 insert 与 50 批回读） |
| `collector-ring.json` | 行环（`_test_cheat_mem_pull_ticks` A1–A14 FM/FL） | 未满帽/3400 满帽 3300/3200 重叠/4000 head 保底/同引用/未知 token/清扫 59 vs 61min/尘 tick 进环/**乱序 push `(5,2,'z'),(5,1,'a'),(4,9,'b') → ['b','a','z']`**/stop 清环/TokenCreate 播种(小写)/重复 create 不重置/未播种 partial/复活 partial/清洗常量；gang 段标 `jsOnly` |
| `collector-watermark.json` | tickBuffer 水位 | threshold=5/reAlert=150ms 时序（fake clock：alerts 1→2→3、peak 5→26）；恢复恰一次；回调 throw；缺省 100000/600000；buffer 零丢行；**配置两层**：default.json=500 vs 对象/键缺失=2000、`alertThresholdRows=0` 等 `??`/`\|\|` 边界（并入 `collector-config.json`） |
| `collector-config.json` | 配置归一/默认 | 三平台 default.json 全键；代码回退值（`\|\|`/`??` 边界：0/缺键/类型）；FM/FL quoteRate 差异；senderResolve 全键；BF 配置；`flushIntervalMs` 500 vs 2000 各一例 |
| `collector-wss-event-writer.json` | WR | 队头坏行不堵（A）、flush 中 enqueue 不丢（B）、失败入队/恢复、水位节流/回落/再告、stop 残余 kind/幂等、**start 前 enqueue**（`_supabase=null`→TypeError→入队；start 后 flush）、**stop 后 enqueue**（仍写/入队）、`getStats` |
| `collector-quote-math.json` | 汇率纯数学 + 缓存 | V2 正常/无池/零储备/dust 边界 ±1wei/token0 双向/decimals 6/18；V3 全 fee 档/liq=0 过滤/最深池/token0 双向/sqrtP 边界；FM 多跳；FL `bnbUsd<=0` 早 null vs FM 继续多跳；TTL/SWR/staleMax/负缓存/inflight 保序/SWR 刷新失败；**WBNB 大小写：混合→1 不调源、小写→源 V2/V3/multihop**；**Q21 全零结构 `_tokenQuote` 永久缓存 `0x0` + 后续 `_getTokenQuote` 命中不建合约** |
| `collector-ws-transport.json` | WS 协议/重连/LAT-4 | subscription ack id1/2/3；id≥100 仲裁；`_rpcRequest` resolve/error/timeout/not_open/断连/stop reject；unknownTopic0（FM 计数/FL map）；块时间缓存 600 淘汰；pending 队列 2000 丢最老；**LAT-4 300ms 定时兜底、响应缺 timestamp/NaN、`_send` 非 OPEN 丢弃且 `rpcRequested` 不重试、head 回填**；router 订阅条件；attachWss；ping；heartbeat 30s；reconnect 退避 2→60 与重置、subId 清空、backfill 只跑一次；forceReconnect/ensureIntervals；stop 定时器清 |
| `collector-e2e-fourmeme.json` | FM 集成 | 5 事件合法 + 畸形 data（**逐事件 stats 计数/decodeFailed 与顺序**：TokenCreate 先计、Purchase/Sale decode 后计、LiquidityAdded decode 后计、TradeStop 先计）；BNB 盘/quote 盘换算与跳过、`_getTokenQuote` 归档块/重试/零结构失败、`_fetchLaunchPriceBnb` 成功/全零 cache、fees/funds 不进 FA、`_feedFa`/`_feedWallet` tick 键集（wallet 含 quote_token 14 键）、outlier 回写、dedupe 裁剪、TradeStop；`onBackfillTokenCreate` 只 enqueue 源码/行为断言 |
| `collector-e2e-flap.json` | FL 集成 | 5 事件合法+畸形 data（逐事件 stats）；QuoteSet 实时 apply/单调去重/零地址删除/预热+info 日志（两层分开）、盲期暂存白名单（T1–T9 全场景）、回放 DB 加载（混序/零址/非法行）、window 增量/全量、分块 2000+500ms、失败退避、stop 丢弃；非 BNB 换算/跳过/毕业 fundsBnb null/fundsQuote；`_feedWallet` 13 键无 quote_token |
| `collector-sender-resolver.json` | SR 全链 | A1–A27 行为断言（FM/FL 部分；**`C8[gang]` 与 gang 段 `jsOnly`**）：六层每层、路径计数不变量 A20、块形状退化 failover/负缓存/熔断、lag/null/网络错、WSS 单笔 join/溢出/熔断/复查、txFrom/kind/router map 裁剪与 **mixed-case miss**、backlog overflow/stop、`waitTokenIdle` deadline/waiter/stop、callTimeoutMs；`_rpcRequest` 三 collector FM/FL；源码锁改为行为断言 |
| `collector-quote-slow-then-next-log.json` | Q18 并发/顺序 | 同 token 首笔 quote RPC 挂起期间第二笔 log 到达：记录 `tickRows` 输出序与 stats（JS 实录为 oracle）；含 FM/FL |
| `collector-engine-hooks-fake.json` | M4 接口契约（非引擎） | FakeHost 组装：callbacks 双投/fake writer/hooks `_onTickEmitted`→`_onTickBuffered`→`_onTickBufferHighWatermark` 顺序与参数；`stop` 调用顺序（在 fake host 层模拟 eventWriter→resolver→collectors 调用结果）；`tickRow.experiment_id` 恒 null；**显式断言 collector 无 `set_experiment_id` 调用** |
| `fa-two-phase-reorder.json`（**跨 crate，与 M1-T4b 共享**；所有权 M1-T4b） | 两阶段差异 | 按 T4b §2.5 三类：**分别录三种 arm**（价格段全跑完再 apply / 每 tick 交替 apply / 乱序 apply）；(a) 精确 (b) 容差 (c) 逐臂 JS 实录且标 `pathDependent:true`；必含 `tradesNetBuy*`（netBuyWinTrades=2 实测 -300/0.5 vs 100/1.5）、quietExit 五键（直推 1/1/80/0.1/0.1 vs defer-all 0/0/null/0/0）、deferred emit 旧 timestamp、无坐标 anchorTick、64 块边界、priceBack 外部锚；**禁止全键直推≡乱序断言** |
| 大文件（182） | 真实形状锚 | `large/collector-fm-real-ws-YYYYMMDD.jsonl`（真实脱敏 ANKR 帧/日志子集）与 `collector-fl-real-quote-replay.jsonl`；放 182 `~/rust-fixtures-large/collector/`，登记 `fixture-index.json` `largeFixtures` + sha256；仅作形状回归，不作逐字节 oracle（真实时间/网络） |

**边界用例清单（并入上表，QA B8 必含）**：事件 stats 顺序与畸形 data（B3）；FM/FL `_feedWallet` 键集（B2）；fa 两阶段 (c) 类逐臂（B4）；WBNB 大小写与 Q21 全零 quote 永久缓存；`bnbUsd=0` FM vs FL；router 畸形 topics（B11）；LAT-4 响应缺 timestamp/NaN/非 OPEN/队列超 2000/head 回填；WR start 前/stop 后 enqueue、stop 残余、flush 中 enqueue；backfill 全 throw 分支/rangeOverride 非法/getLogs 3 败/getBlock 败/DB 错/decode 败/CLI；配置 500/2000 与 `??`/`||` 边界。

### 13.4 建议 Rust 单测名与 JS 锚映射（QA B6/B8 修订）

| Rust 测试（建议） | 覆盖 JS 锚 / 说明 |
|---|---|
| `collector::config_normalize_and_defaults` | default.json 与代码回退两层（500/2000、`\|\|`/`??` 边界）；FM/FL/senderResolve/BF |
| `collector::fm_decode_events` / `collector::flap_decode_events` | FM/FL 全 10 事件 + topic0 常量 + 字段映射 + **畸形 data stats 顺序（B3）** |
| `collector::ws_subscriptions_and_dispatch` | `_test_sender_resolver` B12（FM/FL；gang 段 `jsOnly`）、`_test_embedded_collector_architecture` A/B |
| `collector::pending_log_fallback_lat4` | LAT-4（JS 无单测，新增）：300ms timer、NaN/缺 timestamp、非 OPEN 丢弃、cap 2000、head 回填 |
| `collector::tick_pipeline_two_phase_order` | `_test_sender_resolver` B5–B10（FM/FL，B8 无 offers/funds）+ **`_test_fa_deferred_wallet_feeding`（49/0）** + `_test_tx_seen_receipt`（`_onTickEmitted` 契约）；两阶段差异按 T4b §2.5 类表 |
| `collector::tick_buffer_watermark_no_drop` | `_test_tick_buffer_watermark` 73 断言 |
| `collector::tick_ring_pull_semantics` | **`_test_cheat_mem_pull_ticks` A1–A14**（FM/FL；gang `jsOnly`；A9 乱序 oracle=`['b','a','z']`）+ 探针（3500 行/partial） |
| `collector::fm_quote_conversion_sources_and_retry` | `_test_fourmeme_quote_conversion` 全断言 + WBNB 大小写 + Q21 零结构缓存 |
| `collector::flap_quote_set_replay_and_blind_whitelist` | `_test_watcher_quote_conversion` T1–T16 + `_test_flap_session_created_backfill_bypass` T1–T9（夹具桩前移后 34/0；不改 LAT-3 预热语义） |
| `collector::flap_quote_rate_ttl_swr_inflight` | T1/T3/T4/T5/T6/T7/T16 + `bnbUsd=0` FM/FL 差异 |
| `collector::tick_upsert_bisect_and_flush` | `_test_embedded_collector_architecture` B4 + watermark；23505/duplicate/数据错误二分/网络错 unshift/永不丢行 |
| `collector::gang_config_fail_fast` | Q15：`platform` 含 gang 显式 Err；不构造 gang collector、不 fallback fourmeme/flap |
| `collector::engine_host_contract_fake` | fake host 验证 M4 接口契约（hooks 顺序/stop 回调/实验级浅合并/不调 setExperimentId）；**不实现 M5 引擎** |
| `sender_resolver::full_chain_matrix` | `_test_sender_resolver` A1–A27 的 FM/FL 行为断言（A20 不变量；**`C8[gang]` 段 jsOnly**） |
| `sender_resolver::block_shape_degrade_breaker` | A15–A17 |
| `sender_resolver::wss_channel_join_breaker_overflow` | A21–A27 |
| `sender_resolver::wait_token_idle_event_driven` | `_test_wait_token_idle_event` 14 条 |
| `router_events::decode_table_and_shape_gate` | B11.1–B11.9 |
| `router_events::malformed_topics` | B11：`topics:[null]/[123]` → Err（TypeError 等价）、`[valid,null]`/未知地址 `[null]` → null |
| `wss_event_writer::retry_queue_watermark_stop` | `_test_wss_event_writer_retry` 27 |
| `wss_event_writer::lifecycle_boundary` | start 前/stop 后 enqueue（Q7） |
| `token_create_backfill::normalize_plan_flow` | `_test_token_create_backfill` A–I（49） |
| `token_create_backfill::cli_contract` | CLI `--from/--to/--platforms/--dry`、校验、100 批 insert、50 批回读（fake DB） |
| `parity::collector_replay_*` | §13.3 全部 fixture 回放 + compare |

> 说明：JS 源码锁（grep 断言）在 Rust 侧改为行为测试/fixture 断言；JS 侧源码锁继续保留作 JS 回归。`_test_sender_resolver`/`_test_cheat_mem_pull_ticks` 的 gang 段与 gang collector 测试（`_test_gang_collector_decode`）标 `jsOnly`，不移植。

### 13.5 验收清单（QA B7/B8/B9/B10 修订）

- [ ] `cargo test --manifest-path rust/Cargo.toml -p richer-collector --workspace` 全绿（含 §13.4 单测 + §13.3 fixture replay）；`richer-supabase` 子任务单测全绿。
- [ ] 对拍：`node scripts/rust-parity/compare.cjs --js ... --rust ... --abs-tol 1e-9 --rel-tol 1e-9 --json` 全部 fixture 0 diff（非浮点逐位；浮点 ≤1e-9；缺失≠null；`pathDependent` 键按同 arm 实录）；`npm` 无需启动 web/DB。
- [ ] 事件解码：10 topic0 与 `ethers.id` 逐字节一致；字段类型/大小写/顺序一致；**畸形 data 逐事件 stats 计数顺序（B3）**；unknownTopic0 计数与 FL map 一致；router 畸形 topics 精确 throw/null（B11）与 collector `decodeFailed++`。
- [ ] **直连 7 红线（与 §1.5 编号一一对应）**：① `wss_price_ticks.experiment_id` 恒 NULL + 引擎/collector 无 `setExperimentId` 调用（fake host 断言）；② tvl/AVE 不注入、`_feedFa` 不含 offers/funds_bnb；③ `price_outlier` 行入 buffer 前回写 + `upsert(onConflict:tx_hash,log_index, ignoreDuplicates:true)`；④ 实验级 per-platform 浅合并覆盖（`minTickBnb=0.777`）；⑤ wss-down guard 用 `getLastMessageAt`（M5 契约断言 + M4 `getLastMessageAt` 接口单测）；⑥ FL QuoteSet 持久化 + 启停回放 + `(block,logIndex)` 单调去重；⑦ 全链 DB 访问走 service key（`richer-supabase` header 单测 + fake `DbClient` 无 anon）。
- [ ] 生命周期/停止顺序（**M5 契约**）：eventWriter → senderResolver → collectors → external；M4 侧提供 fake host 断言 `stop` 接口调用可完成回推行进 buffer；FL stop 顺序 flush→丢弃未 settled pending→ring.clear；FM flush→ring.clear。
- [ ] 两阶段喂食：EOA 同 tick 两段；合约回推；`applyWalletTick` 无 state fail-loud；`price_outlier` 回写；**`_feedFa` 两平台带 quote_token，FM `_feedWallet` 带（14 键）/FL 不带（13 键）**；**FA 键按 M1-T4b §2.5 三类对拍（a 精确 / b 容差 / c 逐臂实录且 `pathDependent:true`，不得全键乱序等价）**；deferred emit 用旧 `tick.timestamp`。
- [ ] FA 契约：`_eprTickKey` 三支（collector 行 `t|tx|li`）；`noteGraduation` 只置 graduated + flap/fundsBnb>0 学习 `_gradFundsThresholds`，**不动 poolInflowBnb**；`registerToken`/`setLaunchPriceBnb`/`state.quoteToken` write-once。
- [ ] SenderResolver：6 层正反例 + 路径不变量 + WSS 熔断/块形状熔断/负缓存/stop 竞态 + `waitTokenIdle` 帽与唤醒；Q4/Q5/Q12/Q14 逐字 quirk 的 fixture 锁定。
- [ ] TokenCreate 回填 + CLI：跳过次序/rangeOverride/截断/全成全写/去重不按 platform/只 enqueue/CLI 直接 insert 默认；非法配置全 throw。
- [ ] 配置两层：default.json 500 生效；对象/键缺失回退 2000；各 `??`/`||` 边界单测；Q6。
- [ ] **停用服务隔离（B10 口径）**：无叙事/Jev/OPB/legacy preBuy/停用 GMGN 服务（GmgnRiskCheckService/GmgnPreBuy/GmgnWalletStats/GmgnEntryCheck/GMGN HTTP API）依赖；**白名单允许并必须保留 `router-events.js` 的 `GMGN_ROUTER_ADDRESS` 与 6 源聚合路由订阅**；Rust 不编译/不链接 gang collector，`platform` 含 gang 显式 fail-fast（不 fallback）且 `resolvePlatforms('gang')` 只留历史工具层；external 仅 info 字段交界。
- [ ] WR 生命周期边界：start 前 enqueue（入队待 start 后 flush）/stop 后 enqueue（仍写/入队）按 JS 观测语义 fixture 锁定；pending-log 300ms 无重试（NaN/缺 timestamp/非 OPEN 丢弃）fixture 锁定。
- [ ] 基线红登记：`_test_sender_resolver`（256/0 warn）、`_test_flap_session_created_backfill_bypass`（34/0 桩前移）、`_test_cheat_mem_pull_ticks`（133/0 warn）均记为环境/夹具问题，**不放宽产品语义（LAT-3/4 预热/兜底必迁）**；QA 报告显式标注，不误判实现差异。
- [ ] **覆盖矩阵**：`pointtype-arm-matrix.json` 无 collector 条目已确认；本模块不持有 active:false pointType/arm；跨域 `collector→FA` 全键覆盖按 §13.6 由 M2/M3 replay 驱动（29 pointType / 119 臂逐臂临时激活）。
- [ ] **新增覆盖 JS 缺口**：LAT-4 pending fallback、`_onBlockTimeResponse` NaN/缺 timestamp、WR 生命周期、router 畸形 topics、WBNB/Q21、Q18 慢 quote 并发、配置边界、B3 畸形 data stats。

### 13.6 跨 crate 端到端对拍与验收归属

- `pointtype-arm-matrix.json` 无 collector 条目；但采集产出是全部 29 pointType/119 臂/490 因子键的输入。跨 crate 验收分两层：
  1. **M4 域内**：§13.3 fixture 锁 tickRow/wss_events/ring/回调/stats 与两阶段喂食入参形状（含 FM/FL `_feedWallet` 差异）——由 `richer-collector` 验收。
  2. **M1-T4b / M2 / M3 共享**：`collector→FA` 全键 replay 使用 §13.3 `fa-two-phase-reorder.json` 与 T4b §8.2 `defer-order-001` 同一 harness/类表；期望裁决权归 **M1-T4b §2.5**（(a) 精确、(b) 容差、(c) 逐臂 JS 实录并标 `pathDependent:true`）；M2 回测/M3 门层在各自 fixture 中复用本 spec 的录制事件流与 tick 行；**M4 不单独交付引擎 wiring 集成测试**（归 M5，M4 仅交付 `collector::engine_host_contract_fake`）。
- 验收命令（归属）：M4 = `cargo test -p richer-collector` + §13.3 fixture compare；M5 = `richer-engine` `engine_wiring` 测试（含 stop 顺序/guard/gang fail-fast 组装）；跨域 = M2/M3 各自对拍批（含 collector replay 输入）。

---

## 14. OPEN-QUESTION（状态与 Lead 裁定 / 默认处置；QA B7 闭合）

> 状态语义：**已裁定** = Lead 已拍板，实现与 fixture 必须执行；**默认逐字复刻** = 未另行裁定前 Rust 与 JS 现状逐位一致，任何行为修正必须登记 `divergence.json`（`DIV-M4-*`）+ Lead 签字；**已确认** = 无需改；**待确认（数据依赖）** = 仅先做只读小查询，不改语义。
> 本版需新增 divergence 条目：**无**（Q3 按 accepted-replicate 与 JS 一致；其余全部默认逐字复刻/已确认）。

| # | 主题 | 状态 | 裁定 / 默认处置 |
|---|---|---|---|
| Q1 | 基线红 `_test_sender_resolver` + contracts 缺失处理 | **已裁定（Lead）** | 基线红=测试环境/夹具问题；**不得以红放宽/擅改产品语义**。Rust 默认保持 JS 运行期语义（构造不因 contracts 缺失抛错；运行到 trade/quote 才失败）；若加构造校验须登记 divergence + Lead 裁定。JS 基线锚统一 `--unhandled-rejections=warn` 或修夹具（QA 报告标注）。 |
| Q2 | 基线红 `_test_flap_session_created_backfill_bypass` T3 | **已裁定（Lead）** | 同为夹具问题；**LAT-3 预热与 LAT-4 兜底产品语义正确、必须迁移**；允许同步修 JS 测试夹具（QuoteSet 前注入桩/可注入 provider），不改预热语义；桩前移后 34/0。 |
| Q3 | FM `quote === WBNB_BSC` 大小写死分支（FM:1512） | **已裁定（Lead）：accepted-replicate** | 逐字复刻大小写敏感比较（不归一；混合大小写 quote → 立即返回 1 不调源；小写 → 走 V2/V3/multihop）。Rust 与 JS 一致，**无需新增 divergence**；若未来修复修正分支行为，另立 divergence + Lead 裁定。fixture `collector-quote-math` 锁定两路。 |
| Q4 | SR 路由映射键大小写（写 lower / 查 raw） | **默认逐字复刻（未裁定）** | `setRouterEventUser` 存 lower、`_processItem` 三处查 raw `item.txHash`；fixture 锁 mixed-case miss（块预取兜底但不零 RPC）；归一化须 divergence + Lead 签字。 |
| Q5 | `_processedTickKeys` 键未 lower | **默认逐字复刻（未裁定）** | 保留 `${transactionHash}-${logIndex}` 原样大小写；fixture 锁 mixed-case 双计；归一须 divergence + Lead 签字。 |
| Q6 | `flushIntervalMs` 500 vs 2000 | **已裁定（Lead）** | 两层缺一不可：读取配置对象时 default.json=`500` 生效；对象/键缺失走 JS `\|\| 2000` 回退；各配单测（§13.4 `config_normalize_and_defaults`）。 |
| Q7 | WssEventWriter start 前/stop 后 enqueue | **已裁定（Lead）** | 按 JS 观测语义复刻并标未定义生命周期边界：start 前 `_supabase=null` → `_write` TypeError 被 catch → 入队待 start 后 flush；stop 后仍尝试写/入队不拦截；fixture `wr-start-before-enqueue`/`wr-stop-after-enqueue` 锁定。 |
| Q8 | pending fallback `rpcRequested` 无重试 | **已裁定（Lead）** | 照 JS 逐字：`rpcRequested` 在 `_send` 前即置 true、只置一次无重试；响应缺 timestamp/NaN 返回但 item 留 pending 且不再 RPC；WS 非 OPEN 时 `_send` 丢弃也不重试（仅后续 head 回填）；fixture 覆盖 NaN/缺 timestamp/非 OPEN。 |
| Q9 | FL `_loadQuoteMapFromDb` 无界加载 | **默认逐字（未裁定）** | 语义逐字（全表分页 1000、无上限/时间窗、水位=最大 applied 块）；允许实现侧流式/分页并发优化但**结果必须等价**、不得改窗口/过滤语义；fixture 用缩小集；大表性能 182 实测另议不改行为。**M5 B1 实现（2026-12-25）**：Rust 生产走 16 路后台 id 分片 keyset 流式 + 每 token 终态 HashMap + pump 有界非阻塞 drain（见 §5.6 注记与 `m5-quote-map-startup-fix-report.md`），182 实测 3,829,980 行加载 ~2.3–2.9min 非阻塞、RSS 峰值采样 ~0.88GB、零强制重连/零启动窗漏收；legacy 同步路径保留给 fixture/普通 DB（结果逐位一致）。 |
| Q10 | 水位按 `block_time` 排序 null 风险 | **默认逐字 + 待确认（数据依赖）** | 先 182 **只读小查询**确认 `wss_events token_create` 是否含 `block_time IS NULL`（不得本地重查询）；确认前保持 `order('block_time', desc).limit(1)` 原语义；若需改按 `payload.blockNumber`/加 `NOT NULL` = 行为变更，须 divergence + Lead 裁定。 |
| Q11 | stats / 日志文案对拍范围 | **默认处置（已定）** | stats 全数值字段、回调序列、tick 行纳入 compare；日志文案不逐字纳入，仅白名单留痕字符串（`[TickBuffer高水位]`、`停机残余`、`重试队列高水位`、`TokenCreate 启动回填完成`、`回放缺口暂存…` 等）用 `logContains` 断言。 |
| Q12 | SR seq 裁剪不对称（`pendingFor` 可负 / `waitTokenIdle` 早真） | **默认逐字复刻 + 风险留档（未裁定）** | 保留独立裁剪与潜在提前放行风险；涉及 cheat settle 正确性，若修正须 divergence + Lead 签字；fixture 覆盖裁剪后行为。 |
| Q13 | FL 裸调 `_processLog` 异常路径 | **默认处置（已定）** | Rust 统一 Result 传播（不复制 Node unhandled rejection；JS 缺陷非产品语义），登记说明即可；`_processLog` 内部全 catch 的正常路径逐位一致。 |
| Q14 | 环 partial 不升级（迟到 create） | **默认逐字复刻（未裁定）** | `_handleTokenCreate` 仅 `!has` 播种 partial:false；trade 先到懒建 partial:true 后不升级；涉及 D4 拒买，升格须 Lead 签字；fixture 锁定。 |
| Q15 | gang 运行时配置行为 | **已裁定（Lead）** | **显式 fail-fast**：Rust collector 入口与 M5 引擎平台解析遇 `platform` 含 `'gang'` 报错，**不实例化 gang collector、不 fallback 到 fourmeme/flap、不启动采集**；`richer-collector` 不编译/链接 gang 模块；历史数据读取走其他通道；验收 `collector::gang_config_fail_fast` + §13.5。 |
| Q16 | FM/FL `_getQuoteConversion` await 统计差异 | **已确认（保留）** | 照抄两套 stats：FM `_awaitQuoteWithStats` 只用于 `_getTokenQuote`（`tokenQuoteAwait*`）；FL `quoteConversionAwait*` 用于换算；字段名/计数点逐位一致。 |
| Q17 | 四层数值精度 | **已确认（保留）** | 用 f64 同序运算（BigInt 先乘再转 f64、`Number(formatEther)` 同序）；compare 容差 abs/rel ≤1e-9；§13.3 fuzz 纳入超 2^53 储备样本；验收命令见 §13.5。 |
| Q18 | 并发/顺序执行器 | **默认处置（fixture 绑定）** | 默认 per-log 异步任务 + 共享 inflight join，输出序按 await 完成序（同构 JS microtask）；FL QuoteSet 重放串行 await；fixture `collector_quote_slow_then_next_log`（首笔 quote RPC 挂起 + 后续同 token log）JS 实录为 oracle，偏序以实录校准不改业务语义。 |
| Q19 | 负缓存 × 预热交互 | **已确认（保留）** | 复刻预热失败 60s 负缓存、FL 后续 tick 在 negTtl 内跳过；fixture 必须在预热前注入桩（`quote_rate_stub` 先于 QuoteSet op）；基线红 2 按 Q2 处理。 |
| Q20 | 测试矩阵归属 | **已定（本 spec §0.2 重算）** | 已修正计数：matrix `suggestedCrate='richer-collector'` 14=本域 7+他域 7；本域分错 3（`tick_buffer_watermark`/`wait_token_idle_event`/`backtest_quote_token_passthrough`）建议改 `richer-collector`；`cheat_mem_pull_ticks` 行环段、`fa_deferred_wallet_feeding`、`tx_seen_receipt` 列为跨域锚；矩阵文件修改交 PM 批量同步，不改语义。 |
| Q21 | `_fetchLaunchPriceBnb` 竞态写 `0x0` 永久缓存 | **已裁定（Lead）：逐字复刻 + 安全警告** | 按 JS 现状逐字复刻 `if (!_tokenQuote.has(tk)) _tokenQuote.set(tk, quote)`（含 `_tm2Contract._tokenInfos` 全零结构 `quote=0x0` 被永久缓存、后续 `_getTokenQuote` 直接命中缓存不建合约）；**安全警告/建议（不改行为）**：此为已知竞态面，生产若出现 BNB 盘误判可评估「缓存前校验 tokenManager 非零/走归档块」修复，但必须另立 divergence + Lead 裁定；fixture `collector-quote-math` 锁定全零结构场景。 |
| Q22 | FL QuoteSet 回放 `blockTimeMs` | **已确认（无需改）** | 实时路径 `blockTimeMs=blockTimeSec*1000`；回放路径 `_applyQuoteSetLogs` 不产 blockTimeMs 不落库；`_loadQuoteMapFromDb` payload 的 blockTimeMs 仅审计；保持。 |
| Q23 | CLI 直接 insert vs 走 WR | **默认逐字（未裁定）** | 默认逐字直接 `supabase.from('wss_events').insert(batch)`（100 批）不走 WR；`wss_events` 无唯一约束、重复容忍（读方取最早/幂等）；若改走 WR 或加去重须另立设计 + divergence/Lead 裁定。 |

---

> 附：本 spec 所有行号基于基线 `093732b3`（`src/collectors`/`src/services/FourMemeFactorAggregator.js`/`src/trading-engine/implementations/FourMemeWssTradingEngine.js`/`config/default.json`/`scripts/backfill-token-creates.cjs` 零差异）；Node 探针与测试在本机 Node v23.4.0 复测（§11.1/§11.2）。

---

## 15. 附录：M4 生产 adapter 落地现状（2026-12-25，分支 `feat/m4-prod-adapters` 已合入 `cac308afb`；QA M4 阻断修复见 §15.4 `fix/m4-prod-adapters-b1b5` @ `db78850f6`）

> 仅记当前落地状态/安全措施/未闭合缺口与 divergence 候选；不修改 `divergence.json`，不改变本 spec 主体语义与 fixture 契约。

### 15.1 已落地（零新 cargo 依赖；沿用 O-15 允许的 adapter-only 边界）
- **共享安全 HTTP 传输**：`rust/crates/richer-supabase/src/curl_transport.rs`（`SafeCurlTransport`/`RawHttpTransport`/`RawHttpResponse`/`build_curl_config`/`build_curl_args`/`write_curl_config_file`/`check_curl_available`）；`richer-engine::abstract::live::adapters::prod::curl_http` 改为 re-export（DIV-M6-008 安全先例下沉，collector 不反向依赖 engine）。URL/header/API key 只写 `0600` `curl -K` 临时文件（create_new + Drop 删除），不进 argv；body 走 stdin；exit 28→超时文案；无 shell 插值。
- **JSON-RPC HTTP adapter**：`rust/crates/richer-collector/src/rpc.rs`
  - `JsonRpcTransport`（可注入）→ `HttpJsonRpcTransport<T: RawHttpTransport>`（默认 `SafeCurlTransport`）→ `RpcClient`（JSON-RPC 2.0 编解码、HTTP 非 2xx/JSON-RPC error/超时 fail-loud、错误不泄露 URL）。
  - `HttpRpcProvider` 实现 `sender_resolver::SrProvider`；`http_provider_factory()` 为 SenderResolver 每个 RPC URL 注入安全 curl provider（`eth_getTransactionByHash` / `eth_getBlockByNumber` 等原样经 `RpcClient::call`，保留 resolver core 的裸 verbose block 形状校验/failover/熔断/0x 解析）。
  - `CurlRpc` 实现 `sinks::ChainRpc` **与** 外盘 `EvmRpc`：ether 兼容 ABI calldata/result 编解码（`getTokenInfo`/`_tokenInfos`/`getPair`/`getReserves`/`token0`/`getPool`/`liquidity`/`slot0`/`decimals`/`getAmountsOut`/`balanceOf`/`symbol`/`slot0`/`observations`）；`eth_getLogs` 编码（`address` 数组经 `get_logs`、单地址经 `get_logs_single`、`fromBlock`/`toBlock` 0x hex、`topics:[topic0]`，0x 块号/timestamp 解析）。
  - **ANKR HTTP 路由**：`collector_rpc_from_env` 主 quote/PCS 读走 dataseed（对齐 JS `_pcsProvider`），`helper getTokenInfo` 与回填 `eth_getLogs`/`eth_getBlockByNumber` 走 ANKR HTTP（`ANKR_WS_URL` 尾 key/`ANKR_API_KEY`）；**TokenCreate 回填与 Flap QuoteSet 回填使用两个独立 provider/URL**（`collector_rpc_for_platform` 分别按 JS `_resolveTokenCreateBackfillRpcUrl` 与 `_resolveBackfillRpcUrl` 解析：`tokenCreateBackfill.rpcUrl` / `quoteRate.backfillRpcUrl`，互不覆盖；缺省均为 ANKR HTTP → dataseed，`backfillRpcUrl:'ankrFromEnv'` 同款，显式 `null` 回退主 RPC；详见 §15.4）。原 `backfill-token-creates` 二进制与 `token_create_backfill` 纯逻辑直接复用该 `ChainRpc`（chunk/maxBlocks/overlap/3 次重试/全成全写/错误 fail-loud 不变）。
- **WebSocket 协议层**：`rust/crates/richer-collector/src/ws_protocol.rs` 纯 Rust RFC 6455：HTTP Upgrade 请求构造/响应校验、SHA-1 + base64 `Sec-WebSocket-Accept`、客户端掩码帧编码、服务端帧解析（7/16/64 位长度、分片重组、控制帧限制、ping/pong/close、UTF-8 校验、消息上限 16MiB 防 DoS）、`/dev/urandom` 密钥/掩码 fail-closed。
- **生产 WSS 传输**：`rust/crates/richer-collector/src/ws_transport.rs` `ThreadedWsTransport` 实现 `sinks::WsTransport`（新增默认方法 `poll_event` 与 `sinks::WsEvent`，core 仅增量新增 `Collector::pump_ws` 分发 open/text/close/error，不改既有语义）：
  - `ws://` 直连 `TcpStream`（loopback/测试）；`wss://` 通过系统 `openssl s_client` 子进程 TLS。
  - **API key 不进 argv**：openssl argv 仅 `s_client -quiet -connect host:port -servername host -verify 5 -verify_return_error -verify_hostname host [-CAfile ...]`（纯 host/port/SNI，可加测试/私 CA 文件）；完整握手请求含 `/ws/<key>` 路径经 **stdin**（TLS）或 TCP 字节流发送；传输层不记录 URL，错误文案不含 path/key。
  - 帧泵：掩码发送、自动 ping→pong、分片文本组装、close 回显与 code/reason 事件、connect 超时 watchdog（15s 默认，TLS 管道无 read timeout 时由 watchdog kill 子进程）、连接断开 emit Error+Close 由 collector core 原有重连退避重连；`close/terminate/Drop` 均 kill+wait 子进程/shutdown socket，无孤儿/僵尸进程；无 shell。
  - 启动预检 `check_openssl_available()`：验证 `openssl version` 且 `s_client -help` 含 `-verify_hostname`/`-verify_return_error`（要求 OpenSSL 1.1.1+/3.x，失败显式报错）。
  - 订阅仍由 collector core 发出（`newHeads` + `logs` 地址与 FM/FL topic0 白名单 + router 订阅），解码/两阶段 FA/SenderResolver/WssEventWriter 链路未改。
- **生产 host 装配**：`rust/crates/richer-collector/src/collector_host.rs` `CollectorRuntime`（`RuntimeDeps` 可注入各 sink/transport）按平台构造 collector、共享 `SenderResolver`/`WssEventWriter`/`SharedDbClient`；`start/pump/stop/force_reconnect_all`；`pump` 顺序=transport 事件→collector 定时器→resolver 定时器+跨 collector 路由→eventWriter 重试；`stop` 保持红线顺序 eventWriter→resolver→collectors；`production_ws_factory`/`production_rpc_factory`/`production_db_factory_from_env` 提供默认生产实现。
- **M5 侧**：`richer-engine::abstract::live::adapters::prod` 重新导出 `ProdCollectorRuntime`/`ProdCollectorRuntimeDeps`/`ProdSharedDbClient`/`ProdEventWriterHandle`，新增 `check_production_network_prereqs()`（curl + openssl 预检，不回显 URL/key）；`richer-cli` `ProductionPortsFactory` 非 dry-run 仍 fail-loud，但错误改为 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`（明确剩余缺口：`AbstractEngine` 持有 FA/TokenPool/Callbacks 且 `Collector` trait 无宿主 pump 出口，引擎侧未接线）；`UnavailableExternalMarketFactory` 仍返回 `WSS_TRANSPORT_UNAVAILABLE` 但文案更新为引擎外盘事件泵缺口。

### 15.2 测试（零真实外网 / 真实 key）
- `rust/crates/richer-collector/tests/prod_adapters.rs`（15 用例，loopback 127.0.0.1 + 录制帧）：
  - 协议/URL/安全 argv（`ws_protocol_sha1_accept_frames_and_validation`、`ws_url_security_and_openssl_args`）；
  - `ThreadedWsTransport` loopback `ws://` 握手、分片、ping→pong、close、cleanup、重连（`threaded_ws_transport_loopback_roundtrip_and_cleanup`、`threaded_ws_transport_reconnect_after_peer_close`）；
  - `wss://` 真实 TLS（本地自签 CA + python3 TLS WebSocket 服务，`openssl s_client` 子进程）：正常握手/收发/close + **无 CA 时证书校验必须失败且不泄露 key**（`threaded_ws_transport_tls_loopback_with_openssl_s_client`；若 runner 无 `openssl`/`python3` 则跳过）；
  - CollectorRuntime + 生产 WS 端到端：订阅 `newHeads`+topic0 白名单 `logs`、TokenCreate+Purchase 经解码/回调/FA/TokenPool/hook（`collector_runtime_production_ws_end_to_end`）；Flap Portal 订阅地址/FL topic0 白名单 + TokenCreated/TokenBought 端到端（`collector_runtime_production_ws_flap_portal_subscription_end_to_end`）；SenderResolver 同连接 WSS bridge（id≥100 `eth_getTransactionByHash`）+ defer 两阶段 FA wallet 段（`collector_runtime_production_ws_sender_resolver_bridge_and_two_phase_fa`）；
  - `CurlRpc` loopback HTTP：`eth_blockNumber`/`eth_getLogs`/`eth_getBlockByNumber`/helper/TM2/PCS V2+V3/router 全方法、`eth_call` blockTag、secret 不进 argv、`-K` 文件 0600 且 Drop 删除（`curl_rpc_loopback_end_to_end`）；
  - 回填 chunks + 回调 + DB 去重（`backfill_curl_rpc_getlogs_chunks_loopback`）；
  - SenderResolver `http_provider_factory` loopback `eth_getTransactionByHash` 解析（`sender_resolver_http_provider_loopback`）；`eth_getBlockByNumber(hex, true)` 裸 verbose 块预取形状退化 failover→单行 tx 反查（`sender_resolver_http_block_prefetch_shape_failover_loopback`）；
  - JSON-RPC error/HTTP 502 fail-loud 映射（`http_json_rpc_transport_maps_errors_loopback`、`rpc_client_injected_transport_error_mapping`）。
- 既有 collector fixtures/单测、engine 全部测试保持通过；`RUSTFLAGS="-D warnings" cargo check -p richer-collector -p richer-engine --offline` 0 warning；生产 src 禁用模式扫描 0 命中；`cargo test -p richer-cli` 中 `tools_cli7` 因基线树缺 `config/strategy-packs`（未跟踪）失败，与本切片无关。

### 15.3 未闭合缺口 / divergence 候选（未改 `divergence.json`）
1. **引擎 collector 宿主接线缺失**（`ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`）：真实传输与 `CollectorRuntime` 已可构造并测试，但 `AbstractEngine` 与 `ProductionPortsFactory` 之间尚无共享 FA/TokenPool/Callbacks 的对象所有权方案与主循环 pump 定时器；生产非 dry-run 仍显式 fail-loud，不伪装已连接。后续切片需设计 collector host 与 engine 的共享/回调桥并补 pump interval（或改 engine 主循环 tick）。
2. **外盘引擎事件泵缺失**（`WSS_TRANSPORT_UNAVAILABLE` 文案已更新）：`richer-collector::external_market::prod` 已提供生产 watcher/client（见 external-market spec 附录），但引擎 `ExternalMarketWatcher` trait 无事件/通知出口、`ExternalMarketFactory::create` 不接收价格回调，`ProductionPortsFactory` 仍使用 `UnavailableExternalMarketFactory`。
3. **TLS adapter 采用系统 `openssl s_client` 子进程**（因 offline workspace 无可用的 tokio-tungstenite/rustls 依赖缓存；与 M5/M6 已接受的 `curl` 子进程先例一致）：后续若引入 O-15 批准的网络 crate，可用同 trait 替换 `ThreadedWsTransport` 内部实现，接口/测试保持。需在 divergence 台账登记候选（安全审计项见 §15.1）。
4. **`tm2_token_infos` 固定使用默认 TokenManager2 地址**（`FM_DEFAULT_TOKEN_MANAGER_V2`）；实验自定义 `contracts.tokenManagerV2` 时需要 adapter 显式配置入口（当前生产默认配置一致）。
5. **测试用 TLS loopback 依赖 runner 的 `openssl` + `python3`**（缺失则跳过，其余 loopback 测试不依赖外部工具）。新增外部命令仅 `openssl`（`curl` 已为 M5 依赖）；无新 cargo crate、无新环境变量/真实 key。


---

### 15.4 QA M4 阻断修复（2026-12-25，分支 `fix/m4-prod-adapters-b1b5`，基线 main `b7fe91317`）

> 针对 `docs/rust-migration/gates/qa-m4-prod-adapters-verification.md` 的 B1–B5 阻断与 N 项/测试盲区；未改 QA 报告原文，`divergence.json` 未改，无新增 cargo crate。

- **B1 `slot0.tick` 解码错位**：`rpc.rs::decode_slot0` 改为标准 7-word Uniswap/Pancake V3 `slot0()` ABI 布局（word0 sqrtPriceX96 uint160 / word1 tick int24 / word2 observationIndex uint16 / word3 observationCardinality uint16 / word4 observationCardinalityNext uint16 / word5 feeProtocol uint8 / word6 unlocked bool）；tick 取 word1 低 4 字节 `bytes[60..64]` 并按 int24 显式符号扩展；固定长度 7×32。补 ethers@6.16.0 向量测试（`tick=-887272/-1/0/1/887272` + 真实池形状向量）逐字段断言全部 7 字段；`observations` 同时按 JS ABI 宽度对 `uint32/uint56/uint56` 掩码（N6，与 ethers 解码一致）。
- **B2 畸形 ABI 解码 panic/OOM**：`rpc.rs` 所有 ABI 解码路径加溢出/对齐/长度安全检查（`decode_uint_array` offset 必须在界内且 32 对齐、length 用整 32-byte word 转 `usize`（高位非零即 Err）、`checked_mul/checked_add` 后与剩余字节比较、长度不符/尾随垃圾 Err；长度有界后才 `with_capacity`）；`slot0/observations/getReserves/balanceOf/liquidity/单字 Address+Uint+helper 12 词/_tokenInfos 13 词` 严格要求期望 word 数；`abi.rs::word_slice` 改 `checked_add`。新增 malformed 向量覆盖 `router_get_amounts_out`/`slot0`/`observations`/`pair_reserves`/`get_reserves`/`liquidity`/`balance_of`/`decimals`/地址族/`symbol`（含 offset 越界、非法对齐、huge length、长度乘法溢出、高位截断、截断数据、空数据、尾随垃圾、非法 hex、非字符串结果），全部返回 `Err` 不 panic。
- **B3 外盘 URL 错误泄露密钥**：`resolve_prod_watcher_urls` 无法推导 HTTP 端点时的错误文案不再回显任何 URL/path/key（仅固定说明）；`rpc.rs`/`sender_resolver.rs`/`collector.rs` 的 `host_of_url` 只保留 `host[:port]`（剥离 userinfo/path/query/fragment，N1）；`collector.rs` 连接日志的 `mask_ws_url` 改为日志安全脱敏（保留 `scheme://host[:port]` 与标准 `/ws/***`、`wss://fake/ws` 形状；剥离 userinfo/query/fragment 与任意非 `/ws` 秘密路径）。补测试断言错误/日志不含显式 `wsUrl` secret、query/userinfo。
- **B4 curl 畸形 URL stderr 回显密钥**：`richer-supabase::curl_transport::run_curl_raw` 不再原样返回 curl stderr；新增 `curl_failure_message(exit_code, timeout_ms, stderr)` 仅按退出码映射固定诊断文案（超时/URL 非法/参数/代理/DNS/连接/TLS/传输中断/通用失败）并彻底丢弃 stderr。补纯函数模拟含 URL/Authorization/body 的 stderr 测试 + 真实 curl 畸形 URL（`http://[::1/SECRET...`）+ loopback 超时（exit 28）+ 连接拒绝（exit 7）测试，断言错误无 secret/URL。顺带修 N14：`parse_curl_stdout` 在非 1xx/3xx 最终状态块后停止解析，避免以 `HTTP/` 开头的响应体被误当 header。
- **B5 Flap 双 RPC 覆盖语义分叉**：`sinks::ChainRpc` 增设角色方法（默认委托旧方法，fixture/测试 mock 零改动）：`quote_backfill_block_number`/`quote_backfill_get_logs_single`（Flap TokenQuoteSet 回放）与 `token_create_backfill_block_number`/`token_create_backfill_get_logs`/`token_create_backfill_block_timestamp_sec`（TokenCreate 回填）；`collector.rs`/`token_create_backfill.rs` 改调角色方法。`CurlRpc` 持独立 `quote_backfill_client`/`token_create_backfill_client`（`with_quote_backfill_*`/`with_token_create_backfill_*`，72s 超时；`with_logs_url` 保留为 legacy 回退）；`adapters::collector_rpc_from_env/for_platform` 分别解析两套覆盖与缺省（对齐 JS 两独立 provider；显式 `null` 回退 dataseed）。补 endpoint 解析矩阵测试（默认同端点、两覆盖互不覆盖、单覆盖时另一路保持 ANKR/dataseed、FM helper 独立）+ 两 loopback 服务器实测各请求打到正确端点 + collector core 角色调用断言。
- **N 项处置**：N1 已修（host 脱敏 3 处）；N2 已修（`parse_ws_url` 剥离 `#fragment`）；N3 已修（`FrameReader` 客户端解码拒掩码服务端帧、close reason 严格 UTF-8、close code 范围校验、非最小 126/127 长度与 64 位高位拒绝；保留 `new_for_client_frames` 供测试服务端解码掩码客户端帧）；N4 留档（openssl stderr 仍丢弃，TLS 失败文案与 EOF 同文；IP 字面量用 `-verify_hostname`）；N5 留档（`ws://` 仍对任意 host 放行以保持 JS 行为与 loopback 测试，生产配置用 `wss://`）；N6 已修（observations 宽度掩码）；N7 已修（`CollectorRuntime::build` 在 resolver 未注入 factory 时自动接线 `http_provider_factory()`；已注入不覆盖，附 `has_provider_factory`）；N8 留档（`check_production_network_prereqs`/`production_db_factory_from_env` 仍由未来引擎宿主调用；非 dry-run 仍先返回 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`，避免 dry-run/单测 spawn）；N9 部分修（`WatcherConfig` 增 `heartbeatMs/rpcTimeoutMs/subAckMs/reconnectMinMs/reconnectMaxMs`，`WatcherClientHandle::production_with_watcher_config`/`build_production_watcher` 透传；SubAck 超时仍只 settle promise 不发 `ClientEvent` 以保持 JS fixture parity，留档）；N10 测试盲区已补（T1/T9 `CollectorRuntime::stop` 顺序、T2 hostname mismatch、T3a `-verify_return_error`/argv wrapper、T8 非法 UTF-8/掩码帧/close、wrap skip 标记、子进程 reap）；N11 留档（close 帧写后立即 abort 竞态）；N12 本附录/README 同步更新；N13 已随 B2 修复；N14 已修。
- **测试与反证**：`prod_adapters` 15 → **35 passed**（新增 20 例）；`collector_units` 新增 2 例（29 passed）；`cargo test -p richer-supabase -p richer-collector -p richer-engine -p richer-cli --offline` **92 suites / 806 passed / 0 failed / 0 ignored**（含 `m5_prod_adapters` 29、`m5_engine_cli` 19）；`RUSTFLAGS="-D warnings" cargo check ... --tests --offline` 0 warning。tamper 反证逐项恢复 slot0 旧偏移、unchecked `Vec::with_capacity`、URL 原样回显、curl stderr 原样、合并 dual URL、移除 `-verify_hostname`/`-verify_return_error`、反转 runtime stop 顺序、UTF-8 lossy、host query 泄露，均被 committed 测试捕获。生产源码禁用模式扫描 0 命中；无新 crate。

---

### 15.5 M5 引擎 collector 宿主桥接线（2026-12-25，`feat/m5-engine-collector-bridge` → 合并 `9958be24e`；独立 QA FAIL B1 + N1–N11〔`qa-m5-engine-collector-bridge-verification.md`〕→ 修复分支 `fix/m5-bridge-b1n`〔基线 `b1dd6ab15`，已合并 `ed46705a2`；独立 QA 复验 B1/N1–N9/N11 闭合（文档 N-R1 已修）〕；不改正文语义、未改 `divergence.json` 既有项）

> 解决 §15.3 第 1 项：非 dry-run 生产路径不再返回 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`。

- **桥接设计（`richer-engine::abstract::collector_bridge`，零反向依赖：collector 仍不依赖 engine）**：
  - **共享 FA**：`SharedFa` 持有唯一 `richer_fa::FactorAggregator`（`Rc<RefCell<..>>`）；engine 通过 `SharedEngineFa`（`EngineFa` + `PremiseState` + `HardExitView`）读写，每个 collector 通过 `BridgeFactorSink`（collector `FactorSink`）喂 `registerToken` / `processTick(deferWallet=?)` / `applyWalletTick` / `setLaunchPriceBnb`，两阶段 defer wallet 语义与 `factorsUpdated` 事件队列保持原样；FA 错误记录日志后返回 None（trait 无 Result）。
  - **TokenPool + 引擎回调（有序 host ops）**：engine 按值拥有 `TokenPool`、collector 回调需要 `&mut AbstractEngine`，桥在共享 `VecDeque<CollectorHostOp>` 记录有序操作：`TokenPoolAdd` / `TokenPoolUpdatePrice`（镜像 collector `pool.addToken/updatePrice`，桥内 `known` 镜像决定 collector 侧 `getToken`）与 `TokenCreate` / `BackfillTokenCreate` / `Graduation` / `QuoteSet`（镜像 JS 回调）。`AbstractEngine::pump_collector_host` 在 pump collectors 后按序应用**统一有序事件流**（见下「QA B1 修复」：ops 与 FA `factorsUpdated` 按产生序交织）；`pump_host_cycle` 再 pump 外盘 watcher 并 drain 残留 FA 事件。
  - **WssEventWriter / SenderResolver 单例**：`RuntimeDeps` 注入同一 `EventWriterHandle`（共享 DB 写入 + 重试队列）与同一 `SenderResolver`（跨平台共享）；桥将 writer 重新暴露为引擎 `EventWriterHandle` 端口，将 resolver 暴露为 `SenderResolverHandle` 端口（`wait_token_idle` 采用即时检查 `wait_token_idle_immediate`，当前引擎未消费该钩子）。
  - **Stop 红线**：`CollectorRuntime` 拆分为 `stop_event_writer` / `stop_sender_resolver` / `stop_collectors`（`stop()` 顺序委托，保持既有 M4 语义不变）；`AbstractEngine::stop` 仍按 `eventWriter → senderResolver → collectors` 调用端口适配器；桥 collector stop 仅清 collectors/resolver/started，幂等（多次 stop 无副作用）。
  - **主循环 pump**：`Collector` trait 增默认空实现 `pump()` / `drain_host_ops()`；引擎 `FourMemeWssTradingEngine` / `FlapWssTradingEngine` 暴露 `pump_host()`，`richer-cli::RealRunLoop` 每轮（50ms）调用 `pump_host()`（collectors pump → host ops → external watcher pump → FA drain）；injected fakes/tests 默认 no-op 保持兼容。
  - **生产装配（`richer-cli::ProductionPortsFactory`）**：非 dry-run 按实验 `platform`（`fourmeme`/`flap`/`both`，`gang` 显式 `COLLECTOR_HOST_PLATFORM_ERROR` 拒）构造 `CollectorRuntime`：`production_ws_factory` + `production_rpc_factory(env, full_config)` + `SupabaseDbClient::from_env`（缺失/非法 DB 配置 fail-loud `COLLECTOR_HOST_DB_CONFIG_ERROR`，不再静默 `UnavailableDb`）+ 单一 `SharedDbClient` 共享给两 collector 与 writer + `SenderResolveConfig`（base `senderResolve.enabled`）+ 每平台 section 分别 `merged_ws_config` 合成 `full_config`；builder 阶段零连接/零 spawn/零 HTTP（dry-run 保持空 collectors + `UnavailableExternalMarketFactory`，零 I/O 不变）。
  - **外盘 watcher 泵**：见 external-market spec §15 r7；`ExternalMarketWatcher` trait 增默认空实现 `pump()` / `drain_price_events()`，`AbstractEngine::pump_host_cycle` 每轮 pump 并派发 `on_external_market_price`。
- **测试（零真实外网/DB/真实发单；loopback only）**：
  - `rust/crates/richer-engine/tests/m5_collector_bridge.rs`（5 passed）：FourMeme 引擎 loopback WS 端到端（TokenCreate→FA→买入策略→毕业卖出，真实 tick 解码/共享 FA/TokenPool/回调/eventWriter/DB 记录）、两阶段 defer wallet + SenderResolver 同连接 WSS bridge + 共享 FA wallet 聚合、TokenCreate 启动回填只写 `wss_events`（不入池/不落 experiment_tokens/不建 FA state）、stop 顺序（writer retry 队列先于 resolver 残留 tick 落库）+ stop 幂等、Flap 引擎 loopback WS 端到端（Portal 订阅白名单/TokenCreated/TokenQuoteSet/TokenBought→统一门层买入→profitPercent 卖腿清仓）；bridge `force_reconnect`/stats/startTime/bnbUsd/lastMessageAt 端口断言。
  - `rust/crates/richer-engine/tests/m5_external_watcher_pump.rs`（2 passed）：`ProdExternalMarketFactory` 生产接线 loopback HTTP RPC + loopback WS（池级 `logs` 订阅、绝不订阅全局 factory/router；订阅 ack 喂 `handle_subscribed` 重锚；10→7.5001 不卖→7.5 恰线 25% 追踪卖出 mock 成功、清仓解除接管/退订）；URL 错误不回显密钥。
  - 回归（`fix/m5-bridge-b1n` 实测）：`m5_collector_bridge` **14**（原 5 + 9 新）、`m5_external_watcher_pump` **4**（原 2 + 2 新）、`m5_engine_cli` **22**（原 21 + 1 新）、`collector_units` **30**（原 29 + 1 新）、`writer_backfill_units` **11**（原 10 + 1 新）、`prod_adapters` 35、`m5_prod_adapters` 30、`m5_live_wallet` 15、orchestration 10 套 131 全绿；三 crate 全量 `cargo test -p richer-collector -p richer-engine -p richer-cli --offline` **93 suites / 877 passed / 0 failed / 0 ignored**（基线 `b1dd6ab15` 含 M3 写库+24 例，原 839+24=863，本次 +14；临时复制未跟踪 `config/strategy-packs` 后清理）；`RUSTFLAGS="-D warnings" cargo check --tests --offline` 0 warning；生产新/改代码无 `unwrap/expect/panic/unsafe/SystemTime/.round()`；无新外部 crate。
  - tamper 反证（均被 committed 测试捕获并已恢复）：T1 反转 engine stop 顺序（`m5_orchestration_lifecycle::stop_order_*` FAIL）；T2 `BridgeCallbacks::on_token_create` 丢弃（E2E token_create 落库断言 FAIL）；T3 `pump_collector_host` 不调用 `c.pump()`（E2E 超时/未买 FAIL）；T4 `TokenPoolAdd` 不应用（E2E token 不在池 FAIL）；T5 外盘 adapter 不喂 `on_client_notification`（外盘 E2E 峰未设 FAIL）；T6 不喂订阅 ack `handle_subscribed`（重锚次数断言 FAIL，首次断言过弱已收紧）。
- **未接/残留（诚实留档）**：
  1. `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 不再由生产路径返回（常量仍保留于 `prod/system.rs` 作历史占位）；`UnavailableExternalMarketFactory`/`WSS_TRANSPORT_UNAVAILABLE` 仅 dry-run/显式占位保留（live dry-run 初始化外盘 watcher 仍走占位并进入既有 degraded 日志，不连网）。
  2. `check_production_network_prereqs`（curl/openssl 预检）未接入 CLI 生产入口；`production_db_factory_from_env` 静默 `UnavailableDb` 行为保留给外部调用者（生产工厂自身采用 fail-loud）。
  3. TokenPool 桥镜像 `known` 未从引擎恢复/存量持仓播种、也未感知 engine 侧 token 淘汰；新建票与实时价格更新经 host ops 进入引擎池，引擎逻辑仍以 FA 因子为准；恢复票的 `updatePrice` 同步可能缺失。
  4. host ops 在每轮 pump 末尾按序应用（pump 后、FA drain 前）；同一 pump 内 `wss_events` 写库相对 tick buffer flush 的顺序可能与 JS 同步回调略有差异（跨表业务顺序不依赖；停机红线顺序由 writer→resolver→collectors 保证，已测）。
  5. collector `TickHooks` 仍为 `NoopHooks`：Rust 引擎暂无 live TPA `_onTickBuffered` 服务与 TxSeenSignal WSS 快速回执注入（沿用 M5 live slice 已知缺口）；`SenderResolverHandle::wait_token_idle` 非阻塞等待（当前引擎未调用）。
  6. 外盘 adapter `pump` 喂通知 + 订阅 ack + 记录客户端错误队列，但未调用 `on_client_close`/`on_client_error` 结构化钩子；SubAck 超时不发 `ClientEvent`（M4 既有 parity 留档）；`start()` 将 collector 的 `()` 映射为 `Ok`，构造期失败由 factory 返回。
  7. 同一进程内引擎 stop 后再次 start 未重新打开已停止的 `WssEventWriter`（进程级生命周期；生产 CLI 每次运行单启停）；无真实 ANKR 外网/真实 key/真实 DB 写入/真实发单、无 182 影子；不标 M4/M5 Gate 完成。


---

### 15.6 M4 残余收口（DIV-M4-006 adapter 配置 / N15 / O1–O2；2026-12-25，分支 `fix/m4-residuals-tm2-stdout`，基线 `b6ce31771`；未改 `divergence.json`）

- **DIV-M4-006（`tm2_token_infos` TokenManager2 地址可配）**：`CurlRpc` 增 `token_manager_v2` 字段（默认 `FM_DEFAULT_TOKEN_MANAGER_V2`，与原行为一致）及 `with_token_manager_v2(addr)` seam（空白回默认；非空按 JS `lowerAddr` 转小写）。`tm2_token_infos` 的 `eth_call` target 改用字段值；`collector_rpc_for_platform` 从 `full_config[platform.section].contracts.tokenManagerV2` 读取并传递（生产 `ProductionPortsFactory` 经 `merged_ws_config` 传入 default+实验浅合并 section，优先级同 JS `config/default.json` + 实验覆盖；缺失/空白回默认常量）。构造路径说明：生产 CLI 走 `production_rpc_factory` → `collector_rpc_for_platform`（可拿 config）；`CollectorRuntime::build` 由宿主注入 `rpc_factory`；`CurlRpc::new`/`with_transport` 与 `collector_rpc_from_env` 无 config 参数，提供 `.with_token_manager_v2(...)` seam 供未来宿主注入；外盘 `prod_evm_rpc` 与 `backfill-token-creates` 二进制不调用 `tm2_token_infos`（需要时可用同一 seam）。loopback 测试 `tm2_token_infos_reads_contracts_token_manager_v2_and_routes_target_loopback` 断言自定义/默认/空白配置的 target、`_tokenInfos(address)` calldata 与返回值；`divergence.json` 状态留待 Lead/PM 裁定。
- **N15（`parse_curl_stdout` 1xx/重定向边界）**：签名改 `Result<(u16, headers, body), String>`，`run_curl_raw` 向上传播错误。规则与 curl 8.9.1 `-sS -i -L` 实测一致：全部 `1xx`（100/102/103/...）作 interim 跳过；`101 Switching Protocols` 明确报错（不支持协议升级）；任意 `3xx`（`300..=399`；实测 300..=308 与 399）仅当存在非空 `Location` 时视为 curl 已跟随并跳过，否则作为最终响应返回（含无 `Location`、空/全空白 `Location`）；缺失/截断最终头、非法状态行、仅 1xx/重定向无最终块均显式报错（不再伪造 500）；客户端重定向上限由 curl `--max-redirs`（默认 50）以非零退出（exit 47）在 parser 前 fail-loud。最终块后字节原样作 body（`HTTP/` 开头 body 不再误解析）。新增 `rust/crates/richer-supabase/tests/curl_transport.rs` 用例（纯解析 + 原始 TCP loopback 真 curl：100/102/103→200、101、302 无/空 Location、302+Location→200；N-R1 收口补齐 300/304/305/306/308/399 全矩阵，见下）；同步既有引擎/采集 parser 调用测试。
- **O1（字符串解码）**：对照 ethers 6.16.0 `AbiCoder.decode`（默认 `loose` 未开）源码与探针：标准对齐 + 尾随额外 word 忽略尾随（返回 `"hi"`）；offset=0/len=0 返回空串；非 32 字节对齐/不足长度报 `BUFFER_OVERRUN`。Rust `abi_decode(String)` 对尾随忽略与 offset0 空串为 **parity**；Rust 额外要求总长 32 对齐；固定字 **RPC 解码器**要求精确 word 数（对静态尾随脏数据比 ethers 更严格，fail-closed，不改），裸 `abi_decode` 本身不强制精确 word 数。`EvmRpc::symbol` 的 trio 向量测试锁定。
- **O2（固定宽度/布尔/地址字）**：实测 ethers 6.16.0 `NumberCoder.decode = mask(readValue, width)`、`BooleanCoder.decode = !!readValue()`（任意非零 32 字节 word 为 true；非 QA 原报告所称“拒绝 2”）、`AddressCoder.decode = getAddress(toBeHex(value, 20))`（高 12 字节非零报错）。据此修 Rust：`slot0.sqrtPriceX96` 掩码 uint160、`observations`/`slot0` 布尔改全 32 字节非零（修原 low-64 检查）；`getReserves`/`pair_reserves` 掩码 uint112、`liquidity`/`v3_liquidity` 掩码 uint128、`decimals`/`erc20_decimals` 掩码 uint8；`abi_decode` Address 拒高 12 字节非零。测试 `evm_rpc_slot0_observations_reserves_liquidity_decimals_ethers_width_masking` / `evm_rpc_string_and_address_ethers_parity_edges`。留档更严格项（malformed-only，fail-closed，不改）：`abi_decode` Bool 仍仅认 0/1（ethers 任意非零 true；既有 `helper getTokenInfo` 测试锁定拒绝 2）；**静态 uint256 尾随额外字节拒绝**并不在裸 ABI codec 中——裸 `abi_decode(Uint256, 2 words)` 与 ethers 一样忽略尾随返回首词；严格拒绝发生在 RPC 固定字解码器（`require_abi_words`、精确 `bytes.len()` 检查如 `EvmRpc::balance_of` 64B → Err、`decode_slot0` 7 词 / `decode_observations` 4 词 / `decode_uint_array` `data_end != bytes.len()` 尾随拒绝）。
- **验证**：`cargo test -p richer-supabase -p richer-collector -p richer-web --offline` = **50 suites / 350 passed / 0 failed / 0 ignored**；`RUSTFLAGS="-D warnings" cargo check --tests ... --offline` 0 警告；改动生产源码禁用模式扫描 0 命中；tamper 3 项（恢复 `tm2_token_infos` 固定默认忽略自定义、`parse_curl_stdout` 仅跳 100、`NoNetworkHttp` 回显 URL）均被 committed 测试捕获并已恢复；无新 crate、无真实外网/DB/key。Web N-2 见 `docs/rust-migration/README.md` 本轮交付记录。
- **N-R1/N-R2 收口（2026-12-25，QA `qa-m4-residuals-verification.md` 非阻断项；分支 `fix/m4-n-r1-r2`，基线 `a62f8996b`）**：**N-R1** `parse_curl_stdout` 对任意 `3xx`（`300..=399`）带非空 `Location` 视为 curl 已跟随并跳过（此前仅 301/302/303/307/308；真实 curl 8.9.1 `-sS -i -L` loopback 实测 300/304/305/306/308/399+Location 均跟随、无/空 Location 作为最终响应、多跳 300→304→399→200 跟随、重定向循环由 curl `--max-redirs` 50 以 exit 47 fail-loud）；`tests/curl_transport.rs` 扩为纯解析 + 真 curl 矩阵（含 300/304/305/306/308/399+Location→200、无/空 Location 终态、多跳、重定向上限；1xx/101/200/4xx/5xx/HTTP 前缀 body 回归保持）。**N-R2** 仅文档精度修正（见上 O1/O2 与 README）+ 测试锁 `bare_abi_decode_ignores_trailing_word_but_rpc_decoders_are_strict`（裸 `abi_decode` 忽略静态尾随与 ethers parity；`EvmRpc::balance_of` 64B 拒绝）；不改行为。验证：`cargo test -p richer-supabase -p richer-collector -p richer-engine --offline` = **70 suites / 656 passed / 0 failed / 0 ignored**（`curl_transport` 14、`prod_adapters` 39、`m5_prod_adapters` 30）；`richer-cli --test m3_gmgn_http` 14 passed（无 `-L` 消费方回归：3xx+Location 仍 fail-loud；无 Location 的 3xx 作为最终响应返回为既有行为）；`RUSTFLAGS="-D warnings" cargo check --tests --offline` 0 警告；tamper（恢复仅跳 5 个重定向码）4 个新测试 FAIL 后恢复全绿。

### 15.7 QA M5 B1 + N1–N11 修复（2026-12-25，分支 `fix/m5-bridge-b1n` @ 基于 `b1dd6ab15`；已合并 `ed46705a2`；独立 QA 复验 B1/N1–N9/N11 闭合（文档 N-R1 已修）；不标 Gate）

- **B1 阻断修复（毕业前 tick 与 Graduation 同 pump 重买）**：
  - **根因 vs JS**：JS collector 同步回调序 = tick → FA `factorsUpdated` → 引擎即时评估（持仓走卖腿），之后 graduation → 即时毕业卖；`pump_host_cycle` 旧实现先应用全部 host ops（含 `Graduation` 毕业全清卖出）再 drain 同 pump tick 的 FA 事件，导致过期 tick 因子在 token 已 `sold` 后进入买腿分支重买。修复按 JS 同步语义对齐：**统一有序事件流** `HostCycleEvent::{Op, FactorsUpdated}`（`traits.rs`），队列 `events` 由 `SharedFa` 持有；`BridgeFactorSink::process_tick` / `apply_wallet_tick` 在 FA 调用后立刻把刚 emit 的 `factorsUpdated` 捕获入队（产生序），`BridgeTokenPoolSink` / `BridgeCallbacks` 的 host ops 以 `Op` 进同一队列；`AbstractEngine::pump_collector_host` 通过 `EngineFa::drain_host_events` + collector `drain_host_events` 按到达序交错回放（Op→`apply_collector_host_op`，FactorsUpdated→`on_factors_updated`）；`pump_host_cycle` 之后仍 drain 非桥 FA 端口的残留事件（fake/direct FA 兼容）。`Two-phase defer wallet`：EOA/同步解析两段事件与后续 Graduation 保持 [pool price, Factors(price), Factors(wallet), Graduation] 次序。
  - **买侧防御守卫（等价规则，保留 JS race parity）**：`token_buy_blocked_by_graduation(token, status)`——`graduation_sold_tokens` 命中恒拒；或 `status=="sold"` ∧ FA snapshot `graduated==true`（覆盖「策略腿先卖→延迟 wallet 事件→graduation op 只标 graduated」）；`on_factors_updated` 买腿分支、`run_buy_evaluation`、`evaluate_buy_path_inner` 三处守卫。monitoring 票 FA `graduated=true` 仍允许买入（既有 `buy_success_graduation_race_emits_graduation_sell` JS parity：买入成功后补毕业卖）。
  - 回归测试（`m5_collector_bridge`）：同 pump tick→graduation（tick 卖腿先卖，无毕业全清日志/无重买）、graduation→stale tick 同 pump（毕业卖后不重买、debounce 不翻买）、两阶段 defer wallet 同 pump（价格+钱包两段事件、无重买、wallet 段 `>=2`/`factorsEmitted>=4`）；既有 FM/Flap loopback E2E 与 T5/T6/T7 行级语义不回归。
- **N1 both 平台双 pump**：`BridgeShared::primary_platform`（platforms.first()）；仅主 wrapper 调 `runtime.pump()`；测试 `bridge_both_platform_pumps_shared_runtime_once_per_cycle`（各 transport poll=1/周期）。
- **N2 启动失败后二次 start 静默 Ok / engine 继续**：`BridgeShared::start` 成功后置 `started=true`；`CollectorRuntime::start` 失败回滚已启动 collector + `stop_event_writer`、`started=false`，并返回首个错误；`AbstractEngine::run_main_loop` 改为返回 `Result<(), EngineError>`，任一 collector 启动失败即回滚 stop 并 `Err`；`AbstractEngine::start` 传播 Err、置 `is_stopped/bridge_pump_halted=true`、`status=Stopped`（CLI 走既有 startup_fail 写 failed/释锁）。测试：`bridge_start_failure_stays_fail_loud_on_retry`（缺 ANKR_WS_URL 二次 start 仍 Err）、`collector_start_failure_fails_loud_and_writes_failed`（CLI exit 1 + failed patch + 释锁）。
- **N3 stop→restart writer/队列**：`WssEventWriter::start` 重新开启时清 `stopped=false`（重臂重试定时器，队列可由后续 pump 排空）；`stop` 保持幂等（二次 stop no-op，已测）；`CollectorRuntime::stop_collectors` 清空 collectors 后置 `stopped_collectors=true`，再 `start()` 显式 fail-loud「不支持同进程重启（请重建 CollectorRuntime）」；`BridgeShared::stop_collectors` 清 pending events。测试 `writer_f_stop_then_start_reopens_and_drains_retry_queue`、`bridge_collector_runtime_restart_after_stop_is_fail_loud`。
- **N4 stop 后显式 pump 仍投递**：`AbstractEngine::bridge_pump_halted`（`stop()` 置 true，`start()` 清 false）；`pump_host_cycle` / `pump_collector_host` / `pump_external_watcher` 顶部 early-return；`BridgeShared::stop_collectors` 同时清 pending 事件队列。测试 `bridge_stop_then_restart_is_fail_loud_and_post_stop_pump_is_noop`（stop 后队列注入事件，显式两次 pump 不投递/不 drain）。
- **N5 TokenPool 镜像同步**：新增 `Collector` trait 钩子 `seed_known_tokens` / `forget_known_token`（默认 no-op）；`AbstractEngine::start` 调用 `seed_collector_token_pool_mirror()` 从引擎池（含恢复持仓）播种桥 `known`；`evict_stale_monitoring_tokens` 淘汰成功后 `forget_collector_token_pool_token` 同步删除镜像；`BridgeCollector` 实现映射到共享 `known`。测试 `bridge_token_pool_mirror_seeded_from_engine_and_forgotten_on_evict`（恢复票 tick 写回 engine pool price；淘汰后再次 token_create 可重新入池）。
- **N6 外盘泵序 / deferred / close-error 钩子**：`EngineProdExternalMarketWatcher::pump` 先喂 `drain_subscribed()` → `handle_subscribed`（重锚），再喂 `notifications` → `on_client_notification`；`Some(deferred_index)` 记 warn（生产 `deferred_quote_rate=false` 不触发）；errors 队列按形状分派 `on_client_close`（`socket ... close code=`）或 `on_client_error`（结构化钩子接线，替代仅 adapter warn）。测试 `external_watcher_pump_feeds_subscribed_ack_before_same_pump_notification`（同批 ack+坏日志：日志「重锚」先于「外盘日志处理异常」）、`external_watcher_pump_wires_structured_close_hook`（socket close → 「外盘 WSS 关闭」日志）。
- **N7 anon-only DB 配置**：`richer-supabase` 新增 `SupabaseConfig::from_map_require_service_key`（只认 `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`，文案含 anon 被 RLS 静默过滤）；`SupabaseDbClient::from_env` 与 `PostgrestStore::from_env` 改用它（`from_map` anon fallback 保留给 web/遗留）；`COLLECTOR_HOST_DB_CONFIG_ERROR` 文案改为需 SERVICE_KEY/拒仅 ANON。测试 `supabase_db_client_from_env_requires_service_key` + `production_ports_factory_*` anon-only 构建拒绝断言。
- **N8 未知平台回落**：对照 JS `resolvePlatforms` 明确保留 legacy fallback `['fourmeme']`；`resolve_collector_platforms` 对未知值及含未知项的逗号列表统一回落 `[Fourmeme]`（`gang`/含 gang 仍 `UnsupportedPlatform`）；测试 `collector_units` 与 `production_ports_factory`（`pumpfun` → collector fourmeme）。
- **N9 defer wallet 测试盲区**：`bridge_resolver_two_phase_wallet_and_wss_bridge_loopback` 补强——wallet map 仅含 resolved sender（len=1、router `0x…c3` 不出现）、`factorsEmitted>=2`、`engine.metrics.factors_updated_count>=2`（并把 trade 放 block17 使 token age 过 preFilter 真 emit）；新增确定性 `bridge_two_phase_defer_wallet_sink_counts_only_resolved_sender`（价格段后 wallet 为空/factorsEmitted=1，wallet 段后仅 sender/walletDeferredApplied=1/factorsEmitted=2/队列两事件）；两阶段 E2E + B1 同 pump 覆盖。桥端口直接重复 stop 幂等由 `bridge_engine_stop_drives_writer_resolver_collectors_order_and_idempotent` 与 writer/重启测试覆盖。
- **N10 文档/合并遗漏**：恢复并更新 README M5 附录（含 QA 报告与本次修复）；更新源码头注（`richer-engine/src/lib.rs`、`richer-cli/src/engine.rs`、`engine/{fourmeme,flap}.rs`、`collector_bridge.rs` 模块文档）；本 §15.5/§15.7 + external-market §15 r7 + traders-live §14 同步。**`divergence.json` 未改**：既有 accepted `DIV-M4-005`（同步 add_subscription；bridge pump notifications + subscribed ack）仍成立，本次改为 ack 先于同 pump 通知；新增候选（待 Lead 裁定，未入 divergence.json）：`DIV-M5-B1-ORDER`（统一有序 host-event 流回放 + 买侧 graduated/sold 守卫，对照 JS 同步回调序）与 `DIV-M5-N7-SERVICEKEY`（collector/engine 生产 DB 强制 service key，web `from_map` anon fallback 保持）。
- **N11（留档）**：`RealRunLoop` 50ms 轮询 + 先 timers 后 pump_host 的批次时序与 JS 事件驱动仍有最多 ~50ms 差异，无真实 ANKR/DB/182 影子/时延实测；本修复未改变轮询频率，留待 Gate/影子阶段量化。
- **测试与 tamper 反证**：三 crate 全量 **93 suites / 877 passed / 0 failed / 0 ignored**（+14 新例；`m5_collector_bridge` 14、`m5_external_watcher_pump` 4、`m5_engine_cli` 22、`collector_units` 30、`writer_backfill_units` 11、`prod_adapters` 35、`m5_prod_adapters` 30、`m5_live_wallet` 15、orchestration 131）；`RUSTFLAGS="-D warnings" cargo check --tests --offline` 0 warning；无新外部 crate；生产新/改文件禁用模式 0 命中（`richer-supabase/src/lib.rs` 命中仅在既有 `#[cfg(test)]` 模块）。tamper 11 项全部被 committed 测试捕获：① pump 旧序（ops 先于 FA）→ B1 测试 FAIL；② both 双 pump → N1 测试 FAIL；③ `started` 先置 → N2 双重 start 测试 FAIL；④ stop 后仍投递 → N4 测试 FAIL；⑤ anon 接受 → N7 测试 FAIL；⑥ `defer_wallet` 恒 false → N9 sink 测试 FAIL；⑦ 外盘通知先于 ack → N6 顺序测试 FAIL；⑧ 买侧毕业守卫移除 → stale tick 测试 FAIL；⑨ writer stop→start 不重开 → writer 重启测试 FAIL；⑩ TokenPool forget no-op → N5 测试 FAIL；⑪ `run_main_loop` 吞 collector start 错误 → CLI 测试 FAIL。
- **仍留档（不伪装完整）**：`check_production_network_prereqs` 未接 CLI；collector `TickHooks` Noop（无 live TPA `_onTickBuffered`/TxSeenSignal）；`SenderResolverHandle::wait_token_idle` 立即检查且引擎未消费；外盘 SubAck 超时不发 `ClientEvent`（M4 既有）；`UnavailableExternalMarketFactory` dry-run live 初始化仍走既有 degraded 日志；无真实外网/DB/真实 key/真实发单/182 影子；不构成 M4/M5 Gate。


### 15.8 M4 真实 ANKR WSS 只读烟测入口（2026-12-25，分支 `feat/m4-ankr-readonly-smoke` @ `d732a1434`，经合并 `50012fd65` 已入 main；不改生产 CLI/行为；不标 Gate 4）

- **定位**：只读诊断工具（`src/ankr_readonly_smoke.rs` + `examples/ankr_readonly_smoke.rs`），为 M4 Gate 4 真实外网证据提供；不接入生产 CLI/引擎/DB。
- **连接与订阅**：读取 `config/.env`（`ANKR_WS_URL` / `ANKR_API_KEY`）或 `--config-file` 覆盖；`wss://` 经生产 `ThreadedWsTransport`（系统 `openssl s_client` 严格校验）连接；发送与 `Collector::on_ws_open` 同形的 id=1 `newHeads` + id=2 `logs`（平台地址集 + 生产 topic0 白名单）；不订阅 id=3 聚合路由事件。
- **统计/解码**：复用生产 `topic0`/`event_decode` 解码；仅内存计数与脱敏摘要（事件类型/字段合法率/解码失败/未知 topic0/延迟/掩码样本）；无 DB、无 JSON-RPC、无 `WssEventWriter`、无 `SenderResolver`；错误分类 fail-loud 且不含 key，URL 仅输出 `wss://host/ws/***`。非对象 log 计入 `logs_decode_failed` 且 `by_type["<non_object_log>"]` 同步记 `total`/`decoded_failed`（`total == decoded_ok + decoded_failed` 跨类型一致）；`field_valid` 要求 metadata 合法 ∧ `token_valid`（解码成功但 token 非合法地址时不计）。
- **库级脱敏（QA N4 收口）**：库导出 `collect_url_secrets`（URL path 段/query 值/fragment 长度 ≥8 的裸 secret 候选）、`scrub_secrets`、`sanitize_error_text_with_secrets`（先脱敏再截断 240；URL 形 token → `<redacted-url>`、裸 secret → `***`）；`run_session_with_transport` / `run_smoke_platform` 从 `url` 与 `config.ws_url` 自动收集候选并用于 `WsEvent::Error`/`Close reason`/传输错误/`failure.detail`（`PlatformSmokeReport::failure_with_secrets`），`SmokeMessageProcessor::with_secrets` 覆盖 RPC error / decode_failed 样本——调用方直接打印库返回报告也不泄露裸 secret；example 保留最终 `scrub_secrets` 兜底。
- **测试**：`tests/ankr_readonly_smoke.rs` 交付时 9 例；QA N3/N4 收口补至 **13 例**零外网（新增：非对象 log 三形态分支与 `by_type` 一致性（FM/FL）、`token_valid` false 样例（`with_token_decoder` 注入解码成功但非法 token）、库级裸 secret/URL path/query/fragment/openssl stderr 脱敏与 `failure_with_secrets`、`run_session_with_transport` 脚本化 transport 端到端无裸 secret 泄漏）；`richer-collector` 全 crate **20 suites / 168 passed / 0 failed / 0 ignored**；tamper 5/5 捕获（非对象分支 `logs_decode_failed`、`by_type.decoded_failed`、`token_valid` 条件、裸 secret scrub 忽略、token decoder 注入线被绕过）；`RUSTFLAGS="-D warnings" cargo check --tests --examples --offline` 0 警告；无新 crate/Cargo 变更。
- **182 实测**：`docs/rust-migration/gates/m4-182-ankr-readonly-smoke-report.md`（+ 脱敏 evidence JSON）：30s 窗口 fourmeme 1 条 / flap 201 条真实日志全部解码有效、0 失败、无密钥泄露、零写库；**不等于 Gate 4 完成**（未接 DB/引擎/外盘 watcher/shadow 对拍）。
- **QA 审计与收口（2026-12-25）**：独立 QA `docs/rust-migration/gates/qa-m4-ankr-readonly-smoke-verification.md` **PASS（范围限定，B=0，N=12）**；`50012fd65` 合并后 main 中 collector 内容 ≡ `d732a1434`。收口分支 `fix/m4-ankr-smoke-n3n4`：N3（测试盲区+`<non_object_log>` `decoded_failed` 计数一致）、N4（库级脱敏）、N8（报告审计范围口径：报告第 5 行「相对 `82bee2260` 仅新增本次烟测工具/测试」准确读法=相对直接父 `0ba2bd742` 仅 5 个烟测文件（+2879/-2）；`82bee2260..d732a1434` 另含两个 M3 182 报告提交 `4aa3fee5a`/`0ba2bd742`；不改 QA 报告原文）、N7（原「未合 main/未 push」为交付时事实，现已经 `50012fd65` 合入 main）、N12（静态扫描范围澄清：example CLI wall clock 用 `SystemTime`，库模块 `src/ankr_readonly_smoke.rs` 无 `SystemTime`）；N1（evidence JSON 无采集起止时间，时间对齐依赖文件 mtime 与外部 JS 日志）、N2/N5/N6/N9/N10/N11 等留档不阻塞。
