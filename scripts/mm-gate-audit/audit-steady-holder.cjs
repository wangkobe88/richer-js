#!/usr/bin/env node
// 上涨趋势臂（steady_trend_climb + smart_money_trend_climb）成交回合·持有者趋势因子取数（182 跑，只读）
//   查实验的这两个类型 BUY 信号，取 trendFactors 里的持有者趋势键（holderTrend* + holders*），
//   复用 tmp-round-pnl.cjs 的 FIFO 口径算已成交回合盈亏 pnl / cost / roi。不读 ticks（不需事后走势）。
//   用法：RJ_ROOT=<工作树> node scripts/mm-gate-audit/audit-steady-holder.cjs <实验id> <输出 jsonl.gz>
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const { attributeRounds } = require(path.join(R, 'scripts/tmp-round-pnl.cjs'));

const [EXP, OUT] = process.argv.slice(2);
if (!EXP || !OUT) { console.error('用法：node scripts/mm-gate-audit/audit-steady-holder.cjs <实验id> <输出 jsonl.gz>'); process.exit(2); }
const TYPES = new Set(['steady_trend_climb', 'smart_money_trend_climb']);
const HK = [
    'holders', 'holdersExDust', 'holdersExSybil', 'bigHolderShare', 'bigHolderTotal',
    'holderTrendDataPoints', 'holderTrendGrowthRatio', 'holderTrendRiseRatio', 'holderTrendCV',
    'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio', 'holderTrendConsecutiveDecreases',
    'holderTrendHolderCountUp', 'holderTrendMedianUp', 'holderTrendSlope', 'holderTrendStrengthScore',
    'holderTrendSlopeExSniper', 'holderTrendDataPointsExSniper',
    'currentVsLaunchPct', 'tokenAgeSec', 'chg30Pct', 'postPeakLiqPct', 'maxBlockBuyBnb', 'anchorTickIsBuy',
];

(async () => {
    const t0 = Date.now();
    const db = dbManager.getClient();

    // ── 1. 信号 ──
    const sigs = [];
    let lastId = null;
    for (;;) {
        let q = db.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', EXP).eq('signal_type', 'BUY').order('id', { ascending: true }).limit(1000);
        if (lastId) q = q.gt('id', lastId);
        const r = await q;
        if (r.error) throw new Error(r.error.message);
        for (const s of r.data) {
            const m = s.metadata || {};
            const t = m.pointType && m.pointType.type;
            if (!TYPES.has(t)) continue;
            const tf = m.trendFactors && typeof m.trendFactors === 'object' ? m.trendFactors : {};
            const rec = { id: s.id, a: String(s.token_address).toLowerCase(), sym: s.token_symbol || '', at: s.created_at, type: t, exec: s.executed === true };
            for (const k of HK) if (typeof tf[k] === 'number' && Number.isFinite(tf[k])) rec[k] = tf[k];
            sigs.push(rec);
        }
        if (r.data.length < 1000) break;
        lastId = r.data[r.data.length - 1].id;
    }
    console.log(`信号：${sigs.length} 条（${[...TYPES].join('+')}）｜成交 ${sigs.filter((s) => s.exec).length} 条｜${((Date.now() - t0) / 1000).toFixed(1)}s`);

    // ── 2. 盈亏（复用 FIFO 口径）──
    const trades = [];
    for (let off = 0; ; off += 1000) {
        const r = await db.from('trades').select('*').eq('experiment_id', EXP).order('created_at').order('id').limit(1000).range(off, off + 999);
        if (r.error) throw new Error(r.error.message);
        trades.push(...r.data);
        if (r.data.length < 1000) break;
    }
    const byTokenSig = new Map();
    for (const x of sigs) { if (!x.exec) continue; if (!byTokenSig.has(x.a)) byTokenSig.set(x.a, []); byTokenSig.get(x.a).push(x); }
    for (const arr of byTokenSig.values()) arr.sort((p, q) => p.at.localeCompare(q.at));
    const used = new Set();
    const sigOfTrade = new Map();
    for (const t of trades) {
        if (t.trade_status !== 'success' || t.trade_direction !== 'buy' || !(Number(t.output_amount) > 0)) continue;
        const tm = Date.parse(t.created_at || t.executed_at);
        const arr = byTokenSig.get(String(t.token_address).toLowerCase()) || [];
        let best = null, bestD = Infinity;
        for (const x of arr) { if (used.has(x.id)) continue; const d = tm - Date.parse(x.at); if (d >= -1500 && d <= 60000 && Math.abs(d) < Math.abs(bestD)) { best = x; bestD = d; } }
        if (best) { used.add(best.id); sigOfTrade.set(t.id, best.id); }
    }
    const sigById = new Map(sigs.map((x) => [x.id, x]));
    const tradesByToken = new Map();
    for (const t of trades) { const a = String(t.token_address).toLowerCase(); if (!tradesByToken.has(a)) tradesByToken.set(a, []); tradesByToken.get(a).push(t); }
    const rounds = [];
    for (const [a, list] of tradesByToken) {
        const part = attributeRounds(list, (buy) => {
            const sid = buy.metadata && buy.metadata.signalId;
            const byTime = sigOfTrade.get(buy.id);
            if (sid && sigById.has(String(sid))) return { type: String(sid) };
            return { type: byTime || 'unmatched' };
        });
        for (const r of part.rounds) rounds.push(r);
    }
    const pnlOf = new Map(), costOf = new Map();
    for (const r of rounds) { pnlOf.set(r.type, (pnlOf.get(r.type) || 0) + r.pnl); costOf.set(r.type, (costOf.get(r.type) || 0) + (Number.isFinite(r.cost) ? r.cost : 0)); }
    for (const x of sigs) if (x.exec) { x.pnl = pnlOf.has(x.id) ? +pnlOf.get(x.id).toFixed(6) : null; x.cost = costOf.has(x.id) ? +costOf.get(x.id).toFixed(6) : null; x.roi = (x.pnl !== null && x.cost > 0) ? +(x.pnl / x.cost * 100).toFixed(2) : null; }

    const sumPnl = sigs.filter((x) => x.exec && Number.isFinite(x.pnl)).reduce((s, x) => s + x.pnl, 0);
    console.log(`回合：${rounds.length} 个｜两类型已成交 Σpnl ${sumPnl.toFixed(4)} B`);

    // ── 3. 输出 ──
    const gz = zlib.createGzip();
    gz.pipe(fs.createWriteStream(OUT));
    for (const x of sigs) gz.write(JSON.stringify(x) + '\n');
    await new Promise((res) => gz.end(res));
    const summary = { exp: EXP, types: [...TYPES], signals: sigs.length, executed: sigs.filter((x) => x.exec).length, rounds: rounds.length, sumPnl: +sumPnl.toFixed(6), at: new Date().toISOString() };
    fs.writeFileSync(OUT + '.summary.json', JSON.stringify(summary, null, 1));
    console.log(`AUDIT_OK ${OUT}｜信号 ${sigs.length}｜成交 ${summary.executed}｜Σpnl ${sumPnl.toFixed(4)}｜耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
