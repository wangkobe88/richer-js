#!/usr/bin/env node
/**
 * famous 行为分组的逐地址名单 + 推特名（本地跑，纯读；地址一律从产物 / 名单文件取，不手敲）。
 *
 * 名字来源（单一真相源，按优先级）：
 *   1. config/rosters/famous-wallet-profiles.json——famous 名单的 GMGN 身份档案（fetch-famous-profiles.cjs 产物，进 git；
 *      twitterUsername / twitterName / 粉丝数 / tags / 30d 盈亏 / 胜率 / 交易票数）
 *   2. config/rosters/smartmoney-accum.json 的 sources.kol（GMGN kol 流快照累积的 twitter 字段）——只作交叉核对 /
 *      档案里没有身份时的补充
 * 做市买点战绩已去重：金狗 190 集合与 w2 / w3 时间窗重叠，同票同 fire 时刻只算一次（保留时间窗那一笔）。
 * 用法：node scripts/famous-quality-study/08-group-names.cjs [--group G1|G2|G3|G0|ALL]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const GROUP = opt('--group', 'ALL');
const OUT = path.join(__dirname, 'out');
const U = JSON.parse(fs.readFileSync(path.join(OUT, 'universe.json'), 'utf8'));
const R = JSON.parse(fs.readFileSync(path.join(OUT, 'rounds.json'), 'utf8'));

const prof = JSON.parse(fs.readFileSync(path.join(L.ROOT, 'config', 'rosters', 'famous-wallet-profiles.json'), 'utf8'));
const archive = new Map(Object.entries(prof.profiles || {}).map(([a, p]) => [a.toLowerCase(), p]));
const sm = JSON.parse(fs.readFileSync(path.join(L.ROOT, 'config', 'rosters', 'smartmoney-accum.json'), 'utf8'));
const kol = new Map(Object.entries((sm.sources || {}).kol || {}).map(([a, p]) => [a.toLowerCase(), p]));
console.log(`身份档案 famous-wallet-profiles.json v${prof.version}（${String(prof.updatedAt).slice(0, 10)}，${archive.size} 址，有身份 ${[...archive.values()].filter((p) => p.twitterUsername || p.twitterName || p.name).length}）`);

const byW = new Map();
for (const e of U.events) {
    let o = byW.get(e.w);
    if (!o) { o = { n: 0, holds: [], cleared: 0, ages: [], buyBn: 0 }; byW.set(e.w, o); }
    o.n++; if (e.holdSec != null) o.holds.push(e.holdSec); if (e.cleared) o.cleared++; if (e.age != null) o.ages.push(e.age); o.buyBn += e.buyBn;
}
const groupOf = (o) => {
    if (o.n < 5) return 'G0';
    const medHold = L.median(o.holds), clr = o.cleared / o.n;
    if (clr >= 0.75 && medHold <= 50) return 'G1';
    if (clr >= 0.75 && medHold <= 200) return 'G2';
    return 'G3';
};
// 做市买点去重（同票同 fire 时刻；金狗 190 与 w2 / w3 重叠）
const mm = R.rounds.filter((r) => r.type === L.MM_TYPE && r.fire && r.fire.p);
const seen = new Set(), mmU = [];
for (const r of [...mm].sort((x, y) => (x.win === 'gd190') - (y.win === 'gd190'))) { const k = `${r.a}|${r.fire.t}`; if (seen.has(k)) continue; seen.add(k); mmU.push(r); }
const stat = (w) => { const x = mmU.filter((r) => r.fam.some((z) => z.w === w)); return { n: x.length, win: x.filter((r) => r.profitable).length, pnl: x.reduce((s, r) => s + r.pnl, 0), wins: [...new Set(x.map((r) => r.win))] }; };

const GN = { G0: 'G0 样本不足（四窗 <5 票）', G1: 'G1 极短收割（持有中位 ≤50s ∧ 清仓 ≥75%）', G2: 'G2 中短波段（持有中位 50~200s ∧ 清仓 ≥75%）', G3: 'G3 长持格局（持有中位 >200s 或 清仓 <75%）' };
const want = GROUP === 'ALL' ? ['G1', 'G2', 'G3', 'G0'] : [GROUP];
console.log(`做市买点去重后 ${mmU.length} 票（原 ${mm.length}；金狗 190 与 w2 / w3 窗口重叠的同票同 fire 时刻已合并）\n`);
for (const g of want) {
    const list = [...byW.entries()].filter(([w, o]) => groupOf(o) === g).sort((x, y) => y[1].n - x[1].n);
    console.log(`【${GN[g]}】 ${list.length} 址`);
    console.log('  推特名（@用户名）                      粉丝    地址                   四窗票数 持有中位s 清仓% | GMGN 30d: 盈亏$    胜率  票数 | 做市买点: 票 胜  ΣPnL(B)  窗口');
    for (const [w, o] of list) {
        const p = archive.get(w) || {};
        const k = kol.get(w);
        const handle = p.twitterUsername || (k && k.twitter) || null;
        const label = handle ? `@${handle}` : '（无推特）';
        const twName = p.twitterName || '';
        const profit = p.realizedProfit != null ? Math.round(Number(p.realizedProfit)) : null;
        const s = stat(w);
        console.log(`  ${label.padEnd(38)} ${String(p.twitterFans == null ? '—' : p.twitterFans).padStart(6)}  ${w}  ${String(o.n).padStart(6)} ${String(Math.round(L.median(o.holds))).padStart(8)} ${(o.cleared / o.n * 100).toFixed(0).padStart(5)}% | ${(profit == null ? '—' : (profit >= 0 ? '+' : '') + profit).padStart(10)} ${(p.winrate == null ? '—' : (p.winrate * 100).toFixed(0) + '%').padStart(6)} ${String(p.tokenNum == null ? '—' : p.tokenNum).padStart(6)} | ${String(s.n).padStart(6)} ${String(s.win).padStart(3)} ${L.sgn(s.pnl).padStart(10)}  ${s.wins.join(',')}`);
        const extra = [];
        if (twName) extra.push(`显示名「${twName}」`);
        if (k && k.twitter && k.twitter !== handle) extra.push(`kol 流快照里的用户名 @${k.twitter}`);
        if (Array.isArray(p.tags) && p.tags.length) extra.push(`标签 ${p.tags.filter((t) => t !== 'gmgn').join('/')}`);
        if (extra.length) console.log(`      └ ${extra.join('；')}`);
    }
    console.log('');
}
const noName = [...byW.keys()].filter((w) => { const p = archive.get(w); return !(p && (p.twitterUsername || p.twitterName || p.name)); });
console.log(`四窗有买入、但身份档案里没有推特的 ${noName.length} 址：${noName.map((w) => `${w}（${groupOf(byW.get(w))}）`).join('；') || '无'}`);
const notInArchive = [...byW.keys()].filter((w) => !archive.has(w));
if (notInArchive.length) console.log(`⚠ 不在身份档案里的：${notInArchive.join('；')}`);
