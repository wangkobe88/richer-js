// 79：上涨趋势臂（steady + smart_money）成交回合·持有者趋势 vs 盈亏
//   读 audit-steady-holder.cjs 的产物 jsonl.gz，把持有者趋势各键做分桶，看有没有能分开赢家/输家的规律。
//   用法：node scripts/mm-gate-audit/79-steady-holder-trend.js <jsonl.gz> [--list <键>]
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const COST = 0.2;
const stat = (xs) => { const n = xs.length, pnl = xs.reduce((s, r) => s + r.pnl, 0), w = xs.filter((r) => r.pnl > 0).length; return { n, w, wr: n ? w / n * 100 : NaN, roi: n ? pnl / (COST * n) * 100 : NaN, pnl }; };
const FILE = process.argv[2];
if (!FILE) { console.error('用法：node scripts/mm-gate-audit/79-steady-holder-trend.js <jsonl.gz> [--list <键>]'); process.exit(2); }
const rows = zlib.gunzipSync(fs.readFileSync(FILE)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const s = JSON.parse(fs.readFileSync(FILE + '.summary.json', 'utf8'));
console.log(`[数据] ${path.basename(FILE)}｜exp ${s.exp}｜信号 ${s.signals}｜成交 ${s.executed}｜Σpnl ${s.sumPnl}`);
const exec = rows.filter((r) => r.exec && Number.isFinite(r.pnl));
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const wr = (x) => (Number.isFinite(x) ? x.toFixed(1) + '%' : '-'), roi = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(2) + '%' : '-');
const cell = (st) => `${String(st.n).padStart(3)} 回合｜胜率 ${wr(st.wr).padStart(6)}｜收益率 ${roi(st.roi).padStart(8)}｜Σ${st.pnl.toFixed(4).padStart(9)}`;
const TNAME = { steady_trend_climb: '持续上涨', smart_money_trend_climb: '聪明钱持续上涨' };

console.log('\n━━ 0. 总览（按类型）━');
for (const t of ['steady_trend_climb', 'smart_money_trend_climb']) {
    const st = stat(exec.filter((r) => r.type === t));
    console.log(`  ${(TNAME[t] || t).padEnd(12)} ${cell(st)}`);
}

function disc(title, key) {
    const groups = {};
    for (const r of exec) { const v = num(r[key]) ? r[key] : 'null'; const k = String(v); (groups[k] = groups[k] || []).push(r); }
    console.log(`\n■ ${title}（键 ${key}）`);
    for (const [k, xs] of Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0]))) console.log(`  ${k.padEnd(6)} ${cell(stat(xs))}`);
}
function cont(title, key, edges) {
    const nameOf = (i) => (i === 0 ? `<${edges[0]}` : i === edges.length ? `≥${edges[edges.length - 1]}` : `[${edges[i - 1]},${edges[i]})`);
    console.log(`\n■ ${title}（键 ${key}）`);
    for (let i = 0; i <= edges.length; i++) {
        const pick = exec.filter((r) => num(r[key]) && (i === 0 ? r[key] < edges[0] : i === edges.length ? r[key] >= edges[edges.length - 1] : r[key] >= edges[i - 1] && r[key] < edges[i]));
        console.log(`  ${nameOf(i).padEnd(8)} ${cell(stat(pick))}`);
    }
}

disc('持有者中位数上升（mm_holder_stall 判据）', 'holderTrendMedianUp');
disc('持有者数量上升', 'holderTrendHolderCountUp');
disc('近期减少次数（最近 5 点）', 'holderTrendRecentDecreaseCount');
disc('末尾连续减少次数', 'holderTrendConsecutiveDecreases');
cont('持有者增长比 GrowthRatio（%）', 'holderTrendGrowthRatio', [0, 20, 60, 120]);
cont('持有者斜率 Slope', 'holderTrendSlope', [0, 0.03, 0.08, 0.12]);
cont('持有者上升点占比 RiseRatio', 'holderTrendRiseRatio', [0.4, 0.6, 0.8, 1.0]);
cont('持有者趋势强度 StrengthScore', 'holderTrendStrengthScore', [40, 60, 75, 85]);
cont('持有者序列变异系数 CV', 'holderTrendCV', [0.08, 0.15, 0.25, 0.3]);
cont('持有人数 holders', 'holders', [10, 15, 20, 30]);
cont('人气 holdersExDust', 'holdersExDust', [8, 12, 16, 25]);

// 交叉：MedianUp==0（停滞）单独列
console.log('\n━━ 停滞（MedianUp==0）的回合明细（--list holderTrendMedianUp）━');
if (process.argv.includes('--list') && process.argv[process.argv.indexOf('--list') + 1] === 'holderTrendMedianUp') {
    const stall = exec.filter((r) => num(r.holderTrendMedianUp) && r.holderTrendMedianUp === 0).sort((a, b) => (a.pnl || 0) - (b.pnl || 0));
    for (const r of stall) console.log(`  ${r.sym || r.a} ${r.a} ${TNAME[r.type] || r.type} 增长比 ${r.holderTrendGrowthRatio}% 斜率 ${r.holderTrendSlope} 近期减 ${r.holderTrendRecentDecreaseCount} 强度 ${r.holderTrendStrengthScore} 回合 ${(r.pnl / COST * 100).toFixed(1)}%`);
}
// 交叉：ConsecutiveDecreases>=1（末尾持有者在减少）
if (process.argv.includes('--list') && process.argv[process.argv.indexOf('--list') + 1] === 'holderTrendConsecutiveDecreases') {
    const dec = exec.filter((r) => num(r.holderTrendConsecutiveDecreases) && r.holderTrendConsecutiveDecreases >= 1).sort((a, b) => (a.pnl || 0) - (b.pnl || 0));
    console.log(`\n━━ 末尾持有者在减少（ConsecutiveDecreases≥1）的回合明细 ━`);
    for (const r of dec) console.log(`  ${r.sym || r.a} ${r.a} ${TNAME[r.type] || r.type} 增长比 ${r.holderTrendGrowthRatio}% 斜率 ${r.holderTrendSlope} 连续减 ${r.holderTrendConsecutiveDecreases} 回合 ${(r.pnl / COST * 100).toFixed(1)}%`);
}
