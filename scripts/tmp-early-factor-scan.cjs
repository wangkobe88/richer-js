#!/usr/bin/env node
'use strict';
// mm_early_confirm（P29 做市币早买待确认）全面因子扫描（只读；182 经 stdin 运行：node - < 本文件）
// 单元 = 本类型已执行买信号对应的 FIFO 回合（按 trade.signal_id 精确归投资格/类型，逐票与引擎官方 calculateTokenPnL 对账）
// 因子 = fire 帧 metadata.trendFactors + 派生比 + 现有因子门臂 rawHits；规则沿用 HHR 扫描口径（样本小，只定方向）
const fs = require('fs');
const path = require('path');
const { dbManager } = require('./src/services/dbManager');
const { ExperimentStatsService } = require('./src/web/services/ExperimentStatsService');
const db = dbManager.getClient();
const svc = new ExperimentStatsService();

const POOL_NAMES = {
  CUR: ['t317x12-arm-w48-1', 't317x12-arm-w48-2', 't317x12-arm-w48-3'],
  W: ['t333-arm-w48-1', 't333-arm-w48-2', 't333-arm-w48-3'],
  V: ['t329-arm-w48-1', 't329-arm-w48-2', 't329-arm-w48-3'],
};
const OUT_DIR = path.join(process.cwd(), 'logs', 'early-scan-20261216');
const EXCL_KEYS = new Set(['secToMcap40AfterEntry', 'peakProfitPct', 'profitPercent', 'realHoldDuration', 'holdDuration',
  'entryActTotalBnb30s', 'entryWeakZhuangShape', 'entryMarketCap', 'entryBundleBuyClusters', 'entryBundlePairGapSec',
  'smartBigPosRemainPct', 'smartBigPosWallets', 'lastExitKind', 'lastExitWeakZhuang', 'secSinceLastExit', 'boughtByPointType']);
const isExcluded = (k) => EXCL_KEYS.has(k) || k.startsWith('sinceEntry');

async function fetchPaged(table, expId, cols, extra, page = 500) {
  const rows = []; let off = 0;
  for (;;) {
    let q = db.from(table).select(cols).eq('experiment_id', expId);
    if (extra) q = extra(q);
    const { data, error } = await q.order('id', { ascending: true }).range(off, off + page - 1);
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < page) break;
    off += page;
  }
  return rows;
}

async function load(expId, tag) {
  const [trades, buySigs, sellSigs] = await Promise.all([
    fetchPaged('trades', expId, 'id,token_address,token_symbol,trade_direction,trade_status,success,input_amount,output_amount,unit_price,created_at,executed_at,signal_id'),
    fetchPaged('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,reason,metadata', (q) => q.eq('action', 'buy').eq('executed', true), 150),
    fetchPaged('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,reason,metadata', (q) => q.eq('action', 'sell'), 200),
  ]);
  const sigById = new Map();
  for (const s of buySigs) sigById.set(s.id, s);
  for (const s of sellSigs) sigById.set(s.id, s);
  const okTrades = trades.filter((t) => t.trade_status === 'success');
  const byTok = new Map();
  for (const t of okTrades) {
    const a = String(t.token_address || '').toLowerCase();
    if (!byTok.has(a)) byTok.set(a, []);
    byTok.get(a).push(t);
  }
  const rounds = [];
  let unmatchedBuy = 0, unmatchedSell = 0, reconBad = 0;
  for (const [addr, tokTrades] of byTok) {
    const sorted = [...tokTrades].sort((a, b) =>
      (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at)) ||
      (new Date(a.executed_at || 0) - new Date(b.executed_at || 0)) ||
      String(a.id).localeCompare(String(b.id)));
    const queue = [];
    const tokRounds = [];
    let received = 0, spent = 0;
    for (const t of sorted) {
      const isBuy = t.trade_direction === 'buy' || t.trade_direction === 'BUY';
      if (isBuy) {
        const out = Number(t.output_amount || 0), cost = Number(t.input_amount || 0);
        if (!(out > 0)) continue;
        const sig = sigById.get(t.signal_id) || null;
        if (!sig) unmatchedBuy++;
        const type = sig?.metadata?.pointType?.type || 'unknown';
        const r = { type, sym: t.token_symbol || sig?.token_symbol || addr.slice(0, 10), addr, cost, received: 0, soldCost: 0, remainingCost: 0, pnl: 0, roiPct: 0,
          buyTrade: t, buySig: sig, sells: [], expTag: tag, expId };
        tokRounds.push(r);
        queue.push({ tokens: out, cost, round: r });
        spent += cost;
      } else {
        let amt = Number(t.input_amount || 0), bnb = Number(t.output_amount || 0);
        const ssig = sigById.get(t.signal_id) || null;
        if (!ssig) unmatchedSell++;
        const seg = [];
        let need = amt;
        for (let i = 0; i < queue.length && need > 0; i++) {
          const b = queue[i];
          const take = Math.min(need, b.tokens);
          if (take > 0) { seg.push({ b, take }); need -= take; }
        }
        const total = seg.reduce((s, x) => s + x.take, 0);
        if (total <= 0) { received += bnb; continue; }
        const seenRounds = new Set();
        for (const { b, take } of seg) {
          const unit = b.cost / b.tokens;
          const tokCost = unit * take;
          b.tokens -= take; b.cost -= tokCost;
          b.round.received += bnb * (take / total);
          b.round.soldCost += tokCost;
          if (!seenRounds.has(b.round)) {
            seenRounds.add(b.round);
            b.round.sells.push({ trade: t, sig: ssig, bnbShare: bnb * (take / total) });
          }
        }
        received += bnb;
        while (queue.length && queue[0].tokens <= 1e-11) queue.shift();
      }
    }
    for (const r of tokRounds) {
      r.remainingCost = Math.max(0, r.cost - r.soldCost);
      r.pnl = r.received + r.remainingCost - r.cost;
      r.roiPct = r.cost > 0 ? (r.pnl / r.cost) * 100 : 0;
    }
    const remainingCost = queue.reduce((s, b) => s + b.cost, 0);
    const mine = received + remainingCost - spent;
    const official = svc.calculateTokenPnL(addr, trades);
    const offPnl = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
    if (Math.abs(mine - offPnl) > 1e-9) reconBad++;
    rounds.push(...tokRounds);
  }
  // 本类型回合（买信号分类为 mm_early_confirm）
  const early = rounds.filter((r) => r.type === 'mm_early_confirm' && r.buySig);
  for (const r of early) {
    const md = r.buySig.metadata || {};
    const tfRaw = md.trendFactors || {};
    const tf = {};
    let exclN = 0;
    for (const [k, v] of Object.entries(tfRaw)) {
      if (isExcluded(k)) { if (typeof v === 'number' && Number.isFinite(v)) exclN++; }
      else tf[k] = v;
    }
    const fc = md.factorCheck || null;
    const hits = new Set([...(fc?.rawHits || []), ...(fc?.computed?.rawHits || []), ...(fc?.arms || []), ...(fc?.computed?.arms || [])]);
    for (const g of fc?.gates || []) if (g.hit === true && g.id) hits.add(g.id);
    // 离场形态
    const premSells = r.sells.filter((s) => s.sig && s.sig.metadata && s.sig.metadata.strategyId === 'premiseExit');
    let kind = 'confirmed';
    let sub = 'confirmed';
    let gateCode = null;
    if (premSells.length > 0) {
      kind = 'premiseExit';
      const nm = premSells[0].sig.metadata.strategyName || premSells[0].sig.reason || '';
      if (nm.includes('确认腿的门拒')) {
        sub = 'gateReject';
        const m = nm.match(/\(确认腿的门拒 ([^)]+)\)/);
        gateCode = m ? m[1] : nm;
      } else {
        sub = 'timeout';
      }
    } else {
      // confirmed：确认后走常规卖腿（或期末仍持有）
      const legs = [...new Set(r.sells.map((s) => (s.sig && s.sig.metadata && (s.sig.metadata.strategyId || s.sig.metadata.strategyName)) || 'unknown'))];
      sub = legs.length ? legs.join('+') : (r.remainingCost > 0 ? 'held' : 'no-sell');
    }
    r.tf = tf; r.hits = hits; r.exclN = exclN;
    r.kind = kind; r.sub = sub; r.gateCode = gateCode;
    r.buyTs = r.buySig.created_at;
    r.sigId = r.buySig.id;
    r.exitLegs = [...new Set(r.sells.map((s) => (s.sig && s.sig.metadata && (s.sig.metadata.strategyId || s.sig.metadata.strategyName)) || 'unknown'))];
  }
  const allEarly = rounds.filter((r) => r.type === 'mm_early_confirm');
  return { early, unmatchedBuy, unmatchedSell, reconBad, allEarlyN: allEarly.length, withSig: early.length, tokN: byTok.size };
}

function derived(x) {
  const t = x.tf;
  const g = (k) => (typeof t[k] === 'number' && Number.isFinite(t[k]) ? t[k] : null);
  const div = (a, b) => (a != null && b != null && b !== 0 ? a / b : null);
  const d = {};
  d.__mc_over_min180 = div(g('marketCap'), g('minMcap180s'));
  d.__mc_over_min300 = div(g('marketCap'), g('minMcap300s'));
  d.__min180_over_min300 = div(g('minMcap180s'), g('minMcap300s'));
  d.__curvs_minus_mincurvs = (g('currentVsLaunchPct') != null && g('minCurVs180sPct') != null) ? g('currentVsLaunchPct') - g('minCurVs180sPct') : null;
  d.__act30_over_act300avg = div(g('actTotalBnb30s'), g('actTotalBnb300s') != null ? g('actTotalBnb300s') / 10 : null);
  d.__act10_over_act300avg = div(g('actTotalBnb'), g('actTotalBnb300s') != null ? g('actTotalBnb300s') / 30 : null);
  d.__buy_over_sell_vol = div(g('buyVolumeBnb'), g('sellVolumeBnb'));
  d.__b2w_minus_launchBig = (g('bundle2WalletBnbSharePct') != null && g('launchBigBuySharePct') != null) ? g('bundle2WalletBnbSharePct') - g('launchBigBuySharePct') : null;
  d.__holders_over_trades = div(g('holdersExDust'), g('tradeCount'));
  d.__age_minus_180 = g('tokenAgeSec') != null ? g('tokenAgeSec') - 180 : null;
  d.__trades_per_sec_180 = g('relTrades180s') != null ? g('relTrades180s') / 180 : null;
  d.__reltr300_minus_reltr180 = (g('relTrades300s') != null && g('relTrades180s') != null) ? g('relTrades300s') - g('relTrades180s') : null;
  d.__machine_over_buyvol = div(g('machineNetBuy180'), g('buyVolumeBnb'));
  d.__machine_over_act300 = div(g('machineNetBuy180'), g('actTotalBnb300s'));
  d.__machine_over_act30 = div(g('machineNetBuy180'), g('actTotalBnb30s'));
  d.__machine_over_lifetimevol = div(g('machineNetBuy180'), g('lifetimeBuyVolumeBnb'));
  d.__sell_share_10s = div(g('actSellBnb'), g('actTotalBnb'));
  d.__buy_share_10s = div(g('actBuyBnb'), g('actTotalBnb'));
  d.__avg_trade_10s = div(g('actTotalBnb'), g('actTrades'));
  d.__mc_per_holder = div(g('marketCap'), g('holdersExDust'));
  d.__buyers_per_trader = div(g('actBuyers'), g('actTraders'));
  d.__bundle2_over_b2count = div(g('bundle2WalletBnbSharePct'), g('bundle2WalletCount'));
  d.__top1_over_top2 = div(g('top1HolderCircPct'), g('top2HolderCircPct'));
  d.__rise_concentration_x_rise = (g('riseConcentrationPct') != null && g('riseLegAmplPct') != null) ? g('riseConcentrationPct') * g('riseLegAmplPct') / 100 : null;
  d.__famous_over_machine = div(g('famousBuySharePct'), g('machineNetBuy180'));
  return d;
}

function stat(arr) {
  if (!arr.length) return { n: 0, wr: null, roi: null, net: 0, cost: 0 };
  const net = arr.reduce((s, x) => s + x.pnl, 0);
  const cost = arr.reduce((s, x) => s + x.cost, 0);
  return { n: arr.length, wr: arr.filter((x) => x.pnl > 0).length / arr.length * 100, roi: cost > 0 ? net / cost * 100 : null, net, cost };
}
const sgn = (x, n = 3) => (x >= 0 ? '+' : '') + x.toFixed(n);
const fmt = (s) => !s.n ? '   0    -        -         -   '
  : `${String(s.n).padStart(4)} ${s.wr.toFixed(0).padStart(4)}% ${(s.roi >= 0 ? '+' : '') + s.roi.toFixed(1).padStart(6)}% ${(s.net >= 0 ? '+' : '') + s.net.toFixed(3).padStart(7)}B`;
const cell = (m) => fmt(stat(m));

(async () => {
  const lines = [];
  const P = (s = '') => { lines.push(s); };
  const POOLS = {};
  for (const [pool, names] of Object.entries(POOL_NAMES)) {
    const { data: exps, error } = await db.from('experiments').select('id,experiment_name').in('experiment_name', names);
    if (error) throw error;
    POOLS[pool] = {};
    for (let i = 0; i < names.length; i++) {
      const row = exps.find((e) => e.experiment_name === names[i]);
      if (!row) throw new Error(`experiment not found: ${names[i]}`);
      POOLS[pool][`w${i + 1}`] = row.id;
    }
    P(`[pool ${pool}] ${names.map((n) => `${n}=${POOLS[pool]['w' + (names.indexOf(n) + 1)].slice(0, 8)}`).join(' ')}`);
  }
  const data = {};
  for (const [pool, ws] of Object.entries(POOLS)) {
    data[pool] = {};
    for (const [w, expId] of Object.entries(ws)) {
      const r = await load(expId, `${pool}-${w}`);
      for (const x of r.early) x.dv = derived(x);
      data[pool][w] = r.early;
      P(`[load] ${pool}-${w} 本类型回合=${r.early.length}（含无买信号 ${r.allEarlyN - r.withSig}）未匹配买信号=${r.unmatchedBuy} 未匹配卖信号=${r.unmatchedSell} 对账失败票=${r.reconBad} 票数=${r.tokN}`);
    }
  }

  P('\n════════ 0. mm_early_confirm 回合基线（按三窗 / 按池） ════════');
  for (const [pool, ws] of Object.entries(data)) {
    for (const [w, list] of Object.entries(ws)) {
      const s = stat(list);
      P(`${pool.padEnd(4)} ${w} | ${fmt(s)} | 成本 ${s.cost.toFixed(2)}B`);
    }
    const all = Object.values(ws).flat();
    P(`${pool.padEnd(4)} 合计 | ${fmt(stat(all))} | 成本 ${stat(all).cost.toFixed(2)}B`);
  }

  P('\n════════ 1. 结果形态分布（前提未确认离场 / 确认帧门拒 / 确认后常规离场） ════════');
  for (const pool of Object.keys(data)) {
    P(`\n[${pool}]`);
    const all = Object.values(data[pool]).flat();
    const groups = new Map();
    for (const x of all) {
      const k = x.kind === 'premiseExit' ? `premiseExit:${x.sub}${x.gateCode ? ' <' + x.gateCode + '>' : ''}` : `confirmed:${x.exitLegs.join(',') || 'held'}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(x);
    }
    for (const [k, arr] of [...groups.entries()].sort((a, b) => stat(a[1]).net - stat(b[1]).net)) {
      P(` ${k.slice(0, 70).padEnd(70)} | ${cell(arr)} | 成本 ${stat(arr).cost.toFixed(2)}B`);
    }
    // 粗分 kind
    for (const [label, pred] of [['前提未确认(超时)', (x) => x.kind === 'premiseExit' && x.sub === 'timeout'], ['确认帧门拒', (x) => x.kind === 'premiseExit' && x.sub === 'gateReject'], ['确认后常规离场', (x) => x.kind === 'confirmed']]) {
      const a = all.filter(pred);
      const s = stat(a);
      P(`  〔${label}〕 ${fmt(s)} | 占回合 ${(a.length / all.length * 100).toFixed(0)}% | 最大盈 ${a.length ? Math.max(...a.map((x) => x.pnl)).toFixed(3) : '-'} 最大亏 ${a.length ? Math.min(...a.map((x) => x.pnl)).toFixed(3) : '-'}`);
    }
  }

  P('\n════════ 2. 逐回合明细（CUR 三窗；净额升序） ════════');
  {
    const all = Object.values(data.CUR).flat().sort((a, b) => a.pnl - b.pnl);
    for (const x of all) {
      P(` ${x.expTag} ${String(x.buyTs || '').slice(5, 19)} ${String(x.sym).slice(0, 12).padEnd(12)} pnl=${sgn(x.pnl, 4)} roi=${sgn(x.roiPct, 0).padStart(5)}% cost=${x.cost.toFixed(2)} kind=${x.kind === 'premiseExit' ? x.sub + (x.gateCode ? '(' + x.gateCode.replace('fp:factor_gate_', '') + ')' : '') : 'confirmed'} ex=${JSON.stringify(x.exitLegs)} `);
    }
  }

  function evaluate(ws, pred) {
    const hit = {}, keep = {};
    for (const w of ['w1', 'w2', 'w3']) { hit[w] = ws[w].filter(pred); keep[w] = ws[w].filter((x) => !pred(x)); }
    const pooled = stat([...hit.w1, ...hit.w2, ...hit.w3]);
    const keepPooled = stat([...keep.w1, ...keep.w2, ...keep.w3]);
    return { hit, keep, pooled, keepPooled };
  }
  const ruleOld = (r, total) => {
    const share = r.pooled.n / total;
    return ['w1', 'w2', 'w3'].every((w) => r.hit[w].length >= 5 && stat(r.hit[w]).roi < 0) && share >= 0.03 && share <= 0.60 && r.pooled.roi <= -4;
  };
  const ruleRelax = (r, total) => {
    const share = r.pooled.n / total;
    return ['w1', 'w2', 'w3'].every((w) => r.hit[w].length >= 3 && stat(r.hit[w]).roi < 0) && share >= 0.05 && share <= 0.60 && r.pooled.roi <= -4;
  };
  const ruleLoose = (r, total) => {
    const share = r.pooled.n / total;
    return ['w1', 'w2', 'w3'].every((w) => r.hit[w].length >= 2 && stat(r.hit[w]).net < 0) && share >= 0.05 && share <= 0.60 && r.pooled.net < 0;
  };

  function scanPool(pool, { titlePrefix, rule, ruleLooseOn, ruleRelaxOn, showTopRelaxed }) {
    const ws = data[pool];
    const total = ws.w1.length + ws.w2.length + ws.w3.length;
    P(`\n\n############################################################\n# ${titlePrefix}（${total} 回合：${ws.w1.length}/${ws.w2.length}/${ws.w3.length}）\n############################################################`);

    // A. existing arm rawHits
    const armIds = new Set();
    for (const w of ['w1', 'w2', 'w3']) for (const x of ws[w]) for (const h of x.hits) armIds.add(h);
    const armRs = [...armIds].map((id) => ({ name: id, ...evaluate(ws, (x) => x.hits.has(id)) }));
    armRs.sort((a, b) => a.pooled.net - b.pooled.net);
    P(`\n${titlePrefix} A. 现有因子门臂 rawHits 逐条（池化命中 ≥3%）`);
    for (const r of armRs.filter((r) => r.pooled.n / total >= 0.03)) {
      P(`${r.name.padEnd(32)} | w1 ${cell(r.hit.w1)} | w2 ${cell(r.hit.w2)} | w3 ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 占比 ${(r.pooled.n / total * 100).toFixed(0)}% | 留 ${fmt(r.keepPooled)}`);
    }

    // B. mechanism fixed thresholds
    const T = (key, list, op) => list.map((v) => ({ name: `${key} ${op} ${v}`, ...evaluate(ws, (x) => {
      const t = x.tf[key]; if (typeof t !== 'number' || !Number.isFinite(t)) return false;
      return op === '>=' ? t >= v : t < v;
    }) }));
    const mech = [
      ...T('machineNetBuy180', [0.15, 0.19, 0.22, 0.25, 0.3, 0.35, 0.4, 0.5], '>='),
      ...T('bundle2WalletBnbSharePct', [60, 70, 75, 80, 85, 90, 95], '>='),
      ...T('relTrades180s', [20, 30, 50, 80, 100, 150], '>='),
      ...T('tokenAgeSec', [5, 8, 10, 15, 30, 60], '<'),
      ...T('holdersExDust', [15, 20, 25, 30, 40], '<'),
      ...T('actTotalBnb30s', [1, 1.5, 2, 2.5, 3, 4.5], '>='),
      ...T('top2HolderCircPct', [20, 25, 30, 40, 50, 60], '>='),
      ...T('marketCap', [8, 10, 13, 16, 18, 20, 22], '>='),
      ...T('marketCap', [8, 10, 13, 16, 18, 20, 22], '<'),
      ...T('tradesPerSecSinceLaunch', [0.5, 0.8, 1, 1.5, 2, 3], '>='),
      ...T('mcapFromPeakPct', [5, 10, 20, 30, 40], '>='),
      ...T('athVsFloorPct', [100, 150, 200, 250, 300, 400], '>='),
      ...T('currentVsLaunchPct', [80, 100, 120, 150, 180, 200], '>='),
      ...T('currentVsLaunchPct', [100, 120, 150, 180], '<'),
      ...T('priceVsMean180Pct', [8, 12, 16, 20, 25], '>='),
      ...T('chg60Pct', [0, 5, 10, 15, 20, 30], '>='),
      ...T('chg60Pct', [0, 5, 10], '<'),
      ...T('chg10Pct', [20, 40, 60, 80, 100], '>='),
      ...T('bundle4WalletBuyerSharePct', [50, 60, 70, 80], '>='),
      ...T('famousBuySharePct', [5, 8, 12, 20], '>='),
      ...T('tradedBlkCount', [5, 6, 7, 10, 20, 30], '>='),
      ...T('minMaxBlockSpan', [5, 6, 7, 10, 15], '>='),
      ...T('firstBlockBuySupplyPct', [5, 10, 15, 18], '>='),
      ...T('launchBundleClusterSharePct', [20, 25, 30, 35], '>='),
    ];
    const mechD = [
      ['__mc_over_min180', [1.15, 1.3, 1.5, 1.65, 2], '>='],
      ['__act30_over_act300avg', [1.5, 2, 3, 4], '>='],
      ['__act10_over_act300avg', [1.5, 2, 3, 4], '>='],
      ['__trades_per_sec_180', [0.17, 0.28, 0.44, 0.56, 0.83], '>='],
      ['__machine_over_buyvol', [0.02, 0.04, 0.06, 0.1], '>='],
      ['__machine_over_act300', [0.05, 0.1, 0.2, 0.3], '>='],
      ['__machine_over_lifetimevol', [0.02, 0.04, 0.06, 0.1], '>='],
      ['__sell_share_10s', [0.1, 0.2, 0.3], '>='],
      ['__avg_trade_10s', [0.1, 0.2, 0.3, 0.5], '>='],
      ['__mc_per_holder', [0.2, 0.3, 0.5, 0.8], '>='],
      ['__rise_concentration_x_rise', [20, 30, 40, 60], '>='],
      ['__buy_over_sell_vol', [5, 10, 20], '>='],
    ].flatMap(([key, list, op]) => list.map((v) => ({ name: `${key} ${op} ${v}`, ...evaluate(ws, (x) => {
      const t = x.dv[key]; if (t == null) return false;
      return op === '>=' ? t >= v : t < v;
    }) })));
    const allMech = [...mech, ...mechD];
    const passMech = allMech.filter((r) => rule(r, total)).sort((a, b) => a.pooled.net - b.pooled.net);
    P(`\n${titlePrefix} B. 机制固定阈值：过线 ${passMech.length} 条（按池化净额升序）`);
    for (const r of passMech) {
      P(`${r.name.padEnd(40)} | w1 ${cell(r.hit.w1)} | w2 ${cell(r.hit.w2)} | w3 ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 占比 ${(r.pooled.n / total * 100).toFixed(0)}% | 留 ${fmt(r.keepPooled)}`);
    }
    if (!passMech.length) {
      P(' （无过线；下列为命中池化净额最负的 15 条，仅供观察，不视为候选）');
      for (const r of allMech.filter((r) => r.pooled.n / total >= 0.05).sort((a, b) => a.pooled.net - b.pooled.net).slice(0, 15)) {
        P(`${r.name.padEnd(40)} | w1 ${cell(r.hit.w1)} | w2 ${cell(r.hit.w2)} | w3 ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 占比 ${(r.pooled.n / total * 100).toFixed(0)}%`);
      }
    }

    // C. full factor scan
    const keys = new Set();
    for (const w of ['w1', 'w2', 'w3']) for (const x of ws[w]) { for (const k of Object.keys(x.tf)) keys.add(k); for (const k of Object.keys(x.dv)) keys.add(k); }
    const poolRows = [...ws.w1, ...ws.w2, ...ws.w3];
    const quant = (arr, p) => { const a = arr.slice().sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
    const runScan = (ruleFn, shareMin, shareMax) => {
      const mined = [];
      for (const key of keys) {
        const get = (x) => (key in x.dv ? x.dv[key] : x.tf[key]);
        const vals = poolRows.map(get).filter((v) => typeof v === 'number' && Number.isFinite(v));
        if (vals.length < poolRows.length * 0.5) continue;
        if (new Set(vals).size < 5) continue;
        for (const p of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
          const thr = quant(vals, p);
          for (const op of ['>=', '<']) {
            const r = evaluate(ws, (x) => {
              const t = get(x); if (typeof t !== 'number' || !Number.isFinite(t)) return false;
              return op === '>=' ? t >= thr : t < thr;
            });
            const share = r.pooled.n / total;
            if (share < shareMin || share > shareMax) continue;
            if (!ruleFn(r, total)) continue;
            mined.push({ key, op, thr, p, share, r });
          }
        }
      }
      mined.sort((a, b) => a.r.pooled.net - b.r.pooled.net);
      const bestByKey = new Map();
      for (const m of mined) if (!bestByKey.has(m.key)) bestByKey.set(m.key, m);
      return { mined, bestByKey };
    };
    const { mined, bestByKey } = runScan(rule, 0.03, 0.60);
    const line = (m) => `${(`${m.key} ${m.op} ${Number.isInteger(m.thr) ? m.thr : m.thr.toFixed(4)}`).padEnd(44)} | ${cell(m.r.hit.w1)} | ${cell(m.r.hit.w2)} | ${cell(m.r.hit.w3)} | 池化 ${fmt(m.r.pooled)} | 占比 ${(m.share * 100).toFixed(0)}% | 留 ${fmt(m.r.keepPooled)}`;
    P(`\n${titlePrefix} C. 全因子扫描过线：${mined.length} 切片 / ${bestByKey.size} 因子（每因子只列池化最负一条）`);
    for (const m of [...bestByKey.values()].slice(0, 60)) P(line(m));
    if (!bestByKey.size) P(' （无过线）');

    if (ruleRelaxOn) {
      const { mined: m2, bestByKey: b2 } = runScan(ruleRelax, 0.05, 0.60);
      P(`\n${titlePrefix} C-relaxed. 放宽规则（各窗 N≥3 ∧ ROI<0 ∧ 池化 ROI≤−4% ∧ 占比 5~60%）：${m2.length} 切片 / ${b2.size} 因子（每因子只列池化最负一条，前 40）`);
      for (const m of [...b2.values()].slice(0, 40)) P(line(m));
      if (!b2.size) P(' （无过线）');
    }
    if (ruleLooseOn) {
      const { mined: m3, bestByKey: b3 } = runScan(ruleLoose, 0.05, 0.60);
      P(`\n${titlePrefix} C-loose. 观察线（各窗 N≥2 ∧ 各窗净额<0 ∧ 池化净额<0 ∧ 占比 5~60%；仅供方向观察，噪声大）：${m3.length} 切片 / ${b3.size} 因子（每因子最负一条，前 30）`);
      for (const m of [...b3.values()].slice(0, 30)) P(line(m));
      if (!b3.size) P(' （无）');
    }

    // D low-cardinality
    P(`\n${titlePrefix} D. 低基数键逐值（过线）`);
    let dHit = 0;
    for (const key of keys) {
      const get = (x) => (key in x.dv ? x.dv[key] : x.tf[key]);
      const vals = poolRows.map(get).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (vals.length < poolRows.length * 0.5) continue;
      const uniq = [...new Set(vals)];
      if (uniq.length > 6 || uniq.length < 2) continue;
      for (const v of uniq) {
        const r = evaluate(ws, (x) => get(x) === v);
        if (r.pooled.n / total < 0.05) continue;
        if (!rule(r, total)) continue;
        dHit++;
        P(`${(key + ' == ' + v).padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 占比 ${(r.pooled.n / total * 100).toFixed(0)}% | 留 ${fmt(r.keepPooled)}`);
      }
    }
    if (!dHit) P(' （无过线）');
    return { total };
  }

  scanPool('CUR', { titlePrefix: 'CUR', rule: ruleOld, ruleLooseOn: true, ruleRelaxOn: true, showTopRelaxed: true });

  // 基线确认：早买回合里 premise timeout / gateReject 的分布之外，也扫「是否确认」的差异（仅观察）
  P('\n════════ 3. 确认 vs 未确认 的 fire 帧因子差（中位数，仅观察） ════════');
  {
    const all = Object.values(data.CUR).flat();
    const conf = all.filter((x) => x.kind === 'confirmed');
    const fail = all.filter((x) => x.kind === 'premiseExit');
    const keysT = new Set();
    for (const x of all) for (const k of Object.keys(x.tf)) keysT.add(k);
    const med = (arr) => { if (!arr.length) return null; const a = arr.slice().sort((u, v) => u - v); return a[Math.floor(a.length / 2)]; };
    const rows = [];
    for (const k of keysT) {
      const a = conf.map((x) => x.tf[k]).filter((v) => typeof v === 'number' && Number.isFinite(v));
      const b = fail.map((x) => x.tf[k]).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (a.length < conf.length * 0.5 || b.length < fail.length * 0.5) continue;
      if (new Set([...a, ...b]).size < 5) continue;
      const ma = med(a), mb = med(b);
      if (ma == null || mb == null) continue;
      const scale = Math.max(...[...a, ...b].map((v) => Math.abs(v)), 1e-9);
      rows.push({ k, conf: ma, fail: mb, diff: (ma - mb) / scale });
    }
    rows.sort((u, v) => Math.abs(v.diff) - Math.abs(u.diff));
    P(`confirmed ${conf.length} 回合 / premiseExit ${fail.length} 回合；按标准化中位差 top 20：`);
    for (const r of rows.slice(0, 20)) P(` ${r.k.padEnd(36)} confirmed=${r.conf.toFixed(4)}  premiseExit=${r.fail.toFixed(4)}  normDiff=${r.diff.toFixed(2)}`);
  }

  // ───── 4. 候选阈值曲线（CUR 各窗） ─────
  function curve(pool, key, op, list) {
    const ws = data[pool];
    const total = ws.w1.length + ws.w2.length + ws.w3.length;
    P(`\n[${pool}] ${key} ${op}:`);
    for (const v of list) {
      const pred = (x) => { const t = key in x.dv ? x.dv[key] : x.tf[key]; if (typeof t !== 'number' || !Number.isFinite(t)) return false; return op === '>=' ? t >= v : t < v; };
      const r = evaluate(ws, pred);
      P(`  ${String(v).padEnd(8)} | w1 ${cell(r.hit.w1)} | w2 ${cell(r.hit.w2)} | w3 ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 占比 ${(r.pooled.n / total * 100).toFixed(0)}% | 留 ${fmt(r.keepPooled)}`);
    }
  }
  P('\n════════ 4. 候选因子阈值曲线（CUR，三窗各列） ════════');
  curve('CUR', 'athVsFloorPct', '>=', [100, 120, 130, 140, 150, 160, 175, 200, 250]);
  curve('CUR', 'currentVsLaunchPct', '>=', [110, 120, 130, 140, 150, 153, 160, 170, 180, 190]);
  curve('CUR', 'currentVsFloorPct', '>=', [110, 120, 130, 140, 150, 153, 160, 170]);
  curve('CUR', 'launchConstVsPct', '>=', [110, 120, 130, 140, 150, 155, 160, 170]);
  curve('CUR', 'marketCap', '>=', [8, 10, 12, 14, 14.03, 16, 18]);
  curve('CUR', 'marketNewbornCount1h', '<', [50, 60, 70, 80, 89, 100, 120, 150, 200]);
  curve('CUR', 'exactRoundTripSellSharePct', '<', [0.01, 10, 20, 30, 40, 50, 60, 80]);
  curve('CUR', 'exactRoundTripSellSharePct', '>=', [20, 40, 60, 80]);
  curve('CUR', 'top2BundleClusterHoldCircPct', '<', [30, 40, 49.9, 55, 60, 70, 80]);
  curve('CUR', 'maxBlockDropPct', '<', [0.01, 1, 3.4, 5, 10, 20]);
  curve('CUR', 'tradedBlkConcPct', '<', [15, 20, 27.17, 35, 50, 70]);
  curve('CUR', 'athVsFloorPct', '<', [100, 120, 140, 150]);
  curve('CUR', 'marketNewbornCount1h', '>=', [89, 100, 120, 150]);

  // ───── 5. 候选跨池（旧代码池 W=T333arm / V=T329arm）方向一致性 ─────
  P('\n════════ 5. 候选固定阈值 × 跨池（CUR / W=T333arm / V=T329arm） ════════');
  const CANDS = [
    ['athVsFloorPct', '>=', 150],
    ['currentVsLaunchPct', '>=', 153],
    ['currentVsFloorPct', '>=', 153],
    ['launchConstVsPct', '>=', 155],
    ['marketCap', '>=', 14],
    ['marketNewbornCount1h', '<', 89],
    ['exactRoundTripSellSharePct', '<', 20],
    ['top2BundleClusterHoldCircPct', '<', 49.9],
    ['maxBlockDropPct', '<', 3.4],
    ['tradedBlkConcPct', '<', 27.17],
  ];
  for (const pool of Object.keys(data)) {
    const ws = data[pool];
    const total = ws.w1.length + ws.w2.length + ws.w3.length;
    P(`\n[${pool}] 基线 ${fmt(stat(Object.values(ws).flat()))}（${total} 回合）`);
    for (const [key, op, v] of CANDS) {
      const pred = (x) => { const t = key in x.dv ? x.dv[key] : x.tf[key]; if (typeof t !== 'number' || !Number.isFinite(t)) return false; return op === '>=' ? t >= v : t < v; };
      const r = evaluate(ws, pred);
      P(` ${`${key} ${op} ${v}`.padEnd(38)} | w1 ${cell(r.hit.w1)} | w2 ${cell(r.hit.w2)} | w3 ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 占比 ${(r.pooled.n / total * 100).toFixed(0)}% | 留 ${fmt(r.keepPooled)}`);
    }
  }

  // ───── 6. 候选命中明细与重叠（CUR） ─────
  P('\n════════ 6. 候选命中逐回合 + 重叠（CUR） ════════');
  {
    const all = Object.values(data.CUR).flat();
    const predicates = CANDS.map(([key, op, v]) => [key + op + v, (x) => { const t = key in x.dv ? x.dv[key] : x.tf[key]; if (typeof t !== 'number' || !Number.isFinite(t)) return false; return op === '>=' ? t >= v : t < v; }]);
    // 命中矩阵
    P('重叠矩阵（命中回合数，对角线=命中数）:');
    P(''.padEnd(38) + predicates.map(([n]) => n.replace(/[a-zA-Z]/g, '').slice(0, 6).padStart(7)).join(''));
    for (const [n1, p1] of predicates) {
      const a = all.filter(p1);
      const row = predicates.map(([n2, p2]) => String(a.filter(p2).length).padStart(7)).join('');
      P(n1.padEnd(38) + row);
    }
    for (const [name, pred] of predicates) {
      const hit = all.filter(pred);
      P(`\n--- ${name}: ${hit.length} 回合 ---`);
      for (const x of hit.sort((a, b) => a.pnl - b.pnl)) {
        P(` ${x.expTag} ${String(x.sym).slice(0, 12).padEnd(12)} pnl=${sgn(x.pnl, 4)} kind=${x.kind === 'premiseExit' ? x.sub : 'confirmed'} athFloor=${x.tf.athVsFloorPct} curVsLaunch=${x.tf.currentVsLaunchPct} mc=${x.tf.marketCap} newborn=${x.tf.marketNewbornCount1h} rtSellShare=${x.tf.exactRoundTripSellSharePct} top2Hold=${x.tf.top2BundleClusterHoldCircPct} maxBlkDrop=${x.tf.maxBlockDropPct} age=${x.tf.tokenAgeSec}`);
      }
    }
  }

  // ───── 7. 空值/零值分布与混淆检查（CUR） ─────
  P('\n════════ 7. 候选键分布与混淆检查（CUR） ════════');
  {
    const all = Object.values(data.CUR).flat();
    for (const key of ['athVsFloorPct', 'currentVsLaunchPct', 'marketCap', 'marketNewbornCount1h', 'exactRoundTripSellSharePct', 'top2BundleClusterHoldCircPct', 'maxBlockDropPct', 'tradedBlkConcPct']) {
      const vals = all.map((x) => x.tf[key]);
      const nums = vals.filter((v) => typeof v === 'number' && Number.isFinite(v));
      const nullN = vals.filter((v) => v == null).length;
      const zeroN = nums.filter((v) => v === 0).length;
      const sorted = nums.slice().sort((a, b) => a - b);
      const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
      P(` ${key.padEnd(30)} null=${nullN} zero=${zeroN} n=${nums.length} min=${sorted[0]} p10=${q(0.1)} p25=${q(0.25)} p50=${q(0.5)} p75=${q(0.75)} p90=${q(0.9)} max=${sorted[sorted.length - 1]}`);
    }
    // exactRoundTripSellSharePct<20 与 tokenAge / sells / tradeCount 的关系
    const lo = all.filter((x) => typeof x.tf.exactRoundTripSellSharePct === 'number' && x.tf.exactRoundTripSellSharePct < 20);
    const hi = all.filter((x) => !lo.includes(x));
    const avg = (arr, f) => (arr.length ? arr.reduce((s, x) => s + (typeof f(x) === 'number' ? f(x) : 0), 0) / arr.length : NaN);
    P(` exactRoundTripSellSharePct<20：n=${lo.length} 平均tokenAge=${avg(lo, x => x.tf.tokenAgeSec).toFixed(2)} 平均tradeCount=${avg(lo, x => x.tf.tradeCount).toFixed(1)} 平均sellCount=${avg(lo, x => x.tf.sellCount).toFixed(1)} | 其余：平均tokenAge=${avg(hi, x => x.tf.tokenAgeSec).toFixed(2)} 平均tradeCount=${avg(hi, x => x.tf.tradeCount).toFixed(1)} 平均sellCount=${avg(hi, x => x.tf.sellCount).toFixed(1)}`);
    // marketNewbornCount1h 在三窗内的分布（按窗）
    for (const w of ['w1', 'w2', 'w3']) {
      const arr = data.CUR[w].map((x) => x.tf.marketNewbornCount1h).filter((v) => typeof v === 'number');
      const s = arr.slice().sort((a, b) => a - b);
      P(` marketNewbornCount1h ${w}: n=${arr.length} min=${s[0]} p50=${s[Math.floor(s.length / 2)]} max=${s[s.length - 1]} <89 占比=${(arr.filter((v) => v < 89).length / arr.length * 100).toFixed(0)}%`);
    }
    // 买点位置组（currentVsLaunchPct>=153）与 athVsFloorPct>=150 的关系
    const a = all.filter((x) => x.tf.athVsFloorPct >= 150);
    const b = all.filter((x) => x.tf.currentVsLaunchPct >= 153);
    P(` athVsFloorPct>=150 n=${a.length}；currentVsLaunchPct>=153 n=${b.length}；交集 n=${a.filter(x => x.tf.currentVsLaunchPct >= 153).length}；并集 n=${new Set([...a, ...b]).size}`);
    const both = all.filter((x) => x.tf.athVsFloorPct >= 150 || x.tf.currentVsLaunchPct >= 153);
    P(` 并集读数：${fmt(stat(both))} | 留 ${fmt(stat(all.filter(x => !both.includes(x))))}`);
  }

  // ───── 8. 确认后常规离场的 25 回合明细（CUR） ─────
  P('\n════════ 8. 确认后常规离场回合（CUR） ════════');
  for (const x of Object.values(data.CUR).flat().filter((x) => x.kind === 'confirmed').sort((a, b) => b.pnl - a.pnl)) {
    P(` ${x.expTag} ${String(x.sym).slice(0, 12).padEnd(12)} pnl=${sgn(x.pnl, 4)} roi=${sgn(x.roiPct, 0).padStart(5)}% ex=${JSON.stringify(x.exitLegs)} age=${x.tf.tokenAgeSec} curVsLaunch=${x.tf.currentVsLaunchPct} athFloor=${x.tf.athVsFloorPct} act30=${x.tf.actTotalBnb30s} mb=${x.tf.machineNetBuy180} fam=${x.tf.famousBuySharePct}`);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'scan.txt'), lines.join('\n'));
  console.log(lines.join('\n'));
  console.log(`\n[written] ${OUT_DIR}/scan.txt`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
