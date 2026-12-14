#!/usr/bin/env node
/**
 * 课题二·报告：famous_hold 拦下的卖信号 × 拦下那一刻 famous 大持仓还剩多少（本地跑，纯读 03 的产物 out/fh.json）。
 * 用法：node scripts/famous-quality-study/05-fh-unwind-report.cjs [--line 0.2] [--mm-only]
 *
 * 口径：
 *   - R = 拦下那一刻，famous「大持仓钱包」（持仓成本峰值 ≥ 线）的 Σ净持仓 token ÷ Σ运行峰值净持仓 token。
 *     R=1 一点没卖；R≤0.2 基本卖完。
 *   - 反事实 r = 之后真实卖出的成交量加权均价 ÷ 被拦时的价。r>1 = 拦对了（后来卖得更贵）；r<1 = 当时卖更好。
 *   - Δ(BNB) = 此刻把剩余仓位全卖 vs 实际（之后的卖出所得 + 没卖完的按末笔价）——正数 = 放行更赚。
 *     ⚠「全卖」是上界：冲高落袋 / 收益100%止盈两条腿只卖 1 卡。
 *   - 独拦 = 只被 famous_hold 拦（放行 famous_hold 就能卖）；同拦 = 还有别的门拦着（只改 famous_hold 卖不出去）。
 *   - 首拦 = 每张票每个实验第一次被 famous_hold 拦的信号（放行后后面的信号就不存在了，逐信号统计会重复计同一张票）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const LINE = Number(opt('--line', '0.2'));
const MM_ONLY = argv.includes('--mm-only');
const F = JSON.parse(fs.readFileSync(path.join(__dirname, 'out', 'fh.json'), 'utf8'));
const WINS = ['w1', 'w2', 'w3', 'w4', 'gd190'];

let rows = F.rows.filter((r) => r.g && r.cf && r.price > 0 && r.heldTokens > 0 && r.trig);
if (MM_ONLY) rows = rows.filter((r) => r.boughtBy === L.MM_TYPE);
// 去重：金狗 190 集合与 w2 / w3 时间窗重叠——同票同时刻同腿的信号只算一次（保留时间窗那条，金狗集合那条丢弃）
{
    const seen = new Set(), kept = [];
    for (const r of [...rows].sort((x, y) => (x.win === 'gd190') - (y.win === 'gd190'))) { const k = `${r.a}|${r.T}|${r.leg}`; if (seen.has(k)) continue; seen.add(k); kept.push(r); }
    console.log(`去重：${rows.length} → ${kept.length} 条（金狗 190 与 w2 / w3 重叠的同票同时刻同腿信号 ${rows.length - kept.length} 条已合并）`);
    rows = kept;
}
for (const r of rows) {
    const g = r.g[String(LINE)];
    r.R = g.R; r.nBig = g.n; r.peakCost = g.peakCostSum; r.posCost = g.posCostSum;
    r.r = r.cf.vwapAfter != null ? r.cf.vwapAfter / r.price : r.cf.lastRatio;
    r.rIsProxy = r.cf.vwapAfter == null;
    r.d = r.heldTokens * r.price - r.cf.bnbAfter - Math.max(0, r.heldTokens - r.cf.tokAfter) * r.price * (r.cf.lastRatio == null ? 1 : r.cf.lastRatio);
    r.bucket = r.nBig === 0 ? 'A 无大持仓famous' : r.R <= 0.2 ? 'B 基本卖完 R≤0.2' : r.R <= 0.5 ? 'C 卖一半 R0.2~0.5' : 'D 没怎么卖 R>0.5';
}
// 首拦：每（实验窗口, 票）第一条
const firstKey = new Set();
const byFirst = new Map();
for (const r of rows) { const k = `${r.win}|${r.a}`; if (!byFirst.has(k) || r.T < byFirst.get(k).T) byFirst.set(k, r); }
for (const r of byFirst.values()) firstKey.add(r.sig);
for (const r of rows) r.first = firstKey.has(r.sig);

const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
const fx = (x, d, w) => (x == null || !Number.isFinite(x) ? '—'.padStart(w) : x.toFixed(d).padStart(w));
const stat = (arr) => {
    if (!arr.length) return '    0 条';
    const rr = arr.filter((x) => x.r != null);
    return `${String(arr.length).padStart(4)}条 ${String(new Set(arr.map((x) => x.win + x.a)).size).padStart(3)}票｜r中位 ${fx(L.median(rr.map((x) => x.r)), 2, 5)} 均值 ${fx(rr.length ? sum(rr, (x) => x.r) / rr.length : null, 2, 5)}｜r<1（当时卖更好）${String(rr.filter((x) => x.r < 1).length).padStart(3)}/${rr.length}｜ΣΔ ${L.sgn(sum(arr, (x) => x.d)).padStart(8)}｜被拦时浮盈中位 ${fx(L.median(arr.map((x) => x.profit)), 0, 4)}%｜R中位 ${fx(L.median(arr.filter((x) => x.R != null).map((x) => x.R)), 2, 4)}`;
};
const BUCKETS = ['A 无大持仓famous', 'B 基本卖完 R≤0.2', 'C 卖一半 R0.2~0.5', 'D 没怎么卖 R>0.5'];

console.log(`== 课题二：famous_hold 拦下的卖信号 × famous 大持仓剩余比（大持仓线 = 持仓成本峰值 ≥ ${LINE} B；${MM_ONLY ? '只看普通做市币仓位' : '全部买点类型'}）==`);
console.log(`样本：信号 ${rows.length} / 票 ${new Set(rows.map((r) => r.win + r.a)).size}；独拦 ${rows.filter((r) => r.alone).length}；触发句：价口径 ${rows.filter((r) => r.trig.how === 'price').length} / 秒前末句 ${rows.filter((r) => r.trig.how === 'pre').length}`);
console.log(`买点类型：${JSON.stringify(rows.reduce((o, r) => { o[r.boughtBy] = (o[r.boughtBy] || 0) + 1; return o; }, {}))}`);

console.log('\n-- ① 逐信号（全部被 famous_hold 拦的卖信号）按拦下那一刻的 R 分桶');
for (const b of BUCKETS) console.log(`${b.padEnd(22)}${stat(rows.filter((r) => r.bucket === b))}`);
console.log('-- ② 逐信号 · 独拦（只放行 famous_hold 就能卖的）');
for (const b of BUCKETS) console.log(`${b.padEnd(22)}${stat(rows.filter((r) => r.bucket === b && r.alone))}`);
console.log('-- ③ 首拦（每张票每个实验第一次被拦；全部信号，含同拦）');
for (const b of BUCKETS) console.log(`${b.padEnd(22)}${stat(rows.filter((r) => r.bucket === b && r.first))}`);
console.log('-- ④ 首拦 · 独拦');
for (const b of BUCKETS) console.log(`${b.padEnd(22)}${stat(rows.filter((r) => r.bucket === b && r.first && r.alone))}`);

console.log('\n-- ⑤ 逐窗口 × R 桶（独拦逐信号；格内 = 条数 / r<1 条数 / ΣΔ BNB）');
for (const b of BUCKETS) {
    const cells = WINS.map((w) => { const x = rows.filter((r) => r.bucket === b && r.alone && r.win === w); return `${String(x.length).padStart(2)}/${String(x.filter((z) => z.r != null && z.r < 1).length).padStart(2)}/${L.sgn(sum(x, (z) => z.d), 3)}`; });
    console.log(`${b.padEnd(22)} ${cells.join('  ')}`);
}
console.log('-- ⑥ 逐窗口 × R 桶（首拦逐票，含同拦；格内 = 票数 / r<1 票数 / ΣΔ BNB）');
for (const b of BUCKETS) {
    const cells = WINS.map((w) => { const x = rows.filter((r) => r.bucket === b && r.first && r.win === w); return `${String(x.length).padStart(2)}/${String(x.filter((z) => z.r != null && z.r < 1).length).padStart(2)}/${L.sgn(sum(x, (z) => z.d), 3)}`; });
    console.log(`${b.padEnd(22)} ${cells.join('  ')}`);
}

console.log('\n-- ⑦ 换大持仓线（敏感性）：B 桶（R≤0.2）与 D 桶（R>0.5）在 0.09 / 0.2 / 0.5 三条线下的读数（独拦逐信号）');
for (const line of ['0.09', '0.2', '0.5']) {
    for (const [name, pred] of [['R≤0.2', (R) => R != null && R <= 0.2], ['R>0.5', (R) => R != null && R > 0.5], ['无大持仓', (R, n) => n === 0]]) {
        const x = rows.filter((r) => r.alone && pred(r.g[line].R, r.g[line].n));
        console.log(`  线 ${line} ${name.padEnd(8)}${stat(x)}`);
    }
}

console.log('\n-- ⑧ 触发 famous_hold 的钱包（拦下那一刻：仍持仓 ∧ 180s 内买过；或 180s 内大买）：它「在场」时拦下之后走势如何');
const byW = new Map();
for (const r of rows) {
    for (const z of r.ws) {
        if (!(z.causeState || z.causeBig)) continue;
        let o = byW.get(z.w); if (!o) { o = { w: z.w, all: [], alone: [] }; byW.set(z.w, o); }
        o.all.push(r); if (r.alone) o.alone.push(r);
    }
}
const wtab = [...byW.values()].sort((x, y) => x.all.length - y.all.length);
console.log('钱包        信号 票 | r中位  r<1占比  ΣΔ(全卖上界) | 独拦: 条 r中位 r<1 ΣΔ | 买点类型分布');
for (const o of wtab) {
    const rr = o.all.filter((x) => x.r != null), ra = o.alone.filter((x) => x.r != null);
    const types = o.all.reduce((m, x) => { const k = x.boughtBy === L.MM_TYPE ? '做市' : x.boughtBy === 'steady_trend_climb' ? '持续上涨' : x.boughtBy === 'smart_money_trend_climb' ? '聪明钱' : '其它'; m[k] = (m[k] || 0) + 1; return m; }, {});
    console.log(`${L.short(o.w)} ${String(o.all.length).padStart(4)} ${String(new Set(o.all.map((x) => x.win + x.a)).size).padStart(3)} | ${fx(L.median(rr.map((x) => x.r)), 2, 5)} ${(rr.filter((x) => x.r < 1).length / Math.max(1, rr.length) * 100).toFixed(0).padStart(5)}% ${L.sgn(sum(o.all, (x) => x.d)).padStart(10)} | ${String(o.alone.length).padStart(4)} ${fx(L.median(ra.map((x) => x.r)), 2, 5)} ${String(ra.filter((x) => x.r < 1).length).padStart(3)} ${L.sgn(sum(o.alone, (x) => x.d)).padStart(8)} | ${JSON.stringify(types)}`);
}
if (process.argv.includes('--detail')) {
    console.log('\n-- 明细：B / C 桶（famous 已卖出 ≥50%）的信号');
    for (const r of rows.filter((x) => x.bucket.startsWith('B') || x.bucket.startsWith('C')).sort((x, y) => x.win.localeCompare(y.win) || x.T - y.T)) {
        console.log(`${r.win.padEnd(5)} ${(r.sym || '').padEnd(12)} ${r.Tiso.slice(5, 19)} ${(r.legName || '').slice(0, 12).padEnd(12)} 浮盈 ${String((r.profit || 0).toFixed(0)).padStart(5)}% ${r.type.padEnd(8)} ${r.alone ? '独拦' : '同拦:' + r.coBlocked.join('+')} | R=${fx(r.R, 2, 4)} 大持仓钱包 ${r.nBig} 峰值成本 ${fx(r.peakCost, 2, 5)}B | r=${fx(r.r, 2, 4)} Δ=${L.sgn(r.d, 3)} 首拦=${r.first ? 'Y' : 'n'} 买点=${(r.boughtBy || '').replace('market_maker_regular_pit', '做市').replace('_trend_climb', '')}`);
    }
}
