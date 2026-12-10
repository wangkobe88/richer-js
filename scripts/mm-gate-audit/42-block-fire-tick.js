// BP4：做市币（及全部类型）已成交回合——按「截止前最后一笔非尘 tick」（≈ 触发评估的那笔）的类型与金额档拆结局
const { WINNAME, DATA, f4, f1, shape } = require('./blib.js');
const TYPES = process.argv[2] ? process.argv[2].split(',') : null;
const CAT = ['卖单', '买<0.03', '买0.03~0.09', '买0.09~0.2', '买≥0.2'];
const cat = (r) => { const t = (r.tailAll || []).slice(-1)[0]; if (!t) return null; if (!t[1]) return '卖单'; const a = t[2]; return a < 0.03 ? '买<0.03' : a < 0.09 ? '买0.03~0.09' : a < 0.2 ? '买0.09~0.2' : '买≥0.2'; };
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => (!TYPES || TYPES.includes(r.type)) && cat(r));
    const st = (xs) => xs.length ? `${String(xs.length).padStart(3)} 回合｜盈 ${String(xs.filter((r) => r.pnl > 0).length).padStart(2)}｜Σ ${f4(xs.reduce((s, r) => s + r.pnl, 0)).padStart(8)}｜死单 ${String(xs.filter((r) => shape(r) === 'dead').length).padStart(2)} 大涨 ${String(xs.filter((r) => shape(r) === 'big').length).padStart(2)}｜单回合均 ${f4(xs.reduce((s, r) => s + r.pnl, 0) / xs.length)}` : '   0 回合';
    console.log(`\n== ${WINNAME[w]}（${rows.length} 回合 Σ ${f4(rows.reduce((s, r) => s + r.pnl, 0))}）==`);
    for (const c of CAT) console.log(`   ${c.padEnd(12)} ${st(rows.filter((r) => cat(r) === c))}`);
    const small = rows.filter((r) => { const c = cat(r); return c === '卖单' || c === '买<0.03' || c === '买0.03~0.09'; });
    console.log(`   ▸ 卖单或 <0.09 的买单触发：${st(small)}`);
    console.log(`   ▸ ≥0.09 的买单触发：      ${st(rows.filter((r) => !small.includes(r)))}`);
}
