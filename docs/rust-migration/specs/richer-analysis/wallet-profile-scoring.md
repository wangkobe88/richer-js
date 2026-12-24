# M3：钱包画像与评分（`richer-analysis::wallet_*` / 离线画像 CLI）

> 状态：初稿（rm-js-archaeologist，2026-12-24）——补 `tpa-sell-gate.md` §3.2.7 / O-2 依赖缺口；待 QA 预审 / Lead 裁定 OPEN-QUESTION
> 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；本 spec 目标 JS 文件相对基线 `git diff` 为空（2026-12-24 本地核对）
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
> 目标 crate：`richer-analysis`（钱包画像/评分纯函数与 TPA 消费壳契约）+ `richer-cli`（`build-wallet-profiles` 离线构建编排）+ 可能的 `richer-core` 常量（`HIGH_FREQ_THRESHOLD`，见 §14 O-2）
> 对拍口径：`docs/rust-migration/README.md`、`specs/README.md`（非浮点逐位一致；浮点 abs/rel ≤ 1e-9；缺失 ≠ null；对象键序无关、数组顺序敏感）
>
> **权威范围与交叉引用**
> - **本文件完整展开（权威）**：`src/services/wallet-profile-builder.js`、`src/services/wallet-scorer.js`、`src/services/low-level-bad-action.js`、`src/services/tiny-level-bad-action.js`、`src/services/good-action.js`；`src/market-analysis/tpa-gate.js` 中**画像构建/缓存/打包/缓冲/消费映射**面（`_normalizeTokenProfile`、`_buildProfileFromTicks`、`_packProfile`、`_computeWalletProfile(sBatch)`、`_fetchWalletTicks(Batch)`、`setWalletTicksIndex`/`ingestWalletTick`/`trimWalletTicksBuffer`、`_computeHolderMetrics`、`_computeWalletScores`、`_buildHoldingFactors`）；`scripts/build-wallet-profiles.cjs` 的离线画像口径与三观察特性挂载；`scripts/wallet-profiles/lib/{data-fetcher,tick-data-cache}.js` 的 CLI 数据面接口摘要；`scripts/shared/wallet-category.js` 的 `HIGH_FREQ_THRESHOLD`。
> - **只引用不重复**：`richer-analysis/tpa-sell-gate.md`（TPA 判定核 `evaluateTpaGate`/`buildTpaGateRow`/`buildTpaFactorsSnapshot`、`TpaGateService.evaluate` 门段编排、`tpa-conviction.js` 的 `computeConviction`/`computeWalletHistoryQuality` 完整算法与 §3.2.7/O-2/O-3）；`richer-core/js-numeric.md`（`toFixed`/`Math.round`/`Math.log10`/字符串/NaN/±Infinity/-0 语义）；`richer-core/fa-shared-constants.md`（`AGGREGATOR_ROUTER_ADDRS` 等，与钱包口径无关）；`richer-core/core-pure-modules.md`（`Date`/时间相关通用约定若涉及）。
> - **外部依赖（只锁接口）**：`scripts/shared/wallet-category.js`（`HIGH_FREQ_THRESHOLD=200`，当前尚未落 `richer-core`）；`token_profiles` 表（只读分类元数据，OPB 不迁、离线 `build-token-profiles.cjs` 在 M3 CLI 范围）；`wallet_offline_profiles`/`gmgn_wallet_profiles` 表（不迁 DB，不做 DB migration，见 §7.6）。
> - **引擎执行归 M5**：`TpaGateService` 的 DB/tick 拉取适配器与引擎门层编排由 M5 提供 trait 注入；本 spec 只锁纯函数/包装器/缓存契约。

---

## 0. 通用契约（本文件所有模块共用）

1. **纯函数域零 DB/零网络/无隐式时钟**
   - `wallet-profile-builder.js`、`wallet-scorer.js` 纯函数面（`scoreProfile`/`scoreTokenFromHolders`/`aggregateTokenScore`/`applyLowFloatPenalty`/`classifyHolder*`/`zhuangSubtype`/`computeZhuangRetail`/`computeZhuangRetailRatio`）、`low-level-bad-action.js`、`tiny-level-bad-action.js`、`good-action.js`、`scripts/build-wallet-profiles.cjs` 中的 `bucketOf`/`walletKey`/`normalizeTokenProfileRow` 不读 `Date.now`、不查 DB、不发网络。
   - 例外（必须显式注入）：`wallet-scorer.js` 的 `setBadActionByHumanSet`（`Date.now()` 写 `_badActionLoadedAt`）与 `maybeRefreshBadActionByHumanSet(supabase, ttlMs)`（`Date.now()` TTL 判定）；`tpa-gate.js` 的 `TpaGateService` 壳（`evaluate` 的 `asOfMs` 缺省 `Date.now()`、`durationMs` 用 `Date.now()`、`preloadRecentWalletTicks`/`trimWalletTicksBuffer` 缺省 `Date.now()`、`loadBadActionByHumanSet`）；`build-wallet-profiles.cjs` 的 `computed_at`/`updated_at` 与 `--days` 窗用墙钟；`build-wallet-profiles.cjs` 的 `Date` 解析不是注入点（见 §0.3）。Rust 实现必须把 `Clock(now_ms)` 显式注入这些壳层。
2. **JS 数值语义**：统一 IEEE-754 `f64`；本模块大量使用：
   - `Number(x) || 0`（NaN/0/-0/null/undefined/'' → 0；非零串转数；负值保留；`Infinity` 保留）；
   - `Number(x.toFixed(d))`（`toFixed` 按二进制精确值半入，**不是** Rust `format!`/`round()`；见 `js-numeric.md` §3.6/§5.3）、`Math.round`（向 +∞ 取半，见 §3.9）、`Math.log10`（§3.12，浮点容差 1e-9，但 `toFixed(3)` 后的输出须逐位一致——若 `log10` 末位差异跨过 `toFixed` 边界会改变输出，必须用 `jsnum` 公开的 Math 适配与对拍）；
   - `Number(x.toFixed(2))` / `.toFixed(3)` / `.toFixed(4)` 去掉尾零（如 `Number((1.20).toFixed(2)) = 1.2`）；`NaN.toFixed(3)` 为 `"NaN"`，`Number("NaN")=NaN`；`(Infinity).toFixed(3)="Infinity"` → `Infinity`；
   - `Math.max(a,b)`/`Math.min(a,b)` 的 NaN 传播与 `-0` 语义按 JS；`x || 0` 对 `-0` 归 `+0`（`-0 || 0` 求值为 `0`）。
3. **时间解析（`new Date(x).getTime()` / `Date.parse`）**：本模块多处直接依赖 JS Date：
   - `buildProfileFromTicks`：`bt = new Date(t.block_time).getTime()`；`Date.parse(prof.firstTickTime)` 不在此函数（调用方 `_normalizeTokenProfile`/离线脚本归一为 ms 数字）。
     - 数字 ms（含负数/0）→ 原值；ISO 字符串（`2025-09-22T00:00:00.000Z`）→ ms；`null` → **0**（`1970-01-01T00:00:00Z`）；`undefined` / 非法字符串 / 纯数字字符串 `"1758500000001"` → **NaN**（不是 0，也不是 null；后续比较恒 false，且 `firstSeenMs` 可被 NaN 粘滞，见 §3.5）。
   - `_normalizeTokenProfile` / `normalizeTokenProfileRow`：`first_tick_time` 若为字符串走 `Date.parse`（非法 → NaN，而非 null；NaN 作为 `firstTickTime` 是 falsy，导致 bad_buy 整段跳过）；`classified_at`/`category_visible_at` 同款 `Date.parse`（非法 → NaN；`_alignClassifiedAsOf` 中 `NaN > asOfMs` 恒 false → **不会被过滤**，见 §6.4）。
   - Runtime 行（PostgREST `block_time` TIMESTAMPTZ）为 ISO 字符串；回测/单测行常用数字 ms —— 两者都必须支持。Rust 侧建议共享 `js_date::parse_to_ms(Value)` helper 并录 fixture 锁数字/ISO/null/undefined/非法串/纯数字串；完整 ECMAScript Date 文法是否需要按 V8 逐字复刻见 O-8。
4. **缺失 ≠ null ≠ undefined**：`profile` 输出字段在 `mergeOfflineProfile` 缺 offline 字段时可能是 `undefined`（JSON 序列化省略该键）；`??` / `||` / `== null` / `!= null` 差异逐处标注。fixture 必须区分：
   - 键缺失、显式 `null`、显式 `undefined`（`$jsUndefined`）；
   - `NaN` / `Infinity` / `-Infinity` / `-0`（`$jsNumber`）；
   - 抛错（`$jsThrow` 精确文案，若对拍异常路径）。
5. **JS 真值/强制转换**：`if (prof.firstTickTime)`（`0`/`NaN` 为假）、`Number(x) || 0`、`x ?? y`（仅 null/undefined）、`x || y`（含 `0/NaN/''`）、`+` 字符串拼接（`mergeOfflineProfile` 中字段若有字符串会拼接而非相加）、`Array.prototype.slice(0, undefined)` 等价 `slice(0)` 取全部（`aggregateTokenScore` `topN` 缺省时）。
6. **排序/顺序**：
   - `Map` 迭代保持插入序（`byToken` 按 tick 首次出现 token 的顺序；`ledger`/`tpMap` 同理）；Rust 用 `IndexMap` 或 `Vec+索引`。
   - JS `Array.prototype.sort` 自 ES2019 起稳定（V8/Node 23 稳定）；本模块排序键：`evs.sort((a,b)=>a.t-b.t)`、`holdSecs.sort((a,b)=>a-b)`、`topRows.sort((a,b)=>(b.floatPct||0)-(a.floatPct||0))`、holders 排序（TPA）、`allH.sort((a,b)=>b.net-a.net)`。相等键不得打乱原序；Rust 用 `sort_by`（稳定），禁用 `sort_unstable_by`。
   - `byToken` 内 `buys`/`sells` 分开存，`evs` 构造**先遍历 buys 再遍历 sells**，稳定排序后同时间戳的 buy 恒排在 sell 之前（影响 FIFO 0 秒配对与 AVG 聚合分段，见 §3.3/Q1）。
7. **异常方向**：纯函数对形状/类型错误按原文抛 `TypeError`/自定义 `Error`（不静默兜底）；Rust 调用点不得擅自加默认值改变行为；对 TPA 服务壳层，`evaluate` 外层 `try/catch` 转 `{status:'fail', reason}` = fail-open（见 `tpa-sell-gate.md` §3.2）。
8. **停用模块字段**：本模块不调用叙事/Jev/GMGN API；`gmgn*` 在本文件只出现于 `tpa-gate` 的 `gmgnFilter`（本内存配置，缺省关）+ `gmgn_wallet_profiles` 表边界（独立表，不被画像/评分模块读取）；`narrative*` 完全不读（§9）。

---

## 1. 范围与文件清单

### 1.1 JS 源文件与导出（行号=基线 `093732b3`）

| # | 文件（行数） | 本 spec 覆盖 | 导出 / 入口（行号） | 主要下游 |
|---|---|---|---|---|
| 1 | `src/services/wallet-profile-builder.js`（395） | 全量 | 常量 `DUST_BNB=0.0004`(L48)、`TINY_BNB=0.02`(L49)、`LARGE_BNB=0.2`(L50)、`MEDIUM_BNB=0.8`(L51)、`BAD_BUY_BNB=0.1`(L56)、`BAD_SELL_BNB=0.02`(L57)、`TIER2_SELL_LO_BNB=0.6`(L64)、`TIER2_SELL_HI_BNB=2.0`(L65)、`BAD_BUY_EARLY_MS=60000`(L66)、`BAD_ACTION_RECENT_MS=86400000`(L68)、`BAD_BUY_CATEGORIES`(L69)、`BAD_SELL_CATEGORIES`(L70)、`BAD_ACTION_NEUTRAL_CATEGORIES`(L74)、`GOOD_BUY_CATEGORIES`(L76)、`HOLD_PAIR_MIN_BNB=0.4`(L77，未导出)、`AVG_AGG_GAP_MS=5000`(L83)；`amountBucket`(L89-95)、`minIgnoreNull`(L98-105)、`buildProfileFromTicks`(L119-303)、`mergeOfflineProfile`(L318-377)；导出表 L379-395（15 项，不含内部阈值 `DUST/TINY/LARGE/MEDIUM/HOLD_PAIR_MIN_BNB`） | `tpa-gate.js`（L56 导入 builder）、`scripts/build-wallet-profiles.cjs`（L51）、`low-level-bad-action.js`（L32-34 导入常量）、`good-action.js`（L36-38）、测试 |
| 2 | `src/services/wallet-scorer.js`（982） | 全量 | `DEFAULT_PARAMS`(L35-177)、`_avgBnbScore`(L184-189)、`_volumeScore`(L196-201)、`_maliciousCeiling`(L213-233)、`_interpLinear`(L240-248)、`_tier2RatioFactor`(L255-258)、`_tier2CountFactor`(L265-268)、`_lowVolumeCeiling`(L277-294)、`applyLowFloatPenalty`(L316-327)、`ZR_*`(L341-345)、`_bucketTotal`(L346-350)、`_zhuangDims`(L355-365)、`_isSniperLike`(L380-385)、`classifyHolderDetail`(L387-413)、`classifyHolder`(L419-421)、`zhuangSubtype`(L426-429)、`computeZhuangRetail`(L444-493)、`computeZhuangRetailRatio`(L502-507)、`scoreV1`(L512-789)、`STRATEGIES`(L791)、`scoreProfile`(L799-808)、`aggregateTokenScore`(L828-860)、`scoreTokenFromHolders`(L871-905)、`_badActionByHumanSet`/TTL 状态(L911-914)、`setBadActionByHumanSet`(L915-918)、`maybeRefreshBadActionByHumanSet`(L927-942)、`loadBadActionByHumanSet`(L948-980)；导出 L982（15 项：`scoreProfile, scoreTokenFromHolders, aggregateTokenScore, applyLowFloatPenalty, classifyHolder, classifyHolderDetail, zhuangSubtype, computeZhuangRetail, computeZhuangRetailRatio, STRATEGIES, DEFAULT_PARAMS, setBadActionByHumanSet, loadBadActionByHumanSet, maybeRefreshBadActionByHumanSet, isSniperLikeProfile`，末项为 `_isSniperLike` 别名） | `tpa-gate.js`（L58-60 导入 `computeZhuangRetail/computeZhuangRetailRatio/scoreTokenFromHolders`）、web/分析脚本、测试 |
| 3 | `src/services/low-level-bad-action.js`（147） | 全量 | `DEFAULT_CONFIG={enabled:true,buyBnbThresholds:[0.6],sellBnbThresholds:[1]}`(L36-42)、`computeLowLevelBadAction`(L51-113)、`mergeLowLevelBadAction`(L122-141)；导出 L143-147 | `scripts/build-wallet-profiles.cjs`(L52、L318)、`tiny-level-bad-action.js`(L25)、`wallet-scorer.js` 读 profile 字段、web `trader_detail.js` 展示 |
| 4 | `src/services/tiny-level-bad-action.js`（48） | 全量 | `DEFAULT_CONFIG={enabled:true,buyBnbThresholds:[0.2],sellBnbThresholds:[0.2]}`(L28-34)、`computeTinyLevelBadAction`=委托 low-level(L37-39)、`mergeTinyLevelBadAction=mergeLowLevelBadAction`(L42)、导出 L44-48 | `scripts/build-wallet-profiles.cjs`(L54、L320)、`wallet-scorer.js` 读 profile 字段 |
| 5 | `src/services/good-action.js`（129） | 全量 | `DEFAULT_CONFIG={enabled:true,buyBnbThresholds:[2,4]}`(L40-43)、`computeGoodAction`(L52-97)、`mergeGoodAction`(L106-123)；导出 L125-129 | `scripts/build-wallet-profiles.cjs`(L53、L319)；**不进 scorer**（纯观察） |
| 6 | `src/market-analysis/tpa-gate.js`（1299） | **仅画像/评分相关接口**（TPA 判定核与完整 service 语义见 `tpa-sell-gate.md`） | require L43-60；`DEFAULT_CONFIG` 画像相关键 L290-303；构造 L373-419；`setWalletTicksIndex` L435-467；`initWalletTicksBuffer` L477-481；`ingestWalletTick` L491-504；`trimWalletTicksBuffer` L520-555；`preloadRecentWalletTicks` L569-624；`preloadTokenProfiles`/`prewarmTokenProfiles` L636-676；`evaluate` L689-806（消费顺序）；`_collectTopHolders` L816-825；`_isGmgnUser` L830-833；`_gmgnShareStats` L838-851；`_computeHolderMetrics` L858-881；`_computeWalletProfile` L889-904；`_fetchAndBuildProfile` L912-922；`_packProfile` L931-969；`_fetchWalletTicks` L983-1008；`_fetchWalletTicksBatch` L1020-1074；`_computeWalletProfilesBatch` L1084-1127；`_buildProfileFromTicks` L1137-1168；`_normalizeTokenProfile` L1178-1190；`_queryTokenProfileChunk` L1198-1211；`_fetchTokenProfiles` L1218-1234；`_computeFloatStats` L1237-1241；`_buildHoldingFactors` L1243-1253；`_computeWalletScores` L1261-1265；`destroy` L1272-1278 | 引擎/回测/web 通过 `TpaGateService` 使用 |
| 7 | `scripts/build-wallet-profiles.cjs`（362） | 全量画像口径（CLI 编排） | args L57-70；常量 L73-82；`bucketOf` L95-99；`walletKey` L106-108；`makeVisitor` L114-128；`fetchTokenProfiles` L136-154；`normalizeTokenProfileRow` L156-165；`upsertProfiles` L168-182；`writeCheckpoint` L185-197；`main` L200-354（阶段1 L220-238 / 阶段2 L240-282 / 阶段3 L284-290 / 阶段4 L292-333 / dry-run L340-345 / 阶段5 L347-353） | 182 日更 `scripts/daily-model-update/steps/step4-build-wallet-profiles.js`；`scripts/daily-model-update/lib/parse.js` L57-72 锚定输出协议行 |
| 8 | `scripts/wallet-profiles/lib/data-fetcher.js`（100） | 接口摘要 | `SELECT_COLS`(L28)、`queryWithRetry`(L39-52)、`fetchTicksPageAfter`(L60-73)、`fetchMaxTickId`(L80-91) | `build-wallet-profiles.cjs` |
| 9 | `scripts/wallet-profiles/lib/tick-data-cache.js` | 接口摘要 | `GlobalTickCache.forEachTick({fetchPage,dbMaxId,visit,onPageGap,columnsTag})`(L108+) MISS/FRESH/STALE 状态机 | `build-wallet-profiles.cjs` |
| 10 | `scripts/shared/wallet-category.js`（17） | 常量 | `HIGH_FREQ_THRESHOLD=200`(L15) | `tpa-gate.js` L43/L933（`_packProfile` 高频置空桶）；`wallet-profile-builder.js` 注释；`sniper-detector.js` 语义相近但阈值不同（100/300） |

### 1.2 矩阵 / 台账 / 测试映射

- `pointtype-arm-matrix.json`：**无直接条目**（本模块无 pointType/门臂/FA 因子键；FA 侧持有点位类型策略不依赖这些纯函数；TPA 门 `tpa_position` 归 `tpa-sell-gate.md`）。
- `test-matrix.json`：
  - `test/_test_wallet_profile_builder.cjs`（name `wallet_profile_builder`，status `pending-triage`，suggestedCrate `richer-analysis`，L4306-4314）——基线 **103 passed / 0 failed**；
  - `test/_test_wallet_scorer.cjs`（name `wallet_scorer`，status `pending-triage`，suggestedCrate `richer-analysis`，L4315-4323）——基线 **214 passed / 0 failed**；
  - `test/_test_tpa_gate.cjs`——基线 **29 passed / 0 failed**（TPA 自身归 `tpa-sell-gate.md`；其 C/D 段端到端依赖本模块纯函数）。
- `ledger.json`：`analysis.snapshots-tpa` 列出 `tpa-gate.js`/`tpa-conviction.js` 等，但 **`wallet-profile-builder.js`/`wallet-scorer.js`/`low-level-bad-action.js`/`tiny-level-bad-action.js`/`good-action.js` 均无独立 ledger 条目**——即 O-2（`tpa-sell-gate.md` L601/L1402），需 Lead 落 `analysis.wallet-profile-scoring`（建议）并同步 `test-matrix` 归属。
- 未收录于 `test-matrix` 的相关测试：无独立 `_test_low_level_bad_action.cjs` / `_test_good_action.cjs` / `_test_tiny_level_bad_action.cjs`（仅被 `_test_wallet_scorer.cjs` 第 9 段覆盖）。离线脚本 `build-wallet-profiles.cjs` 无单测（产出协议由 `_test_daily_parse_summary.cjs` 锁）。
- 本地基线实测（2026-12-24）：`node test/_test_wallet_profile_builder.cjs` → `103 passed, 0 failed`；`node test/_test_wallet_scorer.cjs` → `214 passed, 0 failed`；`node test/_test_tpa_gate.cjs` → `29 通过, 0 失败`。**三者均无基线红**。

---

## 2. 输入 / 输出契约总览

### 2.1 Tick 行形状

`buildProfileFromTicks` / `computeLowLevelBadAction` / `computeGoodAction` 消费行字段（按各模块读取面）：

| 字段 | 类型 | 读取方 | 语义/缺失行为 |
|---|---|---|---|
| `token_address` | string | 全部 | `if (!tok) continue;`（空串/null/undefined 整行跳过，不计任何统计） |
| `bnb_amount` | number\|string\|null | 全部 | `Number(t.bnb_amount) || 0`；`NaN`/null/undefined/'' → 0；负值保留；`Infinity` 保留 |
| `price_usd` | number\|string\|null | builder | `Number(t.price_usd) || 0`；写入 `e.maxPrice`（**产出中未使用**，仅内部）；`sells[].price` Tier2 不读 |
| `trade_type` | string | 全部 | 精确 `'buy'`/`'sell'`；其它值：builder 计入 `tickCount`/`totalBnb`/`largeTradeCount`/`effectiveTradeCount`/桶 maxBnb，但不进 buy/sell 计数/持仓配对/agg（agg 只遍历 buys+sells）；low-level/good 不建 buys/sells |
| `block_time` | number ms\|ISO string\|null | 全部 | `new Date(t.block_time).getTime()`；null→0；undefined/非法串→NaN（详见 §0.3 与 §3.5/Q5） |
| `block_number` | number\|string\|null | builder（仅 Tier2） | 存入 `sells[].block`；Tier2 用 `Set<number>.has(s.block)` 严格同类型匹配（`'555'` ≠ `555`） |

注：builder 不读 `tx_hash`/`log_index`/`price_bnb`/`sender_address`/`trader_address`（钱包归属在调用方完成：离线 `walletKey = sender_address || trader_address`；TPA 缓存/索引同口径）；`block_time` 是唯一时间字段（回放 tick 的 `timestamp` 不读；TPA 回测须先 `ensureTicksBlockTime`，见 `tpa-sell-gate.md` §3.2 与 T266 事故）。

### 2.2 `tokenProfiles` 入参形状

- 必须是 `Map<token_address, {category, flashCrashPeriod, firstTickTime, violentCrashBlocks, ...}>`；**非 `Map`（包括 plain object）→ `new Map()`（空表，bad_action 全 0）**（builder L125；low-level/good 反而接受 plain object：`tpMap instanceof Map ? tpMap : new Map(Object.entries(tpMap||{}))`——口径不一致，逐字保留）。
- 字段语义：
  - `category`: string|null；恶意类集合 `BAD_BUY_CATEGORIES=['wash','pump_dump','low_quality','low_activity']`、`BAD_SELL_CATEGORIES=['wash']`、中性类 `BAD_ACTION_NEUTRAL_CATEGORIES=['high_mcap_wash']`（整 token 分子分母都不计）、good 类 `GOOD_BUY_CATEGORIES=['high_mcap','quality']`。
  - `firstTickTime`: number ms（`0` 为 falsy → bad_buy 跳过；ISO 字符串直接比较会得 NaN → age 恒不成立 → 跳过；`NaN` falsy → 跳过）。TPA/离线在 `_normalizeTokenProfile` 已把 ISO 转 ms。
  - `flashCrashPeriod`: `{peakTime:number, floorTime:number}`|null；缺失/null → bad_sell 与 Tier2 **整段不判**；对象存在但缺键 → 对应比较恒 false（Tier2 仍可能计数，因为它不读 peak/floor）。
  - `violentCrashBlocks`: number[]|null；仅 `isSellCat && prof.violentCrashBlocks && .length` 时用 `new Set(...)`；空缺 → Tier2 不判。
- 离线脚本归一函数 `normalizeTokenProfileRow(r)`（`build-wallet-profiles.cjs` L156-165）与 TPA `_normalizeTokenProfile(r)`（`tpa-gate.js` L1178-1190）逐字段见 §6.2/§7.3。

### 2.3 `buildProfileFromTicks` 输出 29 字段（键序=源码 L267-302）

| # | 键 | 类型 | 公式 / 缺失 |
|---:|---|---|---|
| 1 | `rawTotal` | number | `= buckets.total \|\| 0 = byToken.size` |
| 2 | `tokenCount` | number | 同 `rawTotal` |
| 3 | `tickCount` | number | 通过 `if (!tok) continue` 的行数（含非 buy/sell） |
| 4 | `totalBnb` | number | `Σ Number(bnb_amount)\|\|0`（顺序累加，浮点非结合） |
| 5 | `aggregatedTradeCount` | number | 每 token 内连续同向且间隔 `<5000ms` 合并后的意图数（§3.3） |
| 6 | `avgBnb` | number | `aggregatedTradeCount>0 ? totalBnb/aggregatedTradeCount : 0` |
| 7 | `buyCount` | number | `trade_type==='buy'` 行数 |
| 8 | `sellCount` | number | `trade_type==='sell'` 行数 |
| 9 | `largeTradeCount` | number | `bnb >= opts.largeTradeBnb`（缺省 1.0；不限 side/type） |
| 10 | `effectiveTradeCount` | number | `bnb >= opts.effectiveTradeBnb`（缺省 0.4；不限 side/type） |
| 11 | `effectiveTokenCount` | number | token 数：`e.maxBnb >= opts.effectiveTradeBnb` |
| 12 | `buckets` | object | `{total,dust,tiny,small,medium,big}`：按 per-token `maxBnb` 归档（§3.2） |
| 13 | `dustRatio` | number | `total>0 ? dust/total : 0` |
| 14 | `lowRatio` | number | `total>0 ? (dust+tiny+small)/total : 0` |
| 15 | `lowTinyRatio` | number | `total>0 ? (dust+tiny)/total : 0` |
| 16 | `avgHoldSeconds` | number | 已配对 hold 均值 `Math.round(sum/len)`；无配对=0 |
| 17 | `medianHoldSeconds` | number\|null | `holdSecs[Math.floor(len/2)]`（**上中位**）；无配对=null；含 0 合法 |
| 18 | `firstSeenMs` | number\|null | 最小 `bt`；空=null；NaN 可粘滞（§3.5） |
| 19 | `badAction` | boolean | 24h 布尔（需 `opts.asOfMs != null`；离线 null → 恒 false） |
| 20 | `badCount14d` | number | `badBuyCount+badSellCount`（字段名兼容；语义=本批 ticks 内 bad 计数） |
| 21 | `badBuyCount` | number | §3.3 bad_buy 分子（cat∈BAD_BUY_CATEGORIES） |
| 22 | `badSellCount` | number | §3.3 bad_sell 分子（cat∈BAD_SELL_CATEGORIES） |
| 23 | `earlyLargeBuyCount` | number | bad_buy 分母（age∈[0,60000ms) ∧ bnb≥0.1，不分 cat，剔中性类） |
| 24 | `crashLargeSellCount` | number | bad_sell 分母（bt∈[peak,floor] ∧ bnb≥0.02，不分 cat，剔中性类） |
| 25 | `badBuyRatio` | number | `earlyLargeBuyCount>0 ? badBuyCount/earlyLargeBuyCount : 0` |
| 26 | `badSellRatio` | number | `crashLargeSellCount>0 ? badSellCount/crashLargeSellCount : 0` |
| 27 | `badRatio` | number | 旧参考口径 `largeTradeCount>0 ? badCount14d/largeTradeCount : 0` |
| 28 | `tier2CrashBlockSellCount` | number | §3.3 Tier2（wash ∧ block∈violentCrashBlocks ∧ bnb∈[0.6,2.0)，**不检查时间窗**） |
| 29 | `tier2Ratio` | number\|null | `effectiveTradeCount>0 ? tier2CrashBlockSellCount/effectiveTradeCount : null`（无分母=null 非 0） |

`mergeOfflineProfile` 输出同为 29 键（顺序不同：`effectiveTokenCount` 在第 3 位；字段语义见 §3.4），缺 offline 字段时可能为 `undefined`（JSON 省略）。

### 2.4 `wallet-scorer` 输出结构

- `scoreProfile` 顶层键序（L760-788）：`score, breakdown, approx, fallback, version, strategy`。
- 正常分支 `breakdown` 键序：`volume, avg, bad, totalBeforeCap, hold, lowVolumeCap, tier2Penalty, badActionByHumanCap, maliciousCap, lowLevelCap, tinyLevelCap, lltlExtCap`（12 键）。
- fallback 分支 `breakdown` 键序：`volume, avg, bad, hold, totalBeforeCap`（5 键；`bad={raw:null,score:1,exempt:true,fallback:true}`，`hold={raw:null,score:0,exempt:true,fallback:true}`，`approx:true` 硬编码）。
- 逐键结构见 §5.10。
- `aggregateTokenScore` 返回 7 键（`totalScore, totalScoreAll, totalScoreTopN, penalized, penaltyReason, lowFloat, topN`）；`scoreTokenFromHolders` 返回 = 上述 7 键 + `scorerVersion:'v1', strategy, topNMode, holderCount, scoredHolderCount, sampleApproxCount, fallbackCount`（**14 键**）。
- `computeZhuangRetail` **19 键**（§5.13）；`classifyHolderDetail` **5 键**（`bucket, dims, subtype, rawTotal, tokenCount`，§5.12）；`applyLowFloatPenalty` 基态 4 键（`totalScore, penalized, penaltyReason, lowFloat`，透传 prev 时字段完整性取决于 prev）。

### 2.5 错误 / 回退 / 缺省速查

| 函数 | 输入缺省/异常 | 方向/输出 |
|---|---|---|
| `buildProfileFromTicks(ticks, tokenProfiles, opts={})` | `ticks` 不可迭代 → TypeError（`ticks is not iterable`）；行 `null` → TypeError `Cannot read properties of null (reading 'token_address')`; `opts=null` → TypeError 读 `largeTradeBnb`；`tokenProfiles` 非 Map → 空 Map | 无数据 `[]` → 全 0/空对象，`medianHoldSeconds:null, firstSeenMs:null, tier2Ratio:null` |
| `mergeOfflineProfile(offline, inc)` | 旧 offline `tickCount>0 ∧ aggregatedTradeCount==null` → **throw** `stale offline profile: missing aggregatedTradeCount (rerun build-wallet-profiles)`；offline 冻结对象 → strict 模式 TypeError（写 `tier2CrashBlockSellCount`） | 缺 offline/inc → `{}` 兜底；输出字段可能 undefined |
| `amountBucket(x)` | 任意值 | `<` 链；`NaN` → `'big'`（所有 `<` 为 false）；`-Infinity` → `'dust'`；`Infinity` → `'big'` |
| `minIgnoreNull(...vals)` | 全 null/undefined → null | 忽略 `== null`；字符串按 JS `<`（字典序比较）；首非空 NaN → 粘滞 NaN |
| `computeLowLevelBadAction(ticks,tpMap,cfg)` | `!cfg \|\| cfg.enabled===false` → null；阈值非数组 → `[]` | 空阈值 → `{buy:{},sell:{}}` |
| `computeGoodAction(ticks,tpMap,cfg)` | 同上 → null | 无阈值 → `{buy:{}}` |
| `scoreProfile(profile, opts={})` | `STRATEGIES[strategy]` 不存在 → throw `[WalletScorer] unknown strategy: ${strategy}`；`profile=null` → TypeError；`opts=null` → TypeError；`params` 浅合并 | 未知参数忽略；缺 `params` 用 DEFAULT |
| `scoreV1` fallback | `profile.scoreFallback` truthy → 固定分（`p.fallbackScore`） | `approx:true, fallback:true`（不看 `sampleApprox`） |
| `aggregateTokenScore` | `walletScore=null` → TypeError 读 `topN`；`scoredHolders=undefined` → TypeError（not iterable）；`holdingFactors=null` → `?.` 得 undefined → lowFloat 不命中 | 空数组 → 全 0、`lowFloat:{walletHoldingPct:null,hit:false}` |
| `scoreTokenFromHolders` | `walletScore=null` → TypeError `Cannot read properties of null (reading 'strategy')`（O-3）；`walletProfiles=undefined` → TypeError | 空数组 → `holderCount:0` 等 |
| `classifyHolder(null)` | TypeError `Cannot read properties of null (reading 'tokenCount')` | — |
| `computeZhuangRetail(null)` | 空数组（`scoredHolders||[]`） | 全 0、balance 1、scores null |
| `computeZhuangRetailRatio` | `zr` null/`holderCount<=0` → null；retail=0 且 holderCount>0 → **Infinity**（NaN 也走 Infinity 分支，见 §5.12） | — |
| `applyLowFloatPenalty(prev,ctx)` | `prev=null` → TypeError；`ctx=null` → hit false；`prev.totalScore==null` → 透传 + lowFloat | `hit` 严格 `< 12`（缺省），NaN 不命中，负数/字符串数字命中 |
| `loadBadActionByHumanSet(supabase)` | `!supabase` → 置 null 返回 null；查询 4 次失败后 throw；成功返回 Set | 无数据 → 空 Set（`loaded=true`） |
| `TpaGateService._packProfile` / `_buildProfileFromTicks` | 见 §6；`_computeWalletScores` 当 `_walletScore=null` → 抛错被 `evaluate` catch → `status:'fail'` fail-open（O-3） | — |

---

## 3. `wallet-profile-builder.js` 算法逐分支

### 3.1 常量精确值（Node require 实测，L47-83）

```json
{
  "DUST_BNB": 0.0004, "TINY_BNB": 0.02, "LARGE_BNB": 0.2, "MEDIUM_BNB": 0.8,
  "BAD_BUY_BNB": 0.1, "BAD_SELL_BNB": 0.02,
  "TIER2_SELL_LO_BNB": 0.6, "TIER2_SELL_HI_BNB": 2.0,
  "BAD_BUY_EARLY_MS": 60000, "HOLD_PAIR_MIN_BNB": 0.4,
  "BAD_ACTION_RECENT_MS": 86400000,
  "BAD_BUY_CATEGORIES": ["wash", "pump_dump", "low_quality", "low_activity"],
  "BAD_SELL_CATEGORIES": ["wash"],
  "BAD_ACTION_NEUTRAL_CATEGORIES": ["high_mcap_wash"],
  "GOOD_BUY_CATEGORIES": ["high_mcap", "quality"],
  "AVG_AGG_GAP_MS": 5000
}
```

- 导出：`BAD_BUY_BNB, BAD_SELL_BNB, TIER2_SELL_LO_BNB, TIER2_SELL_HI_BNB, BAD_BUY_EARLY_MS, BAD_ACTION_RECENT_MS, BAD_BUY_CATEGORIES, BAD_SELL_CATEGORIES, BAD_ACTION_NEUTRAL_CATEGORIES, GOOD_BUY_CATEGORIES, AVG_AGG_GAP_MS` + 4 个函数（L379-395）。**`DUST_BNB`/`TINY_BNB`/`LARGE_BNB`/`MEDIUM_BNB`/`HOLD_PAIR_MIN_BNB` 不导出**。
- 数组**未冻结**（Node 实测 `Object.isFrozen(BAD_BUY_CATEGORIES)===false`）；常量作 `const` 由模块内引用，生产不修改。
- T266 口径：`BAD_BUY_BNB` 1.0→0.1、`BAD_SELL_BNB` 2.0→0.02、`BAD_BUY_EARLY_MS` 3000→60000；`TIER2_SELL_HI_BNB` 从复用 `BAD_SELL_BNB` 改为独立常量 2.0；`HOLD_PAIR_MIN_BNB` 0.4 与桶边界 0.2 解耦。

### 3.2 `amountBucket(maxBnb)`（L89-95）与 `minIgnoreNull(...vals)`（L98-105）

- `amountBucket`:
  ```
  maxBnb < 0.0004 → 'dust'
  maxBnb < 0.02   → 'tiny'
  maxBnb < 0.2    → 'small'
  maxBnb < 0.8    → 'medium'
  else            → 'big'
  ```
  边界：`0.0004→tiny`、`0.02→small`、`0.2→medium`、`0.8→big`；`0.0003→dust`、`0.019→tiny`、`0.199→small`、`0.799→medium`（单测 A1）。`NaN→'big'`、`Infinity→'big'`、`-Infinity→'dust'`、`-0→'dust'`。
- `minIgnoreNull(...vals)`：`m=null`；对每个 `v`：`if (v == null) continue; if (m === null || v < m) m = v;`；返回 `m`。注意：`m` 一旦被设为 NaN 后，后续 `v < NaN` 恒 false → 粘滞 NaN；若 `m` 先为数字，后遇 NaN `NaN < m` false → 忽略 NaN；字符串与数字比较走 JS 数值强转，两个字符串走字典序（实测 `minIgnoreNull('10','9')==='10'`）。

### 3.3 `buildProfileFromTicks(ticks, tokenProfiles, opts = {})`（L119-303）

#### 3.3.1 参数解包（L120-128）

- `largeTradeBnb = opts.largeTradeBnb != null ? opts.largeTradeBnb : 1.0`（`0` 可用）
- `effectiveTradeBnb = opts.effectiveTradeBnb != null ? opts.effectiveTradeBnb : 0.4`（`0` 可用）
- `tpMap = tokenProfiles instanceof Map ? tokenProfiles : new Map()`
- `asOfMs = opts.asOfMs != null ? opts.asOfMs : null`（`0` 算非 null，会产生 `recentSince=-recentMs`）
- `recentMs = opts.recentMs != null ? opts.recentMs : 86400000`（`0` 可用）
- `recentSince = asOfMs != null ? asOfMs - recentMs : null`

#### 3.3.2 第一遍遍历（L132-157）：钱包级累加 + per-token 聚合

初始化：`byToken = new Map()`；`totalBnb=0, tickCount=0, buyCount=0, sellCount=0, largeTradeCount=0, effectiveTradeCount=0, firstSeenMs=null`。

对 `ticks` 每行 `t`（原序）：
1. `tok = t.token_address; if (!tok) continue;`（跳过的行不计任何字段）
2. `bnb = Number(t.bnb_amount) || 0`；`price = Number(t.price_usd) || 0`；`bt = new Date(t.block_time).getTime()`
3. 钱包级：
   - `totalBnb += bnb; tickCount++;`
   - `if (t.trade_type==='buy') buyCount++; else if (t.trade_type==='sell') sellCount++;`
   - `if (bnb >= LARGE_TRADE_BNB) largeTradeCount++;`
   - `if (bnb >= EFFECTIVE_TRADE_BNB) effectiveTradeCount++;`（**含非 buy/sell 行**）
   - `if (firstSeenMs === null || bt < firstSeenMs) firstSeenMs = bt;`（首行 `bt=NaN` → `firstSeenMs=NaN` 粘滞；首行 `block_time=null` → `bt=0`，后续正时间不更小）
4. per-token `e = byToken.get(tok)`；无则 `{maxBnb:0, maxPrice:0, firstBt:bt, lastBt:bt, buys:[], sells:[]}` 并 `set`：
   - `if (bnb > e.maxBnb) e.maxBnb = bnb;`
   - `if (price > e.maxPrice) e.maxPrice = price;`（`maxPrice` 不进入任何输出字段）
   - `if (bt < e.firstBt) e.firstBt = bt;` / `if (bt > e.lastBt) e.lastBt = bt;`（首行 NaN 粘滞）
   - `if (trade_type==='buy') e.buys.push({bt, bnb}); else if ('sell') e.sells.push({bt, bnb, price, block:t.block_number});`

注意：`e.firstBt/lastBt` 与 `firstSeenMs` 在 `hold`/`agg` 段都**不**被读取（hold 直接用 buys/sells 的事件 bt；`firstSeenMs` 原样输出）。`maxBnb` 初值 0：全负/NaN bnb 的 token 保持 0 → `amountBucket(0)='dust'`。

#### 3.3.3 金额桶（L160-161）

`buckets = {total: byToken.size, dust:0, tiny:0, small:0, medium:0, big:0}`；按 `byToken` 插入序遍历每个 `e`，`buckets[amountBucket(e.maxBnb)]++`（**per-token maxBnb 归档，非逐笔**）。

#### 3.3.4 持仓时间 FIFO（L167-183）

对每个 token 的 `e`：
- `evs=[]`；遍历 `e.buys`：若 `b.bnb >= HOLD_PAIR_MIN_BNB(0.4)` push `{t:b.bt, buy:true}`；遍历 `e.sells`：若 `s.bnb >= 0.4` push `{t:s.bt, buy:false}`。（**先 buys 后 sells**）
- `if (!evs.length) continue;`；`evs.sort((a,b)=>a.t-b.t)`（稳定）。
- FIFO：`buyQ=[]; head=0;` 遍历 `ev`：`if (ev.buy) buyQ.push(ev.t); else if (head < buyQ.length) { holdSecs.push(Math.max(0, Math.round((ev.t - buyQ[head]) / 1000))); head++; }`。
  - 先卖后买（无可用 buy）→ 跳过，不产生负值；未平仓 buy 不配对；同一 sell 只消耗一个最早 buy（FIFO）。
  - 同时间戳的 buy/sell：稳定排序下 buy 在前（因先 push buys）→ 配对 hold=0。
  - `Math.round((ev.t - buyQ[head]) / 1000)` 后 `Math.max(0, ...)`；NaN 时间 → `Math.round(NaN)=NaN`，`Math.max(0,NaN)=NaN` → `holdSecs` 含 NaN。
- 全部 token 完成后：`holdSecs.sort((a,b)=>a-b)`（稳定）；`avgHoldSeconds = holdSecs.length ? Math.round(holdSecs.reduce((a,x)=>a+x,0) / holdSecs.length) : 0`；`medianHoldSeconds = holdSecs.length ? holdSecs[Math.floor(holdSecs.length / 2)] : null`（偶数取上中位；实测 `[10,30] → median=30, avg=20`）。
- 空/全 NaN：空 → avg 0、median null；含 NaN → avg NaN、median 视位置可能 NaN（实测全非法时间 → avg/median 均 NaN）。

#### 3.3.5 交易意图聚合 `aggregatedTradeCount`（L188-200）

对每个 token：`evs=[]`；遍历 `e.buys` push `{t:b.bt, buy:true}`、`e.sells` push `{t:s.bt, buy:false}`（**无 bnb 阈值**，买/卖顺序同上先 buys 后 sells）；`evs.sort((a,b)=>a.t-b.t)`（稳定）；线性扫描：
```
prevT = null, prevBuy = null
for ev of evs:
  if (prevT == null || !(prevBuy === ev.buy && ev.t - prevT < 5000)) aggregatedTradeCount++
  prevT = ev.t; prevBuy = ev.buy;
```
- 首事件必计 1；连续同向且相邻事件时间差 **严格 `< 5000ms`** 合并；`=5000ms` 新意图；方向切换新意图；跨 token 独立（不合并）。
- 因稳定排序且 buys 先于 sells：同时间戳的 buy 与 sell 不会合并（方向不同）；同时间戳连续 buy 合并（gap 0）；同时间戳 sell 出现在同时间 buy 之后，则该 sell 新意图，其后若还有同时 sell（因为 sells 都在 buys 后且同 t，稳定）可合并。
- 实测：buy0/buy4999/buy9999/buy14999/sell14999/buy14999（6 tick）→ `agg=4`。推导：evs 构造后为 `[b0,b4999,b9999,b14999,b14999,s14999]`（先 buys 后 sells，稳定排序保持同刻 buy 在 sell 前）；扫描：b0 新 1 → b4999 合并 → b9999 新 2 → b14999 新 3 → 第二个 b14999 合并入 3 → s14999 方向切换新 4。**fixture 必须按 buys 先于 sells 的稳定顺序录期望**。
- NaN 时间：`ev.t - prevT` NaN `< 5000` false → 每个 NaN 事件新意图；排序器对 NaN 返回 NaN 视为相等保原序。

#### 3.3.6 bad_action（L203-258）

状态：`badAction24h=false; badCount14d=0; badBuyCount=0; badSellCount=0; earlyLargeBuyCount=0; crashLargeSellCount=0; tier2CrashBlockSellCount=0`。

按 `byToken` 插入序 `for (const [tok,e] of byToken)`：
1. `prof = tpMap.get(tok); if (!prof) continue;`
2. `if (BAD_ACTION_NEUTRAL_CATEGORIES.includes(prof.category)) continue;`（`high_mcap_wash` 整 token 分子分母都不计，含 Tier2）
3. **bad_buy**（`if (prof.firstTickTime)` 真值）：
   ```
   isBuyCat = BAD_BUY_CATEGORIES.includes(prof.category)
   for b of e.buys:
     age = b.bt - prof.firstTickTime
     if (age >= 0 && age < BAD_BUY_EARLY_MS(60000)):
       if (b.bnb >= BAD_BUY_BNB(0.1)):
         earlyLargeBuyCount++
         if (isBuyCat):
           badBuyCount++; badCount14d++;
           if (recentSince !== null && b.bt >= recentSince) badAction24h = true
   ```
   - 下界闭 `age>=0`（排除 firstTickTime 滞后负 age 误判）；上界开 `age<60000`；金额闭 `>=0.1`；
   - `badAction24h` 窗口闭下界 `bt >= recentSince`；`asOfMs=0` 时 `recentSince=-recentMs` 非 null（可命中）；`recentMs=0` 时仅 `bt >= asOfMs` 命中。
4. **bad_sell**（`if (prof.flashCrashPeriod)` 真值）：
   ```
   isSellCat = BAD_SELL_CATEGORIES.includes(prof.category)
   {peakTime, floorTime} = prof.flashCrashPeriod
   for s of e.sells:
     if (s.bt >= peakTime && s.bt <= floorTime):
       if (s.bnb >= BAD_SELL_BNB(0.02)):
         crashLargeSellCount++
         if (isSellCat):
           badSellCount++; badCount14d++;
           if (recentSince !== null && s.bt >= recentSince) badAction24h = true
   ```
   - 时间闭区间 `[peakTime, floorTime]`；金额闭 `>=0.02`（=TINY 上界；tiny 档尘埃卖不计）；
   - 分母不限 cat（非 wash/good 类也进 crashLargeSellCount）；分母剔中性类。
5. **Tier2**（仍在 `if (prof.flashCrashPeriod)` 内，L249-256）：
   ```
   if (isSellCat && prof.violentCrashBlocks && prof.violentCrashBlocks.length):
     vSet = new Set(prof.violentCrashBlocks)
     for s of e.sells:
       if (s.block != null && vSet.has(s.block) && s.bnb >= 0.6 && s.bnb < 2.0):
         tier2CrashBlockSellCount++
   ```
   - **不检查 s.bt 是否在 [peakTime,floorTime]**，仅要求 `flashCrashPeriod` 真值（对象存在即可，可为空对象）；块号类型严格（number Set vs number block；字符串 `'555'` 不命中）；区间 `[0.6, 2.0)`；`block=null/undefined` 跳过（`0` 合法 number，命中 `Set([0])`）；独立口径不进 badSell/crashLargeSell/badSellRatio。
   - 非 wash（isSellCat false）不判 Tier2；无 flashCrashPeriod 整段不判（Q2 实测）。

#### 3.3.7 派生与返回（L265-302）

- `effectiveTokenCount`：遍历 `byToken.values()`，`e.maxBnb >= EFFECTIVE_TRADE_BNB` 计数。
- `total = buckets.total || 0`。
- 各比率/avg 见 §2.3 表（全部逐字公式：`dustRatio/lowRatio/lowTinyRatio/badBuyRatio/badSellRatio/badRatio/tier2Ratio/avgBnb`）。
- 返回对象键序 = §2.3 表 1-29；无 `perToken`、无 `lowLevelBadAction`/`tinyLevelBadAction`/`goodAction`（三特性由离线脚本另行挂载，见 §4/§7）。

### 3.4 `mergeOfflineProfile(offline, inc)`（L318-377）

- `o = offline || {}; i = inc || {}`。
- **迁移哨兵（L325-327）**：`if ((o.tickCount || 0) > 0 && o.aggregatedTradeCount == null) throw new Error('stale offline profile: missing aggregatedTradeCount (rerun build-wallet-profiles)')`。`o.tickCount` 为 0/falsy 不触发；字符串 `'5' > 0` true 触发（若缺 aggregatedTradeCount）。
- **Tier2 缺失降级（L331）**：`if (o.tier2CrashBlockSellCount == null) o.tier2CrashBlockSellCount = 0;`——**会变更 offline 入参对象**（`{}` 会新增键；`Object.freeze` 对象在严格模式抛 `TypeError: Cannot add property tier2CrashBlockSellCount, object is not extensible`，Q2 实测）。哨兵仍 fail-loud。
- **标量累加（L332-344）**：13 键 `totalBnb, tickCount, aggregatedTradeCount, buyCount, sellCount, largeTradeCount, effectiveTradeCount, badCount14d, earlyLargeBuyCount, crashLargeSellCount, badBuyCount, badSellCount, tier2CrashBlockSellCount`，每键 `(o.X || 0) + (i.X || 0)`。`|| 0` 使 null/undefined/NaN/''/false → 0；`-0`→0；若任一为字符串（truthy）则 `+` 做字符串拼接（实测 offline.totalBnb='2', inc.totalBnb='3' → `totalBnb:"23"`，`avgBnb=11.5`）。
- **返回（L346-376）**：
  - `rawTotal = o.tokenCount`；`tokenCount = o.tokenCount`；`effectiveTokenCount = o.effectiveTokenCount`（可 undefined → JSON 省略）
  - 累加标量直接输出
  - `avgBnb = aggregatedTradeCount > 0 ? totalBnb / aggregatedTradeCount : 0`
  - `buckets = o.buckets`、`dustRatio = o.dustRatio`、`lowRatio = o.lowRatio`、`lowTinyRatio = o.lowTinyRatio`、`avgHoldSeconds = o.avgHoldSeconds`、`medianHoldSeconds = o.medianHoldSeconds`（**全部取 offline 全历史值，不合并 inc**）
  - `firstSeenMs = minIgnoreNull(o.firstSeenMs, i.firstSeenMs)`
  - `badAction = !!(o.badAction || i.badAction)`
  - 计数累加值输出；`badBuyRatio/badSellRatio/tier2Ratio/badRatio` 全部由合并后计数/分母**重算**（不读 offline 预存比率）。
- 语义边界（注释 L307-312）：`aggregatedTradeCount` 跨切点同向 `<5s` 可能漏合并 1 组/token（avg 略偏低）；`buckets`/持仓/`tokenCount` 漏 inc 新 token；离线全量重跑（推进 `data_through`）自然修正。实测 compaction 数值见 §8 Q3。

### 3.5 边界/反例表（builder）

| 场景 | 行为（Node 实测/单测锚） |
|---|---|
| `block_time` 首行 undefined，次行有效 | `firstSeenMs` 实际为 **NaN**（JSON 显示 null）；`tickCount=2` |
| `block_time` null | `new Date(null).getTime()=0`；`firstSeenMs=0` |
| `block_time` 纯数字串 `"1758500000001"` | `Invalid Date` → `bt=NaN`；`firstSeenMs=NaN`；bad_buy age NaN → 0 |
| 所有时间非法（buy/sell 同 token） | `avgHoldSeconds=NaN`、`medianHoldSeconds=NaN`（不是 null/0） |
| `trade_type='other'` + bnb 2 | 计入 tickCount/totalBnb/largeTradeCount/effectiveTradeCount/桶 maxBnb；不计 buy/sell；不进 agg/hold |
| `bnb_amount` 字符串 `'0.5'` / null / undefined / -0 / NaN | 分别 0.5 / 0 / 0 / 0 / 0；负值保留，Infinity 保留 |
| `bad_buy` 边界 | age=0 命中；age=59999 命中；age=60000 不命中；age=-1 不命中；bnb=0.099 不命中；bnb=0.1 命中 |
| `bad_sell` 边界 | bt=peak 命中；bt=floor 命中；peak-1/floor+1 不命中；bnb=0.02 命中；0.019 不命中 |
| `firstTickTime=0` / NaN | falsy → bad_buy 整段跳过 |
| `firstTickTime` ISO 字符串 | `b.bt - 字符串` → NaN → age 不成立 → 跳过（调用方必须先转 ms） |
| `tokenProfiles` 传 plain object | builder 当空 Map（bad_action 全 0）；low-level/good 接受 plain object（§4） |
| `asOfMs=0` | 非 null；`recentSince=-recentMs`；`bt>=recentSince` 可命中（tick 在 1970+ 后） |
| `largeTradeBnb=0`/`effectiveTradeBnb=0` | `!= null` 取 0 → 所有 bnb≥0 计（含 0） |
| `ticks=[]` | 全 0、`buckets.total=0`、`medianHoldSeconds:null`、`firstSeenMs:null`、`tier2Ratio:null` |
| Tier2 卖出在 `[peak,floor]` 之外但 block∈violentCrashBlocks | **仍计数**（Tier2 不查时间，只要求 `flashCrashPeriod` 真值） |
| Tier2 block 字符串 `'555'` 而 Set 是 `[555]` | 不命中（Set.has 严格同类型） |
| Tier2 区间 `0.6` / `1.999` / `2.0` / `0.5` | 命中 / 命中 / 不命中 / 不命中 |
| `mergeOfflineProfile` 冻结 offline | 抛 `Cannot add property tier2CrashBlockSellCount, object is not extensible` |
| `mergeOfflineProfile` 缺 offline 字段 | `rawTotal/tokenCount/effectiveTokenCount/buckets/dustRatio/lowRatio/lowTinyRatio/avgHoldSeconds/medianHoldSeconds` 为 `undefined`（JSON 省略）；`firstSeenMs=null`（若两者皆缺） |
| `mergeOfflineProfile({}, {})` | 标量全 0；`rawTotal/tokenCount/...` 省略；`avgBnb=0`；`firstSeenMs=null`；`tier2Ratio=null` |
| `minIgnoreNull(NaN, T0)` | **NaN**（首非空为 NaN 粘滞）；`minIgnoreNull('10','9')==='10'` |

---

## 4. 三观察特性：low-level / tiny-level / good-action（+ 合并）

> 现状口径：三者均为**独立观察特性**，字段命名空间独立（`profile.lowLevelBadAction` / `profile.tinyLevelBadAction` / `profile.goodAction`），由离线 `build-wallet-profiles.cjs` L318-320 挂载；实时 TPA `_packProfile` **不含**这三个字段（§6.5），因此现役实时 TPA 路径上 `wallet-scorer` 的 ll/tl cap 休眠（`profile.lowLevelBadAction===undefined`）。`tpa-gate.js` 顶注 L23-26 称「bad-action 三观察特性——全部不迁（git 历史可找回）」，但 `wallet-scorer.js` L643/L672 仍读 ll/tl 字段且单测 214 含其 cap 断言；裁定见 §14 O-3。

### 4.1 `computeLowLevelBadAction(ticks, tpMap, config = DEFAULT_CONFIG)`（L51-113）

- `DEFAULT_CONFIG`（L36-42）：`{enabled:true, buyBnbThresholds:[0.6], sellBnbThresholds:[1]}`（`String(1)==='1'`，输出键 `'1'`；`enabled:false` 返回 null）。
- 入口校验：`if (!config || config.enabled === false) return null;`
- 阈值表：`buyThrs = (Array.isArray(config.buyBnbThresholds) ? config.buyBnbThresholds : []).map(s => ({key:String(s), bnb:s}))`；`sellThrs` 同。`buy={}, sell={}`，逐阈值初始化 `buy[key]={early:0,bad:0}`、`sell[key]={crash:0,bad:0}`。`if (!buyThrs.length && !sellThrs.length) return {buy, sell};`
- 自聚合 `byToken`（**不依赖 builder 内部 byToken**）：对 `ticks || []` 每行：`tok=t.token_address; if (!tok) continue;` 取/建 `{buys:[], sells:[]}`（在判 side 前创建）；`bt=new Date(t.block_time).getTime(); bnb=Number(t.bnb_amount)||0;`；`trade_type==='buy'` push `{bt,bnb}`；`'sell'` push 同；其它忽略。
- `map = tpMap instanceof Map ? tpMap : new Map(Object.entries(tpMap || {}))`（plain object 也支持）。
- 遍历 `byToken`（插入序）：
  - `prof = map.get(tok); if (!prof) continue;`
  - 中性类跳过：`if (BAD_ACTION_NEUTRAL_CATEGORIES.includes(prof.category)) continue;`
  - **low buy**（`if (prof.firstTickTime && buyThrs.length)`）：`isBuyCat = BAD_BUY_CATEGORIES.includes(prof.category)`；对 `e.buys`：`age = b.bt - prof.firstTickTime`；`if (age >= 0 && age < BAD_BUY_EARLY_MS)`（当前 60000，源码注释仍写 3s，以上线常量/单测为准）；对每个阈值 `if (b.bnb >= t.bnb) { buy[t.key].early++; if (isBuyCat) buy[t.key].bad++; }`。
  - **low sell**（`if (prof.flashCrashPeriod && sellThrs.length)`）：`isSellCat = BAD_SELL_CATEGORIES.includes(prof.category)`；`{peakTime,floorTime}=prof.flashCrashPeriod`；对 `e.sells`：`if (s.bt >= peakTime && s.bt <= floorTime)` 内对每个阈值 `if (s.bnb >= t.bnb) { sell[t.key].crash++; if (isSellCat) sell[t.key].bad++; }`。
- 返回 `{buy, sell}`。**奇点**：多阈值/重复阈值复用同一 key 对象时循环逐条累加（`[0.6,0.6]` 单笔买 5 → `early:2,bad:2`，Q2 实测）；阈值 `NaN` 比较恒 false；`Infinity` 永不 `<=`；空数组直接返回空对象；非数组阈值表按 `[]` 处理。

### 4.2 `tiny-level-bad-action.js`（L28-48）

- `DEFAULT_CONFIG = {enabled:true, buyBnbThresholds:[0.2], sellBnbThresholds:[0.2]}`；`computeTinyLevelBadAction(ticks,tpMap,cfg=DEFAULT_CONFIG)` 直接 `return computeLowLevelBadAction(ticks,tpMap,cfg)`；`mergeTinyLevelBadAction === mergeLowLevelBadAction`（同一函数引用）。输出键 `'0.2'`。

### 4.3 `computeGoodAction(ticks, tpMap, config = DEFAULT_CONFIG)`（L52-97）

- `DEFAULT_CONFIG = {enabled:true, buyBnbThresholds:[2,4]}`。
- `!config || config.enabled === false → null`；`buyThrs` 非数组 → `[]`；`buy={}` 逐阈值 `{early:0, good:0, goodBnb:0, allBnb:0}`；无阈值 → `{buy}`。
- `byToken` 只收 buy：`if (t.trade_type !== 'buy') continue; const tok=t.token_address; if (!tok) continue;` push `{bt:new Date(t.block_time).getTime(), bnb:Number(t.bnb_amount)||0}`。
- 遍历 `byToken`：`!prof continue`；中性类 continue；`if (!prof.firstTickTime) continue;`；`isGoodCat = GOOD_BUY_CATEGORIES.includes(prof.category)`；对每个 buy：`age = b.bt - prof.firstTickTime`；`if (age >= 0 && age < BAD_BUY_EARLY_MS)`；对每阈值 `if (b.bnb >= t.bnb) { buy[t.key].early++; buy[t.key].allBnb += b.bnb; if (isGoodCat) { buy[t.key].good++; buy[t.key].goodBnb += b.bnb; } }`。
- 返回 `{buy}`（无 `sell` 键）。`goodBnb/allBnb` 为浮点累加不四舍五入；`goodBnbRatio` 不由本模块产出（消费方自算）。
- 实测：W(wash) 买 2、4 → `{'2':{early:2,good:0,goodBnb:0,allBnb:6}, '4':{early:1,good:0,goodBnb:0,allBnb:4}}`。

### 4.4 合并语义（quirk 必锁）

**`mergeLowLevelBadAction(o, i)`（L122-141）**：
- `if (!o && !i) return null; if (!o) return i; if (!i) return o;`（单侧缺失直接返回**原引用**，不做拷贝/不规范化）。
- 双侧存在：`mergeSide(os,is)` 取 `keys = new Set([...Object.keys(os || {}), ...Object.keys(is || {})])`；对每 key：`a=os?.[k]||{}; b=is?.[k]||{}; out[k] = {early:(a.early||0)+(b.early||0), crash:(a.crash||0)+(b.crash||0), bad:(a.bad||0)+(b.bad||0)};`
- **quirk**：`buy` 与 `sell` 使用同一个 mergeSide，故 `out.buy[k]` 也带 `crash:0`、`out.sell[k]` 也带 `early:0`（Q2 实测 `mergeLowLevelBadAction` 双侧均产 3 键）。键数量 = 输入 key 并集；不保留输入其他字段。

**`mergeGoodAction(o, i)`（L106-123）**：
- `!o && !i → null`；`!o → i`；`!i → o`（同引用）。
- 双侧：keys 并集（`o.buy||{}` / `i.buy||{}`）；`buy[k] = {early, good, goodBnb, allBnb}` 四键固定（`||0` 累加）；返回 `{buy}`。

---

## 5. `wallet-scorer.js` 算法逐分支

### 5.1 `DEFAULT_PARAMS` 全量精确值（L35-177；Node 实测，**未冻结**）

```json
{
  "largeTradeBnb": 1, "volFloor": 0.4, "volCeil": 80, "volMax": 2,
  "avgFloor": 0.04, "avgCeil": 4, "avgMax": 2,
  "badRatioHigh": 0.8, "badRatioMid": 0.5, "badRatioLow": 0.2, "badRatioSevere": 0.95,
  "badRatioMidPenalty": 0.6, "maliciousFloorMid": 2.4,
  "badRatioRampStart": 0.45, "maliciousRampCeiling": 3.2,
  "minEarlyBuyForPenalty": 1, "minCrashSellForPenalty": 1,
  "fallbackScore": 3.2, "maliciousFloorHigh": 0.8, "maliciousFloorSevere": 0.4, "maliciousFloorPure": 0.24,
  "holdFlatScore": 0.25,
  "lowVolThreshold": 4, "lowVolMidBnb": 1.2, "lowVolFloorZero": 1.6, "lowVolFloorMid": 2, "lowVolCeilingHigh": 2.4,
  "lowFloat": { "walletHoldingPctThresh": 12, "penaltyCeiling": 2 },
  "tier2": {
    "ratioThreshold": 0.05, "ratioFloor": 0.02, "countThreshold": 10,
    "ratioAnchors": [[0.05,0.92],[0.15,0.75],[0.3,0.55],[0.5,0.4],[1,0.3]],
    "countAnchors": [[10,0.9],[20,0.82],[50,0.68],[100,0.55]]
  },
  "exemptTokenCountMin": 400, "exemptTotalBnbMin": 40, "exemptEffectiveTradeMin": 50,
  "exemptBadRatioMax": 0.03, "exemptEffBadRatioMax": 0.8,
  "llCandThreshold": 3, "llSevereThreshold": 0.95, "llSevereFloor": 0.4,
  "tinyLevel": { "candThreshold": 10, "effThreshold": 0.8, "effAnchors": [[0.8,1.5],[0.9,0.9],[1,0.4]] },
  "lltlExtended": null
}
```

- 单一真相源：`_maliciousCeiling` 的锚点由 `badRatioRampStart/maliciousRampCeiling → badRatioMidPenalty/maliciousFloorMid → badRatioHigh/maliciousFloorHigh → badRatioSevere/maliciousFloorSevere → 1.0/maliciousFloorPure` 派生；`_lowVolumeCeiling` 用 `[0→lowVolFloorZero, lowVolMidBnb→lowVolFloorMid, lowVolThreshold→lowVolCeilingHigh]`。
- **legacy 未消费键**：`badRatioMid=0.5`、`badRatioLow=0.2` 只保留在 DEFAULT_PARAMS（scoreV1 不读；区分于 `badRatioMidPenalty=0.6`）。`largeTradeBnb` 仅被 TPA `_buildProfileFromTicks` 读取（传给 builder）；scoreV1 不读。`DEFAULT_PARAMS` 及其子对象 `effAnchors` 等均未冻结（实测 false）。
- 总分刻度：`vol(0..2)+avg(0..2)+hold(flat 0.25)=4.25`（注释多处写 4.5/4.0 为历史锚点，实际现行满分 **4.25**，hold 不奖不罚；dim3 恒 0）。

### 5.2 曲线/插值 helper（L184-294）

- `_avgBnbScore(avgBnb, p)`（L184-189）：
  - `if (avgBnb <= p.avgFloor) return 0;`（`-1`/NaN 比较 false 例外：NaN → 不返回 0，进入下式得 NaN；`-0 <= 0.04` true → 0）
  - `if (avgBnb >= p.avgCeil) return p.avgMax;`（`Infinity` → avgMax）
  - 否则 `t = (Math.log10(avgBnb) - Math.log10(p.avgFloor)) / (Math.log10(p.avgCeil) - Math.log10(p.avgFloor)); return Number((t * p.avgMax).toFixed(3));`
- `_volumeScore(totalBnb, p)`（L196-201）：同构，`volFloor/volCeil/volMax`。
- `_maliciousCeiling(ratio, p)`（L213-233）：
  - `if (ratio < p.badRatioRampStart) return null;`（严格小于；`-0 < 0.45` true → null；NaN 比较 false → 不进）
  - `anchors = [[0.45,3.2],[0.6,2.4],[0.8,0.8],[0.95,0.4],[1.0,0.24]]`（由 p 键取值）
  - `if (ratio >= 1.0) return anchors[last][1];`（≥1.0 → 0.24，含 >1 与 Infinity）
  - 从 `i=1` 起找首个 `ratio < x1`：`t=(ratio-x0)/(x1-x0); return y0 + t*(y1-y0)`（节点值精确等于 y1，因为 `ratio===x1` 不满足 `<` 进下一段第一点 t=0 → y1）。**无任何舍入**（输出在 breakdown `capValue` 才 `toFixed(3)`，`score` 才 `toFixed(3)`）。
  - 兜底 `return anchors[last][1]`（NaN 会落到此 → **0.24**，见 Q5）。
- `_interpLinear(x, anchors)`（L240-248）：`if (x < anchors[0][0]) return null; if (x >= last[0]) return last[1];` 循环 `if (x < x1) {t=(x-x0)/(x1-x0); return y0+t*(y1-y0)}`；兜底 last[1]。NaN → 兜底 last[1]。
- `_tier2RatioFactor(ratio, p)`（L255-258）：`if (ratio == null || ratio < p.tier2.ratioThreshold) return null; return _interpLinear(ratio, p.tier2.ratioAnchors);`（ratio 0.05→0.92；0.15→0.75；0.3→0.55；0.5→0.40；1.0→0.30；>1→0.30；NaN → 0.30）。
- `_tier2CountFactor(count, ratio, p)`（L265-268）：`if (ratio == null || ratio < p.tier2.ratioFloor || count < p.tier2.countThreshold) return null; return _interpLinear(count, p.tier2.countAnchors);`（count 10→0.90；20→0.82；50→0.68；100→0.55；>100→0.55；NaN count → 0.55）。
- `_lowVolumeCeiling(totalBnb, p)`（L277-294）：`if (totalBnb >= p.lowVolThreshold(4)) return null;`；anchors `[[0,1.6],[1.2,2.0],[4,2.4]]`；`if (totalBnb <= 0) return 1.6;`（负值也 1.6）；循环 `if (totalBnb < x1) {t=(totalBnb-x0)/(x1-x0); return y0+t*(y1-y0)}`；兜底 2.4（NaN 落入兜底 2.4）。

### 5.3 `scoreProfile(profile, opts = {})`（L799-808）

1. `strategy = opts.strategy || 'v1'`（`''`/null/undefined → `'v1'`；`opts=null` → TypeError）。
2. `fn = STRATEGIES[strategy]`；`if (!fn) throw new Error('[WalletScorer] unknown strategy: ' + strategy)`。`STRATEGIES = { v1: scoreV1 }`（可被外部改写）。
3. `mergedOpts = { strategy, params: { ...DEFAULT_PARAMS, ...(opts.params || {}) } }`（**浅合并**：传入 `params.tier2`/`params.lowFloat`/`params.tinyLevel` 会**整体替换**对应默认对象，缺子键 → `undefined` 导致异常或比较恒 false；实测 `{params:{tier2:{ratioThreshold:0.01}}}` 在 tier2Ratio≥0.05 时抛 `Cannot read properties of undefined (reading '0')`；`{params:{lowFloat:{walletHoldingPctThresh:50}}}` 可用但 `penaltyCeiling` undefined → 不压分）。`opts.params=null` → `{}`。
4. 返回 `fn(profile, mergedOpts)`。

### 5.4 `scoreV1` fallback 分支（L516-531）

触发条件：`profile.scoreFallback` **truthy**（含字符串/1）。返回：
```
score: Number(p.fallbackScore.toFixed(3))       // 缺省 3.2；p.fallbackScore 非数（如字符串）→ TypeError
breakdown: {
  volume: { raw:null, score:null, fallback:true },
  avg:    { raw:null, score:null, fallback:true },
  bad:    { raw:null, score:1.0, exempt:true, fallback:true },
  hold:   { raw:null, score:0, exempt:true, fallback:true },
  totalBeforeCap: Number(p.fallbackScore.toFixed(3))
}
approx: true, fallback: true, version: 'v1', strategy: 'v1'
```
注意 `approx` 恒 `true`（不看 `profile.sampleApprox`）；`bad.score` 是数字 `1`（JSON `1`），`hold.score` `0`；`breakdown` 只有 5 键。

### 5.5 `scoreV1` 正常路径：维度与总分（L533-585）

1. `totalBnb = profile.totalBnb || 0`；`avgBnb = profile.avgBnb || 0`（NaN/0/-0/null/undefined/'' → 0；负值/Infinity 保留；字符串 `'80'` 原样透传，后面 `_volumeScore` 比较可用但 `Number(totalBnb.toFixed(4))` 抛 TypeError —— Q5）。
2. `dim1 = _volumeScore(totalBnb, p)`；`dim2 = _avgBnbScore(avgBnb, p)`；`dim3 = 0`（bad 维只降不加分）。
3. bad 计数与比率（由 builder 四个计数现算，**不读 `profile.badBuyRatio`/`badSellRatio`**）：
   ```
   earlyBuy = profile.earlyLargeBuyCount || 0
   crashSell = profile.crashLargeSellCount || 0
   buyRatioOk = earlyBuy >= p.minEarlyBuyForPenalty
   sellRatioOk = crashSell >= p.minCrashSellForPenalty
   badBuyN = profile.badBuyCount || 0
   badSellN = profile.badSellCount || 0
   totalCand = earlyBuy + crashSell          // 合并诊断口径
   totalBad = badBuyN + badSellN             // 合并诊断口径
   buyRatio = buyRatioOk ? badBuyN / earlyBuy : 0
   sellRatio = sellRatioOk ? badSellN / crashSell : 0
   hasDenom = buyRatioOk || sellRatioOk
   effBadRatio = hasDenom ? Math.max(buyRatio, sellRatio) : 0   // T266 两侧独立取大
   badExempt = !hasDenom
   ```
   - 分母低于 `minEarlyBuyForPenalty`/`minCrashSellForPenalty`（缺省 1）的一侧比率记 0；两侧皆不足 → `badExempt=true`、`effBadRatio=0`、cap 不触发。
   - 计数为 NaN → `|| 0` 归 0；`Infinity/Infinity` → `NaN` → `Math.max(NaN,0)=NaN` → 后续 cap 走 NaN 分支（Q5）。
4. `medianHold = profile.medianHoldSeconds ?? null`；`dim4 = p.holdFlatScore`（缺省 0.25）。
5. `totalBeforeCap = dim1 + dim2 + dim3 + dim4`；`total = totalBeforeCap`。

### 5.6 恶意 cap 与大户偶发豁免（L587-632）

状态：`maliciousCapApplied=false; maliciousCapReason=null; maliciousCapSide=null; maliciousCeilingVal=null; incidentalExempt=false; incidentalExemptDetail=null`。

1. **大户偶发豁免资格检查（仅当 `hasDenom && effBadRatio >= p.badRatioMidPenalty(0.6)`）**（L600-621）：
   ```
   tokenCount = profile.tokenCount ?? profile.rawTotal ?? 0
   effectiveTradeCount = profile.effectiveTradeCount || 0
   overallBadRatio = effectiveTradeCount > 0 ? (profile.badCount14d || 0) / effectiveTradeCount : 0
   isLargeTrader = tokenCount >= 400 && totalBnb >= 40 && effectiveTradeCount >= 50
   isIncidental = overallBadRatio <= 0.03
   if (isLargeTrader && isIncidental && effBadRatio < 0.8):
     incidentalExempt = true
     maliciousCapReason = 'incidental_exempt'
     incidentalExemptDetail = {
       tokenCount, totalBnb: Number(totalBnb.toFixed(2)), effectiveTradeCount,
       overallBadRatio: Number(overallBadRatio.toFixed(4)),
       badCount14d: profile.badCount14d || 0, badBuyCount: profile.badBuyCount || 0,
       badSellCount: profile.badSellCount || 0,
       effBadRatio: Number(effBadRatio.toFixed(4)), totalCand, totalBad
     }
   ```
   - 注意豁免只在此块（effBadRatio ≥ 0.6）评估；`< 0.6` 即使大户也不标 `incidentalExempt`。`effBadRatio < 0.8` 严格；`overallBadRatio <= 0.03` 含等号；`effBadRatio=0.7` 且 tokenCount 399/39.99/eff49 均不豁免（Q4 实测）。
2. **恶意 ceiling（`if (hasDenom && !incidentalExempt)`）**（L622-632）：
   ```
   maliciousCeilingVal = _maliciousCeiling(effBadRatio, p)
   if (maliciousCeilingVal != null):
     if (total > maliciousCeilingVal) { total = maliciousCeilingVal; maliciousCapApplied = true; }
     maliciousCapReason = effBadRatio >= 0.95 ? 'severe'
                        : effBadRatio >= 0.8  ? 'high'
                        : effBadRatio >= 0.6  ? 'mid' : 'ramp'
     maliciousCapSide = (buyRatio >= sellRatio) ? 'buy' : 'sell'   // 平手=buy
   ```
   - `capValue` 与 `reason/side` 在 `total <= ceiling` 时仍记录（`applied=false` 但 `capValue/reason/side` 非空；Q4 实测 base 0.25 时 `capValue:0.533, reason:'high'`）。
   - ratio `>=1.0` 仍 reason `'severe'`；ratio 在 `[0.45,0.6)` reason `'ramp'`。
   - `_maliciousCeiling` 返回 null 仅当 `effBadRatio < 0.45`（严格）；`NaN` 返回 0.24 并 `reason:'ramp'`、`side:'sell'`（因 NaN 比较恒 false）。
   - 锚点实测（vol2+avg2+hold=4.25 底座）：`0.4499→null`；`0.45→3.2/ramp`；`0.5→2.933/ramp`；`0.6→2.4/mid`；`0.65→2.0/mid`；`0.7→1.6/mid`；`0.765→1.08/mid`；`0.8→0.8/high`；`0.9→0.533/high`；`0.95→0.4/severe`；`1.0→0.24/severe`。

### 5.7 独立 low-level / tiny-level cap 与 lltlExtended（L640-716）

**low-level cap（L640-663）**：
```
llEff = 0, llCand = 0           // 提升作用域，供 lltlExtended 复用
ll = profile.lowLevelBadAction
if (ll):
  llEarly = (ll.buy && ll.buy['0.6'] && ll.buy['0.6'].early) || 0
  llCrash = (ll.sell && ll.sell['1'] && ll.sell['1'].crash) || 0
  llBad = ((ll.buy && ll.buy['0.6'] && ll.buy['0.6'].bad) || 0) + ((ll.sell && ll.sell['1'] && ll.sell['1'].bad) || 0)
  llCand = llEarly + llCrash
  llEff = llCand > 0 ? llBad / llCand : 0
  if (badExempt && llCand >= p.llCandThreshold(3) && llEff >= p.llSevereThreshold(0.95)):
    // 独立判大户偶发豁免（无 effBadRatio 上界；badExempt 本无基线分母）
    _tc = profile.tokenCount ?? profile.rawTotal ?? 0
    _etc = profile.effectiveTradeCount || 0
    _obr = _etc > 0 ? (profile.badCount14d || 0) / _etc : 0
    _isLargeTrader = _tc >= 400 && totalBnb >= 40 && _etc >= 50
    _isIncidental = _obr <= 0.03
    if (!(_isLargeTrader && _isIncidental) && total > p.llSevereFloor(0.4)):
      total = 0.4; lowLevelCapApplied = true
      lowLevelCapDetail = { llEff: Number(llEff.toFixed(4)), llCand, llBad, llEarly, llCrash, ceiling: 0.4 }
```
- 键名 **硬编码** `'0.6'`/`'1'`：若 profile 的 ll 阈值键不同（如 `'0.5'`）不读（实测 score 4.25 不压）。cap 仅 `badExempt`（基线无候选）触发；`total > 0.4` 才 applied（min 语义）。

**tiny-level cap（L669-693）**：
```
tlEff=0, tlCand=0
tl = profile.tinyLevelBadAction
if (tl):
  tlEarly = (tl.buy && tl.buy['0.2'] && tl.buy['0.2'].early) || 0
  tlCrash = (tl.sell && tl.sell['0.2'] && tl.sell['0.2'].crash) || 0
  tlBad = ((tl.buy && tl.buy['0.2'] && tl.buy['0.2'].bad) || 0) + ((tl.sell && tl.sell['0.2'] && tl.sell['0.2'].bad) || 0)
  tlCand = tlEarly + tlCrash
  tlEff = tlCand > 0 ? tlBad / tlCand : 0
  if (badExempt && tlCand >= p.tinyLevel.candThreshold(10) && tlEff >= p.tinyLevel.effThreshold(0.8)):
    // 同款大户偶发豁免（_tcT/_etcT/_obrT/_isLargeTraderT/_isIncidentalT）
    tlCeil = _interpLinear(tlEff, p.tinyLevel.effAnchors)   // [[0.8,1.5],[0.9,0.9],[1.0,0.4]]
    if (tlCeil != null && !(_isLargeTraderT && _isIncidentalT) && total > tlCeil):
      total = tlCeil; tinyLevelCapApplied = true
      tinyLevelCapDetail = { tlEff: Number(tlEff.toFixed(4)), tlCand, tlBad, tlEarly, tlCrash, ceiling: Number(tlCeil.toFixed(3)) }
```
- 键硬编码 `'0.2'`；`tlEff=1.0→0.4`，`tlEff=13/15=0.86667→1.1`（单测锚）；tlCand<10 不压；tlCeil 为 null（tlEff<0.8 已由门排除）也守卫。

**lltlExtended 扩展激活档（L700-716）**：
```
if (p.lltlExtended && !lowLevelCapApplied && !tinyLevelCapApplied
    && (badExempt || effBadRatio < p.badRatioRampStart(0.45))):
  extEff = Math.max(llEff, tlEff)
  extCand = Math.max(llCand, tlCand)
  if (extEff >= p.lltlExtended.effThreshold && extCand >= p.lltlExtended.candThreshold
      && total > p.lltlExtended.ceiling):
    lltlExtCapDetail = { eff:Number(extEff.toFixed(4)), cand:extCand,
      llEff:Number(llEff.toFixed(4)), llCand, tlEff:Number(tlEff.toFixed(4)), tlCand,
      ceiling:p.lltlExtended.ceiling }
    total = p.lltlExtended.ceiling; lltlExtCapApplied = true
```
- 默认 `lltlExtended:null` 整块不执行；激活只经实验 `walletScore.params.lltlExtended`（浅合并整体对象）。不套大户偶发豁免；`!lowLevelCapApplied && !tinyLevelCapApplied` 守卫 + `effective < rampStart`（或 badExempt）保证不与已 cap 段重复；`ceiling` 直接使用不四舍五入。实测 `params.lltlExtended={effThreshold:0.6,candThreshold:10,ceiling:1.2}` + `tinyLevelBadAction.buy['0.2']={early:12,bad:9}` → tlEff 0.75（未达 tl 0.8 门）→ ext 命中，score 1.2、`lltlExtCap.applied:true, eff:0.75, cand:12, llEff:0, llCand:0, tlEff:0.75, tlCand:12, ceiling:1.2`；`effThreshold:0.6` 且 `bad:7`（eff 0.5833）不压。若 `llCap` 或 `tlCap` 已 applied → ext 不执行但 breakdown 仍显示 `ceiling:1.2`（detail 默认对象用 `p.lltlExtended ? p.lltlExtended.ceiling : null`，partial 对象缺 ceiling 则为 undefined → JSON 省略）。

### 5.8 低交易额压制 cap（L720-725）

```
lowVolCapApplied = false
lowVolCeilingVal = _lowVolumeCeiling(totalBnb, p)
if (lowVolCeilingVal != null && total > lowVolCeilingVal):
  total = lowVolCeilingVal; lowVolCapApplied = true
```
- 位置在 ll/tl/ext 之后、Tier2/human 之前；min 语义（只降不升）。锚点实测（ceiling 输出四舍五入 3 位）：`totalBnb 0→1.6`、`0.6→1.8`、`1.2→2.0`、`2→2.114`、`4→null`（不压）；`totalBnb=-5` → ceiling 1.6（avg=0 时 base 0.25≤1.6 不 applied；avg 高时按 min 压）；`totalBnb=Infinity` → null。`totalBnb=0.2`：ceiling = 1.6 + (0.2/1.2)*0.4 = 1.6667。

### 5.9 Tier2 乘法衰减（L730-736）

```
tier2Ratio = profile.tier2Ratio ?? null
tier2Count = profile.tier2CrashBlockSellCount ?? 0
tier2RatioFactor = _tier2RatioFactor(tier2Ratio, p)
tier2CountFactorVal = _tier2CountFactor(tier2Count, tier2Ratio, p)
tier2Applied = false
if (tier2RatioFactor != null) { total *= tier2RatioFactor; tier2Applied = true }
if (tier2CountFactorVal != null) { total *= tier2CountFactorVal; tier2Applied = true }
```
- 两步**顺序乘法**（先 ratio 后 count，浮点顺序敏感）；`ratio=null` → 两因子皆 null；`ratio<0.05` 不触发 ratio；`count<10` 或 `ratio<0.02` 不触发 count；`ratio>=0.05` 与 `count>=10 ∧ ratio>=0.02` 可双乘。
- 实测：ratio 0.05→factor 0.92；0.3→0.55（实际乘积 `4.25*0.55 = 2.3375000000000004` → `toFixed(3)` 得 **2.338**；与字面量 `(2.3375).toFixed(3)="2.337"` 不同，必须按 JS 实际乘法结果录制）；0.5→0.40；1.0→0.30；1.1→0.30；count 10（ratio 0.03）→0.90；count 20→0.82；count 100→0.55；ratio 0.05+count 20 → `4.25*0.92*0.82 = 3.2062` → **3.206**。
- NaN quirk：`tier2Ratio=NaN` → ratio 0.05 门不挡（`NaN<0.05` false）→ `_interpLinear` 兜底 **0.30**，applied true；`tier2Count=NaN`（ratio 0.5）→ count 门不挡 → 兜底 **0.55**。负 ratio（-1）→ `<0.05` true → 两因子 null 不衰减。

### 5.10 人工标注 `bad_action_by_human` cap（L749-758 + 全局态 L907-980）

- 全局模块态：`_badActionByHumanSet`（`Set<string>|null`）、`_badActionLoadedAt`、`_badActionRefreshInFlight`、`BAD_ACTION_REFRESH_TTL_MS=60000`。**不是纯函数**（Rust 须改为显式注入状态/参数，见 §14 O-7）。
- `setBadActionByHumanSet(set)`：赋值并 `_badActionLoadedAt = Date.now()`；返回 undefined。
- 在 `scoreV1` 末尾：
  ```
  if (_badActionByHumanSet && profile.address && _badActionByHumanSet.has(profile.address)):
    if (_isSniperLike(profile)): badActionByHumanSniperExempt = true
    else if (total > 0.5): total = 0.5; badActionByHumanCapApplied = true
  ```
  - 地址精确大小写匹配（无 lower-case）；`Set` 空集也 truthy（`loaded:true`）；`null` 时 `loaded:false`；`total <= 0.5` 不 applied（min 语义）但可按 sniper 标 `sniperExempt`。
  - 位于 Tier2 之后（人工 0.5 地板不被算法衰减再压破）。
- `_isSniperLike(p)`（L380-385）：`tc = p.tokenCount ?? p.rawTotal ?? 0; isSniperLike = tc >= 300; if (p.isCreator) isSniperLike = false; return isSniperLike;`（`isCreator` 仅豁免 sniper-like，不豁免 tc>100 的 retail 归类）。
- `loadBadActionByHumanSet(supabase)`（L948-980）：`!supabase` → set null 返回 null；cursor 分页（pageSize=1000，4 次尝试，失败退避 `2000 * attempt` ms 重试；查询 `.from('wallets').select('id, address').eq('chain','bsc').contains('tags',['bad_action_by_human']).gt('id',lastId).order('id',{ascending:true}).limit(1000)`；4 次仍错 → throw；空页或 `<1000` 结束）；`set = new Set(addresses)`；`setBadActionByHumanSet(set)`；log；返回 Set。失败时保留旧集合（不清 null）。
- `maybeRefreshBadActionByHumanSet(supabase, ttlMs=60000)`（L927-942）：`!supabase` → false；`Date.now() - _badActionLoadedAt < ttlMs` → false；`_badActionRefreshInFlight` → false；置 true；`await loadBadActionByHumanSet` 返回 true；catch 时 `_badActionLoadedAt = Date.now()`（失败退避一个 TTL，旧集合保留）+ warn + 返回 false；finally 置 in-flight false。当前现网无 `wallets.tags` 数据且无生产调用方（注释 L925/L747-748），默认 `Set=null` fail-open。
- `classifyHolderDetail` 也消费同一全局 Set（L404-406）：命中后非 sniper-like 强制 `'zhuang'`（覆盖 `new_wallet`/`retail`/`neutral`），sniper-like 强制 `'retail'`。

### 5.11 `scoreV1` 返回结构（L760-788）

```js
{
  score: Number(total.toFixed(3)),
  breakdown: {
    volume: { raw: Number(totalBnb.toFixed(4)), score: dim1, sampleApprox: !!profile.sampleApprox },
    avg:    { raw: Number(avgBnb.toFixed(4)), score: dim2 },
    bad: {
      raw: effBadRatio,                         // 未舍入
      score: dim3,                              // 恒 0
      buyRatio: profile.badBuyRatio ?? null,    // 预计算字段仅展示，不进 cap
      earlyLargeBuyCount: earlyBuy,
      badBuyCount: profile.badBuyCount ?? 0,
      sellRatio: profile.badSellRatio ?? null,
      crashLargeSellCount: crashSell,
      badSellCount: profile.badSellCount ?? 0,
      totalCand, totalBad,                      // 合并诊断口径
      largeTradeCount: profile.largeTradeCount, // 无 ?? 兜底（可 undefined）
      effectiveTradeCount: profile.effectiveTradeCount ?? 0,
      badCount14d: profile.badCount14d,         // 无 ?? 兜底
      exempt: badExempt
    },
    totalBeforeCap: Number(totalBeforeCap.toFixed(3)),
    hold: { raw: medianHold, score: dim4, flat: true },
    lowVolumeCap: { applied: lowVolCapApplied,
      ceiling: lowVolCeilingVal != null ? Number(lowVolCeilingVal.toFixed(3)) : null,
      threshold: p.lowVolThreshold, totalBnb: Number(totalBnb.toFixed(4)) },
    tier2Penalty: { applied: tier2Applied, ratio: tier2Ratio, count: tier2Count,
      ratioFactor: tier2RatioFactor != null ? Number(tier2RatioFactor.toFixed(3)) : null,
      countFactor: tier2CountFactorVal != null ? Number(tier2CountFactorVal.toFixed(3)) : null },
    badActionByHumanCap: { applied: badActionByHumanCapApplied, ceiling: 0.5,
      address: profile.address ?? null, loaded: _badActionByHumanSet != null,
      sniperExempt: badActionByHumanSniperExempt },
    maliciousCap: { applied: maliciousCapApplied,
      capValue: maliciousCeilingVal != null ? Number(maliciousCeilingVal.toFixed(3)) : null,
      reason: maliciousCapReason, side: maliciousCapSide,
      effBadRatio, totalCand, totalBad, buyRatio, sellRatio,   // 计算值，原样未舍入
      earlyLargeBuyCount: earlyBuy, crashLargeSellCount: crashSell,
      incidentalExempt, incidentalExemptDetail },
    lowLevelCap: { applied: lowLevelCapApplied, ...(lowLevelCapDetail ||
      { llEff:null, llCand:null, llBad:null, llEarly:null, llCrash:null, ceiling:p.llSevereFloor }) },
    tinyLevelCap: { applied: tinyLevelCapApplied, ...(tinyLevelCapDetail ||
      { tlEff:null, tlCand:null, tlBad:null, tlEarly:null, tlCrash:null, ceiling:null }) },
    lltlExtCap: { applied: lltlExtCapApplied, ...(lltlExtCapDetail ||
      { eff:null, cand:null, llEff:null, llCand:null, tlEff:null, tlCand:null,
        ceiling: p.lltlExtended ? p.lltlExtended.ceiling : null }) },
  },
  approx: !!profile.sampleApprox,
  fallback: false,
  version: 'v1',
  strategy: 'v1',
}
```
- breakdown 键序固定（见 §2.4）；`bad.raw` 是 `effBadRatio`（未舍入），注释写「汇总靶向率 (badBuy+badSell)/(earlyBuy+crashSell)」已过时（实际为两侧 max，T266）。
- `maliciousCap.capValue` 四舍五入 3 位；`maliciousCap.effBadRatio/buyRatio/sellRatio` 未舍入；`lowLevelCap.applied:false` 时 `ceiling` 仍为 `p.llSevereFloor`（0.4）；`tinyLevelCap.applied:false` 时 `ceiling:null`；`lltlExtCap.applied:false` 且 `lltlExtended` 为对象时 `ceiling` 显示配置值（partial 缺键除外）。
- `badBuyRatio`/`badSellRatio` 只出现在 `bad` 段（来自 profile 预存字段）；compute 计算值出现在 `maliciousCap.buyRatio/sellRatio`。

### 5.12 `classifyHolderDetail` / `classifyHolder` / `zhuangSubtype`（L341-429）

常量：`ZR_EARLY_LARGE_BUY_RATIO_THR=0.3`、`ZR_EARLY_LARGE_BUY_COUNT_THR=10`、`ZR_SNIPER_TOKENCOUNT_THR=300`。

- `_bucketTotal(b)`：`if (!b) return 1; if (b.total != null) return b.total || 1; return ((b.dust||0)+(b.tiny||0)+(b.small||0)+(b.medium||0)+(b.big||0)) || 1;`
  - quirk：`b.total=0` → `0 || 1 = 1`；`b.total=null` → 走桶求和；`b.total` 缺省 → 求和；求和为 0/NaN → 1。
- `_zhuangDims(p)`（L355-365）：
  ```
  lowTinyRatio = p.lowTinyRatio ?? 0
  bigDomRatio = p.buckets ? (p.buckets.big ?? 0) / _bucketTotal(p.buckets) : 0
  earlyLargeBuyCount = p.earlyLargeBuyCount ?? 0
  earlyLargeBuyRatio = earlyLargeBuyCount / Math.max(p.buyCount ?? 0, 1)
  lowTiny = lowTinyRatio >= 0.5
  bigDom = bigDomRatio > 0.3
  rush = earlyLargeBuyRatio >= 0.3 || earlyLargeBuyCount >= 10
  ```
  恰线：`0.5` 命中 lowTiny；`bigDomRatio=0.3` 不命中（严格 >）；`rush` 比例 `>=0.3` 或次数 `>=10`（小数次数如 0.3 也可命中比例）。
- `_isSniperLike(p)`：见 §5.10（tc≥300，creator 豁免）。
- `classifyHolderDetail(p)`（L387-413）：
  ```
  tc = p.tokenCount ?? p.rawTotal ?? 0
  rawTotal = p.rawTotal ?? tc
  dims = _zhuangDims(p)
  isZhuang = dims.lowTiny || dims.bigDom || dims.rush
  isSniperLike = _isSniperLike(p)
  bucket = rawTotal < 3 ? 'new_wallet'
         : (isZhuang && !isSniperLike) ? 'zhuang'
         : (isSniperLike || tc > 100) ? 'retail'
         : 'neutral'
  if (p.address && _badActionByHumanSet && _badActionByHumanSet.has(p.address)):
    bucket = isSniperLike ? 'retail' : 'zhuang'
  return { bucket, dims:{lowTiny,bigDom,rush}, subtype:{dust:lowTiny, big:bigDom||rush}, rawTotal, tokenCount:tc }
  ```
  - 优先级：`new_wallet(rawTotal<3)` > `zhuang(维度命中且非sniper-like)` > `retail(sniper-like 或 tc>100)` > `neutral`；人工标注覆盖最优先（除 sniper-like → retail）。
  - 边界实测：`{}` → new_wallet；`tc=300,rawTotal=3` → retail；`tc=300,rawTotal=3,isCreator:true`（无维度）→ retail（creator 只取消 sniper 否决，tc>100 仍 retail）；`tc=100` → neutral；`tc=101` → retail；`lowTinyRatio=0.5` → zhuang；`buckets:{total:0,big:1}` → zhuang；`buckets:{total:10,big:3}` → neutral；`buckets:{total:null,big:2,dust:1}` → zhuang；`buckets:{big:2}` → zhuang；`p=null` → TypeError。
- `classifyHolder(p)` = `classifyHolderDetail(p).bucket`；`zhuangSubtype(p)` = detail 的 `{dust, big}`。

### 5.13 `computeZhuangRetail` 与 `computeZhuangRetailRatio`（L444-507）

- `computeZhuangRetail(scoredHolders)`：
  ```
  acc = {retail:0,new_wallet:0,zhuang:0,neutral:0}
  scoreAcc = 每桶 {wSum:0,w:0,cnt:0}
  zhuangDust=0, zhuangBig=0, holderCount=0
  for h of (scoredHolders || []):
    if (h == null) continue
    fp = +(h.floatPct || 0); if (fp <= 0) continue
    if (h.score == null) continue
    holderCount++
    bucket = classifyHolder(h)
    acc[bucket] += fp
    sc = scoreAcc[bucket]; sc.wSum += h.score * fp; sc.w += fp; sc.cnt++
    if (bucket === 'zhuang') { sub = zhuangSubtype(h); if (sub.dust) zhuangDust += fp; if (sub.big) zhuangBig += fp; }
  sum = acc.retail + acc.new_wallet + acc.zhuang + acc.neutral
  pct(v) = sum > 0 ? Number((v / sum * 100).toFixed(2)) : 0
  wavg(b) = (b && b.w > 0) ? Number((b.wSum / b.w).toFixed(3)) : null
  zhuangScore = wavg(scoreAcc.zhuang); retailScore = wavg(scoreAcc.retail)
  minZR = (both != null) ? Number(Math.min(zhuangScore, retailScore).toFixed(3)) : null
  gapZR = (both != null) ? Number((zhuangScore - retailScore).toFixed(3)) : null
  ```
  返回 19 键（顺序）：`retailPct, newWalletPct, zhuangPct, neutralPct, zhuangDustPct, zhuangBigPct, ratio, balance, holderCount, zhuangScore, retailScore, newWalletScore, neutralScore, minZR, gapZR, zhuangScoredCount, retailScoredCount, newWalletScoredCount, neutralScoredCount`。
  - `ratio = Number((acc.zhuang / Math.max(acc.retail, 0.01)).toFixed(2))`（庄/散，分母下界 0.01；纯庄 30/0.01=3000）。
  - `balance = Number((1 - Math.abs(acc.retail - acc.zhuang) / (acc.retail + acc.zhuang + 0.01)).toFixed(3))`（0-1；空输入 acc 全 0 → `1 - 0/0.01 = 1`）。
  - `h.floatPct` 字符串 `'40'` 经 `+` 转 40；`h.score` 字符串 `'4'` 经 `*` 转数；`h.score=0` 计入（非 null）；`h.score=NaN` 计入且污染 wavg（NaN → `Number(NaN.toFixed(3))=NaN`）。
  - `wavg` 的 `b.w` 是 `floatPct` 之和（非个数）；`minZR/gapZR` 需庄散双非 null。
  - 实测（40/4 neutral, 30/2 zhuang lowTiny0.6, 20/1 new_wallet, 10/null 跳过）：holderCount 3；neutralPct 44.44；zhuangPct 33.33；newWalletPct 22.22；zhuangDustPct 33.33；zhuangScore 2；neutralScore 4；newWalletScore 1；retailScore null；minZR/gapZR null；ratio 3000；balance 0（1-30/30.01=0.00033→toFixed(3)="0"）。
- `computeZhuangRetailRatio(zr)`（L502-507）：
  ```
  if (!zr || (zr.holderCount ?? 0) <= 0) return null
  retail = zr.retailPct ?? 0
  zhuangNew = (zr.zhuangPct ?? 0) + (zr.newWalletPct ?? 0)
  return retail > 0 ? zhuangNew / retail : Infinity
  ```
  - 注意 `??` 不拦 NaN：`retailPct:NaN` → `retail=NaN` → `NaN > 0` false → **Infinity**（不是 null）；`retailPct:'10', zhuangPct:'5', newWalletPct:'5'` → `'5'+'5'='55'`（字符串拼接）→ `'55' > 0` true → `55/10=5.5`（Q4 实测）。`zr={}` → holderCount undefined → `(undefined ?? 0)=0` → null。
  - 与 `computeZhuangRetail.ratio` 不同：本函数 verdict 口径 `(庄+新)/散`，纯庄 → Infinity；TPA `evaluate` 用 `!Number.isFinite(zhuangRetailRatio)` 置 `ratioInfinite=true, ratio=null`（NaN 也视为 infinite）。

### 5.14 `applyLowFloatPenalty` / `aggregateTokenScore` / `scoreTokenFromHolders`

**`applyLowFloatPenalty(prev, ctx, p = DEFAULT_PARAMS)`（L316-327）**：
```
lp = p.lowFloat
walletHoldingPct = ctx?.walletHoldingPct
hit = walletHoldingPct != null && walletHoldingPct < lp.walletHoldingPctThresh
lowFloat = { walletHoldingPct: walletHoldingPct ?? null, hit }
if (prev.totalScore == null) return { ...prev, lowFloat }
if (hit && prev.totalScore > lp.penaltyCeiling)
  return { ...prev, totalScore: lp.penaltyCeiling, penalized: true, penaltyReason: 'low_float', lowFloat }
return { ...prev, lowFloat }
```
- 缺省 `walletHoldingPctThresh=12`（严格 `<`；`=12` 不命中）、`penaltyCeiling=2.0`（严格 `>` 才压；`=2.0` 不压）。
- `ctx=null` → `walletHoldingPct=undefined` → hit false，`lowFloat.walletHoldingPct:null`；`walletHoldingPct=NaN` → `NaN < 12` false → hit false；字符串 `'5' < 12` true → 命中；负数命中。`prev.totalScore==null`（null/undefined）→ 透传（`prev=null` 会抛 TypeError 读 totalScore）；透传时不改 `penalized/penaltyReason`（若 prev 缺键则不补）。
- 实测：prev `{totalScore:1.5}` 命中线但 `1.5 > 2.0` false → 不压不标 penalized；prev `{totalScore:3}` 命中 → totalScore 2、penalized true、penaltyReason 'low_float'。

**`aggregateTokenScore(scoredHolders, holdingFactors, walletScore = {}, paramsOverride = {})`（L828-860）**：
- `mergedParams = {...DEFAULT_PARAMS, ...(paramsOverride || {})}`。
- `totalScoreAll = 0; totalScoreTopN = 0`；
  for `h of scoredHolders`：`if (h.score == null) continue; if ((h.floatPct || 0) > 0) totalScoreAll += h.score * h.floatPct / 100;`（score=0/NaN 参与；floatPct≤0 不计 all）。
- `topRows = [...scoredHolders].filter(h => h.score != null).sort((a,b) => (b.floatPct||0) - (a.floatPct||0)).slice(0, walletScore.topN).map(h => ({ address:h.address, score:h.score, floatPct:h.floatPct }))`
  - 稳定排序（floatPct 平手保 input 序；实测 A(50,2) 在 B(50,4) 前 → topN=1 得 A score 2）。
  - `slice(0, undefined)` 取全量；`topN=0` 空；`topN=-1` 等价 `slice(0,-1)` 去末项（单元素 → 空）；`walletScore=null` → TypeError 读 topN。
  - `topRows` 元素的 `address`/`floatPct` 键存在但可为 undefined；`score` 可为 NaN。
- `for (t of topRows) totalScoreTopN += (t.score || 0) * (t.floatPct || 0) / 100`（NaN score → `||0` → 0，与 totalScoreAll 的 NaN 传播不同）。
- `useTop = walletScore.topNMode === 'top'`（严格字符串；其它/缺省为 all）；`rawScore = useTop ? totalScoreTopN : totalScoreAll`。
- `lowFloatGate = applyLowFloatPenalty({ totalScore: Number(rawScore.toFixed(3)), penalized:false, penaltyReason:null }, { walletHoldingPct: holdingFactors?.walletHoldingPct }, mergedParams)`。
- 返回：`{ totalScore: lowFloatGate.totalScore, totalScoreAll: Number(totalScoreAll.toFixed(3)), totalScoreTopN: Number(totalScoreTopN.toFixed(3)), penalized, penaltyReason, lowFloat, topN: topRows }`。
- 实测：`[{A fp60 score4},{B fp40 score1}]` all → totalScore 2.8；top（topN=1）→ totalScore 2.4、totalScoreAll 2.8；score NaN + fp100 all → totalScore NaN（`totalScoreAll` NaN，`totalScoreTopN` 0）；floatPct NaN 被视为 0 排序与 all 跳过（该 holder 仍进 topN 行）；floatPct -50 不进 all 但进 topRows 计算（可负贡献）→ `totalScoreAll=2`、`totalScoreTopN=0`（topN 缺省取全量行：4×(-50)/100 + 2×100/100 = 0）、`totalScore=2`（all 模式）；`walletHoldingPct=12` 不罚；`null` 不罚。

**`scoreTokenFromHolders(walletProfiles, holdingFactors, walletScore = {}, paramsOverride = {})`（L871-905）**：
```
mergedParams = {...DEFAULT_PARAMS, ...(paramsOverride || {})}
opts = { strategy: walletScore.strategy, params: mergedParams }   // walletScore=null → TypeError O-3
scored=0, sampleApproxCount=0, fallbackCount=0
for p of walletProfiles:
  r = scoreProfile(p, opts)
  p.score = r.score; p.scoreBreakdown = r.breakdown; p.scoreApprox = r.approx; p.scoreFallback = r.fallback
  if (p.isCreator && p.source === 'realtime' && (p.tokenCount ?? 0) <= 1 && r.score < 1.5):
    p.score = 1.5
    p.scoreBreakdown = { ...r.breakdown, creatorNewNeutral: true, scoreBefore: r.score }
  scored++
  if (r.approx) sampleApproxCount++
  if (r.fallback) fallbackCount++
agg = aggregateTokenScore(walletProfiles, holdingFactors, walletScore, paramsOverride)
return { ...agg, scorerVersion:'v1', strategy: walletScore.strategy, topNMode: walletScore.topNMode,
  holderCount: walletProfiles.length, scoredHolderCount: scored, sampleApproxCount, fallbackCount }
```
- 就地改写每个 profile（`score/scoreBreakdown/scoreApprox/scoreFallback`）；`aggregateTokenScore` 随后按这些 `score` 加权。
- creator 新钱包中性分 1.5：条件 `isCreator && source==='realtime' && tokenCount<=1 && r.score<1.5`（只升不降；`tokenCount` 缺省 `??0` 算 ≤1；`source` 严格 `'realtime'`）；即便 `r.fallback` 且 fallbackScore<1.5 也会被抬到 1.5（Q4 实测 `fallbackScore:1.0` → score 1.5、breakdown 保留 fallback 键并加 `creatorNewNeutral:true, scoreBefore:1`；`fallbackCount` 仍 1）。BSC 非 creator 新钱包 2.2 豁免已删除（无 `newWalletNeutral` 键；非 creator tokenCount 1/0 维持原始 0.25）。
- `walletScore.enabled` 不被 scorer 读取（仅 TPA 构造期用于决定 `_walletScoreParams`）；缺 `walletScore`（`{}`）时 `strategy`/`topNMode` 输出 undefined（JSON 省略）、topN 取全量、模式 all。

---

## 6. TPA 门对 profile 的消费接口与缓存/TTL 契约（对接 `tpa-sell-gate.md`）

> TPA 判定核 `evaluateTpaGate`/`buildTpaGateRow`/`buildTpaFactorsSnapshot`、`mergeConfig`、`TpaGateService.evaluate` 的 hit 判定与阈值、`computeConviction`/`computeWalletHistoryQuality` 完整算法**以 `tpa-sell-gate.md` 为准**，本节不重复；只锁「画像构建/打包/缓存/缓冲」这一层的接口契约与缓存 TTL 语义（纯函数 + 注入输入/时钟）。

### 6.1 调用顺序（`TpaGateService.evaluate` L689-806，摘要）

1. `asOf = Number.isFinite(asOfMs) && asOfMs > 0 ? asOfMs : Date.now()`（`asOfMs=0/负/NaN/null` → 墙钟）。
2. `topHolders = _collectTopHolders(faState)`（L816-825）：遍历 `faState._walletNetTokens` `net > 0`，`_isGmgnUser` 为真者剔除（`_gmgnFilter` 开启且 `_walletRoutedBuyBnb.get(addr)||0 > 0`）；稳定降序 `b.net-a.net`；`slice(0, maxHoldersToAnalyze=20)`。空 → `{status:'insufficient_data', reason:'no_positive_holders'}`。
3. `_computeHolderMetrics(topHolders, faState, asOf)`（L858-881）：
   - `walletProfiles = await _computeWalletProfilesBatch(topHolders, asOf)`；
   - `floatTotal = _computeFloatStats(topHolders)` = Σ net；
   - `holdingFactors = _buildHoldingFactors(faState)`：`supply = faState.totalSupply || 0`；`netTokens = (faState.totalBuyTokens||0) - (faState.totalSellTokens||0)`；`TPAPre_walletHoldingPct = supply > 0 ? Number((netTokens/supply*100).toFixed(2)) : null`；
   - 回填每个 profile：`p.floatPct = floatTotal > 0 ? Number(((p.netTokens/floatTotal)*100).toFixed(2)) : 0`；`p.isCreator = !!(creatorAddress && p.address && p.address === creatorAddress)`（**大小写敏感**）；
   - `walletScoreSummary = _computeWalletScores(walletProfiles, holdingFactors)` = `scoreTokenFromHolders(walletProfiles, {walletHoldingPct: holdingFactors?.TPAPre_walletHoldingPct}, this._walletScore, this._walletScoreParams)`；
   - `zhuangRetail = computeZhuangRetail(walletProfiles)`；`zhuangRetailRatio = computeZhuangRetailRatio(zhuangRetail)`。
4. GMGN 占比（`_gmgnShareStats` 对**全部正持仓者**，非 topN）：`posTotal=Σ net>0`，`gmgnPos=Σ routed>0 的 net`，`gmgnUserPct = posTotal>0 ? Number((gmgnPos/posTotal*100).toFixed(2)) : 0`；`nonGmgnCount`=未走路由正持仓者数；`_walletNetTokens` 或 `_walletRoutedBuyBnb` 缺失 → null；`gmgnExempt = !!(filter && gmgnUserPct != null && gmgnUserPct >= exemptPct)`。
5. top5 摘要：`walletProfiles.slice(0,5).map(p => ({address:p.address ?? null, netTokens:p.netTokens ?? null, floatPct:p.floatPct ?? null, score:p.score ?? null, className:p.className ?? null, isCreator:!!p.isCreator}))`。
6. conviction/walletHistory（tpa-conviction 面）：`conviction` 用 `_tokenTicksPreloaded.get(tokenAddress)` + `faState._walletNetTokens` + `asOf` + `_convictionConfig`；`walletHistory` 用 `_walletTicksPreloaded`/`_tokenTicksPreloaded` + `_tokenProfileCache.get(tok).category`（注意：**不经过** `buildProfileFromTicks`/`wallet-scorer`）。
7. `evaluateTpaGate({...})` 与外部 `try/catch`（抛错 → `{status:'fail', reason, lines, durationMs}` fail-open）。

### 6.2 `_normalizeTokenProfile(r)`（tpa-gate L1178-1190）

```js
if (!r) return null
p = (r.profile && typeof r.profile === 'object') ? r.profile : {}
ftRaw = p.first_tick_time
return {
  category: r.category || p.category || null,
  flashCrashPeriod: p.flash_crash_period || null,
  violentCrashBlocks: p.violent_crash_blocks || [],
  firstTickTime: ftRaw != null ? (typeof ftRaw === 'string' ? Date.parse(ftRaw) : ftRaw) : null,
  classifiedAtMs: (r.classified_at || p.classified_at) ? Date.parse(r.classified_at || p.classified_at) : null,
  categoryVisibleAtMs: (r.category_visible_at || p.category_visible_at) ? Date.parse(r.category_visible_at || p.category_visible_at) : null,
}
```
- 顶层 `category` 优先（空串回落 `profile.category`）；`profile` 非对象（如 null）→ `{}`；`first_tick_time` 字符串走 `Date.parse`（非法 → **NaN**，不是 null；JSON 显序为 null）；`classified_at`/`category_visible_at` 同理（非法 → NaN）。
- 离线脚本 `normalizeTokenProfileRow`（L156-165）同前三键，但**不产** `classifiedAtMs`/`categoryVisibleAtMs`（离线不需要 as-of 对齐）。

### 6.3 tick 拉取 `_fetchWalletTicks` / `_fetchWalletTicksBatch`（L983-1074）

- 公共窗口：`lookbackIso = new Date(asOfTime - profileLookbackDays(14) * 86400000).toISOString()`；`asOfIso = new Date(asOfTime).toISOString()`；**两端严格开区间**（DB `.gt('block_time', sinceIso).lt('block_time', asOfIso)`；内存 `ms > sinceMs && ms < asOfMs`）。
- 钱包口径：DB `.or('and(sender_address.is.null,trader_address.eq.X),sender_address.eq.X')`（单地址）或 `.or('and(sender_address.is.null,trader_address.in.(...)),sender_address.in.(...)')`（批量 100 地址/批）；行归属 `w = r.sender_address || r.trader_address`（内存索引键同口径）；`w` 空跳过（DB 路径）；
- DB 分页：id 升序游标（`.gt('id',lastId).order('id',{ascending:true}).limit(1000)`），`guard++ < 200`（单批最多 200 页 = 20 万行，触顶**静默停止**——无 error）；`page.error` **显式 throw**（`fetchWalletTicks 失败 <addr10>: ...` / `fetchWalletTicksBatch 失败 batch@<lastId>: ...`）；`data.length < 1000` 结束；
- 单地址 COLS `id,token_address,bnb_amount,price_usd,trade_type,block_time,block_number`（无需 sender/trader，查询按地址）；批量 COLS 多 `trader_address,sender_address`；**跨平台全局，无 platform 过滤**；
- 内存路径（`_walletTicksPreloaded` 非 null，回测 `setWalletTicksIndex` / live `initWalletTicksBuffer`）：
  - 零 DB；对每个请求地址取全量数组，过滤 `ms > sinceMs && ms < asOfMs`（`new Date(t.block_time).getTime()`；非法时间 NaN → 滤除）；仅非空写入返回 Map（与 DB 路径 byAddr 形状一致）。
  - live 窗口缺口：`_liveTicksBufferStartMs != null && sinceMs < startMs` → `_fetchTicksPreBufferN++` + warn（前 5 次与每 100 次），**不回落 DB**，缺口如实截断。
  - 调试 env `DBG_WALLET` 打日志（不影响语义）。
- `_fetchWalletTicksBatch` 返回 `Map<address, tick[]>`；未命中地址不在 Map 中，调用方 `ticksMap.get(addr) || []`。
- `evaluate` 路径（`_computeWalletProfilesBatch` 模板串：无 DB 请求在纯函数测试可用 `_getClient` 打桩，单测 C1/C2/C3 锁）。

### 6.4 `_buildProfileFromTicks(ticks, supabase, asOfMs, {cachedOnly=false}={})`（L1137-1168）

1. `tokens = [...new Set((ticks||[]).map(t=>t.token_address).filter(Boolean))]`。
2. 分类元数据 Map：
   - `cachedOnly=true`（批量路径已预热）：对每个 token `tokenProfiles.set(a, this._tokenProfileCache.get(a) || null)`（cache miss 写 null）；
   - `cachedOnly=false`（web 单 holder）：`await _fetchTokenProfiles(tokens, supabase)`（miss 才查；每批 100；**查询失败 `_queryTokenProfileChunk` 返回 null → `_fetchTokenProfiles` 把整批写 null 防重查（fail-closed cache）**；`preloadTokenProfiles` 则对失败批次跳过不写（运行期可重查）——两路径失败缓存策略不同）。
3. `_alignClassifiedAsOf`（仅回测 `deps.alignClassifiedAsOf=true` 且 `asOfMs` 真值，L1155-1162）：对每个非空 profile，`visMs = p.categoryVisibleAtMs ?? p.classifiedAtMs`；`if (visMs != null && visMs > asOfMs) tokenProfiles.set(a, null)`。`visMs=NaN`（非法时间）比较 false → **保留**（不当作不可见）；`asOfMs=0` falsy → 整段跳过。
4. `largeTradeBnb = (this._walletScoreParams && this._walletScoreParams.largeTradeBnb != null) ? this._walletScoreParams.largeTradeBnb : 1.0`（注意仅当 `walletScore.enabled` 时 `_walletScoreParams` 才非 null，否则恒 1.0）。
5. 返回 `buildProfileFromTicks(ticks, tokenProfiles, { largeTradeBnb, asOfMs })`（不传 `effectiveTradeBnb`/`recentMs` → 默认 0.4 / 86400000；`asOfMs` 传入，`evaluate` 用 `asOf`（有限>0））。

### 6.5 `_packProfile(built, runtime={})`（L931-969）

- `tokenCount = built.tokenCount ?? built.rawTotal ?? 0`；`isHighFreq = tokenCount >= HIGH_FREQ_THRESHOLD(200)`。
- 返回 **30 键**（键序见 L934-968）：
  ```
  rawTotal: built.rawTotal ?? tokenCount
  tokenCount
  buckets: isHighFreq ? null : (built.buckets ?? null)
  dustRatio: isHighFreq ? 0 : (built.dustRatio ?? 0)
  lowRatio: isHighFreq ? 0 : (built.lowRatio ?? 0)
  lowTinyRatio: isHighFreq ? 0 : (built.lowTinyRatio ?? 0)
  badAction: !!built.badAction
  totalBnb: built.totalBnb ?? 0
  tickCount: built.tickCount ?? 0
  aggregatedTradeCount: built.aggregatedTradeCount ?? null
  avgBnb: built.avgBnb ?? 0
  buyCount: built.buyCount ?? 0
  sellCount: built.sellCount ?? 0
  largeTradeCount: built.largeTradeCount ?? 0
  effectiveTradeCount: built.effectiveTradeCount ?? 0
  tier2CrashBlockSellCount: built.tier2CrashBlockSellCount ?? 0
  tier2Ratio: built.tier2Ratio ?? null
  badCount14d: built.badCount14d ?? 0
  badRatio: built.badRatio ?? 0
  earlyLargeBuyCount: built.earlyLargeBuyCount ?? 0
  crashLargeSellCount: built.crashLargeSellCount ?? 0
  badBuyCount: built.badBuyCount ?? 0
  badSellCount: built.badSellCount ?? 0
  badBuyRatio: built.badBuyRatio ?? 0
  badSellRatio: built.badSellRatio ?? 0
  avgHoldSeconds: built.avgHoldSeconds ?? 0
  medianHoldSeconds: built.medianHoldSeconds ?? null
  firstSeenMs: built.firstSeenMs ?? null
  source: runtime.source || null        // 现行恒 'realtime'
  dataThroughMs: null                   // 离线体系退役恒 null
  ```
- 未读/丢弃：`effectiveTokenCount`（builder 产出但 `_packProfile` 不打包）、`lowLevelBadAction`、`tinyLevelBadAction`、`goodAction`（不在 built 中；TPA 也不计算）。故 TPA 路径上 scorer 读到 `undefined` 的 ll/tl 字段 → ll/tl cap 恒不触发。
- 高频钱包（tokenCount≥200）`buckets=null, dustRatio/lowRatio/lowTinyRatio=0` → `classifyHolder` 的 `bigDom=false`（`p.buckets` falsy）、`lowTiny=false`、仅 `rush` 可判 zhuang（源码注释 L339 / `scripts/shared/wallet-category.js`）。

### 6.6 画像缓存 TTL 契约（`_walletProfileCache`，L398/L889-904/L1084-1127）

- 缓存结构：`Map<address, { ts:number(asOfTime), profile:object }>`；`cacheKey = address`（**无平台/asOf/查找窗口分桶**）。`profile` 是 `_packProfile` 产物（无 address/netTokens/floatPct/isCreator）。
- 命中条件（批量与单 holder 同构）：`cached && (asOfTime - cached.ts) < this._cacheTtlMs`（缺省 `walletProfileCacheTtlMs=600000` = 10min）。注意：
  - `asOfTime` 比 `cached.ts` 早（时钟回拨/回测窗口乱序）→ 差为负，仍 `< ttl` → **命中**；
  - `ttl=0` → `0 < 0` false → 恒 miss；负 ttl → 恒 miss；ttl 非数（undefined/NaN）→ 比较 false → 恒 miss（但 `mergeConfig` 不校验 TTL 类型）。
- 命中返回：大批量路径 `{ ...cached.profile, address: h.address, netTokens: h.net }`；单 holder 路径 `{ ...cached.profile, address }`（浅拷贝，cache 内对象不被污染；但嵌套 `buckets` 引用共享，只读消费）。
- 写入：`_walletProfileCache.set(addr, { ts: asOfTime, profile })`；写后 `if (size > 200000) clear()`（**整表清空，包括刚写入项**——返回值本次仍有效）。
- `_computeWalletProfile`（web 单 holder）先 cache 判断 → `_fetchAndBuildProfile`（DB 拉 ticks + build + pack）→ set → 返回；`opts.collectBreakdown` 时返回 `{profile, breakdown:{offline:null, inc:built}}`。
- `destroy()` 清空 `_walletProfileCache`/`_tokenProfileCache` 并置空索引。
- Rust 纯契约建议：`ProfileCache::lookup(addr, as_of, ttl)` / `insert(addr, as_of, profile)`（超 200000 清空），显式传 `as_of`/`ttl`，不内部取钟；cache 语义逐位保持上述 `diff < ttl` 与负差命中。
- `_tokenProfileCache`：`Map<token, normalizedProfile|null>`，**永不过期**；miss 写 null 防重查；`preloadTokenProfiles` 并发 8 worker × 100/批，查询失败批次不写（留待运行期）；`_fetchTokenProfiles` 失败批写 null（fail-closed cache）。

### 6.7 tick 索引/缓冲契约（`setWalletTicksIndex` / `ingestWalletTick` / `trimWalletTicksBuffer`）

- `setWalletTicksIndex(ticks)`（L435-467，回测）：非数组或空 → `_walletTicksPreloaded=null; _tokenTicksPreloaded=null; return 0`。否则一次遍历建两个索引：
  - `tidx`（token→ticks[]）：`if (t.token_address)` 推入（无论钱包是否缺失）；
  - `idx`（wallet→ticks[]）：`w = t.sender_address || t.trader_address; if (!w) continue;` 推入；
  - `if (t.block_time == null) noBlockTime++`（只计 null/undefined；非法字符串不告警）；告警文案 `setWalletTicksIndex: ${noBlockTime}/${ticks.length} 行 tick 缺 block_time——这些行会被钱包画像的 as-of 截窗全部过滤（T266 事故形状；回测引擎须先 ensureTicksBlockTime）`；
  - 返回 `idx.size`（钱包数）；`process.env.DBG_WALLET` 调试输出。
  - **不改写行字段**；缺 `block_time` 行保留在索引但稍后 `_fetchWalletTicksBatch` 过滤时 NaN 比较恒 false 被滤除（若 `block_time=null` 则 `new Date(null)=0`，且 `0 > sinceMs` 恒 false 也被滤除）。
- `initWalletTicksBuffer()`（L477-481）：`_walletTicksPreloaded = new Map(); _tokenTicksPreloaded = new Map(); _liveTicksBufferStartMs = Date.now()`（时钟注入点）。
- `ingestWalletTick(tick)`（L491-504）：`if (!this._walletTicksPreloaded) return;`（未初始化 no-op）；先若 `tick && tick.token_address` 推入 `_tokenTicksPreloaded`（惰性建 Map）；再 `w = tick?.sender_address || tick?.trader_address`；无 w return；推入 `_walletTicksPreloaded`。**尘 tick 照收**（源为 collector `_tickBuffer` 落表行，含 `< minTickBnb` 尘 tick；不是 FA 过滤后的 tick）。
- `trimWalletTicksBuffer(nowMs = Date.now())`（L520-555）：`_liveTicksRetainHours == null` 或 `_walletTicksPreloaded == null` 或 `_liveTicksBufferStartMs == null` → null；`cutoffMs = nowMs - retainHours*3600000`；`cutoffMs <= start` → `{rows:0, wallets:0}`；`tsOf(t) = (t==null ? NaN : typeof t.timestamp==='number' && finite ? t.timestamp : new Date(t.block_time).getTime())`；各钱包数组 `filter(t => tsOf(t) >= cutoffMs)`（保留 `>=` 闭界）；`removed===0` → **保留原数组引用**；否则 set 新数组或 delete 空钱包；`_tokenTicksPreloaded` 同 cutoff 同规则；`_liveTicksBufferStartMs = Math.max(start, cutoffMs)`（单调）；`_liveTicksTrimmedRows += removedRows`；返回 `{rows, wallets}`。
- `preloadRecentWalletTicks(supabase)`（L569-624，DB 启动预载）：`_liveTicksPreloadMinutes<0` → null（关）；未 init → throw；缺 supabase → throw；`nowMs=Date.now()`；窗口 `minutes>0 → now - minutes*60000`，`0=auto → now - liveTicksPreloadMaxMinutes*60000`（离线退役回退上限），并 cap 到 floor `now - max*60000`；先取 `max(id)`；id 倒序分页 `lt('id',lastId).order('id',{ascending:false}).limit(1000)`，`MAX_PAGES=4000`（触顶 warn 并把 sinceMs 收缩到 `oldestCoveredMs`）；过滤 `bt >= sinceMs`；`rows.sort(bt asc)` 后 `ingestWalletTick`；`_liveTicksBufferStartMs = Math.min(start, sinceMs)`；返回 `{rows,pages,ms,sinceIso}`。这些属 M5/DB 适配器层，Rust trait 注入即可。
- `prewarmTokenProfiles(supabase)`：从 `_walletTicksPreloaded` 收集 token → `preloadTokenProfiles`；未初始化/空 → null。

### 6.8 TPA 对 scorer/profile 字段的消费映射（不重复 TPA 判定）

- legacy 判定（`conviction.enabled=false` 或 observation）消费：`score = walletScoreSummary.totalScore`（`?? null`）、`ratio = ratioInfinite ? null : zhuangRetailRatio`、`ratioInfinite = !Number.isFinite(zhuangRetailRatio)`、`zhuang = computeZhuangRetail(walletProfiles)`（其 `zhuangScore/retailScore/newWalletScore/neutralScore/minZR/gapZR/zhuangPct/newWalletPct/retailPct/neutralPct/holderCount` 经 `evaluateTpaGate` 透传进 `buildTpaFactorsSnapshot` 的 `TPAPre_*` 34 键快照（旧 21 键全兼容，见 `tpa-sell-gate.md` §3.2.1））；`walletHoldingPct = holdingFactors.TPAPre_walletHoldingPct`（同时喂 scorer 的 lowFloat 与快照 `TPAPre_walletHoldingPct`）。
- conviction-v1 默认判定**不消费** wallet-scorer/profile-builder 输出（只用 `_tokenTicksPreloaded` 当前代币 ticks + `faState._walletNetTokens`；`computeConviction` 归 `tpa-sell-gate.md` §3.1）；但 `evaluate` 仍完整执行画像/评分管线（score/ratio/zhuang 作为观察/回滚字段落结果与快照）——性能与异常面不变（例如 `walletScore:null` 仍会让整个 evaluate 走 `status:'fail'` fail-open，见 O-3）。
- `walletHistory` 观察字段消费 `_walletTicksPreloaded`/`_tokenTicksPreloaded`/`_tokenProfileCache`（category），不经过本模块任何函数。
- `gmgnFilter` 对画像管线的裁剪发生在 `_collectTopHolders`（剔除 GMGN 用户）与 `gmgnExempt`（主导盘豁免强制 pass）；`_gmgnShareStats` 用全部正持仓者加权。

---

## 7. 离线 `scripts/build-wallet-profiles.cjs` 画像口径与表边界

### 7.1 参数与常量（L57-82）

| 项 | 值/解析 | 说明 |
|---|---|---|
| `--threshold` | `parseInt(arg('threshold','3'),10)`；`!Number.isFinite || <1` → throw `--threshold 非法: ...` | HF 门：`count >= THRESHOLD` |
| `--days` | `parseFloat`；非 null 时需有限且 `>0`，否则 throw | `sinceMs = Date.now() - DAYS*86400000`；窗过滤 `btMs < sinceMs` 跳过（等于保留） |
| `--dry-run` | 布尔 | 阶段4 后不写表/checkpoint，清 spill |
| `--resume` | 布尔 | 读 checkpoint gzip jsonl → 直接 upsert → 删 offline cache/checkpoint |
| `BUCKETS` | `64` | spill 桶数 |
| `SPILL_DIR` | `data/offline-cache/_spill` | 每桶 `bucket-XX.jsonl`（两位零填充） |
| `CKPT` | `data/offline-cache/_build_rows_checkpoint.jsonl.gz` | 行 JSON（含 address/data_through/computed_at/profile/updated_at） |
| `OFFLINE_CACHE` | `data/offline-cache/wallet_offline_profiles.jsonl.gz` | 完成后删除（TPA preload 旧缓存失效） |
| `TOKEN_BATCH` | `100` | token_profiles `.in()` 批 |
| `UPSERT_BATCH` | `200` | upsert 批 |
| `MAX_TOTAL_TICKS` | `20000000` | 每次遍历读者行数护栏（**先于过滤计数**；超出 throw） |
| `PROGRESS_EVERY` | `1000000` | 进度日志 |

### 7.2 口径函数

- `walletKey(t) = t.sender_address || t.trader_address`（L106-108；与 FA/TPA 消费侧同口径；sender 空/null 回落 trader）。
- `bucketOf(addr)`（L95-99）：
  ```js
  let h = 0;
  for (let i = 0; i < addr.length; i++) h = (h * 31 + addr.charCodeAt(i)) | 0;
  return Math.abs(h) % 64;
  ```
  - `|0` 32 位有符号回绕；`charCodeAt` 为 UTF-16 码元；`Math.abs(h)`（对 INT32_MIN 得 2147483648 再 `%64=0`）。实测：`0x0000…`→8、`0x1111…`→8、`0xaaaa…`→56、`0xffff…`→56、GMGN 路由 `0x1de460f3…`→9。Rust 用 `i32::wrapping_mul/add` 后 `((h as i64).abs() % 64) as usize`（等价）。
- `makeVisitor(sinceMs, onTick, label)`（L114-128）：`seen++`；`if (seen > 20000000) throw 护栏触发…`；`w = walletKey(t)`；`if (!w || !t.token_address || t.price_outlier) return;`（`price_outlier` 任意 truthy 即跳）；`btMs = new Date(t.block_time).getTime()`；`if (sinceMs != null && btMs < sinceMs) return;`；`onTick(t, btMs, w)`。**阶段1与阶段2各自独立计数/过滤**（活表在两遍之间新增行会进阶段2；`data_through` 按阶段2实际消费 ticks 的 max bt 算，L307-314——若用阶段1 maxBt 会落后导致 TPA 增量重复计算）。
- `fetchTokenProfiles(client, tokens)`（L136-154）：每批 100 查 `token_profiles` 列 `token_address,category,profile`；`queryWithRetry` 重试（默认 6 次，退避 1/2/4/8/16s）；`!map.has` 才 set（同 token 取首行）；最后对全部请求 token 补 `null`（miss）；`normalizeTokenProfileRow` L156-165：`category = r.category || p.category || null`；`flashCrashPeriod = p.flash_crash_period || null`；`violentCrashBlocks = p.violent_crash_blocks || []`；`firstTickTime = ftRaw != null ? (typeof ftRaw==='string' ? Date.parse(ftRaw) : ftRaw) : null`（非法串 → NaN → falsy → bad_buy 跳过）。
- `upsertProfiles`（L168-182）：`wallet_offline_profiles.upsert(batch, {onConflict:'address'})`，批 200，`queryWithRetry` 默认 6 次。
- `writeCheckpoint`：generator 逐行 `JSON.stringify(r)+'\n'` → gzip 流式写。

### 7.3 四阶段主流程（L200-354）

1. **阶段1 count（L220-238）**：`GlobalTickCache.forEachTick` 流式读全表（id 游标）→ visitor 过滤后 `walletStat[w].count++`；输出 `[阶段1] ${source} ${rows} 行 / ${(walletStat.size/10000).toFixed(1)} 万 wallet / HF(count≥${THRESHOLD})=${hfSet.size} / ${s}s`（**被 `parse.js` 正则锚定**）；`hfSet = count >= THRESHOLD`。
2. **阶段2 spill（L240-282）**：二次遍历（同 visitor 过滤）；`if (!hfSet.has(w)) return;` `allTokens.add(t.token_address)`；写紧凑数组 JSON 行到 `bucket-XX.jsonl`：`[t.token_address, t.bnb_amount, t.price_usd, t.trade_type, t.block_time, t.block_number, w]`（7 列，末位 wallet）；每页尾 `drainBuckets()`（桶 `writableLength > 4MB` 等待 `drain`；`spillErr` fail-loud）；flush 全部桶；输出 `[阶段2] ${source} ${rows} 行 / HF ticks spill ${(bytes/1048576).toFixed(1)}MB / tokens=${allTokens.size} / ${s}s`（`parse.js` 未锚定阶段2，仅人工可观测）。
3. **阶段3 token_profiles（L284-290）**：`fetchTokenProfiles` 预查 `allTokens`；输出 `[阶段3] ${allTokens.size} token → 有分类行 ${tpHit}（${pct}%）/ ${s}s`（parse 正则锚定前两数）。
4. **阶段4 逐桶 build（L292-333）**：对 b=0..63 逐桶读 jsonl → `byWallet` 分组（保留行序）；对每个 `[addr, ticks]`：
   - `maxBt = max(new Date(tk.block_time).getTime())`（初值 0；全部非法 → 0 → `data_through` 1970-01-01）；
   - `profile = buildProfileFromTicks(ticks, tpMap, { asOfMs: null })`（离线全历史，`badAction` 恒 false；largeTrade 默认 1.0）；
   - 挂载：`profile.lowLevelBadAction = computeLowLevelBadAction(ticks, tpMap)`、`profile.goodAction = computeGoodAction(ticks, tpMap)`、`profile.tinyLevelBadAction = computeTinyLevelBadAction(ticks, tpMap)`（默认 config，enabled true）；
   - `nowIso = new Date().toISOString()`；push 行 `{ address: addr, data_through: new Date(maxBt).toISOString(), computed_at: nowIso, profile, updated_at: nowIso }`；
   - 处理完桶后 `fs.rmSync(bucketPaths[b])`（progressive free）；日志 `桶 X/64 完成（rows=...）`、`[阶段4] ${rows.length} 个 HF 钱包 profile / ${s}s`（parse 正则锚定行数）。
5. **dry-run（L340-345）**：清 SPILL_DIR，日志 `[dry-run] 完成：HF=${rows.length}，未写表、未写 checkpoint`，退出。
6. **阶段5（L347-353）**：`writeCheckpoint(rows)` → `upsertProfiles` → 删 `OFFLINE_CACHE`、`CKPT`、`SPILL_DIR` → 输出 `=== 完成 === upsert ${rows.length} 行（threshold=${THRESHOLD} days=${...}）/ offline cache 已失效 / checkpoint + spill 已清理`（parse 正则 `=== 完成 === upsert (\d+) 行` 锚定）。
- 输出协议（被 `scripts/daily-model-update/lib/parse.js` L57-72 正则锚定，改文案须同步 `_test_daily_parse_summary.cjs`）：阶段1来源/行数/HF 数、阶段3 token 数/命中数、阶段4 profile 数、完成 upsert 数。
- 数据面：`GlobalTickCache.forEachTick` MISS（无文件/损坏/columnsTag 漂移/DB 空/DB 比 cache 旧）全量拉；FRESH（`dbMaxId === meta.maxId`）流式读；STALE（`dbMaxId > meta.maxId`）旧行透传 + 增量拉 `id > cachedMaxId` → 原子 rename + meta；读路径损坏删 cache 后 throw（本次中止不留半成品）。`fetchTicksPageAfter` 每次 1000、`id > afterId` 升序、sleep 200ms、重试 6 次；`fetchMaxTickId` 反取一条 `id desc limit 1`。CLI 层（文件/DB 适配）建议在 `richer-cli` 用 trait 注入 fs/DB/clock，纯函数（`bucketOf`/`walletKey`/归一/profile 构建）在 `richer-analysis`。

### 7.4 与「TA 离线画像」及三表的边界（不做 DB migration）

- **`wallet_offline_profiles`**（DDL `scripts/sql/create-wallet-offline-profiles.sql`）：`address TEXT PK, data_through TIMESTAMPTZ, computed_at TIMESTAMPTZ, profile JSONB, updated_at TIMESTAMPTZ` + 索引 `data_through` + `updated_at` 触发器 + service_role RLS。写入方仅 `build-wallet-profiles.cjs`；当前运行时消费者：`sniper-detector.js`（legacy preBuy 链，`SniperFlagCache.preloadAll`/查表 `address, profile`；按 `isSniperProfile` 阈值 `tokenCount>=100 ∧ medianHoldSeconds∈[0,300)` 或 `tc>=100 ∧ medianHoldSeconds==null ∧ sym<0.1 ∧ total>=40`，与 `wallet-scorer._isSniperLike`(300) 语义不同）；及 `scripts/tmp-*` 分析脚本。**TPA 服务已退役离线三路径/`mergeOfflineProfile` 导入**（`tpa-gate.js` L23-26/L55），仅保留 `build-wallet-profiles.cjs` 与离线表给 sniper-detector 等独立消费。本 spec 不做 DB migration；Rust CLI 产物 `profile` JSONB 须与 §2.3 29 键 + 三特性字段逐键同形（camelCase）；`mergeOfflineProfile` 纯函数仍须迁移并与 JS 行为对拍（虽现役 TPA 不调用）。
- **`gmgn_wallet_profiles`**（DDL `migrations/create_gmgn_wallet_profiles.sql`）：GMGN 30d 快照（`address PK（小写）, tags, created_at_sec, fund_from_address, stats_period, buy_count, sell_count, token_num, realized_profit, winrate, last_active_sec, native_balance_bnb, fetched_at, fetch_count`）；写入 `scripts/build-gmgn-wallet-profiles.cjs`（GMGN API + 近 N 天 ticks 活跃度排序）；消费方 `participant-profile.js`（BP 观察 `participantProfile`，见 `tpa-sell-gate.md` §3.6.6）、`factor-pre-buy-check.js`/`BuyPointCheckService`、`web-server.js`、`fresh-wallet-profiles.js` 等。**与 wallet-profile-builder/wallet-scorer 无数据流关系**（字段名/口径均不同）；不迁 DB、不并入本模块。
- **`token_profiles`**：离线 `build-token-profiles.cjs`（M3 CLI 范围）+ OPB（不迁）写入；本模块只消费调用方预查的 `category / flash_crash_period / first_tick_time / violent_crash_blocks`（归一见 §6.2/§7.2）。不迁 DB。
- 三观察特性字段属 `profile` JSONB 可选扩展（离线有、实时 `_packProfile` 无）；无独立表。

---

## 8. Q 段：边界、compaction 与 NaN/Infinity/-0 数值例（Node v23.4.0 实测）

> 探针：`/tmp/wallet_probe/probe*.cjs`（临时，不入库）；以下全部为 require 真实 JS 模块实测。所有 `NaN` 在 JSON 中会显示 `null`，下文中显式标 `NaN`/`$NaN`；`Infinity` 显式标注。

### Q1 Builder 基础 / 桶 / 持仓 / 意图聚合

| 例 | 输入 | 实测输出 |
|---|---|---|
| 桶边界 | `amountBucket(0.0003/0.0004/0.019/0.02/0.199/0.2/0.799/0.8)` | dust/tiny/tiny/small/small/medium/medium/big |
| per-token 桶 | A: buy0.0001、buy0.5、sell1.5；B: buy0.05 | `rawTotal=2, bucket.total=2, big=1(A max1.5), small=1(B max0.05), dust=0; totalBnb=2.0501; largeTradeCount=1; effectiveTradeCount=2; effectiveTokenCount=1; lowRatio=0.5; lowTinyRatio=0` |
| FIFO 平手 | A: sell0.5@+1000、buy0.5@0；B: buy0.5@0、sell0.5@0 | holdSecs=[0,1]；`avg=1, median=1`（上中位） |
| 偶数持有 | buy0.5@0→sell@10s；buy0.5@20s→sell@50s | `avg=20, median=30`（holdSecs=[10,30]） |
| 先卖后买/未平仓 | sell0.5@0、buy0.5@10s | 无配对：`avg=0, median=null` |
| 阈值 0.4 | buy/sell 0.3 | 不参与 hold 配对 |
| AVG 聚合 | 单 token 6 笔：buy0,buy4999,buy9999,buy14999,sell14999,buy14999（ms 相对 T0） | `aggregatedTradeCount=4, totalBnb=0.6, avgBnb=0.15`（稳定序 buys 先于 sells） |
| AVG 恰 5000 | buy@0、buy@5000 | `agg=2`；4999 → `agg=1` |
| 空 | `[]` | 全 0；`medianHoldSeconds:null, firstSeenMs:null, tier2Ratio:null` |
| 强制转换 | `'0.5'`/null/undefined/`-0`/NaN；`trade_type:'other'` bnb2 | `tickCount=6, totalBnb=2.5, buyCount=4, sellCount=1, largeTradeCount=1, effectiveTradeCount=2, avgBnb=0.8333333333333334, buckets.big=1` |

### Q2 bad_action / Tier2 / 中性 / 三特性

构造：`W=wash(firstTick=T0, peak=T0+100000, floor=T0+200000, vBlocks=[555])`、`N=high_mcap_wash(同)`、`G=quality(同)`；ticks：W buy0.1@T0、buy0.5@T0-1、buy0.5@T0+60000、sell0.02@peak、sell0.02@floor、sell0.6@peak-1@blk555、sell1.999@peak+10@blk555、sell2.0@peak+10@blk555、sell0.6@peak+10@'555'；N buy5@T0、sell5@peak；G buy5@T0、sell5@peak。实测：
`early=2, badBuy=1, badSell=5, crash=6, tier2=2(0.6@peak-1 + 1.999@peak+10), badCount14d=6, badAction=true, badBuyRatio=0.5, badSellRatio=0.8333333333333334, tier2Ratio=0.2(2/10), effectiveTradeCount=10, effectiveTokenCount=3, largeTradeCount=6`。
- 关键反证：`0.6@peak-1` 在闪崩段**之外**，但仍进 Tier2（2 笔之一）；`2.0` 不进 Tier2；字符串 block `'555'` 不进；N 中性类整体不计（含其 sell5 不进 crash/badSell、buy5 不进 early）。
- 无 `flashCrashPeriod`（仅 violentCrashBlocks）→ Tier2=0；非 wash（quality）→ Tier2=0；`firstTickTime=0` → early=0/badBuy=0；plain object tokenProfiles → 空 Map → early=0；`firstTickTime` ISO 字符串 → early=0。
- `mergeLowLevelBadAction({buy:{'0.6':{early:1,bad:1}},sell:{'1':{crash:2,bad:1}}}, {buy:{'0.6':{early:2,bad:0}},sell:{'1':{crash:1,bad:1}}})` → `{"buy":{"0.6":{"early":3,"crash":0,"bad":1}},"sell":{"1":{"early":0,"crash":3,"bad":2}}}`（双侧多出对侧键）。
- low-level 默认（W buys 0.6/1.0/0.2@T0+0/1/2；W sells 1.0/0.5/0.2@+1000/1001/1002；N 5）→ `{"buy":{"0.6":{"early":2,"bad":2}},"sell":{"1":{"crash":1,"bad":1}}}`；`[0.6,0.6]` 重复阈值单笔买 5 → `early:2,bad:2`；`enabled:false` → null；空阈值 → `{buy:{},sell:{}}`；buyBnbThresholds 非数组 → `{buy:{},sell:{}}`；plain object tpMap 生效。
- tiny 默认（同 ticks）→ `{"buy":{"0.2":{"early":3,"bad":3}},"sell":{"0.2":{"crash":3,"bad":3}}}`。
- good 默认（W buys 2、4；N buy5）→ `{"buy":{"2":{"early":2,"good":0,"goodBnb":0,"allBnb":6},"4":{"early":1,"good":0,"goodBnb":0,"allBnb":4}}}`（W=wash 非 good，故 good=0）。
- good 合并 → `buy['2']={early:3,good:1,goodBnb:2,allBnb:7}, buy['4']={early:1,good:1,goodBnb:4,allBnb:4}`；单侧缺失原样返回；双缺失 null。

### Q3 Compaction（离线+增量合并 / 64 桶 spill）

**40 tick 小样例**（A/B 两 token + 1 笔 wash 段卖；tps 含 A wash、B quality；split cut=18，prefix/suffix 均 `asOfMs:null`）：
- `mergeOfflineProfile(off, inc)` vs `buildProfileFromTicks(full)`：
  - `totalBnb`: full `7.099999999999995` vs merged `7.099999999999998`（**浮点加法分组差**，abs 3e-15；Rust/J S 逐位比较时须按容差或同序计算）；
  - `aggregatedTradeCount`: full 29 vs merged 30（跨切点同向 `<5s` 漏合并 1 组，注释已声明）；
  - `buckets`: 相同（`{total:2,dust:0,tiny:0,small:0,medium:2,big:0}`）；`medianHoldSeconds`: merged 20（取 offline）vs full 40；`tokenCount` 相同 2。
**401 tick 大样例**（3 token A/B/C；i=0..399，side sell 当 i%5=0 否则 buy，bnb 0.65 当 i%17=0、0.12 当 i%11=0、否则 0.03+i*0.0005 四舍五入 6 位；加一笔 A sell1.25@T0+20000@blk777；tps A=wash(peak T0+19000,floor T0+21000,vBlocks[777])、B=quality、C=high_mcap_wash）：
- full：`rawTotal=3, tickCount=401, totalBnb=65.36149999999994, agg=162, avgBnb=0.40346604938271563, buy=320, sell=81, large=1, eff=25, effTok=3, buckets={total:3,dust:0,tiny:0,small:0,medium:2,big:1}, avgHold=107, medHold=143, badCount=5, badBuy=3, badSell=2, early=5, crash=2, tier2=1, tier2Ratio=0.04, badBuyRatio=0.6, badSellRatio=1`。
- 二分合并差异：cut=200 → `totalBnb=65.36149999999998`，`agg=165`（full 162），`avgBnb=0.3961303030303029`；cut=137 → totalBnb `65.3615`，agg 165；cut=399 → agg 164；计数类 `badCount14d/badBuy/badSell/early/crash/tier2` 全部与 full 一致（5/3/2/5/2/1）。
- 4 段链式合并（100+100+100+101）：`tickCount=401, totalBnb=65.3615, agg=169, avgBnb=0.3867544378698225, badCount=5, tier2=1, buckets={total:3,dust:0,tiny:0,small:0,medium:3,big:0}（取第一段）, medHold=36（取第一段）, firstSeen=T0`。
- 结论：合并语义 =「标量累积精确可加（浮点顺序可能有末位差；agg 跨切点漏合并可累计）＋ offline 独占字段（buckets/dustRatio/lowRatio/lowTinyRatio/avgHold/medianHold/tokenCount/effectiveTokenCount）完全不更新」。Rust 若追求 JS 逐位一致，需按 JS 合并顺序做 f64 加法（offline 累加值 + inc 值）且 `totalBnb` 允许记录差异；fixture 应同时锁 `bad*`/`tickCount`/`buyCount` 等无歧义字段与既知差异字段。
- **64 桶 spill 哈希**：`bucketOf` 样本见 §7.2；1000 个合成地址（`0x` + 16 进制补零）分布覆盖全部 64 桶（每桶 4~27 个，`min=4,max=27`）；桶处理顺序 0..63 不影响每钱包 profile 结果（同桶内按行序分组；`byWallet` 插入序按桶内首行，产出 rows 顺序=桶序遍历；upsert 键 address 无序要求）。

### Q4 Scorer 曲线 / cap / zhuang / 聚合

- vol 曲线（avg=0）：`0.2→0, 0.4→0, 1.2→0.415, 4→0.869, 12→1.284, 40→1.738, 80→2, 100→2`；avg 曲线（vol 满）：`0.02→0, 0.04→0, 0.2→0.699, 0.4→1, 0.8→1.301, 2→1.699, 4→2, 8→2`。
- 底座 `mkProfile()`（total 80/avg 4/buy10/sell10/60 eff/large 10/无 bad）= 4.25：`volume.raw=80, volume.score=2, avg.raw=4, avg.score=2, bad.exempt=true, bad.raw=0, bad.score=0, totalBeforeCap=4.25, hold={raw:null,score:0.25,flat:true}, lowVolumeCap={applied:false,ceiling:null,threshold:4,totalBnb:80}, tier2Penalty={applied:false,ratio:null,count:0,ratioFactor:null,countFactor:null}, badActionByHumanCap={applied:false,ceiling:0.5,address:null,loaded:false,sniperExempt:false}, maliciousCap={applied:false,capValue:null,reason:null,side:null,effBadRatio:0,totalCand:0,totalBad:0,buyRatio:0,sellRatio:0,earlyLargeBuyCount:0,crashLargeSellCount:0,incidentalExempt:false,incidentalExemptDetail:null}, lowLevelCap={applied:false,llEff:null,...ceiling:0.4}, tinyLevelCap={applied:false,...,ceiling:null}, lltlExtCap={applied:false,...,ceiling:null}`；`score:4.25, approx:false, fallback:false, version:'v1', strategy:'v1'`。
- 恶意 cap：锚点表见 §5.6（base 4.25 下 `0.45→3.2`、`0.5→2.933`、`0.6→2.4`、`0.7→1.6`、`0.8→0.8`、`0.9→0.533`、`0.95→0.4`、`1.0→0.24`）；`0.4499→null`（cap 不触发 4.25）。
- 两侧独立反证（单测）：`badBuy 3/10 + badSell 10/10` → `effBadRatio=1.0`（合并口径 13/20=0.65 会只压 2.2），`totalCand=20, totalBad=13, side:'sell'`，score 0.24；`badBuy 1/100 + badSell 5/10` → eff 0.5（不稀释），score 2.933；字段 `badBuyRatio:0` 与计数矛盾时按计数（6/10=0.6 → 2.4）；平手 side='buy'。
- 大户偶发豁免：`tok400+bnb50+eff60+脏度1/60` + `badBuy 7/10`（eff 0.7<0.8）→ `incidentalExempt:true, reason:'incidental_exempt', applied:false`；`incidentalExemptDetail={tokenCount:400,totalBnb:50,effectiveTradeCount:60,overallBadRatio:0.0167,badCount14d:1,badBuyCount:7,badSellCount:0,effBadRatio:0.7,totalCand:10,totalBad:7}`。标准底座（avgBnb=4）vol(50)=1.823+avg2+hold0.25 → `score=4.073`（单测锚；若 avgBnb=0 则 1.823+0+0.25=2.073，probe2 实测）。边界：脏度 30/1000=0.03 豁免 true / 31/1000 false；eff 0.7999 豁免 / 0.8 不；tok 399、bnb 39.99、eff 49 均不豁免；`effBadRatio=0.9` 即使整体脏度 ≤0.03 不豁免（applied true 0.533）。
- lowVol（默认底座 avgBnb=4）：`totalBnb 2 → lowVolumeCap.ceiling=2.114（raw 2.114285714）→ score 2.114`；`1.2 → 2.0`；`4 → null/applied false`；min 语义：`totalBnb 2 + bad 10/10 → malicious 0.24 < 2.114 → 0.24`；`-5`（avg=0 时）→ vol 0、base 0.25，ceiling 1.6 未压。
- Tier2：ratio 0.05→4.25×0.92=3.91（factor 0.92）；0.3→`4.25*0.55=2.3375000000000004` → **2.338**；0.5→1.7；0.049 不压；count 10（ratio 0.03）→4.25×0.90=3.825；count 9 不压；ratio 0.01+count 20 不压；ratio 0.05+count 20 → 3.206（双乘）；`ratio 1.0/1.1 → factor 0.30`；`ratio null` 两因子 null；`ratio -1` 不衰减。
- ll/tl/ext（详见 §5.7）：ll 命中 `{buy:{'0.6':{early:5,bad:5}}}` → score 0.4（applied, ceiling 0.4）；键 `'0.5'` 不读 → 4.25；tl `15/13` → tlEff 0.8667 → ceiling 1.1；tlCand 9 不压；tl NaN → `NaN>=0.8` false → 不压；ll 大户豁免（tok400+bnb50+eff60+脏度0）→ 4.073；基线已 cap 0.24 时 ll 不重复压（0.24）。lltlExt 见 §5.7 实测。
- lowFloat：`walletHoldingPct=5<12` → 压 2.0、penalized true、reason low_float；`12` 不罚；`null` 不罚；NaN 不罚；字符串 `'5'` 命中；-1 命中；`prev.totalScore=1.5` 不压（≤2.0 不标 penalized）；`prev.totalScore=null` 透传（仍算 hit）；`prev=null` 抛 TypeError。
- human cap：Set 含 `'0xAA'`：`address:'0xaa'` 不命中；`'0xAA'` 总 4.25 → 0.5 applied；总 0.25 ≤0.5 不 applied；tc 300 → sniperExempt true 不压；tc300+isCreator → 压 0.5（creator 取消 sniper 否决）；空 Set → `loaded:true`；null → `loaded:false`。
- classifyHolder：见 §5.12 边界表；`buckets:{total:10,big:3}` → neutral（0.3 严格不 >0.3）；`earlyLargeBuyCount:0.3,buyCount:1` → zhuang（0.3>=0.3）。
- computeZhuangRetail 标准样例：`{retailPct:0, newWalletPct:22.22, zhuangPct:33.33, neutralPct:44.44, zhuangDustPct:33.33, zhuangBigPct:0, ratio:3000, balance:0, holderCount:3, zhuangScore:2, retailScore:null, newWalletScore:1, neutralScore:4, minZR:null, gapZR:null, zhuangScoredCount:1, retailScoredCount:0, newWalletScoredCount:1, neutralScoredCount:1}`（含 `score:null` 跳过；加 retail 50/3 → `ratio=(30+20)/50=1.0, minZR=2, gapZR=-1`，单测锚）。
- computeZhuangRetailRatio：`null→null`；`{}`→null；`{holderCount:2,retailPct:0,zhuangPct:0,newWalletPct:0}` → **Infinity**（`retail>0` false；JSON 序列化显示为 null）；`{holderCount:1,retailPct:NaN,zhuangPct:5,newWalletPct:0}` → Infinity（`retail=NaN`，`NaN>0` false）；字符串 `'10'/'5'/'5'` → `'5'+'5'='55'`，`'55'/10=5.5`。
- aggregate：标准 `[{A fp60 score4},{B fp40 score1}]` all → `{totalScore:2.8,totalScoreAll:2.8,totalScoreTopN:2.8,penalized:false,lowFloat:{walletHoldingPct:50,hit:false},topN:[{A,4,60},{B,1,40}]}`；topN=1/top 模式（含 tie 稳定）取首项；score NaN → totalScore NaN、totalScoreTopN 0；floatPct NaN 排序按 0 且不进 all；`walletScore={}` → slice 全量、mode all；`topN:-1` → topN 空、totalScoreTopN 0；`walletScore=null` → `Cannot read properties of null (reading 'topN')`（在 totalScoreAll 循环后）。
- scoreTokenFromHolders：`profiles A(4.25)/B(0.25)/C(creator,realtime,tc1→1.5)/D(realtime tc5→0.25)/E(creator,offline tc1→0.25)`；C breakdown 带 `creatorNewNeutral:true`，无 `newWalletNeutral`；`source:'offline'` 不抬；`walletScore:{strategy:'v1',topN:20,topNMode:'all'}` 输出 `scorerVersion:'v1'` 等；对 `floatPct` 缺失的 profile，`aggregateTokenScore` 的 totalScoreAll=0（topN 行仍带 score；`floatPct` key 存在但 undefined）；THESIS 回归：burner `tokenCount:0,rawTotal:0,source:realtime` 得原始 0.25，agg totalScore <2.2；creator + fallbackScore 1.0 → score 1.5（breakdown 保留 fallback 键 + `creatorNewNeutral`+`scoreBefore:1`，fallbackCount 1）。

### Q5 NaN / Infinity / -0 / 类型强制矩阵

| 表达式/入口 | 输入 | 实测 |
|---|---|---|
| `buildProfileFromTicks` `block_time:undefined` 首行 + 有效次行 | — | `firstSeenMs` 实际 NaN（JSON null） |
| 同 token 买卖 `block_time:'bad'` | — | `avgHoldSeconds=NaN`、`medianHoldSeconds=NaN`、`firstSeenMs=NaN`（JSON 全 null） |
| `amountBucket(NaN)` / `(Infinity)` / `(-Infinity)` / `(-0)` | — | `'big'` / `'big'` / `'dust'` / `'dust'` |
| `mergeOfflineProfile` offline `totalBnb:'2'` inc `'3'` | — | `totalBnb:"23"`（字符串拼接）、`avgBnb:11.5` |
| `mergeOfflineProfile` 冻结/缺字段 | — | 冻结抛 TypeError（写 tier2 缺省）；缺字段输出 undefined（JSON 省略） |
| `minIgnoreNull(NaN, T0)` | — | NaN；`minIgnoreNull('10','9')='10'` |
| `scoreProfile` `totalBnb:'80'` | — | 抛 `totalBnb.toFixed is not a function`（`_volumeScore` 比较后 `Number(totalBnb.toFixed(4))`） |
| `scoreProfile` `totalBnb:NaN` | — | `||0` → 0；vol 0、lowVol ceiling 1.6、score 0.25 |
| `scoreProfile` `totalBnb:Infinity` | — | vol 2、lowVol ceiling null、`volume.raw:Infinity`（JSON null）、score 2.25 |
| `scoreProfile` `avgBnb:-1` / `NaN` / `Infinity` / `-0` | — | avg 维度分 0 / 0（`||0`）/ 2 / 0 |
| `scoreProfile` `earlyLargeBuyCount:NaN,badBuyCount:1` | — | early `||0`→0 → hasDenom false、exempt true、totalBad 1、无 cap |
| `scoreProfile` `badBuyCount:Infinity,earlyLargeBuyCount:Infinity` | — | buyRatio NaN、hasDenom true、`effBadRatio=NaN`、`_maliciousCeiling(NaN)` 兜底 **0.24**、applied true、reason `'ramp'`、side `'sell'` |
| `scoreProfile` `badBuyCount:1,earlyLargeBuyCount:Infinity` | — | buyRatio 0、eff 0、无 cap |
| `scoreProfile` Tier2 `ratio:NaN,count:3` | — | ratioFactor 兜底 **0.30**，applied true |
| `scoreProfile` Tier2 `ratio:0.5,count:NaN` | — | countFactor 兜底 **0.55**，applied true |
| `scoreProfile` `tinyLevelBadAction` 计数 NaN | — | `tlCand` NaN → `NaN>=10` false → 不压（不 applied；满底座 4.25 保持 4.25） |
| `scoreProfile` `totalBnb:Infinity` + `volume.raw` | — | JSON 序列化 null；Rust fixture 用 `$jsNumber:"Infinity"` |
| `scoreV1` `fallbackScore:'3'` | — | 抛 `p.fallbackScore.toFixed is not a function` |
| `scoreProfile` opts `params.lowFloat:{walletHoldingPctThresh:50}`（缺 penaltyCeiling） | — | hit true 但 `3 > undefined` false → 不压 |
| `scoreProfile` opts `params.tier2:{ratioThreshold:0.01}`（缺 anchors） | tier2Ratio 0.05 | 抛 `Cannot read properties of undefined (reading '0')` |
| `computeZhuangRetail` 含 `{floatPct:'40',score:'4'}` / `score:null` / `null` 项 | — | 字符串转数参与；null 项跳过；score 0 计入 |
| `applyLowFloatPenalty` `walletHoldingPct:NaN` / `'5'` / -1 | — | 不命中 / 命中 / 命中 |
| `aggregateTokenScore` score NaN | — | totalScore NaN；totalScoreTopN 0（`t.score||0`） |
| `scoreTokenFromHolders` `walletScore:null` | — | 抛 `Cannot read properties of null (reading 'strategy')` |
| `toFixed` 边界 | `2.3375.toFixed(3)` / `0.12345.toFixed(3)` / `0.49999999999999994.toFixed(3)` / `-0.5.toFixed(3)` | `"2.337"` / `"0.123"` / `"0.500"` / `"-0.500"`（半入按二进制精确值；必须走 `jsnum`） |
| `-0` 输出 | JSON `String(-0)='0'`；`-0 || 0`→`+0`；`Math.max(0,-0)=+0` | fixture 用 `$jsNumber:"-0"` 时须 `Object.is` |

### Q6 键序与展示数值

- `buildProfileFromTicks` 29 键顺序见 §2.3；`mergeOfflineProfile` 29 键顺序：`rawTotal, tokenCount, effectiveTokenCount, tickCount, totalBnb, aggregatedTradeCount, avgBnb, buyCount, sellCount, largeTradeCount, effectiveTradeCount, buckets, dustRatio, lowRatio, lowTinyRatio, avgHoldSeconds, medianHoldSeconds, firstSeenMs, badAction, badCount14d, badBuyCount, badSellCount, earlyLargeBuyCount, crashLargeSellCount, badBuyRatio, badSellRatio, badRatio, tier2CrashBlockSellCount, tier2Ratio`。
- `scoreProfile` top-level/breakdown 键序见 §2.4/§5.11；`computeZhuangRetail` 19 键顺序见 §5.13；`scoreTokenFromHolders` 14 键顺序：`totalScore, totalScoreAll, totalScoreTopN, penalized, penaltyReason, lowFloat, topN, scorerVersion, strategy, topNMode, holderCount, scoredHolderCount, sampleApproxCount, fallbackCount`（前段是 `aggregateTokenScore` 的 7 键 + 后段 7 键）。
- `_packProfile` 30 键顺序见 §6.5；`_normalizeTokenProfile` 6 键（`category, flashCrashPeriod, violentCrashBlocks, firstTickTime, classifiedAtMs, categoryVisibleAtMs`）；离线 `normalizeTokenProfileRow` 4 键（无后两）。
- `_buildHoldingFactors` 实测：`totalSupply=1e9, buy=50000, sell=10000` → `TPAPre_walletHoldingPct = Number(((40000/1e9)*100).toFixed(2)) = Number("0.00") = 0`；`supply=0` → null。
- `_gmgnShareStats` 实测：net `{a:10,b:0,c:5}`, routed `{a:1}` → `{nonGmgnCount:1, gmgnUserPct:66.67}`；`posTotal>0` 仅算正持仓；缺 map → null；空 → `{nonGmgnCount:0, gmgnUserPct:0}`。
- `_collectTopHolders` 实测：net `{a:10,b:30,c:0,d:20}` → `[b30,d20,a10]`；gmgnFilter 开且 routed `{b:0.1}` → `[c20,a10]`（剔除 b）。

---

## 9. 停用依赖隔离与默认投影

| 依赖/模块 | 本 spec 侧是否读取 | 默认/隔离要求 |
|---|---|---|
| 叙事 `src/narrative/**`、`narrativeTriggerCondition`/`narrativeCallCondition` | **不读**（零引用） | 不迁；本模块无 narrative 字段投影 |
| Jev v1 检测链 / `JevClient` / LLM 题集 | **不读** | 不迁；TPA 门自身的 conviction 见 `tpa-sell-gate.md`（纯函数，无 LLM） |
| GMGN API / `gmgnPreBuy` / `gmgnWalletStats` / `gmgnEntryCheck` | **不读**（本模块无 GMGN API 调用） | 不迁；`tpa-gate` 的 `gmgnFilter` 是本地内存配置（缺省 `{enabled:false,exemptPct:60}`），非 API；`gmgnExempt` 在 `evaluateTpaGate` 强制 pass（缺省不触发） |
| `gmgn_wallet_profiles` 表 | **不读** | 独立表/调用链（participant-profile/BP/FA 探针/Web）；本模块只做表边界说明，不迁 DB；不参与 wallet profile/scorer |
| `wallet_offline_profiles` 表 | 离线脚本写；TPA/wallet-scorer 运行时**不读**（离线三路径已退役；`mergeOfflineProfile` 仅保留纯函数） | 表与 `build-wallet-profiles.cjs` 保留（`sniper-detector.js`/legacy preBuy 独立消费，按 Gate0 不迁 runtime）；不删表、不改 DDL |
| OPB `src/services/OnlineProfileBuilder.js` | `token_profiles` 的 `category/flash_crash_period/first_tick_time/violent_crash_blocks` 由离线 `build-token-profiles.cjs` 产生/或 OPB（不迁）产生；本模块只消费注入的 prefetch Map | Gate0：OPB 不迁；保留 `token_profiles` 读取（Web/TPA）；回测/实时 TPA 用缓存预热/按需查；分类缺行 → `null` → bad_action 整 token 不计（不报错） |
| legacy preBuy / `sniper-detector.js` / `EarlyParticipantCheckService.js` | 本模块不调用；`sniper-detector.js` 消费 `wallet_offline_profiles.profile` 与 `isSniperProfile`（阈值 100/300 秒） | 随 legacy preBuy 不迁（但 `wallet_offline_profiles` 产出格式须保持兼容，若未来启用） |
| `gang` 平台 | 不读 | 不迁；钱包画像跨平台全局无 platform 过滤（`build-wallet-profiles` / TPA DB 路径均无 platform 条件） |
| `bad_action_by_human`（`wallets.tags`） | `wallet-scorer` 模块级 Set + `loadBadActionByHumanSet`/`maybeRefresh` | 现网无 tags 数据且无生产调用方 → `Set=null` fail-open；Rust 须显式注入（`Option<&HashSet<String>>` 或状态），不默认加载 DB；`BacktestEngine` 不刷新（启动快照可复现） |
| `walletScore.enabled` / 多策略 | `STRATEGIES={v1}`；`v2` 未实现（注释预留） | `enabled` 仅 TPA 构造期决定是否传 params；`walletScore:null` 的 O-3 冲突见 §14 |
| `STRATEGIES`/`DEFAULT_PARAMS` 可变性 | 模块导出对象未冻结，测试可改 | Rust 用不可变常量；若需实验覆盖走 `paramsOverride`（浅合并语义须保留） |

---

## 10. 测试锚 / 基线状态 / 事故反证映射

| 测试文件 | 基线状态 | 锁定内容 | 缺口 |
|---|---|---|---|
| `test/_test_wallet_profile_builder.cjs`（390 行） | **103 passed / 0 failed** | 1) `amountBucket` 四边界两侧 + 常量锚；2) 基础统计 + per-token maxBnb 桶；3) bad_buy age [0,60s) / ≥0.1 / 恶意类 / good 只进分母 / 中性类跳过；4) 中性类；5) badAction24h 窗口与 asOfMs=null；6) bad_sell 闭区间/≥0.02；7) Tier2 区间与 flashCrashPeriod 守卫/非 wash 不判；8) FIFO hold（≥0.4/先卖跳过/未平仓/median floor/同刻 0/null）；9) AVG_AGG 同向 <5s、恰 5000 不合并、跨 token 不合并、空 ticks；10) mergeOfflineProfile 哨兵/空 offline 不 throw/标量累加/双算 avg/firstSeen min/tier2 降级；11) tokenProfiles=null 不 crash | 未测：冻结 offline 抛错、字符串拼接、effectiveTokenCount、maxPrice、NaN 时间/首行 NaN、Tier2 段外计数、`firstTickTime=0`、plain object tpMap、`asOfMs=0`、opts 0 覆盖、minIgnoreNull 字符串/NaN |
| `test/_test_wallet_scorer.cjs`（649 行） | **214 passed / 0 failed** | 1) DEFAULT_PARAMS 全锚点；2) vol/avg 曲线、hold flat、bad 恒 0、badExempt；3) fallback 3.2；4) 恶意 cap 阶梯/两侧独立/预计算比率不进链/候选不足/平手；5) 大户偶发豁免 5 组反例；6) lowVol 锚点/min；7) Tier2 ratio/count/双乘/门；8) human cap（注入后还原）+ sniper/creator/空；9) ll/tl（badExempt 补充）；10) classifyHolder 四桶/边界/sniper/creator；11) computeZhuangRetail/Ratio（含 Infinity）；12) aggregate all/top/score null/lowFloat/creator 1.5/2.2 已删/THESIS；未知策略 throw | 未测：lltlExtended（params 路径）、params 浅合并缺子键抛错、NaN/Infinity/-0 全部、字符串 totalBnb/fallbackScore 抛错、applyLowFloatPenalty prev=null、walletScore=null、topN undefined/-1/负 floatPct/tie、scoreProfile opts=null、human cap 地址大小写、computeZhuangRetailRatio NaN/字符串 |
| `test/_test_tpa_gate.cjs`（424 行） | **29 通过 / 0 失败** | A 纯函数核（线/恰线/∞/null/gmgnExempt/不变式/五态/快照 21 旧键）；B 缓冲/索引（wallet 口径/trim 幂等/非法 retain fail-fast/setIndex 空回 null）；C 注入后零 DB 反证 + evaluate 端到端（C2/C3）；D evaluate 语义（insufficient/fail/gmgnExempt/conviction 默认/D4b 回退/D5 top5）；E 门层集成形状（category/链序/惰性/首位拒/fail-open/policy 源码锁/行 label） | 未测：缓存 TTL 精确边界（负差命中/200000 清表）、`_packProfile` 高频置空、`_normalizeTokenProfile` 非法时间 NaN、`_buildProfileFromTicks` `alignClassifiedAsOf`、DB 拉取形状（单测只测内存路径/FAKE_CLIENT 反证）、`walletScore:null`（在 `tpa-sell-gate.md` O-3 记录） |
| `test/_test_daily_parse_summary.cjs` | 既有绿（未在本轮重跑） | 锚定 `build-wallet-profiles.cjs` 阶段行文案协议 `parseWalletProfilesRun` | — |
| `test/_test_sniper_cache_probe.cjs` / `_test_sniper_factor.cjs` | 既有（legacy preBuy 面） | sniper-detector 对 `wallet_offline_profiles` 的消费（不属本 spec 迁移面） | — |

**事故反证（须在 Rust 单测/ fixture 保留）**：
- T266 事故（2026-11-30）：回放 tick 只带 `timestamp` 无 `block_time` → 钱包画像 as-of 截窗/age 判定全 NaN 静默过滤 → 画像残缺（`tpa-gate.js` L427-431 注）。Rust fixture 必须含「缺 `block_time` 行被截窗滤除」与「`block_time` 非法串 NaN」两例；并锁 `setWalletTicksIndex` 告警计数不改写行。
- T266 两侧独立取大（buy 稀释 sell 事故现场）：见 Q4 反证（sell 10/10 + buy 3/10 → eff 1.0 而非 0.65）。
- T266 阈值重定：bad_buy 0.1/60s、bad_sell 0.02；Tier2 上界独立 2.0。
- `firstTickTime` 滞后负 age（母版 ZRKYz 案）：age<0 必须排除（builder L213-215 注释；单测 3 的 T0-20s 行）。
- 大户偶发规则收紧 400/40/50/3%/0.8（T266 校准 61d079ed）：单测 5 五组反例。
- 高价快进快出无 hold 惩罚（2026-08-19 用户裁定）：hold flat 0.25，`medianHoldSeconds` 仅展示/classifyHolder sniper 否决；不要恢复 holdShort cap。
- BSC 新钱包 2.2 中性分已删（2026-11-30 用户裁定）：非 creator 新钱包维持原始分（单测 12 p1-p5/THESIS）。

---

## 11. Fixture 需求（零 DB / 注入 tick；建议 `rust/fixtures/analysis/wallet-profile-scoring.json`）

编码沿用 core 约定：缺失键≠null；`NaN/±Infinity/-0/undefined` 用 `$jsNumber`/`$jsUndefined` 单键对象；抛错用 `$jsThrow`（精确 message）；数组顺序敏感；对象键序无关；浮点 abs/rel ≤ 1e-9（`toFixed` 结果字符串/数值须逐位）。

| # | fixture id（建议） | 操作 | 覆盖输入 / 期望 |
|---:|---|---|---|
| 1 | `wallet-profile-builder-basic-001` | `buildProfileFromTicks` | 空 ticks；单测 2 的桶/基础统计；FIFO（含平手/先卖/未平仓/偶数中位/同刻 0）；AVG（4999/5000/方向切换/跨 token/buys 先于 sells 6 笔 q1）；`firstSeenMs`；`opts` 覆盖（large/effective/recent=0/asOfMs=0） |
| 2 | `wallet-profile-builder-bad-action-001` | `buildProfileFromTicks` | 单测 3/4/5/6/7 + Q2 全表（age 0/59999/60000/-1、bnb 0.099/0.1、peak/floor±1、0.019/0.02、Tier2 0.6/1.999/2.0/0.5/段外/字符串 block/null block/非 wash/无 flashCrashPeriod、中性类、firstTickTime=0/ISO/NaN、asOf 窗口、24h 窗外） |
| 3 | `wallet-profile-builder-merge-001` | `mergeOfflineProfile` | 单测 10 全量 + 哨兵 throw（`$jsThrow` 精确文案）+ 空 offline 不 throw + 缺字段 undefined 省略/显式编码 + 冻结 offline TypeError + 字符串拼接 + tier2 缺失降级 + 首/末 null + badAction OR + 比率重算 |
| 4 | `wallet-profile-builder-edges-001` | `buildProfileFromTicks` / `amountBucket` / `minIgnoreNull` | Q5 builder 行：block_time null/undefined/非法串/纯数字串、NaN/Infinity/-0、非 buy/sell、`tokenProfiles` plain object/null、`ticks` 含 null 行 `$jsThrow`、`opts=null` `$jsThrow` |
| 5 | `wallet-compaction-spill-001` | `mergeOfflineProfile` + `bucketOf` | Q3 40-tick 与 401-tick 两样例（full/二分/4 段合并各字段；已知差异字段单列） + bucketOf 哈希 5 址 + 1000 址 64 桶分布断言 |
| 6 | `wallet-observable-actions-001` | `computeLowLevelBadAction` / `computeTinyLevelBadAction` / `computeGoodAction` / `merge*` | §4/Q2：默认配置阈值/键、中性跳过、firstTickTime 0/ISO、dup 阈值双计、非数组阈值、空阈值、enabled=false→null、plain object tpMap、merge 单侧/双缺失/双侧键不对称、good goodBnb/allBnb 累加与 merge |
| 7 | `wallet-scorer-params-001` | `DEFAULT_PARAMS` + `scoreProfile` | DEFAULT_PARAMS 完整 JSON 逐键（未冻结 jsOnly）/曲线锚点（vol/avg 表）/`STRATEGIES` keys/未知策略 `$jsThrow`/opts=null、profile=null `$jsThrow`/浅合并（tier2 partial 抛错、lowFloat partial、holdFlatScore 覆盖） |
| 8 | `wallet-scorer-caps-001` | `scoreProfile` | fallback 3.2；恶意 cap 锚点全表 0.4499/0.45/0.5/0.6/0.65/0.7/0.765/0.8/0.9/0.95/1.0/1.1；两侧独立反证；incidental 边界 0.03/0.0301/0.8/0.7999/399/39.99/49；lowVol 0/0.6/1.2/2/4/负/Inf；Tier2 全锚点/双乘/NaN；ll/tl（含 NaN、大户豁免、已 cap）；lltlExtended（开/关/partial/守卫）；human cap（Set 注入/恢复、大小写、sniper、creator、total≤0.5、空集）；breakdown 全字段/键序/舍入 |
| 9 | `wallet-scorer-zhuang-001` | `classifyHolderDetail` / `zhuangSubtype` / `computeZhuangRetail` / `computeZhuangRetailRatio` / `applyLowFloatPenalty` / `isSniperLikeProfile` | §5.12-5.14 全部边界（四桶优先级/恰线/buckets total 0/null/缺；人工标注覆盖；空/字符串/NaN；标准样例与加 retail；ratio Infinity/NaN/字符串；lowFloat 12 恰线/NaN/字符串/-1/prev null 抛错/totalScore null 透传） |
| 10 | `wallet-scorer-aggregate-001` | `aggregateTokenScore` / `scoreTokenFromHolders` | all/top/tie 稳定/topN undefined/0/-1/负 floatPct/NaN score/floatPct/Infinity；lowFloat 命中/未命中；creator 1.5（realtime/tc≤1/<1.5、fallback 抬升、offline 不抬、tc>1 不抬）；BSC 2.2 已删（THESIS 形状）；scoreTokenFromHolders 空数组/缺 walletScore/undefined 抛错/null 抛错；输出 14 键 |
| 11 | `wallet-tpa-profile-interface-001` | `TpaGateService` 纯/桩接口（零 DB，`_getClient` 抛错） | `_normalizeTokenProfile`（null/空 category 回落/ISO/非法串 NaN/缺键）；`_packProfile`（空/高频 200 vs 199/字段回落/source/dataThroughMs/30 键）；`_buildProfileFromTicks` 用缓存 Map（cachedOnly）+ alignClassifiedAsOf（可见>asOf/null、NaN 保留、asOf=0 跳过）；`setWalletTicksIndex` 形状/告警计数/空回 null；`ingestWalletTick`/`trimWalletTicksBuffer`（timestamp 优先/闭界/空钱包删除/起点单调/幂等/非法 retain 抛错）；`_buildHoldingFactors`；`_fetchWalletTicksBatch` 内存窗口开区间（4 端点）；`_computeFloatStats`；`_gmgnShareStats`/`_collectTopHolders`；缓存 TTL（diff<ttl、负差命中、ttl=0、200000 清表——可用小 cap 注入或源码锁） |
| 12 | `wallet-profile-builder-nan-hooks-001` | builder+scorer 联合 Q5 表 | 全部 NaN/Infinity/-0/字符串强制行；`$jsNumber`/`$jsUndefined` 输出编码 |

- fixture 输入只放 tick 行/`tokenProfiles`（由测试构造 Map 或编码成 `$jsMap`）/opts；**不连 DB、不读文件、不取 `Date.now`**；`computed_at`/`updated_at` 不进入纯 fixture（CLI 测试注入固定 clock）。
- 三观察特性 fixture 与 scorer fixture 可共用同一 profile 样本（离线产物形状），但须显式标注 `_packProfile` 后会丢失 ll/tl/good 字段。

---

## 12. Rust 模块 / 切片建议

### 12.1 模块布局

```
richer-analysis/src/wallet/
  mod.rs                 // 导出 + 版本/名称常量；HIGH_FREQ_THRESHOLD（暂此，见 O-2）
  constants.rs           // DUST/TINY/LARGE/MEDIUM/HOLD_PAIR/AVG_AGG_GAP/BAD_* / TIER2_* / DEFAULT_PARAMS 全量
  profile_builder.rs     // amountBucket/minIgnoreNull/buildProfileFromTicks/mergeOfflineProfile（Profile 29 字段模型）
  observable.rs          // computeLowLevelBadAction/computeTinyLevelBadAction/computeGoodAction + merge*
  scorer.rs              // _avgBnbScore/_volumeScore/_maliciousCeiling/_interpLinear/_lowVolumeCeiling/_tier2* / scoreV1 / applyLowFloatPenalty
  classifier.rs          // _bucketTotal/_zhuangDims/_isSniperLike/classifyHolderDetail/classifyHolder/zhuangSubtype/computeZhuangRetail/computeZhuangRetailRatio
  aggregate.rs           // scoreProfile/aggregateTokenScore/scoreTokenFromHolders/BadActionByHumanConfig
  tpa_profile.rs         // _normalizeTokenProfile/_packProfile/_buildProfileFromTicks wrapper/ProfileCache/TickIndex buffer(wallet+token)/_buildHoldingFactors/_gmgnShareStats/topHolders
  types.rs               // TickRow, TokenProfileMeta, Profile, ScoreResult, ScoreBreakdown, ZhuangRetail, AggResult, BadActionByHumanState
richer-cli/src/
  wallet_profiles.rs     // build-wallet-profiles 编排：args/visitor/bucketOf/GlobalTickCache 适配/阶段1-5/输出协议
richer-core/src/
  wallet_category.rs?    // HIGH_FREQ_THRESHOLD=200（可选；由 Lead 裁 O-2）
```

- 依赖：`richer-core::{jsnum (to_fixed/to_fixed_to_f64/round/log10/number_to_string/truthiness), js_date (parse_to_ms), js_value}`；`serde`、`indexmap`（Map 插入序）、`tracing`（日志/协议行，CLI 输出文本逐字）。`richer-analysis` 内部 `wallet` 不依赖 `tpa-gate` 主判定（tpa 主模块反向调用 wallet）。
- JS 数值适配：所有 `Number(x.toFixed(n))` 走 `jsnum::to_fixed_to_f64`；`Math.round` 走 `jsnum::round`；`Math.log10` 走 `jsnum` 的 JS 兼容实现（若 `toFixed(3)` 边界有分歧，须以 Node 录制值逐例对拍）；`+` 字符串拼接/`||0` 等仅当 fixture 含异常类型时用 `JsValue` 适配层，正常 typed 路径用 `f64`（但必须在 Value 入口保留 JS 强制转换语义，不能对字符串静默 parse 成数而跳过 `.toFixed` 抛错——见 O-6）。
- 字符串/键序：结构体用 serde 固定字段名（camelCase 键），`Profile`/`ScoreResult` 序列化键序按 §2.3/§5.11 固定（`Vec` 或 struct 字段序）；`buckets` 字段序 `total,dust,tiny,small,medium,big`。
- 稳定排序：`slice::sort_by`（稳定）；`IndexMap` 保存 `byToken`/`ledger` 插入序。
- 不可变常量：全部 `pub const`/`OnceLock`；`DEFAULT_PARAMS` 嵌套结构不暴露 `&mut`；`STRATEGIES` 仅 v1（未知策略返回 `Err` 文案 `[WalletScorer] unknown strategy: <name>`）。
- 纯函数签名建议：
  - `pub fn build_profile_from_ticks(ticks: &[TickRow], token_profiles: &IndexMap<String, TokenProfileMeta>, opts: ProfileOpts) -> Profile`（Value 入口另供 `$jsNumber` 异常值；`TickRow.block_time` 先经 `js_date::to_epoch_ms`）。
  - `pub fn merge_offline_profile(offline: &OfflineProfile, inc: &OfflineProfile) -> Result<MergedProfile, MergeError>`（纯返回，不改入参；哨兵错误文案逐字；冻结/字符串类型差异经 Value 层或 fixture 标 jsOnly/开放题 O-4）。
  - `pub fn score_profile(profile: &ProfileInput, opts: &ScoreOpts) -> Result<ScoreResult, ScoreError>`
  - `pub fn score_token_from_holders(profiles: &mut [ProfileInput], holding: &HoldingFactors, wallet_score: &WalletScoreCfg, params_override: Option<&ParamsOverride>, bad_human: Option<&HashSet<String>>) -> Result<TokenScoreSummary, ScoreError>`（显式传 bad_human，替代全局 Set；不依赖 Date）
  - `pub fn aggregate_token_score(...) -> AggResult`
  - `pub fn classify_holder_detail(p: &ProfileView, bad_human: Option<&HashSet<String>>) -> ClassifyDetail`
  - `pub fn compute_zhuang_retail(holders: &[ScoredHolder], bad_human: Option<&HashSet<String>>) -> ZhuangRetail`
  - `pub fn compute_low_level_bad_action(ticks: &[TickRow], tp: &TokenProfileLookup, cfg: &ObservableConfig) -> Option<ObservableAction>`
  - `ProfileCache::{lookup, insert}` 纯函数（显式 `as_of`, `ttl_ms`, `cap=200000`）；`WalletTickBuffer::{from_ticks, ingest, trim(now_ms), query_window(since_ms, as_of_ms)}` 纯数据结构。
  - DB/fs/clock 走 trait（`TickSource`, `TokenProfileSource`, `TokenProfileWriter`, `WalletProfileWriter`, `Clock`），由 `richer-cli`/`richer-engine`/M5 实现；`loadBadActionByHumanSet`/`maybeRefresh` 作为 trait 方法或 CLI 工具，不进入纯 scorer。

### 12.2 切片建议（按依赖拓扑）

| 切片 | 内容 | 产出/测试建议名 |
|---|---|---|
| **W1** `wallet::constants` + `wallet::profile_builder` | §3 全量（含 merge、amountBucket、minIgnoreNull、29 字段模型） | `wallet_profile_builder_basic`, `wallet_profile_builder_bad_action`, `wallet_profile_builder_merge`, `wallet_profile_builder_edges`, `wallet_profile_builder_fixture_parity` |
| **W2** `wallet::observable` | §4 low-level/tiny/good + merge | `wallet_observable_actions_cases`, `wallet_observable_fixture_parity` |
| **W3** `wallet::scorer` | §5.1-5.10（DEFAULT_PARAMS、曲线、scoreV1、fallback、全部 cap、return） | `wallet_scorer_defaults_and_curves`, `wallet_scorer_malicious_cap_table`, `wallet_scorer_incidental_exempt_boundaries`, `wallet_scorer_lowvol_tier2_lltl_ext`, `wallet_scorer_fallback_and_nan`, `wallet_scorer_fixture_parity` |
| **W4** `wallet::classifier` + `wallet::aggregate` | §5.11-5.14（classify/dims/sniper/zhuang retail/lowFloat/aggregate/scoreTokenFromHolders） | `wallet_classifier_buckets_and_boundaries`, `wallet_zhuang_retail_cases`, `wallet_aggregate_low_float_and_creator_neutral`, `wallet_scorer_fixture_parity` |
| **W5** `wallet::tpa_profile` | §6（normalize/pack/build wrapper/cache/TTL/索引缓冲/holding factors/gmgn stats；纯 + 小状态） | `wallet_tpa_profile_normalize_pack`, `wallet_tpa_profile_cache_ttl`, `wallet_tpa_tick_index_trim`, `wallet_tpa_profile_fixture_parity` |
| **W6** `richer-cli::wallet_profiles` | §7 CLI 编排（args、64 桶、stages、输出协议、checkpoint/spill、trait 注入 DB/fs/clock） | `wallet_cli_bucket_hash_and_visitor`, `wallet_cli_pipeline_stage_contract`（用临时目录 + 内存 tick source，不触网）、`wallet_cli_output_protocol_matches_daily_parse` |
| **W7**（集成，随 TPA spec A3） | `tpa_gate` 调 builder/scorer 全链对拍（真实 builder 产物，不 stub） | `tpa_gate_evaluate_with_real_wallet_profile` |

---

## 13. 验收清单

### 13.1 Rust 单测（建议名，crate `richer-analysis` / `richer-cli`）

- W1：`wallet_amount_bucket_boundaries`、`wallet_min_ignore_null_semantics`、`wallet_profile_builder_basic_hold_agg`、`wallet_profile_builder_bad_action_and_tier2`、`wallet_profile_builder_merge_sentinel_and_fields`、`wallet_profile_builder_compaction_invariant`、`wallet_profile_builder_nan_inf_negzero`、`wallet_profile_builder_fixture_parity`。
- W2：`wallet_low_level_bad_action_thresholds_and_quirks`、`wallet_tiny_level_aliases_low_level`、`wallet_good_action_and_merges`、`wallet_observable_fixture_parity`。
- W3：`wallet_scorer_default_params_exact`、`wallet_scorer_volume_avg_curves`、`wallet_scorer_malicious_ceiling_full_table`、`wallet_scorer_two_sided_max_and_incidental_exempt`、`wallet_scorer_low_volume_cap`、`wallet_scorer_tier2_multipliers`、`wallet_scorer_lowlevel_tiny_lltl_ext_caps`、`wallet_scorer_human_cap_injected_set`、`wallet_scorer_fallback_branch`、`wallet_scorer_nan_inf_edges`、`wallet_scorer_fixture_parity`。
- W4：`wallet_classify_holder_priority_and_boundaries`、`wallet_sniper_like_creator_exempt`、`wallet_zhuang_dims_and_bucket_total`、`wallet_compute_zhuang_retail_cases`、`wallet_compute_zhuang_retail_ratio_edges`、`wallet_apply_low_float_penalty`、`wallet_aggregate_token_score_top_all`、`wallet_score_token_from_holders_creator_neutral`。
- W5：`wallet_normalize_token_profile_shapes`、`wallet_pack_profile_high_freq_zeroing`、`wallet_build_profile_from_ticks_cached_align`、`wallet_profile_cache_ttl_contract`、`wallet_set_wallet_ticks_index_and_trim`、`wallet_build_holding_factors_and_gmgn_share`、`wallet_tpa_profile_fixture_parity`。
- W6：`wallet_bucket_of_hash_samples`、`wallet_spill_bucket_distribution_64`、`wallet_cli_visitor_filters_and_guard`、`wallet_cli_stage_output_protocol`、`wallet_cli_checkpoint_resume_roundtrip`（fs/clock 注入、零网络/DB）。
- 每个 `*_fixture_parity` 读 `rust/fixtures/analysis/wallet-profile-scoring.json`（编码后标准 JSON；浮点容差 1e-9；`toFixed` 结果逐位）。

### 13.2 JS 侧对拍锚（改动后必须保持）

```bash
node test/_test_wallet_profile_builder.cjs   # 103 passed / 0 failed（基线 2026-12-24）
node test/_test_wallet_scorer.cjs            # 214 passed / 0 failed
node test/_test_tpa_gate.cjs                 # 29 通过 / 0 失败
node test/_test_daily_parse_summary.cjs      # 离线输出协议解析锚
```

若未来改动 JS（本任务不改）：新增 ll/tl/good/merge quirk 断言前，先跑上述四文件并保留基线。

### 13.3 dormant / 参数化对拍要求

- **`lltlExtended`**：默认 null 不执行；对拍须以 `scoreProfile(..., {params:{lltlExtended:{effThreshold,candThreshold,ceiling}}})` 录制「命中/未命中/被 ll 或 tl cap 守卫/ramp 守卫/partial 对象」多例（§5.7/Q4）。
- **`DEFAULT_PARAMS` 覆盖**：至少录 `volFloor/volCeil/volMax`、`avgFloor/avgCeil/avgMax`、`badRatioRampStart/maliciousRampCeiling`、`tier2` 子对象（完整）、`tinyLevel` 子对象（完整）；**partial 子对象**须录 JS 抛错/恒 false 行为（或经 O-6 裁定）。
- **`bad_action_by_human`**：Set 注入 `Some({0xAA})`、空 Set、`None`；地址大小写、sniper/creator、total≤0.5；不得依赖全局状态跨用例污染。
- **三观察特性**：ll/tl 键 `'0.6'/'1'/'0.2'` 硬编码；须录 profile 含与不含这些字段、键名不匹配、坏 Exempt 补充与大户豁免；离线 `_packProfile` 后字段丢失导致 cap 休眠的对拍。
- **高低频 `_packProfile`**：tokenCount=199/200 边界、buckets=null 后 classifyHolder 退化。
- **`HIGH_FREQ_THRESHOLD`**：`200` 与 workflow 中引用一致；若下沉 `richer-core` 须单点引用（不得复制字面量）。
- **停用/默认关**：无 narrative/gmgn API 依赖；TPA `gmgnFilter` disabled 时 `gmgnUserPct:null`、`gmgnExempt:false`；`badActionByHumanSet=null` 时 `loaded:false` fail-open。

---

## 14. OPEN-QUESTIONS / 风险

1. **O-2 台账与归属**：`ledger.json` 无钱包画像/评分模块条目；`test-matrix.json` 两条 `wallet_profile_builder`/`wallet_scorer` 为 `pending-triage`。建议 Lead 新增 `richer-analysis` 模块条目（如 `analysis.wallet-profile-scoring`）并把两条测试与 `build-wallet-profiles.cjs` CLI 纳映射。本 spec 不修改 JSON。
2. **`HIGH_FREQ_THRESHOLD=200` 落点**：现位于 `scripts/shared/wallet-category.js`（仅此一项有效），被 `tpa-gate.js` 消费；`fa`/`sniper-detector` 另有独立阈值（300/100），不得合并。建议 Lead 裁定放 `richer-core`（纯常量）还是 `richer-analysis::wallet`；若放 core 须同步 `tpa-sell-gate.md` 引用面。
3. **三观察特性（ll/tl/good）迁移范围冲突**：`tpa-gate.js` L23-26 称「bad-action 三观察特性——全部不迁（git 历史可找回）」，但 `wallet-scorer.js` L643/L672 仍完整实现 ll/tl cap 且单测 214 含断言；`scripts/build-wallet-profiles.cjs` L318-320 仍产出三字段并写 `wallet_offline_profiles.profile`。本 spec 按「完整迁移纯函数与 scorer cap」记录契约；须用户/Lead 裁定：A) 全迁（含离线产物三字段，cap 保留）；B) 只迁离线产出、scorer 删 ll/tl cap（会改变 `scoreProfile` 对带 ll/tl 字段 profile 的输出）；C) 随观察特性一并退役（需同时定 `scoreV1` 删读字段、`_test_wallet_scorer` 第 9 段对策与 `build-wallet-profiles` 输出策略）。**不建议默认删，以免改变直接调用 scorer 的离线/分析路径**。
4. **`mergeOfflineProfile` 入参变异与冻结抛错**：JS 在 L331 写 `o.tier2CrashBlockSellCount = 0`（污染入参；冻结对象抛 TypeError；字符串字段会拼接；缺 offline 字段输出 undefined）。现役 TPA 已不调用 merge，但离线/分析脚本可能仍用。Rust 建议纯返回不改入参；是否录制 JS 变异/冻结 TypeError 为 fixture 事件（`jsOnly`）或作为 divergence 登记，请 Lead 裁定（若严格逐位复刻，可保留「不修改输入」的纯函数并只对返回值对拍，变异行为标 `jsOnly`）。
5. **`scoreV1` 数值逐位风险**：`Math.log10` + `toFixed(3)` 边界依赖 V8 数学库与精确 `toFixed`（`2.3375→"2.337"` 等）；`Number(x.toFixed(n))` 必须走 `richer-core::jsnum`。若 `jsnum` 的 `Math.log10` 末位差异跨过 `toFixed` 边界，`vol/avg` 分档与总分会出现 0.001 差——须以 fixture 全表与差分 fuzz（含边界邻域）验证；不要用 Rust `f64::log10` 裸算。
6. **NaN/Infinity/类型强制畸形输入**：JS 存在多处静默/怪异行为（`amountBucket(NaN)='big'`、`_maliciousCeiling(NaN)=0.24`、`_interpLinear(NaN)=末锚`、Tier2 NaN→0.30/0.55、字符串 `totalBnb` 在 `volumeScore` 后 `.toFixed` 抛错、`fallbackScore:'3'` 抛错、`mergeOfflineProfile` 字符串拼接、`minIgnoreNull` 首 NaN 粘滞、`firstSeenMs`/hold 的 NaN）。按纪律本 spec 记录为现状；请 Lead 确认 Rust 是逐位复刻这些畸形行为（fixture 用 `$jsNumber`/`$jsThrow`）还是在 Value 边界 fail-fast 并登记 divergence（若 fail-fast 会改变异常输入下的返回）。
7. **`_badActionByHumanSet` 全局态与 DB 加载**：现为模块单例 + `Date.now` TTL + `loadBadActionByHumanSet(supabase)`；`classifyHolderDetail` 与 `scoreV1` 都读它。Rust 纯函数应显式传 `Option<&HashSet<String>>`（或状态对象），`load/maybeRefresh` 留作 trait/CLI；`BacktestEngine` 不刷新（启动快照可复现）。请确认是否保留 `loadBadActionByHumanSet`（当前生产无调用方、无 tags 数据）或仅留注入接口。另注意 `classifyHolder` 单测/TPA 默认 `null` 路径。
8. **时间解析与 `block_time` 契约**：本模块用 `new Date(x).getTime()` / `Date.parse`；数字 ms、ISO 串、`null→0`、`undefined/非法串→NaN` 是核心边界（T266 事故）。Rust 需共享 `js_date` helper；是否需完整 ECMAScript Date 文法（时区/无时区格式/Date.parse 扩展）请确认——fixture 可按生产真实形状（ISO `...Z` 与数字 ms）锁定，异常串标 `NaN`。
9. **`_packProfile` 丢弃 ll/tl/good/effectiveTokenCount**：实时 TPA 路径 ll/tl cap 恒休眠；`effectiveTokenCount` 在 builder 计算但不进 TPA profile（注释「暂未启用」）。若未来实时路径要启用 ll/tl 或 effectiveTokenCount，须改 `_packProfile` 与测试；本 spec 按现状锁定并提示。
10. **`_computeWalletProfilesBatch` 缓存 key 无 token/asOf 维度**：缓存 profile 含 `badAction`（as-of 24h 布尔）与 14d 窗口统计，同一地址在 10min 内跨 token/跨 asOf 复用；`asOfTime - cached.ts < ttl` 对负差（时钟回拨）也命中；cache 超 200000 整表清空（含刚写项）。Rust 是否逐位复刻该缓存语义（含负差命中/清空时机）并在与 TPA 对拍时暴露？本 spec 按现状契约记录；请 Lead 确认不“优化”为逐条 LRU 或无 asOf 约束。
11. **`walletScore:null`（O-3，来自 tpa-sell-gate）**：`mergeConfig` 置 `walletScore:null` 但 `_computeWalletScores` 传入 `scoreTokenFromHolders(..., null, ...)` → 读 `walletScore.strategy` 抛错 → `evaluate` 返回 `status:'fail'` fail-open。Rust 建议二选一并由用户裁定：逐位复刻抛错→fail-open（fixture 锁），或修正为 `walletScore:null` 跳过评分（需登记 `divergence.json` + 双 fixture）。本 spec 的 scorer 契约按 JS（`walletScore=null` 抛 TypeError）。
12. **`mergeLowLevelBadAction` 双侧键不对称**：`buy` 项多 `crash`、`sell` 项多 `early`（共用 mergeSide）；`goodAction` merge 固定 4 键。是否按 JS 保留（推荐现状）还是修正数据结构？若修正会改变离线合并产物 JSONB 形状。
13. **low-level/tiny 阈值与 T266 基线**：`DEFAULT_CONFIG` 仍 0.6/1.0 与 0.2/0.2，而 T266 将基线降到 0.1/0.02 + 窗 60s → ll/tl 成为基线的子集、在 `badExempt` 稀少的现行业务下事实休眠（源码注释已确认）。源码注释仍称「age∈[0,3s)」但实际用 `BAD_BUY_EARLY_MS=60000`。不自行改阈值；仅提示文档/注释陈旧。
14. **离线 CLI 输出协议与 `data_through`**：`build-wallet-profiles.cjs` 的 `[阶段1]/[阶段3]/[阶段4]/=== 完成 ===` 文本被 `scripts/daily-model-update/lib/parse.js` 正则锚定；`data_through = max(new Date(block_time).getTime())` 初值 0（非法时间 → 1970-01-01）；`computed_at/updated_at` 墙钟。Rust CLI 需逐字保留协议行或同步 parse/测试；clock 必须注入。
15. **`sniper-detector` 与离线表依赖**：Gate0 将 legacy preBuy 列为不迁，但 `wallet_offline_profiles` 表与离线脚本保留；`sniper-detector.js` 的 `isSniperProfile`（阈值 100/300s）与 `wallet-scorer._isSniperLike`（300）语义不同，不可混用。请确认 M3 仅迁 CLI 产出格式 + 纯函数（`wallet-scorer._isSniperLike`），不迁 `sniper-detector`。
16. **`maxPrice` / `firstBt/lastBt` 死字段**：builder 内部计算 `e.maxPrice`/`e.firstBt`/`e.lastBt` 但不输出；Rust 可省略计算或保留（不影响输出）；对拍只看 29 键。
17. **`amountBucket` / `mergeOfflineProfile` 畸形输入与 `undefined` 键**：fixture 比较器需明确「输出对象含 `undefined` 值键」在 JSON 编码时是省略还是 `$jsUndefined`；建议按 JS `JSON.stringify` 录制（省略）并在 expected 中对照 Rust `skip_serializing_if = Option::is_none`（但缺失键 vs 显式 null 语义不同——`null` 必须保留）。
18. **`scoreTokenFromHolders` 就地改写 profile 与 fallback 计数**：`p.scoreFallback = r.fallback` 会把输入 profile 的 `scoreFallback` 规范化为布尔（truthy 非布尔如 `'yes'` 会被覆盖为 `true`；正常 profile 写回 `false`）；creator 抬高可能使 `score < 1.5` 的 fallback 分变 1.5 但仍计 fallbackCount。Rust 需保持写回行为（若返回新对象则 API 形状不同）及计数顺序。
