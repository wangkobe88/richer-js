#!/usr/bin/env node
// T313 对拍逐票采集（182 跑，只读）：每实验逐票净额（引擎官方 FIFO 口径 ExperimentStatsService.calculateTokenPnL，
// 回合划分复用 scripts/tmp-round-pnl.cjs 的 attributeRounds，并逐票对账）+ 每票首买类型/首买时刻/各回合类型与盈亏。
// 用法：node scripts/tmp-t313-tokens.cjs <expId> [<expId> ...]      输出每实验一行 TOKENS_RESULT=<json>
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const { ExperimentStatsService } = require('../src/web/services/ExperimentStatsService');
const { attributeRounds } = require('./tmp-round-pnl.cjs');
const EPS = 1e-9;

async function page(build) {
  const out = [];
  for (let off = 0; ; off += 1000) {
    const r = await build(off);
    if (r.error) throw new Error(r.error.message);
    out.push(...r.data);
    if (r.data.length < 1000) break;
    if (off > 400000) throw new Error('分页上限');
  }
  return out;
}

(async () => {
  const db = dbManager.getClient();
  const svc = new ExperimentStatsService();
  for (const id of process.argv.slice(2)) {
    const trades = await page((off) => db.from('trades').select('*').eq('experiment_id', id).order('created_at').order('id').limit(1000).range(off, off + 999));
    const sigs = await page((off) => db.from('strategy_signals').select('token_address,token_symbol,created_at,metadata')
      .eq('experiment_id', id).eq('action', 'buy').eq('executed', true).order('created_at').order('id').limit(1000).range(off, off + 999));
    const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
    const okT = trades.filter(engineOk);
    const tokens = [...new Set(okT.map((t) => t.token_address))];
    const sigByTok = new Map();
    for (const s of sigs) {
      const a = String(s.token_address);
      if (!sigByTok.has(a)) sigByTok.set(a, []);
      sigByTok.get(a).push({ ts: Date.parse(s.created_at), at: s.created_at, type: (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'unknown', sym: s.token_symbol });
    }
    const out = [];
    for (const a of tokens) {
      const rows = okT.filter((t) => t.token_address === a);
      const all = [...(sigByTok.get(a) || [])];
      const pool = [...all];
      const mine = attributeRounds(rows, (buy) => {
        const ts = Date.parse(buy.created_at);
        let best = -1, bestD = 3000;
        for (let i = 0; i < pool.length; i++) { const d = Math.abs(pool[i].ts - ts); if (d < bestD) { bestD = d; best = i; } }
        if (best < 0) throw new Error(`买信号未匹配：${a} ${buy.created_at}`);
        return pool.splice(best, 1)[0];
      });
      const official = svc.calculateTokenPnL(a, trades);
      const offPnl = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
      if (Math.abs(mine.tokenPnl - offPnl) > EPS) throw new Error(`对账失败 ${id.slice(0, 8)} ${a}：回合 ${mine.tokenPnl} ≠ 官方 ${offPnl}`);
      out.push({
        a, sym: (all[0] && all[0].sym) || '', pnl: offPnl, spent: mine.spent,
        firstAt: all.length ? [...all].sort((x, y) => x.ts - y.ts)[0].at : null,
        firstType: mine.rounds.length ? mine.rounds[0].type : 'unknown',
        rounds: mine.rounds.map((r) => ({ type: r.type, pnl: +r.pnl.toFixed(6), roi: +r.roiPct.toFixed(2), cost: r.cost })),
        nBuy: rows.filter((t) => String(t.trade_direction).toLowerCase() === 'buy').length,
      });
    }
    console.log(`TOKENS_RESULT=${JSON.stringify({ exp: id, tokens: out })}`);
  }
})().then(() => process.exit(0)).catch((e) => { console.error('TOKENS_FATAL ' + (e.stack || e.message)); process.exit(1); });
