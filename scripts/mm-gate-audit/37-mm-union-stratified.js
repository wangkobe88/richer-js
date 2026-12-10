// 做市 C∨B 并集的分层检查（票龄 / 市值 / 较发行价 / 成交块数）——是不是只是某个现成维度的代理
const { WINNAME, DATA, f4, f1 } = require('./lib.js');
const T = 'market_maker_regular_pit';
const C = (r) => r.tf.bundle2WalletBnbSharePct >= 92, B = (r) => r.tf.riseConcentrationPct >= 98, U = (r) => C(r) || B(r);
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
const st = (g) => `${String(g.length).padStart(3)} 回合 ${String(g.filter((r) => r.pnl > 0).length).padStart(2)} 盈 Σ ${f4(g.reduce((s, r) => s + r.pnl, 0)).padStart(8)}`;
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.type === T && r.exec && Number.isFinite(r.pnl));
    console.log(`\n== ${WINNAME[w]}（做市 ${st(rows)}）==`);
    console.log(`   C∨B 命中 ${st(rows.filter(U))}｜不命中 ${st(rows.filter((r) => !U(r)))}｜C 单独（不在 B 里）${st(rows.filter((r) => C(r) && !B(r)))}｜B 单独（不在 C 里）${st(rows.filter((r) => B(r) && !C(r)))}｜同时在 ${st(rows.filter((r) => B(r) && C(r)))}`);
    for (const [nm, key, edges] of [['票龄(秒)', 'tokenAgeSec', [10, 15]], ['市值(BNB)', 'marketCap', [13.4, 20]], ['较发行价%', 'currentVsLaunchPct', [120, 200]], ['成交块数', 'tradedBlkCount', [15, 25]]]) {
        const out = [];
        for (let i = 0; i <= edges.length; i++) {
            const lo = i === 0 ? -Infinity : edges[i - 1], hi = i === edges.length ? Infinity : edges[i];
            const layer = rows.filter((r) => r.tf[key] >= lo && r.tf[key] < hi);
            out.push(`${layer.length}（命中 ${layer.filter(U).length} 回合 ${f4(layer.filter(U).reduce((s, r) => s + r.pnl, 0))} / 其余 ${layer.filter((r) => !U(r)).length} 回合 ${f4(layer.filter((r) => !U(r)).reduce((s, r) => s + r.pnl, 0))}）`);
        }
        console.log(`   按${nm}分层 ${edges.join('/')}：${out.join('｜')}`);
    }
    const h = rows.filter(U), rest = rows.filter((r) => !U(r));
    console.log(`   中位数：票龄 命中 ${f1(med(h.map((r) => r.tf.tokenAgeSec)))}s / 其余 ${f1(med(rest.map((r) => r.tf.tokenAgeSec)))}s｜市值 ${f1(med(h.map((r) => r.tf.marketCap)))} / ${f1(med(rest.map((r) => r.tf.marketCap)))}｜较发行价 ${f1(med(h.map((r) => r.tf.currentVsLaunchPct)))}% / ${f1(med(rest.map((r) => r.tf.currentVsLaunchPct)))}%`);
}
