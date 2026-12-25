'use strict';
// 只读探查：近2天无 token_profiles 的票，在 wss_price_ticks 里的 tick 量分布
// ——确认是否有「有大量交易却漏分类」的票（那样会漏金狗）。每批 200 地址查 count exact。
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager.js');

const START = '2026-12-10T00:25:00Z';
const END = '2026-12-12T08:30:00Z';

async function paginate(buildQuery, pageSize = 1000, cap = 200000, label = '') {
  const out = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await buildQuery().range(offset, offset + pageSize - 1);
    if (error) throw new Error(`${label} 分页失败: ${error.message}`);
    const rows = data || [];
    out.push(...rows);
    if (rows.length < pageSize) break;
    offset += pageSize;
    if (offset >= cap) { console.error(`⚠ ${label} 已达分页上限 ${cap}`); break; }
  }
  return out;
}

async function main() {
  const db = dbManager.getClient();

  const creates = await paginate(() => db.from('wss_events')
    .select('token_address').eq('kind', 'token_create')
    .gte('block_time', START).lte('block_time', END), 1000, 200000, 'token_create');
  const addrs = [...new Set(creates.map((c) => c.token_address.toLowerCase()))];
  console.log('近2天 token_create 去重:', addrs.length);

  const withProfile = new Set();
  for (let i = 0; i < addrs.length; i += 200) {
    const batch = addrs.slice(i, i + 200);
    const { data: prof, error } = await db.from('token_profiles')
      .select('token_address').in('token_address', batch);
    if (error) throw error;
    for (const p of prof || []) withProfile.add(p.token_address.toLowerCase());
  }
  const noProfile = addrs.filter((a) => !withProfile.has(a));
  console.log('无 profile 票:', noProfile.length);

  // 每批 200 地址查 wss_price_ticks count（.in + count exact + head:true 只取计数）
  const BATCH = 200;
  let totalTicks = 0;
  let batchesWithTicks = 0;
  let maxBatch = 0;
  for (let i = 0; i < noProfile.length; i += BATCH) {
    const batch = noProfile.slice(i, i + BATCH);
    const { count, error } = await db.from('wss_price_ticks')
      .select('token_address', { count: 'exact', head: true })
      .in('token_address', batch);
    if (error) throw error;
    const n = count || 0;
    totalTicks += n;
    if (n > 0) {
      batchesWithTicks++;
      if (n > maxBatch) maxBatch = n;
      if (n > 1000) console.log(`  批 ${i / BATCH}（含 ${batch.length} 地址）tick 合计 = ${n}  ← 需拆查`);
    }
  }
  console.log('无 profile 票的 wss_price_ticks 总行数（跨所有批）:', totalTicks);
  console.log('有 tick 的批数:', batchesWithTicks, '/', Math.ceil(noProfile.length / BATCH));
  console.log('单批最大 tick 数:', maxBatch);
}
main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
