// C14：做市候选 C / D 命中与不命中的买入后路径（30/60/300 秒收益、10 分钟最高最低的中位数）——确认不是止损时机造成的假象
const { WINNAME, DATA, f4, f1 } = require('./lib.js');
const T = 'market_maker_regular_pit';
const C = (r) => r.tf.bundle2WalletBnbSharePct >= 92, D = (r) => r.tf.actNewTraders <= 12;
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
for (const w of ['w1', 'w2']) {
    const rows = DATA[w].filter((r) => r.type === T && r.exec && r.oc && !r.oc.stale);
    console.log(`\n== ${WINNAME[w]} ==`);
    for (const [nm, f] of [['C 命中', C], ['D 命中', D], ['C 或 D', (r) => C(r) || D(r)], ['都不命中', (r) => !C(r) && !D(r)]]) {
        const g = rows.filter(f);
        console.log(`${nm.padEnd(8)} ${String(g.length).padStart(3)} 回合｜中位：30s ${f1(med(g.map((r) => r.oc.ret30))).padStart(7)}% 60s ${f1(med(g.map((r) => r.oc.ret60))).padStart(7)}% 300s ${f1(med(g.map((r) => r.oc.ret300))).padStart(7)}%｜10 分钟最高 ${f1(med(g.map((r) => r.oc.max600))).padStart(7)}% 最低 ${f1(med(g.map((r) => r.oc.min600))).padStart(7)}%｜均值：+5min ${f1(g.reduce((s, r) => s + r.oc.ret300, 0) / g.length).padStart(7)}%｜最高 ≥+50% 的 ${g.filter((r) => r.oc.max600 >= 50).length} 个｜已实现 Σ ${f4(g.reduce((s, r) => s + r.pnl, 0))}`);
    }
}
