// A2：因子门拒掉的信号——按 类型 × 主拒因 看事后走势（拦对了还是拦错了）
const { WIN, WINNAME, DATA, ts, f4, f1, pct, summarize, outcome } = require('./lib.js');
for (const w of WIN) {
    const R = DATA[w].filter((r) => outcome(r) === 'fp');
    console.log(`\n========== ${WINNAME[w]}：被因子门拒的 BUY 信号 ${R.length} 条 ==========`);
    const byType = {};
    for (const r of R) { (byType[r.type] = byType[r.type] || []).push(r); }
    for (const [t, rows] of Object.entries(byType).sort((a, b) => b[1].length - a[1].length)) {
        const s = summarize(rows);
        console.log(`\n■ ${ts(t)}｜拒 ${rows.length} 条 / ${s.toks} 票｜事后 +5min 均值 ${f1(s.ret300)}%｜+5min 为正 ${s.win300}/${s.ocN}｜10 分钟内涨 ≥50% 的 ${s.big} 条｜+10min 最大涨幅均值 ${f1(s.max600)}%`);
        const byR = {};
        for (const r of rows) { const k = String(r.xr || '').replace(/^factor_gate_/, ''); (byR[k] = byR[k] || []).push(r); }
        for (const [k, rs] of Object.entries(byR).sort((a, b) => b[1].length - a[1].length)) {
            const q = summarize(rs);
            console.log(`     ${k.padEnd(28)} ${String(rs.length).padStart(4)} 条 /${String(q.toks).padStart(4)} 票｜+5min ${f1(q.ret300).padStart(7)}%｜为正 ${String(q.win300).padStart(3)}/${String(q.ocN).padEnd(4)}｜≥50% ${String(q.big).padStart(3)}｜最大涨幅均值 ${f1(q.max600).padStart(7)}%｜按 +5min 假设盈亏 ${f4(q.hyp300)} B`);
        }
    }
}
