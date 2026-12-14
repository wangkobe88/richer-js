#!/usr/bin/env node
/**
 * 课题一·买点帧：现行基线（四窗 + 金狗 190）全部成交买点上的 famous 状态（as-of fire tick，182 跑，只读）。
 *
 * 每个成交买点（BUY 信号 executed）一行：
 *   - fire tick = 该票非尘 tick 按链上真序的第 N 笔（N = fire 因子表 sinceLaunchTrades——引擎喂进 FA 的全史笔数）；
 *     自检：该笔的买卖方向 = anchorTickIsBuy、该笔美元价 ≈ 成交行 unit_price（audit.cjs 同款口径）
 *   - as-of 此刻每个 famous 钱包在本票上的状态（累计买 / 卖 / 净持仓 / 峰值持仓 / 均价 / 浮盈 / 已实现）
 *   - 该钱包**此前**（首买时刻 < 本票 fire tick）在全市场的履历（读 01 的 universe.json；不包含本票）
 *   - 回合盈亏（FIFO，与引擎官方逐票对账）+ fire 之后的币价路径
 * 产出 logs/famous-study/rounds.json
 * 用法：node scripts/famous-quality-study/02-rounds.cjs
 */
'use strict';
const L = require('./lib.cjs');
const fs = require('fs');

const PATH_H = [[60, 'up60', 'r60'], [300, 'up300', 'r300'], [1800, 'up1800', 'r1800']];
/** 臭名昭著钱包集合（现行文件）+ 候选新增成员（从身份档案按推特用户名取址，不手敲）：估「把某人加进集合后 fire 帧
 *  notoriousWalletCircPct 会到多少」——口径 = FA：集合钱包正净持仓合计 ÷ max(流通量, Σ正净持仓) ×100 */
const NOTO = new Set(JSON.parse(fs.readFileSync(L.path.join(L.ROOT, 'config', 'rosters', 'notorious-wallets.json'), 'utf8')).wallets.map((w) => String(w).toLowerCase()));
const PROFILE_PATH = L.path.join(L.ROOT, 'config', 'rosters', 'famous-wallet-profiles.json');
function addrOfTwitter(username) {
    const prof = JSON.parse(fs.readFileSync(PROFILE_PATH, 'utf8')).profiles || {};
    const hit = Object.keys(prof).filter((a) => (prof[a].twitterUsername || '').toLowerCase() === String(username).toLowerCase());
    if (hit.length !== 1) throw new Error(`身份档案里 @${username} 匹配 ${hit.length} 个地址`);
    return hit[0].toLowerCase();
}
const CANDIDATE = process.env.FQS_NOTO_CANDIDATE ? addrOfTwitter(process.env.FQS_NOTO_CANDIDATE) : null;
if (CANDIDATE && NOTO.has(CANDIDATE)) throw new Error(`候选 ${CANDIDATE} 已在臭名昭著集合里`);
/** 随买点落盘的 fire 因子（做市判据键 + 筹码 / 活跃度键；分析用） */
const TF_SEL = new Set(['actTotalBnb', 'tradedBlkCount', 'minMaxBlockSpan', 'blockGapLe1Pct16', 'firstBlockBuySupplyPct', 'tradesPerSecSinceLaunch', 'bundle2WalletBnbSharePct',
    'launchBundleClusterSharePct', 'top1HolderCircPct', 'top2HolderCircPct', 'holdersExDust', 'holdersExSybil', 'sinceLaunchTrades', 'totalBuyBnb', 'maxBlockBuyBnb',
    'devSelfBuySupplyPct', 'devHoldSupplyPct', 'smartLifetimeBuyN', 'smartCopyWalletCircPct', 'bundleClusterHoldCircPct']);

async function loadExperiment(db, expId) {
    const exp = (await db.from('experiments').select('experiment_name,status,config').eq('id', expId).maybeSingle()).data;
    if (!exp) throw new Error(`实验不存在 ${expId}`);
    const trades = await L.fetchAll((c) => c.from('trades').select('*').eq('experiment_id', expId));
    const buySigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', expId).eq('signal_type', 'BUY').eq('executed', true));
    return { exp, trades, buySigs };
}

function priorStats(eventsByW, w, beforeT, activeOnly) {
    const evs = (eventsByW.get(w) || []).filter((e) => e.fb < beforeT && (!activeOnly || e.active));
    return {
        n: evs.length,
        r5: L.mean(evs.map((e) => e.r5m)), up5: L.mean(evs.map((e) => e.up5m)), hit5: evs.length ? evs.filter((e) => e.up5m != null && e.up5m >= 0.5).length / evs.filter((e) => e.up5m != null).length : null,
        own5: L.mean(evs.map((e) => e.own5m)), ownEnd: L.mean(evs.map((e) => e.ownEnd)), entry: L.mean(evs.map((e) => e.entryVsLaunch)),
        buyBn: evs.reduce((s, e) => s + e.buyBn, 0),
    };
}

(async () => {
    const db = L.getDb();
    const { ExperimentStatsService } = require(L.path.join(L.ROOT, 'src/web/services/ExperimentStatsService.js'));
    const svc = new ExperimentStatsService();
    const uni = L.loadJson('universe.json');
    // universe 事件补 active 标记 + 按钱包分组
    const eventsByW = new Map();
    for (const e of uni.events) {
        e.active = !!(uni.tokens[e.a] && uni.tokens[e.a].active);
        if (!eventsByW.has(e.w)) eventsByW.set(e.w, []);
        eventsByW.get(e.w).push(e);
    }
    const exps = {};
    for (const [win, id] of Object.entries(L.BASELINES)) {
        exps[win] = await loadExperiment(db, id);
        console.log(`[load] ${win} ${id.slice(0, 8)} ${exps[win].exp.experiment_name} ${exps[win].exp.status}｜trades ${exps[win].trades.length}｜成交买点 ${exps[win].buySigs.length}｜backtest ${JSON.stringify((exps[win].exp.config || {}).backtest || {})}`);
    }
    const need = new Set();
    for (const x of Object.values(exps)) for (const s of x.buySigs) need.add(String(s.token_address).toLowerCase());
    const tl = await L.loadTimelines(need);
    console.log(`[ticks] 需要票 ${need.size}，四窗缓存命中 ${tl.size}`);
    // 金狗集合票：缓存没有的从 case_ticks 取
    const gd = exps.gd190, cid = ((gd.exp.config || {}).backtest || {}).caseCollectionId;
    let nCase = 0;
    if (cid) {
        for (const a of need) {
            if (tl.has(a)) continue;
            const rows = await L.fetchCaseTicks(cid, a);
            if (rows.length) { tl.set(a, L.buildTimeline(a, rows)); nCase++; }
        }
    }
    console.log(`[ticks] case_ticks 补 ${nCase} 票（集合 ${cid || '无'}）；仍缺 ${[...need].filter((a) => !tl.has(a)).length}`);

    const rounds = [];
    const blkCache = new Map();
    const stat = { n: 0, fireOk: 0, fireFallback: 0, fireBad: 0, noTicks: 0, reconFail: 0 };
    for (const [win, x] of Object.entries(exps)) {
        const tradeBySig = new Map();
        for (const t of x.trades) if (L.engineOk(t) && L.isBuyTrade(t) && t.signal_id) tradeBySig.set(t.signal_id, t);
        const tradesByTok = new Map();
        for (const t of x.trades) { if (!L.engineOk(t)) continue; const a = String(t.token_address).toLowerCase(); if (!tradesByTok.has(a)) tradesByTok.set(a, []); tradesByTok.get(a).push(t); }
        const tokCache = new Map();
        for (const s of x.buySigs) {
            stat.n++;
            const a = String(s.token_address).toLowerCase();
            const m = s.metadata || {}, tf = m.trendFactors || {};
            const pt = (m.pointType || {}).type || 'unknown';
            const trade = tradeBySig.get(s.id);
            if (!trade) { console.log(`  ⚠ ${win} 买信号无成交行 ${s.id}`); continue; }
            if (!tokCache.has(a)) {
                const rr = L.roundsOf(tradesByTok.get(a) || []);
                const official = svc.calculateTokenPnL(a, x.trades);
                const off = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
                if (Math.abs(rr.tokenPnl - off) > 1e-9) { stat.reconFail++; throw new Error(`对账失败 ${win} 票 ${a}：回合 ${rr.tokenPnl} ≠ 引擎 ${off}`); }
                tokCache.set(a, rr);
            }
            const rr = tokCache.get(a);
            const round = rr.rounds.find((r) => r.buy.id === trade.id);
            if (!round) throw new Error(`回合找不到 ${a}`);
            const rec = { win, exp: x.exp.experiment_name, sig: s.id, a, sym: s.token_symbol, type: pt, T: Date.parse(s.created_at), Tiso: s.created_at,
                cost: round.cost, pnl: L.r6(round.pnl), roi: round.roiPct, profitable: round.pnl > 1e-9, heldEnd: round.remainingCost > 1e-9,
                sellLegs: round.sells.map((z) => ({ leg: (z.trade.metadata || {}).strategyName || (z.trade.metadata || {}).strategyId || null, tokens: z.tokens, bnb: z.bnb, at: z.trade.created_at })),
                unitPrice: Number(trade.unit_price), tfFamous: Object.fromEntries(Object.entries(tf).filter(([k]) => /famous/i.test(k))),
                age: tf.tokenAgeSec, nFeed: tf.sinceLaunchTrades, anchorBuy: tf.anchorTickIsBuy, curVs: tf.currentVsLaunchPct, cap: tf.marketCap,
                ptSnap: (m.pointType || {}).snapshot || null,
                tfSel: Object.fromEntries(Object.entries(tf).filter(([kk]) => TF_SEL.has(kk))) };
            const t = tl.get(a);
            if (!t || !t.T.length) { stat.noTicks++; rec.fire = null; rounds.push(rec); continue; }
            // fire tick
            const N = Number(tf.sinceLaunchTrades);
            let k = Number.isInteger(N) && N >= 1 && N <= t.T.length ? N - 1 : -1;
            let how = 'N';
            if (k >= 0) {
                const tk0 = t.T[k];
                if (tk0.usd != null && rec.unitPrice > 0 && Math.abs(tk0.usd / rec.unitPrice - 1) > 0.02) { how = 'N-priceMismatch'; }
            } else {
                // 回退：成交时刻那一秒里美元价最接近成交价的非尘 tick
                how = 'fallback-price'; let best = -1, bd = Infinity;
                for (let i = 0; i < t.T.length; i++) { const q = t.T[i]; if (q.t < rec.T) continue; if (q.t >= rec.T + 1000) break; if (q.usd == null || !(rec.unitPrice > 0)) continue; const d = Math.abs(q.usd / rec.unitPrice - 1); if (d < bd) { bd = d; best = i; } }
                k = best;
            }
            if (k < 0) { stat.fireBad++; rec.fire = { how: 'none' }; rounds.push(rec); continue; }
            if (how === 'N' && t.T[k].buy === (tf.anchorTickIsBuy === 1)) stat.fireOk++; else if (how === 'N-priceMismatch') stat.fireOk++; else stat.fireFallback++;
            const fire = t.T[k];
            const Pk = fire.ok ? fire.p : L.lastRelAt(t, fire.t);
            rec.fire = { how, i: k, t: fire.t, p: Pk, isBuy: fire.buy, inWindow: fire.t >= Date.parse(L.WINDOWS[win] ? L.WINDOWS[win].start : 0) };
            if (Pk) for (const [h, uk, rk] of PATH_H) {
                const mx = L.maxRelBetween(t, fire.t, fire.t + h * 1000), pr = L.firstRelAfter(t, fire.t + h * 1000);
                rec[uk] = mx ? mx / Pk - 1 : null; rec[rk] = pr ? pr / Pk - 1 : null;
            }
            rec.ageFromLaunch = t.t0 != null ? (fire.t - t.t0) / 1000 : null;
            rec.priceRatio = rec.unitPrice > 0 && fire.usd != null ? fire.usd / rec.unitPrice : null;
            const launchP = t.rel.length ? t.rel[0].p : null;
            rec.fireVsLaunch = launchP && Pk ? Pk / launchP - 1 : null;
            // 每块的非尘买入清单（famous 买入是否与别人「同块等额」= 簇成员；只判 as-of，块号 ≤ fire 块）
            if (!blkCache.has(a)) {
                const bb = new Map();
                for (const q of t.T) { if (!q.buy) continue; let arr = bb.get(q.b); if (!arr) { arr = []; bb.set(q.b, arr); } arr.push({ bn: q.bn, w: q.w, i: t.T.indexOf(q) }); }
                blkCache.set(a, bb);
            }
            const blkBuys = blkCache.get(a);
            // as-of famous 状态
            const ws = [];
            for (const [w, evts] of t.fam) {
                const st = L.walletStateAtIdx(evts, k);
                if (!st || !(st.buyTk > 0)) continue;
                const unreal = Pk && st.avgCost > 0 && st.netTk > 0 ? Pk / st.avgCost - 1 : null;
                ws.push({ w, buyBn: st.buyBn, sellBn: st.sellBn, netTk: st.netTk, peakTk: st.peakTk, peakCost: st.peak, posCost: st.posCost, avgCost: st.avgCost, unreal,
                    realized: st.sellBn - st.avgCost * Math.min(st.sellTk, st.buyTk),
                    soldFrac: st.peakTk > 0 ? 1 - st.netTk / st.peakTk : null, firstBuyAge: st.firstBuyT != null && t.t0 != null ? (st.firstBuyT - t.t0) / 1000 : null,
                    toFireSec: st.firstBuyT != null ? (fire.t - st.firstBuyT) / 1000 : null,
                    big: st.peak >= 0.09, nB: evts.filter((e) => e.buy && e.i <= k).length, nS: evts.filter((e) => !e.buy && e.i <= k).length,
                    // 本票终局（事后，仅描述用，不进 as-of 评分）
                    finalBuyBn: evts.filter((e) => e.buy).reduce((s, e) => s + e.bn, 0), finalSellBn: evts.filter((e) => !e.buy).reduce((s, e) => s + e.bn, 0),
                    q: priorStats(eventsByW, w, fire.t, false), qA: priorStats(eventsByW, w, fire.t, true),
                    // fire 之前该钱包在本票的全部成交（as-of）：距开盘秒 / 距 fire 秒 / 较发行价 / 同块买入数 / 同块等额买入数
                    evs: evts.filter((e) => e.i <= k).map((e) => { const q = t.T[e.i], bb = blkBuys.get(q.b) || [];
                        return { dt: (e.t - t.t0) / 1000, tf: (fire.t - e.t) / 1000, buy: e.buy, bn: e.bn, vsL: launchP && e.p > 0 ? e.p / launchP - 1 : null,
                            nB: bb.length, nEq: e.buy ? bb.filter((x) => x.w !== q.w && Math.abs(x.bn - e.bn) <= Math.max(e.bn, x.bn) * 0.01).length : 0 }; }),
                    // fire 之后（事后口径，只作描述，不进任何 as-of 判定）：第一笔卖出 / 60s 内卖出额
                    post: (() => { let fsx = null, s60 = 0, s300 = 0, b60 = 0, b300 = 0; for (const e of evts) { if (e.i <= k) continue; if (e.buy) { if (e.t <= fire.t + 60000) b60 += e.bn; if (e.t <= fire.t + 300000) b300 += e.bn; continue; } if (!fsx) fsx = e; if (e.t <= fire.t + 60000) s60 += e.bn; if (e.t <= fire.t + 300000) s300 += e.bn; }
                        return { firstSellSec: fsx ? (fsx.t - fire.t) / 1000 : null, firstSellVsL: fsx && launchP ? fsx.p / launchP - 1 : null, sell60: s60, sell300: s300, buy60: b60, buy300: b300 }; })() });
            }
            ws.sort((p, q) => q.buyBn - p.buyBn);
            rec.fam = ws;
            // 臭名昭著集合占比（fire 帧，FA 同口径）：现行集合 / 现行集合 + 候选
            if (CANDIDATE || process.env.FQS_NOTO_ESTIMATE) {
                const net = new Map(); let circ = 0;
                for (let i = 0; i <= k; i++) { const q = t.T[i]; net.set(q.w, (net.get(q.w) || 0) + (q.buy ? q.tk : -q.tk)); circ += q.buy ? q.tk : -q.tk; }
                let posSum = 0, n0 = 0, n1 = 0, cand = 0;
                for (const [w2, v] of net) { if (v <= 0) continue; posSum += v; const lw = w2.toLowerCase(); if (NOTO.has(lw)) n0 += v; if (NOTO.has(lw) || lw === CANDIDATE) n1 += v; if (lw === CANDIDATE) cand += v; }
                const den = Math.max(circ, posSum);
                rec.noto = { base: den > 0 ? n0 / den * 100 : 0, withCandidate: den > 0 ? n1 / den * 100 : 0, candNet: cand, den };
            }
            rec.famN = ws.length; rec.famBuyBn = ws.reduce((s, z) => s + z.buyBn, 0); rec.famPosCost = ws.reduce((s, z) => s + z.posCost, 0);
            rec.famNBig = ws.filter((z) => z.big).length;
            rounds.push(rec);
        }
    }
    const f = L.saveJson('rounds.json', { generatedAt: new Date().toISOString(), stat, rounds });
    console.log(`[rounds]写出 ${f}：买点 ${rounds.length}｜fire 定位 N 口径 ${stat.fireOk} / 回退 ${stat.fireFallback} / 失败 ${stat.fireBad}｜无 ticks ${stat.noTicks}｜对账失败 ${stat.reconFail}`);
    const byType = {};
    for (const r of rounds) { const k = `${r.win}|${r.type}`; byType[k] = byType[k] || { n: 0, fam: 0, famBig: 0, pnl: 0, win: 0 }; byType[k].n++; if (r.famN > 0) byType[k].fam++; if (r.famNBig > 0) byType[k].famBig++; byType[k].pnl += r.pnl || 0; if (r.profitable) byType[k].win++; }
    if (CANDIDATE) {
        const hit = rounds.filter((r) => r.noto && r.noto.candNet > 0);
        console.log(`\n[notorious] 候选 ${CANDIDATE} 在 fire 帧有正净持仓的买点 ${hit.length} 个（引擎键 notoriousWalletCircPct：现行集合 → 加入候选后；mm_notorious_holder 线 = 10%）`);
        for (const r of hit) console.log(`  ${r.win.padEnd(5)} ${(r.sym || '').padEnd(12)} ${r.type === L.MM_TYPE ? '做市' : r.type} pnl ${L.sgn(r.pnl)} | ${r.noto.base.toFixed(2)}% → ${r.noto.withCandidate.toFixed(2)}%${r.noto.withCandidate >= 10 ? '  ← 过线' : ''}`);
        const mmHit = hit.filter((r) => r.type === L.MM_TYPE && r.noto.withCandidate >= 10);
        console.log(`[notorious] 其中普通做市币买点且加入后 ≥10%：${mmHit.length} 个，Σpnl ${L.sgn(mmHit.reduce((x, r) => x + r.pnl, 0))}（盈 ${mmHit.filter((r) => r.profitable).length} / 亏 ${mmHit.filter((r) => !r.profitable).length}）`);
    }
    console.log('\n[rounds] 窗口|买点类型            买点  有famous  有大持仓famous  盈亏B   盈利');
    for (const [k, v] of Object.entries(byType).sort()) console.log(`${k.padEnd(44)} ${String(v.n).padStart(4)} ${String(v.fam).padStart(8)} ${String(v.famBig).padStart(12)} ${L.sgn(v.pnl).padStart(9)} ${String(v.win).padStart(5)}`);
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
