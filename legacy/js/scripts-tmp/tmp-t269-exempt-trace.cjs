#!/usr/bin/env node
/**
 * T269·豁免留痕（一次性 tmp 脚本；182 跑，只读）：某实验里**门行带指定豁免码**的卖信号（成交与被别的门拦的都算），
 * 逐票列出——首次豁免时刻 / 腿 / 卖出点位类型 / 当时浮盈 / 本实验离场（腿·浮盈·盈亏）与对照实验的离场，按票级盈亏差排序。
 * 用法：node scripts/tmp-t269-exempt-trace.cjs <实验id> [对照实验id] [--gate strong_downtrend_hold] [--exempt straight_dump]
 *   缺省=直线砸盘豁免（第六门 straight_dump）；冲高落袋腿豁免用 --gate famous_hold --exempt spike_trim（三个在场门同一码，
 *   按 token 去重）。⚠连续拦截 per (token, 腿) 只落首行 blocked 行——成交行每笔都落；本脚本按票聚合。
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const argv = process.argv.slice(2);
const EXP = argv[0];
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const BASE = argv[1] && !argv[1].startsWith('--') ? argv[1] : null;
const GATE = argOf('--gate', 'strong_downtrend_hold');
const EXEMPT = argOf('--exempt', 'straight_dump');
if (!EXP) { console.error('用法：node scripts/tmp-t269-exempt-trace.cjs <实验id> [对照实验id] [--gate <门行 id>] [--exempt <豁免码>]'); process.exit(2); }
const f = (x, n = 4) => (Number.isFinite(x) ? x.toFixed(n) : '—');
const pct = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '—');
const short = (a) => String(a || '').slice(0, 6) + '…' + String(a || '').slice(-4);
const ID_LABEL = { stallStop: '断流止损', mmShapeBreak: '做市破位', downtrendStopA: '下跌止损A', downtrendStopB: '下跌止损B', downtrendStopF: '下跌止损F',
  hardStopLoss: '硬止损', graduationTakeProfit1: '毕业①', graduationTakeProfit2: '毕业②', spikeUpTrim: '尖刺上涨', profitTakeProfit100: '收益100%止盈',
  weakZhuangTime60: '弱庄1min', weakZhuangTime180: '弱庄3min', weakZhuangTime300: '弱庄5min', weakZhuangProfit50: '弱庄涨50%' };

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
  const sigLeg = new Map();
  for (const s of sigs) { const m = s.metadata || {}; sigLeg.set(s.id, { id: m.strategyId, pp: Number(m.profitPercent), m }); }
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
      const sl = t.signal_id ? sigLeg.get(t.signal_id) : null;
      P.sells.push({ ts: t.created_at, bnb: Number(t.output_amount), id: sl ? sl.id : null,
        name: sl ? legName(sl.id) : ((t.metadata && t.metadata.signalId) ? '收尾强平' : '强平/无信号'),
        pp: sl && Number.isFinite(sl.pp) ? sl.pp : Number(t.metadata && Number(t.metadata.profitPercent)) });
    }
  }
  for (const P of Object.values(perTok)) P.sells.sort((x, y) => x.ts.localeCompare(y.ts));
  const hit = new Map();
  for (const s of sigs) {
    const m = s.metadata || {};
    const gl = m.sellGateLayer;
    const grow = gl && Array.isArray(gl.rows) ? gl.rows.find((r) => r.id === GATE) : null;
    if (!grow || grow.exempt !== EXEMPT) continue;
    const tok = String(s.token_address || '').toLowerCase();
    const H = hit.get(tok) || { tok, symbol: s.token_symbol, rows: [], byLeg: {} };
    H.rows.push({ ts: s.created_at, leg: legName(m.strategyId), spt: m.sellPointType && m.sellPointType.type, pp: Number(m.profitPercent),
      value: grow.value, status: m.execution_status || (s.executed === true || s.executed === 'true' ? 'executed' : ''), rule: gl.primary && gl.primary.code });
    H.byLeg[legName(m.strategyId)] = (H.byLeg[legName(m.strategyId)] || 0) + 1;
    hit.set(tok, H);
  }
  const exitOf = (tok) => {
    const P = perTok[tok];
    if (!P || !P.firstBuy) return null;
    const last = P.sells[P.sells.length - 1];
    return { pnl: P.sell - P.buy, seq: P.sells.map((x) => x.name).join('→'), lastPP: last ? last.pp : NaN, lastTs: last ? last.ts : null,
      rel: (iso) => P.firstBuy ? ((new Date(iso).getTime() - new Date(P.firstBuy).getTime()) / 1000) : NaN };
  };
  return { name: e.data && e.data[0] && e.data[0].experiment_name, pack: row ? `${row.name} v${row.version}` : '?', perTok, hit, exitOf, legName };
}

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const A = await load(db, EXP);
  const B = BASE ? await load(db, BASE) : null;
  const relTxt = (sec) => (Number.isFinite(sec) ? (sec >= 0 ? '+' : '') + sec.toFixed(0) + 's' : '—');
  console.log(`══ 实验 ${A.name}（${EXP.slice(0, 8)}）｜包 ${A.pack}｜门行 ${GATE} 带豁免码 ${EXEMPT} 的票 ${A.hit.size} 张` + (B ? `｜对照 ${B.name}（${BASE.slice(0, 8)}）` : ''));
  const list = [...A.hit.values()].map((H) => {
    const ea = A.exitOf(H.tok); const eb = B ? B.exitOf(H.tok) : null;
    return { H, ea, eb, delta: ea && eb ? ea.pnl - eb.pnl : NaN };
  }).sort((x, y) => (Number.isFinite(x.delta) ? x.delta : 9) - (Number.isFinite(y.delta) ? y.delta : 9));
  let dSum = 0; let dN = 0; let better = 0; let worse = 0; let same = 0;
  for (const { H, ea, eb, delta } of list) {
    const first = H.rows[0];
    console.log(`\n${H.symbol} ${short(H.tok)} ｜首次豁免 ${ea ? relTxt(ea.rel(first.ts)) : first.ts.slice(5, 19)} ${first.leg}·${first.spt || '-'} 浮盈 ${pct(first.pp)}｜豁免行 ${H.rows.length}（${Object.entries(H.byLeg).map(([k, v]) => `${k}×${v}`).join(' ')}）｜状态 ${[...new Set(H.rows.map((r) => r.status + (r.rule ? '(' + r.rule + ')' : '')))].join(',')}`);
    console.log(`   ${first.value || ''}`);
    console.log(`   本实验离场：${ea ? `${relTxt(ea.rel(ea.lastTs))} ${ea.seq || '(未卖出)'}｜末笔浮盈 ${pct(ea.lastPP)}｜盈亏 ${ea.pnl >= 0 ? '+' : ''}${f(ea.pnl)} B` : '未买入'}`);
    if (B) console.log(`   对照离场：${eb ? `${eb.seq || '(未卖出)'}｜末笔浮盈 ${pct(eb.lastPP)}｜盈亏 ${eb.pnl >= 0 ? '+' : ''}${f(eb.pnl)} B` : '未买入'}` + (Number.isFinite(delta) ? `｜差 ${delta >= 0 ? '+' : ''}${f(delta)} B` : ''));
    if (Number.isFinite(delta)) { dSum += delta; dN++; if (delta > 1e-9) better++; else if (delta < -1e-9) worse++; else same++; }
  }
  console.log(`\n汇总：带豁免行的票 ${list.length} 张｜票级差（对对照）合计 ${dSum >= 0 ? '+' : ''}${f(dSum)} B（变好 ${better} / 变差 ${worse} / 不变 ${same}${dN < list.length ? `／无可比对照 ${list.length - dN}` : ''}）`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
