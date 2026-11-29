#!/usr/bin/env node
/**
 * 成交层逐笔对拍（一次性 tmp 脚本，T263 等价性核对用）：两个实验的 trades 按
 * (token, 方向, 成交时刻) 对齐，比较笔数集合与金额/价格，并给出票级 PnL 逐位相同数。
 * 用法：node scripts/tmp-t263-parity.cjs <expA> <expB> [labelA] [labelB]     （本地只读小结果）
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

async function load(db, id) {
  // keyset 分页（PostgREST max-rows=1000 静默截断）
  const all = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    let q = db.from('trades').select('id, token_address, trade_direction, created_at, input_amount, output_amount, unit_price, success').eq('experiment_id', id).order('id', { ascending: true }).limit(1000);
    if (cursor) q = q.gt('id', cursor);
    const t = await q;
    if (t.error) throw new Error('trades: ' + t.error.message);
    all.push(...(t.data || []));
    if (!t.data || t.data.length < 1000) break;
    cursor = t.data[t.data.length - 1].id;
  }
  const rows = all.filter((r) => r.success === true || r.success === 'true');
  // 键带金额：同票同向同秒可有多笔成交（分卡卖出），不带金额会把不同成交配到一起误报
  const key = (r) => `${String(r.token_address).toLowerCase()}|${r.trade_direction}|${r.created_at}|${r.input_amount}|${r.output_amount}|${r.unit_price}`;
  const map = new Map();
  for (const r of rows) map.set(key(r), r);
  const perTok = {};
  for (const r of rows) {
    const tok = String(r.token_address).toLowerCase();
    const p = perTok[tok] = perTok[tok] || { buy: 0, sell: 0 };
    if (r.trade_direction === 'buy') p.buy += Number(r.input_amount); else p.sell += Number(r.output_amount);
  }
  for (const p of Object.values(perTok)) p.pnl = p.sell - p.buy;
  return { rows, map, perTok };
}

(async () => {
  const [idA, idB, labelA = 'A', labelB = 'B'] = process.argv.slice(2);
  if (!idA || !idB) { console.error('用法: node scripts/tmp-t263-parity.cjs <expA> <expB> [labelA] [labelB]'); process.exit(2); }
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const A = await load(db, idA); const B = await load(db, idB);
  const onlyA = [...A.map.keys()].filter((k) => !B.map.has(k));
  const onlyB = [...B.map.keys()].filter((k) => !A.map.has(k));
  let amtDiff = 0;
  for (const [k, ra] of A.map) { const rb = B.map.get(k); if (!rb) continue; if (Math.abs(Number(ra.input_amount) - Number(rb.input_amount)) > 1e-9 || Math.abs(Number(ra.output_amount) - Number(rb.output_amount)) > 1e-12 || Math.abs(Number(ra.unit_price) - Number(rb.unit_price)) > 1e-18) amtDiff++; }
  const toks = new Set([...Object.keys(A.perTok), ...Object.keys(B.perTok)]);
  let same = 0; const diff = [];
  for (const t of toks) { const pa = A.perTok[t] ? A.perTok[t].pnl : null; const pb = B.perTok[t] ? B.perTok[t].pnl : null; if (pa !== null && pb !== null && Math.abs(pa - pb) < 1e-9) same++; else diff.push({ t, pa, pb }); }
  const pnl = (R) => Object.values(R.perTok).reduce((s, p) => s + p.pnl, 0);
  const f = (x) => (x == null ? '∅' : x.toFixed(4));
  console.log(`对拍 ${labelA} vs ${labelB}`);
  console.log(`  成交笔数 ${A.rows.length} vs ${B.rows.length} | 票数 ${Object.keys(A.perTok).length} vs ${Object.keys(B.perTok).length} | PnL ${f(pnl(A))} vs ${f(pnl(B))}`);
  console.log(`  同键成交（token+方向+时刻）金额/价格不同: ${amtDiff} | 仅 ${labelA}: ${onlyA.length} | 仅 ${labelB}: ${onlyB.length}`);
  console.log(`  票级 PnL 逐位相同: ${same}/${toks.size}（不同 ${diff.length}）`);
  for (const k of onlyA.slice(0, 12)) console.log(`    仅 ${labelA}: ${k}`);
  for (const k of onlyB.slice(0, 12)) console.log(`    仅 ${labelB}: ${k}`);
  for (const d of diff.slice(0, 12)) console.log(`    票差 ${d.t.slice(0, 10)}… ${labelA}=${f(d.pa)} ${labelB}=${f(d.pb)}`);
  if (diff.length > 12) console.log('    …');
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
