#!/usr/bin/env node
// 临时（182 跑）：做市币「买入后」流动性 / 散户 / 形态特征——找死单 vs 赢家的分化点（卖出侧研究第一步）。
//   对每个成交回合：定位 fire tick（买入）→ 取买入后（链上序 > fire）的 tick → 算各时间窗的
//   成交额（买+卖）/ 新增钱包（首次出现在买入后）/ 卖出占比 / 断流间隔 / 块覆盖（每块都有交易是否持续）。
//   分组：死单(max600<20) / 小涨(20~100) / 大涨(>=100)。
// 用法：node scripts/tmp-mm-sell-side-explore.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-sell-side-explore.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>'); process.exit(2); }
const T = 'market_maker_regular_pit';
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

/** 买入后特征：after = 链上序 > fire 的 tick；按时间窗分桶算 */
function postEntry(arr, cut) {
  if (!arr || !cut) return null;
  const cutKey = keyOf(cut), tMs = cut.ms;
  const after = arr.filter((t) => keyOf(t) > cutKey);
  if (!after.length) return null;
  // 买入前已出现的钱包（用于「新增钱包」）
  const preWallets = new Set();
  for (const t of arr) { if (keyOf(t) <= cutKey) preWallets.add(t.w); }
  const wins = [30, 60, 120, 300];
  const o = { entryP: cut.p };
  for (const W of wins) {
    const seg = after.filter((t) => t.ms <= tMs + W * 1000);
    const nonDust = seg.filter((t) => (t.bnb === null ? 0 : t.bnb) >= DUST);
    let vol = 0, buyVol = 0, sellVol = 0;
    for (const t of nonDust) { vol += (t.bnb || 0); if (t.buy) buyVol += (t.bnb || 0); else sellVol += (t.bnb || 0); }
    const newW = new Set(); for (const t of nonDust) if (!preWallets.has(t.w)) newW.add(t.w);
    // 断流：买入后到该窗内，最大相邻 tick 时间间隔
    let maxGap = 0; for (let i = 1; i < nonDust.length; i++) { const g = nonDust[i].ms - nonDust[i - 1].ms; if (g > maxGap) maxGap = g; }
    o['vol' + W] = vol; o['buy' + W] = buyVol; o['sell' + W] = sellVol;
    o['sellShare' + W] = vol > 0 ? sellVol / vol : null;
    o['newW' + W] = newW.size;
    o['maxGap' + W] = maxGap;
    // 块覆盖：该窗内「每块都有交易」的近似 = 有成交的块数 / 时间跨度块数
    const blks = new Set(nonDust.map((t) => t.bn));
    const bnSpan = blks.size ? (Math.max(...blks) - Math.min(...blks) + 1) : 0;
    o['blkCov' + W] = bnSpan > 0 ? blks.size / bnSpan : null;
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
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== T || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const p = postEntry(arr, cut); if (p) rows.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ret30: x.oc.ret30, ret60: x.oc.ret60, ret120: x.oc.ret120, ...p }); }
  }
  const dead = rows.filter((r) => r.max600 < 20), mid = rows.filter((r) => r.max600 >= 20 && r.max600 < 100), big = rows.filter((r) => r.max600 >= 100);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const f2 = (x, d = 2) => (x === null ? '  -  ' : x.toFixed(d));
  console.log(`做市币成交 ${rows.length}（死单 ${dead.length} / 小涨 ${mid.length} / 大涨 ${big.length}）\n`);
  console.log('买入后特征                     死单        小涨        大涨');
  for (const W of [30, 60, 120, 300]) {
    console.log(`  成交额 ${W}s（买+卖 B）        ${f2(mean(dead, 'vol' + W))}   ${f2(mean(mid, 'vol' + W))}   ${f2(mean(big, 'vol' + W))}`);
    console.log(`  卖出占比 ${W}s               ${f2(mean(dead, 'sellShare' + W) * 100, 0)}%      ${f2(mean(mid, 'sellShare' + W) * 100, 0)}%      ${f2(mean(big, 'sellShare' + W) * 100, 0)}%`);
    console.log(`  新增钱包 ${W}s               ${f2(mean(dead, 'newW' + W), 0)}      ${f2(mean(mid, 'newW' + W), 0)}      ${f2(mean(big, 'newW' + W), 0)}`);
    console.log(`  最大断流间隔 ${W}s            ${f2(mean(dead, 'maxGap' + W) / 1000, 1)}s     ${f2(mean(mid, 'maxGap' + W) / 1000, 1)}s     ${f2(mean(big, 'maxGap' + W) / 1000, 1)}s`);
    console.log(`  块覆盖 ${W}s                ${f2(mean(dead, 'blkCov' + W) * 100, 0)}%     ${f2(mean(mid, 'blkCov' + W) * 100, 0)}%     ${f2(mean(big, 'blkCov' + W) * 100, 0)}%`);
  }
  console.log(`\nPOST_ENTRY_OK`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
