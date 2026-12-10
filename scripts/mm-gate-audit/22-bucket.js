// 按区间分桶看三窗表现：node 22-bucket.js <类型id,…> <因子键> <边界,边界,…>（数值落 [b[i-1], b[i]) ；非数值单列）
const { DATA, f4 } = require('./lib.js');
const [types, key, edges] = [process.argv[2].split(','), process.argv[3], process.argv[4].split(',').map(Number)];
const pick = (w) => DATA[w].filter((r) => types.includes(r.type) && r.exec && Number.isFinite(r.pnl));
const all = { w1: pick('w1'), w2: pick('w2'), coll: pick('coll') };
const name = (i) => (i === 0 ? `<${edges[0]}` : i === edges.length ? `≥${edges[edges.length - 1]}` : `[${edges[i - 1]},${edges[i]})`);
console.log(`${types.join('+')}｜按 ${key} 分桶｜回合数 盈 Σ（括号内=桶内 10 分钟最大涨幅≥100% 的回合数）`);
console.log(`${key.padEnd(26)}${'窗口一'.padEnd(42)}${'窗口二'.padEnd(42)}金狗 68`);
const cell = (rows, pred) => { const s = rows.filter((r) => pred(typeof r.tf[key] === 'number' && Number.isFinite(r.tf[key]) ? r.tf[key] : null)); return `${String(s.length).padStart(3)}回合 盈${String(s.filter((r) => r.pnl > 0).length).padStart(2)} Σ${f4(s.reduce((a, r) => a + r.pnl, 0)).padStart(8)} 大涨${String(s.filter((r) => r.oc && r.oc.max600 >= 100).length).padStart(2)}`; };
for (let i = 0; i <= edges.length; i++) {
    const pred = (v) => v !== null && (i === 0 ? v < edges[0] : i === edges.length ? v >= edges[edges.length - 1] : v >= edges[i - 1] && v < edges[i]);
    console.log(`${name(i).padEnd(26)}${cell(all.w1, pred).padEnd(42)}${cell(all.w2, pred).padEnd(42)}${cell(all.coll, pred)}`);
}
const nn = (v) => v === null;
console.log(`${'非数值'.padEnd(26)}${cell(all.w1, nn).padEnd(42)}${cell(all.w2, nn).padEnd(42)}${cell(all.coll, nn)}`);
