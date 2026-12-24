# M4 `richer-collector` · 外盘行情（External Market）执行规格

- 任务：M4 外盘行情（rm-js-archaeologist）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）。核对时工作区 HEAD `6c6d6700`；`git diff --stat 093732b3..HEAD` 对本文目标 JS、测试、引擎接线与 `config/default.json` **0 字节差异**。
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3（本模块**不定义**任何 pointType / sellPointType / 门臂 / FA 因子键；`pointtype-arm-matrix.json` 无本模块条目）。
- 目标 crate：**`richer-collector`**（主实现）；引擎接线（watcher 生命周期/接管闸/触发卖单/恢复/毕业）归 **`richer-engine` M5**（本文给出完整可验收契约）；PCS V2 执行细则（`PancakeSwapV2Trader`）归 **`richer-engine` M5 `engine.traders`**（本文只列交界）。
- 对应台账：`docs/rust-migration/ledger.json` → `collector.external-market`（`richer-collector`、`M4`、`js: src/collectors/external-market-watcher.js + src/collectors/external-market/*`）；业务台账 `docs/交易策略改进与Case台账.md` **T322**（羊高 `0xd1ad…7777` 事故 + 外盘接管裁定 + 182 实盘切换记录）。
- 对应 `test-matrix.json`：`_test_external_market_watcher.cjs`（suggestedCrate `richer-collector`）、`_test_external_trailing_exit.cjs`（`richer-collector`）；相邻但归 M5 的：`_test_graduated_pcs_routing.cjs`（suggested `richer-analysis`，实为引擎 PCS 路由）、`_test_pancake_v2_route.cjs`（suggested `richer-analysis`，实为 PCS 交易器）、`_test_pancake_v2_sell_quote_units.cjs`（`richer-engine`）、`_test_manual_trade_queue.cjs`（`richer-engine`）、`_test_gang_live_wiring.cjs`（`excluded-candidate`）。
- 本机环境（所有 Node 实测）：Node `v23.4.0` / macOS Darwin；零 DB 零网络探针。
- 约束：只新增本文；不改任何 JS/Rust/其它 docs；不 commit。

---

## 0. 权威边界、切片与总体结构

### 0.1 权威边界

- **本 spec 是以下内容的实现权威**：
  1. `src/collectors/external-market/chain-configs.js`（常量 + 事件签名 + ABI + Ankr URL 推导）
  2. `src/collectors/external-market/swap-decoder.js`（V2/V3 日志解码、价格/数量纯函数、`Decimal` 精度 60 克隆）
  3. `src/collectors/external-market/pool-discovery.js`（V2/V3 池状态读、quote→BNB 汇率池解析、候选池枚举与四道接管闸；注意 watcher 只消费其中 `readV2State/readDecimals/resolveQuoteRateBnb/createProvider` 四个，其余为 ledger 范围内、`external-market/*` 全量迁移项）
  4. `src/collectors/external-market/ankr-ws-client.js`（连接层：JSON-RPC 请求通道、具名订阅自动重订阅、心跳/退避重连）
  5. `src/collectors/external-market-watcher.js`（本实验级外盘行情 watcher：池发现、每池单订阅、游标/重锚、价格回调）
  6. `src/trading-engine/core/external-trailing-exit.js`（回撤退出纯函数；core-pure-modules 已登记为 M4 资产，**当前 `rust/crates/richer-core` 尚未实现**，需在 M4 落地）
- **M5 负责（本文定义契约但不归 M4 实现）**：`FourMemeWssTradingEngine`（及其子类 `FlapWssTradingEngine`/`GangWssTradingEngine`）中的外盘接线：`_initExternalMarketWatcher` / `_armExternalMarketWatch` / `_disarmExternalMarketWatch` / `_registerGraduatedHoldingsForExternalMarket` / `_retryExternalMarketWatcher` / `_onExternalMarketPrice` / `_triggerExternalTrailingExitSell` / `_ensurePcsTrader` / 7 处内盘卖腿抑制点 / 手动卖 / `_liveGraduatedInfo` / `_loadHoldingsLive` 恢复 / `_handleGraduation`。
- **M5 `engine.traders` 负责**：`PancakeSwapV2Trader` 的 `_resolveRoute`、`getAmountsOut` 末端 WBNB 报价、`amountOutMin`、`swapExactTokensForETHSupportingFeeOnTransferTokens`、`shareSignerFrom`、异常转 `{success:false}`、不自动重试等（本文只在 §2.7.8 列交界，不重复）。

### 0.2 切片建议

| 切片 | 目标文件 | 依赖 | M4 主任务 |
|---|---|---|---|
| `S1` chain-configs | `chain-configs.js` | 无（纯数据/纯函数） | M4-T1 |
| `S2` swap-decoder | `swap-decoder.js` | `S1`、`richer-core::decimal`（见 EOQ-1） | M4-T1 |
| `S3` pool-discovery | `pool-discovery.js` | `S1`/`S2`、注入 RPC | M4-T2 |
| `S4` ankr-ws-client | `ankr-ws-client.js` | WS 传输 trait + 定时器 trait/时钟 | M4-T3 |
| `S5` watcher | `external-market-watcher.js` | `S1`–`S4`、注入 provider 或 `S3::createProvider` 等价物 | M4-T4 |
| `S6` trailing-exit | `external-trailing-exit.js` | `richer-core::decimal`（见 EOQ-1） | M4-T1（纯函数，可先于 S4/S5） |
| `S7` tests/fixtures | §7 | 全部 | M4-T5 |

### 0.3 依赖图（无环）

```
chain-configs ──► swap-decoder
      │                │
      └──► pool-discovery ◄──┘
               │
ankr-ws-client │
      └────► external-market-watcher ──► (engine, M5)
external-trailing-exit（独立纯函数；被 engine 调用）
```

`swap-decoder` 与 `external-trailing-exit` **各自持有不同精度配置的 `decimal.js`**（前者 `clone({precision:60})`，后者默认实例 precision 20）——迁移时必须显式区分，禁止合并成同一个精度（详见 §2.2、§2.6、§4.13、EOQ-1）。

---

## 1. 范围、文件清单、测试锚

### 1.1 目标文件（行数为 `wc -l` 实测）

| 文件 | 行数 | 导出 | 角色 |
|---|---:|---|---|
| `src/collectors/external-market/chain-configs.js` | 166 | `CHAINS/EVENT_SIGS/TOPIC0/ABI/NATIVE_TOKEN_ADDRESS/topicsForVersion/classifyTopic0/resolveAnkrUrls/SOURCES` | 链常量、topic0、ABI、Ankr URL 推导 |
| `src/collectors/external-market/swap-decoder.js` | 203 | `Decimal/topicAddress/dataWords/toInt256/parseBlockNumber/parseLogIndex/classifyLog/decodeV2Sync/decodeV2Swap/decodeV3Swap/spotFromReserves/spotFromSqrtPriceX96/swapFromV2/swapFromV3/formatNumeric` | 日志解码、现价/成交抽象 |
| `src/collectors/external-market/pool-discovery.js` | 450 | `CHAINS/REASONS/DEFAULTS/ZERO/lc/human/sortTokens/readDecimals/readV2State/readV3State/anchorPool/readPoolSpot/resolveQuoteRatePool/resolveQuoteRateBnb/enumerateCandidates/discoverMainPool/discoverNativeRate/createProvider` | 池发现/重锚/汇率池/接管闸/超时 provider |
| `src/collectors/external-market/ankr-ws-client.js` | 376 | `AnkrWsClient` | WSS 连接/订阅/心跳/重连（代码声称移植自 `fourmeme-ankr-ws-collector.js:307-458,1338-1416`） |
| `src/collectors/external-market-watcher.js` | 476 | `ExternalMarketWatcher` | 本实验级外盘 watcher |
| `src/trading-engine/core/external-trailing-exit.js` | 68 | `DEFAULT_DRAWDOWN_PCT/evaluateExternalTrailingExit` | 回撤退出纯函数 |
| `src/trading-engine/implementations/FourMemeWssTradingEngine.js` | — | 引擎接线（M5） | 见 §2.7（行号基准 HEAD `6c6d6700`） |
| `src/trading-engine/implementations/FlapWssTradingEngine.js` | — | 继承上述；`_wsConfigSectionName()='flapWs'`、`_wsPlatforms()=['flap']` | M5 |
| `src/trading-engine/implementations/GangWssTradingEngine.js` | — | `_wsPlatforms()=['gang']`、`_graduatedManualIntercept` 覆盖 | 不启用外盘 watcher；M5 |
| `config/default.json` | — | `fourmemeWs.externalMarket`（L160）/ `flapWs.externalMarket`（L314） | 默认配置 |

### 1.2 基线单测（2026-12-24 实测，均零 DB 零网络）

| 测试 | 结果 | 说明 |
|---|---|---|
| `node test/_test_external_market_watcher.cjs` | **通过 8/8，rc=0** | 覆盖 V2/V3 解码、仅订阅 active pair、异地址/迟到丢弃、同 tx 去重、重锚、退订、V3-only；**不覆盖** `ankr-ws-client` 与 `pool-discovery` 的其余 API |
| `node test/_test_external_trailing_exit.cjs` | **通过 8/8，rc=0** | 纯函数真值表 + 引擎接线源码锁 + 端到端桩 + 失败重试 + 旧卖腿抑制 + 订阅失败告警去重 |
| `node test/_test_pancake_v2_route.cjs` | 通过 11/11，rc=0 | M5 traders（交界基线条目） |
| `node test/_test_pancake_v2_sell_quote_units.cjs` | 通过 8/8，rc=0 | M5 traders（羊高案 minOut 单位反证） |
| `node test/_test_gang_live_wiring.cjs` | 通过 25/25，rc=0 | gang 毕业票人工拦截（M5；`excluded-candidate`） |
| `node test/_test_graduated_pcs_routing.cjs` | **基线红**：24 条通过后在用例 4.6（`_executeManualSell`）`TypeError: Cannot read properties of undefined (reading 'getToken')` at `FourMemeWssTradingEngine.js:5513` | **测试桩漂移**（未构造 `_tokenPool`），不是 PCS 路由行为失败；属 M5 测试债，已在基线复现 |
| `node test/_test_manual_trade_queue.cjs` | **基线红**：第 [6] 段 `signal 终态 executed/success` 失败，随后 `TypeError ... tradeId` at `_test_manual_trade_queue.cjs:357` | 既有测试桩与引擎写点漂移；属 M5，已复现 |

> 启动闸门建议（M4）：`_test_external_market_watcher.cjs` + `_test_external_trailing_exit.cjs` 必须保持 rc=0；两份引擎测试的基线红不应算到 M4 头上，但 M5 不得将其当作本模块回归依据。

### 1.3 源码锁（测试已断言，M4/M5 必须保全）

`_test_external_trailing_exit.cjs` 源码锁（直接读引擎/配置源码正则）：
- 存在 `_initExternalMarketWatcher()`；位于 `this._createCollectors();` 后 200 字符内（`_initializeDataSources`）。
- `if (!this._isLive) return;`；`platforms.some(p => p === 'fourmeme' || p === 'flap')`（gang 不启用）。
- graduation live 分支含 `this._armExternalMarketWatch(info.token` + `quoteToken: info.quoteToken || info.quote`。
- `await this._registerGraduatedHoldingsForExternalMarket();`。
- 接管闸文案 `外盘回撤策略接管中（原自动卖腿抑制）`；例外 `strategy?.id !== 'externalTrailingExit'`。
- `await this._externalMarketWatcher.stop();`；`this._intervals.externalMarketRetry = setInterval`；`_disarmExternalMarketWatch(signal.tokenAddress)`。
- `config/default.json` 两个 ws 段 `externalMarket.enabled === true && drawdownSellPct === 25`。
- `BacktestEngine.js` 不含 `ExternalMarketWatcher|externalTrailingExit`（**回测零接线**）。

---

## 2. 输入 / 输出契约

### 2.1 `chain-configs.js`

纯数据 + 纯函数，无 IO。常量是「trader 源码转录」；注释提到的 `test/test-swap-feed-chain-config.js` 漂移测试**已不存在于本仓库**（ECO-14）。

#### 2.1.1 地址/常量（L18-45，`lc = a => String(a).toLowerCase()`）

| 名称 | 值（原样） | 说明 |
|---|---|---|
| `PANCAKE_V2_ROUTER` | `0x10ED43C718714eb63d5aA57B78B54704E256024E` | 出处 `PancakeSwapV2Trader.js:11-33` |
| `PANCAKE_V2_FACTORY` | `0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73` | |
| `WBNB` | `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` | |
| `V2_QUOTE_CANDIDATES` | 9 项，顺序固定：USDT `0x55d398326f99059ff775485246999027b3197955`、BTCB `0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c`、BTCB-BinancePeg `0x7130d2a12f9bd5362f08013cd8c9bbe410505c1c`、ETH `0x2170ed0880ac9c78564b509826e207999377226f`、BUSD `0xe9e7cea3dedca5984780bafc599bd69add087d56`、CAKE `0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82`、SPCXB `0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1`、QQQB `0x205812cdbed920aff76c6580abd681a46d11efc7`、SPYB `0x7138b48df7d98d7e3cc221bfe7192d0a178182d8` | 不含 WBNB（WBNB 置顶） |
| `PANCAKE_V3_SWAP_ROUTER` | `0x1b81D678ffb9C0263b24A97847620C99d213eB14` | |
| `PANCAKE_V3_FACTORY_CLASSIC` | `0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865` | |
| `PANCAKE_V3_FACTORY_ALPHA` | `0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7` | Binance Alpha 生态 |
| `PANCAKE_V3_FEE_TIERS` | `[100, 500, 2500, 5000, 10000]` | 顺序固定 |
| `PANCAKE_UNIVERSAL_ROUTER` | `0xd9C500DfF816a1Da21A48A732d3498Bf09dc9AEB` | |
| `USDT` | `0x55d398326f99059fF775485246999027B3197955` | 与候选表 USDT 仅大小写不同 |
| `NATIVE_TOKEN_ADDRESS` | `0x0000000000000000000000000000000000000000` | quote=零地址=原生 BNB（等同 WBNB 池） |

`CHAINS`（L47-67，`Object.freeze`）仅 `bsc`：
- `{key:'bsc', chainId:56, ankrChain:'bsc', explorer:'https://bscscan.com', nativeSymbol:'BNB', avgBlockTimeSec:0.45, wbnb, usdt, v2Factory, v2Router, v3SwapRouter, v3Factories:[classic, alpha], v3FeeTiers, universalRouter, v2Quotes:[WBNB, ...V2_QUOTE_CANDIDATES], v3Quotes:[WBNB, USDT]}`；**除 `avgBlockTimeSec`/`key` 外所有地址均小写**；`v2Quotes` 长度 10，`v3Quotes` 长度 2。

#### 2.1.2 事件签名与 TOPIC0

`EVENT_SIGS`（L70-77）：
- `V2_SWAP = 'Swap(address,uint256,uint256,uint256,uint256,address)'`
- `V2_SYNC = 'Sync(uint112,uint112)'`
- `V3_SWAP = 'Swap(address,address,int256,int256,uint160,uint128,int24)'`
- `V3_SWAP_EXT = 'Swap(address,address,int256,int256,uint160,uint128,int24,uint128,uint128)'`（带 feeGrowth 变体；data 前 5 字同 7 参版）

`TOPIC0`（L79-84，`ethers.id`，Node 实测）：
```
V2_SWAP     0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822
V2_SYNC     0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1
V3_SWAP     0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67
V3_SWAP_EXT 0x19b47279256b2a23a1665c810c8d55a1758940ee09377d4f8d26497a3577dc83
```

纯函数：
- `topicsForVersion(version)`（L87-91）：`2 → [V2_SWAP, V2_SYNC]`；`3 → [V3_SWAP, V3_SWAP_EXT]`；其它 **throw** `未知的池版本: ${version}`（注意字符串插值）。
- `classifyTopic0(topic0)`（L94-102）：**严格全等（大小写敏感）**；V2_SWAP→`'v2-swap'`，V2_SYNC→`'v2-sync'`，两个 V3→`'v3-swap'`，其它→`null`。实测 `classifyTopic0(TOPIC0.V2_SYNC.toUpperCase()) === null`；调用方须先小写化（watcher L401 `lc(log.topics[0])`）。
- `ABI`（L105-126）：
  - `ERC20`: `decimals() view returns (uint8)`、`symbol() view returns (string)`、`balanceOf(address) view returns (uint256)`
  - `FACTORY_V2`: `getPair(address,address) view returns (address)`
  - `FACTORY_V3`: `getPool(address,address,uint24) view returns (address)`
  - `PAIR`: `getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)`、`token0()`、`token1()`
  - `POOL_V3`: Pancake 变体 7 返回 `slot0() returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)`；`liquidity() returns (uint128)`；`token0()`；`token1()`；`observations(uint256) returns (uint32 blockTimestamp, uint56 tickCumulative, uint56 secondsPerLiquidityCumulativeX128, bool initialized)`。

#### 2.1.3 `resolveAnkrUrls(chainCfg)`（L133-142）

- 读 `process.env.ANKR_WS_URL`，`trim()`；空/未设 → **throw** `ANKR_WS_URL 环境变量必须设置（形如 wss://rpc.ankr.com/bsc/ws/<key>）`。
- `key = wsUrl.replace(/\/+$/,'').split('/').pop()`；`!key || key.length < 20` → **throw** `ANKR_WS_URL 格式不符：末段应为 Ankr API key（wss://rpc.ankr.com/<chain>/ws/<key>）`。
- 返回 `{ wsUrl: trim 后的原值（保留末尾斜杠）, httpUrl: 'https://rpc.ankr.com/<chainCfg.ankrChain>/<key>' }`。
- Node 实测：`'wss://rpc.ankr.com/bsc/ws/' + 'a'.repeat(32) + '/'` → `{wsUrl:'…/ws/aaa…a/', httpUrl:'https://rpc.ankr.com/bsc/aaa…a'}`；`'short'` throw；`'  '` throw；未定义 throw。

---

### 2.2 `swap-decoder.js`

模块级：`Decimal = require('decimal.js').clone({ precision: 60 })`（L18）；`Q192 = new Decimal(2).pow(192)`；`UINT256_MOD = 1n << 256n`；`INT256_SIGN = 1n << 255n`（L20-22）。**无 IO、无 Date.now、无全局配置修改**（测试直接断言）。

#### 2.2.1 字节/整数工具

- `topicAddress(word)`（L25-27）：`'0x' + String(word).slice(26).toLowerCase()`。**不校验 66 字符长度**：短串 slice 后原样拼接；不做 40 位校验。
- `dataWords(data)`（L30-35）：`String(data).toLowerCase().replace(/^0x/,'')`；每次截 64 hex（`i + 64 <= len`），**尾段不足 64 丢弃**；`BigInt('0x'+slice)`；空/非法 hex 抛 `SyntaxError`/`BigInt` 原生异常。
- `toInt256(v)`（L38-40）：`v >= INT256_SIGN ? v - UINT256_MOD : v`（256 位补码；输入应为 `[0,2^256)`）。
- `hexToNumber(hex, name)`（L42-46）：`parseInt(hex, 16)`；`!Number.isSafeInteger(n) || n < 0` → **throw** `${name} 非法: ${hex}`；`n` 可为非整（parseInt 截断前导）、`'0x65'`→101；`undefined`→NaN throw。
- `parseBlockNumber = log => hexToNumber(log.blockNumber, 'blockNumber')`；`parseLogIndex = log => hexToNumber(log.logIndex, 'logIndex')`（L48-49）。**JS Number 安全整数上限 2^53−1**（超限 throw；见 §4.11）。
- `classifyLog(log)`（L52-55）：`!log || !Array.isArray(log.topics) || log.topics.length===0 → null`；否则 `classifyTopic0(String(log.topics[0]).toLowerCase())`。

#### 2.2.2 日志解码

- `decodeV2Sync(log)`（L57-61）：`w = dataWords(log.data)`；`w.length < 2` → **throw** `V2 Sync data 不足 2 字: ${w.length}`；返回 `{ reserve0: w[0], reserve1: w[1], blockTimestampLast: w.length >= 3 ? Number(w[2]) : null }`。**不读 topics**；第 3 字不做安全整数检查（可能精度丢失）。
- `decodeV2Swap(log)`（L63-75）：`w = dataWords(log.data)`；`w.length < 4` → **throw** `V2 Swap data 不足 4 字: ${w.length}`；`log.topics.length < 3` → **throw** `V2 Swap topics 不足 3 项`；返回 `{sender: topicAddress(topics[1]), recipient: topicAddress(topics[2]), amount0In:w[0], amount1In:w[1], amount0Out:w[2], amount1Out:w[3]}`。四个金额均为 `bigint` 无符号。
- `decodeV3Swap(log)`（L78-91）：`w.length < 5` → **throw** `V3 Swap data 不足 5 字: ${w.length}`；`topics.length < 3` → **throw** `V3 Swap topics 不足 3 项`；返回 `{sender, recipient, amount0: toInt256(w[0]), amount1: toInt256(w[1]), sqrtPriceX96: w[2], liquidity: w[3], tick: Number(toInt256(w[4]))}`。7 参/9 参（ext）共用（前 5 字一致）。
- `pow10(n) = new Decimal(10).pow(n)`；`human(raw, decimals) = new Decimal(raw.toString()).div(pow10(decimals))`（L93-94，精度 60）。`raw` 接受 bigint/string/number（`toString` 后构造）。

#### 2.2.3 池元数据与现货

池对象形状（由 watcher 构造/`anchorPool` 写入）：`{token0, token1, decimals0, decimals1, token, quote}`，地址全部小写；`token`=交易对象，`quote`=计价资产，二者各为 token0/token1 之一。
- `tokenIs0(pool) = pool.token0 === pool.token`（L101-103；严格全等、调用方保证小写）。
- `decimalsOf(pool, which)`（L106-109）：`which==='token' ? pool.token : pool.quote`；若地址 `=== pool.token0` 返回 `decimals0` 否则 `decimals1`。
- `spotFromReserves(pool, reserve0, reserve1)`（L112-118）：**任一 `!(reserve > 0n)` → `null`**（用 `>` 与 bigint 比较；0/负数返回 null）；`rToken/rQuote` 按 tokenIs0 取；返回 `human(rQuote, quoteDecimals).div(human(rToken, tokenDecimals))` = **quote / token**（精度 60）。
  - Node 实测：pool `{token0:TOKEN, token1:QUOTE, dec 18/18}`，reserve0=1000e18 token、reserve1=2e18 quote → `'0.002'`。
  - 反向 token0=QUOTE（dec0=6, reserve0=1000e6）、token1=TOKEN（dec1=18, reserve1=2000e18）→ `'0.5'`。
- `spotFromSqrtPriceX96(pool, sqrtPriceX96)`（L121-126）：`!(sqrtPriceX96 > 0n)` → `null`；`raw = sqrtPriceX96^2 / 2^192`；`token1PerToken0 = raw * 10^(decimals0 − decimals1)`；若 `tokenIs0` 返回 `token1PerToken0`，否则 `1 / token1PerToken0`。**注意 decimals0−decimals1 为负时 decimal.js `pow(负数)` 支持小数次幂**（如 18-6=12、6-18=-12 → 10^-12 精确）。Node 实测 `sqrtPriceX96=2^96`、dec 18/18、token0=TOKEN → `'1'`。

#### 2.2.4 成交抽象

- `orientAmounts(pool, {token0InRaw, token0OutRaw, token1InRaw, token1OutRaw})`（L132-137）：tokenIs0 → `{tokenIn:token0InRaw, tokenOut:token0OutRaw, quoteIn:token1InRaw, quoteOut:token1OutRaw}`；否则交换 token/quote 两侧。
- `buildSwap(pool, o)`（L139-146）：
  - `side = o.quoteIn > 0n ? 'buy' : 'sell'`（quote 流入池=有人付 quote 买 token=买；quote 流出=卖）
  - `amountToken = human(side==='buy' ? o.tokenOut : o.tokenIn, tokenDecimals)`
  - `amountQuote = human(side==='buy' ? o.quoteIn : o.quoteOut, quoteDecimals)`
  - `priceQuote = amountToken.isZero() ? null : amountQuote.div(amountToken)`
  - 返回 `{side, amountToken, amountQuote, priceQuote}`（Decimal 实例，精度 60）。
- `swapFromV2(decoded, pool)`（L149-162）：
  - 映射 V2 无符号四量为 token0In/Out、token1In/Out 原始量；
  - **throw** `V2 Swap 数量自相矛盾（in/out 同侧非零或 quote 两侧皆 0）` 当 `(quoteIn>0 && quoteOut>0) || (tokenIn>0 && tokenOut>0) || (quoteIn===0 && quoteOut===0)`；
  - 注意：**不检查 token 两侧皆 0**（若 quoteIn>0 而 tokenOut=0 → `priceQuote=null`、`amountToken=0`）；也不检查“另一侧非零”的额外约束（如 tokenIn>0 且 quoteIn>0 合法多跳？对 V2 单池由事件保证）。
  - Node 实测：token0=TOKEN 池 `{amount0In:0, amount1In:5e18, amount0Out:10e18, amount1Out:0}` → `{side:'buy', amountToken:'10', amountQuote:'5', priceQuote:'0.5'}`；token0=QUOTE 池 `{amount0In:5e18, amount0Out:0, amount1In:0, amount1Out:10e18}` → 同样 `{side:'buy', amountToken:'10', amountQuote:'5', priceQuote:'0.5'}`。
  - 测试另外覆盖 `sell`：pool token0=TOKEN、`{a0in:10n, a1out:5n}`（raw 10/5）→ `side='sell'`。
- `swapFromV3(decoded, pool)`（L165-176）：正负量拆分 `pos/neg`（`neg(v)=v<0?-v:0`，`pos(v)=v>0?v:0`）；quote 两侧皆 0 → **throw** `V3 Swap quote 两侧皆 0`；返回 `{...buildSwap(pool,o), spot: spotFromSqrtPriceX96(pool, decoded.sqrtPriceX96)}`。（watcher V2 路径不消费；pool-discovery 亦未调用，属保留 API。）
- `formatNumeric(d, places=18)`（L181-185）：`d == null || !d.isFinite()` → `null`；`s = d.toFixed(places)`；`new Decimal(s).isZero()` → `null`；否则 `s`（定点 18 位字符串；`toFixed` 舍入用 Decimal 默认 **ROUND_HALF_UP**）。

---

### 2.3 `pool-discovery.js`

依赖注入 `provider`（ethers-like：`call(tx)` / 经 `ethers.Contract`）。`ZERO = ethers.ZeroAddress`；`lc` 同款。

#### 2.3.1 常量/缓存

- `QUOTE_DECIMALS = new Map()` 模块级进程缓存（L37；**与 `resolveQuoteRatePool` 的汇率 pool cache 分离**——注释记录 2026-12-06 事故：精度与 `{pool,rate}` 混写同一 Map 导致 BEM/BNC4/PALU 的 USDT 对首次解析 3 次里 2 次 `[DecimalError] Invalid argument`）。
- `DEFAULTS`（L39-44，**冻结语义由代码常量承担；options 只覆盖 minTvlUsd/minNativeTvlBnb/maxStaleSec，其余不可覆盖**）：
  - `minTvlUsd: 5000`
  - `minNativeTvlBnb: 100`
  - `maxStaleSec: 3600`
  - `quoteRateMinWbnb: '0.01'`（字符串→Decimal；**无 option 覆盖路径**）
- `REASONS`（L46-53）：`no_pool/zero_liquidity/no_quote_rate/stale_pool/tvl_too_low/read_error`。

#### 2.3.2 读原语

- `readDecimals(provider, address, cache, blockTag=null)`（L55-63）：
  - 键 `lc(address)`；`cache && cache.has(a)` → 直接返回（含 0）；否则 `erc.decimals(blockOpts(blockTag))` → `Number(...)`；
  - 校验 `Number.isInteger(d) && d >= 0 && d <= 36`，否则 **throw** `decimals 非法: ${a} → ${d}`；
  - 成功后写 cache（仅当传 cache）；`blockOpts(blockTag) = blockTag == null ? {} : { blockTag }`（**null/undefined → latest；0 会传 blockTag:0**）。
- `readTokenSymbol(provider, address)`（L66-73）：`symbol()`；`typeof s==='string' && s.length>0 && s.length<=32` → s 否则 null；任意异常 catch → null。
- `readV2State(provider, pairAddress, blockTag)`（L77-88）：`Promise.all([getReserves(o), token0(o), token1(o)])`；返回 `{reserve0: bigint, reserve1: bigint, blockTimestampLast: Number(reserves[2]), token0: lc(token0), token1: lc(token1)}`。
- `readV3State(provider, poolAddress, blockTag)`（L90-105）：`Promise.all([slot0(o), liquidity(o), token0(o), token1(o)])`；`lastActivityTs = null`；仅当 `Number(slot0[2]) > 0`（observationIndex>0）时读 `observations(slot0[2], o)` 取 `Number(obs[0])`，异常 catch → null（非标准池）；返回 `{sqrtPriceX96, liquidity, token0, token1, lastActivityTs}`。
- `assertPoolMatches(pool)`（L107-112）：`members=[token0, token1]`；`!members.includes(pool.token) || !members.includes(pool.quote) || pool.token0 === pool.token1` → **throw** `池 ${pool.address} 的代币对 (${pool.token0}/${pool.token1}) 与预期的 ${pool.token}/${pool.quote} 不符`。
- `anchorPool(provider, pool, cache=new Map(), blockTag=null)`（L120-143）：
  - `version===2`：readV2State → 读两 decimals（并行，cache）→ `Object.assign(pool,{token0,token1,decimals0,decimals1})` → assertPoolMatches → 写 `reserve0/reserve1/spot=spotFromReserves(pool,...)/lastActivityTs=blockTimestampLast`；
  - `version===3`：readV3State → decimals → assign → assert → 写 `sqrtPriceX96/liquidity/spot=spotFromSqrtPriceX96(...)/lastActivityTs=s.lastActivityTs`；
  - 其它 version → **throw** `未知的池版本: ${pool.version}`；**原地修改并返回 pool**。
- `readPoolSpot(provider, pool, blockTag=null)`（L151-165）：V2 仅 `getReserves` → `{spot, state:{reserve0,reserve1,blockTimestampLast}}`；V3 仅 `slot0` → `{spot, state:{sqrtPriceX96}}`；未知 version throw。**沿用 pool 既有 token0/token1/decimals**（每池每轮 1 次 eth_call）。
- `sortTokens(a,b)`（L167-169）：`a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a]`；**比较小写但返回原串（不 lower）**；相等时 `[b,a]`（反转）。

#### 2.3.3 `resolveQuoteRatePool` / `resolveQuoteRateBnb`

`resolveQuoteRatePool(provider, chain, quote, cache = new Map())`（L184-234），返回 `{pool, rate}` 或 `null`：
1. `q = lc(quote)`；`q === chain.wbnb` → 直接返回合成池 `{address:null, version:2, token0:'', token1:'', decimals0:18, decimals1:18, token:q, quote:chain.wbnb, feeTier:null}` 与 `rate = new Decimal(1)`（**不写 cache**）。
2. `cache.has(q)` → 返回 cache 值（对象引用）。cache 形状 `{pool, rate}`；**只有找到且 rate 有限 >0 才写**。
3. **① V2 (quote, WBNB)**：`f2.getPair(q, chain.wbnb)`；非零 → `readV2State`；`quoteIs0 = s.token0===q`；`rQuote/rWbnb` 按 token0 取向；条件 **`rWbnb > 0n && rQuote > 0n && human(rWbnb, 18).gte(DEFAULTS.quoteRateMinWbnb)`**（WBNB 假定 18 位；行情尘埃线 0.01 BNB，**严格 `gte`**）。满足：
   - `dq = readDecimals(provider, q, QUOTE_DECIMALS)`；
   - `pool={address:lc(pair), version:2, token0:s.token0, token1:s.token1, decimals0:0, decimals1:0, token:q, quote:chain.wbnb, feeTier:null}`；`decimals0 = token0===q ? dq : 18`；`decimals1 = token1===q ? dq : 18`；
   - `found = {pool, rate: spotFromReserves(pool, reserve0, reserve1)}`（=WBNB per quote）。
   - 不满足（含 dust）→ 继续 ②（**V2 dust 不终止**）。
4. **② V3 (quote, WBNB)**（仅当 !found）：遍历 `chain.v3Factories`（classic→alpha）× `chain.v3FeeTiers`（100→500→2500→5000→10000）；`f3.getPool(...sortTokens(q, chain.wbnb), fee)`；非零 → `readV3State(provider, addr)`；**`s.liquidity > 0n`** 才收集 `{address:lc(addr), feeTier:fee, ...s}`。
   - 有池：按 `liquidity` 降序排序（比较器 `b.liquidity>a.liquidity?1:b.liquidity<a.liquidity?-1:0`；相等 0 → JS 稳定排序保留枚举序）；取 `best=pools[0]`；`dq=readDecimals(quote, QUOTE_DECIMALS)`；`poolMeta={address, version:3, token0:best.token0, token1:best.token1, decimals0, decimals1, token:q, quote:chain.wbnb, feeTier:best.feeTier}`；decimals 按 token0===q 映射；`rate = spotFromSqrtPriceX96(poolMeta, best.sqrtPriceX96)`。
5. 仅当 `found && found.rate != null && found.rate.isFinite() && found.rate.gt(0)` → `cache.set(q, found)` 并返回；否则返回 `null`（**不缓存失败**）。
6. 异常（RPC/revert）**不 catch**，向上传播。

`resolveQuoteRateBnb(provider, chain, quote, cache=new Map())`（L237-240）：返回 `found ? found.rate : null`（WBNB → Decimal(1)）。

Node 探针（2026-12-24）：V2 池 quote=FXIon、reserves `82.21 FXIon / 26.481 WBNB`（均 18 位）→ `rate = '0.322114098041600778494100474394842476584357134168592628633986'`（60 位），`pool.address='0x…00b2'`、`version=2`。同池 WBNB 储备降到 `0.001 BNB`（<0.01）且 V3 `getPool` 全 ZERO → `null`。

#### 2.3.4 候选枚举与接管闸（`discoverMainPool` 完整 API，watcher 不调用但属 ledger 范围）

- `enumerateCandidates(provider, chain, token, {isNative, extraQuotes})`（L243-269）：
  - V2 quotes：`isNative ? [chain.usdt] : [...chain.v2Quotes, ...(extraQuotes||[]).map(lc).filter(q => q!==NATIVE_TOKEN_ADDRESS && q!==token && q!==ZERO)]`；按 `new Set(v2Quotes)` 去重，**保留首次出现序**（chain.v2Quotes 已含 WBNB 置顶）。
  - V3 quotes：`isNative ? [chain.usdt] : chain.v3Quotes`（不去重）。
  - 所有 `getPair`/`getPool` **并行**（`jobs` promise 数组 + `Promise.all`）；任一 reject → 整个 `enumerateCandidates` reject（不单点容错）。
  - 候选形状：V2 `{version:2, address:lc, quote:q, feeTier:null, reason:null}`；V3 `{version:3, address:lc, quote:q, feeTier:fee, factory:fa, reason:null}`（factory 为原始配置串，未 lc）。
  - 过滤掉零地址/空。返回顺序 = jobs 完成序（`Promise.all` 保持输入序）：V2 各 quote 按 Set 顺序，然后 V3 factory→quote→fee 嵌套顺序。
- `evaluateCandidate(provider, chain, cand, token, ctx)`（L272-342，**原地修改 cand**）：
  - `ctx` 来自 `discoverMainPool`：`{decimalsCache, quoteRates, bnbUsd, isNative, minTvlUsd, minNativeTvlBnb, maxStaleSec, coveredAddress, nowSec}`。
  - 本地 `pool={address:cand.address, version:cand.version, quote:cand.quote, token:token.address, feeTier:cand.feeTier}`。
  - **读状态（try）**：
    - V2：readV2State → decimals（并行，ctx.decimalsCache）→ assign token0/1/decimals → `assertPoolMatches` → **`cand.poolMeta = pool`** → `spot = spotFromReserves` → `cand.lastActivityTs = blockTimestampLast`；
      - `spot == null` → fail `zero_liquidity`（poolMeta 已写）；
      - `quoteIs0 = s.token0===pool.quote`；`tvlQuote = human(quote 侧储备, 对应 decimals) × 2`（双边估值）。
    - V3：readV3State → decimals → assign → assert → `cand.poolMeta = pool` → `cand.lastActivityTs = s.lastActivityTs`；`liquidity===0n` → fail `zero_liquidity`；`spot==null` → fail `zero_liquidity`；TVL：读 token/quote `balanceOf(cand.address)`（并行）→ `human(balT, tokenDec) × spot + human(balQ, quoteDec)`（`t0 = s.token0===token.address` 决定 decimals 取向）。
    - 任一异常 → `cand.error = err.message`，fail `read_error`（poolMeta 可能未写/已写；cand.spot 未写；cand.tvlBnb 无）。
  - `cand.spot = spot`。
  - **汇率**（try）：`isNative ? new Decimal(1).div(spot) : await resolveQuoteRateBnb(provider, chain, pool.quote, quoteRates)`；
    - 异常 → `cand.error` + fail `read_error`；
    - `null` → fail `no_quote_rate`；
    - `cand.bnbPerQuote = bnbPerQuote`；`cand.tvlBnb = tvlQuote.times(bnbPerQuote)`。
  - **僵死闸**（仅“是否开始接管”）：`cand.lastActivityTs != null && nowSec - lastActivityTs > maxStaleSec`（**严格 >**）→ 若 `cand.address !== coveredAddress` fail `stale_pool`；否则 `cand.staleExempt = true`（**仅此一闸豁免；流动性与 TVL 闸照常**）。
  - **TVL 闸**：`isNative` → `cand.tvlBnb.lt(minNativeTvlBnb)` fail `tvl_too_low`（=100 严格 `<`，等于放行）；非 native：`bnbUsd == null` → fail `no_quote_rate`；否则 `cand.tvlUsd = cand.tvlBnb.times(bnbUsd)`；`cand.tvlUsd.lt(minTvlUsd)` fail `tvl_too_low`（=5000 严格 `<`）。
  - 通过返回 cand（`reason` 仍为 null）。
  - 失败 `fail(reason)`：`cand.reason = reason; return cand`。
- `discoverMainPool(provider, chain, tokenAddress, o={})`（L360-390）：
  - `token={address:lc(tokenAddress)}`；`decimals = await readDecimals(provider, address, o.decimalsCache)`（失败传播）；`symbol = await readTokenSymbol(...)`（数字段容错 null）。
  - `ctx` 默认：`decimalsCache/quoteRates` 调用方 Map 或新 Map；`bnbUsd = o.bnbUsd ?? null`；`isNative = !!o.isNative`；`minTvlUsd = o.minTvlUsd ?? 5000`；`minNativeTvlBnb = o.minNativeTvlBnb ?? 100`；`maxStaleSec = o.maxStaleSec ?? 3600`；`coveredAddress = o.coveredPoolAddress ? lc(...) : null`；**`nowSec = Math.floor(Date.now()/1000)`（不可注入，见 EOQ-12）**。
  - `candidates = await enumerateCandidates(...)`；`await Promise.all(candidates.map(c => evaluateCandidate(...)))`。
  - 排序：`tvlBnb` 存在（Decimal；`0` 实际不会通过 TVL 闸但 truthy）→ `toNumber()`；否则 `-1`；`b - a` 降序；相等保持输入序（V8 稳定排序）。
  - `chosen = candidates.find(c => c.reason === null) || null`。
  - `uncoveredReason = chosen ? null : (candidates.length === 0 ? 'no_pool' : candidates[0].reason)`。
  - 返回 `{token:{address, decimals, symbol}, candidates, chosen, uncoveredReason}`。
- `discoverNativeRate(provider, chain, o={})`（L396-402）：`discoverMainPool(provider, chain, chain.wbnb, {...o, isNative:true, bnbUsd:null})`；无 chosen → **throw** `未找到合格的 ${chain.nativeSymbol}/稳定币汇率池（${chain.usdt}）: ${r.uncoveredReason}`；返回 r。
  - 注：`discoverMainPool` 内 `nowSec` 为实时；`evaluateCandidate` 只用 `nowSec` 判僵死。

#### 2.3.5 `createProvider` / 超时 provider（L413-429）

- `class TimedJsonRpcProvider extends ethers.JsonRpcProvider`：构造 `(url, chainId, timeoutMs, options)` 保存 `_timeoutMs`；重写 `_getConnection()`：`const conn = super._getConnection(); conn.timeout = this._timeoutMs; return conn`（每次请求克隆 FetchRequest 的 timeout；ethers 内部重试共享该截止时间）。背景：2026-12-05 实盘订阅后重锚因 TLS 握手挂起约 25s 失败并连累健康 WSS 被拆。
- `createProvider(httpUrl, chain, opts={})`：`timeoutMs = opts.fetchTimeoutMs ?? 8000`；返回 `new TimedJsonRpcProvider(httpUrl, chain.chainId, timeoutMs, { batchMaxCount:1, staticNetwork:true })`（`batchMaxCount:1` 避免套餐批量上限差异；`staticNetwork` 省网络探测）。
- `pool-discovery` 还 `module.exports` 重导 `CHAINS`（来自 chain-configs）。

---

### 2.4 `ankr-ws-client.js`

`class AnkrWsClient extends EventEmitter`；只负责连接与帧，不含业务（静默/滞后判定、状态重锚、计费统计在 watcher）。

#### 2.4.1 构造与 DEFAULTS（L19-79）

`new AnkrWsClient(opts)`：`!opts || !opts.url` → **throw** `AnkrWsClient: url 必填`。
- `DEFAULTS`（L19-27）：`pingIntervalMs:10000`、`heartbeatMs:30000`、`rpcTimeoutMs:8000`、`subAckMs:10000`、`reconnectMinMs:2000`、`reconnectMaxMs:60000`、`connectTimeoutMs:15000`。
- 各选项 `??` 回退（`0` 合法：`pingIntervalMs:0` 会变成 0ms interval；负值亦直接传 setTimeout/Interval）。
- 可参数化 RPC 方法（L49-51，缺省 eth 体系；Helius 场景）：`subscribeMethod='eth_subscribe'`、`unsubscribeMethod='eth_unsubscribe'`、`notificationMethod='eth_subscription'`。
- 内部状态：`_ws=null`、`_pingTimer/_heartbeatTimer/_reconnectTimer=null`、`_reconnectDelay=reconnectMinMs`、`_nextId=1`、`_pending=Map<id, {kind:'rpc'|'sub', resolve?, reject?, timer?, name?}>`、`_subs=Map<name,{name,params,subId,requested,waiters:[{resolve,reject,timer}]}>`、`_subById=Map<subId,name>`、`_stopped=false`、`_connectingSince=0`。
- `stats`（L65-78，初值）：`connects, reconnects, notifications, unknownNotifications, rpcRequests, rpcErrors, subscribeAcks, subscribeErrors, ackTimeouts, serverErrors, parseErrors, lastMessageAt`（均 0）。
- 方法：`isOpen()`（`_ws && readyState===WebSocket.OPEN`）、`getLastMessageAt()`、`maskedUrl()`（`url.replace(/\/ws\/[^/?]+/, '/ws/***')`）。

#### 2.4.2 事件契约（Rust 需等价回调/通道）

| 事件 | 参数 | 触发点 |
|---|---|---|
| `open` | 无 | `_onOpen`（重置退避、启 ping/heartbeat、先 emit 再 `_resubscribeAll`） |
| `close` | `string` `WSS 关闭: code=${code}${reason?` ${reason}`:''}` | socket close 回调：`_teardownSocket()` → emit → `_scheduleReconnect()` |
| `error` | `Error` | socket error（`WSS 错误: ${err.message}`）；JSON 解析异常（原 err）；RPC error 帧（`RPC 错误帧: ${JSON.stringify(msg.error).slice(0,300)}`） |
| `subscribed` | `(name, subId)` | 订阅 ack 成功且 sub 仍登记（先 resolve 所有 waiters 再 emit） |
| `subscribeError` | `(name, errorObj)` | 订阅 ack 带 error |
| `notification` | `(name, result)` | `method===notificationMethod && params.subscription !== undefined` 且 `_subById` 命中 |
| `unknownNotification` | `(subId, result)` | 通知的 subscription id 未登记（`unknownNotifications++`） |
| `unknownFrame` | `msg` | 非应答/非通知/无 error 的帧 |
| `heartbeatDown` | `string` `WebSocket 未连接，触发重连` | heartbeat 发现未 OPEN 且非握手/无重连排程 |
| `reconnectScheduled` | `{delay, attempt}` | `_scheduleReconnect`（attempt=`stats.reconnects` 自增后值） |

#### 2.4.3 连接/停止

- `connect()`（L94-114）：`if (this._stopped) return;`；`_connectingSince=Date.now()`（无时钟注入）；**不检查是否已连接**（重复调用会新建第二个 socket，旧 socket 泄漏）；`new WebSocket(url)`；挂 `open`、`message`（try `_onMessage(data)` catch `{parseErrors++; emit('error', err)}`）、`error`（包装）、`close`（`which reason` 处理 → `_teardownSocket()` → emit('close', ...) → `_scheduleReconnect()`）。注意 `data` 以 `data.toString()` 传 `_onMessage`。
- `stop()`（L117-122）：`_stopped=true`；清 `_reconnectTimer`；`_rejectAllPending(new Error('wss_stopped'))`；`_teardownSocket()`。**不清 `_heartbeatTimer`**（unref 且 tick 首行 `if (this._stopped) return`）；不替 `_ws` 触发 close 事件（listeners 已摘除）。
- `_teardownSocket()`（L321-340）：清 `_pingTimer`；所有 sub `subId=null, requested=false`；`_subById.clear()`；取 `_ws`、置 null、`removeAllListeners()`；挂一个 no-op `error` 监听（防止 CONNECTING 时 `terminate()` 异步 error 崩进程）；`CONNECTING → terminate()`，否则 `close()`。

#### 2.4.4 JSON-RPC 请求通道 `request(method, params, timeoutMs)`（L125-143）

- 未 OPEN：`stats.rpcErrors++`，reject `Error('wss_not_open: '+method)`（同步拒绝为 Promise rejection）。
- `id=_nextId++`；`_pending.set(id,{kind:'rpc',resolve,reject,timer})`；`timer=setTimeout(..., timeoutMs ?? _rpcTimeoutMs)`：超时删 pending、`rpcErrors++`、reject `wss_rpc_timeout: ${method}`；`stats.rpcRequests++`；`_send({jsonrpc:'2.0', id, method, params})`。
- `_send` 仅当 `isOpen()` 时 `ws.send(JSON.stringify(payload))`。
- 响应匹配（`_onMessage` L252-268）：`msg.id !== undefined && _pending.has(msg.id)` → 删 entry；`kind==='sub'` → `_onSubscribeResponse(entry.name,msg)`（**不清理 rpc timer**，其 timer 属于 waiter；sub pending 无 timer）；否则 `clearTimeout(timer)`；`msg.error` → `rpcErrors++`、reject `Error('wss_rpc_error: '+JSON.stringify(msg.error).slice(0,300))`；否则 resolve `msg.result`。

#### 2.4.5 订阅管理

- `addSubscription(name, params)`（L149-167）：
  - 已有 sub 且 `sub.subId` 真值 → 立即 `Promise.resolve(sub.subId)`（**注意：不等待在途 ack**）。
  - 否则取/建 sub `{name, params, subId:null, requested:false, waiters:[]}`（**注意：已存在 sub 时忽略新 params**）。
  - 返回新 Promise：waiter 挂 `sub.waiters`；timer `_subAckMs`：超时从 waiters 移除、**`sub.requested=false`**、`ackTimeouts++`、reject `Error('subscribe_ack_timeout: '+name)`（**quirk：多 waiter 时任一超时把 requested 清零，见 EOQ-10**）。
  - `if (this.isOpen() && !sub.requested) this._sendSubscribe(sub)`；断线时只登记，待 open 后 `_resubscribeAll`。
- `_sendSubscribe(sub)`（L237-242）：`sub.requested=true`；`id=_nextId++`；`_pending.set(id,{kind:'sub', name:sub.name})`；`_send({jsonrpc:'2.0', id, method:this._subscribeMethod, params:sub.params})`。
- `_resubscribeAll()`（L229-235）：所有 sub `subId=null; requested=false; _sendSubscribe(sub)`（重连自动重订阅；每个 ack 发 `subscribed`）。
- `_onSubscribeResponse(name,msg)`（L291-319）：
  - `msg.error`：`subscribeErrors++`；若 sub 存在：`requested=false`，取尽 waiters 清 timer 并 reject `Error(`${_subscribeMethod} 失败: ${JSON.stringify(msg.error).slice(0,300)}`)`；emit `subscribeError(name,msg.error)`；return（**sub 保留在 `_subs`，可再次 addSubscription 重试**）。
  - 成功：`subscribeAcks++`；若 sub 已被移除：`request(unsubscribeMethod,[msg.result],3000).catch(()=>{})` 并 return；否则 `requested=false; subId=msg.result; _subById.set(msg.result,name)`；resolve 全部 waiters（清 timer）；emit `subscribed(name,msg.result)`。
- `removeSubscription(name)`（L170-184）：不存在 → false；删 `_subs`；所有 waiter 清 timer + reject `subscription_removed: ${name}`；若 `sub.subId`：删 `_subById`，尽力 `request(_unsubscribeMethod,[sub.subId],3000).catch(()=>{})`（**不等待**）；返回 true。注意：在途 subscribe 的 `_pending` 条目保留，ack 后走「sub 已移除→退订新 id」分支。
- `hasSubscription(name)` → `_subs.has(name)`。
- `forceReconnect()`（L191-195）：`_reconnectTimer` 存在或 `_stopped` → false；否则 `_scheduleReconnect(0)` 并 true。**注意 `_scheduleReconnect(0)` 仍会按当前 `_reconnectDelay` 执行下一轮退避倍增**。

#### 2.4.6 心跳/重连

- `_onOpen()`（L199-209）：`connects++`；`_reconnectDelay=_reconnectMinMs`；重建 `_pingTimer`（每 `_pingMs`：若 open 则 `ws.ping()`；**不 unref**）；`_ensureHeartbeat()`；emit `open`；`_resubscribeAll()`。
- `_ensureHeartbeat()`（L211-227）：已存在则 return；否则 `setInterval` 每 `_heartbeatMs`：
  - `_stopped` → return；
  - `isOpen()` → `_reconnectDelay=_reconnectMinMs` → return；
  - `_reconnectTimer` 存在 → return（等排程）；
  - `_ws && readyState===CONNECTING && Date.now()-_connectingSince < _connectTimeoutMs` → return（握手宽限）；
  - 否则 emit `heartbeatDown` + `_scheduleReconnect()`。
  - `unref()`（若存在）。
- `_scheduleReconnect(delayMs)`（L361-373）：
  - `if (_reconnectTimer || _stopped) return;`（幂等）；
  - `_rejectAllPending(Error('wss_connection_closed'))`（**先于拆 socket**）；
  - `stats.reconnects++`；`_teardownSocket()`；
  - `delay = delayMs ?? _reconnectDelay`；`_reconnectDelay = Math.min(_reconnectDelay * 2, _reconnectMaxMs)`；
  - emit `reconnectScheduled({delay, attempt: stats.reconnects})`；
  - `setTimeout(() => { this._reconnectTimer=null; this.connect(); }, delay)`（timer 不 unref）。
  - 缺省重连序列：`2s → 4s → 8s → 16s → 32s → 60s → 60s…`；任一次 `_onOpen` 重置。
- `_rejectAllPending(err)`（L342-358）：遍历 pending：清 timer（如有）、`entry.reject && entry.reject(err)`；若 `kind==='sub'`：找 `_subs.get(entry.name)`，`requested=false`，取尽 waiters 清 timer reject err；最后 `_pending.clear()`（**不增 rpcErrors**）。

#### 2.4.7 帧解析 `_onMessage(data)`（L248-289）

1. `msg = JSON.parse(data.toString())`（JSON.parse 抛 → 外层 message handler `parseErrors++` + emit error；**不更新 `lastMessageAt`**）。
2. `stats.lastMessageAt = Date.now()`（任何成功解析的帧，含未知帧/通知/错误）。
3. 应答匹配（见 §2.4.4）。
4. 通知：`msg.method === this._notificationMethod && msg.params && msg.params.subscription !== undefined`（**`!== undefined` 兼容数字 id**）→ `notifications++`；`name=_subById.get(subscription)`；有 → emit `notification(name, msg.params.result)`；无 → `unknownNotifications++` + emit `unknownNotification(subscription, result)`。
5. `msg.error`（无匹配 id）→ `serverErrors++` + emit `error(Error('RPC 错误帧: '+JSON.stringify(msg.error).slice(0,300)))`。
6. 其它 → emit `unknownFrame(msg)`。

---

### 2.5 `external-market-watcher.js`

#### 2.5.1 构造 `new ExternalMarketWatcher(opts)`（L69-124）

**注入与默认**：
- `config = opts.config || {}`；`logger = opts.logger || {info(){},warn(){},error(){},debug(){}}`；`experimentId = opts.experimentId || 'external-watcher'`；`chain = opts.chain || CHAINS.bsc`；`onPrice = typeof opts.onPrice==='function' ? opts.onPrice : () => {}`。
- `_fetchTimeoutMs = config.fetchTimeoutMs ?? 8000`；`_quoteRateTtlMs = config.quoteRateTtlMs ?? 30000`；`_pingIntervalMs = config.pingIntervalMs ?? 10000`。
- 依赖注入捷径（L99-101）：**仅当 `opts.wsClient && opts.provider` 同时提供**时直接采用二者（不解析 env、不建 provider）；否则：
  - `explicitWs = config.wsUrl || config.endpoint || null`；
  - `urls = explicitWs && opts.provider ? { wsUrl: explicitWs, httpUrl:null } : resolveAnkrUrls(this.chain)`；
  - `_client = opts.wsClient || new AnkrWsClient({ url: explicitWs || urls.wsUrl, pingIntervalMs: _pingIntervalMs, ...(config.heartbeatMs != null ? {heartbeatMs} : {}), ...(config.rpcTimeoutMs != null ? ...), ...(config.subAckMs != null ? ...), ...(config.reconnectMinMs != null ? ...), ...(config.reconnectMaxMs != null ? ...) })`；
  - `_provider = opts.provider || createProvider(config.httpUrl || urls.httpUrl, this.chain, { fetchTimeoutMs: _fetchTimeoutMs })`；
  - 注意：`opts.provider` 单独提供而无 `opts.wsClient` 时会调用 `resolveAnkrUrls`（需 `ANKR_WS_URL`）以拿 wsUrl；无 `opts.provider` 时必须能解析 env（缺失会在构造器 throw，被引擎 `_initExternalMarketWatcher` catch 后告警降级）。
- `_factoryV2 = new ethers.Contract(this.chain.v2Factory, ABI.FACTORY_V2, this._provider)`。
- 内部：`_watches=Map<tokenLc, watch>`、`_pairToToken=Map<pairLc, tokenLc>`、`_quoteRateCache=Map<quoteLc,{rate,atMs}>`、`_decimalsCache=Map<addr,number>`、`_started=false`、`_stopped=false`、`_lastLogAt`（动态字段）。
- `stats`（L86-97）：`watchRequests, watched, unwatched, logsReceived, droppedForeignLogs, staleLogs, decodeErrors, priceEvents, anchorCount, subscribeFailures`（初值 0）。
- `_bindClientEvents()`（L126-142）：
  - `subscribed(name)`：`pair=_pairFromSubName(name)`；`watch = pair ? _watches.get(_pairToToken.get(pair)) : null`；无则 return；否则 `_anchorWatch(watch).catch(err => _log('error', '重锚失败 ...'))`（重连后重锚）。
  - `notification(name, log)`：`_onNotification(name,log).catch(err => { stats.decodeErrors++; _log('warn', '外盘日志处理异常 ...') })`。
  - `error(err)`：`_log('warn', '外盘 WSS 错误: '+err.message)`；`close(why)`：`_log('warn', '外盘 WSS 关闭: '+(why||'unknown'))`。
- `_log(level,msg)`（L144-151）：`fn = logger[level] || logger.info`；`fn.call(logger, this.experimentId, 'ExternalMarket', msg)`；**吞掉 logger 抛错**（不影响行情）。
- 订阅名：`_subName(pair) = 'pool:'+pair`；`_pairFromSubName(name)`：`typeof name==='string' && name.startsWith('pool:') ? name.slice(5) : null`（不 lc）。

#### 2.5.2 生命周期与查询（L161-192、280-290）

- `start()`：`if (_stopped) return; _started=true; _client.connect();`（**不重置 _stopped**；重复 start 会再次 connect，见 §4.20）。
- `stop()`：`if (_stopped) return; _stopped=true; _started=false; try _client.stop() catch{}; _watches.clear(); _pairToToken.clear();`。**不清 `_quoteRateCache/_decimalsCache/stats/_lastLogAt`**。
- `isWatching(token)`：`w=_watches.get(lc(token)); return !!(w && w.active)`。
- `getStats()`：`{ ...stats, activeWatches: active watch count, subscribedPairs: active watch 的 pair 数组（Map 插入序）, lastLogAt: _lastLogAt || null }`。
- `getWatch(token)`：`_watches.get(lc(token)) || null`。

#### 2.5.3 `watch({token, quoteToken=null, dexPool=null, platform=null})`（L202-277）

入口：`!token` → **throw** `watch: token 必填`；`_stopped` → **throw** `watcher 已停止`；`tokenLc=lc(token)`；若已有 watch 且 `active && pair` → **直接返回已有对象**（幂等；忽略新的 quoteToken/dexPool/platform）；`stats.watchRequests++`。

**① 池发现 `_discoverV2Pair({token:tokenLc, quoteToken, dexPool})`（L300-363）**，按优先级 1→4：
1. **dexPool**（非空且非零）：`try { s=await _readV2State(lc(dexPool)) }`；若 token0/token1 含 tokenLc → `quote = 另一侧`：
   - 若 `normQuote && quote !== normQuote` → **throw** `makeError('QUOTE_MISMATCH', 'dexPool ${dexPool} 配对币 ${quote} ≠ 毕业事件 quote ${normQuote}')`（**立即重抛，不继续 fallback**）；
   - 否则返回 `{pair: lc(dexPool), quote}`。
   - 若池不含目标 token → **静默继续标准发现**（不报错，尽管 dexPool 是毕业事件给的）；
   - 非 QUOTE_MISMATCH 异常（读失败/编码等）→ **吞掉继续标准发现**。
2. **权威 quote 列表**：`normQuote = quoteToken && lc(quoteToken) !== lc(ZERO) && lc(quoteToken) !== NATIVE_TOKEN_ADDRESS ? lc(quoteToken) : null`；`preferredQuotes` 顺序 = `[normQuote?]` + `[chain.wbnb 若不在]`；逐个 `_factoryV2.getPair(tokenLc, q)`；非空非 ZERO → 返回 `{pair: lc(pair), quote: q}`。
3. **候选枚举 `chain.v2Quotes`**：跳过已在 preferredQuotes 的 q；顺序遍历 getPair；首个非零返回。
4. **V3-only 探测**（谨慎：只在 V2 全无时）：`v3quotes = normQuote ? [normQuote, ...chain.v3Quotes.filter(q => q !== normQuote)] : chain.v3Quotes`；顺序：`for (const fa of chain.v3Factories) for (const q of new Set(v3quotes)) { const [a,b] = lc(tokenLc) < lc(q) ? [tokenLc,q] : [q,tokenLc]; for (const fee of chain.v3FeeTiers) { const pool = await f3.getPool(a,b,fee); if (pool && pool !== ZERO) { try { const liq = await new Contract(lc(pool), ABI.POOL_V3, provider).liquidity(); if (liq > 0n) throw makeError('V3_UNSUPPORTED', `主池仅在 PCS V3（pool=${lc(pool)} quote=${q} fee=${fee}）— 暂不自动卖`); } catch (err) { if (err.code === 'V3_UNSUPPORTED') throw err; } } } }`。
   - **语义要点**：遇到**第一个** `liquidity > 0n` 的 V3 池立即抛 `V3_UNSUPPORTED`（**不是找最深/最大**；顺序=classic→alpha × quote 顺序 × fee 档顺序）；
   - `liquidity()` 读异常吞掉继续；`getPool` 异常**不 catch**（直接冒泡）；
   - liquidity 为 0 的池忽略继续。
5. 均无 → **throw** `makeError('NO_V2_POOL', '未找到 ${tokenLc} 的 PCS V2 交易对（quote=${normQuote || 'WBNB/候选枚举'}）')`。
- getPair 异常不 catch（原样传播，无 `.code` → 引擎告警归 `WATCH_FAILED`）。

**② 池校验与元数据**（L210-237）：
- `state = await _readV2State(pair)`（无 blockTag = latest）；
- `member0=lc(state.token0)`, `member1=lc(state.token1)`；两者都不含 tokenLc → **throw** `PAIR_MISMATCH` `池 ${pair} 不含目标代币 ${tokenLc} (token0=${member0}, token1=${member1})`；
- `actualQuote = member0===tokenLc ? member1 : member0`；若 `quote && lc(quote) !== actualQuote` → **throw** `QUOTE_MISMATCH` `池 ${pair} 配对币 ${actualQuote} ≠ 预期 quote ${lc(quote)}`；
- 并行 `_readDecimals(state.token0/token1)`（走 `_decimalsCache`）；
- `pool = {address:lc(pair), version:2, token:tokenLc, quote:actualQuote, token0:member0, token1:member1, decimals0:d0, decimals1:d1}`。

**③ watch 对象**（L239-256）：
```
{ token: tokenLc, pair: lc(pair), quote: actualQuote, platform: platform || null, pool,
  reserve0: state.reserve0, reserve1: state.reserve1,
  cursor: null, active: false, lastEmitTx: null,
  lastPriceQuote: null, lastPriceBnb: null, lastEventAt: null, lastError: null }
```
先 `_watches.set(tokenLc, watchObj)`、`_pairToToken.set(pair, tokenLc)`，再订阅。

**④ 订阅**（L258-276）：
- `subName = 'pool:'+pair`；
- `await _client.addSubscription(subName, ['logs', { address: watchObj.pair, topics: [topicsForVersion(2)] }])`
  - 实际 JSON-RPC params：`['logs', {address: pair, topics: [[TOPIC0.V2_SWAP, TOPIC0.V2_SYNC]]}]`（外层 topics 数组第一个元素是 OR 列表；**仅订阅该 pair**，绝不 factory/router）。
- 成功 → `watchObj.active=true` → `await _anchorWatch(watchObj)`；
- 任何异常（含 ack 超时、订阅 error、anchor 失败）：`watchObj.active=false`；`stats.subscribeFailures++`；删除 `_watches/_pairToToken`；`try removeSubscription(subName) catch{}`；**throw `makeError(err.code || 'SUBSCRIBE_FAILED', '订阅 ${watchObj.pair} 失败: ${err.message}')`**（保留 err.code，如 `V3_UNSUPPORTED` 不会走到这里；通常无 code→SUBSCRIBE_FAILED）。
- 成功：`stats.watched++`；info 日志 `外盘订阅就绪 | ${tokenLc} pair=${watchObj.pair} quote=${watchObj.quote === this.chain.wbnb ? 'WBNB' : watchObj.quote} platform=${watchObj.platform || '?'}`；返回 watchObj。
- **竞态提示**：`subscribed` 事件在 `addSubscription` resolve 后同步触发，watcher 的 `subscribed` handler 会立即调 `_anchorWatch`；`_anchorWatch` 以 `watch._anchoring` 去重，后续 `watch()` 的 `await _anchorWatch` 复用在途 promise（只锚一次）。

**⑤ `unwatch(token)`**（L280-290）：无 watch → false；若 `pairToToken.get(pair)===tokenLc` 删除映射；删 `_watches`；`try removeSubscription('pool:'+w.pair) catch{}`；`stats.unwatched++`；info 日志 `外盘退订 | ${tokenLc} pair=${w.pair}`；返回 true。**不重置 `watch.active`**（对象已从 Map 摘除，isWatching=false；在途回调持有旧引用仍可能用 active=true 处理单笔，见 §4.19）。

**⑥ `_anchorWatch(watch)`**（L365-378）：
- `if (!watch || _stopped) return;`
- `if (watch._anchoring) return watch._anchoring;`
- 异步IIFE：`blockNumber = await _provider.getBlockNumber()`；`state = await _readV2State(watch.pair, blockNumber)`（**指定 blockTag 读**，保证与游标一致）；写回 `watch.reserve0/1 = state.reserve0/1`；`watch.cursor = {blockNumber: Number(blockNumber), logIndex: -1}`；`stats.anchorCount++`；debug 日志 `重锚 ${pair} @block ${blockNumber} reserve0=${...} reserve1=${...}`；finally 清 `watch._anchoring=null`。
- 语义：**每次（重）订阅 ack 后重锚**；`subscribed` handler 与 watch 首次均触发（去重）；anchor 失败在重连场景仅 `_log('error','重锚失败 ...')`；在首次 `watch` 场景导致整次 watch 失败并回滚。

**⑦ `_onNotification(name, log)`**（L380-459）——逐序：
1. `if (!log || !log.address) return;`（**不计任何 stat**）。
2. `pairFromName = _pairFromSubName(name)`；`token = _pairToToken.get(lc(log.address))`；`if (!pairFromName || lc(log.address) !== pairFromName || !token) { stats.droppedForeignLogs++; return; }`（**必须订阅名与地址一致且已登记**；非 active pair 日志丢弃计数）。
3. `stats.logsReceived++`；`watch = _watches.get(token)`；`if (!watch || !watch.active) return;`（此时不计 price）。
4. `blockNumber = parseBlockNumber(log)`；`logIndex = parseLogIndex(log)`（可 throw → 外层 catch `decodeErrors++` + warn）。
5. **游标门**：`if (watch.cursor) if (blockNumber < cursor.blockNumber || (blockNumber === cursor.blockNumber && logIndex <= cursor.logIndex)) { stats.staleLogs++; return; }`（严格大于才处理；同块同 index 视为 stale）。
6. `kind = classifyTopic0(lc(log.topics && log.topics[0]))`；`if (!kind) return;`（**不推进 cursor**）。
7. 解码：
   - `kind==='v2-sync'`：`dec = decodeV2Sync(log)`（**throw 不 catch** → 外层 catch `decodeErrors++`）；`watch.reserve0=dec.reserve0; watch.reserve1=dec.reserve1;`（不做 swap 信息）。
   - `kind==='v2-swap'`：`dec = decodeV2Swap(log)`（throw → 外层）；`try { swapInfo = swapFromV2(dec, watch.pool) } catch(err) { stats.decodeErrors++; warn('Swap 解码失败 ...'); return; }`（**不推进 cursor**）。
   - 其它（`v3-swap` 理论上订阅不到）：return。
8. **推进游标与时间**：`watch.cursor = {blockNumber, logIndex}`；`watch.lastEventAt = Date.now()`；`this._lastLogAt = watch.lastEventAt`（**此后任何价格跳过都保留 cursor 已推进**）。
9. **同 tx 去重**：`txHash = lc(log.transactionHash)`（缺失→`''`）；`if (kind==='v2-swap' && watch.lastEmitTx === txHash) return;`（仅对 Swap 生效；Sync 触发后设置 `lastEmitTx`，同 tx 的后续 Swap 跳过；同 tx 两个 Sync 不跳过）。
10. `spot = spotFromReserves(watch.pool, watch.reserve0, watch.reserve1)`；`if (!spot || !spot.isFinite() || spot.lte(0)) { warn('池储备为 0，跳过价格 ...'); return; }`。
11. `quoteRate = await this._getQuoteRate(watch.quote)`（**可能 throw → 外层 catch `decodeErrors++` + warn；cursor 已推进**）。
12. `priceBnb = spot.times(quoteRate)`；`if (!priceBnb.isFinite() || priceBnb.lte(0)) { warn('quote→BNB 汇率非法，跳过价格 ...'); return; }`。
13. 写 `watch.lastPriceQuote=spot; watch.lastPriceBnb=priceBnb; watch.lastEmitTx=txHash; stats.priceEvents++`。
14. 回调 **`this.onPrice({ tokenAddress: watch.token, pair: watch.pair, quoteToken: watch.quote, platform: watch.platform, priceQuote: spot, priceBnb, kind, swap: swapInfo, txHash, blockNumber, logIndex, eventTsMs: watch.lastEventAt })`**（**不 await**；shape：`swap` 为 `{side, amountToken, amountQuote, priceQuote}` 或 null；地址小写；`priceQuote/priceBnb` 为精度 60 Decimal；`txHash` 小写；`kind` `'v2-sync'|'v2-swap'`；`eventTsMs` 为墙钟 `Date.now()`）。
- 异常分层：`decodeV2Sync/decodeV2Swap/parse*/_getQuoteRate` 抛 → `_bindClientEvents` catch：`stats.decodeErrors++` + warn `外盘日志处理异常 ${name}: ${err.message}`；`swapFromV2` 抛 → 内部自行 `decodeErrors++` + warn 并 return（不抛出）。

**⑧ `_getQuoteRate(quote)`**（L461-473）：
- `q = lc(quote)`；`q === chain.wbnb` → `new Decimal(1)`（精度 60；不缓存）。
- `now = Date.now()`；缓存命中 `now - cached.atMs < _quoteRateTtlMs`（严格 `<`）→ 返回 `cached.rate`。
- `rate = await resolveQuoteRateBnb(this._provider, this.chain, q, new Map())`（**每次传全新 Map**：模块内汇率池缓存不跨调用复用；watcher 只缓存最终 rate）。
- `rate == null || !rate.isFinite() || rate.lte(0)` → **throw** `Error('quote→BNB 汇率不可得: '+q)`（无 code；触发外层 catch decodeErrors++）。
- 成功 `_quoteRateCache.set(q,{rate, atMs:now})`（`now` 为 await 前时刻）并返回。
- 汇率缓存无失败负缓存；RPC 异常直接传播；TTL 到期后并发多个 `_onNotification` 可能同时解析同 quote。

**⑨ 内部读转发**：`_readV2State(pair, blockTag)` → `readV2State(this._provider, pair, blockTag)`；`_readDecimals(address)` → `readDecimals(this._provider, address, this._decimalsCache)`（测试可覆写这两个方法与 `_discoverV2Pair`/`_getQuoteRate`）。

---

### 2.6 `external-trailing-exit.js`（纯函数）

`const Decimal = require('decimal.js')`（**默认实例 precision 20，ROUND_HALF_UP**；与 `swap-decoder` 的 precision 60 克隆**不是同一实例**）；`DEFAULT_DRAWDOWN_PCT = 25`。

`evaluateExternalTrailingExit(state, priceBnb, opts = {})`（L23-63）：

- 输入：`state`（可 null/undefined/缺键；可含任意额外键，浅拷贝保留）；`priceBnb`：string / number / Decimal / 可 `new Decimal(...)` 的值；`opts.drawdownPct`（缺省/`null` → 25；否则 `Number(v)`）；`opts.nowMs`（空/undefined → 内部 `null`，**不调用 Date.now**；传 0 保留 0）。
- 校验（顺序）：
  1. `drawdownThreshold = opts.drawdownPct == null ? 25 : Number(opts.drawdownPct)`；**非有限或 `<=0` 或 `>=100`** → **throw** `Error('external trailing exit: drawdownPct 非法 ('+opts.drawdownPct+')')`（`'25'` 合法；`0`/`100`/`-1`/`NaN`/`Infinity` 非法）。
  2. `try { price = new Decimal(priceBnb) } catch { throw Error('external trailing exit: priceBnb 非法 ('+priceBnb+')') }`；随后 `if (!price.isFinite() || price.lte(0)) throw Error('external trailing exit: priceBnb 必须为正有限数 ('+priceBnb+')')`。
     - 实测：`''`(空串)、`null`、`undefined`、`true`、`{}`、`'abc'` → **「非法」**；`'NaN'`、`'Infinity'`、`'-1'`、`'0'` → **「必须为正有限数」**；`'1e-400'` 合法（Decimal 支持指数，存 `1e-400`）。
- `next = { ...(state || {}) }`；`prevPeak = next.peakPriceBnb != null && next.peakPriceBnb !== '' ? new Decimal(next.peakPriceBnb) : null`（**空串/null/undefined 视为无峰；非法字符串会在此抛 DecimalError（不在上述 try 内，向上传播）**）。`nowMs = opts.nowMs != null ? opts.nowMs : null`。
- **分支 A（首笔/新高/持平）**：`prevPeak == null || price.gte(prevPeak)`：
  - `next.peakPriceBnb = price.toString()`（**保留输入全部数字，不按 precision 截断**；若传入 precision-60 Decimal，`toString()` 可长达 56~60 位，见 §4.13）
  - `next.peakAt = nowMs`；`next.lastPriceBnb = price.toString()`；`next.lastAt = nowMs`；`next.drawdownPct = 0`（number 0）；
  - 返回 `{ state: next, shouldSell: false, isNewPeak: true, drawdownPct: 0 }`。
  - **注意**：不清除旧 `triggeredAt`（若 state 曾触发后价格又创新高，`triggeredAt` 残留）；额外键（`pair/quoteToken/platform/lastEvent` 等）原样保留；**价格持平（`price.eq(prevPeak)`）也走本分支 `isNewPeak=true`、`peakAt/lastAt` 刷新、drawdown 归零**。
- **分支 B（回落）**：
  - `drawdown = prevPeak.minus(price).div(prevPeak).times(100)`（默认 precision 20 逐步舍入）；
  - `drawdownNum = drawdown.toNumber()`（转 IEEE double；可能略失精度，如 `33.333333333333333333 → 33.333333333333336`）；
  - `next.peakPriceBnb = prevPeak.toString()`（若 `prevPeak` 来自字符串/Decimal，保持原表示；注意与输入 peak 的字符串可能仅表示不同）；`next.lastPriceBnb = price.toString()`；`next.lastAt = nowMs`；`next.drawdownPct = drawdownNum`；**不更新 `peakAt`**；
  - `shouldSell = drawdown.gte(drawdownThreshold)`（**Decimal 20 位精确比较**；阈值是 JS number，decimal.js 与 number 比较经字符串化精确比较，实测 `'25.0'` 与 25 同）；
  - 若 `shouldSell`：`next.triggeredAt = nowMs`（否则不改旧值）；
  - 返回 `{ state: next, shouldSell, isNewPeak: false, drawdownPct: drawdownNum }`。
- Node 实测真值表：

| 输入序列（nowMs 递增，drawdownPct=25） | 实测结果 |
|---|---|
| `{}` + `'100'` | `peak='100', drawdownPct=0, isNewPeak=true, shouldSell=false` |
| `'120'` | `peak='120', isNewPeak=true, false` |
| `'110'` | `peak='120', shouldSell=false, drawdownPct=8.333333333333334`（Decimal 20 位计算后 `toNumber()` 的 double 值） |
| `'130'` | `peak='130'` |
| `'97.5'` | `shouldSell=true, drawdownPct=25, peak='130'` |
| `{}` + `'1'` 然后 `'0.75'` | 第二笔 `shouldSell=true`（恰 25%） |
| `{peak:'100'}` + `'74'` | `shouldSell=true, drawdownPct=26` |
| `{peak:'100'}` + `'99'` | `shouldSell=false, drawdownPct=1, isNewPeak=false` |
| `{peak:'0.00012'}` + `'0.00009'` | `shouldSell=true, drawdownPct=25` |
| `{peak:'100'}` + `'90'` 再 `'99'` | 峰仍 100；`'99'` 时 `isNewPeak=false, drawdown=1` |
| `{peak:'3'}` + `'2'` | `shouldSell=true, drawdownPct=33.333333333333336`（toNumber） |
| `{peak:'0.33333333333333333333'}` + `'0.25'` | `shouldSell=false`（peak 实为 1/3−ε，0.25 高于 75% 线一点点；Decimal 20 位精确判） |
| `{peak:'100', triggeredAt:5, foo:1}` + `'101'` | `state` 保留 `triggeredAt:5, foo:1`，新增 `peak='101', drawdownPct=0` |
| `{peak:'100'}` + `'100'` | `isNewPeak=true, shouldSell=false` |

---

### 2.7 引擎接线契约（`FourMemeWssTradingEngine`；M5 实现、M4 验收边界）

> 行号基准 HEAD `6c6d6700`。`FlapWssTradingEngine extends FourMemeWssTradingEngine`（`_wsConfigSectionName()='flapWs'`，`_wsPlatforms()=['flap']`）；`GangWssTradingEngine` 覆盖 `_wsPlatforms()=['gang']` 与 `_graduatedManualIntercept`（返回 true + 30min 去重告警，BAW 无法 PCS）。

#### 2.7.1 配置与初始化（L5658-5693）

- `_initExternalMarketWatcher()` 在 `_initializeDataSources()` 内、`_createCollectors()` 之后被同步调用（L846）；此时 `_experiment` 已注入，`_isLive` 已确定；**早于 `_initializeLiveTrader`（L1167）与 `_loadHoldingsLive`（L1174）**（因此 watcher 进程连接在外盘卖单触发前，live trader 已就绪）。
- 终止条件（按序）：
  1. `if (!this._isLive) return;`（virtual/backtest 不创建）。
  2. `platforms = this._wsPlatforms()`；`if (!platforms.some(p => p === 'fourmeme' || p === 'flap')) return;`（**仅 gang 被排除**；`both`=fourmeme+flap 启用）。
  3. `cfg = this._mergedWsConfig().externalMarket || {}`（`_mergedWsConfig` = `{...baseConfig[section], ...experiment.config[section]}` **顶层浅合并**：实验级 `externalMarket` 对象会整体覆盖默认对象，不会深合并缺键）。
  4. `if (cfg.enabled === false) return;`（缺省/`undefined`/非 `false` 均**启用**；`0`/`'false'` 也会启用，见 §4）。
  5. `dd = cfg.drawdownSellPct == null ? 25 : Number(cfg.drawdownSellPct)`；`!Number.isFinite(dd) || dd <= 0 || dd >= 100` → **throw** `Error('externalMarket.drawdownSellPct 非法: '+cfg.drawdownSellPct)`（**在 try 之外，直接令引擎初始化失败**）。
  6. `this._externalDrawdownSellPct = dd`。
- `try`：require watcher；`new ExternalMarketWatcher({ config: cfg, logger: this.logger, experimentId: this._experimentId, onPrice: (evt) => this._onExternalMarketPrice(evt).catch(err => logger.error(..., '价格回调处理异常: ...')) })`；`start()`；`_externalMarketEnabled=true`；`_externalMarketRetryMs = Number.isFinite(cfg.retryIntervalMs) && cfg.retryIntervalMs >= 1000 ? cfg.retryIntervalMs : 15000`；info 日志：
  `🌐 外盘订阅=on 回撤线=${dd}% 仅持仓毕业票（PCS V2 执行；WSS 断线自动重连/重锚）`。
- `catch`：`_externalMarketWatcher=null`；`_externalMarketEnabled=false`；error 日志 `外盘 watcher 初始化失败（不自动降级卖腿，保持 ERROR 可见）: ${err.message}`；`_notifyLiveAlert('⚠️ 外盘行情 watcher 初始化失败', `${err.message}；毕业持仓将由原内盘卖腿接管之外的告警人工处置（需排查 ANKR_WS_URL/配置）`)`（best effort `.catch(()=>{})`）。
  - ⚠行为语义：初始化失败（如 `ANKR_WS_URL` 缺失/构造抛错）后 watcher 为 null，**没有任何 token 被加入 `_externalManagedTokens`**，故内盘卖腿抑制不生效；引擎会走原有毕业票自动卖路由 PCS（见 EOQ-2）。
- 默认配置 `config/default.json`：`fourmemeWs.externalMarket` 与 `flapWs.externalMarket` 完全相同：
  `{ "enabled": true, "drawdownSellPct": 25, "quoteRateTtlMs": 30000, "retryIntervalMs": 15000, "fetchTimeoutMs": 8000 }`
  （watcher 还接受 `pingIntervalMs`、`heartbeatMs`、`rpcTimeoutMs`、`subAckMs`、`reconnectMinMs`、`reconnectMaxMs`、`wsUrl`/`endpoint`、`httpUrl`，默认配置未列）。
- 周期重试 interval：`_runMainLoop`（L1674-1680）中仅在 watcher 非空时注册 `this._intervals.externalMarketRetry = setInterval(() => this._retryExternalMarketWatcher().catch(err => logger.error(..., 'ExternalMarket', '外盘接管周期检查异常: '+err.message)), this._externalMarketRetryMs || 15000)`；`stop()` 先统一清 `_intervals`（L1919-1923）。

#### 2.7.2 状态字段（构造函数 L158-163）

```
_externalMarketWatcher = null
_externalMarketEnabled = false
_externalDrawdownSellPct = 25
_externalManagedTokens = new Set()      // token(lower) 已交由外盘策略接管 → 抑制原内盘卖腿
_externalTrailingStates = new Map()     // token(lower) → { peakPriceBnb, lastPriceBnb, drawdownPct, peakAt?, lastAt?, triggeredAt?, pair?, quoteToken?, platform?, lastEvent? }
_externalWatchInfo = new Map()          // token(lower) → { quoteToken, dexPool, platform }
_externalAlerted = new Map()            // token(lower) → 最近告警类型（按 err.code 去重）
_externalWatchPending                  // 懒初始化 Map<token(lower), Promise<boolean>>（构造未置，首次 arm L5709）
_externalMarketRetryMs                 // init 成功时设置（默认 15000）
```

#### 2.7.3 挂载时机

1. **毕业事件**（`_handleGraduation(info)` L6242-6279；collector `onGraduation` L1339-1342，先 `_eventWriter.enqueue('graduation', platform, info)` 再 `_handleGraduation(info)`）：
   - `_factorAggregator.noteGraduation(info)`；`token = _tokenPool.getToken(info.token,'bsc')`；仅 `token && token.status==='bought'` 才处理。
   - live：`qty = Number(this._getHolding(info.token)?.amount ?? 0)`；**先**按平台告警：gang 平台文本（`🎓 gang 持仓代币毕业（需人工处置）…BAW…`）或非 gang 文本（`🎓 持仓代币毕业（需人工处置）` + `请尽快到 PancakeSwap 手动处置: ${info.token}`）；**然后** `if (this._externalMarketWatcher && qty > 0)`：
     - `armPlatform = token.platform || (info.quote !== undefined ? 'fourmeme' : null)`；
     - `_armExternalMarketWatch(info.token, { quoteToken: info.quoteToken || info.quote || null, dexPool: info.dexPool || null, platform: armPlatform }).catch(err => logger.error(..., '毕业挂外盘订阅异常 ...'))`（**不 await**）。
   - 采集器 `info` 形状（来自 collector）：flap `LaunchedToDEX`（`flap-ankr-ws-collector.js` L840-882）：`{token, dexPool: lowerAddr(d[1]), tokenAmount, fundsBnb, fundsQuote, quoteToken（_nonBnbQuoteTokens.get 或 null）, blockNumber, blockTimeMs, txHash}`；four.meme `LiquidityAdded`（`fourmeme-ankr-ws-collector.js` L750-785）：`{token, offers, quote: lowerAddr(d[2])（零地址=BNB 盘）, fundsBnb, blockNumber, blockTimeMs, txHash}`（**无 `dexPool`/`quoteToken` 字段**；引擎 `quoteToken: info.quoteToken || info.quote || null`，零地址进 watcher 后 `normQuote` 视为 null；`platform` 兜底 `info.quote !== undefined ? 'fourmeme'`）。
   - 非 live：走既有 `_emitGraduationSell`（virtual 毕业全清），外盘零接线。
2. **启动持仓恢复**：`_loadHoldingsLive()` 尾部（L6605-6606）`if (this._externalMarketWatcher) await this._registerGraduatedHoldingsForExternalMarket();`（位于 `setInitialPositions`/`_restoreHeldTokenPoolState`/`_reconcileLiveCash` 之后）。
   - `_registerGraduatedHoldingsForExternalMarket()`（L5759-5781）：遍历 `_getAllHoldings()`；跳过空 token 或 `amount<=0`；`gi = await _liveGraduatedInfo(t)`（异常 warn continue）；`!gi.graduated` continue；`token = _tokenPool.getToken(t,'bsc')`；`n++`；`await _armExternalMarketWatch(t, { quoteToken: gi.quoteToken, platform: token?.platform || null })` —— **不传 `dexPool`**（EOQ-3）；全部后若 `n>0` info 日志 `重启恢复：${n} 个持仓毕业票已交由外盘行情接管`（n 计数=毕业持仓数，不等于成功订阅数）。
   - `_liveGraduatedInfo(t)`（L5622-5650）：FA state `st && st.graduated` → 直接 `{graduated:true, quoteToken: st.quoteToken ?? null}`（**内存短路，不查 DB quoteToken；st.quoteToken 多为 null → 依赖 watcher 用 WBNB/候选发现**）；否则 DB `wss_events.select('kind,payload').eq('token_address',t).in('kind',['graduation','token_quote_set']).limit(10)`：`gradRow=rows.find(kind==='graduation')`，`quoteRow=rows.find(kind==='token_quote_set')`；返回 `{graduated: !!gradRow, quoteToken: gradRow?.payload?.quoteToken || quoteRow?.payload?.quoteToken || null}`；DB 异常 → error 日志 `毕业持久回查失败...`，返回 `{graduated:false, quoteToken:null}`（fail-closed 不挂）。
3. **周期重试**：每 `retryIntervalMs`（≥1000，默认 15000）调 `_retryExternalMarketWatcher()`（见 §2.7.4）。

#### 2.7.4 `_armExternalMarketWatch` / `_disarmExternalMarketWatch` / 周期重试

- `_armExternalMarketWatch(tokenAddress, {quoteToken=null, dexPool=null, platform=null}={})`（L5697-5741）：
  1. `if (!this._externalMarketWatcher) return false;`；
  2. `t=lc(tokenAddress)`；**立即** `_externalManagedTokens.add(t)`；`_externalWatchInfo.set(t,{quoteToken,dexPool,platform})`；若 `_externalTrailingStates` 无 t → 置 `{peakPriceBnb:null, lastPriceBnb:null, drawdownPct:null}`（已有则**保留，不重置峰值**）；
  3. 若 `watcher.isWatching(t)` → return true；
  4. 若在途 `_externalWatchPending.has(t)` → 返回同一 promise；
  5. 建立 promise（存入 pending map；finally 删除）：
     - `w = await watcher.watch({token:t, quoteToken, dexPool, platform})` → 写 state `st.pair=w.pair; st.quoteToken=w.quote; st.platform=w.platform || platform`；`_externalAlerted.delete(t)`；info 日志 `🎓 外盘行情已接管 | ${symbol||t.slice(0,10)} pair=${w.pair} quote=${w.quote===chain.wbnb?'WBNB':w.quote}`；返回 true。
     - 失败：`kind = err.code || 'WATCH_FAILED'`；error 日志 `外盘订阅失败 | ${symbol} ${t}: ${err.message}`；若 `_externalAlerted.get(t) !== kind` → 记录 kind 并 `_notifyLiveAlert('⚠️ 外盘订阅失败（人工处置）', `${symbol} 已毕业出外盘，但外盘行情订阅失败: ${err.message}。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: ${t}`)`（best effort）；返回 false。
     - **失败仍保留 `_externalManagedTokens`**（接管态保持、旧卖腿持续抑制、周期重试）。
- `_disarmExternalMarketWatch(tokenAddress)`（L5744-5756）：`t=lc`；`wasManaged = _externalManagedTokens.delete(t)`；删 `_externalTrailingStates/_externalWatchInfo/_externalAlerted`；若有 watcher → `try unwatch(t) catch{}`；`wasManaged` 时 info 日志 `外盘接管结束/退订 | ${t}`。**不删 `_externalWatchPending`**。
- `_retryExternalMarketWatcher()`（L5784-5822）：
  - `if (!watcher) return;`
  - 遍历 `[..._externalManagedTokens]` 快照：
    1. `holding=_getHolding(t)`；若 `!holding || !(Number(holding.amount)>0)` → `_disarmExternalMarketWatch(t)` 并 continue。
    2. 若 `!watcher.isWatching(t)` → `info=_externalWatchInfo.get(t)||{}`；`await _armExternalMarketWatch(t, info)`（重新发现/订阅；失败 kept managed 下轮再试）。
    3. `st=_externalTrailingStates.get(t)`；`if (!st || st.peakPriceBnb==null || st.lastPriceBnb==null) continue;`
    4. `try`：`r = evaluateExternalTrailingExit(st, st.lastPriceBnb, { drawdownPct: _externalDrawdownSellPct, nowMs: Date.now() })`；若 `r.shouldSell` → `watch=watcher.getWatch(t)`；`await _triggerExternalTrailingExitSell(t, { tokenAddress:t, pair: st.pair || watch?.pair || null, quoteToken: st.quoteToken || watch?.quote || null, platform: st.platform || watch?.platform || null, priceBnb: new Decimal(st.lastPriceBnb), kind:'retry', txHash:null, blockNumber:null, logIndex:null }, r.state)`；`catch` warn `回撤重试评估失败 ${t}: ${err.message}`。
  - 语义：不依赖新 tick；上次卖单失败（冷却已过）在此重试；setInterval 不 await 上一轮（可能重入）；`_trigger...` 内有 `_sellingTokens`/冷却守卫。
  - 注：重试传入 `st.lastPriceBnb` 重复评估；若 `st.lastPriceBnb===peak` → 分支 A（isNewPeak true，shouldSell false，且会把 state 的 `drawdownPct` 归 0、`peakAt/lastAt` 更新，但 `st` 不回写该 `r.state`，只在 shouldSell 时透传）。

#### 2.7.5 价格回调 `_onExternalMarketPrice(evt)`（L5825-5870）

1. `if (!_externalMarketEnabled || !_isLive) return;`
2. `t=lc(evt.tokenAddress||'')`；非 `_externalManagedTokens` → debug `忽略非接管代币价格回调 ${t}` 并 return。
3. `holding=_getHolding(t)`；`token=_tokenPool.getToken(t,'bsc')`；`if (!holding || !(Number(holding.amount)>0) || !token || token.status!=='bought') { _disarmExternalMarketWatch(t); return; }`。
4. `prev=_externalTrailingStates.get(t)||{}`；`try r = evaluateExternalTrailingExit(prev, evt.priceBnb, { drawdownPct:_externalDrawdownSellPct, nowMs: evt.eventTsMs || Date.now() })`；异常 warn `外盘价格评估失败 ${t}: ...` 并 **return（state 不更新）**。
5. 合成新 state：`{...r.state, pair: evt.pair || prev.pair || null, quoteToken: evt.quoteToken || prev.quoteToken || null, platform: evt.platform || prev.platform || null, lastEvent: {kind: evt.kind||null, txHash: evt.txHash||null, blockNumber: evt.blockNumber ?? null, logIndex: evt.logIndex ?? null}}`；写回 map。
6. `if (r.isNewPeak)` → debug `外盘${prev.peakPriceBnb == null ? '首笔' : '新高'} | ${symbol} priceBnb=${st.peakPriceBnb}` 并 return（**继续新高/持平不卖**）。
7. `if (r.shouldSell)` → `await _triggerExternalTrailingExitSell(t, evt, st)`。

#### 2.7.6 触发硬出口 `_triggerExternalTrailingExitSell(tokenAddress, evt, state)`（L5873-5948）

1. 守卫：`!_externalMarketEnabled || !_isLive || !_externalMarketWatcher` → false；`_sellingTokens.has(t) || _buyingTokens.has(t)` → false；`_sellCooldownUntil.get(t)` 且 `Date.now() < cd` → false。
2. `holding/token` 校验同回调；不满足 → `_disarmExternalMarketWatch(t)` return false。
3. `now=Date.now()`；`bnbUsd=_getBnbUsd()||0`；`priceBnbStr = state.lastPriceBnb || String(evt?.priceBnb ?? '')`；`priceBnb = Number(priceBnbStr)`（**JS double 转换，极小价格可能失精度/下溢**）；`currentUsd = bnbUsd>0 && priceBnb>0 ? priceBnb*bnbUsd : 0`；`!(currentUsd>0)` → warn `外盘触发价无 USD 锚，跳过（等待下一笔）| ...` return false。
4. `faFactors`：`try _factorAggregator.buildFactorMap(t, now) || {} catch {}`（吞异常）。
5. `buyPrice = token.buyPrice || holding.averagePurchasePrice || null`（与 `_emitSellSignal` 取错序：那边是 holding 优先）；`factors = {...faFactors, currentPrice: currentUsd, profitPercent: buyPrice>0 ? ((currentUsd-buyPrice)/buyPrice)*100 : null, holdDuration: token.buyTime ? (now-token.buyTime)/1000 : null}`。
6. `strategy`（硬出口等价体，非策略库腿）：
   ```js
   { id:'externalTrailingExit', name:`外盘回撤止盈全清（峰值下跌${_externalDrawdownSellPct}%）`,
     action:'sell', cards:'all', sellPercentage:1, bypassDebounce:true, priority:0,
     lockTokenAfterSell:false, maxExecutions:null, cumulativeLossLockPct:null, emitMetadata:null }
   ```
7. `meta = { externalMarket: { pair: state.pair || evt?.pair || null, quoteToken: state.quoteToken || evt?.quoteToken || null, platform: state.platform || evt?.platform || null, peakPriceBnb: String(state.peakPriceBnb), triggerPriceBnb: String(priceBnbStr), drawdownPct: state.drawdownPct, thresholdPct: _externalDrawdownSellPct, source: 'ankr_wss', eventKind: evt?.kind || 'retry', txHash: evt?.txHash || null, blockNumber: evt?.blockNumber ?? null, logIndex: evt?.logIndex ?? null } }`；`strategy.emitMetadata = meta`。
8. info 日志 `📉 外盘回撤触发卖出 | ${symbol} peak=${state.peakPriceBnb} price=${priceBnbStr} drawdown=${Number(state.drawdownPct).toFixed(2)}% (阈值 ${_externalDrawdownSellPct}%) pair=${state.pair || evt?.pair}`。
9. **`result = await _emitSellSignal(token, strategy, factors, null, null, null)`**（绕过 `_evaluateSellPath` 的 `factorSellFilter`/确认窗/卖点类型门层；仍受 `_emitSellSignal` 内 `_manualSellLocks`、`_sellingTokens`、接管闸 id 例外（§2.7.7）、live 冷却约束）。
10. 成功 → `_disarmExternalMarketWatch(t)`；info `✅ 外盘回撤卖出成交/清仓 | ...`；return true。失败 → warn `外盘回撤卖单未成功（保留接管态，按冷却重试）| ... ${result?.reason||''}`；return false（保留 managed/peak，靠冷却+15s 重试）。
- 备注：`strategy.emitMetadata` 经 `_emitSellSignal` L4416 合并进 `signal.metadata`；`processSignal` L6060-6061 将其透传到 trade metadata（仅该段）。策略退出 kind：`classifyExitKind(strategy)` 在 `_emitSellSignal` 成功分支调用——该 strategy 无 condition，归 `'other'`（不触发纠错回补）。`sellPercentage` 字段虽携带 `1`，但 `_emitSellSignal` 的 sizing 用 `cards:'all'` → `soldN=tokenCards` → `sellPct=1`（无卡/机制关 → 1）。

#### 2.7.7 内盘卖腿抑制点（全部 7 处；均带 `_isLive && _externalManagedTokens.has(lc(token))` 守卫，即 non-live 恒不拦）

| # | 位置（`FourMemeWssTradingEngine.js`） | 行为 |
|---|---|---|
| 1 | `_scanBurstCooldown` L3730 | 跳过（continue） |
| 2 | `_scanStalledSellLegs` L3846 | 跳过 |
| 3 | `_scanHoldingsStopLoss` L3923 | 跳过（含扫描兜底/毕业重试路径） |
| 4 | `_evaluateSellPath` 入口 L4215-4217 | `return {success:false, reason:'外盘回撤策略接管中（原自动卖腿抑制）'}`（先于策略评估与去抖 touch） |
| 5 | `_reconfirmAndSell` 入口 L4289-4291 | 同上（去抖 fire 后重评也拦） |
| 6 | `_emitSellSignal` 接管闸 L4337-4340 | 若 managed 且 `strategy?.id !== 'externalTrailingExit'` → `{success:false, reason:'外盘回撤策略接管中（原自动卖腿抑制）'}`（唯一放行 `externalTrailingExit`） |
| 7 | `_executeSell` 全清成功分支 L4646-4648 | 若 managed → `_disarmExternalMarketWatch(signal.tokenAddress)`（自动卖/手动卖全清成功后统一退订；`fullyClosed` 判据 L4600 = PM 余仓 `<=0`） |

- **手动卖**：`_executeManualSell`（定义 L5452-5544）**不走** `_emitSellSignal`、不检查 managed → 手动意志最高，不受接管闸；live 下仍走 `_liveGraduatedInfo` → `_ensurePcsTrader`（L5497-5510）；执行经 `_executeSell(signal, signalId, {...meta, signalId}, traderOverride)` 直调（L5526）；若清仓成功则命中 #7 退订。
- **其他卖路径**：`_handleGraduation` virtual 分支 `_emitGraduationSell` 不受影响（non-live）；live 下无自动毕业卖（告警+挂 watcher）。

#### 2.7.8 毕业票 PCS 路由与 `_ensurePcsTrader` 交界（执行细则归 M5 traders spec）

- `_ensurePcsTrader()`（L5954-5965）：懒加载单例 `_pcsTrader`：
  - `if (this._pcsTrader) return this._pcsTrader;`
  - `traderFactory.createTrader('pancakeswap-v2', rpcUrl ? {network:{rpcUrl}} : {})`，`rpcUrl` 取自主 trader `this._trader.network?.rpcUrl`；
  - `setLogger(this.logger, this._experimentId)`（修复 2026-10-24 构造期 `this.log is not a function` 事故）；
  - `await setWallet(this._trader.wallet.privateKey)`（**同钱包、私钥从既有 wallet 对象取，不新增明文存储点**）；
  - `shareSignerFrom(this._trader)`（**nonce 红线：共享 wallet+NonceManager，同地址单一 nonce 源；新 trader 不得自建 NonceManager**）；
  - info 日志（module `GraduatedPcs`）`PCS V2 trader 就绪（毕业票外盘卖）: ${addr}`。
- `_executeSellLive(signal, signalId, metadata, holding, sellPct, traderOverride)`（定义 L4990-5160；毕业路由/options 段 L5036-5070）：
  - `trader = traderOverride || null`；若 `!trader && gradInfo.graduated`（`gradInfo = await _liveGraduatedInfo(signal.tokenAddress)`）：
    - `if (this._graduatedManualIntercept(signal, gradInfo)) return {success:false, reason:'gang 毕业票人工处置（BAW 不适用外盘，已告警）', graduatedManual:true};`（基类 false；gang 覆盖 true；拦截点在 `_ensurePcsTrader` 之前防读 `privateKey` 崩溃）；
    - `trader = await _ensurePcsTrader()`；info 日志 `毕业票自动卖路由 PCS V2 外盘 | ...`。
  - `pcsRoute = trader && trader === this._pcsTrader`；options 分流：
    - PCS：`{ slippage: Math.min(Math.max(this._liveSlippagePct/100, 0.001), 0.5), quoteAddress: gradInfo.quoteToken || null, quoteToken: gradInfo.quoteToken || null }`（**不带 `minOutRatio/expectedNativeOut/slippageTolerance/maxGasPrice`**——羊高 30min 熔断事故反证：陈旧 L1 锚必拒）。
    - 内盘：`{ slippageTolerance, maxGasPrice, minOutRatio, expectedNativeOut }`。
  - `sellResult` 调 `trader.sellToken(...)` 外包 try/catch（trader throw 转 `{success:false, reason}` 不冒泡，进入 `_executeSell` 连败/冷却/30min 熔断，L297-305 单测反证）。
- `_executeManualSell` live 分支（L5497-5510）同款：graduated → 拦截/`_ensurePcsTrader` → `traderOverride`；virtual 不路由 PCS（`_trader` 恒 null 防 TypeError）。
- 外盘 `externalTrailingExit` 卖单最终走同一 `_executeSell → _executeSellLive → _ensurePcsTrader → PancakeSwapV2Trader.sellToken`；`quoteAddress` 取自 `state.quoteToken`（由 watcher `watch` 返回的 `w.quote`，即实际池配对币；非毕业事件原值兜底）。

#### 2.7.9 停止与清理（`stop()` L1914-1972）

- `stop()`：先清全部 `_intervals`（含 `externalMarketRetry`）；debouncer clear；停采集链顺序 `eventWriter → senderResolver → collectors`（红线顺序）；**其后**关闭外盘：`try await this._externalMarketWatcher.stop() catch err logger.error('ExternalMarket', '外盘 watcher 停止失败: ...')`；`_externalMarketWatcher=null`；`_externalMarketEnabled=false`；清空 `_externalManagedTokens/_externalTrailingStates/_externalWatchInfo/_externalAlerted`。**不显式清 `_externalWatchPending`**（见 EOQ-8）。

#### 2.7.10 告警/日志/metadata 契约汇总

- Logger 三参：`logger[level](experimentId, module, message)`；本模块 module 字符串：`'ExternalMarket'`（watch/arm/retry/price/trigger/init 失败）、`'FourMemeWssTradingEngine'`（init 成功横幅）、`'GraduatedPcs'`（`_ensurePcsTrader`）、`'ManualTrade'`（毕业票手工卖路由 PCS）。
- Telegram：`_notifyLiveAlert(title, message)` 先 `logger.error(experimentId,'LiveAlert', `${title} | ${message}`)`，再若 `_telegramNotifier` 发送 `⚠️ [${experimentId}] ${title}\n${message}`（异常 warn 不阻断）。
- 告警去重：`_externalAlerted` 以 `err.code || 'WATCH_FAILED'` 为 kind；同 token 同 kind 只发一次；成功订阅后删除。
- 触发卖单留痕（signal 与 trade metadata `externalMarket`，字段见 §2.7.6 第 7 项）；其余信号零变化。外盘价**不写 FA、不写 `wss_price_ticks`**（无任何 DB 写路径）。
- 源码锁断言相关文案（M5 改代码不得破坏）见 §1.3。
- 峰值为**进程内存态**（`_externalTrailingStates`）：重启/stop 清空；无 DB 持久化；重启后首个外盘成交价重新成为峰值（台账 T322 遗留条目明确）。

---

## 3. 算法与判据（汇总伪代码 / 状态机）

### 3.1 watcher 订阅与日志处理状态机

```
start(): _stopped? return; _started=true; client.connect()
  client 'subscribed'(name):
      pair = name startsWith 'pool:' ? name.slice(5) : null
      watch = pair ? _watches.get(_pairToToken.get(pair)) : null
      if watch: _anchorWatch(watch)   // 重锚（幂等：_anchoring）
  client 'notification'(name, log):
      _onNotification(name,log).catch => decodeErrors++, warn
  client 'error'/'close' => warn only（watcher 不主动 forceReconnect；重连由 client heartbeat/backoff 负责）

watch({token,quoteToken,dexPool,platform}):
  validate token, !_stopped
  existing active+pair ? return existing
  watchRequests++
  {pair,quote} = discoverV2Pair(...)         // 见 §2.5.3① 1→4
  readV2State(pair) → member0/1 必须含 token 否则 PAIR_MISMATCH
  actualQuote = 另一侧; quote 若给了且 != actualQuote → QUOTE_MISMATCH
  decimals0/1 = readDecimals 并行
  pool = {...}
  watch = {token,pair,quote,platform,pool,reserve0,reserve1,cursor:null,active:false,...}
  _watches.set(token, watch); _pairToToken.set(pair, token)
  try:
     await client.addSubscription('pool:'+pair, ['logs',{address:pair, topics:[topicsForVersion(2)]}])
     watch.active = true
     await _anchorWatch(watch)
  catch err:
     watch.active=false; subscribeFailures++; delete maps; removeSubscription; throw makeError(err.code||'SUBSCRIBE_FAILED', ...)
  watched++; log; return watch

_anchorWatch(watch):
  if _stopped or !watch return; if _anchoring return it
  blockNumber = getBlockNumber()
  state = readV2State(pair, blockNumber)
  watch.reserve0/1 = state.reserve0/1
  watch.cursor = {blockNumber: Number(blockNumber), logIndex: -1}
  anchorCount++; debug log
  // finally _anchoring = null

_onNotification(name, log):
  if !log?.address return
  pairFromName = sub name; token = pairToToken[lc(log.address)]
  if !pairFromName || lc(log.address)!==pairFromName || !token: droppedForeignLogs++; return
  logsReceived++; watch = _watches.get(token); if !watch?.active return
  bn = parseBlockNumber(log); li = parseLogIndex(log)   // throw → outer decodeErrors++
  if cursor && (bn < cursor.bn || (bn===cursor.bn && li <= cursor.li)): staleLogs++; return
  kind = classifyTopic0(lc(topics[0])); if !kind return
  if v2-sync: d=decodeV2Sync(log); watch.reserve0/1 = d.reserve0/1
  elif v2-swap: d=decodeV2Swap(log); try swapInfo=swapFromV2(d, watch.pool) catch {decodeErrors++; warn; return}
  else return
  watch.cursor = {bn, li}; watch.lastEventAt = Date.now(); _lastLogAt = lastEventAt
  txHash = lc(log.transactionHash)
  if kind==='v2-swap' && watch.lastEmitTx === txHash: return
  spot = spotFromReserves(watch.pool, reserve0, reserve1)
  if !spot || !finite || <=0: warn; return
  quoteRate = await _getQuoteRate(watch.quote)          // throw → outer decodeErrors++
  priceBnb = spot * quoteRate
  if !finite || <=0: warn; return
  watch.lastPriceQuote=spot; lastPriceBnb=priceBnb; lastEmitTx=txHash
  priceEvents++; onPrice({tokenAddress,pair,quoteToken,platform,priceQuote,priceBnb,kind,swap,txHash,blockNumber,logIndex,eventTsMs})
```

### 3.2 池发现判定（watcher 实际路径 vs pool-discovery 完整路径）

- watcher `_discoverV2Pair` 判定 = `dexPool`（含 token 且 quote 匹配则采用；quote 冲突 QUOTE_MISMATCH 重抛；读失败/不含 token 回落）→ `normQuote` → WBNB → `v2Quotes` → V3 first-liquid 探测（V3_UNSUPPORTED）→ `NO_V2_POOL`。
- `pool-discovery` 接管闸判定序 = 读状态（`zero_liquidity`/`read_error`）→ `bnbPerQuote`（`no_quote_rate`/`read_error`）→ 僵死（`stale_pool`，现池豁免）→ TVL（`tvl_too_low`；native ≥100 BNB，非 native `tvlUsd` 需 `bnbUsd` 否则 `no_quote_rate`，≥5000 USD）。
- 排序/选中：TVL BNB 降序、未算出者垫底；`chosen = 首个 reason===null`；`uncoveredReason` = 无候选 `no_pool` 否则最高 TVL 候选的 reason。

### 3.3 `ankr-ws-client` 订阅状态机（单 name）

```
States: absent | registered(idle) | requested(pending ack) | active(subId) | removed
addSubscription:
  absent → register(requested=false, waiters=[]), make waiter
  active(subId) → return subId immediately (no waiter)
  registered/requested → append waiter (params ignored if existing)
  open && !requested → sendSubscribe(requested=true, pending{kind:sub,name}, id++)
  timeout(subAckMs): remove waiter; requested=false; ackTimeouts++; reject
ack ok: subscribeAcks++; sub missing? unsubscribe(id,3000) : {requested=false; subId=id; byId[id]=name; resolve waiters; emit subscribed}
ack err: subscribeErrors++; sub? {requested=false; reject waiters}; emit subscribeError
remove: delete; reject waiters; if subId: byId.delete; request(unsubscribeMethod,[id],3000).catch; return true
disconnect: _rejectAllPending(wss_connection_closed) (waiters rejected; subs remain); teardown clears subId/requested/byId
open: reset backoff; ping interval; heartbeat ensure; emit open; resubscribeAll (all subs requested+send)
```
重连触发：socket `close` 事件；heartbeat 每 30s 检查未 OPEN 且无 reconnectTimer 且非合法握手窗 → `heartbeatDown` + `_scheduleReconnect`；`forceReconnect` 立即（delay 0）。

### 3.4 回撤退出引擎状态机

```
arm(graduated holding): managed.add; trailingState = {peak:null,last:null}; watch(...)
  watch 成功 → state.pair/quote/platform 写入；alerted 清
  watch 失败 → 保持 managed + 保留 state + alert(once per code) + 15s retry
price event: managed? holding>0 & token.status=bought? else disarm
  r = evaluateExternalTrailingExit(prev, priceBnb, {drawdownPct, nowMs: eventTsMs||now})
      throw → warn, state 不变
  state = {...r.state, pair/quote/platform/lastEvent}
  isNewPeak → debug, 不卖
  shouldSell → triggerSell
triggerSell(state, evt):
  guards (enabled/live/watcher/selling/buying/cooldown)
  holding/token 无效 → disarm, false
  priceBnb = Number(lastPriceBnb || evt.priceBnb); currentUsd = bnbUsd*priceBnb (>0 否则 warn skip)
  factors = FA.build(now)∪{currentPrice: currentUsd, profitPercent, holdDuration}
  strategy = externalTrailingExit(cards:'all', sellPercentage:1, bypassDebounce:true, emitMetadata)
  _emitSellSignal(...)  // 手动锁/冷却/接管闸 id 例外
  success → disarm + unwatch; fail → warn, 保留 managed 与峰值，按冷却重试
15s retry:
  for managed: holding<=0? disarm; !watching? re-arm(info); state 无峰? skip;
  evaluate(state, lastPriceBnb): shouldSell? triggerSell(evt kind='retry')
清仓成功 (_executeSell fullyClosed): disarm+unwatch
stop: watcher.stop + 清 map/set/enabled
```

---

## 4. 边界与反例（含事故反证与差分 fuzz 点）

| # | 边界/反例 | 行为（JS 实测/源码） | 来源 |
|---|---|---|---|
| 4.1 | 25% 恰线 | `peak=100, price=75` → `drawdown=25`、`gte(25)` 真 → 卖；`peak=0.00012, price=0.00009` → 25 卖；`peak=100, price=74` → 26 卖 | `_test_external_trailing_exit`；Decimal 恰线裁定 |
| 4.2 | 继续新高/持平 | `price >= prevPeak` → `isNewPeak=true`、更新 `peakPriceBnb/peakAt/lastAt`、`drawdownPct=0`、不卖；相等价格也算新高 | 同上 |
| 4.3 | 峰值只增不减 | 100→90→99：峰恒 100；`isNewPeak=false`；99 时 drawdown=1；不卖 | 同上 |
| 4.4 | 首笔直接跌 25% | `1 → 0.75` 第二笔即卖（峰=首笔） | 同上 |
| 4.5 | 参数校验 | `drawdownPct` 必须有限且 `(0,100)`（0/100/负数/NaN/Infinity throw）；price 必须正有限（`0/-1/NaN/Infinity` → 「必须为正有限数」；`''/null/undefined/abc` → 「非法」） | §2.6 实测 |
| 4.6 | 无峰/空串峰 | `peakPriceBnb == null || === ''` 视为无峰（首笔）；`'0'` 不是空→有峰但 `new Decimal('0')` 作为 prevPeak 会在后续 `div(0)` 出 Infinity（非法状态，未防御；fuzz 覆盖） | 源码 L39-40 |
| 4.7 | 残留 `triggeredAt` | 触发后若价格创新高，`next` 浅拷贝保留旧 `triggeredAt`；回落未达线也不清 | §2.6 实测（EOQ-7） |
| 4.8 | `drawdownPct` 字段为 Number | state 里存 `drawdown.toNumber()`（IEEE double），例如 `100→120→110` 得 `8.333333333333334`、`3→2` 得 `33.333333333333336`；**判定用 Decimal**（`gte`），不用 Number | 实测 |
| 4.9 | 非对称小数取整 | `peak='0.33333333333333333333'`、`price='0.25'` 时 0.25 高于 75% 线极微 → 不算 25%；不得用 float 近似 | probe |
| 4.10 | topic0 大小写 | `classifyTopic0` 不 lower，调用方必须 lower；`classifyLog` 内部 lower | probe |
| 4.11 | blockNumber/logIndex 安全整数 | `parseInt` 后必须安全整数；>2^53−1、负数、非 hex → throw `blockNumber 非法: ...`；在 watcher 内触发外层 `decodeErrors++` 且 cursor 不推进 | 源码 L42-49 |
| 4.12 | 短/畸形日志 | `topics.length<3` / `data` 不足字数 / 零 quote → 各自 throw 文案；`topicAddress` 不校验长度；`dataWords` 截断尾段 | §2.2 |
| 4.13 | **Decimal 精度双轨（Rust 阻塞风险）** | `swap-decoder` 精度 60，`spotFromReserves` 可输出 56~60 位字符串（probe：`1000000000000000001/3000000000000000001` → 56 位）；`external-trailing-exit` 用默认 decimal.js 精度 20：构造器保留全部输入数字，**算术（minus/div/times）每步舍入到 20 位有效数字**（ROUND_HALF_UP），`peakPriceBnb` 首次可直接存 56 位字符串。60 位输入 vs 20 位舍入可影响末位判定；`rust_decimal` 仅 ~28-29 位、解析 56 位字符串失败 → 必须选 bigdecimal 或约定规范（EOQ-1） | probe + §2.6 |
| 4.14 | 同 tx 去重 | Sync 先发价（`lastEmitTx=tx`），同 tx Swap 跳过；**仅当 Sync 已 emit 后**；Swap 先到（无 Sync）也会尝试发价；同 tx 两个 Sync 不去重。非 WBNB quote 首次 `_getQuoteRate` 需 await RPC 时，紧接的同 tx Swap 可能在 `lastEmitTx` 写入前通过去重检查 → 可能重复/乱序发价（EOQ-5） | `_test_external_market_watcher` 第 4 项 + 源码 L428/435 |
| 4.15 | 异地址/迟到日志 | 非 active pair（订阅名与地址不符或无登记）→ `droppedForeignLogs++` 且不触发价格；同块 `logIndex <= cursor.logIndex` 或更小块 → `staleLogs++`；cursor 初值 `{blockNumber: anchorBlock, logIndex:-1}` → **同 anchor 块任意 logIndex≥0 均接受**（EOQ-6） | 测试第 3 项；源码 L394-400 |
| 4.16 | V3-only | 无 V2 池时，V3 探测按 factory→quote→fee 顺序，遇到第一个 `liquidity>0n` 立即抛 `code='V3_UNSUPPORTED'`，**不建立任何订阅**；`liquidity()==0` 忽略；`liquidity()` 读异常吞掉；`getPool` 异常冒泡 | 测试第 8 项；源码 L341-362 |
| 4.17 | quote rate dust | V2 (quote,WBNB) 池 WBNB 储备 `< 0.01 BNB`（`human(...,18)`，严格 `<` 才弃）→ 降级 V3；均无 → `null` → `_getQuoteRate` throw → watcher 外层 catch **`decodeErrors++` + 丢弃本次价格（cursor 已推进）** | 源码 L199-206、L461-473；probe |
| 4.18 | 重连重锚 | `subscribed` 事件每次触发重锚，`anchorCount++`；重锚失败仅在事件路径 log error（watch 保持 active 旧 cursor）；首次 watch 的 anchor 失败会整次回滚（active=false/删除订阅/`subscribeFailures++`） | 测试第 5 项；源码 L127-133、L365-378、L258-273 |
| 4.19 | 退订/清仓 | `unwatch` 删除并 `removeSubscription`；此后该 pair 日志 → droppedForeignLogs；清仓成功 → `_disarmExternalMarketWatch`（删 4 张 map + unwatch）；手动卖清仓同样触发（#7） | 测试第 6 项；引擎 L4646 |
| 4.20 | 订阅失败 | `watch` 失败：回滚 `_watches/_pairToToken`、`subscribeFailures++`、尽力退订、抛带 code 错误（`err.code||'SUBSCRIBE_FAILED'`）；引擎 `_arm` 保留 managed、ERR 日志、同类告警一次、15s 重试；重试成功写 pair 并清 alerted | 测试第 7 项（`_arm` 失败） |
| 4.21 | 初始化失败 | `ANKR_WS_URL` 缺失/非法 → 构造器 throw → 引擎 catch：watcher=null、enabled=false、ERROR+Telegram；无 managed 抑制；旧卖腿仍可由毕业路由走 PCS（与台账“不回落旧卖腿盲卖”存在语义张力，EOQ-2） | 引擎 L5685-5692 |
| 4.22 | 重启恢复 | 仅恢复已毕业且 `amount>0` 持仓；`_liveGraduatedInfo` FA `graduated=true` 短路（不取 DB quoteToken）；否则查 `wss_events` graduation/token_quote_set；**arm 不传 dexPool**；峰值从新进程第一笔外盘价重算；恢复期间 `_arm` 串行 await | 引擎 L5759-5781、L6606、L5622-5650 |
| 4.23 | 毕业挂载边界 | 仅 `token.status==='bought'` 且 `qty>0`；`platform = token.platform || (info.quote !== undefined ? 'fourmeme' : null)`；four.meme `quote` 零地址经 `normQuote` 归 null；flap `quoteToken` 可能 null（BNB 盘）→ 用 dexPool/寻找 WBNB | 引擎 L6242-6272；collector info 形状 |
| 4.24 | 旧卖腿抑制 | 仅 `_isLive` 且 managed；7 点全拦；`externalTrailingExit` 唯一放行；手动卖直调 `_executeSell` 不受限；非 live 零影响 | 测试第 7 项；引擎 L3730/3846/3923/4215/4289/4337 |
| 4.25 | 卖单失败保留接管 | `_emitSellSignal` 失败（冷却/无 USD 锚/链上失败）→ 不 disarm、不 unwatch、峰保留；15s 周期重试且受 `_sellingTokens/_sellCooldownUntil` 守卫；全清成功才 disarm | 测试第 6 项；引擎 L5873-5948 |
| 4.26 | 无 USD 锚 | `_getBnbUsd()<=0` 或 `priceBnb<=0` → warn 跳过（不卖、不丢峰），等下一笔/下轮 | 引擎 L5886-5893 |
| 4.27 | 周期重试重入 | setInterval 不等待上一轮；`_trigger...` 有 `_sellingTokens`/冷却守卫；`_arm` 有 pending map 去重；但 `_arm` 成功写 state 无 `_sellingTokens` 互斥 | 引擎 L1674-1680、L5784-5822 |
| 4.28 | 配置边界 | `enabled===false` 仅字面 false 关；`drawdownSellPct` 非 null 非有限或越界 → **初始化 throw**；`retryIntervalMs` 非法（<1000/NaN/非数）→ 15000；`quoteRateTtlMs` 无校验；实验级 `externalMarket` 浅覆盖整体替换默认段 | 引擎 L5662-5682 |
| 4.29 | stop 顺序/清理 | `stop()` 先清 interval，收集链 eventWriter→senderResolver→collectors，然后 watcher.stop；清空 4 状态容器；不重置 `_externalWatchPending`/watcher 内部 stats/quote/decimals cache | 引擎 L1940-1972 |
| 4.30 | 源码锁/回测零接线 | 上述 §1.3 正则必须保持；`BacktestEngine` 不得 require/引用 | `_test_external_trailing_exit` 第 4 项 |

**建议差分 fuzz 点**：
1. `evaluateExternalTrailingExit`：随机（Decimal string）价格序列 × 阈值 `[0.1, 25, 99.9]`，重点构造恰线/60 位小数/科学计数法/20 位舍入边界。
2. `swapFromV2/spotFromReserves/spotFromSqrtPriceX96`：随机 uint112/uint256 储备、非对称 decimals（0..36）、随机 token0/quote 方向；验证异常文案与 null 分支。
3. `decodeV2Swap/decodeV2Sync/decodeV3Swap`：随机 data 长度 0..10 字、随机 topics 长度、补码边界（`2^255−1`、`2^255`、`2^256−1`）。
4. `pool-discovery`：随机候选集/储备/流动性/时间戳/quoteRate，覆盖四道闸顺序、失败 reason 归属、sorted chosen、covered 豁免。
5. watcher 日志序列随机重放：随机 block/logIndex（含同位/回退/同 tx Sync+Swap/多 tx/foreign address/未知 topic0/畸形 data），断言 cursor、stats、onPrice 序列。
6. ankr-ws-client 协议帧重放：随机 ack/error/通知/未知帧/断连/重连/resubscribe 顺序，验证 waiters 拒绝与重订阅。
7. 引擎 bridge（M5）：随机毕业/恢复/订阅失败/触发失败/重试/手动卖/清仓事件，验证 managed 集、告警去重、退订、metadata。

---

## 5. 停用模块耦合

- **narrative / Jev / GMGN / 作弊门 / buyPoint / pointType / sellPointType / 策略包**：本模块**零耦合**；不读写任何 FA 因子键（不调 `FourMemeFactorAggregator` 写路径）；不定义 pointType/sellPointType/门臂/因子键；`externalTrailingExit` 是引擎硬出口等价对象，**不在策略库**、不过 `_evaluateSellPath`、不过 `sellGateLayer`/`factorSellFilter`/确认窗，仅受 `_emitSellSignal` 的 `_manualSellLocks`、`_sellingTokens`、接管闸（id 例外）、live 冷却与 `_executeSell` 约束。
- **gang**：引擎 `_wsPlatforms().some(fourmeme|flap)` 排除 gang-only；gang 毕业票走 `_graduatedManualIntercept` 人工处置（不在本模块迁移）；`gang` collector/BAW 属 Gate 0 不迁。
- **BacktestEngine**：零接线（无 `ExternalMarketWatcher`/`externalTrailingExit`；回测没有外盘订阅，毕业票回测仍走既有毕业/卖腿逻辑）。
- **OPB / legacy preBuy / 叙事直调**：无耦合。
- **对拍要求**：本模块无 `active:false` 类型/臂/因子键需要临时开启；但引擎桥接的 `_externalManagedTokens` 行为必须按 §2.7.7 七个抑制点逐点对拍（测试可在 M5 临时注入 managed Set 验证）。

---

## 6. 外部依赖注入与测试隔离

现有 JS 可注入 seam（Rust 应保留对应 trait/接口，避免隐藏全局）：
1. **watcher**：`opts.provider`（RPC：`call`/`getBlockNumber`）、`opts.wsClient`（EventEmitter；`connect/stop/isOpen/addSubscription/removeSubscription`）、`opts.chain`（默认 BSC）、`opts.onPrice`、`opts.logger`、`opts.experimentId`。测试约定 `wsClient && provider` 同时注入以跳过 env/AnkrWsClient 创建；或注入后覆写 `_discoverV2Pair/_readDecimals/_readV2State/_getQuoteRate`（测试现状）。
2. **AnkrWsClient**：`opts.url` + 所有时延/超时参数 + RPC 方法名参数；无时钟注入（`Date.now` 直读；Rust 需 Clock trait 以确定性测心跳/退避）。
3. **pool-discovery**：所有函数显式 `provider` 参数；`decimalsCache/quoteRates` 调用方 Map；`discoverMainPool` 的 `nowSec` **当前不可注入**（内部 `Date.now()`，EOQ-12）；`QUOTE_DECIMALS` 模块级全局（Rust 避免全局可变，改为显式上下文/缓存对象）。
4. **swap-decoder / chain-configs / external-trailing-exit**：纯函数零 IO/零时钟；仅 `resolveAnkrUrls` 读 `process.env.ANKR_WS_URL`（Rust 接受参数/env 读取在装配层）。
5. **引擎**：`_externalMarketWatcher` 可直接注入桩（单测现状）；`_notifyLiveAlert` 注入；`evaluateExternalTrailingExit` 为纯函数可独立测；`Date.now` 在引擎侧直读（M5 单测需接管）。
6. **Rust 注入建议**：
   - `trait EvmRpc { async fn call(&self, to, data) -> Result<Vec<u8>>; async fn block_number(&self) -> Result<u64>; }`（或直接方法：`get_pair/get_pool/get_reserves/token0/token1/decimals/slot0/liquidity/observations/liquidity_balance`，便于 fixture 回放；注意 ethers 超时语义→per-request timeout）。
   - `trait WsTransport`（`connect/send/close` + incoming frame stream）与 `trait Timer`/`Clock`（ping/heartbeat/subAck/reconnect 退避/`lastMessageAt`/`connectingSince`/`eventTsMs`/`lastActivityTs` 的 now）。
   - watcher 的 `onPrice` 回调（同步/异步桥接；注意 JS 不 await，Rust 需明确并发或串行——建议保持「cursor 先更新、价格计算可异步」的语义，但必须决定是否保留 JS 乱序竞态，EOQ-5）。
   - 日志 trait：`log(level, experiment_id, module, message)`，吞异常/容错。

---

## 7. Fixture 录制需求

统一约定：JSON 文件；大整数用十进制字符串（避免 JSON number 精度丢失；注意 `js-numeric` codec 当前不支持 `$jsBigInt`，见 `js-numeric.md` §6.1）；Decimal 值同时记录精确字符串与（必要时）`toNumber` 值；时间/时钟通过显式字段注入；每个用例带 `id`、`jsExpected`；对拍方式 `node scripts/rust-parity/compare.cjs --js a.json --rust b.json`（或扩展 codec）。所有 fixture 录制须在基线 commit 跑 JS 生成，并标注 commit。

| Fixture 路径（建议） | 覆盖 | 必含用例 |
|---|---|---|
| `rust/fixtures/collector/external-trailing-exit.json`（core-pure-modules 已登记的固定路径/id） | `evaluateExternalTrailingExit` | 真值表全序列（`100→120→110→130→97.5`）；恰线（`100/75`、`0.00012/0.00009`、`1/0.75`、`0.33333333333333333333/0.25`）；>25%（`100/74`）；未破峰（`100→90→99`）；相等峰；`state` 含额外键与残留 `triggeredAt`；错误参数（drawdownPct 0/100/-1/NaN/'25'；price `''/null/undefined/true/{}/'abc'/'NaN'/'Infinity'/'-1'/'0'/'1e-400'`）；60 位 Decimal 输入与 20 位舍入边界（`phase=60`）；`nowMs` 缺省/0/null；`peakPriceBnb` 非字符串（Decimal/数字） |
| `rust/fixtures/collector/external-market-chain-config.json` | chain-configs | 全部地址/数组断言（含大小写/lc 后值）；`EVENT_SIGS`/`TOPIC0` 逐字；`topicsForVersion(2/3/其它)`；`classifyTopic0` 命中/未命中/大写；`resolveAnkrUrls` 各 env 形态（缺失/空白/短 key/尾斜杠/正常；env 作为输入参数） |
| `rust/fixtures/collector/external-market-swap-decode.json` | swap-decoder | V2 Sync（2 字/3 字/不足）；V2 Swap（合法 buy/sell、token0=quote 反向、四金额、topics 不足/data 不足、矛盾/全零）；V3 Swap（7 参/9 参、负 amount、int256 边界、sqrtPriceX96=0/1/2^96、数据不足）；`spotFromReserves`（0 储备、非对称 decimals 0..36、token0/quote 双向）；`spotFromSqrtPriceX96`（decimals 差正/负/0，token0 双向）；`swapFromV3`；`formatNumeric`（<1e-18→null、舍入、非有限）；`topicAddress`/`dataWords`/`toInt256` 边界；`parseBlockNumber/LogIndex` 非法与 2^53−1/2^53 |
| `rust/fixtures/collector/external-market-pool-discovery.json` | pool-discovery | `readDecimals`（缓存命中/数值校验 0/36/37/-1/小数/非数）；`readTokenSymbol`（正常/异常）；`readV2State/readV3State`（含 observationIndex 0/>0/observations 异常）；`anchorPool` v2/v3/未知版本/配对不符；`readPoolSpot`；`resolveQuoteRatePool`（WBNB 恒 1 不缓存；V2 命中；V2 dust→V3 降级；V3 多池 liquidity 排序；全空 null；cache 命中；非法 rate 不缓存）；`enumerateCandidates`（isNative/extraQuotes/去重/排序/零地址过滤）；`evaluateCandidate`（四闸与优先级、covered 豁免仅僵死、TVL 边界 100/5000、bnbUsd null、READ_ERROR）；`discoverMainPool`（排序/chosen/uncoveredReason）；`discoverNativeRate` catch 消息；RPC 请求序列（fixture 以 eth_call 请求→响应表录制）；`createProvider` 参数（timeout/options） |
| `rust/fixtures/collector/external-market-ws-client.json` | ankr-ws-client | 原始 WS 帧序列 + 时钟步进：open→ping/heartbeat；sub ack 成功/错误/超时/移除在途；notification 命中/未知；unknownFrame；error 帧；请求应答/超时/error；断连→`_rejectAllPending`→重连退避 2/4/8/…/60→open 重置→`_resubscribeAll`；heartbeat 未 OPEN/CONNECTING 宽限/超时触发；forceReconnect；stop 拒绝 `wss_stopped`；parse error；stats 全字段；maskedUrl。**真实录一帧 ANKR BSC eth_subscribe + 一条 logs 通知作为形状锚** |
| `rust/fixtures/collector/external-market-watcher.json` | watcher | 原始 log 对象（eth 日志 JSON）+ 注入 provider 响应 + 假 client 事件序列：pool discovery 四优先级（dexPool 正常/读失败/不含 token/quote 冲突；normQuote/零地址/native；v2Quotes；V3-only V3_UNSUPPORTED；NO_V2_POOL）；PAIR_MISMATCH/QUOTE_MISMATCH；订阅参数逐字（仅 active pair + topics 双层）；anchor 游标与重锚（subscribed 事件/首锚失败回滚）；Sync/Swap 解码与价格（小数例：`2000e18/10e18`、quoteRate `0.5` → `priceQuote=0.005, priceBnb=0.0025`）；同 tx 去重（含冷 quote rate 慢 RPC 竞态路径）；stale/foreign/未知 topic/畸形 log；quote rate TTL/失败/WBNB 恒 1；unwatch；stop；stats/getStats |
| `rust/fixtures/collector/external-market-t322-replay.json`（可选，真实形状） | T322 端到端数值锚 | 羊高：`token=0xd1ad…7777`、`quote=0xf1ba6f…`（FXIon `0x9b8e…eea1`）、储备 `82.21 FXIon / 752,186,181.24 羊高`、quote→BNB `0.07326169797`、spot `1.09295e-7` → priceBnb `8.007158e-9`；`_resolveRoute` 二跳 `[token, FXIon, WBNB]`（执行侧归 M5）；回撤序列 `8.007158e-9` 为首峰（具体价格序列需从真实日志录制，或仅锁上述单点换算） |
| 引擎接线（M5 fixture，建议 `rust/fixtures/engine/external-market-wiring.json`） | M5 | 配置解析/非法 `drawdownSellPct` throw/`enabled===false`；init 条件（virtual/gang/enabled false/env 缺失告警降级）；arm 失败保留 managed/告警去重；restore（FA state 短路/DB 回查/不传 dexPool/空持仓跳过）；毕业挂载（flap dexPool/quoteToken、fourmeme quote 零地址）；7 个抑制点；触发卖单策略对象与 metadata 字段逐字；失败保留/15s 重试；手动卖清仓 disarm；stop 清理 |

**录制说明**：`_test_external_market_watcher.cjs` 当前所有数据均为内联 stub（pool/provider/client）；`ankr-ws-client.js`、`pool-discovery.js` 完整 API、`swap-decoder.js` V3 细节**没有任何直接单测文件**（仅 watcher 测试内一小段纯函数断言），这五份 fixture 是 M4 对拍的主要数据资产。真实 ANKR 帧可脱敏（保留结构/地址/数值），不要提交 key。

---

## 8. Rust 结构与切片建议

### 8.1 `richer-collector` 模块布局（建议）

```
richer-collector/src/
  external_market/
    mod.rs                 // 聚合导出；ExternalMarketWatcher
    chain_configs.rs       // S1：常量、CHAINS、EVENT_SIGS、TOPIC0、ABI 最小描述、topics_for_version、classify_topic0、resolve_ankr_urls（env 读取参数化）
    swap_decoder.rs        // S2：U256/I256 解码、dataWords、topic_address、parse_block/log_index、spot/swap 纯函数、format_numeric
    pool_discovery.rs      // S3：Rpc trait + 读原语、anchor_pool、read_pool_spot、resolve_quote_rate_pool/bnb、enumerate_candidates、evaluate_candidate、discover_main_pool/native_rate
    ankr_ws_client.rs      // S4：WsTransport + Timer/Clock traits、AnkWsClient 状态机、事件枚举、stats
    external_market_watcher.rs // S5：Watcher 状态机、watch/disarm、notification pipeline、订阅事件
  external_trailing_exit.rs // S6：evaluate_external_trailing_exit（纯函数；Decimal 策略见 §8.4）
```

- **大整数**：`U256`（建议 `ruint`/`alloy-primitives` 或 workspace 已有 BigInt 依赖；**禁止 u128**）；`dataWords` 产出 `[U256; N]` 或 `Vec<U256>`（要求 ≤32 字节；JS 未校验超 256 位则取整段 BigInt——需在规格/实现里明确拒绝或截断，建议按 JS `BigInt('0x'+64hex)` 精确支持任意大整再在 `to_int256` 映射，UTF/BigUint 亦可）。`int256` 补码转换按 `v >= 2^255 ? v - 2^256 : v`。
- **地址/字节**：统一小写 `[u8;20]` 或 `String` lower；hex 解析接受 `0x`/大小写混合，行为对齐 `ethers`/`String(data)`；`topicAddress` 的“不校验长度”行为需明确是否复刻或收紧（建议复刻并对畸形输入 fixture 标注）。
- **ABI 编码**：RPC 请求/响应带完整 calldata/return-data 层；fixture 可录制 `(to, data) → (result)` 表，Rust 测试用 mock RPC 回放；生产用真实 JSON-RPC 客户端（含 per-request timeout / `batchMaxCount=1` 语义 / `staticNetwork` 不做 eth_chainId 探测——或说明不再需要该优化）。
- **WebSocket**：用 `tokio-tungstenite`（或项目统一 WS 库）；`WsTransport` trait 封装 connect/send/ping/close 与消息流；Timer/Clock 注入使 heartbeat/subAck/reconnect 可确定性单测。事件表见 §2.4.2。**订阅 `eth_subscribe('logs', params)` 的 ack/notify 映射与 `_subById` 反向表必须保留**。
- **JSON 帧**：保留 `serde_json::Value`/手写解析的容错顺序（id→通知→error→unknown）；RPC `id` 数字；通知 `subscription` 可为字符串或数字。
- **回调与异步**：watcher 的 `onPrice` 建议 `trait PriceSink { fn on_price(&self, evt: PriceEvent); }` 或 mpsc channel；若需要保持 JS 的“不 await”行为，在文档与测试中明确乱序可能性；若决定序列化（每对 pair 顺序处理），列为与 JS 的已知差异（附 EOQ-5）。

### 8.2 引擎边界（M5）

- `richer-engine` 持有：watcher 生命周期、`managed_tokens: HashSet<Address>`、`trailing_states: HashMap<Address, TrailingState>`、`watch_info`、`alerted`、`watch_pending`、`retry_interval`、7 个卖路径抑制点、硬出口 strategy 构造、metadata 组装、`_liveGraduatedInfo`、restore/graduation hooks、manual sell、PCS trader lazy init、`_notify_live_alert`。
- `richer-engine::traders` 持有 `PancakeSwapV2Trader`（`_resolveRoute`、`buildSellPath`、`amountOutMin`、`shareSignerFrom` 等 M5 spec）；本 spec 只锁交界：`sellToken(addr, amount, options)` 接收 `{slippage(小数), quoteAddress, quoteToken}`、异常转 `{success:false}`、非重试、余额差分、gas/nonce 安全。
- 事件/去重顺序：显式定义 `externalTrailingExit` 卖单与 `processSignal`/`_executeSell`/`_liveRecordTrade`/`PortfolioManager` 的交互（M5 既有栈）。

### 8.3 依赖边

`richer-core ← richer-collector`（decimal/jsnum/logger/time traits）；`richer-collector` 不依赖 `richer-fa/engine/analysis`。`richer-engine` 依赖 `richer-collector`（watcher + trailing-exit）。与 M1 的 `richer-core::decimal` 统一要求的关系见 EOQ-1。

### 8.4 Decimal 实现建议（阻塞项，需 Lead 裁决）

- 现状：`swap-decoder` 精度 60（`clone({precision:60})`），用于 `spotFromReserves/human/buildSwap` 与 `priceBnb`；`external-trailing-exit` 使用 `decimal.js` 默认精度 20（ROUND_HALF_UP）且构造器保留全部输入数字（60 位字符串可原样存储）。两者共同决定可观察输出（watcher `priceQuote/priceBnb` 字符串 → 引擎 `state.peakPriceBnb/lastPriceBnb` → metadata 字符串）。
- `richer-core::decimal` 目前是 `rust_decimal::Decimal`（~28–29 位有效数字、96-bit），**无法**完整解析 56–60 位字符串；直接使用会造成 `parse` 失败或精度截断，与 §4.13 不符。
- 建议（供 Lead/PM 裁定）：在 `richer-core` 增加任意精度十进制包装（如 `bigdecimal`，或自管整数+scale），提供 `DecimalSpec { precision: u32, rounding: HalfUp }`，至少支持 precision 20/60 两实例；`external_trailing_exit` 用 precision 20 语义（构造不截断输入、算术按 20 位舍入），`swap_decoder` 用 precision 60 语义；输出字符串格式必须复刻 decimal.js（去尾零/科学计数法规则需 fixture 对拍）。若坚持只用 `rust_decimal`，需先修订 core-pure-modules 与 JS 语义（接受差异登记 DIV），否则对拍不可能逐位一致。
- 迁移时注意 `richer-core` 现有 `decimal.rs` 仅 `parse_decimal`/`decimal_to_f64`，需扩展并补专项单测/fixture。

---

## 9. OPEN-QUESTION（交 Lead/用户裁定）

| 编号 | 问题 | 影响面 | 建议 |
|---|---|---|---|
| EOQ-1 | Decimal 语义统一：`external-trailing-exit`（decimal.js 默认 precision 20，输入不截断，算术 20 位 ROUND_HALF_UP）与 `swap-decoder`（precision 60）输出 56+ 位字符串；`rust_decimal` 仅 28-29 位。core-pure-modules 要求统一 `richer-core::decimal` | 对拍逐位；价格元数据/状态字符串 | 扩展 `richer-core::decimal` 支持 `bigdecimal`/自定义 precision 20/60；或裁定“规范化到 20 位输入再算”并登记 DIV（不推荐，会改变峰值字符串/边界） |
| EOQ-2 | 引擎 watcher **初始化失败**（`ANKR_WS_URL` 缺失/构造异常）时 `watcher=null`，不加入 managed → **旧内盘卖腿仍会走毕业 PCS 路由自动卖**（与台账“订阅/池发现失败只告警+人工卖，不回落旧卖腿盲卖”和 init ERROR 文案“不自动降级卖腿”存在张力）；而 `_arm` 订阅失败才抑制。 | 实盘事故恢复路径 | 由用户确认：初始化失败是否也应把所有已毕业持仓加入 managed 抑制（仅告警）或保持现状；M5 实现前需锁 |
| EOQ-3 | 启动恢复 `_registerGraduatedHoldingsForExternalMarket` 调 `_arm` **不传 `dexPool`**；FA `graduated=true` 短路不取 DB quoteToken → flap 非 BNB 盘只能靠 DB quoteToken 或候选枚举，可能 V3_UNSUPPORTED/NO_V2_POOL（重启后首票）。 | 重启后毕业持仓能否接管 | 确认是否应把 DB graduation/token_quote_set 的 dexPool（wss_events 是否含？flap payload 有 dexPool 字段）透传 |
| EOQ-4 | `_getQuoteRate` 失败（RPC/汇率不可得）被 watcher 外层 catch 记为 `decodeErrors++` 并丢弃该次价格，但 cursor 已推进（不重试该日志）；`lastEmitTx` 未写。 | 统计口径/信号完整性 | 确认是否保持（建议保持 JS 语义；Rust 错误分类分开但行为一致） |
| EOQ-5 | 非 WBNB quote 冷缓存首笔：`_getQuoteRate` await RPC 期间，后续同 pair 日志可并发进入并乱序发价/绕开同 tx 去重（事件循环交错）；`_getQuoteRate` 也会重复 RPC。 | 外盘价格顺序/回调去重 | 确认 Rust 是否严格复刻该并发竞态，还是改为 per-pair 串行队列（需登记差异与 fixture 标 `jsOnly` 或接受差异） |
| EOQ-6 | 锚点游标 `{blockNumber: anchorBlock, logIndex: -1}` 接受 anchor 同块内所有日志（这些日志可能已被 anchor 的 `getReserves(blockTag)` 包含 → 重复回放/首峰取到同块内较早价）。 | 稳定首笔峰值 | 确认是否需要改为 `blockNumber-1` 或按 block 对齐；当前保持 JS 行为 |
| EOQ-7 | `triggeredAt` 残留：创新高分支不清旧 `triggeredAt`；回落未达线也不清。引擎每次 `_onExternalMarketPrice` 会用 `prev` 继续带下去；仅作观测字段，不参与判定。重试路径 `evaluate(st, st.lastPriceBnb)` 在 `lastPriceBnb>=peak` 时会把 state 的 drawdown 归零（但不回写 map）。 | 观测/metadata | 确认是否保留残留语义（对判定无影响） |
| EOQ-8 | `stop()` 不清 `_externalWatchPending`；在途 `_arm`/`watch` 在 stop 或手动清仓后仍可能完成并写回 `_externalTrailingStates`/`_externalWatchInfo`（引擎 map）或 watcher 内部残留对象；`_externalAlerted` 可能重弹。 | 停止/并发收尾 | 确认是否在 M5 修复（加 stop 标志/代际检查）还是逐字复刻 |
| EOQ-9 | `ankr-ws-client.addSubscription` 多 waiter 时单个超时把 `sub.requested=false`（其余 waiter 仍在）；`removeSubscription` 不删除 `_pending` 中在途 sub 条目；`subscribed` 先 resolve 后 emit（微任务顺序）。 | 重订阅/时序 | 确认是否复刻 quirk 或作为 JS bug 修复；fixture 需锁既定行为 |
| EOQ-10 | `pool-discovery`：`quoteRateMinWbnb='0.01'` 与 WBNB 18 位硬编码不接受 options 覆盖；`QUOTE_DECIMALS` 模块级缓存永不清理；`discoverMainPool` 内 `nowSec=Date.now()` 不可注入。 | 纯函数化/测试 | Rust 改为显式 `PoolDiscoveryConfig`/缓存上下文/`now_sec` 参数；默认值保持 0.01/18/3600/5000/100；登记 API 差异 |
| EOQ-11 | V3-only 探测是**首个** `liquidity>0` 即抛（按 factory→quote→fee 顺序），不是最深池；`liquidity()` 异常吞掉；`getPool` 异常冒泡。`watch` 的 quote 冲突/读失败回退逻辑见 §2.5.3（dexPool 不含 token 静默回落，QUOTE_MISMATCH 重抛）。 | 错误码/告警 | 确认保持（告警不盲卖原则） |
| EOQ-12 | `config` 校验边界：`enabled` 只认 `===false`（`0`/`'false'` 启用）；`drawdownSellPct` 非法在 `_initExternalMarketWatcher` **硬 throw 导致引擎起不来**；`retryIntervalMs` 非法静默回落 15000 而非告警；`quoteRateTtlMs`/`fetchTimeoutMs` 无校验；实验级 `externalMarket` 浅覆盖整体替换默认对象。 | 配置/可运维性 | 确认是否原样实现（M5）或加校验（需用户确认，属行为变化） |
| EOQ-13 | 无自动化链地址漂移测试：`chain-configs.js` 注释声称 `test/test-swap-feed-chain-config.js` 比对 trader 源码，该文件不在仓库；`SOURCES` 导出仅供漂移测试但无消费者。 | 常量漂移 | M4 补 fixture/单测锁定常量与 `PancakeSwapV2Trader` 源码（或由 M5 spec 约定） |
| EOQ-14 | 触发价 `priceBnbStr` 转 `Number` 后乘 BNB/USD 计算 `currentUsd`（极小价格/极高 BNB 价可能下溢为 0 → 无 USD 锚跳过）；`buyPrice` 取 `token.buyPrice || holding.averagePurchasePrice`（与一般卖信号优先 holding 相反）；FA 异常静默吞。 | 触发条件/观测字段 | 确认保持（外盘价仅用于触发与 metadata；`profitPercent` 不参与判定） |
| EOQ-15 | `external-trailing-exit` 仅 `_externalTrailingStates` 内存态，无持久化；重启后旧峰值丢失（T322 遗留明确）。 | 重启后回撤基准 | 确认保持内存态（不改为 DB 持久化） |

---

## 10. 验收清单

### 10.1 Rust 单测建议名（`richer-collector`）

- `chain_configs`：`chain_configs_addresses_and_topics`、`chain_configs_topics_for_version_and_classify`、`chain_configs_resolve_ankr_urls`、`chain_configs_fixture_parity`
- `swap_decoder`：`swap_decoder_data_words_and_topic_address`、`swap_decoder_v2_sync_swap`、`swap_decoder_v3_swap`、`swap_decoder_spot_reserves_and_sqrtprice`、`swap_decoder_swap_orientation_and_errors`、`swap_decoder_parse_block_log_index_bounds`、`swap_decoder_format_numeric`、`swap_decoder_fixture_parity`
- `pool_discovery`：`pool_discovery_readers_and_decimal_cache`、`pool_discovery_quote_rate_priority_and_dust`、`pool_discovery_enumerate_candidates_order`、`pool_discovery_gates_and_reasons`、`pool_discovery_covered_stale_exempt`、`pool_discovery_main_pool_sort_chosen_uncovered`、`pool_discovery_native_rate`、`pool_discovery_fixture_parity`
- `ankr_ws_client`：`ankr_ws_defaults_and_ctor`、`ankr_ws_request_channel`、`ankr_ws_subscribe_ack_error_timeout`、`ankr_ws_resubscribe_on_reconnect`、`ankr_ws_heartbeat_and_backoff`、`ankr_ws_frame_dispatch`、`ankr_ws_force_reconnect_and_stop`、`ankr_ws_fixture_parity`
- `external_market_watcher`：`emw_watch_subscription_params_only_pair`、`emw_discovery_priority_and_errors`、`emw_watch_rollback_on_subscribe_failure`、`emw_anchor_and_reanchor_cursor`、`emw_notification_foreign_stale_unknown`、`emw_sync_swap_price_and_same_tx_dedupe`、`emw_quote_rate_cache_and_wbnb_one`、`emw_unwatch_stop_stats`、`emw_fixture_parity`
- `external_trailing_exit`：`ete_truth_table`、`ete_exact_threshold_decimal`、`ete_peak_monotonic_and_stale_triggered_at`、`ete_validation_errors`、`ete_precision_20_vs_60_boundary`、`ete_fixture_parity`
- M5 引擎接线建议（`richer-engine`）：`em_wiring_init_config_and_env_failure`、`em_wiring_arm_failure_keeps_managed_alert_once`、`em_wiring_restore_graduated_holdings`、`em_wiring_graduation_flap_fourmeme_info`、`em_wiring_suppression_seven_points`、`em_wiring_trigger_strategy_metadata_and_failure_retry`、`em_wiring_manual_sell_and_full_close_disarm`、`em_wiring_stop_cleanup`

### 10.2 验收执行

1. M4 交付跑：上述 `richer-collector` 单测 + 全部外部 fixture 对拍（`node scripts/rust-parity/compare.cjs`；新 fixtures 需先录制 JS oracle，录前断言目标 JS 在基线 commit 零差异）。
2. JS 回归锚：`node test/_test_external_market_watcher.cjs`（8/8 rc=0）、`node test/_test_external_trailing_exit.cjs`（8/8 rc=0）必须保持；`_test_pancake_v2_route`（11/11）、`_test_pancake_v2_sell_quote_units`（8/8）由 M5 保持绿；基线红的两份引擎测试按 §1.2 记录，不得引入新红。
3. 零 DB/零网络：M4 所有单测与 fixture 回放严禁触网/触库；真实 ANKR/BSC 探针只在 Merge 前手工验证（且不在本地跑重查询）。
4. 版本/SHA 闸门：录制 fixture 与对拍时打印并断言 JS commit（`093732b3`/零差异 HEAD）、Rust crate 版本；结果零效应时先怀疑构建版本。
5. 源码锁等价断言（M5）：Rust 引擎若保留 `_test_external_trailing_exit` 的源码锁语义，应改为行为测试/fixture 断言（§2.7 全部契约）；JS 侧现有源码锁继续作为 JS 回归保留。
6. 验收 checklist（逐条）：
   - [ ] watcher 只订阅 `pool:<pair>` logs（params 仅 address=active pair + `topics:[ [V2_SWAP, V2_SYNC] ]`），绝不出现 factory/router/全局地址
   - [ ] 池发现四优先级、错误码（NO_PAIR/PAIR_MISMATCH/QUOTE_MISMATCH/V3_UNSUPPORTED/NO_V2_POOL/SUBSCRIBE_FAILED）与文案一致
   - [ ] 锚点/重锚/游标/同 tx 去重/foreign/stale/quote rate WBNB=1 逐位对拍
   - [ ] 价格事件字段齐全、地址小写、Decimal 60 位字符串一致、不写 DB/FA
   - [ ] trailing-exit 真值表/恰线/错误/精度边界（含 20 vs 60 裁定结果）
   - [ ] 引擎：init 条件/配置校验/15s interval/arm 失败保留+告警去重/restore/毕业浮挂载/7 抑制点/触发卖单 metadata/失败重试/手动卖/stop 清理
   - [ ] BacktestEngine 零接线
   - [ ] 全部 OPEN-QUESTION 已有 Lead/用户裁定记录（尤其 EOQ-1/2/3）

---

## 11. 附录：关键源码行号索引（HEAD `6c6d6700`）

| 主题 | 位置 |
|---|---|
| 外盘 watcher 头注释/铁律/池发现优先级 | `src/collectors/external-market-watcher.js:L1-20` |
| watcher ctor/注入/默认配置 | `external-market-watcher.js:L69-124` |
| watcher 生命周期/查询 | `L161-192` |
| watcher `watch/unwatch` | `L202-290` |
| watcher 池发现 | `L300-363` |
| watcher 重锚 | `L365-378` |
| watcher 通知管线 | `L380-459` |
| watcher quote rate | `L461-473` |
| chain-configs 常量/CHAINS/TOPIC0/ABI/resolveAnkrUrls | `chain-configs.js:L18-142` |
| swap-decoder 工具/解码/现货/成交/格式化 | `swap-decoder.js:L18-185` |
| pool-discovery DEFAULTS/REASONS/读/锚/汇率/候选/闸/发现/provider | `pool-discovery.js:L37-429` |
| ankr-ws-client 默认/构造/连接/请求/订阅/心跳/重连/帧/清理 | `ankr-ws-client.js:L19-373` |
| trailing-exit 纯函数 | `external-trailing-exit.js:L13-63` |
| 引擎构造状态 | `FourMemeWssTradingEngine.js:L158-163` |
| 引擎 `_initializeDataSources` 调 `_initExternalMarketWatcher` | `L846`（定义 `L5655-5693`） |
| 引擎 `_runMainLoop` 周期重试 interval | `L1674-1680` |
| 引擎 `_initializeLiveTrader` / `_loadHoldingsLive` 调用点 | `L1167` / `L1174` |
| 引擎 `stop()` 清理 | `L1914-1972`（intervals 清 `L1919-1923`） |
| 引擎 7 抑制点 | `L3730`、`L3846`、`L3923`、`L4215-4217`、`L4289-4291`、`L4337-4340`、`L4646-4648` |
| 引擎 `_handleGraduation` | `L6242-6279` |
| 引擎 `_liveGraduatedInfo` | `L5622-5650` |
| 引擎 `_arm/_disarm/restore/retry/onPrice/trigger` | `L5697-5948` |
| 引擎 `_ensurePcsTrader` | `L5954-5965` |
| 引擎 `_executeSellLive` 毕业路由/options | 定义 `L4990-5160`（路由/options 段 `L5036-5070`）；`_executeSell` 定义 `L4547`，全清 `L4600/L4622-4648` |
| 引擎 `_executeManualSell` | 定义 `L5452-5544`（PCS 路由 `L5497-5510`） |
| 引擎 `_notifyLiveAlert` | `L1551-1561` |
| `config/default.json` externalMarket | `L160-166`（fourmemeWs）、`L314-320`（flapWs） |
| `PancakeSwapV2Trader` 常量/路由/卖出交界（M5） | `PancakeSwapV2Trader.js:L10-25`（地址/候选）、`L401-458`（`_resolveRoute`）、`L1075-1300`（`sellToken`） |
