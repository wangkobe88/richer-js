#!/usr/bin/env node
// burst 激活臂 vs 基线·逐票对拍（只读；182 跑）：票集合差异 / 首买类型与时刻变化 / 分类型回合表 / burst 类型回合的买卖明细
// 用法：RJ_ROOT=<工作树> node scripts/tmp-gd-burst-compare.cjs <实验臂id> <基底id>
'use strict';
const path = require('path');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const { ExperimentStatsService } = require(path.join(R, 'src/web/services/ExperimentStatsService.js'));
const { attributeRounds } = require(path.join(R, 'scripts/tmp-round-pnl.cjs'));
const [NEW, SRC] = process.argv.slice(2);
if (!NEW || !SRC) { console.error('用法：node scripts/tmp-gd-burst-compare.cjs <实验臂id> <基底id>'); process.exit(2); }
const lower = (s) => String(s || '').toLowerCase();
const fmtAge = (s) => (s == null ? '-' : s >= 3600 ? `${(s / 3600).toFixed(1)}h` : s >= 60 ? `${(s / 60).toFixed(1)}m` : `${Math.round(s)}s`);
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);

async function allById(mk) {
  const out = []; let cur = null;
  for (;;) {
    let q = mk(); if (cur !== null) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(error.message);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

async function load(db, svc, expId) {
  const trades = await allById(() => db.from('trades').select('*').eq('experiment_id', expId));
  const sigs = await allById(() => db.from('strategy_signals').select('id,token_address,token_symbol,signal_type,action,reason,created_at,executed,metadata').eq('experiment_id', expId));
  const sigById = new Map(sigs.map((s) => [String(s.id), s]));
  const okT = trades.filter((t) => t.trade_status === 'success');
  const byTok = new Map();
  for (const t of okT) { const a = lower(t.token_address); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
  const tokens = new Map();
  for (const [a, rows] of byTok) {
    const official = svc.calculateTokenPnL(rows[0].token_address, trades);
    const offPnl = official ? official.totalReceived + official.remainingCost - official.totalSpent : 0;
    const mine = attributeRounds(rows, (buy) => { const sid = buy.metadata && buy.metadata.signalId ? String(buy.metadata.signalId) : null; return sid && sigById.has(sid) ? { type: sid } : null; });
    if (Math.abs(mine.tokenPnl - offPnl) > 1e-9) throw new Error(`对账失败 ${expId.slice(0, 8)} ${a}: ${mine.tokenPnl} ≠ ${offPnl}`);
    const rounds = mine.rounds.map((r) => { const s = sigById.get(r.type); const tf = (s && s.metadata && s.metadata.trendFactors) || {}; return { sigId: r.type, at: s ? s.created_at : null, leg: s && s.metadata && s.metadata.signalGate ? s.metadata.signalGate.legId : null, type: s && s.metadata && s.metadata.pointType ? s.metadata.pointType.type : 'unknown', cost: r.cost, pnl: r.pnl, roiPct: r.roiPct, ageSec: tf.tokenAgeSec != null ? Math.round(tf.tokenAgeSec) : null, curVs: tf.currentVsLaunchPct != null ? Number(tf.currentVsLaunchPct) : null, mcapBnb: tf.marketCap != null ? Number(tf.marketCap) : null }; });
    rounds.sort((x, y) => String(x.at).localeCompare(String(y.at)));
    const sells = rows.filter((t) => t.trade_direction !== 'buy').map((t) => { const s = t.metadata && t.metadata.signalId ? sigById.get(String(t.metadata.signalId)) : null; return { at: t.created_at, bnb: Number(t.output_amount || 0), reason: s ? s.reason : (t.metadata && (t.metadata.stallClose ? 'stallClose' : (t.metadata.stopLoss ? 'stopLoss' : (t.metadata.cheatExit ? 'cheatExit' : '硬出口/毕业/强平')))) || '-' }; }).sort((x, y) => String(x.at).localeCompare(String(y.at)));
    tokens.set(a, { a, sym: rows[0].token_symbol || (sigById.get(rounds[0] && rounds[0].sigId) || {}).token_symbol || '', pnl: offPnl, ret: official ? official.returnRate : null, spent: official ? official.totalSpent : 0, rounds, sells });
  }
  return { tokens, sigs };
}

(async () => {
  const db = dbManager.getClient();
  const svc = new ExperimentStatsService();
  const A = await load(db, svc, NEW);
  const B = await load(db, svc, SRC);
  const sum = (m) => [...m.values()].reduce((s, t) => s + t.pnl, 0);
  console.log(`臂 ${NEW}：${A.tokens.size} 票 Σ ${f4(sum(A.tokens))} B｜基底 ${SRC}：${B.tokens.size} 票 Σ ${f4(sum(B.tokens))} B｜Δ ${f4(sum(A.tokens) - sum(B.tokens))} B（逐票对账全部通过）`);
  const added = [...A.tokens.keys()].filter((a) => !B.tokens.has(a));
  const lost = [...B.tokens.keys()].filter((a) => !A.tokens.has(a));
  const changed = [...A.tokens.keys()].filter((a) => B.tokens.has(a) && JSON.stringify(A.tokens.get(a).rounds.map((r) => [r.type, r.at])) !== JSON.stringify(B.tokens.get(a).rounds.map((r) => [r.type, r.at])));
  const pnlChanged = [...A.tokens.keys()].filter((a) => B.tokens.has(a) && Math.abs(A.tokens.get(a).pnl - B.tokens.get(a).pnl) > 1e-9);
  console.log(`\n新增买入 ${added.length} 张：`);
  for (const a of added) { const t = A.tokens.get(a); console.log(`  + ${t.sym} ${a}｜回合 ${t.rounds.map((r) => `${r.type}@age${fmtAge(r.ageSec)}/+${r.curVs == null ? '-' : r.curVs.toFixed(1)}%`).join('，')}｜整票 ${f4(t.pnl)} B（${t.ret == null ? '-' : Number(t.ret).toFixed(1) + '%'}）`); }
  console.log(`丢失买入 ${lost.length} 张：` + lost.map((a) => `${B.tokens.get(a).sym} ${a}`).join('、'));
  console.log(`首买类型 / 时刻变化 ${changed.length} 张：`);
  for (const a of changed) { const x = A.tokens.get(a); const y = B.tokens.get(a); console.log(`  ~ ${x.sym} ${a}｜${y.rounds.map((r) => `${r.type}@${r.at}`).join('，')}（${f4(y.pnl)} B）→ ${x.rounds.map((r) => `${r.type}@${r.at}`).join('，')}（${f4(x.pnl)} B）`); }
  console.log(`整票盈亏有变化 ${pnlChanged.length} 张（含上面的类型变化）：ΣΔ ${f4(pnlChanged.reduce((s, a) => s + A.tokens.get(a).pnl - B.tokens.get(a).pnl, 0))} B`);
  for (const [name, X] of [['臂', A], ['基底', B]]) {
    const by = {};
    for (const t of X.tokens.values()) for (const r of t.rounds) { const o = (by[r.type] = by[r.type] || { n: 0, w: 0, pnl: 0, cost: 0 }); o.n++; o.cost += r.cost; o.pnl += r.pnl; if (r.pnl > 1e-12) o.w++; }
    console.log(`\n${name}回合口径分类型：`);
    for (const [k, o] of Object.entries(by).sort((x, y) => y[1].pnl - x[1].pnl)) console.log(`  ${k.padEnd(28)} ${String(o.n).padStart(3)} 回合｜胜率 ${(o.w / o.n * 100).toFixed(1)}%｜净额 ${f4(o.pnl)} B｜收益率 ${(o.pnl / o.cost * 100).toFixed(1)}%`);
  }
  console.log('\n臂里 burst 类型的回合与卖出明细：');
  for (const t of A.tokens.values()) {
    const br = t.rounds.filter((r) => r.type === 'activity_burst');
    if (!br.length) continue;
    console.log(`  ${t.sym} ${t.a}`);
    for (const r of t.rounds) console.log(`     买入 ${r.at}｜${r.type} ${r.leg}｜票龄 ${fmtAge(r.ageSec)}｜+${r.curVs == null ? '-' : r.curVs.toFixed(1)}%｜市值 ${r.mcapBnb == null ? '-' : r.mcapBnb.toFixed(1)}B｜成本 ${r.cost.toFixed(2)}｜回合 ${f4(r.pnl)} B（${r.roiPct.toFixed(1)}%）`);
    for (const s of t.sells) console.log(`     卖出 ${s.at}｜${s.reason}｜得 ${s.bnb.toFixed(4)} B`);
    console.log(`     整票 ${f4(t.pnl)} B（${t.ret == null ? '-' : Number(t.ret).toFixed(1) + '%'}）`);
  }
  // 信号行：类型分布（含被拦 / 丢弃）
  const dist = (X) => { const o = {}; for (const s of X.sigs) { if (s.signal_type !== 'BUY') continue; const ty = (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'normal'; const st = s.executed ? '成交' : ((s.metadata && s.metadata.execution_status === 'blocked') ? '丢弃/拦' : '拒'); const k = `${ty}·${st}`; o[k] = (o[k] || 0) + 1; } return o; };
  console.log('\nBUY 信号行分布 臂：', JSON.stringify(dist(A)));
  if (process.env.GD_JSON) {
    const dump = (X) => [...X.tokens.values()].map((t) => ({ a: t.a, sym: t.sym, pnl: t.pnl, ret: t.ret, spent: t.spent, rounds: t.rounds, sells: t.sells }));
    const burstRows = A.sigs.filter((s) => s.signal_type === 'BUY' && (s.metadata.pointType || {}).type === 'activity_burst').map((s) => ({ a: lower(s.token_address), sym: s.token_symbol, at: s.created_at, executed: s.executed, leg: s.metadata.signalGate && s.metadata.signalGate.legId, xr: s.metadata.execution_reason || null, ageSec: s.metadata.trendFactors && s.metadata.trendFactors.tokenAgeSec != null ? Math.round(s.metadata.trendFactors.tokenAgeSec) : null, curVs: s.metadata.trendFactors && s.metadata.trendFactors.currentVsLaunchPct != null ? Number(s.metadata.trendFactors.currentVsLaunchPct) : null, blocked: ((s.metadata.factorCheck && s.metadata.factorCheck.gates) || []).filter((g) => g.blocked === true).map((g) => g.id) }));
    require('fs').writeFileSync(process.env.GD_JSON, JSON.stringify({ arm: NEW, base: SRC, armTokens: dump(A), baseTokens: dump(B), distArm: dist(A), distBase: dist(B), burstRows }));
    console.log('JSON_WRITTEN ' + process.env.GD_JSON);
  }
  console.log('BUY 信号行分布 基底：', JSON.stringify(dist(B)));
  process.exit(0);
})().catch((x) => { console.error('FATAL ' + (x.stack || x.message)); process.exit(1); });
