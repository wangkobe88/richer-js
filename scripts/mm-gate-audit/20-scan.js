// 单因子静态扫描：某类型的已成交回合里，找一个因子的单侧区间，使这个区间在 窗口一 / 窗口二 都是亏的（两窗同向才算候选）
// 用法：node 20-scan.js <类型id[,类型id…]> [每个区间最少回合数=5] [合计亏多少才算=0.15]
const { DATA, f4, f1 } = require('./lib.js');
const types = process.argv[2].split(',');
const MINN = Number(process.argv[3] || 5), MINLOSS = Number(process.argv[4] || 0.15);
const pick = (w) => DATA[w].filter((r) => types.includes(r.type) && r.exec && Number.isFinite(r.pnl) && r.tf);
const R = { w1: pick('w1'), w2: pick('w2'), coll: pick('coll') };
const q = (a, p) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };
const zs = (sub, rest) => { if (sub.length < 2 || rest.length < 2) return 0; const m = (a) => a.reduce((s, x) => s + x, 0) / a.length; const v = (a) => a.reduce((s, x) => s + (x - m(a)) ** 2, 0) / (a.length - 1); return (m(sub) - m(rest)) / Math.sqrt(v(sub) / sub.length + v(rest) / rest.length); };
const out = [];
for (const k of Object.keys(R.w1[0].tf)) {
    const vals = [...R.w1, ...R.w2].map((r) => r.tf[k]).filter((x) => typeof x === 'number' && Number.isFinite(x));
    if (vals.length < 0.8 * (R.w1.length + R.w2.length) || new Set(vals).size < 8) continue;
    const ths = []; for (let p = 0.05; p <= 0.951; p += 0.05) { const t = q(vals, p); if (!ths.includes(t)) ths.push(t); }
    for (const side of ['low', 'high']) for (const t of ths) {
        const stat = (rows) => { const sub = rows.filter((r) => { const v = r.tf[k]; return typeof v === 'number' && Number.isFinite(v) && (side === 'low' ? v <= t : v >= t); }); const rest = rows.filter((r) => !sub.includes(r)); return { n: sub.length, s: sub.reduce((a, r) => a + r.pnl, 0), w: sub.filter((r) => r.pnl > 0).length, rs: rest.reduce((a, r) => a + r.pnl, 0), rn: rest.length, z: zs(sub.map((r) => r.pnl), rest.map((r) => r.pnl)) }; };
        const a = stat(R.w1), b = stat(R.w2), c = stat(R.coll);
        if (a.n >= MINN && b.n >= MINN && a.s < 0 && b.s < 0 && a.s + b.s <= -MINLOSS) out.push({ k, side, t, a, b, c, tot: a.s + b.s });
    }
}
out.sort((x, y) => x.tot - y.tot);
console.log(`类型 ${types.join('+')}｜窗口一 ${R.w1.length} 回合 Σ ${f4(R.w1.reduce((s, r) => s + r.pnl, 0))}｜窗口二 ${R.w2.length} 回合 Σ ${f4(R.w2.reduce((s, r) => s + r.pnl, 0))}｜金狗 ${R.coll.length} 回合 Σ ${f4(R.coll.reduce((s, r) => s + r.pnl, 0))}｜候选 ${out.length} 条（每侧 ≥${MINN} 回合、两窗都亏、合计 ≤ −${MINLOSS} B）`);
for (const o of out.slice(0, Number(process.env.TOP || 45))) {
    console.log(`${o.k.padEnd(30)} ${o.side === 'low' ? '≤' : '≥'} ${String(o.t).slice(0, 11).padStart(11)}｜w1 ${String(o.a.n).padStart(3)} 回合 盈 ${String(o.a.w).padStart(2)} Σ ${f4(o.a.s).padStart(8)} (其余 ${String(o.a.rn).padStart(3)} Σ ${f4(o.a.rs).padStart(8)}) z ${o.a.z.toFixed(1).padStart(5)}｜w2 ${String(o.b.n).padStart(3)} 回合 盈 ${String(o.b.w).padStart(2)} Σ ${f4(o.b.s).padStart(8)} (其余 ${String(o.b.rn).padStart(3)} Σ ${f4(o.b.rs).padStart(8)}) z ${o.b.z.toFixed(1).padStart(5)}｜金狗 ${String(o.c.n).padStart(2)} 回合 Σ ${f4(o.c.s).padStart(8)}`);
}
