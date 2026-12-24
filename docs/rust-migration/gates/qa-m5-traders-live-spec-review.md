# QA 复验报告：M5 traders-live r2 + Lead O-15 依赖裁定

- 审阅人：rm-qa（独立复验）
- 日期：2026-12-24
- 审阅对象（commit `82e51811`；复验期间仓库 HEAD `1f315a97`，目标三档文件与 `82e51811` 逐字节一致）：
  - `docs/rust-migration/specs/richer-engine/traders-live.md`（r2，1611 行，sha256 `daeece3b10ab62259a879e15df32ec943e12bc6a279aafb8ac550860ae24b242`）
  - `docs/rust-migration/specs/richer-collector/external-market.md`（r3 + O-15 §8.4 item3，1330 行，sha256 `104efc8e2d3b66288fcd8b1c0fcfc2f5bc9a1e91202296e044276aebf4b591cf`）
  - `docs/rust-migration/specs/richer-core/core-pure-modules.md`（两行更新，1313 行，sha256 `a22633ead7f96aeb945985f25c6182b6a4886ed987504f349e0b86a2dc958f0d`）
- 上游交叉参照：`abstract-engine-mechanisms.md`（r4，sha256 `9cef8b155855399c711823ce0904df03211fa038e1b4257bb859f11ba4ff30e1`）、`divergence.json`（DIV-M5-LIVE-001/002/003、DIV-M5-CORPUS、DIV-M4-001/002/003）、`ledger.json`、`fixture-index.json`、`richer-web/web-server-core.md`、前置 QA 预审 `qa-m5-spec-review-traders-live.md`、复验 `qa-m2-m5-spec-reverify.md`。
- 方法：为避免环境 dataless/重负载，统一用 `git show 82e51811:<path>` 导出 `/tmp` 快照核对；JS 侧做源码静态抽查（行数、路径、关键方法、config 默认值、路由校验、测试锚文件名与计数），**未跑 DB/网络，未重跑重测试**；预审已记录的探针数值（ELON2028、妹珠、selector、tax null→0、BaseTrader log quirk、测试计数）已与 r2 文本逐项对照。

## 结论摘要

**初验结论（r2）：FAIL（NEEDS-FIX）**；**复验 2 结论（commit `c8a89964`，traders-live r3 / abstract r5 / external r4）：FAIL（窄口：仅 1 处一行残留 R1；K1–K8 实质闭合）——详见 §7**；**最终结论（复验 3，commit `cca75ddb`）：PASS（R1 与两条非阻断笔误已闭合，无新矛盾）——详见 §8**

| 校验项 | 结论 | 一句话理由 |
|---|---|---|
| B1 外盘权威去重 | **基本闭合（残留外部 spec 自相矛盾）** | traders-live 已删除重复定义并引用 external §2.7；但 external §8.4 item3 与同文件未改的「方案 A/B/依赖评审」措辞冲突 |
| B2 abstract 单写边界 | **未闭合** | 仅加 §0.4 边界表，abstract r4 未同步；§7.3/§8.2/§8.4 仍保留旧 live 语义（DIV-003/M4-001/M4-002/Decimal 原式不一致） |
| B3 ObservationSignalService | **r2 内闭合，跨档未闭合** | r2 已按 Lead B3 改为范围内迁移/不 fail-fast；abstract r4 仍把 Observation 列入 E8 fail-fast 与零调用矩阵 |
| B4 Gate 0 E1–E11 | **r2 内闭合，跨档未闭合** | r2 引用 abstract §3.6 且 O-2/O-3 闭合；但 abstract r4 E8 服务集仍含 `observationSignals`，与 r2「E8 排除」直接冲突 |
| B5 DIV-M5-LIVE-001/002/003 | **闭合** | 三个 DIV 已入 `divergence.json`，r2 各对应节/测试锚/fixture 均有安全契约；仅 DIV-003 措辞可再收紧 |
| B6 事实/数值/公式修正 | **原清单闭合，但新增 B8 段落引入新事实错误** | 原 14 项均已修；新展开的 TelegramNotifier / ExperimentEventService 契约含多处源码不符（路径、构造、退避、字段名、返回语义） |
| B7 测试锚/计数/基线红 | **闭合** | 40 绿 / 5 红、补列 3 绿 + 2 excluded + 第 5 红与预审实测一致 |
| B8 fixture/注入面/Rust 切片 | **未闭合** | fixture id/路径/schema 与 abstract §13.3/§16.2 不一致；`traders/`、`support/` 与 abstract §15.1 冻结树冲突；依赖图误含 `richer-backtest` |
| O-15 裁定一致性 | **核心选型一致，残留矛盾** | external §8.4 item3 与 traders-live §2.2/§8.1、core 两行均写明方案 A 自研/自研 U256/adapter-only 依赖；但 traders-live 三处仍写「方案 A/B 评审」，external 同文件其它处仍留 B/待评审措辞 |
| 24 OQ 状态表 | **24 CLOSED / 0 OPEN（形式成立）** | 24 行齐全；O-8 标「abstract 同步待办」、O-15 内部旧措辞与 CLOSED 冲突 |

**本次复验未发现新的交易器/引擎主路径行为性错误**（预审已核对的 9 交易器主体、live 执行/熔断/手工队列/恢复/外盘接缝、DIV-001/002/003 契约与 r2 描述一致；目标 JS 路径相对基线 `093732b3` 零 diff）。阻断点集中在**跨 spec 同步不一致 + 新增支撑模块契约事实错误 + fixture/切片契约不一致 + O-15 残留措辞**。

---

## 1. 复验基线核对

- `git show 82e51811:...` 三档 sha256 与任务给定值逐字一致；`abstract-engine-mechanisms.md` 在 HEAD 与 `82e51811` 同为 `9cef8b15…`（r4，未被 r2 同步）。
- 目标 JS 路径相对基线 `093732b3`：`src/trading-engine src/collectors src/web/services/ExecutorService.js src/web/services/ExperimentEventService.js src/services/TelegramNotifier.js src/web/routes src/utils/CryptoUtils.js src/run-engine.js main.js config/default.json` → `git diff --name-only` 为空。
- `git show 82e51811 --stat`：仅 3 文件（external-market 2 行改动级、core-pure-modules 2 行、traders-live 重写）；`divergence.json`/`ledger.json` 未改，条目已在库。
- 后续 `d2ac71ec`（`point_type.rs` 等）只动 `richer-analysis/richer-strategy` 与 fixture，不涉依赖/DecimalSpec，与 O-15 **无冲突**。
- 行数抽查（`wc -l`）：`ITrader 86 / TraderFactory 168 / index 100 / BaseTrader 859 / preTradeCheck 75 / FastLegacyNonceManager 116 / FourMemeDirectTrader 1207 / FlapPortalTrader 982 / PancakeSwapV2Trader 1538 / TxSeenSignal 76 / latency-trace 242 / experiment-instance-lock 152 / ObservationSignalService 178 / ExperimentEventService 183 / CryptoUtils 155 / FlapWssTradingEngine 65 / GangWssTradingEngine 94` 与 r2 一致。**但 `TelegramNotifier.js` 实际位于 `src/services/TelegramNotifier.js`（568 行），不是 spec 所写 `src/trading-engine/core/TelegramNotifier.js`**——见 K6。
- `config/default.json` 抽查与 r2 一致：`telegram.liveAlerts.enabled=true`；`fourmemeWs/flapWs.live` 均 `slippageTolerance:20, maxGasPrice:10, gasBidMultiplier:4, gasBidMinGwei:0.2, maxTaxBps:300, reserveNative:0.01, dustCloseValueBnb` 仅 fourmemeWs 列（flap 缺省回落引擎 0.0001）、`buyCircuitBreakerFailures` 未列；`externalMarket {enabled:true, drawdownSellPct:25, quoteRateTtlMs:30000, retryIntervalMs:15000, fetchTimeoutMs:8000}`；`gmgnPreBuy/accountHealthCheck/gmgnEntryCheck/gmgnWalletStats/onlineProfile.enabled=false`；`observationSignals` 无段；`faPreFilter` 无键（默认开）；根级 `preBuyCheck` 在场。

---

## 2. B1–B8 逐项闭合核对

### B1（外盘权威去重）— 基本闭合，external 文档残留矛盾

- r2 已删除原 §4.9 实现定义、§5.2 算法、§8.1 external 切片、§8.2 池发现、§8.4 external fixture、§9.1 external 测试；§4.8.10 只留 M5 接缝并引用 external §2.7（含 DIV-M4-001/002/003、EOQ-14）；§0.1/§0.3/§0.4 明确 `collector.external-market` 归 `richer-collector`（M4）；`ledger.json` 条目核对一致。
- init 失败语义已按 DIV-M4-001 改写（§4.8.10 L1080、§5.3 L1271），不再宣称「原内盘不自动卖」；`_handleGraduation` live 不自动卖（源码 L6242-6290：live 只告警 + arm external；virtual 才 `_emitGraduationSell`）与 r2 §4.8.10 L1077 一致。
- **残留（见 K8）**：external-market.md 本次只替换 §8.4 item3；同文件 item2 仍以「方案 B：引入 bigdecimal 等候选」陈述、§8.1 L1130/L1133 仍写 `ruint/alloy-primitives/bigdecimal` 为待评审候选、§10.2 L1222/L10.1 L1219 仍要求「提交十进制方案 A/B…Lead 签字后才能改 Cargo.lock」、§13 L1285 仍写「方案 A/B + 依赖闸门」。与 item3「O-15 CLOSED、固定方案 A、禁止 bigdecimal/num-bigint/ruint/alloy-primitives」形成同文件内部矛盾。

### B2（abstract 单写边界）— 未闭合

- r2 §0.4 给出唯一权威矩阵（traders 拥有 §3–§4.7 + §4.8/§4.10；abstract 拥有通用机制/E1–E11/写层/lock/tx_seen/latency/traits/冻结路径；external 拥有外盘）。方向正确。
- 但 abstract r4 实际未同步，仍保留完整 live 细则且与 r2 冲突（见 K2）：
  - §7.3.2 L1159 `_liveRecordTrade` 仍写「`await _reconcileLiveCash()` … 第二次 catch → return null」，无 DIV-M5-LIVE-003 异常隔离/永不抛/告警；
  - §7.3.3 L1175 / §7.3.4 L1195 仍写「失败只 log，不阻断」，未含 DIV-003 契约；
  - §7.3.4 L1200 `_executeSell` 仍写 f64 表达式 `bnbReceived*bnbUsd` / `qtySold*sellPrice`，与 r2 §4.8.6/§2.1 的 Decimal 原式（B6.4 修正）冲突；
  - §7.3.4 L1206 `_liveGraduatedInfo` 仍为旧形状（只有 `graduated/quoteToken`，无 DIV-M4-002 的 `dexPool`/DB 补全/FA true 短路规则）；
  - §8.2 L1248 `_loadHoldingsLive` 仍写 `若 _externalMarketWatcher → register`，与 r2/DIV-M4-001「降级态也必须注册」冲突；
  - §17.2 OQ-M5-11 仍 OPEN（traders 归属/接口冻结）、OQ-M5-12 仍称 externalMarket 归属待确认（external spec 已定）。
- r2 头部/§0.4 仍引用 `abstract-engine-mechanisms.md（r3）`，实际现行 r4；虽属版本串旧引用，也证明同步未落地。

### B3（ObservationSignalService）— r2 内闭合，跨档未闭合

- r2 §4.10.6.1 已完整落地 Lead B3 裁定：默认关（缺段/`enabled !== true` 零构造零调用）、在范围内迁移、显式 enabled 不 fail-fast；构造/init 抛错被引擎 catch → `_observationService=null` + `logger.error(...,'FourMemeWssTradingEngine', '观察信号机制启用失败，本次不启用: ...')`、交易继续；`observation.json` 无条件必含；§0.2/§4.10.6/§7/§8.1/§9.1/§9.2/§10 同步。
- 源码核对一致：`ObservationSignalService.js` DEFAULTS/RANGES/构造文案、`init()` 1000/页 range 重建、`evaluateCore`（alreadyBought→cap→conditions→interval→trigger，`marketCap > threshold` 严格）、`_save`（OBSERVE/hold/confidence null/metadata.observation 六键/trendFactors/不写 execution_status）、引擎 L605-627 catch 与 L2185 挂点（在 `_narrativeTriggerCheck` 后、FP retry/去抖前同步直调）均与 r2 相符。
- **跨档冲突（K1）**：abstract r4 仍把 `ObservationSignalService` 列为「不迁（Gate 0）」（§0.1 L39、§0.3 L75、§3.6 顶部 L473）、E8 服务集含 `observationSignals`（L526）、零调用矩阵要求不构造 `_observationService`（L531）、§12 L1078/1529、OQ-M5-1（L2014）均要求显式启用 fail-fast。

### B4（Gate 0 E1–E11）— r2 内闭合，跨档 E8 冲突

- r2 §0.2/§0.4/§1.1/§4.10.6/§4.11/§8.4：错误码 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`、聚合头/顺序/violations 唯一引用 abstract §3.6.1/§3.6.3/§3.6.4；固定顺序 `config(E1→E5→E6→E7→E8)→读策略包→M3 E2→E2b→resolveModules→标准校验→E3/E4`；E1 gang；E2/E2b；E3 四字段、E4 三字段（含 `narrativePrefetchCondition`，买+卖腿）；E5 仅实验 own key（base 根 preBuyCheck 不触发）；E6 permanentBlock；E7 OPB 根键+实验 ws 段；E8 五服务（含 `gmgnWalletStats`，明确排除 `observationSignals`）；E10 corpusEnrich base true 不拒；E11 backtest 忽略——与 abstract r4 §3.6 逐项同构（除 Observation 例外）。
- **冲突（K1）**：abstract r4 E8 服务集 `S={gmgnPreBuy,gmgnWalletStats,accountHealthCheck,gmgnEntryCheck,observationSignals}` 与 r2「E8 排除 observationSignals」矛盾；实现者按 abstract「唯一权威」会拒启 Observation。
- 另：r2 §0.2 L35 引用的「Gate 0 E1–E11」「抽象 §3.6.1/3.6.3/3.6.4」与 abstract 实际章节号/标题存在（已核）。

### B5（DIV-M5-LIVE-001/002/003）— 闭合

- `divergence.json` 三条均在且状态 `accepted-lead safety`（001 O-24 / 002 O-6 / 003 O-21），与 r2 §10 O-6/O-21/O-24 对应一致。
- 001：§4.4.6 step10/16、§4.4.7 step16、§5.1、§5.3、§6.1、§8.4 `div_m5_live_safety.json`、§9.1 `fourmeme_fallback_forbidden_div_001` 全覆盖「禁止跨函数回退/第二笔广播，首败 log error+失败/连败/冷却」；正常路径保留 JS 字节对拍。
- 002：§4.5.3/§4.7.4/§5.3/§6.1/§8.4/§9.1 覆盖两 trader 同构捕获 WSS 快路径 RPC 异常→warn→永续 pending 让位 `waitForTransaction`（不 reject/reset/重发/丢行），测试锚 `receipt_wss_transient_error_falls_back_wait_for_transaction_div_002` 与 `tx_seen_receipt_race.json` 到位。
- 003：§4.8.2/§4.8.4/§4.8.6/§5.3/§6.1/§8.4/§9.1 覆盖 `_reconcileLiveCash` try/catch、`_liveRecordTrade` 永不抛、Trade 必落/PM 重试/告警、链上成功不判失败/不计连败/不重买重卖；测试锚 `record_trade_reconcile_throw_isolated_div_003` 到位。
- JS 基线对照正确：`_liveRecordTrade` L1630-1666 实测确无 reconcile catch；`_executeSell` L4592-4597 Decimal 原式与 r2 一致；`_executeSellLive` L4990-5155 粉尘外置/ledgerQty/label 等与 r2 一致。
- 非阻断措辞：§4.8.2 L846「PM 记账必须落地」与同段「PM 服务持续失败则返回 null + 告警」略有张力，建议改为「必须尝试落地（首次+对账后重试）；持续失败则返回 null + alert，Trade 行兜底恢复」。

### B6（事实/数值/公式修正）— 原 14 项已闭合；新增段落有 2 组新事实错误

- 已闭合项核对：ELON2028 `3.33871591731095e-19`、妹珠 `609760.8506852507`/`609757.6680599683`、FastLegacyNonceManager 同步捕 delta（源码 L58-77 先 `const delta = this._nonceDelta` 再 await；sendTransaction L90-94 无 await 间隙）、`CryptoUtils` 对外恒 `数据解密失败`（源码 L71-102 与 r2 一致）、BaseTrader 直接构造 `this.log` quirk、selector 表（`0x87f27655`/`0xe671499b`/`0x0da74935`(4 参 sell)/`0xe63aaf36`(7 参)/`0xfc847c2b`/`0xef7ec2e7`/`0x62fafcca`；`0x0240f3d2` 非 v1 selector）、Flap tax null→0 quirk（源码 L243-263：`tokenState=null`→0/0 allowed、`{[12]:null,[13]:0}`→0/0 allowed、`{buyTaxRate:null}`→undefined→NaN 拒）、`dev` 7 键、PUT 收窄校验（源码 `executors.routes.js L89-108`）、O-20→O-15 引用。
- 但 B8 新展开的 **TelegramNotifier / ExperimentEventService 契约**存在多处源码不符（K6/K7），属于 B6 同类「事实错误」且会污染 `telegram_events.json` fixture。
- 其他核对：`preTradeCheck.js` 全分支与 r2 §4.1 一致；`FlapPortalTrader.buyToken` 并行 5 路/税门/L1/minOut 公式（L425-454）与 r2 §4.5.4 一致；`_executeSellLive` 余额核对/粉尘/毕业路由/PCS options/实收回落（L5000-5106）与 r2 §4.8.6 一致；manual routes 校验/文案/hard caps（`manual-trades.routes.js`）与 r2 §4.8.9 一致；`_consumeManualTrades` 2s interval（引擎 L1779-1783）与 r2 一致。

### B7（测试锚/基线红）— 闭合

- r2 头部与 §9.3：绿 40（原 35 + 补列 3 + excluded 补 2）/ 基线红 5；与预审实测逐项对上：`_test_experiment_instance_lock` 19/0、`_test_latency_trace` 27/0、`_test_fa_prefilter` 40/0、`_test_gmgn_wallet_stats_layer` 19/0、`_test_gmgn_wallet_stats_service` 39/0、第 5 红 `_test_graduated_pcs_routing`（24 断言后 TypeError `_tokenPool` @ L5513）；原 35 绿计数序列（33/29/18/20/50/14/13/31/11/8/8/43/7/27/17/5/6/16/14/81/20/26/40/41/24/10/46/56/8/24/44/41/43/18/25）与 r2 表一致；4 原红原因描述与预审一致；5 红处置明确（不夹带修 JS 测试，Rust 用 fixture 替代）。

### B8（fixture/注入面/Rust 切片）— 未闭合

- 注入面（§2.2）已补齐：DbGateway 表/方法/CAS/错误形状、ChainRpc 错误/超时/并发/feeData、AddressCodec checksum、Signer EIP-155、Clock/Timer/IdGenerator/Rng、Env/FS/ProcessProbe/Platform、AlertSink/EventSink/Collector/ExternalMarketWatcher/Logger/LatencyTracer；大部分与 abstract §11.1 对齐。
- 未闭合点：fixture id/路径/schema 与 abstract §13.3/§16.2 冲突（K5）；`traders/`、`support/` 切片与 abstract §15.1 冻结树冲突（K4）；依赖图误含 `richer-backtest`（K3）；Telegram/Event 契约事实错误污染 fixture（K6/K7）；O-15 残留措辞（K8）。
- 概念上已覆盖：§8.4 列齐 legacy_signing / tx_seen_receipt_race / wallet_matrix / buy_execution / sell_execution / restore / manual_queue / executors_routes / manual_trades_routes / gate0_failfast / observation（无条件）/ telegram_events / default_projection_zero_call / div_m5_live_safety / decimal_parity / crypto_vectors / gas_bid / nonce_recovery / balance_settle / base_trader_quirk / flap_tax_quote / flap_conversion / pcs_route / fourmeme_abi / dust_close / record_trade_clamp；但在名称/路径/schema 未统一前不能直接派录制。

---

## 3. Blocking 清单（最小修复）

### K1（blocking，跨 spec）abstract r4 未同步 ObservationSignalService（Gate 0 E8/零调用矩阵/§0.1/§0.3/§12/OQ-M5-1）

**证据**
- traders-live r2：§0.2 L38 / §4.10.6 L1162 / §4.10.6.1 L1182-1183 / §10 O-8 L1579 明确「E8 服务集排除 `observationSignals`；Observation 在范围内迁移、显式 `enabled:true` 不得 fail-fast、构造/init 失败仅告警禁用」。
- abstract r4（sha `9cef8b15…`，与 82e51811 同）：§0.1 L39 把 `ObservationSignalService` 列「不迁（Gate 0），显式 enabled:true → fail-fast」；§0.3 L75；§3.6 顶部 L473 禁止构造 `ObservationSignalService`；§3.6.3 E8 L526 服务集含 `observationSignals`；零调用矩阵 L531 要求不构造 `_observationService`；§12 L1078/L1081/L1529；OQ-M5-1 L2014。r2 §0.4 L64 自己也写明「abstract 目前仍把…需同步」，但未落地。
- 同一 `abstract-engine-mechanisms.md` 又被 r2 声明为 Gate 0 错误码/字段/文案的「唯一权威」（r2 §0.2 L35/43）。

**最小修复**：同步 abstract r4 的 Observation 边界：§0.1/§0.3/§3.6 顶部/§3.6.3 E8 服务集（剔除 `observationSignals`）/零调用矩阵（`ObservationSignalService` 除外，仅实验 `enabled:true` 构造）/§12 两处/OQ-M5-1（改记 Lead B3 例外），并更新说明引用 traders-live §4.10.6.1。或由 Lead 在两档写明确「Observation 以 traders-live §4.10.6.1 为准、E8 不含 observationSignals」冻结条款（不可留两份矛盾权威）。

### K2（blocking，跨 spec + B2 未闭合）abstract r4 §7.3/§8.2 仍保留与 r2 冲突的 live 细则且 OQ-M5-11/12 未闭合

**证据**
- abstract r4 §7.3.2 L1159 `_liveRecordTrade` 只描述首次 catch + 二次 catch 返回 null，未含 DIV-M5-LIVE-003 对 `_reconcileLiveCash()` 抛错的隔离/永不 throw/告警/Trade 必落；§7.3.3 L1175、§7.3.4 L1195 仍写「失败只 log，不阻断」。
- abstract §7.3.4 L1200 `legProceedsUsd = bnbReceived>0 ? bnbReceived*bnbUsd : (sellPrice>0 ? qtySold*sellPrice : 0)`（f64 直接乘）与 r2 §2.1 L130 / §4.8.6 L928 的 Decimal 原式（B6.4）冲突。
- abstract §7.3.4 L1206 `_liveGraduatedInfo` 仅 `{graduated, quoteToken}`，未含 DIV-M4-002 的 `dexPool`/DB payload 补全/FA true+DB 空保持 graduated=true 规则；与 r2 §4.8.6 L960、§4.8.3 L867 冲突。
- abstract §8.2 L1248 `若 _externalMarketWatcher → await _registerGraduatedHoldingsForExternalMarket()`，与 r2 §4.8.3 L867 / §4.8.10 L1080 的 DIV-M4-001 降级态必须注册冲突。
- abstract §17.2 OQ-M5-11（traders 归属/接口冻结）仍 OPEN、OQ-M5-12（externalMarket 归属）仍为提案；r2 §0.4 声称以 traders-live 为 traders 权威且 external 归 M4。
- r2 头部 L3/L6 与 §0.4 L64 仍写 `abstract-engine-mechanisms.md（r3）`，实际 r4；abstract §15.1 L1920 依赖图方向与 r2 §8.1 L1391 也不一致（见 K3）。

**最小修复**：由 Lead/spec owner 同步 abstract r4：§7.3/§8.2/§8.4 live 细则改为引用 traders-live（或逐字同步 DIV-001/002/003、DIV-M4-001/002、Decimal 原式、`_liveGraduatedInfo` 新形状）；关闭/迁移 OQ-M5-11/12；同步 r2 对 abstract 版本引用为 r4。若 Lead 选择「traders-live 为 live 面唯一权威」，须在 abstract 写入显式 override，删除/替换旧重复语义，避免实现者双读。

### K3（blocking，r2 内）依赖图误含 `richer-backtest`，违反 abstract §15.1 单向依赖红线

**证据**
- r2 §8.1 L1391：`richer-engine` 可依赖 lower crates（`richer-core/config/supabase/fa/strategy/analysis/backtest/collector`）——明确把 `richer-backtest` 列为 `richer-engine` 的低层依赖。
- abstract r4 §15.1「不可协商的路径/归属」第 4 条（L1920）：`richer-backtest → richer-engine → {richer-core, richer-strategy, richer-fa, richer-analysis, richer-collector}`；**`richer-engine` 禁止依赖 `richer-backtest`**（「删除旧稿『或反向』」）。M2/M5 共享模块也要求单向 `richer-backtest` 依赖 `richer-engine`。
- 另：r2 列表含 `richer-config`/`richer-supabase` 而 abstract 简表未列；需在冻结树/依赖表统一（`richer-config` 存在于 workspace，可与 Lead 确认允许边或经 core 注入）。

**最小修复**：删除 r2 §8.1 L1391 的 `backtest`，按 abstract 单向 DAG 写 `richer-engine 不依赖 richer-backtest`；若确需共享 `richer-engine::abstract`/`ledger`/`factor_adapter`，按 abstract §15.1 由 `richer-backtest` 依赖 `richer-engine`（复用而非反向）。同步 `richer-config`/`richer-supabase` 允许边到 abstract §15.1 或改为经注入 trait。

### K4（blocking，跨 spec）Rust 切片路径 `traders/`、`support/` 与 abstract §15.1 冻结树/路径红线冲突

**证据**
- r2 §8.1 L1355-1386 声明路径以 abstract §15.1 为冻结树，却在 `rust/crates/richer-engine/src/` 下新增顶层 `traders/`（mod/config/gas/pre_trade_check/nonce/receipt/approve/base/four_meme/flap/pancake_v2）与 `support/`（crypto/executors/telegram/event/observation）。
- abstract r4 §15.1 树（L1869-1914）仅列 `traits.rs/factor_adapter.rs/config.rs/abstract/*/engine/*/ledger/*/token_pool.rs/entities/*/lock.rs/tx_seen.rs`，无 `traders/`、`support/`；§15.1「不可协商」第 1 条 L1917 明确「`M5 扩展模块一律置于 richer-engine::abstract::* 或 engine::*`，不得改既有六路径」。
- external-market.md §8.2 L1141 已写「`richer-engine::traders` 持有 `PancakeSwapV2Trader`」，与 r2 一致但与 abstract §15.1 不一致；abstract O-15 适配器路径又写 `richer-engine::abstract::live::adapters`，而 abstract 树只有 `abstract/live.rs`（子模块未列）。

**最小修复**：由 Lead 在三档冻结唯一模块树：要么 abstract §15.1 增列 `traders/`、`support/`（并放宽第 1 条/注明 `abstract::live::adapters` 为 `live/adapters.rs` 或 `live.rs` 子模块），要么把 `support/*` 归入 `abstract::support`/`engine::support` 并在 r2 §8.1 改路径；同步 external §8.2 引用。避免实现按 abstract 红线拒绝 r2 路径。

### K5（blocking，跨 spec）Fixture id/路径/schema 与 abstract §13.3/§16.2 不一致，且无映射

**证据**
- r2 §8.4 L1433：小型 fixture「建议 `rust/fixtures/engine/` 或 `fixtures/live/`」，文件名用平面名：`pre_trade_check.json` / `gas_bid.json` / `nonce_recovery.json` / `balance_settle.json` / `base_trader_quirk.json` / `legacy_signing.json` / `tx_seen_receipt_race.json` / `flap_tax_quote.json` / `flap_conversion.json` / `pcs_route.json` / `fourmeme_abi.json` / `div_m5_live_safety.json` / `dust_close.json` / `record_trade_clamp.json` / `decimal_parity.json` / `crypto_vectors.json` / `wallet_matrix.json` / `buy_execution.json` / `sell_execution.json` / `restore.json` / `manual_queue.json` / `executors_routes.json` / `manual_trades_routes.json` / `gate0_failfast.json` / `observation.json` / `telegram_events.json` / `default_projection_zero_call.json`；§9.1 同样引用这些平面名。
- abstract r4 §13.3.1（L1604-1627）冻结布局：`rust/fixtures/engine/{index.json,coverage.json,cases/<area>/<case-id>.json,fixtures/eng-gate0-*.json,eng-buy-*.json,eng-sell-*.json,eng-hardexit-*.json,eng-signal-*.json,eng-recover-*.json,eng-live-*.json,eng-manual-*.json,eng-external-*.json,eng-pool-pm-*.json,eng-quirk-*.json,...}`；§13.3.2 统一 `schema: m5-engine-case/v1` + `input/script/expect`；§13.3.4/§16.2 明确 Gate0 共享 fixture 一律 `eng-gate0-*`（M2 交付/M5 验收共用）、`eng-live-*`/`eng-manual-*` 等，且必须由 `fixture_runner` 加载 `index.json`/`coverage.json` 机检。
- external-market.md §7.4 L1108 使用 `rust/fixtures/engine/external-market-wiring.json`；abstract §13.3.1 用 `eng-external-*.json`。三档至少两套命名/路径。

**最小修复**：由 Lead 冻结一套：建议 r2 §8.4/§9.1 全面对齐 abstract `rust/fixtures/engine/fixtures/eng-<area>-*.json` + `index.json`/`coverage.json`/`m5-engine-case/v1`（给出平面名→`eng-*` id 映射表，例如 `gate0_failfast.json`→`eng-gate0-*` 多 case、`buy_execution.json`→`eng-live-*`、`observation.json`→`eng-live-observation-*`/`eng-quirk-*`、`telegram_events.json`→`eng-live-telegram-*` 等），并让 external `external-market-wiring.json` 与 `eng-external-*` 二选一（或说明外部 fixture 不受抽象命名约束的例外）。未映射前不要录制。

### K6（blocking，r2 内事实错误）TelegramNotifier 路径与契约多处与 JS 源码不符（将污染 `telegram_events.json`）

**证据（源码 `src/services/TelegramNotifier.js`，568 行）**
1. **路径错误**：r2 §0.1 L28 与 §4.10.4 L1132 写 `src/trading-engine/core/TelegramNotifier.js`；实际文件为 `src/services/TelegramNotifier.js`（`AbstractTradingEngine.js:14` `require('../../services/TelegramNotifier')`，`wc -l=568`）。
2. **构造 enabled 语义错误**：r2 L1134 写 `enabled = Boolean(config.enabled !== false && token && chatId)`；源码 L13-17：`botToken = config.botToken || env.TELEGRAM_BOT_TOKEN`、`channelId = config.channelId || config.chatId || env.TELEGRAM_CHAT_ID`、`enabled = (config.enabled === true) && !!(botToken && channelId)`——默认 `config={}` 且 env 齐全时 JS 为 `enabled=false`，按 r2 字面会实现成 true；缺凭证 warn 仅在 `config.enabled===true` 时打一次（L19-22），且 `_warnedNoCreds`、`apiUrl='https://api.telegram.org/bot<missing-credentials>'` 或 `/bot${token}`。
3. **字段名错误**：r2 写 `_dbManager=null`、`baseUrl='https://api.telegram.org'`、`_logger`（default console）；源码实际 `dbManager=null`（`setDbManager` 写 `this.dbManager`）、`apiUrl`、`webBaseUrl`、`gmgnBaseUrl`、无 `_logger`（直接 `console.log/error/warn`）。
4. **sendMessage 缺 disabled 语义**：r2 L1135 只写 POST/payload/throw；源码 L351-355 `if (!enabled || !botToken || !channelId) return null;`，payload 与 `Telegram API error` 文案正确（L373-381），返回 `data.result`。
5. **sendWithRetry 退避序列错误**：r2 L1135 写 `sleep(2^attempt * 1000)`（attempt=0,1,2）即 1s/2s/4s，§8.4 `telegram_events.json` L1459 也写「退避 1s/2s/4s 序列」；源码 L331-345 `for (let attempt=1; attempt<=maxRetries; attempt++)`，失败且 `attempt<maxRetries` 时 `delay = Math.pow(2, attempt) * 1000` → 3 次尝试仅 2 次 sleep：**2s、4s**（无 1s）。耗尽后 throw `lastError`。
6. **sendSignalNotification 签名/分发错误**：r2 L1137 写 `sendSignalNotification(signal, experimentInfo=null, type='buy')`；源码 L50-69 只有 `(signal, experimentInfo)`，按 `signal.action === 'buy'` 分流（否则 sell），无 `type` 参数；`formatBuySignalMessage(signal, tokenInfo, narrativeInfo, experimentInfo, buySignalIndex)`、`formatSellSignalMessage(signal, tokenInfo, experimentInfo)`。
7. **buildGMGNUrl 参数顺序错误**：r2 L1139 写 `buildGMGNUrl(chain,address)`；源码 L390-393 `buildGMGNUrl(token, chain)`（调用为 `this.buildGMGNUrl(signal.token_address, signal.chain)`）。
8. **sendStatsNotification/formatStatsMessage 签名错误**：r2 写 `sendStatsNotification(stats)` / `formatStatsMessage(stats)`；源码 L492/L507 均为 `(experimentId, experimentName, stats, mode)`（mode 决定 emoji/中文名；`stats.calculatedAt` 等）。
9. **testConnection 语义错误**：r2 L1135 写「调 getMe/发测试消息返回布尔」；源码 L547-565 只 `sendMessage(testMessage)`，成功 `console.log` + `return true`，失败 `console.error` 后 **rethrow**（无 getMe、不返回 false）。
10. `_getBuySignalIndex` 源码签名 `(signal)`，查询用 `signal.token_address / signal.experiment_id / signal.created_at`（L86-101）；r2 描述略简，建议 fixture 按源码录参数。
11. 另：r2 头部/§0.1 未列 `src/services/TelegramNotifier.js` 在 §0.1 文件表（现误列 trading-engine/core）；engine `_initializeTelegramNotifier` 日志实际为 `this._logger.info('Telegram 通知已启用')`（两参形式）与 `this._logger.warn('Telegram', 'telegram.liveAlerts.enabled=true ...')`，r2 只写文案尚可但 fixture 断言须按源码实际 logger 形状。

**最小修复**：修正 r2 §0.1/§4.10.4/§8.4/§9.1：路径改 `src/services/TelegramNotifier.js`；逐项按源码重写构造字段/enabled 严格 `=== true`/sendMessage disabled 返回 null/退避 2s、4s/sendSignalNotification 无 type/buildGMGNUrl(token,chain)/sendStatsNotification 4 参/testConnection true-or-throw；`telegram_events.json` expected 按上述重录。

### K7（blocking，r2 内事实错误）ExperimentEventService 插入列名/返回/字段来源与源码不符

**证据（源码 `src/web/services/ExperimentEventService.js`，183 行）**
1. **列名错误**：r2 §4.10.4 L1149 写插入字段 `experiment_id、name、mode、token_address、token_symbol、action、executed、chain、summary、details`；源码 L60-71 实际写 `experiment_id、experiment_name、experiment_mode、token_address、token_symbol、action、executed、chain、summary、details`。按 r2 实现会写不存在的 `name`/`mode` 列（对应真实 PostgREST PGRST204 事故模式）。
2. **返回值错误**：r2 L1149 写「返回插入行/`null`」；源码 `createEvent` 无 `return`（恒 `undefined`），未 `.select()`；错误仅 `logger.error('EventService','写入事件失败'|'创建事件异常',...)` 吞掉。
3. **签名/默认参数**：r2 L1145 写 `createEvent(signal, experimentInfo=null)`；源码 `createEvent(signal, experimentInfo)` 无默认值，且 L61/L63/L105/L139 直接访问 `experimentInfo.id/.name/.mode/.blockchain`（缺失会进 catch 吞错）。
4. **summary/details 字段**：r2 列 `summary = { signalIndex, marketCap: signal.fdv / marketCap, earlyReturn }`；源码 `_buildBuyEventData` 用 `rf.fdv ?? tf.fdv`（`metadata.regularFactors.fdv ?? metadata.trendFactors.fdv`）赋 `summary.marketCap`，仅非 null 才写键；sell buyPrice/highestPrice 等来自 `tf.*`，**`details.sellPrice = tf.currentPrice`**（不是 metadata.sellPrice/currentPrice 双键）；`executionReason` 仅在 `!signal.executed` 且非空时写（buy 优先 `metadata.execution_reason || signal.execution_reason || pr.reason || pr.checkReason`；sell 只 `metadata.execution_reason`）；r2 L1148 列 `currentPrice`/`sellPrice` 双键且未说明条件，会误导 fixture 键形状。
5. `_getBuySignalIndex` 查询 `strategy_signals` count exact head，`token_address/experiment_id/action=buy/created_at <= signal.created_at`（L149-164）与 r2 描述基本一致；`_buildGMGNUrl(token, chain)` 仅在 ExperimentEventService 私有方法（r2 未细列，非阻断）。

**最小修复**：按源码修正 r2 §4.10.4：列名 `experiment_name`/`experiment_mode`；`createEvent` 返回 undefined；`experimentInfo` 必填；`summary/details` 条件写入与 `sellPrice=tf.currentPrice`/`executionReason` 条件来源；`telegram_events.json` expected 重录。

### K8（blocking，O-15 文档一致性）traders-live 内部残留「方案 A/B 评审」与 O-15 CLOSED 冲突；external-market.md 同文件残留旧方案/B/待评审措辞

**证据**
- O-15 裁定（external §8.4 item3，Lead 2026-12-24 CLOSED，与 traders-live §2.2 L169 / §8.1 L1391、core 两行一致）：① 十进制固定 **方案 A 自研** `DecimalSpec{20|60}`（禁 bigdecimal/num-bigint，`rust_decimal` 仅兼容路径）；② U256/I256 自研纯 Rust（禁 ruint/alloy-primitives）；③ 仅 adapter/support 层精确锁定 `tokio/tokio-tungstenite/reqwest(或 hyper)/alloy/scrypt/aes/cbc/zeroize/base64/hex`；纯逻辑 crate 禁异步/网络/EVM/加密；④ 新依赖切片报告列精确版本/许可证/传递依赖并 QA 审阅；24 CLOSED/0 OPEN。
- **traders-live 残留矛盾**：§2.1 L128「实现前必须先按 external §8.4 **方案 A/B**（首选自研…）通过依赖/实现计划评审」；§8.1 L1392「实现前先过 external §8.4 **方案 A/B** 评审」；O-14 L1585「现状 rust_decimal 28–29 位不足→**方案 A/B** 先评审」。O-15 已 CLOSED 固定方案 A 且禁 B 所用 bigdecimal，不能继续写「A/B 评审」。
- **external-market.md 残留矛盾**：item3（L1161）与同文件 item2（L1158 仍允许「方案 B：引入如 bigdecimal 等候选」）、item1（L1157 写「方案 A/B」实现要求）、§8.1 L1130「U256 crate（如 ruint/alloy-primitives）或自研必须纳入 §8.4 同一依赖评审清单」、§8.1 L1133「指定 tokio-tungstenite、ruint/alloy-primitives、bigdecimal 等仅为候选…须先评审」、§10.2 L1222「依赖评审闸门（先行）：提交十进制方案 A/B…Lead 签字后才可改 Cargo.lock」、§10.1 L1219 checklist「依赖评审已签字…方案 A/B」、§13 修订表 L1285/L1300 仍作「方案 A/B + 依赖闸门」描述。改动本身为 **scoped 4 行**、未改 EOQ-1 语义或任何已 PASS 测试/判据；但造成同文件新旧条文直接矛盾，M4 实现计划仍可能按旧文提交方案 B/等待评审。
- **措辞小差**：external item3 写 `alloy（签名/RPC/ABI，仅 live adapter）`，traders-live L169 写 `alloy（签名/RPC/ABI）`（未带「仅 live adapter」，但上下文同限 adapter 层）；traders-live L169 额外括号 `（richer-web M6 用 axum/tower-http）` 未出现在 external item3，但 `richer-web/web-server-core.md` L593 已声称「生产 adapter 允许 axum/tower-http（M5 O-15 已批）」——三处应统一口径（O-15 裁定文本或 web spec 单独引用）。
- **core-pure-modules 两行**（L80/L1069）：均改为「统一用 `richer-core::decimal` 的 precision-parameterized 实现（`DecimalSpec{20|60}`；方案 A 自研，见 external §8.4 / O-15）」——与 O-15 一致，无矛盾。
- 另：external-market.md 本次改动未 bump 版本说明（仍称 r3，§13 仍为 r3 闭合表），建议补记录（非阻断）。

**最小修复**：
1) traders-live L128/L1392/O-14 改为「O-15 CLOSED：方案 A 已批；按 external §8.4 方案 A 实现 `DecimalSpec{20|60}`（禁 bigdecimal/num-bigint/ruint/alloy-primitives）」；
2) external-market.md 在 §8.4 item2 标注「方案 B 已被 O-15 否决/仅历史选项」、§8.1 L1130/L1133、§10.1/§10.2 checklist、§13 表同步为 O-15 CLOSED（无待评审；新依赖仅需切片报告列版本/许可证/传递依赖交 QA 审阅）；补充 O-15 修订记录；
3) 统一 `alloy` 仅 live adapter 与 `richer-web axum/tower-http` 表述（建议 O-15 文本补一句或 web spec 引用明确授权）。

---

## 4. 非阻断建议

1. **DIV-M5-LIVE-003 措辞收紧**（r2 §4.8.2 L846）：把「PM 记账必须落地」改为「必须尝试落地（首次+对账修正后重试）；持续失败返回 null+alert，Trade 行兜底恢复」，消除与同段持续失败返回 null 的语义张力。
2. **行号刷新**：r2 少量行号与当前基线有轻微漂移（如 `_runMainLoop` 实际 1668-1796、spec §1.1 写 1668-1805；手工 interval 实际 L1779-1783、spec §4.8.9 写 L1789-1794；`_executeSellLive` 实际止 L5155、§4.8.6 标题写 5210/5164；`_consumeManualTrades` 注释仍写 5s 但实际 2s——r2 已按 2s 正确）。建议实现前统一行号索引，避免 fixture 录制器引用偏移。
3. **跨档版本串**：r2 头部 L3/L6 与 §0.4 L64 的 `abstract-engine-mechanisms.md（r3）` 应更新为 r4（或后续同步版本）；external-market.md O-15 改动也应 bump 版本说明。
4. **O-15 依赖措辞**：traders-live §2.2 L169 的 `alloy` 补「仅 live adapter」；`axum/tower-http` 在 O-15 文本或 web spec 中写成明确批准；traders-live §8.1 L1391 与 §2.2 L169 依赖清单保持同一顺序/限定语。
5. **注入面命名对齐**：r2 §2.2 `ObservationRepo` 与 abstract §11.1 repo 命名（`StrategyPackRepo`/SignalRepo 等）及 `ChainRpc` 扩展方法（abstract §11.1 仅列 `erc20_balance_of/native_balance`）需在 abstract 同步时对齐；`support::observation.rs` 的 DB 依赖（`ObservationRepo` init 分页查询）应明确 trait 注入而非直连 supabase。
6. **fixture-index.json**：当前 `smallFixtures/largeFixtures` 为空；fixture 实际录制后需按规则登记 sha256（小 fixture 进 git，大型 182 清单）。
7. **`_test_observation_signals`/`_test_observation_config` 计数**：40 绿表与原 35 计数一致（本轮未重跑，沿用预审实测）；Rust 落地前按红线 15 在目标提交上重放一次并打印版本。
8. **external-market.md 引用 §8.4 方案 A/B 的其它文本**（如 §2.2.5 L179「方案 A/B 需实现整数指数幂」、§9 EOQ-1 L1179「依赖先评审门」）建议一并改为「方案 A」表述，避免后续读者误读；不改语义。
9. **`richer-engine` 依赖 `richer-config`/`richer-supabase`**：如保留，补入 abstract §15.1 依赖图（或改由 M6/CLI 注入）；`trader` 若独立 crate 的口径（abstract L1920 `richer-trader`/`engine.traders` crate）与 r2 `traders/` 模块内嵌需由 Lead 统一。
10. **Telegram `_notifyLiveAlert` 日志形**：r2 写 `logger.error(experimentId,'LiveAlert', ...)` 与源码 L1552 一致；但 `_initializeTelegramNotifier` 两参 logger 调用形状建议在 fixture 观察字段注明（不要求改生产代码）。

---

## 5. 证据索引（本次复验可复现入口）

- 规格快照与哈希：`git show 82e51811:docs/rust-migration/specs/richer-engine/traders-live.md | shasum -a 256`（`daeece3b…`）；external（`104efc8e…`）；core（`a22633ea…`）；abstract HEAD（`9cef8b15…`）；`git show 82e51811 --stat`（仅 3 文件）；`git diff --name-only 093732b3..HEAD -- <target JS paths>` 为空。
- O-15 diff：`git show 82e51811 -- docs/rust-migration/specs/richer-collector/external-market.md docs/rust-migration/specs/richer-core/core-pure-modules.md`（external §8.4 item3；core L80/L1069）；`d2ac71ec` stat（仅 analysis/strategy/fixture，不影响 O-15）。
- JS 事实核对：
  - `src/services/TelegramNotifier.js`（568 行；构造 L11-36、sendSignalNotification L50-80、_getBuySignalIndex L86-101、formatBuy/Sell L107/L206、sendWithRetry L331-346、sendMessage L351-385、buildGMGNUrl L390-393、sendStatsNotification/formatStatsMessage L492-542、testConnection L547-565）；`src/trading-engine/core/AbstractTradingEngine.js:14` 引用路径。
  - `src/web/services/ExperimentEventService.js`（183 行；createEvent L33-79、insert 字段 L60-71、_buildBuyEventData L85-109、_buildSellEventData L115-143、_buildGMGNUrl L170-180）。
  - `src/trading-engine/core/ObservationSignalService.js`（178 行，全文件）；`FourMemeWssTradingEngine.js` L595-627 / L2185（挂点）/L1779-1783（manual 2s）/L4547-4700（_executeSell）/L4990-5202（_executeSellLive/_closeDustPosition）/L6242-6290（_handleGraduation）；`AbstractTradingEngine.js` L369-384（Telegram init）。
  - `FastLegacyNonceManager.js` L58-113；`preTradeCheck.js` L37-75；`CryptoUtils.js` L71-103；`FlapPortalTrader.js` L243-263 / L371-508；`ExecutorService.js` / `executors.routes.js` / `manual-trades.routes.js` 全文件；`config/default.json` 抽查。
- 行数：`wc -l` 对照见 §1。
- 测试锚与数值：沿用预审 `qa-m5-spec-review-traders-live.md` §0.1-§0.3 已实测结果并与 r2 表逐项核对；本轮未重跑（环境编译并发 + dataless 风险）；测试文件名/计数见 r2 §9.3 与预审 §0.1。
- 跨档矛盾行号：abstract r4（`/tmp/abstract-m5.md`，与 HEAD `9cef8b15…`）：L39/L75/L260/L473/L526/L531/L1078/L1081/L1159/L1175/L1195/L1200/L1206/L1248/L1529/L1604-1627/L1917-1920/L2014/L2032/L2033；traders-live r2 L3/L6/L38/L64/L128/L169/L1132-1151/L1162/L1182-1183/L1355-1392/L1412/L1433-1460/L1585/L1579；external-market.md L1130/L1133/L1157-1161/L1222/L1230/L1285/L1300；core-pure-modules.md L80/L1069。

---

## 6. 放行条件（最小修复后再复验）

1. **K1/K2**：Lead/spec owner 同步 abstract r4（Observation 例外、E8 服务集、零调用矩阵、§0.1/§0.3/§12/OQ-M5-1；§7.3/§8.2/§8.4 live 引用或同步 DIV-001/002/003 + DIV-M4-001/002 + Decimal 原式 + `_liveGraduatedInfo`；关闭 OQ-M5-11/12），r2 更新 abstract 版本引用。
2. **K3/K4/K5**：冻结依赖图（移除 `richer-backtest` 反向依赖，明确 config/supabase 边）、冻结模块树（`traders/`、`support/` 或映射到 abstract::*/engine::*）、冻结 fixture id/路径/schema（与 abstract `eng-*`/`m5-engine-case/v1`/`index.json`/`coverage.json` 一致或给出 Lead 签字映射，external-market-wiring 路径统一）。
3. **K6/K7**：修正 TelegramNotifier 与 ExperimentEventService 全部事实点，并同步 `telegram_events.json`/§9.1 测试锚。
4. **K8**：清理 traders-live 三处「方案 A/B 评审」、external-market.md 旧方案 B/待评审/`ruint/alloy-primitives` 候选措辞与版本说明；统一 `alloy`/`axum` 表述；core 两行无需改。

上述 1–4 完成（可由 Lead/架构师与 r2 owner 分工）后建议做一次窄范围复验：重点核对 abstract 同步差异、依赖图/切片/fixture 映射、Telegram/Event 源码逐字段、O-15 残留词；交易器/引擎主体无需重审（预审已逐项源码核对，r2 未改动相关事实且目标 JS 零 diff）。

---

## 7. 复验 2（commit `c8a89964`：traders-live r3 / abstract r5 / external r4）

- 复验对象（`git show c8a89964:<path>` 导出 `/tmp` 快照；提交 HEAD 即 `c8a89964`）：
  - `traders-live.md`（r3，1687 行，sha256 `e745baeee4ef29277113023f08c16e9ed83a251f525eb8d026e38e688b94824b`）
  - `abstract-engine-mechanisms.md`（r5，2101 行，sha256 `b8f932ba483b78bc2d58099465909632fd43f7af50f1e8067ff8070154262f99`）
  - `external-market.md`（r4，1342 行，sha256 `c8e653cd2e4c95f5abb99dafa3a21577f9a525c0973811c547fbe29a3e225ecc`）
  - `core-pure-modules.md`：未再改，sha256 仍 `a22633ead7f96aeb945985f25c6182b6a4886ed987504f349e0b86a2dc958f0d`
- 方法：语义核对为主；`git show` 快照比对 + 针对性 grep + 源码事实复核（Telegram/Event/外部 fixture 实际文件与 case 计数）+ JSON/JSONC fenced 块解析检查；未改 spec/代码/fixtures，未 commit。

### 7.1 复验 2 结论

**结论：FAIL（窄口）**——K1–K8 的实质问题均已修复；**仅剩 1 处一行阻断残留 R1**（abstract r5 §5.1 L676 仍把 Observation 挂点标为 `[不迁]`），加 1 处非阻断 fixture 旧名笔误/1 处 jsonc 说明项；R1 改一行后可转 PASS，无需重新全面复验。

| 项 | 复验 2 状态 | 证据摘要 |
|---|---|---|
| K1 Observation 例外全档一致 | **基本闭合，残留 R1** | abstract r5 §0.1/§0.3/§2.3 step14/§3.1/§3.6 顶部/E8 服务集/零调用矩阵/§6.9/§12/§17.1 OQ-M5-1 已全部改为「范围内迁移、默认关、不 fail-fast、catch→null+error 日志」；**但 §5.1 L676 仍写 `[不迁] if (_observationService) _observationService.evaluate(...)（默认关且不迁）`**，与全文矛盾 |
| K2 abstract live 语义同步 | **闭合** | abstract r5 §7.3.2 L1164 `_liveRecordTrade` 已含 `_reconcileLiveCash` try/catch + alert + 永不抛 + DIV-M5-LIVE-003 不变式；§7.3.3 step12、§7.3.4 step12 同步；§7.3.4 Decimal 原式（`new Decimal(result.bnbReceived).mul(_getBnbUsd()||0).toNumber()`）；§7.3.4 `_liveGraduatedInfo` 扩展 `{graduated,quoteToken,dexPool}` + FA true 不降级/DB 补全（与 external §2.7.3 一致）；§8.2 L1253 恢复钩子不被 watcher 门控（DIV-M4-001）；§6.8 init 失败 fail-closed；OQ-M5-11/12 移入 CLOSED；traders-live r3 头部/§0.4 版本引用改 abstract r5/external r4 |
| K3 依赖图去 `richer-backtest` | **闭合** | traders-live r3 §8.1 L1415 明确 `richer-engine` 禁依赖 `richer-backtest` 并写单向边 `richer-backtest → richer-engine → {richer-core, richer-config, richer-supabase, richer-strategy, richer-fa, richer-analysis, richer-collector}`；abstract r5 §15.1 第 4 条 L1947 同文；external r4 §8.3 L1147 同引用；三档无反向边 |
| K4 模块树唯一冻结 | **闭合** | abstract r5 §15.1 树新增 `traders/`（11 文件）、`support/`（5 文件）、`abstract/live/adapters.rs`，第 1 条路径授权扩展为含 `traders::*`/`support::*`，明确 `richer-engine::traders` 模块内嵌不另建 crate；traders-live r3 §8.1 与 abstract 树逐项一致（11+5 文件、`live/adapters.rs`）；external §8.2 引用一致 |
| K5 fixture 映射/路径/schema | **闭合** | traders-live r3 §8.4 新增 27 条平面名→`eng-*` 映射表（`pre_trade_check`→`eng-live-pre-trade-check-*`…`observation`→`eng-live-observation-*`、`gate0_failfast`→`eng-gate0-*`），路径统一 `rust/fixtures/engine/fixtures/eng-*.json` + `index.json`/`coverage.json` + schema `m5-engine-case/v1`；§9.1 同步；abstract r5 §13.3.1/§13.3.4/§16.2 同步（含 external 例外）；external r4 §7.3/§7.4 改引实录音 `rust/fixtures/collector/external-market/**`（commit `8a6a7bf2`，8 文件/450 cases，含 `external-market-wiring.json` 88 cases，collector schema 非 `m5-engine-case/v1`；实测目录 8 个 fixture JSON + index/large-manifest/samples 在位，wiring cases=88），明确不建 `rust/fixtures/engine/external-market-wiring.json`/`eng-external-*` |
| K6 TelegramNotifier 源码事实 | **闭合** | 逐条对照 `src/services/TelegramNotifier.js`（568 行）：路径 `src/services/TelegramNotifier.js`、构造字段 `botToken/channelId/enabled=(config.enabled===true)&&!!(botToken&&channelId)/_warnedNoCreds/apiUrl/gmgnBaseUrl/webBaseUrl/dbManager`、`sendMessage` disabled 返回 null + payload/错误文案、`sendWithRetry` 3 次尝试 2 次退避 2s·4s、`sendSignalNotification(signal, experimentInfo)` 按 action 分流、`buildGMGNUrl(token,chain)`、`sendStatsNotification`/`formatStatsMessage` 4 参、`testConnection` 无 getMe 成功 true/失败 rethrow、`_getBuySignalIndex(signal)`、`_notifyLiveAlert` 日志形状——均已按源码改写；fixture 说明标注重录 |
| K7 ExperimentEventService 源码事实 | **闭合** | 对照 `src/web/services/ExperimentEventService.js`（183 行）：`createEvent(signal, experimentInfo)` 2 参/无默认/无 return/不 `.select()`、列名 `experiment_name`/`experiment_mode`、buy/sell summary/details 逐键条件写入、`fdv = rf.fdv ?? tf.fdv`、`details.sellPrice = tf.currentPrice`、`executionReason` 仅 `!executed` 且非空（buy 四源序 / sell 仅 metadata）、`_buildGMGNUrl(token,chain)`、异常 `_logger.error` 吞掉——均与源码一致 |
| K8 O-15 全文一致性 | **闭合** | traders-live r3 §2.1/§2.2/§8.1/O-14/O-15、abstract r5 §15.1 第 6 条、external r4 头部/§2.2.5/§8.1/§8.4 item2-3/§9 EOQ-1/§10.1/§10.2/§13/§14 统一固定「方案 A 自研 `DecimalSpec{20|60}`、禁 bigdecimal/num-bigint/ruint/alloy-primitives、仅 adapter/support 依赖、`alloy` 仅 live adapter、`axum`/`tower-http` 仅 M6 web、无前置评审签字门」；`bigdecimal/ruint` 仅出现在禁止语境，「方案 B/A/B 二选一/依赖先评审」已清除；core 两行仍一致 |
| 非阻断建议 1–10 | **大部分闭合** | DIV-003 措辞已改为「必须尝试落地/持续失败返回 null+alert」；行号已刷新（`_runMainLoop` L1668-1796、`_executeSellLive` 4990-5155、manual L1779-1783）；abstract 版本引用 r5；注入面 `ObservationRepo`/`ChainRpc`/`EventSink` 已对齐；依赖边含 config/supabase；`fixture-index.json` 仍空（fixture 未录制，属预期）；余下 3 处见 §7.3 |

### 7.2 阻断项（复验 2）

**R1（blocking，1 行）abstract r5 §5.1 `_onFactorsUpdated` 买腿分支仍把 Observation 标为 `[不迁]`**
- 位置：`abstract-engine-mechanisms.md`（commit `c8a89964`）§5.1 L676：
  `2. **[不迁]** if (_observationService) _observationService.evaluate(token, factors, tick.timestamp)（默认关且不迁）。`
- 冲突：同文件 §0.1 L40/§0.3 L77/§2.3 L262/§3.6 顶部 L475/§3.6.3 E8 L528/零调用矩阵 L533/§6.9 L1081/§12 L1537/OQ-M5-1 L2044 均写明 Observation 为「范围迁移、默认关、显式 enabled 不 fail-fast、挂点执行 evaluate」；traders-live r3 §4.10.6.1 同。L676 的 `[不迁]` 与「默认关且不迁」会直接误导 Rust 实现把该挂点做成 no-op/不实现。
- 最小修复：改为 `2. **[迁，默认关；Lead B3]** 若 `_observationService` 存在（仅实验 `observationSignals.enabled===true` 构造）→ `_observationService.evaluate(token, factors, tick.timestamp)`（缺段/`enabled!==true` 零调用；构造/init 失败由引擎 catch 置 null + error 日志，交易继续）。` 仅一行；改后复验 2 即可转 PASS。

### 7.3 非阻断残留 / 小笔误（不阻断放行，建议随 R1 顺手修）

1. **traders-live r3 §2.1 L128 旧平面名笔误**：「fixture `eng-live-decimal-parity-*.json`，见 §8.4；旧平面名 `eng-live-decimal-parity-*.json` 已映射」——旧平面名应为 `decimal_parity.json`（映射表 L1477 正确）；属文案笔误，不影响实现。
2. **abstract r5 §13.3.1 L1625 树图仍列 `fixtures/eng-external-*.json`**（同行注释已写「例外…不重复录制」）；建议改为注释行/删除该文件名，避免被误读为需要创建的空文件（§13.3.4 L1773 与 §16.2 L2025 已明确不新建）。
3. **abstract r5 §13.3.2 fenced `jsonc` schema 块（L1639-1722）非严格 JSON**：含 `//` 注释与 `"fourmeme" | "flap"` 示意语法，用严格 JSON parser 校验会失败（`Expecting ',' delimiter`）；本轮 `c8a89964` 未新增任何 JSON 代码块，external r4 §7.1 的 JSON 块解析通过，traders-live r3 无 fenced JSON 块；该 jsonc 为 r4 起既有的示意 schema，若 CI 要求严格 JSON 需另行处理，不属本次回归。
4. **`fixture-index.json` 仍为空**（`smallFixtures: []`）：engine fixture 尚未录制，符合当前阶段；录制落地后需登记 sha256/路径（与 K5 映射表一致）。
5. 其余（`_test_*` 计数、基线红、DIV/EOQ 语义、Observation 服务实现、Telegram/Event 源码逻辑、外部实录音）本轮未重跑重测试，静态核对与预审实测一致，无新增矛盾/编造。

### 7.4 复验 2 放行意见

- K1–K8 与 O-15 其余条款均已闭合；**唯一 blocking = R1（abstract r5 §5.1 L676 一行 `[不迁]` 残留）**。
- 修复 R1 后，复验 2 可直接改判 **PASS**；交易器/引擎主体、O-15 依赖选型、模块树/fixture 映射、Telegram/Event 契约无需再次逐项重审。

---

## 8. 复验 3（commit `cca75ddb`：R1 + 两条非阻断笔误修复）

- 复验对象（HEAD = `cca75ddb`；`git show cca75ddb:<path>` 核对）：
  - `abstract-engine-mechanisms.md`（r5 修订，sha256 `e69768efa7220534416b90c9f3be8a0d17ea4da94c08141426db65a9441414a0`）
  - `traders-live.md`（r3 修订，sha256 `d6f882fdeb8439379cb95d9c2c94cfd27efc9abc59731e2222ca7d684d155355`）
  - `external-market.md` 未变，仍 `c8e653cd2e4c95f5abb99dafa3a21577f9a525c0973811c547fbe29a3e225ecc`
- commit diff（仅 2 文件、3 行变更：`2 files changed, 3 insertions(+), 3 deletions(-)`）逐项核对：
  1. **R1 闭合**：abstract §5.1 L676 已由 `[不迁] ...（默认关且不迁）` 改为 `**迁（默认关）** if (_observationService) _observationService.evaluate(token, factors, tick.timestamp)（仅 observationSignals.enabled===true 构造后存在，缺段零调用；构造/init 失败 catch→null+error 日志、交易继续；见 §3.6 E8 例外与 traders-live §4.10.6.1）`——与 abstract §0.1/§0.3/§2.3/§3.6/E8/零调用矩阵/§6.9/§12/OQ-M5-1 及 traders-live §4.10.6.1 完全一致，无新矛盾。
  2. **非阻断笔误 2 闭合**：abstract §13.3.1 树图 `fixtures/eng-external-*.json # 例外...` 已改为注释行 `# （不新建 eng-external-*：外盘接线 fixture 已实际录制于 rust/fixtures/collector/external-market/external-market-wiring.json ...）`；与 §13.3.4/§16.2「不建 eng-external-*」一致；树图仍为合法文档注释，无新矛盾。
  3. **非阻断笔误 1 闭合**：traders-live §2.1 L128 「旧平面名 `eng-live-decimal-parity-*.json` 已映射」已改为 `decimal_parity.json`；与 §8.4 映射表 L1477（`decimal_parity.json` → `eng-live-decimal-parity-*.json`）一致。
- 未引入新矛盾核查：三处改动均为精确替换，未触碰 K1–K8 其它条款、O-15 依赖口径、DIV/EOQ、fixture 路径/schema、Telegram/Event 契约；external 未动；`cca75ddb` 之后无目标 spec 变更（HEAD 即本次提交）。
- 剩余说明（非阻断、既有）：abstract §13.3.2 的 `jsonc` schema 块仍为示意图（非严格 JSON，r4 起既有）；`fixture-index.json` 待 engine fixture 实际录制后登记；不影响本 spec 语义/放行。

### 8.1 复验 3 结论

**PASS**。初验 K1–K8 与 O-15 问题已在 `c8a89964` 实质闭合，唯一 blocking R1 与两条非阻断笔误已在 `cca75ddb` 闭合，无新增矛盾/事实错误。M5 `traders-live` r3（`d6f882fd…`）、abstract r5（`e69768ef…`）、external r4（`c8e653cd…`）、core 两行更新可作为实现与 fixture 录制基线。
