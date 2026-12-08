#!/usr/bin/env node
// 读 ticks：按块聚合打印（做市币识别研究用；零 DB——读 logs/mmstudy-data 快照）
// 用法：node scripts/mm-shape-study/view.cjs <addr> [--from 0] [--to 600] [--max 400] [--src case|wss|<cid8>] [--raw]
//   年龄=block_time - 出生时刻（wss_events token_create）；curVs=价/发行价P0-1（P0=payload.launchPriceBnb，缺则首笔价）
const L = require('./lib.cjs');
const args = process.argv.slice(2);
const addr = (args[0] || '').toLowerCase();
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const has = (k) => args.includes(k);
if (!addr.startsWith('0x')) { console.error('用法见文件头'); process.exit(1); }
const FROM = Number(opt('--from', 0)), TO = Number(opt('--to', 600)), MAX = Number(opt('--max', 400));

let rows, meta = null, srcName = '';
const src = opt('--src', 'case');
if (src === 'wss') {
  const neo = L.loadNewEra();
  rows = neo.ticksByToken.get(addr) || [];
  const c = neo.createByAddr.get(addr);
  if (c) meta = { createdAtMs: Date.parse(c.block_time), payload: c.payload };
  srcName = 'wss_price_ticks';
} else {
  const cid8 = src === 'case' ? 'afd3c34f' : src;
  const all = L.readJsonlGz(`case-ticks-${cid8}.jsonl.gz`);
  rows = all.filter((r) => r.token_address === addr);
  const members = L.readJsonlGz('members.jsonl.gz');
  const m = members.find((x) => x.token_address === addr && x.collection_id.startsWith(cid8));
  if (m) meta = { createdAtMs: Date.parse(m.token_meta.blockTimeIso), payload: m.token_meta.payload, note: m.note, symbol: m.token_meta.payload.symbol };
  srcName = `case_ticks ${cid8}`;
}
L.chainSort(rows);
if (!rows.length) { console.error('无 ticks', addr, srcName); process.exit(2); }
const bornMs = meta ? meta.createdAtMs : Date.parse(rows[0].block_time);
const p0 = meta && meta.payload && meta.payload.launchPriceBnb > 0 ? meta.payload.launchPriceBnb : Number(rows[0].price_bnb);
const p0src = meta && meta.payload && meta.payload.launchPriceBnb > 0 ? 'P0' : 'first';
const short = (a) => (a ? a.slice(2, 8) : '------');
const wallet = (r) => (r.sender_address || r.trader_address || '').toLowerCase();
const f = (x, d = 3) => (x == null || Number.isNaN(x) ? '-' : x.toFixed(d));

console.log(`# ${addr} ${meta && meta.payload ? meta.payload.symbol : ''} 平台=${rows[0].platform} 出生=${new Date(bornMs).toISOString()} ticks=${rows.length} 生命=${((Date.parse(rows[rows.length - 1].block_time) - bornMs) / 1000).toFixed(1)}s P0=${p0.toExponential(3)}(${p0src}) src=${srcName}`);
if (meta && meta.note) console.log(`备注：${meta.note.replace(/\n/g, ' / ')}`);
if (has('--raw')) {
  let n = 0;
  for (const r of rows) {
    const age = (Date.parse(r.block_time) - bornMs) / 1000;
    if (age < FROM || age > TO) continue;
    const cv = (Number(r.price_bnb) / p0 - 1) * 100;
    console.log(`${age.toFixed(1).padStart(7)}s blk ${String(r.block_number).slice(-6)} li ${String(r.log_index).padStart(3)} ${r.trade_type === 'buy' ? 'B' : 'S'} w ${short(wallet(r))} tr ${short(r.trader_address)} ${f(Number(r.bnb_amount), 4)}B ${f(Number(r.token_amount) / 1e6, 2)}M  curVs ${cv.toFixed(1).padStart(7)}%${r.price_outlier ? ' OUTLIER' : ''}`);
    if (++n >= MAX) break;
  }
  process.exit(0);
}
// 按块聚合
const byBlk = new Map();
for (const r of rows) {
  const b = Number(r.block_number);
  if (!byBlk.has(b)) byBlk.set(b, { b, t: Date.parse(r.block_time), rows: [] });
  byBlk.get(b).rows.push(r);
}
const blocks = [...byBlk.values()].sort((a, b) => a.b - b.b);
const firstBlk = blocks[0].b;
let n = 0, lastAge = null;
for (let i = 0; i < blocks.length; i++) {
  const blk = blocks[i];
  const age = (blk.t - bornMs) / 1000;
  if (age > TO) break;
  if (age >= FROM) {
    const gap = i > 0 ? blk.b - blocks[i - 1].b : 0;
    const buys = blk.rows.filter((r) => r.trade_type === 'buy'), sells = blk.rows.filter((r) => r.trade_type === 'sell');
    const bb = buys.reduce((a, r) => a + Number(r.bnb_amount), 0), sb = sells.reduce((a, r) => a + Number(r.bnb_amount), 0);
    const bw = [...new Set(buys.map(wallet))], sw = [...new Set(sells.map(wallet))];
    const last = blk.rows[blk.rows.length - 1];
    const hi = Math.max(...blk.rows.map((r) => Number(r.price_bnb))), lo = Math.min(...blk.rows.map((r) => Number(r.price_bnb)));
    const amounts = buys.map((r) => Number(r.bnb_amount)).sort((a, b) => b - a).slice(0, 6).map((x) => x.toFixed(3)).join(',');
    const big = buys.filter((r) => Number(r.bnb_amount) >= 0.3).length;
    const dt = lastAge == null ? '' : `+${(age - lastAge).toFixed(1)}s`;
    console.log(`${age.toFixed(1).padStart(7)}s${dt.padStart(9)} blk+${String(blk.b - firstBlk).padStart(4)} gap${String(gap).padStart(4)} n${String(blk.rows.length).padStart(3)} B${String(buys.length).padStart(2)}(${bw.length}w,${f(bb, 2)}B${big ? ',big' + big : ''}) S${String(sells.length).padStart(2)}(${sw.length}w,${f(sb, 2)}B) px ${(((lo + hi) / 2 / p0 - 1) * 100).toFixed(1).padStart(7)}% ${amounts}`);
    lastAge = age;
    if (++n >= MAX) { console.log('…（--max 截断）'); break; }
  } else {
    lastAge = age;
  }
}
