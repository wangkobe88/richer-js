#!/usr/bin/env node
/**
 * 课题一·底表：四个时间窗全市场票上，famous 名单钱包的逐票参与事件（182 跑，零 DB）。
 *
 * 产出 logs/famous-study/universe.json：
 *   events[]  每个 (famous 钱包, 票) 一行——首买时刻 / 首买价 / 买卖额 / 持有时长 / 是否清仓 /
 *             首买之后 1m / 5m / 15m / 60m 的币价路径（相对首买价）/ 钱包自己在这票上的收益率
 *   tokens{}  有 famous 买过的票的概况（创建时刻 / 是否活跃票 / 开盘后 10m / 30m 最高价 / 末价）
 * 用法：node scripts/famous-quality-study/01-universe.cjs [--only w1]
 */
'use strict';
const L = require('./lib.cjs');

const HORIZONS = [[60, 'r1m', 'up1m'], [300, 'r5m', 'up5m'], [900, 'r15m', 'up15m'], [3600, 'r60m', 'up60m']];
const ACTIVE_LINE = 2.5;   // 活跃票：创建后 120 秒内非尘买入 ≥2.5 B（与 T313 续十二 全市场底率同口径）

function analyzeToken(a, tl, win, acc) {
    const { T, rel, fam, t0 } = tl;
    if (!fam.size || !rel.length) return;
    let act = 0;
    for (const k of T) { if (k.t > t0 + 120000) break; if (k.buy) act += k.bn; }
    const active = act >= ACTIVE_LINE;
    const launchP = rel[0].p;
    const last = rel[rel.length - 1];
    const ath10 = L.maxRelBetween(tl, t0 - 1, t0 + 600000), ath30 = L.maxRelBetween(tl, t0 - 1, t0 + 1800000);
    let famBuyBn = 0, nBuyers = 0, firstFb = null;
    const recs = [];
    for (const [w, evts] of fam) {
        const fbI = evts.findIndex((e) => e.buy);
        if (fbI < 0) { acc.sellOnly++; continue; }
        const fb = evts[fbI];
        const st = L.walletStateAtTime(evts, Infinity);
        const sells = evts.filter((e) => !e.buy);
        const lastSellT = sells.length ? sells[sells.length - 1].t : null;
        const p0 = fb.p > 0 ? fb.p : null;
        const rec = {
            w, a, win, t0, fb: fb.t, age: (fb.t - t0) / 1000, p0, plat: T[fb.i].plat,
            nB: evts.filter((e) => e.buy).length, nS: sells.length,
            buyBn: st.buyBn, buyTk: st.buyTk, sellBn: st.sellBn, sellTk: st.sellTk, netTkEnd: st.netTk, peakTk: st.peakTk, peakCost: st.peak,
            lastSellT, holdSec: lastSellT != null ? (lastSellT - fb.t) / 1000 : null,
            cleared: st.buyTk > 0 ? st.sellTk >= st.buyTk * 0.95 : null,
        };
        if (p0) {
            rec.entryVsLaunch = p0 / launchP - 1;
            for (const [h, rk, uk] of HORIZONS) {
                const pr = L.firstRelAfter(tl, fb.t + h * 1000);
                rec[rk] = pr ? pr / p0 - 1 : null;
                const mx = L.maxRelBetween(tl, fb.t, fb.t + h * 1000);
                rec[uk] = mx ? mx / p0 - 1 : null;
            }
            // 钱包自己的收益率（池内可见成交）：+5m 按市价 / 票的末笔按市价
            const s5 = L.walletStateAtTime(evts, fb.t + 300000), p5 = L.lastRelAt(tl, fb.t + 300000);
            rec.own5m = s5 && s5.buyBn > 0 && p5 ? (s5.sellBn + s5.netTk * p5) / s5.buyBn - 1 : null;
            rec.ownEnd = st.buyBn > 0 ? (st.sellBn + st.netTk * last.p) / st.buyBn - 1 : null;
            rec.realizedEnd = st.buyBn > 0 ? (st.sellBn - st.avgCost * Math.min(st.sellTk, st.buyTk)) / st.buyBn : null;
        }
        recs.push(rec);
        famBuyBn += st.buyBn; nBuyers++;
        if (firstFb == null || fb.t < firstFb) firstFb = fb.t;
    }
    if (active) acc.activeFamous++;
    acc.tokens[a] = { sym: null, win, t0, active, actBnb120s: act, launchP, lastT: last.t, lastP: last.p, nTicks: T.length,
        ath10: ath10 ? ath10 / launchP - 1 : null, ath30: ath30 ? ath30 / launchP - 1 : null, endVsLaunch: last.p / launchP - 1,
        nFam: nBuyers, famBuyBn, firstFb, firstFbAge: firstFb != null ? (firstFb - t0) / 1000 : null };
    acc.events.push(...recs);
}

(async () => {
    const t1 = Date.now();
    const acc = { events: [], tokens: {}, sellOnly: 0, activeFamous: 0 };
    const wins = {};
    const only = (process.argv.indexOf('--only') >= 0) ? process.argv[process.argv.indexOf('--only') + 1] : null;
    for (const win of Object.keys(L.WINDOWS)) {
        if (only && win !== only) continue;
        const { by, n } = await L.loadWindowRows(win, null);
        let nTok = 0, nActive = 0, nFamTok = 0, nActFam = 0;
        for (const [a, rows] of by) {
            const tl = L.buildTimeline(a, rows);
            if (!tl.T.length) continue;
            nTok++;
            const active = (function () { let s = 0; for (const k of tl.T) { if (k.t > tl.t0 + 120000) break; if (k.buy) s += k.bn; } return s >= ACTIVE_LINE; })();
            if (active) nActive++;
            if (!tl.fam.size) continue;
            nFamTok++;
            const before = Object.keys(acc.tokens).length;
            analyzeToken(a, tl, win, acc);
            if (Object.keys(acc.tokens).length > before && acc.tokens[a].active) nActFam++;
        }
        wins[win] = { rows: n, tokens: nTok, active: nActive, famousTouched: nFamTok, activeFamousTouched: nActFam };
        console.log(`[universe] ${win}: ${n} 行 / ${nTok} 票 / 活跃票 ${nActive} / famous 买过 ${nFamTok}（其中活跃 ${nActFam}）/ 事件累计 ${acc.events.length}  (${((Date.now() - t1) / 1000).toFixed(0)}s)`);
    }
    const f = L.saveJson('universe.json', { famousVersion: L.FAMOUS_VERSION, nFamous: L.FAMOUS.size, generatedAt: new Date().toISOString(), wins, sellOnly: acc.sellOnly, events: acc.events, tokens: acc.tokens });
    console.log(`[universe]写出 ${f}：事件 ${acc.events.length} / 票 ${Object.keys(acc.tokens).length} / 只卖不买的 (钱包,票) ${acc.sellOnly}`);
    // 钱包总表（全市场票；活跃票 = 创建后 120 秒内买入 ≥2.5B）
    const byW = new Map();
    for (const e of acc.events) {
        let r = byW.get(e.w); if (!r) { r = { w: e.w, n: 0, nAct: 0, buyBn: 0, hold: [], r5: [], up5: [], own5: [], ownEnd: [], cleared: 0, big: 0 }; byW.set(e.w, r); }
        r.n++; if (acc.tokens[e.a] && acc.tokens[e.a].active) r.nAct++;
        r.buyBn += e.buyBn; if (e.holdSec != null) r.hold.push(e.holdSec);
        if (e.r5m != null) r.r5.push(e.r5m); if (e.up5m != null) r.up5.push(e.up5m); if (e.own5m != null) r.own5.push(e.own5m); if (e.ownEnd != null) r.ownEnd.push(e.ownEnd);
        if (e.cleared) r.cleared++; if (e.buyBn >= 0.09) r.big++;
    }
    const tab = [...byW.values()].sort((x, y) => y.n - x.n);
    console.log(`\n[wallet] 名单 ${L.FAMOUS.size} 址，四窗里有买入的 ${tab.length} 址`);
    console.log('钱包        票数 活跃票 买额B  清仓% 持有中位s | 币价+5m均  币价5m内≥+50%  钱包自己+5m均  钱包自己期末均');
    for (const r of tab.slice(0, 60)) {
        console.log(`${L.short(r.w)} ${String(r.n).padStart(4)} ${String(r.nAct).padStart(5)} ${r.buyBn.toFixed(1).padStart(7)} ${(r.cleared / r.n * 100).toFixed(0).padStart(4)}% ${String(Math.round(L.median(r.hold) ?? -1)).padStart(8)} | ${L.sgn(L.mean(r.r5) * 100, 1).padStart(9)}% ${(r.up5.filter((x) => x >= 0.5).length / Math.max(1, r.up5.length) * 100).toFixed(0).padStart(12)}% ${L.sgn(L.mean(r.own5) * 100, 1).padStart(12)}% ${L.sgn(L.mean(r.ownEnd) * 100, 1).padStart(12)}%`);
    }
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
