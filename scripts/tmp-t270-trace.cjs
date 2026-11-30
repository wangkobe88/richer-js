#!/usr/bin/env node
/**
 * T270·下跌止损「不卖在买入 / 超短期上涨上」留痕（一次性 tmp 脚本；182 跑，只读）。
 *
 * 用法：node scripts/tmp-t270-trace.cjs <实验id> [对照实验id] [--token <addr>] [--top 30]
 *   A 机制统计（本实验全部下跌止损 A/B/F 的成交卖信号）：零证据强制 fire（sellDebounce.forced ∧ ticks=0）/ fire 时最近一笔是买入 /
 *     短线在涨 / 主动买占优 的分布（按卖出点位类型）；被第六门拦的行按「买入臂 / 短线臂 / 强度不够」拆分
 *   B 票级对拍（给了对照实验）：离场变化的票逐张列——对照的离场（腿·浮盈·是否盲卖·是否卖在买入 tick 上）vs 本实验的离场，按票级盈亏差排序
 *   C --token：该票在两个实验里的全部卖信号（成交 + 被拦）逐条——去抖留痕 + 第六门行值
 * ⚠连续拦截 per (token, 腿) 只落首行 blocked 行——成交行每笔都落。
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const argv = process.argv.slice(2);
const EXP = argv[0];
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const pos = argv.filter((a, i) => i > 0 && !a.startsWith('--') && argv[i - 1] !== '--token' && argv[i - 1] !== '--top');
const BASE = pos[0] || null;
const TOKEN = argOf('--token', null);
const TOP = Number(argOf('--top', 30));
if (!EXP) { console.error('用法：node scripts/tmp-t270-trace.cjs <实验id> [对照实验id] [--token <addr>] [--top N]'); process.exit(2); }
const DT = new Set(['downtrendStopA', 'downtrendStopB', 'downtrendStopF']);
const ID_LABEL = { stallStop: '断流止损', mmShapeBreak: '做市破位', downtrendStopA: '下跌止损A', downtrendStopB: '下跌止损B', downtrendStopF: '下跌止损F',
    hardStopLoss: '硬止损', graduationTakeProfit1: '毕业①', graduationTakeProfit2: '毕业②', spikeUpTrim: '尖刺上涨', profitTakeProfit100: '收益100%止盈',
    weakZhuangTime60: '弱庄1min', weakZhuangTime180: '弱庄3min', weakZhuangTime300: '弱庄5min', weakZhuangProfit50: '弱庄涨50%' };
const f = (x, n = 4) => (Number.isFinite(x) ? x.toFixed(n) : '—');
const pct = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '—');
const short = (a) => String(a || '').slice(0, 6) + '…' + String(a || '').slice(-4);
const relTxt = (sec) => (Number.isFinite(sec) ? (sec >= 0 ? '+' : '') + sec.toFixed(0) + 's' : '—');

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

/** 卖信号的机制标签：盲卖 / 买入tick / 短线涨 / 买占优 */
function tags(m) {
    const d = m.sellDebounce || {};
    const tf = m.trendFactors || {};
    return {
        blind: d.mode === 'window' && d.forced === true && d.ticks === 0,
        buyTick: tf.anchorTickIsBuy === 1,
        rise: Number.isFinite(tf.chg5Pct) && tf.chg5Pct > 0,
        buyDom: Number.isFinite(tf.actBuyBnb) && Number.isFinite(tf.actSellBnb) && tf.actBuyBnb > tf.actSellBnb,
        waitMs: d.waitMs, ticks: d.ticks, forced: d.forced === true,
    };
}
const tagTxt = (t) => [t.blind ? `盲卖(等待${t.waitMs}ms·证据${t.ticks})` : `窗(${t.waitMs}ms·${t.ticks}tick${t.forced ? '·强制' : ''})`,
    t.buyTick ? '最近一笔=买入' : '', t.rise ? '短线涨' : '', t.buyDom ? '买占优' : ''].filter(Boolean).join('·');

async function load(db, expId) {
    const e = await db.from('experiments').select('experiment_name, config').eq('id', expId).limit(1);
    if (e.error) throw new Error(e.error.message);
    const cfg = (e.data && e.data[0] && e.data[0].config) || {};
    const p = await db.from('strategy_library').select('name, version, definition').eq('id', cfg.strategyId).limit(1);
    const row = p.data && p.data[0];
    const LEG = {};
    for (const [i, l] of ((row && row.definition.sellLegs) || []).entries()) LEG[`sell_${i}_${l.priority || 0}`] = l.id || `P${l.priority}`;
    const legName = (id) => ID_LABEL[LEG[id]] || LEG[id] || id || '(无腿id)';
    const sigs = await fetchAll(() => db.from('strategy_signals').select('id, token_address, token_symbol, created_at, executed, metadata').eq('experiment_id', expId).eq('action', 'sell'));
    const trades = await fetchAll(() => db.from('trades').select('id, token_address, token_symbol, trade_direction, input_amount, output_amount, created_at, success, signal_id, metadata').eq('experiment_id', expId));
    const sigById = new Map();
    for (const s of sigs) sigById.set(s.id, s);
    const perTok = {};
    for (const t of trades) {
        if (t.success !== true && t.success !== 'true') continue;
        const tok = String(t.token_address || '').toLowerCase();
        const P = perTok[tok] = perTok[tok] || { symbol: t.token_symbol, buy: 0, sell: 0, firstBuy: null, sells: [] };
        if (t.trade_direction === 'buy') {
            P.buy += Number(t.input_amount);
            if (!P.firstBuy || t.created_at < P.firstBuy) P.firstBuy = t.created_at;
        } else if (t.trade_direction === 'sell') {
            P.sell += Number(t.output_amount);
            const s = t.signal_id ? sigById.get(t.signal_id) : null;
            const m = (s && s.metadata) || {};
            // strategyId 是位置 id（sell_<序号>_<优先级>）——腿 id 经包定义映射（T262b 同款）
            P.sells.push({ ts: t.created_at, bnb: Number(t.output_amount), id: m.strategyId || null, legId: LEG[m.strategyId] || null,
                name: m.strategyId ? legName(m.strategyId) : ((t.metadata && t.metadata.signalId) ? '收尾强平' : '强平/无信号'),
                pp: Number.isFinite(Number(m.profitPercent)) ? Number(m.profitPercent) : NaN, spt: m.sellPointType && m.sellPointType.type, tags: tags(m) });
        }
    }
    for (const P of Object.values(perTok)) P.sells.sort((x, y) => x.ts.localeCompare(y.ts));
    const rel = (P, iso) => (P && P.firstBuy ? (new Date(iso).getTime() - new Date(P.firstBuy).getTime()) / 1000 : NaN);
    return { name: e.data && e.data[0] && e.data[0].experiment_name, pack: row ? `${row.name} v${row.version}` : '?', legIdOf: (posId) => LEG[posId] || null, policy: cfg.sellPointTypes && cfg.sellPointTypes.policy ? JSON.stringify(cfg.sellPointTypes.policy) : '(无覆盖)',
        sigs, perTok, legName, rel };
}

(async () => {
    const { dbManager } = require('../src/services/dbManager');
    const db = dbManager.getClient();
    const A = await load(db, EXP);
    const B = BASE ? await load(db, BASE) : null;
    console.log(`══ 实验 ${A.name}（${EXP.slice(0, 8)}）｜包 ${A.pack}｜实验级 policy ${BASE ? '' : A.policy}` + (B ? `｜对照 ${B.name}（${BASE.slice(0, 8)}）｜对照包 ${B.pack}` : ''));
    const isExec = (s) => { const m = s.metadata || {}; return m.execution_status === 'executed' || (m.execution_status === undefined && (s.executed === true || s.executed === 'true')); };
    const dtSells = A.sigs.filter((s) => DT.has(A.legIdOf((s.metadata || {}).strategyId)) && isExec(s));
    const bySpt = {}; let nBlind = 0; let nBuy = 0; let nRise = 0; let nBuyDom = 0; let nBlindBuy = 0; const blindSpt = {};
    for (const s of dtSells) {
        const t = tags(s.metadata); const spt = (s.metadata.sellPointType || {}).type || '-';
        bySpt[spt] = (bySpt[spt] || 0) + 1;
        if (t.blind) { nBlind++; blindSpt[spt] = (blindSpt[spt] || 0) + 1; if (t.buyTick) nBlindBuy++; }
        if (t.buyTick) nBuy++;
        if (t.rise) nRise++;
        if (t.buyDom) nBuyDom++;
    }
    console.log(`\n[A] 下跌止损 A/B/F 成交卖信号 ${dtSells.length} 笔（按卖出点位类型 ${Object.entries(bySpt).map(([k, v]) => `${k} ${v}`).join(' / ') || '—'}）`);
    console.log(`    零证据强制 fire（盲卖）${nBlind} 笔（${Object.entries(blindSpt).map(([k, v]) => `${k} ${v}`).join(' / ') || '—'}；其中快照里最近一笔仍是买入 ${nBlindBuy}）｜fire 时最近一笔=买入 ${nBuy}｜短线在涨 ${nRise}｜10s 主动买占优 ${nBuyDom}`);
    // 被第六门拦的行拆分
    const blocked = A.sigs.filter((s) => { const m = s.metadata || {}; const gl = m.sellGateLayer; return gl && gl.primary && gl.primary.code === 'strong_downtrend_hold'; });
    const bk = { buyArm: 0, riseArm: 0, strength: 0, bySpt: {}, byLeg: {} };
    for (const s of blocked) {
        const m = s.metadata; const r = (m.sellGateLayer.rows || []).find((x) => x.id === 'strong_downtrend_hold') || {};
        const v = String(r.value || '');
        // 归类：最近一笔是买入（买入臂）> 短线在涨 / 主动买占优（短线臂）> 强度不够线
        const mm = /主动买\/卖10s=([\d.]+)\/([\d.]+)/.exec(v);
        const k = v.includes('最近一笔=买入') ? 'buyArm'
            : (v.includes('短线=上涨') || (mm && Number(mm[1]) > Number(mm[2])) ? 'riseArm' : 'strength');
        bk[k]++;
        const spt = (m.sellPointType || {}).type || '-'; bk.bySpt[spt] = (bk.bySpt[spt] || 0) + 1;
        bk.byLeg[A.legName(m.strategyId)] = (bk.byLeg[A.legName(m.strategyId)] || 0) + 1;
    }
    console.log(`    被第六门拦的留痕行 ${blocked.length}（首拦；最近一笔是买入 ${bk.buyArm} / 短线在涨或买占优 ${bk.riseArm} / 强度不够线 ${bk.strength}；类型 ${Object.entries(bk.bySpt).map(([k, v]) => `${k} ${v}`).join(' / ') || '—'}；腿 ${Object.entries(bk.byLeg).map(([k, v]) => `${k} ${v}`).join(' / ') || '—'}）`);
    if (B) {
        const bdt = B.sigs.filter((s) => DT.has(B.legIdOf((s.metadata || {}).strategyId)) && isExec(s));
        let bBlind = 0; let bBuy = 0;
        for (const s of bdt) { const t = tags(s.metadata); if (t.blind) bBlind++; if (t.buyTick) bBuy++; }
        console.log(`    对照：下跌止损成交 ${bdt.length} 笔｜盲卖 ${bBlind}｜fire 时最近一笔=买入 ${bBuy}`);
        // B. 票级对拍
        const toks = new Set([...Object.keys(A.perTok), ...Object.keys(B.perTok)]);
        const rows = [];
        for (const tok of toks) {
            const a = A.perTok[tok]; const b = B.perTok[tok];
            const pa = a && a.firstBuy ? a.sell - a.buy : null; const pb = b && b.firstBuy ? b.sell - b.buy : null;
            if (pa === null && pb === null) continue;
            const delta = (pa !== null && pb !== null) ? pa - pb : NaN;
            rows.push({ tok, symbol: (a || b).symbol, pa, pb, delta, a, b });
        }
        const changed = rows.filter((r) => !Number.isFinite(r.delta) || Math.abs(r.delta) > 1e-9).sort((x, y) => (Number.isFinite(x.delta) ? x.delta : 9) - (Number.isFinite(y.delta) ? y.delta : 9));
        let better = 0; let worse = 0; let same = 0; let sum = 0;
        for (const r of rows) { if (!Number.isFinite(r.delta)) continue; if (r.delta > 1e-9) better++; else if (r.delta < -1e-9) worse++; else same++; sum += r.delta; }
        console.log(`\n[B] 票级对拍（对对照）：票 ${rows.length}｜变好 ${better} / 变差 ${worse} / 不变 ${same}｜差合计 ${sum >= 0 ? '+' : ''}${f(sum)} B｜离场有变化的票 ${changed.length}`);
        const exitTxt = (X, P) => {
            if (!P || !P.firstBuy) return '未买入';
            if (!P.sells.length) return '买入未卖出';
            const last = P.sells[P.sells.length - 1];
            return `${relTxt(X.rel(P, last.ts))} ${P.sells.map((x) => x.name).join('→')}｜末笔浮盈 ${pct(last.pp)}｜盈亏 ${last && P.sell - P.buy >= 0 ? '+' : ''}${f(P.sell - P.buy)} B`;
        };
        const dtSellsOf = (P) => (P ? P.sells.filter((x) => DT.has(x.legId)) : []);
        const head = TOKEN ? changed.filter((r) => r.tok === String(TOKEN).toLowerCase()) : changed.slice(0, TOP);
        for (const r of head) {
            console.log(`\n${r.symbol} ${short(r.tok)}｜差 ${Number.isFinite(r.delta) ? (r.delta >= 0 ? '+' : '') + f(r.delta) + ' B' : '—'}`);
            console.log(`   对照离场：${exitTxt(B, r.b)}`);
            for (const x of dtSellsOf(r.b)) console.log(`      · 下跌止损成交 ${relTxt(B.rel(r.b, x.ts))} ${x.name}·${x.spt || '-'} 浮盈 ${pct(x.pp)}｜${tagTxt(x.tags)}`);
            console.log(`   本实验离场：${exitTxt(A, r.a)}`);
            for (const x of dtSellsOf(r.a)) console.log(`      · 下跌止损成交 ${relTxt(A.rel(r.a, x.ts))} ${x.name}·${x.spt || '-'} 浮盈 ${pct(x.pp)}｜${tagTxt(x.tags)}`);
        }
        if (!TOKEN && changed.length > TOP) console.log(`\n…其余 ${changed.length - TOP} 张省略（--top N 调整；变好的在列表末尾）`);
    }
    if (TOKEN) {
        const tok = String(TOKEN).toLowerCase();
        for (const [label, X] of [['本实验', A], ['对照', B]].filter(([, X]) => X)) {
            console.log(`\n[C] ${label}·${short(tok)} 全部卖信号`);
            const ss = X.sigs.filter((s) => String(s.token_address || '').toLowerCase() === tok).sort((x, y) => x.created_at.localeCompare(y.created_at));
            for (const s of ss) {
                const m = s.metadata || {};
                const r = ((m.sellGateLayer || {}).rows || []).find((x) => x.id === 'strong_downtrend_hold') || {};
                console.log(`   ${s.created_at.slice(5, 23)} ${String(X.legName(m.strategyId)).padEnd(8)} ${m.execution_status || ''} 浮盈 ${pct(Number(m.profitPercent))}｜${m.sellDebounce ? (m.sellDebounce.mode === 'bypass' ? '立即卖' : tagTxt(tags(m))) : '无去抖留痕'}` +
                    `${m.sellPointType ? '｜' + m.sellPointType.type : ''}${r.value ? '｜第六门 ' + r.value + ' → ' + (r.blocked ? '🚫' : (r.hit ? '命中·未激活' : '✓')) : ''}${r.line ? '｜线 ' + r.line : ''}`);
            }
        }
    }
    process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
