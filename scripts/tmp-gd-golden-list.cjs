'use strict';
// 只读圈选：集合 afd3c34f 缺口金狗（12-07 20:37:22 之后）→ 输出 JSON 清单（不写库）
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager.js');

const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const START = '2026-12-07T20:37:22Z';
const END = '2026-12-12T08:15:00Z';
const EXCLUDE = new Set(['wash', 'high_mcap_wash', 'pump_dump']);
const OUT = path.join(__dirname, '../logs/gd-golden-add-20261212.json');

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

  // 现有集合成员
  const { data: members, error: e1 } = await db.from('case_collection_tokens')
    .select('token_address').eq('collection_id', COLLECTION);
  if (e1) throw e1;
  const memberSet = new Set((members || []).map((m) => m.token_address.toLowerCase()));

  // 窗口内 token_create
  const creates = await paginate(() => db.from('wss_events')
    .select('token_address, platform').eq('kind', 'token_create')
    .gte('block_time', START).lte('block_time', END), 1000, 200000, 'token_create');
  const seen = new Map();
  for (const c of creates || []) {
    const a = c.token_address.toLowerCase();
    if (!seen.has(a)) seen.set(a, c.platform);
  }
  const addrs = [...seen.keys()];
  console.log(`窗口 ${START} ~ ${END} token_create 去重: ${addrs.length}`);

  // token_profiles 筛选金狗
  const golden = [];
  for (let i = 0; i < addrs.length; i += 200) {
    const batch = addrs.slice(i, i + 200);
    const { data: prof, error } = await db.from('token_profiles')
      .select('token_address, category, max_change_percent').in('token_address', batch);
    if (error) throw error;
    for (const p of prof || []) {
      const a = p.token_address.toLowerCase();
      const mc = p.max_change_percent;
      if (mc != null && mc >= 500 && !EXCLUDE.has(p.category)) {
        golden.push({ address: a, category: p.category, max_change_percent: mc, platform: seen.get(a) || null });
      }
    }
  }
  // 排除已在集合的
  const fresh = golden.filter((g) => !memberSet.has(g.address));
  fresh.sort((a, b) => b.max_change_percent - a.max_change_percent);

  const catDist = new Map();
  for (const g of fresh) catDist.set(g.category, (catDist.get(g.category) || 0) + 1);
  console.log('待补充金狗数:', fresh.length);
  console.log('分类分布:', [...catDist.entries()].map(([c, n]) => `${c}:${n}`).join(' '));
  for (const g of fresh) console.log(`  ${g.address}  ${g.category}  ${g.max_change_percent}%`);

  fs.writeFileSync(OUT, JSON.stringify(fresh, null, 2));
  console.log('已写清单:', OUT);
}
main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
