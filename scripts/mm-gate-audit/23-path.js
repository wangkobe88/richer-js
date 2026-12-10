// 任意类型 × 条件的买入后路径（中位数）。用法：node 23-path.js <类型id,…> <条件名=表达式> …
const { WINNAME, DATA, f4, f1 } = require('./lib.js');
const [types, ...conds] = [process.argv[2].split(','), ...process.argv.slice(3)];
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => types.includes(r.type) && r.exec && r.oc && !r.oc.stale);
    if (!rows.length) continue;
    console.log(`\n== ${WINNAME[w]}（${rows.length} 回合）==`);
    for (const c of conds) {
        const i = c.indexOf('='); const nm = c.slice(0, i), expr = c.slice(i + 1);
        const f = new Function('r', `return (${expr});`);
        for (const [label, g] of [[`${nm} 命中`, rows.filter(f)], [`${nm} 不命中`, rows.filter((r) => !f(r))]]) {
            if (!g.length) { console.log(`${label.padEnd(16)} 0 回合`); continue; }
            console.log(`${label.padEnd(16)} ${String(g.length).padStart(3)} 回合｜中位：30s ${f1(med(g.map((r) => r.oc.ret30))).padStart(7)}% 60s ${f1(med(g.map((r) => r.oc.ret60))).padStart(7)}% 300s ${f1(med(g.map((r) => r.oc.ret300))).padStart(7)}%｜10 分钟最高 ${f1(med(g.map((r) => r.oc.max600))).padStart(7)}% 最低 ${f1(med(g.map((r) => r.oc.min600))).padStart(7)}%｜均值 +5min ${f1(g.reduce((s, r) => s + r.oc.ret300, 0) / g.length).padStart(7)}%｜最高 ≥+50% 的 ${g.filter((r) => r.oc.max600 >= 50).length} 个｜已实现 Σ ${f4(g.reduce((s, r) => s + r.pnl, 0))}`);
        }
    }
}
