#!/usr/bin/env node
// 临时：其他买入臂（普通做市币 / 未火低活 / 独舞 / 冷寂坑）按 curVs 分桶看盈亏偏好。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-other-arms-bucket.cjs
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const DIR = process.env.MM_AUDIT_DIR || path.join(__dirname, '../logs/mm-audit-20261212-pt152');
const TYPES = ['market_maker_regular_pit', 'unfired_low_activity', 'strongbacker_solo_dance', 'famous_holder_cold_pit'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map(JSON.parse);
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const rows = [];
for (const w of ['w1', 'w2', 'w3']) for (const r of load(w)) if (TYPES.includes(r.type) && r.exec && n(r.pnl) !== null) rows.push({ w, ...r });
const name = { market_maker_regular_pit: '普通做市币', unfired_low_activity: '未火低活', strongbacker_solo_dance: '独舞', famous_holder_cold_pit: 'Famous 冷寂坑' };
const q = (a, p) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(p * b.length))] : null; };
const fmt = (v) => (v === null ? '·' : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)));

function bucket(list, label, edges, labels) {
    const vals = list.map((x) => n((x.tf || {}).currentVsLaunchPct)).filter((v) => v !== null);
    if (!vals.length) { console.log(`\n[${label}] ${list.length} 回合，无 curVs 值`); return; }
    console.log(`\n[${label}] ${list.length} 回合（curVs 有值 ${vals.length}）｜p5 ${fmt(q(vals, 0.05))} p25 ${fmt(q(vals, 0.25))} p50 ${fmt(q(vals, 0.5))} p75 ${fmt(q(vals, 0.75))} p95 ${fmt(q(vals, 0.95))} max ${fmt(Math.max(...vals))}`);
    console.log('   区间'.padEnd(11) + '回合'.padStart(5) + '胜率'.padStart(6) + '净额(B)'.padStart(10) + '成本(B)'.padStart(9) + 'ROI'.padStart(9) + '逐轮中位'.padStart(9));
    for (let i = 0; i < edges.length - 1; i++) {
        const lo = edges[i], hi = edges[i + 1];
        const g = list.filter((x) => { const v = n((x.tf || {}).currentVsLaunchPct); return v !== null && v >= lo && v < hi; });
        if (!g.length) continue;
        const pnl = g.reduce((s, x) => s + x.pnl, 0);
        const cost = g.reduce((s, x) => s + (n(x.cost) || 0.2), 0);
        const w = g.filter((x) => x.pnl > 0).length;
        const rois = g.map((x) => x.roi).filter((v) => n(v) !== null).sort((a, b) => a - b);
        const med = rois.length ? rois[Math.floor(rois.length / 2)] : null;
        console.log(labels[i].padEnd(11) + String(g.length).padStart(5) + String(Math.round(w / g.length * 100) + '%').padStart(6)
            + (pnl >= 0 ? '+' : '') + pnl.toFixed(4).padStart(9) + cost.toFixed(2).padStart(9)
            + ((cost > 0 ? pnl / cost * 100 : 0) >= 0 ? '+' : '') + (cost > 0 ? pnl / cost * 100 : 0).toFixed(1).padStart(8) + '%'
            + (med === null ? '·' : (med >= 0 ? '+' : '') + med.toFixed(1) + '%').padStart(9));
    }
}

for (const t of TYPES) {
    const sub = rows.filter((x) => x.type === t);
    if (!sub.length) { console.log(`\n[${name[t]}] 0 回合`); continue; }
    if (t === 'market_maker_regular_pit') bucket(sub, name[t], [80, 100, 150, 200, 300, 400, 500, 600], ['80~100', '100~150', '150~200', '200~300', '300~400', '400~500', '500~600']);
    else bucket(sub, name[t], [-Infinity, 20, 40, 60, 80, 100, 150, Infinity], ['<20', '20~40', '40~60', '60~80', '80~100', '100~150', '≥150']);
}
