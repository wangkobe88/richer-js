#!/usr/bin/env node
/**
 * 给 famous 名单打「行为习惯」分组备注（本地跑，纯读 01 / 02 的产物；写 config/rosters/famous-copy-wallets.json）。
 *
 * 用户（2026-12-15）：「之前分析的 famous 分组（按 famous 钱包『行为习惯』分组），我建议可以先在 famous 名单中加入备注，
 * 然后完成各个类型 famous 命中的因子」——本脚本做前一半：名单文件里 `wallets` 数组不动，另起三段——
 *   behaviorTaxonomy  分组定义（id / 中文名 / 判定规则）
 *   behavior          { 钱包: 分组 id }——FA 的分组命中因子（famous<Scalper|Swing|Holder|Partial>* 四键 × 四组）只读这一段
 *   behaviorNotes     { 钱包: { 分组, 推特名, 四窗行为统计, 做市买点战绩, 备注, manual? } }——给人看的
 *
 * 分组规则（四窗全市场逐票事件；「持有中位」= 首买到末卖的中位秒数，「清仓率」= 卖出 token ≥ 买入 95% 的票占比）：
 *   scalper  极短收割    清仓率 ≥75% ∧ 持有中位 ≤50s
 *   swing    中短波段    清仓率 ≥75% ∧ 持有中位 50 ~ 200s
 *   holder   长持        持有中位 >200s（或从不清仓）
 *   partial  快进不清仓  持有中位 ≤200s ∧ 清仓率 <75%
 *   unknown  样本不足    四窗买入票数 < 5（不进任何分组因子）
 *
 * 重跑会整表重算（universe.json 刷新后各组统计随之更新）；behaviorNotes 里 "manual": true 的条目原样保留
 * （用户手工钉死某钱包的分组时用）。--check 只比对不写库（漂移则退出码 1）。
 * 用法：node scripts/famous-quality-study/13-build-behavior-roster.cjs [--check] [--dry]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');

const ROSTER = path.join(L.ROOT, 'config', 'rosters', 'famous-copy-wallets.json');
const PROFILES = path.join(L.ROOT, 'config', 'rosters', 'famous-wallet-profiles.json');
const OUT = path.join(__dirname, 'out');
const MIN_TOKENS = 5;
const TAXONOMY = {
    scalper: { label: '极短收割', rule: '清仓率 ≥75% ∧ 持有中位 ≤50s' },
    swing: { label: '中短波段', rule: '清仓率 ≥75% ∧ 持有中位 50 ~ 200s' },
    holder: { label: '长持', rule: '持有中位 >200s（或从不清仓）' },
    partial: { label: '快进不清仓', rule: '持有中位 ≤200s ∧ 清仓率 <75%' },
    unknown: { label: '样本不足', rule: `四窗买入票数 < ${MIN_TOKENS}（不进任何分组因子）` },
};
const groupOf = (n, holdM, clearedPct) => {
    if (n < MIN_TOKENS) return 'unknown';
    if (holdM == null) return 'holder';                       // 买过 ≥5 票却从没卖完过一笔 = 长持
    if (clearedPct >= 75 && holdM <= 50) return 'scalper';
    if (clearedPct >= 75 && holdM <= 200) return 'swing';
    if (holdM > 200) return 'holder';
    return 'partial';
};

const argv = process.argv.slice(2);
const CHECK = argv.includes('--check'), DRY = argv.includes('--dry') || CHECK;
const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
const prof = (JSON.parse(fs.readFileSync(PROFILES, 'utf8')).profiles) || {};
const U = JSON.parse(fs.readFileSync(path.join(OUT, 'universe.json'), 'utf8'));
const R = JSON.parse(fs.readFileSync(path.join(OUT, 'rounds.json'), 'utf8'));

// ── 四窗行为统计（每个 (钱包, 票) 一行事件）──
const st = new Map();
for (const e of U.events) {
    let o = st.get(e.w);
    if (!o) { o = { n: 0, active: 0, holds: [], cleared: 0, withHold: 0, ages: [], buyBn: 0 }; st.set(e.w, o); }
    o.n++; o.buyBn += e.buyBn || 0;
    if (U.tokens[e.a] && U.tokens[e.a].active) o.active++;
    if (e.holdSec != null) { o.holds.push(e.holdSec); o.withHold++; if (e.cleared) o.cleared++; }
    if (e.age != null) o.ages.push(e.age);
}
// ── 做市买点战绩（去重：金狗 190 与 w2 / w3 重叠的同票同 fire 时刻只算一次）──
const mm = new Map();
{
    const all = R.rounds.filter((r) => r.type === L.MM_TYPE && r.fire && r.fire.p && r.famN > 0);
    const seen = new Set(), kept = [];
    for (const r of [...all].sort((x, y) => (x.win === 'gd190') - (y.win === 'gd190'))) { const k = `${r.a}|${r.fire.t}`; if (seen.has(k)) continue; seen.add(k); kept.push(r); }
    for (const r of kept) for (const z of r.fam) {
        let o = mm.get(z.w); if (!o) { o = { rounds: 0, wins: 0, pnl: 0 }; mm.set(z.w, o); }
        o.rounds++; if (r.profitable) o.wins++; o.pnl += r.pnl || 0;
    }
}
const fx = (x, n) => (x == null || !Number.isFinite(x) ? null : Math.round(x * Math.pow(10, n)) / Math.pow(10, n));
const wallets = roster.wallets.map((w) => String(w).toLowerCase());
const behavior = {}, notes = {};
for (const w of wallets) {
    const prev = ((roster.behaviorNotes || {})[w]) || null;
    if (prev && prev.manual === true && typeof (roster.behavior || {})[w] === 'string') {   // 手工钉死的条目原样保留
        behavior[w] = roster.behavior[w]; notes[w] = prev; continue;
    }
    const o = st.get(w) || { n: 0, active: 0, holds: [], cleared: 0, withHold: 0, ages: [], buyBn: 0 };
    const holdM = o.holds.length ? L.median(o.holds) : null;
    const clearedPct = o.n ? o.cleared / o.n * 100 : 0;
    const g = groupOf(o.n, holdM, clearedPct);
    const m = mm.get(w) || { rounds: 0, wins: 0, pnl: 0 };
    const p = prof[Object.keys(prof).find((a) => a.toLowerCase() === w) || w] || {};
    behavior[w] = g;
    notes[w] = {
        group: g, groupLabel: TAXONOMY[g].label,
        twitter: p.twitterUsername ? `@${p.twitterUsername}` : null, twitterName: p.twitterName || null,
        tokens: o.n, activeTokens: o.active, buyBnb: fx(o.buyBn, 2),
        holdMedianSec: holdM == null ? null : Math.round(holdM), clearedPct: fx(clearedPct, 0),
        firstBuyAgeMedianSec: o.ages.length ? Math.round(L.median(o.ages)) : null,
        mmRounds: m.rounds, mmWins: m.wins, mmPnlBnb: fx(m.pnl, 4),
    };
}
// 自检：behavior 的键 = wallets（小写）全集；每个分组 id 都在定义里
for (const w of wallets) { if (!behavior[w]) throw new Error(`钱包 ${w} 没有分组`); if (!TAXONOMY[behavior[w]]) throw new Error(`钱包 ${w} 的分组 ${behavior[w]} 不在定义里`); }
for (const k of Object.keys(roster.behavior || {})) if (!wallets.includes(k)) throw new Error(`名单 behavior 段有不在 wallets 里的钱包 ${k}`);

const snapshot = { source: 'scripts/famous-quality-study/01-universe.cjs + 02-rounds.cjs（182 四窗回测装载缓存）', windows: Object.keys(U.wins).join(' / '), range: 'w1 ~ w4（2026-12-05 ~ 2026-12-14）',
    events: U.events.length, tokens: Object.keys(U.tokens).length, builtAt: new Date().toISOString().slice(0, 10) };
const next = { version: (roster.version || 0) + 1, note: roster.note, wallets: roster.wallets, behaviorTaxonomy: TAXONOMY, behaviorSnapshot: snapshot, behavior, behaviorNotes: notes };
next.note = `${roster.note}；2026-12-15 v${next.version} 行为分组备注（T320，用户「先在 famous 名单中加入备注，然后完成各个类型 famous 命中的因子」）：wallets 不动，新增 behaviorTaxonomy / behaviorSnapshot / behavior / behaviorNotes 四段——按四窗全市场行为习惯给每个钱包打分组（极短收割 scalper / 中短波段 swing / 长持 holder / 快进不清仓 partial / 样本不足 unknown；规则见 behaviorTaxonomy），FA 的分组命中因子 famous<Scalper|Swing|Holder|Partial>{BuyN,BuyBnb,HoldSharePct,SinceBuySec} 只读 behavior 段；生成脚本 scripts/famous-quality-study/13-build-behavior-roster.cjs（重跑整表重算，behaviorNotes 里 manual:true 的条目保留；--check 只比对），分组改判由用户裁定。`;

// ── 报告 ──
const cnt = {}; for (const g of Object.values(behavior)) cnt[g] = (cnt[g] || 0) + 1;
console.log(`famous 名单 ${wallets.length} 址（v${roster.version} → v${next.version}）｜分组：${Object.keys(TAXONOMY).map((g) => `${TAXONOMY[g].label} ${cnt[g] || 0}`).join(' / ')}｜快照 ${snapshot.range}：事件 ${snapshot.events} / 票 ${snapshot.tokens}`);
console.log('\n分组       推特名                         粉丝    四窗票数 活跃  持有中位s 清仓%  首买票龄中位s 买额B   | 做市买点前在场: 回合 胜 ΣPnL(B)');
const fan = (w) => ((prof[Object.keys(prof).find((a) => a.toLowerCase() === w) || w]) || {}).twitterFans;
const rows = wallets.map((w) => ({ w, n: notes[w] })).sort((a, b) => (Object.keys(TAXONOMY).indexOf(behavior[a.w]) - Object.keys(TAXONOMY).indexOf(behavior[b.w])) || ((b.n.tokens || 0) - (a.n.tokens || 0)));
for (const { w, n } of rows) console.log(`${TAXONOMY[behavior[w]].label.padEnd(8)} ${(n.twitter || (n.twitterName ? '' : '（无推特）')).padEnd(28)} ${String(fan(w) == null ? '—' : fan(w)).padStart(6)} ${String(n.tokens == null ? '—' : n.tokens).padStart(8)} ${String(n.activeTokens == null ? '—' : n.activeTokens).padStart(4)} ${String(n.holdMedianSec == null ? '从不清仓' : n.holdMedianSec).padStart(8)} ${String(n.clearedPct == null ? '—' : n.clearedPct).padStart(5)} ${String(n.firstBuyAgeMedianSec == null ? '—' : n.firstBuyAgeMedianSec).padStart(12)} ${String(n.buyBnb == null ? '—' : n.buyBnb).padStart(8)} | ${String(n.mmRounds == null ? '—' : n.mmRounds).padStart(4)} ${String(n.mmWins == null ? '—' : n.mmWins).padStart(3)} ${(n.mmPnlBnb == null ? '—' : L.sgn(n.mmPnlBnb, 3)).padStart(9)}`);

if (CHECK) {
    const cur = roster.behavior || {};
    const diff = wallets.filter((w) => cur[w] !== behavior[w]);
    console.log(`\n--check：${diff.length ? `分组漂移 ${diff.length} 址：${diff.map((w) => `${L.short(w)} ${cur[w]}→${behavior[w]}`).join('；')}` : 'behavior 段与重算一致'}`);
    process.exit(diff.length ? 1 : 0);
}
if (DRY) { console.log('\n--dry：未写名单'); process.exit(0); }
const tmp = ROSTER + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
fs.renameSync(tmp, ROSTER);
JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
console.log(`\n已写入 ${path.relative(L.ROOT, ROSTER)}（v${next.version}；wallets ${next.wallets.length} 址未动）`);
