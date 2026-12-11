// 60：新基线（已加候选 C 臂的实验）的胜率 / 收益率口径总览——分类型、回合形状、盈亏构成、利润集中度
//   口径：回合 = 一条已成交买信号；每回合成本 0.2 B（回测 cards 4 × 0.05）；ROI = Σpnl ÷ (0.2 × 回合数)；胜率 = 盈利回合 ÷ 回合数
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/60-winrate-roi.js [类型id,…]
const { WINNAME, DATA, ts, shape, SHAPE_NAME } = require('./lib.js');
const COST = 0.2;
const stat = (xs) => { const n = xs.length, pnl = xs.reduce((s, r) => s + r.pnl, 0), w = xs.filter((r) => r.pnl > 0).length; return { n, w, wr: n ? w / n * 100 : NaN, roi: n ? pnl / (COST * n) * 100 : NaN, pnl }; };
const cell = (s) => `${String(s.n).padStart(3)} 回合｜胜率 ${Number.isFinite(s.wr) ? s.wr.toFixed(1).padStart(5) + '%' : '  -  '}｜收益率 ${Number.isFinite(s.roi) ? (s.roi >= 0 ? '+' : '') + s.roi.toFixed(1).padStart(5) + '%' : '   -  '}`;
// 口径函数（stat / cell / COST）给 61 等脚本复用；被 require 时不跑总览
module.exports = { stat, cell, COST };
if (require.main === module) {
const TYPES = process.argv[2] ? process.argv[2].split(',') : null;
for (const w of ['coll', 'w1', 'w2']) {
    const rows = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && (!TYPES || TYPES.includes(r.type)));
    const all = stat(rows);
    console.log(`\n========== ${WINNAME[w]}：${cell(all)} ==========`);
    const by = {}; for (const r of rows) (by[r.type] = by[r.type] || []).push(r);
    console.log('■ 分类型（回合口径）');
    for (const [t, rs] of Object.entries(by).sort((a, b) => stat(b[1]).roi - stat(a[1]).roi)) console.log(`   ${ts(t).padEnd(9)} ${cell(stat(rs))}`);
    console.log('■ 盈亏构成：盈利回合合计 / 亏损回合合计 / 盈亏比（按类型）');
    for (const [t, rs] of Object.entries(by).sort((a, b) => stat(b[1]).pnl - stat(a[1]).pnl)) {
        const win = rs.filter((r) => r.pnl > 0), lose = rs.filter((r) => r.pnl <= 0);
        const gw = win.reduce((s, r) => s + r.pnl, 0), gl = lose.reduce((s, r) => s + r.pnl, 0);
        console.log(`   ${ts(t).padEnd(9)} 盈 ${String(win.length).padStart(3)} 回合 ${win.length ? ('均 +' + (gw / win.length * 100).toFixed(1) + '%') : '      -   '}｜亏 ${String(lose.length).padStart(3)} 回合 ${lose.length ? ('均 ' + (gl / lose.length * 100).toFixed(1) + '%') : '     -   '}｜盈亏比 ${gl < 0 ? (gw / -gl).toFixed(2) : '∞'}`);
    }
    const sorted = [...rows].sort((a, b) => b.pnl - a.pnl);
    const top = (k) => sorted.slice(0, k).reduce((s, r) => s + r.pnl, 0);
    const rest = stat(sorted.slice(10));
    console.log(`■ 利润集中度：回合收益率前 10 名合计占全部净额 ${all.pnl > 0 ? (top(10) / all.pnl * 100).toFixed(0) : '-'}%｜其余 ${rest.n} 回合：胜率 ${rest.wr.toFixed(1)}%｜收益率 ${rest.roi >= 0 ? '+' : ''}${rest.roi.toFixed(1)}%｜中位回合收益率 ${(() => { const p = rows.map((r) => r.pnl / COST * 100).sort((a, b) => a - b); return p[p.length >> 1].toFixed(1); })()}%`);
}
}
