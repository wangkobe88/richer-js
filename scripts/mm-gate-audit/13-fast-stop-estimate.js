// C4（静态估算·只定方向）：「买入后 N 秒内已跌 ≥X% 就按 −X% 离场」对各类型回合盈亏的影响
// Δ = Σ_{retN <= -X} ( -X/100*0.2 - pnl )：把触发回合的已实现盈亏换成 −X%（没考虑滑点、也没考虑被早卖后该票后续不再有回补回合）
const { WINNAME, DATA, ts, f4, f1 } = require('./lib.js');
const RULES = [[30, 10], [30, 15], [60, 15], [60, 20], [120, 20]];
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && r.oc && r.oc.entry && !r.oc.stale);
    console.log(`\n========== ${WINNAME[w]}（${rows.length} 回合 Σ ${f4(rows.reduce((s, r) => s + r.pnl, 0))}）==========`);
    const types = [...new Set(rows.map((r) => r.type))];
    console.log(`${'类型'.padEnd(12)}${'回合'.padStart(4)}｜` + RULES.map(([n, x]) => `${n}s·−${x}%`.padStart(22)).join('｜'));
    for (const t of types) {
        const g = rows.filter((r) => r.type === t);
        console.log(`${ts(t).padEnd(12)}${String(g.length).padStart(4)}｜` + RULES.map(([n, x]) => { const h = g.filter((r) => r.oc[`ret${n}`] <= -x); const d = h.reduce((s, r) => s + (-x / 100 * 0.2 - r.pnl), 0); return `${String(h.length).padStart(2)} 回合 Δ ${f4(d).padStart(8)}`.padStart(22); }).join('｜'));
    }
    console.log(`${'全部类型'.padEnd(12)}${String(rows.length).padStart(4)}｜` + RULES.map(([n, x]) => { const h = rows.filter((r) => r.oc[`ret${n}`] <= -x); const d = h.reduce((s, r) => s + (-x / 100 * 0.2 - r.pnl), 0); return `${String(h.length).padStart(2)} 回合 Δ ${f4(d).padStart(8)}`.padStart(22); }).join('｜'));
}
