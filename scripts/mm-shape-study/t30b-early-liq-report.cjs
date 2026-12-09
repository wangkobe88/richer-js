#!/usr/bin/env node
// t30b：「前期流动性充裕」臂——网格重放结果分析（本地零 DB；读 t30-early-liq.json）。
// 口径声明：这里的「盈亏」是极简离场模拟（硬止损 −30% 即走、否则持有到买后 5 分钟末），
//   只用来给线值定方向；真实盈亏以引擎 A/B 为准。另给「买后 5 分钟最高涨幅」作为上界视角。
// 用法：node scripts/mm-shape-study/t30b-early-liq-report.cjs
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');

const OUT = path.join(L.DATA_DIR, 'out');
const { grid, rows } = JSON.parse(fs.readFileSync(path.join(OUT, 't30-early-liq.json')));
const WINS = [
  ['w1', Date.parse('2026-12-05T03:19:14Z'), Date.parse('2026-12-06T15:19:14Z')],
  ['w2', Date.parse('2026-12-06T15:19:14Z'), Date.parse('2026-12-08T03:19:14Z')],
];
const f2 = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
const f1 = (x) => (x >= 0 ? '+' : '') + x.toFixed(1);
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : NaN; };

const stat = (hits) => {
  const n = hits.length;
  const net = hits.reduce((s, h) => s + h.net, 0);
  const wins = hits.filter((h) => h.net > 0).length;
  const gold = hits.filter((h) => h.isGold).length;
  const goldNet = hits.filter((h) => h.isGold).reduce((s, h) => s + h.net, 0);
  const hiMed = med(hits.map((h) => h.hi));
  const cvMed = med(hits.map((h) => h.cv));
  const ageMed = med(hits.map((h) => h.age));
  const shareMed = med(hits.map((h) => h.share));
  return { n, net, roi: n ? net / (n * 0.2) * 100 : NaN, winRate: n ? wins / n * 100 : NaN, gold, goldNet, hiMed, cvMed, ageMed, shareMed };
};

const line = (label, s) => console.log(
  `${label.padEnd(26)} ${String(s.n).padStart(4)} 票 ${s.winRate.toFixed(0).padStart(3)}%胜 净${f2(s.net).padStart(7)}B ROI${f1(s.roi).padStart(6)}% 金狗${String(s.gold).padStart(3)}(${f2(s.goldNet)}B) 买点龄${f1(s.ageMed).padStart(5)}s 价+${f1(s.cvMed).padStart(5)}% 大户占${f1(s.shareMed).padStart(4)}% 5m高${f1(s.hiMed).padStart(6)}%`);

console.log(`全市场两窗内出生、有足够 tick 的票：${rows.length} 只（${WINS.map(([w]) => w).join('+')}）；参数组合 ${grid.length} 组`);
const goldUniverse = rows.filter((r) => r.mx >= 500).length;
console.log(`其中全史最高涨幅 ≥ +500% 的「金狗」：${goldUniverse} 只\n`);

// ── 一、每个子句单独的贡献（固定其余为最松）：看哪个子句真正带来选择性 ──
console.log('━━ 一、单子句贡献（其余取最松：T=5, V=1, 无回撤要求）━━');
console.log('   以 L=40（用户初值）、S=40、D=关 为基准，逐个子句放松/收紧：');
const idx = (c) => grid.findIndex((g) => g.L === c.L && g.S === c.S && (g.D ?? null) === (c.D ?? null) && g.T === (c.T ?? 5) && g.V === (c.V ?? 1));
const hitsOf = (i) => rows.filter((r) => r.firstHit[i]).map((r) => ({ ...r.firstHit[i], addr: r.addr, isGold: r.mx >= 500, mx: r.mx }));
console.log('   涨幅下限 L（S=40，D=关）:');
for (const Lx of [40, 60, 80, 100]) { const i = idx({ L: Lx, S: 40, D: null }); line(`     L >= ${Lx}%`, stat(hitsOf(i))); }
console.log('   大户∪捆绑占比 S（L=40，D=关）:');
for (const S of [30, 40, 50, 60]) { const i = idx({ L: 40, S, D: null }); line(`     S >= ${S}%`, stat(hitsOf(i))); }
console.log('   「不大降」距峰回撤 D（L=40，S=40）:');
for (const D of [null, 30, 15]) { const i = idx({ L: 40, S: 40, D }); line(`     D ${D == null ? '关' : '<= ' + D + '%'}`, stat(hitsOf(i))); }

// ── 二、全网格排序：按净额前 12 与按 ROI（n>=30）前 12 ──
console.log('\n━━ 二、全网格（48 组）：按净额前 12 ━━');
const all = grid.map((c, i) => ({ c, i, ...stat(hitsOf(i)) }));
for (const s of [...all].sort((a, b) => b.net - a.net).slice(0, 12)) line(`L${s.c.L} S${s.c.S} D${s.c.D == null ? '关' : s.c.D}`, s);
console.log('   按 ROI（票数 ≥ 30）前 12：');
for (const s of [...all].filter((s) => s.n >= 30).sort((a, b) => b.roi - a.roi).slice(0, 12)) line(`L${s.c.L} S${s.c.S} D${s.c.D == null ? '关' : s.c.D}`, s);

// ── 三、两窗同向检验：净额前 8 的组合逐窗拆 ──
console.log('\n━━ 三、两窗同向检验（净额前 8）━━');
for (const s of [...all].sort((a, b) => b.net - a.net).slice(0, 8)) {
  const per = WINS.map(([w, a, b]) => {
    const h = rows.filter((r) => r.bornMs >= a && r.bornMs < b && r.firstHit[s.i]).map((r) => ({ ...r.firstHit[s.i], isGold: r.mx >= 500 }));
    const st = stat(h);
    return `${w}:${String(st.n).padStart(3)}票 净${f2(st.net).padStart(7)}B ROI${f1(st.roi).padStart(6)}%`;
  });
  console.log(`  L${String(s.c.L).padStart(3)} S${s.c.S} D${String(s.c.D ?? '关').padEnd(3)} | ${per.join(' ｜ ')} | 同向=${((stat(hitsOf(s.i)).net) && (rows.filter((r) => r.bornMs < WINS[0][2] && r.firstHit[s.i]).reduce((x, r) => x + r.firstHit[s.i].net, 0) > 0) && (rows.filter((r) => r.bornMs >= WINS[1][1] && r.firstHit[s.i]).reduce((x, r) => x + r.firstHit[s.i].net, 0) > 0)) ? '两窗皆正' : '否'}`);
}

// ── 四、基准组合（用户初值 L=40 S=40 D=关）的买点价分布：这臂到底买在什么价位 ──
{
  const i = idx({ L: 40, S: 40, D: null });
  const h = hitsOf(i);
  console.log('\n━━ 四、基准组合（L>=40, S>=40, 不大降=关）：按买点价分桶 ━━');
  const buckets = [[40, 60], [60, 80], [80, 100], [100, 150], [150, 250], [250, 1e9]];
  for (const [lo, hi] of buckets) line(`     买点价 +${lo}%~+${hi >= 1e9 ? '∞' : hi + '%'}`, stat(h.filter((x) => x.cv >= lo && x.cv < hi)));
  console.log('   按大户占比分桶：');
  for (const [lo, hi] of [[40, 60], [60, 80], [80, 95], [95, 101]]) line(`     大户占 ${lo}%~${hi}%`, stat(h.filter((x) => x.share >= lo && x.share < hi)));
}
