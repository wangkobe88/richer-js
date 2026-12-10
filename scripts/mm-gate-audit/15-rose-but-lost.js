// C7：买入后 10 分钟内涨过 ≥100%（或 ≥50%）但回合是亏的——「先砸后拉 / 卖早了」的规模（卖出侧线索）
const { WINNAME, DATA, ts, f4, f1 } = require('./lib.js');
const med = (a) => { const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && r.oc && r.oc.entry && !r.oc.stale);
    console.log(`\n========== ${WINNAME[w]}：已成交 ${rows.length} 回合 Σ ${f4(rows.reduce((s, r) => s + r.pnl, 0))} B ==========`);
    for (const lim of [50, 100, 300]) {
        const up = rows.filter((r) => r.oc.max600 >= lim);
        const lost = up.filter((r) => r.pnl < 0);
        const small = up.filter((r) => r.pnl >= 0 && r.pnl < 0.2 * lim / 100 * 0.25); // 涨过 lim% 但只拿到不到四分之一
        console.log(`□ 买入后 10 分钟内最大涨幅 ≥${lim}%：${String(up.length).padStart(3)} 回合｜已实现 Σ ${f4(up.reduce((s, r) => s + r.pnl, 0)).padStart(8)} B（均 ${f4(up.reduce((s, r) => s + r.pnl, 0) / (up.length || 1)).padStart(8)}）｜其中亏的 ${String(lost.length).padStart(3)} 回合 Σ ${f4(lost.reduce((s, r) => s + r.pnl, 0)).padStart(8)} B｜亏的这些回合：30s 收益中位 ${f1(med(lost.map((r) => r.oc.ret30)))}%、60s 中位 ${f1(med(lost.map((r) => r.oc.ret60)))}%、10 分钟内最低中位 ${f1(med(lost.map((r) => r.oc.min600)))}%`);
    }
    const byT = {};
    for (const r of rows.filter((r) => r.oc.max600 >= 100 && r.pnl < 0)) (byT[r.type] = byT[r.type] || []).push(r);
    console.log('   「涨过 ≥100% 却亏」按类型：' + Object.entries(byT).sort((a, b) => b[1].length - a[1].length).map(([t, rs]) => `${ts(t)} ${rs.length} 回合 Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0))}`).join('｜'));
    const byT2 = {};
    for (const r of rows.filter((r) => r.oc.max600 >= 100)) (byT2[r.type] = byT2[r.type] || []).push(r);
    console.log('   「涨过 ≥100%」全部按类型：' + Object.entries(byT2).sort((a, b) => b[1].length - a[1].length).map(([t, rs]) => `${ts(t)} ${rs.length} 回合 Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0))}`).join('｜'));
}
