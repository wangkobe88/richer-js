#!/usr/bin/env node
/**
 * T313 续十三：成交买点「买之前的筹码留存」能不能当过滤口径（2026-12-10）。
 *
 * 起因：用户看 阿喵特拉斯 0x5b4c79aa354759a4f9e95d0a51bec01a8bfe7777（被「Famous 冷寂坑」腿买入）：「在流动性方面问题
 * 应该是比较大的，从形态上应该是一看就非做市币，你读读 ticks，看看有什么办法控住没有？（如果真实交易是盈利的也没关系）」。
 *
 * 数据 = 182 上 scripts/tmp-buy-retention.cjs 的输出（data/type-study/mm-rhythm/t35-buy-retention.jsonl）
 *      + scripts/tmp-famous-pit-buys.cjs 的输出（t34-famous-pit-buys.jsonl，取买点类型与票级盈亏）。
 * 每张成交票在「首笔买入前 3 秒」那一刻：之前买过 ≥0.03 B 的「像样买家」有多少、其中还持有的有多少；
 * 近 30 分钟单笔买过 ≥0.05 B 的钱包里已清仓的比例；触发前沉默时长；触发那一瞬的笔数 / 钱包数 / 同额并列组数。
 *
 * 用法：node scripts/mm-shape-study/t34-buy-retention-analyze.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, 'data', 'type-study', 'mm-rhythm');
const lines = (f, tag) => fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter((l) => l.startsWith(tag)).map((l) => JSON.parse(l.slice(tag.length)));
const NAME = { '948c3f27': 'w1', cfe0dae8: 'w2', '1d9e3dd9': '金狗集合', da5547de: '现行虚拟', a086efe1: '基线w1', '6900e5f5': '基线w2' };
const med = (a) => { const s = a.filter((v) => v != null && Number.isFinite(v)).sort((p, q) => p - q); if (!s.length) return NaN; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sgn = (x, n = 4) => (x >= 0 ? '+' : '') + (Number.isFinite(x) ? x.toFixed(n) : '—');
const pct = (n, d) => (d ? (100 * n / d).toFixed(0) + '%' : '—');
const CASE = '0x5b4c79aa354759a4f9e95d0a51bec01a8bfe7777';   // 阿喵特拉斯

// 拼接：留存特征 + 类型 + 盈亏
const buys = lines('t34-famous-pit-buys.jsonl', 'FPB=');
const rows = [];
for (const j of lines('t35-buy-retention.jsonl', 'BRT=')) {
    const b = buys.find((x) => x.exp === j.exp);
    const firstBuy = new Map();
    if (b) for (const r of b.rows) { if (!firstBuy.has(r.a) || String(r.at) < String(firstBuy.get(r.a).at)) firstBuy.set(r.a, r); }
    for (const t of j.tokens) {
        const r = firstBuy.get(t.a);
        rows.push({ ...t, exp: j.exp.slice(0, 8), win: NAME[j.exp.slice(0, 8)], type: r ? r.type : null, pnl: r ? r.pnl : null, leg: r ? r.leg : null });
    }
}
const main = rows.filter((x) => ['w1', 'w2', '金狗集合'].includes(x.win));

console.log('═══ 0. 样本 ═══');
console.log(`   主样本（同提交对照臂 w1 + w2 + 金狗集合）成交票 ${main.length} 张（缺类型 / 盈亏的 ${main.filter((x) => x.pnl == null).length} 张）；旁证（两窗 12-08 基线 + 现行虚拟）${rows.length - main.length} 张`);

// ── 1. 案源 ──
const c = main.find((x) => x.a === CASE);
console.log('\n═══ 1. 案源 阿喵特拉斯 买点前 3 秒那一刻 ═══');
if (c) console.log(`   ${c.win}｜类型 ${c.type}｜票龄 ${c.ageSec.toFixed(0)} 秒（${(c.ageSec / 3600).toFixed(1)} 小时）｜买之前：买入 ${c.sumBuy} B / 卖出 ${c.sumSell} B、买过的钱包 ${c.nBuyers} 个、仍持有 ${c.holders} 个`);
else console.log('   （主样本里没有这张票）');
const b2 = rows.filter((x) => x.a === CASE);
for (const x of b2) console.log(`   [${x.win}] 像样买家（累计买入 ≥0.03 B）${x.decent} 个 → 仍持有 ${x.decentHeld} 个（${x.decentRetW == null ? '-' : (100 * x.decentRetW).toFixed(0) + '%'}；按 token 量 ${x.decentRetTok == null ? '-' : (100 * x.decentRetTok).toFixed(0) + '%'}）｜近 30 分钟单笔 ≥0.05 B 的买家 ${x.recent30} 个、已清仓 ${x.recent30Out} 个｜触发前沉默 ${x.silenceSec == null ? '-' : x.silenceSec.toFixed(0)} 秒｜现价较首句 ${sgn(100 * x.curVsLaunch, 1)}%｜较买前最高 ${sgn(100 * x.fromPeak, 1)}%｜触发那一瞬 ${x.trigN} 笔 / ${x.trigWallets} 个钱包 / ${x.trigBnb} B，同额并列组 ${x.equalGroups}｜实际 ${sgn(x.pnl)}`);

// ── 2. 分年龄看：留存口径只对「不是刚出生」的票有意义 ──
const OLD_SEC = 120;
const old = main.filter((x) => x.ageSec != null && x.ageSec >= OLD_SEC);
const young = main.filter((x) => x.ageSec != null && x.ageSec < OLD_SEC);
console.log(`\n═══ 2. 按买点时的票龄：≥ ${OLD_SEC} 秒的 ${old.length} 张（Σ ${sgn(old.reduce((s, x) => s + (x.pnl || 0), 0))} B）｜< ${OLD_SEC} 秒的 ${young.length} 张（Σ ${sgn(young.reduce((s, x) => s + (x.pnl || 0), 0))} B）═══`);
const byType = {};
for (const x of old) { const k = x.type || '?'; if (!byType[k]) byType[k] = []; byType[k].push(x); }
console.log('   老票（≥120 秒）按类型：');
for (const [k, g] of Object.entries(byType).sort((p, q) => q[1].length - p[1].length)) console.log(`     ${k.padEnd(30)} ${String(g.length).padStart(3)} 张｜Σ ${sgn(g.reduce((s, x) => s + (x.pnl || 0), 0))} B｜票龄中位 ${(med(g.map((x) => x.ageSec)) / 60).toFixed(0)} 分钟`);

// ── 3. 留存分档 vs 盈亏 ──
const bucket = (x) => (x.decent < 5 ? '像样买家 < 5 个' : x.decentRetW >= 0.5 ? '留存 ≥ 50%' : x.decentRetW >= 0.25 ? '留存 25 ~ 50%' : x.decentRetW > 0 ? '留存 (0, 25%)' : '留存 = 0');
const ORDER = ['像样买家 < 5 个', '留存 ≥ 50%', '留存 25 ~ 50%', '留存 (0, 25%)', '留存 = 0'];
function retentionTable(title, g) {
    console.log(`\n═══ ${title}（${g.length} 张）═══`);
    console.log('   买之前的像样买家留存｜票数（w1 / w2 / 集合）｜Σ 盈亏｜盈 / 亏｜盈亏中位');
    for (const bk of ORDER) {
        const s = g.filter((x) => bucket(x) === bk);
        if (!s.length) continue;
        console.log(`   ${bk.padEnd(12)}｜${String(s.length).padStart(3)}（${s.filter((x) => x.win === 'w1').length} / ${s.filter((x) => x.win === 'w2').length} / ${s.filter((x) => x.win === '金狗集合').length}）｜${sgn(s.reduce((p, x) => p + (x.pnl || 0), 0)).padStart(9)} B｜${s.filter((x) => x.pnl > 0).length} / ${s.filter((x) => x.pnl < 0).length}｜${sgn(med(s.map((x) => x.pnl)))} B`);
    }
}
retentionTable('3a. 老票（票龄 ≥ 120 秒）', old);
retentionTable('3b. 新票（票龄 < 120 秒）', young);

// ── 4. 近 30 分钟大单买家已清仓 ──
console.log('\n═══ 4. 近 30 分钟单笔买过 ≥ 0.05 B 的钱包：到买点时已清仓的比例（全部成交票）═══');
for (const [name, f] of [['近 30 分钟没有这样的买家', (x) => x.recent30 === 0], ['有，全部已清仓', (x) => x.recent30 > 0 && x.recent30Out === x.recent30], ['有，部分清仓', (x) => x.recent30 > 0 && x.recent30Out > 0 && x.recent30Out < x.recent30], ['有，都还拿着', (x) => x.recent30 > 0 && x.recent30Out === 0]]) {
    const g = main.filter(f);
    if (!g.length) continue;
    console.log(`   ${name.padEnd(14)}｜${String(g.length).padStart(3)} 张｜Σ ${sgn(g.reduce((p, x) => p + (x.pnl || 0), 0)).padStart(9)} B｜盈 ${g.filter((x) => x.pnl > 0).length} 亏 ${g.filter((x) => x.pnl < 0).length}`);
}

// ── 5. 老票逐张 ──
console.log('\n═══ 5. 老票（票龄 ≥ 120 秒）逐张，按「像样买家留存」升序 ═══');
console.log('   代号 | 地址 | 窗 | 类型 | 票龄 | 像样买家→仍持有（留存）| 近30分钟大单买家→已清仓 | 触发前沉默 | 买前买/卖 (B) | 触发那一瞬 笔/钱包/同额组 | 盈亏');
for (const x of old.slice().sort((p, q) => (p.decentRetW == null ? 9 : p.decentRetW) - (q.decentRetW == null ? 9 : q.decentRetW))) {
    console.log(`   ${String(x.sym).slice(0, 10).padEnd(10)} ${x.a}｜${x.win}｜${x.type}｜${(x.ageSec / 60).toFixed(0)} 分钟｜${x.decent} → ${x.decentHeld}（${x.decentRetW == null ? '-' : (100 * x.decentRetW).toFixed(0) + '%'}）｜${x.recent30} → ${x.recent30Out}｜${x.silenceSec == null ? '-' : x.silenceSec.toFixed(0)}s｜${x.sumBuy} / ${x.sumSell}｜${x.trigN} / ${x.trigWallets} / ${x.equalGroups}｜${sgn(x.pnl)}${x.a === CASE ? ' ★案源' : ''}`);
}

// ── 6. 规则各条线：买之前累计买入 ≥ N B 的钱包里，到买点仍持有的占比 < X% ──
console.log('\n═══ 6. 规则「前期买家已跑光」各条线（主样本 256 张；Δ = 不买这些票的盈亏变化 = 它们盈亏之和取负）═══');
console.log('   像样买家门槛 N ｜ 留存线 X ｜ 命中票数 ｜ Δ（w1 / w2 / 集合）｜其中盈利票 ｜命中的票');
for (const N of [5, 10]) for (const X of [15, 20, 25, 30, 35, 40, 50]) {
    const g = main.filter((x) => x.decent >= N && x.decentRetW != null && x.decentRetW < X / 100);
    if (!g.length) { console.log(`   ≥ ${N} ｜ < ${X}% ｜ 0 张`); continue; }
    const w = (k) => g.filter((x) => x.win === k).reduce((p, x) => p + x.pnl, 0);
    const win = g.filter((x) => x.pnl > 1e-9);
    console.log(`   ≥ ${String(N).padStart(2)} ｜ < ${String(X).padStart(2)}% ｜ ${String(g.length).padStart(3)} 张 ｜ ${sgn(-g.reduce((p, x) => p + x.pnl, 0)).padStart(9)} B（${sgn(-w('w1'))} / ${sgn(-w('w2'))} / ${sgn(-w('金狗集合'))}）｜盈利票 ${win.length} 张 Σ ${sgn(win.reduce((p, x) => p + x.pnl, 0))}｜${g.map((x) => `${x.sym}(${x.type.replace('famous_', 'f_')} ${(100 * x.decentRetW).toFixed(0)}% ${sgn(x.pnl)})`).join('、')}`);
}

// ── 7. famous 坑一家的全部成交买点（六个实验，窗 × 票）──
const FAM = /^(famous_conviction_pit|famous_holder_cold_pit|famous_participation_pit)$/;
const fam = rows.filter((x) => FAM.test(x.type || ''));
console.log(`\n═══ 7. famous 坑一家（信念坑 / 冷寂坑 / 参与坑）的全部成交买点：六个实验共 ${fam.length} 条（窗 × 票）═══`);
console.log('   代号 | 地址 | 实验 | 类型 | 票龄 | 像样买家 → 仍持有（留存）| 近 30 分钟大单买家 → 已清仓 | 触发前沉默 | 买前买 / 卖 (B) | 盈亏');
for (const x of fam.slice().sort((p, q) => p.decentRetW - q.decentRetW)) {
    console.log(`   ${String(x.sym).slice(0, 10).padEnd(10)} ${x.a}｜${x.win}｜${x.type.replace('famous_', '')}｜${(x.ageSec / 60).toFixed(0)} 分钟｜${x.decent} → ${x.decentHeld}（${(100 * x.decentRetW).toFixed(0)}%）｜${x.recent30} → ${x.recent30Out}｜${x.silenceSec.toFixed(0)}s｜${x.sumBuy} / ${x.sumSell}｜${sgn(x.pnl)}${x.a === CASE ? ' ★案源' : ''}`);
}
const famU = new Map();
for (const x of fam) if (!famU.has(x.type)) famU.set(x.type, { n: 0, pnl: 0, win: 0 });
for (const x of fam) { const o = famU.get(x.type); o.n++; o.pnl += x.pnl; if (x.pnl > 1e-9) o.win++; }
console.log('   小计：' + [...famU.entries()].map(([k, o]) => `${k} ${o.n} 条 Σ ${sgn(o.pnl)} B（盈利 ${o.win}）`).join('｜'));

