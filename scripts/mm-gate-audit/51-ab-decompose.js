// 51：两实验逐票对拍的差额拆解（输入同 50：tmp-noconv-tokens.cjs 的输出，各取对应窗口的那一行）
//   用法：node scripts/mm-gate-audit/51-ab-decompose.js <对照文件> <实验文件> [窗口名,…]
//   Δ = 实验 − 对照 = ①只在对照的票（实验臂没再买）②只在实验的票（新增买入）③两臂都买但有变化（再分变好 / 变差 / 首买时刻或类型变了）
const fs = require('fs');
const load = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('TOKENS_RESULT=')).map((l) => JSON.parse(l.slice(l.indexOf('TOKENS_RESULT=') + 14)));
const A = load(process.argv[2]), B = load(process.argv[3]);
const NAME = (process.argv[4] || '窗口').split(',');
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
for (let k = 0; k < Math.min(A.length, B.length); k++) {
    const a = A[k], b = B[k];
    const ma = new Map(a.tokens.map((t) => [t.a, t])), mb = new Map(b.tokens.map((t) => [t.a, t]));
    const onlyA = a.tokens.filter((t) => !mb.has(t.a)), onlyB = b.tokens.filter((t) => !ma.has(t.a));
    const both = a.tokens.filter((t) => mb.has(t.a)).map((t) => ({ t, u: mb.get(t.a) }));
    const same = both.filter(({ t, u }) => Math.abs(u.pnl - t.pnl) <= 1e-9 && u.firstAt === t.firstAt && u.firstType === t.firstType);
    const changed = both.filter((x) => !same.includes(x));
    const moved = changed.filter(({ t, u }) => u.firstAt !== t.firstAt || u.firstType !== t.firstType);
    const better = changed.filter(({ t, u }) => u.pnl - t.pnl > 1e-9), worse = changed.filter(({ t, u }) => u.pnl - t.pnl < -1e-9);
    const dA = sum(onlyA, (t) => t.pnl), dB = sum(onlyB, (t) => t.pnl), dC = sum(changed, ({ t, u }) => u.pnl - t.pnl);
    console.log(`\n=== ${NAME[k]} ===`);
    console.log(`对照 ${a.exp.slice(0, 8)} ${a.tokens.length} 票 ${f4(sum(a.tokens, (t) => t.pnl))} B｜实验 ${b.exp.slice(0, 8)} ${b.tokens.length} 票 ${f4(sum(b.tokens, (t) => t.pnl))} B｜Δ ${f4(sum(b.tokens, (t) => t.pnl) - sum(a.tokens, (t) => t.pnl))} B`);
    console.log(`  ① 只在对照（实验臂没再买）${onlyA.length} 张 Σ ${f4(dA)} B（盈 ${onlyA.filter((t) => t.pnl > 0).length}）→ 对 Δ 的贡献 ${f4(-dA)} B`);
    console.log(`  ② 只在实验（新增买入）${onlyB.length} 张 Σ ${f4(dB)} B（盈 ${onlyB.filter((t) => t.pnl > 0).length}）`);
    console.log(`  ③ 两臂都买：逐位相同 ${same.length} 张｜有变化 ${changed.length} 张 Δ ${f4(dC)} B（变好 ${better.length} 张 ${f4(sum(better, ({ t, u }) => u.pnl - t.pnl))} / 变差 ${worse.length} 张 ${f4(sum(worse, ({ t, u }) => u.pnl - t.pnl))}｜其中首买时刻或类型变了 ${moved.length} 张）`);
    const TYPES = { market_maker_regular_pit: '做市', steady_trend_climb: '持续上涨', smart_money_trend_climb: '聪明钱', suspected_weak_zhuang: '弱庄', unfired_low_activity: '未火', high_activity_pullback_low: '高活跃回调', strongbacker_solo_dance: '独舞', stall_recovery_reentry: '断流回补', downtrend_recovery_reentry: '下跌回补', unknown: '未知' };
    const byType = (xs, f) => { const o = {}; for (const x of xs) { const k = TYPES[(f(x) || {}).firstType] || (f(x) || {}).firstType || '?'; (o[k] = o[k] || []).push(x); } return Object.entries(o).sort((p, q) => q[1].length - p[1].length).map(([n, xs2]) => `${n} ${xs2.length}`).join(' '); };
    console.log(`     ① 按首买类型：${byType(onlyA, (x) => x)}｜② 按首买类型：${byType(onlyB, (x) => x)}`);
    const show = (label, xs, f, n) => { const s = [...xs].sort(f); console.log(`     ${label}：`); for (const x of s.slice(0, n)) console.log(`        ${x.sym || x.t.sym} ${x.a || x.t.a}｜${f4((x.pnl !== undefined ? x.pnl : x.u.pnl - x.t.pnl))} B｜首买 ${(x.firstAt || x.u.firstAt).slice(5, 19)} ${TYPES[x.firstType || x.u.firstType] || x.firstType || x.u.firstType}`); };
    show('① 亏得最多的（没再买反而省了）', onlyA, (p, q) => p.pnl - q.pnl, 4);
    show('① 盈得最多的（没再买=丢了赢家）', onlyA, (p, q) => q.pnl - p.pnl, 6);
    show('② 新增买入里亏得最多的', onlyB, (p, q) => p.pnl - q.pnl, 4);
    show('③ 变差最多的', changed, (p, q) => (p.u.pnl - p.t.pnl) - (q.u.pnl - q.t.pnl), 5);
    show('③ 变好最多的', changed, (p, q) => (q.u.pnl - q.t.pnl) - (p.u.pnl - p.t.pnl), 4);
}
