#!/usr/bin/env node
'use strict';
const { dbManager } = require('./src/services/dbManager');
const { attributeRounds } = require('./scripts/tmp-round-pnl.cjs');
const db = dbManager.getClient();
const EXPS = [
  ['cur-w48-1', 'ae55d0ca-dde5-4f04-bbc1-1decf5fa7c03'],
  ['cur-w48-2', '24c408e9-8f94-4e96-9ba1-5266112670a2'],
  ['cur-w48-3', 'c59f0ca2-99e2-46f0-a971-d951763b48a7'],
  ['x8base-w48-1', '478e447c-4662-43b2-b5d3-b57ed311dc47'],
  ['x8base-w48-2', '4ffc432f-a8be-472f-a95a-e6af364ebc6d'],
  ['x8base-w48-3', '9d82c6c3-3e8a-473e-a854-be71e7d9b6cd'],
];
async function fetchAll(table, expId, cols, extra) {
  const rows = []; let off = 0;
  while (true) {
    let q = db.from(table).select(cols).eq('experiment_id', expId);
    if (extra) q = extra(q);
    const { data, error } = await q.range(off, off + 499);
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < 500) break;
    off += 500;
  }
  return rows;
}
function stat(arr) {
  if (!arr.length) return { n: 0, wr: null, roi: null, net: 0, cost: 0 };
  const net = arr.reduce((s, x) => s + x.net, 0);
  const cost = arr.reduce((s, x) => s + x.cost, 0);
  return { n: arr.length, wr: arr.filter(x => x.net > 0).length / arr.length * 100, roi: cost ? net / cost * 100 : null, net, cost };
}
const fmt = s => `${s.n} / wr ${s.wr == null ? '-' : s.wr.toFixed(0)}% / roi ${s.roi == null ? '-' : s.roi.toFixed(1)}% / net ${s.net.toFixed(3)}B`;
(async () => {
  for (const [tag, expId] of EXPS) {
    const [trs, sigs] = await Promise.all([
      fetchAll('trades', expId, 'id,token_address,token_symbol,trade_direction,trade_status,input_amount,output_amount,unit_price,created_at,signal_id'),
      fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,metadata', q => q.eq('action', 'buy').eq('executed', true)),
    ]);
    const sigById = new Map(sigs.map(s => [s.id, s]));
    const hhr = new Map();
    for (const s of sigs) {
      if (s.metadata?.pointType?.type !== 'high_hold_retail') continue;
      const a = s.token_address.toLowerCase();
      if (!hhr.has(a)) hhr.set(a, s);
    }
    const byTok = new Map();
    for (const t of trs) { if (t.trade_status !== 'success') continue; const a = t.token_address.toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
    const rows = [];
    for (const [addr, s] of hhr) {
      const list = byTok.get(addr) || [];
      const res = attributeRounds(list, bt => { const sg = sigById.get(bt.signal_id); return sg ? { type: sg.metadata?.pointType?.type || 'unknown', sym: bt.token_symbol } : null; });
      let net = 0, cost = 0, extra = 0, extraN = 0;
      for (const r of res.rounds) { if (r.type === 'high_hold_retail') { net += r.pnl; cost += r.cost; } else { extra += r.pnl; extraN++; } }
      net += extra;
      const tf = s.metadata?.trendFactors || {};
      rows.push({ addr, net, cost, extra, extraN, tf });
    }
    const m = rows.map(x => x.tf.machineNetBuy180).filter(v => typeof v === 'number');
    const hit = rows.filter(x => typeof x.tf.machineNetBuy180 === 'number' && x.tf.machineNetBuy180 >= 0.25);
    console.log(`\n=== ${tag} ${expId.slice(0,8)}: executedBuy=${sigs.length} HHR firstBuy=${rows.length} tf.machineNetBuy180 present=${m.length}`);
    console.log(' all HHR:', fmt(stat(rows)));
    console.log(' machineNetBuy180>=0.25 hit:', fmt(stat(hit)), ' keep:', fmt(stat(rows.filter(x => !hit.includes(x)))));
    console.log(' keys in tf:', Object.keys(rows[0]?.tf || {}).length, 'has priceVsMean180Pct', rows[0]?.tf?.priceVsMean180Pct !== undefined, 'has bundle4', rows[0]?.tf?.bundle4WalletBuyerSharePct !== undefined);
    const sig0 = hhr.values().next().value;
    if (sig0) console.log(' meta keys sample:', Object.keys(sig0.metadata || {}).join(','));
  }
  process.exit(0);
})().catch(e => { console.error('FATAL', e && e.stack || e); process.exit(1); });
