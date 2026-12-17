#!/usr/bin/env node
// 临时：持续上涨家族——对比 marketCap（BNB 市值）与 currentVsLaunchPct（较发行涨幅）两个因子对盈亏的敏感度。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-steady-mcap-vs-curvs.cjs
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
const fmt = (v) => (v === null ? '·' : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)));

// effect size（Cohen's d）
function effectSize(list, key) {
    const vals = list.map((x) => ({ pnl: x.pnl, v: n((x.tf || {})[key]) })).filter((x) => x.v !== null);
    if (vals.length < 8) return null;
    const ws = vals.filter((x) => x.pnl > 0).map((x) => x.v), ls = vals.filter((x) => x.pnl <= 0).map((x) => x.v);
    if (ws.length < 3 || ls.length < 3) return null;
    const m = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    const vv = (a) => a.reduce((s, x) => s + (x - m(a)) ** 2, 0) / (a.length - 1);
    const pooled = Math.sqrt((vv(ws) * (ws.length - 1) + vv(ls) * (ls.length - 1)) / (vals.length - 2));
    if (!(pooled > 0)) return null;
    return { d: (m(ws) - m(ls)) / pooled, wm: m(ws), lm: m(ls), n: vals.length };
}

function bucket(list, key, label, edges, labels) {
    const vals = list.map((x) => n((x.tf || {})[key])).filter((v) => v !== null);
    if (!vals.length) { console.log(`  [${label}] 无值`); return; }
    console.log(`  [${label}] ${list.length} 回合（有值 ${vals.length}）｜p5 ${fmt(q(vals, 0.05))} p25 ${fmt(q(vals, 0.25))} p50 ${fmt(q(vals, 0.5))} p75 ${fmt(q(vals, 0.75))} p95 ${fmt(q(vals, 0.95))} max ${fmt(Math.max(...vals))}`);
    console.log('     区间'.padEnd(11) + '回合'.padStart(5) + '胜率'.padStart(6) + '净额(B)'.padStart(10) + '成本(B)'.padStart(9) + 'ROI'.padStart(9) + '逐轮中位'.padStart(9));
    for (let i = 0; i < edges.length - 1; i++) {
        const lo = edges[i], hi = edges[i + 1];
        const g = list.filter((x) => { const v = n((x.tf || {})[key]); return v !== null && v >= lo && v < hi; });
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

const MC_EDGES = [0, 4, 6, 8, 10, 12, 15, 20, 30, Infinity];
const MC_LABELS = ['<4', '4~6', '6~8', '8~10', '10~12', '12~15', '15~20', '20~30', '≥30'];

console.log('========== 合并（147 回合）==========');
const esMC = effectSize(rows, 'marketCap'), esCV = effectSize(rows, 'currentVsLaunchPct');
console.log(`effect size：marketCap d=${esMC ? esMC.d.toFixed(2) : '·'}（赢均值 ${esMC ? esMC.wm.toFixed(2) : '·'} vs 亏均值 ${esMC ? esMC.lm.toFixed(2) : '·'}）｜currentVsLaunchPct d=${esCV ? esCV.d.toFixed(2) : '·'}（赢 ${esCV ? esCV.wm.toFixed(1) : '·'} vs 亏 ${esCV ? esCV.lm.toFixed(1) : '·'}）`);
console.log('\n--- marketCap 分桶 ---');
bucket(rows, 'marketCap', 'marketCap(BNB)', MC_EDGES, MC_LABELS);
console.log('\n--- currentVsLaunchPct 分桶（对照）---');
bucket(rows, 'currentVsLaunchPct', 'curVs(%)', [30, 40, 50, 60, 70], ['30~40', '40~50', '50~60', '60~70']);

for (const t of TYPES) {
    const sub = rows.filter((x) => x.type === t);
    if (!sub.length) continue;
    const eMC = effectSize(sub, 'marketCap'), eCV = effectSize(sub, 'currentVsLaunchPct');
    console.log(`\n========== ${name[t]}（${sub.length} 回合）==========`);
    console.log(`effect size：marketCap d=${eMC ? eMC.d.toFixed(2) : '·'}｜curVs d=${eCV ? eCV.d.toFixed(2) : '·'}`);
    console.log('--- marketCap 分桶 ---');
    bucket(sub, 'marketCap', 'marketCap(BNB)', MC_EDGES, MC_LABELS);
}
