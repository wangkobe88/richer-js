// C1：已成交回合——按 类型 × 该笔信号自己的事后走势（10 分钟内最大涨幅 / 最小跌幅）拆「死单 / 小涨 / 大涨」
const { WINNAME, DATA, ts, f4, f1 } = require('./lib.js');
const BK = ['最大<20%', '最大20~50%', '最大50~100%', '最大100~300%', '最大≥300%'];
const bk = (m) => (m < 20 ? 0 : m < 50 ? 1 : m < 100 ? 2 : m < 300 ? 3 : 4);
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && r.oc && r.oc.entry && !r.oc.stale);
    const byType = {};
    for (const r of rows) (byType[r.type] = byType[r.type] || []).push(r);
    console.log(`\n========== ${WINNAME[w]}：已成交 ${rows.length} 回合｜整窗：事后最大 <50% 的回合 ${rows.filter((r) => r.oc.max600 < 50).length} 个 Σ ${f4(rows.filter((r) => r.oc.max600 < 50).reduce((s, r) => s + r.pnl, 0))} B｜≥100% 的回合 ${rows.filter((r) => r.oc.max600 >= 100).length} 个 Σ ${f4(rows.filter((r) => r.oc.max600 >= 100).reduce((s, r) => s + r.pnl, 0))} B ==========`);
    for (const [t, rs] of Object.entries(byType).sort((a, b) => b[1].length - a[1].length)) {
        console.log(`■ ${ts(t)}｜${rs.length} 回合 Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0))} B`);
        for (let i = 0; i < BK.length; i++) {
            const g = rs.filter((r) => bk(r.oc.max600) === i); if (!g.length) continue;
            const win = g.filter((r) => r.pnl > 0).length;
            console.log(`     ${BK[i].padEnd(14)} ${String(g.length).padStart(3)} 回合｜盈 ${String(win).padStart(3)} 亏 ${String(g.length - win).padStart(3)}｜Σ ${f4(g.reduce((s, r) => s + r.pnl, 0)).padStart(9)} B｜均 ${f4(g.reduce((s, r) => s + r.pnl, 0) / g.length).padStart(8)} B`);
        }
    }
}
