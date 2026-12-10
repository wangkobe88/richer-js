// A5：活跃度门 / BP 门拒掉的信号——按类型看事后走势；并列出被做市四臂拒掉的每一条（窗口二 买前卖压偏重 拦掉了大涨票）
const { WINNAME, DATA, ts, f4, f1, summarize, outcome } = require('./lib.js');
for (const w of ['w1', 'w2', 'coll']) {
    for (const kind of ['af', 'bp']) {
        const rows = DATA[w].filter((r) => outcome(r) === kind);
        if (!rows.length) continue;
        const byType = {}; for (const r of rows) (byType[r.type] = byType[r.type] || []).push(r);
        console.log(`\n== ${WINNAME[w]}｜${kind === 'af' ? '活跃度门' : 'BP 门'}拒 ${rows.length} 条 ==`);
        for (const [t, rs] of Object.entries(byType).sort((a, b) => b[1].length - a[1].length)) { const s = summarize(rs); console.log(`   ${ts(t).padEnd(10)} ${String(rs.length).padStart(3)} 条 /${String(s.toks).padStart(4)} 票｜+5min 均值 ${f1(s.ret300).padStart(7)}%｜为正 ${s.win300}/${s.ocN}｜10 分钟内涨 ≥50% 的 ${s.big} 条｜假设盈亏 ${f4(s.hyp300)} B｜拒因 ${JSON.stringify([...new Set(rs.map((r) => r.xr))])}`); }
    }
}
console.log('\n== 普通做市币：被四条做市臂拒掉的每一条 ==');
for (const w of ['w1', 'w2', 'coll']) {
    for (const r of DATA[w].filter((x) => x.type === 'market_maker_regular_pit' && outcome(x) === 'fp').sort((a, b) => (b.oc ? b.oc.max600 : -1) - (a.oc ? a.oc.max600 : -1))) {
        console.log(`${WINNAME[w].padEnd(6)} ${r.a} ${String(r.sym).padEnd(12)} ${String(r.xr).replace(/^factor_gate_/, '').padEnd(22)} +5min ${r.oc ? f1(r.oc.ret300).padStart(8) : '   无tick'}%｜10 分钟最大 ${r.oc ? f1(r.oc.max600).padStart(8) : '-'}%｜净买比长窗 ${r.tf.tradesNetBuyRatioLongWin}｜较发行价 ${r.tf.currentVsLaunchPct}%｜市值 ${r.tf.marketCap != null ? r.tf.marketCap.toFixed(1) : null}`);
    }
}
