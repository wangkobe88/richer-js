#!/usr/bin/env node
// 临时（182 跑）：做市币「买入后持有人数（holder）趋势」——holder 在买入后是进（散户入场）还是出（离场），能否指导卖出。
//   对每个成交回合：算买入时点的 holder 数（净持仓>0 钱包数）→ 买入后 T 秒的 holder 变化（新增持有者 - 离场持有者）。
//   分死单(max600<20) vs 大涨(>=100) 对比 + 阈值扫描。
// 用法：node scripts/tmp-mm-holder-trend.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-holder-trend.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>'); process.exit(2); }
const TT = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
  const byToken = new Map();
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name); if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) { if (!line) continue; const t = JSON.parse(line); const a = String(t.token_address).toLowerCase(); let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); } arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bnb: num(t.bnb_amount), tok: num(t.token_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy', bn: num(t.block_number), li: num(t.log_index), w: String(t.sender_address || t.trader_address || '').toLowerCase() }); }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return byToken;
}
/** 持有者数 = 净 token 持仓 >0 的钱包数（含尘；简化口径） */
function holdersOf(tokens) { let n = 0; for (const v of tokens.values()) if (v > 0) n++; return n; }
function holderTrend(arr, cut) {
  if (!arr || !cut) return null;
  const cutKey = keyOf(cut), tMs = cut.ms;
  // 买入时点的净持仓（链上序 <= fire 的累计）
  const pre = new Map();
  for (const t of arr) { if (keyOf(t) > cutKey) break; const delta = t.buy ? (t.tok || 0) : -(t.tok || 0); pre.set(t.w, (pre.get(t.w) || 0) + delta); }
  const preHolders = holdersOf(pre);
  const o = { preHolders };
  for (const W of [30, 60, 120, 300]) {
    const cur = new Map(pre);
    for (const t of arr) { if (keyOf(t) <= cutKey) continue; if (t.ms > tMs + W * 1000) break; const delta = t.buy ? (t.tok || 0) : -(t.tok || 0); cur.set(t.w, (cur.get(t.w) || 0) + delta); }
    const curHolders = holdersOf(cur);
    o['h' + W] = curHolders;
    o['d' + W] = curHolders - preHolders;                          // 持有者净变化（正=进场）
    o['dr' + W] = preHolders > 0 ? (curHolders - preHolders) / preHolders : null; // 变化率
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
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== TT || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const p = holderTrend(arr, cut); if (p) rows.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ...p }); }
  }
  const dead = rows.filter((r) => r.max600 < 20), big = rows.filter((r) => r.max600 >= 100);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const f2 = (x, d = 1) => (x === null ? '  -  ' : x.toFixed(d));
  console.log(`做市币成交 ${rows.length}（死单 ${dead.length} / 大涨 ${big.length}）\n`);
  console.log('买入后 holder 趋势          死单        大涨');
  console.log('  买入时持有者数            ' + f2(mean(dead, 'preHolders'), 0) + '     ' + f2(mean(big, 'preHolders'), 0));
  for (const W of [30, 60, 120, 300]) {
    console.log(`  持有者净变化 ${W}s         ` + f2(mean(dead, 'd' + W), 0).padStart(5) + '      ' + f2(mean(big, 'd' + W), 0).padStart(5));
    console.log(`  持有者变化率 ${W}s         ` + f2(mean(dead, 'dr' + W) * 100, 0) + '%     ' + f2(mean(big, 'dr' + W) * 100, 0) + '%');
  }
  console.log('\n阈值扫描（买入后 60s 持有者净变化；命中 = 该桶；Σpnl）：');
  const scan = (label, pred) => {
    const hit = rows.filter(pred), rest = rows.filter((r) => !pred(r));
    const hd = hit.filter((r) => r.max600 < 20).length, hb = hit.filter((r) => r.max600 >= 100).length;
    const s = hit.reduce((a, r) => a + r.pnl, 0);
    console.log(`  ${label.padEnd(24)} 命中 ${String(hit.length).padStart(3)}（死单 ${String(hd).padStart(2)}/大涨 ${String(hb).padStart(2)}）Σpnl ${s.toFixed(2).padStart(8)}B`);
  };
  scan('持有者净变化 60s <= 0', (r) => r.d60 <= 0);
  scan('持有者净变化 60s < 0', (r) => r.d60 < 0);
  scan('持有者净变化 60s < -3', (r) => r.d60 < -3);
  scan('持有者变化率 60s <= 0', (r) => r.dr60 !== null && r.dr60 <= 0);
  scan('持有者变化率 60s <= -10%', (r) => r.dr60 !== null && r.dr60 <= -0.1);
  console.log(`\nHOLDER_TREND_OK`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
