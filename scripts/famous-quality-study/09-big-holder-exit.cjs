#!/usr/bin/env node
/**
 * 课题三（T318 续候选）：价格高位时的「大户」+ 大户出逃 / 离场程度 → 放行卖出锁定 / 尽快卖出（182 跑，只读）。
 *
 * 用户提案（2026-12-15）：「除了 famous 以外，是否可以在价格处于高位的时候，确定一下哪些钱包是"大户"，如果这些
 * 大户开始跑了，或者离场的程度已经超过一个阈值，也可以放行不被 famous/聪明钱过滤卖出信号，甚至可以尽快卖出。」
 *
 * 口径（全部 as-of；大户 = 此刻持仓按现价折算 ≥ 线的钱包，不依赖名单；详见 lib.cjs BigHolderTracker）：
 *   lines[V]  全程离场程度（T318 同款算法换成全市场钱包）  recent[V] 近 5 分钟离场程度
 *   flow[V]   大户卖出流（近 30/60s）                      off       池外筹码卖出（近 60s）
 *
 * 两层读数：
 *   S1 放行（famous_hold / smart_hold 拦下的卖信号，去重）：拦下那一刻的大户读数 × 反事实 r / Δ——
 *      「大户已经跑了」的信号是不是「当时卖更好」
 *   S2 尽快卖出（我们持有的每个 FIFO 回合，逐秒走一遍，按首次触发起算）：高位 ∧ 大户出逃条件首次成立时全卖 vs 实际
 *
 * 产物 logs/famous-study/bh.json；本地报告 10-big-holder-exit-report.cjs
 * 用法：node scripts/famous-quality-study/09-big-holder-exit.cjs
 */
'use strict';
const L = require('./lib.cjs');
const fs = require('fs');
const path = require('path');

const WINS = ['w1', 'w2', 'w3', 'w4', 'gd190'];
const LINES = [0.3, 0.5, 1.0, 2.0];
const HIGHS = [
    { id: '浮盈≥30%', f: (x) => x.pp >= 30 }, { id: '浮盈≥50%', f: (x) => x.pp >= 50 }, { id: '浮盈≥100%', f: (x) => x.pp >= 100 },
    { id: '较发行价≥100%', f: (x) => x.cvL >= 100 },
    // 第二遍：不限浮盈 / 低位（看有没有「止损」型收益——大户在低位就跑该不该跟着走）
    { id: '不限浮盈', f: () => true }, { id: '浮盈0~30%', f: (x) => x.pp >= 0 && x.pp < 30 }, { id: '浮盈<0', f: (x) => x.pp < 0 },
];
const CONDS = [
    { id: '（无大户条件）', f: () => true },
    { id: '全程离场[0.5B]≥50%', f: (s) => s.lines['0.5'].exit >= 0.5 }, { id: '全程离场[0.5B]≥80%', f: (s) => s.lines['0.5'].exit >= 0.8 },
    { id: '全程离场[1B]≥50%', f: (s) => s.lines['1'].exit >= 0.5 }, { id: '全程离场[1B]≥80%', f: (s) => s.lines['1'].exit >= 0.8 },
    { id: '近5分钟离场[0.5B]≥50%', f: (s) => s.recent['0.5'].exit >= 0.5 }, { id: '近5分钟离场[0.5B]≥80%', f: (s) => s.recent['0.5'].exit >= 0.8 },
    { id: '近5分钟离场[1B]≥50%', f: (s) => s.recent['1'].exit >= 0.5 }, { id: '近5分钟离场[1B]≥80%', f: (s) => s.recent['1'].exit >= 0.8 },
    { id: '大户60s卖出[0.5B]≥0.5B', f: (s) => s.flow['0.5'].bnb60 >= 0.5 }, { id: '大户60s卖出[0.5B]≥1B', f: (s) => s.flow['0.5'].bnb60 >= 1 },
    { id: '大户60s卖出[1B]≥0.5B', f: (s) => s.flow['1'].bnb60 >= 0.5 }, { id: '大户60s卖出[1B]≥1B', f: (s) => s.flow['1'].bnb60 >= 1 },
    { id: '池外卖60s≥0.3B', f: (s) => s.off.bnb60 >= 0.3 },
    // 第二遍：按「占在场筹码比例」定义大户（s2 / s5 = ≥2% / ≥5%）
    { id: '近5分钟离场[占比≥2%]≥50%', f: (s) => s.recent.s2.exit >= 0.5 }, { id: '近5分钟离场[占比≥2%]≥80%', f: (s) => s.recent.s2.exit >= 0.8 },
    { id: '近5分钟离场[占比≥5%]≥50%', f: (s) => s.recent.s5.exit >= 0.5 }, { id: '近5分钟离场[占比≥5%]≥80%', f: (s) => s.recent.s5.exit >= 0.8 },
    { id: '大户60s卖出[占比≥2%]≥0.5B', f: (s) => s.flow.s2.bnb60 >= 0.5 }, { id: '大户60s卖出[占比≥2%]≥1B', f: (s) => s.flow.s2.bnb60 >= 1 },
    { id: '大户60s卖出[占比≥5%]≥0.5B', f: (s) => s.flow.s5.bnb60 >= 0.5 }, { id: '大户60s卖出[占比≥5%]≥1B', f: (s) => s.flow.s5.bnb60 >= 1 },
];
const RULES = [];
for (const h of HIGHS) for (const c of CONDS) RULES.push({ id: `${h.id} ∧ ${c.id}`, h, c, n: 0, sum: 0, better: 0, worse: 0, byWin: {}, trig: [] });

(async () => {
    const db = L.getDb();
    const exps = {};
    for (const win of WINS) {
        const id = L.BASELINES[win];
        const exp = (await db.from('experiments').select('experiment_name').eq('id', id).maybeSingle()).data;
        const trades = await L.fetchAll((c) => c.from('trades').select('*').eq('experiment_id', id));
        const buySigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,created_at,metadata').eq('experiment_id', id).eq('signal_type', 'BUY').eq('executed', true));
        const sellSigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', id).eq('signal_type', 'SELL'));
        exps[win] = { id, name: exp.experiment_name, trades, buySigs, sellSigs };
    }
    // 去重：金狗 190 集合与 w2 / w3 时间窗重叠——同票在 w2 / w3 出现过的，金狗那一侧整体丢弃
    const overlap = new Set();
    for (const win of ['w2', 'w3']) for (const t of exps[win].trades) overlap.add(String(t.token_address).toLowerCase());
    for (const win of ['w2', 'w3']) for (const s of exps[win].sellSigs) overlap.add(String(s.token_address).toLowerCase());
    const keptToken = (win, a) => win !== 'gd190' || !overlap.has(a);
    console.log(`[load] ${WINS.map((w) => `${w} 成交 ${exps[w].trades.length}`).join('｜')}｜金狗 190 与 w2/w3 重叠票 ${overlap.size}（金狗侧丢弃）`);

    // 研究单元：每（实验, 票）的 FIFO 回合 + 被拦卖信号
    const units = new Map(); // token → { rounds: [], blocked: [] }
    const need = new Set();
    for (const win of WINS) {
        const x = exps[win];
        const okT = x.trades.filter(L.engineOk);
        const sigById = new Map(x.buySigs.map((s) => [s.id, s]));
        const byTok = new Map();
        for (const t of okT) { const a = String(t.token_address).toLowerCase(); if (!keptToken(win, a)) continue; if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
        for (const [a, rows] of byTok) {
            need.add(a);
            if (!units.has(a)) units.set(a, { sym: rows[0].token_symbol, rounds: [], blocked: [] });
            const u = units.get(a);
            const rr = L.roundsOf(rows);
            for (const r of rr.rounds) {
                const sg = r.buy.signal_id ? sigById.get(r.buy.signal_id) : null;
                const N = sg ? Number(((sg.metadata || {}).trendFactors || {}).sinceLaunchTrades) : NaN;
                u.rounds.push({ win, buy: r.buy, cost: r.cost, tokens: r.tokens, pnl: r.pnl, roi: r.roiPct, sells: r.sells.map((z) => ({ at: Date.parse(z.trade.created_at), tokens: z.tokens, bnb: z.bnb })),
                    N: Number.isInteger(N) && N >= 1 ? N : null, unit: Number(r.buy.unit_price), buyAt: Date.parse(r.buy.created_at) });
            }
        }
        for (const s of x.sellSigs) {
            const a = String(s.token_address).toLowerCase();
            if (!keptToken(win, a)) continue;
            const m = s.metadata || {};
            const rows = (m.sellGateLayer || {}).rows || [];
            const fh = rows.find((g) => g.id === 'famous_hold'), sh = rows.find((g) => g.id === 'smart_hold');
            if (!(fh && fh.blocked) && !(sh && sh.blocked)) continue;
            need.add(a);
            if (!units.has(a)) units.set(a, { sym: s.token_symbol, rounds: [], blocked: [] });
            const others = rows.filter((g) => g.blocked && g.id !== 'famous_hold' && g.id !== 'smart_hold').map((g) => g.id);
            units.get(a).blocked.push({ win, a, sym: s.token_symbol, T: Date.parse(s.created_at), Tiso: s.created_at, leg: m.strategyId || null, legName: m.strategyName || null,
                type: (m.sellPointType || {}).type || null, cap: ((m.sellPointType || {}).snapshot || {}).marketCap ?? null,
                price: m.price, profit: m.profitPercent, fBlocked: !!(fh && fh.blocked), sBlocked: !!(sh && sh.blocked),
                kind: others.length ? 'coOther' : ((fh && fh.blocked) && (sh && sh.blocked) ? 'aloneFS' : ((fh && fh.blocked) ? 'aloneF' : 'aloneS')), co: others,
                // 反事实原料（仓位级，同 05 / 07）
                trades: okT.filter((t) => String(t.token_address).toLowerCase() === a) });
        }
    }
    const tl = await L.loadTimelines(need);
    console.log(`[ticks] 需要票 ${need.size}，四窗缓存命中 ${tl.size}；研究回合 ${[...units.values()].reduce((s, u) => s + u.rounds.length, 0)}；被 F/S 拦的卖信号（去重后）${[...units.values()].reduce((s, u) => s + u.blocked.length, 0)}`);

    const S1 = [];
    let sampled = 0, noFire = 0;
    for (const [a, u] of units) {
        const t = tl.get(a);
        if (!t || !t.T.length) continue;
        const launchP = t.rel.length ? t.rel[0].p : null;
        const tr = new L.BigHolderTracker({ lines: LINES });
        const wantSec = new Set(u.blocked.map((b) => b.T - (b.T % 1000)));
        const secSnaps = new Map();     // 有被拦信号的那一秒：每句 tick 之后的快照
        const samples = [];             // 持仓期间逐秒样本（该秒最后一句 tick 之后）
        const heldAt = (r, secEndMs) => r.tokens - r.sells.reduce((s, z) => s + (z.at <= secEndMs ? z.tokens : 0), 0);
        const anyHeld = (sec) => u.rounds.some((r) => r.N && r.buyAt <= sec + 999 && heldAt(r, sec + 999) > 1e-9);
        let lastOk = null, curSec = null, curP = null;
        const finalize = () => {
            if (curSec == null || !(curP > 0) || !anyHeld(curSec)) return;
            samples.push({ sec: curSec, P: curP, snap: tr.snapshot(curSec, curP) });
            sampled++;
        };
        for (let i = 0; i < t.T.length; i++) {
            const k = t.T[i];
            if (curSec != null && k.t > curSec) { finalize(); curSec = k.t; }
            if (curSec == null) curSec = k.t;
            tr.apply(k.t, k.w, k.buy, k.tk, k.bn, k.p > 0 ? k.p : (lastOk || 0));
            if (k.ok) lastOk = k.p;
            curP = lastOk;
            if (wantSec.has(k.t) && lastOk) { if (!secSnaps.has(k.t)) secSnaps.set(k.t, []); secSnaps.get(k.t).push({ i, P: lastOk, snap: tr.snapshot(k.t, lastOk) }); }
        }
        finalize();

        // ── S1：被拦信号那一刻的大户读数 ──
        for (const b of u.blocked) {
            const rec = { ...b }; delete rec.trades;
            let pick = null, how = null;
            const shots = secSnaps.get(b.T - (b.T % 1000)) || [];
            if (shots.length) {
                let best = null;
                for (const x of shots) { const q = t.T[x.i]; const d = q.usd != null && b.price > 0 ? Math.abs(q.usd / b.price - 1) : Infinity; if (!best || d < best.d) best = { ...x, d }; }
                pick = best; how = best.d <= 0.02 ? 'price' : 'price-diff';
            } else { for (const s of samples) { if (s.sec < b.T) pick = s; else break; } how = pick ? 'pre-sample' : 'none'; }
            if (!pick) continue;
            rec.how = how; rec.P = pick.P; rec.snap = pick.snap; rec.cvL = launchP && pick.P ? (pick.P / launchP - 1) * 100 : null;
            // 反事实（仓位级）：此刻全卖 vs 实际
            const T = b.T; let held = 0, tokAfter = 0, bnbAfter = 0;
            for (const x of b.trades) { const xt = Date.parse(x.created_at); if (L.isBuyTrade(x)) { if (xt < T) held += Number(x.output_amount || 0); } else if (xt >= T) { tokAfter += Number(x.input_amount || 0); bnbAfter += Number(x.output_amount || 0); } else held -= Number(x.input_amount || 0); }
            const last = t.rel.length ? t.rel[t.rel.length - 1] : null;
            const lastRatio = last && pick.P ? last.p / pick.P : 1;
            rec.heldTokens = held; rec.nSellsAfter = b.trades.filter((x) => !L.isBuyTrade(x) && Date.parse(x.created_at) >= T).length;
            if (b.price > 0 && held > 0) { rec.d = held * b.price - bnbAfter - Math.max(0, held - tokAfter) * b.price * lastRatio; rec.r = tokAfter > 0 ? (bnbAfter / tokAfter) / b.price : lastRatio; }
            S1.push(rec);
        }

        // ── S2：逐回合首次触发 ──
        for (const r of u.rounds) {
            if (!r.N || r.N > t.T.length || !(t.T[r.N - 1].ok)) { noFire++; continue; }
            const pFire = t.T[r.N - 1].p;
            const endAt = r.sells.length ? r.sells[r.sells.length - 1].at : Infinity;
            const remaining = r.tokens - r.sells.reduce((s, z) => s + z.tokens, 0);
            const actual = r.sells.reduce((s, z) => s + z.bnb, 0) + remaining * r.unit;
            for (const s of samples) {
                if (s.sec + 999 < r.buyAt) continue;            // 回合还没开始
                if (s.sec > endAt) break;                        // 回合已平
                const held = heldAt(r, s.sec + 999);
                if (held <= 1e-9) continue;
                const cvL = launchP ? (s.P / launchP - 1) * 100 : null;
                const ctx = { pp: (s.P / pFire - 1) * 100, cvL };
                const priceUSD = r.unit * s.P / pFire;
                for (const rule of RULES) {
                    if (rule.done && rule.done.has(r)) continue;
                    if (!rule.h.f(ctx) || !rule.c.f(s.snap)) continue;
                    const soldAfter = r.sells.filter((z) => z.at >= s.sec);
                    const remAfter = held - soldAfter.reduce((q, z) => q + z.tokens, 0);
                    const d = held * priceUSD - soldAfter.reduce((q, z) => q + z.bnb, 0) - Math.max(0, remAfter) * r.unit;
                    if (!rule.done) rule.done = new Set();
                    rule.done.add(r);
                    rule.n++; rule.sum += d; if (d > 1e-9) rule.better++; else if (d < -1e-9) rule.worse++;
                    rule.byWin[r.win] = rule.byWin[r.win] || { n: 0, sum: 0 }; rule.byWin[r.win].n++; rule.byWin[r.win].sum += d;
                    rule.trig.push({ win: r.win, sym: u.sym, a: a.slice(0, 10), dt: Math.round((s.sec - r.buyAt) / 1000), pp: Math.round(ctx.pp), d: Math.round(d * 1e4) / 1e4,
                        roi: Math.round(r.roi * 10) / 10, pnl: Math.round(r.pnl * 1e4) / 1e4, finalRoi: Math.round((actual / r.cost - 1) * 1000) / 10,
                        heldRatio: Math.round(held / r.tokens * 100), nL05: s.snap.lines['0.5'].n, nR05: s.snap.recent['0.5'].n, nS5: s.snap.recent.s5.n, cvL: cvL == null ? null : Math.round(cvL) });
                }
            }
        }
    }
    for (const rule of RULES) delete rule.done;
    const out = { generatedAt: new Date().toISOString(), lines: LINES, meta: { sampled, noFire, rules: RULES.length }, s1: S1, s2: RULES.map(({ h, c, ...rest }) => rest) };
    const f = L.saveJson('bh.json', out);
    console.log(`[bh]写出 ${f}：S1 被拦信号 ${S1.length} 条｜S2 逐秒样本 ${sampled}｜fire tick 定位失败回合 ${noFire}｜规则 ${RULES.length}`);
    const fx = (x, n = 4) => (x == null || !Number.isFinite(x) ? '—' : (x >= 0 ? '+' : '') + x.toFixed(n));
    console.log('\n[S2] 规则（首次触发即全卖 vs 实际；四市场窗 + 金狗去重）｜触发回合 / 变好 / 变差 / ΣΔ B｜分窗 ΣΔ —— 按 ΣΔ 从高到低');
    for (const rule of [...out.s2].sort((x, y) => y.sum - x.sum)) console.log(`${rule.id.padEnd(34)} ${String(rule.n).padStart(4)} ${String(rule.better).padStart(3)} ${String(rule.worse).padStart(3)} ${fx(rule.sum).padStart(9)}｜${WINS.map((w) => `${w}:${rule.byWin[w] ? rule.byWin[w].n + '/' + fx(rule.byWin[w].sum, 2) : '0'}`).join(' ')}`);
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
