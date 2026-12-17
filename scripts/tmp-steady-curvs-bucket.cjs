#!/usr/bin/env node
// 临时：持续上涨家族（steady / smart_money / weak_zhuang）成交回合，按 currentVsLaunchPct 分桶看盈亏偏好。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-steady-curvs-bucket.cjs
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const DIR = process.env.MM_AUDIT_DIR || path.join(__dirname, '../logs/mm-audit-20261212-pt152');
const TYPES = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map(JSON.parse);
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const rows = [];
for (const w of ['w1', 'w2', 'w3']) for (const r of load(w)) if (TYPES.includes(r.type) && r.exec && n(r.pnl) !== null) rows.push({ w, ...r });

const name = { steady_trend_climb: '持续上涨', smart_money_trend_climb: '聪明钱持续上涨', suspected_weak_zhuang: '疑似弱庄' };
const q = (a, p) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(p * b.length))] : null; };
const fmt = (v) => (v === null ? '·' : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)));

function bucketTable(list, label) {
    const vals = list.map((x) => n((x.tf || {}).currentVsLaunchPct)).filter((v) => v !== null);
    if (!vals.length) { console.log(`\n[${label}] 无 currentVsLaunchPct 值`); return; }
    console.log(`\n[${label}] ${list.length} 回合（有 curVs 值 ${vals.length}）｜分位 p5 ${fmt(q(vals, 0.05))} p25 ${fmt(q(vals, 0.25))} p50 ${fmt(q(vals, 0.5))} p75 ${fmt(q(vals, 0.75))} p95 ${fmt(q(vals, 0.95))} max ${fmt(Math.max(...vals))}`);
    const B = [[30, 35], [35, 40], [40, 45], [45, 50], [50, 55], [55, 60], [60, 65], [65, 70]];
    const labelB = ['30~35', '35~40', '40~45', '45~50', '50~55', '55~60', '60~65', '65~70'];
    console.log('   区间'.padEnd(10) + '回合'.padStart(5) + '胜率'.padStart(6) + '净额(B)'.padStart(10) + '成本(B)'.padStart(9) + 'ROI'.padStart(9) + '  逐轮中位'.padStart(9));
    for (let i = 0; i < B.length; i++) {
        const [lo, hi] = B[i];
        const g = list.filter((x) => { const v = n((x.tf || {}).currentVsLaunchPct); return v !== null && v >= lo && v < hi; });
        if (!g.length) continue;
        const pnl = g.reduce((s, x) => s + x.pnl, 0);
        const cost = g.reduce((s, x) => s + (n(x.cost) || 0.2), 0);
        const w = g.filter((x) => x.pnl > 0).length;
        const rois = g.map((x) => x.roi).filter((v) => n(v) !== null).sort((a, b) => a - b);
        const med = rois.length ? rois[Math.floor(rois.length / 2)] : null;
        console.log(labelB[i].padEnd(10) + String(g.length).padStart(5) + String(Math.round(w / g.length * 100) + '%').padStart(6)
            + (pnl >= 0 ? '+' : '') + pnl.toFixed(4).padStart(9) + cost.toFixed(2).padStart(9)
            + ((cost > 0 ? pnl / cost * 100 : 0) >= 0 ? '+' : '') + (cost > 0 ? pnl / cost * 100 : 0).toFixed(1).padStart(8) + '%'
            + (med === null ? '·' : (med >= 0 ? '+' : '') + med.toFixed(1) + '%').padStart(9));
    }
}

bucketTable(rows, '持续上涨家族（三类型合并）');
for (const t of TYPES) bucketTable(rows.filter((x) => x.type === t), name[t]);
