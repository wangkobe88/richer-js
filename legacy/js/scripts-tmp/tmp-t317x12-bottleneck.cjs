'use strict';
const { dbManager } = require('./src/services/dbManager');
const { ExperimentStatsService } = require('./src/web/services/ExperimentStatsService');
const db = dbManager.getClient();
const svc = new ExperimentStatsService();
const EXPS = {
  w1: 'bfa4a338-93be-4953-be27-99a36f4407b3',
  w2: 'd966af0f-5f64-4686-b984-045ecd241851',
  w3: 'd4e2e3b5-be6e-4c14-a8db-7b1afabf19d8',
};
async function fetchAll(table, expId, cols, extra) {
  const rows = []; let off = 0;
  while (true) {
    let q = db.from(table).select(cols).eq('experiment_id', expId);
    if (extra) q = extra(q);
    const { data, error } = await q.order('id', { ascending: true }).range(off, off + 499);
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < 500) break;
    off += 500;
  }
  return rows;
}
async function load(expId) {
  const [trades, sigs] = await Promise.all([
    fetchAll('trades', expId, '*'),
    fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,reason,metadata', q => q.eq('executed', true)),
  ]);
  const okTrades = trades.filter(t => t.status === 'success' || t.trade_status === 'success');
  const tokens = [...new Set(okTrades.map(t => t.token_address))];
  const buyByTok = new Map(), sellByTok = new Map();
  for (const s of sigs) {
    const a = s.token_address.toLowerCase();
    const rec = { ts: s.created_at, action: s.action, reason: s.reason, pt: s.metadata?.pointType?.type || 'unknown', leg: s.metadata?.strategyName || s.metadata?.strategyId || '', price: s.metadata?.price, sellMeta: s.metadata || {} };
    if (s.action === 'buy') { if (!buyByTok.has(a)) buyByTok.set(a, []); buyByTok.get(a).push(rec); }
    else if (s.action === 'sell') { if (!sellByTok.has(a)) sellByTok.set(a, []); sellByTok.get(a).push(rec); }
  }
  const per = tokens.map(addr => {
    const pnl = svc.calculateTokenPnL(addr, trades);
    const net = pnl ? pnl.totalReceived + pnl.remainingCost - pnl.totalSpent : 0;
    const buys = buyByTok.get(addr.toLowerCase()) || [];
    const sells = (sellByTok.get(addr.toLowerCase()) || []).sort((a, b) => new Date(a.ts) - new Date(b.ts));
    const tradesTok = okTrades.filter(t => t.token_address === addr);
    const firstBuy = buys[0] || null;
    const lastSell = sells[sells.length - 1] || null;
    const firstSell = sells[0] || null;
    // per-sell leg breakdown by reason/strategyName
    const legs = sells.map(s => s.leg || s.reason);
    return {
      addr, sym: tradesTok[0]?.token_symbol || '', net, cost: pnl?.totalSpent || 0,
      roi: pnl?.returnRate ?? 0, remainingCost: pnl?.remainingCost || 0,
      type: firstBuy ? firstBuy.pt : 'no-buy-signal', firstReason: firstBuy ? firstBuy.reason : '',
      buyTypes: [...new Set(buys.map(b => b.pt))],
      firstSellLeg: firstSell ? (firstSell.leg || firstSell.reason) : '(none)',
      lastSellLeg: lastSell ? (lastSell.leg || lastSell.reason) : '(none)',
      sellLegs: legs, nBuys: tradesTok.filter(t => t.trade_direction === 'buy').length,
      nSells: tradesTok.filter(t => t.trade_direction === 'sell').length,
    };
  });
  return per;
}
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const fmt = (n) => (n >= 0 ? '+' : '') + n.toFixed(4);
(async () => {
  const data = {};
  for (const [w, id] of Object.entries(EXPS)) data[w] = await load(id);
  const all = [...data.w1, ...data.w2, ...data.w3];

  console.log('════════ 1. 总览 / 盈亏分布形态 ════════');
  for (const [w, rows] of Object.entries(data)) {
    const wins = rows.filter(r => r.net > 0), losses = rows.filter(r => r.net < 0), zero = rows.filter(r => Math.abs(r.net) < 1e-9);
    const sorted = rows.slice().sort((a, b) => b.net - a.net);
    const net = sum(rows, r => r.net);
    const topN = (n) => sum(sorted.slice(0, n), r => r.net);
    const worstN = (n) => sum(sorted.slice(-n), r => r.net);
    console.log(`\n[${w}] 票=${rows.length} 胜=${wins.length} 负=${losses.length} 平=${zero.length} 胜率=${(wins.length/rows.length*100).toFixed(1)}% 总净=${fmt(net)}B`);
    console.log(`  盈利总额=${fmt(sum(wins,r=>r.net))}B 亏损总额=${fmt(sum(losses,r=>r.net))}B 平均盈=${fmt(wins.length?sum(wins,r=>r.net)/wins.length:0)} 平均亏=${fmt(losses.length?sum(losses,r=>r.net)/losses.length:0)} 盈/亏比=${(Math.abs(sum(wins,r=>r.net)/sum(losses,r=>r.net))).toFixed(2)}`);
    console.log(`  top1=${fmt(topN(1))}B top3=${fmt(topN(3))}B top5=${fmt(topN(5))}B top10=${fmt(topN(10))}B | 占净额 ${(topN(1)/net*100).toFixed(0)}% / ${(topN(3)/net*100).toFixed(0)}% / ${(topN(5)/net*100).toFixed(0)}% / ${(topN(10)/net*100).toFixed(0)}%`);
    console.log(`  worst1=${fmt(worstN(1))}B worst3=${fmt(worstN(3))}B worst5=${fmt(worstN(5))}B worst10=${fmt(worstN(10))}B`);
    const buckets = [['>=+1B', r=>r.net>=1], ['[+0.5,+1)', r=>r.net>=0.5&&r.net<1], ['[+0.2,+0.5)', r=>r.net>=0.2&&r.net<0.5], ['[0,+0.2)', r=>r.net>0&&r.net<0.2], ['<0', r=>r.net<0], ['<=-0.1', r=>r.net<=-0.1]];
    console.log('  分档: ' + buckets.map(([k,f])=>{const a=rows.filter(f);return `${k} ${a.length}票/${fmt(sum(a,r=>r.net))}B`;}).join(' | '));
    console.log('  top10 赢家:');
    for (const r of sorted.slice(0, 10)) console.log(`   ${r.sym.slice(0,14).padEnd(14)} ${r.addr.slice(0,10)} net=${fmt(r.net)}B roi=${r.roi.toFixed(1)}% type=${r.type} first=${r.firstReason} lastSell=${r.lastSellLeg}`);
    console.log('  top10 亏家:');
    for (const r of sorted.slice(-10).reverse()) console.log(`   ${r.sym.slice(0,14).padEnd(14)} ${r.addr.slice(0,10)} net=${fmt(r.net)}B roi=${r.roi.toFixed(1)}% type=${r.type} first=${r.firstReason} lastSell=${r.lastSellLeg}`);
  }

  console.log('\n════════ 2. 首买类型 × 窗口（票级官方净额） ════════');
  const types = [...new Set(all.map(r => r.type))];
  console.log('类型'.padEnd(28), ...['w1','w2','w3'].map(w => w.padStart(28)), '合计'.padStart(28));
  for (const t of types.sort()) {
    const cells = Object.values(data).map(rows => { const a = rows.filter(r => r.type === t); const n = sum(a, r => r.net); const w = a.filter(r => r.net > 0).length; return a.length ? `${a.length}票/${(w/a.length*100).toFixed(0)}%/${fmt(n)}` : '-'; });
    const a = all.filter(r => r.type === t); const n = sum(a, r => r.net); const w = a.filter(r => r.net > 0).length;
    console.log(t.padEnd(28), ...cells.map(c => c.padStart(28)), `${a.length}票/${(w/a.length*100).toFixed(0)}%/${fmt(n)}`.padStart(28));
  }

  console.log('\n════════ 3. 卖出离场腿分布（每票最后一条成交卖信号的 leg） ════════');
  for (const [w, rows] of Object.entries(data)) {
    const m = new Map();
    for (const r of rows) { const k = r.lastSellLeg; if (!m.has(k)) m.set(k, { n: 0, net: 0, win: 0 }); const e = m.get(k); e.n++; e.net += r.net; if (r.net > 0) e.win++; }
    console.log(`\n[${w}]`);
    for (const [k, e] of [...m.entries()].sort((a, b) => a[1].net - b[1].net)) console.log(`  ${String(k).slice(0,36).padEnd(36)} n=${String(e.n).padStart(3)} 胜=${String(e.win).padStart(3)} net=${fmt(e.net)}B`);
  }
  console.log('\n════════ 4. 各窗 top 首买类型的赢家/亏家明细（w1 重点） ════════');
  for (const [w, rows] of Object.entries(data)) {
    console.log(`\n[${w}] 按类型: 最大赢 / 最大亏 / 净额前3票`);
    for (const t of [...new Set(rows.map(r => r.type))]) {
      const a = rows.filter(r => r.type === t).sort((x, y) => y.net - x.net);
      if (!a.length) continue;
      console.log(` ${t.padEnd(26)} n=${String(a.length).padStart(3)} net=${fmt(sum(a,r=>r.net))} best=${a[0].sym}(${fmt(a[0].net)}) worst=${a[a.length-1].sym}(${fmt(a[a.length-1].net)})`);
    }
  }
  process.exit(0);
})().catch(e => { console.error('FATAL', e && e.stack || e); process.exit(1); });
