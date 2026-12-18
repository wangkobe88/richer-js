/**
 * TPA 庄散意愿评估（conviction-v1，2026-12-18）——TPA 门的新语义内核
 *
 * 背景：旧 TPA 钱包评分（wallet-scorer.scoreV1）的降分主链是 maliciousCap —— 钱包历史
 *   「早期大额买入 / 砸盘段卖出」落在 wash/pump_dump/low_quality/low_activity 类 token 的
 *   靶向率（badBuyRatio / badSellRatio）。那是为「流水盘 / 断头台暴跌盘」时代设计的；
 *   现在流水盘已罕见，且该口径在预做市等早买场景被小分母 buck 比例主导（单样本
 *   crashLargeSellCount=1 → badSellRatio=1 → 地板 0.24），不再回答真正的问题。
 *
 * 现在要回答的两问（as-of 信号时刻、零 DB 纯函数）：
 *   1) 庄到底强不强（zhuangStrength）
 *      - 主要持仓者 = 净持仓 top N（zhuangTopN，缺省 3）
 *      - 留存：top1 / top3 / big(≥bigSharePct 流通占比) 的 holdFrac = 当前净持仓 ÷ 累计买入 token
 *        （买进没卖 = 庄还在赌；跌破 zhuangDumpLine 视为「庄已明显出货」）
 *      - 投入：top3 累计买入 BNB（真金白银承诺，饱和线 top3BuyBnbRef）
 *      - strength = 100 × (0.5 × 留存均 + 0.5 × 投入饱和比)
 *   2) 散户有没有持仓意愿（retailWillingness）
 *      - 散户 = 本盘有买入成交且不在 top3 主要持仓者之列的钱包（含已清仓/减仓的，才能反映
 *        真实「买完愿不愿意拿」——只统计仍持仓者会把跑掉的散户漏掉、留存恒等于 1）
 *      - 留存：Σ散户净持仓 ÷ Σ散户买入 token（clamp 0~1；买完就砸的散户会把它拉低）
 *      - 广度：非 top3 净持仓者数 ÷ retailCountRef
 *      - 承接率：散户买方中仍净持仓者占比
 *      - 卖压：最近 recentWindowSec 秒内 卖方成交额 ÷（买+卖）成交额；无近期成交=0
 *      - willingness = 100 × (0.4×留存 + 0.2×广度 + 0.2×承接率 + 0.2×(1−卖压))
 *   convictionScore = 100 × (0.5×zhuang/100 + 0.5×retail/100) = 0.5×zhuang + 0.5×retail
 *
 * ★钱包历史质量（wallet-history，2026-12-18 用户思路）：
 *   对每个持仓钱包取它的历史买入（as-of，不含当前代币；每 token 取首笔买入价为准）→ 该代币
 *   从首笔买入到 asOf 的非 outlier 最高价 → multiple = maxPrice / firstBuyPrice；
 *   流水盘三类（category ∈ excludeCategories，缺省 wash / high_mcap_wash / pump_dump）不计；
 *   单钱包分数 = Σ log2(max(1, multiple))（3 个 5x ≈ 6.97 > 5 个 2x = 5.0，满足用户例）；
 *   代币级 = 持仓者净持仓加权平均（top20；另出 top3 加权）。
 *   仅作为观察字段输出（conviction.walletHistory / TPAPre_walletHistoryScore）——五窗静态验证
 *   与成交 PnL 及前瞻涨幅均为弱负/近零相关（见 T397 续），不参与 hit 判定。
 *
 * 门判定 evaluateConvictionGate（命中顺序）：
 *   zhuang_dumped（top1HoldFrac < zhuangDumpLine）
 *   → weak_zhuang（zhuangStrength ≤ zhuangStrengthThr）
 *   → low_retail_willingness（retailWillingness ≤ retailWillingnessThr）
 *   → low_conviction（convictionScore ≤ convictionThr）
 *   数据不足（无 token ticks / 无净持仓者）→ available=false → 调用方 fail-open 不 hit。
 *
 * 数据口径：tokenTicks = 当前代币 as-of ticks（wallet 索引/token 索引由调用方提供）；
 *   尘 tick 门 minTickBnb（缺省 0.001，与回测/collector 同线）在函数内过滤；
 *   与 FA 持仓同口径 wallet = sender_address || trader_address（或预处理的 t.wallet）。
 *   零 DB 零网络；禁 Date.now（asOfMs 由调用方传入）。
 * 纯函数，可单测（test/_test_tpa_conviction.cjs）。
 */
'use strict';

const TPA_CONVICTION_VERSION = 'TC1';
const TPA_CONVICTION_MODEL = 'conviction-v1';

const DEFAULT_CONVICTION_LINES = Object.freeze({
  zhuangStrengthThr: 65, // 庄强度 ≤ 此线拦（0-100）
  retailWillingnessThr: 60, // 散户意愿 ≤ 此线拦（0-100）
  convictionThr: 60, // 综合意愿 ≤ 此线拦（0-100）
  zhuangDumpLine: 0.8, // top1 最大持仓者 holdFrac < 此值 = 庄已卖出 ≥20% 筹码 → 拦
});

const DEFAULT_WALLET_HISTORY_CONFIG = Object.freeze({
  enabled: true,
  // 流水盘三类按 token_profiles.category 剔除（golden-dog-miss 同口径）；未知分类不剔（无证据）
  excludeCategories: Object.freeze(['wash', 'high_mcap_wash', 'pump_dump']),
});

const DEFAULT_CONVICTION_CONFIG = Object.freeze({
  enabled: true, // TPA 门缺省语义=conviction（旧 score/ratio 仅留作观察字段）
  zhuangTopN: 3,
  bigSharePct: 5,
  retailCountRef: 15,
  top3BuyBnbRef: 2,
  recentWindowSec: 30,
  minTickBnb: 0.001,
  lines: DEFAULT_CONVICTION_LINES,
  walletHistory: DEFAULT_WALLET_HISTORY_CONFIG,
});

function _assertNum(name, v, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))) {
    throw new Error(`[TpaConviction] ${name} 非法（=${v}，须${integer ? '整数' : '有限数值'}${min !== -Infinity ? ` ≥${min}` : ''}${max !== Infinity ? ` ≤${max}` : ''}）`);
  }
  return v;
}

function _resolveLines(src) {
  const s = (src && typeof src === 'object') ? src : {};
  const pick = (k) => (s[k] != null ? Number(s[k]) : DEFAULT_CONVICTION_LINES[k]);
  return {
    zhuangStrengthThr: _assertNum('conviction.lines.zhuangStrengthThr', pick('zhuangStrengthThr'), { min: 0, max: 100 }),
    retailWillingnessThr: _assertNum('conviction.lines.retailWillingnessThr', pick('retailWillingnessThr'), { min: 0, max: 100 }),
    convictionThr: _assertNum('conviction.lines.convictionThr', pick('convictionThr'), { min: 0, max: 100 }),
    zhuangDumpLine: _assertNum('conviction.lines.zhuangDumpLine', pick('zhuangDumpLine'), { min: 0.000001, max: 1 }),
  };
}

/**
 * 合并默认 + 实验覆盖并 fail-fast 校验（tpaGate.conviction 段）。
 * @param {Object} [cfg]
 */
function _resolveWalletHistoryConfig(src) {
  const s = (src && typeof src === 'object') ? src : {};
  const ex = s.excludeCategories !== undefined ? s.excludeCategories : DEFAULT_WALLET_HISTORY_CONFIG.excludeCategories;
  if (!Array.isArray(ex) || ex.some((x) => typeof x !== 'string' || !x)) {
    throw new Error(`[TpaConviction] conviction.walletHistory.excludeCategories 非法（=${JSON.stringify(ex)}，须字符串数组）`);
  }
  return { enabled: s.enabled !== false, excludeCategories: [...ex] };
}

function resolveConvictionConfig(cfg) {
  const src = (cfg && typeof cfg === 'object') ? cfg : {};
  const d = DEFAULT_CONVICTION_CONFIG;
  const num = (k) => (src[k] != null ? Number(src[k]) : d[k]);
  return {
    enabled: src.enabled !== false,
    zhuangTopN: _assertNum('conviction.zhuangTopN', num('zhuangTopN'), { min: 1, integer: true }),
    bigSharePct: _assertNum('conviction.bigSharePct', num('bigSharePct'), { min: 0.000001, max: 100 }),
    retailCountRef: _assertNum('conviction.retailCountRef', num('retailCountRef'), { min: 1 }),
    top3BuyBnbRef: _assertNum('conviction.top3BuyBnbRef', num('top3BuyBnbRef'), { min: 0.000001 }),
    recentWindowSec: _assertNum('conviction.recentWindowSec', num('recentWindowSec'), { min: 0.001 }),
    minTickBnb: _assertNum('conviction.minTickBnb', num('minTickBnb'), { min: 0 }),
    lines: _resolveLines(src.lines),
    walletHistory: _resolveWalletHistoryConfig(src.walletHistory),
  };
}

function _tickTs(t) {
  if (typeof t.timestamp === 'number' && Number.isFinite(t.timestamp)) return t.timestamp;
  if (t.block_time != null) {
    const ms = Date.parse(t.block_time);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}
function _walletOf(t) {
  return t.wallet || t.sender_address || t.trader_address || null;
}
function _clamp01(x) {
  return Math.max(0, Math.min(1, x));
}
function _r1(x) {
  return Math.round(x * 10) / 10;
}
function _r2(x) {
  return Math.round(x * 100) / 100;
}
function _r3(x) {
  return Math.round(x * 1000) / 1000;
}
function _tickPrice(t) {
  const u = Number(t.price_usd);
  if (Number.isFinite(u) && u > 0) return u;
  const b = Number(t.price_bnb);
  if (Number.isFinite(b) && b > 0) return b;
  return 0;
}
function _r4(x) {
  return Math.round(x * 10000) / 10000;
}
function _avg(xs) {
  const a = xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
}

/**
 * 纯函数：计算 as-of 庄散意愿指标。
 * @param {Object} p
 * @param {Array<Object>} p.tokenTicks 当前代币 ticks（任意顺序；按 asOfMs 截窗 + 尘门过滤）
 * @param {Map<string,number>|Array|Object} p.netTokens 钱包→净持仓 token（faState._walletNetTokens）
 * @param {number} p.asOfMs 评估时刻（ms）
 * @param {Object} [p.config] conviction 配置（resolveConvictionConfig 同形）
 * @returns {Object} { available, reason?, model, version, zhuang:{...}, retail:{...},
 *   zhuangStrength, retailWillingness, convictionScore, ... }
 */
function computeConviction({ tokenTicks, netTokens, asOfMs, config } = {}) {
  const cfg = resolveConvictionConfig(config);
  const base = { model: TPA_CONVICTION_MODEL, version: TPA_CONVICTION_VERSION, available: false, reason: null };
  if (!Array.isArray(tokenTicks) || tokenTicks.length === 0) return { ...base, reason: 'no_token_ticks' };
  const asOf = Number.isFinite(asOfMs) && asOfMs > 0 ? asOfMs : null;
  if (asOf == null) return { ...base, reason: 'no_as_of_ms' };

  let netMap = null;
  if (netTokens instanceof Map) netMap = netTokens;
  else if (Array.isArray(netTokens)) netMap = new Map(netTokens);
  else if (netTokens && typeof netTokens === 'object') netMap = new Map(Object.entries(netTokens));
  if (!netMap) return { ...base, reason: 'no_net_tokens' };

  // 1) 当前代币 as-of 交易账本（wallet → buy/sell token & BNB）
  const windowMs = cfg.recentWindowSec * 1000;
  const windowStart = asOf - windowMs;
  const ledger = new Map();
  const recentBuyers = new Set();
  let recentBuyBnb = 0;
  let recentSellBnb = 0;
  let preTicks = 0;
  for (const t of tokenTicks) {
    if (!t) continue;
    const ts = _tickTs(t);
    if (ts == null || ts > asOf) continue;
    const bnb = Number(t.bnb_amount) || 0;
    if (bnb < cfg.minTickBnb) continue; // 尘 tick 门（与 FA/collector 同线）
    const w = _walletOf(t);
    if (!w) continue;
    const tok = Number(t.token_amount) || 0;
    let o = ledger.get(w);
    if (!o) {
      o = { bTok: 0, sTok: 0, bBnb: 0, sBnb: 0, bCnt: 0, sCnt: 0 };
      ledger.set(w, o);
    }
    if (t.trade_type === 'buy') {
      o.bTok += tok; o.bBnb += bnb; o.bCnt += 1;
      if (ts >= windowStart) { recentBuyBnb += bnb; recentBuyers.add(w); }
    } else if (t.trade_type === 'sell') {
      o.sTok += tok; o.sBnb += bnb; o.sCnt += 1;
      if (ts >= windowStart) recentSellBnb += bnb;
    }
    preTicks += 1;
  }
  if (preTicks === 0) return { ...base, reason: 'no_ticks_in_window' };

  // 2) 净持仓者（net>0，faState 口径权威）按净持仓降序
  const holders = [];
  for (const [address, netRaw] of netMap) {
    const net = Number(netRaw);
    if (Number.isFinite(net) && net > 0) holders.push({ address, net });
  }
  if (!holders.length) return { ...base, reason: 'no_positive_holders' };
  holders.sort((a, b) => b.net - a.net);
  const sumNet = holders.reduce((s, h) => s + h.net, 0);

  const holdFracOf = (address) => {
    const o = ledger.get(address);
    if (!o || !(o.bTok > 0)) return null;
    return _clamp01((o.bTok - o.sTok) / o.bTok);
  };
  const shareOf = (h) => (sumNet > 0 ? h.net / sumNet : 0);

  // 3) 庄（主要持仓者）
  const top = holders.slice(0, cfg.zhuangTopN);
  const topSet = new Set(top.map((h) => h.address));
  const big = holders.filter((h) => shareOf(h) >= cfg.bigSharePct / 100);
  const top1HoldFrac = holdFracOf(holders[0].address);
  const top3HoldFracAvg = _avg(top.map((h) => holdFracOf(h.address)));
  const bigHoldFracAvg = _avg(big.map((h) => holdFracOf(h.address)));
  const retentionVals = [top1HoldFrac, top3HoldFracAvg, bigHoldFracAvg].filter((x) => typeof x === 'number' && Number.isFinite(x));
  // 无任何留存证据 → 1（fail-open：无卖出证据不判庄走）
  const retention = retentionVals.length ? _clamp01(_avg(retentionVals)) : 1;
  const top3BuyBnbSum = top.reduce((s, h) => s + ((ledger.get(h.address) && ledger.get(h.address).bBnb) || 0), 0);
  const commitment = _clamp01(top3BuyBnbSum / cfg.top3BuyBnbRef);
  const zhuangStrength = _r1(100 * (0.5 * retention + 0.5 * commitment));

  // 4) 散户（非 topN 主要持仓者的、本盘有买入成交的钱包；含已清仓的）
  let retailBuyers = 0;
  let retailBuyersHold = 0;
  let retailBuyTok = 0;
  let retailNetTok = 0;
  let retailBuyBnb = 0;
  let retailSellBnb = 0;
  for (const [w, o] of ledger) {
    if (topSet.has(w)) continue;
    if (!(o.bTok > 0)) continue;
    retailBuyers += 1;
    const net = o.bTok - o.sTok;
    if (net > 0) retailBuyersHold += 1;
    retailBuyTok += o.bTok;
    retailNetTok += net;
    retailBuyBnb += o.bBnb;
    retailSellBnb += o.sBnb;
  }
  const retailHolders = holders.filter((h) => !topSet.has(h.address)).length;
  const retailRetention = retailBuyTok > 0 ? _clamp01(retailNetTok / retailBuyTok) : 0;
  const retailBreadth = Math.min(1, retailHolders / cfg.retailCountRef);
  const buyerHoldRate = retailBuyers > 0 ? retailBuyersHold / retailBuyers : 0;
  const recentActivity = recentBuyBnb + recentSellBnb;
  const recentSellRatio = recentActivity > 0 ? recentSellBnb / recentActivity : 0;
  let recentBuyersStillHold = 0;
  for (const w of recentBuyers) {
    const o = ledger.get(w);
    if (o && (o.bTok - o.sTok) > 0) recentBuyersStillHold += 1;
  }
  const recentHoldRate = recentBuyers.size > 0 ? recentBuyersStillHold / recentBuyers.size : null;
  const retailWillingness = _r1(100 * (0.4 * retailRetention + 0.2 * retailBreadth + 0.2 * buyerHoldRate + 0.2 * (1 - recentSellRatio)));
  const convictionScore = _r1(0.5 * zhuangStrength + 0.5 * retailWillingness);

  return {
    model: TPA_CONVICTION_MODEL,
    version: TPA_CONVICTION_VERSION,
    available: true,
    reason: null,
    tickCount: preTicks,
    holderCount: holders.length,
    zhuang: {
      topN: cfg.zhuangTopN,
      top1SharePct: _r2(100 * shareOf(holders[0])),
      top3SharePct: _r2(100 * top.reduce((s, h) => s + shareOf(h), 0)),
      bigCount: big.length,
      top1HoldFrac: top1HoldFrac == null ? null : _r4(top1HoldFrac),
      top3HoldFracAvg: top3HoldFracAvg == null ? null : _r4(top3HoldFracAvg),
      bigHoldFracAvg: bigHoldFracAvg == null ? null : _r4(bigHoldFracAvg),
      retention: _r4(retention),
      top3BuyBnbSum: _r4(top3BuyBnbSum),
      commitment: _r4(commitment),
      strength: zhuangStrength,
    },
    retail: {
      holderCount: retailHolders,
      buyerCount: retailBuyers,
      buyersStillHold: retailBuyersHold,
      buyerHoldRate: _r4(buyerHoldRate),
      buyBnb: _r2(retailBuyBnb),
      sellBnb: _r2(retailSellBnb),
      retention: _r4(retailRetention),
      breadth: _r4(retailBreadth),
      recentWindowSec: cfg.recentWindowSec,
      recentBuyBnb: _r2(recentBuyBnb),
      recentSellBnb: _r2(recentSellBnb),
      recentSellRatio: _r4(recentSellRatio),
      recentBuyers: recentBuyers.size,
      recentBuyersStillHold,
      recentHoldRate: recentHoldRate == null ? null : _r4(recentHoldRate),
      willingness: retailWillingness,
    },
    zhuangStrength,
    retailWillingness,
    convictionScore,
  };
}

/**
 * 钱包历史最高涨幅分（用户思路：钱包历史买入的代币最高涨幅打分；流水盘不算）。
 *   对 walletTicks 中 as-of 的历史买入按 token 去重取首笔买入价 → 该 token 从首笔买入到 asOf
 *   的非 outlier 最高价 → multiple = maxPrice / firstBuyPrice；单 token 贡献 log2(max(1, multiple))；
 *   例：3 个 5x（3×log2 5≈6.97）> 5 个 2x/涨1倍（5×1=5.0）> 5 个 1x（0）。
 *   流水盘类别分类（缺省 wash / high_mcap_wash / pump_dump）的 token 不计；当前代币不计（防自指）。
 *   零 DB 零网络；getTokenTicks / getTokenCategory 由调用方注入（服务用 token 索引 / token_profiles 缓存）。
 * @param {Object} p
 * @param {Array<Object>} p.walletTicks 该钱包的 as-of 全量 ticks（任意顺序；函数内按 asOfMs 截窗）
 * @param {Function} p.getTokenTicks (tokenAddress) => tick[] | null
 * @param {Function} [p.getTokenCategory] (tokenAddress) => category|null
 * @param {number} p.asOfMs
 * @param {string} [p.currentTokenAddress] 当前代币（不计入历史）
 * @param {Object} [p.config] resolveConvictionConfig 的 walletHistory 段或整段 conviction 配置
 */
function computeWalletHistoryQuality({ walletTicks, getTokenTicks, getTokenCategory, asOfMs, currentTokenAddress, config } = {}) {
  const cfg = resolveConvictionConfig(config).walletHistory;
  const base = { available: false, reason: null, score: 0, counted: 0, excluded: 0, hit2x: 0, tokens: 0, bestMultiple: 1 };
  if (!cfg.enabled) return { ...base, reason: 'disabled' };
  if (!Array.isArray(walletTicks) || !walletTicks.length) return { ...base, reason: 'no_wallet_ticks' };
  const asOf = Number.isFinite(asOfMs) && asOfMs > 0 ? asOfMs : null;
  if (asOf == null) return { ...base, reason: 'no_as_of_ms' };
  if (typeof getTokenTicks !== 'function') return { ...base, reason: 'no_token_ticks_accessor' };
  // 1) 历史买入：按 token 取首笔买入（as-of；不含当前代币）
  const first = new Map();
  for (const t of walletTicks) {
    if (!t || t.trade_type !== 'buy') continue;
    const ts = _tickTs(t);
    if (ts == null || ts > asOf) continue;
    const tok = t.token_address;
    if (!tok || tok === currentTokenAddress) continue;
    const price = _tickPrice(t);
    if (!(price > 0)) continue;
    const prev = first.get(tok);
    if (!prev || ts < prev.ts) first.set(tok, { ts, price });
  }
  const excl = new Set(cfg.excludeCategories);
  let score = 0, counted = 0, excluded = 0, hit2x = 0, best = 1;
  for (const [tok, f] of first) {
    let cat = null;
    if (typeof getTokenCategory === 'function') {
      try { cat = getTokenCategory(tok); } catch (e) { cat = null; }
    }
    if (cat && excl.has(cat)) { excluded += 1; continue; }
    let series = null;
    try { series = getTokenTicks(tok); } catch (e) { series = null; }
    if (!Array.isArray(series) || !series.length) continue;
    let maxP = 0;
    for (const st of series) {
      if (!st) continue;
      const ts = _tickTs(st);
      if (ts == null || ts < f.ts || ts > asOf) continue;
      if (st.price_outlier === true || st.outlier === true) continue;
      const p = _tickPrice(st);
      if (p > maxP) maxP = p;
    }
    if (!(maxP > 0)) continue;
    const mult = maxP / f.price;
    counted += 1;
    if (mult > 1) score += Math.log2(mult);
    if (mult >= 2) hit2x += 1;
    if (mult > best) best = mult;
  }
  return {
    available: true,
    reason: null,
    score: _r3(score),
    counted,
    excluded,
    hit2x,
    tokens: first.size,
    bestMultiple: _r2(best),
  };
}

/**
 * 代币级钱包历史质量聚合：按净持仓加权的钱包历史分（items 已按净持仓降序）。
 * @param {Array<{netTokens:number, score:number, counted?:number}>} items
 * @returns {{score:number, top3Score:number|null, holderCount:number, holdersWithHistory:number}}
 */
function aggregateWalletHistoryQuality(items) {
  const arr = Array.isArray(items) ? items : [];
  let sumNet = 0, ws = 0, sum3 = 0, ws3 = 0, withHist = 0;
  for (let i = 0; i < arr.length; i++) {
    const it = arr[i] || {};
    const net = Number(it.netTokens) || 0;
    if (!(net > 0)) continue;
    const sc = Number(it.score) || 0;
    if ((Number(it.counted) || 0) > 0) withHist += 1;
    sumNet += net; ws += sc * net;
    if (i < 3) { sum3 += net; ws3 += sc * net; }
  }
  return {
    score: sumNet > 0 ? _r3(ws / sumNet) : 0,
    top3Score: sum3 > 0 ? _r3(ws3 / sum3) : null,
    holderCount: arr.length,
    holdersWithHistory: withHist,
  };
}

/**
 * 纯函数判定核：庄散意愿门。
 * hit 顺序：zhuang_dumped → weak_zhuang → low_retail_willingness → low_conviction；
 * unavailable（available!==true）→ fail-open 不 hit。
 * @param {Object|null} conviction computeConviction 产物
 * @param {Object} [lines] resolveConvictionConfig().lines
 */
function evaluateConvictionGate(conviction, lines) {
  const ln = _resolveLines(lines);
  if (!conviction || conviction.available !== true) {
    return { hit: false, code: null, metric: null, value: null, thr: null };
  }
  const z = conviction.zhuang || {};
  const r = conviction.retail || {};
  const hf = z.top1HoldFrac;
  if (typeof hf === 'number' && Number.isFinite(hf) && hf < ln.zhuangDumpLine) {
    return { hit: true, code: 'zhuang_dumped', metric: 'top1HoldFrac', value: hf, thr: ln.zhuangDumpLine };
  }
  if (typeof conviction.zhuangStrength === 'number' && conviction.zhuangStrength <= ln.zhuangStrengthThr) {
    return { hit: true, code: 'weak_zhuang', metric: 'zhuangStrength', value: conviction.zhuangStrength, thr: ln.zhuangStrengthThr };
  }
  if (typeof r.willingness === 'number' && r.willingness <= ln.retailWillingnessThr) {
    return { hit: true, code: 'low_retail_willingness', metric: 'retailWillingness', value: r.willingness, thr: ln.retailWillingnessThr };
  }
  if (typeof conviction.convictionScore === 'number' && conviction.convictionScore <= ln.convictionThr) {
    return { hit: true, code: 'low_conviction', metric: 'convictionScore', value: conviction.convictionScore, thr: ln.convictionThr };
  }
  return { hit: false, code: null, metric: null, value: null, thr: null };
}

module.exports = {
  TPA_CONVICTION_VERSION,
  TPA_CONVICTION_MODEL,
  DEFAULT_CONVICTION_LINES,
  DEFAULT_CONVICTION_CONFIG,
  DEFAULT_WALLET_HISTORY_CONFIG,
  resolveConvictionConfig,
  computeConviction,
  computeWalletHistoryQuality,
  aggregateWalletHistoryQuality,
  evaluateConvictionGate,
};
