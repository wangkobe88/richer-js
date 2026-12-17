'use strict';
const { dbManager } = require('./src/services/dbManager');
const { attributeRounds } = require('./scripts/tmp-round-pnl.cjs');
const db = dbManager.getClient();
const EXPS = {
  w1: ['ae55d0ca-dde5-4f04-bbc1-1decf5fa7c03', 't333-arm-w48-1'],
  w2: ['24c408e9-8f94-4e96-9ba1-5266112670a2', 't333-arm-w48-2'],
  w3: ['c59f0ca2-99e2-46f0-a971-d951763b48a7', 't333-arm-w48-3'],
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
(async () => {
  const out = [];
  for (const [w, [expId, name]] of Object.entries(EXPS)) {
    const [trs, sigs] = await Promise.all([
      fetchAll('trades', expId, 'id,token_address,trade_direction,trade_status,input_amount,output_amount,created_at,executed_at,signal_id'),
      fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,metadata', q => q.eq('action', 'buy').eq('executed', true)),
    ]);
    const sigById = new Map(sigs.map((s) => [s.id, s]));
    const hhrBuy = new Map();
    for (const s of sigs) { if (s.metadata?.pointType?.type !== 'high_hold_retail') continue; const a = String(s.token_address || '').toLowerCase(); if (!hhrBuy.has(a)) hhrBuy.set(a, s); }
    const byTok = new Map();
    for (const t of trs) { if (t.trade_status !== 'success') continue; const a = String(t.token_address || '').toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
    for (const [addr, s] of hhrBuy) {
      const mnb = s.metadata?.trendFactors?.machineNetBuy180;
      if (typeof mnb !== 'number' || !(mnb >= 0.15)) continue;
      const res = attributeRounds(byTok.get(addr) || [], (bt) => { const sg = sigById.get(bt.signal_id); return sg ? { type: sg.metadata?.pointType?.type || 'unknown' } : null; });
      let net = 0, cost = 0;
      for (const r of res.rounds) { net += r.pnl; if (r.type === 'high_hold_retail') cost += r.cost; }
      out.push({ w, expId, expName: name, symbol: s.token_symbol || '', addr, createdAt: s.created_at, mnb: +mnb.toFixed(4), net: +net.toFixed(4), roi: +(cost > 0 ? net / cost * 100 : 0).toFixed(1) });
    }
  }
  out.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
