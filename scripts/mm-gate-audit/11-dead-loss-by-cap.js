// C2：已成交回合的「买入时市值档」×「事后最大涨幅档」——看死单的亏损幅度是不是跟市值档（卖出确认窗 / 强下跌趋势门）有关
const { WINNAME, DATA, ts, f4, f1 } = require('./lib.js');
const capBucket = (c) => (c == null ? '市值缺失' : c < 6 ? '地板(<6)' : c < 8.1 ? '低(6~8.1)' : c < 13.4 ? '中(8.1~13.4)' : c < 27 ? '高(13.4~27)' : '超高(≥27)');
const CB = ['地板(<6)', '低(6~8.1)', '中(8.1~13.4)', '高(13.4~27)', '超高(≥27)', '市值缺失'];
const med = (a) => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
for (const w of ['w1', 'w2']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && r.oc && r.oc.entry && !r.oc.stale);
    console.log(`\n========== ${WINNAME[w]}：已成交 ${rows.length} 回合——买入时市值档 × 回合结局 ==========`);
    for (const t of [...new Set(rows.map((r) => r.type))]) {
        const rs = rows.filter((r) => r.type === t);
        if (rs.length < 8) continue;
        console.log(`■ ${ts(t)}｜${rs.length} 回合`);
        for (const cb of CB) {
            const g = rs.filter((r) => capBucket(r.tf.marketCap) === cb); if (!g.length) continue;
            const dead = g.filter((r) => r.oc.max600 < 20);
            const deadPct = dead.map((r) => r.pnl / 0.2 * 100);
            console.log(`     ${cb.padEnd(14)} ${String(g.length).padStart(3)} 回合｜其中死单(最大涨幅<20%) ${String(dead.length).padStart(3)} 个：单笔亏损中位 ${f1(med(deadPct)).padStart(6)}% 均值 ${f1(deadPct.reduce((a, b) => a + b, 0) / (deadPct.length || 1)).padStart(6)}% Σ ${f4(dead.reduce((a, r) => a + r.pnl, 0)).padStart(8)} B｜其余 ${String(g.length - dead.length).padStart(3)} 回合 Σ ${f4(g.filter((r) => r.oc.max600 >= 20).reduce((a, r) => a + r.pnl, 0)).padStart(8)} B`);
        }
    }
}
