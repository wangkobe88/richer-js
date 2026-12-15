'use strict';

/**
 * swap-feed 最大池发现：为交易对象在 PancakeSwap V2 / V3（经典 + Alpha 两个 factory）里
 * 枚举候选池，按 TVL 选最大，并过接管闸。纯依赖注入 provider（测试用 stub）。
 *
 * 为什么要闸（2026-12-05 哈基米链上实查）：同币的 V2 USDT 对只剩 2.5 USDT、V3 100/500/2500 档流动性为 0、
 * V3 10000 档流动性极小——它们此刻的报价恰好都贴近主池，但 dust 池的价格随时可以被一笔小钱拉动、
 * 僵死池的价格是陈旧价。"枚举到的最大池"若是个 dust/僵死/被操纵的池，错价会直接喂给引擎——
 * 所以不仅要选最大，还要证明它配当主池：
 *   1. zero_liquidity        V3 liquidity()==0 / 任一侧储备为 0
 *   2. no_quote_rate         quote 无法折算成 BNB（找不到 (quote, WBNB) 池）
 *   3. stale_pool            池最近一次状态更新早于 maxStaleSec（默认 1h）——没人交易的池其价格是陈旧价
 *   4. tvl_too_low           TVL < minTvlUsd（默认 $5,000）
 * 过不了闸的币 = uncovered（该币没有价格可供——BSC 币的实时价/历史/执行价只来自主池，不回退 AVE；
 * 配了这种币 = 配置错误，引擎报错「无合格池、未供价」），全部候选与淘汰原因写进 registry.note。
 *
 * 僵死闸只管"要不要开始接管"（2026-12-06 PALU 案）：低活跃币的唯一合格池会规律性地几小时没有成交（PALU 的 V2 主池
 * 6 天里 22 次静默超 1 小时、最长 4.7 小时），swap-feed 每 6 小时对已接管的币重做一次池发现——若僵死闸对现池同样生效，
 * 任一时刻抽查约 10% 的概率撞上静默期，该币平均每 2.4 天被踢出接管一次：没有价格、持仓卖不出。静默是"没有成交"
 * 而不是"链路坏了"（断流另有判定），所以 discoverMainPool({ coveredPoolAddress }) 对现池豁免僵死闸：继续供价
 *（沿用最近一笔的现价）。其余三道闸对现池照常生效——流动性撤走 / TVL 不足仍淘汰；别的合格池体量 ≥1.5 倍仍迁移
 *（迟滞在 SwapFeedService._discoverToken 里）。首次发现不传现池，僵死池照旧不接管。
 *
 * 全程不依赖 AVE（2026-12-05 用户拍板：不再用 AVE/GMGN 兜底）。首版曾有"池价 vs AVE 价偏差 ≤50bp"
 * 的接管闸——它的意义是保证引擎的价格序列不在交接瞬间跳变；引擎整体改用池价后这个交接点不存在了，
 * 连同 AVE 调用一并移除。45 分钟/60 分钟两轮实盘探针留档：池价对 AVE 偏差中位约 21bp、最大 67bp。
 */
const { ethers } = require('ethers');
const { CHAINS, ABI, NATIVE_TOKEN_ADDRESS } = require('./chain-configs');
const { Decimal, spotFromReserves, spotFromSqrtPriceX96 } = require('./swap-decoder');

const ZERO = ethers.ZeroAddress;
const lc = a => String(a).toLowerCase();
const human = (raw, decimals) => new Decimal(raw.toString()).div(new Decimal(10).pow(decimals));
/** quote 资产精度（链上不可变事实）→ 进程期缓存。只存数字——与 resolveQuoteRatePool 的汇率缓存是两个 Map，不混用 */
const QUOTE_DECIMALS = new Map();

const DEFAULTS = {
  minTvlUsd: 5000,          // 主池最低 TVL（USD）
  minNativeTvlBnb: 100,     // 主币/稳定币汇率池最低 TVL（BNB）
  maxStaleSec: 3600,        // 池多久没有状态更新算僵死
  quoteRateMinWbnb: '0.01', // (quote, WBNB) V2 对的 WBNB 储备低于此值视为 dust，不作汇率来源
};

const REASONS = Object.freeze({
  NO_POOL: 'no_pool',
  ZERO_LIQUIDITY: 'zero_liquidity',
  NO_QUOTE_RATE: 'no_quote_rate',
  STALE_POOL: 'stale_pool',
  TVL_TOO_LOW: 'tvl_too_low',
  READ_ERROR: 'read_error',
});

async function readDecimals(provider, address, cache, blockTag = null) {
  const a = lc(address);
  if (cache && cache.has(a)) return cache.get(a);
  const erc = new ethers.Contract(a, ABI.ERC20, provider);
  const d = Number(await erc.decimals(blockOpts(blockTag)));
  if (!Number.isInteger(d) || d < 0 || d > 36) throw new Error(`decimals 非法: ${a} → ${d}`);
  if (cache) cache.set(a, d);
  return d;
}

/** symbol 仅用于展示/日志；非标准代币可能 revert → null（不影响发现） */
async function readTokenSymbol(provider, address) {
  try {
    const s = await new ethers.Contract(lc(address), ABI.ERC20, provider).symbol();
    return typeof s === 'string' && s.length > 0 && s.length <= 32 ? s : null;
  } catch {
    return null;
  }
}

const blockOpts = blockTag => (blockTag == null ? {} : { blockTag });

async function readV2State(provider, pairAddress, blockTag) {
  const c = new ethers.Contract(lc(pairAddress), ABI.PAIR, provider);
  const o = blockOpts(blockTag);
  const [reserves, token0, token1] = await Promise.all([c.getReserves(o), c.token0(o), c.token1(o)]);
  return {
    reserve0: reserves[0],
    reserve1: reserves[1],
    blockTimestampLast: Number(reserves[2]),
    token0: lc(token0),
    token1: lc(token1),
  };
}

async function readV3State(provider, poolAddress, blockTag) {
  const c = new ethers.Contract(lc(poolAddress), ABI.POOL_V3, provider);
  const o = blockOpts(blockTag);
  const [slot0, liquidity, token0, token1] = await Promise.all([c.slot0(o), c.liquidity(o), c.token0(o), c.token1(o)]);
  let lastActivityTs = null;
  if (Number(slot0[2]) > 0) {
    // 最近一次预言机写入时间 = 最近一次 swap/流动性变动。读不到（非标准池）→ null（不做僵死淘汰）
    try {
      const obs = await c.observations(slot0[2], o);
      lastActivityTs = Number(obs[0]);
    } catch {
      lastActivityTs = null;
    }
  }
  return { sqrtPriceX96: slot0[0], liquidity, token0: lc(token0), token1: lc(token1), lastActivityTs };
}

function assertPoolMatches(pool) {
  const members = [pool.token0, pool.token1];
  if (!members.includes(pool.token) || !members.includes(pool.quote) || pool.token0 === pool.token1) {
    throw new Error(`池 ${pool.address} 的代币对 (${pool.token0}/${pool.token1}) 与预期的 ${pool.token}/${pool.quote} 不符`);
  }
}

/**
 * 读池的链上状态并写回 pool 对象（token0/token1/decimals/现价/最近活跃时间）。
 * 首次发现、订阅后重锚、一致性探针共用。
 * @param {Object} pool - { address, version, quote, token, feeTier }（地址小写），会被原地更新
 * @param {number|null} [blockTag] - 指定区块读（订阅后重锚用，保证与日志游标一致）；null = latest
 */
async function anchorPool(provider, pool, cache = new Map(), blockTag = null) {
  if (pool.version === 2) {
    const s = await readV2State(provider, pool.address, blockTag);
    const [d0, d1] = await Promise.all([readDecimals(provider, s.token0, cache, blockTag), readDecimals(provider, s.token1, cache, blockTag)]);
    Object.assign(pool, { token0: s.token0, token1: s.token1, decimals0: d0, decimals1: d1 });
    assertPoolMatches(pool);
    pool.reserve0 = s.reserve0;
    pool.reserve1 = s.reserve1;
    pool.spot = spotFromReserves(pool, s.reserve0, s.reserve1);
    pool.lastActivityTs = s.blockTimestampLast;
  } else if (pool.version === 3) {
    const s = await readV3State(provider, pool.address, blockTag);
    const [d0, d1] = await Promise.all([readDecimals(provider, s.token0, cache, blockTag), readDecimals(provider, s.token1, cache, blockTag)]);
    Object.assign(pool, { token0: s.token0, token1: s.token1, decimals0: d0, decimals1: d1 });
    assertPoolMatches(pool);
    pool.sqrtPriceX96 = s.sqrtPriceX96;
    pool.liquidity = s.liquidity;
    pool.spot = spotFromSqrtPriceX96(pool, s.sqrtPriceX96);
    pool.lastActivityTs = s.lastActivityTs;
  } else {
    throw new Error(`未知的池版本: ${pool.version}`);
  }
  return pool;
}

/**
 * 轻量读现价（一致性探针用）：V2 只调 getReserves，V3 只调 slot0——token0/token1/decimals
 * 沿用池元数据。每池每轮 1 次 eth_call（完整 anchorPool 是 3–5 次）；几百个池时差别是
 * 每天 $1.7 与 $5+ 的差别。
 * @returns {Promise<{ spot: Decimal|null, state: Object }>}
 */
async function readPoolSpot(provider, pool, blockTag = null) {
  const o = blockOpts(blockTag);
  if (pool.version === 2) {
    const reserves = await new ethers.Contract(pool.address, ABI.PAIR, provider).getReserves(o);
    return {
      spot: spotFromReserves(pool, reserves[0], reserves[1]),
      state: { reserve0: reserves[0], reserve1: reserves[1], blockTimestampLast: Number(reserves[2]) },
    };
  }
  if (pool.version === 3) {
    const slot0 = await new ethers.Contract(pool.address, ABI.POOL_V3, provider).slot0(o);
    return { spot: spotFromSqrtPriceX96(pool, slot0[0]), state: { sqrtPriceX96: slot0[0] } };
  }
  throw new Error(`未知的池版本: ${pool.version}`);
}

function sortTokens(a, b) {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

/**
 * quote → BNB 汇率池（1 quote 值多少 BNB 的来源池）。来源优先级（对齐 richer-js
 * fourmeme-ankr-ws-collector.js:1238-1311）：
 *   ① V2 (quote, WBNB) 对储备（WBNB 储备过小视为 dust，降级 ②）
 *   ② V3 (quote, WBNB) 各 factory × fee 档里 liquidity 最大者
 * 找不到 → null。
 * ⚠️ `cache` 只存 quote→BNB 汇率池（键 = quote 地址，值 = {pool, rate}）。2026-12-06 之前精度也往这个 Map 里写
 *（同一个键下先写数字 18、再写 {pool, rate}）：同一个 quote 的两个候选池并发解析时，后到的那次取到对象当精度
 * → [DecimalError] Invalid argument → 候选被标 read_error（BEM / BNC4 / PALU 的 USDT 对在进程首次解析 USDT 汇率时
 * 实测 3 次里 2 次读失败）。精度现在走独立的 QUOTE_DECIMALS。
 * @returns {Promise<{pool: Object, rate: Decimal}|null>} pool = { address, version, token0, token1, decimals0, decimals1,
 *   token: quote, quote: wbnb, feeTier }；rate = BNB per quote（该池现价）
 */
async function resolveQuoteRatePool(provider, chain, quote, cache = new Map()) {
  const q = lc(quote);
  if (q === chain.wbnb) {
    return { pool: { address: null, version: 2, token0: '', token1: '', decimals0: 18, decimals1: 18, token: q, quote: chain.wbnb, feeTier: null }, rate: new Decimal(1) };
  }
  if (cache.has(q)) return cache.get(q);

  let found = null;
  const f2 = new ethers.Contract(chain.v2Factory, ABI.FACTORY_V2, provider);
  const pair = await f2.getPair(q, chain.wbnb);
  if (pair && pair !== ZERO) {
    const s = await readV2State(provider, pair);
    const quoteIs0 = s.token0 === q;
    const rQuote = quoteIs0 ? s.reserve0 : s.reserve1;
    const rWbnb = quoteIs0 ? s.reserve1 : s.reserve0;
    if (rWbnb > 0n && rQuote > 0n && human(rWbnb, 18).gte(DEFAULTS.quoteRateMinWbnb)) {
      const dq = await readDecimals(provider, q, QUOTE_DECIMALS);
      const pool = { address: lc(pair), version: 2, token0: s.token0, token1: s.token1, decimals0: 0, decimals1: 0, token: q, quote: chain.wbnb, feeTier: null };
      pool.decimals0 = s.token0 === q ? dq : 18;
      pool.decimals1 = s.token1 === q ? dq : 18;
      found = { pool, rate: spotFromReserves(pool, s.reserve0, s.reserve1) };
    }
  }
  if (!found) {
    const pools = [];
    for (const fa of chain.v3Factories) {
      const f3 = new ethers.Contract(fa, ABI.FACTORY_V3, provider);
      for (const fee of chain.v3FeeTiers) {
        const addr = await f3.getPool(...sortTokens(q, chain.wbnb), fee);
        if (!addr || addr === ZERO) continue;
        const s = await readV3State(provider, addr);
        if (s.liquidity > 0n) pools.push({ address: lc(addr), feeTier: fee, ...s });
      }
    }
    if (pools.length > 0) {
      pools.sort((a, b) => (b.liquidity > a.liquidity ? 1 : b.liquidity < a.liquidity ? -1 : 0));
      const best = pools[0];
      const dq = await readDecimals(provider, q, QUOTE_DECIMALS);
      const poolMeta = { address: best.address, version: 3, token0: best.token0, token1: best.token1, decimals0: 0, decimals1: 0, token: q, quote: chain.wbnb, feeTier: best.feeTier };
      // spot = WBNB per quote
      poolMeta.decimals0 = best.token0 === q ? dq : 18;
      poolMeta.decimals1 = best.token1 === q ? dq : 18;
      found = { pool: poolMeta, rate: spotFromSqrtPriceX96(poolMeta, best.sqrtPriceX96) };
    }
  }
  if (found && found.rate != null && found.rate.isFinite() && found.rate.gt(0)) {
    cache.set(q, found);
    return found;
  }
  return null;
}

/** quote → BNB 汇率（1 quote 值多少 BNB）；WBNB 恒 1。池本身的引用见 resolveQuoteRatePool */
async function resolveQuoteRateBnb(provider, chain, quote, cache = new Map()) {
  const found = await resolveQuoteRatePool(provider, chain, quote, cache);
  return found ? found.rate : null;
}

/** 枚举候选池地址（并行 eth_call） */
async function enumerateCandidates(provider, chain, token, { isNative, extraQuotes }) {
  const f2 = new ethers.Contract(chain.v2Factory, ABI.FACTORY_V2, provider);
  const v2Quotes = isNative
    ? [chain.usdt]
    : [...chain.v2Quotes, ...(extraQuotes || []).map(lc).filter(q => q !== NATIVE_TOKEN_ADDRESS && q !== token && q !== ZERO)];
  const v3Quotes = isNative ? [chain.usdt] : chain.v3Quotes;
  const jobs = [];
  for (const q of new Set(v2Quotes)) {
    jobs.push(
      f2.getPair(token, q).then(addr =>
        addr && addr !== ZERO ? { version: 2, address: lc(addr), quote: q, feeTier: null, reason: null } : null)
    );
  }
  for (const fa of chain.v3Factories) {
    const f3 = new ethers.Contract(fa, ABI.FACTORY_V3, provider);
    for (const q of v3Quotes) {
      const [a, b] = sortTokens(token, q);
      for (const fee of chain.v3FeeTiers) {
        jobs.push(
          f3.getPool(a, b, fee).then(addr =>
            addr && addr !== ZERO ? { version: 3, address: lc(addr), quote: q, feeTier: fee, factory: fa, reason: null } : null)
        );
      }
    }
  }
  return (await Promise.all(jobs)).filter(Boolean);
}

/** 单个候选池的闸评估（原地写 tvlBnb / spot / reason） */
async function evaluateCandidate(provider, chain, cand, token, ctx) {
  const { decimalsCache, quoteRates, bnbUsd, isNative, nowSec } = ctx;
  const fail = reason => { cand.reason = reason; return cand; };
  const pool = { address: cand.address, version: cand.version, quote: cand.quote, token: token.address, feeTier: cand.feeTier };

  let spot;
  let tvlQuote; // quote 计价的 TVL
  try {
    if (cand.version === 2) {
      const s = await readV2State(provider, cand.address);
      const [d0, d1] = await Promise.all([readDecimals(provider, s.token0, decimalsCache), readDecimals(provider, s.token1, decimalsCache)]);
      Object.assign(pool, { token0: s.token0, token1: s.token1, decimals0: d0, decimals1: d1 });
      assertPoolMatches(pool);
      cand.poolMeta = pool; // 读到链上状态的候选都带池元数据（服务建池用）
      spot = spotFromReserves(pool, s.reserve0, s.reserve1);
      cand.lastActivityTs = s.blockTimestampLast;
      if (spot == null) return fail(REASONS.ZERO_LIQUIDITY);
      const quoteIs0 = s.token0 === pool.quote;
      tvlQuote = human(quoteIs0 ? s.reserve0 : s.reserve1, quoteIs0 ? d0 : d1).times(2);
    } else {
      const s = await readV3State(provider, cand.address);
      const [d0, d1] = await Promise.all([readDecimals(provider, s.token0, decimalsCache), readDecimals(provider, s.token1, decimalsCache)]);
      Object.assign(pool, { token0: s.token0, token1: s.token1, decimals0: d0, decimals1: d1 });
      assertPoolMatches(pool);
      cand.poolMeta = pool;
      cand.lastActivityTs = s.lastActivityTs;
      if (s.liquidity === 0n) return fail(REASONS.ZERO_LIQUIDITY);
      spot = spotFromSqrtPriceX96(pool, s.sqrtPriceX96);
      if (spot == null) return fail(REASONS.ZERO_LIQUIDITY);
      // V3 的 liquidity() 是区间内 L，不代表深度 → TVL 用池内两种资产余额
      const ercT = new ethers.Contract(token.address, ABI.ERC20, provider);
      const ercQ = new ethers.Contract(pool.quote, ABI.ERC20, provider);
      const [balT, balQ] = await Promise.all([ercT.balanceOf(cand.address), ercQ.balanceOf(cand.address)]);
      const t0 = s.token0 === token.address;
      tvlQuote = human(balT, t0 ? d0 : d1).times(spot).plus(human(balQ, t0 ? d1 : d0));
    }
  } catch (err) {
    cand.error = err.message;
    return fail(REASONS.READ_ERROR);
  }
  cand.spot = spot;

  // 交易对象 = 主币 wrapped 时，quote/BNB 汇率就是 1/spot（自指，无需外部汇率）
  let bnbPerQuote;
  try {
    bnbPerQuote = isNative ? new Decimal(1).div(spot) : await resolveQuoteRateBnb(provider, chain, pool.quote, quoteRates);
  } catch (err) {
    cand.error = err.message;
    return fail(REASONS.READ_ERROR);
  }
  if (bnbPerQuote == null) return fail(REASONS.NO_QUOTE_RATE);
  cand.bnbPerQuote = bnbPerQuote;
  cand.tvlBnb = tvlQuote.times(bnbPerQuote);

  // 僵死闸：只管"要不要开始接管"。已接管的现池（ctx.coveredAddress）豁免——静默是"没有成交"而不是"链路坏了"，
  // 把它踢掉只会让这个币没有价格、持仓卖不出（2026-12-06 PALU 案，见文件头）。豁免仅限这一道闸：
  // 下面的 TVL 闸与上面的流动性闸对现池照常生效
  if (cand.lastActivityTs != null && nowSec - cand.lastActivityTs > ctx.maxStaleSec) {
    if (cand.address !== ctx.coveredAddress) return fail(REASONS.STALE_POOL);
    cand.staleExempt = true;
  }

  if (isNative) {
    if (cand.tvlBnb.lt(ctx.minNativeTvlBnb)) return fail(REASONS.TVL_TOO_LOW);
    return cand;
  }
  if (bnbUsd == null) return fail(REASONS.NO_QUOTE_RATE);
  cand.tvlUsd = cand.tvlBnb.times(bnbUsd);
  if (cand.tvlUsd.lt(ctx.minTvlUsd)) return fail(REASONS.TVL_TOO_LOW);
  return cand;
}

/**
 * 发现交易对象的最大池。
 * @param {ethers.Provider} provider
 * @param {Object} chain - CHAINS.bsc
 * @param {string} tokenAddress
 * @param {Object} [o]
 * @param {Decimal|null} [o.bnbUsd] - 主币 USD 价（isNative 时不传）
 * @param {Map<string,{pool:Object,rate:Decimal}>} [o.quoteRates] - quote→BNB 汇率缓存（跨币复用）
 * @param {Map<string,number>} [o.decimalsCache]
 * @param {number} [o.minTvlUsd] [o.maxStaleSec]
 * @param {string[]} [o.extraQuotes] - 额外候选 quote（实验 config 条目的 quoteAddress）
 * @param {string|null} [o.coveredPoolAddress] - 该币当前已接管的主池（重发现时传）：这个池豁免僵死闸
 *   （候选带 staleExempt = true）；首次发现不传。其余闸与迁移迟滞不变
 * @param {boolean} [o.isNative=false] - 交易对象 = 主币 wrapped，求主币/稳定币汇率
 * @returns {Promise<{token:{address,symbol,decimals}, candidates: Array, chosen: Object|null, uncoveredReason: string|null}>}
 */
async function discoverMainPool(provider, chain, tokenAddress, o = {}) {
  const token = { address: lc(tokenAddress) };
  token.decimals = await readDecimals(provider, token.address, o.decimalsCache);
  token.symbol = await readTokenSymbol(provider, token.address);

  const ctx = {
    decimalsCache: o.decimalsCache || new Map(),
    quoteRates: o.quoteRates || new Map(),
    bnbUsd: o.bnbUsd ?? null,
    isNative: !!o.isNative,
    minTvlUsd: o.minTvlUsd ?? DEFAULTS.minTvlUsd,
    minNativeTvlBnb: o.minNativeTvlBnb ?? DEFAULTS.minNativeTvlBnb,
    maxStaleSec: o.maxStaleSec ?? DEFAULTS.maxStaleSec,
    coveredAddress: o.coveredPoolAddress ? lc(o.coveredPoolAddress) : null,
    nowSec: Math.floor(Date.now() / 1000),
  };

  const candidates = await enumerateCandidates(provider, chain, token.address, { isNative: ctx.isNative, extraQuotes: o.extraQuotes });
  await Promise.all(candidates.map(c => evaluateCandidate(provider, chain, c, token, ctx)));

  // TVL 降序；未算出 TVL 的（早早被淘汰）垫底
  candidates.sort((a, b) => {
    const av = a.tvlBnb ? a.tvlBnb.toNumber() : -1;
    const bv = b.tvlBnb ? b.tvlBnb.toNumber() : -1;
    return bv - av;
  });
  const chosen = candidates.find(c => c.reason === null) || null;
  let uncoveredReason = null;
  if (!chosen) uncoveredReason = candidates.length === 0 ? REASONS.NO_POOL : candidates[0].reason;
  return { token, candidates, chosen, uncoveredReason };
}

/**
 * 主币/稳定币汇率池：把 WBNB 当交易对象、quote=USDT 跑同一套发现。chosen.spot = USDT per WBNB。
 * 该池同时充当"金丝雀"（几秒一笔；长时间无成交 = 日志订阅可疑）。
 */
async function discoverNativeRate(provider, chain, o = {}) {
  const r = await discoverMainPool(provider, chain, chain.wbnb, { ...o, isNative: true, bnbUsd: null });
  if (!r.chosen) {
    throw new Error(`未找到合格的 ${chain.nativeSymbol}/稳定币汇率池（${chain.usdt}）: ${r.uncoveredReason}`);
  }
  return r;
}

/**
 * 带请求超时的 Ankr HTTP provider（池发现 / 重锚 / 探针用）。
 * - batchMaxCount:1：避免不同套餐的批量上限差异；staticNetwork：省掉网络探测调用。
 * - 每次请求整体超时 fetchTimeoutMs：ethers 默认 2 分钟，网络抖动时一次 eth_call 能挂住几十秒
 *   （2026-12-05 实盘：订阅后重锚因 TLS 握手挂起约 25 秒才失败，还连累一条健康的 WSS 被拆）。
 *   ethers 的 JsonRpcProvider 不支持自定义 fetch（fetchFunc 选项并不存在），走它自己的机制：
 *   每次请求由 _getConnection() 克隆一份 FetchRequest，把 timeout 设小即可；超时后 ethers 内部
 *   的重试也受同一个截止时间约束。test-pool-discovery.js 组6 用真 HTTP 服务守着这个钩子。
 */
class TimedJsonRpcProvider extends ethers.JsonRpcProvider {
  constructor(url, chainId, timeoutMs, options) {
    super(url, chainId, options);
    this._timeoutMs = timeoutMs;
  }

  _getConnection() {
    const conn = super._getConnection();
    conn.timeout = this._timeoutMs;
    return conn;
  }
}

function createProvider(httpUrl, chain, opts = {}) {
  const timeoutMs = opts.fetchTimeoutMs ?? 8000;
  return new TimedJsonRpcProvider(httpUrl, chain.chainId, timeoutMs, { batchMaxCount: 1, staticNetwork: true });
}

module.exports = {
  CHAINS,
  REASONS,
  DEFAULTS,
  ZERO,
  lc,
  human,
  sortTokens,
  readDecimals,
  readV2State,
  readV3State,
  anchorPool,
  readPoolSpot,
  resolveQuoteRatePool,
  resolveQuoteRateBnb,
  enumerateCandidates,
  discoverMainPool,
  discoverNativeRate,
  createProvider,
};
