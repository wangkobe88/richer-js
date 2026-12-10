// 两个实验的逐票对拍（通用；输入 = tmp-noconv-tokens.cjs 的输出文件）：node scripts/mm-gate-audit/50-ab-tokens-diff.cjs <对照文件> <实验文件> [窗口名,…]
'use strict';
const fs = require('fs');
const load = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('TOKENS_RESULT=')).map((l) => JSON.parse(l.slice(l.indexOf('TOKENS_RESULT=') + 14)));
const A = load(process.argv[2]), B = load(process.argv[3]);
const NAME = (process.argv[4] || '窗口').split(',');
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
for (let k = 0; k < Math.min(A.length, B.length); k++) {
    const a = A[k], b = B[k];
    const ma = new Map(a.tokens.map((t) => [t.a, t])), mb = new Map(b.tokens.map((t) => [t.a, t]));
    const pa = a.tokens.reduce((s, t) => s + t.pnl, 0), pb = b.tokens.reduce((s, t) => s + t.pnl, 0);
    const wa = a.tokens.filter((t) => t.pnl > 0).length, wb = b.tokens.filter((t) => t.pnl > 0).length;
    console.log(`\n=== ${NAME[k]} ===`);
    console.log(`对照 ${a.exp}：${a.tokens.length} 票 ${f4(pa)} B（盈 ${wa}）`);
    console.log(`实验 ${b.exp}：${b.tokens.length} 票 ${f4(pb)} B（盈 ${wb}）｜Δ 票数 ${b.tokens.length - a.tokens.length}  Δ 净额 ${f4(pb - pa)} B`);
    const onlyA = a.tokens.filter((t) => !mb.has(t.a)), onlyB = b.tokens.filter((t) => !ma.has(t.a)), changed = [];
    for (const t of a.tokens) { const u = mb.get(t.a); if (u && (Math.abs(u.pnl - t.pnl) > 1e-9 || u.firstAt !== t.firstAt || u.firstType !== t.firstType)) changed.push({ t, u }); }
    console.log(`只在对照（实验臂没再买）：${onlyA.length} 张`);
    for (const t of onlyA) console.log(`   ${t.sym} ${t.a}｜${t.firstAt}｜${t.firstType}｜${f4(t.pnl)} B｜回合 ${JSON.stringify((t.rounds || []).map((r) => [r.type, +r.pnl.toFixed(4)]))}`);
    console.log(`只在实验（新增买入）：${onlyB.length} 张`);
    for (const t of onlyB) console.log(`   ${t.sym} ${t.a}｜${t.firstAt}｜${t.firstType}｜${f4(t.pnl)} B｜回合 ${JSON.stringify((t.rounds || []).map((r) => [r.type, +r.pnl.toFixed(4)]))}`);
    console.log(`两臂都买但有变化（首买时刻 / 首买类型 / 盈亏不同）：${changed.length} 张`);
    for (const { t, u } of changed) console.log(`   ${t.sym} ${t.a}｜对照 ${t.firstAt} ${t.firstType} ${f4(t.pnl)} → 实验 ${u.firstAt} ${u.firstType} ${f4(u.pnl)}（Δ ${f4(u.pnl - t.pnl)}）｜对照回合 ${JSON.stringify((t.rounds || []).map((r) => [r.type, +r.pnl.toFixed(4)]))} → 实验回合 ${JSON.stringify((u.rounds || []).map((r) => [r.type, +r.pnl.toFixed(4)]))}`);
}
