'use strict';
// 临时只读分析：mm_early_confirm 111 回合（t317x12-arm-w48-1/2/3）——大额买入钱包在同块多钱包卖群中卖出
const { dbManager } = require('./src/services/dbManager');
const { attributeRounds } = require('./scripts/tmp-round-pnl.cjs');
const db = dbManager.getClient();
const EXPS = [
  ['w1', 'bfa4a338-93be-4953-be27-99a36f4407b3'],
  ['w2', 'd966af0f-5f64-4686-b984-045ecd241851'],
  ['w3', 'd4e2e3b5-be6e-4c14-a8db-7b1afabf19d8'],
];
async function fetchAll(table, expId, cols, extra, page = 500) {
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
const cache = new Map();
async function getTicks(addr) {
  if (cache.has(addr)) return cache.get(addr);
  const { data, error } = await db.from('wss_price_ticks')
    .select('block_time,block_number,log_index,trade_type,bnb_amount,token_amount,sender_address,trader_address,price_outlier,platform')
    .eq('token_address', addr).order('block_number', { ascending: true }).order('log_index', { ascending: true }).limit(2000);
  if (error) throw error;
  cache.set(addr, data || []);
  return data || [];
}
const wOf = (t) => String(t.sender_address || t.trader_address || '').toLowerCase();
const prec = (x) => Number(x).toPrecision(10);
const tokenAmtEq = (a, b) => prec(a) === prec(b);
const ordOf = (t) => Number(t.block_number) * 1e7 + Number(t.log_index);

async function buildRounds() {
  const rounds = [];
  for (const [w, expId] of EXPS) {
    const [trades, buySigs] = await Promise.all([
      fetchAll('trades', expId, 'id,token_address,token_symbol,trade_direction,trade_status,input_amount,output_amount,unit_price,created_at,executed_at,signal_id'),
      fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,reason,metadata', (q) => q.eq('action', 'buy').eq('executed', true), 150),
    ]);
    const sigById = new Map(buySigs.map((s) => [s.id, s]));
    const okT = trades.filter((t) => t.trade_status === 'success');
    const byTok = new Map();
    for (const t of okT) {
      const a = String(t.token_address).toLowerCase();
      if (!byTok.has(a)) byTok.set(a, []);
      byTok.get(a).push(t);
    }
    for (const [addr, list] of byTok) {
      const res = attributeRounds(list, (bt) => {
        const s = sigById.get(bt.signal_id);
        return { type: s?.metadata?.pointType?.type || 'unknown', sym: s?.token_symbol || bt.token_symbol };
      });
      const sorted = [...list].sort((a, b) =>
        (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at)) ||
        (new Date(a.executed_at || 0) - new Date(b.executed_at || 0)) ||
        String(a.id).localeCompare(String(b.id)));
      const buyTrades = [];
      for (const t of sorted) if ((t.trade_direction === 'buy' || t.trade_direction === 'BUY') && Number(t.output_amount || 0) > 0) buyTrades.push(t);
      res.rounds.forEach((r, i) => {
        if (r.type !== 'mm_early_confirm') return;
        const bt = buyTrades[i];
        const sig = bt ? sigById.get(bt.signal_id) : null;
        if (!sig) return;
        rounds.push({ w, addr, sym: sig.token_symbol || r.sym, pnl: r.pnl, cost: r.cost, created: sig.created_at, tf: sig.metadata?.trendFactors || {} });
      });
    }
  }
  return rounds;
}

(async () => {
  const rounds = await buildRounds();
  console.log('rounds', rounds.length);
  for (const r of rounds) {
    const raw = (await getTicks(r.addr)).filter((t) => Number(t.bnb_amount) >= 0.001);
    const sc = r.tf.sellCount || 0;
    const sells = [];
    for (const t of raw) {
      if (t.trade_type === 'sell') { sells.push(t); if (sells.length >= sc) break; }
    }
    r.sells = sells;
    const buys = raw.filter((t) => t.trade_type === 'buy');
    const buyByW = new Map();
    for (const b of buys) {
      const w = wOf(b);
      if (!w) continue;
      if (!buyByW.has(w)) buyByW.set(w, []);
      buyByW.get(w).push({ ord: ordOf(b), bnb: Number(b.bnb_amount), tok: Number(b.token_amount) });
    }
    const priorBuyOf = (w, ord) => (buyByW.get(w) || []).filter((b) => b.ord < ord);
    const sellBlocks = new Map();
    for (const s of sells) {
      if (!sellBlocks.has(s.block_number)) sellBlocks.set(s.block_number, []);
      sellBlocks.get(s.block_number).push(s);
    }
    r.features = {};
    for (const X of [0.1, 0.2, 0.3, 0.5]) {
      for (const K of [2, 3, 4]) {
        let hitAny = false, hitExact = false;
        for (const arr of sellBlocks.values()) {
          const sellers = new Set(arr.map(wOf));
          if (sellers.size < K) continue;
          for (const s of arr) {
            const pri = priorBuyOf(wOf(s), ordOf(s));
            if (pri.some((b) => b.bnb >= X)) {
              hitAny = true;
              if (pri.some((b) => tokenAmtEq(b.tok, Number(s.token_amount)))) hitExact = true;
            }
          }
        }
        r.features[`K${K}_X${X}_any`] = hitAny;
        r.features[`K${K}_X${X}_exact`] = hitExact;
      }
    }
    for (const X of [0.1, 0.2, 0.3, 0.5]) {
      let any = false, exact = false;
      for (const s of sells) {
        const pri = priorBuyOf(wOf(s), ordOf(s));
        if (pri.some((b) => b.bnb >= X)) any = true;
        if (pri.some((b) => b.bnb >= X && tokenAmtEq(b.tok, Number(s.token_amount)))) exact = true;
      }
      r.features[`sellerBigBuy_X${X}_any`] = any;
      r.features[`sellerBigBuy_X${X}_exact`] = exact;
    }
    let sameAmtCluster = false;
    for (const arr of sellBlocks.values()) {
      if (arr.length < 2) continue;
      const keys = arr.map((s) => prec(s.token_amount));
      if (new Set(keys).size < arr.length) sameAmtCluster = true;
    }
    r.features.sameAmtSellCluster = sameAmtCluster;
    for (const K of [2, 3, 4]) {
      let hit = false;
      for (const arr of sellBlocks.values()) {
        const sellers = new Set(arr.map(wOf));
        if (sellers.size < K) continue;
        let cnt = 0;
        for (const s of arr) if (priorBuyOf(wOf(s), ordOf(s)).length > 0) cnt++;
        if (cnt >= K) hit = true;
      }
      r.features[`K${K}_allHadBuy`] = hit;
    }
  }
  const sum = (a) => a.reduce((s, x) => s + x.pnl, 0);
  const stat = (a) => {
    const n = a.length, c = a.reduce((s, x) => s + x.cost, 0);
    const wins = a.filter((x) => x.pnl > 0).length;
    return { n, wins, wr: n ? wins / n * 100 : 0, pnl: sum(a), roi: c ? sum(a) / c * 100 : 0 };
  };
  console.log('BASE', JSON.stringify(stat(rounds)));
  console.log('\nFeature prevalence / outcomes (pre-fire, 111 early rounds):');
  for (const k of Object.keys(rounds[0].features)) {
    const hit = rounds.filter((r) => r.features[k]);
    if (!hit.length) { console.log(`${k.padEnd(26)} n=0`); continue; }
    const rest = rounds.filter((r) => !r.features[k]);
    const s = stat(hit), rs = stat(rest);
    console.log(`${k.padEnd(26)} hit n=${String(s.n).padStart(2)} wr=${s.wr.toFixed(0)}% pnl=${s.pnl.toFixed(3)} roi=${s.roi.toFixed(1)}% | rest pnl=${rs.pnl.toFixed(3)} roi=${rs.roi.toFixed(1)}% | ${hit.slice(0, 5).map((x) => x.sym).join(',')}`);
  }
  console.log('\nPost-fire sell pattern (next 60s, for reference):');
  for (const r of rounds) {
    const raw = (await getTicks(r.addr)).filter((t) => Number(t.bnb_amount) >= 0.001);
    const fireMs = new Date(r.created).getTime();
    const post = raw.filter((t) => t.trade_type === 'sell' && new Date(t.block_time).getTime() > fireMs && new Date(t.block_time).getTime() <= fireMs + 60000);
    const blocks = new Map();
    for (const s of post) {
      if (!blocks.has(s.block_number)) blocks.set(s.block_number, []);
      blocks.get(s.block_number).push(s);
    }
    let multi = false, multiBig = false, multiExact = false;
    for (const arr of blocks.values()) {
      const sellers = new Set(arr.map(wOf));
      if (sellers.size >= 2) {
        multi = true;
        for (const s of arr) {
          const buys = raw.filter((b) => b.trade_type === 'buy' && wOf(b) === wOf(s) && ordOf(b) < ordOf(s));
          if (buys.some((b) => Number(b.bnb_amount) >= 0.3)) multiBig = true;
          if (buys.some((b) => tokenAmtEq(b.token_amount, s.token_amount))) multiExact = true;
        }
      }
    }
    r.post = { multi, multiBig, multiExact, postSells: post.length };
  }
  for (const key of ['multi', 'multiBig', 'multiExact']) {
    const s = stat(rounds.filter((r) => r.post[key]));
    console.log(`post ${key}: n=${s.n} wr=${s.wr.toFixed(0)}% pnl=${s.pnl.toFixed(3)} roi=${s.roi.toFixed(1)}%`);
  }
  console.log('\nPre-fire hits detail for K2_X0.2_exact:');
  for (const r of rounds.filter((r) => r.features['K2_X0.2_exact'])) {
    console.log(r.w, r.sym, 'pnl', r.pnl.toFixed(4), 'sells', r.sells.map((s) => `${Number(s.bnb_amount).toFixed(3)}@${s.block_number}`).join(' '));
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
