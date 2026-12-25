# M4 `richer-collector` · 外盘行情（External Market）执行规格

- 任务：M4 外盘行情（rm-js-archaeologist）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）。初版核对时工作区 HEAD `6c6d6700`（QA 预审基线核对 HEAD `6adcc285`；r2 修订时 HEAD `17996819`；r2 复验 HEAD `18178b10`；r3 修订时 HEAD `e2f98ef0`）；`git diff --stat 093732b3..HEAD` 对本文目标 JS、测试、引擎接线与 `config/default.json` **0 字节差异**。
- 修订记录：
  - **r1**（2026-12-24，QA 审阅对象 sha256 `2240991c51f3aacad62d9deb866ab17865bf87dae91f69a352899df810b0229c`）。
  - **r2**（2026-12-24，commit `c560e62e`，sha256 `91bf8c55e88aec572539f4f11859c869a9de834aa78f04e1e1648362e107d4df`）：按 QA 预审（NEEDS-FIX **B1–B7** + 非阻断 **17 条**）修订；r2 闭合项见 §12。
  - **r3**（2026-12-24，commit `e2f98ef0` 修订）：按 QA r2 复验（FAIL：轻量残留 **R1–R6** + **E1–E8**，报告 `docs/rust-migration/gates/qa-m4-spec-review-external-market.md`，commit `e2f98ef0`）修订；`DIV-M4-001`/`DIV-M4-002` 见 `docs/rust-migration/divergence.json`（commit `6bf3ab66`），**`DIV-M4-003` 已登记 accepted-lead（commit `c560e62e`，2026-12-24 EOQ-10）**；r3 闭合表见 §13。
  - **r4**（2026-12-24，本版）：按 Lead O-15 CLOSED 裁定与 QA M5 复验 `docs/rust-migration/gates/qa-m5-traders-live-spec-review.md` K8 修订：§8.4 item2 删除旧备选十进制库方案与「二选一」措辞，固定方案 A 自研；§2.2.5/§8.1/§9 EOQ-1/§10.1/§10.2/§13 清除旧双方案评审/依赖先评审签字残留，统一 `alloy` 仅 live adapter、`axum`/`tower-http` 仅 M6 web、tokio/WS/reqwest/crypto adapter-only 措辞；§7.3/§7.4 统一引用已录制实路径 `rust/fixtures/collector/external-market/**`（commit `8a6a7bf2`，8 文件/450 cases；含 `external-market-wiring.json` 88 cases）与 M5 engine fixture 双 schema 关系；r4 修订表见 §14。
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3（本模块**不定义**任何 pointType / sellPointType / 门臂 / FA 因子键；`pointtype-arm-matrix.json` 无本模块条目）。
- 目标 crate：**`richer-collector`**（主实现）；引擎接线（watcher 生命周期/接管闸/触发卖单/恢复/毕业）归 **`richer-engine` M5**（本文给出完整可验收契约）；PCS V2 执行细则（`PancakeSwapV2Trader`）归 **`richer-engine` M5 `richer-engine::traders` 模块**（`traders-live.md`；abstract §15.1 冻结授权；本文只列交界）。
- 对应台账：`docs/rust-migration/ledger.json` → `collector.external-market`（`richer-collector`、`M4`、`js: src/collectors/external-market-watcher.js + src/collectors/external-market/*`；**不含** `external-trailing-exit.js`，后者登记在 `core-pure-modules.md` L80/L1069（M4 / richer-collector，复用 `richer-core::decimal`）——请 PM 同步 ledger/test-matrix/active-surface 归属）；业务台账 `docs/交易策略改进与Case台账.md` **T322**（羊高 `0xd1ad…7777` 事故 + 外盘接管裁定 + 182 实盘切换记录）。
- 对应 `test-matrix.json`：`_test_external_market_watcher.cjs`（suggestedCrate `richer-collector`）、`_test_external_trailing_exit.cjs`（`richer-collector`）；相邻但归 M5 的：`_test_graduated_pcs_routing.cjs`（suggested `richer-analysis`，实为引擎 PCS 路由）、`_test_pancake_v2_route.cjs`（suggested `richer-analysis`，实为 PCS 交易器）、`_test_pancake_v2_sell_quote_units.cjs`（`richer-engine`）、`_test_manual_trade_queue.cjs`（`richer-engine`）、`_test_gang_live_wiring.cjs`（`excluded-candidate`）。
- 本机环境（所有 Node 实测）：Node `v23.4.0` / macOS Darwin；零 DB 零网络探针。
- 约束：只修订本文件；不改任何 JS/Rust/其它 docs（`docs/rust-migration/divergence.json` 仅引用已登记条目 DIV-M4-001/002/003，本文件不修改它）；不 commit。

---

## 0. 权威边界、切片与总体结构

### 0.1 权威边界

- **本 spec 是以下内容的实现权威**：
  1. `src/collectors/external-market/chain-configs.js`（常量 + 事件签名 + ABI + Ankr URL 推导）
  2. `src/collectors/external-market/swap-decoder.js`（V2/V3 日志解码、价格/数量纯函数、`Decimal` 精度 60 克隆）
  3. `src/collectors/external-market/pool-discovery.js`（V2/V3 池状态读、quote→BNB 汇率池解析、候选池枚举与四道接管闸；注意 watcher 只消费其中 `readV2State/readDecimals/resolveQuoteRateBnb/createProvider` 四个，其余为 ledger 范围内、`external-market/*` 全量迁移项）
  4. `src/collectors/external-market/ankr-ws-client.js`（连接层：JSON-RPC 请求通道、具名订阅自动重订阅、心跳/退避重连）
  5. `src/collectors/external-market-watcher.js`（本实验级外盘行情 watcher：池发现、每池单订阅、游标/重锚、价格回调）
  6. `src/trading-engine/core/external-trailing-exit.js`（回撤退出纯函数；`core-pure-modules.md` 表已列 external-trailing-exit（**M4 / richer-collector**，复用 `richer-core::decimal`）；workspace 尚未实现，需在 M4 落地；请 PM 同步 ledger 归属）
- **M5 负责（本文定义契约但不归 M4 实现）**：`FourMemeWssTradingEngine`（及其子类 `FlapWssTradingEngine`/`GangWssTradingEngine`）中的外盘接线：`_initExternalMarketWatcher` / `_armExternalMarketWatch` / `_disarmExternalMarketWatch` / `_registerGraduatedHoldingsForExternalMarket` / `_retryExternalMarketWatcher` / `_onExternalMarketPrice` / `_triggerExternalTrailingExitSell` / `_ensurePcsTrader` / 7 处内盘卖腿抑制点 / 手动卖 / `_liveGraduatedInfo` / `_loadHoldingsLive` 恢复 / `_handleGraduation`。
- **M5 `richer-engine::traders` 负责（`traders-live.md`）**：`PancakeSwapV2Trader` 的 `_resolveRoute`、`getAmountsOut` 末端 WBNB 报价、`amountOutMin`、`swapExactTokensForETHSupportingFeeOnTransferTokens`、`shareSignerFrom`、异常转 `{success:false}`、不自动重试等（本文只在 §2.7.8 列交界，不重复）。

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

`swap-decoder` 与 `external-trailing-exit` **各自使用不同 precision 配置的 `decimal.js`**（前者 `clone({precision:60})`，后者默认实例 `precision:20`；两者 rounding 均为 `ROUND_HALF_UP`、`toExpNeg=-7`、`toExpPos=21`）。迁移时**必须由同一个 precision-parameterized 实现（`richer-core::decimal` 的 `DecimalSpec{precision:20|60, rounding:HalfUp, to_exp_neg:-7, to_exp_pos:21}`）承载两个实例，禁止两套库/两套语义，也禁止 f64/`rust_decimal` 截断**（Lead 裁定，硬约束；详见 §2.2.5、§8.4、EOQ-1；原 r1 的 `rust_decimal + DIV` 妥协选项已删除）。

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

纯数据 + 纯函数，无 IO。常量是「trader 源码转录」；注释提到的 `test/test-swap-feed-chain-config.js` 漂移测试**已不存在于本仓库**（EOQ-13；M4-T5 以 §7 的 `external-market-chain-config.json` 漂移用例承接，见 §7、§9）。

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

模块级：`Decimal = require('decimal.js').clone({ precision: 60 })`（L18；clone 继承 rounding=ROUND_HALF_UP、toExpNeg=-7、toExpPos=21）；`Q192 = new Decimal(2).pow(192)`；`UINT256_MOD = 1n << 256n`；`INT256_SIGN = 1n << 255n`（L20-22）。**无 IO、无 Date.now、无全局配置修改**。⚠现有仓库**没有**直接单测文件断言这一点（`swap-decoder.js` 头注释所称 `test/test-swap-decoder.js` 不存在；唯一触及它的 `_test_external_market_watcher.cjs` 只测少量纯函数段）——M4-T5 须以 §7 fixture 锁「模块级零 IO/零 Date.now」与全部纯函数输出（含 `$jsDecimal`）。

#### 2.2.5 Decimal 精确语义契约（硬要求，统一 `richer-core::decimal` 承载）

> 适用：`swap-decoder`（precision 60）、`pool-discovery`（经 swap-decoder 重导的 precision 60）、`watcher`（`new Decimal(1)` 等）、`external-trailing-exit`（默认 decimal.js precision 20）。Node v23.4.0 / decimal.js 实测（2026-12-24）：
>
> 1. **构造器**：
>    - 字符串输入**保留全部输入数字、不按 precision 截断**：字符串样例 `new D20('0.123456789012345678901234567890').toString() === '0.12345678901234567890123456789'`（保留全部 29 位有效数字，尾零去掉）；**跨实例构造** `new D20(D60('0.123456789012345678901234567890'))` 同样保留全 29 位；`new D20('0.33333333333333333333')` 保留 20 位；`new D20('1' + '0'*50 + '1')` 保留全 52 位。
>    - **number 输入经 JS `Number::toString` 的最短十进制表示**转换（不是二进制展开）：`new D(0.1).toString()==='0.1'`、`new D(0.001).toString()==='0.001'`、`new D(1e-7).toString()==='1e-7'`、`new D(1e21).toString()==='1e+21'`、`new D('25.1').eq(25.1)===true`；整数/`-0`/`NaN`/`Infinity` 经同一转换。Rust 必须使用 `richer-core::jsnum::number_to_string` 作为 number→Decimal 的入口。
>    - 非法输入（`''`(空串)、`'abc'`、`null`、`undefined`、`true`、普通对象 `{}` 等）**构造抛 `Error`，message 精确为 `[DecimalError] Invalid argument: <input>`**（实测 `''`→`Invalid argument: `、`'abc'`、`null`、`undefined`、`true`、`{}` → `[object Object]`）；`'NaN'`/`'Infinity'` 构造**成功**且 `isFinite()===false`（`new D(NaN)`/`new D(Infinity)` 同）。实例 `constructor.precision` 可读（`new D`=20、`new D60`=60）；`isDecimal` 不是实例属性（不可用作检测），fixture 编码由 recorder helper/显式 `$jsDecimal` 处理。
> 2. **算术**（`plus/minus/times/div/pow`）：
>    - **每一步**运算按所属实例的 `precision`（20 或 60）有效数字做 **ROUND_HALF_UP**（decimal.js rounding=4）舍入；运算顺序不可合并/重排（`peak.minus(price).div(peak).times(100)` 三步，不是单次有理数比较）。
>    - `pow(n)`：**实参仅为整数**（192、2、整数 decimals/diff −36..36；**不实现小数/分数次幂**，无需 sqrt/exp/ln）。负整数指数精确（`new D(10).pow(-12)='1e-12'`、`pow(-36)='1e-36'`，D20/D60 均精确）。**正指数按实例 precision 舍入**：`new D20(2).pow(192)` 仅 20 位 `6.2771017353866807638e+57`（**非精确**）；`new D60(2).pow(192)`（swap-decoder 的 precision-60 实例）才是 58 位精确 `6277101735386680763835789423207666416102355444464034512896`；48 位 `sqrtPriceX96` 的 `new D60(sqrt48).pow(2)` 按 60 位舍入（实测 `1.52415787532388367504953515625666819450083828731534827034278e+94`；D20 同表达式仅 `1.524157875323883675e+94`）。**方案 A（O-15 CLOSED 唯一批准）需实现整数指数幂（含负整数）+ 60 位舍入**。
>    - **tie 反例（实测）**：`peak='0.33333333333333333333'`、`price='0.25'` → `prevPeak.minus(price).div(prevPeak).times(100)` 原始值为 **`24.999999999999999999`**，`gte(25)===false`（**`shouldSell=false`**），而 `.toNumber()===25`（**`drawdownPct=25`**）。实现**绝不得**以 Number 值或近似 f64 反推 `shouldSell`；必须保留 Decimal 全位数比较。
> 3. **比较**：`gte/gt/lte/lt/eq` 使用**已存全位数**比较，不先按 precision 重新四舍五入；与 JS number 阈值比较按该 number 的最短十进制串转换（`25→'25'`、`25.1→'25.1'`；实测 `new D('24.999999999999999999').gte(25)===false`、`…25.000…}.gte(25)===true`）。
> 4. **`toString()` 规范表示**：去尾零；指数阈值 `toExpNeg=-7`、`toExpPos=21`：实测 `1e-7 → '1e-7'`、`1e-6 → '0.000001'`、`1e21 → '1e+21'`、`1e20 → '100000000000000000000'`；`1e-400 → '1e-400'`；**超长输入构造后 `toString` 可输出科学计数法并保留全部位数**（52 位数字 `'1'+'0'*50+'1' → '1.000000000000000000000000000000000000000000000000001e+51'`；**61 位数字** `'1'+'0'*59+'1' → '1.000000000000000000000000000000000000000000000000000000000001e+60'`）。因此 `peakPriceBnb/lastPriceBnb/priceQuote/priceBnb` 字符串可能是指数形式（`8.007158e-9` 等），fixture 必须锁边界。
> 5. **`toNumber()`**：正确舍入到 IEEE-754 double（实测 `33.333333333333333333 → 33.333333333333336`、`24.999999999999999999 → 25`、`1e-400 → 0`、`8.333333333333333333 → 8.333333333333334`）；禁止先字符串/Naive f64 截断再舍入。
> 6. **`toFixed(places)`**：按 ROUND_HALF_UP（`new D('1.005').toFixed(2)==='1.01'`）；`formatNumeric` 用 `new Decimal(s).isZero()` 判 null。
> 7. **谓词**：`isZero()`、`isFinite()`（NaN/±Infinity 为 false；`new D('Infinity').isFinite()===false`）。
> 8. **类配置**：默认实例 `precision=20, rounding=4, toExpNeg=-7, toExpPos=21`；`clone({precision:60})` 仅改 precision，其余继承。Rust 侧由 `richer-core::decimal` 暴露两种 `DecimalSpec` 实例（20/60），供 `richer-collector` 与 `richer-engine` 共用；**不得另起第二套 Decimal 语义**。
>
> 所需运算/方法完整集合（6 文件 grep 实证，迁移必须全部覆盖）：构造（string/number/Decimal/NaN/Infinity；跨精度）、`plus`、`minus`、`times`、`div`、`pow`、`gte`、`gt`、`lte`、`lt`、`eq`（`gte/lt/gt/lte` 与 number 阈值比较）、`isZero`、`isFinite`、`toString`、`toFixed`、`toNumber`；配 `pow10(10^n)` 与 `Q192=2^192` 模块级常量；不需要 `sd/dp/toPrecision/toExponential/round/floor/ceil/abs/neg`（`floor` 命中的是 `Math.floor`，非 Decimal）。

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
- `spotFromSqrtPriceX96(pool, sqrtPriceX96)`（L121-126）：`!(sqrtPriceX96 > 0n)` → `null`；`raw = sqrtPriceX96^2 / 2^192`；`token1PerToken0 = raw * 10^(decimals0 − decimals1)`；若 `tokenIs0` 返回 `token1PerToken0`，否则 `1 / token1PerToken0`。**注意 decimals0−decimals1 为负时 decimal.js `pow(负整数)` 支持负整数指数**（如 18-6=12、6-18=-12 → `10^-12` 精确；**不是小数/分数次幂**）。Node 实测 `sqrtPriceX96=2^96`、dec 18/18、token0=TOKEN → `'1'`。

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
  - Node 实测（**下列反向例池 decimals=18/18**）：token0=TOKEN 池 `{amount0In:0, amount1In:5e18, amount0Out:10e18, amount1Out:0}` → `{side:'buy', amountToken:'10', amountQuote:'5', priceQuote:'0.5'}`；token0=QUOTE 且 **dec0=18/dec1=18** 的 `{amount0In:5e18, amount0Out:0, amount1In:0, amount1Out:10e18}` → 同样 `{side:'buy', amountToken:'10', amountQuote:'5', priceQuote:'0.5'}`。若反向池改为 **dec0=6（quote）/dec1=18（token）**，同一 raw 输入得 `amountToken:'10', amountQuote:'5000000000000', priceQuote:'500000000000'`（QA 探针实测）。
  - 测试另外覆盖 `sell`：pool token0=TOKEN、`{a0in:10n, a1out:5n}`（raw 10/5）→ `side='sell'`。
- `swapFromV3(decoded, pool)`（L165-176）：正负量拆分 `pos/neg`（`neg(v)=v<0?-v:0`，`pos(v)=v>0?v:0`）；quote 两侧皆 0 → **throw** `V3 Swap quote 两侧皆 0`；返回 `{...buildSwap(pool,o), spot: spotFromSqrtPriceX96(pool, decoded.sqrtPriceX96)}`。（watcher V2 路径不消费；pool-discovery 亦未调用，属保留 API。）
- `formatNumeric(d, places=18)`（L181-185）：`d == null || !d.isFinite()` → `null`；`s = d.toFixed(places)`；`new Decimal(s).isZero()` → `null`；否则 `s`（定点 18 位字符串；`toFixed` 舍入用 Decimal 默认 **ROUND_HALF_UP**）。

---

### 2.3 `pool-discovery.js`

依赖注入 `provider`（ethers-like：`call(tx)` / 经 `ethers.Contract`）。`ZERO = ethers.ZeroAddress`；`lc` 同款。

#### 2.3.1 常量/缓存

- `QUOTE_DECIMALS = new Map()` 模块级进程缓存（L37；**与 `resolveQuoteRatePool` 的汇率 pool cache 分离**——注释记录 2026-12-06 事故：精度与 `{pool,rate}` 混写同一 Map 导致 BEM/BNC4/PALU 的 USDT 对首次解析 3 次里 2 次 `[DecimalError] Invalid argument`）。
- `DEFAULTS`（L39-44，**普通只读约定对象（源码未 `Object.freeze`）；options 只覆盖 minTvlUsd/minNativeTvlBnb/maxStaleSec，其余不可覆盖**；Rust 用常量/只读配置）：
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
  - 过滤掉零地址/空。返回顺序 = **输入序**（`Promise.all` 保持输入序，不是完成序）：V2 各 quote 按 Set 顺序，然后 V3 factory→quote→fee 嵌套顺序。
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
  - 返回新 Promise：waiter 挂 `sub.waiters`；timer `_subAckMs`：超时从 waiters 移除、**`sub.requested=false`**、`ackTimeouts++`、reject `Error('subscribe_ack_timeout: '+name)`（**quirk：多 waiter 时任一超时把 requested 清零，见 EOQ-9**）。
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
- **quirk（EOQ-9，accepted-replicate）**：`_rejectAllPending` 只遍历 `_pending`；**在断线状态下**经 `addSubscription` 登记的 waiter（没有 pending 条目）不会被 `stop()` 的 `wss_stopped` 或 `_scheduleReconnect()` 的 `wss_connection_closed` 拒绝，而是等到 `subAckMs` 定时器以 `subscribe_ack_timeout` 拒绝。Rust 默认逐位复刻，fixture 须锁该边界（含 stop/reconnect 后 waiter 仍 pending→超时）。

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
  - 注意（env 边界四组合，QA E1 修正；accepted-replicate）：分支逻辑 `urls = explicitWs && opts.provider ? {wsUrl: explicitWs, httpUrl:null} : resolveAnkrUrls(this.chain)`（`explicitWs = config.wsUrl || config.endpoint || null`）。逐组合：
    1) `opts.wsClient && opts.provider` 同时提供 → 直接采用，**完全不调用** `resolveAnkrUrls`（无需 env）。
    2) **仅 `opts.provider` + 设了 `config.wsUrl`/`endpoint`** → `urls={wsUrl:explicitWs,httpUrl:null}`，**跳过 `resolveAnkrUrls`**；`_client` 用 `new AnkrWsClient({url: explicitWs||urls.wsUrl,...})`（即 explicitWs），无需 env。
    3) **仅 `opts.provider` + 未设 `config.wsUrl/endpoint`** → 仍调用 `resolveAnkrUrls`（**需 `ANKR_WS_URL`**，缺失 throw）以取 wsUrl。
    4) **仅 `opts.wsClient`（无 provider）** → 即使给了 `config.wsUrl`+`config.httpUrl`，`explicitWs && opts.provider` 为 false → 仍调用 `resolveAnkrUrls`（**需 env**）；provider 用 `config.httpUrl || urls.httpUrl`。
    5) 二者均不提供 → 走 `resolveAnkrUrls`（需 env）；client 用 `explicitWs || urls.wsUrl`，provider 用 `config.httpUrl || urls.httpUrl`。
    缺失 env 会在构造器 throw，被引擎 `_initExternalMarketWatcher` catch（JS 现状见 §2.7.1/DIV-M4-001）。测试/部署 harness 必须显式设/恢复 `ANKR_WS_URL`。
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

- `start()`：`if (_stopped) return; _started=true; _client.connect();`（**不重置 _stopped**；重复 start 会再次 connect 并泄漏旧 socket——JS quirk，按 accepted-replicate 复刻并 fixture 记录，见 EOQ 总规则）。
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
- getPair 异常不 catch（原样传播；**ethers 错误码原样保留**，如 `NETWORK_ERROR`；仅无 code 时引擎告警归 `WATCH_FAILED`，与 L491/L922 错误码口径统一）。
- **NO_PAIR 守卫（QA 非阻断 #7）**：`_discoverV2Pair` 返回后、池校验前，`watch()` L212 检查 `if (!pair || !quote) throw makeError('NO_PAIR', '未找到 ${tokenLc} 的可路由 V2 主池')`。内置 `_discoverV2Pair` 不会返回空，但它是测试注入 seam（现有 watcher 测试覆写它；fixture 须含「覆写 discovery 返回空」→ NO_PAIR 用例，计入 `watchRequests++` 但不建 map/不改其他 stats）。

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
- 任何异常（含 ack 超时、订阅 error、**首锚失败**）：`watchObj.active=false`；`stats.subscribeFailures++`；删除 `_watches/_pairToToken`；`try removeSubscription(subName) catch{}`；**throw `makeError(err.code || 'SUBSCRIBE_FAILED', '订阅 ${watchObj.pair} 失败: ${err.message}')`**。
  - **错误码传递（QA B7 复核）**：try 块包含 `await addSubscription(...)` 与 `await _anchorWatch(watchObj)`。`err.code` **原样保留**（包括 ethers/RPC 错误码，如 `NETWORK_ERROR`：实测 `Object.assign(new Error('rpc'),{code:'NETWORK_ERROR'})` → watch 抛 `code='NETWORK_ERROR'`、message `订阅 <pair> 失败: rpc`，并完成回滚：maps 清空、`subscribeFailures=1`、调用 `removeSubscription`）；**仅当 err 无 code**（含 ack 超时 `subscribe_ack_timeout: ...`、普通 `Error`）才落 `SUBSCRIBE_FAILED`。`V3_UNSUPPORTED` 在发现阶段已抛、不进入本 try；`_arm` 告警去重 kind 随之取该 code（`err.code || 'WATCH_FAILED'`）。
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
- **冷 quote 竞态（EOQ-5，Lead 裁定默认逐位复刻；QA 探针已实证）**：非 WBNB quote 首次 `_getQuoteRate` 需 `await` RPC 时，同一 `tx` 的 Sync 与随后的 Swap 日志可在前一笔 `await` 尚未恢复前先后进入 `_onNotification`：
  - 两笔都在各自 `await this._getQuoteRate` 之前通过 L428 的 `watch.lastEmitTx === txHash` 去重检查（`lastEmitTx` 只有在发价成功后才写入 L443）；
  - 两笔各自调用一次 `_getQuoteRate`（共 **2 次** quote rate 解析）；
  - 两个 resolver 解析完成后 `onPrice` **发出两次**（同 `txHash`）：**默认解析序（#1 先）→ 先 `v2-sync` 后 `v2-swap`；反向解析序（#2 先）→ 先 `v2-swap` 后 `v2-sync`**（顺序严格跟随解析先后；fixture 两个 case 分别锁定，不得假设恒为 sync 先）；`stats.priceEvents` 计 2、`lastEmitTx` 最后为同 tx。
  - **Rust 必须逐位复刻该异步/非 await 语义与乱序可能**；改为 per-pair 串行队列或预写 `lastEmitTx` 属可观察行为变化，须新增 DIV + Lead 签字后方可做（见 EOQ-5、§8.1、§9）。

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

`const Decimal = require('decimal.js')`（**默认实例 precision 20，ROUND_HALF_UP**；与 `swap-decoder` 的 precision 60 克隆**不是同一实例**；精确语义必须按 §2.2.5 硬约束实现，由 `richer-core::decimal` 统一承载）；`DEFAULT_DRAWDOWN_PCT = 25`。

`evaluateExternalTrailingExit(state, priceBnb, opts = {})`（L23-63）：

- 输入：`state`（可 null/undefined/缺键；可含任意额外键，浅拷贝保留）；`priceBnb`：string / number / Decimal / 可 `new Decimal(...)` 的值（number 经 JS `Number::toString` 转十进制；Decimal 输入跨精度构造不截断，见 §2.2.5）；`opts.drawdownPct`（缺省/`null` → 25；否则 `Number(v)`）；`opts.nowMs`（仅 `null`/`undefined` → 内部 `null`，**不调用 Date.now**；传 0 保留 0；传 `''`/其它值原样写入 `peakAt/lastAt`）。
- 校验（顺序）：
  1. `drawdownThreshold = opts.drawdownPct == null ? 25 : Number(opts.drawdownPct)`；**非有限或 `<=0` 或 `>=100`** → **throw** `Error('external trailing exit: drawdownPct 非法 ('+opts.drawdownPct+')')`（`'25'` 合法；`0`/`100`/`-1`/`NaN`/`Infinity` 非法）。
  2. `try { price = new Decimal(priceBnb) } catch { throw Error('external trailing exit: priceBnb 非法 ('+priceBnb+')') }`；随后 `if (!price.isFinite() || price.lte(0)) throw Error('external trailing exit: priceBnb 必须为正有限数 ('+priceBnb+')')`。
     - 实测：`''`(空串)、`null`、`undefined`、`true`、`{}`、`'abc'` → **「非法」**（构造 `new Decimal(...)` 抛 `[DecimalError] Invalid argument: <input>`，被此 try 捕获转自定义文案）；`'NaN'`、`'Infinity'`、`'-1'`、`'0'` → **「必须为正有限数」**；`'1e-400'` 合法（Decimal 支持指数，存 `1e-400`，`toNumber()===0`）。
- `next = { ...(state || {}) }`；`prevPeak = next.peakPriceBnb != null && next.peakPriceBnb !== '' ? new Decimal(next.peakPriceBnb) : null`（**`null`/`undefined`/`''` 视为无峰；非法字符串（如 `'abc'`）会在此抛 `[DecimalError] Invalid argument: abc`——不在 try 内，向上传播；`'NaN'`/`'Infinity'` 构造成功但 `isFinite()===false`**）。`nowMs = opts.nowMs != null ? opts.nowMs : null`。
- **分支 A（首笔/新高/持平）**：`prevPeak == null || price.gte(prevPeak)`：
  - `next.peakPriceBnb = price.toString()`（**保留输入全部数字，不按 precision 截断**；若传入 precision-60 Decimal，`toString()` 可长达 56~60 位，见 §4.13；**`toString` 按 decimal.js 规范可输出科学计数法**——极小/极大值如 `8.007158e-9`、`1e+21`，见 §2.2.5 第 4 条；fixture 锁边界）
  - `next.peakAt = nowMs`；`next.lastPriceBnb = price.toString()`；`next.lastAt = nowMs`；`next.drawdownPct = 0`（number 0）；
  - 返回 `{ state: next, shouldSell: false, isNewPeak: true, drawdownPct: 0 }`。
  - **注意**：不清除旧 `triggeredAt`（若 state 曾触发后价格又创新高，`triggeredAt` 残留）；额外键（`pair/quoteToken/platform/lastEvent` 等）原样保留；**价格持平（`price.eq(prevPeak)`）也走本分支 `isNewPeak=true`、`peakAt/lastAt` 刷新、drawdown 归零**。
  - **`peakPriceBnb='0'` 边界（QA B7 修正）**：`'0'` 不是空 → 有 prevPeak，但合法 `price>0` 恒满足 `price.gte(0)` → **永远走分支 A**（实测 `{peak:'0'}` + `'1'` → `peak:'1', isNewPeak:true, shouldSell:false, drawdownPct:0`；`+ '0.5'` 同），**不会进入分支 B 的 `div(prevPeak)`，`div(0)` 对合法正价格不可达**。真正出异常值的是 `peakPriceBnb='NaN'` / `'Infinity'`：`price.gte(prevPeak)===false` → 分支 B，`drawdown`/`drawdownPct=NaN`（`shouldSell=false`、`isNewPeak=false`，不 throw；`peakPriceBnb` 仍是 `'NaN'`/`'Infinity'`、`lastPriceBnb` 为本次价格）；`peakPriceBnb='abc'` 则在 `new Decimal(...)` 抛 `[DecimalError] Invalid argument: abc`。
- **分支 B（回落）**：
  - `drawdown = prevPeak.minus(price).div(prevPeak).times(100)`（默认 precision 20 **逐步**舍入；运算顺序不可合并）；
  - `drawdownNum = drawdown.toNumber()`（正确舍入到 IEEE double；可能略失精度，如 `33.333333333333333333 → 33.333333333333336`、`8.333333333333333333 → 8.333333333333334`）；
  - `next.peakPriceBnb = prevPeak.toString()`（若 `prevPeak` 来自字符串/Decimal，保持原表示；注意与输入 peak 的字符串可能仅表示不同）；`next.lastPriceBnb = price.toString()`；`next.lastAt = nowMs`；`next.drawdownPct = drawdownNum`；**不更新 `peakAt`**；
  - `shouldSell = drawdown.gte(drawdownThreshold)`（**Decimal 20 位全位数精确比较**；阈值是 JS number，decimal.js 与 number 比较按 number 最短十进制串精确比较，实测 `'25.0'` 与 25 同；**判定不得回看 `drawdownNum`**）；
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
| `{peak:'0.33333333333333333333'}` + `'0.25'` | 原始 Decimal drawdown=`24.999999999999999999`（`gte(25)=false`）→ **`shouldSell=false`**；`drawdownPct`（`toNumber()`）=**`25`**（peak 实为 1/3−ε，0.25 略高于 75% 线；实现不得用 Number 反推 shouldSell） |
| `{peak:'0'}` + `'1'`（或 `'0.5'`） | 分支 A：`peak='1'`/`'0.5', isNewPeak=true, shouldSell=false, drawdownPct=0`（不会 div(0)） |
| `{peak:'NaN'}` / `{peak:'Infinity'}` + `'1'` | 分支 B：`shouldSell=false, isNewPeak=false, drawdownPct=NaN`（不 throw；`peakPriceBnb` 保持 `'NaN'`/`'Infinity'`） |
| `{peak:'abc'}` + `'1'` | 抛 `Error('[DecimalError] Invalid argument: abc')`（在 try 之外） |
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
- `catch`（**JS 现态**）：`_externalMarketWatcher=null`；`_externalMarketEnabled=false`；error 日志 `外盘 watcher 初始化失败（不自动降级卖腿，保持 ERROR 可见）: ${err.message}`；`_notifyLiveAlert('⚠️ 外盘行情 watcher 初始化失败', `${err.message}；毕业持仓将由原内盘卖腿接管之外的告警人工处置（需排查 ANKR_WS_URL/配置）`)`（best effort `.catch(()=>{})`）。
  - ⚠**JS 现态行为**：初始化失败（如 `ANKR_WS_URL` 缺失/构造抛错/start 抛错）后 watcher 为 null，**没有任何 token 被加入 `_externalManagedTokens`**，故 7 处内盘卖腿抑制不生效；已毕业持仓仍可由断流/扫描等旧卖腿触发 → `_executeSellLive → _liveGraduatedInfo → _ensurePcsTrader` 走 PCS V2 卖出。**ERROR 文案「不自动降级卖腿」与实际行为不一致**（实际降级为旧卖腿路径）。

#### 2.7.1.1 初始化失败两态与 Lead 裁定（**DIV-M4-001，accepted-lead 2026-12-24 EOQ-2**）

**JS 现态 vs Rust 安全契约（DIV-M4-001 = 安全契约 fail-closed）**：

| 失败态 | JS 现态（baseline `093732b3`） | Rust 契约（DIV-M4-001，必须实现） |
|---|---|---|
| **A. watcher 初始化失败**（`_initExternalMarketWatcher` catch：`ANKR_WS_URL` 缺失/构造/start 抛错） | `watcher=null`、`enabled=false`、ERROR+Telegram（文案见上）；**不加入 managed** → 7 抑制点不生效 → 旧内盘卖腿可自动走 PCS 卖；无 15s 重试 | **fail-closed 保留接管态**：绝不回落旧内盘卖腿盲卖。将「接管管理器」与 watcher 实例解耦：初始化失败时置降级态（`external_market_degraded=true`/`watcher_unavailable`）。**时机（QA E5 修正）**：`_initExternalMarketWatcher` 在 `_initializeDataSources` 中先于 `_initializeLiveTrader`(L1167)/`_loadHoldingsLive`(L1174) 执行（§2.7.1），此刻持仓尚未加载——**降级态下恢复持仓钩子与毕业钩子仍必须执行（不得被 `if (this._externalMarketWatcher)` 跳过），在 `_loadHoldingsLive` 恢复完成/`_handleGraduation` 事件处把已毕业持仓加入 managed/抑制集/待订阅集**（并后续新毕业同样先加入 managed 再尝试订阅）；7 处抑制点按 `managed` 生效（手动卖仍不被拦）；发 ERROR + Telegram 告警（同类去重）+ **启动/继续 15s（`retryIntervalMs` 合法值）周期重试**：每轮尝试重建 watcher + 对全部 managed 毕业持仓 arm（含 `dexPool`/`quoteToken` 补全，DIV-M4-002）；**重建成功则置 `_externalMarketWatcher=watcher`、`_externalMarketEnabled=true`，解除 degraded、重置重试状态并记录接管日志**；失败保持抑制 + 告警去重/节流，绝不因失败而解除抑制。监控：日志/状态暴露 degraded、retryAttempts、retryFailures、lastError（ERROR 文案建议 `${err.message}；已保留外盘接管态并抑制原内盘卖腿（fail-closed），等待周期重试（需排查 ANKR_WS_URL/配置）`） |
| **B. per-token arm/watch 失败**（`_armExternalMarketWatch`：池发现/订阅/首锚失败） | `watch()` 抛错 → `_arm` **保留 managed**、ERR 日志、Telegram 同类（按 err.code）一次、15s 周期重试；旧卖腿持续抑制 | 同 JS（§2.7.4）；保留 managed（含加入前即 add），失败只告警与重试，不解除抑制 |
| **C. 配置非法**（`drawdownSellPct` 非有限或 ∉(0,100)） | 在 try **外** `throw` → 引擎初始化失败（不是降级） | 同 JS：**硬 throw 引擎起不来**，不得降级为告警/接管 |

- 登记：`docs/rust-migration/divergence.json` → `DIV-M4-001`（module `richer-engine/external-market watcher init failure`；commit `6bf3ab66`；status `accepted-lead (2026-12-24 EOQ-2)`）：JS 构造失败时无 managed 抑制、旧内盘卖腿仍可走 PCS 自动卖；Rust 采用安全契约 fail-closed（保留接管/告警/周期重试，不回落旧内盘卖腿盲卖）。
- **实现/测试要求（M5）**：
  - 引擎构造期即使 watcher 不可用也必须维护 `managed_tokens`、`watch_pending`、降级态与重试调度；`_runMainLoop` 的 `externalMarketRetry` interval 在降级态下**仍须注册**（JS 仅在 watcher 非空时注册，Rust 改为降级/正常均按 retryInterval 活跃，直到 stop）。
  - 初始化失败后的恢复持仓/毕业事件回调不得因 watcher 空而跳过加入 managed。
  - 测试：`em_wiring_init_failure_failclosed_div_001`（模拟 `ANKR_WS_URL` 缺失或 watcher 构造 throw：断言 ERROR 日志、Telegram 一次、已毕业持仓进 managed、7 点抑制生效、旧卖腿不发射/失败原因=`外盘回撤策略接管中`、重试 interval 存在、后续 watcher 构造成功后重试 arm 并解除降级）；per-token arm 失败沿用 `em_wiring_arm_failure_keeps_managed_alert_once`；`drawdownSellPct` 非法断言 init throw。
  - JS 侧保持原行为不动（对拍基线），Rust 与 JS 的该差异由 DIV-M4-001 登记；fixture 在 engine wiring 中以 `divergence:"DIV-M4-001"` 标注期望为 **Rust 契约**（非 JS oracle），JS 行为仅作对照记录。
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
   - live：`qty = Number(this._getHolding(info.token)?.amount ?? 0)`；**先**按平台告警：gang 平台文本（`🎓 gang 持仓代币毕业（需人工处置）…BAW…`）或非 gang 文本（`🎓 持仓代币毕业（需人工处置）` + `请尽快到 PancakeSwap 手动处置: ${info.token}`）；**然后** `if (this._externalMarketWatcher && qty > 0)`（**Rust DIV-M4-001 修正**：降级态下即使 watcher 未就绪，`qty>0` 且非 gang 也必须先把该 token 加入 managed/抑制集与待订阅集，再尝试订阅/留待重试）：
     - `armPlatform = token.platform || (info.quote !== undefined ? 'fourmeme' : null)`；
     - `_armExternalMarketWatch(info.token, { quoteToken: info.quoteToken || info.quote || null, dexPool: info.dexPool || null, platform: armPlatform }).catch(err => logger.error(..., '毕业挂外盘订阅异常 ...'))`（**不 await**）。
   - 采集器 `info` 形状（来自 collector）：flap `LaunchedToDEX`（`flap-ankr-ws-collector.js` L840-882）：`{token, dexPool: lowerAddr(d[1]), tokenAmount, fundsBnb, fundsQuote, quoteToken（_nonBnbQuoteTokens.get 或 null）, blockNumber, blockTimeMs, txHash}`；four.meme `LiquidityAdded`（`fourmeme-ankr-ws-collector.js` L750-785）：`{token, offers, quote: lowerAddr(d[2])（零地址=BNB 盘）, fundsBnb, blockNumber, blockTimeMs, txHash}`（**无 `dexPool`/`quoteToken` 字段**；引擎 `quoteToken: info.quoteToken || info.quote || null`，零地址进 watcher 后 `normQuote` 视为 null；`platform` 兜底 `info.quote !== undefined ? 'fourmeme'`）。
   - 非 live：走既有 `_emitGraduationSell`（virtual 毕业全清），外盘零接线。
2. **启动持仓恢复**：`_loadHoldingsLive()` 尾部（L6605-6606）`if (this._externalMarketWatcher) await this._registerGraduatedHoldingsForExternalMarket();`（JS 现态；位于 `setInitialPositions`/`_restoreHeldTokenPoolState`/`_reconcileLiveCash` 之后）。**Rust DIV-M4-001 修正**：降级态（init 失败 watcher 不可用）下此钩子**不得被 `if (watcher)` 跳过**，仍须遍历持仓、对已毕业 token 加入 managed（抑制旧卖腿）并记录 pending/重试；正常态与 arm 逻辑同 §2.7.4。
   - `_registerGraduatedHoldingsForExternalMarket()`（L5759-5781，**JS 现态**）：遍历 `_getAllHoldings()`；跳过空 token 或 `amount<=0`；`gi = await _liveGraduatedInfo(t)`（异常 warn continue）；`!gi.graduated` continue；`token = _tokenPool.getToken(t,'bsc')`；`n++`；`await _armExternalMarketWatch(t, { quoteToken: gi.quoteToken, platform: token?.platform || null })` —— **不传 `dexPool`**；全部后若 `n>0` info 日志 `重启恢复：${n} 个持仓毕业票已交由外盘行情接管`（n 计数=毕业持仓数，不等于成功订阅数）。
   - `_liveGraduatedInfo(t)`（L5622-5650，**JS 现态**）：FA state `st && st.graduated` → 直接 `{graduated:true, quoteToken: st.quoteToken ?? null}`（**内存短路，不查 DB quoteToken/dexPool**）；否则 DB `wss_events.select('kind,payload').eq('token_address',t).in('kind',['graduation','token_quote_set']).limit(10)`：`gradRow=rows.find(kind==='graduation')`，`quoteRow=rows.find(kind==='token_quote_set')`；返回 `{graduated: !!gradRow, quoteToken: gradRow?.payload?.quoteToken || quoteRow?.payload?.quoteToken || null}` —— **只读 `payload.quoteToken`，不读 `payload.dexPool`、不读 `payload.quote`**；DB 异常 → error 日志 `毕业持久回查失败...`，返回 `{graduated:false, quoteToken:null}`（fail-closed 不挂）。
   - **已核实事实（QA B3；`wss-event-writer.js` L18/L81 落库 `payload: info` 原样）**：
     - `FA.state.quoteToken` 只在 tick 路径由 `tick.quote_token` **write-once** 首写（`FourMemeFactorAggregator.js` L2532-2533）；`noteGraduation`（L5172-5181）**不写 `quoteToken`**。
     - `wss_events` flap `graduation`（`LaunchedToDEX`）payload 含 `dexPool: lowerAddr(d[1])`、`quoteToken`（`_nonBnbQuoteTokens.get`，BNB 盘 `null`）；flap `token_quote_set` payload 含 `quoteToken`、**无 `dexPool`**；four.meme `graduation`（`LiquidityAdded`）payload 含 `quote: lowerAddr(d[2])`（零地址=BNB 盘）、**无 `quoteToken`/`dexPool`**。
   - **风险（JS 现态）**：(a) 重启后 FA state 若 `graduated=true` 且 `quoteToken=null`（无 tick 捕获 quote_token 或状态重建场景），内存短路跳过 DB，即使 DB 有 graduation 的 `dexPool/quoteToken/quote` 也拿不到；(b) four.meme 非 BNB quote 盘的 DB 回查忽略 `payload.quote` → `gi.quoteToken=null` → watcher 回落 WBNB/候选枚举，可能 `V3_UNSUPPORTED`/`NO_V2_POOL`/选错池；(c) 恢复不传 `dexPool` 时额外 `getPair` 枚举可能命中非毕业事件主池之外的池。
   - **DIV-M4-002（accepted-lead 2026-12-24 EOQ-3 safety fix；`divergence.json` commit `6bf3ab66`）——Rust 契约**：**重启恢复优先从 DB payload 补全 grad info/quote/pool（flap graduation `dexPool`+`quoteToken`、`token_quote_set.quoteToken`、four.meme `quote` 等）；数据不可用按 JS 原路径**。实现定义（M5）：
     - `normNonNative(q)`：`q` lower 后若为零地址/`NATIVE_TOKEN_ADDRESS` 或空 → `null`，否则 `q`。
     - **恢复路径 `resolve_graduated_info_for_restore(t, st)`**（替代恢复时的 `_liveGraduatedInfo` 语义）：
       1) 先查 DB（service key；`kind in ('graduation','token_quote_set')`，`limit 10` 同 JS；保持 `gradRow`/`quoteRow` 取法）；**若查询抛错/失败** → 按 JS 原路径：`st && st.graduated` → `{graduated:true, quoteToken: st.quoteToken ?? null, dexPool:null}`；否则 `{graduated:false, quoteToken:null, dexPool:null}`。
       2) DB 成功且存在 `gradRow`：`graduated=true`；**`dexPool = gradRow.payload.dexPool || null`**（lower）；**`quoteToken = normNonNative(gradRow.payload.quoteToken) || normNonNative(gradRow.payload.quote) || normNonNative(quoteRow?.payload?.quoteToken) || normNonNative(st?.quoteToken)`**（DB 优先，FA 兜底）；返回三者。
       3) DB 成功但无 `gradRow`：若 `st && st.graduated` → JS 短路 `{graduated:true, quoteToken: st.quoteToken ?? null, dexPool:null}`；否则 `graduated=false`（`quoteToken` 仍可按 `normNonNative(quoteRow?.payload?.quoteToken)` 填充但不会被 arm；`dexPool=null`）。
     - **恢复 arm 传参**：`await _armExternalMarketWatch(t, { quoteToken: gi.quoteToken, dexPool: gi.dexPool || null, platform: token?.platform || null })`（显式透传 `dexPool`）。
     - **卖单路由/通用 `_liveGraduatedInfo`（与 B4 联动；QA R5 修正）**：Rust 返回扩展形状 `{graduated, quoteToken, dexPool}`；**FA `st.graduated===true` 是 write-once 可信事实，任何 DB 结果都不得把 `graduated` 从 true 降为 false**：
       - FA `st.graduated && st.quoteToken != null` → 短路 `{graduated:true, quoteToken:st.quoteToken, dexPool:null}`；
       - FA `st.graduated` 但 `st.quoteToken==null` → **查 DB 补全**：**`graduated = true`（恒保留）**；`dexPool = gradRow?.payload?.dexPool || null`（lower）；`quoteToken = normNonNative(gradRow?.payload?.quoteToken) || normNonNative(gradRow?.payload?.quote) || normNonNative(quoteRow?.payload?.quoteToken) || normNonNative(st.quoteToken)`；**DB 成功但无 `gradRow`（或空行）时仍 `graduated=true`**（quoteToken 可为 quoteRow/FA 值或 null）；DB 查错 → `{graduated:true, quoteToken:null, dexPool:null}`（JS 短路语义，PCS 仍单跳）。**严禁**写成 `graduated = !!gradRow` 导致毕业票误走内盘 trader（TM2 必 revert）。
       - FA 非 graduated/无 state → 查 DB（`graduated=!!gradRow`；`quoteToken = normNonNative(gradRow.payload.quoteToken) || normNonNative(gradRow.payload.quote) || normNonNative(quoteRow?.payload?.quoteToken) || null`；`dexPool = gradRow?.payload?.dexPool || null`）；DB 异常 → `{graduated:false, quoteToken:null, dexPool:null}`（fail-closed，同 JS）。
       - `_executeSellLive` 的 PCS `quoteAddress/quoteToken` 仍取 `gradInfo.quoteToken`（§2.7.8，B4），因此 four.meme `payload.quote`/FA-null 场景在 Rust 下会被补全；trailing state 的 `quoteToken` 仍仅 metadata。
     - **数据不可用回退**：DB 不可达/空/字段缺失时严格按 JS 原路径（FA 短路值优先于空 DB；无 DB 数据不猜、不写虚假 quote）。
     - **测试**：`em_wiring_restore_db_completion_div_002`（flap graduation `dexPool+quoteToken` → arm 传 dexPool+quoteToken；four.meme `quote` 非零 → quoteToken 填值且 PCS 二跳；`token_quote_set.quoteToken` 兜底；FA `st.graduated=true,quoteToken=null` → 仍查 DB 并补全；`payload.quote=zero` → null）；`em_wiring_general_live_graduated_info_fa_true_db_empty`（**R5**：FA `st.graduated=true, quoteToken=null` + DB 成功但无 gradRow/空行 → 返回 `graduated=true`，`_executeSellLive` 仍走 PCS（quoteToken null 单跳），不得变未毕业走平台内盘 trader）；`em_wiring_restore_fallback_js`（DB error/空 → JS 原路径不变，不传 dexPool）；`em_wiring_pcs_quote_from_grad_info_not_trailing_state`（B4：构造 trailing state.quoteToken≠gradInfo.quoteToken，断言 PCS options 用 gradInfo.quoteToken、metadata 用 state.quoteToken）。
     - **与 JS 基线的关系**：JS 源保持现态（M5 不要求逐位复刻此安全修复）；Rust M5 默认实现本 DIV 契约；fixture 若含 `divergence:"DIV-M4-002"`，其期望为 **Rust 契约**（JS 行为仅作对照留档），数据不可用的回退路径则与 JS 逐位一致。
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
- 备注：`strategy.emitMetadata` 经 `_emitSellSignal` L4416 合并进 `signal.metadata`；`processSignal` L6060-6061 将其透传到 trade metadata（仅该段）。策略退出 kind：`classifyExitKind(strategy)` 在 `_emitSellSignal` 成功分支调用——该 strategy 无 condition，归 `'other'`（不触发纠错回补）。`sellPercentage` 字段虽携带 `1`，但 `_emitSellSignal` 的 sizing 用 `cards:'all'` → `soldN=tokenCards` → `sellPct=1`（无卡/机制关 → 1）。**`meta.externalMarket.quoteToken` 取 `state.quoteToken || evt?.quoteToken`（watcher 发现池的 `w.quote`）——仅观测/metadata 留痕，不参与 PCS 路由；PCS 路由取 `gradInfo.quoteToken`（§2.7.8/B4）。**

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
- `_executeSellLive(signal, signalId, metadata, holding, sellPct, traderOverride)`（定义 L4990-5160；毕业路由/options 可执行段 L5045-5074；`gradInfo` L5002 `Promise.all` 并行取得）：
  - `trader = traderOverride || null`；若 `!trader && gradInfo.graduated`（`gradInfo = await _liveGraduatedInfo(signal.tokenAddress)`）：
    - `if (this._graduatedManualIntercept(signal, gradInfo)) return {success:false, reason:'gang 毕业票人工处置（BAW 不适用外盘，已告警）', graduatedManual:true};`（基类 false；gang 覆盖 true；拦截点在 `_ensurePcsTrader` 之前防读 `privateKey` 崩溃）；
    - `trader = await _ensurePcsTrader()`；info 日志 `毕业票自动卖路由 PCS V2 外盘 | ...`。
  - `pcsRoute = trader && trader === this._pcsTrader`；options 分流：
    - PCS：**`quoteAddress/quoteToken` 取自 `gradInfo.quoteToken || null`**（L5063-5066：`{ slippage: Math.min(Math.max(this._liveSlippagePct/100, 0.001), 0.5), quoteAddress: gradInfo.quoteToken || null, quoteToken: gradInfo.quoteToken || null }`；**不带 `minOutRatio/expectedNativeOut/slippageTolerance/maxGasPrice`**——羊高 30min 熔断事故反证：陈旧 L1 锚必拒）。
    - 内盘：`{ slippageTolerance, maxGasPrice, minOutRatio, expectedNativeOut }`。
  - `sellResult` 调 `trader.sellToken(...)` 外包 try/catch（trader throw 转 `{success:false, reason}` 不冒泡，进入 `_executeSell` 连败/冷却/30min 熔断，L297-305 单测反证）。
- `_executeManualSell` live 分支（L5497-5510）同款：graduated → 拦截/`_ensurePcsTrader` → `traderOverride`；virtual 不路由 PCS（`_trader` 恒 null 防 TypeError）。
- **外盘 `externalTrailingExit` 卖单最终走同一 `_executeSell → _executeSellLive → _ensurePcsTrader → PancakeSwapV2Trader.sellToken`**。
- **⚠两来源不得混用（QA B4 修正）**：
  - **PCS 路由 `quoteAddress/quoteToken` 唯一来源 = `_liveGraduatedInfo` 的 `gradInfo.quoteToken`**（JS 现态：FA `state.quoteToken`（仅 tick `quote_token` write-once 写入）或 DB `wss_events` 的 `graduation/token_quote_set` `payload.quoteToken`；Rust 按 DIV-M4-002 还会从 DB `payload.quote`/`dexPool` 补全，见 §2.7.3）。它**不是** trailing state 的 `state.quoteToken`，也**不是** watcher 的 `w.quote`。
  - **trailing state 的 `quoteToken`（`_arm` L5715=`w.quote`；`_onPrice` L5852=`evt.quoteToken||prev.quoteToken`）只写入 `_externalTrailingStates`、retry evt 与 `metadata.externalMarket.quoteToken`（L5921），从未参与 PCS 路由**。
  - 反例（可复现）：若 token 的 `_liveGraduatedInfo` 返回 `quoteToken=null`（如 JS 现态 FA `st.quoteToken=null` 或 four.meme DB payload 只有 `quote`）而 trailing state 已通过 watcher 发现 `w.quote=QUOTE_X`：`metadata.externalMarket.quoteToken=QUOTE_X`，但 `_executeSellLive` 的 `options.quoteAddress/quoteToken` 仍为 `null`（单跳 `token→WBNB`）——二者不同源。M5 实现与 fixture 必须显式断言二者分离（fixture：`em_wiring_pcs_quote_from_grad_info_not_trailing_state`）；若 `gradInfo.quoteToken=null` 则 PCS 单跳，相关风险与 DIV-M4-002 补全一起覆盖。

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
| 4.6 | 无峰/空串峰/`'0'`/`NaN`/`Infinity`/非法峰（**QA B7 修正**） | `peakPriceBnb == null || === ''` 视为无峰（首笔）；**`'0'` 不是空 → 有 prevPeak，但合法 `price>0` 恒满足 `price.gte(0)` → 永远走分支 A（不触发 `div(0)`）**：`{peak:'0'}+'1'` → `{peak:'1',isNewPeak:true,shouldSell:false,drawdownPct:0}`；`{peak:'NaN'}`/`{peak:'Infinity'}+'1'` → 分支 B、`shouldSell=false,isNewPeak=false,drawdownPct=NaN`（不 throw；`peakPriceBnb` 保持原串）；`{peak:'abc'}` → 在 try 外抛 `[DecimalError] Invalid argument: abc` | QA 探针实测；源码 L39-40 |
| 4.7 | 残留 `triggeredAt` | 触发后若价格创新高，`next` 浅拷贝保留旧 `triggeredAt`；回落未达线也不清 | §2.6 实测（EOQ-7） |
| 4.8 | `drawdownPct` 字段为 Number | state 里存 `drawdown.toNumber()`（IEEE double），例如 `100→120→110` 得 `8.333333333333334`、`3→2` 得 `33.333333333333336`；**判定用 Decimal**（`gte`），不用 Number | 实测 |
| 4.9 | 非对称小数取整/tie | `peak='0.33333333333333333333'`、`price='0.25'` → 原始 Decimal drawdown=`24.999999999999999999`、`gte(25)=false` → **`shouldSell=false`**；但 `drawdownPct=drawdown.toNumber()=25`。不得用 Number 近似或先转 Number 再判定（f64 会误卖） | QA 探针实测；§2.2.5 |
| 4.10 | topic0 大小写 | `classifyTopic0` 不 lower，调用方必须 lower；`classifyLog` 内部 lower | probe |
| 4.11 | blockNumber/logIndex 安全整数 | `parseInt` 后必须安全整数；>2^53−1、负数、非 hex → throw `blockNumber 非法: ...`；在 watcher 内触发外层 `decodeErrors++` 且 cursor 不推进 | 源码 L42-49 |
| 4.12 | 短/畸形日志 | `topics.length<3` / `data` 不足字数 / 零 quote → 各自 throw 文案；`topicAddress` 不校验长度；`dataWords` 截断尾段 | §2.2 |
| 4.13 | **Decimal 精度双轨（硬约束，见 §2.2.5/§8.4）** | `swap-decoder` 精度 60，`spotFromReserves` 可输出 56~60 位字符串（probe：`1000000000000000001/3000000000000000001` → 56 位 `2.999999999999999998000000000000000001999999999999999998`）；`external-trailing-exit` 默认 decimal.js 精度 20：构造器保留全部输入数字（含 `new D20(D60)`），**算术（minus/div/times）每步按 20 位有效数字 ROUND_HALF_UP 舍入**，`peakPriceBnb` 首次可直接存 56~60 位字符串；`toString` 在 `toExpNeg=-7`/`toExpPos=21` 边界输出科学计数法（`8.007158e-9`、`1e-7`、`1e+21`）；`toNumber` 正确舍入（`24.999999999999999999→25`、`1e-400→0`）；与 number 阈值比较按 shortest decimal string。**禁止 f64/rust_decimal 截断**；统一 `richer-core::decimal::DecimalSpec{precision:20|60}` 承载（Lead 裁定；O-15 CLOSED 固定方案 A 自研，见 §8.4） | probe + §2.2.5 + §8.4 |
| 4.14 | 同 tx 去重 + 冷 quote 竞态（EOQ-5 accepted-replicate） | 缓存命中时：Sync 先发价（`lastEmitTx=tx`），同 tx Swap 跳过；**仅当 Sync 已 emit 后**；Swap 先到（无 Sync）也会尝试发价；同 tx 两个 Sync 不去重。**冷 quote（非 WBNB 首次）**：`_getQuoteRate` await RPC 期间，同 tx Sync 与 Swap 均越过 dedupe（L428 在 await 之前），各自调一次 quote rate（**2 次**）；两个 resolver 解析后 **`onPrice` 发两次**（同 txHash；默认解析序 #1 先 → sync 后 swap；反向解析序 #2 先 → swap 后 sync），`priceEvents=2`。Rust 默认逐位复刻乱序；改串行队列/预写 `lastEmitTx` 须新增 DIV + Lead 签字 | `_test_external_market_watcher` 第 4 项 + QA 探针 §0.2 + 源码 L428/435 |
| 4.15 | 异地址/迟到日志 | 非 active pair（订阅名与地址不符或无登记）→ `droppedForeignLogs++` 且不触发价格；同块 `logIndex <= cursor.logIndex` 或更小块 → `staleLogs++`；cursor 初值 `{blockNumber: anchorBlock, logIndex:-1}` → **同 anchor 块任意 logIndex≥0 均接受**（EOQ-6） | 测试第 3 项；源码 L394-400 |
| 4.16 | V3-only | 无 V2 池时，V3 探测按 factory→quote→fee 顺序，遇到第一个 `liquidity>0n` 立即抛 `code='V3_UNSUPPORTED'`，**不建立任何订阅**；`liquidity()==0` 忽略；`liquidity()` 读异常吞掉；`getPool` 异常冒泡 | 测试第 8 项；源码 L341-362 |
| 4.17 | quote rate dust | V2 (quote,WBNB) 池 WBNB 储备 `< 0.01 BNB`（`human(...,18)`，严格 `<` 才弃）→ 降级 V3；均无 → `null` → `_getQuoteRate` throw → watcher 外层 catch **`decodeErrors++` + 丢弃本次价格（cursor 已推进）** | 源码 L199-206、L461-473；probe |
| 4.18 | 重连重锚 | `subscribed` 事件每次触发重锚，`anchorCount++`；重锚失败仅在事件路径 log error（watch 保持 active 旧 cursor）；首次 watch 的 anchor 失败会整次回滚（active=false/删除订阅/`subscribeFailures++`） | 测试第 5 项；源码 L127-133、L365-378、L258-273 |
| 4.19 | 退订/清仓 | `unwatch` 删除并 `removeSubscription`；此后该 pair 日志 → droppedForeignLogs；清仓成功 → `_disarmExternalMarketWatch`（删 4 张 map + unwatch）；手动卖清仓同样触发（#7） | 测试第 6 项；引擎 L4646 |
| 4.20 | 订阅失败/错误码 | `watch` 失败：回滚 `_watches/_pairToToken`、`subscribeFailures++`、尽力退订、抛带 **`err.code` 原样**（含 RPC 错误码如 `NETWORK_ERROR`；仅无 code 才 `SUBSCRIBE_FAILED`）；引擎 `_arm` 保留 managed、ERR 日志、同类告警一次（按 code 去重）、15s 重试；重试成功写 pair 并清 alerted | 测试第 7 项（`_arm` 失败）；QA B7 探针 |
| 4.21 | 初始化失败（**DIV-M4-001**） | JS 现态：`ANKR_WS_URL` 缺失/构造 throw → watcher=null、enabled=false、ERROR+Telegram；无 managed 抑制，旧卖腿仍可由毕业路由走 PCS；无重试。**Rust 契约（accepted-lead DIV-M4-001）：fail-closed 保留接管态 + 告警 + 15s 周期重试，绝不回落旧内盘卖腿盲卖**（详见 §2.7.1.1） | 引擎 L5685-5692；`divergence.json` DIV-M4-001（`6bf3ab66`） |
| 4.22 | 重启恢复（**DIV-M4-002**） | JS 现态：仅恢复已毕业且 `amount>0` 持仓；`_liveGraduatedInfo` FA `graduated=true` 短路（不取 DB quoteToken/dexPool）、只读 DB `payload.quoteToken`、忽略 `payload.quote`/`payload.dexPool`；**arm 不传 dexPool**；峰值从新进程第一笔外盘价重算。**Rust 契约（accepted-lead DIV-M4-002）：优先从 DB payload 补全 grad info/quote/pool（flap `dexPool`+`quoteToken`、`token_quote_set.quoteToken`、four.meme `quote`）；数据不可用回退 JS 原路径**（详见 §2.7.3） | 引擎 L5759-5781、L6606、L5622-5650；`wss-event-writer.js`；FA L2532-2533/L5172-5181；`divergence.json` DIV-M4-002（`6bf3ab66`） |
| 4.23 | 毕业挂载边界 | 仅 `token.status==='bought'` 且 `qty>0`；`platform = token.platform || (info.quote !== undefined ? 'fourmeme' : null)`；four.meme `quote` 零地址经 `normQuote` 归 null；flap `quoteToken` 可能 null（BNB 盘）→ 用 dexPool/寻找 WBNB | 引擎 L6242-6272；collector info 形状 |
| 4.24 | 旧卖腿抑制 | 仅 `_isLive` 且 managed；7 点全拦；`externalTrailingExit` 唯一放行；手动卖直调 `_executeSell` 不受限；非 live 零影响 | 测试第 7 项；引擎 L3730/3846/3923/4215/4289/4337 |
| 4.25 | 卖单失败保留接管 | `_emitSellSignal` 失败（冷却/无 USD 锚/链上失败）→ 不 disarm、不 unwatch、峰保留；15s 周期重试且受 `_sellingTokens/_sellCooldownUntil` 守卫；全清成功才 disarm | 测试第 6 项；引擎 L5873-5948 |
| 4.26 | 无 USD 锚 | `_getBnbUsd()<=0` 或 `priceBnb<=0` → warn 跳过（不卖、不丢峰），等下一笔/下轮 | 引擎 L5886-5893 |
| 4.27 | 周期重试重入 | setInterval 不等待上一轮；`_trigger...` 有 `_sellingTokens`/冷却守卫；`_arm` 有 pending map 去重；但 `_arm` 成功写 state 无 `_sellingTokens` 互斥 | 引擎 L1674-1680、L5784-5822 |
| 4.28 | 配置边界 | `enabled===false` 仅字面 false 关；`drawdownSellPct` 非 null 非有限或越界 → **初始化 throw**；`retryIntervalMs` 非法（<1000/NaN/非数）→ 15000；`quoteRateTtlMs` 无校验；实验级 `externalMarket` 浅覆盖整体替换默认段 | 引擎 L5662-5682 |
| 4.29 | stop 顺序/清理 | `stop()`（L1914-1972）先清 interval，收集链 eventWriter→senderResolver→collectors，然后 watcher.stop；清空 4 状态容器；不重置 `_externalWatchPending`/watcher 内部 stats/quote/decimals cache | 引擎 L1914-1972 |
| 4.30 | 源码锁/回测零接线 | 上述 §1.3 正则必须保持；`BacktestEngine` 不得 require/引用 | `_test_external_trailing_exit` 第 4 项 |
| 4.31 | 断线态 waiter 超时 quirk（EOQ-9） | 断线时 `addSubscription` 登记的 waiter 无 pending 条目 → `stop()`/`_scheduleReconnect()` 的 `_rejectAllPending` 不拒绝它，直到 `subAckMs` 超时以 `subscribe_ack_timeout` 拒绝；多 waiter 单个超时把 `requested=false` | QA 非阻断 #12；源码 L149-167/L342-358 |
| 4.32 | Decimal 科学计数法输出 | `toString()` 按 `toExpNeg=-7`/`toExpPos=21`；`peakPriceBnb/lastPriceBnb/priceQuote/priceBnb` 可为 `'8.007158e-9'`/`'1e-7'`/`'1e+21'`；构造超长 digits `toString` 亦可科学计数并保留全位（§2.2.5 第 4 条）；fixture 锁边界 | QA B1 探针 |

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

- **narrative / Jev / GMGN / 作弊门 / buyPoint / pointType / sellPointType / 策略包**：**M4 模块（6 文件）零耦合**——不 require/读写任何 narrative/Jev/GMGN/作弊门/buyPoint/pointType/sellPointType/策略包/DB，不定义任何 pointType/sellPointType/门臂/因子键。**M5 触发点** `_triggerExternalTrailingExitSell` 只**读** `_factorAggregator.buildFactorMap(t, now)`（try/catch 吞异常，构造 signal `factors`/`price` 用），**不写任何 FA 因子键、不新增因子键**；`externalTrailingExit` 是引擎硬出口等价对象，**不在策略库**、不过 `_evaluateSellPath`、不过 `sellGateLayer`/`factorSellFilter`/确认窗，仅受 `_emitSellSignal` 的 `_manualSellLocks`、`_sellingTokens`、接管闸（id 例外）、live 冷却与 `_executeSell` 约束。
- **gang**：引擎 `_wsPlatforms().some(fourmeme|flap)` 排除 gang-only；gang 毕业票走 `_graduatedManualIntercept` 人工处置（不在本模块迁移）；`gang` collector/BAW 属 Gate 0 不迁。
- **BacktestEngine**：零接线（无 `ExternalMarketWatcher`/`externalTrailingExit`；回测没有外盘订阅，毕业票回测仍走既有毕业/卖腿逻辑）。
- **OPB / legacy preBuy / 叙事直调**：无耦合。
- **对拍要求**：本模块无 `active:false` 类型/臂/因子键需要临时开启；但引擎桥接的 `_externalManagedTokens` 行为必须按 §2.7.7 七个抑制点逐点对拍（测试可在 M5 临时注入 managed Set 验证）。

---

## 6. 外部依赖注入与测试隔离

现有 JS 可注入 seam（Rust 应保留对应 trait/接口，避免隐藏全局）：
1. **watcher**：`opts.provider`（**JS oracle 必须提供 ethers 兼容 `{getBlockNumber(), call(tx)}`**，tx 形状 `{to,data}`/`{blockTag:0|123,to,data}`，由 §7.2 ethers adapter 把方法级响应表编码成 `encodeFunctionResult` hex；Rust 对应 §6.6 方法级 `EvmRpc` trait+BlockTag）、`opts.wsClient`（EventEmitter；`connect/stop/isOpen/addSubscription/removeSubscription`）、`opts.chain`（默认 BSC）、`opts.onPrice`、`opts.logger`、`opts.experimentId`。测试约定 `wsClient && provider` 同时注入以跳过 env/AnkrWsClient 创建（env 边界四组合见 §2.5.1，E1）；或注入后覆写 `_discoverV2Pair/_readDecimals/_readV2State/_getQuoteRate`（测试现状，fixture 的 deferred 竞态即覆写 `_getQuoteRate`）。
2. **AnkrWsClient**：`opts.url` + 所有时延/超时参数 + RPC 方法名参数；JS 无时钟/WS 注入（`Date.now`/`setTimeout`/`setInterval`/`new WebSocket` 直读；录制 harness 用 fake clock/timers/fake `ws` 模块，见 §7.2；Rust 一律注入 `Clock`/`Timer`/`WsTransport`）。
3. **pool-discovery**：所有函数显式 `provider` 参数（**JS oracle: ethers 兼容 `{getBlockNumber, call(tx)}`，由 §7.2 ethers adapter 提供；Rust: 方法级 `EvmRpc` trait + BlockTag**）；`decimalsCache/quoteRates` 调用方 Map；`discoverMainPool` 的 `nowSec` JS 内部 `Date.now()` 不可注入（EOQ-10 / 已登记 DIV-M4-003；录制 harness fake `Date.now`；Rust 经 Clock/显式参数注入）；`QUOTE_DECIMALS` 模块级全局（Rust 改为显式缓存上下文；JS fixture 以 resolved-path cache/独立子进程隔离，见 §7.2/E8）。
4. **swap-decoder / chain-configs / external-trailing-exit**：纯函数零 IO/零时钟；仅 `resolveAnkrUrls` 读 `process.env.ANKR_WS_URL`（录制 harness 保存/恢复 env；Rust 用显式参数/装配层读 env）。
5. **引擎**：`_externalMarketWatcher` 可直接注入桩（单测现状）；`_notifyLiveAlert` 注入；`evaluateExternalTrailingExit` 为纯函数可独立测；JS `Date.now` 在引擎侧直读（M5 单测/录制需 fake clock 接管）。
6. **Rust 注入契约（QA B6 补齐）**：
   - **RPC 采用「方法级 trait」**（不选 raw calldata 层，避免在 richer-collector 复刻 ethers ABI 编解码器；生产适配器内部用 JSON-RPC/ABI 实现即可）：
     ```rust
     #[derive(Clone, Copy, Debug, PartialEq, Eq)]
     pub enum BlockTag { Latest, Number(u64) } // 对应 ethers blockOpts: null/undefined→Latest；0→Number(0)
     #[async_trait] // 或项目既定异步 trait 方案
     pub trait EvmRpc {
       async fn block_number(&self) -> Result<u64>;
       async fn get_pair(&self, token_a: &Address, token_b: &Address, block: BlockTag) -> Result<Address>;
       async fn get_pool(&self, token_a: &Address, token_b: &Address, fee: u32, block: BlockTag) -> Result<Address>;
       async fn get_reserves(&self, pair: &Address, block: BlockTag) -> Result<(U112, U112, u32)>;
       async fn token0(&self, pool: &Address, block: BlockTag) -> Result<Address>;
       async fn token1(&self, pool: &Address, block: BlockTag) -> Result<Address>;
       async fn decimals(&self, token: &Address, block: BlockTag) -> Result<u8>;
       async fn symbol(&self, token: &Address, block: BlockTag) -> Result<String>;
       async fn balance_of(&self, token: &Address, owner: &Address, block: BlockTag) -> Result<U256>;
       async fn slot0(&self, pool: &Address, block: BlockTag) -> Result<Slot0>;
       async fn liquidity(&self, pool: &Address, block: BlockTag) -> Result<U128>;
       async fn observations(&self, pool: &Address, index: u16, block: BlockTag) -> Result<(u32, U56, U56, bool)>;
     }
     ```
     - **`block` 必须带 tag，且保留 `Latest` 与 `Number(0)` 区别**（`_anchorWatch` 用 `readV2State(pair, blockNumber)`；`readV3State.observations(slot0[2], o)`；`readPoolSpot/anchorPool/discoverMainPool` 可选 blockTag；JS `blockOpts(blockTag) = blockTag == null ? {} : {blockTag}`）；`get_block_number` 无 tag；`decimals` 返回 `u8` 但 JS 分支 `Number.isInteger && 0..36` 仍需校验（produces `decimals 非法` for 37/255）。
     - `ethers` 超时语义：per-request `fetchTimeoutMs`（默认 8000；`TimedJsonRpcProvider._getConnection` 设置 conn.timeout；Rust RPC 客户端请求级 timeout = 该值）；`batchMaxCount:1` 与 `staticNetwork:true` 的等价行为由生产适配器负责（单测不触发网络，只断言 `create_provider` 的配置结构/默认 8000）。
     - fixture 录制 = **方法名 + 参数（含 blockTag）+ 返回值**（解码后值：地址小写、u112/u256/u128/int24 用十进制串、bool、tuple 数组、revert/error 用 `$jsThrow`），不是原始 calldata（若后续需要传输层集成测试，可另加 raw eth_call 表，非本 spec 主 fixture）。**注意两侧接口不同**：Rust 实现方法级 `EvmRpc`；JS oracle 的 `provider` 必须是 ethers 兼容 `{getBlockNumber(), call(tx)}`（tx 形状 `{to,data}` / `{blockTag:0|123,to,data}`），由 §7.2 的 ethers adapter 读取同一份方法级响应表、按 `tx.data` selector 解码并用 `Interface.encodeFunctionResult` 返回 hex。fixture 的方法级表是经该 adapter 解码后的中间表示（R3）。
   - `trait WsTransport`（`connect/send/ping/close` + incoming frame stream）与 `trait Timer`/`Clock`（ping/heartbeat/subAck/reconnect 退避/`lastMessageAt`/`connectingSince`/`eventTsMs`/`lastActivityTs`/`_getQuoteRate` TTL 的 now）。**Rust 侧所有时间必须注入 `Clock`（禁止直读系统时钟）**：`AnkrWsClient`、`Watcher`（`_onNotification` 的 lastEventAt/eventTsMs/`_lastLogAt`/`_getQuoteRate` TTL/atMs）、`pool_discovery::discover_main_pool`（`now_sec`）；测试用假钟步进。JS 录制侧的 `Date.now`/timer/WS 注入方案见 §7.2。
   - watcher 的 `onPrice` 回调（同步/异步桥接）：**默认逐位复刻 JS 的「不 await + 可异步乱序」语义**（cursor 在处理入口同步推进；价格计算/回调不阻塞后续通知；冷 quote 竞态见 §2.5.3/EOQ-5）。若要改为 per-pair 串行队列或等待 onPrice，必须先登记新 DIV + Lead 签字（不得私改）。
   - 日志 trait：`log(level, experiment_id, module, message)`，吞 logger 异常（对齐 `_log` try/catch）。

---

## 7. Fixture 录制需求（可执行方案，QA B6 补齐）

### 7.1 编码协议与 codec 扩展

- **复用 `scripts/rust-parity/core-fixture-codec.cjs`**（`schemaVersion 1`）：现有支持 `$jsNumber`（`NaN/Infinity/-Infinity/-0`）、`$jsUndefined`（须 `true`）、`$jsSet`、`$jsMap`、`$jsThrow`（`{name,message}`，message 逐字）、**`$jsBigInt`（已支持**：`encode(BigInt)→{$jsBigInt:"<十进制>"}`，decode/validate 校验 `^-?\d+$`；`js-numeric.md` §6.1 已更新——**r1 关于 codec 不支持 `$jsBigInt` 的旧说明作废**）；缺失键 ≠ null，显式 `undefined` 编码为 `$jsUndefined`。
- **新增 `$jsDecimal` 协议（M4-T5 对 `core-fixture-codec.cjs` 的扩展项，须随 M4 一起评审）**：
  - 现状：`codec.encode(new Decimal('0.5'))` 会抛 `encode: 函数不可编码 ($.constructor)`（Decimal 实例含 own enumerable `constructor` 函数）；`JSON.stringify(decimal)` 走 `toJSON` 得 `"0.5"`。recorder **禁止**把 Decimal 实例直接交给 `codec.encode`。
  - 协议：`{"$jsDecimal":{"str":"<Decimal.toString() 精确串>","precision":20|60}}`（单键对象；`str` 可为普通/科学计数法或 `'NaN'`/`'Infinity'`；`precision` ∈ `{20,60}`；`validateEncoded` 校验键仅 `str`/`precision`、`str` 为字符串且可由 Decimal 解析、`precision` 合法）。encode 侧建议由 recorder helper 显式转换（`codec` 不强制 require decimal.js；若扩展自动 encode 须检测 `toJSON`+`toNumber` 等特征且不依赖 `isDecimal`——实测实例无 `isDecimal` 属性）；decode（JS harness）按 `precision` 选 `D20`/`D60` 构造 `new Decimal(str)`；Rust loader 解码为 `DecimalFixture{str, precision}` 并用对应 `DecimalSpec` 还原，**比较 `str` 逐字节相等**（另可断言数值）。需要同时断言 number 时使用独立字段（如 `drawdownPct` 普通 number / `$jsNumber`），不塞进 `$jsDecimal`。
  - 输入为普通十进制字符串（如 `evaluateExternalTrailingExit` 的 `priceBnb:'0.00012'`）保持 JSON string，不包 `$jsDecimal`；`$jsDecimal` 用于 **Decimal 对象输入/输出**（`spotFromReserves`/`swapFromV2`/`spotFromSqrtPriceX96`/`formatNumeric`/`resolveQuoteRatePool.rate`/watcher `priceQuote,priceBnb`/pool `spot,tvlBnb,bnbPerQuote` 等）。
- **大整数**：`$jsBigInt` 十进制串（`U256/I256` 边界值、`dataWords`、`parseInt` 结果若为 BigInt）；hex 日志 data/topics 用原样 hex 字符串；byte arrays 不出现。
- **顶层 fixture schema（所有 M4 fixture 统一）**：
  ```json
  {
    "schemaVersion": 1,
    "id": "external-market-watcher",
    "module": "richer-collector::external_market_watcher",
    "baselineCommit": "093732b3",
    "generatedBy": "scripts/rust-parity/record-m4-external-market-fixtures.cjs",
    "specSha256": "<录制时本 spec sha256>",
    "sources": [{ "path": "src/...", "sha256": "<hex>" }],
    "harness": "pure | watcher | pool-discovery | ws-client | engine-wiring",
    "clockPolicy": "fake" ,
    "cases": [
      {
        "id": "emw_cold_quote_same_tx_race",
        "group": "notification",
        "op": "watcher.steps",
        "steps": [{ "op": "clock.set", "nowMs": 1700000000000 }, "..."],
        "input": { "/* 编码值 */": true },
        "expected": { "/* 编码值 */": true },
        "expectThrow": { "$jsThrow": { "name": "Error", "message": "<逐字>" } },
        "jsOnly": false,
        "divergence": null,
        "note": ""
      }
    ]
  }
  ```
  - 每个 case 必须含 `id`/`group`/`op`（或 `steps`）+ `input`，且 `expected` 与 `expectThrow` 互斥；`jsOnly` 仅用于明确登记差异的极端合成输入；`divergence` 标注 `DIV-M4-001/002` 等（期望语义非 JS oracle）。
  - 对拍：`node scripts/rust-parity/compare.cjs --js a.json --rust b.json`（或 M4 harness 直接比较）；录制器 `--check` 模式重算并逐字节比对（参考 `scripts/rust-parity/record-m3-factor-checks-fixtures.cjs` 模式：固定基线 SHA、`specSha256` 断言、`--check` 确定性重放）。

### 7.2 JS 录制 harness 与时钟/WS/timer 注入（`scripts/rust-parity/m4-external-market-harness.cjs` 建议）

- **时钟**：recorder 在 case 边界安装/恢复 `Date.now` 桩（固定起点，`clock.set/advance(ms)` 步进）；所有依赖 `Date.now` 的字段（watcher `lastEventAt/eventTsMs/_lastLogAt`、`_getQuoteRate` `atMs`/TTL、pool-discovery `nowSec=Math.floor(Date.now()/1000)`、AnkrWsClient `_connectingSince`/`lastMessageAt`）在 fake 时钟下确定性输出；断言直接比较归一化后的固定时间值（不写真实时间）。Rust 侧对应全部注入 `Clock`（§6.6）。
- **fake timers**：替换 `setTimeout/setInterval/clearTimeout/clearInterval`（记录 `{id, dueMs, kind, cb}` 队列；`advance(ms)` 按 `(dueMs, seq)` 顺序触发并处理重入；`clear*` 移除；`unref()` 记 flag）；用于 `AnkrWsClient` ping/heartbeat/subAck/reconnect 与 watcher 测试。fixture 记录 timer 触发序列/stats，不依赖墙钟。
- **fake WebSocket 注入（QA R2 修正）**：`require.cache` 的键是 `require.resolve` 后的绝对路径；**`require.cache['ws']` 实测不存在（为 undefined/false 键），按裸模块名写入无效**。且 `ankr-ws-client.js` 在模块加载时就把 `WebSocket = require('ws')` 捕获到模块作用域（L17），若此前已被 watcher/其它用例加载，后续替换不生效。harness 必须：
  ```js
  // 方案①：resolved-path cache 替换 + 强制重载 ankr-ws-client（推荐）
  const wsPath = require.resolve('ws');
  const clientPath = require.resolve('../../src/collectors/external-market/ankr-ws-client.js');
  const prevWs = require.cache[wsPath];
  require.cache[wsPath] = { id: wsPath, filename: wsPath, loaded: true, exports: FakeWebSocket };
  delete require.cache[clientPath];            // 清模块缓存，使其重新捕获 FakeWebSocket
  const { AnkrWsClient } = require(clientPath);
  // case 结束：恢复 require.cache[wsPath]=prevWs（或 delete）并再次 delete clientPath，防跨用例串味
  // 方案②：拦截 Module._load(request, parent, isMain)，request==='ws' 时返回 FakeWebSocket
  ```
  `FakeWebSocket` 需提供静态 `OPEN=1/CONNECTING=0/CLOSING=2/CLOSED=3`、实例 `on(event,cb)/removeAllListeners/send(str)/ping()/close()/terminate()/readyState`；测试命令 `fake.emit('open')/emit('message', Buffer)/emit('close', code, reason)/emit('error', err)`；`send` 记录帧与序号；同一 ws 实例按构造序捕获。fixture steps 通过 `ws.emit`/`ws.close`/`ws.connected` 驱动；断言 `framesSent` 逐字 JSON 串。
- **JS oracle provider 适配层（QA R3，必须由 `m4-external-market-harness.cjs` 实现）**：
  - **事实**：`pool-discovery` 与 watcher（`_factoryV2/_factoryV3`/V3 pool）全部通过 `new ethers.Contract(addr, ABI, provider)` 发起读；ethers 只调用 provider 的 `call(tx)`（实测 tx 形状：**`{to, data}`**；带 blockTag 时 **`{blockTag:0|123, to, data}`**），不会调用方法级 `getPair/...`；provider 还必须实现 `getBlockNumber()`。**不能**把方法级对象直接传给 JS oracle（会 `provider.call is not a function`）。
  - **harness 适配器契约**：构造 `{ getBlockNumber: async () => scriptedBlockNumber, call: async (tx) => ... }`：
    1) 按 `lc(tx.to)` 解析目标 ABI：`chain.v2Factory`→`ABI.FACTORY_V2`、`chain.v3Factories[]`→`ABI.FACTORY_V3`、已知 pair 地址→`ABI.PAIR`、已知 V3 pool 地址→`ABI.POOL_V3`、ERC20（token/quote/WBNB）→`ABI.ERC20`；对每个候选 ABI 用 `new ethers.Interface(abi)` 调 `parseTransaction({ data: tx.data })`（或按 selector 匹配），得到方法名与解码参数（地址 lower、uint 为 bigint、tuple 按 ABI）。
    2) 归一化 block：`tx.blockTag === undefined ? 'latest' : Number(tx.blockTag)`（保留 `0` 与 latest 区别）。
    3) 在 fixture 的**方法级响应表**中查 `{method, args, block}`（args 规范化：地址 lower、数字十进制/bigint 串）；命中成功 → `iface.encodeFunctionResult(method, result)` 返回 hex；命中 `{$jsThrow:{name,message,code?}}` → reject 对应 Error（保留 message/code）；表缺项 → reject `Error("fixture provider: no response for <method>(...) block=...")`。
    4) 记录 `calls[]`（method/args/block）供调用计数断言。
  - fixture 仍存**方法级表**（便于 Rust `EvmRpc` trait 对拍），但注明其为「经 ethers adapter 解码后的中间表示」；harness adapter 是必做组件，watcher/pool-discovery 的 JS oracle 均走真实 `ethers.Contract` + 该 provider（`_test_external_market_watcher.cjs` 的 V3-only 用例即同构：`call(tx)` 里 `ifaceFactoryV2.parseTransaction / encodeFunctionResult`）。
- **watcher**：
  - provider 用上述 ethers 适配器（方法级响应表）；`wsClient` 用最小 EventEmitter（测试现状 `mkClient`：`connect/stop/isOpen/addSubscription/removeSubscription` 记录 `subs/removed`）；`onPrice` 记录事件队列；
  - 覆写 seams：`_discoverV2Pair`（NO_PAIR/错误注入）、`_readV2State/_readDecimals/_getQuoteRate`（现有测试覆写方式，fixture 记录覆写行为，Rust 单测经 trait/注入实现）；`process.env.ANKR_WS_URL` 每例前保存/恢复（缺失/空白/短 key/尾斜杠）。
  - **冷 quote 竞态确定性录制（EOQ-5，E7 修正）**：将 `_getQuoteRate` 换成 **deferred 队列**（返回外部可控 `{promise, resolve, reject}`）；steps：`watch`（quote 非 WBNB）→ `emit Sync tx1`（触发 deferred#1，断言 quoteRate call 1）→ `emit Swap tx1`（触发 deferred#2，断言 call 2；两笔均越过 dedupe）→ 解析并按微任务步进 flush。**两个 case**：
    - case A（默认解析序：#1 先）：`resolve #1`→flush→`resolve #2`→flush → `onPrice` 2 次顺序 **`[v2-sync, v2-swap]`**（同 txHash）、`priceEvents=2`、`lastEmitTx=tx1`；
    - case B（反向解析序：#2 先）：`resolve #2`→flush→`resolve #1`→flush → `onPrice` 2 次顺序 **`[v2-swap, v2-sync]`**（同 txHash）、`priceEvents=2`、`lastEmitTx=tx1`（最后状态按最后解析的同步结果，fixture 记录 priceQuote/priceBnb 等字段）。
    不得依赖真实 RPC/真实 setTimeout 时序（flaky）；**不得写成「恒 sync 先 swap 后」**。
  - 其余事件（`subscribed`/首锚失败/重锚、foreign/stale、NO_PAIR、NETWORK_ERROR code 保留 vs 无 code `SUBSCRIBE_FAILED`、同块日志接受、TTL、WBNB=1、unwatch/stop）按 §2.5 逐条生成 case（`clock.set/advance` 控制 TTL）。
- **`ankr-ws-client`**：上述 fake WS（R2 配方）+ fake timers + fake clock；steps schema：`{op:'construct', opts}`、`{op:'connect'}`、`{op:'clock.advance', ms}`、`{op:'ws.emit', event:'open'|'message'|'close'|'error', ...}`、`{op:'client.call', method:'request'|'addSubscription'|'removeSubscription'|'forceReconnect'|'stop'|..., args}`；每步可带 `expect`（事件/返回值/stats/`isOpen`/`framesSent`/`timers`）。覆盖：帧分派顺序（id 应答→通知→error→unknown）、ack 成功/error/timeout、移除在途、断线重订阅退避 2/4/8/16/32/60/60、heartbeat CONNECTING 宽限/超时、forceReconnect、stop `wss_stopped`、**断线态 waiter 超时 quirk（§2.4.6）**、parse error、stats 全字段、maskedUrl。
- **`pool-discovery`**：
  - `Date.now` 桩固定（`discoverMainPool` 的 `nowSec`）；**模块重载隔离（QA R2/E8 修正）**：用 `require.resolve('.../pool-discovery.js')`（及按需 `swap-decoder/chain-configs` 的 resolved 绝对路径）作 `require.cache` 键删除后重载，隔离模块级 `QUOTE_DECIMALS`（Rust 单测改为显式缓存上下文，见已登记 DIV-M4-003）。**注意**：watcher 模块加载时已 `const { readV2State, readDecimals, ... } = require('./external-market/pool-discovery')` 捕获旧引用，中途重载 pool-discovery 不会更新已加载 watcher；因此 harness 须 **按 fixture 类别在独立子进程/全新 require 环境运行**，或在重载后重新 require watcher（本 spec 推荐每类 fixture 独立子进程或全模块图 fresh require；同一进程内禁止混跑 pool-discovery 重载与已加载 watcher 用例）；`process.env.ANKR_WS_URL` 保存/恢复。
  - **私有函数可实施性**：`evaluateCandidate`、`readTokenSymbol`、`assertPoolMatches` **未 export**（module.exports L431-450）。处理二选一（优先 A）：
    - A. 行为录制（默认）：`evaluateCandidate` 四闸/优先级/covered 豁免等全部经导出入口 `discoverMainPool`（配方法级 RPC 响应表）驱动，断言返回 `candidates[]`（含 `reason/error/spot/tvlBnb/tvlUsd/staleExempt/poolMeta`）与 `chosen/uncoveredReason`；`readTokenSymbol` 经 `discoverMainPool().token.symbol` 覆盖正常/异常；`assertPoolMatches` 经 `anchorPool`/`discoverMainPool` 的错误输出覆盖。不可达的候选组合标 `note` 并降级 Rust 单测（记录原因）。
    - B. 仅对行为录制无法触达的私有分支：测试 harness 用 Node `Module._compile` 读取同一源码并追加临时导出（`module.exports.__priv = { evaluateCandidate, readTokenSymbol, assertPoolMatches };`）后从内存模块调用——**不改 JS 源文件**，输出仍为真实 JS oracle；fixture case 标 `harnessPath:"module_compile_priv"`。
  - **`readDecimals` 非法分支**：`ethers` ABI `uint8` 解码经合法 `provider.call` 只可能得 0..255；`-1/小数/非数` **ABI 不可达**。fixture 用合法值 `0/36/37/255` 覆盖接受/拒绝（`37`/`255` 触发 `decimals 非法`；`0/36` 接受）；`-1/小数/非数` 不录 provider.call 用例（标 `notApplicable: "ABI uint8"`），由 Rust 单测直接测校验函数或 Contract 级 mock 层覆盖。
  - provider 响应按**方法级响应表**录制（中间表示，由 §7.2 ethers adapter 解码 `tx.data` 后查表并 `encodeFunctionResult` 返回；JS oracle 侧实际接口是 `{getBlockNumber, call(tx)}`）：`{method:'getPair', args:[a,b], block:'latest'|number, result:['0x...'] | $jsThrow}`、`getReserves/token0/token1/decimals/symbol/balanceOf/slot0/liquidity/observations/getPool`；记录调用顺序/次数（`Promise.all` 并发但返回按方法调用集合断言，不做跨方法顺序强断言）。
  - **调用参数录制（EOQ-10 / 已登记 DIV-M4-003）**：每个 `pool-discovery` case 的 `input` 显式记录导出函数调用参数（`tokenAddress`、`o = {isNative, extraQuotes, minTvlUsd, minNativeTvlBnb, maxStaleSec, coveredPoolAddress, bnbUsd, decimalsCache/quoteRates 初值}`），`nowSec` 由 `clock.set` 固定（`Math.floor(now/1000)`）并写入 case `clockPolicy`；Rust 按已登记 DIV-M4-003 显式 `PoolDiscoveryConfig`/缓存上下文/`now_sec`（Clock）参数调用，必须得到相同 expected（默认值 0.01/18/3600/5000/100 与 JS 相同）。
- **纯函数（chain-configs/swap-decoder/trailing-exit）**：`harness:"pure"`，类似 M3 `js.callExport` case：`{op:'js.callExport', module, fn, args}`；Decimal 输出见 §7.1；异常用 `$jsThrow`；`resolveAnkrUrls` 的 env 值作为 case 输入由 harness 设置/恢复（不直接读真实环境）。
- **引擎接线（M5）**：沿用 `_test_external_trailing_exit` 的原型桩模式（`Object.create(prototype)` 注入 `_externalMarketWatcher/_notifyLiveAlert/_emitSellSignal/_getHolding/_tokenPool/_externalTrailingStates/...`，`Date.now` 桩）；DIV-M4-001（init 失败 fail-closed）与 DIV-M4-002（restore DB 补全/回退）在 fixture 中 `divergence` 标注，期望按 Rust 契约并附 JS 对照。

### 7.3 真实帧/大 fixture 存储与零网络边界

- **零网络**：所有 fixture 回放与单测**严禁触网触库**；不启动真实 ANKR WSS/HTTP 探针。
- **小合成帧/静态形状锚进 git**：`rust/fixtures/collector/external-market/` 下全部 JSON（建议单文件 ≤256 KiB）为确定性合成/脱敏样本；另存 `rust/fixtures/collector/external-market/samples/ankr-bsc-ws-shape-anchor.json`（静态脱敏：1 条 `eth_subscribe` ack 帧 + 1 条 `eth_subscription` logs 通知帧的真实 BSC 形状样本，注明抓取日期/网络/已脱敏/不含 key，仅作字段形状锚，回放零网络）。
- **大 fixture（真实长序列）**：>256 KiB 或含数百+事件的真实录制**不进 git**；存 182（如 `/home/ubuntu/richer-js-fixtures/collector/<name>.jsonl`），在 `rust/fixtures/collector/external-market/large-manifest.json` 登记 `{id, file, bytes, sha256, specSha256, baselineCommit, capturedAt, source, note}`；测试默认跳过（需显式本地路径 + sha256 校验），CI/零网络验收只跑 git 内小 fixture。说明：T322 真实叙事仅作展示/单点换算锚，不依赖网络。
- **录制器**：建议单一脚本 `scripts/rust-parity/record-m4-external-market-fixtures.cjs`（+ `m4-external-market-harness.cjs`），支持 `--only <fixture>`、`--check`（确定性重放逐字节比对）、固定 `TZ=UTC`、录制前断言目标 JS 在基线 commit 零差异、写 `sources` sha256 与 `specSha256`。

### 7.4 Fixture 清单（必含用例，r4 路径对齐实录音）

| Fixture 路径（git 内，小 fixture） | 覆盖 | 必含用例 |
|---|---|---|
| `rust/fixtures/collector/external-market/external-trailing-exit.json`（core-pure-modules 固定路径/id） | `evaluateExternalTrailingExit` | 真值表全序列（`100→120→110→130→97.5`）；恰线（`100/75`、`0.00012/0.00009`、`1/0.75`）；**tie 例 `{peak:'0.33333333333333333333'}+'0.25'`：原始 `drawdown='24.999999999999999999'`、`shouldSell=false`、`drawdownPct=25`（number）**；>25%（`100/74`）；未破峰（`100→90→99`）；相等峰；`state` 额外键/残留 `triggeredAt`；**`peak='0'` + `'1'`/`'0.5'` → 分支 A 新高**；**`peak='NaN'/'Infinity'` → shouldSell=false/drawdownPct=NaN**；**`peak='abc'` → `$jsThrow` `[DecimalError] Invalid argument: abc`**；错误参数（drawdownPct `0/100/-1/NaN/Infinity/'25'`；price `''/null/undefined/true/{}/'abc'/'NaN'/'Infinity'/'-1'/'0'/'1e-400'`）；`$jsDecimal` 60 位输入与 20 位舍入（含 `1e-400`、`8.007158e-9`、`1e-7/1e-6/1e+21/1e+20` 科学边界、52 位/61 位长串构造→科学输出、`new D(0.1)`/`25.1` number 输入、跨精度 `D20(D60)`、`new D60(2).pow(192)` vs `new D20(2).pow(192)`、`new D60(sqrt48).pow(2)`、负整数指数）；`nowMs` 缺省/0/null/`''`；`peakPriceBnb` 非字符串（Decimal/number）；`toNumber` 正确舍入例（`33.333333333333333333→33.333333333333336`、`1e-400→0`）；`drawdownPct` test 标题 8.333333333333332 与实测 8.333333333333334 之差以实测为准 |
| `rust/fixtures/collector/external-market/external-market-chain-config.json` | chain-configs | 全部地址/数组（含大小写/lc 后值）；`EVENT_SIGS`/`TOPIC0` 逐字；`topicsForVersion(2/3/4)` 含 throw 文案；`classifyTopic0` 命中/未命中/大写；`resolveAnkrUrls` env 形态（缺失/空白/短 key/尾斜杠/正常；harness 保存恢复 env）；**trader 漂移锁（EOQ-13 / QA R6）**：recorder 读取 `PancakeSwapV2Trader.js` 源并用显式正则抽取 router/factory/WBNB/QUOTE_CANDIDATES；**断言口径**：`QUOTE_CANDIDATES[0].toLowerCase()===WBNB_LC`（trader 10 项首项 WBNB）且 `QUOTE_CANDIDATES.slice(1)` 与 `SOURCES.V2_QUOTE_CANDIDATES`（9 项，不含 WBNB）**逐项相等**（或两边小写集合相等且 `SOURCES.V2_QUOTE_CANDIDATES` 不含 WBNB；**不得直接对 10 项全表与 9 项 SOURCES 逐项比较**）；V2 router/factory/WBNB 对 trader 源码比对；`PANCAKE_V3_*`/`UNIVERSAL_ROUTER` 仅锁 `chain-configs` 常量并注明出处（PancakeSwapV3Trader/UniversalRouterTrader，未纳入 V2 trader 源 drift 锁）；fixture 记录 `traderSourceSha256` 与抽取结果；Rust 单测断言常量等于 fixture 期望（源改动未同步即红） |
| `rust/fixtures/collector/external-market/external-market-swap-decode.json` | swap-decoder | V2 Sync（2 字/3 字/不足/第 3 字 Number 精度）；V2 Swap（合法 buy/sell、token0=quote 反向 **dec18/18 与 dec6/18 两期望**、四金额 `$jsBigInt`、topics 不足/data 不足、矛盾/全零 `$jsThrow`）；V3 Swap（7 参/9 参、负 amount、int256 边界 `2^255−1/2^255/2^256−1`、sqrtPriceX96=0/1/2^96、数据不足）；`spotFromReserves`（0 储备、非对称 decimals 0..36、双向、56 位输出 `$jsDecimal`）；`spotFromSqrtPriceX96`（decimals 差正/负/0，token0 双向；`dec6/18→'1e-12'`、`dec0/36→'1e-36'`）；`swapFromV3`；`formatNumeric`（`<1e-18→null`、`1.005→toFixed`、非有限）；`topicAddress/dataWords/toInt256/parseBlockNumber/LogIndex` 边界（含 2^53−1 / 2^53 / 十六进制/非法） |
| `rust/fixtures/collector/external-market/external-market-pool-discovery.json` | pool-discovery | 方法级 RPC 响应表（含 blockTag）；`readDecimals`（缓存命中；**0/36 接受、37/255 触发 `decimals 非法`；-1/小数/非数标 ABI 不可达由 Rust 单测覆盖**）；`readTokenSymbol`（经 `discoverMainPool.token.symbol` 或 Module._compile 私有导出，正常/异常）；`readV2State/readV3State`（observationIndex 0/>0/observations 异常；blockTag `Latest/0/n` 记录）；`anchorPool` v2/v3/未知版本/配对不符；`readPoolSpot`；`resolveQuoteRatePool`（WBNB 恒 1 不缓存；V2 命中；V2 dust(<0.01)→V3 降级；V3 多池 liquidity 排序；全空 null；cache 命中；非法 rate 不缓存；`QUOTE_DECIMALS` 隔离）；`enumerateCandidates`（isNative/extraQuotes/去重/输入序/零地址过滤）；**`evaluateCandidate` 经 `discoverMainPool` 行为录制**（四闸/优先级/covered 豁免/TVL 100/5000 边界/bnbUsd null/READ_ERROR）；`discoverMainPool`（排序/chosen/uncoveredReason；fake `Date.now` 控 nowSec）；`discoverNativeRate` catch 消息；**`createProvider`（QA E3）**：断言 `p._timeoutMs===8000` 与 `p._getConnection().timeout===8000`（实例自有键仅 `_timeoutMs`，`_options` 不可读），构造不触发网络/chainId 调用（`staticNetwork` 行为断言），`batchMaxCount:1` 用源码锁或构造参数 spy（不把 options 当可读对象）；所有 RPC 响应经 §7.2 ethers provider 适配器提供 |
| `rust/fixtures/collector/external-market/external-market-ws-client.json` | ankr-ws-client | fake WS + fake timers + fake clock steps：open→ping/heartbeat；sub ack 成功/错误/超时/移除在途；notification 命中/未知；unknownFrame；error 帧；请求应答/超时/error；断连→`_rejectAllPending`→重连退避 `2/4/8/16/32/60/60`→open 重置→`_resubscribeAll`；heartbeat 未 OPEN/CONNECTING 宽限/超时；forceReconnect；stop 拒绝 `wss_stopped`；**断线态 waiter 不被 stop/reconnect 拒绝→`subscribe_ack_timeout` quirk（§2.4.6）**；parse error；stats 全字段；maskedUrl；framesSent 逐字 |
| `rust/fixtures/collector/external-market/external-market-watcher.json` | watcher | 方法级 provider 响应 + 假 client + fake clock：pool discovery 四优先级（dexPool 正常/读失败/不含 token/quote 冲突；normQuote/零地址/native；v2Quotes；V3-only `V3_UNSUPPORTED`；`NO_V2_POOL`）；**NO_PAIR 守卫（覆写 discovery 返回空）**；PAIR_MISMATCH/QUOTE_MISMATCH；订阅参数逐字（仅 active pair + topics 双层）；anchor 游标/同块日志接受（EOQ-6）/`subscribed` 重锚/首锚失败回滚且**保留 `err.code`（如 `NETWORK_ERROR`）**、无 code→`SUBSCRIBE_FAILED`；Sync/Swap 解码与价格（`2000e18/10e18`、quoteRate `0.5` → `priceQuote=0.005, priceBnb=0.0025`，`$jsDecimal`）；**冷 quote rate deferred 竞态（EOQ-5）两个 case**：case A 默认解析序 #1 先→`onPrice` 顺序 `[v2-sync, v2-swap]` 同 txHash；case B 反向解析序 #2 先→`[v2-swap, v2-sync]` 同 txHash；均 2 次 quoteRate、2 次 onPrice、`priceEvents=2`、`lastEmitTx=tx1`；所有 provider 响应经 §7.2 ethers 适配器（`call(tx)` 形状 `{to,data}`/`{blockTag:0|123,to,data}`）；stale/foreign/未知 topic/畸形 log；quote rate TTL/失败/WBNB 恒 1；`subscribed` 微任务序；unwatch/stop；stats/getStats |
| `rust/fixtures/collector/external-market/external-market-t322-replay.json`（可选） | T322 数值锚 | 仅纯函数/stub provider 单点换算：`spot=1.09295e-7`、rate `0.07326169797` → `priceBnb=8.007158e-9`（`$jsDecimal`）；`_resolveRoute` 属 M5 不在此 fixture；不依赖网络/未校验地址/真实 token 运行时 |
| 引擎接线（M5；**已录制** `rust/fixtures/collector/external-market/external-market-wiring.json`，commit `8a6a7bf2`，88 cases，schemaVersion:1 + cases/expected） | M5 | 配置解析/非法 `drawdownSellPct` throw/`enabled===false`；init 条件（virtual/gang/enabled false）；**init 失败 DIV-M4-001 fail-closed**（managed 抑制/告警一次/15s 重试/恢复成功）；arm 失败保留 managed/告警去重；**restore DIV-M4-002**（DB payload 补全 dexPool/quoteToken/quote/quote_set、FA null 查 DB、**FA true+DB 空无 gradRow 保持 graduated=true（R5 测试 `em_wiring_general_live_graduated_info_fa_true_db_empty`）**、数据不可用回退 JS、空持仓跳过）；**init 失败降级态下恢复/毕业钩子不得被 `if(watcher)` 跳过（E5）**；**PCS `quoteAddress` 取 `gradInfo.quoteToken` 而非 trailing state.quoteToken（B4）**；毕业挂载（flap dexPool/quoteToken、fourmeme quote 零地址）；7 个抑制点；触发卖单策略对象与 metadata 字段逐字；失败保留/15s 重试；手动卖清仓 disarm；stop 清理 |

**录制说明**：上述 8 份 collector fixture（7 份模块 fixture + 1 份 M5 接线 fixture，共 **450 cases**）已实际录制提交于 **commit `8a6a7bf2`**（路径 `rust/fixtures/collector/external-market/**`，含 `index.json`/`large-manifest.json`/`samples/ankr-bsc-ws-shape-anchor.json`）；**schema 为 collector 录制 schema（`schemaVersion:1 + cases/expected`），不是 M5 `m5-engine-case/v1`**；引擎接线 fixture 沿用该路径（`external-market-wiring.json` 88 cases），M5 **不重复创建** `rust/fixtures/engine/external-market-wiring.json` 或 `eng-external-*`；M5 自有 engine fixture（`rust/fixtures/engine/fixtures/eng-live-*` 等，schema `m5-engine-case/v1`）按 `traders-live.md` §8.4 另行录制。`_test_external_market_watcher.cjs` 当前所有数据均为内联 stub（pool/provider/client）；`ankr-ws-client.js`、`pool-discovery.js` 完整 API、`swap-decoder.js` V3 细节**没有任何直接单测文件**（仅 watcher 测试内一小段纯函数断言），上述 fixture 是 M4 对拍的主要数据资产；真实 ANKR 帧脱敏后仅作静态形状锚（§7.3），所有回放零网络。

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

- **大整数**：`U256` + `I256`（`dataWords` 每个词恰切 64 hex = 32 字节，范围 `[0, 2^256−1]`；**不存在「JS 未校验超 256 位」**——无符号 U256 足够；`toInt256` 补码按 `v >= 2^255 ? v - 2^256 : v`；`decodeV2Sync` 第 3 字 `Number(w[2])` 若需对齐 JS Number 精度用 `richer-core::jsnum::BigInt→Number` 语义；`decodeV3Swap.tick = Number(toInt256(w[4]))` 同）。**U256/I256 按 O-15 CLOSED 固定自研纯 Rust**（禁止 `ruint`/`alloy-primitives`；见 §8.4）；禁止 u128/f64。
- **地址/字节**：统一小写 `[u8;20]` 或 `String` lower；hex 解析接受 `0x`/大小写混合，行为对齐 `ethers`/`String(data)`；`topicAddress` 的「不校验长度」行为需明确复刻（fixture 标畸形输入）或经 Lead 批准收紧。
- **RPC 适配**：按 §6.6 **方法级 `EvmRpc` trait（带 `BlockTag`）**实现；生产适配器内部做 calldata ABI 编解码与 per-request timeout（`fetchTimeoutMs` 8000）、`batchMaxCount=1`、`staticNetwork` 等价行为；fixture 录「方法+参数+blockTag→解码值」，不录原始 calldata（可选传输层测试另附）。
- **WebSocket / HTTP / 异步运行时 / U256 / 十进制依赖口径（O-15 CLOSED；Lead 2026-12-24 裁定）**：workspace `rust/Cargo.lock` 当前仅 **64 包**（含 `rust_decimal`），尚无 `tokio`/`tokio-tungstenite`/`tungstenite`/JSON-RPC HTTP 客户端等。**批准范围固定（无待评审项）**：① 十进制方案 A 自研（`richer-core::decimal` `DecimalSpec{20|60}`，禁 `bigdecimal`/`num-bigint`）；② U256/I256 自研纯 Rust（禁 `ruint`/`alloy-primitives`）；③ 仅生产 adapter/support 层精确锁定版本引入 `tokio` + `tokio-tungstenite` + `reqwest`（或 `hyper`）+ `alloy`（签名/RPC/ABI，**仅 live adapter**）+ `scrypt`/`aes`/`cbc`/`zeroize`/`base64`/`hex`；`axum`/`tower-http` 仅 M6 `richer-web` 生产 adapter（不属本 crate）；纯逻辑 crate（`richer-core/config/fa/strategy/analysis`）不得依赖异步/网络/EVM/加密 crate；collector/backtest/engine 业务逻辑保持 trait 注入、零网络零 DB 单测；④ 新依赖须在切片报告列出精确版本/许可证/传递依赖并交 QA 审阅，不重复引入两套十进制/ABI/crypto 实现。真实 adapter 切片前纯逻辑/规格/fixture 可零新依赖推进。`richer-collector` 现有依赖仅 `richer-core/serde/serde_json`（无停用服务 crate，隔离 OK）。
- **WebSocket 实现**：`WsTransport` trait 封装 connect/send/ping/close 与消息流；Timer/Clock 注入使 heartbeat/subAck/reconnect 可确定性单测。事件表见 §2.4.2。**订阅 `eth_subscribe('logs', params)` 的 ack/notify 映射与 `_subById` 反向表必须保留**。
- **JSON 帧**：保留 `serde_json::Value`/手写解析的容错顺序（id→通知→error→unknown）；RPC `id` 数字；通知 `subscription` 可为字符串或数字；`JSON.stringify(error).slice(0,300)` 文案需按 JS 序列化规则（可借用 `richer-core::jsnum`/JSON 顺序）或 fixture 锁典型形状。
- **回调与异步**：watcher 的 `onPrice` 建议 `trait PriceSink { fn on_price(&self, evt: PriceEvent); }` 或 mpsc channel；**默认逐位复刻 JS 的「不 await + 可乱序」语义**（EOQ-5 accepted-replicate；冷 quote 竞态两次 onPrice/两次 quote rate 解析）。改为 per-pair 串行队列/等待回调属可观察行为变化，必须先登记新 DIV + Lead 签字，不得私改。

### 8.2 引擎边界（M5）

- `richer-engine` 持有：watcher 生命周期、`managed_tokens: HashSet<Address>`、`trailing_states: HashMap<Address, TrailingState>`、`watch_info`、`alerted`、`watch_pending`、`retry_interval`、7 个卖路径抑制点、硬出口 strategy 构造、metadata 组装、`_liveGraduatedInfo`、restore/graduation hooks、manual sell、PCS trader lazy init、`_notify_live_alert`。
- `richer-engine::traders`（traders-live.md §3–§4.6；abstract §15.1 冻结授权）持有 `PancakeSwapV2Trader`（`_resolveRoute`、`buildSellPath`、`amountOutMin`、`shareSignerFrom` 等 M5 spec）；引擎 live/恢复/手工支撑在 `richer-engine::{abstract,support}`（同 abstract §15.1；禁止重复定义）；本 spec 只锁交界：`sellToken(addr, amount, options)` 接收 `{slippage(小数), quoteAddress, quoteToken}`、异常转 `{success:false}`、非重试、余额差分、gas/nonce 安全。
- 事件/去重顺序：显式定义 `externalTrailingExit` 卖单与 `processSignal`/`_executeSell`/`_liveRecordTrade`/`PortfolioManager` 的交互（M5 既有栈）。

### 8.3 依赖边

`richer-core ← richer-collector`（decimal/jsnum/logger/time traits）；`richer-collector` 不依赖 `richer-fa/engine/analysis`。**完整依赖方向以 abstract §15.1 冻结边为准**：`richer-backtest → richer-engine → {richer-core, richer-config, richer-supabase, richer-strategy, richer-fa, richer-analysis, richer-collector}`；`richer-engine` 依赖 `richer-collector`（watcher + trailing-exit）且**禁止依赖 `richer-backtest`**。`richer-core::decimal` 为唯一十进制实现权威（`DecimalSpec{precision:20|60}` 两实例，方案 A 自研、供 collector/engine 共用，见 §8.4）。

### 8.4 Decimal 实现硬约束与 O-15 CLOSED 核对（Lead 裁定；EOQ-1 不作为可选项）

> **状态：blocking design constraint（Lead 2026-12-24 裁定，accepted-lead）。原 r1 的 `rust_decimal + DIV` 妥协措辞已删除；不得以 f64 / `rust_decimal` 截断 56–60 位 decimal.js 结果。**

1. **硬要求**：
   - 必须精确复刻 §2.2.5 的 decimal.js 语义，两个配置实例：`DecimalSpec { precision: 20, rounding: ROUND_HALF_UP, to_exp_neg: -7, to_exp_pos: 21 }`（`external-trailing-exit`、M5 引擎默认 `Decimal`）与 `DecimalSpec { precision: 60, rounding: ROUND_HALF_UP, to_exp_neg: -7, to_exp_pos: 21 }`（`swap-decoder`/`pool-discovery`/watcher）；**同一个 precision-parameterized 实现承载两者**（不得两套库/两套语义；禁止用 f64 或 `rust_decimal` 截断 56–60 位字符串——`rust_decimal` 96-bit ~28–29 位有效数字，无法解析 60 位串）。
   - 构造器保留全部输入数字不截断（含跨精度 `new D20(D60)`）；number 输入经 `richer-core::jsnum::number_to_string`；每步算术按实例 precision + ROUND_HALF_UP 舍入且运算顺序不合并；比较用全位数（number 阈值经 shortest string）；`toString` 去尾零 + 科学计数阈值 -7/21 + 保留全部位数；`toNumber` 正确舍入；`toFixed` ROUND_HALF_UP；非法构造抛 `[DecimalError] Invalid argument: <input>`；NaN/Infinity 构造成功且 `isFinite=false`。
   - 所需运算集合（§2.2.5 实证）：构造（string/number/Decimal/NaN/Infinity，跨精度）、`plus/minus/times/div/pow`、`gte/gt/lte/lt/eq`（含 number 阈值）、`isZero/isFinite`、`toString/toFixed/toNumber`；模块常量 `pow10(10^n)` 与 `Q192=2^192`。覆盖 §2.2.5 全部 tie/边界测试。
2. **落点与实现方案（固定方案 A；O-15 CLOSED 唯一批准）**：
   - **方案 A（唯一批准方案）**：在 `richer-core::decimal` 内自研/封装任意精度十进制（符号 + 尾数 + scale + 20/60 位有效数字 ROUND_HALF_UP 舍入 + decimal.js 规范化 `toString`/`toNumber` 正确舍入），**不新增第三方 crate**（天然满足离线/许可证/体积约束）。**中间精度要求（QA R4）**：60 位有效数字尾数本身可存 U256（约 78 位十进制），但 `times/pow(2)/div` 的中间乘积/被除数可达 **~2×precision（~120 位十进制 / ~400 bit）**，U256 会溢出；方案 A 必须采用 **≥2×precision 的中间量**（如 decimal.js 风格十进制数字数组、U512/动态大整数或长除法实现），或每步按 decimal.js 算法截断/舍入前保持全量中间数字。**`toNumber` 直接复用 `richer-core::jsnum` 的 decimal→f64 正确舍入**（避免另写一套易错舍入）；`pow` 仅需整数指数（含负整数）与整数幂；不得实现小数/分数次幂。
   - `richer-core::decimal` 现有 `parse_decimal/decimal_to_f64`（rust_decimal 包装）保留兼容或迁移；新 Decimal 类型为 `richer-collector` 与 `richer-engine` 的**唯一**来源；`core-pure-modules.md` L80/L1069 已同步为「统一 `richer-core::decimal` 的 precision-parameterized 实现（`DecimalSpec{20|60}`；方案 A 自研，见 external §8.4 / O-15）」。
3. **依赖批准范围与 O-15 CLOSED 核对（Lead 2026-12-24 裁定；无待评审项）**：
   - **已批准选型**：① 十进制=**方案 A**（`richer-core::decimal` 自研任意精度 `DecimalSpec{20|60}`，中间精度 ≥2×，`toNumber` 复用 `richer-core::jsnum` 正确舍入；**禁止引入 bigdecimal/num-bigint 等第三方十进制库**；`rust_decimal` 仅保留既有兼容路径，不得用于 20/60 位新链路）；② U256/I256 **自研纯 Rust**（禁止 ruint/alloy-primitives）；③ 仅 `richer-collector` 网络 adapter 模块与 `richer-engine::abstract::live::adapters` / `richer-engine::support` 允许精确锁定版本引入 `tokio` + `tokio-tungstenite` + `reqwest`（或 `hyper`）+ `alloy`（签名/RPC/ABI，**仅 live adapter**）+ `scrypt`/`aes`/`cbc`/`zeroize`/`base64`/`hex`；**`axum`/`tower-http` 仅 M6 `richer-web` 生产 adapter（见 web-server-core.md），不属本 crate**；纯逻辑 crate（`richer-core/config/fa/strategy/analysis`）不得依赖异步/网络/EVM/加密 crate；业务逻辑/测试保持 trait 注入、零网络零 DB、离线可测；④ 新依赖须在切片报告列出精确版本/许可证/传递依赖并交 QA 审阅（O-15 后无前置评审签字门），不重复引入两套十进制/ABI/crypto 实现。真实 adapter 切片前纯逻辑/规格/fixture 可零新依赖推进。
4. **必测（`richer-core::decimal` + collector fixture）**：
   - tie：`{peak:'0.33333333333333333333'}+'0.25'` → 原始 `24.999999999999999999`、`gte(25)=false`、`toNumber()=25`；`new D('24.999999999999999999').gte(25)===false`；
   - 56–60 位字符串全程不丢位（`spotFromReserves(1000000000000000001n, 3000000000000000001n)` = 56 位串；`1e-400` 往返）；
   - 20/60 每步舍入与顺序（`minus→div→times` 不可合并；`new D(10).pow(-12)='1e-12'`、**`new D60(2).pow(192)` 58 位精确 vs `new D20(2).pow(192)` 仅 20 位**、48 位 `sqrtPriceX96` 的 `new D60(...).pow(2)` 按 60 位舍入；负整数指数；无小数次幂）；
   - 构造器不截断/`D20(D60)`/number 输入 `0.1`、`25.1`、`1e-7`、`1e21`；跨精度 `eq`；
   - `toString` 边界 `1e-7/1e-6/1e+21/1e+20`、52 位/61 位长串→科学计数保留全位、`-0`/尾零；`toNumber` 正确舍入（`33.333333333333333333→33.333333333333336`、`24.999999999999999999→25`、`1e-400→0`）；`toFixed` tie `1.005→'1.01'`；
   - 非法构造文案逐字（`''/null/undefined/true/{}/'abc'`）；`'NaN'/'Infinity'` 构造成功+`isFinite=false`；与随机 JS oracle fuzz 对拍（§4 fuzz 点 1）。
   - 若方案 A 任一项未满足上述且无法修正，只能上报 Lead 重新裁定（不得静默降级）。

---

## 9. OPEN-QUESTION 与处置状态（Lead 裁定；QA B5 状态表）

**总规则（Lead 2026-12-24）**：JS quirk **默认逐位复刻**（`accepted-replicate`）；不得私修；任何偏离 JS 的业务/可观察行为必须先登记 `docs/rust-migration/divergence.json` 的 DIV 并获得 Lead 批准（本 spec 不改 divergence.json）。当前已登记（均 accepted-lead）：`DIV-M4-001`（EOQ-2，init 失败 fail-closed，commit `6bf3ab66`）、`DIV-M4-002`（EOQ-3，恢复 DB 补全，commit `6bf3ab66`）、**`DIV-M4-003`（EOQ-10，Rust Clock 注入/API 形状，commit `c560e62e`，2026-12-24 EOQ-10）**。

| 编号 | 问题（事实/边界） | 影响面 | 处置状态 | 结论/实现口径 |
|---|---|---|---|---|
| EOQ-1 | Decimal 双精度（20/60）与 decimal.js 精确语义（构造不截断、每步 ROUND_HALF_UP、全位比较、toExpNeg/Pos -7/21、toNumber 正确舍入、number→Decimal 经 Number::toString、非法构造文案） | 对拍逐位；价格/状态元数据；Rust 实现架构 | **accepted-lead（B1 硬约束，无妥协/无 DIV）** | 统一 `richer-core::decimal` precision-parameterized `DecimalSpec{20|60}` 实现（**O-15 CLOSED 固定方案 A 自研**）；禁 f64/rust_decimal 截断；不得以任何 DIV 妥协降精度；依赖范围按 O-15 CLOSED（§8.4；禁 bigdecimal/num-bigint/ruint/alloy-primitives；仅 adapter 依赖） |
| EOQ-2 | 初始化失败两态：JS watcher=null 无 managed 抑制→旧内盘卖腿仍可 PCS 自动卖；per-token arm 失败保留 managed；`drawdownSellPct` 非法硬 throw | 实盘事故恢复/安全契约 | **accepted-lead-with-DIV-M4-001**（`divergence.json` commit `6bf3ab66`） | Rust 安全契约 fail-closed：init 失败保留接管态（managed 抑制）+告警+15s 周期重试，不回落旧内盘卖腿盲卖；数据/文案差异按 DIV；详见 §2.7.1.1、§4.21 |
| EOQ-3 | 恢复 arm 不传 `dexPool`；FA `graduated=true` 短路不取 DB；DB 仅读 `payload.quoteToken` 忽略 flap `dexPool`/four.meme `quote`；风险 (a)(b)(c)（含选错池） | 重启后毕业持仓接管与 PCS 二跳 | **accepted-lead-with-DIV-M4-002**（`divergence.json` commit `6bf3ab66`） | Rust 恢复优先从 DB payload 补全 grad info/quote/pool（flap graduation `dexPool`+`quoteToken`、`token_quote_set.quoteToken`、four.meme `quote`），数据不可用按 JS 原路径；`_arm` 透传 `dexPool`；详见 §2.7.3、§4.22 |
| EOQ-4 | `_getQuoteRate` 失败被外层 catch 记 `decodeErrors++` 丢弃该次价格，cursor 已推进、不重试、`lastEmitTx` 未写 | 统计口径/信号完整性 | **accepted-replicate** | 保持 JS 行为；Rust 内部分类可细但外部行为/计数一致 |
| EOQ-5 | 非 WBNB 冷缓存首笔 `_getQuoteRate` await 期间，同 tx Sync+Swap 均越过 dedupe → quote rate 调 2 次、`onPrice` 发两次（**默认解析序 #1 先 → sync 后 swap；反向解析序 → swap 先 sync 后**，同 txHash） | 外盘价格顺序/回调去重 | **accepted-replicate**（Lead 默认逐位复刻；QA 探针已证） | Rust 保持异步/非 await/乱序语义；per-pair 串行队列或预写 `lastEmitTx` 必需**新 DIV + Lead 签字**，不得私改；fixture §7.2 deferred 用两个 case 锁「#1 先→sync 后 swap」与「#2 先→swap 后 sync」 |
| EOQ-6 | 锚点游标 `{blockNumber: anchorBlock, logIndex: -1}` 接受 anchor 同块任意 logIndex≥0 日志（可能被 anchor blockTag 状态包含→重复回放/首峰较早价） | 稳定首笔峰值 | **accepted-replicate** | 保持 JS 游标与同块接受行为；fixture 锁 `block 100/logIndex 0` 发价且 `staleLogs=0` |
| EOQ-7 | `triggeredAt` 残留（创新高不清、回落未达线不清）；重试评估 `lastPriceBnb>=peak` 会把 r.state drawdown 归零但不回写 map | 观测/metadata（不参与判定） | **accepted-replicate** | 保持残留与不回写语义；fixture 锁 state 额外键/triggeredAt |
| EOQ-8 | `stop()` 不清 `_externalWatchPending`；在途 `_arm/watch` stop/手动清仓后仍可能写回 state/alert 重弹 | 停止/并发收尾 | **accepted-replicate**（默认；修需 DIV+Lead） | 逐字复刻 JS 停止/在途语义（含 pending 不清）；若加代际守卫须先登记 DIV 并补 fixture |
| EOQ-9 | `addSubscription` 多 waiter 单超时清 `requested=false`；`removeSubscription` 不删在途 `_pending`；`subscribed` 先 resolve 后 emit；**断线态 waiter 不被 stop/reconnect 拒绝→`subscribe_ack_timeout`** | 重订阅/时序 | **accepted-replicate**（默认；修需 DIV+Lead） | 逐位复刻全部 quirk；fixture 锁多 waiter 超时与断线 waiter 用例（§2.4.5/§7.4） |
| EOQ-10 | `DEFAULTS` 未 freeze；`quoteRateMinWbnb='0.01'`/WBNB 18 位硬编码不可覆盖；`QUOTE_DECIMALS` 模块级缓存不清理；`discoverMainPool.nowSec=Date.now()` 不可注入 | 测试隔离/纯函数化 | **accepted-replicate（行为） + DIV-M4-003 已登记 accepted-lead**（commit `c560e62e`，2026-12-24 EOQ-10） | 业务行为默认逐位复刻，默认值保持 0.01/18/3600/5000/100 不改变默认输出；Rust 按已登记 DIV-M4-003 提供显式 `PoolDiscoveryConfig`/缓存上下文/`now_sec`（Clock）参数（仅测试/确定性用途，行为与 JS 相同）；JS fixture 用 fake clock + 模块重载隔离 `QUOTE_DECIMALS`，Rust 单测按注入参数断言同输出 |
| EOQ-11 | V3-only 探测**首个** `liquidity>0` 即抛（factory→quote→fee 顺序），非最深池；`liquidity()` 异常吞掉；`getPool` 异常冒泡；dexPool 不含 token 静默回落/QUOTE_MISMATCH 重抛 | 错误码/告警 | **accepted-replicate** | 保持（告警不盲卖）；fixture 锁首个流动性池与错误码 |
| EOQ-12 | 配置边界：`enabled` 只认 `===false`（`0`/`'false'` 启用）；`drawdownSellPct` 非法硬 throw；`retryIntervalMs` 非法静默 15000；Ttl/Timeout 无校验；实验级浅覆盖整体替换 | 配置/可运维性 | **accepted-replicate**（默认；加校验需用户确认+DIV） | 保持 JS 配置语义；DIV-M4-001 仅改 init 失败处置（不改 `drawdownSellPct` 硬 throw 与其余边界） |
| EOQ-13 | 链地址漂移测试缺失（`test/test-swap-feed-chain-config.js` 不存在），`SOURCES` 无用者 | 常量漂移 | **accepted-replicate + 补漂移锁（§7.4）** | `external-market-chain-config.json` 录制时读 `PancakeSwapV2Trader.js` 抽取常量；**`QUOTE_CANDIDATES` 含 WBNB 共 10 项 vs `SOURCES.V2_QUOTE_CANDIDATES` 9 项（不含 WBNB）须按 R6 口径比较**：`QUOTE_CANDIDATES[0].toLowerCase()===WBNB_LC` 且 `QUOTE_CANDIDATES.slice(1)` 与 `SOURCES.V2_QUOTE_CANDIDATES` 逐项相等（或小写集合相等且 SOURCES 不含 WBNB）；V2 router/factory/WBNB 比 trader 源码；`PANCAKE_V3_*`/`UNIVERSAL_ROUTER` 当前仅锁 `chain-configs` 常量（出处注释 PancakeSwapV3Trader/UniversalRouterTrader，未纳入 V2 trader 源 drift 锁，另列说明）；fixture 存 `traderSourceSha256`+期望值；Rust 单测断言同值 |
| EOQ-14 | 触发价 `Number(priceBnbStr)*bnbUsd` 可能下溢为 0→无 USD 锚跳过；buyPrice 取序 `token.buyPrice || holding.averagePurchasePrice` 与一般卖相反；FA 异常静默吞 | 触发/观测字段 | **accepted-replicate** | 保持（外盘价仅触发与 metadata；profitPercent 不参与判定） |
| EOQ-15 | 峰值仅 `_externalTrailingStates` 内存态无持久化；重启从新笔外盘价起算 | 重启后回撤基准 | **accepted-replicate** | 保持内存态；不做 DB 持久化（T322 遗留明确） |

### 9.1 DIV 登记状态（三个均已登记 accepted-lead；本文件不修改 `divergence.json`）

| DIV | 状态 | 对应 | 摘要 |
|---|---|---|---|
| `DIV-M4-001` | **已登记**（`divergence.json`，commit `6bf3ab66`；accepted-lead 2026-12-24 EOQ-2） | EOQ-2 / §2.7.1.1 | JS watcher 构造失败时 watcher=null、无 managed 抑制，旧内盘卖腿仍可走毕业 PCS 自动卖；Rust 安全契约 fail-closed：保留接管/告警/周期重试，不回落旧内盘卖腿盲卖 |
| `DIV-M4-002` | **已登记**（`divergence.json`，commit `6bf3ab66`；accepted-lead 2026-12-24 EOQ-3 safety fix） | EOQ-3 / §2.7.3 | JS 恢复只传 quoteToken/platform 不传 dexPool，FA `st.graduated` 短路不查 DB quoteToken；Rust 恢复优先从 DB payload（graduation `dexPool`/`quoteToken`/`quote`、`token_quote_set.quoteToken`）补全 grad info/quote/pool；数据不可用按 JS 原路径 |
| `DIV-M4-003` | **已登记**（`divergence.json`，commit `c560e62e`；accepted-lead 2026-12-24 EOQ-10；module `richer-collector/external-market API`） | EOQ-10 / §6.6 / §7.2 | JS `discoverMainPool` 等内部使用 `Date.now` 不可注入；Rust 增加 Clock 注入参数/API 形状（显式 `PoolDiscoveryConfig`/缓存上下文/`now_sec`），**行为与 JS 相同**，仅测试/确定性用途，不改变生产语义与默认值（0.01/18/3600/5000/100）；fixture 用 fake clock + 模块重载隔离记录 JS 行为，Rust 单测按注入参数断言同输出 |

> 其余 12 条 EOQ 的行为口径均为 `accepted-replicate`（EOQ-1 为 accepted-lead 硬约束；EOQ-2/3/10 为 accepted-lead-with-DIV-M4-001/002/003）；**无待登记/待 Lead 未决项**（DIV-M4-003 已随 commit `c560e62e` 入库 accepted-lead）。若实现中发现新 JS quirk，先登记新 EOQ/DIV 再动代码。

---

## 10. 验收清单

### 10.1 Rust 单测建议名（`richer-core` decimal + `richer-collector` + M5）

- **`richer-core::decimal`（M4 前置阻塞项，§8.4）**：`decimal_ctor_preserves_all_digits`（含 `D20(D60)`、29 位串、52/61 位字符串）、`decimal_number_input_via_js_number_to_string`（`0.1`/`25.1`/`1e-7`/`1e21`）、`decimal_rounding_half_up_20_60_per_step`（`minus→div→times` 顺序不可合并）、`decimal_tie_249999999999999999`（raw/gte false/toNumber 25）、`decimal_to_string_exp_boundaries`（1e-7/1e-6/1e21/1e20/1e-400/长串科学计数）、`decimal_to_number_correct_rounding`、`decimal_to_fixed_half_up`、`decimal_pow_integer_and_60bit_sqrt`、`decimal_compare_full_digits_and_number_threshold`、`decimal_invalid_ctor_errors`、`decimal_nan_infinity_isfinite_false`、`decimal_fixture_parity`
- `chain_configs`：`chain_configs_addresses_and_topics`、`chain_configs_topics_for_version_and_classify`、`chain_configs_resolve_ankr_urls`、`chain_configs_trader_drift_lock`（EOQ-13 fixture；R6：trader `QUOTE_CANDIDATES` 10 项首项 WBNB，`.slice(1)` 与 `SOURCES.V2_QUOTE_CANDIDATES` 9 项逐项/集合相等）、`chain_configs_fixture_parity`
- `swap_decoder`：`swap_decoder_data_words_and_topic_address`、`swap_decoder_v2_sync_swap`、`swap_decoder_v3_swap`、`swap_decoder_spot_reserves_and_sqrtprice`、`swap_decoder_swap_orientation_and_errors`、`swap_decoder_parse_block_log_index_bounds`、`swap_decoder_format_numeric`、`swap_decoder_no_io_no_clock`（fixture/源码锁）、`swap_decoder_fixture_parity`
- `pool_discovery`：`pool_discovery_readers_and_decimal_cache`（含 0/36/37/255；-1/小数/非数 Rust 直测校验）、`pool_discovery_blocktag_plumbing`（Latest vs Number(0)）、`pool_discovery_quote_rate_priority_and_dust`、`pool_discovery_enumerate_candidates_order`、`pool_discovery_gates_and_reasons`（经 `discover_main_pool` 行为）、`pool_discovery_covered_stale_exempt`、`pool_discovery_main_pool_sort_chosen_uncovered`、`pool_discovery_native_rate`、`pool_discovery_clock_and_cache_isolation`、`pool_discovery_fixture_parity`
- `ankr_ws_client`：`ankr_ws_defaults_and_ctor`、`ankr_ws_request_channel`、`ankr_ws_subscribe_ack_error_timeout`、`ankr_ws_disconnected_waiter_timeout_quirk`、`ankr_ws_resubscribe_on_reconnect`、`ankr_ws_heartbeat_and_backoff`、`ankr_ws_frame_dispatch`、`ankr_ws_force_reconnect_and_stop`、`ankr_ws_fixture_parity`
- `external_market_watcher`：`emw_watch_subscription_params_only_pair`、`emw_watch_no_pair_guard`、`emw_discovery_priority_and_errors`、`emw_watch_rollback_on_subscribe_failure`（含 `err.code` 保留 `NETWORK_ERROR` vs 无 code `SUBSCRIBE_FAILED`）、`emw_anchor_and_reanchor_cursor`（含同块日志接受）、`emw_notification_foreign_stale_unknown`、`emw_sync_swap_price_and_same_tx_dedupe`、`emw_cold_quote_same_tx_race_two_onprice`（EOQ-5 fixture：2 次 quoteRate/2 次 onPrice）、`emw_quote_rate_cache_and_wbnb_one`、`emw_unwatch_stop_stats`、`emw_fixture_parity`
- `external_trailing_exit`：`ete_truth_table`、`ete_exact_threshold_decimal`、`ete_tie_raw_249999_should_sell_false_num_25`、`ete_peak_zero_nan_infinity_invalid`、`ete_peak_monotonic_and_stale_triggered_at`、`ete_validation_errors`、`ete_precision_20_vs_60_boundary`（含科学计数/长串 `$jsDecimal`）、`ete_fixture_parity`
- M5 引擎接线建议（`richer-engine`）：`em_wiring_init_config_and_drawdown_throw`、`em_wiring_init_failure_failclosed_div_001`（managed 抑制/告警一次/15s 重试/恢复成功；**降级态下恢复/毕业钩子不被 `if(watcher)` 跳过**）、`em_wiring_arm_failure_keeps_managed_alert_once`、`em_wiring_restore_db_completion_div_002`（flap dexPool+quoteToken/quote_set/four.meme quote/FA null→DB）、`em_wiring_general_live_graduated_info_fa_true_db_empty`（**R5**：FA true/quote null + DB 空无 gradRow → graduated=true，PCS 单跳）、`em_wiring_restore_fallback_js`（DB 不可用回退 JS 原路径）、`em_wiring_pcs_quote_from_grad_info_not_trailing_state`（B4）、`em_wiring_graduation_flap_fourmeme_info`、`em_wiring_suppression_seven_points`、`em_wiring_trigger_strategy_metadata_and_failure_retry`、`em_wiring_manual_sell_and_full_close_disarm`、`em_wiring_stop_cleanup`

### 10.2 验收执行

1. **O-15 CLOSED 裁定核对（先行实现口径；无待评审签字）**：按 §8.4 item3 执行——十进制方案 A 自研 `DecimalSpec{20|60}`（禁 bigdecimal/num-bigint）、U256/I256 自研（禁 ruint/alloy-primitives）；仅网络/链上/加密 adapter/support 层可引入 §8.4 列表依赖并精确锁版本（`alloy` 仅 live adapter；`axum`/`tower-http` 仅 M6 web）；新依赖在切片报告列精确版本/许可证/传递依赖并交 QA 审阅；业务逻辑 trait 注入零网络零 DB。
2. M4 交付跑：上述 `richer-core::decimal` + `richer-collector` 单测 + 全部 collector fixture 对拍（`node scripts/rust-parity/compare.cjs`；新 fixtures 用 §7 recorder 录制 JS oracle，录前断言目标 JS 在基线 commit 零差异；`--check` 确定性重放）。
3. JS 回归锚：`node test/_test_external_market_watcher.cjs`（8/8 rc=0）、`node test/_test_external_trailing_exit.cjs`（8/8 rc=0）必须保持；`_test_pancake_v2_route`（11/11）、`_test_pancake_v2_sell_quote_units`（8/8）由 M5 保持绿；基线红的两份引擎测试按 §1.2 记录，不得引入新红。
4. **零网络/存储边界**：M4 所有单测与 fixture 回放（含静态形状锚 sample）严禁触网触库；真实 ANKR/BSC 抓帧为离线一次性/手工（Merge 前/人工），脱敏后的真实长序列按 §7.3 放 182 并登记 `large-manifest.json` 的 sha256，小合成帧/形状锚进 git；不在本地跑重查询。
5. 版本/SHA 闸门：录制 fixture 与对拍时打印并断言 JS commit（`093732b3`/零差异 HEAD）、`specSha256`、sources sha256、Rust crate 版本；结果零效应时先怀疑构建版本。
6. 源码锁等价断言（M5）：Rust 引擎若保留 `_test_external_trailing_exit` 的源码锁语义，应改为行为测试/fixture 断言（§2.7 全部契约）；JS 侧现有源码锁继续作为 JS 回归保留。
7. **codec 扩展**：`$jsDecimal` 协议写入 `core-fixture-codec.cjs`（encode/optional helper、decode、validateEncoded）并与 M4-T5 一同评审；`$jsBigInt` 现有支持保持。
8. 验收 checklist（逐条）：
   - [ ] O-15 CLOSED 裁定核对：Decimal 方案 A 自研（禁 bigdecimal/num-bigint）满足 §2.2.5 全语义与 tie/边界测试（含 `24.999999999999999999`/shouldSell false/drawdownPct 25；**D60/D20 pow(192) 区分、负整数指数、方案 A 中间量 ≥2×precision ~120 位、toNumber 复用 jsnum 正确舍入**）；U256/I256 自研（禁 ruint/alloy-primitives）
   - [ ] watcher 只订阅 `pool:<pair>` logs（params 仅 address=active pair + `topics:[ [V2_SWAP, V2_SYNC] ]`），绝不出现 factory/router/全局地址
   - [ ] 池发现四优先级、错误码（NO_PAIR/PAIR_MISMATCH/QUOTE_MISMATCH/V3_UNSUPPORTED/NO_V2_POOL/SUBSCRIBE_FAILED；保留 err.code 如 NETWORK_ERROR）与文案一致
   - [ ] 锚点/重锚/游标/同块接受/冷 quote 竞态（2 次 quoteRate、2 次 onPrice；**default #1 先→sync 后 swap / 反向 #2 先→swap 后 sync 两 case**）/foreign/stale/quote rate WBNB=1 逐位对拍
   - [ ] 价格事件字段齐全、地址小写、Decimal 60 位与科学计数一致、不写 DB/FA
   - [ ] trailing-exit 真值表/恰线/tie/`'0'`/`'NaN'`/`'Infinity'`/非法峰/错误/精度边界（20 vs 60 硬约束）逐位对拍
   - [ ] 引擎：init 条件/配置校验/`drawdownSellPct` 非法 throw/15s interval/**init 失败 DIV-M4-001 fail-closed 保留接管+告警+重试（降级态恢复/毕业钩子不被 `if(watcher)` 跳过；重建成功置 enabled=true/watcher 解除 degraded）**/arm 失败保留+告警去重/**restore DIV-M4-002 DB payload 补全+数据不可用回退 JS（FA true+DB 无 gradRow 保持 graduated=true）**/**PCS quoteAddress 取 gradInfo.quoteToken 非 trailing state**/毕业浮挂载/7 抑制点/触发卖单 metadata/失败重试/手动卖/stop 清理
   - [ ] BacktestEngine 零接线；M5 触发只读 FA buildFactorMap、不写/不新增因子键
   - [ ] 15 条 EOQ 均有处置状态（§9）且偏离项有 DIV 登记；**DIV-M4-001/002/003 均已登记 accepted-lead（003 随 `c560e62e` / EOQ-10）**，无待登记/待 Lead 项
   - [ ] fixture schema/`$jsDecimal`/fake clock/timer/**fake WS resolved-path cache 注入（`require.resolve('ws')` + 清 `ankr-ws-client` 缓存）**/**ethers provider 适配层 `{getBlockNumber, call(tx)}`（tx 形状 `{to,data}`/`{blockTag,to,data}`）**/deferred 竞态/私有函数处理/大 fixture 登记/静态形状锚/模块重载隔离（独立子进程或 fresh require）全部按 §7 可实施
   - [ ] EOQ-13 漂移锁按 **R6 口径**：trader `QUOTE_CANDIDATES[0]==WBNB_LC` 且 `.slice(1)` 与 `SOURCES.V2_QUOTE_CANDIDATES`（9 项）逐项相等/集合相等；createProvider 断言 `_timeoutMs===8000`+`_getConnection().timeout===8000`+不触发网络

---

## 11. 附录：关键源码行号索引（HEAD `6c6d6700`；QA 核对 HEAD `6adcc285` 0 字节差异）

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
| 引擎 `_executeSellLive` 毕业路由/options | 定义 `L4990-5160`（可执行路由/options 段 `L5045-5074`；PCS options `L5063-5066`）；`_executeSell` 定义 `L4547`，全清 `L4600/L4622-4648` |
| 引擎 `_executeManualSell` | 定义 `L5452-5544`（PCS 路由 `L5497-5510`） |
| 引擎 `_notifyLiveAlert` | `L1551-1561` |
| `config/default.json` externalMarket | `L160-166`（fourmemeWs）、`L314-320`（flapWs） |
| `wss-event-writer.js` | payload `L18`/`L81`（`payload: info` 原样落库） |
| `FourMemeFactorAggregator.js` quoteToken/noteGraduation | `L2532-2533`（tick `quote_token` write-once）、`L5172-5181`（`noteGraduation` 不写 quoteToken） |
| `PancakeSwapV2Trader` 常量/路由/卖出交界（M5） | `PancakeSwapV2Trader.js:L10-25`（地址/候选）、`L401-458`（`_resolveRoute`）、`L1075-1300`（`sellToken`） |

---

## 12. r2 修订闭合表（对 QA 报告 B1–B7 + 非阻断项 17 条）

| QA 项 | 闭合位置 |
|---|---|
| B1 Decimal 硬约束/精确语义/实现方案/依赖批准口径（O-15 CLOSED）/tie 例 | §0.3、§2.2.5（新）、§2.6、§4.13、§8.4（重写为 blocking + 方案 A 自研 + 测试集；r4 按 O-15 CLOSED 统一固定方案 A 与 QA 审阅口径）、§9 EOQ-1（accepted-lead，无妥协 DIV）；tie 复核：`24.999999999999999999`/shouldSell=false/drawdownPct=25（§2.6/§4.9/§8.4/§10.1） |
| B2 EOQ-2 Lead 裁定 DIV-M4-001 fail-closed | §2.7.1/§2.7.1.1（两态+第三态对照、Rust 契约、文案/告警/监控/重试、测试）、§4.21、§9（accepted-lead-with-DIV-M4-001）、§9.1（已登记 `6bf3ab66`） |
| B3 EOQ-3 Lead 裁定 DIV-M4-002 DB 补全 | §2.7.3（已核实 payload/FA 事实、风险 a/b/c、`resolve_graduated_info_for_restore` 与 `_liveGraduatedInfo` 补全+回退契约、arm 透传 dexPool、测试）、§4.22、§9（accepted-lead-with-DIV-M4-002）、§9.1 已登记 `6bf3ab66` |
| B4 quoteAddress 来源 | §2.7.8（PCS options 取 `gradInfo.quoteToken` L5063-5066；trailing state.quoteToken 仅 metadata；反例与测试 `em_wiring_pcs_quote_from_grad_info_not_trailing_state`）、§7.4、§10.1 |
| B5 EOQ 状态列 + EOQ-5 默认复刻 | §9（15 条状态列全部填写；EOQ-5/6 等 accepted-replicate；**EOQ-10 已 with-DIV-M4-003 accepted-lead（`c560e62e`）**）、§2.5.3（冷 quote 竞态实证：2 次 quoteRate/2 次 onPrice；串行需新 DIV）、§6.6/§8.1（删除无默认串行选项）、§9.1 DIV-M4-003 已登记说明 |
| B6 Fixture 可实施性 | §7.1（`$jsDecimal` 协议+codec 扩展、`$jsBigInt` 已支持更正、顶层 schema）、§7.2（fake clock/timers/fake WS/deferred 竞态/模块重载/私有函数 `Module._compile` 或行为录制/`readDecimals` ABI 不可达/方法级 RPC）、§7.3（真实帧脱敏静态 sample vs 182 大 fixture + large-manifest sha256、零网络）、§7.4（各 fixture 必含用例更新）、§6.6（`EvmRpc` blockTag Latest vs Number(0)、方法级二选一明确）；§10.2 同步 |
| B7 边界/错误码事实 | §4.6（`'0'`→分支 A 不 div(0)；`'NaN'/'Infinity'`→NaN 不卖；`'abc'`→DecimalError）、§2.6 同步；§2.5.3/§4.20（anchor/RPC 失败保留 `err.code` 如 NETWORK_ERROR；仅无 code 才 SUBSCRIBE_FAILED；首锚失败回滚）；§7.4 期望 code |
| 非阻断 #1 EOQ 引用错号 | §2.1（ECO-14→EOQ-13）、§2.4.5（EOQ-10→EOQ-9） |
| 非阻断 #2 反向池小数位 | §2.2.4 明确 dec18/18 与 dec6/18 两期望 |
| 非阻断 #3 swap-decoder 测试失实 | §2.2 明示无直接单测、`test/test-swap-decoder.js` 不存在、由 M4 fixture 锁纯函数/no IO/no clock |
| 非阻断 #4 DEFAULTS 未 freeze | §2.3.1 改「普通只读约定对象（未 Object.freeze）」 |
| 非阻断 #5 Promise.all 顺序 | §2.3.4 改「输入序（非完成序）」 |
| 非阻断 #6 nowMs 空值 | §2.6 改「仅 null/undefined→null；'' 原样保留」 |
| 非阻断 #7 NO_PAIR 守卫 | §2.5.3 补 `if (!pair || !quote) throw NO_PAIR` + fixture |
| 非阻断 #8 M5 只读 FA | §5 改为 M4 零耦合；M5 `_trigger` 只读 buildFactorMap、不写/不新增键 |
| 非阻断 #9 dataWords U256 | §8.1 改为每词恰 64 hex、U256+I256 足够、无「超 256 位任意大整」；U256 自研纯 Rust（O-15 CLOSED，禁 ruint/alloy-primitives） |
| 非阻断 #10 依赖不在 workspace | §8.1/§8.4 列 64 包现状与 O-15 CLOSED 批准依赖/自研口径（新依赖仅切片报告列版本/许可证/传递依赖交 QA 审阅） |
| 非阻断 #11 watcher ctor env quirk | §2.5.1 按四/五组合逐条写清（r3 E1 修正：provider+wsUrl 跳过 env；provider 无 wsUrl 需 env；仅 wsClient 无 provider 即使是 wsUrl+httpUrl 仍需 env） |
| 非阻断 #12 断线 waiter quirk | §2.4.6、§4.31、§7.4 ws-client fixture、§9 EOQ-9 |
| 非阻断 #13 ledger 归属 | 头部「对应台账」+ §0.1 第六条改为 core-pure-modules 表已列、待 PM 同步 ledger/test-matrix/active-surface |
| 非阻断 #14 引擎行号 | §2.7.8/§11 改可执行路由/options 段 `L5045-5074`（PCS options `L5063-5066`） |
| 非阻断 #15 trailing 测试标题数值 | §7.4 注明测试 L40 容差常数 8.333333333333332 vs 实测 8.333333333333334，以实测为准 |
| 非阻断 #16 科学计数法 | §2.2.5 第 4 条、§2.6、§4.13、§4.32、§7.4 科学边界用例 |
| 非阻断 #17 T322 可选 fixture | §7.4 改为仅纯函数/stub 单点换算；`_resolveRoute` 归 M5；不依赖网络/真实地址 |

---

## 13. r3 修订闭合表（QA r2 复验 R1–R6 + E1–E8）

| QA 项 | 闭合位置 |
|---|---|
| **R1** DIV-M4-003 登记状态 | 头部修订记录（r3：DIV-M4-003 已登记 accepted-lead，commit `c560e62e`）、§9 总规则/EOQ-10 行/§9.1 表/尾注、§10.2 checklist、§12 B5 行、§7.2 调用参数录制：全部改为「**已登记 accepted-lead（`c560e62e`，2026-12-24 EOQ-10）**」，删除「待登记/未在 divergence.json/待 Lead 决定」措辞；口径：业务行为默认逐位复刻 + Rust 按 DIV-M4-003 提供显式 `PoolDiscoveryConfig`/缓存上下文/`now_sec`（Clock）参数，默认值 0.01/18/3600/5000/100 与 JS 相同，不改默认输出 |
| **R2** fake WS 注入配方 | §7.2「fake WebSocket 注入（QA R2 修正）」：改为 `require.resolve('ws')` 绝对路径键替换 `require.cache`（或拦截 `Module._load`）+ 删除 `require.resolve('.../ankr-ws-client.js')` 模块缓存以重新捕获 `WebSocket`，case 结束恢复/再清；明确裸 `require.cache['ws']` 无效（实测 false/undefined）；pool-discovery 重载同样用 resolved 路径键 |
| **R3** JS oracle provider 适配层 | §6 第 1/3 条、§7.2 新增「JS oracle provider 适配层（QA R3）」：JS 侧必须提供 `{getBlockNumber(), call(tx)}`（tx 形状 `{to,data}` / `{blockTag:0|123,to,data}`）；`m4-external-market-harness.cjs` 按 `lc(tx.to)` 选 ABI（FACTORY_V2/FACTORY_V3/PAIR/POOL_V3/ERC20）→ `ethers.Interface.parseTransaction({data:tx.data})` 解码方法+args → 归一化 block（undefined→'latest'，number 保留 0/123）→ 查方法级响应表 → `encodeFunctionResult` 返回 hex / `$jsThrow` reject / 缺项 reject 描述性错误；Rust 对应 §6.6 方法级 `EvmRpc` trait+BlockTag；§7.4 pool-discovery/watcher 行同步 |
| **R4** Decimal 三处修正 | §2.2.5：`new D20(2).pow(192)`=20 位 `6.2771017353866807638e+57`（非精确）vs `new D60(2).pow(192)` 58 位精确；`new D60(sqrt48).pow(2)` 按 60 位舍入；pow 仅整数指数（含负整数），无小数/分数次幂；§2.2.3 改「负整数指数」；§8.4 方案 A 明确中间量需 ≥2×precision（~120 位/~400 bit，数字数组/U512/动态大整数/长除法），`toNumber` 复用 `richer-core::jsnum` 正确舍入；§8.4/§10.1/§7.4 测试补 D60/D20 pow 区分与 61 位笔误修正 |
| **R5** DIV-M4-002 FA true 保持 | §2.7.3 通用 `_liveGraduatedInfo` 分支显式写：FA `st.graduated=true` 恒保留 `graduated=true`（DB 成功但无 gradRow/空行也不得降 false；DB 查错仍 `{graduated:true,quoteToken:null,dexPool:null}`）；补测试 `em_wiring_general_live_graduated_info_fa_true_db_empty`（§2.7.3/§7.4/§10.1） |
| **R6** QUOTE_CANDIDATES 漂移锁 | §9 EOQ-13 行、§7.4 chain-config 行：trader `QUOTE_CANDIDATES` 10 项（首项 WBNB）vs `SOURCES.V2_QUOTE_CANDIDATES` 9 项（不含 WBNB）；断言 `QUOTE_CANDIDATES[0].toLowerCase()===WBNB_LC` 且 `QUOTE_CANDIDATES.slice(1)` 与 SOURCES 逐项相等（或小写集合相等且 SOURCES 不含 WBNB），不得直接 10 项全表逐项比较；V3/UniversalRouter 常量注明另列来源 |
| **E1** env 边界 | §2.5.1 按 5 组合逐条写清：both→跳过；provider+wsUrl/endpoint→跳过；provider 无 wsUrl→需 env；仅 wsClient（即使 wsUrl+httpUrl）→需 env；均无→需 env |
| **E2** 位数/样例笔误 | §2.2.5：拆分字符串样例（29 位）与跨实例 `D20(D60(...))`；`'1'+'0'*59+'1'` 明确为 **61 位**（指数 `e+60`）；§7.4/§10.1 同步 52/61 位 |
| **E3** createProvider 断言 | §7.4 pool-discovery 行：断言 `p._timeoutMs===8000` 与 `p._getConnection().timeout===8000`（自有键仅 `_timeoutMs`），构造不触发网络/chainId（staticNetwork 行为），`batchMaxCount:1` 用源码锁或构造参数 spy，不把 options 当可读属性；§10.2 checklist 同步 |
| **E4** getPair 错误码措辞 | §2.5.3 改「ethers 错误码原样保留（如 NETWORK_ERROR）；仅无 code 才引擎告警归 WATCH_FAILED」，与 L491/§4.20 统一 |
| **E5** DIV-M4-001 时机 | §2.7.1.1 表 A 与 §2.7.3：init 先于 `_initializeLiveTrader`/`_loadHoldingsLive`（持仓尚未加载）；降级态下恢复持仓钩子/毕业钩子**不得被 `if (this._externalMarketWatcher)` 跳过**，在恢复/毕业钩子处加入 managed；重建成功置 `_externalMarketWatcher`/`_externalMarketEnabled=true` 并解除 degraded；§7.4/§10.1/§10.2 同步 |
| **E6** 头部计数 | 头部 r2 记录改「非阻断 17 条」，与 §12 一致 |
| **E7** 竞态顺序措辞 | §2.5.3/§4.14/§7.2/§7.4/§9 EOQ-5：明确两个 case——默认解析序 #1 先→`[v2-sync, v2-swap]`；反向解析序 #2 先→`[v2-swap, v2-sync]`；不得写成恒 sync 先 |
| **E8** 模块重载与 watcher 引用 | §7.2 pool-discovery：用 resolved 路径键重载；watcher 模块加载时捕获 old refs，中途重载 pool-discovery 不更新已加载 watcher → 每类 fixture 独立子进程/全新 require 环境运行，或重载后重新 require watcher；禁止同进程混跑 |
| **r3 sha256** | 见交付报告（文件内不自引用） |

---

## 14. r4 修订记录（O-15 CLOSED 一致性 + QA M5 K8 联动；2026-12-24）

| 项 | 修订要点 | 落点 |
|---|---|---|
| **K8-1** 十进制方案固定 | 删除旧「备选第三方十进制库 / 二选一 / 实现计划先评审」措辞，固定 **O-15 CLOSED 方案 A 自研**（`richer-core::decimal` `DecimalSpec{20|60}`、中间量 ≥2×precision、`toNumber` 复用 `jsnum`；禁 bigdecimal/num-bigint，`rust_decimal` 仅兼容路径）；§8.4 item2 唯一方案、item4 A/B 残留清理；§2.2.5/§9 EOQ-1 同步 | §2.2.5/§8.4/§9 EOQ-1 |
| **K8-2** U256 自研 | §8.1 删除 `ruint`/`alloy-primitives` 候选，固定自研纯 Rust U256/I256（O-15 CLOSED；禁 ruint/alloy-primitives）；§8.1 依赖现状段改为批准范围 + 新依赖切片报告列版本/许可证/传递依赖交 QA 审阅（无「先行评审签字」） | §8.1/§8.4/§13 B1/非阻断 #9/#10 |
| **K8-3** 依赖清单措辞统一 | 统一 `alloy` 仅 live adapter（签名/RPC/ABI）、`axum`/`tower-http` 仅 M6 `richer-web`、`tokio`/`tokio-tungstenite`/`reqwest`(或 hyper)/`scrypt`/`aes`/`cbc`/`zeroize`/`base64`/`hex` 仅生产 adapter/support 层；纯逻辑 crate 禁异步/网络/EVM/加密；三档（本文件/traders-live/abstract r5）与 core 一致 | §8.1/§8.4 item3 |
| **K8-4** 验收/历史表清理 | §10.2 item1 改「O-15 CLOSED 裁定核对（无待评审签字）」；§10.2 checklist 改 O-15 CLOSED 核对（方案 A/自研 U256）；§13 B1/非阻断 #9/#10 同步更新，消除同文件旧双方案/依赖闸门矛盾 | §10.2/§13 |
| **K5/K8-5** fixture 路径对齐实录音 | §7.3/§7.4 全部路径统一为已录制实路径 `rust/fixtures/collector/external-market/**`（8 文件/450 cases，commit `8a6a7bf2`；含 `external-market-wiring.json` 88 cases、`samples/ankr-bsc-ws-shape-anchor.json`、`large-manifest.json`）；明确 collector schema（`schemaVersion:1 + cases/expected`）非 `m5-engine-case/v1`，M5 接线不重录、不建 `eng-external-*`；M5 自有 engine fixture 按 traders-live §8.4 录制 | 头部修订记录/§7.3/§7.4 |

---

## 15. r5 附录：外盘生产 adapter 落地现状（2026-12-25，分支 `feat/m4-prod-adapters` 已合入 `cac308afb`；QA M4 修复 r6 见文末 `fix/m4-prod-adapters-b1b5` @ `db78850f6`）

> 仅记当前落地状态/缺口/divergence 候选；不改本 spec 主体语义，不修改 `divergence.json`。

- **复用同一 WSS/HTTP 传输**：`rust/crates/richer-collector/src/external_market/prod.rs`
  - `AnkrWsSocketTransport` 实现 `ankr_ws_client::WsTransport`（create_socket/attach_handlers/ready_state/send/ping/close/terminate/remove_all_listeners），每个 socket id 持有 `ThreadedWsTransport`（与 collector core 共用 RFC6455 协议层/`openssl s_client` 安全 TLS 传输；key 不进 argv/日志）。
  - `AnkrWatcherClient` = 纯状态机 `AnkrWsClient` + `AnkrWsSocketTransport` + `SimpleTimer`（`ankr_ws_client::Timer`，deadline = 注入 `Clock.now_ms()+delay`，绝对时刻 pop_due）；`pump(now_ms)` 按序：drain transport 事件→`on_open`/`on_message`/`on_socket_error`/`on_socket_close`→drain `ClientEvent`（`Notification` 入队）→到期 timer actions（Ping/Heartbeat/Reconnect/RpcTimeout/SubAck）→再 drain；`ClientEvent::Notification(name, log)` 经 `WatcherClientHandle::pump(now)` 返回给 host 喂 `watcher.on_client_notification(name,&log)`（`feed_watcher_notifications` 便捷函数）。
  - `WatcherClientHandle`（`Rc<RefCell<AnkrWatcherClient>>` 克隆共享）实现 `WatcherWsClient`：`connect/stop/is_open/add_subscription/remove_subscription` 直连 `AnkrWsClient`；订阅 JSON 仍 `eth_subscribe` + pool 名 `pool:<pair>`，sub ack→sub_id 映射与 notification 分派由 `AnkrWsClient` 完成（订阅 ack 超时/重连退避/心跳保持 spec 语义）。
  - `prod_evm_rpc(http_url)` 返回 `Rc<CurlRpc>`（实现 `EvmRpc`，safe-curl JSON-RPC HTTP，secret 进 `0600 -K` 文件不进 argv）；`resolve_prod_watcher_urls(cfg,env)` 对齐 `WatcherConfig.resolve`/`resolveAnkrUrls`（显式 `wsUrl`/`endpoint`/`httpUrl` + `ANKR_WS_URL`/`ANKR_HTTP_RPC_URL`；**错误文案不回显任何 URL/path/query/userinfo/key**，仅固定说明）；`build_production_watcher(cfg,env,exp_id,clock,logger,on_price)` 一条龙构造 `ExternalMarketWatcher + WatcherClientHandle`；`WatcherConfig` 透传 `heartbeatMs`/`rpcTimeoutMs`/`subAckMs`/`reconnectMinMs`/`reconnectMaxMs` 到 `AnkrWsClientConfig`（`production_with_watcher_config`）。
- **测试**：`rust/crates/richer-collector/tests/prod_adapters.rs::external_watcher_client_loopback_subscribe_notification`（loopback `ws://`：connect→Open→add_subscription(pool:<pair>)→服务器 ack+notification→pump 收到 `(pool:0xpair, log)`；`SimpleTimer` 绝对时刻调度断言）与 `threaded_ws_transport_tls_loopback_with_openssl_s_client`（TLS 共享传输）；零真实外网/真实 key。QA M4 修复后新增：`prod_watcher_url_error_does_not_leak_secret_urls`、`watcher_prod_forwards_tunables_and_builds_without_network`（tunables 透传 + 不触网构造）、`threaded_ws_transport_tls_hostname_mismatch_rejected`（证书 SAN 不等于连接 host 时无 Open）、`threaded_ws_transport_tls_argv_flags_and_child_reap`（wrapper 记录 openssl argv 无 secret/path 且含严格校验标志；drop 后子进程已 kill+reap）。
- **未闭合缺口 / divergence 候选**（未改 `divergence.json`）：
  1. 引擎侧 `ExternalMarketWatcher` trait 无事件出口、`ExternalMarketFactory::create` 无价格回调注入点，`ProductionPortsFactory` 仍返回 `UnavailableExternalMarketFactory`（`WSS_TRANSPORT_UNAVAILABLE` 文案改为引擎事件泵缺口）；生产 watcher 需宿主显式周期调用 `WatcherClientHandle::pump(clock.now_ms())` 并喂 `on_client_notification`（或在后续切片增加引擎 watcher 事件泵/回调接口）。
  2. `AnkrWatcherClient` 直接使用生产 `ThreadedWsTransport`（系统 `openssl s_client` 子进程）而非 tokio-tungstenite；若后续引入 O-15 批准 crate 可替换传输内部实现，`AnkrWsClient`/`WatcherWsClient` 契约不变。
  3. 订阅 `add_subscription` 为同步返回（入队发送，失败通过 `ClientEvent::SubscribeError` 记录到 errors 队列；不接受 `WsClientError` 异步返回）；与 JS Promise 提前 resolve 语义的差异需在后续接线时确认（候选 divergence）。

- **r6 修复注记（2026-12-25，`fix/m4-prod-adapters-b1b5`）**：B3 `resolve_prod_watcher_urls` 错误不再回显 `mask_ws_url`（非 `/ws/` 形状原样泄露 secret）；N1 host 提取剥离 query/userinfo；N9 tunables 已透传。残余仍留档：SubAck 超时仅 settle promise 不发 `ClientEvent`（JS fixture parity 锁定 events 数组）；TLS 失败文案笼统（openssl stderr 按 B4/安全原则不读取回显）；`ws://` 未限制 host（保持 JS 行为）；close 帧后立即 abort 的 TLS 转发竞态（N11）。

- **r7 引擎外盘事件泵接线（2026-12-25，`feat/m5-engine-collector-bridge` → 合并 `9958be24e`；QA FAIL B1/N1–N11 修复分支 `fix/m5-bridge-b1n` 已合并 `ed46705a2`，独立 QA 复验 B1/N1–N9/N11 闭合（文档 N-R1 已修）；不改正文/`divergence.json` 既有项）**：闭合 §15 缺口 1（`WSS_TRANSPORT_UNAVAILABLE` 不再由生产路径返回）。
  - `richer-engine::abstract::live::adapters::prod::external_market`：`EngineProdExternalMarketWatcher` 包装 M4 `build_production_watcher` + `WatcherClientHandle`；`pump()` 调 `WatcherClientHandle::pump(clock.now_ms())` 后**先**将订阅 ack（`WatcherClientHandle::drain_subscribed`）喂 `handle_subscribed` 重锚、**再**喂通知 `on_client_notification`（同 pump ack 先于通知，对齐 JS 事件序，QA N6）；`Some(deferred_index)` 记 warn（生产 `deferred_quote_rate=false` 不触发）；errors 队列按形状分派结构化 `on_client_close`/`on_client_error` 钩子（JS `wsClient.on('close'|'error')` 语义）；`on_price` 事件映射为引擎 `ExternalPriceEvent` 排队，`drain_price_events()` 交给 `AbstractEngine::pump_host_cycle` → `on_external_market_price`。`watch_with_error` 保留错误码（告警去重）；`start/stop/is_watching/unwatch` 映射 collector watcher。`ProdExternalMarketFactory` 为生产 `ExternalMarketFactory` 实现（重试路径重新构造 watcher），URL/密钥错误不回显。
  - `ExternalMarketWatcher` trait 新增默认空实现 `pump()` / `drain_price_events()`（fake/旧测试零改动）。
  - 测试：`rust/crates/richer-engine/tests/m5_external_watcher_pump.rs` **4 passed**（原 2 + 新增：同 pump subscribed ack 先于通知的日志序断言、socket close → `on_client_close`「外盘 WSS 关闭」结构化钩子；loopback HTTP JSON-RPC 池发现 + loopback WS 仅订阅持仓票 `pool:<pair>` logs、绝不订阅全局 factory/router；10→7.5001 不触发、恰 25% 回撤触发 mock 卖单并 disarm/unwatch；订阅 ack 重锚；URL 错误脱敏）。回归见 collector-core §15.5/§15.7（三 crate 全量 93 suites / 877 passed / 0 failed / 0 ignored；`RUSTFLAGS="-D warnings" cargo check --tests` 0 warning；tamper：通知先于 ack 被顺序测试捕获）。
  - 未接/残留：`deferred_quote_rate` 生产未启用（若启用仅 warn 并挂起，未接引用率回调）；SubAck 超时不发 `ClientEvent`（M4 既有 parity 留档）；`start()` 无错误返回（连接失败经 watch/错误日志可见）；`check_production_network_prereqs` 未接入 CLI；无真实 ANKR 外网/真实 key/无 182 影子；不标 M4/M5 Gate 完成。
- **r8 残余收口注记（2026-12-25，分支 `fix/m4-residuals-tm2-stdout`，基线 `b6ce31771`；不改正文/`divergence.json`）**：共享 `richer-collector`/`richer-supabase` 收口波及本域正常向量为零变化——`EvmRpc` 固定宽度解码对齐 ethers 6.16.0（`get_reserves` uint112、`liquidity` uint128、`slot0.sqrtPriceX96` uint160、`decimals` uint8、`slot0`/`observations` bool 全 word 非零；地址高 12 字节非零拒绝）；共享 curl 传输 `parse_curl_stdout` 现跳全部 1xx（101 明确报错）、任意 3xx（`300..=399`）带非空 `Location` 视为 curl 已跟随跳过、无 `Location`/空 `Location` 3xx 按最终响应返回（N15 + 2026-12-25 N-R1 收口按 curl 8.9.1 实测，见 collector-core §15.6），外盘 watcher 的 `prod_evm_rpc` 正常 200/4xx/5xx 语义不变；`CurlRpc::with_token_manager_v2` 配置 seam 就绪（当前 watcher 不调用 `tm2_token_infos`，DIV-M4-006 见 collector-core §15.6，状态未改）。验证同 collector-core §15.6（三 crate 50 suites / 350 passed / 0 failed / 0 ignored）。

- **r9 外盘 watcher 只读烟测入口（2026-12-25，分支 `feat/m4-external-watcher-smoke`；不改正文/`divergence.json`）**：新增诊断库 `rust/crates/richer-collector/src/external_watcher_smoke.rs` + 薄 CLI `examples/external_watcher_smoke.rs` + 零外网 loopback 测试 `tests/external_watcher_smoke.rs`（初始 5 用例）。使用生产 `build_production_watcher`/`AnkrWatcherClient`/`WatcherClientHandle`/`ThreadedWsTransport`/`CurlRpc`：给定 token（+可选 pair/quote/platform）做生产池发现（`factory.getPair`）或 `dexPool` 校验后**只订阅该 PCS V2 池**的 `Swap`/`Sync` logs（`pool:<pair>`，绝不订阅全局 factory/router），短窗 pump 并用生产 `swap_decoder` 做内存计数（sync/swap 笔数、买卖笔数、价格/量范围、价格事件、解码失败/错误/重连/订阅 ack）+ 脱敏摘要；零 DB/零 `WssEventWriter`/零发单/无持久化产物文件写入（生产 `CurlRpc`→`SafeCurlTransport` 每次 HTTP JSON-RPC 写瞬时 0600 `curl -K` 配置，RAII 删除；工具本身不写文件）；端点仅输出 `RedactedEndpoint` 与 HTTP host，错误/日志/样本二次脱敏。182 真实外网烟测**已执行（范围限定）**（报告/evidence 合并 `c523dc32f`、提交 `d62c06a7a`；QA 报告 `qa-m4-external-watcher-smoke-verification.md`）：A 已毕业代币 `factory_get_pair` 8 logs / 2 price events / 2 唯一买；B USDT/WBNB 控制池 `provided_pair` 34 logs / 9 price events / 17 swaps；仍不构成 Gate 4 完成。
- **r10 N1/N4 修复注记（2026-12-25，分支 `fix/m4-watcher-resubscribe-dedupe`；不改正文/`divergence.json`）**：① **N1 重复 `eth_subscribe`（Rust 独有窗口）**：`AnkrWsClient` 新增 `open_processed`（当前 socket 是否已经 `on_open` 处理；`connect`/`teardown_socket` 重置）；`add_subscription` 仅在 transport `WS_OPEN` 且 `open_processed` 且 `!requested` 时发送；raw transport OPEN 先于宿主首次 pump 时只登记，由 `on_open → resubscribe_all` 统一发送恰好一次（原本 `add_subscription` 在 raw OPEN 先发一次、首次 pump `on_open` 又无条件重发一次 → 2 ack/重复通知/`stale_logs`）；重连 teardown 重置后 resubscribe 仍恰好一次。JS `_onOpen` 同 tick 同步派发 + `watch()`/恢复链路异步 await 使该窗口在 JS 不可达；Rust 修复后与 JS 可观察语义一致。回归测试：`tests/external_resubscribe_dedupe.rs`（7 例：open-before-pump/多订阅、open 前订阅、on_open 后、首轮 pump 后、重连、未处理 open 即断连、多订阅同 topic 不同参数）+ `tests/external_watcher_smoke.rs` slow-RPC loopback（start→watch 首轮 pump 前 open → 恰 1 次 `eth_subscribe`/1 ack/无重复通知/stale=0）。② **N4**：`Watch.discovery_source` 记录实际发现来源（`provided_pair` 仅 dexPool 校验通过；校验失败/回退 `factory.getPair` → `factory_get_pair`；override → `override`），烟测 `discovery_mode` 改读该字段；`discover_v2_pair` 发现逻辑不变。③ **N3/N12**：README M4 附录 / 本 r9 / 报告「零文件写入」「182 未执行」措辞同步更新为「无持久化产物文件写入（生产 CurlRpc 瞬时 0600 curl -K RAII 删除）」/「182 已执行（范围限定）」。
