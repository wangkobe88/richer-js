#!/usr/bin/env node
// T343 对拍对照（只读 DB；182 跑）：node scripts/tmp-t343-dd-ab-compare.cjs <baseExp> <armExp> [<baseExp2> <armExp2> …]
//   每对：票级净额（Σ卖 − Σ买）/ 胜率 / 成本 → 逐票差异（对拍新增 / 少了 / 两边都成交但净额不同）
//   → 新增卖腿（sell_17_1~sell_20_1 = drawdownStopHigh/Mid/Low/Floor）信号全部列出（成交 / 被拦及原因）+ 差异票两边卖腿序列。
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const db = dbManager.getClient();
const args = process.argv.slice(2);
if (args.length < 2 || args.length % 2 !== 0) { console.error('用法：node scripts/tmp-t343-dd-ab-compare.cjs <base> <arm> [<base2> <arm2> …]'); process.exit(2); }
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
const NEW_LEG_IDS = ['sell_17_1', 'sell_18_1', 'sell_19_1', 'sell_20_1'];
const LEGNAME = {
    sell_0_0: '断流', sell_1_1: '形态破位', sell_2_1: '止损A', sell_3_1: '止损B', sell_4_2: '硬止损', sell_5_3: '毕业①',
    sell_6_5: '尖刺', sell_7_7: '100%止盈', sell_8_1: '止损F', sell_9_2: '弱庄60', sell_10_2: '弱庄180', sell_11_2: '弱庄300',
    sell_12_2: '弱庄50%', sell_13_1: '止损A地板', sell_14_1: '止损B地板', sell_15_2: '捆绑离场', sell_16_1: '做市止损',
    sell_17_1: '回撤15%(≥40)', sell_18_1: '回撤25%(27~40)', sell_19_1: '回撤35%(13.4~27)', sell_20_1: '回撤45%(<13.4)',
};
async function load(eid) {
    const trades = await pageAll(() => db.from('trades').select('id,token_address,token_symbol,trade_direction,input_amount,output_amount,created_at,success,signal_id,metadata').eq('experiment_id', eid), 1000);
    const sigs = await pageAll(() => db.from('strategy_signals').select('id,token_address,token_symbol,signal_type,created_at,metadata').eq('experiment_id', eid), 1000);
    const sellSigs = new Map(); const newLeg = [];
    for (const s of sigs) {
        const m = s.metadata || {};
        if (s.signal_type === 'SELL') {
            sellSigs.set(String(s.id), s);
            if (NEW_LEG_IDS.includes(m.strategyId)) {
                newLeg.push({
                    id: String(s.id), sym: s.token_symbol, at: s.created_at,
                    status: m.execution_status || (s.executed ? 'executed' : null),
                    executed: s.executed, reason: m.execution_reason || '',
                    profit: m.profitPercent, leg: m.strategyId,
                    gatePass: m.sellGateLayer ? m.sellGateLayer.pass : null,
                    gateBlocked: m.sellGateLayer && Array.isArray(m.sellGateLayer.rows)
                        ? (m.sellGateLayer.rows.find((r) => r.blocked)?.id || null) : null,
                    spt: m.sellPointType?.type || null,
                    mc: m.trendFactors?.marketCap, dd: m.trendFactors?.drawdownFromHighestSinceLastBuy,
                });
            }
        }
    }
    const byTok = new Map();
    for (const t of trades) {
        if (t.success !== true && t.success !== 'true') continue;
        const a = lower(t.token_address);
        if (!byTok.has(a)) byTok.set(a, { sym: t.token_symbol, buy: 0, out: 0, nBuy: 0, nSell: 0, sells: [] });
        const o = byTok.get(a);
        if (t.trade_direction === 'buy') { o.buy += Number(t.input_amount); o.nBuy++; }
        else {
            o.out += Number(t.output_amount); o.nSell++;
            const ss = t.signal_id ? sellSigs.get(String(t.signal_id)) : null;
            o.sells.push({ sym: t.token_symbol, at: t.created_at, amount: Number(t.output_amount), leg: ss?.metadata?.strategyId || null });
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
    const T = { b: { n: 0, win: 0, pnl: 0, cost: 0 }, a: { n: 0, win: 0, pnl: 0, cost: 0 }, newLeg: [] };
    for (let i = 0; i < args.length; i += 2) {
        const b = await load(args[i]), a = await load(args[i + 1]);
        const sb = stats(b.byTok), sa = stats(a.byTok);
        T.b.n += sb.n; T.b.win += sb.win; T.b.pnl += sb.pnl; T.b.cost += sb.cost;
        T.a.n += sa.n; T.a.win += sa.win; T.a.pnl += sa.pnl; T.a.cost += sa.cost;
        T.newLeg.push(...a.newLeg);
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
            const ys = d.y ? d.y.sells.map((s) => `${LEGNAME[s.leg] || s.leg || '?'}@${String(s.at).slice(11, 19)}(${s.amount.toFixed(3)}B)`).join(' + ') : '未买';
            const xs = d.x ? d.x.sells.map((s) => `${LEGNAME[s.leg] || s.leg || '?'}@${String(s.at).slice(11, 19)}(${s.amount.toFixed(3)}B)`).join(' + ') : '未买';
            console.log(`  ${d.sym} base ${f4(d.px)} → arm ${f4(d.py)} (Δ${f4(d.py - d.px)}) | base卖[${xs}] → arm卖[${ys}]`);
        }
        console.log(`新增卖腿信号: ${a.newLeg.length} 条`);
        for (const s of a.newLeg) console.log(`  ${s.sym} ${String(s.at).slice(11, 19)} ${s.status} 盈${s.profit == null ? '—' : Number(s.profit).toFixed(2)}% leg=${s.leg} spt=${s.spt} gatePass=${s.gatePass} blocked=${s.gateBlocked || '-'} mc=${s.mc == null ? '—' : Number(s.mc).toFixed(2)} dd=${s.dd == null ? '—' : Number(s.dd).toFixed(2)} ${s.reason}`);
    }
    const tb = { ...T.b, wr: T.b.n ? T.b.win / T.b.n * 100 : 0, roi: T.b.cost ? T.b.pnl / T.b.cost * 100 : 0 };
    const ta = { ...T.a, wr: T.a.n ? T.a.win / T.a.n * 100 : 0, roi: T.a.cost ? T.a.pnl / T.a.cost * 100 : 0 };
    console.log(`\n===== 合计（${args.length / 2} 窗） =====`);
    console.log(`BASE ${tb.n}票 ${tb.win}胜(${tb.wr.toFixed(2)}%) 净${f4(tb.pnl)} 成本${tb.cost.toFixed(2)} ROI${tb.roi.toFixed(2)}%`);
    console.log(`ARM  ${ta.n}票 ${ta.win}胜(${ta.wr.toFixed(2)}%) 净${f4(ta.pnl)} 成本${ta.cost.toFixed(2)} ROI${ta.roi.toFixed(2)}%`);
    console.log(`Δ 票${ta.n - tb.n} 胜率${(ta.wr - tb.wr).toFixed(2)}pt 净${f4(ta.pnl - tb.pnl)} ROI${(ta.roi - tb.roi).toFixed(2)}pt 成本${f4(ta.cost - tb.cost)}`);
    const byLeg = {};
    for (const s of T.newLeg) { byLeg[s.leg] = byLeg[s.leg] || { n: 0, exec: 0, blocked: 0 }; byLeg[s.leg].n++; if (s.executed) byLeg[s.leg].exec++; if (s.gatePass === false) byLeg[s.leg].blocked++; }
    console.log('新增腿信号分布:', JSON.stringify(byLeg));
    process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
