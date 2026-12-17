#!/usr/bin/env node
// 临时（182 跑）：做市币「块级涨幅集中度」极端情况拦截价值分析。
//   指标（绝对口径）：absRatio2=最大 2 正价差块÷总价差（>1=涨幅被 2 块独占+中间阴跌）；negRatio=Σ负价差÷Σ正价差（阴跌占比）。
//   输出：①两指标相关性 ②极端桶明细 ③重叠 ④边界扫描（拦掉该桶后的净额/胜率变化）⑤两个条件 AND/OR 组合。
// 用法：node scripts/tmp-mm-block-extreme.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, C1, C2, C3] = process.argv.slice(2);
if (!ADIR || !C1 || !C2 || !C3) { console.error('用法：node scripts/tmp-mm-block-extreme.cjs <audit目录> <w1缓存> <w2缓存> <w3缓存>'); process.exit(2); }
const T = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
  const byToken = new Map();
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name); if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) { if (!line) continue; const t = JSON.parse(line); const a = String(t.token_address).toLowerCase(); let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); } arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bn: num(t.block_number), li: num(t.log_index) }); }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return byToken;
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
  return { absRatio1: abs1 / totalAbs, absRatio2: abs2 / totalAbs, negRatio: sumPos > 0 ? sumNeg / sumPos : null, nBlocks: blocks.length, totalRise: cut.p / blocks[0].p - 1 };
}
(async () => {
  const caches = { w1: await loadTicks(C1), w2: await loadTicks(C2), w3: await loadTicks(C3) };
  const out = [];
  for (const w of ['w1', 'w2', 'w3']) {
    const f = path.join(ADIR, `audit-${w}.jsonl.gz`); if (!fs.existsSync(f)) continue;
    const byToken = caches[w];
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
    for await (const line of rl) { if (!line) continue; const x = JSON.parse(line); if (x.type !== T || !x.exec || !x.oc || !x.oc.entry || x.oc.stale || num(x.pnl) === null) continue; const arr = byToken.get(x.a); const loc = locateFire(arr, x.tf); const cut = loc.fire || cutByTime(arr, Date.parse(x.at)); const c = blockConc(arr, cut); if (c) out.push({ w, sym: x.sym, pnl: x.pnl, max600: x.oc.max600, ...c }); }
  }
  const sum = (a) => a.reduce((s, r) => s + r.pnl, 0);
  const wr = (a) => a.filter((r) => r.pnl > 0).length / Math.max(1, a.length);
  const total = sum(out);
  console.log(`做市币成交 ${out.length} 回合 Σ${total.toFixed(3)}B 胜率 ${(wr(out)*100).toFixed(0)}%\n`);

  // 相关性
  const both = out.filter((r) => r.absRatio2 !== null && r.negRatio !== null);
  const meanA = both.reduce((s, r) => s + r.absRatio2, 0) / both.length, meanN = both.reduce((s, r) => s + r.negRatio, 0) / both.length;
  const cov = both.reduce((s, r) => s + (r.absRatio2 - meanA) * (r.negRatio - meanN), 0) / both.length;
  const va = both.reduce((s, r) => s + (r.absRatio2 - meanA) ** 2, 0) / both.length, vn = both.reduce((s, r) => s + (r.negRatio - meanN) ** 2, 0) / both.length;
  const corr = Math.sqrt(va * vn) > 0 ? cov / Math.sqrt(va * vn) : null;
  console.log(`absRatio2 × negRatio 相关系数 = ${corr?.toFixed(3)}（两者独立性）\n`);

  // 明细：极端桶
  const showBucket = (name, sel) => {
    console.log(`===== ${name}（${sel.length} 回合 Σ${sum(sel).toFixed(3)}B 胜率 ${(wr(sel)*100).toFixed(0)}%）=====`);
    for (const r of sel.sort((a, b) => a.pnl - b.pnl)) console.log(`  ${(r.sym||'?').slice(0,12).padEnd(12)} ${r.w} pnl ${r.pnl.toFixed(4).padStart(8)} max600 ${String(r.max600).padStart(5)} absRatio2 ${(r.absRatio2*100).toFixed(0)}% negRatio ${(r.negRatio*100).toFixed(0)}%`);
  };
  showBucket('absRatio2 > 90%', out.filter((r) => r.absRatio2 > 0.9));
  showBucket('negRatio > 40%', out.filter((r) => r.negRatio > 0.4));

  // 重叠
  const A = out.filter((r) => r.absRatio2 > 0.9), N = out.filter((r) => r.negRatio > 0.4);
  const inter = out.filter((r) => r.absRatio2 > 0.9 && r.negRatio > 0.4);
  console.log(`\n重叠：absRatio2>90% ∩ negRatio>40% = ${inter.length} 回合 Σ${sum(inter).toFixed(3)}B`);
  console.log(`  A 独有 ${A.length - inter.length} / N 独有 ${N.length - inter.length} / 交集 ${inter.length}\n`);

  // 边界扫描 + 拦截效果（静态：拦掉该桶=这些回合的 pnl 不再发生）
  console.log('===== 边界扫描：拦掉该桶后的静态净额 / 剩回合胜率 =====');
  console.log('条件                    拦掉回合   Σpnl(拦掉)   剩回合   Σpnl(剩)   剩胜率');
  const scan = (label, pred) => {
    const sel = out.filter(pred), rest = out.filter((r) => !pred(r));
    console.log(`${label.padEnd(22)} ${String(sel.length).padStart(4)}  ${sum(sel).toFixed(3).padStart(9)}  ${String(rest.length).padStart(4)}  ${sum(rest).toFixed(3).padStart(9)}  ${(wr(rest)*100).toFixed(0).padStart(5)}%`);
  };
  scan('absRatio2>70%', (r) => r.absRatio2 > 0.7);
  scan('absRatio2>80%', (r) => r.absRatio2 > 0.8);
  scan('absRatio2>90%', (r) => r.absRatio2 > 0.9);
  scan('absRatio2>100%', (r) => r.absRatio2 > 1.0);
  scan('absRatio2>110%', (r) => r.absRatio2 > 1.1);
  scan('negRatio>30%', (r) => r.negRatio > 0.3);
  scan('negRatio>40%', (r) => r.negRatio > 0.4);
  scan('negRatio>50%', (r) => r.negRatio > 0.5);
  scan('negRatio>60%', (r) => r.negRatio > 0.6);
  scan('A>90% OR N>40%', (r) => r.absRatio2 > 0.9 || r.negRatio > 0.4);
  scan('A>90% AND N>40%', (r) => r.absRatio2 > 0.9 && r.negRatio > 0.4);
  scan('A>100% OR N>50%', (r) => r.absRatio2 > 1.0 || r.negRatio > 0.5);
  console.log(`\nEXTREME_OK`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
