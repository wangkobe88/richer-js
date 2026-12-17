'use strict';
// 只读探查：①现有 68 张集合的分类分布 ②集合缺口窗口（12-07 20:37 ~ 12-10 00:25）的金狗数
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager.js');

const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const EXCLUDE = new Set(['wash', 'high_mcap_wash', 'pump_dump']);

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

async function profileMap(db, addrs) {
  const map = new Map();
  for (let i = 0; i < addrs.length; i += 200) {
    const batch = addrs.slice(i, i + 200);
    const { data: prof, error } = await db.from('token_profiles')
      .select('token_address, category, max_change_percent').in('token_address', batch);
    if (error) throw error;
    for (const p of prof || []) map.set(p.token_address.toLowerCase(), p);
  }
  return map;
}

async function main() {
  const db = dbManager.getClient();

  // 1. 现有集合成员分类分布
  const { data: members, error: e1 } = await db.from('case_collection_tokens')
    .select('token_address').eq('collection_id', COLLECTION);
  if (e1) throw e1;
  const memberAddrs = (members || []).map((m) => m.token_address.toLowerCase());
  const pm = await profileMap(db, memberAddrs);
  const catDist = new Map();
  for (const a of memberAddrs) {
    const p = pm.get(a);
    const cat = p ? (p.category || '(无profile)') : '(无profile)';
    catDist.set(cat, (catDist.get(cat) || 0) + 1);
  }
  console.log('现有集合 68 张分类分布:');
  for (const [c, n] of [...catDist.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${c}: ${n}`);

  // 2. 缺口窗口金狗
  const GAP_START = '2026-12-07T20:37:22Z';
  const GAP_END = '2026-12-10T00:25:00Z';
  const creates = await paginate(() => db.from('wss_events')
    .select('token_address').eq('kind', 'token_create')
    .gte('block_time', GAP_START).lte('block_time', GAP_END), 1000, 200000, '缺口 token_create');
  const gapAddrs = [...new Set(creates.map((c) => c.token_address.toLowerCase()))];
  console.log(`\n缺口窗口 ${GAP_START} ~ ${GAP_END} token_create 去重: ${gapAddrs.length}`);
  const gpm = await profileMap(db, gapAddrs);
  const golden = [];
  for (const a of gapAddrs) {
    const p = gpm.get(a);
    if (!p) continue;
    const mc = p.max_change_percent;
    if (mc != null && mc >= 500 && !EXCLUDE.has(p.category)) golden.push({ a, cat: p.category, mc });
  }
  golden.sort((a, b) => b.mc - a.mc);
  console.log('缺口窗口金狗数:', golden.length);
  for (const g of golden) console.log(`  ${g.a}  ${g.cat}  ${g.mc}%`);
}
main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
