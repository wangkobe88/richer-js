#!/usr/bin/env node
/**
 * 课题四：「在价格最高点确定大户 / 早期买入大户 → 看他们的持仓比例随后降低到了多少」（182 跑，只读）。
 *
 * 用户提案（2026-12-15）：「我觉得可以在价格最高点确定哪些钱包是大户/早期买入大户，在那个时间点计算它们持仓比例，
 * 然后看看这个持仓比例在随后的ticks中降低到了多少，价格就基本无法回头。」
 *
 * 事前口径（lib.cjs PeakCohortTracker）：最高点 = 截至此刻的运行最高价；每创新高重新锚定（峰值时刻的大户名单与
 * 持仓基数随之重置）。D = 1 − 峰值大户此刻合计持仓 ÷ 峰值时刻合计持仓。
 *
 * 三层读数：
 *   P1 前提（全部 304 张我们成交过的票、全生命周期逐秒）：价格从峰值回落到同一幅度时，按「峰值大户此刻已卖掉多少」分桶
 *      → 之后回得来吗（回到峰值 90% / 80%）、之后 5 分钟的最高 / 最低价
 *   P2 卖出（我们持有的每个 FIFO 回合，首次触发即全卖 vs 实际）：回撤 ≥ x% ∧ 峰值大户卖掉 ≥ θ%
 *   P3 放行（被任何卖出过滤门拦下的卖信号）：拦下那一刻的峰值大户读数 × 反事实 r / Δ
 *
 * 三层表由本脚本直接打印；产物 logs/famous-study/pc.json（P1 分桶 / P2 逐规则触发明细 / P3 逐信号读数 / P4 买点读数）
 * 用法：node scripts/famous-quality-study/11-peak-cohort-exit.cjs
 */
'use strict';
const L = require('./lib.cjs');

const WINS = ['w1', 'w2', 'w3', 'w4', 'gd190'];
const DD_LEVELS = [0.15, 0.25, 0.40];
const HIGHS = [{ id: '回撤≥10%', x: 0.10 }, { id: '回撤≥20%', x: 0.20 }];
const CONDS = [
    { id: '（不看大户）', f: () => true },
    { id: '峰值大户[0.5B]卖掉≥50%', f: (r) => r.lines['0.5'].D >= 0.5 }, { id: '峰值大户[0.5B]卖掉≥70%', f: (r) => r.lines['0.5'].D >= 0.7 }, { id: '峰值大户[0.5B]卖掉≥90%', f: (r) => r.lines['0.5'].D >= 0.9 },
    { id: '峰值大户[1B]卖掉≥50%', f: (r) => r.lines['1'].D >= 0.5 }, { id: '峰值大户[1B]卖掉≥70%', f: (r) => r.lines['1'].D >= 0.7 }, { id: '峰值大户[1B]卖掉≥90%', f: (r) => r.lines['1'].D >= 0.9 },
    { id: '早期买入大户[0.5B]卖掉≥50%', f: (r) => r.lines['0.5'].De >= 0.5 }, { id: '早期买入大户[0.5B]卖掉≥70%', f: (r) => r.lines['0.5'].De >= 0.7 },
    { id: '最大持币者卖掉≥50%', f: (r) => r.top.top1.D >= 0.5 }, { id: '最大持币者卖掉≥80%', f: (r) => r.top.top1.D >= 0.8 },
    { id: '前三持币者卖掉≥50%', f: (r) => r.top.top3.D >= 0.5 }, { id: '前三持币者卖掉≥80%', f: (r) => r.top.top3.D >= 0.8 },
    { id: '峰值大户[占比≥3%]卖掉≥50%', f: (r) => r.share.s3.D >= 0.5 }, { id: '峰值大户[占比≥3%]卖掉≥70%', f: (r) => r.share.s3.D >= 0.7 },
    { id: '峰值大户[0.5B]持仓占比降到峰值的一半', f: (r) => r.lines['0.5'].S0 > 0 && r.lines['0.5'].S / r.lines['0.5'].S0 <= 0.5 },
];
const RULES = [];
for (const h of HIGHS) for (const c of CONDS) RULES.push({ id: `${h.id} ∧ ${c.id}`, h, c, n: 0, sum: 0, better: 0, worse: 0, byWin: {}, trig: [] });

// P1 分桶定义
const D_BUCKETS = [
    { key: 'D05', get: (s) => (s.r.lines['0.5'].D == null ? null : s.r.lines['0.5'].D), name: '峰值大户[0.5B]已卖掉' },
    { key: 'D1', get: (s) => (s.r.lines['1'].D == null ? null : s.r.lines['1'].D), name: '峰值大户[1B]已卖掉' },
    { key: 'De05', get: (s) => s.r.lines['0.5'].De, name: '早期买入大户[0.5B]已卖掉' },
    { key: 'Dtop1', get: (s) => s.r.top.top1.D, name: '最大持币者已卖掉' },
    { key: 'Dtop3', get: (s) => s.r.top.top3.D, name: '前三持币者已卖掉' },
    { key: 'Sratio', get: (s) => (s.r.lines['0.5'].S0 > 0 ? s.r.lines['0.5'].S / s.r.lines['0.5'].S0 : null), name: '峰值大户[0.5B]持仓占比 ÷ 峰值时刻', inv: true },
];
// 区间两端开边（持仓占比比值可 >1——大户又买回了；全程口径的 D 理论上 ≥0）
const RANGES = (inv) => (inv
    ? [[0.8, Infinity, '仍 ≥80%'], [0.5, 0.8, '50 ~ 80%'], [0.2, 0.5, '20 ~ 50%'], [-Infinity, 0.2, '< 20%']]
    : [[-Infinity, 0.2, '< 20%'], [0.2, 0.5, '20 ~ 50%'], [0.5, 0.8, '50 ~ 80%'], [0.8, Infinity, '≥ 80%']]);

(async () => {
    const db = L.getDb();
    const exps = {};
    for (const win of WINS) {
        const id = L.BASELINES[win];
        const trades = await L.fetchAll((c) => c.from('trades').select('*').eq('experiment_id', id));
        const buySigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,created_at,metadata').eq('experiment_id', id).eq('signal_type', 'BUY').eq('executed', true));
        const sellSigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', id).eq('signal_type', 'SELL'));
        exps[win] = { id, trades, buySigs, sellSigs };
    }
    const overlap = new Set();
    for (const win of ['w2', 'w3']) for (const t of exps[win].trades) overlap.add(String(t.token_address).toLowerCase());
    for (const win of ['w2', 'w3']) for (const s of exps[win].sellSigs) overlap.add(String(s.token_address).toLowerCase());
    const keptToken = (win, a) => win !== 'gd190' || !overlap.has(a);

    const units = new Map(); const need = new Set();
    for (const win of WINS) {
        const x = exps[win]; const okT = x.trades.filter(L.engineOk);
        const sigById = new Map(x.buySigs.map((s) => [s.id, s]));
        const byTok = new Map();
        for (const t of okT) { const a = String(t.token_address).toLowerCase(); if (!keptToken(win, a)) continue; if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
        for (const [a, rows] of byTok) {
            need.add(a);
            if (!units.has(a)) units.set(a, { sym: rows[0].token_symbol, rounds: [], blocked: [] });
            const u = units.get(a);
            for (const r of L.roundsOf(rows).rounds) {
                const sg = r.buy.signal_id ? sigById.get(r.buy.signal_id) : null;
                const N = sg ? Number(((sg.metadata || {}).trendFactors || {}).sinceLaunchTrades) : NaN;
                u.rounds.push({ win, cost: r.cost, tokens: r.tokens, pnl: r.pnl, roi: r.roiPct, type: ((sg && sg.metadata && sg.metadata.pointType) || {}).type || 'unknown', sells: r.sells.map((z) => ({ at: Date.parse(z.trade.created_at), tokens: z.tokens, bnb: z.bnb })),
                    N: Number.isInteger(N) && N >= 1 ? N : null, unit: Number(r.buy.unit_price), buyAt: Date.parse(r.buy.created_at) });
            }
        }
        for (const s of x.sellSigs) {
            const a = String(s.token_address).toLowerCase(); if (!keptToken(win, a)) continue;
            const m = s.metadata || {}; const rows = (m.sellGateLayer || {}).rows || [];
            const blocked = rows.filter((g) => g.blocked).map((g) => g.id);
            if (!blocked.length) continue;
            need.add(a);
            if (!units.has(a)) units.set(a, { sym: s.token_symbol, rounds: [], blocked: [] });
            units.get(a).blocked.push({ win, a, sym: s.token_symbol, T: Date.parse(s.created_at), Tiso: s.created_at, legName: m.strategyName || null, type: (m.sellPointType || {}).type || null,
                cap: ((m.sellPointType || {}).snapshot || {}).marketCap ?? null, price: m.price, profit: m.profitPercent, gates: blocked,
                trades: okT.filter((t) => String(t.token_address).toLowerCase() === a) });
        }
    }
    const tl = await L.loadTimelines(need);
    const nRounds = [...units.values()].reduce((s, u) => s + u.rounds.length, 0), nBlocked = [...units.values()].reduce((s, u) => s + u.blocked.length, 0);
    console.log(`[load] 需要票 ${need.size}（缓存命中 ${tl.size}）｜研究回合 ${nRounds}｜被任一门拦下的卖信号（去重后）${nBlocked}`);

    // ── P1 累加器 ──
    const P1 = {};   // level → bucketKey → range → {n, back90, back80, up300:[], dn300:[], dn300_20, r300:[], tok:Set}
    for (const lv of DD_LEVELS) { P1[String(lv)] = {}; for (const b of D_BUCKETS) { P1[String(lv)][b.key] = {}; for (const [lo, hi, nm] of RANGES(b.inv)) P1[String(lv)][b.key][nm] = { n: 0, back90: 0, back80: 0, up300: [], dn300: [], dn300_20: 0, r300: [], tok: new Set() }; P1[String(lv)][b.key]['无（峰值时刻没有这类大户）'] = { n: 0, back90: 0, back80: 0, up300: [], dn300: [], dn300_20: 0, r300: [], tok: new Set() }; } }
    const P3 = [];
    // ── P4：买点那一刻的峰值大户读数 × 回合盈亏（这个状态更多是「买的时候就已经这样」——看它是不是买点过滤）──
    const typeGroup = (t) => (t === 'market_maker_regular_pit' ? '做市(普通做市币)' : /reentry/.test(String(t)) ? '回补类' : /steady_trend_climb|smart_money_trend_climb|suspected_weak_zhuang|strongbacker_solo_dance/.test(String(t)) ? '持续上涨家族' : /pit/.test(String(t)) ? '坑类' : '其它:' + t);
    const DB4 = [['无', (D) => D == null], ['<20%', (D) => D != null && D < 0.2], ['20~50%', (D) => D >= 0.2 && D < 0.5], ['50~80%', (D) => D >= 0.5 && D < 0.8], ['≥80%', (D) => D >= 0.8]];
    const P4 = new Map();   // group → bucket → {n, w, pnl, cost}
    const p4add = (gname, bname, r) => { if (!P4.has(gname)) P4.set(gname, {}); const G = P4.get(gname); if (!G[bname]) G[bname] = { n: 0, w: 0, pnl: 0, cost: 0 }; const A = G[bname]; A.n++; A.w += r.pnl > 1e-9 ? 1 : 0; A.pnl += r.pnl; A.cost += r.cost; };
    let nEpisodes = 0, nSamples = 0, noFire = 0;
    const stat = (arr) => { arr.push; return arr; };

    for (const [a, u] of units) {
        const t = tl.get(a);
        if (!t || !t.T.length) continue;
        const tr = new L.PeakCohortTracker({ lines: [0.5, 1.0], shareLines: [0.03], topKs: [1, 3] });
        const wantSec = new Set(u.blocked.map((b) => b.T - (b.T % 1000)));
        const fireIdx = new Map(); for (const r of u.rounds) if (r.N && r.N >= 1 && r.N <= t.T.length) fireIdx.set(r.N - 1, r);
        const secSnaps = new Map(); const samples = []; const fireRead = new Map();
        let lastOk = null, curSec = null, curP = null;
        const finalize = () => { if (curSec == null || !(curP > 0)) return; const r = tr.sample(curSec, curP); if (r) samples.push({ sec: curSec, P: curP, r }); };
        for (let i = 0; i < t.T.length; i++) {
            const k = t.T[i];
            if (curSec != null && k.t > curSec) { finalize(); curSec = k.t; }
            if (curSec == null) curSec = k.t;
            tr.apply(k.t, k.w, k.buy, k.tk, k.bn, k.p > 0 ? k.p : (lastOk || 0));
            if (k.ok) lastOk = k.p; curP = lastOk;
            if (wantSec.has(k.t) && lastOk) { if (!secSnaps.has(k.t)) secSnaps.set(k.t, []); secSnaps.get(k.t).push({ i, P: lastOk, r: tr.sample(k.t, lastOk) }); }
            if (fireIdx.has(i) && lastOk) fireRead.set(fireIdx.get(i), { P: lastOk, r: tr.sample(k.t, lastOk) });
        }
        finalize();
        nSamples += samples.length;

        // ── P1：按锚（peakAt）切段；每段第一次回落到 L 时取读数 ──
        const sufMax = new Array(samples.length);
        for (let i = samples.length - 1; i >= 0; i--) sufMax[i] = i === samples.length - 1 ? samples[i].P : Math.max(samples[i].P, sufMax[i + 1]);
        const seenLv = new Set();
        for (let j = 0; j < samples.length; j++) {
            const s = samples[j];
            if (j > 0 && samples[j - 1].r.peakAt === s.r.peakAt) continue;    // 段首（锚那一秒）
            nEpisodes++;
            const lvSeen = new Set();
            for (let m = j + 1; m < samples.length && samples[m].r.peakAt === s.r.peakAt; m++) {
                const e = samples[m];
                for (const lv of DD_LEVELS) {
                    if (e.r.dd < lv) continue;
                    if (lvSeen.has(lv)) continue; lvSeen.add(lv);
                    // 结局
                    const back90 = sufMax[m] >= 0.9 * e.r.peak, back80 = sufMax[m] >= 0.8 * e.r.peak;
                    let up300 = null, dn300 = null, r300 = null;
                    for (let q = m + 1; q < samples.length && samples[q].sec <= e.sec + 300000; q++) { const x = samples[q].P / e.P - 1; if (up300 == null || x > up300) up300 = x; if (dn300 == null || x < dn300) dn300 = x; }
                    for (let q = m + 1; q < samples.length; q++) { if (samples[q].sec >= e.sec + 300000) { r300 = samples[q].P / e.P - 1; break; } }
                    for (const b of D_BUCKETS) {
                        const v = b.get(e); let nm = '无（峰值时刻没有这类大户）';
                        if (v != null) { nm = null; for (const [lo, hi, nm2] of RANGES(b.inv)) if (v >= lo && v < hi) { nm = nm2; break; } if (nm == null) throw new Error(`分桶落空 ${b.key}=${v}`); }
                        const A = P1[String(lv)][b.key][nm];
                        A.n++; A.back90 += back90 ? 1 : 0; A.back80 += back80 ? 1 : 0;
                        if (up300 != null) { A.up300.push(up300); A.dn300.push(dn300); if (dn300 <= -0.2) A.dn300_20++; }
                        if (r300 != null) A.r300.push(r300);
                    }
                }
            }
        }

        // ── P3：被拦信号那一刻 ──
        for (const b of u.blocked) {
            const rec = { ...b }; delete rec.trades;
            let pick = null;
            const shots = secSnaps.get(b.T - (b.T % 1000)) || [];
            if (shots.length) { let best = null; for (const x of shots) { const q = t.T[x.i]; const d = q.usd != null && b.price > 0 ? Math.abs(q.usd / b.price - 1) : Infinity; if (!best || d < best.d) best = { ...x, d }; } pick = best; }
            else { for (const s of samples) { if (s.sec < b.T) pick = { P: s.P, r: s.r }; else break; } }
            if (!pick || !pick.r) continue;
            rec.P = pick.P; rec.read = pick.r;
            const T = b.T; let held = 0, tokAfter = 0, bnbAfter = 0;
            for (const x of b.trades) { const xt = Date.parse(x.created_at); if (L.isBuyTrade(x)) { if (xt < T) held += Number(x.output_amount || 0); } else if (xt >= T) { tokAfter += Number(x.input_amount || 0); bnbAfter += Number(x.output_amount || 0); } else held -= Number(x.input_amount || 0); }
            const last = t.rel.length ? t.rel[t.rel.length - 1] : null; const lastRatio = last && pick.P ? last.p / pick.P : 1;
            if (b.price > 0 && held > 0) { rec.d = held * b.price - bnbAfter - Math.max(0, held - tokAfter) * b.price * lastRatio; rec.r = tokAfter > 0 ? (bnbAfter / tokAfter) / b.price : lastRatio; }
            P3.push(rec);
        }

        // ── P4 ──
        for (const r of u.rounds) {
            const fr = fireRead.get(r); if (!fr || !fr.r) continue;
            const D = fr.r.lines['0.5'].D, gname = typeGroup(r.type);
            for (const [bn, bf] of DB4) if (bf(D)) { p4add('【全部买点】', bn, r); p4add(gname, bn, r); }
            if (D != null && D >= 0.8 && fr.r.dd >= 0.10) p4add('【全部买点】', '≥80% ∧ 买点距峰值回撤≥10%', r);
            if (D != null && D >= 0.8 && fr.r.dd < 0.10) p4add('【全部买点】', '≥80% ∧ 买点距峰值回撤<10%', r);
        }

        // ── P2：逐回合首次触发 ──
        const heldAt = (r, secEndMs) => r.tokens - r.sells.reduce((s, z) => s + (z.at <= secEndMs ? z.tokens : 0), 0);
        for (const r of u.rounds) {
            if (!r.N || r.N > t.T.length || !t.T[r.N - 1].ok) { noFire++; continue; }
            const pFire = t.T[r.N - 1].p;
            const endAt = r.sells.length ? r.sells[r.sells.length - 1].at : Infinity;
            const remaining = r.tokens - r.sells.reduce((s, z) => s + z.tokens, 0);
            const actual = r.sells.reduce((s, z) => s + z.bnb, 0) + remaining * r.unit;
            for (const s of samples) {
                if (s.sec + 999 < r.buyAt) continue; if (s.sec > endAt) break;
                const held = heldAt(r, s.sec + 999); if (held <= 1e-9) continue;
                const priceUSD = r.unit * s.P / pFire, pp = (s.P / pFire - 1) * 100;
                for (const rule of RULES) {
                    if (rule.done && rule.done.has(r)) continue;
                    if (s.r.dd < rule.h.x || !rule.c.f(s.r)) continue;
                    const soldAfter = r.sells.filter((z) => z.at >= s.sec);
                    const remAfter = held - soldAfter.reduce((q, z) => q + z.tokens, 0);
                    const d = held * priceUSD - soldAfter.reduce((q, z) => q + z.bnb, 0) - Math.max(0, remAfter) * r.unit;
                    if (!rule.done) rule.done = new Set();
                    rule.done.add(r);
                    rule.n++; rule.sum += d; if (d > 1e-9) rule.better++; else if (d < -1e-9) rule.worse++;
                    rule.byWin[r.win] = rule.byWin[r.win] || { n: 0, sum: 0 }; rule.byWin[r.win].n++; rule.byWin[r.win].sum += d;
                    rule.trig.push({ win: r.win, sym: u.sym, a: a.slice(0, 10), dt: Math.round((s.sec - r.buyAt) / 1000), pp: Math.round(pp), dd: Math.round(s.r.dd * 100), d: Math.round(d * 1e4) / 1e4, roi: Math.round(r.roi * 10) / 10, pnl: Math.round(r.pnl * 1e4) / 1e4,
                        heldRatio: Math.round(held / r.tokens * 100), D05: s.r.lines['0.5'].D == null ? null : Math.round(s.r.lines['0.5'].D * 100), n05: s.r.lines['0.5'].n });
                }
            }
        }
    }
    for (const rule of RULES) delete rule.done;
    const P4out = {}; for (const [gname, G] of P4) P4out[gname] = G;

    // ── 输出 ──
    const P1out = {};
    for (const lv of Object.keys(P1)) { P1out[lv] = {}; for (const bk of Object.keys(P1[lv])) { P1out[lv][bk] = {}; for (const nm of Object.keys(P1[lv][bk])) { const A = P1[lv][bk][nm]; P1out[lv][bk][nm] = { n: A.n, back90: A.back90, back80: A.back80, up300: L.median(A.up300), dn300: L.median(A.dn300), dn300_20: A.dn300_20, n300: A.up300.length, r300: L.median(A.r300) }; } } }
    const f = L.saveJson('pc.json', { generatedAt: new Date().toISOString(), meta: { tokens: units.size, nEpisodes, nSamples, noFire, rounds: nRounds }, p1: P1out, p2: RULES.map(({ h, c, ...rest }) => rest), p3: P3, p4: P4out });
    console.log(`[pc]写出 ${f}：票 ${units.size}｜逐秒样本 ${nSamples}｜峰值段 ${nEpisodes}｜fire tick 定位失败回合 ${noFire}｜规则 ${RULES.length}｜被拦信号 ${P3.length}`);

    const fx = (x, n = 4) => (x == null || !Number.isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(n === 4 ? 1 : 0) + '%');
    console.log('\n[P1] 前提：价格从峰值回落到 L 的那一刻，峰值大户已卖掉 X → 之后「回得来」吗（回到峰值 90% / 80%）｜之后 5 分钟最高 / 最低 / 5 分钟末');
    for (const lv of [0.25, 0.15, 0.40]) {
        console.log(`-- 回落 ≥${lv * 100}%`);
        for (const b of D_BUCKETS) {
            const cells = Object.entries(P1out[String(lv)][b.key]);
            console.log(`  ${b.name}${b.inv ? '（低=卖得多）' : ''}`);
            for (const [nm, A] of cells) console.log(`     ${nm.padEnd(16)} ${String(A.n).padStart(4)} 段｜回到峰值90%: ${(A.n ? A.back90 / A.n * 100 : 0).toFixed(0).padStart(3)}%  80%: ${(A.n ? A.back80 / A.n * 100 : 0).toFixed(0).padStart(3)}%｜5分钟最高 ${fx(A.up300).padStart(7)} 最低 ${fx(A.dn300).padStart(7)} 末 ${fx(A.r300).padStart(7)}｜再跌≥20%: ${A.n300 ? (A.dn300_20 / A.n300 * 100).toFixed(0) : '—'}%`);
        }
    }
    console.log('\n[P4] 买点那一刻「峰值大户[0.5B]已卖掉多少」× 买点类型 → 该回合盈亏（n / 盈利 / ΣPnL B / ROI）');
    for (const gname of ['【全部买点】', ...[...P4.keys()].filter((x) => x !== '【全部买点】').sort()]) {
        const G = P4.get(gname); if (!G) continue;
        console.log(`  ${gname}`);
        for (const bn of [...DB4.map((x) => x[0]), '≥80% ∧ 买点距峰值回撤≥10%', '≥80% ∧ 买点距峰值回撤<10%']) { const A = G[bn]; if (!A) continue; console.log(`     ${bn.padEnd(26)} ${String(A.n).padStart(4)} 回合 盈利 ${String(A.w).padStart(3)}｜ΣPnL ${L.sgn(A.pnl).padStart(8)} B｜ROI ${A.cost > 0 ? (A.pnl / A.cost * 100).toFixed(1) : '—'}%`); }
    }
    console.log('\n[P2] 持仓逐秒首次触发即全卖 vs 实际（去重后的全部 FIFO 回合）｜触发回合 / 变好 / 变差 / ΣΔ B｜分窗 ΣΔ —— 按 ΣΔ 从高到低');
    for (const rule of [...RULES].sort((x, y) => y.sum - x.sum)) console.log(`${rule.id.padEnd(40)} ${String(rule.n).padStart(4)} ${String(rule.better).padStart(3)} ${String(rule.worse).padStart(3)} ${L.sgn(rule.sum).padStart(9)}｜${WINS.map((w) => `${w}:${rule.byWin[w] ? rule.byWin[w].n + '/' + L.sgn(rule.byWin[w].sum, 2) : '0'}`).join(' ')}`);
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
