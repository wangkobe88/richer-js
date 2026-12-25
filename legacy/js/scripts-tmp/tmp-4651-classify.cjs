// TPA 优化案源：0x4651…7777 分类器复跑——三种 tick 排序口径 + 参数化闪崩阈值扫描（本地纯计算，零 DB）
// 用法：node scripts/tmp-4651-classify.cjs /tmp/tpa-4651/tmp-4651-ticks.json
'use strict';
const fs = require('fs');
const C = require('./shared/token-classifier.js');
const K = require('./shared/classifier-constants.js');

const file = process.argv[2];
const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
const TS = 1e9; // mintTotalSupply 1e27 / 1e18
// 拉数时未选 token_address 列（单票查询）——补上，mapDbTickRow 要求非空
const TOK = '0x4651d249efbfe7508456a3e4c13ec69926f77777';
for (const r of raw) r.token_address = TOK;

const toSlim = rows => rows.map(r => C.mapDbTickRow(r)).filter(Boolean);
const byTs = (a, b) => new Date(a.block_time) - new Date(b.block_time);
// A=库返回序（仅 order block_time）B=离线 build 口径（ts, blockNumber，无 log_index）C=链上真序（ts, blockNumber, logIndex）
const A = toSlim([...raw].sort(byTs));
const B = toSlim([...raw].sort((a, b) => byTs(a, b) || a.block_number - b.block_number));
const Cc = toSlim([...raw].sort((a, b) => byTs(a, b) || a.block_number - b.block_number || a.log_index - b.log_index));

for (const [name, ticks] of [['A 库返回序', A], ['B 离线 build 序(ts,blk)', B], ['C 链上真序(ts,blk,logIdx)', Cc]]) {
  const r = C.classifyToken(ticks, { totalSupply: TS }, { diagnostic: true });
  console.log(`\n[${name}] category=${r.category} reason=${r.reason}`);
  console.log(`   maxMC=$${r.maxMarketCap.toFixed(0)} flash=${JSON.stringify(r.flashCrashPeriod)} violentBlocks=${JSON.stringify(r.violentCrashBlocks)}`);
  console.log(`   classInfo: dd=${r.classInfo.drawdownFromHighestPct.toFixed(2)}% peakT=${r.classInfo.peakTimeSeconds}s maxChg=${r.maxChangePercent.toFixed(2)}% finalChg=${r.finalChangePercent.toFixed(2)}% ticks=${r.classInfo.tickCount}`);
}

// 参数化闪崩（与分类器 findFlashCrashPeriod 同算法，仅把常量换成参数；本进程内使用，不改分类器）
function flashParam(ticks, { W, drop, rebound, peakTimeMs }) {
  const pts = ticks.filter(tk => tk.priceReliable && (Number(tk.bnbAmount) || 0) >= K.MIN_PRICE_UPDATE_BNB && Number(tk.priceBnb) > 0)
    .map(tk => ({ t: tk.ts, p: Number(tk.priceBnb) }));
  const n = pts.length;
  if (n < 2) return null;
  const suf = new Array(n + 1).fill(0);
  for (let k = n - 1; k >= 0; k--) suf[k] = Math.max(pts[k].p, suf[k + 1]);
  let start = 0;
  if (peakTimeMs != null) while (start < n && pts[start].t < peakTimeMs) start++;
  let left = 0;
  const dq = [];
  for (let j = 0; j < n; j++) {
    const tj = pts[j].t, pj = pts[j].p;
    while (left < j && pts[left].t < tj - W) left++;
    while (dq.length && dq[0] < left) dq.shift();
    while (dq.length && pts[dq[dq.length - 1]].p <= pj) dq.pop();
    dq.push(j);
    if (j < start) continue;
    const wm = pts[dq[0]].p;
    const inh = left > 0 ? pts[left - 1].p : 0;
    const hi = Math.max(inh, wm);
    if ((pj - hi) / hi * 100 <= drop && suf[j + 1] <= rebound * pj) {
      const hiIdx = inh > wm && left > 0 ? left - 1 : dq[0];
      return { peakT: pts[hiIdx].t, peakP: pts[hiIdx].p, floorT: tj, floorP: pj, dropPct: (pj - hi) / hi * 100 };
    }
  }
  return null;
}

const t0 = A[0].ts;
const fmt = r => (r ? `✓(${r.dropPct.toFixed(1)}% 历时${((r.floorT - r.peakT) / 1000).toFixed(0)}s)` : '✗');
console.log('\n── 参数化闪崩扫描（链上真序；仅全局最高价之后；谷底后反弹<1.3）──');
for (const W of [8000, 15000, 30000, 60000]) {
  const m = C.computeTickMetrics(Cc, TS);
  const peakTimeMs = Cc[m.peakIdx].ts;
  const line = [-50, -45, -40, -35, -30, -25].map(drop => `${drop}%:${fmt(flashParam(Cc, { W, drop, rebound: 1.3, peakTimeMs }))}`);
  console.log(`W=${String(W / 1000).padStart(3)}s  ` + line.join('  '));
}
console.log('\n── 同上，去掉「最高价之后」限制（任意时点）──');
for (const W of [8000, 30000]) {
  const line = [-50, -40, -35, -30].map(drop => `${drop}%:${fmt(flashParam(Cc, { W, drop, rebound: 1.3, peakTimeMs: null }))}`);
  console.log(`W=${W / 1000}s  ` + line.join('  '));
}

// 砸盘窗逐 block 首末价（两种排序）
console.log('\n── 砸盘窗逐 block 首末价：库返回序 vs 链上真序 ──');
const win = r => { const t = new Date(r.block_time).getTime() - t0; return t >= 89000 && t <= 94000; };
for (const [name, rows] of [['库返回序', [...raw].sort(byTs)], ['链上真序', [...raw].sort((a, b) => byTs(a, b) || a.block_number - b.block_number || a.log_index - b.log_index)]]) {
  const mp = new Map();
  for (const r of rows.filter(win)) {
    let v = mp.get(r.block_number);
    if (!v) { v = { first: +r.price_bnb, last: +r.price_bnb, n: 0 }; mp.set(r.block_number, v); }
    v.last = +r.price_bnb; v.n++;
  }
  console.log(`[${name}]`, [...mp.entries()].map(([bn, v]) => `blk ${String(bn).slice(-4)}: ${v.first.toExponential(3)}→${v.last.toExponential(3)} (${((v.last - v.first) / v.first * 100).toFixed(1)}%, ${v.n}笔)`).join(' | '));
}
