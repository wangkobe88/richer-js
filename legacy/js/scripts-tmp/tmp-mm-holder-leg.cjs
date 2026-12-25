#!/usr/bin/env node
// 临时（182 跑）：验证「holder 增长腿」假设——用全史 holderCount 峰值（而非 8 块滑动窗）捕捉「持有人数已见顶」。
//   指标：holderCountVsPeak=当前/峰值（1=在峰值，<1=已回落）；peakAgeSec=峰值块到 fire 的秒数；drawdownPct=(峰值-当前)/峰值%。
//   对照现有 8 块窗 holderTrend（HolderCountUp/MedianUp 只覆盖 ~10% 死单，因窗口太短看不到 4 秒前就发生的见顶）。
// 用法：node scripts/tmp-mm-holder-leg.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-holder-leg.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>'); process.exit(2); }
const T = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
  const byToken = new Map();
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name); if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) { if (!line) continue; const t = JSON.parse(line); const a = String(t.token_address).toLowerCase(); let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); } arr.push({ ms: Date.parse(t.block_time), bn: num(t.block_number), li: num(t.log_index), p: num(t.price_bnb), out: t.price_outlier === true, bnb: num(t.bnb_amount), tok: num(t.token_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy', w: String(t.sender_address || t.trader_address || '').toLowerCase() }); }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return byToken;
}

/** 重建 holderCount 序列（每块末净持仓 >0 钱包数），返回 {peak, peakMs, now, vsPeak, peakAgeSec, drawdownPct, series} */
function holderLeg(arr, cut) {
  if (!arr || !arr.length || !cut) return null;
  const cutKey = keyOf(cut);
  const net = new Map(); // wallet → 净 token 持仓
  let peak = 0, peakMs = null, now = 0;
  let lastBlock = null;
  for (const t of arr) {
    if (keyOf(t) > cutKey) break;
    const bnb = t.bnb === null ? 0 : t.bnb;
    if (bnb < DUST) continue; // 尘 tick 不喂 FA
    if (t.tok === null) continue; // 缺 token_amount 跳过（回测装载一般都有）
    const w = t.w || '(unknown)';
    const cur = (net.get(w) || 0) + (t.buy ? t.tok : -t.tok);
    if (cur > 0) net.set(w, cur); else net.delete(w);
    // 块末快照：新 block 或本块最后一笔时结算
    if (t.bn !== lastBlock) { if (lastBlock !== null) { const c = net.size; if (c > peak) { peak = c; peakMs = t.ms; } } lastBlock = t.bn; }
    now = net.size;
  }
  // 最后一个块也结算
  if (peak === 0 || now > 0) { if (now > peak) { peak = now; peakMs = cut.ms; } }
  if (peak === 0) return null;
  return {
    peak, now, vsPeak: now / peak, peakAgeSec: peakMs !== null ? (cut.ms - peakMs) / 1000 : null,
    drawdownPct: (peak - now) / peak * 100,
  };
}

(async () => {
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const out = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const byToken = caches[w];
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== T || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); if (!arr) continue; const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const h = holderLeg(arr, cut); if (h) out.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ...h }); }
  }
  const dead = out.filter((r) => r.max600 < 20), big = out.filter((r) => r.max600 >= 100);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const f = (x) => (x === null ? '  -  ' : x.toFixed(3));
  console.log(`回合 ${out.length}（死单 ${dead.length} / 大涨 ${big.length}）\n`);
  console.log('指标                         死单      大涨');
  console.log('holderCountVsPeak 当前/峰值  ' + f(mean(dead, 'vsPeak')) + '    ' + f(mean(big, 'vsPeak')));
  console.log('peakAgeSec 峰值年龄(秒)       ' + f(mean(dead, 'peakAgeSec')) + '    ' + f(mean(big, 'peakAgeSec')));
  console.log('drawdownPct 距峰值回撤%      ' + f(mean(dead, 'drawdownPct')) + '    ' + f(mean(big, 'drawdownPct')));
  const bucket = (k, label, edges) => {
    console.log(`\n[${label}]`);
    for (let i = 0; i <= edges.length; i++) {
      const lo = i === 0 ? -Infinity : edges[i - 1], hi = i === edges.length ? Infinity : edges[i];
      const sel = out.filter((r) => r[k] !== null && r[k] > lo && r[k] <= hi);
      const s = sel.reduce((a, r) => a + r.pnl, 0), wr = sel.filter((r) => r.pnl > 0).length / Math.max(1, sel.length);
      const dN = sel.filter((r) => r.max600 < 20).length, bN = sel.filter((r) => r.max600 >= 100).length;
      console.log(`  (${i===0?'-∞':edges[i-1]},${i===edges.length?'+∞':hi}] ${String(sel.length).padStart(3)}回合 Σ${(s>=0?'+':'')+s.toFixed(2)}B ${(wr*100).toFixed(0)}% [死${dN}/大${bN}]`);
    }
  };
  bucket('vsPeak', 'holderCountVsPeak 当前/峰值', [0.7, 0.8, 0.9, 1.0]);
  bucket('peakAgeSec', '峰值年龄(秒)', [2, 4, 8, 15]);
  bucket('drawdownPct', '距峰值回撤%', [5, 10, 20, 30]);
  console.log(`\nHOLDER_LEG_OK`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
