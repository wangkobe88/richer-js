# QA 独立验证报告：M5 `richer-engine` live 执行 / 手工队列 / live 恢复切片 + M5-T9 harness 骨架

> **复验 2 更新（`a0e2144d`）：本片验收 PASS（首轮 B1–B4 全部 CLOSED；无新 blocking）；完整 M5 仍未完成。首轮 §0 的 FAIL 判定保留为历史记录，最新结论与证据见文末 §7。**

- 验证对象：`588bf5165fa1daf2c73ba4d00c408fce1a575fbc` `feat(rust-engine): M5 live execution/manual queue/live recovery slice + M5-T9 harness skeleton (394 tests)`（父提交 `876234c5`）
- 隔离方式：`git archive 588bf516 | tar -x -C /tmp/qa-m5-live-snap`（未触碰工作树；不提交、不改代码/spec/fixtures；本报告为唯一新增文件）。临时 QA 探针只放在 `/tmp/qa-m5-live-snap/rust/crates/richer-engine/tests/zz_qa_probe*.rs`，跑完已删除。
- 规格基线（快照内实测 sha256）：
  - `specs/richer-engine/abstract-engine-mechanisms.md`（r5/current）`fd138dc2d9093c143e0627b852b091903ef925a6d5884c94bec81d5599181dff`
  - `specs/richer-engine/traders-live.md`（r3）`c3caf31b46be2fe19f08dd806876c0fc34804f1cbe88850dad8ad4b5928705d1`
  - `specs/richer-collector/external-market.md`（r4）`c8e653cd2e4c95f5abb99dafa3a21577f9a525c0973811c547fbe29a3e225ecc`
- JS 基线：`git show 588bf516:<path>` 抽取的 `FourMemeWssTradingEngine.js`（6703 行）、`AbstractTradingEngine.js`（3482 行）、`FlapWssTradingEngine.js`、`Trade.js`、`PortfolioManager.js`、`ExperimentDataService.js`、`BaseTrader.js`、`token-pool.js`、`FourMemeFactorAggregator.js`（只读 /tmp，零 DB）。
- 审阅范围：本提交新增/修改的全部 28 文件（`abstract/{live,manual,recover,external,intervals,buy_path,signals,lifecycle,virtual}.rs`、`engine/fourmeme.rs`、`traits.rs`、`support/crypto.rs`、`tests/m5_live_*`、`tests/fixture_runner.rs`、`tests/m5_orchestration_*`、`rust/fixtures/engine/**`）。

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| **本切片（live 执行 / 手工队列 / live 恢复 / N1-N3 / harness 骨架）** | **FAIL（窄口，B1–B4）** | 主功能面与大多数边界独立验证与 JS/spec 一致（§2），但存在 **1 项高阻断（live 信号行 pending 时 trade 行先落库 + 假 SignalRowLost，直接违背 LAT-11/§4.8.5/§4.8.8 且真实 DB FK 会永久丢 trade 行）**，另 3 项契约级阻断（非 PCS `traderOverride` 路由选项、`Failed to set wallet:` 二次包装、`stop()` 未清 DIV-M4-001 degraded/retry 状态） |
| **完整 M5** | **未完成** | 真实生产 bridge/adapter（`traders::ITrader`→`traits::Trader` 无桥、`TraderFactory`/`WalletDecryptor`/`ExecutorRepo`/`ManualTradeStore`/DB reps/collector 构造/CLI 入口）、`TxSeenSignal`/logger 注入、M5-T9 JS oracle 录制与覆盖差集门（29/7/119/490）、`trendFactors`/`preBuy` 冻结（OQ-M5-16）均未完成；不得宣称完整 M5 通过。本提交对「M5-T9 为骨架 / JS 录制未做 / 真实 adapter 未落」的表述是明确诚实的（`lib.rs:17-22`、`fixture_runner.rs:1-9`） |

---

## 1. 构建 / 测试 / 静态门证据

| 项目 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-engine --offline`（快照内，`CARGO_BUILD_JOBS=2`） | **394 passed / 0 failed / 0 ignored**；**0 warning** | `/tmp/qa-m5-live-test.log`（`grep -i warning` 0 行；退出码 0） |
| `cargo check --workspace --all-targets --offline` | rc=0；仅既有 `richer-config` manifest `unused dependency richer-core`（非本提交引入） | `/tmp/qa-m5-live-wscheck.log` |
| `cargo test --workspace --offline --no-fail-fast` | **1369 passed / 0 failed / 3 ignored**（原始日志 1374 passed 含临时 5 条 QA 探针；已扣减），168 个 test result 全 ok | `/tmp/qa-m5-live-wstest.log`（`EXIT=0`） |
| 新增测试数 | 69 条（`m5_live_buy 14 + m5_live_manual 16 + m5_live_misc 3 + m5_live_recover 7 + m5_live_sell 13 + m5_live_wallet 13 + fixture_runner 3`；另 `m5_orchestration_external` +1 = 70 处 `#[test]` 新增） | diff 统计 |
| 静态门（生产 `src`） | 0 命中：`unwrap/expect/panic!/unreachable!/SystemTime/Date::now/.round()/unsafe/todo!/unimplemented!/dbg!/println!/std::fs/std::process/std::env/std::time/reqwest/tokio/rand/chrono/thread::sleep` | `m5_static_guard` 通过 + 自写 Python 逐行扫（仅 `RandomSource` 标识符误匹配，非命中） |
| 新外部依赖 | **无**（`git diff 876234c5 588bf516 -- rust/Cargo.lock rust/Cargo.toml rust/crates/*/Cargo.toml` 为空） | 依赖面零变化 |
| 零 DB/网络/墙钟（纯逻辑） | 通过：全部外部效果走 `EnginePorts` traits；测试全部 fake；`live.rs`/`manual.rs`/`recover.rs`/`external.rs` 无直接 IO/时钟 | 静态扫描 + 测试 |
| fixture sha256 | 独立 `shasum -a 256` 与 `rust/fixtures/engine/index.json` 两项完全一致（`c6c6c86c…`、`62bbdc34…`） | 手工核对 |
| Node oracle 探针 | `new Date(null).getTime()=0`；`(0.4).toFixed(18)="400000000000000022"`；`(0.3).toExponential(4)="3.0000e-1"` | 与 Rust 测试期望（`m5_live_sell.rs:166`、`m5_live_buy.rs:118`）一致 |

---

## 2. 独立确认通过的面（未发现阻断）

- **initialize_live_trader（traders-live §4.8.1）**：钱包双源互斥与缺失文案、executor 加载/不存在/DB 错误/区块链不符/解密失败文案、config 私钥解密失败文案、地址一致 lower 比较与两种后缀、N1/O-23 executor reserve 三 shape（无 live / live 含 reserveNative / live 缺键）、RPC 三级（`ANKR_HTTP_RPC_URL` > `ANKR_API_KEY` > `ANKR_WS_URL` 正则键 > 公共节点）、`traderConfig` 全透传（blockchain/chain/network/gasStrategy/gasBid*/maxTaxBps）、per-platform map 未知平台 fail-closed、双平台 setWallet+shareSignerFrom/单平台不 share、`txWaitTimeoutMs`、prefetch、BNB/USD 锚定、日志文案——核心逻辑均逐条核对通过（除 B3 错误包装与下方接口缺口）。
- **live_trader_key_for / platform_for_token / ensure_pcs_trader**：单 trader 直返、双平台 tokenPool→FA 顺序、未知平台 `platform=null` 文案与拒绝、PCS 懒加载单例、`rpcUrl`/privateKey 复用、`shareSignerFrom` 单 nonce、错误路径不残留 `pcs_trader`。
- **execute_buy_live（`live.rs:991-1367`）**：`_buyAmountFor`（manualAmountBnb/cards/quota）、卡账本 before/after、持仓上限只拦新开、LAT-6 预取命中/过期/epoch/token mismatch、链上余额门含 reserve、`parseEther`、expectedTokenOut 缺失方向、preflightReject 不计熔断、失败每次 WARN、receipt 解析失败估算与无效早退、PM 记账 fee=0/DIV-003 对账隔离/二次失败告警、Trade 行与 `LIVE_TRADE_ROW_LOST` 只留痕不抛、卡/轮账本/连败清零、外层 catch 计连败与 `tradeAmount`/余额/持仓早退不计数——与 JS/规格一致。
- **execute_sell_live / _closeDustPosition / _executeSell live 收口**：externalDisposal 先于粉尘且不计连败（长冷却+告警）、链上余额钳制与 `toFixed(18)` 精度怪癖、0 余额 externalDisposal、预期所得严格 `<` 粉尘线/显式 0 关/缺锚 fail-open/部分腿整仓清账、`parseUnits` 异常早退不进冷却、trader 抛异常转失败进连败、熔断 5 次 30min 告警、成功清冷却/连败、`ledgerQty` 全清用账面 Decimal 原值、`legProceedsUsd` Decimal 原式、实收估算、尘埃关闭告警文案、卡/轮/全清 sold+clearBuyState+external disarm、PCS 路由与 options 取 `gradInfo.quoteToken`（FA/DB 补全）、毕业手工卖四参 override——检查通过（除 B2 非 PCS override 场景）。
- **live_record_trade（DIV-M5-LIVE-003）**：纯函数与 engine 包装均永不抛；1e-9 边界钳制/不钳；对账异常隔离、log+alert、重试；二次失败告警并继续落 Trade/卡/轮/持仓；不判失败、不计连败、不重买/重卖；`m5_traders_div_safety`、`m5_live_buy::live_record_trade_*`、`m5_live_sell::sell_record_trade_*` 断言 payload/顺序/告警/l字符，不止调用次数。
- **live 恢复（`recover.rs:452-635`）**：trades 升序稳定排序、跳过 !success、fee 0.001、卡账本重放独立于 qty/price 门（0 删/缺失跳过）、book 加权成本与卖出比例摊减、链上 balanceOf 对账（0 跳过告警 / >1% 告警 / 失败用账面）、`reconcile_live_cash`（rate≤0 不查、native 错误上抛、cash=max(0,native-reserve)×rate）、空仓恒日志、`setInitialPositions`、`restore_held_token_pool_state`（单平台回落/双平台缺列不冒充/锚点/平台）、恢复末尾 `register_graduated_holdings_for_external_market` 不被 watcher 门控（DIV-M4-001）、`dexPool/quoteToken` 从 DB payload 补全并 arm 传参（DIV-M4-002）——通过（含测试断言顺序/字段）。
- **外盘接线/尾部闭环（本提交改动部分）**：`live_graduated_info` 全分支（FA quote 短路、FA graduated+quote null 查 DB、DB 空仍 graduated=true、FA false 不信、DB 错回退）、`external_trailing_exit_success_sells_and_disarms` 成功卖→清仓→disarm→unwatch 闭环、`retry_external_market_watcher` 失败保留 managed/成功 rearm、毕业 degraded 不跳过、显式 disabled 不接管。
- **N1/N2/N3**：`EnginePullTicks` 单 collector 取首个、多 collector 按平台匹配、未知/不匹配返回 Null（不跨平台回退）；`both_platform_callbacks` 每 collector 独立 platform 标签、flap 才 `has_on_quote_set`、quote_set/backfill 保留；WSS 守护多 collector worst-silent、startTime 回退、自愈/告警/恢复与 `anyLast` 语义均有独立测试。
- **手工队列（`manual.rs`）**：2s 消费守卫（stopped/live 无 trader）、锁镜像刷新失败保留旧镜像并精确日志、列表条件/limit/排序契约、10min TTL 严格 `>`、CAS expired/failed 文案、executing 未超时跳过、买卖互斥留 pending、CAS 抢占（无/错误均不执行）、双 fail-closed 门（无价/不在 pool）、符号三级回退、`_manualTradePriceUsd` 两级回退、cards 拒/卡 sizing/全清 cardTrade/比例卖、手工买显式金额与 cards、信号行 metadata 键序与 confidence 0.9、终态 result/error 形状与 2000 截断、信号保存失败释放 buying、手工卖绕过手动锁、live 0 价允许、毕业 PCS 路由（`traderOverride` 四参、不打印自动路由日志）、请求终态回写与 `ManualTradeRoutes` 共享 store 闭环、`advance_and_fire(2000)` 消费与异常日志——通过（除下方非阻塞差异）。
- **intervals**：liveSync 仅 live 注册（默认 300000 / 配置 5000 测试）、manualTrade 2s virtual+live 注册、externalMarketRetry 仅 watcher 存在或 DIV-M4-001 degraded 注册、回调分派 liveSync→sync_holdings / manualTrade→consume_manual_trades（异常日志）——通过（0 值边界见 §4）。
- **DIV-M5-LIVE-001/002（traders 切片）**：`m5_traders_fourmeme`/`m5_traders_base`/`m5_traders_div_safety` 断言恰 1 次尝试/零回退 ABI/无第二笔广播、WSS 瞬时错回退 waitForTransaction 不 reset/不重发；既有 PASS 未回归。

---

## 3. Blocking 清单（本片 FAIL 依据）

### B1（blocking，高，live 持久化/FK 合约）live 信号行首次 INSERT 失败（pending 150ms retry）时，trade 行先于 signal 行落库并误打 `SignalRowLost`

- **位置**：`rust/crates/richer-engine/src/abstract/live.rs:875-897`（`await_signal_row_ready_for_trade` 只检查 `signal_insert_pending` 并立刻打 error，**不等待 retry 结果**）；`live.rs:1218-1220`（`execute_buy_live_inner` 调 `await_signal_row_ready_for_trade` 后立刻 `live_save_trade_row`）；`live.rs:1574-1576`（sell 同）；`live.rs:1754-1755`（dust 同）；根因在 `signals.rs:304-338`（首次缺省同步执行 + 失败才排 150ms retry）与 `buy_path.rs:1150-1155`/`signals.rs:631-637`（live enqueue 后立即同步执行买/卖）。
- **最小反例（独立探针 PROBE1，实跑）**：live 引擎、`FakeSignalRepo.fail_insert_remaining=1`（第二次重试将成功），`process_signal` 一笔买：
  - 实测输出：`out.success=true trades=1 signals=0 pending=1`；日志含 `信号行异步落库失败（150ms 后重试一次）: insert boom`，随即 `signal 行未落库（trade 行 FK 将失败，交易按成功收口）| SYM signalId=sig-1`；`trades.inserted[0].signal_id = "sig-1"`；再 `advance_and_fire(150)` 后 `signals=1 pending=0`（重试其实成功）。
- **期望（JS/spec）**：
  - JS `FourMemeWssTradingEngine.js:96-104` `_awaitSignalRowReadyForTrade` 先 `await signal._signalRowReady`（该 promise 含 150ms retry），**仅当最终 `r.ok !== true` 才打 `SignalRowLost`**；buy 路径 `L2775` / sell 路径 `L6040` 均把 `_signalRowReady=_enq.ready` 挂到 signal；`_executeBuyLive`/`_executeSellLive`/`_closeDustPosition` 都在 `_liveSaveTradeRow` 前 await 它（L4923、L5147、L5194）。
  - 规格：abstract §7.3.3 step 14 / §7.3.4 step 13 / §8.4 `_closeDustPosition`；traders-live §4.8.5（L910-912）、§4.8.8（L991-1001，L903/L967）。JS 注释明示此等待就是为 `trades.signal_id` 外键（LAT-11）。
- **影响/可观察语义**：真实 DB `trades.signal_id → strategy_signals` FK 下，首次瞬断但重试可成功的场景会先插入 trade 失败 → `LIVE_TRADE_ROW_LOST`（该 trade 行永久丢失、不重试），与 DIV-M5-LIVE-003「链上成功必须落 Trade 行」及 LAT-11 目的直接冲突；并且即使重试成功也会误报 `SignalRowLost` error。同步 trait 模型不能直接 `await`，但应在跑完（或同步完成）retry 后再写 trade，或把 trade 落库挂到 retry 完成回调/延迟队列，且 `SignalRowLost` 只能在最终失败时打。
- **修复建议**：live `enqueue_signal_insert` 失败时把该 signal 标记 pending；trade 行落库前若 pending，要么同步执行一次重试（携带真实结果并只在失败时 log），要么把 trade 行写入挂起到 `flush_deferred_ops`（retry 成功/失败后统一执行）；`await_signal_row_ready_for_trade` 应依据「最终失败」而非「pending」打日志。补测：首败重试成功→无 SignalRowLost、trade 在 signal 之后；双败→SignalRowLost + trade 行可 LOST。

### B2（blocking，中，公共 API 契约）`execute_sell_live` 把任意非 PCS `traderOverride` 当作 PCS 路由并发送 PCS options

- **位置**：`rust/crates/richer-engine/src/abstract/live.rs:1446` `let mut pcs_route = trader_override.is_some();`（L1458 auto 分支也设 true），L1462-1475 `options = Pcs{...}`。
- **最小反例（独立探针 PROBE6，实跑）**：live world，seed holding `0xaaa`（未毕业），直接调 `execute_sell_live(&sig, ..., None, Some(&mut probe_non_pcs_trader))`：
  - 实测：`success=true calls=1 opts=Some(Pcs { slippage: 0.05, quote_address: None, quote_token: None })`。
- **期望（JS/spec）**：abstract §7.3.4 step 7-8 与 traders-live L958/§4.8.6 明确 `trader = traderOverride || null`、`pcsRoute = trader && trader === _pcsTrader`；非 PCS override 必须走 Platform options `{slippageTolerance:_liveSlippagePct, maxGasPrice:_liveMaxGasPriceGwei, minOutRatio:_liveMinOutRatio, expectedNativeOut}`（JS `FourMemeWssTradingEngine.js:5060-5076`）。
- **影响**：当前唯一 override 调用点（手工卖毕业票）传入的恰是 `_pcsTrader`，所以现有手工毕业路径不触发；但 engine 公共方法/四参 `_executeSell`/未来调用方（或外部 override）会把内盘 trader 以 PCS options 调用——丢失滑点/最小锚/gas/maxPrice 参数且 quote 取自 gradInfo，属可观察的错误下单参数。`trader_override` 以 Box 移出后无法按 JS 身份比较，应在 manual 调用侧显式传 `is_pcs`/让 `execute_sell_live` 只在 auto 分支或显式 PCS 标记时走 Pcs。补测非 PCS override 选项形状。

### B3（blocking，低-中，错误文案契约）`initialize_live_trader` 对 `setWallet` / `shareSignerFrom` 错误二次加前缀，生产 `BaseTrader` 路径产生 `Failed to set wallet: Failed to set wallet: …`

- **位置**：`live.rs:540-542`（`set_wallet(...).map_err(|e| format!("Failed to set wallet: {e}"))`）、`live.rs:552-554`（`share_signer_from(...).map_err(|e| format!("shareSignerFrom 失败: {e}"))`）、`live.rs:664-666`。
- **最小反例（独立探针 PROBE3，实跑）**：fake trader `set_wallet` 返回 `"Failed to set wallet: Invalid private key length"`（即生产 `traders::base.rs:203/211` 的真实包装文案）：
  - 实测：`err = Failed to set wallet: Failed to set wallet: Invalid private key length`。
- **期望（JS/spec）**：traders-live L144 明确 `Failed to set wallet: ...` 为 ethers/BaseTrader 单层包装；JS `BaseTrader.js:135-137` 包装一层，引擎 `_initializeLiveTrader` 的 `await trader.setWallet(privateKey)` **不包装**（同理 `await trader.shareSignerFrom(this._trader)` 不包装，源错误为 `shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）`）。
- **影响**：启动失败文案对拍（含 `eng-live-wallet-matrix-*`）会不一致；错误归因误导。修复：engine 直接透传 `e`（或检测已有前缀）并把 `shareSignerFrom 失败: ` 去掉；补一条使用真实 `traders` `ITrader` 错误文案的测试。

### B4（blocking，低，DIV-M4-001 stop 清理契约）`stop()` 未清 `external_market_degraded` / retry 状态

- **位置**：`lifecycle.rs:1498-1505`（清 watcher/enabled/disabled/managed/trailing/watch_info/alerted，**未清** `external_market_degraded`、`external_retry_attempts`、`external_retry_failures`、`external_last_error`、`external_degraded_alerted`；字段定义 `lifecycle.rs:509-522`）。
- **期望（spec）**：traders-live §4.8.10（L1085）：「stop/清理：… 清空 managed/trailing/watchInfo/alerted；不显式清 `_externalWatchPending`；**Rust DIV-M4-001 同时清 degraded/retry 状态**」。
- **最小反例**：live、external 启用但无 watcher 注入 → init 后 `degraded=true, retry_attempts=1, retry_failures=1, last_error=Some("ExternalMarketWatcher 未注入")`；`start()` 后 `stop()` → 上述字段原值保留（`external_market_enabled=false` 但 `degraded` 仍 true，`retry_attempts` 仍 1）。JS 无这些 Rust 新增字段，DIV-M4-001 契约为清空。修复：stop 中重置上述字段（至少 degraded/attempts/failures/last_error/degraded_alerted）。补测。

---

## 4. 非阻塞遗留 / 契约偏差 / 隐藏兜底 / 弱测试

### 4.1 缺失的 live 行为调用与同步模型差异

1. **LAT-8 `_emitSellSignal` 缺 `_prefetchLiveNonce()`**（`sell_path.rs:426-469` 全函数无调用；JS L4353 / abstract §6.4 step 5）。独立探针 PROBE2：live 引擎 `emit_sell_signal` 成功前后 `prefetch_calls` 均 1（应为 2）。仅延迟优化且 `Trader::prefetch_pending_nonce` 默认 no-op，不影响决策；补齐并补断言。
2. **`evaluate_buy_path` finally 未清 `native_balance_prefetch`**（`buy_path.rs:844-851` 只删 buying/清 fire；JS `FourMemeWssTradingEngine.js:3489-3493`、abstract §5.2/finally 明确 token 匹配即置 null）。探针 PROBE5：live gate 拒买后 `native_balance_prefetch=Some(token="0xaaa")` 仍保留；5s 内同 token 下次评估会复用旧余额（epoch 未变时），多数等价但偏离 JS；同时 `_evaluateBuyPath` 早退/拒单会残留槽位。补清并测。
3. **同步执行模型（未登记 DIV）**：
   - 信号行 pending 见 B1（阻断）；其余 `_enqueueSignalInsert`/metadata/status 延迟队列同步化与 JS 事件序大体等价（metadata 串行、status 先等 insert），但 `trade.executed_at`、manual live 状态写先于终态等 DB 操作顺序与 JS 微任务序不同（仅 DB 写入序）。
   - `execute_sell_live` 的 on-chain balance 与 gradInfo 从 JS `Promise.all` 变串行（延迟/读序差异，无结果差）。
   - `_syncHoldings` 同步化：RPC 错误日志 `对账失败: {e}`（tag exp）而非 JS interval catch `live 持仓对账失败: {e}`（`live.rs:1832`）；不影响告警/账本。
   - 手工买 live 的 token status 写变同步（JS 为 fire-and-forget 队列），先于 `_finalizeManualSignal` 落库；virtual 顺序一致。
   - `latencyTrace` 全未埋点：abstract §11.1 明确 `LatencyTracer` 可选（observation_exclude `latencyTrace`），不登记 DIV；但 M5-T9 若录 latency 字段需排除。
   - **`external quote 小写`**：`external.rs:18-25` `norm_non_native` 对 `live_graduated_info` 所有返回值（含 FA `st.quoteToken` 短路）统一 `trim().to_lowercase()`，且 FA quote 为空/零址/NATIVE 时去查 DB；spec external §2.7.3 L677 字面为 `st.graduated && st.quoteToken != null → 短路 {quoteToken: st.quoteToken}`（原样大小写/非 null 即短路），JS L5622-5650 也原样返回 st.quoteToken。测试 `m5_live_sell.rs:365/382`、`m5_orchestration_external.rs:340` 锁 Rust 小写行为。PCS/watcher 内部均 lower 化，实际路由等价；属 spec/JS 原大小写 vs Rust 规范化的**文本不一致**，须 Lead 更新 spec 或登记 DIV（当前 `divergence.json` 仅有 M4-001/002/003，无此条）。同处 `norm_non_native` 多 `.trim()`（JS 无 trim），以及 FA quote 为 `""`/零址时 Rust 改走 DB 而 JS 短路返回原值（实际路由同等 null/native）。
   - **`execute_buy_live` 余额检查 fallback 用 per-token trader**（`live.rs:1056-1067`）而非 JS 固定主 `_trader`（L4815）；双平台同 wallet/provider 下余额相同，但调用目标/脚本序列可观测不同；建议统一用 primary 以贴 spec。
   - **`get_bnb_usd` oracle 回退**（`lifecycle.rs:752-775`，前切片遗留）：collectors v≤0 且 lastKnown 0 时回落 `price_oracle.bnb_usd()`，JS `_getBnbUsd` 只回 lastKnown；仅初始化锚定失败且 oracle 后来可用时产生差异。

### 4.2 接口 / owner 边界（完整 M5 必须收口；本片纯逻辑边界内非阻断）

- **无生产 Trader bridge**：`src/traders` 实现 `ITrader`（`FourMemeDirectTrader`/`FlapPortalTrader`/`PancakeSwapV2Trader`），engine 使用 `traits::Trader`（`BuyTokenOptions`/`BuyTokenResult`…），**crate 内无任何 `impl Trader for …` 与 `impl TraderFactory for traders::TraderFactory`/结果转换**；`live_traders` 只能通过测试 fake 运行。`EnginePorts.live_trader_factory/wallet_decryptor/env/executor_repo/manual_store` 全为注入空位（`lifecycle.rs:340-346`）。属完整 M5 真实 adapter 剩余工作。
- **`traits::Trader` 缺 spec §4.8.1 的两个 hook**：`trader.setLogger(logger, experimentId)` 与 `trader.txSeenSignal = _txSeenSignal`（JS L802-803）在 Rust trait 没有方法/字段，engine 也未构造 `TxSeenSignal`（`txSeenSignal` / `live_tx_receipt_via_wss` 配置仅解析未消费）。`ensure_pcs_trader` 同样未 `setLogger`（spec L1084）。生产 bridge 无法通过现有接口补齐 → 需扩 trait/EnginePorts 或由 factory 捕获；否则 trader 日志不进实验文件、WSS 快回执整段静默关闭。
- **`TraderFactory::create_with_config` 默认方法静默丢配置**：默认 `self.create(kind, rpc_url)` 丢弃 `traderConfig`（gasStrategy/gasBid*/maxTaxBps）；`Trader::prefetch_pending_nonce`/`set_tx_wait_timeout_ms` 默认 no-op。生产 factory/trader 若漏 override 会静默失效（不是已测功能的失败，但违反 fail-loud 精神）；建议默认实现改必填或文档+断言。另 `initialize_live_trader` 用 `create_with_config`、`ensure_pcs_trader` 用 `create`（`create(kind, rpc_url)` 需生产 factory 自行映射 `{network:{rpcUrl}}`），两入口契约需在 adapter 统一。
- **`AlertSink` 与 `_notifyLiveAlert` 形状**：`scans.rs:612-621` 用 `sink.send_message(title, message)` → 生产实现拿不到 `experimentId`，而 JS L1130 发送文本为 `⚠️ [${experimentId}] ${title}\n${message}`；日志 tag 为 `exp:exp-1` 非 `LiveAlert`，失败 warn 文案 `Telegram 告警发送失败` 非 `Telegram 推送失败: ...`。`support::telegram::notify_live_alert` 有正确三参实现但引擎未用。告警内容/模块名可观测不一致（M5-T9 logs 对拍会暴露）；建议 AlertSink 接 expId 或引擎传格式化文本。
- **Logger 模块名普遍以 `exp_tag()` 代替**（external/recover/lifecycle 多数路径 vs traders-live L135 要求固定 module）；`write_token_status` 失败日志用 exp_tag 非 `TokenStatus`（JS `_queueTokenStatusWrite`）。观测面差异。

### 4.3 隐藏兜底 / 吞错 / 错误文案差异

1. **`load_holdings_live` 在 `trade_repo == None` 时静默空恢复**（`recover.rs:454-463` `None => Vec::new()` 无日志；对比 virtual `recover.rs:106-109` 有 `❌ 加载持仓失败: TradeRepo 未注入`）。生产漏注入会打印「live 持仓恢复完成: 0 个代币」照常启动，漏掉全部链上持仓 → 建议 fail-loud（返回 Err / ERROR）。
2. **`manual_store == None` 时 `consume_manual_trades` 静默 return**（`manual.rs:98-100`），且测试 `manual_trade_noop...` 锁此行为；生产漏注入 = 手工命令永不消费且无错误（其他 live 端口缺失均报错）。建议 fail-loud 或至少启动 ERROR。
3. **`reconcile_live_cash` 在 live_traders 空时 `Ok(())` 静默**（`live.rs:729-752`）；JS 无 `_trader` 会 TypeError；仅异常状态可达（恢复阶段已 init），记录即可。
4. **手工 `requested_at=null` 不判过期**（`manual.rs:157-161`）：`parse_date_ms(Null)=None→NaN`，`NaN > TTL` false → 继续执行；JS `new Date(null).getTime()=0`（Node 实测）→ 必过期。探针 PROBE4：`requested_at:null` 的 pending 请求被成功执行（status=success）。DB 该列 NOT NULL 默认 now，风险低；按「缺失≠null」补 `Null→0`。
5. **手工 `finalize_manual_request` 失败传播中止本轮**（`manual.rs:326-330` 用 `?`；JS `.update()` 返回错误被忽略不 throw）。DB 瞬态错时 Rust 返回 Err→interval 记「手工交易消费异常」并跳过本批后续行；JS 静默跳过。另 `expire_or_fail_crashed`/`claim_manual_request` 的 `Err(_)=>false` 与 JS 忽略 error 一致。
6. **手工终态日志 helper 未接线**：`manual.rs:715-718` `finalize_manual_signal_error_log` 定义了 `手工 signal 终态更新失败…` 但 `finalize_manual_signal`（L702-712）直接调 `update_signal_status`（内部 catch 只打通用 `更新信号状态失败: {e}`）；JS `_finalizeManualSignal` 的 catch 文案仅在 `_updateSignalStatus` 本体抛错时触发（正常 supabase error 同样走内部 catch），属低概率异常路径差异，但 helper 应删或接线。
7. **手工终态 error 优先级差异**（`manual.rs:317-323`）：JS `String(result.reason || '未知失败').slice(0,2000)`；Rust 依次 `reason→message→error→未知失败`。如 `TradeOutcome::fail_message("引擎已停止")`（reason None/message Some）Rust 写 "引擎已停止"，JS 写 "未知失败"；空 reason `Some("")` Rust 写空串 JS 写 "未知失败"。多为异常/边界。
8. **`setWallet` 之外错误/日志文本细节**：
   - executor `blockchain` 为 `null` 时 Rust 输出 `执行器区块链不符: undefined（BSC-only）`（`live.rs:463-468`）、JS 模板为 `null`；`wallet` 为空串/0 时 Rust 走「缺 address/privateKey」而非 JS「缺少钱包配置 (config.wallet)」。
   - `shareSignerFrom` 已含 B3 前缀。
   - `fetchBnbUsdOnce` oracle 失败 Rust 打 `BNB/USD 直读失败（沿用缓存 …）: 直读失败`（丢失真实 error），JS 带 `error.message`。
   - `sync_holdings` RPC 失败日志（见 4.1）。
   - `restore_held_token_pool_state` meta 失败 Rust 打 `获取恢复代币元数据失败: {e}`（engine tag）；JS 由 DataService 打 `恢复持仓元数据查询失败:` 并返回 []（无 engine 行）。
   - 卖出熔断告警 reason 缺省 Rust `未知原因` vs JS `未知`（日志行两边均 `未知原因`）。
   - 手工 `save_manual_signal` 失败错误 `保存交易信号失败: {e}`（JS 透传 `tradeSignal.save()` 的原始 `保存交易失败: …`）；B3 同类文案风险。
   - external/sell 日志若干文案与 JS 不全字等（`trigger_external_trailing_exit_sell` 触发日志格式、disarm 计数日志 `🎓 已毕业持仓外盘接管: N 个` vs JS `重启恢复：N 个持仓毕业票已交由外盘行情接管` 且 JS 按毕业数而非 arm 成功数/即使 0 成功也打，均为前切片遗留；M5-T9 观测对拍需处理或 declare observation_exclude）。
9. **外盘 trailing 状态细节（前切片遗留，未改）**：`on_external_market_price` 缺省 `lastEvent.kind="price"` vs JS `null`；`eventTsMs=Some(0)` 被当 0 vs JS `|| Date.now()`；`emit_external_trailing_exit_sell` `pair` 只用 `evt.pair` 未回退 `state.pair`；`external_watch_pending` disarm/stop 语义等（见既有 orchestration 报告 §4.3-5）。`stop()` 未 stop 已注入 watcher? 已 stop。

### 4.4 数据/语义小差（非本提交主路径阻断）

1. **恢复向 FA 多传 `name`**：`recover.rs:335-352` 构造 `TokenInfo.name = raw_api_data.name` 并 `register_token`；JS `_restoreHeldTokenPoolState` 的 `registerToken(options)` 只传 `createdAtMs/totalSupply/symbol/creatorAddress/createTxHash/platform`（无 `name`）。FA `register_token`（`richer-fa/src/lifecycle.rs:86-89`）会写 `state.name`，Rust 恢复后 FA `state.name` 有值、JS 为 undefined（影响 FA encode/任何 name 消费方，不影响本片已知因子）。建议对齐 JS（不传 name）或登记差异。
2. **手工虚拟卖结果字段漂移（前切片遗留、本提交测试锁定）**：JS 手工虚拟卖 `result` 无 `priceUsd/qtySold` → `manual_trade_requests.result` 中两者为 null；Rust `execute_trade` 回填 `price_usd` 且 `execute_sell` 回填 `qty_sold` → `m5_live_manual.rs:395-400/576` 断言 `priceUsd=3.0/qtySold=1.0`。属既有 PASS 报告 §4.3-4 已记录的非阻塞残留，但新测试固化了与 JS 不同的 payload；M5-T9 录制/前端消费需 Lead 裁定。
3. **虚拟执行元数据三键缺失 vs undefined**（前切片遗留）：`execute_sell` 只在 Some 写 `buyPrice/profitPercent/holdDuration`，JS 始终带键（值 undefined，JSON 序列化时丢弃，但严格对象对拍有差）；`execute_buy` 忽略 `signal.buyPrice` 回退（JS `signal.price || signal.buyPrice || 0`）——均既有。
4. **`live_graduated_info` 短路条件文字**见 4.1；`execute_sell_live` `pcs_route` B2。
5. **`live_trader_key_for` 单 trader 不查 token 平台**（`live.rs:343-363`）与 JS `_liveTraderFor` 单元素短路一致（quirk）。
6. **手工 `cards` 非整数/字符串**：`manual.rs` 用 `as i64` 截断，JS `Math.min` 保留 float/string（`cards` 账本 `after` 类型）；DB cards 为整数列，低风险。
7. **`execute_buy_live` cardsN 转 `i64`**（`live.rs:1030-1033`）同源；正常整数无差。

### 4.5 测试质量 / 弱测试 / 覆盖缺口

- **未测 B1 相关**：无 `_liveSaveTradeRow` 失败（`LIVE_TRADE_ROW_LOST`）测试（fake `FakeTradeRepo.fail_insert` 已具备但零使用）；无 `await_signal_row_ready_for_trade` 首败重试成功/双败测试；无「trade 行时序先于 signal row」断言——探针 PROBE1 才暴露。
- **未测 B2/B3/B4**：无非 PCS `traderOverride` 选项测试；无真实 `BaseTrader` 错误文案经 engine 透传测试；无 `stop()` 后 degraded/retry 字段断言。
- **未测 LAT 点**：`emit_sell_signal` prefetch、`evaluate_buy_path` 拒单后 prefetch 清理无断言（PROBE2/PROBE5）。
- **未测/少测**：`manual` live 手工买整链（仅 virtual 买 + live 卖）；`manual` cards 分支 live；`manual` 连续多行含错误行 aborted 行为；`live_load` 双平台缺 platform / snake_case 字段；`execute_sell_live` graduated + external trailing 联调（B4 quote 与 PCS 选项不同源）；`live_save_trade_row` 的 `trade.to_database_format` 错误分支；`sync_holdings` native RPC 错误文案。
- **测试替身自证面**：`FakeLiveTrader` 对 `get_native_balance` 直接同步返回预置队列、`prefetch_pending_nonce` 不做真实 nonce；`FakeGateServices` prepare_ok=false 时 Rust 仍走 BP 门拒（PROBE5 输出 `BP 门拒买（undefined）`），说明 fake 响应路径与真实门层仍有差距（既有报告已指出）；`m5_live_wallet` 的「未知平台」测试使用 `platforms=["gang"]` 验证映射失败，但 Gate0 已在上游拒 gang，路径仅直接调用可达。
- **正面**：核心测试大多断言了 payload/键序/精确文案/调用次数（如 buy/sell metadata、dust reason 前缀、div003 alerts、card sizing、manual 终态 result 键序、N1 取环来源、N2 event 序列、K 流程 `process_signal` 行），远非只断言调用次数。

### 4.6 M5-T9 harness 骨架核查（明确未完成，不能声称覆盖）

- **已做且正确**：`schema=m5-engine-case/v1`、`index.json` sha256 独立校验、`areas/coverage/oracle` 与 case 一致性、`coverage.json` 四段与 fixture 合并结果相等断言、矩阵 universe 尺寸断言（29/7/119/490）、`startup_fail_fast` 的 `error_code` 包含 + `error_contains` 有序子串校验 + `world=None`、`call_counts` 键值核对、未知 op/未知 db seed/未知 input section fail-loud、2 个 `eng-gate0-*`（`oracle: "rust-spec"`）fixture 可重放、退出码正确。
- **骨架缺陷（非阻断本片，但必须在 T9 完成前修）**：
  1. **`input.fa` 自相矛盾**：`check_unmodeled_inputs`（`fixture_runner.rs:219-239`）将非空 `input.fa` 判为 `unsupported input section: fa`，而 `emit_factors_updated`（L390-409）又必须读取 `input.fa.build_factor_results`。任何走 `emit_factors_updated` 的 case 在 op 之前必失败 → 只能「fail-loud」无法 replay。
  2. **静默忽略未实现字段（违背未建模 fail-loud）**：`input.clock.script` 未被检查/执行（仅读 `start_ms` L337-342）；`expect.calls`、`expect.state` 在 `verify_expect`（L428-506）完全未读取即通过；`expect.observation_exclude` 只验是数组不验语义。
  3. **硬编码 0 的调用计数**：`supported_call_counts`（L249-299）对 `preBuyCheck/gmgn/narrative/opb/corpus` 恒填 0；未来若打开对应路径，`call_counts` 会伪造 0 达标（当前由 input 拒绝面限制）。
  4. **能力面/覆盖**：仅 2 个 gate0 fixture；`coverage.json` 全空=合并空（只证明两者相等，不是覆盖）；矩阵测试只断言 universe 大小与「已覆盖项属于 universe」，**未做覆盖差集=0 的门**；`scripts/rust-parity/record-m5-engine-fixtures.cjs` 与 `check-m5-coverage.cjs` **不存在**（spec §13.3.5/§16.2 要求）；`eng-buy/sell/hardexit/recover/live/manual/pt/spt/arm/key` 全缺；spec 要求的 `eng-live-div-safety-*` 等 fixture 未落盘（Rust 侧仅单测覆盖 DIV）。本提交明确称「harness skeleton / JS recording pending」，故不构成虚假声明；但**完整 M5-T9 验收不通过**。
- **OQ-M5-16 仍 OPEN**：`build_factor_values_for_time_series` 仍为 engine 本地 raw 透传（`lifecycle.rs:1804`）、`build_pre_buy_check_factor_values_skipped` 仍为 engine 硬编码（`buy_path.rs:1458`），`richer-fa` 未提供唯一实现；此前 QA 探针测得 JS 输出 410 键/356 显式 null/别名 vs Rust 4 键。信号 `metadata.trendFactors` 逐键 fixture 在冻结前不得验收。

---

## 5. 验收边界与放行建议

- **本片 PASS/FAIL**：**FAIL**（B1–B4；修 B1 前不得签收 live 切片；B2/B3/B4 均为小改+补测）。
- **完整 M5 剩余（本片完成也不自动等于完整 M5）**：① 生产 trader bridge（`traits::Trader`/`TraderFactory` 适配 `traders::ITrader`/`traders::TraderFactory` + `setLogger`/`txSeenSignal` 接口扩展 + `create_with_config` 落实）；② 真实 DB/collector/ChainRpc/PriceOracle/WalletDecryptor/ExecutorRepo/ManualTradeStore/AlertSink/EventSink 适配与 CLI 入口（含 `main.js start-experiment` live 限制、`run-engine` 拒 live、锁）；③ M5-T9 JS oracle 录制器、`check-m5-coverage`（29/7/119/490 差集=0）与全套 engine fixtures（含本片 live/manual/recover/div-safety 及 gate0 E1-E11）；④ OQ-M5-16 `trendFactors`/`preBuy` 权威与 `preBuy` 去重（M2 与 M5 共用）。
- **建议修复顺序**：B1（重排 live signal retry 与 trade 落库，补双测）→ B2（pcs_route 显式标记）→ B3/B4（透传错误 + stop 清理，补测）→ 4.1 的 LAT-8/prefetch 清理与 `live_graduated_info` 小写 spec/DIV 裁定 → 4.2 接口扩展（在 adapter 切片前）→ T9 harness 修补与录制/覆盖门。

---

## 6. 复现入口

- 快照：`/tmp/qa-m5-live-snap`（`git archive 588bf516`）
- 日志：`/tmp/qa-m5-live-test.log`（engine 394/0/0）、`/tmp/qa-m5-live-wscheck.log`、`/tmp/qa-m5-live-wstest.log`（workspace 1374 含 5 探针，扣减 1369/0/3）
- 独立探针（临时文件已删除，输出如下）：
  - PROBE1 `zz_qa_probe.rs`：`out.success=true trades=1 signals=0 pending=1`；`signalRowLostNow=true retryLost=false`；150ms 后 `signals=1 pending=0`
  - PROBE2：`emit_sell success=true prefetch_before=1 after=1`
  - PROBE3：`err=Failed to set wallet: Failed to set wallet: Invalid private key length`
  - PROBE4：`requested_at:null` → `status="success"`（Node `new Date(null).getTime()=0`）
  - PROBE5：gate 拒买后 `prefetch_some=true token=Some("0xaaa")`
  - PROBE6 `zz_qa_probe2.rs`：非 PCS override → `opts=Some(Pcs { slippage: 0.05, quote_address: None, quote_token: None })`
- 关键代码锚：`live.rs:875-897/1446-1475/530-556/729/900-928/991-1367/1790-1881`；`manual.rs:94-340/353-719`；`recover.rs:452-635`；`external.rs:18-25/323-400/552-672`；`lifecycle.rs:509-522/1425-1432/1458-1516`；`buy_path.rs:844-851/1064-1068/1559`；`sell_path.rs:426-469`；`traits.rs:413-453`；`fixture_runner.rs:201-506/511-669`；JS `FourMemeWssTradingEngine.js:96-104/2775/3489-3493/4353/4923/5060-5076/5147/6040`。

---

---

## 7. 复验 2（对象 `a0e2144d`）

- 复验对象：`a0e2144dde752d982cb1806bdef862f89b3c7236` `fix(rust-engine): M5 live QA B1-B4 (signal pending retry, PCS route identity, setWallet errors, stop degraded clear)`（相对 `588bf516` 仅改 18 个 engine 文件；规格/依赖/fixtures 未变）。
- 隔离方式：`git archive a0e2144d | tar -x -C /tmp/qa-m5-live2-snap`（未触碰工作树；临时探针 `tests/zz_qa2_probe.rs` 跑完已删；本报告只追加本节并更新判定）。
- 规格基线不变：abstract `fd138dc2…`、traders-live `c3caf31b…`、external `c8e653cd…`；`rust/Cargo.toml`、`rust/Cargo.lock`、`richer-engine/Cargo.toml` 与 `588bf516` 逐字节相同（无新依赖）；fixtures sha256 未变（仍仅 2 个 `eng-gate0-*`、coverage 空）。

### 7.1 复验结论（最新判定）

| 范围 | 判定 | 说明 |
|---|---|---|
| **本切片（live 执行 / 手工队列 / live 恢复 / N1-N3 / harness 骨架）** | **PASS（复验 2）** | 首轮 **B1–B4 全部 CLOSED**（代码审查 + 研发 15 条新测试 + 独立假 RPC/假时钟/FK 探针复核）；高优先非阻塞项全部闭合；无新 blocking；engine **409 passed / 0 failed / 0 ignored / 0 warning**；workspace check rc0；workspace test 见 §7.5 |
| **完整 M5** | **未完成**（不属本片阻断） | 生产 bridge/adapter/CLI、M5-T9 JS oracle 录制与 29/7/119/490 覆盖差集门、OQ-M5-16 `trendFactors`/`preBuy` 仍未落（§7.6）；不得宣称完整 M5 通过 |

> 更新说明：§0 的 FAIL 为首轮（`588bf516`）历史判定，保留备查；以本表及 §7 为准。

### 7.2 B1–B4 闭合核对

| 项 | 状态 | 复验证据 |
|---|---|---|
| **B1** live signal pending → trade 先落 + 假 SignalRowLost | **CLOSED** | ① 代码：`signals.rs:312-412` `enqueue_signal_insert` 存 timer 句柄；`complete_signal_insert_retry` 做**恰一次** 150ms 重试（成功注册行+flush 延迟 ops，失败记 `failed_inserts`+`SignalRowLost`+`fail_deferred_ops`）；`await_signal_row_ready_for_trade` 先取消已排程 timer、经注入 `Sleeper.sleep_ms(150)`（`traits.rs:105-120`，`EnginePorts.sleeper` 必填 `lifecycle.rs:318`），再同步重试；仅最终失败打 `SignalRowLost` 日志。`live.rs:1289`（buy）/`:1625`（sell）/`:1723`（dust）均在 `live_save_trade_row` 前调用。`update_signal_metadata/status` 对 `failed_inserts` 跳过并打 JS 同款日志（`signals.rs` L486-505/L574-578）。② 研发测试：`m5_live_signal_row.rs` 5 条（首败成功/FK 顺序、持续失败 LOST+跳过终态、await 取消 timer 有界一次、迟到失败不二次重试、trade_repo insert 失败 LOST 保成功）+ FK 假 `FakeTradeRepo.fk_signal_rows`（支持 `m5_orchestration_support/mod.rs:669-676` 真校验 `trades.signal_id`）。③ **独立探针**（自写测试+FK 假，非研发用例）：<br>• BUY 首败：`success=true sleeps=[150] clock_adv=150 sig_calls=2 sig_rows=1 trades=1 lostLog=false srcLog=false meta_exec="executed" trade_sig="sig-1"`（FK 下 trade 成功即证明 signal 先行）；<br>• SELL 首败：`success=true sleeps=[150] sig_rows=1 trades=1 lost=false srcLog=false`；<br>• DUST 首败：`success=true dust=true sleeps=[150] sig_rows=1 trades=1 lost=false`；<br>• 连续 2 败：`success=true trade_id=None sleeps=[150] sig_calls=2 sig_rows=0 trades=0 status_updates=0 retryLost=true srcLog=true statusSkip=true`，再 `advance(1000)` 后 `insert_calls` 仍 2（不超预算） |
| **B2** `execute_sell_live` 非 PCS override 误走 PCS options | **CLOSED** | ① 代码：`traits.rs:454-458` 新增 `Trader::is_pcs_trader()`（默认 false，注释仅 PCS 返回 true）；`live.rs:1416-1420` `pcs_route = trader_override.as_deref().map(|t| t.is_pcs_trader()).unwrap_or(false)`，auto 毕业分支仍强制 true；options 分支不变。② 测试：`m5_live_sell.rs::sell_live_non_pcs_override_uses_platform_options_and_pcs_override_uses_pcs_options` 断言 non-PCS override 得 `Platform{5,10,0.5,Some(1.0)}` 且无 PCS 日志、PCS override 得 `Pcs{0.05,0xquoteb,0xquoteb}` 且无自动路由日志；`FakeLiveTrader::is_pcs_trader` 按 kind `pancakeswap-v2`。③ **独立探针**（自定义 `Trader` 仅覆写 `is_pcs_trader`）：non-PCS → `Platform { slippage_tolerance: 5.0, max_gas_price: 10.0, min_out_ratio: 0.5, expected_native_out: Some(1.0) }`；PCS → `Pcs { slippage: 0.05, quote_address: None, quote_token: None }`（未毕业 token 时 quote null 符合 identity 语义）。④ 既有自动毕业 PCS/手工毕业 PCS 测试全绿 |
| **B3** `Failed to set wallet:` 二次包装 | **CLOSED** | ① 代码：`live.rs:537`、`:548-549`、`:641`、`:647-648` 改为 `map_err(EngineError::new)` 原样透传 set_wallet/share_signer_from；`ensure_pcs_trader` 同步改。② 测试：`m5_live_wallet.rs::set_wallet_and_share_signer_errors_pass_through_single_wrapped` 覆盖 initialize（setWallet/share）与 ensure_pcs（setWallet/share）四支，并断言 live_traders/pcs_trader 不残留。③ **独立探针**：`set_wallet="Failed to set wallet: Invalid private key length"`、`share="shareSignerFrom: 源 trader 未初始化钱包（缺 wallet/signer）"`（均单层，与生产 `traders::base.rs:203-214` 文案一致） |
| **B4** `stop()` 未清 DIV-M4-001 degraded/retry 状态 | **CLOSED** | ① 代码：`lifecycle.rs:1508-1513` 清 `external_market_degraded=false`、`external_retry_attempts=0`、`external_retry_failures=0`、`external_last_error=None`、`external_degraded_alerted=false`；不清 `external_watch_pending`（符合 spec L1085）。② 测试：`m5_orchestration_external.rs::stop_clears_external_degraded_retry_state_and_keeps_watch_pending`。③ **独立探针**：degraded 经两次 retry 后 stop → `degraded=false attempts=0 failures=0 last_err=None alerted=false pending=true managed=0` |

### 7.3 高优先非阻塞项闭合核对

| 项 | 状态 | 复验证据 |
|---|---|---|
| `_emitSellSignal` 缺 LAT-8 nonce prefetch | **CLOSED** | `sell_path.rs:462-465` 在 `selling_tokens.insert` 后 `if is_live { prefetch_live_nonce() }`（对应 spec §6.4 step 5 / JS L4353）；测试 `m5_live_sell::emit_sell_signal_live_prefetches_pending_nonce_before_execution`；独立探针 `before=1 after=2` |
| `evaluate_buy_path` 未清 `native_balance_prefetch` | **CLOSED** | `buy_path.rs:851-858` finally 按 token 匹配清槽（JS L3489-3493）；测试 `m5_orchestration_buy::live_evaluate_buy_path_clears_native_balance_prefetch_on_rejection`（含 mismatch 不清）；独立探针 gate FP 拒后 `slot_none=true` |
| 手工 `requested_at=null` 不判过期 | **CLOSED** | `manual.rs:157-164` `Null→0.0`、缺失/非法→NaN；测试 `m5_live_manual::requested_at_null_is_epoch_zero_and_expires_like_js_new_date_null`；独立探针 `status=expired err=排队超时未执行（>10min）` |
| 手工 `finalize_manual_request` 失败中止本批 | **CLOSED** | `manual.rs:345-350` 忽略 update Result 继续（JS `.update()` 不 throw）；测试重命名 `finalize_error_is_ignored_without_aborting_batch` 断言行 `ri2/ri3` 都被 claim+finalize、无消费异常日志、残留 executing 等 TTL；代码审查一致 |
| 手工虚拟卖结果 `priceUsd/qtySold/bnbReceived` 非 null | **CLOSED** | `manual.rs:288-334` 仅 `live` 填链上/账务值，virtual 三键强制 null；测试 `m5_live_manual.rs:287/389-391` 已改；独立探针 virtual 买 `result={"tradeId":..., "txHash":null,"qtySold":null,"bnbReceived":null,"priceUsd":null}` |
| `manual_store=None` 静默 no-op | **CLOSED** | `manual.rs:98-100` 返回 `Err("手工交易消费失败: ManualTradeStore 未注入")`；测试 `manual_trade_noop_when_engine_not_started_or_absent_store_is_loud`；独立探针 `Err("手工交易消费失败: ManualTradeStore 未注入")` |
| `load_holdings_live` `trade_repo=None` 静默空恢复 | **CLOSED** | `recover.rs:462-465` 记 error + 返回 Err（`live 持仓加载失败: TradeRepo 未注入`）；测试 `m5_live_recover::live_load_holdings_without_trade_repo_fails_loud`；独立探针一致 |
| `reconcile_live_cash` 无 trader 静默 Ok | **CLOSED** | `live.rs:733-739` 返回 Err `live trader 未初始化`（portfolio 缺/rate≤0 仍按 JS 早退 Ok）；测试 `m5_live_recover::reconcile_live_cash_without_trader_fails_loud_instead_of_silent_ok`；独立探针一致 |
| `execute_buy_live` 余额 fallback 用 per-token trader | **CLOSED** | `live.rs:1035-1044` 改回 primary live platform（对齐 JS `this._trader`）；全量测试绿 |
| executor `blockchain=null` 文案 / falsy wallet 文案 | **CLOSED** | `live.rs:386-389` `js_truthy(v)` 外层守（`""/0/false/null` 同 JS 外层错误）；`:424-430` `None→"undefined"`、`Some(v)→js_value_display`（null→`"null"`）；测试 `m5_live_wallet` 新增 falsy 循环与 blockchain null；独立探针：`""/0/false → live 实验缺少钱包配置 (config.wallet)`、`null → 执行器区块链不符: null（BSC-only）` |
| M5-T9 harness `input.fa` 矛盾 / 静默字段 | **CLOSED（骨架内）** | `fixture_runner.rs`：新增 `is_empty_input` + 白名单顶层键（未知非空 fail-loud）；`input.fa` 仅接受 `build_factor_results`（值校验对象），`emit_factors_updated` 可 replay（新测试 `fixture_runner_fa_input_is_validated_and_replayable_with_emit_factors_updated`）；`clock.script` 非空 fail-loud、`clock.start_ms` 类型校验；`expect.calls`/`expect.state` 非空 fail-loud；`observation_exclude` 校验唯一非空字符串；`call_counts` 对运行中世界不再硬编码 0（仅实测 trader/gate 计数），结构零仅允许 `world=None` 的 `startup_fail_fast`（新测试 `fixture_runner_fails_loud_for_silent_unmodeled_sections` + `verify_expect` 校验）。文件头明确「仅 2 个 rust-spec gate0 fixture、coverage 空按设计且不声称完整、JS recorder/覆盖门待做」——**仍明确未完成、未虚报覆盖**。残余：`expect` 未知键与 `input.engine` 未知键仍未被白名单拒绝（低风险，T9 正式落地时加严） |

### 7.4 回归 / 红线 / 0 warning

| 项目 | 结果 |
|---|---|
| `cargo test -p richer-engine --offline`（快照） | **409 passed / 0 failed / 0 ignored**；`warning:` 0 行（`/tmp/qa-m5-live2-test.log`；`EXIT=0`） |
| `cargo check --workspace --all-targets --offline` | **rc=0**；仅既有 `richer-config` manifest `unused dependency richer-core`（非本提交引入，`/tmp/qa-m5-live2-wscheck.log`） |
| `cargo test --workspace --offline --no-fail-fast` | 见 §7.5（最终计数与失败数） |
| 静态门（生产 `src`） | 0 命中（同首轮规则；自写 Python + `m5_static_guard` 通过） |
| 新外部依赖 | 无（`rust/Cargo.toml`/`Cargo.lock`/`richer-engine/Cargo.toml` 与 `588bf516` 相同） |
| fixture 完整性 | sha256 与 index 一致；2 个 gate0 fixture 重放通过；coverage 仍空（明确不宣称覆盖） |
| 红线/安全契约 | DIV-M5-LIVE-001/002/003、DIV-M4-001/002 测试在 409 中全部通过；DIV-003（链路成功→Trade/告警/不重买重卖）经 B1 修复后「首败重试成功→Trade 先见 signal 行」与「持续失败→LOST 仍 success」双向加强；stop 顺序/eventWriter→senderResolver→collectors 未变；无 DB/网络/墙钟直接调用 |

### 7.5 完整 workspace 测试

- 结果：**1437 passed / 0 failed / 3 ignored**（175 个 test result 全 ok；`EXIT=0`；`/tmp/qa-m5-live2-wstest.log`；仅既有 `richer-config` manifest warning；计数相对首轮快照的增量含 a0e2144d 之前 M6 W3 提交新增测试）
- 结论：无失败；仅既有 manifest warning；**无回归**。

### 7.6 剩余非阻塞遗留与完整 M5 边界（更新）

- **已闭合（本提交）**：§7.3 全部高优先项 + 首轮 §4.3 的 `requested_at=null`、`manual_store`/`trade_repo`/`reconcile` 隐藏兜底、handcrafted `error_log` helper、blockchain null、falsy wallet、余额 fallback primary、手工 virtual result null、M5-T9 静默字段。
- **仍遗留（非阻断本片；完整 M5 必须处理）**：
  1. **生产 Trader bridge/adapter/CLI 未落**：`src` 无 `impl traits::Trader` / `impl traits::TraderFactory`（`traders` 仍是 `ITrader` 体系）；`EnginePorts` 的 `live_trader_factory/wallet_decryptor/env/executor_repo/manual_store` 仍为注入空位；无 `main.js`/`run-engine` 等价 CLI live 入口与锁集成。
  2. **`Trader`/`TraderFactory` 接口仍需 adapter 补全**：缺 `setLogger` 与 `txSeenSignal`（`TxSeenSignal` 仍未在 engine 构造/挂 collector/trader，`live_tx_receipt_via_wss` 仅解析未用）；`create_with_config` 默认委托 `create` 会静默丢 traderConfig、`prefetch_pending_nonce`/`set_tx_wait_timeout_ms` 默认 no-op；**新增 `is_pcs_trader()` 生产 PCS 桥必须返回 true**（否则手工毕业 override 会走 Platform options；自动路由仍被 `auto_pcs` 置 Pcs）；**新增必填 `EnginePorts.sleeper` 生产 adapter 必须注入真实阻塞实现（`NoopSleeper` 仅测试/virtual 用）**；`ensure_pcs_trader` 使用 `create` 与 init 的 `create_with_config` 双入口契约需统一。
  3. **`AlertSink`/日志模块**：`scans.rs:612-621` 仍无 `experimentId` 前缀格式化（JS `⚠️ [expId] title\nmessage`）、tag 多用 `exp_tag()` 而非固定 module（`LiveAlert`/`TokenStatus`/`ExternalMarket` 等），失败文案 `Telegram 告警发送失败` vs JS `Telegram 推送失败: …`；`fetch_bnb_usd_once` 失败日志丢真实 error；`sync_holdings` RPC 失败日志 tag/文案；`trigger_external_trailing_exit_sell` 触发日志格式与 JS 字面差；disarm/注册日志差异。
  4. **外部 quote 规范化 vs spec 字面**：`external.rs:18-25` 仍对 `live_graduated_info` 统一 lower+trim，FA `st.quoteToken` 短路分支也规范化（spec external L677 字面返回原值/非 null 即短路，JS 原样）；测试锁 lowercase；需 Lead 更新 spec 或登记 DIV。
  5. **恢复多传 FA `name`**（`recover.rs:335-352` 传 `name`；JS restore 不传）——非阻断 parity 小差。
  6. **同步模型观测/边界**：`await_signal_row_ready_for_trade` 的 150ms 同步睡眠期间不会推进/触发其它调度 timer（FakeSleeper 只推进 Clock；JS 等真实 setTimeout 时其它 timer 可触发）——成交/账本时序已对齐（Trade createdAt/executedAt 在等待前，状态 executed_at 在等待后），但并发定时事件时序属同步模型差异；`failed_inserts` 集合对每个持续丢行 signal id 常驻进程（低频内存；可在 stop 清）；`latencyTrace` 仍未埋点（spec §11.1 可选、observation_exclude）；`execute_buy_live` 的 metadata 空串/Infinity/gasUsed Some("") 等极端类型边界；虚拟 `execute_sell` metadata 三键缺失 vs undefined、`execute_buy` 忽略 `signal.buyPrice`（既有非阻塞遗留）。
  7. **M5-T9 仍未完成**：仅 2 个 `eng-gate0-*`（rust-spec）、coverage.json 全空、无 `record-m5-engine-fixtures.cjs` / `check-m5-coverage.cjs`、无 29/7/119/490 差集门、无 `eng-live-*`/`eng-manual-*`/`eng-recover-*` 录制；文件头已明确声明，未虚报覆盖。harness 残余：未知 `expect` 键 / `input.engine` 未知键未白名单拒绝。
  8. **OQ-M5-16 仍 OPEN**：`build_factor_values_for_time_series`（`lifecycle.rs:1813`）与 `build_pre_buy_check_factor_values_skipped`（`buy_path.rs:1466`）仍为 engine 本地实现，`richer-fa` 未提供唯一权威；`metadata.trendFactors` 逐键 fixture 暂不可冻结验收。

### 7.7 复验 2 复现入口

- 快照：`/tmp/qa-m5-live2-snap`（`git archive a0e2144d`）
- 日志：`/tmp/qa-m5-live2-test.log`（engine 409/0/0/0 warning）、`/tmp/qa-m5-live2-wscheck.log`（workspace check rc0）、`/tmp/qa-m5-live2-wstest.log`（workspace test）
- 独立探针（临时 `tests/zz_qa2_probe.rs`，已删）：输出见 §7.2/§7.3 行内（PROBE1A/1B/1C/1D、PROBE2、PROBE3、PROBE4、PROBE5）
- 关键代码锚：`signals.rs:312-412/486-505/574-578`；`traits.rs:105-120/454-458`；`lifecycle.rs:313-319/1508-1513`；`live.rs:386-389/424-430/537/548-549/641/647-648/733-739/1035-1044/1289/1416-1420/1625/1723`；`sell_path.rs:462-465`；`buy_path.rs:851-858`；`manual.rs:98-100/157-164/288-334/345-350`；`recover.rs:462-465`；`fixture_runner.rs`（新增 `is_empty_input`/`check_unmodeled_inputs`/`supported_call_counts`/`STRUCTURAL_ZERO_CALL_COUNTS`/`verify_expect` 与 2 条新测试）；测试 `m5_live_signal_row.rs`（5）、`m5_live_sell.rs`（+2）、`m5_live_wallet.rs`（+1）、`m5_live_manual.rs`（+1 及 2 改名）、`m5_live_recover.rs`（+2）、`m5_orchestration_buy.rs`（+1）、`m5_orchestration_external.rs`（+1）。
