#!/usr/bin/env node
// T360 对拍对照（只读 DB；182 跑）：node scripts/tmp-t360-ab-compare.cjs <baseExp> <armExp> [<base2> <arm2> …]
//   - 每对：票级净额（Σ卖 − Σ买）/ 胜率 / 成本；逐票差异（新增/少了/两边都成交但净额不同）
//   - 新增卖腿 profitLockExit（strategyName 含 高点回撤锁利 / strategyId sell_18_0）全部信号列示
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const db = dbManager.getClient();
const args = process.argv.slice(2);
if (args.length < 2 || args.length % 2 !== 0) { console.error('用法：node scripts/tmp-t360-ab-compare.cjs <base> <arm> [<base2> <arm2> …]'); process.exit(2); }
const f4 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(4) : '—');
const lower = (s) => String(s || '').toLowerCase();
async function pageAll(q, size) {
    const out = []; let cur = null;
    for (;;) {
        let c = q().order('id', { ascending: true }).limit(size); if (cur) c = c.gt('id', cur);
        const r = await c; if (r.error) throw new Error(r.error.message);
        out.push(...(r.data || [])); if (!r.data || r.data.length < size) break; cur = r.data[r.data.length - 1].id;
    }
    return out;
}
async function fetchSignalsByIds(ids) {
    const out = new Map();
    for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const r = await db.from('strategy_signals').select('id,token_address,token_symbol,signal_type,created_at,executed,metadata').in('id', batch);
        if (r.error) throw new Error(r.error.message);
        for (const s of (r.data || [])) out.set(String(s.id), s);
    }
    return out;
}
async function load(eid) {
    const trades = await pageAll(() => db.from('trades').select('id,token_address,token_symbol,trade_direction,input_amount,output_amount,created_at,success,signal_id').eq('experiment_id', eid), 1000);
    const okTrades = trades.filter((t) => t.success === true || t.success === 'true');
    const ids = [...new Set(okTrades.map((t) => t.signal_id).filter(Boolean).map(String))];
    const sigMap = await fetchSignalsByIds(ids);
    const tradeSignalIds = new Set(ids);
    const newLeg = [];
    {
        let r = await db.from('strategy_signals').select('id,token_address,token_symbol,signal_type,created_at,executed,metadata').eq('experiment_id', eid).eq('reason', '高点回撤锁利-即刻全清').limit(1000);
        if (r.error) {
            console.error(`⚠ 新增卖腿信号查询失败（${eid.slice(0, 8)}）：${r.error.message} — 仅用成交关联信号统计`);
            r = { data: [] };
            for (const sid of ids) {
                const s = sigMap.get(sid);
                if (s && s.metadata && (String(s.metadata.strategyId || '') === 'sell_18_0' || /高点回撤锁利/.test(String(s.metadata.strategyName || '')))) r.data.push(s);
            }
        }
        for (const s of (r.data || [])) {
            const m = s.metadata || {};
            const gl = m.sellGateLayer || {};
            const ex = (gl.rows || []).filter((x) => x.exempt).map((x) => x.id + ':' + x.exempt).join(',');
            newLeg.push({ id: String(s.id), sym: s.token_symbol, at: s.created_at, executed: s.executed, linked: tradeSignalIds.has(String(s.id)), status: m.execution_status, reason: m.execution_reason || '', leg: m.strategyName || m.strategyId, profit: m.profitPercent, mcap: m.sellPointType && m.sellPointType.snapshot && m.sellPointType.snapshot.marketCap, spt: m.sellPointType && m.sellPointType.type, gatePass: gl.pass, ex });
        }
        newLeg.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    }
    const byTok = new Map();
    for (const t of okTrades) {
        const a = lower(t.token_address);
        if (!byTok.has(a)) byTok.set(a, { sym: t.token_symbol, buy: 0, out: 0, nBuy: 0, nSell: 0, sells: [] });
        const o = byTok.get(a);
        if (t.trade_direction === 'buy') { o.buy += Number(t.input_amount); o.nBuy++; }
        else {
            o.out += Number(t.output_amount); o.nSell++;
            const ss = t.signal_id ? sigMap.get(String(t.signal_id)) : null;
            const sm = ss ? (ss.metadata || {}) : {};
            o.sells.push({ sym: t.token_symbol, at: t.created_at, amount: Number(t.output_amount), leg: sm.strategyName || sm.strategyId || null, sid: sm.strategyId || null });
        }
    }
    for (const o of byTok.values()) o.pnl = o.out - o.buy;
    return { eid, byTok, newLeg };
}
function stats(byTok) {
    let n = 0, win = 0, pnl = 0, cost = 0;
    for (const o of byTok.values()) { n++; pnl += o.pnl; cost += o.buy; if (o.pnl > 0) win++; }
    return { n, win, pnl, cost, wr: n ? win / n * 100 : 0, roi: cost ? pnl / cost * 100 : 0 };
}
(async () => {
    let totB = { n: 0, win: 0, pnl: 0, cost: 0 }, totA = { n: 0, win: 0, pnl: 0, cost: 0 };
    for (let i = 0; i < args.length; i += 2) {
        const b = await load(args[i]), a = await load(args[i + 1]);
        const sb = stats(b.byTok), sa = stats(a.byTok);
        totB.n += sb.n; totB.win += sb.win; totB.pnl += sb.pnl; totB.cost += sb.cost;
        totA.n += sa.n; totA.win += sa.win; totA.pnl += sa.pnl; totA.cost += sa.cost;
        console.log(`\n===== ${args[i].slice(0, 8)} → ${args[i + 1].slice(0, 8)} =====`);
        console.log(`BASE ${sb.n}票 ${sb.win}胜(${sb.wr.toFixed(1)}%) 净${f4(sb.pnl)} 成本${sb.cost.toFixed(2)} ROI${sb.roi.toFixed(2)}%`);
        console.log(`ARM  ${sa.n}票 ${sa.win}胜(${sa.wr.toFixed(1)}%) 净${f4(sa.pnl)} 成本${sa.cost.toFixed(2)} ROI${sa.roi.toFixed(2)}%`);
        console.log(`Δ 票${sa.n - sb.n} 胜率${(sa.wr - sb.wr).toFixed(2)}pt 净${f4(sa.pnl - sb.pnl)} ROI${(sa.roi - sb.roi).toFixed(2)}pt 成本${f4(sa.cost - sb.cost)}`);
        const all = new Set([...b.byTok.keys(), ...a.byTok.keys()]);
        const diffs = [];
        for (const k of all) {
            const x = b.byTok.get(k), y = a.byTok.get(k);
            const px = x ? x.pnl : 0, py = y ? y.pnl : 0;
            if (Math.abs(px - py) > 1e-9 || (x?.nBuy || 0) !== (y?.nBuy || 0) || JSON.stringify((x?.sells || []).map((s) => s.leg)) !== JSON.stringify((y?.sells || []).map((s) => s.leg))) {
                diffs.push({ k, sym: (y || x).sym, px, py, x, y });
            }
        }
        diffs.sort((u, v) => Math.abs(v.py - v.px) - Math.abs(u.py - u.px));
        console.log(`差异票 ${diffs.length} 张（ΣΔ=${f4(diffs.reduce((s, d) => s + (d.py - d.px), 0))}）:`);
        for (const d of diffs) {
            const fmt = (z) => z ? z.sells.map((s) => `${s.leg || '?'}@${String(s.at).slice(11, 19)}(${s.amount.toFixed(3)}B)`).join(' + ') : '未买';
            console.log(`  ${d.sym} base ${f4(d.px)} → arm ${f4(d.py)} (Δ${f4(d.py - d.px)}) | base买${d.x?.nBuy || 0}卖[${fmt(d.x)}] → arm买${d.y?.nBuy || 0}卖[${fmt(d.y)}]`);
        }
        console.log(`新增卖腿（profitLockExit）信号: ${a.newLeg.length} 条`);
        for (const s of a.newLeg) console.log(`  ${s.sym} ${String(s.at).slice(11, 19)} exec=${s.executed} ${s.status || ''} 盈${s.profit == null ? '—' : Number(s.profit).toFixed(1)}% mcap=${s.mcap == null ? '—' : Number(s.mcap).toFixed(2)} spt=${s.spt || '—'} gatePass=${s.gatePass} ex=[${s.ex}] ${s.reason}`);
    }
    const wrB = totB.n ? totB.win / totB.n * 100 : 0, wrA = totA.n ? totA.win / totA.n * 100 : 0;
    const roiB = totB.cost ? totB.pnl / totB.cost * 100 : 0, roiA = totA.cost ? totA.pnl / totA.cost * 100 : 0;
    console.log(`\n===== TOTAL =====`);
    console.log(`BASE ${totB.n}票 ${totB.win}胜(${wrB.toFixed(1)}%) 净${f4(totB.pnl)} 成本${totB.cost.toFixed(2)} ROI${roiB.toFixed(2)}%`);
    console.log(`ARM  ${totA.n}票 ${totA.win}胜(${wrA.toFixed(1)}%) 净${f4(totA.pnl)} 成本${totA.cost.toFixed(2)} ROI${roiA.toFixed(2)}%`);
    console.log(`Δ 票${totA.n - totB.n} 胜率${(wrA - wrB).toFixed(2)}pt 净${f4(totA.pnl - totB.pnl)} ROI${(roiA - roiB).toFixed(2)}pt`);
    process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
