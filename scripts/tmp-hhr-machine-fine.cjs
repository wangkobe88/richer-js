#!/usr/bin/env node
'use strict';
const { dbManager } = require('./src/services/dbManager');
const { attributeRounds } = require('./scripts/tmp-round-pnl.cjs');
const db = dbManager.getClient();
const POOLS = {
  CUR: { w1: 'ae55d0ca-dde5-4f04-bbc1-1decf5fa7c03', w2: '24c408e9-8f94-4e96-9ba1-5266112670a2', w3: 'c59f0ca2-99e2-46f0-a971-d951763b48a7' },
  X9CTL: { w1: 'fbb7a69d-d574-49ed-bd5e-bedb999e0af1', w2: '0b8acd2b-eb48-41f2-b39d-b35a885430c7', w3: 'c70457b3-7ac2-4ac4-97d3-b582bd819725' },
  X8BASE: { w1: '478e447c-4662-43b2-b5d3-b57ed311dc47', w2: '4ffc432f-a8be-472f-a95a-e6af364ebc6d', w3: '9d82c6c3-3e8a-473e-a854-be71e7d9b6cd' },
};
async function fetchAll(table, expId, cols, extra) {
  const rows = []; let off = 0;
  while (true) {
    let q = db.from(table).select(cols).eq('experiment_id', expId);
    if (extra) q = extra(q);
    const { data, error } = await q.order('created_at', { ascending: true }).range(off, off + 499);
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < 500) break;
    off += 500;
  }
  return rows;
}
async function load(expId) {
  const [trs, sigs] = await Promise.all([
    fetchAll('trades', expId, 'id,token_address,trade_direction,trade_status,input_amount,output_amount,created_at,executed_at,signal_id'),
    fetchAll('strategy_signals', expId, 'id,token_address,action,executed,created_at,metadata', q => q.eq('action', 'buy').eq('executed', true)),
  ]);
  const sigById = new Map(sigs.map((s) => [s.id, s]));
  const hhrBuy = new Map();
  for (const s of sigs) { if (s.metadata?.pointType?.type !== 'high_hold_retail') continue; const a = String(s.token_address || '').toLowerCase(); if (!hhrBuy.has(a)) hhrBuy.set(a, s); }
  const byTok = new Map();
  for (const t of trs) { if (t.trade_status !== 'success') continue; const a = String(t.token_address || '').toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
  const rows = [];
  for (const [addr, s] of hhrBuy) {
    const res = attributeRounds(byTok.get(addr) || [], (bt) => { const sg = sigById.get(bt.signal_id); return sg ? { type: sg.metadata?.pointType?.type || 'unknown' } : null; });
    let net = 0, cost = 0;
    for (const r of res.rounds) { net += r.pnl; if (r.type === 'high_hold_retail') cost += r.cost; }
    rows.push({ net, cost, roi: cost > 0 ? net / cost * 100 : 0, mnb: s.metadata?.trendFactors?.machineNetBuy180 });
  }
  return rows;
}
function stat(arr) { if (!arr.length) return { n: 0, wr: null, roi: null, net: 0 }; const net = arr.reduce((s, x) => s + x.net, 0); const cost = arr.reduce((s, x) => s + x.cost, 0); return { n: arr.length, wr: arr.filter((x) => x.net > 0).length / arr.length * 100, roi: cost > 0 ? net / cost * 100 : null, net }; }
const fmt = (s) => `${String(s.n).padStart(3)} ${s.wr == null ? '-' : s.wr.toFixed(0)}% ${s.roi == null ? '-' : (s.roi >= 0 ? '+' : '') + s.roi.toFixed(1) + '%'} ${(s.net >= 0 ? '+' : '') + s.net.toFixed(3)}B`;
(async () => {
  const data = {};
  for (const [pool, wins] of Object.entries(POOLS)) { data[pool] = {}; for (const [w, id] of Object.entries(wins)) data[pool][w] = await load(id); }
  const thrs = [0.08, 0.10, 0.11, 0.12, 0.13, 0.14, 0.145, 0.15, 0.16, 0.17, 0.18, 0.19, 0.20, 0.22, 0.25, 0.28, 0.30];
  for (const [pool, wins] of Object.entries(data)) {
    console.log(`\n[${pool}]`);
    for (const t of thrs) {
      const pred = (x) => typeof x.mnb === 'number' && Number.isFinite(x.mnb) && x.mnb >= t;
      console.log(` t=${t}: w1 ${fmt(stat(wins.w1.filter(pred)))} | w2 ${fmt(stat(wins.w2.filter(pred)))} | w3 ${fmt(stat(wins.w3.filter(pred)))} | 池化 ${fmt(stat([...wins.w1, ...wins.w2, ...wins.w3].filter(pred)))}`);
    }
  }
  // CUR 值分布 0.08~0.35 逐票
  console.log('\n[CUR] machineNetBuy180 在 0.08~0.35 的逐票（按值升序）:');
  const cur = ['w1', 'w2', 'w3'].flatMap((w) => data.CUR[w].map((x) => ({ w, ...x })));
  for (const x of cur.filter((x) => typeof x.mnb === 'number' && x.mnb >= 0.08 && x.mnb <= 0.35).sort((a, b) => a.mnb - b.mnb)) {
    console.log(`  ${x.w} mnb=${x.mnb.toFixed(4)} net=${x.net.toFixed(3)} roi=${x.roi.toFixed(1)}%`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
