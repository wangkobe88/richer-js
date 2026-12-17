#!/usr/bin/env node
// 临时（182 跑）：做市币「大额亏损单」的买入后逐笔 tick 明细——深挖卖出侧规律。
//   取死单（max600<20）里 pnl 最重的 N 张，输出买入后（链上序 > fire tick）逐笔 tick：
//   相对秒 / 价格较买入价 % / 买·卖 / 额度 B / 钱包序号。另给关键转折点（首跌穿买入价 / 首断流≥N秒 / 卖出占比过半时刻）。
// 用法：node scripts/tmp-mm-deadloss-ticks.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存> [N=10]
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3, N_RAW] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-deadloss-ticks.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存> [N=10]'); process.exit(2); }
const N = Number(N_RAW) || 10;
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
(async () => {
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const dead = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const byToken = caches[w];
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== TT || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; if (x.oc.max600 >= 20) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); dead.push({ w, sym: x.sym, a: x.a, pnl: x.pnl, max600: x.oc.max600, arr, cut, asis: loc.asis }); }
  }
  dead.sort((a, b) => a.pnl - b.pnl);
  const top = dead.slice(0, N);
  for (const d of top) {
    if (!d.cut) { console.log(`\n【${d.sym}】${d.a.slice(0,10)}… pnl ${d.pnl} 无 fire 定位`); continue; }
    const cutKey = keyOf(d.cut), tMs = d.cut.ms, entryP = d.cut.p;
    const after = d.arr.filter((t) => keyOf(t) > cutKey && t.ms <= tMs + 120000);
    const wmap = new Map();
    console.log(`\n【${d.sym}】${d.a.slice(0,10)}… ${d.w} pnl ${d.pnl.toFixed(4)} max600 ${d.max600} | 买入价 ${entryP?.toExponential(3)} | 买入后 ${after.length} 笔 tick（前 120s）`);
    let sellFirst = null, dropFirst = null, gap5 = null, gap10 = null, gap20 = null, gap30 = null, maxGap = 0, lastMs = tMs;
    let volBuy = 0, volSell = 0;
    for (const t of after) {
      if (!wmap.has(t.w)) wmap.set(t.w, wmap.size + 1);
      const sec = ((t.ms - tMs) / 1000).toFixed(0);
      const chg = entryP > 0 && t.p > 0 ? ((t.p / entryP - 1) * 100).toFixed(0) : '  -';
      const side = t.buy ? '买' : '卖';
      const bnb = (t.bnb === null ? 0 : t.bnb);
      if (t.buy) volBuy += bnb; else volSell += bnb;
      if (sellFirst === null && !t.buy) sellFirst = (t.ms - tMs) / 1000;
      if (dropFirst === null && t.p > 0 && entryP > 0 && t.p < entryP) dropFirst = (t.ms - tMs) / 1000;
      const gap = t.ms - lastMs;
      if (gap >= 5000 && gap5 === null) gap5 = gap / 1000;
      if (gap >= 10000 && gap10 === null) gap10 = gap / 1000;
      if (gap >= 20000 && gap20 === null) gap20 = gap / 1000;
      if (gap >= 30000 && gap30 === null) gap30 = gap / 1000;
      if (gap > maxGap) maxGap = gap;
      lastMs = t.ms;
      console.log(`    +${String(sec).padStart(3)}s  ${(chg >= 0 ? '+' : '') + chg}%  ${side} ${bnb.toFixed(3).padStart(7)}B  w${String(wmap.get(t.w)).padStart(2)}`);
    }
    console.log(`  ── 关键点：首笔卖出 +${sellFirst?.toFixed?.(0)}s ｜ 首跌穿买入价 +${dropFirst?.toFixed?.(0)}s ｜ 首断流≥5/10/20/30s = ${gap5 ?? '-'}/${gap10 ?? '-'}/${gap20 ?? '-'}/${gap30 ?? '-'} ｜ 120s 内买 ${volBuy.toFixed(2)}B / 卖 ${volSell.toFixed(2)}B（卖占比 ${(volSell / (volBuy + volSell) * 100).toFixed(0)}%）`);
  }
  console.log(`\nDEADLOSS_TICKS_OK ${top.length} 张`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
