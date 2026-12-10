// A12：因子门「拦掉了大涨」的逐条——按臂列出事后 +5min ≥ +40% 的被拒信号（两窗 + 金狗），标注该票是否被别的信号买到
const { WINNAME, DATA, ts, f4, f1, outcome } = require('./lib.js');
const bought = new Set([...DATA.w1, ...DATA.w2, ...DATA.coll].filter((r) => r.exec).map((r) => r.a));
const all = [];
for (const w of ['w1', 'w2', 'coll']) for (const r of DATA[w].filter((x) => outcome(x) === 'fp' && x.oc && !x.oc.stale && x.oc.ret300 >= 40)) all.push({ w, r });
const byArm = {}; for (const { w, r } of all) { const k = String(r.xr).replace(/^factor_gate_/, '') + ' × ' + ts(r.type); (byArm[k] = byArm[k] || []).push({ w, r }); }
console.log(`被因子门拒、事后 +5min ≥ +40% 的信号共 ${all.length} 条（三窗合计），假设盈亏合计 ${f4(all.reduce((s, { r }) => s + 0.2 * r.oc.ret300 / 100, 0))} B`);
for (const [k, xs] of Object.entries(byArm).sort((a, b) => b[1].length - a[1].length).slice(0, 16)) {
    console.log(`\n■ ${k}：${xs.length} 条｜假设盈亏 ${f4(xs.reduce((s, { r }) => s + 0.2 * r.oc.ret300 / 100, 0))} B｜该臂全部被拒信号里 +5min 为负的占比见 A2`);
    const seen = new Set();
    for (const { w, r } of xs.sort((a, b) => b.r.oc.ret300 - a.r.oc.ret300)) { if (seen.has(r.a)) continue; seen.add(r.a); console.log(`     ${WINNAME[w].padEnd(6)} ${r.a} ${String(r.sym).padEnd(12)} +5min ${f1(r.oc.ret300).padStart(8)}%｜10 分钟最大 ${f1(r.oc.max600).padStart(8)}%｜本票最后买到：${bought.has(r.a) ? '是' : '否'}`); }
}
