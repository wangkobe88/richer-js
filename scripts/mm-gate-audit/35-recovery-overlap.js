// C8：回补回合——「近 64 块块块有交易（blockGapLe1Pct64≥44）」与「首买=做市币」的重叠
const { WINNAME, DATA, ts, f4 } = require('./lib.js');
const REC = ['stall_recovery_reentry', 'downtrend_recovery_reentry'];
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl)).sort((a, b) => a.at.localeCompare(b.at));
    const firstType = {}; for (const r of rows) if (!firstType[r.a]) firstType[r.a] = r.type;
    const rec = rows.filter((r) => REC.includes(r.type));
    const G = (r) => r.tf.blockGapLe1Pct64 >= 44, M = (r) => firstType[r.a] === 'market_maker_regular_pit';
    const st = (rs) => `${String(rs.length).padStart(3)} 回合 盈 ${String(rs.filter((r) => r.pnl > 0).length).padStart(2)} Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0)).padStart(8)}`;
    console.log(`${WINNAME[w]}：回补 ${st(rec)}｜块块有交易∧首买做市 ${st(rec.filter((r) => G(r) && M(r)))}｜块块有交易∧首买非做市 ${st(rec.filter((r) => G(r) && !M(r)))}｜非块块有交易∧首买做市 ${st(rec.filter((r) => !G(r) && M(r)))}｜都不是 ${st(rec.filter((r) => !G(r) && !M(r)))}`);
    const ft = {}; for (const r of rec.filter((r) => G(r) && !M(r))) (ft[ts(firstType[r.a])] = ft[ts(firstType[r.a])] || []).push(r);
    console.log(`     块块有交易∧首买非做市 按首买类型：${Object.entries(ft).map(([k, rs]) => `${k} ${rs.length} 回合 Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0))}`).join('｜')}`);
    console.log(`     回补回合 blockGapLe1Pct64 取值（升序，前 40 个）：${rec.map((r) => r.tf.blockGapLe1Pct64).sort((a, b) => a - b).slice(0, 40).map((x) => x == null ? '空' : x.toFixed(0)).join(' ')}`);
}
