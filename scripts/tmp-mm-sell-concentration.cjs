#!/usr/bin/env node
// 临时（182 跑）：做市币「买入后卖出钱包集中度」——验证「捆绑砸盘」是不是死单独有（卖出侧深挖）。
//   对每个成交回合，算买入后 60s/120s 的：
//     topShare1/3/5 = 卖出额 Top1/3/5 钱包 ÷ 全部卖出额（集中度：少数钱包砸=高）
//     repeatWallets = 卖出 ≥2 笔的钱包数（同一批钱包分批砸）
//     bundleSellBlocks = 同块 ≥3 个不同钱包卖出的块数（捆绑砸盘簇）
//   分死单(max600<20) vs 大涨(>=100) 对比 + 阈值扫描。
// 用法：node scripts/tmp-mm-sell-concentration.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存> [T秒=60]
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3, T_RAW] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-sell-concentration.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存> [T秒=60]'); process.exit(2); }
const T = Number(T_RAW) || 60;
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
function sellStruct(arr, cut) {
  if (!arr || !cut) return null;
  const cutKey = keyOf(cut), tMs = cut.ms;
  const after = arr.filter((t) => keyOf(t) > cutKey && t.ms <= tMs + T * 1000);
  const sells = after.filter((t) => !t.buy && (t.bnb === null ? 0 : t.bnb) >= DUST);
  if (!sells.length) return null;
  const byWallet = new Map();
  for (const t of sells) byWallet.set(t.w, (byWallet.get(t.w) || 0) + (t.bnb || 0));
  const totalSell = [...byWallet.values()].reduce((s, x) => s + x, 0);
  if (!(totalSell > 0)) return null;
  const vals = [...byWallet.values()].sort((a, b) => b - a);
  const top = (n) => vals.slice(0, n).reduce((s, x) => s + x, 0) / totalSell;
  // 同一钱包卖出 ≥2 笔
  const cnt = new Map();
  for (const t of sells) cnt.set(t.w, (cnt.get(t.w) || 0) + 1);
  const repeatWallets = [...cnt.values()].filter((c) => c >= 2).length;
  // 同块 ≥3 个不同钱包卖出（捆绑砸盘簇）
  const byBlock = new Map();
  for (const t of sells) { const k = t.bn; if (!byBlock.has(k)) byBlock.set(k, new Set()); byBlock.get(k).add(t.w); }
  let bundleSellBlocks = 0, bundleSellBnb = 0;
  for (const [, ws] of byBlock) if (ws.size >= 3) { bundleSellBlocks++; }
  // 同块 ≥3 钱包卖出的金额
  for (const t of sells) { const ws = byBlock.get(t.bn); if (ws && ws.size >= 3) bundleSellBnb += (t.bnb || 0); }
  return {
    nSell: sells.length, nWallets: byWallet.size, totalSell,
    top1: top(1), top3: top(3), top5: top(5),
    repeatWallets, repeatShare: sells.filter((t) => (cnt.get(t.w) || 0) >= 2).reduce((s, t) => s + (t.bnb || 0), 0) / totalSell,
    bundleSellBlocks, bundleSellShare: bundleSellBnb / totalSell,
  };
}
(async () => {
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const rows = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const byToken = caches[w];
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== TT || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const p = sellStruct(arr, cut); if (p) rows.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ...p }); }
  }
  const dead = rows.filter((r) => r.max600 < 20), big = rows.filter((r) => r.max600 >= 100);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const pct = (a, k, thr) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? (v.filter((x) => x > thr).length / v.length * 100) : null; };
  const f2 = (x, d = 2) => (x === null ? '  -  ' : x.toFixed(d));
  console.log(`买入后 ${T}s 卖出钱包结构（做市币成交 ${rows.length}：死单 ${dead.length} / 大涨 ${big.length}）\n`);
  console.log('指标                      死单        大涨');
  console.log('  Top1 钱包卖出占比       ' + f2(mean(dead, 'top1') * 100, 0) + '%      ' + f2(mean(big, 'top1') * 100, 0) + '%');
  console.log('  Top3 钱包卖出占比       ' + f2(mean(dead, 'top3') * 100, 0) + '%      ' + f2(mean(big, 'top3') * 100, 0) + '%');
  console.log('  Top5 钱包卖出占比       ' + f2(mean(dead, 'top5') * 100, 0) + '%      ' + f2(mean(big, 'top5') * 100, 0) + '%');
  console.log('  卖出钱包数              ' + f2(mean(dead, 'nWallets'), 0) + '     ' + f2(mean(big, 'nWallets'), 0));
  console.log('  重复卖出钱包数(≥2笔)   ' + f2(mean(dead, 'repeatWallets'), 0) + '      ' + f2(mean(big, 'repeatWallets'), 0));
  console.log('  重复卖出钱包占比        ' + f2(mean(dead, 'repeatShare') * 100, 0) + '%      ' + f2(mean(big, 'repeatShare') * 100, 0) + '%');
  console.log('  同块≥3钱包卖出的块数   ' + f2(mean(dead, 'bundleSellBlocks'), 0) + '      ' + f2(mean(big, 'bundleSellBlocks'), 0));
  console.log('  同块≥3钱包卖出额占比   ' + f2(mean(dead, 'bundleSellShare') * 100, 0) + '%      ' + f2(mean(big, 'bundleSellShare') * 100, 0) + '%');
  console.log('\n阈值扫描（命中 = 该桶；Σpnl）：');
  const scan = (label, pred) => {
    const hit = rows.filter(pred), rest = rows.filter((r) => !pred(r));
    const hd = hit.filter((r) => r.max600 < 20).length, hb = hit.filter((r) => r.max600 >= 100).length;
    const s = hit.reduce((a, r) => a + r.pnl, 0);
    console.log(`  ${label.padEnd(24)} 命中 ${String(hit.length).padStart(3)}（死单 ${String(hd).padStart(2)}/大涨 ${String(hb).padStart(2)}）Σpnl ${s.toFixed(2).padStart(8)}B`);
  };
  scan('Top3 占比 > 50%', (r) => r.top3 > 0.5);
  scan('Top3 占比 > 60%', (r) => r.top3 > 0.6);
  scan('Top3 占比 > 70%', (r) => r.top3 > 0.7);
  scan('重复卖出钱包占比 >50%', (r) => r.repeatShare > 0.5);
  scan('同块≥3钱包卖出额占比>40%', (r) => r.bundleSellShare > 0.4);
  scan('同块≥3钱包卖出额占比>50%', (r) => r.bundleSellShare > 0.5);
  console.log(`\nCONCENTRATION_OK T=${T}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
