// BP3：做市币已成交回合——① 截止 tick（触发评估的那笔）本身的金额档 × 结局；② 末块「有人在卖」那组逐票看最后几块；③ 与前面候选 C / B 的重叠
const { WINNAME, DATA, f4, f1, shape, SHAPE_NAME, blockPull } = require('./blib.js');
const { DATA: A } = require('./lib.js');
const auditOf = new Map(); for (const w of ['w1', 'w2', 'coll']) for (const x of A[w]) if (x.exec) auditOf.set(x.id, x);
const rows = {}; for (const w of ['w1', 'w2', 'coll']) rows[w] = DATA[w].filter((r) => r.type === 'market_maker_regular_pit').map((r) => ({ r, m: blockPull(r), a: auditOf.get(r.id) }));
console.log('■ ① 截止 tick（触发评估的那笔）是不是买单、金额档 × 结局');
for (const w of ['w1', 'w2', 'coll']) {
    const g = rows[w];
    const st = (xs) => `${String(xs.length).padStart(3)} 回合 盈 ${String(xs.filter((x) => x.r.pnl > 0).length).padStart(2)} Σ ${f4(xs.reduce((s, x) => s + x.r.pnl, 0)).padStart(8)}｜死 ${xs.filter((x) => shape(x.r) === 'dead').length} 大 ${xs.filter((x) => shape(x.r) === 'big').length}`;
    const amt = (x) => x.m.tail_lastAmt;
    console.log(`${WINNAME[w]}：非买单 ${st(g.filter((x) => !x.m.tail_lastBuy))}｜买单 <0.03 ${st(g.filter((x) => x.m.tail_lastBuy && amt(x) < 0.03))}｜0.03~0.09 ${st(g.filter((x) => x.m.tail_lastBuy && amt(x) >= 0.03 && amt(x) < 0.09))}｜0.09~0.2 ${st(g.filter((x) => x.m.tail_lastBuy && amt(x) >= 0.09 && amt(x) < 0.2))}｜≥0.2 ${st(g.filter((x) => x.m.tail_lastBuy && amt(x) >= 0.2))}`);
}
console.log('\n■ ② 末块有卖出（last_sell ≥ 0.147B）那组：逐票最后 5 块 + 截止前尾部 tick');
const show = (x, n) => { const r = x.r; const B = r.blocks; console.log(`  ${r.sym} ${r.a} 买点 ${new Date(r.at).toISOString().slice(11, 19)}｜pnl ${f4(r.pnl)}｜10 分钟最高 ${f1(r.oc.max600)}%｜C=${x.a.tf.bundle2WalletBnbSharePct >= 92 ? '是' : '否'} B=${x.a.tf.riseConcentrationPct >= 98 ? '是' : '否'}`); for (const b of B.slice(-n)) console.log(`     块 ${String(b[0] - r.cutBn).padStart(3)} 价 ${(b[2] * 1e9).toFixed(2)}→${(b[3] * 1e9).toFixed(2)}｜买 ${b[4].toFixed(3)}(${b[6]}) 卖 ${b[5].toFixed(3)}(${b[7]})`); console.log(`     尾部: ${r.tail.slice(-8).map((t) => `${t[0] >= 0 ? '+' : ''}${(t[0] / 1000).toFixed(1)}s ${t[1] ? '买' : '卖'}${t[2].toFixed(3)}@${(t[3] * 1e9).toFixed(2)}`).join('  ')}`); };
let k = 0; for (const x of rows.w1.filter((y) => y.m.last_sell >= 0.147).sort((p, q) => p.r.pnl - q.r.pnl)) { if (k++ < 6) show(x, 4); }
k = 0; for (const x of rows.w2.filter((y) => y.m.last_sell >= 0.147).sort((p, q) => p.r.pnl - q.r.pnl)) { if (k++ < 5) show(x, 4); }
