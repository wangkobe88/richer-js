#!/usr/bin/env node
/**
 * T270·过滤臂亏损面切分（一次性；182 跑，只读）：过滤臂实验里「首次被第六门过滤臂拦」的票，按
 * 拦截时刻的卖出点位类型（低 / 地板 vs 中 / 高 / 超高）与命中的臂（买入臂 / 短线臂）分组，统计对基线的票级盈亏差。
 * 用法：node logs/t270-cut.cjs <过滤臂实验id> <基线实验id> [对照过滤臂实验id2 基线实验id2 …]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const argv = process.argv.slice(2);
const f = (x, n = 4) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) : '—');

async function fetchAll(makeQuery, key = 'id') {
    const out = [];
    let cursor = null;
    for (let page = 0; page < 400; page++) {
        let q = makeQuery().order(key, { ascending: true }).limit(1000);
        if (cursor) q = q.gt(key, cursor);
        const r = await q;
        if (r.error) throw new Error(r.error.message);
        const rows = r.data || [];
        out.push(...rows);
        if (rows.length < 1000) break;
        cursor = rows[rows.length - 1][key];
    }
    return out;
}
async function load(db, expId) {
    const sigs = await fetchAll(() => db.from('strategy_signals').select('id, token_address, token_symbol, created_at, metadata').eq('experiment_id', expId).eq('action', 'sell'));
    const trades = await fetchAll(() => db.from('trades').select('id, token_address, trade_direction, input_amount, output_amount, success').eq('experiment_id', expId));
    const per = {};
    for (const t of trades) {
        if (t.success !== true && t.success !== 'true') continue;
        const tok = String(t.token_address || '').toLowerCase();
        const P = per[tok] = per[tok] || { buy: 0, sell: 0 };
        if (t.trade_direction === 'buy') P.buy += Number(t.input_amount); else P.sell += Number(t.output_amount);
    }
    return { sigs, per };
}
(async () => {
    const { dbManager } = require(path.join(__dirname, '../src/services/dbManager'));
    const db = dbManager.getClient();
    for (let i = 0; i + 1 < argv.length; i += 2) {
        const A = await load(db, argv[i]); const B = await load(db, argv[i + 1]);
        // 首次被过滤臂拦（买入臂 / 短线臂）的行
        const first = new Map();
        for (const s of A.sigs.sort((x, y) => x.created_at.localeCompare(y.created_at))) {
            const m = s.metadata || {};
            const gl = m.sellGateLayer;
            if (!gl || !gl.primary || gl.primary.code !== 'strong_downtrend_hold') continue;
            const r = (gl.rows || []).find((x) => x.id === 'strong_downtrend_hold') || {};
            const v = String(r.value || '');
            const mm = /主动买\/卖10s=([\d.]+)\/([\d.]+)/.exec(v);
            const arm = v.includes('最近一笔=买入') ? '买入臂' : (v.includes('短线=上涨') || (mm && Number(mm[1]) > Number(mm[2])) ? '短线臂' : '强度线');
            if (arm === '强度线') continue;
            const tok = String(s.token_address || '').toLowerCase();
            if (!first.has(tok)) first.set(tok, { arm, spt: (m.sellPointType || {}).type || '-', pp: Number(m.profitPercent), symbol: s.token_symbol });
        }
        const grp = { '低/地板': { n: 0, sum: 0, better: 0, worse: 0, rows: [] }, '中/高/超高': { n: 0, sum: 0, better: 0, worse: 0, rows: [] } };
        const armSum = { '买入臂': { n: 0, sum: 0, better: 0, worse: 0 }, '短线臂': { n: 0, sum: 0, better: 0, worse: 0 } };
        for (const [tok, info] of first) {
            const a = A.per[tok]; const b = B.per[tok];
            if (!a || !b || !a.buy || !b.buy) continue;
            const d = a.sell - a.buy - (b.sell - b.buy);
            const g = (info.spt === 'low_cap' || info.spt === 'normal') ? grp['低/地板'] : grp['中/高/超高'];
            g.n++; g.sum += d; if (d > 1e-9) g.better++; else if (d < -1e-9) g.worse++;
            g.rows.push({ symbol: info.symbol, tok, info, d });
            const k = armSum[info.arm]; if (k) { k.n++; k.sum += d; if (d > 1e-9) k.better++; else if (d < -1e-9) k.worse++; }
        }
        console.log(`══ 过滤臂实验 ${argv[i].slice(0, 8)} vs 基线 ${argv[i + 1].slice(0, 8)}：首次被过滤臂拦的票 ${first.size} 张`);
        for (const [name, g] of Object.entries(grp)) {
            console.log(`  ${name}：${g.n} 票｜票级差合计 ${f(g.sum)} B｜变好 ${g.better} / 变差 ${g.worse}`);
            for (const r of g.rows.sort((x, y) => y.d - x.d).slice(0, 6)) console.log(`      ${f(r.d).padStart(9)}  ${String(r.symbol).padEnd(14)} ${r.tok.slice(0, 6)}…${r.tok.slice(-4)} ${r.info.arm} ${r.info.spt} 拦时浮盈 ${Number.isFinite(r.info.pp) ? r.info.pp.toFixed(1) + '%' : '—'}`);
            if (g.rows.length > 6) {
                console.log('      …');
                for (const r of g.rows.sort((x, y) => y.d - x.d).slice(-6)) console.log(`      ${f(r.d).padStart(9)}  ${String(r.symbol).padEnd(14)} ${r.tok.slice(0, 6)}…${r.tok.slice(-4)} ${r.info.arm} ${r.info.spt} 拦时浮盈 ${Number.isFinite(r.info.pp) ? r.info.pp.toFixed(1) + '%' : '—'}`);
            }
        }
        for (const [name, k] of Object.entries(armSum)) console.log(`  按臂 ${name}：${k.n} 票｜差合计 ${f(k.sum)} B｜变好 ${k.better} / 变差 ${k.worse}`);
    }
    process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
