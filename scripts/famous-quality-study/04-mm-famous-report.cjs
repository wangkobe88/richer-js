#!/usr/bin/env node
/**
 * 课题一·报告：做市臂（普通做市币 market_maker_regular_pit）成交买点上的 famous——谁好谁不好（本地跑，纯读 01/02 的产物）。
 * 用法：node scripts/famous-quality-study/04-mm-famous-report.cjs [--type <买点类型>] [--min-n 1]
 *
 * 三个层次：
 *   A. 做市买点按「fire 那一刻有没有 famous 买过」拆开看盈亏（按窗口）
 *   B. 逐 famous 钱包：出现在哪些做市买点上、这些回合的盈亏、它自己在这张票上的结局（事后，只作描述）、
 *      以及它在全市场的履历（首买之后 5 分钟币价 / 它自己的收益率）
 *   C. as-of 钱包质量分（只用本票 fire 之前的全市场履历）→ 做市买点盈亏分桶
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const TYPE = opt('--type', L.MM_TYPE);
const OUT = path.join(__dirname, 'out');
const R = JSON.parse(fs.readFileSync(path.join(OUT, 'rounds.json'), 'utf8'));
const U = JSON.parse(fs.readFileSync(path.join(OUT, 'universe.json'), 'utf8'));
const WINS = ['w1', 'w2', 'w3', 'w4', 'gd190'];
const uniBy = new Map(U.events.map((e) => [`${e.w}|${e.a}`, e]));

// 去重：金狗 190 集合与 w2 / w3 时间窗重叠——同票同 fire 时刻只算一次（保留时间窗那一笔）
{
    const all = R.rounds.filter((r) => r.type === TYPE && r.fire && r.fire.p);
    const seen = new Set();
    R.rounds = [...all].sort((x, y) => (x.win === 'gd190') - (y.win === 'gd190')).filter((r) => { const k = `${r.a}|${r.fire.t}`; if (seen.has(k)) return false; seen.add(k); return true; });
    console.log(`去重：${TYPE} 成交买点 ${all.length} → ${R.rounds.length}（金狗 190 与 w2 / w3 重叠的同票同 fire 时刻已合并）`);
}
const rounds = R.rounds;
const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
const wr = (arr) => (arr.length ? (arr.filter((x) => x.profitable).length / arr.length * 100).toFixed(0) + '%' : '—');
const line = (label, arr) => `${label.padEnd(34)} ${String(arr.length).padStart(4)} ${wr(arr).padStart(5)} ${L.sgn(sum(arr, (x) => x.pnl)).padStart(9)}  均ROI ${L.sgn(L.mean(arr.map((x) => x.roi)), 1).padStart(6)}%  买后5分钟最高均 ${L.sgn(L.mean(arr.map((x => x.up300))) * 100, 1).padStart(6)}%`;

console.log(`== 课题一 A：${TYPE} 成交买点 × fire 那一刻 famous 是否已买过 ==`);
console.log('窗口        全部买点            ｜无 famous             ｜有 famous             ｜其中有「大持仓」famous(峰值成本≥0.09B)');
for (const w of WINS) {
    const a = rounds.filter((r) => r.win === w), n = a.filter((r) => r.famN === 0), f = a.filter((r) => r.famN > 0), b = a.filter((r) => r.famNBig > 0);
    const c = (x) => `${String(x.length).padStart(3)}票 ${wr(x).padStart(4)} ${L.sgn(sum(x, (r) => r.pnl))}`;
    console.log(`${w.padEnd(6)} ${c(a).padEnd(26)}｜${c(n).padEnd(26)}｜${c(f).padEnd(26)}｜${c(b)}`);
}
{
    const n = rounds.filter((r) => r.famN === 0), f = rounds.filter((r) => r.famN > 0);
    console.log(`${'合计'.padEnd(6)} ${`${rounds.length}票 ${wr(rounds)} ${L.sgn(sum(rounds, (r) => r.pnl))}`.padEnd(26)}｜${`${n.length}票 ${wr(n)} ${L.sgn(sum(n, (r) => r.pnl))}`.padEnd(26)}｜${`${f.length}票 ${wr(f)} ${L.sgn(sum(f, (r) => r.pnl))}`.padEnd(26)}｜`);
}
console.log('\n有 famous 的做市买点，按 famous 钱包数 / 买额：');
for (const [label, pred] of [['1 个钱包', (r) => r.famN === 1], ['2 个钱包', (r) => r.famN === 2], ['≥3 个钱包', (r) => r.famN >= 3],
    ['famous 累计买 <0.2B', (r) => r.famN > 0 && r.famBuyBn < 0.2], ['0.2~0.5B', (r) => r.famBuyBn >= 0.2 && r.famBuyBn < 0.5], ['0.5~1B', (r) => r.famBuyBn >= 0.5 && r.famBuyBn < 1], ['≥1B', (r) => r.famBuyBn >= 1]]) {
    console.log(line(label, rounds.filter(pred)));
}
console.log('\n有 famous 的做市买点，按 fire 那一刻 famous 的持仓状态（池内可见净持仓）：');
const exitFrac = (r) => { let pk = 0, nt = 0; for (const z of r.fam) { pk += z.peakTk; nt += z.netTk; } return pk > 0 ? 1 - nt / pk : null; };
for (const [label, pred] of [['已全部卖出（≥95%）', (r) => r.famN > 0 && exitFrac(r) >= 0.95], ['卖了一半以上（50~95%）', (r) => { const e = exitFrac(r); return e != null && e >= 0.5 && e < 0.95; }], ['基本没卖（<50%）', (r) => { const e = exitFrac(r); return e != null && e < 0.5; }],
    ['famous 一笔都没卖过', (r) => r.famN > 0 && r.fam.every((z) => z.sellBn === 0)],
    ['最近一笔 famous 买 ≤5s 前', (r) => r.famN > 0 && Math.min(...r.fam.map((z) => z.toFireSec)) <= 5], ['6~30s 前', (r) => { const m = Math.min(...r.fam.map((z) => z.toFireSec)); return r.famN > 0 && m > 5 && m <= 30; }], ['>30s 前', (r) => r.famN > 0 && Math.min(...r.fam.map((z) => z.toFireSec)) > 30],
    ['famous 首买在开盘 5s 内', (r) => r.famN > 0 && Math.min(...r.fam.map((z) => z.firstBuyAge)) <= 5], ['5~20s', (r) => { const m = Math.min(...r.fam.map((z) => z.firstBuyAge)); return r.famN > 0 && m > 5 && m <= 20; }], ['>20s', (r) => r.famN > 0 && Math.min(...r.fam.map((z) => z.firstBuyAge)) > 20]]) {
    console.log(line(label, rounds.filter(pred)));
}

console.log('\n== 课题一 B：逐 famous 钱包（做市买点 fire 之前已在本票买入的钱包） ==');
console.log('「回合」= 该钱包在场（fire 前已买）的做市买点；「它自己的结局」= 池内可见成交的期末收益率（含未卖部分按末价，事后口径，只作描述）');
const byW = new Map();
for (const r of rounds) for (const z of r.fam) {
    let o = byW.get(z.w); if (!o) { o = { w: z.w, rs: [], zs: [] }; byW.set(z.w, o); }
    o.rs.push(r); o.zs.push(z);
}
// 每个钱包：回合数 / 胜率 / Σpnl / 它自己的期末收益 / 在场时已卖比例 / 全市场履历
const rows = [...byW.values()].map((o) => {
    const ownEnd = [], own5 = [], hold = [], exited = [];
    for (let i = 0; i < o.rs.length; i++) {
        const e = uniBy.get(`${o.w}|${o.rs[i].a}`);
        if (e) { ownEnd.push(e.ownEnd); own5.push(e.own5m); hold.push(e.holdSec); }
        exited.push(o.zs[i].soldFrac);
    }
    const q = o.zs.map((z) => z.q).filter((q) => q.n > 0);
    const uni = U.events.filter((e) => e.w === o.w);
    const uniAct = uni.filter((e) => U.tokens[e.a] && U.tokens[e.a].active);
    return { w: o.w, n: o.rs.length, win: o.rs.filter((r) => r.profitable).length, pnl: sum(o.rs, (r) => r.pnl), roi: L.mean(o.rs.map((r) => r.roi)),
        ownEnd: L.mean(ownEnd), ownWin: ownEnd.length ? ownEnd.filter((x) => x > 0).length / ownEnd.length * 100 : null,
        exitedAtFire: L.mean(exited), big: o.zs.filter((z) => z.big).length,
        uN: uni.length, uAct: uniAct.length, uR5: L.mean(uniAct.map((e) => e.r5m)), uHit5: uniAct.filter((e) => e.up5m != null && e.up5m >= 0.5).length / Math.max(1, uniAct.filter((e) => e.up5m != null).length), uOwn: L.mean(uniAct.map((e) => e.ownEnd)), uHold: L.median(uniAct.map((e) => e.holdSec)) };
}).sort((x, y) => y.pnl - x.pnl);
console.log('钱包         做市回合 盈利 Σ回合盈亏B 均ROI | 它自己在这些票上: 期末均 赚钱票占比 | fire时已卖 | 全市场活跃票履历: 票数 首买+5m币价 5m内≥+50% 它自己期末均 持有中位s');
for (const x of rows) {
    console.log(`${L.short(x.w)} ${String(x.n).padStart(6)} ${String(x.win).padStart(4)} ${L.sgn(x.pnl).padStart(10)} ${L.sgn(x.roi, 1).padStart(6)}% | ${L.sgn(x.ownEnd * 100, 1).padStart(9)}% ${x.ownWin == null ? '   —' : x.ownWin.toFixed(0).padStart(6) + '%'} | ${(x.exitedAtFire * 100).toFixed(0).padStart(6)}% | ${String(x.uAct).padStart(8)} ${L.sgn(x.uR5 * 100, 1).padStart(10)}% ${(x.uHit5 * 100).toFixed(0).padStart(8)}% ${L.sgn(x.uOwn * 100, 1).padStart(10)}% ${String(Math.round(x.uHold ?? -1)).padStart(6)}`);
}

console.log('\n== 课题一 C：as-of 钱包质量分（只用 fire 之前的全市场履历）→ 做市买点盈亏 ==');
console.log('质量分 = fire 前已在场的 famous 钱包，按累计买额加权的「此前活跃票首买 +5m 币价均值」（每次只统计首买时刻早于本票 fire tick 的票）');
const scored = rounds.filter((r) => r.famN > 0).map((r) => {
    let wb = 0, ws = 0, n = 0, wsAll = 0, hit = 0, wHit = 0, own = 0;
    for (const z of r.fam) {
        wb += z.buyBn;
        if (z.qA.n >= 5) { ws += z.qA.r5 * z.buyBn; n++; wsAll += z.buyBn; }
        if (z.qA.n >= 5) { hit += (z.qA.hit5 == null ? 0 : z.qA.hit5) * z.buyBn; wHit += z.buyBn; }
        if (z.q.n >= 5) own += (z.q.ownEnd || 0) * z.buyBn;
    }
    return { ...r, score: n ? ws / wsAll : null, hitScore: wHit ? hit / wHit : null, qOwn: n ? own / wb : null };
});
const q = (arr, key) => {
    const v = arr.map((r) => r[key]).filter((x) => x != null).sort((a, b) => a - b);
    if (v.length < 4) return [null, null, null];
    return [v[Math.floor(v.length * 0.33)] - 1e-12, v[Math.floor(v.length * 0.66)] - 1e-12, v[Math.floor(v.length * 0.5)] - 1e-12];
};
for (const [name, key, edges] of [
    ['质量分（+5m 币价）三分', 'score', q(scored, 'score')],
    ['命中率分（5m 内 ≥+50%）三分', 'hitScore', q(scored, 'hitScore')],
]) {
    const [e1, e2] = edges;
    const lo = scored.filter((r) => r[key] != null && r[key] <= e1), mid = scored.filter((r) => r[key] > e1 && r[key] <= e2), hi = scored.filter((r) => r[key] > e2), na = scored.filter((r) => r[key] == null);
    console.log(`-- ${name}：低 ≤${(e1 * 100).toFixed(1)}% / 中 / 高 >${(e2 * 100).toFixed(1)}%`);
    console.log(line('  低', lo)); console.log(line('  中', mid)); console.log(line('  高', hi)); console.log(line('  履历不足（<5 票）', na));
    for (const w of WINS) {
        const parts = [lo, mid, hi].map((g) => { const x = g.filter((r) => r.win === w); return `${x.length}票 ${L.sgn(sum(x, (r) => r.pnl), 3)}`; });
        console.log(`     ${w.padEnd(6)} 低 ${parts[0].padEnd(14)} 中 ${parts[1].padEnd(14)} 高 ${parts[2]}`);
    }
}
