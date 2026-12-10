// C10：做市候选 C / D 的混杂检查——是不是只是「票龄大 / 市值高」的代理；以及 C∨D 并集、按票龄分桶的基线表现
const { WINNAME, DATA, f4, f1 } = require('./lib.js');
const T = 'market_maker_regular_pit';
const C = (r) => r.tf.bundle2WalletBnbSharePct >= 92, D = (r) => r.tf.actNewTraders <= 12;
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
for (const w of ['w1', 'w2']) {
    const rows = DATA[w].filter((r) => r.type === T && r.exec && Number.isFinite(r.pnl));
    console.log(`\n== ${WINNAME[w]}（做市 ${rows.length} 回合）==`);
    for (const [nm, f] of [['C', C], ['D', D], ['C∨D', (r) => C(r) || D(r)]]) {
        const h = rows.filter(f), rest = rows.filter((r) => !f(r));
        console.log(`${nm.padEnd(4)} 命中 ${String(h.length).padStart(3)}｜票龄中位 ${f1(med(h.map((r) => r.tf.tokenAgeSec))).padStart(7)}s｜市值中位 ${f1(med(h.map((r) => r.tf.marketCap))).padStart(6)}｜较发行价中位 ${f1(med(h.map((r) => r.tf.currentVsLaunchPct))).padStart(7)}%｜ tradedBlkCount 中位 ${f1(med(h.map((r) => r.tf.tradedBlkCount))).padStart(5)}｜Σ ${f4(h.reduce((s, r) => s + r.pnl, 0)).padStart(8)}｜不命中 ${String(rest.length).padStart(3)}：票龄中位 ${f1(med(rest.map((r) => r.tf.tokenAgeSec))).padStart(7)}s 市值中位 ${f1(med(rest.map((r) => r.tf.marketCap))).padStart(6)} Σ ${f4(rest.reduce((s, r) => s + r.pnl, 0)).padStart(8)}`);
    }
    // 分层：在票龄 / 市值相近的层内，C、D 是否仍然更差
    for (const [nm, key, edges] of [['票龄(秒)', 'tokenAgeSec', [60, 120, 240]], ['市值(BNB)', 'marketCap', [13.4, 20]], ['较发行价%', 'currentVsLaunchPct', [150, 250]]]) {
        const out = [];
        for (let i = 0; i <= edges.length; i++) {
            const inLayer = (r) => { const v = r.tf[key]; const lo = i === 0 ? -Infinity : edges[i - 1], hi = i === edges.length ? Infinity : edges[i]; return v >= lo && v < hi; };
            const layer = rows.filter(inLayer); const hh = layer.filter((r) => C(r) || D(r)), rr = layer.filter((r) => !(C(r) || D(r)));
            out.push(`${nm}[${i === 0 ? '≤' : ''}${i === 0 ? edges[0] : edges[i - 1] ?? ''}${i === 0 ? '' : ','}${i === edges.length ? '∞' : edges[i]}) 层 ${layer.length}：命中 ${hh.length} 回合 ${f4(hh.reduce((s, r) => s + r.pnl, 0))} / 其余 ${rr.length} 回合 ${f4(rr.reduce((s, r) => s + r.pnl, 0))}`);
        }
        console.log('   ' + out.join('｜'));
    }
}
console.log('\n== 做市币按票龄分桶（三窗）==');
