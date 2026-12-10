// A3：已成交信号上「命中但没有拦」的臂——按 类型 × 臂 看已实现回合盈亏
const { WIN, WINNAME, DATA, ts, f4, f1, pct, outcome } = require('./lib.js');
for (const w of WIN) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl));
    const byType = {};
    for (const r of rows) (byType[r.type] = byType[r.type] || []).push(r);
    console.log(`\n========== ${WINNAME[w]}：已成交 BUY 信号 ${rows.length} 条 ==========`);
    for (const [t, rs] of Object.entries(byType).sort((a, b) => b[1].length - a[1].length)) {
        const sum = rs.reduce((s, r) => s + r.pnl, 0);
        const win = rs.filter((r) => r.pnl > 0).length;
        const noHit = rs.filter((r) => !r.hit || r.hit.length === 0);
        console.log(`\n■ ${ts(t)}｜${rs.length} 回合｜盈 ${win} 亏 ${rs.length - win}｜Σ ${f4(sum)} B｜均 ${f4(sum / rs.length)} B｜零命中的 ${noHit.length} 回合 Σ ${f4(noHit.reduce((s, r) => s + r.pnl, 0))} B`);
        const arms = new Set();
        for (const r of rs) for (const h of r.hit || []) arms.add(h);
        const out = [];
        for (const a of arms) {
            const h = rs.filter((r) => (r.hit || []).includes(a));
            const hs = h.reduce((s, r) => s + r.pnl, 0);
            const hw = h.filter((r) => r.pnl > 0).length;
            out.push({ a, n: h.length, s: hs, w: hw, rest: sum - hs, nRest: rs.length - h.length, med: med(h.map((r) => r.pnl)), min: Math.min(...h.map((r) => r.pnl)) });
        }
        out.sort((x, y) => x.s - y.s);
        for (const o of out) {
            console.log(`     ${o.a.padEnd(28)} 命中 ${String(o.n).padStart(3)} 回合｜盈 ${String(o.w).padStart(3)} 亏 ${String(o.n - o.w).padStart(3)}｜Σ ${f4(o.s).padStart(9)} B｜中位 ${f4(o.med).padStart(8)}｜最差 ${f4(o.min).padStart(8)}｜其余 ${String(o.nRest).padStart(3)} 回合 Σ ${f4(o.rest).padStart(9)} B`);
        }
    }
}
function med(a) { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; }
