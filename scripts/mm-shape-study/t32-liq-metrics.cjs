#!/usr/bin/env node
// T315 买点前流动性剖面 → 候选量（本地纯计算，零 DB）。
// 输入目录（环境变量 T315_DATA，缺省 /tmp/t315b-data；带不带尾斜杠都行）：t315-pop.json（scripts/tmp-t315-blocks-pop.cjs 的 POP 行）
//   + p24rounds.json（P24 成交回合：a/sym/at/pnl/roi/tf，由 scripts/mm-shape-study/t31-early-liq-bare.cjs 同源数据生成）
//   + coll68.txt（金狗集合成员清单，MEMBERS= 行）；输出 t315-metrics.json（w1 / w2 / coll 各回合的 m 候选量）
// 用法：node scripts/mm-shape-study/t32-liq-metrics.cjs     （被其它脚本 require 时导出 { metrics, data }）
// 候选量口径：按引擎买点时刻校准截到 fire 那一笔，逐秒 / 逐块成交额（≥尘线 0.001，买+卖）——
//   均衡类（与规模、速度无关）peakSecShare / top2SecShare / firstSecShare / cv / gini / activeFrac / idleRun / last2sShare / last3sShare /
//   postPeakMedianRatio / afterFirstRatio / peakBlkShare / firstBlkShare；强度类 bnbPerSec / buyPerSec / medianActiveSec；
//   买前价格路径 prePeakVs（买点前曾比买点价高多少）/ ddBefore（买点前相对运行最高的最大回撤 %）
//   ⚠ gini / cv 与票龄（秒数）机械相关，比较时须固定票龄段或只用占比类
'use strict';
const fs = require('fs');
const D = (process.env.T315_DATA || '/tmp/t315b-data').replace(/\/?$/, '/') + '/';   // 目录统一补尾斜杠
const POP = JSON.parse(fs.readFileSync(D + 't315-pop.json', 'utf8'));
const rows = JSON.parse(fs.readFileSync(D + 'p24rounds.json', 'utf8'));
const GOLDEN = new Set(JSON.parse(fs.readFileSync(D + 'coll68.txt', 'utf8').split('\n').find((l) => l.startsWith('MEMBERS=')).slice(8)).map((m) => m.a));   // 金狗集合 68 成员
const sum = (a) => a.reduce((s, x) => s + x, 0);
const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const std = (a) => { const m = sum(a) / a.length; return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / a.length); };
// Gini（0=完全均匀，1=全在一个人手里）
const gini = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length, T = sum(s); if (T <= 0) return null; let acc = 0; for (let i = 0; i < n; i++) acc += (i + 1) * s[i]; return (2 * acc) / (n * T) - (n + 1) / n; };

function metrics(x) {
  if (!x || !x.n || !x.secBuy) return null;
  const sb = x.secBuy, ss = x.secSell, n = sb.length;
  const v = sb.map((b, i) => b + ss[i]);
  const V = sum(v), VB = sum(sb);
  if (V <= 0) return null;
  const active = v.filter((y) => y > 0);
  const peak = Math.max(...v), peakIdx = v.indexOf(peak);
  const srt = [...v].sort((a, b) => b - a);
  const postPeak = v.slice(peakIdx + 1).filter((y) => y > 0);
  const bv = x.blkBuy.map((b, i) => b + x.blkSell[i]);
  const BV = sum(bv) || 1;
  const ends = x.secEnd.filter((e) => e != null);
  return {
    nSec: n, V, VB,
    // ── 均衡（与规模、速度无关的占比类）──
    peakSecShare: peak / V,                       // 最大那一秒的成交额占比
    top2SecShare: (srt[0] + (srt[1] || 0)) / V,   // 最大两秒占比
    firstSecShare: v[0] / V,                      // 首秒（出生那一秒）占比
    cv: std(v) / (V / n),                         // 逐秒成交额变异系数（含空秒）
    gini: gini(v),
    activeFrac: active.length / n,                // 有成交的秒占比（连续性）
    idleRun: (a => a)(Math.max(...v.map((_, i) => { let k = 0; for (let j = i; j < n && v[j] === 0; j++) k++; return k; }))) , // 最长连续空秒
    last2sShare: n >= 2 ? sum(v.slice(-2)) / V : null,        // 买前最后两秒占比（临买突发放量）
    last3sShare: n >= 3 ? sum(v.slice(-3)) / V : null,
    postPeakMedianRatio: postPeak.length ? med(postPeak) / peak : null,   // 峰值秒之后活跃秒的中位规模 ÷ 峰值（脉冲后还剩多少）
    afterFirstRatio: n >= 2 ? (sum(v.slice(1)) / (n - 1)) / v[0] : null,  // 首秒之后的平均秒规模 ÷ 首秒
    peakBlkShare: Math.max(...bv) / BV,           // 最大单个块的成交额占比
    firstBlkShare: bv[0] / BV,
    // ── 充足（强度）──
    bnbPerSec: V / n, buyPerSec: VB / n,
    medianActiveSec: med(active),                 // 典型一秒有多大（「每块饱满」）
    // ── 买前价格路径（相对买点价）──
    prePeakVs: ends.length ? Math.max(...ends) : null,   // 买点前曾比买点价高多少
    ddBefore: x.ddBefore,
    age: x.fireAgeSec,
  };
}

const data = { w1: [], w2: [], coll: [] };
const popBy = new Map(POP.map((p) => [p.win + '|' + p.a, p]));
for (const w of ['w1', 'w2', 'coll']) {
  for (const r of rows[w]) {
    const p = popBy.get(w + '|' + r.a);
    const m = metrics(p);
    if (!m) continue;
    data[w].push({ a: r.a, sym: r.sym, pnl: r.pnl, roi: r.roi, calib: p.calib, m, tf: r.tf, golden: GOLDEN.has(r.a) });
  }
}
fs.writeFileSync(D + 't315-metrics.json', JSON.stringify(data));
module.exports = { metrics, data };
if (require.main === module) {
  for (const w of ['w1', 'w2', 'coll']) console.log(w, '可用', data[w].length, '｜校准 miss', data[w].filter((x) => x.calib !== 'ok').length);
}
