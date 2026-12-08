#!/usr/bin/env node
// T313 做市买点留痕采集（182 跑，只读）：实验里「做市类型、已成交」的买信号每票首条——
//   fire 因子快照（触发腿因子）+ 因子门层的「算了只展示不拦」命中（metadata.factorCheck.computed.rawHits）
//   + 活跃度门 AF3 的 computed（act 档位/臂）。只取 JSON 路径列（载荷小）。
// 用法：node scripts/tmp-t313-mmsnap.cjs <expId> [<expId> ...]     输出每实验一行 MMSNAP_RESULT=<json>
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const {dbManager} = require('../src/services/dbManager.js');
const MM = 'market_maker_rhythm_pit';

async function page(build, size) {
  const out = [];
  for (let off = 0; ; off += size) {
    const r = await build(off);
    if (r.error) throw new Error(r.error.message);
    out.push(...r.data);
    if (r.data.length < size) break;
    if (off > 400000) throw new Error('分页上限');
  }
  return out;
}

(async () => {
  const db = dbManager.getClient();
  for (const id of process.argv.slice(2)) {
    // (a) 类型 + 触发快照 + 因子门层命中
    const a = await page((off) => db.from('strategy_signals')
      .select('token_address,token_symbol,created_at,metadata->pointType->>type,metadata->pointType->snapshot,metadata->factorCheck->computed')
      .eq('experiment_id', id).eq('action', 'buy').eq('executed', true).order('id').limit(300).range(off, off + 299), 300);
    // (b) 活跃度门 computed（两段的 computed 同名，分开取再按票拼）
    const b = await page((off) => db.from('strategy_signals')
      .select('token_address,created_at,metadata->pointType->>type,metadata->actFrontGate->computed')
      .eq('experiment_id', id).eq('action', 'buy').eq('executed', true).order('id').limit(300).range(off, off + 299), 300);
    const first = new Map(); const firstB = new Map();
    for (const s of a) { if (s.type === MM && (!first.has(s.token_address) || s.created_at < first.get(s.token_address).created_at)) first.set(s.token_address, s); }
    for (const s of b) { if (s.type === MM && (!firstB.has(s.token_address) || s.created_at < firstB.get(s.token_address).created_at)) firstB.set(s.token_address, s); }
    const rows = [];
    for (const [addr, s] of first) {
      const fc = s.computed || {}; const af = (firstB.get(addr) || {}).computed || {};
      rows.push({ a: addr, sym: s.token_symbol, at: s.created_at, snap: s.snapshot || {}, fpRawHits: fc.rawHits || [], fpReason: fc.reason || null, afAct: af.act || null, afArm: af.arm || null, afSbw: af.sbw || null, afPath: af.path || null });
    }
    console.log(`MMSNAP_RESULT=${JSON.stringify({ exp: id, mmFirstBuys: rows.length, rows })}`);
  }
})().then(() => process.exit(0)).catch((e) => { console.error('MMSNAP_FATAL ' + (e.stack || e.message)); process.exit(1); });
