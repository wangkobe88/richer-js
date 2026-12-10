// 阈值细看：某个因子在一侧区间里，各阈值下 窗口一 / 窗口二 / 金狗 68 的回合数·盈亏·合计
// 用法：node 21-grid.js <类型id,…> <因子键> <low|high> <阈值,阈值,…>   阈值写成 q:0.1,0.2,… = 合并分布的分位
const { DATA, f4 } = require('./lib.js');
const [types, key, side, arg] = [process.argv[2].split(','), process.argv[3], process.argv[4], process.argv[5]];
const pick = (w) => DATA[w].filter((r) => types.includes(r.type) && r.exec && Number.isFinite(r.pnl));
const all = { w1: pick('w1'), w2: pick('w2'), coll: pick('coll') };
let ths;
if (arg.startsWith('q:')) {
    const vals = [...all.w1, ...all.w2].map((r) => r.tf[key]).filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
    ths = arg.slice(2).split(',').map((p) => vals[Math.min(vals.length - 1, Math.floor(Number(p) * vals.length))]);
} else ths = arg.split(',').map(Number);
const cell = (rows, t) => { const s = rows.filter((r) => { const v = r.tf[key]; return typeof v === 'number' && Number.isFinite(v) && (side === 'low' ? v <= t : v >= t); }); return `${String(s.length).padStart(3)}回合 盈${String(s.filter((r) => r.pnl > 0).length).padStart(2)} 亏${String(s.filter((r) => r.pnl <= 0).length).padStart(2)} Σ${f4(s.reduce((a, r) => a + r.pnl, 0)).padStart(8)}`; };
console.log(`${types.join('+')}｜${key} ${side === 'low' ? '≤' : '≥'}｜（区间内：回合数 盈 亏 Σ）`);
console.log(`${'阈值'.padEnd(14)}${'窗口一'.padEnd(36)}${'窗口二'.padEnd(36)}金狗 68`);
for (const t of [...new Set(ths)]) console.log(`${String(t).slice(0, 12).padEnd(14)}${cell(all.w1, t).padEnd(36)}${cell(all.w2, t).padEnd(36)}${cell(all.coll, t)}`);
const tot = (rows) => `${rows.length} 回合 Σ ${f4(rows.reduce((a, r) => a + r.pnl, 0))}`;
console.log(`全体：窗口一 ${tot(all.w1)}｜窗口二 ${tot(all.w2)}｜金狗 ${tot(all.coll)}`);
const nn = (rows) => rows.filter((r) => typeof r.tf[key] !== 'number' || !Number.isFinite(r.tf[key])).length;
console.log(`该键非数值：窗口一 ${nn(all.w1)}｜窗口二 ${nn(all.w2)}｜金狗 ${nn(all.coll)}`);
