# QA 预审报告：M4 `richer-collector` · 外盘行情（External Market）spec

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 审阅对象：`docs/rust-migration/specs/richer-collector/external-market.md`（1042 行）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 核对时工作区 HEAD：`6adcc285`（spec 写 `6c6d6700`；已实测 `git diff 093732b3..HEAD --` 6 个目标文件、引擎 3 文件、`config/default.json`、两份 `_test_external_*` 为空，0 字节差异）
- 方法：逐节对照 6 个目标 JS 文件、引擎接线源码、pipeline/告警/metadata 链路、`config/default.json`、`scripts/rust-parity/core-fixture-codec.cjs`、`rust/crates/richer-core/src/decimal.rs`、`rust/Cargo.lock`、`docs/rust-migration/specs/richer-core/core-pure-modules.md`；独立运行基线单测与零 DB/零网络 Node 探针（含 stub provider/wsClient、deferred quote rate、fake 错误码）。只写本报告，未改 spec/代码，未 commit。

## 结论摘要

**结论：NEEDS-FIX。**

spec 的 6 个目标模块主链（常量/topic0/解码/精度双轨/池发现/WS 状态机/watcher 通知管线/trailing 真值表）与引擎接线主体经独立核对基本准确，基线测试与多数数值例可复现；但存在以下 **7 项 blocking** 必须在 rust-dev 开工与 fixture 录制前修正并由 Lead 签字：

| 编号 | 主题 | 关键位置 |
|---|---|---|
| B1 | EOQ-1 Decimal 精度契约仍是「建议」且保留 `rust_decimal + DIV` 妥协；未按 Lead 裁定写成阻断设计约束；缺 decimal.js 精确语义细目与离线依赖评审闸门 | §0.3 L52、§2.2 L163、§2.6 L512–533、§4.13 L841、§8.4 L949–954、§9 EOQ-1 L962 |
| B2 | EOQ-2 初始化失败：两态已写但无明确建议/默认，且未登记 divergence | §2.7.1 L571–572、§4.21 L849、§9 EOQ-2 L963 |
| B3 | EOQ-3 重启恢复不传 dexPool：风险只覆盖 flap、事实未核实（wss_events payload 实际形状），无修复建议/divergence；漏 four.meme `quote` 不对称 | §2.7.3 L602–603、§4.22 L850、§9 EOQ-3 L964 |
| B4 | §2.7.8 quoteAddress 来源写反：实际取自 `gradInfo.quoteToken`，不是 trailing `state.quoteToken`/watcher `w.quote` | §2.7.8 L686/L690 |
| B5 | EOQ-5/6 等 15 条无统一处置状态；EOQ-5 未按 Lead 裁定默认逐位复刻；§6/§8.1 仍留「串行队列」开放分支 | §6 L892、§8.1 L937、§9 L962–976 |
| B6 | Fixture 7 类可实施性缺口：schema 缺失；codec 遇 Decimal 直接抛错；`$jsBigInt` 说明过期；`evaluateCandidate/readTokenSymbol` 未导出；clock/WS/timer 无注入方案；`readDecimals` 非法分支经 ABI 不可达；RPC trait 缺 blockTag | §6 L884–893、§7 L897–912、§10.2 L994–1007 |
| B7 | 边界/错误码事实错误：§4.6 `'0'` 峰不会 `div(0)`；anchor/RPC 失败会保留 `err.code`（如 `NETWORK_ERROR`）而非通常回落 `SUBSCRIBE_FAILED` | §4.6 L834、§2.5.3 L466 |

---

## 0. 本次独立核验证据（可复现）

### 0.1 基线与单测

- 目标文件行数与 spec §1.1 一致：`chain-configs.js` 166、`swap-decoder.js` 203、`pool-discovery.js` 450、`ankr-ws-client.js` 376、`external-market-watcher.js` 476、`external-trailing-exit.js` 68。
- 基线测试实跑：

| 测试 | 实测 | 与 spec §1.2 对照 |
|---|---|---|
| `test/_test_external_market_watcher.cjs` | 8/8，rc=0 | 一致 |
| `test/_test_external_trailing_exit.cjs` | 8/8，rc=0 | 一致 |
| `test/_test_pancake_v2_route.cjs` | 11/11，rc=0 | 一致 |
| `test/_test_pancake_v2_sell_quote_units.cjs` | 8/8，rc=0 | 一致 |
| `test/_test_gang_live_wiring.cjs` | 25/25，rc=0 | 一致 |
| `test/_test_graduated_pcs_routing.cjs` | 24 条通过后 `TypeError ... getToken` at `FourMemeWssTradingEngine.js:5513`，rc=1 | 一致（M5 测试债） |
| `test/_test_manual_trade_queue.cjs` | 第 [6] 段 executed/success 失败，后 `TypeError ... tradeId` at 测试 `:357`，rc=1 | 一致（M5 测试债） |

### 0.2 Node 探针复测结果

| 探针 | 实测 | 对照 spec |
|---|---|---|
| `TOPIC0` 四值 | `d78ad95f…d822` / `1c411e9a…bad1` / `c42079f9…ca67` / `19b47279…dc83` | 与 §2.1.2 逐字一致 |
| `CHAINS.bsc.v2Quotes/v3Quotes` | 10 / 2 | 一致 |
| `resolveAnkrUrls`（尾斜杠 32 位 key） | `wsUrl` 保留尾斜杠，`httpUrl=https://rpc.ankr.com/bsc/<key>`；`'short'`/`'  '`/未设 throw 文案一致 | 一致 |
| `topicsForVersion(4)` | `未知的池版本: 4` | 一致 |
| `classifyTopic0(TOPIC0.V2_SYNC.toUpperCase())` | `null` | 一致 |
| `spotFromReserves` 1000e18/2e18、反向 dec6/18 1000e6/2000e18 | `'0.002'`、`'0.5'` | 一致 |
| `spotFromReserves(1000000000000000001n, 3000000000000000001n)` | `2.999999999999999998000000000000000001999999999999999998`（总长 56） | 一致（§4.13 56 位） |
| `spotFromSqrtPriceX96` 2^96 18/18；dec 6/18；dec 0/36 | `'1'`；`'1e-12'`；`'1e-36'` | 一致 |
| `swapFromV2` 单向 buy/sell、矛盾/零 quote throw | 均一致（反向 18/18 才得 `amountQuote:'5'`，见 N2） | 一致 |
| `parseBlockNumber` 边界 | `0xffffffffffffffff`/`-0x1`/`zz`/`0x` → `blockNumber 非法: ...`；`0x65`→101 | 一致 |
| trailing 真值表 | `100→120→110→130→97.5`：`8.333333333333334`、`97.5` 卖、`130`；`1→0.75` 卖；`100→74` 26 卖；`100→99` 1 不卖；`0.00012→0.00009` 25 卖；`100→90→99` 峰 100、dd1；`3→2` dd `33.333333333333336`；`100→100` 新高；残留 `triggeredAt:5/foo:1` 保留；`1e-400` 合法 | 逐行一致 |
| tie 例 `{peak:'0.33333333333333333333'}` + `'0.25'` | 原始 Decimal drawdown=`24.999999999999999999`，`gte(25)=false`，**`shouldSell=false`，但 `toNumber()` 后的 `drawdownPct=25`** | 一致（spec 只写了 shouldSell=false；实现不得用 Number 反推 shouldSell） |
| 参数错误 | `''/null/undefined/true/{}/'abc'` → `非法`；`'NaN'/'Infinity'/'-1'/'0'` → `必须为正有限数`；`drawdownPct` 0/100/-1/NaN/Infinity → `非法`；`'25'` 合法 | 一致 |
| quote rate（82.21 quote / 26.481 WBNB） | `0.322114098041600778494100474394842476584357134168592628633986` | 与 §2.3.3 完全一致 |
| V2 dust(<0.01)→V3 取 liquidity>0（stub provider.call） | rate=1、version=3、feeTier=100；全无→null 且不缓存；WBNB 返回 1 不写 cache；`readDecimals` 写独立 cache | 一致 |
| watcher 同 tx 冷 quote 竞态（deferred `_getQuoteRate`） | Sync 与同 tx Swap 均越过 dedupe 并各调一次 quote rate（2 次）；两个 resolver 解析后 `onPrice` **两次**：`v2-sync` 后 `v2-swap`，同 txHash | 支持 EOQ-5 描述；但默认策略须按 Lead 裁定逐位复刻 |
| anchor 同块日志 | anchor block=100 后收 `block 100/logIndex 0` → 发价 1 次，`staleLogs=0` | 支持 EOQ-6 |
| anchor 失败回滚 | `Error('boom')` → code `SUBSCRIBE_FAILED`；带 `code:'NETWORK_ERROR'` → watch 抛 code **`NETWORK_ERROR`**；两者均回滚 maps、`subscribeFailures=1`、调用 `removeSubscription` | 见 B7（spec L466「通常无 code」不成立） |
| decimal.js 语义 | defaults `precision=20, rounding=4(ROUND_HALF_UP), toExpNeg=-7, toExpPos=21`；clone60 保留 rounding/exp 阈值；构造器保留全部输入数字（含 >precision，不截断）；`D20(D60)`/`new Decimal(peak)` 保留全部位数；`1e-7` 科学、`1e-6` 定点、`1e21` 科学、`1e20` 定点；`toNumber` 正确舍入；number 构造经 JS `Number::toString`（`new D(0.1)`='0.1'、`D('25.1').eq(25.1)` true） | 见 B1（spec 需把这些写成实现契约） |

### 0.3 引擎接线逐点核对

已逐项对照 `FourMemeWssTradingEngine.js`，除 B4 外与 spec §2.7 一致（行号均与当前工作树一致）：

- 构造状态 L158–163；`_initializeDataSources` 在 `_createCollectors();` 后 L846 同步调 `_initExternalMarketWatcher()`；`_initializeLiveTrader()` L1167、`_loadHoldingsLive()` L1174 在后。
- `_initExternalMarketWatcher` L5658–5693：`_isLive` 门槛、gang 排除（`platforms.some(fourmeme|flap)`）、`cfg.enabled === false` 早退、`drawdownSellPct` 校验在 try 外 throw、watcher 构造/start、成功横幅、catch 置 null/false + ERROR + Telegram 文案，逐字一致。`config/default.json` L160/L314 值一致。
- `_runMainLoop` L1674–1680 仅 watcher 非空注册 15s interval；`stop()` L1914 起清 interval→debouncer→eventWriter→senderResolver→collectors→watcher.stop→置 null/清 4 容器，未清 `_externalWatchPending`。
- 毕业挂载：`onGraduation` L1339–1342 先 enqueue 再 `_handleGraduation`；`_handleGraduation` L6242–6280 仅 `token.status==='bought'`、live 先平台文案告警、`watcher && qty>0` 才 arm，`quoteToken: info.quoteToken || info.quote || null`、`dexPool: info.dexPool || null`、`platform` 兜底；non-live 走 `_emitGraduationSell`。flap/fourmeme collector 毕业 info 形状与 §2.7.3 L599 一致。
- 恢复：`_loadHoldingsLive` 尾部 L6606 调 `_registerGraduatedHoldingsForExternalMarket`（L5759–5782），跳过空/非正持仓、`_liveGraduatedInfo` 异常 continue、只 arm 已毕业、不传 dexPool、n>0 日志；`_liveGraduatedInfo` L5622–5650 FA `st.graduated` 短路返回 `st.quoteToken ?? null`，否则查 `wss_events kind in (graduation,token_quote_set) limit 10` 只取 `payload.quoteToken`；异常 fail-closed。
- `_arm` L5697–5742 / `_disarm` L5744–5757 / `_retry` L5784–5823 / `_onExternalMarketPrice` L5825–5871 / `_triggerExternalTrailingExitSell` L5873–5949：状态容器、pending 去重、失败保持 managed + 去重告警、15s 重试、isNewPeak 不卖、shouldSell 触发、strategy 字段、metadata 13 字段、成功 disarm/Failure 保留、冷却/在途守卫，逐项一致。
- `_ensurePcsTrader` L5954–5965（createTrader('pancakeswap-v2')/setLogger/setWallet(privateKey)/shareSignerFrom/日志）一致；`_executeSellLive` L5048–5074 路由/options 中 PCS `{slippage 0.001..0.5, quoteAddress: gradInfo.quoteToken||null, quoteToken: gradInfo.quoteToken||null}`、trader throw 转 `{success:false}` 一致；`_executeManualSell` L5452–5544 live 路由 L5497–5510、`_executeSell` 直调（L5526）一致。
- 7 处抑制点行号/条件全部核实：L3730、L3846、L3923、L4215–4217、L4289–4291、L4337–4340（唯一放行 `externalTrailingExit`）、L4646–4648（全清 disarm）；均带 `_isLive && _externalManagedTokens.has(lc)`。
- `_emitSellSignal` L4337 接管闸、L4416 `strategy.emitMetadata` 合并、`processSignal` L6060–6061 透传 `externalMarket` 到 trade metadata；`buyPrice` 取序确认：`_emitSellSignal` L4367 `holding?.averagePurchasePrice || token.buyPrice` vs 外盘触发 L5898 `token.buyPrice || holding.averagePurchasePrice`；`classifyExitKind(strategy)` 无 condition 归 `'other'`。
- 边界：`GangWssTradingEngine` `_wsPlatforms=['gang']` 被 `_initExternalMarketWatcher` 排除、`_graduatedManualIntercept` 覆盖返回 true；`BacktestEngine.js` 零 `ExternalMarketWatcher|externalTrailingExit` 引用；non-live 不创建 watcher、毕业走 `_emitGraduationSell`。
- 少量行号漂移：spec 写 `_executeSellLive` 路由/options `L5036-5070`，实际可执行段 `L5045–5074`（非阻断）。

### 0.4 停用依赖隔离

- `grep require` 6 个 M4 文件只需 `events`、`ws`、`ethers`、`decimal.js` 与本地模块；无 narrative/Jev/GMGN/cheat/buyPoint/pointType/sellPointType/策略库/DB 依赖。`BacktestEngine` 零接线。`richer-collector/Cargo.toml` 当前仅 `richer-core/serde/serde_json`，无停用服务 crate。
- 但 spec §5 L873 称「不读写任何 FA 因子键」与 M5 触发路径矛盾：`_triggerExternalTrailingExitSell` 读取 `_factorAggregator.buildFactorMap(t, now)`（只读、不写、不新增键）用于构造 signal factors/metadata；应改为「M4 模块零耦合；M5 触发点只读 FA 因子表、不写任何因子键/不新增键」。

---

## 1. Blocking 项（须修正后放行）

### B1. EOQ-1 Decimal 设计约束未按 Lead 裁定落地；缺 decimal.js 精确语义与离线依赖闸门

**位置**：§0.3 L52、§2.2 L163、§2.6 L512–533、§4.13 L841、§8.4 L949–954、§9 EOQ-1 L962。

**现状问题**：
1. §8.4 L953 仍写「若坚持只用 `rust_decimal`，需先修订 core-pure-modules 与 JS 语义（接受差异登记 DIV），否则对拍不可能逐位一致」；§9 EOQ-1 建议栏仍给「或裁定……登记 DIV（不推荐）」。这与 Lead 裁定冲突：**不得截断 60 位 decimal.js 结果；必须提供足够精度（动态/大十进制或等价精确实现），分别复刻 60 与 20 ROUND_HALF_UP；不能妥协为 f64/rust_decimal 截断**。spec 目前把 EOQ-1 写成「建议（供 Lead/PM 裁定）」，不是 blocking 设计约束。
2. 未落实 Lead 要求的离线依赖闸门：workspace `rust/Cargo.lock` 仅 64 包（含 `rust_decimal`，无 `bigdecimal`/`num-bigint`/`ruint`/`alloy`/`tokio`/`tungstenite`）；`rust/crates/richer-core/src/decimal.rs` 仍是 `rust_decimal::Decimal` 包装（`from_str` 无法解析 56–60 位串）。spec 未写「实现计划须明确自研/引入依赖并先评审」的流程门，也未说明 `richer-collector` 的 WS/HTTP/异步运行时/U256 方案（§8.1 仅建议 `tokio-tungstenite`/`ruint`/`alloy-primitives`，workspace 均无）。
3. 实现所需 decimal.js 语义细目不足，仅说「输出字符串格式必须复刻 decimal.js（去尾零/科学计数法规则需 fixture 对拍）」，未写明以下已实测且影响逐位对拍的行为：
   - 构造器保留全部输入数字、**不按 precision 截断**（含 `new D20(D60实例)` 也保留全位数）；number 输入经 JS `Number::toString` 最短表示转十进制（`new D(0.1)='0.1'`、`D('25.1').eq(25.1)===true`），不是二进制展开。
   - 算术（`minus/div/times/plus/pow`）**每步**按有效数字 precision 20/60 做 ROUND_HALF_UP；运算顺序不可合并/重排。20 位 tie 实测：`0.33333333333333333333` 与 `0.25` 的 `drawdown` 原始值 `24.999999999999999999`、`gte(25)=false`，但 `toNumber()` 得 `25`；f64 或先转 Number 会误卖。
   - 比较（`gte/gt/lte/lt/eq`）用已存全位数，不先四舍五入到 precision；与 JS number 阈值比较按 number 的最短十进制字符串（25→25，25.1→25.1）。
   - `toString`：去尾零；指数阈值 `toExpNeg=-7` / `toExpPos=21`（实测 `1e-7`→`1e-7`、`1e-6`→`0.000001`、`1e21`→`1e+21`、`1e20`→`100000000000000000000`）；构造器超长数字在 `toString` 也可转科学计数法并保留全部位数（`1`+50零+`1` → 57 字符科学串）。
   - `toNumber` 正确舍入到 IEEE-754 double（`33.333333333333333333→33.333333333333336`、`1e-400→0`）；`toFixed` 用 ROUND_HALF_UP（`1.005.toFixed(2)='1.01'`）且 `formatNumeric` 的 `new Decimal(s).isZero()` 判定；`pow(10,n)` 对正/负整数指数精确（`1e-12`/`1e-36`），`pow(2)` 对最多 48 位 `sqrtPriceX96` 按 60 位舍入。
   - 非法构造抛 `Error`，message 为 `[DecimalError] Invalid argument: <input>`（如 `abc`、`null`、`{}`→`[object Object]`）；`'NaN'`/`'Infinity'` 构造成功、`isFinite=false`。
   - `richer-core::decimal` 的统一要求（`core-pure-modules.md` L80/L1069「统一用 richer-core::decimal，不得另起两套 Decimal 语义」）应由 **同一个 precision-parameterized 实现**（`DecimalSpec{precision:20|60, rounding:HalfUp}`）承载，而不是两个库；spec 需显式写明并同步修订 core-pure-modules 措辞。

**正确期望**：把 §8.4/EOQ-1 改写为阻断设计约束 + 实现前评审门（依赖/自研方案、精度算法契约、fixture 对拍范围包含 56–60 位字符串、20 位 tie、科学计数法边界、toNumber/toFixed/比较阈值、NaN/Infinity/非法构造）；删除 `rust_decimal + DIV` 选项；明确 `richer-collector` 与 `richer-engine` 依赖的十进制实例来自统一 `richer-core::decimal` 的 20/60 两个配置。

### B2. EOQ-2 初始化失败语义未给出明确建议与 divergence

**位置**：§2.7.1 L571–572、§4.21 L849、§9 EOQ-2 L963。

**JS 现状实测/源码**：
- `_initExternalMarketWatcher`（引擎 L5658–5693）：构造/启动异常（如 `ANKR_WS_URL` 缺失/非法）→ `watcher=null`、`enabled=false`、ERROR 日志与 Telegram（L5686–5692）；**不往 `_externalManagedTokens` 加任何 token**，7 处抑制点均因 `managed` 为空而不生效；已毕业持仓仍可由断流/扫描等旧卖腿触发 → `_executeSellLive → _liveGraduatedInfo → _ensurePcsTrader` 走 PCS V2 卖出。
- 对照：`_arm` 订阅/池发现失败路径（L5700 先 `add(t)`，catch 返回 false）**保留 managed**、抑制旧卖腿、告警去重、15s 重试。
- 注意第三态：`drawdownSellPct` 非法在 try **外** throw，直接令引擎初始化失败（不是降级），spec 应明确区分。

**问题**：spec 虽在 §2.7.1 L572、§4.21 L849、EOQ-2 写了两态事实，但建议栏仅「由用户确认……或保持现状；M5 实现前需锁」，**没有明确建议**，也未登记 divergence；Lead 明确要求「spec 必须明确写出两态区别与建议，不能含糊；若 JS 现态与 CLAUDE.md/台账安全契约矛盾记录 divergence 交 Lead 裁定」。

**正确期望**：spec 增加两态对照表（init 失败 vs per-token arm 失败）+ 明确建议：按 CLAUDE.md/台账安全契约（「订阅/池发现失败保留接管态+告警+周期重试、不回落旧内盘卖腿」），初始化失败应 fail-closed 抑制旧卖腿（或将所有已毕业持仓纳入接管/仅人工处置）；同时登记 `DIV-M4-00x` 记录 JS 现态与该契约的差异并交 Lead 裁定；若 Lead 裁定 M5 保持 JS 逐位复刻，也须写明该默认并保留告警可见性与风险说明。此外指出 init 失败时 ERROR 文案「不自动降级卖腿」与实际行为不一致。

### B3. EOQ-3 重启恢复不传 dexPool：风险不完整、事实未核实、无修复建议/divergence

**位置**：§2.7.3 L602–603、§4.22 L850、§9 EOQ-3 L964。

**JS 源码事实（已实测核对）**：
- `_registerGraduatedHoldingsForExternalMarket` L5775：`await this._armExternalMarketWatch(t, { quoteToken: gi.quoteToken, platform: token?.platform || null })` —— **不传 dexPool**。
- `_liveGraduatedInfo` L5622–5650：`if (st && st.graduated) return { graduated: true, quoteToken: st.quoteToken ?? null };`（内存短路，不查 DB）；否则 DB 取 `kind in (graduation, token_quote_set) limit 10`，只读 `gradRow?.payload?.quoteToken || quoteRow?.payload?.quoteToken || null`，**不读 `payload.dexPool`，也不读 `payload.quote`**。
- `FA.state.quoteToken` 只在 tick 路径由 `tick.quote_token` 首写（`FourMemeFactorAggregator.js` L2532–2533，write-once）；`noteGraduation`（L5172–5181）**不写 quoteToken**。
- `WssEventWriter.enqueue` 落库 `payload: info`（`wss-event-writer.js` L18/L81）：
  - flap `LaunchedToDEX` info 含 `dexPool: d[1]`（lower）、`quoteToken`（`_nonBnbQuoteTokens.get`，BNB 盘 null）、`blockTimeMs/txHash` 等；
  - flap `TokenQuoteSet` info 含 `quoteToken`，**无 dexPool**；
  - four.meme `LiquidityAdded` info 含 `quote: lowerAddr(d[2])`（零地址=BNB），**无 `quoteToken`/`dexPool`**。

**风险**：spec EOQ-3 只提 flap 非 BNB 盘且把「wss_events 是否含 dexPool」留作疑问；实际风险还包括：(a) 重启后 FA state 若有 `graduated=true` 且 `quoteToken` 为 null（无 tick 捕获 quote_token 或状态重建场景），内存短路会跳过 DB，即使 DB 有 `graduate.dexPool/quoteToken` 也拿不到；(b) four.meme 非 BNB quote 盘的 DB 回查只认 `payload.quoteToken`、忽略 `payload.quote`，会导致 `gi.quoteToken=null`，watcher 回落到 WBNB/候选枚举，可能 `V3_UNSUPPORTED` / `NO_V2_POOL` / 选错池（与 EOQ-11 谨慎不盲卖原则冲突）；(c) 不传 dexPool 时一次额外 getPair 枚举可能命中非毕业事件主池之外的池。

**正确期望**：spec 应写清上述已核实事实、两平台差异与失败后果，并**明确给出修复建议/处置**：M4/M5 对拍基线默认逐位复刻 JS（不传 dexPool、不读 payload.quote/dexPool），同时登记 `DIV-M4-00x` 风险交 Lead；若 Lead 批准修复，M5 应：`_liveGraduatedInfo` 增补返回 `dexPool: gradRow?.payload?.dexPool || null`（flap）与 `quoteToken: gradRow?.payload?.quoteToken || (payload.quote 非零时) || quoteRow…`（four.meme），且 FA 短路仅在 `quoteToken` 非空（或失败需要 DB 补 dexPool）时短路；恢复路径 `_arm` 透传 `dexPool: gi.dexPool`。二选一必须写明并对应 fixture 期望。

### B4. §2.7.8 L690 quoteAddress 来源写反（与同节 L686 及 JS 源码矛盾）

**位置**：§2.7.8 L686（正确）与 L690（错误）。

**JS 实测/源码**：
- `_executeSellLive` L5002：`gradInfo = (await Promise.all([... , this._liveGraduatedInfo(signal.tokenAddress)]))[1]`；路由段 L5048–5059 使用 `gradInfo.graduated`、`gradInfo.quoteToken`。
- PCS options L5063–5066：`quoteAddress: gradInfo.quoteToken || null, quoteToken: gradInfo.quoteToken || null`。
- `gradInfo.quoteToken` 来自 `_liveGraduatedInfo`（FA `st.quoteToken` 由 tick `quote_token` 写入，或 DB `wss_events` 的 `graduation/token_quote_set` payload.quoteToken）。
- 外盘 trailing state 的 `state.quoteToken`（`_arm` L5715 = watcher `w.quote`；`_onPrice` L5852 = `evt.quoteToken || prev.quoteToken`）只写入 `_externalTrailingStates`、retry evt 与 `metadata.externalMarket.quoteToken`（L5921），**从未作为 PCS 路由 quote**。
- 反例（可复现）：若 token 的 FA state `st.quoteToken=null`（或 four.meme DB payload 只有 `quote`）而 trailing state 已通过 watcher 发现 `w.quote=QUOTE_X`：`metadata.externalMarket.quoteToken` 会是 QUOTE_X，但 `_executeSellLive` 的 `options.quoteAddress/quoteToken` 仍是 `null`（单跳 token→WBNB），二者不同源。

**正确期望**：修正 L690 为「PCS `quoteAddress/quoteToken` 取自 `_liveGraduatedInfo` 的 `gradInfo.quoteToken`（FA `st.quoteToken` 或 DB `wss_events` payload.quoteToken）；trailing state 的 `quoteToken`/`metadata.externalMarket.quoteToken` 仅观测留痕，不参与路由」，并在 §2.7.8/§7 测试契约中明确两字段不得混用（否则 M5 会按错误 contract 实现二跳路由与 fixture）。同时与 B3 联动补 `st.quoteToken=null` 时 PCS 路由单跳的风险说明。

### B5. EOQ-5/6 与 15 条 OPEN-QUESTION 的处置状态未定；EOQ-5 偏离 Lead「默认逐位复刻」

**位置**：§6 L892、§8.1 L937、§9 L962–976。

**问题**：
1. Lead 裁定「JS quirk 默认逐位复刻（EOQ-5/6 等），需明确哪些属已接受/需裁定；不得私修」。spec EOQ-5 L966 仍把「严格复刻并发竞态」与「改为 per-pair 串行队列（需登记差异与 fixture 标 `jsOnly` 或接受差异）」并列，**无默认结论**；§6 L892、§8.1 L937 也重复「若决定序列化……列为已知差异」，留下私改空间。
2. 实测冷 quote 竞态（探针 §0.2）：非 WBNB quote 首次 `_getQuoteRate` pending 期间，同 tx 的 Sync 与 Swap 都通过 dedupe 并各自 `await`，解析后发出两次 `onPrice`（`v2-sync`、`v2-swap` 同一 txHash）；`quoteRate` 被调用 2 次。改为 per-pair 串行队列或同步复刻单次 `lastEmitTx` 预写都会显著改变事件序列与重试/首次峰行为，属可观察行为变化，必须登记 divergence + Lead 批准 + 对应 fixture 与 JS 相异说明。
3. 15 条 EOQ 只有「建议」栏，没有统一状态（`accepted-replicate` / `needs-ruling` / `accepted-with-DIV`）；其中 EOQ-6 L967 说「当前保持 JS 行为」但未标已接受；EOQ-4/7/11/14/15 建议保持但未标 accepted；EOQ-8/9/12 仍开放是否修 quirk；EOQ-10 提出 Rust API 变化（显式 `PoolDiscoveryConfig`/缓存上下文/`now_sec` 参数）却未登记 DIV；EOQ-13 要求锁 trader 源码漂移，但无具体测试/fixture 条目。

**正确期望**：spec 增加 15 条 EOQ 的状态表：EOQ-5/6 默认 `accepted-replicate`（逐位复刻、fixture 记录竞态/同块接受行为）；EOQ-4/7/11/14/15 `accepted-replicate`；EOQ-8/9/12 默认 `accepted-replicate`（若要修复需 Lead 批准并 DIV）；EOQ-10 的 Rust API 差异登记 `DIV-M4-00x` 并说明 fixture 如何按调用参数录制；EOQ-13 明确补链地址漂移单测/fixture 行项；EOQ-1/2/3 按 B1–B3。§6/§8.1 删除无默认的「或串行化」表述，写「默认复刻 JS 异步/非 await/乱序可能；序列化须 DIV + Lead 签字」。

### B6. Fixture 7 类需求可实施性缺口（schema / 编码 / 注入 / 导出）

**位置**：§6 L884–893、§7 L897–912、§10.2 L994–1007。

**逐项实测缺口**：
1. **codec 遇 Decimal 直接抛错**：实测 `codec.encode(new Decimal('0.5'))` → `Error: encode: 函数不可编码 ($.constructor)`（Decimal 实例含 own enumerable `constructor` 函数）；`JSON.stringify(new Decimal('0.5'))` 走 `toJSON` 得 `"0.5"`。spec §7 L899 只笼统写「Decimal 值同时记录精确字符串与（必要时）toNumber 值」，未定义 schema（哪些键输出 string、是否加 `$jsDecimal`、Rust loader 如何映射）。watcher 价格事件 `priceQuote/priceBnb`、`swapFromV2` 的 `amountToken/amountQuote/priceQuote`、`pool-discovery` `spot/rate/tvlBnb/bnbPerQuote` 全是 Decimal 对象，直接喂 codec 必炸；须定归一化规则或扩展 codec 并评审。
2. **`$jsBigInt` 说明过期**：§7 L899 写「`js-numeric` codec 当前不支持 `$jsBigInt`，见 `js-numeric.md` §6.1」；实测 `core-fixture-codec.cjs` 已支持 `$jsBigInt` encode/decode/validate（L6/L39/L85），`js-numeric.md` L781 亦写「现已支持」。应改；并统一大整数/大数编码：`$jsBigInt`（BigInt）与字符串/十六进制（hex data、Decimal 串）。
3. **缺 fixture JSON schema 与录制器契约**：§7 只有「统一约定 + 需求表」，没有顶层字段（schemaVersion/file/cases/id/input/expect/expectThrow 等）、`$jsNumber`(NaN/Inf)/`$jsThrow`/`$jsUndefined`/`$jsMap` 的期望编码、时钟步进/事件轨迹格式、以及各 fixture 的 JS 录制脚本（现有 `record-*-fixtures.cjs` 模式）。M4-T5 无法从 spec 直接落出与 Rust 对齐的 fixture。
4. **`pool-discovery` 非导出函数**：`pool-discovery.js` module.exports（L431–450）只导出 `CHAINS/REASONS/DEFAULTS/ZERO/lc/human/sortTokens/readDecimals/readV2State/readV3State/anchorPool/readPoolSpot/resolveQuoteRatePool/resolveQuoteRateBnb/enumerateCandidates/discoverMainPool/discoverNativeRate/createProvider`；**`evaluateCandidate`、`readTokenSymbol`、`assertPoolMatches` 未导出**。§7 L906 要求直接录 `evaluateCandidate` 四闸/优先级 fixture，在不改 JS 的约束下不可直接调用（只能经 `discoverMainPool` 驱动，或 harness 内复刻/注入；后者违反「JS oracle」）。须改 fixture 设计为经 `discoverMainPool` + provider.call stub 覆盖四闸，或明确 Rust 单测承接不可达分支。
5. **`readDecimals` 非法值 ABI 不可达**：§7 L906 要求 `readDecimals` 测 `-1/小数/非数`；`readDecimals` 内部 `new ethers.Contract(...).decimals()` 经 ABI `uint8` 解码，合法返回只可能是 `0..255` 的 bigint（如 37/255），负数/小数/非数无法经 provider.call 的合法 ABI 返回；须改用例为 0/36/37/255，或定义 Contract 级 mock 层（不属普通 provider stub）。
6. **时钟不可注入（JS 侧）**：§7 L899 要求「时间/时钟通过显式字段注入」，但 JS 多处无时钟参数：watcher `_getQuoteRate` 的 `Date.now()`/TTL/`atMs`、`_onNotification` 的 `lastEventAt`/`eventTsMs`/`_lastLogAt`；`pool-discovery.discoverMainPool` 的 `nowSec = Math.floor(Date.now()/1000)`（EOQ-10 已承认）；`AnkrWsClient` 的 `_connectingSince`/各 setTimeout/setInterval/`stats.lastMessageAt`。录制器须定义 Date.now/timer/WS 注入方式（如 monkey-patch 并在用例级步进时钟；或 fixture 仅用相对时间/归一化字段）；Rust 侧须显式给 watcher/pool_discovery/ankr 注入 Clock/now 参数。
7. **`ankr-ws-client` 录制 harness 未定义**：`AnkrWsClient` 构造内部 `new WebSocket(this.url)`、`setInterval/setTimeout/Date.now` 直读，仓库无其直测（§1.2 自认）。要产出「原始 WS 帧序列 + 时钟步进」fixture，需要 fake `WebSocket`（或 `ws` 模块替身）+ fake timers + 时钟步进协议；spec 未指定。另 §7 L907 要求「真实录一帧 ANKR BSC eth_subscribe + 一条 logs 通知作为形状锚」，与 §10.2 L996「零 DB/零网络：M4 所有单测与 fixture 回放严禁触网/触库；真实 ANKR/BSC 探针只在 Merge 前手工验证」存在口径冲突，应改为「人工抓取脱敏后的静态形状锚样本（注明来源/日期/无 key），fixture 回放零网络」。
8. **watcher 并发竞态录制**：EOQ-5/同 tx 竞态需要确定性控制 `_getQuoteRate` 的挂起与解析顺序（deferred），不能依赖真实异步时序；spec §7 L908 只写「含冷 quote rate 慢 RPC 竞态路径」，须写明用可注入 deferred（覆盖 `_getQuoteRate` 或生产注入）与微任务/事件顺序稳定录制，否则录制结果可能 flaky（另需注意 eventTsMs/lastLogAt 的 Date.now 归一化）。
9. **RPC 注入缺 blockTag**：§6 L890 建议 `trait EvmRpc { async fn call(&self, to, data); async fn block_number(...) }` **无 blockTag 参数**，但 `readV2State/readV3State/readPoolSpot/anchorPool` 都接受 `blockTag` 并传入 ethers（`{}` vs `{blockTag:0}` vs `{blockTag:n}`）；`_anchorWatch` 调 `_readV2State(pair, blockNumber)`、`readV3State` 的 `observations(slot0[2], o)` 均依赖它。trait 必须带 block tag 并保留 `null/undefined` vs `0` 区别；同时 §7 L906「fixture 以 eth_call 请求→响应表录制」与 §6「或直接方法级 trait」二选一需明确：若走 raw calldata，Rust 必须实现与 ethers 一致的 ABI 选择器/编解码与 eth_call params；若走方法级，fixture 应录方法+参数+返回值，而非原始 calldata。
10. `rust/fixtures/collector/` 目录当前不存在（M4-T5 新建，可接受）；`external-trailing-exit.json` 路径与 core-pure-modules L1256 固定路径一致（√）。

**正确期望**：§6/§7 补可执行清单：fixture JSON schema 与编码协议（Decimal/BigInt/undefined/NaN/Throw/Map/Set、时钟步进与事件轨迹）、各 fixture 录制脚本与注入 harness（fake WebSocket/timer/Date.now、deferred quote rate、env 恢复、模块缓存隔离）、不可导出/不可达分支的处理（经 discoverMainPool 或降级 Rust 单测并记录原因）、RPC trait 带 block tag 与 raw/method 级二选一、真实形状锚与零网络边界；并同步修正 §7 的过时 `$jsBigInt` 说明。

### B7. §4.6 `'0'` 峰边界反例错误；§2.5.3 anchor/RPC 错误码传递说明不实

**位置**：§4.6 L834、§2.5.3 L466（及 §4.20 L848）。

**JS 实测反例**：
1. §4.6 L834 写「`peakPriceBnb='0'` 不是空 → 有峰但 `new Decimal('0')` 作为 prevPeak 会在后续 `div(0)` 出 Infinity（非法状态，未防御；fuzz 覆盖）」。实测：
   - `evaluateExternalTrailingExit({peakPriceBnb:'0'}, '1')` → 分支 A：`{peak:'1', isNewPeak:true, shouldSell:false, drawdownPct:0}`；`price='0.5'` 同。
   - 原因：合法 `price>0` 恒满足 `price.gte(0)` → 永远走分支 A，**不会进入分支 B 的 `div(prevPeak)`**；`div(0)` 对合法正价格不可达。
   - 真正会出异常值的是 `peakPriceBnb='NaN'` / `'Infinity'`：`price.gte(prevPeak)` 为 false → 分支 B，`drawdownPct=NaN`、`shouldSell=false`、`isNewPeak=false`（不 throw）；`peakPriceBnb='abc'` 则在 `new Decimal(...)` 抛 `Error: [DecimalError] Invalid argument: abc`（在 try 之外，向上传播）。
   - **正确期望**：把 §4.6 改成上述实测，并把 fuzz/fixture 用例改为 `'NaN'`/`'Infinity'`/`'abc'`（以及非字符串 Decimal/number 峰），删除 div(0) 描述。
2. §2.5.3 L466 写「保留 err.code，如 `V3_UNSUPPORTED` 不会走到这里；通常无 code→SUBSCRIBE_FAILED」。实测：try 块包含 `await _anchorWatch(watchObj)`；anchor 的 `provider.getBlockNumber()`/`readV2State` 抛出的 ethers/RPC 错误通常自带 `.code`（探针用 `Object.assign(new Error('rpc'),{code:'NETWORK_ERROR'})` → watch 抛 `code='NETWORK_ERROR'`、message `订阅 <pair> 失败: rpc`，同时完成回滚：`_watches/_pairToToken` 清空、`subscribeFailures=1`、`removeSubscription` 被调）。仅无 code 的普通 Error（含 ack timeout 的 `subscribe_ack_timeout: ...` 无 code）才落 `SUBSCRIBE_FAILED`。
   - **正确期望**：明确「`watch` 的 try 覆盖订阅 ack 与首锚；err.code 原样保留（包括 ethers RPC 错误码）；无 code 才 `SUBSCRIBE_FAILED`」，并据此定义 §4.20/§7 fixture 的期望 code（fixture 需 mock 无 code 错误或断言真实 code）。`_arm` 告警去重 kind 随之取该 code。

---

## 2. 非阻断勘误与细节建议

1. **EOQ 引用错号**：§2.4.5 L353「见 EOQ-10」应为 EOQ-9（EOQ-10 是 pool-discovery）。§2.1 L105「（ECO-14）」应为「EOQ-13」。
2. **§2.2 L204 反向池数值例小数位歧义**：`token0=QUOTE` 的 `{a0in:5e18, a0out:0, a1in:0, a1out:10e18}` 只有在 **dec0=18/dec1=18** 时得 `amountToken:'10', amountQuote:'5', priceQuote:'0.5'`；若沿用上一条 dec0=6/dec1=18 的池，实测得 `amountQuote:'5000000000000', priceQuote:'500000000000'`。应写明该例池 decimals=18/18（或另列 dec6/18 期望）。
3. **§2.2 L163「（测试直接断言）」失实**：仓库现存唯一触及 swap-decoder 的测试是 `_test_external_market_watcher.cjs` 的少量纯函数段；`swap-decoder.js` 头注释提到的 `test/test-swap-decoder.js` 同样不存在（spec 只在 §2.1 标了 `test-swap-feed-chain-config.js` 缺失，ECO-14；swap-decoder 注释漂移未提）。建议补一句并考虑在 M4 fixture 中锁模块级无 IO/无 Date.now（当前无断言）。
4. **§2.3.1 L218 DEFAULTS 并未冻结**：源码 `DEFAULTS` 是普通对象（仅 `REASONS` 用 `Object.freeze`）；无代码修改它，但「冻结语义由代码常量承担」措辞易误读为已 freeze。建议改为「普通只读约定对象；Rust 用常量/只读配置」。
5. **§2.3.4 L268 顺序措辞**：`Promise.all` 保持的是**输入序**，不是「jobs 完成序」；建议去掉「完成序」字样（返回顺序确为 V2 Set 序→V3 factory→quote→fee）。
6. **§2.6 L516 `nowMs`「空/undefined→null」**：源码是 `opts.nowMs != null ? opts.nowMs : null`，只有 `null`/`undefined` 转 null；`''` 会被原样保留（`peakAt:''`）。「空」措辞建议精确为 null/undefined。
7. **§2.5.3 L466 附近漏写 `NO_PAIR` 守卫**：`watch()` L212 有 `if (!pair || !quote) throw makeError('NO_PAIR', '未找到 <token> 的可路由 V2 主池')`；内置 `_discoverV2Pair` 不会返回空，但 `_discoverV2Pair` 是测试注入 seam（现有 watcher 测试即覆写），§10.2 清单列了 NO_PAIR 而正文 §2.5.3 未述。建议补入 body 并加 fixture（覆写 discovery 返回空）。
8. **§5 L873「零耦合；不读写任何 FA 因子键」**：如前 §0.4，M5 `_trigger` 只读 `FA.buildFactorMap`；应改为 M4 模块零耦合、M5 只读不写且不新增键。
9. **§8.1 L932 dataWords/U256 论述**：每个词恰切 64 hex（≤2^256−1），不存在「JS 未校验超 256 位/任意大整」；`U256` + `I256`（`toInt256` 补码）足够，不需 BigUint（除非想复刻 `Number(w[2])` 对畸形大字的精度）。同时 U256 crate/自研实现应纳入 B1/依赖评审清单。
10. **§8.1 L934/§8.1 L935 依赖未在 workspace**：`tokio-tungstenite`、`ruint/alloy-primitives`、`bigdecimal`、HTTP JSON-RPC 客户端、异步运行时均不在 `rust/Cargo.lock`（64 包）；spec 应把依赖选型（引入 vs 自研、离线可用性、许可证/体积）列入 M4 实现计划先评审（Lead 裁定要求 EOQ-1 必须如此，WS/RPC 同理）。
11. **§2.5.1 L407 边缘 quirk 未列**：单独注入 `opts.wsClient` 而未注入 `opts.provider`，或同时给 `config.wsUrl`+`config.httpUrl` 但未注入 provider 时，构造器仍走 `resolveAnkrUrls`（要求 `ANKR_WS_URL` env，否则抛错）；`config.wsUrl && opts.provider` 才跳过 env。建议在 §2.5.1 标注（测试/部署 fixture 约定）。
12. **`ankr-ws-client` 未记 quirk**：`stop()`/`_scheduleReconnect()` 的 `_rejectAllPending` 只遍历 `_pending`；在**断线状态**下通过 `addSubscription` 登记的 waiter（无 pending 条目）不会被 `wss_stopped`/`wss_connection_closed` 拒绝，而是等到 `subAckMs` 定时器以 `subscribe_ack_timeout` 拒绝；spec §2.4.3/§2.4.6 未写。若追求逐位对拍，应在 quirk 列表/EOQ 中登记（默认复刻）。
13. **§0.1 L24/§0.1 L7 台账口径**：`ledger.json` 的 `collector.external-market` `js` 只列 watcher + `external-market/*`，未含 `src/trading-engine/core/external-trailing-exit.js`；后者在 `core-pure-modules.md` L80/L1069 登记为 M4（crate 建议 richer-collector）。spec L24「core-pure-modules 已登记为 M4 资产，当前 rust/crates/richer-core 尚未实现」建议改为「core-pure-modules 表已列 external-trailing-exit（M4/richer-collector，复用 richer-core::decimal）；workspace 尚未实现」，并提醒 PM 同步 ledger/test-matrix 归属。
14. **§2.7.8 L681/L1038 行号**：`_executeSellLive` 可执行路由/options 段 L5045–5074（L5036 是注释段起点）；可顺手校正。
15. **`test/_test_external_trailing_exit.cjs` 标题数值 8.333333333333332**：测试 L40 用容差断言（`abs(r.drawdownPct - 8.333333333333332) < 1e-9`），实测值 `8.333333333333334`；fixture 录制以实测为准，勿照抄测试常数。
16. **§2.6 line 523 科学计数法**：`price.toString()` 对极小/极大值会输出科学计数法（如 `8.007158e-9`、超 1e21 的整数峰）；spec §2.6 表格与 §4.13 未点出，建议在 §2.6 明确「peak/last 字符串是 decimal.js 规范化表示，可能为指数形式；fixture 锁边界」，并纳入 B1 语义清单。
17. **§7 fixture `T322` 可选**：`_resolveRoute` 属 M5，且单个换算点建议直接由纯函数/stub provider 录；真实 token 数值锚仅作展示，不应依赖网络或未校验地址。

---

## 3. OPEN-QUESTION 15 条逐条核对（含 Lead 裁定核对）

| 编号 | spec 现状 | QA 判断与要求 |
|---|---|---|
| EOQ-1 | 建议扩展 decimal；仍留 rust_decimal+DIV 选项 | **不闭合（B1 blocking）**：按 Lead 裁定写为强制设计约束；补 decimal.js 精确语义与依赖评审门 |
| EOQ-2 | 两态事实已写；建议「由用户确认…或保持现状」 | **不闭合（B2 blocking）**：补明确建议 + 默认 + divergence 登记 |
| EOQ-3 | 提 flap 风险；payload 事实带问号；无建议 | **不闭合（B3 blocking）**：补两平台 payload 事实、four.meme 不对称、修复建议 + DIV/默认 |
| EOQ-4 | 建议保持 JS（错误分类分开、行为一致） | 可接受（标注 `accepted-replicate`；cursor 已推进/不重试/lastEmitTx 未写） |
| EOQ-5 | 复刻竞态 vs per-pair 串行二选一，无默认 | **不闭合（B5 blocking）**：Lead 裁定默认逐位复刻；探针已证重复发价；串行化须 DIV + Lead |
| EOQ-6 | 「当前保持 JS 行为」 | 可接受但应标 `accepted-replicate`（anchor 同块接受已实测） |
| EOQ-7 | 确认是否保留残留语义 | 应标 `accepted-replicate`（仅观测、不参与判定） |
| EOQ-8 | 确认 stop 不清 pending 是否修 | 默认 `accepted-replicate`；若加代际守卫须 DIV + Lead（并补 fixture） |
| EOQ-9 | 确认多 waiter 超时/subscribed 微任务是否复刻 | 默认 `accepted-replicate`；如需修复须 DIV + Lead（并补 waiters 边界 fixture） |
| EOQ-10 | 建议 Rust 显式 config/cache/now_sec 并「登记 API 差异」 | 应登记 DIV-M4 并说明 fixture 隔离（QUOTE_DECIMALS 模块级缓存）与时钟注入（B6） |
| EOQ-11 | 确认保持（V3 首个流动性即抛等） | 可接受（标注 `accepted-replicate`） |
| EOQ-12 | 是否原样实现配置边界/或加校验 | 默认 `accepted-replicate`（Lead：JS quirk 默认复刻）；若要校验需用户确认 + DIV |
| EOQ-13 | 建议补 fixture/单测锁常量与 trader 源码 | 部分：fixture 表只锁常量值，缺「对 `PancakeSwapV2Trader` 源码漂移比对」条目；建议补最小 drift 单测/fixture 行项或登记接受 |
| EOQ-14 | 建议保持（priceBnbStr→Number、buyPrice 取序、FA 异常吞） | 可接受（标注 `accepted-replicate`） |
| EOQ-15 | 确认保持内存态（不持久化） | 可接受（标注 `accepted-replicate`） |

**总要求**：§9 增加「处置状态」列（`accepted-replicate` / `needs-Lead-ruling` / `accepted-with-DIV-<id>`），所有需偏离 JS 的项先写 DIV 到 `divergence.json` 再进实现。

---

## 4. Fixture 7 类需求可实施性评估

| Fixture（§7） | 可实施性 | 必须补充的契约/阻碍 |
|---|---|---|
| `external-trailing-exit.json` | 高（纯函数） | 定义 Decimal 输入/输出编码（string；NaN/Infinity 用 `$jsNumber`）；lock tie（raw 24.999999999999999999 vs toNumber 25）、科学计数法峰、非法构造 `$jsThrow`；修正 B7 的 `'0'`/`'NaN'`/`'Infinity'` 用例 |
| `external-market-chain-config.json` | 高（纯数据+env） | recorder 需保存/恢复 `process.env.ANKR_WS_URL`（含未定义、空、短 key、尾斜杠）；锁 `SOURCES`/ABI 字符串；如需 trader 漂移锁补 EOQ-13 |
| `external-market-swap-decode.json` | 高（纯函数） | BigInt 用 `$jsBigInt`（codec 已支持，修正 §7 旧说明）；Decimal 输出归一化为字符串（codec 直接 encode 会抛错）；每个输出的期望形状固定；补 decode 错误 `$jsThrow` 与 V3 9 参 |
| `external-market-pool-discovery.json` | 中 | `evaluateCandidate`/`readTokenSymbol` 未导出 → 经 `discoverMainPool` 驱动或调整口径；`readDecimals` 非法 -1/小数/非数 ABI 不可达 → 改 37/255 或 Contract 级 mock；`discoverMainPool` 的 `nowSec=Date.now()` 不可注入 → Date.now 桩或旧时间戳；`QUOTE_DECIMALS` 模块级缓存须隔离（模块重载/每用例新进程式）；provider.call 录制需固定 blockTag 行为 |
| `external-market-ws-client.json` | **低/中（B6 阻断）** | 需 fake WebSocket/fake timers/Date.now 步进 harness（仓库无其测试）；定义帧序列与事件/stats 轨迹 schema；真实 ANKR 帧改静态脱敏样本以符合零网络；覆盖 stop/rejectAllPending 边界（含非 pending waiters） |
| `external-market-watcher.json` | 中 | 需 Date.now 桩（eventTsMs/lastLogAt/TTL）或归一化；deferred `_getQuoteRate` 控竞态（EOQ-5）；provider stub 需含 V2 factory/V3 factory/pool/ERC20 calldata；`NO_PAIR` 守卫（覆写 discovery）；错误 code 期望按 B7 |
| `external-market-t322-replay.json`（可选） | 中 | `_resolveRoute` 归 M5；本 fixture 只锁单点换算/纯函数数值；勿依赖网络/真实地址漂移 |
| 引擎接线 fixture（M5 建议） | 中 | 可用现有 `_test_external_trailing_exit` 原型桩模式；需定义 `_notifyLiveAlert`/telegram/db/Date.now 桩、7 抑制点逐点、`gradInfo.quoteToken` 路由（B4）、stop pending/init 失败（B2） |

---

## 5. 外部依赖注入与停用面隔离结论

- 注入 seam 设计方向正确：watcher `opts.provider/wsClient/chain/onPrice/logger/experimentId`；AnkrWsClient 参数化 URL/时延/RPC 方法名；pool-discovery 显式 provider+cache；纯函数模块零 IO；引擎可注入 watcher 桩/alert。M4 文件 require 面无叙事/Jev/GMGN/作弊/BP/pointType/策略包/DB；`BacktestEngine` 零接线；gang 被 `_wsPlatforms` 排除（隔离项整体 PASS）。
- 需补：RPC trait 的 blockTag（B6.9）；watcher/pool_discovery 的 Clock/now 注入（B6.6）；离线 crate 选型/评审门（B1/B6; WS/HTTP/async/U256/decimal）；`createProvider` 的 timeout/options 在无网络单测中的可断言性；JS 录制侧 fake WS/timer/Date.now harness。
- `richer-collector` 当前依赖仅 `richer-core/serde/serde_json`，无停用服务 crate（隔离 OK）。

---

## 6. 放行条件

修正 B1–B7 并由 Lead 签字/登记相关 DIV 后，可重新提交轻量复审（重点复核：§8.4/EOQ-1 契约与实现计划门、EOQ-2/3 建议与 divergence、§2.7.8 L690、§9 15 条状态表、§6/§7 fixture schema 与注入/harness 清单、§4.6/L466 修正）；主体公式与引擎接线无需重审全部，但 B1/B6 的任何改动需同步核对 fixture 期望与 Rust 接口定义。

---

## 7. r2 复验（2026-12-24，commit `c560e62e`）

- 复验对象：`docs/rust-migration/specs/richer-collector/external-market.md`，commit `c560e62e`，1275 行；实测 sha256 = `91bf8c55e88aec572539f4f11859c869a9de834aa78f04e1e1648362e107d4df`（与协调消息一致）。
- 同步对象：`docs/rust-migration/divergence.json`（当前含 `DIV-M4-001`/`DIV-M4-002`/`DIV-M4-003`）；核验时工作区 HEAD `18178b10`（r2 记录修订时 `17996819`）。
- 基线核验：`git diff 093732b3..HEAD --` 6 个目标 JS、引擎 3 文件、`config/default.json`、两份 `_test_external_*` **仍为 0 字节差异**；`node test/_test_external_market_watcher.cjs` rc=0、`node test/_test_external_trailing_exit.cjs` rc=0（8/8）。
- 方法：逐节读 r2 全文与 §12 闭合表；独立 Node 探针复测 Decimal 新语义声明、method 集合、ethers `provider.call` 形状、`ws` require 缓存机制、`PancakeSwapV2Trader` 常量、`createProvider` 可观测性；对照 `divergence.json` 实际条目。只改本报告，不改 spec/代码，不 commit。

### 7.1 总体结论

**最终结论：FAIL（轻量残留；B1–B7 的主体设计/事实均已闭合，无设计返工项；修正 R1–R6 后可直接判 PASS，无需重审全部公式）。**

| 项 | 复验结果 | 说明 |
|---|---|---|
| B1 Decimal 硬约束/精确语义/方案 A/B 闸门 | **基本闭合，残留 R4** | §2.2.5 新增的 8 条语义、运算集合、tie/科学计数/toNumber/toFixed/非法构造等与 Node 实测匹配；§8.4 已改 blocking design constraint、无 DIV 妥协、方案 A/B + 依赖先评审门；但 §2.2.5 L176 `new D(2).pow(192)` 精确性表述在默认 precision 20 下实测为假（须标明 D60），且 Option A「U256 尾数运算」对 60 位乘法/除法中间量不足 |
| B2 EOQ-2 / DIV-M4-001 fail-closed | **主体闭合** | §2.7.1.1 两态+第三态（配置非法硬 throw）+ Rust 契约（managed 抑制/告警/降级态/15s 重试/恢复解除）完整；DIV-M4-001 已登记 accepted-lead；残留小点：init 时持仓尚未加载（须由恢复/毕业钩子补挂，§2.7.3 L652 仍以 JS `if watcher` 描述） |
| B3 EOQ-3 / DIV-M4-002 DB 恢复 | **基本闭合，残留 R5** | 已核实并写入 `wss_events payload=info`、flap graduation `dexPool+quoteToken`、`token_quote_set.quoteToken`、four.meme `quote`、FA tick write-once/`noteGraduation` 不写 quoteToken；restore 与 `_liveGraduatedInfo` 补全+回退规则已写；**但通用 `_liveGraduatedInfo` 分支（FA `st.graduated=true, quoteToken=null` 且 DB 成功无 gradRow）未明确 `graduated` 保持 true** |
| B4 quoteAddress 来源 | **闭合** | §2.7.8 L756/L761–764 明确 PCS `quoteAddress/quoteToken` 唯一来源 `gradInfo.quoteToken`，trailing/`metadata.externalMarket.quoteToken` 不参与路由；`_executeSellLive` 可执行段行号改为 L5045–5074（PCS options L5063–5066），与实测一致；含反例与测试项 |
| B5 EOQ 15 状态表 / EOQ-5 默认复刻 | **基本闭合，残留 R1** | §9 15 条状态全部填写（EOQ-5/6/4/7/8/9/11/12/13/14/15 `accepted-replicate`；EOQ-1 `accepted-lead`；EOQ-2/3 `accepted-lead-with-DIV-001/002`）；§6.6/§8.1 已写默认复刻、串行需新 DIV；**但 EOQ-10 / DIV-M4-003 状态把已登记条目写成「待登记/未在 divergence.json」** |
| B6 Fixture 可实施性 | **基本闭合，残留 R2/R3/R6** | `$jsDecimal` 协议/schema、`$jsBigInt` 更正、fake clock/timer、deferred 竞态、私有函数 `Module._compile`、`readDecimals` ABI 不可达、`BlockTag` 方法级 trait、零网络与静态形状锚/大 fixture manifest 均已补；**但 JS fake WS 注入配方 `require.cache['ws']` 实测无效；JS oracle provider 用 ethers.Contract 需 `call(tx)` 适配层未写；trader 漂移对比 QUOTE_CANDIDATES 含 WBNB 与 SOURCES 9 项不相等** |
| B7 §4.6/错误码事实 | **闭合** | §4.6 L908 与 §2.6 L557 已按实测改：`'0'` 峰→分支 A 新高不 div(0)；`'NaN'/'Infinity'`→分支 B `drawdownPct=NaN`、shouldSell=false；`'abc'`→`[DecimalError] Invalid argument: abc`。§2.5.3 L491/§4.20 L922 已写 anchor/RPC 错误码原样保留（`NETWORK_ERROR` 实测）→ 仅无 code 才 `SUBSCRIBE_FAILED`；首锚失败回滚与 `NO_PAIR` 守卫已补 |
| 非阻断 17 条 | **基本闭合，残留 R7/R8** | §12 表逐条对应；仅 §2.5.1 env 边界新注表述不准确、少量数字/计数笔误（见 §7.3） |

### 7.2 r2 实测证据（Node v23.4.0，零 DB/零网络）

| 探针 | 实测 | 对照 r2 |
|---|---|---|
| `new D(2).pow(192)`（默认 precision 20） | `6.2771017353866807638e+57`（20 位有效数字，非 58 位） | **反例：§2.2.5 L176 未写实例；`new D60(2).pow(192)` 才是 58 位精确 `6277101735386680763835789423207666416102355444464034512896`** |
| `new D60('123456789012345678901234567890123456789012345678').pow(2)` | `1.52415787532388367504953515625666819450083828731534827034278e+94`；D20 同表达式 `1.524157875323883675e+94` | 支持「按 60 位舍入」须明确 D60 |
| `new D(10).pow(-12/-36)` | `'1e-12'`/`'1e-36'`（D20 亦精确） | 与 L176 一致 |
| `new D('24.999999999999999999').gte(25)` / `'25.000000000000000000'` | false / true | 与 L178 一致 |
| `new D(0.001)` / `new D(1e-7)` / `new D(1e21)` / `new D('1e-400')` | `'0.001'`/`'1e-7'`/`'1e+21'`/`'1e-400'` | 与 L172/L179 一致 |
| `new D('0.123456789012345678901234567890')`；`new D(D60(同串))` | 均 `'0.12345678901234567890123456789'`（29 位有效，尾零去） | 与 L171「保留 29 位」一致（措辞「原样」略松） |
| `'1'+'0'*50+'1'` → `toString` | `'1.000000000000000000000000000000000000000000000000001e+51'` | 与 L179 一致（52 位） |
| `'1'+'0'*59+'1'` → `toString` | `'1.000000000000000000000000000000000000000000000000000000000001e+60'`（**61 位数字**） | L179 标注「60 位」笔误（实为 61 位） |
| `1.005.toFixed(2)`；`25.1` 比较 | `'1.01'`；`new D('25.1').eq(25.1)===true` | 一致 |
| `new D(1)` 实例检测 | `'isDecimal' in inst === false`；`inst.constructor.precision===20` | 与 L173 一致 |
| 6 文件 Decimal 方法 grep | 实际使用 `plus/minus/times/div/pow/gte/gt/lt/lte/isFinite/isZero/toFixed/toNumber/toString`；`.floor(` 命中 `Math.floor`；无 `sd/dp/toPrecision/toExponential/round/ceil/abs/neg`；**pow 实参仅整数**（192、2、整数 decimals/diff −36..36） | 运算集合声明成立；**§2.2.3 L211「pow(负数) 支持小数次幂」措辞错误**（是负整数指数，无小数指数需求） |
| `require.resolve('ws')` | `/Users/nobody1/Desktop/Codes/richer-js/node_modules/ws/index.js`；`require.cache['ws']` 为 `false`（无此键）；`require('ws')` 返回类（`typeof=function`，静态 `OPEN=1/CONNECTING=0`） | **反例：§7.2 L1040「require.cache['ws']」注入方式无效** |
| ethers `provider.call(tx)` 形状（`getPair()` / `{blockTag:0}` / `{blockTag:123}`） | tx 为 `{to,data}`；带 blockTag 时为 `{blockTag:0|123,to,data}` | JS oracle provider 必须实现 `call(tx)`；方法级表需适配层 |
| `PancakeSwapV2Trader.js` 常量 | `QUOTE_CANDIDATES` 长度 **10**（首项 `WBNB_LC`）+ 9 候选；`SOURCES.V2_QUOTE_CANDIDATES` 长度 **9**（不含 WBNB） | **§7.4 L1070「逐项断言相等」naive 会红**（须排除/切片 WBNB） |
| `createProvider` 可观测性 | `p._timeoutMs===8000`，`p._getConnection().timeout===8000`；实例自有键仅 `_timeoutMs`（`_options` 不存在） | `batchMaxCount/staticNetwork` 不可直接读写（见 E3） |
| `divergence.json` | 条目 001/002/003 均在；003 `status:"accepted-lead (2026-12-24 EOQ-10)"`，由 `c560e62e` 新增 | **反例：spec 头部/§9/§9.1/§12 仍称 003 未登记/待 Lead** |

### 7.3 r2 残留必须修正项（修正后 PASS）

#### R1. DIV-M4-003 登记状态与仓库/裁定矛盾（必改）

**位置**：spec 头部 L5、§9 总规则 L1143、EOQ-10 行 L1156、§9.1 L1169/L1171、§12 L1256、验收 L1206。

**事实**：`docs/rust-migration/divergence.json` L127–132 已登记 `DIV-M4-003`（module `richer-collector/external-market API`，summary：Rust 增加 Clock 注入参数/API 形状，行为与 JS 相同，仅测试/确定性用途；`status: "accepted-lead (2026-12-24 EOQ-10)"`，随 commit `c560e62e` 入库）。spec 仍写「`DIV-M4-001`/`DIV-M4-002` 见 divergence.json（commit `6bf3ab66`）」「DIV-M4-003（建议，未在 divergence.json）」「待 Lead 决定/登记」「divergence.json 尚未登记，建议 Lead 补 DIV-M4-003」。

**正确期望**：全篇同步为「DIV-M4-001/002/003 均已登记 accepted-lead（003 随 `c560e62e`/EOQ-10 登记）」；EOQ-10 口径改为「业务行为默认逐位复刻 + Rust 按已登记 DIV-M4-003 提供显式 `PoolDiscoveryConfig`/缓存上下文/`now_sec`（Clock）参数；默认值保持 0.01/18/3600/5000/100，不改变默认输出」；§9.1/§12/§10.2 删「待登记」措辞。

#### R2. Fixture 配方错误：`require.cache['ws']` 无法注入 fake WebSocket（必改）

**位置**：§7.2 L1040。

**反例（实测）**：`require.resolve('ws') === '.../node_modules/ws/index.js'`，`require.cache['ws']` 为 `false`（Node `require.cache` 以解析后的绝对路径为键）。按 r2 原文在 `require('ankr-ws-client.js')` 前写 `require.cache['ws'] = ...` 不会替换 `ws`；且 `ankr-ws-client.js` 模块加载时就把 `WebSocket` 捕获到模块作用域（L17），若此前已被 watcher/其它用例加载，后续替换也不生效。

**正确期望**：harness 改为以下之一并写明：① 在首次 require `ankr-ws-client.js` 前执行 `const p=require.resolve('ws'); require.cache[p]={id:p,filename:p,loaded:true,exports:FakeWebSocket};` 并删除 `ankr-ws-client.js` 的 `require.cache` 条目（或每用例重载）；② 拦截 `Module._load`，对 request `'ws'` 返回 fake。fake 需提供静态 `OPEN/CONNECTING/CLOSING/CLOSED`、`on/removeAllListeners/send/ping/close/terminate/readyState`（这些 spec 已列，正确）。同理 pool-discovery 的「每 case 清 require.cache」也须写 `require.resolve(...)` 路径键（或 `Module._load`），避免误写裸模块名。

#### R3. JS oracle provider「方法级 stub」与 `ethers.Contract` 实际接口不匹配（必改/须写明适配层）

**位置**：§6.1 L960、§6.3 L962、§7.2 L1042/L1053、§7.4 L1072/L1074。

**事实**：`pool-discovery` 与 `watcher._factoryV2/_factoryV3/V3 pool` 全部通过 `new ethers.Contract(addr, ABI, provider)` 发起读；ethers 只会调用 provider 的 `call(tx)`（实测 tx 为 `{to, data}`，带 block 时为 `{blockTag:0|123, to, data}`），不会调用方法级 `getPair/getPool/getReserves/...`。现有 watcher 测试（含 V3-only）也是提供 `{getBlockNumber, call(tx)}` 并用 `ethers.Interface` 编解码。r2 写「provider 用方法级 stub（§6.6 EvmRpc 方法响应表）」；若 recorder 直接把方法级对象作为 `provider` 传给 JS，会立即失败（`provider.call is not a function`）。

**正确期望**：明确区分两侧——
- **Rust**：按 §6.6 方法级 `EvmRpc` trait（已定义 `BlockTag`，与实测 tx.blockTag 对应；`Latest` vs `Number(0)` 保持）。
- **JS oracle 录制**：harness 必须构造 ethers 兼容 provider：`{ getBlockNumber(), call(tx) }`；`call(tx)` 用各 ABI 的 `ethers.Interface` 解码 `tx.data` 的 selector+args、从方法级响应表（含 `tx.blockTag` 归一化为 `latest`/number）查响应，并用 `Interface.encodeFunctionResult` 返回十六进制；表项缺失/`$jsThrow` 时 reject 对应 Error（保留 error message/code）。fixture 仍存方法级表（便于 Rust 对拍），但需注明其为「经 ethers adapter 解码后」的中间表示；或将 harness adapter 明确列为 `m4-external-market-harness.cjs` 的必做组件。

#### R4. Decimal 硬约束中的两处事实/可行性错误（必改）

**位置**：§2.2.5 L176、§2.2.3 L211、§8.4 L1125/L1133。

1. **`pow(192)` 实例**：L176 写「`new D(2).pow(192)` 58 位精确」。实测默认 precision 20 时 `new D(2).pow(192)` = `6.2771017353866807638e+57`（20 位，**非** 58 位精确）；仅 `new D60(2).pow(192)`（swap-decoder 的 precision-60 实例）才是 58 位精确 `6277101735386680763835789423207666416102355444464034512896`。请把 L176 与 §8.4 L1133 的 `pow(192)` 明确标为 D60/swap-decoder 实例；同时把 `new D(sqrt48).pow(2)` 同样标 D60（D20 实测 `1.524157875323883675e+94`，D60 为 60 位）。
2. **小数次幂措辞**：§2.2.3 L211 仍写「decimals0−decimals1 为负时 decimal.js `pow(负数)` 支持小数次幂（如 6-18=-12 → 10^-12 精确）」。实际是**负整数指数**（精确），本模块 6 文件所有 `pow` 实参均为整数（192、2、整数 decimals/diff）；无需实现小数/分数指数 `pow`。请把「小数次幂」改为「负整数指数」并据此收窄方案 A/B 的 `pow` 范围（也避免实现者误做 sqrt/exp/ln）。
3. **方案 A 中间精度**：§8.4 L1125 写「必须实现 uint256 大整数辅助或复用自研 U256 作为尾数运算」。60 位有效数字尾数可存 U256（2^256≈1.16e77，78 位十进制），但 `times/pow(2)/div` 的中间乘积/被除数可达 ~120 位（~400 bit），U256 会溢出；方案 A 须明确支持 ≥2×precision 的中间量（如 decimal.js 风格十进制数字数组，或 U512/动态大整数/长除法实现），并说明 `toNumber` 可直接复用 `richer-core::jsnum` 的 decimal→f64 正确舍入（避免另写一套易错舍入）。方案 B 依赖闸门描述已合格。

#### R5. DIV-M4-002 通用 `_liveGraduatedInfo` 分支：FA `graduated=true` 在 DB 无 gradRow 时必须保持 true（安全契约歧义，必改）

**位置**：§2.7.3 L666–670（尤其 L668）。

**问题**：restore 路径 L662–664 明确写了「DB 成功但无 gradRow：若 `st && st.graduated` → JS 短路 `{graduated:true, quoteToken: st.quoteToken ?? null, dexPool:null}`」；但通用 `_liveGraduatedInfo`（卖单路由）L668 只写「FA `st.graduated` 但 `st.quoteToken==null` → 查 DB 补全（同上 merge；DB 失败时返回 `{graduated:true, quoteToken:null, dexPool:null}` 保持 JS 的 graduated=true/null 语义，PCS 仍单跳）」，**未写 DB 成功但无 gradRow（或 DB 返回空行）时 `graduated` 仍为 true**。JS 语义中 FA `st.graduated=true` 是 write-once 可信事实（`_liveGraduatedInfo` L5629 短路 true）；若 Rust 按「DB 补全」写成 `graduated=!!gradRow`，在 DB 尚无/漏 graduation 行但内存已 noteGraduation 的票上会返回 `graduated=false` → `_executeSellLive` 不走 PCS 而走平台内盘 trader（毕业票 TM2 必 revert），直接破坏卖单路由安全。

**正确期望**：L668 显式写公式：`graduated = true`（FA `st.graduated` 恒保留）；`dexPool = gradRow?.payload?.dexPool`（lower 或 null）；`quoteToken = normNonNative(gradRow.payload.quoteToken) || normNonNative(gradRow.payload.quote) || normNonNative(quoteRow?.payload?.quoteToken) || normNonNative(st.quoteToken)`；DB 查错仍返回 `{graduated:true, quoteToken:null, dexPool:null}`（JS 短路结果）；补测试 `em_wiring_general_live_graduated_info_fa_true_db_empty`（FA true/quote null + DB 空 → graduated=true，PCS 路由仍单跳）。

#### R6. EOQ-13 链地址漂移锁：trader `QUOTE_CANDIDATES` 含 WBNB（10）与 `SOURCES.V2_QUOTE_CANDIDATES`（9）不可直接逐项相等（必改）

**位置**：§7.4 L1070；§9 EOQ-13 L1159；§10.1 `chain_configs_trader_drift_lock` L1180。

**事实**：`PancakeSwapV2Trader.js` 的 `QUOTE_CANDIDATES` 首项为 `WBNB_LC`，共 10 项；`chain-configs.js` 的 `V2_QUOTE_CANDIDATES`（SOURCES 导出）共 9 项、不含 WBNB（WBNB 在 `CHAINS.bsc.v2Quotes` 置顶）。按 r2「抽取 router/factory/WBNB/QUOTE_CANDIDATES 与 SOURCES 逐项断言相等」会因长度/首项不符直接红。

**正确期望**：写明断言口径：`QUOTE_CANDIDATES[0].toLowerCase() === WBNB_LC` 且 `QUOTE_CANDIDATES.slice(1)` 与 `SOURCES.V2_QUOTE_CANDIDATES` 逐项相等（或两边小写集合相等且 SOURCES 不含 WBNB）；并说明 `PANCAKE_V3_*`/`UNIVERSAL_ROUTER` 常量（链配置注释出处为 PancakeSwapV3Trader/UniversalRouterTrader）是否纳入同一 drift 锁或另列（当前仅 V2 trader 源）。

### 7.4 r2 非阻断勘误（建议顺手改）

- E1 **§2.5.1 L430 env 边界新注不准确**：实测代码 `urls = explicitWs && opts.provider ? {wsUrl: explicitWs, httpUrl:null} : resolveAnkrUrls(this.chain)`。因此 `opts.provider` 单独提供**且未设 `config.wsUrl/endpoint`** 才需要 env；`opts.provider + config.wsUrl` 可跳过 `resolveAnkrUrls`。仅 `opts.wsClient` 无 provider 时（即使给了 `config.wsUrl+httpUrl`）仍会走 `resolveAnkrUrls`（`explicitWs && opts.provider` 为 false）。建议按四组合逐条写清。
- E2 **§2.2.5 L179 位数笔误**：`"1"+"0"*59+"1"` 共 61 位（toString 指数 `e+60` 正确），非「60 位」；建议改「61 位」或改样例 `0*58`。L171「new D20(D60_instance)（实测 `0.123…` 原样保留 29 位…）」把 D60 实例与字符串样例混写，建议分开标注。
- E3 **§7.4 L1072 `createProvider` 配置断言**：实测实例自有属性仅 `_timeoutMs`（`8000` 可断言）、`_getConnection().timeout`（8000）可断言；`batchMaxCount/staticNetwork` 无公开/自有可读字段。建议 fixture 断言 timeout + 构造不触发网络/chainId 调用（staticNetwork 行为），`batchMaxCount:1` 用源码锁或构造参数 spy，不要把 options 当可读对象。
- E4 **§2.5.3 L466 错误码措辞**：`getPair 异常不 catch（原样传播，无 .code → WATCH_FAILED）` 建议改为「ethers 错误码原样保留（如 `NETWORK_ERROR`）；仅无 code 才 `WATCH_FAILED`」与 L491/L922 统一。
- E5 **DIV-M4-001 时机措辞**：§2.7.1.1 L614 表 A「立即把当前所有持仓已毕业 token 加入 managed」——init 先于 `_initializeLiveTrader`/`_loadHoldingsLive`（§2.7.1 L595），此时持仓尚未恢复；应在表 A/§2.7.3 L652 明确「降级态下恢复持仓钩子仍必须执行（不被 `if (watcher)` 跳过），在恢复/毕业钩子处加入 managed」，L621 已有该要求，前置表述对齐即可。并说明失败重建成功后置 `enabled=true/watcher` 并解除 degraded。
- E6 **头部计数**：L5「16 非阻断」与 §12「17 条」不一致（r1 实际列 17 条）。
- E7 **§4/§7.2 竞态顺序措辞**：L525「onPrice 两次：先 `v2-sync` 后 `v2-swap`（具体先后取决于哪次 await 先恢复）」建议写成「默认解析序（#1 先）→ sync 后 swap；反向解析序 → swap 先 sync 后（fixture 两个 case）」，避免读者误以为恒为 sync 先。实测按 resolver 顺序解析与反向解析确会改变事件序。
- E8 **§7.2 pool-discovery 模块重载与 watcher 引用**：若重载 pool-discovery，watcher 持有的旧引用不会更新；harness 宜按 fixture 类别在独立子进程/全新 require 环境中运行或在重载后重新 require watcher；建议在 §7.2 明示。

### 7.5 放行判断

- **B1–B7 的技术主体闭合**：Decimal 硬约束/语义/方案 A-B 依赖闸门、DIV-M4-001 fail-closed 契约、DIV-M4-002 restore DB 补全与回退、B4 quoteAddress、EOQ 15 条状态、`$jsDecimal`/schema/deferred/时钟/零网络边界、§4.6 与错误码事实修正均已到位，无需重审公式主体或重新设计。
- 但 r2 仍有 **R1（DIV-M4-003 登记状态矛盾）、R2（fake WS 注入配方无效）、R3（JS provider 适配层缺失）、R4（pow192 实例/小数次幂/Option A 中间宽度）、R5（DIV-M4-002 FA true 保持歧义）、R6（trader 漂移 WBNB 列表不等）** 六项需修正（均属文档/契约/录制配方层面，不改 JS、不改主体算法）。
- 因此 r2 复验结论：**FAIL（轻量残留；修正 R1–R6 后可判 PASS，E1–E8 建议同批处理）**。

---

## 8. r3 复验（2026-12-24，commit `d0c06a2a`）

- 复验对象：`docs/rust-migration/specs/richer-collector/external-market.md`，commit `d0c06a2a`（只改该文件，`git show --stat` 161 行变更），1330 行；实测 sha256 = `04214cd5a3ec4723825b8655a1b77e675b8d056d05c984fb1eaca042cbd3b94b`（与协调消息一致）。
- 基线/环境：当前 HEAD `d0c06a2a`；`git diff 093732b3..HEAD --` 目标 JS 6 文件、引擎接线、`config/default.json`、两份 `_test_external_*` 仍 **0 字节差异**；`node test/_test_external_market_watcher.cjs` rc=0、`node test/_test_external_trailing_exit.cjs` rc=0（8/8）。
- 方法：逐项对照 r2 的 **R1–R6 / E1–E8** 与 r3 文本、§13 闭合表；复用前轮 Node 探针（decimal.js pow/tie/toString、`require.resolve('ws')`、ethers `provider.call` tx 形状、trader 常量、`divergence.json`）复核所引事实未变。只改本报告，不改 spec/代码，不 commit。

### 8.1 R1–R6 复验

| 项 | 复验结果 | 证据（r3 位置与实测） |
|---|---|---|
| **R1 DIV-M4-003 登记状态** | **闭合** | 头部 L8 改为「DIV-M4-003 已登记 accepted-lead（commit `c560e62e`，2026-12-24 EOQ-10）」；§9 总规则/EOQ-10 行 L1188/§9.1 L1199–1204/尾注/§10.2 checklist L1238/§12 B5 行/§7.2 L1086 全部改为已登记口径，并删除待登记措辞；全文 grep「待登记/未在 divergence/待 Lead/尚未登记」仅剩否定句（「无待登记」）。与 `divergence.json` L127–132 实际条目一致 |
| **R2 fake WS 注入配方** | **闭合** | §7.2 L1049–1059 明确裸 `require.cache['ws']` 无效（实测 `require.cache['ws']` 为 false/undefined，`require.resolve('ws')` 为 `.../node_modules/ws/index.js`），给出 resolved-path 替换 + `delete require.cache[require.resolve('.../ankr-ws-client.js')]` 重载 + case 结束恢复/再清，另给 `Module._load` 方案；FakeWebSocket 接口清单完整；pool-discovery 重载同样用 resolved 路径键 |
| **R3 JS oracle provider 适配层** | **闭合** | §6 第 1/3 条、§7.2 L1061–1069 新增适配器契约：JS 侧 `{getBlockNumber(), call(tx)}`，tx 形状 `{to,data}`/`{blockTag:0|123,to,data}`；按 `lc(tx.to)` 选 ABI → `ethers.Interface.parseTransaction` 解码 → block 归一化（undefined→latest、保留 0/123）→ 查方法级响应表 → `encodeFunctionResult` 返回 hex / `$jsThrow` reject / 缺项 reject 描述性错误 / 记录 calls[]；与实测 `provider.call` 形状一致；§7.4 pool-discovery/watcher 行同步 |
| **R4 Decimal 三处修正** | **闭合** | §2.2.5 L179：`new D20(2).pow(192)`=20 位 `6.2771017353866807638e+57`（非精确）vs `new D60(2).pow(192)` 58 位精确；`new D60(sqrt48).pow(2)` 60 位舍入；pow 仅整数（含负整数、无小数/分数次幂）；§2.2.3 L211 改「负整数指数」；§8.4 方案 A 明确 ≥2×precision（~120 位/~400 bit，数字数组/U512/动态大整数/长除法）+ `toNumber` 复用 `richer-core::jsnum`；§8.4/§10.1/§7.4 测试补 D20/D60 pow 区分；实测数值均与探针一致 |
| **R5 DIV-M4-002 FA true 保持** | **闭合** | §2.7.3 L675–680 显式：FA `st.graduated===true` 为 write-once 可信事实，任何 DB 结果不得降 false；`st.graduated && quoteToken==null` 分支恒 `graduated=true`，DB 无 gradRow/空行仍 true，DB 查错返回 `{graduated:true,quoteToken:null,dexPool:null}`，并明示严禁 `graduated = !!gradRow`；补测试 `em_wiring_general_live_graduated_info_fa_true_db_empty`（§2.7.3/§7.4/§10.1） |
| **R6 QUOTE_CANDIDATES 漂移锁** | **闭合** | §7.4 L1102、§9 EOQ-13 L1191、§10.1 L1212 明确 trader `QUOTE_CANDIDATES` 10 项首项 WBNB、`SOURCES.V2_QUOTE_CANDIDATES` 9 项不含 WBNB；断言 `QUOTE_CANDIDATES[0].toLowerCase()===WBNB_LC` 且 `QUOTE_CANDIDATES.slice(1)` 与 SOURCES 逐项/集合相等，不得直接对 10 项全表逐项比较；V3/UniversalRouter 常量注明仅锁 chain-configs 常量并标出处 |

### 8.2 E1–E8 复验

| 项 | 复验结果 | 证据 |
|---|---|---|
| **E1 env 边界** | **闭合** | §2.5.1 L433–441 给出 5 组合并与代码 `explicitWs && opts.provider ? ... : resolveAnkrUrls(...)` 逐项相符（both 跳过；provider+wsUrl 跳过；provider 无 wsUrl 需 env；仅 wsClient 即使 wsUrl+httpUrl 仍需 env；均无需 env）；§6 L969 同步 |
| **E2 位数/样例** | **闭合** | §2.2.5 L171 拆分字符串 29 位样例与跨实例 `D20(D60(...))`；L182/TOC 明写 `'1'+'0'*59+'1'` 为 **61 位**（`e+60`）；§7.4/§10.1 同步 52/61 位 |
| **E3 createProvider 断言** | **闭合** | §7.4 L1104 断言 `p._timeoutMs===8000`、`p._getConnection().timeout===8000`（与实测一致；实例自有键仅 `_timeoutMs`），构造不触发网络/chainId、`batchMaxCount:1` 用源码锁/构造参数 spy；§10.2 checklist 同步 |
| **E4 getPair 错误码措辞** | **闭合** | §2.5.3 L473 改为「ethers 错误码原样保留（如 NETWORK_ERROR）；仅无 code 才引擎告警归 WATCH_FAILED」，与 L500/§4.20 统一 |
| **E5 DIV-M4-001 时机** | **闭合** | §2.7.1.1 表 A 与 §2.7.3 L655/652 明确 init 早于 holdings 加载，降级态下恢复/毕业钩子不得被 `if (watcher)` 跳过、在恢复/毕业钩子加 managed、重建成功置 watcher/enabled=true 解除 degraded；§7.4/§10.1/§10.2 同步 |
| **E6 头部计数** | **闭合** | 头部 L7 改「非阻断 17 条」，与 §12 一致 |
| **E7 竞态顺序** | **闭合** | §2.5.3 L534、§4.14、§7.2 L1075–1077、§7.4 L1106、§9 EOQ-5 均改为两个 case：默认解析序 #1 先→`[v2-sync, v2-swap]`；反向解析序 #2 先→`[v2-swap, v2-sync]`；明示不得假设恒 sync 先 |
| **E8 模块重载** | **闭合** | §7.2 L1081 明示用 `require.resolve('.../pool-discovery.js')` 路径键删除重载，并指出 watcher 已捕获旧引用，需独立子进程/全新 require 或重载后重 require watcher，禁止同进程混跑 |

### 8.3 非阻断小注（不阻塞 PASS）

- §2.5.1 L433 标题写「env 边界四组合」但实际列 1–5 五条（§6 L969 亦写「四组合」）；§12 写「四/五组合」。内容准确，仅计数文案建议统一为「五组合」。
- §7.4 L1101 把 `new D60(2).pow(192)`/`new D60(sqrt48).pow(2)`/负整数指数等 Decimal 原语用例列入 `external-trailing-exit.json`；这些并非 `evaluateExternalTrailingExit` 的输出路径，recorder 需在 harness 增加 Decimal 原语 op（如 `decimal.eval`）或将其由 §10.1 `richer-core::decimal` Rust 单测承担；不影响核心 fixture 设计，建议在 §7.1/§7.2 补一句说明。
- §7.2 L1067 适配器响应含 `{$jsThrow:{name,message,code?}}`，但 §7.1 codec 现有 `$jsThrow` 仅 `{name,message}`；若 fixture 需 `NETWORK_ERROR` 等 code，需扩展 `$jsThrow`（可选 `code` 字段）或由 harness 侧在响应表外面携带 code 并重建 Error；建议在 §7.1 `$jsThrow` 处注明可选 `code` 或 harness 恢复方式。
- §7.2 R2 代码片段 `clientPath = require.resolve('../../src/collectors/external-market/ankr-ws-client.js')` 假设 harness 放在 `scripts/rust-parity/`；实际文件路径按落地位置调整即可，非错误。

### 8.4 r3 最终结论

**PASS**。

- r2 的 **R1–R6** 六项全部闭合：DIV-M4-003 登记状态与 `divergence.json`/协调消息一致；fake WS 注入改为 resolved-path/`Module._load` + 模块缓存重载；JS oracle provider 适配层（ethers `call(tx)` ↔ 方法级响应表）明确可执行；Decimal 硬约束修正 pow(192) 实例/负整数指数/方案 A 中间量宽度与 toNumber 复用；DIV-M4-002 通用路由分支明确 FA `graduated=true` 恒保留并补测试；EOQ-13 trader 漂移锁按 WBNB 切片口径。
- **E1–E8** 八项全部闭合，仅余 4 条纯文案/fixture 注记级小建议（§8.3），不影响实现契约与验收口径。
- 结合前轮已闭合的 B1–B7 与非阻断 17 条，M4 external-market spec（r3，sha256 `04214cd5…b94b`）可放行进入 M4 实现计划与 fixture 录制（前置流程门不变：`§8.4` 依赖先评审 + Lead 签字；`core-pure-modules.md` 措辞同步；ledger/test-matrix 归属由 PM 同步）。
