#!/usr/bin/env node
// T310 对拍对比：v102 基线 vs v105 新实验，逐票盈亏差异（trades 不拉 metadata 省内存）
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const { ExperimentStatsService } = require('../src/web/services/ExperimentStatsService');

async function fetchAll(mk, batch = 1000) {
  const out = []; let cur = null;
  for (;;) {
    let q = mk(); if (cur) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(batch);
    if (error) throw new Error(error.message);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < batch) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

const TRADE_SEL = 'id,token_address,token_symbol,trade_direction,trade_status,input_amount,output_amount,unit_price,created_at,executed_at';
const NEW_REENTRY_SYMS = new Set(['태강', '치즈볼', '哭泣奶龙', '牛屁']); // 已知 v105 新增回补票

(async () => {
  const db = dbManager.getClient();
  const svc = new ExperimentStatsService();
  const [base, neu] = process.argv.slice(2);
  if (!base || !neu) { console.error('用法: node tmp-t310-compare.cjs <基线expId> <新expId>'); process.exit(2); }

  const baseTrades = await fetchAll(() => db.from('trades').select(TRADE_SEL).eq('experiment_id', base));
  const neuTrades = await fetchAll(() => db.from('trades').select(TRADE_SEL).eq('experiment_id', neu));

  const baseTok = new Set(baseTrades.map(t => t.token_address));
  const neuTok = new Set(neuTrades.map(t => t.token_address));
  const allTok = [...new Set([...baseTok, ...neuTok])];
  const symOf = new Map();
  for (const t of [...baseTrades, ...neuTrades]) if (!symOf.has(t.token_address)) symOf.set(t.token_address, t.token_symbol);

  const diff = [];
  for (const a of allTok) {
    const bp = svc.calculateTokenPnL(a, baseTrades);
    const np = svc.calculateTokenPnL(a, neuTrades);
    const bpnl = bp ? (bp.totalReceived + bp.remainingCost - bp.totalSpent) : 0;
    const npnl = np ? (np.totalReceived + np.remainingCost - np.totalSpent) : 0;
    diff.push({ a, sym: symOf.get(a), bpnl, npnl, d: npnl - bpnl });
  }
  diff.sort((x, y) => x.d - y.d);

  const totD = diff.reduce((s, x) => s + x.d, 0);
  console.log(`逐票 PnL 差异合计（v105 - v102）: ${totD.toFixed(4)} B（应≈净额差）`);

  console.log('\n新增回补票（4 张）盈亏:');
  for (const x of diff) {
    if (NEW_REENTRY_SYMS.has(x.sym)) {
      console.log(`  ${(x.sym || x.a).padEnd(12)} v105票级PnL=${x.npnl.toFixed(4).padStart(8)}B   v102=${x.bpnl.toFixed(3).padStart(7)}B   Δ=${x.d.toFixed(4).padStart(8)}B`);
    }
  }

  console.log('\n差异最大 18 张（v105 - v102，负=变差）:');
  for (const x of diff.slice(0, 18)) {
    console.log(`  ${(x.sym || x.a).padEnd(14)} Δ=${x.d.toFixed(4).padStart(8)}B   v102=${x.bpnl.toFixed(3).padStart(7)}  v105=${x.npnl.toFixed(3).padStart(7)}${NEW_REENTRY_SYMS.has(x.sym) ? '  [新增回补]' : ''}`);
  }
  console.log('\n差异最正 10 张:');
  for (const x of diff.slice(-10).reverse()) {
    console.log(`  ${(x.sym || x.a).padEnd(14)} Δ=${x.d.toFixed(4).padStart(8)}B   v102=${x.bpnl.toFixed(3).padStart(7)}  v105=${x.npnl.toFixed(3).padStart(7)}${NEW_REENTRY_SYMS.has(x.sym) ? '  [新增回补]' : ''}`);
  }
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
