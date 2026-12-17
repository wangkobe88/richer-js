'use strict';
const { dbManager } = require('./src/services/dbManager');
const { attributeRounds } = require('./scripts/tmp-round-pnl.cjs');
const db = dbManager.getClient();
const ARMS = { w1: 'bfa4a338-93be-4953-be27-99a36f4407b3', w2: 'd966af0f-5f64-4686-b984-045ecd241851', w3: 'd4e2e3b5-be6e-4c14-a8db-7b1afabf19d8' };
const CTLS = { w1: '11db2e2a-f12c-495b-a14d-aa5aae89eb3a', w2: 'b860868f-3ebb-49cb-b57b-9101aee2bfc8', w3: '9e05ff17-23ca-4af2-9a99-86f85af11928' };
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
async function load(expId) {
  const [trs, sigs, blocked] = await Promise.all([
    fetchAll('trades', expId, 'id,token_address,token_symbol,trade_direction,trade_status,input_amount,output_amount,created_at,executed_at,signal_id'),
    fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,created_at,metadata', q => q.eq('action', 'buy').eq('executed', true)),
    fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,created_at,reason,metadata', q => q.eq('action', 'buy').eq('executed', false)),
  ]);
  const sigById = new Map(sigs.map(s => [s.id, s]));
  const byTok = new Map();
  for (const t of trs) { if (t.trade_status !== 'success') continue; const a = t.token_address.toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
  const tokens = new Map();
  for (const [addr, list] of byTok) {
    const res = attributeRounds(list, bt => { const sg = sigById.get(bt.signal_id); return sg ? { type: sg.metadata?.pointType?.type || 'unknown' } : null; });
    let net = 0, cost = 0, hhrNet = 0, hhrCost = 0, extra = 0, types = [];
    for (const r of res.rounds) { net += r.pnl; if (r.type === 'high_hold_retail') { hhrNet += r.pnl; hhrCost += r.cost; cost += r.cost; } else extra += r.pnl; types.push(r.type); }
    tokens.set(addr, { sym: list[0].token_symbol, net, cost, hhrNet, hhrCost, extra, types });
  }
  const hit = blocked.filter(s => JSON.stringify(s.metadata || {}).includes('high_hold_machine_net_buy'));
  return { tokens, blockedHit: hit };
}
(async () => {
  const out = {};
  for (const [w, id] of Object.entries(ARMS)) out['arm-' + w] = await load(id);
  for (const [w, id] of Object.entries(CTLS)) out['ctl-' + w] = await load(id);
  for (const [k, v] of Object.entries(out)) {
    const toks = [...v.tokens.values()];
    const win = toks.filter(t => t.net > 0).length;
    const net = toks.reduce((s, t) => s + t.net, 0);
    const cost = toks.reduce((s, t) => s + t.cost, 0);
    const hhr = [...v.tokens.values()].filter(t => t.types.includes('high_hold_retail'));
    const hhrNet = hhr.reduce((s, t) => s + t.hhrNet, 0);
    const hhrCost = hhr.reduce((s, t) => s + t.hhrCost, 0);
    const hhrWin = hhr.filter(t => t.hhrNet > 0).length;
    console.log(`\n[${k}] 票=${toks.length} 胜=${win} (${(win / toks.length * 100).toFixed(2)}%) 净=${net.toFixed(4)}B 成本=${cost.toFixed(2)}B ROI=${(net / cost * 100).toFixed(2)}% | HHR票=${hhr.length} 胜=${hhrWin} hhr净=${hhrNet.toFixed(4)}B hhr成本=${hhrCost.toFixed(2)}B ROI=${hhrCost ? (hhrNet / hhrCost * 100).toFixed(2) : 0}% | 被本臂拦信号=${v.blockedHit.length}`);
    for (const s of v.blockedHit) console.log(`   blocked ${s.created_at} ${s.token_symbol} ${s.token_address} reason=${s.reason} pt=${s.metadata?.pointType?.type}`);
  }
  // per-window token diffs
  for (const w of ['w1', 'w2', 'w3']) {
    const a = out['arm-' + w].tokens, c = out['ctl-' + w].tokens;
    const onlyC = [...c.keys()].filter(x => !a.has(x));
    const onlyA = [...a.keys()].filter(x => !c.has(x));
    console.log(`\n=== ${w} ctl-only(${onlyC.length}) Σ=${onlyC.reduce((s, x) => s + c.get(x).net, 0).toFixed(4)} | arm-only(${onlyA.length}) Σ=${onlyA.reduce((s, x) => s + a.get(x).net, 0).toFixed(4)}`);
    for (const x of onlyC) console.log(`  ctl-only ${c.get(x).sym} ${x.slice(0, 10)} net=${c.get(x).net.toFixed(4)} hhr=${c.get(x).hhrNet.toFixed(4)} types=${c.get(x).types.join(',')}`);
    for (const x of onlyA) console.log(`  arm-only ${a.get(x).sym} ${x.slice(0, 10)} net=${a.get(x).net.toFixed(4)} hhr=${a.get(x).hhrNet.toFixed(4)} types=${a.get(x).types.join(',')}`);
    // common tokens whose net differs
    let diff = [];
    for (const [addr, av] of a) if (c.has(addr) && Math.abs(av.net - c.get(addr).net) > 1e-9) diff.push([addr, av, c.get(addr)]);
    console.log(`  共同票净额变化 ${diff.length} 票 ΔΣ=${diff.reduce((s, [, av, cv]) => s + av.net - cv.net, 0).toFixed(4)}`);
    for (const [addr, av, cv] of diff.slice(0, 12)) console.log(`   diff ${av.sym} ${addr.slice(0, 10)} arm=${av.net.toFixed(4)} ctl=${cv.net.toFixed(4)} Δ=${(av.net - cv.net).toFixed(4)} types=${av.types.join(',')}`);
  }
  process.exit(0);
})().catch(e => { console.error('FATAL', e && e.stack || e); process.exit(1); });
