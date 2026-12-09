#!/usr/bin/env node
// T315 续五 子类型探索与留出窗验证（本地纯计算，零 DB）——「强流动性均匀释放」候选定义的三窗评估。
// 数据（均由 182 只读工具产出后 scp 回本地）：
//   $T315_DATA（缺省 /tmp/t315c-data）：rounds-c3.json（P24 回合，盈亏口径 = v108 捆绑腿 + famous 冻结关）
//     · /tmp/t315b-data/t315-pop.json（scripts/tmp-t315-blocks-pop.cjs）· t315-path-out.txt（scripts/tmp-t315-path.cjs）
//   $T315F_DATA（缺省 /tmp/t315f-data）：rounds-w3.json · t315f-pop-out.txt · t315f-path-out.txt（留出窗 w3 = 2026-12-08T03:19:14Z ~ 16:00:00Z）
// 目标：① 买后 5 分钟内最高涨幅（与卖腿无关）② 实际盈亏。
// 用法：node scripts/mm-shape-study/t33-liq-subtype-eval.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const { metrics } = require('./t32-liq-metrics.cjs');
const D = (process.env.T315_DATA || '/tmp/t315c-data').replace(/\/?$/, '/') + '/';
const F = (process.env.T315F_DATA || '/tmp/t315f-data').replace(/\/?$/, '/') + '/';
const B = (process.env.T315_BASE_DATA || '/tmp/t315b-data').replace(/\/?$/, '/') + '/';
const json = (file, tag) => { const txt = fs.readFileSync(file, 'utf8'); const l = txt.split('\n').find((x) => x.startsWith(tag)); return JSON.parse(l ? l.slice(tag.length) : txt); };   // 工具产物 = 「TAG=<json>」行；裸 JSON 数组也认
const POP12 = new Map(json(B + 't315-pop.json', 'POP=').map((p) => [p.win + '|' + p.a, p]));
const POP12a = new Map(json(B + 't315-pop.json', 'POP=').map((p) => [p.a, p]));
const PATH12 = new Map(json(D + 't315-path-out.txt', 'PATH=').map((p) => [p.a, p]));
const r12 = JSON.parse(fs.readFileSync(D + 'rounds-c3.json', 'utf8'));
const tf = (x, k) => (x.tf[k] != null ? Number(x.tf[k]) : null);
const W = {};
for (const w of ['w1', 'w2']) W[w] = r12[w].map((r) => { const p = POP12.get(w + '|' + r.a) || POP12a.get(r.a); const m = p ? metrics(p) : null; return m ? { a: r.a, sym: r.sym, pnl: r.pnl, roi: r.roi, m, tf: r.tf, golden: !!r.golden, p: PATH12.get(r.a) || {} } : null; }).filter(Boolean);
// 留出窗（文件不存在则跳过）
if (fs.existsSync(F + 'rounds-w3.json')) {
  const POP3 = new Map(json(F + 't315f-pop-out.txt', 'POP=').map((p) => [p.a, p]));
  const PATH3 = new Map(json(F + 't315f-path-out.txt', 'PATH=').map((p) => [p.a, p]));
  W.w3 = JSON.parse(fs.readFileSync(F + 'rounds-w3.json', 'utf8')).w3.map((r) => { const p = POP3.get(r.a); const m = p ? metrics(p) : null; return m ? { a: r.a, sym: r.sym, pnl: r.pnl, roi: r.roi, m, tf: r.tf, golden: false, p: PATH3.get(r.a) || {} } : null; }).filter(Boolean);
}
const mc = (x) => tf(x, 'marketCap');
const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const net = (r) => r.reduce((s, x) => s + x.pnl, 0);
const cell = (r) => { const h = r.filter((x) => x.p.max300 != null); return r.length ? `${String(r.length).padStart(3)}票 到+50%:${h.length ? (h.filter((x) => x.p.max300 >= 50).length / h.length * 100).toFixed(0).padStart(3) : '  0'}% 到+100%:${h.length ? (h.filter((x) => x.p.max300 >= 100).length / h.length * 100).toFixed(0).padStart(2) : ' 0'}% 最高中位${h.length ? String(Math.round(med(h.map((x) => x.p.max300)))).padStart(4) : '   -'}%｜胜${(r.filter((x) => x.pnl > 1e-9).length / r.length * 100).toFixed(0).padStart(3)}% 大赢${String(r.filter((x) => x.roi >= 100).length).padStart(2)} 净${(net(r) >= 0 ? '+' : '') + net(r).toFixed(2).padStart(6)}B（成本收益率 ${(net(r) / Math.max(1e-9, r.length * 0.2) * 100).toFixed(1).padStart(5)}%）` : '   0票'; };
const line = (lab, p) => { console.log(`  ${lab.padEnd(30)}`); for (const w of Object.keys(W)) console.log(`      ${w.padEnd(3)}${w === 'w3' ? '（留出窗）' : '（样本内）'} ${cell(W[w].filter(p))}`); };
// 三条亏损标记（A 密度 / B 买前 30s 成交额 / C 快速拉升 ∧ 买前回撤 ≥12%——C 的回撤与速度是 ticks 现算，落注册表须做成 FA 键）
const A = (x) => { const d = tf(x, 'bundleBlockDensityPct'); return d != null && d >= 60; };
const Bm = (x) => { const a = tf(x, 'actTotalBnb30s'); return a != null && a >= 4.56; };
const C = (x) => x.m.age > 0 && tf(x, 'currentVsLaunchPct') / x.m.age >= 10.4 && x.m.ddBefore >= 12;
const M = (x) => A(x) || Bm(x) || C(x);
const R = (x, y = 0.25) => x.m.postPeakMedianRatio != null && x.m.postPeakMedianRatio >= y;   // 峰后流动性比 = 峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒成交额
console.log('口径：v108 捆绑腿 + famous 卖出冻结关；w3 = 留出窗 2026-12-08T03:19:14Z ~ 16:00:00Z（选线时未用）');
console.log('━ 全部 P24 成交'); line('', () => true);
console.log('━ 入场市值分档');
for (const [lo, hi] of [[0, 9], [9, 12], [12, 15], [15, 1e9]]) line(`市值 ${lo}~${hi === 1e9 ? '∞' : hi}`, (x) => mc(x) != null && mc(x) >= lo && mc(x) < hi);
console.log('━ 峰后流动性比');
for (const y of [0.2, 0.25, 0.3]) line(`峰后流动性比 ≥ ${y}`, (x) => R(x, y));
line('峰后流动性比 < 0.25（对照）', (x) => !R(x, 0.25));
console.log('━ 峰后流动性比 ∧ 入场市值');
for (const X of [0, 9, 10, 11, 12]) line(`峰后 ≥0.25 ∧ 市值 ≥ ${X}`, (x) => R(x) && mc(x) != null && mc(x) >= X);
console.log('━ 再去掉三条亏损标记');
for (const X of [9, 10, 12]) line(`峰后 ≥0.25 ∧ 市值 ≥ ${X} ∧ 非亏损标记`, (x) => R(x) && mc(x) != null && mc(x) >= X && !M(x));
line('（其中被亏损标记命中）', (x) => R(x) && mc(x) != null && mc(x) >= 10 && M(x));
console.log('━ 三条亏损标记本身'); line('并集', M); line('其余', (x) => !M(x));
console.log('━ 对照：逐秒变异系数 ≤0.9（三窗不同向，不可用）'); line('变异系数 ≤ 0.9', (x) => x.m.cv != null && x.m.cv <= 0.9);
const g = [...(W.w1 || []), ...(W.w2 || [])].filter((x) => x.golden);
console.log(`━ 两窗金狗 P24 成交 ${g.length} 票：峰后 ≥0.25 ∧ 市值 ≥10 覆盖 ${g.filter((x) => R(x) && mc(x) >= 10).length} 票`);
