#!/usr/bin/env node
// 诊断 wss_price_ticks 查询性能（182 跑，只读）
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

(async () => {
  const db = dbManager.getClient();
  const token = '0xb08c82a40bea185a74d1662bdfd293a892a07777'; // CZ人生

  // 1) 索引列表
  const { data: idx, error: idxErr } = await db.rpc('pg_indexes_list', {}) .then(() => ({}));
  // rpc 可能不存在，改用 SQL via supabase 不直接支持 pg_indexes；跳过，直接测查询
  void idx; void idxErr;

  // 2) 单 token ticks 数量 + 查询耗时
  let t0 = Date.now();
  const { data: rows, error, count } = await db.from('wss_price_ticks')
    .select('id,block_time,bnb_amount', { count: 'exact' })
    .eq('token_address', token)
    .limit(1000);
  console.log(`单 token .eq 查询: ${Date.now() - t0}ms, error=${error ? error.message : '无'}, rows=${(rows || []).length}, count=${count}`);

  // 3) 全表 count（可能超时，谨慎）
  t0 = Date.now();
  const { count: total, error: terr } = await db.from('wss_price_ticks')
    .select('id', { count: 'exact', head: true })
    .eq('token_address', token);
  console.log(`单 token head count: ${Date.now() - t0}ms, total=${total}, error=${terr ? terr.message : '无'}`);

  // 4) 该 token 的 id 范围（判断 keyset 分页跨度）
  if (rows && rows.length) {
    const ids = rows.map((r) => (typeof r.id === 'bigint' ? Number(r.id) : r.id));
    console.log('  首 5 个 id 类型/值:', typeof rows[0].id, rows.slice(0, 5).map((r) => String(r.id)).join(','));
    console.log('  bnb_amount 样例:', rows.slice(0, 3).map((r) => r.bnb_amount));
  }
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
