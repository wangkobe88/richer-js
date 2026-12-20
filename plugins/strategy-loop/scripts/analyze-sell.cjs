#!/usr/bin/env node
'use strict';
/**
 * 卖侧诊断（182 只读；本地只跑纯函数单测，不跑重查询）。
 *
 * 用法（在 182 工作树内，service key）：
 *   node plugins/strategy-loop/scripts/analyze-sell.cjs --ids <w0Id>,<w1Id>,... [--keys w0,w1,...]
 *     [--out sell-analysis.json] [--horizon-sec 1800] [--post-window-sec 600] [--persistence-sec 600]
 *
 * 口径（docs/链上量化交易方法论.md §3.4.6 / §2.2(7)）：
 *   - 回合用 trades 按真实执行序（executed_at || created_at）FIFO 重建；卖价=回合成交加权均价，入场价=买入成本/买入数量。
 *   - 卖飞：最后一笔卖出后 600s 内最高可靠价相对卖价 ≥ +50%（强卖飞 ≥ +100%）。
 *   - 卖错：回合 ROI < 0 且卖后 600s 峰值相对入场 ≥ +50%。
 *   - 回吐：持有期最高可靠价相对入场 ≥ +50% 且回合 ROI < 20%。
 *   - 终末尖刺：卖后峰值恰好落在该 token 最后一笔 tick（随后无成交，现实中不可卖）。
 *   - 错失上限：cost × max(0, 卖后峰值相对入场% − 实际 ROI%)，仅正值。
 *   - 反证指标：exit+60s / +600s / +1800s 末价 vs 卖价 / 入场；同 token 其它回合回补标注；
 *     持有到 exit+600s 末价相对实际 ROI 的 ΔBnb。
 *   - 卖后路径只取可靠价（price_outlier!=true）且 block_time > 最后一笔卖出时刻；按 (block_number, log_index, time) 排序。
 *
 * 纯函数（computePostExitMetrics / classifyRound / aggregateClassifications / analyzeSellRounds /
 * fifoReconstructRounds）可在零 DB 零网络单测直接 require。
 */
const fs = require('fs');
const path = require('path');

const REPO_ROOT = process.env.RJ_ROOT || path.resolve(__dirname, '..', '..', '..');

const SELL_DEFAULTS = Object.freeze({
  sellFlyPct: 50,
  strongSellFlyPct: 100,
  sellMistakePostPct: 50,
  giveBackHoldingPct: 50,
  giveBackRoiMaxPct: 20,
  bigRunGainPct: 100,
  lowCaptureRoiMaxPct: 20,
  postWindowSec: 600,
  persistenceSec: 1800,
});

function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function round2(v) { return isNum(v) ? +v.toFixed(2) : null; }
function round6(v) { return isNum(v) ? +v.toFixed(6) : null; }
function median(arr) {
  const a = arr.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function pctChange(from, to) {
  if (!isNum(from) || !isNum(to) || !(from > 0) || !(to > 0)) return null;
  return (to / from - 1) * 100;
}

function tradeTs(t) {
  const raw = (t && (t.executed_at || t.created_at)) || null;
  const v = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(v) ? v : null;
}

/**
 * 按真实执行序（executed_at || created_at）FIFO 重建回合（纯函数、零 DB）。
 * 返回每个回合的买入/卖出明细、pnl/cost/roiPct、entryAtMs/exitAtMs、entryPrice/avgSellPrice。
 */
function fifoReconstructRounds(trades) {
  const rows = (trades || []).filter((t) => t && Number.isFinite(tradeTs(t)));
  const sorted = [...rows].sort((a, b) => {
    const ta = tradeTs(a);
    const tb = tradeTs(b);
    if (ta !== tb) return ta - tb;
    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  });
  const queue = [];
  const rounds = [];
  for (const t of sorted) {
    const dir = String(t.trade_direction || '').toLowerCase();
    const ts = tradeTs(t);
    if (dir === 'buy') {
      const tokens = Number(t.output_amount || 0);
      const cost = Number(t.input_amount || 0);
      if (!(tokens > 0)) continue;
      const r = {
        tokensBought: tokens, tokensSold: 0,
        cost, costRemaining: cost, received: 0,
        buys: [{ t: ts, id: t.id ?? null }], sells: [],
      };
      rounds.push(r);
      queue.push({ tokens, cost, round: r });
    } else if (dir === 'sell') {
      const tokensSold = Number(t.input_amount || 0);
      const bnb = Number(t.output_amount || 0);
      const seg = [];
      let need = tokensSold;
      for (let i = 0; i < queue.length && need > 0; i++) {
        const b = queue[i];
        const take = Math.min(need, b.tokens);
        if (take > 0) { seg.push({ b, take }); need -= take; }
      }
      const total = seg.reduce((s, x) => s + x.take, 0);
      if (!(total > 0)) continue; // 无持仓的卖出：不归任何回合
      for (const { b, take } of seg) {
        const unit = b.cost / b.tokens;
        const tokCost = unit * take;
        b.tokens -= take;
        b.cost -= tokCost;
        const bnbShare = bnb * (take / total);
        b.round.received += bnbShare;
        b.round.costRemaining = Math.max(0, b.round.costRemaining - tokCost);
        b.round.tokensSold += take;
        b.round.sells.push({ t: ts, bnb: bnbShare, tokens: take, id: t.id ?? null });
      }
      while (queue.length && queue[0].tokens <= 1e-11) queue.shift();
    }
  }
  const out = [];
  for (const r of rounds) {
    const hasSells = r.sells.length > 0;
    const entryAtMs = r.buys.length ? Math.min(...r.buys.map((b) => b.t)) : null;
    const exitAtMs = hasSells ? Math.max(...r.sells.map((s) => s.t)) : null;
    const pnl = r.received + Math.max(0, r.costRemaining) - r.cost;
    const roiPct = r.cost > 0 ? (pnl / r.cost) * 100 : 0;
    out.push({
      ...r,
      hasSells,
      entryAtMs,
      exitAtMs,
      lastBuyAtMs: r.buys.length ? r.buys[r.buys.length - 1].t : null,
      pnl,
      roiPct,
      entryPrice: r.tokensBought > 0 ? r.cost / r.tokensBought : null,
      avgSellPrice: r.tokensSold > 0 ? r.received / r.tokensSold : null,
    });
  }
  return out;
}

/** 卖后路径指标（纯函数）：postTicks=[{t(ms), price}]，卖后窗口/持久窗口/末价/终末尖刺 */
function computePostExitMetrics(round, opts = {}) {
  const o = { ...SELL_DEFAULTS, ...opts };
  const exitAtMs = round.exitAtMs;
  const sellPrice = round.avgSellPrice;
  const entryPrice = round.entryPrice;
  const ticks = Array.isArray(round.postTicks)
    ? round.postTicks.filter((t) => t && isNum(t.t) && isNum(t.price) && t.price > 0 && t.t > exitAtMs)
      .sort((a, b) => a.t - b.t)
    : [];
  const horizonEnd = exitAtMs + o.persistenceSec * 1000;
  const inHorizon = ticks.filter((t) => t.t <= horizonEnd);
  const winEnd = exitAtMs + o.postWindowSec * 1000;
  const win = inHorizon.filter((t) => t.t <= winEnd);

  let peak = null;
  for (const t of win) { if (!peak || t.price > peak.price) peak = t; }
  const afterPeak = peak ? inHorizon.filter((t) => t.t > peak.t) : [];
  const terminalSpike = !!(peak && round.tokenLastTickAtMs != null && peak.t === round.tokenLastTickAtMs && afterPeak.length === 0);
  const endAt = (sec) => {
    const bound = exitAtMs + sec * 1000;
    let last = null;
    for (const t of inHorizon) { if (t.t <= bound) last = t; else break; }
    return last;
  };
  const end60 = endAt(60);
  const end600 = endAt(600);
  const end1800 = endAt(1800);
  const vsSell = (t) => (t ? pctChange(sellPrice, t.price) : null);
  const vsEntry = (t) => (t ? pctChange(entryPrice, t.price) : null);

  return {
    noPostTicks: inHorizon.length === 0,
    noPostWindowTicks: win.length === 0,
    postTicksCount: inHorizon.length,
    peakPrice: peak ? peak.price : null,
    peakAtMs: peak ? peak.t : null,
    timeToPeakSec: peak ? round2((peak.t - exitAtMs) / 1000) : null,
    peakVsSellPct: peak ? round2(vsSell(peak)) : null,
    peakVsEntryPct: peak ? round2(vsEntry(peak)) : null,
    terminalSpike,
    sustainedAfterPeak: afterPeak.length > 0,
    end60VsSellPct: round2(vsSell(end60)),
    end60VsEntryPct: round2(vsEntry(end60)),
    end600VsSellPct: round2(vsSell(end600)),
    end600VsEntryPct: round2(vsEntry(end600)),
    end600HigherThanSell: end600 ? vsSell(end600) > 0 : null,
    end1800VsSellPct: round2(vsSell(end1800)),
    end1800VsEntryPct: round2(vsEntry(end1800)),
  };
}

/** 单回合分类（纯函数） */
function classifyRound(round, opts = {}) {
  const o = { ...SELL_DEFAULTS, ...opts };
  const m = computePostExitMetrics(round, o);
  const roiPct = isNum(round.roiPct) ? round.roiPct : 0;
  const cost = isNum(round.cost) ? round.cost : 0;
  const holdingMaxVsEntryPct = round.holdingMaxPrice != null ? pctChange(round.entryPrice, round.holdingMaxPrice) : null;
  const sellFly = m.peakVsSellPct != null && m.peakVsSellPct >= o.sellFlyPct;
  const strongSellFly = m.peakVsSellPct != null && m.peakVsSellPct >= o.strongSellFlyPct;
  const sellMistake = roiPct < 0 && m.peakVsEntryPct != null && m.peakVsEntryPct >= o.sellMistakePostPct;
  const giveBack = holdingMaxVsEntryPct != null && holdingMaxVsEntryPct >= o.giveBackHoldingPct && roiPct < o.giveBackRoiMaxPct;
  const max600GainPct = isNum(round.max600GainPct) ? round.max600GainPct : null;
  const bigRunLowCapture = max600GainPct != null ? (max600GainPct >= o.bigRunGainPct && roiPct < o.lowCaptureRoiMaxPct) : null;
  const missedUpperBnb = (m.peakVsEntryPct != null && m.peakVsEntryPct > roiPct && cost > 0)
    ? cost * (m.peakVsEntryPct - roiPct) / 100
    : 0;
  // 持有到 exit+600s 末价 vs 实际：实际净额 = cost*roi/100；末价理论净额 = cost*end600VsEntryPct/100
  const holdToEndDelta600 = m.end600VsEntryPct != null && cost > 0
    ? cost * (m.end600VsEntryPct - roiPct) / 100
    : null;
  return {
    windowKey: round.windowKey || null,
    expId: round.expId || null,
    token: round.token || null,
    symbol: round.symbol || null,
    type: round.type || 'unknown',
    exitLeg: round.exitLeg || 'unknown',
    sellPointType: round.sellPointType || null,
    ordinal: round.ordinal ?? null,
    entryAtMs: round.entryAtMs ?? null,
    exitAtMs: round.exitAtMs ?? null,
    holdingSec: (round.entryAtMs != null && round.exitAtMs != null) ? round2((round.exitAtMs - round.entryAtMs) / 1000) : null,
    pnl: round6(round.pnl) ?? 0,
    cost: round6(cost),
    roiPct: round2(roiPct),
    holdingMaxVsEntryPct: round2(holdingMaxVsEntryPct),
    max600GainPct: round2(max600GainPct),
    ...m,
    sellFly,
    strongSellFly,
    sustainedSellFly: sellFly && !m.terminalSpike,
    sellMistake,
    giveBack,
    bigRunLowCapture,
    missedUpperBnb: round6(missedUpperBnb) ?? 0,
    holdToEndDelta600: round6(holdToEndDelta600),
    rebought: Number(round.otherRoundsSameToken || 0) > 0,
  };
}

/** 一组分类结果汇总 */
function aggregateClassifications(list) {
  const n = list.length;
  const wins = list.filter((r) => r.pnl > 1e-9).length;
  const pnl = list.reduce((s, r) => s + (Number(r.pnl) || 0), 0);
  const cost = list.reduce((s, r) => s + (Number(r.cost) || 0), 0);
  const sumIf = (key) => list.reduce((s, r) => s + (isNum(r[key]) ? r[key] : 0), 0);
  const countIf = (key) => list.filter((r) => r[key] === true).length;
  return {
    n,
    wins,
    winRatePct: n ? round2(wins / n * 100) : 0,
    pnlBnb: round6(pnl),
    costBnb: round6(cost),
    roiPct: cost > 0 ? round2(pnl / cost * 100) : 0,
    sellFly: countIf('sellFly'),
    strongSellFly: countIf('strongSellFly'),
    sustainedSellFly: countIf('sustainedSellFly'),
    sellMistake: countIf('sellMistake'),
    giveBack: countIf('giveBack'),
    terminalSpike: countIf('terminalSpike'),
    noPostTicks: countIf('noPostTicks'),
    noPostWindowTicks: countIf('noPostWindowTicks'),
    rebought: countIf('rebought'),
    bigRunLowCapture: countIf('bigRunLowCapture'),
    missedUpperBnb: round6(sumIf('missedUpperBnb')),
    holdToEndDelta600: round6(sumIf('holdToEndDelta600')),
    medianRoiPct: round2(median(list.map((r) => r.roiPct))),
    medianPeakVsSellPct: round2(median(list.map((r) => r.peakVsSellPct))),
    medianHoldingSec: round2(median(list.map((r) => r.holdingSec))),
  };
}

function groupBy(list, key) {
  const m = new Map();
  for (const r of list) {
    const k = r[key] || 'unknown';
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

function groupStats(list, key, topN = 5) {
  const out = [];
  for (const [k, items] of groupBy(list, key)) {
    out.push({
      [key]: k,
      ...aggregateClassifications(items),
      topSellFly: items.filter((r) => r.sellFly).sort((a, b) => b.missedUpperBnb - a.missedUpperBnb).slice(0, topN)
        .map((r) => ({
          token: r.token, symbol: r.symbol, windowKey: r.windowKey, exitLeg: r.exitLeg,
          roiPct: r.roiPct, peakVsSellPct: r.peakVsSellPct, missedUpperBnb: r.missedUpperBnb,
          terminalSpike: r.terminalSpike, rebought: r.rebought,
        })),
    });
  }
  out.sort((a, b) => b.n - a.n);
  return out;
}

/** 全量卖侧分析（纯函数） */
function analyzeSellRounds(rounds, opts = {}) {
  const o = { ...SELL_DEFAULTS, ...opts };
  const classified = [];
  const skipped = [];
  for (const r of rounds || []) {
    if (!r || !r.hasSells || r.exitAtMs == null) { skipped.push({ token: r && r.token, reason: '无卖出/未平仓' }); continue; }
    if (!isNum(r.entryPrice) || !isNum(r.avgSellPrice)) { skipped.push({ token: r.token, reason: '入场价或卖价缺失' }); continue; }
    classified.push(classifyRound(r, o));
  }
  const recentWindowKeys = Array.isArray(o.recentWindowKeys) && o.recentWindowKeys.length ? o.recentWindowKeys : ['w0', 'w1'];
  const recentSet = new Set(recentWindowKeys);
  const recentList = classified.filter((r) => recentSet.has(r.windowKey));
  const overall = aggregateClassifications(classified);
  const byType = groupStats(classified, 'type');
  const byLeg = groupStats(classified, 'exitLeg');
  const byWindow = groupStats(classified, 'windowKey');
  const recent = {
    windowKeys: recentWindowKeys,
    ...aggregateClassifications(recentList),
  };
  const topSellFly = classified.filter((r) => r.sellFly)
    .sort((a, b) => b.missedUpperBnb - a.missedUpperBnb)
    .slice(0, 40);
  const topSellMistake = classified.filter((r) => r.sellMistake)
    .sort((a, b) => b.missedUpperBnb - a.missedUpperBnb)
    .slice(0, 25);
  return {
    options: o,
    definitions: {
      sellFly: `卖后 ${o.postWindowSec}s 内峰值 vs 成交加权卖价 ≥ +${o.sellFlyPct}%`,
      strongSellFly: `≥ +${o.strongSellFlyPct}%`,
      sustainedSellFly: '卖飞且非终末尖刺',
      sellMistake: `回合 ROI < 0 且卖后峰值 vs 入场 ≥ +${o.sellMistakePostPct}%`,
      giveBack: `持有期最高 vs 入场 ≥ +${o.giveBackHoldingPct}% 且 ROI < ${o.giveBackRoiMaxPct}%`,
      bigRunLowCapture: `入场起 600s 内最高涨幅 ≥ +${o.bigRunGainPct}% 且 ROI < ${o.lowCaptureRoiMaxPct}%`,
      terminalSpike: '卖后峰值恰好落在该 token 最后一笔 tick（不可卖）',
      missedUpperBnb: 'cost × max(0, 卖后峰值 vs 入场% − 实际 ROI%)（事后理论上限，不含滑点/税/卖不出）',
      holdToEndDelta600: 'cost × (exit+600s 末价 vs 入场% − 实际 ROI%)（持有到末价的 Δ，正=卖早了、负=卖对了）',
      rebought: '同 token 在统计范围内存在其它回合（回补标注）',
    },
    skipped: { n: skipped.length, items: skipped.slice(0, 20) },
    recentWindowKeys,
    recent,
    overall,
    byWindow,
    byType,
    byLeg,
    topSellFly,
    topSellMistake,
  };
}

async function fetchAll(mk, label) {
  const out = [];
  let cur = null;
  for (;;) {
    let q = mk();
    if (cur != null) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(`${label || 'fetch'} 查询失败: ${error.message}`);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

function nearestSignal(signals, token, ts, maxAbsMs) {
  let best = null;
  let bestD = maxAbsMs;
  for (const s of signals) {
    const st = Date.parse(s.created_at || s.t || '');
    if (!Number.isFinite(st)) continue;
    const d = Math.abs(st - ts);
    if (d <= bestD) { bestD = d; best = s; }
  }
  return best;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ids') out.ids = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--keys') out.keys = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--horizon-sec') out.persistenceSec = Number(argv[++i]);
    else if (a === '--post-window-sec') out.postWindowSec = Number(argv[++i]);
    else if (a === '--persistence-sec') out.persistenceSec = Number(argv[++i]);
    else if (a === '--sell-fly-pct') out.sellFlyPct = Number(argv[++i]);
    else if (a === '--recent-keys') out.recentWindowKeys = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.ids || !args.ids.length) {
    console.log('用法：node analyze-sell.cjs --ids id0,id1,... [--keys w0,w1,...] [--out sell-analysis.json] [--horizon-sec 1800] [--post-window-sec 600]');
    return;
  }
  const opts = { ...SELL_DEFAULTS };
  if (Number.isFinite(args.persistenceSec) && args.persistenceSec > 0) opts.persistenceSec = args.persistenceSec;
  if (Number.isFinite(args.postWindowSec) && args.postWindowSec > 0) opts.postWindowSec = args.postWindowSec;
  if (Number.isFinite(args.sellFlyPct) && args.sellFlyPct > 0) opts.sellFlyPct = args.sellFlyPct;
  if (args.recentWindowKeys) opts.recentWindowKeys = args.recentWindowKeys;
  const keys = args.keys || args.ids.map((_, i) => `w${i}`);
  if (keys.length !== args.ids.length) throw new Error('--keys 与 --ids 数量不一致');

  require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
  const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
  const db = dbManager.getClient();

  const experimentsMeta = {};
  const windows = [];
  const allRounds = [];
  const tokenRoundCounts = new Map();
  const stats = { tradesSuccessFieldMismatch: 0, openRoundsSkipped: 0, sellSignalsMissing: 0, buySignalsUnmatched: 0 };

  const rawByExp = [];
  for (let wi = 0; wi < args.ids.length; wi++) {
    const expId = args.ids[wi];
    const windowKey = keys[wi];
    const expQ = await db.from('experiments').select('id,experiment_name,status,config').eq('id', expId).maybeSingle();
    if (expQ.error) throw new Error(expQ.error.message);
    if (!expQ.data) throw new Error(`实验不存在: ${expId}`);
    const exp = expQ.data;
    const bt = (exp.config && exp.config.backtest) || {};
    windows.push({ key: windowKey, start: bt.startTime, end: bt.endTime });
    experimentsMeta[windowKey] = { id: exp.id, name: exp.experiment_name, status: exp.status, start: bt.startTime, end: bt.endTime };

    const tradesAll = await fetchAll(() => db.from('trades').select('*').eq('experiment_id', expId), `trades ${windowKey}`);
    const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
    for (const t of tradesAll) {
      const flagOk = t.success === true || t.success === 'true';
      if (engineOk(t) !== flagOk) stats.tradesSuccessFieldMismatch++;
    }
    const okTrades = tradesAll.filter(engineOk);

    const buySigs = await fetchAll(() => db.from('strategy_signals')
      .select('id,token_address,token_symbol,created_at,executed,metadata')
      .eq('experiment_id', expId).eq('signal_type', 'BUY').eq('executed', true), `buy signals ${windowKey}`);
    const sellSigs = await fetchAll(() => db.from('strategy_signals')
      .select('id,token_address,created_at,executed,metadata,reason')
      .eq('experiment_id', expId).eq('signal_type', 'SELL'), `sell signals ${windowKey}`);

    const buySigByToken = new Map();
    for (const s of buySigs) {
      const addr = String(s.token_address || '').toLowerCase();
      if (!buySigByToken.has(addr)) buySigByToken.set(addr, []);
      buySigByToken.get(addr).push({
        t: Date.parse(s.created_at),
        type: (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'unknown',
        leg: (s.metadata && s.metadata.signalGate && s.metadata.signalGate.legId) || null,
        symbol: s.token_symbol || null,
        used: false,
      });
    }
    for (const arr of buySigByToken.values()) arr.sort((a, b) => a.t - b.t);
    const sellSigByToken = new Map();
    for (const s of sellSigs) {
      const addr = String(s.token_address || '').toLowerCase();
      if (!sellSigByToken.has(addr)) sellSigByToken.set(addr, []);
      sellSigByToken.get(addr).push({
        t: Date.parse(s.created_at),
        executed: s.executed === true,
        leg: (s.metadata && (s.metadata.strategyName || s.metadata.strategyId)) || s.reason || null,
        sellPointType: (s.metadata && s.metadata.sellPointType && s.metadata.sellPointType.type) || null,
      });
    }
    for (const arr of sellSigByToken.values()) arr.sort((a, b) => a.t - b.t);

    const tradesByToken = new Map();
    for (const t of okTrades) {
      const addr = String(t.token_address || '').toLowerCase();
      if (!tradesByToken.has(addr)) tradesByToken.set(addr, []);
      tradesByToken.get(addr).push(t);
    }
    for (const [token, list] of tradesByToken) {
      const rebuilt = fifoReconstructRounds(list);
      for (const r of rebuilt) {
        if (!r.hasSells) { stats.openRoundsSkipped++; continue; }
        const firstBuyTs = r.entryAtMs;
        const arr = buySigByToken.get(token) || [];
        let bestSig = null;
        let bestD = Infinity;
        for (const sig of arr) {
          if (sig.used) continue;
          const d = firstBuyTs - sig.t;
          if (d >= -1500 && d <= 60000 && Math.abs(d) < Math.abs(bestD)) { bestSig = sig; bestD = d; }
        }
        if (bestSig) bestSig.used = true;
        else stats.buySignalsUnmatched++;
        const lastSellTs = r.exitAtMs;
        const sellArr = (sellSigByToken.get(token) || []).filter((s) => Math.abs(s.t - lastSellTs) <= 5000);
        sellArr.sort((a, b) => Number(b.executed) - Number(a.executed) || Math.abs(a.t - lastSellTs) - Math.abs(b.t - lastSellTs));
        const sellSig = sellArr[0] || null;
        if (!sellSig) stats.sellSignalsMissing++;
        allRounds.push({
          windowKey, expId, token,
          symbol: (bestSig && bestSig.symbol) || null,
          type: (bestSig && bestSig.type) || 'unknown',
          exitLeg: (sellSig && sellSig.leg) || 'unknown',
          sellPointType: (sellSig && sellSig.sellPointType) || null,
          entryAtMs: r.entryAtMs,
          exitAtMs: r.exitAtMs,
          pnl: r.pnl,
          cost: r.cost,
          roiPct: r.roiPct,
          entryPrice: r.entryPrice,
          avgSellPrice: r.avgSellPrice,
          lastBuyAtMs: r.lastBuyAtMs,
        });
      }
    }
    rawByExp.push({ expId, windowKey });
  }

  // 同 token 回合计数
  for (const r of allRounds) tokenRoundCounts.set(r.token, (tokenRoundCounts.get(r.token) || 0) + 1);
  const ordMap = new Map();
  allRounds.sort((a, b) => (a.entryAtMs || 0) - (b.entryAtMs || 0));
  for (const r of allRounds) {
    const n = (ordMap.get(r.token) || 0) + 1;
    ordMap.set(r.token, n);
    r.ordinal = n;
    r.otherRoundsSameToken = Math.max(0, (tokenRoundCounts.get(r.token) || 1) - 1);
  }

  if (!allRounds.length) throw new Error('没有可分析的已平仓回合（检查 --ids 或 trades 数据）');

  // 拉取相关 ticks（可靠价；时间范围覆盖持有期 + 卖后持久窗）
  const minTs = Math.min(...allRounds.map((r) => r.entryAtMs));
  const maxExit = Math.max(...allRounds.map((r) => r.exitAtMs));
  const upperMs = maxExit + opts.persistenceSec * 1000;
  const tokens = [...new Set(allRounds.map((r) => r.token).filter(Boolean))];
  const ticksByToken = new Map();
  const BATCH = 50;
  for (let i = 0; i < tokens.length; i += BATCH) {
    const batch = tokens.slice(i, i + BATCH);
    const rows = await fetchAll(() => db.from('wss_price_ticks')
      .select('id,token_address,price_bnb,block_time,block_number,log_index,price_outlier')
      .in('token_address', batch)
      .gte('block_time', new Date(minTs).toISOString())
      .lte('block_time', new Date(upperMs).toISOString()), `ticks batch ${i / BATCH}`);
    for (const row of rows) {
      if (row.price_outlier === true) continue;
      const price = Number(row.price_bnb);
      const t = Date.parse(row.block_time);
      if (!(price > 0) || !Number.isFinite(t)) continue;
      const addr = String(row.token_address || '').toLowerCase();
      if (!ticksByToken.has(addr)) ticksByToken.set(addr, []);
      ticksByToken.get(addr).push({
        t, price,
        bn: Number(row.block_number) || 0,
        li: Number(row.log_index) || 0,
        id: Number(row.id) || 0,
      });
    }
  }
  for (const arr of ticksByToken.values()) {
    arr.sort((a, b) => (a.bn - b.bn) || (a.li - b.li) || (a.t - b.t) || (a.id - b.id));
  }

  for (const r of allRounds) {
    const ticks = ticksByToken.get(r.token) || [];
    let holdingMaxPrice = null;
    for (const t of ticks) {
      if (t.t >= r.entryAtMs && t.t <= r.exitAtMs) {
        if (holdingMaxPrice == null || t.price > holdingMaxPrice) holdingMaxPrice = t.price;
      }
    }
    const postTicks = [];
    let lastTickT = null;
    for (const t of ticks) {
      if (lastTickT == null || t.t > lastTickT) lastTickT = t.t;
      if (t.t > r.exitAtMs && t.t <= upperMs) postTicks.push({ t: t.t, price: t.price });
    }
    r.holdingMaxPrice = holdingMaxPrice;
    r.postTicks = postTicks;
    // 末笔 tick 可信前提：该 token 最后一笔明显早于查询上界（不是被查询窗截断）
    r.tokenLastTickAtMs = (lastTickT != null && lastTickT < upperMs - 60000) ? lastTickT : null;

    let maxHoldWin = null;
    for (const t of ticks) {
      if (t.t >= r.entryAtMs && t.t <= r.entryAtMs + 600000) {
        if (maxHoldWin == null || t.price > maxHoldWin) maxHoldWin = t.price;
      }
    }
    r.max600GainPct = maxHoldWin != null ? pctChange(r.entryPrice, maxHoldWin) : null;
    delete r.entryPriceUnused;
  }

  const result = analyzeSellRounds(allRounds, opts);
  const output = {
    generatedAt: new Date().toISOString(),
    repoRoot: REPO_ROOT,
    experiments: experimentsMeta,
    windows,
    ...result,
    stats,
    notes: [
      '只读诊断；卖飞/卖错/回吐只是线索，任何卖腿调整必须走引擎五窗 A/B。',
      '近期窗口优先：recent 段聚合 recentWindowKeys（缺省 w0/w1）+ byWindow 逐窗，卖侧改进先看近期窗口。',
      '卖价=回合成交加权均价；入场价=买入成本/买入数量；卖后 600s 内峰值只取可靠价（price_outlier!=true）。',
      '终末尖刺=卖后峰值恰为该 token 最后一笔 tick（随后无成交，不可卖）；last tick 被查询窗截断时不计终末尖刺。',
      'max600GainPct 近似以入场价为基准计算（与 fire tick 基准可能略有差异）。',
    ],
  };
  const json = JSON.stringify(output, null, 2);
  if (args.out) {
    const abs = path.resolve(args.out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, json + '\n');
    console.log(`SELL_ANALYSIS_OK ${abs}`);
  } else {
    console.log(json);
  }
  const o = output.overall;
  console.log(`SELL_SUMMARY rounds=${o.n} wins=${o.wins} winRate=${o.winRatePct}% roi=${o.roiPct}% pnl=${o.pnlBnb}B sellFly=${o.sellFly} terminalSpike=${o.terminalSpike} sellMistake=${o.sellMistake} giveBack=${o.giveBack} missedUpper=${o.missedUpperBnb}B`);
}

module.exports = {
  SELL_DEFAULTS, pctChange, tradeTs, fifoReconstructRounds,
  computePostExitMetrics, classifyRound, aggregateClassifications, analyzeSellRounds,
};

if (require.main === module) {
  main().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
}
