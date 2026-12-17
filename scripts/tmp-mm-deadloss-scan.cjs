#!/usr/bin/env node
// 临时：普通做市币「死单过滤」扫描——找区分「死单（买点后 10 分钟最大涨幅 <20%）」vs
//   「大涨（>=100%）」的 fire 因子（事前可观测）。PT155 新回测口径。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-mm-deadloss-scan.cjs
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const DIR = process.env.MM_AUDIT_DIR || path.join(__dirname, '../logs/mm-audit-20261212-pt155');
const T = 'market_maker_regular_pit';
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map(JSON.parse);
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const rows = [];
for (const w of ['w1', 'w2', 'w3']) for (const r of load(w)) if (r.type === T && r.exec && r.oc && r.oc.entry && !r.oc.stale && n(r.pnl) !== null) rows.push({ w, ...r });

const dead = rows.filter((r) => r.oc.max600 < 20);
const mid = rows.filter((r) => r.oc.max600 >= 20 && r.oc.max600 < 100);
const big = rows.filter((r) => r.oc.max600 >= 100);
const sum = (a) => a.reduce((s, r) => s + r.pnl, 0);
const wr = (a) => a.filter((r) => r.pnl > 0).length / Math.max(1, a.length);
console.log(`普通做市币成交 ${rows.length} 回合：死单(<20%) ${dead.length} Σ${sum(dead).toFixed(3)}B 胜率${(wr(dead)*100).toFixed(0)}% | 小涨(20~100%) ${mid.length} Σ${sum(mid).toFixed(3)}B | 大涨(>=100%) ${big.length} Σ${sum(big).toFixed(3)}B 胜率${(wr(big)*100).toFixed(0)}%`);

// effect size（死单 vs 大涨）：d = (mean_dead - mean_big) / pooled_std
function effect(deadVals, bigVals) {
    if (deadVals.length < 3 || bigVals.length < 3) return null;
    const m = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    const vv = (a) => a.reduce((s, x) => s + (x - m(a)) ** 2, 0) / (a.length - 1);
    const pooled = Math.sqrt((vv(deadVals) * (deadVals.length - 1) + vv(bigVals) * (bigVals.length - 1)) / (deadVals.length + bigVals.length - 2));
    if (!(pooled > 0)) return null;
    return (m(deadVals) - m(bigVals)) / pooled;
}
const keys = new Set(); for (const r of rows) for (const k of Object.keys(r.tf || {})) keys.add(k);
const out = [];
for (const k of keys) {
    const dv = dead.map((r) => n((r.tf || {})[k])).filter((x) => x !== null);
    const bv = big.map((r) => n((r.tf || {})[k])).filter((x) => x !== null);
    if (dv.length + bv.length < Math.max(6, rows.length * 0.5)) continue;
    const d = effect(dv, bv);
    if (d === null) continue;
    const dm = dv.reduce((s, x) => s + x, 0) / dv.length, bm = bv.reduce((s, x) => s + x, 0) / bv.length;
    out.push({ k, d: Math.abs(d), sign: d >= 0 ? '+' : '−', dm, bm, n: dv.length + bv.length });
}
out.sort((a, b) => b.d - a.d);
console.log('\n=== 死单 vs 大涨 区分度（|d| 降序 top 25，不限阈值）===');
console.log('因子'.padEnd(32) + '|d|  方向  死单均值   大涨均值   样本');
for (const o of out.slice(0, 25)) {
    console.log(o.k.padEnd(32) + o.d.toFixed(2).padStart(4) + '  ' + o.sign.padStart(3) + '  '
        + (Math.abs(o.dm) >= 100 ? o.dm.toFixed(0) : o.dm.toFixed(2)).padStart(9) + ' '
        + (Math.abs(o.bm) >= 100 ? o.bm.toFixed(0) : o.bm.toFixed(2)).padStart(9) + '  ' + o.n);
}
