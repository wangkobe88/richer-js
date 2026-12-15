#!/usr/bin/env node
/**
 * T319 续二 A/B 对拍（182 跑，只读）：实验臂（做市币-早买待确认）对**同代码同树基线**逐票对比 + 早买回合归因。
 * 两条铁律与 scripts/tmp-round-pnl.cjs 相同：① 票级盈亏直接调 ExperimentStatsService.calculateTokenPnL（引擎同一函数）；
 * ② 回合盈亏之和逐票 = 票级盈亏（容差 1e-9），对不上立即 throw。
 * 回合 = 一笔买入到下一笔买入之间的全部卖出（与 attributeRounds 同一排序、同序对齐）。早买回合按结局分四类：
 *   exit      被「前提未确认离场」卖出（时限内前提条件没成立）
 *   exitGate  被「前提不成立离场」卖出（前提成立但确认帧补门被拒——第二轮起）
 *   fastOther 时限内（≤ 时限 + 0.5s）被别的卖腿 / 硬出口卖出
 *   confirmed 持有时长超过时限且不是被前提离场卖出的（= 前提已成立，常规卖腿体系接管）
 *   open      到回放结束都没卖出
 * 另报：前提离场后同一票又被普通做市腿买回（回补）的回合；共同票里「实验臂早买且确认 / 基线普通做市买」的入场价差。
 * 用法：node scripts/mm-early-study/compare-ab-confirm.cjs <标签>=<基线id>:<实验臂id> [...]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const { ExperimentStatsService } = require(path.join(ROOT, 'src/web/services/ExperimentStatsService'));
const { attributeRounds } = require(path.join(ROOT, 'scripts/tmp-round-pnl.cjs'));
const DEF = require('./ab-definition-confirm.cjs');
const TYPE_ID = DEF.TYPE_ID, REG_ID = DEF.CONFIRM_TYPE_ID;
const EPS = 1e-9;
const EXIT_MARK = '前提未确认离场';      // 超时仍未确认
const GATE_MARK = '前提不成立离场';      // 确认帧补门被拒（第二轮起）
const sgn = (x, n = 4) => (x >= 0 ? '+' : '') + x.toFixed(n);
const med = (a) => { const x = a.filter((v) => v != null && Number.isFinite(v)).sort((p, q) => p - q); return x.length ? x[x.length >> 1] : null; };
const ts = (t) => Date.parse(t.created_at || t.executed_at);

async function fetchAll(fn) {
  const out = []; let from = 0;
  for (;;) { const { data, error } = await fn(from); if (error) throw new Error(error.message); out.push(...(data || [])); if (!data || data.length < 1000) break; from += data.length; if (from > 400000) throw new Error('分页护栏'); }
  return out;
}

async function attribute(db, svc, expId) {
  const trades = await fetchAll((from) => db.from('trades').select('*').eq('experiment_id', expId).order('id', { ascending: true }).range(from, from + 999));
  const sigs = await fetchAll((from) => db.from('strategy_signals').select('id,token_address,token_symbol,action,executed,created_at,reason,metadata')
    .eq('experiment_id', expId).eq('executed', true).order('id', { ascending: true }).range(from, from + 999));
  const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
  const okT = trades.filter(engineOk);
  const tokens = [...new Set(okT.map((t) => t.token_address))];
  const buysByTok = new Map(); const reasonById = new Map();
  for (const s of sigs) {
    const a = String(s.token_address);
    if (s.id != null) reasonById.set(String(s.id), s.reason);
    if (s.action !== 'buy') continue;
    if (!buysByTok.has(a)) buysByTok.set(a, []);
    buysByTok.get(a).push({ ts: Date.parse(s.created_at), type: (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'unknown', sym: s.token_symbol,
      cv: s.metadata && s.metadata.trendFactors ? s.metadata.trendFactors.currentVsLaunchPct : null, age: s.metadata && s.metadata.trendFactors ? s.metadata.trendFactors.tokenAgeSec : null });
  }
  const sellReason = (t) => (t.signal_id != null ? reasonById.get(String(t.signal_id)) : null) || null;
  const perToken = new Map(); const byType = new Map(); const roundsAll = []; let unmatched = 0;
  const note = (type, r) => {
    if (!byType.has(type)) byType.set(type, { n: 0, w: 0, pnl: 0, cost: 0, rois: [] });
    const s = byType.get(type);
    s.n++; s.cost += r.cost; s.pnl += r.pnl; s.rois.push(r.roiPct); if (r.pnl > EPS) s.w++;
  };
  for (const a of tokens) {
    const rows = okT.filter((t) => t.token_address === a);
    const pool = [...(buysByTok.get(a) || [])];
    const consumed = [];
    const mine = attributeRounds(rows, (buy) => {
      const b = Date.parse(buy.created_at); let best = -1, bestD = 3000;
      for (let i = 0; i < pool.length; i++) { const d = Math.abs(pool[i].ts - b); if (d < bestD) { bestD = d; best = i; } }
      if (best < 0) { unmatched++; return null; }
      const sig = pool.splice(best, 1)[0]; consumed.push(sig); return sig;
    });
    const official = svc.calculateTokenPnL(a, trades);
    const offPnl = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
    if (Math.abs(mine.tokenPnl - offPnl) > EPS) throw new Error(`对账失败 ${expId.slice(0, 8)} 票 ${a}：回合口径 ${mine.tokenPnl} ≠ 引擎官方 ${offPnl}`);
    perToken.set(a, offPnl);
    // 回合的买卖行（与 attributeRounds 同一排序 → 同序对齐）
    const sorted = [...rows].sort((x, y) => (ts(x) - ts(y)) || (new Date(x.executed_at || 0) - new Date(y.executed_at || 0)) || String(x.id).localeCompare(String(y.id)));
    const raw = []; let cur = null;
    for (const t of sorted) {
      if (t.trade_direction === 'buy' || t.trade_direction === 'BUY') {
        if (!(Number(t.output_amount || 0) > 0)) continue;
        cur = { buy: t, sells: [] }; raw.push(cur);
      } else if (cur) cur.sells.push(t);
    }
    if (raw.length !== mine.rounds.length) throw new Error(`回合数对不齐 ${expId.slice(0, 8)} ${a}：${raw.length} ≠ ${mine.rounds.length}`);
    mine.rounds.forEach((r, i) => {
      const c = consumed[i] || {}; const rw = raw[i];
      const reasons = rw.sells.map(sellReason);
      const holdSec = rw.sells.length ? (ts(rw.sells[0]) - ts(rw.buy)) / 1000 : null;
      const rec = { addr: a, sym: r.sym || c.sym, type: r.type, pnl: r.pnl, roi: r.roiPct, cost: r.cost, cv: c.cv, age: c.age, idx: i,
        holdSec, reasons, exitByGate: reasons.some((x) => String(x || '').includes(GATE_MARK)), soldOut: r.remainingCost <= EPS };
      rec.exitByPremise = rec.exitByGate || reasons.some((x) => String(x || '').includes(EXIT_MARK));
      if (rec.type === TYPE_ID) rec.cls = rec.exitByGate ? 'exitGate' : rec.exitByPremise ? 'exit' : (holdSec == null ? 'open' : (holdSec <= DEF.TIMEOUT_SEC + 0.5 ? 'fastOther' : 'confirmed'));
      roundsAll.push(rec); note(rec.type, rec);
    });
  }
  const rets = tokens.map((a) => svc.calculateTokenPnL(a, trades)).filter(Boolean);
  const st = svc.calculateStatsFromReturns(rets);
  return { perToken, byType, st, rounds: roundsAll, unmatched, nTrades: okT.length };
}

const fmtType = (s) => `${s.n} 回合 胜 ${s.w}（${(100 * s.w / Math.max(1, s.n)).toFixed(0)}%）净 ${sgn(s.pnl)} B ROI ${((s.pnl / Math.max(1e-9, s.cost)) * 100).toFixed(2)}%`;

(async () => {
  const db = await dbManager.getClient();
  const svc = new ExperimentStatsService();
  const grand = { d: 0 };
  for (const spec of process.argv.slice(2)) {
    const [label, rest] = spec.split('='); const [baseId, armId] = rest.split(':');
    const B = await attribute(db, svc, baseId); const A = await attribute(db, svc, armId);
    const sum = (m) => [...m.values()].reduce((s, v) => s + v, 0);
    const wins = (m) => [...m.values()].filter((v) => v > EPS).length;
    const both = [...A.perToken.keys()].filter((a) => B.perToken.has(a));
    const same = both.filter((a) => Math.abs(A.perToken.get(a) - B.perToken.get(a)) <= EPS);
    const changed = both.filter((a) => Math.abs(A.perToken.get(a) - B.perToken.get(a)) > EPS);
    const onlyArm = [...A.perToken.keys()].filter((a) => !B.perToken.has(a));
    const onlyBase = [...B.perToken.keys()].filter((a) => !A.perToken.has(a));
    const s = (arr, m) => arr.reduce((x, a) => x + m.get(a), 0);
    const d = s(onlyArm, A.perToken) + s(changed, A.perToken) - s(changed, B.perToken) - s(onlyBase, B.perToken);
    grand.d += d;
    const line = (name, X) => `${name} ${X.st.totalTokens} 票 胜 ${X.st.profitCount}（${Number(X.st.winRate).toFixed(1)}%）净额 ${sgn(X.st.bnbChange)} B 收益率 ${Number(X.st.totalReturn).toFixed(2)}%`;
    console.log(`\n━━ ${label} ━━ 基线 ${baseId.slice(0, 8)}：${line('基线', B)}`);
    console.log(`               实验臂 ${armId.slice(0, 8)}：${line('实验臂', A)} ｜ **Δ ${sgn(d)} B**`);
    console.log(`  逐票：共同且逐位相同 ${same.length} ｜ 共同但变化 ${changed.length}（实验 ${sgn(s(changed, A.perToken))} / 基线 ${sgn(s(changed, B.perToken))}，Δ ${sgn(s(changed, A.perToken) - s(changed, B.perToken))}；变好 ${changed.filter((a) => A.perToken.get(a) - B.perToken.get(a) > EPS).length} / 变差 ${changed.filter((a) => B.perToken.get(a) - A.perToken.get(a) > EPS).length}）`
      + ` ｜ 仅实验臂 ${onlyArm.length}（${sgn(s(onlyArm, A.perToken))}，胜 ${wins(new Map(onlyArm.map((a) => [a, A.perToken.get(a)])))}）｜ 仅基线 ${onlyBase.length}（基线 ${sgn(s(onlyBase, B.perToken))}）｜ 买信号未匹配 ${A.unmatched + B.unmatched}`);

    // ── 分类型回合：两臂对照 ──
    const types = [...new Set([...A.byType.keys(), ...B.byType.keys()])].sort((x, y) => (B.byType.get(y)?.n || 0) - (B.byType.get(x)?.n || 0));
    console.log('  分类型回合（基线 → 实验臂）：');
    for (const t of types) {
      const b = B.byType.get(t), a = A.byType.get(t);
      console.log(`    ${t.padEnd(30)} ${b ? fmtType(b) : '零回合'}\n    ${''.padEnd(30)} → ${a ? fmtType(a) : '零回合'}${t === REG_ID && a && b ? ` ｜ Δ ${sgn(a.pnl - b.pnl)} B（回合 ${b.n} → ${a.n}）` : ''}`);
    }

    // ── 早买回合归因 ──
    const E = A.rounds.filter((r) => r.type === TYPE_ID);
    if (!E.length) { console.log(`  早买回合（${TYPE_ID}）：零回合——先查实验臂启动横幅是否启用机制 / 激活段是否含本类型`); }
    else {
      const agg = (arr) => ({ n: arr.length, w: arr.filter((r) => r.pnl > EPS).length, pnl: arr.reduce((x, r) => x + r.pnl, 0), cost: arr.reduce((x, r) => x + r.cost, 0),
        medRoi: med(arr.map((r) => r.roi)), medHold: med(arr.map((r) => r.holdSec)) });
      const f = (x) => `${String(x.n).padStart(4)} 回合 胜 ${String(x.w).padStart(3)}（${(100 * x.w / Math.max(1, x.n)).toFixed(0).padStart(3)}%）净 ${sgn(x.pnl).padStart(8)} B 逐轮中位 ${x.medRoi == null ? '—' : sgn(x.medRoi, 1) + '%'}`;
      const tot = agg(E);
      console.log(`  早买回合（${TYPE_ID}）：${f(tot)} B 成本 ${tot.cost.toFixed(2)} B ROI ${((tot.pnl / Math.max(1e-9, tot.cost)) * 100).toFixed(2)}%`);
      for (const cls of ['exit', 'exitGate', 'fastOther', 'confirmed', 'open']) {
        const x = agg(E.filter((r) => r.cls === cls));
        if (!x.n) continue;
        console.log(`    ${cls.padEnd(10)} ${f(x)} ｜ 持有中位 ${x.medHold == null ? '—' : x.medHold.toFixed(1)}s`);
        if (cls === 'exitGate') {
          const why = {}; for (const r of E.filter((x) => x.cls === cls)) { const m = /确认腿的门拒 ([^)]+)/.exec((r.reasons.find((x) => String(x || '').includes(GATE_MARK)) || '')); why[m ? m[1] : '?'] = (why[m ? m[1] : '?'] || 0) + 1; }
          console.log('      确认帧门拒的拒因：' + Object.entries(why).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k}×${n}`).join('，'));
        }
      }
      const cvs = E.map((r) => r.cv).filter((v) => v != null), ages = E.map((r) => r.age).filter((v) => v != null).sort((x, y) => x - y);
      console.log(`    入场：较发行价涨幅中位 ${cvs.length ? med(cvs).toFixed(1) + '%' : '—'}（${cvs.length ? Math.min(...cvs).toFixed(0) : '—'}~${cvs.length ? Math.max(...cvs).toFixed(0) : '—'}%）｜ 票龄中位 ${ages.length ? ages[ages.length >> 1] : '—'}s`);
      const holds = E.filter((r) => r.cls === 'exit').map((r) => r.holdSec).filter((v) => v != null);
      if (holds.length) console.log(`    前提离场持有时长：中位 ${med(holds).toFixed(2)}s 最短 ${Math.min(...holds).toFixed(2)}s 最长 ${Math.max(...holds).toFixed(2)}s（时限 ${DEF.TIMEOUT_SEC}s；明显超时 = 时限扫描/成交延迟）`);
      const exitReasons = {}; for (const r of E.filter((x) => x.cls === 'fastOther')) for (const x of r.reasons) exitReasons[x || '未知'] = (exitReasons[x || '未知'] || 0) + 1;
      if (Object.keys(exitReasons).length) console.log('    时限内被别的腿卖出的腿：' + Object.entries(exitReasons).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${String(k).slice(0, 34)}×${n}`).join('，'));
      // 回补：前提离场后同一票又被买回
      const re = [];
      for (const r of E.filter((x) => x.cls === 'exit')) {
        const later = A.rounds.filter((x) => x.addr === r.addr && x.idx > r.idx);
        for (const l of later) re.push({ first: later.indexOf(l) === 0, r: l });
      }
      const reAll = re.map((x) => x.r), reMM = reAll.filter((r) => r.type === REG_ID);
      if (reAll.length) console.log(`    回补：前提离场后同一票又被买回 ${new Set(reAll.map((r) => r.addr)).size} 票 / ${reAll.length} 回合（其中普通做市腿 ${reMM.length} 回合：胜 ${reMM.filter((r) => r.pnl > EPS).length} 净 ${sgn(reMM.reduce((x, r) => x + r.pnl, 0))} B；全部回补回合净 ${sgn(reAll.reduce((x, r) => x + r.pnl, 0))} B）`);
      if (reAll.length) { const legs = {}; for (const r of reAll) for (const x of r.reasons) legs[String(x || '未知').slice(0, 30)] = (legs[String(x || '未知').slice(0, 30)] || 0) + 1; console.log('    回补回合的离场腿：' + Object.entries(legs).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k}×${n}`).join('，') + ' ｜ 回补回合对基线同票：' + [...new Set(reAll.map((r) => r.addr))].map((ad) => { const b = B.rounds.find((x) => x.addr === ad && x.type === REG_ID); const rr = reAll.filter((x) => x.addr === ad); return `${ad.slice(0, 10)}(实验 ${sgn(rr.reduce((x, r) => x + r.pnl, 0), 3)}/基线 ${b ? sgn(b.pnl, 3) : '无'})`; }).join(' ')); }
      // 确认 / 未确认 的逐票明细（按回合盈亏排序，各取前后几条）
      const show = (title, arr, n) => { if (!arr.length) return; const list = [...arr].sort((x, y) => y.pnl - x.pnl); const pick = list.length <= n ? list : [...list.slice(0, Math.ceil(n / 2)), ...list.slice(-Math.floor(n / 2))];
        console.log(`    ${title}（共 ${arr.length}，列最好/最差各 ${Math.floor(n / 2)}）：` + pick.map((r) => `${String(r.sym || '').slice(0, 10)}(${sgn(r.pnl, 3).replace('+', '')},${r.roi.toFixed(0)}%,${r.holdSec == null ? 'open' : r.holdSec.toFixed(1) + 's'})`).join(' ')); };
      show('前提离场回合', E.filter((r) => r.cls === 'exit'), 12);
      show('确认后持有回合', E.filter((r) => r.cls === 'confirmed'), 12);
    }

    // ── 共同票：实验臂早买（确认 / 时限内被别的腿卖）vs 基线普通做市买 —— 入场价差 ──
    const pairs = [];
    for (const a of changed) {
      const e = A.rounds.find((r) => r.addr === a && r.type === TYPE_ID && r.cls !== 'exit');
      const b = B.rounds.find((r) => r.addr === a && r.type === REG_ID);
      if (e && b && e.cv != null && b.cv != null) pairs.push({ a, e, b, d: A.perToken.get(a) - B.perToken.get(a) });
    }
    if (pairs.length) {
      const saved = pairs.map((p) => (1 - (Number(p.e.cv) + 100) / (Number(p.b.cv) + 100)) * 100);
      console.log(`  共同票「实验臂早买且未前提离场 / 基线普通做市买」${pairs.length} 票：入场涨幅中位 实验 ${med(pairs.map((p) => Number(p.e.cv))).toFixed(1)}% vs 基线 ${med(pairs.map((p) => Number(p.b.cv))).toFixed(1)}%（入场价低中位 ${med(saved).toFixed(1)}%）｜ 该批票级 Δ ${sgn(pairs.reduce((x, p) => x + p.d, 0))} B（变好 ${pairs.filter((p) => p.d > EPS).length} / 变差 ${pairs.filter((p) => p.d < -EPS).length}）`);
    }
    if (changed.length) console.log('  盈亏变化的共同票：' + changed.map((a) => `${a.slice(0, 10)}(${sgn(B.perToken.get(a), 3)}→${sgn(A.perToken.get(a), 3)})`).join(' '));
    if (onlyBase.length) console.log('  仅基线有的票（实验臂没买到）：' + onlyBase.map((a) => `${a.slice(0, 10)}(${sgn(B.perToken.get(a), 3)})`).join(' '));
    if (onlyArm.length) console.log(`  仅实验臂有的票：${onlyArm.map((a) => `${a.slice(0, 10)}(${sgn(A.perToken.get(a), 3)}${A.rounds.find((r) => r.addr === a && r.cls === 'exit') ? ',前提离场' : ''})`).join(' ')}`);
  }
  console.log(`\n━━ 全部窗口合计 Δ ${sgn(grand.d)} B`);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
