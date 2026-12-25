#!/usr/bin/env node
// 只读探测（182 跑）：build-token-profiles --days 全集取票（forEachTokenCreatePage 生产实现）在生产脚本真实形状下的逐页耗时
//   用法：node scripts/tmp-t266-qprobe2.cjs [--days 45]
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const { forEachTokenCreatePage } = require('./build-token-profiles.cjs');
const days = process.argv.includes('--days') ? Number(process.argv[process.argv.indexOf('--days') + 1]) : 45;

(async () => {
  const db = dbManager.getClient();
  const { data: latest } = await db.from('wss_price_ticks').select('id,block_time').order('id', { ascending: false }).limit(1);
  const latestMs = new Date(latest[0].block_time).getTime();
  const sinceMs = latestMs - days * 86400000;
  console.log(`最新 ticks ${latest[0].block_time} → since ${new Date(sinceMs).toISOString()} | days=${days}`);
  // 包一层 from：记录每次查询的发起时刻（顺序执行 → 相邻两次发起时刻之差 ≈ 单次查询耗时）
  const starts = [];
  const sb = { from: (table) => { starts.push(Date.now()); return db.from(table); } };
  const toks = new Set(); const perSlice = [];
  const t1 = Date.now();
  let cur = null;
  try {
    await forEachTokenCreatePage(sb, { sinceMs, untilMs: latestMs }, (rows) => {
      for (const r of rows) toks.add(r.token_address);
      const to = rows[rows.length - 1].block_time.slice(0, 10);
      if (!cur || cur.to !== to) { cur = { to, rows: 0, ms: 0, pages: 0 }; perSlice.push(cur); }
      cur.rows += rows.length; cur.pages++;
    });
  } catch (e) { console.log('失败:', e.message, '| 此前查询耗时 近 10 次', ms.slice(-10).join(',')); process.exit(2); }
  starts.push(Date.now());   // 末次查询的结束时刻
  const ms = starts.slice(1).map((t, i) => t - starts[i]);
  const sorted = [...ms].sort((a, b) => a - b);
  const q = (f) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))];
  const slow = ms.map((d, i) => [i + 1, d]).filter((x) => x[1] >= 1500);
  console.log(`唯一 token ${toks.size} / 查询 ${ms.length} 次 / 总 ${(Date.now() - t1)}ms | 单次 均 ${(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(0)}ms p50 ${q(0.5)} p90 ${q(0.9)} p99 ${q(0.99)} max ${sorted[sorted.length - 1]}ms`);
  console.log(`≥1500ms 的查询: ${slow.length} 次 → ${slow.map((x) => x.join(':')).join(' ')}`);
  const top = [...perSlice].sort((a, b) => b.rows - a.rows).slice(0, 5);
  console.log('行数最多的 5 片: ' + top.map((s) => `${s.to} ${s.rows}行/${s.pages}页`).join(' | '));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
