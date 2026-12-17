#!/usr/bin/env node
// T336 续 探索：virtual/live 实验里 bundlePumpExit 触发（按腿条件从因子快照反查）+ 卖后路径
// 只读；输出 logs/bp-hot-virt.json
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
const num = (v) => (v == null ? null : Number(v));
const r1 = (v) => (v == null ? null : +v.toFixed(2));
const WINS = [60, 300, 900, 1800, 3600];

// 腿条件（v109 起）在因子快照上的等价判定：entryBundleBuyClusters>=2 ∧ pairGap<=30 ∧ anchorTickIsBuy==0 ∧ (mcap<27 或空)
function legCond(tf) {
  if (!tf) return false;
  const cl = num(tf.entryBundleBuyClusters), gap = num(tf.entryBundlePairGapSec), a = num(tf.anchorTickIsBuy), mc = num(tf.marketCap);
  return cl != null && cl >= 2 && gap != null && gap <= 30 && a === 0 && (mc == null || mc < 27);
}

(async () => {
  const sb = dbManager.getClient();
  const { data: exps, error: e0 } = await sb.from('experiments')
    .select('id,experiment_name,trading_mode,status,created_at')
    .in('trading_mode', ['virtual', 'live']).order('created_at', { ascending: false }).limit(100);
  if (e0) throw e0;
  const hits = [];
  for (const e of exps) {
    let nSell = 0, nHit = 0;
    const sidCount = {};
    for (let off = 0; ; off += 500) {
      const { data, error } = await sb.from('strategy_signals')
        .select('id,created_at,token_address,executed,reason,metadata')
        .eq('experiment_id', e.id).eq('signal_type', 'SELL').eq('executed', true)
        .order('id').range(off, off + 499);
      if (error) throw error;
      for (const r of data) {
        nSell++;
        const m = r.metadata || {};
        const tf = m.trendFactors || {};
        if (!legCond(tf)) continue;
        nHit++;
        sidCount[m.strategyId] = (sidCount[m.strategyId] || 0) + 1;
        // 仅收 bypass 或 sellDebounce 为立即卖的（bundlePumpExit 是 bypass）
        const dbg = m.sellDebounce && m.sellDebounce.mode;
        hits.push({ exp: e.experiment_name, expId: e.id, mode: e.trading_mode, token: r.token_address, at: r.created_at, reason: r.reason, strategyId: m.strategyId, debounce: dbg, tf });
      }
      if (data.length < 500) break;
    }
    if (nSell) console.error(`${e.trading_mode} ${e.experiment_name.slice(0, 42)} ${e.id.slice(0, 8)} sells=${nSell} legCondHit=${nHit} sids=${JSON.stringify(sidCount)}`);
  }
  // 去重 token|at 秒
  const map = new Map();
  for (const x of hits) {
    const k = x.token + '|' + x.at.slice(0, 19);
    if (!map.has(k)) map.set(k, { ...x, exps: [x.exp] });
    else { map.get(k).exps.push(x.exp); }
  }
  const uniq = [...map.values()].sort((a, b) => a.at.localeCompare(b.at));
  console.error('候选命中 ' + hits.length + ' → 去重 ' + uniq.length);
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
    const row = {
      token: u.token, at: u.at, mode: u.mode, exps: u.exps.slice(0, 2), nExp: u.exps.length,
      reason: u.reason, strategyId: u.strategyId, debounce: u.debounce,
      profit: u.tf.profitPercent, clusters: u.tf.entryBundleBuyClusters, gap: u.tf.entryBundlePairGapSec,
      mcap: u.tf.marketCap, hold: u.tf.holdDuration, act30: u.tf.actTotalBnb30s, act10: u.tf.actTotalBnb,
      actTr: u.tf.actTraders, hd: u.tf.holdersExDust, holders: u.tf.holders,
      chg5: u.tf.chg5Pct, chg10: u.tf.chg10Pct, chg30: u.tf.chg30Pct, pt: u.tf.boughtByPointType,
      age: u.tf.tokenAgeSec, base: base ?? null, p0, nTicks: ticks.length,
    };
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
  const OUT = process.env.OUT || path.join(ROOT, 'logs', 'bp-hot-virt.json');
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log('OUT ' + out.length + ' → ' + OUT + ' (' + fs.statSync(OUT).size + ' bytes)');
  process.exit(0);
})().catch((err) => { console.error('FATAL', err.stack || err.message); process.exit(1); });
