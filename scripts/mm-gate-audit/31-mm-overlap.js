// 候选区间的重叠：普通做市币已成交回合，在各候选条件上的 2×2 计数与盈亏（窗口一+窗口二；金狗单列）
const { DATA, f4 } = require('./lib.js');
const T = 'market_maker_regular_pit';
const C = {
    'A 捆绑簇持仓≥35': (r) => r.tf.bundleClusterHoldCircPct >= 35,
    'B 涨幅单桶(集中度≥98)': (r) => r.tf.riseConcentrationPct >= 98,
    'C 同块双钱包占比≥92': (r) => r.tf.bundle2WalletBnbSharePct >= 92,
    'D 10秒新钱包≤12': (r) => r.tf.actNewTraders <= 12,
    'E dev_unwound': (r) => (r.hit || []).includes('dev_unwound'),
    'F launch_bundle_dom': (r) => (r.hit || []).includes('launch_bundle_dom'),
    'G chg3Pct≥18.7': (r) => r.tf.chg3Pct >= 18.7,
};
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => r.type === T && r.exec && Number.isFinite(r.pnl));
    const names = Object.keys(C);
    console.log(`\n== ${w}（${rows.length} 回合 Σ ${f4(rows.reduce((s, r) => s + r.pnl, 0))}）==`);
    console.log('条件'.padEnd(22) + names.map((n) => n.slice(0, 2).padStart(4)).join('') + '   ｜ 本条件命中：回合 盈 Σ');
    for (const a of names) {
        const line = names.map((b) => String(rows.filter((r) => C[a](r) && C[b](r)).length).padStart(4)).join('');
        const h = rows.filter((r) => C[a](r));
        console.log(a.padEnd(22) + line + `   ｜ ${String(h.length).padStart(3)} ${String(h.filter((r) => r.pnl > 0).length).padStart(3)} ${f4(h.reduce((s, r) => s + r.pnl, 0))}`);
    }
    const any = rows.filter((r) => names.some((n) => C[n](r)));
    const none = rows.filter((r) => !names.some((n) => C[n](r)));
    console.log(`任一命中：${any.length} 回合 盈 ${any.filter((r) => r.pnl > 0).length} Σ ${f4(any.reduce((s, r) => s + r.pnl, 0))}｜都不命中：${none.length} 回合 盈 ${none.filter((r) => r.pnl > 0).length} Σ ${f4(none.reduce((s, r) => s + r.pnl, 0))}`);
    for (const grp of [['A 捆绑簇持仓≥35'], ['B 涨幅单桶(集中度≥98)'], ['C 同块双钱包占比≥92'], ['D 10秒新钱包≤12'], ['A 捆绑簇持仓≥35', 'B 涨幅单桶(集中度≥98)'], ['A 捆绑簇持仓≥35', 'B 涨幅单桶(集中度≥98)', 'C 同块双钱包占比≥92']]) {
        const h = rows.filter((r) => grp.every((n) => C[n](r)));
        const rest = rows.filter((r) => !grp.some((n) => C[n](r)));
        console.log(`   ${grp.map((g) => g[0]).join('∧')}：${String(h.length).padStart(3)} 回合 Σ ${f4(h.reduce((s, r) => s + r.pnl, 0)).padStart(8)}｜都不在这些条件里：${String(rest.length).padStart(3)} 回合 Σ ${f4(rest.reduce((s, r) => s + r.pnl, 0)).padStart(8)}`);
    }
}
