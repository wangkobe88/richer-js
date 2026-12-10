// C9：持续上涨家族三个候选的重叠与并集
const { WINNAME, DATA, f4 } = require('./lib.js');
const S = ['steady_trend_climb', 'smart_money_trend_climb', 'suspected_weak_zhuang'];
const C = {
    P: [(r) => r.tf.bundledAvgTradeBnb300 >= 0.168, '近5分钟捆绑簇平均单笔买入 ≥0.168B'],
    Q: [(r) => r.tf.actTradersPerBnb <= 6.74, '每 BNB 成交额的交易者数 ≤6.74（大单主导）'],
    R: [(r) => r.tf.top1HolderSupplyPct >= 4.53, '第一持有人持仓 ≥4.53% 总量'],
};
for (const w of ['w1', 'w2', 'coll']) {
    const rows = DATA[w].filter((r) => S.includes(r.type) && r.exec && Number.isFinite(r.pnl));
    const st = (rs) => `${String(rs.length).padStart(3)} 回合 盈 ${String(rs.filter((r) => r.pnl > 0).length).padStart(2)} Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0)).padStart(8)}`;
    const hit = (r) => Object.values(C).some(([f]) => f(r));
    const big = (rs) => rs.filter((r) => r.oc && r.oc.max600 >= 100).length;
    console.log(`\n${WINNAME[w]}：持续上涨家族全体 ${st(rows)}（10 分钟最大涨幅 ≥100% 的 ${big(rows)} 个）`);
    for (const [k, [f, name]] of Object.entries(C)) { const h = rows.filter(f); console.log(`   ${k} ${name.padEnd(30)} 命中 ${st(h)}（大涨 ${big(h)}）｜不命中 ${st(rows.filter((r) => !f(r)))}（大涨 ${big(rows.filter((r) => !f(r)))}）`); }
    for (const [a, b] of [['P', 'Q'], ['P', 'R'], ['Q', 'R']]) console.log(`   ${a}∧${b} ${st(rows.filter((r) => C[a][0](r) && C[b][0](r)))}`);
    console.log(`   任一命中 ${st(rows.filter(hit))}（大涨 ${big(rows.filter(hit))}）｜都不命中 ${st(rows.filter((r) => !hit(r)))}（大涨 ${big(rows.filter((r) => !hit(r)))}）`);
    const byT = {}; for (const r of rows.filter((r) => !hit(r))) (byT[r.type] = byT[r.type] || []).push(r);
    console.log('   都不命中的按类型：' + Object.entries(byT).map(([t, rs]) => `${t} ${rs.length} 回合 Σ ${f4(rs.reduce((s, r) => s + r.pnl, 0))}`).join('｜'));
}
// 候选键的分布位置（给线值参考）
const all = [...DATA.w1, ...DATA.w2].filter((r) => S.includes(r.type) && r.exec);
for (const k of ['bundledAvgTradeBnb300', 'actTradersPerBnb', 'top1HolderSupplyPct']) { const v = all.map((r) => r.tf[k]).filter((x) => typeof x === 'number').sort((a, b) => a - b); console.log(`${k}：n=${v.length} 非数值 ${all.length - v.length}｜p10 ${v[Math.floor(v.length * 0.1)]?.toFixed(3)} p25 ${v[Math.floor(v.length * 0.25)]?.toFixed(3)} 中位 ${v[Math.floor(v.length / 2)]?.toFixed(3)} p75 ${v[Math.floor(v.length * 0.75)]?.toFixed(3)} p90 ${v[Math.floor(v.length * 0.9)]?.toFixed(3)}`); }
