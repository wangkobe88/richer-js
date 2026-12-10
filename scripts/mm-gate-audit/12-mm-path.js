// C3：普通做市币已成交回合的路径——赢家（10 分钟内最大涨幅≥100%）在冲起来之前有没有先深跌？（看 30/60/120 秒收益与 10 分钟内最低）
const { WINNAME, DATA, f4, f1 } = require('./lib.js');
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); if (!b.length) return NaN; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const q = (a, p) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(p * b.length))] : NaN; };
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.type === 'market_maker_regular_pit' && r.exec && Number.isFinite(r.pnl) && r.oc && r.oc.entry && !r.oc.stale);
    console.log(`\n========== ${WINNAME[w]}：普通做市币已成交 ${rows.length} 回合 ==========`);
    for (const [nm, pred] of [['死单（最大<20%）', (r) => r.oc.max600 < 20], ['小涨（20~100%）', (r) => r.oc.max600 >= 20 && r.oc.max600 < 100], ['大涨（≥100%）', (r) => r.oc.max600 >= 100]]) {
        const g = rows.filter(pred); if (!g.length) continue;
        console.log(`■ ${nm} ${g.length} 回合｜已实现 Σ ${f4(g.reduce((s, r) => s + r.pnl, 0))} B`);
        console.log(`     30s 收益 中位 ${f1(med(g.map((r) => r.oc.ret30)))}%（p25 ${f1(q(g.map((r) => r.oc.ret30), 0.25))} / p75 ${f1(q(g.map((r) => r.oc.ret30), 0.75))}）｜60s 中位 ${f1(med(g.map((r) => r.oc.ret60)))}%｜120s 中位 ${f1(med(g.map((r) => r.oc.ret120)))}%｜300s 中位 ${f1(med(g.map((r) => r.oc.ret300)))}%`);
        console.log(`     10 分钟内最低：中位 ${f1(med(g.map((r) => r.oc.min600)))}%｜最低 ≤-15% 的 ${g.filter((r) => r.oc.min600 <= -15).length} 个｜≤-20% 的 ${g.filter((r) => r.oc.min600 <= -20).length} 个｜≤-25% 的 ${g.filter((r) => r.oc.min600 <= -25).length} 个｜30s 时已 ≤-10% 的 ${g.filter((r) => r.oc.ret30 <= -10).length} 个｜60s 时已 ≤-15% 的 ${g.filter((r) => r.oc.ret60 <= -15).length} 个｜30s 时已 ≥+15% 的 ${g.filter((r) => r.oc.ret30 >= 15).length} 个`);
    }
}
