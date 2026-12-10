// BP6：做市币已成交回合——「区块角度急拉」与「卖单触发」两条线的阈值细看、买入后路径、重叠（含与前面候选 C / B）
const { WINNAME, DATA, f4, f1, med, shape, blockPull } = require('./blib.js');
const { DATA: A } = require('./lib.js');
const auditOf = new Map(); for (const w of ['w1', 'w2', 'coll']) for (const x of A[w]) if (x.exec) auditOf.set(x.id, x);
const R = {}; for (const w of ['w1', 'w2', 'coll']) R[w] = DATA[w].filter((r) => r.type === 'market_maker_regular_pit').map((r) => ({ r, m: blockPull(r), a: auditOf.get(r.id) }));
const st = (xs) => xs.length ? `${String(xs.length).padStart(3)} 回合 盈 ${String(xs.filter((x) => x.r.pnl > 0).length).padStart(2)} Σ ${f4(xs.reduce((s, x) => s + x.r.pnl, 0)).padStart(8)}` : '   0 回合                ';
const both = [...R.w1, ...R.w2];
console.log('■ A 近 3 个有成交的块里出现「单块急拉 ≥ X%」');
for (const X of [10, 12, 15, 17.7, 20, 25, 30]) { const f = (x) => x.m.all_max3 >= X; const a = R.w1.filter(f), b = R.w2.filter(f), c = R.coll.filter(f); console.log(`   X=${String(X).padEnd(5)} w1 ${st(a)}｜其余 ${st(R.w1.filter((x) => !f(x)))}｜w2 ${st(b)}｜其余 ${st(R.w2.filter((x) => !f(x)))}｜金狗 ${st(c)}｜两窗 Δ ${f4(-(a.reduce((s, x) => s + x.r.pnl, 0) + b.reduce((s, x) => s + x.r.pnl, 0)))} 金狗 Δ ${f4(-c.reduce((s, x) => s + x.r.pnl, 0))}`); }
console.log('■ B 近 N 个有成交的块累计涨幅 ≥ X%');
for (const [N, list] of [[2, [15, 18, 20, 25, 30]], [3, [20, 25, 30, 35, 40]], [4, [25, 30, 35, 40]]]) for (const X of list) { const f = (x) => x.m[`all_rise${N}`] >= X; const a = R.w1.filter(f), b = R.w2.filter(f), c = R.coll.filter(f); console.log(`   N=${N} X=${String(X).padEnd(3)} w1 ${st(a)}｜w2 ${st(b)}｜金狗 ${st(c)}｜两窗 Δ ${f4(-(a.reduce((s, x) => s + x.r.pnl, 0) + b.reduce((s, x) => s + x.r.pnl, 0)))} 金狗 Δ ${f4(-c.reduce((s, x) => s + x.r.pnl, 0))}`); }
const sellFired = (x) => { const t = (x.r.tailAll || []).slice(-1)[0]; return t && t[1] === 0; };
console.log('■ C 信号时刻最后一笔非尘 tick 是卖单（≈ 评估被卖出 tick 触发）');
for (const w of ['w1', 'w2', 'coll']) { const h = R[w].filter(sellFired); console.log(`   ${WINNAME[w]} ${st(h)}｜其余 ${st(R[w].filter((x) => !sellFired(x)))}`); }
console.log('■ 路径确认（30 秒 / 5 分钟收益中位数；10 分钟内最高 ≥+50% 的回合数）');
const path = (xs) => `30s ${f1(med(xs.map((x) => x.r.oc.ret30))).padStart(7)}%｜+5min ${f1(med(xs.map((x) => x.r.oc.ret300))).padStart(7)}%｜均值 +5min ${f1(xs.length ? xs.reduce((s, x) => s + x.r.oc.ret300, 0) / xs.length : NaN).padStart(7)}%｜最高 ≥+50% 的 ${xs.filter((x) => x.r.oc.max600 >= 50).length} 个`;
for (const w of ['w1', 'w2']) { console.log(`   ${WINNAME[w]}：急拉 ≥17.7% 命中 ${R[w].filter((x) => x.m.all_max3 >= 17.7).length} 回合 → ${path(R[w].filter((x) => x.m.all_max3 >= 17.7))}`); console.log(`   ${WINNAME[w]}：卖单触发 ${R[w].filter(sellFired).length} 回合 → ${path(R[w].filter(sellFired))}`); }
console.log('■ 重叠（两窗合计 164 回合）');
const F = { 'P 急拉≥17.7%': (x) => x.m.all_max3 >= 17.7, 'S 卖单触发': sellFired, 'C 同块双钱包≥92%': (x) => x.a.tf.bundle2WalletBnbSharePct >= 92, 'B 整条腿一个桶': (x) => x.a.tf.riseConcentrationPct >= 98 };
const names = Object.keys(F);
for (const k of names) { const h = both.filter(F[k]); console.log(`   ${k.padEnd(14)} ${st(h)}｜其余 ${st(both.filter((x) => !F[k](x)))}`); }
for (const [p, q] of [['P 急拉≥17.7%', 'S 卖单触发'], ['P 急拉≥17.7%', 'C 同块双钱包≥92%'], ['P 急拉≥17.7%', 'B 整条腿一个桶'], ['S 卖单触发', 'C 同块双钱包≥92%'], ['S 卖单触发', 'B 整条腿一个桶']]) console.log(`   ${p} ∧ ${q}：${st(both.filter((x) => F[p](x) && F[q](x)))}`);
const u = both.filter((x) => F['P 急拉≥17.7%'](x) || sellFired(x)); console.log(`   P ∨ S：${st(u)}｜都不命中 ${st(both.filter((x) => !(F['P 急拉≥17.7%'](x) || sellFired(x))))}`);
const u4 = both.filter((x) => names.some((k) => F[k](x))); console.log(`   四条任一：${st(u4)}｜都不命中 ${st(both.filter((x) => !names.some((k) => F[k](x))))}`);
const cu = R.coll.filter((x) => F['P 急拉≥17.7%'](x) || sellFired(x)); console.log(`   金狗 68：P ∨ S ${st(cu)}｜其余 ${st(R.coll.filter((x) => !(F['P 急拉≥17.7%'](x) || sellFired(x))))}`);
