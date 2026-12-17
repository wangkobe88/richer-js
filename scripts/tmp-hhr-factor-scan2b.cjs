#!/usr/bin/env node
'use strict';
// 扫描后续：候选细查 + 阈值阶梯 + 交叉 + CUR 放宽规则全清单（只读；182 stdin 跑）
const { dbManager } = require('./src/services/dbManager');
const { attributeRounds } = require('./scripts/tmp-round-pnl.cjs');
const db = dbManager.getClient();
const POOLS = {
  CUR: { w1: 'ae55d0ca-dde5-4f04-bbc1-1decf5fa7c03', w2: '24c408e9-8f94-4e96-9ba1-5266112670a2', w3: 'c59f0ca2-99e2-46f0-a971-d951763b48a7' },
  X9CTL: { w1: 'fbb7a69d-d574-49ed-bd5e-bedb999e0af1', w2: '0b8acd2b-eb48-41f2-b39d-b35a885430c7', w3: 'c70457b3-7ac2-4ac4-97d3-b582bd819725' },
  X8BASE: { w1: '478e447c-4662-43b2-b5d3-b57ed311dc47', w2: '4ffc432f-a8be-472f-a95a-e6af364ebc6d', w3: '9d82c6c3-3e8a-473e-a854-be71e7d9b6cd' },
};
const EXCL_KEYS = new Set(['secToMcap40AfterEntry', 'peakProfitPct', 'profitPercent', 'realHoldDuration', 'holdDuration',
  'entryActTotalBnb30s', 'entryWeakZhuangShape', 'entryMarketCap', 'entryBundleBuyClusters', 'entryBundlePairGapSec',
  'smartBigPosRemainPct', 'smartBigPosWallets', 'lastExitKind', 'lastExitWeakZhuang', 'secSinceLastExit', 'boughtByPointType']);
const isExcluded = (k) => EXCL_KEYS.has(k) || k.startsWith('sinceEntry');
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
async function load(expId, tag) {
  const [trs, sigs] = await Promise.all([
    fetchAll('trades', expId, 'id,token_address,token_symbol,trade_direction,trade_status,input_amount,output_amount,unit_price,created_at,executed_at,signal_id'),
    fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,metadata', q => q.eq('action', 'buy').eq('executed', true)),
  ]);
  const sigById = new Map(sigs.map((s) => [s.id, s]));
  const hhrBuy = new Map();
  for (const s of sigs) {
    if (s.metadata?.pointType?.type !== 'high_hold_retail') continue;
    const a = String(s.token_address || '').toLowerCase();
    if (!hhrBuy.has(a)) hhrBuy.set(a, s);
  }
  const byTok = new Map();
  for (const t of trs) { if (t.trade_status !== 'success') continue; const a = String(t.token_address || '').toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
  const rows = [];
  for (const [addr, buySig] of hhrBuy) {
    const list = byTok.get(addr) || [];
    const res = attributeRounds(list, (bt) => { const sg = sigById.get(bt.signal_id); return sg ? { type: sg.metadata?.pointType?.type || 'unknown', sym: bt.token_symbol } : null; });
    let net = 0, cost = 0;
    for (const r of res.rounds) { net += r.pnl; if (r.type === 'high_hold_retail') cost += r.cost; }
    const tfRaw = buySig.metadata?.trendFactors || {};
    const tf = {};
    for (const [k, v] of Object.entries(tfRaw)) if (!isExcluded(k)) tf[k] = v;
    rows.push({ tag, addr, sym: buySig.token_symbol || addr.slice(0, 10), net, cost, roi: cost > 0 ? net / cost * 100 : 0, tf, created: buySig.created_at });
  }
  return rows;
}
function stat(arr) {
  if (!arr.length) return { n: 0, wr: null, roi: null, net: 0, cost: 0 };
  const net = arr.reduce((s, x) => s + x.net, 0);
  const cost = arr.reduce((s, x) => s + x.cost, 0);
  return { n: arr.length, wr: arr.filter((x) => x.net > 0).length / arr.length * 100, roi: cost > 0 ? net / cost * 100 : null, net, cost };
}
const fmt = (s) => !s.n ? '   0    -        -         -   ' : `${String(s.n).padStart(4)} ${s.wr.toFixed(0).padStart(4)}% ${(s.roi >= 0 ? '+' : '') + s.roi.toFixed(1).padStart(6)}% ${(s.net >= 0 ? '+' : '') + s.net.toFixed(3).padStart(7)}B`;
const cell = (m) => fmt(stat(m));
const cellW = (rows, pred) => [cell(rows.w1.filter(pred)), cell(rows.w2.filter(pred)), cell(rows.w3.filter(pred))].join(' | ');

(async () => {
  const data = {};
  for (const [pool, windows] of Object.entries(POOLS)) {
    data[pool] = {};
    for (const [w, expId] of Object.entries(windows)) data[pool][w] = await load(expId, `${pool}-${w}`);
  }
  const L = [];
  const P = (s = '') => L.push(s);

  const sweep = (label, key, op, thresholds) => {
    P(`\n══ ${label}: ${key} ${op} t ══`);
    for (const [pool, rows] of Object.entries(data)) {
      P(`[${pool}]`);
      for (const t of thresholds) {
        const pred = (x) => { const v = x.tf[key]; return typeof v === 'number' && Number.isFinite(v) ? (op === '>=' ? v >= t : v < t) : false; };
        const all = [...rows.w1, ...rows.w2, ...rows.w3];
        const hit = all.filter(pred);
        const keep = all.filter((x) => !pred(x));
        P(`  ${String(t).padStart(5)} | w1 ${cell(rows.w1.filter(pred))} | w2 ${cell(rows.w2.filter(pred))} | w3 ${cell(rows.w3.filter(pred))} | 池化 ${fmt(stat(hit))} | 留 ${fmt(stat(keep))}`);
      }
      // null count
      const all = [...rows.w1, ...rows.w2, ...rows.w3];
      const nn = all.filter((x) => typeof x.tf[key] !== 'number' || !Number.isFinite(x.tf[key])).length;
      P(`  null/缺键: ${nn}/${all.length}`);
    }
  };
  sweep('famous stale', 'sinceLastFamousAnyBuySec', '>=', [120, 180, 210, 240, 260, 300, 360, 480, 600]);
  sweep('famous big stale', 'sinceLastFamousBigBuySec', '>=', [120, 180, 210, 240, 260, 300, 360, 480, 600]);
  sweep('tradedBlkConcPct', 'tradedBlkConcPct', '<', [20, 25, 28.6, 30, 35]);
  sweep('actSellBnb', 'actSellBnb', '>=', [0.5, 0.7, 0.88, 1.0, 1.5]);
  sweep('smartLifetimeBuyN', 'smartLifetimeBuyN', '<', [1, 2]);
  sweep('famousLifetimeBuyN', 'famousLifetimeBuyN', '<', [1]);

  // HHR 判据参与子句分布
  P('\n══ 参与子句（famous>=1 OR smart>=1）各组合 ══');
  for (const [pool, rows] of Object.entries(data)) {
    const all = [...rows.w1, ...rows.w2, ...rows.w3];
    const cats = {
      'famous>=1 ∧ smart>=1': (x) => (x.tf.famousLifetimeBuyN || 0) >= 1 && (x.tf.smartLifetimeBuyN || 0) >= 1,
      'famous>=1 ∧ smart==0': (x) => (x.tf.famousLifetimeBuyN || 0) >= 1 && (x.tf.smartLifetimeBuyN || 0) < 1,
      'famous==0 ∧ smart>=1': (x) => (x.tf.famousLifetimeBuyN || 0) < 1 && (x.tf.smartLifetimeBuyN || 0) >= 1,
    };
    P(`[${pool}]`);
    for (const [lab, fn] of Object.entries(cats)) P(`  ${lab}: ${fmt(stat(all.filter(fn)))}`);
  }

  // 候选重叠（CUR 池）
  P('\n══ CUR 候选重叠与逐票（machineNetBuy180>=0.15 / famousAny>=260 / famousBig>=260 / tradedBlkConc<28.6） ══');
  {
    const all = [...data.CUR.w1, ...data.CUR.w2, ...data.CUR.w3];
    const cands = {
      M15: (x) => typeof x.tf.machineNetBuy180 === 'number' && x.tf.machineNetBuy180 >= 0.15,
      M25: (x) => typeof x.tf.machineNetBuy180 === 'number' && x.tf.machineNetBuy180 >= 0.25,
      FA260: (x) => typeof x.tf.sinceLastFamousAnyBuySec === 'number' && x.tf.sinceLastFamousAnyBuySec >= 260,
      FB260: (x) => typeof x.tf.sinceLastFamousBigBuySec === 'number' && x.tf.sinceLastFamousBigBuySec >= 260,
      BC286: (x) => typeof x.tf.tradedBlkConcPct === 'number' && x.tf.tradedBlkConcPct < 28.6,
    };
    const keys = Object.keys(cands);
    for (const k of keys) P(`  ${k}: ${fmt(stat(all.filter(cands[k])))} | 占比 ${(all.filter(cands[k]).length / all.length * 100).toFixed(1)}%`);
    P('  交叉计数:');
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
      const both = all.filter((x) => cands[keys[i]](x) && cands[keys[j]](x));
      P(`   ${keys[i]}∩${keys[j]}: n=${both.length} net=${both.reduce((s, x) => s + x.net, 0).toFixed(3)}`);
    }
    for (const k of ['M15', 'FA260', 'FB260', 'BC286']) {
      P(`  --- ${k} 命中逐票 ---`);
      for (const x of all.filter(cands[k])) P(`   ${x.tag} ${x.created.slice(11, 19)} ${x.sym.slice(0, 12).padEnd(12)} net=${x.net.toFixed(3)} roi=${x.roi.toFixed(1)}% mnb180=${x.tf.machineNetBuy180} famAny=${x.tf.sinceLastFamousAnyBuySec} famBig=${x.tf.sinceLastFamousBigBuySec} blkConc=${x.tf.tradedBlkConcPct}`);
    }
  }

  // CUR 放宽规则（各窗 N>=3 ∧ ROI<0 ∧ 池化 ROI≤-4% ∧ 占比 5~60%）全清单 top 40
  P('\n══ CUR 放宽规则全扫（各窗 N>=3 ∧ ROI<0 ∧ 池化 ROI≤−4% ∧ 占比 5~60%）—— 每因子池化最负一条，top 40 ══');
  {
    const ws = data.CUR; const poolRows = [...ws.w1, ...ws.w2, ...ws.w3]; const total = poolRows.length;
    const keys = new Set();
    for (const x of poolRows) for (const k of Object.keys(x.tf)) keys.add(k);
    const quant = (arr, p) => { const a = arr.slice().sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
    const ev = (pred) => { const hit = {}, keep = {}; for (const w of ['w1', 'w2', 'w3']) { hit[w] = ws[w].filter(pred); keep[w] = ws[w].filter((x) => !pred(x)); } return { hit, keep, pooled: stat([...hit.w1, ...hit.w2, ...hit.w3]) }; };
    const mined = [];
    for (const key of keys) {
      const vals = poolRows.map((x) => x.tf[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (vals.length < total * 0.5 || new Set(vals).size < 5) continue;
      for (const p of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
        const thr = quant(vals, p);
        for (const op of ['>=', '<']) {
          const r = ev((x) => { const t = x.tf[key]; if (typeof t !== 'number' || !Number.isFinite(t)) return false; return op === '>=' ? t >= thr : t < thr; });
          const share = r.pooled.n / total;
          if (share < 0.05 || share > 0.60) continue;
          if (!['w1', 'w2', 'w3'].every((w) => r.hit[w].length >= 3 && stat(r.hit[w]).roi < 0)) continue;
          if (!(r.pooled.roi <= -4)) continue;
          mined.push({ key, op, thr, p, share, r });
        }
      }
    }
    const best = new Map();
    for (const m of mined.sort((a, b) => a.r.pooled.net - b.r.pooled.net)) if (!best.has(m.key)) best.set(m.key, m);
    for (const m of [...best.values()].slice(0, 40)) {
      const nm = `${m.key} ${m.op} ${Number.isInteger(m.thr) ? m.thr : m.thr.toFixed(4)}`;
      P(` ${nm.padEnd(42)} | w1 ${cell(m.r.hit.w1)} | w2 ${cell(m.r.hit.w2)} | w3 ${cell(m.r.hit.w3)} | 池化 ${fmt(m.r.pooled)} | 留 ${fmt(stat([...m.r.keep.w1, ...m.r.keep.w2, ...m.r.keep.w3]))} | 占比 ${(m.share * 100).toFixed(0)}%`);
    }
  }

  console.log(L.join('\n'));
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
