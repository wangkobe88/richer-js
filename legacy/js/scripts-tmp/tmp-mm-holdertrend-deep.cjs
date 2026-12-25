#!/usr/bin/env node
// 临时：做市币 holderTrend（持有人趋势）深挖——唯一有信号的因子族（holderTrendStrengthScore |d|=0.55）。
//   语义：最近 8 块（≈4s）持有人数（holderCount）的变化趋势。大涨=持有人数上升（更多人持有），死单=持有人退出。
//   输出：①每键 effect size ②分桶 ③组合 ④死单/大涨明细（理解机制）⑤null 缺失分布。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-mm-holdertrend-deep.cjs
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
const tf = (r, k) => n((r.tf || {})[k]);
const sum = (a) => a.reduce((s, r) => s + r.pnl, 0);
const wr = (a) => a.filter((r) => r.pnl > 0).length / Math.max(1, a.length);
const mean = (a, k) => { const v = a.map((r) => tf(r, k)).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const miss = (a, k) => a.filter((r) => tf(r, k) === null).length;

function effect(deadVals, bigVals) {
    if (deadVals.length < 3 || bigVals.length < 3) return null;
    const m = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    const vv = (a) => a.reduce((s, x) => s + (x - m(a)) ** 2, 0) / (a.length - 1);
    const pooled = Math.sqrt((vv(deadVals) * (deadVals.length - 1) + vv(bigVals) * (bigVals.length - 1)) / (deadVals.length + bigVals.length - 2));
    if (!(pooled > 0)) return null;
    return (m(deadVals) - m(bigVals)) / pooled;
}

const KEYS = ['holderTrendStrengthScore','holderTrendRiseRatio','holderTrendHolderCountUp','holderTrendMedianUp','holderTrendGrowthRatio','holderTrendSlope','holderTrendSlopeExSniper','holderTrendCV','holderTrendRecentDecreaseCount','holderTrendRecentDecreaseRatio','holderTrendConsecutiveDecreases','holderTrendDataPoints'];
console.log(`做市币成交 ${rows.length} 回合（死单 ${dead.length} Σ${sum(dead).toFixed(2)}B / 小涨 ${mid.length} / 大涨 ${big.length} Σ${sum(big).toFixed(2)}B）\n`);
console.log('=== ① holderTrend 各键 effect size（死单 vs 大涨）===');
console.log('因子'.padEnd(34) + '|d|  方向  死单均值  大涨均值  缺失(死/大)');
const out = [];
for (const k of KEYS) {
    const dv = dead.map((r) => tf(r, k)).filter((x) => x !== null);
    const bv = big.map((r) => tf(r, k)).filter((x) => x !== null);
    const d = effect(dv, bv);
    const f = (x) => (x === null ? '  -  ' : (Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(3)));
    console.log(k.padEnd(34) + (d === null ? '  -' : Math.abs(d).toFixed(2).padStart(4)) + '  ' + (d === null ? ' ' : (d >= 0 ? '+' : '−')).padStart(3) + '  ' + f(mean(dead, k)).padStart(9) + ' ' + f(mean(big, k)).padStart(9) + `  ${miss(dead, k)}/${miss(big, k)}`);
    if (d !== null) out.push({ k, d: Math.abs(d), sign: d >= 0 ? '+' : '−' });
}
out.sort((a, b) => b.d - a.d);

const bucket = (k, label, edges) => {
    console.log(`\n[${label}]（全体做市币回合分桶）`);
    for (let i = 0; i <= edges.length; i++) {
        const lo = i === 0 ? -Infinity : edges[i - 1], hi = i === edges.length ? Infinity : edges[i];
        const sel = rows.filter((r) => { const v = tf(r, k); return v !== null && v > lo && v <= hi; });
        const s = sum(sel), w = wr(sel), dN = sel.filter((r) => r.oc.max600 < 20).length, bN = sel.filter((r) => r.oc.max600 >= 100).length;
        console.log(`  (${i===0?'-∞':edges[i-1]},${i===edges.length?'+∞':hi}] ${String(sel.length).padStart(3)}回合 Σ${(s>=0?'+':'')+s.toFixed(2)}B ${(w*100).toFixed(0)}% [死${dN}/大${bN}]`);
    }
};
// 分桶用 effect size 前 4 的键
for (const o of out.slice(0, 4)) {
    const k = o.k;
    if (k === 'holderTrendStrengthScore') bucket(k, 'holderTrendStrengthScore 强度分', [40, 55, 70, 85]);
    else if (k === 'holderTrendRiseRatio') bucket(k, 'holderTrendRiseRatio 上升比例', [0.4, 0.6, 0.8, 1.0]);
    else if (k === 'holderTrendHolderCountUp') bucket(k, 'holderTrendHolderCountUp 持有人数上升(0/1)', [-0.5, 0.5, 1.5]);
    else if (k === 'holderTrendMedianUp') bucket(k, 'holderTrendMedianUp 中位数上升(0/1)', [-0.5, 0.5, 1.5]);
    else if (k === 'holderTrendGrowthRatio') bucket(k, 'holderTrendGrowthRatio 增长比%', [0, 20, 50, 100]);
    else if (k === 'holderTrendSlope') bucket(k, 'holderTrendSlope 斜率', [0, 0.05, 0.1, 0.2]);
    else if (k === 'holderTrendSlopeExSniper') bucket(k, 'holderTrendSlopeExSniper 剔狙击斜率', [0, 0.05, 0.1, 0.2]);
}

// 组合：strengthScore 低 + riseRatio 低（联合弱趋势）
console.log('\n=== ③ 组合：holderTrend 弱趋势（持有人数不上升）===')
const combo = (label, pred) => {
    const sel = rows.filter(pred), rest = rows.filter((r) => !pred(r));
    console.log(`${label}：拦 ${sel.length} 回合 Σ${sum(sel).toFixed(2)}B 胜率${(wr(sel)*100).toFixed(0)}% [死${sel.filter(r=>r.oc.max600<20).length}/大${sel.filter(r=>r.oc.max600>=100).length}]；剩 ${rest.length} 回合 Σ${sum(rest).toFixed(2)}B 胜率${(wr(rest)*100).toFixed(0)}%`);
};
combo('riseRatio < 0.6', (r) => { const v = tf(r, 'holderTrendRiseRatio'); return v !== null && v < 0.6; });
combo('riseRatio <= 0.5', (r) => { const v = tf(r, 'holderTrendRiseRatio'); return v !== null && v <= 0.5; });
combo('HolderCountUp == 0', (r) => tf(r, 'holderTrendHolderCountUp') === 0);
combo('MedianUp == 0', (r) => tf(r, 'holderTrendMedianUp') === 0);
combo('strengthScore < 70', (r) => { const v = tf(r, 'holderTrendStrengthScore'); return v !== null && v < 70; });
combo('strengthScore < 60', (r) => { const v = tf(r, 'holderTrendStrengthScore'); return v !== null && v < 60; });
combo('riseRatio<0.6 或 MedianUp==0', (r) => { const v = tf(r, 'holderTrendRiseRatio'), m = tf(r, 'holderTrendMedianUp'); return (v !== null && v < 0.6) || m === 0; });

// ④ 明细：死单 vs 大涨的 holderTrend 值
console.log('\n=== ④ 死单（max600<20）holderTrend 明细（按 pnl 升序前 12）===');
console.log('票'.padEnd(12) + 'pnl'.padStart(8) + ' strength'.padStart(9) + ' riseRatio'.padStart(10) + ' cntUp'.padStart(6) + ' medUp'.padStart(6) + ' growth'.padStart(8) + ' slope'.padStart(8) + ' decCnt'.padStart(7));
for (const r of dead.sort((a, b) => a.pnl - b.pnl).slice(0, 12)) {
    console.log((r.sym || '?').slice(0, 12).padEnd(12) + r.pnl.toFixed(3).padStart(8)
        + (tf(r, 'holderTrendStrengthScore') ?? '-').toFixed(1).padStart(9) + (tf(r, 'holderTrendRiseRatio') ?? '-').toFixed(2).padStart(10)
        + String(tf(r, 'holderTrendHolderCountUp') ?? '-').padStart(6) + String(tf(r, 'holderTrendMedianUp') ?? '-').padStart(6)
        + (tf(r, 'holderTrendGrowthRatio') ?? '-').toFixed(0).padStart(8) + (tf(r, 'holderTrendSlope') ?? '-').toFixed(3).padStart(8)
        + String(tf(r, 'holderTrendRecentDecreaseCount') ?? '-').padStart(7));
}
console.log('\n=== 大涨（max600>=100）holderTrend 明细（按 pnl 降序前 12）===');
console.log('票'.padEnd(12) + 'pnl'.padStart(8) + ' strength'.padStart(9) + ' riseRatio'.padStart(10) + ' cntUp'.padStart(6) + ' medUp'.padStart(6) + ' growth'.padStart(8) + ' slope'.padStart(8) + ' decCnt'.padStart(7));
for (const r of big.sort((a, b) => b.pnl - a.pnl).slice(0, 12)) {
    console.log((r.sym || '?').slice(0, 12).padEnd(12) + r.pnl.toFixed(3).padStart(8)
        + (tf(r, 'holderTrendStrengthScore') ?? '-').toFixed(1).padStart(9) + (tf(r, 'holderTrendRiseRatio') ?? '-').toFixed(2).padStart(10)
        + String(tf(r, 'holderTrendHolderCountUp') ?? '-').padStart(6) + String(tf(r, 'holderTrendMedianUp') ?? '-').padStart(6)
        + (tf(r, 'holderTrendGrowthRatio') ?? '-').toFixed(0).padStart(8) + (tf(r, 'holderTrendSlope') ?? '-').toFixed(3).padStart(8)
        + String(tf(r, 'holderTrendRecentDecreaseCount') ?? '-').padStart(7));
}
