#!/usr/bin/env node
// 诊断：三窗基线离场 token 的 ticks 数量分布（找大 token；182 跑，只读）
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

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

(async () => {
  const db = dbManager.getClient();
  const ids = process.argv.slice(2).filter((a) => /^[0-9a-f-]{36}$/.test(a));
  if (!ids.length) { console.error('用法: node tmp-diag-ticks2.cjs <expId>...'); process.exit(2); }

  const EXIT_LEGS = { 'sell_0_0': 'stall', 'sell_2_1': 'downtrend', 'sell_3_1': 'downtrend', 'sell_9_1': 'downtrend', 'sell_14_1': 'downtrend', 'sell_15_1': 'downtrend' };
  const tokens = new Set();
  for (const exp of ids) {
    const sigs = await fetchAll(() => db.from('strategy_signals')
      .select('id,token_address,action,executed,metadata').eq('experiment_id', exp));
    for (const s of sigs) {
      if (s.action === 'sell' && s.executed && EXIT_LEGS[s.metadata && s.metadata.strategyId]) tokens.add(s.token_address);
    }
  }
  const list = [...tokens];
  console.log('离场 token 数:', list.length);

  // 每 token head count（串行，57ms 级）
  const counts = [];
  for (let i = 0; i < list.length; i++) {
    const t0 = Date.now();
    const { count, error } = await db.from('wss_price_ticks')
      .select('id', { count: 'exact', head: true }).eq('token_address', list[i]);
    counts.push({ token: list[i], n: count ?? 0, ms: Date.now() - t0, err: error ? error.message : null });
    if ((i + 1) % 20 === 0) process.stderr.write(`\r${i + 1}/${list.length}`);
  }
  process.stderr.write('\n');
  counts.sort((a, b) => b.n - a.n);
  console.log('ticks 数量 top 20:');
  for (const c of counts.slice(0, 20)) console.log(`  ${c.token}  ${c.n} 行  ${c.ms}ms${c.err ? '  ERR ' + c.err : ''}`);
  console.log('ticks 数量分布: 0=' + counts.filter((c) => c.n === 0).length
    + '  1-100=' + counts.filter((c) => c.n > 0 && c.n <= 100).length
    + '  101-1000=' + counts.filter((c) => c.n > 100 && c.n <= 1000).length
    + '  1001-5000=' + counts.filter((c) => c.n > 1000 && c.n <= 5000).length
    + '  >5000=' + counts.filter((c) => c.n > 5000).length);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
