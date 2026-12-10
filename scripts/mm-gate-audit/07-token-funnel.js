// B4：票级漏斗——窗口内出过 BUY 信号的票，按「信号后 10 分钟内最大涨幅」分档 × 是否买到
const { WINNAME, DATA, ts, f4, f1, outcome } = require('./lib.js');
const BK = ['<20%', '20~50%', '50~100%', '100~300%', '≥300%'];
const bk = (m) => (m < 20 ? 0 : m < 50 ? 1 : m < 100 ? 2 : m < 300 ? 3 : 4);
for (const w of ['w1', 'w2']) {
    const rows = DATA[w];
    const byTok = {};
    for (const r of rows) (byTok[r.a] = byTok[r.a] || { sym: r.sym, rows: [] }).rows.push(r);
    console.log(`\n========== ${WINNAME[w]}：${Object.keys(byTok).length} 张出过 BUY 信号的票 ==========`);
    const tab = {};
    const neverBig = [];
    for (const [a, o] of Object.entries(byTok)) {
        const oc = o.rows.filter((r) => r.oc && r.oc.entry && !r.oc.stale);
        if (!oc.length) { (tab['无事后数据'] = tab['无事后数据'] || { n: 0, bought: 0 }); tab['无事后数据'].n++; if (o.rows.some((r) => r.exec)) tab['无事后数据'].bought++; continue; }
        const best = oc.reduce((x, r) => (r.oc.max600 > x.oc.max600 ? r : x), oc[0]);
        const b = bk(best.oc.max600);
        const bought = o.rows.some((r) => r.exec);
        const t = (tab[BK[b]] = tab[BK[b]] || { n: 0, bought: 0, pnl: 0, never: [] });
        t.n++; if (bought) { t.bought++; t.pnl += o.rows.filter((r) => r.exec && Number.isFinite(r.pnl)).reduce((s, r) => s + r.pnl, 0); } else t.never.push({ a, sym: o.sym, m: best.oc.max600, best, n: o.rows.length });
    }
    console.log('信号后 10 分钟内最大涨幅 |   票数 | 买到的票 | 没买到 | 买到票的已实现回合盈亏合计');
    for (const k of [...BK, '无事后数据']) { const t = tab[k]; if (!t) continue; console.log(`${k.padEnd(22)} | ${String(t.n).padStart(6)} | ${String(t.bought).padStart(8)} | ${String(t.n - t.bought).padStart(6)} | ${t.pnl !== undefined ? f4(t.pnl) : '-'} B`); }
    // 没买到的大票：按「最好的那条信号」的结局类别归因
    for (const k of ['50~100%', '100~300%', '≥300%']) {
        const t = tab[k]; if (!t || !t.never.length) continue;
        const byOut = {};
        for (const x of t.never) { const c = outcome(x.best); const key = c === 'fp' || c === 'af' || c === 'bp' ? `${c}:${String(x.best.xr || '').replace(/^factor_gate_/, '')}` : c; (byOut[key] = byOut[key] || []).push(x); }
        console.log(`\n  ▸ 没买到的「${k}」${t.never.length} 张——按最好的那条信号的结局归因：`);
        for (const [key, xs] of Object.entries(byOut).sort((a, b) => b[1].length - a[1].length)) {
            const legs = {}; for (const x of xs) { legs[x.best.leg] = (legs[x.best.leg] || 0) + 1; }
            const types = {}; for (const x of xs) { types[ts(x.best.type)] = (types[ts(x.best.type)] || 0) + 1; }
            console.log(`      ${key.padEnd(34)} ${String(xs.length).padStart(3)} 张｜腿 ${JSON.stringify(legs)}｜类型 ${JSON.stringify(types)}`);
        }
    }
    if (tab['≥300%'] || tab['100~300%']) {
        console.log(`\n  ▸ 没买到且 10 分钟内最大涨幅 ≥100% 的票（信号条数 / 那条最好信号的腿·类型·结局·最大涨幅）：`);
        const xs = [...(tab['≥300%'] ? tab['≥300%'].never : []), ...(tab['100~300%'] ? tab['100~300%'].never : [])].sort((x, y) => y.m - x.m);
        for (const x of xs) console.log(`      ${x.a}  ${String(x.sym).padEnd(14)} 信号 ${String(x.n).padStart(4)} 条｜${x.best.leg.padEnd(10)} ${ts(x.best.type).padEnd(8)} ${outcome(x.best).padEnd(9)} ${String(x.best.xr || '').replace(/^factor_gate_/, '').padEnd(22)} 最大 ${f1(x.m)}%`);
    }
}
