#!/usr/bin/env node
'use strict';
/**
 * 金狗形态扫描（182 只读）：逐只金狗读取全生命周期可靠 ticks，构建前 60 秒指标与
 * 1 分钟 / 5 分钟 K 线，输出可读的趋势形态描述（首 60s 结构 → 1m/5m 趋势 → 长期路径）。
 *
 * 用法（在 182 工作树内，service key）：
 *   node plugins/strategy-loop/scripts/golden-shape-scan.cjs \
 *     --golden <golden-dogs.json> --out <golden-shapes-w0.json> [--concurrency 4] [--max-tokens N]
 *
 * 纯函数 computeShapeProfile / buildKlineBars / classifyShape 可在零 DB 零网络单测直接 require。
 */
const fs = require('fs');
const path = require('path');

const REPO_ROOT = process.env.RJ_ROOT || path.resolve(__dirname, '..', '..', '..');

const SHAPE_LABELS = {
  instant_spike: '首2分钟急拉见顶',
  pullback_relaunch: '回调后再启动（多段拉升）',
  fast_ladder: '快速阶梯拉升',
  slow_heat: '慢热低早期活跃（长时爬升）',
  steady_climb: '稳步爬升',
  choppy_wave: '震荡上行（回撤大/方向反复）',
};

function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function pct(from, to) { if (!isNum(from) || !isNum(to) || !(from > 0)) return null; return +((to / from - 1) * 100).toFixed(2); }
function round2(v) { return isNum(v) ? +v.toFixed(2) : null; }
function round6(v) { return isNum(v) ? +v.toFixed(6) : null; }
// 链上单价常在 1e-9 ~ 1e-6 量级：按有效数字保留（不能按小数位 round 成 0）
function roundPrice(v) { return isNum(v) ? Number(v.toPrecision(6)) : null; }
function fmtPrice(v) {
  if (!isNum(v)) return '—';
  if (v !== 0 && Math.abs(v) < 0.001) return v.toExponential(3);
  return String(Number(v.toPrecision(6)));
}

/** DB 行 → 可靠 tick（纯函数；price_outlier 剔除，价格/时间非法丢弃） */
function normalizeTick(row) {
  if (!row || row.price_outlier === true) return null;
  const price = Number(row.price_bnb);
  const t = Date.parse(row.block_time);
  if (!(price > 0) || !Number.isFinite(t)) return null;
  const rawType = String(row.trade_type || '').toLowerCase();
  return {
    id: Number(row.id) || 0,
    t, price,
    bnb: Number(row.bnb_amount) || 0,
    bn: Number(row.block_number) || 0,
    li: Number(row.log_index) || 0,
    type: rawType,
    wallet: String(row.sender_address || row.trader_address || '').toLowerCase() || null,
  };
}

function sortChainOrder(ticks) {
  return [...ticks].sort((a, b) => (a.bn - b.bn) || (a.li - b.li) || (a.t - b.t) || (a.id - b.id));
}

function buildKlineBars(ticks, startMs, bucketMs) {
  const map = new Map();
  for (const tk of ticks) {
    const idx = Math.floor((tk.t - startMs) / bucketMs);
    if (!map.has(idx)) {
      map.set(idx, {
        idx, start: startMs + idx * bucketMs,
        open: tk.price, high: tk.price, low: tk.price, close: tk.price,
        buyBnb: 0, sellBnb: 0, trades: 0, buyTrades: 0, sellTrades: 0,
        wallets: new Set(), blocks: new Set(),
      });
    }
    const b = map.get(idx);
    if (tk.price > b.high) b.high = tk.price;
    if (tk.price < b.low) b.low = tk.price;
    b.close = tk.price;
    b.trades++;
    if (tk.type === 'buy') { b.buyBnb += tk.bnb; b.buyTrades++; } else { b.sellBnb += tk.bnb; b.sellTrades++; }
    if (tk.wallet) b.wallets.add(tk.wallet);
    b.blocks.add(tk.bn);
  }
  return [...map.values()].sort((a, b) => a.idx - b.idx).map((b) => ({
    idx: b.idx,
    start: new Date(b.start).toISOString(),
    open: roundPrice(b.open), high: roundPrice(b.high), low: roundPrice(b.low), close: roundPrice(b.close),
    buyBnb: round6(b.buyBnb), sellBnb: round6(b.sellBnb), volBnb: round6(b.buyBnb + b.sellBnb),
    trades: b.trades, buyTrades: b.buyTrades, sellTrades: b.sellTrades,
    wallets: b.wallets.size, blocks: b.blocks.size,
    rangePct: round2(pct(b.low, b.high)),
    changePct: round2(pct(b.open, b.close)),
  }));
}

function classifyShape(f, trend) {
  if (trend.timeToPeakSec <= 120) return 'instant_spike';
  if (trend.secondLeg) return 'pullback_relaunch';
  if (trend.peakBar1m <= 10 && trend.maxDrawdownBeforePeakPct != null && trend.maxDrawdownBeforePeakPct < 25 && trend.upBarsBeforePeak >= 3) return 'fast_ladder';
  const lowEarly = f.trades <= 8 || f.wallets <= 5;
  if (lowEarly && trend.timeToPeakSec > 300) return 'slow_heat';
  if (trend.upBarsBeforePeak >= trend.downBarsBeforePeak && (trend.maxDrawdownBeforePeakPct == null || trend.maxDrawdownBeforePeakPct <= 35)) return 'steady_climb';
  return 'choppy_wave';
}

/**
 * 单 token 形态画像（纯函数）。
 * @param {Array} rows - wss_price_ticks 行（可乱序；内部过滤/排序）
 * @param {Object} meta - {address,symbol,bucket,sub,maxChangePct,...}
 */
function computeShapeProfile(rows, meta = {}) {
  const ticks = sortChainOrder((rows || []).map(normalizeTick).filter(Boolean));
  if (!ticks.length) {
    return { ...meta, error: 'no_reliable_ticks', description: '无可靠 tick，无法构建形态。' };
  }
  const startMs = ticks[0].t;
  const lastMs = ticks[ticks.length - 1].t;
  const durationSec = Math.round((lastMs - startMs) / 1000);
  const firstPrice = ticks[0].price;
  const lastPrice = ticks[ticks.length - 1].price;

  // 前 60 秒（含首笔时刻起 60s 内）
  const first60Ticks = ticks.filter((tk) => tk.t <= startMs + 60000);
  let buyBnb = 0, sellBnb = 0, buyTrades = 0, sellTrades = 0;
  const wallets = new Set();
  const blocks = new Set();
  let high60 = -Infinity, low60 = Infinity;
  for (const tk of first60Ticks) {
    if (tk.type === 'buy') { buyBnb += tk.bnb; buyTrades++; } else { sellBnb += tk.bnb; sellTrades++; }
    if (tk.wallet) wallets.add(tk.wallet);
    blocks.add(tk.bn);
    if (tk.price > high60) high60 = tk.price;
    if (tk.price < low60) low60 = tk.price;
  }
  const firstBlock = ticks[0].bn;
  const firstBlockTicks = first60Ticks.filter((tk) => tk.bn === firstBlock);
  const firstBlockBuyWallets = new Set(firstBlockTicks.filter((tk) => tk.type === 'buy' && tk.wallet).map((tk) => tk.wallet)).size;
  const firstBlockBuyBnb = firstBlockTicks.filter((tk) => tk.type === 'buy').reduce((s, tk) => s + tk.bnb, 0);
  const first60 = {
    ticks: first60Ticks.length,
    trades: first60Ticks.length,
    buyTrades, sellTrades,
    buyBnb: round6(buyBnb), sellBnb: round6(sellBnb), netBnb: round6(buyBnb - sellBnb),
    wallets: wallets.size,
    blocks: blocks.size,
    tradesPerBlock: blocks.size ? +((first60Ticks.length / blocks.size)).toFixed(2) : null,
    oneBlockPct: first60Ticks.length ? +((firstBlockTicks.length / first60Ticks.length) * 100).toFixed(2) : null,
    firstBlockBuyWallets, firstBlockBuyBnb: round6(firstBlockBuyBnb),
    priceStart: roundPrice(firstPrice),
    priceEnd: roundPrice(first60Ticks[first60Ticks.length - 1].price),
    high: roundPrice(high60), low: roundPrice(low60),
    maxRisePct: round2(pct(firstPrice, high60)),
    maxDropPct: round2(pct(firstPrice, low60)),
    changePct: round2(pct(firstPrice, first60Ticks[first60Ticks.length - 1].price)),
    buyTradesSharePct: first60Ticks.length ? +((buyTrades / first60Ticks.length) * 100).toFixed(2) : null,
  };

  // 全生命周期峰值
  let peak = ticks[0];
  for (const tk of ticks) if (tk.price > peak.price) peak = tk;
  const timeToPeakSec = Math.round((peak.t - startMs) / 1000);
  const maxGainPct = round2(pct(firstPrice, peak.price));
  const finalGainPct = round2(pct(firstPrice, lastPrice));
  const drawdownFromPeakPct = round2(pct(peak.price, lastPrice));

  const bars1m = buildKlineBars(ticks, startMs, 60000);
  const bars5m = buildKlineBars(ticks, startMs, 300000);
  const peakBar1m = Math.floor((peak.t - startMs) / 60000);
  const prePeakBars = bars1m.filter((b) => b.idx <= peakBar1m);
  let upBarsBeforePeak = 0, downBarsBeforePeak = 0, flatBarsBeforePeak = 0, maxConsecutiveUp = 0, curUp = 0;
  let runningHigh = -Infinity;
  let maxDrawdownBeforePeakPct = 0;
  let secondLeg = false;
  let pullbackCount20 = 0;
  let newHighAfterPullback = false;
  let inPullback = false;
  for (const b of prePeakBars) {
    if (b.close > b.open) { upBarsBeforePeak++; curUp++; if (curUp > maxConsecutiveUp) maxConsecutiveUp = curUp; }
    else { curUp = 0; if (b.close < b.open) downBarsBeforePeak++; else flatBarsBeforePeak++; }
    if (b.close > runningHigh) {
      if (inPullback) { newHighAfterPullback = true; inPullback = false; }
      runningHigh = b.close;
    } else if (runningHigh > 0) {
      const dd = (runningHigh - b.close) / runningHigh * 100;
      if (dd > maxDrawdownBeforePeakPct) maxDrawdownBeforePeakPct = dd;
      if (dd >= 20 && !inPullback) { pullbackCount20++; inPullback = true; }
    }
  }
  secondLeg = newHighAfterPullback;
  const prePeakHigh = prePeakBars.reduce((m, b) => Math.max(m, b.high), 0);
  const prePeakLowAfterHigh = prePeakBars.length ? Math.min(...prePeakBars.map((b) => b.low)) : null;
  void prePeakHigh; void prePeakLowAfterHigh;
  const bars5mPeakIdx = Math.floor((peak.t - startMs) / 300000);
  const trend = {
    durationSec,
    ticksTotal: ticks.length,
    peakAt: new Date(peak.t).toISOString(),
    timeToPeakSec,
    peakPrice: roundPrice(peak.price),
    maxGainPct,
    finalGainPct,
    drawdownFromPeakPct,
    bars1mCount: bars1m.length,
    peakBar1m,
    upBarsBeforePeak,
    downBarsBeforePeak,
    flatBarsBeforePeak,
    maxConsecutiveUp,
    maxDrawdownBeforePeakPct: round2(maxDrawdownBeforePeakPct),
    pullbackCount20,
    secondLeg,
    bars5mCount: bars5m.length,
    peakBar5m: bars5mPeakIdx,
    post60ToPeakSec: round2((peak.t - (startMs + 60000)) / 1000),
    post60PriceGainToPeakPct: first60.priceEnd && peak.price ? round2(pct(first60.priceEnd, peak.price)) : null,
  };
  const shape = classifyShape(first60, trend);
  const profile = {
    ...meta,
    shape,
    shapeLabel: SHAPE_LABELS[shape],
    first60s: first60,
    trend,
    kline1m: bars1m.slice(0, 60),
    kline1mTruncated: bars1m.length > 60,
    kline5m: bars5m.slice(0, 24),
    kline5mTruncated: bars5m.length > 24,
  };
  profile.description = describeShape(profile);
  return profile;
}

function describeShape(p) {
  const f = p.first60s;
  const t = p.trend;
  const firstBlockPart = f.oneBlockPct != null && f.oneBlockPct >= 80
    ? `主要集中在首块（首块买 ${f.firstBlockBuyWallets} 钱包 / ${f.firstBlockBuyBnb} BNB）`
    : `分布于 ${f.blocks} 个区块（首块买 ${f.firstBlockBuyWallets} 钱包 / ${f.firstBlockBuyBnb} BNB）`;
  const trendPart = t.secondLeg
    ? `峰前 ${t.bars1mCount} 根 1m K 线中 ${t.upBarsBeforePeak} 涨/${t.downBarsBeforePeak} 跌，最大回撤 ${t.maxDrawdownBeforePeakPct}%，出现 ≥20% 回调后再创新高（多段拉升，回调 ${t.pullbackCount20} 次）`
    : `峰前 ${t.bars1mCount} 根 1m K 线中 ${t.upBarsBeforePeak} 涨/${t.downBarsBeforePeak} 跌（最大连涨 ${t.maxConsecutiveUp} 根），峰前最大回撤 ${t.maxDrawdownBeforePeakPct}%`;
  return `【${p.shapeLabel || p.shape}】首60s：${f.trades} 笔（买 ${f.buyTrades}/卖 ${f.sellTrades}）、成交买 ${f.buyBnb} BNB / 卖 ${f.sellBnb} BNB、${f.wallets} 个钱包、${f.blocks} 个区块，${firstBlockPart}，价格 ${fmtPrice(f.priceStart)}→${fmtPrice(f.priceEnd)}（${f.changePct >= 0 ? '+' : ''}${f.changePct}%）。`
    + ` 1m K 线：${trendPart}；见顶在第 ${t.peakBar1m + 1} 分钟（约 ${t.timeToPeakSec}s，峰值较首笔 +${t.maxGainPct}%），5m K 线共 ${t.bars5mCount} 根、见顶在第 ${t.peakBar5m + 1} 根；首 60s 末到峰值再涨 ${t.post60PriceGainToPeakPct}%（历时 ${t.post60ToPeakSec}s），末价较峰值 ${t.drawdownFromPeakPct}%、较首笔 ${t.finalGainPct >= 0 ? '+' : ''}${t.finalGainPct}%。`;
}

function loadGoldenList(file) {
  const j = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  return Array.isArray(j) ? j : (j.goldenDogs || j.tokens || j.results || []);
}

function parseArgs(argv) {
  const out = { concurrency: 4 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--golden') out.golden = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--concurrency') out.concurrency = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--max-tokens') out.maxTokens = Number(argv[++i]);
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

const TICK_COLS = 'id,token_address,trade_type,trader_address,sender_address,price_bnb,bnb_amount,block_number,block_time,log_index,price_outlier';

async function fetchTicksForToken(db, token) {
  const out = [];
  let cur = null;
  for (;;) {
    let q = db.from('wss_price_ticks').select(TICK_COLS).eq('token_address', token);
    if (cur != null) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(`ticks 查询失败 ${token}: ${error.message}`);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.golden) {
    console.log('用法：node golden-shape-scan.cjs --golden <golden-dogs.json> [--out out.json] [--concurrency 4] [--max-tokens N]');
    return;
  }
  require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
  const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
  const db = dbManager.getClient();
  let list = loadGoldenList(args.golden);
  if (Number.isFinite(args.maxTokens) && args.maxTokens > 0) list = list.slice(0, args.maxTokens);
  const profiles = new Array(list.length);
  let next = 0;
  let done = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= list.length) return;
      const g = list[i];
      const addr = String(g.address || g.token_address || '').toLowerCase();
      const meta = {
        address: addr,
        symbol: g.symbol || null,
        bucket: g.bucket || null,
        sub: g.sub || null,
        maxChangePct: g.max_change_percent ?? g.maxChangePct ?? null,
        category: g.category || null,
      };
      try {
        const rows = await fetchTicksForToken(db, addr);
        profiles[i] = computeShapeProfile(rows, meta);
      } catch (e) {
        profiles[i] = { ...meta, error: String(e.message || e), description: `扫描失败: ${e.message || e}` };
      }
      done++;
      if (done % 10 === 0) console.log(`[shape-scan] ${done}/${list.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(args.concurrency, Math.max(1, list.length)) }, () => worker()));
  const summary = { total: profiles.length, byShape: {}, byBucketShape: {}, failed: 0 };
  for (const p of profiles) {
    if (p.error) { summary.failed++; continue; }
    summary.byShape[p.shape] = (summary.byShape[p.shape] || 0) + 1;
    const key = `${p.bucket || '?'}:${p.shape}`;
    summary.byBucketShape[key] = (summary.byBucketShape[key] || 0) + 1;
  }
  const output = { generatedAt: new Date().toISOString(), source: args.golden, shapeLabels: SHAPE_LABELS, summary, tokens: profiles };
  const json = JSON.stringify(output, null, 2);
  if (args.out) {
    const abs = path.resolve(args.out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, json + '\n');
    console.log(`GOLDEN_SHAPE_OK ${abs}`);
  } else {
    console.log(json);
  }
  console.log(`GOLDEN_SHAPE_SUMMARY tokens=${profiles.length} failed=${summary.failed} shapes=${JSON.stringify(summary.byShape)}`);
}

module.exports = {
  SHAPE_LABELS, normalizeTick, sortChainOrder, buildKlineBars, classifyShape, computeShapeProfile, describeShape,
};

if (require.main === module) {
  main().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
}
