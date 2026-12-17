#!/usr/bin/env node
// 临时：普通做市币「死单」两思路判别力分析（本地，读 audit 产物 fire 因子表，零 DB）。
//   思路一「买/卖分离 / 从某刻起只有卖没有买」→ anchorTickIsBuy / actBuyBnb / actSellBnb / actNetBnb / tradesNetBuyRatioShortWin·LongWin
//   思路二「涨幅集中于 1~2 block 极端拉盘」→ riseConcentrationPct / tradedBlkChg10Pct / maxBlockBuyBnb / blockGapLe1Pct16
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-mm-deadloss-two-ideas.cjs [dump15]
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const DIR = process.env.MM_AUDIT_DIR || path.join(__dirname, '../logs/mm-audit-20261212-pt155');
const T = 'market_maker_regular_pit';
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map(JSON.parse);
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const rows = [];
for (const w of ['w1', 'w2', 'w3']) for (const r of load(w)) if (r.type === T && r.exec && r.oc && r.oc.entry && !r.oc.stale && n(r.pnl) !== null) rows.push({ w, ...r });

const dead = rows.filter((r) => r.oc.max600 < 20);
const mid = rows.filter((r) => r.oc.max600 >= 20 && r.oc.max600 < 100);
const big = rows.filter((r) => r.oc.max600 >= 100);
const sum = (a) => a.reduce((s, r) => s + r.pnl, 0);
const wr = (a) => a.filter((r) => r.pnl > 0).length / Math.max(1, a.length);
console.log(`普通做市币成交 ${rows.length} 回合：死单(<20%) ${dead.length} Σ${sum(dead).toFixed(3)}B 胜率${(wr(dead)*100).toFixed(0)}% | 小涨(20~100%) ${mid.length} Σ${sum(mid).toFixed(3)}B | 大涨(>=100%) ${big.length} Σ${sum(big).toFixed(3)}B 胜率${(wr(big)*100).toFixed(0)}%\n`);

const tf = (r, k) => n((r.tf || {})[k]);
const cnt = (a, pred) => a.filter(pred).length;
const pct = (a, pred) => (cnt(a, pred) / Math.max(1, a.length) * 100).toFixed(0) + '%';
const mean = (a, k) => { const v = a.map((r) => tf(r, k)).filter((x) => x !== null); return v.length ? (v.reduce((s, x) => s + x, 0) / v.length) : null; };
const fmt = (x, d = 2) => (x === null ? '  -  ' : (Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(d)));

function bucketize(name, a, k, edges) {
  // edges = [e0,e1,...] 区间 (edges[i], edges[i+1]]；给出每桶 回合数/Σpnl/胜率
  const out = [];
  for (let i = 0; i <= edges.length; i++) {
    const lo = i === 0 ? -Infinity : edges[i - 1];
    const hi = i === edges.length ? Infinity : edges[i];
    const sel = a.filter((r) => { const v = tf(r, k); return v !== null && v > lo && v <= hi; });
    out.push({ lo, hi, sel });
  }
  const line = out.map((b) => {
    const s = sum(b.sel), w = wr(b.sel);
    const loS = b.lo === -Infinity ? '(-∞' : `(${fmt(b.lo, 0)}`;
    const hiS = b.hi === Infinity ? '+∞)' : `${fmt(b.hi, 0)}]`;
    return `${loS},${hiS}: ${String(b.sel.length).padStart(2)}回合 ${(s >= 0 ? '+' : '') + s.toFixed(2)}B ${(w*100).toFixed(0)}%`;
  });
  return `  [${name}] ${line.join('  |  ')}`;
}

console.log('=== 思路一：fire tick 方向 / 买点前买·卖分离（死单 vs 大涨，事前因子） ===');
for (const [label, g] of [['死单', dead], ['大涨', big], ['全体', rows]]) {
  const sellFire = cnt(g, (r) => tf(r, 'anchorTickIsBuy') === 0);
  const onlySell10s = cnt(g, (r) => { const b = tf(r, 'actBuyBnb'), s = tf(r, 'actSellBnb'); return b !== null && b === 0 && s !== null && s > 0; });
  const netNeg = cnt(g, (r) => { const v = tf(r, 'actNetBnb'); return v !== null && v < 0; });
  console.log(`  ${label}: fire tick 是卖(anchorTickIsBuy=0) ${sellFire}/${g.length} (${pct(g, (r)=>tf(r,'anchorTickIsBuy')===0)}) | 买点前10s只有卖无买 ${onlySell10s}/${g.length} | actNetBnb<0 ${netNeg}/${g.length} (${pct(g, (r)=>{const v=tf(r,'actNetBnb');return v!==null&&v<0;})})`);
}
console.log('  actNetBnb 均值：死单 ' + fmt(mean(dead, 'actNetBnb')) + ' | 大涨 ' + fmt(mean(big, 'actNetBnb')));
console.log('  actBuyBnb 均值：死单 ' + fmt(mean(dead, 'actBuyBnb')) + ' | 大涨 ' + fmt(mean(big, 'actBuyBnb')));
console.log('  actSellBnb 均值：死单 ' + fmt(mean(dead, 'actSellBnb')) + ' | 大涨 ' + fmt(mean(big, 'actSellBnb')));
console.log('  tradesNetBuyRatioShortWin 均值：死单 ' + fmt(mean(dead, 'tradesNetBuyRatioShortWin')) + ' | 大涨 ' + fmt(mean(big, 'tradesNetBuyRatioShortWin')));
console.log('  tradesNetBuyRatioLongWin 均值：死单 ' + fmt(mean(dead, 'tradesNetBuyRatioLongWin')) + ' | 大涨 ' + fmt(mean(big, 'tradesNetBuyRatioLongWin')));

console.log('\n=== 思路二：涨幅集中于 block 的极端拉盘 ===');
console.log('  riseConcentrationPct 均值：死单 ' + fmt(mean(dead, 'riseConcentrationPct')) + ' | 大涨 ' + fmt(mean(big, 'riseConcentrationPct')));
console.log('  tradedBlkChg10Pct 均值：死单 ' + fmt(mean(dead, 'tradedBlkChg10Pct')) + ' | 大涨 ' + fmt(mean(big, 'tradedBlkChg10Pct')));
console.log('  maxBlockBuyBnb 均值：死单 ' + fmt(mean(dead, 'maxBlockBuyBnb')) + ' | 大涨 ' + fmt(mean(big, 'maxBlockBuyBnb')));
console.log('  blockGapLe1Pct16 均值：死单 ' + fmt(mean(dead, 'blockGapLe1Pct16')) + ' | 大涨 ' + fmt(mean(big, 'blockGapLe1Pct16')));

// 分桶看方向
console.log('\n' + bucketize('anchorTickIsBuy 死单 vs 大涨 合桶', rows.filter((r)=>r.oc.max600<20||r.oc.max600>=100), 'anchorTickIsBuy', [-0.5, 0.5]));
console.log(bucketize('actNetBnb（全体回合）', rows, 'actNetBnb', [-0.3, 0, 0.3]));
console.log(bucketize('tradesNetBuyRatioShortWin（全体回合）', rows, 'tradesNetBuyRatioShortWin', [0, 40]));
console.log(bucketize('riseConcentrationPct（全体回合）', rows, 'riseConcentrationPct', [50, 90, 98]));
console.log(bucketize('tradedBlkChg10Pct（全体回合）', rows, 'tradedBlkChg10Pct', [20, 50, 100]));
console.log(bucketize('maxBlockBuyBnb（全体回合）', rows, 'maxBlockBuyBnb', [0.5, 1, 2]));

if (process.argv[2] === 'dump15') {
  console.log('\n=== 15 张死单（pnl 升序）的这两思路因子 ===');
  const d15 = [...dead].sort((a, b) => a.pnl - b.pnl).slice(0, 15);
  console.log('票名'.padEnd(10) + '窗'.padEnd(3) + 'pnl'.padStart(8) + 'max600'.padStart(8) + '  fireTick'.padStart(8)
    + ' actBuy'.padStart(8) + ' actSell'.padStart(8) + ' netShort'.padStart(9) + ' riseConc'.padStart(8) + ' blkChg10'.padStart(8) + ' maxBlkBuy'.padStart(9));
  for (const r of d15) {
    console.log((r.sym || '?').slice(0, 10).padEnd(10) + r.w.padEnd(3) + r.pnl.toFixed(3).padStart(8) + r.oc.max600.toFixed(0).padStart(8)
      + ('  ' + (tf(r, 'anchorTickIsBuy') === 1 ? '买' : tf(r, 'anchorTickIsBuy') === 0 ? '卖' : '-')).padStart(8)
      + fmt(tf(r, 'actBuyBnb')).padStart(8) + fmt(tf(r, 'actSellBnb')).padStart(8) + fmt(tf(r, 'tradesNetBuyRatioShortWin')).padStart(9)
      + fmt(tf(r, 'riseConcentrationPct'), 0).padStart(8) + fmt(tf(r, 'tradedBlkChg10Pct')).padStart(8) + fmt(tf(r, 'maxBlockBuyBnb')).padStart(9));
  }
}
