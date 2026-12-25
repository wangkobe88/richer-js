#!/usr/bin/env node
// 临时（182 跑）：做市币「两个最大捆绑块的买入额之和」分桶——用户思路：单个捆绑块 2B 阈值之外，
//   「top2 单块买入额之和」是否更能捕捉「分两次拉高」的形状。
//   对每个成交回合：买点前（链上序<=fire）的买入 tick 按块聚合，取最大的 2 个块的买入额之和。
//   分桶 + 死单/大涨对比 + 阈值扫描。另给 top1（=maxBlockBuyBnb）对照。
// 用法：node scripts/tmp-mm-top2block.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-top2block.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>'); process.exit(2); }
const TT = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
  const byToken = new Map();
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name); if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) { if (!line) continue; const t = JSON.parse(line); const a = String(t.token_address).toLowerCase(); let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); } arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bnb: num(t.bnb_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy', bn: num(t.block_number), li: num(t.log_index) }); }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return byToken;
}
function blockBuys(arr, cut) {
  if (!arr || !cut) return null;
  const cutKey = keyOf(cut);
  const byBlock = new Map();
  for (const t of arr) {
    if (keyOf(t) > cutKey) break;
    if (!t.buy || (t.bnb === null ? 0 : t.bnb) < DUST) continue;
    byBlock.set(t.bn, (byBlock.get(t.bn) || 0) + (t.bnb || 0));
  }
  const vals = [...byBlock.values()].sort((a, b) => b - a);
  return { top1: vals[0] || 0, top2: (vals[0] || 0) + (vals[1] || 0), top3: (vals[0] || 0) + (vals[1] || 0) + (vals[2] || 0), nBlocks: vals.length };
}
(async () => {
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const rows = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const byToken = caches[w];
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== TT || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const p = blockBuys(arr, cut); if (p) rows.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ...p }); }
  }
  const dead = rows.filter((r) => r.max600 < 20), big = rows.filter((r) => r.max600 >= 100);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  console.log(`做市币成交 ${rows.length}（死单 ${dead.length} / 大涨 ${big.length}）\n`);
  console.log('top1（单块最大）均值：死单 ' + mean(dead, 'top1').toFixed(2) + ' | 大涨 ' + mean(big, 'top1').toFixed(2));
  console.log('top2（两最大块和）均值：死单 ' + mean(dead, 'top2').toFixed(2) + ' | 大涨 ' + mean(big, 'top2').toFixed(2));
  console.log('top3（三最大块和）均值：死单 ' + mean(dead, 'top3').toFixed(2) + ' | 大涨 ' + mean(big, 'top3').toFixed(2));
  const sum = (a) => a.reduce((s, r) => s + r.pnl, 0);
  const wr = (a) => a.filter((r) => r.pnl > 0).length / Math.max(1, a.length);
  console.log('\n阈值扫描（命中=该桶；Σpnl）：');
  const scan = (label, k, thr) => {
    const hit = rows.filter((r) => r[k] > thr), rest = rows.filter((r) => r[k] <= thr);
    const hd = hit.filter((r) => r.max600 < 20).length, hb = hit.filter((r) => r.max600 >= 100).length;
    console.log(`  ${label.padEnd(22)} 命中 ${String(hit.length).padStart(3)}（死单 ${String(hd).padStart(2)}/大涨 ${String(hb).padStart(2)}）Σpnl(命中) ${sum(hit).toFixed(2).padStart(8)}B 剩 ${sum(rest).toFixed(2).padStart(8)}B`);
  };
  for (const thr of [2, 2.5, 3]) scan(`top1 > ${thr}B`, 'top1', thr);
  for (const thr of [3, 3.5, 4, 4.5]) scan(`top2 > ${thr}B`, 'top2', thr);
  for (const thr of [4, 5, 6]) scan(`top3 > ${thr}B`, 'top3', thr);
  // top2 > 阈值 的明细
  console.log('\n=== top2 > 3.5B 明细 ===');
  for (const r of rows.filter((r) => r.top2 > 3.5).sort((a, b) => a.pnl - b.pnl)) {
    console.log(`  ${(r.sym || '?').slice(0, 12).padEnd(12)} ${r.w} pnl ${r.pnl.toFixed(4).padStart(8)} max600 ${String(r.max600).padStart(5)} top1 ${r.top1.toFixed(2)} top2 ${r.top2.toFixed(2)}`);
  }
  console.log(`\nTOP2_OK`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
