#!/usr/bin/env node
// 测 fetchAll 拉全量 ticks 的耗时/行数（大 token），定位标定脚本卡点
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

async function fetchAll(mk, batch = 1000) {
  const out = []; let cur = null; let iters = 0;
  for (;;) {
    iters++;
    let q = mk(); if (cur) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(batch);
    if (error) throw new Error(error.message);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < batch) break;
    cur = data[data.length - 1].id;
    if (iters > 100) { console.log('!!! 疑似死循环，iters>100，last id=', cur); break; }
  }
  return { out, iters };
}

(async () => {
  const db = dbManager.getClient();
  const token = process.argv[2];
  if (!token) { console.error('用法: node tmp-diag-ticks3.cjs <token>'); process.exit(2); }
  const t0 = Date.now();
  const { out, iters } = await fetchAll(() => db.from('wss_price_ticks')
    .select('block_time,block_number,bnb_amount,trade_type,price_bnb,price_usd')
    .eq('token_address', token));
  console.log(`token=${token}`);
  console.log(`耗时 ${Date.now() - t0}ms, 分页次数 ${iters}, 总行数 ${out.length}`);
  if (out.length) console.log(`首行 block_time=${out[0].block_time} 末行 block_time=${out[out.length - 1].block_time}`);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
