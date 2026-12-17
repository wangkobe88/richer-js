#!/usr/bin/env node
// T336 续 逐票对比：base(t336-arm-w48-*) vs c3/hot15/off 三臂，列 Δpnl 不为 0 的票
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
const { ExperimentStatsService } = require(path.join(ROOT, 'src', 'web', 'services', 'ExperimentStatsService.js'));

async function tokenMap(svc, expId) {
  const trades = await svc.getTrades(expId);
  const tokens = [...new Set(trades.map((t) => t.token_address))];
  const sym = {};
  for (const t of trades) if (!sym[t.token_address]) sym[t.token_address] = t.token_symbol || '';
  const out = {};
  for (const a of tokens) {
    const p = svc.calculateTokenPnL(a, trades);
    if (!p) continue;
    const pnl = (p.totalReceived + p.remainingCost) - p.totalSpent;
    out[a] = { pnl, rate: p.returnRate, spent: p.totalSpent, sym: sym[a] };
  }
  return out;
}

(async () => {
  const sb = dbManager.getClient();
  const { data: exps } = await sb.from('experiments').select('id,experiment_name')
    .in('experiment_name', [
      't336-arm-w48-1', 't336-arm-w48-2', 't336-arm-w48-3',
      't336bp-c3-w48-1', 't336bp-c3-w48-2', 't336bp-c3-w48-3',
      't336bp-hot15-w48-1', 't336bp-hot15-w48-2', 't336bp-hot15-w48-3',
      't336bp-off-w48-1', 't336bp-off-w48-2', 't336bp-off-w48-3',
    ]);
  const id = Object.fromEntries(exps.map((e) => [e.experiment_name, e.id]));
  const svc = new ExperimentStatsService();
  for (const w of [1, 2, 3]) {
    const base = await tokenMap(svc, id['t336-arm-w48-' + w]);
    for (const arm of ['c3', 'hot15', 'off']) {
      const m = await tokenMap(svc, id['t336bp-' + arm + '-w48-' + w]);
      const keys = new Set([...Object.keys(base), ...Object.keys(m)]);
      const diffs = [];
      for (const k of keys) {
        const b = base[k], a = m[k];
        const bp = b ? b.pnl : 0, ap = a ? a.pnl : 0;
        const d = ap - bp;
        if (Math.abs(d) > 0.0005) diffs.push({ k, sym: (a || b).sym, d, bp, ap, br: b ? b.rate : null, ar: a ? a.rate : null });
      }
      diffs.sort((x, y) => x.d - y.d);
      console.log(`\n=== w48-${w} ${arm} vs base：变动票 ${diffs.length}，ΣΔ ${diffs.reduce((s, x) => s + x.d, 0).toFixed(4)} B ===`);
      for (const x of diffs) console.log(`  ${x.d >= 0 ? '+' : ''}${x.d.toFixed(4)}B  ${x.sym.slice(0, 12).padEnd(12)} ${x.k}  base ${x.bp.toFixed(4)} (${x.br == null ? '-' : x.br.toFixed(1) + '%'}) → arm ${x.ap.toFixed(4)} (${x.ar == null ? '-' : x.ar.toFixed(1) + '%'})`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
