#!/usr/bin/env node
/**
 * T319 A/B 对拍（182 跑，只读）：实验臂（激活做市起步期臂）对同窗口 PT163/FP83/v122 基线逐票对比。
 * 两条铁律与 scripts/tmp-round-pnl.cjs 相同：① 票级盈亏直接调 ExperimentStatsService.calculateTokenPnL（引擎同一函数）；
 * ② 回合盈亏之和逐票 = 票级盈亏（容差 1e-9），对不上立即 throw。
 * 用法：node scripts/mm-early-study/compare-ab.cjs <标签>=<基线id>:<实验臂id> [...]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const { ExperimentStatsService } = require(path.join(ROOT, 'src/web/services/ExperimentStatsService'));
const { attributeRounds } = require(path.join(ROOT, 'scripts/tmp-round-pnl.cjs'));
const { TYPE_ID } = require('./ab-definition.cjs');
const EPS = 1e-9;
const sgn = (x, n = 4) => (x >= 0 ? '+' : '') + x.toFixed(n);

async function fetchAll(fn) {
  const out = []; let from = 0;
  for (;;) { const { data, error } = await fn(from); if (error) throw new Error(error.message); out.push(...(data || [])); if (!data || data.length < 1000) break; from += data.length; if (from > 200000) throw new Error('分页护栏'); }
  return out;
}

async function attribute(db, svc, expId) {
  const trades = await fetchAll((from) => db.from('trades').select('*').eq('experiment_id', expId).order('id', { ascending: true }).range(from, from + 999));
  const sigs = await fetchAll((from) => db.from('strategy_signals').select('token_address,token_symbol,action,executed,created_at,metadata').eq('experiment_id', expId).eq('action', 'buy').eq('executed', true).order('id', { ascending: true }).range(from, from + 999));
  const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
  const okT = trades.filter(engineOk);
  const tokens = [...new Set(okT.map((t) => t.token_address))];
  const sigByTok = new Map();
  for (const s of sigs) {
    const a = String(s.token_address);
    if (!sigByTok.has(a)) sigByTok.set(a, []);
    sigByTok.get(a).push({ ts: Date.parse(s.created_at), type: (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'unknown', sym: s.token_symbol,
      cv: s.metadata && s.metadata.trendFactors ? s.metadata.trendFactors.currentVsLaunchPct : null, age: s.metadata && s.metadata.trendFactors ? s.metadata.trendFactors.tokenAgeSec : null });
  }
  const perToken = new Map(); const byType = new Map(); const armRounds = []; let unmatched = 0;
  for (const a of tokens) {
    const rows = okT.filter((t) => t.token_address === a);
    const pool = [...(sigByTok.get(a) || [])];
    const consumed = []; // 与 mine.rounds 同序（每笔计入的买入一行）：回合的入场涨幅 / 票龄取自对应买信号 fire 因子表
    const mine = attributeRounds(rows, (buy) => {
      const ts = Date.parse(buy.created_at); let best = -1, bestD = 3000;
      for (let i = 0; i < pool.length; i++) { const d = Math.abs(pool[i].ts - ts); if (d < bestD) { bestD = d; best = i; } }
      if (best < 0) { unmatched++; return null; }
      const sig = pool.splice(best, 1)[0]; consumed.push(sig); return sig;
    });
    const official = svc.calculateTokenPnL(a, trades);
    const offPnl = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
    if (Math.abs(mine.tokenPnl - offPnl) > EPS) throw new Error(`对账失败 ${expId.slice(0, 8)} 票 ${a}：回合口径 ${mine.tokenPnl} ≠ 引擎官方 ${offPnl}`);
    perToken.set(a, offPnl);
    mine.rounds.forEach((r, i) => {
      if (!byType.has(r.type)) byType.set(r.type, { n: 0, w: 0, pnl: 0, cost: 0, rois: [] });
      const s = byType.get(r.type);
      s.n++; s.cost += r.cost; s.pnl += r.pnl; s.rois.push(r.roiPct); if (r.pnl > EPS) s.w++;
      if (r.type === TYPE_ID) { const c = consumed[i] || {}; armRounds.push({ sym: r.sym || c.sym, pnl: r.pnl, roi: r.roiPct, cost: r.cost, cv: c.cv, age: c.age, addr: a, tokenPnl: offPnl }); }
    });
  }
  const rets = tokens.map((a) => svc.calculateTokenPnL(a, trades)).filter(Boolean);
  const st = svc.calculateStatsFromReturns(rets);
  return { perToken, byType, st, armRounds, unmatched, nTrades: okT.length };
}

(async () => {
  const db = await dbManager.getClient();
  const svc = new ExperimentStatsService();
  const grand = { dOn: 0, dBase: 0 };
  for (const spec of process.argv.slice(2)) {
    const [label, rest] = spec.split('='); const [baseId, onId] = rest.split(':');
    const B = await attribute(db, svc, baseId); const A = await attribute(db, svc, onId);
    const sum = (m) => [...m.values()].reduce((s, v) => s + v, 0);
    const wins = (m) => [...m.values()].filter((v) => v > EPS).length;
    const both = [...A.perToken.keys()].filter((a) => B.perToken.has(a));
    const same = both.filter((a) => Math.abs(A.perToken.get(a) - B.perToken.get(a)) <= EPS);
    const changed = both.filter((a) => Math.abs(A.perToken.get(a) - B.perToken.get(a)) > EPS);
    const onlyOn = [...A.perToken.keys()].filter((a) => !B.perToken.has(a));
    const onlyBase = [...B.perToken.keys()].filter((a) => !A.perToken.has(a));
    const s = (arr, m) => arr.reduce((x, a) => x + m.get(a), 0);
    const dOn = s(onlyOn, A.perToken) + s(changed, A.perToken) - s(changed, B.perToken) - s(onlyBase, B.perToken);
    grand.dOn += dOn;
    console.log(`\n━━ ${label} ━━ 基线 ${baseId.slice(0, 8)}：${B.st.totalTokens} 票 胜 ${B.st.profitCount}（${Number(B.st.winRate).toFixed(1)}%）净额 ${sgn(B.st.bnbChange)} B 收益率 ${Number(B.st.totalReturn).toFixed(2)}%`
      + `  →  实验臂 ${onId.slice(0, 8)}：${A.st.totalTokens} 票 胜 ${A.st.profitCount}（${Number(A.st.winRate).toFixed(1)}%）净额 ${sgn(A.st.bnbChange)} B 收益率 ${Number(A.st.totalReturn).toFixed(2)}% ｜ **Δ ${sgn(dOn)} B**`);
    console.log(`  逐票对拍：共同且逐位相同 ${same.length} 票 ｜ 共同但盈亏变化 ${changed.length} 票（实验 ${sgn(s(changed, A.perToken))} / 基线 ${sgn(s(changed, B.perToken))}，Δ ${sgn(s(changed, A.perToken) - s(changed, B.perToken))}）`
      + ` ｜ 仅实验臂 ${onlyOn.length} 票（${sgn(s(onlyOn, A.perToken))}，胜 ${wins(new Map(onlyOn.map((a) => [a, A.perToken.get(a)])))}）｜ 仅基线 ${onlyBase.length} 票（基线 ${sgn(s(onlyBase, B.perToken))}）｜ 买信号未匹配 ${A.unmatched}`);
    const arm = A.byType.get(TYPE_ID);
    if (arm) {
      const rois = [...arm.rois].sort((x, y) => x - y);
      console.log(`  本臂回合（${TYPE_ID}）：${arm.n} 回合 胜 ${arm.w}（${(100 * arm.w / Math.max(1, arm.n)).toFixed(0)}%）净额 ${sgn(arm.pnl)} B 成本 ${arm.cost.toFixed(2)} B ROI ${((arm.pnl / Math.max(1e-9, arm.cost)) * 100).toFixed(2)}% 逐轮中位 ${rois.length ? rois[rois.length >> 1].toFixed(1) : '—'}%`);
      // 按入场涨幅分桶（「低价一些」到底多低——同一臂里按实际入场价切片回答）
      const bk = { '≤+28.5%': [], '+28.5~45%': [], '+45~60%': [] };
      for (const r of A.armRounds) { const v = r.cv; if (v == null) continue; (v <= 28.5 ? bk['≤+28.5%'] : v <= 45 ? bk['+28.5~45%'] : bk['+45~60%']).push(r); }
      console.log('  按入场时较发行价涨幅分桶：' + Object.entries(bk).map(([k, arr]) => `${k}: ${arr.length} 回合 胜 ${arr.filter((r) => r.pnl > EPS).length} 净 ${sgn(arr.reduce((x, r) => x + r.pnl, 0))}`).join(' | '));
      const ages = A.armRounds.map((r) => r.age).filter((v) => v != null).sort((x, y) => x - y);
      console.log(`  入场票龄中位 ${ages.length ? ages[ages.length >> 1] : '—'}s ｜ 最小 ${ages[0] ?? '—'}s 最大 ${ages[ages.length - 1] ?? '—'}s`);
      for (const r of [...A.armRounds].sort((x, y) => y.pnl - x.pnl)) {
        console.log(`    ${String(r.sym || '').slice(0, 12).padEnd(12)} ${r.addr.slice(0, 10)} 入场 +${r.cv == null ? '—' : Number(r.cv).toFixed(1)}% 龄 ${r.age == null ? '—' : Number(r.age).toFixed(0)}s | 本回合 ${sgn(r.pnl)} B (${r.roi.toFixed(1)}%) | 该票合计 ${sgn(r.tokenPnl)}`);
      }
    } else console.log(`  本臂（${TYPE_ID}）：零回合`);
    if (changed.length) console.log('  盈亏变化的共同票：' + changed.map((a) => `${a.slice(0, 10)}(${sgn(B.perToken.get(a), 4)}→${sgn(A.perToken.get(a), 4)})`).join(' '));
    if (onlyBase.length) console.log('  仅基线有的票（实验臂没买到）：' + onlyBase.map((a) => `${a.slice(0, 10)}(${sgn(B.perToken.get(a), 4)})`).join(' '));
  }
  console.log(`\n━━ 全部窗口合计 Δ ${sgn(grand.dOn)} B`);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
