const { WIN, WINNAME, DATA, ts, f4, f1, pct, summarize, outcome } = require('./lib.js');
for (const w of WIN) {
    const R = DATA[w];
    const toks = new Set(R.map((r) => r.a));
    console.log(`\n========== ${WINNAME[w]}（${R.length} 条 BUY 信号 / ${toks.size} 张票）==========`);
    const by = {};
    for (const r of R) { const k = outcome(r); by[k] = (by[k] || 0) + 1; }
    console.log('结局分布：' + Object.entries(by).map(([k, n]) => `${k} ${n}（${pct(n, R.length)}）`).join('｜'));
    // 按类型 × 结局
    const types = [...new Set(R.map((r) => r.type))].sort((a, b) => R.filter((r) => r.type === b).length - R.filter((r) => r.type === a).length);
    console.log('类型'.padEnd(16), '信号', '票数', '成交', '因子门拒', '活跃度门拒', 'BP 拒', '已实现净额', '事后+5min均值', '+10min内涨≥50%的信号');
    for (const t of types) {
        const rows = R.filter((r) => r.type === t);
        const c = (k) => rows.filter((r) => outcome(r) === k).length;
        const s = summarize(rows);
        console.log(ts(t).padEnd(12), String(rows.length).padStart(4), String(s.toks).padStart(5), String(c('exec')).padStart(4), String(c('fp')).padStart(6), String(c('af')).padStart(6), String(c('bp')).padStart(5), f4(s.pnl).padStart(10), f1(s.ret300).padStart(10) + '%', `${s.big}/${s.ocN}`.padStart(8));
    }
}
