#!/usr/bin/env node
// 临时（182 跑）：做市币卖出侧「买入后 T 秒检查点」阈值扫描——找死单 vs 赢家的可分离离场点。
//   信号（买入后 T 秒内累计）：sellShare=卖出占比 / newW=新增钱包 / blkCov=块覆盖（每块有交易占比）。
//   对每个阈值，看命中回合里 死单/小涨/大涨 的数量与 Σpnl；并给「命中就在 T 秒离场」的静态盈亏差（用 ret_T 近似离场价）。
// 用法：node scripts/tmp-mm-sell-side-threshold.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存> <T秒>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3, T_RAW] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-sell-side-threshold.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存> [T秒=30]'); process.exit(2); }
const T = Number(T_RAW) || 30;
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
function postEntry(arr, cut) {
  if (!arr || !cut) return null;
  const cutKey = keyOf(cut), tMs = cut.ms;
  const after = arr.filter((t) => keyOf(t) > cutKey);
  if (!after.length) return null;
  const preWallets = new Set(); for (const t of arr) if (keyOf(t) <= cutKey) preWallets.add(t.w);
  const seg = after.filter((t) => t.ms <= tMs + T * 1000);
  const nonDust = seg.filter((t) => (t.bnb === null ? 0 : t.bnb) >= DUST);
  let vol = 0, sell = 0;
  for (const t of nonDust) { vol += (t.bnb || 0); if (!t.buy) sell += (t.bnb || 0); }
  const newW = new Set(); for (const t of nonDust) if (!preWallets.has(t.w)) newW.add(t.w);
  const blks = new Set(nonDust.map((t) => t.bn));
  const bnSpan = blks.size ? (Math.max(...blks) - Math.min(...blks) + 1) : 0;
  const blkCov = bnSpan > 0 ? blks.size / bnSpan : null;
  return { sellShare: vol > 0 ? sell / vol : null, newW: newW.size, blkCov, vol };
}
(async () => {
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const rows = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const byToken = caches[w];
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== TT || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const p = postEntry(arr, cut); if (p) rows.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, retT: x.oc['ret' + T] ?? x.oc.ret30, ...p }); }
  }
  const dead = rows.filter((r) => r.max600 < 20), big = rows.filter((r) => r.max600 >= 100);
  const sum = (a) => a.reduce((s, r) => s + r.pnl, 0);
  const quant = (a, k, q) => { const v = a.map((r) => r[k]).filter((x) => x !== null).sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : null; };
  console.log(`买入后 ${T}s 检查点（做市币成交 ${rows.length}：死单 ${dead.length} / 大涨 ${big.length}）\n`);
  console.log('信号分布（死单 vs 大涨）：');
  console.log('  sellShare 卖出占比：死单 p25/p50/p75 = ' + [0.25,0.5,0.75].map((q)=>quant(dead,'sellShare',q)?.toFixed(2)).join('/') + ' ｜ 大涨 = ' + [0.25,0.5,0.75].map((q)=>quant(big,'sellShare',q)?.toFixed(2)).join('/'));
  console.log('  newW 新增钱包：死单 p25/p50/p75 = ' + [0.25,0.5,0.75].map((q)=>quant(dead,'newW',q)).join('/') + ' ｜ 大涨 = ' + [0.25,0.5,0.75].map((q)=>quant(big,'newW',q)).join('/'));
  console.log('  blkCov 块覆盖：死单 p25/p50/p75 = ' + [0.25,0.5,0.75].map((q)=>quant(dead,'blkCov',q)?.toFixed(2)).join('/') + ' ｜ 大涨 = ' + [0.25,0.5,0.75].map((q)=>quant(big,'blkCov',q)?.toFixed(2)).join('/'));
  console.log('\n阈值扫描（命中 = 在 ' + T + 's 离场；Σpnl(命中)=命中回合最终盈亏、ΣretT=在 T 秒离场的近似盈亏差）：');
  console.log('条件                         命中  死单  大涨  Σpnl(命中)  Σpnl(剩余)');
  const scan = (label, pred) => {
    const hit = rows.filter(pred), rest = rows.filter((r) => !pred(r));
    const hd = hit.filter((r) => r.max600 < 20).length, hb = hit.filter((r) => r.max600 >= 100).length;
    console.log(`${label.padEnd(28)} ${String(hit.length).padStart(4)} ${String(hd).padStart(4)} ${String(hb).padStart(5)} ${sum(hit).toFixed(2).padStart(9)} ${sum(rest).toFixed(2).padStart(10)}`);
  };
  scan('sellShare > 50%', (r) => r.sellShare > 0.5);
  scan('sellShare > 60%', (r) => r.sellShare > 0.6);
  scan('sellShare > 70%', (r) => r.sellShare > 0.7);
  scan('sellShare > 80%', (r) => r.sellShare > 0.8);
  scan('newW < 10', (r) => r.newW < 10);
  scan('newW < 15', (r) => r.newW < 15);
  scan('newW < 20', (r) => r.newW < 20);
  scan('blkCov < 30%', (r) => r.blkCov < 0.3);
  scan('blkCov < 40%', (r) => r.blkCov < 0.4);
  scan('sellShare>60% OR newW<15', (r) => r.sellShare > 0.6 || r.newW < 15);
  scan('sellShare>60% AND blkCov<40%', (r) => r.sellShare > 0.6 && r.blkCov < 0.4);
  console.log(`\nTHRESHOLD_OK T=${T}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
