#!/usr/bin/env node
// 只读探测（182 跑）：T266 --days 45 重跑的取数形状耗时
//   1) wss_events token_create 全集分页：(block_time, token_address) 复合 keyset（.or 树）vs 旧 token_address 单键
//   2) wss_price_ticks 100 token/批 + range 1000 分页的单页耗时（全集头/中/尾三批）
// 用法：node scripts/tmp-t266-qprobe.cjs [--days 45] [--deep]
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const days = process.argv.includes('--days') ? Number(process.argv[process.argv.indexOf('--days') + 1]) : 45;
const deep = process.argv.includes('--deep');

(async () => {
  const db = dbManager.getClient();
  const t0 = Date.now();
  const { data: latest } = await db.from('wss_price_ticks').select('id,block_time').order('id', { ascending: false }).limit(1);
  const sinceIso = new Date(new Date(latest[0].block_time).getTime() - days * 86400000).toISOString();
  console.log(`最新 ticks ${latest[0].block_time} → since ${sinceIso}`);

  // ── 1) 复合 keyset 全量翻页 ──
  const flt = (bt, addr) => `block_time.gt.${bt},and(block_time.eq.${bt},token_address.gt.${addr})`;
  let lastBt = null, lastAddr = null, rows = 0, pages = 0, maxMs = 0, sumMs = 0, tiePages = 0, orderBad = 0;
  let prev = null;
  const seen = new Set();
  const t1 = Date.now();
  for (;;) {
    let q = db.from('wss_events').select('token_address,platform,block_time')
      .eq('kind', 'token_create').gte('block_time', sinceIso)
      .order('block_time', { ascending: true }).order('token_address', { ascending: true }).limit(1000);
    if (lastBt) q = q.or(flt(lastBt, lastAddr));
    const s = Date.now();
    const { data, error } = await q;
    const ms = Date.now() - s;
    if (error) { console.log('  分页查询失败:', error.message, '| filter=', lastBt ? flt(lastBt, lastAddr) : '(首屏)'); break; }
    pages++; rows += data.length; maxMs = Math.max(maxMs, ms); sumMs += ms;
    for (const r of data) {
      const key = `${r.block_time}|${r.token_address}`;
      if (prev && (r.block_time < prev.bt || (r.block_time === prev.bt && r.token_address <= prev.addr))) orderBad++;
      if (seen.has(key)) console.log('  ★重复行', key);
      seen.add(key);
      prev = { bt: r.block_time, addr: r.token_address };
    }
    if (data.length && data[0].block_time === data[data.length - 1].block_time) tiePages++;
    if (!data.length) break;
    lastBt = data[data.length - 1].block_time; lastAddr = data[data.length - 1].token_address;
    if (data.length < 1000) break;
  }
  console.log(`复合 keyset：${rows} 行 / ${pages} 页 / ${(Date.now() - t1)}ms（单页均 ${(sumMs / pages).toFixed(0)}ms 峰 ${maxMs}ms）| 去重 ${seen.size} | 乱序 ${orderBad} | 整页同一 block_time ${tiePages}`);

  // 对照：exact count（同过滤）
  const s2 = Date.now();
  const { count, error: cErr } = await db.from('wss_events').select('token_address', { count: 'exact', head: true }).eq('kind', 'token_create').gte('block_time', sinceIso);
  console.log(`exact count（kind=token_create ∧ block_time>=since）= ${count} ${cErr ? 'ERR ' + cErr.message : ''}（${Date.now() - s2}ms）`);

  if (!deep) process.exit(0);
  // ── 2) ticks 分页单页耗时（头/中/尾三批，各翻前 3 页）──
  const addrs = [...seen.values()].map((k) => k.split('|')[1]).sort();
  for (const [name, off] of [['头', 0], ['中', Math.floor(addrs.length / 200) * 100], ['尾', addrs.length - 100]]) {
    const batch = addrs.slice(off, off + 100);
    let total = 0; const tms = [];
    for (let p = 0; ; p++) {
      const s = Date.now();
      const { data, error } = await db.from('wss_price_ticks')
        .select('token_address,trader_address,trade_type,block_time,block_number,log_index,bnb_amount,price_bnb,price_usd,price_outlier')
        .in('token_address', batch).order('block_time', { ascending: true }).range(p * 1000, p * 1000 + 999);
      if (error) { console.log(`  [${name}] ticks 查询失败:`, error.message); break; }
      tms.push(Date.now() - s); total += data.length;
      if (data.length < 1000 || p >= 5) break;
    }
    console.log(`[${name}批 @${off}] ${total} 行 / ${tms.length} 页 / ${tms.join('+')}ms`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
