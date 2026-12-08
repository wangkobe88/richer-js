#!/usr/bin/env node
// 读 ticks：按时间桶聚合打印（做市币识别研究用；零 DB——读 logs/mmstudy-data 快照）
// 用法：node scripts/mm-shape-study/bucket.cjs <addr>[,<addr>...] [--bucket 10] [--to 3600] [--src case|wss]
//   每桶一行：年龄段 | 笔数 | 有交易块数 | 买笔(钱包数,BNB,≥0.3B大单数,同块≥2钱包块的BNB占比) | 卖笔(钱包数,BNB) | curVs 首Highlights 低/高/末
const L = require('./lib.cjs');
const args = process.argv.slice(2);
const addrs = (args[0] || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.startsWith('0x'));
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
if (!addrs.length) { console.error('用法见文件头'); process.exit(1); }
const B = Number(opt('--bucket', 10)), TO = Number(opt('--to', 3600)), SRC = opt('--src', 'case');
const MINN = Number(opt('--minn', 0)); // 只打印有 ≥MINN 笔的桶（0=全打印）

let neo = null, caseCache = new Map(), members = null;
const wallet = (r) => (r.sender_address || r.trader_address || '').toLowerCase();
function load(addr) {
  if (SRC === 'wss' || SRC === 'auto') {
    if (!neo) neo = L.loadNewEra();
    const rows = neo.ticksByToken.get(addr);
    if (rows && rows.length) { const c = neo.createByAddr.get(addr); return { rows, meta: c ? { createdAtMs: Date.parse(c.block_time), payload: c.payload } : null, symbol: c && c.payload ? c.payload.symbol : '' }; }
    if (SRC === 'wss') return null;
  }
  const cid8 = (SRC === 'auto' || SRC === 'case') ? 'afd3c34f' : SRC;
  if (!caseCache.has(cid8)) caseCache.set(cid8, L.readJsonlGz(`case-ticks-${cid8}.jsonl.gz`));
  const rows = caseCache.get(cid8).filter((r) => r.token_address === addr);
  if (!rows.length) return null;
  if (!members) members = L.readJsonlGz('members.jsonl.gz');
  const m = members.find((x) => x.token_address === addr && x.collection_id.startsWith(cid8));
  return { rows, meta: m ? { createdAtMs: Date.parse(m.token_meta.blockTimeIso), payload: m.token_meta.payload, note: m.note } : null, symbol: m ? m.token_meta.payload.symbol : '' };
}
for (const addr of addrs) {
  const d = load(addr);
  if (!d) { console.log(`# ${addr}: 无 ticks`); continue; }
  const rows = d.rows; L.chainSort(rows);
  const bornMs = d.meta ? d.meta.createdAtMs : Date.parse(rows[0].block_time);
  const p0 = d.meta && d.meta.payload && d.meta.payload.launchPriceBnb > 0 ? d.meta.payload.launchPriceBnb : Number(rows[0].price_bnb);
  const cv = (r) => (Number(r.price_bnb) / p0 - 1) * 100;
  const life = (Date.parse(rows[rows.length - 1].block_time) - bornMs) / 1000;
  let hi = -Infinity, hiAge = 0;
  for (const r of rows) { const c = cv(r); if (c > hi) { hi = c; hiAge = (Date.parse(r.block_time) - bornMs) / 1000; } }
  console.log(`# ${addr} ${d.symbol || ''} 出生=${new Date(bornMs).toISOString().slice(5, 19)} 平台=${rows[0].platform} ticks=${rows.length} 生命=${life.toFixed(0)}s 峰值=+${hi.toFixed(0)}%@${hiAge.toFixed(0)}s${d.meta && d.meta.note ? '\n备注：' + d.meta.note.replace(/\n/g, ' / ').slice(0, 200) : ''}`);
  const nb = Math.min(Math.ceil(TO / B), Math.ceil(life / B) + 1);
  const buckets = Array.from({ length: nb }, () => ({ rows: [] }));
  for (const r of rows) {
    const age = (Date.parse(r.block_time) - bornMs) / 1000;
    const bi = Math.floor(age / B);
    if (bi >= 0 && bi < nb) buckets[bi].rows.push(r);
  }
  const gapsHist = {};
  for (let bi = 0; bi < nb; bi++) {
    const br = buckets[bi].rows;
    if (!br.length) continue;
    const buys = br.filter((r) => r.trade_type === 'buy'), sells = br.filter((r) => r.trade_type === 'sell');
    const blks = new Set(br.map((r) => Number(r.block_number)));
    const bb = buys.reduce((a, r) => a + Number(r.bnb_amount), 0), sb = sells.reduce((a, r) => a + Number(r.bnb_amount), 0);
    const bw = new Set(buys.map(wallet)), sw = new Set(sells.map(wallet));
    const big = buys.filter((r) => Number(r.bnb_amount) >= 0.3).length;
    // 同块 ≥2 钱包买入块的 BNB 占比
    const bbByBlk = new Map();
    for (const r of buys) { const b = Number(r.block_number); if (!bbByBlk.has(b)) bbByBlk.set(b, { bnb: 0, w: new Set() }); const o = bbByBlk.get(b); o.bnb += Number(r.bnb_amount); o.w.add(wallet(r)); }
    let multiBnb = 0, multiBlk = 0, buyBlk = 0;
    for (const o of bbByBlk.values()) { buyBlk++; if (o.w.size >= 2) { multiBnb += o.bnb; multiBlk++; } }
    const cvs = br.map(cv);
    const c0 = cvs[0], c1 = cvs[cvs.length - 1], clo = Math.min(...cvs), chi = Math.max(...cvs);
    // 最大单笔买 / 卖
    const maxB = Math.max(0, ...buys.map((r) => Number(r.bnb_amount))), maxS = Math.max(0, ...sells.map((r) => Number(r.bnb_amount)));
    console.log(`${String(bi * B).padStart(6)}~${String((bi + 1) * B).padEnd(5)}s n${String(br.length).padStart(4)} blk${String(blks.size).padStart(3)} | B${String(buys.length).padStart(3)} w${String(bw.size).padStart(3)} ${bb.toFixed(2).padStart(7)}B big${big} mBlk${String(multiBlk).padStart(2)}/${String(buyBlk).padEnd(3)} ${buyBlk ? (100 * multiBnb / bb).toFixed(0).padStart(3) : '  -'}% max${maxB.toFixed(2)} | S${String(sells.length).padStart(3)} w${String(sw.size).padStart(3)} ${sb.toFixed(2).padStart(7)}B max${maxS.toFixed(2)} | cv ${c0.toFixed(0).padStart(5)} ${clo.toFixed(0).padStart(5)}/${chi.toFixed(0).padEnd(6)} ${c1.toFixed(0).padStart(6)}`);
  }
}
