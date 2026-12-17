'use strict';
// 只读探查：集合成员现状 + 近2天 token_profiles 覆盖 + 近2天金狗差集（182 跑）
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager.js');

const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const START = '2026-12-10T00:25:00Z';
const END = '2026-12-12T08:30:00Z';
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

async function main() {
  const db = dbManager.getClient();

  // 1. 集合成员
  const { data: members, error: e1 } = await db.from('case_collection_tokens')
    .select('token_address, sync_state')
    .eq('collection_id', COLLECTION);
  if (e1) throw e1;
  const memberSet = new Set((members || []).map((m) => m.token_address.toLowerCase()));
  console.log('集合成员数:', (members || []).length);

  // 2. 集合成员里最晚 token_create
  const memberAddrs = [...memberSet];
  let latestCreate = null;
  for (let i = 0; i < memberAddrs.length; i += 200) {
    const batch = memberAddrs.slice(i, i + 200);
    const { data: ev, error } = await db.from('wss_events')
      .select('token_address, block_time')
      .eq('kind', 'token_create').in('token_address', batch);
    if (error) throw error;
    for (const r of ev || []) {
      if (!latestCreate || r.block_time > latestCreate) latestCreate = r.block_time;
    }
  }
  console.log('集合成员最晚 token_create:', latestCreate);

  // 3. 近2天 token_create（分页拉全）
  const creates = await paginate(() => db.from('wss_events')
    .select('token_address, block_time, platform')
    .eq('kind', 'token_create')
    .gte('block_time', START).lte('block_time', END), 1000, 200000, 'wss_events token_create');
  const seen = new Map();
  for (const c of creates || []) {
    const a = c.token_address.toLowerCase();
    if (!seen.has(a)) seen.set(a, c);
  }
  const addrs = [...seen.keys()];
  console.log('近2天 token_create 去重后:', addrs.length);

  // 4. token_profiles 覆盖 + 金狗
  let withProfile = 0;
  const golden = [];
  for (let i = 0; i < addrs.length; i += 200) {
    const batch = addrs.slice(i, i + 200);
    const { data: prof, error } = await db.from('token_profiles')
      .select('token_address, category, max_change_percent, classifier_version')
      .in('token_address', batch);
    if (error) throw error;
    for (const p of prof || []) {
      withProfile++;
      const mc = p.max_change_percent;
      if (mc != null && mc >= 500 && !EXCLUDE.has(p.category)) {
        golden.push({ addr: p.token_address.toLowerCase(), cat: p.category, mc });
      }
    }
  }
  console.log('近2天票中有 token_profiles 的:', withProfile, '/', addrs.length);

  golden.sort((a, b) => b.mc - a.mc);
  console.log('近2天金狗数（>=500% 且非剔类）:', golden.length);
  let nNew = 0;
  for (const g of golden) {
    const inSet = memberSet.has(g.addr);
    if (!inSet) nNew++;
    console.log(`${inSet ? '[已入集]' : '[新增 ]'} ${g.addr}  ${g.cat}  ${g.mc}%`);
  }
  console.log('差集（需补充）:', nNew, '张');
}
main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
