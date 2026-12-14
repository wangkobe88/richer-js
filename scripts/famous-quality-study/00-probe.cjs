#!/usr/bin/env node
/**
 * famous 两个课题（做市臂 famous 质量 / famous 清仓跟随卖出）的数据形状探针（182 跑，只读）。
 * 用法：node scripts/famous-quality-study/00-probe.cjs <expId>
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', '..', 'src/services/dbManager.js'));

async function fetchAll(mk, cap = 200000) {
    const out = [];
    let cur = null;
    for (;;) {
        let q = mk();
        if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        out.push(...data);
        if (data.length < 1000 || out.length >= cap) break;
        cur = data[data.length - 1].id;
    }
    return out;
}
const show = (o, depth = 0, maxDepth = 2) => {
    if (o == null || typeof o !== 'object') return JSON.stringify(o);
    if (depth >= maxDepth) return Array.isArray(o) ? `[${o.length}]` : `{${Object.keys(o).length}}`;
    if (Array.isArray(o)) return '[' + o.slice(0, 3).map((x) => show(x, depth + 1, maxDepth)).join(',') + (o.length > 3 ? ',…' : '') + ']';
    return '{' + Object.entries(o).map(([k, v]) => `${k}:${show(v, depth + 1, maxDepth)}`).join(', ') + '}';
};

(async () => {
    const db = dbManager.getClient();
    const E = process.argv[2];
    const exp = (await db.from('experiments').select('*').eq('id', E).maybeSingle()).data;
    console.log('EXP', exp.experiment_name, exp.status, 'trading_mode', exp.trading_mode);
    const cfg = exp.config || {};
    console.log('backtest cfg', show(cfg.backtest, 0, 2));
    const sr = cfg.strategyResolved || {};
    console.log('strategyResolved keys', Object.keys(sr), 'modules', show(sr.modules));
    console.log('pointTypes.active', show((cfg.pointTypes || {}).active));
    console.log('sellPointTypes', show(cfg.sellPointTypes, 0, 2));
    console.log('factorSellFilter', show((cfg.fourmemeWs || {}).factorSellFilter));
    const trades = await fetchAll(() => db.from('trades').select('*').eq('experiment_id', E));
    console.log('TRADES n=', trades.length, 'cols=', Object.keys(trades[0] || {}).join(','));
    const mmBuy = trades.find((t) => /buy/i.test(t.trade_direction) && JSON.stringify(t.metadata || {}).includes('market_maker_regular_pit'));
    console.log('MM BUY TRADE', mmBuy ? show({ ...mmBuy, metadata: mmBuy.metadata }, 0, 3) : 'none');
    const sigs = await fetchAll(() => db.from('strategy_signals').select('*').eq('experiment_id', E));
    console.log('SIGNALS n=', sigs.length, 'cols=', Object.keys(sigs[0] || {}).join(','));
    const byType = {};
    for (const s of sigs) { const k = `${s.signal_type}|executed=${s.executed}`; byType[k] = (byType[k] || 0) + 1; }
    console.log('by type', show(byType));
    const fhBlocked = sigs.find((s) => s.signal_type === 'SELL' && (((s.metadata || {}).sellGateLayer || {}).rows || []).some((g) => g.id === 'famous_hold' && g.blocked));
    if (fhBlocked) {
        const m = fhBlocked.metadata || {};
        console.log('FH BLOCKED top keys', Object.keys(m).join(','));
        console.log('FH BLOCKED sellGateLayer', show(m.sellGateLayer, 0, 4));
        console.log('FH BLOCKED factorSellFilter', show(m.factorSellFilter, 0, 2));
        console.log('FH BLOCKED sellPointType', show(m.sellPointType, 0, 2));
        console.log('FH BLOCKED misc', show({ price: m.price, profitPercent: m.profitPercent, strategyId: m.strategyId, strategyName: m.strategyName, sellDebounce: m.sellDebounce, execution_status: m.execution_status, trendFactors: m.trendFactors ? Object.keys(m.trendFactors) : null, sellFactors: m.sellFactors ? Object.keys(m.sellFactors).length : null }));
        const tf = m.trendFactors || {};
        console.log('FH trendFactors famous keys', show(Object.fromEntries(Object.entries(tf).filter(([k]) => /famous/i.test(k)))));
    }
    const mmSig = sigs.find((s) => s.signal_type === 'BUY' && s.executed && JSON.stringify((s.metadata || {}).pointType || {}).includes('market_maker_regular_pit'));
    if (mmSig) {
        const m = mmSig.metadata || {};
        console.log('MM BUY SIG top keys', Object.keys(m).join(','));
        console.log('MM pointType', show(m.pointType, 0, 2));
        console.log('MM trendFactors famous keys', show(Object.fromEntries(Object.entries(m.trendFactors || {}).filter(([k]) => /famous/i.test(k)))));
        console.log('MM misc', show({ price: m.price, tokenAgeSec: (m.trendFactors || {}).tokenAgeSec, sinceLaunchTrades: (m.trendFactors || {}).sinceLaunchTrades, anchorTickIsBuy: (m.trendFactors || {}).anchorTickIsBuy, boughtByPointType: m.boughtByPointType, gateLayer: m.gateLayer ? Object.keys(m.gateLayer) : null }));
    }
    process.exit(0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
