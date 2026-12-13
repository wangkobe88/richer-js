#!/usr/bin/env node
// 78 配套取数（182 跑，只读）：「持续上涨家族」买点·靠近买入点峰后流动性比 原料
//   对实验里 steady_trend_climb + smart_money_trend_climb 两个类型的全部 BUY 信号，
//   从 wss_price_ticks 直接取该 token 全量 tick（不依赖 tick 缓存——d2caef11 的精确窗口缓存
//   目录已被清理），复用 asis.js 定位 fire tick，算 fire 前 120 秒的逐秒成交额 preSecVol
//   （买+卖 bnb_amount、非尘 bnb>=0.001、含 fire tick 自己、下标 i=距 fire 的整秒），
//   并复用 tmp-round-pnl.cjs 的 FIFO 口径算已成交回合盈亏 pnl、复用 audit.cjs 的 outcomes
//   算买点后 30/60/120/300/600 秒相对涨跌。产物 jsonl.gz 拉回本地做多窗口分析。
//   用法：RJ_ROOT=<工作树> node scripts/mm-gate-audit/audit-steady-liq.cjs <实验id> <输出 jsonl.gz>
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const { attributeRounds } = require(path.join(R, 'scripts/tmp-round-pnl.cjs'));
const { locateFire, cutByTime, keyOf, DUST } = require('./asis.js');

const [EXP, OUT] = process.argv.slice(2);
if (!EXP || !OUT) { console.error('用法：node scripts/mm-gate-audit/audit-steady-liq.cjs <实验id> <输出 jsonl.gz>'); process.exit(2); }
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined));
const TYPES = new Set(['steady_trend_climb', 'smart_money_trend_climb']);
const PRE_SEC = 120; // fire 前取多少秒的逐秒成交额（本地分析任意 W ≤ 120）

/** 与 audit.cjs 同款：入场价 + 买点后相对涨跌（只看链上序在 fire tick 之后的可靠 tick） */
function outcomes(arr, cut) {
    if (!arr || !arr.length) return null;
    if (!cut) return { entry: null, stale: true };
    const cutIdx = arr.indexOf(cut), cutKey = keyOf(cut), tMs = cut.ms;
    let entry = null;
    for (let i = cutIdx; i >= 0; i--) { if (keyOf(arr[i]) <= cutKey && arr[i].p > 0 && !arr[i].out && (arr[i].bnb === null || arr[i].bnb === undefined ? 0 : arr[i].bnb) >= DUST) { entry = arr[i].p; break; } }
    if (entry === null) return { entry: null, stale: true };
    const after = arr.filter((x) => keyOf(x) > cutKey && x.p > 0 && !x.out);
    const o = { entry, stale: after.length === 0 };
    for (const T of [30, 60, 120, 300, 600]) {
        let last = null;
        for (const x of after) { if (x.ms <= tMs + T * 1000) last = x; else break; }
        o['ret' + T] = last ? +((last.p / entry - 1) * 100).toFixed(3) : 0;
    }
    let mx = entry, mn = entry;
    for (const x of after) { if (x.ms > tMs + 600 * 1000) break; if (x.p > mx) mx = x.p; if (x.p < mn) mn = x.p; }
    o.max600 = +((mx / entry - 1) * 100).toFixed(3);
    o.min600 = +((mn / entry - 1) * 100).toFixed(3);
    return o;
}

(async () => {
    const t0 = Date.now();
    const db = dbManager.getClient();

    // ── 1. 信号（分页拉全，筛两类型）──
    const sigs = [];
    let lastId = null;
    for (;;) {
        let q = db.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,reason,metadata').eq('experiment_id', EXP).eq('signal_type', 'BUY').order('id', { ascending: true }).limit(1000);
        if (lastId) q = q.gt('id', lastId);
        const r = await q;
        if (r.error) throw new Error(r.error.message);
        for (const s of r.data) {
            const m = s.metadata || {};
            const t = m.pointType && m.pointType.type;
            if (TYPES.has(t)) sigs.push({ id: s.id, a: String(s.token_address).toLowerCase(), sym: s.token_symbol || '', at: s.created_at, exec: s.executed === true, type: t, tf: m.trendFactors && typeof m.trendFactors === 'object' ? m.trendFactors : null });
        }
        if (r.data.length < 1000) break;
        lastId = r.data[r.data.length - 1].id;
    }
    console.log(`信号：${sigs.length} 条（${TYPES.size} 类型）｜成交 ${sigs.filter((s) => s.exec).length} 条｜${((Date.now() - t0) / 1000).toFixed(1)}s`);

    // ── 2. 按 token 取全量 tick（wss_price_ticks 直接查，不依赖缓存）──
    const addrs = [...new Set(sigs.map((s) => s.a))];
    const byToken = new Map();
    let tickRows = 0;
    for (const a of addrs) {
        let arr = [];
        let off = 0;
        for (;;) {
            const r = await db.from('wss_price_ticks').select('token_address,block_time,price_bnb,price_usd,price_outlier,block_number,log_index,bnb_amount,trade_type')
                .eq('token_address', a).order('block_time').order('block_number').order('log_index').limit(1000).range(off, off + 999);
            if (r.error) throw new Error(r.error.message);
            for (const t of r.data) arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), pu: num(t.price_usd), out: t.price_outlier === true, bn: t.block_number, li: t.log_index, bnb: num(t.bnb_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy' });
            tickRows += r.data.length;
            if (r.data.length < 1000) break;
            off += 1000;
        }
        arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; });
        arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li);
        byToken.set(a, arr);
    }
    console.log(`tick：${addrs.length} 个 token 共 ${tickRows} 行（${((Date.now() - t0) / 1000).toFixed(1)}s）`);

    // ── 3. 逐信号定位 fire tick + preSecVol + outcomes ──
    const recs = [];
    const asisCount = {};
    for (const s of sigs) {
        const arr = byToken.get(s.a) || [];
        const loc = locateFire(arr, s.tf);
        const cut = loc.fire || cutByTime(arr, Date.parse(s.at));
        asisCount[loc.asis] = (asisCount[loc.asis] || 0) + 1;
        let preSecVol = null;
        if (loc.asis === 'verified' && loc.fed && loc.fire) {
            const fire = loc.fire, fireMs = fire.ms, n = loc.fed.length;
            const v = new Array(PRE_SEC + 1).fill(0);
            for (let i = 0; i < n; i++) {
                const t = loc.fed[i];
                const so = Math.floor((fireMs - t.ms) / 1000);
                if (so >= 0 && so <= PRE_SEC) v[so] = +(v[so] + (t.bnb || 0)).toFixed(8);
            }
            preSecVol = v;
        }
        recs.push({
            id: s.id, a: s.a, sym: s.sym, at: s.at, type: s.type, exec: s.exec,
            asis: loc.asis, fireMs: cut ? cut.ms : null, ft: cut ? [cut.bn, cut.li, cut.buy ? 1 : 0, cut.bnb === undefined ? null : cut.bnb] : null,
            preSecVol, oc: outcomes(arr, cut),
            tf: s.tf ? (() => { const o = {}; for (const k of ['postPeakLiqPct', 'maxBlockBuyBnb', 'tradedBlkChg10Pct', 'tradedBlkChg5Pct', 'riseConcentrationPct', 'bundle2WalletBnbSharePct', 'chg5Pct', 'chg10Pct', 'chg30Pct', 'chg60Pct', 'riseSpeed', 'max5sRisePct', 'actTotalBnb30s', 'actTotalBnb60s', 'actTotalBnb300s', 'currentVsLaunchPct', 'athVsFloorPct', 'anchorTickIsBuy', 'smartLifetimeBuyN', 'tokenAgeSec', 'tradesPerSecSinceLaunch', 'blockGapLe1Pct16', 'firstBlockBuySupplyPct', 'launchBundleClusterSharePct', 'tradedBlkCount', 'minMaxBlockSpan', 'sinceLaunchTrades']) { if (typeof s.tf[k] === 'number' && Number.isFinite(s.tf[k])) o[k] = s.tf[k]; } return o; })() : null,
        });
    }

    // ── 4. 回合盈亏（复用 audit.cjs 的 FIFO 口径）──
    const trades = [];
    for (let off = 0; ; off += 1000) {
        const r = await db.from('trades').select('*').eq('experiment_id', EXP).order('created_at').order('id').limit(1000).range(off, off + 999);
        if (r.error) throw new Error(r.error.message);
        trades.push(...r.data);
        if (r.data.length < 1000) break;
    }
    const byTokenSig = new Map();
    for (const x of recs) { if (!x.exec) continue; if (!byTokenSig.has(x.a)) byTokenSig.set(x.a, []); byTokenSig.get(x.a).push(x); }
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
    const sigById = new Map(recs.map((x) => [x.id, x]));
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
    for (const x of recs) if (x.exec) { x.pnl = pnlOf.has(x.id) ? +pnlOf.get(x.id).toFixed(6) : null; x.cost = costOf.has(x.id) ? +costOf.get(x.id).toFixed(6) : null; x.roi = (x.pnl !== null && x.cost > 0) ? +(x.pnl / x.cost * 100).toFixed(2) : null; }

    const sumPnl = recs.filter((x) => x.exec && Number.isFinite(x.pnl)).reduce((s, x) => s + x.pnl, 0);
    console.log(`回合：${rounds.length} 个｜两类型已成交 Σpnl ${sumPnl.toFixed(4)} B｜买点定位 ${Object.entries(asisCount).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('、')}`);

    // ── 5. 输出 ──
    const gz = zlib.createGzip();
    gz.pipe(fs.createWriteStream(OUT));
    for (const x of recs) gz.write(JSON.stringify(x) + '\n');
    await new Promise((res) => gz.end(res));
    const summary = { exp: EXP, types: [...TYPES], signals: recs.length, executed: recs.filter((x) => x.exec).length, tokens: addrs.length, tickRows, rounds: rounds.length, sumPnl: +sumPnl.toFixed(6), asis: asisCount, at: new Date().toISOString() };
    fs.writeFileSync(OUT + '.summary.json', JSON.stringify(summary, null, 1));
    console.log(`AUDIT_OK ${OUT}｜信号 ${recs.length}｜成交 ${summary.executed}｜token ${addrs.length}｜tick ${tickRows}｜Σpnl ${sumPnl.toFixed(4)}｜耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
