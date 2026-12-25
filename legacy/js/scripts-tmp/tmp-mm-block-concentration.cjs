#!/usr/bin/env node
// 临时（182 跑，读 tick 缓存 + audit 产物，零 DB）：普通做市币每个成交回合「买点前」的 block 涨幅集中度。
//   口径：fire tick 之前（含）的可靠价 tick（价格>0、非离群），按 block_number 分组取块末价；相邻块涨幅=后块末价/前块末价-1；
//   只取正涨幅块；ratio1=最大 1 块涨幅/正涨幅块之和、ratio2=最大 2 块涨幅之和/正涨幅块之和（都=「涨幅被最陡的 1~2 个块独占多少」）。
//   另给 totalRise=fire价/首笔可靠价-1 作参照。
// 用法：node scripts/tmp-mm-block-concentration.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf, DUST } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-block-concentration.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>'); process.exit(2); }
const T = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
  const byToken = new Map(); let rows = 0;
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) {
        if (!line) continue;
        const t = JSON.parse(line); rows++;
        const a = String(t.token_address).toLowerCase();
        let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); }
        arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bn: num(t.block_number), li: num(t.log_index) });
      }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return { byToken, rows };
}

/** 买点前的 block 涨幅集中度 */
function blockConc(arr, cut) {
  if (!arr || !arr.length || !cut) return null;
  const cutKey = keyOf(cut);
  // fire 之前（含）的可靠价 tick
  const rel = arr.filter((t) => keyOf(t) <= cutKey && t.p > 0 && !t.out);
  if (rel.length < 2) return null;
  // 每个 block 的末价（该块最后一笔可靠价）
  const byBlock = new Map();
  for (const t of rel) { const k = t.bn; const cur = byBlock.get(k); if (!cur || keyOf(t) > keyOf(cur)) byBlock.set(k, t); }
  const blocks = [...byBlock.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  if (blocks.length < 2) return null;
  const gains = [];
  for (let i = 1; i < blocks.length; i++) { const g = blocks[i].p / blocks[i - 1].p - 1; if (g > 0) gains.push(g); }
  if (!gains.length) return null;
  gains.sort((a, b) => b - a);
  const sumPos = gains.reduce((s, x) => s + x, 0);
  const delta1 = gains[0];
  const delta2 = gains.length >= 2 ? gains[0] + gains[1] : gains[0];
  const firstP = blocks[0].p, fireP = cut.p > 0 ? cut.p : blocks[blocks.length - 1].p;
  return {
    nBlocks: blocks.length, nGainBlocks: gains.length, totalRise: fireP / firstP - 1, sumPos, delta1, delta2,
    ratio1: sumPos > 0 ? delta1 / sumPos : null, ratio2: sumPos > 0 ? delta2 / sumPos : null,
  };
}

(async () => {
  const t0 = Date.now();
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const out = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`);
    if (!fs.existsSync(f)) continue;
    const byToken = caches[w].byToken;
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) {
      if (!line) continue;
      const x = JSON.parse(line);
      if (x.type !== T || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue;
      const arr = byToken.get(x.a);
      const loc = locateFire(arr, x.tf);
      const cut = loc.fire || cutByTime(arr, Date.parse(x.at));
      const c = blockConc(arr, cut);
      if (!c) continue;
      out.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ...c });
    }
  }
  // 分组统计
  const grp = (pred) => out.filter(pred);
  const dead = grp((r) => r.max600 < 20), mid = grp((r) => r.max600 >= 20 && r.max600 < 100), big = grp((r) => r.max600 >= 100);
  const mean = (a, k) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const pct = (a, k, thr) => { const v = a.map((r) => r[k]).filter((x) => x !== null); return v.length ? (v.filter((x) => x > thr).length / v.length * 100) : null; };
  const f = (x, d = 3) => (x === null ? '  -  ' : (x * 100).toFixed(1) + '%');
  console.log(`回合 ${out.length}（死单 ${dead.length} / 小涨 ${mid.length} / 大涨 ${big.length}）\n`);
  console.log('指标                       死单          小涨          大涨');
  console.log('ratio1 最大1块/正涨幅和     ' + f(mean(dead, 'ratio1')) + '     ' + f(mean(mid, 'ratio1')) + '     ' + f(mean(big, 'ratio1')));
  console.log('ratio2 最大2块/正涨幅和     ' + f(mean(dead, 'ratio2')) + '     ' + f(mean(mid, 'ratio2')) + '     ' + f(mean(big, 'ratio2')));
  console.log('totalRise 总涨幅            ' + f(mean(dead, 'totalRise')) + '     ' + f(mean(mid, 'totalRise')) + '     ' + f(mean(big, 'totalRise')));
  console.log('delta1 最大单块涨幅         ' + f(mean(dead, 'delta1')) + '     ' + f(mean(mid, 'delta1')) + '     ' + f(mean(big, 'delta1')));
  console.log('sumPos 正涨幅块之和         ' + f(mean(dead, 'sumPos')) + '     ' + f(mean(mid, 'sumPos')) + '     ' + f(mean(big, 'sumPos')));
  console.log('正涨幅块数                   ' + (mean(dead, 'nGainBlocks')||0).toFixed(1) + '         ' + (mean(mid, 'nGainBlocks')||0).toFixed(1) + '         ' + (mean(big, 'nGainBlocks')||0).toFixed(1));
  console.log('块数(可靠价)                ' + (mean(dead, 'nBlocks')||0).toFixed(1) + '         ' + (mean(mid, 'nBlocks')||0).toFixed(1) + '         ' + (mean(big, 'nBlocks')||0).toFixed(1));
  console.log('\nratio1 > 50% 占比            ' + (pct(dead,'ratio1',0.5)||0).toFixed(0) + '%         ' + (pct(mid,'ratio1',0.5)||0).toFixed(0) + '%         ' + (pct(big,'ratio1',0.5)||0).toFixed(0) + '%');
  console.log('ratio1 > 70% 占比            ' + (pct(dead,'ratio1',0.7)||0).toFixed(0) + '%         ' + (pct(mid,'ratio1',0.7)||0).toFixed(0) + '%         ' + (pct(big,'ratio1',0.7)||0).toFixed(0) + '%');
  // 分桶
  const bucket = (k, edges) => {
    const parts = [];
    for (let i = 0; i <= edges.length; i++) {
      const lo = i === 0 ? -Infinity : edges[i - 1], hi = i === edges.length ? Infinity : edges[i];
      const sel = out.filter((r) => r[k] !== null && r[k] > lo && r[k] <= hi);
      const s = sel.reduce((a, r) => a + r.pnl, 0), wr = sel.filter((r) => r.pnl > 0).length / Math.max(1, sel.length);
      parts.push(`(${i===0?'-∞':(edges[i-1]*100).toFixed(0)},${i===edges.length?'+∞':(hi*100).toFixed(0)}]:${sel.length}回合 ${(s>=0?'+':'')+s.toFixed(2)}B ${(wr*100).toFixed(0)}%`);
    }
    return '  [' + k + '] ' + parts.join('  ');
  };
  console.log('\n' + bucket('ratio1', [0.3, 0.5, 0.7]));
  console.log(bucket('ratio2', [0.5, 0.7, 0.9]));
  console.log(`\nBLOCK_CONC_OK ${((Date.now()-t0)/1000).toFixed(1)}s`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
