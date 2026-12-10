// C16：做市币 B（整条腿一个桶）× 尾跳占比（riseLegTailJumpSharePct）× 腿龄 的三维交叉——弄清 B 到底在抓什么形状
const { WINNAME, DATA, f4, f1 } = require('./lib.js');
const T = 'market_maker_regular_pit';
const B = (r) => r.tf.riseConcentrationPct >= 98;
const TB = (r) => { const v = r.tf.riseLegTailJumpSharePct; return v == null ? '空' : v >= 90 ? '≥90' : v >= 70 ? '70~90' : v >= 50 ? '50~70' : '<50'; };
const LB = (r) => { const v = r.tf.riseLegSec; return v == null ? '空' : v < 2 ? '<2s' : v < 5 ? '2~5s' : v < 10 ? '5~10s' : '≥10s'; };
const AB = (r) => { const v = r.tf.riseLegAmplPct; return v == null ? '空' : v < 10 ? '<10%' : v < 20 ? '10~20%' : v < 40 ? '20~40%' : '≥40%'; };
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
const rows = [...DATA.w1, ...DATA.w2].filter((r) => r.type === T && r.exec && Number.isFinite(r.pnl) && r.oc && !r.oc.stale);
const st = (g) => `${String(g.length).padStart(3)} 回合 盈 ${String(g.filter((r) => r.pnl > 0).length).padStart(2)} Σ ${f4(g.reduce((s, r) => s + r.pnl, 0)).padStart(8)}｜+5min 均值 ${f1(g.length ? g.reduce((s, r) => s + r.oc.ret300, 0) / g.length : NaN).padStart(7)}%｜大涨 ${g.filter((r) => r.oc.max600 >= 100).length}`;
console.log('■ B × 尾跳占比（两窗合计）');
for (const b of [true, false]) for (const t of ['≥90', '70~90', '50~70', '<50', '空']) { const g = rows.filter((r) => B(r) === b && TB(r) === t); if (g.length) console.log(`   B=${b ? '是' : '否'} 尾跳${t.padEnd(6)} ${st(g)}`); }
console.log('■ B × 腿龄');
for (const b of [true, false]) for (const t of ['<2s', '2~5s', '5~10s', '≥10s', '空']) { const g = rows.filter((r) => B(r) === b && LB(r) === t); if (g.length) console.log(`   B=${b ? '是' : '否'} 腿龄${t.padEnd(6)} ${st(g)}`); }
console.log('■ B × 腿幅度');
for (const b of [true, false]) for (const t of ['<10%', '10~20%', '20~40%', '≥40%', '空']) { const g = rows.filter((r) => B(r) === b && AB(r) === t); if (g.length) console.log(`   B=${b ? '是' : '否'} 腿幅${t.padEnd(6)} ${st(g)}`); }
console.log('■ 尾跳占比 × 腿龄（不看 B）');
for (const t of ['≥90', '70~90', '50~70', '<50', '空']) for (const l of ['<2s', '2~5s', '5~10s', '≥10s']) { const g = rows.filter((r) => TB(r) === t && LB(r) === l); if (g.length) console.log(`   尾跳${t.padEnd(6)} 腿龄${l.padEnd(6)} ${st(g)}`); }
const medOf = (g, k) => med(g.map((r) => r.tf[k]));
console.log('\n■ 中位数对比：' + ['riseLegSec', 'riseLegAmplPct', 'riseLegTailJumpSharePct', 'chg3Pct', 'chg5Pct', 'currentVsLaunchPct', 'tokenAgeSec'].map((k) => `${k}：B ${f1(medOf(rows.filter(B), k))} / 非B ${f1(medOf(rows.filter((r) => !B(r)), k))}`).join('｜'));
