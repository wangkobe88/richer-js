// 各买点类型的成交买信号：触发那一刻的快照 + 因子门读数 + 票级盈亏（182 跑，只读）。
// 起因（2026-12-10）：阿喵特拉斯 0x5b4c79aa… 被「Famous 冷寂坑」腿买入后一眼就是非做市、流动性枯竭的票——
// 找能在买点拦住它的口径，先看同类型（famous 冷寂坑一家）的全部成交买点长什么样。
// 用法：node scripts/tmp-famous-pit-buys.cjs <expId|前缀> [...]   每个实验输出一行 FPB=<json>
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
const { ExperimentStatsService } = require(path.join(__dirname, '..', 'src/web/services/ExperimentStatsService.js'));

async function fetchAll(mk) {
    const out = [];
    let cur = null;
    for (;;) {
        let q = mk();
        if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        out.push(...data);
        if (data.length < 1000) break;
        cur = data[data.length - 1].id;
    }
    return out;
}
async function resolveId(db, id) {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return id;
    const rows = await fetchAll(() => db.from('experiments').select('id'));
    const hit = rows.filter((r) => String(r.id).startsWith(id));
    if (hit.length !== 1) throw new Error(`实验前缀 ${id} 匹配 ${hit.length} 条`);
    return hit[0].id;
}
const isBuy = (t) => t.trade_direction === 'buy' || t.trade_direction === 'BUY';
const priceOf = (t) => { const i = Number(t.input_amount), o = Number(t.output_amount); return i > 0 && o > 0 ? (isBuy(t) ? i / o : o / i) : null; };

(async () => {
    const db = dbManager.getClient();
    const svc = new ExperimentStatsService();
    for (const raw of process.argv.slice(2)) {
        const E = await resolveId(db, raw);
        const trades = await fetchAll(() => db.from('trades').select('*').eq('experiment_id', E));
        const sigs = await fetchAll(() => db.from('strategy_signals').select('id,token_address,token_symbol,created_at,metadata').eq('experiment_id', E).eq('signal_type', 'BUY').eq('executed', true));
        const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
        const byTok = new Map();
        for (const t of trades.filter(engineOk)) { const a = String(t.token_address).toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
        const rows = [];
        for (const s of sigs) {
            const m = s.metadata || {};
            const a = String(s.token_address).toLowerCase();
            const pt = m.pointType || {};
            const snap = pt.snapshot || {};
            const gates = (m.factorCheck || {}).gates || (m.gateLayer || {}).gates || [];
            const sr = gates.find((g) => g.id === 'stall_restart');
            const hitIds = gates.filter((g) => g.hit === true).map((g) => g.id);
            const blockedIds = gates.filter((g) => g.blocked).map((g) => g.id);
            const tr = byTok.get(a) || [];
            const official = svc.calculateTokenPnL(a, trades);
            const buys = tr.filter(isBuy).map((t) => ({ t: t.created_at, price: priceOf(t) })).sort((p, q) => String(p.t).localeCompare(String(q.t)));
            const sells = tr.filter((t) => !isBuy(t)).map((t) => ({ t: t.created_at, price: priceOf(t) })).sort((p, q) => String(p.t).localeCompare(String(q.t)));
            rows.push({ a, sym: s.token_symbol, at: s.created_at, type: pt.type || null, leg: (m.signalGate && m.signalGate.legId) || m.strategyId || null,
                snap: { tokenAgeSec: snap.tokenAgeSec, maxTickGapSec: snap.maxTickGapSec, buyVolumeBnb: snap.buyVolumeBnb, actTotalBnb15s: snap.actTotalBnb15s, actTotalBnb30s: snap.actTotalBnb30s, actTotalBnb60s: snap.actTotalBnb60s, actTotalBnb90s: snap.actTotalBnb90s,
                    actTotalBnb60Ex15Buy: snap.actTotalBnb60Ex15Buy, actTotalBnb90Ex60Buy: snap.actTotalBnb90Ex60Buy, athVsLaunchPct: snap.athVsLaunchPct, mcapFromPeakPct: snap.mcapFromPeakPct, bigBuyersCount: snap.bigBuyersCount, bigBuyersHeldDust: snap.bigBuyersHeldDust,
                    anchor15sMaxBuyBnb: snap.anchor15sMaxBuyBnb, currentVsLaunchPct: snap.currentVsLaunchPct, famousCopyWalletCircPct: snap.famousCopyWalletCircPct, famousParticipantWallets: snap.famousParticipantWallets,
                    famousFollowSlotMaxWallets: snap.famousFollowSlotMaxWallets, notoriousWalletCircPct: snap.notoriousWalletCircPct, earlyReturn: snap.earlyReturn },
                stallRestart: sr ? sr.value : null, hitIds, blockedIds, allSnapshotKeys: Object.keys(snap),
                pnl: official ? official.totalReceived + official.remainingCost - official.totalSpent : null, spent: official ? official.totalSpent : null, nBuy: buys.length, nSell: sells.length,
                firstBuyAt: buys[0] ? buys[0].t : null, lastTradeAt: sells.length ? sells[sells.length - 1].t : null });
        }
        console.log('FPB=' + JSON.stringify({ exp: E, rows }));
    }
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
