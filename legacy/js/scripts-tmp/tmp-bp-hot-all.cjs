#!/usr/bin/env node
// T336 续 探索：全库（virtual/live/回测）bundlePumpExit 成交卖出 + 卖后走势
// 只读；输出 logs/bp-hot-all.json
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
const num = (v) => (v == null ? null : Number(v));
const r1 = (v) => (v == null ? null : +v.toFixed(2));
const WINS = [60, 300, 900, 1800, 3600];
const FIELDS = [
  'profitPercent', 'entryBundleBuyClusters', 'entryBundlePairGapSec', 'anchorTickIsBuy',
  'marketCap', 'holdDuration', 'tokenAgeSec', 'age', 'chg3Pct', 'chg5Pct', 'chg10Pct', 'chg30Pct', 'chg60Pct',
  'actTotalBnb', 'actTotalBnb15s', 'actTotalBnb30s', 'actTotalBnb60s', 'actTotalBnb90s', 'actTotalBnb300s',
  'actBuyBnb', 'actSellBnb', 'actNetBnb', 'actTrades', 'actTraders', 'actBuyers', 'actSellers',
  'actAvgTradeBnb', 'actTradersPerBnb', 'holders', 'holdersExDust', 'holdersExSybil', 'tradeCount', 'uniqueTraderCount',
  'tradesPerSecSinceLaunch', 'currentVsLaunchPct', 'athVsLaunchPct', 'athVsFloorPct', 'mcapPeakBnb', 'mcapFromPeakPct',
  'postPeakLiqPct', 'maxBlockBuyBnb', 'maxBlockBuyWallets', 'maxBlockBuyCircPct', 'top1HolderCircPct', 'top2HolderCircPct',
  'top5HolderShare', 'bigBuyersCount', 'bigHolderShare', 'famousBuySharePct', 'famousHoldSharePct',
  'bundle2WalletBnbSharePct', 'launchBundleClusterSharePct', 'riseLegSec', 'fallLegSec', 'fallLegDepthPct',
  'max10sDropPct', 'max5sRisePct', 'idleSecSinceLastTick', 'currentPrice', 'currentPriceBnb', 'buyPriceBnb',
  'boughtByPointType', 'peakProfitPct', 'drawdownFromHighest', 'tradesNetBuyShortWinBnb', 'tradesNetBuyRatioLongWin',
  'bundleClusterSize', 'bundleBlockDensityPct', 'bundleClusterSharePct', 'cheatActivityLevel', 'gmgnUserPct',
];

(async () => {
  const sb = dbManager.getClient();
  // 实验：除 w48 回测外，还有 virtual/live（全部）
  const { data: exps, error: e0 } = await sb.from('experiments')
    .select('id,experiment_name,trading_mode,status,created_at')
    .order('created_at', { ascending: false }).limit(300);
  if (e0) throw e0;
  console.error('实验 ' + exps.length + ' 个');
  const all = [];
  for (const e of exps) {
    if (!['virtual', 'live'].includes(e.trading_mode)) continue;
    const rows = [];
    for (let off = 0; ; off += 500) {
      const { data, error } = await sb.from('strategy_signals')
        .select('id,created_at,token_address,executed,reason,metadata')
        .eq('experiment_id', e.id).eq('signal_type', 'SELL').eq('executed', true)
        .ilike('reason', '%捆绑拉盘%').order('id').range(off, off + 499);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 500) break;
    }
    console.error(`  [${e.trading_mode}] ${e.experiment_name} ${e.id.slice(0, 8)} created=${e.created_at.slice(0, 16)} → ${rows.length}`);
    for (const r of rows) {
      const m = r.metadata || {};
      const tf = m.trendFactors || {};
      const pick = {};
      for (const k of FIELDS) if (tf[k] !== undefined && tf[k] !== null) pick[k] = tf[k];
      all.push({ exp: e.experiment_name, expId: e.id, mode: e.trading_mode, token: r.token_address, at: r.created_at, tf: pick });
    }
  }
  // 加上 w48 回测集合（复用已有文件）
  const w48p = path.join(ROOT, 'logs', 'bp-hot-sigs.json');
  if (fs.existsSync(w48p)) {
    for (const x of JSON.parse(fs.readFileSync(w48p, 'utf8'))) {
      all.push({ exp: x.exp, expId: x.expId, mode: 'backtest', token: x.token, at: x.at, tf: x.tf });
    }
  }
  // 去重 (token|at 秒)
  const map = new Map();
  for (const x of all) {
    const k = x.token + '|' + x.at.slice(0, 19);
    if (!map.has(k)) map.set(k, { ...x, exps: [x.exp], modes: [x.mode] });
    else { map.get(k).exps.push(x.exp); if (!map.get(k).modes.includes(x.mode)) map.get(k).modes.push(x.mode); }
  }
  const uniq = [...map.values()].sort((a, b) => a.at.localeCompare(b.at));
  console.error('去重后 ' + uniq.length + ' 个触发点');
  const out = [];
  for (const u of uniq) {
    const at = Date.parse(u.at);
    const from = new Date(at - 180 * 1000).toISOString();
    const to = new Date(at + 3610 * 1000).toISOString();
    const rows = [];
    for (let off = 0; ; off += 1000) {
      const r = await sb.from('wss_price_ticks')
        .select('block_time,block_number,log_index,price_bnb,price_outlier')
        .eq('token_address', u.token).gte('block_time', from).lte('block_time', to)
        .order('block_number', { ascending: true }).range(off, off + 999);
      if (r.error) throw new Error(u.token + ' ticks：' + r.error.message);
      rows.push(...r.data);
      if (r.data.length < 1000) break;
    }
    const ticks = rows.map((x) => ({ bn: x.block_number, li: x.log_index, p: num(x.price_bnb), ok: x.price_outlier === false, chain: Date.parse(x.block_time) }))
      .sort((a, b) => a.bn - b.bn || a.li - b.li);
    const baseTick = [...ticks].reverse().find((k) => k.ok && k.p && k.chain <= at);
    const p0 = u.tf.currentPriceBnb ?? u.tf.currentPrice ?? null;
    const base = baseTick ? baseTick.p : p0;
    const row = { token: u.token, at: u.at, mode: u.modes.join('+'), exps: u.exps.slice(0, 3), nExp: u.exps.length, ...u.tf, base: base ?? null, p0, nTicks: ticks.length };
    if (!base) { out.push(row); continue; }
    for (const W of WINS) {
      let hi = -Infinity, lo = Infinity, hiAt = null, loAt = null, last = null;
      for (const k of ticks) {
        if (!k.ok || !k.p || k.chain <= at) continue;
        const dt = (k.chain - at) / 1000;
        if (dt > W) break;
        if (k.p > hi) { hi = k.p; hiAt = r1(dt); }
        if (k.p < lo) { lo = k.p; loAt = r1(dt); }
        last = k.p;
      }
      row['max' + W] = hi > -Infinity ? r1((hi / base - 1) * 100) : null;
      row['min' + W] = lo < Infinity ? r1((lo / base - 1) * 100) : null;
      row['end' + W] = last ? r1((last / base - 1) * 100) : null;
      if (W === 1800 || W === 3600) row['atMax' + W] = hiAt;
      if (W === 1800) row['atMin' + W] = loAt;
    }
    out.push(row);
  }
  const OUT = process.env.OUT || path.join(ROOT, 'logs', 'bp-hot-all.json');
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log('OUT ' + out.length + ' → ' + OUT + ' (' + fs.statSync(OUT).size + ' bytes)');
  process.exit(0);
})().catch((err) => { console.error('FATAL', err.stack || err.message); process.exit(1); });
