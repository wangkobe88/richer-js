#!/usr/bin/env node
// 临时（182 跑）：做市币「买点前」block 涨幅集中度——绝对口径（考虑中间阴跌块）分桶对比死单 vs 大涨。
//   绝对口径：相邻 block 价差 = 后块末价 - 前块末价（可负）；最大 1/2 个正价差块之和 ÷ 总价差（fire价-首块价）。
//   辅助口径：下跌块吃掉多少（Σ负价差 / Σ正价差 的绝对值）、正价差块占比。
// 用法：node scripts/tmp-mm-block-conc2.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-block-conc2.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>'); process.exit(2); }
const T = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
  const byToken = new Map(); let rows = 0;
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) { if (!line) continue; const t = JSON.parse(line); rows++; const a = String(t.token_address).toLowerCase(); let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); } arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bn: num(t.block_number), li: num(t.log_index) }); }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return { byToken, rows };
}

function blockConc(arr, cut) {
  if (!arr || !arr.length || !cut) return null;
  const cutKey = keyOf(cut);
  const rel = arr.filter((t) => keyOf(t) <= cutKey && t.p > 0 && !t.out);
  if (rel.length < 2) return null;
  const byBlock = new Map();
  for (const t of rel) { const k = t.bn; const cur = byBlock.get(k); if (!cur || keyOf(t) > keyOf(cur)) byBlock.set(k, t); }
  const blocks = [...byBlock.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  if (blocks.length < 2) return null;
  const diffs = []; let sumPos = 0, sumNeg = 0;
  for (let i = 1; i < blocks.length; i++) { const d = blocks[i].p - blocks[i - 1].p; diffs.push(d); if (d > 0) sumPos += d; else sumNeg += -d; }
  const totalAbs = cut.p > 0 ? cut.p - blocks[0].p : blocks[blocks.length - 1].p - blocks[0].p;
  if (!(totalAbs > 0) || !(sumPos > 0)) return null;
  const pos = diffs.filter((d) => d > 0).sort((a, b) => b - a);
  const abs1 = pos[0] || 0, abs2 = pos.length >= 2 ? pos[0] + pos[1] : abs1;
  return {
    nBlocks: blocks.length, totalRise: cut.p / blocks[0].p - 1, sumPos, sumNeg,
    absRatio1: abs1 / totalAbs, absRatio2: abs2 / totalAbs,      // 最大 1/2 正价差块 ÷ 总价差（可 >1）
    negRatio: sumPos > 0 ? sumNeg / sumPos : null,               // 下跌块吃掉正涨幅的比例（越大=阴跌越多）
    posBlockShare: pos.length / diffs.length,                    // 正价差块占全部块的比
  };
}

(async () => {
  const t0 = Date.now();
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const out = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const byToken = caches[w].byToken;
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== T || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const c = blockConc(arr, cut); if (c) out.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ...c }); }
  }
  const dead = out.filter((r) => r.max600 < 20), mid = out.filter((r) => r.max600 >= 20 && r.max600 < 100), big = out.filter((r) => r.max600 >= 100);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const pct = (a, k, thr) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? (v.filter((x) => x > thr).length / v.length * 100) : null; };
  const f = (x) => (x === null ? '  -  ' : (x * 100).toFixed(1) + '%');
  console.log(`回合 ${out.length}（死单 ${dead.length} / 小涨 ${mid.length} / 大涨 ${big.length}）\n`);
  console.log('指标(绝对口径)                死单        小涨        大涨');
  console.log('absRatio1 最大1块/总价差      ' + f(mean(dead, 'absRatio1')) + '   ' + f(mean(mid, 'absRatio1')) + '   ' + f(mean(big, 'absRatio1')));
  console.log('absRatio2 最大2块/总价差      ' + f(mean(dead, 'absRatio2')) + '   ' + f(mean(mid, 'absRatio2')) + '   ' + f(mean(big, 'absRatio2')));
  console.log('negRatio 阴跌/正涨            ' + f(mean(dead, 'negRatio')) + '   ' + f(mean(mid, 'negRatio')) + '   ' + f(mean(big, 'negRatio')));
  console.log('posBlockShare 正价差块占比     ' + f(mean(dead, 'posBlockShare')) + '   ' + f(mean(mid, 'posBlockShare')) + '   ' + f(mean(big, 'posBlockShare')));
  console.log('totalRise 总涨幅              ' + f(mean(dead, 'totalRise')) + '   ' + f(mean(mid, 'totalRise')) + '   ' + f(mean(big, 'totalRise')));
  console.log('\nabsRatio2 > 90% 占比           ' + (pct(dead,'absRatio2',0.9)||0).toFixed(0) + '%       ' + (pct(mid,'absRatio2',0.9)||0).toFixed(0) + '%       ' + (pct(big,'absRatio2',0.9)||0).toFixed(0) + '%');
  console.log('absRatio2 > 100% 占比          ' + (pct(dead,'absRatio2',1.0)||0).toFixed(0) + '%       ' + (pct(mid,'absRatio2',1.0)||0).toFixed(0) + '%       ' + (pct(big,'absRatio2',1.0)||0).toFixed(0) + '%');
  console.log('negRatio > 50% 占比(阴跌多)    ' + (pct(dead,'negRatio',0.5)||0).toFixed(0) + '%       ' + (pct(mid,'negRatio',0.5)||0).toFixed(0) + '%       ' + (pct(big,'negRatio',0.5)||0).toFixed(0) + '%');
  const bucket = (k, edges) => {
    const parts = [];
    for (let i = 0; i <= edges.length; i++) { const lo = i === 0 ? -Infinity : edges[i - 1], hi = i === edges.length ? Infinity : edges[i]; const sel = out.filter((r) => r[k] !== null && r[k] > lo && r[k] <= hi); const s = sel.reduce((a, r) => a + r.pnl, 0), wr = sel.filter((r) => r.pnl > 0).length / Math.max(1, sel.length); parts.push(`(${i===0?'-∞':(edges[i-1]*100).toFixed(0)},${i===edges.length?'+∞':(hi*100).toFixed(0)}]:${sel.length}回合 ${(s>=0?'+':'')+s.toFixed(2)}B ${(wr*100).toFixed(0)}%`); }
    return '  [' + k + '] ' + parts.join('  ');
  };
  console.log('\n' + bucket('absRatio2', [0.6, 0.9, 1.1]));
  console.log(bucket('negRatio', [0.2, 0.4, 0.6]));
  console.log(`\nBLOCK_CONC2_OK ${((Date.now()-t0)/1000).toFixed(1)}s`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
