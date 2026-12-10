// C5：回补两腿的回合——按「这张票首买的类型」拆开看（做市首买的票上做回补是不是拖累）
const { WINNAME, DATA, ts, f4, f1 } = require('./lib.js');
const REC = ['stall_recovery_reentry', 'downtrend_recovery_reentry'];
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl)).sort((a, b) => a.at.localeCompare(b.at));
    const firstType = {};
    for (const r of rows) if (!firstType[r.a]) firstType[r.a] = r.type;
    const rec = rows.filter((r) => REC.includes(r.type));
    const first = rows.filter((r) => !REC.includes(r.type));
    console.log(`\n========== ${WINNAME[w]}：回补回合 ${rec.length} 个 Σ ${f4(rec.reduce((s, r) => s + r.pnl, 0))} B｜首买回合 ${first.length} 个 Σ ${f4(first.reduce((s, r) => s + r.pnl, 0))} B ==========`);
    const by = {}; const byLeg = {};
    for (const r of rec) { const k = ts(firstType[r.a]); (by[k] = by[k] || []).push(r); const k2 = `${ts(firstType[r.a])} × ${ts(r.type)}`; (byLeg[k2] = byLeg[k2] || []).push(r); }
    for (const [k, rs] of Object.entries(by).sort((a, b) => b[1].length - a[1].length)) console.log(`   首买=${k.padEnd(10)} 回补 ${String(rs.length).padStart(3)} 回合｜盈 ${String(rs.filter((r) => r.pnl > 0).length).padStart(2)} 亏 ${String(rs.filter((r) => r.pnl <= 0).length).padStart(2)}｜Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0)).padStart(8)} B`);
    for (const [k, rs] of Object.entries(byLeg).sort((a, b) => b[1].length - a[1].length)) console.log(`   ${k.padEnd(24)} ${String(rs.length).padStart(3)} 回合｜盈 ${String(rs.filter((r) => r.pnl > 0).length).padStart(2)} 亏 ${String(rs.filter((r) => r.pnl <= 0).length).padStart(2)}｜Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0)).padStart(8)} B｜+5min 均值 ${f1(rs.reduce((s, r) => s + (r.oc ? r.oc.ret300 : 0), 0) / rs.filter((r) => r.oc).length).padStart(7)}%`);
    // 首买类型 × 该票全部回合（首买 + 回补）的票级结果
    const byTok = {}; for (const r of rows) (byTok[r.a] = byTok[r.a] || []).push(r);
    const agg = {};
    for (const [a, rs] of Object.entries(byTok)) { const k = ts(firstType[a]); const n = rs.filter((r) => REC.includes(r.type)).length; const t = (agg[k] = agg[k] || { tokens: 0, withRec: 0, firstPnl: 0, recPnl: 0 }); t.tokens++; t.firstPnl += rs.filter((r) => !REC.includes(r.type)).reduce((s, r) => s + r.pnl, 0); if (n) { t.withRec++; t.recPnl += rs.filter((r) => REC.includes(r.type)).reduce((s, r) => s + r.pnl, 0); } }
    console.log('   票级（按首买类型）：' + Object.entries(agg).sort((a, b) => b[1].tokens - a[1].tokens).map(([k, t]) => `${k} ${t.tokens} 票（其中有回补的 ${t.withRec} 票）首买回合 Σ ${f4(t.firstPnl)} 回补回合 Σ ${f4(t.recPnl)}`).join('｜'));
}
