#!/usr/bin/env node
// 临时：做市币「参与结构」因子（小群体对敲 / 无散户）在死单 vs 大涨上的判别力扫描。
//   聚焦用户观察：YES「小群体捯饬、无散户加入」。相关因子=独立 trader 数 / 参与密度 / 买卖对称 / GMGN 路由占比 / 对敲 / 新钱包。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-mm-participation-scan.cjs [yes]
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
const mean = (a, k) => { const v = a.map((r) => tf(r, k)).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };

function effect(deadVals, bigVals) {
    if (deadVals.length < 3 || bigVals.length < 3) return null;
    const m = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    const vv = (a) => a.reduce((s, x) => s + (x - m(a)) ** 2, 0) / (a.length - 1);
    const pooled = Math.sqrt((vv(deadVals) * (deadVals.length - 1) + vv(bigVals) * (bigVals.length - 1)) / (deadVals.length + bigVals.length - 2));
    if (!(pooled > 0)) return null;
    return (m(deadVals) - m(bigVals)) / pooled;
}

const CAND = [
  'uniqueTraderCount','actTradersPerBnb','actTraders','actBuyers','actSellers','actNewTraders','actNewTradersRatio','buyWallets','actAvgTradeBnb',
  'washWalletCount','buyCountRatioPct','bundleClusterSameTrader','bundleClusterSize','bundle2WalletBnbSharePct','bundleClusterSharePct','bundleClusterHoldCircPct','bundleClusterAmountRatio',
  'evenClusterWallets','evenClusterGroups','evenClusterHoldCircPct',
  'gmgnRouterBuySharePct','gmgnUserPct','gmgnProfiledBuyerPct','tradesRouterPct',
  'holders','holdersExDust','holdersExSybil','freshWalletHoldPct','top1HolderCircPct','top2HolderCircPct','sniperHolderShare','bigBuyersCount','bigBuyersHeldDust',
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
const f = (x) => (x === null ? '  -  ' : (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(3)));
console.log('参与结构因子 死单 vs 大涨 区分度（|d| 降序）');
console.log('因子'.padEnd(28) + '|d|  方向  死单均值  大涨均值  样本');
for (const o of out) console.log(o.k.padEnd(28) + o.d.toFixed(2).padStart(4) + '  ' + o.sign.padStart(3) + '  ' + f(o.dm).padStart(9) + ' ' + f(o.bm).padStart(9) + '  ' + o.n);

// YES 单独对比
const YES = rows.find((r) => r.a === '0xe6bcb2774d5a4dd5ad3cb7838014e3963ded7777');
if (YES) {
    console.log('\n=== YES 的参与结构因子 vs 死单均值 / 大涨均值 ===');
    console.log('因子'.padEnd(28) + 'YES'.padStart(9) + ' 死单均值'.padStart(10) + ' 大涨均值'.padStart(10));
    for (const k of CAND) {
        const y = tf(YES, k);
        if (y === null) continue;
        console.log(k.padEnd(28) + f(y).padStart(9) + ' ' + f(mean(dead, k)).padStart(10) + ' ' + f(mean(big, k)).padStart(10));
    }
}
