#!/usr/bin/env node
// 做市币识别研究——「控盘持有型（上涨后不砸）」候选条件的事件级重放（零 DB）
// 每个候选条件=FA 既有键表达式，按块评估，记首中年龄/价格；再从 ticks 算首中后 30 分钟前向结局。
// 人群：新数据区全部 ≥8 笔的票 + 旧三个 case 集合（做对照）。
// 用法：node scripts/mm-shape-study/hold-replay.cjs   产物 out/hold-cands.json
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const R = require('./replay-lib.cjs');
const OUT_DIR = path.join(L.DATA_DIR, 'out');
const HOLD = 'tokenAgeSec >= 120 AND athVsFloorPct >= 100 AND mcapFromPeakPct <= 20 AND currentVsFloorPct >= 50';
const CANDS = [
  ['H1_hold120', HOLD],
  ['H2_hold300', HOLD.replace('tokenAgeSec >= 120', 'tokenAgeSec >= 300')],
  ['H3_hold120_buy', `${HOLD} AND anchorTickIsBuy == 1`],
  ['H4_pullback_resume', 'tokenAgeSec >= 120 AND athVsFloorPct >= 100 AND mcapFromPeakPct >= 10 AND mcapFromPeakPct <= 35 AND currentVsFloorPct >= 50 AND anchorTickIsBuy == 1 AND chg5Pct > 0'],
  ['H5_hold120_buy_quiet', `${HOLD} AND anchorTickIsBuy == 1 AND actTotalBnb30s <= 1.9`],
  ['H6_hold120_buy_bundle2', `${HOLD} AND anchorTickIsBuy == 1 AND bundle2WalletBnbSharePct >= 60`],
  ['H7_hold120_buy_quiet_bundle2', `${HOLD} AND anchorTickIsBuy == 1 AND actTotalBnb30s <= 1.9 AND bundle2WalletBnbSharePct >= 60`],
  ['H8_hold120_neverBelow20', `${HOLD} AND launchMinVsFloorPct >= 20`],
  ['H9_hold60_buy', 'tokenAgeSec >= 60 AND athVsFloorPct >= 100 AND mcapFromPeakPct <= 15 AND currentVsFloorPct >= 60 AND anchorTickIsBuy == 1'],
  ['H10_hold120_buy_ath200', `tokenAgeSec >= 120 AND athVsFloorPct >= 200 AND mcapFromPeakPct <= 20 AND currentVsFloorPct >= 50 AND anchorTickIsBuy == 1`],
  ['H11_hold120_lowwave_buy', 'tokenAgeSec >= 120 AND athVsFloorPct >= 50 AND mcapFromPeakPct <= 20 AND currentVsFloorPct >= 30 AND anchorTickIsBuy == 1'],
  ['H12_hold120_buy_cap300', `${HOLD} AND anchorTickIsBuy == 1 AND currentVsFloorPct <= 300`],
  ['H13_hold60_buy_cap150', 'tokenAgeSec >= 60 AND athVsFloorPct >= 100 AND mcapFromPeakPct <= 15 AND currentVsFloorPct >= 60 AND currentVsFloorPct <= 150 AND anchorTickIsBuy == 1'],
  ['H14_hold120_buy_cap150', `${HOLD} AND anchorTickIsBuy == 1 AND currentVsFloorPct <= 150`],
  ['H15_hold120_cap150', `${HOLD} AND currentVsFloorPct <= 150`],
].map(([name, text]) => ({ name, text }));

function fwd(rows, bornMs, p0, hitAge, fwdSec) {
  const rel = rows.filter((r) => !r.price_outlier && Number(r.bnb_amount) >= 0.002);
  if (!rel.length) return null;
  const P0 = p0 > 0 ? p0 : Number(rel[0].price_bnb);
  let hitP = null;
  for (const r of rel) { const a = (Date.parse(r.block_time) - bornMs) / 1000; if (a > hitAge) break; hitP = Number(r.price_bnb); }
  if (hitP == null) return null;
  let hi = -1e9, tHi = null, endX = null;
  const pathX = [];
  for (const r of rel) {
    const a = (Date.parse(r.block_time) - bornMs) / 1000; if (a < hitAge || a > hitAge + fwdSec) continue;
    const x = Number(r.price_bnb) / hitP - 1; pathX.push(x); if (x > hi) { hi = x; tHi = a; } endX = x;
  }
  if (!pathX.length) return null;
  let loBefore = 1e9; for (const r of rel) { const a = (Date.parse(r.block_time) - bornMs) / 1000; if (a < hitAge || a > tHi) continue; const x = Number(r.price_bnb) / hitP - 1; if (x < loBefore) loBefore = x; }
  const sim = (tp, sl) => { for (const x of pathX) { if (x >= tp) return tp; if (x <= sl) return sl; } return endX; };
  return { up: hi, loBefore, end: endX, tUp: tHi - hitAge, simA: sim(0.5, -0.25), simB: sim(0.3, -0.2), simC: sim(1.0, -0.3) };
}

async function main() {
  const t0 = Date.now();
  await R.initRosters(); R.ensureEvaluator();
  const neo = L.loadNewEra();
  const members = L.readJsonlGz('members.jsonl.gz');
  const noteNew = new Map(members.filter((m) => m.collection_id.startsWith('afd3c34f')).map((m) => [m.token_address, m.note || '']));
  const mmNew = new Set([...noteNew.entries()].filter(([, n]) => /做市/.test(n)).map(([a]) => a));
  const shapeLike = new Set(['0x1e655ebf97a4b8077baa82a4e560fd4031ab7777', '0x5e2d4b9ad7282558364220369320cab425a07777', '0x659e7ea146b430c79306158302a26ee3c62a7777', '0xfb637553b4bd25632d58f45553b8cce4d2d37777']);
  const out = { new: [], old: [] };
  // 新数据区
  for (const [addr, rows] of neo.ticksByToken) {
    if (rows.length < 8) continue;
    const c = neo.createByAddr.get(addr); const p = c && c.payload ? c.payload : {};
    const bornMs = c ? Date.parse(c.block_time) : Date.parse(rows[0].block_time);
    const r = R.replayToken({ addr, meta: c ? R.metaFromCreate(c.platform, p, c.block_time) : null, ticksAsc: rows }, { series: false, evals: false, extraConds: CANDS });
    if (!r) continue;
    const p0 = p.launchPriceBnb > 0 ? p.launchPriceBnb : 0;
    const mx = r.ser ? null : null; // 最高涨幅由 shape 文件提供（snap-new.json 的 mx）
    const hits = {};
    for (const [k, h] of Object.entries(r.extraHit)) hits[k] = { ...h, fwd: fwd(rows, bornMs, p0, h.age, 1800) };
    out.new.push({ addr, n: rows.length, life: (Date.parse(rows[rows.length - 1].block_time) - bornMs) / 1000, bornMs, mm: mmNew.has(addr), shapeLike: shapeLike.has(addr), hits, cur: r.firstHit.CURRENT ? 1 : 0 });
  }
  console.log(`新数据区 ${out.new.length} 票（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
  // 旧集合
  for (const cid8 of ['a8414632', '42c55a58', '421cc25a']) {
    const ms = members.filter((m) => m.collection_id.startsWith(cid8));
    const byTok = L.groupBy(L.readJsonlGz(`case-ticks-${cid8}.jsonl.gz`), (x) => x.token_address);
    for (const m of ms) {
      const rows = byTok.get(m.token_address) || []; if (rows.length < 8) continue; L.chainSort(rows);
      const p = m.token_meta.payload || {}; const bornMs = Date.parse(m.token_meta.blockTimeIso);
      const r = R.replayToken({ addr: m.token_address, meta: R.metaFromCreate(m.platform, p, m.token_meta.blockTimeIso), ticksAsc: rows }, { series: false, evals: false, extraConds: CANDS });
      if (!r) continue;
      const hits = {}; for (const [k, h] of Object.entries(r.extraHit)) hits[k] = { ...h, fwd: fwd(rows, bornMs, p.launchPriceBnb > 0 ? p.launchPriceBnb : 0, h.age, 1800) };
      out.old.push({ addr: m.token_address, collection: cid8, note: m.note || '', n: rows.length, life: (Date.parse(rows[rows.length - 1].block_time) - bornMs) / 1000, hits, cur: r.firstHit.CURRENT ? 1 : 0 });
    }
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'hold-cands.json'), JSON.stringify(out));
  console.log(`旧集合 ${out.old.length} 票；写出 hold-cands.json（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
}
main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
