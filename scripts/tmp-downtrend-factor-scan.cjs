#!/usr/bin/env node
// 临时：下跌回补 downtrend_recovery_reentry 的因子扫描——判据键逐票 + 全 tf 键赢/输区分度。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-downtrend-factor-scan.cjs
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const DIR = process.env.MM_AUDIT_DIR || path.join(__dirname, '../logs/mm-audit-20261212-pt152');
const T = 'downtrend_recovery_reentry';
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map(JSON.parse);
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const rows = [];
for (const w of ['w1', 'w2', 'w3']) for (const r of load(w)) if (r.type === T && r.exec && n(r.pnl) !== null) rows.push({ w, ...r });

const winners = rows.filter((x) => x.pnl > 0), losers = rows.filter((x) => x.pnl <= 0);
console.log(`下跌回补 共 ${rows.length} 票：赢 ${winners.length} / 亏 ${losers.length}（Σ ${rows.reduce((s, x) => s + x.pnl, 0).toFixed(4)} B）`);

// 判据相关键逐票表
const CRIT = ['tokenAgeSec', 'currentVsLaunchPct', 'riseLegSec', 'riseLegAmplPct', 'riseConcentrationPct', 'tradedBlkConcPct', 'tradedBlkChg5Pct', 'chg5Pct', 'chg10Pct', 'chg30Pct', 'surgeStartSec', 'secSinceLastExit', 'anchorTickIsBuy', 'actTotalBnb30s', 'earlyReturn', 'marketCap'];
console.log('\n=== 判据键逐票（按 pnl 降序）===');
const hdr = ['sym', 'pnl'].concat(CRIT);
console.log(hdr.map((c) => (c === 'sym' ? c.padEnd(12) : c.padStart(9))).join(''));
for (const x of [...rows].sort((a, b) => b.pnl - a.pnl)) {
    const tf = x.tf || {};
    const cells = [(x.sym || '').padEnd(12), (x.pnl >= 0 ? '+' : '') + x.pnl.toFixed(4).padStart(9)];
    for (const k of CRIT) { const v = n(tf[k]); cells.push((v === null ? '·' : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2))).padStart(9)); }
    console.log(cells.join(''));
}

// 全 tf 键区分度：Cohen's d（赢/输两组均值差 ÷ 合并标准差）+ 高/低半盈亏
console.log('\n=== 全因子区分度（|d| ≥ 0.8 且至少 16 票有值）===');
const keys = new Set(); for (const x of rows) for (const k of Object.keys(x.tf || {})) keys.add(k);
const out = [];
for (const k of keys) {
    const vals = rows.map((x) => ({ pnl: x.pnl, v: n((x.tf || {})[k]) })).filter((x) => x.v !== null);
    if (vals.length < 16) continue;
    const ws = vals.filter((x) => x.pnl > 0).map((x) => x.v), ls = vals.filter((x) => x.pnl <= 0).map((x) => x.v);
    if (ws.length < 3 || ls.length < 3) continue;
    const m = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    const vv = (a) => a.reduce((s, x) => s + (x - m(a)) ** 2, 0) / (a.length - 1);
    const pooled = Math.sqrt((vv(ws) * (ws.length - 1) + vv(ls) * (ls.length - 1)) / (vals.length - 2));
    if (!(pooled > 0)) continue;
    const d = (m(ws) - m(ls)) / pooled;
    // 高/低半（按因子值中位数切）
    const sorted = [...vals].sort((a, b) => a.v - b.v);
    const hi = sorted.slice(Math.floor(sorted.length / 2)), lo = sorted.slice(0, Math.floor(sorted.length / 2));
    const sum = (a) => a.reduce((s, x) => s + x.pnl, 0);
    const wr = (a) => a.filter((x) => x.pnl > 0).length / a.length;
    out.push({ k, d: Math.abs(d), sign: d >= 0 ? '+' : '−', ws: m(ws), ls: m(ls), n: vals.length, hi: { pnl: sum(hi), wr: wr(hi) }, lo: { pnl: sum(lo), wr: wr(lo) } });
}
out.sort((a, b) => b.d - a.d);
console.log('因子'.padEnd(30) + '|d|  方向  赢均值   亏均值   高半(盈亏/胜率)   低半(盈亏/胜率)');
for (const o of out.filter((o) => o.d >= 0.8).slice(0, 40)) {
    console.log(o.k.padEnd(30) + o.d.toFixed(2).padStart(4) + '  ' + o.sign.padStart(3) + '  '
        + o.ws.toFixed(2).padStart(8) + ' ' + o.ls.toFixed(2).padStart(8) + '   '
        + (o.hi.pnl >= 0 ? '+' : '') + o.hi.pnl.toFixed(3).padStart(7) + '/' + (o.hi.wr * 100).toFixed(0) + '%'.padStart(4)
        + '   ' + (o.lo.pnl >= 0 ? '+' : '') + o.lo.pnl.toFixed(3).padStart(7) + '/' + (o.lo.wr * 100).toFixed(0) + '%'.padStart(4));
}
