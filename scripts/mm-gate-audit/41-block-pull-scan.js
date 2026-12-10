// BP2：区块口径扫描——某类型的已成交回合里，哪个区块口径的哪一侧区间在两窗都是亏的；并给每个口径算「死单 vs 大涨」的区分度 AUC
const { WINNAME, DATA, f4, f1, shape, blockPull } = require('./blib.js');
const TYPES = (process.argv[2] || 'market_maker_regular_pit').split(',');
const MINN = Number(process.argv[3] || 6), MINLOSS = Number(process.argv[4] || 0.15);
const P = {};
for (const w of ['w1', 'w2', 'coll']) P[w] = DATA[w].filter((r) => TYPES.includes(r.type)).map((r) => ({ r, m: blockPull(r) })).filter((x) => x.m);
const auc = (rows, k) => { const d = rows.filter((x) => shape(x.r) === 'dead' && Number.isFinite(x.m[k])).map((x) => x.m[k]); const b = rows.filter((x) => shape(x.r) === 'big' && Number.isFinite(x.m[k])).map((x) => x.m[k]); if (d.length < 5 || b.length < 5) return NaN; let s = 0; for (const x of d) for (const y of b) s += x > y ? 1 : x === y ? 0.5 : 0; return s / (d.length * b.length); };
const keys = Object.keys(P.w1[0].m);
console.log(`类型 ${TYPES.join('+')}｜两窗回合 ${P.w1.length} / ${P.w2.length}｜AUC=随机取一个死单、一个大涨，死单口径值更大的概率（0.5=没区分度；>0.5 死单偏大）`);
console.log(`${'口径'.padEnd(16)}${'AUC w1'.padStart(8)}${'AUC w2'.padStart(8)}${'AUC 两窗'.padStart(9)}`);
const both = [...P.w1, ...P.w2];
for (const k of keys) { const a1 = auc(P.w1, k), a2 = auc(P.w2, k), ab = auc(both, k); if (Number.isFinite(ab)) console.log(`${k.padEnd(16)}${(Number.isFinite(a1) ? a1.toFixed(2) : '-').padStart(8)}${(Number.isFinite(a2) ? a2.toFixed(2) : '-').padStart(8)}${ab.toFixed(2).padStart(9)}${Math.abs(ab - 0.5) >= 0.15 ? '  ◀' : ''}`); }
// 阈值扫描
const out = [];
for (const k of keys) {
    const vals = both.map((x) => x.m[k]).filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
    if (vals.length < 0.7 * both.length || new Set(vals).size < 6) continue;
    const ths = new Set(); for (let p = 0.05; p <= 0.951; p += 0.05) ths.add(vals[Math.min(vals.length - 1, Math.floor(p * vals.length))]);
    for (const side of ['low', 'high']) for (const t of ths) {
        const stat = (rows) => { const h = rows.filter((x) => typeof x.m[k] === 'number' && Number.isFinite(x.m[k]) && (side === 'low' ? x.m[k] <= t : x.m[k] >= t)); return { n: h.length, s: h.reduce((a, x) => a + x.r.pnl, 0), w: h.filter((x) => x.r.pnl > 0).length, rest: rows.filter((x) => !h.includes(x)).reduce((a, x) => a + x.r.pnl, 0) }; };
        const a = stat(P.w1), b = stat(P.w2), c = stat(P.coll);
        if (a.n >= MINN && b.n >= MINN && a.s < 0 && b.s < 0 && a.s + b.s <= -MINLOSS) out.push({ k, side, t, a, b, c, tot: a.s + b.s });
    }
}
out.sort((x, y) => x.tot - y.tot);
console.log(`\n两窗同向亏损的区间 ${out.length} 条（每窗 ≥${MINN} 回合、合计 ≤ −${MINLOSS} B），按合计升序：`);
const seen = new Set();
for (const o of out) { if (seen.has(o.k + o.side)) continue; seen.add(o.k + o.side); console.log(`${o.k.padEnd(15)} ${o.side === 'low' ? '≤' : '≥'} ${String(o.t).slice(0, 9).padStart(10)}｜w1 ${String(o.a.n).padStart(3)} 回合 盈 ${o.a.w} Σ ${f4(o.a.s).padStart(8)}（其余 Σ ${f4(o.a.rest).padStart(8)}）｜w2 ${String(o.b.n).padStart(3)} 回合 盈 ${o.b.w} Σ ${f4(o.b.s).padStart(8)}（其余 Σ ${f4(o.b.rest).padStart(8)}）｜金狗 ${String(o.c.n).padStart(2)} 回合 Σ ${f4(o.c.s).padStart(8)}`); }
