#!/usr/bin/env node
// 临时：聚焦「买/卖分离」与「block 涨幅集中」两思路的候选因子 effect size 扫描（死单 vs 大涨）。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-mm-deadloss-candidates.cjs
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const DIR = process.env.MM_AUDIT_DIR || path.join(__dirname, '../logs/mm-audit-20261212-pt155');
const T = 'market_maker_regular_pit';
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map(JSON.parse);
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const rows = [];
for (const w of ['w1', 'w2', 'w3']) for (const r of load(w)) if (r.type === T && r.exec && r.oc && r.oc.entry && !r.oc.stale && n(r.pnl) !== null) rows.push({ w, ...r });
const dead = rows.filter((r) => r.oc.max600 < 20);
const big = rows.filter((r) => r.oc.max600 >= 100);
const tf = (r, k) => n((r.tf || {})[k]);

function effect(deadVals, bigVals) {
    if (deadVals.length < 3 || bigVals.length < 3) return null;
    const m = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    const vv = (a) => a.reduce((s, x) => s + (x - m(a)) ** 2, 0) / (a.length - 1);
    const pooled = Math.sqrt((vv(deadVals) * (deadVals.length - 1) + vv(bigVals) * (bigVals.length - 1)) / (deadVals.length + bigVals.length - 2));
    if (!(pooled > 0)) return null;
    return (m(deadVals) - m(bigVals)) / pooled;
}

const CAND = [
  // 思路一：买/卖分离、买入持续性/衰减
  'anchorTickIsBuy','actBuyBnb','actSellBnb','actNetBnb','actTotalBnb','actTotalBnb15s','actTotalBnb30s','actTotalBnb60s','actTotalBnb90s','actTotalBnb300s',
  'actTotalBnb60Ex15','actTotalBnb60Ex15Buy','actTotalBnb90Ex60','actTotalBnb90Ex60Buy',
  'tradesNetBuyRatioShortWin','tradesNetBuyRatioLongWin','tradesNetBuyShortWinBnb',
  'buyCount','sellCount','buyWallets','actBuyers','actSellers','actTraders','actNewTraders','actNewTradersRatio','actAvgTradeBnb','actTradersPerBnb',
  'legPreGapBuyBnb','legPostGapBuyBnb','legPrePostBuyRatioPct',
  'trendRiseRatio','trendRecentDownCount','trendRecentDownRatio','swingDirSwitchN','marketFlowBsRatio10m',
  'idleSecSinceLastTick','idleSecSinceLastSubstantialTick','maxTickGapSec',
  'chg3Pct','chg5Pct','chg10Pct','chg30Pct','anchor15sMaxBuyBnb',
  // 思路二：block 涨幅集中、极端拉盘
  'riseConcentrationPct','riseConcentrationEndPct','tradedBlkConcPct','tradedBlkChg5Pct','tradedBlkChg10Pct','tradedBlkChg20Pct',
  'maxBlockBuyBnb','maxBlockBuyCircPct','max5sRisePct','riseSpeed','blockRiseLegSec','bundleBlockDensityPct','tradedBlkCount','blockGapLe1Pct16','blockGapLe1Pct64','minMaxBlockSpan',
];
const out = [];
for (const k of CAND) {
    const dv = dead.map((r) => tf(r, k)).filter((x) => x !== null);
    const bv = big.map((r) => tf(r, k)).filter((x) => x !== null);
    if (dv.length + bv.length < Math.max(8, rows.length * 0.3)) continue;
    const d = effect(dv, bv);
    if (d === null) continue;
    const dm = dv.reduce((s, x) => s + x, 0) / dv.length, bm = bv.reduce((s, x) => s + x, 0) / bv.length;
    out.push({ k, d: Math.abs(d), sign: d >= 0 ? '+' : '−', dm, bm, n: dv.length + bv.length });
}
out.sort((a, b) => b.d - a.d);
console.log('候选因子 死单 vs 大涨 区分度（|d| 降序）');
console.log('因子'.padEnd(30) + '|d|  方向  死单均值   大涨均值  样本');
for (const o of out) {
    const f = (x) => (x === null ? '  -  ' : (Math.abs(x) >= 1000 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(3)));
    console.log(o.k.padEnd(30) + o.d.toFixed(2).padStart(4) + '  ' + o.sign.padStart(3) + '  ' + f(o.dm).padStart(9) + ' ' + f(o.bm).padStart(9) + '  ' + o.n);
}
