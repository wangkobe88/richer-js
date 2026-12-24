# QA 预审报告：M5 traders-live（richer-engine · Traders / Live Execution / External Market）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-engine/traders-live.md`（1632 行，sha256 `c718fdd703f4201f801c7cca3ac124a0b0057b03b0c96647689ada6db070778c`）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；审阅期间工作区 HEAD `18178b10`（并行会话推进）；已核对 `git diff --name-only 093732b3..HEAD -- src/trading-engine src/collectors src/web/services/ExecutorService.js src/web/services/TelegramNotifier.js src/web/services/ExperimentEventService.js src/web/routes src/utils/CryptoUtils.js src/run-engine.js main.js config/default.json` = **0 文件**（目标 JS 路径相对基线零差异）
- 上游参照：`docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md`（sha256 `448ac947…695b`）、`docs/rust-migration/specs/richer-collector/external-market.md`（sha256 `91bf8c55…d4df`）、`docs/rust-migration/active-surface.md`、`docs/rust-migration/ledger.json`、`docs/live-acceptance-runbook.md`、`docs/rust-migration/gates/qa-m1-spec-review-T4b.md`、`docs/rust-migration/design/crate-dependency-adjudication.md`
- 方法：逐节对照 JS 源码；独立运行零 DB 零网络 Node 探针（条目见 §0.2）；重放 spec §9.3 全部 39 个测试 + 3 个补充绿测（instance-lock/latency/fa_prefilter）+ 1 个漏列基线红（graduated_pcs_routing）；核对 `config/default.json`、`ledger.json`、跨 spec 边界；只写本报告，不改 spec/代码，不 commit。

## 结论摘要

**结论：NEEDS-FIX**

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `traders-live.md` | **NEEDS-FIX** | 9 交易器模块 + 引擎 live 执行/恢复/手工/钱包/熔断/交易的**事实主体经源码与探针核对高度准确**，39 个测试重放与 §9.3 逐条吻合；但存在 **8 类 blocking**：与 external-market spec 大量重复且互相矛盾/归属冲突；与 abstract-engine spec live 面重复且 Gate 0/Observation 口径打架；ObservationSignalService 违背 Lead 最新裁定；停用服务/legacy 字段 fail-fast 未按 abstract-engine/Backtest §2.7 锁定；O-24/O-6/O-21 实测形成真实双发/账目丢失通路须 Lead/用户裁定；若干数值/公式/行为反例错误；测试锚漏列第 5 个 M5 相关基线红与 3 个已存在测试；fixture/注入面/Rust 切片不足。 |

> **实测要点**：`assertMinOut`（含 BURNIE `ratio=0.001410`）、四.meme/Flap 滑点与 6 位截断、蓝蛙 minOut `473860e18`、非 BNB 两段式、PCS AMM `906610893880149131 / 1114454474534715257`、二跳卖出 `2060696219749325`、gas 竞价 `0.05→0.2 / 0.1→0.4 / 3→10 gwei`、gasLimit fixed/estimate/失败不钳、ABI selector 与 tuple 编码、配置默认（`telegram.liveAlerts.enabled=true`、`slippageTolerance=20`、`faPreFilter` 缺省开、`observationSignals` 无段、`gmgnPreBuy/accountHealthCheck/gmgnEntryCheck/onlineProfile` 全 `enabled:false`）均与 spec 一致。**但 probe 实测发现 3 处真实安全冲突（O-24 回退链、O-6 WSS 回执无 try/catch、O-21 对账 RPC 逃逸）与 6 处可复现数值/公式/行为反例。**

---

## 0. 本次实测与探针记录（可复现）

### 0.1 39 测试重放（Node v23.4.0，零 DB 零网络）

按 spec §9.3 逐条运行，结果与 spec 声明**逐条吻合**：

| 分组 | 实测结果 |
|---|---|
| 35 个声明绿 | 全部 RC=0，断言数与 spec §9.3 完全一致（33/29/18/20/50/14/13/31/11/8/8/43/7/27/17/5/6/16/14/81/20/26/40/41/24/10/46/56/8/24/44/41/43/18/25） |
| 4 个声明红 | `_test_live_buy_amount_denomination`（15 过/1 败，T4b 文案 `重读一次` vs 实际 `150ms 间隔重读（总预算 1ms）`）；`_test_manual_trade_queue`（`[6]` signal 终态 executed/success 两项失败后 `TypeError: Cannot read properties of undefined (reading 'tradeId')` @ 测试 L357；stub 缺 `markBoughtByPointType`，引擎调用点 `FourMemeWssTradingEngine.js:5407`）；`_test_gmgn_prebuy`（62 过/1 败：E9 断言模板 `?v=505`，实际模板 `experiment_signals.html:467` 为 `?v=531`，测试标题写 460）；`_test_trader_trades`（22 过/21 败，web 路由源码锁） |
| **spec 漏列的已有测试** | `_test_experiment_instance_lock.cjs` **19 pass / 0 fail RC=0**（直测 `acquireExperimentLock/release/lockDeniedMessage/main 接线`）；`_test_latency_trace.cjs` **27 过 RC=0**；`_test_fa_prefilter.cjs` **40 断言 RC=0** |
| **spec 漏列的第 5 个 M5 相关基线红** | `_test_graduated_pcs_routing.cjs`：前 24 条通过后 `CRASH TypeError: Cannot read properties of undefined (reading 'getToken') at FourMemeWssTradingEngine._executeManualSell (…:5513)`（测试桩未构造 `_tokenPool`；external-market spec §1.2 已登记为基线红） |
| 排除项确认 | `_test_gmgn_entry_check` 43/0、`_test_account_recheck_engine` 18/0、`_test_gang_live_wiring` 25/0、`_test_gmgn_wallet_stats_{layer,service}` 19/0、39/0（excluded-candidate 绿，支持 §9.3 分类） |

### 0.2 独立 Node 探针（零 DB / 零网络）

| 探针 | 实测结果 | 对照 spec |
|---|---|---|
| `assertMinOut`（100 vs 60e18 / BURNIE / 恰 0.5 / expectedOut=null） | `{ratio:'0.600000',quoteOutUi:'60.00000000'}`；BURNIE throw 含 `(ratio=0.001410)`；恰 0.5 放行；缺失 throw `预期到手校验参数缺失(expectedOut)，拒绝执行` | §4.1 一致 |
| FourMeme `minAmountOut`（1000e18，slip 20 / 缺省）& 6 位截断 | `800e18` / `950e18`；`987654321098765432109876543210n → 987654321098765432000000000000n` | §4.4/§5.1 一致 |
| 蓝蛙 minOut（expected 498800，quote 551500.82，slip 5） | anchor `498800e18`，minOut `473860e18` | §6.2 一致 |
| PCS AMM / 二跳卖出 minOut | `calculateAmountOut=906610893880149131`；`calculateAmountIn=1114454474534715257`；`2683198202798601*8000*96/1000000=2060696219749325` | §4.6/§6.3 一致 |
| ABI selector / 编码（ethers v6 Interface） | `buyTokenAMAP(address,uint256,uint256)=0x87f27655`；`buyToken(address,uint256,uint256)=0xe671499b`；`sellToken(uint256,address,uint256,uint256)=0x0da74935`；7 参 `=0xe63aaf36`；Flap `quoteExactInput=0xfc847c2b`、`swapExactInput=0xef7ec2e7`；`getTokenV8Safe=0x62fafcca`（输出 0..17，buyTaxRate=12、sellTaxRate=13）；v1 `purchaseToken*` 全部 selector 均 ≠ `0x0240f3d2` | §4.4.1/§4.5.1 有标注但 **常量注释须明确化（见 B6.9）**；其余一致 |
| Gas 竞价/限额（BaseTrader prototype + wallet 桩） | `4x/0.2`：`0.05→0.2`、`0.1→0.4`、`3→10 gwei`（钳上限）；`0/0`、`1/0`→链价；`_resolveGasLimit({},600000,500000)`：`fixed=500000`、`estimate(100k)=130000`、`estimate(500k×1.3)→cap 500000`、`estimate 抛错→回落 600000（不钳）` | §4.2.4 逐项一致 |
| `BaseTrader` 直接构造 | `new BaseTrader({network:{rpcUrl}})` → throw `Failed to initialize provider: this.log is not a function`（`initProvider` L93 调 `this.log`，BaseTrader 无 `log`，子类才实现） | spec §4.2.1/§4.2.6 未记（B6） |
| `FastLegacyNonceManager` 并发 `sendTransaction` | 真实实现两次并发得 raw nonce **5、6**、`getNonce` 仅调 1 次；若按 spec L312 字面实现「await 后再读 `_nonceDelta`」→ 实测 **6、6** 重复 nonce | §4.3 L312 公式错误（B6） |
| **FourMeme `buyToken` 回退链**（FakeContract 记录 calldata） | 首笔 `buyTokenAMAP`（selector `0x87f27655`）抛 `nonce too low`（无 raw）→ `_nonceGuard` 日志「fail-closed 不重试」后 throw → catch 回退 `buyToken`（`0xe671499b`）**又发一笔同 value 交易**，最终 `success:true` | **O-24 真实双发通路（B5.1）** |
| **FourMeme `sellToken` 4→7 参回退** | 4 参 `0x0da74935` 抛 `nonce too low` → 7 参 `0xe63aaf36` **又发一笔**，`success:true` | **O-24（B5.1）** |
| **`_receiptViaWssSeen` 瞬时 RPC 错** | `txSeenSignal.waitFor=true`，`getTransactionReceipt` 首次 throw → `_awaitReceipt` **1ms 内 REJECTED**（尽管 `waitForTransaction` 200ms 后会成功）；不 reset、不回落 fastPoll | **O-6 真实失败路径（B5.2），两 trader 同构** |
| **`_liveRecordTrade` 对账 RPC 抛错** | 首次 PM 抛 `Insufficient token balance` → `_reconcileLiveCash` 抛 `RPC timeout during reconcile` → `_liveRecordTrade` **整体 REJECTED**（未被 catch） | **O-21 真实逃逸（B5.3）** |
| `CryptoUtils`（固定 ENCRYPTION_KEY） | 新格式 roundtrip 成功；旧 2 段格式（salt=`'salt'`）解密成功；`a:b:c:d` 与 `zz:zz:zz` 最终均 throw **`数据解密失败`**（内部 `无效的加密数据格式` 被 catch 包装）；空串原样返回 | §4.10.2 错误文案需精确化（B6） |
| Flap `_evaluateBuyTax` 边界 | `300/300` 放行、`301` 拒；`buyTaxRate:null`→拒；**`{[12]:null,[13]:0}`→`{allowed:true,buyTaxRate:0,sellTaxRate:0}`；`tokenState=null`→allowed true**（`Number(null)=0`） | §4.5.3 遗漏 null 边界（B6） |
| `ExecutorService.isEvmPlainPrivateKey` | `0x`+64 任意字符（含 `z`×64）→ **true**；短串 false | §4.10.3 一致（宽松嗅探为现状） |
| FA 停用投影键（空态实测） | 490 键；`issuerAccountState=null`；`gmgnEntryChecked=0`；`gmgnEntryPresent/Smart/Whale/Renowned=null`；`narrativeRating/Category/SuperIp=null`、`narrativeRounds/RetryDue=0`；无 `gmgnPreBuy` 键 | §7 一致（6 键 + narrative 默认） |
| `GmgnPreBuyService.extractGmgnPreBuySummary` 键数 | `walletTags=10`、`stat=15`、**`dev=7`**（spec 写 8）、`link=3` | §4.10.6 小错（B6/N） |
| ELON2028 dust expectedNativeOut 计算 | `qtySold=1.7684893e-11`（onChain 钳小）× `1.1327349e-5` ÷ `600` = **`3.33871591731095e-19`**；按账面 `3e-11` 也仅 `5.66e-19` | §6.2 L1386 写 `≈1.88e-16` 错误（B6） |
| 妹珠 `_estimateBuyTokenOut` 计算 | 按 spec 入参 `(0.004, 4.7209e-6, 719.655)` = **609760.8506852507**；按测试精确常量 `(0.004, 4.7209265e-6, 719.6552834306269)` = **609757.6680599683** | §6.2 L1384 写 `≈609,777` 为测试头近似值（B6/N） |

### 0.3 配置真相核对（`config/default.json`）

- `telegram.liveAlerts.enabled === true`（L6-10）✓
- `fourmemeWs.live` / `flapWs.live`：`reserveNative:0.01, slippageTolerance:20, maxGasPrice:10, gasBidMultiplier:4, gasBidMinGwei:0.2, maxTaxBps:300, holdingsSyncMs:300000, sellFailureCooldownMs:60000, minOutRatio:0.5, maxPositionTokens:0, sellCircuitBreakerFailures:5, sellCircuitBreakerCooldownMs:1800000, txWaitTimeoutMs:120000`；`dustCloseValueBnb:0.0001` 仅 fourmemeWs 列（flap 缺→引擎缺省 0.0001）；`buyCircuitBreakerFailures` 未列→3 ✓
- `fourmemeWs.externalMarket` / `flapWs.externalMarket`：`{enabled:true, drawdownSellPct:25, quoteRateTtlMs:30000, retryIntervalMs:15000, fetchTimeoutMs:8000}` ✓
- `gmgnPreBuy.enabled=false`、`accountHealthCheck.enabled=false`、`gmgnEntryCheck.enabled=false`、`gmgnWalletStats.enabled=false`、`onlineProfile.enabled=false`；**`observationSignals` 段不存在（缺段即关）** ✓
- `faPreFilter` 键不存在 → `!== false` 默认开 ✓

---

## 1. 已核对一致（无需重审的部分）

以下部分经逐行源码对照 + 独立探针/测试，**未发现事实性错误**，可作为实现基础：

1. **9 交易器模块**：`ITrader`/`TraderFactory`/`index`；`BaseTrader` 配置默认/深合并/validateConfig/钱包与 signer（`FastLegacyNonceManager` 分配、`shareSignerFrom`）、nonce 错误识别/`_errorRawTx` 4 源/恢复 RPC 池（刻意排除 dataseed1.binance）、`_pollTxResponse` 12×500ms、`already known` 恢复不重发、`_probeNonceErrorTx` 三态、`_nonceGuard` 正常/恢复/fail-closed/reset 重试一次、`_resolveGasPrice/_applyGasBid/_resolveGasLimit`、`_assertDecimals18`（先写缓存再判）、`_settleBalanceRead` do-while/预算/谓词、`_startPreApprove` in-flight join/失败不抛、`_awaitApproveReceipt`；其余方法（`getBNBBalance/getNativeBalance/calculateRecommendedAmount/estimateGas/checkTransactionStatus/waitForTransactionConfirmation/formatAmount/parseAmount/getInfo/getVersion`）与 §4.2.6 一致。
2. **`preTradeCheck.assertMinOut`**：5 个参数校验分支、`<` 严格拒/恰等于放行、错误文案、返回 `toFixed(6)/toFixed(8)` 全部逐字核对一致；BURNIE 探针一致。
3. **`FourMemeDirectTrader`**：地址/ABI 全量重载、`getPoolInfo` 3 层回退（含 runner=wallet）、`quotePrice`（strict includes / 只设平台地址不设 version / `Number(estimatedCost)/Number(estimatedAmount)`）、`buyToken` 顺序（并行 4 读 / L1 / minOut / buyTokenAMAP→buyToken 参数 / 1e15 缓冲 / 余额差 / 预授权 / 返回形状 / catch 无 preflightReject）、`sellToken`（getAddress / 归一+6 位截断 / 余额钳制 / 卖 0 防护 / 预授权 join / allowance / approve MaxUint256 / bnbBefore 在 approve 后 / trySell 校验与 fail-closed / L1 用净收入 / minFunds gross+`||5` / 4→7 参 / 实收+gas / 返回无 gasPrice / catch）、其余方法均与源码一致。**（O-24 回退双发风险另见 B5.1）**
4. **`FlapPortalTrader`**：常量/Portal 地址/PCS router/WBNB/selector 文档值（probe 验证 `0xfc847c2b/0xef7ec2e7`）；`maxTaxBps` 校验与 300/301 边界；`_revertDataCandidates` 6 来源顺序、`_isNativeToQuoteSwapNotSupported`、`_keepBps`、`_getTokenQuoteState`、`_evaluateBuyTax`（除 null 边界外）、`_approveMaxIfNeeded`；直连买/卖全流程（并行读、税拒买 preflightReject、L1、minOut 取较低者、1% 默认容忍、swapExactInput 元组编码、余额差、预授权）；非 BNB 两项式买/卖（状态矛盾复核、PCS 报价/税余量/allowance 先于换币、两段 minOut、第 2 段失败错误带「留存钱包」、实收=BNB 差+两段 gas 补偿、txHashes/method）；其余方法一致。
5. **`PancakeSwapV2Trader`**：router/factory/WBNB/10 个 quote 候选顺序与地址、ABI、contracts、缓存键、`discoverPair/buildSellPath/_getPairAddress/_resolveRoute`（权威 quote 不试算、枚举选优、WBNB 中转、缓存命中/失效、失败 throw）、`calculateAmountOut/In`、`getPairReserves`、`getTokenDecimals`（缓存原始键）、`getBNBBalance/getPoolInfo/getTokenBalance/checkAllowance/approveToken/ensureAllowance/_safeEstimateGas/getOptimalGasPrice`、`buyToken/_buyTokenInternal`、`sellToken/_sellTokenInternal`（bigint 直通、余额调整 -1000、BNB gas 0.001 门、ensureAllowance、route、全路径 getAmountsOut 末端、0.96 税余量、deadline、_preTransactionValidation（paused 被 자기 catch 吞、ethers v6 无 callStatic 跳过）、bnbBefore 在 approve 后、estimate×1.2、wait、实收无重读、返回 expectedOut、异常转 `{success:false}`）、`getTokenPrice/checkLiquidity/getInfo` 全部与源码一致。**（O-10 不一致点 spec 已准确列举；按 Lead 裁定逐位复刻，见 §3）**
6. **引擎 live 执行层**：`_initializeLiveTrader`（双源/互斥/BSC 校验/解密失败/地址不一致/RPC 解析优先级/gas 竞价透传/双平台 map/共享 signer/地址校验/启动日志）、`_liveTraderFor`/`_platformForToken`、`_fetchBnbUsdOnce/_getBnbUsd/_getOnChainTokenBalance/_reconcileLiveCash/_liveRecordTrade/_syncHoldings`、`_executeBuyLive`（金额/卡/持仓上限/prefetch/余额门/expectedTokenOut/失败分支/成交估算/价格/记账/Trade 字段/异步 signal 等/成功收口/外层 catch/`_registerBuyFailure`）、`_executeSell` 总控（成功卡/轮账本/全清/外盘 disarm、externalDisposal/graduatedManual/普通连败冷却）、`_executeSellLive`（并行读/链上钳制/externalDisposal/粉尘门/PCS 路由/options/异常转失败/实收回落/ledgerQty/Trade/返回）、`_closeDustPosition`、`_liveSaveTradeRow`/`_awaitSignalRowReadyForTrade`、`_buyAmountFor`、`_pointTypeCardQuotaFor` 调用点、信号写队列/`_updateSignalStatus`/`_signalRowCache`、latency 埋点/summarize、`_loadHoldingsLive`/`_restoreHeldTokenPoolState`/锚点回填、手工队列全链（CAS/TTL/标签/锁/买卖/卡账本/毕业 PCS/手工 signal 落库/终态）、`_handleGraduation` 告警与外盘挂载、外盘接管 arm/disarm/retry/onPrice/trigger 与 7 个抑制点、`_liveGraduatedInfo`、`_ensurePcsTrader`、stop 顺序（eventWriter→senderResolver→collectors→外盘→清态→super.stop）均与 JS 源码一致（细则/反例错误见 B6）。
7. **支撑模块**：`experiment-instance-lock.js`（锁路径/3 轮/stale/pid 复用/文案/run-engine 与 main 接线）、`CryptoUtils` 算法（AES-256-CBC/scrypt 默认参数/新格式 salthex/旧格式 salt='salt'/encryptConfig/decryptConfig）、`ExecutorService` + `executors.routes.js`（SAFE_COLUMNS/CRUD/23505/PGRST116/live 引用删除保护/路由校验文案/500/错误透传）、`/api/live-wallets`（去重/source/不泄密）、`TelegramNotifier` init/告警路径、FA preFilter 实时平移、`TxSeenSignal`、`latencyTrace` API、`ObservationSignalService` 机制实现（构造校验/init/evaluateCore/_save/挂点）、`GmgnPreBuyService/GmgnEntryCheckService/AccountHealthMonitor` 默认关行为与 FA 默认投影。
8. **L1–L9 / 熔断 / 文案**：L1 assertMinOut、L2 各 trader 滑点口径（四.meme/Flap 20%、PCS 0.2 且卖 0.96）、L3 卖出 5 连败 30min 冷却/外部处置不计、L4 maxPositionTokens 只拦新开仓、L5 回执超时不重发/reset nonce、L6 reserveNative 现金门、L7 毕业告警、L8 共享 signer 单一 nonce、L9 动态 gas 竞价/上限；买 3 连败拉黑（不计 preflight/余额/上限/金额 0/成交无效，成功清零）、卖 5 连败熔断；错误文案与日志核心串经源码逐条核对一致（含中文标点/全角/数字格式）。

---

## 2. Blocking 清单（须修正后再派实现 / 录制 fixture）

### B1（blocking）与 external-market spec 重复定义且互相矛盾，crate/ledger 归属冲突

**位置**：spec L6（目标 crate `richer-engine` 含 `collector.external-market`）、L26（外盘文件表）、L1040-1073（§4.8.10 引擎外盘接线）、L1075-1193（§4.9.1–§4.9.5 整段外部行情模块）、L1322-1330（§5.2）、L1455-1461（§8.1 `external/` 切片）、L1507-1509（§8.4 external fixture）、L1538-1543（§9.1 external 单测）、L1615/L1624（O-7/O-16）。

**冲突事实（对照 `docs/rust-migration/specs/richer-collector/external-market.md` 与 `ledger.json`）**：

1. **权威归属**：external-market spec §0.1 明确它是 `chain-configs / swap-decoder / pool-discovery / ankr-ws-client / external-market-watcher / external-trailing-exit` 的实现权威；§0.2/§8.1 把 S1–S6 划入 `richer-collector`（`richer-collector/src/external_market/*`，trailing-exit 在 `richer-collector`/`richer-core`），§8.3 规定 `richer-engine` 依赖 `richer-collector`；`ledger.json` 条目 `collector.external-market` 的 `crate = "richer-collector"`, `milestone = "M4"`。而 traders-live spec L6 把 `collector.external-market` 列入目标 crate `richer-engine`，§8.1 把全部 external 模块放进 `richer-engine/src/external/`——**直接冲突**。应按 Lead 指示删除重复定义、外部行情只引用 external-market spec，并仅保留引擎接线边界（建议直接引用 external spec §2.7，而非在 §4.8.10 再写一遍）。
2. **行为契约矛盾（QA 实测/源码）**：
   - **init 失败语义**：traders-live §5.3 L1353 写「外盘 watcher 初始化失败 → 不自动降级旧卖腿；ERROR 日志 + 告警（**毕业持仓原内盘不自动卖**；人工）」，§4.8.10 L1046「live 不自动走旧内盘卖腿…无 watcher 时仅 Telegram 告警人工处置」。**JS 事实**：`_initExternalMarketWatcher` catch（`FourMemeWssTradingEngine.js:5686-5693`）仅置 `_externalMarketWatcher=null/_externalMarketEnabled=false`，**不向 `_externalManagedTokens` 加任何 token**；7 处抑制点均以 `_externalManagedTokens.has` 为条件（`L4215/L4337` 等），因此旧自动卖腿**不被抑制**，且 `_executeSellLive` 对毕业票仍走 `_ensurePcsTrader()` PCS 自动卖（`L5053-5058`）。external-market spec 已以 **EOQ-2** 标出该张力并待用户裁定，traders-live 的断言与 JS 相反。须改为与 external spec 一致并引用 EOQ-2，不能宣称「原内盘不自动卖」。
   - **`addSubscription` quirk**：traders-live L1137 写「已有 sub.subId resolve；否则建 sub `{name,params,…}`」，字面可被实现为「无 subId 时用新 params 重建覆盖」。JS `ankr-ws-client.js:149-167` 实际是：`sub` 已存在则**复用（忽略新 params）**并追加 waiter；仅不存在才新建。external-market spec §2.4.5 已精确写明该 quirk 与多 waiter 超时把 `requested=false`（EOQ-9）。重复定义已产生误导。
   - **其余漂移**：external spec 已有 QA 修正后的边界（如 §4.6 空串/`'0'`/`NaN` 峰、§4.9 恰线 Decimal、§4.13 60 位字符串、§4.14 同 tx 去重/Sync-Swap 冷缓存竞态等），traders-live §5.1 L1318 只写 `prevPeak==null` 未写 `=== ''`/`'0'`/`NaN` quirk；`pool-discovery` 大量遗留函数在 traders-live §4.9.3 只写「按源码 L120-410 逐位迁移」，而 external spec 有完整规格。
3. **slices / fixtures / tests 重复**：§9.1 L1538-1543 的 `external::trailing_exit/decoder/chain_configs/ws_client/watcher` 测试与 §8.4 L1507-1509 的 external fixtures 全部已被 external spec §8.1/§9/§10 拥有；如保留两份必然漂移。应改为引用 external spec §10 验收清单，traders-live 只保留 `external::bridge`/引擎接线测试。

**正确期望**：删除 traders-live §4.9 全部实现定义与 §5.2、§8.1 external 模块切片、§8.4 external fixtures、§9.1 external 测试；§4.8.10 只保留「引擎接线引用 external spec §2.7」+ 差异/边界备注（并修正 L1353/L1046 的错误语义，引 EOQ-2）；明确所有 external 模块归 `richer-collector`/`richer-core`（M4），`richer-engine` 只依赖消费；O-7/O-16 改为「按 external-market spec 裁定/EOQ 清单执行」，并由 Lead 纠正 §0.1 L6 的目标 crate 表述。

---

### B2（blocking）与 abstract-engine-mechanisms.md 大段重复与唯一权威未定

**位置**：traders-live §1.1（启动/初始化顺序）、§4.8.2–§4.8.10、§4.10.1（实例锁）、§8.1（`instance_lock.rs`/`latency_trace.rs`）、§9.1 与 abstract-engine spec §2.3/§5.6/§7.3/§8.2/§8.4/§9.6（`_initializeLiveTrader`/`_liveRecordTrade`/`_executeBuyLive`/`_executeSellLive`/`_closeDustPosition`/`_loadHoldingsLive`/手工队列/锁/TxSeenSignal/latency/信号写队列 被两份 spec 各自完整定义）。

**问题**：
1. 两份 spec 对同一 live 引擎方法逐条描述，且已有口径不一致：abstract-engine §0.1/§12/OQ-M5-1 把 `observationSignals` 归「不迁 + 显式 enabled 建议 fail-fast」，traders-live O-8 待裁（且 Lead 最新裁定为迁移契约、不得 fail-fast）；abstract-engine §7.3.2/§7.3.4 称 `_liveRecordTrade` "失败只 log/二次失败 return null 不抛"，两份都遗漏 `_reconcileLiveCash()` 抛错逃逸（见 B5.3）；abstract-engine §3.6 E1–E9 已锁 Gate 0 fail-fast，traders-live O-2/O-3/§4.10.6 未对齐（见 B4）。
2. 实现者无法判断以哪份为权威：`_executeSellLive`/`_liveRecordTrade`/signal pipeline/手工队列/恢复同时出现在两份 spec，且 traders-live §0.3 边界未提及 abstract-engine spec（只列 M1/M3/Portfolio/collector）。
3. §8.1 的 `instance_lock.rs`/`latency_trace.rs` 与 abstract-engine 的切片/T 任务（T1 `lock.rs`、T8 latency 可选）归属重叠；`Trader 调用契约` abstract §7.4 与 traders-live §0.1/§4 也重叠（abstract 已声明「实现归 engine.traders spec」，这部分可接受为接口摘要，但其余 live 实现段不应双写）。

**要求**：由 Lead 指定单一权威并写进两 spec 边界：建议 **traders-live 拥有 9 交易器 + 引擎 live 执行细化**；**abstract-engine 拥有通用生命周期/门链/信号写层/恢复框架**；traders-live 对重复段改为「实现细则见本节 / 引用 abstract §x」或反之，禁止两份独立维护（至少把 O-21/O-6/O-24 与 Observation/Gate0 裁定同步到两份）。

---

### B3（blocking）ObservationSignalService：O-8 与 Lead 裁定/abstract-engine 冲突

**位置**：traders-live §4.10.6 L1263-1276（标题「迁移范围待裁 O-8」，L1276「若迁…若不迁…」）、O-8 L1616；abstract-engine §0.1 L38、L71（并集含 `observationSignals`）、§2.3 L254、§12 E8 L478、§12 L977/L980、OQ-M5-1 L1670；active-surface §2（未把 ObservationSignalService 列入 Gate0 剔除表）。

**Lead 裁定 / 事实**：
- 任务卡裁定：**ObservationSignalService 默认关仍属实验级机制，需迁移契约（非 Gate0 剔除服务），显式启用不得 fail-fast**。
- `config/default.json` 实测 **无 `observationSignals` 段**（fourmemeWs/flapWs 均无）→ 缺段即关；显式启用走实验 `config.fourmemeWs.observationSignals.enabled===true`（或 flapWs，经 `_mergedWsConfig` 同键）→ JS `_initializeDataSources` L605-626 构造 `new ObservationSignalService(...)` 并 `await init()`；**构造/init 抛错被 catch → `_observationService=null` + error 日志 `观察信号机制启用失败，本次不启用: ${e.message}`，进程继续启动、交易照跑**（不是 fail-fast）。
- JS 实现已核对：DEFAULTS `{maxPerToken:3, intervalMs:60000, marketCapThreshold:16}`、RANGES、构造校验文案、`init()` 1000/页 range 分页重建、`evaluateCore`（bought/cap/conditions/interval/trigger/rating/index，`marketCap > threshold` 严格）、`_save`（`signalType:'OBSERVE', action:'hold', confidence:null`、metadata.observation 六键、`trendFactors: buildFactorValuesForTimeSeries(factors)`、`validate()` 失败 throw、不写 execution_status）、挂点 `_onFactorsUpdated` 买腿分支（未 bought、不在 buying）在叙事触发检查后、`_scheduleDebouncedBuy` 前同步直调不 await、`evaluate(token,factors,tick.timestamp)`、BacktestEngine 零接线、stop 未清 `_observationService`（实例随引擎丢弃）。

**要求**：删除 O-8 待裁与「不迁」选项；在 §4.10.6 明确为**在范围内迁移**（默认关；缺段/false 零行为零调用；显式 true 按上述完整契约运行；构造/init 失败仅告警禁用不拒启；测试需含配置非法被 catch 后交易继续的用例）；同步修订 abstract-engine §0.1/§2.3/§12/OQ-M5-1（及 active-surface 说明）消除 E8「observationSignals enabled:true → fail-fast」冲突。

---

### B4（blocking）停用/不迁清单与 Gate 0 fail-fast 契约未按 abstract-engine/Backtest §2.7 锁定

**位置**：traders-live §0.2 L37-45；§4.8.1 L765（BAW 第三形态）、§4.8.9 L1020（gang 手工卖拦截）、§4.8.10 L1044（gang 毕业文案）、§4.10.6 L1249/L1255/L1261（gmgnPreBuy/accountHealth/gmgnEntry「不迁处置=无观测/no-op」）、§4.11 L1292（legacy 字段三选一「显式拒启或忽略并告警」）、§7 L1422-1425、O-2/O-3 L1610-1611。

**对照**：abstract-engine §3.6 E1–E9 与 Backtest §2.7（Lead 裁定 B1 硬契约）要求启动前显式 fail-fast（error code + 文案 + violations 顺序，不构造 stub、不静默跳过）：
- E1 `platform==='gang'` 或 `_wsPlatforms()` 含 gang → 拒启；
- E2 `definition.modules.{cheatCheck,actFrontGate,buyPointCheck}` 在场且 `!== 'v2'` → 拒启（先于 resolveModules）；
- E3 任一买腿 `preBuyCheckCondition/repeatBuyCheckCondition/gmgnCheckCondition/cheatCheckCondition` 非空 → 拒启；
- E4 `narrativeCallCondition/narrativeTriggerCondition` 非空 → 拒启（`narrativePrefetchCondition` 见 OQ-M5-4）；
- E5 `config.preBuyCheck` own key 在场 → 拒启；E6 `strategiesConfig.permanentBlockCondition` 非空 → 拒启；
- E7 `config.onlineProfile.enabled===true`（OPB 不迁）→ 建议拒启/待Lead统一；
- E8 `gmgnPreBuy/accountHealthCheck/gmgnEntryCheck` 显式 `enabled:true` → abstract 建议拒启（OQ-M5-1）；Observation 例外按 B3 迁移；
- 另 `gmgnWalletStats` 默认 false（`_gmgnWalletStatsEnabled` 相关段已删/保留纯函数）也应显式声明。
traders-live §4.10.6 目前给出的是「实验配置若启用 → 行为差异=无观测（fail-open 不影响交易）」，§4.11 L1292 仍把 O-3 留作三选一，§7 L1423 对 OPB 只写「构造可移除、无写入」；与 abstract-engine/Backtest §2.7 不一致，且 Lead 明确要求「显式 enabled fail-fast 或接口契约，与 abstract-engine/Backtest §2.7 一致」。

**要求**：在 traders-live 明确采用与 abstract-engine §3.6/Backtest §2.7 同口径的 fail-fast 契约（给出错误码建议 `ENGINE_GATE0_UNSUPPORTED_DEPENDENCY`、扫描顺序、违规集合字段、文案），将 gang/BAW 分支、legacy 字段/配置、Jev v1 modules、`onlineProfile` 与 `gmgnPreBuy/accountHealthCheck/gmgnEntryCheck/gmgnWalletStats` 显式启用全部锁定为 fail-fast（Observation 除外，按 B3）；或由 Lead 明确选择「忽略 + 告警」并登记 divergence（但必须与 abstract-engine OQ-M5-1 同步，不能两份 spec 各说各话）。O-2/O-3 应闭合为裁定结果而非保持 OPEN-QUESTION。

---

### B5（blocking，需 Lead/用户裁定）三处真实双发/丢账目通路 vs「绝不自动重发」铁律

Lead 先行裁定为「按 JS 现状逐位复刻，除非发现真实双发/丢币导致与既定“绝不自动重发”铁律冲突——若冲突请明确列 blocking/需 Lead 用户裁定」。QA 实测以下三处属于**代码级可复现的真实冲突**，spec 不能以「默认复刻」静默闭合，须列入 blocking 并交 Lead/用户裁定：

#### B5.1 O-24 FourMeme 发单回退链（buyTokenAMAP→buyToken / 4→7 参 sell）——真实双买/双卖

**位置**：spec §4.4.6 step 10 / §4.4.7 step 16 / O-24 L1632。
**JS 事实**：`FourMemeDirectTrader.js:709-735` 对 `buyTokenAMAP` 的 `_nonceGuard` 调用包在 `try/catch`，**任意异常**都回退 `buyToken`；`1014-1053` 对 4 参 `sellToken` 的任意最终异常回退 7 参 `sellToken`。而 `_nonceGuard`（`BaseTrader.js:271-294`）自己设计为 fail-closed（取不到 raw / 确认未上链重试一次），重试/回退使用 `increment` 后的 next nonce。
**探针反证**（已跑）：首笔 `buyTokenAMAP`（selector `0x87f27655`）抛 `nonce too low`（无 raw）→ `_nonceGuard` 打日志 `nonce 错误但无法提取首发 raw（无法证明未上链），fail-closed 不重试` 后 throw → catch 回退 `buyToken`（`0xe671499b`）**再广播一笔同 value 的第二笔交易**；4 参 sell（`0x0da74935`）→ 7 参 sell（`0xe63aaf36`）同样发两笔。若首发已入池/已上链而 HTTP 响应丢失或 LB 索引 6s miss，第二笔使用非 next nonce（或 reset 后重取 pending）即可成交 → **双买/双卖**；与 `BaseTrader` 注释「重发=nonce+1 双卖」及「绝不自动重发防双买」铁律直接冲突。
**正确期望（裁定后二选一，须写入 spec + 测试）**：
- (a) 加固（推荐）：回退仅在**明确 ABI/函数不存在/合约不支持**错误（如 `function selector was not recognized` / `CALL_EXCEPTION` 且首个 tx 未广播/未签名）允许；任何广播阶段异常、nonce 守卫 throw、取不到 raw、超时一律**禁止回退重发**，按失败返回并进熔断/冷却；或把回退移到「首次签名/广播之前」预探测 ABI。据此登记 divergence 与 fixture（首笔已接受错误响应丢失 → 仅一笔）。
- (b) 明确风险接受（需用户签字）：保留 JS 逐位复刻，在 spec O-24 写「需用户明确接受双发风险；不得宣称『绝不自动重发』无条件成立」，并登记 `divergence.json`/风险台账。

#### B5.2 O-6 `_receiptViaWssSeen` 无 try/catch（**两 trader 同构**，非仅 Flap）——链上已成交被判失败 → 可再买/丢行

**位置**：spec §4.7.2–§4.7.4（L706-744，尤其 L742）、O-6 L1614（只提 Flap）。
**JS 事实**：`FourMemeDirectTrader.js:270-285` 与 `FlapPortalTrader.js:349-364` 的 `_receiptViaWssSeen` 在 `waitFor` 返回 true 后直接 `await provider.getTransactionReceipt(hash)`，无 try/catch；`_receiptFastPoll`（L244-261/326-343）则 catch 单次 RPC 异常继续轮询。`_awaitReceipt` 的 race 中 wss 路径拒绝即整体 reject，catch 判 `isTimeout` 为假后直接 rethrow（`FourMemeDirectTrader.js:215-218` / `Flap…:299-302`）。
**探针反证**（已跑）：`txSeenSignal.waitFor=true`、首次 `getTransactionReceipt` 抛 `rpc transient boom`、`waitForTransaction` 200ms 后会成功 → `_awaitReceipt` 在 **1ms 内 REJECTED**，不 reset、不回落 fastPoll/waitForTransaction；`signer.reset` 未调用。对买入：`buyToken` 外层 catch 返回 `{success:false,error}`（无 `preflightReject`）→ `_executeBuyLive` `_registerBuyFailure` 并返回失败，**但链上买入可能已成功**，token 仍 monitoring/未 bought，下一轮可再次触发买入（3 次内可重复真实买入）；对卖出：返回失败命中连败/冷却，链上卖出行未落库（丢行/账目失真）。
**正确期望**：要么按 Lead 原则视为**安全冲突**：wss 路径与 fastPoll 同款捕获单次 RPC 异常继续轮询（或捕获后让位 waitForTransaction），只有超时才走原超时逻辑；要么 Lead/用户明确接受「瞬时 RPC 错可把已上链交易判失败」并登记 divergence + 风险；无论哪种，O-6 必须收敛为明确裁定并覆盖**两个 trader**，不可写「默认复刻，请确认」后默认放行。

#### B5.3 O-21 `_liveRecordTrade` 对账 RPC 抛错逃逸——链上成功被当失败 → 可再买/丢行/仓位失联

**位置**：spec §4.8.2 L816-821（「记账失败不改变链上成功语义…二次失败返回 null」）、§5.3 L1349、O-21 L1629。
**JS 事实**：`FourMemeWssTradingEngine.js:1630-1666` `_liveRecordTrade` 只 catch 第一次 `executeTrade`；钳制分支后 `await this._reconcileLiveCash()`（L1656）没有 try/catch，其内部 `await this._trader.getNativeBalance()` 抛异常会直接 reject `_liveRecordTrade`；第二次 `executeTrade` 的 catch 才返回 null。
**探针反证**（已跑）：首次 PM 抛 `Insufficient token balance` → `_reconcileLiveCash` 抛 `RPC timeout during reconcile` → `_liveRecordTrade` **REJECTED**。
**后果（源码路径）**：
- `_executeBuyLive` 的 `await _liveRecordTrade('buy',…)` 在 try 内 → 跳 catch：`_registerBuyFailure(signal,error.message)` 并返回 `{success:false}`；**链上买入已成功但无 Trade 行、PM 未记账、token 未置 bought**，下一 tick 可再买（潜在双买）且连败计数被污染；
- `_executeSellLive` 的 `await _liveRecordTrade('sell',…)` 不在 try 内 → 直接 reject 到 `_executeSell` 外层 catch → 返回 `{success:false, reason}`，**不写冷却/不增连败**；链上已卖出但账本未扣、Trade 行缺失；后续同 token `_getHolding` 仍显示持仓，重试时 `_executeSellLive` 读链上余额 0 → externalDisposal（不双卖，但丢行/账目失真/告警链反复）。
- 若第二次 `executeTrade` 也失败，`_liveRecordTrade` 返回 null 不抛：引擎按成功收口并 markAsBought，但 PM 无 position → 之后 `_executeSell` 在 `_getHolding` 直接返回 `{success:false, reason:'无持仓'}`，该仓位在该进程内**无法被卖腿卖出**（直到重启由 `_loadHoldingsLive` 重放 trade 行恢复）——spec §5.3「fail-open」未说明该落点。
**正确期望**：至少为 `_reconcileLiveCash()` 加 try/catch（不得让记账兜底 RPC 错误逃逸成「交易失败」），并明确「二次 executeTrade 失败返回 null 后」的仓位管理语义（是否补记账/是否允许卖 `_getHolding` 回退链上或标记异常）；若坚持逐位复刻，需 Lead/用户按铁律例外裁决并写入风险/divergence + 双行为 fixture。

---

### B6（blocking）事实性/数值/公式/行为反例错误（会被实现/fixture 当作 oracle）

| 编号 | spec 位置 / 现文 | JS 实测反例 / 源码事实 | 正确期望 |
|---|---|---|---|
| B6.1 | §6.2 L1386：ELON2028 粉尘 `expectedNativeOut ≈1.88e-16` | 实测（onChain 钳小后 `qtySold=1.7684893e-11`，price `1.1327349e-5`，bnbUsd 600）：`Decimal(qty).mul(price).div(600).toNumber() = 3.33871591731095e-19`；按账面 `3e-11` 也仅 `5.66e-19` | 改 `≈3.34e-19`（或写精确 `3.33871591731095e-19`）；仍 `< 1e-4` 命中粉尘门 |
| B6.2 | §4.3 L312：`getNonce('pending')` 返回 `(await base) + _nonceDelta` | JS `FastLegacyNonceManager.js:73-74` 是**调用时先 `const delta = this._nonceDelta` 再 `await`** 返回 `base+delta`；探针：正确实现并发两单 nonce **5,6**；字面按 post-await 读 delta 得 **6,6** 重复 nonce | 改为「同步捕获 `delta = _nonceDelta` 后再 `await _nonceBasePromise`，返回 `base+delta`；`increment` 必须在 `getNonce` 同步捕获之后、任何 `await` 之前」 |
| B6.3 | §5.3 L1353 & §4.8.10 L1046：watcher 初始化失败/无 watcher「原内盘不自动卖；人工」 | JS：catch 后 watcher=null、`_externalManagedTokens` 空 → 旧卖腿不被抑制（`_evaluateSellPath`/`_emitSellSignal` 门 `.has` 为 false），毕业票仍可由 `_executeSellLive` `_ensurePcsTrader()` PCS 自动卖；external spec EOQ-2 已登记 | 改「初始化失败=不接管/不抑制，旧自动卖腿与毕业 PCS 自动路由仍生效；仅告警」并按 EOQ-2 处理是否修（当前 spec 与 JS 相反） |
| B6.4 | §4.8.6 L901/L902：`qtySold = … ?? Number(qtyBefore)*sellPct`；`legProceedsUsd = … : qtySold*sellPrice` | JS `4592`：`new Decimal(qtyBefore).mul(sellPct).toNumber()`；`4595-4597`：`new Decimal(qtySold).mul(sellPrice).toNumber()`（Decimal 运算后 toNumber，非 f64 直接乘） | 按 JS 原表达式书写（Decimal 域），否则边缘数值尾差与对拍可复现差异 |
| B6.5 | §5.3 L1346：「买入/卖出余额差读零…引擎按信号价估算兜底」 | 卖出 `_executeSellLive:5095-5104` 仅当 `parseFloat(actualReceived)` 非有限或 `<=0` 才回落估算；若 `_settleBalanceRead` 预算耗尽仍回 `after==bnbBefore`，trader 返回 `actualReceived=formatEther(0+gasCost)=gasCost`（>0）→ **引擎记录纯 gas 为实收，不触发估算兜底**（买入则 `actualAmountOut=0`→parseFloat 0→估算；两者不同） | 修正为逐交易器语义：买入 diff=0 → 引擎估算兜底；卖出预算耗尽（after==before）→ 记录 gasCost（JS 现状 quirk，需明确并登记是否修复/裁定） |
| B6.6 | §4.10.2 L1217：decrypt 2/3 段外「其它 → throw `无效的加密数据格式`」 | JS `CryptoUtils.js:87/101`：`无效的加密数据格式` 在 try 内 throw 后被外层 catch 捕获并重抛 **`数据解密失败`**；探针 `a:b:c:d`/`zz:zz:zz` 对外均 `数据解密失败` | 改为「内部先判 `无效的加密数据格式`，但对外 catch 统一抛 `数据解密失败`（日志保留内层）；fixture 断言最终 message」 |
| B6.7 | §2.1 L119 示例「`gmgnEntry` 键恒写默认值」 | 引擎无 `gmgnEntry` metadata 键：仅 `gmgnEntryObs`（enabled 时买成点写）；默认关不写任何 gmgnEntry metadata；FA 默认投影是 `gmgnEntryChecked/Present/Smart/Whale/Renowned` 五键 | 删除/改为正确示例（如 FA 默认投影五键；或「`gmgnEntryObs` 默认不写键」） |
| B6.8 | §4.2.1/§4.2.6 BaseTrader 直接构造/`initProvider` | JS `BaseTrader.js:93` `initProvider` 调 `this.log(...)`，但 BaseTrader 未定义 `log`（仅子类定义）→ 探针 `new BaseTrader({network:{rpcUrl}})` throw `Failed to initialize provider: this.log is not a function`；gas 等方法也调用 `this.log` | spec 须注明该 JS quirk（BaseTrader 为事实抽象，不可直接实例化；Rust 测试/实现需明确 Logger 注入或复刻错误），否则 BaseTrader 默认值 fixture 无法照 spec 构造 |
| B6.9 | §4.4.1 L336-337 常量表 & L344-345 注释 | 探针：`0x0da74935` = **`sellToken(uint256,address,uint256,uint256)`**（4 参卖），不是 buyToken；`0x0240f3d2` 不在 v1PlatformAbi 任一 selector 中（v1 selectors `0x01966256/0x3da68762/0xff1e13ae/0x3deec419/0x7f0d7ce8/0x230bf0ac/0x9b911b5e/0x7ad3e026`）；实际买 `buyTokenAMAP=0x87f27655`、`buyToken=0xe671499b`、7 参卖 `0xe63aaf36` | 明确写「这两个 `*PurchaseMethodId` 常量仅存档/未参与编码且注释有误；编码一律由 ABI 计算；列出实测 selector 供 fixture 锁定」，避免实现者手抄常量 |
| B6.10 | §4.5.3 L493-494 `_evaluateBuyTax`「字段缺失/非法 fail-closed」 | 探针：`{[12]:null,[13]:0}` 与 `tokenState=null` → `Number(null)=0` → **`allowed:true`**；`{buyTaxRate:null}` → `rawBuy=null??[12]=undefined` → 拒 | 注明 JS null→0 quirk（正常 ethers 解码不会给 null；fixture 若要覆盖须按 JS 实值；是否收紧需 Lead 裁定/divergence） |
| B6.11 | §6.2 L1384：妹珠 `_estimateBuyTokenOut(0.004, 4.7209e-6, 719.655) ≈ 609,777` | 实测按该入参 = **609760.8506852507**；按测试精确常量 `4.7209265e-6/719.6552834306269` = **609757.6680599683**（609,777 来自测试头注释近似） | 改为精确值或写「≈6.1e5」，fixture 以精确入参/输出录制为准 |
| B6.12 | §4.10.6 L1247：`dev{8 键}` | 探针 `extractGmgnPreBuySummary`：`dev` 恰 **7 键**（creatorAddress/creatorTokenStatus/creatorOpenCount/issuerTokenCount/twitterDelPostTokenCount/fundFrom/top10HolderRate）；stat 15、walletTags 10、link 3 | 改 `dev{7 键}` |
| B6.13 | §4.10.3 L1229：「PUT 同校验」 | `executors.routes.js` PUT 只校验 `address` 非空时正则与 `reserve_native` 非负；**不校验 `name` 必填/非空、不校验 `auth_token` 必填 string**（空串/缺省不修改） | 写清 POST/PUT 各自校验表（PUT 不要求 name/auth_token） |
| B6.14 | §8.1 L140、§8.1 L1470：「新增外部依赖需 Lead 批（O-20）」 | O-20 是 `qtySold.toFixed(18)` 大数边界；依赖批准是 O-15 | 改为 O-15 |

> 说明：B6.1/B6.2/B6.3/B6.4/B6.5 会直接改变 fixture 期望或并发正确性，属 blocking；B6.6–B6.14 为事实/契约修正，也应在派实现前一并改掉。

---

### B7（blocking）测试锚/基线红清单不完整（含实测漏项）

**位置**：§6.3 L1406、§9.3 L1556-1603、O-9 L1617、O-19 L1627。

**实测反例**：
1. **`_test_experiment_instance_lock.cjs` 已存在且通过**：19 pass / 0 fail（RC=0），覆盖抢锁/活持有者/死 pid/pid 复用/损坏锁/拒启不动状态/main 接线、run-engine 锁拒启/优雅释放；spec L1406 写「未在 `_test` 清单单列？检查 test 列表无 instance_lock 专测」与 L1603 把它列入「未单独测试/需新增 fixture」**事实错误**。
2. **`_test_latency_trace.cjs` 已存在且通过**：27 过 / 0 fail，覆盖 noteTick/noteFire/begin/mark/markActive/attachSignalId/finish/summarize/reset/旧句柄；spec §4.8.8 详述 latencyTrace 但 §9.3 完全未列该锚，§9.1 也未单列 `core::latency_trace::tests`。
3. **`_test_fa_prefilter.cjs` 40 断言绿**（FA 侧 preFilter 行为），可补入 §9.3 作为 `_test_live_prefilter_parity` 的配套锚（M1 归属但与本 spec §4.10.5 相关）。
4. **第 5 个 M5 相关基线红漏列**：`node test/_test_graduated_pcs_routing.cjs` → 前 24 条 ✓ 后 `CRASH TypeError: Cannot read properties of undefined (reading 'getToken') at _executeManualSell (FourMemeWssTradingEngine.js:5513)`（测试桩未构造 `_tokenPool`）；external-market spec §1.2 已记录为基线红，traders-live §9.3 的「4 基线红」漏掉本 spec 直接覆盖的毕业 PCS 路由/手工卖路径测试。
5. spec 声明的 4 个基线红经重放**全部真实且原因与 §9.3 描述一致**（`live_buy_amount_denomination` 15/1 文案过期、`manual_trade_queue` 在 `[6]` 手工买成功链失败且 stub 缺 `markBoughtByPointType`、`gmgn_prebuy` 62/1 E9 模板 `v=505` vs 实际 `v=531`、`trader_trades` 22/21 web 路由锁）；但这些红测试**不能被用作实现回归依据**，fixture 不得依赖其源码锁/旧 stub。
**正确期望**：更新 §6.3/§9.3/O-9/O-19：补列已存在的 3 个绿测试与第 5 个红 `_test_graduated_pcs_routing`；明确 QA/研发对 5 个红测试的处置（修 JS 测试桩/文案 vs 登记存量红并用 fixture 替代；如修桩需单列任务，不在本 spec 夹带）；`_test_experiment_instance_lock` 应作为直接 oracle 而非「需新增 fixture（仅需 Rust 等价 fixture）」；补 `_test_latency_trace` 作为 latencyTrace oracle。

---

### B8（blocking）验收 fixture、外部注入面与 Rust 切片缺口

**位置**：§2.2 L123-154；§8.1 L1431-1478；§8.3 L1484-1494；§8.4 L1496-1515；§9.1 L1521-1548。

**缺口（按任务清单逐项）**：
1. **§8.4 小型 fixture 清单不完整**：缺明确的
   - legacy 交易签名/RLP/EIP-155 向量（§8.3 提了「签名/交易 fixture」，§8.4 无文件）；
   - `tx_seen/receipt race`（TxSeenSignal + `_awaitReceipt` fastPoll/wssSeen/timeout/回查/reset/`_receiptViaWssSeen` 异常——含 O-6 行为固化）；
   - 引擎状态机 fixture：`_initializeLiveTrader` 钱包源矩阵（executor/privateKey/互斥/BSC/解密失败/地址不一致/reserve 三级/RPC 优先级/双平台 share/PCS lazy）、`_executeBuyLive` 分支矩阵、`_executeSellLive`（externalDisposal/粉尘/毕业 PCS/ledgerQty/失败熔断）、`_loadHoldingsLive`/`_restoreHeldTokenPoolState`/`_syncHoldings`、`_consumeManualTrades`（TTL/CAS/锁/卡/毕业）、`_liveRecordTrade` 钳制与 O-21；
   - `executors.routes` 与 `manual-trades.routes` 契约 fixture（§9.1 只提「manual-trades.routes fixture」未进 §8.4）；
   - Gate 0 fail-fast 正/反例与 `enabled:true` 默认关服务零调用 spy fixture（若按 B4 锁 fail-fast 则必须有文案/错误码 fixture）；
   - `ObservationSignalService` fixture 必须**无条件**列入（Lead 裁定迁）；当前 §8.4 写「（若迁）」。
   - §8.4 外部 fixture（`external_trailing/external_decoder/chain_configs`）与 external spec §7 重复，应引用而非重列。
2. **mock RPC / local chain 需求不具体**：§8.3 原则对，但需在 spec 写明可脚本化 `ChainRpc` 必须支持：
   - 错误形状注入：`error.info.payload.params[0]`、`error.transaction` string、`error.transaction.serialized`、`already known`、`nonce too low`（有/无 raw）、`nonce 冲突 + poll 12 次全 miss / 第 k 次命中`、通用广播错误（响应丢失但链上已接收）、`waitForTransaction` timeout vs 非 timeout 异常、`getTransactionReceipt` 单次异常/持续 null/status=0、`feeData` 抛错/零价/超上限/亚阈值、`estimateGas` 抛错/0/超 cap、并发读屏障（`_test_exec_parallel_rpc` 等价）；
   - ABI 往返对照：ethers v6 `Interface.encodeFunctionData` 对四.meme buyTokenAMAP/buyToken/sellToken 4/7、Flap 元组（含 bytes permitData）、PCS swapExact*、getTokenV8Safe 解码索引 12/13、approve/tryBuy/trySell；本地回放/本地链仅回放 `eth_call`/签名/广播字节，不要求真实 BSC；
   - `waitForTransaction` 在 fake RPC 的确定性推进（用注入 Clock/scheduler 替代真实 `setTimeout`，避免 `_test_sell_settle_predicate` 类真实 sleep 测试）。
3. **外部注入面缺口**：§2.2 `DbGateway={...}` 未列具体方法/表契约（experiments/executors/strategy_signals/trades/wss_events/experiment_tokens/manual_trade_requests/portfolio_snapshots 的读/写/更新/分页/错误形状/CAS 条件更新）；`WsSubscribe`（L143）与 external spec §6 的 `WsTransport/Timer/Clock/WsClient` traits 重复且过简（删除，引用 external spec）；`Clock` 缺 `now_iso`/ID 生成（TradeSignal UUID、trade id、round ids；应引用 abstract-engine Clock/IdGen）；`Signer/NonceSource` 未锁 EIP-155 chainId 56/legacy type=0 字段（§4.3 有）；`ChainRpc.get_fee_data` 字段形状与 ethers v6 `getFeeData()` 对 BSC 行为需录制确认（§8.3 已提出但未列 fixture）；缺 `ethers.getAddress` 校验和/错误行为映射（O-18）；缺 `process.env`（ANKR/ENCRYPTION_KEY/TELEGRAM）参数化入口约定；缺文件系统/pid/argv/platform/tempdir 注入以测 instance lock（虽已有 JS 进程测试，Rust 需 stub 注入）。
4. **范围缺口（Telegram/ExperimentEventService）**：§0.1 文件清单未列 `src/services/TelegramNotifier.js`（568 行，实际被用面：构造 env 凭证、`setDbManager`、`sendMessage` POST payload(`parse_mode:'Markdown'`, `disable_web_page_preview:true`)/错误语义、`enabled` 判定），也未列 `src/web/services/ExperimentEventService.js`（183 行，被 `_sendSignalNotificationWithFilter` 调用 `createEvent`，写入 `experiment_events`；abstract-engine §5.6 有 `_sendSignalNotificationWithFilter` 但 event 服务内容未展开）。§4.10.4 只锁了 init/alert 包装；需明确这两个文件归属/迁移范围与 fixture，或引用负责 spec。
5. **Rust 切片冲突**：§8.1 把 external 模块放 `richer-engine`（与 B1 冲突）；`observation.rs` 写「若迁(O-8)」须改为在范围内；`instance_lock.rs`/`latency_trace.rs` 与 abstract-engine 切片重叠（需去重/引用）；当前 `rust/crates/richer-engine/Cargo.toml` 仅依赖 `richer-core/serde/serde_json`，实现需加依赖（`richer-fa/strategy/analysis/collector` 及 alloy/tokio/scrypt/AES/base64/hex/bigdecimal 等），O-15 尚未批准；**Decimal 精度：`richer-core::decimal` 现为 `rust_decimal`（28–29 位），不足以承载 external spec EOQ-1 的 60 位字符串**；本 spec 自身 precision 20（preTradeCheck/Flap/引擎/trailing）与 JS Number 字符串化亦需 P0 对照；spec 应引用 external EOQ-1 并把「DecimalSpec 20/60 + jsnum 格式化」列为 P0 gate，而非仅 §8.1 建议。

---

## 3. 24 条 OQ 逐项核对（相对 Lead 先行裁定）

| OQ | Lead 裁定/现状 | QA 结论（须改/闭合） |
|---|---|---|
| O-1 | 未给裁定；spec 把 `collector.external-market` 塞进 `richer-engine` 并扩展未登记面 | **待 Lead 决**：`ledger.json` 明确 `collector.external-market.crate = richer-collector` / M4；应按 B1 修正归属，再决定 `engine.live-execution`/`web.executors-manual` 拆分/任务卡 |
| O-2 | Lead：停用清单显式 fail-fast 或契约，与 abstract/Backtest §2.7 一致 | **未落地**：按 B4 锁 `platform=gang` fail-fast（E1），标记 BAW 分支不迁不可达 |
| O-3 | 同上 | **未落地**：§4.11 L1292 仍三选一；应与 abstract E2-E6/Backtest §2.7 同口径 fail-fast（legacy 六字段/config/preBuyCheck/permanentBlock/modules v1）并同步 `narrativePrefetchCondition` 口子 |
| O-4 | Lead 一般裁定：按 JS 现状逐位复刻 | **应关闭**：env 兜底不可达=复刻（默认 10 gwei/500000），非待确认 |
| O-5 | 同上 | **应关闭**：`quotePrice` 不设 version、V1 首买按 V2 ABI=复刻；记风险/夹具即可 |
| O-6 | Lead：Flap `_receiptViaWssSeen` 无 try-catch 按 JS 复刻，**除非真实双发/丢币冲突** | **触发例外→需 Lead/用户裁定（B5.2）**：两 trader 同构，探针实测 wss 路径瞬时 RPC 错 1ms reject 并绕过 waitForTransaction 成功；不能默认复刻 |
| O-7 | Lead：外部行情引用 external spec、不得重复定义 | **按 B1 关闭**：删除重复契约/切片/fixture；external spec 已全量迁移（含 pool-discovery 遗留），引用其 EOQ/验收 |
| O-8 | Lead：Observation 默认关仍属实验机制，需迁移契约，显式启用不得 fail-fast | **必须重写（B3）**：删待裁/不迁选项；改在范围内+完整契约+引擎 catch 语义；同步修 abstract L38/L71/L254/L478/L977/L980/L1391/OQ-M5-1 |
| O-9 | 无裁定；spec 事实错误 | **修正事实（B7）+待 Lead 批依赖（见 O-15）**：instance-lock/latency 测试均已存在；Crypto 旧格式/错误包装需 fixture；scrypt/aes 依赖批准 |
| O-10 | Lead：PCS trader 不一致按 JS 逐位复刻 | **应关闭**：按 parity；另注明 `signedTx.wait()` 无超时可能永久挂起/失败返回丢 trade 行（冷却后 onChain=0→externalDisposal，不双卖，但需风险接受/登记；不属本轮阻断） |
| O-11 | Lead：`slippageTolerance=20`/配置以 `config/default.json` 真相 | **应关闭**：spec §4.8.1 表已正确为 20/缺省 5；runbook 文本过期另行更新；不需要裁定 |
| O-12 | Lead 一般裁定：按 JS 现状逐位复刻 | **应关闭**：宽松 `isEvmPlainPrivateKey` 复刻；若要安全加固另立任务/divergence |
| O-13 | Lead：`liveAlerts.enabled=true` 按 default.json 真相 | **应关闭**：实测 true；live-ops 核对 182 环境即可，不再是 spec OQ |
| O-14 | 无裁定；spec 建议复用 `richer-core::jsnum`/Decimal | **需 Lead 决**：与 external EOQ-1 统一 `DecimalSpec 20/60` + JS f64 字符串化；`richer-core::decimal` 现值 28–29 位不足，列为 P0 gate；不能只写「建议」 |
| O-15 | 无裁定；依赖批准（O-20 误引） | **需 Lead 批**：alloy/tokio/scrypt/AES/base64/hex/bigdecimal 等；adapter 放哪（richer-engine vs richer-collector 外部 spec §8.3）统一；修正 §8.1 O-20→O-15 |
| O-16 | Lead：引用 external spec | **按 B1 关闭**：删除 §4.9 watcher/ankr 定义与 O-16，watcher/ankr 的 EOQ 引用 external §9（EOQ-1..15，如 EOQ-2/3/8/9/10/11） |
| O-17 | 无裁定；spec 建议保留可查询/拒绝创建 | **按 O-2 统一**：`richer-engine` Gate0 拒 gang；即使保留 factory 元信息，也必须注明 `'gang'` 注册仅信息/拒建或剔除；需 Lead 确认 `getFactoryInfo` 兼容面 |
| O-18 | 无裁定；spec 指出需对拍 `ethers.getAddress`/checksum/错误 | **需补**：fixture（非法私钥/非 hex/checksum 混合大小写错误文案）+ 修 B6.8 BaseTrader 直接构造 quirk；parity 基准 |
| O-19 | 无裁定；spec 列 4 红 | **需 Lead 决 + 补第 5 红（B7）**：4 红实测吻合；新增 `_test_graduated_pcs_routing`；明确 QA 修 JS 桩/文案还是登记存量红 + fixture 替代 |
| O-20 | Lead 一般 parity；无明确裁定 | **应关闭为 parity**：`qtySold.toFixed(18)` + 大数边界（≥1e21 指数串 parseUnits 失败）按 JS 复刻并 fixture/fail-closed 记录；与 O-21（B5.3）区分 |
| O-21 | Lead：除非真实双发/丢币冲突 | **触发例外→需 Lead/用户裁定（B5.3）**：probe 证实 `_reconcileLiveCash` 抛错逃逸，链上成功被当失败/连败、可再买、丢行；二次失败 null 使仓位 `_getHolding` 无持仓无法卖；须裁定修或风险接受 |
| O-22 | 无裁定；外部 now/eventTs 注入 | **引用 external EOQ-14/§2.7 + Clock 注入**：`eventTsMs || Date.now()`、`_trigger` 的 `now=Date.now()` 语义按 external spec；Rust 统一 Clock 注入并登记观察字段/测试对拍；不阻塞本 spec 主体 |
| O-23 | Lead：reserveNative base 遮蔽按 JS 现状逐位复刻 | **应关闭**：spec L764 已准确描述遮蔽；把 O-23 改为「已裁定 parity，不修；fixture 固化 executor 被 base 遮蔽」，删「请裁定」 |
| O-24 | Lead：fallback 链按 JS 复刻，**除非真实双发/丢币冲突** | **触发例外→需 Lead/用户裁定（B5.1）**：探针证实 buy/sell 两条回退链均发第二笔 tx；不能默认复刻；须明确加固或风险接受 + divergence/fixture |

---

## 4. 非阻断勘误 / 建议（与 blocking 一并修更稳）

1. §4.9.4 L1137 `addSubscription` 若保留（不建议）须补「复用已有 sub、忽略新 params」quirk 与 EOQ-9；按 B1 删除则忽略。
2. §4.8.10 L1072 7 抑制点名称建议写全（`_scanBurstCooldown` / `_scanStalledSellLegs` / `_scanHoldingsStopLoss` + 3 门 + 全清 disarm），现文只写「持仓兜底扫描/断流扫描」漏 burst 名。
3. §5.1 L1318 回撤策略补 `prevPeak === ''` 视为无峰、`peak='0'`/`NaN`/`Infinity` quirk 与 `triggeredAt` 残留（或直接引 external spec §4.6/§4.7）。
4. §5.1 L1303 Flap `expectedOutRaw = floor? toFixed(0)` 去掉「floor?」，明确 decimal.js 默认 precision 20 ROUND_HALF_UP。
5. §5.1 L1310/L1311 参数汇总与 §4.8.1 表一致；建议把 `buyCircuitBreakerFailures` 缺省 3 与 `dustCloseValueBnb` 仅 fourmemeWs 列写进同表注释（现已写，保持）。
6. §4.4.8 `getTokenDecimals` JS 实际返回 `await decimals()`（ethers v6 uint8 为 BigInt）— spec 写「成功返回数值」，建议明确返回类型（或照源码返回 Result/BigInt）。
7. §4.5.2 `validate()` 文案「无 rpcUrl→throw」实际在 try 内抛后返回 `{valid:false,error}`；建议统一写成「内部 throw，经 catch 返回 `{valid:false,error}`」（四.meme `validate` 同款），避免实现者外抛。
8. §4.6.4 PCS `buyToken` 措辞「失败转 `{success:false…}`」：仅 `_buyTokenInternal` catch；`_assertDecimals18` 失败实际抛到 `buyToken` 调用方（无外层 catch）；修正语义（引擎当前不走 PCS 买，但 fixture/独立调用需一致）。
9. §4.8.1 L764 / §4.8.10 L1048：将已裁定项（O-23/O-6/O-10 等）标注「Lead 裁定：parity」，并把仍待裁（O-24/O-21/O-6 例外）显式列在 blocking，不要把已裁项继续写成「请裁定」增加噪音。
10. §4.8.2 `_fetchBnbUsdOnce` 日志 module 名、§4.8.6 各日志 module 名（`_executeBuyLive`/`_executeSellLive`/`_executeSell`/`GraduatedPcs`/`ExternalMarket`/`LiveAlert`/`SyncHoldings`）建议在 fixture 的观察字段中固定，便于 QA 日志归因（abstract-engine §13 已要求日志 taxonomy）。
11. §4.10.2 `CryptoUtils` 构造 `dotenv.config({path:'../../config/.env'})` 相对模块路径、以及 `generateKey()` 仅内存临时密钥导致既有密文不可解（未设置 ENCRYPTION_KEY 的启动风险）建议在 spec 风险条注明。
12. §9.1 的 `traders::gas::tests` 对应模块在 §8.1 未列 `gas.rs`（可合入 base/config，建议对齐命名）；`traders::factory`/`traders::it` 测试建议补列。
13. §9.2/§9.3 引用的 `test-matrix.json` 检查：`_test_gang_baw_trader.cjs` 属 excluded-candidate（不迁）无需重放；`_test_gmgn_wallet_stats_*`、`_test_gang_live_wiring` 等已确认排除/绿，建议在 §9.3 排除表点一句避免 QA 重复跑。
14. §4.10.6 `GmgnPreBuy/GmgnEntry/AccountHealth` 的 `_classify`/`detail`/错误 message 细节（如 `user_info_timeout`/`tweet_detail_timeout`/`tweet_detail_error`、`detail` 字段）未完整列出；若按 B4 改为 fail-fast 则仅需默认关零调用断言；若保留契约则补 detail/字段形状。
15. `config/default.json` 中 `fourmemeWs.gmgnWalletStats` 存在且 `enabled:false`，spec §0.2/§4.10.6 未给其配置段表；若需接口契约/显式 enabled 处置，补一行与 B4 统一。
16. §4.10.6 Observation 配置非法时应落入引擎 catch（`观察信号机制启用失败，本次不启用: ...`）而非启动失败；Rust 需明确日志模块/文案（当前 spec 只写服务构造 throw + 引擎 catch）。

---

## 5. 未决风险（供 Lead 决策跟踪）

1. **安全例外裁定**（B5）：O-24 / O-6 / O-21 若选 parity，将保留真实双发/丢行路径；若选加固，需新增 divergence、双行为 fixture 与用户确认（尤其 O-24 回退条件收紧会影响真实 V1/4→7 参兼容性，需验证链上仍正常）。
2. **跨 spec 权威与依赖**：external-market（M4/richer-collector）与 abstract-engine（M5/richer-engine）的边界/Decimal/注入 trait 未冻结；`richer-core::decimal` 当前不支持 60 位精度，external 与 traders 的 Decimal 20/60 对拍均受影响。
3. **依赖批准**（O-15）：alloy/tokio/WS/scrypt/AES/base64/hex/bigdecimal 未批前无法落地 mock/production adapter；`richer-engine` 当前 Cargo 依赖仅 core/serde。
4. **Live 实盘验收**：runbook 仍写 `slippageTolerance` 默认 5%（实际 default.json 20%），且 L7 毕业处置文案与当前「毕业票自动走 PCS / 外盘回撤接管」实现存在语义漂移；建议 M5 实现完成后按 runbook §4b 在 182 核验 5 项启动日志与实盘 smoke，不在本地跑重查询/真实交易。
5. **fixture 规模**：引擎 live 状态机 + mock RPC 回放若全部录制，需按 `fixture-index.json` 规则区分小 fixture 进 git 与大 fixture 182+sha256；建议先落纯函数/交易器小 fixture 与状态机逻辑夹具，再录 182 RPC 回放。

---

## 6. 放行条件（建议）

`traders-live.md` 判为 **NEEDS-FIX**。进入 rust-dev / fixture 录制前须完成并由 Lead 签字：

1. **B1/B2**：删除与 external-market 的重复定义并按 Lead 指示引用；修正 crate/ledger 归属（`richer-collector` vs `richer-engine`）与 init-failure 语义；与 abstract-engine 明确唯一权威边界并同步 Gate0/Observation/O-21。
2. **B3**：按 Lead 裁定把 ObservationSignalService 改为「默认关、在范围内迁移契约、显式启用不得 fail-fast（构造/init 失败仅告警禁用）」并同步 abstract-engine/active-surface。
3. **B4**：与 abstract-engine §3.6/Backtest §2.7 对齐 Gate 0 fail-fast（gang/Jev v1/legacy 字段/config/permanentBlock/默认关服务显式 enabled；Observation 例外），闭合 O-2/O-3。
4. **B5**：Lead/用户对 O-24、O-6、O-21 三处安全例外明确裁定（加固或明确风险接受 + divergence + 双行为 fixture）；同步在 spec 写清，不可仅「默认复刻」。
5. **B6/B7**：修正数值/公式/行为反例（ELON2028 expectedNativeOut、FastLegacyNonceManager delta、init-failure 语义、Decimal 表达式、Crypto 错误、gmgnEntry 示例、BaseTrader log、selector 常量、tax null、妹珠、dev 键数、PUT 校验、O-20→O-15）；更新测试锚（instance lock/latency/fa_prefilter + 第 5 个基线红 `_test_graduated_pcs_routing`）与 5 红处置。
6. **B8**：补全 §8.4 fixture 清单（含 Observation 无条件、legacy 签名、receipt race、引擎状态机、routes、Gate0）、可脚本化 mock RPC 契约、外部注入面（DbGateway/Clock-ID/Telegram/ExperimentEventService）与 Rust 切片/Decimal/依赖批准门项。
7. **OQ 清理**：把 Lead 已裁项（O-4/O-5/O-10/O-11/O-12/O-13/O-23 等）在 spec 中标记闭合，把 O-1/O-14/O-15/O-17/O-18/O-19/O-20/O-22 写明待决/默认与负责人，避免 spec 与裁定不一致。

> 修复后建议做一次针对性复审：重点核对 B1 删除/引用后的章节、B3/B4 的 fail-fast 与 Observation 文本、B5 裁定结果与测试、B6 数值/公式修正、B7 测试锚清单；交易器与引擎主体（§1 已核对一致部分）无需重新逐行审。

---

## 7. 附：本次命令/证据索引（可复现）

- 39 测试重放：`node test/_test_<name>.cjs`（35 绿 + 4 红，名称/断言数与 §9.3 相同）；补充：`_test_experiment_instance_lock.cjs`（19/0）、`_test_latency_trace.cjs`（27/0）、`_test_fa_prefilter.cjs`（40/0）、`_test_graduated_pcs_routing.cjs`（24 过→CRASH TypeError `_tokenPool` @引擎 L5513）。
- 配置探针：`node -e 'const c=require("./config/default.json"); ...'`（见 §0.3）。
- preTradeCheck/ABI/PCS/Flap/FA/Executor/Crypto/Gas 探针脚本：零 DB `node -`（结果见 §0.2）；关键 JS 行号：`preTradeCheck.js:37-75`、`BaseTrader.js:93/161-294/307-375/384-518`、`FourMemeDirectTrader.js:270-285/547-612/617-783/788-1103/709-735/1014-1053`、`FlapPortalTrader.js:195-278/349-364/371-508/516-645/652-810/819-945`、`PancakeSwapV2Trader.js:401-543/643-913/922-1305/1306-1454`、`FourMemeWssTradingEngine.js:1418-1549/1630-1666/4547-4705/4769-5202/5214-5588/5658-5965/6242-6288/6527-6703`、`external-market-watcher.js:95-190/202-476`、`ankr-ws-client.js:149-167/270-373`、`CryptoUtils.js:55-102`、`ExecutorService.js:16-164`、`executors.routes.js:1-123`、`manual-trades.routes.js:1-254`。
- 规格对比：`docs/rust-migration/specs/richer-collector/external-market.md` §0.1/§0.2/§2.4/§2.5/§2.7/§4/§7/§8/§9/§10；`abstract-engine-mechanisms.md` §0.1/§2.3/§3.6/§5.6/§7.3/§8.2/§8.4/§9.6/§12/§16/§17。
