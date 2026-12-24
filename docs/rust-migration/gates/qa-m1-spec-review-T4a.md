# QA 预审报告：M1-T4a（richer-fa 核心骨架 + 38 基础键）spec 与 crate 依赖裁定

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；当前 HEAD `86558866`
  - 已核对工作区 `src/services/FourMemeFactorAggregator.js`、`src/market-analysis/launch-price.js`、`src/trading-engine/pre-check/aggregator-routers.js` 等文件与基线一致（`git diff 093732b3..HEAD -- src/services/FourMemeFactorAggregator.js ...` 为空；`src/market-analysis/launch-price.js` 等无本地改动）。
- 审阅对象：
  1. `docs/rust-migration/specs/richer-fa/M1-T4a-spec.md`（860 行）
  2. `docs/rust-migration/design/crate-dependency-adjudication.md`
- 方法：逐节对照 JS 源码、依赖图实际 `require`、核心单测源码，并独立执行零 DB/零网络 JS 探针与测试；不修改被测代码、其它 spec、实现；只写本报告，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `M1-T4a-spec.md` | **NEEDS-FIX** | 38 键清单/sha、56 项默认值、38 键公式与空态、`processTick`/`applyWalletTick` 主序经逐条核对与 JS 一致；但 state 全字段清单漏 5 个动态字段、多个本片自有生命周期方法（`registerToken`/`pruneStaleTokens`/`noteGraduation`/`_fitFlapP0`/`_perTokenLaunch`/`setLaunchPriceBnb`）未写精确规格、fixture schema 无法承载必含断言（状态观测/返回值/抛错/多实例/持仓豁免）、`getFactorKeys` 探针副作用断言与 JS 相反、切片写点自相矛盾、且缺失 `freshWalletHoldPct` 等现有 oracle 锚点。 |
| `crate-dependency-adjudication.md` | **NEEDS-FIX（轻度）** | `require` 图经逐层展开与实测完整（D1–D15/I1–I7 全部命中），无遗漏 FA 依赖、无非依赖模块误拖入 FA；`richer-fa` 只依赖 `richer-core` 的边界成立、无环修正方向正确；但前置 leaf spec（`launch-price`/`jsnum`/共享常量）尚未落盘即阻塞 T4a，`detectSwings` 共享适配等价性漏 null 守卫与 `ext` 形状差异，且名单计数/交叉引用/Cargo 外部依赖表述有误。 |

> **实测要点**：本片 38 键清单与 plan/JS `getFactorKeys()` 的 490 键集一致，38 键 sha256 实测 `241ae419…05ba` 与 spec/plan 相同；56 项 `FACTOR_PARAM_DEFAULTS` 逐值一致；`_createEmptyState` 275 个字面量字段初值与 spec §3.3 逐值一致（含 `Map`/`Set`）；空探针 38 键默认值实测与 `fa-t4a-default-001` 一致。**未发现 38 个键的公式/默认值/顺序误抄**，问题集中在 spec 完整性、fixture 门面、副作用陈述与依赖前置物。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 JS 探针（零 DB 零网络）

| 探针 | 实测结果 |
|---|---|
| `new FA({}).getFactorKeys()` | `490` 键；sha256 = `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`；38 键全部包含 |
| 38 键列表 `sha256(sorted.join("\n"))` | `241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba`（与 spec/plan 一致） |
| 38 键 ⊂ `pointtype-arm-matrix.json` `factorKeys.keys` | 0 缺失 |
| `FACTOR_PARAM_DEFAULTS` 解析 | 56 项；与 spec §4.2 逐项比对 0 差异 |
| `_createEmptyState` 字面量字段 | 275 个；与 spec §3.3 全部对应，初值逐项一致（除 spec 用 `Map()`/`Set()` 写法） |
| 空探针 `_buildFactorMap(state, T0+60000)` 的 38 键 | 与 spec `fa-t4a-default-001` 期望逐键一致（`age=1, tokenAgeSec=60, ... freshWalletHoldPct=null, buyCountRatioPct=null, tradesPerSecSinceLaunch=0`） |
| `setPreFilter([{minAgeMinutes:5,maxAgeMinutes:10}]).getFactorKeys()` | **返回 23 键，`preFilterSkipped=1`**（无 preFilter 时 490 键 / 0）→ spec §2.5「不增加 `_preFilterSkipped`」不成立 |
| `state.*` 引用全集 vs `_createEmptyState` 字面量 | 未在字面量且未列于 spec §3.3 的字段：`_recentCumBnb`、`_recentCumStartTs`、`_rtArrivalSeq`、`_bcRing`、`_bcArm`（另 `_allHoldTokens`/`_freshHoldTokens` spec 已注明惰性） |

### 0.2 独立运行 T4a 相关 JS 单测

| 测试 | 结果 |
|---|---|
| `node test/_test_token_age_sec.cjs` | 43 通过 / 0 失败 |
| `node test/_test_holders_ex_dust.cjs` | 21 通过 / 0 失败 |
| `node test/_test_lifetime_volume_keys.cjs` | 15 通过 / 0 失败 |
| `node test/_test_fa_prefilter.cjs` | 40 断言全过 |
| `node test/_test_fa_deferred_wallet_feeding.cjs` | 49 通过 / 0 失败 |
| `node test/_test_fa_wallet_denomination.cjs` | 62 通过 / 0 失败 |
| `node test/_test_gang_graduation_progress.cjs` | 23 通过 / 0 失败 |
| `node test/_test_launch_price_p0.cjs` | 13 passed / 0 failed |
| `node test/_test_graduation_sell_and_anchor.cjs` | 47 通过 / 0 失败 |
| `node test/_test_backtest_fa_prune.cjs` | 55 通过 / 0 失败 |
| `node test/_test_fourmeme_fa_factors.cjs` | 42 通过 / 0 失败 |
| `node test/_test_sybil_cluster_factor.cjs` | 31 通过 / 0 失败（spec 未列验收） |
| `node test/_test_wash_wallet_arm.cjs` | 24 通过 / 0 失败（spec 未列验收） |
| `node test/_test_live_prefilter_parity.cjs` | 24 通过 / 0 失败（spec §11 未列验收） |
| `node test/_test_fresh_wallet_hold.cjs` | **11 通过 / 1 失败（基线既有红：E1 源码锁距离阈值；行为 A–D 全过）**（spec 未列验收） |
| `node test/_test_mcap_bnb_domain.cjs` | **13 通过 / 1 失败（基线既有红：F3 源码锁 `3 !== 1`；marketCap/fdv 行为断言 A–E 全过）** |

> 基线既有红的两个测试都只是「源码锁」型断言因代码演进失效，其行为断言（fresh A–D / marketCap A–E）全部通过；但 spec 把它们（或其中 fresh）列为 oracle 时须注明基线状态与重放范围。

---

## 1. M1-T4a spec 预审

### 1.1 已核对一致（无需修改的部分）

- **键清单与 sha**：§1.1 38 键与 plan §5.2 逐字一致，sha256 与 plan/实测一致；38 键全部在 JS `getFactorKeys()` 集合内。
- **默认参数**：§4.2 56 项值与 JS `FACTOR_PARAM_DEFAULTS`（L793–940）逐项一致；`bundlePumpMinWallets=5`（常量 `BUNDLE_PUMP_MIN_WALLETS`）正确。
- **构造函数**：§4.3 `_config/_logger/_maxTrackedTokens/_fp`、`_substantialTickBnb` 初始化及 `setSubstantialTickBnb` 判式、`_bcRingEnabled=false`、`_maintainCls`、`_ignoreLaunchPriceBnb`、`_flapP0CachePath` 顶层读取、实例级 Map、`TrendDetector`/`HolderTrendDetector` 构造参数（含 `minSlopeThreshold` 0.02 / 0.01）、`_stats` 六键均与 JS L1494–1582 一致。
- **状态字面量**：§3.3 列出的 275 个字段及初值（含 `_runningMinAfterFirst9sBnb=Infinity`、EPR/launch/块表/持仓字段）与 JS `_createEmptyState` L5245–5734 逐项一致；仅**漏列动态字段**（见 §1.2 B1）。
- **38 键公式**：§7.2 逐键抽核 JS `_buildFactorMap` 全量路径（L9748–11652、L10921 等）：
  - `firstPriceBnb = state.firstPriceBnb || currentPriceBnb` 本地回退、`firstPrice/collectionPrice/launchPrice` 同值、`drawdownFromHighest`/`earlyReturn`/`riseSpeed` 纳/未纳 USD 口径、`marketCap` BNB 域、`fdv=marketCap`、`txVolumeU24h`/`tvl` 乘 `lastImpliedBnbUsd`、`tradeCount`/`buyCount`/`sellCount`、`uniqueTraderCount`（trader 原样大小写）、`buyVolumeBnb`/`lifetime*`（实例级跨 prune）、`freshWalletHoldPct` 形态、`holders`/`holdersExDust`（跨 0/跨尘门 ±1 与首可靠价固化重扫）、`holdersExSybil`（小写命中扣正净持仓钱包数）、`graduationProgress`（flap/gang 资金口径 vs four.meme 72 锚）、`tweetAuthorType=0`、`dataCollectionRound`、`buyCountRatioPct`、`washWalletCount`、`sinceLaunchTrades`、`tradesPerSecSinceLaunch` 均准确（键 1–38 无公式错误）。
- **`processTick` 骨架顺序**：§5 步骤 1–44 与 JS L2444–3282 主干执行序一致：校验→`ticksProcessed`→state 自建→首 tick/首块→局部字段/金额→hooks→隐含汇率/资金→平台/quote/poolInflow→计数→对倒→金额/数量/`_lifetimeVolumes`→峰后逐秒→famous/smart anyBuy→router→首块脉冲→uniqueTraders→bundle/块表/当前块→chainLate→smart inflow→outlier→reliable→curBlockReliable→EPR→wallet 段→价格追踪→slam→可靠价块（含首可靠价冻结重扫/首买/滚动最低/flap P0 拟合）→峰后买入→`_recentTicks`→cls→market→quiet→burst→`lastTickAt`→substantial→build/emit/return。未发现步骤错序。
- **`applyWalletTick` 顺序与错误**：§2.3 校验先于 state、无 state throw 文案逐字（JS L4372–4386）、`walletDeferredApplied` 动态键、vars 传参、`_noteSlamEvent` 参数、emit 形状、返回 factors 均准确。
- **`_applyWalletAggregation` T4a 子集**：§6.1 顶序（EPR→maxSingleBuy→entrySmallSell→firstBlockBuyerBnb→sellBlockMap→bundle 块表 throw→dev→`_totalTrades++`→slowDev→walletEvents→bcRing→equalBundle→净持仓块→K 组块）与 JS L3676–3930 一致；`_totalTrades++` 在钱包段且与 walletAddr/tokenAmount 无关（L3743）；fresh/holders/holdersExDust 增量公式与序（L3820–3862）一致；K 组在 `if (walletAddr)` 内、`if (tokenAmount > 0)` 块外（L3788/L3901）一致；`_washDirs` 直推（L2551–2553）/defer（L3981–3985）双段门控准确。
- **preFilter 判式**：`setPreFilter` 缺省 `-Infinity/Infinity`、`??`、`shouldSkipTickBuild` 与 `_buildFactorMap` 同形（`!(age < min || age > max)`、严格边界、held 不跳、计数副作用）与 JS L4538–4581、L9782–9788 一致。
- **`_acceptPrice`**：比较网络（3/4/5 元素）与严格 `>`/`<` 1000×、被拒不 push、截 5 与 JS L5902–5939 一致；spec 建议逐字移植比较网络正确。
- **事件形状**：`processTick/applyWalletTick` emit 的 `tick` 字段与 `factorsUpdated` 载荷与 JS 一致（含 `log_index` 事件原样透传、`price_usd || null`、`price_bnb` 已 `||0`）。

### 1.2 Blocking 缺口 / 矛盾（须修正后再开工/录制 fixture）

#### B1. 状态全字段清单漏 5 个动态字段（违反 spec 自己的“全部初值字段”要求）

spec §3.3 声称列出全部初值字段，但 `state.*` 实际引用集合中还有 5 个未列出字段：

| 字段 | JS 首次写/引用 | 归属切片 | 初值语义 |
|---|---|---|---|
| `_recentCumBnb` | `FourMemeFactorAggregator.js` L3208–3218 | T4b（substantial 水位） | 首次写 `0`（`undefined || 0`） |
| `_recentCumStartTs` | L3208–3212 | T4b | 首次写 `ts`（缺省 `undefined`/null 判定 `== null`） |
| `_rtArrivalSeq` | L3569 | T4e | 首次写 `1` |
| `_bcRing` | L3777–3781 | T4f（burst ring） | 首次写 `[]`（惰性） |
| `_bcArm` | L4518、L4943 | T4f | 初始 `undefined`/null |

T4a 要求 state 结构预留全部字段并按 JS 初始化；不补会使后续切片对「惰性 undefined vs 0/[]」语义漂移，且与 §3.3「全部初值字段」自相矛盾。建议在 §3.3 单列「惰性字段（JS 初 undefined，首次写前不出现）」并逐项标明。

#### B2. 本片自有生命周期方法只列了行号，未写精确语义（实现者只能猜或重读 12k 行 JS）

§1.2 把以下方法划入 T4a，但正文没有给出其逐字段规则（fixture §9.2 又要求验证）：

1. **`registerToken(tokenAddress, info)`（JS L1591–1642）**
   - 真值 `tokenAddress` 才处理；不存在时 `_createEmptyState(addr, info.createdAtMs || Date.now())`；
   - 重挂链：`_tradedBlockChainsByToken.get(addr)` 存在则 `state._tradedBlockPrices = saved` 且 `state._tradedBlockCount = counts.get(addr) || 0`；否则把当前空链/计数登记入实例 Map（L1600–1608）；
   - `state.registered = true`；
   - `info.createdAtMs` truthy ∧ `< state.createdAtMs` 才覆盖（迟到回填更早锚）；
   - `totalSupply > 0`、`name/symbol/creatorAddress` truthy 才覆盖；
   - `createTxHash` 须 `typeof === 'string' && 非空 && !state.createTxHash`（write-once）；
   - `creatorAddress` truthy 时 `_devWallets.add(String(creator).toLowerCase())`；
   - `info.platform` truthy 每次覆盖（与注释 write-once 不符，spec Q5 已注意但正文未写规则）；
   - `launchPriceBnb` 须 `typeof number && >0 && !(state.launchPriceBnb>0)`；
   - `graduationThresholdBnb` 须 `state.graduationThresholdBnb == null && typeof number && >0`（set-once；null 不覆盖已有；0 不落）；
   - 最后 `_stats.tokensRegistered++`（每次真值调用，含重复）。
   spec 目前只在 §7.2 行 1 与 §9.2 fixture 名称间接触及，缺统一规则表。
2. **`pruneStaleTokens(maxAgeMs, heldTokens = new Set(), nowMs)`（JS L5211–5241）**
   - `now = nowMs != null ? nowMs : Date.now()`；
   - 阶段一遍历 `_states` 插入序：`_positions.size>0` 或 `heldTokens.has(addr)` 跳过；`lastAlive = Math.max(state.lastTickAt || 0, state.createdAtMs || 0)`；`now - lastAlive > maxAgeMs`（严格 `>`，相等不删）删；
   - 阶段二容量：若删后 `_states.size > _maxTrackedTokens`，收集非保护候选 `[addr, lastAlive]`，按 `lastAlive` 升序稳定排序（并列保持 Map 插入序），`excess = size - maxTrackedTokens`，删前 `Math.min(excess, candidates.length)` 个（保护集可占满容量，不越删）；
   - 只删 `_states`；`prunedTokens += pruned`；返回 `pruned`。
   目前 spec 只在 §3.1/§9.2 提及，算法未写。
3. **`noteGraduation({token, fundsBnb, quoteToken} = {})`（JS L5172–5181）**
   - state 缺失直接 return；`state.graduated = true` 恒置；
   - 仅 `state.platform === 'flap' && Number(fundsBnb) > 0` 才学习；
   - `key = quoteToken ? String(quoteToken).toLowerCase() : null`；`if (!_gradFundsThresholds.has(key)) set(key, Number(fundsBnb))`（write-once；gang/four.meme 不学）。
4. **`_perTokenLaunch(state)`（L1685–1689）**：`_ignoreLaunchPriceBnb===true` 时直接 `_resolveLaunchPriceBnb(state.platform, state.quoteToken)`；否则 `state.launchPriceBnb > 0` 优先，再回落 resolve。未知平台 null。
5. **`setLaunchPriceBnb(tokenAddress, p0Bnb)`（L1754–1760）**：`!tokenAddress || !(p0Bnb > 0)` 静默 return；state 存在且 `!(state.launchPriceBnb > 0)` 才写（write-once；未类型强转，字符串数字会原样落，spec 需注明 typed API 与夹具限制）。
6. **`_fitFlapP0(ticks)`（L1697–1720）与 `_loadFlapP0Cache`（L1722–1746）**：
   - 无 `_flapP0CachePath` 直调 `_fitFlapP0Bnb(ticks)`；
   - `_flapP0Cache === null` 时惰性 `_loadFlapP0Cache()`（读取规则 Q14 已部分写，但**未写缓存键指纹构造**）；
   - 指纹**精确格式**（L1700–1704）：`let fp = 'flap-fit-v1|' + ticks.length + '|';` 然后逐 tick `fp += t.trade_type + ',' + t.bnb_amount + ',' + t.token_amount + ',' + t.price_bnb + '|';` → SHA1 hex；
   - 命中（`get(hash) !== undefined`）直接返回；未命中算 p0，仅 `p0 != null && p0 > 0` 时 `set(hash,p0)` 并追加 `${hash} ${p0}\n`（写失败只 warn）；否则仍返回 p0 但不缓存；
   - `_loadFlapP0Cache` 读 `txt.split('\n')`，`line.length < 43 || line[40] !== ' '` 跳过，`hash = slice(0,40)`、`v = Number(slice(41))`、`Number.isFinite(v) && v > 0` 才 `map.set`；ENOENT 静默；mkdir/read 失败 warn。
   - spec §11.4 要求 `_test_launch_price_p0 C` 与 fixture `_fitFlapP0` 缓存命中/未命中同值，但未给出上述精确指纹；若 Rust 指纹不同，缓存命中率/文件对拍与 M2 跨进程缓存均会失配。
7. **`getTrackedTokens`/`getTokenState`**：前者返回 `_states` 键插入序数组；后者返回内部 state 引用或 null（JS 测试直接可变 state，如 `_test_graduation_sell_and_anchor.cjs` 的 `seededState`；Rust API 是否暴露可写视图须定并登记，否则 fixture 无法复现该测试）。

#### B3. fixture schema / 必含用例无法承载自身验收断言

§9.1 的 op 集合与 `expect` 只有 `buildFactorMap/getStats/getPreFilterSkipped/getFactorKeys`，不足以支撑 §9.2 所列必含断言：

1. **非 38 键状态不可观测**：`fa-t4a-p0-001` 要断言 `launchPriceBnb`（§9.2 自己注明“非 38 键”）、`identity-001` 要验证 `createTxHash/creator/totalSupply/graduationThresholdBnb`、`accum/prune-001` 要验证 `_tradedBlockPrices/_tradedBlockCount` 重挂，但 schema 无 `getTokenState`/`getTrackedTokens` op 或 state 快照期望格式。至少须增加 `getTokenState`（字段白名单序列化，含 Map/Set 编码）或等价状态快照 op。
2. **返回值与抛错不可观测**：
   - `fa-t4a-basic-001` 要断言 `processTick` 返回 `{priceAccepted, priceOutlier, factors}`，`fa-t4a-defer-001` 要断言 `applyWalletTick` 返回 `factors|null`，但 op 无 `expectId`/return 捕获定义；
   - `applyWalletTick` 缺 state fail-loud（JS L4381–4384，`_test_fa_deferred_wallet_feeding [5]`）无 `expected.throw` / `$jsThrow` 契约；T1 §3.2 已定义编码，但 T4a §9 未绑定引用。
3. **`getFactorKeys` 输出表达缺失**：返回 JS `Set`，schema 写 `"expectId": "keys-1"` 但未定义 JSON 编码（建议 `{"$jsSet":[...]}` 或 sorted array）与比较规则；且未要求记录时用**无 preFilter 的空实例**（见 B4）。
4. **多实例隔离不可表达**：`fa-t4a-accum-001` 要求「双 FA 实例隔离」（`_test_lifetime_volume_keys E`），schema 只有一个 aggregator 上下文、无创建/切换实例 op。
5. **持仓豁免自相矛盾**：`fa-t4a-prefilter-001` 要求「持仓豁免」，但 T4a 不实现 `setBuyState`（§1.3 归 T4f），`_positions` 无任何注入 op；`_test_fa_prefilter B3` 正是用 `setBuyState` 建立持仓。须要么在 T4a 加最小测试注入/公开 `setBuyState`（与切分冲突），要么把持仓豁免移出 T4a fixture 并交 T4f。
6. **`emitFactors:false` 无必含 fixture**：§11 验收第 6 条要求「`emitFactors:false` 不构建/不 emit」，但 §9.2 组合没有专门 fixture；建议补 `fa-t4a-emit-off-001`（同时断言 `factors=null`、events 0、`factorsEmitted` 不变、`ticksProcessed`/`priceAccepted` 仍更新）。
7. **`buildTriggerFactorMap` façade 无 fixture/验收**：§1.2/§2.4 要求 T4a 提供门面（`neededKeys=null` 等价；非 null 可 `Unsupported`），schema 无该 op；建议补 `buildTriggerFactorMap(neededKeys:null)` 与带 neededKeys 的错误/行为用例。
8. **`fa-t4a-defer-001` 的 `Object.is` 级等值过强**：直推与乱序 defer 的 `freshWalletHoldPct`（`_allHoldTokens/_freshHoldTokens` 按钱包段到达序浮点累加，L3820–3825）与 `_walletNetTokens` 单钱包多笔净持仓累加（L3790–3793）在乱序下可能有 uLP 尾差；§7.3 第 5 条自己也承认“浮点加法顺序可能影响尾差”。fixture 若断言跨两臂 `Object.is` 逐位相同，须限定整数/集合/状键，或选二进制精确数值；否则应使用 compare.cjs 浮点容差并对 `freshWalletHoldPct` 用 toFixed(2) 后精确断言。
9. **`fa-t4a-keys-001` 与 §11.2 契约自相矛盾**：§9.2 写「与 JS oracle 集合逐键相等（T4a 阶段为子集对拍：JS 全 490 ⊇ Rust 已实现）」，§11.2 写「`get_factor_keys()` 含 38+23 渐进键（并集与 JS oracle 集合一致）」。T4a 尚未实现其余 9 片，Rust 实际只能输出 38+23=61 键（或占位 490？）。须明确：T4a 期望 Rust 键集**恰为 61 键**（38 literal + 23 显式渐进键），是 JS 490 的**子集**；T4i 才锁 490 与 sha。
10. **特殊数值/未定义/抛错编码未在 T4a 绑定**：§9.4 仅一句“按 `$jsNumber` 约定（T1 已定）”，但 §9.1 schema 未声明 `$jsNumber`/`$jsUndefined`/`$jsSet`/`$jsMap`/`$jsThrow` 与 `expected.throw` 格式（T1 §3.2 已有完整定义，须显式引用并写进 T4a fixture loader 规则）；`fa-t4a-holders-001` 的 `holderDustBnb: NaN`、`fa-t4a-prefilter-001` 的 `NaN` 界、`fa-t4a-random` 的随机 factorParams 均依赖该编码；Q13 又要求有限输出，随机参数需排除 `graduationAnchorBnb=0` 等产生 Infinity 的组合或单独约定。
11. **`fa-t4a-p0-001` 的缓存命中/未命中路径**：若 T4a 只提供内存缓存 trait（Q14），需定义内存缓存键（是否用 SHA1 指纹/原指纹）与命中观测方式（返回值/p0、不能仅看 38 键）；若要测文件缓存，则与 §10 Cargo 限制冲突（见 B7）。
12. **缺少默认无 state 的 `buildFactorMap` 返回 null、`applyWalletTick` 无效 tick 返回 null 用例**（§2.3/§2.4 明定），以及 `setSubstantialTickBnb`/`setBurstCrewRingEnabled`/`setMarketFeedEnabled` 的 op 与状态观测；`heldTokens: []` 在 JS 是 `Set`（需 `.has`），schema 须声明 loader 转 Set。

#### B4. `getFactorKeys` 探针副作用陈述与 JS 实测相反

- spec §2.5 第 150 行称探针「不增加 `_stats`/`_preFilterSkipped`」、Q2 称「无全局副作用（除读模块级名单/market）」。
- 实测（见 §0.1）：在实例上 `setPreFilter([{minAgeMinutes:5,maxAgeMinutes:10}])` 后调用 `getFactorKeys()`，因 JS `getFactorKeys()`（L2413–2429）用 `_createEmptyState(probe, Date.now())` 再调 `_buildFactorMap(probe, Date.now())`，而 `_buildFactorMap` 在 L9782–9788 判 preFilter：`_positions.size===0`、age≈0 出窗 → **`_preFilterSkipped++` 并返回 null** → `getFactorKeys()` 只剩显式 23 个渐进键（实测 23 键、`preFilterSkipped=1`）。
- 另：`_getMarketSnapshot(now)` 在 `_marketFeedEnabled=true` 时会写模块级 `_marketRegime.snapMinute/snap`（L5885–5886），而全量 `_buildFactorMap` 无条件调用它（`_needAny(_MARKET_SNAPSHOT_FACTOR_KEYS)`，`_neededKeys=null` 恒真）；因此探针在 market feed 开启时也不是纯只读。
- 要求：spec 须写明 JS 实际行为；若要允许 Rust 纯键表函数（Q2 建议），必须明确这是**行为差异**（仅在 preFilter 已设的实例上可见），或在 `get_factor_keys` 入口复刻/按实例 `_preFilter` 出键；fixture `fa-t4a-keys-001` 须限定空实例（`_preFilter=null`、market feed off），并增加一个 `preFilter` 已设实例的对照用例锁定 JS 行为或登记 divergence。

#### B5. 切片归属/写点自相矛盾与 plan 范围漂移

1. **§3.3 分组标题写点与 §5 hooks 矛盾**：
   - §3.3 **I** 写「T4a 写 `_firstBuyAt/_firstBlockBuyBnb/_relHighestPriceBnb/_relHighestAt/...`」；但 §5 步骤 20/21 标 `_firstBuyAt/_firstBlockBuyBnb/_firstBlockBuyTokens/_firstBlockBuyBnbAmount` 为 `[hook→T4e]`，步骤 34 hooks 标 `_relHighestPriceBnb/_relHighestAt` 为 T4c/T4g 写点；§1.3 T4e 行也列 `_firstBlockBuyBnb*`。
   - §3.3 **C** 写 T4a 写 `_tradedBlockPrices/_tradedBlockCount`；但 §5 步骤 34 把 `_tradedBlockPrices` 链（含 `_tradedBlockCount++`/实例映射同步/裁剪 60→40）列为 `[hooks→T4c/T4b/T4d/T4e/T4g]`，§1.3 T4c/T4e 行也未明确归属。JS 该写点在可靠价块 L2871–2880（T4c 内容）。
   - 必须先统一写点归属（建议以 §5 标 `[T4a]` 为准修正 §3.3 标题），否则会出现双切片实现或 T4a 提前写块链/峰值；同时 `fa-t4a-accum-001`/`prune-001` 声称观察链重挂但 T4a 若不含 `_tradedBlockPrices` 写点则无法用 tick 产生非空链（见 B3.1）。
2. **与上游 plan 范围不一致**：
   - plan §6 T4a 范围明确列 `_pruneRecentTicks`、`_pruneActivityEvents`、`_pruneBundleEvents` 与测试 `_test_circ_denominator_cap.cjs`；T4a spec §1.3 把 `_pruneRecentTicks/_pruneActivityEvents` 划给 T4b、未提 `_pruneBundleEvents`，§11.4 也未列 `_test_circ_denominator_cap`（`_circTokens` 写点被归 T4d/T4e）。应同步 plan/ledger 或在 spec 声明对 plan 的修正与原因，否则两文档对 T4a 验收范围不一致。
3. **§4.3 构造器顺序末尾混入非构造器调用**：第 12/13 项写「`setBurstCrewRingEnabled(v)`」「`setPreFilter(ranges)`」在“构造器内部对象与顺序”表中，但 JS 构造器实际直接 `this._bcRingEnabled = false;`（L1513）、`this._preFilter = null; this._preFilterSkipped = 0;`（L1553–1554），并不调用这两个方法；第 14 项又特别说明 `setFreshWalletProfiles` 不在构造器。建议把 12/13 移到方法清单，避免实现者误调导致表面同值但顺序/副作用不同。
4. **`buildTriggerFactorMap` 门面判式**：JS L4462 `if (!neededKeys) return this._buildFactorMap(state, now);` 是 JS falsy 判断：`neededKeys=[]` 为 truthy→进入子集分支，`false`/`0`/`''` 为 falsy→走完整路径；spec §2.4 写「`neededKeys == null` → 同全量；非 null → T4i」在 Rust `Option` 下无法表达这些 JS 强转边界（Q8 仅说可返回 Unsupported）；建议在 §11 Q10 一并登记 fixture 只喂 null/数组，或明确 Rust typed 边界为 divergence。

#### B6. 验收清单漏列现有行为 oracle，且未标注基线红

§11 第 4 条与 §13 关联文件漏列：
- **`test/_test_fresh_wallet_hold.cjs`**：`freshWalletHoldPct` 的 A/B/C/D 行为断言（实测 11 通过；E1 源码锁基线红）。§7.2 行 28 还写「需专门 fixture（P1）」，与已有单测并存却未纳入重放。
- **`test/_test_live_prefilter_parity.cjs`**：24 通过；B/C 覆盖 `processTick`/`applyWalletTick` 两段 preFilter 对拍（含持仓豁免），正是 T4a §11 第 6 条要求，却未进 §11 第 4 条，只在 §13 锚点列出。
- **`test/_test_sybil_cluster_factor.cjs`**（31 通过）与 **`test/_test_wash_wallet_arm.cjs`**（24 通过）：§7.2 行 31/36 列了它们作测试锚，但 §11/§13 未纳入重放。
- **`test/_test_mcap_bnb_domain.cjs`**：§7.2 行 16 列作 `marketCap` 锚；实测行为 A–E 通过但 F3 源码锁红（`3 !== 1`）；须注明可重放 A–E、跳过 F3 源码锁。
- **`test/_test_fa_prefilter.cjs` B3** 依赖 `setBuyState`（T4f）；若 T4a 不实现，需注明只重放 B 段中不涉持仓的断言，持仓豁免移至 T4f（另见 B3.5）。
- `_test_fourmeme_fa_factors.cjs` 依赖 `git show 7cbbdee`（Q10 已注）；应注明该测试在本基线 git 仓库内可跑（实测通过），但 Rust 重放不依赖历史 commit。

### 1.3 非阻断勘误与细节建议

- **名单数量**：§3.2 写「名单槽位（12 组）」，实际列 11 组（`_smartBotWallets`、`_sniperWallets`、`_copyWallets`、`_gmgnProfiledWallets`、`_famousCopyWallets`、`_notoriousWallets`、`_smartMoneyWallets`、`_famousBehaviorGroups`、`_machineWallets`、`_sybilClusterWallets`、`_cheatCrewWallets`）；Q6 写「10 名单」，实际文件 JSON loader 9 个（含 `famous-copy` 被 `famousCopy`/`famousBehavior` 两 loader 复用；`sybil` 文件 2 份 `sybil-clusters.json`+`sybil-clusters-manual.json`），DB loader 2 个（smartBot/sniper）。
- **`set*ForTest` 的 `undefined` 语义**：§3.2 写「`undefined` 行为按各 setter（`setFamousBehaviorGroupsForTest` undefined 返回当前值；其余多按 `null` 还原）」不精确：
  - `setCopyWalletsForTest(undefined)` → `setOrNullOrUndefined ? ... : null` → `null`（JS L1941–1946）；
  - `setSmartBotWalletsForTest(undefined)`/`setSniperWalletsForTest(undefined)` → `?? null` → `null`（L1897–1906）；
  - `setFamousCopyWalletsForTest`/`setNotoriousWalletsForTest`/`setSmartMoneyWalletsForTest`/`setMachineWalletsForTest`/`setGmgnProfiledWalletsForTest`/`setCheatCrewWalletsForTest`/`setSybilClustersForTest` 用 `=== null ? null : new Set([...setOrNullOrUndefined])`；传 `undefined` 会 `TypeError`（不可展开），不是“按 null 还原”（L2078–2091、2128–2143、2221–2227、2228–2240、2277–2289、2388–2402）；
  - `setFamousBehaviorGroupsForTest(undefined)` 返回当前值（不修改），传 `null` 置 null，传 Map 小写键归一（L2068–2077）；
  - 建议逐 setter 列签名/返回/undefined 行为表（fixture 只喂 null/数组/Map 可避开，但 Rust API 应明确）。
- **`setFreshWalletProfiles` 参数边界**：spec 写 `for [a,w]`；JS L5200 `for (const [a,w] of winrates || [])`，`winrates=null/undefined` 也清空并置 `_freshProfilesInjected=true`（不是保持未注入）；`Number(w) || 0`（`NaN`/`null`/`''`→0，`Infinity` 保留）。建议补一句。
- **`freshWalletHoldPct` 表**：§7.2 行 28 写「大写地址被当 fresh（漏洞形状）」，实测与 JS L5205–5208 一致（raw walletAddr 查小写键 Map）；但须强调 fixture 大小写用例必须通过 `sender_address` 原样传递（`processTick` 对 wallet 不做 lowercase），避免 Rust 侧顺手归一而“修掉”行为。
- **`_isFreshWallet` 的 `!w` 守卫**：空串/ null 钱包返回 false；T4a 写点只对 truthy walletAddr 调用，但建议在 §3.2 写明。
- **`_lifetimeVolumes`/`_tradedBlockChainsByToken` 重挂**：§3.1 字段表已列；建议在 §1.2 生命周期表把 Q16 提到的 `registerToken` 重挂边界写进正文（Q16 已有，但正文无实现式）。
- **`§2.1` 星标遗漏**：`offers`（T4a §5 步骤 12 写入 `lastOffers`）、`tx_hash`（T4a emit 载荷读取）、`price_accepted`（§2.3 步骤 5 `smartBotEligible` 读取）未被标 ★；虽非 38 键主链，但 T4a 骨架/事件/emit 需要读，建议补 ★ 并注明 `offers` 不参与 38 键但必须按 `>0` 写 `lastOffers`。
- **`§2.1` `timestamp` 强转边界**：JS `if (!tick.timestamp)` 对非空字符串/非零数均放行，后续算龄做隐式数值转换；Q10 只列 `block_number/log_index` 字符串强转，建议把 `timestamp`/`createdAtMs` 的 typed 限制也登记（fixture 只喂整数）。
- **`§5` 步骤 15/19 的条件细节**：router 累计实际条件为 `isBuy && tick.trader_address && AGGREGATOR_ROUTER_ADDRS.has(String(...).toLowerCase())`，GMGN 子项仅当 `lower === GMGN_ROUTER_ADDR`；spec 文字略去了 `isBuy`/`trader_address` 前置，建议写全以免 T4b 实现时漏门。
- **`§6.1` 步骤 16 的 defer 子序**：JS defer 补跑段内实际顺序为 smartBot→famous near→wash→famous flow→famous anyBuy→smart flow→famous lifetime→smart anyBuy→machine ring→smart inflow（L3959–4061 区块）；spec 只概括为“smartBot/famous/wash 方向”并说 wash 在步骤 16，建议把子钩子槽位按此顺序列全，避免 T4b/T4d 后续插入错位（尤其 wash 的写点相对于 famous/smart 补跑）。
- **`§5` 步骤 34 hooks 清单**：建议把“`_relPriceTrend.push`、`_updateDipState`、`_tradedBlockPrices` 链、`_max5sRisePct`、`_max10sDropPct`、`_pruneRelPriceTrend`、trend 回调族、…、`_relHighestPriceBnb/_relHighestAt`、块涨跌链”这类合并 bullet 展开为编号子步并标切片；后续切片顺序敏感（如 `_relHighestPriceBnb` 写点决定 `postPeak` 清零，`_tradedBlockPrices` 写点决定 `_tradedBlockCount` 同步），当前一行合并不足以作为“不得调换顺序”的可执行契约。
- **`§7.3` toFixed 描述**：`内部先按十进制精确值取整、半到远离/或按实现规范` 措辞含糊；JS `toFixed` 是按二进制精确值四舍五入（ties 向正/远离零视符号），不是 Rust `format!("{:.n}")` 的 half-even。建议给出 T1/core `jsnum` spec 的精确算法引用与边界表（spec 已列 1.005/2.675/Infinity/NaN/-0/1e21，但需绑定到实际依赖 spec）。
- **`§10` Cargo/依赖**：§10 注释 `Cargo.toml # 仅依赖 richer-core + serde/serde_json`，但 §10 设计要点又建议 `indexmap` 保序 Map，Q14/§7.3 依赖 SHA1（`crypto.createHash('sha1')`）；须统一允许的外部 crate（`indexmap`、SHA1 实现）或明确 T4a 不实现文件缓存/SHA1、缓存 trait 内存实现不要求 SHA1。依赖裁定 §3.1 允许“serde/serde_json 等外部 crate”，需与 T4a §10 对齐。
- **`§2.4`/`Q9` tokenState 活引用**：fixture 不序列化 `tokenState` 合理，但 `events` 比较字段（§9.1 说 `tokenAddress/factors 键值/tick 全字段`）与 schema 例子只列 `factorKeysCount` 不一致；建议明确事件 `factors` 是全量比较还是只比较键集，以及 `events` 顺序/去重规则（两段 defer 双 emit 校验）。
- **`§9.2` `fa-t4a-default-001`**：`age=1` 依赖 `createdAtMs=T0, now=T0+60000`；schema 示例中 `registerToken.createdAtMs=1699999940000` 与 build `now=1700000100000` 得 160s，非一致；示例仅示意，落地 fixture 应把 `clock.nowMs`/op `now` 具体化，并另加 `buildFactorMap` 无 state 返回 null 的用例。
- **`§7.2` 行 28/30/31 测试锚**：`_test_holders_ex_dust` A–I 与 `_test_fourmeme_fa_factors` 已通过；`_test_fresh_wallet_hold` 应补；`_test_sybil_cluster_factor`/`_test_wash_wallet_arm` 应补进 §11.4/§13。
- **`§3.3` 惰性字段**：`_allHoldTokens/_freshHoldTokens` 初始 undefined 已在 Q12 处理；建议一并明确 Rust `Option<f64>` vs `f64=0` 的选取（Q12 已建议 0，需与 B1 的 5 字段区分哪些可 0 哪些必须 Option/空容器）。
- **`§11` 第 8 条**：要求「无 `unwrap` 于生产路径、无 `SystemTime::now`」可执行；建议再加静态检查/CI 命令（grep 断言），与 T1/T3 验收一致。

---

## 2. 依赖归属裁定预审

### 2.1 已核对一致

- **直接 require 完整**：实测 `grep require(` `FourMemeFactorAggregator.js` 得 L76–103 + L11980 lazy，与裁定 §1.1 D1–D14 完全对应：
  - `events/fs/path/crypto`（L76–79）；`TrendDetector`（L80）、`HolderTrendDetector`（L81）、`aggregator-routers`（L84）、`cheat-grade`（L86）、`launch-price`（L87）、`burst-cooldown-exit`（L88）、`buy-point-snapshot`（L92）、`sell-point-type-router`（L95）、`mm-shape-monitor`（L98）、`entry-small-sell-bundle-exit`（L100–103）；`holder-concentration-factor` lazy（L11980）；loader 内 `fs/path`（L1916 等）。
  - `detectSwings` 确为未使用导入（仅 L92 import 与 L661/7420/7689 注释提及；实际调用 `_detectSwingsOnArr` L671 自持实现）。
- **间接图完整**：`cheat-grade.js` L315 `cheat-result-mapper`、L316 `act-stage`；`buy-point-snapshot.js` L28 `cheat-snapshot`、L29 `launch-price`；`cheat-snapshot.js` L26 `aggregator-routers`、L27 `launch-price`、L28 `stall-restart`、L303 lazy `famous-copy-wallets.json`；`stall-restart.js` L41 `act-stage`；`sell-point-type-router.js` L98 `ConditionEvaluator`、L99 `market-maker-types`；`mm-shape-monitor.js` L32 `market-maker-types`。裁定 §1.2 I1–I7 全部命中，无遗漏间接依赖。
- **纯性/反向边**：实测 `TrendDetector`/`HolderTrendDetector`/`aggregator-routers`/`launch-price`/`burst-cooldown-exit`/`entry-small-sell-bundle-exit`/`holder-concentration-factor`/`act-stage`/`market-maker-types`/`cheat-result-mapper` 均零 `require`（`TrendDetector`/`HolderTrendDetector` 零 require；`burst-cooldown-exit` 等无 require）；`src/market-analysis/*` 无 `require(FourMemeFactorAggregator)`（仅注释/文档提及），实际反向边只在 `AbstractTradingEngine`、`FactorBuilder`（L892 lazy）、`FourMemeWssTradingEngine` 等上层；`HolderTrendDetector`/`TrendDetector` 下游确仅 FA + `scripts/_tmp_baseline_fa.*`。
- **模块归属无环**：
  - `sell-point-type-router` 归 `richer-strategy` 解决 `StrategyEngine`（L96 取 `SELL_POINT_TYPES`）与 `ConditionEvaluator`（router L98）互依环；常量 `SELL_CAP_LINES` 下沉 core 供 FA 使用；
  - `SELL_PASS_GATE_IDS`（`trading-engine/core/sell-gate-layer.js` L147）下沉 core 解决 `StrategyEngine` L204 lazy require 与 sell-gate-layer 的潜在 `strategy↔analysis` 环；
  - `mm-shape-monitor`/`market-maker-types`/`burst-cooldown-exit`/`entry-small-sell-bundle`/`launch-price`/`routers`/`sell-cap-lines` 下沉 core 后，`richer-fa` 只依赖 `richer-core` 成立；`holder-concentration-factor` 放 `richer-fa` 无第二消费者；`FactorBuilder` 不放进 core（避免 core→fa 环）正确；`profit-lock-exit` 确认不在 FA 图（只在 `sell-gate-layer` L111、`stall-sell-leg` L22）正确。
- **拆分常量值一致**：`CHEAT_LEVEL_SCORES`（`cheat-grade.js` L327–337）5 张表 `grade/level/sbw/activity/dominance` 与裁定描述一致；`SELL_CAP_LINES`（`sell-point-type-router.js` L109–116）含 `megaCapBnb=40` 等 5 档 + `SELL_CAP_USD_PER_BNB=745`，`sellCapUsdNote` 用 `Math.round`；`market-maker-types.js` 实际 13 项（与裁定一致）；`mm-shape-monitor` 两个监测函数不读 `MARKET_MAKER_BUY_TYPES`（仅其他导出用）——裁定 I5 正确。

### 2.2 需修正点（非架构性阻断，多为可执行性/文档事实）

1. **前置依赖 spec 未落盘（阻塞 T4a 实施/对拍）**：裁定 §4 列出 `docs/rust-migration/specs/richer-core/js-numeric.md`、`launch-price.md`、`fa-shared-constants.md`、`fa-pure-monitors.md`，但当前 `docs/rust-migration/specs/richer-core/` 只有 `core-pure-modules.md`（grep 仅见两处引用 `launch-price`/`aggregator-routers`，未含 `fitFlapP0Bnb`/`mulberry32`/`jsnum` 规格）。T4a 的 `_perTokenLaunch`、`fitFlapP0Bnb` 35 笔拟合、`toFixed/parseFloat/js_number_to_string` 及 `fa-t4a-p0-001` bit 级对拍均依赖它们；`_test_launch_price_p0.cjs` 只能作行为锚，不能替代 PRNG/浮点次序/JS 数值字符串化规格。须先产出至少 `jsnum` + `launch_price` spec（以及 `routers` 等常量的逐项表）后再派 T4a 实现。
2. **`detectSwings` 共享核心等价性说明不足**：
   - FA `_detectSwingsOnArr`（L671–712）输入守卫为 `if (!arr || arr.length < 2)`（null/undefined 返回空结构），返回 `ext: { dt: ext.ts, priceBnb: ext.price }`（新两键对象）；
   - BP `detectSwings`（`buy-point-snapshot.js` L151–194）无 null 守卫（直接 `rel.length`，null 抛 TypeError），返回 `ext = rel[0]/t` **原输入对象**（保留 `priceBnb` 及任何额外字段，可能是输入引用）；
   - 其余算法体（阈值比较 `<= -thrPct`/`>= thrPct`、dir=0 双向追踪、points `{dt,price,kind}`、legs `toFixed(2)` 后一元加、lastDir）逐行等价；
   - 裁定只说「输出 ext 字段名不同需保留各自形状」，建议补上述 null 守卫、`ext` 原对象/新对象差异、points 字段映射（`ts↔dt`、`price↔priceBnb`）与 fixture 断言；并注明 FA 当前未调用导入的 `detectSwings`（T4c 实际走 `_detectSwingsOnArr`），将算法下沉 core 是面向 M3 BP 的共享设计，不是 T4a 前置（T4c 可先参考 core 或同时落）。
3. **名单 loader 计数与事实**：
   - 裁定 §1.1 D15 写「10 个名单 JSON loader」，实际文件 JSON loader 9 个（copy-wallet-roster、famous-copy-wallets、famousBehaviorGroups（复用 famous-copy）、notorious-wallets、smartmoney-accum、machine-wallets、gmgn-profiled-wallets、sybil-clusters、sybil-clusters-manual、cheat-crew-wallets 中，若按 loader 方法计 9 个；按唯一文件 9 份）；DB loader 2 个（smartBot/sniper）。
   - §2 行 20 写「除 smartBot/sniper 外 8 份」，但随后列出的文件名共 9 份；建议改为「9 份 JSON 文件 / 9 个文件 loader（famousBehavior 与 famousCopy 共用同一文件；sybil 合并 2 文件）+ 2 个 DB loader」。
   - `config/rosters` 下 `sybil-clusters-manual.json` 缺失忽略、schema 错 throw；`famous-copy-wallets.json` ENOENT→空 Set；这些语义在 T4d 实施时须逐 loader 保留（裁定已提方向，但 T4a Q6 与 §3.2 的注入面也要与真实 loader 数量对齐）。
4. **`act-stage` 下沉 core 的必要性/里程碑建议**：`isColdStage`/`ACT_STAGE_HOT_MIN_ATH_VS_PCT` 实测消费者全在 `src/market-analysis/`（`CheatCheckService.js`、`point-type-router.js`、`cheat-grade.js`、`stall-restart.js`，以及测试/脚本），FA 与 M1 其它模块均不调用；放 `richer-analysis` M3 不会形成环（且 `cheat-grade` 也在 analysis），可减少 M1 core 表面积。裁定 §2 行 6「供 M3 analysis 与 M1 其它 helper 共用」中「M1 其它 helper」无实证；建议要么改归 M3 analysis，要么在裁定中给出 M1 消费者（若已确定 T1/T2 将新增，需写明）。
5. **`Cargo.toml` 外部依赖口径不一致**：裁定 §3.1 允许 `richer-fa` 依赖 `richer-core` + serde/serde_json 等外部 crate；T4a §10 写「仅依赖 richer-core + serde/serde_json」，但 §10 设计建议 `indexmap`、Q14/§7.3 依赖 SHA1；需统一说明（建议：`indexmap` 允许；T4a 缓存 trait 内存实现以原指纹/或自带 SHA1 实现，SHA1 外部 crate 或 `sha1` feature 明确；若文件缓存放 M2 则 T4a 不依赖 SHA1 crate）。
6. **交叉引用勘误**：
   - 裁定 §2 行 22（Node events）写「见 T4a spec §2.5」，实际事件契约在 T4a §2.2/§2.3（§2.5 是 `getFactorKeys`）；
   - 裁定 §2 行 23 写 `js_number_to_string`「见 T4a spec §7.5」，T4a 无 §7.5（应 §7.3 舍入/数值语义；具体 `Number::toString` 算法应在新建 `jsnum` spec）。
7. **`sell-point-type-router` 归属变更的台账同步**：裁定 §5.1/§5.2 已要求同步 `ledger.json` / `test-matrix.json`；当前 `ledger.json` 仍为 `analysis.point-type-router`（含 `sell-point-type-router.js (meta/router主体归 strategy)` 备注）与旧 T3 归属（`burst-cooldown-exit` 等），需在 T4a 开工前由 Lead/PM 落地，否则 T4a spec 引用的归属与台账不一致。
8. **`holder-concentration-factor`/`TrendDetector` 私有落点**：裁定放 `richer-fa` 合理；但 T4a spec §10 未把 `holder_concentration.rs` 列入 T4a 文件表（T4h 才需要，属后续切片，非缺口）；`FactorBuilder` 裁定「richer-fa 或 richer-backtest」尚未定，需在 T4a 结束前定以决定 `richer-fa` Cargo 是否包含 FactorBuilder 依赖（FactorBuilder 除 lazy FA 外零 require，实测 L892；放 richer-fa 可行，但会与 FA 同 crate 的 T4i/T4f API 交叉，建议 Lead 早定）。

---

## 3. 建议补充 fixture 清单（T4a）

| 建议 fixture id | 覆盖点 | 关键断言 |
|---|---|---|
| `fa-t4a-errors-001` | `applyWalletTick` 缺 state throw；无效 token/timestamp 返回 null；`registerToken` 假值 no-op | 错误文案逐字（`[FA] applyWalletTick: token … 无 state——价格段必须先行（processTick deferWallet）`）；`$jsThrow`/`expected.throw`；`getStats().walletDeferredApplied` 未增 |
| `fa-t4a-emit-off-001` | `processTick`/`applyWalletTick` `emitFactors:false` | 返回 `factors=null`、events 0、`factorsEmitted` 不变、`ticksProcessed`/`priceAccepted` 正常 |
| `fa-t4a-state-001` | `getTokenState`/`getTrackedTokens` 快照；`registerToken` 全字段规则（createdAtMs 更早/更晚、totalSupply/name/symbol/creator/createTxHash/platform/launchPriceBnb/graduationThresholdBnb 各 write-once/覆盖边界、`_devWallets` 小写、`tokensRegistered` 重复） | state 字段白名单逐键（含 `launchPriceBnb/quoteToken/graduated/createTxHash/_tradedBlockPrices/_tradedBlockCount`） |
| `fa-t4a-p0-cache-001` | 文件缓存首启/命中/写失败/非法行（长度<43、line[40]!=' '、非有限/≤0）/ENOENT；`_fitFlapP0` 指纹精确串；`_flapP0CachePath=null` 直算 | 同输入命中/未命中 p0 逐位同；缓存行 `${sha1} ${p0}\n`；不缓存 p0≤0/null |
| `fa-t4a-prune-001`（已有，补状态观测） | 超龄严格 `>` 边界、heldTokens 转换 Set、position 保护、容量并列稳定、保护集占满不越删、`nowMs` 缺省注入、复流 register 重挂链/count（需 T4c 配合或 state 快照） | `prunedTokens/trackedTokens`、`_tradedBlockPrices` 引用重挂 |
| `fa-t4a-grad-001`（已有，补状态观测） | `noteGraduation` 非 flap/缺失 state/`fundsBnb=null`/多 quote 独立学习、`quoteToken` 空串→null 键 | `graduated=true`、`_gradFundsThresholds` 表 |
| `fa-t4a-keys-prefilter-001` | 实例先 `setPreFilter` 再 `getFactorKeys`（JS 行为：23 键 + `preFilterSkipped++`）与空实例（61 键）对照 | 锁定 JS 古怪行为或明确登记 Rust 纯键表 divergence |
| `fa-t4a-defer-order-001` | 直推 vs 乱序 defer 终态比较 | 整数/集合/状态键 `Object.is`；浮点按 compare 容差或选二进制精确数值，断言不依赖 `Object.is` 跨累加序 |
| `fa-t4a-multi-instance-001` | 两个 FA 实例同票累计隔离（`_lifetimeVolumes`/块链/计数）与 `SharedFaState` 名单共享 | 实例级 Map 不共享、模块级 fresh/sybil 共享与 `reset_for_test` |
| `fa-t4a-pre-filter-pos-001` | 持仓豁免（若 T4a 引入最小 position 注入/或移至 T4f） | `_positions.size>0` 不跳、计数不变 |
| `fa-t4a-trigger-facade-001` | `buildTriggerFactorMap(token, now, null)` 等价 `buildFactorMap`；非 null 在 T4a 的约定错误/交由 T4i | 返回对象/错误契约、无 state null |
| `fa-t4a-encode-001` | `$jsNumber`（NaN/±Infinity/-0）、`$jsUndefined`、`$jsSet`、`$jsMap`、`$jsThrow` 的输入/期望编码 | 绑定 T1 §3.2；compare 前后解码一致 |
| 随机流补强 | `fa-t4a-random-*` 中显式记录 seed、排除 `graduationAnchorBnb=0` 等非有限输出（或单独 `$jsNumber` 编码）；加 `deferWallet` 与 `direct` 双机对拍、`wrap`/`NaN` 边界 | 每检查点 38 键全量 + 38 键集合无缺失/无多余 |

---

## 4. 未决风险

1. **核心依赖 spec 未产出**：`jsnum` / `launch_price` 未落盘，T4a 的 `fitFlapP0Bnb` 位级、`toFixed`/`parseFloat`/`Number::toString` 无法形成可执行验收；这是当前最硬的外部阻塞。
2. **`getFactorKeys` 纯键表 vs JS 探针**：若 Lead 批准 Q2 纯键表，必须明确 `preFilter`/market feed 副作用差异是否登记 `divergence.json`，否则 fixture 在某调用路径（已注入 preFilter 的实例）会与 JS 23 键结果冲突。
3. **切片边界（块链/首块/峰值写点）**：§3.3 与 §5 不一致；若按 §5 全留 T4e/T4c，T4a 的 `fa-t4a-accum-001`/`prune-001` 中「register 重挂链」只能做结构测试（需 state 观测 op）或推迟到 T4c；若提前写点，则与后续切片职责重叠。需 Lead 明确。
4. **目标 crate 的 Cargo 依赖**：`indexmap`/SHA1 与「only richer-core + serde/serde_json」需定稿；若禁止 `indexmap`，保序 Map/Set 需自实现并单测插入序；若禁止 SHA1 外部 crate，T4a 只能做 trait/in-memory 缓存，fixture 需相应收窄。
5. **验收 oracle 基线红**：`_test_fresh_wallet_hold.cjs` E1 与 `_test_mcap_bnb_domain.cjs` F3 在基线已红（均源码锁，非行为）；若 QA 要求「现有单测全绿」作为 T4a 门，需先记录豁免/重放范围（行为断言 vs 源码锁），不能误判 Rust 实现回归。
6. **`_test_fourmeme_fa_factors.cjs` 依赖 `git show 7cbbdee`**：Rust fixture 不得依赖该历史文件；需在 T4a fixture 录制脚本中固定当前基线 `093732b3` 输出并记录 sha。

---

## 5. 结论

- **`M1-T4a-spec.md`：NEEDS-FIX**。核心 38 键公式/默认值/事件形状/主流程顺序已核对准确，实现主体可按其开工；但 B1–B7（state 漏字段、生命周期方法缺规格、fixture schema 承载不足、`getFactorKeys` 副作用错误、切片写点矛盾、验收 oracle 漏列、核心依赖 spec 未落盘）必须在 rust-dev 开始实现 **前**修订并由 Lead 签字；fixture 录制前必须补齐 §3 建议的 op/编码与用例，否则无法形成「可复现命令 + diff=0」的验收证据。
- **`crate-dependency-adjudication.md`：NEEDS-FIX（轻度）**。依赖图、模块归属与无环方案整体正确（`richer-fa`→`richer-core` 边界成立；无遗漏 FA 直接/间接依赖；无非依赖模块误拖入）；需补正 §2.2 的 1–8 项（核心 leaf spec 落地前置、`detectSwings` 适配等价性、loader 计数、`act-stage` 落点说明、Cargo 外部依赖、交叉引用、ledger 同步、FactorBuilder 归点），并同步更新 `ledger.json`/`test-matrix.json` 后再关闭。
