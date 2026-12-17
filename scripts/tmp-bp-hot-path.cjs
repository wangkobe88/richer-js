#!/usr/bin/env node
// T336 续 探索：bundlePumpExit 触发后的价格路径（182 跑，只读）
// 输入：logs/bp-hot-sigs.json（tmp-bp-hot-sigs.cjs 产物）
// 输出：logs/bp-hot-path.json —— 去重后的每个 (token, at) 触发点的卖后走势
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
const num = (v) => (v == null ? null : Number(v));
const r1 = (v) => (v == null ? null : +v.toFixed(2));
const WINS = [60, 300, 900, 1800, 3600];

(async () => {
  const db = dbManager.getClient();
  const sigs = JSON.parse(fs.readFileSync(process.env.IN || path.join(ROOT, 'logs', 'bp-hot-sigs.json'), 'utf8'));
  const map = new Map();
  for (const x of sigs) {
    const k = x.token + '|' + x.at.slice(0, 19);
    if (!map.has(k)) map.set(k, { ...x, exps: [x.exp] });
    else map.get(k).exps.push(x.exp);
  }
  const uniq = [...map.values()].sort((a, b) => a.at.localeCompare(b.at));
  const out = [];
  for (const u of uniq) {
    const at = Date.parse(u.at);
    const from = new Date(at - 180 * 1000).toISOString();
    const to = new Date(at + 3610 * 1000).toISOString();
    const rows = [];
    for (let off = 0; ; off += 1000) {
      const r = await db.from('wss_price_ticks')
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
      token: u.token, at: u.at, nExp: u.exps.length,
      profit: u.tf.profitPercent, clusters: u.tf.entryBundleBuyClusters, gap: u.tf.entryBundlePairGapSec,
      mcap: u.tf.marketCap, hold: u.tf.holdDuration, act30: u.tf.actTotalBnb30s, act10: u.tf.actTotalBnb,
      actTr: u.tf.actTraders, hd: u.tf.holdersExDust, holders: u.tf.holders,
      chg5: u.tf.chg5Pct, chg10: u.tf.chg10Pct, chg30: u.tf.chg30Pct,
      pt: u.tf.boughtByPointType, age: u.tf.tokenAgeSec, base: base ?? null, p0, nTicks: ticks.length,
    };
    if (!base) { out.push(row); continue; }
    for (const W of WINS) {
      let hi = -Infinity, lo = Infinity, hiAt = null, loAt = null, last = null, hiAbs = null;
      for (const k of ticks) {
        if (!k.ok || !k.p || k.chain <= at) continue;
        const dt = (k.chain - at) / 1000;
        if (dt > W) break;
        if (k.p > hi) { hi = k.p; hiAt = r1(dt); hiAbs = k.chain; }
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
  const OUT = process.env.OUT || path.join(ROOT, 'logs', 'bp-hot-path.json');
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.error('完成 ' + out.length + ' 条 → ' + OUT + ' (' + fs.statSync(OUT).size + ' bytes)');
  process.exit(0);
})().catch((err) => { console.error('FATAL', err.stack || err.message); process.exit(1); });
