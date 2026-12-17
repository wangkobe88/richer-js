#!/usr/bin/env node
// 临时（182 跑）：做市币「单个钱包反复交易」指纹分析。
//   对每个成交回合：买点前非尘 tick 按钱包（sender||trader）分组，算「单钱包最大笔数 / 笔数集中度（前1/2/3钱包占比）/ 钱包数 / 笔数」。
//   分死单 vs 大涨 对比 + dump 指定票的钱包笔数明细。
// 用法：node scripts/tmp-mm-wallet-freq.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存> [dump地址]
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3, DUMP] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-wallet-freq.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存> [dump地址]'); process.exit(2); }
const T = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const dumpAddr = DUMP ? String(DUMP).toLowerCase() : null;

async function loadTicks(dir, wantAddr) {
  const byToken = new Map();
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name); if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) {
        if (!line) continue; const t = JSON.parse(line);
        const a = String(t.token_address).toLowerCase();
        if (wantAddr && a !== wantAddr) continue;
        let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); }
        arr.push({ ms: Date.parse(t.block_time), bn: num(t.block_number), li: num(t.log_index), p: num(t.price_bnb), out: t.price_outlier === true, bnb: num(t.bnb_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy', w: String(t.sender_address || t.trader_address || '').toLowerCase() });
      }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return byToken;
}

function walletStats(arr, cut) {
  if (!arr || !arr.length || !cut) return null;
  const cutKey = keyOf(cut);
  const byW = new Map();
  let totalTrades = 0, totalBuy = 0, totalSell = 0;
  for (const t of arr) {
    if (keyOf(t) > cutKey) break;
    const amt = t.bnb === null ? 0 : t.bnb;
    if (amt < DUST) continue; // 非尘
    const w = t.w || '(unknown)';
    const e = byW.get(w) || { buy: 0, sell: 0 };
    if (t.buy) { e.buy++; totalBuy++; } else { e.sell++; totalSell++; }
    byW.set(w, e); totalTrades++;
  }
  const list = [...byW.entries()].map(([w, e]) => ({ w, trades: e.buy + e.sell, buy: e.buy, sell: e.sell })).sort((a, b) => b.trades - a.trades);
  const max1 = list.length ? list[0].trades : 0;
  const top2 = list.slice(0, 2).reduce((s, x) => s + x.trades, 0);
  const top3 = list.slice(0, 3).reduce((s, x) => s + x.trades, 0);
  return {
    wallets: list.length, trades: totalTrades, buy: totalBuy, sell: totalSell,
    maxWalletTrades: max1,
    top1Share: totalTrades ? max1 / totalTrades : null, top2Share: totalTrades ? top2 / totalTrades : null, top3Share: totalTrades ? top3 / totalTrades : null,
    tradesPerWallet: list.length ? totalTrades / list.length : null, list,
  };
}

(async () => {
  // 先扫 audit 找到所有成交回合地址，再按需装载 tick（dump 模式只载单票）
  const recs = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== T || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; recs.push({ w, a: x.a, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, tf: x.tf, at: x.at }); }
  }
  const caches = { w1: await loadTicks(C1, dumpAddr), w2: await loadTicks(C2, dumpAddr), w3: await loadTicks(C3, dumpAddr) };
  const out = [];
  for (const x of recs) {
    if (dumpAddr && x.a !== dumpAddr) continue;
    const byToken = caches[x.w];
    const arr = byToken.get(x.a);
    if (!arr) continue;
    const loc = locateFire(arr, x.tf);
    const cut = loc.fire || cutByTime(arr, Date.parse(x.at));
    const s = walletStats(arr, cut);
    if (s) out.push({ ...x, ...s });
  }

  if (dumpAddr) {
    const r = out[0];
    if (!r) { console.log('未找到该票的成交回合'); return; }
    console.log(`========== ${r.sym} (${r.a}) 买点前钱包笔数分布（sender||trader，非尘）==========`);
    console.log(`钱包 ${r.wallets} 个 / 交易 ${r.trades} 笔（买 ${r.buy} 卖 ${r.sell}）/ 单钱包最大 ${r.maxWalletTrades} 笔 / 前1钱包 ${(r.top1Share*100).toFixed(1)}% 前2 ${(r.top2Share*100).toFixed(1)}% 前3 ${(r.top3Share*100).toFixed(1)}% / 均 ${r.tradesPerWallet.toFixed(2)} 笔/钱包`);
    console.log('排名  钱包(前12位)              总笔数  买  卖');
    for (const [i, e] of r.list.slice(0, 15).entries()) console.log(`${String(i+1).padStart(2)}  ${e.w.slice(0,12).padEnd(22)} ${String(e.trades).padStart(3)}  ${String(e.buy).padStart(3)} ${String(e.sell).padStart(3)}`);
    return;
  }

  const dead = out.filter((r) => r.max600 < 20), big = out.filter((r) => r.max600 >= 100);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const f = (x) => (x === null ? '  -  ' : x.toFixed(2));
  console.log(`做市币成交 ${out.length} 回合（死单 ${dead.length} / 大涨 ${big.length}）\n`);
  console.log('指标                        死单      大涨');
  console.log('单钱包最大笔数              ' + f(mean(dead, 'maxWalletTrades')) + '      ' + f(mean(big, 'maxWalletTrades')));
  console.log('前1钱包笔数占比            ' + f(mean(dead, 'top1Share')) + '      ' + f(mean(big, 'top1Share')));
  console.log('前2钱包笔数占比            ' + f(mean(dead, 'top2Share')) + '      ' + f(mean(big, 'top2Share')));
  console.log('前3钱包笔数占比            ' + f(mean(dead, 'top3Share')) + '      ' + f(mean(big, 'top3Share')));
  console.log('钱包数                     ' + f(mean(dead, 'wallets')) + '      ' + f(mean(big, 'wallets')));
  console.log('交易笔数                   ' + f(mean(dead, 'trades')) + '      ' + f(mean(big, 'trades')));
  console.log('笔数/钱包                  ' + f(mean(dead, 'tradesPerWallet')) + '      ' + f(mean(big, 'tradesPerWallet')));
  const bucket = (k, edges) => {
    const parts = [];
    for (let i = 0; i <= edges.length; i++) {
      const lo = i === 0 ? -Infinity : edges[i - 1], hi = i === edges.length ? Infinity : edges[i];
      const sel = out.filter((r) => r[k] !== null && r[k] > lo && r[k] <= hi);
      const s = sel.reduce((a, r) => a + r.pnl, 0), wr = sel.filter((r) => r.pnl > 0).length / Math.max(1, sel.length);
      const deadN = sel.filter((r) => r.max600 < 20).length, bigN = sel.filter((r) => r.max600 >= 100).length;
      parts.push(`(${i===0?'-∞':edges[i-1]},${i===edges.length?'+∞':hi}]:${sel.length}回合 Σ${s.toFixed(2)}B ${(wr*100).toFixed(0)}% [死${deadN}/大${bigN}]`);
    }
    console.log('  [' + k + '] ' + parts.join('  '));
  };
  console.log('\n' + '单钱包最大笔数'.replace(/./g, ''));
  bucket('maxWalletTrades', [3, 5, 8, 12]);
  bucket('top1Share', [0.2, 0.3, 0.4, 0.5]);
  bucket('top2Share', [0.3, 0.4, 0.5, 0.6]);
  console.log(`\nWALLET_FREQ_OK`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
