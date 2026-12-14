#!/usr/bin/env node
/**
 * 课题二·取数：famous_hold（famous 在场不卖）拦下的卖信号——拦下那一刻 famous 自己卖完了没有 + 拦下之后走势（182 跑，只读）。
 *
 * 用户假设（2026-12-14）：「现在基于 famous 买入行为，有卖出的锁定（过滤卖出信号），但是如果 famous 已经把
 * 大持仓基本都卖出了，恐怕还是跟着卖更好」。
 *
 * 现行门（core/sell-gate-layer.js famous_hold，SG7）：
 *   时间窗臂：180s 内有 famous 大买（单笔 ≥0.09B）∧ 近 60s famous 卖出合计 <0.4B
 *   状态臂  ：有 famous 仍持仓（净持仓 >0）∧ 180s 内有任意金额 famous 买入
 * 「仍持仓」只要净持仓 >0 就算——卖到只剩一点也算在场。本脚本量的是：被拦那一刻，famous 的大持仓还剩多少。
 *
 * 每条被 famous_hold 拦下的卖信号一行：
 *   - 触发句：整秒 created_at 里哪一句 tick 之后的状态（按引擎留痕浮盈认，scripts/mm-gate-audit/asis.js 同款思路）
 *   - as-of 此刻每个 famous 钱包的状态 + 「大持仓剩余比」R = Σ 净持仓 token ÷ Σ 运行峰值净持仓 token
 *     （大持仓 = 截至此刻「持仓成本峰值」≥ 线的钱包；线取 0.09 / 0.2 / 0.5 B 三档）
 *   - 同拦的别的门（独拦 = 只放 famous_hold 就能卖）
 *   - 反事实：此刻卖出 vs 实际（之后真实卖出的成交量加权均价 ÷ 被拦价；全部卖出能多拿 / 少拿多少 BNB）
 * 产出 logs/famous-study/fh.json
 * 用法：node scripts/famous-quality-study/03-fh-unwind.cjs
 */
'use strict';
const L = require('./lib.cjs');
const BIG_LINES = [0.09, 0.2, 0.5];

(async () => {
    const db = L.getDb();
    const exps = {};
    for (const [win, id] of Object.entries(L.BASELINES)) {
        const exp = (await db.from('experiments').select('experiment_name,config').eq('id', id).maybeSingle()).data;
        const trades = await L.fetchAll((c) => c.from('trades').select('*').eq('experiment_id', id));
        const buySigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,created_at,metadata').eq('experiment_id', id).eq('signal_type', 'BUY').eq('executed', true));
        const sellSigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', id).eq('signal_type', 'SELL'));
        exps[win] = { id, exp, trades, buySigs, sellSigs };
    }
    const need = new Set();
    const blockedByExp = {};
    for (const [win, x] of Object.entries(exps)) {
        const bl = [];
        for (const s of x.sellSigs) {
            const rows = (((s.metadata || {}).sellGateLayer || {}).rows) || [];
            const fh = rows.find((g) => g.id === 'famous_hold');
            if (!fh || !fh.blocked) continue;
            bl.push(s); need.add(String(s.token_address).toLowerCase());
        }
        blockedByExp[win] = bl;
        const anyBlocked = x.sellSigs.filter((s) => ((((s.metadata || {}).sellGateLayer || {}).rows) || []).some((g) => g.blocked)).length;
        console.log(`[load] ${win} ${x.id.slice(0, 8)} ${x.exp.experiment_name}｜SELL 信号 ${x.sellSigs.length}｜被任一门拦 ${anyBlocked}｜被 famous_hold 拦 ${bl.length}｜涉及票 ${new Set(bl.map((s) => s.token_address)).size}`);
    }
    const tl = await L.loadTimelines(need);
    const cid = ((exps.gd190.exp.config || {}).backtest || {}).caseCollectionId;
    let nCase = 0;
    if (cid) for (const a of need) { if (tl.has(a)) continue; const rows = await L.fetchCaseTicks(cid, a); if (rows.length) { tl.set(a, L.buildTimeline(a, rows)); nCase++; } }
    console.log(`[ticks] 需要票 ${need.size}，四窗缓存命中 ${tl.size - nCase}，case_ticks 补 ${nCase}，缺 ${[...need].filter((a) => !tl.has(a)).length}`);

    const out = [];
    const stat = { n: 0, trigSec: 0, trigProfit: 0, trigPre: 0, trigNone: 0, diffBig: 0, noTimeline: 0 };
    for (const [win, x] of Object.entries(exps)) {
        const okT = x.trades.filter(L.engineOk);
        const sigById = new Map(x.buySigs.map((s) => [s.id, s]));
        const byTok = new Map();
        for (const s of blockedByExp[win]) { const a = String(s.token_address).toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(s); }
        for (const [a, sigs] of byTok) {
            sigs.sort((p, q) => Date.parse(p.created_at) - Date.parse(q.created_at) || String(p.id).localeCompare(String(q.id)));
            const trades = okT.filter((t) => String(t.token_address).toLowerCase() === a).sort((p, q) => Date.parse(p.created_at) - Date.parse(q.created_at) || String(p.id).localeCompare(String(q.id)));
            const t = tl.get(a);
            // 触发句定位的两个独立口径（见下）
            const buyBases = [];
            for (const tr of trades) {
                if (!L.isBuyTrade(tr)) continue;
                const sg = tr.signal_id ? sigById.get(tr.signal_id) : null;
                const N = sg ? Number(((sg.metadata || {}).trendFactors || {}).sinceLaunchTrades) : NaN;
                let bp = null;
                if (t && Number.isInteger(N) && N >= 1 && N <= t.T.length) { const q = t.T[N - 1]; bp = q.ok ? q.p : null; }
                buyBases.push({ at: Date.parse(tr.created_at), unit: Number(tr.unit_price), bp, type: ((sg && sg.metadata && sg.metadata.pointType) || {}).type || null });
            }
            let held = 0, idx = 0;
            for (const s of sigs) {
                stat.n++;
                const m = s.metadata || {}, f = m.factorSellFilter || {};
                const T = Date.parse(s.created_at);
                while (idx < trades.length && Date.parse(trades[idx].created_at) < T) { const tr = trades[idx++]; held += L.isBuyTrade(tr) ? Number(tr.output_amount || 0) : -Number(tr.input_amount || 0); }
                const rows = (m.sellGateLayer || {}).rows || [];
                const rec = { win, exp: x.exp.experiment_name, sig: s.id, a, sym: s.token_symbol, T, Tiso: s.created_at, leg: m.strategyId || null, legName: m.strategyName || null,
                    type: (m.sellPointType || {}).type || null, price: m.price, profit: m.profitPercent, heldTokens: held, deb: m.sellDebounce || null, sellPct: m.sellPercentage ?? null,
                    boughtBy: f.boughtByPointType || null, executed: s.executed,
                    coBlocked: rows.filter((g) => g.blocked && g.id !== 'famous_hold').map((g) => g.id), rowText: (rows.find((g) => g.id === 'famous_hold') || {}).value || null,
                    eng: { sinceBig: f.sinceLastFamousBigBuySec, sinceAny: f.sinceLastFamousAnyBuySec, recentSell: f.recentFamousSellBnb, famCirc: f.famousCopyWalletCircPct, nearBuy: f.sinceEntryFamousNearLaunchBuyBnb } };
                rec.alone = rec.coBlocked.length === 0;
                if (!t || !t.T.length) { stat.noTimeline++; out.push(rec); continue; }
                // 触发句定位（卖信号 created_at = 去抖 fire 的虚拟时刻 = 触发那一笔 tick 所在块的时刻；门层看到的状态 = 链上真序截至该笔）：
                //   ① 价口径：信号留痕 price（引擎美元价）= 触发句的美元价（同一时刻同一笔；成交行美元价 ÷ fire tick 美元价 = 1.0000）
                //   ② 浮盈口径：引擎留痕浮盈 = 现价 ÷ 持仓均价 − 1；单笔买入的仓 = 该笔买入 fire tick 的 BNB 价（多笔买入的仓对不上，只作校验）
                //   ③ 那一秒没有任何 tick（扫描驱动的腿）：取此前最后一句之后的状态
                const bases = buyBases.filter((b) => b.at <= T && b.bp > 0).map((b) => b.bp);
                let bestP = null, bestD = null, lastOk = null, kPre = -1;
                for (let i = 0; i < t.T.length; i++) {
                    const q = t.T[i];
                    if (q.t < T) { if (q.ok) lastOk = q.p; kPre = i; continue; }
                    if (q.t >= T + 1000) break;
                    if (q.usd != null && m.price > 0) { const d = Math.abs(q.usd / m.price - 1); if (!bestP || d < bestP.d) bestP = { i, d }; }
                    if (q.ok) lastOk = q.p;
                    if (lastOk == null || m.profitPercent == null) continue;
                    for (const bp of bases) { const d = Math.abs((lastOk / bp - 1) * 100 - m.profitPercent); if (!bestD || d < bestD.d) bestD = { i, d }; }
                }
                let k, how;
                if (bestP && bestP.d <= 0.02) { k = bestP.i; how = 'price'; stat.trigSec++; }
                else if (bestD && bestD.d <= 5) { k = bestD.i; how = 'profit'; stat.trigProfit++; }
                else if (bestP) { k = bestP.i; how = 'price-diff'; stat.diffBig++; }
                else if (bestD) { k = bestD.i; how = 'profit-diff'; stat.diffBig++; }
                else if (kPre >= 0) { k = kPre; how = 'pre'; stat.trigPre++; }
                else { k = -1; how = 'none'; stat.trigNone++; }
                rec.trig = { how, priceDiff: bestP ? L.r4(bestP.d) : null, profitDiff: bestD ? L.r3(bestD.d) : null, nBuys: bases.length, agree: bestP && bestD ? bestP.i === bestD.i : null };
                if (k < 0) { out.push(rec); continue; }
                const fire = t.T[k];
                const P = fire.ok ? fire.p : L.lastRelAt(t, fire.t);
                rec.trig.t = fire.t; rec.trig.isBuy = fire.buy; rec.trig.p = P; rec.trig.lagSec = (T - fire.t) / 1000;
                // as-of famous 状态（含触发句）
                const states = [];
                let sell60 = 0, lastBuyTo = null, lastBigBuyTo = null;
                for (const [w, evts] of t.fam) {
                    const st = L.walletStateAtIdx(evts, k);
                    if (!st || !(st.buyTk > 0)) continue;
                    let lb = null, lbBig = null, s60 = 0, firstBuyTo = null;
                    for (const e of evts) { if (e.i > k) break; const to = (fire.t - e.t) / 1000; if (e.buy) { lb = to; if (firstBuyTo == null) firstBuyTo = to; if (e.bn >= 0.09) lbBig = to; } else if (to <= 60) s60 += e.bn; }
                    if (lb != null && (lastBuyTo == null || lb < lastBuyTo)) lastBuyTo = lb;
                    if (lbBig != null && (lastBigBuyTo == null || lbBig < lastBigBuyTo)) lastBigBuyTo = lbBig;
                    sell60 += s60;
                    states.push({ w, ...st, lastBuyTo: lb, lastBigBuyTo: lbBig, firstBuyTo, sell60: s60,
                        causeState: st.netTk > 0 && lb != null && lb <= 180, causeBig: lbBig != null && lbBig <= 180 });
                }
                states.sort((p, q) => q.peak - p.peak);
                rec.sell60 = sell60; rec.lastBuyTo = lastBuyTo; rec.lastBigBuyTo = lastBigBuyTo;
                rec.arm = (lastBigBuyTo != null && lastBigBuyTo <= 180 && sell60 < 0.4) ? (states.some((z) => z.causeState) ? 'both' : 'window') : 'state';
                rec.ws = states;
                rec.g = {};
                for (const line of BIG_LINES) rec.g[String(line)] = L.groupUnwind(states, line);
                rec.g.all = L.groupUnwind(states, 0);
                // 引擎留痕对拍：单钱包最大持仓占比 >0 ⇔ 有 famous 仍持仓
                rec.checkHold = (rec.eng.famCirc > 0) === states.some((z) => z.netTk > 0);
                // 反事实：此刻全卖 vs 实际
                const after = [];
                for (const tr of trades) { if (Date.parse(tr.created_at) < T || L.isBuyTrade(tr)) continue; after.push({ at: Date.parse(tr.created_at), tokens: Number(tr.input_amount || 0), bnb: Number(tr.output_amount || 0), unit: Number(tr.unit_price) }); }
                const tokAfter = after.reduce((s, z) => s + z.tokens, 0), bnbAfter = after.reduce((s, z) => s + z.bnb, 0);
                const last = t.rel.length ? t.rel[t.rel.length - 1] : null;
                const p3 = L.firstRelAfter(t, fire.t + 3000);
                rec.cf = { nSellsAfter: after.length, firstSellAfterSec: after.length ? (after[0].at - T) / 1000 : null, tokAfter, bnbAfter,
                    vwapAfter: tokAfter > 0 ? bnbAfter / tokAfter : null, lastRatio: last && P ? last.p / P : null, p3: p3 && P ? p3 / P : null,
                    sellsAfter: after.map((z) => ({ dt: (z.at - T) / 1000, tokens: z.tokens, bnb: z.bnb, ratio: z.unit && rec.price ? z.unit / rec.price : null })) };
                if (rec.price > 0 && held > 0) { rec.cf.dAll = held * rec.price - bnbAfter; rec.cf.r = rec.cf.vwapAfter != null ? rec.cf.vwapAfter / rec.price : null; }
                out.push(rec);
            }
        }
    }
    const f = L.saveJson('fh.json', { generatedAt: new Date().toISOString(), stat, rows: out });
    console.log(`[fh]写出 ${f}：被 famous_hold 拦的卖信号 ${out.length}｜触发句：价口径 ${stat.trigSec} / 浮盈口径 ${stat.trigProfit} / 都对不上 ${stat.diffBig} / 秒前末句 ${stat.trigPre} / 无 ${stat.trigNone}｜无时间线 ${stat.noTimeline}`);
    console.log(`[fh]两口径同句 ${out.filter((r) => r.trig && r.trig.agree === true).length} / 不同句 ${out.filter((r) => r.trig && r.trig.agree === false).length}｜浮盈口径差 ≤5pp 的占比 ${(out.filter((r) => r.trig && r.trig.profitDiff != null && r.trig.profitDiff <= 5).length / Math.max(1, out.filter((r) => r.trig && r.trig.profitDiff != null).length) * 100).toFixed(0)}%｜去抖留痕在场 ${out.filter((r) => r.deb).length}（窗 ${out.filter((r) => r.deb && r.deb.mode === 'window').length} / 旁路 ${out.filter((r) => r.deb && r.deb.mode === 'bypass').length}）`);
    console.log(`[fh]留痕对拍（有 famous 仍持仓 ⇔ 引擎 famousCopyWalletCircPct>0）：一致 ${out.filter((r) => r.checkHold === true).length} / 不一致 ${out.filter((r) => r.checkHold === false).length} / 无法对拍 ${out.filter((r) => r.checkHold == null).length}`);
    for (const win of Object.keys(exps)) {
        const a = out.filter((r) => r.win === win);
        console.log(`  ${win.padEnd(6)} 信号 ${String(a.length).padStart(4)}｜票 ${String(new Set(a.map((r) => r.a)).size).padStart(3)}｜独拦 ${String(a.filter((r) => r.alone).length).padStart(4)}｜臂：${JSON.stringify(a.reduce((o, r) => { if (r.arm) o[r.arm] = (o[r.arm] || 0) + 1; return o; }, {}))}`);
    }
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
