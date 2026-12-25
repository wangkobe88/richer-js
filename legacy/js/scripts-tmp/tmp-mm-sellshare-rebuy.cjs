#!/usr/bin/env node
// 临时（182 跑）：做市币「买入后卖出占比 >60%」命中回合的「卖出后恢复」分析——找死单 vs 被误伤大涨币的分化点（买回机制预备）。
//   口径：买入后 30s 卖出占比 >60% 的回合，看 30s→60s→120s→300s 卖出占比是「回落」还是「持续高」、新增钱包是否重新涌入。
//   若误伤大涨币在卖出后卖出占比回落 + 散户涌入，而死单持续高 → 买回信号。
// 用法：node scripts/tmp-mm-sellshare-rebuy.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-sellshare-rebuy.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>'); process.exit(2); }
const TT = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
  const byToken = new Map();
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name); if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) { if (!line) continue; const t = JSON.parse(line); const a = String(t.token_address).toLowerCase(); let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); } arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bnb: num(t.bnb_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy', bn: num(t.block_number), li: num(t.log_index), w: String(t.sender_address || t.trader_address || '').toLowerCase() }); }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return byToken;
}
function windows(arr, cut) {
  if (!arr || !cut) return null;
  const cutKey = keyOf(cut), tMs = cut.ms;
  const after = arr.filter((t) => keyOf(t) > cutKey);
  if (!after.length) return null;
  const preWallets = new Set(); for (const t of arr) if (keyOf(t) <= cutKey) preWallets.add(t.w);
  const o = {};
  for (const W of [30, 60, 120, 300]) {
    const seg = after.filter((t) => t.ms <= tMs + W * 1000);
    const nonDust = seg.filter((t) => (t.bnb === null ? 0 : t.bnb) >= DUST);
    let vol = 0, sell = 0;
    for (const t of nonDust) { vol += (t.bnb || 0); if (!t.buy) sell += (t.bnb || 0); }
    const newW = new Set(); for (const t of nonDust) if (!preWallets.has(t.w)) newW.add(t.w);
    let peakP = 0; for (const t of nonDust) if (t.p > peakP) peakP = t.p;
    o['ss' + W] = vol > 0 ? sell / vol : null;   // 卖出占比
    o['nw' + W] = newW.size;                      // 新增钱包（买入后累计）
    o['pk' + W] = cut.p > 0 ? peakP / cut.p - 1 : null; // 该窗内最高涨幅
  }
  return o;
}
(async () => {
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const rows = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const byToken = caches[w];
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== TT || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const p = windows(arr, cut); if (p) rows.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ...p }); }
  }
  const hit = rows.filter((r) => r.ss30 !== null && r.ss30 > 0.6);
  const bigHit = hit.filter((r) => r.max600 >= 100), deadHit = hit.filter((r) => r.max600 < 20);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const f2 = (x, d = 2) => (x === null ? '  -  ' : x.toFixed(d));
  console.log(`sellShare30>60% 命中 ${hit.length}（大涨 ${bigHit.length} / 死单 ${deadHit.length} / 小涨 ${hit.length - bigHit.length - deadHit.length}）\n`);
  console.log('卖出后走势                误伤大涨     死单');
  for (const W of [30, 60, 120, 300]) {
    console.log(`  卖出占比 ${W}s           ${f2(mean(bigHit, 'ss' + W) * 100, 0)}%       ${f2(mean(deadHit, 'ss' + W) * 100, 0)}%`);
    console.log(`  新增钱包(累计) ${W}s     ${f2(mean(bigHit, 'nw' + W), 0)}       ${f2(mean(deadHit, 'nw' + W), 0)}`);
    console.log(`  窗内最高涨幅 ${W}s       ${f2(mean(bigHit, 'pk' + W) * 100, 0)}%       ${f2(mean(deadHit, 'pk' + W) * 100, 0)}%`);
  }
  console.log('\n命中明细（sellShare30>60%）：');
  for (const r of hit.sort((a, b) => b.max600 - a.max600)) {
    console.log(`  ${(r.sym || '?').slice(0, 12).padEnd(12)} ${r.w} pnl ${r.pnl.toFixed(4).padStart(8)} max600 ${String(r.max600).padStart(5)} ss30/60/120=${(r.ss30*100).toFixed(0)}/${(r.ss60*100).toFixed(0)}/${(r.ss120*100).toFixed(0)}% nw30/60=${r.nw30}/${r.nw60} pk60=${(r.pk60*100).toFixed(0)}%`);
  }
  console.log(`\nREBUY_OK`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
