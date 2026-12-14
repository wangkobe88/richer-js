#!/usr/bin/env node
/**
 * 课题一深化：按 famous 钱包的「行为习惯」（持有时长中位数 / 清仓率 / 交易频率）分组，
 * 分别检验在：
 *   A. 做市臂买点（market_maker_regular_pit）上的区分度（四窗 + 金狗 190）
 *   B. 卖出锁定（famous_hold）上的区分度（被「短线收割组」锁住 vs 被「长持格局组」锁住）
 * 本地跑，纯读 out/universe.json + out/rounds.json + out/fh.json。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');

const OUT = path.join(__dirname, 'out');
const U = JSON.parse(fs.readFileSync(path.join(OUT, 'universe.json'), 'utf8'));
const R = JSON.parse(fs.readFileSync(path.join(OUT, 'rounds.json'), 'utf8'));
const F = JSON.parse(fs.readFileSync(path.join(OUT, 'fh.json'), 'utf8'));
const WINS = ['w1', 'w2', 'w3', 'w4', 'gd190'];

// 1) 按全市场行为习惯给每个 famous 钱包画像与分组
const byW = new Map();
for (const e of U.events) {
    let o = byW.get(e.w);
    if (!o) { o = { w: e.w, n: 0, holds: [], cleared: 0, ages: [], buyBn: 0, r5: [], ownEnd: [] }; byW.set(e.w, o); }
    o.n++;
    if (e.holdSec != null) o.holds.push(e.holdSec);
    if (e.cleared) o.cleared++;
    if (e.age != null) o.ages.push(e.age);
    o.buyBn += e.buyBn;
    if (e.r5m != null) o.r5.push(e.r5m);
    if (e.ownEnd != null) o.ownEnd.push(e.ownEnd);
}

// 行为分组规则（纯行为特征，不看盈亏）：
//   G1 极短收割组：清仓率 ≥75% ∧ 持有中位 ≤50s（典型快进快出 scalper）
//   G2 中短波段组：清仓率 ≥75% ∧ 持有中位 50~200s
//   G3 长持/格局组：持有中位 >200s 或 清仓率 <75%（拿得住、不急着清仓）
//   （样本 <5 票的归 G0 样本不足）
const groupOf = new Map();
const profiles = [];
for (const o of byW.values()) {
    const medHold = L.median(o.holds);
    const clr = o.cleared / o.n;
    const medAge = L.median(o.ages);
    let grp = 'G0_样本不足';
    if (o.n >= 5) {
        if (clr >= 0.75 && medHold != null && medHold <= 50) grp = 'G1_极短收割(≤50s且清仓≥75%)';
        else if (clr >= 0.75 && medHold != null && medHold <= 200) grp = 'G2_中短波段(50~200s且清仓≥75%)';
        else grp = 'G3_长持格局(>200s或清仓<75%)';
    }
    groupOf.set(o.w, grp);
    profiles.push({ w: o.w, grp, n: o.n, medHold, clr, medAge, buyBn: o.buyBn, r5: L.mean(o.r5), ownEnd: L.mean(o.ownEnd) });
}

const GROUPS = ['G1_极短收割(≤50s且清仓≥75%)', 'G2_中短波段(50~200s且清仓≥75%)', 'G3_长持格局(>200s或清仓<75%)', 'G0_样本不足'];
console.log('== 一、famous 钱包按行为习惯分组总览（全市场 48 个活跃地址） ==');
for (const g of GROUPS) {
    const ps = profiles.filter((p) => p.grp === g).sort((a, b) => b.n - a.n);
    console.log(`\n【${g}】 共 ${ps.length} 址：`);
    for (const p of ps.slice(0, 15)) {
        console.log(`  ${L.short(p.w)}  票数=${String(p.n).padStart(3)}  持有中位=${String(Math.round(p.medHold ?? -1)).padStart(5)}s  清仓=${(p.clr * 100).toFixed(0).padStart(3)}%  首买票龄中位=${String(Math.round(p.medAge ?? -1)).padStart(4)}s  +5m均=${L.sgn((p.r5 || 0) * 100, 1).padStart(6)}%`);
    }
    if (ps.length > 15) console.log(`  ... 其余 ${ps.length - 15} 址`);
}

// 2) 做市臂买点按「买前在场 famous 的行为组」统计
const mmAll = R.rounds.filter((r) => r.type === L.MM_TYPE && r.fire && r.fire.p);
// 去重：金狗 190 集合与 w2 / w3 时间窗重叠——同票同 fire 时刻只算一次（保留时间窗那一笔）
const mmSeen = new Set();
const mm = [...mmAll].sort((x, y) => (x.win === 'gd190') - (y.win === 'gd190')).filter((r) => { const k = `${r.a}|${r.fire.t}`; if (mmSeen.has(k)) return false; mmSeen.add(k); return true; });
console.log(`做市买点去重：${mmAll.length} → ${mm.length}（金狗 190 与 w2 / w3 重叠的同票同 fire 时刻已合并）`);
const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
const wr = (arr) => (arr.length ? (arr.filter((x) => x.profitable).length / arr.length * 100).toFixed(0) + '%' : '—');
const fmt = (label, arr) => `${label.padEnd(36)} ${String(arr.length).padStart(4)}票  胜率${wr(arr).padStart(4)}  ΣPnL ${L.sgn(sum(arr, (x) => x.pnl)).padStart(9)}  均ROI ${L.sgn(L.mean(arr.map((x) => x.roi)), 1).padStart(6)}%  中位ROI ${L.sgn(L.median(arr.map((x) => x.roi)), 1).padStart(6)}%`;

console.log('\n== 二、做市臂买点 × 买前在场 famous 行为分组（按买额最大的主 famous 归组） ==');
const mmWithFam = mm.filter((r) => r.famN > 0);
for (const r of mmWithFam) {
    r.mainGrp = groupOf.get(r.fam[0].w) || 'G0_样本不足';
    r.grps = new Set(r.fam.map((z) => groupOf.get(z.w) || 'G0_样本不足'));
}
console.log(fmt('无 famous', mm.filter((r) => r.famN === 0)));
for (const g of GROUPS) {
    const arr = mmWithFam.filter((r) => r.mainGrp === g);
    console.log(fmt(g, arr));
    if (arr.length) {
        const parts = WINS.map((w) => { const x = arr.filter((r) => r.win === w); return `${w}:${x.length}票/${wr(x)}/${L.sgn(sum(x, (r) => r.pnl), 3)}`; });
        console.log('    分窗: ' + parts.join(' | '));
    }
}

console.log('\n-- 补充：只要买前在场 famous 中包含某组（不互斥） --');
for (const g of GROUPS.slice(0, 3)) {
    const arr = mmWithFam.filter((r) => r.grps.has(g));
    console.log(fmt('含 ' + g, arr));
}

// 2b) 细分行为组（去重后的做市买点）：短线收割 / 快进不清仓 / 长持
const grp2 = new Map(profiles.map((p) => {
    let g = 'G0 样本不足';
    if (p.n >= 5) {
        if (p.medHold != null && p.medHold > 200) g = 'L 长持（持有中位 >200s）';
        else if (p.clr >= 0.75 && p.medHold != null && p.medHold <= 120) g = 'S 短线收割（持有中位 ≤120s ∧ 清仓 ≥75%）';
        else if (p.clr >= 0.75) g = 'S2 波段 120~200s（清仓 ≥75%）';
        else g = 'N 快进不清仓（持有中位 ≤200s ∧ 清仓 <75%）';
    }
    return [p.w, g];
}));
console.log('\n== 二b、做市臂买点 × 细分行为组（去重；按买前买额最大的主 famous 归组） ==');
for (const g of ['S 短线收割（持有中位 ≤120s ∧ 清仓 ≥75%）', 'S2 波段 120~200s（清仓 ≥75%）', 'N 快进不清仓（持有中位 ≤200s ∧ 清仓 <75%）', 'L 长持（持有中位 >200s）', 'G0 样本不足']) {
    const arr = mmWithFam.filter((r) => grp2.get(r.fam[0].w) === g);
    console.log(fmt(g, arr));
    if (arr.length) console.log('    分窗: ' + WINS.map((w) => { const x = arr.filter((r) => r.win === w); return `${w}:${x.length}票/${wr(x)}/${L.sgn(sum(x, (r) => r.pnl), 3)}`; }).join(' | '));
}
console.log('  各组地址数：' + [...grp2.values()].reduce((o, g) => { o[g] = (o[g] || 0) + 1; return o; }, {}) && JSON.stringify([...grp2.values()].reduce((o, g) => { o[g] = (o[g] || 0) + 1; return o; }, {})));

// 3) 卖出锁定 famous_hold × 触发锁定的 famous 行为组
console.log('\n== 三、卖出锁定 famous_hold × 触发锁定的 famous 行为组 ==');
const fhAll = F.rows.filter((r) => r.g && r.cf && r.price > 0 && r.heldTokens > 0 && r.trig);
const fhSeen = new Set();
const fhRows = [...fhAll].sort((x, y) => (x.win === 'gd190') - (y.win === 'gd190')).filter((r) => { const k = `${r.a}|${r.T}|${r.leg}`; if (fhSeen.has(k)) return false; fhSeen.add(k); return true; });
console.log(`卖出侧拦截信号去重：${fhAll.length} → ${fhRows.length}`);
for (const r of fhRows) {
    r.r = r.cf.vwapAfter != null ? r.cf.vwapAfter / r.price : r.cf.lastRatio;
    r.d = r.heldTokens * r.price - r.cf.bnbAfter - Math.max(0, r.heldTokens - r.cf.tokAfter) * r.price * (r.cf.lastRatio == null ? 1 : r.cf.lastRatio);
    const causers = r.ws.filter((z) => z.causeState || z.causeBig);
    r.causerGrps = new Set(causers.map((z) => groupOf.get(z.w) || 'G0_样本不足'));
    // 若触发者里只有短线收割组（无长持格局组），记为「纯短线锁」
    r.hasG3 = r.causerGrps.has('G3_长持格局(>200s或清仓<75%)');
    r.onlyG1 = causers.length > 0 && [...r.causerGrps].every((x) => x.startsWith('G1'));
    r.onlyG12 = causers.length > 0 && !r.hasG3;
}
const fhLine = (label, arr) => {
    if (!arr.length) return `${label.padEnd(34)}    0条`;
    const rr = arr.filter((x) => x.r != null);
    return `${label.padEnd(34)} ${String(arr.length).padStart(4)}条 ${String(new Set(arr.map((x) => x.win + x.a)).size).padStart(3)}票｜r中位 ${(L.median(rr.map((x) => x.r)) || 0).toFixed(2).padStart(5)} 均值 ${(L.mean(rr.map((x) => x.r)) || 0).toFixed(2).padStart(5)}｜r<1 ${String(rr.filter((x) => x.r < 1).length).padStart(3)}/${rr.length}｜ΣΔ(放行) ${L.sgn(sum(arr, (x) => x.d)).padStart(9)}`;
};
console.log('-- 全部 famous_hold 拦截（含同拦）：');
console.log(fhLine('触发者含 G3_长持格局组', fhRows.filter((r) => r.hasG3)));
console.log(fhLine('触发者仅 G1+G2（无长持组）', fhRows.filter((r) => r.onlyG12)));
console.log(fhLine('触发者仅 G1_极短收割组', fhRows.filter((r) => r.onlyG1)));

console.log('-- 仅 famous_hold 独拦（真正决定卖不卖的）：');
const alone = fhRows.filter((r) => r.alone);
console.log(fhLine('独拦 · 触发者含 G3_长持格局组', alone.filter((r) => r.hasG3)));
console.log(fhLine('独拦 · 触发者仅 G1+G2（无长持组）', alone.filter((r) => r.onlyG12)));
console.log(fhLine('独拦 · 触发者仅 G1_极短收割组', alone.filter((r) => r.onlyG1)));
for (const [tag, arr] of [['独拦·含G3', alone.filter((r) => r.hasG3)], ['独拦·仅G1+G2', alone.filter((r) => r.onlyG12)], ['独拦·仅G1', alone.filter((r) => r.onlyG1)]]) {
    const parts = WINS.map((w) => { const x = arr.filter((r) => r.win === w); return `${w}:${x.length}条/${x.filter((z) => z.r < 1).length}优/${L.sgn(sum(x, (z) => z.d), 3)}`; });
    console.log(`    ${tag.padEnd(14)} ${parts.join(' | ')}`);
}
