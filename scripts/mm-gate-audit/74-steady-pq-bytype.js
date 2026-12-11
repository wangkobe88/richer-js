// 74：持续上涨家族按类型拆（T313 续二十五，2026-12-11 用户「“actTradersPerBnb <= 6.74” 感觉也是打击弱庄，跟“大单”策略类似，可以再开一批这个策略命中的票」
//   →「类型是不是要局限在 持续上涨 这一类上更合适？」）：持续上涨 / 聪明钱持续上涨 / 疑似弱庄三个类型里，大单 P 与参与密度低 Q 各自的读数、
//   Q ∧ ¬P（大单臂落地后还能多拦的增量）、密度键在各类型的分布——「一条臂该不该只落在持续上涨」的依据。
//   P = bundledAvgTradeBnb300 >= 0.168（T313 续二十一 续 已落地，三类激活）；Q = actTradersPerBnb <= 6.74（T313 续二十五 落地，★仅持续上涨一类激活）。
//   判据读 fire 因子表=买点时刻的精确值；金狗 68 与两窗同票，只在分窗口行里看、不进两窗合计。
//   用法：MM_AUDIT_DIR=<目录> node scripts/mm-gate-audit/74-steady-pq-bytype.js
// 按类型 × 窗口拆：持续上涨 / 聪明钱持续上涨 / 疑似弱庄 三个类型里，大单 P（已落地）与参与密度低 Q（设想）各自的读数
const { DATA } = require('./lib.js');
const { stat } = require('./60-winrate-roi.js');
const TN = { steady_trend_climb: '持续上涨  ', smart_money_trend_climb: '聪明钱    ', suspected_weak_zhuang: '疑似弱庄  ' };
const FAM = Object.keys(TN);
const num = (r, k) => { const v = r.tf && r.tf[k]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
const Q = (r) => num(r, 'actTradersPerBnb') !== null && r.tf.actTradersPerBnb <= 6.74;
const P = (r) => num(r, 'bundledAvgTradeBnb300') !== null && r.tf.bundledAvgTradeBnb300 >= 0.168;
const wr = (x) => Number.isFinite(x) ? x.toFixed(1) + '%' : '   - ', roi = (x) => Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) + '%' : '   - ';
const cell = (rows) => { const s = stat(rows); return `${String(s.n).padStart(2)} 回合 ${wr(s.wr).padStart(6)} ${roi(s.roi).padStart(7)} Σ${s.pnl.toFixed(4).padStart(8)}`; };
const R2 = {}; for (const w of ['coll', 'w1', 'w2']) R2[w] = DATA[w].filter((r) => r.exec && Number.isFinite(r.pnl) && FAM.includes(r.type));
for (const t of FAM) {
  console.log(`\n━━ ${TN[t]}`);
  for (const w of ['coll', 'w1', 'w2']) {
    const all = R2[w].filter((r) => r.type === t), q = all.filter(Q), p = all.filter(P), qi = q.filter((r) => !P(r));
    console.log(`  ${w.padEnd(4)} 全部      ${cell(all)}`);
    console.log(`       Q 命中    ${cell(q)}｜占本类型 ${all.length ? (q.length / all.length * 100).toFixed(0) : '-'}%`);
    if (q.length) console.log(`       Q 且未命中大单（大单臂落地后的增量）${cell(qi)}`);
    console.log(`       大单 P 命中${p.length ? ' ' + cell(p) : '  0 回合'}｜占本类型 ${all.length ? (p.length / all.length * 100).toFixed(0) : '-'}%`);
  }
}
// 两窗合计（不算金狗——它和两窗同票）
console.log('\n━━ 两窗合计（w1 + w2）');
for (const t of FAM) {
  const all = [...R2.w1, ...R2.w2].filter((r) => r.type === t), q = all.filter(Q), p = all.filter(P), qi = q.filter((r) => !P(r));
  console.log(`  ${TN[t]} 全部 ${cell(all)}｜Q 命中 ${cell(q)}｜Q∧¬P ${cell(qi)}｜P 命中 ${cell(p)}`);
}
// 密度键在三个类型里的分布（中位数 / 四分位）
const med = (a) => { const b = a.filter((x) => x !== null).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; };
console.log('\n━━ 买点前 10 秒每 1 B 成交额的独立钱包数（actTradersPerBnb）在各类型的分布：两窗合计 中位 / P25 / P75，≤6.74 占比');
for (const t of FAM) {
  const v = [...R2.w1, ...R2.w2].filter((r) => r.type === t).map((r) => num(r, 'actTradersPerBnb')).filter((x) => x !== null).sort((a, b) => a - b);
  const q = (p) => v.length ? v[Math.floor(p * (v.length - 1))] : null;
  console.log(`  ${TN[t]} n=${String(v.length).padStart(3)}｜中位 ${med(v)}｜P25 ${q(0.25)}｜P75 ${q(0.75)}｜≤6.74 占 ${(v.filter((x) => x <= 6.74).length / v.length * 100).toFixed(0)}%`);
}
