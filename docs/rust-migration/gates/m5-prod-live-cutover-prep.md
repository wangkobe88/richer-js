# M5 生产 live 切换准备：配额（额度）对齐预检与切换 runbook

- 日期：2026-12-25（只读预检快照时间 2026-12-25T08:18Z；写入报告前未做任何生产写操作）
- 执行角色：rm-live-ops（只读预检 + 文档）
- 切换对象：生产 live 实验 `a000d92c-a5d9-46f2-96e1-b69de60ad3cc`（`live-20261224-r2a-s2`，JS 引擎运行中）
- 用户口径（2026-12-25）：「测试通过以后，我建议直接替换实盘实验（我迟早也要替换），只是注意额度要对齐」
- 本轮边界：**只读预检 + 文档**。未停止/启动任何进程，未发单，未改 DB/实验行，未改 182 主树/配置，未 push、未合 main。本地在隔离 worktree `/private/tmp/rm-live-cutover-prep`（分支 `docs/live-cutover-prep`，基于 main `5518c2975615f6d313fc6ac189149d2872e6e723`）。
- 参照：`docs/rust-migration/gates/qa-m5-live-slice-verification.md`（live 切片 PASS 范围限定）、`qa-m5-live-stats-provider-verification.md`（B-LIVE-2 PASS / B-LIVE-1 OPEN）、`m5-live-zero-trigger-fix-report.md`、`m5-live-canary-run-report.md`、`specs/richer-engine/abstract-engine-mechanisms.md` / `traders-live.md`。

---

## 0. 结论（给决策者）

| 维度 | 结论 | 说明 |
|---|---|---|
| **额度/风控字段静态对齐**（perCardBNB/cards、cardQuota、tradeAmount、买信号帽/冷却、signalGate maxTriggers/triggerCooldownSec、reserve/maxPositionTokens/slippage/gas/tax/minOut/dust/熔断、卖腿 cards/冷却） | **PASS** | Rust 引擎逐项实现与 JS 公式一致（含 Decimal 路径与默认值）；生产配置无 `cardQuota`（全部 1.0）、无隐藏回退；详见 §2/§3 |
| **当前是否可直接切换生产 live** | **NO-GO（暂不通过）** | 除既有 **B-LIVE-1（OPEN：实时触发漏触发/1.5–4.7s 滞后未闭合）** 外，本轮只读核对新发现 **阻断 R1：Rust live 引擎启动时完全不加载 FA 名单（11 个名单：9 文件 + 2 DB）**，会直接改变触发/拦截行为（生产 08:18Z 的 P27 触发与 `mm_machine_net_buy_heavy` 拦截即为实证）；另需按 §5.1 重建二进制并避开跑批/磁盘/cron 窗口 |
| **配额对齐修复建议** | 无需改额度代码 | 额度面只需按 §5.6/§5.7 做运行期断言；阻断在「名单装载（R1）」与「B-LIVE-1 实时路径」，以及非阻断缺口 G2–G5 |

**阻断（阻断切换，必须先修 + QA）**

1. **B-LIVE-1（既有，OPEN）**：Rust live 实时路径 30min/183 币零触发 + 活跃窗影子相对 JS live 漏触发（BrainToken 1 vs 4）与 1.5–4.7s 滞后；根因未闭合。QA 明确 Gate 5 不标、不建议当前直接再跑真实 live。
2. **R1（本轮新发现，阻断）**：`richer-cli engine` live 路径**未调用任何 FA 名单加载器**（`config/rosters/*.json` 9 个 + `wallets` 表 smartBot/sniper 2 个），而 JS live 在 `_initializeDataSources` 全量加载（182 生产日志已确认 11 条加载行，名单非空）。仅 `fresh wallet`（`gmgn_wallet_profiles.winrate`）被加载。影响见 §3.1：`high_hold_retail`（P27）**永不触发**；P20 条件收紧；卖出过滤门 `famous_hold`/`smart_hold`/`machine_hold` 永不拦；FP 臂 `mm_machine_net_buy_heavy` / `mm_notorious_holder` / `hmct_sybil_cluster_thin` / `high_hold_sybil_cluster_overhang` / `mm_early_sellpoint_famous_sell_high` 永不命中；`holdersExSybil`、`highProfitNoBackingExit` 等失真。

**非阻断缺口/风险（建议一并补齐，至少留档接受）**

- **G2 `txReceiptViaWss` 未接线**：`live.rs` 只解析 `live_tx_receipt_via_wss`，生产路径从未调用 `Trader::set_tx_seen_signal`（collector bridge 也无 `on_tick_emitted` 通知）；Rust live 回执退化为 120ms 快轮询 + `waitForTransaction`。JS 默认 true 且该实验未显式关。影响：确认时延（非额度/非资金安全）。
- **G3 live 不写 `config.strategyResolved` 审计**：JS 启动时写回（`AbstractEngine.js:658-696`），Rust live 仅内存 `strategy_resolved`（backtest CLI 才写）。切换后 DB `config.strategyResolved` 停留在 JS 最后一次解析（2026-12-25T07:12:30Z）。
- **G4 启动日志缺关键汇总行**：Rust live 不打印「策略包解析（v185/买11/40/模块版本）」「卡牌模式 perCardBNB=0.001」「pointType 激活」「11 条名单装载计数」「门链配置」；runbook 的额度/版本断言只能依赖 DB 信号/成交 metadata 与行为（§5.6）。建议 R1 修复时一并补日志汇总行。
- **G5 OQ-M5-16**：`metadata.trendFactors` 键集/显式 null 与 JS 不等价（Rust 4 键 vs JS 488 键；生产信号 `trendFactors` 实测 488–492 键）。仅信号页展示/离线分析，不影响交易与额度。
- **运维前置**：现有 182 二进制 `/home/ubuntu/rm-m5-canary-target/release/richer-cli`（sha256 `c85bb8ea…`）构建自 `eca4db56b`，**不含 B-LIVE-2 修复（`1442218bf`）更不含任何 B-LIVE-1 修复**，不可用于本次切换；必须从通过测试后的 main 重新构建并断言 commit/sha/版本。另：182 根分区 94%（11G 空），当前有 M2 回测 `f717e22c` 在跑（切换前须确认已结束），cron 06:30/22:30 UTC 自动 pull 主树。

---

## 1. 只读证据快照（182，2026-12-25T08:18Z）

| 项 | 实测值 | 采集方式 |
|---|---|---|
| 182 主树 `/home/ubuntu/richer-js` HEAD | `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`（落后远端 main `5518c2975`；cron 06:30/22:30 UTC pull） | `git rev-parse HEAD` |
| `config/default.json` | sha256 `f510b97085efd24421da5bd7e3317cc2cf44977ba7e267642b78217c3d240f96`（与本地 main worktree 一致） | `sha256sum` |
| `config/.env` | 存在（3576B）；键含 `ENCRYPTION_KEY/SUPABASE_URL/SUPABASE_SERVICE_KEY/ANKR_WS_URL/TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID` 等（无 `ANKR_API_KEY`/`ANKR_HTTP_RPC_URL` → Rust 从 `ANKR_WS_URL` 推导 HTTP RPC，与 JS 同源） | 只列键名，未读值 |
| 执行器 `98ed90fd-2f61-45ab-a4dd-a3793d3d694f` | name=`BSC新币交易`，address=`0xc3c9…cf20`，blockchain=bsc，`reserve_native=0.01` | DB 只读 |
| 生产 live `a000d92c…` | `live-20261224-r2a-s2`，`status=running`，`trading_mode=live`，`started_at=2026-12-25T07:13:06.371Z`；PID `3741395`（`node main.js start-experiment -e a000d92c… --force`，cwd `/home/ubuntu/richer-js`） | DB/ps |
| 生产锁 | `/tmp/richer-js-exp-a000d92c-a5d9-46f2-96e1-b69de60ad3cc.lock`，`{"pid":3741395,...}` | `cat` 锁 |
| 钱包链上/持仓 | 余额 `0.624121940968602557 BNB`（07:13:05Z 就绪日志）；08:13:06Z `SyncHoldings`：链上 0.6241 BNB ≈ 291.52 USD vs cash 286.39 USD，**持仓 0 个** | 生产日志 |
| 生产 trades | 共 78 行（成功买 38 / 成功卖 40），最近一笔 `2026-12-25T05:33:40Z` SolarCity sell；FIFO 净持仓 **0（flat）** | DB 只读 |
| 生产 signals（本轮重启后） | 07:13Z 起 23 条 BUY 信号，0 条成交；08:17–08:18Z 有 P27/P26 触发（均被 FP 门拒，见 §3.1 实证） | DB 只读 |
| 生产日志完整性 | `logs/live-start-a000d92c-r2-20261225.out`：`[ERROR]`=0、`落库失败`=0、`因子门异常`=0、`强制重连`=0 | grep 只读 |
| canary `2cc7a481-7b79-49b9-b9e2-44a1386f36b3` | `rust-live-canary-20261225`，`status=stopped`（06:39:06→07:09:08Z），`stats=null`，signals=0，trades=0；**除 `name` 与 `strategyResolved`（克隆剥离）外配置与生产逐键相同** | DB 只读 diff |
| 其它进程 | narrative worker PID `3447136`（`node src/narrative/engine/start.mjs`，cwd 主树）；**运行中回测** `f717e22c-7881-4d9f-be92-c22c26ca5619`（`m2perf5-rust-30m-20261225T1610Z`，PID `3888433`，`/home/ubuntu/rm-m2-perf5-target/release/richer-cli backtest`，08:15:10Z 起）——另一会话；无其它 `richer-cli`/cargo | ps/DB 只读 |
| 现有 Rust 二进制 | `/home/ubuntu/rm-m5-canary-target/release/richer-cli`，sha256 `c85bb8ea6b68021552fc0f1eafa69773197a456e9259811473e94d7bba2a797a`；worktree `/home/ubuntu/rm-m5-canary` HEAD `eca4db56b2fb1261cdbe403a2be7ce8f660debb3`（**过期**：不含 `1442218bf` B-LIVE-2 修复，更无 B-LIVE-1 修复） | sha256/git |
| 只读 `--status` 冒烟 | `/home/ubuntu/rm-m5-canary-target/release/richer-cli engine --status -e a000d92c…` → `{"experimentId":"a000d92c…","status":"running","tradingMode":"live","experimentName":"live-20261224-r2a-s2"}`（不取锁、不写库） | 只读执行 |
| 磁盘/主机 | `/` 178G 已用 94%，可用 11G；load ~3.1；uptime 174d | `df -h` |
| cron | `30 6,22 * * * /home/ubuntu/richer-js/scripts/daily-model-update/cron-run-daily.sh`（含主树 `git pull --rebase origin main`） | `crontab -l` |

> 说明：本轮原样保留所有实验行（含 canary `2cc7a481`、虚拟影子 `5dec39ed`/`e707a813`）；未创建任何实验行。运行中的 `f717e22c` 回测属其它会话，未触碰。

---

## 2. 配额/额度盘点（生产 `a000d92c` 现配置 + 策略包 v185）

### 2.1 实验与策略包身份

- 实验 config 顶层键：`name, wallet, platform, blockchain, fourmemeWs, kline_type, pointTypes, strategyId, description, tradeAmount, strategiesConfig, strategyResolved, positionManagement`
- `platform=both`（fourmeme + flap）；`blockchain=bsc`；`kline_type=1m`
- `strategyId=479f3109-41ac-4424-bb2b-5309c47ee88a`（`trading-standard-v1` v185，`updated_at=2026-12-24T05:11:16Z`）
- 包 `definition.modules = {pointType:"v1", cheatCheck:"v2", factorCheck:"v1", actFrontGate:"v2", buyPointCheck:"v2"}`；JS 启动解析落 `strategyResolved.modules = {pointType:"PT333", cheatCheck:"CF1", factorCheck:"FP183", actFrontGate:"AF3", buyPointCheck:"BPF3"}`；`sellPointTypes = SPT8`（registry 缺省，7/7 激活，`policyOverride=null`）
- Rust 嵌入式版本常量一致：`rust/crates/richer-strategy/src/strategy/constants.rs:16-27`（`SELL_POINT_TYPE_VERSION="SPT8"`、`POINT_TYPE_VERSION="PT333"`、`FACTOR_PREBUY_VERSION="FP183"`、`CHEAT_FACTOR_VERSION="CF1"`、`ACT_FRONT_FACTOR_VERSION="AF3"`、`BUY_POINT_FACTOR_VERSION="BPF3"`）；JS 侧 `point-type-router.js:110` = PT333、`sell-point-type-router.js` = SPT8。
- Rust 内嵌点位类型注册表 `rust/crates/richer-strategy/src/strategy/point_types_v1.json`（29 类）与 JS 现行 `POINT_TYPES` 逐项对比（顺序/id/active/label/condition/policy/premise）：**0 差异**（本轮脚本核对）。
- 策略包结构：**买腿 22 条 / 卖腿 40 条**；实验 `pointTypes.active` 12 个 true / 17 个 false，停用专属腿 `[22,23,32,21,28,35,36,37,38,39,41]` → **激活买腿 11 条**（JS 启动日志：`买11/40 腿（包 22 买腿，专属腿停用 P22/P23/P32/P21/P28/P35/P36/P37/P38/P39/P41）`）。

### 2.2 影响下单额度/频率/风控的全部字段（生效值 + 来源 + 双引擎核对）

> 合并口径：JS/Rust 均为 `wsMerged = {...default.json.fourmemeWs, ...experiment.config.fourmemeWs}`（顶层浅合并；实验 `live` 对象**整体替换** base `live`），再走 `_applyWsConfig` / `apply_ws_config` 的 `?? 默认`。生产实验 `fourmemeWs.live` 只显式写了 4 个键，其余取引擎默认；这些默认与 `default.json` 数值一致，因此「合并后生效值」唯一。

| 字段 | 生效值 | 来源 | JS 消费（行号） | Rust 消费（行号） | 判定 |
|---|---|---|---|---|---|
| `tradeAmount` | `0.1`（卡牌模式下**忽略**） | exp | `FourMemeWssTradingEngine.js:5972-5986`（`_cardsEnabled` 分支不读 tradeAmount） | `richer-engine/src/config.rs:340,381-403,453-481` | 一致；单笔走 `perCardBNB×cards` |
| `positionManagement.perCardBNB` | `0.001` | exp | `FourMemeWssTradingEngine.js:1019-1021`（`_cardsEnabled=true`）、`:5972-5986` | `config.rs:320-336`、`abstract/lifecycle.rs:1446-1450`、`abstract/virtual.rs:107-109`、`abstract/live.rs:1027` | 一致 |
| 每条买腿 `cards` | 全部 **4**（含未激活腿） | pack v185 | `buy_path` 取腿 `cards`（JS 同） | `abstract/buy_path.rs:1111-1113`（信号带 `cards`）；`:1027` 计价；`live.rs:1032-1044` 卡账本 | 一致；单笔 = 4×0.001 = **0.004 BNB** |
| `pointTypes.cardQuota` | **缺席**（无覆盖 → 所有类型 ratio=1.0） | exp | `AbstractTradingEngine.js:2643-2652`；校验 `point-type-router.js:1660-1695` | `config.rs:393-397,408-443`（缺省 ratio=1.0）；`virtual.rs:98-105` | 一致（无缩放） |
| `fourmemeWs.buySignalCooldownMs` | `3000` | exp | `BuySignalThrottle.js:34-37`、`FourMemeWss…js:525-527` | `config.rs:216`、`lifecycle.rs:1320-1335`、`richer-core/src/buy_signal_throttle.rs:104-118` | 一致（per-token 3000ms，发射检查点计） |
| `fourmemeWs.buySignalMaxPerToken` | `15` | exp（覆盖 base 5） | 同上 | 同上（`max_per_token=15`） | 一致 |
| `fourmemeWs.buySignalCooldownTicks` | `0` | exp | 同上 | 同上（0=关） | 一致 |
| `fourmemeWs.signalGatePerTickEval` | `false` | exp | `FourMemeWss…js:255` | `config.rs:156`、`abstract/buy_path.rs:758` | 一致（触发腿统一 debounce） |
| `fourmemeWs.signalDebounceMs` / `MaxWaitMs` | `200` / `1000` | base default（exp 未写） | `_applyWsConfig` | `config.rs:146-147` | 一致 |
| `fourmemeWs.sellDebounceMinTicks` | `5`（**退役键**，忽略 + 告警） | exp | `_warnRetiredSellDebounceKeys` | `lifecycle.rs:1303`（`retired_sell_debounce_keys`，WARN） | 一致（canary 日志已见 WARN） |
| `fourmemeWs.factorParams` | `{netBuyWinTrades: 12}`（其余取 base 默认） | exp | FA `FACTOR_PARAM_DEFAULTS` | `richer-fa/src/config.rs:150-230,337` | 一致 |
| 买腿 `signalGate.maxTriggers` | 激活腿全部 `3`（未激活 P32 为 6） | pack v185 | `gate_orchestrator`/JS `_signalGateExcludedIds` | `gate_orchestrator.rs:554-609`、`buy_path.rs:960,1253,1296` | 一致 |
| 买腿 `signalGate.triggerCooldownSec` | P20/24/25/26/29/40=`3`；P27/30/31/33/34=`30`（P32=60，未激活） | pack v185 | 同上 | 同上（`:586` 冷却判定） | 一致（腿级发射冷却，耗尽腿从评估集剔除→次腿顶上） |
| 买腿 `signalGate.fpRetry` / `cheatRecheck` / `bpPassLevels` | `0` / `false` / `["good","neutral"]` | pack v185 | JS `signalGate` 归一化 | `normalize.rs:747-930` | 一致 |
| 买腿 `maxExecutions` / `buyPhase` | P22/23/34（均为 `repeat`）`maxExecutions=1`；其余激活腿 `first` + `maxExecutions=null` | pack v185 | StrategyEngine | `richer-strategy` | 一致 |
| `fourmemeWs.live.reserveNative` | `0.01`（显式；executor `reserve_native=0.01` 因实验 `live` 自带该键**不覆盖**） | exp（executor 同值） | `FourMemeWss…js:263,1450-1454,4820` | `config.rs:158`、`live.rs:473-487`（N1 规则与 JS 同）、`:1087-1095` | 一致 |
| `fourmemeWs.live.maxPositionTokens` | `0`（不限；只拦新开仓） | exp | `FourMemeWss…js:277,4792-4803` | `config.rs:191-194`、`live.rs:1047-1061` | 一致 |
| `fourmemeWs.live.slippageTolerance` | `20`（%） | exp | `FourMemeWss…js:264`；FourMeme `minAmountOut=quote*8000/10000`、sell 同；Flap `round(slip*100)` | `config.rs:163-166`；`traders/fourmeme.rs:348-366`；`traders/flap.rs:217-236,621-650,1202` | 一致 |
| `fourmemeWs.live.maxGasPrice` | `10` gwei | exp | `FourMemeWss…js:265` | `config.rs:167-170`；`traders/gas.rs:65`、`traders/base.rs:413` | 一致 |
| `fourmemeWs.live.gasBidMultiplier` / `gasBidMinGwei` | `4`× / `0.2` gwei（exp 未写 → 默认，与 base 同值） | 默认 | `FourMemeWss…js:268-269`；`BaseTrader._resolveGasPrice/_applyGasBid` | `config.rs:171-174`；`live.rs:524-552`；`traders/gas.rs:13-54` | 一致（`max(chain×4, 0.2gwei)` 钳 10gwei，买卖/approve 共用） |
| `fourmemeWs.live.maxTaxBps` | `300` bps（3%） | 默认（与 base 同） | `FourMemeWss…js:272`；`FlapPortalTrader.js:75-82,242-261` | `config.rs:175-178`；`live.rs:554`；`traders/flap.rs:153-213,284` | 一致（Flap `getTokenV8Safe` 单边 >300bps 或字段缺失/查询失败 → `preflight_reject` 不计熔断） |
| `fourmemeWs.live.minOutRatio` | `0.5` | 默认 | `FourMemeWss…js:276` | `config.rs:186-189`；`traders/pre_trade_check.rs:89`；`fourmeme.rs:334`；`flap.rs:595` | 一致（L1：`ratio < 0.5` 拒；缺失 expectedOut 拒） |
| `fourmemeWs.live.dustCloseValueBnb` | `0.0001` BNB | 默认 | `FourMemeWss…js:283,5033-5071` | `config.rs:212-215`；`live.rs:1443-1448,1695+` | 一致（严格 `<`；预期所得缺锚 fail-open；0 关） |
| `fourmemeWs.live.sellCircuitBreakerFailures` / `CooldownMs` | `5` / `1800000` ms | 默认 | `FourMemeWss…js:278-279` | `config.rs:191-199`；`virtual.rs:578-645` | 一致 |
| `fourmemeWs.live.sellFailureCooldownMs` | `60000` ms | 默认 | `FourMemeWss…js:274` | `config.rs:184-187`；`virtual.rs:613` | 一致 |
| `fourmemeWs.live.buyCircuitBreakerFailures` | `3`（只计发单后失败；拉黑至进程重启） | 默认 | `FourMemeWss…js:282` | `config.rs:208-211`；`live.rs:959` | 一致 |
| `fourmemeWs.live.txWaitTimeoutMs` | `120000` ms | 默认 | `FourMemeWss…js:280` | `config.rs:200-203`；`live.rs:568`；`traders/receipt.rs:47` | 一致 |
| `fourmemeWs.live.txReceiptViaWss` | `true`（缺省；exp 未关） | 默认 | `FourMemeWss…js:281`；TxSeenSignal 赛跑 | `config.rs:207` 解析，但**未接线**（`set_tx_seen_signal` 无生产调用） | **缺口 G2**（非额度；回执延迟） |
| `fourmemeWs.live.holdingsSyncMs` | `300000` ms | 默认 | `FourMemeWss…js:273` | `intervals.rs:93-94` | 一致 |
| `fourmemeWs.externalMarket` | `{enabled:true, drawdownSellPct:25, quoteRateTtlMs:30000, retryIntervalMs:15000, fetchTimeoutMs:8000}` | base default（exp 未写） | 外盘 watcher（live 毕业持仓） | `external.rs:43-130`；`config.rs:parse_external_market_config` | 一致（canary 日志已见 `外盘订阅=on 回撤线=25%`） |
| `fourmemeWs.cheatCheck` | `{gate:{awaitMs:60000, alwaysRecheck:true, activityExemptLevels:["high"]}, memSource:{enabled:false}}`；`enabled` 来自包 modules（`v2`→factor 模式） | exp + pack | `FourMemeWss…js:445-460`、`AbstractTradingEngine.js:2339` | `prod/gate.rs:40-64,84-96`；`cheat_service/types.rs:110-160` | 一致 |
| `fourmemeWs.buyPointCheck` | `{gate:{awaitMs:60000}, memSource:{enabled:false}}`；`factorCheck.enabled` 来自 modules | exp + pack | `FourMemeWss…js:485-486` | `prod/gate.rs:98-118`；`buy_point/service.rs:599` | 一致 |
| `fourmemeWs.factorSellFilter` | `{enabled:true, machineHold:{enabled:false}}`（其余门取默认） | exp | `factor-sell-filter` / `sell-gate-layer` | `lifecycle.rs:1339+`（`sell_gate_wrapper.init`）；`richer-analysis/src/factor_sell_filter.rs` | 一致（但名单缺失使 famous/smart/machine 臂失效，见 R1） |
| `fourmemeWs.observationSignals` | `{enabled:false,...}` | exp | `ObservationSignalService`（默认关） | `support/observation.rs`（关=零构造） | 一致 |
| `fourmemeWs.gmgnPreBuy` / `onlineProfile` / `gmgnEntryCheck` / `accountHealthCheck` / `narrativeRetry` | 全部 `enabled:false` | exp | 各服务默认关 | Gate0 E8 / 默认关 | 一致（Gate0 通过） |
| `strategiesConfig.stats` | `{enabled:true, interval:1800000}` | exp | `AbstractTradingEngine._calculateAndSaveStats` | `lifecycle.rs::init_stats_config` + `ProdStatsProvider`（B-LIVE-2 已修） | 一致 |
| `strategiesConfig.eventRecording` | `{enabled:true, sellSignals:"all", onlyExecuted:false, buySignalIndices:"1/3"}` | exp | `status.js` eventRecording | `status.rs:108-122` | 一致（记录层） |
| 卖出点位类型 | SPT8 注册表缺省：`market_maker_loss, mega_cap, ultra_cap, high_cap, mid_cap, low_cap, normal`（全激活，无 policy 覆盖） | registry | `sell-point-type-router.js:187-247` | `richer-strategy/src/strategy/sell_point_type.rs`（SPT8） | 一致 |
| 买腿前提 `premise` | 激活类型中 `mm_early_confirm` 与 `mm_early_sellpoint` 带 `{confirmType:'market_maker_regular_pit', timeoutSec:3, confirmGate:false, confirmCondition:10 子句}`；不成立则 3s 硬出口全清（`premiseExit`） | registry（PT333） | `_premiseArmAtFill/_premiseObserve/_scanPremiseExit` | `abstract/premise.rs` | 一致（QA 覆盖） |

### 2.3 激活买腿（11 条，全部 `cards:4`）

| 优先级 | pointType | buyPhase | cards | maxExecutions | signalGate.maxTriggers | triggerCooldownSec | 备注 |
|---|---|---|---|---|---|---|---|
| 20 | `market_maker_rhythm_pit` | first | 4 | null | 3 | 3 | 条件引用 `famousBuySharePct/famousHoldSharePct/famousLifetimeBuyN`（R1 影响） |
| 24 | `mm_early_organic_momentum` | first | 4 | null | 3 | 3 | |
| 25 | `high_momentum_cool_turnover` | first | 4 | null | 3 | 3 | FP 臂 `hmct_sybil_cluster_thin` 依赖 sybil 名单 |
| 26 | `market_maker_regular_pit` | first | 4 | null | 3 | 3 | FP 臂 `mm_notorious_holder`/`mm_machine_net_buy_heavy` 依赖名单 |
| 27 | `high_hold_retail` | first | 4 | null | 3 | 30 | 条件含 `(famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)`（R1 → 永不触发） |
| 29 | `mm_early_confirm` | first | 4 | null | 3 | 3 | 带 3s premise 确认（见 2.2） |
| 30 | `epr_absorption` | first | 4 | null | 3 | 30 | |
| 31 | `market_maker_late_pit` | first | 4 | null | 3 | 30 | |
| 33 | `early_pullback_hold_refined` | first | 4 | null | 3 | 30 | |
| 34 | `early_pullback_hold_refined` | repeat | 4 | **1** | 3 | 30 | 回补腿 |
| 40 | `mm_early_sellpoint` | first | 4 | null | 3 | 3 | 带 3s premise 确认 |

- 激活点位类型 12 个：`normal, epr_absorption, high_hold_retail, mm_early_confirm, mm_early_sellpoint, market_maker_late_pit, market_maker_rhythm_pit, quiet_hold_low_turnover, market_maker_regular_pit, mm_early_organic_momentum, early_pullback_hold_refined, high_momentum_cool_turnover`（`normal` 兜底丢弃不交易；`quiet_hold_low_turnover` 无专属买腿）。
- 停用专属腿（不组装）：P22/23/32/21/28/35/36/37/38/39/41。

### 2.4 卖腿（40 条）与卖出侧额度相关配置

- `cards:"all"` 共 37 条；非全清仅 3 条：`graduationTakeProfit1`（cards=2, maxExecutions=1, debounce 3500/5/120000）、`spikeUpTrim`（cards=1, cooldownSec=60, debounce 1500/3/60000）、`profitTakeProfit100`（cards=1, maxExecutions=2, cooldownSec=60, debounce 1500/3/60000）。
- `cooldownSec` 分布：7 条 bypass+10s（stallStop、bundlePumpExit、mmBreakdownExit、mmStrongShapeLostExit、mmInnerTradesExit、entrySmallSellBundleExit、highProfitNoBackingExit 等）；3 条 bypass 无冷却；10 条 A/B 慢窗 cooldown 3s；5 条 F 快窗 cooldown 3s；2 条 low/floor A/B cooldown 3s；4 条弱庄检测腿 cooldown 3600s；5 条 profitLock cooldown null；`hardStopLoss`/`graduationTakeProfit1` cooldown null。
- 确认窗：`sellDebounce` 腿级三键齐全（bypass 腿除外）；`byType` 覆盖（A/B 的 low_cap 1000ms·1tick·60s、mid_cap 8000ms·5tick·60s；floor 8000ms·5tick·60s；F 1000ms·1tick·60s）；`maxWaitMs` 60s/120s。
- 卡账本：买入每次 +4 卡；卖腿按 `cards` 比例卖（`all`→全清精确 1；2/1 卡按 `min(cards,余卡)/余卡`）；`soldN>=tokenCards → sellPct=1`；trade metadata 记 `cardTrade={cards,before,after}`；重启按 `metadata.cardTrade.after` 重放恢复（`recover.rs:493-506`）。
- 卖出过滤门：`factorSellFilter.enabled=true`，`machineHold.enabled=false`；卖出点位类型 policy：`ultra_cap`/`high_cap` 全门激活（`famousHold/smartHold/machineHold/recoveryHold` 生效）、`mid_cap` 仅 famousHold 生效、`mega_cap/market_maker_loss/low_cap/normal` 在场门 skip（`sell-point-type-router.js:187-247`）。

### 2.5 派生额度上限（按当前配置）

- **单笔买入**：`perCardBNB × cards = 0.001 × 4 = 0.004 BNB`（固定；`tradeAmount=0.1` 不参与）。
- **单币理论最大暴露**：`buySignalMaxPerToken(15) × 0.004 = 0.06 BNB`（信号帽为进程内计数、门拒/失败不退还；另有 per-leg maxTriggers 3 与 triggerCooldownSec、token 级 3000ms 冷却进一步限制）。
- **单币最多次数**：买信号 ≤15 次（每次消耗型）；单腿触发 ≤3 次（P34 成交 ≤1 次）。
- **钱包可承接笔数**：余额 0.6141 BNB 可用额度（0.6241 − 0.01 reserve）÷ 0.004 ≈ 153 笔（未计 gas/卖出回笼）；`maxPositionTokens=0` 不限制并发持仓数。
- **滑点/税/兜底**：买入 minOut = quote×80%（滑点 20%）；L1 `minOutRatio=0.5`；Flap 单边税 >300bps 拒买（preflight 不计熔断）；卖出预期所得 <0.0001 BNB 走粉尘清账不发链上单；卖出连败 5 次长冷却 30min；买入连败 3 次拉黑至重启；tx 等待超时 120s。

---

## 3. Rust 引擎实现核对（代码级）

核对原则：逐项对比生产配置实际用到的路径（`richer-engine/src/config.rs`、`abstract/live.rs`、`abstract/virtual.rs`、`abstract/buy_path.rs`、`abstract/lifecycle.rs`、`abstract/recover.rs`、`traders/*.rs`、`richer-core/src/buy_signal_throttle.rs`、`richer-cli/src/engine.rs`）。

### 3.1 阻断 R1：Rust live 引擎未加载 FA 名单（11 个）

**证据（代码）**

- Rust FA 侧 9 个文件名单 + 2 个 DB 名单加载函数**均已实现**：`rust/crates/richer-fa/src/lib.rs:336-395`（copy/famous/famousBehavior/notorious/smartMoney/machine/gmgnProfiled/sybil/cheatCrew）、`richer-fa/src/rosters.rs:10-20`（文件名常量）、`richer-fa/src/shared.rs:22-45`（11 个共享槽位，默认全 `None`、roster_dir 为空）。
- **唯一调用方是回测**：`rust/crates/richer-backtest/src/prod.rs:616-860`（`init_fa_rosters_and_fresh_profile`，含 11 个加载器与 JS 同款日志），由 `rust/crates/richer-cli/src/backtest_prod.rs:539` 调用。
- **live 引擎启动路径无任何名单加载**：
  - `rust/crates/richer-cli/src/engine.rs:1010-1230`（`ProductionPortsFactory::build`）只创建 `FactorAggregator` 并注入 `fresh_wallet_loader`（`:1214`）与 `stats_provider`；**未调用** `set_roster_dir` / `load_*`；`StdRosterLoader`（`abstract/live/adapters/prod/system.rs:237-257`）在生产 live 无引用。
  - `rust/crates/richer-engine/src/abstract/lifecycle.rs:1377-1395`（`initialize_data_sources`）只调用 `fresh_wallet_loader.load_fresh_wallet_winrates()`（`gmgn_wallet_profiles.winrate` → `freshWalletHoldPct`），之后直接构建策略引擎/预过滤器，**无名单加载**。
  - `set_smart_bot_wallets` / `set_sniper_wallets` 在 `richer-engine`/`richer-cli` 生产路径无调用（仅测试与 `richer-backtest::prod`）。
- **182 实测**：
  - JS 生产 live 日志（`logs/live-start-a000d92c-r2-20261225.out`，07:12:30–31Z）逐条加载：smart_bot 0、sniper 0、跟单簇 351、极著名 51、行为分组 41（极短收割 10/中短波段 12/长持 7/快进不清仓 12）、臭名昭著 5、聪明钱 213、机器钱包 1734、GMGN 画像 5271、sybil 大簇 829（主 823+人工 6）、作弊团队 6。
  - Rust canary live 日志（`/home/ubuntu/rm-canary-evidence/rust-canary-engine.log`）**无任何名单加载行**（启动 12 行内仅统计配置/双平台/SPT8/外盘/preFilter/发单 RPC/gas/钱包就绪/持仓恢复/引擎启动/QuoteSet 加载）。
- **JS 对照**：`src/trading-engine/implementations/FourMemeWssTradingEngine.js:711-797`（11 个 `FourMemeFactorAggregator.load*`，与 `richer-backtest/src/prod.rs` 顺序一致）；文件路径为仓库 `config/rosters/*.json`（`FourMemeFactorAggregator.js:1917-2299`；`smartmoney-accum.json` 实际也在 `config/rosters/` 且已入 git）。182 `config/rosters/` 11 文件在盘，相关 sha256：
  - `famous-copy-wallets.json` `7efe094251f9ccd0220ffd8dd8339f17a808dfb9acc051a0daee83675b52ce2a`
  - `smartmoney-accum.json` `3460a35437938b98c7efaaf2feabe49936e4580f1d806322ba45be59608b590f`
  - `machine-wallets.json` `27cfb37fab2af44141512b29d8516d1c61e192435a8579ef53ccbecbd9b65bb3`
  - `sybil-clusters.json` `ba4b22b326314960a6f4ba54d0304de1fe66f9372681d98b495a723346895a8b`

**影响（为什么是阻断而非观察项）**

- 名单为空时 FA 因子按各自契约回退（famous/smart/notorious/machine/sybil/cheatCrew/gmgnProfiled 等 → 0 或 null；`holdersExSybil` 退化为未剔簇）。对照生产策略包 v185：
  1. **P27 `high_hold_retail` 永不触发**：condition 含 `(famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)`，无名单恒 0 → false。**生产实证**：2026-12-25T08:18:28.595Z `贝果` P27 门拒信号（`famousLifetimeBuyN=1, smartLifetimeBuyN=3`）；08:17:58Z 同票 P27 第 1 次触发。
  2. **P20 `market_maker_rhythm_pit` 条件收紧**：含 `(famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100 OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.72))`；P20 另要求 `currentVsLaunchPct >= 212`，故无名单时只剩流动性子句，所有「famous 买过但流动性子句不满足」的帧都会丢失（`famousBuySharePct/famousHoldSharePct` 恒 0 反而从 ≤20/≤15 侧放松，但 OR 臂缺失为主导）。
  3. **卖出过滤门失效**：SPT8 的 `ultra_cap`（marketCap≥27）、`high_cap`（≥13.4）policy 全门激活（famousHold/smartHold/machineHold），`mid_cap`（≥8.1）famousHold 激活（`sell-point-type-router.js:202-229`）；无名单时 `sinceLastFamousBigBuySec`/`sinceLastSmartBigBuySec` 恒 null、`recentFamousSellBnb` 恒 0、`machineNetBuy180` 恒 0 → 三在场门永不拦（JS 会拦）；同时 `highProfitNoBackingExit`（`famousLifetimeBuyBnb < 0.47`）退化为只剩 `peakProfitPct>=180 ∧ tokenAgeSec>=30`（更易卖）。
  4. **FP 显式激活臂永不命中**（政策已激活）：`mm_machine_net_buy_heavy`（`factor-pre-buy-check.js:4428`，machineNetBuy180）、`mm_notorious_holder`（`:3883`，notoriousWalletCircPct/SupplyPct）、`hmct_sybil_cluster_thin`（`:4851`，sybil 缺失即 fail-open 不命中）、`high_hold_sybil_cluster_overhang`（`:4648`）、`mm_early_sellpoint_famous_sell_high`（`:3694`，recentFamousSellBnb）。**生产实证**：08:18:24.112Z `QPACK` P26 第 1 次触发被 `factor_gate_mm_machine_net_buy_heavy` 拒（metadata：`famousLifetimeBuyN=2, smartLifetimeBuyN=1, machineNetBuy180=0.8066, notoriousWalletCircPct=6.06`）——Rust 无名单时该门不会命中，QPACK 将进入后续门链（可能成交）。
  5. **其它卖腿/因子失真**：`stallStop` 稀疏形状含 `holdersExSybil`（无 sybil 名单 → 剔簇失效）；`famous*` 行为分组 16 键、`maxCopyWalletHolderCircPct`、`smartCopyWalletCircPct`、`gmgnProfiledBuyerPct`、`cheatCrew*` 等均为回退值。

**修复建议（不在本轮改代码）**

- 在 live 启动链路（建议 `lifecycle.rs::initialize_data_sources` 在 fresh profiles 之后、策略引擎/收集器启动之前）按 JS 顺序调用 11 个加载器（fail-open warn，日志逐条与 JS 同文）；或新增 `FaRostersPort` 由 `ProductionPortsFactory` 注入，复用 `richer-backtest/src/prod.rs::init_fa_rosters_and_fresh_profile` 的实现（搬到共享层，避免 live/backtest 两份漂移）。
- 名单目录：显式 `--roster-dir`（默认 `config/rosters`，相对 cwd；或基于 `--base-config` 所在目录推导）；DB 名单（smartBot/sniper）复用 `StoreWalletRosterDb` 分页逻辑（`wallets` 表，182 当前均为 0 条，低影响但需同口径）。
- 启动日志补 11 行装载计数（与 JS 同格式），便于 runbook 直接断言。
- QA 门槛：虚拟影子同活跃窗与 JS live 对照，至少覆盖 P27 触发、P20 famous OR 臂、`mm_machine_net_buy_heavy`/`mm_notorious_holder` 命中、sell `famous_hold` 拦截四类反证；182 启动日志计数与 JS 逐条一致。

### 3.2 其余已核对为「一致」的关键实现（摘要）

| 主题 | Rust 证据 | 结论 |
|---|---|---|
| 策略包解析（按 `config.strategyId` 取 `strategy_library` 最新版）与 Gate0 / 点位类型覆盖 / 停用专属腿 | `richer-engine/src/abstract/strategy_pack.rs:847-940`；`richer-strategy/src/strategy/pack.rs`、`point_type.rs:319-450`；`lifecycle.rs:1103-1190` | 与 JS `_resolveStrategyPack` 同源；canary/虚拟影子已在 v185 上运行 |
| 版本常量与内嵌注册表（PT333/FP183/CF1/AF3/BPF3/SPT8；29 类型） | `richer-strategy/src/strategy/constants.rs:16-27`；`point_types_v1.json` | 本轮逐项与 JS 对比 0 差异 |
| `perCardBNB + cards` 计价 / Decimal 路径 / 现金门 | `config.rs:320-336,380-481`；`virtual.rs:84-109`；`live.rs:1027` | 逐表达式一致（`manualAmountBnb` > 卡牌模式 `perCardBNB×cards`；非卡牌 `tradeAmount`；ratio=1 走原式） |
| cardQuota 缺省/覆盖 | `config.rs:408-443`；`virtual.rs:98-105`；`live.rs:1209-1239`（成交 metadata `pointTypeCardQuota` 仅 configured 时写） | 与 JS 一致；本实验无 quota=ratio 1 |
| 买信号节流（3000ms / 15 / 0） | `config.rs:216-218`；`lifecycle.rs:1320-1335`；`buy_signal_throttle.rs:104-118`；`buy_path.rs:1070`（admit 即记账、被拦不记账） | 一致；`metrics.buy_signal_throttled` 与日志文本同 JS |
| 腿级触发帽/冷却（maxTriggers/triggerCooldownSec） | `gate_orchestrator.rs:554-609`；`buy_path.rs:960,1253,1296` | 一致（耗尽剔除→次腿顶上；`normal` 丢弃仍消耗） |
| live 额度/风控（reserve/maxPositionTokens/slippage/gas/tax/minOut/dust/熔断/持仓恢复） | `live.rs:417-640,1020-1345,1375-1620`；`traders/fourmeme.rs`、`flap.rs`；`receipt.rs:34-53`；`recover.rs:452-638` | 一致（含余额差实收、`settle_balance_read` 读零重试、全清精确 `ledgerQty`、PCS 外盘路由、卡账本 `trade` 重放） |
| 门链配置接入（cheat/BP/FP/AF、awaitMs/alwaysRecheck/activityExemptLevels/memSource/factorSellFilter） | `prod/gate.rs:40-140`；`cheat_service/types.rs:110-160`；`buy_point/service.rs:599`；`factor_sell_filter.rs` | 一致 |
| 外盘 watcher（毕业持仓 25% 回撤） | `external.rs:43-130`（默认 enabled；显式 false 才关） | 一致 |
| stats 30min 周期 + 9 键写回 | `lifecycle.rs::init_stats_config`；`richer-cli/src/engine_stats.rs`；`engine.rs`（B-LIVE-2 修复） | 一致（已 QA） |
| 持仓恢复与卡账本恢复 | `recover.rs:452-638`（trades FIFO 重放 + `cardTrade.after` + 链上 balanceOf 终裁 + 偏差 >1% warn） | 一致（当前 flat，0 持仓） |
| `--dry-run` / `--status` / 锁 | `engine.rs:587-710`；`instance_lock.rs`（同一 `/tmp/richer-js-exp-<id>.lock`） | 一致（`--dry-run` 取锁但不写状态/不启动 collector；`--status` 只读不取锁） |

### 3.3 非阻断缺口（需接受或补）

| 编号 | 缺口 | 证据 | 影响 | 建议 |
|---|---|---|---|---|
| G2 | `txReceiptViaWss` 未接线 | `config.rs:97,207` 解析；`live.rs` 无 `set_tx_seen_signal` 调用；`traders/base.rs:132` / `traders/mod.rs:285` 定义未生产使用；collector bridge 无 tx seen 通知 | 回执走 `fastReceiptPollMs=120ms`（上限 10s）+ `waitForTransaction`（`receipt.rs:34-53`），丢失 JS 的 WSS 快回执赛跑；仅延迟差异 | 接线 TxSeenSignal 并在 QA 里对照回执时延；或明确接受并留档 |
| G3 | live 不写 `config.strategyResolved` 审计 | JS `AbstractTradingEngine.js:658-696`；Rust 仅 `lifecycle.rs:1178` 内存持有（写库只在 `backtest_prod.rs`） | 策略库改版后审计快照停在 JS 末次解析；不影响交易 | 在 Rust live 启动后补 best-effort 写回（同 JS 形状）或留档接受 |
| G4 | live 启动日志无 pack/perCard/点位数/名单汇总行 | 对比 JS 07:12–07:13Z 日志 vs Rust canary 日志；Rust 仅 `backtest_prod.rs:296` 有 pack 行 | 运维断言只能靠 DB 信号/成交 metadata；R1 修复时建议同补 | 在 live 初始化补 `策略包解析`/`交易金额配置`/`pointType 激活`/11 行名单装载/`门链配置` |
| G5 | `metadata.trendFactors` 键集不等价 | QA `qa-m5-orchestration-verification.md:132-133`；生产信号实测 488–492 键 vs Rust 4 键 | 信号页/离线分析展示差；不参与触发/门/额度 | 待 OQ-M5-16 由 M1 收敛；切换后预留展示差异说明 |
| G6 | `corpusEnrich` 不迁（DIV-M5-CORPUS） | `divergence.json` DIV-M5-CORPUS | JS live 会异步补语料写 `raw_api_data/token_corpus`；Rust 不补采。仅影响语料/叙事离线，不影响本实验（全 signalGate 腿、无叙事腿） | 接受（Gate0 裁定） |

### 3.4 既有 B-LIVE-1 状态（本轮未改变）

- 当前 main `5518c2975` 仅含 B-LIVE-2 修复（`1442218bf`）与调查/QA 文档；**B-LIVE-1（live 实时触发漏触发 + 1.5–4.7s 滞后）仍 OPEN**。证据与建议见 `docs/rust-migration/gates/m5-live-zero-trigger-fix-report.md` 与 `qa-m5-live-stats-provider-verification.md` §6：Gate 5 不标；建议先无停盘成本的虚拟影子定位（分段埋点 + 同窗 JS 对拍），收敛后才排真实 live。
- 本轮确认：既有二进制 `rm-m5-canary-target/release/richer-cli` 构建于 `eca4db56b`（2026-12-25 14:38 本地时间），早于 `1442218bf`，**不可复用**。

---

## 4. 风险/阻断汇总

| 编号 | 级别 | 项 | 处置 |
|---|---|---|---|
| B-LIVE-1 | **阻断** | live 实时触发漏触发/时序滞后未闭合 | 修复 + QA PASS（同活跃窗虚拟影子与 JS 同 token 信号腿/次数/时序对齐）后再排切换 |
| R1 | **阻断** | live 未加载 FA 11 个名单 | 按 §3.1 修复 + QA（虚影对照 + 启动名单计数 + P27/门臂反证）后再切换 |
| G2 | 中/非阻断 | txReceiptViaWss 未接线 | 建议补；至少在 QA 里测回执时延并接受 |
| G3/G4/G5/G6 | 低/非阻断 | 审计写回/日志汇总/trendFactors/语料补采 | 建议 G4 随 R1 一并补；其余留档接受 |
| OPS-1 | 运维前置 | 现有 182 二进制过期 | 必须从含全部修复的 main commit 重建并断言 commit/sha/版本 |
| OPS-2 | 运维前置 | 磁盘 94%（11G 空） | 构建前 `df -h`；至少预留 ~3–5G；勿删他人目录（`rm-m2-perf5*` 等属其它会话） |
| OPS-3 | 运维前置 | 运行中回测 `f717e22c`（08:15Z 起） | 切换前确认已退出（无 `richer-cli backtest` 进程/DB 无 running backtest） |
| OPS-4 | 运维前置 | cron 06:30/22:30 UTC 自动 pull 主树 | 切换窗口避开 06:25–06:40 / 22:25–22:40 UTC；主树仅用于 `config/default.json`+`.env`+`config/rosters` 读取，断言 config hash |
| OPS-5 | 运维前置 | 单写者/锁/实验行红线 | 全程同一 `/tmp/richer-js-exp-<id>.lock`（JS/Rust 互通）；停 JS 确认退出+锁释放+DB stopped 后再起 Rust；绝不删实验行（canary `2cc7a481` 保持 stopped 留行） |

---

## 5. 切换 runbook（待测试/QA 通过后执行；本轮不执行）

> 角色提示：以下每一步都在 182 上执行；除「切换步（5.3–5.5）」「回滚（5.9）」为明确的实盘操作窗口外，其余均为只读/构建。所有命令使用隔离 worktree + 独立 target，不改 182 主树已跟踪文件。**建议先由用户在批准窗口内确认 `FIX_COMMIT` 与窗口时间后执行。**

### 5.0 前置闸门（全部必须为真，缺一不做）

| 闸门 | 判定 | 证据 |
|---|---|---|
| G-A **B-LIVE-1 关闭**：修复提交已合入 main 且独立 QA PASS（虚拟影子同活跃窗与 JS live 对齐：同 token/同腿/次数/时序；无 1.5–4.7s 系统滞后） | 必需 | QA 报告 + 影子日志/重放 JSON |
| G-B **R1 关闭**：live 加载 11 个 FA 名单并 QA PASS（启动日志 11 行计数与 JS 一致；P27/`mm_machine_net_buy_heavy`/`mm_notorious_holder`/sell `famous_hold` 反证通过） | 必需 | QA 报告 + 虚影对照 + 182 启动日志 |
| G-C 可选但强烈建议：真实 live 短维护窗 canary（同钱包，完成 ≥1 笔真实买+卖闭环、回执/余额差/DB 行/优雅停/额度断言）。现有 `2cc7a481` **按用户口径保持 stopped 留行（不重启/不改配置/不删除）**；若需新的 canary 验收，仅新建新行并保留全部行 | 建议 | canary 运行报告 |
| G-D 构建与版本闸门 | 必需 | §5.1 输出（`FIX_COMMIT` 是 `origin/main` 祖先/等于、版本常量 PT333/FP183/CF1/AF3/BPF3/SPT8、pack v185、sha256 记录） |
| G-E 环境闸门 | 必需 | 磁盘 ≥3G；无其它引擎（`pgrep -af "richer-cli engine|main.js start-experiment"` 仅生产 JS）；DB 无 running backtest（或确认用户允许）；cron 窗口外；主树 `config/default.json` sha256 与预期一致；`config/.env` 存在且含 `ENCRYPTION_KEY/SUPABASE_* /ANKR_WS_URL/TELEGRAM_*` |
| G-F 状态闸门 | 必需 | 记录当前生产 PID/锁/DB status/started_at/余额/持仓（当前 flat；若届时持仓，先核对链上 balanceOf 并确认恢复路径） |

### 5.1 构建与版本断言（隔离 worktree + 独立 target）

```bash
# 在 182（勿在主树构建；FIX_COMMIT=通过 QA 的 main 提交，先由人工填入）
FIX_COMMIT=<FIX_COMMIT_SHA>
cd /home/ubuntu/richer-js
git fetch origin main                              # 只更新 refs，不改工作树
git merge-base --is-ancestor "$FIX_COMMIT" origin/main && echo "ANCESTOR_OK"   # 须打印 ANCESTOR_OK

# 隔离 worktree（不存在则新建；已存在则先确认干净并 checkout 目标提交）
git -C /home/ubuntu/rm-m5-live rev-parse HEAD 2>/dev/null || \
  git worktree add --detach /home/ubuntu/rm-m5-live "$FIX_COMMIT"
cd /home/ubuntu/rm-m5-live
git checkout --detach "$FIX_COMMIT"
test "$(git rev-parse HEAD)" = "$FIX_COMMIT" && echo "HEAD_OK"

# 版本打印并断言（红线条 15）
grep -n 'POINT_TYPE_VERSION\|FACTOR_PREBUY_VERSION\|SELL_POINT_TYPE_VERSION\|CHEAT_FACTOR_VERSION\|ACT_FRONT_FACTOR_VERSION\|BUY_POINT_FACTOR_VERSION' \
  rust/crates/richer-strategy/src/strategy/constants.rs
# 期望：PT333 / FP183 / SPT8 / CF1 / AF3 / BPF3

source "$HOME/.cargo/env"
export CARGO_TARGET_DIR=/home/ubuntu/rm-m5-live-target
df -h /home/ubuntu | tail -1                       # 记下可用空间（≥3G）
RUSTFLAGS="-D warnings" cargo build --release --locked --offline -p richer-cli
sha256sum /home/ubuntu/rm-m5-live-target/release/richer-cli
```

只读冒烟（此时生产 JS 仍在跑，不取锁的只有 `--status`/`exp-types`）：

```bash
BIN=/home/ubuntu/rm-m5-live-target/release/richer-cli
"$BIN" status | head -c 400; echo
"$BIN" engine --status -e a000d92c-a5d9-46f2-96e1-b69de60ad3cc
# 期望输出 status=running（不取锁、不写库）
"$BIN" exp-types a000d92c-a5d9-46f2-96e1-b69de60ad3cc \
  "normal,epr_absorption,high_hold_retail,mm_early_confirm,mm_early_sellpoint,market_maker_late_pit,market_maker_rhythm_pit,quiet_hold_low_turnover,market_maker_regular_pit,mm_early_organic_momentum,early_pullback_hold_refined,high_momentum_cool_turnover"
echo "exp-types exit=$?"                          # 期望 0
```

### 5.2 切换前快照（只读；写入运维记录）

```bash
ID=a000d92c-a5d9-46f2-96e1-b69de60ad3cc
LOCK=/tmp/richer-js-exp-$ID.lock
date -u +%FT%TZ
cat "$LOCK"; echo
PID=$(python3 -c "import json;print(json.load(open('$LOCK'))['pid'])")
ps -p "$PID" -o pid,etime,cmd
git -C /home/ubuntu/richer-js rev-parse HEAD
sha256sum /home/ubuntu/richer-js/config/default.json      # 期望 f510b970…40f96（与构建/本地一致）
ls /home/ubuntu/richer-js/config/rosters | wc -l         # 期望 11
# DB 快照（只读）
cd /home/ubuntu/richer-js && node - <<'EOF'
require('dotenv').config({path:'./config/.env'});
const {dbManager}=require('./src/services/dbManager.js'); const c=dbManager.getClient();
(async()=>{
 const {data:r,error}=await c.from('experiments').select('id,status,trading_mode,started_at,stopped_at,stats').eq('id','a000d92c-a5d9-46f2-96e1-b69de60ad3cc').maybeSingle(); if(error)throw error;
 console.log('EXP', JSON.stringify(r));
 const {count:tr}=await c.from('trades').select('id',{count:'exact',head:true}).eq('experiment_id',r.id);
 const {count:sg}=await c.from('strategy_signals').select('id',{count:'exact',head:true}).eq('experiment_id',r.id).eq('signal_type','BUY');
 console.log('trades_total',tr,'buy_signals_total',sg);
 process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
EOF
# 链上与持仓（此前日志/DB 口径；当前应 flat 0 持仓）
grep -a "SyncHoldings" /home/ubuntu/richer-js/logs/live-start-a000d92c-r2-20261225.out | tail -1
```

### 5.3 优雅停 JS 生产 live（触发单写者切换；**执行窗口由用户批准**）

```bash
ID=a000d92c-a5d9-46f2-96e1-b69de60ad3cc
LOCK=/tmp/richer-js-exp-$ID.lock
PID=$(python3 -c "import json;print(json.load(open('$LOCK'))['pid'])")
echo "stopping JS PID=$PID"
kill -TERM "$PID"        # 单次 SIGTERM；JS 约 2s 内优雅退出（canary 实证）
for i in $(seq 1 30); do kill -0 "$PID" 2>/dev/null || break; sleep 1; done
ps -p "$PID" -o pid,cmd 2>/dev/null || echo "JS_EXITED"
ls -l "$LOCK" 2>/dev/null || echo "LOCK_RELEASED"
# 核对日志尾与 DB status
tail -20 /home/ubuntu/richer-js/logs/live-start-a000d92c-r2-20261225.out | cut -c1-220
# （粘贴 5.2 的 DB 只读脚本，期望 status=stopped、stopped_at 非空；trades/signals 计数不变）
# 核对无残留引擎进程：
pgrep -af "main.js start-experiment|richer-cli engine" || echo "NO_ENGINE_PROC"
```
- 若 30s 仍未退出：**不要直接 SIGKILL**；检查进程栈/日志；按运维升级处置（SIGKILL 会跳过 stop 钩子，必须人工核对 DB status/锁/链上未确认交易后再继续）。
- 若停 JS 时仍有未平仓持仓：记录持仓 token/数量（DB FIFO + 链上 balanceOf 终裁），Rust 启动后核对 `live 持仓恢复完成` 与 `cardTrade.after` 重放；当前预计 flat。

### 5.4 Rust dry-run 预检（JS 已停、锁空闲）

```bash
BIN=/home/ubuntu/rm-m5-live-target/release/richer-cli
cd /home/ubuntu/richer-js
"$BIN" engine -e a000d92c-a5d9-46f2-96e1-b69de60ad3cc \
  --dry-run --approve-live --force \
  --base-config /home/ubuntu/richer-js/config/default.json \
  --env-file /home/ubuntu/richer-js/config/.env \
  > logs/rust-dryrun-a000d92c-$(date -u +%Y%m%dT%H%M%SZ).log 2>&1
echo "dryrun exit=$?"    # 期望 0
tail -3 logs/rust-dryrun-a000d92c-*.log | tail -3
# 期望最后一行 JSON：{"ok":true,"dryRun":true,"initialized":true,"experimentId":"a000d92c…","tradingMode":"live","engineKind":"fourmeme","platforms":["fourmeme","flap"],"status":"stopped"}
# 预检：不写 DB status（仍为 stopped）、锁已释放、无发单（dry-run 不 start collector）
```
- 期望 dry-run 日志出现：`发单 RPC: ANKR HTTP`、`live 执行层 | gas 竞价=4×/最低 0.2 gwei/上限 10 gwei | 高税拒买阈值=300 bps`、`live 交易器就绪 | 钱包 0xc3c9… 链上 0.62xx BNB（reserve 0.01） BNB/USD≈… 滑点 20% gas≤10gwei`、`live 持仓恢复完成: N 个代币, cash=…`、`外盘订阅=on 回撤线=25%`。
- **R1 修复后**还须出现 11 行名单装载（计数期望：跟单簇 351 / 极著名 51 / 行为分组 41 / 臭名昭著 5 / 聪明钱 213 / 机器 1734 / GMGN 画像 5271 / sybil 829 / 作弊团队 6 / smart_bot 0 / sniper 0）；**若缺失或为 0 → 立即中止，不得启动（回滚见 5.9 直接起 JS）**。
- dry-run 不提供 pack/perCard 汇总行则跳过此处断言，由 5.6/5.7 的 DB 断言覆盖。

### 5.5 启动 Rust 引擎（直接绑定生产实验 id `a000d92c`；不新建实验行）

```bash
BIN=/home/ubuntu/rm-m5-live-target/release/richer-cli
ID=a000d92c-a5d9-46f2-96e1-b69de60ad3cc
cd /home/ubuntu/richer-js
TS=$(date -u +%Y%m%dT%H%M%SZ)
LOG=logs/rust-live-a000d92c-$TS.log
setsid nohup "$BIN" engine -e "$ID" --approve-live --force \
  --base-config /home/ubuntu/richer-js/config/default.json \
  --env-file /home/ubuntu/richer-js/config/.env \
  > "$LOG" 2>&1 &
echo "started; log=$LOG"
```
- 可选短窗模式（首轮保守验证；到点自动优雅停止，之后需再以常驻模式重启一次，期间有采集空洞）：
  `... engine -e "$ID" --approve-live --force --max-runtime-ms 1800000 ...`（30min；canary 曾用 1800000）。建议采用「**常驻启动 + 5.6 分钟级断言 + 首笔成交断言 + 异常即停回滚**」，避免多一次停/起与进程态重置；若用户偏好自动兜底再叠加 `--max-runtime-ms`（如 21600000 = 6h）。
- 启动后立即：
```bash
sleep 3
pgrep -af "richer-cli engine -e $ID"
cat /tmp/richer-js-exp-$ID.lock; echo
head -30 "$LOG" | cut -c1-240
```

### 5.6 启动后 0–5 分钟断言清单（**额度对齐断言核心**）

逐条对照（任一不符立即按 5.9 停 Rust 并回滚 JS）：

| # | 断言 | 期望 | 取证 |
|---|---|---|---|
| A0 | 进程/锁/DB 状态 | 仅 1 个 `richer-cli engine -e a000d92c…` 进程；锁 pid=该进程；DB `status=running`，`started_at` 为新值，`stopped_at=null` | `pgrep` / 锁文件 / DB 只读 |
| A1 | 启动日志关键行 | 见下方 `grep` 清单：`双平台模式已启用: fourmeme + flap`、`发单 RPC: ANKR HTTP`、`live 执行层 \| gas 竞价=4×/最低 0.2 gwei/上限 10 gwei \| 高税拒买阈值=300 bps`、`live 交易器就绪 \| 钱包 0xc3c9… 链上 0.62… BNB（reserve 0.01） BNB/USD≈… 滑点 20% gas≤10gwei`、`live 持仓恢复完成: 0 个代币, cash=28x.xx USD`、`外盘订阅=on 回撤线=25%`、`FA preFilter 已启用（11 个 age 区间）`、`SPT8`、`QuoteSet 持久映射加载`、`引擎启动` | Rust 日志 |
| A2 | 名单装载（R1 修复后） | 11 行计数与 JS 一致（351/51/41/5/213/1734/5271/829/6 + smart_bot 0/sniper 0） | Rust 日志（若 R1 修复未加日志 → 以虚影 QA 报告为准，且**必须**在 QA 里已断言） |
| A3 | 免检项 | `[ERROR]`=0、`落库失败`=0、`因子门异常`=0、`强制重连`=0 | `grep -ac` |
| A4 | 点位类型/门层生效 | 新落 BUY 信号 `metadata.pointType.version == "PT333"`；类型在 12 激活表内（非 normal 丢弃）；`metadata.signalGate.maxTriggers==3`、`triggerNo<=3`；`metadata.gateLayer`/`factorCheck`/`cheatCheck`/`buyPoint` 段落存在 | DB `strategy_signals`（启动后行） |
| A5 | 节流 | 同一 token 连续 BUY 信号间隔 ≥3000ms；单 token BUY 信号总数 ≤15（Rust 进程生命周期内）；单腿触发数 ≤3；日志出现 `买信号未发射（节流）` 不计失败 | DB + Rust 日志 |
| A6 | 首笔买入额度 | `trades.input_amount == "0.004"`（或 0.004 数值）、`metadata.amountInBnb == "0.004"`、`metadata.cardTrade == {cards:4,before:0(after 累计),after:...}`；日志 `live 买入 \| <sym> 0.004 BNB（滑点 20% gas≤10gwei）` | DB trades + 日志 |
| A7 | reserve/余额 | 买入前链上余额 ≥ 0.004+0.01；买入后余额 ≥ 0.01（reserve 不被击穿）；`SyncHoldings` 对账 cash = max(0, native-0.01)×bnbUsd | 日志 + DB |
| A8 | 成交实收/回执 | `trade_status=success`、`success=true`、`txHash` 非空且链上 receipt status=1；`output_amount` 为余额差实得；`unit_price` 与 amountIn/out 一致；Gas ≤10 gwei（bid=4× 链价，min 0.2 gwei） | DB + 链上只读 |
| A9 | 首笔卖出 sizing | 全清腿 `cardTrade.after==0`、`input_amount` 为账面全量（或链上余额钳制）、`metadata.sellPercentage==1`；1/2 卡腿按卡比例；`metadata.lane`/sellDebounce 留痕 | DB trades |
| A10 | stats 周期 | 30min 到点日志 `统计已保存`（无 `计算统计数据失败`），`experiments.stats` 9 键更新 | Rust 日志 + DB |
| A11 | 采集/quote | QuoteSet 加载完成、TokenCreate 回填与 collector 统计无异常（无 `wssOverflows`/`rpcErrors` 异常增长） | Rust 日志 |

推荐粘贴执行的 grep（日志文件 `LOG`）：

```bash
for pat in "双平台模式已启用" "发单 RPC" "live 执行层" "live 交易器就绪" "live 持仓恢复完成" "外盘订阅=on" "FA preFilter 已启用" "SPT8" "QuoteSet 持久映射加载" "引擎启动"; do
  printf '%-26s ' "$pat"; grep -ac "$pat" "$LOG"
done
for pat in '\[ERROR\]' "落库失败" "因子门异常" "强制重连"; do
  printf '%-26s ' "$pat"; grep -ac "$pat" "$LOG"
done   # 均应 0
# 名单行（R1 修复后）
grep -a -E "加载.*名单" "$LOG" | cut -c1-200
```

### 5.7 首笔成交/卖出核对（发生即做；额度实测）

DB 只读查询模板（把 `SINCE` 换成 Rust `started_at`）：

```bash
cd /home/ubuntu/richer-js && node - <<'EOF'
require('dotenv').config({path:'./config/.env'});
const {dbManager}=require('./src/services/dbManager.js'); const c=dbManager.getClient();
(async()=>{
 const ID='a000d92c-a5d9-46f2-96e1-b69de60ad3cc';
 const {data:tr,error}=await c.from('trades').select('id,created_at,executed_at,token_symbol,token_address,trade_direction,trade_status,success,input_amount,output_amount,unit_price,tx_hash,metadata').eq('experiment_id',ID).order('created_at',{ascending:false}).limit(5);
 if(error) throw error;
 for (const t of tr||[]) {
   const m=t.metadata||{};
   console.log(JSON.stringify({ts:t.created_at, ex:t.executed_at, sym:t.token_symbol, dir:t.trade_direction, st:t.trade_status, in:t.input_amount, out:t.output_amount, px:t.unit_price, tx:t.tx_hash, cardTrade:m.cardTrade, amountInBnb:m.amountInBnb, bnbReceived:m.bnbReceived, sellPct:m.sellPercentage, pointType:m.pointType, dustClose:m.dustClose}));
 }
 process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
EOF
```

判定：
- 首笔买入必须为 `input_amount=0.004`（=0.001×4，不得出现 0.05/0.1 默认回退）、`cardTrade.cards=4`、`pointType` 属于 12 激活类型、`signal_id` 非空且对应信号 `execution_status=executed`。
- 若首笔超过 0.004（如 0.05/0.1）：**立即停 Rust（5.9）并回滚 JS**，保留 DB 行与日志作为事故证据。
- 卖出核对 `cardTrade` 与 `sellPercentage`、`bnbReceived`、`txHash` 回执、reserve。

### 5.8 运行期监控与完整性三条

- 日志：`[ERROR]`、`落库失败`、`因子门异常`、`强制重连` 计数恒 0；`统计已保存` 每 30min 出现；`SyncHoldings` 每 5min 与链上一致（`持仓 N 个` 与账本一致）。
- 进程/锁：锁 pid 不变（除非重启）；无第二写者（`pgrep -af "main.js start-experiment|richer-cli engine"` 仅 Rust 1 个）。
- DB：`strategy_signals`（BUY/SELL、`metadata.pointType.version=PT333`、`gateLayer` 段、`signalGate.triggerNo`）、`trades`（每笔金额/cardTrade/txHash）、`experiments.stats`。
- 观察窗建议：至少 30–60 分钟 + 首笔成交闭环；期间出现任一 A1–A11 不符或 ERROR/落库失败 → 走 5.9。

### 5.9 回滚（Rust → JS；单次 SIGTERM 停 Rust）

```bash
ID=a000d92c-a5d9-46f2-96e1-b69de60ad3cc
BIN=/home/ubuntu/rm-m5-live-target/release/richer-cli
RPID=$(pgrep -f "richer-cli engine -e $ID" | head -1)
echo "stopping Rust PID=$RPID"
kill -TERM "$RPID"                # 单次 SIGTERM（二次信号=立即强退 128+15，勿连发）
for i in $(seq 1 30); do kill -0 "$RPID" 2>/dev/null || break; sleep 1; done
ps -p "$RPID" -o pid,cmd 2>/dev/null || echo "RUST_EXITED"
ls -l /tmp/richer-js-exp-$ID.lock 2>/dev/null || echo "LOCK_RELEASED"
# 核对 Rust 日志尾：收到 SIGTERM -> 引擎停止 totalTrades=undefined -> 引擎已停止: 实验 … metrics=… -> 优雅停止完成 -> 最终 JSON {…,"finalStatus":"stopped","stoppedBySignal":"SIGTERM"}
RUST_LOG=<本次 Rust live 日志路径，如 logs/rust-live-a000d92c-<TS>.log>
tail -8 "$RUST_LOG" | cut -c1-220
# 核对 DB：status=stopped、stopped_at 非空；若停时有持仓，先核对链上持仓/余额（未平仓按恢复逻辑，禁止删行）
```
随后重启 JS（182 主树；当前主树 HEAD 即上次生产 JS 代码 `3edb9f6e3`，**不要先 pull**，除非明确要换 JS 版本；若回滚时已越过 06:30/22:30 UTC cron pull 窗口，先核对主树 HEAD 是否仍为 `3edb9f6e3`，变了须评估后另决）：

```bash
cd /home/ubuntu/richer-js
TS=$(date -u +%Y%m%dT%H%M%SZ)
setsid nohup node main.js start-experiment -e a000d92c-a5d9-46f2-96e1-b69de60ad3cc --force \
  > logs/live-start-a000d92c-r3-$TS.out 2>&1 &
sleep 5
pgrep -af "main.js start-experiment -e a000d92c"
cat /tmp/richer-js-exp-a000d92c-a5d9-46f2-96e1-b69de60ad3cc.lock; echo
grep -a -E "策略包解析|pointType 激活|交易金额配置|live 执行层|门链配置|live 交易器就绪|live 持仓恢复完成|外盘订阅|引擎启动 mode=live" logs/live-start-a000d92c-r3-$TS.out | cut -c1-260
for p in '\[ERROR\]' "落库失败" "因子门异常" "强制重连"; do printf '%s ' "$p"; grep -ac "$p" logs/live-start-a000d92c-r3-$TS.out; done
```
回滚后核对：DB `status=running`（新 `started_at`）、日志无 ERROR、`live 持仓恢复完成: N 个代币` 与停 Rust 前持仓一致、`交易金额配置 | tradeAmount=0.1 | 卡牌模式 perCardBNB=0.001`、`门链配置 … maxPerToken=15`、`策略包解析 | trading-standard-v1 v185 | 买11/40 腿`。

### 5.10 与 canary `2cc7a481` 的关系 / 单写者 / 实验行

- `2cc7a481-7b79-49b9-b9e2-44a1386f36b3`（`rust-live-canary-20261225`）：**保持 stopped 留行**——不重启、不修改、不删除、不清理。
- 生产 `a000d92c`：**同一实验 id** 由 JS 直接切换到 Rust，不新建实验行；`strategy_signals`/`trades`/`stats` 连续挂在同一 id 下。
- 单写者：全程同一把锁 `/tmp/richer-js-exp-<id>.lock`（JS 与 Rust 同 tag/同路径；锁判活按 pid 命令行是否含实验 id）。顺序固定：**JS 退出 + 锁释放 + DB stopped → Rust 启动**；回滚同理。
- 重启语义提示（两引擎相同）：`buySignalMaxPerToken` 计数、signalGate 触发计数/冷却、FA 状态、TokenPool 均为进程内存态，切换即重置；切换后候选池从新 token_create 起（+ 恢复的持仓票），与任何一次 JS 重启一致；不是额度偏差。
- **红线**：绝不删除任何实验行/信号/成交（含 canary、虚拟影子、误跑行）；不改 DB 手工补数；不改 182 主树已跟踪文件；构建/运行只用隔离 worktree/独立 target 与绝对 `--base-config/--env-file`；`richer-cli` 运行 cwd 固定在 `/home/ubuntu/richer-js`（保证 `config/rosters` 等相对文件在 R1 修复后可达）。

---

## 6. 可复制命令速查（182）

### 6.1 只读健康/状态（随时可跑）

```bash
ID=a000d92c-a5d9-46f2-96e1-b69de60ad3cc
LOCK=/tmp/richer-js-exp-$ID.lock
ps aux | grep -E "main\.js start-experiment|richer-cli (engine|backtest)|node src/narrative" | grep -v grep
cat "$LOCK" 2>/dev/null; echo
ls -lt /home/ubuntu/richer-js/logs/live-start-a000d92c*.out /home/ubuntu/richer-js/logs/rust-live-a000d92c*.log 2>/dev/null | head -5
df -h /home/ubuntu | tail -1
# 运行中实验 / 回测（只读）
cd /home/ubuntu/richer-js && node - <<'EOF'
require('dotenv').config({path:'./config/.env'});
const {dbManager}=require('./src/services/dbManager.js'); const c=dbManager.getClient();
(async()=>{
 const {data,error}=await c.from('experiments').select('id,experiment_name,status,trading_mode,started_at').in('status',['running','initializing']).order('started_at',{ascending:false});
 if(error) throw error; for (const r of data||[]) console.log(JSON.stringify(r));
 process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
EOF
```

### 6.2 日志完整性三条（任一引擎）

```bash
L=<engine log file>
for p in '\[ERROR\]' "落库失败" "因子门异常" "强制重连"; do printf '%-10s ' "$p"; grep -ac "$p" "$L"; done
```

### 6.3 生产额度对齐一次性只读核对（切换后）

```bash
cd /home/ubuntu/richer-js && node - <<'EOF'
require('dotenv').config({path:'./config/.env'});
const {dbManager}=require('./src/services/dbManager.js'); const c=dbManager.getClient();
(async()=>{
 const ID='a000d92c-a5d9-46f2-96e1-b69de60ad3cc';
 const {data:exp}=await c.from('experiments').select('status,started_at,config').eq('id',ID).maybeSingle();
 console.log('status',exp.status,'started_at',exp.started_at,'perCardBNB',exp.config.positionManagement&&exp.config.positionManagement.perCardBNB,'maxPerToken',exp.config.fourmemeWs.buySignalMaxPerToken,'cooldownMs',exp.config.fourmemeWs.buySignalCooldownMs);
 const since=exp.started_at;
 const {data:tr}=await c.from('trades').select('created_at,token_symbol,trade_direction,trade_status,input_amount,output_amount,metadata').eq('experiment_id',ID).gte('created_at',since).order('created_at',{ascending:true}).limit(20);
 for (const t of tr||[]) console.log('TRADE',JSON.stringify({ts:t.created_at,sym:t.token_symbol,dir:t.trade_direction,st:t.trade_status,in:t.input_amount,card:t.metadata&&t.metadata.cardTrade,pt:t.metadata&&t.metadata.pointType,amountInBnb:t.metadata&&t.metadata.amountInBnb}));
 const {data:sg}=await c.from('strategy_signals').select('created_at,token_symbol,metadata').eq('experiment_id',ID).eq('signal_type','BUY').gte('created_at',since).order('created_at',{ascending:true}).limit(20);
 for (const s of sg||[]) { const m=s.metadata||{}; console.log('SIG',s.created_at,s.token_symbol,m.pointType&&m.pointType.type,m.pointType&&m.pointType.version,m.signalGate&&m.signalGate.triggerNo,m.signalGate&&m.signalGate.maxTriggers,m.execution_status,m.execution_reason); }
 process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
EOF
```

---

## 7. 本轮未做事项与证据位置

- **未做**：未执行任何切换/停止/启动/发单；未写 DB；未改实验行；未改 182 主树/配置/锁；未 push；未合 main；未删除任何实验行；未触碰运行中回测 `f717e22c` 与 narrative worker。
- 只读操作：`ssh` 只读查询（`ps`、`df`、`crontab -l`、日志 `grep/tail`、`git rev-parse`、`sha256sum`、`node` DB `select`、`richer-cli engine --status` 只读）；本地隔离 worktree 只读分析（策略包 479f3109 拉取到 `/private/tmp/pack-479f3109.json`、JS/Rust 注册表对比脚本）。
- 证据文件（182）：`/home/ubuntu/richer-js/logs/live-start-a000d92c-r2-20261225.out`（生产 JS 当前轮日志）、`/home/ubuntu/richer-js/logs/experiment-a000d92c-…-2026-12-25.log`、`/home/ubuntu/rm-canary-evidence/rust-canary-engine.log`（Rust canary）、`/home/ubuntu/rm-live-trigger-evidence/*`（B-LIVE-1 证据）。
- 关键代码引用汇总：
  - JS：`src/trading-engine/implementations/FourMemeWssTradingEngine.js:262-283,515-527,711-797,1016-1023,4370-4384,4765-4931,5033-5071,5967-5996`；`src/trading-engine/core/AbstractTradingEngine.js:658-696,2643-2652`；`src/trading-engine/core/BuySignalThrottle.js:34-37`；`src/market-analysis/sell-point-type-router.js:187-247`；`src/market-analysis/factor-pre-buy-check.js:3694,3883,4428,4648,4851`。
  - Rust：`crates/richer-engine/src/config.rs:138-222,320-481`；`abstract/lifecycle.rs:1296-1350,1377-1395,1446-1450,1512-1522`；`abstract/live.rs:417-640,1020-1345,1375-1620`；`abstract/virtual.rs:31-49,84-109,578-645`；`abstract/buy_path.rs:225-250,360,755-790,902-1000,1045-1136,1227-1300,1402`；`abstract/gate_orchestrator.rs:554-609`；`abstract/recover.rs:452-638`；`abstract/external.rs:43-130`；`abstract/live/adapters/prod/gate.rs:40-140`；`abstract/live/adapters/prod/system.rs:137-257`；`traders/{fourmeme,flap,gas,base,receipt,pre_trade_check}.rs`；`crates/richer-core/src/buy_signal_throttle.rs:104-118`；`crates/richer-strategy/src/strategy/constants.rs:16-27`、`point_types_v1.json`、`point_type.rs:319-450,1318-1365`；`crates/richer-fa/src/{lib.rs:314-395,rosters.rs,shared.rs,config.rs}`；`crates/richer-backtest/src/prod.rs:484-860`；`crates/richer-cli/src/{engine.rs,instance_lock.rs,exp_tools.rs,backtest_prod.rs}`。
